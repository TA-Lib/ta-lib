# ROOFING

## Summary

John Ehlers' Roofing Filter: a two-pole high-pass followed by a SuperSmoother, which keeps the cycles between two periods. The trend and the bar-to-bar noise are both removed.

Read it as an oscillator around zero, not as price. A flat market answers 0 and a steady trend settles at 0, so what is left is the swing. Ehlers uses it as the first stage of his later oscillators.

Keep the high-pass period above the low-pass one: at equal periods at most half of a cycle's amplitude comes through, and less as the high-pass period falls further.

## Formula

```
HP = optInHPPeriod
LP = optInLPPeriod

t      = 0.707 * 2 * pi / HP
alpha1 = (cos(t) + sin(t) - 1) / cos(t)

hp[i] = (1 - alpha1 / 2)^2 * (x[i] - 2 * x[i-1] + x[i-2])
        + 2 * (1 - alpha1) * hp[i-1] - (1 - alpha1)^2 * hp[i-2]

a1 = exp(-1.414 * 3.14159 / LP)
c2 = 2 * a1 * cos(1.414 * pi / LP)
c3 = -a1^2
c1 = 1 - c2 - c3

y[i] = c1 * (hp[i] + hp[i-1]) / 2 + c2 * y[i-1] + c3 * y[i-2]
```

The constants are Ehlers' own, and he takes the angles in degrees. Both stages start in the steady state of a constant input equal to the first bar. The first output is at bar `max(LP - 1, 3)`.

## Notes

- This is the filter of 2013. Ehlers' later listings replace the high-pass with a two-pole Butterworth one of the same period, a different curve.
- The one-pole roofing filter is `TA_SSF` over `TA_SWAK_HP`, apart from the first bars.
- Implementations with an exact `sqrt(2)` and `pi` in place of Ehlers' constants differ from this function in about the fourth significant digit.

## Inputs

- `inReal` — The series to filter; Ehlers uses the close

## Outputs

- `outReal` — The band between the two periods, centred on zero

## Parameters

- `optInLPPeriod` — SuperSmoother critical period; shorter cycles are removed
- `optInHPPeriod` — High-pass critical period; longer cycles are removed

## Aliases

Roofing Filter, Ehlers Roofing Filter

## See Also

SSF · SWAK_2PHP · SWAK_HP · SWAK_BP

## References

- Ehlers, John F. [Predictive Indicators for Effective Trading Strategies](https://www.mesasoftware.com/papers/PredictiveIndicators.pdf), Code Listing 2.
- Ehlers, John F. *Cycle Analytics for Traders*, Wiley (2013), chapter 7, Code Listing 7-3.
