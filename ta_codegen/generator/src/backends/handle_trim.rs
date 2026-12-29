//! Drops the handle fields nothing reads once the stream is open, and the
//! `Core` a handle holds only to call its own step on.
//!
//! The backends declare every parameter and every value an open leaves behind;
//! what a step reads is known only once its text is written, so this pass reads
//! the text. A field read anywhere but in the lines that fill it stays.

use regex::{Captures, Regex};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::ops::Range;

/// Compiled once: compiling costs more than searching a section does.
fn re(pattern: &str) -> Regex {
    thread_local!(static MADE: RefCell<HashMap<String, Regex>> = RefCell::default());
    MADE.with_borrow_mut(|made| made.entry(pattern.to_string()).or_insert_with(|| Regex::new(pattern).expect("a fixed pattern")).clone())
}

/// How a language spells a handle.
pub struct Spelling {
    /// The start of a handle's declaration; group 1 is its class.
    class: &'static str,
    class_end: &'static str,
    /// A field's line; group 1 is its name.
    field: &'static str,
    /// The end of a statement.
    end: &'static str,
    /// Whether a method may name a field without its handle.
    bare: bool,
}

pub const JAVA: Spelling = Spelling {
    class: r"(?m)^   (?:public |private )?static final class (\w+) \{\n",
    class_end: "\n   }\n",
    field: r"(?m)^      private [\w\[\]]+ (\w+)(?: = [^;\n]+)?;\n",
    end: ";",
    bare: true,
};
pub const CSHARP: Spelling = Spelling {
    class: r"(?m)^   (?:public|internal) sealed class (\w+)\n   \{\n",
    class_end: "\n   }\n",
    field: r"(?m)^      internal [\w\[\]?]+ (\w+)(?: = [^;\n]+)?;\n",
    end: ";",
    bare: true,
};
pub const GO: Spelling = Spelling {
    class: r"(?m)^type (\w+) struct \{\n",
    class_end: "\n}\n",
    field: r"(?m)^\t(\w+) +[^\n/]+\n",
    end: "",
    bare: false,
};
const TS: Spelling = Spelling {
    class: r"(?m)^export class (\w+Stream) \{\n",
    class_end: "\n}\n",
    field: r"(?m)(?:^ +\n)+^  (\w+)!?: [^\n]+;\n",
    end: ";",
    bare: false,
};

/// The classes `text` declares, each with the range of its body.
fn classes(text: &str, s: &Spelling) -> Vec<(String, Range<usize>)> {
    re(s.class)
        .captures_iter(text)
        .map(|c| {
            let at = c.get(0).expect("a match").end();
            let end = at - 1 + text[at - 1..].find(s.class_end).unwrap_or_else(|| panic!("{}: a handle without an end", &c[1])) + 1;
            (c[1].to_string(), at..end)
        })
        .collect()
}

/// `text` with its comments blanked, every byte still in its place.
fn without_comments(text: &str) -> String {
    re(r"(?s)/\*.*?\*/|//[^\n]*").replace_all(text, |c: &Captures| c[0].bytes().map(|b| if b == b'\n' { '\n' } else { ' ' }).collect::<String>()).into_owned()
}

/// How often `pattern`'s group 1 names each name in `text`.
fn tally<'t>(pattern: &Regex, text: &'t str) -> HashMap<&'t str, usize> {
    let mut n = HashMap::new();
    for c in pattern.captures_iter(text) {
        *n.entry(c.get(1).expect("a name").as_str()).or_default() += 1;
    }
    n
}

/// Section `text` without the fields no line reads. A line that only fills one,
/// a store of a value whose computing has no effect of its own, is no read.
#[must_use]
pub fn unread(text: &str, s: &Spelling) -> String {
    let field = re(s.field);
    let member = re(r"\.([A-Za-z_]\w*)");
    let bare = re(r"(?:^|[^.\w])([A-Za-z_]\w*)");
    let fill = re(&format!(r"(?m)^[ \t]*(?:sp|this|c)\.(\w+) = (?:[^=;(\n][^;(\n]*|\((?:int|double)\)\w+|new \w+\[[^;(\n]*\]|new \w+\([^;(\n]*\)|this\.\w+\.slice\(\)){}\n", s.end));
    let effect = re(r"\+\+|--| = .* (?:[-+*/%&|^]|<<|>>)?= ");

    // Go has no statement under a condition without braces.
    let whole = |before: &str| s.end.is_empty() || before.trim_end().ends_with([';', '{', '}', ':']);

    let mut o = text.to_string();
    loop {
        let code = without_comments(&o);
        let bodies: Vec<_> = classes(&code, s).into_iter().map(|(_, body)| body).collect();
        let fills: Vec<(Range<usize>, &str)> = fill
            .captures_iter(&code)
            .map(|c| (c.get(0).expect("a match").range(), c.get(1).expect("a name").as_str()))
            .filter(|(at, _)| !effect.is_match(&code[at.clone()]) && whole(&code[..at.start]))
            .collect();
        let mut reads = tally(&member, &code);
        for (at, name) in &fills {
            *reads.get_mut(name).expect("the fill names it") -= tally(&member, &code[at.clone()])[name];
        }

        let mut gone: Vec<Range<usize>> = Vec::new();
        let (mut dropped, mut kept) = (HashSet::new(), HashSet::new());
        for body in &bodies {
            let own = &code[body.clone()];
            let declared = tally(&field, own);
            let named = if s.bare { tally(&bare, own) } else { HashMap::new() };
            for c in field.captures_iter(own) {
                let name = c.get(1).expect("a name").as_str();
                // Go's blank field is there for its room.
                if name == "_" || reads.get(name).is_some_and(|&n| n > 0) || named.get(name).is_some_and(|&n| n > declared[name]) {
                    kept.insert(name);
                } else {
                    dropped.insert(name);
                    let line = c.get(0).expect("a match").range();
                    gone.push(body.start + line.start..body.start + line.end);
                }
            }
        }
        if gone.is_empty() {
            return o;
        }
        gone.extend(fills.into_iter().filter(|(_, name)| dropped.contains(name) && !kept.contains(name)).map(|(at, _)| at));
        gone.sort_by_key(|at| std::cmp::Reverse(at.start));
        for at in gone {
            o.replace_range(at, "");
        }
    }
}

/// Java's or C#'s section `text` with its steps static, so that no handle keeps
/// the `Core` it was opened on.
#[must_use]
pub fn without_core(text: &str) -> String {
    let o = re(r"\bcore\.(\w+(?:StepImpl(?:Rest)?|PeekHead|PeekArm\w+))\(").replace_all(text, "Core.${1}(");
    let o = re(r"(?m)^(   (?:private|internal)) ([\w.]+ \w+(?:StepImpl(?:Rest)?|PeekHead|PeekArm\w+)\()").replace_all(&o, "${1} static ${2}");
    let o = re(r"(\w+Stream)\( Core core \) \{ this\.core = core; \}").replace_all(&o, "${1}() { }");
    let o = re(r"= new (\w+Stream)\(this\)").replace_all(&o, "= new ${1}()");
    let o = re(r"(?m)^ +(?:private Core core|internal Core core|this\.core = other\.core);\n").replace_all(&o, "");
    let o = re(r"recursively; the\n +(?:\*|///) [^\n]*Core[^\n]* reference is shared, [^.]+\.\n").replace_all(&o, "recursively.\n");
    let left = re(r"\bcore\.\w|\.core\b").find(&o).map(|m| o[..m.end()].lines().last().unwrap_or_default().to_string());
    assert!(left.is_none(), "a handle still reads its Core: {left:?}");
    o.into_owned()
}

/// TypeScript's section `text` with `core` handed to the openers that read it, and
/// kept by a handle only where a step or a peek reads it.
#[must_use]
pub fn ts(text: &str) -> String {
    const LOCAL: &str = "  const core = sp.core;\n";
    let mut o = text.to_string();
    if !without_comments(&o).replace(LOCAL, "").contains("sp.core") {
        let head = re(r"(?m)^function (\w+)\(\n  sp: \w+,\n((?:  \w+: [^\n]+,\n)*)\): RetCode \{\n  const core = sp\.core;\n");
        let openers: Vec<String> = head.captures_iter(&o).map(|c| c[1].to_string()).collect();
        o = head.replace_all(&o, |c: &Captures| c[0].replacen(",\n", ",\n  core: Core,\n", 1).replace(LOCAL, "")).into_owned();
        for opener in &openers {
            o = re(&format!(r"\b{opener}\((\w+), ")).replace_all(&o, format!("{opener}(${{1}}, core, ")).into_owned();
        }
        o = o.replace("  /** @internal */\n  core: Core;\n", "");
        o = o.replace("  private constructor(core: Core) {\n    this.core = core;\n  }\n", "  private constructor() {}\n");
        o = re(r"static of\(core: Core\): (\w+) \{\n    return new \w+\(core\);").replace_all(&o, "static of(): ${1} {\n    return new ${1}();").into_owned();
        o = re(r"= new (\w+Stream)\(this\.core\);").replace_all(&o, "= new ${1}();").into_owned();
        o = re(r"\b(\w+Stream)\.of\(core\)").replace_all(&o, "${1}.of()").into_owned();
        o = re(r"sub-streams cloned; the `Core` is shared\.\n").replace_all(&o, "sub-streams cloned.\n").into_owned();
        assert!(!re(r"\b(?:sp|this|c)\.core\b").is_match(&o), "a handle still reads its Core");
    }
    unread(&o, &TS)
}

/// Java's section `text` with the integers an open fixes and a step or peek reads
/// as a double held as one. C2 converts with an instruction that waits for the
/// old value of its target register, which can chain a call to the one before it.
///
/// A handle that grows costs a caller who walks many: a step that walks its window
/// each bar hides the conversion and stays as it is, the integer goes where only
/// products still read it, and where the double alone would take a handle past a
/// cache line, an `int` holds its high word, exact below 2^21.
#[must_use]
pub fn java_doubles(text: &str) -> String {
    let code = without_comments(text);
    let mut doubles: HashSet<&str> = tally(&re(r"\bdouble(?:\[\])? (\w+)"), &code).into_keys().collect();
    for (name, _) in tally(&re(r"\bint (\w+)"), &code) {
        doubles.remove(name);
    }
    let opens: Vec<Range<usize>> = re(r"(?m)^   private RetCode \w+Open(?:Impl|SinkFrame)\(")
        .find_iter(&code)
        .map(|m| m.start()..m.start() + code[m.start()..].find("\n   }\n").expect("the open's end"))
        .collect();
    let steps = re(r"(?ms)^   private static void \w+StepImpl\(.*?^   \}\n");
    let opening = |at: usize| opens.iter().any(|o| o.contains(&at));
    let mut o = text.to_string();
    let peek = re(r"(?ms)^      public [\w.]+ peek\(.*?^      \}\n");
    let mut added = Vec::new();
    for c in re(r"(?m)^      private int (\w+);\n").captures_iter(&code) {
        let x = &c[1];
        let stepped = re(&format!(r"\bsp\.{x} (?:[-+*/%&|^]|<<|>>)= |\.{x}(?:\+\+|--)|(?:\+\+|--)\w+\.{x}\b")).is_match(&code);
        let fixed = !stepped && re(&format!(r"\bsp\.{x} = ")).find_iter(&code).all(|m| opening(m.start()));
        let walked = re(&format!(r"(?m)^      (?:for|while)\([^\n]*\bsp\.{x}\b"));
        if steps.find_iter(&code).any(|step| walked.is_match(step.as_str())) {
            continue;
        }
        let taken = re(&format!(r"\bdouble {x}(?:Less1)?Real\b")).is_match(&code);
        if !fixed || taken || code.matches(&format!("private int {x};")).count() != 1 {
            continue;
        }
        for (field, value, read) in [
            (format!("{x}Real"), "${2}", format!(r"\(double\)sp\.{x}\b")),
            (format!("{x}Less1Real"), "${2} - 1", format!(r"\(double\)\(sp\.{x} - 1\)")),
            (format!("{x}Real"), "${2}", format!(r"(?P<before>\b(?P<l>\w+) [*/] )sp\.{x}\b")),
            (format!("{x}Real"), "${2}", format!(r"(?P<before>[(=] ?)sp\.{x}(?P<after> \* (?:sp\.)?(?P<r>\w+))\b")),
        ] {
            let mut n = 0;
            // A peek that tests the integer has it at hand: the double is one more load.
            let tested = re(&format!(r"\bsp\.{x} [!=]= "));
            let peeks: Vec<Range<usize>> = peek.find_iter(&o).filter(|p| tested.is_match(p.as_str())).map(|p| p.range()).collect();
            let next = re(&read)
                .replace_all(&o, |m: &Captures| {
                    if peeks.iter().any(|p| p.contains(&m.get(0).expect("a match").start())) {
                        return m[0].to_string();
                    }
                    let part = |k: &str| m.name(k).map_or("", |g| g.as_str());
                    if [part("l"), part("r")].iter().any(|v| !v.is_empty() && !doubles.contains(v)) {
                        return m[0].to_string();
                    }
                    n += 1;
                    format!("{}sp.{field}{}", part("before"), part("after"))
                })
                .into_owned();
            if n == 0 {
                continue;
            }
            o = next;
            if !o.contains(&format!("private double {field};")) {
                o = re(&format!(r"(?m)^      private int {x};\n")).replace(&o, format!("${{0}}      private double {field};\n")).into_owned();
                o = re(&format!(r"(?m)^( +)this\.{x} = other\.{x};\n")).replace(&o, format!("${{0}}${{1}}this.{field} = other.{field};\n")).into_owned();
                o = re(&format!(r"(?m)^( +)sp\.{x} = ([\w.()]+);\n")).replace_all(&o, format!("${{0}}${{1}}sp.{field} = {value};\n")).into_owned();
                let count = |n: &str| o.matches(&format!(".{n} = ")).count();
                assert_eq!(count(x), count(&field), "{x}: a path opens a handle without {field}");
                added.push(field);
            }
        }
        if added.contains(&format!("{x}Real")) {
            o = read_as_double(&o, x);
        }
    }
    let mut o = unread(&o, &JAVA);
    // A parameter stays below 2^21; another integer may not.
    for field in added.iter().filter(|f| f.starts_with("optIn")) {
        let as_int = o.replace(&format!("private double {field};"), &format!("private int {field};"));
        if java_handle_bytes(&o) > 64 && java_handle_bytes(&as_int) <= 64 {
            let high = format!("{}High", field.trim_end_matches("Real"));
            o = as_int.replace(&format!("private int {field};"), &format!("private int {high};"));
            o = o.replace(&format!("this.{field} = other.{field};"), &format!("this.{high} = other.{high};"));
            o = re(&format!(r"\bsp\.{field} = ([^;]+);")).replace_all(&o, format!("sp.{high} = (int)(Double.doubleToRawLongBits(${{1}}) >>> 32);")).into_owned();
            o = re(&format!(r"\bsp\.{field}\b")).replace_all(&o, format!("Double.longBitsToDouble((long)sp.{high} << 32)")).into_owned();
            assert!(!re(&format!(r"\b{field}\b")).is_match(&o), "{field}: a line the high word does not cover");
        }
    }
    o
}

/// `text` with the integer `x` read from its double, or `text` itself where more
/// than a product with a number reads it: C2 tests a double for equality with two
/// branches.
fn read_as_double(text: &str, x: &str) -> String {
    let product = re(&format!(r"(= \d+ \* )sp\.{x};"));
    let o = product.replace_all(text, format!("${{1}}(int)sp.{x}Real;")).into_owned();
    let code = without_comments(&o);
    let left = re(&format!(r"\b(?:sp|this)\.{x}\b")).find_iter(&code).count();
    let fills = re(&format!(r"\b(?:sp|this)\.{x} = ")).find_iter(&code).count();
    if left == fills { o } else { text.to_string() }
}

/// The bytes HotSpot gives the handle `text` declares, with compressed class
/// and object pointers.
fn java_handle_bytes(text: &str) -> usize {
    let code = without_comments(text);
    let Some((_, body)) = classes(&code, &JAVA).into_iter().next() else { return 0 };
    let kinds = re(r"(?m)^      private ([\w\[\].]+) \w+;\n");
    let (wide, narrow): (Vec<_>, Vec<_>) = kinds.captures_iter(&code[body]).map(|c| c[1].to_string()).partition(|k| k == "double" || k == "long");
    (12 + 4 * narrow.len()).next_multiple_of(8) + 8 * wide.len()
}

/// `text` with the bar counts of its handles in 32 bits: no count passes
/// `IndexMax`, and Update adds and compares them without a conversion.
fn go_counts(text: &str) -> String {
    let field = re(r"(?m)^\t(\w+)( +)int$");
    let mut counts = HashSet::new();
    let o = re(r"(?m)^type \w+Stream struct \{\n(?:[^}\n][^\n]*\n)*\}\n").replace_all(text, |c: &Captures| {
        counts.extend(field.captures_iter(&c[0]).map(|f| f[1].to_string()));
        field.replace_all(&c[0], "\t${1}${2}int32").into_owned()
    });
    let o = re(r"(?m)^(\t+\w+\.(\w+)) = (.+)$").replace_all(&o, |c: &Captures| {
        if !counts.contains(&c[2]) {
            return c[0].to_string();
        }
        let v = re(r"\bint\(").replace_all(&c[3], "int32(");
        let v = re(r"\blen\(\w+\)|^\*?out(?:BegIdx|NBElement)$|\br\.(?:BegIdx|NBElement)\b").replace_all(&v, "int32(${0})");
        format!("{} = {v}", &c[1])
    });
    let o = re(r"OutRange\{BegIdx: (\w+\.outRangeBegIdx), NBElement: (\w+\.outRangeCount)\}").replace_all(&o, "OutRange{BegIdx: int(${1}), NBElement: int(${2})}");
    let o = re(r"(?m)^(func \w+(?:Bank|Tape)Event\(.*\)) int \{$").replace_all(&o, "${1} int32 {");
    o.replace("\tnext := IntegerMax\n", "\tnext := int32(IntegerMax)\n")
}

/// Go's section `text` with `core` dropped where nothing reads it, and its
/// handles' holes filled and fields aligned again.
#[must_use]
pub fn go(text: &str) -> String {
    let mut o = text.to_string();
    if !re(r"\.core\b").is_match(&o) {
        o = re(r"(?m)^\tcore +\*Core\n").replace_all(&o, "").into_owned();
        o = re(r"(&\w+)\{core: c\}").replace_all(&o, "${1}{}").into_owned();
    }
    let o = go_counts(&unread(&o, &GO));
    re(r"(?m)^type \w+ struct \{\n((?:\t[^\n]*\n)*)\}\n")
        .replace_all(&o, |c: &Captures| {
            let fields: Option<Vec<(String, String)>> = c[1].lines().map(|l| l.trim().split_once(' ').map(|(n, t)| (n.to_string(), t.trim().to_string()))).collect();
            let Some(fields) = fields.filter(|_| !c[1].contains("//")) else { return c[0].to_string() };
            let handle = c[0].split(' ').nth(1).expect("a type's name");
            let bar = re(&format!(r"(?ms)^func (?:\(sp \*{handle}\) (?:Update|Peek)|\w+(?:StepTape|PeekTape|StepImpl)\(sp \*{handle}\b).*?^\}}\n"));
            let hot: Vec<String> = bar.find_iter(&o).map(|m| super::int_order::outside_loops(m.as_str())).collect();
            let hot: Vec<&str> = hot.iter().map(String::as_str).collect();
            let mut fields = super::int_order::paired(&fields, &|t| t == "int32", &|t| t.ends_with("float64") && !t.starts_with("[]"), &hot);
            super::int_order::unsplit(&mut fields, &hot);
            c[0].replace(&c[1], &format!("\t{}\n", super::go_stream::struct_lines(&fields).join("\n\t")))
        })
        .into_owned()
}

/// Rust's section `text` with each buffer a handle keeps held as a boxed slice:
/// it never grows, so a `Vec`'s capacity is a word nothing reads.
#[must_use]
pub fn rust(text: &str) -> String {
    let buffer = re(r"(?m)^    (\w+): Vec<(f64|i32)>,$");
    let mut names = std::collections::BTreeSet::new();
    let o = re(r"(?m)^(?:pub )?struct \w+ \{\n(?:[^}\n][^\n]*\n)*\}\n").replace_all(text, |c: &Captures| {
        names.extend(buffer.captures_iter(&c[0]).map(|f| f[1].to_string()));
        buffer.replace_all(&c[0], "    ${1}: Box<[${2}]>,").into_owned()
    });
    // A handle's literal, over lines or on one.
    let o = re(r"(?m)^( +let (?:mut )?state = \w+ \{)( [^\n]* \};\n|\n(?: [^\n]*\n)*? +\};\n)").replace_all(&o, |c: &Captures| {
        let mut body = c[2].to_string();
        for name in &names {
            let given = re(&format!(r"(^|[ \n]){name}: ([^,\n]+),"));
            body = if given.is_match(&body) {
                given.replace(&body, |g: &Captures| if &g[2] == "Vec::new()" { format!("{}{name}: Box::default(),", &g[1]) } else { format!("{}{name}: {}.into_boxed_slice(),", &g[1], &g[2]) }).into_owned()
            } else {
                re(&format!(r"([ \n]){name},")).replace(&body, format!("${{1}}{name}: {name}.into_boxed_slice(),")).into_owned()
            };
        }
        format!("{}{body}", &c[1])
    });
    rust_counts(&re(r"(?m)^( +self\.state\.\w+) = Vec::new\(\);$").replace_all(&o, "${1} = Box::default();"))
}

/// `text` with the counts and ring positions of its handles in 32 bits, as C
/// holds them in an `int`. A step computes in `usize`, so a value widens where it
/// is read and narrows where it is stored.
fn rust_counts(text: &str) -> String {
    let field = re(r"(?m)^    (\w+): usize,$");
    let (mut counts, mut others) = (HashSet::new(), HashSet::new());
    let o = re(r"(?m)^(?:pub )?struct \w+(?:Stream|State|Scalars) \{\n(?:[^}\n][^\n]*\n)*\}\n").replace_all(text, |c: &Captures| {
        counts.extend(field.captures_iter(&c[0]).map(|f| f[1].to_string()));
        others.extend(re(r"(?m)^    (\w+): (?:i32|u64|f64),$").captures_iter(&c[0]).map(|f| f[1].to_string()));
        field.replace_all(&c[0], "    ${1}: u32,").replace("    out: OutRange,\n", "    out: HeldRange,\n")
    });
    assert!(counts.is_disjoint(&others), "a name with two types");
    let is_count = |c: &str| counts.contains(c);

    // The bookkeeping of the bars counted stays in 32 bits.
    let o = o.replace("return self.out;", "return self.out.range();");
    let o = re(r"(?m)^( +)self\.out$").replace_all(&o, "${1}self.out.range()");
    let o = re(r"\bout: OutRange \{ beg_idx: ([^,\n]+), count: ([^}\n]+) \}").replace_all(&o, "out: HeldRange::new(${1}, ${2})");
    let o = re(r"\b(\w+\.out) = OutRange \{ beg_idx: ([^,\n]+), count: ([^}\n]+) \};").replace_all(&o, "${1} = HeldRange::new(${2}, ${3});");
    let o = o.replace("Stream { state, out, next_event: 0 }", "Stream { state, out: HeldRange::new(out.beg_idx, out.count), next_event: 0 }");
    let o = re(r"Stream \{ state, out: (\w+) \}").replace_all(&o, "Stream { state, out: HeldRange::new(${1}.beg_idx, ${1}.count) }");
    let o = o.replace(", self.out.count,", ", self.out.count as usize,");
    let o = re(r"(?m)^.*(?:\bself\.out\..*Core::INDEX_MAX|Core::INDEX_MAX.*\bself\.out\.).*$").replace_all(&o, |c: &Captures| c[0].replace("Core::INDEX_MAX", "(Core::INDEX_MAX as u32)"));

    let member = re(r"\b(?:sp|(?:self\.)?state)\.(\w+)\b");
    let literal_test = re(r"^ (?:[=!<>]=|<|>) \d+\b");
    let compound = re(r"^ (?:[-+*/%&|^]|<<|>>)= ");
    let widen = |v: &str| {
        if v.contains("self.out.") || v.starts_with("        self.state.") {
            return v.to_string();
        }
        member
            .replace_all(v, |c: &Captures| {
                let at = c.get(0).expect("a match");
                let (before, rest) = (&v[..at.start()], &v[at.end()..]);
                let alone = compound.is_match(rest) || rest.starts_with(" as ") || before.ends_with("if ") && literal_test.is_match(rest);
                if is_count(&c[1]) && !alone { format!("({} as usize)", &c[0]) } else { c[0].to_string() }
            })
            .into_owned()
    };
    let narrow = |v: &str| match v.trim_end_matches("_usize").parse::<u32>() {
        Ok(n) => n.to_string(),
        Err(_) => match v.strip_suffix(" as usize") {
            Some(cap) if cap.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') => format!("{cap} as u32"),
            _ => format!("({}) as u32", widen(v)),
        },
    };
    let store = re(r"^( *(?:sp|state)\.(\w+)) ((?:[-+*/%&|^]|<<|>>)?=) (.+);$");
    let given = re(r"([{ ])(\w+): ([^,{}]+)(,| \})");
    let short = re(r"([ {])(\w+),");
    let mut out = String::with_capacity(o.len());
    let mut literal = false;
    for line in o.split_inclusive('\n') {
        let l = line.trim_end_matches('\n');
        let code = l.trim_start();
        literal = (literal || code.ends_with("State {") || code.ends_with("Scalars {")) && !code.starts_with('}');
        let one_line = code.contains("StreamState { ");
        let new = if code.starts_with("//") {
            l.to_string()
        } else if let Some(c) = store.captures(l).filter(|c| is_count(&c[2])) {
            format!("{} {} {};", &c[1], &c[3], narrow(&c[4]))
        } else if literal || one_line {
            let named = given.replace_all(l, |c: &Captures| {
                if is_count(&c[2]) && c[3] != *"u32" {
                    format!("{}{}: {}{}", &c[1], &c[2], narrow(&c[3]), &c[4])
                } else {
                    c[0].to_string()
                }
            });
            short.replace_all(&named, |c: &Captures| if is_count(&c[2]) { format!("{}{}: {} as u32,", &c[1], &c[2], &c[2]) } else { c[0].to_string() }).into_owned()
        } else {
            widen(l)
        };
        out.push_str(&new);
        out.push_str(&line[l.len()..]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{go, go_counts, java_doubles, java_handle_bytes, re, rust, rust_counts, unread, without_core, CSHARP, JAVA};

    const HANDLE: &str = "   public static final class AStream {\n      private Core core;\n      private int optInTimePeriod;\n      private double prev;\n      private int[] at;\n\n      private AStream( Core core ) { this.core = core; }\n\n      private AStream( AStream other ) {\n         this.core = other.core;\n         this.optInTimePeriod = other.optInTimePeriod;\n         this.prev = other.prev;\n         this.at = other.at.clone();\n      }\n\n      public double update( double x ) {\n         core.aStepImpl(this, x);\n         return prev;\n      }\n\n      public AStream clone() {\n         return new AStream(this);\n      }\n   }\n\n   private void aStepImpl( AStream sp, double x )\n   {\n      sp.prev = x;\n   }\n\n   AStream aOpen( int optInTimePeriod )\n   {\n      AStream sp = new AStream(this);\n      sp.optInTimePeriod = optInTimePeriod;\n      return sp;\n   }\n";

    #[test]
    fn a_rust_count_widens_where_it_is_read_and_narrows_where_it_is_stored() {
        let handle = "struct AStreamState {\n    pos: usize,\n    left: i32,\n}\n";
        let step = |line: &str| rust_counts(&format!("{handle}fn a(sp: &mut AStreamState) {{\n        {line}\n}}\n")).lines().nth(5).expect("the line").trim().to_string();
        assert!(rust_counts(handle).contains("    pos: u32,\n    left: i32,\n"));
        assert_eq!(step("let p = sp.pos;"), "let p = (sp.pos as usize);");
        assert_eq!(step("sp.pos = p + sp.pos;"), "sp.pos = (p + (sp.pos as usize)) as u32;");
        assert_eq!(step("sp.pos -= 1;"), "sp.pos -= 1;");
        assert_eq!(step("sp.pos ^= v as usize;"), "sp.pos ^= v as u32;");
        assert_eq!(step("sp.pos >>= 1;"), "sp.pos >>= 1;");
        assert_eq!(step("sp.pos = 0_usize;"), "sp.pos = 0;");
        assert_eq!(step("if { sp.pos += 1; sp.pos } == 3 {"), "if { sp.pos += 1; (sp.pos as usize) } == 3 {");
        assert_eq!(step("sp.left = sp.left - 1;"), "sp.left = sp.left - 1;");
        assert_eq!(step("if self.out.count >= self.next_event {"), "if self.out.count >= self.next_event {");
        assert_eq!(step("let r = Core::INDEX_MAX - self.out.count;"), "let r = (Core::INDEX_MAX as u32) - self.out.count;");
    }

    #[test]
    fn a_go_count_converts_only_where_it_is_stored_or_answered() {
        let o = go_counts("type AStream struct {\n\toutRangeCount int\n\tcur float64\n}\n\nfunc a(sp *AStream) {\n\tsp.outRangeCount++\n\tsp.outRangeCount = int(*n)\n\tsp.outRangeCount = len(in) - k\n\tsp.cur = float64(int(x))\n}\n");
        assert!(o.contains("\toutRangeCount int32\n") && o.contains("\tsp.outRangeCount++\n"), "{o}");
        assert!(o.contains("sp.outRangeCount = int32(*n)\n") && o.contains("sp.outRangeCount = int32(len(in)) - k\n"), "{o}");
        assert!(o.contains("sp.cur = float64(int(x))\n"), "{o}");
    }

    #[test]
    fn a_handle_loses_its_core_and_a_clone_still_copies() {
        let shared = "recursively; the\n       * {@link Core} reference is shared, as its settings are.\n";
        let o = without_core(&HANDLE.replace("      public AStream clone() {", &format!("      /* Sub-streams copy {shared}       */\n      public AStream clone() {{")));
        assert!(o.contains("Sub-streams copy recursively.\n"), "{o}");
        assert!(!o.contains("core") && !o.contains("Core core"), "{o}");
        assert!(o.contains("Core.aStepImpl(this, x);") && o.contains("private static void aStepImpl("), "{o}");
        assert!(o.contains("AStream sp = new AStream();") && o.contains("return new AStream(this);"), "{o}");
    }

    #[test]
    #[should_panic(expected = "a handle still reads its Core")]
    fn a_step_that_needs_the_core_is_refused() {
        let _ = without_core(&HANDLE.replace("         return prev;", "         core.aBatch(x);\n         return prev;"));
    }

    #[test]
    fn a_field_only_filled_goes_and_one_read_or_cloned_by_a_call_stays() {
        let o = unread(HANDLE, &JAVA);
        assert!(!o.contains(".optInTimePeriod") && !o.contains("private int optInTimePeriod;"), "{o}");
        assert!(o.contains("private double prev;") && o.contains("this.prev = other.prev;"), "{o}");
        assert!(o.contains("private int[] at;") && o.contains("this.at = other.at.clone();"), "{o}");
        let read = HANDLE.replace("return prev;", "return prev / optInTimePeriod;");
        assert_eq!(unread(&read, &JAVA), read);
    }

    #[test]
    fn an_integer_the_open_fixes_is_held_as_the_double_a_step_reads() {
        let handle = |step: &str| {
            HANDLE
                .replace("   AStream aOpen( int optInTimePeriod )\n", "   private RetCode aOpenImpl( AStream sp, int optInTimePeriod )\n")
                .replace("      AStream sp = new AStream(this);\n", "")
                .replace("      sp.prev = x;\n", &format!("      {step}\n"))
        };
        for (step, to, field, fill) in [
            ("sp.prev = x / (double)sp.optInTimePeriod;", "x / sp.optInTimePeriodReal;", "optInTimePeriodReal", "optInTimePeriod;"),
            ("sp.prev = x * sp.optInTimePeriod;", "x * sp.optInTimePeriodReal;", "optInTimePeriodReal", "optInTimePeriod;"),
            ("sp.prev = (sp.optInTimePeriod * x - 1.0);", "(sp.optInTimePeriodReal * x - 1.0);", "optInTimePeriodReal", "optInTimePeriod;"),
            ("sp.prev = x * (double)(sp.optInTimePeriod - 1);", "x * sp.optInTimePeriodLess1Real;", "optInTimePeriodLess1Real", "optInTimePeriod - 1;"),
        ] {
            let o = java_doubles(&handle(step));
            assert!(o.contains(to) && o.contains(&format!("private double {field};")), "{o}");
            assert!(o.contains(&format!("this.{field} = other.{field};")) && o.contains(&format!("sp.{field} = {fill}")), "{o}");
            assert!(!o.contains("private int optInTimePeriod;"), "nothing else reads it: {o}");
        }
        for step in ["sp.prev = x; int n = 32 * sp.optInTimePeriod;", "sp.prev = x / (double)sp.optInTimePeriod; sp.optInTimePeriod--;", "sp.optInTimePeriod = 3; sp.prev = x / sp.optInTimePeriod;"] {
            assert!(!java_doubles(&handle(step)).contains("Real"), "{step}");
        }
        let walk = handle("for( i = 0; i < sp.optInTimePeriod; i += 1 )\n         x += 1.0;\n      sp.prev = x / (double)sp.optInTimePeriod;").replace("private void aStepImpl", "private static void aStepImpl");
        assert_eq!(java_doubles(&walk), walk);
        let divide = "sp.prev = x / (double)sp.optInTimePeriod;";
        for (test, held) in [("if( sp.optInTimePeriod == 1 ) return x;", "(double)sp.optInTimePeriod"), ("", "sp.optInTimePeriodReal")] {
            let peek = format!("      public double peek( double x ) {{\n         {test}\n         return x / (double)sp.optInTimePeriod;\n      }}\n\n      public AStream clone() {{");
            let o = java_doubles(&handle(divide).replace("      public AStream clone() {", &peek));
            assert!(o.contains(&format!("return x / {held};")) && o.contains("sp.prev = x / sp.optInTimePeriodReal;"), "{o}");
        }
        // One name declared both ways: the product may be an integer's.
        let both = handle("{ double y = x; sp.prev = y; } int y = 3; sp.prev = y * sp.optInTimePeriod;");
        assert_eq!(java_doubles(&both), both);
        let divide = handle("sp.prev = x / (double)sp.optInTimePeriod;");
        let stepped = divide.replace("sp.optInTimePeriod = optInTimePeriod;\n", "sp.optInTimePeriod = optInTimePeriod;\n      sp.optInTimePeriod--;\n");
        let taken = divide.replace("      private double prev;\n", "      private double prev;\n      private double optInTimePeriodReal;\n");
        for o in [stepped, taken] {
            assert_ne!(o, divide);
            assert!(java_doubles(&o).contains("(double)sp.optInTimePeriod;"), "{o}");
        }
    }

    #[test]
    fn a_handle_grows_only_by_a_double_it_cannot_do_without() {
        let handle = |doubles: usize, step: &str| {
            let lines = |line: &str| (0..doubles).map(|k| line.replace('#', &k.to_string())).collect::<String>();
            HANDLE
                .replace("   AStream aOpen( int optInTimePeriod )\n", "   private RetCode aOpenImpl( AStream sp, int optInTimePeriod )\n")
                .replace("      AStream sp = new AStream(this);\n", "")
                .replace("      private Core core;\n", &format!("      private int m;\n{}", lines("      private double d#;\n")))
                .replace("sp.prev = x;", step)
                .replace("this.prev = other.prev;", &format!("this.m = other.m + sp.m;{}", lines("this.d# = other.d# + sp.d#;")))
        };
        let divide = "sp.prev = x / (double)sp.optInTimePeriod;";
        let o = java_doubles(&handle(0, &format!("{divide} int n = 32 * sp.optInTimePeriod;")));
        assert!(o.contains("= 32 * (int)sp.optInTimePeriodReal;"), "{o}");
        assert!(!re(r"\.optInTimePeriod\b|private int optInTimePeriod").is_match(&o), "{o}");
        let o = java_doubles(&handle(0, &format!("if( sp.optInTimePeriod == 1 ) return; {divide} int n = 32 * sp.optInTimePeriod;")));
        assert!(o.contains("private int optInTimePeriod;") && o.contains("= 32 * sp.optInTimePeriod;"), "a read needs the integer: {o}");

        // 12 bytes of header, three narrow fields and `prev`: 64 bytes with four more doubles.
        let o = java_doubles(&handle(4, divide));
        assert_eq!(java_handle_bytes(&handle(4, divide)), 64);
        assert_eq!(java_handle_bytes(&o), 64, "{o}");
        assert!(o.contains("x / Double.longBitsToDouble((long)sp.optInTimePeriodHigh << 32);") && o.contains("this.optInTimePeriodHigh = other.optInTimePeriodHigh;"), "{o}");
        assert!(o.contains("sp.optInTimePeriodHigh = (int)(Double.doubleToRawLongBits(optInTimePeriod) >>> 32);"), "{o}");
        let other = java_doubles(&handle(4, divide).replace("optInTimePeriod", "sumOfWeights"));
        assert!(other.contains("private double sumOfWeightsReal;"), "it may need more bits: {other}");
        for doubles in [3, 5] {
            assert!(java_doubles(&handle(doubles, divide)).contains("private double optInTimePeriodReal;"), "{doubles}");
        }
        for period in 1..=100_000_i32 {
            assert_eq!(f64::from(period).to_bits() << 32, 0);
        }
    }

    #[test]
    #[should_panic(expected = "a path opens a handle without optInTimePeriodReal")]
    fn an_open_the_pass_cannot_follow_is_refused() {
        let o = HANDLE
            .replace("   AStream aOpen( int optInTimePeriod )\n", "   private RetCode aOpenImpl( AStream sp, int optInTimePeriod )\n")
            .replace("sp.prev = x;", "sp.prev = x / (double)sp.optInTimePeriod;")
            .replace("      return sp;", "      if( optInTimePeriod == 1 ) sp.optInTimePeriod = 1 + optInTimePeriod;\n      return sp;");
        let _ = java_doubles(&o);
    }

    #[test]
    fn a_comment_is_no_read() {
        let o = unread(&HANDLE.replace("         return prev;", "         // optInTimePeriod bars, sp.optInTimePeriod\n         return prev; /* optInTimePeriod */"), &JAVA);
        assert!(!o.contains("int optInTimePeriod;") && o.contains("// optInTimePeriod bars, sp.optInTimePeriod\n"), "{o}");
    }

    #[test]
    fn a_store_with_an_effect_or_under_a_bare_condition_stays() {
        for store in ["sp.optInTimePeriod = sp.n++;", "sp.optInTimePeriod = sp.b = 3;", "sp.optInTimePeriod = sp.n += 2;", "if( x > 1.0 )\n         sp.optInTimePeriod = 1;", "else\n         sp.optInTimePeriod = 1;", "sp.optInTimePeriod = f(x);"] {
            let src = HANDLE.replace("      sp.prev = x;", &format!("      {store}\n      sp.prev = x;"));
            assert_eq!(unread(&src, &JAVA), src);
        }
    }

    #[test]
    fn csharp_reads_a_field_by_its_bare_name() {
        let src = "   public sealed class AStream\n   {\n      internal int kept;\n      internal int gone;\n\n      public int Value => kept;\n   }\n\n      sp.kept = 1;\n      sp.gone = (int)n;\n";
        assert_eq!(unread(src, &CSHARP), src.replace("      internal int gone;\n", "").replace("      sp.gone = (int)n;\n", ""));
    }

    #[test]
    fn go_keeps_its_blank_field_and_a_core_that_is_read() {
        let src = "type AStream struct {\n\tcore  *Core\n\tprev  float64\n\t_     float64\n\tcurve float64\n\tn     int32\n}\n\n\tsp := &AStream{core: c}\n\tn := 2\n\tsp.n = n\n\tsp.prev = sp.curve\n\tsp.curve = sp.prev\n";
        let o = go(src);
        assert_eq!(o, "type AStream struct {\n\tprev  float64\n\t_     float64\n\tcurve float64\n}\n\n\tsp := &AStream{}\n\tn := 2\n\tsp.prev = sp.curve\n\tsp.curve = sp.prev\n");
        let bank = src.replace("sp.prev = sp.curve", "sp.prev = sp.core.ma(sp.curve)");
        assert!(go(&bank).contains("core  *Core") && go(&bank).contains("{core: c}"));
    }

    #[test]
    fn rust_boxes_the_buffers_of_a_handle_and_no_local() {
        let src = "struct AState {\n    ring: Vec<f64>,\n    at: Vec<i32>,\n    bank: Vec<MaStream>,\n}\n        let mut ring: Vec<f64> = vec![0.0; n];\n        let state = AState {\n            ring,\n            at: Vec::new(),\n            bank,\n        };\n        let state = AState { ring, at: vec![0; 1], bank };\n        self.state.ring = Vec::new();\n";
        let o = rust(src);
        assert_eq!(o, "struct AState {\n    ring: Box<[f64]>,\n    at: Box<[i32]>,\n    bank: Vec<MaStream>,\n}\n        let mut ring: Vec<f64> = vec![0.0; n];\n        let state = AState {\n            ring: ring.into_boxed_slice(),\n            at: Box::default(),\n            bank,\n        };\n        let state = AState { ring: ring.into_boxed_slice(), at: vec![0; 1].into_boxed_slice(), bank };\n        self.state.ring = Box::default();\n");
        assert_eq!(rust(&o), o);
    }
}
