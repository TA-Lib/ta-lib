//! The streaming half of the TypeScript Abstract API: the
//! `./abstract/stream` subpath, over the rows, the metadata class and the
//! setters of [`ts_abstract`](super::ts_abstract).
//!
//! It must reach no batch dispatch table: that would load every batch function.

use std::collections::HashMap;
use std::fmt::Write as _;

use super::abstract_rows::{FuncRow, InputKind, OutputKind};
use super::ts_abstract::{header, info_class, ROW_EXPORTS, SETTERS};
use crate::ir::{FuncDef, ParamType, PriceComponent};

fn component_key(c: PriceComponent) -> &'static str {
    match c {
        PriceComponent::Open => "open",
        PriceComponent::High => "high",
        PriceComponent::Low => "low",
        PriceComponent::Close => "close",
        PriceComponent::Volume => "volume",
        PriceComponent::OpenInterest => "openInterest",
    }
}

/// `streamDispatch.ts`: per function, its openers and its handle's calls between
/// the by-position lists and the typed signature. One closure per function keeps
/// each typed call site monomorphic.
pub(super) fn dispatch(rows: &[FuncRow], by_name: &HashMap<&str, &FuncDef>) -> String {
    let mut s = header();
    let mut enum_types: Vec<&str> = rows
        .iter()
        .flat_map(|r| by_name[r.name.as_str()].optional_inputs.iter())
        .filter_map(|o| match &o.param_type {
            ParamType::Enum(e) => Some(e.as_str()),
            _ => None,
        })
        .collect();
    enum_types.sort_unstable();
    enum_types.dedup();
    if !enum_types.is_empty() {
        let _ = writeln!(s, "import type {{ {} }} from '../enums.ts';", enum_types.join(", "));
    }
    s.push_str("import { isBar, isPrices, isValue } from './arguments.ts';\n");
    s.push_str("import type { StreamInputs, StreamOutputs, TypedStream } from './funcStream.ts';\n");
    s.push_str("import type { StreamHolder } from './streamHolder.ts';\n");
    for r in rows {
        let module = super::ts::ts_names(&r.name).module;
        let _ = writeln!(s, "import * as {} from '../func/stream/{module}.ts';", r.name);
        let _ = writeln!(s, "import * as {}$ from '../func/shared/{module}.ts';", r.name);
    }
    s.push_str(
        "\n/** @internal `sink` is `undefined` for a function of one output. `update` and `peek`\n\
         \x20 * answer `false`, with nothing done, for a bar that is not the list `info.inputs` tells. */\n\
         export interface StreamThunks {\n\
         \x20 readonly lookback: (h: StreamHolder) => number;\n\
         \x20 readonly displayShift: (h: StreamHolder, outputIdx: number) => number;\n\
         \x20 readonly open: (h: StreamHolder) => TypedStream;\n\
         \x20 readonly openAndFill: (h: StreamHolder) => TypedStream;\n\
         \x20 readonly sink?: () => object;\n\
         \x20 readonly update: (s: TypedStream, v: StreamInputs, o: StreamOutputs, k?: object) => boolean;\n\
         \x20 readonly peek: (s: TypedStream, v: StreamInputs, o: StreamOutputs, k?: object) => boolean;\n\
         \x20 readonly value: (s: TypedStream, o: StreamOutputs, k?: object) => void;\n\
         }\n\n\
         /** @internal */\n\
         export const STREAM_DISPATCH: ReadonlyMap<string, StreamThunks> = new Map<string, StreamThunks>([\n",
    );
    for r in rows {
        emit(&mut s, r, by_name[r.name.as_str()]);
    }
    s.push_str("]);\n");
    s
}

fn emit(s: &mut String, row: &FuncRow, def: &FuncDef) {
    let names = super::ts::ts_names(&row.name);
    let m = &row.name;
    let opts: Vec<String> = def
        .optional_inputs
        .iter()
        .enumerate()
        .map(|(k, o)| match &o.param_type {
            ParamType::Enum(e) => format!("h.opts[{k}] as {e}"),
            _ => format!("h.opts[{k}]"),
        })
        .collect();
    let (mut history, mut bar) = (Vec::new(), Vec::new());
    let mut bind = format!("if (!isBar(v, {})) return false; ", row.inputs.len());
    for (slot, inp) in row.inputs.iter().enumerate() {
        match inp.kind {
            InputKind::Price => {
                let _ = write!(bind, "const p{slot} = v[{slot}]; if (!isPrices(p{slot})) return false; ");
                for c in &inp.signature_components {
                    history.push(format!("h.prices[{slot}]![{}]!", *c as usize));
                    bar.push(format!("p{slot}.{}!", component_key(*c)));
                }
            }
            InputKind::Real | InputKind::Integer => {
                history.push(format!("h.inputs[{slot}]!"));
                let _ = write!(bind, "const p{slot} = v[{slot}]; if (!isValue(p{slot})) return false; ");
                bar.push(format!("p{slot}"));
            }
        }
    }
    let buffers = row.outputs.iter().enumerate().map(|(k, out)| match out.kind {
        OutputKind::Real => format!("h.outputs[{k}] as Float64Array"),
        OutputKind::Integer => format!("h.outputs[{k}] as Int32Array"),
    });
    let core = || "h.core".to_string();
    let list = |parts: Vec<String>| parts.join(", ");
    let _ = writeln!(s, "  ['{m}', {{");
    let _ = writeln!(s, "    lookback: (h) => {m}$.{}({}),", names.lookback_positional, list(opts.iter().cloned().chain([core()]).collect()));
    let _ = writeln!(
        s,
        "    displayShift: (h, o) => {m}$.{}({}),",
        names.display_shift_positional,
        list(opts.iter().cloned().chain(["o".to_string(), core()]).collect())
    );
    let _ = writeln!(
        s,
        "    open: (h) => {m}.{}({}),",
        names.open_positional,
        list(history.iter().chain(&opts).cloned().chain([core()]).collect())
    );
    let _ = writeln!(
        s,
        "    openAndFill: (h) => {m}.{}({}),",
        names.open_and_fill_positional,
        list(history.iter().chain(&opts).cloned().chain(buffers).chain([core()]).collect())
    );
    let stream = format!("(s as {m}.{})", names.stream_class);
    let bar = bar.join(", ");
    if row.outputs.len() == 1 {
        for verb in ["update", "peek"] {
            let _ = writeln!(s, "    {verb}: (s, v, o) => {{ {bind}o[0] = {stream}.{verb}({bar}); return true; }},");
        }
        let _ = writeln!(s, "    value: (s, o) => {{ o[0] = {stream}.value(); }},");
    } else {
        let sink = format!("{m}.{}", names.out_class);
        let read: Vec<String> =
            row.outputs.iter().enumerate().map(|(k, o)| format!("o[{k}] = r.{};", super::ts::output_key(&o.param_name))).collect();
        let read = read.join(" ");
        let _ = writeln!(s, "    sink: () => new {sink}(),");
        for verb in ["update", "peek"] {
            let _ = writeln!(s, "    {verb}: (s, v, o, k) => {{ {bind}const r = {stream}.{verb}({bar}, k as {sink}); {read} return true; }},");
        }
        let _ = writeln!(s, "    value: (s, o, k) => {{ const r = {stream}.value(k as {sink}); {read} }},");
    }
    s.push_str("  }],\n");
}

/// `streamFuncInfo.ts`: a function's row and the catalogue of them.
pub(super) fn func_info() -> String {
    format!(
        "{}{}\n{}{}",
        header(),
        "import { Core } from '../runtime/core.ts';
import { RetCode, TALibError } from '../runtime/errors.ts';
import type { FuncUnstId } from '../enums.ts';
import { freezeAll } from './arguments.ts';
import type { InputInfo, OptInputInfo, OutputInfo } from './funcInfo.ts';
import type { StreamThunks } from './streamDispatch.ts';
import { StreamHolder } from './streamHolder.ts';

/** The catalogue of every function, for an application that picks one at run time. */
export interface StreamFunctionCatalog {
  /** Every function, in name order. */
  all(): readonly StreamFuncInfo[];
  /**
   * One function by name in any ASCII casing (`'SMA'`, `'sma'`), or `undefined`.
   *
   * @param name - The function's registry name.
   */
  byName(name: string): StreamFuncInfo | undefined;
  /** Every group name, alphabetically. */
  groups(): readonly string[];
}
",
        info_class("StreamFuncInfo", "streaming", "StreamThunks"),
        "  /**
   * A holder to bind this function's history and parameters into, then open a stream.
   *
   * @param core - Unstable periods and candle settings to compute with; `Core.DEFAULT` when omitted.
   * @throws `TALibError` `TA_BAD_PARAM` if `core` is not a `Core`.
   */
  newStream(core: Core = Core.DEFAULT): StreamHolder {
    if (!(core instanceof Core)) {
      throw new TALibError(RetCode.BAD_PARAM, `${this.name}: core is not a Core`);
    }
    const thunks = this.#dispatch.get(this.name);
    if (thunks === undefined) {
      throw new TALibError(RetCode.INVALID_HANDLE, `${this.name}: not a registry function`);
    }
    return StreamHolder.create(this, core, thunks);
  }
}
"
    )
}

/// `streamHolder.ts`.
pub(super) fn holder() -> String {
    format!("{}{HOLDER_HEAD}\n{}{HOLDER_OPEN}", header(), SETTERS.replace("`FuncInfo.", "`StreamFuncInfo."))
}

const HOLDER_HEAD: &str = r"import { Core } from '../runtime/core.ts';
import { RetCode } from '../runtime/errors.ts';
import { bad, checkIndex, COMPONENTS, isSeries, requireInputs, requireOutputs, unsetValue } from './arguments.ts';
import { InputType, OptInputType, OutputType } from './flags.ts';
import { FuncStream } from './funcStream.ts';
import type { PriceInput } from './paramHolder.ts';
import type { StreamThunks } from './streamDispatch.ts';
import type { StreamFuncInfo } from './streamFuncInfo.ts';

/** What `StreamHolder.openAndFill` returns: output element `k` is the value at history bar `begIdx + k`, for `k < count`. */
export interface OpenAndFillResult {
  /** The live stream, positioned on the last history bar. */
  readonly stream: FuncStream;
  /** Index of the first history bar that has an output. */
  readonly begIdx: number;
  /** How many values each bound array holds. */
  readonly count: number;
}

/**
 * Binds the history and the parameters of a function chosen at run time, then
 * opens a stream on it. Obtain one from `StreamFuncInfo.newStream`.
 *
 * Every setter checks its argument against the function's row before it writes,
 * so a rejected call leaves the holder as it was. A rejection throws
 * `TALibError`: `TA_BAD_PARAM` for an index out of range or a missing or
 * malformed value, `TA_INVALID_PARAM_HOLDER_TYPE` for a slot of another kind.
 * An unset optional parameter takes its default.
 *
 * One holder may open any number of streams, each independent of the others.
 */
export class StreamHolder {
  /** The function this holder opens a stream of. */
  readonly info: StreamFuncInfo;
  /** The settings the stream runs with. */
  readonly core: Core;
  /** @internal */
  readonly thunks: StreamThunks;
  /** @internal */
  readonly inputs: (ArrayLike<number> | null)[];
  /** @internal */
  readonly prices: ((ArrayLike<number> | undefined)[] | null)[];
  /** @internal */
  readonly opts: number[];
  /** @internal */
  readonly outputs: (Float64Array | Int32Array | null)[];

  private constructor(info: StreamFuncInfo, core: Core, thunks: StreamThunks) {
    this.info = info;
    this.core = core;
    this.thunks = thunks;
    this.inputs = info.inputs.map(() => null);
    this.prices = info.inputs.map(() => null);
    this.opts = info.optInputs.map(unsetValue);
    this.outputs = info.outputs.map(() => null);
  }

  /** @internal */
  static create(info: StreamFuncInfo, core: Core, thunks: StreamThunks): StreamHolder {
    return new this(info, core, thunks);
  }
";

const HOLDER_OPEN: &str = r"  /**
   * Opens a stream over the bound history, positioned on its last bar. Bound
   * outputs are ignored.
   *
   * @throws `TALibError` `TA_INPUT_NOT_ALL_INITIALIZE` for an unbound input, else as
   *   the function's own opener does: `TA_INSUFFICIENT_HISTORY` for a history
   *   shorter than `lookback() + 1` bars.
   */
  open(): FuncStream {
    requireInputs(this);
    return FuncStream.create(this.info, this.thunks, this.thunks.open(this));
  }

  /**
   * Opens a stream as `open` does and writes the function's outputs over the
   * whole history into the bound arrays. Returns it with the range they hold.
   *
   * @throws `TALibError` as `open` does, and `TA_OUTPUT_NOT_ALL_INITIALIZE` for an
   *   unbound output.
   */
  openAndFill(): OpenAndFillResult {
    requireInputs(this);
    requireOutputs(this);
    const stream = FuncStream.create(this.info, this.thunks, this.thunks.openAndFill(this));
    const { begIdx, count } = stream.outRange();
    return { stream, begIdx, count };
  }
}
";

/// `funcStream.ts`.
pub(super) fn func_stream() -> String {
    header() + FUNC_STREAM
}

const FUNC_STREAM: &str = r"import { RetCode, type TALibError } from '../runtime/errors.ts';
import type { OutRange } from '../runtime/outRange.ts';
import { bad, COMPONENTS } from './arguments.ts';
import { InputType } from './flags.ts';
import type { StreamThunks } from './streamDispatch.ts';
import type { StreamFuncInfo } from './streamFuncInfo.ts';

/** One bar of a price input. Omit any component the input's `flags` do not name. */
export interface PriceBar {
  /** The open price. */
  readonly open?: number | undefined;
  /** The high price. */
  readonly high?: number | undefined;
  /** The low price. */
  readonly low?: number | undefined;
  /** The close price. */
  readonly close?: number | undefined;
  /** The volume. */
  readonly volume?: number | undefined;
  /** The open interest. */
  readonly openInterest?: number | undefined;
}

/** One bar, one entry per `StreamFuncInfo.inputs`: a `PriceBar` for a price input, a number for any other. */
export type StreamInputs = ArrayLike<number | PriceBar>;

/** One bar's outputs, one entry per `StreamFuncInfo.outputs`. */
export type StreamOutputs = number[] | Float64Array;

/** @internal What the handles of every function have in common. */
export interface TypedStream {
  outRange(): OutRange;
  advance(): void;
  clone(): TypedStream;
}

/** A literal is allocated at its exact size, where V8 grows an empty array to 17 elements. */
function blank(n: number): number[] {
  switch (n) {
    case 1:
      return [NaN];
    case 2:
      return [NaN, NaN];
    case 3:
      return [NaN, NaN, NaN];
    default:
      return new Array<number>(n).fill(NaN);
  }
}

function outputs(info: StreamFuncInfo, out: StreamOutputs | undefined): StreamOutputs {
  const n = info.outputs.length;
  if (out === undefined) {
    return blank(n);
  }
  if (!(Array.isArray(out) || out instanceof Float64Array) || out.length < n) {
    throw bad(RetCode.BAD_PARAM, `${info.name}: out needs an array or a Float64Array of ${n} or more`);
  }
  return out;
}

function wrongBar(info: StreamFuncInfo): TALibError {
  const slots = info.inputs.map(({ type, key, flags }) =>
    type === InputType.PRICE ? `{ ${COMPONENTS.flatMap(([name, bit]) => ((flags & bit) !== 0 ? [name] : [])).join(', ')} }` : key);
  return bad(RetCode.INVALID_PARAM_HOLDER_TYPE, `${info.name}: a bar is a list, one entry per input: [${slots.join(', ')}]`);
}

/**
 * A live stream of a function chosen at run time. Obtain one from
 * `StreamHolder.open` or `openAndFill`; there is nothing to close.
 *
 * It returns the values of the function's own stream. Each call takes the bar as
 * a list, one entry per input of the function, and answers with a list, one
 * number per output, both in the order of `info`.
 */
export class FuncStream {
  /** The function this stream computes. */
  readonly info: StreamFuncInfo;
  /** @internal */
  readonly thunks: StreamThunks;
  /** @internal */
  readonly typed: TypedStream;
  /** @internal */
  readonly sink: object | undefined;

  private constructor(info: StreamFuncInfo, thunks: StreamThunks, typed: TypedStream) {
    this.info = info;
    this.thunks = thunks;
    this.typed = typed;
    this.sink = thunks.sink?.();
  }

  /** @internal */
  static create(info: StreamFuncInfo, thunks: StreamThunks, typed: TypedStream): FuncStream {
    return new this(info, thunks, typed);
  }

  /**
   * Commits one closed bar and returns its outputs in a new array.
   *
   * @param inputs - The bar, one entry per input.
   * @throws `TALibError` as the form that takes `out` does.
   */
  update(inputs: StreamInputs): number[];
  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param inputs - The bar, one entry per input.
   * @param out - Receives the outputs and is returned, at least one element per
   *   output; a new array when `undefined`.
   * @throws `TALibError`, before anything moves: `TA_BAD_PARAM` for a value that is
   *   missing or not finite, or an `out` that is not such an array;
   *   `TA_INVALID_PARAM_HOLDER_TYPE` for a bar that is not such a list, or an entry
   *   of another kind than its input; `TA_OUT_OF_RANGE_END_INDEX` once `outRange()`
   *   has reached bar `Core.INDEX_MAX`.
   */
  update<T extends StreamOutputs | undefined>(inputs: StreamInputs, out: T): T extends StreamOutputs ? T : number[];
  update(inputs: StreamInputs, out?: StreamOutputs): StreamOutputs {
    const o = outputs(this.info, out);
    if (!this.thunks.update(this.typed, inputs, o, this.sink)) {
      throw wrongBar(this.info);
    }
    return o;
  }

  /**
   * What the next `update` with the same bar would return, in a new array, committing nothing.
   *
   * @param inputs - The bar, one entry per input.
   * @throws `TALibError` for a bar or an `out` that `update` rejects.
   */
  peek(inputs: StreamInputs): number[];
  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param inputs - The bar, one entry per input.
   * @param out - As `update` takes it.
   * @throws `TALibError` for a bar or an `out` that `update` rejects.
   */
  peek<T extends StreamOutputs | undefined>(inputs: StreamInputs, out: T): T extends StreamOutputs ? T : number[];
  peek(inputs: StreamInputs, out?: StreamOutputs): StreamOutputs {
    const o = outputs(this.info, out);
    if (!this.thunks.peek(this.typed, inputs, o, this.sink)) {
      throw wrongBar(this.info);
    }
    return o;
  }

  /** The outputs at the last bar this stream counted, in a new array; `peek` does not change them. */
  value(): number[];
  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - As `update` takes it.
   * @throws `TALibError` `TA_BAD_PARAM` for an `out` that is not such an array.
   */
  value<T extends StreamOutputs | undefined>(out: T): T extends StreamOutputs ? T : number[];
  value(out?: StreamOutputs): StreamOutputs {
    const o = outputs(this.info, out);
    this.thunks.value(this.typed, o, this.sink);
    return o;
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`. Each
   * accepted `update` and each `advance` adds one to `count`.
   */
  outRange(): OutRange {
    return this.typed.outRange();
  }

  /**
   * Counts one bar this stream was not fed: `outRange()` advances by one and
   * `value()` keeps answering the previous outputs.
   *
   * @throws `TALibError` `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  advance(): void {
    this.typed.advance();
  }

  /** An independent fork at the same bar: both streams evolve separately from here. */
  clone(): FuncStream {
    return new FuncStream(this.info, this.thunks, this.typed.clone());
  }
}
";

/// `stream.ts`: the `./abstract/stream` and `./js/abstract/stream` entry. One
/// file serves both, since a stream never runs in WebAssembly.
pub(super) fn entry() -> String {
    format!(
        "{}{}{}{}{}",
        header(),
        "import { catalog } from './functions.ts';
import { STREAM_DISPATCH } from './streamDispatch.ts';
import { StreamFuncInfo, type StreamFunctionCatalog } from './streamFuncInfo.ts';

",
        super::ts::runtime_exports("../"),
        ROW_EXPORTS.replace("{d}", "./"),
        "export { FuncStream } from './funcStream.ts';
export type { PriceBar, StreamInputs, StreamOutputs } from './funcStream.ts';
export type { PriceInput } from './paramHolder.ts';
export { StreamFuncInfo } from './streamFuncInfo.ts';
export type { StreamFunctionCatalog } from './streamFuncInfo.ts';
export { StreamHolder } from './streamHolder.ts';
export type { OpenAndFillResult } from './streamHolder.ts';

/** The catalogue of every function, for an application that picks one at run time. */
export const Functions: StreamFunctionCatalog = catalog((...row) => StreamFuncInfo.of(...row, STREAM_DISPATCH));
"
    )
}
