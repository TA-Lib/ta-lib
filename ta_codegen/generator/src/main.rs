use ta_codegen_lib::backends;
use ta_codegen_lib::emit::{copy_if_changed, write_if_changed};
use ta_codegen_lib::formatter;
use ta_codegen_lib::helper_registry::HelperRegistry;
use ta_codegen_lib::internal_error_ids;
use ta_codegen_lib::ir;
use ta_codegen_lib::naming;
use ta_codegen_lib::parser;
use ta_codegen_lib::registry::Registry;
use ta_codegen_lib::server_gen;

use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// Find the repository root — the directory containing the `ta_codegen/input/`
/// marker — so the binary is callable from any working directory.
///
/// Resolved in order, first marker hit wins:
///   1. `TA_CODEGEN_ROOT` env var (explicit override; errors if it's wrong);
///   2. walking up from the running binary's own location (`current_exe`), which
///      is CWD-independent and survives the repo being moved/renamed (the binary
///      moves with it);
///   3. walking up from the current working directory (fallback for unusual
///      setups, e.g. the binary copied out of the repo tree).
fn repo_root() -> PathBuf {
    const MARKER: &str = "ta_codegen/input";

    // 1. Explicit override wins; if set but wrong, fail loudly rather than guess.
    if let Ok(root) = std::env::var("TA_CODEGEN_ROOT") {
        let root = PathBuf::from(root);
        if root.join(MARKER).is_dir() {
            return root;
        }
        eprintln!(
            "error: TA_CODEGEN_ROOT={} does not contain {MARKER}/",
            root.display()
        );
        std::process::exit(1);
    }

    // 2. From the binary's directory, then 3. the current working directory.
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf));
    let candidates = [exe_dir, std::env::current_dir().ok()];
    for start in candidates.iter().flatten() {
        let mut dir: &Path = start;
        loop {
            if dir.join(MARKER).is_dir() {
                return dir.to_path_buf();
            }
            match dir.parent() {
                Some(parent) => dir = parent,
                None => break,
            }
        }
    }

    eprintln!("error: cannot find {MARKER}/ from the executable location or current directory.");
    eprintln!("       Run ta_codegen from within the ta-lib repository, or set TA_CODEGEN_ROOT.");
    std::process::exit(1);
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let command = args.get(1).map(|s| s.as_str()).unwrap_or("generate");
    match command {
        "generate" => {
            let func_filter = find_arg(&args, &["--func", "--function"]);
            let backend_filter = find_arg(&args, &["--backend"]);
            generate(func_filter.as_deref(), backend_filter.as_deref());
        }
        "generate-servers" => {
            let func_filter = find_arg(&args, &["--func", "--function"]);
            let backend_filter = find_arg(&args, &["--backend"]);
            generate_servers(func_filter.as_deref(), backend_filter.as_deref());
        }
        "generate-bench" => {
            let backend_filter = find_arg(&args, &["--backend"]);
            generate_bench(backend_filter.as_deref());
        }
        "build" => {
            let backend_filter = find_arg(&args, &["--backend"]);
            let servers_only = args.iter().any(|a| a == "--servers-only");
            build_servers(backend_filter.as_deref(), servers_only);
        }
        "build-libraries" => {
            let backend_filter = find_arg(&args, &["--backend"]);
            build_libraries(backend_filter.as_deref());
        }
        "generate-unfused-c" => match args.get(2) {
            Some(dir) => generate_unfused_c(Path::new(dir)),
            None => {
                eprintln!("error: generate-unfused-c takes the directory to write");
                std::process::exit(1);
            }
        },
        "bless-go-examples" => std::process::exit(bless_go_examples()),
        "format" => {
            let func_filter = find_arg(&args, &["--func", "--function"]);
            let check_only = args.iter().any(|a| a == "--check");
            std::process::exit(format(func_filter.as_deref(), check_only));
        }
        "stream-census" => {
            let seed = args.iter().any(|a| a == "--seed-yaml");
            std::process::exit(stream_census(seed));
        }
        _ => {
            eprintln!("Usage: ta_codegen <command> [options]");
            eprintln!();
            eprintln!("Commands:");
            eprintln!("  generate         Everything, all backends (default): libraries,");
            eprintln!("                   JSON-RPC servers, benches. No compiler/JDK/SDK needed");
            eprintln!("  generate-servers  Only the JSON-RPC servers (narrowing, for `build`)");
            eprintln!("  generate-bench   Only the direct-call C benchmark binary source");
            eprintln!("  build            Compile generated server source into executables");
            eprintln!("                   --servers-only skips the C benchmark binaries");
            eprintln!("  build-libraries  Build the publishable Java/C#/TypeScript/Go libraries and");
            eprintln!("                   run their suites (--backend=java,csharp,ts,go; JDK + unzip,");
            eprintln!("                   the .NET SDK, Node with npm and/or Go)");
            eprintln!("  generate-unfused-c DIR  The C functions with TypeScript's bodies, the");
            eprintln!("                   sources of ta_regtest_unfused (scripts/build.py runs it)");
            eprintln!("  bless-go-examples  Record what each Go example prints from the package");
            eprintln!("                   (Go on PATH), then regenerate");
            eprintln!("  format           Re-indent the ta_codegen/input/ C source of truth");
            eprintln!("  stream-census    Report the IR-derived streamability per function");
            eprintln!("                   (--seed-yaml writes `streaming: true` for clean functions)");
            eprintln!();
            eprintln!("Options for 'format':");
            eprintln!("  --func=NAME[,NAME,...]       Only format matching indicators (default: all)");
            eprintln!("  --check                      Report files that need formatting; write nothing");
            eprintln!();
            eprintln!("Options for 'generate' / 'generate-servers' / 'build':");
            eprintln!(
                "  --func=NAME[,NAME,...]      Only generate specified functions (default: all)"
            );
            eprintln!(
                "  --backend=NAME[,NAME,...]    Only generate specified backends (default: all)"
            );
            eprintln!("                               Backends: c, rust, java, csharp, ts");
            std::process::exit(1);
        }
    }
}

/// Wire parsed C source (guarded + optional private) into a FuncDef.
/// Thin alias for the shared implementation in `parser::c_source` (also used
/// by integration tests so fixtures wire exactly like production loads).
fn wire_parsed_source(func_def: &mut ir::FuncDef, parsed: &parser::c_source::ParsedCSource) {
    parser::c_source::wire_parsed_source(func_def, parsed);
}

/// Look up a `--flag=value` argument, accepting any of the given flag spellings
/// (e.g. both `--func` and `--function`).
fn find_arg(args: &[String], prefixes: &[&str]) -> Option<String> {
    for prefix in prefixes {
        let prefix_eq = format!("{}=", prefix);
        if let Some(a) = args.iter().find(|a| a.starts_with(&prefix_eq)) {
            return Some(a[prefix_eq.len()..].to_string());
        }
    }
    None
}

/// Recursively collect `*.c` files under `dir`.
fn collect_c_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_c_files(&path, out);
        } else if path.extension().is_some_and(|e| e == "c") {
            out.push(path);
        }
    }
}

/// Re-indent the `ta_codegen/input/` C source of truth (see [`formatter`] for
/// the safety invariant). With `check_only`, nothing is written. Returns the
/// number of files scanned and the repo-relative paths that changed (or would
/// change), or an error message on an I/O or safety-check failure.
///
/// This is the shared core behind both the `format` subcommand and the
/// automatic pre-pass in [`generate`].
fn format_inputs(
    root: &Path,
    filters: Option<&[String]>,
    check_only: bool,
) -> Result<(usize, Vec<PathBuf>), String> {
    let base = root.join("ta_codegen/input");
    let mut files = Vec::new();
    collect_c_files(&base, &mut files);
    files.sort();

    let mut scanned = 0usize;
    let mut changed = Vec::new();
    for path in &files {
        // Optional --func filter: substring match on the (lowercased) path.
        if let Some(fs) = filters {
            let hay = path.to_string_lossy().to_lowercase();
            if !fs.iter().any(|f| hay.contains(f.as_str())) {
                continue;
            }
        }
        scanned += 1;

        let original = std::fs::read_to_string(path)
            .map_err(|e| format!("cannot read {}: {e}", path.display()))?;
        let formatted = formatter::reindent_source(&original);

        // Belt-and-suspenders: never write output that changed anything but
        // whitespace / blank-line runs, even if a formatter bug slipped through.
        if !formatter::content_preserved(&original, &formatted) {
            return Err(format!(
                "refusing to write {} — non-whitespace change detected (bug)",
                path.display()
            ));
        }
        if formatted == original {
            continue;
        }
        if !check_only {
            write_if_changed(path, &formatted)
                .map_err(|e| format!("cannot write {}: {e}", path.display()))?;
        }
        changed.push(path.strip_prefix(root).unwrap_or(path).to_path_buf());
    }
    Ok((scanned, changed))
}

/// `format` subcommand: re-indent the input source of truth in place. Returns a
/// process exit code: 0 = success/clean; 1 = (with `--check`) files need
/// formatting, or an I/O / safety-check failure occurred.
fn format(func_filter: Option<&str>, check_only: bool) -> i32 {
    let root = repo_root();
    let filters: Option<Vec<String>> =
        func_filter.map(|f| f.split(',').map(|s| s.trim().to_lowercase()).collect());

    match format_inputs(&root, filters.as_deref(), check_only) {
        Ok((scanned, changed)) => {
            let verb = if check_only { "would reformat" } else { "reformatted" };
            for rel in &changed {
                println!("{verb} {}", rel.display());
            }
            if check_only && !changed.is_empty() {
                eprintln!(
                    "{} of {scanned} input file(s) need formatting (run `ta_codegen format`)",
                    changed.len()
                );
                return 1;
            }
            if check_only {
                println!("all {scanned} input file(s) already formatted");
            } else {
                println!("formatted {} of {scanned} input file(s)", changed.len());
            }
            0
        }
        Err(msg) => {
            eprintln!("error: {msg}");
            1
        }
    }
}

/// `stream-census`: print each function's IR-derived streamability (tier,
/// state size — all derived, never authored) and audit the `streaming: true`
/// declarations. This is the stage-0 tool from docs/streaming-api-design.md
/// and the audit trail when a batch rewrite changes a function's shape.
///
/// `--seed-yaml` inserts `streaming: true` (before the `inputs:` key) into
/// the YAML of every function that analyzes clean and has no declaration
/// yet. Exit code 1 when any declared function is no longer streamable.
fn stream_census(seed_yaml: bool) -> i32 {
    let root = repo_root();
    let funcs = load_func_defs(None, &root);
    let lookup = ta_codegen_lib::streaming::FuncsLookup(&funcs);
    let mut derived_t1 = 0usize;
    let mut derived_t2 = 0usize;
    let mut derived_t3 = 0usize;
    let mut derived_t4 = 0usize;
    let mut derived_tc = 0usize;
    let mut mismatches = 0usize;
    let mut seeded = 0usize;

    for func in &funcs {
        // Reported for C. A `PRAGMA TA_ALT={STREAM,<lang>}` claim can give one
        // backend a different plan; the generate-time gate is what holds every
        // language to being streamable, so the census stays one line per function.
        let func = &func.resolved_for(ir::Lang::C);
        // Full validation (analysis + transition build) — the same gate
        // generate() enforces, so census can never seed a function the
        // emitter cannot actually build.
        match ta_codegen_lib::streaming::validate_streamable(func, &lookup) {
            Ok(plan) => {
                let status = if func.streaming { "streamed" } else { "candidate" };
                match &plan {
                    ta_codegen_lib::streaming::StreamPlan::Loop(m) => {
                        match m.tier {
                            ir::StreamTier::T1 => derived_t1 += 1,
                            ir::StreamTier::T2 => derived_t2 += 1,
                            ir::StreamTier::T3 => derived_t3 += 1,
                            ir::StreamTier::T4 => derived_t4 += 1,
                        }
                        println!(
                            "{:<10} {:<14} {} state={} lags={} outs={}",
                            status,
                            func.name,
                            m.tier.as_str(),
                            m.state.len(),
                            m.lags.len(),
                            m.outputs.len()
                        );
                    }
                    ta_codegen_lib::streaming::StreamPlan::Dispatch(dp) => {
                        derived_tc += 1;
                        println!(
                            "{:<10} {:<14} TC dispatch({}) arms={}/{} identity={}",
                            status,
                            func.name,
                            dp.param,
                            dp.arms.iter().filter(|a| a.supported).count(),
                            dp.arms.len(),
                            if dp.identity.is_some() { "yes" } else { "no" }
                        );
                    }
                    ta_codegen_lib::streaming::StreamPlan::Composed(cmp) => {
                        derived_tc += 1;
                        let producer = cmp
                            .producer
                            .as_ref()
                            .map_or("loopless".to_string(), |m| {
                                format!("loop/{}", m.tier.as_str())
                            });
                        let series = cmp.series.as_deref().unwrap_or("-");
                        let arm = match cmp.arm.as_ref().map(|a| &a.body) {
                            None => String::new(),
                            Some(ta_codegen_lib::streaming::ArmBody::Callee { callee, .. }) => format!(" arm={callee}"),
                            Some(ta_codegen_lib::streaming::ArmBody::Own(_)) => " arm=own".to_string(),
                        };
                        println!(
                            "{:<10} {:<14} TC composed({series}) producer={producer} subs={} inter={}{arm}",
                            status,
                            func.name,
                            cmp.subs.len(),
                            cmp.intermediates.len()
                        );
                    }
                    ta_codegen_lib::streaming::StreamPlan::DualMode(dm) => {
                        derived_tc += 1;
                        println!(
                            "{:<10} {:<14} TC dualmode modeA={}/state={} modeB={}/state={}",
                            status,
                            func.name,
                            dm.mode_a.tier.as_str(),
                            dm.mode_a.state.len(),
                            dm.mode_b.tier.as_str(),
                            dm.mode_b.state.len()
                        );
                    }
                    ta_codegen_lib::streaming::StreamPlan::PeriodBank(pb) => {
                        derived_tc += 1;
                        println!(
                            "{:<10} {:<14} TC period-bank callee={} min={} max={}",
                            status, func.name, pb.callee, pb.min_param, pb.max_param
                        );
                    }
                }
                if seed_yaml && !func.streaming {
                    let yaml_path = root
                        .join("ta_codegen/input")
                        .join(func.name.to_lowercase())
                        .join(format!("{}.yaml", func.name.to_lowercase()));
                    match seed_streaming_flag(&yaml_path) {
                        Ok(()) => seeded += 1,
                        Err(e) => {
                            eprintln!("error: cannot seed {}: {e}", yaml_path.display());
                            return 1;
                        }
                    }
                }
            }
            Err(e) => {
                if func.streaming {
                    mismatches += 1;
                    println!("MISMATCH {:<14} declared streaming but: {e}", func.name);
                } else {
                    println!("none       {:<14} -- {e}", func.name);
                }
            }
        }
    }
    println!(
        "\n{} functions: {derived_t1} derive T1, {derived_t2} derive T2, {derived_t3} derive T3, {derived_t4} derive T4, {derived_tc} derive TC dispatch, {mismatches} declaration mismatch(es){}",
        funcs.len(),
        if seed_yaml { std::format!(", {seeded} YAML(s) seeded") } else { String::new() }
    );
    i32::from(mismatches > 0)
}

/// Append `stream` to the single-line `flags: [...]` list of a function
/// YAML (the flag maps to TA_FUNC_FLG_STREAM like every other entry).
fn seed_streaming_flag(yaml_path: &Path) -> Result<(), String> {
    let content = std::fs::read_to_string(yaml_path).map_err(|e| e.to_string())?;
    let start = content
        .find("\nflags: [")
        .map(|p| p + 1)
        .or_else(|| content.starts_with("flags: [").then_some(0))
        .ok_or_else(|| "no single-line `flags: [...]` found".to_string())?;
    let line_end = content[start..]
        .find(']')
        .map(|p| start + p)
        .ok_or_else(|| "unterminated flags list".to_string())?;
    let inner = &content[start + "flags: [".len()..line_end];
    if inner.split(',').any(|f| f.trim() == "stream") {
        return Ok(()); // already flagged
    }
    let new_inner = if inner.trim().is_empty() {
        "stream".to_string()
    } else {
        format!("{inner}, stream")
    };
    let mut out = String::with_capacity(content.len() + 16);
    out.push_str(&content[..start]);
    out.push_str("flags: [");
    out.push_str(&new_inner);
    out.push_str(&content[line_end..]);
    write_if_changed(yaml_path, out).map_err(|e| e.to_string())
}

fn generate(func_filter: Option<&str>, backend_filter: Option<&str>) {
    let root = repo_root();
    let base = root.join("ta_codegen/input");

    // Keep the source of truth tidy: re-indent every input in place before
    // generating. This only ever changes indentation / whitespace / blank-line
    // runs (never semantics — the parser is whitespace-insensitive, so output is
    // unaffected), and only files that actually changed are rewritten.
    match format_inputs(&root, None, false) {
        Ok((_, changed)) if !changed.is_empty() => {
            println!("Formatted {} input file(s).", changed.len());
        }
        Ok(_) => {}
        Err(msg) => {
            eprintln!("error: input formatting failed: {msg}");
            std::process::exit(1);
        }
    }

    // Load indicator registry for cross-call resolution
    let registry = Registry::from_dir(&base);
    backends::go_examples::seed(&root);

    // Load helper registry for expression inlining
    let helper_registry = HelperRegistry::from_dir(&base);

    // Load enum definitions
    let enums_path = base.join("enums.yaml");
    let enums = if enums_path.exists() {
        parser::enums::load_enums(&enums_path)
    } else {
        HashMap::new()
    };

    // enums.yaml is the source of truth for FuncUnstId, but a couple of copies
    // are hand-maintained (not regenerated from it) and can silently drift —
    // notably the Rust crate enum template. Fail loudly here rather than let a
    // rename half-propagate (e.g. the MFI/IMI -> UNUSED reclassification, which
    // otherwise broke the Rust server build against a stale variant name).
    verify_hand_maintained_funcunstid(&enums, &root);

    // Discover all function definition directories
    let mut func_dirs: Vec<_> = std::fs::read_dir(&base)
        .expect("Cannot read ta_codegen/input directory")
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .collect();
    func_dirs.sort_by_key(|e| e.file_name());

    let filter_names: Option<Vec<String>> =
        func_filter.map(|f| f.split(',').map(|s| s.trim().to_uppercase()).collect());

    let backends_to_run: Vec<&str> = match backend_filter {
        Some(b) => b.split(',').map(|s| s.trim()).collect(),
        None => backends::all_names(),
    };

    // Everything both up-front gates need, and the same list `all_funcs` uses on
    // the `--func` path below: every definition, fully wired from its .c.
    let all_defs = load_all_yaml_defs(&base);

    // Naming gate — before anything else, because a name no backend can render
    // is a defect in the source of truth rather than in any one output. Checked
    // against every backend at once, so a C-only build cannot pass a name that
    // Rust, Java or C# would choke on (`base` is a C# keyword and nothing
    // else's). See `naming.rs`.
    if let Err(errors) = naming::validate_all(&all_defs, &helper_registry) {
        for e in &errors {
            eprintln!("error: {e}");
        }
        eprintln!("       (a name must be a legal identifier in every backend: see ta_codegen/generator/src/naming.rs)");
        std::process::exit(1);
    }

    if let Err(errors) = ta_codegen_lib::stability::validate_unstable_reads(&all_defs, &helper_registry, &enums) {
        for e in &errors {
            eprintln!("error: {e}");
        }
        std::process::exit(1);
    }

    // Documentation gate — before the stale-file clean and before any backend
    // writes. The website renders every function's `## Parameters` from its .md
    // joined to the YAML, so a section that disagrees with the YAML is caught
    // while the tree is still untouched; failing later would abort with
    // `src/ta_func/*.c` already deleted by the clean below. Validates every function
    // regardless of `--func`, because the website is regenerated in full either way.
    // Same fail-fast shape as the streaming gate in Phase 1.
    if let Err(errors) = backends::docs_site::validate_docs(&all_defs, &root) {
        for e in &errors {
            eprintln!("error: {e}");
        }
        eprintln!("       (documentation input: see docs/ta_codegen_input_doc.md)");
        std::process::exit(1);
    }

    let out_base = root.join("ta_codegen/output");

    // Phase 1: Load all FuncDefs
    let mut generated_funcs: Vec<ir::FuncDef> = Vec::new();

    for entry in &func_dirs {
        let dir = entry.path();
        let func_name_lower = entry.file_name().to_string_lossy().to_string();

        if let Some(ref names) = filter_names {
            if !names.iter().any(|n| n == &func_name_lower.to_uppercase()) {
                continue;
            }
        }

        if parser::yaml::is_reserved_dir(&func_name_lower) {
            continue;
        }

        let yaml_path = dir.join(format!("{}.yaml", func_name_lower));
        let c_path = dir.join(format!("{}.c", func_name_lower));

        if !yaml_path.exists() {
            eprintln!("Skipping {}: missing .yaml file", func_name_lower);
            continue;
        }

        if !c_path.exists() {
            eprintln!("Skipping {}: missing .c file", func_name_lower);
            continue;
        }

        let mut func_def = parser::yaml::parse_yaml(&yaml_path);
        let parsed = parser::c_source::parse_c_source(&c_path);
        wire_parsed_source(&mut func_def, &parsed);

        // Streaming maintenance-coupling gate (docs/streaming-api-design.md):
        // a YAML-declared tier must match the IR-derived shape, so a batch
        // rewrite that breaks stream analyzability fails HERE, not at release.
        // Run it once per language: a `PRAGMA TA_ALT={STREAM,<lang>}` claim can
        // hand one backend a different body, so "streamable" is a per-language
        // property.
        if func_def.streaming {
            for lang in ir::ALL_LANGS {
                let resolved = func_def.resolved_for(lang);
                if let Err(e) = ta_codegen_lib::streaming::validate_streamable(&resolved, &registry)
                {
                    eprintln!("error: [{}] {e}", lang.as_str());
                    eprintln!("       (run `ta_codegen stream-census` for the full audit)");
                    std::process::exit(1);
                }
            }
        }

        // Canonical documentation (third sibling input file) — feeds the rustdoc
        // backend; the website backend reads the .md itself.
        let doc_path = dir.join(format!("{}.md", func_name_lower));
        func_def.doc = parser::doc_md::parse_doc_md(&doc_path);
        if func_def.doc.is_none() {
            eprintln!("Warning: {func_name_lower}: missing {func_name_lower}.md documentation");
        }

        generated_funcs.push(func_def);
    }

    // For cross-function outputs (func_list, Makefile.am), use all definitions
    // regardless of --func filter. Reuse already-parsed data when unfiltered.
    let all_funcs: &[ir::FuncDef] = if func_filter.is_some() {
        &all_defs
    } else {
        &generated_funcs
    };

    // Phase 2: Generate output for each backend
    //
    // The C backend hands every internal-error guard it emits a site id from
    // this ledger, so it has to be in memory before the first C file and back
    // on disk after the last. See `internal_error_ids`.
    let site_ids_path = root.join("ta_codegen/input/internal_error_ids.yaml");
    internal_error_ids::load(&site_ids_path);
    for func_def in &generated_funcs {
        for backend in &backends_to_run {
            generate_backend(func_def, backend, &enums, &registry, &helper_registry, &out_base);
        }
    }
    // Prune only when this run actually re-emitted every C file: any other run
    // leaves most keys unasked-for, and dropping those would free ids that are
    // still live in the tree.
    internal_error_ids::save(
        &site_ids_path,
        func_filter.is_none() && backends_to_run.contains(&"c"),
    );

    // Drop per-function files for indicators that no longer exist. Only when
    // generating all functions (no filter), so a --func run cannot remove files
    // for functions it is not regenerating.
    //
    // Ordering is load-bearing on three sides; do not move this call. It sits:
    //
    // BELOW Phase 1, which only parses and validates, so every gate that can
    // `process::exit` (naming, docs, the per-function streaming gate) runs while
    // the tree is still intact. Above it, a gate that fires aborts with every
    // per-function file already deleted, `src/ta_func/*.c` among them, leaving
    // the shipped library gutted on a merely rejected input.
    //
    // ABOVE the server generation, which splices per-function fragments off
    // disk: a fragment for a dropped indicator has to be gone before anything
    // reads that directory.
    //
    // BELOW Phase 2, which is what lets an unchanged file keep its mtime -- see
    // `emit::write_if_changed`. Deleting first and rewriting tells cargo, CMake
    // and the gcc server build that every indicator changed on every run.
    if func_filter.is_none() {
        for backend in &backends_to_run {
            remove_stale_generated_files(&out_base, backend, &generated_funcs);
        }
    }

    // The Rust crate scaffolding (Cargo.toml, lib.rs, README.md, mod.rs) is a
    // cross-function output: always built from ALL definitions so a filtered
    // `--func=X` run cannot rewrite mod.rs down to the filtered subset and
    // break the crate.
    if backends_to_run.contains(&"rust") {
        let templates = root.join("ta_codegen/generator/templates/rust");
        generate_rust_crate_scaffolding(&out_base, all_funcs, &templates, &enums);
    }

    backends::func_list::generate(all_funcs, &root.join("ta_func_list.txt"));
    backends::func_api_xml::generate(all_funcs, &root.join("ta_func_api.xml"));

    // Website pages for ta-lib.org — generated into docs/ (NOT ta_codegen/output),
    // one page per function from its ta_codegen/input/<name>/<name>.md source.
    backends::docs_site::generate(all_funcs, &enums, &root);

    // The verified copies of the pages' samples, whole-corpus like the pages.
    if backends_to_run.contains(&"c") {
        backends::c_examples::write(all_funcs, &enums, &root.join("src/tools/ta_examples/ta_examples.c"));
    }
    if backends_to_run.contains(&"java") {
        backends::java_examples::write(
            all_funcs,
            &enums,
            &root.join("ta_codegen/output/java/library/src/test/java/io/github/talib/test/ExamplesTest.java"),
        );
    }
    if backends_to_run.contains(&"csharp") {
        backends::csharp_examples::write(
            all_funcs,
            &enums,
            &root.join("ta_codegen/output/csharp/library/test/ExamplesTest.g.cs"),
        );
    }
    backends::refdata_gen::generate(all_funcs, &root);

    // Generated regions inside otherwise hand-written website pages (e.g. the
    // unstable-period function list, kept in step with the FuncUnstId enum).
    backends::docs_patch::generate(&enums, &root);

    // Generate the Rust abstract/introspection registry from the full function set.
    if backends_to_run.contains(&"rust") {
        backends::rust_abstract::generate(
            all_funcs,
            &enums,
            &out_base,
            &root.join("ta_codegen/input/rust_func_ids.yaml"),
        );
    }

    // The Rust phantom-I/O probe (issue #235). Whole-corpus like the registry
    // above: a filtered `--func=X` run must not shrink the sweep to one
    // function, which is the one way a negative-space gate fails open.
    if backends_to_run.contains(&"rust") {
        backends::rust_phantom_io::generate(all_funcs, &enums, &out_base);
    }

    // Whole-corpus, like the probe above: a `--func=X` run must not shrink it.
    if backends_to_run.contains(&"rust") {
        backends::wasm::generate(all_funcs, &enums, &root);
    }

    // Generate Makefile.am and copy C library files when C is one of the backends
    if backends_to_run.contains(&"c") {
        backends::makefile_am::generate(all_funcs, &root.join("src/ta_func/Makefile.am"));
        backends::cmake_lists::generate(all_funcs, &root.join("CMakeLists.txt"));

        let c_lib_src = root.join("ta_codegen/generator/templates/c");
        let c_dir = root.join("ta_codegen/output/c/tools");
        std::fs::create_dir_all(&c_dir).unwrap();
        // Single-entry file list, kept as a loop to match the sibling copy loops below.
        #[allow(clippy::single_element_loop)]
        for filename in &["ta_lib_types.h"] {
            let src = c_lib_src.join(filename);
            if src.exists() {
                let dest = c_dir.join(filename);
                copy_if_changed(&src, &dest).unwrap();
                println!("  Copied {filename} -> {}", dest.display());
            }
        }

        // ta_common (ta_global/ta_retcode/ta_version + headers) and
        // ta_func/ta_utility.{c,h} are hand-written and stay in `src/` (canonical
        // cutover option B). The generated C lib lives in `src/` too, so the
        // servers/unity build directly against `src/...` — no copy into output/c.

        // Generate the private stream header into src/ta_func/ (alongside the
        // generated indicators). NOT installed. Remove the two headers it
        // superseded so a stale copy cannot satisfy an include.
        let stream_h = server_gen::generate_c_stream_private_header(all_funcs);
        let stream_path = root.join("src/ta_func").join("ta_func_stream_private.h");
        write_if_changed(&stream_path, &stream_h).unwrap();
        println!("  ta_func_stream_private.h -> {}", stream_path.display());
        for stale in [
            root.join("include").join("ta_func_unguarded.h"),
            root.join("src/ta_func").join("ta_func_private.h"),
        ] {
            if stale.exists() {
                std::fs::remove_file(&stale).unwrap();
                println!("  removed superseded header {}", stale.display());
            }
        }

        // Generate ta_abstract layer from YAML definitions
        backends::ta_abstract_c::generate(all_funcs, &enums, &out_base);

        // Generate the four-variant dispatcher ta_regtest's variant-parity gate
        // drives (issue #137). A header, so neither source list needs an entry.
        backends::variant_frame::generate(all_funcs, &enums, &root);

        // Generate the in-process streaming dispatcher (issue #256's L2/L3):
        // TA_<N>_Open / _OpenAndFill / _Close, native C types only, compiled
        // straight into ta_regtest — never a separate server process.
        backends::stream_frame::generate(all_funcs, &root, &registry);

        backends::meta_frame::generate(all_funcs, &root);

        backends::runtime_info::generate_regtest_header(&root);

        // Take over gen_code's two remaining C-side scalar generators:
        //   - the FuncUnstId enum (GENCODE SECTION 1) in the public header ta_defs.h
        //   - the TA_SetRetCodeInfo table in ta_common/ta_retcode.c (from the csv)
        backends::ta_defs::generate(all_funcs, &enums, &root.join("include/ta_defs.h"));
        backends::retcode::generate(
            &root.join("ta_codegen/generator/templates/c/ta_retcode.c.template"),
            &root.join("src/ta_common/ta_retcode.csv"),
            &root.join("src/ta_common/ta_retcode.c"),
        );
    }

    // Take over gen_code's Java role: generate the shipped Java library files into
    // java/library/src/main/java/io/github/talib/ (the Rust/C# bindings have no
    // canonical home and stay under ta_codegen/output/, but Java — like C — is a
    // shipped product). The Maven standard layout (src/main/java + src/test/java)
    // is what pom.xml publishes from: it keeps the test package out of the shipped
    // jar, the sources jar and the javadoc by directory, with no per-plugin
    // exclusion list to keep in step.
    if backends_to_run.contains(&"java") {
        let java_pkg = root.join("ta_codegen/output/java/library/src/main/java/io/github/talib");
        // FuncUnstId.java + MAType.java depend only on enums.yaml — always safe
        // to regenerate.
        backends::java_enums::generate(&enums, &java_pkg.join("FuncUnstId.java"));
        backends::java_enums::generate_matype(&enums, &java_pkg.join("MAType.java"));
        backends::java_enums::generate_ema_variation(&enums, &java_pkg.join("EMAVariation.java"));
        // Core.java's GENCODE section splices ALL indicators into a single file,
        // so only regenerate on a full (unfiltered) run — a --func subset would
        // drop every other indicator's methods.
        if func_filter.is_none() {
            backends::java_shipped::generate_core(
                &generated_funcs,
                &enums,
                &registry,
                &helper_registry,
                &java_pkg.join("Core.java"),
            );
            // The shipped introspection registry, from the same rows the
            // JSON-RPC server's table renders (so the two cannot disagree).
            backends::java_metadata::generate(
                &generated_funcs,
                &enums,
                &root.join("ta_codegen/output/java/library/src/main/java"),
            );
        } else {
            println!(
                "  (skipping shipped Core.java + metadata registry — needs a full \
                 generate without --func)"
            );
        }
    }

    // Shipped C# library enums. Everything generated lives under library/src/
    // (per-indicator Core_*.cs files land there via the backend's out_subdir);
    // the hand-written scaffolding stays in library/. The per-indicator partial
    // classes need no `--func` guard — one file per indicator, so a subset is
    // correct rather than destructive.
    if backends_to_run.contains(&"csharp") {
        let csharp_src = root.join("ta_codegen/output/csharp/library/src");
        std::fs::create_dir_all(&csharp_src).unwrap();
        backends::csharp_enums::generate(&enums, &csharp_src.join("FuncUnstId.cs"));
        backends::csharp_enums::generate_matype(all_funcs, &enums, &csharp_src.join("MAType.cs"));
        backends::csharp_enums::generate_ema_variation(&enums, &csharp_src.join("EMAVariation.cs"));
        // The catalogue IS whole-corpus, so it renders `all_funcs` rather than
        // the filtered set — the same source `rust_abstract` uses. Java's
        // registry instead SKIPS under `--func` because its Core.java splice
        // would drop every other indicator; here there is nothing to drop, and
        // rendering the full corpus is strictly better than skipping: a
        // `generate --func=SMA` followed by `build.py servers` would otherwise
        // leave a catalogue whose entries the server's own
        // `FunctionCatalog.Default[name]` lookups no longer find.
        backends::csharp_metadata::generate(all_funcs, &enums, &csharp_src.join("metadata"));
    }

    // The TS library: per-indicator modules need no `--func` guard (one file
    // each), but the barrel, the enums, the abstract registry and the package
    // manifest are whole-corpus, so they render `all_funcs`.
    if backends_to_run.contains(&"ts") {
        let ts_lib = root.join("ta_codegen/output/ts/library");
        std::fs::create_dir_all(ts_lib.join("src")).unwrap();
        backends::ts_enums::generate(all_funcs, &enums, &ts_lib.join("src/enums.ts"));
        backends::ts::generate_package_files(all_funcs, &root, &ts_lib);
        backends::ts_abstract::generate(all_funcs, &enums, &ts_lib.join("src/abstract"));
        backends::ts_doc::write_example_tests(all_funcs, &enums, &ts_lib.join("test/gen"));
        let core_readers = backends::ts_engine::core_readers(all_funcs, &enums, &registry, &helper_registry);
        backends::ts_engine::generate(all_funcs, &enums, &core_readers, &root, &ts_lib);
        backends::ts_engine::generate_function_entries(all_funcs, &ts_lib);
        backends::ts_engine::generate_parity_test(all_funcs, &enums, &core_readers, &ts_lib.join("test"));
        backends::ts_engine::generate_routing_test(all_funcs, &root, &ts_lib.join("test"));
    }

    // The Go module's whole-corpus files: the manifest, the enums, the examples
    // and the abstract package.
    if backends_to_run.contains(&"go") {
        let go_dir = out_base.join("go");
        std::fs::create_dir_all(&go_dir).unwrap();
        write_if_changed(go_dir.join("go.mod"), backends::go::GO_MOD).unwrap();
        backends::go_enums::generate(all_funcs, &enums, &go_dir.join("enums.go"));
        backends::go_examples::write(all_funcs, &enums, &go_dir.join("example_test.go"));
        backends::go_abstract::generate(all_funcs, &enums, &go_dir.join("abstract"));
    }

    // Whole-corpus, like the Rust probe above: a `--func=X` run must not shrink it.
    if backends_to_run.contains(&"ts") {
        let ts_test = root.join("ta_codegen/output/ts/library/test");
        backends::ts_phantom_io::generate(all_funcs, &enums, &ts_test);
    }

    // The JSON-RPC servers and the C benches, last: the Java server inlines the
    // per-function fragments this run just rewrote, so it has to read them after
    // the clean.
    //
    // They have their own subcommands (`generate-servers`, `generate-bench`)
    // because `build.py servers` / `regtest.py` regenerate them alone, without a
    // full `generate`. That is a narrowing, not a separate ownership: everything
    // committed under `output/` is written by `generate` and pinned by
    // "regenerate, then `git status` must be clean". Leaving them out is how a
    // stale `TaCodegenServe.java` reached dev (#211).
    //
    // Writing them needs no JDK and no .NET SDK — it is text emission from the
    // same IR the shipped libraries render. Those toolchains are what COMPILES a
    // server (`build`), and only for the backends actually requested.
    if func_filter.is_none() {
        generate_servers(None, backend_filter);
        if backends_to_run.contains(&"c") {
            generate_bench(Some("c"));
        }
    } else {
        // Same reason Core.java skips above: one file per corpus, so a subset
        // would drop every function the filter excluded.
        println!(
            "  (skipping the JSON-RPC servers + C benches — whole-corpus files, \
             need a full generate without --func)"
        );
    }
}

/// Load all YAML function definitions (no C source parsing, no filter).
/// Used for cross-function outputs like `ta_func_list.txt`.
fn load_all_yaml_defs(base: &Path) -> Vec<ir::FuncDef> {
    let mut dirs: Vec<_> = std::fs::read_dir(base)
        .expect("Cannot read ta_codegen/input directory")
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .collect();
    dirs.sort_by_key(|e| e.file_name());

    let mut funcs = Vec::new();
    for entry in &dirs {
        let dir = entry.path();
        let dir_name = entry.file_name().to_string_lossy().to_string();

        if parser::yaml::is_reserved_dir(&dir_name) {
            continue;
        }

        let yaml_path = dir.join(format!("{}.yaml", dir_name));
        if yaml_path.exists() {
            let mut func_def = parser::yaml::parse_yaml(&yaml_path);
            // Wire the parsed .c source too: cross-function artifacts written
            // from this list need the source-derived fields — has_explicit_private,
            // the private extra params, and `streaming`. A YAML-only def silently
            // dropped declarations from the shared header on every --func=X run.
            let c_path = dir.join(format!("{}.c", dir_name));
            if c_path.exists() {
                let parsed = parser::c_source::parse_c_source(&c_path);
                wire_parsed_source(&mut func_def, &parsed);
            }
            funcs.push(func_def);
        }
    }

    funcs
}

fn load_func_defs(func_filter: Option<&str>, root: &Path) -> Vec<ir::FuncDef> {
    let base = root.join("ta_codegen/input");

    let mut func_dirs: Vec<_> = std::fs::read_dir(&base)
        .expect("Cannot read ta_codegen/input directory")
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .collect();
    func_dirs.sort_by_key(|e| e.file_name());

    let filter_names: Option<Vec<String>> =
        func_filter.map(|f| f.split(',').map(|s| s.trim().to_uppercase()).collect());

    let mut funcs = Vec::new();

    for entry in &func_dirs {
        let dir = entry.path();
        let func_name_lower = entry.file_name().to_string_lossy().to_string();

        if let Some(ref names) = filter_names {
            if !names.iter().any(|n| n == &func_name_lower.to_uppercase()) {
                continue;
            }
        }

        if parser::yaml::is_reserved_dir(&func_name_lower) {
            continue;
        }

        let yaml_path = dir.join(format!("{}.yaml", func_name_lower));
        let c_path = dir.join(format!("{}.c", func_name_lower));

        if !yaml_path.exists() || !c_path.exists() {
            continue;
        }

        let mut func_def = parser::yaml::parse_yaml(&yaml_path);
        let parsed = parser::c_source::parse_c_source(&c_path);
        wire_parsed_source(&mut func_def, &parsed);

        funcs.push(func_def);
    }

    funcs
}

fn generate_servers(func_filter: Option<&str>, backend_filter: Option<&str>) {
    let root = repo_root();
    let funcs = load_func_defs(func_filter, &root);

    if funcs.is_empty() {
        eprintln!("No function definitions found");
        std::process::exit(1);
    }

    let backends_to_run: Vec<&str> = match backend_filter {
        Some(b) => b.split(',').map(|s| s.trim()).collect(),
        None => backends::all_names(),
    };

    let out_base = root.join("ta_codegen/output");

    // enums.yaml is the source of truth for FuncUnstId; pass it so the Java and
    // Rust servers emit their FuncUnstId enum / id map from it instead of a
    // hand-maintained copy that can silently drift.
    let enums = {
        let enums_path = root.join("ta_codegen/input/enums.yaml");
        if enums_path.exists() {
            parser::enums::load_enums(&enums_path)
        } else {
            HashMap::new()
        }
    };

    // The server FuncUnstId enums are emitted from enums.yaml below; the Rust
    // crate enum is a hand-maintained copy, so guard it here too (this command
    // can run without `generate`, e.g. `build.py servers`).
    // The repo root, not the input dir: the callee appends the template's full
    // repo-relative path, so an input-relative root made it read a path that
    // never exists and return silently, leaving this call site inert (#144).
    verify_hand_maintained_funcunstid(&enums, &root);

    for backend in &backends_to_run {
        match backends::get(backend) {
            Some(b) => b.generate_server(&funcs, &enums, &out_base),
            // Hard error: a typo'd --backend must not read as "generated nothing, fine".
            None => {
                eprintln!(
                    "Error: unknown backend '{}' (valid: {}).",
                    backend,
                    backends::all_names().join(", ")
                );
                std::process::exit(1);
            }
        }
    }

    println!(
        "Server source files generated for {} function(s).",
        funcs.len()
    );
}

fn generate_bench(backend_filter: Option<&str>) {
    let root = repo_root();
    let funcs = load_func_defs(None, &root);
    if funcs.is_empty() {
        eprintln!("No function definitions found");
        std::process::exit(1);
    }
    let backends: Vec<&str> = match backend_filter {
        Some(b) => b.split(',').map(|s| s.trim()).collect(),
        None => vec!["c"],
    };
    let out_base = root.join("ta_codegen/output");
    for backend in &backends {
        if *backend == "c" {
            let dir = out_base.join("c/tools");
            std::fs::create_dir_all(&dir).unwrap();
            ta_codegen_lib::bench_gen::write_c_bench(&funcs, &dir);
            ta_codegen_lib::bench_gen::write_c_stream_bench(&funcs, &dir);
            ta_codegen_lib::bench_gen::write_c_icount_bench(&funcs, &dir);
        } else {
            eprintln!("generate-bench: unsupported backend '{}' (only 'c' is supported)", backend);
        }
    }
}

/// Optimization/link flags shared by the C server, C bench, and shared-library
/// builds (centralized so they cannot drift). `-ffp-contract=off` is load-bearing
/// for the FMA contract (PR #96), matching the CMake/autotools library build:
/// without it the single-TU `target_clones` `.fma` clone auto-contracts the
/// un-fused `a*b+c` sites, breaking bitwise batch-vs-stream stream_verify.
///
/// `-fno-math-errno` (issue #192) also matches those builds. It frees `sqrt()`
/// from the ISO C obligation to set `errno`, which is the only reason GCC kept
/// it scalar and out of vectorized loops; the library never reads `errno`. It
/// cannot change a computed value, so it does not weaken the bitwise gates these
/// binaries feed — but it is not free of observable effects: see the FE_INVALID
/// note in CMakeLists.txt.
const COMMON_GCC_FLAGS: &[&str] = &[
    "-lm",
    "-O3",
    "-DNDEBUG",
    "-ffp-contract=off",
    "-fno-math-errno",
    "-Wno-parentheses-equality",
];

/// The `-flto` spelling for `concurrent` heavy compiles running at once:
/// each gets its share of the caller's `TA_BUILD_JOBS` budget, where `auto`
/// would give every link one LTRANS job per CPU. Clang takes no count and runs
/// no parallel LTRANS for one TU, so it keeps `auto`.
///
/// Every gcc here must drop the MAKEFLAGS family from its environment: gcc 14's
/// LTO stage hangs on an inherited pipe jobserver.
fn gcc_lto_flag(concurrent: usize) -> String {
    let is_clang = std::process::Command::new("gcc")
        .arg("--version")
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).contains("clang"))
        .unwrap_or(false);
    if is_clang {
        return "-flto=auto".to_string();
    }
    let jobs = std::env::var("TA_BUILD_JOBS")
        .ok()
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or_else(|| std::thread::available_parallelism().map_or(4, |n| n.get()));
    format!("-flto={}", (jobs / concurrent.max(1)).max(1))
}

fn gcc_command() -> std::process::Command {
    let mut cmd = std::process::Command::new("gcc");
    cmd.env_remove("MAKEFLAGS").env_remove("MFLAGS").env_remove("CARGO_MAKEFLAGS");
    cmd
}

/// `-falign-functions=64 -falign-loops=64` on x86 hosts, as the CMake and autotools
/// builds add them (issue #437), so these builds align code the way the library
/// does. Clang drops `-falign-loops` under `-flto`: where `gcc` is clang they keep
/// its default loop alignment.
const X86_GCC_FLAGS: &[&str] = if cfg!(any(target_arch = "x86_64", target_arch = "x86")) {
    &["-falign-functions=64", "-falign-loops=64"]
} else {
    &[]
};

/// Verify the hand-maintained Rust `FuncUnstId` enum matches enums.yaml.
///
/// enums.yaml is the source of truth for `FuncUnstId`; the C enum (`ta_defs.h`)
/// and the shipped Java enum are regenerated from it, but the Rust crate enum
/// lives in the hand-written template `ta_codegen/generator/templates/rust/types.rs`
/// and is copied with its code unchanged. If it drifts, the Rust server references a variant that no
/// longer exists (build failure) and the shipped Rust crate's enum diverges from the C
/// header. Fail loudly at generate time rather than let a rename half-propagate.
fn verify_hand_maintained_funcunstid(
    enums: &HashMap<String, ir::EnumDef>,
    root: &std::path::Path,
) {
    let Some(fu) = enums.get("FuncUnstId") else {
        return;
    };
    // The crate enum is the enums.yaml variants followed by the `ALL`
    // wildcard sentinel; keep it in the expected list so a misplaced/duplicated
    // sentinel (which would mis-size `[i32; ALL as usize]`) is caught.
    let mut expected: Vec<&str> = fu.variants.iter().map(|v| v.name.as_str()).collect();
    expected.push("ALL");

    let path = root.join("ta_codegen/generator/templates/rust/types.rs");
    let src = match std::fs::read_to_string(&path) {
        Ok(s) => s,
        Err(_) => return, // template absent in this checkout -- nothing to verify
    };

    let marker = "pub enum FuncUnstId {";
    let Some(start) = src.find(marker) else {
        eprintln!("Error: `{marker}` not found in {}", path.display());
        std::process::exit(1);
    };
    // Strip line/doc comments (`//`, `///`) BEFORE locating the closing brace, so
    // a `}` or stray token inside a comment cannot truncate the body or leak a
    // bogus variant.
    let stripped: String = src[start + marker.len()..]
        .lines()
        .map(|l| l.split("//").next().unwrap_or(l))
        .collect::<Vec<_>>()
        .join("\n");
    let Some(end) = stripped.find('}') else {
        eprintln!("Error: unterminated FuncUnstId enum in {}", path.display());
        std::process::exit(1);
    };

    // Variants are comma-separated; take each entry's leading identifier so an
    // explicit `= discriminant` or several variants on one line are handled, and
    // keep `ALL` in place (compared positionally against `expected`).
    let found: Vec<&str> = stripped[..end]
        .split(',')
        .map(str::trim)
        .filter(|e| !e.is_empty())
        .map(|e| {
            e.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                .next()
                .unwrap_or(e)
        })
        .filter(|s| !s.is_empty())
        .collect();

    // FuncUnstId::COUNT sizes the crate's unstable-period array. Nothing
    // interpolates the template's code, so the literal cannot be -- check it here
    // instead, or adding an indicator would leave the array one slot short. The
    // needle is anchored on the impl block, not on the declaration alone, which
    // other types in the crate also spell.
    let want_count = format!("pub(crate) const COUNT: usize = {};", fu.variants.len());
    let counted = src
        .find("impl FuncUnstId {")
        .and_then(|i| src[i..].find('}').map(|j| &src[i..i + j]))
        .is_some_and(|block| block.contains(&want_count));
    if !counted {
        eprintln!(
            "Error: FuncUnstId::COUNT in {} does not match enums.yaml.\n  expected: {}",
            path.display(),
            want_count
        );
        std::process::exit(1);
    }

    if found != expected {
        eprintln!(
            "Error: the hand-maintained Rust FuncUnstId enum has drifted from \
             enums.yaml (the source of truth).\n  file:     {}\n  expected: {:?}\n  \
             found:    {:?}\nUpdate that template's `pub enum FuncUnstId` to match \
             enums.yaml -- the C and shipped-Java enums regenerate automatically, but \
             this Rust one does not.",
            path.display(),
            expected,
            found
        );
        std::process::exit(1);
    }
}

/// One compile's result, printed only after every backend has finished so
/// concurrent builds never interleave their output.
struct BuildStep {
    label: String,
    log: String,
    status: String,
    ok: bool,
}

/// The two emits' proof: no shipped `.js` holds a comment but the one licence
/// notice, which opens `enums.js`, and every part of a function's
/// `.d.ts` keeps its TSDoc. Floored, so an empty `dist/` cannot pass.
fn check_dist_comments(dist: &Path) -> bool {
    let label = "  Checking dist/ for the one licence notice in the .js and the TSDoc in each function's .d.ts, once...";
    let mut js = Vec::new();
    collect_files(dist, "js", &[], &mut js);
    let mut dts = Vec::new();
    for part in backends::ts::Part::ALL {
        collect_files(&dist.join("func").join(part.dir()), "ts", &[], &mut dts);
    }
    let mut routed = Vec::new();
    collect_files(&dist.join("engine/func"), "ts", &[], &mut routed);
    let rel = |p: &PathBuf| p.strip_prefix(dist).unwrap_or(p).display().to_string();
    let notice = dist.join("enums.js");
    let mut bad: Vec<String> = js
        .iter()
        .filter(|p| {
            let text = std::fs::read_to_string(p).unwrap_or_default();
            let comments = usize::from(*p == &notice);
            (comments == 1 && (!text.starts_with("/*! TA-Lib | Copyright") || text.contains("import ")))
                || text.matches("/*").count() != comments
                || text.lines().any(|l| l.trim_start().starts_with("//"))
        })
        .map(rel)
        .collect();
    if !notice.is_file() {
        bad.push(rel(&notice));
    }
    bad.extend(
        dts.iter()
            .filter(|p| !std::fs::read_to_string(p).unwrap_or_default().contains("/**"))
            .map(rel),
    );
    bad.extend(
        routed
            .iter()
            .filter(|p| std::fs::read_to_string(p).unwrap_or_default().contains("/**"))
            .map(rel),
    );
    if js.len() < 240 || dts.len() < 600 || routed.len() < 200 {
        println!(
            "{label} FAILED ({} .js, {} func .d.ts, {} routed .d.ts; expected every module)",
            js.len(),
            dts.len(),
            routed.len()
        );
        return false;
    }
    if !bad.is_empty() {
        println!(
            "{label} FAILED ({}: {})",
            bad.len(),
            bad.iter().take(8).cloned().collect::<Vec<_>>().join(", ")
        );
        return false;
    }
    println!("{label} OK ({} .js, {} .d.ts, {} routed .d.ts)", js.len(), dts.len(), routed.len());
    true
}

/// Runs `cmd` with its stdout and stderr captured into one temp file, not a
/// pipe: a build server the tool leaves behind (MSBuild node reuse, the Roslyn
/// compiler server) inherits the handle, and reading a pipe to EOF would wait
/// on that daemon instead of on the build. Stdin is closed so a concurrent
/// child can never block on a prompt.
fn run_build_step(label: &str, tool: &str, cmd: &mut std::process::Command) -> BuildStep {
    use std::sync::atomic::{AtomicU32, Ordering};
    static SEQ: AtomicU32 = AtomicU32::new(0);
    let log_path = std::env::temp_dir().join(format!(
        "ta_codegen_build_{}_{}.log",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let spawned = std::fs::File::create(&log_path).and_then(|out| {
        let err = out.try_clone()?;
        cmd.stdin(std::process::Stdio::null())
            .stdout(out)
            .stderr(err)
            .status()
    });
    let log = std::fs::read(&log_path)
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .unwrap_or_default();
    let _ = std::fs::remove_file(&log_path);
    let (ok, status) = match spawned {
        Ok(s) if s.success() => (true, "OK".to_string()),
        Ok(s) => (false, format!("FAILED (exit {})", s.code().unwrap_or(-1))),
        Err(e) => (false, format!("FAILED (could not run {tool}: {e})")),
    };
    BuildStep {
        label: label.to_string(),
        log,
        status,
        ok,
    }
}

/// `with_rust` counts the concurrent Rust build when sizing gcc's LTO share.
/// cargo still draws on the whole budget, so the total can exceed it.
fn build_c(
    root: &Path,
    out_base: &Path,
    bin_dir: &Path,
    servers_only: bool,
    with_rust: bool,
) -> Vec<BuildStep> {
    let c_dir = out_base.join("c/tools");
    let include_dir = root.join("include");
    let src_dir = root.join("src");
    let ta_func_dir = src_dir.join("ta_func");
    let ta_common_dir = src_dir.join("ta_common");
    let ta_abstract_dir = src_dir.join("ta_abstract");
    let ta_frames_dir = ta_abstract_dir.join("frames");
    let ta_abstract_serve_dir = root.join("ta_codegen/generator/templates/c");
    // fuzz_data.h (shared seed-generator/hasher) for stream_verify.
    let ta_regtest_dir = src_dir.join("tools/ta_regtest");
    // bench_corpus.h (shared benchmark input corpus) for the benchmark binaries.
    let ta_bench_dir = src_dir.join("tools/ta_bench");
    let inc = |d: &Path| format!("-I{}", d.to_str().unwrap());
    let benches = ["ta_bench_cg.c", "ta_bench_stream.c"]
        .iter()
        .filter(|f| !servers_only && c_dir.join(f).exists())
        .count();
    let lto = gcc_lto_flag(1 + benches + usize::from(with_rust));

    let server = || {
        let src = c_dir.join("ta_codegen_serve.c");
        let dst = bin_dir.join("ta_codegen_serve_c");
        run_build_step(
            "C server",
            "gcc",
            gcc_command()
                .arg(&lto)
                .args(["-o", dst.to_str().unwrap(), src.to_str().unwrap()])
                .args([
                    inc(&c_dir),
                    inc(&ta_abstract_dir),
                    inc(&ta_frames_dir),
                    inc(&include_dir),
                    inc(&src_dir),
                    inc(&ta_func_dir),
                    inc(&ta_common_dir),
                    inc(&ta_abstract_serve_dir),
                    inc(&ta_regtest_dir),
                ])
                .args(COMMON_GCC_FLAGS)
                .args(X86_GCC_FLAGS),
        )
    };
    let bench = |label: &str, src_name: &str, dst_name: &str| {
        let src = c_dir.join(src_name);
        if servers_only || !src.exists() {
            return None;
        }
        let dst = bin_dir.join(dst_name);
        Some(run_build_step(
            label,
            "gcc",
            gcc_command()
                .arg(&lto)
                .args(["-o", dst.to_str().unwrap(), src.to_str().unwrap()])
                .args([
                    inc(&c_dir),
                    inc(&ta_bench_dir),
                    inc(&include_dir),
                    inc(&src_dir),
                    inc(&ta_func_dir),
                    inc(&ta_common_dir),
                ])
                .args(COMMON_GCC_FLAGS)
                .args(X86_GCC_FLAGS),
        ))
    };

    std::thread::scope(|s| {
        let cg = s.spawn(|| bench("C bench", "ta_bench_cg.c", "ta_bench_cg"));
        let stream = s.spawn(|| bench("C stream bench", "ta_bench_stream.c", "ta_bench_stream"));
        let mut steps = vec![server()];
        for (label, h) in [("C bench", cg), ("C stream bench", stream)] {
            match h.join() {
                Ok(step) => steps.extend(step),
                Err(_) => steps.push(panicked_step(label)),
            }
        }
        steps
    })
}

fn build_java(out_base: &Path, bin_dir: &Path) -> Vec<BuildStep> {
    let java_dir = out_base.join("java/tools");
    let class_dir = bin_dir.join("ta_codegen_java");
    // Wipe first. javac's implicit compilation off --source-path does NOT
    // reliably refresh a class that is already here, so an edited library
    // source could leave the server running the previous build's bytes, and
    // every Java gate would agree with it because they all drive this classpath.
    let _ = std::fs::remove_dir_all(&class_dir);
    std::fs::create_dir_all(&class_dir).ok();
    // The server's ta_abstract RPCs answer from the SHIPPED registry, so the
    // library's main source root is on the source path; never a server-private
    // table, or the abstract gate would never touch what ships.
    let lib_src = out_base.join("java/library/src/main/java");
    vec![run_build_step(
        "Java server",
        "javac",
        std::process::Command::new("javac").args([
            // The spliced public wrappers return `record OutRange`: a too-old
            // JDK fails here with a clear unsupported-release error.
            "--release",
            JAVA_RELEASE,
            "-nowarn",
            "--source-path",
            lib_src.to_str().unwrap(),
            "-d",
            class_dir.to_str().unwrap(),
            java_dir.join("TaCodegenServe.java").to_str().unwrap(),
            // Named: the server reads it only by reflection, which implicit
            // compilation off --source-path cannot see.
            lib_src.join("io/github/talib/BuildStamp.java").to_str().unwrap(),
        ]),
    )]
}

fn build_csharp(out_base: &Path, bin_dir: &Path) -> Vec<BuildStep> {
    let csharp_dir = out_base.join("csharp/tools");
    let csharp_out = bin_dir.join("ta_codegen_csharp");
    std::fs::create_dir_all(&csharp_out).ok();
    // The server csproj compiles the shipped library sources directly, so one
    // publish builds the managed indicators and the server.
    vec![run_build_step(
        "C# server",
        "dotnet",
        std::process::Command::new("dotnet").args([
            "publish",
            "-c",
            "Release",
            "-o",
            csharp_out.to_str().unwrap(),
            csharp_dir.to_str().unwrap(),
        ]),
    )]
}

/// npm and the tools it installs are `.cmd` shims on Windows, which a bare
/// program name does not resolve to.
fn npm_command() -> std::process::Command {
    std::process::Command::new(if cfg!(windows) { "npm.cmd" } else { "npm" })
}

fn ts_tool(ts_root: &Path, name: &str) -> PathBuf {
    ts_root.join("node_modules/.bin").join(if cfg!(windows) { format!("{name}.cmd") } else { name.to_string() })
}

/// The SHA-256 of `path`, hex, computed by the `node` the build uses anyway.
fn node_sha256(path: &Path) -> Option<String> {
    let out = std::process::Command::new("node")
        .args([
            "-e",
            "process.stdout.write(require('crypto').createHash('sha256')\
             .update(require('fs').readFileSync(process.argv[1])).digest('hex'))",
        ])
        .arg(path)
        .output()
        .ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// `npm ci` in the TS tooling root unless `node_modules/.ta-lock.sha256` holds
/// the lockfile's SHA-256. npm's own hidden lockfile never equals
/// `package-lock.json`, so comparing those two would reinstall on every build.
fn ensure_ts_tooling(ts_root: &Path) -> Option<BuildStep> {
    let lock = ts_root.join("package-lock.json");
    let stamp = ts_root.join("node_modules/.ta-lock.sha256");
    let want = node_sha256(&lock);
    if want.is_some() && std::fs::read_to_string(&stamp).ok().as_deref().map(str::trim) == want.as_deref() {
        return None;
    }
    let step = run_build_step(
        "TypeScript npm ci",
        "npm",
        npm_command()
            .args(["ci", "--no-audit", "--no-fund"])
            .current_dir(ts_root),
    );
    if step.ok {
        if let Some(sum) = want {
            let _ = std::fs::write(&stamp, sum);
        }
    }
    Some(step)
}

/// Never bare `tsc` or `npx tsc`: with no `node_modules`, npx fetches an
/// unrelated package named `tsc`.
fn build_ts(out_base: &Path, bin_dir: &Path) -> Vec<BuildStep> {
    let ts_root = out_base.join("ts");
    let mut steps = Vec::new();
    if let Some(step) = ensure_ts_tooling(&ts_root) {
        let ok = step.ok;
        steps.push(step);
        if !ok {
            return steps;
        }
    }
    let ts_out = bin_dir.join("ta_codegen_ts");
    let _ = std::fs::remove_dir_all(&ts_out);
    std::fs::create_dir_all(&ts_out).ok();
    std::fs::write(ts_out.join("package.json"), "{\"type\":\"module\"}\n").ok();
    steps.push(run_build_step(
        "TypeScript server",
        "tsc",
        std::process::Command::new(ts_tool(&ts_root, "tsc")).args([
            "-p",
            ts_root.join("tools").to_str().unwrap(),
            "--outDir",
            ts_out.to_str().unwrap(),
        ]),
    ));
    if steps.last().is_some_and(|s| s.ok) {
        // `--engine=wasm` loads the engine through the Node entry, which imports
        // the bytes module from beside the compiled runtime.
        let root = out_base.parent().and_then(Path::parent).expect("ta_codegen/output sits two levels below the root");
        steps.push(run_build_step(
            "TypeScript server's WASM bytes module from bin/ta_lib.wasm",
            "node",
            std::process::Command::new("node")
                .arg(root.join("scripts/ts_wasm_bytes.mjs"))
                .arg(ts_root.join("library"))
                .arg(ts_out.join("library/src")),
        ));
    }
    steps
}

fn build_rust(out_base: &Path, bin_dir: &Path) -> Vec<BuildStep> {
    let rust_dir = out_base.join("rust");
    let mut step = run_build_step(
        "Rust server",
        "cargo",
        std::process::Command::new("cargo")
            .args(["build", "--release", "--bin", "ta_codegen_serve"])
            .current_dir(&rust_dir),
    );
    if step.ok {
        let src = rust_dir.join("target/release/ta_codegen_serve");
        if let Err(e) = std::fs::copy(&src, bin_dir.join("ta_codegen_serve_rust")) {
            step.ok = false;
            step.status = format!("OK (build), FAILED (copy: {e})");
        }
    }
    vec![step]
}

/// Built beside its destination and renamed over it, so a server still running
/// from the previous build keeps its own file.
fn build_go(out_base: &Path, bin_dir: &Path) -> Vec<BuildStep> {
    let dst = bin_dir.join("ta_codegen_serve_go");
    let tmp = bin_dir.join("ta_codegen_serve_go.tmp");
    let mut step = run_build_step(
        "Go server",
        "go",
        go_command(&out_base.join("go/tools")).args(["build", "-o", tmp.to_str().unwrap(), "."]),
    );
    if step.ok {
        if let Err(e) = std::fs::rename(&tmp, &dst) {
            step.ok = false;
            step.status = format!("OK (build), FAILED (rename: {e})");
        }
    }
    vec![step]
}

fn panicked_step(label: &str) -> BuildStep {
    BuildStep {
        label: label.to_string(),
        log: String::new(),
        status: "FAILED (build thread panicked)".to_string(),
        ok: false,
    }
}

/// `servers_only` skips the two C benchmark binaries. They are the only extra
/// artifacts any backend arm builds, they are two more whole-library `-flto`
/// compiles (~3x the C server alone), and they share this function's `failures`
/// counter -- so a caller that wants a server to talk to would otherwise pay for
/// them and fail on a break that has nothing to do with it.
///
/// Backends build concurrently: each writes only its own directories (its
/// `bin/` entries and, for C# and Rust, its own `output/<lang>` build tree).
fn build_servers(backend_filter: Option<&str>, servers_only: bool) {
    let root = repo_root();
    let backends_to_build: Vec<&str> = match backend_filter {
        Some(b) => b.split(',').map(str::trim).collect(),
        None => backends::all_names(),
    };

    let out_base = root.join("ta_codegen/output");
    let bin_dir = root.join("bin");
    println!("  Building servers concurrently: {}", backends_to_build.join(", "));

    // None marks a backend name no arm recognises.
    let with_rust = backends_to_build.contains(&"rust");
    let results: Vec<(&str, Option<Vec<BuildStep>>)> = std::thread::scope(|s| {
        let handles: Vec<_> = backends_to_build
            .iter()
            .map(|&backend| {
                let (root, out_base, bin_dir) = (&root, &out_base, &bin_dir);
                let handle = s.spawn(move || match backend {
                    "c" => Some(build_c(root, out_base, bin_dir, servers_only, with_rust)),
                    "java" => Some(build_java(out_base, bin_dir)),
                    "csharp" => Some(build_csharp(out_base, bin_dir)),
                    "rust" => Some(build_rust(out_base, bin_dir)),
                    "ts" => Some(build_ts(out_base, bin_dir)),
                    "go" => Some(build_go(out_base, bin_dir)),
                    _ => None,
                });
                (backend, handle)
            })
            .collect();
        handles
            .into_iter()
            .map(|(backend, h)| {
                let steps = h
                    .join()
                    .unwrap_or_else(|_| Some(vec![panicked_step(&format!("{backend} server"))]));
                (backend, steps)
            })
            .collect()
    });

    // Track failures so we can exit non-zero. Without this a failed compile
    // would still exit 0, and ta_regtest would silently reuse the previously
    // built (stale) server binary: a real break reads as green.
    let mut failures: u32 = 0;
    for (backend, steps) in &results {
        // Counted as a failure: an unrecognised backend built nothing, and
        // exiting 0 here lets ta_regtest reuse a stale binary and read green.
        let Some(steps) = steps else {
            failures += 1;
            eprintln!("  Unknown backend: {backend}");
            continue;
        };
        for step in steps {
            print!("{}", step.log);
            if !step.log.is_empty() && !step.log.ends_with('\n') {
                println!();
            }
            println!("  Building {}... {}", step.label, step.status);
            if !step.ok {
                failures += 1;
            }
        }
    }

    if failures > 0 {
        eprintln!(
            "\nError: {failures} server build step(s) FAILED (see above). Refusing to \
             exit 0 -- otherwise ta_regtest silently reuses stale server binaries and a \
             real break reads as green."
        );
        std::process::exit(1);
    }
}

/// Build the publishable managed libraries (the artifacts users get) and run
/// their suites.
///
/// Deliberately not part of `build`: nothing drives the jar or the C# assembly
/// at run time, so a packaging break must red a job named for the artifact
/// rather than whichever parity gate happened to build it on the way past
/// (#428).
///
/// Selecting no managed backend is a failure, not a skip, and so is a missing
/// library tree: a job that asked for a library and got silence reads green
/// having tested nothing.
fn build_libraries(backend_filter: Option<&str>) {
    let root = repo_root();
    let bin_dir = root.join("bin");
    let backends_to_build: Vec<&str> = match backend_filter {
        Some(b) => b.split(',').map(|s| s.trim()).collect(),
        None => vec!["java", "csharp", "ts", "go"],
    };

    let mut failures: u32 = 0;
    let mut built: u32 = 0;
    for backend in &backends_to_build {
        match *backend {
            "java" => {
                built += 1;
                if !build_java_library(&root, &bin_dir) {
                    failures += 1;
                }
            }
            "csharp" => {
                built += 1;
                if !build_csharp_library(&root, &bin_dir) {
                    failures += 1;
                }
            }
            "ts" => {
                built += 1;
                if !build_ts_library(&root, &bin_dir) {
                    failures += 1;
                }
            }
            "go" => {
                built += 1;
                if !build_go_library(&root) {
                    failures += 1;
                }
            }
            "c" | "rust" => println!("  {backend}: no managed library, SKIPPED"),
            _ => {
                failures += 1;
                eprintln!("  Unknown backend: {backend}");
            }
        }
    }

    if built == 0 {
        eprintln!(
            "\nError: --backend={} names no backend with a publishable library (java, \
             csharp, ts, go), so this command built and tested nothing.",
            backends_to_build.join(",")
        );
        std::process::exit(1);
    }
    if failures > 0 {
        eprintln!("\nError: {failures} library build step(s) FAILED (see above).");
        std::process::exit(1);
    }
}

/// Pack the **shipped** TypeScript library and test the tarball.
///
/// The tests that import the package by its own name run in a throwaway project
/// with the tarball installed, so they see exactly what `npm publish` uploads:
/// the `exports` map, `files` and the emitted `.d.ts`/`.js`. The tests that
/// import `../src` run in place. Uses whichever `node` is first on PATH.
fn build_ts_library(root: &Path, bin_dir: &Path) -> bool {
    let ts_root = root.join("ta_codegen/output/ts");
    let lib_dir = ts_root.join("library");
    if !lib_dir.join("package.json").exists() {
        println!("  Building TypeScript library... FAILED (no {})", lib_dir.join("package.json").display());
        return false;
    }
    let report = |step: &BuildStep, show_log: bool| {
        if show_log || !step.ok {
            print!("{}", step.log);
            if !step.log.is_empty() && !step.log.ends_with('\n') {
                println!();
            }
        }
        println!("  {}... {}", step.label, step.status);
        step.ok
    };
    match std::process::Command::new("node").arg("--version").output() {
        Ok(o) if o.status.success() => {
            println!("  TypeScript library on Node {}", String::from_utf8_lossy(&o.stdout).trim());
        }
        _ => {
            println!("  Building TypeScript library... FAILED (no `node` on PATH)");
            return false;
        }
    }
    if let Some(step) = ensure_ts_tooling(&ts_root) {
        if !report(&step, false) {
            return false;
        }
    }

    let tsc = ts_tool(&ts_root, "tsc");
    let _ = std::fs::remove_dir_all(lib_dir.join("dist"));
    // Two emits: `removeComments` would also strip the TSDoc from the `.d.ts`,
    // which is the hover documentation, so the JavaScript and the declarations
    // are emitted apart. A `/*!` comment, the licence, survives the first.
    let compile = run_build_step(
        "Compiling the TypeScript library to dist/ (JavaScript, comments stripped)",
        "tsc",
        std::process::Command::new(&tsc).arg("-p").arg(&lib_dir).arg("--removeComments").arg("--declaration").arg("false"),
    );
    if !report(&compile, false) {
        return false;
    }
    let declare = run_build_step(
        "Emitting the declarations to dist/ (with their TSDoc)",
        "tsc",
        std::process::Command::new(&tsc).arg("-p").arg(&lib_dir).arg("--emitDeclarationOnly"),
    );
    if !report(&declare, false) {
        return false;
    }
    let links = run_build_step(
        "Restoring the type imports the declarations' {@link}s need",
        "node",
        std::process::Command::new("node").arg(root.join("scripts/ts_dts_links.mjs")).arg(&lib_dir),
    );
    if !report(&links, true) {
        return false;
    }
    let bytes = run_build_step(
        "Writing the WASM engine's bytes module into dist/ from bin/ta_lib.wasm",
        "node",
        std::process::Command::new("node").arg(root.join("scripts/ts_wasm_bytes.mjs")).arg(&lib_dir),
    );
    if !report(&bytes, true) {
        return false;
    }
    let bundles = run_build_step(
        "Bundling the Abstract API entries for Node into dist/node/",
        "node",
        std::process::Command::new("node").arg(root.join("scripts/ts_node_bundles.mjs")).arg(&lib_dir),
    );
    if !report(&bundles, true) {
        return false;
    }
    if !check_dist_comments(&lib_dir.join("dist")) {
        return false;
    }
    let check = run_build_step(
        "Type-checking the TypeScript tests",
        "tsc",
        std::process::Command::new(&tsc).arg("-p").arg(lib_dir.join("test")).arg("--noEmit"),
    );
    if !report(&check, false) {
        return false;
    }

    let test_dir = lib_dir.join("test");
    let mut tests = Vec::new();
    collect_files(&test_dir, "ts", &["node_modules"], &mut tests);
    tests.retain(|p| p.to_string_lossy().ends_with(".test.ts"));
    tests.sort();
    let (packaged, in_tree): (Vec<PathBuf>, Vec<PathBuf>) = tests.into_iter().partition(|p| {
        std::fs::read_to_string(p).is_ok_and(|text| imports_package_by_name(&text, backends::ts::PACKAGE_NAME))
    });
    if packaged.is_empty() {
        println!(
            "  Testing the TypeScript package... FAILED (no test under {} imports '{}', so \
             nothing would run against the tarball)",
            test_dir.display(),
            backends::ts::PACKAGE_NAME
        );
        return false;
    }
    let rel = |base: &Path, ps: &[PathBuf]| -> Vec<String> {
        ps.iter().map(|p| p.strip_prefix(base).unwrap().to_string_lossy().into_owned()).collect()
    };
    if !in_tree.is_empty() {
        let step = run_build_step(
            &format!("Running {} source-tree TypeScript test file(s)", in_tree.len()),
            "node",
            std::process::Command::new("node")
                .args(["--test", "--test-reporter=tap"])
                .args(rel(&lib_dir, &in_tree))
                .current_dir(&lib_dir),
        );
        if !report_node_tests(&step, &report) {
            return false;
        }
    }

    let pack_dir = bin_dir.join("ta_codegen_ts_package");
    let _ = std::fs::remove_dir_all(&pack_dir);
    let consumer = pack_dir.join("consumer");
    if let Err(e) = std::fs::create_dir_all(&consumer) {
        println!("  Packing the TypeScript library... FAILED (cannot create {}: {e})", consumer.display());
        return false;
    }
    let pack = run_build_step(
        "Packing the TypeScript library (npm pack)",
        "npm",
        npm_command()
            .args(["pack", "--pack-destination"])
            .arg(&pack_dir)
            .current_dir(&lib_dir),
    );
    if !report(&pack, false) {
        return false;
    }
    let tarballs: Vec<PathBuf> = std::fs::read_dir(&pack_dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "tgz"))
        .collect();
    let [tarball] = tarballs.as_slice() else {
        println!("  Packing the TypeScript library... FAILED (expected one .tgz in {}, found {})", pack_dir.display(), tarballs.len());
        return false;
    };

    let manifest = "{\"name\":\"ta-lib-package-test\",\"private\":true,\"type\":\"module\"}\n";
    if let Err(e) = std::fs::write(consumer.join("package.json"), manifest)
        .and_then(|()| copy_tree(&test_dir, &consumer.join("test")))
    {
        println!("  Installing the TypeScript package... FAILED ({e})");
        return false;
    }
    let install = run_build_step(
        "Installing the tarball into a throwaway project",
        "npm",
        npm_command()
            .args(["install", "--no-audit", "--no-fund", "--ignore-scripts"])
            .arg(tarball)
            .current_dir(&consumer),
    );
    if !report(&install, false) {
        return false;
    }
    let step = run_build_step(
        &format!("Running {} TypeScript test file(s) against the installed tarball", packaged.len()),
        "node",
        std::process::Command::new("node")
            .args(["--test", "--test-reporter=tap"])
            .args(rel(&lib_dir, &packaged))
            .current_dir(&consumer),
    );
    report_node_tests(&step, &report)
}

/// Prints a step's status, and its log when it failed or `show_log` asks.
fn report_step(step: &BuildStep, show_log: bool) -> bool {
    if show_log || !step.ok {
        print!("{}", step.log);
        if !step.log.is_empty() && !step.log.ends_with('\n') {
            println!();
        }
    }
    println!("  {}... {}", step.label, step.status);
    step.ok
}

/// A `go` command that sees no workspace file and never switches to another
/// toolchain: the module under test is the whole build, on the Go on PATH.
fn go_command(dir: &Path) -> std::process::Command {
    let mut cmd = std::process::Command::new("go");
    cmd.env("GOWORK", "off").env("GOTOOLCHAIN", "local").current_dir(dir);
    cmd
}

/// A throwaway module requiring the package through a `replace`, under the
/// system temp directory.
fn go_scratch_module(tag: &str, lib_dir: &Path) -> std::io::Result<PathBuf> {
    let dir = std::env::temp_dir().join(format!("ta_codegen_go_{tag}_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir)?;
    let lib = std::fs::canonicalize(lib_dir)?;
    std::fs::write(
        dir.join("go.mod"),
        format!(
            "module {tag}\n\ngo 1.22\n\nrequire {0} v0.0.0\n\nreplace {0} => {1}\n",
            backends::go_examples::MODULE,
            lib.display()
        ),
    )?;
    Ok(dir)
}

/// The README's ```go blocks, in order.
fn readme_go_blocks(readme: &str) -> Vec<Vec<String>> {
    let mut blocks = Vec::new();
    let mut current: Option<Vec<String>> = None;
    for line in readme.lines() {
        match &mut current {
            None if line.trim_end() == "```go" => current = Some(Vec::new()),
            Some(block) if line.trim_end() == "```" => {
                blocks.push(std::mem::take(block));
                current = None;
            }
            Some(block) => block.push(line.to_string()),
            None => {}
        }
    }
    blocks
}

/// What the consumer runs after the README's snippets: one batch call and one
/// stream through the module path, the stream held bit-for-bit to the batch.
const GO_CONSUMER_MAIN: &str = r#"package main

import (
	"errors"
	"fmt"
	"math"
	"os"

	talib "ta-lib.github.io/go"
)

func fail(format string, a ...any) {
	fmt.Printf("consumer check FAILED: "+format+"\n", a...)
	os.Exit(1)
}

func main() {
	readme()
	const n = 300
	series := make([]float64, n)
	for i := range series {
		series[i] = 100 + 10*math.Sin(0.1*float64(i)) + 0.8*math.Sin(0.7*float64(i))
	}
	core := talib.NewCore()
	out := make([]float64, n)
	r, err := core.SMA(0, n-1, series, 20, out)
	if err != nil || r.BegIdx != 19 || r.NBElement != n-19 {
		fail("SMA: %+v, %v", r, err)
	}
	s, last, err := core.SMAOpen(series[:200], 20)
	if err != nil || math.Float64bits(last) != math.Float64bits(out[199-r.BegIdx]) {
		fail("SMAOpen: %v, %v", last, err)
	}
	for bar := 200; bar < n; bar++ {
		v, err := s.Update(series[bar])
		if err != nil || math.Float64bits(v) != math.Float64bits(out[bar-r.BegIdx]) {
			fail("SMA Update at bar %d: %v, want %v (%v)", bar, v, out[bar-r.BegIdx], err)
		}
	}
	if s.OutRange() != r {
		fail("SMA stream range %+v, batch %+v", s.OutRange(), r)
	}
	_, err = core.SMA(0, n-1, series, 0, out)
	var code talib.RetCode
	if !errors.Is(err, talib.BadParam) || !errors.As(err, &code) || code.Error() != "TA_BAD_PARAM" {
		fail("SMA period 0: %v", err)
	}
	fmt.Println("consumer check OK")
}
"#;

/// Vet, gofmt and test the Go package with the `go` on PATH, then build a
/// throwaway module that imports it by its module path and runs the README's
/// snippets and one batch call against one stream.
///
/// Every function must have run its example, which only an example with a
/// recorded `// Output:` does.
fn build_go_library(root: &Path) -> bool {
    let lib_dir = root.join("ta_codegen/output/go");
    if !lib_dir.join("go.mod").exists() {
        println!("  Building Go library... FAILED (no {})", lib_dir.join("go.mod").display());
        return false;
    }
    let goroot = match go_command(&lib_dir).args(["env", "GOROOT"]).output() {
        Ok(o) if o.status.success() => PathBuf::from(String::from_utf8_lossy(&o.stdout).trim()),
        _ => {
            println!("  Building Go library... FAILED (no `go` on PATH)");
            return false;
        }
    };
    if let Ok(o) = go_command(&lib_dir).arg("version").output() {
        println!("  Go library on {}", String::from_utf8_lossy(&o.stdout).trim());
    }
    if !report_step(&run_build_step("Vetting the package (go vet)", "go", go_command(&lib_dir).args(["vet", "./..."])), false) {
        return false;
    }
    let gofmt = goroot.join("bin").join("gofmt");
    let fmt = run_build_step("Checking the package is gofmt-canonical", "gofmt", std::process::Command::new(&gofmt).args(["-l", "."]).current_dir(&lib_dir));
    if fmt.ok && !fmt.log.trim().is_empty() {
        print!("{}", fmt.log);
        println!("  {}... FAILED (gofmt -l lists the files above)", fmt.label);
        return false;
    }
    if !report_step(&fmt, false) {
        return false;
    }

    let test = run_build_step("Testing the package and its examples (go test)", "go", go_command(&lib_dir).args(["test", "-count=1", "-v", "./..."]));
    if !test.ok {
        return report_step(&test, true);
    }
    let passed = |prefix: &str| test.log.lines().filter(|l| l.trim_start().starts_with(prefix)).count();
    let examples = passed("--- PASS: Example");
    let tests = passed("--- PASS: Test");
    let functions = load_all_yaml_defs(&root.join("ta_codegen/input")).len();
    if examples != functions {
        println!(
            "  {}... FAILED ({examples} examples ran for {functions} functions: an example without a recorded \
             `// Output:` does not run; run `ta_codegen bless-go-examples`)",
            test.label
        );
        return false;
    }
    println!("  {}... OK ({tests} tests, {examples} examples, one per function)", test.label);

    let consumer = match go_scratch_module("consumer", &lib_dir) {
        Ok(d) => d,
        Err(e) => {
            println!("  Go consumer check... FAILED (cannot create its module: {e})");
            return false;
        }
    };
    let ok = go_consumer_check(root, &consumer);
    let _ = std::fs::remove_dir_all(&consumer);
    ok
}

fn go_consumer_check(root: &Path, dir: &Path) -> bool {
    let readme_path = root.join("ta_codegen/output/go/README.md");
    let readme = std::fs::read_to_string(&readme_path).unwrap_or_default();
    let blocks = readme_go_blocks(&readme);
    if blocks.len() != 2 {
        println!(
            "  Go consumer check... FAILED ({} holds {} ```go blocks; the check runs exactly two, batch then stream)",
            readme_path.display(),
            blocks.len()
        );
        return false;
    }
    let mut snippets = format!(
        "package main\n\nimport (\n\t\"fmt\"\n\t\"log\"\n\n\ttalib \"{}\"\n)\n\nvar _ = fmt.Sprint\nvar _ = log.Print\n\nfunc readme() {{\n",
        backends::go_examples::MODULE
    );
    for line in blocks.iter().flatten() {
        if line.is_empty() {
            snippets.push('\n');
        } else {
            snippets.push_str(&format!("\t{line}\n"));
        }
    }
    snippets.push_str("}\n");
    if let Err(e) = std::fs::write(dir.join("readme.go"), snippets).and_then(|()| std::fs::write(dir.join("main.go"), GO_CONSUMER_MAIN)) {
        println!("  Go consumer check... FAILED ({e})");
        return false;
    }
    if !report_step(&run_build_step("Vetting a module that imports the package and runs the README's snippets", "go", go_command(dir).args(["vet", "."])), false) {
        return false;
    }
    let run = run_build_step("Running it", "go", go_command(dir).args(["run", "."]));
    if run.ok && !run.log.lines().any(|l| l == "consumer check OK") {
        print!("{}", run.log);
        println!("  {}... FAILED (no `consumer check OK`)", run.label);
        return false;
    }
    report_step(&run, true)
}

/// Generate the Go package, run every example's sample through the module path
/// and record what each prints, then regenerate so the examples and the pages
/// carry it.
fn bless_go_examples() -> i32 {
    let root = repo_root();
    backends::go_examples::ignore_ledger(true);
    generate(None, Some("go"));
    backends::go_examples::ignore_ledger(false);
    let base = root.join("ta_codegen/input");
    let funcs = load_all_yaml_defs(&base);
    let enums = parser::enums::load_enums(&base.join("enums.yaml"));
    let lib_dir = root.join("ta_codegen/output/go");
    let dir = match go_scratch_module("bless", &lib_dir) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("bless-go-examples: cannot create the module: {e}");
            return 1;
        }
    };
    let program = backends::go_examples::render_bless_program(&funcs, &enums);
    let run = std::fs::write(dir.join("main.go"), program).and_then(|()| go_command(&dir).args(["run", "."]).output());
    let _ = std::fs::remove_dir_all(&dir);
    let output = match run {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).into_owned(),
        Ok(o) => {
            eprintln!("bless-go-examples: the samples failed:\n{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr));
            return 1;
        }
        Err(e) => {
            eprintln!("bless-go-examples: cannot run go: {e}");
            return 1;
        }
    };
    let ledger = match backends::go_examples::parse_bless_output(&output) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("bless-go-examples: {e}");
            return 1;
        }
    };
    if ledger.len() != funcs.len() {
        eprintln!("bless-go-examples: {} samples printed for {} functions", ledger.len(), funcs.len());
        return 1;
    }
    let path = root.join(backends::go_examples::LEDGER);
    write_if_changed(&path, backends::go_examples::render_ledger(&ledger)).unwrap();
    println!("  Recorded {} Go example outputs -> {}", ledger.len(), path.display());
    generate(None, None);
    0
}

/// Prints `node --test`'s TAP totals; fails a run that executed no test.
fn report_node_tests(step: &BuildStep, report: &dyn Fn(&BuildStep, bool) -> bool) -> bool {
    let total = |key: &str| {
        step.log
            .lines()
            .find_map(|l| l.strip_prefix(key).and_then(|n| n.trim().parse::<u64>().ok()))
    };
    if step.ok && total("# tests ").unwrap_or(0) == 0 {
        print!("{}", step.log);
        println!("  {}... FAILED (no test ran)", step.label);
        return false;
    }
    if step.ok {
        println!(
            "  {}... OK (tests {}, pass {}, fail {})",
            step.label,
            total("# tests ").unwrap_or(0),
            total("# pass ").unwrap_or(0),
            total("# fail ").unwrap_or(0)
        );
        return true;
    }
    report(step, true)
}

/// Whether `text` imports `name` or one of its subpaths.
fn imports_package_by_name(text: &str, name: &str) -> bool {
    ['\'', '"'].iter().any(|q| {
        [q.to_string(), "/".to_string()].iter().any(|end| {
            let spec = format!("{q}{name}{end}");
            text.contains(&format!("from {spec}")) || text.contains(&format!("import({spec}"))
        })
    })
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let dest = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_tree(&entry.path(), &dest)?;
        } else {
            std::fs::copy(entry.path(), dest)?;
        }
    }
    Ok(())
}

/// Run the Maven wrapper until its pinned distribution is installed. The retries
/// span about two and a half minutes because Maven Central can fail every request
/// for tens of seconds. Any failure is left for the build that follows to
/// report, so the failure a machine without network sees is the build's own.
fn fetch_maven_distribution(mvnw: &Path, lib_dir: &Path) {
    const DELAYS: [u64; 4] = [5, 15, 45, 90];
    let attempts = DELAYS.len() + 1;
    for attempt in 1..=attempts {
        let last = attempt == attempts;
        let status = std::process::Command::new(mvnw)
            .args(["-q", "--version"])
            .current_dir(lib_dir)
            // Otherwise the wrapper hides the HTTP status of a refused download.
            .env("MVNW_VERBOSE", if last { "true" } else { "false" })
            .stdout(std::process::Stdio::null())
            .stderr(if last { std::process::Stdio::inherit() } else { std::process::Stdio::null() })
            .status();
        match status {
            Ok(s) if s.success() => return,
            Ok(_) if !last => {
                let delay = DELAYS[attempt - 1];
                println!(
                    "  Fetching the pinned Maven distribution: attempt {attempt}/{attempts} \
                     failed; retrying in {delay}s"
                );
                std::thread::sleep(std::time::Duration::from_secs(delay));
            }
            Ok(_) => println!(
                "  Fetching the pinned Maven distribution: attempt {attempt}/{attempts} failed"
            ),
            Err(_) => return,
        }
    }
}

/// Compile the **shipped** Java library and run its junit-free tests.
///
/// The JSON-RPC server above is self-contained (it splices the same per-function
/// fragments into its own inline `Core`), so building it proves nothing about
/// `output/java/library/` — which is the artifact users get.
///
/// The in-tree JUnit-3 tests are skipped: `junit.jar` is not in the tree and no
/// script or CI job ever ran them. The junit-free `main()` tests are compiled AND
/// executed — "compile + one call" is the project's standing Java rule. Skips are
/// printed, never silent.
///
/// Returns `true` on success.
fn build_java_library(root: &Path, bin_dir: &Path) -> bool {
    let lib_dir = root.join("ta_codegen/output/java/library");
    let src_root = lib_dir.join("src");
    if !src_root.exists() {
        println!("  Building Java library... FAILED (no {})", src_root.display());
        return false;
    }

    // Maven builds the artifact -- there is no second builder, and nothing here
    // tests a class directory. Everything downstream binds to the jar this
    // command just produced, which is the same file `./mvnw -Prelease deploy`
    // uploads.
    //
    // Through the committed wrapper, never a `mvn` off PATH. `./mvnw` is not a
    // different Maven: it downloads the exact Apache distribution pinned (and
    // SHA-256 verified) in .mvn/wrapper/maven-wrapper.properties and execs the
    // real `mvn` inside it -- same binary, same plugins, same ~/.m2. So the
    // backend needs no Maven installed -- a JDK and `unzip` -- and "which Maven
    // built the release" has one answer on every machine instead of one per distro.
    //
    // `clean` is load-bearing: maven-javadoc-plugin never counts a source edit as
    // a change, so without it the javadoc jar and its doclint pass would reflect
    // an earlier build's sources and still succeed.
    //
    // Tests are skipped here, not run: the suites are junit-free `main()`
    // classes, so surefire discovers them and executes zero methods. They are
    // compiled and run below, against the jar. (The Maven-native way to bind
    // tests to the packaged artifact is maven-failsafe-plugin, which uses the
    // project artifact by default -- but it still needs a junit/testng provider
    // to find anything, so it would mean porting the suites first.)
    // Probe `unzip` first. The only-script wrapper prefers the pinned -bin.zip, but
    // silently falls back to the -bin.tar.gz distribution when unzip is absent -- and
    // then compares THAT file against the zip's distributionSha256Sum, so the failure
    // reads "your Maven distribution might be compromised". Reproduced; it is a missing
    // utility, not an attack, and nobody should have to learn that the hard way.
    if std::process::Command::new("unzip")
        .arg("-v")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_err()
    {
        println!(
            "  Building Java library... FAILED (no `unzip` on PATH). The Maven wrapper \
             needs it to unpack the pinned distribution; without it the download falls \
             back to .tar.gz and fails the checksum with a misleading \"might be \
             compromised\". Install unzip, or narrow the build to skip java."
        );
        return false;
    }

    // Absolute path on purpose: Command::new resolves a relative program against
    // the PARENT's cwd, not `current_dir`, so "./mvnw" would look in the wrong
    // place from anywhere but the library directory.
    let mvnw = lib_dir.join("mvnw");
    fetch_maven_distribution(&mvnw, &lib_dir);
    print!("  Building Java library (./mvnw clean package)... ");
    match std::process::Command::new(&mvnw)
        .args(["-B", "-q", "clean", "package", "-Dmaven.test.skip=true"])
        .current_dir(&lib_dir)
        .status()
    {
        Ok(s) if s.success() => println!("OK"),
        Ok(s) => {
            println!("FAILED (exit {})", s.code().unwrap_or(-1));
            return false;
        }
        Err(e) => {
            println!(
                "FAILED (cannot run {}: {e}). It is committed and executable; the java \
                 backend needs a JDK, and the wrapper's first run needs the network. \
                 Narrow the build (--backend=, build.py --language=) to skip java.",
                mvnw.display()
            );
            return false;
        }
    }

    // Where the three jars landed, named by the build itself rather than by a
    // literal or a re-parse of pom.xml: maven-archiver writes the coordinates it
    // actually used. A publish ships all three and Central is immutable, so all
    // three are checked.
    let target = lib_dir.join("target");
    let props_path = target.join("maven-archiver/pom.properties");
    let props = std::fs::read_to_string(&props_path).unwrap_or_default();
    let field = |k: &str| {
        props
            .lines()
            .find_map(|l| l.trim().strip_prefix(&format!("{k}=")))
            .map(|v| v.trim().to_string())
    };
    let (Some(artifact), Some(version)) = (field("artifactId"), field("version")) else {
        println!(
            "  Checking Java jars... FAILED (no artifactId/version in {})",
            props_path.display()
        );
        return false;
    };
    let main_jar = target.join(format!("{artifact}-{version}.jar"));
    let sources_jar = target.join(format!("{artifact}-{version}-sources.jar"));
    let javadoc_jar = target.join(format!("{artifact}-{version}-javadoc.jar"));
    for jar in [&main_jar, &sources_jar, &javadoc_jar] {
        if !jar.exists() {
            println!("  Checking Java jars... FAILED (the build produced no {})", jar.display());
            return false;
        }
    }

    if !check_java_jars(root, bin_dir, &main_jar, &sources_jar, &javadoc_jar) {
        return false;
    }

    if !check_java_doc_examples(&src_root, &main_jar, bin_dir) {
        return false;
    }

    // The suites: discovered, not listed. A hardcoded roster is how the retired
    // `AllTests` suite went vacuous (it named one class, a later change deleted
    // it, and `ant test` kept passing). Discovery walks BOTH Maven source roots,
    // so a suite misfiled under src/main/java is caught by the jar-content check
    // above -- its class leaks into the shipped jar and the `leaked` filter fires.
    // That check is the whole net: the run below launches each suite by the
    // package its own file declares, so a misfiled suite resolves and passes.
    let mut sources: Vec<std::path::PathBuf> = Vec::new();
    let mut junit_skipped: Vec<String> = Vec::new();
    collect_java_sources(&src_root, &mut sources, &mut junit_skipped);
    sources.sort();
    junit_skipped.sort();
    // Do NOT drop a junit-importing suite from `sources` with an informational
    // line: it is then neither compiled nor run and the build stays green -- the
    // exact AllTests vacuity the discovery below exists to prevent. Fail instead:
    // either add the dependency (Maven supplies it in one line) and run the
    // suite, or do not ship the file.
    if !junit_skipped.is_empty() {
        println!(
            "  Building Java tests... FAILED ({} junit-dependent file(s) would be \
             compiled by neither Maven nor this gate, so they would never run: {}). \
             Add a test-scoped junit dependency to pom.xml, or convert them to the \
             junit-free main() form the other suites use.",
            junit_skipped.len(),
            junit_skipped.join(", ")
        );
        return false;
    }
    let test_sources: Vec<_> = sources
        .iter()
        .filter(|p| p.to_string_lossy().contains("/test/"))
        .cloned()
        .collect();

    // Each entry is the FULLY QUALIFIED name: the package comes from the file's
    // own `package` line, not from an assumption that every suite lives in one
    // package. NoPhantomIoTest deliberately sits in `io.github.talib` so it can
    // reach the package-private cores and MInteger without `setAccessible`, and a
    // hardcoded package prefix would have launched it under the wrong name.
    let (tests, unrunnable) = discover_java_tests(&sources);
    if !unrunnable.is_empty() {
        println!(
            "  Building Java tests... FAILED ({} test class(es) with no main(): {})",
            unrunnable.len(),
            unrunnable.join(", ")
        );
        return false;
    }
    if tests.is_empty() {
        println!("  Building Java tests... FAILED (no test classes discovered)");
        return false;
    }

    print!("  Building Java tests ({} files, against the jar)... ", test_sources.len());
    let test_dir = bin_dir.join("ta_codegen_java_test");
    let _ = std::fs::remove_dir_all(&test_dir);
    std::fs::create_dir_all(&test_dir).ok();
    let mut tc = std::process::Command::new("javac");
    tc.arg("--release")
        .arg(JAVA_RELEASE)
        .arg("-nowarn")
        .arg("-cp")
        .arg(&main_jar)
        .arg("-d")
        .arg(&test_dir);
    for src in &test_sources {
        tc.arg(src);
    }
    match tc.status() {
        Ok(s) if s.success() => println!("OK"),
        Ok(s) => {
            println!("FAILED (exit {})", s.code().unwrap_or(-1));
            return false;
        }
        Err(e) => {
            println!("FAILED (javac not found: {})", e);
            return false;
        }
    }

    let Ok(run_cp) = std::env::join_paths([main_jar.as_os_str(), test_dir.as_os_str()]) else {
        println!("  Running Java tests... FAILED (cannot build a classpath)");
        return false;
    };
    for test in &tests {
        let short = test.rsplit('.').next().unwrap_or(test);
        print!("  Running Java {short} (on the jar)... ");
        match std::process::Command::new("java")
            .arg("-cp")
            .arg(&run_cp)
            .arg(test)
            .status()
        {
            Ok(s) if s.success() => println!("OK"),
            Ok(s) => {
                println!("FAILED (exit {})", s.code().unwrap_or(-1));
                return false;
            }
            Err(e) => {
                println!("FAILED (java not found: {})", e);
                return false;
            }
        }
    }
    true
}

/// Assert what the three published archives contain -- the half of a release
/// that no other gate sees.
///
/// Everything else about Java is proven from source: the suites, the servers, the
/// cross-language values, and (since Maven owns the build) the compile and the
/// doclint pass. Packaging is proven by nothing, and a Central release is
/// immutable -- a `<compilerArgs>`, an `<excludes>` or a plugin bump can change
/// what reaches an archive without changing a single class, and `./mvnw -Prelease
/// deploy` would still print BUILD SUCCESS.
///
/// Four questions, none of which a compile can answer:
///
/// 1. **Did every function get in?** Each definition under `ta_codegen/input/`
///    must appear on the jar's `Core` as exactly two public `OutRange` methods
///    (the `double[]` and `float[]` overloads). Read with `javap` off the
///    archive, so a function that failed to splice, spliced without its wrapper,
///    or lost one overload cannot hide. Pinned against the input tree rather
///    than a literal, for the reason `StreamSmokeTest` stopped hardcoding its
///    corpus size: a number here breaks the build the day an indicator lands,
///    and the pressure is then to bump it rather than to check it.
///
/// 2. **Did the suites stay out?** Of all three. `src/test/java` is excluded by
///    living in its own Maven source root -- one silent mechanism, and the reason
///    pom.xml warns against the flat layout.
///
/// 3. **Is the redistribution licence-complete?** BSD-3 clause 2 for the two
///    archives that carry code. The javadoc jar is exempt by design: the plugin
///    consumes no `<resources>`, so pom.xml renders the notice into every page
///    via `<bottom>` instead -- which is why this asserts a rendered page rather
///    than a `META-INF/LICENSE` that will never be there.
///
/// 4. **Will JPMS see the name we promised?** Without the manifest entry it
///    derives `ta.lib` from the artifactId, and a derived name is not a name a
///    library may promise.
///
/// The registry's own completeness is NOT re-checked here: `MetadataTest`
/// resolves every `Functions.all()` row against the jar's `Core` by reflection
/// and asserts an exact count, and C's `ta_abstract` compares its independently
/// derived function set against the Java server's metadata RPC, which since #164
/// answers out of this same shipped registry.
fn check_java_jars(
    root: &Path,
    bin_dir: &Path,
    main_jar: &Path,
    sources_jar: &Path,
    javadoc_jar: &Path,
) -> bool {
    print!("  Checking Java jars (main, sources, javadoc)... ");

    // The function set, straight from the source of truth. Same rule the
    // generator itself uses to decide a directory is a function.
    let input = root.join("ta_codegen/input");
    let mut expected: Vec<String> = Vec::new();
    let Ok(entries) = std::fs::read_dir(&input) else {
        println!("FAILED (cannot read {})", input.display());
        return false;
    };
    for entry in entries.flatten() {
        if !entry.path().is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if parser::yaml::is_reserved_dir(&name) {
            continue;
        }
        if entry.path().join(format!("{name}.yaml")).exists() {
            // The jar spells the batch entry point as Java does; the directory
            // name is the canonical one it is folded from.
            expected.push(backends::common::camel_words(&name.to_uppercase()));
        }
    }
    expected.sort();

    // 1. Every function on the jar's Core, with both overloads.
    let javap = match std::process::Command::new("javap")
        .arg("-cp")
        .arg(main_jar)
        .arg("io.github.talib.Core")
        .output()
    {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).into_owned(),
        Ok(o) => {
            println!("FAILED (javap exit {})", o.status.code().unwrap_or(-1));
            print!("{}", String::from_utf8_lossy(&o.stderr));
            return false;
        }
        Err(e) => {
            println!("FAILED (javap not found: {})", e);
            return false;
        }
    };
    const RET: &str = "public io.github.talib.OutRange ";
    let mut found: std::collections::BTreeMap<String, usize> = std::collections::BTreeMap::new();
    for line in javap.lines() {
        let Some(rest) = line.trim_start().strip_prefix(RET) else {
            continue;
        };
        let Some(name) = rest.split('(').next() else {
            continue;
        };
        *found.entry(name.trim().to_string()).or_insert(0) += 1;
    }
    let missing: Vec<&String> = expected.iter().filter(|f| !found.contains_key(*f)).collect();
    let unexpected: Vec<&String> = found.keys().filter(|f| !expected.contains(f)).collect();
    let wrong_arity: Vec<String> = found
        .iter()
        .filter(|(_, n)| **n != 2)
        .map(|(f, n)| format!("{f} x{n}"))
        .collect();
    if !missing.is_empty() || !unexpected.is_empty() || !wrong_arity.is_empty() {
        println!("FAILED");
        if !missing.is_empty() {
            println!("    in ta_codegen/input/ but not on the jar's Core: {:?}", missing);
        }
        if !unexpected.is_empty() {
            println!("    on the jar's Core but not in ta_codegen/input/: {:?}", unexpected);
        }
        if !wrong_arity.is_empty() {
            println!(
                "    not exactly two public OutRange overloads (double[] + float[]): {:?}",
                wrong_arity
            );
        }
        return false;
    }

    // 2/3. Listings: what leaked in, and what must be there.
    let listing = |jar: &Path| -> Option<Vec<String>> {
        match std::process::Command::new("jar").arg("--list").arg("--file").arg(jar).output() {
            Ok(o) if o.status.success() => {
                Some(String::from_utf8_lossy(&o.stdout).lines().map(str::to_string).collect())
            }
            _ => None,
        }
    };
    let mut total = 0usize;
    for (label, jar, wants_license) in [
        ("main", main_jar, true),
        ("sources", sources_jar, true),
        ("javadoc", javadoc_jar, false),
    ] {
        let Some(entries) = listing(jar) else {
            println!("FAILED (cannot list the {label} jar: {})", jar.display());
            return false;
        };
        total += entries.len();
        let leaked: Vec<&String> = entries
            .iter()
            .filter(|l| {
                l.contains("/test/")
                    || l.ends_with("Test.class")
                    || l.ends_with("Test.java")
                    || l.ends_with("Test.html")
            })
            .collect();
        if !leaked.is_empty() {
            println!(
                "FAILED ({} test entr(ies) in the {label} jar: {:?})",
                leaked.len(),
                leaked
            );
            return false;
        }
        if wants_license && !entries.iter().any(|l| l.trim() == "META-INF/LICENSE") {
            println!(
                "FAILED (no META-INF/LICENSE in the {label} jar -- BSD-3 clause 2 requires \
                 the notice in a binary redistribution, and a Central release cannot be \
                 corrected)"
            );
            return false;
        }
    }
    // The javadoc jar's share of the same clause: pom.xml renders the notice into
    // every page's footer instead, so assert a rendered page carries it.
    if !javadoc_notice_present(bin_dir, javadoc_jar) {
        println!(
            "FAILED (the javadoc jar's pages carry no copyright notice -- pom.xml's \
             <bottom> is how the javadoc artifact meets BSD-3 clause 2)"
        );
        return false;
    }

    // 4. The module name JPMS will actually derive, read off the archive.
    let module_out = match std::process::Command::new("jar")
        .arg("--describe-module")
        .arg("--file")
        .arg(main_jar)
        .output()
    {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).into_owned(),
        Ok(o) => {
            println!("FAILED (jar --describe-module exit {})", o.status.code().unwrap_or(-1));
            print!("{}", String::from_utf8_lossy(&o.stderr));
            return false;
        }
        Err(e) => {
            println!("FAILED (jar not found: {})", e);
            return false;
        }
    };
    let derived = module_out
        .lines()
        .find_map(|l| l.trim().strip_suffix(" automatic"))
        .map(|l| l.split('@').next().unwrap_or(l).to_string());
    if derived.as_deref() != Some(JAVA_MODULE_NAME) {
        println!(
            "FAILED (the jar derives module `{}`, not `{}` -- pom.xml's \
             <Automatic-Module-Name> is missing or wrong)",
            derived.as_deref().unwrap_or("<none>"),
            JAVA_MODULE_NAME
        );
        return false;
    }

    println!("OK ({} functions, {} entries across three jars)", expected.len(), total);
    true
}

/// Whether the javadoc jar's rendered pages carry the copyright notice.
///
/// Checked on `Core`'s own page rather than on any page: it is the one every
/// reader lands on, and naming it makes the failure legible.
fn javadoc_notice_present(bin_dir: &Path, javadoc_jar: &Path) -> bool {
    let Ok(listing) = std::process::Command::new("jar")
        .arg("--list")
        .arg("--file")
        .arg(javadoc_jar)
        .output()
    else {
        return false;
    };
    let listing = String::from_utf8_lossy(&listing.stdout);
    let Some(page) = listing.lines().find(|l| l.ends_with("/Core.html")) else {
        return false;
    };
    // `jar --extract` has no --dir option, so extract relative to a scratch cwd. That
    // cwd lives under bin/ like every other scratch path here, NOT under /tmp: a fixed
    // /tmp name is shared across concurrent runs (this repo is routinely worked in
    // several worktrees at once), and this function starts by deleting it.
    let tmp = bin_dir.join("ta_codegen_javadoc_notice");
    let _ = std::fs::remove_dir_all(&tmp);
    if std::fs::create_dir_all(&tmp).is_err() {
        return false;
    }
    let ok = std::process::Command::new("jar")
        .arg("--extract")
        .arg("--file")
        .arg(javadoc_jar.canonicalize().unwrap_or_else(|_| javadoc_jar.to_path_buf()))
        .arg(page)
        .current_dir(&tmp)
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if !ok {
        return false;
    }
    let text = std::fs::read_to_string(tmp.join(page)).unwrap_or_default();
    let _ = std::fs::remove_dir_all(&tmp);
    text.contains("BSD 3-Clause License") && text.contains("Mario Fortier")
}

/// Compile the Java examples embedded in the shipped javadoc.
///
/// `-Xdoclint` does not look inside `<pre>{@code ...}</pre>`, so an example can
/// call a method that does not exist and every other gate stays green. That is
/// exactly how `setRealInput`/`setRealOutput` — names `ParamHolder` has never
/// had — reached the metadata package's landing page. These blocks are the first
/// thing a user copies, and a published javadoc jar cannot be corrected, so they
/// are compiled like any other source.
///
/// Scope is `Core.java` plus the hand-written scaffolding and the two package
/// pages listed in `DOC_EXAMPLE_FILES`.
///
/// A snippet may use `close` and `out`; anything else fails, which is the point
/// — the alternative is a preamble that quietly grows until the gate compiles
/// something no reader could.
fn check_java_doc_examples(src_root: &Path, jar_path: &Path, bin_dir: &Path) -> bool {
    const DOC_EXAMPLE_FILES: &[&str] = &[
        "main/java/io/github/talib/package-info.java",
        "main/java/io/github/talib/CoreBuilder.java",
        "main/java/io/github/talib/metadata/package-info.java",
        "main/java/io/github/talib/metadata/Functions.java",
        "main/java/io/github/talib/metadata/ParamHolder.java",
    ];

    let mut snippets: Vec<(String, String)> = Vec::new();
    for rel in DOC_EXAMPLE_FILES {
        let path = src_root.join(rel);
        let Ok(text) = std::fs::read_to_string(&path) else {
            println!("  Checking Java doc examples... FAILED (cannot read {})", path.display());
            return false;
        };
        for (i, body) in extract_doc_code_blocks(&text).into_iter().enumerate() {
            snippets.push((format!("{rel}#{i}"), body));
        }
    }
    let core_path = src_root.join("main/java/io/github/talib/Core.java");
    if let Ok(text) = std::fs::read_to_string(&core_path) {
        for (i, body) in extract_doc_code_blocks(&text).into_iter().enumerate() {
            snippets.push((format!("Core.java#{i}"), body));
        }
    }

    print!("  Checking Java doc examples ({})... ", snippets.len());
    if snippets.is_empty() {
        // The scaffolding always carries examples; none found means the
        // extractor stopped matching, not that the docs got simpler.
        println!("FAILED (no <pre>{{@code ...}}</pre> blocks found — extractor out of step?)");
        return false;
    }

    let dir = bin_dir.join("ta_codegen_java_docex");
    let _ = std::fs::remove_dir_all(&dir);
    if std::fs::create_dir_all(&dir).is_err() {
        println!("FAILED (cannot create {})", dir.display());
        return false;
    }
    let mut files: Vec<std::path::PathBuf> = Vec::new();
    for (n, (origin, body)) in snippets.iter().enumerate() {
        let indented: String =
            body.lines().map(|l| format!("         {l}\n")).collect::<String>();
        // The free variables are FIELDS, not parameters: a snippet that declares
        // its own `out` shadows a field legally, where a parameter of the same
        // name is a compile error the snippet is not responsible for.
        let src = format!(
            "import io.github.talib.*;\n\
             import io.github.talib.metadata.*;\n\
             /** From {origin} — generated by the doc-example gate, not shipped. */\n\
             public class DocExample{n} {{\n\
             \x20  static double[] close = new double[300];\n\
             \x20  static double[] out = new double[300];\n\
             \x20  @SuppressWarnings(\"unused\")\n\
             \x20  static void snippet() throws Exception {{\n\
             {indented}\
             \x20  }}\n\
             }}\n"
        );
        let f = dir.join(format!("DocExample{n}.java"));
        if write_if_changed(&f, src).is_err() {
            println!("FAILED (cannot write {})", f.display());
            return false;
        }
        files.push(f);
    }

    let mut cmd = std::process::Command::new("javac");
    cmd.arg("--release").arg(JAVA_RELEASE).arg("-nowarn").arg("-cp").arg(jar_path);
    cmd.arg("-d").arg(dir.join("classes"));
    for f in &files {
        cmd.arg(f);
    }
    match cmd.output() {
        Ok(o) if o.status.success() => {
            println!("OK");
            true
        }
        Ok(o) => {
            println!("FAILED");
            for (n, (origin, _)) in snippets.iter().enumerate() {
                println!("    DocExample{n} = {origin}");
            }
            print!("{}", String::from_utf8_lossy(&o.stderr));
            false
        }
        Err(e) => {
            println!("FAILED (javac not found: {e})");
            false
        }
    }
}

/// The bodies of every `<pre>{@code ... }</pre>` block in `text`, with the
/// javadoc `*` margin stripped.
fn extract_doc_code_blocks(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut cur: Option<Vec<String>> = None;
    for line in text.lines() {
        let t = line.trim_start();
        let t = t.strip_prefix('*').map_or(t, str::trim_start);
        if cur.is_none() {
            if t.contains("<pre>{@code") {
                cur = Some(Vec::new());
            }
            continue;
        }
        if t.starts_with("}</pre>") {
            out.push(cur.take().unwrap_or_default().join("\n"));
            continue;
        }
        if let Some(buf) = cur.as_mut() {
            buf.push(t.to_string());
        }
    }
    out
}

/// Every `*Test.java` in the shipped library's test package, in a stable order,
/// paired with the ones that cannot be run.
///
/// Discovered rather than listed so a new suite cannot be compiled-but-never-run
/// (the `AllTests` trap). A `*Test.java` without a `main()` is returned in the
/// second vec and fails the build: silently skipping it would recreate exactly
/// the vacuity this replaces, and `tests.is_empty()` cannot catch it — one
/// surviving suite masks any number of skipped ones.
fn discover_java_tests(sources: &[std::path::PathBuf]) -> (Vec<String>, Vec<String>) {
    let mut out: Vec<String> = Vec::new();
    let mut unrunnable: Vec<String> = Vec::new();
    for src in sources {
        let Some(stem) = src.file_stem().map(|s| s.to_string_lossy().to_string()) else {
            continue;
        };
        if !stem.ends_with("Test") {
            continue;
        }
        let text = std::fs::read_to_string(src).unwrap_or_default();
        // Qualify with the file's declared package. A suite that declares none
        // would be launched by its bare name, which is also how `java` names a
        // class in the unnamed package -- so this stays correct either way.
        let pkg = text
            .lines()
            .find_map(|l| l.trim().strip_prefix("package "))
            .and_then(|l| l.split(';').next())
            .map(str::trim)
            .filter(|p| !p.is_empty());
        let fq = match pkg {
            Some(p) => format!("{p}.{stem}"),
            None => stem.clone(),
        };
        if has_java_main(&text) {
            out.push(fq);
        } else {
            unrunnable.push(fq);
        }
    }
    out.sort();
    unrunnable.sort();
    (out, unrunnable)
}

/// Whether `text` declares a `public static void main(...)`.
///
/// Tolerant of the modifier order and of whitespace before the parenthesis,
/// because the caller now FAILS the build on a miss rather than warning: an
/// exact-substring match would turn `static public void main(` — legal Java —
/// into a hard failure of the whole Java build, which is a worse bug than the
/// silent skip it replaced.
fn has_java_main(text: &str) -> bool {
    for line in text.lines() {
        let Some(head) = line.split("main").next().filter(|_| line.contains("main")) else {
            continue;
        };
        // The token right after `main` must open the parameter list.
        let after = &line[head.len() + "main".len()..];
        if !after.trim_start().starts_with('(') {
            continue;
        }
        let has = |kw: &str| head.split_whitespace().any(|w| w == kw);
        if has("public") && has("static") && has("void") {
            return true;
        }
    }
    false
}

/// JDK floor for everything Java this tool compiles, kept in one place so the
/// server and the shipped library cannot drift apart. Mirrors `pom.xml`'s
/// `<maven.compiler.release>`.
const JAVA_RELEASE: &str = "17";

/// The jar's JPMS automatic module name. `check_java_jars` asserts the built jar
/// derives exactly this: without pom.xml's `<Automatic-Module-Name>` entry JPMS falls
/// back to the artifactId and consumers get `ta.lib`, and a derived name is not a name
/// a library may promise. Equal to the root package, deliberately.
const JAVA_MODULE_NAME: &str = "io.github.talib";

/// Recursively collect `.java` sources under `dir`, partitioning out the files
/// that need junit (which is not in the tree).
fn collect_java_sources(
    dir: &Path,
    sources: &mut Vec<std::path::PathBuf>,
    junit_skipped: &mut Vec<String>,
) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_java_sources(&path, sources, junit_skipped);
        } else if path.extension().is_some_and(|e| e == "java") {
            let text = std::fs::read_to_string(&path).unwrap_or_default();
            if text.contains("import junit.") || text.contains("junit.framework") {
                junit_skipped.push(
                    path.file_name().unwrap_or_default().to_string_lossy().to_string(),
                );
            } else {
                sources.push(path);
            }
        }
    }
}

/// Compile the **shipped** C# library (`ta_codegen/output/csharp/library/`).
///
/// The JSON-RPC server compiles the same `.cs` sources into its own assembly,
/// so this step exists for what the server build cannot prove: the shipped
/// csproj itself and its doc-comment gate — `GenerateDocumentationFile` +
/// `TreatWarningsAsErrors` makes CS1591 an error, the C# analog of the Java
/// `-Xdoclint` step. Then compiles the doc examples against the built DLL and
/// runs the hand-written suites. Returns `true` on success.
fn build_csharp_library(root: &Path, bin_dir: &Path) -> bool {
    let lib_dir = root.join("ta_codegen/output/csharp/library");
    if !lib_dir.exists() {
        println!("  Building C# library... FAILED (no {})", lib_dir.display());
        return false;
    }

    // The suites run once per test TFM, so a TFM only the library declares is
    // packed and never executed.
    let lib_tfms = csharp_tfms(&lib_dir.join("TALib.csproj"));
    let test_tfms = csharp_tfms(&lib_dir.join("test/TALib.Test.csproj"));
    let as_set = |v: &[String]| v.iter().cloned().collect::<std::collections::BTreeSet<_>>();
    if lib_tfms.is_empty() || as_set(&lib_tfms) != as_set(&test_tfms) {
        println!(
            "  Checking C# target frameworks... FAILED (TALib.csproj declares [{}], \
             test/TALib.Test.csproj [{}]; they must be the same set)",
            lib_tfms.join(";"),
            test_tfms.join(";")
        );
        return false;
    }

    print!("  Building C# library... ");
    match std::process::Command::new("dotnet")
        .args(["build", "-c", "Release", "--nologo", "-v", "quiet"])
        .current_dir(&lib_dir)
        .status()
    {
        Ok(s) if s.success() => println!("OK"),
        Ok(s) => {
            println!("FAILED (exit {})", s.code().unwrap_or(-1));
            return false;
        }
        Err(e) => {
            println!("FAILED (dotnet not found: {})", e);
            return false;
        }
    }
    if !check_csharp_doc_examples(root, &lib_dir, &lib_tfms, bin_dir) {
        return false;
    }
    run_csharp_tests(&lib_dir, &test_tfms)
}

/// Compile the C# examples a reader copies: `/// <code>` blocks in the shipped
/// sources, and the `csharp` fences and `<pre>` programs of the package README
/// and the website. Compiled against the built `TALib.dll`, not its sources, so
/// an example calling a member that is not public fails here.
///
/// A snippet may use `core`, `close`, `outReal`, `history`, `newClose` and
/// `formingClose` without declaring them; anything else it needs, it declares.
/// One with no `using` gets `TALib` and `TALib.Metadata`; one with any gets
/// only its own plus the implicit usings of a new project, so it compiles as
/// pasted there.
fn check_csharp_doc_examples(
    root: &Path,
    lib_dir: &Path,
    tfms: &[String],
    bin_dir: &Path,
) -> bool {
    let mut sources: Vec<std::path::PathBuf> = Vec::new();
    collect_files(lib_dir, "cs", &["test", "bin", "obj"], &mut sources);
    // Each extractor, and each C# page, must yield something, or it has
    // stopped matching.
    let must_yield: Vec<std::path::PathBuf> = vec![
        lib_dir.join("README.md"),
        root.join("website/src/api/csharp/README.md"),
        root.join("website/src/api/csharp/stream/README.md"),
    ];
    let mut pages: Vec<std::path::PathBuf> = must_yield.clone();
    collect_files(&root.join("website/src"), "md", &["node_modules", ".vuepress"], &mut pages);
    sources.sort();
    pages.sort();
    pages.dedup();

    let mut snippets: Vec<(String, String)> = Vec::new();
    let mut found = [0usize; 3];
    let rel = |p: &Path| p.strip_prefix(root).unwrap_or(p).display().to_string();
    let read = |p: &Path| {
        let text = std::fs::read_to_string(p);
        if text.is_err() {
            println!("  Checking C# doc examples... FAILED (cannot read {})", rel(p));
        }
        text.ok()
    };
    for path in &sources {
        let Some(text) = read(path) else {
            return false;
        };
        for (i, body) in extract_csharp_xml_code_blocks(&text).into_iter().enumerate() {
            found[0] += 1;
            snippets.push((format!("{}#{i}", rel(path)), body));
        }
    }
    for path in &pages {
        let Some(text) = read(path) else {
            return false;
        };
        let (fences, pres) = extract_csharp_md_blocks(&text);
        if must_yield.contains(path) && fences.is_empty() && pres.is_empty() {
            println!("  Checking C# doc examples... FAILED (no example found in {})", rel(path));
            return false;
        }
        found[1] += fences.len();
        found[2] += pres.len();
        for (i, body) in fences.into_iter().chain(pres).enumerate() {
            snippets.push((format!("{}#{i}", rel(path)), body));
        }
    }

    print!("  Checking C# doc examples ({})... ", snippets.len());
    if found.contains(&0) {
        println!(
            "FAILED (found {} /// <code>, {} ```csharp and {} <pre> examples; \
             an extractor is out of step)",
            found[0], found[1], found[2]
        );
        return false;
    }

    for tfm in tfms {
        let dll = lib_dir.join(format!("bin/Release/{tfm}/TALib.dll"));
        let dir = bin_dir.join("ta_codegen_csharp_docex").join(tfm);
        let _ = std::fs::remove_dir_all(&dir);
        if std::fs::create_dir_all(&dir).is_err() {
            println!("FAILED (cannot create {})", dir.display());
            return false;
        }
        let csproj = format!(
            "<Project Sdk=\"Microsoft.NET.Sdk\">\n\
             \x20 <PropertyGroup>\n\
             \x20   <TargetFramework>{tfm}</TargetFramework>\n\
             \x20   <ImplicitUsings>enable</ImplicitUsings>\n\
             \x20   <Nullable>enable</Nullable>\n\
             \x20 </PropertyGroup>\n\
             \x20 <ItemGroup>\n\
             \x20   <Reference Include=\"{}\" />\n\
             \x20 </ItemGroup>\n\
             </Project>\n",
            dll.display()
        );
        if write_if_changed(dir.join("DocExamples.csproj"), csproj).is_err() {
            println!("FAILED (cannot write into {})", dir.display());
            return false;
        }
        for (n, (origin, body)) in snippets.iter().enumerate() {
            let mut usings: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
            let mut code = String::new();
            for line in body.lines() {
                let t = line.trim();
                let directive = t.starts_with("using ") && t.ends_with(';');
                if directive && !t.contains('(') && !t.contains('=') {
                    usings.insert(t.to_string());
                } else {
                    code.push_str("        ");
                    code.push_str(line);
                    code.push('\n');
                }
            }
            if usings.is_empty() {
                usings = ["using TALib;", "using TALib.Metadata;"].map(String::from).into();
            }
            // Fields, not locals, so a snippet that declares its own shadows them legally.
            let src = format!(
                "{}\n\
                 // From {origin}\n\
                 internal static class DocExample{n}\n\
                 {{\n\
                 \x20   static TALib.Core core = TALib.Core.Default;\n\
                 \x20   static double[] close = new double[300];\n\
                 \x20   static double[] outReal = new double[300];\n\
                 \x20   static double[] history = new double[300];\n\
                 \x20   static double newClose = 100, formingClose = 100;\n\
                 \x20   static void Snippet()\n\
                 \x20   {{\n\
                 {code}\
                 \x20   }}\n\
                 }}\n",
                usings.into_iter().collect::<Vec<_>>().join("\n")
            );
            if write_if_changed(dir.join(format!("DocExample{n}.cs")), src).is_err() {
                println!("FAILED (cannot write into {})", dir.display());
                return false;
            }
        }
        match std::process::Command::new("dotnet")
            .args(["build", "-c", "Release", "--nologo", "-v", "quiet"])
            .current_dir(&dir)
            .output()
        {
            Ok(o) if o.status.success() => {}
            Ok(o) => {
                println!("FAILED ({tfm})");
                for (n, (origin, _)) in snippets.iter().enumerate() {
                    println!("    DocExample{n} = {origin}");
                }
                print!("{}", String::from_utf8_lossy(&o.stdout));
                return false;
            }
            Err(e) => {
                println!("FAILED (dotnet not found: {e})");
                return false;
            }
        }
    }
    println!("OK");
    true
}

/// Files with extension `ext` under `dir`, skipping directories named in `skip`.
fn collect_files(dir: &Path, ext: &str, skip: &[&str], out: &mut Vec<std::path::PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if !skip.contains(&name.as_str()) {
                collect_files(&path, ext, skip, out);
            }
        } else if path.extension().is_some_and(|e| e == ext) {
            out.push(path);
        }
    }
}

fn unescape_xml(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

/// The bodies of every `/// <code>` ... `/// </code>` block in `text`.
fn extract_csharp_xml_code_blocks(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut cur: Option<Vec<String>> = None;
    for line in text.lines() {
        let Some(doc) = line.trim_start().strip_prefix("///") else {
            continue;
        };
        let doc = doc.strip_prefix(' ').unwrap_or(doc);
        match (cur.as_mut(), doc.trim()) {
            (None, "<code>") => cur = Some(Vec::new()),
            (Some(_), "</code>") => out.push(cur.take().unwrap_or_default().join("\n")),
            (Some(buf), _) => buf.push(unescape_xml(doc)),
            (None, _) => {}
        }
    }
    out
}

/// A Markdown page's ```` ```csharp ```` fences, and its `<pre>` blocks that
/// are programs (open with `using`) rather than signatures, tags stripped.
fn extract_csharp_md_blocks(text: &str) -> (Vec<String>, Vec<String>) {
    let tag = regex::Regex::new("<[^>]*>").expect("static regex");
    let (mut fences, mut pres) = (Vec::new(), Vec::new());
    let mut fence: Option<Vec<&str>> = None;
    let mut pre: Option<Vec<String>> = None;
    for line in text.lines() {
        let mut rest = line;
        if fence.is_none() && pre.is_none() {
            if line.trim() == "```csharp" {
                fence = Some(Vec::new());
                continue;
            }
            let Some((_, after)) = line.split_once("<pre>") else {
                continue;
            };
            pre = Some(Vec::new());
            rest = after;
        }
        if let Some(buf) = fence.as_mut() {
            if line.trim() == "```" {
                fences.push(fence.take().unwrap_or_default().join("\n"));
            } else {
                buf.push(line);
            }
        } else if let Some(buf) = pre.as_mut() {
            let (head, done) = rest.split_once("</pre>").map_or((rest, false), |(h, _)| (h, true));
            buf.push(unescape_xml(&tag.replace_all(head, "")));
            if done {
                let body = pre.take().unwrap_or_default().join("\n");
                if body.trim_start().starts_with("using ") {
                    pres.push(body);
                }
            }
        }
    }
    (fences, pres)
}

/// Run the hand-written C# suites, once per target framework.
///
/// A missing RUNTIME for a declared TFM is reported as SKIPPED rather than
/// failing the build: `dotnet build` only needs the reference assemblies, which
/// restore from NuGet, so a box can compile a TFM it cannot launch. It is
/// printed loudly so the gap is visible in the log instead of reading as
/// coverage.
///
/// Skipping them ALL is a failure, though. The tolerance above is "the others
/// still ran"; with the library on a single TFM there are no others, so one
/// skip would mean the suite reported success having executed nothing.
fn run_csharp_tests(lib_dir: &Path, tfms: &[String]) -> bool {
    let test_dir = lib_dir.join("test");
    if !test_dir.exists() {
        println!("  Running C# tests... FAILED (no {})", test_dir.display());
        return false;
    }

    print!("  Building C# tests... ");
    match std::process::Command::new("dotnet")
        .args(["build", "-c", "Release", "--nologo", "-v", "quiet"])
        .current_dir(&test_dir)
        .status()
    {
        Ok(s) if s.success() => println!("OK"),
        Ok(s) => {
            println!("FAILED (exit {})", s.code().unwrap_or(-1));
            return false;
        }
        Err(e) => {
            println!("FAILED (dotnet not found: {})", e);
            return false;
        }
    }

    let mut ran = 0;
    for tfm in tfms {
        print!("  Running C# tests ({tfm})... ");
        let out = std::process::Command::new("dotnet")
            .args(["run", "-c", "Release", "--no-build", "-f", tfm])
            .current_dir(&test_dir)
            .output();
        match out {
            Ok(o) if o.status.success() => {
                print!("{}", String::from_utf8_lossy(&o.stdout));
                ran += 1;
            }
            Ok(o) => {
                let combined = format!(
                    "{}{}",
                    String::from_utf8_lossy(&o.stdout),
                    String::from_utf8_lossy(&o.stderr)
                );
                // "You must install or update .NET" — the TFM compiles but its
                // runtime is absent. Not a test failure; a coverage gap.
                if combined.contains("You must install or update .NET")
                    || combined.contains("not found and no additional frameworks")
                {
                    println!("SKIPPED (no {tfm} runtime installed — this TFM went UNTESTED)");
                } else {
                    println!("FAILED (exit {})", o.status.code().unwrap_or(-1));
                    print!("{combined}");
                    return false;
                }
            }
            Err(e) => {
                println!("FAILED (dotnet not found: {e})");
                return false;
            }
        }
    }

    // Skipping SOME target framework is a coverage gap worth tolerating (the
    // others still ran). Skipping them ALL means the suite reported success
    // having executed nothing, which is the failure mode every gate in this
    // tree exists to prevent — and with the library on a single TFM, one skip
    // is all of them.
    if ran == 0 {
        println!("  Running C# tests... FAILED (no target framework could be run — nothing was tested)");
        return false;
    }
    true
}

/// The `<TargetFrameworks>` (or singular `<TargetFramework>`) of a csproj, in
/// declaration order, ignoring XML comments.
fn csharp_tfms(csproj: &Path) -> Vec<String> {
    let Ok(text) = std::fs::read_to_string(csproj) else {
        return Vec::new();
    };
    let text = regex::Regex::new("(?s)<!--.*?-->").expect("static regex").replace_all(&text, "");
    for (open, close) in [
        ("<TargetFrameworks>", "</TargetFrameworks>"),
        ("<TargetFramework>", "</TargetFramework>"),
    ] {
        if let Some(start) = text.find(open) {
            let rest = &text[start + open.len()..];
            if let Some(end) = rest.find(close) {
                return rest[..end]
                    .split(';')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
        }
    }
    Vec::new()
}

/// The hand-written Rust library sources that ship inside the generated crate,
/// copied from `ta_codegen/generator/templates/rust/` (verbatim, except the builder
/// sample `types.rs` takes from [`EXAMPLE_CONFIGURATION`]). `types.rs` holds
/// `Core`/`CoreBuilder` and its API tests (issue #144); `c_math.rs` the C-exact
/// `max`/`min`/`floor`/`ceil` the bodies call (issue #438); the rest are
/// `#[cfg(test)]`-only modules — DIV's zero-divisor result (issue #249), the
/// batch bodies' scratch-buffer election (issue #146), the streaming tier's
/// non-finite input rejection, and a handle's `OutRange` against batch (issue
/// #241). All are listed in the Rust backend's `clean_keep`, so `generate` never
/// deletes them.
const RUST_TEMPLATE_MODULES: &[&str] =
    &["types", "c_math", "lanes", "div_zero", "scratch_election", "stream_finite", "stream_out_range"];

/// Of [`RUST_TEMPLATE_MODULES`], the ones that exist only for `cargo test` and so
/// are declared `#[cfg(test)]` in the generated `mod.rs`.
const RUST_TEST_ONLY_MODULES: &[&str] =
    &["div_zero", "scratch_election", "stream_finite", "stream_out_range"];

/// `#[cfg(test)]` modules that `generate` WRITES into `src/ta_func/` rather than
/// copying from `templates/rust/` — the phantom-I/O sweep, whose two probes per
/// indicator and their ~970 call sites are emitted from the IR
/// (`backends::rust_phantom_io`).
///
/// In `src/` rather than `tests/` because it probes `<N>_Impl`, which is
/// `pub(crate)` (#265). Also listed in the Rust backend's `clean_keep`, or the
/// stale-file sweep deletes it for naming no indicator.
const RUST_GENERATED_TEST_MODULES: &[&str] = &["no_phantom_io"];

/// Version of the `ta-lib-dispatch` support crate — deliberately decoupled from
/// the repo `VERSION` the other three members track, because it changes only
/// when what it dispatches does.
///
/// A published `.crate` is immutable, so any change to what it contains needs a
/// new version here, and a new MINOR: cargo keeps one version of a crate per
/// compatible range, so two `ta-lib` releases pinning two 0.1.x could not be in
/// one dependency graph. **The consequence is a publish order, not just a number** —
/// `ta-lib` pins `=DISPATCH_VERSION`, so `cargo publish` of dispatch has to land
/// first or ta-lib's dependency does not resolve.
const DISPATCH_VERSION: &str = "0.2.0";

/// A Rust sample that both crate front pages carry -- the `lib.rs` crate docs
/// and `README.md` -- and, for the builder, the `Core` and `CoreBuilder` item
/// docs in `types.rs`.
struct FrontPageExample {
    /// The crate items the body names. The README rendering appends `RetCode`
    /// for its `fn main` signature, so leave it out unless the body itself
    /// spells it.
    uses: &'static [&'static str],
    /// Statements, unindented and unwrapped: no `fn main`, no trailing `Ok`.
    /// The `?` operator is expected -- both wrappers absorb it.
    body: &'static str,
}

impl FrontPageExample {
    /// The `use` line, in the one shape rustfmt would leave alone: braces only
    /// where there is more than one item.
    fn use_line(items: &[&str]) -> String {
        match items {
            [only] => format!("use ta_lib::{only};"),
            many => format!("use ta_lib::{{{}}};", many.join(", ")),
        }
    }

    /// The doctest as doc-comment lines: `//!` for `lib.rs`, `///` for an item.
    fn as_doc(&self, prefix: &str) -> String {
        let mut out = format!("{prefix} ```\n");
        for line in [Self::use_line(self.uses), String::new()]
            .into_iter()
            .chain(self.body.lines().map(str::to_string))
        {
            if line.is_empty() {
                out.push_str(prefix);
                out.push('\n');
            } else {
                out.push_str(prefix);
                out.push(' ');
                out.push_str(&line);
                out.push('\n');
            }
        }
        out.push_str(&format!("{prefix} # Ok::<(), ta_lib::RetCode>(())\n{prefix} ```"));
        out
    }

    /// The fenced block for `README.md`: a `fn main` a reader can paste into an
    /// empty binary, which is what a front page outside rustdoc has to be.
    fn as_readme(&self) -> String {
        let mut items: Vec<&str> = self.uses.to_vec();
        if !items.contains(&"RetCode") {
            items.push("RetCode");
        }
        let mut out = format!(
            "```rust\n{}\n\nfn main() -> Result<(), RetCode> {{\n",
            Self::use_line(&items)
        );
        for line in self.body.lines() {
            if line.is_empty() {
                out.push('\n');
            } else {
                out.push_str("    ");
                out.push_str(line);
                out.push('\n');
            }
        }
        out.push_str("    Ok(())\n}\n```");
        out
    }
}

const EXAMPLE_QUICK_START: FrontPageExample = FrontPageExample {
    uses: &["Core", "RetCode"],
    body: r#"let close = [11.0, 12.0, 13.0, 14.0, 15.0, 16.0, 17.0, 18.0, 19.0, 20.0];
let core = Core::new();
let mut sma = vec![0.0; close.len()];

let out = core.sma(0, close.len() - 1, &close, 3, &mut sma)?;

// The first 3-period average lands at input index 2 (the lookback):
assert_eq!((out.beg_idx, out.count), (2, 8));
assert_eq!(sma[0], 12.0); // (11 + 12 + 13) / 3"#,
};

/// The builder. The read-back is what makes it an assertion rather than a
/// syntax demonstration: `build()` is the tier that can reject, so a sample
/// that stops at `build()?` proves only that the call compiles.
const EXAMPLE_PAD: FrontPageExample = FrontPageExample {
    uses: &["Core", "RetCode"],
    body: r#"let close = [11.0, 12.0, 13.0, 14.0, 15.0, 16.0];
let last = close.len() - 1;
let core = Core::new();
let mut fast = vec![0.0; close.len()];
let mut slow = vec![0.0; close.len()];

core.sma(0, last, &close, 2, &mut fast)?.pad(&mut fast, f64::NAN)?;
core.sma(0, last, &close, 4, &mut slow)?.pad(&mut slow, f64::NAN)?;

// fast: [NaN, 11.5, 12.5, 13.5, 14.5, 15.5]
// slow: [NaN,  NaN,  NaN, 12.5, 13.5, 14.5]
assert!(slow[2].is_nan());
assert_eq!((fast[3], slow[3]), (13.5, 12.5)); // both for bar 3"#,
};

const EXAMPLE_CONFIGURATION: FrontPageExample = FrontPageExample {
    uses: &["Core", "FuncUnstId"],
    body: r#"let core = Core::builder()
    .unstable_period(FuncUnstId::EMA, 10)
    .build()?;

assert_eq!(core.get_unstable_period(FuncUnstId::EMA)?, 10);"#,
};

/// The streaming tier, and the one sample that has to show all four of the
/// contract's moving parts: warm-up, peek, commit, and a rejected bar.
const EXAMPLE_LIVE_DATA: FrontPageExample = FrontPageExample {
    uses: &["Core"],
    body: r#"let history = [11.0, 12.0, 13.0, 14.0, 15.0];
let core = Core::new();
let (mut sma, last) = core.sma_open(&history, 3)?;

assert_eq!(last, 14.0); // (13 + 14 + 15) / 3, the last history bar
assert_eq!(sma.out_range().count, 3);

// A bar that has not closed yet: ask without committing it.
assert_eq!(sma.peek(16.0)?, 15.0);
assert_eq!(sma.out_range().count, 3);

// Once it closes, commit it — same value, and the range advances.
assert_eq!(sma.update(16.0)?, 15.0);
assert_eq!(sma.out_range().count, 4);

// A non-finite bar is rejected, and the rejection costs nothing at all:
// no state, no value, no range.
assert!(sma.update(f64::NAN).is_err());
assert_eq!(sma.out_range().count, 4);

// Re-feed the bar when a corrected value arrives, or — when none is coming —
// count it and carry on. Its output is the previous one, held.
sma.advance()?;
assert_eq!(sma.out_range().count, 5);
assert_eq!(sma.value(), 15.0);"#,
};

fn generate_rust_crate_scaffolding(
    out_base: &Path,
    funcs: &[ir::FuncDef],
    templates: &Path,
    enums: &std::collections::HashMap<String, ir::EnumDef>,
) {
    // Single source of truth for the crate version: the VERSION file at the
    // repo root (kept in sync across all packaging by scripts/sync.py).
    // Hardcoding it here once made a release bump fail the regen-check gate.
    let repo_root = out_base
        .parent()
        .and_then(|p| p.parent())
        .expect("cannot derive repo root from output dir")
        .to_path_buf();
    let version_path = repo_root.join("VERSION");
    let crate_version = std::fs::read_to_string(&version_path)
        .unwrap_or_else(|e| panic!("cannot read {}: {e}", version_path.display()))
        .trim()
        .to_string();
    // The crate's shop window — the Cargo.toml description (the crates.io
    // search-result tagline), the lib.rs crate docs and README.md — quotes a
    // candlestick count and an install requirement. Derive both, never re-type
    // them: the install line said `ta-lib = "0.6"`, which resolves to nothing at
    // all (#179 A1). `funcs` is every definition even under `--func=`, so the
    // count is whole-corpus by construction.
    let n_candles = funcs.iter().filter(|f| f.group == "Pattern Recognition").count();
    // The caret requirement a user should pin: the released major.minor.
    let install_req = crate_version
        .rsplit_once('.')
        .map_or_else(|| crate_version.clone(), |(major_minor, _)| major_minor.to_string());
    // The crate-docs category index (#179 D6): the grouping the registry has
    // always known, finally said in the docs. Built in `rust_doc` rather than
    // here so it is reachable from `tests/backend_suite.rs` — `funcs` is the
    // whole corpus, and the property worth pinning is that every one of them
    // reaches the page.
    let func_index = backends::rust_doc::category_index(funcs);
    // Applied to the two long prose literals below, which hold Rust and TOML
    // samples and so cannot be `format!` strings (every brace would need
    // doubling, in text that is read far more often than it is edited).
    let fill = |text: &str| {
        text.replace("$N_CANDLES", &n_candles.to_string())
            .replace("$INSTALL_REQ", &install_req)
            .replace("$FUNC_INDEX", &func_index)
            .replace("$EX_QUICK_START_DOC", &EXAMPLE_QUICK_START.as_doc("//!"))
            .replace("$EX_QUICK_START_MD", &EXAMPLE_QUICK_START.as_readme())
            .replace("$EX_CONFIGURATION_DOC", &EXAMPLE_CONFIGURATION.as_doc("//!"))
            .replace("$EX_PAD_MD", &EXAMPLE_PAD.as_readme())
            .replace("$EX_CONFIGURATION_MD", &EXAMPLE_CONFIGURATION.as_readme())
            .replace("$EX_LIVE_DATA_DOC", &EXAMPLE_LIVE_DATA.as_doc("//!"))
            .replace("$EX_LIVE_DATA_MD", &EXAMPLE_LIVE_DATA.as_readme())
    };
    // Two-crate Cargo workspace: `library/` is the published `ta-lib` crate;
    // `tools/` holds the JSON-RPC server/bench — a layer on top of the library.
    let rust_dir = out_base.join("rust"); // workspace root
    let lib_dir = rust_dir.join("library");
    let src_dir = lib_dir.join("src");
    let ta_func_dir = src_dir.join("ta_func");
    let tools_dir = rust_dir.join("tools");
    let bin_dir = tools_dir.join("src/bin");

    std::fs::create_dir_all(&ta_func_dir).unwrap();
    std::fs::create_dir_all(&bin_dir).unwrap();

    // --- LICENSE, one copy per published crate (#179 A3) ---
    // A `.crate` is a source redistribution, and BSD-3 clause 1 requires the
    // notice to travel with it; `license = "BSD-3-Clause"` is only an SPDX
    // label and cargo injects no file for it. Neither manifest has
    // include/exclude, so a copy at the package root is packaged as-is.
    // `tools/` is `publish = false` and is therefore not a redistribution.
    let license_text = std::fs::read_to_string(repo_root.join("LICENSE")).unwrap_or_else(|e| {
        panic!("cannot read {}: {e}", repo_root.join("LICENSE").display())
    });
    write_if_changed(lib_dir.join("LICENSE"), &license_text).unwrap();
    println!("  Scaffolding -> {}", lib_dir.join("LICENSE").display());

    // --- workspace Cargo.toml (virtual manifest — profiles apply at the root) ---
    // `release` must stay cargo's default: it is what a dependent crate gets,
    // so the servers and benches measure the crate as its users build it.
    let workspace_toml = "[workspace]\nmembers = [\"dispatch\", \"library\", \"tools\"]\nresolver = \"2\"\n\n\
        [profile.tuned]\ninherits = \"release\"\nlto = \"thin\"\ncodegen-units = 1\n";
    write_if_changed(rust_dir.join("Cargo.toml"), workspace_toml).unwrap();

    // --- dispatch/: the run-time dispatch crate, FMA clones (#156) and vForce (#701) ---
    // Every `unsafe` in the Rust workspace lives here, next to what justifies it,
    // so the library crate keeps #![forbid(unsafe_code)] (unsafe expanded from an
    // external macro is exempt from the caller's lint).
    // The vendoring unit is therefore this workspace directory, not library/ alone.
    let dispatch_dir = rust_dir.join("dispatch");
    let dispatch_src = dispatch_dir.join("src");
    std::fs::create_dir_all(&dispatch_src).unwrap();
    write_if_changed(dispatch_dir.join("LICENSE"), &license_text).unwrap();
    let dispatch_toml = format!(
        "[package]\nname = \"ta-lib-dispatch\"\nversion = \"{DISPATCH_VERSION}\"\nedition = \"2021\"\nrust-version = \"1.86\"\n\
        description = \"Runtime dispatch to CPU features and the platform's vector math library for the ta-lib crate (internal support crate).\"\n\
        license = \"BSD-3-Clause\"\nhomepage = \"https://ta-lib.org\"\nrepository = \"https://github.com/TA-Lib/ta-lib\"\n\
        documentation = \"https://docs.rs/ta-lib-dispatch\"\nreadme = \"README.md\"\n\
        keywords = [\"fma\", \"target-feature\", \"cpu-features\", \"dispatch\", \"ta-lib\"]\n\
        categories = [\"hardware-support\", \"mathematics\"]\n\n\
        [lib]\nname = \"ta_lib_dispatch\"\npath = \"src/lib.rs\"\n"
    );
    write_if_changed(dispatch_dir.join("Cargo.toml"), dispatch_toml).unwrap();
    let dispatch_readme = r#"# ta-lib-dispatch

[![crates.io](https://img.shields.io/crates/v/ta-lib-dispatch.svg)](https://crates.io/crates/ta-lib-dispatch) [![docs.rs](https://docs.rs/ta-lib-dispatch/badge.svg)](https://docs.rs/ta-lib-dispatch)

The run-time dispatch of the [`ta-lib`](https://crates.io/crates/ta-lib) crate,
part of the [TA-Lib](https://ta-lib.org) project. Every line of `unsafe` in the
pair is here, so that `ta-lib` itself can be `#![forbid(unsafe_code)]`.

## Fused multiply-add

[Fused multiply-add](https://en.wikipedia.org/wiki/Multiply%E2%80%93accumulate_operation)
(FMA) computes `a * b + c` in one rounding step instead of two, and has
been a hardware x86-64 instruction since 2013 (Haswell). A published crate
has to run on any x86-64 CPU, though, so it can't require that instruction
at compile time — the safe fallback is a software `fma()` call through
libm, which costs up to ~7x in execution speed on FMA-heavy code.

`dispatch_fma!` checks `is_x86_feature_detected!("fma")` once, then calls
whichever of two compiled clones — one built with
`#[target_feature(enable = "fma")]`, one without — matches the CPU. Both
produce identical, correctly-rounded results; only speed changes.

`try_fma!` and, on AArch64, `try_neon!` do the same for a clone written with
vectors, which has no other version: they answer `None` where the CPU lacks
them. `store` writes such a vector to an array.

## Vector math

On macOS on Apple Silicon, the `vmath` module gives slice-to-slice `sin`,
`exp`, `ln` and nine more from vForce, the array routines of Apple's
Accelerate framework. They are bound at run time with `dlopen`, never linked,
so a program that does not use them pays nothing at start-up. Their results
can differ from the `f64` methods' in the last bits. On every other platform
the module answers that there is no such library, and the caller uses the
`f64` methods.

## Do you need this crate directly?

Almost certainly not. `ta-lib` already depends on an exact-pinned version
of this crate — what is here is an internal contract between the two, not a
public API.

## License

BSD-3-Clause — see
[LICENSE](https://github.com/TA-Lib/ta-lib/blob/main/LICENSE).
"#;
    write_if_changed(dispatch_dir.join("README.md"), dispatch_readme).unwrap();
    let dispatch_lib = r#"// Crate docs = README.md verbatim (single source for crates.io + docs.rs;
// see README.md for the actual text).
#![doc = include_str!("../README.md")]

pub mod vmath;

/// Dispatch one indicator call to its hardware-FMA clone when the CPU supports
/// FMA, else to the portable implementation.
///
/// Both paths compute IEEE-754 correctly-rounded fused multiply-adds (`vfmadd`
/// vs libm `fma()`), so which one runs can change speed, never bits.
///
/// # Contract (enforced by ta_codegen, not checkable by a macro)
///
/// `$fma` must name a method whose only `#[target_feature]` requirement is
/// `fma`; the generator emits the clone and this dispatch call as a pair.
#[macro_export]
macro_rules! dispatch_fma {
    ($core:expr, $fma:ident, $plain:ident, ( $($arg:expr),* $(,)? )) => {
        if std::arch::is_x86_feature_detected!("fma") {
            // SAFETY: $fma's only target_feature requirement is "fma", proven
            // present on this CPU by the guard above.
            unsafe { $core.$fma($($arg),*) }
        } else {
            $core.$plain($($arg),*)
        }
    };
}

/// `Some` of the call to a clone whose only `#[target_feature]` requirement is
/// `fma`, or `None` where the CPU has none.
#[macro_export]
macro_rules! try_fma {
    ($core:expr, $fma:ident, ( $($arg:expr),* $(,)? )) => {
        if std::arch::is_x86_feature_detected!("fma") {
            // SAFETY: $fma's only target_feature requirement is "fma", proven
            // present on this CPU by the guard above.
            Some(unsafe { $core.$fma($($arg),*) })
        } else {
            None
        }
    };
}

/// The same on AArch64, where the only requirement is `neon`.
#[macro_export]
macro_rules! try_neon {
    ($core:expr, $neon:ident, ( $($arg:expr),* $(,)? )) => {
        if std::arch::is_aarch64_feature_detected!("neon") {
            // SAFETY: $neon's only target_feature requirement is "neon", proven
            // present on this CPU by the guard above.
            Some(unsafe { $core.$neon($($arg),*) })
        } else {
            None
        }
    };
}

/// Writes four values at once, where `Cell::set` for each leaves LLVM with two
/// writes of two.
///
/// # Safety
///
/// The CPU must have AVX, which the compiler asks of the caller.
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx")]
#[inline]
pub fn store(to: &[core::cell::Cell<f64>; 4], values: core::arch::x86_64::__m256d) {
    // SAFETY: `to` is four consecutive doubles, writable through their cells,
    // and the instruction needs no alignment.
    unsafe { core::arch::x86_64::_mm256_storeu_pd(to.as_ptr().cast::<f64>().cast_mut(), values) }
}

/// Two values at once, which no safe intrinsic reads.
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
pub fn load2(from: &[f64; 2]) -> core::arch::wasm32::v128 {
    // SAFETY: `from` is 16 readable bytes, and the instruction needs no alignment.
    unsafe { core::arch::wasm32::v128_load(from.as_ptr().cast()) }
}

/// Writes two values at once.
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
pub fn store2(to: &mut [f64; 2], values: core::arch::wasm32::v128) {
    // SAFETY: `to` is 16 writable bytes, and the instruction needs no alignment.
    unsafe { core::arch::wasm32::v128_store(to.as_mut_ptr().cast(), values) }
}
"#;
    write_if_changed(dispatch_src.join("lib.rs"), format!("{}{dispatch_lib}", ta_codegen_lib::backends::ta_abstract_c::LICENSE)).unwrap();
    copy_if_changed(&templates.join("dispatch/vmath.rs"), &dispatch_src.join("vmath.rs")).unwrap();
    println!("  Scaffolding -> {}", dispatch_dir.join("Cargo.toml").display());
    println!("  Scaffolding -> {}", dispatch_dir.join("README.md").display());

    // --- library/Cargo.toml (the published `ta-lib` crate — no bin; one
    //     internal dep: the dispatch crate, exact-pinned) ---
    // rust-version: `std::hint::select_unpredictable` (1.88), without which
    // LLVM leaves some C selects as data-dependent branches (#438). The
    // dispatch crate's own floor stays at its published 1.86.
    let lib_toml_head = format!(
        "[package]\nname = \"ta-lib\"\nversion = \"{crate_version}\"\nedition = \"2021\"\nrust-version = \"1.88\"\n\
         description = \"Technical analysis library: 200+ indicators (SMA, EMA, RSI, MACD, \
         Bollinger Bands, ATR, Stochastic, candlestick patterns) — the official Rust port of \
         TA-Lib, verified against the C reference.\""
    );
    let lib_toml_tail = r#"
license = "BSD-3-Clause"
homepage = "https://ta-lib.org"
repository = "https://github.com/TA-Lib/ta-lib"
documentation = "https://docs.rs/ta-lib"
readme = "README.md"
keywords = ["technical-analysis", "finance", "trading", "indicators", "candlestick"]
categories = ["finance", "mathematics", "algorithms"]

[lib]
name = "ta_lib"
path = "src/lib.rs"

[dependencies]
# Exact pin (companion-crate pattern, like serde_derive): that crate is an
# internal contract, so a published ta-lib must never float onto a newer
# dispatch release. Publish order when releasing to crates.io: dispatch
# first, then ta-lib (cargo strips `path` and resolves by version).
#
# While the pinned dispatch version is not on crates.io yet, `cargo package -p
# ta-lib` on its own cannot resolve it. Package the pair — `cargo package -p
# ta-lib-dispatch -p ta-lib` — and cargo verifies ta-lib against a temporary
# registry built from the sibling.
"#;
    let lib_toml_dep = format!(
        "ta-lib-dispatch = {{ path = \"../dispatch\", version = \"={DISPATCH_VERSION}\" }}\n\n[lints.rust]\nunexpected_cfgs = {{ level = \"warn\", check-cfg = [\"cfg(ta_lib_npm)\"] }}\n"
    );
    let lib_cargo_path = lib_dir.join("Cargo.toml");
    write_if_changed(
        &lib_cargo_path,
        format!("{lib_toml_head}{lib_toml_tail}{lib_toml_dep}"),
    )
    .unwrap();
    println!("  Scaffolding -> {}", lib_cargo_path.display());

    // Denied in lib.rs. A float max/min the emitter misreads as an integer one
    // renders as the f64 method and would otherwise compile.
    let clippy_toml_path = lib_dir.join("clippy.toml");
    write_if_changed(
        &clippy_toml_path,
        r#"disallowed-methods = [
    { path = "f64::max", reason = "C's max() is `a > b ? a : b`; use c_max" },
    { path = "f64::min", reason = "C's min() is `a < b ? a : b`; use c_min" },
    { path = "f64::floor", reason = "a libm call without SSE4.1; use c_floor" },
    { path = "f64::ceil", reason = "a libm call without SSE4.1; use c_ceil" },
]
"#,
    )
    .unwrap();
    println!("  Scaffolding -> {}", clippy_toml_path.display());

    // --- tools/Cargo.toml (server/bench crate; depends on the library) ---
    //
    // `arbitrary_precision` is load-bearing, not a nicety. serde_json's default
    // number parser scales the significand by an f64 power of ten, which is not
    // correctly rounded: it returns 2.7755575615628914e-16 (the shortest repr of
    // 1.25 * 2^-52) ONE ULP LOW. strtod, Double.parseDouble and double.Parse are
    // all correctly rounded, so the Rust server alone was computing on different
    // inputs than the other three, and every cross-language comparison that went
    // over the decimal transport silently compared unequal data. The feature keeps
    // the original text and defers to std's parser, which is exact.
    //
    // Found via CDLLONGLINE on the DBL_EPSILON dataset (#164): there
    // `upperShadow` and `candleaverage(ShadowShort)` are EXACTLY equal, so one ULP
    // on inHigh flips `<` and the whole output from 0 to -100. The shipped crate
    // was always right — handed the same bits it answers 0, like C.
    let tools_toml = format!(
        "[package]\nname = \"ta-lib-tools\"\nversion = \"{crate_version}\"\nedition = \"2021\"\n\
         publish = false\n\n[[bin]]\nname = \"ta_codegen_serve\"\n\
         path = \"src/bin/ta_codegen_serve.rs\"\n\n[dependencies]\n\
         ta-lib = {{ path = \"../library\" }}\n\
         serde_json = {{ version = \"1\", features = [\"arbitrary_precision\"] }}\n"
    );
    let tools_cargo_path = tools_dir.join("Cargo.toml");
    write_if_changed(&tools_cargo_path, tools_toml).unwrap();
    println!("  Scaffolding -> {}", tools_cargo_path.display());

    // --- .cargo/config.toml ---
    let cargo_config_dir = rust_dir.join(".cargo");
    std::fs::create_dir_all(&cargo_config_dir).unwrap();
    let cargo_config = r#"# No target-cpu or rustflags: with the default release profile this is how
# a crate depending on ta-lib builds it, so local servers and benches measure that.
# Opt in explicitly: RUSTFLAGS="-C target-cpu=native", or `--profile tuned`.
[build]
"#;
    write_if_changed(cargo_config_dir.join("config.toml"), cargo_config).unwrap();

    // --- src/lib.rs ---
    let lib_rs = r#"//! # TA-Lib: Technical Analysis Library
//!
//! 200+ technical-analysis indicators — moving averages, momentum oscillators,
//! volatility bands, volume studies, Hilbert Transform cycle analysis, statistics,
//! price transforms, and $N_CANDLES candlestick-pattern recognizers — as a pure-Rust crate.
//!
//! This is the official Rust port of [TA-Lib](https://ta-lib.org): every function is
//! generated from the same canonical definitions as the C library and verified
//! against the C reference implementation.
//!
//! # Quick start
//!
$EX_QUICK_START_DOC
//!
//! # API shape
//!
//! Every indicator is a method on [`Core`] and follows the same pattern:
//!
//! * Inputs are `&[f64]` slices, computed over the range `startIdx..=endIdx`.
//! * Outputs are written into caller-provided `&mut` slices. An indicator consumes a
//!   number of leading values (its *lookback*) before producing output — query it with
//!   the matching `*_lookback` method (e.g. [`Core::sma_lookback`]).
//! * Integer parameters accept [`Core::INTEGER_DEFAULT`], and real parameters
//!   [`Core::REAL_DEFAULT`], to select their default value; a moving-average type takes
//!   [`MAType::DEFAULT`] instead, the sentinel being unrepresentable at a typed enum.
//! * Every call returns [`Result`]`<`[`OutRange`]`, `[`RetCode`]`>`, so it composes with
//!   `?`. [`OutRange`] says where the values start ([`beg_idx`](OutRange::beg_idx), in the
//!   input series' coordinates) and how many there are ([`count`](OutRange::count)).
//!   A range that ends before the lookback is a **success with no values**, not an error.
//!
//! [`Core`] is immutable after construction: its per-instance settings — unstable
//! period, EMA variation and candlestick thresholds — are chosen up front with
//! [`Core::builder()`] and then frozen, so a `Core` is `Send + Sync` and
//! can be shared read-only across threads (e.g. via `Arc`) with no locking:
//!
$EX_CONFIGURATION_DOC
//!
//! The setters are infallible so that they chain; a rejected argument is
//! reported once, by `build()`, as [`RetCode::BadParam`].
//!
//! To change a setting, build a new `Core` (cloning is cheap); [`Core::to_builder()`]
//! seeds a builder from an existing instance.
//!
//! The crate is `#![forbid(unsafe_code)]`: a bounds violation panics, it never
//! triggers undefined behavior. On x86-64, the batch entry
//! points of indicators built on fused multiply-adds, and the stream `update`
//! of those with enough fused arithmetic per bar, are compiled twice and the
//! hardware-FMA clone is selected at runtime (the same dispatch the C library
//! performs via `target_clones`); both paths are correctly rounded, so results
//! are bit-identical either way. On macOS on Apple Silicon, the batch entry
//! points of the functions that are one math-library call per value (`sin`,
//! `exp`, `ln` and the like) call vForce, the array routines of Apple's
//! Accelerate framework, as the C library does; their results can differ from
//! the stream `update`'s in the last bits, and
//! [`abstract_api::get_runtime_info`] tells whether they are in use. Both need
//! `unsafe`, and all of it is in `ta-lib-dispatch`: the clone is called inside
//! the `is_x86_feature_detected!("fma")` test that has just proved it sound
//! (`forbid` here does not see it because it expands from another crate's
//! macro), and vForce is bound at run time behind a safe function over slices.
//!
//! On wasm32, leave the `relaxed-simd` target feature off: with it, results
//! depend on whether the engine's host CPU has FMA.
//!
//! # Live data
//!
//! The calls above take a whole series at once. For a feed that arrives one bar
//! at a time, each indicator also has a *streaming* form: an `*_open` method
//! ([`Core::sma_open`], [`Core::rsi_open`], …) warms a handle up on the history
//! you already have, and from then on one bar in gives that bar's value out.
//!
$EX_LIVE_DATA_DOC
//!
//! The handle's value at every bar is bit-identical to what the batch call
//! reports for that bar, apart from
//! [a few stated exceptions](https://ta-lib.org/spec/streaming/#rh1). [`SmaStream::out_range`] carries the same
//! [`OutRange`] the batch tier returns — the bars the handle has an output for
//! — and every bar [`SmaStream::update`] accepts advances it by one. A rejected
//! bar advances nothing; [`SmaStream::advance`] is how a caller counts one it
//! decided not to feed. [`SmaStream::peek`] leaves it alone; cloning a handle
//! forks an independent stream, and dropping it closes the stream.
//!
//! The full function reference, grouped by category, is at
//! [ta-lib.org/functions](https://ta-lib.org/functions/); the guides are at
//! [ta-lib.org/api/rust](https://ta-lib.org/api/rust/) and, for the streaming
//! tier, [ta-lib.org/api/rust/stream](https://ta-lib.org/api/rust/stream/).
//!
//! # Indicators by category
//!
//! Every indicator is a method on [`Core`], and the methods are one flat
//! alphabetical list — so this is where the grouping lives. It is the same
//! grouping the registry answers at run time ([`abstract_api::Group`], reported
//! per function as [`FuncInfo::group`](abstract_api::FuncInfo::group)), and each
//! entry carries that row's own one-line hint. Follow a link for the function's
//! formula, arguments, ranges and a runnable example.
//!
$FUNC_INDEX

#![forbid(unsafe_code)]
// Every public item, and every public enum variant and struct field, carries its
// own documentation (#179 D7). `warn` rather than `deny` so that a future rustc
// widening the lint cannot break a downstream build; the nightly's
// `cargo clippy -- -D warnings` is what makes it a gate here.
#![warn(missing_docs)]
// The C API's names; the zero each C local is declared with, kept even where
// every path assigns before reading; the candlestick predicates' C grouping.
#![allow(non_snake_case, non_camel_case_types, unused_assignments, unused_parens)]
// Generated code: Clippy's style/complexity lints are noise on machine output, and
// several "fixes" would change numeric behavior — e.g. `neg_cmp_op_on_partial_ord`
// on C's `!(a < b)` NaN idiom, or De Morgan rewrites under `nonminimal_bool`. The
// crate is verified bit-exact against the C reference, so these are suppressed rather
// than applied. `too_many_arguments` is inherent to the C API arity.
#![allow(clippy::all, clippy::pedantic)]
#![allow(clippy::approx_constant)] // PI (180/3.141592653589793) is copied verbatim from the C source.
#![deny(clippy::disallowed_methods)] // clippy.toml: the f64 methods that are not C's.
// Private, so every public type has exactly one path. `ta_func` is the C source
// directory's name, and `ta_lib::ta_func::Core` would stutter; the glob below is
// the only way in (#179 C5).
mod ta_func;
pub mod abstract_api;
pub use ta_func::*;

// The README is the crate's front page on crates.io and on GitHub, and its Rust
// sample is a claim about this API — yet nothing in the tree compiled it:
// `readme = "README.md"` is packaging metadata, and every other doctest here
// comes from a generated per-function page. So the front page was the one piece
// of Rust in this crate that could say anything, and twice it did: the install
// line resolved to no published version (#179 A1) and the indicator count was
// seven stale (#179 A2), both found by reading rather than by a gate. The counts
// and the install requirement are derived now; this covers the code.
//
// `cfg(doctest)` is what keeps it to `cargo test --doc`: the item does not exist
// during `cargo build`, `cargo clippy` or `cargo doc`, so the README's headings
// never appear in the rendered docs and its links are not resolved as intra-doc
// links (they are ordinary Markdown links, and must stay that way to render on
// crates.io).
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
struct ReadmeExamples;
"#;
    let lib_path = src_dir.join("lib.rs");
    write_if_changed(&lib_path, format!("{}{}", ta_codegen_lib::backends::ta_abstract_c::LICENSE, fill(lib_rs))).unwrap();
    println!("  Scaffolding -> {}", lib_path.display());

    // --- README.md (crates.io / GitHub front page for the crate) ---
    let readme = r#"<!-- Generated by ta_codegen — do not edit. -->

# TA-Lib for Rust

[![crates.io](https://img.shields.io/crates/v/ta-lib.svg)](https://crates.io/crates/ta-lib) [![docs.rs](https://docs.rs/ta-lib/badge.svg)](https://docs.rs/ta-lib)

[TA-Lib](https://ta-lib.org) — the widely used technical-analysis library — as a
pure-Rust crate: 200+ indicators covering moving averages, momentum oscillators
(RSI, MACD, Stochastic), volatility (Bollinger Bands, ATR), volume, Hilbert
Transform cycle analysis, statistics, price transforms, and $N_CANDLES candlestick
patterns.

Every function is generated from the same canonical definitions as the C library
and verified against the C reference implementation.

## Install

```toml
[dependencies]
ta-lib = "$INSTALL_REQ"
```

## Quick start

$EX_QUICK_START_MD

Every indicator is a method on `Core` with the same calling pattern: `&[f64]`
input slices, a `startIdx..=endIdx` range, caller-provided output slices, and a
`Result<OutRange, RetCode>`. On success the `OutRange` says where the values
start (`beg_idx`, in the input series' coordinates) and how many there are
(`count`); `*_lookback` methods return how many leading values an indicator
consumes before the first one exists.

A range that ends before the lookback is a **success with no values** (`count == 0`),
not an error — the same contract as C, Java and C#.

## One value per bar

`OutRange::pad` lines an output up with its input, so that indicators with different
lookbacks share one index:

$EX_PAD_MD

## Configuration

`Core` is immutable after construction. The value-affecting settings — unstable
period, EMA variation and candlestick thresholds — are chosen up front with a
builder and then frozen:

$EX_CONFIGURATION_MD

The setters are infallible so that they chain; a rejected argument is reported
once, by `build()`, as `RetCode::BadParam`.

Because a configured `Core` only ever reads its settings, it is `Send + Sync` and
can be shared read-only across threads (e.g. an `Arc<Core>` with concurrent
indicator calls) without locking. To change a setting, build a new `Core`.

## Live data

The calls above take a whole series at once. For a feed that arrives one bar at
a time, each indicator also has a **streaming** form: an `*_open` method warms a
handle up on the history you already have, and from then on one bar in gives
that bar's value out, bit-identical to what the batch call reports for the
same bar, apart from
[a few stated exceptions](https://ta-lib.org/spec/streaming/#rh1).

$EX_LIVE_DATA_MD

`out_range()` carries the same `OutRange` the batch tier returns — the bars the
handle has an output for — and every bar `update` accepts advances it by one. A
rejected bar advances nothing; `advance()` is how a caller counts one it decided
not to feed. `peek` leaves it alone. Cloning a handle forks an independent
stream, and dropping it closes the stream.

## Documentation

- API reference: <https://docs.rs/ta-lib>
- Rust guide: <https://ta-lib.org/api/rust/> — and the streaming tier: <https://ta-lib.org/api/rust/stream/>
- Per-function reference (formulas, notes, sources): <https://ta-lib.org/functions/>
- Project home: <https://ta-lib.org>

## License

BSD-3-Clause — see [LICENSE](https://github.com/TA-Lib/ta-lib/blob/main/LICENSE).
"#;
    let readme_path = lib_dir.join("README.md");
    write_if_changed(&readme_path, fill(readme)).unwrap();
    println!("  Scaffolding -> {}", readme_path.display());

    // --- Copy the hand-written modules from ta_codegen/generator/templates/rust/ ---
    for module in RUST_TEMPLATE_MODULES {
        let src = templates.join(format!("{module}.rs"));
        if src.exists() {
            let dest = ta_func_dir.join(format!("{module}.rs"));
            if *module == "types" {
                let text = std::fs::read_to_string(&src).unwrap().replace(
                    "$EX_CONFIGURATION_ITEM_DOC",
                    &EXAMPLE_CONFIGURATION.as_doc("///"),
                );
                write_if_changed(&dest, text).unwrap();
            } else {
                copy_if_changed(&src, &dest).unwrap();
            }
            println!("  Copied {module}.rs -> {}", dest.display());
        }
    }

    // --- src/ta_func/mod.rs (generated: imports types + declares indicator modules) ---
    let mut mod_rs = String::from(ta_codegen_lib::backends::ta_abstract_c::LICENSE);
    mod_rs.push_str(
        r#"//! Generated technical-analysis functions — one private module per indicator,
//! all exposed as methods on [`Core`].

// Types and Core struct are in types.rs (hand-written, not generated).
mod types;
pub use types::*;
mod c_math;
pub(crate) use c_math::*;
#[cfg(any(target_arch = "x86_64", target_arch = "aarch64"))]
mod lanes;
"#,
    );

    // The MAType enum. Rendered by `backends::rust_enums` and spliced here so it
    // lands in an already-generated file -- see that module for why it carries
    // no `#[repr]` and why `#[non_exhaustive]` is load-bearing.
    mod_rs.push_str(&backends::rust_enums::render_matype(enums));
    mod_rs.push_str(&backends::rust_enums::render_ema_variation(enums));

    // Hand-written test-only modules (not generated; see templates/rust/).
    if !RUST_TEST_ONLY_MODULES.is_empty() {
        mod_rs.push_str(
            "\n// Hand-written test-only modules (not generated; see templates/rust/).\n",
        );
        for module in RUST_TEST_ONLY_MODULES {
            mod_rs.push_str(&format!("#[cfg(test)]\nmod {module};\n"));
        }
    }

    // Generated test-only modules.
    if !RUST_GENERATED_TEST_MODULES.is_empty() {
        mod_rs.push_str("\n// Generated test-only modules.\n");
        for module in RUST_GENERATED_TEST_MODULES {
            mod_rs.push_str(&format!("#[cfg(test)]\nmod {module};\n"));
        }
    }

    mod_rs.push_str("\n// Generated indicator modules:\n");

    // Add mod declarations for each generated indicator
    let mut func_names: Vec<String> = funcs
        .iter()
        .map(|f| f.name.to_lowercase())
        .collect();
    func_names.sort();

    for name in &func_names {
        mod_rs.push_str(&format!("mod {};\n", name));
    }

    // Stream handle re-exports: modules are private, so each generated stream
    // handle type surfaces at the crate root (`ta_lib::SmaStream`) via mod.rs.
    let stream_lookup = ta_codegen_lib::streaming::FuncsLookup(funcs);
    let mut stream_exports: Vec<(String, String)> = funcs
        .iter()
        .filter(|f| ta_codegen_lib::backends::rust_stream::emits_stream(f, &stream_lookup))
        .map(|f| {
            (
                f.name.to_lowercase(),
                ta_codegen_lib::backends::rust_stream::stream_type_name(f),
            )
        })
        .collect();
    stream_exports.sort();
    if !stream_exports.is_empty() {
        mod_rs.push_str("\n// Generated stream handles (one per streamable indicator):\n");
        for (module, ty) in &stream_exports {
            mod_rs.push_str(&format!("pub use {module}::{ty};\n"));
        }
    }

    let mod_path = ta_func_dir.join("mod.rs");
    write_if_changed(&mod_path, &mod_rs).unwrap();
    println!("  Scaffolding -> {}", mod_path.display());

    // --- src/bin/ta_codegen_serve.rs (placeholder) ---
    let placeholder_bin = r#"fn main() {
    eprintln!("Server not yet generated — run: ta_codegen generate-servers --backend=rust");
}
"#;
    let bin_path = bin_dir.join("ta_codegen_serve.rs");
    // Only write placeholder if the server binary doesn't already exist
    if !bin_path.exists() {
        write_if_changed(&bin_path, placeholder_bin).unwrap();
        println!("  Scaffolding -> {} (placeholder)", bin_path.display());
    }

    println!("  Rust crate scaffolding generated ({} indicators)", func_names.len());
}

/// Remove per-function generated files for a backend so stale artifacts
/// from a previous run cannot leak into `generate-servers`.
fn remove_stale_generated_files(out_base: &Path, backend: &str, funcs: &[ir::FuncDef]) {
    let Some(backend) = backends::get(backend) else {
        return;
    };
    // Server-only backends emit no per-indicator files to clean.
    if !backend.emits_lib_files() {
        return;
    }
    let dir = backend.lib_output_dir(out_base);
    if !dir.exists() {
        return;
    }
    let (prefix, suffix) = backend.clean_glob();
    // Hand-written / scaffolding files (types.rs, mod.rs, ...) are preserved.
    let keep = backend.clean_keep();
    // `file_names` is the complete set this run is entitled to leave behind,
    // in `dir` and in each directory under it those names reach. Anything else
    // matching the glob belonged to an indicator that is gone.
    let written: std::collections::BTreeSet<String> =
        funcs.iter().flat_map(|f| backend.file_names(f)).collect();
    let mut subdirs: std::collections::BTreeSet<String> =
        written.iter().filter_map(|n| n.rsplit_once('/').map(|(d, _)| format!("{d}/"))).collect();
    subdirs.insert(String::new());
    let mut count = 0;
    for sub in &subdirs {
        let Ok(entries) = std::fs::read_dir(dir.join(sub)) else { continue };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if entry.path().is_file()
                && name.starts_with(prefix)
                && name.ends_with(suffix)
                && !keep.contains(&name.as_str())
                && !written.contains(&format!("{sub}{name}"))
            {
                std::fs::remove_file(entry.path()).ok();
                count += 1;
            }
        }
    }
    if count > 0 {
        println!(
            "  Removed {count} stale {} file(s) from {}",
            backend.name(),
            dir.display()
        );
    }
}

/// The C library's functions with TypeScript's bodies, for the build of
/// ta_regtest that holds TypeScript to C bit for bit.
fn generate_unfused_c(dir: &Path) {
    let root = repo_root();
    let base = root.join("ta_codegen/input");
    let registry = Registry::from_dir(&base);
    let helpers = HelperRegistry::from_dir(&base);
    let enums = parser::enums::load_enums(&base.join("enums.yaml"));
    internal_error_ids::load(&base.join("internal_error_ids.yaml"));
    std::fs::create_dir_all(dir).unwrap();
    for func in load_all_yaml_defs(&base) {
        for (name, output) in backends::get("c").unwrap().generate_files(&func.for_c_as_ts(), &enums, &registry, &helpers) {
            write_if_changed(dir.join(name), &output).unwrap();
        }
    }
}

fn generate_backend(
    func_def: &ir::FuncDef,
    backend: &str,
    enums: &HashMap<String, ir::EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    out_base: &Path,
) {
    let Some(backend) = backends::get(backend) else {
        eprintln!("Unknown backend: {}", backend);
        return;
    };
    // Server-only backends emit no per-indicator library files.
    if !backend.emits_lib_files() {
        return;
    }
    let dir = backend.lib_output_dir(out_base);
    for (name, output) in backend.generate_files(func_def, enums, registry, helpers) {
        let path = dir.join(name);
        std::fs::create_dir_all(path.parent().unwrap_or(&dir)).unwrap();
        write_if_changed(&path, &output).unwrap();
        println!("  {} -> {}", func_def.name, path.display());
    }
}
