//! Generate `src/tools/ta_regtest/ta_stream_frame.h` — a generic in-process
//! dispatcher over `TA_<N>_Open` / `TA_<N>_OpenAndFill` / `TA_<N>_Close`,
//! for every YAML-declared streaming function (issue #256's L2/L3).
//!
//! `ta_abstract`'s dynamic dispatch (`TA_CallFunc` via `TA_ParamHolder`) only
//! ever reaches the BATCH tier — it predates the streaming API and never grew
//! a streaming form — so there was no generic, in-process way to open a
//! stream for an arbitrary function name. Before this, the only place that
//! existed was the generated JSON-RPC servers' own per-function dispatch,
//! and using one of those as "the golden implementation" reintroduces the
//! exact trap `bin/ta_codegen_serve_c` already has elsewhere: it is a
//! SEPARATE build target from `ta_regtest`, so it can go stale relative to
//! the in-process library `ta_regtest` is always freshly linked against.
//!
//! This mirrors `variant_frame.rs` (issue #137) exactly for that reason: a
//! header emitted straight into `src/tools/ta_regtest/`, compiled directly
//! into `ta_regtest`, so it is rebuilt fresh every time and carries none of
//! that risk. Every value that crosses it is a native C type (`double`,
//! `TA_Integer`, `TA_RetCode`) — never JSON, never any wire-shaped
//! intermediate — so no wire-transport bug (issue #257) can ever reach it
//! either.
//!
//! Emitted as a header, like `ta_variant_frame.h`, so neither source list
//! needs an entry, and only when the `c` backend runs.

use std::fmt::Write as _;
use std::path::Path;

use super::block_extremes::{ties, Ties};
use super::variant_frame::flat_inputs;
use super::write_if_changed;
use crate::ir::{FuncDef, Lang, ParamType, ALL_LANGS};
use crate::streaming::{find_indicator_calls, CalleeLookup, StreamPlan};

/// `optIn[j]`, cast to the slot's real C type (int / `TA_MAType` / double).
fn opt_arg(j: usize, opt: &crate::ir::OptInput) -> String {
    match &opt.param_type {
        ParamType::Real => format!("optIn[{j}]"),
        ParamType::Enum(_) => format!("(TA_MAType)(int)optIn[{j}]"),
        _ => format!("(int)optIn[{j}]"),
    }
}

/// The `stream**, inputs..., historyLen, optParams...` prefix shared by
/// `_Open` and `_OpenAndFill` — everything before their one point of
/// difference (a scalar out-param each vs. `outBegIdx/outNBElement` + arrays).
fn lead_in_args(func: &FuncDef, inputs: &[(&'static str, String)]) -> Vec<String> {
    let mut args = vec![format!("(TA_{}_Stream **)stream", func.name)];
    for (idx, (_, iname)) in inputs.iter().enumerate() {
        args.push(format!("in[{idx}] /* {iname} */"));
    }
    args.push("historyLen".into());
    for (j, opt) in func.optional_inputs.iter().enumerate() {
        args.push(format!("{} /* {} */", opt_arg(j, opt), opt.name));
    }
    args
}

/// One `outReal[i]` / `outInteger[i]` per output, in declaration order.
///
/// The subscript is the declaration position in BOTH arrays, so whichever one
/// the slot does not belong to has a hole there. See the same loop in
/// `variant_frame::emit_thunks` for why that is what a mixed-type function
/// (SYNTH12) needs.
fn output_args(func: &FuncDef) -> Vec<String> {
    let mut args = Vec::with_capacity(func.outputs.len());
    for (i, out) in func.outputs.iter().enumerate() {
        if out.param_type == ParamType::Integer {
            args.push(format!("outInteger[{i}] /* {} */", out.name));
        } else {
            args.push(format!("outReal[{i}] /* {} */", out.name));
        }
    }
    args
}

fn emit_call(o: &mut String, callee: &str, args: &[String]) {
    let _ = writeln!(o, "   return {callee}(");
    for (k, a) in args.iter().enumerate() {
        let comma = if k + 1 == args.len() { "" } else { "," };
        let _ = writeln!(o, "               {a}{comma}");
    }
    let _ = writeln!(o, "               );\n}}");
}

/// Emit the Open/OpenAndFill/Close thunks for one streaming function.
///
/// The opaque `void*`/`void**` handle means the thunk signature needs no
/// per-function struct type; only the body, which casts back to the real
/// `TA_<N>_Stream*`, does.
fn emit_thunks(o: &mut String, func: &FuncDef) {
    let name = &func.name;
    let inputs = flat_inputs(func);
    let has_int_out = func
        .outputs
        .iter()
        .any(|out| matches!(out.param_type, ParamType::Integer));
    let has_real_out = func
        .outputs
        .iter()
        .any(|out| !matches!(out.param_type, ParamType::Integer));

    // ---- Open: stream**, inputs..., historyLen, optParams..., one scalar
    // out-param per output (double* or int*, per TA_<N>_Open's own shape). ----
    let _ = writeln!(
        o,
        "static TA_RetCode TA_{name}_SFrameOpen( void **stream,\n\
         \x20                 const double *const in[], int historyLen,\n\
         \x20                 const double optIn[],\n\
         \x20                 double *const outReal[], int *const outInteger[] )\n\
         {{"
    );
    if func.optional_inputs.is_empty() {
        let _ = writeln!(o, "   (void)optIn;");
    }
    if !has_int_out {
        let _ = writeln!(o, "   (void)outInteger;");
    }
    if !has_real_out {
        let _ = writeln!(o, "   (void)outReal;");
    }
    let mut args = lead_in_args(func, &inputs);
    args.extend(output_args(func));
    emit_call(o, &format!("TA_{name}_Open"), &args);

    // ---- OpenAndFill: same lead-in, then outBegIdx/outNBElement + array
    // outputs, matching batch's own out-shape (variant_frame.rs's thunk). ----
    let _ = writeln!(
        o,
        "static TA_RetCode TA_{name}_SFrameFill( void **stream,\n\
         \x20                 const double *const in[], int historyLen,\n\
         \x20                 const double optIn[],\n\
         \x20                 int *outBegIdx, int *outNBElement,\n\
         \x20                 double *const outReal[], int *const outInteger[] )\n\
         {{"
    );
    if func.optional_inputs.is_empty() {
        let _ = writeln!(o, "   (void)optIn;");
    }
    if !has_int_out {
        let _ = writeln!(o, "   (void)outInteger;");
    }
    if !has_real_out {
        let _ = writeln!(o, "   (void)outReal;");
    }
    let mut args = lead_in_args(func, &inputs);
    args.push("outBegIdx".into());
    args.push("outNBElement".into());
    args.extend(output_args(func));
    emit_call(o, &format!("TA_{name}_OpenAndFill"), &args);

    // ---- Close: the one thunk with nothing to unpack. ----
    let _ = writeln!(
        o,
        "static TA_RetCode TA_{name}_SFrameClose( void *stream )\n\
         {{\n\
         \x20  return TA_{name}_Close( (TA_{name}_Stream *)stream );\n\
         }}\n"
    );
}

/// Whether `func`'s C stream has a delay-line tap that may be 0 bars deep.
fn has_non_ge1_tap(func: &FuncDef, lookup: &dyn CalleeLookup) -> bool {
    let resolved = func.resolved_for(Lang::C);
    match crate::streaming::validate_streamable(&resolved, lookup) {
        Ok(StreamPlan::Composed(cp)) => cp.lines.iter().flat_map(|l| &l.taps).any(|t| !t.ge1),
        _ => false,
    }
}

/// The period-bank selector `stream_verify` overwrites with a ramp: its flat
/// input index and the optional inputs bounding the ramp, or `-1`s.
fn period_ramp(func: &FuncDef, lookup: &dyn CalleeLookup) -> [i64; 3] {
    let resolved = func.resolved_for(Lang::C);
    let Ok(StreamPlan::PeriodBank(pb)) = crate::streaming::validate_streamable(&resolved, lookup) else {
        return [-1; 3];
    };
    let at = |v: Option<usize>| v.and_then(|i| i64::try_from(i).ok()).unwrap_or(-1);
    let opt = |n: &str| at(func.optional_inputs.iter().position(|o| o.name == n));
    [at(flat_inputs(func).iter().position(|(_, n)| *n == pb.period_input)), opt(&pb.min_param), opt(&pb.max_param)]
}

/// Build the whole `ta_stream_frame.h` for the streaming subset of `funcs`.
pub fn render(funcs: &[FuncDef], lookup: &dyn CalleeLookup) -> String {
    let streaming: Vec<&FuncDef> = funcs.iter().filter(|f| f.streaming).collect();

    let mut o = String::new();
    o.push_str(super::ta_abstract_c::LICENSE);
    o.push_str(
        "/* AUTO-GENERATED by ta_codegen — DO NOT EDIT.\n\
         * Source of truth: ta_codegen/generator/src/backends/stream_frame.rs\n\
         * (regenerate: cd ta_codegen/generator && cargo run -- generate)\n\
         *\n\
         * A uniform in-process dispatcher over TA_<N>_Open / TA_<N>_OpenAndFill /\n\
         * TA_<N>_Close for every YAML-declared streaming function. See the module\n\
         * doc comment in stream_frame.rs for why this exists in-process rather than\n\
         * routing through a generated server (issue #256's L2/L3).\n\
         *\n\
         * The stream handle crosses every thunk as an opaque void* / void** — the\n\
         * uniform signature cannot name a per-function TA_<N>_Stream type, only the\n\
         * thunk body (which casts back before calling the real function) needs it.\n\
         * historyLen is the caller's array length, exactly as TA_<N>_Open/\n\
         * OpenAndFill already require it (no length is recoverable from a bare\n\
         * pointer). Reuses TA_VInputKind/TA_VOptSpec from ta_variant_frame.h\n\
         * (issue #137) rather than redefining them.\n\
         *\n\
         * Only regenerated when the `c` backend runs.\n\
         */\n\n",
    );
    o.push_str("#ifndef TA_STREAM_FRAME_H\n#define TA_STREAM_FRAME_H\n\n");
    o.push_str("#ifndef TA_FUNC_H\n   #include \"ta_func.h\"\n#endif\n");
    o.push_str("#include \"ta_variant_frame.h\"\n\n");

    o.push_str(
        "typedef TA_RetCode (*TA_SFrameOpen)( void **stream,\n\
         \x20                 const double *const in[], int historyLen,\n\
         \x20                 const double optIn[],\n\
         \x20                 double *const outReal[], int *const outInteger[] );\n\
         typedef TA_RetCode (*TA_SFrameFill)( void **stream,\n\
         \x20                 const double *const in[], int historyLen,\n\
         \x20                 const double optIn[],\n\
         \x20                 int *outBegIdx, int *outNBElement,\n\
         \x20                 double *const outReal[], int *const outInteger[] );\n\
         typedef TA_RetCode (*TA_SFrameClose)( void *stream );\n\n",
    );
    o.push_str(
        "typedef struct {\n\
         \x20  const char          *name;         /* without the TA_ prefix */\n\
         \x20  TA_SFrameOpen        open;\n\
         \x20  TA_SFrameFill        openAndFill;\n\
         \x20  TA_SFrameClose       close;\n\
         \x20  int                  nbInput;      /* flattened array parameters */\n\
         \x20  const TA_VInputKind *inputKind;     /* from ta_variant_frame.h */\n\
         \x20  int                  nbOptInput;\n\
         \x20  const TA_VOptSpec   *optInput;      /* from ta_variant_frame.h; NULL when nbOptInput == 0 */\n\
         \x20  int                  nbOutput;\n\
         \x20  const int           *outIsInt;      /* from ta_variant_frame.h; per output, 1 = TA_Integer */\n\
         \x20  int                  nonGe1Tap;     /* 1 = a composed delay line has a tap that may be 0 bars deep */\n\
         \x20  int                  periodRamp[3]; /* stream_verify's ramp: input, min and max optInput; -1 when none */\n\
         } TA_StreamEntry;\n\n",
    );

    for func in &streaming {
        emit_thunks(&mut o, func);
    }

    o.push_str("static const TA_StreamEntry TA_StreamTable[] = {\n");
    for func in &streaming {
        let n = &func.name;
        let nb_in = flat_inputs(func).len();
        let nb_opt = func.optional_inputs.len();
        let ramp = period_ramp(func, lookup);
        let opt_ptr = if nb_opt == 0 {
            "NULL".to_string()
        } else {
            format!("TA_VOpt_{n}")
        };
        let _ = writeln!(
            o,
            "   {{ \"{n}\", TA_{n}_SFrameOpen, TA_{n}_SFrameFill, TA_{n}_SFrameClose,\n\
             \x20    {nb_in}, TA_VIn_{n}, {nb_opt}, {opt_ptr}, {}, TA_VOutIsInt_{n}, {}, {{ {}, {}, {} }} }},",
            func.outputs.len(),
            u8::from(has_non_ge1_tap(func, lookup)),
            ramp[0],
            ramp[1],
            ramp[2]
        );
    }
    o.push_str("};\n\n");
    let langs: Vec<String> = ALL_LANGS.iter().map(|l| format!("\"{}\"", l.as_str().to_lowercase())).collect();
    let _ = writeln!(
        o,
        "/* The functions whose streams do not all leave the same zero where +0.0 and\n\
         * -0.0 tie for an extreme. Backends with one number do.\n\
         */\n\
         static const char *const TA_STREAM_TIE_LANGS[{n}] = {{ {} }};\n\
         typedef struct {{\n\
         \x20  const char *name; /* without the TA_ prefix */\n\
         \x20  int         rule[{n}]; /* per TA_STREAM_TIE_LANGS */\n\
         }} TA_StreamTieRow;\n\
         static const TA_StreamTieRow TA_StreamTies[] = {{",
        langs.join(", "),
        n = ALL_LANGS.len()
    );
    for func in &streaming {
        let keys = ALL_LANGS.map(|l| tie_rules(func, l, funcs, lookup));
        let ids = keys.each_ref().map(|k| keys.iter().position(|x| x == k).unwrap_or(0));
        if ids.iter().any(|i| *i != 0) {
            let _ = writeln!(o, "   {{ \"{}\", {{ {} }} }},", func.name, ids.map(|i| i.to_string()).join(", "));
        }
    }
    o.push_str("   { NULL, { 0 } }\n};\n\n");
    let _ = writeln!(
        o,
        "#define TA_STREAM_TABLE_SIZE {}\n\n#endif /* TA_STREAM_FRAME_H */",
        streaming.len()
    );
    o
}

/// How `lang`'s stream of `func` decides extremes, then its callees' do.
fn tie_rules(func: &FuncDef, lang: Lang, funcs: &[FuncDef], lookup: &dyn CalleeLookup) -> Vec<Ties> {
    let resolved = func.resolved_for(lang);
    let mut rules = vec![ties(lang, resolved.stream_source())];
    for name in find_indicator_calls(resolved.stream_source(), lookup) {
        if let Some(callee) = funcs.iter().find(|f| f.name.eq_ignore_ascii_case(&name) && f.name != func.name) {
            rules.extend(tie_rules(callee, lang, funcs, lookup).into_iter().filter(|r| *r != Ties::Bars));
        }
    }
    rules
}

/// Write `src/tools/ta_regtest/ta_stream_frame.h`.
pub fn generate(funcs: &[FuncDef], root: &Path, lookup: &dyn CalleeLookup) {
    let path = root.join("src/tools/ta_regtest/ta_stream_frame.h");
    let streaming_count = funcs.iter().filter(|f| f.streaming).count();
    write_if_changed(&path, &render(funcs, lookup), "ta_stream_frame.h", streaming_count);
}
