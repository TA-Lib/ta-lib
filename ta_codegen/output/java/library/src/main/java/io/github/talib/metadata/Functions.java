/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* GENERATED FILE — do not edit. Produced by ta_codegen
 * (generator/src/backends/java_metadata.rs) from ta_codegen/input/.
 * MF,CC
 */

package io.github.talib.metadata;

import io.github.talib.FuncUnstId;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * The catalogue of every TA-Lib indicator, for applications that pick a
 * function at run time — a charting UI enumerating indicators, a backtester
 * with user-selectable studies, a parameter sweep.
 *
 * <p>Generated from the same definitions as the indicators themselves, so it
 * cannot drift from them. Immutable and safe to use from any thread.
 *
 * <pre>{@code
 * for (FuncInfo f : Functions.all()) {
 *     System.out.println(f.name() + " — " + f.hint());
 * }
 * }</pre>
 *
 * <p>Scope is the double-precision batch API — the same surface C's
 * {@code ta_abstract} and Rust's {@code abstract_api} describe. Streaming
 * handles and {@code float[]} overloads are not catalogued.
 */
public final class Functions {

    private Functions() { }

   private static final Map<String, String> ATTRIBUTES = Map.ofEntries(
      Map.entry("ADX", "{\"outputs\":{\"outReal\":{\"levels\":[25]}}}"),
      Map.entry("ADXR", "{\"outputs\":{\"outReal\":{\"levels\":[25]}}}"),
      Map.entry("AROON", "{\"outputs\":{\"outAroonUp\":{\"levels\":[30,70]}}}"),
      Map.entry("CCI", "{\"outputs\":{\"outReal\":{\"levels\":[-100,100]}}}"),
      Map.entry("CHOP", "{\"outputs\":{\"outReal\":{\"levels\":[38.2,61.8]}}}"),
      Map.entry("CMO", "{\"outputs\":{\"outReal\":{\"levels\":[-50,50]}}}"),
      Map.entry("CRSI", "{\"outputs\":{\"outReal\":{\"levels\":[10,90]}}}"),
      Map.entry("DMI", "{\"outputs\":{\"outADX\":{\"levels\":[25]}}}"),
      Map.entry("IBS", "{\"outputs\":{\"outReal\":{\"levels\":[0.2,0.8]}}}"),
      Map.entry("IMI", "{\"outputs\":{\"outReal\":{\"levels\":[30,70]}}}"),
      Map.entry("KDJ", "{\"outputs\":{\"outK\":{\"levels\":[20,80]}}}"),
      Map.entry("LRSI", "{\"outputs\":{\"outReal\":{\"levels\":[0.2,0.8]}}}"),
      Map.entry("MACDV", "{\"outputs\":{\"outMACDV\":{\"levels\":[-150,-50,50,150]}}}"),
      Map.entry("MASSI", "{\"outputs\":{\"outReal\":{\"levels\":[26.5,27]}}}"),
      Map.entry("MFI", "{\"outputs\":{\"outReal\":{\"levels\":[20,80]}}}"),
      Map.entry("PERCENTB", "{\"outputs\":{\"outReal\":{\"levels\":[0,1]}}}"),
      Map.entry("PSO", "{\"outputs\":{\"outReal\":{\"levels\":[-0.9,-0.2,0.2,0.9]}}}"),
      Map.entry("PSY", "{\"outputs\":{\"outReal\":{\"levels\":[25,75]}}}"),
      Map.entry("RSI", "{\"outputs\":{\"outReal\":{\"levels\":[30,70]}}}"),
      Map.entry("SMI", "{\"outputs\":{\"outSMI\":{\"levels\":[-40,40]}}}"),
      Map.entry("STC", "{\"outputs\":{\"outReal\":{\"levels\":[25,75]}}}"),
      Map.entry("STOCH", "{\"outputs\":{\"outSlowK\":{\"levels\":[20,80]}}}"),
      Map.entry("STOCHF", "{\"outputs\":{\"outFastK\":{\"levels\":[20,80]}}}"),
      Map.entry("STOCHRSI", "{\"outputs\":{\"outFastK\":{\"levels\":[20,80]}}}"),
      Map.entry("ULTOSC", "{\"outputs\":{\"outReal\":{\"levels\":[30,70]}}}"),
      Map.entry("WAVETREND", "{\"outputs\":{\"outWT1\":{\"levels\":[-60,-53,53,60]}}}"),
      Map.entry("WILLR", "{\"outputs\":{\"outReal\":{\"levels\":[-80,-20]}}}"),
      Map.entry("ZSCORE", "{\"outputs\":{\"outReal\":{\"levels\":[-2,2]}}}")
   );

   private static final Map<String, Integer> CANDLE_SETTINGS = Map.ofEntries(
      Map.entry("CDL2CROWS", 0x00000001),
      Map.entry("CDL3BLACKCROWS", 0x00000080),
      Map.entry("CDL3INSIDE", 0x00000005),
      Map.entry("CDL3LINESTRIKE", 0x00000100),
      Map.entry("CDL3STARSINSOUTH", 0x00000095),
      Map.entry("CDL3WHITESOLDIERS", 0x00000384),
      Map.entry("CDLABANDONEDBABY", 0x0000000D),
      Map.entry("CDLADVANCEBLOCK", 0x00000351),
      Map.entry("CDLBELTHOLD", 0x00000081),
      Map.entry("CDLBREAKAWAY", 0x00000001),
      Map.entry("CDLCLOSINGMARUBOZU", 0x00000081),
      Map.entry("CDLCONCEALBABYSWALL", 0x00000080),
      Map.entry("CDLCOUNTERATTACK", 0x00000401),
      Map.entry("CDLDARKCLOUDCOVER", 0x00000001),
      Map.entry("CDLDOJI", 0x00000008),
      Map.entry("CDLDOJISTAR", 0x00000009),
      Map.entry("CDLDRAGONFLYDOJI", 0x00000088),
      Map.entry("CDLEVENINGDOJISTAR", 0x0000000D),
      Map.entry("CDLEVENINGSTAR", 0x00000005),
      Map.entry("CDLGAPSIDESIDEWHITE", 0x00000500),
      Map.entry("CDLGRAVESTONEDOJI", 0x00000088),
      Map.entry("CDLHAMMER", 0x00000194),
      Map.entry("CDLHANGINGMAN", 0x00000194),
      Map.entry("CDLHARAMI", 0x00000005),
      Map.entry("CDLHARAMICROSS", 0x00000009),
      Map.entry("CDLHIGHWAVE", 0x00000024),
      Map.entry("CDLHIKKAKEMOD", 0x00000100),
      Map.entry("CDLHOMINGPIGEON", 0x00000005),
      Map.entry("CDLIDENTICAL3CROWS", 0x00000480),
      Map.entry("CDLINNECK", 0x00000401),
      Map.entry("CDLINVERTEDHAMMER", 0x00000094),
      Map.entry("CDLKICKING", 0x00000081),
      Map.entry("CDLKICKINGBYLENGTH", 0x00000081),
      Map.entry("CDLLADDERBOTTOM", 0x00000080),
      Map.entry("CDLLONGLEGGEDDOJI", 0x00000018),
      Map.entry("CDLLONGLINE", 0x00000041),
      Map.entry("CDLMARUBOZU", 0x00000081),
      Map.entry("CDLMATCHINGLOW", 0x00000400),
      Map.entry("CDLMATHOLD", 0x00000005),
      Map.entry("CDLMORNINGDOJISTAR", 0x0000000D),
      Map.entry("CDLMORNINGSTAR", 0x00000005),
      Map.entry("CDLONNECK", 0x00000401),
      Map.entry("CDLPIERCING", 0x00000001),
      Map.entry("CDLRICKSHAWMAN", 0x00000118),
      Map.entry("CDLRISEFALL3METHODS", 0x00000005),
      Map.entry("CDLSEPARATINGLINES", 0x00000481),
      Map.entry("CDLSHOOTINGSTAR", 0x00000094),
      Map.entry("CDLSHORTLINE", 0x00000044),
      Map.entry("CDLSPINNINGTOP", 0x00000004),
      Map.entry("CDLSTALLEDPATTERN", 0x00000185),
      Map.entry("CDLSTICKSANDWICH", 0x00000400),
      Map.entry("CDLTAKURI", 0x000000A8),
      Map.entry("CDLTASUKIGAP", 0x00000100),
      Map.entry("CDLTHRUSTING", 0x00000401),
      Map.entry("CDLTRISTAR", 0x00000008),
      Map.entry("CDLUNIQUE3RIVER", 0x00000005),
      Map.entry("CDLUPSIDEGAP2CROWS", 0x00000005)
   );

   private static final Map<String, FuncUnstId> UNSTABLE = Map.ofEntries(
      Map.entry("ADX", FuncUnstId.ADX),
      Map.entry("ATR", FuncUnstId.ATR),
      Map.entry("CMO", FuncUnstId.CMO),
      Map.entry("DX", FuncUnstId.DX),
      Map.entry("EMA", FuncUnstId.EMA),
      Map.entry("FISHER", FuncUnstId.FISHER),
      Map.entry("FRAMA", FuncUnstId.FRAMA),
      Map.entry("HA", FuncUnstId.HA),
      Map.entry("HT_DCPERIOD", FuncUnstId.HT_DCPERIOD),
      Map.entry("HT_DCPHASE", FuncUnstId.HT_DCPHASE),
      Map.entry("HT_PHASOR", FuncUnstId.HT_PHASOR),
      Map.entry("HT_SINE", FuncUnstId.HT_SINE),
      Map.entry("HT_TRENDLINE", FuncUnstId.HT_TRENDLINE),
      Map.entry("HT_TRENDMODE", FuncUnstId.HT_TRENDMODE),
      Map.entry("KAMA", FuncUnstId.KAMA),
      Map.entry("LRSI", FuncUnstId.LRSI),
      Map.entry("MAMA", FuncUnstId.MAMA),
      Map.entry("MCGD", FuncUnstId.MCGD),
      Map.entry("MINUS_DI", FuncUnstId.MINUS_DI),
      Map.entry("MINUS_DM", FuncUnstId.MINUS_DM),
      Map.entry("NATR", FuncUnstId.NATR),
      Map.entry("PLUS_DI", FuncUnstId.PLUS_DI),
      Map.entry("PLUS_DM", FuncUnstId.PLUS_DM),
      Map.entry("RMA", FuncUnstId.RMA),
      Map.entry("ROOFING", FuncUnstId.ROOFING),
      Map.entry("RSI", FuncUnstId.RSI),
      Map.entry("RVI", FuncUnstId.RVI),
      Map.entry("SSF", FuncUnstId.SSF),
      Map.entry("STC", FuncUnstId.STC),
      Map.entry("SWAK_2PHP", FuncUnstId.SWAK_2PHP),
      Map.entry("SWAK_BP", FuncUnstId.SWAK_BP),
      Map.entry("SWAK_BUTTER", FuncUnstId.SWAK_BUTTER),
      Map.entry("SWAK_GAUSS", FuncUnstId.SWAK_GAUSS),
      Map.entry("SWAK_HP", FuncUnstId.SWAK_HP),
      Map.entry("T3", FuncUnstId.T3),
      Map.entry("UNIOSC", FuncUnstId.UNIOSC),
      Map.entry("USF", FuncUnstId.USF),
      Map.entry("VIDYA", FuncUnstId.VIDYA)
   );

   private static final Map<String, FuncInfo> BY_NAME = build();

   static String attributesOf(String name) {
      return name == null ? "{}" : ATTRIBUTES.getOrDefault(name, "{}");
   }

   static int candleSettingsOf(String name) {
      return name == null ? 0 : CANDLE_SETTINGS.getOrDefault(name, 0);
   }

   static FuncUnstId unstableIdOf(String name) {
      return name == null ? null : UNSTABLE.get(name);
   }

   /** Every function, in canonical name order. */
   public static List<FuncInfo> all() {
      return List.copyOf(BY_NAME.values());
   }

   /**
    * One function by name, matched case-insensitively, e.g. {@code "SMA"},
    * {@code "sma"} or {@code "Sma"}. The metadata itself always reports the
    * canonical upper-case spelling regardless of the case looked up.
    *
    * @param name the function's name, in any ASCII casing
    * @return the metadata, or {@code null} if no such function exists
    */
   public static FuncInfo byName(String name) {
      return name == null ? null : BY_NAME.get(asciiUpper(name));
   }

   /**
    * Upper-cases the ASCII letters of {@code s} and nothing else.
    *
    * <p>Not {@code String.toUpperCase}, with or without a {@code Locale}. The
    * platform default has the Turkish-{@code i} bug in the narrowing
    * direction; {@link Locale#ROOT} has it in the widening one, mapping the
    * dotless {@code '\u0131'} onto {@code 'I'} and the long {@code 's'}
    * ({@code '\u017F'}) onto {@code 'S'}, so {@code "s\u0131n"} would resolve
    * to SIN and {@code "\u017Fma"} to SMA. Function names are invariant ASCII,
    * so the fold that matches them is invariant ASCII too.
    *
    * <p>Returns {@code s} itself when it holds no lower-case ASCII letter,
    * which is every call that already passes a canonical name.
    */
   private static String asciiUpper(String s) {
      char[] out = null;
      for (int i = 0; i < s.length(); i++) {
         char c = s.charAt(i);
         if (c >= 'a' && c <= 'z') {
            if (out == null) {
               out = s.toCharArray();
            }
            out[i] = (char) (c - ('a' - 'A'));
         }
      }
      return out == null ? s : new String(out);
   }

   /** Every group name, alphabetically. */
   public static List<String> groups() {
      return GROUPS;
   }

   private static final List<String> GROUPS = List.of("Cycle Indicators", "Math Operators", "Math Transform", "Momentum Indicators", "Overlap Studies", "Pattern Recognition", "Price Transform", "Statistic Functions", "Volatility Indicators", "Volume Indicators");

   private static Map<String, FuncInfo> build() {
      Map<String, FuncInfo> m = new LinkedHashMap<>();
      put(m, f_AC());
      put(m, f_ACCBANDS());
      put(m, f_ACOS());
      put(m, f_AD());
      put(m, f_ADD());
      put(m, f_ADOSC());
      put(m, f_ADR());
      put(m, f_ADX());
      put(m, f_ADXR());
      put(m, f_ALLIGATOR());
      put(m, f_ALMA());
      put(m, f_AO());
      put(m, f_APO());
      put(m, f_AROON());
      put(m, f_AROONOSC());
      put(m, f_ASI());
      put(m, f_ASIN());
      put(m, f_ATAN());
      put(m, f_ATR());
      put(m, f_AVGDEV());
      put(m, f_AVGPRICE());
      put(m, f_BBANDS());
      put(m, f_BBW());
      put(m, f_BETA());
      put(m, f_BOP());
      put(m, f_CCI());
      put(m, f_CDL2CROWS());
      put(m, f_CDL3BLACKCROWS());
      put(m, f_CDL3INSIDE());
      put(m, f_CDL3LINESTRIKE());
      put(m, f_CDL3OUTSIDE());
      put(m, f_CDL3STARSINSOUTH());
      put(m, f_CDL3WHITESOLDIERS());
      put(m, f_CDLABANDONEDBABY());
      put(m, f_CDLADVANCEBLOCK());
      put(m, f_CDLBELTHOLD());
      put(m, f_CDLBREAKAWAY());
      put(m, f_CDLCLOSINGMARUBOZU());
      put(m, f_CDLCONCEALBABYSWALL());
      put(m, f_CDLCOUNTERATTACK());
      put(m, f_CDLDARKCLOUDCOVER());
      put(m, f_CDLDOJI());
      put(m, f_CDLDOJISTAR());
      put(m, f_CDLDRAGONFLYDOJI());
      put(m, f_CDLENGULFING());
      put(m, f_CDLEVENINGDOJISTAR());
      put(m, f_CDLEVENINGSTAR());
      put(m, f_CDLGAPSIDESIDEWHITE());
      put(m, f_CDLGRAVESTONEDOJI());
      put(m, f_CDLHAMMER());
      put(m, f_CDLHANGINGMAN());
      put(m, f_CDLHARAMI());
      put(m, f_CDLHARAMICROSS());
      put(m, f_CDLHIGHWAVE());
      put(m, f_CDLHIKKAKE());
      put(m, f_CDLHIKKAKEMOD());
      put(m, f_CDLHOMINGPIGEON());
      put(m, f_CDLIDENTICAL3CROWS());
      put(m, f_CDLINNECK());
      put(m, f_CDLINVERTEDHAMMER());
      put(m, f_CDLKICKING());
      put(m, f_CDLKICKINGBYLENGTH());
      put(m, f_CDLLADDERBOTTOM());
      put(m, f_CDLLONGLEGGEDDOJI());
      put(m, f_CDLLONGLINE());
      put(m, f_CDLMARUBOZU());
      put(m, f_CDLMATCHINGLOW());
      put(m, f_CDLMATHOLD());
      put(m, f_CDLMORNINGDOJISTAR());
      put(m, f_CDLMORNINGSTAR());
      put(m, f_CDLONNECK());
      put(m, f_CDLPIERCING());
      put(m, f_CDLRICKSHAWMAN());
      put(m, f_CDLRISEFALL3METHODS());
      put(m, f_CDLSEPARATINGLINES());
      put(m, f_CDLSHOOTINGSTAR());
      put(m, f_CDLSHORTLINE());
      put(m, f_CDLSPINNINGTOP());
      put(m, f_CDLSTALLEDPATTERN());
      put(m, f_CDLSTICKSANDWICH());
      put(m, f_CDLTAKURI());
      put(m, f_CDLTASUKIGAP());
      put(m, f_CDLTHRUSTING());
      put(m, f_CDLTRISTAR());
      put(m, f_CDLUNIQUE3RIVER());
      put(m, f_CDLUPSIDEGAP2CROWS());
      put(m, f_CDLXSIDEGAP3METHODS());
      put(m, f_CE());
      put(m, f_CEIL());
      put(m, f_CG());
      put(m, f_CHOP());
      put(m, f_CHOPTR());
      put(m, f_CKSP());
      put(m, f_CMF());
      put(m, f_CMO());
      put(m, f_CMOU());
      put(m, f_COPPOCK());
      put(m, f_CORREL());
      put(m, f_COS());
      put(m, f_COSH());
      put(m, f_CPR());
      put(m, f_CRSI());
      put(m, f_CTI());
      put(m, f_CUMSUM());
      put(m, f_CVI());
      put(m, f_DEMA());
      put(m, f_DISPARITY());
      put(m, f_DIV());
      put(m, f_DMI());
      put(m, f_DONCHIAN());
      put(m, f_DOSC());
      put(m, f_DPO());
      put(m, f_DX());
      put(m, f_EFI());
      put(m, f_EMA());
      put(m, f_EMV());
      put(m, f_ER());
      put(m, f_ERI());
      put(m, f_EXP());
      put(m, f_FISHER());
      put(m, f_FLOOR());
      put(m, f_FOSC());
      put(m, f_FRACTAL());
      put(m, f_FRAMA());
      put(m, f_GATOR());
      put(m, f_HA());
      put(m, f_HMA());
      put(m, f_HT_DCPERIOD());
      put(m, f_HT_DCPHASE());
      put(m, f_HT_PHASOR());
      put(m, f_HT_SINE());
      put(m, f_HT_TRENDLINE());
      put(m, f_HT_TRENDMODE());
      put(m, f_HV());
      put(m, f_IBS());
      put(m, f_ICHIMOKU());
      put(m, f_IMI());
      put(m, f_KAMA());
      put(m, f_KC());
      put(m, f_KDJ());
      put(m, f_KST());
      put(m, f_KSTEXT());
      put(m, f_KURTOSIS());
      put(m, f_KVO());
      put(m, f_LINEARREG());
      put(m, f_LINEARREG_ANGLE());
      put(m, f_LINEARREG_INTERCEPT());
      put(m, f_LINEARREG_SLOPE());
      put(m, f_LN());
      put(m, f_LOG10());
      put(m, f_LRSI());
      put(m, f_MA());
      put(m, f_MACD());
      put(m, f_MACDEXT());
      put(m, f_MACDFIX());
      put(m, f_MACDV());
      put(m, f_MAENV());
      put(m, f_MAMA());
      put(m, f_MARKETFI());
      put(m, f_MASSI());
      put(m, f_MAVP());
      put(m, f_MAX());
      put(m, f_MAXDD());
      put(m, f_MAXINDEX());
      put(m, f_MCGD());
      put(m, f_MEDIAN());
      put(m, f_MEDPRICE());
      put(m, f_MFI());
      put(m, f_MIDPOINT());
      put(m, f_MIDPRICE());
      put(m, f_MIN());
      put(m, f_MININDEX());
      put(m, f_MINMAX());
      put(m, f_MINMAXINDEX());
      put(m, f_MINUS_DI());
      put(m, f_MINUS_DM());
      put(m, f_MOM());
      put(m, f_MULT());
      put(m, f_NATR());
      put(m, f_NVI());
      put(m, f_OBV());
      put(m, f_PERCENTB());
      put(m, f_PERCENTILE());
      put(m, f_PERCENTRANK());
      put(m, f_PLUS_DI());
      put(m, f_PLUS_DM());
      put(m, f_PPO());
      put(m, f_PSO());
      put(m, f_PSY());
      put(m, f_PVI());
      put(m, f_PVO());
      put(m, f_PVT());
      put(m, f_QSTICK());
      put(m, f_RMA());
      put(m, f_ROC());
      put(m, f_ROCP());
      put(m, f_ROCR());
      put(m, f_ROCR100());
      put(m, f_ROGERSSATCHELL());
      put(m, f_ROOFING());
      put(m, f_RSI());
      put(m, f_RVI());
      put(m, f_RVIR());
      put(m, f_RVOL());
      put(m, f_SAR());
      put(m, f_SAREXT());
      put(m, f_SHARPE());
      put(m, f_SI());
      put(m, f_SIN());
      put(m, f_SINH());
      put(m, f_SINWMA());
      put(m, f_SKEW());
      put(m, f_SMA());
      put(m, f_SMI());
      put(m, f_SORTINO());
      put(m, f_SQRT());
      put(m, f_SQZMOM());
      put(m, f_SSF());
      put(m, f_STC());
      put(m, f_STDDEV());
      put(m, f_STOCH());
      put(m, f_STOCHF());
      put(m, f_STOCHRSI());
      put(m, f_SUB());
      put(m, f_SUM());
      put(m, f_SUPERTREND());
      put(m, f_SWAK_2PHP());
      put(m, f_SWAK_BP());
      put(m, f_SWAK_BUTTER());
      put(m, f_SWAK_GAUSS());
      put(m, f_SWAK_HP());
      put(m, f_SWMA());
      put(m, f_T3());
      put(m, f_TAN());
      put(m, f_TANH());
      put(m, f_TEMA());
      put(m, f_TRANGE());
      put(m, f_TRIMA());
      put(m, f_TRIX());
      put(m, f_TSF());
      put(m, f_TSI());
      put(m, f_TYPPRICE());
      put(m, f_ULCER());
      put(m, f_ULCER_ROLL());
      put(m, f_ULTOSC());
      put(m, f_UNIOSC());
      put(m, f_USF());
      put(m, f_VAR());
      put(m, f_VHF());
      put(m, f_VIDYA());
      put(m, f_VORTEX());
      put(m, f_VWAP());
      put(m, f_VWMA());
      put(m, f_WAD());
      put(m, f_WAVETREND());
      put(m, f_WCLPRICE());
      put(m, f_WILLR());
      put(m, f_WMA());
      put(m, f_ZIGZAG());
      put(m, f_ZLEMA());
      put(m, f_ZSCORE());
      return Collections.unmodifiableMap(m);
   }

   private static void put(Map<String, FuncInfo> m, FuncInfo f) {
      m.put(f.name(), f);
   }

   private static FuncInfo f_AC() {
      return new FuncInfo(
         "AC", "Momentum Indicators", "Accelerator/Decelerator Oscillator", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastPeriod", 0x00000000,
               "Fast Period", "Period of the fast MA", 5.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSlowPeriod", 0x00000000,
               "Slow Period", "Period of the slow MA", 34.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSignalPeriod", 0x00000000,
               "Signal Period", "Smoothing for the signal line (period length)", 5.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000710)
         ));
   }

   private static FuncInfo f_ACCBANDS() {
      return new FuncInfo(
         "ACCBANDS", "Overlap Studies", "Acceleration Bands", 0x03000008,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000050E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 20.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outRealUpperBand", 0x00000800),
            new OutputInfo(OutputType.REAL, "outRealMiddleBand", 0x00000001),
            new OutputInfo(OutputType.REAL, "outRealLowerBand", 0x00001000)
         ));
   }

   private static FuncInfo f_ACOS() {
      return new FuncInfo(
         "ACOS", "Math Transform", "Vector Trigonometric ACos", 0x42000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_AD() {
      return new FuncInfo(
         "AD", "Volume Indicators", "Chaikin A/D Line", 0x22000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLCV", 0x0000071E)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_ADD() {
      return new FuncInfo(
         "ADD", "Math Operators", "Vector Arithmetic Add", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal0", 0x00000700),
            new InputInfo(InputType.REAL, "inReal1", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_ADOSC() {
      return new FuncInfo(
         "ADOSC", "Volume Indicators", "Chaikin A/D Oscillator", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLCV", 0x0000071E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastPeriod", 0x00000000,
               "Fast Period", "Period of the fast MA", 3.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSlowPeriod", 0x00000000,
               "Slow Period", "Period of the slow MA", 10.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_ADR() {
      return new FuncInfo(
         "ADR", "Volatility Indicators", "Average Day Range", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_ADX() {
      return new FuncInfo(
         "ADX", "Momentum Indicators", "Average Directional Movement Index", 0x0A000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_ADXR() {
      return new FuncInfo(
         "ADXR", "Momentum Indicators", "Average Directional Movement Index Rating", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_ALLIGATOR() {
      return new FuncInfo(
         "ALLIGATOR", "Overlap Studies", "Williams Alligator", 0x03000002,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInJawPeriod", 0x00000000,
               "Jaw Period", "Time period for the jaw line", 13.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInJawShift", 0x00000000,
               "Jaw Shift", "Bars ahead the jaw line is drawn", 8.0,
               new OptInputDomain.IntegerRange(0, 100000, 0, 30, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTeethPeriod", 0x00000000,
               "Teeth Period", "Time period for the teeth line", 8.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTeethShift", 0x00000000,
               "Teeth Shift", "Bars ahead the teeth line is drawn", 5.0,
               new OptInputDomain.IntegerRange(0, 100000, 0, 30, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInLipsPeriod", 0x00000000,
               "Lips Period", "Time period for the lips line", 5.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInLipsShift", 0x00000000,
               "Lips Shift", "Bars ahead the lips line is drawn", 3.0,
               new OptInputDomain.IntegerRange(0, 100000, 0, 30, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outJaw", 0x00004001),
            new OutputInfo(OutputType.REAL, "outTeeth", 0x00004001),
            new OutputInfo(OutputType.REAL, "outLips", 0x00004001)
         ));
   }

   private static FuncInfo f_ALMA() {
      return new FuncInfo(
         "ALMA", "Overlap Studies", "Arnaud Legoux Moving Average", 0x03000005,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 9.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInSigma", 0x00000000,
               "Sigma", "Gaussian width divisor", 6.0,
               new OptInputDomain.RealRange(0.01, 3e37, 2, 1.0, 20.0, 0.5)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInOffset", 0x00000000,
               "Offset", "Position of the peak weight", 0.85,
               new OptInputDomain.RealRange(0.0, 1.0, 2, 0.0, 1.0, 0.05))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_AO() {
      return new FuncInfo(
         "AO", "Momentum Indicators", "Awesome Oscillator", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastPeriod", 0x00000000,
               "Fast Period", "Period of the fast MA", 5.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSlowPeriod", 0x00000000,
               "Slow Period", "Period of the slow MA", 34.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000710)
         ));
   }

   private static FuncInfo f_APO() {
      return new FuncInfo(
         "APO", "Momentum Indicators", "Absolute Price Oscillator", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastPeriod", 0x00000000,
               "Fast Period", "Period of the fast MA", 12.0,
               new OptInputDomain.IntegerRange(2, 10000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSlowPeriod", 0x00000000,
               "Slow Period", "Period of the slow MA", 26.0,
               new OptInputDomain.IntegerRange(2, 10000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInMAType", 0x00000000,
               "MA Type", "Type of Moving Average", 1.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF"))))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_AROON() {
      return new FuncInfo(
         "AROON", "Momentum Indicators", "Aroon", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outAroonDown", 0x00000504),
            new OutputInfo(OutputType.REAL, "outAroonUp", 0x00000501)
         ));
   }

   private static FuncInfo f_AROONOSC() {
      return new FuncInfo(
         "AROONOSC", "Momentum Indicators", "Aroon Oscillator", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_ASI() {
      return new FuncInfo(
         "ASI", "Momentum Indicators", "Wilder Accumulative Swing Index", 0x22000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInLimitMove", 0x00000000,
               "Limit Move", "Largest one-bar price move the index is scaled against, in price units", 3.0,
               new OptInputDomain.RealRange(1e-8, 3e37, 4, 0.5, 30.0, 0.5))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_ASIN() {
      return new FuncInfo(
         "ASIN", "Math Transform", "Vector Trigonometric ASin", 0x42000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_ATAN() {
      return new FuncInfo(
         "ATAN", "Math Transform", "Vector Trigonometric ATan", 0x02000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_ATR() {
      return new FuncInfo(
         "ATR", "Volatility Indicators", "Average True Range", 0x0A000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_AVGDEV() {
      return new FuncInfo(
         "AVGDEV", "Price Transform", "Average Deviation", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_AVGPRICE() {
      return new FuncInfo(
         "AVGPRICE", "Price Transform", "Average Price", 0x03000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_BBANDS() {
      return new FuncInfo(
         "BBANDS", "Overlap Studies", "Bollinger Bands", 0x03000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 20.0,
               new OptInputDomain.IntegerRange(2, 10000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInNbDevUp", 0x00000000,
               "Deviations up", "Deviation multiplier for upper band", 2.0,
               new OptInputDomain.RealRange(-3e37, 3e37, 2, -2.0, 2.0, 0.2)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInNbDevDn", 0x00000000,
               "Deviations down", "Deviation multiplier for lower band", 2.0,
               new OptInputDomain.RealRange(-3e37, 3e37, 2, -2.0, 2.0, 0.2)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInMAType", 0x00000000,
               "MA Type", "Type of Moving Average", 0.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF"))))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outRealUpperBand", 0x00000800),
            new OutputInfo(OutputType.REAL, "outRealMiddleBand", 0x00000001),
            new OutputInfo(OutputType.REAL, "outRealLowerBand", 0x00001000)
         ));
   }

   private static FuncInfo f_BBW() {
      return new FuncInfo(
         "BBW", "Volatility Indicators", "Bollinger BandWidth", 0x02000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 20.0,
               new OptInputDomain.IntegerRange(2, 10000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInNbDevUp", 0x00000000,
               "Deviations up", "Deviation multiplier for upper band", 2.0,
               new OptInputDomain.RealRange(-3e37, 3e37, 2, -2.0, 2.0, 0.2)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInNbDevDn", 0x00000000,
               "Deviations down", "Deviation multiplier for lower band", 2.0,
               new OptInputDomain.RealRange(-3e37, 3e37, 2, -2.0, 2.0, 0.2)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInMAType", 0x00000000,
               "MA Type", "Type of Moving Average", 0.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF"))))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_BETA() {
      return new FuncInfo(
         "BETA", "Statistic Functions", "Beta", 0x02000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal0", 0x00000100),
            new InputInfo(InputType.REAL, "inReal1", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 5.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_BOP() {
      return new FuncInfo(
         "BOP", "Momentum Indicators", "Balance Of Power", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_CCI() {
      return new FuncInfo(
         "CCI", "Momentum Indicators", "Commodity Channel Index", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_CDL2CROWS() {
      return new FuncInfo(
         "CDL2CROWS", "Pattern Recognition", "Two Crows", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000640)
         ));
   }

   private static FuncInfo f_CDL3BLACKCROWS() {
      return new FuncInfo(
         "CDL3BLACKCROWS", "Pattern Recognition", "Three Black Crows", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000640)
         ));
   }

   private static FuncInfo f_CDL3INSIDE() {
      return new FuncInfo(
         "CDL3INSIDE", "Pattern Recognition", "Three Inside Up/Down", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CDL3LINESTRIKE() {
      return new FuncInfo(
         "CDL3LINESTRIKE", "Pattern Recognition", "Three-Line Strike", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CDL3OUTSIDE() {
      return new FuncInfo(
         "CDL3OUTSIDE", "Pattern Recognition", "Three Outside Up/Down", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CDL3STARSINSOUTH() {
      return new FuncInfo(
         "CDL3STARSINSOUTH", "Pattern Recognition", "Three Stars In The South", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000540)
         ));
   }

   private static FuncInfo f_CDL3WHITESOLDIERS() {
      return new FuncInfo(
         "CDL3WHITESOLDIERS", "Pattern Recognition", "Three Advancing White Soldiers", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000540)
         ));
   }

   private static FuncInfo f_CDLABANDONEDBABY() {
      return new FuncInfo(
         "CDLABANDONEDBABY", "Pattern Recognition", "Abandoned Baby", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInPenetration", 0x00000000,
               "Penetration", "Percentage of penetration of a candle within another candle", 0.3,
               new OptInputDomain.RealRange(0.0, 3e37, 0, 0.0, 0.0, 0.0))
         ),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CDLADVANCEBLOCK() {
      return new FuncInfo(
         "CDLADVANCEBLOCK", "Pattern Recognition", "Advance Block", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000640)
         ));
   }

   private static FuncInfo f_CDLBELTHOLD() {
      return new FuncInfo(
         "CDLBELTHOLD", "Pattern Recognition", "Belt-hold", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CDLBREAKAWAY() {
      return new FuncInfo(
         "CDLBREAKAWAY", "Pattern Recognition", "Breakaway", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CDLCLOSINGMARUBOZU() {
      return new FuncInfo(
         "CDLCLOSINGMARUBOZU", "Pattern Recognition", "Closing Marubozu", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CDLCONCEALBABYSWALL() {
      return new FuncInfo(
         "CDLCONCEALBABYSWALL", "Pattern Recognition", "Concealing Baby Swallow", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000540)
         ));
   }

   private static FuncInfo f_CDLCOUNTERATTACK() {
      return new FuncInfo(
         "CDLCOUNTERATTACK", "Pattern Recognition", "Counterattack", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CDLDARKCLOUDCOVER() {
      return new FuncInfo(
         "CDLDARKCLOUDCOVER", "Pattern Recognition", "Dark Cloud Cover", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInPenetration", 0x00000000,
               "Penetration", "Percentage of penetration of a candle within another candle", 0.5,
               new OptInputDomain.RealRange(0.0, 3e37, 0, 0.0, 0.0, 0.0))
         ),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000640)
         ));
   }

   private static FuncInfo f_CDLDOJI() {
      return new FuncInfo(
         "CDLDOJI", "Pattern Recognition", "Doji", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000520)
         ));
   }

   private static FuncInfo f_CDLDOJISTAR() {
      return new FuncInfo(
         "CDLDOJISTAR", "Pattern Recognition", "Doji Star", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CDLDRAGONFLYDOJI() {
      return new FuncInfo(
         "CDLDRAGONFLYDOJI", "Pattern Recognition", "Dragonfly Doji", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000520)
         ));
   }

   private static FuncInfo f_CDLENGULFING() {
      return new FuncInfo(
         "CDLENGULFING", "Pattern Recognition", "Engulfing Pattern", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00008740)
         ));
   }

   private static FuncInfo f_CDLEVENINGDOJISTAR() {
      return new FuncInfo(
         "CDLEVENINGDOJISTAR", "Pattern Recognition", "Evening Doji Star", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInPenetration", 0x00000000,
               "Penetration", "Percentage of penetration of a candle within another candle", 0.3,
               new OptInputDomain.RealRange(0.0, 3e37, 0, 0.0, 0.0, 0.0))
         ),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000640)
         ));
   }

   private static FuncInfo f_CDLEVENINGSTAR() {
      return new FuncInfo(
         "CDLEVENINGSTAR", "Pattern Recognition", "Evening Star", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInPenetration", 0x00000000,
               "Penetration", "Percentage of penetration of a candle within another candle", 0.3,
               new OptInputDomain.RealRange(0.0, 3e37, 0, 0.0, 0.0, 0.0))
         ),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000640)
         ));
   }

   private static FuncInfo f_CDLGAPSIDESIDEWHITE() {
      return new FuncInfo(
         "CDLGAPSIDESIDEWHITE", "Pattern Recognition", "Up/Down-gap side-by-side white lines", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CDLGRAVESTONEDOJI() {
      return new FuncInfo(
         "CDLGRAVESTONEDOJI", "Pattern Recognition", "Gravestone Doji", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000520)
         ));
   }

   private static FuncInfo f_CDLHAMMER() {
      return new FuncInfo(
         "CDLHAMMER", "Pattern Recognition", "Hammer", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000540)
         ));
   }

   private static FuncInfo f_CDLHANGINGMAN() {
      return new FuncInfo(
         "CDLHANGINGMAN", "Pattern Recognition", "Hanging Man", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000640)
         ));
   }

   private static FuncInfo f_CDLHARAMI() {
      return new FuncInfo(
         "CDLHARAMI", "Pattern Recognition", "Harami Pattern", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00008740)
         ));
   }

   private static FuncInfo f_CDLHARAMICROSS() {
      return new FuncInfo(
         "CDLHARAMICROSS", "Pattern Recognition", "Harami Cross Pattern", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00008740)
         ));
   }

   private static FuncInfo f_CDLHIGHWAVE() {
      return new FuncInfo(
         "CDLHIGHWAVE", "Pattern Recognition", "High-Wave Candle", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00040700)
         ));
   }

   private static FuncInfo f_CDLHIKKAKE() {
      return new FuncInfo(
         "CDLHIKKAKE", "Pattern Recognition", "Hikkake Pattern", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x000007C0)
         ));
   }

   private static FuncInfo f_CDLHIKKAKEMOD() {
      return new FuncInfo(
         "CDLHIKKAKEMOD", "Pattern Recognition", "Modified Hikkake Pattern", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x000007C0)
         ));
   }

   private static FuncInfo f_CDLHOMINGPIGEON() {
      return new FuncInfo(
         "CDLHOMINGPIGEON", "Pattern Recognition", "Homing Pigeon", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000540)
         ));
   }

   private static FuncInfo f_CDLIDENTICAL3CROWS() {
      return new FuncInfo(
         "CDLIDENTICAL3CROWS", "Pattern Recognition", "Identical Three Crows", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000640)
         ));
   }

   private static FuncInfo f_CDLINNECK() {
      return new FuncInfo(
         "CDLINNECK", "Pattern Recognition", "In-Neck Pattern", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000640)
         ));
   }

   private static FuncInfo f_CDLINVERTEDHAMMER() {
      return new FuncInfo(
         "CDLINVERTEDHAMMER", "Pattern Recognition", "Inverted Hammer", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000540)
         ));
   }

   private static FuncInfo f_CDLKICKING() {
      return new FuncInfo(
         "CDLKICKING", "Pattern Recognition", "Kicking", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CDLKICKINGBYLENGTH() {
      return new FuncInfo(
         "CDLKICKINGBYLENGTH", "Pattern Recognition", "Kicking - bull/bear determined by the longer marubozu", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CDLLADDERBOTTOM() {
      return new FuncInfo(
         "CDLLADDERBOTTOM", "Pattern Recognition", "Ladder Bottom", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000540)
         ));
   }

   private static FuncInfo f_CDLLONGLEGGEDDOJI() {
      return new FuncInfo(
         "CDLLONGLEGGEDDOJI", "Pattern Recognition", "Long Legged Doji", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000520)
         ));
   }

   private static FuncInfo f_CDLLONGLINE() {
      return new FuncInfo(
         "CDLLONGLINE", "Pattern Recognition", "Long Line Candle", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CDLMARUBOZU() {
      return new FuncInfo(
         "CDLMARUBOZU", "Pattern Recognition", "Marubozu", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CDLMATCHINGLOW() {
      return new FuncInfo(
         "CDLMATCHINGLOW", "Pattern Recognition", "Matching Low", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000540)
         ));
   }

   private static FuncInfo f_CDLMATHOLD() {
      return new FuncInfo(
         "CDLMATHOLD", "Pattern Recognition", "Mat Hold", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInPenetration", 0x00000000,
               "Penetration", "Percentage of penetration of a candle within another candle", 0.5,
               new OptInputDomain.RealRange(0.0, 3e37, 0, 0.0, 0.0, 0.0))
         ),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000540)
         ));
   }

   private static FuncInfo f_CDLMORNINGDOJISTAR() {
      return new FuncInfo(
         "CDLMORNINGDOJISTAR", "Pattern Recognition", "Morning Doji Star", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInPenetration", 0x00000000,
               "Penetration", "Percentage of penetration of a candle within another candle", 0.3,
               new OptInputDomain.RealRange(0.0, 3e37, 0, 0.0, 0.0, 0.0))
         ),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000540)
         ));
   }

   private static FuncInfo f_CDLMORNINGSTAR() {
      return new FuncInfo(
         "CDLMORNINGSTAR", "Pattern Recognition", "Morning Star", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInPenetration", 0x00000000,
               "Penetration", "Percentage of penetration of a candle within another candle", 0.3,
               new OptInputDomain.RealRange(0.0, 3e37, 0, 0.0, 0.0, 0.0))
         ),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000540)
         ));
   }

   private static FuncInfo f_CDLONNECK() {
      return new FuncInfo(
         "CDLONNECK", "Pattern Recognition", "On-Neck Pattern", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000640)
         ));
   }

   private static FuncInfo f_CDLPIERCING() {
      return new FuncInfo(
         "CDLPIERCING", "Pattern Recognition", "Piercing Pattern", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000540)
         ));
   }

   private static FuncInfo f_CDLRICKSHAWMAN() {
      return new FuncInfo(
         "CDLRICKSHAWMAN", "Pattern Recognition", "Rickshaw Man", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000520)
         ));
   }

   private static FuncInfo f_CDLRISEFALL3METHODS() {
      return new FuncInfo(
         "CDLRISEFALL3METHODS", "Pattern Recognition", "Rising/Falling Three Methods", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CDLSEPARATINGLINES() {
      return new FuncInfo(
         "CDLSEPARATINGLINES", "Pattern Recognition", "Separating Lines", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CDLSHOOTINGSTAR() {
      return new FuncInfo(
         "CDLSHOOTINGSTAR", "Pattern Recognition", "Shooting Star", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000640)
         ));
   }

   private static FuncInfo f_CDLSHORTLINE() {
      return new FuncInfo(
         "CDLSHORTLINE", "Pattern Recognition", "Short Line Candle", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00040700)
         ));
   }

   private static FuncInfo f_CDLSPINNINGTOP() {
      return new FuncInfo(
         "CDLSPINNINGTOP", "Pattern Recognition", "Spinning Top", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00040700)
         ));
   }

   private static FuncInfo f_CDLSTALLEDPATTERN() {
      return new FuncInfo(
         "CDLSTALLEDPATTERN", "Pattern Recognition", "Stalled Pattern", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000640)
         ));
   }

   private static FuncInfo f_CDLSTICKSANDWICH() {
      return new FuncInfo(
         "CDLSTICKSANDWICH", "Pattern Recognition", "Stick Sandwich", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000540)
         ));
   }

   private static FuncInfo f_CDLTAKURI() {
      return new FuncInfo(
         "CDLTAKURI", "Pattern Recognition", "Takuri (Dragonfly Doji with very long lower shadow)", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000520)
         ));
   }

   private static FuncInfo f_CDLTASUKIGAP() {
      return new FuncInfo(
         "CDLTASUKIGAP", "Pattern Recognition", "Tasuki Gap", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CDLTHRUSTING() {
      return new FuncInfo(
         "CDLTHRUSTING", "Pattern Recognition", "Thrusting Pattern", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000640)
         ));
   }

   private static FuncInfo f_CDLTRISTAR() {
      return new FuncInfo(
         "CDLTRISTAR", "Pattern Recognition", "Tristar Pattern", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CDLUNIQUE3RIVER() {
      return new FuncInfo(
         "CDLUNIQUE3RIVER", "Pattern Recognition", "Unique 3 River", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000540)
         ));
   }

   private static FuncInfo f_CDLUPSIDEGAP2CROWS() {
      return new FuncInfo(
         "CDLUPSIDEGAP2CROWS", "Pattern Recognition", "Upside Gap Two Crows", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000640)
         ));
   }

   private static FuncInfo f_CDLXSIDEGAP3METHODS() {
      return new FuncInfo(
         "CDLXSIDEGAP3METHODS", "Pattern Recognition", "Upside/Downside Gap Three Methods", 0x12000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000740)
         ));
   }

   private static FuncInfo f_CE() {
      return new FuncInfo(
         "CE", "Overlap Studies", "Chandelier Exit", 0x03000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "ATR and extreme window", 22.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInMultiplier", 0x00000000,
               "Multiplier", "ATR multiplier", 3.0,
               new OptInputDomain.RealRange(0.0, 3e37, 2, 1.0, 5.0, 0.5))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outRealLong", 0x00001000),
            new OutputInfo(OutputType.REAL, "outRealShort", 0x00000800)
         ));
   }

   private static FuncInfo f_CEIL() {
      return new FuncInfo(
         "CEIL", "Math Transform", "Vector Ceil", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_CG() {
      return new FuncInfo(
         "CG", "Momentum Indicators", "Center of Gravity Oscillator", 0x02000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Number of bars in the window", 10.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000201)
         ));
   }

   private static FuncInfo f_CHOP() {
      return new FuncInfo(
         "CHOP", "Momentum Indicators", "Choppiness Index", 0x02000004,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_CHOPTR() {
      return new FuncInfo(
         "CHOPTR", "Momentum Indicators", "Choppiness Index (True Range Box)", 0x02000004,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_CKSP() {
      return new FuncInfo(
         "CKSP", "Overlap Studies", "Chande Kroll Stop", 0x03000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "ATR and extreme window", 10.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInMultiplier", 0x00000000,
               "Multiplier", "ATR multiplier", 1.0,
               new OptInputDomain.RealRange(0.0, 3e37, 2, 0.5, 5.0, 0.5)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInStopPeriod", 0x00000000,
               "Stop Period", "Stop window", 9.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outHighStop", 0x00000001),
            new OutputInfo(OutputType.REAL, "outLowStop", 0x00000001)
         ));
   }

   private static FuncInfo f_CMF() {
      return new FuncInfo(
         "CMF", "Volume Indicators", "Chaikin Money Flow", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLCV", 0x0000071E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 20.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_CMO() {
      return new FuncInfo(
         "CMO", "Momentum Indicators", "Chande Momentum Oscillator", 0x0A000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_CMOU() {
      return new FuncInfo(
         "CMOU", "Momentum Indicators", "Chande Momentum Oscillator (Unsmoothed)", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_COPPOCK() {
      return new FuncInfo(
         "COPPOCK", "Momentum Indicators", "Coppock Curve", 0x02000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInWMAPeriod", 0x00000000,
               "WMA Period", "Smoothing period for the ROC sum", 10.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInROC1Period", 0x00000000,
               "ROC-1 Period", "Short rate-of-change period", 11.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInROC2Period", 0x00000000,
               "ROC-2 Period", "Long rate-of-change period", 14.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_CORREL() {
      return new FuncInfo(
         "CORREL", "Statistic Functions", "Pearson's Correlation Coefficient (r)", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal0", 0x00000700),
            new InputInfo(InputType.REAL, "inReal1", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_COS() {
      return new FuncInfo(
         "COS", "Math Transform", "Vector Trigonometric Cos", 0x02000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000301)
         ));
   }

   private static FuncInfo f_COSH() {
      return new FuncInfo(
         "COSH", "Math Transform", "Vector Trigonometric Cosh", 0x42000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000101)
         ));
   }

   private static FuncInfo f_CPR() {
      return new FuncInfo(
         "CPR", "Overlap Studies", "Central Pivot Range", 0x03000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outRealUpperBand", 0x00000800),
            new OutputInfo(OutputType.REAL, "outRealMiddleBand", 0x00000001),
            new OutputInfo(OutputType.REAL, "outRealLowerBand", 0x00001000)
         ));
   }

   private static FuncInfo f_CRSI() {
      return new FuncInfo(
         "CRSI", "Momentum Indicators", "Connors Relative Strength Index", 0x02000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 3.0,
               new OptInputDomain.IntegerRange(2, 100000, 2, 20, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInStreakPeriod", 0x00000000,
               "Streak Period", "Time period of the RSI of the up/down streak", 2.0,
               new OptInputDomain.IntegerRange(2, 100000, 2, 20, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInRankPeriod", 0x00000000,
               "Rank Period", "Number of previous one-bar returns the current one is ranked against", 100.0,
               new OptInputDomain.IntegerRange(2, 10000, 20, 200, 20))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_CTI() {
      return new FuncInfo(
         "CTI", "Momentum Indicators", "Correlation Trend Indicator", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Number of bars correlated against the ramp", 20.0,
               new OptInputDomain.IntegerRange(2, 100000, 5, 50, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_CUMSUM() {
      return new FuncInfo(
         "CUMSUM", "Math Operators", "Cumulative Sum", 0x22000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_CVI() {
      return new FuncInfo(
         "CVI", "Volatility Indicators", "Chaikin's Volatility", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Period of the EMA smoothing the high-low spread", 10.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInROCPeriod", 0x00000000,
               "ROC Period", "Number of bars the rate of change reaches back", 10.0,
               new OptInputDomain.IntegerRange(1, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_DEMA() {
      return new FuncInfo(
         "DEMA", "Overlap Studies", "Double Exponential Moving Average", 0x03000001,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_DISPARITY() {
      return new FuncInfo(
         "DISPARITY", "Momentum Indicators", "Disparity Index", 0x02000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 20.0,
               new OptInputDomain.IntegerRange(2, 10000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInMAType", 0x00000000,
               "MA Type", "Type of Moving Average", 0.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF"))))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_DIV() {
      return new FuncInfo(
         "DIV", "Math Operators", "Vector Arithmetic Div", 0x42000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal0", 0x00000700),
            new InputInfo(InputType.REAL, "inReal1", 0x00000300)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_DMI() {
      return new FuncInfo(
         "DMI", "Momentum Indicators", "Directional Movement System (ADX, +DI, -DI)", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period of +DI and -DI", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInADXPeriod", 0x00000000,
               "ADX Period", "Smoothing of the ADX (period length)", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outPlusDI", 0x00000501),
            new OutputInfo(OutputType.REAL, "outMinusDI", 0x00000501),
            new OutputInfo(OutputType.REAL, "outADX", 0x00000501)
         ));
   }

   private static FuncInfo f_DONCHIAN() {
      return new FuncInfo(
         "DONCHIAN", "Overlap Studies", "Donchian Channels", 0x03000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 20.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outRealUpperBand", 0x00000800),
            new OutputInfo(OutputType.REAL, "outRealMiddleBand", 0x00000001),
            new OutputInfo(OutputType.REAL, "outRealLowerBand", 0x00001000)
         ));
   }

   private static FuncInfo f_DOSC() {
      return new FuncInfo(
         "DOSC", "Momentum Indicators", "Derivative Oscillator", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Period of the RSI", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFirstPeriod", 0x00000000,
               "First Smoothing Period", "Period of the first smoothing, applied to the RSI", 5.0,
               new OptInputDomain.IntegerRange(2, 100000, 2, 50, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSecondPeriod", 0x00000000,
               "Second Smoothing Period", "Period of the second smoothing, applied to the first", 3.0,
               new OptInputDomain.IntegerRange(2, 100000, 2, 50, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSignalPeriod", 0x00000000,
               "Signal Period", "Period of the simple average subtracted from the smoothed line", 9.0,
               new OptInputDomain.IntegerRange(2, 100000, 2, 50, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000710)
         ));
   }

   private static FuncInfo f_DPO() {
      return new FuncInfo(
         "DPO", "Momentum Indicators", "Detrended Price Oscillator", 0x02000002,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 20.0,
               new OptInputDomain.IntegerRange(2, 100000, 10, 60, 5))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00004701)
         ));
   }

   private static FuncInfo f_DX() {
      return new FuncInfo(
         "DX", "Momentum Indicators", "Directional Movement Index", 0x0A000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_EFI() {
      return new FuncInfo(
         "EFI", "Volume Indicators", "Elder's Force Index", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceCV", 0x00000718)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 13.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_EMA() {
      return new FuncInfo(
         "EMA", "Overlap Studies", "Exponential Moving Average", 0x0B000001,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_EMV() {
      return new FuncInfo(
         "EMV", "Volume Indicators", "Arms Ease of Movement", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLV", 0x00000716)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Bars in the SMA of the one-bar values (1 = unsmoothed)", 14.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInVolumeDivisor", 0x00000000,
               "Volume Divisor", "Volume is divided by this before forming the box ratio", 10000.0,
               new OptInputDomain.RealRange(1.0, 3e37, 0, 0.0, 0.0, 0.0))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_ER() {
      return new FuncInfo(
         "ER", "Momentum Indicators", "Kaufman Efficiency Ratio", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Number of one-bar changes in the path sum", 10.0,
               new OptInputDomain.IntegerRange(2, 100000, 2, 100, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_ERI() {
      return new FuncInfo(
         "ERI", "Momentum Indicators", "Elder Ray Index (Bull Power / Bear Power)", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Number of bars in the EMA of close", 13.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outBullPower", 0x00000701),
            new OutputInfo(OutputType.REAL, "outBearPower", 0x00000701)
         ));
   }

   private static FuncInfo f_EXP() {
      return new FuncInfo(
         "EXP", "Math Transform", "Vector Arithmetic Exp", 0x42000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_FISHER() {
      return new FuncInfo(
         "FISHER", "Momentum Indicators", "Fisher Transform", 0x0A000004,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 10.0,
               new OptInputDomain.IntegerRange(2, 100000, 5, 50, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outFisher", 0x00000701),
            new OutputInfo(OutputType.REAL, "outTrigger", 0x00000704)
         ));
   }

   private static FuncInfo f_FLOOR() {
      return new FuncInfo(
         "FLOOR", "Math Transform", "Vector Floor", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_FOSC() {
      return new FuncInfo(
         "FOSC", "Momentum Indicators", "Forecast Oscillator", 0x02000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 5.0,
               new OptInputDomain.IntegerRange(2, 100000, 2, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_FRACTAL() {
      return new FuncInfo(
         "FRACTAL", "Momentum Indicators", "Williams Fractal", 0x02000002,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInLeftBars", 0x00000000,
               "Left Bars", "Number of bars required to be lower/higher before the pivot", 2.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 10, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInRightBars", 0x00000000,
               "Right Bars", "Number of bars required to be lower/higher after the pivot", 2.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 10, 1))
         ),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outSwingHigh", 0x00004520),
            new OutputInfo(OutputType.INTEGER, "outSwingLow", 0x00004520)
         ));
   }

   private static FuncInfo f_FRAMA() {
      return new FuncInfo(
         "FRAMA", "Overlap Studies", "Fractal Adaptive Moving Average", 0x0B000004,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Number of bars, even; the window is split into two halves of optInTimePeriod/2 bars", 16.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 2))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_GATOR() {
      return new FuncInfo(
         "GATOR", "Momentum Indicators", "Gator Oscillator", 0x02000002,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInJawPeriod", 0x00000000,
               "Jaw Period", "Time period for the jaw line", 13.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInJawShift", 0x00000000,
               "Jaw Shift", "Bars ahead the jaw line is drawn", 8.0,
               new OptInputDomain.IntegerRange(0, 100000, 0, 30, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTeethPeriod", 0x00000000,
               "Teeth Period", "Time period for the teeth line", 8.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTeethShift", 0x00000000,
               "Teeth Shift", "Bars ahead the teeth line is drawn", 5.0,
               new OptInputDomain.IntegerRange(0, 100000, 0, 30, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInLipsPeriod", 0x00000000,
               "Lips Period", "Time period for the lips line", 5.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInLipsShift", 0x00000000,
               "Lips Shift", "Bars ahead the lips line is drawn", 3.0,
               new OptInputDomain.IntegerRange(0, 100000, 0, 30, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outUpper", 0x00004510),
            new OutputInfo(OutputType.REAL, "outLower", 0x00004610)
         ));
   }

   private static FuncInfo f_HA() {
      return new FuncInfo(
         "HA", "Price Transform", "Heikin-Ashi Candles", 0x0B000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outHAOpen", 0x00000001),
            new OutputInfo(OutputType.REAL, "outHAHigh", 0x00000801),
            new OutputInfo(OutputType.REAL, "outHALow", 0x00001001),
            new OutputInfo(OutputType.REAL, "outHAClose", 0x00000001)
         ));
   }

   private static FuncInfo f_HMA() {
      return new FuncInfo(
         "HMA", "Overlap Studies", "Hull Moving Average", 0x03000001,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 20.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_HT_DCPERIOD() {
      return new FuncInfo(
         "HT_DCPERIOD", "Cycle Indicators", "Hilbert Transform - Dominant Cycle Period", 0x0A000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000101)
         ));
   }

   private static FuncInfo f_HT_DCPHASE() {
      return new FuncInfo(
         "HT_DCPHASE", "Cycle Indicators", "Hilbert Transform - Dominant Cycle Phase", 0x0A000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000301)
         ));
   }

   private static FuncInfo f_HT_PHASOR() {
      return new FuncInfo(
         "HT_PHASOR", "Cycle Indicators", "Hilbert Transform - Phasor Components", 0x0A000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outInPhase", 0x00000701),
            new OutputInfo(OutputType.REAL, "outQuadrature", 0x00000704)
         ));
   }

   private static FuncInfo f_HT_SINE() {
      return new FuncInfo(
         "HT_SINE", "Cycle Indicators", "Hilbert Transform - SineWave", 0x0A000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outSine", 0x00000301),
            new OutputInfo(OutputType.REAL, "outLeadSine", 0x00000304)
         ));
   }

   private static FuncInfo f_HT_TRENDLINE() {
      return new FuncInfo(
         "HT_TRENDLINE", "Overlap Studies", "Hilbert Transform - Instantaneous Trendline", 0x0B000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_HT_TRENDMODE() {
      return new FuncInfo(
         "HT_TRENDMODE", "Cycle Indicators", "Hilbert Transform - Trend vs Cycle Mode", 0x0A000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00000501)
         ));
   }

   private static FuncInfo f_HV() {
      return new FuncInfo(
         "HV", "Volatility Indicators", "Historical Volatility", 0x0200000C,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Number of returns in the window", 20.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInAnnualization", 0x00000000,
               "Annualization", "Periods per year; 1 leaves the per-bar figure", 252.0,
               new OptInputDomain.RealRange(0.0, 3e37, 2, 1.0, 365.0, 1.0))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_IBS() {
      return new FuncInfo(
         "IBS", "Momentum Indicators", "Internal Bar Strength", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_ICHIMOKU() {
      return new FuncInfo(
         "ICHIMOKU", "Overlap Studies", "Ichimoku Kinko Hyo", 0x03000002,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTenkanPeriod", 0x00000000,
               "Tenkan Period", "Period of the conversion line", 9.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInKijunPeriod", 0x00000000,
               "Kijun Period", "Period of the base line, and the forward shift of the two spans", 26.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSenkouBPeriod", 0x00000000,
               "Senkou B Period", "Period of the second leading span", 52.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outTenkanSen", 0x00000001),
            new OutputInfo(OutputType.REAL, "outKijunSen", 0x00000001),
            new OutputInfo(OutputType.REAL, "outSenkouSpanA", 0x00004001),
            new OutputInfo(OutputType.REAL, "outSenkouSpanB", 0x00004001)
         ));
   }

   private static FuncInfo f_IMI() {
      return new FuncInfo(
         "IMI", "Momentum Indicators", "Intraday Momentum Index", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOC", 0x00000709)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_KAMA() {
      return new FuncInfo(
         "KAMA", "Overlap Studies", "Kaufman Adaptive Moving Average", 0x0B000001,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_KC() {
      return new FuncInfo(
         "KC", "Overlap Studies", "Keltner Channels", 0x03000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period for the typical price moving average", 20.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInATRPeriod", 0x00000000,
               "ATR Period", "Time period for the Average True Range", 10.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInNbDev", 0x00000000,
               "Deviations", "Multiplier applied to the Average True Range", 2.0,
               new OptInputDomain.RealRange(-3e37, 3e37, 2, 1.0, 3.0, 0.5))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outRealUpperBand", 0x00000800),
            new OutputInfo(OutputType.REAL, "outRealMiddleBand", 0x00000001),
            new OutputInfo(OutputType.REAL, "outRealLowerBand", 0x00001000)
         ));
   }

   private static FuncInfo f_KDJ() {
      return new FuncInfo(
         "KDJ", "Momentum Indicators", "KDJ Stochastic", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastK_Period", 0x00000000,
               "Fast-K Period", "Time period for building the Fast-K line", 9.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSlowK_Period", 0x00000000,
               "Slow-K Period", "Smoothing for making the Slow-K line. Usually set to 3", 3.0,
               new OptInputDomain.IntegerRange(1, 10000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInSlowK_MAType", 0x00000000,
               "Slow-K MA", "Type of Moving Average for Slow-K", 13.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF")))),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSlowD_Period", 0x00000000,
               "Slow-D Period", "Smoothing for making the Slow-D line", 3.0,
               new OptInputDomain.IntegerRange(1, 10000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInSlowD_MAType", 0x00000000,
               "Slow-D MA", "Type of Moving Average for Slow-D", 13.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF"))))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outK", 0x00000701),
            new OutputInfo(OutputType.REAL, "outD", 0x00000704),
            new OutputInfo(OutputType.REAL, "outJ", 0x00000701)
         ));
   }

   private static FuncInfo f_KST() {
      return new FuncInfo(
         "KST", "Momentum Indicators", "Know Sure Thing (Pring)", 0x02000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInROC1Period", 0x00000000,
               "ROC-1 Period", "Rate-of-change period of leg 1", 10.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInROC2Period", 0x00000000,
               "ROC-2 Period", "Rate-of-change period of leg 2", 15.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInROC3Period", 0x00000000,
               "ROC-3 Period", "Rate-of-change period of leg 3", 20.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInROC4Period", 0x00000000,
               "ROC-4 Period", "Rate-of-change period of leg 4", 30.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSMA1Period", 0x00000000,
               "SMA-1 Period", "Smoothing period of leg 1", 10.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSMA2Period", 0x00000000,
               "SMA-2 Period", "Smoothing period of leg 2", 10.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSMA3Period", 0x00000000,
               "SMA-3 Period", "Smoothing period of leg 3", 10.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSMA4Period", 0x00000000,
               "SMA-4 Period", "Smoothing period of leg 4", 15.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSignalPeriod", 0x00000000,
               "Signal Period", "Smoothing period of the signal line", 9.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outKST", 0x00000701),
            new OutputInfo(OutputType.REAL, "outKSTSignal", 0x00000704)
         ));
   }

   private static FuncInfo f_KSTEXT() {
      return new FuncInfo(
         "KSTEXT", "Momentum Indicators", "Know Sure Thing with controllable MA type", 0x02000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInROC1Period", 0x00000000,
               "ROC-1 Period", "Rate-of-change period of leg 1", 10.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInROC2Period", 0x00000000,
               "ROC-2 Period", "Rate-of-change period of leg 2", 15.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInROC3Period", 0x00000000,
               "ROC-3 Period", "Rate-of-change period of leg 3", 20.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInROC4Period", 0x00000000,
               "ROC-4 Period", "Rate-of-change period of leg 4", 30.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInMA1Period", 0x00000000,
               "MA-1 Period", "Smoothing period of leg 1", 10.0,
               new OptInputDomain.IntegerRange(1, 10000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInMA2Period", 0x00000000,
               "MA-2 Period", "Smoothing period of leg 2", 10.0,
               new OptInputDomain.IntegerRange(1, 10000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInMA3Period", 0x00000000,
               "MA-3 Period", "Smoothing period of leg 3", 10.0,
               new OptInputDomain.IntegerRange(1, 10000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInMA4Period", 0x00000000,
               "MA-4 Period", "Smoothing period of leg 4", 15.0,
               new OptInputDomain.IntegerRange(1, 10000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSignalPeriod", 0x00000000,
               "Signal Period", "Smoothing period of the signal line", 9.0,
               new OptInputDomain.IntegerRange(1, 10000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInROCMAType", 0x00000000,
               "ROC MA", "Type of Moving Average smoothing the four legs", 0.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF")))),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInSignalMAType", 0x00000000,
               "Signal MA", "Type of Moving Average for signal line", 0.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF"))))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outKST", 0x00000701),
            new OutputInfo(OutputType.REAL, "outKSTSignal", 0x00000704)
         ));
   }

   private static FuncInfo f_KURTOSIS() {
      return new FuncInfo(
         "KURTOSIS", "Statistic Functions", "Rolling Excess Kurtosis", 0x42000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(4, 10000, 10, 200, 5))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_KVO() {
      return new FuncInfo(
         "KVO", "Volume Indicators", "Klinger Volume Oscillator", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLCV", 0x0000071E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastPeriod", 0x00000000,
               "Fast Period", "Period of the faster smoothing of the volume force", 34.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSlowPeriod", 0x00000000,
               "Slow Period", "Period of the slower smoothing of the volume force", 55.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSignalPeriod", 0x00000000,
               "Signal Period", "Smoothing for the trigger line", 13.0,
               new OptInputDomain.IntegerRange(2, 100000, 2, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outKVO", 0x00000701),
            new OutputInfo(OutputType.REAL, "outKVOSignal", 0x00000704)
         ));
   }

   private static FuncInfo f_LINEARREG() {
      return new FuncInfo(
         "LINEARREG", "Statistic Functions", "Linear Regression", 0x03000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_LINEARREG_ANGLE() {
      return new FuncInfo(
         "LINEARREG_ANGLE", "Statistic Functions", "Linear Regression Angle", 0x02000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_LINEARREG_INTERCEPT() {
      return new FuncInfo(
         "LINEARREG_INTERCEPT", "Statistic Functions", "Linear Regression Intercept", 0x03000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_LINEARREG_SLOPE() {
      return new FuncInfo(
         "LINEARREG_SLOPE", "Statistic Functions", "Linear Regression Slope", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_LN() {
      return new FuncInfo(
         "LN", "Math Transform", "Vector Log Natural", 0x4200000C,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_LOG10() {
      return new FuncInfo(
         "LOG10", "Math Transform", "Vector Log10", 0x4200000C,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_LRSI() {
      return new FuncInfo(
         "LRSI", "Momentum Indicators", "Ehlers Laguerre RSI", 0x0A000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInGamma", 0x00000000,
               "Gamma", "Damping factor", 0.5,
               new OptInputDomain.RealRange(0.0, 0.99, 2, 0.2, 0.8, 0.05))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_MA() {
      return new FuncInfo(
         "MA", "Overlap Studies", "Moving average", 0x03000001,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(1, 10000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInMAType", 0x00000000,
               "MA Type", "Type of Moving Average", 0.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF"))))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_MACD() {
      return new FuncInfo(
         "MACD", "Momentum Indicators", "Moving Average Convergence/Divergence", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastPeriod", 0x00000000,
               "Fast Period", "Period of the fast MA", 12.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSlowPeriod", 0x00000000,
               "Slow Period", "Period of the slow MA", 26.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSignalPeriod", 0x00000000,
               "Signal Period", "Smoothing for the signal line (period length)", 9.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outMACD", 0x00000701),
            new OutputInfo(OutputType.REAL, "outMACDSignal", 0x00000704),
            new OutputInfo(OutputType.REAL, "outMACDHist", 0x00000710)
         ));
   }

   private static FuncInfo f_MACDEXT() {
      return new FuncInfo(
         "MACDEXT", "Momentum Indicators", "MACD with controllable MA type", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastPeriod", 0x00000000,
               "Fast Period", "Period of the fast MA", 12.0,
               new OptInputDomain.IntegerRange(2, 10000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInFastMAType", 0x00000000,
               "Fast MA", "Type of Moving Average for fast MA", 0.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF")))),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSlowPeriod", 0x00000000,
               "Slow Period", "Period of the slow MA", 26.0,
               new OptInputDomain.IntegerRange(2, 10000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInSlowMAType", 0x00000000,
               "Slow MA", "Type of Moving Average for slow MA", 0.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF")))),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSignalPeriod", 0x00000000,
               "Signal Period", "Smoothing for the signal line (period length)", 9.0,
               new OptInputDomain.IntegerRange(1, 10000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInSignalMAType", 0x00000000,
               "Signal MA", "Type of Moving Average for signal line", 0.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF"))))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outMACD", 0x00000701),
            new OutputInfo(OutputType.REAL, "outMACDSignal", 0x00000704),
            new OutputInfo(OutputType.REAL, "outMACDHist", 0x00000710)
         ));
   }

   private static FuncInfo f_MACDFIX() {
      return new FuncInfo(
         "MACDFIX", "Momentum Indicators", "Moving Average Convergence/Divergence Fix 12/26", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSignalPeriod", 0x00000000,
               "Signal Period", "Smoothing for the signal line (period length)", 9.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outMACD", 0x00000701),
            new OutputInfo(OutputType.REAL, "outMACDSignal", 0x00000704),
            new OutputInfo(OutputType.REAL, "outMACDHist", 0x00000710)
         ));
   }

   private static FuncInfo f_MACDV() {
      return new FuncInfo(
         "MACDV", "Momentum Indicators", "MACD-V, Volatility Normalised Momentum", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastPeriod", 0x00000000,
               "Fast Period", "Period of the fast MA", 12.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSlowPeriod", 0x00000000,
               "Slow Period", "Period of the slow MA and of the ATR", 26.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSignalPeriod", 0x00000000,
               "Signal Period", "Smoothing for the signal line (period length)", 9.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outMACDV", 0x00000701),
            new OutputInfo(OutputType.REAL, "outMACDVSignal", 0x00000704),
            new OutputInfo(OutputType.REAL, "outMACDVHist", 0x00000710)
         ));
   }

   private static FuncInfo f_MAENV() {
      return new FuncInfo(
         "MAENV", "Overlap Studies", "Moving Average Envelope", 0x03000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 20.0,
               new OptInputDomain.IntegerRange(1, 10000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInPercentUp", 0x00100000,
               "Percent up", "Percent of the moving average added to form the upper band", 10.0,
               new OptInputDomain.RealRange(-3e37, 3e37, 2, 0.5, 20.0, 0.5)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInPercentDn", 0x00100000,
               "Percent down", "Percent of the moving average subtracted to form the lower band", 10.0,
               new OptInputDomain.RealRange(-3e37, 3e37, 2, 0.5, 20.0, 0.5)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInMAType", 0x00000000,
               "MA Type", "Type of Moving Average", 0.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF"))))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outRealUpperBand", 0x00000800),
            new OutputInfo(OutputType.REAL, "outRealMiddleBand", 0x00000001),
            new OutputInfo(OutputType.REAL, "outRealLowerBand", 0x00001000)
         ));
   }

   private static FuncInfo f_MAMA() {
      return new FuncInfo(
         "MAMA", "Overlap Studies", "MESA Adaptive Moving Average", 0x0B000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInFastLimit", 0x00000000,
               "Fast Limit", "Upper limit use in the adaptive algorithm", 0.5,
               new OptInputDomain.RealRange(0.01, 0.99, 2, 0.21, 0.8, 0.01)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInSlowLimit", 0x00000000,
               "Slow Limit", "Lower limit use in the adaptive algorithm", 0.05,
               new OptInputDomain.RealRange(0.01, 0.99, 2, 0.01, 0.6, 0.01))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outMAMA", 0x00000001),
            new OutputInfo(OutputType.REAL, "outFAMA", 0x00000004)
         ));
   }

   private static FuncInfo f_MARKETFI() {
      return new FuncInfo(
         "MARKETFI", "Volume Indicators", "Market Facilitation Index", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLV", 0x00000716)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_MASSI() {
      return new FuncInfo(
         "MASSI", "Volatility Indicators", "Mass Index", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastPeriod", 0x00000000,
               "Fast Period", "Period of both exponential averages of the high-low range", 9.0,
               new OptInputDomain.IntegerRange(2, 100000, 2, 50, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSlowPeriod", 0x00000000,
               "Slow Period", "Number of bars the ratio is summed over", 25.0,
               new OptInputDomain.IntegerRange(2, 100000, 10, 50, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000101)
         ));
   }

   private static FuncInfo f_MAVP() {
      return new FuncInfo(
         "MAVP", "Overlap Studies", "Moving average with variable period", 0x03000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700),
            new InputInfo(InputType.REAL, "inPeriods", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInMinPeriod", 0x00000000,
               "Minimum Period", "Value less than minimum will be changed to Minimum period", 2.0,
               new OptInputDomain.IntegerRange(1, 10000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInMaxPeriod", 0x00000000,
               "Maximum Period", "Value higher than maximum will be changed to Maximum period", 30.0,
               new OptInputDomain.IntegerRange(1, 10000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInMAType", 0x00000000,
               "MA Type", "Type of Moving Average", 0.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF"))))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_MAX() {
      return new FuncInfo(
         "MAX", "Math Operators", "Highest value over a specified period", 0x03000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_MAXDD() {
      return new FuncInfo(
         "MAXDD", "Volatility Indicators", "Rolling Maximum Drawdown", 0x02000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 10000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_MAXINDEX() {
      return new FuncInfo(
         "MAXINDEX", "Math Operators", "Index of highest value over a specified period", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00010001)
         ));
   }

   private static FuncInfo f_MCGD() {
      return new FuncInfo(
         "MCGD", "Overlap Studies", "McGinley Dynamic", 0x0B000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 2, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_MEDIAN() {
      return new FuncInfo(
         "MEDIAN", "Statistic Functions", "Rolling Median", 0x03000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Number of bars in the window", 30.0,
               new OptInputDomain.IntegerRange(2, 10000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_MEDPRICE() {
      return new FuncInfo(
         "MEDPRICE", "Price Transform", "Median Price", 0x03000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_MFI() {
      return new FuncInfo(
         "MFI", "Momentum Indicators", "Money Flow Index", 0x02000008,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLCV", 0x0000051E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_MIDPOINT() {
      return new FuncInfo(
         "MIDPOINT", "Overlap Studies", "MidPoint over period", 0x03000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_MIDPRICE() {
      return new FuncInfo(
         "MIDPRICE", "Overlap Studies", "Midpoint Price over period", 0x03000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_MIN() {
      return new FuncInfo(
         "MIN", "Math Operators", "Lowest value over a specified period", 0x03000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_MININDEX() {
      return new FuncInfo(
         "MININDEX", "Math Operators", "Index of lowest value over a specified period", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outInteger", 0x00010001)
         ));
   }

   private static FuncInfo f_MINMAX() {
      return new FuncInfo(
         "MINMAX", "Math Operators", "Lowest and highest values over a specified period", 0x03000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outMin", 0x00000001),
            new OutputInfo(OutputType.REAL, "outMax", 0x00000001)
         ));
   }

   private static FuncInfo f_MINMAXINDEX() {
      return new FuncInfo(
         "MINMAXINDEX", "Math Operators", "Indexes of lowest and highest values over a specified period", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.INTEGER, "outMinIdx", 0x00010001),
            new OutputInfo(OutputType.INTEGER, "outMaxIdx", 0x00010001)
         ));
   }

   private static FuncInfo f_MINUS_DI() {
      return new FuncInfo(
         "MINUS_DI", "Momentum Indicators", "Minus Directional Indicator", 0x0A000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_MINUS_DM() {
      return new FuncInfo(
         "MINUS_DM", "Momentum Indicators", "Minus Directional Movement", 0x0A000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_MOM() {
      return new FuncInfo(
         "MOM", "Momentum Indicators", "Momentum", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 10.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_MULT() {
      return new FuncInfo(
         "MULT", "Math Operators", "Vector Arithmetic Mult", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal0", 0x00000700),
            new InputInfo(InputType.REAL, "inReal1", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_NATR() {
      return new FuncInfo(
         "NATR", "Volatility Indicators", "Normalized Average True Range", 0x0A000008,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000010E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_NVI() {
      return new FuncInfo(
         "NVI", "Volume Indicators", "Negative Volume Index", 0x22000008,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceCV", 0x00000118)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_OBV() {
      return new FuncInfo(
         "OBV", "Volume Indicators", "On Balance Volume", 0x22000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700),
            new InputInfo(InputType.PRICE, "inPriceV", 0x00000710)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_PERCENTB() {
      return new FuncInfo(
         "PERCENTB", "Volatility Indicators", "Bollinger Bands %B", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 20.0,
               new OptInputDomain.IntegerRange(2, 10000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInNbDevUp", 0x00000000,
               "Deviations up", "Deviation multiplier for upper band", 2.0,
               new OptInputDomain.RealRange(-3e37, 3e37, 2, -2.0, 2.0, 0.2)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInNbDevDn", 0x00000000,
               "Deviations down", "Deviation multiplier for lower band", 2.0,
               new OptInputDomain.RealRange(-3e37, 3e37, 2, -2.0, 2.0, 0.2)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInMAType", 0x00000000,
               "MA Type", "Type of Moving Average", 0.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF"))))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_PERCENTILE() {
      return new FuncInfo(
         "PERCENTILE", "Statistic Functions", "Percentile (nearest rank)", 0x03000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Number of bars in the window", 100.0,
               new OptInputDomain.IntegerRange(2, 10000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInPercentile", 0x00100000,
               "Percentile", "Percentile to report", 50.0,
               new OptInputDomain.RealRange(0.0, 100.0, 2, 10.0, 90.0, 5.0))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_PERCENTRANK() {
      return new FuncInfo(
         "PERCENTRANK", "Statistic Functions", "Percent Rank", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 100.0,
               new OptInputDomain.IntegerRange(2, 10000, 20, 200, 20))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_PLUS_DI() {
      return new FuncInfo(
         "PLUS_DI", "Momentum Indicators", "Plus Directional Indicator", 0x0A000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_PLUS_DM() {
      return new FuncInfo(
         "PLUS_DM", "Momentum Indicators", "Plus Directional Movement", 0x0A000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_PPO() {
      return new FuncInfo(
         "PPO", "Momentum Indicators", "Percentage Price Oscillator", 0x02000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastPeriod", 0x00000000,
               "Fast Period", "Period of the fast MA", 12.0,
               new OptInputDomain.IntegerRange(2, 10000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSlowPeriod", 0x00000000,
               "Slow Period", "Period of the slow MA", 26.0,
               new OptInputDomain.IntegerRange(2, 10000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInMAType", 0x00000000,
               "MA Type", "Type of Moving Average", 1.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF"))))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_PSO() {
      return new FuncInfo(
         "PSO", "Momentum Indicators", "Premier Stochastic Oscillator", 0x02000004,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastK_Period", 0x00000000,
               "Fast-K Period", "Time period for building the Fast-K line", 8.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInEMAPeriod", 0x00000000,
               "EMA Period", "Period of each of the two smoothing passes", 5.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_PSY() {
      return new FuncInfo(
         "PSY", "Momentum Indicators", "Psychological Line", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 12.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_PVI() {
      return new FuncInfo(
         "PVI", "Volume Indicators", "Positive Volume Index", 0x22000008,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceCV", 0x00000118)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_PVO() {
      return new FuncInfo(
         "PVO", "Volume Indicators", "Percentage Volume Oscillator", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceV", 0x00000710)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastPeriod", 0x00000000,
               "Fast Period", "Period of the fast MA", 12.0,
               new OptInputDomain.IntegerRange(2, 10000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSlowPeriod", 0x00000000,
               "Slow Period", "Period of the slow MA", 26.0,
               new OptInputDomain.IntegerRange(2, 10000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInMAType", 0x00000000,
               "MA Type", "Type of Moving Average", 1.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF"))))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_PVT() {
      return new FuncInfo(
         "PVT", "Volume Indicators", "Price Volume Trend", 0x22000008,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceCV", 0x00000118)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_QSTICK() {
      return new FuncInfo(
         "QSTICK", "Momentum Indicators", "Qstick", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOC", 0x00000709)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 10.0,
               new OptInputDomain.IntegerRange(1, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_RMA() {
      return new FuncInfo(
         "RMA", "Overlap Studies", "Wilder's Smoothed Moving Average", 0x0B000001,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_ROC() {
      return new FuncInfo(
         "ROC", "Momentum Indicators", "Rate of change : ((price/prevPrice)-1)*100", 0x02000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 10.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_ROCP() {
      return new FuncInfo(
         "ROCP", "Momentum Indicators", "Rate of change Percentage: (price-prevPrice)/prevPrice", 0x02000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 10.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_ROCR() {
      return new FuncInfo(
         "ROCR", "Momentum Indicators", "Rate of change ratio: (price/prevPrice)", 0x02000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 10.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000101)
         ));
   }

   private static FuncInfo f_ROCR100() {
      return new FuncInfo(
         "ROCR100", "Momentum Indicators", "Rate of change ratio 100 scale: (price/prevPrice)*100", 0x02000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 10.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000101)
         ));
   }

   private static FuncInfo f_ROGERSSATCHELL() {
      return new FuncInfo(
         "ROGERSSATCHELL", "Volatility Indicators", "Rogers-Satchell Volatility", 0x0200000C,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000010F)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Number of bars in the window", 10.0,
               new OptInputDomain.IntegerRange(1, 100000, 2, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInAnnualization", 0x00000000,
               "Annualization", "Periods per year; 1 leaves the per-bar figure", 252.0,
               new OptInputDomain.RealRange(0.0, 3e37, 2, 1.0, 365.0, 1.0))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_ROOFING() {
      return new FuncInfo(
         "ROOFING", "Cycle Indicators", "Ehlers Roofing Filter", 0x0A000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInLPPeriod", 0x00000000,
               "Low-Pass Period", "SuperSmoother critical period", 10.0,
               new OptInputDomain.IntegerRange(2, 10000, 5, 50, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInHPPeriod", 0x00000000,
               "High-Pass Period", "High-pass critical period", 48.0,
               new OptInputDomain.IntegerRange(3, 10000, 20, 250, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_RSI() {
      return new FuncInfo(
         "RSI", "Momentum Indicators", "Relative Strength Index", 0x0A000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_RVI() {
      return new FuncInfo(
         "RVI", "Volatility Indicators", "Relative Volatility Index", 0x0A000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period of the Wilder smoothing applied to both legs", 14.0,
               new OptInputDomain.IntegerRange(1, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInStdDevPeriod", 0x00000000,
               "StdDev Period", "Time period of the standard deviation", 10.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_RVIR() {
      return new FuncInfo(
         "RVIR", "Volatility Indicators", "Relative Volatility Index, refined high/low form", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period of the Wilder smoothing applied to both indices", 14.0,
               new OptInputDomain.IntegerRange(1, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInStdDevPeriod", 0x00000000,
               "StdDev Period", "Time period of the standard deviation", 10.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_RVOL() {
      return new FuncInfo(
         "RVOL", "Volume Indicators", "Relative Volume", 0x42000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceV", 0x00000710)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 20.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_SAR() {
      return new FuncInfo(
         "SAR", "Overlap Studies", "Parabolic SAR", 0x23000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInAcceleration", 0x00000000,
               "Acceleration Factor", "Acceleration Factor used up to the Maximum value", 0.02,
               new OptInputDomain.RealRange(0.0, 3e37, 4, 0.01, 0.2, 0.01)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInMaximum", 0x00000000,
               "AF Maximum", "Acceleration Factor Maximum value", 0.2,
               new OptInputDomain.RealRange(0.0, 3e37, 4, 0.2, 0.4, 0.01))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000008)
         ));
   }

   private static FuncInfo f_SAREXT() {
      return new FuncInfo(
         "SAREXT", "Overlap Studies", "Parabolic SAR - Extended", 0x23000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000706)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInStartValue", 0x00000000,
               "Start Value", "Start value and direction. 0 for Auto, >0 for Long, <0 for Short", 0.0,
               new OptInputDomain.RealRange(-3e37, 3e37, 4, 0.0, 0.0, 0.0)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInOffsetOnReverse", 0x00000000,
               "Offset on Reverse", "Percent offset added/removed to initial stop on short/long reversal", 0.0,
               new OptInputDomain.RealRange(0.0, 3e37, 4, 0.01, 0.15, 0.01)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInAccelerationInitLong", 0x00000000,
               "AF Init Long", "Acceleration Factor initial value for the Long direction", 0.02,
               new OptInputDomain.RealRange(0.0, 3e37, 4, 0.01, 0.19, 0.01)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInAccelerationLong", 0x00000000,
               "AF Long", "Acceleration Factor for the Long direction", 0.02,
               new OptInputDomain.RealRange(0.0, 3e37, 4, 0.01, 0.2, 0.01)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInAccelerationMaxLong", 0x00000000,
               "AF Max Long", "Acceleration Factor maximum value for the Long direction", 0.2,
               new OptInputDomain.RealRange(0.0, 3e37, 4, 0.2, 0.4, 0.01)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInAccelerationInitShort", 0x00000000,
               "AF Init Short", "Acceleration Factor initial value for the Short direction", 0.02,
               new OptInputDomain.RealRange(0.0, 3e37, 4, 0.01, 0.19, 0.01)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInAccelerationShort", 0x00000000,
               "AF Short", "Acceleration Factor for the Short direction", 0.02,
               new OptInputDomain.RealRange(0.0, 3e37, 4, 0.01, 0.2, 0.01)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInAccelerationMaxShort", 0x00000000,
               "AF Max Short", "Acceleration Factor maximum value for the Short direction", 0.2,
               new OptInputDomain.RealRange(0.0, 3e37, 4, 0.2, 0.4, 0.01))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000008)
         ));
   }

   private static FuncInfo f_SHARPE() {
      return new FuncInfo(
         "SHARPE", "Statistic Functions", "Rolling Sharpe Ratio", 0x42000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Number of returns in the window", 20.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInRiskFreeRate", 0x00000000,
               "Risk-Free Rate per Bar", "Risk-free return per bar", 0.0,
               new OptInputDomain.RealRange(-3e37, 3e37, 8, 0.0, 0.001, 0.0001)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInAnnualization", 0x00000000,
               "Annualization", "Bars per year", 252.0,
               new OptInputDomain.RealRange(0.0, 3e37, 2, 1.0, 365.0, 1.0))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_SI() {
      return new FuncInfo(
         "SI", "Momentum Indicators", "Wilder Swing Index", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceOHLC", 0x0000070F)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInLimitMove", 0x00000000,
               "Limit Move", "Largest one-bar price move the index is scaled against, in price units", 3.0,
               new OptInputDomain.RealRange(1e-8, 3e37, 4, 0.5, 30.0, 0.5))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_SIN() {
      return new FuncInfo(
         "SIN", "Math Transform", "Vector Trigonometric Sin", 0x02000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_SINH() {
      return new FuncInfo(
         "SINH", "Math Transform", "Vector Trigonometric Sinh", 0x42000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_SINWMA() {
      return new FuncInfo(
         "SINWMA", "Overlap Studies", "Sine Weighted Moving Average", 0x03000005,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_SKEW() {
      return new FuncInfo(
         "SKEW", "Statistic Functions", "Rolling Skewness", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(3, 100000, 10, 200, 5))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_SMA() {
      return new FuncInfo(
         "SMA", "Overlap Studies", "Simple Moving Average", 0x03000001,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_SMI() {
      return new FuncInfo(
         "SMI", "Momentum Indicators", "Stochastic Momentum Index", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Period of the high/low range", 13.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastPeriod", 0x00000000,
               "Fast Period", "Period of the second smoothing, applied to the first", 2.0,
               new OptInputDomain.IntegerRange(2, 100000, 2, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSlowPeriod", 0x00000000,
               "Slow Period", "Period of the first smoothing, applied to the raw momentum", 25.0,
               new OptInputDomain.IntegerRange(2, 100000, 2, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSignalPeriod", 0x00000000,
               "Signal Period", "Smoothing for the signal line (period length)", 9.0,
               new OptInputDomain.IntegerRange(2, 100000, 2, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outSMI", 0x00000701),
            new OutputInfo(OutputType.REAL, "outSMISignal", 0x00000704)
         ));
   }

   private static FuncInfo f_SORTINO() {
      return new FuncInfo(
         "SORTINO", "Statistic Functions", "Rolling Sortino Ratio", 0x42000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Number of returns in the window", 20.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInMAR", 0x00000000,
               "Minimum Acceptable Return per Bar", "Minimum acceptable return per bar", 0.0,
               new OptInputDomain.RealRange(-3e37, 3e37, 8, 0.0, 0.001, 0.0001)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInAnnualization", 0x00000000,
               "Annualization", "Bars per year", 252.0,
               new OptInputDomain.RealRange(0.0, 3e37, 2, 1.0, 365.0, 1.0))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_SQRT() {
      return new FuncInfo(
         "SQRT", "Math Transform", "Vector Square Root", 0x42000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000500)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_SQZMOM() {
      return new FuncInfo(
         "SQZMOM", "Momentum Indicators", "Squeeze Momentum and Level", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInBBPeriod", 0x00000000,
               "BB Period", "Period of the Bollinger Bands", 20.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInNbDev", 0x00000000,
               "Deviations", "Deviation multiplier for both Bollinger Bands", 2.0,
               new OptInputDomain.RealRange(0.0, 3e37, 2, 1.0, 3.0, 0.5)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInKCPeriod", 0x00000000,
               "KC Period", "Period of the Keltner Channel, and of the momentum regression", 20.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInFactorWide", 0x00000000,
               "Wide Factor", "Keltner width for the widest compression test", 2.0,
               new OptInputDomain.RealRange(0.0, 3e37, 1, 1.0, 3.0, 0.5)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInFactorNormal", 0x00000000,
               "Normal Factor", "Keltner width for the classic squeeze test", 1.5,
               new OptInputDomain.RealRange(0.0, 3e37, 1, 1.0, 3.0, 0.5)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInFactorNarrow", 0x00000000,
               "Narrow Factor", "Keltner width for the tightest compression test", 1.0,
               new OptInputDomain.RealRange(0.0, 3e37, 1, 0.5, 2.0, 0.5))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outMomentum", 0x00000710),
            new OutputInfo(OutputType.INTEGER, "outSqueeze", 0x00000701)
         ));
   }

   private static FuncInfo f_SSF() {
      return new FuncInfo(
         "SSF", "Overlap Studies", "Ehlers SuperSmoother Filter", 0x0B000005,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Critical period", 10.0,
               new OptInputDomain.IntegerRange(1, 10000, 5, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_STC() {
      return new FuncInfo(
         "STC", "Momentum Indicators", "Schaff Trend Cycle", 0x0A000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastPeriod", 0x00000000,
               "Fast Period", "Period of the fast EMA", 23.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSlowPeriod", 0x00000000,
               "Slow Period", "Period of the slow EMA", 50.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInCyclePeriod", 0x00000000,
               "Cycle Period", "Window of both stochastic stages", 10.0,
               new OptInputDomain.IntegerRange(2, 100000, 2, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_STDDEV() {
      return new FuncInfo(
         "STDDEV", "Statistic Functions", "Standard Deviation", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 5.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInNbDev", 0x00000000,
               "Deviations", "Nb of deviations", 1.0,
               new OptInputDomain.RealRange(-3e37, 3e37, 2, -2.0, 2.0, 0.2))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_STOCH() {
      return new FuncInfo(
         "STOCH", "Momentum Indicators", "Stochastic", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastK_Period", 0x00000000,
               "Fast-K Period", "Time period for building the Fast-K line", 5.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSlowK_Period", 0x00000000,
               "Slow-K Period", "Smoothing for making the Slow-K line. Usually set to 3", 3.0,
               new OptInputDomain.IntegerRange(1, 10000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInSlowK_MAType", 0x00000000,
               "Slow-K MA", "Type of Moving Average for Slow-K", 0.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF")))),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSlowD_Period", 0x00000000,
               "Slow-D Period", "Smoothing for making the Slow-D line", 3.0,
               new OptInputDomain.IntegerRange(1, 10000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInSlowD_MAType", 0x00000000,
               "Slow-D MA", "Type of Moving Average for Slow-D", 0.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF"))))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outSlowK", 0x00000701),
            new OutputInfo(OutputType.REAL, "outSlowD", 0x00000704)
         ));
   }

   private static FuncInfo f_STOCHF() {
      return new FuncInfo(
         "STOCHF", "Momentum Indicators", "Stochastic Fast", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastK_Period", 0x00000000,
               "Fast-K Period", "Time period for building the Fast-K line", 5.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastD_Period", 0x00000000,
               "Fast-D Period", "Smoothing for making the Fast-D line. Usually set to 3", 3.0,
               new OptInputDomain.IntegerRange(1, 10000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInFastD_MAType", 0x00000000,
               "Fast-D MA", "Type of Moving Average for Fast-D", 0.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF"))))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outFastK", 0x00000501),
            new OutputInfo(OutputType.REAL, "outFastD", 0x00000704)
         ));
   }

   private static FuncInfo f_STOCHRSI() {
      return new FuncInfo(
         "STOCHRSI", "Momentum Indicators", "Stochastic Relative Strength Index", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastK_Period", 0x00000000,
               "Fast-K Period", "Time period for building the Fast-K line", 5.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFastD_Period", 0x00000000,
               "Fast-D Period", "Smoothing for making the Fast-D line. Usually set to 3", 3.0,
               new OptInputDomain.IntegerRange(1, 10000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_LIST, "optInFastD_MAType", 0x00000000,
               "Fast-D MA", "Type of Moving Average for Fast-D", 0.0,
               new OptInputDomain.IntegerList(List.of(new OptInputDomain.NamedValue(0, "SMA"), new OptInputDomain.NamedValue(1, "EMA"), new OptInputDomain.NamedValue(2, "WMA"), new OptInputDomain.NamedValue(3, "DEMA"), new OptInputDomain.NamedValue(4, "TEMA"), new OptInputDomain.NamedValue(5, "TRIMA"), new OptInputDomain.NamedValue(6, "KAMA"), new OptInputDomain.NamedValue(7, "MAMA"), new OptInputDomain.NamedValue(8, "T3"), new OptInputDomain.NamedValue(9, "HMA"), new OptInputDomain.NamedValue(10, "DISABLED"), new OptInputDomain.NamedValue(11, "DEFAULT"), new OptInputDomain.NamedValue(12, "ZLEMA"), new OptInputDomain.NamedValue(13, "RMA"), new OptInputDomain.NamedValue(14, "VIDYA"), new OptInputDomain.NamedValue(15, "ALMA"), new OptInputDomain.NamedValue(16, "SSF"), new OptInputDomain.NamedValue(17, "USF"))))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outFastK", 0x00000501),
            new OutputInfo(OutputType.REAL, "outFastD", 0x00000704)
         ));
   }

   private static FuncInfo f_SUB() {
      return new FuncInfo(
         "SUB", "Math Operators", "Vector Arithmetic Subtraction", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal0", 0x00000700),
            new InputInfo(InputType.REAL, "inReal1", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_SUM() {
      return new FuncInfo(
         "SUM", "Math Operators", "Summation", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_SUPERTREND() {
      return new FuncInfo(
         "SUPERTREND", "Overlap Studies", "SuperTrend", 0x23000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period for the Average True Range", 10.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInMultiplier", 0x00000000,
               "Multiplier", "ATR multiplier for band width", 3.0,
               new OptInputDomain.RealRange(0.0, 3e37, 1, 1.0, 4.0, 0.5))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outSupertrend", 0x00020001),
            new OutputInfo(OutputType.INTEGER, "outTrend", 0x00000301)
         ));
   }

   private static FuncInfo f_SWAK_2PHP() {
      return new FuncInfo(
         "SWAK_2PHP", "Cycle Indicators", "Swiss Army Knife - Two-Pole High-Pass Filter", 0x0A000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Cutoff period", 20.0,
               new OptInputDomain.IntegerRange(2, 10000, 5, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_SWAK_BP() {
      return new FuncInfo(
         "SWAK_BP", "Cycle Indicators", "Swiss Army Knife - Band-Pass Filter", 0x0A000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Center period", 20.0,
               new OptInputDomain.IntegerRange(5, 2000, 5, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInDelta", 0x00000000,
               "Delta", "Half-bandwidth as a fraction of the center period", 0.1,
               new OptInputDomain.RealRange(0.05, 0.5, 2, 0.05, 0.5, 0.05))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_SWAK_BUTTER() {
      return new FuncInfo(
         "SWAK_BUTTER", "Overlap Studies", "Swiss Army Knife - Butterworth Filter", 0x0B000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Cutoff period", 20.0,
               new OptInputDomain.IntegerRange(2, 10000, 5, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_SWAK_GAUSS() {
      return new FuncInfo(
         "SWAK_GAUSS", "Overlap Studies", "Swiss Army Knife - Gaussian Filter", 0x0B000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Cutoff period", 20.0,
               new OptInputDomain.IntegerRange(2, 10000, 5, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_SWAK_HP() {
      return new FuncInfo(
         "SWAK_HP", "Cycle Indicators", "Swiss Army Knife - High-Pass Filter", 0x0A000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Cutoff period", 20.0,
               new OptInputDomain.IntegerRange(5, 100000, 5, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_SWMA() {
      return new FuncInfo(
         "SWMA", "Overlap Studies", "Symmetrically Weighted Moving Average", 0x03000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_T3() {
      return new FuncInfo(
         "T3", "Overlap Studies", "Triple Exponential Moving Average (T3)", 0x0B000001,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 5.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInVFactor", 0x00000000,
               "Volume Factor", "Volume Factor", 0.7,
               new OptInputDomain.RealRange(0.0, 1.0, 2, 0.01, 1.0, 0.05))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_TAN() {
      return new FuncInfo(
         "TAN", "Math Transform", "Vector Trigonometric Tan", 0x02000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_TANH() {
      return new FuncInfo(
         "TANH", "Math Transform", "Vector Trigonometric Tanh", 0x02000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_TEMA() {
      return new FuncInfo(
         "TEMA", "Overlap Studies", "Triple Exponential Moving Average", 0x03000001,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_TRANGE() {
      return new FuncInfo(
         "TRANGE", "Volatility Indicators", "True Range", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_TRIMA() {
      return new FuncInfo(
         "TRIMA", "Overlap Studies", "Triangular Moving Average", 0x03000001,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_TRIX() {
      return new FuncInfo(
         "TRIX", "Momentum Indicators", "1-day Rate-Of-Change (ROC) of a Triple Smooth EMA", 0x02000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_TSF() {
      return new FuncInfo(
         "TSF", "Statistic Functions", "Time Series Forecast", 0x03000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_TSI() {
      return new FuncInfo(
         "TSI", "Momentum Indicators", "True Strength Index", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInFirstPeriod", 0x00000000,
               "First Smoothing Period", "Period of the first smoothing, applied to the raw momentum", 25.0,
               new OptInputDomain.IntegerRange(2, 100000, 2, 100, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSecondPeriod", 0x00000000,
               "Second Smoothing Period", "Period of the second smoothing, applied to the first", 13.0,
               new OptInputDomain.IntegerRange(2, 100000, 2, 50, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_TYPPRICE() {
      return new FuncInfo(
         "TYPPRICE", "Price Transform", "Typical Price", 0x03000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_ULCER() {
      return new FuncInfo(
         "ULCER", "Volatility Indicators", "Ulcer Index", 0x02000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 10000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_ULCER_ROLL() {
      return new FuncInfo(
         "ULCER_ROLL", "Volatility Indicators", "Ulcer Index, rolling high", 0x02000008,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000100)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 10000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_ULTOSC() {
      return new FuncInfo(
         "ULTOSC", "Momentum Indicators", "Ultimate Oscillator", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod1", 0x00000000,
               "First Period", "Number of bars for 1st period.", 7.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod2", 0x00000000,
               "Second Period", "Number of bars fro 2nd period", 14.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod3", 0x00000000,
               "Third Period", "Number of bars for 3rd period", 28.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_UNIOSC() {
      return new FuncInfo(
         "UNIOSC", "Momentum Indicators", "Ehlers Universal Oscillator", 0x0A000004,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Band edge", 20.0,
               new OptInputDomain.IntegerRange(2, 2000, 5, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_USF() {
      return new FuncInfo(
         "USF", "Overlap Studies", "Ehlers Ultimate Smoother", 0x0B000005,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Critical period", 20.0,
               new OptInputDomain.IntegerRange(1, 10000, 5, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_VAR() {
      return new FuncInfo(
         "VAR", "Statistic Functions", "Variance", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 5.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInNbDev", 0x00000000,
               "Deviations", "Nb of deviations", 1.0,
               new OptInputDomain.RealRange(-3e37, 3e37, 2, -2.0, 2.0, 0.2))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_VHF() {
      return new FuncInfo(
         "VHF", "Momentum Indicators", "Vertical Horizontal Filter", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 28.0,
               new OptInputDomain.IntegerRange(2, 100000, 14, 56, 7))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000501)
         ));
   }

   private static FuncInfo f_VIDYA() {
      return new FuncInfo(
         "VIDYA", "Overlap Studies", "Variable Index Dynamic Average", 0x0B000001,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "EMA-equivalent smoothing period, alpha = 2/(n+1)", 12.0,
               new OptInputDomain.IntegerRange(1, 100000, 4, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInCMOPeriod", 0x00000000,
               "CMO Period", "Period of the unsmoothed CMO that scales alpha", 9.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_VORTEX() {
      return new FuncInfo(
         "VORTEX", "Momentum Indicators", "Vortex Indicator", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Number of bars in the rolling sums", 14.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outPlusVI", 0x00000501),
            new OutputInfo(OutputType.REAL, "outMinusVI", 0x00000501)
         ));
   }

   private static FuncInfo f_VWAP() {
      return new FuncInfo(
         "VWAP", "Volume Indicators", "Volume Weighted Average Price", 0x23000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLCV", 0x0000071E)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_VWMA() {
      return new FuncInfo(
         "VWMA", "Overlap Studies", "Volume Weighted Moving Average", 0x43000001,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700),
            new InputInfo(InputType.PRICE, "inPriceV", 0x00000710)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_WAD() {
      return new FuncInfo(
         "WAD", "Momentum Indicators", "Williams' Accumulation/Distribution", 0x22000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

   private static FuncInfo f_WAVETREND() {
      return new FuncInfo(
         "WAVETREND", "Momentum Indicators", "WaveTrend Oscillator", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInChannelPeriod", 0x00000000,
               "Channel Period", "Period of the price channel, used by both the average and the deviation", 10.0,
               new OptInputDomain.IntegerRange(2, 100000, 2, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInAveragePeriod", 0x00000000,
               "Average Period", "Smoothing for the oscillator line", 21.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInSignalPeriod", 0x00000000,
               "Signal Period", "Simple average of the oscillator line, making the signal line", 4.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 50, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outWT1", 0x00000701),
            new OutputInfo(OutputType.REAL, "outWT2", 0x00000704)
         ));
   }

   private static FuncInfo f_WCLPRICE() {
      return new FuncInfo(
         "WCLPRICE", "Price Transform", "Weighted Close Price", 0x03000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_WILLR() {
      return new FuncInfo(
         "WILLR", "Momentum Indicators", "Williams' %R", 0x02000000,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHLC", 0x0000070E)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 14.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000601)
         ));
   }

   private static FuncInfo f_WMA() {
      return new FuncInfo(
         "WMA", "Overlap Studies", "Weighted Moving Average", 0x03000001,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_ZIGZAG() {
      return new FuncInfo(
         "ZIGZAG", "Overlap Studies", "Zig Zag", 0x23000008,
         List.of(
            new InputInfo(InputType.PRICE, "inPriceHL", 0x00000106)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.REAL_RANGE, "optInSensitivity", 0x00100000,
               "Sensitivity", "Minimum move away from the current extreme that reverses the leg, in percent", 5.0,
               new OptInputDomain.RealRange(0.0, 100.0, 2, 1.0, 20.0, 1.0)),
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInMinTrendLength", 0x00000000,
               "Minimum Trend Length", "Minimum number of bars between two pivots", 1.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 20, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outZigZag", 0x00000001),
            new OutputInfo(OutputType.INTEGER, "outTrend", 0x00000301),
            new OutputInfo(OutputType.INTEGER, "outPivotIdx", 0x00010001)
         ));
   }

   private static FuncInfo f_ZLEMA() {
      return new FuncInfo(
         "ZLEMA", "Overlap Studies", "Zero-Lag Exponential Moving Average", 0x03000001,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 30.0,
               new OptInputDomain.IntegerRange(1, 100000, 1, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000001)
         ));
   }

   private static FuncInfo f_ZSCORE() {
      return new FuncInfo(
         "ZSCORE", "Statistic Functions", "Z-Score", 0x02000000,
         List.of(
            new InputInfo(InputType.REAL, "inReal", 0x00000700)
         ),
         List.of(
            new OptInputInfo(
               OptInputType.INTEGER_RANGE, "optInTimePeriod", 0x00000000,
               "Time Period", "Time period", 20.0,
               new OptInputDomain.IntegerRange(2, 100000, 4, 200, 1))
         ),
         List.of(
            new OutputInfo(OutputType.REAL, "outReal", 0x00000701)
         ));
   }

}
