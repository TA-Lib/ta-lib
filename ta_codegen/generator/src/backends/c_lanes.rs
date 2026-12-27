//! The C rendering of a [`segments::Plan`], over `ta_lanes.h`.

use super::segments::{least, nest, Op, Plan, Slot, Stream};
use crate::ir::Expr;

/// `TA_<NAME>_LaneStep`: the pass of the loop as arithmetic on four bars.
fn step(name: &str, plan: &Plan) -> String {
    let zero = |k: usize| plan.ops[k] == Op::Const(0);
    let body = nest(plan, &|op, t| match *op {
        Op::In(k, back) => plan.input_name(k, back),
        Op::Carried(k) => plan.carried_name(k),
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
        Op::Not(a) => format!("ta_v4_not( {} )", t(a)),
        Op::Select(m, a, b) => match plan.ops[m] {
            Op::Less(x, y) if (x, y) == (b, a) => format!("ta_v4_max( {}, {} )", t(a), t(b)),
            Op::Less(x, y) if (x, y) == (a, b) => format!("ta_v4_min( {}, {} )", t(a), t(b)),
            _ if zero(b) => format!("ta_v4_and( {}, {} )", t(m), t(a)),
            _ if zero(a) => format!("ta_v4_andnot( {}, {} )", t(m), t(b)),
            _ => format!("ta_v4_select( {}, {}, {} )", t(m), t(a), t(b)),
        },
    });
    let mut params = vec![format!("TA_V4 c[{}]", plan.carried.len())];
    if !plan.invariants.is_empty() {
        params.push(format!("const TA_V4 k[{}]", plan.invariants.len()));
    }
    for (k, s) in plan.inputs.iter().enumerate() {
        params.extend((0..=s.back).map(|b| format!("TA_V4 {}", plan.input_name(k, b))));
    }
    let mut out = format!("TA_LANES_INLINE TA_V4 TA_{name}_LaneStep( {} )\n{{\n", params.join(", "));
    for k in 0..plan.carried.len() {
        out.push_str(&format!("   const TA_V4 {} = c[{k}];\n", plan.carried_name(k)));
    }
    for (i, e) in &body.named {
        out.push_str(&format!("   const TA_V4 v{i} = {e};\n"));
    }
    for (k, c) in plan.carried.iter().enumerate() {
        out.push_str(&format!("   c[{k}] = {};\n", body.text[c.next]));
    }
    out.push_str(&format!("   return {};\n}}\n\n", body.text[plan.results[0]]));
    out
}

/// `TA_<NAME>_LaneStep` and `TA_<NAME>_Lanes`, to go above the function.
pub(crate) fn kernel(name: &str, plan: &Plan) -> String {
    let mut out = String::from("#if TA_LANES\n");
    out.push_str(&step(name, plan));
    let nc = plan.carried.len();
    let before = plan.before();
    let mut params = vec!["int nbBar".to_string(), "int warm".to_string(), "int least".to_string()];
    params.extend(plan.inputs.iter().map(|s| format!("const double *{}", s.array)));
    params.push(format!("double *{}", plan.outputs[0].array));
    params.extend((0..nc).map(|k| format!("double c{k}")));
    params.extend((0..before.len()).map(|k| format!("double b{k}")));
    params.extend((0..plan.invariants.len()).map(|k| format!("double k{k}")));
    let head = format!("TA_LANES_TARGET static void TA_{name}_Lanes( ");
    let wrap = format!(",\n{}", " ".repeat(head.len()));
    out.push_str(&format!(
        "/* The last loop of TA_{name}, all nbBar passes of it: four stretches side by side.\n\
        \x20* c<n>: what the pass before left. b<n>: the bars before the first.\n\
        \x20*/\n{head}{} )\n{{\n",
        params.join(&wrap)
    ));
    if !plan.invariants.is_empty() {
        let ks: Vec<String> = (0..plan.invariants.len()).map(|k| format!("ta_v4_all( k{k} )")).collect();
        out.push_str(&format!("   const TA_V4 k[{}] = {{ {} }};\n", ks.len(), ks.join(", ")));
    }
    out.push_str(&format!("   TA_V4 c[{nc}];\n   int done = 0;\n\n   while( nbBar - done >= least )\n   {{\n"));
    out.push_str("      /* Lane 0 goes on from the bar before; a later one starts warm bars early, from zero. */\n");
    out.push_str("      const int len = ((nbBar - done - warm) / 4) & ~3;\n");
    out.push_str(&format!("      double start[{nc}][4], end[{nc}][4];\n"));
    for (k, s) in plan.inputs.iter().enumerate() {
        out.push_str(&format!("      TA_V4 {}4[4];\n", s.array));
        for (n, (_, b, _)) in before.iter().enumerate().filter(|(_, x)| x.0 == k) {
            out.push_str(&format!(
                "      TA_V4 {a}_{b} = ta_v4_of( b{n}, {a}[len-{b}], {a}[2*len-{b}], {a}[3*len-{b}] );\n",
                a = s.array
            ));
        }
    }
    out.push_str("      TA_V4 out4[4];\n      int i, lane;\n\n");
    for k in 0..nc {
        out.push_str(&format!("      c[{k}] = ta_v4_of( c{k}, 0.0, 0.0, 0.0 );\n"));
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
    let step_call = |bar: usize, now: &dyn Fn(&str, usize) -> String| {
        let mut args = vec!["c".to_string()];
        if !plan.invariants.is_empty() {
            args.push("k".into());
        }
        for s in &plan.inputs {
            args.extend((0..=s.back).map(|b| if b <= bar { now(&s.array, bar - b) } else { format!("{}_{}", s.array, b - bar) }));
        }
        format!("TA_{name}_LaneStep( {} )", args.join(", "))
    };
    for bar in 0..4 {
        out.push_str(&format!("         out4[{bar}] = {};\n", step_call(bar, &|a, k| format!("{a}4[{k}]"))));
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
        out.push_str(&format!("      c{k} = end[{k}][lane-1];\n"));
    }
    out.push_str("      i = warm + lane*len;\n");
    for s in plan.inputs.iter().chain(&plan.outputs) {
        out.push_str(&format!("      {} += i;\n", s.array));
    }
    for (n, (k, b, _)) in before.iter().enumerate() {
        out.push_str(&format!("      b{n} = {}[-{b}];\n", plan.inputs[*k].array));
    }
    out.push_str("      done += i;\n   }\n\n   /* The bars left over, the same in every lane. */\n");
    for k in 0..nc {
        out.push_str(&format!("   c[{k}] = ta_v4_all( c{k} );\n"));
    }
    out.push_str("   for( ; done < nbBar; done++ )\n   {\n      double out4[4];\n");
    let mut args = vec!["c".to_string()];
    if !plan.invariants.is_empty() {
        args.push("k".into());
    }
    for s in &plan.inputs {
        args.extend((0..=s.back).map(|b| if b == 0 { format!("ta_v4_all( *{} )", s.array) } else { format!("ta_v4_all( {}[-{b}] )", s.array) }));
    }
    out.push_str(&format!("      ta_v4_store( out4, TA_{name}_LaneStep( {} ) );\n", args.join(", ")));
    out.push_str(&format!("      *{}++ = out4[0];\n", plan.outputs[0].array));
    for s in &plan.inputs {
        out.push_str(&format!("      {}++;\n", s.array));
    }
    out.push_str("   }\n}\n#endif\n\n");
    out
}

fn at(array: &str, lane: usize) -> String {
    match lane {
        0 => format!("{array} + i"),
        1 => format!("{array} + len + i"),
        n => format!("{array} + {n}*len + i"),
    }
}

fn element(s: &Stream, back: usize) -> String {
    match s.offset - i64::try_from(back).unwrap_or(0) {
        0 => format!("{}[{}]", s.array, s.cursor),
        k if k > 0 => format!("{}[{}+{k}]", s.array, s.cursor),
        k => format!("{}[{}{k}]", s.array, s.cursor),
    }
}

/// The locals [`call`] uses, for the top of the function.
pub(crate) const LOCALS: &str = "#if TA_LANES\n   int nbBar, warm, least;\n#endif\n";

/// The call, to go right before the loop, which it makes the other branch.
/// `expr` renders a value of the function's body.
pub(crate) fn call(name: &str, plan: &Plan, expr: &dyn Fn(&Expr) -> String) -> String {
    let halves = least(plan);
    let out = &plan.outputs[0];
    let mut tests = vec!["nbBar >= least".to_string(), "TA_LANES_AVAILABLE".to_string()];
    if plan.carried.iter().any(|c| matches!(c.slot, Slot::LastOutput(_))) {
        tests.push(format!("{} >= {}", out.cursor, 1 - out.offset));
    }
    // In place, a lane would read what the one before it wrote.
    tests.extend(plan.inputs.iter().map(|s| format!("ta_lanes_apart( &{}, &{}, nbBar )", element(s, 0), element(out, 0))));
    let mut args = vec!["nbBar".to_string(), "warm".into(), "least".into()];
    args.extend(plan.inputs.iter().chain(&plan.outputs).map(|s| format!("&{}", element(s, 0))));
    args.extend(plan.carried.iter().map(|c| match &c.slot {
        Slot::Local(n) => n.clone(),
        Slot::LastOutput(_) => element(out, 1),
    }));
    args.extend(plan.before().iter().map(|(k, b, held)| held.map_or_else(|| element(&plan.inputs[*k], *b), str::to_string)));
    args.extend(plan.invariants.iter().map(expr));
    let mut s = String::from("#if TA_LANES\n");
    s.push_str(&format!("   nbBar = (int)({});\n", expr(&plan.trip)));
    s.push_str(&format!("   warm = ({} + 7) & ~3;\n", wrapped(expr(&plan.warm))));
    s.push_str(&format!("   least = max( {}, 256 );\n", if halves % 2 == 0 { format!("{}*warm", halves / 2) } else { format!("{halves}*(warm/2)") }));
    s.push_str(&format!("   if( {} )\n   {{\n", tests.join(" &&\n       ")));
    s.push_str(&format!("      TA_{name}_Lanes( {} );\n", args.join(", ")));
    for (v, by) in &plan.steps {
        s.push_str(&format!("      {v} {} nbBar;\n", if *by > 0 { "+=" } else { "-=" }));
    }
    s.push_str("   }\n   else\n#endif\n");
    s
}

fn wrapped(e: String) -> String {
    if e.contains(' ') { format!("({e})") } else { e }
}
