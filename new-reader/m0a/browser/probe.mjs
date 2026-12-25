/**
 * V6 browser-side capability probe: TextDecoder label support per engine, controlled
 * fallbacks through the public API, and CSS Custom Highlight API capability.
 */
import * as api from '/dist/index.js';
import { fetchVectors, hexToBytes, makeRecorder } from './harness.mjs';

const EXTRA_LABELS = ['windows-1251', 'x-unknown-enc'];

function probeNative(label) {
  try {
    return { ok: true, encoding: new TextDecoder(label, { fatal: true }).encoding };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}

export async function run(ctx) {
  const rec = makeRecorder('probe');
  const vectors = await fetchVectors();
  const labels = [...new Set([...vectors.labels, ...EXTRA_LABELS])];
  const rows = [];

  for (const label of labels) {
    const native = probeNative(label);
    const vec = vectors.vectors[label];
    let resolved = null;
    let resolveError = null;
    try {
      resolved = api.resolveLabel(label);
    } catch (error) {
      resolveError = { name: error?.name ?? 'Error', message: String(error?.message ?? error) };
    }

    if (!vec) {
      // Extra labels: no vector, only capability recording + controlled error behavior.
      let apiError = null;
      let decoded = null;
      try {
        decoded = api.decodeText(new Uint8Array([0x41, 0xc0]), { override: label, kind: 'xml' }).text;
      } catch (error) {
        apiError = { name: error?.name ?? 'Error', code: error?.code ?? null, message: String(error?.message ?? error) };
      }
      rows.push({ label, native, resolved, resolveError, apiError, decoded, expected: null, decodedMatch: null, pass: null });
      if (label === 'windows-1251') {
        // windows-1251 is a native WHATWG label; Cyrillic 0xCF 0xF0 0xE8 0xE2 0xE5 0xF2 = "Привет".
        const cyr = api.decodeText(new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]), { override: 'windows-1251', kind: 'xml' }).text;
        rec.record('extra.windows-1251', resolved?.codec === 'windows-1251' && cyr === 'Привет', { native: native.ok, codec: resolved?.codec ?? null, decoded: cyr });
      } else {
        rec.record('extra.unknown-label', resolveError !== null && apiError !== null && apiError.name === 'UnsupportedEncodingError', { resolveError, apiError });
      }
      continue;
    }

    const bytes = hexToBytes(vec.bytesHex);
    const rawDecoded = native.ok ? new TextDecoder(label).decode(bytes) : null;
    let decoded = null;
    let diagnostic = null;
    let decodeError = null;
    try {
      const result = api.decodeText(bytes, { override: label, kind: 'xml' });
      decoded = result.text;
      diagnostic = result.diagnostic;
    } catch (error) {
      decodeError = { name: error?.name ?? 'Error', code: error?.code ?? null, message: String(error?.message ?? error) };
      diagnostic = error?.diagnostic ?? null;
    }
    const decodedMatch = decoded === vec.expected;
    rows.push({
      label,
      native,
      rawDecoded,
      rawMatch: rawDecoded === vec.expected,
      resolved,
      resolveError,
      bytesHex: vec.bytesHex,
      expected: vec.expected,
      decoded,
      decodeError,
      diagnostic,
      decodedMatch,
      pass: decodedMatch
    });
    rec.record(`vector.${label}`, decodedMatch, { native: native.ok, codec: resolved?.codec ?? null, fallbackUsed: resolved?.fallbackUsed ?? null, decoded, expected: vec.expected, decodeError });
  }

  // Cross-label probes (same as the Node probe) run in the browser engine.
  const four = api.decodeText(hexToBytes(vectors.fourByte.bytesHex), { override: 'gb18030', kind: 'xml' });
  const iso80 = api.decodeText(hexToBytes(vectors.iso0x80.bytesHex), { override: 'iso-8859-1', kind: 'xml' });
  const win80 = api.decodeText(hexToBytes(vectors.iso0x80.bytesHex), { override: 'windows-1252', kind: 'xml' });
  const gbk4 = api.decodeText(hexToBytes(vectors.gbkFourByteSameAsGb18030), { override: 'gbk', kind: 'xml' });
  const extra = {
    fourByte: { expected: vectors.fourByte.expected, decoded: four.text, pass: four.text === vectors.fourByte.expected },
    iso0x80: {
      strictIso: iso80.text,
      strictIsoPass: iso80.text === vectors.iso0x80.expectedStrictIso,
      windows1252: win80.text,
      windows1252Pass: win80.text === vectors.iso0x80.expected
    },
    gbk4: { decoded: gbk4.text, codePoints: [...gbk4.text].map((c) => 'U+' + c.codePointAt(0).toString(16).toUpperCase()), singleCodePoint: gbk4.text.length === 1 }
  };
  rec.record('extra.fourByte', extra.fourByte.pass, extra.fourByte);
  rec.record('extra.iso0x80', extra.iso0x80.strictIsoPass && extra.iso0x80.windows1252Pass, extra.iso0x80);
  rec.record('extra.gbkFourByte', extra.gbk4.singleCodePoint, extra.gbk4);

  // CSS Custom Highlight capability on the host window.
  const highlightCap = {
    supportsCssHighlights: api.supportsCssHighlights(window),
    hasHighlightCtor: typeof window.Highlight === 'function',
    hasCssHighlightsRegistry: !!(window.CSS && window.CSS.highlights),
    hasHighlightRegistryCtor: typeof window.HighlightRegistry === 'function'
  };
  rec.record('capability.cssHighlightsRecorded', typeof highlightCap.supportsCssHighlights === 'boolean', highlightCap);

  // openBook through the browser API (one fixture) to prove dist works in-engine.
  const response = await fetch('/fixtures/epub/reflow-zh.epub');
  const source = { type: 'arrayBuffer', data: await response.arrayBuffer() };
  const book = await api.openBook(source, {});
  let bookInfo;
  try {
    const href = book.summary.spine[0].href;
    const text = new TextDecoder().decode(await book.load(href));
    bookInfo = {
      key: book.key,
      title: book.summary.metadata.title,
      toc: book.navigation.toc.map((t) => t.label),
      chapterLength: text.length,
      hasFFFD: text.includes('�'),
      eventsHasEmit: typeof book.events.emit === 'function'
    };
    rec.record('openBook.basic', bookInfo.title === 'reflow-zh' && bookInfo.toc.length === 1 && bookInfo.chapterLength > 500 && !bookInfo.hasFFFD && !bookInfo.eventsHasEmit, bookInfo);
  } finally {
    await book.dispose();
  }

  const capability = {
    browser: ctx.browser,
    userAgent: navigator.userAgent,
    highlight: highlightCap,
    labelSupport: rows.map((r) => ({ label: r.label, native: r.native.ok, nativeEncoding: r.native.encoding ?? null, codec: r.resolved?.codec ?? null, fallbackUsed: r.resolved?.fallbackUsed ?? null, decodedMatch: r.decodedMatch }))
  };
  const failed = rec.failed();
  const passed = rec.checks.length - failed;
  return { suite: 'probe', checks: rec.checks, passed, failed, rows, extra, capability, openBook: bookInfo };
}
