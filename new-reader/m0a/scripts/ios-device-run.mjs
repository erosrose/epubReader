#!/usr/bin/env node
/**
 * M0a V6 real-device (iOS WKWebView / mobile Safari / simulator Safari) probe server.
 *
 * Serves ONLY new-reader/m0a/{browser,dist,fixtures,ios-probe} over a LAN-reachable
 * static server (0.0.0.0:0 by default), prints the LAN URL, accepts POST /__result
 * (JSON) and writes it to evidence/ios-device/<device>/<browser>.json, then stops.
 *
 * Usage:
 *   node scripts/ios-device-run.mjs --mode=safari|simulator|wkwebview|any
 *        [--device=<label>] [--browser=<label>] [--host=0.0.0.0] [--port=0]
 *        [--timeout=600] [--auto] [--url=...] [--no-wait]
 *
 * `--mode` only changes the printed URL (`?mode=<mode>`) and the default output labels;
 * the page itself reports the real environment in `env`.
 *   safari     → real device Safari (manual open or `devicectl ... com.apple.mobilesafari <url>`)
 *   wkwebview  → the M0aProbe app on the real device
 *   simulator  → iOS simulator Safari (`xcrun simctl openurl <udid> http://127.0.0.1:<port>/...`)
 *   any        → accept the first POST
 * Output: evidence/ios-device/<device>/<browser>.json (device defaults to mode, browser to the
 * POSTed `env.userAgent`-derived label: safari | wkwebview | ios-safari-sim).
 */
import { createServer } from 'node:http';
import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, sep, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

function parseArgs(argv) {
  const out = { mode: 'any', device: null, browser: null, host: '0.0.0.0', port: 0, timeout: 600, auto: false, url: null, noWait: false, once: true };
  for (const arg of argv) {
    const m = /^--([a-zA-Z-]+)(?:=(.*))?$/.exec(arg);
    if (!m) throw new Error(`unknown argument: ${arg}`);
    const [, key, value] = m;
    if (key === 'mode') out.mode = value ?? '';
    else if (key === 'device') out.device = value ?? '';
    else if (key === 'browser') out.browser = value ?? '';
    else if (key === 'host') out.host = value ?? '0.0.0.0';
    else if (key === 'port') out.port = Number(value ?? 0);
    else if (key === 'timeout') out.timeout = Number(value ?? 600);
    else if (key === 'url') out.url = value ?? null;
    else if (key === 'auto') out.auto = true;
    else if (key === 'no-wait') out.noWait = true;
    else if (key === 'once') out.once = value !== '0';
    else throw new Error(`unknown flag: --${key}`);
  }
  const modes = new Set(['safari', 'simulator', 'wkwebview', 'any']);
  if (!modes.has(out.mode)) throw new Error(`--mode must be one of safari|simulator|wkwebview|any, got ${out.mode}`);
  return out;
}

function lanAddress() {
  const nets = networkInterfaces();
  const candidates = [];
  for (const list of Object.values(nets)) {
    for (const n of list ?? []) {
      if (n.family === 'IPv4' && !n.internal) candidates.push(n.address);
    }
  }
  const preferred = candidates.find((a) => a.startsWith('192.168.')) ?? candidates.find((a) => a.startsWith('10.')) ?? candidates[0] ?? '127.0.0.1';
  return preferred;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.epub': 'application/epub+zip',
  '.ttf': 'font/ttf',
  '.png': 'image/png'
};

const ALLOWED_PREFIXES = ['browser/', 'dist/', 'fixtures/', 'ios-probe/'];
const SERVE_ROOTS = ['browser', 'dist', 'fixtures', 'ios-probe'].map((d) => resolve(ROOT, d));

function resolveStatic(urlPath) {
  const rel = normalize(decodeURIComponent(urlPath)).replace(/^([/\\])+/, '');
  if (rel.includes('..')) return null;
  if (!ALLOWED_PREFIXES.some((p) => rel.startsWith(p))) return null;
  const full = resolve(ROOT, rel);
  // Must stay inside one of the whitelisted directories.
  if (!SERVE_ROOTS.some((r) => full === r || full.startsWith(r + sep))) return null;
  if (!existsSync(full)) return null;
  try {
    if (!statSync(full).isFile()) return null;
  } catch { return null; }
  return full;
}

function safeLabel(value, fallback) {
  const raw = String(value ?? '').trim();
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned.slice(0, 64) : fallback;
}

function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (error) {
    console.error(`ios-device-run: ${error.message}`);
    process.exit(2);
  }
  const lan = lanAddress();
  let resultPromiseResolve;
  const resultPromise = new Promise((resolveP) => { resultPromiseResolve = resolveP; });
  let resultPayload = null;
  let resultPath = null;

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'POST' && url.pathname === '/__result') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf8');
          const json = JSON.parse(text);
          resultPayload = json;
          if (url.searchParams.get('dry') === '1') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true, dry: true }));
            resultPromiseResolve({ dry: true });
            return;
          }
          const device = safeLabel(args.device ?? json?.deviceLabel ?? args.mode, args.mode);
          const browser = browserLabelFromPayload(json, args);
          // Device may carry a browser sub-label from the query string (e.g. ?device=...&browser=...).
          const deviceOut = safeLabel(url.searchParams.get('device') ?? device, device);
          const browserOut = safeLabel(url.searchParams.get('browser') ?? browser, browser);
          const outDir = resolve(ROOT, 'evidence', 'ios-device', deviceOut);
          mkdirSync(outDir, { recursive: true });
          const outFile = join(outDir, `${browserOut}.json`);
          const stamped = { ...json, _receivedAt: new Date().toISOString(), _remoteAddress: req.socket.remoteAddress ?? null, _device: deviceOut, _browser: browserOut, _serverMode: args.mode };
          writeFileSync(outFile, JSON.stringify(stamped, null, 2));
          resultPath = outFile;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, saved: outFile }));
          console.log(`[ios-device-run] POST /__result → ${outFile}`);
          resultPromiseResolve({ outFile, payload: stamped });
        } catch (error) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: String(error?.message ?? error) }));
        }
      });
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      const full = resolveStatic(url.pathname);
      if (!full) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
      const body = readFileSync(full);
      res.writeHead(200, { 'content-type': MIME[extname(full)] ?? 'application/octet-stream', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    res.writeHead(405, { 'content-type': 'text/plain' });
    res.end('method not allowed');
  });

  server.on('error', (error) => {
    console.error(`ios-device-run: server error: ${error.message}`);
    process.exit(2);
  });

  server.listen(args.port, args.host, () => {
    const port = server.address().port;
    const base = `http://${lan}:${port}`;
    const qs = new URLSearchParams({ mode: args.mode });
    if (args.auto) qs.set('auto', '1');
    if (args.device) qs.set('device', safeLabel(args.device, args.mode));
    if (args.browser) qs.set('browser', safeLabel(args.browser, 'browser'));
    const probeUrl = args.url ?? `${base}/ios-probe/index.html?${qs.toString()}`;
    console.log(`[ios-device-run] listening ${args.host}:${port}`);
    console.log(`[ios-device-run] LAN probe URL: ${probeUrl}`);
    console.log(`[ios-device-run] simulator URL (127.0.0.1): ${probeUrl.replace(`http://${lan}:`, 'http://127.0.0.1:')}`);
    console.log(`[ios-device-run] waiting for POST /__result (timeout ${args.timeout}s)...`);
    if (args.noWait) { server.close(); process.exit(0); }
    const timer = setTimeout(() => {
      console.error(`[ios-device-run] timeout after ${args.timeout}s without POST /__result`);
      server.close();
      process.exit(3);
    }, args.timeout * 1000);
    resultPromise.then(({ dry, outFile, payload }) => {
      clearTimeout(timer);
      if (dry) { console.log('[ios-device-run] dry run received'); server.close(); process.exit(0); }
      console.log(`[ios-device-run] saved: ${outFile}`);
      console.log(`[ios-device-run] payload pass=${payload?.pass} mode=${payload?.mode}`);
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 1500).unref();
    });
    // When called from another script (e.g. a harness) the server is closed by the caller.
    process.on('SIGINT', () => { server.close(); process.exit(130); });
    process.on('SIGTERM', () => { server.close(); process.exit(143); });
  });
}

function browserLabelFromPayload(json, args) {
  if (args.browser) return safeLabel(args.browser, 'browser');
  const mode = String(json?.mode ?? args.mode);
  if (mode === 'simulator') return 'ios-safari-sim';
  if (json?.env?.hasWKMessageHandlers === true || mode === 'wkwebview') return 'wkwebview';
  if (/CriOS|FxiOS|EdgiOS/.test(String(json?.env?.userAgent ?? ''))) return 'safari-thirdparty';
  return 'safari';
}

export { parseArgs, resolveStatic };
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
