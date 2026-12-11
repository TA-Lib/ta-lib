//! The npm package's per-function entries, read off the committed TypeScript.
//! A bundler that keeps whole modules (Metro) ships every module an entry
//! reaches, so an import that crosses into the other half of a function, a
//! barrel or the engine compiles, runs and only makes the bundle bigger.

use crate::common;
use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};
use ta_codegen_lib::backends::{LanguageBackend, TsBackend};

fn src_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/output/ts/library/src")
}

/// The relative specifiers `text` imports at run time: type-only imports and
/// re-exports are erased, so they load nothing, and comment lines are prose.
fn runtime_imports(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in text.lines() {
        let line = line.trim_start();
        if line.starts_with("import type ") || line.starts_with("export type ") || ["*", "//", "/*"].iter().any(|c| line.starts_with(c)) {
            continue;
        }
        assert!(
            !["from \"", "import \"", "import(\"", "import ("].iter().any(|form| line.contains(form)),
            "an import this suite does not read: {line}"
        );
        for head in ["from '", "import '", "import('"] {
            let mut rest = line;
            while let Some(at) = rest.find(head) {
                rest = &rest[at + head.len()..];
                let spec = &rest[..rest.find('\'').expect("a specifier closes")];
                if spec.starts_with('.') {
                    out.push(spec.to_string());
                }
            }
        }
    }
    out
}

fn resolve(from: &str, spec: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    for c in Path::new(from).parent().unwrap_or(Path::new("")).join(spec).components() {
        match c {
            Component::ParentDir => {
                parts.pop().expect("a specifier stays inside src/");
            }
            Component::Normal(p) => parts.push(p.to_string_lossy().into_owned()),
            _ => {}
        }
    }
    parts.join("/")
}

/// Every module under `src/` that `start` reaches at run time. A module the
/// build writes (it has only a `.d.ts` here) is a leaf.
fn closure(src: &Path, start: &str) -> BTreeSet<String> {
    let mut seen = BTreeSet::new();
    let mut todo = vec![start.to_string()];
    while let Some(module) = todo.pop() {
        if !seen.insert(module.clone()) {
            continue;
        }
        let path = src.join(&module);
        let Ok(text) = std::fs::read_to_string(&path) else {
            let declared = path.with_extension("d.ts");
            assert!(declared.is_file(), "{start} imports {module}, which does not exist");
            continue;
        };
        todo.extend(runtime_imports(&text).iter().map(|spec| resolve(&module, spec)));
    }
    seen
}

fn is_barrel(module: &str) -> bool {
    matches!(module, "index.ts" | "engine/index.ts" | "engine/plain.ts" | "engine/node.ts")
        || module.starts_with("abstract/")
        || module.starts_with("js/abstract/")
        || module.strip_prefix("func/").is_some_and(|m| !m.contains('/'))
}

fn is_engine(module: &str) -> bool {
    module.starts_with("engine/") || matches!(module, "runtime/wasm.ts" | "runtime/wasmBytes.js")
}

#[test]
fn ts_function_entries_reach_only_their_half() {
    let src = src_dir();
    let mut stems: Vec<String> = std::fs::read_dir(src.join("func"))
        .expect("src/func/ is readable")
        .map(|e| e.expect("a directory entry").path())
        .filter(|p| p.is_file())
        .filter_map(|p| p.file_name()?.to_str()?.strip_suffix(".ts").map(str::to_string))
        .collect();
    stems.sort();
    let mut failures = Vec::new();
    let mut checked = std::collections::BTreeMap::new();
    for stem in &stems {
        for (entry, half, engine) in [
            ("js/batch", "batch", false),
            ("js/stream", "stream", false),
            ("batch/plain", "batch", false),
            ("batch/index", "batch", true),
            ("batch/node", "batch", true),
        ] {
            let start = format!("{entry}/{stem}.ts");
            if !src.join(&start).is_file() {
                continue;
            }
            *checked.entry(entry).or_insert(0) += 1;
            let reached = closure(&src, &start);
            let own_other = format!("func/{}/{stem}.ts", if half == "batch" { "stream" } else { "batch" });
            let stray: Vec<&String> = reached
                .iter()
                .filter(|m| {
                    is_barrel(m)
                        || (!engine && is_engine(m))
                        || **m == own_other
                        || (half == "batch" && m.starts_with("func/stream/"))
                })
                .collect();
            let mut required = vec![format!("func/shared/{stem}.ts"), format!("func/{half}/{stem}.ts")];
            if engine {
                required.push("runtime/wasm.ts".to_string());
            }
            let missing: Vec<String> = required.into_iter().filter(|m| !reached.contains(m)).collect();
            if !stray.is_empty() || !missing.is_empty() {
                failures.push(format!("{start}: reaches {stray:?}, misses {missing:?}"));
            }
        }
    }
    assert!(failures.is_empty(), "{} entries cross their half:\n{}", failures.len(), failures.join("\n"));
    let streaming = stems.iter().filter(|s| src.join(format!("func/stream/{s}.ts")).is_file()).count();
    assert!(streaming >= 200, "only {streaming} functions with a stream part under src/func/");
    for entry in ["js/batch", "js/stream", "batch/plain", "batch/index", "batch/node"] {
        let want = if entry == "js/stream" { streaming } else { stems.len() };
        let n = checked.get(entry).copied().unwrap_or(0);
        assert_eq!(n, want, "{entry}: {n} entries for {want} functions");
    }
}

/// The stale-file sweep keeps what `file_names` lists, so a path written but
/// not listed is deleted on the next run, and one listed but not written
/// survives stale.
#[test]
fn ts_file_names_are_exactly_what_generation_writes() {
    let backend = TsBackend;
    let registry = common::make_registry();
    let helpers = common::make_helpers();
    let mut checked = 0;
    for name in common::discover_indicators() {
        let (func, enums) = common::load_indicator(&name);
        let written: BTreeSet<String> =
            backend.generate_files(&func, &enums, registry, helpers).into_iter().map(|(path, _)| path).collect();
        let listed: BTreeSet<String> = backend.file_names(&func).into_iter().collect();
        assert_eq!(written, listed, "{name}: generate_files and file_names disagree");
        checked += 1;
    }
    assert!(common::sweep_filtered() || checked >= 200, "only {checked} functions checked");
}
