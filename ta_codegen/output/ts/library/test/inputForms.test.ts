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
 *  110226 MF,CC  First Version
 *  121926 MF,CC  The public batch call's input slots (#741).
 */

// D5/D7: any ArrayLike input gives exactly the bits its Float64Array form
// gives, in the batch tier and in OpenAndFill, on every function.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type Arr, isBadParam, N, type Spec, series, specs } from './corpus.ts';
import { Core } from '../src/index.ts';
import { INPUT_LOOP_BARS, SCRATCH_MAX } from '../src/runtime/scratch.ts';

const SPECS = specs();

type Result = { range: string; outs: Arr[] };

function poisoned(int32: boolean, n: number): Arr {
  return int32 ? new Int32Array(n).fill(-7) : new Float64Array(n).fill(Number.NaN);
}

function batch(spec: Spec, ins: ArrayLike<number>[], opts: number[]): Result | null {
  const outs = spec.params.filter((p) => p.kind === 'output').map((p) => poisoned(p.int32, N));
  try {
    const r = spec.batch(0, N - 1, ...ins, ...opts, ...outs) as { begIdx: number; count: number };
    return { range: `${r.begIdx}+${r.count}`, outs };
  } catch (e) {
    if (isBadParam(e)) return null;
    throw e;
  }
}

function fill(spec: Spec, ins: ArrayLike<number>[], opts: number[], lb: number): Result | null {
  const outs = spec.params.filter((p) => p.kind === 'output').map((p) => poisoned(p.int32, N - lb));
  try {
    const s = spec.fill(...ins, ...opts, ...outs) as { outRange(): { begIdx: number; count: number } };
    const r = s.outRange();
    return { range: `${r.begIdx}+${r.count}`, outs };
  } catch (e) {
    if (isBadParam(e)) return null;
    throw e;
  }
}

/** Any NaN equals any other: the engine picks a NaN's bits, and the JIT may flip its sign. */
function sameBits(spec: Spec, what: string, got: Result | null, want: Result | null): void {
  assert.ok(want !== null && got !== null, `${spec.name} ${what}: rejected`);
  assert.equal(got.range, want.range, `${spec.name} ${what}: range`);
  got.outs.forEach((o, j) => {
    const w = want.outs[j];
    assert.equal(o.byteLength, w.byteLength, `${spec.name} ${what}: output ${j} size`);
    for (let i = 0; i < o.length; i++) {
      if (!Object.is(o[i], w[i])) assert.fail(`${spec.name} ${what}: output ${j} is ${o[i]} at ${i}, not ${w[i]}`);
    }
  });
}

function vectors(spec: Spec): number[][] {
  const opts = spec.params.filter((p) => p.kind !== 'input' && p.kind !== 'output');
  const dflt = opts.map((p) => (p.kind === 'real' ? Core.REAL_DEFAULT : Core.INTEGER_DEFAULT));
  const small = opts.map((p, k) => (p.kind === 'int' ? 3 : dflt[k]));
  return opts.some((p) => p.kind === 'int') ? [dflt, small] : [dflt];
}

test('number[], numeric strings and Float32Array give the Float64Array bits on every function', () => {
  const data = series(11);
  const covered = new Set<string>();
  let filled = 0;
  for (const spec of SPECS) {
    const f64 = spec.params.filter((p) => p.kind === 'input').map((p) => data[p.name]);
    const numbers = f64.map((a) => Array.from(a));
    const strings = f64.map((a) => Array.from(a, (x) => String(x)) as unknown as number[]);
    const f32 = f64.map((a) => Float32Array.from(a));
    const widened = f32.map((a) => Float64Array.from(a));
    for (const opts of vectors(spec)) {
      const want = batch(spec, f64, opts);
      if (want === null) continue;
      sameBits(spec, 'number[]', batch(spec, numbers, opts), want);
      sameBits(spec, 'numeric strings', batch(spec, strings, opts), want);
      sameBits(spec, 'Float32Array', batch(spec, f32, opts), batch(spec, widened, opts));
      if (Number(want.range.split('+')[1]) > 0) covered.add(spec.name);

      const lb = spec.lookback(...opts) as number;
      const wantFill = fill(spec, f64, opts, lb);
      if (wantFill === null) continue;
      sameBits(spec, 'openAndFill numeric strings', fill(spec, strings, opts, lb), wantFill);
      sameBits(spec, 'openAndFill Float32Array', fill(spec, f32, opts, lb), fill(spec, widened, opts, lb));
      filled++;
    }
  }
  assert.deepEqual(SPECS.map((s) => s.name).filter((n) => !covered.has(n)), [], 'functions with no produced value');
  assert.ok(filled >= SPECS.length, `only ${filled} OpenAndFill comparisons`);
});

/** The public batch call over `ins`, bars `0..last`, its outputs in registry order. */
function publicBatch(spec: Spec, ins: readonly unknown[], last: number): Result {
  const r = spec.api.batch(...spec.args(ins), { endIdx: last }) as Record<string, unknown>;
  const outs = spec.params.filter((p) => p.kind === 'output').map((p) => r[p.result as string] as Arr);
  return { range: `${String(r.begIdx)}+${outs[0].length}`, outs };
}

test('the public batch call gives a number[] the Float64Array bits from a dirty input slot, through a re-entrant conversion and past a slot\'s length', () => {
  const data = series(12);
  const LONG = SCRATCH_MAX + 1;
  const long: Record<string, Float64Array> = {};
  for (const [k, v] of Object.entries(data)) long[k] = Float64Array.from({ length: LONG }, (_, i) => v[i % N]);
  assert.ok(INPUT_LOOP_BARS < N && N <= SCRATCH_MAX, 'N bars are copied with set');
  const short = INPUT_LOOP_BARS - 16;
  let shortValues = 0;
  let reentered = 0;
  let shrunk = 0;
  for (const spec of SPECS) {
    const inputs = spec.params.filter((p) => p.kind === 'input');
    const f64 = inputs.map((p) => data[p.name]);
    const numbers = f64.map((a) => Array.from(a));
    // Very different values, left in the slots by the call before each compared one.
    const wild = f64.map((a, k) => (inputs[k].name === 'inPeriods' ? Array.from(a) : Array.from(a, (x, i) => (i % 2 === 0 ? -1e12 : 3e11) * x)));
    const dirty = (): void => {
      publicBatch(spec, wild, N - 1);
    };

    const want = publicBatch(spec, f64, N - 1);
    dirty();
    sameBits(spec, 'number[]', publicBatch(spec, numbers, N - 1), want);

    // A shorter call finds the longer one's bars past its own last one.
    const wantShort = publicBatch(spec, f64, short - 1);
    dirty();
    sameBits(spec, 'number[] of fewer bars', publicBatch(spec, numbers.map((a) => a.slice(0, short)), short - 1), wantShort);
    if (wantShort.outs[0].length > 0) shortValues++;

    // An element whose conversion calls back in must not find the slot its caller is filling.
    const calling = numbers.map((a) => a.slice()) as unknown[][];
    calling[0][N >> 1] = {
      valueOf: (): number => {
        reentered++;
        dirty();
        return numbers[0][N >> 1];
      },
    };
    sameBits(spec, 'number[] converted around a call', publicBatch(spec, calling, N - 1), want);

    // Only its iterator gives this one's values: a copy by index would read none.
    const iterated = f64.map((a) => ({ length: a.length, [Symbol.iterator]: () => a[Symbol.iterator]() }));
    sameBits(spec, 'an iterable without indices', publicBatch(spec, iterated, N - 1), want);
    const few = f64.map((a) => ({ length: short, [Symbol.iterator]: () => a.subarray(0, short)[Symbol.iterator]() }));
    sameBits(spec, 'an iterable without indices, of fewer bars', publicBatch(spec, few, short - 1), wantShort);
    // An array whose own iterator gives other values than its indices do.
    const own = f64.map((a) => Object.assign(new Array<number>(N).fill(0), { [Symbol.iterator]: () => a[Symbol.iterator]() }));
    sameBits(spec, 'an array with its own iterator', publicBatch(spec, own, N - 1), want);

    // A length that answers the copy less than it answered the call: the bars the copy
    // then leaves in the slot are an earlier call's, so two earlier calls must agree.
    const wilder = wild.map((a, k) => (inputs[k].name === 'inPeriods' ? a : a.map((x) => -7 * x)));
    const shrinking = (at: number): { ins: unknown[]; reads: () => number } => {
      let reads = 0;
      const ins = numbers.map((a, k) => (k > 0 ? a : new Proxy(a, {
        get: (target, key, receiver): unknown => (key === 'length' && ++reads >= at ? short : Reflect.get(target, key, receiver)),
      })));
      return { ins, reads: () => reads };
    };
    const outcome = (ins: readonly unknown[]): Result | string => {
      try {
        return publicBatch(spec, ins, N - 1);
      } catch (e) {
        return String(e);
      }
    };
    const honest = shrinking(Infinity);
    publicBatch(spec, honest.ins, N - 1);
    for (let at = 1; at <= honest.reads(); at++) {
      dirty();
      const a = outcome(shrinking(at).ins);
      publicBatch(spec, wilder, N - 1);
      const b = outcome(shrinking(at).ins);
      if (typeof a === 'string' || typeof b === 'string') assert.equal(a, b, `${spec.name}: length shrinking at read ${at}`);
      else sameBits(spec, `length shrinking at read ${at}`, a, b);
      shrunk++;
    }

    const wantLong = publicBatch(spec, inputs.map((p) => long[p.name]), LONG - 1);
    dirty();
    sameBits(spec, 'number[] longer than a slot', publicBatch(spec, inputs.map((p) => Array.from(long[p.name])), LONG - 1), wantLong);
    sameBits(spec, 'number[] after one longer than a slot', publicBatch(spec, numbers, N - 1), want);
    dirty();
    sameBits(spec, 'number[] longer than a slot, over fewer bars', publicBatch(spec, inputs.map((p) => Array.from(long[p.name])), N - 1), want);
  }
  assert.ok(shrunk >= 3 * SPECS.length, `only ${shrunk} shrinking lengths`);
  assert.ok(reentered >= SPECS.length, `only ${reentered} conversions called back in`);
  assert.ok(shortValues * 2 > SPECS.length, `only ${shortValues} functions produced a value on ${short} bars`);
});
