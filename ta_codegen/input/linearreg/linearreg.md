# LINEARREG

## Summary

Least-squares straight-line fit over the last optInTimePeriod bars, reported as the fitted line value at the window endpoint (b + m*(period-1)).

## Formula

Fit y = b + m·x over the window, with x = 0 at the oldest bar and x = n−1 at the current bar (n=period, y=inReal), then report the line at the current bar. With SumX = n(n−1)/2, SumXSqr = n(n−1)(2n−1)/6, Divisor = SumX² − n·SumXSqr:
m = (n·SumXY − SumX·SumY) / Divisor
b = (SumY − m·SumX) / n
LINEARREG = b + m·(n−1)
SumXY = Σ i·y[today−i],  SumY = Σ y[today−i],  i=0..n−1

## Inputs

- `inReal` — Series to fit

## Outputs

- `outReal` — Regression line value at the window endpoint

## Parameters

- `optInTimePeriod` — Number of bars in each regression window

## Aliases

Linear Regression, Least Squares, Best Fit Line

## See Also

LINEARREG_SLOPE · LINEARREG_ANGLE · LINEARREG_INTERCEPT · TSF

## References

- NIST/SEMATECH, *e-Handbook of Statistical Methods*, [Section 4.4.3.1, Least Squares](https://www.itl.nist.gov/div898/handbook/pmd/section4/pmd431.htm)
