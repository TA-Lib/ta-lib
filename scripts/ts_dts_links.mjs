// SPDX-License-Identifier: BSD-3-Clause
// Usage: node scripts/ts_dts_links.mjs <library dir>
//
// Puts back, in each emitted .d.ts, the `import type` of a name its TSDoc
// links and nothing else uses: tsc drops such an import, and the link then
// resolves to nothing in a caller's editor. A type import loads no module.
// Then fails on a {@link} whose head the .d.ts neither declares nor imports.
// Run after tsc has emitted the declarations into <library>/dist.
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const library = resolve(process.argv[2] ?? '');
const dist = join(library, 'dist');
const src = join(library, 'src');

function fail(message) {
  console.error(`ts_dts_links: ${message}`);
  process.exit(1);
}

function files(path) {
  return statSync(path).isDirectory() ? readdirSync(path).flatMap((name) => files(join(path, name))) : [path];
}

const TYPE_IMPORT = /^import type \{ ([^}]*) \} from '([^']+)';$/gm;
const BOUND = /^import(?: type)? \{ ([^}]*) \}|^export(?: type)? \{ ([^}]*) \}(?! from)|^(?:export )?(?:declare )?(?:abstract )?(?:function|class|const|let|interface|type|enum|namespace) (\w+)/gm;

if (process.argv.length !== 3) {
  fail('usage: node scripts/ts_dts_links.mjs <library dir>');
}
function boundNames(text) {
  const bound = new Set();
  for (const m of text.matchAll(BOUND)) {
    for (const name of (m[1] ?? m[2])?.split(',') ?? [m[3]]) bound.add(name.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop());
  }
  return bound;
}

const declarations = files(dist).filter((f) => f.endsWith('.d.ts'));
let written = 0;
for (const dts of declarations) {
  let source;
  try {
    source = readFileSync(join(src, relative(dist, dts)).replace(/\.d\.ts$/, '.ts'), 'utf8');
  } catch {
    continue;
  }
  const text = readFileSync(dts, 'utf8');
  const bound = boundNames(text);
  const missing = [];
  for (const [, names, from] of source.matchAll(TYPE_IMPORT)) {
    const wanted = names.split(',').map((n) => n.trim()).filter((n) => !bound.has(n) && new RegExp(`\\{@link(?:code|plain)?\\s+${n}[}.#~|\\s]`).test(text));
    if (wanted.length > 0) missing.push(`import type { ${wanted.join(', ')} } from '${from}';\n`);
  }
  if (missing.length === 0) continue;
  const head = text.match(/^(?:\/\*![^\n]*\n)?(?:import [^\n]*\n)*/)[0];
  writeFileSync(dts, head + missing.join('') + text.slice(head.length));
  written++;
}
let links = 0;
const dangling = [];
for (const dts of declarations) {
  const text = readFileSync(dts, 'utf8');
  const bound = boundNames(text);
  for (const [, target] of text.matchAll(/\{@link(?:code|plain)?\s+([^}|\s]+)/g)) {
    if (/^https?:/.test(target)) continue;
    links++;
    if (!bound.has(target.split(/[.#~]/)[0])) dangling.push(`${relative(dist, dts)}: {@link ${target}}`);
  }
}
if (dangling.length > 0) {
  fail(`${dangling.length} {@link} resolve to nothing, e.g. ${dangling.slice(0, 5).join('; ')}`);
}
if (links < 5000) {
  fail(`only ${links} {@link} found in dist/*.d.ts; was the TSDoc stripped?`);
}
console.log(`ts_dts_links: ${written} declaration files take back the type imports their links need; ${links} links resolve`);
