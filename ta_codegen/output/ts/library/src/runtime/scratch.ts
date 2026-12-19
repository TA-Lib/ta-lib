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

/** @internal Inputs a batch call converts through a slot; the generator refuses a function with more. */
export const INPUT_SLOTS = 8;

const inputSlots: (Float64Array | null)[] = new Array<Float64Array | null>(INPUT_SLOTS).fill(null);

const ARRAY_VALUES = Array.prototype[Symbol.iterator];

/**
 * @internal Slot `k`'s array, for a public batch call to copy the first `bars`
 * values of input `array` into by index, or null when the call converts
 * `array` whole: `Float64Array.from` iterates, and only an array left with its
 * own iterator is sure to give its indices. The array arrives dirty, so the
 * body reads no bar past the ones copied. The copy can run caller code that
 * calls back in, so the slot stays empty until {@link returnInput}.
 */
export function inputSlot(k: number, array: ArrayLike<number>, bars: number): Float64Array | null {
  if (bars > SCRATCH_MAX || !Array.isArray(array) || array[Symbol.iterator] !== ARRAY_VALUES) {
    return null;
  }
  const buf = inputSlots[k];
  inputSlots[k] = null;
  return buf ?? new Float64Array(SCRATCH_MAX);
}

/** @internal Gives slot `k` back what {@link inputSlot} answered. */
export function returnInput(k: number, slot: Float64Array | null): void {
  if (slot !== null) {
    inputSlots[k] = slot;
  }
}
