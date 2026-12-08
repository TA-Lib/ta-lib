/*! TA-LIB Copyright (c) 1999-2026, Mario Fortier
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or
 * without modification, are permitted provided that the following
 * conditions are met:
 *
 * - Redistributions of source code must retain the above copyright
 *   notice, this list of conditions and the following disclaimer.
 *
 * - Redistributions in binary form must reproduce the above copyright
 *   notice, this list of conditions and the following disclaimer in
 *   the documentation and/or other materials provided with the
 *   distribution.
 *
 * - Neither name of author nor the names of its contributors
 *   may be used to endorse or promote products derived from this
 *   software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
 * FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
 * REGENTS OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
 * INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
 * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
 * OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
 * INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 * WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE
 * OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE,
 * EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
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
