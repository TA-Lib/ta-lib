//! `Peek` commits nothing — swept over the REAL ta_codegen/input corpus.
//!
//! `Peek` runs the transition against a `const` binding of the caller's own
//! handle, inline — the frame has one caller and always will, since a
//! cross-indicator call enters the callee's PUBLIC `Peek`. Nothing it computes
//! may reach that handle: a state field it writes moves to a local of the same
//! name, and a buffer element it writes lives in two locals that each load
//! reaching the stored slot selects back. `const` refuses the first class; only
//! this file's sweeps see the second.
//!
//! Two properties are load-bearing and neither is visible at runtime:
//!
//! - **No store reaches a buffer.** `stream_verify` peeks bar t and then
//!   updates bar t with the same arguments, so a peek that wrote what the
//!   update was about to write leaves a bit-identical handle and identical
//!   values. That whole class is invisible there and has to be caught here.
//! - **Peek fuses where update fuses.** `expr_is_float_typed` classifies a
//!   `Ternary` by its THEN arm and reads `Var` and `ArrayAccess` through
//!   disjoint name lists, so a select that put the shadow local in the THEN arm
//!   would silently unfuse a multiply-add that update still fuses — a ~1 ULP
//!   divergence in the one comparison ta_regtest declares must be bitwise.

use crate::common;
use std::collections::{BTreeSet, HashMap};
use std::path::Path;

use ta_codegen_lib::backends::c_stream;
use ta_codegen_lib::ir;
use ta_codegen_lib::parser;

fn input_dir() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../input")
}

fn load(name: &str) -> Option<(ir::FuncDef, HashMap<String, ir::EnumDef>)> {
    let base = input_dir();
    let enums = parser::enums::load_enums(&base.join("enums.yaml"));
    let mut func = parser::yaml::parse_yaml(&base.join(format!("{name}/{name}.yaml")));
    if !func.streaming {
        return None;
    }
    let parsed = parser::c_source::parse_c_source(&base.join(format!("{name}/{name}.c")));
    parser::c_source::wire_parsed_source(&mut func, &parsed);
    Some((func, enums))
}

fn stream_c(func: &ir::FuncDef, enums: &HashMap<String, ir::EnumDef>) -> String {
    let registry = common::make_registry();
    let helpers = common::make_helpers();
    c_stream::generate(func, enums, registry, helpers)
}

/// The brace-balanced body of the definition whose signature line contains
/// `needle`, or `None` when the tier emits no such function.
pub(crate) fn body_of(src: &str, needle: &str) -> Option<String> {
    let i = src.find(needle)?;
    let j = src[i..].find('{')? + i;
    let bytes = src.as_bytes();
    let (mut depth, mut k) = (0usize, j);
    loop {
        match bytes[k] {
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    break;
                }
            }
            _ => {}
        }
        k += 1;
    }
    Some(src[j..=k].to_string())
}

/// Every buffer the handle owns, read off the SHIPPED struct rather than from a
/// list of name prefixes: any pointer-to-scalar field is a buffer. Deriving it
/// from the struct is the point — a prefix list restates what the transform
/// keys on, so one omission would blind the transform and this gate together.
fn handle_buffers(src: &str, upper: &str) -> BTreeSet<String> {
    let Some(body) = body_of(src, &format!("struct TA_{upper}_Stream {{")) else {
        return BTreeSet::new();
    };
    let mut out = BTreeSet::new();
    for line in body.lines() {
        let l = line.trim().trim_end_matches(';');
        let Some((ty, name)) = l.rsplit_once('*') else { continue };
        let name = name.trim();
        if name.is_empty() || !name.chars().all(|c| c.is_alphanumeric() || c == '_') {
            continue;
        }
        // A real data buffer is always `double *` or `int *` in this corpus —
        // an allowlist, not a denylist, so a pointer this doesn't recognize is
        // excluded rather than silently swept in as a buffer. That is what a
        // sub-stream handle is too (a `_Stream *`, or the Dispatch tier's one
        // `void *sub`, type-erased and tagged by optInMAType): peek routes into
        // it by calling its own Peek, and Clone by calling its own Clone —
        // neither treats it as a buffer this frame indexes or memcpy's.
        let ty = ty.trim();
        if ty != "double" && ty != "int" {
            continue;
        }
        out.insert(name.to_string());
    }
    out
}

/// Every store into a handle buffer in `body`, as `(buffer, whole line)`, plus
/// the number of buffer subscripts the scan inspected to find them.
///
/// BOTH spellings, at an identifier boundary, the same rule [`mask_buffer_reads`]
/// carries: a peek binds each buffer's base to a local of the same name (#316),
/// so its subscripts are bare, and the qualified `sp->` a line does contain is
/// routinely INSIDE the index. Anchoring on that `sp->` left the peek half of
/// the sweep with nothing to look at while the update half kept the floor green.
fn buffer_stores(body: &str, buffers: &BTreeSet<String>) -> (Vec<(String, String)>, usize) {
    let mut out = Vec::new();
    let mut sites = 0usize;
    for line in body.lines() {
        let b: Vec<char> = line.chars().collect();
        let mut i = 0usize;
        while i < b.len() {
            if !(b[i].is_ascii_alphabetic() || b[i] == '_') {
                i += 1;
                continue;
            }
            // `sp->ring[` and `stream->ring[` in a frame, bare `ring[` in a peek.
            // Anything else dereferencing or continuing into the name is not it:
            // `foo_ring[` must not read as `ring`.
            let qualified = b[..i].ends_with(&['s', 'p', '-', '>'])
                || b[..i].ends_with(&['s', 't', 'r', 'e', 'a', 'm', '-', '>']);
            let bare = i == 0
                || !(b[i - 1].is_ascii_alphanumeric()
                    || b[i - 1] == '_'
                    || b[i - 1] == '>'
                    || b[i - 1] == '.');
            let mut n = i;
            while n < b.len() && (b[n].is_ascii_alphanumeric() || b[n] == '_') {
                n += 1;
            }
            if !(qualified || bare) || n >= b.len() || b[n] != '[' {
                i = n.max(i + 1);
                continue;
            }
            let name: String = b[i..n].iter().collect();
            if !buffers.contains(&name) {
                i = n;
                continue;
            }
            // Balance the index so `] =` is found on the real closing bracket.
            let mut depth = 0usize;
            let mut end = None;
            let mut k = n;
            while k < b.len() {
                match b[k] {
                    '[' => depth += 1,
                    ']' => {
                        depth -= 1;
                        if depth == 0 {
                            end = Some(k);
                            break;
                        }
                    }
                    _ => {}
                }
                k += 1;
            }
            let Some(end) = end else {
                i = n;
                continue;
            };
            sites += 1;
            let after: String = b[end + 1..].iter().collect();
            let after = after.trim_start();
            let is_store = after.starts_with('=') && !after.starts_with("==")
                || after.starts_with("+=")
                || after.starts_with("-=");
            if is_store {
                out.push((name, line.trim().to_string()));
            }
            i = end + 1;
        }
    }
    (out, sites)
}

/// The whole point: a peek frame stores into no handle buffer, in any tier.
///
/// Both directions are asserted — the update frames must between them carry the
/// stores this looks for, or an emitter that dropped every buffer would pass.
#[test]
fn a_peek_frame_stores_into_no_handle_buffer() {
    let mut peek_frames = 0usize;
    let mut peek_sites = 0usize;
    let mut update_stores = 0usize;
    let mut buffers_seen = 0usize;
    let (mut tape_peeks, mut tape_sites) = (0usize, 0usize);
    let mut offenders: Vec<String> = Vec::new();

    for name in common::discover_indicators() {
        let Some((func, enums)) = load(&name) else { continue };
        let src = stream_c(&func, &enums);
        let upper = func.name.to_uppercase();
        // The public entry too, so the two tiers that hand-roll it and emit no
        // frame of their own — Dispatch (MA) and PeriodBank (MAVP), both pure
        // delegation — are swept rather than silently skipped.
        let buffers = handle_buffers(&src, &upper);
        buffers_seen += buffers.len();
        let mut bodies: Vec<String> = Vec::new();
        if let Some(f) = body_of(&src, &format!("TA_{upper}_PeekImpl(")) {
            bodies.push(f);
        }
        // A tape peek's (#445) handle is `const`, which does not reach a buffer
        // behind a pointer field (HMA's `cb_dRing`).
        let tape_peek = body_of(&src, &format!("void TA_{upper}_PeekTape("));
        if let Some(f) = &tape_peek {
            tape_peeks += 1;
            let (stores, sites) = buffer_stores(f, &buffers);
            tape_sites += sites;
            for (buf, line) in stores {
                offenders.push(format!("{upper} tape peek: {buf} <- {line}"));
            }
        }
        bodies.push(
            body_of(&src, &format!("TA_RetCode TA_{upper}_Peek("))
                .unwrap_or_else(|| panic!("{upper} streams but emits no Peek")),
        );
        peek_frames += 1;
        for body in &bodies {
            let (stores, sites) = buffer_stores(body, &buffers);
            peek_sites += sites;
            for (buf, line) in stores {
                offenders.push(format!("{upper}: {buf} <- {line}"));
            }
        }
        if let Some(step) = body_of(&src, &format!("TA_{upper}_StepImpl(")) {
            update_stores += buffer_stores(&step, &buffers).0.len();
        }
    }

    assert!(
        common::sweep_filtered() || peek_frames >= 200,
        "only {peek_frames} peek entry points swept"
    );
    let registry = common::make_registry();
    let tape_set = common::discover_indicators().iter().filter(|n| registry.in_tape_set(n)).count();
    assert!(
        (common::sweep_filtered() || tape_set > 0) && tape_peeks == tape_set,
        "{tape_peeks} tape peek(s) swept for a tape set of {tape_set}"
    );
    assert!(
        common::sweep_filtered() || tape_sites > 0,
        "the tape peeks index no handle buffer, so the sweep saw nothing"
    );
    assert!(
        common::sweep_filtered() || buffers_seen > 150,
        "only {buffers_seen} handle buffer(s) found across the corpus, so the store scan \
         is looking for something that is not there"
    );
    assert!(
        common::sweep_filtered() || update_stores > 200,
        "the update frames carry only {update_stores} buffer stores, so the peek sweep \
         proves nothing"
    );
    // The floors above measure the update side and the handle. This one is the
    // only thing that says the PEEK scan looked at a subscript at all.
    assert!(
        common::sweep_filtered() || peek_sites > 150,
        "the peek frames offered only {peek_sites} buffer subscript(s) to inspect, so \
         the store scan is reading past them"
    );
    assert!(
        offenders.is_empty(),
        "a peek frame stores into a buffer the handle shares with the live stream \
         ({} site(s)):\n{}",
        offenders.len(),
        offenders.join("\n")
    );
}

/// A peek frame never drives a sub-stream's `Update`. That call is the composed
/// and dispatch tiers' only way to write the live handle — a sub-handle is a
/// heap pointer, so `const` on the outer one says nothing about it — and it
/// carries no subscript, so the store sweep above cannot see it.
#[test]
fn no_peek_entry_point_commits_a_sub_stream() {
    let mut with_subs = 0usize;
    let mut offenders: Vec<String> = Vec::new();
    for name in common::discover_indicators() {
        let Some((func, enums)) = load(&name) else { continue };
        let src = stream_c(&func, &enums);
        let upper = func.name.to_uppercase();
        let Some(peek) = body_of(&src, &format!("TA_RetCode TA_{upper}_Peek(")) else { continue };
        if peek.contains("_Peek(") {
            with_subs += 1;
        }
        for line in peek.lines() {
            if line.contains("_Update(") {
                offenders.push(format!("{upper}: {}", line.trim()));
            }
        }
    }
    assert!(
        common::sweep_filtered() || with_subs >= 12,
        "only {with_subs} peek entry point(s) drive a sub-stream, so this gate is not \
         watching the tiers it exists for"
    );
    assert!(
        offenders.is_empty(),
        "a peek entry point commits a sub-stream:\n{}",
        offenders.join("\n")
    );
}

/// Every exit from a `Peek` answers a code. The transition's own early exit —
/// the param-degenerate identity short-circuit — is valueless, because the
/// transition is `void`; inlined into `Peek` it would be a `return;` in a
/// function returning `TA_RetCode`, which C accepts with a warning and answers
/// with whatever was in the return register. Measured before the fix:
/// `EMA(1) stream Peek: retCode 2`.
#[test]
fn every_return_in_a_peek_answers_a_code() {
    let mut early_exits = 0usize;
    let mut with_short_circuit = 0usize;
    let mut offenders: Vec<String> = Vec::new();
    for name in common::discover_indicators() {
        let Some((func, enums)) = load(&name) else { continue };
        let src = stream_c(&func, &enums);
        let upper = func.name.to_uppercase();
        let Some(peek) = body_of(&src, &format!("TA_RetCode TA_{upper}_Peek(")) else { continue };
        // More than the tail return means the body carries an early exit — the
        // identity short-circuit, which is exactly where a valueless one lives.
        if peek.matches("return TA_SUCCESS;").count() > 1 {
            with_short_circuit += 1;
        }
        for line in peek.lines() {
            let l = line.trim();
            if l == "return;" {
                offenders.push(format!("{upper}: {l}"));
            } else if l.starts_with("return ") {
                early_exits += 1;
            }
        }
    }
    assert!(
        common::sweep_filtered() || (early_exits > 150 && with_short_circuit >= 5),
        "{early_exits} answered exit(s) over {with_short_circuit} function(s) with an \
         early exit — too few for this to be checking the shape the defect lived in"
    );
    assert!(
        offenders.is_empty(),
        "a Peek exits without answering a code:\n{}",
        offenders.join("\n")
    );
}

/// A peek frame carries no `TA_UNLIKELY`: what it would cost is a call per
/// peek, which no value gate sees.
#[test]
fn a_peek_frame_drops_the_rare_branch_hint() {
    let mut hinted_steps = 0usize;
    let mut offenders: Vec<String> = Vec::new();
    for name in common::discover_indicators() {
        let Some((func, enums)) = load(&name) else { continue };
        let src = stream_c(&func, &enums);
        let upper = func.name.to_uppercase();
        if body_of(&src, &format!("TA_{upper}_StepImpl(")).is_some_and(|b| b.contains("TA_UNLIKELY(")) {
            hinted_steps += 1;
        }
        for needle in [format!("TA_RetCode TA_{upper}_Peek("), format!("void TA_{upper}_PeekTape(")] {
            if body_of(&src, &needle).is_some_and(|b| b.contains("TA_UNLIKELY(")) {
                offenders.push(format!("{upper}: {needle}"));
            }
        }
    }
    assert!(
        common::sweep_filtered() || hinted_steps >= 5,
        "only {hinted_steps} update step(s) keep a hint, so this gate is not watching \
         the frames it exists for"
    );
    assert!(offenders.is_empty(), "a peek frame keeps TA_UNLIKELY:\n{}", offenders.join("\n"));
}


/// Replace every subscript of a handle buffer with one token, so two bodies
/// that differ only in which slot they name compare equal.
///
/// BOTH spellings, because a peek binds each buffer's BASE to a local of the
/// same name (issue #316) and then subscripts that: the same slot reads
/// `sp->ring[i]` in the update frame and `ring[i]` in the peek. Masking only
/// the qualified one leaves the two textually different wherever a buffer read
/// sits inside an expression the frames are compared on, which is what
/// [`unrewritten`] means when it says the buffers are already masked by there.
fn mask_buffer_reads(body: &str, buffers: &BTreeSet<String>) -> String {
    let b: Vec<char> = body.chars().collect();
    let mut out = String::with_capacity(body.len());
    let mut i = 0usize;
    // The index just past the closing bracket of the buffer subscript starting
    // at `at`, if that is what is there.
    let end_of_subscript = |at: usize| -> Option<usize> {
        let mut n = at;
        while n < b.len() && (b[n].is_ascii_alphanumeric() || b[n] == '_') {
            n += 1;
        }
        if n == at || n >= b.len() || b[n] != '[' {
            return None;
        }
        if !buffers.contains(&b[at..n].iter().collect::<String>()) {
            return None;
        }
        let mut depth = 0usize;
        let mut k = n;
        while k < b.len() {
            match b[k] {
                '[' => depth += 1,
                ']' => {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
                _ => {}
            }
            k += 1;
        }
        Some(k + 1)
    };
    while i < b.len() {
        let qualified = b[i..].starts_with(&['s', 'p', '-', '>']);
        // A bare name counts only where an identifier starts and nothing
        // dereferences into it: `foo_ring[i]` must not mask as `foo_<BUF>`, and
        // `stream->bank[i]` must stay whole rather than become `stream-><BUF>`.
        let bare = !qualified
            && (i == 0
                || !(b[i - 1].is_ascii_alphanumeric()
                    || b[i - 1] == '_'
                    || b[i - 1] == '>'
                    || b[i - 1] == '.'));
        let at = if qualified { i + 4 } else { i };
        if (qualified || bare) && at <= b.len() {
            if let Some(k) = end_of_subscript(at) {
                out.push_str("<BUF>");
                i = k;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    out
}

/// Collapse `(<idx> != pkSlotN) ? <read> : pkValN`, or `(<offset> != 0) ? ..`
/// for a window's own offset, down to `<read>` — the
/// inverse of the peek rewrite, so what is left is the expression update
/// renders. Per LINE, and only where the `pkSlotN` found is the comparison:
/// every peek body declares its shadows first, and a scan that started from a
/// declaration would find no comparison to unwind and collapse nothing.
fn undo_selects(line: &str) -> String {
    let mut s = line.to_string();
    while let Some((lo, hi, arm)) = leftmost_select(&s) {
        s = format!("{}{}{}", &s[..lo], arm, &s[hi..]);
    }
    s
}

/// The span of the leftmost select and the read it picks.
fn leftmost_select(s: &str) -> Option<(usize, usize, String)> {
    s.match_indices(") ? ").find_map(|(at, _)| {
        let last = s[..at].rsplit(' ').next().unwrap_or("");
        (last.starts_with("pkSlot") || s[..at].ends_with(" != 0")).then(|| select_closing_at(s, at)).flatten()
    })
}

/// The select whose comparison closes at `name_end`.
fn select_closing_at(s: &str, name_end: usize) -> Option<(usize, usize, String)> {
    let b = s.as_bytes();
    // Back to the `(` that opens the comparison.
    let mut depth = 0i32;
    let mut open = None;
    for k in (0..name_end).rev() {
        match b[k] {
            b')' => depth += 1,
            b'(' => {
                if depth == 0 {
                    open = Some(k);
                    break;
                }
                depth -= 1;
            }
            _ => {}
        }
    }
    let open = open?;
    // Past `) ? ` to the arm, then over the arm to ` : pkValN`.
    let arm_start = name_end + 4;
    let mut depth = 0i32;
    let mut colon = None;
    for (k, c) in b.iter().enumerate().skip(arm_start) {
        match *c {
            b'(' | b'[' => depth += 1,
            b')' | b']' => {
                if depth == 0 {
                    break;
                }
                depth -= 1;
            }
            b':' if depth == 0 => {
                colon = Some(k);
                break;
            }
            _ => {}
        }
    }
    let arm = s[arm_start..colon?].trim().to_string();
    if !s[colon? + 1..].trim_start().starts_with("pkVal") {
        return None;
    }
    let mut hi = colon? + s[colon?..].find("pkVal")?;
    while hi < b.len() && (b[hi].is_ascii_alphanumeric() || b[hi] == b'_') {
        hi += 1;
    }
    // The rewrite wraps the select in its own parens, and those must go with it
    // — but only when they ARE its own: `fabs(<select>)` opens and closes the
    // same way and taking that pair leaves the line unbalanced.
    let wrapped = open > 0
        && b[open - 1] == b'('
        && hi < b.len()
        && b[hi] == b')'
        && !(open >= 2 && (b[open - 2].is_ascii_alphanumeric() || b[open - 2] == b'_'));
    Some(if wrapped { (open - 1, hi + 1, arm) } else { (open, hi, arm) })
}

/// `(` minus `)` over `text`.
fn paren_balance(text: &str) -> i32 {
    text.bytes().map(|c| i32::from(c == b'(') - i32::from(c == b')')).sum()
}

/// A real `fma(` token at `i`, not the tail of a longer identifier.
fn fma_at(b: &[char], i: usize) -> bool {
    b[i..].starts_with(&['f', 'm', 'a', '('])
        && (i == 0 || !(b[i - 1].is_alphanumeric() || b[i - 1] == '_'))
}

/// Every `fma(...)` call `body` both opens and closes, in source order — one
/// nested in another call's arguments included, so the list is what the frame
/// fuses rather than what its outermost calls hide.
fn fma_calls(body: &str) -> Vec<String> {
    let b: Vec<char> = body.chars().collect();
    let mut out = Vec::new();
    for i in (0..b.len()).filter(|&i| fma_at(&b, i)) {
        let (mut depth, mut k) = (0usize, i + 3);
        while k < b.len() {
            match b[k] {
                '(' => depth += 1,
                ')' => depth -= 1,
                _ => {}
            }
            if depth == 0 {
                out.push(b[i..=k].iter().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" "));
                break;
            }
            k += 1;
        }
    }
    out
}

/// How many `fma(` `text` opens, closed or not.
fn fma_opens(text: &str) -> usize {
    let b: Vec<char> = text.chars().collect();
    (0..b.len()).filter(|&i| fma_at(&b, i)).count()
}

/// `line` split at its top-level assignment operator, as `(target, the
/// statement with its whitespace collapsed)`.
fn assignment(line: &str) -> Option<(String, String)> {
    let l = line.trim();
    let b: Vec<char> = l.chars().collect();
    let mut depth = 0i32;
    for (i, c) in b.iter().enumerate() {
        match c {
            '(' | '[' => depth += 1,
            ')' | ']' => depth -= 1,
            '=' if depth == 0 => {
                if b.get(i + 1) == Some(&'=') || (i > 0 && matches!(b[i - 1], '=' | '!' | '<' | '>')) {
                    return None;
                }
                let lhs: String = b[..i].iter().collect();
                let lhs = lhs.trim_end_matches(['+', '-', '*', '/', '&', '|', '^', '%', ' ']);
                let stmt = l.split_whitespace().collect::<Vec<_>>().join(" ");
                return (!lhs.is_empty()).then(|| (lhs.to_string(), stmt));
            }
            _ => {}
        }
    }
    None
}

/// Every `fma(...)` in `body` keyed to the target of the assignment carrying
/// it. `<expr>` names a call that sits in no assignment.
fn fma_sites(body: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for line in body.lines() {
        let calls = fma_calls(line);
        if calls.is_empty() {
            continue;
        }
        let lhs = assignment(line).map_or_else(|| "<expr>".to_string(), |(t, _)| t);
        out.extend(calls.into_iter().map(|c| (lhs.clone(), c)));
    }
    out
}

/// The statements of `body` assigning one of `targets`, in order.
fn assignments_to(body: &str, targets: &BTreeSet<String>) -> Vec<String> {
    body.lines()
        .filter_map(assignment)
        .filter_map(|(t, s)| targets.contains(&t).then_some(s))
        .collect()
}

/// A frame body with the peek rewrite undone: buffer subscripts masked to one
/// token, selects collapsed to the arm update renders, and the handle
/// qualifier dropped from what is left. Answers how many statements each of
/// the last two touched, which is the only thing that says they ran.
///
/// Dropping `sp->` is what makes the two frames comparable at all: peek binds
/// every field it writes to a local of the same name, and update binds the
/// elected ones, so the same site is spelled `sp->x` in one body and `x` in
/// the other. It is the same equivalence [`fma::stream_base`] classifies by,
/// applied to BOTH bodies rather than to one, and the buffers are already
/// masked by here, so nothing but a scalar field carries the prefix.
fn unrewritten(body: &str, buffers: &BTreeSet<String>) -> (String, usize, usize, usize, usize) {
    let masked = mask_buffer_reads(body, buffers);
    let (mut collapsed, mut unbalanced, mut unqualified, mut binds) = (0, 0, 0, 0usize);
    let out: Vec<String> = masked
        .lines()
        .map(|l| {
            let u = undo_selects(l);
            collapsed += usize::from(u != l);
            // The collapse removes matched pairs, so it cannot move the line's
            // balance. A count of CHANGED lines cannot tell a working collapse
            // from one that corrupts a fifth of them; this can.
            unbalanced += usize::from(paren_balance(&u) != paren_balance(l));
            let q = u.replace("sp->", "");
            if is_self_bind(&q) {
                binds += 1;
                return String::new();
            }
            // Counted AFTER the binds are gone: every seed carries the
            // qualifier, so counting first made this a restatement of `binds`
            // and left it unable to fail for the reason it states.
            unqualified += usize::from(q != u);
            q
        })
        .collect();
    (out.join("\n"), collapsed, unbalanced, unqualified, binds)
}

/// `x = x;` — what an elected or localized scalar's bind collapses to once the
/// qualifier is gone. It carries no arithmetic, and only one of the two frames
/// emits it for any given field, so it has to go before the frames are compared
/// statement by statement.
fn is_self_bind(line: &str) -> bool {
    let l = line.trim().trim_end_matches(';');
    let Some((a, b)) = l.split_once('=') else { return false };
    if b.starts_with('=') || a.ends_with(['+', '-', '*', '/', '&', '|', '^', '%', '!', '<', '>', '=']) {
        return false;
    }
    !a.trim().is_empty() && a.trim() == b.trim()
}

/// Whether `small` is a subsequence of `big`, answering the index in `small`
/// that ran out of matches.
fn subsequence<T: PartialEq>(small: &[T], big: &[T]) -> Result<(), usize> {
    let mut rest = big;
    for (i, s) in small.iter().enumerate() {
        match rest.iter().position(|x| x == s) {
            Some(k) => rest = &rest[k + 1..],
            None => return Err(i),
        }
    }
    Ok(())
}

/// No C peek copies the handle: it binds the caller's own, `const`.
///
/// Structural, because no value gate can see it — a peek that copied and then
/// wrote the copy would still answer correctly, which is what the whole-struct
/// copy this replaces did. The `const` is the second half:
/// with it, a frame that stored through `sp` is a compile error rather than a
/// store into memory nobody reads, so the sweep for un-localized writes is the
/// C compiler and does not belong here. What this pins is that the binding is
/// still the one the compiler can enforce.
///
/// Three shapes declare no `sp`, and all three are told apart by SHAPE, not by
/// name: a DISPATCHER delegates to a sub-handle's own `Peek` and runs no frame
/// (MA and MAVP); a STATELESS frame computes from its bar arguments alone and
/// has no handle to read; anything else reaching the handle without the `const`
/// binding is the defect, whatever it spells the access.
#[test]
fn no_c_peek_copies_the_handle() {
    let (mut swept, mut frames, mut dispatchers) = (0usize, 0usize, 0usize);
    let mut stateless = 0usize;
    let (mut fixtures, mut bounded) = (0usize, 0usize);
    let mut offenders: Vec<String> = Vec::new();
    for name in common::discover_indicators() {
        let Some((func, enums)) = load(&name) else { continue };
        let src = stream_c(&func, &enums);
        let upper = func.name.to_uppercase();
        let Some(peek) = body_of(&src, &format!("TA_RetCode TA_{upper}_Peek(")) else { continue };
        swept += 1;
        // A `synth<n>` fixture is a construct probe scripts/synth_gate.py
        // copies into input/, never a shipped function.
        let fixture = name.starts_with("synth");
        fixtures += usize::from(fixture);
        let bind = format!("const struct TA_{upper}_Stream *sp = stream;");
        if peek.contains(&bind) {
            frames += 1;
        } else if names_word(&peek, "sp") {
            offenders.push(format!("{upper}: names `sp` without binding it to the caller's handle"));
        } else if peek.contains("_Peek(") || peek.contains("_PeekTape(") {
            dispatchers += 1;
        } else if peek.contains("->") {
            offenders.push(format!(
                "{upper}: reaches the handle without the `const` binding, so the compiler \
                 cannot enforce that the frame commits nothing"
            ));
        } else {
            stateless += 1;
        }
        // The declared fixed-size arrays of this frame, read off the emitted
        // declaration so a period-sized buffer can never qualify.
        let arrays: BTreeSet<&str> = peek
            .lines()
            .map(str::trim)
            .filter_map(|l| l.strip_suffix(';'))
            .filter_map(|d| d.split_once(' '))
            .filter(|(ty, _)| matches!(*ty, "double" | "int"))
            .filter_map(|(_, rest)| rest.split_once('['))
            .filter_map(|(n, dim)| dim.strip_suffix(']').map(|d| (n, d)))
            .filter(|(_, d)| !d.is_empty() && d.chars().all(|c| c.is_ascii_digit()))
            .map(|(n, _)| n)
            .collect();
        for l in peek.lines().map(str::trim) {
            if l.contains("_Stream scratch") || l.contains("= *stream") {
                offenders.push(format!("{upper}: copies the handle: {l}"));
            }
            let Some(args) = l.strip_prefix("memcpy( ").and_then(|r| r.strip_suffix(" );")) else {
                continue;
            };
            // The one copy the contract allows: a fixed-size array field bound
            // to a local of the same name. Bounded by the indicator, never by
            // the period — and still an offender for a SHIPPED function, where
            // the emitter is expected to shadow the write in place instead.
            let f: Vec<&str> = args.split(", ").collect();
            let legal = f.len() == 3
                && arrays.contains(f[0])
                && f[1] == format!("sp->{}", f[0])
                && f[2] == format!("sizeof({})", f[0]);
            if !legal {
                offenders.push(format!("{upper}: copies the handle: {l}"));
            } else if fixture {
                bounded += 1;
            } else {
                offenders.push(format!(
                    "{upper}: a SHIPPED peek binds the array field {} by copy rather than \
                     shadowing the write in place — decide whether the shadow set should \
                     widen to reach it, do not just exempt it here",
                    f[0]
                ));
            }
        }
    }
    assert!(common::sweep_filtered() || swept >= 200, "only {swept} peek(s) swept");
    assert_eq!(
        frames + dispatchers + stateless,
        swept,
        "{frames} frame(s) + {dispatchers} dispatcher(s) + {stateless} stateless do not account \
         for {swept} peek(s)"
    );
    let delegating = ["ma", "mavp"].iter().filter(|n| common::swept(n)).count();
    assert_eq!(
        dispatchers, delegating,
        "{dispatchers} peek(s) delegate — MA and MAVP are the two"
    );
    assert!(
        common::sweep_filtered() || stateless > 0,
        "no peek computes from its bars alone — the arm that must NOT bind `sp` is unreachable \
         and this sweep no longer says the binding follows the frame's actual reads"
    );
    assert!(offenders.is_empty(), "a C peek copies the handle:\n{}", offenders.join("\n"));
    // The shipped corpus reaches the bounded copy never, so its arm proves
    // nothing without the fixtures — assert it only where it can fire.
    if fixtures > 0 {
        assert!(
            bounded > 0,
            "{fixtures} fixture(s) swept and none bound a fixed-size array field — the \
             one legal copy is dead code and this sweep proves nothing about it"
        );
    }
}

/// No peek frame reads `sp->x` where it has bound a local `x` in scope.
///
/// This is the one defect the fusion sweep below cannot see, and it exists
/// BECAUSE of that sweep: `unrewritten` drops the handle qualifier from both
/// bodies so the two frames can be compared statement by statement, which makes
/// `x` (the frame's running value) and `sp->x` (the caller's, one bar behind)
/// the same text. A frame that read the field where it meant the local would
/// answer a stale bar, bitwise, and only the nightly peek-vs-update leg would
/// say so.
///
/// SCOPE-AWARE, not a whole-body scan: a dual-mode frame declares each arm's
/// locals inside that arm's block, and `MINUS_DI`/`PLUS_DI` legitimately read
/// `sp->prevClose` in the arm that does not bind it. Keying on the body would
/// call those four lines offenders.
///
/// The bind itself is the one exempt shape — `x = sp->x;` and the array form
/// `memcpy( x, sp->x, sizeof(x) );` are how the local gets its value.
#[test]
fn no_peek_frame_reads_a_field_it_has_bound() {
    let (mut swept, mut binds, mut reads) = (0usize, 0usize, 0usize);
    let mut offenders: Vec<String> = Vec::new();
    for name in common::discover_indicators() {
        let Some((func, enums)) = load(&name) else { continue };
        let src = stream_c(&func, &enums);
        let upper = func.name.to_uppercase();
        let Some(peek) = body_of(&src, &format!("TA_RetCode TA_{upper}_Peek(")) else { continue };
        swept += 1;
        let mut scopes: Vec<BTreeSet<String>> = vec![BTreeSet::new()];
        for raw in peek.lines() {
            let l = raw.trim();
            for local in declared_scalars(l) {
                scopes.last_mut().expect("one scope always open").insert(local);
            }
            // A fixed-size array local: `int ring[4];`.
            if let Some(d) = l.strip_suffix(';') {
                if let Some((ty, rest)) = d.split_once(' ') {
                    if matches!(ty, "double" | "int") {
                        if let Some((n, dim)) = rest.split_once('[') {
                            if dim.strip_suffix(']').is_some_and(|k| {
                                !k.is_empty() && k.chars().all(|c| c.is_ascii_digit())
                            }) {
                                scopes.last_mut().expect("one scope always open").insert(n.to_string());
                            }
                        }
                    }
                }
            }
            let bound = |n: &str| scopes.iter().any(|s| s.contains(n));
            let flat = l.replace(' ', "");
            for (i, _) in l.match_indices("sp->") {
                let rest = &l[i + 4..];
                let end = rest
                    .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                    .unwrap_or(rest.len());
                let field = &rest[..end];
                if field.is_empty() || !bound(field) {
                    continue;
                }
                binds += 1;
                let seed = flat == format!("{field}=sp->{field};")
                    || flat == format!("memcpy({field},sp->{field},sizeof({field}));");
                if !seed {
                    offenders.push(format!("{upper}: reads sp->{field} with a local {field} in scope: {l}"));
                }
            }
            for c in l.chars() {
                match c {
                    '{' => scopes.push(BTreeSet::new()),
                    '}' => {
                        scopes.pop();
                        if scopes.is_empty() {
                            scopes.push(BTreeSet::new());
                        }
                    }
                    _ => {}
                }
            }
            reads += l.matches("sp->").count();
        }
    }
    assert!(common::sweep_filtered() || swept >= 200, "only {swept} peek(s) swept");
    assert!(
        common::sweep_filtered() || (reads > 700 && binds > 400),
        "{reads} `sp->` read(s) over {binds} that name a bound local — too few for this \
         to be measuring anything"
    );
    assert!(offenders.is_empty(), "a peek frame reads what it has bound:\n{}", offenders.join("\n"));
}

/// The hardware-FMA clones on `Peek`, `Update` and the open tier are attached
/// by a TEXT search (`c_stream::mark_fma_multiversion`) that returns silently
/// when a signature or a closing brace moves, so a rename drops a clone with
/// every value gate still green -- the tier keeps calling libm and only a
/// benchmark would notice. Pinned both ways: Peek is attributed exactly when it
/// fuses, Update exactly when its step does, and that step is force-inlined
/// into it exactly then; a fused `_OpenImpl` outside the candlesticks is
/// force-inlined and reached only through its two frames, from both seams.
#[test]
fn a_fused_per_bar_tier_carries_the_fma_multiversion_attribute() {
    let (mut peeks, mut steps, mut opens) = (0usize, 0usize, 0usize);
    let (mut fused_peeks, mut fused_steps, mut fused_opens) = (0usize, 0usize, 0usize);
    let mut drifted: Vec<String> = Vec::new();
    let attributed = |src: &str, at: usize| {
        let line = src[..at].rfind('\n').map_or(0, |i| i + 1);
        src[..line].ends_with("TA_FMA_MULTIVERSION\n")
    };

    for name in common::discover_indicators() {
        let Some((func, enums)) = load(&name) else { continue };
        let src = stream_c(&func, &enums);
        let upper = func.name.to_uppercase();

        // A streamed arm's entries are inlined into the public ones, whose
        // clones then carry its fused step.
        let arm_fuses = |entry: &str| {
            let sig = format!(" TA_{upper}_ARM_{entry}(");
            let Some(at) = src.find(&sig) else { return false };
            let line = &src[src[..at].rfind('\n').map_or(0, |i| i + 1)..at];
            assert!(line.starts_with("static TA_FMA_STEP_INLINE "), "{upper} arm {entry} is not inlined: {line}");
            let step = if entry == "Update" { format!(" TA_{upper}_ARM_StepImpl(") } else { sig };
            body_of(&src, &step).is_some_and(|b| b.contains("fma("))
        };

        let sig = format!("TA_RetCode TA_{upper}_Peek(");
        if let (Some(at), Some(body)) = (src.find(&sig), body_of(&src, &sig)) {
            peeks += 1;
            let (fuses, has_attr) = (body.contains("fma(") || arm_fuses("Peek"), attributed(&src, at));
            fused_peeks += usize::from(fuses);
            if fuses != has_attr {
                drifted.push(format!("{upper} Peek (fuses={fuses}, attributed={has_attr})"));
            }
        }

        // The definition precedes every call, so the first mention is it.
        let step = format!(" TA_{upper}_StepImpl(");
        let upd = format!("TA_RetCode TA_{upper}_Update(");
        if let (Some(st), Some(body), Some(at)) = (src.find(&step), body_of(&src, &step), src.find(&upd)) {
            steps += 1;
            let fuses = body.contains("fma(");
            let line = &src[src[..st].rfind('\n').map_or(0, |i| i + 1)..st];
            let inlined = line.starts_with("static TA_FMA_STEP_INLINE ");
            let has_attr = attributed(&src, at);
            fused_steps += usize::from(fuses);
            if (fuses || arm_fuses("Update")) != has_attr || fuses != inlined {
                drifted.push(format!(
                    "{upper} Update (step fuses={fuses}, step inlined={inlined}, attributed={has_attr})"
                ));
            }
        }

        let open = format!(" TA_{upper}_OpenImpl(");
        if let (Some(at), Some(body)) = (src.find(&open), body_of(&src, &open)) {
            opens += 1;
            // An open not behind FMA frames keeps only its checks in `_OpenImpl`
            // and its numerics in `_OpenBody`; either one fusing is the open fusing.
            let fuses = body.contains("fma(")
                || body_of(&src, &format!(" TA_{upper}_OpenBody(")).is_some_and(|b| b.contains("fma("));
            let line = &src[src[..at].rfind('\n').map_or(0, |i| i + 1)..at];
            let inlined = line.starts_with("static TA_FMA_STEP_INLINE ");
            // The definition, then one call per frame: the two around the
            // body and the public Open's sink frame. A seam names both body
            // frames; the public Open names its sink frame.
            let direct = src.matches(&open).count();
            let framed = |suffix: &str| src.matches(&format!(" TA_{upper}_OpenImpl{suffix}(")).count();
            let shape = (direct, framed("Fma"), framed("Plain"));
            let attributed = src.contains(&format!("\nTA_FMA_OPEN_CLONE static TA_RetCode TA_{upper}_OpenImplFma("))
                && src.contains(&format!("\nTA_FMA_OPEN_PLAIN static TA_RetCode TA_{upper}_OpenImplPlain("));
            let sunk = src.contains(&format!("\nTA_FMA_OPEN_CLONE static TA_RetCode TA_{upper}_OpenSinkFma("));
            let picked = src.matches(&format!(" TA_FMA_AVAILABLE ? TA_{upper}_OpenImplFma(")).count();
            let sink_picked = src.matches(&format!("   return TA_FMA_AVAILABLE ? TA_{upper}_OpenSinkFma(")).count();
            fused_opens += usize::from(fuses);
            if fuses != inlined
                || fuses != attributed
                || fuses != sunk
                || picked != if fuses { 2 } else { 0 }
                || sink_picked != usize::from(fuses)
                || shape != if fuses { (4, 3, 3) } else { (3, 0, 0) }
            {
                drifted.push(format!("{upper} Open (fuses={fuses}, inlined={inlined}, calls={shape:?})"));
            }
        }
    }

    assert!(drifted.is_empty(), "TA_FMA_MULTIVERSION drifted from the fused tiers: {drifted:?}");
    assert!(
        common::sweep_filtered() || opens >= 150,
        "only {opens} `_OpenImpl` rendered -- the signature moved"
    );
    assert!(
        common::sweep_filtered() || fused_opens > 0,
        "no `_OpenImpl` fuses, so this sweep proved nothing about the open tier"
    );
    assert!(
        common::sweep_filtered() || peeks >= 200,
        "only {peeks} peek frame(s) rendered -- the signature moved"
    );
    assert!(
        common::sweep_filtered() || steps >= 200,
        "only {steps} step(s) paired with an Update -- a signature moved"
    );
    assert!(
        common::sweep_filtered() || fused_peeks > 0,
        "no peek fuses, so this sweep proved nothing about Peek"
    );
    assert!(
        common::sweep_filtered() || fused_steps > 0,
        "no step fuses, so this sweep proved nothing about Update"
    );
}

/// Peek renders every multiply-add it still EVALUATES exactly as update renders
/// it, and fuses nothing update does not.
///
/// Whether a site survived is decided from the peek text by the assignment
/// TARGET — nothing done to the expression moves it — because one list cannot
/// answer both halves:
///
/// - **Order, and no fusion of peek's own.** Peek's calls are a subsequence of
///   update's, arguments and all. A count is blind to a product moving across
///   the fusion boundary, which `canonicalize_accumulator_add` can do on its
///   own: it matches the accumulator by raw string equality against the target,
///   and the peek rewrite is what first changes one (`buf[k]` -> `pkValN`).
/// - **Deletion accounting.** For every target update fuses into, the
///   statements peek still assigns to it are a subsequence of update's BY WHOLE
///   STATEMENT. Neither the leg above nor pairing each call with its target can
///   carry this: unfusing a site DELETES it from a list of calls, leaving a
///   subsequence, which is green on exactly the divergence this exists for.
///
/// A subsequence and not a prefix because peek stops at its last output store
/// and then drops every store to a temp nothing reads, so the sites it no
/// longer evaluates go missing from the MIDDLE. Nothing is given up: the frozen
/// `stream_fma` sets guard both frames, so a deletion cannot re-classify a site
/// peek still evaluates, and the second leg is what proves a site was deleted
/// rather than unfused.
///
/// Three shapes are refused rather than handled, all absent today: an `fma(`
/// that does not close on its own line, which the per-line keying would
/// mis-read; a multiply-add stored into a buffer slot, whose target the peek
/// rewrite renames, so the anchor could not follow it; and a call in no
/// assignment, which has no anchor and so must survive verbatim.
#[test]
fn a_peek_frame_fuses_every_multiply_add_it_still_evaluates() {
    let (mut pairs, mut fusing, mut sites, mut anchors) = (0usize, 0usize, 0usize, 0usize);
    let (mut aligned, mut unanchored, mut collapsed) = (0usize, 0usize, 0usize);
    let (mut unqualified_step, mut unqualified_peek) = (0usize, 0usize);
    let (mut binds_step, mut binds_peek) = (0usize, 0usize);
    let mut rare_arms = 0usize;
    let mut refused: Vec<String> = Vec::new();
    let mut mismatches: Vec<String> = Vec::new();

    for name in common::discover_indicators() {
        let Some((func, enums)) = load(&name) else { continue };
        let src = stream_c(&func, &enums);
        let upper = func.name.to_uppercase();
        // The older value of two slots, under the name Peek binds it to.
        let src = src.replace("sp->prevMASlots[sp->left & 1]", "sp->backMA");
        let (Some(mut step), Some(peek)) = (
            body_of(&src, &format!("TA_{upper}_StepImpl(")),
            body_of(&src, &format!("TA_RetCode TA_{upper}_Peek(")),
        ) else {
            continue;
        };
        // Update runs a period of 1 out of line; Peek holds it ahead of the step.
        if let Some(rare) = body_of(&src, &format!("TA_RetCode TA_{upper}_UpdateEvent(")).filter(|b| !b.contains("_StepImpl(")) {
            step.insert_str(0, &rare);
            rare_arms += 1;
        }
        pairs += 1;
        let buffers = handle_buffers(&src, &upper);
        let (u, _, ub_step, q_step, b_step) = unrewritten(&step, &buffers);
        let (p, n, ub_peek, q_peek, b_peek) = unrewritten(&peek, &buffers);
        collapsed += n;
        unqualified_step += q_step;
        unqualified_peek += q_peek;
        binds_step += b_step;
        binds_peek += b_peek;
        if ub_step + ub_peek > 0 {
            refused.push(format!("{upper}: undoing a select left {} line(s) unbalanced", ub_step + ub_peek));
        }
        for body in [&u, &p] {
            for line in body.lines().filter(|l| fma_opens(l) != fma_calls(l).len()) {
                refused
                    .push(format!("{upper}: an `fma(` does not close on its line: {}", line.trim()));
            }
        }

        let us = fma_sites(&u);
        let ps = fma_sites(&p);
        sites += us.len();
        if us.is_empty() {
            // The anchors below are update's fused targets, so a frame with
            // none skips every leg — and peek fusing where update does not is
            // the one direction that needs no anchor to see.
            if !ps.is_empty() {
                mismatches.push(format!("{upper}: peek fuses {ps:?} where update fuses nothing"));
            }
            continue;
        }
        fusing += 1;
        let targets: BTreeSet<String> =
            us.iter().filter(|(t, _)| t != "<expr>").map(|(t, _)| t.clone()).collect();
        if targets.contains("<BUF>") || targets.iter().any(|t| t.starts_with("pkVal")) {
            refused.push(format!("{upper}: a multiply-add is stored into a buffer slot"));
        }
        anchors += targets.len();
        let calls = |v: &[(String, String)], want: bool| -> Vec<String> {
            v.iter().filter(|(t, _)| (t == "<expr>") == want).map(|(_, c)| c.clone()).collect()
        };
        let (uf, pf) = (calls(&us, false), calls(&ps, false));
        let (uc, pc) = (calls(&us, true), calls(&ps, true));
        unanchored += uc.len();
        let ua = assignments_to(&u, &targets);
        let pa = assignments_to(&p, &targets);
        aligned += pa.len();

        if let Err(i) = subsequence(&pf, &uf) {
            mismatches.push(format!(
                "{upper}: peek fuses `{}`, which is not update's next site\n    update: {uf:?}\n    peek:   {pf:?}",
                pf[i]
            ));
        } else if let Err(i) = subsequence(&pa, &ua) {
            mismatches.push(format!(
                "{upper}: peek evaluates `{}`, which update does not render that way\n    update: {ua:?}\n    peek:   {pa:?}",
                pa[i]
            ));
        } else if uc != pc {
            mismatches.push(format!(
                "{upper}: a multiply-add in no assignment differs\n    update: {uc:?}\n    peek:   {pc:?}"
            ));
        }
    }

    assert!(refused.is_empty(), "a shape this gate cannot anchor:\n{}", refused.join("\n"));
    assert!(common::sweep_filtered() || rare_arms >= 10, "{rare_arms} step(s) with an out-of-line period of 1");
    assert!(
        common::sweep_filtered()
            || (pairs >= 170 && fusing >= 25 && sites >= 110 && anchors >= 80 && unanchored >= 4),
        "{pairs} frame pair(s), {fusing} fusing, {sites} update site(s) over {anchors} \
         target(s), {unanchored} unanchored — too few for this to be measuring anything"
    );
    assert!(
        common::sweep_filtered() || (aligned >= 140 && collapsed >= 150),
        "{aligned} peek statement(s) aligned on a fused target and {collapsed} select(s) \
         collapsed — each leg needs its own floor, or one can go dead while the other \
         reads green"
    );
    assert!(
        common::sweep_filtered() || (unqualified_step >= 900 && unqualified_peek >= 700),
        "{unqualified_step} update and {unqualified_peek} peek line(s) still read state \
         through `sp->` after their binds were dropped — a frame that read none would \
         make the comparisons above trivially equal"
    );
    assert!(
        common::sweep_filtered() || (binds_step >= 40 && binds_peek >= 200),
        "{binds_step} update and {binds_peek} peek bind(s) dropped — the frames carry one \
         per elected and per localized scalar, and dropping none would mean the \
         unqualification above never fired"
    );
    assert!(
        mismatches.is_empty(),
        "a peek frame does not render a multiply-add the way its update frame does, which \
         is a silent ~1 ULP divergence in a comparison that must be bitwise:\n{}",
        mismatches.join("\n")
    );
}

/// The mirror buffers and the composed tier's `peekMode` are gone, and nothing
/// re-grows them: both existed only to let ONE step body serve both frames.
#[test]
fn no_tier_carries_a_peek_mirror_or_a_routing_flag() {
    // A pure-absence sweep reads the same whether it examined 176 functions or
    // none, which is why every test here counts what it looked at.
    let mut swept = 0usize;
    for name in common::discover_indicators() {
        let Some((func, enums)) = load(&name) else { continue };
        swept += 1;
        let src = stream_c(&func, &enums);
        assert!(
            !src.contains("Mirror"),
            "{}: a peek scratch mirror is a per-handle copy of every buffer, which is \
             what the peek frame exists to retire",
            func.name
        );
        assert!(
            !src.contains("peekMode"),
            "{}: routing one step body between frames costs `update` a branch per \
             sub-call — the peek frame is its own body now",
            func.name
        );
    }
    assert!(common::sweep_filtered() || swept >= 200, "only {swept} function(s) examined");
}

/// ZLEMA is the whole mechanism in one function: the degenerate `cap == 0`
/// store (period 2, lag 0) is loaded back by the trailing read (`ringPos` is 0
/// exactly then), so it becomes a shadow and that read becomes a select; the
/// tail push is loaded by nothing, so it is deleted rather than shadowed.
#[test]
fn zlema_shadows_the_store_its_own_bar_reads_and_deletes_the_one_it_does_not() {
    let (func, enums) = load("zlema").expect("ZLEMA streams");
    let src = stream_c(&func, &enums);
    let peek = body_of(&src, "TA_RetCode TA_ZLEMA_Peek(").expect("ZLEMA has a Peek");
    let step = body_of(&src, "TA_ZLEMA_StepImpl(").expect("ZLEMA has an update frame");

    assert_eq!(
        step.matches("sp->ring_trailingIdx_inReal[").count(),
        3,
        "update reads the trailing slot and stores twice (the cap-0 guard and the \
         tail push): {step}"
    );
    assert!(
        peek.contains("pkSlot0 = 0;") && peek.contains("pkVal0 = inReal;"),
        "the cap-0 guard becomes a shadow: {peek}"
    );
    // The base is bound (`ring_trailingIdx_inReal = sp->ring_trailingIdx_inReal;`)
    // and the cursor is not, so the two operands of the select are spelled
    // differently — which is the point of pinning the whole expression here.
    assert!(
        peek.contains("ring_trailingIdx_inReal = sp->ring_trailingIdx_inReal;"),
        "the buffer base is bound once rather than reloaded per read: {peek}"
    );
    assert!(
        peek.contains(
            "(sp->ringPos_trailingIdx != pkSlot0) ? ring_trailingIdx_inReal[sp->ringPos_trailingIdx] : pkVal0"
        ),
        "the trailing read selects the shadow, with the array in the THEN arm so the \
         operand classifies as it does in update: {peek}"
    );
    assert!(
        !peek.contains("pkSlot1"),
        "the tail push is loaded by nothing this bar, so it is deleted, not shadowed: {peek}"
    );
    assert_eq!(
        peek.matches("ring_trailingIdx_inReal[").count(),
        1,
        "exactly one load survives, and it is a load: {peek}"
    );
    assert_eq!(
        peek.matches("sp->ring_trailingIdx_inReal").count(),
        1,
        "and the only mention of the FIELD is the bind: {peek}"
    );
}

/// A ring proved to lag by at least one bar never holds the current bar: no
/// guard in update, no shadow in Peek, and Open rejects a capacity below 1.
#[test]
fn a_ring_proved_to_lag_takes_no_guard_and_no_select() {
    let (func, enums) = load("mom").expect("MOM streams");
    let src = stream_c(&func, &enums);
    let peek = body_of(&src, "TA_RetCode TA_MOM_Peek(").expect("MOM has a Peek");
    let step = body_of(&src, "TA_MOM_StepImpl(").expect("MOM has an update frame");
    assert!(!step.contains("sp->ringCap_trailingIdx == 0"), "{step}");
    assert!(!peek.contains("pkSlot"), "{peek}");
    assert!(src.contains("sp->ringCap_trailingIdx < 1 ||"), "Open keeps the proof honest");
}

/// A tape peek shadows the bar at lag 0: a proven ring never reads it, a
/// window read can.
#[test]
fn a_tape_peek_drops_only_the_proven_ring_select() {
    let (func, enums) = load("hma").expect("HMA streams");
    let src = stream_c(&func, &enums);
    let tape = body_of(&src, "void TA_HMA_PeekTape(").expect("HMA has a tape peek");
    for v in ["trailingIdxFull", "trailingIdxHalf"] {
        assert!(tape.contains(&format!("= tape[(tapeBase - sp->ringCap_{v}) & tapeMask];")), "{v}: {tape}");
    }
    for j in ["jFull", "jHalf"] {
        assert!(tape.contains(&format!("(((tapeBase - {j}) & tapeMask) != pkSlot0)")), "{j}: {tape}");
    }
}

/// TRIMA returns early at a period of 1, the one period where its odd arm would
/// reach a lag of 0: neither arm takes a guard or a peek select.
#[test]
fn trima_drops_the_guard_in_both_arms_past_its_period_one_return() {
    let (func, enums) = load("trima").expect("TRIMA streams");
    let src = stream_c(&func, &enums);
    let step = body_of(&src, "TA_TRIMA_StepImpl(").expect("TRIMA has an update frame");
    for v in ["trailingIdx", "middleIdx"] {
        assert!(!step.contains(&format!("sp->ringCap_{v} == 0")), "{v}: {step}");
        assert_eq!(src.matches(&format!("sp->ringCap_{v} < 0 ||")).count(), 0, "{v}");
        assert_eq!(src.matches(&format!("sp->ringCap_{v} < 1 ||")).count(), 2, "{v}");
    }
    let tape = body_of(&src, "void TA_TRIMA_PeekTape(").expect("TRIMA has a tape peek");
    assert!(tape.matches("= tape[").count() == 4 && !tape.contains("pkSlot"), "{tape}");
}

/// The handle's fixed-size REAL accumulator fields — the set
/// `transition_buffers_with_state_arrays` offers. `handle_buffers` above cannot
/// see them: it keys on `*`, and these are in the struct.
fn handle_accumulators(src: &str, upper: &str) -> BTreeSet<String> {
    let Some(body) = body_of(src, &format!("struct TA_{upper}_Stream {{")) else {
        return BTreeSet::new();
    };
    let mut out = BTreeSet::new();
    for line in body.lines() {
        let l = line.trim().trim_end_matches(';');
        if l.contains('*') || !l.ends_with(']') || !l.starts_with("double ") {
            continue;
        }
        let Some((decl, size)) = l.rsplit_once('[') else { continue };
        if !size.trim_end_matches(']').chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        let Some((_, name)) = decl.rsplit_once(' ') else { continue };
        if !name.is_empty() && name.chars().all(|c| c.is_alphanumeric() || c == '_') {
            out.insert(name.to_string());
        }
    }
    out
}

/// A peek frame deletes EVERY accumulator store, so Java and C# have nothing
/// to copy the field for. A function that lands one the frame must keep fails
/// here rather than quietly reintroducing a copy per peek.
#[test]
fn a_peek_frame_deletes_every_accumulator_store() {
    let mut with_accumulators = 0usize;
    let mut step_stores = 0usize;
    let mut peek_sites = 0usize;
    let mut unhandled: Vec<String> = Vec::new();
    let mut kept: Vec<String> = Vec::new();

    for name in common::discover_indicators() {
        let Some((func, enums)) = load(&name) else { continue };
        let src = stream_c(&func, &enums);
        let upper = func.name.to_uppercase();
        let accs = handle_accumulators(&src, &upper);
        if accs.is_empty() {
            continue;
        }
        let Some(peek) = body_of(&src, &format!("TA_RetCode TA_{upper}_Peek(")) else {
            unhandled.push(format!("{upper}: holds an accumulator but emits no Peek"));
            continue;
        };
        // Reported, not skipped: no such handle exists today.
        let Some(step) = body_of(&src, &format!("TA_{upper}_StepImpl(")) else {
            unhandled.push(format!("{upper}: holds an accumulator but emits no StepImpl"));
            continue;
        };
        let stored = buffer_stores(&step, &accs).0.len();
        if stored == 0 {
            continue; // nothing for the frame to delete
        }
        with_accumulators += 1;
        step_stores += stored;
        let (left, sites) = buffer_stores(&peek, &accs);
        peek_sites += sites;
        if !left.is_empty() {
            kept.push(format!("{upper}: {} accumulator store(s)", left.len()));
        }
    }

    assert!(unhandled.is_empty(), "unswept handle(s):\n{}", unhandled.join("\n"));
    assert!(
        common::sweep_filtered() || with_accumulators >= 21,
        "only {with_accumulators} function(s) store into a fixed-size accumulator, so this \
         sweep is looking for something that is not there"
    );
    assert!(
        common::sweep_filtered() || step_stores >= 60,
        "the update frames carry only {step_stores} accumulator store(s), so the peek \
         sweep proves nothing"
    );
    // As above: the floors either side of this one measure the update frame, not
    // whether the peek scan reached an accumulator subscript.
    assert!(
        common::sweep_filtered() || peek_sites >= 90,
        "the peek frames offered only {peek_sites} accumulator subscript(s) to inspect"
    );
    assert!(
        kept.is_empty(),
        "a peek frame keeps an accumulator store, so Java and C# copy the field \
         again ({} function(s)):\n{}",
        kept.len(),
        kept.join("\n")
    );
}

/// A peek frame stops at its last output store.
///
/// The commit tail below it exists for the NEXT bar, and a peek has none: the
/// ring advance, the rescan-window advance and the cursor-parity flip are the
/// three shapes it takes, and none may survive into a frame. Not only
/// bookkeeping — the arithmetic a source runs to set up the next bar goes with
/// them, which is where the win is (`HT_PHASOR` below).
///
/// Both directions, and that is the point of the step-side floors: every OTHER
/// sweep in this file is monotone under deletion — they all get more true as
/// the frame shrinks — so a trim that silently stopped trimming would read
/// green on all of them and on the runtime legs too.
#[test]
fn a_peek_frame_stops_at_its_last_output_store() {
    // A store, not a read: the marker also appears as the subscript of every
    // trailing read, and on the left of a shadow select's `!=` and of the wrap
    // guard's `>=`. So a store is `= `, a compound `?= `, or a `++`/`--` —
    // anything whose `=` is preceded by a comparison operator is not one.
    fn stores_to(body: &str, prefix: &str) -> bool {
        body.lines().map(str::trim).any(|l| {
            let Some(rest) = l.strip_prefix(prefix) else { return false };
            if rest.contains("++") || rest.contains("--") {
                return true;
            }
            rest.find('=').is_some_and(|i| {
                !rest[i + 1..].starts_with('=')
                    && !rest[..i].trim_end().ends_with(['!', '<', '>'])
            })
        })
    }

    // Both spellings of each: a peek frame moves every field it WRITES to a
    // bare local of the same name, so a needle carrying the handle qualifier
    // would go blind on exactly the store this looks for.
    let tail_marks = [("ringPos_", 60usize), ("winPos_", 5), ("streamParity", 5)];
    let mut in_step = [0usize; 3];
    let mut offenders: Vec<String> = Vec::new();
    let mut swept = 0usize;
    let mut phasor_seen = false;

    for name in common::discover_indicators() {
        let Some((func, enums)) = load(&name) else { continue };
        let src = stream_c(&func, &enums);
        let upper = func.name.to_uppercase();
        let Some(peek) = body_of(&src, &format!("TA_RetCode TA_{upper}_Peek(")) else {
            continue;
        };
        swept += 1;
        for (k, (mark, _)) in tail_marks.iter().enumerate() {
            let q = format!("sp->{mark}");
            if stores_to(&peek, &q) || stores_to(&peek, mark) {
                offenders.push(format!("{upper}: a peek frame still carries `{mark}...=`"));
            }
            if body_of(&src, &format!("TA_{upper}_StepImpl("))
                .is_some_and(|s| stores_to(&s, &q) || stores_to(&s, mark))
            {
                in_step[k] += 1;
            }
        }
        // The concrete win, and the reason this is worth more than deleting
        // stores: HT_PHASOR's next-bar recurrence is an `atan`, four clamps and
        // three multiply-adds, all of it below the two output writes.
        if upper == "HT_PHASOR" {
            phasor_seen = true;
            assert!(
                !peek.contains("atan("),
                "HT_PHASOR: the peek frame still runs the next bar's period recurrence"
            );
            assert!(
                body_of(&src, "TA_HT_PHASOR_StepImpl(").is_some_and(|s| s.contains("atan(")),
                "HT_PHASOR: the update frame lost the recurrence, so the pin above proves nothing"
            );
        }
    }

    assert!(offenders.is_empty(), "{}", offenders.join("\n"));
    assert!(common::sweep_filtered() || swept >= 200, "only {swept} peek frame(s) examined");
    assert!(
        common::sweep_filtered() || phasor_seen,
        "HT_PHASOR was not swept, so its pin did not run"
    );
    for (k, (mark, floor)) in tail_marks.iter().enumerate() {
        assert!(
            common::sweep_filtered() || in_step[k] >= *floor,
            "only {} update frame(s) carry `{mark}...=`, so the absence above is not \
             evidence of anything",
            in_step[k]
        );
    }
}

/// The locals `body` declares as a bare scalar, in declaration order. A
/// declaration with an initializer is not one: the shadow pair is written where
/// it is declared, and its reads are the selects.
fn declared_scalars(body: &str) -> Vec<String> {
    body.lines()
        .filter_map(|l| {
            let l = l.trim().strip_suffix(';')?;
            let (ty, name) = l.split_once(' ')?;
            (matches!(ty, "double" | "int" | "float" | "long" | "short" | "char")
                && !name.is_empty()
                && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
            .then(|| name.to_string())
        })
        .collect()
}

/// Whether `text` names `word` other than as part of a longer identifier.
fn names_word(text: &str, word: &str) -> bool {
    text.match_indices(word).any(|(i, _)| {
        let b = text.as_bytes();
        let before = i == 0 || !(b[i - 1].is_ascii_alphanumeric() || b[i - 1] == b'_');
        let j = i + word.len();
        let after = j >= b.len() || !(b[j].is_ascii_alphanumeric() || b[j] == b'_');
        before && after
    })
}

/// Whether any statement of `body` READS `name` — which for a store to it is
/// the text right of the `=`, so `x += 1` and `x = f(x)` are told apart the way
/// the purge tells them apart. The declaration is not a statement: counting it
/// makes every local read and the sweep vacuous.
///
/// Nor is a localized field's SEED, `x = sp->x;`, for the same reason: it names
/// `x` on both sides, so counting the right-hand one would make every localized
/// local read itself into existence — which is precisely the class this sweep
/// exists to catch (the identity arm's `cur_<out>` store, orphaned by the trim).
fn body_reads(body: &str, name: &str) -> bool {
    let seed = format!("{name}=sp->{name}");
    body.lines()
        .filter(|l| declared_scalars(l).is_empty())
        .filter(|l| l.replace(' ', "").trim_end_matches(';') != seed)
        .any(|l| {
            let scan = match assignment(l) {
                Some((t, _)) if t == name => l.split_once('=').map_or("", |(_, r)| r),
                _ => l,
            };
            names_word(scan, name)
        })
}

/// No peek frame declares a local nothing reads.
///
/// The tail trim orphans them — the readers it deletes are the recurrence for
/// the NEXT bar — and the purge is what takes the stores with them, which is
/// what lets `temps_used` drop the declaration. Nothing else would say if that
/// stopped: the shape is a `-Wall` warning in C and no CI job compiles with
/// `-Werror`, while the other backends' compilers see only their own rendering.
#[test]
fn no_peek_frame_declares_a_local_nothing_reads() {
    let (mut swept, mut locals, mut seeded) = (0usize, 0usize, 0usize);
    let mut offenders: Vec<String> = Vec::new();

    for name in common::discover_indicators() {
        let Some((func, enums)) = load(&name) else { continue };
        let src = stream_c(&func, &enums);
        let upper = func.name.to_uppercase();
        let Some(peek) = body_of(&src, &format!("TA_RetCode TA_{upper}_Peek(")) else { continue };
        swept += 1;
        for local in declared_scalars(&peek) {
            locals += 1;
            if peek.replace(' ', "").contains(&format!("\n{local}=sp->{local};")) {
                seeded += 1;
            }
            if !body_reads(&peek, &local) {
                offenders.push(format!("{upper}: {local}"));
            }
        }
    }

    assert!(
        common::sweep_filtered() || (swept > 170 && locals > 350 && seeded > 250),
        "{swept} peek frame(s) over {locals} local(s), {seeded} of them a localized field — \
         too few for this to be measuring anything"
    );
    assert!(
        offenders.is_empty(),
        "a peek frame computes into a local nothing reads, so the trim orphaned it and \
         nothing purged it ({} local(s)):\n{}",
        offenders.len(),
        offenders.join("\n")
    );
}

/// #386 (Clone had no generator-side gate): every heap buffer a handle owns
/// (`handle_buffers`, the same struct-derived inventory the peek gates above
/// use) must be named somewhere in `TA_<N>_Clone`'s body, or a fork shares
/// that buffer with its source instead of duplicating it -- silent
/// corruption the moment either handle advances, since Update on one
/// handle then mutates memory the other reads.
#[test]
fn every_handle_buffer_is_duplicated_by_clone() {
    let (mut swept, mut buffers_checked) = (0usize, 0usize);
    let mut offenders: Vec<String> = Vec::new();

    for name in common::discover_indicators() {
        let Some((func, enums)) = load(&name) else { continue };
        let src = stream_c(&func, &enums);
        let upper = func.name.to_uppercase();
        let buffers = handle_buffers(&src, &upper);
        if buffers.is_empty() {
            continue;
        }
        swept += 1;
        let Some(clone_body) = body_of(&src, &format!("TA_{upper}_Clone(")) else {
            offenders.push(format!("{upper}: owns buffers but emits no Clone"));
            continue;
        };
        for buf in &buffers {
            buffers_checked += 1;
            // Not just "mentioned" -- actually memcpy'd from the source into the
            // fork's own allocation, not just assigned or nulled. Matched per
            // LINE rather than as one fixed-spacing literal, so a reformat of
            // the emitter's call layout (space after `(`, before `,`, ...)
            // cannot make every buffer in the corpus a false offender. The
            // trailing `,` is load-bearing, not decorative: without it a
            // buffer whose name is a PREFIX of a sibling's (`ring` vs `ring2`)
            // would read `sp->ring2,`'s line as proof `ring` was copied too.
            let copied = clone_body.lines().any(|line| {
                line.contains("memcpy(")
                    && line.contains(&format!("sp->{buf},"))
                    && line.contains(&format!("stream->{buf},"))
            });
            if !copied {
                offenders.push(format!("{upper}: Clone never memcpy's `{buf}` from the source"));
            }
        }
    }

    assert!(
        common::sweep_filtered() || (swept > 100 && buffers_checked > 150),
        "{swept} buffer-owning handle(s) over {buffers_checked} buffer(s) -- too few for this \
         to be measuring anything"
    );
    assert!(
        offenders.is_empty(),
        "Clone omits a buffer its handle owns, so a fork shares it with the source instead of \
         duplicating it ({} case(s)):\n{}",
        offenders.len(),
        offenders.join("\n")
    );
}
