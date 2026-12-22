# USF

## Summary

John Ehlers' Ultimate Smoother: the price minus its fast part, which a two-pole high-pass filter extracts. Read it as a smoothed price line that lags less than `SSF` at the same period and is less smooth.

A flat market returns the price itself. Cycles much longer than the critical period pass with almost no delay, those near it come out up to 27% larger, and a two-bar alternation is removed entirely. The line overshoots: after a jump it passes the new price by about a fifth of the move, so it can leave the range of its input.

## Formula

```
P  = optInTimePeriod
a1 = exp(-1.414 * 3.14159 / P)
c2 = 2 * a1 * cos(1.414 * pi / P)
c3 = -a1^2
c1 = (1 + c2 - c3) / 4

hp[i] = c1 * (x[i] - 2 * x[i-1] + x[i-2]) + c2 * hp[i-1] + c3 * hp[i-2]

USF[i] = x[i] - hp[i]
```

The constants are Ehlers' own, and he takes the angle in degrees. Over the first three bars of the history the high-pass is 0; the first output is at bar `max(P - 1, 3)`.

## Notes

- A period of 1 performs no smoothing: the output is a copy of the input, consistent with `MA(period=1)` for every MAType.
- Many ports use a full-precision `pi` throughout, or start one bar later, and differ slightly from this function, the start only on the first bars.

## Inputs

- `inReal` — The series to smooth; Ehlers uses the close

## Outputs

- `outReal` — The smoothed line, on the same scale as the input

## Parameters

- `optInTimePeriod` — Critical period. A larger value smooths more; from 20 up, only cycles shorter than about 0.7 of it are reduced

## Aliases

Ultimate Smoother, UltimateSmoother, Ehlers Ultimate Smoother

## See Also

SSF · ROOFING · SWAK_2PHP · MA

## References

- Ehlers, John F. [The Ultimate Smoother](https://www.mesasoftware.com/papers/UltimateSmoother.pdf) (2024), Code Listing 5, `$UltimateSmoother`.
- Ehlers, John F. "The Ultimate Smoother." *Technical Analysis of Stocks & Commodities* V.42:4 (April 2024).
