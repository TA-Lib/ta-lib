//! The Rust rendering of a [`segments::Plan`](super::segments::Plan), over
//! `templates/rust/lanes.rs`.

use super::segments::{least, nest, Op, Plan, Slot, Stream};
use crate::ir::Expr;

/// Where the kernels run: LLVM packs four doubles there. Not WebAssembly, whose
/// module carries every function it holds to the page.
const WHERE: &str = "#[cfg(any(target_arch = \"x86_64\", target_arch = \"aarch64\"))]";

/// The loop's pass, to go right above the function's `impl` block.
pub(crate) fn step(plan: &Plan) -> String {
    let zero = |k: usize| plan.ops[k] == Op::Const(0);
    let body = nest(plan, &|op, t| {
        let call = |name: &str, args: &[usize]| {
            let args: Vec<String> = args.iter().map(|k| t(*k)).collect();
            format!("{name}({})", args.join(", "))
        };
        match *op {
            Op::In(k, back) => plan.input_name(k, back),
            Op::Carried(k) => plan.carried_name(k),
            Op::Inv(k) => format!("k[{k}]"),
            Op::Const(bits) => format!("all({:?})", f64::from_bits(bits)),
            Op::Add(a, b) => call("add", &[a, b]),
            Op::Sub(a, b) => call("sub", &[a, b]),
            Op::Mul(a, b) => call("mul", &[a, b]),
            Op::Div(a, b) => call("div", &[a, b]),
            Op::Fma(a, b, c) => call("fma", &[a, b, c]),
            Op::Neg(a) => call("neg", &[a]),
            Op::Abs(a) => call("abs", &[a]),
            Op::Less(a, b) => call("less", &[a, b]),
            Op::LessEq(a, b) => call("less_eq", &[a, b]),
            Op::Equal(a, b) => call("equal", &[a, b]),
            Op::And(a, b) => call("and", &[a, b]),
            Op::Or(a, b) => call("or", &[a, b]),
            Op::Not(a) => call("not", &[a]),
            Op::Select(m, a, b) => match plan.ops[m] {
                Op::Less(x, y) if (x, y) == (b, a) => call("larger", &[a, b]),
                Op::Less(x, y) if (x, y) == (a, b) => call("smaller", &[a, b]),
                _ if zero(b) => call("keep", &[m, a]),
                _ if zero(a) => call("clear", &[m, b]),
                _ => call("pick", &[m, a, b]),
            },
        }
    });
    let (i, c, k) = sizes(plan);
    let mut out = format!(
        "{WHERE}\nuse super::lanes::*;\n\n\
        /// A pass of the function's last loop, on four lanes.\n{WHERE}\n\
        #[cfg_attr(target_arch = \"x86_64\", target_feature(enable = \"fma\"))]\n\
        #[cfg_attr(target_arch = \"aarch64\", target_feature(enable = \"neon\"))]\n#[inline]\n\
        fn lanes_pass(c: &mut [V4; {c}], {}: &[V4; {k}], x: &[[V4; 8]; {i}], bar: usize) -> V4 {{\n",
        if k == 0 { "_k" } else { "k" }
    );
    let names: Vec<String> = (0..c).map(|k| plan.carried_name(k)).collect();
    out.push_str(&format!("    let [{}] = *c;\n", names.join(", ")));
    for (j, s) in plan.inputs.iter().enumerate() {
        for b in 0..=s.back {
            let read = plan.ops.contains(&Op::In(j, b));
            if read {
                let at = if b == 0 { "bar".to_string() } else { format!("bar - {b}") };
                out.push_str(&format!("    let {} = x[{j}][{at}];\n", plan.input_name(j, b)));
            }
        }
    }
    for (i, e) in &body.named {
        out.push_str(&format!("    let v{i} = {e};\n"));
    }
    let next: Vec<String> = plan.carried.iter().map(|c| body.text[c.next].clone()).collect();
    out.push_str(&format!("    *c = [{}];\n    {}\n}}\n\n", next.join(", "), body.text[plan.results[0]]));
    out
}

fn sizes(plan: &Plan) -> (usize, usize, usize) {
    (plan.inputs.len(), plan.carried.len(), plan.invariants.len())
}

/// `{snake}_lanes`, for the function's `impl` block.
pub(crate) fn kernel(snake: &str, plan: &Plan) -> String {
    let (i, c, k) = sizes(plan);
    format!(
        "    /// The last loop of [`Core::{snake}_impl`], all passes of it, or `false`\n\
        \x20   /// and none of them.\n\
        \x20   {WHERE}\n\
        \x20   fn {snake}_lanes(&self, on: Lanes<'_, {i}, {c}, {k}>) -> bool {{\n\
        \x20       #[cfg(target_arch = \"x86_64\")]\n\
        \x20       return ta_lib_dispatch::dispatch_fma!(self, {snake}_lanes_packed, no_lanes, (on));\n\
        \x20       #[cfg(target_arch = \"aarch64\")]\n\
        \x20       return ta_lib_dispatch::dispatch_neon!(self, {snake}_lanes_packed, no_lanes, (on));\n\
        \x20   }}\n\
        \x20   {WHERE}\n\
        \x20   #[cfg_attr(target_arch = \"x86_64\", target_feature(enable = \"fma\"))]\n\
        \x20   #[cfg_attr(target_arch = \"aarch64\", target_feature(enable = \"neon\"))]\n\
        \x20   #[inline(never)]\n\
        \x20   fn {snake}_lanes_packed(&self, on: Lanes<'_, {i}, {c}, {k}>) -> bool {{\n\
        \x20       on.run(|c, k, x, bar| lanes_pass(c, k, x, bar));\n\
        \x20       true\n\
        \x20   }}\n"
    )
}

fn at(s: &Stream, back: usize) -> String {
    match s.offset - i64::try_from(back).unwrap_or(0) {
        0 => s.cursor.clone(),
        k if k > 0 => format!("{} + {k}", s.cursor),
        k => format!("{} - {}", s.cursor, -k),
    }
}

/// The function's last loop: the kernel's call, and `the_loop`, already
/// indented for it, as the other branch.
pub(crate) fn call(snake: &str, plan: &Plan, expr: &dyn Fn(&Expr) -> String, the_loop: &str) -> String {
    let halves = least(plan);
    let out = &plan.outputs[0];
    let list = |v: Vec<String>| v.join(", ");
    let entry = |s: &Stream, back: usize| format!("{}[{}]", s.array, at(s, back));
    let carried = plan.carried.iter().map(|c| match &c.slot {
        Slot::Local(n) => n.clone(),
        Slot::LastOutput(_) => entry(out, 1),
    });
    let mut before = vec![vec!["0.0".to_string(); 4]; plan.inputs.len()];
    for (k, b, held) in plan.before() {
        before[k][b - 1] = held.map_or_else(|| entry(&plan.inputs[k], b), str::to_string);
    }
    let least = if halves % 2 == 0 { format!("{} * warm", halves / 2) } else { format!("{halves} * (warm / 2)") };
    let mut tests = vec!["bars >= least".to_string()];
    if plan.carried.iter().any(|c| matches!(c.slot, Slot::LastOutput(_))) {
        tests.push(format!("{} >= {}", out.cursor, 1 - out.offset));
    }
    let mut s = format!(
        "        {WHERE}\n\
        \x20       let laned = {{\n\
        \x20           let bars = if {} {{ ({}) as usize }} else {{ 0 }};\n\
        \x20           let warm = ((({}) + 7) & !3) as usize;\n\
        \x20           let least = ({least}).max(256);\n\
        \x20           if {} && self.{snake}_lanes(Lanes {{\n\
        \x20               bars,\n\
        \x20               warm,\n\
        \x20               least,\n\
        \x20               inputs: [{}],\n\
        \x20               before: [{}],\n\
        \x20               carried: [{}],\n\
        \x20               fixed: [{}],\n\
        \x20               out: &mut {}[{}..],\n\
        \x20           }}) {{\n",
        expr(&plan.guard),
        expr(&plan.trip),
        expr(&plan.warm),
        tests.join(" && "),
        list(plan.inputs.iter().map(|s| format!("&{}[{}..]", s.array, at(s, 0))).collect()),
        list(before.iter().map(|b| format!("[{}]", b.join(", "))).collect()),
        list(carried.collect()),
        list(plan.invariants.iter().map(expr).collect()),
        out.array,
        at(out, 0),
    );
    for (v, by) in &plan.steps {
        s.push_str(&format!("                {v} {} bars;\n", if *by > 0 { "+=" } else { "-=" }));
    }
    s.push_str(&format!(
        "                true\n            }} else {{\n                false\n            }}\n        }};\n\
        \x20       #[cfg(not(any(target_arch = \"x86_64\", target_arch = \"aarch64\")))]\n\
        \x20       let laned = false;\n\
        \x20       if !laned {{\n{the_loop}        }}\n"
    ));
    s
}
