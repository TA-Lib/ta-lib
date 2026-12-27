//! Where a handle declares its 4-byte integers: without leaving holes, and two
//! read together as neighbours, even where a bar stores one. ARM64 loads those as
//! one pair, which costs less than two loads. Reals are the other way round (see
//! `handle_layout`): theirs are the values the next bar waits for.

use regex::Regex;

pub(super) type Member = (String, String);

/// `members` with those `int` accepts moved so that at most one is left without
/// a neighbour, but for the integers that alone keep two reals apart: the
/// backends part reals on purpose. `hot` holds the functions a bar runs.
pub(super) fn paired(members: &[Member], int: &dyn Fn(&str) -> bool, real: &dyn Fn(&str) -> bool, hot: &[&str]) -> Vec<Member> {
    let fixed: Vec<&Member> = members.iter().filter(|(_, t)| !int(t)).collect();
    // One slot before each fixed member, and one at the end.
    let mut slots: Vec<Vec<Member>> = vec![Vec::new(); fixed.len() + 1];
    let mut at = 0;
    for m in members {
        if int(&m.1) {
            slots[at].push(m.clone());
        } else {
            at += 1;
        }
    }
    let parts = |i: usize| i > 0 && i < fixed.len() && real(&fixed[i - 1].1) && real(&fixed[i].1);
    loop {
        let odd: Vec<usize> = (0..slots.len()).filter(|&i| slots[i].len() % 2 == 1).collect();
        if odd.len() < 2 {
            break;
        }
        // An integer that is alone and parts nothing, else the end of a group read
        // farthest from its neighbour.
        let lone = odd.iter().find(|&&i| slots[i].len() == 1 && !parts(i)).map(|&i| (i, 0));
        let ends = odd.iter().filter(|&&i| slots[i].len() > 1).flat_map(|&i| {
            let last = slots[i].len() - 1;
            [(nearness(&slots[i][0].0, &slots[i][1].0, hot), i, 0), (nearness(&slots[i][last - 1].0, &slots[i][last].0, hot), i, last)]
        });
        let Some((from, k)) = lone.or_else(|| ends.min_by_key(|e| e.0).map(|(_, i, k)| (i, k))) else { break };
        let to = *odd.iter().rev().find(|&&i| i != from).expect("two odd slots");
        let moved = slots[from].remove(k);
        slots[to].push(moved);
    }
    let mut out = Vec::with_capacity(members.len());
    for (i, slot) in slots.into_iter().enumerate() {
        out.extend(slot);
        out.extend(fixed.get(i).map(|m| (*m).clone()));
    }
    out
}

/// Go's `members` with integers ahead of a slice moved behind it where they push
/// its pointer and its length into two cache lines: a handle of 128 bytes starts a
/// line, so each of them would pay for a load across two. Two move, or the last
/// alone where an odd number parts less that way.
pub(super) fn unsplit(members: &mut [Member], hot: &[&str]) {
    let size = |t: &str| match t {
        "int32" => 4,
        "any" => 16,
        _ if t.starts_with("[]") => 24,
        _ => 8 * t.strip_prefix('[').and_then(|t| t.split_once(']')).map_or(1, |(n, _)| n.parse::<usize>().expect("an array's length")),
    };
    let mut at = 0;
    for k in 0..members.len() {
        let bytes = size(&members[k].1);
        at = usize::next_multiple_of(at, bytes.min(8));
        if members[k].1.starts_with("[]") && at % 64 == 56 {
            let ints = members[..k].iter().rev().take_while(|m| m.1 == "int32").count();
            let near = |k: usize| nearness(&members[k].0, &members[k + 1].0, hot);
            if ints > 1 {
                let last_alone = ints % 2 == 1 && near(k - 2) < near(k - 3);
                members[k - 2 + usize::from(last_alone)..=k].rotate_right(1);
            }
        }
        at += bytes;
    }
}

/// Go or Rust `text` without its loops and comments. Most loops of a step run only
/// on the rare bar that starts its sums again, where a read costs next to nothing.
pub(super) fn outside_loops(text: &str) -> String {
    let mut out = String::new();
    let mut end: Option<String> = None;
    for l in text.lines() {
        let code = l.trim_start();
        let indent = &l[..l.len() - code.len()];
        if end.as_ref().is_some_and(|e| l == e) {
            end = None;
        } else if end.is_none() && l.ends_with('{') && ["for ", "while ", "loop "].iter().any(|k| code.starts_with(k)) {
            end = Some(format!("{indent}}}"));
        } else if end.is_none() && !code.starts_with("//") {
            out.push_str(l);
            out.push('\n');
        }
    }
    out
}

/// How much `a` and `b` gain from one load: the more, the oftener the functions
/// of `hot` read the two in turn, and the fewer other fields between them.
pub(super) fn nearness(a: &str, b: &str, hot: &[&str]) -> usize {
    let field = Regex::new(r"\b(?:sp|state)\.(\w+)( = )?").expect("a fixed pattern");
    let mut sum = 0;
    for f in hot {
        let mut last: Option<(usize, bool)> = None;
        let reads = field.captures_iter(f).filter(|c| c.get(2).is_none());
        for (k, c) in reads.enumerate().filter(|(_, c)| &c[1] == a || &c[1] == b) {
            let is_a = &c[1] == a;
            if let Some((at, _)) = last.filter(|(_, was_a)| *was_a != is_a) {
                sum += 64 / (k - at);
            }
            last = Some((k, is_a));
        }
    }
    sum
}

#[cfg(test)]
mod tests {
    use super::{outside_loops, paired, unsplit, Member};

    fn pair(fields: &str, hot: &[&str]) -> String {
        let of = |f: &str| if f.starts_with('r') { "f64" } else if f.starts_with('b') { "buf" } else { "i32" };
        let members: Vec<Member> = fields.split(' ').map(|f| (f.to_string(), of(f).to_string())).collect();
        paired(&members, &|t| t == "i32", &|t| t == "f64", hot).iter().map(|m| m.0.as_str()).collect::<Vec<_>>().join(" ")
    }

    #[test]
    fn integers_pair_up_and_no_hole_is_left() {
        assert_eq!(pair("p r1 r2 a c d e b1 r3 i j k", &[]), "r1 r2 a c d e b1 r3 i j k p");
        assert_eq!(pair("p b1 a c", &[]), "p b1 a c");
        assert_eq!(pair("p b1 a c d", &[]), "b1 a c d p");
    }

    #[test]
    fn two_reals_an_integer_parts_stay_parted() {
        assert_eq!(pair("r1 a r2 c r3 d", &[]), "r1 a r2 c d r3");
        assert_eq!(pair("r1 a r2 c r3", &[]), "r1 a r2 c r3");
        assert_eq!(pair("r1 a c d r2 e b1", &[]), "r1 a c d e r2 b1");
    }

    #[test]
    fn an_integer_leaves_the_neighbour_it_is_not_read_with() {
        let hot = ["x[sp.pos]; sp.r1; if sp.cap > 1 {}; x[sp.at&sp.mask]"];
        assert_eq!(pair("m pos cap b1 k at mask", &hot), "pos cap b1 k at mask m");
        assert_eq!(pair("pos cap lag b1 at mask k", &hot), "pos cap b1 at mask k lag");
        assert_eq!(pair("k at mask r1 pos cap e b1", &hot), "at mask r1 pos cap e k b1");
    }

    #[test]
    fn a_slice_lies_in_one_cache_line_with_its_length() {
        let order = |fields: &str, hot: &[&str]| {
            let mut m: Vec<Member> = fields.split(' ').map(|f| f.split_once(':').expect("a type")).map(|(n, t)| (n.to_string(), t.to_string())).collect();
            unsplit(&mut m, hot);
            m.iter().map(|m| m.0.as_str()).collect::<Vec<_>>().join(" ")
        };
        assert_eq!(order("p:int32 r:[5]float64 pos:int32 cap:int32 b:[]float64 c:float64", &[]), "p r b pos cap c");
        assert_eq!(order("r:[5]float64 pos:int32 cap:int32 b:[]float64", &[]), "r pos cap b");
        let three = "r:[5]float64 i:int32 j:int32 k:int32 b:[]float64 c:float64";
        assert_eq!(order(three, &["sp.i sp.j sp.r sp.k"]), "r i j b k c");
        assert_eq!(order(three, &["sp.i sp.r sp.j sp.k"]), "r i b j k c");
        // Nothing to move: a real ahead of it.
        assert_eq!(order("r:[6]float64 s:float64 b:[]float64", &[]), "r s b");
        assert_eq!(order("h:*Core i:any r:[3]float64 pos:int32 cap:int32 b:[]float64", &[]), "h i r b pos cap");
    }

    #[test]
    fn a_read_in_a_loop_is_no_read_of_every_bar() {
        assert_eq!(outside_loops("a\n  // sp.b\n  for x {\n    if c {\n    }\n  }\n  while d {\n  }\ne {\n}\n"), "a\ne {\n}\n");
    }
}
