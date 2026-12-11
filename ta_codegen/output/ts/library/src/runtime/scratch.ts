// TA-LIB Copyright (c) 1999-2026, Mario Fortier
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
