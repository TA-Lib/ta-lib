/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  122726 MF,CC  First Version
 */

// Streaming by name (#775), swept over the whole registry against each
// function's own stream.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type Arr, type Fn, N, series } from './corpus.ts';
import { bytes, type Named, namedSpecs, rejects } from './contract.ts';
import { Functions as BatchFunctions } from '../src/js/abstract/index.ts';
import {
  CandleSettingType,
  Core,
  CoreBuilder,
  type FuncStream,
  Functions,
  FuncUnstId,
  InputType,
  MAType,
  OptInputType,
  OutputType,
  type PriceBar,
  RangeType,
  type StreamFuncInfo,
  type StreamHolder,
  type StreamInputs,
  TALibError,
} from '../src/abstract/stream.ts';
import type { TypedStream } from '../src/abstract/funcStream.ts';

type Typed = { update: Fn; peek: Fn; value: Fn; outRange(): object; advance(): void; clone(): Typed };

const ALL = Functions.all();
const SPEC = new Map(namedSpecs().map((s) => [s.fn, s]));
const data = series(77);
const H = 200;
const PRICE = { open: 'inOpen', high: 'inHigh', low: 'inLow', close: 'inClose', volume: 'inVolume' } as const;

function spec(f: StreamFuncInfo): Named {
  const s = SPEC.get(f.name);
  assert.ok(s !== undefined, `${f.name}: no typed module`);
  return s;
}

const names = (f: StreamFuncInfo): string[] => spec(f).params.filter((p) => p.kind === 'input').map((p) => p.name);

function bind(f: StreamFuncInfo, len: number, core?: Core): StreamHolder {
  const h = f.newStream(core);
  f.inputs.forEach((inp, i) => {
    if (inp.type === InputType.PRICE) {
      h.setPriceInput(i, Object.fromEntries(Object.entries(PRICE).map(([k, v]) => [k, data[v].subarray(0, len)])));
    } else {
      h.setInput(i, data[inp.paramName].subarray(0, len));
    }
  });
  return h;
}

function bar(f: StreamFuncInfo, t: number): StreamInputs {
  return f.inputs.map((inp) =>
    inp.type === InputType.PRICE ? (Object.fromEntries(Object.entries(PRICE).map(([k, v]) => [k, data[v][t]])) as PriceBar) : data[inp.paramName][t]);
}

/** Distinct parameters, so a value read from the wrong slot changes the answer. */
function options(f: StreamFuncInfo): number[] {
  const MA3 = [MAType.SMA, MAType.EMA, MAType.WMA];
  return f.optInputs.map((o, p) => {
    if (o.type === OptInputType.INTEGER_RANGE) return Math.min(o.min + 2 + p, o.max);
    if (o.type === OptInputType.INTEGER_LIST) return MA3[p % 3];
    if (o.type === OptInputType.REAL_RANGE) return Math.min(o.defaultValue + 0.125 * (p + 1), o.max);
    return o.defaultValue;
  });
}

function open(f: StreamFuncInfo, opts: number[], core?: Core): { named: FuncStream; typed: Typed } {
  const h = bind(f, H, core);
  opts.forEach((v, p) => h.setOptInput(p, v));
  const typed = MODULES.get(f.name)!.open;
  return { named: h.open(), typed: typed(...names(f).map((n) => data[n].subarray(0, H)), ...opts, core) as Typed };
}

const MODULES = new Map<string, { open: Fn; fill: Fn }>();
for (const f of ALL) {
  const stem = spec(f).name;
  const m = (await import(`../src/func/stream/${stem}.ts`)) as Record<string, Fn>;
  MODULES.set(f.name, { open: m[`${stem}OpenPositional`], fill: m[`${stem}OpenAndFillPositional`] });
}

/** A typed handle's answer as the list the by-name call returns. */
function list(f: StreamFuncInfo, r: unknown): number[] {
  if (typeof r === 'number') return [r];
  return f.outputs.map((o) => {
    assert.ok(Object.hasOwn(r as object, o.key), `${f.name}: no ${o.key} in the typed answer`);
    return (r as Record<string, number>)[o.key];
  });
}

const args = (f: StreamFuncInfo, t: number): number[] => names(f).map((n) => data[n][t]);

function same(got: ArrayLike<number>, want: number[], what: string): void {
  // Object.is per element: tells 0 from -0, and takes any NaN for any other.
  assert.deepEqual(Array.from(got), want, what);
}

test('a candle peek takes its range as update does, for a setting that averages over no bar', () => {
  const moved = new Map<string, Set<string>>();
  for (const range of [RangeType.REAL_BODY, RangeType.HIGH_LOW, RangeType.SHADOWS]) {
    const b = new CoreBuilder();
    for (const type of Object.values(CandleSettingType)) {
      if (type !== CandleSettingType.ALL_CANDLE_SETTINGS) b.candleSetting(type, range, 0, 0.6);
    }
    const core = b.build();
    for (const f of ALL.filter((f) => f.name.startsWith('CDL'))) {
      const { typed } = open(f, options(f), core);
      const answers: number[] = [];
      for (let t = H; t < N; t++) {
        const peeked = typed.peek(...args(f, t));
        assert.equal(peeked, typed.update(...args(f, t)), `${f.name} bar ${t}, range ${range}`);
        answers.push(peeked as number);
      }
      moved.set(f.name, (moved.get(f.name) ?? new Set()).add(answers.join()));
    }
  }
  const told = [...moved.values()].filter((s) => s.size === 3).length;
  assert.ok(told >= 20, `only ${told} functions tell the three ranges apart`);
});

test('a stream opened by name answers with the bits of the function\'s own stream, on every function', () => {
  let bars = 0;
  let moved = 0;
  for (const f of ALL) {
    const { named, typed } = open(f, options(f));
    assert.deepEqual({ ...named.outRange() }, { ...typed.outRange() }, `${f.name}: range at open`);
    same(named.value(), list(f, typed.value()), `${f.name}: value at open`);
    const seen = new Set<string>();
    for (let t = H; t < N; t++) {
      const what = `${f.name} bar ${t}`;
      const held = named.value();
      same(named.peek(bar(f, t)), list(f, typed.peek(...args(f, t))), `${what}: peek`);
      same(named.value(), held, `${what}: peek committed`);
      const u = named.update(bar(f, t));
      assert.equal(u.length, f.outputs.length, `${what}: outputs`);
      same(u, list(f, typed.update(...args(f, t))), `${what}: update`);
      same(named.value(), u, `${what}: value`);
      seen.add(u.join());
      bars++;
    }
    if (seen.size > 1) moved++;
    assert.deepEqual({ ...named.outRange() }, { ...typed.outRange() }, `${f.name}: range at the end`);
  }
  assert.equal(bars, ALL.length * (N - H));
  // The rest are patterns this data never forms and functions out of their domain;
  // the next test holds their arguments.
  assert.ok(moved >= 200, `only ${moved} functions changed their answer`);
});

test('update and peek hand every function its own numbers, in the order of its signature', () => {
  for (const f of ALL) {
    const thunks = f.newStream().thunks;
    const sink = {};
    for (const verb of ['update', 'peek'] as const) {
      let got: unknown[] = [];
      const fake = { [verb]: (...a: unknown[]) => ((got = a), sink) } as unknown as TypedStream;
      assert.equal(thunks[verb](fake, bar(f, H), [], sink), true);
      assert.deepEqual(got, f.outputs.length > 1 ? [...args(f, H), sink] : args(f, H), `${f.name}: ${verb}`);
    }
  }
});

test('openAndFill by name fills the outputs of the function\'s own, and goes on as open does', () => {
  let filled = 0;
  for (const f of ALL) {
    const opts = options(f);
    const h = bind(f, H);
    opts.forEach((v, p) => h.setOptInput(p, v));
    const outs = (): Arr[] => f.outputs.map((o) => (o.type === OutputType.REAL ? new Float64Array(H) : new Int32Array(H)));
    const [a, b] = [outs(), outs()];
    a.forEach((o, k) => h.setOutput(k, o));
    const { stream: named, ...range } = h.openAndFill();
    const typed = MODULES.get(f.name)!.fill(...names(f).map((n) => data[n].subarray(0, H)), ...opts, ...b) as Typed;
    assert.deepEqual(range, { ...typed.outRange() }, `${f.name}: range`);
    a.forEach((o, k) => assert.deepEqual(bytes(o), bytes(b[k]), `${f.name}: output ${k}`));
    const opened = h.open();
    same(named.update(bar(f, H)), opened.update(bar(f, H)), `${f.name}: the bar after`);
    filled += range.count;
  }
  assert.ok(filled > ALL.length * 50, `only ${filled} values filled`);
});

test('a clone and a skipped bar behave as the function\'s own, on every function', () => {
  for (const f of ALL) {
    const { named, typed } = open(f, options(f));
    const [nc, tc] = [named.clone(), typed.clone()];
    named.update(bar(f, H));
    same(nc.value(), list(f, tc.value()), `${f.name}: a clone followed its original`);
    nc.advance();
    tc.advance();
    same(nc.update(bar(f, H + 1)), list(f, tc.update(...args(f, H + 1))), `${f.name}: clone after a skipped bar`);
    assert.deepEqual({ ...nc.outRange() }, { ...tc.outRange() }, `${f.name}: clone range`);
    assert.equal(nc.info, f);
  }
});

test('parameters left unset take their defaults, and lookback and displayShift answer as batch by name does', () => {
  for (const f of ALL) {
    const h = bind(f, N);
    const batch = BatchFunctions.byName(f.name)!.newCall();
    assert.equal(h.lookback(), batch.lookback(), `${f.name}: lookback`);
    f.outputs.forEach((_, k) => assert.equal(h.displayShift(k), batch.displayShift(k), `${f.name}: shift ${k}`));
    const set = bind(f, N);
    f.optInputs.forEach((o, p) => set.setOptInput(p, o.defaultValue));
    same(h.open().value(), Array.from(set.open().value()), `${f.name}: defaults`);
  }
});

test('the catalogue has the rows of ta-lib/abstract, and no batch call', () => {
  const batch = BatchFunctions.all();
  assert.equal(ALL.length, batch.length);
  ALL.forEach((f, i) => assert.deepEqual({ ...f }, { ...batch[i] }, f.name));
  assert.deepEqual(Functions.groups(), BatchFunctions.groups());
  assert.equal(Functions.byName('macd'), Functions.byName('MACD'));
  assert.equal(Functions.byName('nope'), undefined);
  assert.equal('newCall' in ALL[0], false);
});

test('out is filled and returned, and one too short or of another type is rejected before anything moves', () => {
  const { named } = open(Functions.byName('MACD')!, [12, 26, 9]);
  const f = named.info;
  const buf = new Float64Array(5).fill(7);
  assert.equal(named.peek(bar(f, H), buf), buf);
  same(buf, [...named.peek(bar(f, H)), 7, 7], 'the elements past the outputs');
  const before = named.outRange().count;
  const held = named.value();
  for (const out of [[], [0, 0], new Float64Array(2), new Int32Array(3), new Float32Array(3), {}, null, 3]) {
    for (const call of [() => named.update(bar(f, H), out as number[]), () => named.peek(bar(f, H), out as number[]), () => named.value(out as number[])]) {
      rejects(call, 'TA_BAD_PARAM', `out ${String(out)}`, 'MACD: out needs an array or a Float64Array of 3 or more');
    }
  }
  assert.equal(named.outRange().count, before);
  same(named.value(), held, 'a rejected call moved the stream');
});

test('a bar of the wrong shape, missing a value or not finite is rejected before anything moves, on every function', () => {
  let missing = 0;
  for (const f of ALL) {
    const { named } = open(f, options(f));
    const before = named.outRange().count;
    const held = named.value();
    const good = Array.from(bar(f, H));
    const price = f.inputs.map((inp) => inp.type === InputType.PRICE);
    const swapped = good.map((v, i) => (price[i] ? 5 : { close: v }));
    const shape: unknown[] = [null, undefined, 5, 'x', { ...PRICE }, [], [...good, 1], swapped, ...(price.includes(true) ? [good.map(() => null)] : [])];
    const bad: unknown[] = [price.map((p) => (p ? {} : Number.NaN)), price.map((p) => (p ? { open: null, high: null, low: null, close: null, volume: null } : null))];
    f.inputs.forEach((inp, i) => {
      if (inp.type !== InputType.PRICE) return;
      for (const n of names(f)) {
        const key = Object.entries(PRICE).find(([, v]) => v === n)?.[0];
        if (key === undefined) continue;
        bad.push(good.map((v, k) => (k === i ? { ...(v as PriceBar), [key]: undefined } : v)));
        missing++;
      }
    });
    for (const [code, bars] of [['TA_BAD_PARAM', bad], ['TA_INVALID_PARAM_HOLDER_TYPE', shape]] as const) {
      for (const b of bars) {
        rejects(() => named.update(b as StreamInputs), code, `${f.name}: update(${JSON.stringify(b)})`);
        rejects(() => named.peek(b as StreamInputs), code, `${f.name}: peek(${JSON.stringify(b)})`);
      }
    }
    assert.equal(named.outRange().count, before, f.name);
    same(named.value(), held, `${f.name}: a rejected bar moved the stream`);
  }
  assert.ok(missing > 300, `only ${missing} missing components tried`);
});

test('peek and update name the bars that are not finite alike, the first of several', () => {
  const said = (run: () => unknown): string => {
    try {
      run();
    } catch (e) {
      return (e as Error).message;
    }
    return 'accepted';
  };
  for (const f of ALL) {
    const { typed } = open(f, options(f));
    const good = names(f).map((n) => data[n][H]);
    const out = f.outputs.length > 1 ? [{}] : [];
    for (let mask = 1; mask < 1 << good.length; mask++) {
      const bars = good.map((v, i) => ((mask >> i) & 1 ? Number.NaN : v));
      const first = names(f)[bars.findIndex(Number.isNaN)].replace(/^in/, '').toLowerCase();
      const peek = said(() => (typed as unknown as Record<string, Fn>).peek(...bars, ...out));
      const update = said(() => (typed as unknown as Record<string, Fn>).update(...bars, ...out));
      assert.equal(peek.replace(' peek', ''), update.replace(' update', ''), `${f.name}: ${bars}`);
      assert.match(peek, new RegExp(`\\b${first}\\b`), `${f.name}: ${bars}`);
    }
  }
});

test('a wrongly shaped bar is answered with the shape to pass', () => {
  for (const [name, shape] of [['ATR', '[{ high, low, close }]'], ['MACD', '[real]'], ['BETA', '[real0, real1]'], ['MAVP', '[real, periods]'], ['MFI', '[{ high, low, close, volume }]']]) {
    const { named } = open(Functions.byName(name)!, options(Functions.byName(name)!));
    rejects(() => named.update({ high: 2, low: 1, close: 1 } as unknown as StreamInputs), 'TA_INVALID_PARAM_HOLDER_TYPE', name, `${name}: a bar is a list, one entry per input: ${shape}`);
  }
});

test('a stream works behind a Proxy, as a reactive framework wraps it, and shows no typed stream as `stream`', () => {
  const { named } = open(Functions.byName('SMA')!, [5]);
  const wrapped = new Proxy(named, {});
  same(wrapped.peek(bar(named.info, H)), named.peek(bar(named.info, H)), 'peek');
  same(wrapped.update(bar(named.info, H)), named.value(), 'update');
  assert.equal('stream' in named, false);
});

test('an unbound input or output, a short history and a foreign core are rejected with their codes', () => {
  const macd = Functions.byName('MACD')!;
  rejects(() => macd.newStream().open(), 'TA_INPUT_NOT_ALL_INITIALIZE', 'open');
  rejects(() => bind(macd, H).setOutput(0, new Float64Array(H)).openAndFill(), 'TA_OUTPUT_NOT_ALL_INITIALIZE', 'openAndFill');
  const h = bind(macd, H);
  const need = h.lookback() + 1;
  rejects(() => bind(macd, need - 1).open(), 'TA_INSUFFICIENT_HISTORY', 'one bar short');
  assert.equal(bind(macd, need).open().outRange().count, 1);
  rejects(() => macd.newStream({} as Core), 'TA_BAD_PARAM', 'core');
  assert.throws(() => h.setOptInput(0, 1).open(), TALibError);
});

test('the holder\'s core reaches the stream', () => {
  const ema = Functions.byName('EMA')!;
  const core = new CoreBuilder().unstablePeriod(FuncUnstId.EMA, 40).build();
  const { named, typed } = open(ema, [5], core);
  assert.equal(named.outRange().begIdx, 44);
  assert.deepEqual({ ...named.outRange() }, { ...typed.outRange() });
});

test('one holder opens independent streams', () => {
  const h = bind(Functions.byName('BBANDS')!, H);
  const [a, b] = [h.open(), h.open()];
  a.update(bar(a.info, H));
  assert.equal(a.outRange().count, b.outRange().count + 1);
  same(b.update(bar(b.info, H)), Array.from(a.value()), 'the second stream');
});
