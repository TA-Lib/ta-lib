// Usage: node scripts/ts_node_bundles.mjs <library dir>
//
// Writes dist/node/: `ta-lib/abstract` and `ta-lib/js/abstract` as a few files,
// for Node and Bun, which take a quarter of a second to load their 800 modules
// one by one. Run after scripts/ts_wasm_bytes.mjs.
//
// Both are split from one build, and dist/runtime/ and dist/enums.js stay
// outside it: a class held twice splits the package, and a Core built through
// one entry is then refused by another.
import { createRequire } from 'node:module';
import { rmSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const library = resolve(process.argv[2] ?? '');
const dist = join(library, 'dist');
const out = join(dist, 'node');

function fail(message) {
  console.error(`ts_node_bundles: ${message}`);
  process.exit(1);
}

if (process.argv.length !== 3) {
  fail('usage: node scripts/ts_node_bundles.mjs <library dir>');
}
try {
  statSync(join(dist, 'runtime', 'wasmBytes.js'));
} catch {
  fail(`${join(dist, 'runtime', 'wasmBytes.js')} is missing; run scripts/ts_wasm_bytes.mjs first`);
}

const esbuild = createRequire(join(library, '..', 'package.json'))('esbuild');
// Keeps the shared names in V8's first 127 import slots; each use of a later one
// compiles to longer bytecode, which counts against the inlining budget. V8
// numbers a module's imports in the order of their local names: hence one import
// per name, not one per source module as esbuild writes for an external file,
// and the `$`, which sorts first.
const shared = {
  name: 'shared-modules',
  setup(build) {
    build.onResolve({ filter: /^\./ }, ({ path, resolveDir, kind, namespace }) => {
      if (kind === 'entry-point') return undefined;
      if (namespace === 'shared') return { path, external: true };
      const module = relative(dist, resolve(resolveDir, path)).replaceAll('\\', '/');
      return module === 'enums.js' || module.startsWith('runtime/') ? { path: module, namespace: 'shared', sideEffects: false } : undefined;
    });
    build.onLoad({ filter: /./, namespace: 'shared' }, async ({ path }) => {
      const names = Object.keys(await import(pathToFileURL(join(dist, path)).href));
      return {
        contents: `import { ${names.map((n) => `${n} as $${n}`).join(', ')} } from '../${path}';
          export { ${names.map((n) => `$${n} as ${n}`).join(', ')} };`,
      };
    });
  },
};

rmSync(out, { recursive: true, force: true });
const { metafile } = await esbuild.build({
  absWorkingDir: dist,
  entryPoints: {
    abstract: './abstract/node.js',
    'js-abstract': './js/abstract/index.js',
  },
  outdir: out,
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'node',
  target: 'es2022',
  minifyWhitespace: true,
  lineLimit: 200, // Node prints the whole source line an uncaught error comes from.
  chunkNames: 'chunk-[hash]',
  plugins: [shared],
  metafile: true,
  logLevel: 'warning',
});
const files = Object.values(metafile.outputs);
console.log(`ts_node_bundles: ${relative(library, out)} holds ${files.length} files (${files.reduce((n, f) => n + f.bytes, 0)} bytes)`);
