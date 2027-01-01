//! The bodies an alternate claims for the npm package's WASM engine, which is the
//! Rust crate. They hang on a `cfg` that only `scripts/build.py` sets, so a crate
//! user who targets wasm32 keeps C's bits.

pub const CFG: &str = "ta_lib_npm";

/// `text` with the methods that differ in `wasm`, the same file for the WASM engine,
/// each behind its `cfg`.
#[must_use]
pub fn merge(text: &str, wasm: &str) -> String {
    let (before, block, after) = batch_block(text);
    let (_, wasm_block, _) = batch_block(wasm);
    let (own, by_cpu) = (methods(block), by_cpu(wasm_block));
    let theirs = methods(&by_cpu);
    let guarded = |m: &str, cfg: &str| {
        let (docs, code) = m.split_at(code_start(m));
        [docs.to_string(), format!("    #[cfg({cfg})]\n{code}")]
    };
    let mut o = before.to_string();
    let mut differ = false;
    for m in &own {
        let twin = theirs.iter().find(|t| name(t) == name(m));
        if twin == Some(m) {
            o.push_str(m);
            continue;
        }
        differ = true;
        o.push_str(&guarded(m, &format!("not({CFG})")).concat());
        if let Some(t) = twin {
            o.push_str(&guarded(t, CFG)[1]);
        }
    }
    for t in theirs.iter().filter(|t| !own.iter().any(|m| name(m) == name(t))) {
        o.push_str(&guarded(t, CFG)[1]);
    }
    assert!(differ, "a WASM body that renders as the crate's own");
    o + after
}

/// Whether the engine's `text` picks by CPU.
#[must_use]
pub fn picks_by_cpu(text: &str) -> bool {
    methods(batch_block(text).1).into_iter().any(|m| super::rust_cpu_picks::by_cpu(m).is_some())
}

fn by_cpu(block: &str) -> String {
    methods(block).iter().map(|m| super::rust_cpu_picks::by_cpu(m).unwrap_or_else(|| (*m).to_string())).collect()
}

/// The name a method is called by; the crate has no other item in the block.
fn name(method: &str) -> &str {
    let code = &method[code_start(method)..];
    let at = code.find("fn ").unwrap_or_else(|| panic!("no method in {method:?}")) + 3;
    code[at..].split(['(', '<']).next().unwrap_or_default()
}

/// Around the first `impl Core` block's methods, which are the batch tier.
fn batch_block(text: &str) -> (&str, &str, &str) {
    let open = "impl Core {\n";
    let from = text.find(open).expect("a batch impl block") + open.len();
    let to = from + text[from..].find("\n}\n").expect("the end of the batch impl block") + 1;
    (&text[..from], &text[from..to], &text[to..])
}

/// Each method with the comments and attributes above it.
fn methods(block: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut rest = block;
    while let Some(end) = rest.find("\n    }\n") {
        let (m, after) = rest.split_at(end + "\n    }\n".len());
        out.push(m);
        rest = after;
    }
    assert!(rest.trim().is_empty(), "past the last method: {rest:?}");
    out
}

/// Where a method's attributes and signature begin, past its comments.
fn code_start(method: &str) -> usize {
    let mut at = 0;
    for l in method.split_inclusive('\n') {
        let t = l.trim_start();
        if !(t.is_empty() || t.starts_with("//") || t.starts_with("/*") || t.starts_with('*')) {
            break;
        }
        at += l.len();
    }
    at
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILE: &str = "use super::*;\n\nimpl Core {\n    /// Look.\n    pub fn x_lookback(&self) -> i32 {\n        1\n    }\n    /// Doc.\n    #[inline]\n    fn x_impl(&self) -> f64 {\n        fmadd!(a, b, c)\n    }\n}\n\nfn x_step_impl() {\n    fmadd!(a, b, c)\n}\n";

    #[test]
    fn only_a_method_that_differs_is_split_and_its_docs_stay_single() {
        let got = merge(FILE, &FILE.replacen("fmadd!(a, b, c)", "a + c", 1));
        assert_eq!(got.matches("pub fn x_lookback").count(), 1);
        assert_eq!(got.matches("/// Doc.").count(), 1);
        assert!(got.contains("    /// Doc.\n    #[cfg(not(ta_lib_npm))]\n    #[inline]\n    fn x_impl("), "{got}");
        assert!(got.contains("    #[cfg(ta_lib_npm)]\n    #[inline]\n    fn x_impl(&self) -> f64 {\n        a + c\n    }\n}\n"), "{got}");
    }
}
