//! Flag-map synchronization gate.
//!
//! The YAML flag vocabulary (function flags like `stream`, opt-input flags
//! like `percent`, output flags like `dash_line`) surfaces in FOUR places that
//! historically drift apart when a flag is added:
//!
//! 1. `backends/ta_abstract_c.rs` — C constant names (`TA_FUNC_FLG_STREAM`)
//! 2. `backends/abstract_rows.rs` — the numeric bits every registry-shaped
//!    backend renders (Rust's `abstract_api` and the shipped Java, C#, TS and Go
//!    registries all read them from there)
//! 3. `backends/func_api_xml.rs` — XML display labels
//! 4. `include/ta_abstract.h` — the C ABI's authoritative `#define`s
//!
//! (Java, Rust and C# are covered through surface 2 rather than three copies of
//! it — which is why surface 2 is a shared module and not one backend's private
//! helper.)
//!
//! The tests below make `include/ta_abstract.h` the single authority: every
//! `TA_FUNC_FLG_*` / `TA_OPTIN_*` / `TA_OUT_*` constant must be known — with
//! the same bit value where the surface is numeric — by every generator
//! surface. **Adding a new flag (e.g. `TA_FUNC_FLG_PATH_DEP`) fails
//! `cargo test` here until ALL surfaces learn it**; the failure message lists
//! exactly what to update. A surface knowing a name the header doesn't define
//! fails the name-equality assert.

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::path::Path;

    /// Reverse direction: every key a surface carries must still exist in the
    /// header (catches stale entries after a flag rename/removal). The XML
    /// tables enumerate the full key vocabulary, so driving the match-based
    /// surfaces from them covers all five.
    #[test]
    fn no_stale_surface_keys() {
        let func = header_flags("TA_FUNC_FLG_");
        for (key, _) in crate::backends::func_api_xml::FUNC_FLAGS {
            let c = crate::backends::ta_abstract_c::func_flag_to_c(key)
                .unwrap_or_else(|| panic!("ta_abstract_c does not know func flag `{key}`"));
            assert!(func.contains_key(c), "stale func flag `{key}` -> `{c}` not in header");
            assert_ne!(crate::backends::abstract_rows::func_flag_bits(&one(key)), 0, "stale `{key}` in abstract_rows");
        }
        let opt = header_flags("TA_OPTIN_");
        for (key, _) in crate::backends::func_api_xml::OPT_INPUT_FLAGS {
            let c = crate::backends::ta_abstract_c::opt_flag_to_c(key)
                .unwrap_or_else(|| panic!("ta_abstract_c does not know opt flag `{key}`"));
            assert!(opt.contains_key(c), "stale opt flag `{key}` -> `{c}` not in header");
            assert_ne!(crate::backends::abstract_rows::opt_flag_bits(&one(key)), 0, "stale `{key}` in abstract_rows");
        }
        let out = header_flags("TA_OUT_");
        for (key, _) in crate::backends::func_api_xml::OUTPUT_FLAGS {
            let c = crate::backends::ta_abstract_c::output_flag_to_c(key)
                .unwrap_or_else(|| panic!("ta_abstract_c does not know output flag `{key}`"));
            assert!(out.contains_key(c), "stale output flag `{key}` -> `{c}` not in header");
            assert_ne!(crate::backends::abstract_rows::output_flag_bits(&one(key)), 0, "stale `{key}` in abstract_rows");
        }
    }

    /// The input sign flags: every `TA_IN_*` define but the price components is one,
    /// with the bit `ir::Signs` and the output flag of the same name carry.
    #[test]
    fn input_signs_match_the_header() {
        let header = header_flags("TA_IN_");
        let out = header_flags("TA_OUT_");
        let signs: Vec<_> = header.iter().filter(|(k, _)| !k.starts_with("TA_IN_PRICE_")).collect();
        assert_eq!(signs.len(), crate::ir::Signs::TOKENS.len(), "TA_IN_ sign defines: {signs:?}");
        for token in crate::ir::Signs::TOKENS {
            let c = crate::backends::ta_abstract_c::input_sign_to_c(token)
                .unwrap_or_else(|| panic!("ta_abstract_c does not know input flag `{token}`"));
            let only = crate::ir::Signs::from_tokens(&[token.to_string()]).unwrap();
            assert_eq!(header.get(c), Some(&only.bits()), "`{c}` and ir::Signs disagree");
            let twin = format!("TA_OUT_{}", token.to_uppercase());
            assert_eq!(out.get(&twin), Some(&only.bits()), "`{c}` and `{twin}` disagree");
        }
    }

    enum Key {
        Live(&'static str),
        /// Defined for compatibility; no surface may produce the bit.
        Retired,
    }

    /// Header C-name → YAML flag key, including the historical irregular
    /// spellings. A NEW header constant with no entry here fails loudly with
    /// instructions (this map is test-only bookkeeping, not a sixth surface —
    /// it carries no bit values).
    fn yaml_key(c_name: &str) -> Option<Key> {
        if c_name == "TA_OUT_NULLABLE" {
            return Some(Key::Retired);
        }
        Some(Key::Live(match c_name {
            "TA_FUNC_FLG_OVERLAP" => "overlap",
            "TA_FUNC_FLG_STREAM" => "stream",
            "TA_FUNC_FLG_VOLUME" => "volume",
            "TA_FUNC_FLG_UNST_PER" => "unstable_period",
            "TA_FUNC_FLG_CANDLESTICK" => "candlestick",
            "TA_FUNC_FLG_PATH_DEP" => "path_dependent",
            "TA_FUNC_FLG_NAN_INF_OUT" => "nan_inf_output",
            "TA_FUNC_FLG_PERIOD1_IDENTITY" => "period1_identity",
            "TA_FUNC_FLG_USES_TRANSCENDENTAL" => "uses_transcendental",
            "TA_FUNC_FLG_POSITIVE_INPUT" => "positive_input",
            "TA_OPTIN_IS_PERCENT" => "percent",
            "TA_OPTIN_IS_DEGREE" => "degree",
            "TA_OPTIN_IS_CURRENCY" => "currency",
            "TA_OPTIN_ADVANCED" => "advanced",
            "TA_OUT_LINE" => "line",
            "TA_OUT_DOT_LINE" => "dot_line",
            "TA_OUT_DASH_LINE" => "dash_line",
            "TA_OUT_DOT" => "dot",
            "TA_OUT_HISTO" => "histogram",
            "TA_OUT_PATTERN_BOOL" => "pattern_bool",
            "TA_OUT_PATTERN_BULL_BEAR" => "pattern_bull_bear",
            "TA_OUT_PATTERN_CONFIRM" => "pattern_confirm",
            "TA_OUT_POSITIVE" => "positive",
            "TA_OUT_NEGATIVE" => "negative",
            "TA_OUT_ZERO" => "zero",
            "TA_OUT_UPPER_LIMIT" => "upper_limit",
            "TA_OUT_LOWER_LIMIT" => "lower_limit",
            "TA_FUNC_FLG_DISPLAY_SHIFT" | "TA_OUT_DISPLAY_SHIFT" => "display_shift",
            "TA_OUT_PATTERN_WEAK" => "pattern_weak",
            "TA_OUT_BAR_INDEX" => "bar_index",
            "TA_OUT_SEGMENTED" => "segmented",
            "TA_OUT_PATTERN_COLOR" => "pattern_color",
            _ => return None,
        }))
    }

    /// Parse `#define TA_<prefix>… 0x…` constants out of include/ta_abstract.h.
    /// A define whose value is another `TA_<prefix>…` name is an alias: it adds
    /// no flag, but its target must exist.
    fn header_flags(prefix: &str) -> BTreeMap<String, u32> {
        let header = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../include/ta_abstract.h");
        let text = std::fs::read_to_string(&header)
            .unwrap_or_else(|e| panic!("cannot read {}: {e}", header.display()));
        let mut out = BTreeMap::new();
        let mut aliases = Vec::new();
        for line in text.lines() {
            let mut it = line.split_whitespace();
            if it.next() != Some("#define") {
                continue;
            }
            let (Some(name), Some(val)) = (it.next(), it.next()) else {
                continue;
            };
            if !name.starts_with(prefix) {
                continue;
            }
            // Accept `0x…` and `(0x…)`; anything else (decimal, shifts,
            // multi-token expressions) fails LOUDLY — a silently skipped
            // define is exactly the coverage hole this gate exists to close.
            let bare = val.trim_start_matches('(').trim_end_matches(')');
            if bare.starts_with(prefix) && it.next().is_none_or(|t| t.starts_with("/*")) {
                aliases.push((name.to_string(), bare.to_string()));
                continue;
            }
            let parsed = bare
                .strip_prefix("0x")
                .and_then(|hex| u32::from_str_radix(hex, 16).ok());
            let Some(v) = parsed else {
                panic!(
                    "unparseable flag define `{name}` (value token `{val}`) in {}:                      use a plain hex literal, or teach flag_sync::header_flags the new form",
                    header.display()
                );
            };
            out.insert(name.to_string(), v);
        }
        for (name, target) in &aliases {
            assert!(out.contains_key(target), "`{name}` aliases `{target}`, which the header does not define");
        }
        assert!(
            !out.is_empty(),
            "no {prefix}* constants parsed from {} — header moved?",
            header.display()
        );
        out
    }

    fn one(key: &str) -> Vec<String> {
        vec![key.to_string()]
    }

    #[test]
    fn function_flags_in_sync_across_all_surfaces() {
        for (c_name, bits) in header_flags("TA_FUNC_FLG_") {
            let key = yaml_key(&c_name).unwrap_or_else(|| {
                panic!(
                    "new function flag `{c_name}` in include/ta_abstract.h: add its YAML \
                     key to flag_sync::yaml_key AND to ALL surfaces (ta_abstract_c::\
                     func_flag_to_c, abstract_rows::func_flag_bits, \
                     func_api_xml::FUNC_FLAGS)"
                )
            });
            let Key::Live(key) = key else { panic!("`{c_name}`: a retired function flag is not handled") };
            assert_eq!(
                crate::backends::ta_abstract_c::func_flag_to_c(key),
                Some(c_name.as_str()),
                "ta_abstract_c::func_flag_to_c out of sync for `{key}`"
            );
            assert_eq!(
                crate::backends::abstract_rows::func_flag_bits(&one(key)),
                bits,
                "abstract_rows::func_flag_bits out of sync for `{key}`"
            );
            assert!(
                crate::backends::func_api_xml::FUNC_FLAGS.iter().any(|(k, _)| *k == key),
                "func_api_xml::FUNC_FLAGS missing `{key}`"
            );
        }
    }

    #[test]
    fn opt_input_flags_in_sync_across_all_surfaces() {
        for (c_name, bits) in header_flags("TA_OPTIN_") {
            let key = yaml_key(&c_name).unwrap_or_else(|| {
                panic!(
                    "new opt-input flag `{c_name}` in include/ta_abstract.h: add its YAML \
                     key to flag_sync::yaml_key AND to ALL surfaces (ta_abstract_c::\
                     opt_flag_to_c, abstract_rows::opt_flag_bits, \
                     func_api_xml::OPT_INPUT_FLAGS)"
                )
            });
            let Key::Live(key) = key else { panic!("`{c_name}`: a retired opt-input flag is not handled") };
            assert_eq!(
                crate::backends::ta_abstract_c::opt_flag_to_c(key),
                Some(c_name.as_str()),
                "ta_abstract_c::opt_flag_to_c out of sync for `{key}`"
            );
            assert_eq!(
                crate::backends::abstract_rows::opt_flag_bits(&one(key)),
                bits,
                "abstract_rows::opt_flag_bits out of sync for `{key}`"
            );
            assert!(
                crate::backends::func_api_xml::OPT_INPUT_FLAGS.iter().any(|(k, _)| *k == key),
                "func_api_xml::OPT_INPUT_FLAGS missing `{key}`"
            );
        }
    }

    /// `TA_CANDLE_FLG_<X>` is `1 <<` the `TA_CandleSettingType` it names, for
    /// every setting and nothing else.
    #[test]
    fn candle_setting_flags_match_the_enum() {
        use crate::candle_settings::{flag_bits, flag_name, CANDLE_SETTINGS};
        let defs = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../include/ta_defs.h");
        let defs = std::fs::read_to_string(&defs).unwrap_or_else(|e| panic!("cannot read {}: {e}", defs.display()));
        let header = header_flags("TA_CANDLE_FLG_");
        for setting in CANDLE_SETTINGS {
            let value = defs
                .lines()
                .find_map(|l| l.trim().strip_prefix(&format!("TA_{setting} "))?.trim().strip_prefix('=')?.trim_end_matches(',').trim().parse::<u32>().ok())
                .unwrap_or_else(|| panic!("ta_defs.h: no `TA_{setting} = <n>`"));
            let c_name = format!("TA_CANDLE_FLG_{}", flag_name(setting));
            assert_eq!(header.get(&c_name), Some(&(1 << value)), "`{c_name}` is not 1 << TA_{setting}");
            assert_eq!(flag_bits(&[setting]), 1 << value, "candle_settings::flag_bits is not 1 << TA_{setting}");
        }
        assert_eq!(header.len(), CANDLE_SETTINGS.len(), "a TA_CANDLE_FLG_* define names no candle setting: {header:?}");
    }

    #[test]
    fn output_flags_in_sync_across_all_surfaces() {
        for (c_name, bits) in header_flags("TA_OUT_") {
            let key = yaml_key(&c_name).unwrap_or_else(|| {
                panic!(
                    "new output flag `{c_name}` in include/ta_abstract.h: add its YAML \
                     key to flag_sync::yaml_key AND to ALL surfaces (ta_abstract_c::\
                     output_flag_to_c, abstract_rows::output_flag_bits, \
                     func_api_xml::OUTPUT_FLAGS)"
                )
            });
            let Key::Live(key) = key else {
                for (k, _) in crate::backends::func_api_xml::OUTPUT_FLAGS {
                    assert_ne!(
                        crate::backends::ta_abstract_c::output_flag_to_c(k),
                        Some(c_name.as_str()),
                        "retired `{c_name}` is still produced by YAML key `{k}`"
                    );
                    assert_eq!(
                        crate::backends::abstract_rows::output_flag_bits(&one(k)) & bits,
                        0,
                        "YAML key `{k}` sets the bit of retired `{c_name}`"
                    );
                }
                continue;
            };
            assert_eq!(
                crate::backends::ta_abstract_c::output_flag_to_c(key),
                Some(c_name.as_str()),
                "ta_abstract_c::output_flag_to_c out of sync for `{key}`"
            );
            assert_eq!(
                crate::backends::abstract_rows::output_flag_bits(&one(key)),
                bits,
                "abstract_rows::output_flag_bits out of sync for `{key}`"
            );
            assert!(
                crate::backends::func_api_xml::OUTPUT_FLAGS.iter().any(|(k, _)| *k == key),
                "func_api_xml::OUTPUT_FLAGS missing `{key}`"
            );
        }
    }
}
