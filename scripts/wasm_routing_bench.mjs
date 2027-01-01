#!/usr/bin/env node
// Times one function's PUBLIC batch call two ways, ta-lib/js and the default
// entry with the WASM engine forced, to feed ta_codegen/input/wasm_routing.yaml
// through scripts/wasm_routing_table.py.
//
// Usage: node scripts/wasm_routing_bench.mjs <package-dir> <FUNC> [--bars=30,60,...]
//                                            [--rounds=N] [--sample-ms=20] [--warm-ms=1000]
//                                            [--form=options|params|buffered|abstract]
//                                            [--tail=K] [--engine=force|table]
//                                            [--core=default|other|alternate]
//
// <package-dir> is an installed `ta-lib` package, or the library directory with
// dist/ built (bytes module included). Prints one JSON line per (function, bars).
// Run it inside `scripts/quiet.py measure`; scripts/wasm_routing_run.sh drives it.
// It re-executes itself under `--single-threaded-gc` when started without it.
//
// --form picks the call both arms time: `options` (the default, and the only
// form the table takes) passes an options object and lets the call allocate its
// outputs; `params` does too, with every optional parameter at its default in
// the object; `buffered` passes output buffers allocated once per bar count;
// `abstract` calls a parameter holder of ta-lib/js/abstract against one of
// ta-lib/abstract, each bound once per window.
//
// --tail=K asks for the last K bars (startIdx n - K) of an n-bar input; not with
// `abstract`. --engine=table leaves the default entry in table mode instead of
// forcing WASM, so its arm, still named `wasm`, times whichever engine the table
// picks, and each line says in `inModule` whether the checked call ran in WASM.
// --core=other passes both arms one `Core` off the defaults only in a setting
// the function does not read, an unstable period for a candlestick and a
// candle factor for any other, so the work and the bits are the defaults'.
// --core=alternate passes, call by call, no `core` and that `Core`, so every
// call of the wasm arm installs settings. Under either, a fall-through of the
// wasm arm is counted in `fallThroughs` over the timed rounds, of `timedCalls`,
// rather than ending the run.
// A line names each of these only when given; the routing table refuses
// such lines, as it does every form but `options`.
//
// One function per process: V8's tier-up, inlining and GC state left behind by
// another function's calls would bias whichever arm runs after them.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PerformanceObserver, constants as perfConstants, performance } from 'node:perf_hooks';

// V8's parallel GC can fall into a run of full GCs that free almost nothing and
// slow both arms for the rest of the process; the single-threaded GC does not.
if (!process.execArgv.some((a) => a === '--single-threaded-gc' || a === '--single_threaded_gc')) {
  const child = spawnSync(process.execPath, [...process.execArgv, '--single-threaded-gc', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' });
  if (child.error) throw child.error;
  if (child.signal) process.kill(process.pid, child.signal);
  process.exit(child.status ?? 1);
}

const FORMS = ['options', 'params', 'buffered', 'abstract'];
const ENGINES = ['force', 'table'];
const CORES = ['default', 'other', 'alternate'];
const DEFAULT_BARS = [30, 60, 125, 250, 500, 1000, 2500, 5000, 10000, 50000, 100000, 200000];

function usage(msg) {
  if (msg) console.error(msg);
  console.error('usage: wasm_routing_bench.mjs <package-dir> <FUNC> [--bars=a,b,...] [--rounds=N] [--sample-ms=MS] [--warm-ms=MS] [--form=options|params|buffered|abstract] [--tail=K] [--engine=force|table] [--core=default|other|alternate]');
  process.exit(2);
}

const positional = [];
const opt = { bars: DEFAULT_BARS, rounds: 15, sampleMs: 20, warmMs: 1000, form: 'options', tail: undefined, engine: 'force', core: 'default' };
for (const a of process.argv.slice(2)) {
  const m = /^--([a-z-]+)=(.*)$/.exec(a);
  if (!m) {
    positional.push(a);
    continue;
  }
  const [, k, v] = m;
  if (k === 'bars') opt.bars = v.split(',').map(Number);
  else if (k === 'rounds') opt.rounds = Number(v);
  else if (k === 'sample-ms') opt.sampleMs = Number(v);
  else if (k === 'warm-ms') opt.warmMs = Number(v);
  else if (k === 'form') opt.form = v;
  else if (k === 'tail') opt.tail = Number(v);
  else if (k === 'engine') opt.engine = v;
  else if (k === 'core') opt.core = v;
  else usage(`unknown option --${k}`);
}
if (positional.length !== 2) usage();
if (!opt.bars.every((b) => Number.isInteger(b) && b > 0)) usage('--bars takes positive integers');
if (!(Number.isInteger(opt.rounds) && opt.rounds >= 1)) usage('--rounds takes a positive integer');
if (!FORMS.includes(opt.form)) usage(`--form takes ${FORMS.join(', ')}`);
if (!ENGINES.includes(opt.engine)) usage(`--engine takes ${ENGINES.join(', ')}`);
if (!CORES.includes(opt.core)) usage(`--core takes ${CORES.join(', ')}`);
if (opt.tail !== undefined && !(Number.isInteger(opt.tail) && opt.tail >= 1)) usage('--tail takes a positive integer');
if (opt.tail !== undefined && opt.form === 'abstract') usage('--tail does not apply to --form=abstract');
const tableMode = opt.engine === 'table';
const [pkgArg, FUNC] = positional;
const head = { func: FUNC, form: opt.form, ...(opt.tail !== undefined && { tail: opt.tail }), ...(tableMode && { engine: 'table' }), ...(opt.core !== 'default' && { core: opt.core }) };
const bars = [...new Set(opt.bars)].sort((a, b) => a - b);

// --- the package's own entries, as a consumer's import would resolve them ---
const pkgDir = resolve(pkgArg);
const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
if (manifest.name !== 'ta-lib') usage(`${pkgDir} is not the ta-lib package`);
const fileOf = (target) => pathToFileURL(join(pkgDir, target)).href;
const exp = manifest.exports;
const emit = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const nodeEntry = fileOf(exp['.'].node.default);
const engine = await import(nodeEntry);
const js = await import(fileOf(exp['./js'].default));
// The routed abstract entry loads every engine module, and the more code a
// process loads, the likelier the GC storm above: metadata comes from the pure one.
const pureAbstract = exp['./js/abstract'];
if (opt.form === 'abstract' && pureAbstract === undefined) {
  emit({ ...head, error: 'this package has no ta-lib/js/abstract, so no routed ta-lib/abstract to time against it' });
  process.exit(1);
}
const meta = await import(fileOf((pureAbstract ?? exp['./abstract']).default));
const routedAbstract = opt.form === 'abstract' ? await import(fileOf(exp['./abstract'].node?.default ?? exp['./abstract'].default)) : null;
// The hooks must be the module instance the entry itself imports, or setting the
// mode changes nothing; engineStatus() after a forced call proves it below.
const hooks = await import(new URL('../runtime/wasm.js', nodeEntry).href);

const info = meta.Functions.byName(FUNC);
if (info === undefined) usage(`${FUNC}: not a function of this package`);
const want = FUNC.replace(/_/g, '').toLowerCase();
// A reserved word is exported with a trailing underscore (`var_`); the lookback keeps the bare stem.
const fname = Object.keys(js).find((k) => typeof js[k] === 'function' && k.replace(/_$/, '').toLowerCase() === want);
if (fname === undefined) usage(`${FUNC}: no batch function in ta-lib/js`);
const jsFn = js[fname];
const wasmFn = engine[fname];

if (wasmFn === jsFn) {
  emit({ ...head, wasm: false, note: 'no WASM export: the default entry re-exports ta-lib/js' });
  process.exit(0);
}

function otherCore() {
  const b = new js.CoreBuilder();
  if (/^CDL/.test(FUNC)) return b.unstablePeriod(js.FuncUnstId.RSI, 3).build();
  const doji = js.Core.DEFAULT.candleSetting(js.CandleSettingType.BODY_DOJI);
  return b.candleSetting(js.CandleSettingType.BODY_DOJI, doji.rangeType, doji.avgPeriod, doji.factor * 2).build();
}
const core = opt.core === 'default' ? undefined : otherCore();
// The `core` of each call in turn: a timed loop takes them by `i & 1`.
const cores = opt.core === 'alternate' ? [undefined, core] : [core];
const lenient = opt.core !== 'default';
const coreKey = (c) => (c === undefined ? [] : [['core', c]]);

const lookback = js[fname.replace(/_$/, '') + 'Lookback']({ core });
const outKey = info.outputs[0].key;

// --- input series ---
// Opens gap away from the previous close so candlestick patterns fire; prices
// have two decimals (dyadic values hide rounding differences), volume is positive.
function series(n) {
  let s = 0x2545f491;
  const rnd = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const r2 = (x) => Math.round(x * 100) / 100;
  const o = new Float64Array(n), h = new Float64Array(n), l = new Float64Array(n);
  const c = new Float64Array(n), v = new Float64Array(n), oi = new Float64Array(n);
  let prev = 100;
  let trend = 1;
  for (let i = 0; i < n; i++) {
    // Runs of one colour, dojis and shaven bars, so the multi-bar and
    // marubozu-based patterns fire too.
    if (rnd() < 0.15) trend = -trend;
    const gap = (rnd() < 0.5 ? -1 : 1) * prev * (rnd() < 0.2 ? 0.02 + 0.03 * rnd() : 0.002 + 0.01 * rnd());
    let open = r2(prev + gap);
    const sign = rnd() < 0.7 ? trend : -trend;
    const body = rnd() < 0.1 ? 0 : sign * (0.002 + 0.03 * rnd()) * open;
    let close = r2(open + body);
    if (close < 20 || close > 500) close = r2(open - body);
    open = Math.max(open, 1);
    close = Math.max(close, 1);
    o[i] = open;
    c[i] = close;
    const shaven = rnd() < 0.12;
    h[i] = shaven || rnd() < 0.1 ? Math.max(open, close) : r2(Math.max(open, close) * (1 + 0.015 * rnd() * rnd()));
    l[i] = shaven || rnd() < 0.1 ? Math.min(open, close) : r2(Math.min(open, close) * (1 - 0.015 * rnd() * rnd()));
    v[i] = 1000 + Math.floor(rnd() * 100000);
    oi[i] = 5000 + Math.floor(rnd() * 50000);
    prev = close;
  }
  return { open: o, high: h, low: l, close: c, volume: v, openInterest: oi };
}

const { InputType, InputFlags } = meta;
const COMPONENTS = [
  [InputFlags.PRICE_OPEN, 'open'],
  [InputFlags.PRICE_HIGH, 'high'],
  [InputFlags.PRICE_LOW, 'low'],
  [InputFlags.PRICE_CLOSE, 'close'],
  [InputFlags.PRICE_VOLUME, 'volume'],
  [InputFlags.PRICE_OPENINTEREST, 'openInterest'],
];
// Real inputs take close, then open, high, low in call order (BETA, CORREL, ADD...).
const REAL_ORDER = ['close', 'open', 'high', 'low'];
// An arm's calls take windows of the series in turn: over one short input the CPU
// learns every branch by heart, which flatters the arm that branches. A Zen 4 still
// does over 32,768 bars, and from 131,072 on memory costs x86-64 time, an Apple M2 little.
const FEED_BARS = 65536;
// Under 66 bars this shortens the walk, which hardly moves the ratio.
const MAX_WINDOWS = 1000;
const base = series(Math.max(FEED_BARS, bars[bars.length - 1]));
const windowsOf = (n) => Math.min(MAX_WINDOWS, Math.max(1, Math.floor(FEED_BARS / n)));

// Special case, keyed on the input's name: MAVP's `periods` must hold periods
// within the default [minPeriod, maxPeriod], or every bar clamps to one period.
function periods(n) {
  const lo = info.optInputs.find((p) => p.key === 'minPeriod')?.defaultValue ?? 2;
  const hi = info.optInputs.find((p) => p.key === 'maxPeriod')?.defaultValue ?? 30;
  const a = new Float64Array(n);
  for (let i = 0; i < n; i++) a[i] = lo + ((i * 7919) % (hi - lo + 1));
  return a;
}

function argsFor(n, at) {
  const args = [];
  let reals = 0;
  for (const input of info.inputs) {
    if (input.type === InputType.PRICE) {
      const p = {};
      for (const [flag, name] of COMPONENTS) if (input.flags & flag) p[name] = base[name].slice(at, at + n);
      args.push(p);
    } else if (input.type === InputType.REAL) {
      args.push(input.key === 'periods' ? periods(n) : base[REAL_ORDER[reals++ % REAL_ORDER.length]].slice(at, at + n));
    } else {
      console.error(`${FUNC}: input ${input.paramName} of type ${input.type} is not supported`);
      process.exit(2);
    }
  }
  return args;
}

// --- timing ---
const sink = new Float64Array(16);
globalThis.__wasmRoutingSink = sink;

// Each arm's loop is compiled from its own source (new Function), so the two
// loops have separate feedback: a shared loop would see two call targets and
// stop inlining either. `call` names the window `w` of the `count`, which goes
// on from one run to the next, so the slower arm reaches the last ones too.
function runner(fn, bound, call, read, count) {
  const names = Object.keys(bound);
  const body =
    `let w = 0;\n` +
    `return function run(reps) {\n` +
    `  const t0 = process.hrtime.bigint();\n` +
    `  for (let i = 0; i < reps; i++, w = w + 1 < ${count} ? w + 1 : 0) {\n` +
    `    const r = ${call};\n` +
    `    sink[i & 15] = ${read};\n` +
    `  }\n` +
    `  return Number(process.hrtime.bigint() - t0);\n` +
    `};`;
  return new Function('f', 'sink', 'process', ...names, body)(fn, sink, process, ...Object.values(bound));
}

const bitsOf = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
function sameBits(a, b) {
  const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
  if (ka.join() !== kb.join()) return false;
  for (const k of ka) {
    if (k === 'begIdx') {
      if (a[k] !== b[k]) return false;
    } else if (!(ArrayBuffer.isView(a[k]) && ArrayBuffer.isView(b[k])) || a[k].constructor !== b[k].constructor || !bitsOf(a[k]).equals(bitsOf(b[k]))) {
      return false;
    }
  }
  return true;
}

const sameBuffers = (a, b) => a.every((x, k) => bitsOf(x).equals(bitsOf(b[k])));
const blank = (n) => info.outputs.map((o) => (o.type === meta.OutputType.REAL ? new Float64Array(n) : new Int32Array(n)));

function holder(lib, args, outs, c) {
  const f = lib.Functions.byName(FUNC);
  const h = f.newCall(c);
  f.inputs.forEach((input, i) => (input.type === lib.InputType.PRICE ? h.setPriceInput(i, args[i]) : h.setInput(i, args[i])));
  outs.forEach((o, k) => h.setOutput(k, o));
  return h;
}

// Each arm: `once()` makes the calls the bit check compares, on the first window,
// one per entry of `cores`, and `run` is its timed loop over every window.
const pick = cores.length === 1 ? 'o0' : '((i & 1) === 0 ? o0 : o1)';
const each = (same) => (got, ref) => got.length === ref.length && got.every((g, k) => same(g, ref[k]));
function armsFor(n, windows) {
  const args = windows[0], count = windows.length;
  const named = Object.fromEntries(args.map((_, i) => ['a' + i, windows.map((w) => w[i])]));
  const list = Object.keys(named).map((a) => a + '[w]').join(', ');
  const read = `r[${JSON.stringify(outKey)}][0]`;
  const tail = opt.tail === undefined ? [] : [['startIdx', n - opt.tail]];
  if (opt.form === 'options' && tail.length === 0 && core === undefined) {
    const arm = (fn) => ({ once: () => [fn(...args, {})], run: runner(fn, named, `f(${list}, {})`, read, count) });
    return { js: arm(jsFn), wasm: arm(wasmFn), same: each(sameBits), out: (ref) => ref[0][outKey] };
  }
  const objects = (entries) => Object.fromEntries(cores.map((c, k) => ['o' + k, Object.fromEntries([...entries, ...tail, ...coreKey(c)])]));
  if (opt.form === 'options' || opt.form === 'params') {
    const params = opt.form === 'params' ? info.optInputs.map((p) => [p.key, p.defaultValue]) : [];
    const arm = (fn) => {
      const os = objects(params);
      return { once: () => Object.values(os).map((o) => fn(...args, o)), run: runner(fn, { ...named, ...os }, `f(${list}, ${pick})`, read, count) };
    };
    return { js: arm(jsFn), wasm: arm(wasmFn), same: each(sameBits), out: (ref) => ref[0][outKey] };
  }
  if (opt.form === 'buffered') {
    const arm = (fn) => {
      const bufs = blank(n);
      const os = objects(info.outputs.map((x, k) => [x.key === 'values' ? x.paramName : x.key, bufs[k]]));
      return { bufs, once: () => Object.values(os).map((o) => fn(...args, o)), run: runner(fn, { ...named, ...os }, `f(${list}, ${pick})`, read, count) };
    };
    const a = { js: arm(jsFn), wasm: arm(wasmFn) };
    const into = (r, bufs) => info.outputs.every((x, k) => r[x.key].buffer === bufs[k].buffer);
    return {
      ...a,
      same: (got, ref) => each((g, r) => into(g, a.wasm.bufs) && into(r, a.js.bufs) && sameBits(g, r))(got, ref) && sameBuffers(a.wasm.bufs, a.js.bufs),
      out: (ref) => ref[0][outKey],
    };
  }
  const arm = (lib) => {
    const bufs = blank(n);
    const holders = cores.map((c) => windows.map((a) => holder(lib, a, bufs, c)));
    const [h, g] = holders;
    const call = g === undefined ? 'f[w].call(0, e)' : '((i & 1) === 0 ? f : g)[w].call(0, e)';
    return { bufs, once: () => holders.map((x) => x[0].call(0, n - 1)), run: runner(h, { g, e: n - 1 }, call, 'r.count', count) };
  };
  const a = { js: arm(meta), wasm: arm(routedAbstract) };
  return {
    ...a,
    same: (got, ref) => each((x, y) => x.begIdx === y.begIdx && x.count === y.count)(got, ref) && sameBuffers(a.wasm.bufs, a.js.bufs),
    out: (ref) => a.js.bufs[0].subarray(0, ref[0].count),
  };
}

const NOT_WASM = {
  options: 'forced call did not run in WASM with the bits of ta-lib/js',
  params: 'forced call did not run in WASM with the bits of ta-lib/js',
  buffered: 'forced call into caller buffers did not run in WASM with the bits of ta-lib/js (a package from before buffered calls ran in WASM fails here)',
  abstract: 'forced ta-lib/abstract call did not run in WASM with the bits of ta-lib/js/abstract (a package whose ta-lib/abstract is not routed fails here)',
};

const settle = () => new Promise((r) => setImmediate(r));
// Node creates a gc entry from a native immediate after the collection, so the
// entries of a synchronous timed loop exist only once the event loop has turned.
function watchMajorGcs() {
  const seen = [];
  const observer = new PerformanceObserver((list) => seen.push(...list.getEntries()));
  observer.observe({ type: 'gc' });
  const t0 = performance.now();
  return async () => {
    const t1 = performance.now();
    await settle();
    await settle();
    seen.push(...observer.takeRecords());
    observer.disconnect();
    return seen.filter((e) => (e.detail?.kind ?? e.kind) === perfConstants.NODE_PERFORMANCE_GC_MAJOR && e.startTime >= t0 && e.startTime <= t1).length;
  };
}

const sampleNs = opt.sampleMs * 1e6;
// From the fastest per-call time seen, over at least three runs: a first call at
// a new size can pay a recompile that would otherwise shrink the sample tenfold.
function calibrate(run) {
  let reps = 1, perCall = Infinity, long = 0;
  while (long < 3) {
    const t = Math.max(run(reps), 1);
    perCall = Math.min(perCall, t / reps);
    if (t >= sampleNs / 2) long++;
    reps = Math.min(reps * 100, Math.max(1, Math.ceil(sampleNs / perCall)));
  }
  return Math.max(1, Math.round(sampleNs / perCall));
}

function stats(ns) {
  const s = [...ns].sort((a, b) => a - b);
  const q = (p) => {
    const x = p * (s.length - 1), i = Math.floor(x);
    return i + 1 < s.length ? s[i] + (s[i + 1] - s[i]) * (x - i) : s[i];
  };
  const median = q(0.5);
  const r = (x) => Math.round(x * 100) / 100;
  return {
    min: r(s[0]),
    median: r(median),
    max: r(s[s.length - 1]),
    spread: r((100 * (s[s.length - 1] - s[0])) / median),
    iqr: r((100 * (q(0.75) - q(0.25))) / median),
  };
}

if (!tableMode) hooks.setEngineMode('force');
else if (typeof engine.ready !== 'function') usage('this package\'s default entry has no ready(), so no table mode to time');
else await engine.ready();
const measured = bars.filter((n) => n >= lookback + 2 && !(opt.tail > n));
for (const n of bars) {
  if (n < lookback + 2) emit({ ...head, bars: n, lookback, skip: 'bars below lookback + 2' });
  else if (opt.tail > n) {
    console.error(`${FUNC}: skipping ${n} bars: --tail=${opt.tail} is longer than the input`);
    emit({ ...head, bars: n, lookback, skip: 'bars below --tail' });
  }
}

let warmed = false;
for (const n of measured) {
  const form = armsFor(n, Array.from({ length: windowsOf(n) }, (_, w) => argsFor(n, w * n)));

  hooks.resetFallThroughs();
  const entered = hooks.moduleCalls();
  const got = form.wasm.once();
  const moduleCalls = hooks.moduleCalls() - entered;
  const fell = hooks.fallThroughCount();
  const status = hooks.engineStatus();
  const ref = form.js.once();
  const equal = form.same(got, ref);
  const inModule = moduleCalls === cores.length;
  if (!equal || (!lenient && (fell !== 0 || (tableMode ? moduleCalls > 1 : !inModule || status.engine !== 'wasm')))) {
    const error = tableMode ? 'table-mode call fell through, entered the module more than once, or differs from the bits of ta-lib/js' : NOT_WASM[opt.form];
    emit({ ...head, bars: n, error, fallThroughs: fell, moduleCalls, reason: hooks.lastFallThrough(), engine: status, bitsEqual: equal });
    process.exit(1);
  }
  const out = form.out(ref);
  let nonzero = 0;
  for (let i = 0; i < out.length; i++) if (out[i] !== 0) nonzero++;

  const arms = { js: form.js.run, wasm: form.wasm.run };
  if (!warmed) {
    // Past TurboFan tier-up for both arms, alternating so neither is warmer.
    const until = { js: opt.warmMs * 1e6, wasm: opt.warmMs * 1e6 };
    let reps = 1;
    while (until.js > 0 || until.wasm > 0) {
      for (const k of ['js', 'wasm']) if (until[k] > 0) until[k] -= arms[k](reps);
      reps = Math.min(reps * 2, 1 << 20);
    }
    warmed = true;
  }
  const reps = { js: calibrate(arms.js), wasm: calibrate(arms.wasm) };
  arms.js(reps.js);
  arms.wasm(reps.wasm);

  const ns = { js: [], wasm: [] };
  const fellBefore = hooks.fallThroughCount();
  const majorGcs = watchMajorGcs();
  for (let r = 0; r < opt.rounds; r++) {
    for (const k of r % 2 === 0 ? ['js', 'wasm'] : ['wasm', 'js']) ns[k].push(arms[k](reps[k]) / reps[k]);
  }
  const majors = await majorGcs();
  const fellDuring = hooks.fallThroughCount();
  const fellTimed = fellDuring - fellBefore;
  if (fellDuring !== 0 && !lenient) {
    emit({ ...head, bars: n, error: 'fall-through while timing', fallThroughs: fellDuring, reason: hooks.lastFallThrough() });
    process.exit(1);
  }
  const js_ = { reps: reps.js, ...stats(ns.js) };
  const wasm_ = { reps: reps.wasm, ...stats(ns.wasm) };
  emit({
    ...head,
    bars: n,
    lookback,
    rounds: opt.rounds,
    bitsEqual: true,
    fallThroughs: fellTimed,
    ...((tableMode || lenient) && { inModule }),
    ...(lenient && { timedCalls: reps.wasm * opt.rounds, ...(fellTimed !== 0 && { reason: hooks.lastFallThrough() }) }),
    majorGcs: majors,
    nonzero,
    outputs: out.length,
    js: js_,
    wasm: wasm_,
    ratio: Math.round((wasm_.median / js_.median) * 10000) / 10000,
  });
}
