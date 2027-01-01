use std::collections::HashMap;

use std::cell::Cell;

use crate::candle_settings::{detect_candle_settings, emit_c_unpacking};
use crate::helper_registry::{hoist_block_helpers, try_inline_expr, HelperRegistry};
use crate::ir::{
    BinOp, CircBuf, CircBufLayout, EnumDef, Expr, FuncDef, LookbackExpr, ParamType, Statement,
    VarType,
};
use crate::parser::enums::lookup_variant;
use crate::registry::{Lang, Registry};
use super::common::{expr_directly_contains_candle_call, pascal_word};
use super::expr_walk::{binop_prec, expr_prec, wrap_child, wrap_inlined, ExprEmitter};
use super::builtins::{MathFn, SpecialBuiltin, StdlibFn};
use super::fma::{self, FmaVarSets};
use super::stmt_walk::StatementEmitter;

/// Candle helper functions emitted as C preprocessor macros instead of expanded code.
/// This enables compiler loop-unswitching, matching the reference library's macro pattern.
const C_CANDLE_MACRO_FNS: &[&str] = &["ta_candlerange", "ta_candleaverage"];

/// Words this backend cannot render as an identifier (see
/// [`crate::naming`]). Two groups:
///
/// 1. The C keywords, through C23. A local named `restrict` or `_Atomic` would
///    not compile.
/// 2. The C++-only keywords and alternative operator tokens. The generated
///    argument names reach `include/ta_func.h`, whose prototypes sit inside an
///    `extern "C"` block — so a parameter named `class` or `not` compiles fine
///    as C and breaks every C++ consumer of the public header.
pub(crate) const RESERVED_WORDS: &[&str] = &[
    // --- C keywords (C89/C99/C11/C23) ---
    "alignas",
    "alignof",
    "auto",
    "bool",
    "break",
    "case",
    "char",
    "const",
    "constexpr",
    "continue",
    "default",
    "do",
    "double",
    "else",
    "enum",
    "extern",
    "false",
    "float",
    "for",
    "goto",
    "if",
    "inline",
    "int",
    "long",
    "nullptr",
    "register",
    "restrict",
    "return",
    "short",
    "signed",
    "sizeof",
    "static",
    "static_assert",
    "struct",
    "switch",
    "thread_local",
    "true",
    "typedef",
    "typeof",
    "typeof_unqual",
    "union",
    "unsigned",
    "void",
    "volatile",
    "while",
    "_Alignas",
    "_Alignof",
    "_Atomic",
    "_BitInt",
    "_Bool",
    "_Complex",
    "_Decimal128",
    "_Decimal32",
    "_Decimal64",
    "_Generic",
    "_Imaginary",
    "_Noreturn",
    "_Static_assert",
    "_Thread_local",
    // --- C++-only, for the `extern "C"` public header ---
    "and",
    "and_eq",
    "asm",
    "bitand",
    "bitor",
    "catch",
    "class",
    "compl",
    "concept",
    "consteval",
    "constinit",
    "const_cast",
    "co_await",
    "co_return",
    "co_yield",
    "decltype",
    "delete",
    "dynamic_cast",
    "explicit",
    "export",
    "friend",
    "mutable",
    "namespace",
    "new",
    "noexcept",
    "not",
    "not_eq",
    "operator",
    "or",
    "or_eq",
    "private",
    "protected",
    "public",
    "reinterpret_cast",
    "requires",
    "static_cast",
    "template",
    "this",
    "throw",
    "try",
    "typeid",
    "typename",
    "using",
    "virtual",
    "wchar_t",
    "xor",
    "xor_eq",
];

/// One body's CIRCBUFs in declaration order, each with the storage it owns.
type CircBufOrder = Vec<(String, Vec<String>)>;

thread_local! {
    /// Whether a body of the function being generated took range-type copies;
    /// set by each emit site, read once the file is done.
    static RANGE_TYPE_COPIED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };

    /// FMA fusion name-sets for the function currently being stream-emitted. The
    /// stream emitter ([`c_stream`]) renders through the crate-public
    /// `render_statement*` / `render_expression` entry points one statement at a
    /// time — there is no shared context object threaded through its deep helper
    /// tree — so the per-function fusion sets are stashed here for the span of one
    /// stream `generate()` (bounded by [`StreamFmaGuard`]). Codegen processes one
    /// function at a time, so this is unambiguous. The batch path does NOT use
    /// this — it builds and threads its own [`CRenderCtx::fma`] directly.
    static STREAM_FMA: std::cell::RefCell<Option<FmaVarSets>> =
        const { std::cell::RefCell::new(None) };

    /// Every CIRCBUF the function being generated declares, in declaration
    /// order, as `(id, storage names)`.
    ///
    /// `CIRCBUF_INIT` heap-allocates when the runtime size outgrows the stack
    /// buffer, and returns `TA_ALLOC_ERR` when that fails. A function holding
    /// more than one CIRCBUF therefore has an error path that must release the
    /// buffers the CIRCBUFs before it already took, or the return leaks them.
    /// That path is emitted deep in the statement walker, which sees one
    /// statement and has no view of the function, so the order is stashed here
    /// for the span of one `generate()` (bounded by [`CircBufOrderGuard`]) —
    /// the same reason [`STREAM_FMA`] exists, and it covers every render path
    /// (batch, `TA_S_`, and the stream regions) because they all render inside
    /// that one call.
    static CIRCBUF_ORDER: std::cell::RefCell<Vec<CircBufOrder>> =
        const { std::cell::RefCell::new(Vec::new()) };

    /// The CIRCBUFs of the function being generated whose cursor is never read.
    /// See [`circbuf_index_is_used`]: these get no `<id>_Idx` / `maxIdx_<id>`
    /// declaration and no assignment, because a variable that is only ever
    /// written is a `-Wunused-but-set-variable` in every consumer's build.
    static CIRCBUF_IDX_UNUSED: std::cell::RefCell<std::collections::BTreeSet<String>> =
        const { std::cell::RefCell::new(std::collections::BTreeSet::new()) };
}

/// RAII guard installing the CIRCBUF declaration order for the current
/// function; cleared on drop, so one function's buffers can never be freed on
/// another's error path.
struct CircBufOrderGuard;

impl CircBufOrderGuard {
    fn new(order: Vec<CircBufOrder>, idx_unused: std::collections::BTreeSet<String>) -> Self {
        CIRCBUF_ORDER.with(|c| *c.borrow_mut() = order);
        CIRCBUF_IDX_UNUSED.with(|c| *c.borrow_mut() = idx_unused);
        CircBufOrderGuard
    }
}

impl Drop for CircBufOrderGuard {
    fn drop(&mut self) {
        CIRCBUF_ORDER.with(|c| c.borrow_mut().clear());
        CIRCBUF_IDX_UNUSED.with(|c| c.borrow_mut().clear());
    }
}

/// Scoped override of [`CIRCBUF_IDX_UNUSED`]: for the span, every CIRCBUF that
/// `stmts` declares counts as having a live cursor, whatever the statements do.
///
/// The stream handle sizes its copy of each buffer from `maxIdx_<id>`, so a
/// cursor no statement reads is still read there — eliding the assignment leaves
/// the capture copying from an uninitialized local, and the handle then starts
/// life holding a truncated window. The batch body has no such reader and must
/// keep the elision, which is why this is scoped to the streaming section rather
/// than folded into the function-wide set.
struct CircBufIdxUsedScope(std::collections::BTreeSet<String>);

impl CircBufIdxUsedScope {
    fn new(stmts: &[Statement]) -> Self {
        let mut order = Vec::new();
        collect_circbuf_order(stmts, &mut order);
        let declared: std::collections::BTreeSet<String> =
            order.into_iter().map(|(id, _)| id).collect();
        CIRCBUF_IDX_UNUSED.with(|c| {
            let mut set = c.borrow_mut();
            let prev = set.clone();
            set.retain(|id| !declared.contains(id));
            CircBufIdxUsedScope(prev)
        })
    }
}

impl Drop for CircBufIdxUsedScope {
    fn drop(&mut self) {
        CIRCBUF_IDX_UNUSED.with(|c| *c.borrow_mut() = std::mem::take(&mut self.0));
    }
}

/// Collect the CIRCBUFs a body declares, in order, deduplicated by id.
fn collect_circbuf_order(stmts: &[Statement], out: &mut Vec<(String, Vec<String>)>) {
    for s in stmts {
        match s {
            Statement::CircBuf(CircBuf::Prolog { id, layout, .. }) => {
                if !out.iter().any(|(seen, _)| seen == id) {
                    let storages = circbuf_fields(id, layout)
                        .into_iter()
                        .map(|(storage, _)| storage)
                        .collect();
                    out.push((id.clone(), storages));
                }
            }
            Statement::Block { body } => collect_circbuf_order(body, out),
            _ => {}
        }
    }
}

/// Does anything in `stmts` read `<id>_Idx` or `maxIdx_<id>`?
///
/// A CIRCBUF used as a ring needs both — `CIRCBUF_NEXT` advances the cursor and
/// the body indexes with it. A CIRCBUF used only as a period-sized scratch
/// buffer (the #147 block scan indexes its two arrays directly) needs neither,
/// and emitting them anyway costs a `-Wunused-but-set-variable` per pair.
fn circbuf_index_is_used(stmts: &[Statement], id: &str) -> bool {
    let idx = format!("{id}_Idx");
    let max_idx = format!("maxIdx_{id}");
    let mut vars = std::collections::BTreeSet::new();
    collect_stmt_vars(stmts, &mut vars);
    vars.contains(&idx) || vars.contains(&max_idx)
}

/// Every variable name mentioned anywhere in `stmts`. `CircBuf::Next` is the one
/// statement whose *rendering* names the cursor without holding it in an `Expr`,
/// so it is counted explicitly.
fn collect_stmt_vars(stmts: &[Statement], out: &mut std::collections::BTreeSet<String>) {
    for s in stmts {
        match s {
            Statement::CircBuf(CircBuf::Next { id }) => {
                out.insert(format!("{id}_Idx"));
                out.insert(format!("maxIdx_{id}"));
            }
            Statement::CircBuf(_) | Statement::UnrollHint { .. } | Statement::Comment(_)
            | Statement::Break | Statement::Continue => {}
            Statement::VarDecl { init, .. } => {
                if let Some(e) = init {
                    crate::stability::collect_vars(e, out);
                }
            }
            Statement::Assign { target, value, .. } => {
                crate::stability::collect_vars(target, out);
                crate::stability::collect_vars(value, out);
            }
            Statement::While { condition, body } | Statement::DoWhile { condition, body } => {
                crate::stability::collect_vars(condition, out);
                collect_stmt_vars(body, out);
            }
            Statement::For { count, body, .. } => {
                crate::stability::collect_vars(count, out);
                collect_stmt_vars(body, out);
            }
            Statement::ForC { init, condition, update, body } => {
                collect_stmt_vars(std::slice::from_ref(init), out);
                collect_stmt_vars(std::slice::from_ref(update), out);
                crate::stability::collect_vars(condition, out);
                collect_stmt_vars(body, out);
            }
            Statement::If { condition, then_body, else_body, .. } => {
                crate::stability::collect_vars(condition, out);
                collect_stmt_vars(then_body, out);
                collect_stmt_vars(else_body, out);
            }
            Statement::Switch { expr, cases, default } => {
                crate::stability::collect_vars(expr, out);
                for (_label, body) in cases {
                    collect_stmt_vars(body, out);
                }
                collect_stmt_vars(default, out);
            }
            Statement::Block { body } => collect_stmt_vars(body, out),
            Statement::Return { value } => {
                if let Some(e) = value {
                    crate::stability::collect_vars(e, out);
                }
            }
            Statement::Expr(e) => crate::stability::collect_vars(e, out),
        }
    }
}

/// True when this function never reads `<id>_Idx` / `maxIdx_<id>`, so neither
/// should be declared or assigned. Read from the same per-function stash as
/// [`circbufs_declared_before`].
fn circbuf_index_unused(id: &str) -> bool {
    CIRCBUF_IDX_UNUSED.with(|c| c.borrow().contains(id))
}

/// The storage buffers of every CIRCBUF declared before `id`. These are the
/// ones an allocation failure inside `id`'s `CIRCBUF_INIT` has to release.
fn circbufs_declared_before(id: &str) -> Vec<String> {
    CIRCBUF_ORDER.with(|c| {
        c.borrow()
            .iter()
            .find(|body| body.iter().any(|(seen, _)| seen == id))
            .into_iter()
            .flatten()
            .take_while(|(seen, _)| seen != id)
            .flat_map(|(_, storages)| storages.iter().cloned())
            .collect()
    })
}

/// RAII guard installing the stream FMA sets for the current function; the stash
/// is cleared when the guard drops, so it can never leak into another function's
/// (or the batch path's) rendering.
pub(crate) struct StreamFmaGuard;

impl StreamFmaGuard {
    pub(crate) fn new(sets: FmaVarSets) -> Self {
        STREAM_FMA.with(|c| *c.borrow_mut() = Some(sets));
        StreamFmaGuard
    }
}

impl Drop for StreamFmaGuard {
    fn drop(&mut self) {
        STREAM_FMA.with(|c| *c.borrow_mut() = None);
    }
}

/// The stream FMA sets [`StreamFmaGuard`] installed, for a stream-side IR pass
/// that needs the same integer-vs-real typing the renderer uses.
pub(crate) fn with_stream_fma<R>(f: impl FnOnce(Option<&FmaVarSets>) -> R) -> R {
    STREAM_FMA.with(|s| f(s.borrow().as_ref()))
}

/// Per-render state for the C backend, mirroring `RustRenderCtx` in `rust_lang.rs`.
/// Bundles the loose state (precision flag + inline-helper counter) threaded through
/// the recursive renderer. Services (enums/registry/helpers) stay as separate params.
#[derive(Clone, Copy)]
struct CRenderCtx<'a> {
    single_precision: bool,
    inline_counter: &'a std::cell::Cell<usize>,
    /// Stream-transition rendering: candle helper calls take scalar bar
    /// values, so they render as TA_STREAM_CANDLE* macros (mirroring the
    /// batch macros' arithmetic exactly) instead of the array-indexed
    /// TA_CANDLE* macros.
    stream_scalar_candles: bool,
    /// FMA fusion name-sets for the body being rendered (`None` disables
    /// fusion for that render pass). Populated by [`build_fma_var_sets`] so C's
    /// `binop` emits `fma(a,b,c)` at exactly the sites Rust/Java fuse.
    fma: Option<&'a FmaVarSets>,
    /// The assignments rendered through `TA_RELOAD`; emptied on entering a loop.
    reload: &'a [(String, Expr)],
    /// Inside a loop body, where a carried value's chain spans the iterations.
    looped: bool,
}

#[allow(clippy::implicit_hasher)]
pub fn generate(
    func: &FuncDef,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    // Resolve `PRAGMA TA_ALT` for this language before anything reads a body.
    // This sits at the backend entry, not at the orchestrator, because
    // `generate` has more than one caller (java_shipped::generate_core builds
    // the shipped Core.java straight from the unresolved definitions) and a
    // path that skipped resolution would silently emit the base body.
    let resolved = func.resolved_for(crate::ir::Lang::C);
    let func: &FuncDef = &resolved;
    // Installed for the whole function so every CIRCBUF_INIT error path can
    // release the buffers the CIRCBUFs before it already took.
    let mut circbuf_order = Vec::new();
    // The union over every body this file emits. `stream_source()` rather than
    // `private_body`: the two are the same slice until a
    // `PRAGMA TA_ALT={STREAM,...}` alternate exists, after which `private_body`
    // is still the base's clone and would omit a CIRCBUF the stream declares.
    collect_circbuf_order(func.stream_source(), &mut circbuf_order);
    collect_circbuf_order(&func.body, &mut circbuf_order);
    // A CIRCBUF used only as a period-sized scratch buffer never reads its
    // cursor; declaring and assigning one anyway is a warning in every build
    // that turns -Wunused-but-set-variable on.
    let idx_unused: std::collections::BTreeSet<String> = circbuf_order
        .iter()
        .map(|(id, _)| id.clone())
        .filter(|id| {
            !circbuf_index_is_used(&func.body, id) && !circbuf_index_is_used(func.stream_source(), id)
        })
        .collect();
    // One list per body: a batch CIRCBUF_INIT must not release a ring only the
    // stream alternate declares.
    let mut batch_order = Vec::new();
    collect_circbuf_order(&func.body, &mut batch_order);
    let mut stream_order = Vec::new();
    collect_circbuf_order(func.stream_source(), &mut stream_order);
    let _circbuf_order = CircBufOrderGuard::new(vec![batch_order, stream_order], idx_unused);
    // Names this function for every `TA_INTERNAL_ERROR(<id>)` the emitters below
    // ask the ledger for -- the batch bodies, the TA_S_ bodies and, through the
    // call at the end, the whole streaming section.
    let _site_scope = crate::internal_error_ids::FuncScope::new(&func.name);

    RANGE_TYPE_COPIED.with(|c| c.set(false));
    let mut out = String::new();
    out.push_str(&gen_header());
    out.push_str(&gen_header_comments(func));
    // Name the alternate that won the batch cell, when one did (see
    // ir::FuncDef::alt_marker). The base wins for all but a handful of
    // functions and says nothing worth a line.
    if let Some(m) = func.alt_marker(crate::ir::Tier::Batch, crate::ir::Lang::C) {
        out.push_str(&format!("/* {m} */\n\n"));
    }
    let pragma_at = out.len();
    out.push_str(&gen_lookback(func, enums, registry, helpers));
    out.push_str(&gen_display_shift(func, enums, registry, helpers));

    // For functions with an explicit _private, emit Private BEFORE guarded so the
    // C compiler knows the signature when the guarded body calls it. Only the
    // double-precision Private is emitted: the single-precision guarded body
    // inlines `private_body` directly (it cannot call the double-only Private),
    // so a TA_S_<N>_Private would have no caller anywhere.
    if func.has_explicit_private {
        out.push_str(&gen_private(func, false, enums, registry, helpers));
    }
    out.push_str(&gen_func(func, false, enums, registry, helpers)); // double-precision guarded
    out.push_str(&gen_func(func, true, enums, registry, helpers)); // single-precision guarded

    // Streaming API section (only for YAML-declared streamable functions).
    if func.streaming {
        let _stream_idx = CircBufIdxUsedScope::new(func.stream_source());
        out.push_str(&super::c_stream::generate(func, enums, registry, helpers));
    }
    if RANGE_TYPE_COPIED.with(|c| c.replace(false)) {
        // gcc's path splitting duplicates a copied loop's latch and turns its
        // output select back into a mispredicting branch.
        out.insert_str(
            pragma_at,
            "#if defined(__GNUC__) && !defined(__clang__)\n#pragma GCC optimize(\"no-split-paths\")\n#endif\n\n",
        );
    }
    if out.contains("#if TA_LANES\n") {
        out = out.replacen("#include \"ta_utility.h\"\n", "#include \"ta_utility.h\"\n#include \"ta_lanes.h\"\n", 1);
    }
    // Last, over the finished file: the emitters above place their `(void)x;`
    // before they know what the body will read (see `c_hygiene`).
    super::c_hygiene::scrub_void_casts(&out)
}

/// Render a C variable declaration (`type name`, including pointer and array
/// forms) for the given [`VarType`]. Single source for the per-statement,
/// hoisted-block, and lookback-local declaration emitters.
pub(crate) fn c_decl(var_type: &VarType, name: &str) -> String {
    match var_type {
        VarType::Real => format!("double {name}"),
        VarType::Integer | VarType::Index => format!("int {name}"),
        VarType::RetCodeType => format!("TA_RetCode {name}"),
        VarType::RealPointer => format!("double *{name}"),
        VarType::IntPointer => format!("int *{name}"),
        VarType::RealArray(size) => format!("double {name}[{size}]"),
        VarType::IntArray(size) => format!("int {name}[{size}]"),
    }
}

/// The scalar C type name for a [`VarType`], used for cast expressions.
fn c_type_name(var_type: &VarType) -> &'static str {
    match var_type {
        VarType::Real => "double",
        VarType::Integer | VarType::Index => "int",
        VarType::RetCodeType => "TA_RetCode",
        VarType::RealPointer => "double *",
        VarType::IntPointer => "int *",
        VarType::RealArray(_) | VarType::IntArray(_) => {
            unreachable!("array-typed cast is not representable in C")
        }
    }
}

/// The field-split storage buffers backing a CIRCBUF. `Plain` is a single buffer named
/// `<id>`; `Class` is one buffer per struct field named `<id>_<field>` (matching the
/// `CIRCBUF_REF` access flatten). Returns `(storage_name, element_type)` pairs.
fn circbuf_fields(id: &str, layout: &CircBufLayout) -> Vec<(String, VarType)> {
    match layout {
        CircBufLayout::Plain(t) => vec![(id.to_string(), t.clone())],
        CircBufLayout::Class(fields) => fields
            .iter()
            .map(|(f, t)| (format!("{id}_{f}"), t.clone()))
            .collect(),
    }
}

/// The C type of an optional input parameter (`double` / `int` / `TA_<Enum>`),
/// shared by the lookback and function signature builders.
pub(super) fn c_opt_param_type(param_type: &ParamType) -> String {
    match param_type {
        ParamType::Real => "double".to_string(),
        ParamType::Integer => "int".to_string(),
        ParamType::Enum(name) => format!("TA_{name}"),
        ParamType::Price(_) => unreachable!("Price expanded during parsing"),
    }
}

/// Emit the file-level comment blocks carried from the input `.c` (e.g. the
/// contributors / change-history block), each as a block comment, so authorship
/// is preserved in the generated source.
fn gen_header_comments(func: &FuncDef) -> String {
    let mut out = String::new();
    for block in &func.header_comments {
        out.push_str(&super::stmt_walk::block_comment(block, 0));
        out.push('\n');
    }
    out
}

fn gen_header() -> String {
    let mut out = String::new();
    out.push_str(super::ta_abstract_c::LICENSE);

    out.push_str(
        "/* AUTO-GENERATED by ta_codegen — DO NOT EDIT.\n\
         * Source of truth: ta_codegen/input/<name>/  (regenerate: cd ta_codegen/generator && cargo run -- generate)\n\
         */\n\n",
    );

    // Match the c-ref (gen_code output) includes, plus the private stream header
    // so a composed function opening a sub-stream has a visible prototype for
    // `TA_*_OpenInternal` in separate-compilation (library) builds — otherwise
    // each src/ta_func/*.c hits -Wimplicit-function-declaration. Pure
    // declarations behind an include guard, so it is a no-op in the single-TU
    // server/bench builds.
    out.push_str(
        "#include <string.h>\n\
         #include <math.h>\n\
         #include \"ta_func.h\"\n\
         #include \"ta_utility.h\"\n\
         #include \"ta_memory.h\"\n\
         #include \"ta_func_stream_private.h\"\n\n",
    );

    out
}

/// Optional-parameter validation prologue: map the TA_INTEGER_DEFAULT /
/// TA_REAL_DEFAULT sentinels to the documented default value, then reject
/// out-of-range values. One source of truth for both function variants:
/// guarded functions fail with `TA_BAD_PARAM`, lookback functions fail with
/// `-1` (the classic lookback bad-param contract that wrappers rely on).
///
/// An `enum:` param additionally accepts its type's `DEFAULT` member (#182),
/// which is the spelling the other backends use and the only one that compiles
/// in C++ — `TA_INTEGER_DEFAULT` is an `int` with no implicit conversion to an
/// enum type there. C keeps both, permanently: the sentinel is public header
/// API already compiled into caller binaries.
///
/// Both bounds and the sentinel are emitted **by name**: `TA_INTEGER_DEFAULT`
/// rather than the `(int)0x80000000` it expands to, and an `enum:` param's span
/// as that enum's generated `_MIN`/`_MAX` macros rather than the numbers of the
/// day. Every one of these prologues is a copy — five tiers times ten
/// MAType-taking functions — so a literal bound here is a number that has to be
/// right in a hundred places at once, and reads to anyone opening
/// `src/ta_func/ta_MA.c` as a hand-maintained one.
// Integer optional-param defaults and ranges are stored as `f64` in the IR; casting
// the integer-valued ones to `i32` for literal emission is exact, not truncating.
#[allow(clippy::cast_possible_truncation)]
pub(crate) fn emit_opt_param_validation(
    func: &FuncDef,
    fail: &str,
    enums: &HashMap<String, EnumDef>,
) -> String {
    let mut out = String::new();
    for opt in &func.optional_inputs {
        match &opt.param_type {
            ParamType::Integer | ParamType::Enum(_) => {
                if let Some(default_val) = opt.default {
                    let extra = match &opt.param_type {
                        ParamType::Enum(e) => super::common::enum_default_variant(enums, e)
                            .map(|v| format!(" || {} == {}", opt.name, v.c_name))
                            .unwrap_or_default(),
                        _ => String::new(),
                    };
                    out.push_str(&format!(
                        "   if( (int){name} == TA_INTEGER_DEFAULT{extra} )\n      {name} = {val};\n",
                        name = opt.name,
                        val = default_val as i32
                    ));
                    if let Some((min, max)) =
                        super::common::int_bound_exprs(opt, enums, crate::registry::Lang::C)
                    {
                        out.push_str(&format!(
                            "   else if( (int){name} < {min} || (int){name} > {max} )\n      return {fail};\n",
                            name = opt.name
                        ));
                    }
                }
            }
            ParamType::Real => {
                if let Some(default_val) = opt.default {
                    out.push_str(&format!(
                        "   if( {name} == TA_REAL_DEFAULT )\n      {name} = {val};\n",
                        name = opt.name,
                        val = default_val
                    ));
                    // Every declared bound is checked, including the ±3e37
                    // sentinels — that is what the pre-cutover reference emitted,
                    // and it is what keeps an infinity out of the computation.
                    if let Some((min, max)) = opt.range {
                        out.push_str(&format!(
                            "   else if( {cond} )\n      return {fail};\n",
                            cond = super::common::real_range_reject(
                                &opt.name,
                                &super::common::real_bound_literal(min, "TA_"),
                                &super::common::real_bound_literal(max, "TA_"),
                                false
                            )
                        ));
                    }
                }
            }
            // Price params expand to arrays handled separately; no scalar validation.
            ParamType::Price(_) => {}
        }
    }
    out
}

fn gen_lookback(
    func: &FuncDef,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let name = &func.name;

    let has_opt_params = !func.optional_inputs.is_empty();

    // Build parameter list for signature
    let param_str = if has_opt_params {
        let params: Vec<String> = func
            .optional_inputs
            .iter()
            .map(|opt| {
                let c_type = c_opt_param_type(&opt.param_type);
                format!("{} {}", c_type, opt.name)
            })
            .collect();
        format!(" {} ", params.join(", "))
    } else {
        " void ".to_string()
    };

    // Same param validation as the guarded function, with the lookback
    // bad-param contract: out-of-range returns -1. For Code bodies it is
    // injected after the local declarations (C89 ordering).
    let validation = emit_opt_param_validation(func, "-1", enums);

    let body = match &func.lookback {
        Some(LookbackExpr::Literal(n)) => format!("{validation}   return {n};\n"),
        Some(LookbackExpr::ParamMinus(param, offset)) => {
            format!("{validation}   return {param} - {offset};\n")
        }
        Some(LookbackExpr::Code(stmts)) => {
            render_lookback_code(stmts, &validation, enums, registry, helpers)
        }
        None => format!("{validation}   return 0;\n"),
    };

    // Out of line where it resolves an unstable period: inlined into the batch
    // and Open bodies, the per-level counts cost gcc 13 and 14 up to six
    // instructions per bar in loops that never read them.
    let attr = if body.contains("TA_GLOBALS_UNSTABLE(") { "TA_NOINLINE " } else { "" };
    let args = func.optional_inputs.iter().map(|o| o.name.as_str()).collect::<Vec<_>>().join(", ");
    let (cold, body) = split_auto_offsets(&name.to_lowercase(), &param_str, &args, &body);
    format!(
        "{cold}{attr}TA_LIB_API int TA_{name}_Lookback({param_str})\n\
         {{\n\
         {body}\
         }}\n\n"
    )
}

/// Move every Auto offset of a lookback body into a cold function of its own, leaving a
/// test of the setting behind.
///
/// The lookback is inlined into the batch and Open bodies. With the counts in it, it is
/// either too large to inline, which costs a call and a second parameter check per batch
/// call, or inlined with them, which costs instructions on the path that never reads
/// them. The stability gate holds an offset to the function's parameters, which is what
/// lets it move.
fn split_auto_offsets(lower: &str, param_str: &str, args: &str, body: &str) -> (String, String) {
    const TAG: &str = "TA_GLOBALS_UNSTABLE_AUTO(";
    let (mut cold, mut out, mut rest, mut n) = (String::new(), String::new(), body, 0);
    while let Some(at) = rest.find(TAG) {
        let open = at + TAG.len() - 1;
        let mut depth = 0usize;
        let close = rest[open..]
            .char_indices()
            .find(|&(_, ch)| {
                match ch {
                    '(' => depth += 1,
                    ')' => depth -= 1,
                    _ => {}
                }
                depth == 0
            })
            .map(|(i, _)| open + i)
            .expect("an Auto offset read closes");
        let call = &rest[at..=close];
        let id = call[TAG.len()..].split(',').next().expect("an Auto offset names its id");
        let name = if n == 0 { format!("{lower}_auto_offset") } else { format!("{lower}_auto_offset{n}") };
        cold.push_str(&format!("static TA_COLD int {name}({param_str})\n{{\n   return {call};\n}}\n\n"));
        out.push_str(&rest[..at]);
        out.push_str(&format!("TA_GLOBALS_UNSTABLE_OFFSET({id},{name}({args}))"));
        rest = &rest[close + 1..];
        n += 1;
    }
    out.push_str(rest);
    (cold, out)
}

/// `TA_<N>_DisplayShift`: the lookback's contract with one more rejection, an
/// `outputIdx` that names no output. Invalid answers `INT_MIN` because -1 is a
/// shift a function can legitimately report.
///
/// It asks its own lookback first. A lookback body may refuse a parameter the
/// declared ranges allow (FRAMA's odd period), and the two queries must reject
/// the same calls; the range prologue alone would accept that one.
fn gen_display_shift(
    func: &FuncDef,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let name = &func.name;
    let idx = crate::ir::DISPLAY_SHIFT_INDEX_PARAM;
    let mut params: Vec<String> = func
        .optional_inputs
        .iter()
        .map(|opt| format!("{} {}", c_opt_param_type(&opt.param_type), opt.name))
        .collect();
    params.push(format!("int {idx}"));

    let mut validation = String::new();
    if !func.optional_inputs.is_empty() {
        let args: Vec<&str> = func.optional_inputs.iter().map(|o| o.name.as_str()).collect();
        validation.push_str(&format!(
            "   if( TA_{name}_Lookback( {} ) < 0 )\n      return INT_MIN;\n",
            args.join(", ")
        ));
    }
    // The body reads the parameters, so it needs the defaults substituted.
    if func.display_shift.is_some() {
        validation.push_str(&emit_opt_param_validation(func, "INT_MIN", enums));
    }
    validation.push_str(&format!(
        "   if( {idx} < 0 || {idx} >= {n} )\n      return INT_MIN;\n",
        n = func.outputs.len()
    ));
    let unshifted = func.unshifted_outputs();
    if func.display_shift.is_some() && !unshifted.is_empty() {
        let tests: Vec<String> = unshifted.iter().map(|i| format!("{idx} == {i}")).collect();
        validation.push_str(&format!("   if( {} )\n      return 0;\n", tests.join(" || ")));
    }

    let body = match &func.display_shift {
        Some(stmts) => render_lookback_code(stmts, &validation, enums, registry, helpers),
        None => format!("{validation}   return 0;\n"),
    };

    format!(
        "TA_LIB_API int TA_{name}_DisplayShift( {} )\n\
         {{\n\
         {body}\
         }}\n\n",
        params.join(", ")
    )
}

/// Generate a `TA_{NAME}_Private` function variant: the same body and params as the
/// guarded function but with `_Private` naming, the extra private params (e.g. EMA's
/// k factor), and no validation prologue.
///
/// Double-precision only. The single-precision guarded body inlines `private_body`
/// rather than calling a Private (it cannot call the double-only one), so a
/// `TA_S_{NAME}_Private` would have no caller in the tree.
fn gen_private(
    func: &FuncDef,
    single_precision: bool,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let name_override = format!("TA_{}_Private", func.name);
    gen_func_inner(func, single_precision, Some(&name_override), false, enums, registry, helpers)
}

#[allow(clippy::too_many_lines)]
fn gen_func(
    func: &FuncDef,
    single_precision: bool,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    gen_func_inner(func, single_precision, None, false, enums, registry, helpers)
}

/// Split `body` into its range-type copies, recording for the file's pragma
/// that a copy was taken.
pub(crate) fn range_type_copies(body: &[Statement], func: &FuncDef) -> Option<super::range_type_copy::Copies> {
    let copies = super::range_type_copy::split(body, &func.opt_outs, &|t| Expr::Var(t.c_name().to_string()));
    if copies.is_some() {
        RANGE_TYPE_COPIED.with(|c| c.set(true));
    }
    copies
}

/// The `if` / `else if` / `else` line and brace that open arm `k`, at `pad`;
/// the caller closes it with `{pad}}`.
pub(crate) fn open_range_type_arm(k: usize, arm: &super::range_type_copy::Arm, pad: &str) -> String {
    let Some(guard) = &arm.guard else { return format!("{pad}else\n{pad}{{\n") };
    let cond: Vec<String> = guard
        .iter()
        .map(|(s, t)| format!("{} == {}", super::range_type_copy::range_type_var(s), t.c_name()))
        .collect();
    let kw = if k == 0 { "if" } else { "else if" };
    format!("{pad}{kw}( {} )\n{pad}{{\n", cond.join(" && "))
}

/// Drop `<Setting>_<prop>` declarations the rendered function never reads.
///
/// The IR names all three properties of a setting the body touches, but a body
/// that only takes a setting's range reads one of them (`-Wunused-variable`).
/// Only the rendered text can see that, which is the same rule
/// `c_stream.rs::emit_used_candle_unpacking` applies to the streaming tiers.
fn drop_unread_candle_decls(out: &mut String) {
    let is_decl = |line: &str| -> Option<String> {
        let t = line.trim_start();
        let rest = t.strip_prefix("int ").or_else(|| t.strip_prefix("double "))?;
        let name = rest.split(' ').next()?;
        if line.contains("= TA_Globals->candleSettings[TA_") && name.contains('_') {
            Some(name.to_string())
        } else {
            None
        }
    };
    if !out.contains("TA_Globals->candleSettings[TA_") {
        return;
    }
    let mut kept = String::with_capacity(out.len());
    for line in out.lines() {
        let drop = is_decl(line).is_some_and(|n| out.matches(n.as_str()).count() <= 1);
        if !drop {
            kept.push_str(line);
            kept.push('\n');
        }
    }
    *out = kept;
}

// Integer/enum optIn defaults and ranges come from f64 metadata but are whole
// numbers; the `as i32` casts in the validation emitter are intentional.
#[allow(clippy::too_many_lines, clippy::cognitive_complexity, clippy::cast_possible_truncation)]
/// `name_override` distinguishes the two things this emits: `Some(..)` is the
/// `_Private` variant (no validation prologue, extra private params), `None` is the
/// guarded public entry point.
fn gen_func_inner(
    func: &FuncDef,
    single_precision: bool,
    name_override: Option<&str>,
    // `TA_<NAME>_Long`: the kernel of `segments` in the last loop's place, and no
    // validation, which its one caller has done.
    long: bool,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let mut out = String::new();

    let prefix = if let Some(name) = name_override {
        name.to_string()
    } else if long {
        format!("TA_{}_Long", func.name)
    } else if single_precision {
        format!("TA_S_{}", func.name)
    } else {
        format!("TA_{}", func.name)
    };

    // The `_Private` variant is file-local: its only callers are the guarded
    // bodies in the same generated .c, and the definition precedes them. `static`
    // is what un-exports it (dropping TA_LIB_API alone is a no-op on ELF), and it
    // survives the single-TU server/bench builds.
    let ret_type = if name_override.is_some() {
        "static TA_RetCode"
    } else if long {
        "TA_LANES_NOINLINE TA_LANES_TARGET static TA_RetCode"
    } else if single_precision {
        "TA_RetCode"
    } else {
        "TA_LIB_API TA_RetCode"
    };

    // Build parameter list
    let mut params: Vec<String> = Vec::new();
    params.push("int    startIdx".to_string());
    params.push("int    endIdx".to_string());

    for input in &func.inputs {
        let c_type = if single_precision {
            match input.param_type {
                ParamType::Real => "const float",
                ParamType::Integer | ParamType::Enum(_) | ParamType::Price(_) => "const int",
            }
        } else {
            match input.param_type {
                ParamType::Real => "const double",
                ParamType::Integer | ParamType::Enum(_) | ParamType::Price(_) => "const int",
            }
        };
        params.push(format!("{} {}[]", c_type, input.name));
    }

    for opt in &func.optional_inputs {
        let c_type = c_opt_param_type(&opt.param_type);
        params.push(format!("{} {}", c_type, opt.name));
    }

    // Extra params only on _Private variant (via name_override)
    if name_override.is_some() {
        for (param_name, c_type) in &func.private_extra_params {
            params.push(format!("{c_type} {param_name}"));
        }
    }

    // Output scalars (always present)
    params.push("int          *outBegIdx".to_string());
    params.push("int          *outNBElement".to_string());

    for output in &func.outputs {
        let c_type = match output.param_type {
            ParamType::Real => "double",
            ParamType::Integer | ParamType::Enum(_) | ParamType::Price(_) => "int",
        };
        params.push(format!("{}        {}[]", c_type, output.name));
    }

    // Format the function signature
    let indent = " ".repeat(ret_type.len() + 1 + prefix.len() + 2);
    out.push_str(&format!("{ret_type} {prefix}( "));
    for (i, param) in params.iter().enumerate() {
        if i > 0 {
            out.push_str(&format!(",\n{indent}"));
        }
        out.push_str(param);
    }
    out.push_str(" )\n");

    // Function body
    out.push_str("{\n");

    // Body selection:
    // - Private variant (name_override set): always private_body
    // - S_ variants with explicit _private: inline private_body (can't call double-only Private)
    // - Double variants with explicit _private: body delegates to TA_*_Private
    // - Guarded without _private: body
    let body = if name_override.is_some() || (single_precision && func.has_explicit_private) {
        // Private variant (actual computation body), or S_ variant inlining it
        &func.private_body
    } else {
        // Double guarded with an explicit _private delegates to it; without one
        // the same body holds the algorithm inline.
        &func.body
    };

    // Carry source comments only in the double-precision implementation: the
    // guarded `TA_*` and (for explicit-private functions) the `TA_*_Private`
    // that holds the algorithm. Strip them from the single-precision (`TA_S_*`)
    // copy so they appear once.
    let keep_comments = !single_precision && !long;
    let body_stripped;
    let body: &[Statement] = if keep_comments {
        body
    } else {
        body_stripped = super::stmt_walk::strip_comments(body);
        &body_stripped
    };
    let selected = super::eager_select::rewrite(body, &super::eager_select::Declared::of(func), &func.outputs, helpers);
    let body: &[Statement] = &selected;

    let inline_counter = Cell::new(0);
    // FMA fusion sites for this body (same detector Rust/Java use → identical
    // sites → cross-language bit-parity). The index-param seeds don't affect any
    // fusion decision (never float operands), so one seed set is used uniformly
    // across variants.
    let fma_sets = fma::build_fma_var_sets(body, &func.outputs, &fma::INDEX_PARAM_SEEDS);
    let reload = super::common::reload_coefficient_assigns(body);
    let lanes = if single_precision { None } else { super::segments::plan(func, body, &fma_sets, helpers, registry) };

    // Declare local variables from body (deduplicated)
    let mut declared_vars: Vec<String> = Vec::new();
    if let Some(plan) = lanes.as_ref().filter(|_| long) {
        // Not the ones only the loop used.
        let mut used = plan.locals();
        for (k, stmt) in body.iter().enumerate() {
            if k != plan.at && !matches!(stmt, Statement::VarDecl { .. }) {
                used.extend(super::local_init::names_in(std::slice::from_ref(stmt)));
            }
        }
        for stmt in body {
            if !matches!(stmt, Statement::VarDecl { name, .. } if !used.contains(name)) {
                emit_c_var_decls(stmt, &mut out, &mut declared_vars);
            }
        }
        out.push_str("   int nbBar;\n");
    } else {
        for stmt in body {
            emit_c_var_decls(stmt, &mut out, &mut declared_vars);
        }
    }

    let ctx = &CRenderCtx {
        single_precision,
        inline_counter: &inline_counter,
        stream_scalar_candles: false,
        fma: Some(&fma_sets),
        reload: &reload,
        looped: false,
    };

    // For S_ variants with explicit _private: the extra params (e.g. EMA's k
    // factor) the inlined private body needs. DECLARED here, ASSIGNED after the
    // validation prologue — the initialiser reads an optional parameter, and the
    // prologue is what substitutes a TA_INTEGER_DEFAULT sentinel for the declared
    // default. Initialising here derives the value from INT_MIN and returns a
    // wrong result with TA_SUCCESS. The double variant is unaffected: it
    // delegates to TA_<N>_Private, called after the guarded body has validated.
    let sp_private_init = single_precision && func.has_explicit_private && name_override.is_none();
    if sp_private_init {
        for (param_name, _) in &func.private_param_init {
            let c_type = func
                .private_extra_params
                .iter()
                .find(|(n, _)| n == param_name)
                .map_or("double", |(_, t)| t.as_str());
            out.push_str(&format!("   {c_type} {param_name};\n"));
            declared_vars.push(param_name.clone());
        }
    }

    // Emit candle settings unpacking (only for referenced settings)
    let candle_used = detect_candle_settings(body);
    if !candle_used.is_empty() {
        out.push_str(&emit_c_unpacking(&candle_used, 3));
    }

    out.push('\n');

    // Validation prologue. Omitted for the `_Private` variant, whose callers are
    // the guarded bodies that have already validated.
    if name_override.is_none() && !long {
        out.push_str("   if( (startIdx < 0) || (startIdx > TA_INDEX_MAX) )\n");
        out.push_str("      return TA_OUT_OF_RANGE_START_INDEX;\n");
        out.push_str("   if( (endIdx < 0) || (endIdx > TA_INDEX_MAX) || (endIdx < startIdx) )\n");
        out.push_str("      return TA_OUT_OF_RANGE_END_INDEX;\n");
        out.push('\n');

        // Optional parameter validation (default + range). Ahead of every
        // argument-presence check: a parameter domain is language-neutral, an
        // absent argument is spelled per language (an empty slice or span in
        // Rust and C#), so putting the shared rule first is what lets all four backends agree on
        // which condition a multi-fault call reports.
        out.push_str(&emit_opt_param_validation(func, "TA_BAD_PARAM", enums));

        // Input array NULL checks
        for input in &func.inputs {
            out.push_str(&format!("   if( !{} )\n", input.name));
            out.push_str("      return TA_BAD_PARAM;\n");
        }

        // The range out-parameters are required arguments like any other.
        out.push_str("   if( !outBegIdx || !outNBElement )\n");
        out.push_str("      return TA_BAD_PARAM;\n");

        for output in &func.outputs {
            out.push_str(&format!("   if( !{} )\n", output.name));
            out.push_str("      return TA_BAD_PARAM;\n");
        }
        // Output-distinctness check: aliasing two different output buffers has no
        // correct result (each would clobber the other), so reject it. Input ==
        // output in-place aliasing is deliberately left allowed. See issue #108.
        //
        // A CROSS-TYPED pair is compared too, through `const void *`: `double * ==
        // int *` is the constraint violation, not the question, and the cast is
        // well defined. Reachable since SUPERTREND (#272) made the corpus mix the
        // two. Rationale rB6 in docs/spec-conformance.md, #262.
        if func.outputs.len() >= 2 {
            let mut pairs: Vec<String> = Vec::new();
            for i in 0..func.outputs.len() {
                for j in (i + 1)..func.outputs.len() {
                    let a = &func.outputs[i];
                    let b = &func.outputs[j];
                    let cross = (a.param_type == ParamType::Integer)
                        != (b.param_type == ParamType::Integer);
                    if cross {
                        pairs.push(format!("(const void *){} == (const void *){}", a.name, b.name));
                    } else {
                        pairs.push(format!("{} == {}", a.name, b.name));
                    }
                }
            }
            if !pairs.is_empty() {
                out.push_str(&format!("   if( {} )\n", pairs.join(" || ")));
                out.push_str("      return TA_BAD_PARAM;\n");
            }
        }
        out.push('\n');
        if let Some(plan) = &lanes {
            out.push_str(&super::c_lanes::enter(func, plan));
        }
    }

    // Now that any sentinel has been substituted, derive the private extra params.
    if sp_private_init {
        for (param_name, init_expr) in &func.private_param_init {
            let init_c = render_expr(init_expr, ctx, registry, helpers);
            out.push_str(&format!("   {param_name} = {init_c};\n"));
        }
        out.push('\n');
    }

    // Determine which VarDecl names are first-occurrence (eligible for hoisted init).
    // A VarDecl with init is only hoisted if it's the first occurrence of that name.
    // Duplicate VarDecls (same name, second or later occurrence) are rendered inline.
    let mut first_seen_names: Vec<String> = Vec::new();
    collect_first_seen_var_names(body, &mut first_seen_names);

    // Emit hoisted VarDecl initializations (first-occurrence only)
    for stmt in body {
        if let Statement::VarDecl {
            name,
            init: Some(init),
            ..
        } = stmt
        {
            if first_seen_names.contains(name) {
                // This is the first occurrence with init — hoist it
                first_seen_names.retain(|n| n != name); // remove so duplicates aren't hoisted
                let mut hoisted = Vec::new();
                let mut cnt = ctx.inline_counter.get();
                let new_init = hoist_block_helpers(init, helpers, &mut hoisted, &mut cnt, C_CANDLE_MACRO_FNS);
                ctx.inline_counter.set(cnt);
                out.push_str(&render_hoisted_blocks(
                    &hoisted,
                    3,
                    ctx,
                    enums,
                    registry,
                    helpers,
                ));
                out.push_str(&format!(
                    "   {} = {};\n",
                    name,
                    render_expr(&new_init, ctx, registry, helpers)
                ));
            }
        }
    }

    // Render remaining body statements.
    // First-occurrence VarDecls (with or without init) are skipped.
    // Duplicate VarDecls with init are rendered as plain assignments in their natural position.
    let render_top = |stmts: &[Statement], body_seen: &mut Vec<String>, out: &mut String| {
        for stmt in stmts {
            match stmt {
                Statement::VarDecl { name, init, .. } => {
                    if body_seen.contains(name) {
                        // Duplicate VarDecl: render as assignment if it has an init
                        if let Some(init_expr) = init {
                            let mut hoisted = Vec::new();
                            let mut cnt = ctx.inline_counter.get();
                            let new_init =
                                hoist_block_helpers(init_expr, helpers, &mut hoisted, &mut cnt, C_CANDLE_MACRO_FNS);
                            ctx.inline_counter.set(cnt);
                            out.push_str(&render_hoisted_blocks(
                                &hoisted,
                                3,
                                ctx,
                                enums,
                                registry,
                                helpers,
                            ));
                            out.push_str(&format!(
                                "   {} = {};\n",
                                name,
                                render_expr(&new_init, ctx, registry, helpers)
                            ));
                        }
                    } else {
                        body_seen.push(name.clone());
                    }
                }
                Statement::Block { body } => {
                    // Track VarDecl names inside Blocks (multi-var declarations)
                    // and render non-VarDecl statements (e.g., chained assignments
                    // like `*outBegIdx = today = startIdx;` which parse into a Block
                    // containing [Assign(today=startIdx), Assign(*outBegIdx=today)]).
                    for s in body {
                        if let Statement::VarDecl { name, .. } = s {
                            if !body_seen.contains(name) {
                                body_seen.push(name.clone());
                            }
                        } else {
                            out.push_str(&render_stmt(
                                s,
                                3,
                                ctx,
                                enums,
                                registry,
                                helpers,
                            ));
                        }
                    }
                }
                _ => {
                    out.push_str(&render_stmt(
                        stmt,
                        3,
                        ctx,
                        enums,
                        registry,
                        helpers,
                    ));
                }
            }
        }
    };
    let mut body_seen: Vec<String> = Vec::new();
    if let Some(copies) = range_type_copies(body, func) {
        render_top(&copies.head, &mut body_seen, &mut out);
        let count = ctx.inline_counter.get();
        for (k, arm) in copies.arms.iter().enumerate() {
            ctx.inline_counter.set(count);
            out.push_str(&open_range_type_arm(k, arm, "   "));
            render_top(&arm.body, &mut body_seen.clone(), &mut out);
            out.push_str("   }\n");
        }
    } else if let Some(plan) = lanes.as_ref().filter(|_| long) {
        render_top(&body[..plan.at], &mut body_seen, &mut out);
        out.push_str(&super::c_lanes::call(&func.name, plan, &|e| render_expr(e, ctx, registry, helpers)));
        render_top(&body[plan.at + 1..], &mut body_seen, &mut out);
    } else {
        render_top(body, &mut body_seen, &mut out);
    }

    out.push_str("}\n\n");
    let mut out = super::eager_select::lay_out(&out, true);

    drop_unread_candle_decls(&mut out);

    // FMA runtime CPU dispatch (PR #96): mark any function emitting an explicit
    // fma() with TA_FMA_MULTIVERSION (see ta_utility.h). Detect by the `fma(` call
    // site — the trailing "(" excludes fmax/fmin/fmaf. `out` starts with the
    // signature, so prepend there. EMIT_FMA-gated (pre-FMA output byte-stable).
    if fma::EMIT_FMA && !long && out.contains("fma(") {
        out.insert_str(0, "TA_FMA_MULTIVERSION\n");
    }
    if let Some(plan) = lanes.as_ref().filter(|_| !long) {
        let long = gen_func_inner(func, false, None, true, enums, registry, helpers);
        out.insert_str(0, &super::c_lanes::above(func, plan, &|e| render_expr(e, ctx, registry, helpers), &long));
    }

    out
}

/// The libm calls `TA_VMATH_MAP` (`ta_utility.h`) has a vector kernel for.
fn vmath_kernel(name: &str) -> Option<&'static str> {
    let mf = MathFn::from_name(name)?;
    match mf {
        MathFn::Sin
        | MathFn::Cos
        | MathFn::Tan
        | MathFn::Asin
        | MathFn::Acos
        | MathFn::Atan
        | MathFn::Sinh
        | MathFn::Cosh
        | MathFn::Tanh
        | MathFn::Exp
        | MathFn::Log
        | MathFn::Log10 => Some(mf.canonical()),
        MathFn::Sqrt | MathFn::Floor | MathFn::Ceil | MathFn::Abs | MathFn::Max | MathFn::Min => None,
    }
}

/// The arguments of one `TA_VMATH_MAP( .. )`.
pub(crate) struct VmathMap<'a> {
    pub(crate) kernel: &'static str,
    pub(crate) cursor: &'a str,
    pub(crate) first: &'a Expr,
    pub(crate) last: &'a Expr,
    pub(crate) out_cursor: &'a str,
    pub(crate) target: &'a Expr,
    pub(crate) source: &'a Expr,
}

/// `for( i = first, o = 0; i <= last; i += 1, o += 1 ) { out[o] = fn(in[i]); }`
/// and nothing else; `out[o]` may be the open tier's `out[o * stride]`.
///
/// Keep every clause checked. The macro's kernel expansion computes this loop
/// and no other, so a loop taken here that is not exactly this one is wrong on
/// the kernel platform only, where no other platform's run can show it. The Rust
/// backend takes the same loops, so the two batch tiers keep the same bits there.
pub(crate) fn vmath_map<'a>(
    init: &'a Statement,
    condition: &'a Expr,
    update: &'a Statement,
    body: &'a [Statement],
) -> Option<VmathMap<'a>> {
    let is_var = |e: &Expr, name: &str| matches!(e, Expr::Var(v) if v == name);
    let steps_by_one = |s: &Statement, name: &str| {
        matches!(
            s,
            Statement::Assign { target, value: Expr::BinOp(l, BinOp::Add, r), compound: true }
                if is_var(target, name) && is_var(l, name) && matches!(r.as_ref(), Expr::IntLiteral(1))
        )
    };

    let (Statement::Block { body: init }, Statement::Block { body: update }) = (init, update) else {
        return None;
    };
    let [Statement::Assign { target: Expr::Var(cursor), value: first @ Expr::Var(_), compound: false }, Statement::Assign { target: Expr::Var(out_cursor), value: Expr::IntLiteral(0), compound: false }] =
        init.as_slice()
    else {
        return None;
    };
    let Expr::BinOp(bound, BinOp::LessEq, last) = condition else {
        return None;
    };
    let [step, out_step] = update.as_slice() else {
        return None;
    };
    // Comments do not count: `TA_S_` renders a body stripped of them, and the
    // three renderings of one loop must classify alike.
    let mut code = body.iter().filter(|s| !matches!(s, Statement::Comment(_)));
    let (Some(Statement::Assign { target, value: Expr::FuncCall(fname, args), compound: false }), None) =
        (code.next(), code.next())
    else {
        return None;
    };
    let Expr::ArrayAccess(_, out_idx) = target else {
        return None;
    };
    let [source @ Expr::ArrayAccess(_, in_idx)] = args.as_slice() else {
        return None;
    };
    let kernel = vmath_kernel(fname)?;

    let loop_invariant = |e: &Expr| matches!(e, Expr::Var(v) if v != cursor && v != out_cursor);
    let out_idx_ok = match out_idx.as_ref() {
        Expr::BinOp(l, BinOp::Mul, stride) => is_var(l, out_cursor) && loop_invariant(stride),
        idx => is_var(idx, out_cursor),
    };
    let ok = cursor != out_cursor
        && loop_invariant(first)
        && loop_invariant(last)
        && is_var(bound, cursor)
        && steps_by_one(step, cursor)
        && steps_by_one(out_step, out_cursor)
        && out_idx_ok
        && is_var(in_idx, cursor);
    ok.then_some(VmathMap { kernel, cursor, first, last, out_cursor, target, source })
}

/// Whether `func`'s batch tier renders a loop as `TA_VMATH_MAP`.
///
/// Answered by [`vmath_map`] over the bodies that tier renders, never by a list
/// of names: a function named here whose loop is spelled out would have its
/// stream compares loosened on the kernel platform with nothing to absorb.
pub(crate) fn batch_renders_vmath_map(func: &FuncDef) -> bool {
    fn any(stmts: &[Statement]) -> bool {
        stmts.iter().any(|s| {
            matches!(s, Statement::ForC { init, condition, update, body }
                if vmath_map(init, condition, update, body).is_some())
                || crate::streaming::nested_bodies(s).0.into_iter().any(any)
        })
    }
    let func = func.resolved_for(crate::ir::Lang::C);
    any(&func.body) || (func.has_explicit_private && any(&func.private_body))
}

/// Render a ForC init or update clause. If it's a Block with multiple
/// statements, comma-separate them instead of using semicolons.
fn render_forc_part(
    stmt: &Statement,
    ctx: &CRenderCtx,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    match stmt {
        Statement::Block { body } => body
            .iter()
            .map(|s| {
                render_stmt(s, 0, ctx, enums, registry, helpers)
                    .trim()
                    .trim_end_matches(';')
                    .to_string()
            })
            .collect::<Vec<_>>()
            .join(", "),
        _ => render_stmt(stmt, 0, ctx, enums, registry, helpers)
            .trim()
            .trim_end_matches(';')
            .to_string(),
    }
}

/// Render hoisted block-inline helpers as C code (temp var decl + body).
fn render_hoisted_blocks(
    hoisted: &[(String, VarType, Vec<Statement>)],
    indent: usize,
    ctx: &CRenderCtx,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let pad = " ".repeat(indent);
    let mut out = String::new();
    for (temp_name, var_type, body) in hoisted {
        let decl = c_decl(var_type, temp_name);
        out.push_str(&format!("{pad}{decl};\n"));
        for stmt in body {
            out.push_str(&render_stmt(
                stmt,
                indent,
                ctx,
                enums,
                registry,
                helpers,
            ));
        }
    }
    out
}

#[allow(clippy::implicit_hasher, clippy::too_many_arguments)]
pub fn render_statement(
    stmt: &Statement,
    indent: usize,
    single_precision: bool,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    inline_counter: &Cell<usize>,
) -> String {
    STREAM_FMA.with(|f| {
        let fma_sets = f.borrow();
        let ctx = CRenderCtx {
            single_precision,
            inline_counter,
            stream_scalar_candles: false,
            fma: fma_sets.as_ref(),
            reload: &[],
            looped: false,
        };
        render_stmt(stmt, indent, &ctx, enums, registry, helpers)
    })
}

/// [`render_statement`] for a statement of a stream's Open region, whose
/// assignments `reload` names render as `TA_RELOAD(..)` outside loops.
#[allow(clippy::implicit_hasher, clippy::too_many_arguments)]
pub fn render_open_statement(
    stmt: &Statement,
    indent: usize,
    reload: &[(String, Expr)],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    inline_counter: &Cell<usize>,
) -> String {
    STREAM_FMA.with(|f| {
        let fma_sets = f.borrow();
        let ctx = CRenderCtx {
            single_precision: false,
            inline_counter,
            stream_scalar_candles: false,
            fma: fma_sets.as_ref(),
            reload,
            looped: false,
        };
        render_stmt(stmt, indent, &ctx, enums, registry, helpers)
    })
}

/// Like [`render_statement`], but for generated stream-transition bodies:
/// candle helper calls render as scalar TA_STREAM_CANDLE* macros.
#[allow(clippy::implicit_hasher)]
pub fn render_statement_stream(
    stmt: &Statement,
    indent: usize,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    inline_counter: &Cell<usize>,
) -> String {
    STREAM_FMA.with(|f| {
        let fma_sets = f.borrow();
        let ctx = CRenderCtx {
            single_precision: false,
            inline_counter,
            stream_scalar_candles: true,
            fma: fma_sets.as_ref(),
            reload: &[],
            looped: false,
        };
        render_stmt(stmt, indent, &ctx, enums, registry, helpers)
    })
}

/// C-backend leaf formatting for the shared [`StatementEmitter`] tree-walk.
/// Bundles the render context with the enum/registry/helper services the hooks
/// need; the recursion and variant dispatch live in [`StatementEmitter::walk_stmt`].
#[derive(Clone, Copy)]
struct CStmt<'a> {
    ctx: &'a CRenderCtx<'a>,
    enums: &'a HashMap<String, EnumDef>,
    registry: &'a Registry,
    helpers: &'a HelperRegistry,
}

impl CStmt<'_> {
    /// `render` on a walker inside a loop with no reload list, or `None` when
    /// it already is one.
    fn in_loop(&self, render: impl FnOnce(&CStmt) -> String) -> Option<String> {
        (!self.ctx.reload.is_empty() || !self.ctx.looped).then(|| {
            let ctx = CRenderCtx { reload: &[], looped: true, ..*self.ctx };
            render(&CStmt { ctx: &ctx, ..*self })
        })
    }

    /// Render the shared tail of an `if`: the then-body followed by the else
    /// branch (with the `} else if` collapse + leading-comment peel). Shared by
    /// the flat and multi-line-condition rendering paths.
    fn render_if_tail(&self, then_body: &[Statement], else_body: &[Statement], indent: usize) -> String {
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
                for c in &else_body[..code_start] {
                    out.push_str(&self.walk_stmt(c, indent));
                }
                out.push_str(&format!("{pad}}} else "));
                out.push_str(self.walk_stmt(&else_body[code_start], indent).trim_start());
                return out;
            }
            out.push_str(&format!("{pad}}} else "));
            out.push_str(&format!("\n{pad}{{\n"));
            for s in else_body {
                out.push_str(&self.walk_stmt(s, indent + 3));
            }
            out.push_str(&format!("{pad}}}\n"));
        }
        out
    }
}

impl StatementEmitter for CStmt<'_> {
    fn comment(&self, lines: &[String], indent: usize) -> String {
        super::stmt_walk::block_comment(lines, indent)
    }

    /// `TA_UNROLL(n)` verbatim — `ta_utility.h` expands it to the GCC/Clang
    /// unroll pragma and to nothing on every other compiler, so the macro is
    /// the whole portability story and none of it leaks into the generator.
    fn unroll_hint(&self, count: u32, indent: usize) -> String {
        format!("{}TA_UNROLL({count})\n", " ".repeat(indent))
    }

    #[allow(clippy::too_many_lines)]
    fn circ_buf(&self, op: &CircBuf, indent: usize) -> String {
        let pad = " ".repeat(indent);
        match op {
            // Storage is hoisted/declared by emit_c_var_decls; nothing to emit here.
            CircBuf::Prolog { .. } => String::new(),
            // Advance with conditional reset (not modulo) — matches the reference macro.
            CircBuf::Next { id } => {
                format!("{pad}{id}_Idx++;\n{pad}if( {id}_Idx > maxIdx_{id} ) {id}_Idx = 0;\n")
            }
            // Free each heap buffer iff it was allocated (pointer != the stack
            // buffer), then point it back at the stack buffer. The reset keeps
            // the pointer answering `!= &local_x[0]` truthfully after the free,
            // so a later sibling's allocation failure cannot free it twice.
            CircBuf::Destroy { id, layout } => {
                let mut s = String::new();
                for (storage, _t) in circbuf_fields(id, layout) {
                    s.push_str(&format!(
                        "{pad}if( {storage} != &local_{storage}[0] ) \
                         {{ TA_Free( {storage} ); {storage} = &local_{storage}[0]; }}\n"
                    ));
                }
                s
            }
            // Always use the stack buffer; bound from its static capacity.
            CircBuf::InitLocalOnly { id, layout } => {
                let fields = circbuf_fields(id, layout);
                let mut s = String::new();
                for (storage, _t) in &fields {
                    s.push_str(&format!("{pad}{storage} = &local_{storage}[0];\n"));
                }
                if !circbuf_index_unused(id) {
                    let (first, first_t) = &fields[0];
                    let et = c_type_name(first_t);
                    s.push_str(&format!(
                        "{pad}maxIdx_{id} = (int)(sizeof(local_{first})/sizeof({et}))-1;\n"
                    ));
                    s.push_str(&format!("{pad}{id}_Idx = 0;\n"));
                }
                s
            }
            // Stack-first hybrid (ta_memory.h #else): heap-allocate only when the runtime
            // size exceeds the static stack capacity; otherwise point at the stack buffer.
            CircBuf::Init { id, layout, size } => {
                let fields = circbuf_fields(id, layout);
                let sz = render_expr(size, self.ctx, self.registry, self.helpers);
                let sz = if matches!(size, Expr::Var(_)) { sz } else { format!("({sz})") };
                let (first, first_t) = &fields[0];
                let et0 = c_type_name(first_t);
                let mut s = String::new();
                s.push_str(&format!(
                    "{pad}if( {sz} < 1 ) return TA_INTERNAL_ERROR({eid});\n",
                    eid = crate::internal_error_ids::site(&format!("circbuf.{id}"))
                ));
                s.push_str(&format!(
                    "{pad}if( (int){sz} > (int)(sizeof(local_{first})/sizeof({et0})) )\n{pad}{{\n"
                ));
                // On failure, release everything already taken: the CIRCBUFs
                // declared before this one (each still pointing at its stack
                // buffer if it never allocated, so the guard makes those a
                // no-op) and this CIRCBUF's own earlier field buffers.
                let earlier = circbufs_declared_before(id);
                let mut allocated: Vec<String> = Vec::new();
                for (storage, t) in &fields {
                    let et = c_type_name(t);
                    s.push_str(&format!(
                        "{pad}   {storage} = TA_Malloc( sizeof({et})*{sz} );\n"
                    ));
                    s.push_str(&format!("{pad}   if( !{storage} )\n{pad}   {{\n"));
                    for prev in &allocated {
                        s.push_str(&format!("{pad}      TA_Free( {prev} );\n"));
                    }
                    for prev in &earlier {
                        s.push_str(&format!(
                            "{pad}      if( {prev} != &local_{prev}[0] ) TA_Free( {prev} );\n"
                        ));
                    }
                    s.push_str(&format!("{pad}      return TA_ALLOC_ERR;\n{pad}   }}\n"));
                    allocated.push(storage.clone());
                }
                s.push_str(&format!("{pad}}}\n{pad}else\n{pad}{{\n"));
                for (storage, _t) in &fields {
                    s.push_str(&format!("{pad}   {storage} = &local_{storage}[0];\n"));
                }
                s.push_str(&format!("{pad}}}\n"));
                if !circbuf_index_unused(id) {
                    s.push_str(&format!("{pad}maxIdx_{id} = ({sz}-1);\n"));
                    s.push_str(&format!("{pad}{id}_Idx = 0;\n"));
                }
                s
            }
        }
    }

    #[allow(clippy::too_many_lines, clippy::cognitive_complexity)]
    fn var_decl(&self, var_type: &VarType, name: &str, init: &Option<Expr>, indent: usize) -> String {
        let pad = " ".repeat(indent);
        let decl = c_decl(var_type, name);
        match init {
            Some(init_expr) => {
                // Hoist multi-statement helpers from the init expression
                let mut hoisted = Vec::new();
                let mut cnt = self.ctx.inline_counter.get();
                let new_init = hoist_block_helpers(
                    init_expr, self.helpers, &mut hoisted, &mut cnt, C_CANDLE_MACRO_FNS,
                );
                self.ctx.inline_counter.set(cnt);
                let mut out = render_hoisted_blocks(
                    &hoisted, indent, self.ctx, self.enums, self.registry,
                    self.helpers,
                );
                out.push_str(&format!(
                    "{pad}{decl} = {};\n",
                    render_expr(&new_init, self.ctx, self.registry, self.helpers)
                ));
                out
            }
            None => format!("{pad}{decl};\n"),
        }
    }

    #[allow(clippy::too_many_lines, clippy::cognitive_complexity)]
    fn assign(&self, target: &Expr, value: &Expr, compound: bool, indent: usize) -> String {
        let pad = " ".repeat(indent);
        // Hoist multi-statement helpers from the value expression
        let mut hoisted = Vec::new();
        let mut cnt = self.ctx.inline_counter.get();
        let new_value = hoist_block_helpers(
            value, self.helpers, &mut hoisted, &mut cnt, C_CANDLE_MACRO_FNS,
        );
        // Canonicalize accumulator recurrences so batch and stream fuse the same
        // product (the streaming rewrite can reorder `k*x + (1-k)*prev`).
        let new_value = if fma::EMIT_FMA {
            fma::canonicalize_accumulator_add(target, &new_value)
        } else {
            new_value
        };
        self.ctx.inline_counter.set(cnt);
        let mut out = render_hoisted_blocks(
            &hoisted, indent, self.ctx, self.enums, self.registry,
            self.helpers,
        );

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
                            BinOp::BitwiseAnd => "&=",
                            BinOp::BitwiseOr => "|=",
                            BinOp::BitwiseXor => "^=",
                            BinOp::Shl => "<<=",
                            BinOp::Shr => ">>=",
                            BinOp::Mod
                            | BinOp::LessEq
                            | BinOp::Less
                            | BinOp::Greater
                            | BinOp::GreaterEq
                            | BinOp::Eq
                            | BinOp::NotEq
                            | BinOp::And
                            | BinOp::Or => "",
                        };
                        if !op_str.is_empty() {
                            let target_str =
                                render_assign_target(target, self.ctx, self.registry, self.helpers);
                            out.push_str(&format!(
                                "{}{}{} {};\n",
                                pad,
                                target_str,
                                op_str,
                                render_expr(right, self.ctx, self.registry, self.helpers)
                            ));
                            return out;
                        }
                    }
                }
            }
        }
        let target_str = render_assign_target(target, self.ctx, self.registry, self.helpers);
        let value_str = match running_min_max(target, &new_value, self.ctx) {
            Some((name, r)) => format!(
                "{name}({}, {})",
                target_str.trim_end(),
                render_expr(r, self.ctx, self.registry, self.helpers)
            ),
            None => match zero_pick(target, &new_value, self.ctx) {
                Some((name, args)) => {
                    let args: Vec<String> =
                        args.iter().map(|e| render_expr(e, self.ctx, self.registry, self.helpers)).collect();
                    format!("{name}({})", args.join(", "))
                }
                None => match unpredictable_min_max(target, &new_value, self.ctx) {
                    Some((name, [a, b])) => format!(
                        "{name}({}, {})",
                        render_expr(a, self.ctx, self.registry, self.helpers),
                        render_expr(b, self.ctx, self.registry, self.helpers)
                    ),
                    None => render_expr(&new_value, self.ctx, self.registry, self.helpers),
                },
            },
        };
        let reload = !compound
            && matches!(target, Expr::Var(x) if self.ctx.reload.iter().any(|(n, v)| n == x && v == value));
        if reload {
            out.push_str(&format!("{pad}{target_str}= TA_RELOAD({value_str});\n"));
        } else {
            out.push_str(&format!("{pad}{target_str}= {value_str};\n"));
        }
        out
    }

    fn expr_stmt(&self, e: &Expr, indent: usize) -> String {
        let pad = " ".repeat(indent);
        // Statement-level expression: render a bare call/macro for its side effects.
        // Skip bare variable statements (no side effects — e.g. inlined identity
        // helpers). Exception: a Var containing whitespace is a verbatim
        // statement escape (the stream emitter's `goto TA_stream_capture_`).
        if let Expr::Var(v) = e {
            if v.contains(' ') {
                return format!("{pad}{v};\n");
            }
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
            return format!(
                "{}{};\n",
                pad,
                render_func_call(fname, args, self.ctx, self.registry, self.helpers)
            );
        }
        String::new()
    }

    fn while_loop(&self, condition: &Expr, body: &[Statement], indent: usize) -> String {
        if let Some(out) = self.in_loop(|s| s.while_loop(condition, body, indent)) {
            return out;
        }
        let pad = " ".repeat(indent);
        let mut hoisted = Vec::new();
        let mut cnt = self.ctx.inline_counter.get();
        let new_cond = hoist_block_helpers(condition, self.helpers, &mut hoisted, &mut cnt, C_CANDLE_MACRO_FNS);
        self.ctx.inline_counter.set(cnt);
        let mut out = String::new();
        out.push_str(&render_hoisted_blocks(
            &hoisted, indent, self.ctx, self.enums, self.registry, self.helpers,
        ));
        out.push_str(&format!(
            "{}while( {} )\n{}{{\n",
            pad,
            render_expr(&new_cond, self.ctx, self.registry, self.helpers),
            pad
        ));
        for s in body {
            out.push_str(&self.walk_stmt(s, indent + 3));
        }
        out.push_str(&format!("{pad}}}\n"));
        out
    }

    fn do_while(&self, condition: &Expr, body: &[Statement], indent: usize) -> String {
        if let Some(out) = self.in_loop(|s| s.do_while(condition, body, indent)) {
            return out;
        }
        let pad = " ".repeat(indent);
        let mut out = format!("{pad}do\n{pad}{{\n");
        for s in body {
            out.push_str(&self.walk_stmt(s, indent + 3));
        }
        let mut hoisted = Vec::new();
        let mut cnt = self.ctx.inline_counter.get();
        let new_cond = hoist_block_helpers(condition, self.helpers, &mut hoisted, &mut cnt, C_CANDLE_MACRO_FNS);
        self.ctx.inline_counter.set(cnt);
        out.push_str(&render_hoisted_blocks(
            &hoisted, indent, self.ctx, self.enums, self.registry, self.helpers,
        ));
        out.push_str(&format!(
            "{}}} while( {} );\n",
            pad,
            render_expr(&new_cond, self.ctx, self.registry, self.helpers)
        ));
        out
    }

    #[allow(clippy::too_many_lines, clippy::cognitive_complexity)]
    fn if_stmt(&self, condition: &Expr, then_body: &[Statement], else_body: &[Statement], cond_comments: &[Option<Vec<String>>], indent: usize) -> String {
        let pad = " ".repeat(indent);
        if cond_comments.is_empty() {
            if let Some((target, args)) = order_step(condition, then_body, else_body, self.ctx) {
                let target = render_assign_target(&target, self.ctx, self.registry, self.helpers);
                let args: Vec<String> =
                    args.iter().map(|e| render_expr(e, self.ctx, self.registry, self.helpers)).collect();
                let step = if self.ctx.looped { "TA_ORDER_STEP" } else { "TA_ORDER_STEP_ONCE" };
                return format!("{pad}{target}= {step}({});\n", args.join(", "));
            }
        }
        if let (Some(sets), Some((max, args))) = (self.ctx.fma, super::select_rule::released_clamp(condition, then_body, else_body, self.ctx.looped)) {
            let fs = sets.view();
            if cond_comments.is_empty() && args.iter().all(|e| !fma::is_definitely_integer(e, &fs) && fma::expr_is_float_typed(e, Some(&fs))) {
                let target = render_assign_target(args[1], self.ctx, self.registry, self.helpers);
                let args = args.map(|e| render_expr(e, self.ctx, self.registry, self.helpers));
                let name = if max { "TA_RELEASED_MAX" } else { "TA_RELEASED_MIN" };
                return format!("{pad}{target}= {name}({});\n", args.join(", "));
            }
        }
        // Split `if(A && B)` into nested `if(A) { if(B)` when either side
        // contains a candle macro call (ta_candlerange/ta_candleaverage).
        // This prevents the compiler from speculatively computing both sides
        // of the &&, which wastes expensive fdiv cycles on the common path
        // where the first condition fails. (Runs before the commented-condition
        // path so split decisions — and thus the emitted tokens — are unchanged.)
        if let Expr::BinOp(left, BinOp::And, right) = condition {
            if expr_directly_contains_candle_call(left)
                && expr_directly_contains_candle_call(right)
            {
                let (outer_comments, inner_comments) = super::common::split_cond_comments(left, right, cond_comments);
                // Render as: if(left) { if(right) { then } else { els } } else { els }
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
            let new_cond = hoist_block_helpers(condition, self.helpers, &mut hoisted, &mut cnt, C_CANDLE_MACRO_FNS);
            self.ctx.inline_counter.set(cnt);
            // Both hooks restate `binop`'s operand rules for one child; the
            // -Wparentheses parens around an `&&` group inside `||` land in
            // `wraps`, since only a descended child can be such a group.
            let operand = |o: &Expr, op: &BinOp, is_right: bool| {
                wrap_child(
                    render_expr(o, self.ctx, self.registry, self.helpers),
                    o,
                    binop_prec(op),
                    is_right,
                )
            };
            let wraps = |o: &Expr, op: &BinOp, is_right: bool| {
                let (cp, pp) = (expr_prec(o), binop_prec(op));
                cp < pp
                    || (cp == pp && is_right)
                    || (matches!(op, BinOp::Or) && matches!(o, Expr::BinOp(_, BinOp::And, _)))
            };
            let flat = render_expr(&new_cond, self.ctx, self.registry, self.helpers);
            if let Some(cond_text) = super::stmt_walk::render_cond_tree(
                &new_cond,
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

        let mut hoisted = Vec::new();
        let mut cnt = self.ctx.inline_counter.get();
        let new_cond = hoist_block_helpers(condition, self.helpers, &mut hoisted, &mut cnt, C_CANDLE_MACRO_FNS);
        self.ctx.inline_counter.set(cnt);
        let mut out = String::new();
        out.push_str(&render_hoisted_blocks(
            &hoisted, indent, self.ctx, self.enums, self.registry, self.helpers,
        ));
        out.push_str(&format!(
            "{}if( {} )\n{}{{\n",
            pad,
            render_expr(&new_cond, self.ctx, self.registry, self.helpers),
            pad
        ));
        out.push_str(&self.render_if_tail(then_body, else_body, indent));
        out
    }

    fn return_stmt(&self, value: &Option<Expr>, indent: usize) -> String {
        let pad = " ".repeat(indent);
        match value {
            Some(expr) => {
                let rendered = render_return_expr(expr, self.ctx, self.registry, self.helpers);
                format!("{pad}return {rendered};\n")
            }
            None => format!("{pad}return;\n"),
        }
    }

    fn for_loop(&self, var: &str, count: &Expr, body: &[Statement], indent: usize) -> String {
        if let Some(out) = self.in_loop(|s| s.for_loop(var, count, body, indent)) {
            return out;
        }
        let pad = " ".repeat(indent);
        let mut out = format!(
            "{}for( {} = {}; {} > 0; {}-- )\n{}{{\n",
            pad,
            var,
            render_expr(count, self.ctx, self.registry, self.helpers),
            var,
            var,
            pad
        );
        for s in body {
            out.push_str(&self.walk_stmt(s, indent + 3));
        }
        out.push_str(&format!("{pad}}}\n"));
        out
    }

    fn for_c(&self, init: &Statement, condition: &Expr, update: &Statement, body: &[Statement], indent: usize) -> String {
        if let Some(out) = self.in_loop(|s| s.for_c(init, condition, update, body, indent)) {
            return out;
        }
        let pad = " ".repeat(indent);
        if let Some(m) = vmath_map(init, condition, update, body) {
            // Each argument is the plain loop's own rendering of that piece, which
            // is what makes the macro's plain expansion that loop token for token.
            let expr = |e: &Expr| render_expr(e, self.ctx, self.registry, self.helpers);
            let target = render_assign_target(m.target, self.ctx, self.registry, self.helpers);
            let mut out: String = body
                .iter()
                .filter(|s| matches!(s, Statement::Comment(_)))
                .map(|c| self.walk_stmt(c, indent))
                .collect();
            out.push_str(&format!(
                "{pad}TA_VMATH_MAP( {}, {}, {}, {}, {}, {}, {} )\n",
                m.kernel,
                m.cursor,
                expr(m.first),
                expr(m.last),
                m.out_cursor,
                target.trim_end(),
                expr(m.source)
            ));
            return out;
        }
        let init_str = render_forc_part(
            init, self.ctx, self.enums, self.registry, self.helpers,
        );
        let update_str = render_forc_part(
            update, self.ctx, self.enums, self.registry, self.helpers,
        );
        // `min` is a macro that reads its argument twice.
        let test = super::lockstep::capped(condition, &|e| matches!(e, Expr::Var(_)))
            .map_or_else(|| condition.clone(), |c| {
                let limit = Expr::FuncCall("min".into(), vec![Expr::IntLiteral(c.cap), c.bound.clone()]);
                Expr::BinOp(Box::new(Expr::Var(c.var.into())), BinOp::Less, Box::new(limit))
            });
        let mut out = format!(
            "{}for( {}; {}; {} )\n{}{{\n",
            pad,
            init_str.trim(),
            render_expr(&test, self.ctx, self.registry, self.helpers),
            update_str.trim(),
            pad
        );
        for s in body {
            out.push_str(&self.walk_stmt(s, indent + 3));
        }
        out.push_str(&format!("{pad}}}\n"));
        out
    }

    #[allow(clippy::too_many_lines, clippy::cognitive_complexity)]
    fn switch(&self, expr: &Expr, cases: &[(String, Vec<Statement>)], default: &[Statement], indent: usize) -> String {
        let pad = " ".repeat(indent);
        // Detect candle rangeType switches: each case assigns to the same
        // variable. Emit as a ternary chain instead of a switch — the compiler
        // loop-unswitches ternary chains much more aggressively, producing
        // specialized tight loops like the reference library's macro expansion.
        if let Some(ternary) = try_render_switch_as_ternary(
            expr, cases, default, &pad, self.ctx, self.registry, self.helpers,
        ) {
            return ternary;
        }

        let mut out = format!(
            "{}switch( {} )\n{}{{\n",
            pad,
            render_expr(expr, self.ctx, self.registry, self.helpers),
            pad
        );
        for (label, case_body) in cases {
            let c_label = render_c_switch_label(label, self.enums);
            out.push_str(&format!("{pad}case {c_label}:\n"));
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

fn render_stmt(
    stmt: &Statement,
    indent: usize,
    ctx: &CRenderCtx,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    CStmt { ctx, enums, registry, helpers }.walk_stmt(stmt, indent)
}

/// Try to render a switch as a ternary chain.
///
/// Detects the pattern where every case (and default) assigns to the SAME target variable.
/// This is the candle rangeType switch pattern. Ternary chains get loop-unswitched by
/// the compiler much more aggressively than switch statements, matching the reference
/// library's `TA_CandleRange()` macro behavior.
///
/// Returns `Some(rendered)` if the switch can be converted, `None` otherwise.
#[allow(clippy::too_many_arguments)]
fn try_render_switch_as_ternary(
    expr: &Expr,
    cases: &[(String, Vec<Statement>)],
    default: &[Statement],
    pad: &str,
    ctx: &CRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> Option<String> {
    // Only convert switches with numeric case labels (candle rangeType pattern).
    // Enum switches (like MA's MAType dispatch) must stay as switch statements.
    for (label, _) in cases {
        if label.parse::<i32>().is_err() {
            return None;
        }
    }

    // Each case must be exactly one Assign statement to the same target.
    let mut target_name: Option<String> = None;
    let mut case_exprs: Vec<(&str, String)> = Vec::new();

    for (label, body) in cases {
        if body.len() != 1 {
            return None;
        }
        if let Statement::Assign {
            target,
            value,
            compound: false,
        } = &body[0]
        {
            let tgt = render_expr(target, ctx, registry, helpers);
            if let Some(ref prev) = target_name {
                if *prev != tgt {
                    return None; // Different targets — not a simple switch
                }
            } else {
                target_name = Some(tgt.clone());
            }
            let val = render_expr(value, ctx, registry, helpers);
            case_exprs.push((label.as_str(), val));
        } else {
            return None; // Not a simple assignment
        }
    }

    // Default must also be a single assignment to the same target (or empty)
    let default_expr = if default.len() == 1 {
        if let Statement::Assign {
            target,
            value,
            compound: false,
        } = &default[0]
        {
            let tgt = render_expr(target, ctx, registry, helpers);
            if target_name.as_ref().is_some_and(|t| *t != tgt) {
                return None;
            }
            render_expr(value, ctx, registry, helpers)
        } else {
            return None;
        }
    } else if default.is_empty() {
        "0.0".to_string()
    } else {
        return None;
    };

    let target = target_name?;
    let switch_expr = render_expr(expr, ctx, registry, helpers);

    // Build nested ternary: (expr==0 ? val0 : (expr==1 ? val1 : (expr==2 ? val2 : default)))
    let mut ternary = default_expr;
    for (label, val) in case_exprs.iter().rev() {
        ternary = format!("(({switch_expr}=={label}) ? ({val}) : ({ternary}))");
    }

    Some(format!("{pad}{target} = {ternary};\n"))
}

/// Render a switch case label for C output.
/// Looks up the label in the enum registry to resolve the plain C enumerator name.
/// Falls back to the raw label if not an enum variant.
pub(crate) fn render_c_switch_label(label: &str, enums: &HashMap<String, EnumDef>) -> String {
    if let Some((_def, variant)) = lookup_variant(label, enums) {
        variant.c_name.clone()
    } else {
        label.to_string()
    }
}

fn render_assign_target(
    expr: &Expr,
    ctx: &CRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    match expr {
        Expr::Var(name) if name == "outBegIdx" || name == "outNBElement" => {
            format!("*{name} ")
        }
        Expr::Var(name) => format!("{name} "),
        Expr::ArrayAccess(name, idx) => {
            format!(
                "{}[{}] ",
                name,
                render_expr(idx, ctx, registry, helpers)
            )
        }
        Expr::Literal(_)
        | Expr::IntLiteral(_)
        | Expr::BinOp(_, _, _)
        | Expr::Cast(_, _)
        | Expr::Not(_)
        | Expr::Neg(_)
        | Expr::BitwiseNot(_)
        | Expr::FuncCall(_, _)
        | Expr::PointerDeref(_)
        | Expr::AddressOf(_)
        | Expr::PostIncrement(_)
        | Expr::PostDecrement(_)
        | Expr::PreIncrement(_)
        | Expr::PreDecrement(_)
        | Expr::Ternary(_, _, _) => render_expr(expr, ctx, registry, helpers),
    }
}

/// Render a return expression, mapping known enum values to C constants.
fn render_return_expr(
    expr: &Expr,
    ctx: &CRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    // Handle known RetCode enum values when expressed as Var
    if let Expr::Var(name) = expr {
        return match name.as_str() {
            "SUCCESS" => "TA_SUCCESS".to_string(),
            "BadParam" => "TA_BAD_PARAM".to_string(),
            "INSUFFICIENT_HISTORY" => "TA_INSUFFICIENT_HISTORY".to_string(),
            "OutOfRangeEndIndex" => "TA_OUT_OF_RANGE_END_INDEX".to_string(),
            "OutOfRangeStartIndex" => "TA_OUT_OF_RANGE_START_INDEX".to_string(),
            "ALLOC_ERR" => "TA_ALLOC_ERR".to_string(),
            "INTERNAL_ERROR" => "TA_INTERNAL_ERROR".to_string(),
            _ => render_expr(expr, ctx, registry, helpers),
        };
    }
    render_expr(expr, ctx, registry, helpers)
}

#[allow(clippy::too_many_lines)]
/// C-backend leaf formatting for the shared [`ExprEmitter`] tree-walk. Bundles the
/// render context with the registry/helper services the call-dispatch hooks need;
/// the recursion itself lives in [`ExprEmitter::walk`].
struct CExpr<'a> {
    ctx: &'a CRenderCtx<'a>,
    registry: &'a Registry,
    helpers: &'a HelperRegistry,
}

impl ExprEmitter for CExpr<'_> {
    fn var(&self, name: &str) -> String {
        match name {
            "BAD_PARAM" => "TA_BAD_PARAM".to_string(),
            "INSUFFICIENT_HISTORY" => "TA_INSUFFICIENT_HISTORY".to_string(),
            "SUCCESS" => "TA_SUCCESS".to_string(),
            "ALLOC_ERR" => "TA_ALLOC_ERR".to_string(),
            "INTERNAL_ERROR" => "TA_INTERNAL_ERROR".to_string(),
            _ => name.to_string(),
        }
    }

    fn array_access(&self, name: &str, idx: &Expr) -> String {
        let access = format!("{}[{}]", name, self.walk(idx));
        // Single-precision (TA_S_) variants take `const float` inputs but compute
        // and store in `double`. Widen each float input element as it is read so
        // the arithmetic runs in double: otherwise two float inputs combined
        // directly (e.g. TA_S_MULT's inReal0[i]*inReal1[i], or the price-average
        // sums in TA_S_MEDPRICE/TYPPRICE) round — and can overflow to inf — in
        // float before the result is widened. Reported as PR #33 (@iglesias).
        // The cast is emitted only for float inputs in the single-precision
        // variant; the double variant is byte-for-byte unchanged.
        if self.ctx.single_precision && is_input_param_name(name) {
            format!("(double){access}")
        } else {
            access
        }
    }

    fn binop(&self, left: &Expr, op: &BinOp, right: &Expr) -> String {
        // Fused multiply-add: (a * b) + c → fma(a, b, c) (C99 <math.h>, already
        // included). Both the double and single-precision (TA_S_*)
        // paths compute in `double` (PR #33 widens float reads), so `fma` — never
        // `fmaf` — is correct for both. The args are rendered by `self.walk`, and
        // `fma(...)` is a call (atomic), so no outer parens / wrap_child needed.
        if fma::EMIT_FMA {
            if let Some(fs) = self.ctx.fma {
                if let Some((a, b, c)) = fma::fuse_operands(left, op, right, &fs.view()) {
                    return format!("fma({}, {}, {})", self.walk(a), self.walk(b), self.walk(c));
                }
            }
        }
        if self.ctx.looped {
            if let Some(q) = divide_diff(left, op, right) {
                let [a, p, b, q] = q.map(|e| self.walk(e));
                return format!("TA_DIVIDE_DIFF({a}, {p}, {b}, {q})");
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
        // In single-precision variants, input params are const float* while
        // outputs and temp buffers are double*. A float input can never
        // legally occupy the same buffer as a double array, so an == / !=
        // between them folds to a constant — mirroring the Java backend
        // (which must fold: Java rejects the comparison outright) and the
        // frozen reference (which compiled the scratch election out of the
        // USE_SINGLE_PRECISION_INPUT path: "Always alloc, since output is of
        // different type"). The old (void *) cast merely silenced
        // -Wcompare-distinct-pointer-types; a *live* mixed-width election
        // writes 8-byte doubles across the 4-byte float samples it still has
        // to read (issue #130). Same-typed pointers compare normally.
        if self.ctx.single_precision
            && matches!(op, BinOp::Eq | BinOp::NotEq)
            && is_pointer_var(left)
            && is_pointer_var(right)
        {
            let left_is_input = matches!(left, Expr::Var(n) if is_input_param_name(n));
            let right_is_input = matches!(right, Expr::Var(n) if is_input_param_name(n));
            if left_is_input != right_is_input {
                return if matches!(op, BinOp::Eq) { "0".to_string() } else { "1".to_string() };
            }
        }
        // Parenthesize an operand only when its own operator binds *looser* than
        // this one (or ties on the right, since every binary operator here is
        // left-associative) — the minimal parens that preserve the IR grouping.
        let pp = binop_prec(op);
        let mut l = wrap_child(self.walk(left), left, pp, false);
        let mut r = wrap_child(self.walk(right), right, pp, true);
        // `&&` binds tighter than `||`, so precedence alone needs no parens
        // here -- but GCC's -Wparentheses asks for them, and stating the
        // grouping is what makes a long candlestick predicate readable.
        if matches!(op, BinOp::Or) {
            if matches!(left, Expr::BinOp(_, BinOp::And, _)) {
                l = format!("({l})");
            }
            if matches!(right, Expr::BinOp(_, BinOp::And, _)) {
                r = format!("({r})");
            }
        }
        format!("{l} {op_str} {r}")
    }

    fn cast(&self, var_type: &VarType, inner: &Expr) -> String {
        let c_type = c_type_name(var_type);
        // In single-precision variants `array_access` already widens a float input
        // element read to double. Drop a redundant source-level `(double)` around
        // such a read so we emit `(double)inX[i]`, not `(double)(double)inX[i]`.
        if self.ctx.single_precision && matches!(var_type, VarType::Real) {
            if let Expr::ArrayAccess(name, _) = inner {
                if is_input_param_name(name) {
                    return self.walk(inner);
                }
            }
        }
        // A cast binds as a prefix-unary operator; only wrap a looser-binding
        // operand (a binary op or ternary).
        let s = self.walk(inner);
        let s = if expr_prec(inner) < 12 { format!("({s})") } else { s };
        format!("({c_type}){s}")
    }

    fn not(&self, inner: &Expr) -> String {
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
        format!("*{name}")
    }

    fn address_of(&self, inner: &Expr) -> String {
        // `&arr[i]` needs an lvalue. In single-precision variants `array_access`
        // would widen an input read to `(double)inX[i]` (an rvalue), so taking its
        // address is ill-formed — emit the raw element access here instead.
        if let Expr::ArrayAccess(name, idx) = inner {
            return format!("&{}[{}]", name, self.walk(idx));
        }
        format!("&{}", self.walk(inner))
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
        let c = self.walk(cond);
        let t = self.walk(then_expr);
        let e = self.walk(else_expr);
        // Wrap a compound condition (conventional and readable); the arms only
        // need wrapping when they nest another ternary.
        let c = if matches!(cond, Expr::BinOp(..) | Expr::Ternary(..)) {
            format!("({c})")
        } else {
            c
        };
        let t = if matches!(then_expr, Expr::Ternary(..)) { format!("({t})") } else { t };
        let e = if matches!(else_expr, Expr::Ternary(..)) { format!("({e})") } else { e };
        format!("{c} ? {t} : {e}")
    }
}

/// A running minimum or maximum the body carries from bar to bar, which
/// `ta_utility.h` spells as the target's own instruction where it has one.
/// Keep the operands in the input's order: the macro's fallback is the same
/// ternary, and another order is other object code on every target it does
/// nothing for.
fn running_min_max<'e>(
    target: &Expr,
    value: &'e Expr,
    ctx: &CRenderCtx,
) -> Option<(&'static str, &'e Expr)> {
    let Expr::Var(name) = target else { return None };
    let carried = ctx.fma.is_some_and(|f| f.running_extreme_targets.contains(fma::stream_base(name)));
    if !carried {
        return None;
    }
    let (is_max, r) = super::select_chain::running_extreme_of(name, value)?;
    Some((if is_max { "TA_MAX_GT" } else { "TA_MIN_LT" }, r))
}

/// `t = a > b ? x : 0.0`, or with `<`, or with the arms swapped: the compare-mask
/// macro that keeps it a select, for a local `t` that no loop-carried chain runs
/// through. Only a strict compare of reals, pure operands and a plain kept arm,
/// which the mask evaluates unconditionally: the macro's bits are the ternary's
/// then, NaN and signed zero included.
fn zero_pick<'e>(target: &Expr, value: &'e Expr, ctx: &CRenderCtx) -> Option<(&'static str, [&'e Expr; 3])> {
    let Expr::Var(name) = target else { return None };
    let sets = ctx.fma?;
    if fma::stream_base(name) != name || sets.recurrent_select_targets.contains(name) {
        return None;
    }
    let Expr::Ternary(cond, then_e, else_e) = value else { return None };
    let Expr::BinOp(l, op, r) = cond.as_ref() else { return None };
    let gt = match op {
        BinOp::Greater => true,
        BinOp::Less => false,
        _ => return None,
    };
    let fs = sets.view();
    let int = |e: &Expr| matches!(e, Expr::IntLiteral(_)) || fma::is_definitely_integer(e, &fs);
    let real = |e: &Expr| fma::expr_is_float_typed(e, Some(&fs));
    if int(l) || int(r) || !(real(l) || real(r)) {
        return None;
    }
    let pure = |e: &Expr| !crate::streaming::expr_effect(e, &|f| MathFn::from_name(f).is_some());
    if !pure(l) || !pure(r) {
        return None;
    }
    // `x > 0.0 ? x : 0.0` is a max, one MAXSD that compilers already emit.
    let same = crate::streaming::exprs_equal;
    if (same(then_e, l) && same(else_e, r)) || (same(then_e, r) && same(else_e, l)) {
        return None;
    }
    let is_zero = |e: &Expr| matches!(e, Expr::Literal(v) if v.to_bits() == 0);
    let is_plain = |e: &Expr| matches!(e, Expr::Var(_) | Expr::Literal(_));
    if is_zero(else_e) && is_plain(then_e) {
        return Some((if gt { "TA_KEEP_IF_GT" } else { "TA_KEEP_IF_LT" }, [l, r, then_e]));
    }
    if is_zero(then_e) && is_plain(else_e) {
        return Some((if gt { "TA_ZERO_IF_GT" } else { "TA_ZERO_IF_LT" }, [l, r, else_e]));
    }
    None
}

/// `out[i] = a < b ? a : b` or `out[i] = a > b ? a : b` over two real
/// variables, in any spelling, as `TA_MIN_LT_UNPREDICTABLE(a, b)` /
/// `TA_MAX_GT_UNPREDICTABLE(a, b)` when the target is a real output: two values
/// computed for the bar, whose compare a branch mispredicts on about half of
/// them. Elsewhere (a running peak, a clamp, a scan over a sorted window) the
/// compare goes one way on most bars and the branch is faster. Never in a
/// `TA_S_` body: gcc vectorizes its ternary loop, and the asm would stop it.
/// Nor in the stream Open body (a subscript scaled by the stride): its plain
/// `Open` stores every bar to one local, and gcc computes only the last bar of
/// a ternary there, but every bar of the asm. The ternary's false arm must stay
/// `b`.
fn unpredictable_min_max<'e>(target: &Expr, value: &'e Expr, ctx: &CRenderCtx) -> Option<(&'static str, [&'e Expr; 2])> {
    if ctx.single_precision {
        return None;
    }
    if let Expr::ArrayAccess(_, idx) = target {
        if matches!(idx.as_ref(), Expr::BinOp(_, BinOp::Mul, s) if matches!(s.as_ref(), Expr::Var(v) if v == super::c_stream::OUT_STRIDE)) {
            return None;
        }
    }
    let sets = ctx.fma?;
    let Expr::Ternary(cond, then_e, else_e) = value else { return None };
    let Expr::BinOp(l, op, r) = cond.as_ref() else { return None };
    let fs = sets.view();
    let real = |e: &Expr| {
        matches!(e, Expr::Var(_)) && !fma::is_definitely_integer(e, &fs) && fma::expr_is_float_typed(e, Some(&fs))
    };
    if !real(l) || !real(r) {
        return None;
    }
    let (Expr::ArrayAccess(out, _) | Expr::PointerDeref(out)) = target else { return None };
    if !sets.real_output_names.contains(out) {
        return None;
    }
    let same = crate::streaming::exprs_equal;
    let direct = same(then_e, l) && same(else_e, r);
    let reversed = same(then_e, r) && same(else_e, l);
    if !direct && !reversed {
        return None;
    }
    let is_max = match op {
        BinOp::Greater => direct,
        BinOp::Less => !direct,
        _ => return None,
    };
    Some((if is_max { "TA_MAX_GT_UNPREDICTABLE" } else { "TA_MIN_LT_UNPREDICTABLE" }, [then_e.as_ref(), else_e.as_ref()]))
}

/// `a / (double)p - b / (double)q`, two running totals over their periods, as
/// the operands of `TA_DIVIDE_DIFF(a, p, b, q)`: one packed divide, which gcc
/// does not form itself.
fn divide_diff<'e>(left: &'e Expr, op: &BinOp, right: &'e Expr) -> Option<[&'e Expr; 4]> {
    let quotient = |e: &'e Expr| match e {
        Expr::BinOp(n, BinOp::Div, d)
            if matches!(d.as_ref(), Expr::Cast(t, v) if *t == VarType::Real && matches!(v.as_ref(), Expr::Var(_))) =>
        {
            Some((n.as_ref(), d.as_ref()))
        }
        _ => None,
    };
    if !matches!(op, BinOp::Sub) {
        return None;
    }
    let ((a, p), (b, q)) = (quotient(left)?, quotient(right)?);
    Some([a, p, b, q])
}

/// An [`super::select_rule::admitted_step`] that adds under one order and
/// subtracts under the other, as `acc = TA_ORDER_STEP(a, b, acc, x, y)`:
/// `a < b` adds `x`, `b < a` subtracts `y`.
fn order_step(cond: &Expr, then_body: &[Statement], else_body: &[Statement], ctx: &CRenderCtx) -> Option<(Expr, [Expr; 5])> {
    let step = super::select_rule::admitted_step(cond, then_body, else_body, ctx.fma?)?;
    let (a, b, up, dn) = match (&step.below, &step.above) {
        ((BinOp::Add, x), (BinOp::Sub, y)) => (step.a, step.b, *x, *y),
        ((BinOp::Sub, y), (BinOp::Add, x)) => (step.b, step.a, *x, *y),
        _ => return None,
    };
    let acc = Expr::Var(step.acc.to_string());
    Some((acc.clone(), [a.clone(), b.clone(), acc, up.clone(), dn.clone()]))
}

fn render_expr(
    expr: &Expr,
    ctx: &CRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    CExpr { ctx, registry, helpers }.walk(expr)
}

/// Render one of the boolean value builtins (the near-zero trio IS_ZERO /
/// IS_ZERO_SCALED / IS_ZERO_OR_NEG, plus the exact IS_FINITE) in C from already-rendered argument strings. This is the
/// single source of the C form for these predicates: both the indicator
/// `render_func_call` path and the `eval_predicate` server handler call it, so
/// the cross-language predicate test verifies exactly the form indicators use.
pub(crate) fn c_predicate_expr(which: SpecialBuiltin, args: &[String]) -> String {
    let a0 = args.first().map_or("0", String::as_str);
    match which {
        SpecialBuiltin::IsZero => format!("TA_IS_ZERO({a0})"),
        SpecialBuiltin::IsZeroScaled => {
            if args.len() == 2 {
                format!("TA_IS_ZERO_SCALED({}, {})", args[0], args[1])
            } else {
                "TA_IS_ZERO(0)".to_string()
            }
        }
        SpecialBuiltin::IsZeroOrNeg => format!("TA_IS_ZERO_OR_NEG({a0})"),
        SpecialBuiltin::IsFinite => format!("TA_IS_FINITE({a0})"),
        _ => "TA_IS_ZERO(0)".to_string(),
    }
}

/// Render an expression the way a stream transition renders one: candle
/// helpers map onto the scalar `TA_STREAM_CANDLE*` mirrors rather than the
/// array-indexed batch macros. The open-time derived fill uses this so ONE
/// spelling produces the ring's contents at both the fill and the per-bar push
/// (#229) -- otherwise the buffer is written by `TA_CANDLERANGE(SET,j)` and
/// read back against `TA_STREAM_CANDLERANGE(SET,o,h,l,c)`, and their agreement
/// rests only on the mirror comment in `ta_utility.h`.
pub(crate) fn render_expression_stream_candles(
    expr: &Expr,
    registry: &Registry,
    helpers: &HelperRegistry,
    inline_counter: &std::cell::Cell<usize>,
) -> String {
    STREAM_FMA.with(|f| {
        let fma_sets = f.borrow();
        let ctx = CRenderCtx {
            single_precision: false,
            inline_counter,
            stream_scalar_candles: true,
            fma: fma_sets.as_ref(),
            reload: &[],
            looped: false,
        };
        render_expr(expr, &ctx, registry, helpers)
    })
}

/// Crate-visible expression rendering (used by the stream emitter for
/// private-param init expressions and identity-guard conditions).
pub(crate) fn render_expression(
    expr: &Expr,
    registry: &Registry,
    helpers: &HelperRegistry,
    inline_counter: &std::cell::Cell<usize>,
) -> String {
    STREAM_FMA.with(|f| {
        let fma_sets = f.borrow();
        let ctx = CRenderCtx {
            single_precision: false,
            inline_counter,
            stream_scalar_candles: false,
            fma: fma_sets.as_ref(),
            reload: &[],
            looped: false,
        };
        render_expr(expr, &ctx, registry, helpers)
    })
}


/// Check if an expression is a variable that likely holds a pointer (array param
/// or buffer). Used to detect pointer aliasing comparisons that need void* casts.
/// Must NOT match integer variables like outBegIdx, outNBElement, tempInteger.
/// True for a TA-Lib input-array parameter name: `in` followed by an uppercase
/// letter (e.g. `inReal`, `inHigh`, `inClose`, `inReal0`).
fn is_input_param_name(name: &str) -> bool {
    name.starts_with("in") && name.len() > 2 && name.as_bytes()[2].is_ascii_uppercase()
}

fn is_pointer_var(expr: &Expr) -> bool {
    match expr {
        Expr::Var(name) => {
            // Input array params: inReal, inHigh, inLow, inClose, inVolume, inOpenInterest
            let is_input = is_input_param_name(name);
            // Output array params: outReal*, outSlowK, outFastK, outMACDSignal, etc.
            // Exclude integer outputs: outBegIdx, outNBElement, outIdx, outNbElement
            let is_output = name.starts_with("out")
                && !name.contains("BegIdx")
                && !name.contains("NbElement")
                && !name.contains("NBElement")
                && !name.contains("Idx")
                && name != "outIdx";
            // Temp buffers: tempBuffer*, firstEMA, secondEMA, fastEMABuffer, etc.
            // Exclude: tempInteger, tempReal (scalars)
            let is_buffer = name.starts_with("tempBuffer")
                || name.starts_with("firstEMA")
                || name.starts_with("secondEMA")
                || name.starts_with("thirdEMA")
                || name.starts_with("fastEMA")
                || name.starts_with("fastMA")
                || name.starts_with("slowEMA")
                || name.starts_with("slowMA")
                || name.starts_with("tempRSI");
            is_input || is_output || is_buffer
        }
        _ => false,
    }
}

/// Check if any argument in a cross-indicator call references a function input
/// parameter (inReal, inHigh, inClose, etc.). Input params are float* in single-
/// precision context, while intermediate buffers (tempBuffer, firstEMA, etc.) are
/// always double*. This determines whether to use TA_S_ or TA_ in SP variants.
fn args_have_input_param(args: &[Expr]) -> bool {
    args.iter().any(|arg| match arg {
        Expr::Var(name) => {
            // Input parameters follow TA-Lib naming: in + uppercase letter
            // e.g., inReal, inHigh, inLow, inClose, inVolume, inOpenInterest, inReal0
            is_input_param_name(name)
        }
        _ => false,
    })
}

/// A candle helper call as its `TA_CANDLE*_OF` macro, which reads the setting
/// from the locals the body unpacks once; `None` when the arguments do not match.
fn try_render_candle_macro(
    fname: &str,
    args: &[Expr],
    ctx: &CRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> Option<String> {
    match fname {
        "ta_candlerange" if args.len() == 5 => {
            // ta_candlerange(SET_rangeType, inOpen[idx], inHigh[idx], inLow[idx], inClose[idx])
            if !is_range_type_operand(&args[0]) {
                return None;
            }
            let idx = extract_array_index(&args[4])?;
            let r = |e: &Expr| render_expr(e, ctx, registry, helpers);
            Some(format!("TA_CANDLERANGE_OF({},{})", r(&args[0]), r(&idx)))
        }
        "ta_candleaverage" if args.len() == 8 => {
            // ta_candleaverage(SET_rangeType, SET_avgPeriod, SET_factor, sum,
            //                  inOpen[idx], inHigh[idx], inLow[idx], inClose[idx])
            if !is_range_type_operand(&args[0]) {
                return None;
            }
            let idx = extract_array_index(&args[7])?;
            let r = |e: &Expr| render_expr(e, ctx, registry, helpers);
            let settings = args[..4].iter().map(r).collect::<Vec<_>>().join(",");
            Some(format!("TA_CANDLEAVERAGE_OF({settings},{})", r(&idx)))
        }
        _ => None,
    }
}

/// Render candle range/average helper calls in stream-transition context:
/// scalar OHLC args (bar values or ring reads) map onto the
/// TA_STREAM_CANDLERANGE / TA_STREAM_CANDLEAVERAGE macros of ta_utility.h.
fn try_render_stream_candle_macro(
    fname: &str,
    args: &[Expr],
    ctx: &CRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> Option<String> {
    match fname {
        "ta_candlerange" if args.len() == 5 => {
            // ta_candlerange(SET_rangeType, o, h, l, c)
            let setting = extract_candle_setting_name(&args[0])?;
            let ohlc: Vec<String> = args[1..5]
                .iter()
                .map(|a| render_expr(a, ctx, registry, helpers))
                .collect();
            Some(format!("TA_STREAM_CANDLERANGE({setting},{})", ohlc.join(",")))
        }
        "ta_candleaverage" if args.len() == 8 => {
            // ta_candleaverage(SET_rangeType, SET_avgPeriod, SET_factor, sum, o, h, l, c)
            let setting = extract_candle_setting_name(&args[0])?;
            let sum_str = render_expr(&args[3], ctx, registry, helpers);
            let ohlc: Vec<String> = args[4..8]
                .iter()
                .map(|a| render_expr(a, ctx, registry, helpers))
                .collect();
            Some(format!(
                "TA_STREAM_CANDLEAVERAGE({setting},{sum_str},{})",
                ohlc.join(",")
            ))
        }
        _ => None,
    }
}

/// A setting's range-type local, or a range type a copy folded in.
fn is_range_type_operand(expr: &Expr) -> bool {
    extract_candle_setting_name(expr).is_some()
        || matches!(expr, Expr::Var(n) if super::range_type_copy::RangeType::from_c_name(n).is_some())
}

/// Extract the candle setting name from a `_rangeType` variable reference.
/// `Expr::Var("ShadowVeryShort_rangeType")` → `Some("ShadowVeryShort")`
fn extract_candle_setting_name(expr: &Expr) -> Option<String> {
    if let Expr::Var(name) = expr {
        name.strip_suffix("_rangeType").map(String::from)
    } else {
        None
    }
}

/// Extract the index expression from an array access node.
/// `Expr::ArrayAccess("inClose", idx_expr)` → `Some(idx_expr)`
fn extract_array_index(expr: &Expr) -> Option<Expr> {
    if let Expr::ArrayAccess(_, idx) = expr {
        Some(*idx.clone())
    } else {
        None
    }
}

/// A rendered operand as a 0/1 term of a bitwise `&` / `|` or a sum.
fn c_bit(a: &Expr, r: &str) -> String {
    if super::eager_select::is_boolean(a) { format!("({r})") } else { format!("(({r}) != 0)") }
}

/// Render a `FuncCall` expression to C code.
#[allow(clippy::too_many_lines)]
fn render_func_call(
    fname: &str,
    args: &[Expr],
    ctx: &CRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    if let Some(comment) = super::eager_select::note_of(fname) {
        let [operand] = args else { panic!("a note holds one operand") };
        return super::eager_select::noted(&render_expr(operand, ctx, registry, helpers), comment);
    }
    match fname {
        super::eager_select::EAGER_AND | super::eager_select::EAGER_OR => {
            let op = if fname == super::eager_select::EAGER_AND { " & " } else { " | " };
            let atoms: Vec<String> = args
                .iter()
                .map(|a| {
                    let r = render_expr(a, ctx, registry, helpers);
                    match a {
                        a if matches!(super::eager_select::peel(a).0, Expr::FuncCall(n, _) if n == super::eager_select::EAGER_AND || n == super::eager_select::EAGER_OR) => r,
                        a => c_bit(a, &r),
                    }
                })
                .collect();
            return format!("({})", super::eager_select::join(&atoms, op));
        }
        super::eager_select::SELECT | super::eager_select::GUARD => {
            let [c, t, e] = args else { panic!("{fname} takes a condition and two values") };
            let r = |x: &Expr| render_expr(x, ctx, registry, helpers);
            let cond = format!("(({})", r(c));
            let pick = super::eager_select::glue(&cond, " ? ", &format!("({})", r(t)));
            return super::eager_select::glue(&pick, " : ", &format!("({}))", r(e)));
        }
        super::eager_select::SELECT_INT => {
            use super::eager_select::{glue, is_select, noted, peel};
            let [cond, yes, no] = args else { panic!("{fname} takes a condition and two values") };
            let render = |x: &Expr| render_expr(x, ctx, registry, helpers);
            let flat = |x: &Expr| {
                let mut nested = false;
                crate::streaming::walk_expr(x, &mut |sub| nested |= matches!(sub, Expr::FuncCall(name, _) if is_select(name)));
                !nested
            };
            // The arm kept whole is the one written twice, so a nested tree
            // never is: its text would double at each level.
            let bit = c_bit(cond, &render(cond));
            let (keep, other, mask) = if flat(no) {
                (no, yes, format!("-(int){bit}"))
            } else if flat(yes) {
                (yes, no, format!("((int){bit} - 1)"))
            } else {
                let pick = glue(&format!("(({})", render(cond)), " ? ", &format!("({})", render(yes)));
                return glue(&pick, " : ", &format!("({}))", render(no)));
            };
            let (bare, notes) = peel(keep);
            if matches!(bare, Expr::IntLiteral(0)) {
                let picked = glue(&format!("(({})", render(other)), " & ", &format!("{mask})"));
                return notes.into_iter().rev().fold(picked, |text, note| noted(&text, note));
            }
            let first = glue(&format!("(({})", render(keep)), " ^ ", &format!("((({})", render(other)));
            let diff = glue(&first, " ^ ", &format!("({}))", render(bare)));
            return glue(&diff, " & ", &format!("{mask}))"));
        }
        super::eager_select::EAGER_ALL => {
            let terms: Vec<String> = args.iter().map(|a| c_bit(a, &render_expr(a, ctx, registry, helpers))).collect();
            return format!("(({}) == {})", super::eager_select::join(&terms, " + "), args.len());
        }
        _ => {}
    }
    // C candle macros: emit preprocessor macro calls instead of expanded code.
    // This enables compiler loop-unswitching, matching the reference library.
    // Stream transitions have scalar bars (no input arrays), so they use the
    // scalar TA_STREAM_CANDLE* mirrors instead — and must NOT hit the batch
    // matcher, whose array-access pattern would false-match ring reads.
    if ctx.stream_scalar_candles {
        if let Some(macro_call) = try_render_stream_candle_macro(fname, args, ctx, registry, helpers) {
            return macro_call;
        }
    } else if let Some(macro_call) = try_render_candle_macro(fname, args, ctx, registry, helpers) {
        return macro_call;
    }

    // A candle's colour picks open or close by a near coin flip: the macros
    // keep it maxsd/minsd, where the inlined `?:` can compile to a branch.
    match (fname, args) {
        ("ta_uppershadow", [h, c, o]) => {
            let r = |e: &Expr| render_expr(e, ctx, registry, helpers);
            return format!("({} - TA_COLOR_MAX({}, {}))", r(h), r(c), r(o));
        }
        ("ta_lowershadow", [l, c, o]) => {
            let r = |e: &Expr| render_expr(e, ctx, registry, helpers);
            return format!("(TA_COLOR_MIN({}, {}) - {})", r(c), r(o), r(l));
        }
        _ => {}
    }

    // Check if this is a call to a helper function that can be inlined
    if let Some(helper) = helpers.get(fname) {
        if let Some(inlined_expr) = try_inline_expr(helper, args) {
            let s = render_expr(&inlined_expr, ctx, registry, helpers);
            // The caller splices this in where a call result (atomic) is
            // expected, so a non-atomic inlined body (binary op / ternary) must
            // be parenthesized to keep the surrounding grouping intact.
            return wrap_inlined(s, &inlined_expr);
        }
        // Multi-statement helpers are hoisted earlier by hoist_block_helpers.
    }

    if let Some(b) = SpecialBuiltin::from_name(fname) {
        match b {
            SpecialBuiltin::Unlikely => {
                let [c] = args else { panic!("UNLIKELY takes one condition") };
                format!("TA_UNLIKELY({})", render_expr(c, ctx, registry, helpers))
            }
            SpecialBuiltin::EmaVariation => "TA_GLOBALS_EMA_VARIATION".to_string(),
            SpecialBuiltin::UnstablePeriod | SpecialBuiltin::UnstableAuto => {
                // UNSTABLE_PERIOD(FUNC_UNST_ATR, count) -> strip FUNC_UNST_ prefix first
                if let Some(Expr::Var(func_name)) = args.first() {
                    let base = func_name
                        .strip_prefix("FUNC_UNST_")
                        .unwrap_or(func_name);
                    let upper = base.to_uppercase();
                    let pascal = pascal_word(base);
                    if let Some(counts) = super::builtins::unstable_level_counts(args) {
                        let counts: Vec<String> =
                            counts.iter().map(|c| render_expr(c, ctx, registry, helpers)).collect();
                        let macro_name = if matches!(b, SpecialBuiltin::UnstableAuto) {
                            "TA_GLOBALS_UNSTABLE_AUTO"
                        } else {
                            "TA_GLOBALS_UNSTABLE"
                        };
                        return format!("{macro_name}(TA_FUNC_UNST_{upper},{pascal},{})", counts.join(","));
                    }
                }
                panic!("an unstable-period read takes an id and a count")
            }
            pred @ (SpecialBuiltin::IsZero
                   | SpecialBuiltin::IsZeroScaled
                   | SpecialBuiltin::IsZeroOrNeg
                   | SpecialBuiltin::IsFinite) => {
                // The near-zero trio and IS_FINITE -> their ta_utility.h macro form.
                // c_predicate_expr is the single source of that form (also used by
                // the eval_predicate server handler), so the cross-language test
                // exercises exactly what the indicators emit.
                let rendered: Vec<String> = args
                    .iter()
                    .map(|a| render_expr(a, ctx, registry, helpers))
                    .collect();
                c_predicate_expr(pred, &rendered)
            }
            SpecialBuiltin::ArrayCopy => {
                // ARRAY_COPY(dst, dstOff, src, srcOff, count)
                if args.len() == 5 {
                    let rendered: Vec<String> = args
                        .iter()
                        .map(|a| render_expr(a, ctx, registry, helpers))
                        .collect();
                    let macro_name = if ctx.single_precision {
                        "ARRAY_MEMMOVEMIX"
                    } else {
                        "ARRAY_MEMMOVE"
                    };
                    return format!(
                        "{}({},{},{},{},{})",
                        macro_name, rendered[0], rendered[1], rendered[2], rendered[3], rendered[4]
                    );
                }
                "/* ARRAY_COPY: bad args */".to_string()
            }
            SpecialBuiltin::SignBit => panic!("SIGN_BIT: only Go renders it"),
            SpecialBuiltin::PerToK => {
                // PER_TO_K(period) -> (2.0 / ((double)(period) + 1.0))
                if let Some(arg) = args.first() {
                    let x = render_expr(arg, ctx, registry, helpers);
                    return format!("(2.0 / ((double)({x}) + 1.0))");
                }
                "0.0".to_string()
            }
        }
    } else if let Some(mf) = MathFn::from_name(fname) {
        // Plain C math functions — remap names where needed, then emit as C function calls.
        // fabs/ABS → fabs (from <math.h>). max/min emit the branch macros from
        // ta_utility.h (`#define min(a,b) (((a)<(b))?(a):(b))`), NOT the C99
        // fmin/fmax: the macros match the pre-cutover reference bit-for-bit, lower
        // to a branchless min/max the compiler can vectorize, and keep integer args
        // in integer arithmetic. fmin/fmax carry IEEE-754 NaN/signed-zero semantics
        // that block that lowering (and forced int→double round-trips). See #102.
        let c_name = match mf {
            MathFn::Max => "max",
            MathFn::Min => "min",
            MathFn::Abs => "fabs",
            other => other.canonical(),
        };
        let rendered: Vec<String> = args
            .iter()
            .map(|a| render_expr(a, ctx, registry, helpers))
            .collect();
        format!("{}({})", c_name, rendered.join(","))
    } else if StdlibFn::from_name(fname).is_some() {
        // C stdlib functions — pass through as-is without TA_ prefix
        let rendered: Vec<String> = args
            .iter()
            .map(|a| render_expr(a, ctx, registry, helpers))
            .collect();
        format!("{}({})", fname, rendered.join(","))
    } else {
        // Try cross-call resolution through the registry
        let resolved = registry.resolve_call(fname, Lang::C);
        let rendered: Vec<String> = args
            .iter()
            .map(|a| render_expr(a, ctx, registry, helpers))
            .collect();
        if resolved != fname {
            // Registry resolved it (e.g. sma_lookback -> TA_SMA_Lookback, sma -> TA_SMA)
            // For single-precision variants, use TA_S_ ONLY when passing user input
            // arrays (float* in SP context). Intermediate buffers are always double*,
            // so calls with those must use the double-precision TA_ variant.
            // Matches the reference code's FUNCTION_CALL vs FUNCTION_CALL_DOUBLE distinction.
            let use_sp = ctx.single_precision
                && resolved.starts_with("TA_")
                && !resolved.starts_with("TA_S_")
                && !resolved.contains("_Lookback")
                && args_have_input_param(args);
            let final_name = if use_sp {
                format!("TA_S_{}", &resolved[3..])
            } else {
                resolved
            };
            format!("{}({})", final_name, rendered.join(","))
        } else if fname.ends_with("_Lookback") {
            // Legacy: RSI_Lookback(args...) -> TA_RSI_Lookback(args...)
            format!("TA_{}({})", fname, rendered.join(","))
        } else {
            // General TA function call: SMA(...) -> TA_SMA(...) or TA_S_SMA(...) for single precision
            // Same rule: only use TA_S_ when passing user input arrays.
            let use_sp = ctx.single_precision && args_have_input_param(args);
            let prefix = if use_sp { "TA_S_" } else { "TA_" };
            format!("{}{}({})", prefix, fname, rendered.join(","))
        }
    }
}

/// Render a complex lookback body (`LookbackExpr::Code`) into C code.
fn render_lookback_code(
    stmts: &[Statement],
    validation: &str,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let mut out = String::new();
    let inline_counter = Cell::new(0);
    // Lookback bodies are pure integer index arithmetic (the first-valid-output
    // count) — no float multiply-add, so fusion never applies here.
    let ctx = &CRenderCtx { single_precision: false, inline_counter: &inline_counter, stream_scalar_candles: false, fma: None, reload: &[], looped: false };

    // Declare local variables (deduplicated)
    let mut declared_vars: Vec<String> = Vec::new();
    for stmt in stmts {
        emit_c_var_decls(stmt, &mut out, &mut declared_vars);
    }

    // Emit candle settings unpacking for lookback body. It declares locals
    // with initializers, so it must stay in the declaration block (C89
    // ordering); it reads only TA_Globals, never an optional param, so
    // running it before the validation is safe.
    let candle_used = detect_candle_settings(stmts);
    if !candle_used.is_empty() {
        out.push_str(&emit_c_unpacking(&candle_used, 3));
    }

    // Param validation comes after all declarations (C89 ordering) and
    // before any statement that could read an un-defaulted parameter.
    out.push_str(validation);

    // Emit VarDecl initializations (including those inside Block multi-var declarations)
    for stmt in stmts {
        let var_decls: Vec<&Statement> = match stmt {
            Statement::VarDecl { .. } => vec![stmt],
            Statement::Block { body } => body.iter().collect(),
            _ => vec![],
        };
        for s in var_decls {
            if let Statement::VarDecl {
                name,
                init: Some(init),
                ..
            } = s
            {
                out.push_str(&format!(
                    "   {} = {};\n",
                    name,
                    render_expr(init, ctx, registry, helpers)
                ));
            }
        }
    }

    // Render non-VarDecl statements (skip Blocks that only contain VarDecls)
    for stmt in stmts {
        if matches!(stmt, Statement::VarDecl { .. }) {
            continue;
        }
        if let Statement::Block { body } = stmt {
            if body.iter().all(|s| matches!(s, Statement::VarDecl { .. })) {
                continue;
            }
        }
        out.push_str(&render_stmt(
            stmt, 3, ctx, enums, registry, helpers,
        ));
    }

    drop_unread_candle_decls(&mut out);

    out
}

/// Collect variable names whose first VarDecl occurrence has an initializer.
/// These are eligible for hoisted initialization. Names that first appear without init
/// are NOT included (their init comes from a later duplicate and should be emitted inline).
fn collect_first_seen_var_names(stmts: &[Statement], first_seen: &mut Vec<String>) {
    let mut all_seen: Vec<String> = Vec::new();
    for stmt in stmts {
        match stmt {
            Statement::VarDecl { name, init, .. } => {
                if !all_seen.contains(name) {
                    all_seen.push(name.clone());
                    if init.is_some() {
                        first_seen.push(name.clone());
                    }
                }
            }
            Statement::Block { body } => {
                for s in body {
                    if let Statement::VarDecl { name, init, .. } = s {
                        if !all_seen.contains(name) {
                            all_seen.push(name.clone());
                            if init.is_some() {
                                first_seen.push(name.clone());
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

/// Recursively emit C variable declarations from a statement, deduplicating by name.
/// Walks into `Block` statements to handle multi-var declarations like `int i, j, k;`.
fn emit_c_var_decls(stmt: &Statement, out: &mut String, declared: &mut Vec<String>) {
    match stmt {
        Statement::VarDecl { var_type, name, .. } => {
            if declared.contains(name) {
                return;
            }
            declared.push(name.clone());
            let decl = c_decl(var_type, name);
            out.push_str(&format!("   {decl};\n"));
        }
        Statement::Block { body } => {
            for s in body {
                emit_c_var_decls(s, out, declared);
            }
        }
        // A CIRCBUF declares, hoisted to the function top: per field-split storage a
        // static stack buffer `<elem> local_<storage>[N]` and a pointer `<elem> *<storage>`,
        // plus the shared `int <id>_Idx` and `int maxIdx_<id>`. (matches ta_memory.h #else)
        Statement::CircBuf(CircBuf::Prolog {
            id,
            layout,
            static_size,
        }) => {
            for (storage, t) in circbuf_fields(id, layout) {
                let local = format!("local_{storage}");
                if !declared.contains(&local) {
                    declared.push(local.clone());
                    let arr_t = if matches!(t, VarType::Integer) {
                        VarType::IntArray(static_size.to_string())
                    } else {
                        VarType::RealArray(static_size.to_string())
                    };
                    out.push_str(&format!("   {};\n", c_decl(&arr_t, &local)));
                }
                if !declared.contains(&storage) {
                    declared.push(storage.clone());
                    let ptr_t = if matches!(t, VarType::Integer) {
                        VarType::IntPointer
                    } else {
                        VarType::RealPointer
                    };
                    // Point at the stack buffer from the outset so `!= &local_x[0]`
                    // is a valid question before CIRCBUF_INIT runs: a sibling's
                    // allocation failure frees the buffers taken so far, and it
                    // must read a defined pointer for the ones that never
                    // allocated (or never initialized at all).
                    out.push_str(&format!("   {} = &{local}[0];\n", c_decl(&ptr_t, &storage)));
                }
            }
            // Omitted entirely when nothing reads the cursor — see
            // `circbuf_index_is_used`. CIRCBUF_INIT skips the matching
            // assignments, so the pair is absent rather than write-only.
            if !circbuf_index_unused(id) {
                let idx = format!("{id}_Idx");
                if !declared.contains(&idx) {
                    declared.push(idx.clone());
                    out.push_str(&format!("   int {idx};\n"));
                }
                let maxidx = format!("maxIdx_{id}");
                if !declared.contains(&maxidx) {
                    declared.push(maxidx.clone());
                    out.push_str(&format!("   int {maxidx};\n"));
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ir;
    use crate::parser;
    use std::path::Path;

    /// Helper to load a FuncDef from the ta_codegen/input directory.
    fn load_func(name: &str) -> (FuncDef, HashMap<String, EnumDef>) {
        load_func_from(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input"), name)
    }

    /// Load a synthetic gate fixture from `input_synth/` — the definitions that
    /// carry generator constructs no shipped indicator uses (see
    /// `input_synth/README.md`). `enums.yaml` still comes from the real input
    /// tree; the fixtures share it.
    fn load_synth_func(name: &str) -> (FuncDef, HashMap<String, EnumDef>) {
        load_func_from(&Path::new(env!("CARGO_MANIFEST_DIR")).join("input_synth"), name)
    }

    fn load_func_from(base: &Path, name: &str) -> (FuncDef, HashMap<String, EnumDef>) {
        let dir = base.join(name);
        let yaml_path = dir.join(format!("{name}.yaml"));
        let c_path = dir.join(format!("{name}.c"));

        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input");

        let enums_path = base.join("enums.yaml");
        let enums = if enums_path.exists() {
            parser::enums::load_enums(&enums_path)
        } else {
            HashMap::new()
        };

        let mut func_def = parser::yaml::parse_yaml(&yaml_path);
        let parsed = parser::c_source::parse_c_source(&c_path);
        // Full wiring, not just body+lookback: `has_explicit_private`, the private
        // body and its extra params are source-derived, and a YAML-only def makes
        // an explicit-private function (EMA) render as if it had none.
        parser::c_source::wire_parsed_source(&mut func_def, &parsed);
        func_def.lookback = Some(ir::LookbackExpr::Code(parsed.lookback_body));

        (func_def, enums)
    }

    fn make_registry() -> Registry {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input");
        Registry::from_dir(&base)
    }

    /// The kernel `vmath_map` answers for the one `for` statement in `loop_src`.
    fn vmath_kernel_of(loop_src: &str) -> Option<&'static str> {
        let src = format!(
            "int x_lookback(void)\n{{\n   return 0;\n}}\n\n\
             TA_RetCode x(int startIdx, int endIdx,\n   const double inReal[],\n   \
             int *outBegIdx, int *outNBElement,\n   double outReal[])\n{{\n   \
             int outIdx;\n   int i;\n\n   {loop_src}\n\n   \
             *outNBElement = outIdx;\n   *outBegIdx    = startIdx;\n\n   return TA_SUCCESS;\n}}\n"
        );
        let parsed = parser::c_source::parse_c_source_str(&src);
        let body = &parsed.functions.iter().find(|f| f.name == "x").expect("function x").body;
        let Some(Statement::ForC { init, condition, update, body }) =
            body.iter().find(|s| matches!(s, Statement::ForC { .. }))
        else {
            panic!("no C-style for loop parsed from:\n{loop_src}");
        };
        vmath_map(init, condition, update, body).map(|m| m.kernel)
    }

    #[test]
    fn vmath_map_takes_the_one_loop_shape_and_no_near_miss() {
        const HEAD: &str = "for( i=startIdx, outIdx=0; i <= endIdx; i++, outIdx++ )";
        let with_body = |b: &str| format!("{HEAD}\n   {{\n      {b}\n   }}");
        let with_head = |h: &str| format!("{h}\n   {{\n      outReal[outIdx] = sin(inReal[i]);\n   }}");

        assert_eq!(vmath_kernel_of(&with_head(HEAD)), Some("sin"));
        assert_eq!(vmath_kernel_of(&with_body("outReal[outIdx] = log(inReal[i]);")), Some("log"));
        // `TA_S_` renders the body without its comments, and the three renderings
        // of one loop must classify alike.
        assert_eq!(
            vmath_kernel_of(&with_body("/* per element */\n      outReal[outIdx] = sin(inReal[i]);")),
            Some("sin")
        );

        for (what, near_miss) in [
            ("a step of 2", with_head("for( i=startIdx, outIdx=0; i <= endIdx; i += 2, outIdx++ )")),
            ("`<` for `<=`", with_head("for( i=startIdx, outIdx=0; i < endIdx; i++, outIdx++ )")),
            (
                "two statements in the body",
                with_body("outReal[outIdx] = sin(inReal[i]);\n      outReal[outIdx] = cos(inReal[i]);"),
            ),
            ("a compound assignment", with_body("outReal[outIdx] += sin(inReal[i]);")),
            ("a call that has no kernel", with_body("outReal[outIdx] = sqrt(inReal[i]);")),
            ("the out slot indexed by the in cursor", with_body("outReal[i] = sin(inReal[i]);")),
            ("the in slot indexed by the out cursor", with_body("outReal[outIdx] = sin(inReal[outIdx]);")),
        ] {
            assert_eq!(vmath_kernel_of(&near_miss), None, "{what} was taken as a TA_VMATH_MAP loop");
        }
    }

    #[test]
    fn test_c_generates_all_variants() {
        let (func, enums) = load_func("sma");
        let registry = make_registry();
        let output = generate(&func, &enums, &registry, &HelperRegistry::empty());

        assert!(output.contains("TA_SMA_Lookback"), "Missing lookback");
        assert!(output.contains("TA_SMA("), "Missing guarded function");
        assert!(output.contains("TA_S_SMA("), "Missing single-precision");
        // TA_INT_* macros are no longer generated
        assert!(!output.contains("TA_INT_SMA"), "Should not have TA_INT_ alias");
        // SMA has no explicit _private, so `TA_<N>` and `TA_S_<N>` are the whole
        // surface.
        assert!(
            !output.contains("_Unguarded"),
            "no unguarded variant may be emitted"
        );
    }

    #[test]
    fn test_c_private_omits_range_checks() {
        // Exactly one tier validates: the guarded entry point, not `_Private`.
        // No shipped indicator declares an explicit _private, so the construct
        // is held by the SYNTH4 gate fixture (input_synth/README.md), which also
        // carries it end-to-end through every backend in scripts/synth_gate.py.
        let (func, enums) = load_synth_func("synth4");
        let registry = make_registry();
        let output = generate(&func, &enums, &registry, &HelperRegistry::empty());

        // `_Private` is emitted BEFORE the guarded body (the guarded one calls
        // it), so the private section runs from its definition to the guarded one.
        let private_start = output
            .find("static TA_RetCode TA_SYNTH4_Private(")
            .expect("Missing private function");
        let guarded_start = output
            .find("TA_LIB_API TA_RetCode TA_SYNTH4(")
            .expect("Missing guarded function");
        assert!(private_start < guarded_start, "_Private must precede its caller");

        let private_section = &output[private_start..guarded_start];
        let guarded_body = &output[guarded_start..];

        // Guarded function should have range checks
        assert!(
            guarded_body.contains("TA_OUT_OF_RANGE_START_INDEX"),
            "Guarded should have start index check"
        );
        assert!(
            guarded_body.contains("TA_OUT_OF_RANGE_END_INDEX"),
            "Guarded should have end index check"
        );

        // The private body carries the algorithm and no prologue: its callers
        // have already validated.
        assert!(
            !private_section.contains("TA_OUT_OF_RANGE_START_INDEX"),
            "_Private should not have start index check"
        );
        assert!(
            !private_section.contains("TA_OUT_OF_RANGE_END_INDEX"),
            "_Private should not have end index check"
        );
        // ...and it is file-local, which is what un-exports it.
        assert!(
            !private_section.contains("TA_LIB_API"),
            "_Private must be static, not exported"
        );
    }

    #[test]
    fn test_c_no_int_alias() {
        // Verify TA_INT_* macros are no longer generated
        let (func, enums) = load_func("sma");
        let registry = make_registry();
        let output = generate(&func, &enums, &registry, &HelperRegistry::empty());

        assert!(
            !output.contains("#define TA_INT_"),
            "Should not generate TA_INT_ macros"
        );
        assert!(
            !output.contains("#define TA_S_INT_"),
            "Should not generate TA_S_INT_ macros"
        );
    }

    #[test]
    fn test_c_resolves_cross_calls() {
        let (func, enums) = load_func("ma");
        let registry = make_registry();
        let output = generate(&func, &enums, &registry, &HelperRegistry::empty());

        // The MA body has calls like sma_lookback() and ema_lookback()
        // In generated C, these should become TA_SMA_Lookback() and TA_EMA_Lookback()
        assert!(
            output.contains("TA_SMA_Lookback("),
            "sma_lookback should resolve to TA_SMA_Lookback"
        );
        assert!(
            output.contains("TA_EMA_Lookback("),
            "ema_lookback should resolve to TA_EMA_Lookback"
        );

        // Bare sma/ema calls resolve to the guarded entry point. Anchored on the
        // first argument so the assertion cannot be satisfied by a declaration or
        // by the `TA_S_` single-precision sibling, and paired with the negative so
        // it stays non-vacuous.
        assert!(
            output.contains("TA_SMA(startIdx"),
            "sma should resolve to a guarded TA_SMA call"
        );
        assert!(
            output.contains("TA_EMA(startIdx"),
            "ema should resolve to a guarded TA_EMA call"
        );
        assert!(
            !output.contains("_Unguarded("),
            "no unguarded variant may be emitted or called"
        );
    }
}
