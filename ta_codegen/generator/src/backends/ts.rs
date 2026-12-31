//! Generates the TypeScript indicator modules: one ES module per indicator under
//! `ta_codegen/output/ts/library/src/func/`, exporting free functions.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fmt::Write as _;
use std::path::Path;

use crate::candle_settings::detect_candle_settings;
use crate::helper_registry::{hoist_block_helpers, try_inline_expr, HelperRegistry};
use crate::ir::{
    BinOp, CircBuf, EnumDef, Expr, FuncDef, Lang, LookbackExpr, OptInput, Output, ParamType, Statement, Tier,
    VarType,
};
use crate::parser::enums::lookup_variant;
use crate::registry::Registry;

use super::builtins::{MathFn, SpecialBuiltin, StdlibFn};
use super::common::{
    camel_words, contains_alloc_err_return, expr_directly_contains_candle_call, find_sizeof_type, pascal_words,
};
use super::ctype::{CType, IntFix, TypeEnv};
use super::expr_walk::{binop_prec, expr_prec, wrap_child, wrap_inlined, ExprEmitter, ATOMIC_PREC};
use super::fma::{self, FmaVarSets};
use super::java::{
    bool_ternary_collapse, build_matype_map, circbuf_arrays, collect_address_of_vars,
    collect_double_address_of_vars, cross_call_split, unst_variant_name, BoolTernaryCollapse, JAVA_CANDLE_FNS,
};
use super::stmt_walk::StatementEmitter;

/// Words this backend cannot render as an identifier (see [`crate::naming`]):
/// the ECMAScript reserved words, the strict-mode future reserved words (every
/// module is strict), the binding names strict mode forbids (`arguments`,
/// `eval`), and the global value names a local could shadow without an error.
pub(crate) const RESERVED_WORDS: &[&str] = &[
    "arguments", "await", "break", "case", "catch", "class", "const", "continue",
    "debugger", "default", "delete", "do", "else", "enum", "eval", "export",
    "extends", "false", "finally", "for", "function", "if", "implements",
    "import", "in", "Infinity", "instanceof", "interface", "let", "NaN", "new",
    "null", "package", "private", "protected", "public", "return", "static",
    "super", "switch", "this", "throw", "true", "try", "typeof", "undefined",
    "var", "void", "while", "with", "yield",
];

/// `name` as a TS binding: a reserved word gains a trailing `_`. Function names
/// are the case that needs it: `VAR` is a C API name that cannot change, and its
/// lowerCamel `var` is a hard keyword in JS where Java and C# treat it as
/// contextual.
#[must_use]
pub fn ts_ident(name: &str) -> String {
    if RESERVED_WORDS.contains(&name) {
        format!("{name}_")
    } else {
        name.to_string()
    }
}

/// The public batch function's binding name.
#[must_use]
pub fn func_ident(func_name: &str) -> String {
    ts_ident(&camel_words(func_name))
}

/// Every symbol a function module exports, in one place: the emitter, the
/// barrel, the server and the abstract registry all spell them from here.
pub struct TsNames {
    /// File stem under `src/func/` (`var`).
    pub module: String,
    /// Public batch function (`var_`): `(inputs.., options?) => <N>Result`.
    pub public: String,
    /// `@internal` C-shaped batch tier (`varPositional`): validates, copies
    /// non-`Float64Array` input, throws `TALibError`, returns `OutRange`.
    pub positional: String,
    /// `@internal` body (`varImpl`): `(core, startIdx, endIdx, ins.., opts..,
    /// outBegIdx, outNBElement, outs..) => RetCode`.
    pub body: String,
    /// `(options?) => number`.
    pub lookback: String,
    /// `@internal` `(opts.., core = Core.DEFAULT) => number`.
    pub lookback_positional: String,
    /// `(outputIdx, options?) => number`.
    pub display_shift: String,
    /// `@internal` `(opts.., outputIndex, core = Core.DEFAULT) => number`.
    pub display_shift_positional: String,
    /// The batch call's options interface (`SmaOptions`).
    pub options_type: String,
    /// The batch call's result interface (`SmaResult`).
    pub result_type: String,
    /// Streaming handle class (`SmaStream`).
    pub stream_class: String,
    /// Sink a multi-output handle writes and returns (`MacdOut`).
    pub out_class: String,
    /// `(inputs.., options?) => <N>Stream`.
    pub open: String,
    /// `@internal` `(ins.., opts.., core = Core.DEFAULT) => <N>Stream`.
    pub open_positional: String,
    /// `(inputs.., options?) => <N>Result & { stream }`.
    pub open_and_fill: String,
    /// `@internal` `(ins.., opts.., outs.., core = Core.DEFAULT) => <N>Stream`.
    pub open_and_fill_positional: String,
    /// `@internal` `(core, ins.., startIdx, opts..) => <N>Stream`.
    pub open_internal: String,
    /// `@internal` `(core, ins.., startIdx, opts.., outBegIdx, outNBElement, outs..) => <N>Stream`.
    pub open_and_fill_internal: String,
    /// `@internal` `(funcName, options) => <N>Options`: the one options check
    /// of every call that takes the object, the routed front's included.
    pub options_of: String,
}

#[must_use]
pub fn ts_names(func_name: &str) -> TsNames {
    let base = camel_words(func_name);
    let pascal = pascal_words(func_name);
    TsNames {
        module: base.clone(),
        public: ts_ident(&base),
        positional: format!("{base}Positional"),
        body: format!("{base}Impl"),
        lookback: format!("{base}Lookback"),
        lookback_positional: format!("{base}LookbackPositional"),
        display_shift: format!("{base}DisplayShift"),
        display_shift_positional: format!("{base}DisplayShiftPositional"),
        options_type: format!("{pascal}Options"),
        result_type: format!("{pascal}Result"),
        stream_class: format!("{pascal}Stream"),
        out_class: format!("{pascal}Out"),
        open: format!("{base}Open"),
        open_positional: format!("{base}OpenPositional"),
        open_and_fill: format!("{base}OpenAndFill"),
        open_and_fill_positional: format!("{base}OpenAndFillPositional"),
        open_internal: format!("{base}OpenInternal"),
        open_and_fill_internal: format!("{base}OpenAndFillInternal"),
        options_of: format!("{base}OptionsOf"),
    }
}

/// The words of a C identifier: `_` separates, a capital starts a word unless
/// it continues an acronym, and digits stay with the word before them
/// (`optInSlowK_MAType` is `optIn Slow K MA Type`, `outWT1` is `out WT1`).
fn c_words(name: &str) -> Vec<String> {
    let chars: Vec<char> = name.chars().collect();
    let mut words: Vec<String> = Vec::new();
    let mut cur = String::new();
    for (i, &c) in chars.iter().enumerate() {
        if c == '_' {
            if !cur.is_empty() {
                words.push(std::mem::take(&mut cur));
            }
            continue;
        }
        if c.is_ascii_uppercase() && !cur.is_empty() {
            let prev = chars[i - 1];
            let next_lower = chars.get(i + 1).is_some_and(char::is_ascii_lowercase);
            if prev.is_ascii_lowercase() || prev.is_ascii_digit() || (prev.is_ascii_uppercase() && next_lower) {
                words.push(std::mem::take(&mut cur));
            }
        }
        cur.push(c);
    }
    if !cur.is_empty() {
        words.push(cur);
    }
    // `ROCMAType` names an MA type like `FastMAType`: case cannot split two
    // acronyms, so the `MA` before `Type` is split off by name.
    let mut k = 0;
    while k + 1 < words.len() {
        let w = &words[k];
        if words[k + 1] == "Type" && w.len() > 2 && w.ends_with("MA") && w.chars().all(|c| c.is_ascii_uppercase()) {
            let head = w[..w.len() - 2].to_string();
            words[k] = "MA".to_string();
            words.insert(k, head);
            k += 1;
        }
        k += 1;
    }
    words
}

fn camel_join(words: &[String]) -> String {
    let mut out = String::new();
    for (i, w) in words.iter().enumerate() {
        let lower = w.to_ascii_lowercase();
        if i == 0 {
            out.push_str(&lower);
        } else {
            let mut cs = lower.chars();
            if let Some(f) = cs.next() {
                out.push(f.to_ascii_uppercase());
                out.push_str(cs.as_str());
            }
        }
    }
    out
}

/// An optional parameter's options key: `optInFastMAType` is `fastMaType`.
#[must_use]
pub fn param_key(opt_name: &str) -> String {
    let rest = opt_name.strip_prefix("optIn").unwrap_or(opt_name);
    camel_join(&c_words(rest))
}

/// An output's name in a multi-output result, a buffer key and a sink field:
/// `out` kept, the type word dropped when other words follow
/// (`outRealUpperBand` is `outUpperBand`, `outMACDSignal` is `outMacdSignal`).
#[must_use]
pub fn output_key(out_name: &str) -> String {
    let mut words = c_words(out_name);
    if words.len() > 2 && matches!(words[1].as_str(), "Real" | "Integer") {
        words.remove(1);
    }
    camel_join(&words)
}

/// The options key of an output buffer: a single output keeps its C name.
#[must_use]
pub fn buffer_key(func: &FuncDef, out: &Output) -> String {
    if func.outputs.len() == 1 {
        out.name.clone()
    } else {
        output_key(&out.name)
    }
}

/// An output's key in the batch result: `values` for a single output.
#[must_use]
pub fn result_key(func: &FuncDef, out: &Output) -> String {
    if func.outputs.len() == 1 {
        "values".to_string()
    } else {
        output_key(&out.name)
    }
}

/// A plain input's parameter name: `inReal0` is `real0`.
#[must_use]
pub fn input_param_name(input_name: &str) -> String {
    let rest = input_name.strip_prefix("in").unwrap_or(input_name);
    let mut cs = rest.chars();
    let name = cs.next().map_or_else(String::new, |f| f.to_ascii_lowercase().to_string() + cs.as_str());
    ts_ident(&name)
}

/// Each module's licence header: the copyright line and the SPDX identifier.
/// The package's `LICENSE` holds the text, and `enums.ts` the one notice the
/// shipped JavaScript keeps ([`ts_notice`]).
#[must_use]
pub(crate) fn ts_license() -> String {
    format!("// TA-LIB {}\n// SPDX-License-Identifier: BSD-3-Clause\n", copyright())
}

/// The licence notice a minifier keeps. It opens `enums.ts`, which every entry
/// loads: `tsc` keeps a `/*!` comment only at the top of a file, and Metro
/// drops one that sits on an `import`, so that module must import nothing.
#[must_use]
pub(crate) fn ts_notice() -> String {
    format!("/*! TA-Lib | {} | BSD-3-Clause | https://ta-lib.org */\n", copyright())
}

fn copyright() -> &'static str {
    let first = super::ta_abstract_c::LICENSE.lines().next().unwrap_or_default();
    first.trim_start_matches("/*").trim().trim_start_matches("TA-LIB").trim()
}

/// The name of the one object parameter a price group is passed as.
pub const PRICES_PARAM: &str = "prices";

/// The keys of a price object, in the order the Abstract API's `PriceInput` lists them.
const PRICE_COMPONENT_ORDER: [crate::ir::PriceComponent; 6] = [
    crate::ir::PriceComponent::Open,
    crate::ir::PriceComponent::High,
    crate::ir::PriceComponent::Low,
    crate::ir::PriceComponent::Close,
    crate::ir::PriceComponent::Volume,
    crate::ir::PriceComponent::OpenInterest,
];

/// One positional parameter of the idiomatic API: a plain input, or a price
/// group as one object.
pub struct ApiInput<'a> {
    pub name: String,
    /// The signature's type.
    pub ty: String,
    /// The expanded inputs it carries, each with the expression that reads it.
    pub legs: Vec<(&'a crate::ir::Input, String)>,
    pub is_price: bool,
}

/// `func`'s inputs as the idiomatic API takes them, in the Abstract API's
/// grouping.
///
/// # Panics
/// On two price groups, which would need two names.
#[must_use]
pub fn api_inputs(func: &FuncDef) -> Vec<ApiInput<'_>> {
    use super::price_bundle::{group, Grouped};
    let mut out = Vec::new();
    for g in group(&func.inputs) {
        match g {
            Grouped::Single(i) => {
                let name = input_param_name(&i.name);
                out.push(ApiInput { ty: "ArrayLike<number>".to_string(), legs: vec![(i, name.clone())], name, is_price: false });
            }
            Grouped::Price(comps) => {
                assert!(!out.iter().any(|a: &ApiInput| a.is_price), "{}: two price groups", func.name);
                let legs: Vec<(&crate::ir::Input, String)> = comps
                    .iter()
                    .map(|i| (*i, format!("{PRICES_PARAM}.{}", i.price.expect("a price component").component.token())))
                    .collect();
                // The components read are required; the others are optional and
                // ignored, so a whole bar object passes and a typo still fails.
                let read: Vec<&str> = comps.iter().map(|i| i.price.expect("a price component").component.token()).collect();
                let keys: Vec<String> = PRICE_COMPONENT_ORDER
                    .iter()
                    .map(|c| {
                        let key = c.token();
                        if read.contains(&key) {
                            format!("{key}: ArrayLike<number>")
                        } else {
                            format!("{key}?: ArrayLike<number> | undefined")
                        }
                    })
                    .collect();
                out.push(ApiInput { name: PRICES_PARAM.to_string(), ty: format!("{{ {} }}", keys.join("; ")), legs, is_price: true });
            }
        }
    }
    let names: Vec<&str> = out.iter().map(|a| a.name.as_str()).collect();
    assert!(
        names.iter().enumerate().all(|(k, n)| !names[..k].contains(n) && !matches!(*n, "options" | "o")),
        "{}: input parameter names collide: {names:?}",
        func.name
    );
    out
}

/// Every options key and every result key of `func` is distinct.
///
/// # Panics
/// When two collide: a parameter, a range key, `core` or a buffer key; or two
/// outputs, `begIdx` or `stream` in the result.
pub fn assert_unique_keys(func: &FuncDef) {
    let keys = options_keys(func);
    for (k, key) in keys.iter().enumerate() {
        assert!(!keys[..k].contains(key), "{}: options key `{key}` is not unique", func.name);
    }
    let mut results: Vec<String> = func.outputs.iter().map(|o| result_key(func, o)).collect();
    results.extend(["begIdx", "stream"].map(String::from));
    for (k, key) in results.iter().enumerate() {
        assert!(!results[..k].contains(key), "{}: result key `{key}` is not unique", func.name);
    }
}

/// The keys of `<N>Options`, in its declaration order.
#[must_use]
pub fn options_keys(func: &FuncDef) -> Vec<String> {
    let mut keys: Vec<String> = func.optional_inputs.iter().map(|o| param_key(&o.name)).collect();
    keys.extend(["startIdx", "endIdx", "core"].map(String::from));
    keys.extend(func.outputs.iter().map(|o| buffer_key(func, o)));
    keys
}

/// The module file stem of an indicator: its lowerCamel name.
#[must_use]
pub fn module_stem(func: &FuncDef) -> String {
    camel_words(&func.name)
}

type CallImports = RefCell<BTreeMap<String, BTreeSet<String>>>;

/// The modules one function's code is split into, under `src/func/<part>/`:
/// a bundler that keeps whole modules then loads only the half a caller
/// imports. A name is defined in the one part [`Part::of`] names, which is how
/// another module finds it without reading it.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub enum Part {
    /// Options, result, lookback and display shift: what both halves read.
    Shared,
    Batch,
    Stream,
}

impl Part {
    pub const ALL: [Self; 3] = [Self::Shared, Self::Batch, Self::Stream];

    #[must_use]
    pub const fn dir(self) -> &'static str {
        match self {
            Self::Shared => "shared",
            Self::Batch => "batch",
            Self::Stream => "stream",
        }
    }

    /// The part of `module`, a file stem under `src/func/`, that defines `sym`.
    #[must_use]
    pub fn of(module: &str, sym: &str) -> Self {
        if sym == PARAM_RANGES {
            return Self::Shared;
        }
        let mut cs = sym.chars();
        let lower = cs.next().map_or_else(String::new, |c| c.to_ascii_lowercase().to_string() + cs.as_str());
        match lower.strip_prefix(module).unwrap_or(&lower) {
            "Lookback" | "LookbackPositional" | "DisplayShift" | "DisplayShiftPositional" | "Options" | "OptionsOf" | "Result" => {
                Self::Shared
            }
            r if r == "Stream" || r == "Out" || r.starts_with("Open") || r.starts_with("Step") || r.starts_with("Peek") || r.contains("Tape") => {
                Self::Stream
            }
            _ => Self::Batch,
        }
    }
}

/// One function's code, as its three part modules.
pub struct TsModule {
    pub stem: String,
    pub shared: String,
    pub batch: String,
    /// `None` for a function without a streaming tier.
    pub stream: Option<String>,
}

impl TsModule {
    pub fn parts(&self) -> impl Iterator<Item = (Part, &str)> {
        [(Part::Shared, Some(&self.shared)), (Part::Batch, Some(&self.batch)), (Part::Stream, self.stream.as_ref())]
            .into_iter()
            .filter_map(|(p, t)| t.map(|t| (p, t.as_str())))
    }

    /// Every part, one after the other: the function's whole code, to read.
    #[must_use]
    pub fn text(&self) -> String {
        self.parts().map(|(_, t)| t).collect()
    }

    /// `src/func/<stem>.ts`: every part's names, for what reads a function whole.
    #[must_use]
    pub fn facade(&self) -> String {
        let mut s = ts_license();
        s.push_str("\n/* Generated by ta_codegen \u{2014} do not edit. */\n\n");
        for (part, _) in self.parts() {
            let _ = writeln!(s, "export * from './{}/{}.ts';", part.dir(), self.stem);
        }
        s
    }
}

/// One indicator's code as one text: [`generate_module`]'s parts, joined.
#[allow(clippy::implicit_hasher)]
#[must_use]
pub fn generate(
    func: &FuncDef,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    generate_module(func, enums, registry, helpers).text()
}

/// One indicator's modules: the `@internal` positional tiers and body, then
/// the public functions over them, split by [`Part`].
///
/// # Panics
/// When a part exports a name [`Part::of`] places in another part.
#[allow(clippy::implicit_hasher)]
#[must_use]
pub fn generate_module(
    func: &FuncDef,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> TsModule {
    super::ts_doc::seed_function_names(registry.names());
    let resolved = func.resolved_for(Lang::Ts);
    let func: &FuncDef = &resolved;
    let module = module_stem(func);
    let render = |part: Part| -> Option<(String, BTreeMap<String, BTreeSet<String>>)> {
        let calls: CallImports = RefCell::new(BTreeMap::new());
        let svc = Services { enums, registry, helpers, calls: &calls, module: &module };
        let mut body = String::new();
        match part {
            Part::Shared => {
                body.push_str(&gen_lookback(func, &svc));
                body.push_str(&gen_display_shift(func, &svc));
                body.push_str(&gen_param_ranges(func, enums));
                body.push_str(&gen_api_types(func, &svc));
                body.push_str(&gen_api_lookback(func));
                body.push_str(&gen_api_display_shift(func));
            }
            Part::Batch => {
                if func.has_explicit_private {
                    body.push_str(&gen_impl(func, true, &svc));
                }
                body.push_str(&gen_impl(func, false, &svc));
                body.push_str(&gen_public(func));
                body.push_str(&gen_api_batch(func, &svc));
            }
            Part::Stream => {
                if !super::ts_stream::emits_stream(func, registry) {
                    return None;
                }
                body.push_str(&super::ts_stream::generate(func, &svc));
            }
        }
        Some((super::ts_prune::prune(&body), calls.into_inner()))
    };
    let bodies: Vec<(Part, String, BTreeMap<String, BTreeSet<String>>)> =
        Part::ALL.into_iter().filter_map(|p| render(p).map(|(b, c)| (p, b, c))).collect();
    let exported: Vec<(Part, Exports)> = bodies.iter().map(|(p, b, _)| (*p, top_level_exports(b))).collect();
    for (part, names) in &exported {
        for name in names.values.iter().chain(&names.types) {
            let home = Part::of(&module, name);
            assert!(home == *part, "{}: {name} is defined in {}/, but Part::of places it in {}/", func.name, part.dir(), home.dir());
        }
    }

    let mut texts = BTreeMap::new();
    for (part, body, calls) in &bodies {
        let mut out = ts_license();
        out.push('\n');
        if *part == Part::Batch {
            for block in &func.header_comments {
                out.push_str(&super::stmt_walk::block_comment(block, 0));
                out.push('\n');
            }
        }
        let siblings: Vec<&(Part, Exports)> = exported.iter().filter(|(p, _)| p != part).collect();
        out.push_str(&render_imports(body, calls, &module, &siblings));
        if *part == Part::Batch {
            if let Some(m) = func.alt_marker(Tier::Batch, Lang::Ts) {
                let _ = write!(out, "\n/* {m} */\n");
            }
        }
        out.push_str(body);
        texts.insert(*part, out);
    }
    TsModule {
        stem: module,
        shared: texts.remove(&Part::Shared).unwrap_or_default(),
        batch: texts.remove(&Part::Batch).unwrap_or_default(),
        stream: texts.remove(&Part::Stream),
    }
}

/// Whether `module`'s `<n>Impl` reads its `core`, which the emitted text says
/// by naming the parameter `core` rather than `_core`.
///
/// # Panics
/// When the batch part declares `<n>Impl` with neither first parameter.
#[must_use]
pub fn impl_reads_core(func: &FuncDef, module: &TsModule) -> bool {
    let head = format!("export function {}(\n  ", ts_names(&func.name).body);
    let at = module.batch.find(&head).unwrap_or_else(|| panic!("{}: no `{head}` in its batch module", func.name)) + head.len();
    let first = &module.batch[at..];
    if first.starts_with("core: Core,") {
        true
    } else {
        assert!(first.starts_with("_core: Core,"), "{}: `{}` takes no core first", func.name, ts_names(&func.name).body);
        false
    }
}

/// The names a module declares with a top-level `export`.
#[derive(Default)]
struct Exports {
    values: BTreeSet<String>,
    types: BTreeSet<String>,
}

fn top_level_exports(body: &str) -> Exports {
    let mut e = Exports::default();
    for line in body.lines() {
        let Some(rest) = line.strip_prefix("export ") else { continue };
        let (kind, rest) = rest.split_once(' ').unwrap_or((rest, ""));
        let name: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '$').collect();
        match kind {
            "function" | "class" | "const" | "let" => e.values.insert(name),
            "interface" | "type" => e.types.insert(name),
            _ => continue,
        };
    }
    e
}

const RUNTIME_IMPORTS: &[(&str, &str)] = &[
    ("Core", "../runtime/core.ts"),
    ("CandleSettingType", "../runtime/core.ts"),
    ("RetCode", "../runtime/errors.ts"),
    ("MInteger", "../runtime/mInteger.ts"),
    ("OutRange", "../runtime/outRange.ts"),
    ("fma", "../runtime/fma.ts"),
    ("orderStepPick", "../runtime/bits.ts"),
    ("scratchF64", "../runtime/scratch.ts"),
    ("scratchI32", "../runtime/scratch.ts"),
    ("keepScratch", "../runtime/scratch.ts"),
    ("inputSlot", "../runtime/scratch.ts"),
    ("INPUT_LOOP_BARS", "../runtime/scratch.ts"),
    ("returnInput", "../runtime/scratch.ts"),
    ("fmaSlow", "../runtime/fma.ts"),
    ("candleRange", "../runtime/candle.ts"),
    ("clampedStart", "../runtime/checks.ts"),
    ("failure", "../runtime/checks.ts"),
    ("float64", "../runtime/checks.ts"),
    ("requireIndexRange", "../runtime/checks.ts"),
    ("requireInt32", "../runtime/checks.ts"),
    ("requireReal", "../runtime/checks.ts"),
    ("requireLength", "../runtime/checks.ts"),
    ("requireOutput", "../runtime/checks.ts"),
    ("requireArgument", "../runtime/checks.ts"),
    ("requireSeries", "../runtime/checks.ts"),
    ("coreOf", "../runtime/checks.ts"),
    ("requireHistory", "../runtime/checks.ts"),
    ("requireHistoryLength", "../runtime/checks.ts"),
    ("openFillCount", "../runtime/checks.ts"),
    ("insufficientHistory", "../runtime/checks.ts"),
    ("streamFailure", "../runtime/checks.ts"),
    ("nonFiniteBar", "../runtime/checks.ts"),
    ("nonFiniteBars", "../runtime/checks.ts"),
    ("badSink", "../runtime/checks.ts"),
    ("overlaps", "../runtime/checks.ts"),
    ("overlapsPartly", "../runtime/checks.ts"),
    ("sharedMemory", "../runtime/checks.ts"),
    ("rejectedParams", "../runtime/checks.ts"),
    ("NO_OPTIONS", "../runtime/checks.ts"),
    ("isPlainOptions", "../runtime/checks.ts"),
    ("notPlainOptions", "../runtime/checks.ts"),
    ("unknownOption", "../runtime/checks.ts"),
    ("orDefault", "../runtime/checks.ts"),
    ("fillCapacity", "../runtime/checks.ts"),
    ("MAType", "../enums.ts"),
    ("MATypes", "../enums.ts"),
    ("FuncUnstId", "../enums.ts"),
    ("EMAVariation", "../enums.ts"),
];

fn mentions(text: &str, word: &str) -> bool {
    let is_ident = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '$';
    text.match_indices(word).any(|(i, _)| {
        let before = text[..i].chars().next_back();
        let after = text[i + word.len()..].chars().next();
        !before.is_some_and(is_ident) && !after.is_some_and(is_ident) && before != Some('.')
    })
}

/// A part's imports, from `src/func/<part>/`: the runtime names its code
/// reads, each other module's names by the part that defines them, and its
/// own function's names from the `siblings` that export them.
fn render_imports(body: &str, calls: &BTreeMap<String, BTreeSet<String>>, own: &str, siblings: &[&(Part, Exports)]) -> String {
    let code: String = strip_ts_comments(body);
    let mut by_path: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for (sym, path) in RUNTIME_IMPORTS {
        if mentions(&code, sym) {
            by_path.entry(path).or_default().push(sym);
        }
    }
    let mut out = String::new();
    for (path, mut syms) in by_path {
        syms.sort_unstable();
        let _ = writeln!(out, "import {{ {} }} from '../{path}';", syms.join(", "));
    }
    let mut aliases = String::new();
    let mut alias_targets = BTreeSet::new();
    for (module, syms) in calls {
        if module == own {
            for (sym, alias) in syms.iter().filter_map(|e| e.split_once(" as ")) {
                let _ = writeln!(aliases, "const {alias} = {sym};");
                alias_targets.insert(sym);
            }
            continue;
        }
        let mut by_part: BTreeMap<Part, Vec<&str>> = BTreeMap::new();
        for entry in syms {
            let sym = entry.split_once(" as ").map_or(entry.as_str(), |(s, _)| s);
            by_part.entry(Part::of(module, sym)).or_default().push(entry);
        }
        for (part, syms) in by_part {
            let _ = writeln!(out, "import {{ {} }} from '../{}/{module}.ts';", syms.join(", "), part.dir());
        }
    }
    // Code reads only the shared part's names: a half never loads the other.
    // A name the TSDoc only links comes in as a type, which loads nothing but
    // keeps the link resolving.
    let bare = strip_string_literals(&code);
    for (part, names) in siblings {
        let used = |n: &&String| {
            *part == Part::Shared && ((mentions(&bare, n) && !declares_local(&bare, n)) || alias_targets.contains(n.as_str()))
        };
        let linked = |n: &&String| !used(n) && body.contains(&format!("{{@link {n}}}"));
        let values: Vec<&str> = names.values.iter().filter(used).map(String::as_str).collect();
        let types: Vec<&str> =
            names.types.iter().filter(|n| used(n) || linked(n)).chain(names.values.iter().filter(linked)).map(String::as_str).collect();
        if !values.is_empty() {
            let _ = writeln!(out, "import {{ {} }} from '../{}/{own}.ts';", values.join(", "), part.dir());
        }
        if !types.is_empty() {
            let _ = writeln!(out, "import type {{ {} }} from '../{}/{own}.ts';", types.join(", "), part.dir());
        }
    }
    out.push_str(&aliases);
    out
}

/// Whether `code` declares a local named `name`, which then shadows the
/// sibling part's export of the same name.
fn declares_local(code: &str, name: &str) -> bool {
    ["let ", "const ", "var "].iter().any(|kw| {
        let decl = format!("{kw}{name}");
        code.match_indices(&decl).any(|(i, _)| {
            let after = code[i + decl.len()..].chars().next();
            !after.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$')
                && !code[..i].chars().next_back().is_some_and(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$')
        })
    })
}

/// `code` with the text of each `'...'` and `"..."` literal blanked, so a
/// word in a message imports nothing.
fn strip_string_literals(code: &str) -> String {
    let mut out = String::with_capacity(code.len());
    let mut quote = None;
    let mut escaped = false;
    for c in code.chars() {
        if let Some(q) = quote {
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == q {
                quote = None;
                out.push(c);
            }
        } else {
            if c == '\'' || c == '"' {
                quote = Some(c);
            }
            out.push(c);
        }
    }
    out
}

/// `text` without its `/* */` and `//` comments, so a word in a carried source
/// comment imports nothing.
fn strip_ts_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while !rest.is_empty() {
        let block = rest.find("/*");
        let line = rest.find("//");
        match (block, line) {
            (Some(b), l) if l.is_none_or(|l| b < l) => {
                out.push_str(&rest[..b]);
                rest = rest[b + 2..].find("*/").map_or("", |e| &rest[b + 2 + e + 2..]);
            }
            (_, Some(l)) => {
                out.push_str(&rest[..l]);
                rest = rest[l..].find('\n').map_or("", |e| &rest[l + e..]);
            }
            _ => {
                out.push_str(rest);
                rest = "";
            }
        }
    }
    out
}

pub(crate) struct Services<'a> {
    pub(crate) enums: &'a HashMap<String, EnumDef>,
    pub(crate) registry: &'a Registry,
    pub(crate) helpers: &'a HelperRegistry,
    calls: &'a CallImports,
    pub(crate) module: &'a str,
}

impl Services<'_> {
    /// Imports `sym` from the module of registry key `key`.
    pub(crate) fn import(&self, key: &str, sym: &str) {
        let module = camel_words(&self.registry.name_of(key));
        if module != self.module {
            self.calls.borrow_mut().entry(module).or_default().insert(sym.to_string());
        }
    }
}

pub(crate) struct TsCtx<'a> {
    pub(crate) svc: &'a Services<'a>,
    pub(crate) env: TypeEnv<'a>,
    /// `int` locals passed by address: `MInteger`.
    pub(crate) address_of_vars: HashSet<String>,
    /// `double` locals passed by address: a one-element `Float64Array`.
    pub(crate) double_address_of_vars: HashSet<String>,
    /// Set while an address-of argument renders, so a boxed local names its box.
    raw_refs: Cell<bool>,
    own_counter: Cell<usize>,
    /// Shared by every context rendering into one function scope, so two
    /// hoisted temps never take one name.
    shared_counter: Option<&'a Cell<usize>>,
    fma: Option<FmaVarSets>,
    fma_ref: Option<&'a FmaVarSets>,
    fma_inline: Cell<FmaInline>,
    loop_depth: Cell<usize>,
    /// Set for a batch body: its outermost loops may run one counter
    /// ([`TsStmt::windowed`]).
    windows: Cell<bool>,
    /// Set while a `for` header renders, where a block cannot go.
    in_for_header: Cell<bool>,
    matype_map: HashMap<String, String>,
    /// The C return type of the function being rendered.
    pub(crate) ret: CType,
    /// Set for a batch body only: a ring or scratch that outlives the call
    /// would alias stream state.
    pool: Option<TsPool>,
}

/// The rings and `malloc` scratch a batch body takes from its module's slots,
/// one slot per array, and puts back where C frees them. A slot is emptied on
/// take, so a re-entrant or throwing call never shares a buffer.
pub(crate) struct TsPool {
    module: String,
    /// Ring id and the size its slot holds; a larger ring is allocated exactly,
    /// as C's heap fallback is.
    rings: BTreeMap<String, i64>,
    /// Scratch name and its typed-array constructor.
    temps: BTreeMap<String, &'static str>,
}

/// A typed array costs about 300 ns to allocate, which shows on a short series
/// until the window is longer than this.
const POOLED_RING: i64 = 256;

impl TsPool {
    fn plan(body: &[Statement], module: &str) -> Self {
        let mut rings = BTreeMap::new();
        for s in body {
            if let Statement::CircBuf(CircBuf::Prolog { id, static_size, .. }) = s {
                rings.insert(id.clone(), *static_size);
            }
        }
        // `InitLocalOnly` allocates `maxIdx + 1`, the static size only when the bound is static.
        rings.retain(|id, _| {
            any_stmt(body, &|s| matches!(s, Statement::CircBuf(CircBuf::Destroy { id: i, .. }) if i == id))
                && (!any_stmt(body, &|s| matches!(s, Statement::CircBuf(CircBuf::InitLocalOnly { id: i, .. }) if i == id))
                    || super::common::circbuf_bound_is_static(body, id))
        });
        for (id, cap) in &mut rings {
            if !any_stmt(body, &|s| matches!(s, Statement::CircBuf(CircBuf::InitLocalOnly { id: i, .. }) if i == id)) {
                *cap = (*cap).max(POOLED_RING);
            }
        }
        let mut temps: BTreeMap<String, &'static str> = BTreeMap::new();
        let mut refused = BTreeSet::new();
        for (name, size) in super::ir_cleanup::scratch_allocations(body) {
            let ctor = if find_sizeof_type(&size).as_deref() == Some("int") { "Int32Array" } else { "Float64Array" };
            if rings.contains_key(&name) || !only_malloc_writes(body, &name) || *temps.entry(name.clone()).or_insert(ctor) != ctor {
                refused.insert(name);
            }
        }
        temps.retain(|n, _| !refused.contains(n));
        TsPool { module: module.to_string(), rings, temps }
    }

    fn is_empty(&self) -> bool {
        self.rings.is_empty() && self.temps.is_empty()
    }

    fn kept(&self) -> BTreeSet<String> {
        self.rings.keys().chain(self.temps.keys()).cloned().collect()
    }

    fn slot(&self, arr: &str) -> String {
        format!("{}_{arr}_slot", self.module)
    }

    fn slot_decls(&self, body: &[Statement]) -> String {
        let mut out = String::new();
        for s in body {
            if let Statement::CircBuf(CircBuf::Prolog { id, layout, .. }) = s {
                if self.rings.contains_key(id) {
                    for (arr, t) in circbuf_arrays(id, layout) {
                        let _ = writeln!(out, "let {}: {} | null = null;", self.slot(&arr), circbuf_ctor(&t));
                    }
                }
            }
        }
        for (name, ctor) in &self.temps {
            let _ = writeln!(out, "let {}: {ctor} | null = null;", self.slot(name));
        }
        out
    }
}

/// Proves the taken ring an object to TurboFan; without it, an access in the body's loops can
/// re-check the slot value for a small integer (the slot's fallback branch has no feedback).
/// It never fires: a pooled or fresh ring is never shorter than `size`.
fn ring_guard(arr: &str, size: &str, pad: &str) -> String {
    format!("{pad}if ({arr}.length < {size}) {{\n{pad}  return RetCode.INTERNAL_ERROR;\n{pad}}}\n")
}

fn any_stmt(body: &[Statement], pred: &dyn Fn(&Statement) -> bool) -> bool {
    body.iter().any(|s| {
        let found = Cell::new(pred(s));
        super::ir_cleanup::recurse(s, &|b| {
            found.set(found.get() || any_stmt(b, pred));
            Vec::new()
        });
        found.get()
    })
}

/// Whether `name` is written only by `name = malloc(..)`: anything else could
/// hand a caller's buffer to the pool.
fn only_malloc_writes(body: &[Statement], name: &str) -> bool {
    let mut addressed = false;
    for s in body {
        crate::streaming::walk_stmt_exprs(s, &mut |e| {
            crate::streaming::walk_expr(e, &mut |x| {
                addressed |= matches!(x, Expr::AddressOf(v) if matches!(v.as_ref(), Expr::Var(n) if n == name));
            });
        });
    }
    !addressed && body.iter().all(|s| only_malloc_writes_stmt(s, name))
}

fn only_malloc_writes_stmt(s: &Statement, name: &str) -> bool {
    let is_malloc = |v: &Expr| matches!(v, Expr::FuncCall(f, _) if matches!(StdlibFn::from_name(f), Some(StdlibFn::Malloc)));
    match s {
        Statement::Assign { target: Expr::Var(n), value, compound } if n == name => !compound && is_malloc(value),
        Statement::VarDecl { name: n, init: Some(v), .. } if n == name => is_malloc(v),
        Statement::ForC { init, update, body, .. } => {
            only_malloc_writes_stmt(init, name)
                && only_malloc_writes_stmt(update, name)
                && body.iter().all(|b| only_malloc_writes_stmt(b, name))
        }
        _ => {
            let ok = Cell::new(true);
            super::ir_cleanup::recurse(s, &|b| {
                ok.set(ok.get() && b.iter().all(|x| only_malloc_writes_stmt(x, name)));
                Vec::new()
            });
            ok.get()
        }
    }
}

const INT_MIN: &str = "-2147483648";

impl<'a> TsCtx<'a> {
    fn new(svc: &'a Services<'a>, body: &[Statement], outputs: &[Output], fuse: bool) -> Self {
        let mut address_of_vars = collect_address_of_vars(body);
        let double_address_of_vars = collect_double_address_of_vars(body, &address_of_vars);
        for n in &double_address_of_vars {
            address_of_vars.remove(n);
        }
        let env = TypeEnv::new(svc.helpers, svc.registry, svc.enums);
        env.seed_decls(body);
        env.seed_candles(&detect_candle_settings(body));
        let fma = fuse.then(|| fma::build_fma_var_sets(body, outputs, &fma::INDEX_PARAM_SEEDS));
        let fma_inline = fma.as_ref().map_or(FmaInline::Off, |fs| fma_inline_mode(body, fs, FmaInline::InLoops));
        TsCtx {
            svc,
            env,
            address_of_vars,
            double_address_of_vars,
            raw_refs: Cell::new(false),
            own_counter: Cell::new(0),
            shared_counter: None,
            fma,
            fma_ref: None,
            fma_inline: Cell::new(fma_inline),
            loop_depth: Cell::new(0),
            windows: Cell::new(false),
            in_for_header: Cell::new(false),
            matype_map: build_matype_map(svc.enums, Lang::Ts),
            ret: CType::Int32,
            pool: None,
        }
    }

    /// A context for stream code: the caller declares every name it renders,
    /// and the fused sites come from the stream source's own sets.
    pub(crate) fn for_stream(
        svc: &'a Services<'a>,
        body: &[Statement],
        fma: &'a FmaVarSets,
        counter: &'a Cell<usize>,
    ) -> Self {
        let mut address_of_vars = collect_address_of_vars(body);
        let double_address_of_vars = collect_double_address_of_vars(body, &address_of_vars);
        for n in &double_address_of_vars {
            address_of_vars.remove(n);
        }
        let env = TypeEnv::new(svc.helpers, svc.registry, svc.enums);
        env.seed_decls(body);
        TsCtx {
            svc,
            env,
            address_of_vars,
            double_address_of_vars,
            raw_refs: Cell::new(false),
            own_counter: Cell::new(0),
            shared_counter: Some(counter),
            fma: None,
            fma_ref: Some(fma),
            fma_inline: Cell::new(fma_inline_mode(body, fma, FmaInline::InLoops)),
            loop_depth: Cell::new(0),
            windows: Cell::new(false),
            in_for_header: Cell::new(false),
            matype_map: build_matype_map(svc.enums, Lang::Ts),
            ret: CType::Int32,
            pool: None,
        }
    }

    fn counter(&self) -> &Cell<usize> {
        self.shared_counter.unwrap_or(&self.own_counter)
    }

    fn fma_sets(&self) -> Option<&FmaVarSets> {
        self.fma_ref.or(self.fma.as_ref())
    }

    /// This context for a peek frame: [`FmaVarSets::for_peek`].
    pub(crate) fn for_peek(mut self) -> Self {
        if let Some(f) = self.fma_ref.take() {
            self.fma = Some(f.for_peek());
        }
        self
    }

    /// For a frame that runs once per bar as a whole, `body` being all of it:
    /// a stream step or peek.
    pub(crate) fn inline_fma_per_bar(&self, body: &[Statement]) {
        if let Some(fs) = self.fma_sets() {
            self.fma_inline.set(fma_inline_mode(body, fs, FmaInline::Everywhere));
        }
    }

    fn inlines_fma_here(&self) -> bool {
        !self.in_for_header.get()
            && match self.fma_inline.get() {
                FmaInline::Off => false,
                FmaInline::InLoops => self.loop_depth.get() > 0,
                FmaInline::Everywhere => true,
            }
    }

    fn in_loop<T>(&self, f: impl FnOnce() -> T) -> T {
        self.loop_depth.set(self.loop_depth.get() + 1);
        let r = f();
        self.loop_depth.set(self.loop_depth.get() - 1);
        r
    }

    /// `value` with every fused site it evaluates unconditionally taken out,
    /// innermost first; `None` when it has none, or when evaluating them ahead
    /// of the rest of the statement could change what it reads.
    fn take_fma_sites(&self, target: Option<&Expr>, value: &Expr) -> Option<(Expr, Vec<FmaSite>)> {
        if !fma::EMIT_FMA || !self.inlines_fma_here() || !reorder_safe(target, value) {
            return None;
        }
        let fs = self.fma_sets()?.view();
        let mut sites = Vec::new();
        let rest = self.take_sites(value, &fs, &mut sites);
        (!sites.is_empty()).then_some((rest, sites))
    }

    fn take_sites(&self, e: &Expr, fs: &fma::FmaCtx, sites: &mut Vec<FmaSite>) -> Expr {
        let take = |x: &Expr, sites: &mut Vec<FmaSite>| Box::new(self.take_sites(x, fs, sites));
        match e {
            Expr::BinOp(left, op, right) => {
                if let Some(operands) = fma::fuse_inexact_operands(left, op, right, fs) {
                    let a = *take(operands.0, sites);
                    let b = *take(operands.1, sites);
                    let c = *take(operands.2, sites);
                    let id = self.counter().get();
                    self.counter().set(id + 1);
                    let temp = format!("_fma{id}");
                    self.env.declare(&temp, CType::Real);
                    sites.push(FmaSite { temp: temp.clone(), a, b, c });
                    return Expr::Var(temp);
                }
                if matches!(op, BinOp::And | BinOp::Or) {
                    return e.clone();
                }
                let left = take(left, sites);
                Expr::BinOp(left, op.clone(), take(right, sites))
            }
            Expr::ArrayAccess(name, idx) => Expr::ArrayAccess(name.clone(), take(idx, sites)),
            Expr::Cast(t, inner) => Expr::Cast(t.clone(), take(inner, sites)),
            Expr::Not(inner) => Expr::Not(take(inner, sites)),
            Expr::Neg(inner) => Expr::Neg(take(inner, sites)),
            _ => e.clone(),
        }
    }

    /// Each site as a block running `fma`'s fast path; the last stores straight
    /// into `direct` when one is given.
    fn fma_blocks(&self, sites: &[FmaSite], direct: Option<&str>, indent: usize) -> String {
        let pad = " ".repeat(indent);
        let mut out = String::new();
        for (i, s) in sites.iter().enumerate() {
            let dest = match direct {
                Some(d) if i + 1 == sites.len() => d.to_string(),
                _ => {
                    let _ = writeln!(out, "{pad}let {}: number;", s.temp);
                    s.temp.clone()
                }
            };
            out.push_str(&fma_fast_path_block(&self.num(&s.a), &self.num(&s.b), &self.num(&s.c), &dest, &pad));
        }
        out
    }

    fn ty(&self, e: &Expr) -> CType {
        self.env.type_of(e)
    }

    pub(crate) fn expr(&self, e: &Expr) -> String {
        TsExpr { c: self }.walk(e)
    }

    /// `e` as a JS number: a `Bool` becomes 0 or 1.
    pub(crate) fn num(&self, e: &Expr) -> String {
        // `b ? 1 : 0` stays a branch in V8, a mispredict on every bar where `b`
        // follows the data; a boolean to number is a setcc.
        if self.ty(e) == CType::Bool {
            format!("+({})", self.expr(e))
        } else {
            self.expr(e)
        }
    }

    /// `e` as a JS boolean: C's truth test of a number is `!== 0`.
    pub(crate) fn cond(&self, e: &Expr) -> String {
        let t = self.ty(e);
        assert!(!t.is_pointer(), "TS: pointer used as a condition: {e:?}");
        if t == CType::Bool {
            self.expr(e)
        } else {
            let s = self.expr(e);
            let s = if expr_prec(e) <= binop_prec(&BinOp::Eq) { format!("({s})") } else { s };
            format!("{s} !== 0")
        }
    }

    /// `e` stored into a scalar of type `dest`, with C's implicit conversion.
    pub(crate) fn value_for(&self, dest: CType, e: &Expr) -> String {
        if self.env.implicit_trunc(dest, e) {
            let s = self.expr(e);
            let s = if expr_prec(e) <= binop_prec(&BinOp::BitwiseOr) { format!("({s})") } else { s };
            format!("({s} | 0)")
        } else if dest.is_pointer() {
            self.expr(e)
        } else {
            self.num(e)
        }
    }

    /// `e` as an operand of `op`, parenthesized where the JS grammar needs it.
    fn operand(&self, e: &Expr, op: &BinOp, is_right: bool) -> String {
        let pp = binop_prec(op);
        if matches!(op, BinOp::And | BinOp::Or) {
            if self.ty(e) != CType::Bool {
                return self.cond(e);
            }
            return wrap_child(self.expr(e), e, pp, is_right);
        }
        if self.ty(e) == CType::Bool && !matches!(op, BinOp::Eq | BinOp::NotEq) {
            return self.num(e);
        }
        wrap_child(self.expr(e), e, pp, is_right)
    }

    fn declare_hoisted(&self, hoisted: &[(String, VarType, Vec<Statement>)]) {
        for (temp, vt, body) in hoisted {
            self.env.declare(temp, CType::of_var_type(vt));
            self.env.seed_decls(body);
        }
    }

    pub(crate) fn hoist(&self, e: &Expr) -> (Expr, Vec<(String, VarType, Vec<Statement>)>) {
        let mut hoisted = Vec::new();
        let mut cnt = self.counter().get();
        let new = hoist_block_helpers(e, self.svc.helpers, &mut hoisted, &mut cnt, JAVA_CANDLE_FNS);
        self.counter().set(cnt);
        self.declare_hoisted(&hoisted);
        (new, hoisted)
    }

    pub(crate) fn stmt(&self, s: &Statement, indent: usize) -> String {
        TsStmt { c: self }.walk_stmt(s, indent)
    }
}

/// Where a context renders fused sites as `fma`'s fast path copied in rather
/// than as calls.
#[derive(Clone, Copy, PartialEq, Eq)]
enum FmaInline {
    Off,
    InLoops,
    Everywhere,
}

/// V8 stops inlining calls into one optimized function once their bytecode
/// totals about 920 bytes: three calls of `fma`. A batch body with this many
/// fused sites in its loops, or a stream step or peek with this many in all,
/// gets the fast path copied in, so none is left a call that boxes its
/// operands and result. Fewer stay calls: the copy makes a step too big for
/// `update` to inline, a call per bar where V8 would have inlined them all.
/// An exact product counts as a site though it renders plain: a frame that
/// switches between copies and calls moves its step and its peek time in
/// opposite directions.
const FMA_INLINE_MIN_SITES: usize = 3;

struct FmaSite {
    temp: String,
    a: Expr,
    b: Expr,
    c: Expr,
}

/// `mode` when `body` has [`FMA_INLINE_MIN_SITES`] fused sites in the code it
/// covers: loop bodies for `InLoops`, all of it for `Everywhere`.
fn fma_inline_mode(body: &[Statement], fs: &FmaVarSets, mode: FmaInline) -> FmaInline {
    let n = count_fused_sites(body, &fs.view(), mode == FmaInline::Everywhere);
    if n >= FMA_INLINE_MIN_SITES {
        mode
    } else {
        FmaInline::Off
    }
}

fn count_fused_sites(stmts: &[Statement], fs: &fma::FmaCtx, counted: bool) -> usize {
    let mut n = 0;
    let mut sites_in = |e: &Expr| {
        crate::streaming::walk_expr(e, &mut |x| {
            if let Expr::BinOp(l, op, r) = x {
                if fma::fuse_operands(l, op, r, fs).is_some() {
                    n += 1;
                }
            }
        });
    };
    let mut nested = 0;
    for s in stmts {
        match s {
            Statement::While { body, .. }
            | Statement::DoWhile { body, .. }
            | Statement::For { body, .. }
            | Statement::ForC { body, .. } => nested += count_fused_sites(body, fs, true),
            Statement::If { condition, then_body, else_body, .. } => {
                if counted {
                    sites_in(condition);
                }
                nested += count_fused_sites(then_body, fs, counted) + count_fused_sites(else_body, fs, counted);
            }
            Statement::Switch { cases, default, .. } => {
                for body in cases.iter().map(|(_, b)| b).chain([default]) {
                    nested += count_fused_sites(body, fs, counted);
                }
            }
            Statement::Block { body } => nested += count_fused_sites(body, fs, counted),
            _ if counted => crate::streaming::walk_stmt_exprs(s, &mut sites_in),
            _ => {}
        }
    }
    n + nested
}

/// Whether a statement's fused sites can run ahead of the rest of it: no call,
/// and at most one increment or decrement, of a variable read nowhere else.
fn reorder_safe(target: Option<&Expr>, value: &Expr) -> bool {
    let mut call = false;
    let mut stepped = Vec::new();
    let mut reads: HashMap<String, usize> = HashMap::new();
    for e in target.into_iter().chain([value]) {
        crate::streaming::walk_expr(e, &mut |x| match x {
            Expr::FuncCall(..) => call = true,
            Expr::PostIncrement(i) | Expr::PostDecrement(i) | Expr::PreIncrement(i) | Expr::PreDecrement(i) => {
                stepped.push(i.as_ref().clone());
            }
            Expr::Var(n) | Expr::ArrayAccess(n, _) | Expr::PointerDeref(n) => *reads.entry(n.clone()).or_default() += 1,
            _ => {}
        });
    }
    !call
        && match stepped.as_slice() {
            [] => true,
            [Expr::Var(v)] => reads.get(v) == Some(&1),
            _ => false,
        }
}

/// The runtime's `fma`, whose body every inlined fused site runs: editing it
/// and regenerating changes both.
const FMA_TS: &str = include_str!("../../../output/ts/library/src/runtime/fma.ts");

fn fma_fast_path() -> Vec<&'static str> {
    let head = "export function fma(a: number, b: number, c: number): number {\n";
    let start = FMA_TS.find(head).unwrap_or_else(|| panic!("runtime/fma.ts has no `{}`", head.trim_end())) + head.len();
    FMA_TS[start..].lines().take_while(|l| *l != "}").collect()
}

/// `fma(a, b, c)` stored into `dest`, as a block running [`fma_fast_path`]
/// with its parameters and locals under a `_`.
fn fma_fast_path_block(a: &str, b: &str, c: &str, dest: &str, pad: &str) -> String {
    let mut locals = BTreeSet::new();
    let mut lines = Vec::new();
    for line in fma_fast_path() {
        let line = line.strip_prefix("  ").unwrap_or(line);
        lines.push(match line.strip_prefix("return ") {
            Some(rest) => format!("{dest} = {}", local_names_prefixed(rest, &mut locals)),
            None => local_names_prefixed(line, &mut locals),
        });
    }
    for text in [a, b, c, dest] {
        let mut seen = BTreeSet::new();
        local_names_prefixed(text, &mut seen);
        let clash: Vec<&str> = seen.iter().filter_map(|n| n.strip_prefix('_')).filter(|n| locals.contains(*n)).collect();
        assert!(clash.is_empty(), "an fma operand names {clash:?}, which the inlined fast path shadows");
    }
    let mut out = format!("{pad}{{\n{pad}  const _a: number = {a}, _b: number = {b}, _c: number = {c};\n");
    for line in lines {
        let _ = writeln!(out, "{pad}  {line}");
    }
    let _ = writeln!(out, "{pad}}}");
    out
}

/// `text` with every name but `const`, `let`, `fmaSlow` and `Math.abs` given a
/// leading `_`; the prefixed names go into `names`.
fn local_names_prefixed(text: &str, names: &mut BTreeSet<String>) -> String {
    let is_ident = |x: char| x.is_ascii_alphanumeric() || x == '_';
    let mut out = String::with_capacity(text.len() + 32);
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        let len = if is_ident(c) { rest.find(|x| !is_ident(x)).unwrap_or(rest.len()) } else { c.len_utf8() };
        let tok = &rest[..len];
        if (c.is_ascii_alphabetic() || c == '_') && !matches!(tok, "const" | "let" | "fmaSlow" | "Math" | "abs") {
            names.insert(format!("_{tok}"));
            out.push('_');
        }
        out.push_str(tok);
        rest = &rest[len..];
    }
    out
}

fn ts_scalar_decl(t: CType) -> &'static str {
    match t {
        CType::RealPtr => "Float64Array",
        CType::IntPtr => "Int32Array",
        _ => "number",
    }
}

/// `let` declaration of a local with no initializer of its own. Scalars start
/// at 0 so the compiler's definite-assignment analysis never decides for C.
pub(crate) fn decl_line(name: &str, vt: &VarType, ctx: &TsCtx) -> String {
    if ctx.address_of_vars.contains(name) && matches!(vt, VarType::Integer | VarType::Index) {
        return format!("const {name} = new MInteger();");
    }
    if ctx.double_address_of_vars.contains(name) {
        return format!("const {name} = new Float64Array(1);");
    }
    match vt {
        VarType::Real | VarType::Integer | VarType::Index => format!("let {name} = 0;"),
        VarType::RetCodeType => format!("let {name}: RetCode = RetCode.SUCCESS;"),
        VarType::RealArray(n) => format!("const {name} = new Float64Array({n});"),
        VarType::IntArray(n) => format!("const {name} = new Int32Array({n});"),
        VarType::RealPointer => format!("let {name}!: Float64Array;"),
        VarType::IntPointer => format!("let {name}!: Int32Array;"),
    }
}

pub(crate) fn opt_ts_type(opt: &OptInput) -> String {
    match &opt.param_type {
        ParamType::Real | ParamType::Integer => "number".to_string(),
        ParamType::Enum(name) => format!("{name} | typeof Core.INTEGER_DEFAULT"),
        ParamType::Price(_) => unreachable!("Price expanded during parsing"),
    }
}

pub(crate) fn array_ts_type(t: &ParamType) -> &'static str {
    if *t == ParamType::Real {
        "Float64Array"
    } else {
        "Int32Array"
    }
}

/// A public output's type, buffer type included: an allocated output is
/// `ArrayBuffer`-backed and a caller's buffer must be, so a result goes where a
/// `BufferSource` is wanted without a cast. TypeScript reads the generic from 5.7.
pub(crate) fn public_array_ts_type(t: &ParamType) -> String {
    format!("{}<ArrayBuffer>", array_ts_type(t))
}

/// Each optional parameter's default and range checks; `fail` is what a
/// rejection returns. An enum parameter is a number at run time, so it is
/// range-checked as C checks it.
pub(crate) fn emit_opt_param_validation(func: &FuncDef, fail: &str, enums: &HashMap<String, EnumDef>) -> String {
    opt_param_validation(func, fail, enums, &|_| false)
}

/// [`emit_opt_param_validation`] for a batch body whose code after the checks is
/// `rest`. Retyping a passed real keeps a loop value derived from it unboxed in
/// TurboFan; leave the default path alone so the default stays a compiled-in
/// constant, and do not retype integers or unread reals: it shifts unrelated
/// loops' layout. Keep the retype value-preserving for every number.
pub(crate) fn emit_impl_opt_param_validation(func: &FuncDef, enums: &HashMap<String, EnumDef>, rest: &str) -> String {
    let code = strip_ts_comments(rest);
    opt_param_validation(func, "RetCode.BAD_PARAM", enums, &|name| mentions(&code, name))
}

#[allow(clippy::cast_possible_truncation)]
fn opt_param_validation(func: &FuncDef, fail: &str, enums: &HashMap<String, EnumDef>, retype: &dyn Fn(&str) -> bool) -> String {
    let mut out = String::new();
    for opt in &func.optional_inputs {
        let Some(default_val) = opt.default else { continue };
        let name = &opt.name;
        match &opt.param_type {
            ParamType::Integer => {
                let _ = write!(out, "  if ({name} === Core.INTEGER_DEFAULT) {{\n    {name} = {};\n  }}", default_val as i32);
                if let Some((min, max)) = opt.range {
                    let _ = write!(out, " else if ({name} < {} || {name} > {}) {{\n    return {fail};\n  }}", min as i32, max as i32);
                }
                out.push('\n');
            }
            ParamType::Real => {
                let retyped = retype(name);
                let lit = ts_literal(default_val);
                let _ = write!(out, "  if ({name} === Core.REAL_DEFAULT) {{\n    {name} = {lit};\n  }}");
                if let Some((min, max)) = opt.range {
                    let cond = super::common::real_range_reject(
                        name,
                        &super::common::real_bound_literal(min, "Core."),
                        &super::common::real_bound_literal(max, "Core."),
                        false,
                    );
                    let cond = if retyped { format!("({name} = +{name}, {cond})") } else { cond };
                    let _ = write!(out, " else if ({cond}) {{\n    return {fail};\n  }}");
                } else if retyped {
                    let _ = write!(out, " else {{\n    {name} = +{name};\n  }}");
                }
                out.push('\n');
            }
            ParamType::Enum(enum_name) => {
                let extra = super::common::enum_default_variant(enums, enum_name)
                    .map(|v| format!(" || {name} === {}", enums[enum_name].member_path(&v.name, Lang::Ts)))
                    .unwrap_or_default();
                let val = super::common::enum_member_literal(enums, enum_name, default_val as i32, Lang::Ts)
                    .unwrap_or_else(|| (default_val as i32).to_string());
                let _ = write!(out, "  if ({name} === Core.INTEGER_DEFAULT{extra}) {{\n    {name} = {val};\n  }}");
                if let Some((min, max)) = super::common::int_bound_exprs(opt, enums, Lang::Ts) {
                    let _ = write!(out, " else if ({name} < {min} || {name} > {max}) {{\n    return {fail};\n  }}");
                }
                out.push('\n');
            }
            ParamType::Price(_) => {}
        }
    }
    out
}

/// A public entry's own rejection of a non-int32 integer or non-number real
/// argument (D13), as the code `fail` it answers.
pub(crate) fn arg_type_checks(func: &FuncDef, fail: &str) -> String {
    let mut out = String::new();
    for opt in &func.optional_inputs {
        let cond = match opt.param_type {
            ParamType::Integer | ParamType::Enum(_) => format!("({0} | 0) !== {0}", opt.name),
            ParamType::Real => format!("typeof {} !== 'number'", opt.name),
            ParamType::Price(_) => continue,
        };
        let _ = writeln!(out, "  if ({cond}) {{\n    return {fail};\n  }}");
    }
    out
}

/// The throwing form of [`arg_type_checks`]; `entry` names the entry point.
pub(crate) fn require_arg_types(func: &FuncDef, entry: &str) -> String {
    let mut out = String::new();
    for o in &func.optional_inputs {
        let (helper, cast) = match &o.param_type {
            ParamType::Integer => ("requireInt32", String::new()),
            ParamType::Enum(_) => ("requireInt32", format!(" as {}", opt_ts_type(o))),
            ParamType::Real => ("requireReal", String::new()),
            ParamType::Price(_) => continue,
        };
        let _ = writeln!(out, "  {0} = {helper}('{entry}', '{1}', {0}){cast};", o.name, param_key(&o.name));
    }
    out
}

/// [`require_arg_types`] for the batch tiers, each helper's test written out
/// ahead of its call. A test may be wider than its helper's, never narrower:
/// the helper decides.
fn batch_arg_types(func: &FuncDef, entry: &str) -> String {
    let mut out = String::new();
    for o in &func.optional_inputs {
        let key = param_key(&o.name);
        match &o.param_type {
            ParamType::Integer => out.push_str(&int32_check(entry, &o.name, &key, "")),
            ParamType::Enum(_) => out.push_str(&int32_check(entry, &o.name, &key, &format!(" as {}", opt_ts_type(o)))),
            ParamType::Real => {
                let _ = writeln!(out, "  if (typeof {0} !== 'number') {{\n    {0} = requireReal('{entry}', '{key}', {0});\n  }}", o.name);
            }
            ParamType::Price(_) => {}
        }
    }
    out
}

/// `requireInt32`, inlined. A -0 then becomes 0 by compare-and-assign, never by `| 0`,
/// in both tiers: behind a bound the engine knows to be an int32, an inlined body
/// carries its indices as doubles or sign-extends them on every bar. Either form
/// gives the same values, so only a timing shows a swap.
fn int32_check(entry: &str, name: &str, key: &str, cast: &str) -> String {
    format!(
        "  if (typeof {name} !== 'number' || ({name} | 0) !== {name}) {{\n    {name} = requireInt32('{entry}', '{key}', {name}){cast};\n  }}\n  if ({name} === 0) {{\n    {name} = 0;\n  }}\n"
    )
}

/// The inlined test of `requireLength` on a series that must hold `required >= 1` bars.
fn short_series(array: &str, required: &str) -> String {
    format!("{array} == null || typeof {array} !== 'object' || !({array}.length >= {required}) || !Number.isInteger({array}.length)")
}

/// What a message calls an input: the public argument that carries it
/// (`real`, `prices.high`).
pub fn input_label(func: &FuncDef, input: &str) -> String {
    api_leg_args(func, &[input.to_string()]).remove(0)
}

/// What a message calls an output: its buffer key.
pub fn output_label(func: &FuncDef, output: &str) -> String {
    let out = func.outputs.iter().find(|o| o.name == output).unwrap_or_else(|| panic!("{}: no output `{output}`", func.name));
    buffer_key(func, out)
}

/// The module constant [`param_range_rejection`] reads.
pub(crate) const PARAM_RANGES: &str = "PARAM_RANGES";

/// `PARAM_RANGES`: per parameter, in check order, what the shared
/// `rejectedParams` needs to name the one a negative lookback refused. Each
/// row mirrors [`emit_opt_param_validation`]: a bound or sentinel that differs
/// from the check names the wrong parameter, or none, without failing.
#[allow(clippy::cast_possible_truncation)]
fn gen_param_ranges(func: &FuncDef, enums: &HashMap<String, EnumDef>) -> String {
    if func.optional_inputs.is_empty() {
        return String::new();
    }
    let fmt_real = |v: f64| {
        if v.to_bits() == super::common::TA_REAL_MIN.to_bits() {
            "-3e37".to_string()
        } else if v.to_bits() == super::common::TA_REAL_MAX.to_bits() {
            "3e37".to_string()
        } else {
            super::doc_meta::fmt_real(v)
        }
    };
    let mut rows = Vec::new();
    for opt in &func.optional_inputs {
        let checked = match (&opt.param_type, opt.default) {
            (_, None) => None,
            (ParamType::Integer, _) => {
                opt.range.map(|(lo, hi)| ((lo as i32).to_string(), (hi as i32).to_string(), format!("in {}..{}", lo as i32, hi as i32)))
            }
            (ParamType::Enum(name), _) => super::common::int_bound_exprs(opt, enums, Lang::Ts).map(|(lo, hi)| {
                let accepted = opt.range.map_or_else(|| format!("a {name}"), |(l, h)| format!("in {}..{}", l as i32, h as i32));
                (lo, hi, accepted)
            }),
            (ParamType::Real, _) => opt.range.map(|(lo, hi)| {
                (
                    super::common::real_bound_literal(lo, "Core."),
                    super::common::real_bound_literal(hi, "Core."),
                    format!("in {}..{}", fmt_real(lo), fmt_real(hi)),
                )
            }),
            (ParamType::Price(_), _) => continue,
        };
        let (min, max, accepted) = checked.unwrap_or_else(|| ("0".to_string(), "0".to_string(), String::new()));
        rows.push(format!("['{}', {}, {min}, {max}, '{accepted}']", param_key(&opt.name), sentinel(opt)));
    }
    format!("\n/** @internal */\nexport const {PARAM_RANGES} = [{}] as const;\n", rows.join(", "))
}

/// The throw for a negative lookback, by an entry named `entry` with the
/// parameters in scope under their own names; `None` for a function without
/// parameters, whose lookback never rejects.
pub(crate) fn param_range_rejection(func: &FuncDef, entry: &str) -> Option<String> {
    (!func.optional_inputs.is_empty()).then(|| format!("rejectedParams('{entry}', {PARAM_RANGES}, {})", opt_args(func).join(", ")))
}

fn opt_params(func: &FuncDef) -> Vec<String> {
    func.optional_inputs.iter().map(|o| format!("{}: {}", o.name, opt_ts_type(o))).collect()
}

fn opt_args(func: &FuncDef) -> Vec<String> {
    func.optional_inputs.iter().map(|o| o.name.clone()).collect()
}

fn gen_lookback(func: &FuncDef, svc: &Services) -> String {
    let names = ts_names(&func.name);
    let mut params = opt_params(func);
    params.push("core: Core = Core.DEFAULT".to_string());
    let mut body = arg_type_checks(func, "-1");
    body.push_str(&emit_opt_param_validation(func, "-1", svc.enums));
    match &func.lookback {
        Some(LookbackExpr::Literal(n)) => {
            let _ = writeln!(body, "  return {n};");
        }
        Some(LookbackExpr::ParamMinus(p, off)) => {
            let _ = writeln!(body, "  return {p} - {off};");
        }
        Some(LookbackExpr::Code(stmts)) => body.push_str(&render_scalar_body(func, stmts, svc, false)),
        None => body.push_str("  return 0;\n"),
    }
    format!(
        "\n/** @internal */\nexport function {lb}({}): number {{\n{body}}}\n",
        params.join(", "),
        lb = names.lookback_positional,
    )
}

fn gen_display_shift(func: &FuncDef, svc: &Services) -> String {
    let names = ts_names(&func.name);
    let idx = crate::ir::DISPLAY_SHIFT_INDEX_PARAM;
    let mut params = opt_params(func);
    params.push(format!("{idx}: number"));
    params.push("core: Core = Core.DEFAULT".to_string());
    let mut body = String::new();
    if !func.optional_inputs.is_empty() {
        let mut args = opt_args(func);
        args.push("core".to_string());
        let _ = writeln!(body, "  if ({}({}) < 0) {{\n    return {INT_MIN};\n  }}", names.lookback_positional, args.join(", "));
    }
    if func.display_shift.is_some() {
        body.push_str(&emit_opt_param_validation(func, INT_MIN, svc.enums));
    }
    let _ = writeln!(
        body,
        "  if (({idx} | 0) !== {idx} || {idx} < 0 || {idx} >= {}) {{\n    return {INT_MIN};\n  }}",
        func.outputs.len()
    );
    let unshifted = func.unshifted_outputs();
    if func.display_shift.is_some() && !unshifted.is_empty() {
        let tests: Vec<String> = unshifted.iter().map(|i| format!("{idx} === {i}")).collect();
        let _ = writeln!(body, "  if ({}) {{\n    return 0;\n  }}", tests.join(" || "));
    }
    match &func.display_shift {
        Some(stmts) => body.push_str(&render_scalar_body(func, stmts, svc, true)),
        None => body.push_str("  return 0;\n"),
    }
    format!(
        "\n/** @internal */\nexport function {ds}({}): number {{\n{body}}}\n",
        params.join(", "),
        ds = names.display_shift_positional,
    )
}

/// A lookback or display-shift body: integer index arithmetic over the
/// optional parameters.
fn render_scalar_body(func: &FuncDef, stmts: &[Statement], svc: &Services, display_shift: bool) -> String {
    let ctx = TsCtx::new(svc, stmts, &func.outputs, false);
    ctx.env.seed_opts(func);
    if display_shift {
        ctx.env.declare(crate::ir::DISPLAY_SHIFT_INDEX_PARAM, CType::Int32);
    }
    let mut out = String::new();
    for s in stmts {
        if let Statement::VarDecl { var_type, name, .. } = s {
            let _ = writeln!(out, "  {}", decl_line(name, var_type, &ctx));
        }
    }
    out.push_str(&emit_candle_unpacking(&detect_candle_settings(stmts)));
    for s in stmts {
        if let Statement::VarDecl { var_type, name, init: Some(init) } = s {
            let _ = writeln!(out, "  {name} = {};", ctx.value_for(CType::of_var_type(var_type), init));
        }
    }
    for s in stmts {
        if !matches!(s, Statement::VarDecl { .. }) {
            out.push_str(&ctx.stmt(s, 2));
        }
    }
    out
}

pub(crate) fn emit_candle_unpacking(settings: &BTreeSet<String>) -> String {
    let mut out = String::new();
    for s in settings {
        let member = crate::candle_settings::pascal_to_snake_case(s).to_uppercase();
        let at = format!("core.candleSettings[CandleSettingType.{member}]");
        let _ = writeln!(out, "  const {s}_rangeType: number = {at}.rangeType;");
        let _ = writeln!(out, "  const {s}_avgPeriod = {at}.avgPeriod;");
        let _ = writeln!(out, "  const {s}_factor = {at}.factor;");
    }
    out
}

pub(crate) fn cleaned(body: &[Statement], registry: &Registry) -> Vec<Statement> {
    let admits = |f: &str, a: &[Expr]| cross_call_split(f, a, registry).is_some();
    let folded = super::ir_cleanup::drop_answered_cross_call_guards(body, &admits, None);
    let folded = super::ir_cleanup::drop_deallocation(&folded);
    super::ir_cleanup::drop_inert_guards(&folded)
}

/// [`cleaned`] for a batch body, keeping the frees of what [`TsPool`] pools;
/// `None` when it pools nothing.
fn cleaned_pooling(body: &[Statement], registry: &Registry, module: &str) -> (Vec<Statement>, Option<TsPool>) {
    let admits = |f: &str, a: &[Expr]| cross_call_split(f, a, registry).is_some();
    let folded = super::ir_cleanup::drop_answered_cross_call_guards(body, &admits, None);
    let pool = TsPool::plan(&folded, module);
    let folded = super::ir_cleanup::drop_deallocation_keeping(&folded, &pool.kept());
    (super::ir_cleanup::drop_inert_guards(&folded), (!pool.is_empty()).then_some(pool))
}

/// The signature of a body tier: `(core, startIdx, endIdx, ins.., opts..,
/// [private extras..], outBegIdx, outNBElement, outs..)`.
fn impl_params(func: &FuncDef, private: bool) -> Vec<String> {
    let mut params = vec!["core: Core".to_string(), "startIdx: number".to_string(), "endIdx: number".to_string()];
    for i in &func.inputs {
        params.push(format!("{}: {}", i.name, array_ts_type(&i.param_type)));
    }
    for o in &func.optional_inputs {
        params.push(format!("{}: number", o.name));
    }
    if private {
        for (n, _) in &func.private_extra_params {
            params.push(format!("{n}: number"));
        }
    }
    params.push("outBegIdx: MInteger".to_string());
    params.push("outNBElement: MInteger".to_string());
    for o in &func.outputs {
        params.push(format!("{}: {}", o.name, array_ts_type(&o.param_type)));
    }
    params
}

/// C pointer equality in a body (H15). Identity is enough only because the
/// public tier hands the body one object per start address: an output in place
/// on an input arrives as both.
pub(crate) fn same_start(a: &str, b: &str) -> String {
    format!("({a} === {b})")
}

/// Whether the body's own statements compare two arrays by identity.
fn compares_arrays(body: &[Statement], ctx: &TsCtx) -> bool {
    let mut found = false;
    for s in body {
        crate::streaming::walk_stmt_exprs(s, &mut |top| {
            crate::streaming::walk_expr(top, &mut |e| {
                found |= matches!(e, Expr::BinOp(l, BinOp::Eq | BinOp::NotEq, _) if ctx.ty(l).is_pointer());
            });
        });
    }
    found
}

/// A rejection no array can trigger, reading the length of every array
/// parameter in signature order.
fn array_entry_guard(func: &FuncDef) -> String {
    let lengths: Vec<String> = func.inputs.iter().map(|i| &i.name).chain(func.outputs.iter().map(|o| &o.name)).map(|n| format!("{n}.length")).collect();
    format!("  if (!({} >= 0)) {{\n    return RetCode.BAD_PARAM;\n  }}\n", lengths.join(" + "))
}

/// The tier's local for the array the body reads input `name` from.
fn body_input(func: &FuncDef, name: &str) -> String {
    let in_place = func.outputs.iter().any(|o| o.param_type == ParamType::Real);
    format!("{name}{}", if in_place { "Body" } else { "F64" })
}

/// The body's rejection of one array as two outputs. Two views of one buffer,
/// an Int32Array and a Float64Array too, are the public tier's to reject.
fn shared_output_condition(func: &FuncDef) -> Option<String> {
    let mut pairs = Vec::new();
    for (i, a) in func.outputs.iter().enumerate() {
        for b in func.outputs[i + 1..].iter().filter(|b| array_ts_type(&b.param_type) == array_ts_type(&a.param_type)) {
            pairs.push(same_start(&a.name, &b.name));
        }
    }
    (!pairs.is_empty()).then(|| pairs.join(" || "))
}

/// The public tier's overlap rejection, C#'s rule: outputs share no byte, and an
/// output shares none with a converted input unless it is that input in place,
/// which only a real output can be. Last of the checks, so a range or length
/// fault on the same call answers its own code.
fn batch_overlap_pairs(func: &FuncDef) -> Vec<(&'static str, String, String, String, String)> {
    let mut pairs = Vec::new();
    for o in &func.outputs {
        let test = if o.param_type == ParamType::Real { "overlapsPartly" } else { "overlaps" };
        for i in &func.inputs {
            pairs.push((test, o.name.clone(), format!("{}F64", i.name), output_label(func, &o.name), input_label(func, &i.name)));
        }
    }
    for (k, a) in func.outputs.iter().enumerate() {
        for b in &func.outputs[k + 1..] {
            pairs.push(("overlaps", a.name.clone(), b.name.clone(), output_label(func, &a.name), output_label(func, &b.name)));
        }
    }
    pairs
}

/// The body tier, or with `private` the declared `<n>Private` variant (no
/// validation prologue, extra parameters).
fn gen_impl(func: &FuncDef, private: bool, svc: &Services) -> String {
    let names = ts_names(&func.name);
    let name = if private { format!("{}Private", names.module) } else { names.body.clone() };
    let raw = if private { &func.private_body } else { &func.body };
    let (folded, pool) = if private { (cleaned(raw, svc.registry), None) } else { cleaned_pooling(raw, svc.registry, &names.module) };
    let body: &[Statement] = &folded;
    let mut ctx = TsCtx::new(svc, body, &func.outputs, true);
    ctx.env.seed_signature(func);
    ctx.windows.set(true);

    let mut out = String::from("\n");
    if let Some(pool) = &pool {
        out.push_str(&pool.slot_decls(body));
        out.push('\n');
    }
    ctx.pool = pool;
    let _ = writeln!(out, "/** @internal */\nexport function {name}(\n  {},\n): RetCode {{", impl_params(func, private).join(",\n  "));
    // Reading every array's length first has V8 check each array's type once, at entry;
    // without it a body that picks its buffers by identity runs BBANDS ~15% slower on Node.
    if compares_arrays(body, &ctx) {
        out.push_str(&array_entry_guard(func));
    }

    for stmt in body {
        if let Statement::CircBuf(CircBuf::Prolog { id, layout, static_size }) = stmt {
            for (arr, t) in circbuf_arrays(id, layout) {
                let ty = ts_scalar_decl(if CType::of_var_type(&t) == CType::Real { CType::RealPtr } else { CType::IntPtr });
                let _ = writeln!(out, "  let {arr}!: {ty};");
            }
            let _ = writeln!(out, "  let {id}_Idx = 0;");
            if super::common::circbuf_bound_is_static(body, id) {
                let _ = writeln!(out, "  let maxIdx_{id} = ({static_size}) - 1;");
            } else {
                let _ = writeln!(out, "  let maxIdx_{id} = 0;");
            }
            continue;
        }
        if let Statement::VarDecl { var_type, name, .. } = stmt {
            let _ = writeln!(out, "  {}", decl_line(name, var_type, &ctx));
        }
    }
    out.push_str(&emit_candle_unpacking(&detect_candle_settings(body)));

    let mut rest = String::new();
    for stmt in body {
        if let Statement::VarDecl { var_type, name, init: Some(init) } = stmt {
            let (init, hoisted) = ctx.hoist(init);
            rest.push_str(&render_hoisted_blocks(&hoisted, 2, &ctx));
            let target = if ctx.address_of_vars.contains(name) {
                format!("{name}.value")
            } else if ctx.double_address_of_vars.contains(name) {
                format!("{name}[0]")
            } else {
                name.clone()
            };
            let _ = writeln!(rest, "  {target} = {};", ctx.value_for(CType::of_var_type(var_type), &init));
        }
    }
    for stmt in body {
        if !matches!(stmt, Statement::VarDecl { .. }) {
            rest.push_str(&ctx.stmt(stmt, 2));
        }
    }

    if !private {
        out.push_str("  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {\n    return RetCode.OUT_OF_RANGE_START_INDEX;\n  }\n");
        out.push_str("  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {\n    return RetCode.OUT_OF_RANGE_END_INDEX;\n  }\n");
        out.push_str(&emit_impl_opt_param_validation(func, svc.enums, &rest));
        if let Some(cond) = shared_output_condition(func) {
            let _ = writeln!(out, "  if ({cond}) {{\n    return RetCode.BAD_PARAM;\n  }}");
        }
    }
    out.push_str(&rest);
    out.push_str("}\n");
    out
}

/// `<n>Positional`'s parameters, each with its type.
pub(crate) fn positional_params(func: &FuncDef) -> Vec<String> {
    let mut params = vec!["startIdx: number".to_string(), "endIdx: number".to_string()];
    for i in &func.inputs {
        params.push(format!("{}: ArrayLike<number>", i.name));
    }
    params.extend(opt_params(func));
    for o in &func.outputs {
        params.push(format!("{}: {}", o.name, array_ts_type(&o.param_type)));
    }
    params.push("core: Core = Core.DEFAULT".to_string());
    params
}

/// Who supplies the output buffers [`positional_checks`] checks.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Buffers {
    /// `<n>Positional`: every buffer is an argument.
    Given,
    /// The public batch call: each output is the caller's `o.<key>` or, when that is
    /// `undefined`, a new array of the length the call writes. A new array cannot be
    /// wrong or overlap anything, so only the caller's are checked.
    Optional,
}

/// The positional tier's argument checks, in Java's order with the type tests
/// first (D13), then each non-`Float64Array` input copied once (D5). The public
/// call runs the same sequence, so both tiers throw the same error for the
/// same arguments.
fn positional_checks(func: &FuncDef, buffers: Buffers) -> String {
    let names = ts_names(&func.name);
    let canonical = &func.name;
    let caller_buffer = |name: &str| -> Option<String> {
        (buffers == Buffers::Optional && func.outputs.iter().any(|o| o.name == name)).then(|| given_buffer(name))
    };

    let mut b = String::new();
    for n in ["startIdx", "endIdx"] {
        b.push_str(&int32_check(canonical, n, n, ""));
    }
    b.push_str(&batch_arg_types(func, canonical));
    let _ = writeln!(
        b,
        "  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {{\n    requireIndexRange('{canonical}', startIdx, endIdx);\n  }}"
    );
    if !func.inputs.is_empty() || !func.outputs.is_empty() {
        let mut lb = opt_args(func);
        lb.push("core".to_string());
        let lookback = format!("{}({})", names.lookback_positional, lb.join(", "));
        if let Some(reject) = param_range_rejection(func, canonical) {
            let _ = writeln!(b, "  const guardLookback = {lookback};\n  if (guardLookback < 0) {{\n    throw {reject};\n  }}");
            b.push_str("  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;\n");
        } else {
            let _ = writeln!(b, "  const guardStart = clampedStart('{canonical}', startIdx, {lookback});");
        }
        if !func.inputs.is_empty() {
            b.push_str("  const guardInLen = endIdx + 1;\n");
        }
        if !func.outputs.is_empty() {
            b.push_str("  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;\n");
        }
        for i in &func.inputs {
            let _ = writeln!(
                b,
                "  if ({}) {{\n    requireLength('{canonical}', '{}', {}, guardInLen);\n  }}",
                short_series(&i.name, "guardInLen"),
                input_label(func, &i.name),
                i.name
            );
        }
        for o in &func.outputs {
            let ty = array_ts_type(&o.param_type);
            let label = output_label(func, &o.name);
            let (given, guard) = match caller_buffer(&o.name) {
                None => (o.name.clone(), String::new()),
                Some(given) => (given.clone(), format!("{given} !== undefined && ")),
            };
            let _ = writeln!(
                b,
                "  if ({guard}!({given} instanceof {ty} && {given}.length >= guardOutLen && {given}.length > 0 && Number.isInteger({given}.length))) {{\n    requireOutput('{canonical}', '{label}', {given}, guardOutLen, {ty});\n  }}"
            );
        }
        if buffers == Buffers::Optional {
            // Never empty: the body only ever sees buffers the positional tier accepts.
            for o in &func.outputs {
                let given = caller_buffer(&o.name).expect("an output");
                let _ = writeln!(
                    b,
                    "  const {} = {given} === undefined ? new {}(guardOutLen === 0 ? 1 : guardOutLen) : {given};",
                    o.name,
                    array_ts_type(&o.param_type)
                );
            }
        }
    }
    assert!(func.inputs.len() <= INPUT_SLOTS, "{}: more inputs than runtime/scratch.ts has slots", func.name);
    for (k, i) in func.inputs.iter().enumerate() {
        match buffers {
            Buffers::Given => {
                let _ = writeln!(b, "  const {0}F64 = float64({0});", i.name);
            }
            // The short copy is a loop here, not in a shared helper: a loop every function
            // runs sees every kind of array and its element loads stop being specialised.
            // `inputSlot` is called only for an Array, or it takes the body's place in the
            // caller's inlining budget for typed-array callers too.
            Buffers::Optional => {
                let _ = writeln!(
                    b,
                    "  const {0}Slot = Array.isArray({0}) ? inputSlot({k}, {0}, endIdx + 1) : null;\n  const {0}F64 = {0}Slot === null ? float64({0}) : {0}Slot;\n  if ({0}Slot !== null && endIdx < INPUT_LOOP_BARS) {{\n    for (let i = 0; i <= endIdx; i++) {{\n      {0}Slot[i] = {0}[i];\n    }}\n  }}",
                    i.name
                );
            }
        }
    }
    b.push_str(&overlap_checks(func, buffers));
    b
}

/// [`batch_overlap_pairs`]' rejections, and the arrays the body reads its inputs from.
fn overlap_checks(func: &FuncDef, buffers: Buffers) -> String {
    let canonical = &func.name;
    let caller_buffer = |name: &str| -> Option<String> {
        (buffers == Buffers::Optional && func.outputs.iter().any(|o| o.name == name)).then(|| given_buffer(name))
    };
    let mut b = String::new();
    for i in &func.inputs {
        let body = body_input(func, &i.name);
        if body != format!("{}F64", i.name) {
            let _ = writeln!(b, "  let {body} = {}F64;", i.name);
        }
    }
    for (test, a, b_arr, a_label, b_label) in batch_overlap_pairs(func) {
        let mut cond: Vec<String> = [&a, &b_arr].iter().filter_map(|n| caller_buffer(n)).map(|g| format!("{g} !== undefined")).collect();
        let input = b_arr.strip_suffix("F64").filter(|n| func.inputs.iter().any(|i| &i.name == n));
        // A converted input is the call's own copy: nothing of the caller's shares its memory.
        if let (Buffers::Optional, Some(input)) = (buffers, input) {
            cond.push(format!("{b_arr} === {input}"));
        }
        let throw = format!("throw sharedMemory('{canonical}', '{a_label}', '{b_label}');");
        // The body tells an output in place by identity, so it gets the output as that input.
        if let Some(input) = input.filter(|_| test == "overlapsPartly") {
            cond.push(format!("{a} !== {b_arr} && overlaps({a}, {b_arr})"));
            let _ = writeln!(
                b,
                "  if ({}) {{\n    if ({test}({a}, {b_arr})) {{\n      {throw}\n    }}\n    {} = {a};\n  }}",
                cond.join(" && "),
                body_input(func, input)
            );
        } else {
            cond.push(format!("{test}({a}, {b_arr})"));
            let _ = writeln!(b, "  if ({}) {{\n    {throw}\n  }}", cond.join(" && "));
        }
    }
    b
}

/// The local holding the caller's `o.<key>` for output `name`, read once:
/// a getter could answer each read differently.
fn given_buffer(name: &str) -> String {
    format!("{name}Arg")
}

/// Mirrors `INPUT_SLOTS` of `runtime/scratch.ts`.
const INPUT_SLOTS: usize = 8;

/// The body call after [`positional_checks`], and a throw for its rejection.
fn checked_body_call(func: &FuncDef, buffers: Buffers) -> String {
    let names = ts_names(&func.name);
    let mut b = String::from("  const outBegIdx = new MInteger();\n  const outNBElement = new MInteger();\n");
    let mut args = vec!["core".to_string(), "startIdx".to_string(), "endIdx".to_string()];
    for i in &func.inputs {
        args.push(body_input(func, &i.name));
    }
    args.extend(opt_args(func));
    args.push("outBegIdx".to_string());
    args.push("outNBElement".to_string());
    args.extend(func.outputs.iter().map(|o| o.name.clone()));
    let _ = writeln!(b, "  const retCode = {}({});", names.body, args.join(", "));
    if buffers == Buffers::Optional {
        for (k, i) in func.inputs.iter().enumerate() {
            let _ = writeln!(b, "  returnInput({k}, {0}Slot);", i.name);
        }
    }
    let _ = writeln!(b, "  if (retCode !== RetCode.SUCCESS) {{\n    throw failure('{}', retCode);\n  }}", func.name);
    b
}

/// The positional batch tier: the checks, the body, and a throw for a rejection.
fn gen_public(func: &FuncDef) -> String {
    let names = ts_names(&func.name);
    let params = positional_params(func);
    let mut b = positional_checks(func, Buffers::Given);
    b.push_str(&checked_body_call(func, Buffers::Given));
    b.push_str("  return new OutRange(outBegIdx.value, outNBElement.value);\n");
    format!("\n/** @internal */\nexport function {}(\n  {},\n): OutRange {{\n{b}}}\n", names.positional, params.join(",\n  "))
}

// ---------------------------------------------------------------------------
// The idiomatic API: inputs, then one optional options object
// ---------------------------------------------------------------------------

/// The sentinel an omitted parameter becomes before the positional tier sees it.
fn sentinel(opt: &OptInput) -> &'static str {
    match opt.param_type {
        ParamType::Real => "Core.REAL_DEFAULT",
        _ => "Core.INTEGER_DEFAULT",
    }
}

/// The idiomatic signature's input parameters.
pub(crate) fn api_input_sig(func: &FuncDef) -> Vec<String> {
    api_inputs(func).iter().map(|a| format!("{}: {}", a.name, a.ty)).collect()
}

/// The expression reading each expanded input, in `names` order.
pub fn api_leg_args(func: &FuncDef, names: &[String]) -> Vec<String> {
    let inputs = api_inputs(func);
    let legs: Vec<&(&crate::ir::Input, String)> = inputs.iter().flat_map(|a| &a.legs).collect();
    names
        .iter()
        .map(|n| legs.iter().find(|(i, _)| &i.name == n).unwrap_or_else(|| panic!("{}: no input `{n}`", func.name)).1.clone())
        .collect()
}

/// A price object must exist before its legs are read. When the batch call
/// defaults `endIdx` it reads the first series' length, so it first checks
/// every series present and non-empty, or it would report an index the caller
/// never passed; given an `endIdx`, the positional tier checks in the order
/// every backend shares (the range first). An opener leaves its legs to the
/// positional tier, whose order puts rS2 ahead of an absent leg.
/// Then each parameter (an omitted one as its sentinel) and `core`.
pub(crate) fn api_prologue(func: &FuncDef, entry: &str, batch: bool) -> String {
    let mut s = String::new();
    let inputs = api_inputs(func);
    for a in inputs.iter().filter(|a| a.is_price) {
        if batch {
            let _ = writeln!(s, "  if ({0} == null || typeof {0} !== 'object') {{\n    requireArgument('{entry}', '{0}', {0});\n  }}", a.name);
        } else {
            let _ = writeln!(s, "  requireArgument('{entry}', '{0}', {0});", a.name);
        }
    }
    let _ = writeln!(s, "  const o = {}('{entry}', options);", ts_names(&func.name).options_of);
    if batch && !inputs.is_empty() {
        s.push_str("  if (o.endIdx === undefined) {\n");
        let mut series = |expr: &str| {
            let _ = writeln!(s, "    if ({}) {{\n      requireSeries('{entry}', '{expr}', {expr});\n    }}", short_series(expr, "1"));
        };
        for a in &inputs {
            if a.is_price {
                for (_, expr) in &a.legs {
                    series(expr);
                }
            } else {
                series(&a.name);
            }
        }
        s.push_str("  }\n");
    }
    let decl = if batch { "let" } else { "const" };
    for opt in &func.optional_inputs {
        let _ = writeln!(s, "  {decl} {} = orDefault(o.{}, {});", opt.name, param_key(&opt.name), sentinel(opt));
    }
    let _ = writeln!(s, "  const core = coreOf('{entry}', o.core);");
    s
}

/// The lookback over the prologue's locals.
pub(crate) fn api_lookback_call(func: &FuncDef) -> String {
    let mut args = opt_args(func);
    args.push("core".to_string());
    format!("{}({})", ts_names(&func.name).lookback_positional, args.join(", "))
}

/// Each output buffer: the caller's, or one of `capacity` elements.
pub(crate) fn api_buffers(func: &FuncDef) -> String {
    let mut s = String::new();
    for out in &func.outputs {
        let _ = writeln!(
            s,
            "  const {0} = o.{1} === undefined ? new {2}(capacity) : o.{1};",
            out.name,
            buffer_key(func, out),
            array_ts_type(&out.param_type)
        );
    }
    s
}

/// The result's output keys, each its buffer trimmed to `count`: the buffer
/// itself when `count` fills it.
pub(crate) fn api_result_fields(func: &FuncDef, count: &str) -> Vec<String> {
    func.outputs
        .iter()
        .map(|out| format!("{}: {count} === {o}.length ? {o} : {o}.subarray(0, {count})", result_key(func, out), o = out.name))
        .collect()
}

fn gen_api_types(func: &FuncDef, svc: &Services) -> String {
    let names = ts_names(&func.name);
    assert_unique_keys(func);
    let mut s = String::new();
    let _ = write!(s, "\n{}export interface {} {{\n", super::ts_doc::options_docs(func), names.options_type);
    for opt in &func.optional_inputs {
        s.push_str(&super::ts_doc::member(&super::ts_doc::param_text(func, opt, svc.enums)));
        let _ = writeln!(s, "  {}?: {} | undefined;", param_key(&opt.name), opt_ts_type(opt));
    }
    for (key, ty, text) in [
        ("startIdx", "number", super::ts_doc::START_IDX_KEY),
        ("endIdx", "number", super::ts_doc::END_IDX_KEY),
        ("core", "Core", super::ts_doc::CORE_KEY),
    ] {
        s.push_str(&super::ts_doc::member(text));
        let _ = writeln!(s, "  {key}?: {ty} | undefined;");
    }
    for out in &func.outputs {
        s.push_str(&super::ts_doc::member(&super::ts_doc::buffer_text(func, out)));
        let _ = writeln!(s, "  {}?: {} | undefined;", buffer_key(func, out), public_array_ts_type(&out.param_type));
    }
    s.push_str("}\n");
    s.push_str(&gen_options_of(func));
    let _ = write!(s, "\n{}export interface {} {{\n", super::ts_doc::result_docs(func), names.result_type);
    s.push_str(&super::ts_doc::member(super::ts_doc::BEG_IDX_FIELD));
    s.push_str("  begIdx: number;\n");
    for out in &func.outputs {
        s.push_str(&super::ts_doc::member(&super::ts_doc::result_field_text(func, out)));
        let _ = writeln!(s, "  {}: {};", result_key(func, out), public_array_ts_type(&out.param_type));
    }
    s.push_str("}\n");
    s
}

/// The options check: keep the chain in the interface's order, so the common
/// keys compare first.
fn gen_options_of(func: &FuncDef) -> String {
    let names = ts_names(&func.name);
    let keys = options_keys(func);
    let chain: Vec<String> = keys.iter().map(|k| format!("k !== '{k}'")).collect();
    format!(
        "\n/** @internal */\nexport function {}(funcName: string, options: {t} | undefined): {t} {{\n  if (options === undefined) {{\n    return NO_OPTIONS;\n  }}\n  if (!isPlainOptions(options)) {{\n    throw notPlainOptions(funcName, options);\n  }}\n  for (const k in options) {{\n    if ({}) {{\n      unknownOption(funcName, options, k, '{}');\n    }}\n  }}\n  return options;\n}}\n",
        names.options_of,
        chain.join(" && "),
        keys.join(" "),
        t = names.options_type,
    )
}

fn gen_api_lookback(func: &FuncDef) -> String {
    let names = ts_names(&func.name);
    let entry = format!("{} lookback", func.name);
    let mut args: Vec<String> = func
        .optional_inputs
        .iter()
        .map(|opt| format!("orDefault(o.{}, {})", param_key(&opt.name), sentinel(opt)))
        .collect();
    args.push(format!("coreOf('{entry}', o.core)"));
    format!(
        "\n{}export function {}(options?: {}): number {{\n  const o = {}('{entry}', options);\n  return {}({});\n}}\n",
        super::ts_doc::lookback_docs(func),
        names.lookback,
        names.options_type,
        names.options_of,
        names.lookback_positional,
        args.join(", ")
    )
}

fn gen_api_display_shift(func: &FuncDef) -> String {
    let names = ts_names(&func.name);
    let idx = crate::ir::DISPLAY_SHIFT_INDEX_PARAM;
    let entry = format!("{} displayShift", func.name);
    let mut args: Vec<String> = func
        .optional_inputs
        .iter()
        .map(|opt| format!("orDefault(o.{}, {})", param_key(&opt.name), sentinel(opt)))
        .collect();
    args.push(idx.to_string());
    args.push(format!("coreOf('{entry}', o.core)"));
    format!(
        "\n{}export function {}({idx}: number, options?: {}): number {{\n  const o = {}('{entry}', options);\n  return {}({});\n}}\n",
        super::ts_doc::display_shift_docs(func),
        names.display_shift,
        names.options_type,
        names.options_of,
        names.display_shift_positional,
        args.join(", ")
    )
}

/// The public batch function: options resolved to the positional tier's
/// arguments, the positional tier's checks, each missing buffer allocated, and
/// the values written. Keep the body call here, not through `<n>Positional`:
/// at 100 bars a second check pass, lookback and `OutRange` cost as much as a
/// short body.
fn gen_api_batch(func: &FuncDef, svc: &Services) -> String {
    let names = ts_names(&func.name);
    let in_names: Vec<String> = func.inputs.iter().map(|i| i.name.clone()).collect();
    let legs = api_leg_args(func, &in_names);
    let mut sig = api_input_sig(func);
    sig.push(format!("options?: {}", names.options_type));

    let mut b = api_prologue(func, &func.name, true);
    b.push_str("  let startIdx = orDefault(o.startIdx, 0);\n");
    match legs.first() {
        Some(first) => {
            let _ = writeln!(b, "  let endIdx = o.endIdx === undefined ? {first}.length - 1 : o.endIdx;");
        }
        None => b.push_str("  let endIdx = orDefault(o.endIdx, 0);\n"),
    }
    for (i, leg) in func.inputs.iter().zip(&legs) {
        if leg != &i.name {
            let _ = writeln!(b, "  const {} = {leg};", i.name);
        }
    }
    for out in &func.outputs {
        let _ = writeln!(b, "  const {} = o.{};", given_buffer(&out.name), buffer_key(func, out));
    }
    b.push_str(&positional_checks(func, Buffers::Optional));
    b.push_str(&checked_body_call(func, Buffers::Optional));
    b.push_str("  const count = outNBElement.value;\n");
    let mut fields = vec!["begIdx: outBegIdx.value".to_string()];
    fields.extend(api_result_fields(func, "count"));
    let _ = writeln!(b, "  return {{ {} }};", fields.join(", "));
    format!(
        "\n{}export function {}({}): {} {{\n{b}}}\n",
        super::ts_doc::batch_docs(func, svc.enums, svc.registry),
        names.public,
        sig.join(", "),
        names.result_type,
    )
}

pub(crate) fn render_hoisted_blocks(hoisted: &[(String, VarType, Vec<Statement>)], indent: usize, ctx: &TsCtx) -> String {
    let pad = " ".repeat(indent);
    let mut out = String::new();
    for (temp, vt, body) in hoisted {
        let _ = writeln!(out, "{pad}{}", decl_line(temp, vt, ctx));
        for s in body {
            if let Statement::VarDecl { var_type, name, init } = s {
                match (var_type, init) {
                    (VarType::RealArray(_) | VarType::IntArray(_), _) | (_, None) => {
                        let _ = writeln!(out, "{pad}{}", decl_line(name, var_type, ctx));
                    }
                    (_, Some(init)) => {
                        let (init, inner) = ctx.hoist(init);
                        out.push_str(&render_hoisted_blocks(&inner, indent, ctx));
                        let t = CType::of_var_type(var_type);
                        let ann = if t.is_pointer() { format!(": {}", ts_scalar_decl(t)) } else { String::new() };
                        let _ = writeln!(out, "{pad}let {name}{ann} = {};", ctx.value_for(t, &init));
                    }
                }
            }
        }
        for s in body {
            if !matches!(s, Statement::VarDecl { .. }) {
                out.push_str(&ctx.stmt(s, indent));
            }
        }
    }
    out
}

struct TsStmt<'a> {
    c: &'a TsCtx<'a>,
}

impl TsStmt<'_> {
    fn render_if_tail(&self, then_body: &[Statement], else_body: &[Statement], indent: usize) -> String {
        let pad = " ".repeat(indent);
        let mut out = String::new();
        for s in then_body {
            out.push_str(&self.walk_stmt(s, indent + 2));
        }
        if else_body.is_empty() {
            let _ = writeln!(out, "{pad}}}");
            return out;
        }
        let code_start = else_body.iter().position(|s| !matches!(s, Statement::Comment(_))).unwrap_or(else_body.len());
        if else_body.len() - code_start == 1 && matches!(else_body.get(code_start), Some(Statement::If { .. })) {
            let inner = self.walk_stmt(&else_body[code_start], indent);
            if inner.trim_start().starts_with("if (") {
                for c in &else_body[..code_start] {
                    out.push_str(&self.walk_stmt(c, indent));
                }
                let _ = write!(out, "{pad}}} else ");
                out.push_str(inner.trim_start());
                return out;
            }
        }
        let _ = writeln!(out, "{pad}}} else {{");
        for s in else_body {
            out.push_str(&self.walk_stmt(s, indent + 2));
        }
        let _ = writeln!(out, "{pad}}}");
        out
    }

    /// The scalar type a store into `target` converts to, or `None` for an
    /// `Int32Array` element, whose store truncates by itself.
    fn dest_type(&self, target: &Expr) -> Option<CType> {
        match target {
            Expr::Var(n) if n == "outBegIdx" || n == "outNBElement" => Some(CType::Int32),
            Expr::ArrayAccess(..) | Expr::PointerDeref(_) => match self.c.ty(target) {
                CType::Int32 => None,
                t => Some(t),
            },
            _ => Some(self.c.ty(target)),
        }
    }

    fn store(&self, target: &Expr, value: &Expr) -> String {
        match self.dest_type(target) {
            Some(t) => self.c.value_for(t, value),
            None => self.c.num(value),
        }
    }
}

fn render_forc_part(stmt: &Statement, ctx: &TsCtx) -> String {
    let one = |s: &Statement| ctx.stmt(s, 0).trim().trim_end_matches(';').to_string();
    match stmt {
        Statement::Block { body } => body.iter().map(one).collect::<Vec<_>>().join(", "),
        _ => one(stmt),
    }
}

fn render_assign_target(expr: &Expr, ctx: &TsCtx) -> String {
    match expr {
        Expr::Var(name) if name == "outBegIdx" || name == "outNBElement" => format!("{name}.value"),
        Expr::Var(name) => {
            if ctx.address_of_vars.contains(name) {
                format!("{name}.value")
            } else if ctx.double_address_of_vars.contains(name) {
                format!("{name}[0]")
            } else {
                name.clone()
            }
        }
        _ => ctx.expr(expr),
    }
}

fn render_return_expr(expr: &Expr, ctx: &TsCtx) -> String {
    if let Expr::Var(name) = expr {
        let mapped = match name.as_str() {
            "SUCCESS" => Some("RetCode.SUCCESS"),
            "BadParam" => Some("RetCode.BAD_PARAM"),
            "InsufficientHistory" => Some("RetCode.INSUFFICIENT_HISTORY"),
            "OutOfRangeEndIndex" => Some("RetCode.OUT_OF_RANGE_END_INDEX"),
            "OutOfRangeStartIndex" => Some("RetCode.OUT_OF_RANGE_START_INDEX"),
            _ => None,
        };
        if let Some(m) = mapped {
            return m.to_string();
        }
    }
    ctx.value_for(ctx.ret, expr)
}

impl StatementEmitter for TsStmt<'_> {
    fn comment(&self, lines: &[String], indent: usize) -> String {
        super::stmt_walk::block_comment(lines, indent)
    }

    fn circ_buf(&self, op: &CircBuf, indent: usize) -> String {
        let pad = " ".repeat(indent);
        match op {
            CircBuf::Prolog { .. } => String::new(),
            CircBuf::Destroy { id, layout } => {
                let Some(pool) = self.c.pool.as_ref() else { return String::new() };
                // Only a ring from the slot or its size is exactly the slot's size. Test the array, not
                // `maxIdx`: a read here keeps `maxIdx` live through the body's loops.
                let arrays = circbuf_arrays(id, layout);
                let mut s = format!("{pad}if ({}.length === {}) {{\n", arrays[0].0, pool.rings[id]);
                for (arr, _) in arrays {
                    let _ = writeln!(s, "{pad}  {} = {arr};", pool.slot(&arr));
                }
                let _ = writeln!(s, "{pad}}}");
                s
            }
            CircBuf::Next { id } => {
                format!("{pad}{id}_Idx++;\n{pad}if ({id}_Idx > maxIdx_{id}) {{\n{pad}  {id}_Idx = 0;\n{pad}}}\n")
            }
            CircBuf::Init { id, layout, size } => {
                let sz = self.c.value_for(CType::Int32, size);
                let mut s = format!("{pad}if ({sz} < 1) {{\n{pad}  return RetCode.INTERNAL_ERROR;\n{pad}}}\n");
                for (arr, t) in circbuf_arrays(id, layout) {
                    let ctor = circbuf_ctor(&t);
                    match self.c.pool.as_ref().and_then(|p| p.rings.get(id).map(|cap| (*cap, p.slot(&arr)))) {
                        // A ring above the slot's size leaves the slot alone, so the next small call still finds it.
                        Some((cap, slot)) => {
                            let _ = writeln!(
                                s,
                                "{pad}if ({sz} <= {cap}) {{\n{pad}  {arr} = {slot} ?? new {ctor}({cap});\n{pad}  {slot} = null;\n{pad}}} else {{\n{pad}  {arr} = new {ctor}({sz});\n{pad}}}"
                            );
                            s.push_str(&ring_guard(&arr, &sz, &pad));
                        }
                        None => {
                            let _ = writeln!(s, "{pad}{arr} = new {ctor}({sz});");
                        }
                    }
                }
                let _ = writeln!(s, "{pad}maxIdx_{id} = {sz} - 1;");
                let _ = writeln!(s, "{pad}{id}_Idx = 0;");
                s
            }
            CircBuf::InitLocalOnly { id, layout } => {
                let mut s = String::new();
                for (arr, t) in circbuf_arrays(id, layout) {
                    let ctor = circbuf_ctor(&t);
                    let sz = format!("maxIdx_{id} + 1");
                    match self.c.pool.as_ref().filter(|p| p.rings.contains_key(id)).map(|p| p.slot(&arr)) {
                        Some(slot) => {
                            let _ = writeln!(s, "{pad}{arr} = {slot} ?? new {ctor}({sz});\n{pad}{slot} = null;");
                            s.push_str(&ring_guard(&arr, &sz, &pad));
                        }
                        None => {
                            let _ = writeln!(s, "{pad}{arr} = new {ctor}({sz});");
                        }
                    }
                }
                s
            }
        }
    }

    fn var_decl(&self, var_type: &VarType, name: &str, init: &Option<Expr>, indent: usize) -> String {
        let pad = " ".repeat(indent);
        let Some(init) = init else {
            return format!("{pad}{}\n", decl_line(name, var_type, self.c));
        };
        if matches!(var_type, VarType::RealArray(_) | VarType::IntArray(_)) {
            return format!("{pad}{}\n", decl_line(name, var_type, self.c));
        }
        let (init, hoisted) = self.c.hoist(init);
        let mut out = render_hoisted_blocks(&hoisted, indent, self.c);
        let init = match self.c.take_fma_sites(None, &init) {
            Some((rest, sites)) => {
                out.push_str(&self.c.fma_blocks(&sites, None, indent));
                rest
            }
            None => init,
        };
        let t = CType::of_var_type(var_type);
        let ann = match var_type {
            VarType::RetCodeType => ": RetCode".to_string(),
            _ if t.is_pointer() => format!(": {}", ts_scalar_decl(t)),
            _ => String::new(),
        };
        let _ = writeln!(out, "{pad}let {name}{ann} = {};", self.c.value_for(t, &init));
        out
    }

    fn assign(&self, target: &Expr, value: &Expr, compound: bool, indent: usize) -> String {
        let pad = " ".repeat(indent);
        let c = self.c;
        if let (Expr::Var(x), Expr::FuncCall(fname, cargs), Some(pool)) = (target, value, &c.pool) {
            if let (Some(ctor), Some(StdlibFn::Malloc), [size]) = (pool.temps.get(x), StdlibFn::from_name(fname), cargs.as_slice()) {
                let take = if *ctor == "Int32Array" { "scratchI32" } else { "scratchF64" };
                let (n, hoisted) = c.hoist(&strip_sizeof(size));
                let mut out = render_hoisted_blocks(&hoisted, indent, c);
                let (slot, n) = (pool.slot(x), c.value_for(CType::Int32, &n));
                let _ = write!(out, "{pad}{x} = {take}({slot}, {n});\n{pad}{slot} = null;\n");
                return out;
            }
        }
        if let Expr::FuncCall(fname, cargs) = value {
            if c.svc.registry.contains(fname) {
                if let Some(block) = render_cross_indicator_call(fname, cargs, indent, c) {
                    let t = render_assign_target(target, c);
                    return format!("{block}{pad}{t} = RetCode.SUCCESS;\n");
                }
            }
        }
        let (new_value, hoisted) = c.hoist(value);
        let new_value = if fma::EMIT_FMA { fma::canonicalize_accumulator_add(target, &new_value) } else { new_value };
        let mut out = render_hoisted_blocks(&hoisted, indent, c);
        if !compound {
            if let Some((rest, sites)) = c.take_fma_sites(Some(target), &new_value) {
                let last = &sites[sites.len() - 1].temp;
                if matches!(&rest, Expr::Var(v) if v == last) && self.store(target, &rest) == *last {
                    let t = render_assign_target(target, c);
                    out.push_str(&c.fma_blocks(&sites, Some(&t), indent));
                    return out;
                }
                out.push_str(&c.fma_blocks(&sites, None, indent));
                let t = render_assign_target(target, c);
                let v = self.store(target, &rest);
                let _ = writeln!(out, "{pad}{t} = {v};");
                return out;
            }
        }

        if compound {
            if let (Expr::Var(tname), Expr::BinOp(left, op, right)) = (target, &new_value) {
                if matches!(left.as_ref(), Expr::Var(l) if l == tname) {
                    let tt = c.ty(target);
                    // An int target keeps C's conversion only through the plain form.
                    let expands = tt == CType::Int32
                        && (matches!(op, BinOp::Div | BinOp::Mul) || c.ty(right) == CType::Real);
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
                        _ => "",
                    };
                    if !op_str.is_empty() && !expands {
                        let t = render_assign_target(target, c);
                        let r = c.num(right);
                        let _ = writeln!(out, "{pad}{t} {op_str} {r};");
                        return out;
                    }
                }
            }
        }
        let t = render_assign_target(target, c);
        let v = self.store(target, &new_value);
        let _ = writeln!(out, "{pad}{t} = {v};");
        out
    }

    fn expr_stmt(&self, e: &Expr, indent: usize) -> String {
        let pad = " ".repeat(indent);
        if matches!(e, Expr::Var(_)) {
            return String::new();
        }
        if let (Expr::FuncCall(fname, args), Some(pool)) = (e, &self.c.pool) {
            if let (Some(StdlibFn::Free), [Expr::Var(x)]) = (StdlibFn::from_name(fname), args.as_slice()) {
                assert!(pool.temps.contains_key(x), "free({x}) of an unpooled buffer survived the cleanup");
                let slot = pool.slot(x);
                return format!("{pad}{slot} = keepScratch({slot}, {x});\n");
            }
        }
        if let Expr::FuncCall(fname, args) = e {
            if let Some(helper) = self.c.svc.helpers.get(fname) {
                if let Some(inlined) = try_inline_expr(helper, args) {
                    if matches!(inlined, Expr::Var(_)) {
                        return String::new();
                    }
                }
            }
            let rendered = render_func_call(fname, args, self.c);
            if rendered.is_empty() {
                return String::new();
            }
            return format!("{pad}{rendered};\n");
        }
        String::new()
    }

    fn while_loop(&self, condition: &Expr, body: &[Statement], indent: usize) -> String {
        if let Some(out) = self.windowed(None, condition, body, None, indent) {
            return out;
        }
        let pad = " ".repeat(indent);
        let (cond, hoisted) = self.c.hoist(condition);
        let mut out = render_hoisted_blocks(&hoisted, indent, self.c);
        let _ = writeln!(out, "{pad}while ({}) {{", self.c.cond(&cond));
        self.c.in_loop(|| {
            for s in body {
                out.push_str(&self.walk_stmt(s, indent + 2));
            }
        });
        let _ = writeln!(out, "{pad}}}");
        out
    }

    fn do_while(&self, condition: &Expr, body: &[Statement], indent: usize) -> String {
        let pad = " ".repeat(indent);
        let (cond, hoisted) = self.c.hoist(condition);
        let mut out = format!("{pad}do {{\n");
        self.c.in_loop(|| {
            for s in body {
                out.push_str(&self.walk_stmt(s, indent + 2));
            }
        });
        out.push_str(&render_hoisted_blocks(&hoisted, indent + 2, self.c));
        let _ = writeln!(out, "{pad}}} while ({});", self.c.cond(&cond));
        out
    }

    fn if_stmt(
        &self,
        condition: &Expr,
        then_body: &[Statement],
        else_body: &[Statement],
        cond_comments: &[Option<Vec<String>>],
        indent: usize,
    ) -> String {
        let (condition, _) = super::builtins::strip_unlikely(condition);
        let pad = " ".repeat(indent);
        let c = self.c;
        if contains_alloc_err_return(then_body) {
            return String::new();
        }
        if cond_comments.is_empty() {
            if let Some(step) = c.fma_sets().and_then(|s| super::select_rule::admitted_step(condition, then_body, else_body, s)) {
                let [(_, below), (_, above)] = super::select_rule::signed_arms(&step);
                let (acc, lhs, rhs) = (c.num(&Expr::Var(step.acc.to_string())), c.num(step.a), c.num(step.b));
                return format!(
                    "{pad}orderStepPick[0] = -0.0;\n{pad}orderStepPick[1] = {};\n{pad}orderStepPick[2] = {};\n{pad}{acc} = {acc} + orderStepPick[+({lhs} < {rhs}) | (+({rhs} < {lhs}) << 1)];\n",
                    c.num(&below),
                    c.num(&above),
                );
            }
        }
        // V8 keeps a branch here, which mispredicts on every bar of an unordered
        // series; a boolean to number is a setcc. Integer only: a real counter
        // would turn -0 into +0.
        if let Some(var) = counted_increment(then_body, else_body) {
            if cond_comments.is_empty() && !has_side_effect(condition) && c.ty(&Expr::Var(var.clone())) == CType::Int32 {
                let (new_condition, hoisted) = c.hoist(condition);
                let mut out = render_hoisted_blocks(&hoisted, indent, c);
                let _ = writeln!(out, "{pad}{} += +({});", c.num(&Expr::Var(var)), c.cond(&new_condition));
                return out;
            }
        }
        if let Expr::BinOp(left, BinOp::And, right) = condition {
            if expr_directly_contains_candle_call(left) && expr_directly_contains_candle_call(right) {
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
        if !cond_comments.is_empty() {
            let counter0 = c.counter().get();
            let (new_condition, hoisted) = c.hoist(condition);
            let operand = |o: &Expr, op: &BinOp, is_right: bool| c.operand(o, op, is_right);
            let wraps = |o: &Expr, op: &BinOp, is_right: bool| {
                let (cp, pp) = (expr_prec(o), binop_prec(op));
                cp < pp || (cp == pp && is_right)
            };
            let flat = c.cond(&new_condition);
            if let Some(cond_text) = super::stmt_walk::render_cond_tree(
                &new_condition,
                cond_comments,
                &super::stmt_walk::CondHooks { operand: &operand, wraps: &wraps },
                &flat,
                &" ".repeat(indent + 4),
                ")",
                true,
            ) {
                let mut out = render_hoisted_blocks(&hoisted, indent, c);
                let _ = write!(out, "{pad}if (");
                out.push_str(&cond_text);
                let _ = writeln!(out, "{pad}{{");
                out.push_str(&self.render_if_tail(then_body, else_body, indent));
                return out;
            }
            c.counter().set(counter0);
        }
        let (new_condition, hoisted) = c.hoist(condition);
        let mut out = render_hoisted_blocks(&hoisted, indent, c);
        let _ = writeln!(out, "{pad}if ({}) {{", c.cond(&new_condition));
        out.push_str(&self.render_if_tail(then_body, else_body, indent));
        out
    }

    fn return_stmt(&self, value: &Option<Expr>, indent: usize) -> String {
        let pad = " ".repeat(indent);
        if let Some(Expr::FuncCall(fname, cargs)) = value {
            if self.c.svc.registry.contains(fname) {
                if let Some(block) = render_cross_indicator_call(fname, cargs, indent, self.c) {
                    return format!("{block}{pad}return RetCode.SUCCESS;\n");
                }
            }
        }
        match value {
            Some(e) => format!("{pad}return {};\n", render_return_expr(e, self.c)),
            None => format!("{pad}return;\n"),
        }
    }

    fn for_loop(&self, var: &str, count: &Expr, body: &[Statement], indent: usize) -> String {
        let pad = " ".repeat(indent);
        let mut out = format!("{pad}for ({var} = {}; {var} > 0; {var}--) {{\n", self.c.value_for(CType::Int32, count));
        self.c.in_loop(|| {
            for s in body {
                out.push_str(&self.walk_stmt(s, indent + 2));
            }
        });
        let _ = writeln!(out, "{pad}}}");
        out
    }

    fn for_c(&self, init: &Statement, condition: &Expr, update: &Statement, body: &[Statement], indent: usize) -> String {
        if let Some(out) = self.windowed(Some(init), condition, body, Some(update), indent) {
            return out;
        }
        let pad = " ".repeat(indent);
        self.c.in_for_header.set(true);
        let init_str = render_forc_part(init, self.c);
        let update_str = render_forc_part(update, self.c);
        self.c.in_for_header.set(false);
        let (cond, hoisted) = self.c.hoist(condition);
        let mut out = render_hoisted_blocks(&hoisted, indent, self.c);
        let _ = writeln!(out, "{pad}for ({}; {}; {}) {{", init_str.trim(), self.c.cond(&cond), update_str.trim());
        self.c.in_loop(|| {
            for s in body {
                out.push_str(&self.walk_stmt(s, indent + 2));
            }
        });
        let _ = writeln!(out, "{pad}}}");
        out
    }

    fn switch(&self, expr: &Expr, cases: &[(String, Vec<Statement>)], default: &[Statement], indent: usize) -> String {
        let pad = " ".repeat(indent);
        let (e, hoisted) = self.c.hoist(expr);
        let mut out = render_hoisted_blocks(&hoisted, indent, self.c);
        let _ = writeln!(out, "{pad}switch ({}) {{", self.c.num(&e));
        // Each case is its own block: JS scopes a `let` to the whole switch.
        for (label, body) in cases {
            let _ = writeln!(out, "{pad}  case {}: {{", render_switch_label(label, self.c.svc.enums));
            for s in body {
                out.push_str(&self.walk_stmt(s, indent + 4));
            }
            let _ = writeln!(out, "{pad}    break;\n{pad}  }}");
        }
        if !default.is_empty() {
            let _ = writeln!(out, "{pad}  default: {{");
            for s in default {
                out.push_str(&self.walk_stmt(s, indent + 4));
            }
            let _ = writeln!(out, "{pad}    break;\n{pad}  }}");
        }
        let _ = writeln!(out, "{pad}}}");
        out
    }
}

fn circbuf_ctor(t: &VarType) -> &'static str {
    if matches!(t, VarType::Integer | VarType::Index) {
        "Int32Array"
    } else {
        "Float64Array"
    }
}

pub(crate) fn render_switch_label(label: &str, enums: &HashMap<String, EnumDef>) -> String {
    match lookup_variant(label, enums) {
        Some((def, variant)) => def.member_path(&variant.name, Lang::Ts),
        None => label.to_string(),
    }
}

/// The literal spelling: shortest round-trip text (H13).
pub(crate) fn ts_literal(f: f64) -> String {
    let s = format!("{f:?}");
    assert!(s.parse::<f64>().is_ok_and(|v| v.to_bits() == f.to_bits()), "literal {f} does not round-trip as {s}");
    s
}

struct TsExpr<'a> {
    c: &'a TsCtx<'a>,
}

impl ExprEmitter for TsExpr<'_> {
    fn literal(&self, f: f64) -> String {
        ts_literal(f)
    }

    fn var(&self, name: &str) -> String {
        let mapped = match name {
            "BAD_PARAM" => "RetCode.BAD_PARAM".to_string(),
            "SUCCESS" => "RetCode.SUCCESS".to_string(),
            "ALLOC_ERR" => "RetCode.ALLOC_ERR".to_string(),
            "INTERNAL_ERROR" => "RetCode.INTERNAL_ERROR".to_string(),
            _ => self.c.matype_map.get(name).cloned().unwrap_or_else(|| name.to_string()),
        };
        if self.c.raw_refs.get() {
            mapped
        } else if self.c.address_of_vars.contains(name) {
            format!("{mapped}.value")
        } else if self.c.double_address_of_vars.contains(name) {
            format!("{mapped}[0]")
        } else {
            mapped
        }
    }

    fn array_access(&self, name: &str, idx: &Expr) -> String {
        format!("{name}[{}]", self.c.num(idx))
    }

    fn binop(&self, left: &Expr, op: &BinOp, right: &Expr) -> String {
        let c = self.c;
        if fma::EMIT_FMA {
            if let Some(fs) = c.fma_sets() {
                if let Some((a, b, cc)) = fma::fuse_inexact_operands(left, op, right, &fs.view()) {
                    return format!("fma({}, {}, {})", c.num(a), c.num(b), c.num(cc));
                }
            }
        }
        if matches!(op, BinOp::Eq | BinOp::NotEq) && c.ty(left).is_pointer() {
            let same = same_start(&c.expr(left), &c.expr(right));
            return if matches!(op, BinOp::Eq) { same } else { format!("!{same}") };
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
            BinOp::Eq => "===",
            BinOp::NotEq => "!==",
            BinOp::And => "&&",
            BinOp::Or => "||",
            BinOp::BitwiseOr => "|",
            BinOp::BitwiseXor => "^",
            BinOp::BitwiseAnd => "&",
            BinOp::Shr => ">>",
            BinOp::Shl => "<<",
        };
        // `===` over a Bool and a number compares the number with 0 or 1.
        let eq_mixed = matches!(op, BinOp::Eq | BinOp::NotEq) && (c.ty(left) == CType::Bool) != (c.ty(right) == CType::Bool);
        let side = |e: &Expr, is_right: bool| {
            if eq_mixed && c.ty(e) == CType::Bool {
                c.num(e)
            } else {
                c.operand(e, op, is_right)
            }
        };
        let text = format!("{} {op_str} {}", side(left, false), side(right, true));
        match c.env.int_fix(&Expr::BinOp(Box::new(left.clone()), op.clone(), Box::new(right.clone()))) {
            Some(IntFix::TruncDiv | IntFix::TruncMod | IntFix::WrapMul) => format!("(({text}) | 0)"),
            _ => text,
        }
    }

    fn cast(&self, var_type: &VarType, inner: &Expr) -> String {
        let c = self.c;
        let it = c.ty(inner);
        let atomic = |s: String| if expr_prec(inner) < ATOMIC_PREC { format!("({s})") } else { s };
        match var_type {
            VarType::Integer | VarType::Index if it == CType::Real => {
                let s = c.expr(inner);
                let s = if expr_prec(inner) <= binop_prec(&BinOp::BitwiseOr) { format!("({s})") } else { s };
                format!("({s} | 0)")
            }
            _ if it == CType::Bool => c.num(inner),
            _ => atomic(c.expr(inner)),
        }
    }

    fn not(&self, inner: &Expr) -> String {
        let s = self.c.cond(inner);
        if self.c.ty(inner) != CType::Bool || expr_prec(inner) < ATOMIC_PREC {
            format!("!({s})")
        } else {
            format!("!{s}")
        }
    }

    fn neg(&self, inner: &Expr) -> String {
        let t = self.c.ty(inner).numeric();
        let s = self.c.num(inner);
        let bare = match inner {
            Expr::Var(_) | Expr::ArrayAccess(..) | Expr::FuncCall(..) => true,
            Expr::Literal(f) => f.is_sign_positive(),
            Expr::IntLiteral(i) => *i >= 0,
            _ => false,
        };
        let negated = if bare && !s.starts_with('-') { format!("-{s}") } else { format!("-({s})") };
        if t == CType::Int32 {
            format!("({negated} | 0)")
        } else {
            negated
        }
    }

    fn bitwise_not(&self, inner: &Expr) -> String {
        let s = self.c.num(inner);
        if expr_prec(inner) < ATOMIC_PREC {
            format!("~({s})")
        } else {
            format!("~{s}")
        }
    }

    fn func_call(&self, name: &str, args: &[Expr]) -> String {
        render_func_call(name, args, self.c)
    }

    fn pointer_deref(&self, name: &str) -> String {
        if self.c.double_address_of_vars.contains(name) {
            format!("{name}[0]")
        } else {
            format!("{name}.value")
        }
    }

    fn address_of(&self, inner: &Expr) -> String {
        let prev = self.c.raw_refs.replace(true);
        let s = self.c.expr(inner);
        self.c.raw_refs.set(prev);
        s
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
        let c = self.c;
        match bool_ternary_collapse(then_expr, else_expr) {
            Some(BoolTernaryCollapse::Cond) => return c.cond(cond),
            Some(BoolTernaryCollapse::Negated) => return format!("!({})", c.cond(cond)),
            None => {}
        }
        let whole = c.ty(&Expr::Ternary(Box::new(cond.clone()), Box::new(then_expr.clone()), Box::new(else_expr.clone())));
        let branch = |e: &Expr| {
            let s = if whole == CType::Bool || whole.is_pointer() { c.expr(e) } else { c.num(e) };
            if matches!(e, Expr::Ternary(..)) {
                format!("({s})")
            } else {
                s
            }
        };
        let cs = c.cond(cond);
        let cs = if matches!(cond, Expr::BinOp(..) | Expr::Ternary(..)) && c.ty(cond) == CType::Bool { format!("({cs})") } else { cs };
        format!("{cs} ? {} : {}", branch(then_expr), branch(else_expr))
    }
}

/// `count` of a `memcpy`-family call as an element count: `n * sizeof(T)` is `n`.
pub(crate) fn strip_sizeof(e: &Expr) -> Expr {
    let is_sizeof = |x: &Expr| matches!(x, Expr::FuncCall(n, _) if n == "sizeof");
    match e {
        Expr::BinOp(l, BinOp::Mul, r) if is_sizeof(r) => strip_sizeof(l),
        Expr::BinOp(l, BinOp::Mul, r) if is_sizeof(l) => strip_sizeof(r),
        Expr::Cast(_, inner) if matches!(inner.as_ref(), Expr::BinOp(_, BinOp::Mul, _)) => strip_sizeof(inner),
        _ if is_sizeof(e) => Expr::IntLiteral(1),
        _ => e.clone(),
    }
}

/// `(array, offset)` of a `memcpy`-family pointer argument.
fn decompose_array_ref(expr: &Expr, ctx: &TsCtx) -> (String, String) {
    match expr {
        Expr::AddressOf(inner) => match inner.as_ref() {
            Expr::ArrayAccess(name, off) => (name.clone(), ctx.num(off)),
            _ => panic!("TS: address of a non-element in a copy: {expr:?}"),
        },
        Expr::Var(name) => (name.clone(), "0".to_string()),
        _ => panic!("TS: unsupported copy operand: {expr:?}"),
    }
}

fn plus(off: &str, count: &str, count_expr: &Expr) -> String {
    if off == "0" {
        count.to_string()
    } else if expr_prec(count_expr) < ATOMIC_PREC {
        format!("{off} + ({count})")
    } else {
        format!("{off} + {count}")
    }
}

/// The candle helpers rendered inline, as Java does; term for term
/// `ta_utility.h`'s macros.
fn try_render_candle_ternary(fname: &str, args: &[Expr], ctx: &TsCtx) -> Option<String> {
    let r = |e: &Expr| ctx.num(e);
    match fname {
        "ta_candlerange" if args.len() == 5 => {
            let (rt, open, high, low, close) = (r(&args[0]), r(&args[1]), r(&args[2]), r(&args[3]), r(&args[4]));
            Some(format!(
                "(({rt} === 0) ? (Math.abs({close} - {open})) \
                 : (({rt} === 1) ? ({high} - {low}) \
                 : (({rt} === 2) ? (({high} - ((({close}) >= ({open})) ? ({close}) : ({open}))) \
                 + (((({close}) >= ({open})) ? ({open}) : ({close})) - {low})) \
                 : 0.0)))"
            ))
        }
        "ta_candleaverage" if args.len() == 8 => {
            let (rt, avg_period, factor, sum) = (r(&args[0]), r(&args[1]), r(&args[2]), r(&args[3]));
            let cr_args: Vec<Expr> = std::iter::once(args[0].clone()).chain(args[4..8].iter().cloned()).collect();
            let candlerange = try_render_candle_ternary("ta_candlerange", &cr_args, ctx)?;
            Some(format!(
                "(({factor} * ((({avg_period} !== 0) \
                 ? ({sum} / {avg_period}) : {candlerange}) \
                 / (({rt} === 2) ? 2.0 : 1.0))))"
            ))
        }
        _ => None,
    }
}

/// The C `max`/`min` macro: `((a) > (b)) ? (a) : (b)`, operands in C's order.
/// `Math.max`/`Math.min` differ from it on NaN and on signed zeros (H7).
fn select_macro(op: &str, args: &[Expr], ctx: &TsCtx) -> String {
    let [a, b] = args else { panic!("max/min takes two arguments") };
    for x in [a, b] {
        assert!(!has_side_effect(x), "TS: max/min would evaluate a side effect twice: {x:?}");
    }
    let wrap = |e: &Expr| {
        let s = ctx.num(e);
        if expr_prec(e) < ATOMIC_PREC {
            format!("({s})")
        } else {
            s
        }
    };
    let (a, b) = (wrap(a), wrap(b));
    format!("({a} {op} {b} ? {a} : {b})")
}

/// The variable an `if` with no `else` adds one to and does nothing else with.
fn counted_increment(then_body: &[Statement], else_body: &[Statement]) -> Option<String> {
    if !else_body.is_empty() {
        return None;
    }
    let [s] = then_body else { return None };
    match s {
        Statement::Expr(Expr::PostIncrement(v) | Expr::PreIncrement(v)) => match v.as_ref() {
            Expr::Var(n) => Some(n.clone()),
            _ => None,
        },
        Statement::Assign { target: Expr::Var(n), value: Expr::BinOp(l, BinOp::Add, r), .. }
            if matches!(l.as_ref(), Expr::Var(m) if m == n) && matches!(r.as_ref(), Expr::IntLiteral(1)) =>
        {
            Some(n.clone())
        }
        _ => None,
    }
}

fn has_side_effect(e: &Expr) -> bool {
    match e {
        Expr::PostIncrement(_) | Expr::PostDecrement(_) | Expr::PreIncrement(_) | Expr::PreDecrement(_) => true,
        Expr::BinOp(l, _, r) => has_side_effect(l) || has_side_effect(r),
        Expr::Cast(_, i) | Expr::Not(i) | Expr::Neg(i) | Expr::BitwiseNot(i) | Expr::AddressOf(i) | Expr::ArrayAccess(_, i) => {
            has_side_effect(i)
        }
        Expr::Ternary(a, b, c) => has_side_effect(a) || has_side_effect(b) || has_side_effect(c),
        Expr::FuncCall(_, args) => args.iter().any(has_side_effect),
        Expr::Literal(_) | Expr::IntLiteral(_) | Expr::Var(_) | Expr::PointerDeref(_) => false,
    }
}

#[allow(clippy::too_many_lines)]
fn render_func_call(fname: &str, args: &[Expr], ctx: &TsCtx) -> String {
    assert!(!super::eager_select::is_pseudo_call(fname), "{fname} is rendered by C and Rust only");
    let svc = ctx.svc;
    if let Some(helper) = svc.helpers.get(fname) {
        if let Some(inlined) = ctx.env.inline_helper(helper, args) {
            return wrap_inlined(ctx.expr(&inlined), &inlined);
        }
    }
    if let Some(t) = try_render_candle_ternary(fname, args, ctx) {
        return t;
    }
    if let Some(b) = SpecialBuiltin::from_name(fname) {
        let r = |e: &Expr| ctx.num(e);
        return match b {
            SpecialBuiltin::Unlikely => {
                let [c] = args else { panic!("UNLIKELY takes one condition") };
                format!("({})", ctx.expr(c))
            }
            SpecialBuiltin::EmaVariation => "core.emaVariationSetting".to_string(),
            SpecialBuiltin::UnstablePeriod | SpecialBuiltin::UnstableAuto => {
                let Some(Expr::Var(id)) = args.first() else { panic!("an unstable-period read takes an id and a count") };
                let variant = unst_variant_name(id);
                let counts = super::builtins::unstable_level_counts(args).expect("an unstable-period read takes an id and a count");
                let counts: Vec<String> = counts.iter().map(|e| ctx.value_for(CType::Int32, e)).collect();
                let read = |c: &[String]| format!("core.unstableCount(FuncUnstId.{variant}, {})", c.join(", "));
                if matches!(b, SpecialBuiltin::UnstableAuto) {
                    super::builtins::unstable_auto_offset(&counts, false, read)
                } else {
                    read(&counts)
                }
            }
            pred @ (SpecialBuiltin::IsZero | SpecialBuiltin::IsZeroScaled | SpecialBuiltin::IsZeroOrNeg | SpecialBuiltin::IsFinite) => {
                let rendered: Vec<String> = args.iter().map(r).collect();
                ts_predicate_expr(pred, &rendered)
            }
            SpecialBuiltin::ArrayCopy => {
                let [dst, dst_off, src, src_off, count] = args else { panic!("ARRAY_COPY takes five arguments") };
                let (so, n) = (r(src_off), r(count));
                format!("{}.set({}.subarray({so}, ({so}) + ({n})), {})", ctx.expr(dst), ctx.expr(src), r(dst_off))
            }
            SpecialBuiltin::PerToK => format!("(2.0 / ({} + 1.0))", wrap_inlined(r(&args[0]), &args[0])),
        };
    }
    if let Some(mf) = MathFn::from_name(fname) {
        return match mf {
            MathFn::Max => select_macro(">", args, ctx),
            MathFn::Min => select_macro("<", args, ctx),
            _ => {
                let rendered: Vec<String> = args.iter().map(|a| ctx.num(a)).collect();
                format!("Math.{}({})", mf.canonical(), rendered.join(", "))
            }
        };
    }
    if let Some(s) = StdlibFn::from_name(fname) {
        return match s {
            StdlibFn::Sizeof => "1".to_string(),
            StdlibFn::Malloc => {
                let ctor = if find_sizeof_type(&args[0]).as_deref() == Some("int") { "Int32Array" } else { "Float64Array" };
                format!("new {ctor}({})", ctx.value_for(CType::Int32, &strip_sizeof(&args[0])))
            }
            StdlibFn::Free => unreachable!("free() of an unpooled buffer reached the TS renderer"),
            StdlibFn::Memcpy | StdlibFn::Memmove => {
                let (dst, dst_off) = decompose_array_ref(&args[0], ctx);
                let (src, src_off) = decompose_array_ref(&args[1], ctx);
                let count = strip_sizeof(&args[2]);
                let n = ctx.value_for(CType::Int32, &count);
                // `set` copies through a temporary when the two views share a buffer.
                format!("{dst}.set({src}.subarray({src_off}, {}), {dst_off})", plus(&src_off, &n, &count))
            }
            StdlibFn::Memset => {
                assert!(matches!(args[1], Expr::IntLiteral(0)), "TS: memset to a non-zero byte: {args:?}");
                let (arr, off) = decompose_array_ref(&args[0], ctx);
                let count = strip_sizeof(&args[2]);
                let n = ctx.value_for(CType::Int32, &count);
                format!("{arr}.fill(0, {off}, {})", plus(&off, &n, &count))
            }
        };
    }
    render_registry_call(fname, args, ctx)
}

/// A call to another indicator's lookback or private tier, passing `core` on.
fn render_registry_call(fname: &str, args: &[Expr], ctx: &TsCtx) -> String {
    let svc = ctx.svc;
    let Some((key, suffix)) = svc.registry.split_call(fname) else {
        panic!("TS: call to unknown function `{fname}`")
    };
    let sym = note_import(ctx, &key, &svc.registry.resolve_call(fname, Lang::Ts));
    let def = svc.registry.def(&key).unwrap_or_else(|| panic!("TS: no definition for `{key}`"));
    if suffix.as_deref() == Some("lookback") {
        let mut rendered = opt_call_args(def, args, ctx);
        rendered.push("core".to_string());
        return format!("{sym}({})", rendered.join(", "));
    }
    let mut rendered = vec!["core".to_string()];
    rendered.extend(args.iter().map(|a| ctx.value_for(ctx.ty(a), a)));
    format!("{sym}({})", rendered.join(", "))
}

/// Records the import of `sym` and returns the name the call site uses. A
/// local of the same name shadows an import (Java keeps methods and locals
/// apart), so the call then goes through an alias.
pub(crate) fn note_import(ctx: &TsCtx, key: &str, sym: &str) -> String {
    let module = camel_words(&ctx.svc.registry.name_of(key));
    let mut local = sym.to_string();
    while ctx.env.lookup(&local).is_some() {
        local.push('_');
    }
    // A module's own lookback, past a local of the same name, goes through a
    // module-scope alias: a self-import is a cycle Rollup warns about.
    if module != ctx.svc.module || local != sym {
        let entry = if local == sym { sym.to_string() } else { format!("{sym} as {local}") };
        ctx.svc.calls.borrow_mut().entry(module).or_default().insert(entry);
    }
    local
}

/// The optional-parameter arguments of a call, each converted to its slot.
fn opt_call_args(def: &FuncDef, args: &[Expr], ctx: &TsCtx) -> Vec<String> {
    assert_eq!(args.len(), def.optional_inputs.len(), "TS: {} takes {} optional arguments", def.name, def.optional_inputs.len());
    def.optional_inputs.iter().zip(args).map(|(o, a)| opt_arg(o, a, ctx)).collect()
}

pub(crate) fn opt_arg(o: &OptInput, a: &Expr, ctx: &TsCtx) -> String {
    match &o.param_type {
        ParamType::Enum(name) => format!("({} as {name})", ctx.value_for(CType::Int32, a)),
        p => ctx.value_for(CType::of_param(p), a),
    }
}

/// A cross-indicator call to the callee's public tier, whose rejection
/// throws; the out-meta pair binds from the returned range.
fn render_cross_indicator_call(fname: &str, args: &[Expr], indent: usize, ctx: &TsCtx) -> Option<String> {
    let split = cross_call_split(fname, args, ctx.svc.registry)?;
    let pad = " ".repeat(indent);
    let def = ctx.svc.registry.def(fname)?;
    let sym = note_import(ctx, fname, &ctx.svc.registry.resolve_call(fname, Lang::Ts));
    let lead = &args[..split];
    let n_in = def.inputs.len();
    let n_opt = def.optional_inputs.len();
    assert_eq!(lead.len(), 2 + n_in + n_opt, "TS: cross-call to {fname} has {} leading arguments", lead.len());
    let mut call_args: Vec<String> = Vec::new();
    for a in &lead[..2] {
        call_args.push(ctx.value_for(CType::Int32, a));
    }
    for a in &lead[2..2 + n_in] {
        call_args.push(ctx.expr(a));
    }
    for (o, a) in def.optional_inputs.iter().zip(&lead[2 + n_in..]) {
        call_args.push(opt_arg(o, a, ctx));
    }
    for a in &args[split + 2..] {
        call_args.push(ctx.expr(a));
    }
    call_args.push("core".to_string());
    let n = ctx.counter().get();
    ctx.counter().set(n + 1);
    let tmp = format!("_xr{n}");
    let beg = out_meta_target(&args[split], ctx);
    let nb = out_meta_target(&args[split + 1], ctx);
    Some(format!(
        "{pad}const {tmp} = {sym}({});\n{pad}{beg}.value = {tmp}.begIdx;\n{pad}{nb}.value = {tmp}.count;\n",
        call_args.join(", ")
    ))
}

fn out_meta_target(arg: &Expr, ctx: &TsCtx) -> String {
    match arg {
        Expr::AddressOf(inner) => match inner.as_ref() {
            Expr::Var(n) => n.clone(),
            other => ctx.expr(other),
        },
        Expr::Var(n) => n.clone(),
        other => ctx.expr(other),
    }
}

/// The values a function module exports publicly, in barrel order. The
/// `@internal` tiers (`<n>Impl`, `<n>Positional`, `<n>OpenInternal`, ...) are
/// exported from their module but never listed here.
#[must_use]
pub fn public_exports(func: &FuncDef) -> Vec<String> {
    Part::ALL.into_iter().flat_map(|p| part_exports(func, p)).collect()
}

/// The names one part of a function module exports publicly; empty for the
/// stream part of a function without one.
#[must_use]
pub fn part_exports(func: &FuncDef, part: Part) -> Vec<String> {
    let n = ts_names(&func.name);
    match part {
        Part::Shared => vec![n.lookback, n.display_shift],
        Part::Batch => vec![n.public],
        Part::Stream if func.streaming => {
            let mut names = vec![n.open, n.open_and_fill, n.stream_class];
            if func.outputs.len() > 1 {
                names.push(n.out_class);
            }
            names
        }
        Part::Stream => Vec::new(),
    }
}

/// The types a function module exports publicly, for `export type`: all from
/// its [`Part::Shared`].
#[must_use]
pub fn public_type_exports(func: &FuncDef) -> Vec<String> {
    let n = ts_names(&func.name);
    vec![n.options_type, n.result_type]
}

#[allow(clippy::implicit_hasher)]
#[must_use]
pub fn render_statement(
    stmt: &Statement,
    indent: usize,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    env_seed: &[(&str, CType)],
) -> String {
    let calls: CallImports = RefCell::new(BTreeMap::new());
    let svc = Services { enums, registry, helpers, calls: &calls, module: "" };
    let ctx = TsCtx::new(&svc, std::slice::from_ref(stmt), &[], false);
    for (n, t) in env_seed {
        ctx.env.declare(n, *t);
    }
    ctx.stmt(stmt, indent)
}

/// `library/package.json` (version from `VERSION`), `library/LICENSE` and
/// `library/src/index.ts`. The barrel carries explicit lists: `export *` would
/// leak `@internal` names at run time, which `stripInternal` strips from the
/// types only.
///
/// `LICENSE` is a committed copy because `npm pack` takes nothing from outside
/// the package directory, and a copy the build wrote would make the tree
/// publishable only after a build.
pub fn generate_package_files(funcs: &[FuncDef], root: &Path, lib: &Path) {
    let version = std::fs::read_to_string(root.join("VERSION"))
        .expect("cannot read VERSION")
        .trim()
        .to_string();
    crate::emit::write_if_changed(lib.join("package.json"), render_package_json(&version))
        .unwrap();
    let license = std::fs::read_to_string(root.join("LICENSE")).expect("cannot read LICENSE");
    crate::emit::write_if_changed(lib.join("LICENSE"), license).unwrap();
    crate::emit::write_if_changed(lib.join("src/index.ts"), render_index(funcs)).unwrap();
}

/// The npm package name (D2). The one place it is spelled.
pub const PACKAGE_NAME: &str = "ta-lib";

/// A code subpath whose files are `./dist/<at(stem)>`: `plain` where the
/// runtime cannot compile WebAssembly from bytes, `node` where it is handed
/// them, `index` otherwise. Each condition must precede `node`, since a
/// bundler for one of those runtimes may also set `node`, and the first
/// matching key wins. `bundle` names the subpath's file in `dist/node/`, if any.
fn runtime_subpath(at: &dyn Fn(&str) -> String, bundle: Option<&str>) -> String {
    let mut s = format!("{{\n      \"types\": \"./dist/{}.d.ts\",\n", at("index"));
    for (condition, stem) in [
        ("workerd", "plain"),
        ("edge-light", "plain"),
        ("react-native", "plain"),
        ("node", "node"),
        ("bun", "node"),
        ("deno", "node"),
    ] {
        let path = at(stem);
        if let (Some(bundle), "node") = (bundle, condition) {
            let _ = writeln!(s, "{},", bundled_node_condition(&path, bundle));
            continue;
        }
        let _ = write!(
            s,
            "      \"{condition}\": {{\n        \"types\": \"./dist/{path}.d.ts\",\n        \"default\": \"./dist/{path}.js\"\n      }},\n"
        );
    }
    let _ = write!(s, "      \"default\": \"./dist/{}.js\"\n    }}", at("index"));
    s
}

/// The `node` condition of an Abstract API entry: `dist/node/<bundle>.js` for
/// Node, Bun and Deno, one file for both `import` and `require`. Bundlers take
/// `module`, the separate modules, which they tree-shake better. Never name the
/// bundle under a rare condition such as `module-sync`: a file tracer that does
/// not know it (Next.js 14 and 15) deploys an app without the file Node loads.
fn bundled_node_condition(path: &str, bundle: &str) -> String {
    format!(
        r#"      "node": {{
        "types": "./dist/{path}.d.ts",
        "module": "./dist/{path}.js",
        "import": "./dist/node/{bundle}.js",
        "require": "./dist/node/{bundle}.js",
        "default": "./dist/{path}.js"
      }}"#
    )
}

/// A `"*"` row in `typesVersions` needs `"./*"` as its last target: TypeScript's
/// `node10` resolution maps the root `types` path through it too.
#[must_use]
pub fn render_package_json(version: &str) -> String {
    let engine = runtime_subpath(&|stem| format!("engine/{stem}"), None);
    let abstract_ = runtime_subpath(&|stem| format!("abstract/{stem}"), Some("abstract"));
    let batch = runtime_subpath(&|stem| format!("batch/{stem}/*"), None);
    let js_abstract = bundled_node_condition("js/abstract/index", "js-abstract");
    format!(
        r#"{{
  "name": "{PACKAGE_NAME}",
  "version": "{version}",
  "description": "Technical analysis library: 200+ indicators (SMA, EMA, RSI, MACD, Bollinger Bands, ATR, Stochastic, candlestick patterns). The official TypeScript port of TA-Lib, verified against the C reference.",
  "keywords": [
    "ta-lib",
    "talib",
    "technical-analysis",
    "technical-indicators",
    "indicators",
    "candlestick-patterns",
    "streaming",
    "finance",
    "trading"
  ],
  "homepage": "https://ta-lib.org",
  "type": "module",
  "sideEffects": [
    "./dist/engine/node.js",
    "./dist/abstract/node.js",
    "./dist/batch/node/*.js",
    "./dist/node/abstract.js"
  ],
  "exports": {{
    ".": {engine},
    "./js": {{
      "types": "./dist/index.d.ts",
      "default": "./dist/index.js"
    }},
    "./abstract": {abstract_},
    "./js/abstract": {{
      "types": "./dist/js/abstract/index.d.ts",
{js_abstract},
      "default": "./dist/js/abstract/index.js"
    }},
    "./abstract/stream": {{
      "types": "./dist/abstract/stream.d.ts",
      "default": "./dist/abstract/stream.js"
    }},
    "./js/abstract/stream": {{
      "types": "./dist/abstract/stream.d.ts",
      "default": "./dist/abstract/stream.js"
    }},
    "./js/batch/*": {{
      "types": "./dist/js/batch/*.d.ts",
      "default": "./dist/js/batch/*.js"
    }},
    "./js/stream/*": {{
      "types": "./dist/js/stream/*.d.ts",
      "default": "./dist/js/stream/*.js"
    }},
    "./batch/*": {batch},
    "./stream/*": {{
      "types": "./dist/js/stream/*.d.ts",
      "default": "./dist/js/stream/*.js"
    }},
    "./package.json": "./package.json"
  }},
  "main": "./dist/engine/index.js",
  "react-native": "./dist/engine/plain.js",
  "types": "./dist/engine/index.d.ts",
  "typesVersions": {{
    "*": {{
      "js": [
        "./dist/index.d.ts"
      ],
      "abstract": [
        "./dist/abstract/index.d.ts"
      ],
      "js/abstract": [
        "./dist/js/abstract/index.d.ts"
      ],
      "abstract/stream": [
        "./dist/abstract/stream.d.ts"
      ],
      "js/abstract/stream": [
        "./dist/abstract/stream.d.ts"
      ],
      "js/batch/*": [
        "./dist/js/batch/*.d.ts"
      ],
      "js/stream/*": [
        "./dist/js/stream/*.d.ts"
      ],
      "batch/*": [
        "./dist/batch/index/*.d.ts"
      ],
      "stream/*": [
        "./dist/js/stream/*.d.ts"
      ]
    }}
  }},
  "engines": {{
    "node": ">=22.12.0"
  }},
  "files": [
    "dist"
  ],
  "repository": {{
    "type": "git",
    "url": "git+https://github.com/TA-Lib/ta-lib.git",
    "directory": "ta_codegen/output/ts/library"
  }},
  "license": "BSD-3-Clause"
}}
"#
    )
}

#[must_use]
pub fn render_index(funcs: &[FuncDef]) -> String {
    render_barrel(funcs, "./", &|f, p| format!("./func/{}/{}.ts", p.dir(), module_stem(f)), &Part::ALL, "")
}

/// The names every entry re-exports from the runtime and the enums, with
/// `runtime` the path from the entry to `src/`.
#[must_use]
pub fn runtime_exports(runtime: &str) -> String {
    format!(
        "export {{ TALibError, RetCode }} from '{runtime}runtime/errors.ts';\n\
         export type {{ FailureRetCode, RetCodeName }} from '{runtime}runtime/errors.ts';\n\
         export {{ OutRange }} from '{runtime}runtime/outRange.ts';\n\
         export {{ Core, CoreBuilder, CandleSetting, CandleSettingType, RangeType }} from '{runtime}runtime/core.ts';\n\
         export {{ MAType, FuncUnstId, EMAVariation }} from '{runtime}enums.ts';\n"
    )
}

/// A barrel over `funcs`: the shared runtime under `{runtime}runtime/`, then
/// `extra`, then each function's public names in `parts`, each from
/// `module_of(func, part)`. Every package entry renders here, so their export
/// lists cannot drift apart.
#[must_use]
pub fn render_barrel(funcs: &[FuncDef], runtime: &str, module_of: &dyn Fn(&FuncDef, Part) -> String, parts: &[Part], extra: &str) -> String {
    use std::fmt::Write as _;
    let mut s = ts_license();
    s.push_str("\n/* Generated by ta_codegen \u{2014} do not edit. */\n\n");
    s.push_str(&runtime_exports(runtime));
    s.push_str(extra);
    let mut sorted: Vec<&FuncDef> = funcs.iter().collect();
    sorted.sort_by_key(|f| module_stem(f));
    for f in sorted {
        let mut lines: Vec<(String, Vec<String>, Vec<String>)> = Vec::new();
        for &part in parts {
            let names = part_exports(f, part);
            if names.is_empty() {
                continue;
            }
            let types = if part == Part::Shared { public_type_exports(f) } else { Vec::new() };
            let module = module_of(f, part);
            match lines.last_mut() {
                Some((m, n, t)) if *m == module => {
                    n.extend(names);
                    t.extend(types);
                }
                _ => lines.push((module, names, types)),
            }
        }
        for (module, names, types) in lines {
            let _ = writeln!(s, "export {{ {} }} from '{module}';", names.join(", "));
            if !types.is_empty() {
                let _ = writeln!(s, "export type {{ {} }} from '{module}';", types.join(", "));
            }
        }
    }
    s
}

/// The TypeScript form of a near-zero builtin, shared by the indicator bodies
/// and the server's `eval_predicate`. `Math.abs` is exact, so these compare
/// like C's macros on every value, ±0 and NaN included.
#[must_use]
pub fn ts_predicate_expr(which: SpecialBuiltin, args: &[String]) -> String {
    match (which, args) {
        (SpecialBuiltin::IsZero, [x, ..]) => format!("((-0.00000000000001 < {x}) && ({x} < 0.00000000000001))"),
        (SpecialBuiltin::IsZeroScaled, [x, s]) => format!("(Math.abs({x}) <= 0.00000000000001 * ({s}))"),
        (SpecialBuiltin::IsZeroOrNeg, [x, ..]) => format!("({x} < 0.00000000000001)"),
        (SpecialBuiltin::IsFinite, [x, ..]) => format!("(Number.isFinite({x}))"),
        _ => "false".to_string(),
    }
}

/// What the structural gate checks at one site.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IntAxis {
    /// An `int / int`, `int % int`, `int * int`, integer negation or `(int)` of a real.
    Fix(IntFix),
    /// A `/` whose result is real.
    RealDiv,
    /// A value stored into an `int` scalar local.
    IntLocal,
    /// A value returned by a function whose C return type is `int`.
    IntReturn,
    /// A value passed for an `int` parameter.
    IntArg,
}

/// One site the type pass classified, and the text the emitter gave it.
#[derive(Clone, Debug)]
pub struct IntSite {
    pub func: String,
    pub axis: IntAxis,
    pub rendered: String,
    /// For an implicit site: the value is real, so C truncates it.
    pub truncates: bool,
    /// For a `/`: `fma.rs`'s name-based classifier calls it real. Independent
    /// of the type pass, so a wrong verdict there disagrees here.
    pub real_by_name: bool,
    /// Found in a stream frame rather than in a batch-tier body.
    pub stream: bool,
}

/// Every integer-semantics site of `func`'s batch body, private body,
/// lookback, display shift and stream frames, rendered exactly as the emitter
/// renders them.
#[allow(clippy::implicit_hasher)]
#[must_use]
pub fn int_semantics_sites(
    func: &FuncDef,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> Vec<IntSite> {
    let resolved = func.resolved_for(Lang::Ts);
    let func: &FuncDef = &resolved;
    let module = module_stem(func);
    let calls: CallImports = RefCell::new(BTreeMap::new());
    let svc = Services { enums, registry, helpers, calls: &calls, module: &module };
    let mut sites = Vec::new();
    let mut bodies: Vec<(Vec<Statement>, bool)> = vec![(cleaned(&func.body, registry), true)];
    if func.has_explicit_private {
        bodies.push((cleaned(&func.private_body, registry), true));
    }
    for (body, signature) in bodies {
        let ctx = TsCtx::new(&svc, &body, &func.outputs, true);
        if signature {
            ctx.env.seed_signature(func);
        }
        SiteWalk { c: &ctx, func: &func.name, out: RefCell::new(Vec::new()) }.stmts(&body, &mut sites);
    }
    let scalar: Vec<(Vec<Statement>, bool)> = [
        match &func.lookback {
            Some(LookbackExpr::Code(s)) => Some((s.clone(), false)),
            _ => None,
        },
        func.display_shift.clone().map(|s| (s, true)),
    ]
    .into_iter()
    .flatten()
    .collect();
    for (body, ds) in scalar {
        let ctx = TsCtx::new(&svc, &body, &func.outputs, false);
        ctx.env.seed_opts(func);
        if ds {
            ctx.env.declare(crate::ir::DISPLAY_SHIFT_INDEX_PARAM, CType::Int32);
        }
        SiteWalk { c: &ctx, func: &func.name, out: RefCell::new(Vec::new()) }.stmts(&body, &mut sites);
    }
    if super::ts_stream::emits_stream(func, registry) {
        let found: RefCell<Vec<IntSite>> = RefCell::new(Vec::new());
        let visit = |ctx: &TsCtx, body: &[Statement]| {
            let mut got = Vec::new();
            SiteWalk { c: ctx, func: &func.name, out: RefCell::new(Vec::new()) }.stmts(body, &mut got);
            found.borrow_mut().extend(got.into_iter().map(|s| IntSite { stream: true, ..s }));
        };
        let _ = super::ts_stream::generate_visiting(func, &svc, Some(&visit));
        sites.extend(found.into_inner());
    }
    sites
}

/// The sites of every helper body, typed in the helper's own scope.
#[allow(clippy::implicit_hasher)]
#[must_use]
pub fn helper_int_semantics_sites(
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> Vec<IntSite> {
    let calls: CallImports = RefCell::new(BTreeMap::new());
    let svc = Services { enums, registry, helpers, calls: &calls, module: "" };
    let mut sites = Vec::new();
    for h in helpers.iter() {
        let mut ctx = TsCtx::new(&svc, &h.body, &[], false);
        ctx.ret = CType::of_var_type(&h.return_type);
        ctx.env.seed_helper(h);
        SiteWalk { c: &ctx, func: &h.name, out: RefCell::new(Vec::new()) }.stmts(&h.body, &mut sites);
    }
    sites
}

struct SiteWalk<'a> {
    c: &'a TsCtx<'a>,
    func: &'a str,
    out: RefCell<Vec<IntSite>>,
}

impl SiteWalk<'_> {
    fn push(&self, axis: IntAxis, rendered: String, truncates: bool, real_by_name: bool) {
        self.out.borrow_mut().push(IntSite { func: self.func.to_string(), axis, rendered, truncates, real_by_name, stream: false });
    }

    fn each(&self, stmts: &[Statement]) {
        for s in stmts {
            self.stmt(s);
        }
    }

    fn stmts(&self, stmts: &[Statement], sites: &mut Vec<IntSite>) {
        for s in stmts {
            self.stmt(s);
        }
        sites.append(&mut self.out.borrow_mut());
    }

    fn top(&self, e: &Expr) -> Expr {
        let (e, hoisted) = self.c.hoist(e);
        for (_, _, body) in &hoisted {
            for s in body {
                self.stmt(s);
            }
        }
        self.expr(&e);
        e
    }

    fn implicit(&self, axis: IntAxis, dest: CType, value: &Expr) {
        if dest == CType::Int32 {
            self.push(axis, self.c.value_for(dest, value), self.c.env.implicit_trunc(dest, value), false);
        }
    }

    fn stmt(&self, s: &Statement) {
        let c = self.c;
        match s {
            Statement::VarDecl { var_type, init, .. } => {
                if let Some(init) = init {
                    let v = self.top(init);
                    self.implicit(IntAxis::IntLocal, CType::of_var_type(var_type), &v);
                }
            }
            Statement::Assign { target, value, .. } => {
                if let Expr::FuncCall(f, args) = value {
                    if c.svc.registry.contains(f) {
                        self.call_args(f, args);
                        return;
                    }
                }
                self.expr(target);
                let v = self.top(value);
                let scalar = match target {
                    Expr::Var(n) if n == "outBegIdx" || n == "outNBElement" => Some(CType::Int32),
                    Expr::Var(_) => Some(c.ty(target)),
                    _ => None,
                };
                if let Some(t) = scalar {
                    self.implicit(IntAxis::IntLocal, t, &v);
                }
            }
            Statement::Return { value: Some(v) } => {
                if let Expr::FuncCall(f, args) = v {
                    if c.svc.registry.contains(f) {
                        self.call_args(f, args);
                        return;
                    }
                }
                let v = self.top(v);
                self.implicit(IntAxis::IntReturn, c.ret, &v);
            }
            Statement::If { condition, then_body, else_body, .. } => {
                self.top(condition);
                self.each(then_body);
                self.each(else_body);
            }
            Statement::While { condition, body } | Statement::DoWhile { condition, body } => {
                self.top(condition);
                self.each(body);
            }
            Statement::For { count, body, .. } => {
                self.top(count);
                self.each(body);
            }
            Statement::ForC { init, condition, update, body } => {
                self.stmt(init);
                self.top(condition);
                self.stmt(update);
                self.each(body);
            }
            Statement::Switch { expr, cases, default } => {
                self.top(expr);
                for (_, b) in cases {
                    self.each(b);
                }
                self.each(default);
            }
            Statement::Block { body } => self.each(body),
            Statement::Expr(e) => {
                self.top(e);
            }
            Statement::CircBuf(CircBuf::Init { size, .. }) => {
                self.top(size);
            }
            Statement::Return { value: None }
            | Statement::UnrollHint { .. }
            | Statement::Break
            | Statement::Continue
            | Statement::CircBuf(_)
            | Statement::Comment(_) => {}
        }
    }

    /// A cross-call's arguments, each against its slot in the callee.
    fn call_args(&self, fname: &str, args: &[Expr]) {
        let c = self.c;
        let Some(def) = c.svc.registry.def(fname) else { return };
        let Some(split) = cross_call_split(fname, args, c.svc.registry) else { return };
        let lead = &args[..split];
        for a in args {
            self.expr(a);
        }
        for a in &lead[..2] {
            self.implicit(IntAxis::IntArg, CType::Int32, a);
        }
        let n_in = def.inputs.len();
        for (o, a) in def.optional_inputs.iter().zip(&lead[2 + n_in..]) {
            self.implicit(IntAxis::IntArg, CType::of_param(&o.param_type), a);
        }
    }

    fn expr(&self, e: &Expr) {
        let c = self.c;
        match e {
            Expr::BinOp(l, op, r) => {
                if let Some(fix) = c.env.int_fix(e) {
                    self.push(IntAxis::Fix(fix), c.expr(e), false, self.real_by_name(e));
                } else if matches!(op, BinOp::Div) {
                    self.push(IntAxis::RealDiv, c.expr(e), false, self.real_by_name(e));
                }
                self.expr(l);
                self.expr(r);
            }
            Expr::Neg(i) | Expr::Cast(_, i) => {
                if let Some(fix) = c.env.int_fix(e) {
                    self.push(IntAxis::Fix(fix), c.expr(e), false, false);
                }
                self.expr(i);
            }
            Expr::Not(i)
            | Expr::BitwiseNot(i)
            | Expr::AddressOf(i)
            | Expr::PostIncrement(i)
            | Expr::PostDecrement(i)
            | Expr::PreIncrement(i)
            | Expr::PreDecrement(i)
            | Expr::ArrayAccess(_, i) => self.expr(i),
            Expr::Ternary(cond, then_e, else_e) => {
                self.expr(cond);
                self.expr(then_e);
                self.expr(else_e);
            }
            Expr::FuncCall(name, args) => {
                if matches!(SpecialBuiltin::from_name(name), Some(SpecialBuiltin::UnstablePeriod | SpecialBuiltin::UnstableAuto)) {
                    // The count is a template over the Auto level; what renders is each level's.
                    for count in super::builtins::unstable_level_counts(args).unwrap_or_default() {
                        self.implicit(IntAxis::IntArg, CType::Int32, &count);
                        self.expr(&count);
                    }
                    return;
                }
                if let Some(h) = c.svc.helpers.get(name) {
                    for (p, a) in h.params.iter().zip(args) {
                        self.implicit(IntAxis::IntArg, CType::of_var_type(&p.var_type), a);
                    }
                    if let Some(inlined) = c.env.inline_helper(h, args) {
                        self.expr(&inlined);
                        return;
                    }
                } else if let Some((key, Some(suffix))) = c.svc.registry.split_call(name) {
                    if suffix == "lookback" {
                        if let Some(def) = c.svc.registry.def(&key) {
                            for (o, a) in def.optional_inputs.iter().zip(args) {
                                self.implicit(IntAxis::IntArg, CType::of_param(&o.param_type), a);
                            }
                        }
                    }
                }
                for a in args {
                    self.expr(a);
                }
            }
            Expr::Literal(_) | Expr::IntLiteral(_) | Expr::Var(_) | Expr::PointerDeref(_) => {}
        }
    }

    fn real_by_name(&self, e: &Expr) -> bool {
        let e = &max_min_as_sum(e);
        self.c.fma_sets().map_or_else(
            || fma::expr_is_float_typed(e, None),
            |fs| fma::expr_is_float_typed(e, Some(&fs.view())),
        )
    }
}

/// `max(a, b)` as `a + b`: the classifier calls every `max` real, while C's
/// macro takes its operands' usual conversion, which a sum has too.
fn max_min_as_sum(expr: &Expr) -> Expr {
    let boxed = |x: &Expr| Box::new(max_min_as_sum(x));
    match expr {
        Expr::FuncCall(name, args) if args.len() == 2 && matches!(MathFn::from_name(name), Some(MathFn::Max | MathFn::Min)) => {
            Expr::BinOp(boxed(&args[0]), BinOp::Add, boxed(&args[1]))
        }
        Expr::FuncCall(name, args) => Expr::FuncCall(name.clone(), args.iter().map(max_min_as_sum).collect()),
        Expr::BinOp(lhs, op, rhs) => Expr::BinOp(boxed(lhs), op.clone(), boxed(rhs)),
        Expr::Cast(ty, inner) => Expr::Cast(ty.clone(), boxed(inner)),
        Expr::Neg(inner) => Expr::Neg(boxed(inner)),
        Expr::Ternary(cond, then_e, else_e) => Expr::Ternary(boxed(cond), boxed(then_e), boxed(else_e)),
        other => other.clone(),
    }
}


/// TypeScript's windows ([`super::window`]) are base offsets into the arrays,
/// as a `subarray` allocates a view on every call.
const TS_WINDOWS: super::window::Policy =
    super::window::Policy { counter_reads_bounded: false, checked: false, scalar_branches: false, negated_index: false, floor: false, nested_loops: false, loop_arms_cold: false };

impl TsStmt<'_> {
    /// An outermost batch loop that moves several cursors in lockstep, whose
    /// passes are only assignments, none carrying a scalar to the next pass, as
    /// one counter from zero with each window's start held in a constant: V8
    /// runs several cursors slower than one. Where
    /// [`super::window::unroll_width`] allows, a trip runs that many passes and
    /// a tail loop the rest. `None` renders the loop as written.
    #[allow(clippy::too_many_lines)]
    fn windowed(&self, init: Option<&Statement>, condition: &Expr, body: &[Statement], update: Option<&Statement>, indent: usize) -> Option<String> {
        use super::lockstep::{as_step, carries_scalar, inline, Facts, Names};
        use super::window::{marker_of, PASS, TRIP};
        let c = self.c;
        if !c.windows.get() || c.loop_depth.get() != 0 {
            return None;
        }
        let mut pass = Vec::new();
        let tail: Vec<&Statement> = match update {
            Some(Statement::Block { body }) => body.iter().collect(),
            Some(u) => vec![u],
            None => vec![],
        };
        for s in body.iter().chain(tail) {
            inline(s, &mut pass);
        }
        let index = |n: &str| c.ty(&Expr::Var(n.to_string())) == CType::Int32;
        let usize_expr = |e: &Expr| c.ty(e) == CType::Int32;
        let never = |_: &Expr| false;
        let sliceable = |a: &str| c.ty(&Expr::Var(a.to_string())).is_pointer();
        let same_len = |_: &str| false;
        let ring_storage = |_: &str| None;
        let names = Names { index: &index, usize_expr: &usize_expr, castable: &never, sliceable: &sliceable, same_len: &same_len, ring_storage: &ring_storage };
        let plan = super::window::plan(condition, &pass, None, &names, &TS_WINDOWS)?;
        if plan.reverse || plan.cond_step.is_some() || plan.checked || !plan.body.iter().all(|s| matches!(s, Statement::Assign { .. } | Statement::Comment(_))) {
            return None;
        }
        let facts = Facts::of(&plan.body);
        let steps = facts.induction();
        if steps.keys().filter(|v| index(v)).count() < 2 || carries_scalar(&plan.body, &facts.other, &steps) {
            return None;
        }
        let lane = |j: usize, d: i64| if d < 0 { format!("_w{j}m{}", -d) } else { format!("_w{j}_{d}") };
        let mut lanes: Vec<(usize, i64)> = Vec::new();
        for s in &plan.body {
            crate::streaming::walk_stmt_exprs(s, &mut |top| {
                crate::streaming::walk_expr(top, &mut |e| {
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
        if lanes.is_empty() {
            return None;
        }
        let own_step = |s: &Statement, v: &str| as_step(s).is_some_and(|(x, _)| x == v);
        let moved: Vec<(&String, i64)> = steps
            .iter()
            .filter(|(v, _)| index(v))
            .filter(|(v, _)| {
                let mut read = false;
                for s in plan.body.iter().filter(|s| !own_step(s, v)) {
                    crate::streaming::walk_stmt_exprs(s, &mut |top| {
                        crate::streaming::walk_expr(top, &mut |e| read |= matches!(e, Expr::Var(n) if n == *v));
                    });
                }
                !read
            })
            .map(|(v, d)| (v, *d))
            .collect();
        let kept: Vec<&Statement> = plan.body.iter().filter(|s| !moved.iter().any(|(v, _)| own_step(s, v))).collect();
        // A fused site renders as fma's fast path with a call behind it, so
        // its loop stays rolled, as a pass making a call does.
        let fused = fma::EMIT_FMA
            && c.fma_sets().is_some_and(|fs| {
                let mut any = false;
                for s in &kept {
                    crate::streaming::walk_stmt_exprs(s, &mut |top| {
                        crate::streaming::walk_expr(top, &mut |x| {
                            if let Expr::BinOp(l, op, r) = x {
                                any |= fma::fuse_inexact_operands(l, op, r, &fs.view()).is_some();
                            }
                        });
                    });
                }
                any
            });
        let width = super::window::unroll_width(&kept, &steps).filter(|_| !fused);
        let copy = |e: i64| -> Vec<Statement> {
            let subs: HashMap<String, Expr> = lanes
                .iter()
                .map(|&(j, d)| {
                    let Expr::Var(m) = super::window::marker(j, d) else { unreachable!() };
                    let at = Expr::BinOp(Box::new(Expr::Var(lane(j, d))), BinOp::Add, Box::new(Expr::Var(PASS.to_string())));
                    let at = if e == 0 { at } else { Expr::BinOp(Box::new(at), BinOp::Add, Box::new(Expr::IntLiteral(e))) };
                    // `| 0` lets V8 add in int32 with no overflow check.
                    (m, if width.is_some() { Expr::BinOp(Box::new(at), BinOp::BitwiseOr, Box::new(Expr::IntLiteral(0))) } else { at })
                })
                .collect();
            kept.iter()
                .filter(|s| e == 0 || !matches!(s, Statement::Comment(_)))
                .map(|s| match s {
                    Statement::Assign { target, value, compound } => Statement::Assign {
                        target: crate::helper_registry::substitute_expr(target, &subs),
                        value: crate::helper_registry::substitute_expr(value, &subs),
                        compound: *compound,
                    },
                    other => (*other).clone(),
                })
                .collect()
        };
        for n in [TRIP, PASS] {
            c.env.declare(n, CType::Int32);
        }
        for &(j, d) in &lanes {
            c.env.declare(&lane(j, d), CType::Int32);
        }

        let pad = " ".repeat(indent);
        let mut out: String = match init {
            Some(Statement::Block { body }) => body.iter().map(|s| self.walk_stmt(s, indent)).collect(),
            Some(one) => self.walk_stmt(one, indent),
            None => String::new(),
        };
        let _ = writeln!(out, "{pad}if ({}) {{", c.cond(&plan.guard));
        let _ = writeln!(out, "{pad}  const {TRIP} = {};", c.value_for(CType::Int32, &plan.trip));
        for &(j, d) in &lanes {
            let start = match d {
                0 => plan.windows[j].start.clone(),
                d => Expr::BinOp(Box::new(plan.windows[j].start.clone()), BinOp::Add, Box::new(Expr::IntLiteral(d))),
            };
            let _ = writeln!(out, "{pad}  const {} = {};", lane(j, d), c.value_for(CType::Int32, &start));
        }
        let render = |copies: std::ops::Range<i64>, out: &mut String| {
            c.in_loop(|| {
                for s in copies.flat_map(copy) {
                    out.push_str(&self.walk_stmt(&s, indent + 4));
                }
            });
        };
        match width {
            Some(width) => {
                assert!(width.is_power_of_two(), "a trip of {width} passes");
                let whole = format!("{TRIP} & ~{}", width - 1);
                let _ = writeln!(out, "{pad}  for (let {PASS} = 0; {PASS} < ({whole}); {PASS} = ({PASS} + {width}) | 0) {{");
                render(0..i64::try_from(width).expect("a small width"), &mut out);
                let _ = writeln!(out, "{pad}  }}");
                let _ = writeln!(out, "{pad}  for (let {PASS} = {whole}; {PASS} < {TRIP}; {PASS} = ({PASS} + 1) | 0) {{");
            }
            None => {
                let _ = writeln!(out, "{pad}  for (let {PASS} = 0; {PASS} < {TRIP}; {PASS}++) {{");
            }
        }
        render(0..1, &mut out);
        let _ = writeln!(out, "{pad}  }}");
        for (v, d) in &moved {
            let op = if *d > 0 { "+=" } else { "-=" };
            let _ = writeln!(out, "{pad}  {} {op} {TRIP};", c.num(&Expr::Var((*v).clone())));
        }
        let _ = writeln!(out, "{pad}}}");
        Some(out)
    }
}
