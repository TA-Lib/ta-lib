# UNIOSC

## Summary

John Ehlers' Universal Oscillator: the two-bar price change, smoothed by his SuperSmoother and divided by its own recent peak. One setting works across symbols and price levels.

Read it from -1 to 1, at the zero crossings: a cross up through 0 marks a turn up, a cross down a turn down. The output is exactly 1 or -1 on each bar that sets a new peak.

After a large move the reading stays small until the peak has decayed. The peak halves about every 77 bars.

## Formula

```
P  = optInTimePeriod
a1 = exp(-1.414 * 3.14159 / P)
c2 = 2 * a1 * cos(1.414 * pi / P)
c3 = -a1^2
c1 = 1 - c2 - c3

wn[i]   = (x[i] - x[i-2]) / 2
filt[i] = c1 * (wn[i] + wn[i-1]) / 2 + c2 * filt[i-1] + c3 * filt[i-2]
peak[i] = max(0.991 * peak[i-1], |filt[i]|)

UNIOSC[i] = filt[i] / peak[i]
```

The constants are Ehlers' own, and he takes the angle in degrees. The filter and the peak start at 0, and the first output is at bar `max(P - 1, 3) + 2`. While the peak is 0, as on a series flat from its first bar, the output is 0.

## Notes

- Some published ports take the cosine's angle in radians, or a one-bar price change, and give different values.
- Ehlers' listing starts the peak at a small constant, which is a price level. Here it starts at 0, so the output does not depend on the price scale.

## Inputs

- `inReal` — The series to measure; Ehlers uses the close

## Outputs

- `outReal` — The oscillator, from -1 to 1

## Parameters

- `optInTimePeriod` — Band edge: the SuperSmoother's critical period. A larger value follows slower cycles

## Aliases

Universal Oscillator, Ehlers Universal Oscillator

## See Also

SSF · FISHER · CG · LRSI

## References

- Ehlers, John F. "Whiter Is Brighter." *Technical Analysis of Stocks & Commodities* V.33:1 (January 2015).
- [Traders' Tips, January 2015](https://traders.com/Documentation/FEEDbk_docs/2015/01/TradersTips.html), with Ehlers' code.
