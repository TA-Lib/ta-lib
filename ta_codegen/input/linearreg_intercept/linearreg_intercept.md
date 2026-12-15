# LINEARREG_INTERCEPT

## Summary

Returns the y-intercept (b) of the least-squares regression line fitted over the last optInTimePeriod values. Part of the linear-regression family (LINEARREG, SLOPE, ANGLE, TSF).

## Formula

Fit y = b + m·x over the window with x = 0 at the oldest bar and x = period−1 at the current bar. The output is b, the line's value at the oldest bar. With SumX = period(period-1)/2, SumXSqr = period(period-1)(2·period-1)/6, Divisor = SumX² − period·SumXSqr:
m = (period·SumXY − SumX·SumY) / Divisor
b = (SumY − m·SumX) / period   ← output
SumXY = Σ i·y[today−i],  SumY = Σ y[today−i],  i=0..period−1

## Inputs

- `inReal` — Input series to regress

## Outputs

- `outReal` — Intercept b of the fitted line at each bar

## Parameters

- `optInTimePeriod` — Window length of the regression

## Aliases

Linear Regression Intercept

## See Also

LINEARREG · LINEARREG_SLOPE · LINEARREG_ANGLE · TSF

## References

- NIST/SEMATECH, *e-Handbook of Statistical Methods*, [Section 4.4.3.1, Least Squares](https://www.itl.nist.gov/div898/handbook/pmd/section4/pmd431.htm)
