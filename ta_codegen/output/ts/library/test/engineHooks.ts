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

// No subpath exports the engine's test hooks. In the installed package they are
// imported by file URL beside the entry 'ta-lib' resolves to, which gives the
// module instance that entry itself uses.

import type * as Wasm from '../src/runtime/wasm.ts';

const entry = import.meta.resolve('ta-lib');

export const hooks = (await import(new URL('../runtime/wasm.js', entry).href)) as typeof Wasm;

/** The `default` condition's entry: no bytes until `ready()`. Importing it does not import the Node entry. */
export const defaultEntry = new URL('./index.js', entry).href;

/** The `default` condition's `ta-lib/abstract`, which shares that engine and does not import the Node entry either. */
export const defaultAbstract = new URL('../abstract/index.js', entry).href;
