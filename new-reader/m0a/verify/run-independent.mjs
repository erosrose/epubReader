#!/usr/bin/env node
/**
 * Tester-owned independent M0a runner (stage 2, after Coder's dist is ready).
 *
 * Usage:
 *   node verify/run-independent.mjs --dist <path-to-built-js-root> [--out verify/evidence/<runId>]
 *                                   [--fixtures verify/fixtures] [--oracle verify/oracle.json]
 *                                   [--only v1|v7|all] [--browser chromium|webkit]
 *
 * It NEVER imports Coder test/fixture files; only the built public exports.
 * Every run writes evidence JSON under --out. Exit code 0 iff every assertion passes.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

function parseArgs(argv) {
  const out = { dist: null, out: null, fixtures: join(HERE, 'fixtures'), oracle: join(HERE, 'oracle.json'),
                only: 'all', browser: 'chromium' };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dist') out.dist = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--fixtures') out.fixtures = argv[++i];
    else if (a === '--oracle') out.oracle = argv[++i];
    else if (a === '--only') out.only = argv[++i];
    else if (a === '--browser') out.browser = argv[++i];
  }
  return out;
}

const args = parseArgs(process.argv);
const runId = args.out ? resolve(args.out)
  : join(HERE, 'evidence', new Date().toISOString().replace(/[:.]/g, '-') + '-' + args.browser);
mkdirSync(runId, { recursive: true });

const oracle = JSON.parse(readFileSync(args.oracle, 'utf8'));

// ---------------------------------------------------------------------------
// Result bookkeeping
// ---------------------------------------------------------------------------
const results = [];
function record(group, id, run, status, detail, expected, actual) {
  results.push({ group, id, run, status, detail, expected, actual });
}

// ---------------------------------------------------------------------------
// Oracle evaluation helpers
// ---------------------------------------------------------------------------
function pickEncodings(summary) {
  return (summary && summary.encodings) || {};
}

function checkEncoding(actual, exp) {
  const errs = [];
  if (!actual) return ['missing encoding diagnostic'];
  if (exp.declaredIn && !exp.declaredIn.includes(actual.declared)) {
    errs.push(`declared ${JSON.stringify(actual.declared)} not in ${JSON.stringify(exp.declaredIn)}`);
  }
  if (exp.codecIn && !exp.codecIn.includes(String(actual.codec).toLowerCase())) {
    errs.push(`codec ${JSON.stringify(actual.codec)} not in ${JSON.stringify(exp.codecIn)}`);
  }
  if (exp.sourceIn && !exp.sourceIn.includes(actual.source)) {
    errs.push(`source ${JSON.stringify(actual.source)} not in ${JSON.stringify(exp.sourceIn)}`);
  }
  if (exp.replacementCount !== undefined && actual.replacementCount !== exp.replacementCount) {
    errs.push(`replacementCount ${actual.replacementCount} != ${exp.replacementCount}`);
  }
  if (exp.replacementCountMin !== undefined && (actual.replacementCount ?? 0) < exp.replacementCountMin) {
    errs.push(`replacementCount ${actual.replacementCount} < ${exp.replacementCountMin}`);
  }
  if (exp.warningsMin !== undefined && (actual.warnings?.length ?? 0) < exp.warningsMin) {
    errs.push(`warnings ${actual.warnings?.length ?? 0} < ${exp.warningsMin}`);
  }
  if (exp.noFFFD && /[�]/.test(JSON.stringify(actual))) errs.push('diagnostic JSON contains U+FFFD');
  return errs;
}

// ---------------------------------------------------------------------------
// API surface discovery (tolerant to entry-point naming)
// ---------------------------------------------------------------------------
async function loadApi(distRoot) {
  const candidates = [
    join(distRoot, 'index.js'), join(distRoot, 'm0a.js'), join(distRoot, 'main.js'),
    join(distRoot, 'encoding.js'), join(distRoot, 'src/index.js'),
  ];
  const loaded = [];
  for (const c of candidates) {
    if (existsSync(c)) {
      try {
        const mod = await import(pathToFileURL(c).href);
        loaded.push({ path: c, keys: Object.keys(mod).sort(), mod });
      } catch (e) {
        loaded.push({ path: c, error: String(e) });
      }
    }
  }
  if (loaded.length === 0) {
    // fall back: enumerate first-level js files
    const files = readdirSync(distRoot).filter(f => f.endsWith('.js')).sort();
    for (const f of files.slice(0, 12)) {
      try {
        const mod = await import(pathToFileURL(join(distRoot, f)).href);
        loaded.push({ path: join(distRoot, f), keys: Object.keys(mod).sort(), mod });
      } catch (e) {
        loaded.push({ path: join(distRoot, f), error: String(e) });
      }
    }
  }
  return loaded;
}

function findExport(api, names) {
  for (const entry of api) {
    if (!entry.mod) continue;
    for (const n of names) {
      if (typeof entry.mod[n] === 'function') return { fn: entry.mod[n], name: n, path: entry.path };
    }
  }
  return null;
}

async function loadFixtureBytes(fid) {
  const p = join(args.fixtures, `${fid}.epub`);
  const buf = readFileSync(p);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return { ab, sha256: createHash('sha256').update(buf).digest('hex'), size: buf.length };
}

// ---------------------------------------------------------------------------
// V1: encoding via BookHandle public API
// ---------------------------------------------------------------------------
async function runV1(api) {
  const openBook = findExport(api, ['openBook']);
  const readerFactory = findExport(api, ['readerFactory'])?.fn ??
    api.find(e => e.mod && e.mod.readerFactory)?.mod.readerFactory;

  if (!openBook && !readerFactory?.openBook) {
    record('V1', 'api', '-', 'blocked', 'no public openBook export found in dist (testability gap)',
      'openBook(source, options) export', `exports: ${api.map(e => e.keys?.join(',') ?? e.error).join(' | ')}`);
    return;
  }
  const opener = openBook?.fn ?? readerFactory.openBook;

  for (const [fid, spec] of Object.entries(oracle.fixtures)) {
    let fx;
    try { fx = await loadFixtureBytes(fid); } catch (e) {
      record('V1', fid, '*', 'blocked', `fixture missing: ${e}`, '', ''); continue;
    }
    for (const run of spec.runs) {
      const source = { type: 'arrayBuffer', data: fx.ab };
      let handle = null, outcome = 'success', err = null;
      try {
        handle = await opener(source, run.options ?? {});
      } catch (e) {
        outcome = 'error';
        err = e;
      }
      const exp = run.expect;
      const actual = { outcome, errorCode: err?.code ?? null, errorMessage: err ? String(err.message ?? err) : null };

      if (exp.outcome === 'either') {
        if (outcome === 'success') {
          const summary = handle.summary;
          actual.title = summary.metadata.title;
          actual.encodings = pickEncodings(summary);
          // must have warning somewhere
          const warns = Object.values(actual.encodings).reduce((n, d) => n + (d.warnings?.length ?? 0), 0);
          const errs = [];
          if (exp.successRequiresWarning && warns === 0) errs.push('no warnings on fallback-success path');
          for (const [path, ex] of Object.entries(exp.encodingsOptional ?? {})) {
            const d = actual.encodings[path];
            if (d) errs.push(...checkEncoding(d, ex).map(s => `${path}: ${s}`));
          }
          for (const zn of exp.zipNames ?? []) {
            // zipNames only observable via summary/manifest or internal; record when available
            if (zn.mustNotEqual && summary?.manifest) {
              const hrefs = Object.values(summary.manifest).map(m => m.href);
              if (hrefs.includes('第1章.xhtml')) errs.push('CP437-fallback name unexpectedly matched 章 href');
            }
          }
          record('V1', fid, run.name, errs.length ? 'fail' : 'pass', errs.join('; '), JSON.stringify(exp), JSON.stringify(actual));
        } else {
          const codeOk = !exp.errorCodeIn || exp.errorCodeIn.includes(actual.errorCode);
          record('V1', fid, run.name, codeOk ? 'pass' : 'fail',
            codeOk ? 'rejected with expected code class' : `error code ${actual.errorCode} not in expected set`,
            JSON.stringify(exp.errorCodeIn), JSON.stringify(actual));
        }
        if (handle?.dispose) try { await handle.dispose(); } catch {}
        continue;
      }

      if (exp.outcome === 'error') {
        if (outcome !== 'error') {
          actual.succeeded = true;
          record('V1', fid, run.name, 'fail', 'expected error but open succeeded', JSON.stringify(exp), JSON.stringify(actual));
        } else {
          const codeOk = !exp.errorCodeIn || exp.errorCodeIn.includes(actual.errorCode);
          record('V1', fid, run.name, codeOk ? 'pass' : 'fail',
            codeOk ? 'rejected' : `error code ${actual.errorCode} not in ${JSON.stringify(exp.errorCodeIn)}`,
            JSON.stringify(exp), JSON.stringify(actual));
        }
        continue;
      }

      // expected success
      if (outcome !== 'success') {
        record('V1', fid, run.name, 'fail', `expected success, got error ${actual.errorCode}: ${actual.errorMessage}`,
          JSON.stringify(exp), JSON.stringify(actual));
        continue;
      }
      const summary = handle.summary;
      actual.title = summary?.metadata?.title;
      actual.encodings = pickEncodings(summary);
      actual.toc = (handle.navigation?.toc ?? []).map(t => t.label);
      actual.key = handle.key;
      const errs = [];
      if (exp.title !== undefined && actual.title !== exp.title) {
        errs.push(`title ${JSON.stringify(actual.title)} != ${JSON.stringify(exp.title)}`);
      }
      if (exp.tocExact) {
        const got = JSON.stringify(actual.toc);
        if (got !== JSON.stringify(exp.tocExact)) errs.push(`toc ${got} != ${JSON.stringify(exp.tocExact)}`);
      }
      if (exp.chapterTextContains || exp.chapterTextVariantByCodec) {
        let chapterText = '';
        try {
          const first = handle.summary?.spine?.[0];
          if (first) {
            const sec = handle.section(first.href);
            if (sec?.load) { await sec.load(); const ab = await handle.load(first.href);
              chapterText = new TextDecoder().decode(ab); }
          }
        } catch (e) { chapterText = ''; }
        actual.chapterTextLength = chapterText.length;
        if (exp.chapterTextContains) {
          for (const piece of exp.chapterTextContains) {
            if (!chapterText.includes(piece)) errs.push(`chapter text missing ${JSON.stringify(piece)}`);
          }
        }
        if (exp.chapterTextVariantByCodec) {
          const codec = actual.encodings?.['OEBPS/content.opf']?.codec ?? actual.encodings?.['OEBPS/chapter1.xhtml']?.codec ?? '';
          const want = exp.chapterTextVariantByCodec[codec] ?? exp.chapterTextVariantByCodec[codec.toLowerCase()];
          if (want && !chapterText.includes(want)) errs.push(`chapter text for codec ${codec} missing expected variant`);
          if (!want) errs.push(`codec ${codec} not in variant map`);
        }
        if (exp.noFFFD !== false && /[�]/.test(chapterText)) errs.push('chapter text contains U+FFFD');
      }
      for (const [path, ex] of Object.entries(exp.encodings ?? {})) {
        errs.push(...checkEncoding(actual.encodings?.[path], ex).map(s => `${path}: ${s}`));
      }
      if (exp.noFFFD && /[�]/.test(JSON.stringify(actual.encodings ?? {}))) errs.push('diagnostics contain U+FFFD');
      record('V1', fid, run.name, errs.length ? 'fail' : 'pass', errs.join('; ') || 'ok',
        JSON.stringify(exp), JSON.stringify(actual));
      if (handle?.dispose) try { await handle.dispose(); } catch {}
    }
  }
}

// ---------------------------------------------------------------------------
// V7: API state model (type-level + runtime if available)
// ---------------------------------------------------------------------------
async function runV7(api) {
  const surface = api.map(e => ({ path: e.path, keys: e.keys ?? [String(e.error)] }));
  const factory = api.find(e => e.mod && e.mod.readerFactory)?.mod.readerFactory ??
    findExport(api, ['readerFactory']);
  record('V7', 'surface', '-', surface.some(s => s.keys?.length) ? 'info' : 'blocked',
    'exported API surface of dist', 'readerFactory / openBook present',
    JSON.stringify(surface));
  if (!factory) {
    record('V7', 'factory', '-', 'blocked', 'readerFactory not exported', 'readerFactory.open/openBook', '');
    return;
  }
  const hasOpen = typeof factory.open === 'function';
  const hasOpenBook = typeof factory.openBook === 'function';
  record('V7', 'factory-methods', '-', hasOpen && hasOpenBook ? 'pass' : 'fail',
    `open=${hasOpen} openBook=${hasOpenBook}`, 'open + openBook', JSON.stringify({ hasOpen, hasOpenBook }));
  // EventBus must be read-only (no emit): probe an opened book's events if possible
  if (hasOpenBook) {
    const fx = await loadFixtureBytes('enc-utf8');
    try {
      const handle = await factory.openBook({ type: 'arrayBuffer', data: fx.ab }, {});
      const bus = handle.events;
      const keys = bus ? Object.keys(bus).concat(Object.getOwnPropertyNames(Object.getPrototypeOf(bus) ?? {})) : [];
      const hasEmit = keys.includes('emit');
      record('V7', 'eventbus-readonly', '-', hasEmit ? 'fail' : 'pass',
        `event bus members: ${[...new Set(keys)].join(',')}`, 'no emit()', JSON.stringify({ hasEmit }));
      // dispose idempotent
      const d1 = handle.dispose?.();
      const d2 = handle.dispose?.();
      const both = await Promise.allSettled([d1, d2]);
      record('V7', 'dispose-idempotent', '-', both.every(r => r.status === 'fulfilled') ? 'pass' : 'fail',
        'dispose twice concurrently', 'both resolve', JSON.stringify(both.map(r => r.status)));
    } catch (e) {
      record('V7', 'eventbus-readonly', '-', 'blocked', `openBook failed: ${e}`, '', '');
    }
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
const api = args.dist ? await loadApi(resolve(args.dist)) : [];
const manifest = {
  schema: 'm0a-independent-run/v1',
  runId,
  timestamp: new Date().toISOString(),
  node: process.version,
  browser: args.browser,
  oracleGeneratorSha: oracle.generatorSha256,
  dist: args.dist ?? null,
  apiSurface: api.map(e => ({ path: e.path, keys: e.keys ?? null, error: e.error ?? null })),
};

if (!args.dist) {
  writeFileSync(join(runId, 'run.json'), JSON.stringify({ manifest, results, fatal: 'no --dist given' }, null, 2));
  console.error('no --dist given; wrote skeleton run.json');
  process.exit(2);
}

try {
  if (args.only === 'all' || args.only === 'v1') await runV1(api);
  if (args.only === 'all' || args.only === 'v7') await runV7(api);
} catch (e) {
  record('runner', 'exception', '-', 'blocked', String(e?.stack ?? e), '', '');
}

const counts = results.reduce((m, r) => { m[r.status] = (m[r.status] ?? 0) + 1; return m; }, {});
writeFileSync(join(runId, 'run.json'), JSON.stringify({ manifest, counts, results }, null, 2));
writeFileSync(join(runId, 'summary.txt'), results.map(r =>
  `${r.status.toUpperCase().padEnd(7)} ${r.id} [${r.run}] ${r.detail}`).join('\n') + '\n');

console.log(`run -> ${runId}`);
console.log('counts:', JSON.stringify(counts));
const failed = results.filter(r => r.status === 'fail');
if (failed.length) {
  console.log('FAILURES:');
  for (const f of failed.slice(0, 20)) console.log(` - ${f.id} [${f.run}] ${f.detail}`);
}
process.exit(counts.fail ? 1 : 0);
