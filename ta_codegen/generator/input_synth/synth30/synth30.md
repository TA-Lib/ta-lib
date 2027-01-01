# SYNTH30

## Summary

Synthetic gate function: **two averages of one step on two inputs, and three selects whose operands are always equal**. It exists only to verify the code generator end to end across all backends; it is never shipped (see `ta_codegen/generator/input_synth/README.md`).

## Formula

F(i) = (F(i-1) + high(i)) / fast and S(i) = (S(i-1) + low(i)) / slow, from the high and the low of the bar before the first. h and l are the changes of the high and of the low times 0, so each is a zero with the sign of the change. outUpper is l if h < l, else h. outLower is l if l < h, else h. outGap = F(i) - S(i), as h <= l always holds.

## Notes

- Covers the values of the kernel that takes two bars a pass in the npm package's WebAssembly engine, down to the sign of a zero and a comparison of equal values. No shipped function keeps the sign of the zero it selects on data a gate feeds it.
- Coverage trap: every select must be between a +0 and a -0 on some bar. Drop the `* 0.0` and any order of the operands passes.
- Coverage trap: the averages must stay two steps of the same operations on different inputs. The generator's `pairs_suite` asserts that this loop gets a kernel, with one pair.
- The averages multiply nothing, so no backend fuses here and every one gives the same bits.

## Inputs

- `inHigh` — High price of each bar
- `inLow` — Low price of each bar

## Outputs

- `outUpper` — The larger of the two zeros, the high's where they compare equal
- `outLower` — The smaller of the two zeros, the high's where they compare equal
- `outGap` — The fast average less the slow one

## Parameters

- `optInFastPeriod` — Divisor of the average of the highs
- `optInSlowPeriod` — Divisor of the average of the lows
