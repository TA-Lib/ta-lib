# CPR

## Summary

Central Pivot Range: a central pivot and two lines straddling it, computed from the previous bar's high, low and close and held for the current bar. The distance between the outer lines is the reading: an unusually narrow range tends to precede a trending bar, an unusually wide one a rangebound bar.

## Formula

With $H$, $L$ and $C$ the high, low and close of the previous bar:

$$
\begin{aligned}
P &= \frac{H + L + C}{3} \\
BC &= \frac{H + L}{2} \\
TC &= (P - BC) + P \\
\text{Upper} &= \max(TC, BC) \\
\text{Middle} &= P \\
\text{Lower} &= \min(TC, BC)
\end{aligned}
$$

## Notes

- The levels come from the previous bar, so the bars fed in set the period of the range: daily bars give the daily range drawn over an intraday session, weekly bars the weekly one.
- The two outer lines are the midpoint of the previous bar's high and low, and that midpoint mirrored across the pivot. The mirrored line is the higher one when the previous close is above the midpoint and the lower one when it is below, so the outputs are ordered at every bar: the upper output is always the higher line. Ochoa labels the levels the same way.
- The first bar produces no value because it has no previous bar.

## Inputs

- `inHigh` — High price of each bar
- `inLow` — Low price of each bar
- `inClose` — Close price of each bar

## Outputs

- `outRealUpperBand` — The higher of the two outer lines
- `outRealMiddleBand` — The central pivot
- `outRealLowerBand` — The lower of the two outer lines

## Aliases

Central Pivot Range, Pivot Range

## See Also

TYPPRICE · MEDPRICE · DONCHIAN

## References

- [A Quick Guide to the Pivot Range — Frank Ochoa, pivotboss.com](https://pivotboss.com/2010/05/31/a-quick-guide-to-the-pivot-range/)
- [Pivot Width Analysis (Part 1 of 3) — Frank Ochoa, pivotboss.com](https://pivotboss.com/2010/06/08/pivot-width-analysis-part-1-of-3/)
- Frank O. Ochoa, *Secrets of a Pivot Boss* (2010, ISBN 978-0615391274)
- Mark B. Fisher, *The Logical Trader* (2002)
