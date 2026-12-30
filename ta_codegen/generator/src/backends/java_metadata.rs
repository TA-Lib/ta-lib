//! The **shipped** Java introspection registry — `io.github.talib.metadata`.
//!
//! Java's analog of Rust's generated `abstract_api.rs`: the same metadata the
//! JSON-RPC server's inline table carries, emitted into the library so an
//! application can enumerate functions and their parameters without a test
//! server. It replaces the hand-written 2007 `meta/` reflection island, which
//! reflected over `@FuncInfo` annotations, shipped empty function hints, and
//! could only describe the guarded double-precision batch API.
//!
//! Both surfaces render from [`abstract_rows::rows`](super::abstract_rows::rows),
//! so they cannot disagree: the values come from the same backend-neutral rows
//! the Rust and C# registries render, and `test_abstract.c` already diffs the
//! server's copy against C.
//!
//! Scope is the double-precision batch API — the same as the C and Rust abstract
//! layers. Describing streaming handles and `float[]` overloads is new schema
//! design no backend does yet, and is a deliberate follow-up.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::path::Path;

use super::abstract_rows::{rows, FuncRow, Group, InputKind, OptDomain, OutputKind};
use crate::candle_settings::{flag_bits, flag_name, CANDLE_SETTINGS};
use crate::ir::{EnumDef, FuncDef};

/// Java package (and directory) the registry is emitted into.
const PACKAGE: &str = "io.github.talib.metadata";

/// The license header every shipped Java file carries.
fn header(contributors: &str) -> String {
    format!(
        "{license}\
         /* GENERATED FILE — do not edit. Produced by ta_codegen\n\
         \x20* (generator/src/backends/java_metadata.rs) from ta_codegen/input/.\n\
         \x20* {contributors}\n\
         \x20*/\n\
         \n\
         package {PACKAGE};\n\n",
        license = super::ta_abstract_c::LICENSE,
    )
}

/// The package's javadoc. Without a `package-info.java` the published javadoc
/// renders an empty description for the package page, and a first release is
/// the worst moment for that.
///
/// Built from `header` rather than beside it because a package javadoc must sit
/// immediately before the `package` declaration, where `header` already ends.
fn package_info() -> String {
    let h = header("MF,CC");
    let pkg = format!("package {PACKAGE};\n\n");
    let license = h
        .strip_suffix(&pkg)
        .expect("header() ends with the package declaration");
    format!(
        "{license}/**\n\
         \x20* Runtime introspection: what the library's functions are, what they take,\n\
         \x20* and how to call one whose name is not known until run time.\n\
         \x20*\n\
         \x20* <p>The Java face of the C library's {{@code ta_abstract}} interface, and\n\
         \x20* generated from the same definitions as the indicators themselves, so a\n\
         \x20* row here cannot describe a method that does not exist.\n\
         \x20*\n\
         \x20* <p>{{@link {PACKAGE}.Functions#all()}} enumerates every function;\n\
         \x20* {{@link {PACKAGE}.Functions#byName(java.lang.String)}} looks one up.\n\
         \x20* Each {{@link {PACKAGE}.FuncInfo}} carries its group, its flags and its\n\
         \x20* input/optional-input/output descriptors, and mints a\n\
         \x20* {{@link {PACKAGE}.ParamHolder}} to bind arguments into:\n\
         \x20*\n\
         \x20* <pre>{{@code\n\
         \x20* FuncInfo rsi = Functions.byName(\"RSI\");\n\
         \x20* double[] out = new double[close.length];\n\
         \x20* OutRange r = rsi.newCall()\n\
         \x20*     .setInput(0, close)\n\
         \x20*     .setOptInput(0, 14)\n\
         \x20*     .setOutput(0, out)\n\
         \x20*     .call(0, close.length - 1);\n\
         \x20* }}</pre>\n\
         \x20*\n\
         \x20* <p>Binding is checked, not reflective: the dispatch onto the typed method\n\
         \x20* is a generated {{@code switch}}, so the library stays AOT- and\n\
         \x20* jlink-friendly and a signature change is a compile error rather than a\n\
         \x20* run-time one. The typed API on {{@link io.github.talib.Core}} remains the\n\
         \x20* faster and safer choice whenever the function is known at compile time.\n\
         \x20*/\n\
         {pkg}"
    )
}

/// Emit `s` as a Java string literal (escaping `\"` and `\\`).
fn js(s: &str) -> String {
    let mut o = String::from("\"");
    for c in s.chars() {
        if c == '"' || c == '\\' {
            o.push('\\');
        }
        o.push(c);
    }
    o.push('"');
    o
}

/// Format an `f64` as a valid Java `double` literal (shortest round-tripping form).
fn jd(v: f64) -> String {
    format!("{v:?}")
}

/// Generate the whole `io.github.talib.metadata` package into `lib_src`
/// (`.../java/library/src`).
#[allow(clippy::implicit_hasher)]
pub fn generate(funcs: &[FuncDef], enums: &HashMap<String, EnumDef>, lib_src: &Path) {
    let dir = lib_src.join(PACKAGE.replace('.', "/"));
    std::fs::create_dir_all(&dir).unwrap_or_else(|e| panic!("creating {}: {e}", dir.display()));

    let rows = rows(funcs, enums);

    // ParamHolder binds a choice list through `MAType.values()[value]`, i.e. it
    // treats the declared VALUE as an enum ordinal, and range-checks against
    // `MAType.values().length`. So the assumption is not merely "dense from zero"
    // — a dense SUBSET of MAType would still let setOptInput(idx, 7) bind a member
    // the list never declared. Assert the whole invariant (same length, same
    // members, same order, and a default among its own choices) and fail the build
    // where the fix is obvious. C# guards the equivalent assumption; Java did not,
    // so a list with a gap silently bound the wrong member (issue #164).
    let matype: Vec<&str> = enums
        .get("MAType")
        .map(|e| e.variants.iter().map(|v| v.name.as_str()).collect())
        .unwrap_or_default();
    for f in &rows {
        for opt in &f.opt_inputs {
            if let OptDomain::IntegerList { values, default } = &opt.domain {
                assert_eq!(
                    values.len(),
                    matype.len(),
                    "{}.{}: choice list has {} entries but MAType has {}. ParamHolder \
                     resolves these through MAType.values()[value]; teach it the declared \
                     values before shipping a list that is not MAType.",
                    f.name, opt.param_name, values.len(), matype.len()
                );
                for (i, (v, name)) in values.iter().enumerate() {
                    assert_eq!(
                        *v, i64::try_from(i).unwrap(),
                        "{}.{}: choice list is not dense from zero ({name} = {v} at position {i}).",
                        f.name, opt.param_name
                    );
                    assert_eq!(
                        name.as_str(), matype[i],
                        "{}.{}: choice list entry {i} is {name}, MAType's is {}. The binder \
                         maps value -> MAType ordinal, so the two must agree member for member.",
                        f.name, opt.param_name, matype[i]
                    );
                }
                assert!(
                    values.iter().any(|(v, _)| v == default),
                    "{}.{}: declared default {default} is not one of its own choices — \
                     MAType.values()[{default}] would be an out-of-bounds bind.",
                    f.name, opt.param_name
                );
            }
        }
    }

    let files: Vec<(&str, String)> = vec![
        ("package-info.java", package_info()),
        ("InputType.java", input_type_enum()),
        ("OptInputType.java", opt_input_type_enum()),
        ("OutputType.java", output_type_enum()),
        ("FuncFlags.java", func_flags_class()),
        ("InputFlags.java", input_flags_class()),
        ("OptInputFlags.java", opt_input_flags_class()),
        ("OutputFlags.java", output_flags_class()),
        ("CandleSettingFlags.java", candle_setting_flags_class()),
        ("InputInfo.java", input_info_record()),
        ("OptInputInfo.java", opt_input_info_record()),
        ("OptInputDomain.java", opt_input_domain_interface()),
        ("OutputInfo.java", output_info_record()),
        ("FuncInfo.java", function_info_record()),
        ("Functions.java", functions_registry(&rows)),
        ("ParamHolder.java", param_holder_class()),
        ("Dispatch.java", dispatch_class(&rows)),
        ("FunctionDescription.java", function_description_class(funcs)),
        ("RuntimeInfo.java", header("MF,CC") + &super::runtime_info::java_class()),
    ];
    for (name, body) in &files {
        write(&dir, name, body);
    }
    let keep: Vec<&str> = files.iter().map(|(name, _)| *name).collect();
    clean_stale(&dir, &keep);

    println!("  java metadata registry -> {} ({} functions)", dir.display(), rows.len());
}

/// `TA_FunctionDescriptionXML`'s analog, carrying the real XML.
///
/// Ships the real XML, never a `(length, checksum)` pair baked at generation
/// time: `test_abstract.c` compares it against C's actual bytes, and a constant
/// the generator computed from the same string C's table is built from is the
/// generator agreeing with itself — a gate that cannot fail (#164).
///
/// Split across parts because a `CONSTANT_Utf8` entry is length-prefixed with a
/// `u2`: one 195 KB literal does not fit in a class file. They are joined at
/// runtime rather than with `+`, which javac would fold straight back into the
/// single oversized constant.
fn function_description_class(funcs: &[FuncDef]) -> String {
    const CHUNK: usize = 50_000;
    let xml = super::func_api_xml::generate_string(funcs);
    let bytes: Vec<u8> = xml.bytes().collect();
    assert!(bytes.is_ascii(), "ta_func_api.xml is no longer ASCII; the chunking below splits on bytes");

    let mut s = header("MF,CC");
    s.push_str(
        "/**\n\
         \x20* The machine-readable description of every function, as XML.\n\
         \x20*\n\
         \x20* <p>The Java analog of C's {@code TA_FunctionDescriptionXML()}. Same bytes:\n\
         \x20* both are emitted by one generator from one set of definitions.\n\
         \x20*/\n\
         public final class FunctionDescription {\n\
         \x20   private FunctionDescription() {\n\
         \x20   }\n\n",
    );

    let parts: Vec<&[u8]> = bytes.chunks(CHUNK).collect();
    for (i, part) in parts.iter().enumerate() {
        let _ = write!(s, "    private static final String P{i} = \"");
        for &b in *part {
            match b {
                b'"' => s.push_str("\\\""),
                b'\\' => s.push_str("\\\\"),
                b'\n' => s.push_str("\\n"),
                b'\r' => s.push_str("\\r"),
                b'\t' => s.push_str("\\t"),
                _ => s.push(b as char),
            }
        }
        s.push_str("\";\n\n");
    }

    let _ = writeln!(s, "    private static final String[] PARTS = {{");
    for i in 0..parts.len() {
        let _ = writeln!(s, "        P{i},");
    }
    s.push_str("    };\n\n");
    s.push_str(
        "    /**\n\
         \x20    * The full XML description of every function.\n\
         \x20    *\n\
         \x20    * @return the XML document, identical to what C's\n\
         \x20    *         {@code TA_FunctionDescriptionXML()} returns\n\
         \x20    */\n\
         \x20   public static String xml() {\n\
         \x20       StringBuilder sb = new StringBuilder();\n\
         \x20       for (String p : PARTS) {\n\
         \x20           sb.append(p);\n\
         \x20       }\n\
         \x20       return sb.toString();\n\
         \x20   }\n\
         }\n",
    );
    s
}

fn write(dir: &Path, name: &str, body: &str) {
    super::write_if_changed_silent(&dir.join(name), body);
}

/// Remove any `.java` in `dir` this module no longer emits. The directory is
/// wholly generated, and a file left behind after a rename still compiles into
/// the jar while `git status` stays clean.
fn clean_stale(dir: &Path, keep: &[&str]) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let is_java = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("java"));
        let name = entry.file_name().to_string_lossy().to_string();
        if is_java && !keep.contains(&name.as_str()) {
            std::fs::remove_file(&path).ok();
            println!("  removed stale Java metadata file {name}");
        }
    }
}

// ---------------------------------------------------------------------------
// Enums / flag vocabularies
// ---------------------------------------------------------------------------

fn input_type_enum() -> String {
    let mut s = header("MF,CC");
    s.push_str(
        "/**\n\
         \x20* What an indicator consumes. Mirrors C's {@code TA_InputParameterType}.\n\
         \x20*/\n\
         public enum InputType {\n\
         \x20   /** A bundle of OHLCV components; see {@link InputInfo#flags()}. */\n\
         \x20   PRICE,\n\
         \x20   /** A single {@code double[]} series. */\n\
         \x20   REAL,\n\
         \x20   /** A single {@code int[]} series. */\n\
         \x20   INTEGER;\n\
         \n\
         \x20   /** The C type code (Price=0, Real=1, Integer=2). */\n\
         \x20   public int code() { return ordinal(); }\n\
         }\n",
    );
    s
}

fn opt_input_type_enum() -> String {
    let mut s = header("MF,CC");
    s.push_str(
        "/**\n\
         \x20* The domain of an optional parameter. Mirrors C's\n\
         \x20* {@code TA_OptInputParameterType} and names which {@link OptInputDomain}\n\
         \x20* record {@link OptInputInfo#domain()} is.\n\
         \x20*/\n\
         public enum OptInputType {\n\
         \x20   /** A {@code double} within {@code [min, max]}. */\n\
         \x20   REAL_RANGE,\n\
         \x20   /** A {@code double} from a fixed set (unused by the shipped functions). */\n\
         \x20   REAL_LIST,\n\
         \x20   /** An {@code int} within {@code [min, max]}. */\n\
         \x20   INTEGER_RANGE,\n\
         \x20   /** An {@code int} from the enumerated {@link OptInputDomain.IntegerList}. */\n\
         \x20   INTEGER_LIST;\n\
         \n\
         \x20   /** The C type code (RealRange=0, RealList=1, IntegerRange=2, IntegerList=3). */\n\
         \x20   public int code() { return ordinal(); }\n\
         }\n",
    );
    s
}

fn output_type_enum() -> String {
    let mut s = header("MF,CC");
    s.push_str(
        "/**\n\
         \x20* What an indicator produces. Mirrors C's {@code TA_OutputParameterType}.\n\
         \x20*/\n\
         public enum OutputType {\n\
         \x20   /** A {@code double[]} series. */\n\
         \x20   REAL,\n\
         \x20   /** An {@code int[]} series (candlestick patterns, index outputs). */\n\
         \x20   INTEGER;\n\
         \n\
         \x20   /** The C type code (Real=0, Integer=1). */\n\
         \x20   public int code() { return ordinal(); }\n\
         }\n",
    );
    s
}

/// A `public static final int` constant block with a doc comment each.
fn flag_class(
    name: &str,
    doc: &str,
    consts: &[(&str, u32, &str)],
    retired: &[(&str, u32)],
    deprecated: &[(&str, &str)],
) -> String {
    let mut s = header("MF,CC");
    let _ = write!(s, "/**\n * {doc}\n */\npublic final class {name} {{\n\n");
    let _ = write!(s, "   private {name}() {{ }}\n\n");
    for (cname, bits, cdoc) in consts {
        let _ = write!(s, "   /** {cdoc} */\n   public static final int {cname} = 0x{bits:08X};\n\n");
    }
    for (cname, bits) in retired {
        let _ = write!(
            s,
            "   /** @deprecated Never set: every output is required. */\n   @Deprecated(forRemoval = true)\n   public static final int {cname} = 0x{bits:08X};\n\n"
        );
    }
    for (old, new) in deprecated {
        let _ = write!(
            s,
            "   /** @deprecated Use {{@link #{new}}}. */\n   @Deprecated(forRemoval = true)\n   public static final int {old} = {new};\n\n"
        );
    }
    s.push_str("}\n");
    s
}

fn func_flags_class() -> String {
    flag_class(
        "FuncFlags",
        "Bit flags on a {@link FuncInfo}. Values match C's {@code TA_FUNC_FLG_*}.",
        &[
            ("OVERLAP_STUDY", 0x0100_0000, "Output overlays the price chart."),
            ("STREAMING", 0x0200_0000, "A streaming (one-bar-at-a-time) API exists."),
            ("VOLUME_USED", 0x0400_0000, "Output is over the volume data."),
            ("UNSTABLE_PERIOD", 0x0800_0000, "Owns an unstable-period id."),
            ("CANDLESTICK", 0x1000_0000, "A candlestick pattern function: every integer output is a pattern output."),
            (
                "PATH_DEPENDENT",
                0x2000_0000,
                "Output depends on where the caller started, so it may never converge across ranges.",
            ),
            (
                "NAN_INF_OUTPUT",
                0x4000_0000,
                "Some inputs have no finite result, so a successful call can return NaN or \
                 +/-Infinity.",
            ),
            (
                "PERIOD1_IDENTITY",
                0x0000_0001,
                "A period of 1 performs no smoothing: the output is a bit-exact copy of the \
                 input.",
            ),
            (
                "DISPLAY_SHIFT",
                0x0000_0002,
                "At least one output carries {@code OutputFlags.DISPLAY_SHIFT}; without it every \
                 output's display shift is 0.",
            ),
            (
                "USES_TRANSCENDENTAL",
                0x0000_0004,
                "The function calls a transcendental math function, so a value may differ \
                 slightly between languages, between a stream and a batch call, and between \
                 machines. Not set on a function that reaches one only when an MA-type \
                 parameter selects MAMA, ALMA, SSF or USF.",
            ),
            (
                "POSITIVE_INPUT",
                0x0000_0008,
                "Deprecated: read the sign bits of each input's {@link InputInfo#flags()} instead. \
                 Set on every function with an input that does not admit negative values.",
            ),
        ],
        &[],
        &[],
    )
}

fn candle_setting_flags_class() -> String {
    let members: Vec<(String, u32, String)> = CANDLE_SETTINGS
        .iter()
        .map(|s| {
            let name = flag_name(s);
            let doc = format!("The function reads {{@link io.github.talib.CandleSettingType#{name}}}.");
            (name, flag_bits(&[s]), doc)
        })
        .collect();
    let consts: Vec<(&str, u32, &str)> = members.iter().map(|(n, b, d)| (n.as_str(), *b, d.as_str())).collect();
    flag_class(
        "CandleSettingFlags",
        "The candle settings a function reads, {@link FuncInfo#candleSettings()}. Values match C's \
         {@code TA_CANDLE_FLG_*}: the bit of a setting is {@code 1 <<} the ordinal of its \
         {@link io.github.talib.CandleSettingType}.",
        &consts,
        &[],
        &[],
    )
}

fn input_flags_class() -> String {
    flag_class(
        "InputFlags",
        "An input's flag word, {@link InputInfo#flags()}: the OHLCV components a \
         {@link InputType#PRICE} input consumes ({@code PRICE_*}), and the signs any input's bars \
         may hold for the result to mean something ({@link #POSITIVE}, {@link #NEGATIVE}, \
         {@link #ZERO}). Values match C's {@code TA_IN_*}. Every input sets at least one sign, so \
         test single bits, never compare the word whole.\n * \
         <p>A sign is admitted only where a bar of it gives the formula's true value, not a \
         guarded placeholder; an input admitting every sign sets all three. On a \
         {@link InputType#PRICE} input they speak for the open, high, low and close; volume is \
         never negative. Declaration only: the data is not checked, and a bar outside them gets a \
         successful call and a value that may have no meaning.",
        &[
            ("PRICE_OPEN", 0x0000_0001, "Open."),
            ("PRICE_HIGH", 0x0000_0002, "High."),
            ("PRICE_LOW", 0x0000_0004, "Low."),
            ("PRICE_CLOSE", 0x0000_0008, "Close."),
            ("PRICE_VOLUME", 0x0000_0010, "Volume."),
            ("PRICE_OPENINTEREST", 0x0000_0020, "Open interest."),
            ("POSITIVE", 0x0000_0100, "Positive values are admitted."),
            ("NEGATIVE", 0x0000_0200, "Negative values are admitted."),
            ("ZERO", 0x0000_0400, "Zero is admitted."),
        ],
        &[],
        &[],
    )
}

fn opt_input_flags_class() -> String {
    flag_class(
        "OptInputFlags",
        "Display hints for an optional parameter. Values match C's {@code TA_OPTIN_*}.",
        &[
            ("IS_PERCENT", 0x0010_0000, "Expressed as a percentage."),
            ("IS_DEGREE", 0x0020_0000, "Expressed in degrees."),
            ("IS_CURRENCY", 0x0040_0000, "Expressed in currency."),
            ("ADVANCED", 0x0100_0000, "Advanced: hide from a basic UI."),
        ],
        &[],
        &[],
    )
}

fn output_flags_class() -> String {
    flag_class(
        "OutputFlags",
        "How an output is meant to be drawn and what its values can be. \
         Values match C's {@code TA_OUT_*}. A pattern output writes 0 or a sign times a level: the \
         sign flags give its signs, the level flags its levels (100 always).",
        &[
            ("LINE", 0x0000_0001, "Draw as a continuous line."),
            ("DOT_LINE", 0x0000_0002, "Draw as a dotted line."),
            ("DASH_LINE", 0x0000_0004, "Draw as a dashed line."),
            ("DOT", 0x0000_0008, "Draw as unconnected dots."),
            ("HISTOGRAM", 0x0000_0010, "Draw as a histogram."),
            ("PATTERN_BOOL", 0x0000_0020, "Two states: 0 is no pattern, non-zero a pattern."),
            ("PATTERN_BULL_BEAR", 0x0000_0040, "The sign is a call: positive bullish, negative bearish."),
            (
                "PATTERN_CONFIRM",
                0x0000_0080,
                "Level 200 occurs too: this bar confirms the output's most recent earlier pattern.",
            ),
            ("POSITIVE", 0x0000_0100, "Positive values occur."),
            ("NEGATIVE", 0x0000_0200, "Negative values occur."),
            (
                "ZERO",
                0x0000_0400,
                "Zero occurs; on a pattern output, no pattern on this bar. An output setting any of \
                 the three sign flags declares all its signs; one setting none declares nothing.",
            ),
            ("UPPER_LIMIT", 0x0000_0800, "An upper band/limit line."),
            ("LOWER_LIMIT", 0x0000_1000, "A lower band/limit line."),
            (
                "DISPLAY_SHIFT",
                0x0000_4000,
                "A chart draws it ahead of or behind the bar that computed it, by the bars \
                 {@code ParamHolder.displayShift} reports. The values are never shifted.",
            ),
            ("PATTERN_WEAK", 0x0000_8000, "Level 80 occurs too: a weaker form of the pattern, on the same bar."),
            ("BAR_INDEX", 0x0001_0000, "The value is an absolute index into the input arrays."),
            (
                "SEGMENTED",
                0x0002_0000,
                "A line whose segments restart wherever the function's integer output changes \
                 value: never connect across a change.",
            ),
            (
                "PATTERN_COLOR",
                0x0004_0000,
                "The sign is the color of the bar the value is for: positive when close >= open, \
                 negative otherwise.",
            ),
        ],
        &[("NULLABLE", 0x0000_2000)],
        &[("PATTERN_STRENGTH", "PATTERN_CONFIRM")],
    )
}

// ---------------------------------------------------------------------------
// Row records
// ---------------------------------------------------------------------------

fn input_info_record() -> String {
    let mut s = header("MF,CC");
    s.push_str(
        "/**\n\
         \x20* One input of an indicator.\n\
         \x20*\n\
         \x20* @param type      what kind of series this is\n\
         \x20* @param paramName the parameter's name, e.g. {@code inReal} or {@code inPriceHLC}\n\
         \x20* @param flags     for {@link InputType#PRICE}, the OHLCV components consumed, and\n\
         \x20*                  for every input, the signs its bars may hold (see {@link InputFlags})\n\
         \x20*/\n\
         public record InputInfo(InputType type, String paramName, int flags) {\n\
         }\n",
    );
    s
}

fn output_info_record() -> String {
    let mut s = header("MF,CC");
    s.push_str(
        "/**\n\
         \x20* One output of an indicator.\n\
         \x20*\n\
         \x20* @param type      whether the series is real or integer\n\
         \x20* @param paramName the parameter's name, e.g. {@code outReal}\n\
         \x20* @param flags     drawing/semantic hints (see {@link OutputFlags})\n\
         \x20*/\n\
         public record OutputInfo(OutputType type, String paramName, int flags) {\n\
         }\n",
    );
    s
}

fn opt_input_info_record() -> String {
    let mut s = header("MF,CC");
    s.push_str(
        "/**\n\
         \x20* One optional parameter of an indicator, with its domain.\n\
         \x20*\n\
         \x20* @param type         which {@link OptInputDomain} record {@code domain} is\n\
         \x20* @param paramName    the parameter's name, e.g. {@code optInTimePeriod}\n\
         \x20* @param flags        display hints (see {@link OptInputFlags})\n\
         \x20* @param displayName  a human-readable label, e.g. {@code Time Period}\n\
         \x20* @param hint         per-parameter help text ({@code \"\"} when none)\n\
         \x20* @param defaultValue the value {@code Integer.MIN_VALUE} (or the real-default\n\
         \x20*                     sentinel) selects\n\
         \x20* @param domain       the values the parameter accepts\n\
         \x20*/\n\
         public record OptInputInfo(\n\
         \x20      OptInputType type,\n\
         \x20      String paramName,\n\
         \x20      int flags,\n\
         \x20      String displayName,\n\
         \x20      String hint,\n\
         \x20      double defaultValue,\n\
         \x20      OptInputDomain domain) {\n\
         }\n",
    );
    s
}

fn opt_input_domain_interface() -> String {
    let mut s = header("MF,CC");
    s.push_str(
        "import java.util.List;\n\n\
         /**\n\
         \x20* The values an optional parameter accepts. {@link OptInputInfo#type()} names\n\
         \x20* the record, for a {@code switch} on Java 17.\n\
         \x20*/\n\
         public sealed interface OptInputDomain {\n\
         \n\
         \x20   /**\n\
         \x20    * A {@code double} within {@code [min, max]}.\n\
         \x20    *\n\
         \x20    * @param min                the smallest accepted value\n\
         \x20    * @param max                the largest accepted value\n\
         \x20    * @param precision          the decimals a UI should show\n\
         \x20    * @param suggestedStart     where a parameter sweep starts\n\
         \x20    * @param suggestedEnd       where a parameter sweep ends\n\
         \x20    * @param suggestedIncrement a parameter sweep's step\n\
         \x20    */\n\
         \x20   record RealRange(double min, double max, int precision, double suggestedStart,\n\
         \x20                    double suggestedEnd, double suggestedIncrement) implements OptInputDomain {\n\
         \x20   }\n\
         \n\
         \x20   /**\n\
         \x20    * An {@code int} within {@code [min, max]}.\n\
         \x20    *\n\
         \x20    * @param min                the smallest accepted value\n\
         \x20    * @param max                the largest accepted value\n\
         \x20    * @param suggestedStart     where a parameter sweep starts\n\
         \x20    * @param suggestedEnd       where a parameter sweep ends\n\
         \x20    * @param suggestedIncrement a parameter sweep's step\n\
         \x20    */\n\
         \x20   record IntegerRange(int min, int max, int suggestedStart, int suggestedEnd,\n\
         \x20                       int suggestedIncrement) implements OptInputDomain {\n\
         \x20   }\n\
         \n\
         \x20   /**\n\
         \x20    * An {@code int} from a fixed set, such as a moving-average type.\n\
         \x20    *\n\
         \x20    * @param values the accepted values, each with its display name\n\
         \x20    */\n\
         \x20   record IntegerList(List<NamedValue> values) implements OptInputDomain {\n\
         \x20   }\n\
         \n\
         \x20   /**\n\
         \x20    * A {@code double} from a fixed set.\n\
         \x20    *\n\
         \x20    * @param values the accepted values, each with its display name\n\
         \x20    */\n\
         \x20   record RealList(List<NamedRealValue> values) implements OptInputDomain {\n\
         \x20   }\n\
         \n\
         \x20   /**\n\
         \x20    * One choice of an {@link IntegerList}.\n\
         \x20    *\n\
         \x20    * @param value the value to bind\n\
         \x20    * @param name  its display name, e.g. {@code SMA}\n\
         \x20    */\n\
         \x20   record NamedValue(int value, String name) {\n\
         \x20   }\n\
         \n\
         \x20   /**\n\
         \x20    * One choice of a {@link RealList}.\n\
         \x20    *\n\
         \x20    * @param value the value to bind\n\
         \x20    * @param name  its display name\n\
         \x20    */\n\
         \x20   record NamedRealValue(double value, String name) {\n\
         \x20   }\n\
         }\n",
    );
    s
}

fn function_info_record() -> String {
    let mut s = header("MF,CC");
    s.push_str(
        "import io.github.talib.Core;\n\
         import io.github.talib.FuncUnstId;\n\
         import io.github.talib.RetCode;\n\
         import io.github.talib.TALibArgumentException;\n\
         import java.util.List;\n\
         import java.util.Optional;\n\n\
         /**\n\
         \x20* Everything the library knows about one indicator's guarded,\n\
         \x20* double-precision batch form.\n\
         \x20*\n\
         \x20* @param name          the canonical upper-case name, e.g. {@code SMA}\n\
         \x20* @param group         the functional group, e.g. {@code Overlap Studies}\n\
         \x20* @param hint          a one-line description ({@code \"\"} when none)\n\
         \x20* @param flags         see {@link FuncFlags}\n\
         \x20* @param inputs        inputs in call order\n\
         \x20* @param optInputs     optional parameters in call order\n\
         \x20* @param outputs       outputs in call order\n\
         \x20*/\n\
         public record FuncInfo(\n\
         \x20      String name,\n\
         \x20      String group,\n\
         \x20      String hint,\n\
         \x20      int flags,\n\
         \x20      List<InputInfo> inputs,\n\
         \x20      List<OptInputInfo> optInputs,\n\
         \x20      List<OutputInfo> outputs) {\n\
         \n\
         \x20   /** Whether every bit in {@code mask} is set (see {@link FuncFlags}). */\n\
         \x20   public boolean hasFlags(int mask) {\n\
         \x20      return (flags & mask) == mask;\n\
         \x20   }\n\
         \n\
         \x20   /**\n\
         \x20    * Metadata no flag can carry, such as an output's reference levels, as one\n\
         \x20    * JSON object. The same bytes as C's {@code TA_GetFuncAttributes}. Ignore a\n\
         \x20    * key you do not know: a release may add one\n\
         \x20    * (<a href=\"https://ta-lib.org/spec/abstract/#attributes\">keys</a>).\n\
         \x20    *\n\
         \x20    * @return the attributes of the function this record names; {@code \"{}\"}\n\
         \x20    *         when it has none or names no function\n\
         \x20    */\n\
         \x20   public String attributes() {\n\
         \x20      return Functions.attributesOf(name);\n\
         \x20   }\n\
         \n\
         \x20   /**\n\
         \x20    * The candle settings this function reads (see {@link CandleSettingFlags}):\n\
         \x20    * {@link io.github.talib.CoreBuilder#candleSetting} on any other changes\n\
         \x20    * neither its lookback nor its output.\n\
         \x20    *\n\
         \x20    * @return the bits; 0 when the function reads none, as some {@code CDL*}\n\
         \x20    *         functions do, or this record names no function\n\
         \x20    */\n\
         \x20   public int candleSettings() {\n\
         \x20      return Functions.candleSettingsOf(name);\n\
         \x20   }\n\
         \n\
         \x20   /**\n\
         \x20    * The id that sets this function's unstable period through\n\
         \x20    * {@link io.github.talib.CoreBuilder#unstablePeriod}.\n\
         \x20    *\n\
         \x20    * @return the id; empty when the function has no unstable period or this\n\
         \x20    *         record names no function\n\
         \x20    */\n\
         \x20   public Optional<FuncUnstId> unstableId() {\n\
         \x20      return Optional.ofNullable(Functions.unstableIdOf(name));\n\
         \x20   }\n\
         \n\
         \x20   /**\n\
         \x20    * Begins a call to this function with arguments bound at run time,\n\
         \x20    * against {@link Core#DEFAULT}. See {@link ParamHolder}.\n\
         \x20    */\n\
         \x20   public ParamHolder newCall() {\n\
         \x20      return newCall(Core.DEFAULT);\n\
         \x20   }\n\
         \n\
         \x20   /**\n\
         \x20    * Begins a call to this function with arguments bound at run time,\n\
         \x20    * against a specific {@link Core}. See {@link ParamHolder}.\n\
         \x20    *\n\
         \x20    * @throws TALibArgumentException carrying {@link RetCode#BAD_PARAM} if\n\
         \x20    *         {@code core} is null\n\
         \x20    */\n\
         \x20   public ParamHolder newCall(Core core) {\n\
         \x20      if (core == null) {\n\
         \x20         throw new TALibArgumentException(name + \": core is null\", RetCode.BAD_PARAM);\n\
         \x20      }\n\
         \x20      return new ParamHolder(this, core);\n\
         \x20   }\n\
         }\n",
    );
    s
}

// ---------------------------------------------------------------------------
// The registry itself
// ---------------------------------------------------------------------------

fn functions_registry(rows: &[FuncRow]) -> String {
    let mut s = header("MF,CC");
    s.push_str(
        "import io.github.talib.FuncUnstId;\n\
         import java.util.Collections;\n\
         import java.util.LinkedHashMap;\n\
         import java.util.List;\n\
         import java.util.Locale;\n\
         import java.util.Map;\n\n\
         /**\n\
         \x20* The catalogue of every TA-Lib indicator, for applications that pick a\n\
         \x20* function at run time — a charting UI enumerating indicators, a backtester\n\
         \x20* with user-selectable studies, a parameter sweep.\n\
         \x20*\n\
         \x20* <p>Generated from the same definitions as the indicators themselves, so it\n\
         \x20* cannot drift from them. Immutable and safe to use from any thread.\n\
         \x20*\n\
         \x20* <pre>{@code\n\
         \x20* for (FuncInfo f : Functions.all()) {\n\
         \x20*     System.out.println(f.name() + \" — \" + f.hint());\n\
         \x20* }\n\
         \x20* }</pre>\n\
         \x20*\n\
         \x20* <p>Scope is the double-precision batch API — the same surface C's\n\
         \x20* {@code ta_abstract} and Rust's {@code abstract_api} describe. Streaming\n\
         \x20* handles and {@code float[]} overloads are not catalogued.\n\
         \x20*/\n\
         public final class Functions {\n\n\
         \x20   private Functions() { }\n\n",
    );

    // Not a FuncInfo component: that would change the record's public constructor.
    s.push_str("   private static final Map<String, String> ATTRIBUTES = Map.ofEntries(\n");
    let attributed: Vec<&FuncRow> = rows.iter().filter(|r| r.attributes != "{}").collect();
    for (i, row) in attributed.iter().enumerate() {
        let sep = if i + 1 == attributed.len() { "" } else { "," };
        let _ = writeln!(s, "      Map.entry({}, {}){sep}", js(&row.name), js(&row.attributes));
    }
    s.push_str("   );\n\n");
    s.push_str("   private static final Map<String, Integer> CANDLE_SETTINGS = Map.ofEntries(\n");
    let reading: Vec<&FuncRow> = rows.iter().filter(|r| r.candle_settings != 0).collect();
    for (i, row) in reading.iter().enumerate() {
        let sep = if i + 1 == reading.len() { "" } else { "," };
        let _ = writeln!(s, "      Map.entry({}, 0x{:08X}){sep}", js(&row.name), row.candle_settings);
    }
    s.push_str("   );\n\n");
    s.push_str("   private static final Map<String, FuncUnstId> UNSTABLE = Map.ofEntries(\n");
    let unstable: Vec<(&str, &str)> =
        rows.iter().filter_map(|r| r.unst.as_ref().map(|u| (r.name.as_str(), u.name.as_str()))).collect();
    for (i, (func, id)) in unstable.iter().enumerate() {
        let sep = if i + 1 == unstable.len() { "" } else { "," };
        let _ = writeln!(s, "      Map.entry({}, FuncUnstId.{id}){sep}", js(func));
    }
    s.push_str("   );\n\n");
    s.push_str("   private static final Map<String, FuncInfo> BY_NAME = build();\n\n");
    s.push_str(
        "   static String attributesOf(String name) {\n\
         \x20     return name == null ? \"{}\" : ATTRIBUTES.getOrDefault(name, \"{}\");\n\
         \x20  }\n\n\
         \x20  static int candleSettingsOf(String name) {\n\
         \x20     return name == null ? 0 : CANDLE_SETTINGS.getOrDefault(name, 0);\n\
         \x20  }\n\n\
         \x20  static FuncUnstId unstableIdOf(String name) {\n\
         \x20     return name == null ? null : UNSTABLE.get(name);\n\
         \x20  }\n\n",
    );
    s.push_str(
        "   /** Every function, in canonical name order. */\n\
         \x20  public static List<FuncInfo> all() {\n\
         \x20     return List.copyOf(BY_NAME.values());\n\
         \x20  }\n\n\
         \x20  /**\n\
         \x20   * One function by name, matched case-insensitively, e.g. {@code \"SMA\"},\n\
         \x20   * {@code \"sma\"} or {@code \"Sma\"}. The metadata itself always reports the\n\
         \x20   * canonical upper-case spelling regardless of the case looked up.\n\
         \x20   *\n\
         \x20   * @param name the function's name, in any ASCII casing\n\
         \x20   * @return the metadata, or {@code null} if no such function exists\n\
         \x20   */\n\
         \x20  public static FuncInfo byName(String name) {\n\
         \x20     return name == null ? null : BY_NAME.get(asciiUpper(name));\n\
         \x20  }\n\n\
         \x20  /**\n\
         \x20   * Upper-cases the ASCII letters of {@code s} and nothing else.\n\
         \x20   *\n\
         \x20   * <p>Not {@code String.toUpperCase}, with or without a {@code Locale}. The\n\
         \x20   * platform default has the Turkish-{@code i} bug in the narrowing\n\
         \x20   * direction; {@link Locale#ROOT} has it in the widening one, mapping the\n\
         \x20   * dotless {@code '\\u0131'} onto {@code 'I'} and the long {@code 's'}\n\
         \x20   * ({@code '\\u017F'}) onto {@code 'S'}, so {@code \"s\\u0131n\"} would resolve\n\
         \x20   * to SIN and {@code \"\\u017Fma\"} to SMA. Function names are invariant ASCII,\n\
         \x20   * so the fold that matches them is invariant ASCII too.\n\
         \x20   *\n\
         \x20   * <p>Returns {@code s} itself when it holds no lower-case ASCII letter,\n\
         \x20   * which is every call that already passes a canonical name.\n\
         \x20   */\n\
         \x20  private static String asciiUpper(String s) {\n\
         \x20     char[] out = null;\n\
         \x20     for (int i = 0; i < s.length(); i++) {\n\
         \x20        char c = s.charAt(i);\n\
         \x20        if (c >= 'a' && c <= 'z') {\n\
         \x20           if (out == null) {\n\
         \x20              out = s.toCharArray();\n\
         \x20           }\n\
         \x20           out[i] = (char) (c - ('a' - 'A'));\n\
         \x20        }\n\
         \x20     }\n\
         \x20     return out == null ? s : new String(out);\n\
         \x20  }\n\n\
         \x20  /** Every group name, alphabetically. */\n\
         \x20  public static List<String> groups() {\n\
         \x20     return GROUPS;\n\
         \x20  }\n\n",
    );
    let groups: Vec<String> = Group::ALL.iter().map(|g| js(g.as_str())).collect();
    let _ = writeln!(s, "   private static final List<String> GROUPS = List.of({});\n", groups.join(", "));

    // The table. One private static method per function keeps each initializer
    // well under the 64 KB bytecode limit a single <clinit> would blow past.
    s.push_str("   private static Map<String, FuncInfo> build() {\n");
    s.push_str("      Map<String, FuncInfo> m = new LinkedHashMap<>();\n");
    for row in rows {
        let _ = writeln!(s, "      put(m, {}());", java_ident(&row.name));
    }
    s.push_str("      return Collections.unmodifiableMap(m);\n");
    s.push_str("   }\n\n");
    s.push_str("   private static void put(Map<String, FuncInfo> m, FuncInfo f) {\n");
    s.push_str("      m.put(f.name(), f);\n");
    s.push_str("   }\n\n");

    for row in rows {
        emit_function_factory(&mut s, row);
    }

    s.push_str("}\n");
    s
}

/// A Java identifier for a function's factory method (`TA` names are already
/// valid identifiers, but keep the mapping explicit and total).
fn java_ident(name: &str) -> String {
    let mut o = String::from("f_");
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            o.push(c);
        } else {
            o.push('_');
        }
    }
    o
}

fn emit_function_factory(s: &mut String, f: &FuncRow) {
    let _ = writeln!(s, "   private static FuncInfo {}() {{", java_ident(&f.name));
    let _ = writeln!(s, "      return new FuncInfo(");
    let _ = writeln!(
        s,
        "         {}, {}, {}, 0x{:08X},",
        js(&f.name),
        js(f.group.as_str()),
        js(&f.hint),
        f.flags
    );

    if f.inputs.is_empty() {
        s.push_str("         List.of(),\n");
    } else {
        s.push_str("         List.of(\n");
        for (i, inp) in f.inputs.iter().enumerate() {
            let sep = if i + 1 == f.inputs.len() { "" } else { "," };
            let _ = writeln!(
                s,
                "            new InputInfo(InputType.{}, {}, 0x{:08X}){sep}",
                input_type_name(inp.kind),
                js(&inp.param_name),
                inp.flags | inp.signs
            );
        }
        s.push_str("         ),\n");
    }

    if f.opt_inputs.is_empty() {
        s.push_str("         List.of(),\n");
    } else {
        s.push_str("         List.of(\n");
        for (i, o) in f.opt_inputs.iter().enumerate() {
            let sep = if i + 1 == f.opt_inputs.len() { "" } else { "," };
            let _ = writeln!(s, "            new OptInputInfo(");
            let _ = writeln!(s, "               OptInputType.{}, {}, 0x{:08X},", opt_type_name(&o.domain), js(&o.param_name), o.flags);
            let _ = writeln!(s, "               {}, {}, {},", js(&o.display_name), js(&o.hint), jd(o.domain.default_as_f64()));
            let _ = writeln!(s, "               {}){sep}", java_domain(&o.domain));
        }
        s.push_str("         ),\n");
    }

    if f.outputs.is_empty() {
        s.push_str("         List.of()");
    } else {
        s.push_str("         List.of(\n");
        for (i, out) in f.outputs.iter().enumerate() {
            let sep = if i + 1 == f.outputs.len() { "" } else { "," };
            let _ = writeln!(
                s,
                "            new OutputInfo(OutputType.{}, {}, 0x{:08X}){sep}",
                output_type_name(out.kind),
                js(&out.param_name),
                out.flags
            );
        }
        s.push_str("         )");
    }
    s.push_str(");\n   }\n\n");
}

fn java_domain(domain: &OptDomain) -> String {
    match domain {
        OptDomain::RealRange { min, max, precision, suggested, .. } => format!(
            "new OptInputDomain.RealRange({}, {}, {precision}, {}, {}, {})",
            jd(*min), jd(*max), jd(suggested.0), jd(suggested.1), jd(suggested.2)
        ),
        OptDomain::IntegerRange { min, max, suggested, .. } => format!(
            "new OptInputDomain.IntegerRange({min}, {max}, {}, {}, {})",
            suggested.0, suggested.1, suggested.2
        ),
        OptDomain::IntegerList { values, .. } => {
            let vals: Vec<String> = values
                .iter()
                .map(|(v, n)| format!("new OptInputDomain.NamedValue({v}, {})", js(n)))
                .collect();
            format!("new OptInputDomain.IntegerList(List.of({}))", vals.join(", "))
        }
        OptDomain::RealList { values, .. } => {
            let vals: Vec<String> = values
                .iter()
                .map(|(v, n)| format!("new OptInputDomain.NamedRealValue({}, {})", jd(*v), js(n)))
                .collect();
            format!("new OptInputDomain.RealList(List.of({}))", vals.join(", "))
        }
    }
}

fn input_type_name(kind: InputKind) -> &'static str {
    match kind {
        InputKind::Price => "PRICE",
        InputKind::Real => "REAL",
        InputKind::Integer => "INTEGER",
    }
}

fn opt_type_name(domain: &OptDomain) -> &'static str {
    match domain {
        OptDomain::RealRange { .. } => "REAL_RANGE",
        OptDomain::RealList { .. } => "REAL_LIST",
        OptDomain::IntegerRange { .. } => "INTEGER_RANGE",
        OptDomain::IntegerList { .. } => "INTEGER_LIST",
    }
}

fn output_type_name(kind: OutputKind) -> &'static str {
    match kind {
        OutputKind::Real => "REAL",
        OutputKind::Integer => "INTEGER",
    }
}

// ---------------------------------------------------------------------------
// Call-by-name: ParamHolder + a generated static switch
// ---------------------------------------------------------------------------
//
// C ships this as TA_ParamHolderAlloc -> TA_SetInputParam* -> TA_CallFunc, and
// the deleted `meta/` island served it with Method.invoke. Here the dispatch is a
// generated switch over the typed public wrappers: no reflection, so it survives
// AOT/jlink and cannot desync from the real signatures.

/// `ParamHolder.java`'s text, without writing it — so a test can assert on the
/// emitted binder.
pub fn render_param_holder() -> String {
    param_holder_class()
}

#[allow(clippy::too_many_lines)]
fn param_holder_class() -> String {
    let mut s = header("MF,CC");
    s.push_str(
        r#"import io.github.talib.Core;
import io.github.talib.MAType;
import io.github.talib.OutRange;
import io.github.talib.RetCode;
import io.github.talib.TALibArgumentException;

/**
 * Binds arguments to a function chosen at run time, then calls it.
 *
 * <p>The counterpart of C's {@code TA_ParamHolder}, for an application that does
 * not know at compile time which indicator it will run — a charting UI listing
 * every study, a parameter sweep. Obtain one from
 * {@link FuncInfo#newCall()}:
 *
 * <pre>{@code
 * FuncInfo f = Functions.byName("SMA");
 * OutRange r = f.newCall()
 *     .setInput(0, close)
 *     .setOptInput(0, 30)
 *     .setOutput(0, out)
 *     .call(0, close.length - 1);
 * }</pre>
 *
 * <p>Everything is validated against the {@link FuncInfo} row: an index out
 * of bounds, a type that does not match the declared parameter, or an unbound
 * input or output at {@link #call} time throws a {@link TALibArgumentException}
 * carrying a {@link RetCode}. The call itself then behaves exactly
 * like the typed method, including throwing on misuse and returning an empty
 * {@link OutRange} when the range is shorter than the lookback.
 *
 * <p>Not thread-safe: confine one holder to one thread, or build one per call.
 */
public final class ParamHolder {

   private final FuncInfo info;
   private final Core core;
   private final int route;   // the function's arm in Dispatch, -1 for a name it does not route

   /** Per input slot: a real series, an int series, or the six price components. */
   private final double[][] realInputs;
   private final int[][] intInputs;
   private final double[][][] priceInputs;   // [slot][component] in OHLCV order

   private final double[] realOpts;
   private final int[] intOpts;
   private final MAType[] maTypeOpts;
   private final boolean[] optSet;

   private final double[][] realOutputs;
   private final int[][] intOutputs;

   ParamHolder(FuncInfo info, Core core) {
      this.info = info;
      this.core = core;
      this.route = Dispatch.route(info.name());
      int ni = info.inputs().size();
      int no = info.optInputs().size();
      int nout = info.outputs().size();
      this.realInputs = new double[ni][];
      this.intInputs = new int[ni][];
      this.priceInputs = new double[ni][][];
      this.realOpts = new double[no];
      this.intOpts = new int[no];
      this.maTypeOpts = new MAType[no];
      this.optSet = new boolean[no];
      this.realOutputs = new double[nout][];
      this.intOutputs = new int[nout][];
   }

   /** The function this holder calls. */
   public FuncInfo info() {
      return info;
   }

   private void checkInput(int idx, InputType expected) {
      if (idx < 0 || idx >= info.inputs().size()) {
         throw new TALibArgumentException(
            info.name() + ": input index " + idx + " out of range [0, " + info.inputs().size() + ")", RetCode.BAD_PARAM);
      }
      InputType actual = info.inputs().get(idx).type();
      if (actual != expected) {
         throw new TALibArgumentException(
            info.name() + " input " + idx + " (" + info.inputs().get(idx).paramName()
            + ") is " + actual + ", not " + expected, RetCode.INVALID_PARAM_HOLDER_TYPE);
      }
   }

   /** Binds a {@link InputType#REAL} input. */
   public ParamHolder setInput(int idx, double[] series) {
      checkInput(idx, InputType.REAL);
      realInputs[idx] = require(series, "input " + idx);
      return this;
   }

   /** Binds an {@link InputType#INTEGER} input. */
   public ParamHolder setInput(int idx, int[] series) {
      checkInput(idx, InputType.INTEGER);
      intInputs[idx] = require(series, "input " + idx);
      return this;
   }

   /**
    * Binds an {@link InputType#PRICE} input. Pass {@code null} for any component
    * the function does not consume — {@link InputInfo#flags()} says which it does
    * (see {@link InputFlags}). Mirrors C's {@code TA_SetInputParamPricePtr}.
    */
   public ParamHolder setPriceInput(int idx, double[] open, double[] high, double[] low,
                                    double[] close, double[] volume, double[] openInterest) {
      checkInput(idx, InputType.PRICE);
      double[][] c = { open, high, low, close, volume, openInterest };
      int flags = info.inputs().get(idx).flags();
      int[] bits = { InputFlags.PRICE_OPEN, InputFlags.PRICE_HIGH, InputFlags.PRICE_LOW,
                     InputFlags.PRICE_CLOSE, InputFlags.PRICE_VOLUME, InputFlags.PRICE_OPENINTEREST };
      String[] names = { "open", "high", "low", "close", "volume", "openInterest" };
      for (int k = 0; k < c.length; k++) {
         if ((flags & bits[k]) != 0 && c[k] == null) {
            throw new TALibArgumentException(
               info.name() + " input " + idx + " requires " + names[k], RetCode.BAD_PARAM);
         }
      }
      priceInputs[idx] = c;
      return this;
   }

   private void checkOpt(int idx, OptInputType... expected) {
      if (idx < 0 || idx >= info.optInputs().size()) {
         throw new TALibArgumentException(
            info.name() + ": optInput index " + idx + " out of range [0, "
            + info.optInputs().size() + ")", RetCode.BAD_PARAM);
      }
      OptInputType actual = info.optInputs().get(idx).type();
      for (OptInputType e : expected) {
         if (actual == e) {
            return;
         }
      }
      throw new TALibArgumentException(
         info.name() + " optInput " + idx + " (" + info.optInputs().get(idx).paramName()
         + ") is " + actual + ", not " + java.util.Arrays.toString(expected), RetCode.INVALID_PARAM_HOLDER_TYPE);
   }

   /** Binds an {@link OptInputType#INTEGER_RANGE} or {@link OptInputType#INTEGER_LIST} parameter. */
   public ParamHolder setOptInput(int idx, int value) {
      checkOpt(idx, OptInputType.INTEGER_RANGE, OptInputType.INTEGER_LIST);
      if (info.optInputs().get(idx).type() == OptInputType.INTEGER_LIST) {
         MAType[] all = MAType.values();
         /* Setting a parameter to its documented default THROUGH the abstract
            interface is part of the ABI: C's TA_SetOptInputParamInteger accepts
            TA_INTEGER_DEFAULT and the function substitutes the declared default.
            Java cannot carry the sentinel any further than here -- Core takes a
            real MAType -- so it resolves at this boundary, which is exactly where
            an UNSET choice list already resolves (see the constructor). Leaving
            the two to disagree was issue #164's first finding. */
         if (value == Core.INTEGER_DEFAULT) {
            int declared = (int) info.optInputs().get(idx).defaultValue();
            maTypeOpts[idx] = all[declared];
            intOpts[idx] = declared;
         } else if (value < 0 || value >= all.length) {
            /* Ahead of the write below, not after it. Reversed, a rejected ordinal
               left `value` in intOpts -- unobservable, since resolveUnsetOptInputs
               rewrites an unset slot and Dispatch reads a choice list through
               maTypeOpt(), never intOpt() -- but it broke the same rule
               setPriceInput breaks visibly: a rejected setter must leave the
               holder as it found it (issue #266). */
            throw new TALibArgumentException(
               info.name() + " optInput " + idx + ": " + value + " is not a valid MAType ordinal", RetCode.BAD_PARAM);
         } else {
            maTypeOpts[idx] = all[value];
            intOpts[idx] = value;
         }
      } else {
         intOpts[idx] = value;
      }
      optSet[idx] = true;
      return this;
   }

   /** Binds an {@link OptInputType#REAL_RANGE} parameter. */
   public ParamHolder setOptInput(int idx, double value) {
      checkOpt(idx, OptInputType.REAL_RANGE, OptInputType.REAL_LIST);
      realOpts[idx] = value;
      optSet[idx] = true;
      return this;
   }

   /** Binds an {@link OptInputType#INTEGER_LIST} (moving-average type) parameter. */
   public ParamHolder setOptInput(int idx, MAType value) {
      checkOpt(idx, OptInputType.INTEGER_LIST);
      maTypeOpts[idx] = require(value, "optInput " + idx);
      intOpts[idx] = value.ordinal();
      optSet[idx] = true;
      return this;
   }

   private void checkOutput(int idx, OutputType expected) {
      if (idx < 0 || idx >= info.outputs().size()) {
         throw new TALibArgumentException(
            info.name() + ": output index " + idx + " out of range [0, "
            + info.outputs().size() + ")", RetCode.BAD_PARAM);
      }
      OutputType actual = info.outputs().get(idx).type();
      if (actual != expected) {
         throw new TALibArgumentException(
            info.name() + " output " + idx + " (" + info.outputs().get(idx).paramName()
            + ") is " + actual + ", not " + expected, RetCode.INVALID_PARAM_HOLDER_TYPE);
      }
   }

   /** Binds an {@link OutputType#REAL} output array. */
   public ParamHolder setOutput(int idx, double[] out) {
      checkOutput(idx, OutputType.REAL);
      realOutputs[idx] = require(out, "output " + idx);
      return this;
   }

   /** Binds an {@link OutputType#INTEGER} output array. */
   public ParamHolder setOutput(int idx, int[] out) {
      checkOutput(idx, OutputType.INTEGER);
      intOutputs[idx] = require(out, "output " + idx);
      return this;
   }

   /**
    * The first index at which this function produces output, for the optional
    * parameters bound so far.
    *
    * <p>The counterpart of C's {@code TA_GetLookback} and C#'s
    * {@code ParamHolder.Lookback()}. Inputs and outputs need not be bound --
    * a lookback depends only on the optional parameters, which is what makes it
    * useful for sizing the output arrays before binding them.
    *
    * @return the lookback, or {@code -1} if a parameter is out of range
    */
   public int lookback() {
      resolveUnsetOptInputs();
      return Dispatch.lookback(this);
   }

   /**
    * How many bars ahead (positive) or behind (negative) of the bar that computed
    * it a chart draws one output, for the optional parameters bound so far.
    *
    * <p>The counterpart of C's {@code TA_GetDisplayShift}. It is 0 for an output
    * without {@link OutputFlags#DISPLAY_SHIFT}, and describes the drawing only:
    * the values are never shifted.
    *
    * @param outputIdx position of the output in the function's signature, from 0
    * @return the display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *         out of range or the index names no output
    */
   public int displayShift(int outputIdx) {
      resolveUnsetOptInputs();
      return Dispatch.displayShift(this, outputIdx);
   }

   /**
    * Calls the function over {@code [startIdx, endIdx]}.
    *
    * <p>Unbound parameters that carry a documented default are filled in with it;
    * unbound inputs or outputs are an error.
    *
    * @throws TALibArgumentException carrying {@link RetCode#INPUT_NOT_ALL_INITIALIZE}
    *         or {@link RetCode#OUTPUT_NOT_ALL_INITIALIZE} if an input or output
    *         was never bound
    */
   public OutRange call(int startIdx, int endIdx) {
      for (int i = 0; i < info.inputs().size(); i++) {
         boolean bound = switch (info.inputs().get(i).type()) {
            case REAL -> realInputs[i] != null;
            case INTEGER -> intInputs[i] != null;
            case PRICE -> priceInputs[i] != null;
         };
         if (!bound) {
            throw new TALibArgumentException(
               info.name() + ": input " + i + " (" + info.inputs().get(i).paramName() + ") not set", RetCode.INPUT_NOT_ALL_INITIALIZE);
         }
      }
      for (int i = 0; i < info.outputs().size(); i++) {
         boolean bound = info.outputs().get(i).type() == OutputType.REAL
            ? realOutputs[i] != null : intOutputs[i] != null;
         if (!bound) {
            throw new TALibArgumentException(
               info.name() + ": output " + i + " (" + info.outputs().get(i).paramName() + ") not set", RetCode.OUTPUT_NOT_ALL_INITIALIZE);
         }
      }
      resolveUnsetOptInputs();
      return Dispatch.call(this, startIdx, endIdx);
   }

   /* Unset optional parameters take the cross-language default sentinel, which
      every generated function maps to its documented default. Shared by call()
      and lookback(): it used to live inside call(), so a lookback taken before
      the first call read zero-initialised slots and came back -1 for every
      function with an optional parameter. */
   private void resolveUnsetOptInputs() {
      for (int i = 0; i < info.optInputs().size(); i++) {
         if (optSet[i]) {
            continue;
         }
         switch (info.optInputs().get(i).type()) {
            case REAL_RANGE, REAL_LIST -> realOpts[i] = -4e37;
            case INTEGER_RANGE -> intOpts[i] = Integer.MIN_VALUE;
            /* Both slots, not just maTypeOpts: setOptInput's sentinel branch keeps
               them in step, and leaving unset to record intOpts=0 while recording
               maTypeOpts=Ema (APO/PPO/PVO default to 1) would reintroduce the very
               unset-vs-sentinel divergence this pair of methods exists to remove. */
            case INTEGER_LIST -> {
               int declared = (int) info.optInputs().get(i).defaultValue();
               maTypeOpts[i] = MAType.values()[declared];
               intOpts[i] = declared;
            }
         }
      }
   }

   private static <T> T require(T v, String what) {
      if (v == null) {
         throw new TALibArgumentException(info(what), RetCode.BAD_PARAM);
      }
      return v;
   }

   private static String info(String what) {
      return what + " must not be null";
   }

   /* Accessors used by the generated Dispatch switch. */

   Core core() { return core; }
   int route() { return route; }
   double[] realInput(int i) { return realInputs[i]; }
   int[] intInput(int i) { return intInputs[i]; }
   double[] price(int slot, int component) { return priceInputs[slot][component]; }
   double realOpt(int i) { return realOpts[i]; }
   int intOpt(int i) { return intOpts[i]; }
   MAType maTypeOpt(int i) { return maTypeOpts[i]; }
   double[] realOutput(int i) { return realOutputs[i]; }
   int[] intOutput(int i) { return intOutputs[i]; }
}
"#,
    );
    s
}

/// Each optional parameter read back out of the holder, in call order.
fn opt_holder_args(f: &FuncRow) -> Vec<String> {
    f.opt_inputs
        .iter()
        .enumerate()
        .map(|(k, opt)| match &opt.domain {
            OptDomain::RealRange { .. } | OptDomain::RealList { .. } => format!("h.realOpt({k})"),
            OptDomain::IntegerList { .. } => format!("h.maTypeOpt({k})"),
            OptDomain::IntegerRange { .. } => format!("h.intOpt({k})"),
        })
        .collect()
}

/// The generated `switch` from a function name onto its typed public wrapper.
fn dispatch_class(rows: &[FuncRow]) -> String {
    let mut s = header("MF,CC");
    // Column 0, like the two tails below and this file's other emitters: in a
    // non-raw literal the Rust source's own indentation is string content, and
    // it shipped in the sources jar as a 9-space leak on every header line.
    s.push_str(
        r"import io.github.talib.Core;
import io.github.talib.OutRange;
import io.github.talib.RetCode;
import io.github.talib.TALibArgumentException;

/**
 * Routes a {@link ParamHolder} onto the typed method it names.
 *
 * <p>A generated {@code switch}, not reflection: the argument lists below are
 * emitted from the same definitions as the methods they call, so a signature
 * change breaks this file at compile time instead of at run time. It also
 * leaves the library AOT- and jlink-friendly.
 */
final class Dispatch {

   private Dispatch() { }
",
    );

    let rows = route_table(&mut s, rows);
    let rows = rows.as_slice();

    let call = DispatchEntry { doc: "", ret: "OutRange", name: "call", params: "ParamHolder h, int startIdx, int endIdx", pass: "h, startIdx, endIdx" };
    dispatch_frames(&mut s, &call, rows, |f| {
        // Argument order comes STRAIGHT from the row the registry publishes:
        // a price bundle is one slot, and `signature_components` is the order
        // the typed method takes its arrays in. Do not re-fold `FuncDef` with a
        // second `price_bundle::group` pass here — nothing would check its
        // agreement with the row's own slot numbering, and keying that fold by
        // input NAME collides for two bundles sharing a component. Reading the
        // row cannot: the slot IS the row's index.
        let mut args: Vec<String> = vec!["startIdx".into(), "endIdx".into()];
        for (slot, inp) in f.inputs.iter().enumerate() {
            match inp.kind {
                InputKind::Price => {
                    for c in &inp.signature_components {
                        args.push(format!("h.price({slot}, {})", *c as usize));
                    }
                }
                InputKind::Real => args.push(format!("h.realInput({slot})")),
                InputKind::Integer => args.push(format!("h.intInput({slot})")),
            }
        }
        args.extend(opt_holder_args(f));
        for (k, out) in f.outputs.iter().enumerate() {
            match out.kind {
                OutputKind::Integer => args.push(format!("h.intOutput({k})")),
                OutputKind::Real => args.push(format!("h.realOutput({k})")),
            }
        }
        format!("            return core.{}(\n               {});\n", super::common::camel_words(&f.name), args.join(", "))
    });

    let lookback = DispatchEntry {
        doc: "   /* The lookback tier. Separate from call() because it takes only the optional
      parameters -- no inputs, no outputs, no range -- so a caller can size its
      output arrays before binding them, exactly as TA_GetLookback allows. */
",
        ret: "int",
        name: "lookback",
        params: "ParamHolder h",
        pass: "h",
    };
    dispatch_frames(&mut s, &lookback, rows, |f| {
        format!(
            "            return core.{}Lookback({});\n",
            super::common::camel_words(&f.name),
            opt_holder_args(f).join(", ")
        )
    });

    let shift = DispatchEntry { doc: "", ret: "int", name: "displayShift", params: "ParamHolder h, int outputIdx", pass: "h, outputIdx" };
    dispatch_frames(&mut s, &shift, rows, |f| {
        let mut args = opt_holder_args(f);
        args.push("outputIdx".into());
        format!(
            "            return core.{}DisplayShift({});\n",
            super::common::camel_words(&f.name),
            args.join(", ")
        )
    });

    s.push_str("}\n");
    s
}

/// `Dispatch`'s name table and the lookup `ParamHolder` routes by, ahead of
/// the entries. Returns the rows in table order: a row's index is its route.
fn route_table<'a>(s: &mut String, rows: &'a [FuncRow]) -> Vec<&'a FuncRow> {
    let mut rows: Vec<&FuncRow> = rows.iter().collect();
    rows.sort_by(|a, b| a.name.cmp(&b.name));
    assert!(rows.windows(2).all(|w| w[0].name != w[1].name), "Dispatch routes each name once");
    // A quarter full, so a lookup almost always ends at its first probe.
    let table = (rows.len() * 4).next_power_of_two();
    assert!(rows.len() < usize::from(i16::MAX.unsigned_abs()), "a route + 1 fits a short");
    s.push_str("\n   private static final String[] NAMES = {\n");
    for chunk in rows.chunks(8) {
        let names: Vec<String> = chunk.iter().map(|f| js(&f.name)).collect();
        let _ = writeln!(s, "      {},", names.join(", "));
    }
    let _ = write!(
        s,
        r"   }};

   /* A function's arm in every entry below is its index in NAMES. ParamHolder
      looks it up once, so a call switches on an int and never on a string. The
      lookup is open addressing on the cached hashCode(); a name from Functions
      is the interned literal in NAMES, so its equals() is an identity check. */
   private static final int MASK = {mask};
   private static final short[] ROUTES = routes();

   private static short[] routes() {{
      short[] t = new short[MASK + 1];
      for (int r = 0; r < NAMES.length; r++) {{
         int i = spread(NAMES[r].hashCode());
         while (t[i] != 0) {{
            i = (i + 1) & MASK;
         }}
         t[i] = (short) (r + 1);
      }}
      return t;
   }}

   private static int spread(int h) {{
      return (h ^ (h >>> 16)) & MASK;
   }}

   static int route(String name) {{
      if (name == null) {{
         return -1;
      }}
      for (int i = spread(name.hashCode()); ; i = (i + 1) & MASK) {{
         int r = ROUTES[i] - 1;
         if (r < 0 || NAMES[r].equals(name)) {{
            return r;
         }}
      }}
   }}
",
        mask = table - 1
    );
    rows
}

/// Functions one `Dispatch` frame routes. A power of two, so the entry picks
/// the frame with a shift.
///
/// HotSpot never JIT-compiles a method over 8000 bytes of bytecode, and one
/// `switch` over every function was 15284 bytes in `call` at 244 functions.
/// `scripts/check_java_method_size.py` is the gate.
const DISPATCH_FRAME_ARMS: usize = 64;
const _: () = assert!(DISPATCH_FRAME_ARMS.is_power_of_two());

/// One `Dispatch` entry point: the comment over it, its return type, name and
/// parameter list, and that list as the arguments a frame passes on.
#[derive(Clone, Copy)]
struct DispatchEntry {
    doc: &'static str,
    ret: &'static str,
    name: &'static str,
    params: &'static str,
    pass: &'static str,
}

/// One `Dispatch` entry point: a `switch` on the route's frame, then in that
/// frame a `switch` on the route, so every function is the same two jumps away.
/// `rows` are in `NAMES` order, which is what makes a row's index its route.
fn dispatch_frames(s: &mut String, entry: &DispatchEntry, rows: &[&FuncRow], arm: impl Fn(&FuncRow) -> String) {
    let DispatchEntry { doc, ret, name, params, pass } = *entry;
    let reject = "            throw new TALibArgumentException(\"no such function: \" + h.info().name(), RetCode.INVALID_HANDLE);\n";
    let shift = DISPATCH_FRAME_ARMS.trailing_zeros();
    let frames: Vec<&[&FuncRow]> = rows.chunks(DISPATCH_FRAME_ARMS).collect();
    s.push('\n');
    s.push_str(doc);
    let _ = writeln!(s, "   static {ret} {name}({params}) {{");
    let _ = writeln!(s, "      switch (h.route() >>> {shift}) {{");
    for k in 0..frames.len() {
        let _ = writeln!(s, "         case {k}:\n            return {name}{k}({pass});");
    }
    s.push_str("         default:\n");
    s.push_str(reject);
    s.push_str("      }\n   }\n");
    for (k, frame) in frames.iter().enumerate() {
        s.push('\n');
        let _ = writeln!(s, "   private static {ret} {name}{k}({params}) {{");
        s.push_str("      Core core = h.core();\n      switch (h.route()) {\n");
        for (j, f) in frame.iter().enumerate() {
            let _ = writeln!(s, "         case {}: // {}", k * DISPATCH_FRAME_ARMS + j, f.name);
            s.push_str(&arm(f));
        }
        s.push_str("         default:\n");
        s.push_str(reject);
        s.push_str("      }\n   }\n");
    }
}
