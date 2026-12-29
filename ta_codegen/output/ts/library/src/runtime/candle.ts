// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/**
 * @internal A bar's range by a candle setting's `rangeType`, for a setting that
 * averages over no bar. Its operations are the ones generated code spells inline.
 */
export function candleRange(rangeType: number, open: number, high: number, low: number, close: number): number {
  if (rangeType === 0) {
    return Math.abs(close - open);
  }
  if (rangeType === 1) {
    return high - low;
  }
  if (rangeType !== 2) {
    return 0.0;
  }
  return high - (close >= open ? close : open) + ((close >= open ? open : close) - low);
}
