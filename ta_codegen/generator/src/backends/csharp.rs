//! Generates the shipped C# indicator implementations over the shared
//! `ExprEmitter` / `StatementEmitter` walkers. One complete, standalone
//! `Core_<NAME>.cs` per indicator (`public partial class Core`), so unlike Java
//! there is no fragment splicing and `generate --func=X` is correct.
//!
//! # Pinned decisions
//!
//! - **The public series surface is spans** — `ReadOnlySpan<T>` in, `Span<T>`
//!   out, both precisions, so a caller can pass a window of a larger buffer
//!   without copying it. Stated once, in [`cs_series_in`] / [`cs_series_out`].
//!   Three consequences, none of them optional:
//!
//!   1. **This API cannot be invoked reflectively.** A span is a `ref struct`
//!      and will not box into `MethodInfo.Invoke`'s `object[]`; `GetMethod`
//!      still resolves the signature, so shape *lookup* works and only the call
//!      does not. That is why the metadata suite compares values through the
//!      binder's generated thunks.
//!   2. **Aliasing is rejected by `Overlaps`, not reference identity** — arrays
//!      are identical or disjoint, spans made PARTIAL overlap expressible. It
//!      reaches algorithmic branches too: a scratch election written as
//!      `if (inReal == outRealUpperBand)` reads false on a partially
//!      overlapping pair whose buffers do collide.
//!   3. **Null converts to a length-0 span**, so `ThrowIfNull` does not even
//!      compile. The public wrappers test emptiness instead: an empty input
//!      or output is the absent argument.
//!
//!   A pointer local becomes `Span<T>`: it aliases either an output parameter
//!   or an allocated buffer, and only a span holds both. A fixed-size array
//!   local owns storage and stays an array; handle fields stay arrays too,
//!   since a ref struct can never be a field.
//!
//! - **Cores return `RetCode`; only the public wrapper throws.** Cross-indicator
//!   callees have callers that INSPECT the code, and throwing cores would make
//!   those sites dead code. `internal` plus overloading (the cores carry the two
//!   `out int` params the wrappers do not) lets the cores share the public names.
//!
//! - **A batch body rents its scratch buffers from `ArrayPool<T>.Shared`** and
//!   returns each where the C frees it; a stream body allocates. A return the C
//!   does not have, or a read after one, is a pool defect no gate here sees
//!   until two callers hold one array.
//!
//! - **`out int outBegIdx, out int outNBElement`, with an emitted `= 0` seeding
//!   prologue.** A guarded core returns before either is assigned, which is
//!   CS0177; the seeding must not perturb any emitted value. C's `&localBegIdx`
//!   argument renders as `out localBegIdx` over a plain `int` — none of Java's
//!   boxing — but a `double` taken by address still needs the `double[1]`
//!   wrapping, because the parameter it binds to is an output *array*.
//!
//! - **Switch labels are qualified (`case MAType.SMA:`)** — the exact inverse of
//!   `render_java_switch_label`, which strips the qualifier for Java 21.
//!
//! - **The float-overload comparison fold is statement-level here.** Java
//!   renders a `float[] == double[]` identity test as a literal `false`; C#
//!   additionally makes the then-arm CS0162 unreachable code under
//!   `-warnaserror`, so [`cond_fold`](super::cond_fold) folds the whole
//!   `if` away (dead code only — never a value change).
//!
//! - **Method names are the canonical name in PascalCase** (`Sma`, `Willr`),
//!   suffixed variants folded into one identifier (`SmaLookback`). Must agree
//!   with `Lang::CSharp` in `registry.rs` or every cross-indicator call targets
//!   a method that does not exist.
use std::cell::Cell;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fmt::Write as _;

use crate::candle_settings::{detect_candle_settings, emit_csharp_unpacking};
use crate::helper_registry::{hoist_block_helpers, try_inline_expr, HelperRegistry};
use crate::ir::{
    BinOp, CircBuf, EnumDef, Expr, FuncDef, LookbackExpr, Output, ParamType, Statement, VarType,
};
use crate::parser::enums::lookup_variant;
use crate::registry::{Lang, Registry};
use crate::streaming;
use super::builtins::{MathFn, SpecialBuiltin, StdlibFn};
use super::common::{
    contains_alloc_err_return, expr_directly_contains_candle_call, find_sizeof_type, CANDLE_FNS,
};
use super::cond_fold::{fold_cond, CondFold};
use super::expr_walk::{binop_prec, expr_prec, is_int_bitwise, wrap_child, wrap_inlined, ExprEmitter};
use super::fma::{self, FmaVarSets};
use super::java::{
    bool_ternary_collapse, build_matype_map, circbuf_arrays, collect_address_of_vars,
    collect_double_address_of_vars, collect_matype_vars, is_boolean_expr,
    unst_variant_name, BoolTernaryCollapse,
};
use super::stmt_walk::StatementEmitter;

/// Per-render state for the C# backend, mirroring `JavaRenderCtx`.
///
/// There is no `address_of_vars` set: an `int` taken by address stays a plain
/// `int` local and only its `AddressOf` call-argument site changes (to
/// `out name`), so nothing about how the *name* renders depends on it.
pub(crate) struct CsRenderCtx<'a> {
    pub(crate) single_precision: bool,
    /// Real-typed locals taken by address — bound to a callee's output *array*
    /// parameter, so declared `double[1]` and read/written as `name[0]`.
    pub(crate) double_address_of_vars: &'a HashSet<String>,
    pub(crate) float_input_params: &'a HashSet<String>,
    pub(crate) inline_counter: &'a Cell<usize>,
    /// FMA fusion name-sets for the body being rendered (`None` disables
    /// fusion). Same detector as C/Rust/Java, so the four backends fuse
    /// identical sites; `Math.FusedMultiplyAdd` is IEEE correctly-rounded.
    pub(crate) fma: Option<&'a FmaVarSets>,
    /// `TA_MAType_SMA` → `MAType.SMA`, derived from enums.yaml (same map Java
    /// builds — the rendering is identical in both languages).
    pub(crate) matype_map: HashMap<String, String>,
    /// Set while rendering a store into a
    /// [`FmaVarSets::recurrent_select_targets`] name, whose selects stay
    /// branches.
    pub(crate) plain_selects: Cell<bool>,
    /// Set while rendering the body of a loop that neither stores to an array
    /// nor holds another loop: a reduction, whose select is its critical path.
    pub(crate) in_reduction_loop: Cell<bool>,
    pub(crate) loop_depth: Cell<u32>,
    /// The batch tier. A rewrite that read slower in a stream body on one CPU or
    /// another applies only here.
    pub(crate) batch: bool,
    /// The scratch buffers this body rents from the shared array pool instead of
    /// allocating, each with its element type. The body's `malloc` and `free`
    /// of one render as the rent and the return, so the C's placement of the
    /// two IS the pool contract: one return per rent, nothing read after it.
    pub(crate) pooled: Option<&'a BTreeMap<String, &'static str>>,
    /// Set for a batch body: its loops may run over windows ([`CsWindows`]).
    pub(crate) windows: Option<&'a CsWindows>,
}

/// The calls a loop needs RyuJIT to inline: the library's own picks and shifts.
const INLINED_HELPERS: [&str; 10] =
    ["MaxGt(", "MinLt(", "KeepIfGt(", "KeepIfLt(", "ZeroIfGt(", "ZeroIfLt(", "MaskLt(", "MaskLe(", "ShiftUp(", "ShiftDown("];

/// What a batch body's windowed loops ([`super::window`]) need to know of its
/// names.
pub(crate) struct CsWindows {
    /// The `int` locals and parameters.
    ints: HashSet<String>,
    /// The spans a window may be cut from: inputs, outputs, pointer locals.
    spans: HashSet<String>,
    /// The real input and output parameters: what a [`wide_loop`] may read
    /// and store.
    real_inputs: HashSet<String>,
    real_outputs: HashSet<String>,
    /// Loops around the statement being rendered. Only a loop at depth 0 is
    /// windowed: its slices are cut once per call, and none stays live across
    /// the passes of an enclosing loop.
    depth: Cell<usize>,
    /// Which copy of an unrolled pass is being rendered: its accesses sit that
    /// many elements past the counter.
    copy: Cell<usize>,
    /// The `double` locals and parameters.
    reals: HashSet<String>,
    /// The body the windows are planned in, for what a loop leaves live.
    body: Vec<Statement>,
    /// The function's name as its methods spell it.
    base: String,
    /// The run kernels ([`CsStmt::run_kernel`]) the body calls, as members.
    kernels: std::cell::RefCell<Vec<String>>,
    /// Whether a loop that carries a value may run over windows.
    carried: bool,
    /// The names that may hold a value made from `endIdx`.
    from_end: std::collections::BTreeSet<String>,
    /// Whether a window loop carries a value, and whether one runs to a bound
    /// made from `endIdx`.
    carries: Cell<bool>,
    to_end: Cell<bool>,
    /// Whether a loop calls one of the [`INLINED_HELPERS`].
    loop_helper: Cell<bool>,
    /// Whether a loop kept its index for carrying a value by a plain copy.
    paced: Cell<bool>,
}

/// RyuJIT keeps a check on an input read at the counter, and the C# renderer
/// turns a scalar branch into a select itself.
const CS_WINDOWS: super::window::Policy =
    super::window::Policy { counter_reads_bounded: false, checked: false, scalar_branches: true, negated_index: false, floor: false, nested_loops: false, loop_arms_cold: false };

/// `if( c ) a[i] = x; else a[i] = y;` as the one store it makes on every pass,
/// which an arm hides from the windows.
fn store_of_both_arms(condition: &Expr, then_body: &[Statement], else_body: &[Statement]) -> Option<Statement> {
    let [Statement::Assign { target, value: x, compound: false }] = then_body else { return None };
    let [Statement::Assign { target: other, value: y, compound: false }] = else_body else { return None };
    (matches!(target, Expr::ArrayAccess(..)) && target == other).then(|| Statement::Assign {
        target: target.clone(),
        value: Expr::Ternary(Box::new(condition.clone()), Box::new(x.clone()), Box::new(y.clone())),
        compound: false,
    })
}

/// An access to window `j` at offset `d`, in the copy of the pass being
/// rendered.
fn lane_access(j: usize, d: i64, ctx: &CsRenderCtx) -> String {
    use super::window::PASS;
    match ctx.windows.map_or(0, |w| w.copy.get()) {
        0 => format!("{}[{PASS}]", lane_name(j, d)),
        e => format!("{}[{PASS} + {e}]", lane_name(j, d)),
    }
}

/// A window's slice at offset `d`: the name its accesses render with.
fn lane_name(j: usize, d: i64) -> String {
    let w = super::window::window_name(j);
    if d == 0 {
        w
    } else {
        format!("{w}_{d}")
    }
}

/// Words this backend cannot render as an identifier (see [`crate::naming`]):
/// the C# reserved keywords. `@base` would escape them, but the generator never
/// emits an escaped identifier — a name that needs one is a name the input
/// should not have used.
///
/// The contextual keywords (`var`, `value`, `record`, `async`, `await`, `nameof`,
/// the LINQ query words, ...) are deliberately absent: they are legal
/// identifiers, and several of them (`value`, `from`, `on`) are plausible
/// indicator variable names that this list must not reject.
pub(crate) const RESERVED_WORDS: &[&str] = &[
    "abstract",
    "as",
    "base",
    "bool",
    "break",
    "byte",
    "case",
    "catch",
    "char",
    "checked",
    "class",
    "const",
    "continue",
    "decimal",
    "default",
    "delegate",
    "do",
    "double",
    "else",
    "enum",
    "event",
    "explicit",
    "extern",
    "false",
    "finally",
    "fixed",
    "float",
    "for",
    "foreach",
    "goto",
    "if",
    "implicit",
    "in",
    "int",
    "interface",
    "internal",
    "is",
    "lock",
    "long",
    "namespace",
    "new",
    "null",
    "object",
    "operator",
    "out",
    "override",
    "params",
    "private",
    "protected",
    "public",
    "readonly",
    "ref",
    "return",
    "sbyte",
    "sealed",
    "short",
    "sizeof",
    "stackalloc",
    "static",
    "string",
    "struct",
    "switch",
    "this",
    "throw",
    "true",
    "try",
    "typeof",
    "uint",
    "ulong",
    "unchecked",
    "unsafe",
    "ushort",
    "using",
    "virtual",
    "void",
    "volatile",
    "while",
];

/// The public surface type for an input series. One seam, so the batch and
/// streaming tiers cannot drift.
///
/// Spans, not arrays: a caller can pass a window of a larger buffer without
/// copying it. Array call sites keep compiling — `double[]` converts
/// implicitly — so this is source-compatible for the ordinary case even though
/// it changes the signature. Adding array overloads back is additive and
/// non-breaking (an exact array match outranks the implicit conversion), which
/// is why this direction was taken first.
pub(crate) fn cs_series_in(elem: &str) -> String {
    format!("ReadOnlySpan<{elem}>")
}

/// The public surface type for an output series. Separate from
/// [`cs_series_in`] because the two differ: an output is written.
pub(crate) fn cs_series_out(elem: &str) -> String {
    format!("Span<{elem}>")
}

/// C# type name for a scalar or pointer `VarType`.
pub(crate) fn cs_type_str(var_type: &VarType) -> &'static str {
    match var_type {
        VarType::Real => "double",
        VarType::Integer | VarType::Index => "int",
        VarType::RetCodeType => "RetCode",
        // A POINTER local is a span: in the C source these alias either an
        // output parameter or an allocated buffer, and only a span can hold
        // both (BBANDS' scratch election assigns an output to one). A
        // fixed-size ARRAY local stays an array — it owns its storage, and it
        // converts implicitly wherever a span is wanted.
        VarType::RealPointer => "Span<double>",
        VarType::IntPointer => "Span<int>",
        VarType::RealArray(_) => "double[]",
        VarType::IntArray(_) => "int[]",
    }
}

/// C# scalar element type for a CIRCBUF buffer (`double` / `int`).
fn cs_circbuf_elem(t: &VarType) -> &'static str {
    if matches!(t, VarType::Integer) {
        "int"
    } else {
        "double"
    }
}

/// Leaf classifier for the single-precision comparison fold: an `==`/`!=`
/// between two bare identifiers of which exactly one is a `float[]` input
/// parameter can never hold (the other side is a `double[]`), and C# rejects
/// the comparison outright — so the enclosing statement folds.
fn float_cmp_leaf(expr: &Expr, float_inputs: &HashSet<String>) -> Option<bool> {
    let Expr::BinOp(l, op @ (BinOp::Eq | BinOp::NotEq), r) = expr else {
        return None;
    };
    let (Expr::Var(ln), Expr::Var(rn)) = (l.as_ref(), r.as_ref()) else {
        return None;
    };
    let li = float_inputs.contains(ln.as_str());
    let ri = float_inputs.contains(rn.as_str());
    // Exactly one side is a float[] input <=> the comparison is cross-typed.
    if li == ri {
        return None;
    }
    Some(matches!(op, BinOp::NotEq))
}

/// An output's C# element type. Outputs stay `double` in the float overload —
/// only the REAL INPUTS narrow — so this needs no `single_precision`.
fn cs_output_elem(out: &Output) -> &'static str {
    if out.param_type == ParamType::Integer { "int" } else { "double" }
}

#[allow(clippy::implicit_hasher)]
pub fn generate(
    func: &FuncDef,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    super::csharp_prune::prune(&generate_unpruned(func, enums, registry, helpers))
}

#[allow(clippy::implicit_hasher)]
fn generate_unpruned(
    func: &FuncDef,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    // Resolve `PRAGMA TA_ALT` for this language (ir::FuncDef::resolved_for).
    let resolved = func.resolved_for(crate::ir::Lang::CSharp);
    let func: &FuncDef = &resolved;
    let mut out = String::new();
    out.push_str(super::ta_abstract_c::LICENSE);
    let _ = writeln!(
        out,
        "\n/* Generated by ta_codegen — do not edit. Source: ta_codegen/input/{}/ */\n",
        func.name.to_lowercase()
    );
    out.push_str("using System;\n");
    out.push('\n');
    // Name the alternate that won the batch cell, if one did.
    if let Some(m) = func.alt_marker(crate::ir::Tier::Batch, crate::ir::Lang::CSharp) {
        out.push_str(&format!("/* {m} */\n\n"));
    }

    out.push_str("namespace TALib;\n\n");
    out.push_str("public partial class Core\n{\n");
    // File-level comments carried from the input .c (e.g. contributors/history).
    for block in &func.header_comments {
        out.push_str(&super::stmt_walk::block_comment(block, 3));
    }
    out.push_str(&gen_lookback(func, enums, registry, helpers));
    out.push_str(&gen_display_shift(func, enums, registry, helpers));
    if func.has_explicit_private {
        out.push_str(&gen_private(func, false, enums, registry, helpers)); // double
        out.push_str(&gen_private(func, true, enums, registry, helpers)); // float overload
    }
    out.push_str(&gen_func(func, false, enums, registry, helpers)); // double guarded
    out.push_str(&gen_func(func, true, enums, registry, helpers)); // float guarded
    // Public surface: OutRange-returning wrappers over the cores above.
    out.push_str(&gen_public_wrapper(func, false, enums, registry));
    out.push_str(&gen_public_wrapper(func, true, enums, registry));
    // Streaming API section (only for YAML-declared streamable functions).
    // Unlike Java there is no fragment splice: the section simply lands inside
    // this file's `partial class Core`, before its closing brace.
    if func.streaming {
        out.push_str(&super::csharp_stream::generate(func, enums, registry, helpers));
    }
    out.push_str("}\n");
    if out.contains("[MethodImpl(") {
        out = out.replacen("using System;\n", "using System;\nusing System.Runtime.CompilerServices;\n", 1);
    }
    for (used, namespace) in
        [("Vector256.", "System.Runtime.Intrinsics"), (" MemoryMarshal.", "System.Runtime.InteropServices"), ("Vector<double>", "System.Numerics")]
    {
        if out.contains(used) {
            out = out.replacen("using System;\n", &format!("using System;\nusing {namespace};\n"), 1);
        }
    }
    out
}

/// `MAType` + `0` → `MAType.SMA`, the qualified form the rest of the C# backend
/// emits. A value with no named variant falls back to the cast, which is the same
/// C# value — the enum is an `int` with names, so nothing is lost.
fn csharp_enum_literal(enum_name: &str, value: i32, enums: &HashMap<String, EnumDef>) -> String {
    super::common::enum_member_literal(enums, enum_name, value, crate::ir::Lang::CSharp)
        .unwrap_or_else(|| format!("({enum_name}){value}"))
}

/// Optional-parameter validation prologue (C#): map the `int.MinValue` /
/// `RealDefault` sentinels to the documented default value, then reject
/// out-of-range values. One source of truth for both variants: guarded
/// functions fail with `RetCode.BadParam`, lookback functions fail with `-1`.
///
/// `enum:` params get the same treatment, because a C# enum is an `int` with
/// names: `(MAType)int.MinValue` is a value a caller can produce, so it must resolve the way
/// C's `if( (int)optInMAType == TA_INTEGER_DEFAULT )` does. The substituted value is
/// that parameter's declared default, never a fixed 0: APO, PPO and PVO default to
/// EMA, the other ten to SMA.
///
/// Java needs no counterpart: its `MAType` is a real enum and `Core` takes
/// `MAType`, so the sentinel is unrepresentable there rather than mishandled.
// Integer optional-param defaults/ranges are `f64` in the IR; the integer-valued
// casts to `i32` for literal emission are exact, not truncating.
#[allow(clippy::cast_possible_truncation)]
pub(crate) fn emit_opt_param_validation(
    func: &FuncDef,
    fail: &str,
    enums: &HashMap<String, EnumDef>,
) -> String {
    let mut out = String::new();
    for opt in &func.optional_inputs {
        match &opt.param_type {
            ParamType::Integer => {
                if let Some(default_val) = opt.default {
                    out.push_str(&format!(
                        "      if( {name} == int.MinValue ) {{\n         {name} = {val};\n      }}",
                        name = opt.name,
                        val = default_val as i32
                    ));
                    if let Some((min, max)) = opt.range {
                        let min_i = min as i32;
                        let max_i = max as i32;
                        out.push_str(&format!(
                            " else if( {name} < {min_i} || {name} > {max_i} ) {{\n         return {fail};\n      }}",
                            name = opt.name
                        ));
                    }
                    out.push('\n');
                }
            }
            ParamType::Real => {
                if let Some(default_val) = opt.default {
                    out.push_str(&format!(
                        "      if( {name} == RealDefault ) {{\n         {name} = {val:e};\n      }}",
                        name = opt.name,
                        val = default_val
                    ));
                    // Every declared bound is checked (see backends::c).
                    if let Some((min, max)) = opt.range {
                        out.push_str(&format!(
                            " else if( {cond} ) {{\n         return {fail};\n      }}",
                            cond = super::common::real_range_reject(
                                &opt.name,
                                &super::common::real_bound_named(min, "", "RealMin", "RealMax"),
                                &super::common::real_bound_named(max, "", "RealMin", "RealMax"),
                                false
                            )
                        ));
                    }
                    out.push('\n');
                }
            }
            ParamType::Enum(enum_name) => {
                if let Some(default_val) = opt.default {
                    // The comparison casts to `int` because C# defines no
                    // implicit enum↔int conversion; the assignment uses the
                    // qualified member, as the switch labels do. The `DEFAULT`
                    // member (#182) needs no cast — it is already the enum type.
                    let extra = super::common::enum_default_variant(enums, enum_name)
                        .map(|v| format!(" || {} == {enum_name}.{}", opt.name, v.name))
                        .unwrap_or_default();
                    out.push_str(&format!(
                        "      if( (int){name} == int.MinValue{extra} ) {{\n         {name} = {val};\n      }}",
                        name = opt.name,
                        val = csharp_enum_literal(enum_name, default_val as i32, enums)
                    ));
                    // No shipped enum param declares a `range:`, but emitting the
                    // check keeps a future one from being silently un-gated here
                    // while C (which shares its Integer arm) still enforces it.
                    // The bounds are the enum's generated `<Type>s.Min`/`.Max`,
                    // never the numbers themselves — see common::enum_limit_names.
                    if let Some((min, max)) =
                        super::common::int_bound_exprs(opt, enums, crate::registry::Lang::CSharp)
                    {
                        out.push_str(&format!(
                            " else if( (int){name} < {min} || (int){name} > {max} ) {{\n         return {fail};\n      }}",
                            name = opt.name
                        ));
                    }
                    out.push('\n');
                }
            }
            ParamType::Price(_) => {}
        }
    }
    out
}

pub(crate) fn opt_param_type_str(opt: &crate::ir::OptInput) -> &str {
    match &opt.param_type {
        ParamType::Real => "double",
        ParamType::Integer => "int",
        ParamType::Enum(name) => name.as_str(),
        ParamType::Price(_) => unreachable!("Price expanded during parsing"),
    }
}

fn lookback_reads_candle_settings(func: &FuncDef) -> bool {
    matches!(&func.lookback, Some(LookbackExpr::Code(stmts)) if !detect_candle_settings(stmts).is_empty())
}

fn gen_lookback(
    func: &FuncDef,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let name = super::common::pascal_words(&func.name);

    let param_str = if func.optional_inputs.is_empty() {
        " ".to_string()
    } else {
        let params: Vec<String> = func
            .optional_inputs
            .iter()
            .map(|opt| format!("{} {}", opt_param_type_str(opt), opt.name))
            .collect();
        format!(" {} ", params.join(", "))
    };

    // Same param validation as the guarded function, with the lookback
    // bad-param contract: out-of-range returns -1.
    let validation = emit_opt_param_validation(func, "-1", enums);

    let body = match &func.lookback {
        Some(LookbackExpr::Literal(n)) => format!("{validation}      return {n};"),
        Some(LookbackExpr::ParamMinus(param, offset)) => {
            format!("{validation}      return {param} - {offset};")
        }
        Some(LookbackExpr::Code(stmts)) => {
            format!("{validation}{}", render_lookback_code(stmts, enums, registry, helpers))
        }
        None => format!("{validation}      return 0;"),
    };

    let docs = super::csharp_doc::lookback_docs(func, &name, enums);
    // Keep a candlestick's lookback out of line: inlined into its batch or
    // stream frame, it reshuffles RyuJIT's register allocation there, and opens
    // run slower with no instruction saved.
    let attr = if lookback_reads_candle_settings(func) {
        "   [MethodImpl(MethodImplOptions.NoInlining)]\n"
    } else {
        ""
    };
    format!(
        "{docs}{attr}   public int {name}Lookback({param_str})\n\
         \x20  {{\n\
         {body}\n\
         \x20  }}\n"
    )
}

fn gen_display_shift(
    func: &FuncDef,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let name = super::common::pascal_words(&func.name);
    let idx = crate::ir::DISPLAY_SHIFT_INDEX_PARAM;
    let mut params: Vec<String> = func
        .optional_inputs
        .iter()
        .map(|opt| format!("{} {}", opt_param_type_str(opt), opt.name))
        .collect();
    params.push(format!("int {idx}"));

    let mut validation = String::new();
    if !func.optional_inputs.is_empty() {
        let args: Vec<&str> = func.optional_inputs.iter().map(|o| o.name.as_str()).collect();
        validation.push_str(&format!(
            "      if( {name}Lookback( {} ) < 0 ) {{\n         return int.MinValue;\n      }}\n",
            args.join(", ")
        ));
    }
    if func.display_shift.is_some() {
        validation.push_str(&emit_opt_param_validation(func, "int.MinValue", enums));
    }
    validation.push_str(&format!(
        "      if( {idx} < 0 || {idx} >= {} ) {{\n         return int.MinValue;\n      }}\n",
        func.outputs.len()
    ));
    let unshifted = func.unshifted_outputs();
    if func.display_shift.is_some() && !unshifted.is_empty() {
        let tests: Vec<String> = unshifted.iter().map(|i| format!("{idx} == {i}")).collect();
        validation.push_str(&format!(
            "      if( {} ) {{\n         return 0;\n      }}\n",
            tests.join(" || ")
        ));
    }
    let body = match &func.display_shift {
        Some(stmts) => {
            format!("{validation}{}", render_lookback_code(stmts, enums, registry, helpers))
        }
        None => format!("{validation}      return 0;"),
    };

    let docs = super::csharp_doc::display_shift_docs(func, &name, enums);
    format!(
        "{docs}   public int {name}DisplayShift( {} )\n\
         \x20  {{\n\
         {body}\n\
         \x20  }}\n",
        params.join(", ")
    )
}

/// Render a simple init expression for private_param_init VarDecls.
/// Only needs to handle arithmetic on optIn params (e.g., 2.0 / (period + 1)).
fn render_init_expr(expr: &Expr) -> String {
    match expr {
        Expr::Literal(f) => {
            let s = format!("{f}");
            let s = if f.fract() == 0.0 && !s.contains('.') { format!("{s}.0") } else { s };
            if *f < 0.0 { format!("({s})") } else { s }
        }
        Expr::IntLiteral(i) => if *i < 0 { format!("({i})") } else { format!("{i}") },
        Expr::Neg(inner) => format!("(-({}))", render_init_expr(inner)),
        Expr::Var(name) => name.clone(),
        Expr::BinOp(lhs, op, rhs) => {
            let op_str = match op {
                BinOp::Add => "+",
                BinOp::Sub => "-",
                BinOp::Mul => "*",
                BinOp::Div => "/",
                _ => panic!("Unsupported op in private_param_init"),
            };
            format!("({}{}{})", render_init_expr(lhs), op_str, render_init_expr(rhs))
        }
        Expr::Cast(_ty, inner) => {
            format!("(double)({})", render_init_expr(inner))
        }
        _ => panic!("Unsupported expr in private_param_init: {expr:?}"),
    }
}

/// Name of the implementation tier: the transcribed numerics, and nothing else.
///
/// Suffixed `_Impl`, matching the streaming numerics (`<N>_OpenImpl`).
/// `Internal` is deliberately NOT reused: it names a *variant* of an entry
/// point (`_OpenInternal` / `_OpenAndFillInternal` are the `startIdx`-anchored
/// seams), and until #236 step 5 it named the deleted C-shaped tier, so one
/// word would carry three meanings across the history.
///
/// C# distinguishes its two PUBLIC-facing tiers by overload — `internal RetCode
/// <N>(…, out int, out int, …)` beside `public OutRange <N>(…)` — but a third
/// method with the same signature as the first needs a name of its own. Since
/// #236 step 3 the C-shaped overload is a shim that converts a thrown failure
/// back to a code, so that the body's cross-calls can call the public overload
/// (which the same call site selects, by omitting the two `out int` arguments).
fn body_name(base: &str) -> String {
    format!("{base}Impl")
}

/// Emit the public, `OutRange`-returning wrapper, plus the C-shaped shim beside it.
///
/// The wrapper checks the arguments, calls [`body_name`] and translates its
/// `RetCode` into the documented exception mapping. It is thin: the numerics live
/// entirely in the body. It calls the BODY and not the shim, so that a
/// cross-call's rejection propagates as a throw rather than being converted to a
/// code and re-thrown under this function's name.
///
/// **A short range is not an error.** A valid range that ends before the
/// lookback returns `Success` with `outNBElement == 0`, which becomes an
/// `OutRange` whose `Count` is 0 — exactly C's contract, never an exception.
fn gen_public_wrapper(
    func: &FuncDef,
    single_precision: bool,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
) -> String {
    let base_name = super::common::pascal_words(&func.name);
    let core = body_name(&base_name);
    let public_name = base_name.clone();
    let canonical = &func.name;

    // Parameters: same as the core minus the two out-int params.
    let mut params: Vec<String> = vec!["int startIdx".to_string(), "int endIdx".to_string()];
    let mut args: Vec<String> = vec!["startIdx".to_string(), "endIdx".to_string()];
    for input in &func.inputs {
        let cs_type = match (&input.param_type, single_precision) {
            (ParamType::Real, true) => "float",
            (ParamType::Real, false) => "double",
            _ => "int",
        };
        params.push(format!("{} {}", cs_series_in(cs_type), input.name));
        args.push(input.name.clone());
    }
    for opt in &func.optional_inputs {
        params.push(format!("{} {}", opt_param_type_str(opt), opt.name));
        args.push(opt.name.clone());
    }
    args.push("out int outBegIdx".to_string());
    args.push("out int outNBElement".to_string());
    for output in &func.outputs {
        let cs_type = match &output.param_type {
            ParamType::Real => "double",
            _ => "int",
        };
        params.push(format!("{} {}", cs_series_out(cs_type), output.name));
        args.push(output.name.clone());
    }

    let mut out = String::new();
    out.push_str(&super::csharp_doc::guarded_docs(
        func,
        &base_name,
        single_precision,
        enums,
        registry,
    ));
    let sig_prefix = format!("   public OutRange {public_name}( ");
    let indent = " ".repeat(sig_prefix.len());
    out.push_str(&sig_prefix);
    for (i, param) in params.iter().enumerate() {
        if i > 0 {
            out.push_str(&format!(",\n{indent}"));
        }
        out.push_str(param);
    }
    out.push_str(" )\n   {\n");
    // Argument checks sit in the public wrapper alone: only it and the phantom-I/O
    // test reach the internal core.
    //
    // A span is never null: `(double[])null` converts to a span of length 0. So
    // C#'s null check IS the emptiness check, and the type system supplies the
    // half Java has to write by hand. What it does not supply is the length
    // bound, which is the rest of this block: the same bound the Rust backend
    // asserts and Java's wrappers check — every declared input must reach
    // `endIdx`, every output must hold `endIdx - max(startIdx, lookback) + 1`
    // values, the count actually produced.
    //
    // Do NOT add a separate emptiness check. The length bound subsumes it — on
    // any call the core actually runs `guardInLen` is `endIdx + 1`, so an empty
    // input fails it anyway, with a message naming both sizes — and an emptiness
    // check runs before everything else, so it pre-empts the RetCode the core
    // exists to produce: `SMA(-1, 50, empty, 10, out)` would report "inReal is
    // empty" when the caller's mistake was the startIdx. The length bound cannot,
    // because `ClampedStart` returns -1 for exactly those arguments and switches
    // it off.
    //
    // It covers EVERY declared input, the seven candlestick legs no body indexes
    // included (#260): C has no exception list, so skipping those makes the
    // identical call `TA_BAD_PARAM` there and a success here.
    let checked_inputs: Vec<&str> = func.inputs.iter().map(|i| i.name.as_str()).collect();
    if !checked_inputs.is_empty() || !func.outputs.is_empty() {
        let lb_args: Vec<String> =
            func.optional_inputs.iter().map(|o| o.name.clone()).collect();
        let _ = writeln!(
            out,
            "      int guardStart = ClampedStart(startIdx, endIdx, {base_name}Lookback({}));",
            lb_args.join(", ")
        );
        if !checked_inputs.is_empty() {
            out.push_str("      int guardInLen = guardStart < 0 ? 0 : endIdx + 1;\n");
        }
        if !func.outputs.is_empty() {
            out.push_str(
                "      int guardOutLen = guardStart < 0 || guardStart > endIdx ? 0 : endIdx - guardStart + 1;\n",
            );
        }
        for name in &checked_inputs {
            let _ = writeln!(
                out,
                "      RequireLength(\"{canonical}\", \"{name}\", {name}.Length, guardInLen);"
            );
        }
        for output in &func.outputs {
            let name = &output.name;
            // Not while the core is about to reject the call: its diagnosis
            // outranks an absent buffer.
            let _ = writeln!(
                out,
                "      if( guardStart >= 0 ) RequirePresent(\"{canonical}\", \"{name}\", {name}.Length);"
            );
            let _ = writeln!(
                out,
                "      RequireLength(\"{canonical}\", \"{name}\", {name}.Length, guardOutLen);"
            );
        }
    }
    {
        let _ = write!(out, "      RetCode retCode = {core}(");
        out.push_str(&args.join(", "));
        out.push_str(");\n");
        out.push_str("      if( retCode != RetCode.Success ) {\n");
        let _ = writeln!(out, "         throw Failure(\"{}\", retCode);", func.name);
        out.push_str("      }\n");
    }
    out.push_str("      return new OutRange(outBegIdx, outNBElement);\n");
    out.push_str("   }\n");

    out
}

/// Generate the Private-variant core (double or the float-input overload).
fn gen_private(
    func: &FuncDef,
    single_precision: bool,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let base_name = super::common::pascal_words(&func.name);
    let name_override = format!("{base_name}Private");
    gen_func_inner(func, single_precision, Some(&name_override), enums, registry, helpers)
}

fn gen_func(
    func: &FuncDef,
    single_precision: bool,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    gen_func_inner(func, single_precision, None, enums, registry, helpers)
}

/// A loop that carries a value runs over windows only in a body where a loop to
/// the last bar does: on a warm-up alone the slices save nothing, and their
/// registers cost the main loop.
fn gen_func_inner(
    func: &FuncDef,
    single_precision: bool,
    name_override: Option<&str>,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let render = |carried| gen_func_body(func, single_precision, name_override, carried, enums, registry, helpers);
    render(true).unwrap_or_else(|| render(false).expect("a body with no carrying window is final"))
}

/// `None` when `carried` windowed a loop that carries a value, but none that
/// runs to the last bar.
#[allow(clippy::too_many_lines, clippy::cognitive_complexity)]
fn gen_func_body(
    func: &FuncDef,
    single_precision: bool,
    name_override: Option<&str>,
    carried: bool,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> Option<String> {
    let mut out = String::new();
    let base_name = super::common::pascal_words(&func.name);
    let name = if let Some(n) = name_override {
        n.to_string()
    } else {
        body_name(&base_name)
    };

    // Build parameter list
    let mut params: Vec<String> = Vec::new();
    params.push("int startIdx".to_string());
    params.push("int endIdx".to_string());

    for input in &func.inputs {
        let cs_type = match (&input.param_type, single_precision) {
            (ParamType::Real, true) => "float",
            (ParamType::Real, false) => "double",
            _ => "int",
        };
        params.push(format!("{} {}", cs_series_in(cs_type), input.name));
    }

    for opt in &func.optional_inputs {
        params.push(format!("{} {}", opt_param_type_str(opt), opt.name));
    }

    // Extra params only on Private variant (via name_override)
    if name_override.is_some() {
        for (param_name, c_type) in &func.private_extra_params {
            let cs_type = match c_type.as_str() {
                "int" => "int",
                _ => "double",
            };
            params.push(format!("{cs_type} {param_name}"));
        }
    }

    params.push("out int outBegIdx".to_string());
    params.push("out int outNBElement".to_string());

    for output in &func.outputs {
        let cs_type = match &output.param_type {
            ParamType::Real => "double",
            _ => "int",
        };
        params.push(format!("{} {}", cs_series_out(cs_type), output.name));
    }

    // Format signature. Internal: these are the cores the public OutRange
    // wrappers (and the JSON-RPC server) delegate to, not the API.
    let sig_prefix = format!("   internal RetCode {name}( ");
    let indent = " ".repeat(sig_prefix.len());
    out.push_str(&sig_prefix);
    for (i, param) in params.iter().enumerate() {
        if i > 0 {
            out.push_str(&format!(",\n{indent}"));
        }
        out.push_str(param);
    }
    out.push_str(" )\n");

    // Body
    out.push_str("   {\n");

    // Seeding prologue: the out params must be definitely assigned on every
    // path (CS0177), including the guard returns that precede any assignment
    // in the C body. Zero matches the C server's zero-initialized locals and
    // Java's fresh MIntegers, so no observable value changes.
    out.push_str("      outBegIdx = 0;\n");
    out.push_str("      outNBElement = 0;\n");

    // Body selection (same pattern as the C/Java backends).
    let body = if name_override.is_some() || (single_precision && func.has_explicit_private) {
        &func.private_body
    } else {
        &func.body
    };

    // Carry source comments only in the double-precision guarded implementation
    // (or the double Private for explicit-private functions).
    let keep_comments = !single_precision;
    let body_stripped;
    let body: &[Statement] = if keep_comments {
        body
    } else {
        body_stripped = super::stmt_walk::strip_comments(body);
        &body_stripped
    };

    // This backend's cleanup sequence, explicit so a pass can be made
    // conditional later. C states none: every one of these would be wrong there.
    let admits = |f: &str, a: &[Expr]| cross_call_split(f, a, registry).is_some();
    let folded = super::ir_cleanup::drop_answered_cross_call_guards(body, &admits, None);
    let pooled = pooled_scratch(&folded);
    let folded = super::ir_cleanup::drop_deallocation_keeping(&folded, &pooled.keys().cloned().collect());
    let folded = super::ir_cleanup::drop_inert_guards(&folded);
    let body: &[Statement] = &folded;
    let unassigned = super::local_init::read_unassigned(body, &BTreeSet::new(), &BTreeSet::new());

    // Pre-scan for variables used in AddressOf contexts. Integer ones stay
    // plain `int` locals (their call sites render `out name`); Real ones need
    // the `double[1]` wrapping because they bind to callee output arrays.
    let address_of_vars = collect_address_of_vars(body);
    let double_address_of_vars = collect_double_address_of_vars(body, &address_of_vars);

    // In single-precision variants, input params are float[] while outputs are
    // double[]; the comparison fold and per-read widening need the input names.
    let float_input_params: HashSet<String> = if single_precision {
        func.inputs.iter().map(|p| p.name.clone()).collect()
    } else {
        HashSet::new()
    };

    // Local int variables assigned from MAType enum params must be declared
    // `MAType` (C is loose about enum/int; C# is not).
    let matype_params: HashSet<String> = func
        .optional_inputs
        .iter()
        .filter(|o| matches!(&o.param_type, ParamType::Enum(n) if n == "MAType"))
        .map(|o| o.name.clone())
        .collect();
    let matype_vars = collect_matype_vars(body, &matype_params);

    // Declare local variables
    for stmt in body {
        // A CIRCBUF prolog declares heap arrays (+ index/bound) at the function
        // top.
        if let Statement::CircBuf(CircBuf::Prolog {
            id,
            layout,
            static_size,
        }) = stmt
        {
            for (arr, t) in circbuf_arrays(id, layout) {
                out.push_str(&format!("      {}[] {arr};\n", cs_circbuf_elem(&t)));
            }
            out.push_str(&format!("      int {id}_Idx = 0;\n"));
            if super::common::circbuf_bound_is_static(body, id) {
                out.push_str(&format!("      int maxIdx_{id} = ({static_size})-1;\n"));
            } else {
                out.push_str(&format!("      int maxIdx_{id};\n"));
            }
            continue;
        }
        if let Statement::VarDecl { var_type, name, .. } = stmt {
            let zero = if unassigned.contains(name) { " = 0" } else { "" };
            let cs_decl = if matype_vars.contains(name) {
                format!("MAType {name}")
            } else if double_address_of_vars.contains(name) {
                format!("double[] {name} = new double[1]")
            } else {
                match var_type {
                    VarType::Real => format!("double {name}{zero}"),
                    VarType::Integer | VarType::Index => format!("int {name}{zero}"),
                    VarType::RealArray(size) => {
                        format!("double[] {name} = new double[{size}]")
                    }
                    VarType::IntArray(size) => format!("int[] {name} = new int[{size}]"),
                    _ => format!("{} {name}", cs_type_str(var_type)),
                }
            };
            out.push_str(&format!("      {cs_decl};\n"));
        }
    }

    // For S_ variants with _private: the extra params (e.g. EMA's k factor) the
    // inlined private body needs. DECLARED here, ASSIGNED after the validation
    // prologue — the initialiser reads an optional parameter, and the prologue is
    // what substitutes a sentinel for the declared default.
    let sp_private_init = single_precision && func.has_explicit_private && name_override.is_none();
    if sp_private_init {
        for (param_name, _) in &func.private_param_init {
            out.push_str(&format!("      double {param_name} = 0.0;\n"));
        }
    }

    // Emit candle settings unpacking (only for referenced settings)
    let candle_used = detect_candle_settings(body);
    if !candle_used.is_empty() {
        out.push_str(&emit_csharp_unpacking(&candle_used, 6));
    }

    // Validation prologue. Omitted for the `Private` variant, whose callers are the
    // guarded cores that have already validated.
    if name_override.is_none() {
        out.push_str("      if( (startIdx < 0) || (startIdx > IndexMax) ) {\n");
        out.push_str("         return RetCode.OutOfRangeStartIndex ;\n");
        out.push_str("      }\n");
        out.push_str("      if( (endIdx < 0) || (endIdx > IndexMax) || (endIdx < startIdx)) {\n");
        out.push_str("         return RetCode.OutOfRangeEndIndex ;\n");
        out.push_str("      }\n");
        // Optional parameter validation (default + range)
        out.push_str(&emit_opt_param_validation(func, "RetCode.BadParam", enums));
        // Output-distinctness (issue #108, rule rB6). Input/output overlap stays
        // allowed: several bodies are written to compute in place. A cross-typed
        // pair is compared too, never skipped: `MemoryMarshal.Cast` lays one over
        // the other in safe code.
        if func.outputs.len() >= 2 {
            let mut pairs: Vec<String> = Vec::new();
            for i in 0..func.outputs.len() {
                for j in (i + 1)..func.outputs.len() {
                    let (a, b) = (&func.outputs[i], &func.outputs[j]);
                    pairs.push(super::common::csharp_output_alias_expr(
                        &a.name,
                        cs_output_elem(a),
                        &b.name,
                        cs_output_elem(b),
                    ));
                }
            }
            if !pairs.is_empty() {
                out.push_str(&format!("      if( {} ) {{\n", pairs.join(" || ")));
                out.push_str("         return RetCode.BadParam ;\n");
                out.push_str("      }\n");
            }
        }

        // PARTIAL input/output overlap (span-only hazard, no array analogue).
        //
        // Whole-buffer in-place is legitimate and several transcribed bodies
        // are written for it — they branch on series identity as ALGORITHM,
        // not as validation: BBANDS elects its scratch with
        // `if (inReal == outRealUpperBand)`, MAVP defends with
        // `if (outReal == inReal)`, STOCH/STOCHF likewise. Span `==` still
        // recognises the exact-same-span case those tests were written for.
        //
        // What it does NOT recognise is a partial overlap, which only spans can
        // express. There the election reads false, the body elects a buffer
        // that collides with its own input, and it writes through what it is
        // still reading — Success, no exception, wrong values. So reject
        // overlapping-but-not-identical here, before any body sees it, and
        // leave the identical case to the bodies that already handle it.
        {
            let mut cross: Vec<String> = Vec::new();
            for o in &func.outputs {
                for i in &func.inputs {
                    // The float overload's REAL input is a `float` span while its
                    // real output stays `double` — a cross-typed pair, which
                    // `csharp_overlap_expr` answers with a byte-range compare.
                    // It is not an unaliasable one: differing element width does
                    // not stop `MemoryMarshal.Cast` laying both over one buffer.
                    let i_ty = if i.param_type == ParamType::Integer {
                        "int"
                    } else if single_precision {
                        "float"
                    } else {
                        "double"
                    };
                    cross.push(super::common::csharp_overlap_expr(
                        &o.name,
                        cs_output_elem(o),
                        &i.name,
                        i_ty,
                        true,
                    ));
                }
            }
            if !cross.is_empty() {
                out.push_str(&format!("      if( {} ) {{\n", cross.join(" || ")));
                out.push_str("         return RetCode.BadParam ;\n");
                out.push_str("      }\n");
            }
        }
    }

    // Any sentinel is substituted by now — derive the private extra params.
    if sp_private_init {
        for (param_name, init_expr) in &func.private_param_init {
            let init_cs = render_init_expr(init_expr);
            out.push_str(&format!("      {param_name} = {init_cs};\n"));
        }
    }

    let inline_counter = Cell::new(0);
    // FMA fusion sites for this body — same detector C/Rust/Java use, so the
    // four backends fuse identical sites.
    let fma_sets = fma::build_fma_var_sets(body, &func.outputs, &fma::INDEX_PARAM_SEEDS);
    let windows = batch_windows(func, body, &matype_vars, carried);
    let ctx = CsRenderCtx {
        single_precision,
        double_address_of_vars: &double_address_of_vars,
        float_input_params: &float_input_params,
        inline_counter: &inline_counter,
        fma: Some(&fma_sets),
        matype_map: build_matype_map(enums, crate::ir::Lang::CSharp),
        plain_selects: Cell::new(false),
        in_reduction_loop: Cell::new(false),
        loop_depth: Cell::new(0),
        batch: true,
        pooled: Some(&pooled),
        windows: Some(&windows),
    };

    for (name, element) in &pooled {
        out.push_str(&format!("      {element}[]? _rent_{name} = null;\n"));
    }

    // Emit VarDecl initializations
    for stmt in body {
        if let Statement::VarDecl {
            name,
            init: Some(init),
            ..
        } = stmt
        {
            let mut hoisted_vec = Vec::new();
            let mut cnt = ctx.inline_counter.get();
            let new_init =
                hoist_block_helpers(init, helpers, &mut hoisted_vec, &mut cnt, CANDLE_FNS);
            ctx.inline_counter.set(cnt);
            out.push_str(&render_hoisted_blocks(
                &hoisted_vec, 6, &ctx, enums, registry, helpers,
            ));
            let init_str = render_expr(&new_init, &ctx, registry, helpers);
            if double_address_of_vars.contains(name) {
                out.push_str(&format!("      {name}[0] = {init_str};\n"));
            } else {
                out.push_str(&format!("      {name} = {init_str};\n"));
            }
        }
    }

    let render_top = |stmts: &[Statement], indent: usize, out: &mut String| {
        for stmt in stmts {
            if !matches!(stmt, Statement::VarDecl { .. }) {
                out.push_str(&render_statement_ctx(stmt, indent, &ctx, enums, registry, helpers));
            }
        }
    };
    if let Some(copies) = range_type_copies(body, func) {
        render_top(&copies.head, 6, &mut out);
        let count = inline_counter.get();
        for (k, arm) in copies.arms.iter().enumerate() {
            inline_counter.set(count);
            out.push_str(&open_range_type_arm(k, arm, "      "));
            render_top(&arm.body, 9, &mut out);
        }
        out.push_str("      }\n");
    } else {
        render_top(body, 6, &mut out);
    }

    // Closing brace — return statement comes from IR body
    out.push_str("   }\n");

    if windows.carries.get() && !windows.to_end.get() {
        return None;
    }
    let kernels: String = windows.kernels.borrow().concat();
    // RyuJIT stops inlining once a method's budget is spent. Inlined into a hot
    // caller, a body that needs helpers inlined spends the caller's, and the
    // rest stay calls on every bar. One that needs none is left to RyuJIT, and
    // so is one of whose loops hands a value on by a copy and whose only slices
    // are a plain copy at a period of 1.
    let sliced = out.contains(".Slice(") && (!windows.paced.get() || windows.carries.get());
    let attr = if windows.loop_helper.get() || sliced || ["Vector<double>", "Vector256<double>"].iter().any(|v| out.contains(v)) {
        "   [MethodImpl(MethodImplOptions.NoInlining)]\n"
    } else {
        ""
    };
    Some(kernels + attr + &out)
}

fn range_type_code(t: super::range_type_copy::RangeType) -> i64 {
    use super::range_type_copy::RangeType;
    match t {
        RangeType::RealBody => 0,
        RangeType::HighLow => 1,
        RangeType::Shadows => 2,
    }
}

/// `body`'s range-type copies, each folded type the literal
/// [`try_render_candle_ternary`] selects its one arm on.
pub(crate) fn range_type_copies(body: &[Statement], func: &FuncDef) -> Option<super::range_type_copy::Copies> {
    super::range_type_copy::split(body, &func.opt_outs, &|t| Expr::IntLiteral(range_type_code(t)))
}

/// The line that opens arm `k` at `pad`, closing the one before; the caller
/// closes the last with `{pad}}`.
pub(crate) fn open_range_type_arm(k: usize, arm: &super::range_type_copy::Arm, pad: &str) -> String {
    let Some(guard) = &arm.guard else { return format!("{pad}}} else {{\n") };
    let cond: Vec<String> = guard
        .iter()
        .map(|(s, t)| format!("{} == {}", super::range_type_copy::range_type_var(s), range_type_code(*t)))
        .collect();
    let close = if k == 0 { "" } else { "} else " };
    format!("{pad}{close}if( {} ) {{\n", cond.join(" && "))
}

/// Render a ForC init or update clause. If it's a Block with multiple
/// statements, comma-separate them instead of using semicolons.
fn render_forc_part(
    stmt: &Statement,
    ctx: &CsRenderCtx,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    match stmt {
        Statement::Block { body } => body
            .iter()
            .map(|s| {
                render_statement_ctx(s, 0, ctx, enums, registry, helpers)
                    .trim()
                    .trim_end_matches(';')
                    .to_string()
            })
            .collect::<Vec<_>>()
            .join(", "),
        _ => render_statement_ctx(stmt, 0, ctx, enums, registry, helpers)
            .trim()
            .trim_end_matches(';')
            .to_string(),
    }
}

/// Render hoisted block-inline helpers as C# code (temp var decl + body).
pub(crate) fn render_hoisted_blocks(
    hoisted: &[(String, VarType, Vec<Statement>)],
    indent: usize,
    ctx: &CsRenderCtx,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let pad = " ".repeat(indent);
    let mut out = String::new();
    for (temp_name, var_type, body) in hoisted {
        let read = super::local_init::read_unassigned(body, &BTreeSet::from([temp_name.clone()]), &BTreeSet::new());
        let zero = if read.contains(temp_name) { " = 0" } else { "" };
        let cs_decl = match var_type {
            VarType::RealArray(size) => format!("double[] {temp_name} = new double[{size}]"),
            VarType::IntArray(size) => format!("int[] {temp_name} = new int[{size}]"),
            VarType::Real => format!("double {temp_name}{zero}"),
            VarType::Integer | VarType::Index => format!("int {temp_name}{zero}"),
            _ => format!("{} {temp_name}", cs_type_str(var_type)),
        };
        out.push_str(&format!("{pad}{cs_decl};\n"));
        // Declare local variables from the hoisted helper body.
        for stmt in body {
            if let Statement::VarDecl { var_type: vt, name, init } = stmt {
                let type_part = match vt {
                    VarType::RealArray(size) => {
                        out.push_str(&format!("{pad}double[] {name} = new double[{size}];\n"));
                        continue;
                    }
                    VarType::IntArray(size) => {
                        out.push_str(&format!("{pad}int[] {name} = new int[{size}];\n"));
                        continue;
                    }
                    _ => cs_type_str(vt).to_string(),
                };
                if let Some(init_expr) = init {
                    let mut inner_hoisted = Vec::new();
                    let mut cnt = ctx.inline_counter.get();
                    let hoisted_init = hoist_block_helpers(
                        init_expr, helpers, &mut inner_hoisted, &mut cnt, CANDLE_FNS,
                    );
                    ctx.inline_counter.set(cnt);
                    out.push_str(&render_hoisted_blocks(
                        &inner_hoisted, indent, ctx, enums, registry, helpers,
                    ));
                    let init_str = render_expr(&hoisted_init, ctx, registry, helpers);
                    out.push_str(&format!("{pad}{type_part} {name} = {init_str};\n"));
                } else {
                    out.push_str(&format!("{pad}{type_part} {name};\n"));
                }
            }
        }
        for stmt in body {
            if matches!(stmt, Statement::VarDecl { .. }) {
                continue;
            }
            out.push_str(&render_statement_ctx(stmt, indent, ctx, enums, registry, helpers));
        }
    }
    out
}

/// C#-backend leaf formatting for the shared [`StatementEmitter`] tree-walk.
struct CsStmt<'a> {
    ctx: &'a CsRenderCtx<'a>,
    enums: &'a HashMap<String, EnumDef>,
    registry: &'a Registry,
    helpers: &'a HelperRegistry,
}

impl CsStmt<'_> {
    /// `if( a > b ) t = v;` as the unconditional `t = <helper>(..);`, when
    /// `a > b ? v : t` is an [`fp_select`]; `if( a < b ) n++;` as
    /// `n += (a < b) ? 1 : 0;`, which RyuJIT computes with a SETcc.
    fn if_as_select(
        &self,
        condition: &Expr,
        then_body: &[Statement],
        else_body: &[Statement],
        cond_comments: &[Option<Vec<String>>],
        indent: usize,
    ) -> Option<String> {
        if !else_body.is_empty() || !cond_comments.is_empty() {
            return None;
        }
        let at = then_body.iter().position(|s| !matches!(s, Statement::Comment(_)))?;
        let (lead, rest) = then_body.split_at(at);
        let [Statement::Assign { target: target @ Expr::Var(name), value, compound }, trail @ ..] = rest
        else {
            return None;
        };
        if !trail.iter().all(|s| matches!(s, Statement::Comment(_))) {
            return None;
        }
        let comments = |c: &[Statement]| -> String { c.iter().map(|s| self.walk_stmt(s, indent)).collect() };
        let (lead, trail) = (comments(lead), comments(trail));
        if *compound {
            return self.if_as_count(condition, target, name, value, indent).map(|s| lead + &s + &trail);
        }
        if is_recurrent_select_target(name, self.ctx) {
            return None;
        }
        // The C stores the canonicalized sum; the helper would store the
        // operand as the compare spells it, which can fuse differently.
        if fma::canonicalize_accumulator_add(target, value) != *value {
            return None;
        }
        fp_select(condition, value, target, self.ctx)?;
        let select = Expr::Ternary(
            Box::new(condition.clone()),
            Box::new(value.clone()),
            Box::new(target.clone()),
        );
        Some(lead + &self.assign(target, &select, false, indent) + &trail)
    }

    /// `if( a < b ) { i = j; v = a; }` as one compare mask and a `Pick` per
    /// store, so a test that does not predict costs no flush.
    ///
    /// Not in a reduction loop: there the select chain is what paces the loop,
    /// and a branch that predicts lets iterations overlap. Each value is a
    /// name or a literal, so evaluating it when the test fails reads nothing
    /// the C would not.
    fn if_as_picks(
        &self,
        condition: &Expr,
        then_body: &[Statement],
        else_body: &[Statement],
        cond_comments: &[Option<Vec<String>>],
        indent: usize,
    ) -> Option<String> {
        if !else_body.is_empty()
            || !cond_comments.is_empty()
            || !self.ctx.batch
            || self.ctx.in_reduction_loop.get()
            || self.ctx.plain_selects.get()
        {
            return None;
        }
        let Expr::BinOp(lhs, op, rhs) = condition else { return None };
        let (mask, low, high) = match op {
            BinOp::Less => ("MaskLt", lhs, rhs),
            BinOp::Greater => ("MaskLt", rhs, lhs),
            BinOp::LessEq => ("MaskLe", lhs, rhs),
            BinOp::GreaterEq => ("MaskLe", rhs, lhs),
            _ => return None,
        };
        // An untyped pair is not enough here: an integer swap has this shape.
        let fs = self.ctx.fma?.view();
        if !(fma::expr_is_float_typed(lhs, Some(&fs)) || fma::expr_is_float_typed(rhs, Some(&fs)))
            || !compares_reals(lhs, rhs, self.ctx)
            || !is_pure_operand(condition)
        {
            return None;
        }
        let mut stores = Vec::new();
        for stmt in then_body {
            match stmt {
                Statement::Comment(_) => {}
                Statement::Assign { target: target @ Expr::Var(name), value, compound: false }
                    if matches!(value, Expr::Var(_) | Expr::Literal(_) | Expr::IntLiteral(_))
                        && !is_recurrent_select_target(name, self.ctx)
                        && !stores.iter().any(|(seen, _)| *seen == target) =>
                {
                    stores.push((target, value));
                }
                _ => return None,
            }
        }
        if stores.len() < 2 {
            return None;
        }
        let render = |e: &Expr| render_expr(e, self.ctx, self.registry, self.helpers);
        let pad = " ".repeat(indent);
        let id = self.ctx.inline_counter.get();
        self.ctx.inline_counter.set(id + 1);
        let mut out = format!("{pad}var _pk{id} = {mask}({}, {});\n", render(low), render(high));
        for stmt in then_body {
            match stmt {
                Statement::Assign { target, value, .. } => {
                    let dest = render_assign_target(target, self.ctx, self.registry, self.helpers);
                    out.push_str(&format!("{pad}{dest} = Pick(_pk{id}, {}, {});\n", render(value), render(target)));
                }
                comment => out.push_str(&self.walk_stmt(comment, indent)),
            }
        }
        Some(out)
    }

    fn in_loop(&self, body: &[Statement], render: impl FnOnce() -> String) -> String {
        let outer = self.ctx.in_reduction_loop.replace(is_reduction_body(body));
        if let Some(w) = self.ctx.windows {
            w.depth.set(w.depth.get() + 1);
        }
        self.ctx.loop_depth.set(self.ctx.loop_depth.get() + 1);
        let out = render();
        self.ctx.loop_depth.set(self.ctx.loop_depth.get() - 1);
        if let Some(w) = self.ctx.windows {
            w.depth.set(w.depth.get() - 1);
            if INLINED_HELPERS.iter().any(|h| out.contains(h)) {
                w.loop_helper.set(true);
            }
        }
        self.ctx.in_reduction_loop.set(outer);
        out
    }

    /// The loop over windows ([`super::window`]): one slice per window and
    /// offset, all as long as the first, so RyuJIT proves every access in
    /// range from the one loop test. An index read only through windows leaves
    /// the loop and takes its last value after it. `None` renders the loop as
    /// written.
    #[allow(clippy::too_many_lines)]
    fn windowed(
        &self,
        init: Option<&Statement>,
        condition: &Expr,
        body: &[Statement],
        update: Option<&Statement>,
        unroll: bool,
        indent: usize,
    ) -> Option<String> {
        use super::lockstep::{as_step, inline, Facts, Names};
        use super::window::{marker_of, TRIP};
        let w = self.ctx.windows.filter(|w| w.depth.get() == 0)?;
        let mut pass = Vec::new();
        let tail: Vec<&Statement> = match update {
            Some(Statement::Block { body }) => body.iter().collect(),
            Some(u) => vec![u],
            None => vec![],
        };
        for s in body.iter().chain(tail) {
            inline(s, &mut pass);
        }
        // An arm's stores are not on every pass; the picks they render as are.
        for s in &mut pass {
            let Statement::If { condition, then_body, else_body, cond_comments } = &*s else { continue };
            let step = self.ctx.fma.and_then(|sets| super::select_rule::admitted_step(condition, then_body, else_body, sets));
            if let Some((target, value)) = step.filter(|_| cond_comments.is_empty()).map(|step| super::select_rule::addend_form(&step)) {
                *s = Statement::Assign { target, value, compound: false };
            } else if let Some(store) = store_of_both_arms(condition, then_body, else_body).filter(|_| cond_comments.is_empty()) {
                *s = store;
            }
        }
        let index = |n: &str| w.ints.contains(n);
        let usize_expr = |e: &Expr| cs_int_expr(e, &w.ints);
        let never = |_: &Expr| false;
        let sliceable = |a: &str| w.spans.contains(a);
        let same_len = |_: &str| false;
        let ring_storage = |_: &str| None;
        let names = Names {
            index: &index,
            usize_expr: &usize_expr,
            castable: &never,
            sliceable: &sliceable,
            same_len: &same_len,
            ring_storage: &ring_storage,
        };
        let plan = super::window::plan(condition, &pass, None, &names, &CS_WINDOWS)?;
        if plan.reverse || plan.cond_step.is_some() {
            return None;
        }

        let mut lanes: Vec<(usize, i64)> = Vec::new();
        for s in &plan.body {
            streaming::walk_stmt_exprs(s, &mut |top| {
                streaming::walk_expr(top, &mut |e| {
                    if let Expr::ArrayAccess(_, i) = e {
                        if let Some(m) = marker_of(i) {
                            if !lanes.contains(&m) {
                                lanes.push(m);
                            }
                        }
                    }
                });
            });
        }
        let first = lanes.first().map(|(j, d)| lane_name(*j, *d))?;
        let facts = Facts::of(&plan.body);
        let steps = facts.induction();
        let own_step = |s: &Statement, v: &str| as_step(s).is_some_and(|(x, _)| x == v);
        let moved: Vec<(&String, i64)> = steps
            .iter()
            .filter(|(v, _)| index(v))
            .filter(|(v, _)| {
                let mut read = false;
                for s in plan.body.iter().filter(|s| !own_step(s, v)) {
                    streaming::walk_stmt_exprs(s, &mut |top| {
                        streaming::walk_expr(top, &mut |e| read |= matches!(e, Expr::Var(n) if n == *v));
                    });
                }
                !read
            })
            .map(|(v, d)| (v, *d))
            .collect();
        let pass: Vec<&Statement> = plan.body.iter().filter(|s| !moved.iter().any(|(v, _)| own_step(s, v))).collect();

        // Copies of a pass fed by the pass before it still run one after the other.
        let carries = super::lockstep::carries_scalar(&plan.body, &facts.other, &steps);
        // Slices gain nothing where a plain copy hands the carried value on, and
        // cost some of those loops up to 34%.
        let paced = carries && super::lockstep::shifts_carried(&plan.body, &facts.other);
        w.paced.set(w.paced.get() || paced);
        if paced || (carries && !w.carried) {
            return None;
        }
        let mut bound = std::collections::BTreeSet::new();
        crate::stability::collect_vars(&plan.trip, &mut bound);
        w.carries.set(w.carries.get() || carries);
        w.to_end.set(w.to_end.get() || !bound.is_disjoint(&w.from_end));

        let render = |e: &Expr| render_expr(e, self.ctx, self.registry, self.helpers);
        let pad = " ".repeat(indent);
        let mut out: String = match init {
            Some(Statement::Block { body }) => body.iter().map(|s| self.walk_stmt(s, indent)).collect(),
            Some(one) => self.walk_stmt(one, indent),
            None => String::new(),
        };
        let _ = writeln!(out, "{pad}if( {} ) {{", render(&plan.guard));
        let _ = writeln!(out, "{pad}   int {TRIP} = {};", render(&plan.trip));
        for (k, (j, d)) in lanes.iter().enumerate() {
            let window = &plan.windows[*j];
            let start = match d {
                0 => window.start.clone(),
                d => Expr::BinOp(Box::new(window.start.clone()), BinOp::Add, Box::new(Expr::IntLiteral(*d))),
            };
            let len = if k == 0 { TRIP.to_string() } else { format!("{first}.Length") };
            let _ = writeln!(out, "{pad}   var {} = {}.Slice({}, {len});", lane_name(*j, *d), window.array, render(&start));
        }
        let width = super::window::unroll_width(&pass, &steps).filter(|_| unroll && !carries);
        out.push_str(&self.window_passes(body, &pass, w, width, &first, indent + 3));
        for (v, d) in &moved {
            let op = if *d > 0 { "+=" } else { "-=" };
            let _ = writeln!(out, "{pad}   {v} {op} {TRIP};");
        }
        let _ = writeln!(out, "{pad}}}");
        Some(out)
    }

    /// A `while` nested in another loop that stores a run of outputs over
    /// windows ([`super::window`]) and carries a scalar between passes, as a
    /// call to a static member over spans. Out of line, the loop keeps its
    /// offset from an aligned entry whatever the caller's code does.
    #[allow(clippy::too_many_lines)]
    fn run_kernel(&self, condition: &Expr, body: &[Statement], indent: usize) -> Option<String> {
        use super::lockstep::{as_step, inline, reads_before_store, reads_loop_value, Facts, Names};
        use super::window::{marker_of, TRIP};
        fn plain(list: &[Statement]) -> bool {
            list.iter().all(|s| match s {
                Statement::Assign { .. } | Statement::Comment(_) => true,
                Statement::If { then_body, else_body, .. } => plain(then_body) && plain(else_body),
                _ => false,
            })
        }
        let w = self.ctx.windows.filter(|w| w.depth.get() > 0)?;
        let mut pass = Vec::new();
        for s in body {
            inline(s, &mut pass);
        }
        let index = |n: &str| w.ints.contains(n);
        let usize_expr = |e: &Expr| cs_int_expr(e, &w.ints);
        let never = |_: &Expr| false;
        let sliceable = |a: &str| w.real_inputs.contains(a) || w.real_outputs.contains(a);
        let same_len = |_: &str| false;
        let ring_storage = |_: &str| None;
        let names = Names {
            index: &index,
            usize_expr: &usize_expr,
            castable: &never,
            sliceable: &sliceable,
            same_len: &same_len,
            ring_storage: &ring_storage,
        };
        let plan = super::window::plan(condition, &pass, None, &names, &CS_WINDOWS)?;
        if plan.reverse || plan.cond_step.is_some() || plan.checked || plan.floor.is_some() || plan.may_pass_unguarded {
            return None;
        }
        if !plain(&plan.body) {
            return None;
        }
        let mut lanes: Vec<(usize, i64)> = Vec::new();
        let mut mentioned: Vec<String> = Vec::new();
        let mut ok = true;
        for s in &plan.body {
            streaming::walk_stmt_exprs(s, &mut |top| {
                streaming::walk_expr(top, &mut |e| match e {
                    Expr::ArrayAccess(_, i) => match marker_of(i) {
                        Some(m) if !lanes.contains(&m) => lanes.push(m),
                        Some(_) => {}
                        None => ok = false,
                    },
                    Expr::FuncCall(f, _) => ok &= MathFn::from_name(f).is_some(),
                    Expr::Var(n) if marker_of(e).is_none() && !mentioned.contains(n) => mentioned.push(n.clone()),
                    _ => {}
                });
            });
        }
        // A run of outputs: a reduction is the windowed loop's to render.
        if !ok || !lanes.iter().any(|(j, _)| plan.windows[*j].mutable) {
            return None;
        }
        let facts = Facts::of(&plan.body);
        let steps = facts.induction();
        let own_step = |s: &Statement, v: &str| as_step(s).is_some_and(|(x, _)| x == v);
        let moved: Vec<(String, i64)> = steps
            .iter()
            .filter(|(v, _)| index(v))
            .filter(|(v, _)| {
                let mut read = false;
                for s in plan.body.iter().filter(|s| !own_step(s, v)) {
                    streaming::walk_stmt_exprs(s, &mut |top| {
                        streaming::walk_expr(top, &mut |e| read |= matches!(e, Expr::Var(n) if n == *v));
                    });
                }
                !read
            })
            .map(|(v, d)| (v.clone(), *d))
            .collect();
        let kept: Vec<Statement> =
            plan.body.iter().filter(|s| !moved.iter().any(|(v, _)| own_step(s, v))).cloned().collect();

        let mut by_value: Vec<(String, &str)> = Vec::new();
        let mut by_ref: Vec<(String, &str)> = Vec::new();
        let mut locals: Vec<(String, &str)> = Vec::new();
        for n in mentioned.iter().filter(|n| !moved.iter().any(|(v, _)| v == *n)) {
            let ty = if w.ints.contains(n) {
                "int"
            } else if w.reals.contains(n) {
                "double"
            } else {
                return None;
            };
            if !facts.assigned.contains(n) {
                by_value.push((n.clone(), ty));
            } else if reads_before_store(&kept, n) || reads_loop_value(&w.body, n, condition) {
                by_ref.push((n.clone(), ty));
            } else {
                locals.push((n.clone(), ty));
            }
        }
        // A loop that carries nothing is the windowed loop's to render.
        if by_ref.is_empty() {
            return None;
        }
        let ret = by_ref.iter().position(|(_, t)| *t == "double").map(|k| by_ref.remove(k));

        let first = lane_name(lanes[0].0, lanes[0].1);
        let elem_in = if self.ctx.single_precision { "float" } else { "double" };
        let mut params: Vec<String> = Vec::new();
        let mut args: Vec<String> = Vec::new();
        let render = |e: &Expr| render_expr(e, self.ctx, self.registry, self.helpers);
        for (j, d) in &lanes {
            let window = &plan.windows[*j];
            let span = if window.mutable {
                if !w.real_outputs.contains(&window.array) {
                    return None;
                }
                "Span<double>".to_string()
            } else if w.real_inputs.contains(&window.array) {
                format!("ReadOnlySpan<{elem_in}>")
            } else {
                "ReadOnlySpan<double>".to_string()
            };
            let start = match d {
                0 => window.start.clone(),
                d => Expr::BinOp(Box::new(window.start.clone()), BinOp::Add, Box::new(Expr::IntLiteral(*d))),
            };
            params.push(format!("{span} {}", lane_name(*j, *d)));
            args.push(format!("{}.Slice({}, {TRIP})", window.array, render(&start)));
        }
        if let Some((n, t)) = &ret {
            params.push(format!("{t} {n}"));
            args.push(n.clone());
        }
        for (n, t) in &by_value {
            params.push(format!("{t} {n}"));
            args.push(n.clone());
        }
        // Pass copies by ref, never the caller's own locals: RyuJIT keeps a
        // local whose address is taken in memory throughout the method, so a
        // total another loop accumulates in it costs a store and a load a bar.
        let carried: Vec<String> = (0..by_ref.len()).map(|k| format!("_wc{k}")).collect();
        for ((n, t), c) in by_ref.iter().zip(&carried) {
            params.push(format!("ref {t} {n}Ref"));
            args.push(format!("ref {c}"));
        }
        let mut kernels = w.kernels.borrow_mut();
        let name = match kernels.len() {
            0 => format!("{}Run", w.base),
            k => format!("{}Run{}", w.base, k + 1),
        };
        let rt = ret.as_ref().map_or("void", |(_, t)| t);
        let mut k = String::new();
        let _ = writeln!(k, "   [MethodImpl(MethodImplOptions.NoInlining | MethodImplOptions.AggressiveOptimization)]");
        let _ = writeln!(k, "   private static {rt} {name}( {} )\n   {{", params.join(", "));
        for (n, t) in &by_ref {
            let _ = writeln!(k, "      {t} {n} = {n}Ref;");
        }
        for (n, t) in &locals {
            let _ = writeln!(k, "      {t} {n};");
        }
        for (j, d) in lanes.iter().skip(1) {
            let l = lane_name(*j, *d);
            let _ = writeln!(k, "      {l} = {l}.Slice(0, {first}.Length);");
        }
        let kept_refs: Vec<&Statement> = kept.iter().collect();
        k.push_str(&self.window_passes(body, &kept_refs, w, None, &first, 6));
        for (n, _) in &by_ref {
            let _ = writeln!(k, "      {n}Ref = {n};");
        }
        if let Some((n, _)) = &ret {
            let _ = writeln!(k, "      return {n};");
        }
        let _ = writeln!(k, "   }}");
        kernels.push(k);
        drop(kernels);

        let pad = " ".repeat(indent);
        let mut out = String::new();
        let _ = writeln!(out, "{pad}if( {} ) {{", render(&plan.guard));
        let _ = writeln!(out, "{pad}   int {TRIP} = {};", render(&plan.trip));
        for ((n, t), c) in by_ref.iter().zip(&carried) {
            let _ = writeln!(out, "{pad}   {t} {c} = {n};");
        }
        let call = format!("{name}({})", args.join(", "));
        match &ret {
            Some((n, _)) => {
                let _ = writeln!(out, "{pad}   {n} = {call};");
            }
            None => {
                let _ = writeln!(out, "{pad}   {call};");
            }
        }
        for ((n, _), c) in by_ref.iter().zip(&carried) {
            let _ = writeln!(out, "{pad}   {n} = {c};");
        }
        for (v, d) in &moved {
            let op = if *d > 0 { "+=" } else { "-=" };
            let _ = writeln!(out, "{pad}   {v} {op} {TRIP};");
        }
        let _ = writeln!(out, "{pad}}}");
        Some(out)
    }

    /// The loop of [`Self::windowed`] over its slices, `first` the one its
    /// test reads; with `width`, a loop of that many passes per trip, each
    /// copy whole before the next, then the remaining passes one at a time.
    fn window_passes(&self, body: &[Statement], pass: &[&Statement], w: &CsWindows, width: Option<usize>, first: &str, indent: usize) -> String {
        use super::window::PASS;
        let pad = " ".repeat(indent);
        let copy = |e: usize| {
            w.copy.set(e);
            let text: String = pass.iter().filter(|s| e == 0 || !matches!(s, Statement::Comment(_))).map(|s| self.walk_stmt(s, indent + 3)).collect();
            w.copy.set(0);
            text
        };
        let mut out = String::new();
        match width {
            Some(width) => {
                let _ = writeln!(out, "{pad}int {PASS} = 0;");
                let _ = writeln!(out, "{pad}for( ; {PASS} <= {first}.Length - {width}; {PASS} += {width} ) {{");
                out.push_str(&self.in_loop(body, || (0..width).map(copy).collect()));
                let _ = writeln!(out, "{pad}}}");
                let _ = writeln!(out, "{pad}for( ; {PASS} < {first}.Length; {PASS}++ ) {{");
            }
            None => {
                let _ = writeln!(out, "{pad}for( int {PASS} = 0; {PASS} < {first}.Length; {PASS}++ ) {{");
            }
        }
        out.push_str(&self.in_loop(body, || copy(0)));
        let _ = writeln!(out, "{pad}}}");
        out
    }

    fn if_as_count(
        &self,
        condition: &Expr,
        target: &Expr,
        name: &str,
        value: &Expr,
        indent: usize,
    ) -> Option<String> {
        let Expr::BinOp(head, step @ (BinOp::Add | BinOp::Sub), one) = value else { return None };
        if !matches!(head.as_ref(), Expr::Var(h) if h == name)
            || !matches!(one.as_ref(), Expr::IntLiteral(1))
        {
            return None;
        }
        // An equality test counts a rare event, which a branch predicts on any
        // input.
        let Expr::BinOp(l, BinOp::Greater | BinOp::Less | BinOp::GreaterEq | BinOp::LessEq, r) =
            condition
        else {
            return None;
        };
        if !compares_reals(l, r, self.ctx) || !is_pure_operand(condition) {
            return None;
        }
        // A double counter would add +0.0 when the test fails, which turns a
        // -0.0 into +0.0.
        let fs = self.ctx.fma?.view();
        let base = fma::stream_base(name);
        if !fs.index_vars.contains(base) || fs.real_vars.contains(base) {
            return None;
        }
        let pad = " ".repeat(indent);
        let t = render_assign_target(target, self.ctx, self.registry, self.helpers);
        let c = render_expr(condition, self.ctx, self.registry, self.helpers);
        let op = if matches!(step, BinOp::Add) { "+=" } else { "-=" };
        Some(format!("{pad}{t} {op} ({c}) ? 1 : 0;\n"))
    }

    fn assign_unscoped(&self, target: &Expr, value: &Expr, compound: bool, indent: usize) -> String {
        let pad = " ".repeat(indent);
        // A cross-indicator call answers an `OutRange` and throws (#236 step 3),
        // so the assigned code is Success by construction.
        if let Expr::FuncCall(fname, cargs) = value {
            if self.registry.contains(fname) {
                if let Some(block) =
                    render_cross_indicator_call(fname, cargs, indent, self.ctx, self.registry, self.helpers)
                {
                    let t = render_assign_target(target, self.ctx, self.registry, self.helpers);
                    return format!("{block}{pad}{t} = RetCode.Success;\n");
                }
            }
        }
        // Hoist multi-statement helpers from the value expression
        let mut hoisted = Vec::new();
        let mut cnt = self.ctx.inline_counter.get();
        let new_value = hoist_block_helpers(value, self.helpers, &mut hoisted, &mut cnt, CANDLE_FNS);
        // Canonicalize accumulator recurrences so all backends fuse the same
        // product regardless of operand order.
        let new_value = if fma::EMIT_FMA {
            fma::canonicalize_accumulator_add(target, &new_value)
        } else {
            new_value
        };
        let mut loads = Vec::new();
        let new_value = if is_pure_operand(target) && is_pure_operand(&new_value) {
            hoist_merging_op_loads(&new_value, &mut loads, &mut cnt)
        } else {
            new_value
        };
        self.ctx.inline_counter.set(cnt);
        let mut out = render_hoisted_blocks(
            &hoisted, indent, self.ctx, self.enums, self.registry, self.helpers,
        );
        for (name, load) in &loads {
            let load = render_expr(load, self.ctx, self.registry, self.helpers);
            out.push_str(&format!("{pad}double {name} = {load};\n"));
        }

        // Only fold compound assignments if the original source used +=/-=/etc.
        if compound {
            if let (Expr::Var(tname), Expr::BinOp(left, op, right)) = (target, &new_value) {
                if let Expr::Var(lname) = left.as_ref() {
                    if lname == tname {
                        let op_str = match op {
                            BinOp::Add => "+=",
                            BinOp::Sub => "-=",
                            BinOp::Mul => "*=",
                            BinOp::Div => "/=",
                            _ => "",
                        };
                        if !op_str.is_empty() {
                            let target_str =
                                render_assign_target(target, self.ctx, self.registry, self.helpers);
                            out.push_str(&format!(
                                "{}{} {} {};\n",
                                pad,
                                target_str,
                                op_str,
                                render_assign_value(right, self.ctx, self.registry, self.helpers)
                            ));
                            return out;
                        }
                    }
                }
            }
        }

        let target_str = render_assign_target(target, self.ctx, self.registry, self.helpers);
        let value_str = render_assign_value(&new_value, self.ctx, self.registry, self.helpers);
        out.push_str(&format!("{pad}{target_str} = {value_str};\n"));
        out
    }

    fn plain_for_c(
        &self,
        init: Option<&Statement>,
        condition: &Expr,
        update: &Statement,
        body: &[Statement],
        indent: usize,
    ) -> String {
        let pad = " ".repeat(indent);
        let init_str =
            init.map(|i| render_forc_part(i, self.ctx, self.enums, self.registry, self.helpers)).unwrap_or_default();
        let update_str = render_forc_part(update, self.ctx, self.enums, self.registry, self.helpers);
        let mut hoisted = Vec::new();
        let mut cnt = self.ctx.inline_counter.get();
        let new_condition =
            hoist_block_helpers(condition, self.helpers, &mut hoisted, &mut cnt, CANDLE_FNS);
        self.ctx.inline_counter.set(cnt);
        let mut out = render_hoisted_blocks(
            &hoisted, indent, self.ctx, self.enums, self.registry, self.helpers,
        );
        out.push_str(&format!(
            "{}for( {}; {}; {} ) {{\n",
            pad,
            init_str.trim(),
            render_expr(&new_condition, self.ctx, self.registry, self.helpers),
            update_str.trim()
        ));
        out.push_str(&self.in_loop(body, || body.iter().map(|s| self.walk_stmt(s, indent + 3)).collect()));
        out.push_str(&format!("{pad}}}\n"));
        out
    }

    /// The whole vectors of a [`count_below`] loop, ahead of the loop, which
    /// counts the elements left.
    fn wide_count(&self, condition: &Expr, body: &[Statement], update: &Statement, indent: usize) -> Option<String> {
        let win = self.ctx.windows?;
        if !self.ctx.batch || self.ctx.single_precision {
            return None;
        }
        let c = count_below(condition, body, update)?;
        if ![c.n, c.end, c.count].iter().all(|v| win.ints.contains(*v)) || !win.spans.contains(c.array) || win.ints.contains(c.pivot) {
            return None;
        }
        let pad = " ".repeat(indent);
        let CountBelow { n, end, count, array, pivot } = c;
        Some(format!(
            "{pad}if( Vector.IsHardwareAccelerated && {n} >= Vector<double>.Count ) {{\n\
             {pad}   int _vn = {n} & -Vector<double>.Count;\n\
             {pad}   {count} += CountBelow({array}.Slice({end} - {n}, _vn), {pivot});\n\
             {pad}   {n} -= _vn;\n\
             {pad}}}\n"
        ))
    }

    /// The vector passes of a [`wide_loop`], ahead of the loop as it renders
    /// without them, which runs the passes left, and all of them where vectors
    /// are not accelerated. With locals, the last pass is always left to it, so
    /// they end as the loop leaves them. A store that would land on an element
    /// a later pass reads leaves every pass to it.
    ///
    /// A map runs over `Vector`, the machine's own width; a sum's four adds are
    /// written out, so it runs over `Vector256`, or two over `Vector128`.
    fn wide_run(&self, condition: &Expr, body: &[Statement], update: Option<&Statement>, indent: usize) -> Option<String> {
        let win = self.ctx.windows.filter(|w| w.depth.get() == 0)?;
        if !self.ctx.batch || self.ctx.single_precision {
            return None;
        }
        let fs = self.ctx.fma?.view();
        let element = |a: &str| fma::expr_is_float_typed(&Expr::ArrayAccess(a.to_string(), Box::new(Expr::IntLiteral(0))), Some(&fs));
        let input = |a: &str| win.spans.contains(a) && element(a) && !self.ctx.float_input_params.contains(a);
        let output = |a: &str| win.real_outputs.contains(a);
        let real = |n: &str| {
            let v = Expr::Var(n.to_string());
            fma::expr_is_float_typed(&v, Some(&fs)) && !fma::is_definitely_integer(&v, &fs)
        };
        let int = |n: &str| win.ints.contains(n);
        let kinds = WideKinds { input: &input, output: &output, real: &real, int: &int, fs: &fs };
        let stepped = steps_after_reads(condition, body, update, &|a| input(a) && !output(a));
        let body = stepped.as_deref().unwrap_or(body);
        let run = wide_loop(condition, body, update, &kinds)?;
        let mut ours = false;
        let mut check = |e: &Expr| {
            streaming::walk_expr(e, &mut |x| {
                if let Expr::Var(n) | Expr::ArrayAccess(n, _) = x {
                    ours |= n.starts_with("_v");
                }
            });
        };
        check(condition);
        for st in body.iter().chain(update) {
            streaming::walk_stmt_exprs(st, &mut check);
        }
        if ours {
            return None;
        }

        let scalar = |e: &Expr| render_expr(e, self.ctx, self.registry, self.helpers);
        let name = |n: &str| scalar(&Expr::Var(n.to_string()));
        // Which `lib`, its view of a double, the bars it takes a pass, and how many of
        // them a sum's pass writes out.
        let arms: &[(&'static str, &str, &str, usize)] = if run.sum.is_some() {
            &[("Vector256", "Vector256<double>", "4", 4), ("Vector128", "Vector128<double>", "2", 2)]
        } else {
            &[("Vector", "Vector<double>", "Vector<double>.Count", 0)]
        };
        let pad = " ".repeat(indent);
        let trip = scalar(&run.trip);
        let mut out = String::new();
        for (arm, &(lib, vector, count, width)) in arms.iter().enumerate() {
            let lanes = WideText { run: &run, lib, scalar: &scalar, int: &int, fs: &fs, width, fixed: std::cell::RefCell::new(Vec::new()) };
            let pass = lanes.pass(&format!("{pad}            "));
            let _ = writeln!(out, "{}if( {lib}.IsHardwareAccelerated ) {{", if arm == 0 { pad.as_str() } else { " else " });
            let _ = writeln!(out, "{pad}   int _vn = {trip}{};", if run.sets_locals() { " - 1" } else { "" });
            let _ = writeln!(out, "{pad}   if( _vn >= {count} ) {{");
            for (j, (array, at)) in run.reads.iter().enumerate() {
                let _ = writeln!(out, "{pad}      var _vi{j} = {array}.Slice({}, _vn);", name(at));
            }
            for (k, (array, at)) in run.outs.iter().enumerate() {
                let _ = writeln!(out, "{pad}      var _vo{k} = {array}.Slice({}, _vn);", name(at));
            }
            let mut apart: Vec<String> = Vec::new();
            for (j, (array, at)) in run.reads.iter().enumerate() {
                for (k, out) in run.outs.iter().enumerate() {
                    if (*array, *at) != *out {
                        apart.push(format!("!StoresAhead(_vi{j}, _vo{k})"));
                    }
                }
            }
            if apart.is_empty() {
                let _ = writeln!(out, "{pad}      {{");
            } else {
                let _ = writeln!(out, "{pad}      if( {} ) {{", apart.join(" && "));
            }
            // Each slice cut to the first's length: one loop test proves them all.
            let first = "_vr0.Length";
            for j in 0..run.reads.len() {
                let cut = if j == 0 { String::new() } else { format!(".Slice(0, {first})") };
                let _ = writeln!(out, "{pad}         var _vr{j} = MemoryMarshal.Cast<double, {vector}>(_vi{j}){cut};");
            }
            if run.sum.is_none() {
                for k in 0..run.outs.len() {
                    let _ = writeln!(out, "{pad}         var _vw{k} = MemoryMarshal.Cast<double, {vector}>(_vo{k}).Slice(0, {first});");
                }
            }
            for (k, v) in lanes.fixed.borrow().iter().enumerate() {
                let _ = writeln!(out, "{pad}         var _vc{k} = {lib}.Create({v});");
            }
            let _ = writeln!(out, "{pad}         for( int _vk = 0; _vk < {first}; _vk++ ) {{");
            out.push_str(&pass);
            let _ = writeln!(out, "{pad}         }}");
            let _ = writeln!(out, "{pad}         _vn = {first} * {count};");
            for (v, step) in &run.steps {
                let _ = writeln!(out, "{pad}         {} {} _vn;", name(v), if *step > 0 { "+=" } else { "-=" });
            }
            let _ = writeln!(out, "{pad}      }}");
            let _ = writeln!(out, "{pad}   }}");
            let _ = write!(out, "{pad}}}");
        }
        out.push('\n');
        Some(out)
    }

    fn plain_while(&self, condition: &Expr, body: &[Statement], indent: usize) -> String {
        let pad = " ".repeat(indent);
        let mut hoisted = Vec::new();
        let mut cnt = self.ctx.inline_counter.get();
        let new_condition =
            hoist_block_helpers(condition, self.helpers, &mut hoisted, &mut cnt, CANDLE_FNS);
        self.ctx.inline_counter.set(cnt);
        let mut out = render_hoisted_blocks(
            &hoisted, indent, self.ctx, self.enums, self.registry, self.helpers,
        );
        let cond_str = render_expr(&new_condition, self.ctx, self.registry, self.helpers);
        let cond_cs = if is_boolean_expr(&new_condition, self.helpers) {
            cond_str
        } else {
            format!("({cond_str}) != 0")
        };
        out.push_str(&format!("{pad}while( {cond_cs} ) {{\n"));
        out.push_str(&self.in_loop(body, || body.iter().map(|s| self.walk_stmt(s, indent + 3)).collect()));
        out.push_str(&format!("{pad}}}\n"));
        out
    }

    /// Shared `if` tail (then-body + else branch with `} else if` collapse).
    fn render_if_tail(
        &self,
        then_body: &[Statement],
        else_body: &[Statement],
        indent: usize,
    ) -> String {
        let pad = " ".repeat(indent);
        let mut out = String::new();
        for s in then_body {
            out.push_str(&self.walk_stmt(s, indent + 3));
        }
        if else_body.is_empty() {
            out.push_str(&format!("{pad}}}\n"));
        } else {
            let code_start = else_body
                .iter()
                .position(|s| !matches!(s, Statement::Comment(_)))
                .unwrap_or(else_body.len());
            let is_else_if = else_body.len() - code_start == 1
                && matches!(else_body.get(code_start), Some(Statement::If { .. }));
            if is_else_if {
                // The `} else if` collapse pastes the walked inner `if`
                // unbraced after `else` — but the float-overload comparison
                // fold can dissolve that inner `if` into bare statements or
                // nothing, and `} else <bare>` either lets statements escape
                // the else or dangles onto the next sibling. Collapse only
                // when the walk still starts with an `if(`; otherwise fall
                // through to the braced form.
                let temps = self.ctx.inline_counter.get();
                let inner = self.walk_stmt(&else_body[code_start], indent);
                if inner.trim_start().starts_with("if(") {
                    for c in &else_body[..code_start] {
                        out.push_str(&self.walk_stmt(c, indent));
                    }
                    out.push_str(&format!("{pad}}} else "));
                    out.push_str(inner.trim_start());
                    return out;
                }
                self.ctx.inline_counter.set(temps);
            }
            out.push_str(&format!("{pad}}} else {{\n"));
            for s in else_body {
                out.push_str(&self.walk_stmt(s, indent + 3));
            }
            out.push_str(&format!("{pad}}}\n"));
        }
        out
    }
}

impl StatementEmitter for CsStmt<'_> {
    fn comment(&self, lines: &[String], indent: usize) -> String {
        super::stmt_walk::block_comment(lines, indent)
    }

    fn circ_buf(&self, op: &CircBuf, indent: usize) -> String {
        let pad = " ".repeat(indent);
        match op {
            // Prolog: arrays + index/bound declared at the function top by the
            // decl pass. Destroy: GC-managed — no explicit free.
            CircBuf::Prolog { .. } | CircBuf::Destroy { .. } => String::new(),
            // Advance with conditional reset (not modulo) — matches the reference macro.
            CircBuf::Next { id } => {
                format!("{pad}{id}_Idx++;\n{pad}if( {id}_Idx > maxIdx_{id} ) {{ {id}_Idx = 0; }}\n")
            }
            // Runtime-sized: allocate each array to `size` (new arrays zero-fill).
            CircBuf::Init { id, layout, size } => {
                let sz = render_expr(size, self.ctx, self.registry, self.helpers);
                let mut s = String::new();
                // The size is derived, so < 1 is a logic defect rather than an allocation
                // failure: same code as C's TA_INTERNAL_ERROR(137) (#178).
                s.push_str(&format!("{pad}if( {sz} < 1 ) return RetCode.InternalError;\n"));
                for (arr, t) in circbuf_arrays(id, layout) {
                    s.push_str(&format!("{pad}{arr} = new {}[{sz}];\n", cs_circbuf_elem(&t)));
                }
                s.push_str(&format!("{pad}maxIdx_{id} = ({sz})-1;\n"));
                s.push_str(&format!("{pad}{id}_Idx = 0;\n"));
                s
            }
            // Always the static capacity; bound was seeded in the prolog (maxIdx + 1).
            CircBuf::InitLocalOnly { id, layout } => {
                let mut s = String::new();
                for (arr, t) in circbuf_arrays(id, layout) {
                    s.push_str(&format!(
                        "{pad}{arr} = new {}[maxIdx_{id}+1];\n",
                        cs_circbuf_elem(&t)
                    ));
                }
                s
            }
        }
    }

    fn var_decl(&self, var_type: &VarType, name: &str, init: &Option<Expr>, indent: usize) -> String {
        let pad = " ".repeat(indent);
        // Top-level VarDecls are emitted by the function renderer and skipped
        // before calling render_statement. This arm handles block-scoped
        // VarDecls (inside while/for/if bodies).
        let type_str = match var_type {
            VarType::RealArray(size) => {
                return format!("{pad}double[] {name} = new double[{size}];\n");
            }
            VarType::IntArray(size) => {
                return format!("{pad}int[] {name} = new int[{size}];\n");
            }
            _ => cs_type_str(var_type),
        };
        if let Some(init_expr) = init {
            let mut hoisted_vec = Vec::new();
            let mut cnt = self.ctx.inline_counter.get();
            let new_init = hoist_block_helpers(
                init_expr, self.helpers, &mut hoisted_vec, &mut cnt, CANDLE_FNS,
            );
            self.ctx.inline_counter.set(cnt);
            let mut out = render_hoisted_blocks(
                &hoisted_vec, indent, self.ctx, self.enums, self.registry, self.helpers,
            );
            let init_str = render_expr(&new_init, self.ctx, self.registry, self.helpers);
            out.push_str(&format!("{pad}{type_str} {name} = {init_str};\n"));
            out
        } else {
            format!("{pad}{type_str} {name};\n")
        }
    }

    fn assign(&self, target: &Expr, value: &Expr, compound: bool, indent: usize) -> String {
        if let (Expr::Var(name), Expr::FuncCall(f, args)) = (target, value) {
            let element = self.ctx.pooled.and_then(|p| p.get(name));
            if let (Some(element), Some(StdlibFn::Malloc), [size]) = (element, StdlibFn::from_name(f), args.as_slice()) {
                let pad = " ".repeat(indent);
                let size = render_expr(size, self.ctx, self.registry, self.helpers);
                let pool = format!("System.Buffers.ArrayPool<{element}>.Shared");
                return format!(
                    "{pad}_rent_{name} = {pool}.Rent((int)({size}));\n{pad}{name} = _rent_{name}.AsSpan(0, (int)({size}));\n"
                );
            }
        }
        let recurrent = matches!(target, Expr::Var(n) if is_recurrent_select_target(n, self.ctx));
        let outer = self.ctx.plain_selects.replace(recurrent || self.ctx.plain_selects.get());
        let out = self.assign_unscoped(target, value, compound, indent);
        self.ctx.plain_selects.set(outer);
        out
    }

    fn expr_stmt(&self, e: &Expr, indent: usize) -> String {
        let pad = " ".repeat(indent);
        // Skip bare variable statements (no side effects).
        if matches!(e, Expr::Var(_)) {
            return String::new();
        }
        if let Expr::FuncCall(fname, args) = e {
            // Check if helper inlines to a bare variable (identity helper)
            if let Some(helper) = self.helpers.get(fname) {
                if let Some(inlined) = try_inline_expr(helper, args) {
                    if matches!(inlined, Expr::Var(_)) {
                        return String::new();
                    }
                }
            }
            let rendered = render_func_call(fname, args, self.ctx, self.registry, self.helpers);
            // Skip empty renders (e.g. free() returns "")
            if rendered.is_empty() {
                return String::new();
            }
            return format!("{pad}{rendered};\n");
        }
        String::new()
    }

    fn while_loop(&self, condition: &Expr, body: &[Statement], indent: usize) -> String {
        if let Some(out) = self.run_kernel(condition, body, indent) {
            return out;
        }
        let Some((helper, j, bound)) = shift_run(condition, body).filter(|_| self.ctx.batch) else {
            if let Some(lanes) = self.wide_run(condition, body, None, indent) {
                let rest = self.windowed(None, condition, body, None, false, indent);
                return lanes + &rest.unwrap_or_else(|| self.plain_while(condition, body, indent));
            }
            if let Some(out) = self.windowed(None, condition, body, None, true, indent) {
                return out;
            }
            return self.plain_while(condition, body, indent);
        };
        let Some(Statement::Assign { target, .. }) = body.iter().find(|s| !matches!(s, Statement::Comment(_))) else {
            return self.plain_while(condition, body, indent);
        };
        let j = render_expr(&Expr::Var(j.to_string()), self.ctx, self.registry, self.helpers);
        let store = render_expr(target, self.ctx, self.registry, self.helpers);
        let Some(array) = store.strip_suffix(&format!("[{j}]")) else {
            return self.plain_while(condition, body, indent);
        };
        let e = render_expr(bound, self.ctx, self.registry, self.helpers);
        let pad = " ".repeat(indent);
        let term = if matches!(bound, Expr::Var(_) | Expr::IntLiteral(_)) { e.clone() } else { format!("({e})") };
        let run = if helper == "ShiftDown" { format!("{term} - {j}") } else { format!("{j} - {term}") };
        format!(
            "{pad}if( {run} >= {SHIFT_COPY_MIN} ) {{\n{pad}   {helper}({array}, {j}, {e});\n{pad}   {j} = {e};\n{pad}}} else {{\n{}{pad}}}\n",
            self.plain_while(condition, body, indent + 3)
        )
    }

    fn do_while(&self, condition: &Expr, body: &[Statement], indent: usize) -> String {
        let pad = " ".repeat(indent);
        // Hoisted blocks go INSIDE the loop body (before the closing
        // `} while(cond)`) so they execute each iteration.
        let mut hoisted = Vec::new();
        let mut cnt = self.ctx.inline_counter.get();
        let new_condition =
            hoist_block_helpers(condition, self.helpers, &mut hoisted, &mut cnt, CANDLE_FNS);
        self.ctx.inline_counter.set(cnt);
        let mut out = format!("{pad}do {{\n");
        out.push_str(&self.in_loop(body, || body.iter().map(|s| self.walk_stmt(s, indent + 3)).collect()));
        out.push_str(&render_hoisted_blocks(
            &hoisted, indent + 3, self.ctx, self.enums, self.registry, self.helpers,
        ));
        let cond_str = render_expr(&new_condition, self.ctx, self.registry, self.helpers);
        let cond_cs = if is_boolean_expr(&new_condition, self.helpers) {
            cond_str
        } else {
            format!("({cond_str}) != 0")
        };
        out.push_str(&format!("{pad}}} while( {cond_cs} );\n"));
        out
    }

    #[allow(clippy::too_many_lines, clippy::cognitive_complexity)]
    fn if_stmt(
        &self,
        condition: &Expr,
        then_body: &[Statement],
        else_body: &[Statement],
        cond_comments: &[Option<Vec<String>>],
        indent: usize,
    ) -> String {
        let (condition, unlikely) = super::builtins::strip_unlikely(condition);
        let pad = " ".repeat(indent);
        // Skip post-allocation null-check blocks (dead code — `new` never returns null)
        if contains_alloc_err_return(then_body) {
            return String::new();
        }
        // Single-precision comparison fold: a float[]-input vs double[] identity
        // test cannot hold and does not even compile in C#; fold the statement
        // (Java renders `false` instead — same dead code, different language
        // tolerance for it: C# raises CS0162 under -warnaserror).
        if self.ctx.single_precision {
            let inputs = self.ctx.float_input_params;
            let leaf = |e: &Expr| float_cmp_leaf(e, inputs);
            match fold_cond(condition, &leaf) {
                CondFold::Known(taken) => {
                    let kept = if taken { then_body } else { else_body };
                    return kept.iter().map(|s| self.walk_stmt(s, indent)).collect();
                }
                CondFold::Open { expr, changed: true } => {
                    let rebuilt = Statement::If {
                        condition: expr,
                        then_body: then_body.to_vec(),
                        else_body: else_body.to_vec(),
                        cond_comments: Vec::new(),
                    };
                    return self.walk_stmt(&rebuilt, indent);
                }
                CondFold::Open { changed: false, .. } => {}
            }
        }
        if cond_comments.is_empty() {
            if let Some(step) = self.ctx.fma.and_then(|sets| super::select_rule::admitted_step(condition, then_body, else_body, sets)) {
                let (target, value) = if self.ctx.loop_depth.get() > 0 {
                    super::select_rule::addend_form(&step)
                } else {
                    super::select_rule::parallel_form(&step)
                };
                return self.assign(&target, &value, false, indent);
            }
        }
        if let Some((max, [fresh, bound, x])) = super::select_rule::released_clamp(condition, then_body, else_body, self.ctx.loop_depth.get() > 0) {
            if cond_comments.is_empty() && !unlikely && compares_reals(fresh, bound, self.ctx) && compares_reals(x, bound, self.ctx) {
                let (b, op) = (Box::new(bound.clone()), if max { BinOp::Less } else { BinOp::Greater });
                let pick = Expr::Ternary(Box::new(Expr::BinOp(Box::new(x.clone()), op, b.clone())), Box::new(fresh.clone()), b);
                let helper = if max { "MaxGt" } else { "MinLt" };
                let r = |e: &Expr| render_expr(e, self.ctx, self.registry, self.helpers);
                return format!("{pad}{} = {helper}({}, {});\n", r(bound), r(fresh), r(&pick));
            }
        }
        if let Some(out) = self.if_as_select(condition, then_body, else_body, cond_comments, indent) {
            return out;
        }
        if let Some(out) = self.if_as_picks(condition, then_body, else_body, cond_comments, indent) {
            return out;
        }
        // Split `if(A && B)` into nested `if(A) { if(B)` when both sides
        // contain a candle helper call — preserves short-circuit evaluation.
        if let Expr::BinOp(left, BinOp::And, right) = condition {
            if expr_directly_contains_candle_call(left)
                && expr_directly_contains_candle_call(right)
            {
                let (outer_comments, inner_comments) = super::common::split_cond_comments(left, right, cond_comments);
                let inner_if = Statement::If {
                    condition: *right.clone(),
                    then_body: then_body.to_vec(),
                    else_body: else_body.to_vec(),
                    cond_comments: inner_comments,
                };
                let outer_if = Statement::If {
                    condition: *left.clone(),
                    then_body: vec![inner_if],
                    else_body: else_body.to_vec(),
                    cond_comments: outer_comments,
                };
                return self.walk_stmt(&outer_if, indent);
            }
        }
        // Inline per-leaf comments: render the condition's boolean spine
        // multi-line, one leaf per line with its comment. `render_cond_tree`
        // emits nothing whose token stream differs from the flat form below.
        if !cond_comments.is_empty() {
            let mut hoisted = Vec::new();
            let counter0 = self.ctx.inline_counter.get();
            let mut cnt = counter0;
            let new_condition = hoist_block_helpers(condition, self.helpers, &mut hoisted, &mut cnt, CANDLE_FNS);
            self.ctx.inline_counter.set(cnt);
            // Both hooks restate `binop`'s operand rules for one child.
            let operand = |o: &Expr, op: &BinOp, is_right: bool| {
                let s = render_expr(o, self.ctx, self.registry, self.helpers);
                if matches!(op, BinOp::And | BinOp::Or) && is_int_bitwise(o) {
                    format!("({s}) != 0")
                } else {
                    wrap_child(s, o, binop_prec(op), is_right)
                }
            };
            let wraps = |o: &Expr, op: &BinOp, is_right: bool| {
                let (cp, pp) = (expr_prec(o), binop_prec(op));
                cp < pp || (cp == pp && is_right)
            };
            // The flat path coerces a non-boolean condition here, outside the
            // operand rules — so this, not the bare render, is what the
            // token-identity check has to be measured against.
            let rendered = render_expr(&new_condition, self.ctx, self.registry, self.helpers);
            let flat = if is_boolean_expr(&new_condition, self.helpers) {
                rendered
            } else {
                format!("({rendered}) != 0")
            };
            if let Some(cond_text) = super::stmt_walk::render_cond_tree(
                &new_condition,
                cond_comments,
                &super::stmt_walk::CondHooks { operand: &operand, wraps: &wraps },
                &flat,
                &" ".repeat(indent + 4),
                " )",
                true,
            ) {
                let mut out = render_hoisted_blocks(
                    &hoisted, indent, self.ctx, self.enums, self.registry, self.helpers,
                );
                out.push_str(&format!("{pad}if( "));
                out.push_str(&cond_text);
                out.push_str(&format!("{pad}{{\n"));
                out.push_str(&self.render_if_tail(then_body, else_body, indent));
                return out;
            }
            // Falling through re-hoists from scratch; rewind so the names match.
            self.ctx.inline_counter.set(counter0);
        }
        // Hoist multi-statement helpers from the condition expression
        let mut hoisted = Vec::new();
        let mut cnt = self.ctx.inline_counter.get();
        let new_condition =
            hoist_block_helpers(condition, self.helpers, &mut hoisted, &mut cnt, CANDLE_FNS);
        self.ctx.inline_counter.set(cnt);
        let mut out = render_hoisted_blocks(
            &hoisted, indent, self.ctx, self.enums, self.registry, self.helpers,
        );
        let cond_str = render_expr(&new_condition, self.ctx, self.registry, self.helpers);
        let cond_cs = if is_boolean_expr(&new_condition, self.helpers) {
            cond_str
        } else {
            format!("({cond_str}) != 0")
        };
        out.push_str(&format!("{pad}if( {cond_cs} ) {{\n"));
        out.push_str(&self.render_if_tail(then_body, else_body, indent));
        out
    }

    fn return_stmt(&self, value: &Option<Expr>, indent: usize) -> String {
        let pad = " ".repeat(indent);
        // `return macd(...)` -- the tail-call form of a cross-indicator call.
        if let Some(Expr::FuncCall(fname, cargs)) = value {
            if self.registry.contains(fname) {
                if let Some(block) =
                    render_cross_indicator_call(fname, cargs, indent, self.ctx, self.registry, self.helpers)
                {
                    return format!("{block}{pad}return RetCode.Success ;\n");
                }
            }
        }
        match value {
            Some(expr) => {
                let rendered = render_return_expr(expr, self.ctx, self.registry, self.helpers);
                format!("{pad}return {rendered} ;\n")
            }
            None => format!("{pad}return ;\n"),
        }
    }

    fn for_loop(&self, var: &str, count: &Expr, body: &[Statement], indent: usize) -> String {
        let pad = " ".repeat(indent);
        let mut out = format!(
            "{}for( {} = {}; {} > 0; {}-- ) {{\n",
            pad,
            var,
            render_expr(count, self.ctx, self.registry, self.helpers),
            var,
            var,
        );
        out.push_str(&self.in_loop(body, || body.iter().map(|s| self.walk_stmt(s, indent + 3)).collect()));
        out.push_str(&format!("{pad}}}\n"));
        out
    }

    fn for_c(
        &self,
        init: &Statement,
        condition: &Expr,
        update: &Statement,
        body: &[Statement],
        indent: usize,
    ) -> String {
        if let Some(lanes) = self.wide_count(condition, body, update, indent) {
            return self.walk_stmt(init, indent) + &lanes + &self.plain_for_c(None, condition, update, body, indent);
        }
        if let Some(lanes) = self.wide_run(condition, body, Some(update), indent) {
            let mut out: String = match init {
                Statement::Block { body } => body.iter().map(|s| self.walk_stmt(s, indent)).collect(),
                one => self.walk_stmt(one, indent),
            };
            out.push_str(&lanes);
            let rest = self.windowed(None, condition, body, Some(update), false, indent);
            out.push_str(&rest.unwrap_or_else(|| self.plain_for_c(None, condition, update, body, indent)));
            return out;
        }
        if let Some(out) = self.windowed(Some(init), condition, body, Some(update), true, indent) {
            return out;
        }
        self.plain_for_c(Some(init), condition, update, body, indent)
    }

    fn switch(
        &self,
        expr: &Expr,
        cases: &[(String, Vec<Statement>)],
        default: &[Statement],
        indent: usize,
    ) -> String {
        let pad = " ".repeat(indent);
        let mut hoisted = Vec::new();
        let mut cnt = self.ctx.inline_counter.get();
        let new_expr = hoist_block_helpers(expr, self.helpers, &mut hoisted, &mut cnt, CANDLE_FNS);
        self.ctx.inline_counter.set(cnt);
        let mut out = render_hoisted_blocks(
            &hoisted, indent, self.ctx, self.enums, self.registry, self.helpers,
        );
        out.push_str(&format!(
            "{}switch( {} )\n{}{{\n",
            pad,
            render_expr(&new_expr, self.ctx, self.registry, self.helpers),
            pad
        ));
        for (label, case_body) in cases {
            let cs_label = render_csharp_switch_label(label, self.enums);
            out.push_str(&format!("{pad}case {cs_label}:\n"));
            for s in case_body {
                out.push_str(&self.walk_stmt(s, indent + 3));
            }
            out.push_str(&format!("{pad}   break;\n"));
        }
        if !default.is_empty() {
            out.push_str(&format!("{pad}default:\n"));
            for s in default {
                out.push_str(&self.walk_stmt(s, indent + 3));
            }
            out.push_str(&format!("{pad}   break;\n"));
        }
        out.push_str(&format!("{pad}}}\n"));
        out
    }
}

pub(crate) fn render_statement_ctx(
    stmt: &Statement,
    indent: usize,
    ctx: &CsRenderCtx,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    CsStmt { ctx, enums, registry, helpers }.walk_stmt(stmt, indent)
}

/// Enum switch case labels are QUALIFIED (`case MAType.SMA:`) — the exact
/// inverse of `render_java_switch_label`, which must strip the qualifier for
/// pre-21 JDKs. C# requires the qualified form.
pub(crate) fn render_csharp_switch_label(label: &str, enums: &HashMap<String, EnumDef>) -> String {
    if let Some((def, variant)) = lookup_variant(label, enums) {
        def.member_path(&variant.name, crate::ir::Lang::CSharp)
    } else {
        label.to_string()
    }
}

/// Emit a cross-indicator call to the callee's PUBLIC overload (#236 step 3).
///
/// C# distinguishes its two tiers by OVERLOAD, not by name: the C-shaped one
/// carries `out int outBegIdx, out int outNBElement` and the public one does
/// not. So dropping those two arguments IS the switch -- there is nothing to
/// rename. See `render_cross_indicator_call` in the Java backend for why the
/// out-parameters are found positionally, and
/// `ir_cleanup::drop_answered_cross_call_guards` for what becomes of the
/// `if( retCode != Success )` that follows.
/// Where a cross-indicator call's out-meta pair sits, and the admission test for
/// the whole rewrite: `None` means this shape is not understood and the call
/// falls through to the plain renderer, where the caller's `retCode` really does
/// carry the callee's code.
///
/// The renderer and `drop_answered_cross_call_guards` must agree about that, or
/// a folded guard would swallow a live rejection. The bound is `n_out + 2` here
/// and `n_out + 4` in Rust, which also applies a shape check -- an argument list
/// in the gap is admitted here and declined there, so do not share this.
pub(super) fn cross_call_split(
    fname: &str,
    args: &[Expr],
    registry: &Registry,
) -> Option<usize> {
    let n_out = registry.callee_outputs(fname).len();
    if n_out == 0 || args.len() < n_out + 2 {
        return None;
    }
    Some(args.len() - n_out - 2)
}

fn render_cross_indicator_call(
    fname: &str,
    args: &[Expr],
    indent: usize,
    ctx: &CsRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> Option<String> {
    let split = cross_call_split(fname, args, registry)?;
    let pad = " ".repeat(indent);
    let public = registry.resolve_call(fname, Lang::CSharp);

    let mut call_args: Vec<String> = Vec::new();
    for a in args[..split].iter().chain(args[split + 2..].iter()) {
        call_args.push(render_expr(a, ctx, registry, helpers));
    }

    let n = ctx.inline_counter.get();
    ctx.inline_counter.set(n + 1);
    let tmp = format!("_xr{n}");
    let beg = out_meta_target(&args[split], ctx, registry, helpers);
    let nb = out_meta_target(&args[split + 1], ctx, registry, helpers);
    Some(format!(
        "{pad}OutRange {tmp} = {public}({});\n{pad}{beg} = {tmp}.BegIdx;\n{pad}{nb} = {tmp}.Count;\n",
        call_args.join(", ")
    ))
}

/// The `int` an out-parameter argument names, without the `out` the call site
/// would otherwise render.
fn out_meta_target(
    arg: &Expr,
    ctx: &CsRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    match arg {
        Expr::AddressOf(inner) => match inner.as_ref() {
            Expr::Var(n) => n.clone(),
            other => render_expr(other, ctx, registry, helpers),
        },
        Expr::Var(n) => n.clone(),
        other => render_expr(other, ctx, registry, helpers),
    }
}

fn render_assign_target(
    expr: &Expr,
    ctx: &CsRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    match expr {
        Expr::Var(name) => {
            if ctx.double_address_of_vars.contains(name) {
                format!("{name}[0]")
            } else {
                name.clone()
            }
        }
        Expr::ArrayAccess(name, idx) => match super::window::marker_of(idx) {
            Some((j, d)) => lane_access(j, d, ctx),
            None => format!("{}[{}]", name, render_expr(idx, ctx, registry, helpers)),
        },
        _ => render_expr(expr, ctx, registry, helpers),
    }
}

/// An `int` expression a window's pass count may be taken from.
fn cs_int_expr(e: &Expr, ints: &HashSet<String>) -> bool {
    match e {
        Expr::IntLiteral(_) => true,
        Expr::Var(n) => ints.contains(n),
        Expr::BinOp(l, BinOp::Add | BinOp::Sub, r) => cs_int_expr(l, ints) && cs_int_expr(r, ints),
        _ => false,
    }
}

/// `endIdx` and every name assigned a value that reads one of them.
fn from_end(body: &[Statement]) -> std::collections::BTreeSet<String> {
    let mut found = std::collections::BTreeSet::from(["endIdx".to_string()]);
    loop {
        let known = found.len();
        streaming::for_each_stmt(body, &mut |s| {
            let (name, value) = match s {
                Statement::Assign { target: Expr::Var(n), value, .. } => (n, value),
                Statement::VarDecl { name, init: Some(v), .. } => (name, v),
                _ => return,
            };
            let mut read = std::collections::BTreeSet::new();
            crate::stability::collect_vars(value, &mut read);
            if !read.is_disjoint(&found) {
                found.insert(name.clone());
            }
        });
        if found.len() == known {
            return found;
        }
    }
}

/// The names a batch body's windows may use ([`CsWindows`]).
fn batch_windows(func: &FuncDef, body: &[Statement], matype_vars: &HashSet<String>, carried: bool) -> CsWindows {
    let mut ints: HashSet<String> = ["startIdx", "endIdx"].iter().map(|n| (*n).to_string()).collect();
    ints.extend(func.optional_inputs.iter().filter(|o| o.param_type == ParamType::Integer).map(|o| o.name.clone()));
    let mut spans: HashSet<String> = func.inputs.iter().map(|p| p.name.clone()).chain(func.outputs.iter().map(|p| p.name.clone())).collect();
    for s in body {
        if let Statement::VarDecl { var_type, name, .. } = s {
            match var_type {
                VarType::Integer | VarType::Index if !matype_vars.contains(name) => {
                    ints.insert(name.clone());
                }
                VarType::RealPointer | VarType::IntPointer => {
                    spans.insert(name.clone());
                }
                _ => {}
            }
        }
    }
    let real = |t: &ParamType| *t != ParamType::Integer;
    let real_inputs = func.inputs.iter().filter(|p| real(&p.param_type)).map(|p| p.name.clone()).collect();
    let real_outputs = func.outputs.iter().filter(|p| real(&p.param_type)).map(|p| p.name.clone()).collect();
    let mut reals: HashSet<String> = func.optional_inputs.iter().filter(|o| o.param_type == ParamType::Real).map(|o| o.name.clone()).collect();
    reals.extend(body.iter().filter_map(|s| match s {
        Statement::VarDecl { var_type: VarType::Real, name, .. } => Some(name.clone()),
        _ => None,
    }));
    CsWindows {
        ints,
        spans,
        real_inputs,
        real_outputs,
        depth: Cell::new(0),
        copy: Cell::new(0),
        reals,
        body: body.to_vec(),
        base: super::common::pascal_words(&func.name),
        kernels: std::cell::RefCell::new(Vec::new()),
        carried,
        from_end: from_end(body),
        carries: Cell::new(false),
        to_end: Cell::new(false),
        loop_helper: Cell::new(false),
        paced: Cell::new(false),
    }
}

/// Render a return expression, mapping known enum values to C# constants.
fn render_return_expr(
    expr: &Expr,
    ctx: &CsRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    if let Expr::Var(name) = expr {
        return match name.as_str() {
            "SUCCESS" => "RetCode.Success".to_string(),
            "BadParam" => "RetCode.BadParam".to_string(),
            "InsufficientHistory" => "RetCode.InsufficientHistory".to_string(),
            "OutOfRangeEndIndex" => "RetCode.OutOfRangeEndIndex".to_string(),
            "OutOfRangeStartIndex" => "RetCode.OutOfRangeStartIndex".to_string(),
            _ => render_expr(expr, ctx, registry, helpers),
        };
    }
    render_expr(expr, ctx, registry, helpers)
}

/// C#-backend leaf formatting for the shared [`ExprEmitter`] tree-walk.
struct CsExpr<'a> {
    ctx: &'a CsRenderCtx<'a>,
    registry: &'a Registry,
    helpers: &'a HelperRegistry,
}

impl ExprEmitter for CsExpr<'_> {
    fn var(&self, name: &str) -> String {
        let mapped = match name {
            "BAD_PARAM" => "RetCode.BadParam".to_string(),
            "SUCCESS" => "RetCode.Success".to_string(),
            "ALLOC_ERR" => "RetCode.AllocErr".to_string(),
            "INTERNAL_ERROR" => "RetCode.InternalError".to_string(),
            _ => self.ctx.matype_map.get(name).cloned().unwrap_or_else(|| name.to_string()),
        };
        if self.ctx.double_address_of_vars.contains(name) {
            format!("{mapped}[0]")
        } else {
            mapped
        }
    }

    fn array_access(&self, name: &str, idx: &Expr) -> String {
        let access = match super::window::marker_of(idx) {
            Some((j, d)) => lane_access(j, d, self.ctx),
            None => format!("{}[{}]", name, self.walk(idx)),
        };
        // Single-precision variants take float[] inputs but compute and store
        // in double. Widen each float input element as it is read (PR #33) —
        // C# evaluates float*float in float exactly as Java does.
        if self.ctx.single_precision && self.ctx.float_input_params.contains(name) {
            format!("(double){access}")
        } else {
            access
        }
    }

    fn binop(&self, left: &Expr, op: &BinOp, right: &Expr) -> String {
        // In single-precision variants a float[]-input vs double[] identity
        // comparison can never hold (and does not compile in C#). Statement
        // positions fold whole (see `if_stmt`); a remaining expression position
        // renders the constant.
        if self.ctx.single_precision && matches!(op, BinOp::Eq | BinOp::NotEq) {
            if let (Expr::Var(lname), Expr::Var(rname)) = (left, right) {
                let left_is_input = self.ctx.float_input_params.contains(lname.as_str());
                let right_is_input = self.ctx.float_input_params.contains(rname.as_str());
                if left_is_input != right_is_input {
                    return if matches!(op, BinOp::Eq) {
                        "false".to_string()
                    } else {
                        "true".to_string()
                    };
                }
            }
        }
        if fma::EMIT_FMA {
            if let Some(fs) = self.ctx.fma {
                if let Some((a, b, c)) = fma::fuse_operands(left, op, right, &fs.view()) {
                    return format!(
                        "Math.FusedMultiplyAdd({}, {}, {})",
                        self.walk(a),
                        self.walk(b),
                        self.walk(c)
                    );
                }
            }
        }
        let op_str = match op {
            BinOp::Add => "+",
            BinOp::Sub => "-",
            BinOp::Mul => "*",
            BinOp::Div => "/",
            BinOp::Mod => "%",
            BinOp::LessEq => "<=",
            BinOp::Less => "<",
            BinOp::Greater => ">",
            BinOp::GreaterEq => ">=",
            BinOp::Eq => "==",
            BinOp::NotEq => "!=",
            BinOp::And => "&&",
            BinOp::Or => "||",
            BinOp::BitwiseOr => "|",
            BinOp::BitwiseXor => "^",
            BinOp::BitwiseAnd => "&",
            BinOp::Shr => ">>",
            BinOp::Shl => "<<",
        };
        // Minimal parenthesization: C# shares C's operator precedence.
        let pp = binop_prec(op);
        // Integer-bitwise operand of a logical operator carries C truthiness:
        // it needs an explicit != 0 here.
        let logical = matches!(op, BinOp::And | BinOp::Or);
        let l = if logical && is_int_bitwise(left) {
            format!("({}) != 0", self.walk(left))
        } else {
            wrap_child(self.walk(left), left, pp, false)
        };
        let r = if logical && is_int_bitwise(right) {
            format!("({}) != 0", self.walk(right))
        } else {
            wrap_child(self.walk(right), right, pp, true)
        };
        format!("{l} {op_str} {r}")
    }

    fn cast(&self, var_type: &VarType, inner: &Expr) -> String {
        // `array_access` already widens a float input element read to double;
        // drop a redundant source-level `(double)` around such a read.
        if self.ctx.single_precision && matches!(var_type, VarType::Real) {
            if let Expr::ArrayAccess(name, _) = inner {
                if self.ctx.float_input_params.contains(name) {
                    return self.walk(inner);
                }
            }
        }
        let cs_type = cs_type_str(var_type);
        let s = self.walk(inner);
        let s = if expr_prec(inner) < 12 { format!("({s})") } else { s };
        format!("({cs_type}){s}")
    }

    fn not(&self, inner: &Expr) -> String {
        // C's logical `!` over an integer-bitwise value: `!` needs a boolean
        // operand here, so spell out the comparison.
        if is_int_bitwise(inner) {
            return format!("(({}) == 0)", self.walk(inner));
        }
        let s = self.walk(inner);
        if expr_prec(inner) < 12 {
            format!("!({s})")
        } else {
            format!("!{s}")
        }
    }

    fn bitwise_not(&self, inner: &Expr) -> String {
        let s = self.walk(inner);
        if expr_prec(inner) < 12 {
            format!("~({s})")
        } else {
            format!("~{s}")
        }
    }

    fn func_call(&self, name: &str, args: &[Expr]) -> String {
        render_func_call(name, args, self.ctx, self.registry, self.helpers)
    }

    fn pointer_deref(&self, name: &str) -> String {
        // `*outBegIdx` in C is a plain read/write of the `out int` param here;
        // a double taken by address is a `double[1]`, so `[0]`.
        if self.ctx.double_address_of_vars.contains(name) {
            format!("{name}[0]")
        } else {
            name.to_string()
        }
    }

    fn address_of(&self, inner: &Expr) -> String {
        match inner {
            // `&realLocal` binds to a callee's output-array parameter — the
            // local is a `double[1]`, passed bare.
            Expr::Var(name) if self.ctx.double_address_of_vars.contains(name) => name.clone(),
            // `&intLocal` binds to a callee's `out int` parameter.
            Expr::Var(name) => format!("out {name}"),
            // Anything else (e.g. `&arr[i]` in a memcpy arg) is decomposed by
            // its call-site handler before rendering; render the inner
            // expression bare as a fallback, exactly as Java does.
            _ => {
                let empty = HashSet::new();
                let inner_ctx = CsRenderCtx {
                    single_precision: self.ctx.single_precision,
                    double_address_of_vars: &empty,
                    float_input_params: self.ctx.float_input_params,
                    inline_counter: self.ctx.inline_counter,
                    fma: self.ctx.fma,
                    matype_map: self.ctx.matype_map.clone(),
                    plain_selects: Cell::new(self.ctx.plain_selects.get()),
                    in_reduction_loop: Cell::new(false),
                    loop_depth: Cell::new(0),
                    batch: self.ctx.batch,
                    pooled: self.ctx.pooled,
                    windows: self.ctx.windows,
                };
                render_expr(inner, &inner_ctx, self.registry, self.helpers)
            }
        }
    }

    fn post_increment(&self, inner: &Expr) -> String {
        format!("{}++", self.walk(inner))
    }

    fn post_decrement(&self, inner: &Expr) -> String {
        format!("{}--", self.walk(inner))
    }

    fn pre_increment(&self, inner: &Expr) -> String {
        format!("++{}", self.walk(inner))
    }

    fn pre_decrement(&self, inner: &Expr) -> String {
        format!("--{}", self.walk(inner))
    }

    fn ternary(&self, cond: &Expr, then_expr: &Expr, else_expr: &Expr) -> String {
        // Collapse `cond ? 1 : 0` / `cond ? 0 : 1` to a bare boolean expression
        // (is_boolean_expr consults the same rule).
        // A bitwise condition is integer-typed: collapsing would substitute the
        // mask value for C's 0/1, and `!` cannot apply. Wrap with != 0 instead.
        if !is_int_bitwise(cond) {
            match bool_ternary_collapse(then_expr, else_expr) {
                Some(BoolTernaryCollapse::Cond) => return self.walk(cond),
                Some(BoolTernaryCollapse::Negated) => return format!("!({})", self.walk(cond)),
                None => {}
            }
        }
        if let Some((helper, args)) = fp_select(cond, then_expr, else_expr, self.ctx) {
            let args: Vec<String> = args.iter().map(|a| self.walk(a)).collect();
            return format!("{helper}({})", args.join(", "));
        }
        let c = self.walk(cond);
        let t = self.walk(then_expr);
        let e = self.walk(else_expr);
        let c = if is_int_bitwise(cond) {
            format!("(({c}) != 0)")
        } else if matches!(cond, Expr::BinOp(..) | Expr::Ternary(..)) {
            format!("({c})")
        } else {
            c
        };
        let bare = |x: &Expr| match x {
            Expr::Ternary(c, t, e) => fp_select(c, t, e, self.ctx).is_some(),
            _ => true,
        };
        let t = if bare(then_expr) { t } else { format!("({t})") };
        let e = if bare(else_expr) { e } else { format!("({e})") };
        format!("{c} ? {t} : {e}")
    }
}

/// The `FpSelect.cs` helper, with its arguments, that returns the bits of
/// `cond ? then_expr : else_expr` for every input, if one does: RyuJIT turns
/// every floating-point ternary into a branch, and the helpers do not branch.
///
/// Only a strict `<`/`>` qualifies. `a >= b ? a : b` keeps the first operand
/// on a tie where MAXSD keeps the second, which differs on signed zero and NaN
/// without any gate noticing.
fn fp_select<'e>(
    cond: &'e Expr,
    then_expr: &'e Expr,
    else_expr: &'e Expr,
    ctx: &CsRenderCtx,
) -> Option<(&'static str, Vec<&'e Expr>)> {
    if ctx.plain_selects.get() {
        return None;
    }
    let Expr::BinOp(l, op, r) = cond else { return None };
    let gt = match op {
        BinOp::Greater => true,
        BinOp::Less => false,
        _ => return None,
    };
    let (l, r) = (l.as_ref(), r.as_ref());
    if !compares_reals(l, r, ctx) {
        return None;
    }
    if ![l, r, then_expr, else_expr].into_iter().all(is_pure_operand) {
        return None;
    }
    // `l > r ? r : l` is `r < l ? r : l`: the operands swap with the verdict.
    if streaming::exprs_equal(then_expr, l) && streaming::exprs_equal(else_expr, r) {
        return Some((if gt { "MaxGt" } else { "MinLt" }, vec![l, r]));
    }
    if streaming::exprs_equal(then_expr, r) && streaming::exprs_equal(else_expr, l) {
        return Some((if gt { "MinLt" } else { "MaxGt" }, vec![r, l]));
    }
    // A mask evaluates the kept arm unconditionally, so it must be a plain
    // operand that cannot throw.
    let is_zero = |e: &Expr| matches!(e, Expr::Literal(v) if v.to_bits() == 0);
    let is_plain = |e: &Expr| matches!(e, Expr::Var(_) | Expr::Literal(_));
    if is_zero(else_expr) && is_plain(then_expr) {
        return Some((if gt { "KeepIfGt" } else { "KeepIfLt" }, vec![l, r, then_expr]));
    }
    if is_zero(then_expr) && is_plain(else_expr) {
        return Some((if gt { "ZeroIfGt" } else { "ZeroIfLt" }, vec![l, r, else_expr]));
    }
    None
}

/// The locals a batch body gets from `malloc`, with their element type: the
/// ones it rents from the shared array pool.
///
/// The size is rendered twice, so it must only read.
fn pooled_scratch(body: &[Statement]) -> BTreeMap<String, &'static str> {
    let mut pooled = BTreeMap::new();
    let mut refused = Vec::new();
    for (name, size) in super::ir_cleanup::scratch_allocations(body) {
        let element = match find_sizeof_type(&size).as_deref() {
            Some("int") => "int",
            Some("float") => "float",
            _ => "double",
        };
        let reads_only = !streaming::expr_effect(&size, &|f| {
            MathFn::from_name(f).is_some() || matches!(StdlibFn::from_name(f), Some(StdlibFn::Sizeof))
        });
        if reads_only && pooled.get(&name).is_none_or(|seen| *seen == element) {
            pooled.insert(name, element);
        } else {
            refused.push(name);
        }
    }
    for name in refused {
        pooled.remove(&name);
    }
    pooled
}

fn is_reduction_body(body: &[Statement]) -> bool {
    body.iter().all(|s| match s {
        Statement::Assign { target, .. } => !matches!(target, Expr::ArrayAccess(..) | Expr::PointerDeref(_)),
        Statement::If { then_body, else_body, .. } => is_reduction_body(then_body) && is_reduction_body(else_body),
        Statement::Block { body } => is_reduction_body(body),
        Statement::Switch { cases, default, .. } => {
            cases.iter().all(|(_, b)| is_reduction_body(b)) && is_reduction_body(default)
        }
        Statement::While { .. }
        | Statement::DoWhile { .. }
        | Statement::For { .. }
        | Statement::ForC { .. }
        | Statement::Expr(_)
        | Statement::CircBuf(_) => false,
        _ => true,
    })
}

/// Runs shorter than this stay a loop: a copy is a call, and RyuJIT moves a few
/// elements faster in line.
const SHIFT_COPY_MIN: usize = 16;

/// `while( j < e ) { a[j] = a[j + 1]; j++; }` or its mirror image
/// `while( j > e ) { a[j] = a[j - 1]; j--; }`, which RyuJIT leaves as an
/// element loop where gcc emits `memmove`: the `ShiftRun.cs` helper that does
/// it as one copy, the index and the bound.
///
/// The bound is plain index arithmetic over other names, so it reads neither
/// the index nor the array being shifted.
fn shift_run<'e>(condition: &'e Expr, body: &'e [Statement]) -> Option<(&'static str, &'e str, &'e Expr)> {
    fn plain_index(e: &Expr, j: &str, array: &str) -> bool {
        match e {
            Expr::IntLiteral(_) => true,
            Expr::Var(n) => n != j && n != array,
            Expr::BinOp(l, BinOp::Add | BinOp::Sub, r) => plain_index(l, j, array) && plain_index(r, j, array),
            _ => false,
        }
    }
    let Expr::BinOp(idx, cmp @ (BinOp::Less | BinOp::Greater), bound) = condition else { return None };
    let Expr::Var(j) = idx.as_ref() else { return None };
    let (helper, step) = if matches!(cmp, BinOp::Less) { ("ShiftDown", BinOp::Add) } else { ("ShiftUp", BinOp::Sub) };
    let stepped = |e: &Expr| {
        matches!(e, Expr::BinOp(l, op, r)
            if *op == step
                && matches!(l.as_ref(), Expr::Var(n) if n == j)
                && matches!(r.as_ref(), Expr::IntLiteral(1)))
    };
    let mut code = body.iter().filter(|s| !matches!(s, Statement::Comment(_)));
    let (Some(store), Some(advance), None) = (code.next(), code.next(), code.next()) else { return None };
    let Statement::Assign { target: Expr::ArrayAccess(dst, at), value: Expr::ArrayAccess(src, from), compound: false } =
        store
    else {
        return None;
    };
    if dst != src || !matches!(at.as_ref(), Expr::Var(n) if n == j) || !stepped(from) {
        return None;
    }
    let advances = match advance {
        Statement::Assign { target: Expr::Var(n), value, .. } => n == j && stepped(value),
        Statement::Expr(Expr::PostIncrement(e) | Expr::PreIncrement(e)) => {
            step == BinOp::Add && matches!(e.as_ref(), Expr::Var(n) if n == j)
        }
        Statement::Expr(Expr::PostDecrement(e) | Expr::PreDecrement(e)) => {
            step == BinOp::Sub && matches!(e.as_ref(), Expr::Var(n) if n == j)
        }
        _ => false,
    };
    (advances && plain_index(bound, j, dst)).then_some((helper, j.as_str(), bound.as_ref()))
}

/// The names of a [`count_below`] loop.
struct CountBelow<'e> {
    n: &'e str,
    end: &'e str,
    count: &'e str,
    array: &'e str,
    pivot: &'e str,
}

/// `for( ; n >= 1; n-- ) if( array[end - n] < pivot ) count++;`, a count RyuJIT
/// keeps one element at a time.
fn count_below<'e>(condition: &'e Expr, body: &'e [Statement], update: &'e Statement) -> Option<CountBelow<'e>> {
    fn var(e: &Expr) -> Option<&str> {
        if let Expr::Var(v) = e { Some(v) } else { None }
    }
    let Expr::BinOp(n, BinOp::GreaterEq, one) = condition else { return None };
    let n = var(n).filter(|_| matches!(one.as_ref(), Expr::IntLiteral(1)))?;
    let [Statement::If { condition: Expr::BinOp(element, BinOp::Less, pivot), then_body, else_body, .. }] = wide_code(body)[..] else {
        return None;
    };
    let Expr::ArrayAccess(array, at) = element.as_ref() else { return None };
    let Expr::BinOp(end, BinOp::Sub, back) = at.as_ref() else { return None };
    let [step] = wide_code(then_body)[..] else { return None };
    let (count, 1) = wide_step(step)? else { return None };
    let (end, pivot) = (var(end)?, var(pivot)?);
    let apart = count != n && [end, pivot].iter().all(|v| *v != n && *v != count);
    (else_body.is_empty() && wide_step(update) == Some((n, -1)) && var(back) == Some(n) && apart)
        .then_some(CountBelow { n, end, count, array, pivot })
}

/// The names [`wide_loop`] asks the body about.
struct WideKinds<'a> {
    /// A span of `double` the loop may read.
    input: &'a dyn Fn(&str) -> bool,
    /// A `double` output span.
    output: &'a dyn Fn(&str) -> bool,
    /// A real scalar.
    real: &'a dyn Fn(&str) -> bool,
    /// An `int` scalar.
    int: &'a dyn Fn(&str) -> bool,
    fs: &'a fma::FmaCtx<'a>,
}

enum WideStep<'e> {
    /// A real local set from lanes.
    Set(&'e str, &'e Expr),
    /// `outs[.0][at] = .1`; behind the compare `.2`, `0.0` where it is `.3`.
    Store(usize, &'e Expr, Option<(&'e Expr, bool)>),
}

/// `sum += value` where the guard holds, if there is one, then `out[at] = sum`.
/// A compound add with the sum on the left renders `sum += t`; anything else
/// `sum = l + r` in the source's operand order.
struct WideSum<'e> {
    sum: &'e str,
    value: &'e Expr,
    /// The add as written, `sum` and `value` in their order.
    whole: &'e Expr,
    guard: Option<&'e Expr>,
    compound: bool,
    sum_first: bool,
}

struct WideLoop<'e> {
    /// Passes at loop entry; none when at most zero.
    trip: Expr,
    /// Each index the loop moves, by one per pass.
    steps: Vec<(&'e str, i64)>,
    /// The pass, in its order, short of the running sum.
    pass: Vec<WideStep<'e>>,
    sum: Option<WideSum<'e>>,
    /// `(array, index)` of each span read.
    reads: Vec<(&'e str, &'e str)>,
    /// `(array, index)` of each output stored, a running sum's last.
    outs: Vec<(&'e str, &'e str)>,
}

impl WideLoop<'_> {
    fn local(&self, n: &str) -> bool {
        self.pass.iter().any(|s| matches!(s, WideStep::Set(t, _) if *t == n))
    }

    fn sets_locals(&self) -> bool {
        self.pass.iter().any(|s| matches!(s, WideStep::Set(..)))
    }
}

/// A bar loop whose passes share nothing but a running sum, which RyuJIT runs
/// one bar at a time where a vector holds several: per pass, real locals set
/// from lanes and stores `out[o] = e`, a store possibly behind an ordered
/// compare of lanes with `0.0` on one arm; or, last, `s += e; out[o] = s`, the
/// add possibly behind such a compare; then the index steps. A lane is an
/// element at an index the loop moves forward by one, a literal, a scalar the
/// loop leaves alone, a local set earlier in the pass, or [`wide_expr`]'s
/// operations on lanes.
///
/// Each lane does the scalar pass's operations in its order, so it holds the
/// scalar's bits, and a compare treats NaN as the scalar test does. A vector
/// pass cannot skip: where the guard sends the store to `0.0` it stores
/// `+0.0`, and where it skips the add it adds `-0.0`, which leaves every sum
/// as it was, `-0.0` and NaN included.
#[allow(clippy::too_many_lines)]
fn wide_loop<'e>(
    cond: &'e Expr,
    body: &'e [Statement],
    update: Option<&'e Statement>,
    kinds: &WideKinds,
) -> Option<WideLoop<'e>> {
    let mut code = wide_code(body);
    if let Some(u) = update {
        code.extend(match u {
            Statement::Block { body } => wide_code(body),
            one => vec![one],
        });
    }
    let mut steps: Vec<(&str, i64)> = Vec::new();
    while let Some(step) = code.last().and_then(|s| wide_step(s)) {
        steps.push(step);
        code.pop();
    }
    let mut outs: Vec<(&str, &str)> = Vec::new();
    let mut bumped: Option<&str> = None;
    let index_of = |at: &'e Expr| match at {
        Expr::PostIncrement(v) => match v.as_ref() {
            Expr::Var(n) => Some((n.as_str(), true)),
            _ => None,
        },
        Expr::Var(n) => Some((n.as_str(), false)),
        _ => None,
    };
    let summed = wide_sum(&code);
    if let Some((_, _, s)) = &summed {
        let Expr::BinOp(l, _, r) = s.whole else { return None };
        if !(kinds.real)(s.sum) || (!(s.compound && s.sum_first) && wide_fused(l, r, kinds.fs).is_some()) {
            return None;
        }
        code.truncate(code.len() - 2);
    }
    let mut pass: Vec<WideStep> = Vec::new();
    for s in code {
        if let Statement::Assign { target: Expr::Var(t), value, compound: false } = s {
            pass.push(WideStep::Set(t.as_str(), value));
            continue;
        }
        let (out, at, value, guard) = wide_store(s)?;
        let (at, bump) = index_of(at)?;
        bumped = if bump { Some(at) } else { bumped };
        outs.push((out, at));
        pass.push(WideStep::Store(outs.len() - 1, value, guard));
    }
    let sum = match summed {
        Some((out, at, sum)) => {
            let (at, bump) = index_of(at)?;
            bumped = if bump { Some(at) } else { bumped };
            outs.push((out, at));
            Some(sum)
        }
        None => None,
    };
    steps.extend(bumped.map(|v| (v, 1)));
    // An unrolled loop copies well enough, and period 1 is all that copies.
    if sum.is_none() && pass.iter().all(|s| matches!(s, WideStep::Store(_, Expr::ArrayAccess(..), None))) {
        return None;
    }
    if outs.is_empty() || (sum.is_some() && outs.len() > 1) || (bumped.is_some() && outs.len() > 1) {
        return None;
    }

    let step_of = |v: &str| steps.iter().find(|(n, _)| *n == v).map(|(_, d)| *d);
    let mut locals: Vec<&str> = pass.iter().filter_map(|s| if let WideStep::Set(t, _) = s { Some(*t) } else { None }).collect();
    locals.sort_unstable();
    locals.dedup();
    let names: Vec<&str> = locals
        .iter()
        .copied()
        .chain(sum.iter().map(|s| s.sum))
        .chain(steps.iter().map(|(v, _)| *v))
        .chain(outs.iter().map(|(o, _)| *o))
        .collect();
    let mut unique = names.clone();
    unique.sort_unstable();
    unique.dedup();
    if unique.len() != names.len()
        || outs.iter().any(|(o, at)| step_of(at) != Some(1) || !(kinds.output)(o))
        || steps.iter().any(|(v, _)| !(kinds.int)(v))
        || locals.iter().any(|t| !(kinds.real)(t))
    {
        return None;
    }
    let assigned = |n: &str| names.contains(&n);

    // `out[o++] = in[o]` would read the stepped `o`.
    let ok_read = |a: &str, v: &str| (kinds.input)(a) && step_of(v) == Some(1) && bumped != Some(v);
    let ok_int = |n: &str| !assigned(n) && (kinds.int)(n);
    let mut reads: Vec<(&str, &str)> = Vec::new();
    let mut set_before: Vec<&str> = Vec::new();
    let mut stored = false;
    for s in &pass {
        let ok_var = |n: &str| set_before.contains(&n) || (!assigned(n) && (kinds.real)(n));
        let lanes = WideNames { var: &ok_var, int: &ok_int, read: &ok_read };
        let (value, guard) = match s {
            WideStep::Set(_, value) => (*value, None),
            WideStep::Store(_, value, guard) => (*value, guard.map(|(g, _)| g)),
        };
        // Computed in place, a vector store covers inputs the next bars of the
        // same pass have yet to read, so every load comes first.
        let mut loads = false;
        for e in std::iter::once(value).chain(guard) {
            streaming::walk_expr(e, &mut |x| loads |= matches!(x, Expr::ArrayAccess(..)));
        }
        if stored && loads {
            return None;
        }
        stored |= matches!(s, WideStep::Store(..));
        if !wide_expr(value, &lanes, &mut reads) || !guard.is_none_or(|g| wide_compare(g, &lanes, &mut reads)) {
            return None;
        }
        if let WideStep::Set(t, _) = s {
            set_before.push(t);
        }
    }
    if let Some(s) = &sum {
        let ok_var = |n: &str| set_before.contains(&n) || (!assigned(n) && (kinds.real)(n));
        let lanes = WideNames { var: &ok_var, int: &ok_int, read: &ok_read };
        if !wide_expr(s.value, &lanes, &mut reads) || !s.guard.is_none_or(|g| wide_compare(g, &lanes, &mut reads)) {
            return None;
        }
        // The adds stay one at a time, so only the divides of the addend gain.
        let mut divides = false;
        let mut look = |e: &Expr| {
            streaming::walk_expr(e, &mut |x| divides |= matches!(x, Expr::BinOp(_, BinOp::Div, r) if exact_inverse(r).is_none()));
        };
        look(s.value);
        for p in &pass {
            if let WideStep::Set(_, value) = p {
                look(value);
            }
        }
        if !divides {
            return None;
        }
    }
    if reads.is_empty() {
        return None;
    }
    let trip = wide_trip(cond, &step_of, &assigned)?;
    Some(WideLoop { trip, steps, pass, sum, reads, outs })
}

/// `body` with each `in[v++]` read at `v` and `v` stepped at its end, for each
/// `v` the body names nowhere else; `None` when it has no such read.
fn steps_after_reads(cond: &Expr, body: &[Statement], update: Option<&Statement>, input: &dyn Fn(&str) -> bool) -> Option<Vec<Statement>> {
    // Rewritten expression by expression, so what a branch or an inner loop
    // steps is refused below with every other name in one.
    let mut bumps: Vec<String> = Vec::new();
    let mut named: Vec<String> = Vec::new();
    let mut nested = false;
    for s in body.iter().chain(update) {
        let plain = matches!(s, Statement::Assign { .. } | Statement::Expr(_) | Statement::Comment(_));
        streaming::for_each_stmt(std::slice::from_ref(s), &mut |s| {
            streaming::walk_stmt_own_exprs(s, &mut |e| {
                streaming::walk_expr(e, &mut |x| match x {
                    Expr::Var(n) => named.push(n.clone()),
                    Expr::ArrayAccess(a, at) if input(a) => {
                        if let Expr::PostIncrement(v) = at.as_ref() {
                            if let Expr::Var(v) = v.as_ref() {
                                nested |= !plain;
                                bumps.push(v.clone());
                            }
                        }
                    }
                    _ => {}
                });
            });
        });
    }
    if bumps.is_empty() || nested || bumps.iter().any(|b| named.iter().filter(|n| *n == b).count() != 1) {
        return None;
    }
    let mut assigned = false;
    streaming::walk_expr(cond, &mut |x| assigned |= matches!(x, Expr::PostIncrement(_) | Expr::PreIncrement(_) | Expr::PostDecrement(_) | Expr::PreDecrement(_)));
    if assigned {
        return None;
    }
    let mut out = streaming::rewrite_stmts(
        body,
        &|e| match e {
            Expr::ArrayAccess(a, at) if input(&a) => match *at {
                Expr::PostIncrement(v) => Expr::ArrayAccess(a, v),
                at => Expr::ArrayAccess(a, Box::new(at)),
            },
            e => e,
        },
        &Some,
    );
    out.extend(bumps.into_iter().map(|v| Statement::Expr(Expr::PostIncrement(Box::new(Expr::Var(v))))));
    Some(out)
}

fn wide_code(list: &[Statement]) -> Vec<&Statement> {
    list.iter().filter(|s| !matches!(s, Statement::Comment(_))).collect()
}

/// `v += 1`, `v++` and the like: `v` and its step.
fn wide_step(s: &Statement) -> Option<(&str, i64)> {
    if let Some(step) = super::lockstep::as_step(s) {
        return Some(step);
    }
    let (e, d) = match s {
        Statement::Expr(Expr::PostIncrement(e) | Expr::PreIncrement(e)) => (e, 1),
        Statement::Expr(Expr::PostDecrement(e) | Expr::PreDecrement(e)) => (e, -1),
        _ => return None,
    };
    match e.as_ref() {
        Expr::Var(n) => Some((n.as_str(), d)),
        _ => None,
    }
}

/// `out[at] = value`.
fn wide_store_of(s: &Statement) -> Option<(&str, &Expr, &Expr)> {
    let Statement::Assign { target: Expr::ArrayAccess(out, at), value, compound: false } = s else { return None };
    Some((out.as_str(), at.as_ref(), value))
}

/// A store of a [`wide_loop`] pass: the output, its index as written, and what
/// [`WideStep::Store`] keeps of it.
#[allow(clippy::type_complexity)]
fn wide_store(s: &Statement) -> Option<(&str, &Expr, &Expr, Option<(&Expr, bool)>)> {
    let is_zero = |e: &Expr| matches!(e, Expr::Literal(v) if v.to_bits() == 0) || matches!(e, Expr::IntLiteral(0));
    if let Some((out, at, value)) = wide_store_of(s) {
        return Some((out, at, value, None));
    }
    let Statement::If { condition, then_body, else_body, .. } = s else { return None };
    let ([then_s], [else_s]) = (&wide_code(then_body)[..], &wide_code(else_body)[..]) else { return None };
    let ((out, at, x), (out2, at2, y)) = (wide_store_of(then_s)?, wide_store_of(else_s)?);
    if out != out2 || at != at2 {
        return None;
    }
    let (value, zero_when) = if is_zero(x) { (y, true) } else if is_zero(y) { (x, false) } else { return None };
    Some((out, at, value, Some((condition, zero_when))))
}

/// The running sum that ends a [`wide_loop`] pass, as its last two statements.
fn wide_sum<'e>(code: &[&'e Statement]) -> Option<(&'e str, &'e Expr, WideSum<'e>)> {
    let [.., prev, last] = code else { return None };
    let (out, at, Expr::Var(sum)) = wide_store_of(last)? else { return None };
    let (value, whole, guard, compound) = wide_add(prev, sum)?;
    let sum_first = matches!(whole, Expr::BinOp(l, ..) if matches!(l.as_ref(), Expr::Var(n) if n == sum));
    Some((out, at, WideSum { sum, value, whole, guard, compound, sum_first }))
}

/// `sum += e`, `sum = sum + e` or `sum = e + sum`, possibly behind a guard:
/// `e`, the whole sum, the guard, and whether the add is compound.
fn wide_add<'e>(s: &'e Statement, sum: &str) -> Option<(&'e Expr, &'e Expr, Option<&'e Expr>, bool)> {
    let (add, guard) = match s {
        Statement::If { condition, then_body, else_body, .. } if wide_code(else_body).is_empty() => {
            let [add] = wide_code(then_body)[..] else { return None };
            (add, Some(condition))
        }
        add => (add, None),
    };
    let Statement::Assign { target: Expr::Var(t), value: whole @ Expr::BinOp(l, BinOp::Add, r), compound } = add else {
        return None;
    };
    let e = match (l.as_ref(), r.as_ref()) {
        (Expr::Var(n), e) | (e, Expr::Var(n)) if n == sum => e,
        _ => return None,
    };
    (t == sum).then_some((e, whole, guard, *compound))
}

/// `1/d` for a literal power of two `d`: a multiply by it is the divide.
fn exact_inverse(d: &Expr) -> Option<f64> {
    #[allow(clippy::cast_precision_loss)]
    let d = match d {
        Expr::Literal(v) => *v,
        Expr::IntLiteral(k) => *k as f64,
        _ => return None,
    };
    let inverse = 1.0 / d;
    (d.is_normal() && inverse.is_normal() && d.to_bits() & ((1u64 << 52) - 1) == 0).then_some(inverse)
}

/// The passes a [`wide_loop`] condition allows at loop entry, over a counter
/// stepped once a pass and a bound the loop leaves alone.
fn wide_trip(cond: &Expr, step_of: &dyn Fn(&str) -> Option<i64>, assigned: &dyn Fn(&str) -> bool) -> Option<Expr> {
    let Expr::BinOp(tested, cmp, bound) = cond else { return None };
    let Expr::Var(counter) = tested.as_ref() else { return None };
    let mut fixed = is_pure_operand(bound);
    streaming::walk_expr(bound, &mut |x| {
        fixed &= match x {
            Expr::Var(n) => !assigned(n),
            Expr::ArrayAccess(..) => false,
            _ => true,
        };
    });
    let bin = |l: Expr, op: BinOp, r: Expr| Expr::BinOp(Box::new(l), op, Box::new(r));
    let left = || bin(bound.as_ref().clone(), BinOp::Sub, Expr::Var(counter.clone()));
    match (cmp, step_of(counter)?, bound.as_ref()) {
        (BinOp::Less, 1, _) if fixed => Some(left()),
        (BinOp::LessEq, 1, _) if fixed => Some(bin(left(), BinOp::Add, Expr::IntLiteral(1))),
        (BinOp::NotEq | BinOp::Greater, -1, Expr::IntLiteral(0)) => Some(Expr::Var(counter.clone())),
        _ => None,
    }
}

/// What a lane may name.
struct WideNames<'a> {
    var: &'a dyn Fn(&str) -> bool,
    int: &'a dyn Fn(&str) -> bool,
    read: &'a dyn Fn(&str, &str) -> bool,
}

/// The operands of the fused multiply-add the scalar body renders `l + r` as,
/// when it does.
fn wide_fused<'x>(l: &'x Expr, r: &'x Expr, fs: &fma::FmaCtx) -> Option<(&'x Expr, &'x Expr, &'x Expr)> {
    if fma::EMIT_FMA { fma::fuse_operands(l, &BinOp::Add, r, fs) } else { None }
}

/// The vector form of a math function of one lane: `Vector`'s name for it, then
/// `Vector256`'s and `Vector128`'s.
fn wide_call(name: &str) -> Option<(&'static str, &'static str)> {
    match MathFn::from_name(name)? {
        MathFn::Sqrt => Some(("SquareRoot", "Sqrt")),
        MathFn::Floor => Some(("Floor", "Floor")),
        MathFn::Ceil => Some(("Ceiling", "Ceiling")),
        MathFn::Abs => Some(("Abs", "Abs")),
        _ => None,
    }
}

/// Whether `e` is a lane of [`wide_loop`], recording each element it reads.
fn wide_expr<'e>(e: &'e Expr, names: &WideNames, reads: &mut Vec<(&'e str, &'e str)>) -> bool {
    match e {
        Expr::Literal(_) => true,
        Expr::Var(n) => (names.var)(n),
        Expr::ArrayAccess(a, i) => {
            let Expr::Var(v) = i.as_ref() else { return false };
            if !(names.read)(a, v) {
                return false;
            }
            if !reads.contains(&(a.as_str(), v.as_str())) {
                reads.push((a.as_str(), v.as_str()));
            }
            true
        }
        Expr::Cast(VarType::Real, x) => wide_expr(x, names, reads),
        Expr::FuncCall(f, args) => match args.as_slice() {
            [x] if wide_call(f).is_some() => wide_expr(x, names, reads),
            _ => false,
        },
        Expr::Ternary(c, x, y) => wide_compare(c, names, reads) && wide_operands(x, y, names, reads),
        Expr::BinOp(l, BinOp::Add | BinOp::Sub | BinOp::Mul | BinOp::Div, r) => wide_operands(l, r, names, reads),
        _ => false,
    }
}

/// A compare of two lanes.
fn wide_compare<'e>(e: &'e Expr, names: &WideNames, reads: &mut Vec<(&'e str, &'e str)>) -> bool {
    let Expr::BinOp(l, BinOp::Less | BinOp::LessEq | BinOp::Greater | BinOp::GreaterEq | BinOp::Eq | BinOp::NotEq, r) = e else {
        return false;
    };
    wide_operands(l, r, names, reads)
}

/// Both operands of a binary lane: lanes, or one an integer, which the other
/// being real makes a double.
fn wide_operands<'e>(l: &'e Expr, r: &'e Expr, names: &WideNames, reads: &mut Vec<(&'e str, &'e str)>) -> bool {
    let whole = |x: &Expr| match x {
        Expr::IntLiteral(_) => true,
        Expr::Var(n) => (names.int)(n),
        _ => false,
    };
    let mut side = |x: &'e Expr| whole(x) || wide_expr(x, names, reads);
    !(whole(l) && whole(r)) && side(l) && side(r)
}

/// Renders the lanes of `run` as `lib`: `Vector`, `Vector256` or `Vector128`.
struct WideText<'a> {
    run: &'a WideLoop<'a>,
    lib: &'static str,
    scalar: &'a dyn Fn(&Expr) -> String,
    int: &'a dyn Fn(&str) -> bool,
    fs: &'a fma::FmaCtx<'a>,
    /// How many bars a sum's pass writes out.
    width: usize,
    /// The scalars the loop leaves alone, each broadcast once ahead of it.
    fixed: std::cell::RefCell<Vec<String>>,
}

impl WideText<'_> {
    fn text(&self, e: &Expr) -> String {
        let lib = self.lib;
        match e {
            Expr::Var(n) if self.run.local(n) => format!("_v_{n}"),
            Expr::Var(n) => {
                let v = if (self.int)(n) { format!("(double){}", (self.scalar)(e)) } else { (self.scalar)(e) };
                let mut fixed = self.fixed.borrow_mut();
                let k = fixed.iter().position(|f| *f == v).unwrap_or_else(|| {
                    fixed.push(v);
                    fixed.len() - 1
                });
                format!("_vc{k}")
            }
            Expr::Literal(_) => format!("{lib}.Create({})", (self.scalar)(e)),
            Expr::IntLiteral(k) => format!("{lib}.Create((double){k})"),
            Expr::ArrayAccess(a, i) => {
                let j = self.run.reads.iter().position(|(ra, rv)| ra == a && matches!(i.as_ref(), Expr::Var(v) if v == rv));
                format!("_vr{}[_vk]", j.expect("wide_loop records every read"))
            }
            Expr::Cast(_, x) => self.text(x),
            Expr::FuncCall(f, args) => {
                let (vector, vector256) = wide_call(f).expect("wide_loop admits no other call");
                format!("{lib}.{}({})", if lib == "Vector" { vector } else { vector256 }, self.text(&args[0]))
            }
            Expr::Ternary(c, x, y) => self.select(c, &self.text(x), &self.text(y)),
            Expr::BinOp(l, op, r) => {
                if *op == BinOp::Add {
                    if let Some((a, b, c)) = wide_fused(l, r, self.fs) {
                        return format!("{lib}.FusedMultiplyAdd({}, {}, {})", self.text(a), self.text(b), self.text(c));
                    }
                }
                let side = |x: &Expr| {
                    let mut lanes = x;
                    while let Expr::Cast(_, y) = lanes {
                        lanes = y;
                    }
                    let one_call = matches!(lanes, Expr::BinOp(one, BinOp::Add, other) if wide_fused(one, other, self.fs).is_some());
                    let t = self.text(lanes);
                    if matches!(lanes, Expr::BinOp(..)) && !one_call { format!("({t})") } else { t }
                };
                if let (BinOp::Div, Some(inverse)) = (op, exact_inverse(r)) {
                    return format!("{} * {}", side(l), self.text(&Expr::Literal(inverse)));
                }
                let op = match op {
                    BinOp::Add => "+",
                    BinOp::Sub => "-",
                    BinOp::Mul => "*",
                    _ => "/",
                };
                format!("{} {op} {}", side(l), side(r))
            }
            _ => unreachable!("wide_loop admits no other lane"),
        }
    }

    /// `held` where the compare `c` holds, `other` elsewhere.
    fn select(&self, c: &Expr, held: &str, other: &str) -> String {
        let lib = self.lib;
        let Expr::BinOp(l, op, r) = c else { unreachable!("wide_loop guards are compares") };
        let (compare, held, other) = match op {
            BinOp::Less => ("LessThan", held, other),
            BinOp::LessEq => ("LessThanOrEqual", held, other),
            BinOp::Greater => ("GreaterThan", held, other),
            BinOp::GreaterEq => ("GreaterThanOrEqual", held, other),
            BinOp::Eq => ("Equals", held, other),
            // True on NaN, as the scalar test is.
            _ => ("Equals", other, held),
        };
        format!("{lib}.ConditionalSelect({lib}.{compare}({}, {}), {held}, {other})", self.text(l), self.text(r))
    }

    /// One vector pass at `_vk`.
    fn pass(&self, pad: &str) -> String {
        let zero = format!("{}.Create(0.0)", self.lib);
        let mut out = String::new();
        let mut set: Vec<&str> = Vec::new();
        for s in &self.run.pass {
            match s {
                WideStep::Set(t, value) => {
                    let var = if set.contains(t) { "" } else { "var " };
                    let _ = writeln!(out, "{pad}{var}_v_{t} = {};", self.text(value));
                    set.push(t);
                }
                WideStep::Store(k, value, guard) => {
                    let lanes = self.text(value);
                    let stored = match guard {
                        None => lanes,
                        Some((g, true)) => self.select(g, &zero, &lanes),
                        Some((g, false)) => self.select(g, &lanes, &zero),
                    };
                    let _ = writeln!(out, "{pad}_vw{k}[_vk] = {stored};");
                }
            }
        }
        let Some(s) = &self.run.sum else { return out };
        let lanes = self.text(s.value);
        let term = match s.guard {
            None => lanes,
            Some(g) => self.select(g, &lanes, &format!("{}.Create(-0.0)", self.lib)),
        };
        let _ = writeln!(out, "{pad}var _vt = {term};");
        let total = (self.scalar)(&Expr::Var(s.sum.to_string()));
        for lane in 0..self.width {
            let part = format!("_vt.GetElement({lane})");
            let add = match (s.compound, s.sum_first) {
                (true, true) => format!("{total} += {part}"),
                (_, true) => format!("{total} = {total} + {part}"),
                (_, false) => format!("{total} = {part} + {total}"),
            };
            let at = if lane == 0 { format!("_vk * {}", self.width) } else { format!("_vk * {} + {lane}", self.width) };
            let _ = writeln!(out, "{pad}{add};");
            let _ = writeln!(out, "{pad}_vo0[{at}] = {total};");
        }
        out
    }
}

/// Replaces the array-element operand of each `sqrt`, `floor` and `ceil` in
/// `value` with a fresh local, returned in `loads` for the caller to declare.
///
/// RyuJIT folds an element operand into the instruction, and the scalar form of
/// these three merges into its destination register: every iteration of a map
/// loop then waits for the previous result. Only a named local keeps the load
/// separate; an inlined helper does not.
///
/// Descends only through operands that are always evaluated, so a load is
/// never moved out from under the test that guards its index.
fn hoist_merging_op_loads(value: &Expr, loads: &mut Vec<(String, Expr)>, cnt: &mut usize) -> Expr {
    match value {
        Expr::FuncCall(name, args)
            if matches!(MathFn::from_name(name), Some(MathFn::Sqrt | MathFn::Floor | MathFn::Ceil))
                && matches!(args.as_slice(), [Expr::ArrayAccess(..)]) =>
        {
            let local = format!("_ld{cnt}");
            *cnt += 1;
            loads.push((local.clone(), args[0].clone()));
            Expr::FuncCall(name.clone(), vec![Expr::Var(local)])
        }
        Expr::FuncCall(name, args) if MathFn::from_name(name).is_some() => Expr::FuncCall(
            name.clone(),
            args.iter().map(|a| hoist_merging_op_loads(a, loads, cnt)).collect(),
        ),
        Expr::BinOp(l, op @ (BinOp::Add | BinOp::Sub | BinOp::Mul | BinOp::Div), r) => Expr::BinOp(
            Box::new(hoist_merging_op_loads(l, loads, cnt)),
            op.clone(),
            Box::new(hoist_merging_op_loads(r, loads, cnt)),
        ),
        Expr::Neg(e) => Expr::Neg(Box::new(hoist_merging_op_loads(e, loads, cnt))),
        Expr::Cast(t, e) => Expr::Cast(t.clone(), Box::new(hoist_merging_op_loads(e, loads, cnt))),
        other => other.clone(),
    }
}

/// No side effect: a rewrite evaluates its operands a different number of
/// times, or in a different order, than the C does.
fn is_pure_operand(e: &Expr) -> bool {
    !streaming::expr_effect(e, &|name| MathFn::from_name(name).is_some())
}

fn is_recurrent_select_target(name: &str, ctx: &CsRenderCtx) -> bool {
    ctx.fma.is_some_and(|f| f.recurrent_select_targets.contains(fma::stream_base(name)))
}

/// Whether `l` against `r` may be a floating-point compare, the only kind these
/// rewrites target. An inlined helper body's locals carry no type, so an
/// untyped pair is accepted; a provably integer operand only against a known
/// double.
fn compares_reals(l: &Expr, r: &Expr, ctx: &CsRenderCtx) -> bool {
    let Some(sets) = ctx.fma else { return false };
    let fs = sets.view();
    let int = |e: &Expr| matches!(e, Expr::IntLiteral(_)) || fma::is_definitely_integer(e, &fs);
    if int(l) && int(r) {
        return false;
    }
    fma::expr_is_float_typed(l, Some(&fs)) || fma::expr_is_float_typed(r, Some(&fs)) || !(int(l) || int(r))
}

/// Render `value` as an assignment's right-hand side or a compound assignment's
/// operand — see the Java twin, [`super::java::render_assign_value`], for why a
/// `cond ? 1 : 0` must keep its ternary form here and collapse everywhere else.
pub(crate) fn render_assign_value(
    value: &Expr,
    ctx: &CsRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    if let Expr::Ternary(cond, then_expr, else_expr) = value {
        if bool_ternary_collapse(then_expr, else_expr).is_some() && !is_int_bitwise(cond) {
            let c = render_expr(cond, ctx, registry, helpers);
            let c = if matches!(cond.as_ref(), Expr::BinOp(..) | Expr::Ternary(..)) {
                format!("({c})")
            } else {
                c
            };
            return format!(
                "{c} ? {} : {}",
                render_expr(then_expr, ctx, registry, helpers),
                render_expr(else_expr, ctx, registry, helpers)
            );
        }
    }
    render_expr(value, ctx, registry, helpers)
}

pub(crate) fn render_expr(
    expr: &Expr,
    ctx: &CsRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    CsExpr { ctx, registry, helpers }.walk(expr)
}

/// Render one of the boolean value builtins (the near-zero trio IS_ZERO /
/// IS_ZERO_SCALED / IS_ZERO_OR_NEG, plus the exact IS_FINITE) in C# from already-rendered argument strings. Single source
/// of the C# form for these predicates — used by both the indicator render path
/// and the `eval_predicate` server handler. The epsilon literals are
/// character-for-character the Java/C forms (they feed the bitwise gate).
pub fn csharp_predicate_expr(which: SpecialBuiltin, args: &[String]) -> String {
    match which {
        SpecialBuiltin::IsZero => args.first().map_or_else(
            || "false".to_string(),
            |x| format!("((-0.00000000000001 < {x}) && ({x} < 0.00000000000001))"),
        ),
        SpecialBuiltin::IsZeroScaled => {
            if args.len() == 2 {
                format!("(Math.Abs({}) <= 0.00000000000001 * ({}))", args[0], args[1])
            } else {
                "false".to_string()
            }
        }
        SpecialBuiltin::IsZeroOrNeg => args
            .first()
            .map_or_else(|| "false".to_string(), |x| format!("({x} < 0.00000000000001)")),
        SpecialBuiltin::IsFinite => args
            .first()
            .map_or_else(|| "false".to_string(), |x| format!("(double.IsFinite({x}))")),
        _ => "false".to_string(),
    }
}

/// Try to render a candle helper function call as an inline C# ternary chain —
/// same shapes as the Java renderer, with `Math.Abs`.
fn try_render_candle_ternary(
    fname: &str,
    args: &[Expr],
    ctx: &CsRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> Option<String> {
    let r = |e: &Expr| render_expr(e, ctx, registry, helpers);
    match fname {
        "ta_candlerange" if args.len() == 5 => {
            let rt = r(&args[0]);
            let open = r(&args[1]);
            let high = r(&args[2]);
            let low = r(&args[3]);
            let close = r(&args[4]);
            // The Shadows arm is upper + lower, NOT the algebraically equal
            // (high - low) - |close - open|. It must match TA_CANDLERANGE in
            // ta_utility.h term for term: the two forms differ by
            // reassociation on any bar whose low sits below half its high,
            // and C is the reference (#217). This spelling is hardcoded here
            // rather than read from input/helpers/candlestick.c, so a fix to
            // the helper alone does NOT reach C# -- java.rs carries the same
            // duplicate.
            let real_body = format!("(Math.Abs({close} - {open}))");
            let high_low = format!("({high} - {low})");
            let shadows = format!(
                "(({high} - ((({close}) >= ({open})) ? ({close}) : ({open}))) \
                 + (((({close}) >= ({open})) ? ({open}) : ({close})) - {low}))"
            );
            Some(match &args[0] {
                Expr::IntLiteral(0) => real_body,
                Expr::IntLiteral(1) => high_low,
                Expr::IntLiteral(2) => shadows,
                _ => format!(
                    "(({rt} == 0) ? {real_body} : (({rt} == 1) ? {high_low} : (({rt} == 2) ? {shadows} : 0.0)))"
                ),
            })
        }
        "ta_candleaverage" if args.len() == 8 => {
            let rt = r(&args[0]);
            let avg_period = r(&args[1]);
            let factor = r(&args[2]);
            let sum = r(&args[3]);
            let cr_args: Vec<Expr> = std::iter::once(args[0].clone())
                .chain(args[4..8].iter().cloned())
                .collect();
            let candlerange =
                try_render_candle_ternary("ta_candlerange", &cr_args, ctx, registry, helpers)?;
            let divisor = match &args[0] {
                Expr::IntLiteral(2) => "2.0".to_string(),
                Expr::IntLiteral(_) => "1.0".to_string(),
                _ => format!("(({rt} == 2) ? 2.0 : 1.0)"),
            };
            Some(format!(
                "(({factor} * ((({avg_period} != 0) \
                 ? ({sum} / {avg_period}) : {candlerange}) \
                 / {divisor})))"
            ))
        }
        _ => None,
    }
}

/// Render a `FuncCall` expression to C# code.
#[allow(clippy::too_many_lines)]
fn render_func_call(
    fname: &str,
    args: &[Expr],
    ctx: &CsRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    assert!(!super::eager_select::is_pseudo_call(fname), "{fname} is rendered by C and Rust only");
    if super::select_rule::is_accrual_pick(fname) {
        let r = |e: &Expr| render_expr(e, ctx, registry, helpers);
        if let [Expr::BinOp(low, BinOp::Less, high), v] = args {
            let zero = if fname == super::select_rule::ADDEND_ONE { "-0.0" } else { "0.0" };
            return format!("Pick(MaskLt({}, {}), {}, {zero})", r(low), r(high), r(v));
        }
        let [Expr::BinOp(l1, BinOp::Less, h1), v1, Expr::BinOp(l2, BinOp::Less, h2), v2] = args else { panic!("{fname} takes `<`s, each with a value") };
        // Side by side, the two compares wait on nothing but this bar.
        if let Expr::Neg(v2) = v2 {
            return format!("(Pick(MaskLt({}, {}), {}, -0.0) - KeepIfLt({}, {}, {}))", r(l1), r(h1), r(v1), r(l2), r(h2), r(v2));
        }
        return format!("Pick(MaskLt({}, {}), {}, Pick(MaskLt({}, {}), {}, -0.0))", r(l1), r(h1), r(v1), r(l2), r(h2), r(v2));
    }
    // Check if this is a call to a helper function that can be inlined
    if let Some(helper) = helpers.get(fname) {
        if let Some(inlined_expr) = try_inline_expr(helper, args) {
            let s = render_expr(&inlined_expr, ctx, registry, helpers);
            return wrap_inlined(s, &inlined_expr);
        }
    }

    // Candle helpers: render inline as ternary chains so the && split can
    // preserve short-circuit evaluation.
    if let Some(ternary) = try_render_candle_ternary(fname, args, ctx, registry, helpers) {
        return ternary;
    }

    if let Some(b) = SpecialBuiltin::from_name(fname) {
        match b {
            SpecialBuiltin::Unlikely => {
                let [c] = args else { panic!("UNLIKELY takes one condition") };
                format!("({})", render_expr(c, ctx, registry, helpers))
            }
            SpecialBuiltin::EmaVariation => "this._emaVariation".to_string(),
            SpecialBuiltin::UnstablePeriod | SpecialBuiltin::UnstableAuto => {
                // C# enums cast to int; there is no ordinal().
                if let Some(Expr::Var(func_name)) = args.first() {
                    let variant = unst_variant_name(func_name);
                    if let Some(counts) = super::builtins::unstable_level_counts(args) {
                        let counts: Vec<String> =
                            counts.iter().map(|c| render_expr(c, ctx, registry, helpers)).collect();
                        let read = |c: &[String]| format!("this.UnstableCount((int)FuncUnstId.{variant}, {})", c.join(", "));
                        return if matches!(b, SpecialBuiltin::UnstableAuto) {
                            super::builtins::unstable_auto_offset(&counts, false, read)
                        } else {
                            read(&counts)
                        };
                    }
                }
                panic!("an unstable-period read takes an id and a count")
            }
            pred @ (SpecialBuiltin::IsZero
            | SpecialBuiltin::IsZeroScaled
            | SpecialBuiltin::IsZeroOrNeg
            | SpecialBuiltin::IsFinite) => {
                let rendered: Vec<String> = args
                    .iter()
                    .map(|a| render_expr(a, ctx, registry, helpers))
                    .collect();
                csharp_predicate_expr(pred, &rendered)
            }
            SpecialBuiltin::ArrayCopy => {
                // ARRAY_COPY(dst, dstOff, src, srcOff, count)
                // -> src.Slice(srcOff, count).CopyTo(dst.Slice(dstOff)) (arg reordering,
                //    matching System.arraycopy's parameter order)
                if args.len() == 5 {
                    let dst = render_expr(&args[0], ctx, registry, helpers);
                    let dst_off = render_expr(&args[1], ctx, registry, helpers);
                    let src = render_expr(&args[2], ctx, registry, helpers);
                    let src_off = render_expr(&args[3], ctx, registry, helpers);
                    let count = render_expr(&args[4], ctx, registry, helpers);
                    return format!("{src}.Slice({src_off}, {count}).CopyTo({dst}.Slice({dst_off}))");
                }
                "/* ARRAY_COPY: bad args */".to_string()
            }
            SpecialBuiltin::SignBit => panic!("SIGN_BIT: only Go renders it"),
            SpecialBuiltin::PerToK => {
                if let Some(arg) = args.first() {
                    let x = render_expr(arg, ctx, registry, helpers);
                    return format!("(2.0 / ((double)({x}) + 1.0))");
                }
                "0.0".to_string()
            }
        }
    } else if let Some(mf) = MathFn::from_name(fname) {
        // System.Math — a *name* remap, not a casing pass: `ceil` is
        // `Math.Ceiling`, and every method is PascalCase.
        let cs = match mf {
            MathFn::Atan => "Atan",
            MathFn::Sqrt => "Sqrt",
            MathFn::Floor => "Floor",
            MathFn::Ceil => "Ceiling",
            MathFn::Log => "Log",
            MathFn::Cos => "Cos",
            MathFn::Sin => "Sin",
            MathFn::Tan => "Tan",
            MathFn::Acos => "Acos",
            MathFn::Asin => "Asin",
            MathFn::Exp => "Exp",
            MathFn::Cosh => "Cosh",
            MathFn::Sinh => "Sinh",
            MathFn::Tanh => "Tanh",
            MathFn::Log10 => "Log10",
            MathFn::Abs => "Abs",
            MathFn::Max => "MaxGt",
            MathFn::Min => "MinLt",
        };
        let rendered: Vec<String> = args
            .iter()
            .map(|a| render_expr(a, ctx, registry, helpers))
            .collect();
        if matches!(mf, MathFn::Max | MathFn::Min) {
            format!("{}({})", cs, rendered.join(", "))
        } else {
            format!("Math.{}({})", cs, rendered.join(", "))
        }
    } else if let Some(s) = StdlibFn::from_name(fname) {
        match s {
            StdlibFn::Sizeof => {
                // sizeof(TYPE) → 1: byte counts normalize to element counts.
                "1".to_string()
            }
            StdlibFn::Malloc => {
                // malloc(N * sizeof(TYPE)) → new TYPE[(int)(N)]
                if let Some(arg) = args.first() {
                    let cs_type = match find_sizeof_type(arg).as_deref() {
                        Some("int") => "int",
                        Some("float") => "float",
                        _ => "double",
                    };
                    let size = render_expr(arg, ctx, registry, helpers);
                    format!("new {cs_type}[(int)({size})]")
                } else {
                    "new double[0]".to_string()
                }
            }
            StdlibFn::Free => {
                // The cleanup sequence removes every `free` but that of a pooled
                // buffer, so anything else here means a render path was added
                // without it.
                let rented = match args {
                    [Expr::Var(x)] => ctx.pooled.filter(|p| p.contains_key(x)).map(|_| x),
                    _ => None,
                };
                let Some(name) = rented else {
                    unreachable!("free() of an unpooled buffer reached the C# renderer")
                };
                format!("ReturnScratch(ref _rent_{name})")
            }
            StdlibFn::Memcpy | StdlibFn::Memmove => {
                // memcpy/memmove(dst, src, count) -> src.Slice(..).CopyTo(dst.Slice(..)).
                // Span.CopyTo handles overlapping ranges like memmove.
                if args.len() >= 3 {
                    let (dst_arr, dst_off) = decompose_array_ref(&args[0], ctx, registry, helpers);
                    let (src_arr, src_off) = decompose_array_ref(&args[1], ctx, registry, helpers);
                    let count = render_expr(&args[2], ctx, registry, helpers);
                    format!("{src_arr}.Slice({src_off}, {count}).CopyTo({dst_arr}.Slice({dst_off}))")
                } else {
                    format!("/* {fname}: bad args */")
                }
            }
            StdlibFn::Memset => {
                // The cast makes one spelling compile for a pointer local (a
                // Span) and a fixed-size local (an array, which has no Slice).
                // Never `arr[a..b].Fill(v)`: a range over an array is a copy.
                if args.len() >= 3 {
                    let (arr, off) = decompose_array_ref(&args[0], ctx, registry, helpers);
                    let count = render_expr(&args[2], ctx, registry, helpers);
                    let (elem, fill_val) = match find_sizeof_type(&args[2]).as_deref() {
                        Some("int") => ("int", "0"),
                        _ => ("double", "0.0"),
                    };
                    format!(
                        "((Span<{elem}>){arr}).Slice((int)({off}), (int)({count})).Fill({fill_val})"
                    )
                } else {
                    "/* memset: bad args */".to_string()
                }
            }
        }
    } else {
        // Use registry for cross-call resolution
        let cs_name = registry.resolve_call(fname, Lang::CSharp);
        let rendered: Vec<String> = args
            .iter()
            .map(|a| match a {
                // The caller's own out-params pass through to the callee's
                // `out int` pair. In C both are `int*` passed bare; C# needs
                // the `out` keyword at the argument site. These two names are
                // generator-controlled on every core signature.
                Expr::Var(n) if n == "outBegIdx" || n == "outNBElement" => {
                    format!("out {n}")
                }
                _ => render_expr(a, ctx, registry, helpers),
            })
            .collect();
        format!("{}({})", cs_name, rendered.join(", "))
    }
}

/// Decompose an expression into (array_name, offset) for array copy operations.
/// `Var("arr")` → `("arr", "0")`; `AddressOf(ArrayAccess("arr", idx))` → `("arr", rendered_idx)`
fn decompose_array_ref(
    expr: &Expr,
    ctx: &CsRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> (String, String) {
    match expr {
        Expr::AddressOf(inner) => {
            if let Expr::ArrayAccess(name, offset) = inner.as_ref() {
                let off = render_expr(offset, ctx, registry, helpers);
                (name.clone(), off)
            } else {
                let s = render_expr(expr, ctx, registry, helpers);
                (s, "0".to_string())
            }
        }
        Expr::Var(name) => (name.clone(), "0".to_string()),
        _ => {
            let s = render_expr(expr, ctx, registry, helpers);
            (s, "0".to_string())
        }
    }
}

/// Render a complex lookback body (`LookbackExpr::Code`) into C# code.
fn render_lookback_code(
    stmts: &[Statement],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let mut out = String::new();
    let inline_counter = Cell::new(0);
    let double_address_of_vars = HashSet::new();
    let float_input_params: HashSet<String> = HashSet::new();
    let ctx = CsRenderCtx {
        single_precision: false,
        double_address_of_vars: &double_address_of_vars,
        float_input_params: &float_input_params,
        inline_counter: &inline_counter,
        // Lookback bodies are pure integer index arithmetic — no float multiply-add.
        fma: None,
        matype_map: build_matype_map(enums, crate::ir::Lang::CSharp),
        plain_selects: Cell::new(false),
        in_reduction_loop: Cell::new(false),
        loop_depth: Cell::new(0),
        batch: false,
        pooled: None,
        windows: None,
    };

    let unassigned = super::local_init::read_unassigned(stmts, &BTreeSet::new(), &BTreeSet::new());
    for stmt in stmts {
        if let Statement::VarDecl { var_type, name, .. } = stmt {
            let zero = if unassigned.contains(name) { " = 0" } else { "" };
            let cs_decl = match var_type {
                VarType::Real => format!("double {name}{zero}"),
                VarType::Integer | VarType::Index => format!("int {name}{zero}"),
                VarType::RealArray(size) => format!("double[] {name} = new double[{size}]"),
                VarType::IntArray(size) => format!("int[] {name} = new int[{size}]"),
                _ => format!("{} {name}", cs_type_str(var_type)),
            };
            out.push_str(&format!("      {cs_decl};\n"));
        }
    }

    // Emit candle settings unpacking for lookback body
    let candle_used = detect_candle_settings(stmts);
    if !candle_used.is_empty() {
        out.push_str(&emit_csharp_unpacking(&candle_used, 6));
    }

    // Emit VarDecl initializations
    for stmt in stmts {
        if let Statement::VarDecl {
            name,
            init: Some(init),
            ..
        } = stmt
        {
            out.push_str(&format!(
                "      {} = {};\n",
                name,
                render_expr(init, &ctx, registry, helpers)
            ));
        }
    }

    // Render non-VarDecl statements
    for stmt in stmts {
        if matches!(stmt, Statement::VarDecl { .. }) {
            continue;
        }
        out.push_str(&render_statement_ctx(stmt, 6, &ctx, enums, registry, helpers));
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parser;
    use crate::registry::Registry;
    use std::path::Path;

    fn input_base() -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input")
    }

    fn make_registry() -> Registry {
        Registry::from_dir(&input_base())
    }

    fn load(name: &str) -> FuncDef {
        let dir = input_base().join(name);
        let mut func_def = parser::yaml::parse_yaml(&dir.join(format!("{name}.yaml")));
        let parsed = parser::c_source::parse_c_source(&dir.join(format!("{name}.c")));
        parser::c_source::wire_parsed_source(&mut func_def, &parsed);
        func_def
    }

    fn load_enums() -> HashMap<String, EnumDef> {
        parser::enums::load_enums(&input_base().join("enums.yaml"))
    }

    /// The emitter's method names and the registry's cross-call resolution are
    /// derived independently; if they disagree, every cross-indicator call
    /// targets a method that does not exist (~500 compile errors, but only at
    /// `dotnet build` time). Pin the agreement for all functions here, at
    /// `cargo test` time.
    #[test]
    fn csharp_method_names_agree_with_registry() {
        let registry = make_registry();
        let mut checked = 0usize;
        for entry in std::fs::read_dir(input_base()).unwrap().filter_map(Result::ok) {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let key = entry.file_name().to_string_lossy().to_string();
            let yaml = dir.join(format!("{key}.yaml"));
            if !yaml.exists() {
                continue;
            }
            let fd = parser::yaml::parse_yaml(&yaml);
            let base = crate::backends::common::pascal_words(&fd.name);
            assert_eq!(
                registry.resolve_call(&key, Lang::CSharp),
                base,
                "cross-call target for `{key}` disagrees with the emitted method name"
            );
            assert_eq!(
                registry.resolve_call(&format!("{key}_lookback"), Lang::CSharp),
                format!("{base}Lookback"),
                "lookback cross-call target for `{key}` disagrees with the emitted name"
            );
            checked += 1;
        }
        assert!(checked > 150, "expected to check every indicator, got {checked}");
    }

    #[test]
    fn csharp_generates_managed_core_shape() {
        let func = load("sma");
        let enums = load_enums();
        let registry = make_registry();
        let output = generate(&func, &enums, &registry, &HelperRegistry::empty());

        // Whole-file shape: namespace + partial class.
        assert!(output.contains("namespace TALib;"), "missing namespace");
        assert!(output.contains("public partial class Core"), "missing partial class");

        // #236 step 5: the C-shaped overload is GONE. Two tiers remain -- the
        // public wrapper and the body it calls -- and the only `out int` pair
        // left in the file is the body's own.
        assert!(
            !output.contains("   internal RetCode SMA( "),
            "the C-shaped overload must not come back"
        );
        assert!(!output.contains("Unguarded"), "no unguarded tier may exist");
        assert!(output.contains("out int outBegIdx"), "missing out param");
        assert!(
            output.contains("      outBegIdx = 0;\n      outNBElement = 0;\n"),
            "missing seeding prologue"
        );

        // The BODY validates. Bounded to the double body's own text so a match
        // inside the float overload cannot stand in for it.
        let body_pos = output.find("internal RetCode SmaImpl( ").unwrap();
        let body_end = output[body_pos + 1..]
            .find("   internal RetCode ")
            .map_or(output.len() - body_pos, |i| i + 1);
        assert!(
            output[body_pos..body_pos + body_end].contains("OutOfRangeStartIndex"),
            "the body should contain validation"
        );

        // The public surface is OutRange-returning wrappers over those cores,
        // and nothing Java-shaped leaks through.
        assert!(output.contains("   public OutRange Sma( "), "missing public wrapper");
        assert!(
            output.contains("throw Failure(\"SMA\", retCode);"),
            "guarded wrapper must map RetCode onto the documented exception"
        );
        assert!(!output.contains("MInteger"), "MInteger must not appear in C#");
        assert!(!output.contains(".value"), "Java's .value suffix must not appear in C#");
        assert!(!output.contains("Integer.MIN_VALUE"), "sentinel must be int.MinValue");
        assert!(output.contains("int.MinValue"), "missing int.MinValue sentinel");
    }

    /// MAVP exercises the `&localBegIdx` → `out localBegIdx` lowering and the
    /// float-overload statement fold (`if (outReal == inReal)` with a float[]
    /// inReal must fold away entirely — C# raises CS0162 on `if (false)`).
    #[test]
    fn csharp_mavp_out_args_and_float_fold() {
        let func = load("mavp");
        let enums = load_enums();
        let registry = make_registry();
        let output = generate(&func, &enums, &registry, &HelperRegistry::empty());

        // At a cross-call the two out-parameters are not passed at all — that
        // omission is what selects the callee's PUBLIC overload (#236 step 3) —
        // and the range it returns is bound instead. The
        // `out` lowering stays live on the streaming sub-opens, which keep the
        // C-shaped shape because they have no public entry point.
        assert!(
            output.contains("Ma(startIdx, endIdx, inReal, minUsed"),
            "cross-call must resolve through the registry's C# naming"
        );
        assert!(
            output.contains("OutRange _xr0 = Ma("),
            "the cross-call must bind the returned OutRange"
        );
        assert!(
            !output.contains("out localBegIdx"),
            "the out-parameters must be gone from the cross-call, not merely unused"
        );
        assert!(
            !output.contains("if( false )"),
            "float-overload comparison must fold at statement level (CS0162)"
        );
        // The double-precision variants keep the real aliasing test.
        assert!(
            output.contains("if( outReal == inReal ) {"),
            "double variants must keep the in-place aliasing defence"
        );
    }

    /// MA exercises qualified enum switch labels and the MAMA arm's FAMA
    /// scratch.
    #[test]
    fn csharp_ma_switch_is_qualified() {
        let func = load("ma");
        let enums = load_enums();
        let registry = make_registry();
        let output = generate(&func, &enums, &registry, &HelperRegistry::empty());

        assert!(output.contains("case MAType.SMA:"), "switch labels must be qualified");
        assert!(!output.contains("case SMA:"), "unqualified labels are Java-only");
        assert!(
            output.contains("Mama(startIdx, endIdx, inReal, 0.5, 0.05, outReal, famaScratch)"),
            "MAMA's FAMA must go to the arm's scratch buffer"
        );
        assert!(
            output.contains("ReturnScratch(ref _rent_famaScratch);"),
            "the FAMA scratch must go back to the pool"
        );
        assert!(!output.contains(", default)"), "no output may be passed as an empty span");
    }
}
