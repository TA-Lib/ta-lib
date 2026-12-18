// One shard of scripts/website_check.py; run that instead.
// Usage: node scripts/website_check.mjs <dist> <outdir> [--shard=I/N]
//   [--parts=anchors,hard,back,sidebar,search,shots] [--modes=reduce,no-preference]
//   [--only="href href"] [--limit=N]
// Writes <outdir>/results.json and screenshots. Chrome from TA_BROWSER (else
// google-chrome); Node >= 22 for the global WebSocket.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const [dist, outdir] = process.argv.slice(2).filter(a => !a.startsWith('--'));
const opt = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => a.slice(2).split('=')));
const limit = +(opt.limit || 1e9);
fs.mkdirSync(outdir, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

// The site's links are extensionless: serve /a/b from /a/b.html, /a/ from /a/index.html.
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.txt': 'text/plain', '.xml': 'application/xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const cands = p.endsWith('/') ? [p + 'index.html'] : [p, p + '.html', p + '/index.html'];
  for (const c of cands) {
    const f = path.join(dist, c);
    if (f.startsWith(path.resolve(dist)) && fs.existsSync(f) && fs.statSync(f).isFile()) {
      res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
      return fs.createReadStream(f).pipe(res);
    }
  }
  res.writeHead(404, { 'content-type': 'text/html' });
  fs.createReadStream(path.join(dist, '404.html')).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = process.env.TA_BROWSER || 'google-chrome';
const profile = fs.mkdtempSync(path.join(outdir, 'profile-'));
const chrome = spawn(browser, ['--headless=new', '--no-first-run', '--disable-gpu', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((res, rej) => {
  let buf = '';
  chrome.stderr.on('data', d => { buf += d; const m = buf.match(/ws:\/\/\S+/); if (m) res(m[0]); });
  setTimeout(() => rej(new Error('chrome did not start')), 20000);
});
const port9 = new URL(wsUrl).port;
const targets = await (await fetch(`http://127.0.0.1:${port9}/json`)).json();
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pending = new Map(); const errors = [];
let currentCtx = '';
ws.addEventListener('message', ev => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); }
  if (m.method === 'Runtime.exceptionThrown') errors.push({ ctx: currentCtx, kind: 'exception', text: m.params.exceptionDetails.exception?.description?.split('\n')[0] || m.params.exceptionDetails.text });
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push({ ctx: currentCtx, kind: 'log', text: m.params.entry.text + ' ' + (m.params.entry.url || '') });
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push({ ctx: currentCtx, kind: 'console', text: m.params.args.map(a => a.value ?? a.description).join(' ') });
});
const T0 = Date.now(); const log = (...a) => process.stderr.write(`[${((Date.now()-T0)/1000).toFixed(1)}s] ${a.join(' ')}\n`);
const cdp = (method, params = {}) => new Promise((res, rej) => { const i = ++id; const to = setTimeout(() => { if (pending.has(i)) { pending.delete(i); rej(new Error('cdp timeout ' + method)); } }, 15000); pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
await cdp('Runtime.enable'); await cdp('Log.enable'); await cdp('Page.enable');
const viewport = async (w, h, mobile = false) => cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile });
const motion = async (v) => cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: v }] });
const goto = async (url) => {
  await cdp('Page.navigate', { url });
  await sleep(150);
  await ev(`new Promise(r => { const t = Date.now(); (function w(){ if ((document.readyState === 'complete' && document.querySelector('[vp-content]')) || Date.now() - t > 8000) r(); else setTimeout(w, 50); })(); })`);
  await sleep(300);
};
const measure = (hash) => `(() => {
  const id = decodeURIComponent(${JSON.stringify(hash)}.slice(1));
  const el = document.getElementById(id);
  const nav = document.querySelector('#navbar, .vp-navbar');
  const navH = nav ? nav.getBoundingClientRect().height : 0;
  // Top of the visible text the target names: a heading's own text, or for an empty inline
  // <a id> the text right after it (its own box is lifted by CSS).
  let top = null;
  if (el) {
    const r = document.createRange();
    if (el.textContent.trim()) r.selectNodeContents(el);
    else {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      w.currentNode = el; let t = w.nextNode(); while (t && !t.textContent.trim()) t = w.nextNode();
      if (t) { r.setStart(t, 0); r.setEnd(t, Math.min(1, t.length)); } else r.selectNode(el);
    }
    const rects = [...r.getClientRects()].filter(x => x.height > 0);
    top = rects.length ? rects[0].top : el.getBoundingClientRect().top;
  }
  return { path: location.pathname, hash: location.hash, scrollY: Math.round(scrollY), found: !!el,
           top: top === null ? null : Math.round(top), navH: Math.round(navH),
           docTop: top === null ? null : Math.round(top + scrollY) };
})()`;
// Landed: the target's text is visible below the navbar, in the top half of the viewport
// (the theme may settle on the enclosing heading for an inline anchor); or the page is at its
// bottom and the target is on screen.
const landed = (m) => m.found && m.top >= m.navH - 2 && (m.top <= 450 || (m.atBottom && m.top < 880));
const settle = async (hash, min = 1000) => { const t = Date.now(); let last = null, same = 0, m; const traj = []; for (;;) { await sleep(100); m = await measureFull(hash); traj.push([Date.now() - t, m.scrollY, m.top, m.hash]); m.traj = traj; const k = m.path + m.hash + m.scrollY; same = k === last ? same + 1 : 0; last = k; if ((Date.now() - t >= min && same >= 4) || Date.now() - t > 4000) return m; } };
const measureFull = async (hash) => ({ ...(await ev(measure(hash))), atBottom: await ev(`Math.ceil(scrollY + innerHeight) >= document.documentElement.scrollHeight - 2`) });

const pages = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'assets') walk(f); } else if (e.name.endsWith('.html') && e.name !== '404.html') pages.push(f); } })(dist);
const urlOf = f => { let u = '/' + path.relative(dist, f).split(path.sep).join('/'); return u.endsWith('index.html') ? u.slice(0, -10) : u.slice(0, -5); };
const norm = p => p.replace(/\.html$/, '').replace(/\/index$/, '/');
const links = [];
for (const f of pages) {
  const html = fs.readFileSync(f, 'utf8');
  const content = html.slice(html.indexOf('vp-content') > 0 ? html.indexOf('vp-content') : 0);
  for (const m of content.matchAll(/<a [^>]*href="(\/[^"#]*)(#[^"]+)"/g)) {
    const src = urlOf(f);
    if (norm(m[1]) === norm(src)) continue;
    links.push({ src, href: m[1] + m[2], dst: m[1], hash: m[2] });
  }
}
const [shardI, shardN] = (opt.shard || '0/1').split('/').map(Number);
const parts = new Set((opt.parts || 'anchors,hard,back,sidebar,search,shots').split(','));
const uniq = [...new Map(links.map(l => [l.href, l])).values()].slice(0, limit).filter((_, i) => i % shardN === shardI).filter(l => !opt.only || opt.only.split(" ").includes(l.href));
const results = { dist, pages: pages.length, crossLinks: uniq.length, anchors: {}, hardLoad: [], back: [], sidebar: [], search: null, errors };
await viewport(1280, 900);

for (const mode of (parts.has('anchors') ? (opt.modes || 'reduce,no-preference').split(',') : [])) {
  await motion(mode);
  const out = results.anchors[mode] = [];
  for (const l of uniq) {
    currentCtx = `anchor[${mode}] ${l.src} -> ${l.href}`; log(currentCtx);
    try {
      await goto(base + l.src);
      const ok = await ev(`(() => { const a = [...document.querySelectorAll('[vp-content] a')].find(a => a.getAttribute('href') === ${JSON.stringify(l.href)} || a.getAttribute('href') === ${JSON.stringify(l.href.replace(/(\/[^/#]+)#/, '$1.html#'))}); if (!a) return false; a.scrollIntoView({block:'center'}); window.__a = a; return true; })()`);
      if (!ok) { out.push({ ...l, status: 'link-not-rendered' }); continue; }
      await sleep(400);
      const before = await ev('Math.round(scrollY)');
      await ev('window.__a.click()');
      const m = await settle(l.hash);
      const pathOk = norm(m.path) === norm(l.dst);
      out.push({ ...l, status: pathOk && landed(m) ? 'ok' : 'FAIL', before, ...m });
    } catch (e) { out.push({ ...l, status: 'error', err: String(e) }); }
  }
}

await motion('no-preference');
const targetsU = parts.has('hard') ? [...new Set(uniq.map(l => l.href))] : [];
for (const href of targetsU) {
  currentCtx = `hardload ${href}`; log(currentCtx);
  await goto(base + href);
  const m = await settle(href.slice(href.indexOf('#')));
  results.hardLoad.push({ href, status: landed(m) ? 'ok' : 'FAIL', ...m });
}

await motion('reduce');
for (const l of (parts.has('back') ? uniq.filter((_, i) => i % 5 === 0) : [])) {
  currentCtx = `back ${l.src} -> ${l.href}`;
  await goto(base + l.src);
  const ok = await ev(`(() => { const a = [...document.querySelectorAll('[vp-content] a')].find(a => a.getAttribute('href') === ${JSON.stringify(l.href)}); if (!a) return false; a.scrollIntoView({block:'center'}); window.__a = a; return true; })()`);
  if (!ok) continue;
  await sleep(400);
  const before = await ev('Math.round(scrollY)');
  await ev('window.__a.click()'); await settle(l.hash);
  await ev('history.back()'); await settle('#__none__');
  const after = await ev('({ path: location.pathname, y: Math.round(scrollY) })');
  results.back.push({ src: l.src, href: l.href, before, after, status: norm(after.path) === norm(l.src) && Math.abs(after.y - before) < 60 ? 'ok' : 'FAIL' });
}

const spaStarts = !parts.has('sidebar') ? [] : ['/', '/api/', '/spec/', '/functions/', '/install/'].filter(u => fs.existsSync(path.join(dist, u, 'index.html')));
for (const s of spaStarts) {
  currentCtx = `sidebar from ${s}`;
  await goto(base + s);
  await ev('window.__marker = 1');
  const hrefs = await ev(`[...document.querySelectorAll('#sidebar a[href^="/"], .vp-sidebar a[href^="/"]')].map(a => a.getAttribute('href')).filter(h => !h.includes('#')).slice(0, 6)`);
  for (const h of hrefs) {
    const h1before = await ev(`document.querySelector('[vp-content] h1, .vp-page-title h1')?.textContent || ''`);
    const clicked = await ev(`(() => { const a = [...document.querySelectorAll('#sidebar a, .vp-sidebar a')].find(a => a.getAttribute('href') === ${JSON.stringify(h)}); if (!a) return false; a.click(); return true; })()`);
    if (!clicked) continue;
    await sleep(1200);
    const r = await ev(`({ path: location.pathname, marker: window.__marker === 1, h1: document.querySelector('[vp-content] h1, .vp-page-title h1')?.textContent || '', y: Math.round(scrollY) })`);
    results.sidebar.push({ from: s, href: h, ...r, h1before, status: norm(r.path) === norm(h) && r.marker ? 'ok' : 'FAIL' });
  }
}

if (parts.has('search')) try {
  currentCtx = 'search';
  await goto(base + '/');
  const opened = await ev(`(() => { const b = document.querySelector('.slimsearch-button, [class*="search-button"], button[aria-label*="earch"]'); if (!b) return false; b.click(); return true; })()`);
  await sleep(800);
  const typed = await ev(`(() => { const i = document.querySelector('.slimsearch-modal input, [class*="search"] input'); if (!i) return false; i.focus(); return true; })()`);
  if (typed) await cdp('Input.insertText', { text: 'bollinger' });
  await sleep(2500);
  results.search = { opened, typed, results: await ev(`document.querySelectorAll('.slimsearch-result-item, [class*="search-result"] li, [class*="result-item"]').length`), sample: await ev(`[...document.querySelectorAll('.slimsearch-result-item, [class*="result-item"]')].slice(0,3).map(e => e.textContent.trim().slice(0,60))`) };
} catch (e) { results.search = { error: String(e) }; }

if (parts.has('shots')) {
currentCtx = 'screens';
await motion('no-preference');
const shots = [['/', 'home'], ['/functions/rsi', 'func-rsi'], ['/functions/', 'func-index'], ['/api/', 'api'], ['/spec/', 'spec'], ['/install/', 'install']];
for (const [w, h, tag] of [[1280, 900, 'desk'], [390, 844, 'mobile']]) {
  await viewport(w, h, tag === 'mobile');
  for (const [u, name] of shots) {
    await goto(base + u); await sleep(600);
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(outdir, `${tag}-${name}.png`), Buffer.from(data, 'base64'));
  }
}
await viewport(1280, 900);
await ev(`localStorage.setItem('vuepress-theme-hope-scheme', 'dark')`);
for (const [u, name] of [['/', 'home'], ['/functions/rsi', 'func-rsi']]) {
  await goto(base + u); await sleep(600);
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(outdir, `dark-${name}.png`), Buffer.from(data, 'base64'));
}

}
fs.writeFileSync(path.join(outdir, 'results.json'), JSON.stringify(results, null, 1));
const count = (a, s = 'ok') => `${a.filter(x => x.status === s).length}/${a.length}`;
console.log(`pages ${results.pages}, distinct cross-page hash targets in this shard ${results.crossLinks} (of ${links.length} links)`);
for (const [k, v] of Object.entries(results.anchors)) console.log(`anchor clicks [${k}]: ok ${count(v)}, not rendered ${v.filter(x => x.status === 'link-not-rendered').length}`);
console.log(`hard-load hash: ok ${count(results.hardLoad)}`);
console.log(`back: ok ${count(results.back)}`);
console.log(`sidebar SPA nav: ok ${count(results.sidebar)}`);
console.log(`search: ${JSON.stringify(results.search)}`);
console.log(`JS errors: ${errors.length}`); for (const e of errors.slice(0, 15)) console.log('  ', e.ctx, '|', e.kind, '|', e.text.slice(0, 200));
ws.close(); chrome.kill(); server.close();
await sleep(1000);
try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch {}
process.exit(0);
