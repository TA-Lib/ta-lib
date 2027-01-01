//! The C rendering of a [`segments::Plan`], over `ta_lanes.h`.

use super::segments::{least, nest, Op, Plan, Slot, Stream};
use crate::ir::{Expr, FuncDef};

/// `TA_<NAME>_LaneStep`: the pass of the loop as arithmetic on four bars.
#[allow(clippy::many_single_char_names)] // an operation's operands
fn step(name: &str, plan: &Plan) -> String {
    let zero = |k: usize| plan.ops[k] == Op::Const(0);
    let body = nest(plan, &|op, t| match *op {
        Op::In(k, back) => plan.input_name(k, back),
        Op::Carried(k) => plan.carried_name(k),
        Op::Test(_) => unreachable!("no plan holds one"),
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
    // One output is answered, several are stored.
    let one = plan.outputs.len() == 1;
    if !one {
        params.extend(plan.outputs.iter().map(|s| format!("TA_V4 *{}", s.array)));
    }
    let mut out = format!("TA_LANES_INLINE {} TA_{name}_LaneStep( {} )\n{{\n", if one { "TA_V4" } else { "void" }, params.join(", "));
    for k in 0..plan.carried.len() {
        out.push_str(&format!("   const TA_V4 {} = c[{k}];\n", plan.carried_name(k)));
    }
    for (i, e) in &body.named {
        out.push_str(&format!("   const TA_V4 v{i} = {e};\n"));
    }
    for (k, c) in plan.carried.iter().enumerate() {
        out.push_str(&format!("   c[{k}] = {};\n", body.text[c.next]));
    }
    if one {
        out.push_str(&format!("   return {};\n", body.text[plan.results[0]]));
    } else {
        for (s, r) in plan.outputs.iter().zip(&plan.results) {
            out.push_str(&format!("   *{} = {};\n", s.array, body.text[*r]));
        }
    }
    out.push_str("}\n\n");
    out
}

/// What goes above the function, `long` being the text of `TA_<NAME>_Long`.
pub(crate) fn above(func: &FuncDef, plan: &Plan, expr: &dyn Fn(&Expr) -> String, long: &str) -> String {
    format!("#if TA_LANES\n{}{}{}\n#endif\n\n", kernel(&func.name, plan), is_long(func, plan, expr), long.trim_end())
}

/// `TA_<NAME>_LaneStep` and `TA_<NAME>_Lanes`.
#[allow(clippy::too_many_lines)]
fn kernel(name: &str, plan: &Plan) -> String {
    let mut out = step(name, plan);
    let nc = plan.carried.len();
    let before = plan.before();
    let mut params = vec!["int nbBar".to_string(), "int warm".to_string()];
    params.extend(plan.inputs.iter().map(|s| format!("const double *{}", s.array)));
    params.extend(plan.outputs.iter().map(|s| format!("double *{}", s.array)));
    // Four bars of an output, by lane or by bar.
    let one = plan.outputs.len() == 1;
    let fours: Vec<String> = plan.outputs.iter().map(|s| if one { "out4".to_string() } else { format!("{}4", s.array) }).collect();
    params.extend((0..nc).map(|k| format!("double c{k}")));
    params.extend((0..before.len()).map(|k| format!("double b{k}")));
    params.extend((0..plan.invariants.len()).map(|k| format!("double k{k}")));
    let head = format!("TA_LANES_TARGET static void TA_{name}_Lanes( ");
    let wrap = format!(",\n{}", " ".repeat(head.len()));
    out.push_str(&format!(
        "/* The last loop of TA_{name}, nbBar passes: four stretches side by side while they last.\n\
        \x20* c<n>: what the pass before left. b<n>: the bars before the first.\n\
        \x20*/\n{head}{} )\n{{\n",
        params.join(&wrap)
    ));
    if !plan.invariants.is_empty() {
        let ks: Vec<String> = (0..plan.invariants.len()).map(|k| format!("ta_v4_all( k{k} )")).collect();
        out.push_str(&format!("   const TA_V4 k[{}] = {{ {} }};\n", ks.len(), ks.join(", ")));
    }
    out.push_str(&format!("   const int least = ta_lanes_least( warm, {} );\n   TA_V4 c[{nc}];\n   int done = 0;\n\n   while( nbBar - done >= least )\n   {{\n", least(plan)));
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
    for f in &fours {
        out.push_str(&format!("      TA_V4 {f}[4];\n"));
    }
    out.push_str("      int i, lane;\n\n");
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
        if one {
            return format!("{}[{bar}] = TA_{name}_LaneStep( {} )", fours[0], args.join(", "));
        }
        args.extend(fours.iter().map(|f| format!("&{f}[{bar}]")));
        format!("TA_{name}_LaneStep( {} )", args.join(", "))
    };
    for bar in 0..4 {
        out.push_str(&format!("         {};\n", step_call(bar, &|a, k| format!("{a}4[{k}]"))));
    }
    for s in &plan.inputs {
        for b in 1..=s.back {
            out.push_str(&format!("         {a}_{b} = {a}4[{}];\n", 4 - b, a = s.array));
        }
    }
    for f in &fours {
        out.push_str(&format!("         ta_v4_turn( {f} );\n"));
    }
    out.push_str("         /* What a lane writes while it warms up, the lane before it writes again later. */\n");
    for (s, f) in plan.outputs.iter().zip(&fours) {
        for lane in 0..4 {
            out.push_str(&format!("         ta_v4_store( {}, {f}[{lane}] );\n", at(&s.array, lane)));
        }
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
    if !one {
        out.push_str(&format!("      TA_V4 {};\n", fours.join(", ")));
    }
    let mut args = vec!["c".to_string()];
    if !plan.invariants.is_empty() {
        args.push("k".into());
    }
    for s in &plan.inputs {
        args.extend((0..=s.back).map(|b| if b == 0 { format!("ta_v4_all( *{} )", s.array) } else { format!("ta_v4_all( {}[-{b}] )", s.array) }));
    }
    if one {
        out.push_str(&format!("      ta_v4_store( out4, TA_{name}_LaneStep( {} ) );\n", args.join(", ")));
        out.push_str(&format!("      *{}++ = out4[0];\n", plan.outputs[0].array));
    } else {
        args.extend(fours.iter().map(|f| format!("&{f}")));
        out.push_str(&format!("      TA_{name}_LaneStep( {} );\n", args.join(", ")));
        for (s, f) in plan.outputs.iter().zip(&fours) {
            out.push_str(&format!("      ta_v4_store( out4, {f} );\n      *{}++ = out4[0];\n", s.array));
        }
    }
    for s in &plan.inputs {
        out.push_str(&format!("      {}++;\n", s.array));
    }
    out.push_str("   }\n}\n\n");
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

/// The arguments of `TA_<NAME>_IsLong`, with their types when it is declared.
fn is_long_args(func: &FuncDef, plan: &Plan, typed: bool) -> String {
    let t = |ty: &str, name: &str| if typed { format!("{ty} {name}") } else { name.to_string() };
    let mut v = vec![t("int", "startIdx"), t("int", "endIdx")];
    v.extend(plan.inputs.iter().map(|s| t("const double", &if typed { format!("{}[]", s.array) } else { s.array.clone() })));
    v.extend(func.optional_inputs.iter().map(|o| t(&super::c::c_opt_param_type(&o.param_type), &o.name)));
    v.extend(plan.outputs.iter().map(|s| t("const double", &if typed { format!("{}[]", s.array) } else { s.array.clone() })));
    v.join(", ")
}

fn warm(plan: &Plan, expr: &dyn Fn(&Expr) -> String) -> String {
    format!("ta_lanes_warm( {}, {} )", expr(&plan.warm), i32::from(plan.delayed))
}

/// `TA_<NAME>_IsLong`.
fn is_long(func: &FuncDef, plan: &Plan, expr: &dyn Fn(&Expr) -> String) -> String {
    let name = &func.name;
    let opts: Vec<&str> = func.optional_inputs.iter().map(|o| o.name.as_str()).collect();
    let mut tests = vec![format!("endIdx - max( startIdx, lookback ) > ta_lanes_least( {}, {} )", warm(plan, expr), least(plan)), "TA_LANES_AVAILABLE".to_string(), "ta_lanes_unfused()".to_string()];
    // In place, a lane would read what the one before it wrote.
    for (k, o) in plan.outputs.iter().enumerate() {
        let others = plan.inputs.iter().chain(&plan.outputs[..k]);
        tests.extend(others.map(|s| format!("ta_lanes_apart( {}, {}, endIdx+1 )", s.array, o.array)));
    }
    format!(
        "/* Whether TA_{name}_Long gives what TA_{name} does, and sooner. */\n\
        TA_LANES_NOINLINE static int TA_{name}_IsLong( {} )\n{{\n   const int lookback = TA_{name}_Lookback( {} );\n   return {};\n}}\n\n",
        is_long_args(func, plan, true),
        opts.join(", "),
        tests.join(" &&\n          ")
    )
}

/// The way into `TA_<NAME>_Long`, for the function's top.
pub(crate) fn enter(func: &FuncDef, plan: &Plan) -> String {
    let mut args = vec!["startIdx", "endIdx"];
    args.extend(func.inputs.iter().map(|i| i.name.as_str()));
    args.extend(func.optional_inputs.iter().map(|o| o.name.as_str()));
    args.extend(["outBegIdx", "outNBElement"]);
    args.extend(func.outputs.iter().map(|o| o.name.as_str()));
    format!(
        "#if TA_LANES\n   if( endIdx - startIdx >= TA_LANES_LEAST && TA_{0}_IsLong( {1} ) )\n      return TA_{0}_Long( {2} );\n#endif\n\n",
        func.name,
        is_long_args(func, plan, false),
        args.join(", ")
    )
}

/// The kernel's call, in the loop's place. `expr` renders a value of the
/// function's body.
pub(crate) fn call(name: &str, plan: &Plan, expr: &dyn Fn(&Expr) -> String) -> String {
    let mut args = vec!["nbBar".to_string(), warm(plan, expr)];
    args.extend(plan.inputs.iter().chain(&plan.outputs).map(|s| format!("&{}", element(s, 0))));
    args.extend(plan.carried.iter().map(|c| match &c.slot {
        Slot::Local(n) => n.clone(),
        Slot::LastOutput(o) => element(&plan.outputs[*o], 1),
    }));
    args.extend(plan.before().iter().map(|(k, b, held)| held.map_or_else(|| element(&plan.inputs[*k], *b), str::to_string)));
    args.extend(plan.invariants.iter().map(expr));
    let mut s = format!("   if( {} )\n   {{\n      nbBar = (int)({});\n      TA_{name}_Lanes( {} );\n", expr(&plan.guard), expr(&plan.trip), args.join(", "));
    for (v, by) in &plan.steps {
        s.push_str(&format!("      {v} {} nbBar;\n", if *by > 0 { "+=" } else { "-=" }));
    }
    s + "   }\n"
}
