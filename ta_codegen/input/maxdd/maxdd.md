# MAXDD

## Summary

The largest percent decline from a running peak to a later value within each N-bar window. It reads the worst loss an investor holding through the window would have sat on: 0 while every bar is a new high, and larger as the deepest fall grows; recoveries after the trough do not reduce it. A standard risk statistic of fund and strategy reporting, and the denominator of the Calmar ratio.

## Formula

For the N values in the window ending at t, scanned from oldest to newest:

$$
\mathrm{peak}_k = \max(x_{t-N+1}, \ldots, x_k), \qquad \mathrm{MAXDD}_t = 100\max_{k=t-N+1}^{t}\frac{\mathrm{peak}_k-x_k}{\mathrm{peak}_k}
$$

with $N$ = optInTimePeriod.

## Notes

- **The input is assumed positive.** The highest earlier value in the window is the divisor. Where it is exactly 0 the bar counts as no drawdown. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here: a peak near zero is a small divisor and the output can be very large; no error is returned.
- The peak starts over at the first bar of each window, so the first value needs N bars and a fall from a high before the window does not count.
- A period equal to the series length gives, at the last bar, the whole-sample maximum drawdown other libraries report.
- The result is a percent, from 0 to 100 on positive input: 25 is a fall of a quarter from the peak.

## Inputs

- `inReal` — Input price or equity series

## Outputs

- `outReal` — Largest percent drawdown from the window's running peak

## Parameters

- `optInTimePeriod` — Bars in each window

## Aliases

Maximum Drawdown, Max Drawdown, MDD, Rolling Maximum Drawdown

## See Also

ULCER · MAX · STDDEV

## References

- Malik Magdon-Ismail and Amir F. Atiya, "Maximum drawdown", *Risk* 17(10), October 2004, pp. 99–102.
- Lisa R. Goldberg and Ola Mahmoud, [Drawdown: From Practice to Theory and Back Again](https://arxiv.org/abs/1404.7493), *Mathematics and Financial Economics*, 2016.
