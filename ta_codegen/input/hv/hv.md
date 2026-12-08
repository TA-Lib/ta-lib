# HV

## Summary

Historical Volatility: the annualised sample standard deviation of guarded one-bar log returns over a trailing window. Read the result as a fraction in log-return units; multiply by 100 for a percentage.

## Formula

For `x = inReal`, `n = optInTimePeriod`, and `A = optInAnnualization`:

```
r[i]  = ln(x[i] / x[i-1]) when x[i] > 0 and x[i-1] > 0, otherwise 0
m[t]  = (1/n) * sum(r[t-n+1 .. t])
ss[t] = sum((r[j] - m[t])^2, j = t-n+1 .. t)
out[t] = sqrt(A) * sqrt(ss[t] / (n-1)) when ss[t] > 0, otherwise 0
```

## Notes

- The result is a fraction; multiply by 100 for a percentage.
- The divisor is the sample one (`n-1`); the population figure is this value multiplied by `sqrt((n-1)/n)`.
- A return touching a price that is not above 0 counts as 0 and the bar still counts in the window.
- Same value as STDDEV(LN(ROCR(x, 1)), n) scaled by sqrt(A·n/(n-1)) on positive prices, to rounding: the running sums are kept on the returns' own deviations and rebuilt on their own schedule, so the last digits differ.

## Inputs

- `inReal` — Input price series

## Outputs

- `outReal` — Annualised historical volatility as a fraction

## Parameters

- `optInTimePeriod` — Number of returns in the window
- `optInAnnualization` — Periods per year; 1 leaves the per-bar figure

## Aliases

Historical Volatility, HVOL, Close-to-Close Volatility

## See Also

ROGERSSATCHELL · STDDEV · SHARPE

## References

- J. C. Hull, *Options, Futures, and Other Derivatives*, 5th ed., section 12.4, “Estimating Volatility from Historical Data”, pp. 239–240.
- R. L. McDonald, [Derivatives Markets, “Historical Volatility”, equation (25.63)](https://www.kellogg.northwestern.edu/faculty/mcdonald/ftp/d67/vol_chapter.pdf).
