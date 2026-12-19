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

/** Bounds what each slot holds for the module's lifetime (16 KiB); a longer scratch is allocated per call. */
const SCRATCH_MAX = 2048;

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

/**
 * @internal Input `k` of a public batch call as the body reads it. A
 * `Float64Array` is read in place, so an input that is also an output stays
 * one. Any other form is copied once, which applies ToNumber to every element:
 * into slot `k`'s array when that holds it, so the copy is dirty past the
 * input's length and the body never reads its `.length`. The copy can run
 * caller code that calls back in, so the slot stays empty until
 * {@link returnInput}.
 */
export function batchInput(k: number, array: ArrayLike<number>): Float64Array {
  if (array instanceof Float64Array) {
    return array;
  }
  if (!(array.length <= SCRATCH_MAX)) {
    return Float64Array.from(array);
  }
  let buf = inputSlots[k];
  inputSlots[k] = null;
  if (buf === null) {
    buf = new Float64Array(SCRATCH_MAX);
  }
  buf.set(array);
  return buf;
}

/** @internal Gives slot `k` back the array {@link batchInput} took from it; `buf` may be anything that call returned. */
export function returnInput(k: number, buf: Float64Array, array: ArrayLike<number>): void {
  if (buf !== array && buf.length === SCRATCH_MAX) {
    inputSlots[k] = buf;
  }
}
