# ULCER_ROLL

## Summary

The Ulcer Index over a rolling high: the root mean square of the last N percent drawdowns, each taken from the highest value of the N bars ending there. It reads downside volatility only: 0 while the series keeps making new highs, rising with the depth and the duration of declines; upside swings do not count. The Ulcer Index is the denominator of the Martin ratio (Ulcer Performance Index).

## Formula

$$
\mathrm{peak}_k = \max(x_{k-N+1}, \dots, x_k), \qquad R_k = 100 \cdot \frac{x_k - \mathrm{peak}_k}{\mathrm{peak}_k}, \qquad \mathrm{UI}_t = \sqrt{\frac{1}{N}\sum_{k=t-N+1}^{t} R_k^2}
$$

with $N$ = optInTimePeriod.

## Notes

- **The input is assumed positive.** The high of each bar's window is the divisor. Where it is exactly 0 the bar counts as no drawdown. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here: a high near zero is a small divisor and the output can be very large; no error is returned.
- The high rolls with each bar, the form StockCharts and TradingView publish: a drawdown is measured from a high up to N-1 bars before its own bar. In Peter Martin's original the high starts over at the first bar of each N-bar window, so a drawdown there is measured only from a high inside the window.
- A drawdown reads the N-1 bars before its own and the mean spans N drawdowns, so the first value needs 2N-1 bars.
- The result is in percent, between 0 and 100 on positive input: 5 is a root-mean-square drawdown of 5% of the high.

## Inputs

- `inReal` — Input price series

## Outputs

- `outReal` — Root mean square of the percent drawdowns from the rolling high

## Parameters

- `optInTimePeriod` — Bars in the rolling high, and drawdowns in the mean

## Aliases

Ulcer Index, UI

## See Also

ULCER · MAX · STDDEV · SORTINO

## References

- Peter G. Martin and Byron B. McCann, *The Investor's Guide to Fidelity Funds*, John Wiley & Sons 1989
- [Ulcer Index, StockCharts ChartSchool](https://chartschool.stockcharts.com/table-of-contents/technical-indicators-and-overlays/technical-indicators/ulcer-index)
- [Ulcer Index, TradingView Help Center](https://www.tradingview.com/support/solutions/43000773115-ulcer-index/)
