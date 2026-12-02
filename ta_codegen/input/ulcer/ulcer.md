# ULCER

## Summary

Peter Martin's Ulcer Index: the root mean square of the percent drawdowns from the highest earlier value in each N-bar window. It reads downside volatility only: 0 while the series keeps making new highs, rising with the depth and the duration of declines; upside swings do not count. The Ulcer Index is the denominator of the Martin ratio (Ulcer Performance Index).

## Formula

For the N values in the window ending at t, scanned from oldest to newest:

$$
\mathrm{peak}_k = \max(x_{t-N+1}, \ldots, x_k), \qquad R_k = 100\frac{x_k-\mathrm{peak}_k}{\mathrm{peak}_k}, \qquad \mathrm{UI}_t = \sqrt{\frac{1}{N}\sum_{k=t-N+1}^{t}R_k^2}
$$

with $N$ = optInTimePeriod.

## Notes

- **The input is assumed positive.** The highest earlier value in the window is the divisor. Where it is exactly 0 the bar counts as no drawdown. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here: a peak near zero is a small divisor and the output can be very large; no error is returned.
- The peak starts over at the first bar of each window, as in Martin's own computation, so the first value needs N bars. ULCER_ROLL measures each bar from the high of the N bars ending at it instead, the form StockCharts and TradingView publish.
- Every bar of the window counts in the mean, new highs included.
- The result is in percent, between 0 and 100 on positive input: 5 is a root-mean-square drawdown of 5% of the peak.

## Inputs

- `inReal` — Input price series

## Outputs

- `outReal` — Root mean square of the percent drawdowns from the window's running peak

## Parameters

- `optInTimePeriod` — Bars in each window

## Aliases

Ulcer Index, UI

## See Also

ULCER_ROLL · STDDEV · SORTINO

## References

- Peter G. Martin and Byron B. McCann, *The Investor's Guide to Fidelity Funds*, John Wiley & Sons, 1989, Table 6-2 (worked example: 21 weekly closes, Ulcer Index 6.68).
- Peter G. Martin, [Ulcer Index: An Alternative Approach to the Measurement of Investment Risk & Risk-Adjusted Performance](https://www.tangotools.com/ui/ui.htm), 1987–2011.
