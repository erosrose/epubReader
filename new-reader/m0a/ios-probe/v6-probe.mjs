/**
 * M0a V6 device probe (runs inside a real WKWebView / mobile Safari / simulator Safari).
 *
 * The host app does not inject any script; everything here is loaded by the page itself and
 * the results are POSTed back to `scripts/ios-device-run.mjs` (`POST /__result`).
 * Items:
 *   a) TextDecoder label matrix (fixtures/probe/vectors.json labels + windows-1251 + unknown)
 *   b) CSS.highlights / Highlight / HighlightRegistry capability + minimal register/hit/delete
 *      or overlay fallback
 *   c) V2 minimal render on render.epub via dist readerFactory.open (sandbox hard-block, digest)
 *   d) real-device geometry: devicePixelRatio, visualViewport snapshot before/after a user pinch
 *      (manual: the page shows the live scale and a submit button), transformForIframe / selection
 *   e) openBook on enc-gbk.epub / enc-shift-jis.epub (title match, no U+FFFD)
 */
import * as api from '/dist/index.js';

const params = new URLSearchParams(location.search);
const MODE = params.get('mode') ?? 'wkwebview';
const AUTO = params.get('auto') === '1';
const EXTRA_LABELS = ['windows-1251', 'x-unknown-enc'];

const $ = (id) => document.getElementById(id);
const setStatus = (text) => { const el = $('status'); if (el) el.textContent = text; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function round(n, digits = 3) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function rectObj(r) {
  if (!r) return null;
  return { left: round(r.left), top: round(r.top), right: round(r.right), bottom: round(r.bottom), width: round(r.width), height: round(r.height) };
}

function vvSnapshot() {
  const vv = window.visualViewport;
  if (!vv) return null;
  return {
    scale: round(vv.scale, 4),
    width: round(vv.width),
    height: round(vv.height),
    offsetLeft: round(vv.offsetLeft),
    offsetTop: round(vv.offsetTop),
    pageLeft: round(vv.pageLeft),
    pageTop: round(vv.pageTop),
    devicePixelRatio: round(window.devicePixelRatio, 4),
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    screenWidth: window.screen?.width ?? null,
    screenHeight: window.screen?.height ?? null
  };
}

async function fetchSource(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`fetch ${path} failed: HTTP ${res.status}`);
  return { type: 'arrayBuffer', data: await res.arrayBuffer() };
}

/* ---------- a) TextDecoder matrix ---------- */

async function itemTextDecoder() {
  const vectors = await (await fetch('/fixtures/probe/vectors.json')).json();
  const labels = [...new Set([...vectors.labels, ...EXTRA_LABELS])];
  const rows = [];
  let nativePass = 0;
  let apiPass = 0;
  let nativeTotal = 0;
  let apiTotal = 0;
  for (const label of labels) {
    const vec = vectors.vectors[label] ?? null;
    let native = { ok: true, encoding: null, error: null };
    try {
      native.encoding = new TextDecoder(label, { fatal: true }).encoding;
    } catch (error) {
      native = { ok: false, encoding: null, error: String(error?.message ?? error) };
    }
    const row = { label, native, nativeDecoded: null, nativeMatch: null, apiResolved: null, apiError: null, apiDecoded: null, apiMatch: null, expected: vec?.expected ?? null };
    if (vec) {
      const bytes = hexToBytes(vec.bytesHex);
      if (native.ok) {
        try { row.nativeDecoded = new TextDecoder(label).decode(bytes); } catch (error) { row.nativeDecoded = `THROW ${error}`; }
        row.nativeMatch = row.nativeDecoded === vec.expected;
      }
      nativeTotal += 1;
      if (row.nativeMatch) nativePass += 1;
      try {
        row.apiResolved = api.resolveLabel(label);
      } catch (error) {
        row.apiError = { name: error?.name ?? 'Error', message: String(error?.message ?? error) };
      }
      try {
        const r = api.decodeText(bytes, { override: label, kind: 'xml' });
        row.apiDecoded = r.text;
        row.apiMatch = row.apiDecoded === vec.expected;
      } catch (error) {
        row.apiError = { name: error?.name ?? 'Error', code: error?.code ?? null, message: String(error?.message ?? error) };
      }
      apiTotal += 1;
      if (row.apiMatch) apiPass += 1;
    } else if (label === 'windows-1251') {
      const cyr = api.decodeText(new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]), { override: 'windows-1251', kind: 'xml' }).text;
      row.apiDecoded = cyr;
      row.apiMatch = cyr === 'Привет';
      row.apiResolved = (() => { try { return api.resolveLabel(label); } catch { return null; } })();
      apiTotal += 1;
      if (row.apiMatch) apiPass += 1;
    } else {
      try {
        api.resolveLabel(label);
        row.apiResolved = 'unexpectedly-resolved';
      } catch (error) {
        row.apiError = { name: error?.name ?? 'Error', message: String(error?.message ?? error) };
      }
      let threw = null;
      try {
        api.decodeText(new Uint8Array([0x41, 0xc0]), { override: label, kind: 'xml' });
      } catch (error) {
        threw = { name: error?.name ?? 'Error', code: error?.code ?? null, message: String(error?.message ?? error) };
      }
      row.apiDecodeError = threw;
      row.apiMatch = threw?.name === 'UnsupportedEncodingError';
      apiTotal += 1;
      if (row.apiMatch) apiPass += 1;
    }
    rows.push(row);
  }
  let extra = {};
  try {
    extra.fourByte = { decoded: api.decodeText(hexToBytes(vectors.fourByte.bytesHex), { override: 'gb18030', kind: 'xml' }).text, expected: vectors.fourByte.expected };
    extra.iso0x80 = {
      strictIso: api.decodeText(hexToBytes(vectors.iso0x80.bytesHex), { override: 'iso-8859-1', kind: 'xml' }).text,
      strictIsoExpected: vectors.iso0x80.expectedStrictIso,
      windows1252: api.decodeText(hexToBytes(vectors.iso0x80.bytesHex), { override: 'windows-1252', kind: 'xml' }).text,
      windows1252Expected: vectors.iso0x80.expected
    };
    const gbk4 = api.decodeText(hexToBytes(vectors.gbkFourByteSameAsGb18030), { override: 'gbk', kind: 'xml' }).text;
    extra.gbkFourByte = { decoded: gbk4, codePoints: [...gbk4].map((c) => c.codePointAt(0).toString(16)) };
  } catch (error) {
    extra.error = String(error);
  }
  // Native TextDecoder coverage is informational (iOS Safari/WebKit lacks some WHATWG alias labels);
  // the probe passes when the public API resolves and decodes every vector correctly.
  const pass = apiPass === apiTotal;
  return { id: 'textdecoder', pass, nativePass, nativeTotal, apiPass, apiTotal, rows, extra };
}

/* ---------- b) CSS Highlights ---------- */

async function itemCssHighlights() {
  const hasCtor = typeof window.Highlight === 'function';
  // HighlightRegistry is not a Map subclass (desktop: "[object HighlightRegistry]", instanceof Map
  // === false), so probe its registry methods instead of the prototype chain.
  const registry = typeof CSS !== 'undefined' ? CSS.highlights : undefined;
  const hasRegistry = !!registry && typeof registry.set === 'function' && typeof registry.get === 'function' && typeof registry.delete === 'function';
  const registryKind = registry ? Object.prototype.toString.call(registry) : null;
  const caps = api.supportsCssHighlights(window);
  const out = { id: 'cssHighlights', hasCtor, hasRegistry, registryKind, apiSupportsCssHighlights: caps, registered: false, registeredByStyle: null, removed: false, path: null, pass: false };
  // Minimal register / hit / delete on a parent-owned paragraph (no reader involved).
  const p = $('highlight-target');
  if (hasCtor && hasRegistry && p && p.firstChild) {
    try {
      const range = document.createRange();
      range.setStart(p.firstChild, 0);
      range.setEnd(p.firstChild, Math.min(5, p.firstChild.textContent.length));
      const hl = new Highlight(range);
      CSS.highlights.set('m0a-device-probe', hl);
      const registered = CSS.highlights.has('m0a-device-probe') && CSS.highlights.get('m0a-device-probe') === hl;
      const rects = [...range.getClientRects()].length;
      const computed = getComputedStyle(p, '::highlight(m0a-device-probe)');
      const color = computed.getPropertyValue('color') || null;
      CSS.highlights.delete('m0a-device-probe');
      const removed = !CSS.highlights.has('m0a-device-probe');
      out.registered = registered;
      out.registeredByStyle = color;
      out.removed = removed;
      out.rangeRects = rects;
      out.path = 'css-highlight';
      // registeredByStyle is diagnostic only: iOS WebKit may not expose ::highlight() computed
      // styles even when registration and geometry work. Pass on registry round-trip + geometry.
      out.pass = registered && removed && rects > 0;
    } catch (error) {
      out.error = String(error?.stack ?? error);
    }
  }
  if (!out.pass) {
    // Fallback: overlay renderer on the same paragraph.
    try {
      const range = document.createRange();
      range.setStart(p.firstChild, 0);
      range.setEnd(p.firstChild, Math.min(5, p.firstChild.textContent.length));
      const layerDoc = document;
      const iframe = document.createElement('iframe');
      iframe.style.cssText = 'position:absolute;left:-9999px;width:200px;height:100px;border:0';
      document.body.appendChild(iframe);
      const doc = iframe.contentDocument;
      doc.open();
      doc.write('<!doctype html><html><body><p id="t">fallback overlay target text</p></body></html>');
      doc.close();
      const fr = doc.createRange();
      fr.setStart(doc.getElementById('t').firstChild, 0);
      fr.setEnd(doc.getElementById('t').firstChild, 8);
      const overlay = new api.OverlayRenderer(layerDoc, iframe);
      overlay.setEntries([{ id: 'ov', color: 'rgba(255, 200, 0, 0.4)', ranges: [fr] }]);
      const count = overlay.elementCount();
      const rects = overlay.rects().length;
      overlay.destroy();
      iframe.remove();
      out.overlayFallback = { elements: count, rects };
      out.path = 'overlay';
      if (!hasCtor || !hasRegistry) {
        out.pass = count > 0 && rects > 0;
      }
    } catch (error) {
      out.overlayError = String(error?.stack ?? error);
    }
  }
  return out;
}

/* ---------- c) V2 minimal render ---------- */

async function itemRender() {
  const out = { id: 'render', pass: false };
  const source = await fetchSource('/fixtures/epub/render.epub');
  const host = $('render-host');
  host.innerHTML = '';
  host.style.cssText = 'position:relative;width:640px;height:480px;max-width:100%;overflow:hidden';
  let reader = null;
  try {
    reader = await api.readerFactory.open({ source, container: host, config: { rendition: { flow: 'paginated' } } });
    await sleep(120);
    const iframe = reader.iframe;
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    out.sandbox = iframe.getAttribute('sandbox');
    out.sandboxExactlyAllowSameOrigin = out.sandbox === 'allow-same-origin';
    out.sandboxNoScripts = !(out.sandbox ?? '').includes('allow-scripts');
    out.inBookScriptRan = { parent: typeof window.__m0a_script_ran, win: typeof win.__m0a_script_ran };
    out.inBookScriptDidNotRun = out.inBookScriptRan.parent === 'undefined' && out.inBookScriptRan.win === 'undefined' && doc.title === 'M0A Render';
    const cs = (sel, prop) => win.getComputedStyle(doc.querySelector(sel)).getPropertyValue(prop).trim();
    out.pColor = cs('#p1', 'color');
    out.publisherCss = out.pColor.replace(/\s+/g, ' ') === 'rgb(200, 30, 30)';
    out.bgUrl = cs('#p2', 'background-image');
    out.bgBlob = out.bgUrl.includes('blob:');
    const img = doc.querySelector('#pic');
    out.img = { complete: !!img?.complete, naturalWidth: img?.naturalWidth ?? null };
    out.selfClosingSpanText = (doc.body.textContent ?? '').includes('自闭合标签后的文本');
    const before = api.digestDocument(doc);
    await reader.themes.select('sepia');
    await sleep(80);
    const afterTheme = api.digestDocument(doc);
    await reader.setFlow('scrolled');
    await sleep(80);
    const afterFlow = api.digestDocument(doc);
    out.digest = { before, sameTheme: api.sameDigest(before, afterTheme), sameFlow: api.sameDigest(before, afterFlow) };
    out.flowChanged = reader.flow;
    out.pass = out.sandboxExactlyAllowSameOrigin && out.sandboxNoScripts && out.inBookScriptDidNotRun && out.publisherCss && out.bgBlob &&
      out.img.complete && out.img.naturalWidth > 0 && out.selfClosingSpanText && out.digest.sameTheme && out.digest.sameFlow;
  } catch (error) {
    out.error = String(error?.stack ?? error);
  } finally {
    if (reader) { try { await reader.dispose(); } catch { /* ignore */ } }
    host.innerHTML = '';
  }
  return out;
}

/* ---------- d) real-device geometry ---------- */

let geometryReader = null;
let geometryHost = null;

async function ensureGeometryReader() {
  if (geometryReader) return geometryReader;
  const source = await fetchSource('/fixtures/epub/reflow-zh.epub');
  geometryHost = $('geometry-host');
  geometryHost.style.cssText = 'position:relative;width:360px;min-height:240px;overflow:hidden;border:1px solid #888;box-sizing:border-box';
  geometryReader = await api.readerFactory.open({ source, container: geometryHost, config: { rendition: { flow: 'scrolled' } } });
  await sleep(150);
  const doc = geometryReader.iframe.contentDocument;
  const range = api.findTextRange(doc, 'M0A_ANCHOR');
  const rangeRect = range?.getBoundingClientRect() ?? null;
  const transform = api.transformForIframe(geometryReader.iframe, window);
  const hostRects = rangeRect ? api.toHostRects([api.contentRectsFromRange(range)[0]], transform) : [];
  const hostRect = hostRects[0] ?? null;
  const layoutX = hostRect ? (hostRect.left + hostRect.right) / 2 : null;
  const layoutY = hostRect ? (hostRect.top + hostRect.bottom) / 2 : null;
  const vv = window.visualViewport;
  const vvLike = vv ? { scale: vv.scale, offsetLeft: vv.offsetLeft, offsetTop: vv.offsetTop, width: vv.width, height: vv.height } : null;
  return { rangeRect: rectObj(rangeRect), transform, hostRect: rectObj(hostRect), layoutX, layoutY, vv: vvLike };
}

async function geometrySnapshot(label) {
  const g = await ensureGeometryReader();
  const vv = window.visualViewport;
  const vvLike = vv ? { scale: vv.scale, offsetLeft: vv.offsetLeft, offsetTop: vv.offsetTop, width: vv.width, height: vv.height } : null;
  const liveTransform = api.transformForIframe(geometryReader.iframe, window);
  const doc = geometryReader.iframe.contentDocument;
  const range = api.findTextRange(doc, 'M0A_ANCHOR');
  const contentRect = range ? api.contentRectsFromRange(range)[0] : null;
  const liveHostRect = range && contentRect ? api.toHostRects([contentRect], liveTransform)[0] : null;
  const snap = {
    label,
    vv: vvSnapshot(),
    transform: { matrix: liveTransform.matrix, hostViewport: liveTransform.hostViewport },
    selectionContentRect: rectObj(contentRect),
    selectionHostRect: rectObj(liveHostRect),
    layoutAnchor: g.hostRect ? { x: g.layoutX, y: g.layoutY } : null,
    visualAnchor: vvLike && g.hostRect ? api.hostLayoutPointToVisual(g.layoutX, g.layoutY, vvLike) : null,
    backToLayout: vvLike && g.hostRect ? api.visualPointToHostLayout(api.hostLayoutPointToVisual(g.layoutX, g.layoutY, vvLike).x, api.hostLayoutPointToVisual(g.layoutX, g.layoutY, vvLike).y, vvLike) : null,
    visibleRect: vv ? api.visualViewportVisibleRect(vv) : null
  };
  snap.anchorRoundTripError = snap.backToLayout && g.hostRect ? Math.hypot(snap.backToLayout.x - g.layoutX, snap.backToLayout.y - g.layoutY) : null;
  return snap;
}

/* ---------- e) encoding EPUBs ---------- */

async function itemEncodedEpubs() {
  const out = { id: 'encodedEpubs', pass: false, books: [] };
  try {
    const specs = [
      { name: 'enc-gbk', title: '编码样本 GBK 中文测试', enc: 'gbk', needle: 'M0A_ENC_ANCHOR' },
      { name: 'enc-shift-jis', title: 'エンコーディング見本 Shift_JIS 日本語', enc: 'shift_jis', needle: 'M0A_ENC_ANCHOR' }
    ];
    let ok = true;
    for (const spec of specs) {
      const source = await fetchSource(`/fixtures/epub/${spec.name}.epub`);
      const book = await api.openBook(source);
      const href = book.summary.spine[0].href;
      const diag = book.summary.encodings[href];
      const text = new TextDecoder().decode(await book.load(href));
      const title = book.summary.metadata?.title ?? null;
      const hasReplacement = text.includes('�');
      const row = { name: spec.name, title, titleMatch: title === spec.title, declared: diag?.declared ?? null, codec: diag?.codec ?? null, source: diag?.source ?? null, replacementCount: diag?.replacementCount ?? null, hasReplacementChar: hasReplacement, spine: book.summary.spine.length, anchorFound: text.includes(spec.needle) };
      row.pass = row.titleMatch && row.codec === (spec.enc === 'gbk' ? 'gb18030' : 'shift_jis') && !hasReplacement && row.anchorFound;
      ok = ok && row.pass;
      out.books.push(row);
      await book.dispose();
    }
    out.pass = ok;
  } catch (error) {
    out.error = String(error?.stack ?? error);
  }
  return out;
}

/* ---------- main ---------- */

async function environment() {
  let wk = null;
  try {
    // Touch the non-standard WKWebView-only messageHandlers getter: present in the WKWebView app,
    // absent in mobile Safari. Read-only; does not alter page semantics.
    wk = typeof window.webkit?.messageHandlers?.m0a;
  } catch { wk = null; }
  return {
    userAgent: navigator.userAgent,
    platform: navigator.platform ?? null,
    language: navigator.language ?? null,
    languages: [...(navigator.languages ?? [])],
    hardwareConcurrency: navigator.hardwareConcurrency ?? null,
    deviceMemory: navigator.deviceMemory ?? null,
    maxTouchPoints: navigator.maxTouchPoints ?? null,
    touchSupport: 'ontouchstart' in window,
    dpr: window.devicePixelRatio,
    screen: { width: window.screen?.width ?? null, height: window.screen?.height ?? null, availWidth: window.screen?.availWidth ?? null, availHeight: window.screen?.availHeight ?? null },
    inner: { width: window.innerWidth, height: window.innerHeight },
    visualViewportPresent: !!window.visualViewport,
    standalone: navigator.standalone ?? null,
    hasHighlight: typeof window.Highlight === 'function',
    hasHighlightRegistry: typeof CSS !== 'undefined' && 'highlights' in CSS,
    hasWKMessageHandlers: wk !== null && wk !== undefined,
    webkitObject: typeof window.webkit === 'object',
    uaData: navigator.userAgentData ? { brands: navigator.userAgentData.brands, mobile: navigator.userAgentData.mobile } : null,
    mode: MODE,
    href: location.href,
    time: new Date().toISOString()
  };
}

const results = {};
let posted = false;

async function runItems() {
  setStatus('running items...');
  const env = await environment();
  const items = {};
  for (const [key, fn] of [['textdecoder', itemTextDecoder], ['cssHighlights', itemCssHighlights], ['render', itemRender], ['encodedEpubs', itemEncodedEpubs]]) {
    try {
      items[key] = await fn();
    } catch (error) {
      items[key] = { id: key, pass: false, error: String(error?.stack ?? error) };
    }
    setStatus(`done ${key}: ${items[key].pass ? 'pass' : 'fail'}`);
  }
  return { env, items };
}

async function buildPayload(geometryBefore, geometryAfter) {
  const env = results.env ?? await environment();
  const items = results.items ?? {};
  const gBefore = geometryBefore ?? await geometrySnapshot('before-pinch');
  const gAfter = geometryAfter ?? null;
  const pinched = gAfter ? gAfter.vv && gBefore.vv ? gAfter.vv.scale > gBefore.vv.scale + 0.01 : false : null;
  const payload = {
    schema: 'm0a-ios-device-probe/v1',
    mode: MODE,
    auto: AUTO,
    env,
    items,
    geometry: { before: gBefore, after: gAfter, pinchObserved: pinched },
    pass: Object.values(items).every((i) => i?.pass === true),
    at: new Date().toISOString()
  };
  return payload;
}

async function postResult(payload) {
  const res = await fetch('/__result', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  });
  posted = true;
  const text = await res.text().catch(() => '');
  setStatus(`POST ${res.status} ${text}`.slice(0, 180));
  return res.status;
}

async function publish(section, text) {
  const el = $(section);
  if (el) el.textContent = text;
}

async function runAuto() {
  const started = await runItems();
  results.env = started.env;
  results.items = started.items;
  const gBefore = await geometrySnapshot('before-pinch');
  const payload = await buildPayload(gBefore, null);
  await publish('summary', renderSummary(payload));
  await postResult(payload);
}

async function main() {
  const pinchedBeforeEl = $('pinch-before-scale');
  let geometryBefore = null;
  try { geometryBefore = await geometrySnapshot('before-pinch'); } catch (error) { geometryBefore = { error: String(error?.stack ?? error) }; }
  if (pinchedBeforeEl) pinchedBeforeEl.textContent = String(geometryBefore?.vv?.scale ?? 'n/a');

  const live = $('live-scale');
  const update = () => {
    const vv = window.visualViewport;
    if (live && vv) live.textContent = `visualViewport.scale = ${round(vv.scale, 4)}  w=${round(vv.width)} h=${round(vv.height)}  dpr=${round(window.devicePixelRatio, 3)}  inner=${window.innerWidth}x${window.innerHeight}`;
  };
  update();
  window.visualViewport?.addEventListener('resize', update);
  window.visualViewport?.addEventListener('scroll', update);

  if (AUTO) {
    try {
      await runAuto();
    } catch (error) {
      setStatus('auto error: ' + String(error?.stack ?? error));
    }
    return;
  }

  const runBtn = $('run-items');
  if (runBtn) {
    runBtn.addEventListener('click', async () => {
      runBtn.disabled = true;
      try {
        const started = await runItems();
        results.env = started.env;
        results.items = started.items;
        const summaryEl = $('summary');
        if (summaryEl) summaryEl.textContent = renderSummary({ mode: MODE, pass: Object.values(started.items).every((i) => i?.pass === true), items: started.items, geometry: { before: geometryBefore } });
      } catch (error) {
        setStatus('run error: ' + String(error?.stack ?? error));
      } finally {
        runBtn.disabled = false;
      }
    });
  }

  const submitBtn = $('submit');
  if (submitBtn) {
    submitBtn.addEventListener('click', async () => {
      submitBtn.disabled = true;
      try {
        if (!results.items) {
          const started = await runItems();
          results.env = started.env;
          results.items = started.items;
        }
        const after = await geometrySnapshot('after-pinch');
        const payload = await buildPayload(geometryBefore, after);
        await postResult(payload);
        const summaryEl = $('summary');
        if (summaryEl) summaryEl.textContent = renderSummary(payload);
      } catch (error) {
        setStatus('submit error: ' + String(error?.stack ?? error));
      } finally {
        submitBtn.disabled = false;
      }
    });
  }
  setStatus(`ready (${MODE})`);
}

function renderSummary(payload) {
  const lines = [];
  lines.push(`mode=${payload.mode} pass=${payload.pass}`);
  for (const [k, v] of Object.entries(payload.items ?? {})) lines.push(`  ${k}: ${v?.pass ? 'PASS' : 'FAIL'}${v?.error ? ' ' + String(v.error).slice(0, 140) : ''}`);
  if (payload.geometry) lines.push(`  geometry: before.scale=${payload.geometry.before?.vv?.scale} after.scale=${payload.geometry.after?.vv?.scale ?? 'n/a'} pinchObserved=${payload.geometry.pinchObserved}`);
  return lines.join('\n');
}

await main();
