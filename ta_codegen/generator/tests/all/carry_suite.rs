//! The WASM loop carry (`c_math.rs`'s `carry!` and `fmadd!(.., v @ v_c, ..)`).
//! Natively both must vanish: anything else they leave behind moves native code
//! with every value gate still green.

use crate::common::{discover_indicators, load_indicator, make_helpers, make_registry, sweep_filtered};
use std::path::Path;
use ta_codegen_lib::backends::rust_lang;

/// `src` with every `carry!(..);` statement and every ` @ <twin>` mark removed.
fn uncarried(src: &str) -> String {
    let mut out = String::with_capacity(src.len());
    for line in src.split_inclusive('\n') {
        let t = line.trim();
        if t.starts_with("carry!(") && t.ends_with(");") {
            continue;
        }
        let mut rest = line;
        while let Some(i) = rest.find(" @ ") {
            out.push_str(&rest[..i]);
            let tail = &rest[i + 3..];
            let n = tail.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).unwrap_or(tail.len());
            assert!(n > 0, "a mark names no twin: {line}");
            rest = &tail[n..];
        }
        out.push_str(rest);
    }
    out
}

#[test]
fn carry_marks_are_the_only_difference_from_the_uncarried_rust() {
    let registry = make_registry();
    let helpers = make_helpers();
    let (mut lets, mut marks, mut syncs, mut addends) = (0, 0, 0, 0);
    let mut fired = Vec::new();
    for name in discover_indicators() {
        let (func, enums) = load_indicator(&name);
        let on = rust_lang::generate(&func, &enums, registry, helpers);
        let off = rust_lang::without_carry(|| rust_lang::generate(&func, &enums, registry, helpers));
        assert!(!off.contains("carry!(") && !off.contains(" @ "), "{name}: the rule is not off");
        assert!(uncarried(&on) == off, "{name}: carrying changes more than its marks");
        let l = on.matches("carry!(let ").count();
        let m = on.matches(" @ ").count();
        addends += on.split("fmadd!(").skip(1).filter(|c| c.split_once(';').is_some_and(|(c, _)| c.matches(" @ ").count() == 2)).count();
        lets += l;
        marks += m;
        syncs += on.matches("carry!(").count() - l;
        if m > 0 {
            fired.push(name);
        }
    }
    if !sweep_filtered() {
        for name in ["ema", "t3", "macd"] {
            assert!(fired.iter().any(|f| f == name), "{name} carries nothing");
        }
        assert!(lets > 0 && marks > 0 && syncs > 0 && addends > 0, "lets {lets}, marks {marks}, syncs {syncs}, addends {addends}");
        let (frama, enums) = load_indicator("frama");
        let src = rust_lang::generate(&frama, &enums, registry, helpers);
        assert!(src.contains("carry!(prevFRAMA_c = prevFRAMA);"), "a carried value stored outside a fused step is not re-synced");
    }
}

/// One `macro_rules!` arm: its comma-split pattern and its body, whitespace dropped.
fn arms(src: &str, cfg: &str, name: &str) -> Vec<(Vec<String>, String)> {
    let head = format!("{cfg}\nmacro_rules! {name} {{\n");
    let start = src.find(&head).unwrap_or_else(|| panic!("no `{name}!` under {cfg}")) + head.len();
    let block: String = src[start..start + src[start..].find("\n}\n").unwrap()].split_whitespace().collect();
    block
        .split("};")
        .filter(|a| !a.is_empty())
        .map(|a| {
            let (pat, body) = a.split_once("=>").unwrap();
            let pat = pat.trim_start_matches('(').trim_end_matches(')');
            (pat.split(',').map(str::to_string).collect(), body.trim_start_matches('{').to_string())
        })
        .collect()
}

#[test]
fn native_carry_expands_to_the_unmarked_tokens() {
    let src = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("templates/rust/c_math.rs")).unwrap();
    let native = "#[cfg(all(not(ta_lib_npm), not(all(target_arch = \"wasm32\", target_feature = \"relaxed-simd\"))))]";
    let npm = arms(&src, "#[cfg(ta_lib_npm)]", "fmadd");
    let grouped: Vec<_> = npm.into_iter().map(|(p, b)| (p, b.replace("($c)", "$c"))).collect();
    let mut marked = 0;
    for (fmadd, want) in [(arms(&src, native, "fmadd"), "($a).mul_add($b,$c)"), (grouped, "($a)*($b)+$c")] {
        let (plain_pat, plain_body) = fmadd.last().unwrap().clone();
        assert_eq!(plain_pat, ["$a:expr", "$b:expr", "$c:expr"]);
        assert_eq!(plain_body, want);
        for (pat, body) in &fmadd[..fmadd.len() - 1] {
            let at = pat.iter().position(|p| p == "$v:ident@$vc:ident").expect("an arm before the plain one marks an operand");
            let stand_in = plain_pat[at].trim_end_matches(":expr");
            let addend = &pat[2];
            assert!(addend == "$c:expr" || addend == "$c:ident@$cc:ident", "{addend}");
            assert_eq!(body.replace("$v", stand_in), plain_body, "the arm marking operand {at} expands differently");
            marked += 1;
        }
    }
    assert_eq!(marked, 8);
    let carry = arms(&src, "#[cfg(not(all(not(ta_lib_npm), target_arch = \"wasm32\", target_feature = \"relaxed-simd\")))]", "carry");
    assert_eq!(carry.len(), 2);
    assert!(carry.iter().all(|(_, body)| body.is_empty()), "native carry! expands to something");
    let settled = arms(&src, native, "settled");
    assert_eq!(settled, [(vec!["$v:expr".to_string()], "$v".to_string())], "native settled! is not its argument");
}

/// Lost or out of order, the nested arm costs time on ARM64 and no value.
#[test]
fn wasm_fmadd_takes_a_nested_one_before_any_other() {
    let src = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("templates/rust/c_math.rs")).unwrap();
    let wasm = "#[cfg(all(not(ta_lib_npm), target_arch = \"wasm32\", target_feature = \"relaxed-simd\"))]";
    let at = src.find(&format!("{wasm}\nmacro_rules! fmadd {{")).expect("the WASM fmadd!");
    let body = &src[at..at + src[at..].find("\n}\n").unwrap()];
    let nested = body.find("($a:expr, $b:expr, fmadd!($($inner:tt)+)) =>").expect("the nested arm");
    let plain = body.find("($a:expr, $b:expr, $c:expr) =>").expect("the plain arm");
    assert!(nested < plain && body[nested..plain].contains("fmadd_wide!("), "{body}");
}
