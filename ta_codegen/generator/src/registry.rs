use std::collections::HashMap;
use std::path::Path;

use crate::backends::common::{camel_words, pascal_words, snake_words};

/// Target language for cross-call resolution — the same enum `PRAGMA TA_ALT`
/// resolves against, re-exported here for the many `registry::Lang` call sites.
/// One type: a second copy would be a second answer to "what are the backends".
pub use crate::ir::Lang;

/// Registry of discovered indicators, used for cross-function call resolution.
///
/// Scans `ta_codegen/input/` subdirectories to discover indicator names,
/// then translates prefix-free calls (e.g. `sma_lookback`) to
/// language-specific names (e.g. `TA_SMA_Lookback` for C).
pub struct Registry {
    /// Sorted by descending length so longest-match wins in `parse_func_name`.
    indicators: Vec<String>,
    /// Maps a lowercase indicator dir-name (`ma`, `willr`) to the YAML `name:`
    /// it declares (`MA`, `WILLR`) — the one identity every backend keys its
    /// metadata on, whatever its own fold calls the method.
    names: HashMap<String, String>,
    /// Per-indicator signature facts for the streaming dispatch/composed
    /// analysis (stream flag + input/opt/output counts), from the YAML.
    callee_sigs: HashMap<String, crate::streaming::CalleeSig>,
    /// Per-indicator output names in signature order (`ma` -> `["outReal"]`,
    /// `mama` -> `["outMAMA", "outFAMA"]`) — the Java stream emitter routes
    /// dispatch OutSlots through named `cur_*` fields / `Value` members.
    callee_out_names: HashMap<String, Vec<String>>,
    /// Each indicator's YAML-level definition (no body), for renderers that
    /// need another function's signature, such as a C# `<seealso cref>`.
    defs: HashMap<String, crate::ir::FuncDef>,
    /// The functions a period bank steps through a tape frame (#445), by dir-name;
    /// see [`crate::streaming::tape_set`].
    tape_set: crate::streaming::TapeSet,
    /// The input tree the definitions came from.
    base_dir: std::path::PathBuf,
    /// Lookbacks parsed on first request, by dir-name.
    lookbacks: std::sync::Mutex<HashMap<String, Option<crate::streaming::CalleeLookback>>>,
    /// [`crate::streaming::tuple_subs`] per language and holder kind, on first request.
    tuple_subs: std::sync::Mutex<Vec<(Lang, bool, std::collections::BTreeSet<String>)>>,
    /// [`crate::streaming::bar_fed_subs`] for TypeScript, on first request.
    bar_fed: std::sync::OnceLock<std::collections::BTreeSet<String>>,
    /// [`crate::streaming::rare_arm_composers`] for Rust, on first request.
    rare_composers: std::sync::OnceLock<std::collections::BTreeSet<String>>,
    /// [`Self::is_dispatcher`]'s answers, by dir-name and language.
    dispatchers: std::sync::Mutex<HashMap<(String, Lang), bool>>,
}

impl Registry {
    /// Build a registry by scanning `base_dir` for subdirectories containing `.yaml` files.
    pub fn from_dir(base_dir: &Path) -> Self {
        let mut indicators = Vec::new();
        let mut names = HashMap::new();
        let mut callee_sigs = HashMap::new();
        let mut callee_out_names = HashMap::new();
        let mut defs = HashMap::new();

        if let Ok(entries) = std::fs::read_dir(base_dir) {
            for entry in entries.filter_map(std::result::Result::ok) {
                let path = entry.path();
                if !path.is_dir() {
                    continue;
                }
                let dir_name = entry.file_name().to_string_lossy().to_string();
                // Same skip the loaders apply, from the same predicate: a
                // non-indicator directory must not reach `parse_yaml`, whose
                // checks are written for indicator definitions.
                if crate::parser::yaml::is_reserved_dir(&dir_name) {
                    continue;
                }
                let yaml_path = path.join(format!("{dir_name}.yaml"));
                if yaml_path.exists() {
                    let fd = crate::parser::yaml::parse_yaml(&yaml_path);
                    names.insert(dir_name.clone(), fd.name.clone());
                    callee_sigs.insert(
                        dir_name.clone(),
                        crate::streaming::callee_sig_of(&fd),
                    );
                    callee_out_names.insert(
                        dir_name.clone(),
                        fd.outputs.iter().map(|o| o.name.clone()).collect(),
                    );
                    defs.insert(dir_name.clone(), fd);
                    indicators.push(dir_name);
                }
            }
        }

        // Sort by descending length so longest-match wins (e.g. "stochrsi" before "stoch")
        indicators.sort_by(|a, b| b.len().cmp(&a.len()).then(a.cmp(b)));

        let mut registry = Registry {
            indicators,
            names,
            callee_sigs,
            callee_out_names,
            defs,
            tape_set: crate::streaming::TapeSet::default(),
            base_dir: base_dir.to_path_buf(),
            lookbacks: std::sync::Mutex::new(HashMap::new()),
            tuple_subs: std::sync::Mutex::new(Vec::new()),
            bar_fed: std::sync::OnceLock::new(),
            rare_composers: std::sync::OnceLock::new(),
            dispatchers: std::sync::Mutex::new(HashMap::new()),
        };
        registry.tape_set =
            crate::streaming::tape_set(base_dir, &registry.indicators, &registry);
        registry
    }

    /// Whether a period bank steps `key` (a dir-name) through a tape frame.
    pub fn in_tape_set(&self, key: &str) -> bool {
        self.tape_set.members.contains(key)
    }

    /// Whether `key`'s tape step leaves a periodic event to the bank; see
    /// [`crate::streaming::TapeSet::events`].
    pub fn tape_event(&self, key: &str) -> bool {
        self.tape_set.events.contains(key)
    }

    /// Whether `key` (a dir-name) has two or more outputs and a composed stream,
    /// resolved for `lang`, holds it as a sub-stream. Asks the whole corpus,
    /// whatever `generate` was narrowed to.
    pub fn is_composed_tuple_sub(&self, key: &str, lang: Lang) -> bool {
        self.holds_tuple_sub(key, lang, false)
    }

    /// [`Self::is_composed_tuple_sub`], a dispatcher counted as a holder too.
    pub fn is_tuple_sub(&self, key: &str, lang: Lang) -> bool {
        self.holds_tuple_sub(key, lang, true)
    }

    fn holds_tuple_sub(&self, key: &str, lang: Lang, dispatched: bool) -> bool {
        let cached = self.tuple_subs.lock().expect("tuple subs");
        if let Some((_, _, set)) = cached.iter().find(|(l, d, _)| (*l, *d) == (lang, dispatched)) {
            return set.contains(key);
        }
        drop(cached);
        let set = crate::streaming::tuple_subs(&self.base_dir, &self.indicators, self, lang, dispatched);
        let held = set.contains(key);
        self.tuple_subs.lock().expect("tuple subs").push((lang, dispatched, set));
        held
    }

    /// Whether another TypeScript stream feeds `key`'s (a dir-name) its own bar.
    pub fn is_bar_fed(&self, key: &str) -> bool {
        self.bar_fed
            .get_or_init(|| crate::streaming::bar_fed_subs(&self.base_dir, &self.indicators, self, Lang::Ts))
            .contains(key)
    }

    /// Whether a composed Rust stream steps both `key` (a dir-name) and a
    /// function whose `update` leaves for a period of 1, or `key` is that stream.
    pub fn is_near_rare_arm(&self, key: &str, names: &dyn crate::streaming::NameMap) -> bool {
        self.rare_composers
            .get_or_init(|| crate::streaming::rare_arm_composers(&self.base_dir, &self.indicators, self, Lang::Rust, names))
            .contains(key)
    }

    /// `key`'s (a dir-name) definition with its body, resolved for `lang`.
    pub fn resolved(&self, key: &str, lang: Lang) -> Option<crate::ir::FuncDef> {
        crate::streaming::load_resolved(&self.base_dir, key, lang)
    }

    /// Whether `key`'s stream, resolved for `lang`, only picks another to step.
    pub fn is_dispatcher(&self, key: &str, lang: Lang) -> bool {
        let id = (key.to_string(), lang);
        if let Some(known) = self.dispatchers.lock().expect("dispatchers").get(&id) {
            return *known;
        }
        let func = crate::streaming::load_resolved(&self.base_dir, key, lang)
            .unwrap_or_else(|| panic!("no definition for `{key}`"));
        let plan = crate::streaming::validate_streamable(&func, self);
        let answer = matches!(plan, Ok(crate::streaming::StreamPlan::Dispatch(_)));
        self.dispatchers.lock().expect("dispatchers").insert(id, answer);
        answer
    }

    /// The MAType labels the period bank `bank_dir` evaluates in window mode;
    /// see [`crate::streaming::window_evaluable`].
    pub fn window_labels(&self, bank_dir: &str) -> &[String] {
        self.tape_set.window_labels.get(bank_dir).map_or(&[], Vec::as_slice)
    }

    /// The YAML-level definition of an indicator dir-name, if known.
    pub(crate) fn def(&self, key: &str) -> Option<&crate::ir::FuncDef> {
        self.defs.get(key)
    }

    /// An indicator with its body, resolved for `lang`, parsed at every call.
    pub(crate) fn with_body(&self, key: &str, lang: Lang) -> Option<crate::ir::FuncDef> {
        crate::streaming::load_resolved(&self.base_dir, key, lang)
    }

    /// The output names of an indicator in signature order (empty if unknown).
    pub(crate) fn callee_outputs(&self, key: &str) -> &[String] {
        self.callee_out_names.get(key).map_or(&[][..], Vec::as_slice)
    }

    /// The declared name of an indicator dir-name — the canonical identity each
    /// backend folds its own spelling from, and what C prefixes with `TA_`.
    pub(crate) fn name_of(&self, key: &str) -> String {
        self.names.get(key).cloned().unwrap_or_else(|| key.to_uppercase())
    }

    /// Every indicator's YAML `name:` (`MA`, `HT_DCPERIOD`), in no particular order.
    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.names.values().map(String::as_str)
    }

    /// Check if an indicator exists in the registry.
    pub fn contains(&self, name: &str) -> bool {
        self.indicators.iter().any(|n| n == name)
    }

    /// Resolve a prefix-free function call to a language-specific name.
    ///
    /// Given `sma_lookback` or bare `sma`, parses out the indicator name
    /// and function type, then maps to the target language's naming convention.
    ///
    /// Bare indicator names (e.g. `sma`) are cross-indicator composition calls
    /// and resolve to the guarded entry point in each language.
    ///
    /// Returns the original name unchanged if the indicator is not found.
    pub fn resolve_call(&self, func_name: &str, lang: Lang) -> String {
        // Bare indicator names resolve to the public entry point.
        //
        // This is safe structurally: a composite's lookback is *defined* as its
        // callee's lookback plus the extra history it needs, so a startIdx already
        // clamped to the composite's lookback lands exactly on the callee's.
        //
        // All four resolve it to the PUBLIC entry point, which is what C has
        // always done (`TA_MA` is C's public API, declared in ta_func.h). Java
        // (#236 step 3) and Rust (#267) bind the returned `OutRange` rather than
        // C-shaped out-params, which is what puts the callee's argument checks on
        // the composed path. C# needs no change of name at all: its two tiers are
        // overloads, and dropping the two `out int` arguments selects the public
        // one.
        // TypeScript's public function takes an options object, so a body calls
        // its C-shaped `<n>Positional` tier, which carries the same checks.
        if self.contains(func_name) {
            let name = self.name_of(func_name);
            return match lang {
                Lang::Rust => snake_words(&name),
                Lang::Java => camel_words(&name),
                Lang::CSharp => pascal_words(&name),
                Lang::Ts => crate::backends::ts::ts_names(&name).positional,
                Lang::Go => name,
                Lang::C => format!("TA_{name}"),
            };
        }

        let Some((indicator, suffix)) = self.parse_func_name(func_name) else {
            return func_name.to_string();
        };

        // An alternate is generator input, not a symbol: there is one `TA_MIN`,
        // and `PRAGMA TA_ALT` decides only which body it is built from. Left to
        // the generic rule below this would emit a call to `TA_MIN_ALT1`, which
        // exists in no backend — a link error instead of a generator error, and
        // in a body that is emitted for four languages while the claim may cover
        // one. Reject it at the single choke point every call passes through.
        assert!(
            !(suffix.starts_with("ALT") && suffix[3..].bytes().all(|b| b.is_ascii_digit())
                && suffix.len() > 3),
            "call to `{func_name}`: an alternate implementation is not callable. Call \
             `{indicator}(...)` — it resolves to whichever body `PRAGMA TA_ALT` selected \
             for the tier and language being generated."
        );

        // C keeps `TA_<NAME>_<Suffix>`; the other three fold the stem and the
        // suffix into one identifier their own convention would have written.
        let name = self.name_of(&indicator);
        match lang {
            Lang::C => format!("TA_{name}_{}", capitalize(&suffix)),
            Lang::Rust => format!("{}_{}", snake_words(&name), suffix.to_lowercase()),
            Lang::Ts if suffix.eq_ignore_ascii_case("lookback") => crate::backends::ts::ts_names(&name).lookback_positional,
            Lang::Java | Lang::Ts | Lang::Go => format!("{}{}", camel_words(&name), capitalize(&suffix)),
            Lang::CSharp => format!("{}{}", pascal_words(&name), capitalize(&suffix)),
        }
    }

    /// The indicator dir-name a call names, and the suffix after it, if any:
    /// `sma` is `("sma", None)`, `sma_lookback` is `("sma", Some("lookback"))`.
    pub(crate) fn split_call(&self, func_name: &str) -> Option<(String, Option<String>)> {
        if self.contains(func_name) {
            return Some((func_name.to_string(), None));
        }
        self.parse_func_name(func_name).map(|(i, s)| (i, Some(s)))
    }

    /// Parse a prefix-free function name into (indicator, suffix).
    /// e.g. "`sma_lookback`" -> ("sma", "lookback")
    fn parse_func_name(&self, func_name: &str) -> Option<(String, String)> {
        // Try matching known indicators by checking if func_name starts with
        // an indicator name followed by underscore
        for indicator in &self.indicators {
            let prefix = format!("{indicator}_");
            if func_name.starts_with(&prefix) {
                let suffix = func_name[prefix.len()..].to_string();
                return Some((indicator.clone(), suffix));
            }
        }
        None
    }

}

impl crate::streaming::CalleeLookup for Registry {
    fn callee(&self, name: &str) -> Option<crate::streaming::CalleeSig> {
        self.callee_sigs.get(name).cloned()
    }
    fn lookback(&self, name: &str) -> Option<crate::streaming::CalleeLookback> {
        let key = name.to_ascii_lowercase();
        if let Some(hit) = self.lookbacks.lock().expect("lookbacks").get(&key) {
            return hit.clone();
        }
        let src = self.base_dir.join(&key).join(format!("{key}.c"));
        let found = self.defs.get(&key).filter(|_| src.is_file()).map(|def| {
            crate::streaming::CalleeLookback {
                params: def.optional_inputs.clone(),
                body: crate::parser::c_source::parse_c_source(&src).lookback_body,
            }
        });
        self.lookbacks.lock().expect("lookbacks").insert(key, found.clone());
        found
    }
}

/// Capitalize the first letter of a string.
fn capitalize(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        None => String::new(),
        Some(c) => c.to_uppercase().collect::<String>() + chars.as_str(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_registry_discovers_indicators() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input");
        let registry = Registry::from_dir(&base);
        assert!(registry.contains("sma"));
        assert!(registry.contains("rsi"));
        assert!(registry.contains("ema"));
    }

    #[test]
    fn test_registry_resolves_cross_calls() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input");
        let registry = Registry::from_dir(&base);

        // One rule everywhere: `<NAME>_<Suffix>`, C alone prefixing `TA_`.
        assert_eq!(
            registry.resolve_call("sma_lookback", Lang::C),
            "TA_SMA_Lookback"
        );
        assert_eq!(registry.resolve_call("sma_lookback", Lang::Rust), "sma_lookback");
        assert_eq!(registry.resolve_call("sma_lookback", Lang::Java), "smaLookback");
        assert_eq!(
            registry.resolve_call("sma_lookback", Lang::CSharp),
            "SmaLookback"
        );

        // Bare indicator names resolve to the PUBLIC entry point — the one a
        // user can reach — in every backend. Java's call sites bind the returned
        // OutRange rather than C-shaped MInteger out-params (#236 step 3), which
        // is what puts the callee's argument checks on the composed path. C#
        // needs no name change at all: its two tiers are overloads, and dropping
        // the two `out int` arguments is what selects the public one.
        assert_eq!(registry.resolve_call("ema", Lang::C), "TA_EMA");
        assert_eq!(registry.resolve_call("ema", Lang::Rust), "ema");
        assert_eq!(registry.resolve_call("ema", Lang::Java), "ema");
        assert_eq!(registry.resolve_call("ema", Lang::CSharp), "Ema");

        // `_private` is resolved by the same rule as any other suffix. Spelled
        // against `ema` because this is a pure name transformation and every
        // indicator is a valid subject; the construct itself is carried by the
        // SYNTH4 gate fixture (input_synth/README.md).
        assert_eq!(registry.resolve_call("ema_private", Lang::C), "TA_EMA_Private");
        assert_eq!(registry.resolve_call("ema_private", Lang::Rust), "ema_private");
        assert_eq!(registry.resolve_call("ema_private", Lang::Java), "emaPrivate");
        assert_eq!(
            registry.resolve_call("ema_private", Lang::CSharp),
            "EmaPrivate"
        );

        assert_eq!(registry.resolve_call("ma", Lang::Java), "ma");
        assert_eq!(registry.resolve_call("willr", Lang::Java), "willr");
        assert_eq!(registry.resolve_call("stochf", Lang::Java), "stochf");
        assert_eq!(registry.resolve_call("ma_lookback", Lang::Java), "maLookback");
        assert_eq!(registry.resolve_call("willr", Lang::CSharp), "Willr");
        assert_eq!(
            registry.resolve_call("ht_dcperiod", Lang::Rust),
            "ht_dcperiod"
        );

        // `stochrsi` and `stoch` are distinct identifiers in every backend —
        // longest-match parsing must not fold one into the other.
        assert_eq!(
            registry.resolve_call("stochrsi_lookback", Lang::CSharp),
            "StochrsiLookback"
        );
        assert_eq!(
            registry.resolve_call("stoch_lookback", Lang::CSharp),
            "StochLookback"
        );
    }

    #[test]
    fn test_registry_unknown_func_returns_unchanged() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input");
        let registry = Registry::from_dir(&base);
        assert_eq!(
            registry.resolve_call("unknown_func", Lang::C),
            "unknown_func"
        );
    }

    #[test]
    fn test_registry_bare_name_resolves_to_guarded() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input");
        let registry = Registry::from_dir(&base);
        // Bare indicator names resolve to the PUBLIC entry point, in every
        // backend, which is what C has always done (#236 step 3).
        assert_eq!(registry.resolve_call("sma", Lang::C), "TA_SMA");
        assert_eq!(registry.resolve_call("sma", Lang::Rust), "sma");
        assert_eq!(registry.resolve_call("sma", Lang::Java), "sma");
        assert_eq!(registry.resolve_call("sma", Lang::CSharp), "Sma");
        // `sma` declares no Private variant, but the suffix rule is uniform.
        assert_eq!(registry.resolve_call("sma_private", Lang::C), "TA_SMA_Private");
    }

    #[test]
    fn test_registry_does_not_include_non_dirs() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input");
        let registry = Registry::from_dir(&base);
        // enums.yaml is a file at the top level, not a directory
        assert!(!registry.contains("enums"));
    }
}
