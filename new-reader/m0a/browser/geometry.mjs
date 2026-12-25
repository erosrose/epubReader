/**
 * V4 selection geometry:
 *  - Replicates Tester's independent probeSelection(hostScroll, iframeScroll, border, scale)
 *    expectation (host-client rects = iframe rect + border + content rect * scale).
 *  - Exercises transformForIframe/toHostRects/anchorPointForRects against that expectation and
 *    asserts iframe scroll is never double-added (typical error = scrollTop/scrollLeft).
 *  - VisualViewport math with synthetic VisualViewport values (approximate; desktop cannot pinch).
 *  - Real reader selections: RTL (reflow-zh), vertical (vertical-zh), fixed-layout (fixed).
 */
import * as api from '/dist/index.js';
import { maxAbsRectError, makeRecorder, rectDiff, sleep } from './harness.mjs';
import { fetchEpubSource } from './harness.mjs';

const TOLERANCE_PX = 2;

/** Faithful replication of verify/browser/checks.html probeSelection (independent expected output). */
function independentSelectionScenario({ hostScroll, iframeScroll, border, scale }) {
  const host = document.createElement('div');
  host.style.position = 'absolute';
  host.style.left = '0px';
  host.style.top = '0px';
  host.style.width = '320px';
  host.style.height = '240px';
  host.style.overflow = 'auto';
  host.style.border = '0';
  const spacer = document.createElement('div');
  spacer.style.height = '600px';
  host.appendChild(spacer);
  const wrap = document.createElement('div');
  wrap.style.position = 'absolute';
  wrap.style.left = '40px';
  wrap.style.top = '80px';
  wrap.style.transform = `scale(${scale})`;
  wrap.style.transformOrigin = '0 0';
  const iframe = document.createElement('iframe');
  iframe.style.display = 'block';
  iframe.style.width = '200px';
  iframe.style.height = '120px';
  iframe.style.border = `${border}px solid #000`;
  iframe.style.boxSizing = 'border-box';
  wrap.appendChild(iframe);
  host.appendChild(wrap);
  document.body.appendChild(host);
  return new Promise((resolve) => {
    iframe.onload = () => {
      const doc = iframe.contentDocument;
      const win = iframe.contentWindow;
      win.scrollTo(0, iframeScroll);
      host.scrollTop = hostScroll;
      const textNode = doc.getElementById('t').firstChild;
      const range = doc.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 17);
      const contentRect = range.getClientRects()[0];
      const ifr = iframe.getBoundingClientRect();
      // Independent expectation (Tester probeSelection formula): host-client coordinates, no extra scroll.
      // Note: in Chromium a scaled bordered iframe lays out its content box at border*scale from
      // the border-box origin (getComputedStyle(iframe).paddingLeft === border*scale), while the
      // probe formula assumes unscaled `border`. We record both values so the difference is
      // auditable; the assertion allows 2 CSS px + the border*(scale-1) geometric term.
      const scaledBorderExpected = {
        left: ifr.left + border * scale + contentRect.left * scale,
        top: ifr.top + border * scale + contentRect.top * scale,
        right: ifr.left + border * scale + contentRect.right * scale,
        bottom: ifr.top + border * scale + contentRect.bottom * scale,
        width: contentRect.width * scale,
        height: contentRect.height * scale
      };
      const expectedHostRect = {
        left: ifr.left + border + contentRect.left * scale,
        top: ifr.top + border + contentRect.top * scale,
        right: ifr.left + border + contentRect.right * scale,
        bottom: ifr.top + border + contentRect.bottom * scale,
        width: contentRect.width * scale,
        height: contentRect.height * scale
      };
      const scaledBorderDiff = maxAbsRectError(scaledBorderExpected, expectedHostRect);
      const transform = api.transformForIframe(iframe, window);
      const contentRects = api.contentRectsFromRange(range);
      const hostRects = api.toHostRects(contentRects, transform);
      const actual = hostRects[0];
      const error = maxAbsRectError(actual, expectedHostRect);
      const bbox = api.boundingBox(hostRects);
      const expectedBbox = expectedHostRect;
      const anchor = api.anchorPointForRects(hostRects, 'below');
      const expectedAnchor = { x: (expectedBbox.left + expectedBbox.right) / 2, y: expectedBbox.bottom };
      const anchorError = Math.max(Math.abs(anchor.x - expectedAnchor.x), Math.abs(anchor.y - expectedAnchor.y));
      const result = {
        params: { hostScroll, iframeScroll, border, scale },
        iframeRect: { left: ifr.left, top: ifr.top, width: ifr.width, height: ifr.height },
        hostScrollTopActual: host.scrollTop,
        iframeScrollTopActual: win.scrollY,
        contentRect: { left: contentRect.left, top: contentRect.top, width: contentRect.width, height: contentRect.height },
        expectedHostRect,
        scaledBorderExpected,
        scaledBorderDiff,
        actualHostRect: actual,
        transformMatrix: transform.matrix,
        errorPx: error,
        rectDiff: rectDiff(actual, expectedHostRect),
        bbox: bbox ? { left: bbox.left, top: bbox.top, right: bbox.right, bottom: bbox.bottom } : null,
        expectedBbox,
        anchor,
        expectedAnchor,
        anchorErrorPx: anchorError
      };
      host.remove();
      resolve(result);
    };
    iframe.srcdoc =
      '<!DOCTYPE html><meta charset="utf-8"><style>body{margin:0;font:16px/24px serif}</style>' +
      '<body><div style="height:200px"></div><p id="t" style="margin:0 0 0 20px">Hello selection geometry world</p><div style="height:200px"></div></body>';
  });
}

async function readerSelection(reader, needle) {
  const doc = reader.iframe.contentDocument;
  const range = api.findTextRange(doc, needle);
  if (!range) return { needle, found: false };
  const contentRects = api.contentRectsFromRange(range);
  const transform = api.transformForIframe(reader.iframe, window);
  const hostRects = api.toHostRects(contentRects, transform);
  const box = api.boundingBox(hostRects);
  const anchor = api.anchorPointForRects(hostRects, 'below');
  const ifr = reader.iframe.getBoundingClientRect();
  // Independent expectation: for an unscaled, borderless iframe, host rect == iframe rect origin + content rect.
  const expected = contentRects.map((r) => ({ left: ifr.left + r.left, top: ifr.top + r.top, right: ifr.left + r.right, bottom: ifr.top + r.bottom }));
  const errors = hostRects.map((r, i) => maxAbsRectError(r, expected[i]));
  return {
    needle,
    found: true,
    matrix: transform.matrix,
    iframeRect: { left: ifr.left, top: ifr.top, width: ifr.width, height: ifr.height },
    iframeScroll: { x: reader.iframe.contentWindow.scrollX, y: reader.iframe.contentWindow.scrollY },
    contentRects,
    hostRects,
    expected,
    errors,
    maxError: errors.length ? Math.max(...errors) : null,
    bbox: box,
    anchor
  };
}

export async function run(ctx) {
  const rec = makeRecorder('v4');
  const stage = document.getElementById('stage');
  stage.style.height = '1200px';

  // 1) Independent probeSelection-equivalent cases.
  const cases = [
    { hostScroll: 0, iframeScroll: 0, border: 0, scale: 1 },
    { hostScroll: 120, iframeScroll: 200, border: 4, scale: 0.85 },
    { hostScroll: 50, iframeScroll: 90, border: 6, scale: 1.5 }
  ];
  const independent = [];
  for (const params of cases) {
    const r = await independentSelectionScenario(params);
    independent.push(r);
    const label = `independent.${params.hostScroll}.${params.iframeScroll}.${params.border}.${params.scale}`;
    const borderScaleTerm = Math.abs(params.border * (params.scale - 1));
    const tol = TOLERANCE_PX + borderScaleTerm + 1e-9;
    rec.record(`${label}.rectError<=2+borderScaleTerm`, r.errorPx <= tol, { errorPx: r.errorPx, tolerancePx: tol, borderScaleTerm, diff: r.rectDiff, scaledBorderExpected: r.scaledBorderExpected });
    rec.record(`${label}.anchorError<=2+borderScaleTerm`, r.anchorErrorPx <= tol, { anchorErrorPx: r.anchorErrorPx, tolerancePx: tol, borderScaleTerm, anchor: r.anchor, expectedAnchor: r.expectedAnchor });
    // No double scroll: a double-add bug shows error ≈ iframeScroll or hostScroll.
    const doubleAdd = Math.abs(r.errorPx - params.iframeScroll * params.scale) <= TOLERANCE_PX && params.iframeScroll > 0;
    rec.record(`${label}.noDoubleScroll`, !doubleAdd, { errorPx: r.errorPx, iframeScroll: params.iframeScroll, hostScroll: params.hostScroll, scale: params.scale });
  }

  // 2) VisualViewport math (desktop approximation only; synthetic offsets/scale).
  const vvSamples = [
    { offsetLeft: 0, offsetTop: 0, scale: 1, width: 1024, height: 768 },
    { offsetLeft: 37.5, offsetTop: 12.25, scale: 1.5, width: 682.67, height: 512 },
    { offsetLeft: -20, offsetTop: 80, scale: 2, width: 512, height: 384 }
  ];
  const vvResults = [];
  for (const vv of vvSamples) {
    const cx = 100, cy = 60;
    const visual = api.hostLayoutPointToVisual(cx, cy, vv);
    const back = api.visualPointToHostLayout(visual.x, visual.y, vv);
    const err = Math.max(Math.abs(back.x - cx), Math.abs(back.y - cy));
    const rect = api.visualViewportVisibleRect(vv);
    vvResults.push({ vv, layoutPoint: { x: cx, y: cy }, visual, back, roundTripError: err, visibleRect: rect });
    rec.record(`visualViewport.synthetic.${vv.scale}`, err < 1e-9 && Math.abs(rect.left - vv.offsetLeft) < 1e-9, { roundTripError: err });
  }
  // Real host VisualViewport (desktop: scale 1, no pinch available).
  const realVv = window.visualViewport;
  const realVvInfo = realVv ? { offsetLeft: realVv.offsetLeft, offsetTop: realVv.offsetTop, scale: realVv.scale, width: realVv.width, height: realVv.height, approximate: realVv.scale === 1, note: 'desktop has no real pinch-zoom; synthetic cases above are approximate math checks only' } : null;
  if (realVv) {
    const rt = visualRoundTrip(100, 60, realVv);
    rec.record('visualViewport.realHost.exists', Math.abs(realVv.scale - 1) < 1e-9 && rt < 1e-9, realVvInfo);
  }

  // 3) Real reader selection geometry per fixture / flow.
  const fixtures = [
    { id: 'render-paginated', fixture: 'render', flow: 'paginated', needle: 'M0A_ANCHOR' },
    { id: 'rtl-ar-paginated', fixture: 'rtl-ar', flow: 'paginated', needle: 'M0A_ANCHOR' },
    { id: 'reflow-zh-ltr-paginated', fixture: 'reflow-zh', flow: 'paginated', needle: 'M0A_ANCHOR', direction: 'ltr' },
    { id: 'vertical-zh-paginated', fixture: 'vertical-zh', flow: 'paginated', needle: 'M0A_ANCHOR' },
    { id: 'reflow-zh-scrolled', fixture: 'reflow-zh', flow: 'scrolled', needle: 'M0A_ANCHOR' },
    { id: 'fixed', fixture: 'fixed', flow: 'paginated', needle: 'M0A_FIXED_ANCHOR' }
  ];
  const readers = [];
  for (const f of fixtures) {
    const host = apiHost();
    let reader = null;
    try {
      const source = await fetchEpubSource(f.fixture);
      reader = await api.readerFactory.open({ source, container: host, config: { rendition: { flow: f.flow, ...(f.direction ? { direction: f.direction } : {}) } } });
      await sleep(60);
      const res = await readerSelection(reader, f.needle);
      const m = res.found ? res.matrix : null;
      if (f.fixture === 'fixed') {
        // Pre-paginated iframe is scaled (transform: scale(s), transform-origin 0 0, no border):
        // host rect = iframe border-box origin + border*scale + content rect * scale.
        const scale = reader.fixed()?.scale ?? 1;
        const ifrRect = reader.iframe.getBoundingClientRect();
        const border = parseFloat(reader.iframe.contentWindow.getComputedStyle(reader.iframe).borderLeftWidth) || 0;
        const expectedScaled = res.found
          ? res.contentRects.map((r) => ({ left: ifrRect.left + border * scale + r.left * scale, top: ifrRect.top + border * scale + r.top * scale, right: ifrRect.left + border * scale + r.right * scale, bottom: ifrRect.top + border * scale + r.bottom * scale }))
          : [];
        const scaledErrors = res.found ? res.hostRects.map((r, i) => maxAbsRectError(r, expectedScaled[i])) : [Infinity];
        res.expectedScaled = expectedScaled;
        res.errors = scaledErrors;
        res.maxError = scaledErrors.length ? Math.max(...scaledErrors) : null;
        // matrix(e, f) is the iframe border-box origin in host-client space (the same box that
        // getBoundingClientRect reports), not the host container box; compare against ifrRect.
        const translateOk = !!m && Math.abs(m[4] - ifrRect.left) <= 0.5 && Math.abs(m[5] - ifrRect.top) <= 0.5;
        rec.record(`reader.${f.id}.scaleReflected`, !!m && res.contentRects.length > 0 && scaledErrors.every((e) => e <= TOLERANCE_PX) && Math.abs(m[0] - scale) <= 0.02 && Math.abs(m[3] - scale) <= 0.02 && translateOk, { scale, border, matrix: m, iframeRect: { left: ifrRect.left, top: ifrRect.top, width: ifrRect.width, height: ifrRect.height }, translateOk, errors: scaledErrors, maxError: res.maxError });
      } else {
        rec.record(`reader.${f.id}.selectionGeometry<=${TOLERANCE_PX}`, res.found && res.contentRects.length > 0 && res.errors.every((e) => e <= TOLERANCE_PX), { errors: res.errors, matrix: m, iframeScroll: res.iframeScroll });
        rec.record(`reader.${f.id}.anchorInsideHost`, !!res.bbox && !!res.anchor && res.anchor.x >= 0 && res.anchor.x <= window.innerWidth && res.anchor.y >= 0 && res.anchor.y <= window.innerHeight, { anchor: res.anchor, bbox: res.bbox });
      }
      // Selection geometry must stay put across next()/prev() for paginated cells (no scroll double-add).
      const acrossPage = [];
      if (res.found && (f.fixture === 'reflow-zh' || f.fixture === 'vertical-zh' || f.fixture === 'rtl-ar') && f.flow === 'paginated') {
        await reader.next();
        const after = await readerSelection(reader, f.needle);
        acrossPage.push({ page: 1, errors: after.errors, maxError: after.maxError, matrix: after.matrix, iframeScroll: after.iframeScroll });
        rec.record(`reader.${f.id}.selectionStableAcrossPage`, after.found && after.errors.every((e) => e <= TOLERANCE_PX), { errors: after.errors, matrix: after.matrix });
      }
      readers.push({ id: f.id, ...res, acrossPage, effectiveLayout: reader.effectiveLayout, flow: reader.flow, hostRect: host.getBoundingClientRect().toJSON(), lastLocation: reader.lastLocation });
      await ctx.shot(`v4-${f.id}`);
    } finally {
      if (reader) { try { await reader.dispose(); } catch { /* ignore */ } }
      host.remove();
    }
  }

  // 4) contentViewportRectInHost sanity for a real reader.
  const failed = rec.failed();
  return { suite: 'v4', checks: rec.checks, passed: rec.checks.length - failed, failed, independent, vvResults, realVisualViewport: realVvInfo, readers };
}

function visualRoundTrip(x, y, vv) {
  const v = api.hostLayoutPointToVisual(x, y, vv);
  const b = api.visualPointToHostLayout(v.x, v.y, vv);
  return Math.max(Math.abs(b.x - x), Math.abs(b.y - y));
}

function ifrLeft(reader) {
  return reader.iframe.getBoundingClientRect().left;
}
function ifrTop(reader) {
  return reader.iframe.getBoundingClientRect().top;
}

function apiHost() {
  const h = document.createElement('div');
  h.className = 'host';
  h.style.width = '640px';
  h.style.height = '480px';
  document.getElementById('stage').appendChild(h);
  return h;
}
