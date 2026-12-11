/* TA-LIB Copyright (c) 1999-2026, Mario Fortier
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or
 * without modification, are permitted provided that the following
 * conditions are met:
 *
 * - Redistributions of source code must retain the above copyright
 *   notice, this list of conditions and the following disclaimer.
 *
 * - Redistributions in binary form must reproduce the above copyright
 *   notice, this list of conditions and the following disclaimer in
 *   the documentation and/or other materials provided with the
 *   distribution.
 *
 * - Neither name of author nor the names of its contributors
 *   may be used to endorse or promote products derived from this
 *   software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
 * FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
 * REGENTS OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
 * INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
 * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
 * OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
 * INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 * WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE
 * OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE,
 * EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120826 MF,CC  First Version
 */

// A batch body takes its rings and scratch from module slots and leaves them
// dirty for the next call, as C leaves its stack and heap.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { type Arr, N, functionFiles, series } from './corpus.ts';
import { bytes } from './contract.ts';
import { type FuncInfo, Functions, InputType, OptInputType, OutputType } from '../src/js/abstract/index.ts';

const FUNC_DIR = new URL('../src/func/', import.meta.url);

/** The functions whose batch body declares a slot. */
function pooled(): FuncInfo[] {
  const byStem = new Map(Functions.all().map((f) => [f.name.replace(/_/g, '').toLowerCase(), f]));
  const out: FuncInfo[] = [];
  for (const file of functionFiles()) {
    if (!/^let \w+_slot: /m.test(readFileSync(new URL(`batch/${file}`, FUNC_DIR), 'utf8'))) continue;
    const f = byStem.get(file.replace(/\.ts$/, '').toLowerCase());
    assert.ok(f !== undefined, `${file}: no registry row`);
    out.push(f);
  }
  return out;
}

type Run = { begIdx: number; count: number; outs: Arr[] };

type Shape = 'default' | 'small' | 'large';

/**
 * One call by name over bars `0..last`. `small` sets each integer period near its minimum, so a ring
 * fits its static size; `large` sets it above its default, so a ring outgrows it.
 */
function run(f: FuncInfo, data: Record<string, Float64Array>, shape: Shape, last: number): Run {
  const h = f.newCall();
  f.inputs.forEach((inp, i) => {
    if (inp.type === InputType.PRICE) {
      h.setPriceInput(i, { open: data.inOpen, high: data.inHigh, low: data.inLow, close: data.inClose, volume: data.inVolume, openInterest: data.inVolume });
    } else {
      h.setInput(i, data[inp.paramName]);
    }
  });
  if (shape !== 'default') {
    f.optInputs.forEach((o, p) => {
      if (o.type !== OptInputType.INTEGER_RANGE) return;
      h.setOptInput(p, Math.min(shape === 'small' ? o.min + 2 + p : o.defaultValue + 10 + p, o.max));
    });
  }
  const outs: Arr[] = f.outputs.map((o) => (o.type === OutputType.REAL ? new Float64Array(N) : new Int32Array(N)));
  outs.forEach((o, k) => h.setOutput(k, o));
  const r = h.call(0, last);
  return { begIdx: r.begIdx, count: r.count, outs };
}

function same(a: Run, b: Run): boolean {
  return a.begIdx === b.begIdx && a.count === b.count && a.outs.every((x, k) => Buffer.compare(bytes(x, a.count), bytes(b.outs[k], b.count)) === 0);
}

test('a pooled batch body returns the same bits after calls of other lengths and periods on a very different series left its buffers dirty', () => {
  const fns = pooled();
  for (const want of ['MAX', 'MIDPRICE', 'ICHIMOKU', 'APO', 'MAVP']) {
    assert.ok(fns.some((f) => f.name === want), `${want} pools nothing`);
  }
  const normal = series(73);
  const wild: Record<string, Float64Array> = {};
  for (const [k, v] of Object.entries(series(74))) wild[k] = k === 'inPeriods' ? v : v.map((x, i) => (i % 2 === 0 ? -1e12 : 3e11) * x);
  // Shorter first: the longer call then finds a pooled array too short for it, and every later
  // shorter call one longer than it asked for.
  const cases: [Shape, number][] = (['default', 'small', 'large'] as Shape[]).flatMap((s) => [[s, N / 2], [s, N - 1]] as [Shape, number][]);
  const largeFull = cases.findIndex(([s, last]) => s === 'large' && last === N - 1);
  let dirtying = 0;
  let dirtied = 0;
  for (const f of fns) {
    const refs = cases.map(([s, last]) => run(f, normal, s, last));
    assert.ok(refs[1].count > 0, `${f.name}: the reference produced no values`);
    // A pooled array used past its end reads `undefined`, which no finite input turns into a finite value.
    refs.forEach((r, j) => r.outs.forEach((o) => assert.ok(o.subarray(0, r.count).every(Number.isFinite), `${f.name} case ${j}: a non-finite value`)));
    if (f.name === 'MAX') assert.ok(refs[largeFull].count > 0, 'VACUOUS: MAX with a ring above its static size produced no values');
    cases.forEach(([s, last], j) => {
      if (refs[j].count === 0) return;
      // Every other case dirties the slots first, so a read past what this call wrote sees its values.
      cases.forEach(([s2, last2], k) => {
        if (k === j || refs[k].count === 0) return;
        dirtying++;
        if (!same(run(f, wild, s2, last2), refs[k])) dirtied++;
      });
      assert.ok(same(run(f, normal, s, last), refs[j]), `${f.name} (${s} periods, bars 0..${last}): bits changed after dirtying calls`);
    });
  }
  assert.equal(dirtied, dirtying, 'a dirtying call reproduced the reference');
});
