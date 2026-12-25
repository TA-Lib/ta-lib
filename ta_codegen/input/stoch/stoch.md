# STOCH

## Summary

Slow Stochastic oscillator: locates the close within the high-low range over a lookback period, then double-smooths it. Returns the Slow-%K and Slow-%D lines. SlowK/SlowD > 80 overbought, < 20 oversold; %K crossing %D signals momentum shifts.

## Formula

FastK = 100*(Close - LL_n)/(HH_n - LL_n), n = FastK_Period (LL/HH = lowest low / highest high over n)
SlowK = MA(FastK, SlowK_Period, SlowK_MAType)
SlowD = MA(SlowK, SlowD_Period, SlowD_MAType)

## Notes

- When the high-low range over the window is zero, the raw stochastic is 0/0 and takes the neutral 50. Up to 0.8.4 it was 0, which was wrongly read as oversold.

## Inputs

- `inHigh` — High price of each bar
- `inLow` — Low price of each bar
- `inClose` — Close price of each bar

## Outputs

- `outSlowK` — Raw FastK smoothed by SlowK_Period MA
- `outSlowD` — Signal line: SlowK smoothed by SlowD_Period MA

## Parameters

- `optInFastK_Period` — Lookback window for the raw %K high-low range
- `optInSlowK_Period` — Smoothing period turning FastK into SlowK
- `optInSlowK_MAType` — MA type used to smooth into SlowK
- `optInSlowD_Period` — Smoothing period for the SlowD signal line
- `optInSlowD_MAType` — MA type used for the SlowD line

## Aliases

Stochastic, Stochastic Oscillator, Slow Stochastic

## See Also

STOCHF · STOCHRSI · MA

## References

- George C. Lane, "Lane's Stochastics", *Technical Analysis of Stocks & Commodities*, V.2:3 (May 1984), 87–90
- [StockCharts ChartSchool: Stochastic Oscillator (Fast, Slow, and Full)](https://chartschool.stockcharts.com/table-of-contents/technical-indicators-and-overlays/technical-indicators/stochastic-oscillator-fast-slow-and-full)
