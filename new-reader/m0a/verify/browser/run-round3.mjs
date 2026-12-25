#!/usr/bin/env node
/**
 * Tester-owned Round-3 gap suites (runId 20261225-m0a-reverify2): v3x, v5overlay, v7.
 * Usage: node verify/browser/run-round3.mjs --browser chromium --browser webkit --out <dir>
 * Serves the same static roots as run-browser.mjs on 127.0.0.1 (ephemeral port).
 * For the v5overlay suite the content iframe's own window has the CSS Highlight API removed
 * (delete Highlight / CSS.highlights on the iframe contentWindow) so the reader must take its
 * overlay fallback through its real capability check (supportsCssHighlights(iframe.contentWindow)).
 */
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');

function parseArgs(argv) {
  const out = { browsers: [], out: null };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--browser') out.browsers.push(argv[++i]);
    else if (argv[i] === '--out') out.out = argv[++i];
  }
  if (!out.browsers.length) out.browsers.push('chromium');
  if (!out.out) { console.error('--out is required'); process.exit(2); }
  return out;
}
const args = parseArgs(process.argv);
const outDir = join(args.out);
mkdirSync(outDir, { recursive: true });

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
               '.css': 'text/css', '.json': 'application/json', '.epub': 'application/epub+zip',
               '.ttf': 'font/ttf' };
const server = createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    let p;
    if (url.pathname.startsWith('/dist/')) p = join(ROOT, 'dist', url.pathname.slice('/dist/'.length));
    else if (url.pathname.startsWith('/fixtures/')) p = join(ROOT, 'verify', 'fixtures', url.pathname.slice('/fixtures/'.length));
    else if (url.pathname.startsWith('/coder-fixtures/')) p = join(ROOT, 'fixtures', 'epub', url.pathname.slice('/coder-fixtures/'.length));
    else p = join(HERE, decodeURIComponent(url.pathname));
    if (!p.startsWith(ROOT) || !existsSync(p)) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'content-type': MIME[extname(p)] ?? 'application/octet-stream' });
    res.end(readFileSync(p));
  } catch (e) { res.writeHead(500); res.end(String(e)); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const withTimeout = (p, ms, label) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout ${ms}ms: ${label}`)), ms)),
]);
const pw = await import(join(ROOT, 'node_modules', 'playwright', 'index.mjs'))
  .catch(() => import(join(ROOT, 'node_modules', 'playwright', 'index.js')));

function disableCssHighlightInContentWindow() {
  const strip = (w) => {
    try { delete w.Highlight; } catch { /* ignore */ }
    try { Object.defineProperty(w, 'Highlight', { value: undefined, configurable: true }); } catch { /* ignore */ }
    try { if (w.CSS) Object.defineProperty(w.CSS, 'highlights', { value: undefined, configurable: true }); } catch { /* ignore */ }
  };
  const origCreate = Document.prototype.createElement;
  Document.prototype.createElement = function (tag, opts) {
    const el = origCreate.call(this, tag, opts);
    if (String(tag).toLowerCase() === 'iframe') {
      const desc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
      Object.defineProperty(el, 'contentWindow', {
        configurable: true,
        get() {
          const w = desc.get.call(el);
          if (w) { try { strip(w); } catch { /* ignore */ } }
          return w;
        },
      });
    }
    return el;
  };
}

const SUMMARY = [];
for (const name of args.browsers) {
  const browser = await withTimeout(pw[name].launch({ timeout: 30000 }), 45000, `launch ${name}`);
  const version = browser.version();
  for (const suite of ['v3x', 'v7', 'v5overlay']) {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    if (suite === 'v5overlay') await page.addInitScript(disableCssHighlightInContentWindow);
    const errs = [];
    page.on('pageerror', e => errs.push(String(e)));
    let rec;
    try {
      await page.goto(`http://127.0.0.1:${port}/suites3.html?suite=${suite}`, { waitUntil: 'load', timeout: 15000 });
      await page.waitForFunction(() => window.__suiteReady === true, null, { timeout: 8000 });
      const checks = await withTimeout(page.evaluate(s => window.__runSuite(s), suite), 90000, `suite ${suite}`);
      rec = { suite, browser: name, version, checks, pageErrors: errs };
    } catch (e) {
      rec = { suite, browser: name, version, error: String(e?.message ?? e), pageErrors: errs };
    }
    writeFileSync(join(outDir, `suite-${suite}-${name}.json`), JSON.stringify(rec, null, 2));
    const failed = (rec.checks ?? []).filter(c => !c.pass);
    SUMMARY.push({ browser: name, version, suite,
      total: rec.checks?.length ?? 0, passed: (rec.checks ?? []).length - failed.length, failed: failed.length,
      failedNames: failed.map(f => f.name), error: rec.error ?? null, pageErrors: errs.length });
    console.log(`[${name}] ${suite}: ${(rec.checks ?? []).length - failed.length}/${(rec.checks ?? []).length} pageErrors=${errs.length}${rec.error ? ' ERR=' + rec.error : ''}`);
    await withTimeout(page.close(), 8000, 'close').catch(() => {});
  }
  await withTimeout(browser.close(), 10000, 'close').catch(() => {});
}
writeFileSync(join(outDir, 'round3-summary.json'), JSON.stringify({ timestamp: new Date().toISOString(), results: SUMMARY }, null, 2));
server.close();
process.exit(SUMMARY.some(r => r.error || r.failed > 0) ? 1 : 0);
