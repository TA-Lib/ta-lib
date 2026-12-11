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
 *  110126 MF,CC  First Version
 */

/**
 * Where an output starts in input coordinates, and how many values it holds:
 * output element `k` is the value at input bar `begIdx + k`, for `k < count`.
 * Nothing past `count` is written and nothing is padded. A stream's
 * `outRange()` and the Abstract API's `call` return one.
 *
 * A `count` of 0 is a success: the range ended before the lookback.
 */
export class OutRange {
  /** The empty range `(0, 0)`, frozen. */
  static readonly EMPTY: OutRange = Object.freeze(new OutRange(0, 0));

  /** Input index of the first value; 0 when `count` is 0. */
  readonly begIdx: number;
  /** How many values the output holds. */
  readonly count: number;

  constructor(begIdx: number, count: number) {
    this.begIdx = begIdx;
    this.count = count;
  }

  /** `count` is 0: the range ended before the lookback. */
  isEmpty(): boolean {
    return this.count === 0;
  }
}
