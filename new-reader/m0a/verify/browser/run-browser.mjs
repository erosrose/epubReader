#!/usr/bin/env node
/**
 * Tester-owned independent browser probes (V6 capability + V4 geometry truth table).
 *
 * Runs only after Coder has installed playwright into new-reader/m0a/node_modules.
 * Usage:
 *   node verify/browser/run-browser.mjs --browser chromium [--browser webkit] [--out verify/evidence/<runId>]
 *
 * Serves verify/browser/ via http.createServer and drives checks.html. No Coder imports.
 * Always terminates (explicit process.exit; per-scenario timeout).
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
  out.out ??= join(ROOT, 'verify', 'evidence', new Date().toISOString().replace(/[:.]/g, '-'));
  return out;
}

const args = parseArgs(process.argv);
const outDir = join(args.out);
mkdirSync(outDir, { recursive: true });

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
               '.css': 'text/css', '.json': 'application/json', '.epub': 'application/epub+zip' };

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

let pw;
try {
  pw = await import(join(ROOT, 'node_modules', 'playwright', 'index.mjs'))
    .catch(() => import(join(ROOT, 'node_modules', 'playwright', 'index.js')));
} catch (e) {
  console.error('playwright not installed in new-reader/m0a/node_modules; cannot run browser probes');
  writeFileSync(join(outDir, 'browser.json'), JSON.stringify({
    schema: 'm0a-independent-browser/v1', timestamp: new Date().toISOString(), node: process.version,
    browsers: Object.fromEntries(args.browsers.map(b => [b, { launched: false, error: 'playwright missing' }])),
  }, null, 2));
  server.close();
  process.exit(2);
}

// V4/V6 scenario matrix. Independent expected values are computed inside checks.html.
const GEOMETRY_MATRIX = [
  { name: 'baseline', hostScroll: 0, iframeScroll: 0, border: 0, scale: 1 },
  { name: 'border-4', hostScroll: 0, iframeScroll: 0, border: 4, scale: 1 },
  { name: 'border-6-scale-1.5', hostScroll: 0, iframeScroll: 0, border: 6, scale: 1.5 },
  { name: 'border-4-scale-1.5', hostScroll: 0, iframeScroll: 0, border: 4, scale: 1.5 },
  { name: 'iframe-scroll-200', hostScroll: 0, iframeScroll: 200, border: 0, scale: 1 },
  { name: 'iframe-scroll-border', hostScroll: 0, iframeScroll: 200, border: 4, scale: 1 },
  { name: 'host-scroll-120', hostScroll: 120, iframeScroll: 0, border: 0, scale: 1 },
  { name: 'host+iframe-scroll', hostScroll: 120, iframeScroll: 200, border: 4, scale: 1 },
  { name: 'scale-0.85', hostScroll: 120, iframeScroll: 200, border: 4, scale: 0.85 },
  { name: 'scale-1.25-border-6', hostScroll: 60, iframeScroll: 100, border: 6, scale: 1.25 },
];
const TOL_PX = 2;

function maxRectErr(a, b) {
  return Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top), Math.abs(a.right - b.right), Math.abs(a.bottom - b.bottom));
}

const summary = { schema: 'm0a-independent-browser/v1', timestamp: new Date().toISOString(),
                  node: process.version, port, tolerancePx: TOL_PX, browsers: {} };

for (const name of args.browsers) {
  const entry = { name, launched: false, error: null };
  try {
    const browser = await withTimeout(pw[name].launch({ timeout: 30000 }), 45000, `launch ${name}`);
    entry.launched = true;
    entry.version = browser.version();
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(String(e)));
    await page.goto(`http://127.0.0.1:${port}/checks.html`, { waitUntil: 'load', timeout: 15000 });
    await page.waitForFunction(() => !!window.__m0aChecks, null, { timeout: 5000 });
    entry.textDecoder = await page.evaluate(() => window.__m0aChecks.probeTextDecoder());
    entry.highlight = await page.evaluate(() => window.__m0aChecks.probeHighlight());
    entry.geometry = [];
    for (const sc of GEOMETRY_MATRIX) {
      try {
        const r = await withTimeout(page.evaluate(p => window.__m0aChecks.geometryScenario(p), sc), 6000, sc.name);
        const errA = maxRectErr(r.expectedA[0], r.truthMirrorRect);
        const errB = maxRectErr(r.expectedB[0], r.truthMirrorRect);
        entry.geometry.push({ name: sc.name, params: sc, ...r, errorA_vs_truth_px: errA, errorB_vs_truth_px: errB });
      } catch (e) {
        entry.geometry.push({ name: sc.name, params: sc, error: String(e?.message ?? e) });
      }
    }
    entry.pageErrors = pageErrors;
    await page.screenshot({ path: join(outDir, `browser-${name}-probes.png`), timeout: 10000 });
    if (name === 'chromium' || name === 'webkit') {
      entry.suites = {};
      for (const suite of ['v2', 'v3', 'v3fixed', 'v4', 'v5']) {
        const sp = await browser.newPage({ viewport: { width: 1024, height: 768 } });
        const serr = [];
        sp.on('pageerror', e => serr.push(String(e)));
        try {
          await sp.goto(`http://127.0.0.1:${port}/suites.html?suite=${suite}`, { waitUntil: 'load', timeout: 15000 });
          await sp.waitForFunction(() => window.__suiteReady === true, null, { timeout: 5000 });
          const res = await withTimeout(sp.evaluate(s => window.__runSuite(s), suite), 60000, `suite ${suite}`);
          entry.suites[suite] = { checks: res, pageErrors: serr };
          writeFileSync(join(outDir, `suite-${suite}-${name}.json`), JSON.stringify({ suite, browser: name, version: entry.version, checks: res, pageErrors: serr }, null, 2));
        } catch (e) {
          entry.suites[suite] = { error: String(e?.message ?? e), pageErrors: serr };
          writeFileSync(join(outDir, `suite-${suite}-${name}.json`), JSON.stringify({ suite, browser: name, version: entry.version, error: String(e?.message ?? e), pageErrors: serr }, null, 2));
        }
        await withTimeout(sp.close(), 8000, 'close suite page').catch(() => {});
      }
    }
    await withTimeout(browser.close(), 10000, 'close').catch(() => {});
  } catch (e) {
    entry.error = String(e?.message ?? e);
    try { if (pw[name] && entry.browser) await entry.browser.close(); } catch {}
  }
  summary.browsers[name] = entry;
}

writeFileSync(join(outDir, 'browser.json'), JSON.stringify(summary, null, 2));
server.close();
console.log(JSON.stringify(Object.fromEntries(Object.entries(summary.browsers).map(([k, v]) => [k,
  { launched: v.launched, version: v.version ?? null, highlight: v.highlight ?? null, error: v.error ?? null,
    geometry: (v.geometry ?? []).map(g => g.error ? `${g.name}:ERR` : `${g.name}:A=${g.errorA_vs_truth_px.toFixed(2)} B=${g.errorB_vs_truth_px.toFixed(2)}`) }]))));
process.exit(0);
