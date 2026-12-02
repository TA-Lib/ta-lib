# ULCER

## Summary

Peter Martin's Ulcer Index: the root mean square of percentage drawdowns from the highest value seen so far within each N-bar measurement window. It measures downside volatility; new highs contribute zero and upward swings do not count.

## Formula

For the N values in the window ending at t, scanned from oldest to newest:

$$
\mathrm{peak}_k = \max(x_{t-N+1}, \ldots, x_k), \qquad R_k = 100\frac{x_k-\mathrm{peak}_k}{\mathrm{peak}_k}, \qquad \mathrm{UI}_t = \sqrt{\frac{1}{N}\sum_{k=t-N+1}^{t}R_k^2}
$$

where N = `optInTimePeriod`. The peak restarts at the beginning of every window. The result is in percent.

## Notes

- The input is assumed positive. A zero peak contributes no drawdown; a series that reaches or crosses zero has no meaningful result.

## Inputs

- `inReal` — Input price series

## Outputs

- `outReal` — Ulcer Index in percent

## Parameters

- `optInTimePeriod` — Number of values in the measurement window

## Aliases

Ulcer Index, UI

## See Also

ULCER_ROLL · STDDEV · SORTINO

## References

- Peter G. Martin and Byron B. McCann, *The Investor's Guide to Fidelity Funds*, John Wiley & Sons, 1989, Table 6-2 (worked example: 21 weekly closes, Ulcer Index 6.68).
- Peter G. Martin, [Ulcer Index: An Alternative Approach to the Measurement of Investment Risk & Risk-Adjusted Performance](https://www.tangotools.com/ui/ui.htm), 1987–2011.
