// Usage: node core.mjs
// Exits 1 unless both Abstract API entries load from dist/node/ with their class
// names intact, every entry exports the same TALibError, and a Core built through
// any entry, by import or by require(), is accepted by every other.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BUNDLED = ['ta-lib/abstract', 'ta-lib/js/abstract'];
const close = Float64Array.from({ length: 50 }, (_, i) => 1 + i);
const failures = [];

const modules = [];
for (const spec of ['ta-lib', 'ta-lib/js', ...BUNDLED, 'ta-lib/abstract/stream', 'ta-lib/js/abstract/stream', 'ta-lib/batch/sma', 'ta-lib/js/batch/sma', 'ta-lib/stream/sma']) {
  modules.push([`import ${spec}`, await import(spec)], [`require ${spec}`, require(spec)]);
}
for (const spec of BUNDLED) {
  for (const url of [import.meta.resolve(spec), require.resolve(spec).replaceAll('\\', '/')]) {
    if (!/\/dist\/node\/[\w-]+\.js$/.test(url)) failures.push(`${spec} loads ${url}`);
  }
}

for (const [name, m] of modules) {
  if (m.TALibError !== modules[0][1].TALibError) failures.push(`${name} has a TALibError of its own`);
  if (!m.Functions) continue;
  const info = m.Functions.byName('SMA');
  const streams = name.endsWith('/stream');
  const holder = streams ? info.newStream().setInput(0, close) : info.newCall();
  const names = [info, holder, ...(streams ? [holder.open()] : [])].map((o) => o.constructor.name).join();
  if (names !== (streams ? 'StreamFuncInfo,StreamHolder,FuncStream' : 'FuncInfo,ParamHolder')) failures.push(`${name} names its classes ${names}`);
}

const makers = modules.filter(([, m]) => m.CoreBuilder);
const takers = modules.flatMap(([name, m]) => [
  ...(m.sma ? [[name, (core) => m.sma(close, { timePeriod: 3, core })]] : []),
  ...(m.Functions ? [[name, (core) => (name.endsWith('/stream') ? m.Functions.byName('SMA').newStream(core) : m.Functions.byName('SMA').newCall(core))]] : []),
  ...(m.smaOpen ? [[name, (core) => m.smaOpen(close, { timePeriod: 3, core })]] : []),
]);
for (const [maker, { CoreBuilder }] of makers) {
  const core = new CoreBuilder().build();
  for (const [taker, call] of takers) {
    try {
      call(core);
    } catch (e) {
      failures.push(`a Core from ${maker} given to ${taker}: ${e.message}`);
    }
  }
}
if (makers.length < 4 || takers.length < 8) failures.push(`only ${makers.length} entries build a Core and ${takers.length} calls take one`);
if (failures.length) {
  console.error(failures.slice(0, 10).join('\n'));
  process.exit(1);
}
console.log(`core.mjs: a Core from each of ${makers.length} modules is accepted by ${takers.length} calls; one TALibError; ${BUNDLED.join(', ')} load from dist/node/`);
