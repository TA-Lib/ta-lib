# ERI

## Summary

ERI measures bull and bear power as each bar's high and low relative to an EMA of the close. Alexander Elder introduced this Bull Power / Bear Power pair as the Elder Ray Index in *Trading for a Living* (1993). Bulls strong enough to push the high above the average read as positive Bull Power; bears dragging the low below it read as negative Bear Power.

## Formula

`Bull Power = High − EMA(Close, n)` and `Bear Power = Low − EMA(Close, n)`, both lines against the **same** EMA. Bull ≥ Bear on every bar since high ≥ low. TradingView's built-in *Bull Bear Power* — which its own support page calls "otherwise known as the Elder-Ray Index" — plots only the sum of the two, not the pair; StockCharts, TC2000 and pandas-ta all ship the two lines.

Because the underlying average is an [`EMA`](/functions/ema), ERI inherits its unstable period: its warm-up is exactly that of `EMA` at the same period, whether `TA_FUNC_UNST_EMA` is set to a count or to an Auto level.

## Inputs

- `inHigh` — High price series
- `inLow` — Low price series
- `inClose` — Close price series

## Outputs

- `outBullPower` — High minus the EMA of close
- `outBearPower` — Low minus the EMA of close

## Parameters

- `optInTimePeriod` — Number of bars in the EMA of close

## Notes

- ERI is a cancelling difference: near the zero crossings that carry its signal, tiny EMA discrepancies are amplified without bound in relative terms. Compare against external values with an absolute tolerance.
- No MAType parameter: every canonical source fixes the EMA, and a selectable average would invent a variant nobody ships.

## Aliases

Elder-Ray Index · Bull Power / Bear Power

## See Also

EMA · EFI · MACD

## References

- Alexander Elder, *Trading for a Living* (Wiley, 1993), the Elder-Ray chapter
