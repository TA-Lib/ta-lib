# DMI

## Summary

Wilder's Directional Movement System in one call: +DI and -DI say which way the market moves, ADX says how strong the trend is.

+DI above -DI means upward movement dominates, and the reverse for downward movement. A crossing of the two lines is read as a change of direction. ADX rises with the strength of a trend in either direction, and readings above 25 are commonly taken as trending.

## Formula

+DM1 = H − Hprev when it is positive and larger than Lprev − L, else 0  
−DM1 = Lprev − L when it is positive and larger than H − Hprev, else 0  
TR1 = max( H − L, |H − Cprev|, |L − Cprev| )

Each of the three is summed over the first `period` − 1 bars that have a previous bar, then smoothed: X = X − X/period + X1.

+DI = 100 × +DM / TR  
−DI = 100 × −DM / TR  
DX = 100 × |+DI − −DI| / ( +DI + −DI )

The first ADX is the mean of the first `adxPeriod` DX, then ADX = ( prevADX × ( adxPeriod − 1 ) + DX ) / adxPeriod.

## Notes

- Wilder's original integer rounding is not applied.
- The outputs are in the order +DI, -DI, ADX. Some platforms return ADX first.
- With equal periods, and from the first bar of the series, the three lines are the values of `PLUS_DI`, `MINUS_DI` and `ADX`. They share one start, so the earlier bars `PLUS_DI` and `MINUS_DI` can answer are not returned.
- When `startIdx` is further into the series, +DI and -DI start their sums earlier than `PLUS_DI` and `MINUS_DI` do, because ADX needs those bars. The difference fades as the smoothing advances.
- The unstable periods are those of `PLUS_DI`, `MINUS_DI` and `ADX`, and the output starts where the last of the three would.
- While both smoothed directional movements are 0, DX is undefined and ADX keeps its previous value.

## Inputs

- `inHigh` — High price of each bar
- `inLow` — Low price of each bar
- `inClose` — Close price of each bar

## Outputs

- `outPlusDI` — +DI, the strength of upward movement (0-100)
- `outMinusDI` — -DI, the strength of downward movement (0-100)
- `outADX` — ADX, the strength of the trend in either direction (0-100)

## Parameters

- `optInTimePeriod` — Wilder smoothing period of +DI and -DI
- `optInADXPeriod` — Wilder smoothing period of the ADX

## Aliases

Directional Movement System, Directional Movement Indicator, Directional Movement, DMS

## See Also

ADX · PLUS_DI · MINUS_DI · DX · ADXR · PLUS_DM · MINUS_DM · TRANGE

## References

- J. Welles Wilder, *New Concepts in Technical Trading Systems*, Trend Research, 1978 (ISBN 0894590278)
