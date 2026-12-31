// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { float64Bits, float64FromBits } from './bits.ts';

// fmaSlow's window. Each bound keeps one step of fma's arithmetic exact: the
// Veltkamp split cannot overflow, the product's error term is a normal number,
// and TwoSum cannot round to infinity. A NaN or an infinity fails a comparison,
// so a window test is the only guard either path needs.
const SPLIT_MAX = 2 ** 995;
const PRODUCT_MIN = 2 ** -968;
const ADDEND_MAX = 2 ** 1021;

const scratch = new DataView(new ArrayBuffer(8));

// V8 inlines calls into one optimized function only up to about 920 bytecode
// bytes in all, three calls of this body, so the generator copies the body
// verbatim where a function has more: keep it to the common cases. th is the
// answer for an exact product (zero pl, or a zero operand) and an exact a*b + c
// (zero v). A factor such as 0.5 makes every product at its site exact, so pl
// is tested first: the next test would then go either way at random. That one
// is false for a NaN, which any overflow above leaves in v, and for v2 on a gap
// of th's grid, the one case th + v can round twice. n is false where pl may be
// inexact. fmaSlow settles the rest.
// Keep the unary plus: once fmaSlow has run, V8 boxes th + v on every bar
// unless both arms are numbers to it.
/** IEEE binary64 fused multiply-add, correctly rounded to nearest even: C's `fma`. */
export function fma(a: number, b: number, c: number): number {
  const p = a * b;
  let t = 134217729 * a;
  const ah = t - (t - a), al = a - ah;
  t = 134217729 * b;
  const bh = t - (t - b), bl = b - bh;
  const pl = ((ah * bh - p) + ah * bl + al * bh) + al * bl;
  const th = c + p, z = th - c, tl = (c - (th - z)) + (p - z);
  const v = tl + pl, v2 = v + v;
  const n = p * p > 2 ** -1000;
  return n && pl === 0 ? th
    : n && Math.abs((th + v2) - th - v2) > 0 ? th + v
    : n && v === 0 || a === 0 || b === 0 ? th : +fmaSlow(a, b, c, th, tl, pl);
}

// th + RN(tl + pl) is already correctly rounded unless RN(tl + pl) landed
// exactly on a midpoint of th's grid, where fma's 2v is th's neighbour gap;
// th + RO(tl + pl) is correctly rounded everywhere in the window
// (Boldo-Melquiond).
/** `fma` past its fast path, given that path's th, tl and pl. */
export function fmaSlow(a: number, b: number, c: number, th: number, tl: number, pl: number): number {
  const ap = Math.abs(a * b);
  if (ap > PRODUCT_MIN && ap + Math.abs(c) < ADDEND_MAX && Math.abs(a) + Math.abs(b) < SPLIT_MAX) {
    return th + sumRoundedToOdd(tl, pl, tl + pl);
  }
  return fmaOutsideWindow(a, b, c);
}

// x + y rounded to odd, given s = RN(x + y).
function sumRoundedToOdd(x: number, y: number, s: number): number {
  const z = s - x;
  const err = (x - (s - z)) + (y - z);
  if (err === 0) return s;
  scratch.setFloat64(0, s, true);
  const lo = scratch.getUint32(0, true);
  if ((lo & 1) !== 0) return s;
  // s is nonzero, so the borrow cannot pass zero, and an even low word cannot carry.
  if ((s > 0) === (err > 0)) {
    scratch.setUint32(0, lo + 1, true);
  } else if (lo !== 0) {
    scratch.setUint32(0, lo - 1, true);
  } else {
    scratch.setUint32(0, 0xffffffff, true);
    scratch.setUint32(4, scratch.getUint32(4, true) - 1, true);
  }
  return scratch.getFloat64(0, true);
}

function fmaOutsideWindow(a: number, b: number, c: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return a * b + c;
  // An infinite c wins even when a*b overflows in double.
  if (!Number.isFinite(c)) return c;
  // The product is an exact signed zero, so one IEEE add gets the sign right.
  if (a === 0 || b === 0) return a * b + c;

  const ea = exponentOf(a);
  const eb = exponentOf(b);
  const mp = significandOf(a) * significandOf(b);
  const ep = ea + eb;
  let n: bigint;
  let e: number;
  if (c === 0) {
    n = mp;
    e = ep;
  } else {
    const mc = significandOf(c);
    const ec = exponentOf(c);
    if (ep <= ec) {
      n = mp + (mc << BigInt(ec - ep));
      e = ep;
    } else {
      n = (mp << BigInt(ep - ec)) + mc;
      e = ec;
    }
  }
  if (n === 0n) return 0;
  return n < 0n ? -roundToDouble(-n, e) : roundToDouble(n, e);
}

// value = significandOf(x) * 2^exponentOf(x), exactly, for finite x.
function significandOf(x: number): bigint {
  const bits = float64Bits(x);
  let m = bits & 0xfffffffffffffn;
  if ((bits & 0x7ff0000000000000n) !== 0n) m |= 0x10000000000000n;
  return bits >> 63n !== 0n ? -m : m;
}

function exponentOf(x: number): number {
  const field = Number((float64Bits(x) >> 52n) & 0x7ffn);
  return field === 0 ? -1074 : field - 1075;
}

// n * 2^e rounded once to nearest even, for n > 0; subnormal and overflowing
// results included.
function roundToDouble(n: bigint, e: number): number {
  let shift = bitLength(n) - 53;
  if (shift < -1074 - e) shift = -1074 - e;
  let q: bigint;
  if (shift <= 0) {
    q = n << BigInt(-shift);
  } else {
    const s = BigInt(shift);
    q = n >> s;
    const rem = n - (q << s);
    const half = 1n << (s - 1n);
    if (rem > half || (rem === half && (q & 1n) === 1n)) q += 1n;
  }
  let r = e + shift;
  if (q === 0x20000000000000n) {
    q = 0x10000000000000n;
    r += 1;
  }
  if (q < 0x10000000000000n) return float64FromBits(q);
  const biased = r + 1075;
  if (biased >= 2047) return Infinity;
  return float64FromBits((BigInt(biased) << 52n) | (q - 0x10000000000000n));
}

function bitLength(n: bigint): number {
  const hex = n.toString(16);
  return (hex.length - 1) * 4 + parseInt(hex[0], 16).toString(2).length;
}
