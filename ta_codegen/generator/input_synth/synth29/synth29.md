# SYNTH29

## Summary

Synthetic gate function: **four legs over one intermediate, each read back by a difference of two parameters, sharing two buffers that are each written twice**. It exists only to verify the code generator end to end across all backends; it is never shipped (see `ta_codegen/generator/input_synth/README.md`).

## Formula

m = MEDPRICE(inHigh, inLow). jaw, teeth and lips are MIDPOINT(m, n) at their own periods. In each output the leg with the larger shift is read back by the difference of the two shifts, the other at the bar: outUpper = |jaw - teeth|, outLower = -|teeth - lips|.

## Notes

- Covers a delay line per definition of a buffer: `tempA` and `tempB` each hold one leg for the first output, then another for the second, and every read is a tap that may be 0 bars deep. The shipped corpus has no such tap, so ta_regtest's range-minimum vectors run on fixtures alone (#583).
- Coverage trap: keep the yaml default shifts pairwise distinct, so that each range-minimum vector orders one pair the other way round or moves its depth.
- Coverage trap: keep the default periods pairwise distinct. The outputs are symmetric in their two legs, so with equal periods a tap attached to the wrong leg of a pair reads the same value.

## Inputs

- `inHigh` — High price of each bar
- `inLow` — Low price of each bar

## Outputs

- `outUpper` — Gap between the jaw and teeth legs, zero or above
- `outLower` — Gap between the teeth and lips legs, zero or below

## Parameters

- `optInJawPeriod` — Period of the jaw leg's midpoint
- `optInJawShift` — Shift of the jaw leg
- `optInTeethPeriod` — Period of the teeth leg's midpoint
- `optInTeethShift` — Shift of the teeth leg
- `optInLipsPeriod` — Period of the lips leg's midpoint
- `optInLipsShift` — Shift of the lips leg
