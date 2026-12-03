# PSY

## Summary

Psychological Line (PSY) measures the percentage of bars in a trailing window that closed strictly higher than the previous bar. Bounded in [0, 100], it tracks short-term buying sentiment: readings above 75 are commonly treated as overbought and readings below 25 as oversold.

## Formula

$$
\mathrm{PSY}_t = \frac{100}{N} \sum_{i=t-N+1}^{t} \mathbf{1}\!\left[x_i > x_{i-1}\right]
$$

with $N$ = `optInTimePeriod`.

## Notes

- A flat bar (`x[i] == x[i-1]`) is not counted as an up bar.
- Because each comparison uses the previous bar, the first output requires `optInTimePeriod + 1` input values.

## Inputs

- `inReal` — Source price series

## Outputs

- `outReal` — Psychological Line value in [0, 100]

## Parameters

- `optInTimePeriod` — Number of trailing bar-to-bar changes counted

## Aliases

Psychological Line, PSL

## See Also

CMOU · RSI · MOM

## References

- [サイコロジカルライン (Japanese Wikipedia)](https://ja.wikipedia.org/wiki/%E3%82%B5%E3%82%A4%E3%82%B3%E3%83%AD%E3%82%B8%E3%82%AB%E3%83%AB%E3%83%A9%E3%82%A4%E3%83%B3)
- [サイコロジカルライン (sevendata.co.jp)](https://www.sevendata.co.jp/shihyou/technical/psycho.html)
