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
 *  123026 MF,CC  First Version
 */

// Batch EMA settles its fused step with plain sums and falls back to fma where
// they cannot. Every value is held to the exact a*b + c, rounded once, worked
// out here in integers. The shapes are those that strain that choice: a value
// far below the scale the sums were set for, and one jumping past it.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ema } from '../src/func/ema.ts';

const view = new DataView(new ArrayBuffer(8));

/** v = m * 2**e, for a normal double or a zero. */
function parts(v: number): [bigint, number] {
  if (v === 0) return [0n, 0];
  view.setFloat64(0, v);
  const bits = view.getBigUint64(0);
  const m = (bits & 0xfffffffffffffn) | 0x10000000000000n;
  return [v < 0 ? -m : m, Number((bits >> 52n) & 0x7ffn) - 1075];
}

/** a*b + c rounded once: Number() of a BigInt rounds to nearest even. */
function fused(a: number, b: number, c: number): number {
  const [ma, ea] = parts(a), [mb, eb] = parts(b), [mc, ec] = parts(c);
  const ep = ma === 0n || mb === 0n ? ec : ea + eb;
  const e = mc === 0n ? ep : Math.min(ep, ec);
  const sum = ((ma * mb) << BigInt(ep - e)) + (mc === 0n ? 0n : mc << BigInt(ec - e));
  return Number(sum) * 2 ** e;
}

function expected(x: readonly number[], period: number): number[] {
  const beta = (period - 1) / (period + 1), beta2 = beta * beta;
  let backK = 1 - beta2;
  const k = backK / (1 + beta);
  backK -= k;
  let prev = 0;
  for (let i = 0; i < period; i++) prev += x[i] as number;
  prev /= period;
  const out = [prev];
  let back = 0, held = beta * prev;
  for (let i = period; i < x.length; i++) {
    const v = x[i] as number, next = fused(beta2, back, held + k * v);
    held = backK * v;
    back = prev;
    prev = next;
    out.push(next);
  }
  return out;
}

function shapes(seed = 20261230): Record<string, () => number> {
  const r = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  let walk = 100, decay = 1e30, bar = 0;
  return {
    walk: () => (walk *= 1 + (r() - 0.5) * 0.02),
    cents: () => Math.round((95 + 10 * r()) * 100) / 100,
    aroundZero: () => r() - 0.5,
    decay: () => (decay = decay < 1e-30 ? 1e30 : decay * 0.98 * (0.99 + 0.02 * r())),
    jumps: () => (r() - 0.5) * 2 ** Math.floor(r() * 60 - 30),
    spikes: () => (bar++ % 37 === 0 ? 1e12 * (r() - 0.5) : 50 + r()),
  };
}

function check(x: readonly number[], period: number, name: string): void {
  const got = ema(x, { timePeriod: period }).values, want = expected(x, period);
  assert.equal(got.length, want.length);
  const at = want.findIndex((v, i) => !Object.is(v, got[i]));
  assert.equal(at, -1, `${name}, period ${period}, value ${at}: ${got[at]} for ${want[at]}`);
}

test('batch EMA is the fused recurrence to the last bit', () => {
  for (const [name, next] of Object.entries(shapes())) {
    const x = Array.from({ length: 1501 }, next);
    // 3, 7, 15, 31 and 63 give results halfway between two doubles.
    for (const period of [2, 3, 5, 7, 9, 15, 26, 31, 50, 63, 200]) check(x, period, name);
  }
});

test('batch EMA stays exact where one average is far larger than the next', () => {
  check([148168.88, 148168.88, 149771.14, -74616.65, -2.36, 1], 2, 'crossing');
});

// What a pass leaves unrounded would add up for about a quarter of a period.
// The first seed shows it for a pass's first bar, the second for its second.
test('batch EMA stays exact over long periods', () => {
  for (const seed of [20261230, 20261246]) {
    const { cents } = shapes(seed) as Record<'cents', () => number>;
    check(Array.from({ length: 65_000 }, cents), 5_000, `cents from ${seed}`);
  }
});
