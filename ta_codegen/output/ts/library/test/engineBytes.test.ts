/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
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
 *  111226 MF,CC  First Version
 */

// The default entry from the source tree, where the build has not written the
// engine's bytes module: ready() finds nothing to import.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as defaultEntry from '../src/engine/index.ts';
import * as jsEntry from '../src/index.ts';
import { engineStatus, fallThroughCount, setEngineMode } from '../src/runtime/wasm.ts';

test('ready() resolves to the TypeScript engine when the bytes cannot be imported, and every call still answers', async () => {
  assert.deepEqual(await defaultEntry.ready(), { engine: 'js', reason: 'unavailable' });
  assert.deepEqual(engineStatus(), { engine: 'js', reason: 'unavailable' });
  const close = Float64Array.from({ length: 64 }, (_, i) => 10 + (i % 5));
  setEngineMode('force');
  try {
    assert.deepEqual(defaultEntry.sma(close, { timePeriod: 4 }), jsEntry.sma(close, { timePeriod: 4 }));
  } finally {
    setEngineMode('table');
  }
  assert.equal(fallThroughCount(), 1);
});

test('the default entry exports the names of the ta-lib/js barrel, plus ready', () => {
  const names = Object.keys(jsEntry).sort();
  assert.deepEqual(Object.keys(defaultEntry).sort(), [...names, 'ready'].sort());
});
