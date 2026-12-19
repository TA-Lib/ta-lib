# SWMA

## Summary

Symmetrically Weighted Moving Average: a fixed four-bar smoother that weights the two middle bars twice as much as the two outer ones. It has no period.

John Ehlers uses it as a pre-smoother inside his oscillators rather than as a trend line of its own: it removes the two-bar and three-bar cycles completely, the fastest noise in a series, for only one and a half bars of lag. Apply it to the series an indicator is built from, or to the indicator's own output to draw a signal line. Smoothing a numerator and a denominator with it delays both equally, so their ratio stays aligned.

His Relative Vigor Index smooths close minus open and high minus low with it before summing each, then smooths the index again for the signal line.

## Formula

SWMA[t] = ( x[t-3] + 2 x[t-2] + 2 x[t-1] + x[t] ) / 6

The first output is at bar 3.

## Notes

- The weights are those of `TRIMA` at a period of 4, so the two agree to rounding.
- This is TradingView's `ta.swma`.

## Inputs

- `inReal` — Data to smooth

## Outputs

- `outReal` — Smoothed series

## Aliases

Symmetrically Weighted Moving Average · 4-bar Symmetric FIR Filter

## See Also

TRIMA · WMA · SMA

## References

- John F. Ehlers, "RSI Smoothing", MESA Software, 2001. Gives the weights [1 2 2 1]/6, their suppression of the two-bar and three-bar cycles, and the 1.5-bar lag.
- John F. Ehlers, "Relative Vigor Index", Technical Analysis of Stocks & Commodities, volume 20 number 1, January 2002.
