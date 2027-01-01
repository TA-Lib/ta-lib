//! The picks of a larger or smaller value that the WebAssembly engine makes
//! through a vector where the CPU is x86-64. V8 branches there on a scalar
//! select and has a branch-free vector one; on AArch64 the scalar one is a
//! single instruction and the vector one costs two lane moves. Both answer the
//! same, so a wrong choice, of the pick or of the CPU, costs speed and never a
//! value.
//!
//! A pick stays scalar on both where the branch is predicted: a true range, or
//! a bar's low or high against the last close, as a gap is rare. And LLVM
//! vectorises a loop that carries no recurrence only while its selects are
//! scalar.

use std::collections::{HashMap, HashSet};

const PICKS: [&str; 2] = ["c_max(", "c_min("];

fn indent(l: &str) -> usize {
    l.len() - l.trim_start().len()
}

fn is_loop(l: &str) -> bool {
    let t = l.trim_start();
    l.ends_with('{') && (t.starts_with("for ") || t.starts_with("while ") || t.starts_with("loop "))
}

fn names(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !c.is_ascii_alphanumeric() && c != '_').filter(|w| w.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_'))
}

/// `name = value;`, `name += value;` and a `let` of either kind: the name, the
/// value and whether the old value is read.
fn assignment(l: &str) -> Option<(&str, &str, bool)> {
    let t = l.trim_start().strip_suffix(';')?;
    let t = t.strip_prefix("let ").unwrap_or(t);
    let (target, value) = t.strip_prefix("mut ").unwrap_or(t).split_once(" = ").map_or_else(
        || ["+=", "-=", "*=", "/="].iter().find_map(|op| t.split_once(&format!(" {op} "))).map(|(n, v)| ((n, true), v)),
        |(n, v)| Some(((n, false), v)),
    )?;
    let name = target.0.split(':').next()?;
    names(name).eq([name]).then_some((name, value, target.1))
}

/// Whether a pass computes a value from the one the pass before left in the
/// same local, reads an array it stores to, steps a counter on some bars only,
/// or leaves the loop early.
fn recurs(body: &[&str]) -> bool {
    let counter = |(_, value, reads): &(&str, &str, bool)| *reads && *value == "1";
    let assigned: HashSet<&str> = body.iter().filter_map(|l| assignment(l)).filter(|a| !counter(a)).map(|a| a.0).collect();
    let stores: HashSet<&str> = body.iter().filter_map(|l| l.trim_start().split_once("] = ")?.0.split_once('[')).map(|(array, _)| array).collect();
    let (mut written, mut carried, mut from_last) = (HashSet::new(), HashSet::new(), HashSet::new());
    for l in body {
        let a = assignment(l);
        if ["break", "continue", "return"].iter().any(|w| names(l).any(|n| n == *w))
            || names(l.split_once("] = ").map_or(*l, |(_, value)| value)).any(|n| stores.contains(n))
            || a.as_ref().is_some_and(counter) && indent(l) > indent(body[0])
        {
            return true;
        }
        let a = a.filter(|a| !counter(a));
        let old = |n: &str, written: &HashSet<&str>| assigned.contains(n) && !written.contains(n);
        let read: Vec<&str> = names(a.map_or(l, |a| a.1)).chain(a.filter(|a| a.2).map(|a| a.0)).collect();
        carried.extend(read.iter().filter(|n| old(n, &written)));
        let Some((name, ..)) = a else { continue };
        let kept = indent(l) > indent(body[0]) && carried.contains(name);
        if kept || read.iter().any(|n| old(n, &written) || from_last.contains(n)) {
            from_last.insert(name);
        } else if indent(l) == indent(body[0]) {
            from_last.remove(name);
        }
        written.insert(name);
    }
    !carried.is_disjoint(&from_last)
}

/// Whether `value` is one element of an input, or of a window `last` shows cut
/// from one.
fn is_price(value: &str, last: &HashMap<&str, (usize, &str)>) -> bool {
    let input = |array: &str| array.strip_prefix("in").is_some_and(|n| n.starts_with(|c: char| c.is_ascii_uppercase()));
    let Some((array, index)) = value.split_once('[') else { return false };
    let whole = index.find(']') == Some(index.trim_end_matches(" as f64").len() - 1);
    let cut = || last.get(array).and_then(|v| v.1.strip_prefix('&')?.split_once('[')).is_some_and(|(of, _)| input(of));
    whole && names(array).eq([array]) && (input(array) || cut())
}

/// Whether line `i` holds a pick that branches by the data.
fn by_data(lines: &[&str]) -> Vec<bool> {
    let picks = |l: &str| !l.trim_start().starts_with("//") && PICKS.iter().any(|p| l.contains(p));
    let mut out = vec![false; lines.len()];
    let mut loops: Vec<usize> = Vec::new();
    let mut last: HashMap<&str, (usize, &str)> = HashMap::new();
    for (i, l) in lines.iter().enumerate() {
        if l.trim_start().starts_with("//") {
            continue;
        }
        if let Some(&at) = loops.last() {
            if *l == format!("{}}}", " ".repeat(indent(lines[at]))) {
                loops.pop();
                let body = &lines[at + 1..i];
                if !body.iter().any(|l| is_loop(l)) && !recurs(body) {
                    out[at + 1..i].fill(false);
                }
            }
        }
        if is_loop(l) {
            loops.push(i);
        }
        out[i] = picks(l) && !loops.is_empty();
        let Some((name, value, _)) = assignment(l) else { continue };
        if let Some(args) = PICKS.iter().find_map(|p| value.strip_prefix(p)).and_then(|v| v.strip_suffix(')')) {
            let args: Vec<&str> = args.split(", ").collect();
            let ranges = args.iter().filter(|n| last.get(**n).is_some_and(|v| v.1.ends_with(".abs()"))).count();
            let price = |n: &&str| last.get(*n).is_some_and(|(at, v)| is_price(v, &last) && (*n != name || loops.last() < Some(at)));
            out[i] &= ranges != 1 && !args.iter().all(price);
        }
        // A local's copy is what the local holds.
        let value = last.get(value).map_or(value, |v| v.1);
        last.insert(name, (i, value));
    }
    out
}

/// `method` with its picks by data behind a `const LANES`, and a method of its
/// own name that settles it; `None` where no pick is one. The layout is
/// `rust_lang`'s: a parameter a line, the body's brace on the signature's last.
#[must_use]
pub fn by_cpu(method: &str) -> Option<String> {
    let lines: Vec<&str> = method.lines().collect();
    let by_data = by_data(&lines);
    if !by_data.contains(&true) {
        return None;
    }
    let head = lines.iter().position(|l| l.starts_with("    pub(crate) fn ") || l.starts_with("    fn "))?;
    let open = head + lines[head..].iter().position(|l| l.ends_with('{'))?;
    let name = lines[head].split_once("fn ")?.1.strip_suffix('(')?;
    let args: Vec<&str> = lines[head + 2..open].iter().filter_map(|l| l.trim_start().trim_start_matches("mut ").split_once(':')).map(|(n, _)| n).collect();
    let call = |lanes: bool| format!("self.{name}_on::<{lanes}>({})", args.join(", "));
    let mut out: String = lines[..=open].iter().map(|l| l.replace(" mut ", " ") + "\n").collect();
    out += &format!(
        "        if on_x86_64() {{\n            {}\n        }} else {{\n            {}\n        }}\n    }}\n    fn {name}_on<const LANES: bool>(\n",
        call(true),
        call(false)
    );
    for (i, l) in lines.iter().enumerate().skip(head + 1) {
        if by_data[i] {
            out.push_str(&l.replace("c_max(", "c_max_on::<LANES>(").replace("c_min(", "c_min_on::<LANES>("));
        } else {
            out.push_str(l);
        }
        out.push('\n');
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How many of `body`'s picks stay scalar.
    fn steady(body: &str) -> usize {
        let of = format!("    pub(crate) fn f_impl(\n        &self,\n        mut n: i32,\n    ) -> RetCode {{\n        for i in a..b {{\n{body}        }}\n    }}\n");
        let all = body.matches("c_max(").count();
        let Some(out) = by_cpu(&of) else { return all };
        assert!(out.contains("self.f_impl_on::<true>(n)\n"), "{out}");
        let (_, own) = out.split_once("fn f_impl_on<const LANES: bool>(\n").expect("the body of its own");
        assert_eq!(own.replace("_on::<LANES>(", "("), of.split_once("f_impl(\n").unwrap().1, "a pick is renamed and nothing else");
        all - own.matches("_on::<LANES>(").count()
    }

    #[test]
    fn a_true_range_stays_scalar_and_a_running_extreme_does_not() {
        let range = "            range = h[i] - l[i];\n            gap = (h[i] - last).abs();\n            range = c_max(gap, range);\n            sum += range;\n";
        assert_eq!(steady(range), 1);
        assert_eq!(steady("            top = c_max(x[i], top);\n            out[i] = top;\n"), 0);
        assert_eq!(steady("            low = inLow[i];\n            low = c_max(last, low);\n            sum += low;\n            last = inClose[i];\n"), 0, "a last close not yet seen as one");
        assert_eq!(steady("            last = inClose[i - 1];\n            low = inLow[i];\n            low = c_max(last, low);\n            sum += low;\n"), 1);
        assert_eq!(steady("            tmp = inHigh[i];\n            top = c_max(tmp, top);\n            out[i] = top;\n"), 0);
        assert_eq!(steady("            up = (h[i] - last).abs();\n            dn = (l[i] - last).abs();\n            sum += c_max(up, dn);\n"), 0);
    }

    #[test]
    fn a_loop_llvm_vectorises_keeps_scalar_picks() {
        assert_eq!(steady("            y = x[i] - last;\n            out[i] = c_max(y, z[i]);\n            last = x[i];\n            k += 1;\n"), 1);
        for recurrence in [
            "            out[i] = c_max(out[i + 1], x[i]);\n",
            "            out[k] = c_max(x[i], z[i]);\n            if x[i] > z[i] {\n                k += 1;\n            }\n",
            "            out[i] = c_max(x[i], z[i]);\n            if x[i] > best {\n                best = x[i];\n            }\n",
            "            out[i] = c_max(x[i], z[i]);\n            sum += x[i];\n",
            "            out[i] = c_max(x[i], z[i]);\n            if x[i] > z[i] {\n                break;\n            }\n",
        ] {
            assert_eq!(steady(recurrence), 0, "{recurrence}");
        }
    }
}
