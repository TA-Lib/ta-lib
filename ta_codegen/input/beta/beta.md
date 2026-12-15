# BETA

## Summary

Beta measures how much one series moves relative to another by regressing their percentage returns over a rolling window. It is the slope of the least-squares regression of `inReal1` returns against `inReal0` returns. Measured against a market index, a beta of 1 moves with the index; below 1 is less volatile, above 1 more volatile.

## Formula

Per-bar returns: $x_i=(p^0_i-p^0_{i-1})/p^0_{i-1}$ from inReal0, $y_i=(p^1_i-p^1_{i-1})/p^1_{i-1}$ from inReal1. With $n$=period over the window: $\beta = \dfrac{n\,S_{xy}-S_x S_y}{n\,S_{xx}-S_x^2}$, where $S_{xx}=\sum x^2,\ S_{xy}=\sum xy,\ S_x=\sum x,\ S_y=\sum y$.

## Notes

- **The inputs are assumed positive.** The previous price is each return's divisor. Where it is exactly 0 the return counts as 0; no error is returned. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here.

## Inputs

- `inReal0` — Series whose returns are the regression x (market/index)
- `inReal1` — Series whose returns are the regression y (security)

## Outputs

- `outReal` — Beta: regression slope of inReal1-returns on inReal0-returns

## Parameters

- `optInTimePeriod` — Rolling window length (number of returns) for the regression sums

## Aliases

Beta coefficient

## See Also

CORREL · LINEARREG_SLOPE · VAR · STDDEV
