# ER

## Summary

ER divides the absolute net change over a period by the total path travelled to get there. Perry Kaufman introduced this noise measure in *Smarter Trading* (1995), and it is also known as the Kaufman Efficiency Ratio or KER. A value of 1.0 is a perfectly efficient (straight-line) move; values near 0 are churn.

This is exactly the efficiency ratio [`KAMA`](/functions/kama) computes internally to set its adaptive smoothing constant, exposed standalone and kept bit-identical to it.

## Formula

`ER[t] = |close[t] − close[t−P]| / Σ |close[k] − close[k−1]|` over the same `P` bars.

Two guards, both shared with `KAMA`: a ratio that floating point would nudge just above 1.0 on a straight-line advance is pinned to exactly 1.0, and a dead-flat window (0/0) also reports 1.0 — a flat market therefore reads as "perfectly efficient", which is `KAMA`'s own convention and what keeps the two reconstructible from each other.

The output is a hard 0..1 — the net move can never exceed the path travelled.

TC2000 documents a signed ×100 variant (−100..+100); the absolute 0..1 form here is the author's, StockCharts', LEAN's, backtrader's and pandas-ta's.

## Inputs

- `inReal` — Source price/value series (canonically close)

## Outputs

- `outReal` — Efficiency ratio

## Parameters

- `optInTimePeriod` — Number of one-bar changes in the path sum (`KAMA`'s `optInTimePeriod` is the same window, under its own default)

## Notes

- First output at index `P` (`P` one-bar changes need `P+1` prices). No unstable period, not start-dependent.

## Aliases

Efficiency Ratio · Kaufman Efficiency Ratio · KER

## See Also

KAMA · MAMA · STDDEV · VHF

## References

- Perry Kaufman, *Smarter Trading: Improving Performance in Changing Markets* (McGraw-Hill, 1995) — the efficiency ratio and the adaptive moving average built on it
- Perry Kaufman, *Trading Systems and Methods*, 6th ed. (Wiley, 2019), the "Efficiency Ratio" section
