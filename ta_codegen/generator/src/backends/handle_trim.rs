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
    let fill = re(&format!(r"(?m)^[ \t]*(?:sp|this)\.(\w+) = (?:[^=;(\n][^;(\n]*|\((?:int|double)\)\w+|new \w+\[[^;(\n]*\]){}\n", s.end));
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
    let o = re(r"\bcore\.(\w+StepImpl(?:Rest)?)\(").replace_all(text, "Core.${1}(");
    let o = re(r"(?m)^(   (?:private|internal)) ([\w.]+ \w+StepImpl(?:Rest)?\()").replace_all(&o, "${1} static ${2}");
    let o = re(r"(\w+Stream)\( Core core \) \{ this\.core = core; \}").replace_all(&o, "${1}() { }");
    let o = re(r"= new (\w+Stream)\(this\)").replace_all(&o, "= new ${1}()");
    let o = re(r"(?m)^ +(?:private Core core|internal Core core|this\.core = other\.core);\n").replace_all(&o, "");
    let o = re(r"recursively; the\n +(?:\*|///) [^\n]*Core[^\n]* reference is shared, [^.]+\.\n").replace_all(&o, "recursively.\n");
    let left = re(r"\bcore\.\w|\.core\b").find(&o).map(|m| o[..m.end()].lines().last().unwrap_or_default().to_string());
    assert!(left.is_none(), "a handle still reads its Core: {left:?}");
    o.into_owned()
}

/// Go's section `text` with `core` dropped where nothing reads it, and its
/// handles' fields aligned again.
#[must_use]
pub fn go(text: &str) -> String {
    let mut o = text.to_string();
    if !re(r"\.core\b").is_match(&o) {
        o = re(r"(?m)^\tcore +\*Core\n").replace_all(&o, "").into_owned();
        o = re(r"(&\w+)\{core: c\}").replace_all(&o, "${1}{}").into_owned();
    }
    let o = unread(&o, &GO);
    re(r"(?m)^type \w+ struct \{\n((?:\t[^\n]*\n)*)\}\n")
        .replace_all(&o, |c: &Captures| {
            let fields: Option<Vec<(String, String)>> = c[1].lines().map(|l| l.trim().split_once(' ').map(|(n, t)| (n.to_string(), t.trim().to_string()))).collect();
            let Some(fields) = fields.filter(|_| !c[1].contains("//")) else { return c[0].to_string() };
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
    re(r"(?m)^( +self\.state\.\w+) = Vec::new\(\);$").replace_all(&o, "${1} = Box::default();").into_owned()
}

#[cfg(test)]
mod tests {
    use super::{go, rust, unread, without_core, CSHARP, JAVA};

    const HANDLE: &str = "   public static final class AStream {\n      private Core core;\n      private int optInTimePeriod;\n      private double prev;\n      private int[] at;\n\n      private AStream( Core core ) { this.core = core; }\n\n      private AStream( AStream other ) {\n         this.core = other.core;\n         this.optInTimePeriod = other.optInTimePeriod;\n         this.prev = other.prev;\n         this.at = other.at.clone();\n      }\n\n      public double update( double x ) {\n         core.aStepImpl(this, x);\n         return prev;\n      }\n\n      public AStream clone() {\n         return new AStream(this);\n      }\n   }\n\n   private void aStepImpl( AStream sp, double x )\n   {\n      sp.prev = x;\n   }\n\n   AStream aOpen( int optInTimePeriod )\n   {\n      AStream sp = new AStream(this);\n      sp.optInTimePeriod = optInTimePeriod;\n      return sp;\n   }\n";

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
