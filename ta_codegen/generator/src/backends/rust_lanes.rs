//! The Rust rendering of a [`segments::Plan`](super::segments::Plan), over
//! `templates/rust/lanes.rs`.

use super::segments::{least as least_halves, nest, Op, Plan, Slot, Stream};
use crate::ir::{EnumDef, Expr, FuncDef};
use std::collections::HashMap;

/// Where `lanes.rs` has vectors. Not WebAssembly, whose module carries every
/// function it holds to the page.
const WHERE: &str = "#[cfg(any(target_arch = \"x86_64\", target_arch = \"aarch64\"))]";

/// The loop's passes, to go right above the function's `impl` block.
#[allow(clippy::many_single_char_names)] // an operation's operands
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
            Op::Test(_) => unreachable!("no plan holds one"),
            Op::Inv(k) => format!("$k[{k}]"),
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
    let o = plan.outputs.len();
    let mut out = format!(
        "{WHERE}\nuse super::lanes::*;\n\n\
        /// A pass of the function's last loop, on four lanes. A macro because\n\
        /// `inline(always)` is not allowed beside `target_feature`, and a pass left\n\
        /// as a call keeps its carried values in memory.\n{WHERE}\n\
        macro_rules! lanes_pass {{\n\
        \x20   ($c:ident, $k:ident, $x:ident, $bar:expr) => {{{{\n",
    );
    let names: Vec<String> = (0..c).map(|k| plan.carried_name(k)).collect();
    out.push_str(&format!("        let [{}] = $c;\n", names.join(", ")));
    for (j, s) in plan.inputs.iter().enumerate() {
        for b in 0..=s.back {
            let read = plan.ops.contains(&Op::In(j, b));
            if read {
                let at = if b == 0 { "$bar".to_string() } else { format!("$bar - {b}") };
                out.push_str(&format!("        let {} = $x[{j}][{at}];\n", plan.input_name(j, b)));
            }
        }
    }
    for (i, e) in &body.named {
        out.push_str(&format!("        let v{i} = {e};\n"));
    }
    let next: Vec<String> = plan.carried.iter().map(|c| body.text[c.next].clone()).collect();
    out.push_str(&format!(
        "        ([{}], [{}])\n    }}}};\n}}\n\n\
        /// Four of them.\n{WHERE}\n\
        #[cfg_attr(target_arch = \"x86_64\", target_feature(enable = \"fma\"))]\n\
        #[cfg_attr(target_arch = \"aarch64\", target_feature(enable = \"neon\"))]\n#[inline]\n\
        fn lanes_block(carried: &mut [V4; {c}], {fixed}: &[V4; {k}], x: &[[V4; 8]; {i}]) -> [[V4; 4]; {o}] {{\n\
        \x20   let c = *carried;\n\
        \x20   let (c, y0) = lanes_pass!(c, {fixed}, x, NEW);\n\
        \x20   let (c, y1) = lanes_pass!(c, {fixed}, x, NEW + 1);\n\
        \x20   let (c, y2) = lanes_pass!(c, {fixed}, x, NEW + 2);\n\
        \x20   let (c, y3) = lanes_pass!(c, {fixed}, x, NEW + 3);\n\
        \x20   *carried = c;\n\
        \x20   [{}]\n}}\n\n",
        next.join(", "),
        plan.results.iter().map(|r| body.text[*r].clone()).collect::<Vec<_>>().join(", "),
        (0..o).map(|n| format!("[y0[{n}], y1[{n}], y2[{n}], y3[{n}]]")).collect::<Vec<_>>().join(", "),
        fixed = if k == 0 { "_k" } else { "k" },
    ));
    out
}

fn sizes(plan: &Plan) -> (usize, usize, usize) {
    (plan.inputs.len(), plan.carried.len(), plan.invariants.len())
}

fn at(s: &Stream, back: usize) -> String {
    match s.offset - i64::try_from(back).unwrap_or(0) {
        0 => s.cursor.clone(),
        k if k > 0 => format!("{} + {k}", s.cursor),
        k => format!("{} - {}", s.cursor, -k),
    }
}

/// The parameter lines and argument names of `{snake}_impl`, out of its text.
fn params(text: &str) -> (&str, String) {
    let from = text.find("        &self,\n").expect("a method") + "        &self,\n".len();
    let lines = &text[from..from + text[from..].find("    ) -> RetCode {\n").expect("a signature")];
    let names: Vec<&str> = lines.lines().filter_map(|l| l.trim().trim_start_matches("mut ").split(':').next()).collect();
    (lines, names.join(", "))
}

/// `short` is `{snake}_impl`, and `long` the same with [`call`] in the last
/// loop's place: the two, with the way from the one into the other.
pub(crate) fn pair(func: &FuncDef, snake: &str, plan: &Plan, short: &str, long: &str, enums: &HashMap<String, EnumDef>) -> String {
    let (lines, names) = params(long);
    // Of parameters alone, so it reads the same out here.
    let warm = long.lines().find_map(|l| l.trim().strip_prefix(WARM)).and_then(|l| l.strip_suffix(';')).expect("the kernel's warm-up");
    let opts: Vec<&str> = func.optional_inputs.iter().map(|o| o.name.as_str()).collect();
    let checks: String = func.optional_inputs.iter().map(|o| super::rust_lang::gen_opt_param_validation_with(o, "        ", "return None;", enums)).collect();
    let body = &long[long.find("    ) -> RetCode {\n").expect("a signature")..];
    // The check stays out of the loop's own function, where it costs the loop
    // registers. A function dispatched on FMA is apart already.
    let apart = if short.contains(&format!("fn {snake}_impl_scalar(")) {
        String::new()
    } else {
        let inline = WHERE.replace("cfg(", "cfg_attr(").replace(")]", ", inline(never))]");
        format!("        self.{snake}_impl_plain({names})\n    }}\n    {inline}\n    fn {snake}_impl_plain(\n        &self,\n{}    ) -> RetCode {{\n", params(short).0)
    };
    let (entry_sig, rest) = short.split_once("    ) -> RetCode {\n").expect("a signature");
    let enter = format!(
        "    ) -> RetCode {{\n        {WHERE}\n\
        \x20       if endIdx.saturating_sub(startIdx) >= LEAST {{\n\
        \x20           if let Some(retCode) = self.{snake}_long({names}) {{\n\
        \x20               return retCode;\n            }}\n        }}\n{apart}"
    );
    format!(
        "    /// [`Core::{snake}_impl`] with four stretches of its last loop side by side, or\n\
        \x20   /// `None` where that is not faster. Kept out of it: its own code must stay as\n\
        \x20   /// it is without.\n    {WHERE}\n    #[inline(never)]\n\
        \x20   fn {snake}_long(\n        &self,\n{lines}    ) -> Option<RetCode> {{\n{checks}\
        \x20       let lookback = self.{snake}_lookback({}).ok()?;\n\
        \x20       if endIdx <= startIdx.max(lookback) || endIdx - startIdx.max(lookback) <= least({}, {}) {{\n\
        \x20           return None;\n        }}\n\
        \x20       #[cfg(target_arch = \"x86_64\")]\n\
        \x20       return ta_lib_dispatch::try_fma!(self, {snake}_long_packed, ({names}));\n\
        \x20       #[cfg(target_arch = \"aarch64\")]\n\
        \x20       return ta_lib_dispatch::try_neon!(self, {snake}_long_packed, ({names}));\n    }}\n\
        \x20   {WHERE}\n\
        \x20   #[cfg_attr(target_arch = \"x86_64\", target_feature(enable = \"fma\"))]\n\
        \x20   #[cfg_attr(target_arch = \"aarch64\", target_feature(enable = \"neon\"))]\n\
        \x20   fn {snake}_long_packed(\n        &self,\n{lines}{body}{}",
        opts.join(", "),
        warm,
        least_halves(plan),
        entry_sig.replace("        mut ", "        ") + &enter + rest,
    )
}

const WARM: &str = "let warm = ";

/// The kernel's call, in the loop's place.
pub(crate) fn call(plan: &Plan, expr: &dyn Fn(&Expr) -> String) -> String {
    let list = |v: Vec<String>| v.join(", ");
    let entry = |s: &Stream, back: usize| format!("{}[{}]", s.array, at(s, back));
    let carried = plan.carried.iter().map(|c| match &c.slot {
        Slot::Local(n) => n.clone(),
        Slot::LastOutput(o) => entry(&plan.outputs[*o], 1),
    });
    let mut before = vec![vec!["0.0".to_string(); 4]; plan.inputs.len()];
    for (k, b, held) in plan.before() {
        before[k][b - 1] = held.map_or_else(|| entry(&plan.inputs[k], b), str::to_string);
    }
    let mut s = format!(
        "        if {} {{\n\
        \x20           let bars = ({}) as usize;\n\
        \x20           {WARM}warm({}, {});\n\
        \x20           Lanes {{\n\
        \x20               bars,\n\
        \x20               warm,\n\
        \x20               least: least(warm, {}),\n\
        \x20               inputs: [{}],\n\
        \x20               before: [{}],\n\
        \x20               carried: [{}],\n\
        \x20               fixed: [{}],\n\
        \x20               outs: [{}],\n\
        \x20           }}\n\
        \x20           .run(|c, k, x| lanes_block(c, k, x));\n",
        expr(&plan.guard),
        expr(&plan.trip),
        expr(&plan.warm),
        plan.delayed,
        least_halves(plan),
        list(plan.inputs.iter().map(|s| format!("&{}[{}..]", s.array, at(s, 0))).collect()),
        list(before.iter().map(|b| format!("[{}]", b.join(", "))).collect()),
        list(carried.collect()),
        list(plan.invariants.iter().map(expr).collect()),
        list(plan.outputs.iter().map(|s| format!("&mut {}[{}..]", s.array, at(s, 0))).collect()),
    );
    for (v, by) in &plan.steps {
        s.push_str(&format!("            {v} {} bars;\n", if *by > 0 { "+=" } else { "-=" }));
    }
    s + "        }\n"
}
