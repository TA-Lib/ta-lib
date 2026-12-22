// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { MAType, MATypes } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { almaLookbackPositional } from '../shared/alma.ts';
import { demaLookbackPositional } from '../shared/dema.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { hmaLookbackPositional } from '../shared/hma.ts';
import { kamaLookbackPositional } from '../shared/kama.ts';
import { mamaLookbackPositional } from '../shared/mama.ts';
import { rmaLookbackPositional } from '../shared/rma.ts';
import { smaLookbackPositional } from '../shared/sma.ts';
import { ssfLookbackPositional } from '../shared/ssf.ts';
import { t3LookbackPositional } from '../shared/t3.ts';
import { temaLookbackPositional } from '../shared/tema.ts';
import { trimaLookbackPositional } from '../shared/trima.ts';
import { usfLookbackPositional } from '../shared/usf.ts';
import { vidyaLookbackPositional } from '../shared/vidya.ts';
import { wmaLookbackPositional } from '../shared/wma.ts';
import { zlemaLookbackPositional } from '../shared/zlema.ts';
import type { ma } from '../batch/ma.ts';
import type { maOpen, maOpenAndFill } from '../stream/ma.ts';

/** @internal */
export function maLookbackPositional(optInTimePeriod: number, optInMAType: MAType | typeof Core.INTEGER_DEFAULT, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if ((optInMAType | 0) !== optInMAType) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 10000) {
    return -1;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.SMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return -1;
  }
  let retValue = 0;
  if (optInTimePeriod <= 1 || optInMAType === MAType.DISABLED) {
    return 0;
  }
  switch (optInMAType) {
    case MAType.SMA: {
      retValue = smaLookbackPositional(optInTimePeriod, core);
      break;
    }
    case MAType.EMA: {
      retValue = emaLookbackPositional(optInTimePeriod, core);
      break;
    }
    case MAType.WMA: {
      retValue = wmaLookbackPositional(optInTimePeriod, core);
      break;
    }
    case MAType.DEMA: {
      retValue = demaLookbackPositional(optInTimePeriod, core);
      break;
    }
    case MAType.TEMA: {
      retValue = temaLookbackPositional(optInTimePeriod, core);
      break;
    }
    case MAType.TRIMA: {
      retValue = trimaLookbackPositional(optInTimePeriod, core);
      break;
    }
    case MAType.KAMA: {
      retValue = kamaLookbackPositional(optInTimePeriod, core);
      break;
    }
    case MAType.MAMA: {
      retValue = mamaLookbackPositional(0.5, 0.05, core);
      break;
    }
    case MAType.T3: {
      retValue = t3LookbackPositional(optInTimePeriod, 0.7, core);
      break;
    }
    case MAType.HMA: {
      retValue = hmaLookbackPositional(optInTimePeriod, core);
      break;
    }
    case MAType.ZLEMA: {
      retValue = zlemaLookbackPositional(optInTimePeriod, core);
      break;
    }
    case MAType.RMA: {
      retValue = rmaLookbackPositional(optInTimePeriod, core);
      break;
    }
    case MAType.VIDYA: {
      retValue = vidyaLookbackPositional(optInTimePeriod, (((((3 * optInTimePeriod) | 0) + 2) / 4) | 0), core);
      break;
    }
    case MAType.ALMA: {
      retValue = almaLookbackPositional(optInTimePeriod, 6.0, 0.85, core);
      break;
    }
    case MAType.SSF: {
      retValue = ssfLookbackPositional(optInTimePeriod, core);
      break;
    }
    case MAType.USF: {
      retValue = usfLookbackPositional(optInTimePeriod, core);
      break;
    }
    default: {
      retValue = 0;
      break;
    }
  }
  return retValue;
}

/** @internal */
export function maDisplayShiftPositional(optInTimePeriod: number, optInMAType: MAType | typeof Core.INTEGER_DEFAULT, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (maLookbackPositional(optInTimePeriod, optInMAType, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 1, 10000, 'in 1..10000'], ['maType', Core.INTEGER_DEFAULT, MATypes.Min, MATypes.Max, 'a MAType']] as const;

/**
 * Options of {@link ma}, {@link maLookback}, {@link maDisplayShift},
 * {@link maOpen} and {@link maOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface MaOptions {
  /**
   * Averaging window length (default 30; range 1 to 10000; `Core.INTEGER_DEFAULT`
   * selects the default).
   */
  timePeriod?: number | undefined;
  /**
   * Which moving-average algorithm to dispatch to (default `MAType.SMA`; values:
   * 0=SMA, 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA,
   * 10=DISABLED, 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF, 17=USF;
   * `Core.INTEGER_DEFAULT` or `MAType.DEFAULT` selects the default).
   */
  maType?: MAType | typeof Core.INTEGER_DEFAULT | undefined;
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
   * Buffer for `values`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outReal?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function maOptionsOf(funcName: string, options: MaOptions | undefined): MaOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'maType' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'timePeriod maType startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link ma} returns, and {@link maOpenAndFill} with its stream. */
export interface MaResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Selected moving average of the input. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link ma} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MaOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function maLookback(options?: MaOptions): number {
  const o = maOptionsOf('MA lookback', options);
  return maLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.maType, Core.INTEGER_DEFAULT), coreOf('MA lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link ma}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MaOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function maDisplayShift(outputIdx: number, options?: MaOptions): number {
  const o = maOptionsOf('MA displayShift', options);
  return maDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.maType, Core.INTEGER_DEFAULT), outputIdx, coreOf('MA displayShift', o.core));
}
