# HT_DCPHASE

## Summary

Hilbert Transform Dominant Cycle Phase estimates the current phase of the dominant price cycle in degrees.

The angle wraps over a full rotation (−45° to 315°). In the modeled cycle, 90° marks the high, 270° the low, and 0° and 180° the midpoints. `HT_SINE` expresses phase as a sine wave; `HT_TRENDMODE` helps distinguish cycling from trending bars.

## Inputs

- `inReal` — Price series to analyze

## Outputs

- `outReal` — Dominant cycle phase in degrees, from −45 to 315

## Aliases

Hilbert Transform Dominant Cycle Phase

## See Also

HT_DCPERIOD · HT_PHASOR · HT_SINE · HT_TRENDLINE · HT_TRENDMODE · MAMA · WMA

## References

- John F. Ehlers, *Rocket Science for Traders: Digital Signal Processing Applications*, John Wiley & Sons (ISBN 0471405671)
