# HT_TRENDMODE

## Summary

Hilbert Transform Trend Mode classifies each bar as trending (1) or cycling (0).

Use it to choose a strategy: 1 favors trend-following, 0 favors mean-reversion (buying near the low of the range and selling near the high).

## Inputs

- `inReal` — Source price series

## Outputs

- `outInteger` — 1 = trend mode, 0 = cycle mode

## Aliases

Hilbert Transform Trend vs Cycle Mode, Trend Mode

## See Also

HT_TRENDLINE · HT_SINE · HT_DCPHASE · HT_DCPERIOD · MAMA

## References

- John F. Ehlers, *Rocket Science for Traders: Digital Signal Processing Applications*, John Wiley & Sons (ISBN 0471405671)
