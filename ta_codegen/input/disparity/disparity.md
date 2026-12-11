# DISPARITY

## Summary

Disparity Index: how far the input stands from its moving average, in percent of that average. 0 on the average, +12 when the input is 12% above it and -25 when it is 25% below. A large reading marks a price stretched from its recent mean; a cross of 0 is a cross of the average.

## Formula

$$
\text{DISPARITY}_t = \frac{X_t - \operatorname{MA}(X, n, \text{matype})_t}{\operatorname{MA}(X, n, \text{matype})_t} \times 100
$$

where $X$ is the input series, $n$ the period and $\text{matype}$ the moving-average type; 0 where the moving average is 0.

## Notes

- **The input is assumed positive.** The moving average is the divisor. Near zero the divisor is small and the output very large; no error is returned. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here.
- With SMA, WMA, TRIMA or HMA, 0 once the last lookback + 1 bars are all exactly zero (N bars for all but HMA). Any other type gives 0 only where its average is exactly 0; until then a zero input gives -100.
- An average that overshoots the input (DEMA, TEMA, T3, HMA, ZLEMA) can turn negative after a sharp drop in a positive series, which flips the sign of the output.
- `TA_MAType_MAMA` ignores the period.

## Inputs

- `inReal` — Input data series

## Outputs

- `outReal` — Distance of the input from its moving average, in percent of the average

## Parameters

- `optInTimePeriod` — Period of the moving average
- `optInMAType` — Moving-average type

## Aliases

Disparity Ratio, Kairi Relative Index, KRI, Bias, Distance From Moving Average, Moving Average Gap Ratio

## See Also

PPO · MAENV · ROCP

## References

- Steve Nison, *Beyond Candlesticks*, Wiley, 1994, ISBN 0-471-00720-X, ch. 5, pp. 157-166.
- [Distance From Moving Average — StockCharts ChartSchool](https://chartschool.stockcharts.com/table-of-contents/technical-indicators-and-overlays/technical-indicators/distance-from-moving-average)
