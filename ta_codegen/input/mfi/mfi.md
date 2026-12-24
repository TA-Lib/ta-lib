# MFI

## Summary

Money Flow Index: a volume-weighted momentum oscillator (0-100) comparing positive vs negative money flow over a period. A volume-based analog of RSI. >80 overbought, <20 oversold.

## Formula

TP = (High+Low+Close)/3; MF = TP*Volume, classed positive if TP>prevTP, negative if TP<prevTP, neither if equal. MFI = 100 * posSumMF/(posSumMF+negSumMF).

## Notes

- **The prices are assumed positive or zero.** A negative typical price makes its bar's money flow negative, which can drive the window's total money flow to zero or below; the index is then written as 0, and no error is returned.
- When the typical price is unchanged from the prior bar, that bar's money flow is counted as neither positive nor negative.
- When no bar of the window contributed any money flow (every typical price unchanged, or no volume traded), the index is 0/0: the output is the neutral 50. Up to 0.8.4 it was 0, which was wrongly read as oversold. The result does not otherwise depend on the size of the money flow: scaling every volume, or quoting the instrument in a different unit, leaves the index unchanged.

## Inputs

- `inHigh` — High price of each bar
- `inLow` — Low price of each bar
- `inClose` — Close price of each bar
- `inVolume` — Volume of each bar

## Outputs

- `outReal` — Money Flow Index

## Parameters

- `optInTimePeriod` — Lookback window for summing money flow

## Aliases

Money Flow Index

## See Also

RSI · AD · ADOSC

## References

- Gene Quong & Avrum Soudack, *Volume-Weighted RSI: Money Flow*, Technical Analysis of Stocks & Commodities, V.7:3 (March 1989)
