# AO

## Summary

AO measures market momentum as the spread between short and long simple moving averages of the median price. Bill Williams introduced the Awesome Oscillator in *New Trading Dimensions* (1998). It contrasts what the recent bars have done against a longer stretch of the same market, using the bar midpoint rather than the close so that intrabar range, not the settle, drives the reading.

Above zero the short window sits higher than the long one and momentum is with the bulls; below zero it is with the bears. It is drawn as a zero-centred histogram, and the readings that get traded are the zero-line crossings, the twin-peaks divergence, and the run of consecutive same-side bars — which is why the sign and the bar-to-bar change matter more than the level.

The oscillator is the first leg of Williams' Profitunity system, alongside the Alligator and the Accelerator/Decelerator ([`AC`](/functions/ac)).

## Formula

median_t = ( high_t + low_t ) / 2  
AO_t = SMA(median, fast)_t − SMA(median, slow)_t

An inverted pair is not swapped: passing a fast period longer than the slow one is well defined and simply yields −AO.

## Inputs

- `inHigh` — High price of each bar
- `inLow` — Low price of each bar

## Outputs

- `outReal` — Spread between the two moving averages, centred on zero

## Parameters

- `optInFastPeriod` — Number of bars in the short moving average.
- `optInSlowPeriod` — Number of bars in the long moving average.

## Aliases

Awesome Oscillator, Bill Williams Awesome Oscillator, BW AO

## See Also

APO · MACD · MEDPRICE · PPO · ULTOSC

## References

- Bill Williams, *New Trading Dimensions*, Wiley, 1998, and *Trading Chaos*, define the Awesome Oscillator as the 5-period less the 34-period simple moving average of the median price.
- Tulip Indicators `ti_ao` and pandas-ta-classic `ao` compute the same form on the same inputs, and both report the first value at the same bar.
- pandas-ta-classic swaps an inverted pair before computing, so it answers AO(slow, fast) where this answers its negation.
