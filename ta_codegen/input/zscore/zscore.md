# ZSCORE

## Summary

How many standard deviations the value sits above or below the mean of its own trailing window: the rolling standard score. Above 0 the value is above its mean, below 0 under it. With the population deviation, +2, 0 and -2 fall on the upper 2-deviation Bollinger Band, its middle band and the lower band.

## Formula

$$
\mathrm{ZSCORE}_t = \frac{x_t - \mu_t}{\sigma_t}, \qquad \mu_t = \frac{1}{n}\sum_{i=t-n+1}^{t} x_i, \qquad \sigma_t = \sqrt{\frac{1}{n}\sum_{i=t-n+1}^{t} (x_i - \mu_t)^2}
$$

with $n$ = optInTimePeriod.

## Notes

- The deviation is the population one (divides by the period). The z-score built on the sample deviation is this value times sqrt((n-1)/n).
- Same z as `(x - SMA) / STDDEV`, computed from each value's deviation from the window mean rather than by subtracting a separately rounded moving average, so it agrees to rounding on ordinary prices and stays accurate when the spread is tiny relative to the price level.
- Applied to volume it is the volume z-score some scanners call relative volume. `RVOL` is a different statistic: a ratio to the trailing mean volume, with no deviation.

## Inputs

- `inReal` — Input data series

## Outputs

- `outReal` — Standard score of the value in its trailing window, or 0 where the window has no spread

## Parameters

- `optInTimePeriod` — Number of trailing values in the window, the current one included

## Aliases

Z-Score, Standard Score

## See Also

STDDEV · VAR · PERCENTB · BBANDS · RVOL

## References

- Veronique Valcu, "Z-Score Indicator", *Working Money*, Trader's Notebook, 29 October 2002.
- Mark Mills, "TradeStation: Z-Score Indicator", Traders' Tips, *Technical Analysis of Stocks & Commodities* V. 21:2, February 2003.
