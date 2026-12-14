# COPPOCK

## Summary

The Coppock Curve is a long-term momentum oscillator built from two rates of change and a weighted moving average. Edwin S. "Sedge" Coppock originally published it in *Barron's* as the "Trendex Model"; it uses the **sum** of the two rates of change.

Unbounded; positive turns from below zero are the signal the indicator was designed for (long-term buying opportunities on monthly index data).

## Formula

`COPPOCK = WMA(ROC(optInROC1Period) + ROC(optInROC2Period), optInWMAPeriod)`

Each ROC carries [`ROC`](/functions/roc)'s own zero guard — a zero price `optInROC*Period` bars back yields 0.0 for that term, never an infinity. The two ROCs are **summed**, not averaged: every published definition sums them. (Tulip's `copp` averages, so it reads at exactly half this amplitude — a clean 2.0x ratio against Tulip is Tulip's variant, not a defect.)

The formula is symmetric in the two ROC periods and the lookback keys off their max, so `optInROC1Period > optInROC2Period` is accepted rather than rejected.

The classic defaults are 11/14/10 on monthly data. Wikipedia's daily-scale variant (231/294-bar ROC, 210-bar WMA) is a parameter choice reachable through this API, not a competing formula.

## Inputs

- `inReal` — Source price/value series (canonically a monthly close)

## Outputs

- `outReal` — Coppock Curve value

## Parameters

- `optInWMAPeriod` — Smoothing period for the ROC sum
- `optInROC1Period` — Short rate-of-change period
- `optInROC2Period` — Long rate-of-change period

## Notes

- **The input is assumed positive.** The price each rate of change looks back to is its divisor. Near zero the divisor is small and the output very large; no error is returned. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here.
- The single fused pass is bit-identical to running `ROC + ROC` into [`WMA`](/functions/wma).
- First output at `max(optInROC1Period, optInROC2Period) + optInWMAPeriod - 1`. Not start-dependent: each output depends only on its finite trailing window.

## Aliases

Coppock Curve, Coppock Indicator

## See Also

ROC · WMA · KST

## References

- E. S. C. Coppock, "The Madness of Crowds", *Barron's*, 15 October 1962, p. 5.
- Donald J. Dunham Jr., [*An Analysis of Stock Market Indicators*](https://hdl.handle.net/10945/11637), M.S. thesis, U.S. Naval Postgraduate School, 1964: describes the Trendex Model and lists the *Barron's* article in its bibliography.
- StockCharts ChartSchool, [Coppock Curve](https://chartschool.stockcharts.com/table-of-contents/technical-indicators-and-overlays/technical-indicators/coppock-curve)
