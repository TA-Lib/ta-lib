# HT_TRENDMODE

## Summary

Hilbert Transform Trend Mode classifies each bar as trending (1) or cycling (0).

A trending reading describes directional movement; a cycling reading describes oscillation around a recent level. The classification indicates the modeled regime rather than guaranteeing continuation or reversal.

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
