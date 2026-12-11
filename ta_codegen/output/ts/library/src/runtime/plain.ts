// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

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
 *  111726 MF,CC  First Version
 */

import type { EngineStatus } from './wasm.ts';

const NO_ENGINE: EngineStatus = Object.freeze({ engine: 'js', reason: 'unavailable' });

/** @internal The status of an entry that has no engine. */
export function noEngine(): EngineStatus {
  return NO_ENGINE;
}

/**
 * Resolves to `{ engine: 'js', reason: 'unavailable' }` at once. This entry,
 * which the `workerd`, `edge-light` and `react-native` conditions select for
 * runtimes that cannot compile WebAssembly from bytes, has no engine: every
 * call runs in TypeScript, with the same values. Never rejects.
 */
export function ready(): Promise<EngineStatus> {
  return Promise.resolve(NO_ENGINE);
}
