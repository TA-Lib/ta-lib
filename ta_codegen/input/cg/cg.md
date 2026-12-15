# CG

## Summary

CG tracks the balance point of recent values as a smooth oscillator with little lag. John Ehlers' Center of Gravity oscillator weights each of the last `optInTimePeriod` values by its position counting back from the current bar, which is position 1, divides by the sum of the values, then negates the result so that it rises with price. Ehlers reads turning points from it and trades its crossings with a copy of itself delayed by one bar. For a positive series it stays between -optInTimePeriod and -1, and a flat window sits at the midpoint, -(optInTimePeriod+1)/2.

## Formula

$$
\mathrm{CG}_t = -\frac{\sum_{i=0}^{n-1} (i+1)\,X_{t-i}}{\sum_{i=0}^{n-1} X_{t-i}}, \text{ or } -\frac{n+1}{2} \text{ when } \sum_{i=0}^{n-1} X_{t-i} = 0
$$

where $X$ is the input series, $n$ is `optInTimePeriod` and $i$ counts bars back from the current bar, which carries the smallest weight.

## Notes

- **The input is assumed positive.** The sum of the window is the divisor. Near zero the divisor is small and the output very large; no error is returned. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here.
- Ehlers' default input is the median price (H+L)/2: pass the output of MEDPRICE to reproduce it.
- His 2004 book presents the same oscillator shifted up by (optInTimePeriod+1)/2, so that a flat window reads 0: add (optInTimePeriod+1)/2 to the output to obtain that form.
- Where the window sums to exactly zero the author's listing keeps its previous value; TA-Lib returns -(optInTimePeriod+1)/2, so every value depends on its own window alone.
- Both sums are exact before the divide, so a window summing to exactly zero is always recognised and the value does not depend on where the call started. The exception is a window holding a non-finite value, a value with bits below 2^-1022 (every subnormal, and only values under about 2e-292), or values that together span more binary digits than the sums can hold exactly (97 at the default period, 84 at 1000, 58 at 100000): it is summed in floating point, oldest value first.

## Inputs

- `inReal` — The series to measure

## Outputs

- `outReal` — Negated center of gravity of the window

## Parameters

- `optInTimePeriod` — Number of bars in the window

## Aliases

Center of Gravity Oscillator, COG

## See Also

WMA · MEDPRICE · CTI

## References

- John F. Ehlers, "The CG Oscillator", MESA Software, [author's PDF](https://mesasoftware.com/papers/TheCGOscillator.pdf); published as "The Center Of Gravity Oscillator", *Technical Analysis of Stocks & Commodities*, May 2002
- John F. Ehlers, *Cybernetic Analysis for Stocks and Futures*, Wiley, 2004, chapter 5
