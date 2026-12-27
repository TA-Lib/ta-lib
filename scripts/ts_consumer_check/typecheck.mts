import { CandleSettingType, Core, CoreBuilder, FuncUnstId, MAType, TALibError, atr, ema, macd, macdOpen, MacdOut, ready, sma, smaLookback } from 'ta-lib';
import type { EngineStatus, FailureRetCode, MacdResult, RetCodeName, SmaOptions, SmaResult } from 'ta-lib';
import * as js from 'ta-lib/js';
import { Functions, ready as abstractReady } from 'ta-lib/abstract';
import { Functions as JsFunctions, getRuntimeInfo } from 'ta-lib/js/abstract';
import { Functions as StreamFunctions, type FuncStream, type OpenAndFillResult, type PriceBar } from 'ta-lib/abstract/stream';
import { Functions as JsStreamFunctions } from 'ta-lib/js/abstract/stream';
import { callHolder } from './abstract_only.mjs';
import { MAType as SmaMAType, ready as smaReady, sma as smaOnly } from 'ta-lib/batch/sma';
import { macdext, type MacdextResult } from 'ta-lib/js/batch/macdext';
import { htDcperiod } from 'ta-lib/js/batch/htDcperiod';
import { smaOpenAndFill, type SmaStream } from 'ta-lib/js/stream/sma';
import { rsiOpen, rsiLookback } from 'ta-lib/stream/rsi';
// @ts-expect-error a function entry exports no other function
import { ema as notInSma } from 'ta-lib/js/batch/sma';
// @ts-expect-error a batch entry exports no stream
import { smaOpen as notInBatch } from 'ta-lib/js/batch/sma';
// @ts-expect-error a stream entry exports no batch call
import { sma as notInStream } from 'ta-lib/js/stream/sma';

const close = new Float64Array(10);
const out = new Float64Array(close.length);
const r: SmaResult = sma(close, { timePeriod: 3, outReal: out });
const values: Float64Array = r.values;
const core: Core = new CoreBuilder().unstablePeriod(FuncUnstId.EMA, 3).build();
const e: Float64Array = ema([1, 2, 3], { timePeriod: 3, outReal: out, core }).values;
const opts: SmaOptions = { timePeriod: undefined, startIdx: 0, endIdx: close.length - 1 };
const lb: number = smaLookback(opts);
const m: MacdResult = macd(close, { fastPeriod: 12, outMacd: out });
// @ts-expect-error the C-shaped signature is not public
sma(0, close.length - 1, close, 3, out);
const sink: MacdOut = macdOpen(close).update(1, new MacdOut());
const a: Float64Array = atr({ high: close, low: close, close }, { timePeriod: 14 }).values;
const t: MAType = MAType.EMA;
const codeOf = (err: unknown): RetCodeName | undefined => (err instanceof TALibError ? err.code : undefined);
const retCodeOf = (err: unknown): FailureRetCode | undefined => (err instanceof TALibError ? err.retCode : undefined);
const status: Promise<EngineStatus> = ready();
const sameCore: Core = js.Core.DEFAULT;
const jsValues: Float64Array = js.sma(close, { timePeriod: 3 }).values;
// @ts-expect-error ta-lib/js has no engine to wait for
js.ready();
const names: string[] = Functions.all().map((f) => f.name);
const jsNames: string[] = JsFunctions.all().map((f) => f.name);
const abstractStatus: Promise<EngineStatus> = abstractReady();
const engineInfo: number = getRuntimeInfo('wasm.engine');
// @ts-expect-error ta-lib/js/abstract has no engine to wait for
import('ta-lib/js/abstract').then((m) => m.ready());
const cs = Core.DEFAULT.candleSetting(CandleSettingType.NEAR);
Core.builder().candleSetting(cs.settingType, cs.rangeType, cs.avgPeriod, cs.factor);
const holderRange = callHolder(JsFunctions.all()[0]!.newCall());
const onlySma: Float64Array = smaOnly(close, { timePeriod: 3 }).values;
const smaStatus: Promise<EngineStatus> = smaReady();
const ext: MacdextResult = macdext(close, { fastMaType: SmaMAType.EMA });
const sameMAType: MAType = SmaMAType.KAMA;
const dc: Float64Array = htDcperiod(close).values;
const filled: SmaStream = smaOpenAndFill(close, { timePeriod: 3 }).stream;
const next: number = filled.update(11);
const rsiNext: number = rsiOpen(close, { timePeriod: rsiLookback() }).update(11);
const byName: FuncStream = StreamFunctions.byName('MACD')!.newStream().setInput(0, close).open();
const list: number[] = byName.update([1]);
const reused: Float64Array = byName.peek([1], new Float64Array(3));
const maybe: Float64Array | undefined = names.length > 0 ? new Float64Array(3) : undefined;
const either: Float64Array | number[] = byName.update([1], maybe);
const plain: number[] = byName.value(undefined);
// @ts-expect-error without an out the answer is a plain array
const notTyped: Float64Array = byName.update([1]);
// @ts-expect-error nor is it certain with one that may be missing
const notCertain: Float64Array = byName.update([1], maybe);
const priceBar: PriceBar = { high: 2, low: 1 };
const opened: OpenAndFillResult = JsStreamFunctions.byName('ATR')!.newStream().openAndFill();
const sameList: number[] = opened.stream.value();
const held: number = opened.begIdx + opened.count;
// @ts-expect-error the streaming catalogue makes no batch call
StreamFunctions.byName('SMA')!.newCall();
// @ts-expect-error the batch catalogue opens no stream
Functions.byName('SMA')!.newStream();
export { either, plain, notTyped, notCertain, list, reused, priceBar, sameList, held };
export { notInSma, notInBatch, notInStream, onlySma, smaStatus, ext, sameMAType, dc, next, rsiNext };
export { r, values, e, lb, m, sink, a, t, codeOf, retCodeOf, status, sameCore, jsValues, names, jsNames, abstractStatus, engineInfo, holderRange };
