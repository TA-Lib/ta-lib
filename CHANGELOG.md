# Changelog

Installation docs: https://ta-lib.org/install/

Just re-install to upgrade. Older versions are automatically removed.

See [github commits](https://github.com/TA-Lib/ta-lib/commits) for complete list of changes

## [0.8.5] Not Released Yet
### Added
- New TA Functions:
  - MAXDD: Rolling Maximum Drawdown, the largest percent fall from each window's running peak (#666)
  - DISPARITY: Disparity Index, the input's distance from its moving average in percent of the average (#698)
  - ZSCORE: Z-Score, how many standard deviations the value sits from its trailing mean (#685)
  - SWMA: Symmetrically Weighted Moving Average, Ehlers' four-bar 1-2-2-1 smoother (#740)
  - LRSI: Ehlers' Laguerre RSI, an RSI across the four taps of a Laguerre filter (#749)
  - ROOFING: Ehlers' Roofing Filter, the band between a high-pass and a SuperSmoother (#750)
  - UNIOSC: Ehlers' Universal Oscillator, the smoothed two-bar change over its recent peak (#751)
  - USF: Ehlers' Ultimate Smoother, the price minus a two-pole high-pass (#752)
  - SINWMA: Sine Weighted Moving Average, a symmetric window with a half-sine weight profile (#743)
  - DMI: Directional Movement System, ADX, +DI and -DI in one call (#789)

- New MAType (for MA, BBANDS, STOCH etc...):
  - TA_MAType_USF Ultimate Smoother (#752)

- Rust, Java and C#: `OutRange` has a `pad` method that lines an output up with its input, one value
  per bar, with NaN (or a value of your choice) where there is none. (#649)

- Abstract API: `TA_GetFuncCandleSettings` reports which candle settings a function reads. Also in
  every language's metadata. (#781)

### Faster
Batch calls, with factors measured in C:
- Long series (10,000 bars or more): RMA ~4x, RSI ~3.5x, ADX ~2.5x, ATR ~2x.
  Also CMO, DX, PLUS_DI, MINUS_DI, PLUS_DM, MINUS_DM, NATR, T3, SSF and Ehlers' SWAK filters
  (HP, GAUSS, BUTTER, 2PHP). (#748)
- ~3x to 4x: AROON, AROONOSC, DONCHIAN and MINMAXINDEX (b77b698293)
- ~3.5x: WAD (26478322e4)
- ~3x: ALLIGATOR and GATOR (a8b6c2a5bc)
- ~3x: VHF (5dd0b5ab1a)
- A further ~1.9x at any length: DX, ADX, ADXR, PLUS_DM and MINUS_DM, ~3x to 4x in Go. Also RSI,
  CMO, DOSC, PLUS_DI and MINUS_DI. (#785)
- ~2x in C and Rust: STOCHF, STOCHRSI and SMI. STOCHF and STOCHRSI in C# too. (#785)
- ~2x: HT_DCPHASE, HT_SINE and HT_TRENDMODE (b3b2114975)
- ~2x: C built with gcc: BOP, MARKETFI, ROC, ROCP, ROCR and ROCR100 (#696)
- ~1.9x: SMA (#690)
- ~1.9x on x86-64: RVI (f441454309)
- ~1.9x on x86-64: SUPERTREND. Its stream updates are ~1.8x faster, on Apple Silicon too. (#774)
- ~1.7x: CHOP and CHOPTR (d4086380cd, 3819450b41)
- ~1.5x: EMA, EFI and ZLEMA (#690, #776)
- STOCH, OBV, VAR, STDDEV and BBANDS (#691)
- WMA: ~2.3x on Apple Silicon, about level on Intel. Also HMA and COPPOCK. (#692)
- TRIMA ~1.6x, AVGDEV ~1.5x, FOSC ~1.5x, LINEARREG and TSF ~1.35x, LINEARREG_INTERCEPT ~1.2x.
  Less on Apple Silicon for the regression functions. (#780)
- C and Rust, same values: AD, ADOSC and CCI. Also LINEARREG_ANGLE, in TypeScript too. (#780)
- BETA ~1.25x (#785)
- FRACTAL ~1.3x, ~4x built with clang (bc02fcc9e4)
- C built with gcc: APO with a simple moving average ~1.8x, AO and AC ~1.45x (e30f021e3e)
- PERCENTRANK and CRSI: faster batch calls in C#, Go and Java (3d495fd1c9)
- C#: ROC, ROCP, ROCR and ROCR100 ~2x, MOM and BBANDS ~1.5x. Also ATR and others. (#785)
- C built with gcc 11 to 13: CPR (#629). Thanks @Kartikmaheshwari080205 !

npm package, batch calls in the WebAssembly engine: CDLXSIDEGAP3METHODS, CDL3OUTSIDE, CDLENGULFING
and PERCENTRANK ~2x or more on x86-64. Also MOM, the ROC family, SQRT and others. (#661)

npm package, batch calls: the choice between TypeScript and WebAssembly now depends on the processor.
At 1,000 bars PLUS_DI and MINUS_DI are ~3x faster, and ADX, ADXR, RSI, CMO, PLUS_DM, MINUS_DM, CPR,
VHF and STOCHF ~2x.

Rust streams, built as a dependency with cargo's default release profile:
- `update` is at least 10% faster for about a third of the functions, `peek` for about a quarter (#777)

Stream calls, in C built with clang for x86-64: LINEARREG_ANGLE update ~1.6x. With AVX2 also DOSC
peek ~4x, LINEARREG and TSF update ~2.5x. (#778)

Streams: PERCENTRANK ~3x to 5x and CRSI ~2x in C and Rust. Also DX, ADX, ADXR, ALMA, ULCER, IMI and
VHF. (#745, #785)

Streams of MAX, MIN, MINMAX, MIDPOINT, MIDPRICE, WILLR, DONCHIAN, FISHER, ICHIMOKU and SQZMOM: `update`
is up to ~3x faster in C, Rust and Java, ~2.5x in C# and Go. `peek` is faster too. TypeScript, and
Java's MAX and MIN, are unchanged. (5356a0389f)

TypeScript streams: `peek` is about 2x faster for 45 functions, most of them candlestick patterns.
VORTEX ~4x, SAR and SAREXT ~3x. (#779)

npm package, streams in TypeScript: `update` is ~2x faster or more for EMA, ADX, BBANDS, MACD, KC and
T3, ~1.5x to 3x for ATR and SUPERTREND, and ~1.3x for the median function. A further
~2.5x to 3x for PLUS_DM, MINUS_DM, RSI and CMO, and ~2x for DX, ADX, PLUS_DI and MINUS_DI. (#789)

### Numerical Changes
Values move in the last digits, from floating-point re-ordering (#692):
- WMA
- HMA
- COPPOCK
- With an MAType set to `TA_MAType_WMA` or `TA_MAType_HMA`: MA, MAVP, MAENV, BBANDS, BBW,
  PERCENTB, APO, PPO, PVO, MACDEXT, STOCH, STOCHF, STOCHRSI, KDJ and KSTEXT.

SMA and EMA use a faster running arithmetic, so values also move in the last digits (#690):
- SMA, AC, ACCBANDS, ADR, AO, APO, BBANDS, BBW, DOSC, DPO, KST, MA, MAVP, PERCENTB, PPO, PVO,
  QSTICK, RVOL, SQZMOM, VWMA and WAVETREND. More accurate on long series.
- EMA, EFI, KC, TEMA, TRIX, TSI and ZLEMA.
- With an MAType set to `TA_MAType_SMA`, `TA_MAType_EMA`, `TA_MAType_TEMA` or `TA_MAType_ZLEMA`:
  the functions listed above for WMA. APO, PPO, PVO and MACDEXT are unchanged at `TA_MAType_EMA`.

Rust on Apple Silicon: batch SIN, COS, TAN, ASIN, ACOS, ATAN, SINH, COSH, TANH, EXP, LN and LOG10
now use Apple's vForce, as C does. Values can differ in the last digits. (#701)

VIDYA, and any function with an MAType set to `TA_MAType_VIDYA`: values move in the last digits. (#761)

Values move in the last digits, from floating-point re-ordering (#780):
- LINEARREG, LINEARREG_INTERCEPT, TSF, FOSC, SQZMOM and TRIMA.
- With an MAType set to `TA_MAType_TRIMA`: the functions listed above for WMA.

RSI, CMO, DOSC, CRSI, STOCHRSI, PLUS_DM, MINUS_DM, PLUS_DI, MINUS_DI, DX, ADX and ADXR: values move in
the last digits. (#785)

EMV: a bad tick no longer makes the values after it less accurate. Other values can differ in the
last digits. (#742)

npm package: values can differ from the other languages in the last digits, because JavaScript has no
fused multiply-add (FMA) and emulating it is slow. Batch calls, streams and the WebAssembly engine
still agree bit for bit. See https://ta-lib.org/spec/#rj7

MFI: a window in which no bar carried money flow (every typical price unchanged, or no volume)
answers the neutral 50 instead of 0, which was wrongly read as oversold. (#760)

STOCH, STOCHF, STOCHRSI, KDJ, WILLR, ULTOSC: a window with no price range counts as neutral instead
of 0: 50, -50 for WILLR, and 0.5 for each period of ULTOSC. (#763)

### Fixed
- (#735) PLUS_DI and MINUS_DI at a period of 1 return a percentage, as every other period does, instead of a ratio.
- (#738) NATR at a period of 1 returns a percentage, as every other period does, instead of the raw true range.
- (#761) VIDYA, and STOCH, STOCHF, STOCHRSI or KDJ smoothed with it, could diverge on a long flat stretch.
- (#785) DX follows Wilder's definition better after hundreds of bars with no new high or low: with a
  long unstable period, it returned 0 instead of the actual ratio.
- (#765, #766) Abstract API: SQZMOM, ULCER, ULCER_ROLL and HT_TRENDMODE declare the signs of their output. Values are unchanged. Thanks @henrivalle and @KangW1201 !

## [0.8.4] 2026-12-04
### Added
- TypeScript: New `ta-lib` package on npm (`npm install ta-lib`). WebAssembly-accelerated, with automatic TypeScript fallback. (#574)

- Go: New native `ta-lib.github.io/go` module (`go get ta-lib.github.io/go`), batch and streaming. See https://ta-lib.org/api/go/ (#573)

- EMA variant setting: `TA_SetEMAVariation(TA_EMAVariation_FIRST_BAR_SEED)` starts EMA from the first element of the input array. The default behavior (using SMA as first value) is still the default TA-Lib behavior. See https://ta-lib.org/api/ema-variant-settings/ (#622)

- Abstract API: `TA_GetFuncAttributes` and new output flags tell a charting app more about
  an output, e.g. an oscillator's reference levels. See https://ta-lib.org/api/abstract/ (#585)

- Abstract API: each input says which signs it admits, with `TA_IN_POSITIVE`, `TA_IN_NEGATIVE` and `TA_IN_ZERO` e.g. SQRT's supports positive and zero only. See https://ta-lib.org/spec/abstract/#input-signs (#631)

- New TA Functions:
  - ALLIGATOR: Williams Alligator, three smoothed moving averages of the median price (#584)
  - CE: Chandelier Exit, the highest high and lowest low offset by a multiple of the ATR (#568)
  - CPR: Central Pivot Range, the previous bar's central pivot and the two lines straddling it (#626)
  - GATOR: Gator Oscillator, the gaps between the Alligator's lines as two histograms (#583)
  - MACDV: MACD-V, Spiroglou's volatility-normalised MACD, the EMA spread over the ATR (#570)
  - MAENV: Moving Average Envelope, ma with fixed percentage bands (#610)
  - PSY: Psychological Line, percentage of bars that closed higher than the previous bar (#625) Thanks @Nimesh-0000 !
  - SHARPE: Rolling Sharpe Ratio, annualized mean excess return over its standard deviation (#571)
  - SKEW: Rolling Skewness, the adjusted Fisher-Pearson coefficient (#569)
  - SORTINO: Rolling Sortino Ratio, annualized mean excess return over its downside deviation (#572)
  - SSF: Ehlers SuperSmoother Filter, a two-pole low-pass smoother with a zero at Nyquist (#609)
  - ULCER: Ulcer Index, Peter Martin's root mean square of percent drawdowns from each window's running peak (#627) Thanks @Kartikmaheshwari080205 !
  - ULCER_ROLL: Ulcer Index, the root mean square of percent drawdowns from a rolling high (#628)

- New MAType (for MA, BBANDS, STOCH etc...):
  - TA_MAType_SSF SuperSmoother Filter (#609)

### Faster
- ~2x to 5x, up to 7x in batch: most candlestick patterns, batch and streaming. Pre-check,
  default-settings and branch-free optimizations (#566, #580). Thanks @Yvictor !
- WCLPRICE: faster in Rust and TypeScript (#598)
- Rust: faster when built as a dependency with cargo's default release profile,
  e.g. HMA ~2x, STC ~40%, and EMA, DEMA, TEMA, PPO and TRIX 10% to 25% on x86-64.
- C and Rust: Ehlers' SWAK filters (HP, GAUSS, BUTTER, 2PHP) 10% to 20% faster on Intel
  x86-64, and MAVP up to 21%.

### Changed
- (#560) CCI optimization with some floating-point re-ordering. Values move in the last digits.
- Opening a stream on an empty history returns `TA_INSUFFICIENT_HISTORY`, instead of
  `TA_OUT_OF_RANGE_START_INDEX`.
- A period that feeds a moving average type (MA, BBANDS, STOCH, MACDEXT etc...) is now at most
  10000, the limit of TA_MAType_SSF. A larger one returns `TA_BAD_PARAM`. (#632)
- Abstract API: candlestick outputs no longer carry `TA_OUT_LINE`, AVGDEV is no longer
  flagged as an overlap, and BETA is flagged as needing positive input. (#585)
- Abstract API: sign flags adjusted for several functions. Output values are unchanged. (#631)
- CMake: `BUILD_DEV_TOOLS` is deprecated, use `BUILD_TESTING` (best practice)
- C#: `InputInfo.Components` is replaced by `InputInfo.Flags` (`InputFlags`), which carries an input's
  price components and its sign flags (`TA_IN_POSITIVE`, `TA_IN_NEGATIVE`, `TA_IN_ZERO`). (#631)

### Fixed
- (#588) VORTEX and ULTOSC no longer go negative after a bar far larger than its neighbours. Thanks @kevinlincg !

Also thanks to: @jjohnnystwsss (#612), @AskXD (#659), @omarelshamy25x (#658) and @nagibatorz (#603).

## [0.8.3] 2026-10-25
### Added
- Rust: the `ta-lib` crate is on crates.io (`cargo add ta-lib`) (#179)
- `find_package(ta-lib CONFIG)` now works against a CMake install and provides the `ta-lib::ta-lib`
  target. An autotools install still provides `ta-lib.pc` only. (#422)
- Display shift: `TA_<NAME>_DisplayShift` and `TA_GetDisplayShift` tell a charting app how many bars
  ahead of or behind its own bar to draw an output (e.g. DPO). Output values are not shifted. (#489)
- `TA_GetRuntimeInfo` reports which optional code path the library is using, e.g. whether
  the macOS vForce path below is active. (#527)
- Auto-Stabilization: pass `TA_UNSTABLE_AUTO_PREC_4` (or `TA_UNSTABLE_AUTO_PREC_8`) to `TA_SetUnstablePeriod`
  and each function discards its leading output until its first 4 (or 8) significant digits no longer
  depend on where the data starts. See https://ta-lib.org/api/unstable-period/ (#492)
- New TA Functions:
  - ALMA: Arnaud Legoux Moving Average, a Gaussian-weighted window with adjustable peak (#475)
  - ASI: Wilder Accumulative Swing Index, the running total of SI (#451)
  - BBW: Bollinger BandWidth, band spread as a percentage of the middle band (#447)
  - CG: Center of Gravity Oscillator, Ehlers' balance point of the window (#450)
  - CHOP: Choppiness Index (#469)
  - CHOPTR: Choppiness Index - True-Range Variant (#469)
  - CKSP: Chande Kroll Stop, ATR-offset extremes taken over a second window (#477)
  - CRSI: Connors RSI (#431)
  - CTI: Correlation Trend Indicator (#430)
  - DOSC: Derivative Oscillator, Constance Brown's smoothed RSI minus its SMA (#479)
  - EMV: Arms Ease of Movement, midpoint move per unit of volume-to-range (#465)
  - FISHER: Ehlers' Fisher Transform (#485)
  - FRAMA: Fractal Adaptive Moving Average, Ehlers' adaptive EMA (#464)
  - IBS: Internal Bar Strength, where the close sits inside its own bar range (#468)
  - ICHIMOKU: Ichimoku Kinko Hyo: Tenkan-sen, Kijun-sen and the two Senkou spans (#490)
  - KST: Know Sure Thing (#472)
  - KSTEXT: Know Sure Thing with selectable MA types (#491)
  - KURTOSIS: Rolling Excess Kurtosis (#433)
  - KVO: Klinger Volume Oscillator (#484)
  - MCGD: McGinley Dynamic, a moving average adapting to price-to-line ratio (#471)
  - MEDIAN: Rolling Median (#432)
  - PERCENTB: Bollinger Bands %B, where the input sits relative to the bands (#449)
  - PSO: Premier Stochastic Oscillator, Leibfarth's Fast %K squashed into -1 to +1 (#473)
  - ROGERSSATCHELL: Rogers-Satchell Volatility (#483)
  - RVIR: Relative Volatility Index, 1995 refined form (#416)
  - SI: Wilder Swing Index, each bar rated against the one before (#451)
  - SQZMOM: Squeeze Momentum and Level, how the Bollinger Bands sit inside three Keltner Channels (#488)
  - STC: Schaff Trend Cycle, a MACD line run twice through a stochastic (#478)
  - SWAK_2PHP: Swiss Army Knife -  Ehlers' Two-Pole High-Pass Filter (#486)
  - SWAK_BP: Swiss Army Knife - Ehlers' Band-Pass Filter (#486)
  - SWAK_BUTTER: Swiss Army Knife - Ehlers' Butterworth Filter (#486)
  - SWAK_GAUSS: Swiss Army Knife - Ehlers' Gaussian Filter (#486)
  - SWAK_HP: Swiss Army Knife - Ehlers' High-Pass Filter (#486)
  - VIDYA: Variable Index Dynamic Average, Chande's EMA scaled by the CMO (#474)
  - WAVETREND: WaveTrend Oscillator (#476)
  - ZIGZAG: Zig Zag, swing line with pivot price, leg direction and pivot bar (#487)
- New MAType (for MA, BBANDS, STOCH etc...):
  - TA_MAType_VIDYA (#474)
  - TA_MAType_ALMA (#475)

### Faster
- Up to 2.7x: CMO, PLUS_DM, MINUS_DM, PLUS_DI, MINUS_DI, DX, ADX and ADXR (#411)
- Up to 17x: PERCENTILE, about 2x at the default period, more on long windows and on a trending series (#435)
- ~1.4x to 6.4x: IMI, more when up and down bars alternate unpredictably (#440)
- ~1.3x to 10x: MAVP stream updates over SMA, WMA, TRIMA, KAMA, HMA and ZLEMA, more the wider
  the period band. Their memory no longer grows with the square of `optInMaxPeriod`: at 2 to
  10000, SMA holds 1.4 MB instead of 400 MB. (#445)

### Changed
- (#411) CMO, PLUS_DM, MINUS_DM, PLUS_DI, MINUS_DI, DX, ADX and ADXR optimization with some
  floating-point re-ordering. At the default period, values move by at most about 1e-13 on
  the 0-100 scale (a few 1e-15 relative for the DMs).
- (#480) RSI answers the neutral 50, instead of 0, in the rare case where the input has not changed since the first bar.
- PERCENTILE's default period is now 100, up from 30: at 30 bars the 95th percentile is the
  second-largest value. Pass the period explicitly to keep the old output.
- PERCENTILE and PERCENTRANK accept periods up to 10000, down from 100000. A longer period is now rejected (and would be useless and a performance drag).
- MAVP accepts periods up to 10000, down from 100000. Also for practical purposes.
- macOS on Apple Silicon: batch SIN, COS, TAN, ASIN, ACOS, ATAN, SINH, COSH, TANH, EXP, LN
  and LOG10 use Apple's vForce. Results may differ from other platforms, and from streaming,
  in the last bits (below 1e-9). (#521)
- The i386 `.deb` now uses SSE2 instead of x87, so its values match the other packages. It
  needs an SSE2 CPU. (#443)
- Java: `FuncUnstId.COUNT` is no longer public. javac copied its value into every caller, so
  a table sized by it went stale after a jar upgrade. Iterate `FuncUnstId.values()`, skipping
  `ALL`, instead. (#444)
- C: the index ceiling is now `TA_INDEX_MAX`, named like `TA_REAL_MAX` and `TA_INTEGER_MAX`.
  The old name still works. (#448)
- Java: `Core.MAX_INDEX` is renamed `Core.INDEX_MAX`. (#448)

### Fixed
- (#454) PPO and PVO with `optInMAType` SMA, WMA, TRIMA or HMA return their documented 0 once
  the slow window holds only zero bars after fractional values (not a common case).
- CMake on Windows no longer stops at configure when the `Platform` environment variable (set by vcvarsall) is missing or holds another value.

## [0.8.1] 2026-09-12
### Added
- New Streaming API. See https://ta-lib.org/api/stream/
- (#81) Microsoft VCPKG support. Thanks @greenTableWork !
- (#78) CMake can now opt out of building the static or the shared library (both built by default). Thanks @BwL1289 !
- (#75) More docs for DEMA, TEMA, T3, MFI, ULTOSC, KAMA and TRIX. Thanks @nehemiah888 !
- New TA Functions:
  - AC: Accelerator/Decelerator Oscillator (#228)
  - ADR: Average Day Range, the mean of the last n bar ranges (#367)
  - AO: Awesome Oscillator (#227)
  - CMF: Chaikin Money Flow (#134)
  - CMOU: Chande Momentum Oscillator, Unsmoothed (#124)
  - CVI: Chaikin's Volatility (#358)
  - COPPOCK: Coppock Curve (#362)
  - CUMSUM: Cumulative Sum (#372)
  - DONCHIAN: Donchian Channels (#342)
  - DPO: Detrended Price Oscillator (#363)
  - ER: Kaufman Efficiency Ratio (#350)
  - ERI: Elder Ray Index, Bull Power / Bear Power (#361)
  - EFI: Elder's Force Index (#206)
  - FOSC: Forecast Oscillator (#345)
  - FRACTAL: Williams Fractal (#371)
  - HA: Heikin-Ashi Candles, an OHLC-to-OHLC smoothing transform (#373)
  - HMA: Hull Moving Average (#139)
  - KC: Keltner Channels (#273)
  - KDJ: KDJ Stochastic (#365)
  - MARKETFI: Market Facilitation Index (#230)
  - MASSI: Mass Index (#359)
  - NVI: Negative Volume Index (#126)
  - PERCENTILE: Percentile, statistic of the trailing window (#368)
  - PERCENTRANK: Percent Rank, share of the previous window a value ranks above (#369)
  - PVI: Positive Volume Index (#126)
  - PVO: Percentage Volume Oscillator (#119)
  - PVT: Price Volume Trend (#364)
  - QSTICK: Qstick, from Tushar Chande and Stanley Kroll (#226)
  - RMA: Wilder's Smoothed Moving Average (#348)
  - RVI: Relative Volatility Index (#366)
  - RVOL: Relative Volume (#370)
  - SMI: Stochastic Momentum Index (#238)
  - SUPERTREND: SuperTrend, an ATR-scaled trailing band with a trend flag (#272)
  - TSI: True Strength Index (#360)
  - VHF: Vertical Horizontal Filter (#346)
  - VORTEX: Vortex Indicator (#349)
  - VWAP: Volume Weighted Average Price (#237)
  - VWMA: Volume Weighted Moving Average (#131)
  - WAD: Williams' Accumulation/Distribution (#200)
  - ZLEMA: Zero-Lag Exponential Moving Average (#347)
- New MAType (for MA, BBANDS, STOCH etc...):
  - TA_MAType_HMA (#139)
  - TA_MAType_DISABLED — no smoothing at any period; output copy the input (#93)
  - TA_MAType_DEFAULT — selects that parameter's documented MA type (#182)
  - TA_MAType_ZLEMA (#347)
  - TA_MAType_RMA (#348)

### Faster
- ~8x: MACD, MACDFIX and MACDEXT (when MA type is EMA).
- ~3x to 7x: DEMA, TEMA and TRIX
- ~2x to 4x: ATR and NATR (#338)
- ~2x: RSI (#410)
- ~2x: ACCBANDS, MFI (#244), SQRT (#192). Thanks @kevinlincg !
- ~1.6x to 15x: MIN, MAX, MINMAX, MIDPOINT, MIDPRICE and WILLR (#147). Thanks @kevinlincg !
- ~40%: ULTOSC (#154). Thanks @dexhunter !
- ~30%: MAVP (#143). Thanks @dexhunter !
- ~27% Apple, ~8% GCC: AROON, AROONOSC and others (#128). Thanks @dexhunter !
- ~20%: VAR, STDDEV, BBANDS

### Changed
- (#133) BBANDS default `optInTimePeriod` changed from 5 to 20, as intended by John Bollinger.
- (#120) PPO and APO now default `optInMAType` to EMA (was SMA), matching Gerald Appel's original PPO/MACD definition. Pass `TA_MAType_SMA` explicitly to keep the previous behavior.
- (#96) Fused multiply-add and other floating-point re-ordering produce minor output differences; an intentional modernization.
- (#338) ATR, NATR smooth the true range with a fused two-coefficient step, thus changing
  the order of operations. Values moved by at most 1.3e-15 from legacy results.
- (#183) EMA now uses a fused multiply-add in its recursion, as the EMA cascades inside
  DEMA, TEMA, TRIX, MACD and MACDFIX already did. Values move by at most 2.8e-16 relative
  from the reference series, and the same shift reaches MA, BBANDS, APO, PPO, PVO, MAVP,
  STOCH, STOCHF and STOCHRSI when the MAtype is EMA.
- (#410) RSI optimization with some floating-point re-ordering. On the 0-100 scale
  values changed by at most 5.7e-14 at the default period, growing slowly with the period
  (7.8e-14 at 100, 5.3e-13 at 20000) and unaffected by the price scale. STOCHRSI inherits
  the change, measured up to 1.1e-11 different than the legacy calculation.
- (#4,#14) API: `TA_FUNC_UNST_MFI` and `TA_FUNC_UNST_IMI` enum constants removed
- (#129) API: `TA_FUNC_UNST_ADXR` and `TA_FUNC_UNST_STOCHRSI` enum constants removed.
- (#180) API: `startIdx` and `endIdx` are now capped at the new `TA_MAX_INDEX` (100,000,000);
  above it a call returns `TA_OUT_OF_RANGE_START_INDEX` / `TA_OUT_OF_RANGE_END_INDEX`.
 - (#144) API: `TA_FUNC_UNST_NONE` enum constant removed. It could not be passed in
  (it is rejected) and was never returned, so it had no use in the public API.
- (#122) Removed the `ide/` directory (Visual Studio/Xcode/MSVC project files). Use autotools, CMake and vcpkg instead.
- (#386) API: the shared library's SONAME is now `libta-lib.so.1`. The two build systems
  previously disagreed — autotools produced `libta-lib.so.0`, CMake `libta-lib.so.0.8.1` —
  so a binary built against one could not load the other. Both now derive it from a single
  `TALIB_LIBRARY_VERSION` in `configure.ac`, and it changes only when the ABI does, not
  every release. Binaries linked against the old names must be relinked; they will fail to
  load rather than silently misreading `TA_FuncInfo`.
- (#77) CMake shared library now links libm directly, so it declares its own math-library dependency instead of relying on the consuming program to provide it. Thanks @BwL1289 !

### Removed
- (#400) API: the shared library now exports only what the installed headers declare — 2,452
  symbols instead of 3,968. The 1,516 removed were internals no header ever mentioned.
- (#386) API: `TA_FuncInfo.camelCaseName`. Code that reads it no longer compiles. Code that reads
  any field after it — `flags`, `nbInput`, `nbOptInput`, `nbOutput`, `handle` — must be rebuilt:
  the struct is 8 bytes smaller and every one of those fields moves.
- (#388) API: the MetaStock variant when the MAType is EMA, DEMA or TEMA is removed. Default behavior is unchanged. `TA_SetCompatibility()` and `TA_GetCompatibility()` remain, so existing sources still compile and link, but the setter now does nothing and the getter always answers `TA_COMPATIBILITY_DEFAULT`. Moving forward TA-Lib no longer supports "Compatibility Settings".

### Fixed
- (#385, #390) On divide by zero, KAMA could return `-Inf`, after which every remaining bar of the call was NaN, and could return values outside the range of the prices it was smoothing. Output is now always a valid number.
- (#130) In-place calls (same buffer as input and output) returned wrong values for STOCH, STOCHF and MAVP. Regular (separate-buffer) calls were always correct.
- (#118,#242) VAR, CORREL, STDDEV and BBANDS more precise and faster.
- (#33) Float overflow in the single-precision (`TA_S_*`) functions. Thanks @iglesias !
- (#64) Website docs mixing up CDL3LINESTRIKE with CDL3OUTSIDE's description. Thanks @mw66 !
- (#7) CCI returned a spurious value when all prices over the period were identical; Thanks @trufanov-nok for identifying and resolving this!
- (#57) Missing TA_GetVersionString function in Windows DLL. Thanks @Youngv !
- (#98) TRIX and NATR returned wrong values when startIdx > lookback. NATR additionally left output slots unwritten for any bar with a zero close.
- (#98) A non-zero unstable period settings changed IMI's summation window. Fine with default settings.
- (#107) MFI and STOCHRSI could return a wrong value when floating-point rounding left a near-zero result that was then compared exactly against zero. Thanks @Caleblgx, @trufanov-nok and @mrjbq7 !
- (#4,#14) MFI and IMI are no longer flagged as having an unstable period. Thanks @mw66 and @wony-zheng !
- (#99) BBANDS with `TA_MAType_MAMA` and a period >= 34 returned a misaligned middle band.
- (#102) Fixed ULTOSC and CDL3INSIDE performance (regression only in 0.7.1)
- (#112) IMI returned NaN on an all-flat window (every bar `close == open`); now returns 50.0.
- (#202) VAR no longer returns a tiny negative variance on a flat stretch, where the calculation cancels to either side of zero; it now returns 0.0 instead.
- (#243) STDDEV and BBANDS returned exactly 0 for a standard deviation that was small but non-zero. In rare cases, was making the bands "collapse" on the middle line.
- (#244) MFI returned 0 instead of the index whenever the window summed to less than 1.0. Also, no longer returns values slightly outside 0-100 (clamps the epsilon errors).
- (#253) Fix many TA_IS_ZERO vs TA_IS_ZERO_SCALED choices. Numerically better for edge cases, like very small inputs (<10e-8) or mostly flat input prices.
- (#390) STOCH and STOCHF returned `inf` or `NaN` while reporting success, for prices near the bottom of the double range. A close sitting on the window high now comes out as exactly 100.
- (#395) On extreme inputs, CCI could return `+/-Inf`, CORREL a `NaN` or a perfect +/-1 correlation from a window that had none, and WILLR a value outside its documented [-100, 0] range. CCI and CORREL now answer such a window with 0, and WILLR is always in range, with a close on the period low coming out as exactly -100.

## [0.7.1] 2026-07-03
### Added
- (#79) TA-Lib is now available as a GitHub Action: [setup-ta-lib](https://github.com/TA-Lib/setup-ta-lib). Thanks @mrjbq7 !
- (#86) Conan package manager support. Thanks @CaptainTrunky !

### Welcome new wrappers
- Go: [ta-lib-cgo](https://github.com/TA-Lib/ta-lib-cgo). Thanks @bradleypeabody !
- PHP: [ext-ta-lib](https://github.com/TA-Lib/ext-ta-lib). Thanks @rernesto !
- PostgreSQL: [ta_pg](https://github.com/TA-Lib/ta_pg). Thanks @tuxmonteiro !
- R: [ta-lib-R](https://github.com/serkor1/ta-lib-R). Thanks @serkor1 !
- Ruby: [ta-lib-ruby](https://github.com/TA-Lib/ta-lib-ruby). Thanks @Youngv !
- Zig: [ta-lib-zig](https://github.com/TA-Lib/ta-lib-zig). Thanks @mrjbq7 !

### Changed
- Major simplification of how TA functions are written and generated: the new ta_codegen (Rust) replaces the outdated gen_code — a big win for maintainability and the coming Rust-native release. Thanks @chadfurman !
- The `TA_FUNC_NO_RANGE_CHECK` compile flag is gone: parameter validation is always on in the public functions. Callers that used the flag for speed should call the new exported `TA_*_Unguarded` variants instead (no validation, same results for valid inputs).
- Algo Optimization: MIDPOINT and MIDPRICE now cache the rolling min/max instead of rescanning the window each bar, reducing typical cost from O(n*period) toward O(n) (largest gains at bigger periods).
- Removed outdated ta-lib/make directory. Use CMake and Autotools instead.
- (#70) Documentation index updates. Thanks @kennethjor !

### Fixed
- (#48, #59) Fixed period=1 handling. MACD/MACDFIX with `signalPeriod=1`, TRIX and ULTOSC with period 1 used to produce misaligned output. A period of 1 now consistently means "no smoothing": SMA, EMA, WMA, DEMA, TEMA, TRIMA, KAMA, T3 and MAVP accept a minimum period of 1 and return the input unchanged, MACD-family signal lines with `signalPeriod=1` equal the MACD line (histogram). A new `PERIOD1/BOUNDARY` regression-test group pins all of this, for every backend. Thanks @trufanov-nok for the original analysis and fix in ta-lib-rt!
- (#62) Fixed an out-of-bounds access in the regression test tooling. Thanks @Lqingyu !
- (#68) Corrected a spelling error in the TA_LIB_NOT_INITIALIZE return-code message. Thanks @alteholz !
- (#88) HT_TRENDLINE: removed an internal buffer that was written on every bar but never read (small speed-up, no output change). Thanks to Jake Arkinstall (from SourceForge) and @731315163 !

## [0.6.4] 2025-01-11
### Fixed
- (#54): Fix gen_code compilation on Windows
- RPM packaging: Fix ta-lib.spec.in with Github URL instead of sourceforge


## [0.6.3] 2025-01-06
### Fixed
- (#52) Add missing export to import lib for Windows DLL.


## [0.6.2] 2024-12-26
### Added
- Windows - New 32 bits zip and msi packages.

### Fixed
- (#51) Allow for Debian 11 and Ubuntu 22.04 LTS support with lower version of CMake
- (#43) Windows - Fix 64 bits DLL install location to C:\Program Files\TA-Lib
- x86 Debian package renamed to i386 (as per Debian convention)


## [0.6.1] 2024-12-23
### Added
- Packaging automation for various platforms, notably Windows 64 bits.

### Fixed
- Autotools and CMakeLists.txt have been modernized.
- Fix for very small inputs to TA functions (floating point epsilon problem).

### Changed

- Static/Shared lib file names uses hyphen instead of underscore. This was needed for some package naming convention.
  In other word, look for "ta-lib" instead of "ta_lib".

  Example: when linking you now specify "-lta-lib" instead of "-lta_lib".

- C/C++ headers are now under a "ta-lib" subdirectory. You may have to change your code accordingly.

  Best way to handle this is to add the headers path to your compiler (e.g. `-I/usr/local/include/ta-lib` for gcc).

  Alternatively, you can modify your code to `#include <ta-lib/ta_libc.h>` instead of `#include <ta_libc.h>`

  This change is for namespace best-practice for when TA-Lib is installed at the system level.

- Moving forward, autotools and CMake are the only two supported build systems. Consequently:
    - All xcode/Visual Studio projects (.sln) are not maintained anymore.
    - There is no "cdd", "cdr" etc... library variants anymore. This is an outdated way of doing.
    - The ide/ and make/ directories from 0.4.0 have been removed.

  Recommendation: VSCode+CMake works consistently on most platforms.

- TA_GetVersionBuild() is deprecated. Use TA_GetVersionPatch() instead.

