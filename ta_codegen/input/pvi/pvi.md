# PVI

## Summary

Positive Volume Index: a running cumulative index that changes only on days when
volume rises versus the prior day, compounding that day's percentage price change.
The premise is that active, high-volume days reflect the actions of the
less-informed "crowd", so PVI is read as a proxy for that cohort's positioning.

## Formula

PVI[startIdx] = 1000

For each subsequent bar i:

    PVI[i] = PVI[i-1] + ( inVolume[i] > inVolume[i-1]
                          ? ((inClose[i] - inClose[i-1]) / inClose[i-1]) * PVI[i-1]
                          : 0 )

The index carries forward unchanged on bars whose volume did not rise (and on the
degenerate case of a zero previous close, which would otherwise divide by zero).

## Notes

- **The input is assumed positive.** The previous close is the divisor. Near zero the divisor is small and the output very large; no error is returned. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here.
- The index compounds, so it has no upper bound. If a run of large rises ever pushes it past the largest representable number, the last representable value is carried forward instead of returning infinity. Real price series stay far away from that.

## Inputs

- `inClose` — Close price of each bar
- `inVolume` — Volume of each bar

## Outputs

- `outReal` — Cumulative positive volume index (seeded at 1000)

## Aliases

Positive Volume Index

## See Also

NVI · OBV · AD

## References

- Norman G. Fosback, *Stock Market Logic*, The Institute for Econometric Research (ISBN 0917604482)
