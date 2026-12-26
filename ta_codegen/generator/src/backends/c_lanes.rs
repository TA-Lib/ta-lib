//! The C rendering of a [`segments::Plan`], over `ta_lanes.h`.

use super::segments::{least, Op, Plan, Slot};
use crate::ir::Expr;

/// A line longer than this names a value instead of nesting it.
const WIDTH: usize = 96;

fn input(plan: &Plan, k: usize, back: usize) -> String {
    let name = &plan.inputs[k].array;
    if back == 0 { name.clone() } else { format!("{name}_{back}") }
}

fn carried(plan: &Plan, k: usize) -> String {
    match &plan.carried[k].slot {
        Slot::Local(n) => n.clone(),
        Slot::LastOutput(o) => format!("{}_1", plan.outputs[*o].array),
    }
}

/// `TA_<NAME>_LaneStep`: the pass of the loop as arithmetic on four bars.
fn step(name: &str, plan: &Plan) -> String {
    let mut uses = vec![0usize; plan.ops.len()];
    for op in &plan.ops {
        for i in op.operands() {
            uses[i] += 1;
        }
    }
    let ends: Vec<usize> = plan.carried.iter().map(|c| c.next).chain(plan.results.iter().copied()).collect();
    let mut text: Vec<String> = Vec::with_capacity(plan.ops.len());
    let mut lines = String::new();
    for (i, op) in plan.ops.iter().enumerate() {
        let t = |k: usize| text[k].clone();
        let zero = |k: usize| plan.ops[k] == Op::Const(0);
        let call = match *op {
            Op::In(k, back) => input(plan, k, back),
            Op::Carried(k) => carried(plan, k),
            Op::Inv(k) => format!("k[{k}]"),
            Op::Const(bits) => format!("ta_v4_all( {:?} )", f64::from_bits(bits)),
            Op::Add(a, b) => format!("ta_v4_add( {}, {} )", t(a), t(b)),
            Op::Sub(a, b) => format!("ta_v4_sub( {}, {} )", t(a), t(b)),
            Op::Mul(a, b) => format!("ta_v4_mul( {}, {} )", t(a), t(b)),
            Op::Div(a, b) => format!("ta_v4_div( {}, {} )", t(a), t(b)),
            Op::Fma(a, b, c) => format!("ta_v4_fma( {}, {}, {} )", t(a), t(b), t(c)),
            Op::Neg(a) => format!("ta_v4_neg( {} )", t(a)),
            Op::Abs(a) => format!("ta_v4_abs( {} )", t(a)),
            Op::Less(a, b) => format!("ta_v4_lt( {}, {} )", t(a), t(b)),
            Op::LessEq(a, b) => format!("ta_v4_le( {}, {} )", t(a), t(b)),
            Op::Equal(a, b) => format!("ta_v4_eq( {}, {} )", t(a), t(b)),
            Op::And(a, b) => format!("ta_v4_and( {}, {} )", t(a), t(b)),
            Op::Or(a, b) => format!("ta_v4_or( {}, {} )", t(a), t(b)),
            Op::Not(a) => format!("ta_v4_eq( ta_v4_and( {}, ta_v4_all( 1.0 ) ), ta_v4_all( 0.0 ) )", t(a)),
            Op::Select(m, a, b) => match plan.ops[m] {
                Op::Less(x, y) if (x, y) == (b, a) => format!("ta_v4_max( {}, {} )", t(a), t(b)),
                Op::Less(x, y) if (x, y) == (a, b) => format!("ta_v4_min( {}, {} )", t(a), t(b)),
                _ if zero(b) => format!("ta_v4_and( {}, {} )", t(m), t(a)),
                _ if zero(a) => format!("ta_v4_andnot( {}, {} )", t(m), t(b)),
                _ => format!("ta_v4_select( {}, {}, {} )", t(m), t(a), t(b)),
            },
        };
        let leaf = op.operands().is_empty();
        if leaf || (uses[i] <= 1 && !ends.contains(&i) && call.len() <= WIDTH) {
            text.push(call);
        } else {
            lines.push_str(&format!("   const TA_V4 v{i} = {call};\n"));
            text.push(format!("v{i}"));
        }
    }
    let mut params = vec![format!("TA_V4 c[{}]", plan.carried.len())];
    if !plan.invariants.is_empty() {
        params.push(format!("const TA_V4 k[{}]", plan.invariants.len()));
    }
    for (k, s) in plan.inputs.iter().enumerate() {
        params.extend((0..=s.back).map(|b| format!("TA_V4 {}", input(plan, k, b))));
    }
    let mut out = format!("TA_LANES_INLINE TA_V4 TA_{name}_LaneStep( {} )\n{{\n", params.join(", "));
    for k in 0..plan.carried.len() {
        out.push_str(&format!("   const TA_V4 {} = c[{k}];\n", carried(plan, k)));
    }
    out.push_str(&lines);
    for (k, c) in plan.carried.iter().enumerate() {
        out.push_str(&format!("   c[{k}] = {};\n", text[c.next]));
    }
    out.push_str(&format!("   return {};\n}}\n\n", text[plan.results[0]]));
    out
}

/// `TA_<NAME>_LaneStep` and `TA_<NAME>_Lanes`, to go above the function.
pub(crate) fn kernel(name: &str, plan: &Plan) -> String {
    let mut out = String::from("#if TA_LANES\n");
    out.push_str(&step(name, plan));
    let nc = plan.carried.len();
    let mut params = vec!["int nbBar".to_string(), "int warm".to_string(), "int least".to_string()];
    params.extend(plan.inputs.iter().map(|s| format!("const double *{}", s.array)));
    params.push(format!("double *{}", plan.outputs[0].array));
    params.push(format!("double carried[{nc}]"));
    params.extend((0..plan.invariants.len()).map(|k| format!("double k{k}")));
    let head = format!("TA_LANES_TARGET static int TA_{name}_Lanes( ");
    let wrap = format!(",\n{}", " ".repeat(head.len()));
    out.push_str(&format!(
        "/* The last loop of TA_{name} for up to nbBar passes, four stretches of it side by side.\n\
        \x20* Returns the passes done, with carried as the last of them left it.\n\
        \x20*/\n{head}{} )\n{{\n",
        params.join(&wrap)
    ));
    if !plan.invariants.is_empty() {
        let ks: Vec<String> = (0..plan.invariants.len()).map(|k| format!("ta_v4_all( k{k} )")).collect();
        out.push_str(&format!("   const TA_V4 k[{}] = {{ {} }};\n", ks.len(), ks.join(", ")));
    }
    out.push_str("   int done = 0;\n\n   while( nbBar - done >= least )\n   {\n");
    out.push_str("      /* Lane 0 goes on from the bar before; a later one starts warm bars early, from zero. */\n");
    out.push_str("      const int len = ((nbBar - done - warm) / 4) & ~3;\n");
    out.push_str(&format!("      double start[{nc}][4], end[{nc}][4];\n      TA_V4 c[{nc}];\n"));
    for s in &plan.inputs {
        out.push_str(&format!("      TA_V4 {}4[4];\n", s.array));
        for b in 1..=s.back {
            out.push_str(&format!(
                "      TA_V4 {a}_{b} = ta_v4_of( {a}[-{b}], {a}[len-{b}], {a}[2*len-{b}], {a}[3*len-{b}] );\n",
                a = s.array
            ));
        }
    }
    out.push_str("      TA_V4 out4[4];\n      int i, lane;\n\n");
    for k in 0..nc {
        out.push_str(&format!("      c[{k}] = ta_v4_of( carried[{k}], 0.0, 0.0, 0.0 );\n"));
    }
    out.push_str("      for( i = 0; ; i += 4 )\n      {\n         if( i == warm )\n         {\n");
    for k in 0..nc {
        out.push_str(&format!("            ta_v4_store( start[{k}], c[{k}] );\n"));
    }
    out.push_str("         }\n         if( i == warm + len )\n            break;\n");
    for s in &plan.inputs {
        let a = &s.array;
        for lane in 0..4 {
            out.push_str(&format!("         {a}4[{lane}] = ta_v4_load( {} );\n", at(a, lane)));
        }
        out.push_str(&format!("         ta_v4_turn( {a}4 );\n"));
    }
    for bar in 0..4 {
        let mut args = vec!["c".to_string()];
        if !plan.invariants.is_empty() {
            args.push("k".into());
        }
        for s in &plan.inputs {
            args.extend((0..=s.back).map(|b| if b <= bar { format!("{}4[{}]", s.array, bar - b) } else { format!("{}_{}", s.array, b - bar) }));
        }
        out.push_str(&format!("         out4[{bar}] = TA_{name}_LaneStep( {} );\n", args.join(", ")));
    }
    for s in &plan.inputs {
        for b in 1..=s.back {
            out.push_str(&format!("         {a}_{b} = {a}4[{}];\n", 4 - b, a = s.array));
        }
    }
    out.push_str("         ta_v4_turn( out4 );\n");
    out.push_str("         /* What a lane writes while it warms up, the lane before it writes again later. */\n");
    for lane in 0..4 {
        out.push_str(&format!("         ta_v4_store( {}, out4[{lane}] );\n", at(&plan.outputs[0].array, lane)));
    }
    out.push_str("      }\n");
    for k in 0..nc {
        out.push_str(&format!("      ta_v4_store( end[{k}], c[{k}] );\n"));
    }
    out.push_str(&format!("\n      lane = ta_lanes_joined( start, end, {nc} );\n"));
    for k in 0..nc {
        out.push_str(&format!("      carried[{k}] = end[{k}][lane-1];\n"));
    }
    out.push_str("      len_done = warm + lane*len;\n".replace("len_done", "i").as_str());
    for s in plan.inputs.iter().chain(&plan.outputs) {
        out.push_str(&format!("      {} += i;\n", s.array));
    }
    out.push_str("      done += i;\n   }\n   return done;\n}\n#endif\n\n");
    out
}

fn at(array: &str, lane: usize) -> String {
    match lane {
        0 => format!("{array} + i"),
        1 => format!("{array} + len + i"),
        n => format!("{array} + {n}*len + i"),
    }
}

fn offset(array: &str, cursor: &str, k: i64) -> String {
    match k {
        0 => format!("{array}[{cursor}]"),
        k if k > 0 => format!("{array}[{cursor}+{k}]"),
        k => format!("{array}[{cursor}{k}]"),
    }
}

/// The call, to go before the loop, which then does what is left. `expr`
/// renders a value of the function's body.
pub(crate) fn call(name: &str, plan: &Plan, expr: &dyn Fn(&Expr) -> String) -> String {
    let nc = plan.carried.len();
    let (n, d) = least(plan);
    let out = &plan.outputs[0];
    let here = |s: &super::segments::Stream, k: i64| offset(&s.array, &s.cursor, s.offset - k);
    let mut tests = vec!["nbBar >= least".to_string(), "TA_LANES_AVAILABLE".to_string()];
    for s in &plan.inputs {
        let first = i64::try_from(s.back).unwrap_or(0) - s.offset;
        if first > 0 {
            tests.push(format!("{} >= {first}", s.cursor));
        }
    }
    for c in &plan.carried {
        if let Slot::LastOutput(_) = c.slot {
            tests.push(format!("{} >= {}", out.cursor, 1 - out.offset));
        }
    }
    tests.dedup();
    for c in &plan.copies {
        let s = &plan.inputs[c.input];
        tests.push(format!("ta_lanes_same( {}, {} )", c.local, here(s, i64::try_from(c.back).unwrap_or(0))));
    }
    for s in &plan.inputs {
        // The loop reads its inputs a bar at a time; in place, a lane would
        // read what the one before it wrote.
        let back = i64::try_from(s.back).unwrap_or(0);
        tests.push(format!("ta_lanes_apart( &{}, nbBar+{back}, &{}, nbBar )", here(s, back), here(out, 0)));
    }
    let mut args = vec!["nbBar".to_string(), "warm".into(), "least".into()];
    args.extend(plan.inputs.iter().chain(&plan.outputs).map(|s| format!("&{}", here(s, 0))));
    args.push("carried".into());
    args.extend(plan.invariants.iter().map(expr));
    let entry: Vec<String> = plan
        .carried
        .iter()
        .map(|c| match &c.slot {
            Slot::Local(n) => n.clone(),
            Slot::LastOutput(_) => here(out, 1),
        })
        .collect();
    let mut s = String::from("#if TA_LANES\n   {\n");
    s.push_str(&format!("      const int nbBar = (int)({});\n", expr(&plan.trip)));
    s.push_str(&format!("      const int warm = (({}) + 7) & ~3;\n", expr(&plan.warm)));
    s.push_str(&format!("      const int least = max( {}, 256 );\n\n", if n % d == 0 { format!("{}*warm", n / d) } else { format!("{n}*(warm/{d})") }));
    s.push_str(&format!("      if( {} )\n      {{\n", tests.join(" &&\n          ")));
    s.push_str(&format!("         double carried[{nc}];\n         int done;\n\n"));
    for (k, e) in entry.iter().enumerate() {
        s.push_str(&format!("         carried[{k}] = {e};\n"));
    }
    s.push_str(&format!("         done = TA_{name}_Lanes( {} );\n", args.join(", ")));
    for (v, by) in &plan.steps {
        s.push_str(&format!("         {v} {} done;\n", if *by > 0 { "+=" } else { "-=" }));
    }
    for (k, c) in plan.carried.iter().enumerate() {
        if let Slot::Local(n) = &c.slot {
            s.push_str(&format!("         {n} = carried[{k}];\n"));
        }
    }
    for c in &plan.copies {
        s.push_str(&format!("         {} = {};\n", c.local, here(&plan.inputs[c.input], i64::try_from(c.back).unwrap_or(0))));
    }
    s.push_str("      }\n   }\n#endif\n");
    s
}
