//! Shared harness for the suites in `tests/all/`.

use std::collections::HashMap;
use std::path::Path;
use std::sync::OnceLock;
use ta_codegen_lib::backends;
use ta_codegen_lib::helper_registry::HelperRegistry;
use ta_codegen_lib::ir;
use ta_codegen_lib::parser;
use ta_codegen_lib::registry::Registry;

// ---------------------------------------------------------------------------
// Test infrastructure
// ---------------------------------------------------------------------------

/// The case-insensitive name prefix in `TA_SWEEP_FUNCS`, lowercased. Set, it
/// narrows every corpus sweep to the functions it names.
fn sweep_prefix() -> Option<String> {
    std::env::var("TA_SWEEP_FUNCS").ok().filter(|p| !p.is_empty()).map(|p| p.to_ascii_lowercase())
}

/// Whether `TA_SWEEP_FUNCS` lets the sweeps see `name`: what narrows a table
/// of expected names to the functions a filtered sweep reaches.
pub fn swept(name: &str) -> bool {
    sweep_prefix().is_none_or(|p| name.to_ascii_lowercase().starts_with(&p))
}

/// Whether `TA_SWEEP_FUNCS` narrows the sweeps. A count floor, or an assertion
/// naming shipped functions, holds only without it; under it,
/// [`discover_indicators`]' own non-empty check is the sweep's floor.
pub fn sweep_filtered() -> bool {
    sweep_prefix().is_some()
}

/// Every function directory under `ta_codegen/input/` (a `<name>.yaml` beside a
/// `<name>.c`), ignoring `TA_SWEEP_FUNCS`: for an assertion over the whole corpus
/// (an exact set, a call graph), which a narrowed list would let pass silently.
pub fn all_indicators() -> Vec<String> {
    let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input");
    let mut indicators = Vec::new();
    for entry in std::fs::read_dir(&base).expect("Cannot read ta_codegen/input directory") {
        let entry = entry.expect("Cannot read directory entry");
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = path.file_name().unwrap().to_str().unwrap().to_string();
        let yaml_path = path.join(format!("{}.yaml", name));
        let c_path = path.join(format!("{}.c", name));
        if yaml_path.exists() && c_path.exists() {
            indicators.push(name);
        }
    }
    indicators.sort();
    indicators
}

/// [`all_indicators`] narrowed by `TA_SWEEP_FUNCS`: the list a sweep that
/// generates code iterates.
pub fn discover_indicators() -> Vec<String> {
    let indicators: Vec<String> = all_indicators().into_iter().filter(|n| swept(n)).collect();
    if let Some(p) = sweep_prefix() {
        assert!(
            !indicators.is_empty(),
            "TA_SWEEP_FUNCS={p} matches no function in ta_codegen/input/"
        );
    }
    indicators
}

/// [`discover_indicators`] and every function they call, transitively: the set a
/// whole-corpus emitter (a server) needs to resolve each
/// cross-call. Unfiltered it is the corpus.
pub fn discover_indicators_with_callees() -> Vec<String> {
    let mut names = discover_indicators();
    if !sweep_filtered() {
        return names;
    }
    let all = all_indicators();
    let mut next = 0;
    while next < names.len() {
        let f = load_indicator(&names[next]).0;
        next += 1;
        let lookback = match &f.lookback {
            Some(ir::LookbackExpr::Code(stmts)) => stmts.as_slice(),
            _ => &[],
        };
        let alternates = f.alternates.iter().flat_map(|a| a.body.iter());
        let mut targets = Vec::new();
        for stmt in f.body.iter().chain(&f.private_body).chain(lookback).chain(alternates) {
            ta_codegen_lib::streaming::walk_stmt_exprs(stmt, &mut |e| {
                ta_codegen_lib::streaming::walk_expr(e, &mut |e| {
                    if let ir::Expr::FuncCall(callee, _) = e {
                        let lower = callee.to_ascii_lowercase();
                        let stem = lower.trim_start_matches("ta_");
                        targets.push(stem.strip_suffix("_lookback").unwrap_or(stem).to_string());
                    }
                });
            });
        }
        for target in targets {
            if all.contains(&target) && !names.contains(&target) {
                names.push(target);
            }
        }
    }
    names.sort();
    names
}

/// Load a function definition from its .yaml + .c files.
/// Always loads enums.yaml since multiple indicators use enum types.
pub fn load_indicator(name: &str) -> (ir::FuncDef, HashMap<String, ir::EnumDef>) {
    load_from(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input"),
        name,
    )
}

/// Load a synthetic gate fixture from `input_synth/` — the definitions carrying
/// generator constructs no shipped indicator uses (see `input_synth/README.md`).
/// `scripts/synth_gate.py` runs the same fixtures end-to-end through every
/// backend; these tests pin the rendered shape.
pub fn load_synth(name: &str) -> (ir::FuncDef, HashMap<String, ir::EnumDef>) {
    load_from(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("input_synth"),
        name,
    )
}

/// A shipped function's YAML over the pre-carry source in
/// `tests/all/fixtures/rescan_window/`: the `for (totIdx...)` rescan window
/// the streaming analyzer folds into its candle-range rings (#229). No shipped
/// input keeps that shape, so these copies are what pins the fold.
pub fn load_rescan_fixture(name: &str) -> (ir::FuncDef, HashMap<String, ir::EnumDef>) {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut func = parser::yaml::parse_yaml(&root.join(format!("../../ta_codegen/input/{name}/{name}.yaml")));
    let src = root.join(format!("tests/all/fixtures/rescan_window/{name}.c"));
    parser::c_source::wire_parsed_source(&mut func, &parser::c_source::parse_c_source(&src));
    (func, load_enums())
}

pub fn load_from(base: &Path, name: &str) -> (ir::FuncDef, HashMap<String, ir::EnumDef>) {
    let yaml_path = base.join(format!("{}/{}.yaml", name, name));
    let c_path = base.join(format!("{}/{}.c", name, name));

    // Enums always come from the real input tree: the synthetic fixtures share it.
    let enums_path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../ta_codegen/input")
        .join("enums.yaml");
    let enums = parser::enums::load_enums(&enums_path);

    let mut func_def = parser::yaml::parse_yaml(&yaml_path);
    let parsed = parser::c_source::parse_c_source(&c_path);
    // Single source of truth: wire exactly as the production load paths do
    // (guarded body, lookback, explicit _private variant + extra params).
    parser::c_source::wire_parsed_source(&mut func_def, &parsed);

    (func_def, enums)
}

/// Load the shared `enums.yaml` (MAType, FuncUnstId) — the same source of truth
/// the generator derives its var() maps from. Used by tests that render enum
/// constants without needing a full indicator.
pub fn load_enums() -> HashMap<String, ir::EnumDef> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input/enums.yaml");
    parser::enums::load_enums(&path)
}

/// The first line of generated C naming one of `words` that a `-DTA_REF_SERVE`
/// build compiles. Conditionals nest, and an `#else` flips only the two that
/// test `TA_REF_SERVE`.
pub fn first_line_a_ref_serve_build_compiles<'a>(src: &'a str, words: &[&str]) -> Option<&'a str> {
    // (excluded from the frozen build, tests TA_REF_SERVE)
    let mut conds: Vec<(bool, bool)> = Vec::new();
    for line in src.lines() {
        let t = line.trim_start();
        if t.starts_with("#if") {
            let tests = t.starts_with("#ifndef TA_REF_SERVE") || t.starts_with("#ifdef TA_REF_SERVE");
            conds.push((t.starts_with("#ifndef TA_REF_SERVE"), tests));
        } else if t.starts_with("#else") {
            let (excluded, tests) = conds.last_mut().expect("#else inside a conditional");
            *excluded = *tests && !*excluded;
        } else if t.starts_with("#endif") {
            conds.pop().expect("#endif closes a conditional");
        } else if !conds.iter().any(|c| c.0) && words.iter().any(|w| t.contains(w)) {
            return Some(line);
        }
    }
    None
}

/// Like [`load_indicator`], but wires a hand-written source body onto the real
/// YAML metadata — for fixtures that no shipped `.c` provides. Mirrors the
/// production load path (`wire_parsed_source`), matching the function by name.
pub fn load_indicator_with_source(
    name: &str,
    source: &str,
) -> (ir::FuncDef, HashMap<String, ir::EnumDef>) {
    let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input");
    let enums = parser::enums::load_enums(&base.join("enums.yaml"));
    let mut func_def = parser::yaml::parse_yaml(&base.join(format!("{name}/{name}.yaml")));
    let parsed = parser::c_source::parse_c_source_str(source);
    parser::c_source::wire_parsed_source(&mut func_def, &parsed);
    // A hand-written fixture body is not a real stream target; suppress the
    // streaming gate the borrowed YAML may otherwise trigger.
    func_def.streaming = false;
    (func_def, enums)
}

/// All backend outputs for a single indicator.
pub struct AllOutputs {
    pub c: String,
    pub rust: String,
    pub java: String,
}

pub fn make_registry() -> &'static Registry {
    static REGISTRY: OnceLock<Registry> = OnceLock::new();
    REGISTRY.get_or_init(|| Registry::from_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input")))
}

/// A registry over the `input_synth/` gate fixtures. `scripts/synth_gate.py`
/// copies them into `ta_codegen/input/` before generating, so there they are
/// registered alongside the shipped indicators; here they are their own tree.
/// Sufficient for the fixtures, none of which calls a shipped indicator.
pub fn make_synth_registry() -> Registry {
    let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("input_synth");
    Registry::from_dir(&base)
}

/// Build a `HelperRegistry` over the shipped `.helper.c` files (issue #146+).
pub fn make_helpers() -> &'static HelperRegistry {
    static HELPERS: OnceLock<HelperRegistry> = OnceLock::new();
    HELPERS.get_or_init(|| HelperRegistry::from_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input")))
}

pub fn generate_all(func: &ir::FuncDef, enums: &HashMap<String, ir::EnumDef>) -> AllOutputs {
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    AllOutputs {
        c: backends::c::generate(func, enums, registry, &helpers),
        rust: backends::rust_lang::generate(func, enums, registry, &helpers),
        java: backends::java::generate(func, enums, registry, &helpers),
    }
}

pub fn all_abstract_rows() -> Vec<ta_codegen_lib::backends::abstract_rows::FuncRow> {
    abstract_rows_of(&discover_indicators())
}

pub fn abstract_rows_of(names: &[String]) -> Vec<ta_codegen_lib::backends::abstract_rows::FuncRow> {
    let funcs: Vec<ir::FuncDef> = names.iter().map(|n| load_indicator(n).0).collect();
    backends::abstract_rows::rows(&funcs, &load_enums())
}

// ---------------------------------------------------------------------------
// Variant check functions (extracted from macros for dynamic invocation)
// ---------------------------------------------------------------------------

/// Check that all C variants exist for a given indicator.
pub fn check_c_variants(c: &str, upper: &str, name: &str) {
    assert!(
        c.contains(&format!("TA_{}_Lookback", upper)),
        "{}: C missing TA_{}_Lookback",
        name,
        upper
    );
    assert!(
        c.contains(&format!("TA_{}(", upper)) || c.contains(&format!("TA_{} (", upper)),
        "{}: C missing TA_{}",
        name,
        upper
    );
    // TA_INT_* macros are no longer generated
    assert!(
        !c.contains(&format!("#define TA_INT_{}", upper)),
        "{}: C should NOT have #define TA_INT_{}",
        name,
        upper
    );
    assert!(
        c.contains(&format!("TA_S_{}(", upper)) || c.contains(&format!("TA_S_{} (", upper)),
        "{}: C missing TA_S_{}",
        name,
        upper
    );
    assert!(
        !c.contains("_Unguarded"),
        "{name}: C must not emit an unguarded variant"
    );
}

/// Check that all Rust variants exist for a given indicator.
/// `sma` (guarded) plus `sma_lookback`, and `sma_private` only for the
/// definitions that declare one. No `_unchecked` variants. Concrete f64 types,
/// not generic.
pub fn check_rust_generic_variants(r: &str, name: &str) {
    let fold = backends::common::snake_words(name);
    // Lookback (non-generic)
    assert!(
        r.contains(&format!("{fold}_lookback")),
        "{name}: Rust missing {fold}_lookback"
    );
    // Guarded (concrete f64, no generics)
    assert!(
        r.contains(&format!("fn {fold}(")),
        "{name}: Rust missing fn {fold}("
    );
    assert!(
        !r.contains("_Unguarded"),
        "{name}: Rust must not emit an unguarded variant"
    );
}

/// Check that all Java variants exist for a given indicator.
pub fn check_java_variants(j: &str, name: &str) {
    let fold = backends::common::camel_words(name);
    assert!(
        j.contains(&format!("{fold}Lookback(")),
        "{name}: Java missing {fold}Lookback"
    );
    // #236 step 5 deleted the C-shaped tier. The body is what is left below
    // the public wrapper, and it is what must exist.
    assert!(
        j.contains(&format!("RetCode {fold}Impl("))
            || j.contains(&format!("RetCode {fold}Impl (")),
        "{name}: Java missing {name} body"
    );
    // Spelled through the same fold the emitter uses: `sma_Internal` mixes the
    // new stem with the old separator, so nothing could ever emit it.
    assert!(
        !j.contains(&format!("{fold}Internal(")),
        "{name}: the deleted C-shaped tier must not come back"
    );
    assert!(
        !j.contains("Unguarded"),
        "{name}: Java must not emit an unguarded variant"
    );
}

/// Check C does NOT generate TA_INT_ macros (they've been removed).
pub fn check_c_int_alias(c: &str, upper: &str, name: &str) {
    assert!(
        !c.contains(&format!("#define TA_INT_{}", upper)),
        "{}: C should NOT have #define TA_INT_{}",
        name,
        upper
    );
}

/// Rust refuses to *parse* an `as` cast immediately followed by `<` or `<<` — it
/// reads `usize <` as the start of generic arguments. Any emitted cast that lands
/// on the left of one of those operators must therefore be wrapped in its own
/// parens (`((x) as usize) < y`, never `(x) as usize < y`). Issue #159.
///
/// A correctly-wrapped cast puts `)` between the type and the operator, so a bare
/// `as <ty>` followed by one of those two operators is the unparseable form.
///
/// `<` and `<<` only — measured against rustc, not assumed. `as usize <= y` and
/// `as usize <<= 2` both parse, so matching a bare `as <ty> <` prefix would fail
/// on legal output: 22 shipped sites spell `<=` after a cast.
pub fn check_rust_cast_parens(r: &str, name: &str) {
    // Ambiguous iff the cast is followed by `<` or `<<` that is not part of
    // `<=` / `<<=`.
    let ambiguous_at = |rest: &str| {
        let t = rest.trim_start();
        let mut it = t.chars();
        match (it.next(), it.next(), it.next()) {
            (Some('<'), Some('='), _) => None,             // <=   parses
            (Some('<'), Some('<'), Some('=')) => None,     // <<=  parses
            (Some('<'), Some('<'), _) => Some("<<"),
            (Some('<'), _, _) => Some("<"),
            _ => None,
        }
    };
    for (lineno, line) in r.lines().enumerate() {
        // Rustdoc and comments carry prose, not code the compiler parses.
        if line.trim_start().starts_with("//") {
            continue;
        }
        for ty in ["usize", "isize", "i32", "u32", "i64", "u64", "i16", "u16", "i8", "u8", "f32", "f64"] {
            let needle = format!("as {ty}");
            let mut from = 0;
            while let Some(hit) = line[from..].find(&needle) {
                let at = from + hit;
                let rest = &line[at + needle.len()..];
                // `as i32` must not be a prefix of a longer type name (`as i320`).
                let boundary = !rest.starts_with(|c: char| c.is_alphanumeric() || c == '_');
                if boundary {
                    if let Some(op) = ambiguous_at(rest) {
                        panic!(
                            "{}: unparenthesized `as {}` cast before `{}` (rustc reads it as \
                             generic args, not a comparison) at line {}:\n{}",
                            name,
                            ty,
                            op,
                            lineno + 1,
                            line.trim()
                        );
                    }
                }
                from = at + needle.len();
            }
        }
    }
}

/// Try to load an indicator, returning None if parsing fails (not yet supported).
pub fn try_load_indicator(name: &str) -> Option<(ir::FuncDef, HashMap<String, ir::EnumDef>)> {
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| load_indicator(name)));
    result.ok()
}

/// Try to generate all backends, returning None if generation fails.
pub fn try_generate_all(
    func: &ir::FuncDef,
    enums: &HashMap<String, ir::EnumDef>,
) -> Option<AllOutputs> {
    let result =
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| generate_all(func, enums)));
    result.ok()
}

/// Does `hay` contain a CALL to `name`, as opposed to merely the substring?
///
/// `rsiLookback(` is a suffix of `stochrsiLookback(`, so a bare `contains`
/// asserting that STOCHRSI calls RSI is satisfied by STOCHRSI's own definition
/// and can never fail. Requiring a non-identifier character before the name is
/// what makes the assertion mean what it says.
pub fn contains_call(hay: &str, name: &str) -> bool {
    let needle = format!("{name}(");
    let mut from = 0;
    while let Some(rel) = hay[from..].find(&needle) {
        let at = from + rel;
        let prev = hay[..at].chars().next_back();
        if !prev.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_') {
            return true;
        }
        from = at + 1;
    }
    false
}

/// The two factors of each call of `needle` (its name and `(`) in `src`.
pub fn fma_factors(src: &str, needle: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for (at, _) in src.match_indices(needle) {
        if src[..at].chars().next_back().is_some_and(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.') {
            continue;
        }
        let mut args = vec![String::new()];
        let mut depth = 0i32;
        for ch in src[at + needle.len()..].chars() {
            match ch {
                '(' => depth += 1,
                ')' if depth == 0 => break,
                ')' => depth -= 1,
                ',' if depth == 0 => {
                    args.push(String::new());
                    continue;
                }
                _ => {}
            }
            args.last_mut().expect("an argument").push(ch);
        }
        assert_eq!(args.len(), 3, "`{needle}` takes three arguments: {args:?}");
        out.push((args[0].trim().to_string(), args[1].trim().to_string()));
    }
    out
}

/// A rendered literal `±2^k`, `k >= 1`: a factor whose product is exact.
pub fn exact_literal(a: &str) -> bool {
    a.trim_start_matches('-').parse::<f64>().is_ok_and(|v| v >= 2.0 && v.to_bits() & ((1u64 << 52) - 1) == 0)
}

pub fn extract_section(output: &str, start_marker: &str, end_marker: &str) -> String {
    let start = output
        .find(start_marker)
        .unwrap_or_else(|| panic!("Could not find start marker '{start_marker}' in output"));
    let rest = &output[start..];
    let end = rest.find(end_marker).unwrap_or_else(|| {
        panic!("Could not find end marker '{end_marker}' after '{start_marker}' — the section would be unbounded")
    });
    rest[..end].to_string()
}

/// Helper to call Java render_statement with minimal boilerplate.
pub fn render_java_stmt(stmt: &ir::Statement) -> String {
    // Real enums so MAType constants resolve from the enums.yaml-derived map
    // (var() no longer hardcodes the TA_MAType_* → MAType.<Pascal> arms).
    let enums = load_enums();
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let inline_counter = std::cell::Cell::new(0);
    let address_of_vars = std::collections::HashSet::new();
    let double_address_of_vars = std::collections::HashSet::new();
    let float_input_params = std::collections::HashSet::new();
    backends::java::render_statement(
        stmt, 3, false, &enums, registry, &helpers, &inline_counter,
        &address_of_vars, &double_address_of_vars, &float_input_params,
    )
}

/// Helper to call C render_statement with minimal boilerplate.
pub fn render_c_stmt(stmt: &ir::Statement) -> String {
    let enums = HashMap::new();
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let inline_counter = std::cell::Cell::new(0);
    backends::c::render_statement(
        stmt, 3, false, &enums, registry, &helpers, &inline_counter,
    )
}

// ---------------------------------------------------------------------------
// Split candlestick openers (C#, Java and TypeScript frames)
// ---------------------------------------------------------------------------

/// `code` without its `/* */` comments.
pub fn strip_block_comments(code: &str) -> String {
    let mut bare = String::new();
    let mut rest = code;
    while let Some(i) = rest.find("/*") {
        bare.push_str(&rest[..i]);
        rest = &rest[i + rest[i..].find("*/").expect("a comment closes") + 2..];
    }
    bare.push_str(rest);
    bare
}

/// A streaming function whose opener splits, with its stream section.
pub struct Framed {
    /// The name its frames are spelled from, in the backend's casing.
    pub base: String,
    pub section: String,
    pub outputs: Vec<String>,
    pub candlestick: bool,
}

impl Framed {
    pub fn new(func: &ir::FuncDef, base: String, section: String) -> Self {
        let outputs = func.outputs.iter().map(|o| o.name.clone()).collect();
        Framed { base, section, outputs, candlestick: func.is_candlestick() }
    }

    /// Its sole output, for a check that reads one output's stores.
    pub fn out(&self) -> &str {
        let [out] = &self.outputs[..] else {
            panic!("{}: a split opener with {} outputs", self.base, self.outputs.len())
        };
        out
    }
}

/// The floor of an unfiltered sweep of the split openers: the candlesticks and,
/// beyond them, the rolling-window openers.
pub fn assert_split_floor(framed: &[Framed]) {
    let candles = framed.iter().filter(|f| f.candlestick).count();
    let others = framed.len() - candles;
    assert!(candles >= 50 && others >= 10, "{candles} candlestick and {others} other openers split");
}

/// A frame body's code lines, `/* */` comments dropped and whitespace
/// removed, so C# and TypeScript spell a statement alike.
pub fn squeezed_lines(code: &str) -> Vec<String> {
    strip_block_comments(code)
        .lines()
        .map(|l| l.chars().filter(|c| !c.is_whitespace()).collect::<String>())
        .filter(|l| !l.is_empty())
        .collect()
}

fn brace_net(l: &str) -> isize {
    l.matches('{').count().cast_signed() - l.matches('}').count().cast_signed()
}

/// The line that closes the block `lines[head]` opens.
fn block_end(lines: &[String], head: usize) -> usize {
    let mut depth = 0;
    for (j, l) in lines.iter().enumerate().skip(head) {
        depth += brace_net(l);
        if depth == 0 {
            return j;
        }
    }
    panic!("the block at {:?} never closes", lines[head]);
}

/// Each loop of a squeezed sink frame over the bars before the last, and the
/// lines after it up to the region's output count: `(loop body, after)`.
pub fn history_loops(sink: &[String]) -> Vec<(Vec<String>, Vec<String>)> {
    let mut out = Vec::new();
    let mut k = 0;
    while k < sink.len() {
        if sink[k].starts_with("while(") && sink[k].ends_with("<endIdx){") {
            let close = block_end(sink, k);
            let end = (close..sink.len())
                .find(|&j| sink[j].starts_with("outNBElement") && sink[j].ends_with("=outIdx;"))
                .expect("a region ends");
            out.push((sink[k + 1..close].to_vec(), sink[close + 1..end].to_vec()));
            k = end;
        }
        k += 1;
    }
    out
}

/// Stores into `out` nested in a loop of squeezed `code`.
pub fn stores_in_a_loop(code: &[String], out: &str) -> usize {
    let store = format!("{out}[");
    let mut open: Vec<bool> = Vec::new();
    let mut found = 0;
    for t in code {
        if t.contains(&store) && open.iter().any(|&is_loop| is_loop) {
            found += 1;
        }
        let is_loop = t.starts_with("while(") || t.starts_with("for(") || t.starts_with("do{");
        let net = brace_net(t);
        for _ in 0..net.max(0) {
            open.push(is_loop);
        }
        for _ in 0..(-net).max(0) {
            open.pop();
        }
    }
    found
}

/// Squeezed `lines` grouped into top-level statements.
fn statements(lines: &[String]) -> Vec<Vec<String>> {
    let (mut out, mut cur) = (Vec::new(), Vec::new());
    let (mut braces, mut parens) = (0isize, 0isize);
    for (k, l) in lines.iter().enumerate() {
        cur.push(l.clone());
        braces += brace_net(l);
        parens += l.matches('(').count().cast_signed() - l.matches(')').count().cast_signed();
        let continues = lines.get(k + 1).is_some_and(|n| n.starts_with("else") || n.starts_with('{'));
        if braces == 0 && parens == 0 && (l.ends_with(';') || l.ends_with('}')) && !continues {
            out.push(std::mem::take(&mut cur));
        }
    }
    assert!(cur.is_empty(), "a statement runs off the loop: {cur:?}");
    out
}

/// Per storing loop of a squeezed strided open body, the lines of its carried
/// statements: those that neither store `out` nor touch the `outIdx` cursor.
pub fn fill_carried(fill: &[String], out: &str) -> Vec<Vec<String>> {
    let store = format!("{out}[");
    let mut passes = Vec::new();
    let mut k = 0;
    while k < fill.len() {
        if fill[k] == "do{" {
            let close = block_end(fill, k);
            let body = &fill[k + 1..close];
            if body.iter().any(|l| l.contains(&store)) {
                passes.push(carried(body, out));
            }
            k = close;
        }
        k += 1;
    }
    passes
}

/// The lines of the statements of squeezed `lines` that neither store `out`
/// nor touch the `outIdx` cursor.
fn carried(lines: &[String], out: &str) -> Vec<String> {
    let store = format!("{out}[");
    statements(lines)
        .into_iter()
        .filter(|st| !st.iter().any(|l| l.contains(&store) || l.contains("outIdx")))
        .flatten()
        .collect()
}

/// A sink frame's last pass, `after` a history loop, against the opener's
/// carried `pass`: it runs those lines in order, decides the last bar once
/// into slot 0 and counts it.
pub fn assert_last_pass(name: &str, after: &[String], pass: &[String], out: &str) {
    assert_eq!(stores_in_a_loop(after, out), 0, "{name}: the last bar is decided in a loop:\n{after:#?}");
    let stores = after.iter().map(|l| l.matches(&format!("{out}[")).count()).sum::<usize>();
    assert!(
        stores > 0 && stores == after.iter().map(|l| l.matches(&format!("{out}[0]=")).count()).sum::<usize>(),
        "{name}: the last bar must be decided once, into slot 0:\n{after:#?}"
    );
    assert!(carried(after, out) == pass, "{name}: the last pass is not the opener's carried lines:\n{after:#?}");
    assert!(
        after.iter().any(|l| l == "outIdx+=1;" || l == "outIdx=outIdx+1;"),
        "{name}: the last pass drops the output count:\n{after:#?}"
    );
}

/// `body` calls an opener of the function whose openers are named `<base>Open*`.
pub fn calls_an_opener(body: &str, base: &str) -> bool {
    body.match_indices(&format!("{base}Open"))
        .any(|(i, _)| !body[..i].chars().next_back().is_some_and(|c| c.is_alphanumeric() || c == '_'))
}

/// `body` reads its stride only to scale an output index.
pub fn stride_only_scales(body: &str) -> bool {
    body.matches("outStride").count() == body.matches("* outStride").count()
}

/// A history loop's lines without its `outIdx += <n>;` cursor steps.
pub fn without_cursor_steps(history: &[String]) -> Vec<String> {
    let is_step = |l: &str| {
        l.strip_prefix("outIdx+=").and_then(|n| n.strip_suffix(';')).is_some_and(|n| n.parse::<usize>().is_ok())
    };
    history.iter().filter(|l| !is_step(l)).cloned().collect()
}

/// `text` of a stream that counts down to its ceiling, spelled as the others
/// count up, so that one test reads both. Any other text comes back as it is.
pub fn as_counting_up(lang: &str, text: &str) -> String {
    let (at_end, past, step, up, limit, count) = match lang {
        "c" => (
            r"\((stream|sp)->left & 0x7FFFFFFF\) == 0",
            "${1}->outRangeBegIdx + ${1}->outRangeCount > TA_INDEX_MAX",
            r"(stream|sp)->left--",
            "${1}->outRangeCount++",
            r"stream->left <= 0",
            "stream->outRangeCount >= stream->nextEvent",
        ),
        "rust" => (
            r"self\.state\.(?:scalars\.)?left & 0x7FFF_FFFF == 0",
            "self.out.beg_idx + self.out.count > (Core::INDEX_MAX as u32)",
            r"self\.state\.(?:scalars\.)?left -= 1",
            "self.out.count += 1",
            r"if self\.state\.(?:scalars\.)?left <= 0 \{\n +unlikely_arm\(\);",
            "if self.out.count >= self.next_event {",
        ),
        "java" => (
            r"\((?:this\.)?left & 0x7FFFFFFF\) == 0|\bthis\.left <= 0",
            "this.outRangeBegIdx + this.outRangeCount > INDEX_MAX",
            r"this\.left(?:--| = left - 1)",
            "this.outRangeCount++",
            r"int left = this\.left;\n +if\( left <= 0 \)",
            "if( this.outRangeCount >= this.nextEvent )",
        ),
        "csharp" => (
            r"\(left & 0x7FFFFFFF\) == 0",
            "outRangeBegIdx + outRangeCount > Core.IndexMax",
            r"\b(?:left--|this\.left = left - 1)",
            "outRangeCount++",
            r"int left = this\.left;\n +if\( left <= 0 \)",
            "if( outRangeCount >= nextEvent )",
        ),
        "go" => (
            r"\b(?:sp\.)?left(?:&0x7FFFFFFF)? == 0",
            "sp.outRangeBegIdx+sp.outRangeCount > IndexMax",
            r"sp\.left(?:--| = left - 1)",
            "sp.outRangeCount++",
            r"(?:left := sp\.left\n\t)?if (?:sp\.)?left <= 0",
            "if sp.outRangeCount >= sp.nextEvent",
        ),
        "ts" => (
            r"(this|sp)\.outRangeBegIdx \+ (?:this|sp)\.nextEvent - (?:this|sp)\.left >",
            "${1}.outRangeBegIdx + ${1}.outRangeCount >",
            r"(this|sp)\.left(?:--| = \(left - 1\) \| 0)",
            "${1}.outRangeCount++",
            r"const left = this\.left;\n +if \(left <= 0",
            "if (this.outRangeCount >= this.nextEvent",
        ),
        _ => return text.to_string(),
    };
    let mut out = text.to_string();
    for (from, to) in [(at_end, past), (step, up), (limit, count)] {
        out = regex::Regex::new(from).unwrap().replace_all(&out, to).into_owned();
    }
    out
}
