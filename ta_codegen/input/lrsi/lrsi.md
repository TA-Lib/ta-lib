# LRSI

## Summary

John Ehlers' Laguerre RSI: an RSI taken across the four taps of a Laguerre filter instead of across a window of closes. It moves quickly between its two extremes.

Read it from 0 to 1. Ehlers' signal lines are 0.2 and 0.8: he buys on a cross back over 0.2 and sells on a cross back under 0.8.

It stays at exactly 1 or 0 while the four taps are in order, which a steady move causes, sooner the smaller the damping factor.

## Formula

```
g  = optInGamma

L0[i] = (1 - g) * x[i] + g * L0[i-1]
L1[i] = -g * L0[i] + L0[i-1] + g * L1[i-1]
L2[i] = -g * L1[i] + L1[i-1] + g * L2[i-1]
L3[i] = -g * L2[i] + L2[i-1] + g * L3[i-1]

CU = sum of (Lk - Lk+1) over k = 0..2 where Lk >= Lk+1
CD = sum of (Lk+1 - Lk) over k = 0..2 where Lk <  Lk+1

LRSI[i] = CU / (CU + CD)
```

The four taps start at the first price of the history, and the first output comes three bars later. When the taps are equal, `CU + CD` is 0 and the output is 0.5. When prices stop moving the output goes to a reading, usually 0 or 1, and keeps it until the taps have met: about 50 bars at a damping factor of 0.5, thousands at 0.99.

## Notes

- Ehlers starts the taps at 0, which makes the first values depend on the price level. Here they start at the first price.
- Ehlers' listing keeps the previous value when `CU + CD` is 0.
- Multiply by 100 to compare with a chart scaled from 0 to 100.
- At a damping factor of 0 there is no smoothing: the output is the sum of the rises over the sum of all moves, across the last three price changes.

## Inputs

- `inReal` — The series to measure; Ehlers uses the close

## Outputs

- `outReal` — The Laguerre RSI, from 0 to 1

## Parameters

- `optInGamma` — Damping factor: a larger value is smoother and slower. For a platform that takes `alpha`, pass `1 - alpha`

## Aliases

Laguerre RSI, Ehlers Laguerre RSI

## See Also

RSI · STOCHRSI · CRSI · FISHER

## References

- Ehlers, John F. [Time Warp - Without Space Travel](https://www.mesasoftware.com/papers/TimeWarp.pdf), Figure 9.
- Ehlers, John F. *Cybernetic Analysis for Stocks and Futures*, Wiley (2004), chapter 14.
