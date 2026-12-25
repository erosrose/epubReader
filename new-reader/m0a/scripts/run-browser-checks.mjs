#!/usr/bin/env node
/**
 * Coder-side browser checks (complements Tester's verify/browser/run-browser.mjs).
 * Serves new-reader/m0a over 127.0.0.1 (random port, closed on exit) and drives
 * browser/index.html + browser/harness.mjs suites (probe, v2, v3, v4, v5) via Playwright.
 *
 * Usage:
 *   node scripts/run-browser-checks.mjs [--browser=chromium|webkit] [--suite=all|probe|v2|v3|v4|v5]
 *                                       [--evidence=<dir>]
 *
 * Exit codes: 0 = all requested suites passed with no page errors; 1 = suite failure or page/
 * console error; 2 = playwright missing or browser launch failed (recorded truthfully in JSON).
 */
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname, extname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

const args = { browser: 'chromium', suite: 'all', evidence: join(ROOT, 'evidence') };
for (const a of process.argv.slice(2)) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  if (!m) continue;
  if (m[1] === 'browser' && m[2]) args.browser = m[2];
  else if (m[1] === 'suite' && m[2]) args.suite = m[2];
  else if (m[1] === 'evidence' && m[2]) args.evidence = m[2];
}
const outDir = join(args.evidence, `coder-browser-${args.browser}`);
const shotDir = join(outDir, 'screenshots');
mkdirSync(shotDir, { recursive: true });

const SUITE_ALIASES = {
  probe: 'probe', v6: 'probe',
  v2: 'v2', render: 'v2',
  v3: 'v3', pagination: 'v3',
  v4: 'v4', geometry: 'v4',
  v5: 'v5', highlight: 'v5',
  v7: 'v7', selection: 'v7'
};
const ALL_SUITES = ['probe', 'v2', 'v3', 'v4', 'v5', 'v7'];
const requested = args.suite === 'all' ? ALL_SUITES : [SUITE_ALIASES[args.suite] ?? args.suite];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.epub': 'application/epub+zip',
  '.ttf': 'font/ttf'
};

const server = createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    const file = join(ROOT, rel);
    if (!file.startsWith(ROOT + sep) || !existsSync(file)) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  } catch (e) {
    res.writeHead(500);
    res.end(String(e));
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const result = {
  schema: 'm0a-coder-browser-suites/v1',
  browser: args.browser,
  suite: args.suite,
  requested,
  launched: false,
  version: null,
  error: null,
  pageErrors: [],
  consoleErrors: [],
  blockedScriptMessages: [],
  suites: {},
  cssHighlightsSupported: null,
  screenshots: [],
  startedAt: new Date().toISOString()
};

let exitCode = 1;
let browser = null;
try {
  let pw;
  try {
    pw = await import(join(ROOT, 'node_modules', 'playwright', 'index.mjs'))
      .catch(() => import(join(ROOT, 'node_modules', 'playwright', 'index.js')));
  } catch (e) {
    result.error = 'playwright not installed in new-reader/m0a/node_modules: ' + String(e?.stack ?? e);
    exitCode = 2;
    throw new Error(result.error);
  }
  if (!pw[args.browser]) {
    result.error = `unknown browser: ${args.browser}`;
    exitCode = 2;
    throw new Error(result.error);
  }
  try {
    browser = await pw[args.browser].launch();
  } catch (e) {
    result.error = 'launch failed: ' + String(e?.stack ?? e);
    exitCode = 2;
    throw new Error(result.error);
  }
  result.launched = true;
  result.version = browser.version();

  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  page.on('pageerror', (e) => result.pageErrors.push(String(e?.stack ?? e)));
  // In-book scripts are hard-banned by the sandbox; Chromium/WebKit print a console error
  // when they block them (expected evidence, asserted in v2.inBookScriptDidNotRun). Keep
  // them separate from unexpected console errors.
  result.blockedScriptMessages = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (/Blocked script execution/i.test(text) && /sandboxed/i.test(text)) result.blockedScriptMessages.push(text);
    else result.consoleErrors.push(text);
  });
  await page.exposeFunction('__m0aShot', async (label) => {
    const safe = String(label).replace(/[^a-zA-Z0-9_.-]+/g, '_');
    const file = join(shotDir, `${args.browser}-${safe}.png`);
    await page.screenshot({ path: file });
    result.screenshots.push(file);
    return file;
  });

  await page.goto(`http://127.0.0.1:${port}/browser/index.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__m0a && typeof window.__m0a.runSuiteToSlot === 'function', null, { timeout: 15000 });

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Diagnostic: log poll attempts/errors to stderr (M0A_RUNNER_DEBUG=1).
  const debug = (...a) => { if (process.env.M0A_RUNNER_DEBUG === '1') console.error('[runner]', ...a); };
  // A child-iframe navigation during reader.open can transiently abort an in-flight CDP
  // evaluate ("Execution context was destroyed") even though the parent document survives.
  // Suites report through window.__m0aSlot so polling can simply retry on that error.
  const evalRetry = async (fn, arg, attempts = 40) => {
    let lastErr = null;
    for (let i = 0; i < attempts; i++) {
      try {
        return await page.evaluate(fn, arg);
      } catch (e) {
        lastErr = e;
        const msg = String(e?.message ?? e);
        debug('evaluate attempt', i, 'error:', msg.slice(0, 120));
        if (!/Execution context was destroyed|Cannot find context|navigation/i.test(msg)) throw e;
        await sleep(100);
      }
    }
    throw lastErr;
  };

  for (const name of requested) {
    await evalRetry(([suiteName, browserName]) => {
      window.__m0aSlot = window.__m0aSlot || {};
      window.__m0aSlot[suiteName] = { status: 'pending' };
      window.__m0a.runSuiteToSlot(suiteName, { browser: browserName });
      return true;
    }, [name, args.browser]);
    let slot = null;
    const deadline = Date.now() + 180000;
    let polls = 0;
    for (;;) {
      slot = await evalRetry((suiteName) => window.__m0aSlot?.[suiteName] ?? null, name);
      if (polls++ === 0) debug('suite', name, 'first poll', JSON.stringify(slot)?.slice(0, 120));
      if (slot && slot.status !== 'pending') break;
      if (Date.now() > deadline) {
        slot = { status: 'error', error: `suite ${name} timed out after 180s` };
        break;
      }
      await sleep(100);
    }
    const res = slot.status === 'done'
      ? slot.result
      : { suite: name, checks: [{ id: 'suite', pass: false, detail: slot.error ?? 'unknown error' }], passed: 0, failed: 1, error: slot.error ?? 'unknown error' };
    result.suites[name] = res;
    writeFileSync(join(outDir, `suite-${name}.json`), JSON.stringify(res, null, 2));
    if (res && res.capability && typeof res.capability.cssHighlightsSupported === 'boolean') {
      result.cssHighlightsSupported = res.capability.cssHighlightsSupported;
    }
  }

  const allOk = requested.length > 0 && requested.every((n) => {
    const s = result.suites[n];
    return s && s.failed === 0 && !s.error;
  });
  exitCode = allOk && result.pageErrors.length === 0 && result.consoleErrors.length === 0 ? 0 : 1;
} catch (e) {
  if (!result.error) result.error = String(e?.stack ?? e);
  if (exitCode === 1 && !result.launched) exitCode = 2;
} finally {
  try { if (browser) await browser.close(); } catch { /* ignore */ }
  server.close();
  result.exitCode = exitCode;
  result.finishedAt = new Date().toISOString();
  writeFileSync(join(outDir, 'browser.json'), JSON.stringify(result, null, 2));
}

const summary = {
  browser: args.browser,
  version: result.version,
  launched: result.launched,
  error: result.error ? result.error.split('\n')[0] : null,
  cssHighlightsSupported: result.cssHighlightsSupported,
  exitCode
};
for (const name of requested) {
  const s = result.suites[name];
  summary[name] = s ? { passed: s.passed, failed: s.failed, total: s.checks?.length ?? 0, error: s.error ? String(s.error).split('\n')[0] : null } : null;
}
summary.pageErrors = result.pageErrors.length;
summary.consoleErrors = result.consoleErrors.length;
summary.blockedScriptMessages = (result.blockedScriptMessages ?? []).length;
summary.evidence = outDir;
console.log(JSON.stringify(summary, null, 2));
process.exit(exitCode);
