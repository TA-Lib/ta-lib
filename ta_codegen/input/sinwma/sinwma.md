# SINWMA

## Summary

Sine Weighted Moving Average gives the middle of the last N bars more weight than either end. The weights follow half a sine wave. Both endpoints have positive weight, and the centre of the window lags the newest bar by (N-1)/2 bars.

## Formula

N = optInTimePeriod

w[k] = sin(k * pi / (N+1)), k = 1 .. N, with k = 1 the oldest bar

W = sum of w[k] over the window

SINWMA[t] = sum over k = 1 .. N of (w[k] / W) * x[t-N+k]

The first output is at bar N-1.

## Notes

- At period 1 the output copies the input. At period 2 it agrees with the two-bar simple moving average up to rounding.
- When every price in the window is the same, the output is that price exactly.
- Some charting tools call this average SWMA. In TA-Lib, SWMA uses the fixed four-bar weights 1, 2, 2, 1.

## Inputs

- `inReal` — Data on which to compute the average

## Outputs

- `outReal` — Sine Weighted Moving Average line

## Parameters

- `optInTimePeriod` — Number of bars in the window

## Aliases

Sine Weighted Moving Average, SineWMA, Sine Wave Weighted Moving Average

## See Also

SWMA · SMA · TRIMA · ALMA

## References

- pandas-ta-classic 0.9.0, `pandas_ta_classic/overlap/sinwma.py`, sine weights normalized before the dot product.
