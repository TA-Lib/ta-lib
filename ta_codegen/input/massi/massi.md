# MASSI

## Summary

Mass Index: Donald Dorsey's non-directional measure of how the trading range itself is expanding or contracting. The high-low range is smoothed by an exponential moving average, that average is smoothed again by a second one of the same length, and the ratio of the first to the second is summed over a trailing window.

Read it as a bulge detector, not a direction. A ratio above one means the range is widening faster than its own smoothing can absorb, so the sum rises; a narrowing range pulls it back down. Dorsey's own rule is the "reversal bulge": the index rising above 27, then falling back under 26.5, warns that the prevailing trend is about to reverse. Which way it reverses has to come from a trend indicator, because the Mass Index has no sign of its own.

## Formula

HL = high - low

single = EMA( HL, optInFastPeriod )

double = EMA( single, optInFastPeriod )

MASSI = SUM( single / double, optInSlowPeriod )

Both averages are the standard TA-Lib EMA: smoothing factor 2 / (optInFastPeriod + 1), seeded with the simple average of the first optInFastPeriod inputs of that stage.

## Notes

- The two periods are not interchangeable and are never swapped: `optInFastPeriod` is the length of both exponential averages, `optInSlowPeriod` the length of the summation window. Some implementations reorder them when the summation window is the shorter of the two; this one does not.
- When every bar so far is exactly flat, high equal to low, both averages are zero. The ratio is reported as 1 there, so MASSI is exactly `optInSlowPeriod`. After any movement, a flat stretch makes the first average decay faster than the second, and MASSI falls towards 0.
- Implementations disagree on how the exponential averages are seeded. TA-Lib uses its own EMA convention, the simple average of the first `optInFastPeriod` inputs, where Tulip Indicators, ta4j and trading-signals seed from a single raw value and converge to these values only after many bars. Published sample vectors, including the one in Achelis, are seeded that way and match only in the tail. Under the [EMA variation](/spec/settings-threads/#ema-variation) `FIRST_BAR_SEED`, each is seeded with the first value it is fed instead.
- MASSI inherits EMA's unstable period rather than owning one, and inherits it twice: when `TA_FUNC_UNST_EMA`, set to a count or to an Auto level, discards `u` bars from an EMA of `optInFastPeriod`, MASSI's first output moves by 2u.

## Inputs

- `inHigh` — High price
- `inLow` — Low price

## Outputs

- `outReal` — Summed ratio of the two smoothed high-low ranges

## Parameters

- `optInFastPeriod` — Number of bars in each of the two exponential averages of the high-low range
- `optInSlowPeriod` — Number of bars the ratio is summed over

## Aliases

Mass Index, Dorsey Mass Index, Reversal Bulge

## See Also

CVI · ATR · NATR · TRANGE · EMA · SUM

## References

- Donald Dorsey, "The Mass Index", *Technical Analysis of Stocks & Commodities*, 1992 — the original description
- Steven B. Achelis, *Technical Analysis from A to Z*, McGraw-Hill, 2nd ed. (p. 182)
- [StockCharts ChartSchool: Mass Index](https://school.stockcharts.com/doku.php?id=technical_indicators:mass_index)
- [Tulip Indicators, mass](https://tulipindicators.org/mass) — an independent implementation, differing in its seeding
