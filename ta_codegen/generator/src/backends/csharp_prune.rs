//! Drops the locals an emitted C# file declares and never reads, with their
//! writes. Under `TreatWarningsAsErrors` such a local is CS0219 when its
//! values are constants; the rest compile but are dead.
//!
//! Line-based, over the emitter's own layout: one statement per line, space
//! indentation, a declaration's scope ending where indentation drops below it.
//! It only removes, so a name it wrongly dropped fails to compile, except where a
//! field shares the name (a stream method's locals mirror the handle's fields):
//! a read the scan missed then binds to the field. A line goes
//! only when it is the whole statement `<Type> <name>[ = <value>];` or
//! `<name> = <value>;` with a value free of calls, allocation and increments,
//! and only when the statement before it is closed: a braceless `if` body is
//! never removed, since its removal would compile and change what the `if`
//! guards.

/// First words of a two-word statement that is not a declaration.
const NOT_A_TYPE: &[&str] = &[
    "namespace", "return", "throw", "goto", "else", "case", "break", "continue", "using", "yield", "await",
    "internal", "private", "public", "protected", "static", "readonly", "const", "ref", "out",
];

fn is_ident_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn is_ident(s: &str) -> bool {
    s.chars().next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_') && s.chars().all(is_ident_char)
}

fn indent_of(line: &str) -> usize {
    line.len() - line.trim_start().len()
}

/// Whether `name` appears in `line` as an identifier of its own (not a member
/// after `.`), outside a `//` comment.
fn mentions(line: &str, name: &str) -> bool {
    let code = line.find("//").map_or(line, |i| &line[..i]);
    code.match_indices(name).any(|(at, _)| {
        let before = code[..at].chars().next_back();
        let after = code[at + name.len()..].chars().next();
        !before.is_some_and(|c| is_ident_char(c) || c == '.') && !after.is_some_and(is_ident_char)
    })
}

/// The name and value of `<Type> <name>[ = <value>];`.
fn declared(line: &str) -> Option<(&str, Option<&str>)> {
    let t = line.trim().strip_suffix(';')?;
    let (ty, rest) = t.split_once(' ')?;
    let non_nullable = ty.strip_suffix('?').unwrap_or(ty);
    let ty_name = non_nullable.strip_suffix("[]").unwrap_or(non_nullable);
    let is_span = matches!(ty_name, "Span<double>" | "Span<int>");
    if NOT_A_TYPE.contains(&ty) || !(is_span || ty_name.split('.').all(is_ident)) {
        return None;
    }
    let (name, value) = match rest.split_once(" = ") {
        Some((n, v)) => (n, Some(v)),
        None => (rest, None),
    };
    is_ident(name).then_some((name, value))
}

/// The value of `<name> = <value>;` when the line does nothing else.
fn write_value<'a>(line: &'a str, name: &str) -> Option<&'a str> {
    let value = line.trim().strip_prefix(name)?.strip_prefix(" = ")?.strip_suffix(';')?;
    (!mentions(value, name)).then_some(value)
}

fn is_pure(value: &str) -> bool {
    let b = value.as_bytes();
    !(value.contains("++")
        || value.contains("--")
        || value.contains(" = ")
        || mentions(value, "new")
        || mentions(value, "stackalloc")
        || b.iter().enumerate().any(|(i, c)| *c == b'(' && i > 0 && is_ident_char(b[i - 1] as char)))
}

/// Whether the statement before line `k` is closed, so line `k` stands alone.
fn follows_closed_statement(lines: &[&str], k: usize) -> bool {
    let prev = lines[..k].iter().rev().map(|l| l.trim()).find(|t| {
        !(t.is_empty() || t.starts_with("//") || t.starts_with("/*") || t.starts_with('*'))
    });
    prev.is_none_or(|t| t.ends_with(';') || t.ends_with('{') || t.ends_with('}') || t.ends_with(':'))
}

/// The lines of every local nothing reads, given the lines already dropped.
fn unread_lines(lines: &[&str], dropped: &[bool]) -> Vec<usize> {
    let mut out = Vec::new();
    for (k, line) in lines.iter().enumerate() {
        if dropped[k] {
            continue;
        }
        let Some((name, value)) = declared(line) else { continue };
        if value.is_some_and(|v| !is_pure(v)) || !follows_closed_statement(lines, k) {
            continue;
        }
        let depth = indent_of(line);
        let mut writes = vec![k];
        let mut read = false;
        for (j, l) in lines.iter().enumerate().skip(k + 1) {
            let t = l.trim();
            // A switch's sections share one scope, below their labels.
            if !t.is_empty() && indent_of(l) < depth && !t.starts_with("case ") && t != "default:" {
                break;
            }
            if dropped[j] || !mentions(l, name) {
                continue;
            }
            match write_value(l, name) {
                Some(v) if is_pure(v) && follows_closed_statement(lines, j) => writes.push(j),
                _ => {
                    read = true;
                    break;
                }
            }
        }
        if !read {
            out.extend(writes);
        }
    }
    out
}

/// `src` with every local that is never read removed, with its writes.
#[must_use]
pub fn prune(src: &str) -> String {
    let lines: Vec<&str> = src.lines().collect();
    let mut dropped = vec![false; lines.len()];
    loop {
        let found = unread_lines(&lines, &dropped);
        if found.is_empty() {
            break;
        }
        for k in found {
            dropped[k] = true;
        }
    }
    let mut out = String::with_capacity(src.len());
    for (l, _) in lines.iter().zip(&dropped).filter(|(_, d)| !**d) {
        out.push_str(l);
        out.push('\n');
    }
    if !src.ends_with('\n') {
        out.pop();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::prune;

    #[test]
    fn scratch_locals_of_a_folded_away_arm_are_removed() {
        let src = "      Span<double> tempX;\n      double[]? _rent_tempX = null;\n      Span<double> tempMA;\n      double[]? _rent_tempMA = null;\n      _rent_tempMA = Pool.Rent(n);\n      tempMA = _rent_tempMA.AsSpan();\n      Use(tempMA);\n      ReturnScratch(ref _rent_tempMA);\n";
        let expected = "      Span<double> tempMA;\n      double[]? _rent_tempMA = null;\n      _rent_tempMA = Pool.Rent(n);\n      tempMA = _rent_tempMA.AsSpan();\n      Use(tempMA);\n      ReturnScratch(ref _rent_tempMA);\n";
        assert_eq!(prune(src), expected);
    }

    #[test]
    fn an_unread_local_goes_with_its_writes_and_a_read_one_stays() {
        let src = "   int f()\n   {\n      RetCode retCode;\n      int near = s.a;\n      retCode = RetCode.Success;\n      if( x ) {\n         double far = s.f;\n      }\n      return near;\n   }\n";
        assert_eq!(prune(src), "   int f()\n   {\n      int near = s.a;\n      if( x ) {\n      }\n      return near;\n   }\n");
    }

    #[test]
    fn a_local_feeding_only_a_dropped_one_goes_too() {
        let src = "      double a = 0;\n      double b = 0;\n      a = q * 2;\n      b = a + 1;\n      return q;\n";
        assert_eq!(prune(src), "      return q;\n");
    }

    #[test]
    fn a_call_an_allocation_or_a_braceless_body_keeps_the_local() {
        let src = "      int a = 0;\n      int b = 0;\n      double[] c;\n      int d = 0;\n      a = Next();\n      c = new double[n];\n      if( x )\n         d = 1;\n      b = 1;\n";
        assert_eq!(prune(src), "      int a = 0;\n      double[] c;\n      int d = 0;\n      a = Next();\n      c = new double[n];\n      if( x )\n         d = 1;\n");
    }

    #[test]
    fn a_member_access_or_a_statement_is_not_a_read_or_a_declaration() {
        let src = "      int k = 0;\n      sp.k = 1;\n      return k2;\n      goto done;\n";
        assert_eq!(prune(src), "      sp.k = 1;\n      return k2;\n      goto done;\n");
    }
}
