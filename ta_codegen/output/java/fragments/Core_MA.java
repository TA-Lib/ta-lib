/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  112400 MF   Template creation.
 *  022203 MF   Add MAMA
 *  040503 MF   Add T3
 *  052603 MF   Adapt code to compile with .NET Managed C++
 *  111603 MF   Allow period of 1. Just copy input into output.
 *  060907 MF   Use TA_SMA/TA_EMA instead of internal implementation.
 *  072226 MF,CC Add HMA (issue #139).
 *  072426 MF,CC TA_MAType_DISABLED: period-independent identity copy (issue #93).
 *  090426 MF,CC Add ZLEMA (issue #347).
 *  090426 MF,CC Add RMA (issue #348).
 *  092926 MF,CC Add VIDYA (issue #474).
 *  092926 MF,CC Add ALMA (issue #475).
 *  101926 MF,CC MAMA: FAMA goes to a scratch buffer (issue #552).
 *  112326 MF,CC Add SSF (issue #609).
 *  122226 MF,CC Add USF (issue #752).
 */

   /**
    * Number of leading input bars {@link Core#ma} consumes before it can
    * produce its first value.
    * <p>Equivalently, the index of the first bar with a value when the whole
    * series is requested. Feed at least {@code lookback + 1} bars to get any
    * output.
    *
    * @param optInTimePeriod Averaging window length (default 30; range
    *        1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInMAType Which moving-average algorithm to dispatch to (default
    *        0 = SMA; values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA,
    *        7=MAMA, 8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA,
    *        15=ALMA, 16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @return The lookback, or {@code -1} if a parameter is out of range.
    */
   public int maLookback( int optInTimePeriod, MAType optInMAType )
   {
      if( optInMAType == null ) {
         return -1;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 10000 ) {
         return -1;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      int retValue;
      if( optInTimePeriod <= 1 || optInMAType == MAType.DISABLED ) {
         return 0 ;
      }
      switch( optInMAType )
      {
      case SMA:
         retValue = smaLookback(optInTimePeriod);
         break;
      case EMA:
         retValue = emaLookback(optInTimePeriod);
         break;
      case WMA:
         retValue = wmaLookback(optInTimePeriod);
         break;
      case DEMA:
         retValue = demaLookback(optInTimePeriod);
         break;
      case TEMA:
         retValue = temaLookback(optInTimePeriod);
         break;
      case TRIMA:
         retValue = trimaLookback(optInTimePeriod);
         break;
      case KAMA:
         retValue = kamaLookback(optInTimePeriod);
         break;
      case MAMA:
         retValue = mamaLookback(0.5, 0.05);
         break;
      case T3:
         retValue = t3Lookback(optInTimePeriod, 0.7);
         break;
      case HMA:
         retValue = hmaLookback(optInTimePeriod);
         break;
      case ZLEMA:
         retValue = zlemaLookback(optInTimePeriod);
         break;
      case RMA:
         retValue = rmaLookback(optInTimePeriod);
         break;
      case VIDYA:
         retValue = vidyaLookback(optInTimePeriod, (3 * optInTimePeriod + 2) / 4);
         break;
      case ALMA:
         retValue = almaLookback(optInTimePeriod, 6.0, 0.85);
         break;
      case SSF:
         retValue = ssfLookback(optInTimePeriod);
         break;
      case USF:
         retValue = usfLookback(optInTimePeriod);
         break;
      default:
         retValue = 0;
         break;
      }
      return retValue ;

   }
   /**
    * How many bars ahead (positive) or behind (negative) of the bar that
    * computed it a chart draws one output of {@link Core#ma}.
    * <p>Every output of this function is drawn at its own bar, so the answer is
    * 0.
    *
    * @param optInTimePeriod Averaging window length (default 30; range
    *        1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInMAType Which moving-average algorithm to dispatch to (default
    *        0 = SMA; values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA,
    *        7=MAMA, 8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA,
    *        15=ALMA, 16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @param outputIdx Position of the output in the batch signature, from 0.
    * @return The display shift, or {@code Integer.MIN_VALUE} if a parameter is
    *        out of range or the index names no output.
    */
   public int maDisplayShift( int optInTimePeriod, MAType optInMAType, int outputIdx )
   {
      if( maLookback( optInTimePeriod, optInMAType ) < 0 ) {
         return Integer.MIN_VALUE;
      }
      if( outputIdx < 0 || outputIdx >= 1 ) {
         return Integer.MIN_VALUE;
      }
      return 0;
   }
   RetCode maImpl( int startIdx,
                   int endIdx,
                   double inReal[],
                   int optInTimePeriod,
                   MAType optInMAType,
                   MInteger outBegIdx,
                   MInteger outNBElement,
                   double outReal[] )
   {
      double[] famaScratch;
      RetCode retCode;
      int nbElement;
      int outIdx;
      int todayIdx;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      /* Nothing to produce: the range ends before the lookback. Answer here
       * rather than forwarding.
       *
       * The VALUE is the same either way: ma_lookback returns exactly the lookback
       * the arm's callee computes for itself, from the same arguments the arm
       * passes it, and every callee clamps startIdx to that lookback and yields
       * 0,0 without reading. What changes is whose frame answers, and that is
       * visible to one caller only - the zero-length no-I/O probe. It hands the
       * body empty arrays on this range to check that nothing is read; forwarding
       * makes the callee's PUBLIC input bound (endIdx + 1 elements, no
       * sub-lookback escape) answer TA_BAD_PARAM before any array is reached, so
       * the probe cannot tell "read nothing" from "never ran". ma was the last
       * core withheld from that sweep for exactly this reason; apo, bbands, ppo,
       * pvo and stddev already carried this guard. No legitimate caller is
       * affected: ma's own public tier already requires endIdx + 1 input elements,
       * and on this range the callee's OUTPUT bound is 0, so a caller sizing by
       * the published formula was never rejected by it.
       *
       * It cannot mask a TA_BAD_PARAM. An optInMAType outside the enum is refused
       * by the generated entry point above this guard. An in-range member with no
       * arm here would reach ma_lookback's own default and get 0, and 0 > endIdx
       * is false for every endIdx the entry point admits, so control still reaches
       * the switch and still answers TA_BAD_PARAM. The identity path below is out
       * of the guard's reach for the same reason - its lookback is 0.
       */
      if( maLookback(optInTimePeriod, optInMAType) > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      /* No-smoothing identity: period 1 (every MA type) or the explicit
       * TA_MAType_DISABLED (any period, issue #93). One copy path, lookback 0.
       */
      if( optInTimePeriod == 1 || optInMAType == MAType.DISABLED ) {
         nbElement = endIdx - startIdx + 1;
         outNBElement.value = nbElement;
         for( todayIdx = startIdx, outIdx = 0; outIdx < nbElement; outIdx += 1, todayIdx += 1 ) {
            outReal[outIdx] = inReal[todayIdx];
         }
         outBegIdx.value = startIdx;
         return RetCode.SUCCESS ;
      }
      /* Simply forward the job to the corresponding TA function. */
      switch( optInMAType )
      {
      case SMA:
         OutRange _xr0 = sma(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr0.begIdx();
         outNBElement.value = _xr0.count();
         retCode = RetCode.SUCCESS;
         break;
      case EMA:
         OutRange _xr1 = ema(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr1.begIdx();
         outNBElement.value = _xr1.count();
         retCode = RetCode.SUCCESS;
         break;
      case WMA:
         OutRange _xr2 = wma(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr2.begIdx();
         outNBElement.value = _xr2.count();
         retCode = RetCode.SUCCESS;
         break;
      case DEMA:
         OutRange _xr3 = dema(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr3.begIdx();
         outNBElement.value = _xr3.count();
         retCode = RetCode.SUCCESS;
         break;
      case TEMA:
         OutRange _xr4 = tema(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr4.begIdx();
         outNBElement.value = _xr4.count();
         retCode = RetCode.SUCCESS;
         break;
      case TRIMA:
         OutRange _xr5 = trima(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr5.begIdx();
         outNBElement.value = _xr5.count();
         retCode = RetCode.SUCCESS;
         break;
      case KAMA:
         OutRange _xr6 = kama(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr6.begIdx();
         outNBElement.value = _xr6.count();
         retCode = RetCode.SUCCESS;
         break;
      case MAMA:
         /* The optInTimePeriod is ignored. */
         famaScratch = new double[(int)((endIdx - startIdx + 1) * 1)];
         OutRange _xr7 = mama(startIdx, endIdx, inReal, 0.5, 0.05, outReal, famaScratch);
         outBegIdx.value = _xr7.begIdx();
         outNBElement.value = _xr7.count();
         retCode = RetCode.SUCCESS;
         break;
      case T3:
         OutRange _xr8 = t3(startIdx, endIdx, inReal, optInTimePeriod, 0.7, outReal);
         outBegIdx.value = _xr8.begIdx();
         outNBElement.value = _xr8.count();
         retCode = RetCode.SUCCESS;
         break;
      case HMA:
         OutRange _xr9 = hma(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr9.begIdx();
         outNBElement.value = _xr9.count();
         retCode = RetCode.SUCCESS;
         break;
      case ZLEMA:
         OutRange _xr10 = zlema(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr10.begIdx();
         outNBElement.value = _xr10.count();
         retCode = RetCode.SUCCESS;
         break;
      case RMA:
         OutRange _xr11 = rma(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr11.begIdx();
         outNBElement.value = _xr11.count();
         retCode = RetCode.SUCCESS;
         break;
      case VIDYA:
         /* The one period is the EMA length; the CMO period is round(3n/4),
          * Chande's 12:9 ratio.
          */
         OutRange _xr12 = vidya(startIdx, endIdx, inReal, optInTimePeriod, (3 * optInTimePeriod + 2) / 4, outReal);
         outBegIdx.value = _xr12.begIdx();
         outNBElement.value = _xr12.count();
         retCode = RetCode.SUCCESS;
         break;
      case ALMA:
         OutRange _xr13 = alma(startIdx, endIdx, inReal, optInTimePeriod, 6.0, 0.85, outReal);
         outBegIdx.value = _xr13.begIdx();
         outNBElement.value = _xr13.count();
         retCode = RetCode.SUCCESS;
         break;
      case SSF:
         OutRange _xr14 = ssf(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr14.begIdx();
         outNBElement.value = _xr14.count();
         retCode = RetCode.SUCCESS;
         break;
      case USF:
         OutRange _xr15 = usf(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr15.begIdx();
         outNBElement.value = _xr15.count();
         retCode = RetCode.SUCCESS;
         break;
      default:
         retCode = RetCode.BAD_PARAM;
         break;
      }
      return retCode ;
   }
   RetCode maImpl( int startIdx,
                   int endIdx,
                   float inReal[],
                   int optInTimePeriod,
                   MAType optInMAType,
                   MInteger outBegIdx,
                   MInteger outNBElement,
                   double outReal[] )
   {
      double[] famaScratch;
      RetCode retCode;
      int nbElement;
      int outIdx;
      int todayIdx;
      if( (startIdx < 0) || (startIdx > INDEX_MAX) ) {
         return RetCode.OUT_OF_RANGE_START_INDEX ;
      }
      if( (endIdx < 0) || (endIdx > INDEX_MAX) || (endIdx < startIdx)) {
         return RetCode.OUT_OF_RANGE_END_INDEX ;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      if( maLookback(optInTimePeriod, optInMAType) > endIdx ) {
         outBegIdx.value = 0;
         outNBElement.value = 0;
         return RetCode.SUCCESS ;
      }
      if( optInTimePeriod == 1 || optInMAType == MAType.DISABLED ) {
         nbElement = endIdx - startIdx + 1;
         outNBElement.value = nbElement;
         for( todayIdx = startIdx, outIdx = 0; outIdx < nbElement; outIdx += 1, todayIdx += 1 ) {
            outReal[outIdx] = (double)inReal[todayIdx];
         }
         outBegIdx.value = startIdx;
         return RetCode.SUCCESS ;
      }
      switch( optInMAType )
      {
      case SMA:
         OutRange _xr0 = sma(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr0.begIdx();
         outNBElement.value = _xr0.count();
         retCode = RetCode.SUCCESS;
         break;
      case EMA:
         OutRange _xr1 = ema(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr1.begIdx();
         outNBElement.value = _xr1.count();
         retCode = RetCode.SUCCESS;
         break;
      case WMA:
         OutRange _xr2 = wma(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr2.begIdx();
         outNBElement.value = _xr2.count();
         retCode = RetCode.SUCCESS;
         break;
      case DEMA:
         OutRange _xr3 = dema(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr3.begIdx();
         outNBElement.value = _xr3.count();
         retCode = RetCode.SUCCESS;
         break;
      case TEMA:
         OutRange _xr4 = tema(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr4.begIdx();
         outNBElement.value = _xr4.count();
         retCode = RetCode.SUCCESS;
         break;
      case TRIMA:
         OutRange _xr5 = trima(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr5.begIdx();
         outNBElement.value = _xr5.count();
         retCode = RetCode.SUCCESS;
         break;
      case KAMA:
         OutRange _xr6 = kama(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr6.begIdx();
         outNBElement.value = _xr6.count();
         retCode = RetCode.SUCCESS;
         break;
      case MAMA:
         famaScratch = new double[(int)((endIdx - startIdx + 1) * 1)];
         OutRange _xr7 = mama(startIdx, endIdx, inReal, 0.5, 0.05, outReal, famaScratch);
         outBegIdx.value = _xr7.begIdx();
         outNBElement.value = _xr7.count();
         retCode = RetCode.SUCCESS;
         break;
      case T3:
         OutRange _xr8 = t3(startIdx, endIdx, inReal, optInTimePeriod, 0.7, outReal);
         outBegIdx.value = _xr8.begIdx();
         outNBElement.value = _xr8.count();
         retCode = RetCode.SUCCESS;
         break;
      case HMA:
         OutRange _xr9 = hma(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr9.begIdx();
         outNBElement.value = _xr9.count();
         retCode = RetCode.SUCCESS;
         break;
      case ZLEMA:
         OutRange _xr10 = zlema(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr10.begIdx();
         outNBElement.value = _xr10.count();
         retCode = RetCode.SUCCESS;
         break;
      case RMA:
         OutRange _xr11 = rma(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr11.begIdx();
         outNBElement.value = _xr11.count();
         retCode = RetCode.SUCCESS;
         break;
      case VIDYA:
         OutRange _xr12 = vidya(startIdx, endIdx, inReal, optInTimePeriod, (3 * optInTimePeriod + 2) / 4, outReal);
         outBegIdx.value = _xr12.begIdx();
         outNBElement.value = _xr12.count();
         retCode = RetCode.SUCCESS;
         break;
      case ALMA:
         OutRange _xr13 = alma(startIdx, endIdx, inReal, optInTimePeriod, 6.0, 0.85, outReal);
         outBegIdx.value = _xr13.begIdx();
         outNBElement.value = _xr13.count();
         retCode = RetCode.SUCCESS;
         break;
      case SSF:
         OutRange _xr14 = ssf(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr14.begIdx();
         outNBElement.value = _xr14.count();
         retCode = RetCode.SUCCESS;
         break;
      case USF:
         OutRange _xr15 = usf(startIdx, endIdx, inReal, optInTimePeriod, outReal);
         outBegIdx.value = _xr15.begIdx();
         outNBElement.value = _xr15.count();
         retCode = RetCode.SUCCESS;
         break;
      default:
         retCode = RetCode.BAD_PARAM;
         break;
      }
      return retCode ;
   }
   /**
    * Generic moving-average dispatcher that forwards the job to the MA
    * implementation selected by optInMAType. Single uniform interface over all
    * TA-Lib moving averages.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/ma">ta-lib.org/functions/ma</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>A period of 1 performs no smoothing for every MAType: the output is a copy of the input.</li>
    * <li>{@code TA_MAType_DISABLED} bypasses smoothing explicitly, for any period: the output is a copy of the input with a lookback of 0. Every function that takes an MAType parameter accepts it.</li>
    * <li>{@code TA_MAType_DEFAULT} selects the documented default of the parameter it is passed to — SMA here, EMA for APO, PPO and PVO. Every function that takes an MAType parameter accepts it.</li>
    * </ul>
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#maLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Series to average.
    * @param optInTimePeriod Averaging window length (default 30; range
    *        1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInMAType Which moving-average algorithm to dispatch to (default
    *        0 = SMA; values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA,
    *        7=MAMA, 8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA,
    *        15=ALMA, 16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @param outReal Selected moving average of the input. Must hold at least
    *        {@code endIdx - max(startIdx, maLookback(...)) + 1} values, and never be
    *        empty: an empty array is an absent output.
    * @return The range written: {@code begIdx} is the first bar with a value,
    *        {@code count} how many were written.
    * @throws IndexOutOfBoundsException if {@code startIdx} or {@code endIdx} is
    *        negative or above {@link Core#INDEX_MAX}, or {@code endIdx < startIdx}.
    * @throws IllegalArgumentException if an optional parameter is outside its
    *        documented range, two outputs share one array, or an array is absent or
    *        too short for the range requested — any input this function
    *        <i>declares</i> that does not reach {@code endIdx}, or an output that
    *        cannot hold the values produced. Declared, not read: a few candlestick
    *        patterns take an OHLC series they never index, and it is required all the
    *        same. Checked before anything is written, so a rejected call leaves every
    *        buffer untouched.
    *
    * @see Core#sma
    * @see Core#ema
    * @see Core#wma
    * @see Core#dema
    * @see Core#tema
    * @see Core#trima
    * @see Core#kama
    * @see Core#mama
    * @see Core#t3
    * @see Core#hma
    * @see Core#zlema
    * @see Core#rma
    * @see Core#vidya
    * @see Core#alma
    * @see Core#ssf
    * @see Core#usf
    */
   public OutRange ma( int startIdx,
                       int endIdx,
                       double inReal[],
                       int optInTimePeriod,
                       MAType optInMAType,
                       double outReal[] )
   {
      requireIndexRange("MA", startIdx, endIdx);
      requireArgument("MA", "optInMAType", optInMAType);
      int guardStart = clampedStart("MA", startIdx, maLookback(optInTimePeriod, optInMAType));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("MA", "inReal", inReal, guardInLen);
      requireLength("MA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = maImpl(startIdx, endIdx, inReal, optInTimePeriod, optInMAType, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("MA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
   /**
    * Generic moving-average dispatcher that forwards the job to the MA
    * implementation selected by optInMAType. Single uniform interface over all
    * TA-Lib moving averages.
    * <p>Formula and more info at <a
    * href="https://ta-lib.org/functions/ma">ta-lib.org/functions/ma</a>.
    * <p><b>Notes</b>
    * <ul>
    * <li>A period of 1 performs no smoothing for every MAType: the output is a copy of the input.</li>
    * <li>{@code TA_MAType_DISABLED} bypasses smoothing explicitly, for any period: the output is a copy of the input with a lookback of 0. Every function that takes an MAType parameter accepts it.</li>
    * <li>{@code TA_MAType_DEFAULT} selects the documented default of the parameter it is passed to — SMA here, EMA for APO, PPO and PVO. Every function that takes an MAType parameter accepts it.</li>
    * </ul>
    * <p>This is the {@code float[]} overload. The arithmetic is performed in
    * {@code double} before being written to the {@code double[]} output, so a
    * result beyond {@code float} range is still representable.
    * <p>Values are written only where the indicator is defined. The returned
    * {@link OutRange} says where they start and how many there are, and the
    * library never pads with NaN. A valid range that ends before
    * {@link Core#maLookback} is a <b>success with no values</b>
    * ({@code count() == 0}), not an error.
    *
    * @param startIdx First bar of the requested range (inclusive).
    * @param endIdx Last bar of the requested range (inclusive).
    * @param inReal Series to average.
    * @param optInTimePeriod Averaging window length (default 30; range
    *        1..10000; {@code Integer.MIN_VALUE} selects the default).
    * @param optInMAType Which moving-average algorithm to dispatch to (default
    *        0 = SMA; values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA,
    *        7=MAMA, 8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA,
    *        15=ALMA, 16=SSF, 17=USF; {@code MAType.DEFAULT} selects the default).
    * @param outReal Selected moving average of the input. Must hold at least
    *        {@code endIdx - max(startIdx, maLookback(...)) + 1} values, and never be
    *        empty: an empty array is an absent output.
    * @return The range written: {@code begIdx} is the first bar with a value,
    *        {@code count} how many were written.
    * @throws IndexOutOfBoundsException if {@code startIdx} or {@code endIdx} is
    *        negative or above {@link Core#INDEX_MAX}, or {@code endIdx < startIdx}.
    * @throws IllegalArgumentException if an optional parameter is outside its
    *        documented range, two outputs share one array, or an array is absent or
    *        too short for the range requested — any input this function
    *        <i>declares</i> that does not reach {@code endIdx}, or an output that
    *        cannot hold the values produced. Declared, not read: a few candlestick
    *        patterns take an OHLC series they never index, and it is required all the
    *        same. Checked before anything is written, so a rejected call leaves every
    *        buffer untouched.
    *
    * @see Core#sma
    * @see Core#ema
    * @see Core#wma
    * @see Core#dema
    * @see Core#tema
    * @see Core#trima
    * @see Core#kama
    * @see Core#mama
    * @see Core#t3
    * @see Core#hma
    * @see Core#zlema
    * @see Core#rma
    * @see Core#vidya
    * @see Core#alma
    * @see Core#ssf
    * @see Core#usf
    */
   public OutRange ma( int startIdx,
                       int endIdx,
                       float inReal[],
                       int optInTimePeriod,
                       MAType optInMAType,
                       double outReal[] )
   {
      requireIndexRange("MA", startIdx, endIdx);
      requireArgument("MA", "optInMAType", optInMAType);
      int guardStart = clampedStart("MA", startIdx, maLookback(optInTimePeriod, optInMAType));
      int guardInLen = endIdx + 1;
      int guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
      requireLength("MA", "inReal", inReal, guardInLen);
      requireLength("MA", "outReal", outReal, guardOutLen);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = maImpl(startIdx, endIdx, inReal, optInTimePeriod, optInMAType, outBegIdx, outNBElement, outReal);
      if( retCode != RetCode.SUCCESS ) {
         throw failure("MA", retCode);
      }
      return new OutRange(outBegIdx.value, outNBElement.value);
   }
/**** Streaming API *****/

   /**
    * A live MA stream (unrelated to {@code java.util.stream}): one value per
    * closed bar, bit-identical to {@link Core#ma} over the same series.
    * Open with {@link Core#maOpen}; there is no close — the handle is
    * ordinary heap state, unreferenced handles are simply garbage-collected.
    * <p>Concurrency: a handle is single-writer — {@code update}, {@code peek},
    * {@code value} and {@code clone} must not race with an {@code update} on
    * the same handle. With no concurrent {@code update}, {@code peek}/
    * {@code value}/{@code clone} never write the stream and may be called
    * concurrently after safe publication. Independent streams (a
    * {@code clone()} result included) are fully independent.
    * <p>Not serializable by design: to checkpoint, retain the history and
    * re-open — the result is bit-identical by contract.
    */
   public static final class MaStream {
      private Core core;
      private int optInTimePeriod;
      private MAType optInMAType;
      private double cur_outReal;
      // The sub-stream optInMAType picked at open, and its arm's tag, which every
      // per-bar frame routes on; null and -1 on the identity path.
      private Object sub;
      private int arm;
      private int outRangeBegIdx;
      private int left;

      private MaStream( Core core ) { this.core = core; }

      /**
       * The bars this stream has an output for, in the input series'
       * coordinates: {@code [begIdx, begIdx + count)}.
       * <p>It is what {@link Core#ma} reports over the same bars: the
       * opener sets it to {@code (lookback, historyLen - lookback)}, every
       * accepted {@code update} adds one to the count — a rejected one
       * changes nothing, and neither does {@code peek} — and
       * {@code clone()} carries it verbatim. A plain
       * {@code open} hands back only the last value, a subset of this range,
       * because the caller chose not to take the fill.
       * <p>The last bar it can reach is {@link Core#INDEX_MAX}; past that
       * {@code update} and {@code advance} throw
       * {@link IndexOutOfBoundsException}.
       */
      public OutRange outRange() { return new OutRange(outRangeBegIdx, INDEX_MAX + 1 - outRangeBegIdx - left); }

      /**
       * Count one bar this stream was not fed: {@link #outRange()} advances
       * by one and nothing else moves — {@link #value()} keeps answering the previous
       * output, which is this bar's output too.
       * <p>For a bar the caller leaves out: one an {@code update} rejected
       * and that will not be re-fed, or a session with no print. Without it
       * two handles on one feed drift a bar apart when only one of them skips.
       * <p>Throws {@link IndexOutOfBoundsException} once {@link #outRange()}
       * has reached bar {@link Core#INDEX_MAX}, the last one the batch tier
       * can address and the last this handle will count. {@code update}
       * throws the same there.
       */
      public void advance() {
         if( this.left <= 0 )
            throw failure("MA advance", RetCode.OUT_OF_RANGE_END_INDEX);
         this.left--;
      }

      private MaStream( MaStream other ) {
         this.core = other.core;
         this.optInTimePeriod = other.optInTimePeriod;
         this.optInMAType = other.optInMAType;
         this.cur_outReal = other.cur_outReal;
         this.arm = other.arm;
         if( other.sub == null ) {
            this.sub = null;
         } else {
            switch( this.optInMAType )
            {
            case SMA:
               this.sub = new SmaStream((SmaStream) other.sub);
               break;
            case EMA:
               this.sub = new EmaStream((EmaStream) other.sub);
               break;
            case WMA:
               this.sub = new WmaStream((WmaStream) other.sub);
               break;
            case DEMA:
               this.sub = new DemaStream((DemaStream) other.sub);
               break;
            case TEMA:
               this.sub = new TemaStream((TemaStream) other.sub);
               break;
            case TRIMA:
               this.sub = new TrimaStream((TrimaStream) other.sub);
               break;
            case KAMA:
               this.sub = new KamaStream((KamaStream) other.sub);
               break;
            case MAMA:
               this.sub = new MamaStream((MamaStream) other.sub);
               break;
            case T3:
               this.sub = new T3Stream((T3Stream) other.sub);
               break;
            case HMA:
               this.sub = new HmaStream((HmaStream) other.sub);
               break;
            case ZLEMA:
               this.sub = new ZlemaStream((ZlemaStream) other.sub);
               break;
            case RMA:
               this.sub = new RmaStream((RmaStream) other.sub);
               break;
            case VIDYA:
               this.sub = new VidyaStream((VidyaStream) other.sub);
               break;
            case ALMA:
               this.sub = new AlmaStream((AlmaStream) other.sub);
               break;
            case SSF:
               this.sub = new SsfStream((SsfStream) other.sub);
               break;
            case USF:
               this.sub = new UsfStream((UsfStream) other.sub);
               break;
            default:
               throw new IllegalStateException("unreachable: open rejects arms without a sub-stream");
            }
         }
         this.outRangeBegIdx = other.outRangeBegIdx;
         this.left = other.left;
      }

      /**
       * Commit one closed bar, returning the new current value.
       * <p>Throws {@link IllegalArgumentException} if any bar value is not
       * finite (NaN or an infinity). That check runs before anything is
       * written, so nothing moves — {@link #outRange()} included — and
       * {@link #value()} still answers the previous value. Re-feed the bar when a
       * corrected value arrives, or call {@link #advance()} to count it and
       * carry on; two handles on one feed drift a bar apart if neither
       * happens.
       * This is the one place the streaming tier is stricter than
       * the batch API, which computes on whatever it is given: a handle
       * retains its state, so a single non-finite bar would poison every
       * later value it produces.
       * <p>Throws {@link IndexOutOfBoundsException} once {@link #outRange()}
       * has reached bar {@link Core#INDEX_MAX}, which no re-feed clears: the
       * handle has run out of index domain and only a shorter history can
       * start a new one.
       */
      public double update( double inReal ) {
         if( this.left <= 0 )
            throw failure("MA update", RetCode.OUT_OF_RANGE_END_INDEX);
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("MA update", "inReal");
         double value = core.maStepImpl(this, inReal);
         this.left--;
         return value;
      }

      /**
       * Evaluate a forming bar without committing — bit-identical to what the
       * next {@code update} with the same bar would return — the same
       * transition, with every store it would make carried in a local instead.
       * Never writes this handle, so peeks may run concurrently with each other.
       * <p>It counts no bar, so it keeps answering past the
       * {@link Core#INDEX_MAX} ceiling {@code update} stops at.
       */
      public double peek( double inReal ) {
         if( !Double.isFinite(inReal) )
            throw nonFiniteBar("MA peek", "inReal");
         MaStream sp = this;
         Object sub = sp.sub;
         switch( sp.arm )
         {
         case -1:
            return inReal;
         case 0: {
            return ((SmaStream) sub).peek(inReal);
         }
         case 1: {
            return ((EmaStream) sub).peek(inReal);
         }
         case 2: {
            return ((WmaStream) sub).peek(inReal);
         }
         case 3: {
            return ((DemaStream) sub).peek(inReal);
         }
         case 4: {
            return ((TemaStream) sub).peek(inReal);
         }
         case 5: {
            return ((TrimaStream) sub).peek(inReal);
         }
         case 6: {
            return ((KamaStream) sub).peek(inReal);
         }
         case 7: {
            MamaOut subValue = new MamaOut();
            ((MamaStream) sub).peek(inReal, subValue);
            return subValue.mama;
         }
         case 8: {
            return ((T3Stream) sub).peek(inReal);
         }
         case 9: {
            return ((HmaStream) sub).peek(inReal);
         }
         case 10: {
            return ((ZlemaStream) sub).peek(inReal);
         }
         case 11: {
            return ((RmaStream) sub).peek(inReal);
         }
         case 12: {
            return ((VidyaStream) sub).peek(inReal);
         }
         case 13: {
            return ((AlmaStream) sub).peek(inReal);
         }
         case 14: {
            return ((SsfStream) sub).peek(inReal);
         }
         case 15: {
            return ((UsfStream) sub).peek(inReal);
         }
         default:
            throw new IllegalStateException("unreachable: open rejects arms without a sub-stream");
         }
      }

      /**
       * The value at the last bar this stream counted — the bar
       * {@link #outRange()} ends on. The last history bar right after open,
       * then whatever the latest accepted {@code update} returned.
       * {@code peek} does not change it.
       */
      public double value() {
         return Core.maValue(this);
      }

      /**
       * An independent fork of this stream: both evolve separately from here
       * on. Buffers are copied and sub-streams cloned recursively; the
       * {@link Core} reference is shared, since a {@code Core} is immutable
       * for a stream's lifetime.
       *
       * <p>Not the {@code Cloneable} protocol: this calls a copy constructor,
       * never {@code super.clone()}, so it throws nothing.
       *
       * @return an independent stream at the same bar
       */
      @Override
      public MaStream clone() {
         return new MaStream(this);
      }
   }
   private double maStepImpl( MaStream sp, double inReal )
   {
      Object sub = sp.sub;
      switch( sp.arm )
      {
      case -1:
         sp.cur_outReal = inReal;
         return inReal;
      case 0: {
         return ((SmaStream) sub).update(inReal);
      }
      case 1: {
         return ((EmaStream) sub).update(inReal);
      }
      case 2: {
         return ((WmaStream) sub).update(inReal);
      }
      case 3: {
         return ((DemaStream) sub).update(inReal);
      }
      case 4: {
         return ((TemaStream) sub).update(inReal);
      }
      case 5: {
         return ((TrimaStream) sub).update(inReal);
      }
      case 6: {
         return ((KamaStream) sub).update(inReal);
      }
      default:
         return maStepImplRest(sp, inReal);
      }
   }
   private double maStepImplRest( MaStream sp, double inReal )
   {
      Object sub = sp.sub;
      switch( sp.arm )
      {
      case 7: {
         MamaOut subOut = new MamaOut();
         ((MamaStream) sub).update(inReal, subOut);
         return subOut.mama;
      }
      case 8: {
         return ((T3Stream) sub).update(inReal);
      }
      case 9: {
         return ((HmaStream) sub).update(inReal);
      }
      case 10: {
         return ((ZlemaStream) sub).update(inReal);
      }
      case 11: {
         return ((RmaStream) sub).update(inReal);
      }
      case 12: {
         return ((VidyaStream) sub).update(inReal);
      }
      case 13: {
         return ((AlmaStream) sub).update(inReal);
      }
      case 14: {
         return ((SsfStream) sub).update(inReal);
      }
      case 15: {
         return ((UsfStream) sub).update(inReal);
      }
      default:
         throw new IllegalStateException("unreachable: open rejects arms without a sub-stream");
      }
   }
   private static double maValue( MaStream sp )
   {
      Object sub = sp.sub;
      switch( sp.arm )
      {
      case 0:
         return ((SmaStream) sub).value();
      case 1:
         return ((EmaStream) sub).value();
      case 2:
         return ((WmaStream) sub).value();
      case 3:
         return ((DemaStream) sub).value();
      case 4:
         return ((TemaStream) sub).value();
      case 5:
         return ((TrimaStream) sub).value();
      case 6:
         return ((KamaStream) sub).value();
      case 7:
         return ((MamaStream) sub).cur_outMAMA;
      case 8:
         return ((T3Stream) sub).value();
      case 9:
         return ((HmaStream) sub).value();
      case 10:
         return ((ZlemaStream) sub).value();
      case 11:
         return ((RmaStream) sub).value();
      case 12:
         return ((VidyaStream) sub).value();
      case 13:
         return ((AlmaStream) sub).value();
      case 14:
         return ((SsfStream) sub).value();
      case 15:
         return ((UsfStream) sub).value();
      default:
         return sp.cur_outReal;
      }
   }
   private RetCode maOpenImpl( MaStream sp, double inReal[], int startIdx, int optInTimePeriod, MAType optInMAType )
   {
      int historyLen = inReal.length;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      if( historyLen < maLookback(optInTimePeriod, optInMAType) + 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( optInTimePeriod == 1 || optInMAType == MAType.DISABLED ) {
         if( historyLen < maLookback(optInTimePeriod, optInMAType) + 1 ) {
            return RetCode.INSUFFICIENT_HISTORY;
         }
         sp.optInTimePeriod = optInTimePeriod;
         sp.optInMAType = optInMAType;
         sp.sub = null;
         sp.arm = -1;
         sp.cur_outReal = inReal[historyLen - 1];
         int fillLb = maLookback(optInTimePeriod, optInMAType);
         if( startIdx > fillLb ) fillLb = startIdx;
         if( historyLen < fillLb + 1 ) {
            return RetCode.INSUFFICIENT_HISTORY;
         }
         sp.outRangeBegIdx = fillLb;
         sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - (historyLen - fillLb);
         return RetCode.SUCCESS;
      }
      switch( optInMAType )
      {
      case SMA: {
         SmaStream sub = smaOpenInternal(inReal, startIdx, optInTimePeriod);
         sp.outRangeBegIdx = sub.outRange().begIdx();
         sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - sub.outRange().count();
         sp.sub = sub;
         sp.arm = 0;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case EMA: {
         EmaStream sub = emaOpenInternal(inReal, startIdx, optInTimePeriod);
         sp.outRangeBegIdx = sub.outRange().begIdx();
         sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - sub.outRange().count();
         sp.sub = sub;
         sp.arm = 1;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case WMA: {
         WmaStream sub = wmaOpenInternal(inReal, startIdx, optInTimePeriod);
         sp.outRangeBegIdx = sub.outRange().begIdx();
         sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - sub.outRange().count();
         sp.sub = sub;
         sp.arm = 2;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case DEMA: {
         DemaStream sub = demaOpenInternal(inReal, startIdx, optInTimePeriod);
         sp.outRangeBegIdx = sub.outRange().begIdx();
         sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - sub.outRange().count();
         sp.sub = sub;
         sp.arm = 3;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case TEMA: {
         TemaStream sub = temaOpenInternal(inReal, startIdx, optInTimePeriod);
         sp.outRangeBegIdx = sub.outRange().begIdx();
         sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - sub.outRange().count();
         sp.sub = sub;
         sp.arm = 4;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case TRIMA: {
         TrimaStream sub = trimaOpenInternal(inReal, startIdx, optInTimePeriod);
         sp.outRangeBegIdx = sub.outRange().begIdx();
         sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - sub.outRange().count();
         sp.sub = sub;
         sp.arm = 5;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case KAMA: {
         KamaStream sub = kamaOpenInternal(inReal, startIdx, optInTimePeriod);
         sp.outRangeBegIdx = sub.outRange().begIdx();
         sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - sub.outRange().count();
         sp.sub = sub;
         sp.arm = 6;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case MAMA: {
         MamaStream sub = mamaOpenInternal(inReal, startIdx, 0.5, 0.05);
         sp.outRangeBegIdx = sub.outRange().begIdx();
         sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - sub.outRange().count();
         sp.sub = sub;
         sp.arm = 7;
         sp.cur_outReal = sub.cur_outMAMA;
         break;
      }
      case T3: {
         T3Stream sub = t3OpenInternal(inReal, startIdx, optInTimePeriod, 0.7);
         sp.outRangeBegIdx = sub.outRange().begIdx();
         sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - sub.outRange().count();
         sp.sub = sub;
         sp.arm = 8;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case HMA: {
         HmaStream sub = hmaOpenInternal(inReal, startIdx, optInTimePeriod);
         sp.outRangeBegIdx = sub.outRange().begIdx();
         sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - sub.outRange().count();
         sp.sub = sub;
         sp.arm = 9;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case ZLEMA: {
         ZlemaStream sub = zlemaOpenInternal(inReal, startIdx, optInTimePeriod);
         sp.outRangeBegIdx = sub.outRange().begIdx();
         sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - sub.outRange().count();
         sp.sub = sub;
         sp.arm = 10;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case RMA: {
         RmaStream sub = rmaOpenInternal(inReal, startIdx, optInTimePeriod);
         sp.outRangeBegIdx = sub.outRange().begIdx();
         sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - sub.outRange().count();
         sp.sub = sub;
         sp.arm = 11;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case VIDYA: {
         VidyaStream sub = vidyaOpenInternal(inReal, startIdx, optInTimePeriod, (3 * optInTimePeriod + 2) / 4);
         sp.outRangeBegIdx = sub.outRange().begIdx();
         sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - sub.outRange().count();
         sp.sub = sub;
         sp.arm = 12;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case ALMA: {
         AlmaStream sub = almaOpenInternal(inReal, startIdx, optInTimePeriod, 6.0, 0.85);
         sp.outRangeBegIdx = sub.outRange().begIdx();
         sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - sub.outRange().count();
         sp.sub = sub;
         sp.arm = 13;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case SSF: {
         SsfStream sub = ssfOpenInternal(inReal, startIdx, optInTimePeriod);
         sp.outRangeBegIdx = sub.outRange().begIdx();
         sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - sub.outRange().count();
         sp.sub = sub;
         sp.arm = 14;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case USF: {
         UsfStream sub = usfOpenInternal(inReal, startIdx, optInTimePeriod);
         sp.outRangeBegIdx = sub.outRange().begIdx();
         sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - sub.outRange().count();
         sp.sub = sub;
         sp.arm = 15;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      default:
         return RetCode.BAD_PARAM;
      }
      sp.optInTimePeriod = optInTimePeriod;
      sp.optInMAType = optInMAType;
      return RetCode.SUCCESS;
   }
   private RetCode maOpenAndFillImpl( MaStream sp, double inReal[], int optInTimePeriod, MAType optInMAType, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      int historyLen = inReal.length;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      if( outReal == inReal ) {
         return RetCode.BAD_PARAM;
      }
      if( historyLen < maLookback(optInTimePeriod, optInMAType) + 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( optInTimePeriod == 1 || optInMAType == MAType.DISABLED ) {
         if( historyLen < maLookback(optInTimePeriod, optInMAType) + 1 ) {
            return RetCode.INSUFFICIENT_HISTORY;
         }
         sp.optInTimePeriod = optInTimePeriod;
         sp.optInMAType = optInMAType;
         sp.sub = null;
         sp.arm = -1;
         int fillLb = maLookback(optInTimePeriod, optInMAType);
         outBegIdx.value = fillLb;
         outNBElement.value = historyLen - fillLb;
         for( int fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++ ) {
            outReal[fillIdx] = inReal[fillLb + fillIdx];
         }
         sp.cur_outReal = outReal[outNBElement.value - 1];
         return RetCode.SUCCESS;
      }
      switch( optInMAType )
      {
      case SMA: {
         SmaStream sub = smaOpenAndFill(inReal, optInTimePeriod, outReal);
         outBegIdx.value = sub.outRange().begIdx();
         outNBElement.value = sub.outRange().count();
         sp.sub = sub;
         sp.arm = 0;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case EMA: {
         EmaStream sub = emaOpenAndFill(inReal, optInTimePeriod, outReal);
         outBegIdx.value = sub.outRange().begIdx();
         outNBElement.value = sub.outRange().count();
         sp.sub = sub;
         sp.arm = 1;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case WMA: {
         WmaStream sub = wmaOpenAndFill(inReal, optInTimePeriod, outReal);
         outBegIdx.value = sub.outRange().begIdx();
         outNBElement.value = sub.outRange().count();
         sp.sub = sub;
         sp.arm = 2;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case DEMA: {
         DemaStream sub = demaOpenAndFill(inReal, optInTimePeriod, outReal);
         outBegIdx.value = sub.outRange().begIdx();
         outNBElement.value = sub.outRange().count();
         sp.sub = sub;
         sp.arm = 3;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case TEMA: {
         TemaStream sub = temaOpenAndFill(inReal, optInTimePeriod, outReal);
         outBegIdx.value = sub.outRange().begIdx();
         outNBElement.value = sub.outRange().count();
         sp.sub = sub;
         sp.arm = 4;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case TRIMA: {
         TrimaStream sub = trimaOpenAndFill(inReal, optInTimePeriod, outReal);
         outBegIdx.value = sub.outRange().begIdx();
         outNBElement.value = sub.outRange().count();
         sp.sub = sub;
         sp.arm = 5;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case KAMA: {
         KamaStream sub = kamaOpenAndFill(inReal, optInTimePeriod, outReal);
         outBegIdx.value = sub.outRange().begIdx();
         outNBElement.value = sub.outRange().count();
         sp.sub = sub;
         sp.arm = 6;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case MAMA: {
         MamaStream sub = mamaOpenAndFill(inReal, 0.5, 0.05, outReal, new double[historyLen]);
         outBegIdx.value = sub.outRange().begIdx();
         outNBElement.value = sub.outRange().count();
         sp.sub = sub;
         sp.arm = 7;
         sp.cur_outReal = sub.cur_outMAMA;
         break;
      }
      case T3: {
         T3Stream sub = t3OpenAndFill(inReal, optInTimePeriod, 0.7, outReal);
         outBegIdx.value = sub.outRange().begIdx();
         outNBElement.value = sub.outRange().count();
         sp.sub = sub;
         sp.arm = 8;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case HMA: {
         HmaStream sub = hmaOpenAndFill(inReal, optInTimePeriod, outReal);
         outBegIdx.value = sub.outRange().begIdx();
         outNBElement.value = sub.outRange().count();
         sp.sub = sub;
         sp.arm = 9;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case ZLEMA: {
         ZlemaStream sub = zlemaOpenAndFill(inReal, optInTimePeriod, outReal);
         outBegIdx.value = sub.outRange().begIdx();
         outNBElement.value = sub.outRange().count();
         sp.sub = sub;
         sp.arm = 10;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case RMA: {
         RmaStream sub = rmaOpenAndFill(inReal, optInTimePeriod, outReal);
         outBegIdx.value = sub.outRange().begIdx();
         outNBElement.value = sub.outRange().count();
         sp.sub = sub;
         sp.arm = 11;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case VIDYA: {
         VidyaStream sub = vidyaOpenAndFill(inReal, optInTimePeriod, (3 * optInTimePeriod + 2) / 4, outReal);
         outBegIdx.value = sub.outRange().begIdx();
         outNBElement.value = sub.outRange().count();
         sp.sub = sub;
         sp.arm = 12;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case ALMA: {
         AlmaStream sub = almaOpenAndFill(inReal, optInTimePeriod, 6.0, 0.85, outReal);
         outBegIdx.value = sub.outRange().begIdx();
         outNBElement.value = sub.outRange().count();
         sp.sub = sub;
         sp.arm = 13;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case SSF: {
         SsfStream sub = ssfOpenAndFill(inReal, optInTimePeriod, outReal);
         outBegIdx.value = sub.outRange().begIdx();
         outNBElement.value = sub.outRange().count();
         sp.sub = sub;
         sp.arm = 14;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case USF: {
         UsfStream sub = usfOpenAndFill(inReal, optInTimePeriod, outReal);
         outBegIdx.value = sub.outRange().begIdx();
         outNBElement.value = sub.outRange().count();
         sp.sub = sub;
         sp.arm = 15;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      default:
         return RetCode.BAD_PARAM;
      }
      sp.optInTimePeriod = optInTimePeriod;
      sp.optInMAType = optInMAType;
      return RetCode.SUCCESS;
   }
   private RetCode maOpenAndFillInternalImpl( MaStream sp, double inReal[], int startIdx, int optInTimePeriod, MAType optInMAType, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      int historyLen = inReal.length;
      if( historyLen > INDEX_MAX + 1 ) {
         return RetCode.OUT_OF_RANGE_END_INDEX;
      }
      if( optInTimePeriod == Integer.MIN_VALUE ) {
         optInTimePeriod = 30;
      } else if( optInTimePeriod < 1 || optInTimePeriod > 10000 ) {
         return RetCode.BAD_PARAM;
      }
      if( optInMAType == MAType.DEFAULT ) {
         optInMAType = MAType.SMA;
      }
      if( historyLen < maLookback(optInTimePeriod, optInMAType) + 1 ) {
         return RetCode.INSUFFICIENT_HISTORY;
      }
      if( optInTimePeriod == 1 || optInMAType == MAType.DISABLED ) {
         if( historyLen < maLookback(optInTimePeriod, optInMAType) + 1 ) {
            return RetCode.INSUFFICIENT_HISTORY;
         }
         sp.optInTimePeriod = optInTimePeriod;
         sp.optInMAType = optInMAType;
         sp.sub = null;
         sp.arm = -1;
         int fillLb = maLookback(optInTimePeriod, optInMAType);
         if( startIdx > fillLb ) fillLb = startIdx;
         if( historyLen < fillLb + 1 ) {
            return RetCode.INSUFFICIENT_HISTORY;
         }
         outBegIdx.value = fillLb;
         outNBElement.value = historyLen - fillLb;
         for( int fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++ ) {
            outReal[fillIdx] = inReal[fillLb + fillIdx];
         }
         sp.cur_outReal = outReal[outNBElement.value - 1];
         return RetCode.SUCCESS;
      }
      switch( optInMAType )
      {
      case SMA: {
         SmaStream sub = smaOpenAndFillInternal(inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
         sp.sub = sub;
         sp.arm = 0;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case EMA: {
         EmaStream sub = emaOpenAndFillInternal(inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
         sp.sub = sub;
         sp.arm = 1;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case WMA: {
         WmaStream sub = wmaOpenAndFillInternal(inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
         sp.sub = sub;
         sp.arm = 2;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case DEMA: {
         DemaStream sub = demaOpenAndFillInternal(inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
         sp.sub = sub;
         sp.arm = 3;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case TEMA: {
         TemaStream sub = temaOpenAndFillInternal(inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
         sp.sub = sub;
         sp.arm = 4;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case TRIMA: {
         TrimaStream sub = trimaOpenAndFillInternal(inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
         sp.sub = sub;
         sp.arm = 5;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case KAMA: {
         KamaStream sub = kamaOpenAndFillInternal(inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
         sp.sub = sub;
         sp.arm = 6;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case MAMA: {
         MamaStream sub = mamaOpenAndFillInternal(inReal, startIdx, 0.5, 0.05, outBegIdx, outNBElement, outReal, new double[historyLen]);
         sp.sub = sub;
         sp.arm = 7;
         sp.cur_outReal = sub.cur_outMAMA;
         break;
      }
      case T3: {
         T3Stream sub = t3OpenAndFillInternal(inReal, startIdx, optInTimePeriod, 0.7, outBegIdx, outNBElement, outReal);
         sp.sub = sub;
         sp.arm = 8;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case HMA: {
         HmaStream sub = hmaOpenAndFillInternal(inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
         sp.sub = sub;
         sp.arm = 9;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case ZLEMA: {
         ZlemaStream sub = zlemaOpenAndFillInternal(inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
         sp.sub = sub;
         sp.arm = 10;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case RMA: {
         RmaStream sub = rmaOpenAndFillInternal(inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
         sp.sub = sub;
         sp.arm = 11;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case VIDYA: {
         VidyaStream sub = vidyaOpenAndFillInternal(inReal, startIdx, optInTimePeriod, (3 * optInTimePeriod + 2) / 4, outBegIdx, outNBElement, outReal);
         sp.sub = sub;
         sp.arm = 12;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case ALMA: {
         AlmaStream sub = almaOpenAndFillInternal(inReal, startIdx, optInTimePeriod, 6.0, 0.85, outBegIdx, outNBElement, outReal);
         sp.sub = sub;
         sp.arm = 13;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case SSF: {
         SsfStream sub = ssfOpenAndFillInternal(inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
         sp.sub = sub;
         sp.arm = 14;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      case USF: {
         UsfStream sub = usfOpenAndFillInternal(inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal);
         sp.sub = sub;
         sp.arm = 15;
         sp.cur_outReal = sub.cur_outReal;
         break;
      }
      default:
         return RetCode.BAD_PARAM;
      }
      sp.optInTimePeriod = optInTimePeriod;
      sp.optInMAType = optInMAType;
      return RetCode.SUCCESS;
   }
   /* Internal startIdx-anchored open behind maOpen (composition seam). */
   MaStream maOpenInternal( double inReal[], int startIdx, int optInTimePeriod, MAType optInMAType )
   {
      MaStream sp = new MaStream(this);
      RetCode retCode = maOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInMAType);
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("MA open", inReal.length, startIdx, maLookback(optInTimePeriod, optInMAType));
      }
      throw streamFailure("MA open", retCode);
   }
   /**
    * Open a live MA stream over the warm-up history; the handle's
    * {@code value()} starts at the last history bar's value — bit-identical
    * to {@link Core#ma} at that bar.
    * <p>The history must hold at least {@code maLookback(...) + 1} bars
    * (unstable-period aware), or {@link InsufficientHistoryException} is
    * thrown, an empty history included. Out-of-range parameters throw {@link IllegalArgumentException}
    * ({@link Integer#MIN_VALUE} and {@link MAType#DEFAULT} select a
    * parameter's documented default, as in the batch API). A null argument throws
    * {@link IllegalArgumentException}, ahead of everything above.
    */
   public MaStream maOpen( double inReal[], int optInTimePeriod, MAType optInMAType )
   {
      requireArgument("MA open", "inReal", inReal);
      requireHistory("MA open", inReal.length);
      requireArgument("MA open", "optInMAType", optInMAType);
      return maOpenInternal(inReal, 0, optInTimePeriod, optInMAType);
   }
   /**
    * {@link Core#maOpen} that also fills the output array(s) bit-identically
    * to {@link Core#ma} over the whole history in the same single pass
    * (no separate batch call needed for the warm-up plot). Output arrays must
    * not alias the inputs or each other, and must hold
    * {@code historyLen - lookback} values — both checked before anything is
    * written, so an undersized array is an {@link IllegalArgumentException}
    * naming it rather than a fault from inside the fill.
    * <p>The range written is on the returned handle:
    * {@link MaStream#outRange()}.
    */
   public MaStream maOpenAndFill( double inReal[], int optInTimePeriod, MAType optInMAType, double outReal[] )
   {
      requireArgument("MA openAndFill", "inReal", inReal);
      requireHistory("MA openAndFill", inReal.length);
      requireArgument("MA openAndFill", "optInMAType", optInMAType);
      int guardOutLen = openFillCount("MA openAndFill", inReal.length, maLookback(optInTimePeriod, optInMAType));
      requireLength("MA openAndFill", "outReal", outReal, guardOutLen);
      MaStream sp = new MaStream(this);
      MInteger outBegIdx = new MInteger();
      MInteger outNBElement = new MInteger();
      RetCode retCode = maOpenAndFillImpl(sp, inReal, optInTimePeriod, optInMAType, outBegIdx, outNBElement, outReal);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("MA openAndFill", inReal.length, 0, maLookback(optInTimePeriod, optInMAType));
      }
      throw streamFailure("MA openAndFill", retCode);
   }
   /* maOpenAndFill anchored at startIdx — the composed-open fusion seam. */
   MaStream maOpenAndFillInternal( double inReal[], int startIdx, int optInTimePeriod, MAType optInMAType, MInteger outBegIdx, MInteger outNBElement, double outReal[] )
   {
      MaStream sp = new MaStream(this);
      RetCode retCode = maOpenAndFillInternalImpl(sp, inReal, startIdx, optInTimePeriod, optInMAType, outBegIdx, outNBElement, outReal);
      sp.outRangeBegIdx = outBegIdx.value;
      sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - outNBElement.value;
      if( retCode == RetCode.SUCCESS ) {
         return sp;
      }
      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {
         throw insufficientHistory("MA openAndFill", inReal.length, startIdx, maLookback(optInTimePeriod, optInMAType));
      }
      throw streamFailure("MA openAndFill", retCode);
   }
   private double maStepTape( MaStream sp, double[] tape, int tapeBase, int tapeMask, double inReal )
   {
      switch( sp.arm )
      {
      case -1:
         sp.cur_outReal = inReal;
         break;
      case 0:
         sp.cur_outReal = smaStepTape((SmaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
         break;
      case 1:
         sp.cur_outReal = emaStepTape((EmaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
         break;
      case 2:
         sp.cur_outReal = wmaStepTape((WmaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
         break;
      case 3:
         sp.cur_outReal = demaStepTape((DemaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
         break;
      case 4:
         sp.cur_outReal = temaStepTape((TemaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
         break;
      case 5:
         sp.cur_outReal = trimaStepTape((TrimaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
         break;
      case 6:
         sp.cur_outReal = kamaStepTape((KamaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
         break;
      default:
         sp.cur_outReal = maStepTapeRest(sp, tape, tapeBase, tapeMask, inReal);
         break;
      }
      sp.left--;
      return sp.cur_outReal;
   }
   private double maStepTapeRest( MaStream sp, double[] tape, int tapeBase, int tapeMask, double inReal )
   {
      switch( sp.arm )
      {
      case 7: {
         MamaStream sub = (MamaStream) sp.sub;
         mamaStepTape(sub, tape, tapeBase, tapeMask, inReal);
         return sub.cur_outMAMA;
      }
      case 8:
         return t3StepTape((T3Stream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 9:
         return hmaStepTape((HmaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 10:
         return zlemaStepTape((ZlemaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 11:
         return rmaStepTape((RmaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 12:
         return vidyaStepTape((VidyaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 13:
         return almaStepTape((AlmaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 14:
         return ssfStepTape((SsfStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 15:
         return usfStepTape((UsfStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      default:
         throw new IllegalStateException("unreachable: open rejects arms without a sub-stream");
      }
   }
   private double maPeekTape( MaStream sp, double[] tape, int tapeBase, int tapeMask, double inReal )
   {
      switch( sp.arm )
      {
      case -1:
         return inReal;
      case 0:
         return smaPeekTape((SmaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 1:
         return emaPeekTape((EmaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 2:
         return wmaPeekTape((WmaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 3:
         return demaPeekTape((DemaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 4:
         return temaPeekTape((TemaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 5:
         return trimaPeekTape((TrimaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 6:
         return kamaPeekTape((KamaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      default:
         return maPeekTapeRest(sp, tape, tapeBase, tapeMask, inReal);
      }
   }
   private double maPeekTapeRest( MaStream sp, double[] tape, int tapeBase, int tapeMask, double inReal )
   {
      switch( sp.arm )
      {
      case 7: {
         MamaOut subValue = new MamaOut();
         mamaPeekTape((MamaStream) sp.sub, tape, tapeBase, tapeMask, inReal, subValue);
         return subValue.mama;
      }
      case 8:
         return t3PeekTape((T3Stream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 9:
         return hmaPeekTape((HmaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 10:
         return zlemaPeekTape((ZlemaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 11:
         return rmaPeekTape((RmaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 12:
         return vidyaPeekTape((VidyaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 13:
         return almaPeekTape((AlmaStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 14:
         return ssfPeekTape((SsfStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      case 15:
         return usfPeekTape((UsfStream) sp.sub, tape, tapeBase, tapeMask, inReal);
      default:
         throw new IllegalStateException("unreachable: open rejects arms without a sub-stream");
      }
   }
   private int maTapeEvent( MaStream sp, double[] tape, int tapeBase, int tapeMask )
   {
      if( sp.arm == 0 ) {
         return smaTapeEvent((SmaStream) sp.sub, tape, tapeBase, tapeMask);
      }
      return Integer.MAX_VALUE;
   }
   private int maTapeDetach( MaStream sp )
   {
      switch( sp.arm )
      {
      case 0:
         return smaTapeDetach((SmaStream) sp.sub);
      case 1:
         return emaTapeDetach((EmaStream) sp.sub);
      case 2:
         return wmaTapeDetach((WmaStream) sp.sub);
      case 3:
         return demaTapeDetach((DemaStream) sp.sub);
      case 4:
         return temaTapeDetach((TemaStream) sp.sub);
      case 5:
         return trimaTapeDetach((TrimaStream) sp.sub);
      case 6:
         return kamaTapeDetach((KamaStream) sp.sub);
      case 7:
         return mamaTapeDetach((MamaStream) sp.sub);
      case 8:
         return t3TapeDetach((T3Stream) sp.sub);
      case 9:
         return hmaTapeDetach((HmaStream) sp.sub);
      case 10:
         return zlemaTapeDetach((ZlemaStream) sp.sub);
      case 11:
         return rmaTapeDetach((RmaStream) sp.sub);
      case 12:
         return vidyaTapeDetach((VidyaStream) sp.sub);
      case 13:
         return almaTapeDetach((AlmaStream) sp.sub);
      case 14:
         return ssfTapeDetach((SsfStream) sp.sub);
      case 15:
         return usfTapeDetach((UsfStream) sp.sub);
      default:
         return 0;
      }
   }
