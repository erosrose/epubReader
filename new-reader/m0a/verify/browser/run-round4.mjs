#!/usr/bin/env node
/**
 * Tester-owned Round-4 additions (runId 20261225-m0a-reverify3):
 *   - scrolled-slow-path: scrolled setFontSize / theme switch anchor hold (public applyRendition path)
 *   - v6-probe-smoke:     read-only smoke of ios-probe/index.html?auto=1 in desktop engines, capturing the
 *                         payload that the probe POSTs to /__result in memory (nothing is written to ios-probe/).
 * Usage: node verify/browser/run-round4.mjs --browser chromium --browser webkit --out <dir>
 * Serves on 127.0.0.1 ephemeral port only; the server is closed before exit.
 */
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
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
               '.css': 'text/css', '.json': 'application/json', '.epub': 'application/epub+zip', '.ttf': 'font/ttf' };
/** @type {{payload: any, at: number}[]} */
const postedResults = [];
const server = createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'POST' && url.pathname === '/__result') {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        try { postedResults.push({ payload: JSON.parse(Buffer.concat(chunks).toString('utf8')), at: Date.now() }); }
        catch { postedResults.push({ payload: { parseError: true }, at: Date.now() }); }
        res.writeHead(200, { 'content-type': 'text/plain' }); res.end('captured');
      });
      return;
    }
    let p;
    if (url.pathname.startsWith('/dist/')) p = join(ROOT, 'dist', normalize(url.pathname.slice('/dist/'.length)));
    else if (url.pathname.startsWith('/fixtures/')) p = join(ROOT, 'fixtures', normalize(url.pathname.slice('/fixtures/'.length)));
    else if (url.pathname.startsWith('/tester-fixtures/')) p = join(HERE, '..', 'fixtures', normalize(url.pathname.slice('/tester-fixtures/'.length)));
    else if (url.pathname.startsWith('/coder-fixtures/')) p = join(ROOT, 'fixtures', 'epub', normalize(url.pathname.slice('/coder-fixtures/'.length)));
    else if (url.pathname === '/ios-probe/index.html' || url.pathname === '/ios-probe/v6-probe.mjs') p = join(ROOT, 'ios-probe', normalize(url.pathname.slice('/ios-probe/'.length)));
    else p = join(HERE, normalize(decodeURIComponent(url.pathname)));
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

const SUMMARY = [];
for (const name of args.browsers) {
  const browser = await withTimeout(pw[name].launch({ timeout: 30000 }), 45000, `launch ${name}`);
  const version = browser.version();

  // ---------- 1) scrolled slow path: setFontSize / theme switch anchor hold ----------
  {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    const errs = [];
    page.on('pageerror', e => errs.push(String(e)));
    let checks = [], error = null;
    try {
      await page.goto(`http://127.0.0.1:${port}/suites3.html?suite=v3x`, { waitUntil: 'load', timeout: 15000 });
      await page.waitForFunction(() => window.__suiteReady === true, null, { timeout: 8000 });
      checks = await withTimeout(page.evaluate(() => window.__runScrolledSlowPath()), 90000, 'scrolledSlowPath');
    } catch (e) { error = String(e?.message ?? e); }
    writeFileSync(join(outDir, `suite-scrolled-slowpath-${name}.json`),
      JSON.stringify({ suite: 'scrolled-slowpath', browser: name, version, checks, pageErrors: errs, error }, null, 2));
    const failed = checks.filter(c => !c.pass);
    SUMMARY.push({ browser: name, version, suite: 'scrolled-slowpath', total: checks.length, passed: checks.length - failed.length, failed: failed.length, failedNames: failed.map(f => f.name), error, pageErrors: errs.length });
    console.log(`[${name}] scrolled-slowpath: ${checks.length - failed.length}/${checks.length} pageErrors=${errs.length}${error ? ' ERR=' + error : ''}`);
    await withTimeout(page.close(), 8000, 'close').catch(() => {});
  }

  // ---------- 2) ios-probe auto smoke (capture the POSTed payload in memory) ----------
  {
    const before = postedResults.length;
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    const errs = [];
    page.on('pageerror', e => errs.push(String(e)));
    let smoke = null, error = null;
    try {
      await page.goto(`http://127.0.0.1:${port}/ios-probe/index.html?auto=1&mode=desktop-smoke&device=local-${name}`, { waitUntil: 'load', timeout: 15000 });
      const t0 = Date.now();
      while (postedResults.length === before && Date.now() - t0 < 40000) await new Promise(r => setTimeout(r, 100));
      const got = postedResults.length > before ? postedResults[postedResults.length - 1].payload : null;
      const td = got?.items?.textdecoder, css = got?.items?.cssHighlights, rn = got?.items?.render, en = got?.items?.encodedEpubs;
      smoke = {
        posted: !!got,
        pass: got?.pass ?? null,
        env: got ? { userAgent: got.env?.userAgent, hasHighlight: got.env?.hasHighlight, hasHighlightRegistry: got.env?.hasHighlightRegistry, hasWKMessageHandlers: got.env?.hasWKMessageHandlers, mode: got.env?.mode, href: got.env?.href } : null,
        textdecoder: td ? { pass: td.pass, nativePass: td.nativePass, nativeTotal: td.nativeTotal, apiPass: td.apiPass, apiTotal: td.apiTotal, nativeFails: (td.rows ?? []).filter(r => r.native && r.native.ok === false).map(r => r.label) } : null,
        cssHighlights: css ? { pass: css.pass, hasCtor: css.hasCtor, hasRegistry: css.hasRegistry, registryKind: css.registryKind, apiSupportsCssHighlights: css.apiSupportsCssHighlights, registered: css.registered, removed: css.removed, registeredByStyle: css.registeredByStyle, rangeRects: css.rangeRects, path: css.path, overlayFallback: css.overlayFallback ?? null, error: css.error ?? null } : null,
        render: rn ? { pass: rn.pass, sandbox: rn.sandbox, sandboxExactlyAllowSameOrigin: rn.sandboxExactlyAllowSameOrigin, inBookScriptDidNotRun: rn.inBookScriptDidNotRun, pColor: rn.pColor, bgBlob: rn.bgBlob, img: rn.img, digest: rn.digest?.before?.textHash } : null,
        encodedEpubs: en ? { pass: en.pass, books: (en.books ?? []).map(b => ({ name: b.name, pass: b.pass, declared: b.declared, codec: b.codec, title: b.title, replacementCount: b.replacementCount, anchorFound: b.anchorFound })) } : null,
        postedPayload: got, // full payload for audit (local desktop smoke)
      };
    } catch (e) { error = String(e?.message ?? e); }
    const c = smoke?.cssHighlights;
    const ok = !!smoke?.posted && c?.hasRegistry === true && c?.registered === true && c?.removed === true && c?.path === 'css-highlight' && c?.registryKind === '[object HighlightRegistry]';
    writeFileSync(join(outDir, `probe-smoke-${name}.json`),
      JSON.stringify({ browser: name, version, ok, smoke, error, pageErrors: errs }, null, 2));
    SUMMARY.push({ browser: name, version, suite: 'probe-smoke', total: 1, passed: ok ? 1 : 0, failed: ok ? 0 : 1, failedNames: ok ? [] : ['probe-smoke'], error, pageErrors: errs.length });
    console.log(`[${name}] probe-smoke: ${ok ? 'PASS' : 'FAIL'} css=${JSON.stringify(c)} pageErrors=${errs.length}${error ? ' ERR=' + error : ''}`);
    await withTimeout(page.close(), 8000, 'close').catch(() => {});
  }

  await withTimeout(browser.close(), 10000, 'close').catch(() => {});
}
writeFileSync(join(outDir, 'round4-summary.json'), JSON.stringify({ timestamp: new Date().toISOString(), results: SUMMARY }, null, 2));
server.close();
process.exit(SUMMARY.some(r => r.error || r.failed > 0) ? 1 : 0);
