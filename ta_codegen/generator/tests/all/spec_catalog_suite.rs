//! The flag catalog of the spec page `/spec/abstract/`, read off disk and held
//! to the C header, the generated ports and the corpus, with the flag types
//! `/spec/` names.
//!
//! The page is hand-written and claims to list every flag. Nothing else reads
//! it, so a flag added to the header, dropped by a port, or first set by a
//! function would leave it wrong with every other gate green.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use crate::common::{abstract_rows_of, all_indicators};

const PAGE: &str = "website/src/spec/abstract/README.md";
const NAMES_PAGE: &str = "website/src/spec/README.md";
const NAMES_HEADING: &str = "### Metadata flags {#flag-names}";
const UNUSED: &str = "No function sets it";
/// TypeScript and Go lack every flag Java and C# lack.
const ABSENT: &str = "Java, C#, TypeScript and Go have no member for it";
const TS_ABSENT: &str = "TypeScript and Go have no member for it";
/// TypeScript and Go, the newest ports, carry no deprecated flag either.
const DEPRECATED: &str = "Deprecated:";

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn read(rel: &str) -> String {
    std::fs::read_to_string(repo_root().join(rel)).unwrap_or_else(|e| panic!("cannot read {rel}: {e}"))
}

/// `0x0100_0000,` / `0x01000000;` / `0x01000000` to its value.
fn hex(token: &str) -> Option<u32> {
    let bare = token.trim().trim_end_matches([',', ';']).replace('_', "");
    u32::from_str_radix(bare.strip_prefix("0x")?, 16).ok()
}

/// `NAME = 0x...` members between `open` and the first `close` after it.
fn members(text: &str, open: &str, close: &str, what: &str) -> BTreeMap<String, u32> {
    let at = text.find(open).unwrap_or_else(|| panic!("{what}: no `{open}`"));
    let body = &text[at + open.len()..];
    let body = &body[..body.find(close).unwrap_or_else(|| panic!("{what}: no `{close}` after `{open}`"))];
    let (mut out, mut aliases) = (BTreeMap::new(), Vec::new());
    for line in body.lines().map(str::trim).filter(|l| !l.starts_with(['/', '*', '@'])) {
        let Some((name, value)) = line.split_once(" = ") else { continue };
        let name = name.rsplit(' ').next().unwrap();
        // C#'s empty word, which the page states in prose rather than in a row.
        if name == "None" && value.trim_end_matches(',') == "0" {
            continue;
        }
        let target = value.trim_end_matches([';', ',']);
        if target.chars().all(|c| c.is_ascii_uppercase() || c == '_') {
            aliases.push((name, target));
            continue;
        }
        let v = hex(value).unwrap_or_else(|| panic!("{what}: `{line}` is not `NAME = 0x...`"));
        out.insert(name.to_string(), v);
    }
    assert!(!out.is_empty(), "{what}: no member parsed");
    for (name, target) in aliases {
        assert!(out.contains_key(target), "{what}: `{name}` names `{target}`, which is not a member");
    }
    out
}

struct Family {
    c_prefix: &'static str,
    /// A longer prefix that names another family.
    except: Option<&'static str>,
    rust: &'static str,
    java: &'static str,
    csharp: &'static str,
    used: u32,
}

impl Family {
    fn owns(&self, name: &str) -> bool {
        name.starts_with(self.c_prefix) && self.except.is_none_or(|e| !name.starts_with(e))
    }
}

#[test]
fn the_spec_flag_catalog_is_complete() {
    let rows = abstract_rows_of(&all_indicators());
    let or = |f: &dyn Fn(&ta_codegen_lib::backends::abstract_rows::FuncRow) -> u32| rows.iter().fold(0, |a, r| a | f(r));
    let families = [
        Family {
            c_prefix: "TA_FUNC_FLG_",
            except: None,
            rust: "FuncFlags",
            java: "FuncFlags",
            csharp: "FuncFlags",
            used: or(&|r| r.flags),
        },
        Family {
            c_prefix: "TA_IN_PRICE_",
            except: None,
            rust: "InputFlags",
            java: "InputFlags",
            csharp: "InputFlags",
            used: or(&|r| r.inputs.iter().fold(0, |a, i| a | i.flags)),
        },
        Family {
            c_prefix: "TA_IN_",
            except: Some("TA_IN_PRICE_"),
            rust: "InputFlags",
            java: "InputFlags",
            csharp: "InputFlags",
            used: or(&|r| r.inputs.iter().fold(0, |a, i| a | i.signs)),
        },
        Family {
            c_prefix: "TA_OPTIN_",
            except: None,
            rust: "OptInputFlags",
            java: "OptInputFlags",
            csharp: "OptInputFlags",
            used: or(&|r| r.opt_inputs.iter().fold(0, |a, o| a | o.flags)),
        },
        Family {
            c_prefix: "TA_OUT_",
            except: None,
            rust: "OutputFlags",
            java: "OutputFlags",
            csharp: "OutputFlags",
            used: or(&|r| r.outputs.iter().fold(0, |a, o| a | o.flags)),
        },
        Family {
            c_prefix: "TA_CANDLE_FLG_",
            except: None,
            rust: "CandleSettingFlags",
            java: "CandleSettingFlags",
            csharp: "CandleSettingFlags",
            used: or(&|r| r.candle_settings),
        },
    ];

    let header = read("include/ta_abstract.h");
    let rust_src = read("ta_codegen/output/rust/library/src/abstract_api.rs");
    let ts_src = read("ta_codegen/output/ts/library/src/abstract/flags.ts");
    let csharp_src = read("ta_codegen/output/csharp/library/src/metadata/Vocabulary.g.cs");
    let go_src = read("ta_codegen/output/go/abstract/vocabulary.go");
    let page = read(PAGE);

    // `| `TA_X` | meaning |` on the catalog page; `| owner | `TA_X_` | type |` under the names page's flag heading.
    let cells_of = |line: &str| -> Vec<String> {
        line.trim().trim_matches('|').split(" | ").map(|c| c.trim().to_string()).collect()
    };
    let mut catalog: BTreeMap<String, String> = BTreeMap::new();
    for line in page.lines().filter(|l| l.starts_with("| `TA_")) {
        let cells = cells_of(line);
        assert_eq!(cells.len(), 2, "{PAGE}: a catalog row is a flag and its meaning: {line}");
        let name = cells[0].trim_matches('`').to_string();
        assert!(catalog.insert(name.clone(), cells[1].clone()).is_none(), "{PAGE}: `{name}` has two rows");
    }
    let names_page = read(NAMES_PAGE);
    let section = names_page
        .split_once(NAMES_HEADING)
        .unwrap_or_else(|| panic!("{NAMES_PAGE}: no `{NAMES_HEADING}`"))
        .1;
    let section = &section[..section.find("\n#").unwrap_or(section.len())];
    let mut types: Vec<(String, String)> = section
        .lines()
        .map(cells_of)
        .filter(|cells| cells.len() == 3 && cells[1].starts_with("`TA_"))
        .map(|cells| (cells[1].trim_matches('`').to_string(), cells[2].trim_matches('`').to_string()))
        .collect();
    types.sort();
    // One row per flag type, under the shortest C prefix of the families it holds.
    let mut defined: Vec<(String, String)> = Vec::new();
    for f in &families {
        assert!(f.rust == f.java && f.java == f.csharp, "{NAMES_PAGE} gives every port one column");
        let shortest = families
            .iter()
            .filter(|g| g.rust == f.rust)
            .map(|g| g.c_prefix)
            .min_by_key(|p| p.len())
            .unwrap();
        let row = (shortest.trim_end_matches(|c| c != '_').to_string(), f.rust.to_string());
        if !defined.contains(&row) {
            defined.push(row);
        }
    }
    defined.sort();
    assert_eq!(types, defined, "{NAMES_PAGE}: the flag type rows are not the families the ports define");

    // These families and no other, or "every flag" stops being true unseen.
    for line in header.lines() {
        let mut it = line.split_whitespace();
        if let (Some("#define"), Some(name), Some(_value)) = (it.next(), it.next(), it.next()) {
            assert!(
                families.iter().any(|f| f.owns(name)),
                "include/ta_abstract.h: `{name}` belongs to no flag family this test reads"
            );
        }
    }
    let java_dir = repo_root().join("ta_codegen/output/java/library/src/main/java/io/github/talib/metadata");
    let java_flag_files = std::fs::read_dir(&java_dir)
        .unwrap_or_else(|e| panic!("{}: {e}", java_dir.display()))
        .filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().ends_with("Flags.java"))
        .count();
    let rust_types = families.iter().map(|f| f.rust).collect::<BTreeSet<_>>().len();
    // C# and Go also keep PriceComponents, read against InputFlags below.
    let csharp_types = families.iter().map(|f| f.csharp).collect::<BTreeSet<_>>().len() + 1;
    assert_eq!(rust_src.matches("\nflag_newtype!(").count(), rust_types, "a Rust flag family this test does not read");
    assert_eq!(csharp_src.matches("[Flags]").count(), csharp_types, "a C# flag family this test does not read");
    assert_eq!(java_flag_files, rust_types, "a Java flag family this test does not read");
    let ts_families = ts_src.lines().filter(|l| l.starts_with("export const ") && l.contains("Flags = Object.freeze({")).count();
    assert_eq!(ts_families, rust_types, "a TypeScript flag family this test does not read");
    let go_families = go_src.lines().filter(|l| l.starts_with("type ") && l.ends_with(" uint32")).count();
    assert_eq!(go_families, csharp_types, "a Go flag family this test does not read");

    // Each family's own C defines, and the defines of every family sharing a
    // port type with it: a member carrying none of the latter is a stray.
    let defines = |fam: &Family| -> BTreeMap<String, u32> {
        let mut c = BTreeMap::new();
        for line in header.lines() {
            let mut it = line.split_whitespace();
            if it.next() != Some("#define") {
                continue;
            }
            let (Some(name), Some(value)) = (it.next(), it.next()) else { continue };
            let alias = value.starts_with(fam.c_prefix) && it.next().is_none_or(|t| t.starts_with("/*"));
            if fam.owns(name) && !alias {
                c.insert(name.to_string(), hex(value).unwrap_or_else(|| panic!("{name}: not a hex literal")));
            }
        }
        c
    };
    let shared = |pick: &dyn Fn(&Family) -> &'static str, ty: &str| -> BTreeSet<u32> {
        families.iter().filter(|f| pick(f) == ty).flat_map(|f| defines(f).into_values()).collect()
    };

    let (mut checked, mut marked, mut absent) = (0, 0, 0);
    let (mut components_checked, mut signs_named) = (false, false);
    for fam in &families {
        let c = defines(fam);
        assert!(!c.is_empty(), "no {}* define in the header", fam.c_prefix);
        let own: BTreeSet<u32> = c.values().copied().collect();
        let rust_shared = shared(&|f| f.rust, fam.rust);

        let listed: BTreeSet<&String> = catalog.keys().filter(|k| fam.owns(k)).collect();
        assert_eq!(
            listed,
            c.keys().collect::<BTreeSet<_>>(),
            "{PAGE}: the {}* rows are not the header's {}* defines",
            fam.c_prefix,
            fam.c_prefix
        );

        let ports = [
            (
                "Rust",
                fam.rust,
                members(&rust_src, &format!("\n    {} {{\n", fam.rust), "});", fam.rust),
                rust_shared.clone(),
            ),
            (
                "Java",
                fam.java,
                members(
                    &read(&format!(
                        "ta_codegen/output/java/library/src/main/java/io/github/talib/metadata/{}.java",
                        fam.java
                    )),
                    "public final class",
                    "\n}",
                    fam.java,
                ),
                shared(&|f| f.java, fam.java),
            ),
            (
                "C#",
                fam.csharp,
                members(&csharp_src, &format!("public enum {} : uint", fam.csharp), "\n}", fam.csharp),
                shared(&|f| f.csharp, fam.csharp),
            ),
        ];

        // `NAME: 0x...,` members of `export const <family> = Object.freeze({ ... } as const);`.
        let ts: BTreeMap<String, u32> = {
            let open = format!("export const {} = Object.freeze({{\n", fam.rust);
            let at = ts_src.find(&open).unwrap_or_else(|| panic!("flags.ts: no `{}`", open.trim()));
            let body = &ts_src[at + open.len()..];
            let body = &body[..body.find("} as const);").expect("flags.ts: an unclosed family")];
            body.lines()
                .map(str::trim)
                .filter(|l| !l.starts_with("/*") && !l.is_empty())
                .map(|l| {
                    let (name, value) = l.split_once(": ").unwrap_or_else(|| panic!("flags.ts: `{l}`"));
                    (name.to_string(), hex(value).unwrap_or_else(|| panic!("flags.ts: `{l}` is not `NAME: 0x...`")))
                })
                .collect()
        };
        let ts_all: BTreeSet<u32> = ts.values().copied().collect();
        let ts_values: BTreeSet<u32> = ts_all.intersection(&own).copied().collect();

        // Go, the newest port with TypeScript, carries exactly TypeScript's flags,
        // as `\tName <family> = 0x...` constants of package abstract.
        let go = go_constants(&go_src, fam.csharp);
        let go_all: BTreeSet<u32> = go.iter().copied().collect();
        assert_eq!(go_all.len(), go.len(), "Go {}: two constants carry one value", fam.csharp);
        let csharp_shared = shared(&|f| f.csharp, fam.csharp);
        assert!(go_all.is_subset(&csharp_shared), "Go {} constants that carry no {}* value", fam.csharp, fam.c_prefix);
        let go_values: BTreeSet<u32> = go_all.intersection(&own).copied().collect();
        assert_eq!(go_values, ts_values, "Go {} and TypeScript {} carry different flags", fam.csharp, fam.rust);
        assert_eq!(ts_all.len(), ts.len(), "TypeScript {}: two members carry one value", fam.rust);
        let stray: Vec<&String> = ts.iter().filter(|(_, v)| !rust_shared.contains(v)).map(|(m, _)| m).collect();
        assert!(stray.is_empty(), "TypeScript {} members that carry no {}* value: {stray:?}", fam.rust, fam.c_prefix);
        for (c_name, c_value) in &c {
            let row = &catalog[c_name];
            let says_absent = row.contains(ABSENT) || row.contains(TS_ABSENT);
            assert_eq!(
                !ts_values.contains(c_value),
                says_absent,
                "TypeScript {}: `{c_name}` must be absent exactly when {PAGE} says \"{ABSENT}\" or \"{TS_ABSENT}\"",
                fam.rust
            );
            assert!(!row.starts_with(DEPRECATED) || says_absent, "{PAGE}: deprecated `{c_name}` must say TypeScript lacks it");
        }

        // A port's members are C's flags by value, one member per flag; only
        // Java and C# may lack one, together, and the catalog row says so.
        let mut lacking: Vec<BTreeSet<&String>> = Vec::new();
        for (lang, ty, port, siblings) in &ports {
            let values: BTreeSet<u32> = port.values().copied().collect();
            assert_eq!(values.len(), port.len(), "{lang} {ty}: two members carry one value");
            let stray: Vec<&String> = port.iter().filter(|(_, v)| !siblings.contains(v)).map(|(m, _)| m).collect();
            assert!(stray.is_empty(), "{lang} {ty} members that carry no {}* value: {stray:?}", fam.c_prefix);
            lacking.push(c.iter().filter(|(_, v)| !values.contains(v)).map(|(n, _)| n).collect());
        }
        assert!(lacking[0].is_empty(), "Rust {} lacks {:?}", fam.rust, lacking[0]);
        assert_eq!(lacking[1], lacking[2], "Java and C# lack different {}* flags", fam.c_prefix);

        // PriceComponents, which C# and Go keep beside InputFlags, carries
        // exactly InputFlags' price bits.
        if fam.c_prefix == "TA_IN_PRICE_" {
            let price = |values: BTreeSet<u32>| -> BTreeSet<u32> { values.intersection(&own).copied().collect() };
            let csharp_flags = price(ports[2].2.values().copied().collect());
            let csharp_components = members(&csharp_src, "public enum PriceComponents : uint", "\n}", "PriceComponents");
            let csharp_components_values: BTreeSet<u32> = csharp_components.values().copied().collect();
            assert_eq!(csharp_components_values.len(), csharp_components.len(), "C# PriceComponents: two members carry one value");
            assert_eq!(csharp_components_values, csharp_flags, "C# PriceComponents and InputFlags carry different price flags");
            let go_components = go_constants(&go_src, "PriceComponents");
            let go_components_values: BTreeSet<u32> = go_components.iter().copied().collect();
            assert_eq!(go_components_values.len(), go_components.len(), "Go PriceComponents: two constants carry one value");
            assert_eq!(go_components_values, go_values, "Go PriceComponents and InputFlags carry different price flags");
            assert!(!go_values.is_empty() && go_values == csharp_flags, "Go and C# InputFlags carry different price flags");
            components_checked = true;
        }
        // The sign words are one word in every port, so each member is held to its
        // C define by name: a value-set compare cannot see two members swapped.
        if fam.c_prefix == "TA_IN_" {
            let go_named = go_members(&go_src, fam.csharp);
            for word in ["POSITIVE", "NEGATIVE", "ZERO"] {
                let c_name = format!("TA_IN_{word}");
                let value = *c.get(&c_name).unwrap_or_else(|| panic!("include/ta_abstract.h: no `{c_name}`"));
                let pascal = format!("{}{}", &word[..1], word[1..].to_lowercase());
                let go_name = format!("In{pascal}");
                let named = [
                    ("Rust", &ports[0].2, word),
                    ("Java", &ports[1].2, word),
                    ("C#", &ports[2].2, pascal.as_str()),
                    ("TypeScript", &ts, word),
                    ("Go", &go_named, go_name.as_str()),
                ];
                for (lang, port, member) in named {
                    assert_eq!(port.get(member), Some(&value), "{lang} {}::{member} must carry {c_name} ({value:#x})", fam.rust);
                }
            }
            signs_named = true;
        }
        for c_name in c.keys() {
            assert_eq!(
                catalog[c_name].contains(ABSENT),
                lacking[1].contains(c_name),
                "{PAGE}: `{c_name}` must say \"{ABSENT}\" exactly when Java and C# lack it"
            );
            absent += usize::from(lacking[1].contains(c_name));
        }

        for (c_name, c_value) in &c {
            let unused = fam.used & c_value == 0;
            assert_eq!(
                catalog[c_name].contains(UNUSED),
                unused,
                "{PAGE}: `{c_name}` must say \"{UNUSED}\" exactly when no function carries it"
            );
            marked += usize::from(unused);
            checked += 1;
        }
    }
    assert_eq!(checked, catalog.len(), "{PAGE}: a catalog row belongs to no flag family");
    assert!(checked >= 30 && marked > 0 && marked < checked, "checked {checked} flags, {marked} of them unused");
    assert!(absent > 0 && absent < checked, "{absent} of {checked} flags absent from Java and C#");
    assert!(components_checked, "no family read PriceComponents");
    assert!(signs_named, "no family held the TA_IN_ sign members by name");
}

/// The `\tName <ty> = 0x...` constants of Go's package abstract, in source order.
fn go_named_constants(go_src: &str, ty: &str) -> Vec<(String, u32)> {
    let suffix = format!(" {ty} = ");
    go_src
        .lines()
        .filter_map(|l| l.strip_prefix('\t').and_then(|l| l.split_once(&suffix)))
        .map(|(name, value)| {
            (name.to_string(), hex(value).unwrap_or_else(|| panic!("vocabulary.go: `{name}` is not `0x...`")))
        })
        .collect()
}

fn go_constants(go_src: &str, ty: &str) -> Vec<u32> {
    go_named_constants(go_src, ty).into_iter().map(|(_, v)| v).collect()
}

fn go_members(go_src: &str, ty: &str) -> BTreeMap<String, u32> {
    go_named_constants(go_src, ty).into_iter().collect()
}
