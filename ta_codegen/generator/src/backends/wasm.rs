//! The WebAssembly engine: `ta_codegen/output/wasm/`, a cdylib over the Rust
//! crate exporting each function's batch tier as `<snake>_batch`.

use super::common::{snake_words, ENUM_DEFAULT_VARIANT};
use crate::ir::{EnumDef, FuncDef, OptInput, ParamType};
use std::collections::{BTreeSet, HashMap};
use std::fmt::Write as _;
use std::path::Path;

pub const TRANSCENDENTAL_FLAG: &str = "uses_transcendental";

const OUT_DIR: &str = "wasm";

pub(super) fn is_transcendental(func: &FuncDef) -> bool {
    func.flags.iter().any(|f| f == TRANSCENDENTAL_FLAG)
}

/// The functions that get an export: every one whose own call never reaches a
/// transcendental routine (W10).
#[must_use]
pub fn exported(funcs: &[FuncDef]) -> Vec<&FuncDef> {
    funcs.iter().filter(|f| !is_transcendental(f)).collect()
}

/// The values of `opt`, an enum parameter, that select a transcendental
/// function: a member named after a function carrying the flag, and the two
/// default sentinels when the parameter's default is such a member.
#[must_use]
#[allow(clippy::implicit_hasher, clippy::cast_possible_truncation)]
pub fn declined_values(opt: &OptInput, funcs: &[FuncDef], enums: &HashMap<String, EnumDef>) -> Vec<i32> {
    let ParamType::Enum(enum_name) = &opt.param_type else {
        return Vec::new();
    };
    let def = enums
        .get(enum_name)
        .unwrap_or_else(|| panic!("{}: enum {enum_name} is not in enums.yaml", opt.name));
    let flagged: BTreeSet<&str> = funcs.iter().filter(|f| is_transcendental(f)).map(|f| f.name.as_str()).collect();
    let mut out: Vec<i32> = def
        .variants
        .iter()
        .filter(|v| !v.reserved && flagged.contains(v.name.as_str()))
        .map(|v| v.value)
        .collect();
    if opt.default.is_some_and(|d| out.contains(&(d as i32))) {
        if let Some(v) = def.variants.iter().find(|v| v.name == ENUM_DEFAULT_VARIANT) {
            out.push(v.value);
        }
        out.push(i32::MIN);
    }
    out
}

fn elem(t: &ParamType) -> &'static str {
    match t {
        ParamType::Real => "f64",
        ParamType::Integer | ParamType::Enum(_) | ParamType::Price(_) => "i32",
    }
}

fn render_export(func: &FuncDef, funcs: &[FuncDef], enums: &HashMap<String, EnumDef>) -> String {
    let snake = snake_words(&func.name);
    let mut s = String::new();
    let _ = writeln!(s, "#[no_mangle]\npub unsafe extern \"C\" fn {snake}_batch(");
    s.push_str("    startIdx: usize,\n    endIdx: usize,\n");
    for i in &func.inputs {
        let _ = writeln!(s, "    {}: *const {},", i.name, elem(&i.param_type));
    }
    s.push_str("    len: usize,\n");
    for o in &func.optional_inputs {
        let _ = writeln!(s, "    {}: {},", o.name, elem(&o.param_type));
    }
    for o in &func.outputs {
        let _ = writeln!(s, "    {}: *mut {},", o.name, elem(&o.param_type));
    }
    s.push_str("    out_len: usize,\n) -> i32 {\n    entered();\n");
    let outs: Vec<String> = func.outputs.iter().map(|o| format!("span({}, out_len)", o.name)).collect();
    let ins: Vec<String> = func.inputs.iter().map(|i| format!("span({}, len)", i.name)).collect();
    let _ = writeln!(
        s,
        "    let refused = refusal(&[{}], &[{}]);\n    if refused != 0 {{\n        return refused;\n    }}",
        outs.join(", "),
        ins.join(", ")
    );
    for o in &func.optional_inputs {
        if let ParamType::Enum(_) = o.param_type {
            let declined: Vec<String> = declined_values(o, funcs, enums).iter().map(i32::to_string).collect();
            let _ = writeln!(
                s,
                "    let Some({0}) = enum_param({0}, &[{1}]) else {{\n        return DECLINED;\n    }};",
                o.name,
                declined.join(", ")
            );
        }
    }
    let names: Vec<&str> = func.inputs.iter().map(|i| i.name.as_str()).chain(func.outputs.iter().map(|o| o.name.as_str())).collect();
    let slices: Vec<String> = func
        .inputs
        .iter()
        .map(|i| format!("input({}, len)", i.name))
        .chain(func.outputs.iter().map(|o| format!("output({}, out_len)", o.name)))
        .collect();
    let binds: Vec<String> = names.iter().map(|n| format!("Some({n})")).collect();
    let _ = writeln!(
        s,
        "    let ({},) = ({},) else {{\n        return DECLINED;\n    }};",
        binds.join(", "),
        slices.join(", ")
    );
    let args: Vec<&str> = ["startIdx", "endIdx"]
        .into_iter()
        .chain(func.inputs.iter().map(|i| i.name.as_str()))
        .chain(func.optional_inputs.iter().map(|o| o.name.as_str()))
        .chain(func.outputs.iter().map(|o| o.name.as_str()))
        .collect();
    let _ = writeln!(s, "    answer(CORE.{snake}({}))\n}}", args.join(", "));
    s
}

/// `src/lib.rs`: one export per [`exported`] function, and the settings' slot
/// counts and integer conversions the runtime's `settings` export reads them with.
///
/// # Panics
/// When `enums` has no `FuncUnstId`.
#[must_use]
#[allow(clippy::implicit_hasher)]
pub fn render_lib(funcs: &[FuncDef], enums: &HashMap<String, EnumDef>) -> String {
    let mut s = String::from(
        "//! Generated by ta_codegen from ta_codegen/input/: do not edit.\n\
         #![allow(non_snake_case, clippy::missing_safety_doc, clippy::too_many_arguments)]\n\n\
         mod runtime;\n\nuse runtime::{answer, entered, enum_param, input, output, refusal, span, CORE, DECLINED};\n\
         use ta_lib::{CandleSettingType, FuncUnstId};\n\n",
    );
    let unstable = enums.get("FuncUnstId").expect("enums.yaml defines FuncUnstId").variants.len();
    let _ = write!(
        s,
        "const UNSTABLE_SLOTS: usize = {unstable};\nconst CANDLE_SLOTS: usize = {};\n\n",
        crate::candle_settings::CANDLE_SETTINGS.len()
    );
    s.push_str(&crate::server_gen::rust_func_unst_id_from_int(enums));
    s.push_str(&crate::server_gen::rust_candle_setting_type_from_int());
    s.truncate(s.trim_end().len());
    s.push('\n');
    for func in exported(funcs) {
        s.push('\n');
        s.push_str(&render_export(func, funcs, enums));
    }
    s
}

fn render_manifest(version: &str) -> String {
    format!(
        "[package]\nname = \"ta-lib-wasm\"\nversion = \"{version}\"\nedition = \"2021\"\npublish = false\n\n\
         [lib]\ncrate-type = [\"cdylib\"]\npath = \"src/lib.rs\"\n\n\
         [dependencies]\nta-lib = {{ path = \"../rust/library\" }}\n\n\
         [profile.release]\nopt-level = 3\nlto = \"fat\"\ncodegen-units = 1\npanic = \"abort\"\nstrip = true\n\n\
         [workspace]\n"
    )
}

/// Write the crate under `out_base/wasm/` from every definition.
///
/// # Panics
/// When `VERSION`, the runtime template or an output path cannot be read or written.
#[allow(clippy::implicit_hasher)]
pub fn generate(funcs: &[FuncDef], enums: &HashMap<String, EnumDef>, root: &Path) {
    let dir = root.join("ta_codegen/output").join(OUT_DIR);
    let src = dir.join("src");
    std::fs::create_dir_all(&src).unwrap();
    let version = std::fs::read_to_string(root.join("VERSION")).expect("cannot read VERSION");
    let n = exported(funcs).len();
    super::write_if_changed(&dir.join("Cargo.toml"), &render_manifest(version.trim()), "wasm Cargo.toml", n);
    super::write_if_changed(&src.join("lib.rs"), &render_lib(funcs, enums), "wasm lib.rs", n);
    let template = root.join("ta_codegen/generator/templates/wasm/runtime.rs");
    crate::emit::copy_if_changed(&template, &src.join("runtime.rs")).unwrap();
}
