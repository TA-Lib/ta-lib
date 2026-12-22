// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { MAType, MATypes } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { maLookbackPositional } from '../shared/ma.ts';
import type { kstext } from '../batch/kstext.ts';
import type { kstextOpen, kstextOpenAndFill } from '../stream/kstext.ts';

/** @internal */
export function kstextLookbackPositional(optInROC1Period: number, optInROC2Period: number, optInROC3Period: number, optInROC4Period: number, optInMA1Period: number, optInMA2Period: number, optInMA3Period: number, optInMA4Period: number, optInSignalPeriod: number, optInROCMAType: MAType | typeof Core.INTEGER_DEFAULT, optInSignalMAType: MAType | typeof Core.INTEGER_DEFAULT, core: Core = Core.DEFAULT): number {
  if ((optInROC1Period | 0) !== optInROC1Period) {
    return -1;
  }
  if ((optInROC2Period | 0) !== optInROC2Period) {
    return -1;
  }
  if ((optInROC3Period | 0) !== optInROC3Period) {
    return -1;
  }
  if ((optInROC4Period | 0) !== optInROC4Period) {
    return -1;
  }
  if ((optInMA1Period | 0) !== optInMA1Period) {
    return -1;
  }
  if ((optInMA2Period | 0) !== optInMA2Period) {
    return -1;
  }
  if ((optInMA3Period | 0) !== optInMA3Period) {
    return -1;
  }
  if ((optInMA4Period | 0) !== optInMA4Period) {
    return -1;
  }
  if ((optInSignalPeriod | 0) !== optInSignalPeriod) {
    return -1;
  }
  if ((optInROCMAType | 0) !== optInROCMAType) {
    return -1;
  }
  if ((optInSignalMAType | 0) !== optInSignalMAType) {
    return -1;
  }
  if (optInROC1Period === Core.INTEGER_DEFAULT) {
    optInROC1Period = 10;
  } else if (optInROC1Period < 1 || optInROC1Period > 100000) {
    return -1;
  }
  if (optInROC2Period === Core.INTEGER_DEFAULT) {
    optInROC2Period = 15;
  } else if (optInROC2Period < 1 || optInROC2Period > 100000) {
    return -1;
  }
  if (optInROC3Period === Core.INTEGER_DEFAULT) {
    optInROC3Period = 20;
  } else if (optInROC3Period < 1 || optInROC3Period > 100000) {
    return -1;
  }
  if (optInROC4Period === Core.INTEGER_DEFAULT) {
    optInROC4Period = 30;
  } else if (optInROC4Period < 1 || optInROC4Period > 100000) {
    return -1;
  }
  if (optInMA1Period === Core.INTEGER_DEFAULT) {
    optInMA1Period = 10;
  } else if (optInMA1Period < 1 || optInMA1Period > 10000) {
    return -1;
  }
  if (optInMA2Period === Core.INTEGER_DEFAULT) {
    optInMA2Period = 10;
  } else if (optInMA2Period < 1 || optInMA2Period > 10000) {
    return -1;
  }
  if (optInMA3Period === Core.INTEGER_DEFAULT) {
    optInMA3Period = 10;
  } else if (optInMA3Period < 1 || optInMA3Period > 10000) {
    return -1;
  }
  if (optInMA4Period === Core.INTEGER_DEFAULT) {
    optInMA4Period = 15;
  } else if (optInMA4Period < 1 || optInMA4Period > 10000) {
    return -1;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 9;
  } else if (optInSignalPeriod < 1 || optInSignalPeriod > 10000) {
    return -1;
  }
  if (optInROCMAType === Core.INTEGER_DEFAULT || optInROCMAType === MAType.DEFAULT) {
    optInROCMAType = MAType.SMA;
  } else if (optInROCMAType < MATypes.Min || optInROCMAType > MATypes.Max) {
    return -1;
  }
  if (optInSignalMAType === Core.INTEGER_DEFAULT || optInSignalMAType === MAType.DEFAULT) {
    optInSignalMAType = MAType.SMA;
  } else if (optInSignalMAType < MATypes.Min || optInSignalMAType > MATypes.Max) {
    return -1;
  }
  let legMax = 0;
  let leg = 0;
  legMax = optInROC1Period + maLookbackPositional(optInMA1Period, (optInROCMAType as MAType), core);
  leg = optInROC2Period + maLookbackPositional(optInMA2Period, (optInROCMAType as MAType), core);
  if (leg > legMax) {
    legMax = leg;
  }
  leg = optInROC3Period + maLookbackPositional(optInMA3Period, (optInROCMAType as MAType), core);
  if (leg > legMax) {
    legMax = leg;
  }
  leg = optInROC4Period + maLookbackPositional(optInMA4Period, (optInROCMAType as MAType), core);
  if (leg > legMax) {
    legMax = leg;
  }
  return legMax + maLookbackPositional(optInSignalPeriod, (optInSignalMAType as MAType), core);
}

/** @internal */
export function kstextDisplayShiftPositional(optInROC1Period: number, optInROC2Period: number, optInROC3Period: number, optInROC4Period: number, optInMA1Period: number, optInMA2Period: number, optInMA3Period: number, optInMA4Period: number, optInSignalPeriod: number, optInROCMAType: MAType | typeof Core.INTEGER_DEFAULT, optInSignalMAType: MAType | typeof Core.INTEGER_DEFAULT, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (kstextLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInMA1Period, optInMA2Period, optInMA3Period, optInMA4Period, optInSignalPeriod, optInROCMAType, optInSignalMAType, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 2) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['roc1Period', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['roc2Period', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['roc3Period', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['roc4Period', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['ma1Period', Core.INTEGER_DEFAULT, 1, 10000, 'in 1..10000'], ['ma2Period', Core.INTEGER_DEFAULT, 1, 10000, 'in 1..10000'], ['ma3Period', Core.INTEGER_DEFAULT, 1, 10000, 'in 1..10000'], ['ma4Period', Core.INTEGER_DEFAULT, 1, 10000, 'in 1..10000'], ['signalPeriod', Core.INTEGER_DEFAULT, 1, 10000, 'in 1..10000'], ['rocMaType', Core.INTEGER_DEFAULT, MATypes.Min, MATypes.Max, 'a MAType'], ['signalMaType', Core.INTEGER_DEFAULT, MATypes.Min, MATypes.Max, 'a MAType']] as const;

/**
 * Options of {@link kstext}, {@link kstextLookback}, {@link kstextDisplayShift},
 * {@link kstextOpen} and {@link kstextOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface KstextOptions {
  /**
   * Rate-of-change period of leg 1 (weight 1) (default 10; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  roc1Period?: number | undefined;
  /**
   * Rate-of-change period of leg 2 (weight 2) (default 15; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  roc2Period?: number | undefined;
  /**
   * Rate-of-change period of leg 3 (weight 3) (default 20; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  roc3Period?: number | undefined;
  /**
   * Rate-of-change period of leg 4 (weight 4) (default 30; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  roc4Period?: number | undefined;
  /**
   * Period of the MA smoothing leg 1 (default 10; range 1 to 10000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  ma1Period?: number | undefined;
  /**
   * Period of the MA smoothing leg 2 (default 10; range 1 to 10000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  ma2Period?: number | undefined;
  /**
   * Period of the MA smoothing leg 3 (default 10; range 1 to 10000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  ma3Period?: number | undefined;
  /**
   * Period of the MA smoothing leg 4 (default 15; range 1 to 10000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  ma4Period?: number | undefined;
  /**
   * Period of the signal-line MA (default 9; range 1 to 10000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  signalPeriod?: number | undefined;
  /**
   * MA type smoothing the four legs (default `MAType.SMA`; values: 0=SMA, 1=EMA,
   * 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA, 10=DISABLED,
   * 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF, 17=USF;
   * `Core.INTEGER_DEFAULT` or `MAType.DEFAULT` selects the default).
   */
  rocMaType?: MAType | typeof Core.INTEGER_DEFAULT | undefined;
  /**
   * MA type for the signal line (default `MAType.SMA`; values: 0=SMA, 1=EMA, 2=WMA,
   * 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT,
   * 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF, 17=USF; `Core.INTEGER_DEFAULT` or
   * `MAType.DEFAULT` selects the default).
   */
  signalMaType?: MAType | typeof Core.INTEGER_DEFAULT | undefined;
  /**
   * First bar of the requested range (default 0). The lookback's bars before it are
   * still read. Batch calls only.
   */
  startIdx?: number | undefined;
  /**
   * Last bar of the requested range, inclusive (default the last bar of the first
   * input). Batch calls only.
   */
  endIdx?: number | undefined;
  /**
   * Unstable periods and candle settings to compute with; `Core.DEFAULT` when
   * omitted.
   */
  core?: Core | undefined;
  /**
   * Buffer for `outKst`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outKst?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outKstSignal`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outKstSignal?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function kstextOptionsOf(funcName: string, options: KstextOptions | undefined): KstextOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'roc1Period' && k !== 'roc2Period' && k !== 'roc3Period' && k !== 'roc4Period' && k !== 'ma1Period' && k !== 'ma2Period' && k !== 'ma3Period' && k !== 'ma4Period' && k !== 'signalPeriod' && k !== 'rocMaType' && k !== 'signalMaType' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outKst' && k !== 'outKstSignal') {
      unknownOption(funcName, options, k, 'roc1Period roc2Period roc3Period roc4Period ma1Period ma2Period ma3Period ma4Period signalPeriod rocMaType signalMaType startIdx endIdx core outKst outKstSignal');
    }
  }
  return options;
}

/** What {@link kstext} returns, and {@link kstextOpenAndFill} with its stream. */
export interface KstextResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /** Know Sure Thing line. `outKst[k]` is the value at input bar `begIdx + k`. */
  outKst: Float64Array<ArrayBuffer>;
  /**
   * Signal line: MA of the line. `outKstSignal[k]` is the value at input bar
   * `begIdx + k`.
   */
  outKstSignal: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link kstext} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link KstextOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function kstextLookback(options?: KstextOptions): number {
  const o = kstextOptionsOf('KSTEXT lookback', options);
  return kstextLookbackPositional(orDefault(o.roc1Period, Core.INTEGER_DEFAULT), orDefault(o.roc2Period, Core.INTEGER_DEFAULT), orDefault(o.roc3Period, Core.INTEGER_DEFAULT), orDefault(o.roc4Period, Core.INTEGER_DEFAULT), orDefault(o.ma1Period, Core.INTEGER_DEFAULT), orDefault(o.ma2Period, Core.INTEGER_DEFAULT), orDefault(o.ma3Period, Core.INTEGER_DEFAULT), orDefault(o.ma4Period, Core.INTEGER_DEFAULT), orDefault(o.signalPeriod, Core.INTEGER_DEFAULT), orDefault(o.rocMaType, Core.INTEGER_DEFAULT), orDefault(o.signalMaType, Core.INTEGER_DEFAULT), coreOf('KSTEXT lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link kstext}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link KstextOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function kstextDisplayShift(outputIdx: number, options?: KstextOptions): number {
  const o = kstextOptionsOf('KSTEXT displayShift', options);
  return kstextDisplayShiftPositional(orDefault(o.roc1Period, Core.INTEGER_DEFAULT), orDefault(o.roc2Period, Core.INTEGER_DEFAULT), orDefault(o.roc3Period, Core.INTEGER_DEFAULT), orDefault(o.roc4Period, Core.INTEGER_DEFAULT), orDefault(o.ma1Period, Core.INTEGER_DEFAULT), orDefault(o.ma2Period, Core.INTEGER_DEFAULT), orDefault(o.ma3Period, Core.INTEGER_DEFAULT), orDefault(o.ma4Period, Core.INTEGER_DEFAULT), orDefault(o.signalPeriod, Core.INTEGER_DEFAULT), orDefault(o.rocMaType, Core.INTEGER_DEFAULT), orDefault(o.signalMaType, Core.INTEGER_DEFAULT), outputIdx, coreOf('KSTEXT displayShift', o.core));
}
