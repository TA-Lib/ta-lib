// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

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
 *  120826 MF,CC  First Version
 *  121926 MF,CC  Batch inputs converted into slots (#741).
 *  123026 MF,CC  Input slots grow to 16384 bars.
 */

/** @internal Bounds what each slot holds for the module's lifetime (16 KiB); a longer scratch is allocated per call. */
export const SCRATCH_MAX = 2048;

/**
 * @internal A batch body's `n`-element scratch: `pooled` when it holds `n`,
 * else a fresh array. A pooled array arrives dirty and may be longer than
 * `n`, so the body writes each element before reading it and never reads
 * `.length`.
 */
export function scratchF64(pooled: Float64Array | null, n: number): Float64Array {
  return pooled !== null && pooled.length >= n ? pooled : new Float64Array(n);
}

/** @internal {@link scratchF64} for `int` scratch. */
export function scratchI32(pooled: Int32Array | null, n: number): Int32Array {
  return pooled !== null && pooled.length >= n ? pooled : new Int32Array(n);
}

/** @internal What a slot keeps once `buf` is freed: the longer of the two, up to {@link SCRATCH_MAX}. */
export function keepScratch<T extends Float64Array | Int32Array>(pooled: T | null, buf: T): T | null {
  return buf.length <= SCRATCH_MAX && (pooled === null || pooled.length < buf.length) ? buf : pooled;
}

/** @internal The longest input a slot takes, and what each holds at most for the module's lifetime (128 KiB). */
export const INPUT_SLOT_MAX = 16384;

/** @internal Inputs a batch call converts through a slot; the generator refuses a function with more. */
export const INPUT_SLOTS = 8;

const inputSlots: (Float64Array | null)[] = new Array<Float64Array | null>(INPUT_SLOTS).fill(null);

const ARRAY_VALUES = Array.prototype[Symbol.iterator];

/**
 * @internal The most bars a public batch call copies into its slot itself, by
 * index; past it {@link inputSlot} has filled the slot with `set`. A loop in
 * the call beats `set` on a short input, and loses to it on a long one.
 */
export const INPUT_LOOP_BARS = 64;

/**
 * @internal Slot `k`'s array for the first `bars` values of input `array` of a
 * public batch call, or null when the call converts `array` whole:
 * `Float64Array.from` iterates, and only an array left with its own iterator
 * is sure to give its indices. The array arrives dirty, so the body reads no
 * bar past the ones copied, and a `set` that left the last bar unwritten gives
 * the slot up: `length` can answer `set` less than it answered the call. The
 * copy can run caller code that calls back in, so the slot stays empty until
 * {@link returnInput}.
 */
export function inputSlot(k: number, array: ArrayLike<number>, bars: number): Float64Array | null {
  if (bars > INPUT_SLOT_MAX || !Array.isArray(array) || array[Symbol.iterator] !== ARRAY_VALUES) {
    return null;
  }
  const whole = bars > INPUT_LOOP_BARS;
  const need = whole ? Math.max(array.length, bars) : bars;
  if (need > INPUT_SLOT_MAX) {
    return null;
  }
  let buf = inputSlots[k];
  inputSlots[k] = null;
  if (buf === null || buf.length < need) {
    buf = new Float64Array(need > SCRATCH_MAX ? 2 ** (32 - Math.clz32(need - 1)) : SCRATCH_MAX);
  }
  if (whole) {
    buf[bars - 1] = NaN;
    buf.set(array);
    if (buf[bars - 1] !== buf[bars - 1]) {
      inputSlots[k] = buf;
      return null;
    }
  }
  return buf;
}

/** @internal Gives slot `k` back what {@link inputSlot} answered. */
export function returnInput(k: number, slot: Float64Array | null): void {
  if (slot !== null) {
    inputSlots[k] = slot;
  }
}
