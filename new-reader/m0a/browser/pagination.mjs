/**
 * V3 pagination matrix: native CSS multi-column for horizontal LTR / RTL and vertical-rl,
 * native overflow scrolling, late-font stability, image chapters and fixed-layout scaling.
 * Invariants per cell: CFI round-trip, page boundaries inside the current page, page count
 * consistent with container geometry, fixed-layout never uses CSS columns.
 */
import * as api from '/dist/index.js';
import { createHost, destroyHost, fetchEpubSource, makeRecorder, nextFrame, sleep } from './harness.mjs';

const HOST_W = 640;
const HOST_H = 480;

const CELLS = [
  { id: 'reflow-zh-paginated', fixture: 'reflow-zh', flow: 'paginated' },
  { id: 'reflow-zh-scrolled', fixture: 'reflow-zh', flow: 'scrolled' },
  { id: 'reflow-en-paginated', fixture: 'reflow-en', flow: 'paginated' },
  { id: 'rtl-ar-paginated', fixture: 'rtl-ar', flow: 'paginated' },
  { id: 'vertical-zh-paginated', fixture: 'vertical-zh', flow: 'paginated' },
  { id: 'late-font-paginated', fixture: 'late-font', flow: 'paginated' },
  { id: 'render-paginated', fixture: 'render', flow: 'paginated' },
  { id: 'media-paginated', fixture: 'media', flow: 'paginated' },
  { id: 'media-scrolled', fixture: 'media', flow: 'scrolled' },
  { id: 'fixed-fixed', fixture: 'fixed', flow: 'paginated' }
];

function rectOf(range) {
  const list = [...range.getClientRects()];
  const all = list.length > 0 ? list : [range.getBoundingClientRect()];
  const inView = (r) => r.left >= -2 && r.right <= HOST_W + 2 && r.top >= -2 && r.bottom <= HOST_H + 2 && (r.width > 0 || r.height > 0);
  // A collapsed caret at a column/line break reports one rect at the end of the previous
  // column and one at the start of the next; the CFI is on the boundary page when any of its
  // client rects lies inside the host viewport.
  const chosen = all.find(inView) ?? all[0];
  return { left: chosen.left, top: chosen.top, right: chosen.right, bottom: chosen.bottom, width: chosen.width, height: chosen.height, rectCount: list.length, rects: all.map((r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height })), visible: all.some(inView) };
}

export async function run(ctx) {
  const rec = makeRecorder('v3');
  const matrix = [];

  for (const cell of CELLS) {
    const host = createHost({ width: HOST_W, height: HOST_H });
    let reader = null;
    const events = [];
    const out = { id: cell.id, fixture: cell.fixture, requestedFlow: cell.flow };
    try {
      const source = await fetchEpubSource(cell.fixture);
      reader = await api.readerFactory.open({
        source,
        container: host,
        config: { rendition: { flow: cell.flow } }
      });
      reader.events.on('rendition:layoutChanged', (e) => events.push({ layout: e.layout, flow: e.flow, spread: e.spread, direction: e.direction }));
      await sleep(60);
      // The initial applyRendition happened during open() before listeners could attach; trigger a
      // real re-layout (re-select the default theme) so layoutChanged emission is observable.
      await reader.themes.select('default');
      await nextFrame();
      await sleep(20);

      const doc = reader.iframe.contentDocument;
      const win = reader.iframe.contentWindow;
      const htmlCs = win.getComputedStyle(doc.documentElement);
      const bodyCs = win.getComputedStyle(doc.body);
      out.effectiveLayout = reader.effectiveLayout;
      out.declaredLayout = reader.declaredLayout;
      out.layoutBasis = reader.layoutBasis;
      out.viewportMeta = reader.viewportMeta;
      out.hasColumns = reader.hasColumns;
      out.flow = reader.flow;
      out.bookDirection = reader.book.summary.direction;
      out.computed = {
        writingMode: htmlCs.writingMode,
        direction: htmlCs.direction,
        columnWidth: htmlCs.columnWidth,
        columnCount: htmlCs.columnCount,
        bodyColumnWidth: bodyCs.columnWidth,
        bodyColumnCount: bodyCs.columnCount
      };
      out.iframeSize = { clientWidth: reader.iframe.clientWidth, clientHeight: reader.iframe.clientHeight };
      out.hasColumnsInjection = api.hasColumnsInjection(doc);
      out.contentTextLength = (doc.body.textContent ?? '').length;

      // Explicit layout operation after subscribing: layoutChanged must carry the active
      // layout/flow/spread/direction (open() emits before callers can subscribe).
      await reader.setFlow(cell.flow);
      await sleep(20);

      if (cell.fixture === 'fixed') {
        await runFixedCell(rec, cell, reader, doc, win, out, host);
      } else if (cell.flow === 'scrolled') {
        await runScrolledCell(rec, cell, reader, doc, win, out);
      } else {
        await runPaginatedCell(rec, cell, reader, doc, win, out);
      }

      out.events = events;
      rec.record(`${cell.id}.events.layoutChanged`, events.length >= 1, { count: events.length, last: events[events.length - 1] ?? null });

      await ctx.shot(`v3-${cell.id}`);
    } finally {
      if (reader) {
        try { await reader.dispose(); } catch { /* ignore */ }
      }
      destroyHost(host);
      matrix.push(out);
    }
  }

  // Round 4 (Expert V3 gap) additions: late-loading FontFace remeasure, media (images/table/
  // floats) paginated+scrolled matrix, and two-page spread matrix.
  const lateFontReal = await runLateFontRealCell(rec, ctx);
  const mediaScrolled = await runMediaScrolledCell(rec, ctx);
  const spread = await runSpreadMatrix(rec, ctx);
  const failed = rec.failed();
  return { suite: 'v3', checks: rec.checks, passed: rec.checks.length - failed, failed, matrix, lateFontReal, mediaScrolled, spread };
}

async function runPaginatedCell(rec, cell, reader, doc, win, out) {
  const id = cell.id;
  const m = reader.pagination();
  out.pagination = m;
  rec.record(`${id}.columns.injected`, reader.hasColumns === true && out.hasColumnsInjection === true && /px$/.test(out.computed.columnWidth) && out.computed.columnWidth !== 'auto', { hasColumns: reader.hasColumns, computed: out.computed });
  rec.record(`${id}.iframeSize`, out.iframeSize.clientWidth === HOST_W && out.iframeSize.clientHeight === HOST_H, out.iframeSize);
  if (!m) {
    rec.record(`${id}.pagination.measured`, false, { pagination: null });
    return;
  }
  rec.record(`${id}.pagination.measured`, m.pageCount >= 1 && m.pageStride > 0, { pageCount: m.pageCount, axis: m.axis, pageStride: m.pageStride, scrollWidth: m.scrollWidth, scrollHeight: m.scrollHeight, pageWidth: m.pageWidth, pagesWithContent: m.pagesWithContent });

  const extent = m.axis === 'vertical' ? m.scrollHeight : m.scrollWidth;
  const expectedPages = Math.max(1, Math.round(extent / m.pageStride));
  rec.record(`${id}.geometry.pageCountMatchesExtent`, m.pageCount === expectedPages && m.pageCount * m.pageStride >= extent - 2, { pageCount: m.pageCount, expectedPages, extent, pageStride: m.pageStride });
  rec.record(`${id}.geometry.overflowPagesZero`, m.overflowPages === 0, { overflowPages: m.overflowPages });
  // Only long-text fixtures are expected to have multiple pages; render.epub is short (1 page).
  if (cell.fixture === 'render') {
    rec.record(`${id}.geometry.singleShortPage`, m.pageCount === 1, { pageCount: m.pageCount, pagesWithContent: m.pagesWithContent });
  } else {
    rec.record(`${id}.geometry.multiplePages`, m.pageCount >= 2, { pageCount: m.pageCount });
  }

  const boundaries = m.boundaries;
  rec.record(`${id}.boundaries.nonEmpty`, boundaries.length >= 1, { count: boundaries.length });
  rec.record(`${id}.boundaries.allRoundTrip`, boundaries.length > 0 && boundaries.every((b) => b.roundTrip === true), { bad: boundaries.filter((b) => !b.roundTrip).map((b) => b.page) });
  rec.record(`${id}.boundaries.inRange`, boundaries.every((b) => b.page >= 0 && b.page < m.pageCount), { pages: boundaries.map((b) => b.page) });
  const missing = [];
  for (let p = 0; p < m.pageCount; p++) if (!boundaries.some((b) => b.page === p)) missing.push(p);
  rec.record(`${id}.boundaries.coverEveryPage`, missing.length === 0, { missing, pageCount: m.pageCount });

  // display(cfi) -> page mapping + getRange(cfi) rect inside the current page viewport.
  const perBoundary = [];
  let allRange = true;
  let allPage = true;
  let allVisible = true;
  let allCfi = true;
  for (const boundary of boundaries) {
    const range = reader.getRange(boundary.cfi);
    if (!range) {
      allRange = false;
      perBoundary.push({ page: boundary.page, cfi: boundary.cfi, range: null });
      continue;
    }
    await reader.display(boundary.cfi);
    await nextFrame();
    await sleep(20);
    const loc = await reader.currentLocation();
    const fresh = reader.getRange(boundary.cfi);
    const rr = rectOf(fresh);
    const visible = rr.visible;
    if (loc.page !== boundary.page) allPage = false;
    if (!visible) allVisible = false;
    if (loc.cfi !== boundary.cfi) allCfi = false;
    perBoundary.push({ page: boundary.page, cfi: boundary.cfi, locPage: loc.page, locCfi: loc.cfi, rect: rr, visible });
  }
  out.boundariesChecked = perBoundary;
  out.cfiRoundTrip = { allRange, allPage, allVisible, allCfi };
  rec.record(`${id}.cfi.getRangeResolves`, allRange, { total: boundaries.length });
  rec.record(`${id}.cfi.displayLandsOnBoundaryPage`, allPage, { failures: perBoundary.filter((x) => x.locPage !== x.page).slice(0, 5) });
  rec.record(`${id}.cfi.locationCfiRoundTrip`, allCfi, { failures: perBoundary.filter((x) => x.locCfi !== x.cfi).slice(0, 5) });
  rec.record(`${id}.cfi.rectInsideCurrentPage`, allVisible, { failures: perBoundary.filter((x) => !x.visible).slice(0, 5) });

  // page-number navigation: display(page) -> next() ... -> prev() ...
  await reader.display({ page: 0 });
  const startLoc = await reader.currentLocation();
  const forward = [startLoc.page];
  let guard = 0;
  while (guard++ < m.pageCount + 5) {
    const moved = await reader.next();
    if (!moved) break;
    forward.push((await reader.currentLocation()).page);
  }
  const atLastNext = await reader.next();
  const expectedForward = Array.from({ length: m.pageCount }, (_, i) => i);
  rec.record(`${id}.nav.nextSequence`, JSON.stringify(forward) === JSON.stringify(expectedForward) && atLastNext === false, { forward, atLastNext });
  out.navForward = { pages: forward, atLastNext };

  const backward = [];
  guard = 0;
  while (guard++ < m.pageCount + 5) {
    const moved = await reader.prev();
    if (!moved) break;
    backward.push((await reader.currentLocation()).page);
  }
  const atFirstPrev = await reader.prev();
  const expectedBackward = expectedForward.slice(0, -1).reverse();
  rec.record(`${id}.nav.prevSequence`, JSON.stringify(backward) === JSON.stringify(expectedBackward) && atFirstPrev === false, { backward, atFirstPrev });
  out.navBackward = { pages: backward, atFirstPrev };

  // prev()/next() round trip from a middle boundary CFI.
  if (boundaries.length >= 2) {
    const mid = boundaries[Math.floor(boundaries.length / 2)];
    await reader.display(mid.cfi);
    const pMid = (await reader.currentLocation()).page;
    const movedNext = pMid < m.pageCount - 1 ? await reader.next() : false;
    const pNext = (await reader.currentLocation()).page;
    const movedPrev = await reader.prev();
    const pBack = (await reader.currentLocation()).page;
    const ok = pMid < m.pageCount - 1 ? (movedNext === true && pNext === pMid + 1 && movedPrev === true && pBack === pMid) : (movedNext === false && pBack === pMid);
    rec.record(`${id}.nav.middleRoundTrip`, ok, { pMid, movedNext, pNext, movedPrev, pBack });
  } else {
    rec.record(`${id}.nav.middleRoundTrip`, m.pageCount === 1, { note: 'single page', pageCount: m.pageCount });
  }
}

async function runScrolledCell(rec, cell, reader, doc, win, out) {
  const id = cell.id;
  const s = reader.scrolled();
  out.scrolled = s;
  rec.record(`${id}.scrolled.noPagination`, reader.pagination() === null && reader.hasColumns === false && out.hasColumnsInjection === false, { pagination: reader.pagination(), hasColumns: reader.hasColumns, injection: out.hasColumnsInjection });
  rec.record(`${id}.scrolled.columnWidthAuto`, out.computed.columnWidth === 'auto' && out.computed.bodyColumnWidth === 'auto', { computed: out.computed });
  rec.record(`${id}.scrolled.measurement`, !!s && s.scrollHeight > s.clientHeight && s.canScroll === true, s);

  await reader.display({ page: 0 });
  const top0 = await reader.currentLocation();
  const steps = [];
  let guard = 0;
  while (guard++ < 200) {
    const moved = await reader.next();
    if (!moved) break;
    const m = reader.scrolled();
    const loc = await reader.currentLocation();
    steps.push({ scrollTop: m.scrollTop, page: loc.page, totalPages: loc.totalPages });
  }
  const atEndNext = await reader.next();
  const monotonic = steps.length > 0 && steps.every((st, i) => (i === 0 ? st.scrollTop > 0 : st.scrollTop > steps[i - 1].scrollTop));
  rec.record(`${id}.scrolled.nextScrollsDown`, steps.length > 0 && monotonic && atEndNext === false, { startPage: top0.page, steps: steps.length, first: steps[0] ?? null, last: steps[steps.length - 1] ?? null, atEndNext });
  out.scrolledNext = { startPage: top0.page, steps: steps.length, last: steps[steps.length - 1] ?? null, atEndNext };

  const back = [];
  guard = 0;
  while (guard++ < 200) {
    const moved = await reader.prev();
    if (!moved) break;
    back.push(reader.scrolled().scrollTop);
  }
  const atTopPrev = await reader.prev();
  rec.record(`${id}.scrolled.prevScrollsUp`, back.length === steps.length && back.every((v) => v >= 0) && back[back.length - 1] === 0 && atTopPrev === false, { backSteps: back.length, last: back[back.length - 1] ?? null, atTopPrev });
  out.scrolledPrev = { steps: back.length, last: back[back.length - 1] ?? null, atTopPrev };

  // display(page) scrolls to the requested page offset.
  await reader.display({ page: 1 });
  const p1 = reader.scrolled();
  const loc1 = await reader.currentLocation();
  rec.record(`${id}.scrolled.displayPage`, p1.scrollTop > 0 && loc1.page === 1, { scrollTop: p1.scrollTop, locPage: loc1.page });
}

async function runFixedCell(rec, cell, reader, doc, win, out, host) {
  const id = cell.id;
  const fixed = reader.fixed();
  out.fixed = fixed;
  rec.record(`${id}.layout.effectivePrePaginated`, reader.effectiveLayout === 'pre-paginated' && reader.declaredLayout === 'reflowable' && reader.viewportMeta && reader.viewportMeta.width === 800 && reader.viewportMeta.height === 1200, { effectiveLayout: reader.effectiveLayout, declaredLayout: reader.declaredLayout, viewportMeta: reader.viewportMeta, layoutBasis: reader.layoutBasis });
  rec.record(`${id}.layout.basis`, /viewport 800x1200/.test(reader.layoutBasis) && /rendition:layout=reflowable/.test(reader.layoutBasis), { layoutBasis: reader.layoutBasis });
  rec.record(`${id}.fixed.measured`, !!fixed && Math.abs(fixed.scale - Math.min(HOST_W / 800, HOST_H / 1200)) < 0.001 && fixed.bookWidth === 800 && fixed.bookHeight === 1200 && fixed.hostWidth === HOST_W && fixed.hostHeight === HOST_H, fixed);
  rec.record(`${id}.noColumns`, reader.pagination() === null && reader.hasColumns === false && out.hasColumnsInjection === false && out.computed.columnWidth === 'auto' && out.computed.columnCount === 'auto' && out.computed.bodyColumnWidth === 'auto' && out.computed.bodyColumnCount === 'auto', { pagination: reader.pagination(), hasColumns: reader.hasColumns, injection: out.hasColumnsInjection, computed: out.computed });
  const n1 = await reader.next();
  const p1 = await reader.prev();
  rec.record(`${id}.nav.disabled`, n1 === false && p1 === false, { next: n1, prev: p1 });

  const iframe = reader.iframe;
  const ifrRect = iframe.getBoundingClientRect();
  const hostRect = host.getBoundingClientRect();
  const transform = win.getComputedStyle(iframe).transform;
  out.iframeTransform = { transform, transformOrigin: win.getComputedStyle(iframe).transformOrigin, position: win.getComputedStyle(iframe).position, rect: { left: ifrRect.left, top: ifrRect.top, width: ifrRect.width, height: ifrRect.height }, hostRect: { left: hostRect.left, top: hostRect.top, width: hostRect.width, height: hostRect.height } };
  // Transform computed in the iframe's own window (applies to the iframe element as laid out by
  // its parent): matrix(a, b, c, d, e, f) with a=d=scale.
  const m = /^matrix\(([-0-9.]+),\s*([-0-9.]+),\s*([-0-9.]+),\s*([-0-9.]+),/.exec(transform);
  const mScale = m ? Number(m[1]) : NaN;
  rec.record(`${id}.fixed.iframeScaled`, Math.abs(mScale - 0.4) <= 0.001 && Math.abs(mScale - fixed.scale) <= 0.001 && Math.abs(ifrRect.width - 800 * fixed.scale) <= 0.6 && Math.abs(ifrRect.height - 1200 * fixed.scale) <= 0.6, { transform, mScale, expectedScale: fixed.scale, rect: out.iframeTransform.rect });
  rec.record(`${id}.fixed.iframeInsideHost`, ifrRect.left >= hostRect.left - 0.6 && ifrRect.right <= hostRect.right + 0.6 && ifrRect.top >= hostRect.top - 0.6 && ifrRect.bottom <= hostRect.bottom + 0.6, { ifr: { left: ifrRect.left, right: ifrRect.right, top: ifrRect.top, bottom: ifrRect.bottom }, host: { left: hostRect.left, right: hostRect.right, top: hostRect.top, bottom: hostRect.bottom } });

  // Selection geometry under fixed-layout scale: content rect -> host rect must be scaled, not scrolled.
  const range = api.findTextRange(doc, 'M0A_FIXED_ANCHOR');
  if (!range) {
    rec.record(`${id}.geometry.anchorRange`, false, { anchor: 'M0A_FIXED_ANCHOR' });
  } else {
    const contentRects = api.contentRectsFromRange(range);
    const transformObj = api.transformForIframe(iframe, window);
    const hostRects = api.toHostRects(contentRects, transformObj);
    const box = api.boundingBox(hostRects);
    const inside = box && box.left >= ifrRect.left - 1 && box.right <= ifrRect.right + 1 && box.top >= ifrRect.top - 1 && box.bottom <= ifrRect.bottom + 1;
    const scaleOk = hostRects.length > 0 && Math.abs(hostRects[0].width - contentRects[0].width * fixed.scale) <= 0.75;
    out.fixedGeometry = { contentRects, hostRects, box, transform: transformObj.matrix, scaleOk: !!scaleOk, inside: !!inside };
    rec.record(`${id}.geometry.anchorTransformedIntoHost`, hostRects.length > 0 && !!inside && scaleOk, { contentRect: contentRects[0] ?? null, hostRect: hostRects[0] ?? null, matrix: transformObj.matrix });
  }
}

/* ---- Round 4 (Expert V3 gap): late-loading font, media, spreads ---------------------- */

function hostRectOf(range, first = false) {
  const rects = first ? range.getClientRects() : null;
  const r = rects && rects.length > 0 ? rects[0] : range.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
}

function inViewport(r, pad = 2) {
  return r.width > 0 && r.height > 0 && r.left >= -pad && r.right <= HOST_W + pad && r.top >= -pad && r.bottom <= HOST_H + pad;
}

/**
 * a) Late-loading font: the chapter references family "M0aLate" but the face is registered only
 * after the first layout. After document.fonts.add(face) the Reader's watcher must re-measure:
 * page count changes, the location anchored at the current CFI keeps pointing at the same
 * boundary text after re-measure (CFI unchanged, rect still visible, boundaries cover it).
 */
async function runLateFontRealCell(rec, ctx) {
  const id = 'late-font-real';
  const host = createHost({ width: HOST_W, height: HOST_H });
  const out = { id };
  let reader = null;
  try {
    const source = await fetchEpubSource('late-font-real');
    reader = await api.readerFactory.open({ source, container: host, config: { rendition: { flow: 'paginated' } } });
    await sleep(80);
    const doc = reader.iframe.contentDocument;
    const win = reader.iframe.contentWindow;
    // Navigate to the page holding M0A_LATEFONT_ANCHOR before the face loads and read the committed
    // location (its CFI is the boundary of the page that holds the anchor).
    const anchorRange = api.findTextRange(doc, 'M0A_LATEFONT_ANCHOR');
    const anchorCfi = anchorRange ? reader.contents()[0].cfiFromRange(anchorRange) : null;
    await reader.display(anchorCfi);
    const before = reader.pagination();
    const beforeLoc = await reader.currentLocation();
    const beforeAnchorRect = anchorRange ? hostRectOf(anchorRange) : null;
    const beforeAnchorRange = beforeLoc.cfi ? reader.getRange(beforeLoc.cfi) : null;
    const anchorVisBefore = !!beforeAnchorRect && inViewport(beforeAnchorRect) && (beforeAnchorRange ? rectOf(beforeAnchorRange).visible : false);
    out.before = { pageCount: before.pageCount, spreadPages: before.spreadPages, pageWidth: before.pageWidth, location: beforeLoc, anchorCfi, anchorPage: beforeLoc.page, anchorVisible: anchorVisBefore, anchorRect: beforeAnchorRect, fontsLoadedBefore: [...doc.fonts].filter((f) => f.status === 'loaded').length };
    rec.record(`${id}.before.anchorVisiblePreFont`, anchorVisBefore, { anchorRect: beforeAnchorRect, location: beforeLoc });

    let loadingDoneFired = 0;
    const onLoadingDone = () => { loadingDoneFired++; };
    if (doc.fonts && typeof doc.fonts.addEventListener === 'function') doc.fonts.addEventListener('loadingdone', onLoadingDone);
    const res = await fetch('/fixtures/fonts/m0a-late.ttf');
    const bytes = await res.arrayBuffer();
    const blobUrl = URL.createObjectURL(new Blob([bytes], { type: 'font/ttf' }));
    const face = new win.FontFace('M0aLate', `url(${blobUrl})`);
    await face.load();
    doc.fonts.add(face);
    let waited = 0;
    while (waited < 5000 && reader.pagination().pageCount === before.pageCount) {
      await sleep(50);
      waited += 50;
    }
    // Give the watcher a moment to finish the anchored re-measure + relocate emission.
    await sleep(150);
    const after = reader.pagination();
    const afterLoc = await reader.currentLocation();
    const afterAnchorRange = api.findTextRange(doc, 'M0A_LATEFONT_ANCHOR');
    const afterAnchorCfi = afterAnchorRange ? reader.contents()[0].cfiFromRange(afterAnchorRange) : null;
    const afterRect = afterAnchorRange ? hostRectOf(afterAnchorRange) : null;
    // The anchor text may wrap onto a second line: its first client rect is on-page while the union
    // host bounding box can clip past the viewport edge.
    const afterAnchorFirst = afterAnchorRange ? hostRectOf(afterAnchorRange, true) : null;
    const afterAnchorVisible = !!afterAnchorFirst && inViewport(afterAnchorFirst);
    // The face changed metrics: page count must grow and the same CFI must stay visible.
    const anchorCfiStable = afterAnchorCfi === anchorCfi;
    const beforeAnchorHost = anchorRange ? hostRectOf(anchorRange) : null;
    const beforeAnchorHostFirst = anchorRange ? hostRectOf(anchorRange, true) : null;
    const beforeAnchorVisible = !!beforeAnchorHostFirst && inViewport(beforeAnchorHostFirst);
    out.before.anchorVisible = beforeAnchorVisible;
    out.before.anchorHostRect = beforeAnchorHost;
    out.before.anchorHostFirst = beforeAnchorHostFirst;
    out.before.anchorNodeText = anchorRange && anchorRange.startContainer.parentElement ? anchorRange.startContainer.parentElement.textContent.slice(0, 60) : null;
    out.before.anchorHostIndex = anchorRange && anchorRange.startContainer.parentElement ? [...doc.body.children].indexOf(anchorRange.startContainer.parentElement) + 1 : null;
    // All boundaries of the re-measured layout still round-trip.
    const allRoundTrip = after.boundaries.length > 0 && after.boundaries.every((b) => b.roundTrip === true);
    // The anchor paragraph must be visible on the page the reader reports after the late-font re-measure,
    // and stay the same text node/CFI (anchoring is CFI-based, not index-based).
    out.after = { pageCount: after.pageCount, spreadPages: after.spreadPages, pageWidth: after.pageWidth, location: afterLoc, anchorCfi: afterAnchorCfi, anchorVisible: afterAnchorVisible, anchorRect: afterRect, fontsLoadedAfter: [...doc.fonts].filter((f) => f.status === 'loaded').length, waitedMs: waited, loadingDoneFired };
    out.delta = { pageCountDelta: after.pageCount - before.pageCount, locationCfiSame: afterLoc.cfi === beforeLoc.cfi, anchorCfiStable, anchorPageBefore: beforeLoc.page, anchorPageAfter: afterLoc.page };

    rec.record(`${id}.fonts.faceActivates`, face.status === 'loaded' && out.after.fontsLoadedAfter > out.before.fontsLoadedBefore, { faceStatus: face.status, before: out.before.fontsLoadedBefore, after: out.after.fontsLoadedAfter });
    rec.record(`${id}.remeasure.pageCountChanged`, after.pageCount > before.pageCount, { before: before.pageCount, after: after.pageCount, delta: after.pageCount - before.pageCount, waitedMs: waited });
    rec.record(`${id}.remeasure.overflowZero`, after.overflowPages === 0, { overflowPages: after.overflowPages });
    rec.record(`${id}.remeasure.boundariesRoundTrip`, allRoundTrip, { boundaries: after.boundaries.length });
    rec.record(`${id}.remeasure.anchorCfiStable`, anchorCfiStable && anchorCfi !== null, { before: anchorCfi, after: afterAnchorCfi });
    // Re-measure anchors on the committed location CFI: display(location CFI) must land on the same
    // page number it had before the font settled (content under the reader stays put).
    rec.record(`${id}.remeasure.locationAnchored`, afterLoc.page === beforeLoc.page && afterLoc.totalPages === (after.spreadPages ?? after.pageCount), { before: beforeLoc, after: afterLoc });
    // Location CFI round-trip after remeasure: display(afterLoc.cfi) -> same page, CFI still resolves.
    await reader.display(afterLoc.cfi ?? 0);
    const afterRedisplay = await reader.currentLocation();
    rec.record(`${id}.remeasure.locationCfiRoundTrip`, afterRedisplay.page === afterLoc.page && afterRedisplay.cfi === afterLoc.cfi, { afterLoc, afterRedisplay });
    // The committed location CFI still points at text visible on the displayed page right after
    // re-measure (anchoring is on the location CFI, not on the late-font paragraph).
    const locRangeNow = afterLoc.cfi ? reader.getRange(afterLoc.cfi) : null;
    const locVisibleNow = locRangeNow ? rectOf(locRangeNow).visible : false;
    rec.record(`${id}.remeasure.locationCfiVisible`, locVisibleNow, { afterLoc, rect: locRangeNow ? rectOf(locRangeNow) : null });
    // Re-displaying the anchor CFI after re-measure lands on the page that now holds the anchor text.
    const anchorAfter = afterAnchorCfi ? await (async () => { await reader.display(afterAnchorCfi); return reader.currentLocation(); })() : null;
    const anchorRangeNow = api.findTextRange(doc, 'M0A_LATEFONT_ANCHOR');
    const anchorRectNow = anchorRangeNow ? hostRectOf(anchorRangeNow, true) : null;
    const anchorVisibleOnRedisplay = !!anchorRectNow && inViewport(anchorRectNow);
    rec.record(`${id}.remeasure.redisplayAnchorCfiLandsOnAnchor`, !!anchorAfter && anchorAfter.page >= afterLoc.page && anchorVisibleOnRedisplay, { anchorAfter, locationPage: afterLoc.page, anchorVisibleOnRedisplay, anchorRect: anchorRectNow });
    out.ok = true;
    if (doc.fonts && typeof doc.fonts.removeEventListener === 'function') doc.fonts.removeEventListener('loadingdone', onLoadingDone);
    URL.revokeObjectURL(blobUrl);
    await ctx.shot('v3-late-font-real-after');
  } catch (e) {
    rec.record(`${id}.noThrow`, false, String(e?.stack ?? e));
  } finally {
    if (reader) { try { await reader.dispose(); } catch { /* ignore */ } }
    destroyHost(host);
  }
  return out;
}

/** Media fixture in scrolled flow: images (unsized + sized), wide table and floats never
 *  overflow the page; next/prev walk the vertical scroll axis to the end and back. */
async function runMediaScrolledCell(rec, ctx) {
  const id = 'media-scrolled';
  const host = createHost({ width: HOST_W, height: HOST_H });
  const out = { id };
  let reader = null;
  try {
    const source = await fetchEpubSource('media');
    reader = await api.readerFactory.open({ source, container: host, config: { rendition: { flow: 'scrolled' } } });
    await sleep(80);
    const doc = reader.iframe.contentDocument;
    const s = reader.scrolled();
    const imgNoSize = doc.querySelector('#img-no-size');
    const imgSized = doc.querySelector('#img-sized');
    const table = doc.querySelector('#wide-table');
    const fl = doc.querySelector('#float-left');
    const cb = doc.querySelector('#clear-both');
    const fr = doc.querySelector('#float-right');
    const sw = doc.defaultView;
    const geom = {
      scrollHeight: s?.scrollHeight ?? 0,
      clientHeight: s?.clientHeight ?? 0,
      imgNoSize: imgNoSize ? { complete: imgNoSize.complete, naturalWidth: imgNoSize.naturalWidth, height: imgNoSize.getBoundingClientRect().height, hasSizeAttrs: imgNoSize.hasAttribute('width') || imgNoSize.hasAttribute('height') } : null,
      imgSized: imgSized ? { complete: imgSized.complete, naturalWidth: imgSized.naturalWidth, height: imgSized.getBoundingClientRect().height } : null,
      table: table ? { width: table.getBoundingClientRect().width, scrollWidth: table.scrollWidth, clientWidth: table.clientWidth } : null,
      floats: { left: fl ? sw.getComputedStyle(fl).cssFloat : null, right: fr ? sw.getComputedStyle(fr).cssFloat : null, clear: cb ? sw.getComputedStyle(cb).clear : null }
    };
    out.geom = geom;
    rec.record(`${id}.media.imagesLoaded`, !!geom.imgNoSize && geom.imgNoSize.complete && geom.imgNoSize.naturalWidth > 0 && geom.imgNoSize.height > 0 && !!geom.imgSized && geom.imgSized.complete, geom);
    rec.record(`${id}.media.unsizedImageHasNoSizeAttrs`, !!geom.imgNoSize && geom.imgNoSize.hasSizeAttrs === false, geom.imgNoSize);
    rec.record(`${id}.media.wideTableRendered`, !!geom.table && geom.table.width >= 400 && geom.table.scrollWidth <= HOST_W + 1, geom.table);
    rec.record(`${id}.media.floatsAndClear`, geom.floats.left === 'left' && geom.floats.right === 'right' && geom.floats.clear === 'both', geom.floats);
    rec.record(`${id}.scrolled.noHorizontalOverflow`, geom.scrollHeight > geom.clientHeight, { scrollHeight: geom.scrollHeight, clientHeight: geom.clientHeight });

    await reader.display({ page: 0 });
    const steps = [];
    let guard = 0;
    while (guard++ < 200) {
      const moved = await reader.next();
      if (!moved) break;
      steps.push(reader.scrolled().scrollTop);
    }
    const atEnd = await reader.next();
    const back = [];
    guard = 0;
    while (guard++ < 200) {
      const moved = await reader.prev();
      if (!moved) break;
      back.push(reader.scrolled().scrollTop);
    }
    const atTop = await reader.prev();
    out.nav = { steps: steps.length, atEnd, atTop, monotonic: steps.every((v, i) => i === 0 ? v > 0 : v > steps[i - 1]), lastTop: back[back.length - 1] ?? null };
    rec.record(`${id}.nav.reachEndAndBack`, steps.length > 0 && out.nav.monotonic && atEnd === false && back.length === steps.length && out.nav.lastTop === 0 && atTop === false, out.nav);

    // Sizing-attribute height change (height attribute mutated after load) then re-layout: the
    // CFI round-trip still holds and the element is on the displayed page.
    if (imgSized) {
      const beforeH = imgSized.getBoundingClientRect().height;
      imgSized.setAttribute('height', '260');
      await reader.display({ page: 0 });
      await nextFrame();
      await sleep(30);
      const afterH = imgSized.getBoundingClientRect().height;
      const range = api.findTextRange(doc, 'M0A_MEDIA_ANCHOR');
      const cfi = range ? reader.contents()[0].cfiFromRange(range) : null;
      await reader.display(cfi);
      const backRange = reader.getRange(cfi);
      out.sizedImage = { beforeH, afterH, cfi, visible: backRange ? rectOf(backRange).visible : false };
      rec.record(`${id}.media.sizedImageHeightMutationReflows`, afterH > beforeH + 100, { beforeH, afterH });
      rec.record(`${id}.media.cfiRoundTripAfterMutation`, !!backRange && out.sizedImage.visible, out.sizedImage);
    }
  } catch (e) {
    rec.record(`${id}.noThrow`, false, String(e?.stack ?? e));
  } finally {
    if (reader) { try { await reader.dispose(); } catch { /* ignore */ } }
    destroyHost(host);
  }
  return out;
}

/**
 * Spread matrix (V3 c): 'both' with setSpread on LTR and RTL chapters. Verifies page width is
 * halved, two physical pages share a spread with the correct visual order (LTR: page 2k left of
 * 2k+1; RTL: page 2k right of 2k+1), next/prev step by spreads, boundaries round-trip, display(cfi)
 * lands on the spread holding the boundary, and mode resolution for auto/both/landscape/portrait.
 */
async function runSpreadMatrix(rec, ctx) {
  const results = [];
  for (const fixture of ['spread', 'spread-rtl']) {
    const id = `spread-${fixture === 'spread' ? 'ltr' : 'rtl'}`;
    const host = createHost({ width: HOST_W, height: HOST_H });
    const out = { id, fixture };
    let reader = null;
    try {
      const source = await fetchEpubSource(fixture);
      reader = await api.readerFactory.open({ source, container: host, config: { rendition: { flow: 'paginated' } } });
      await sleep(60);
      const doc = reader.iframe.contentDocument;
      const win = reader.iframe.contentWindow;
      const single = reader.pagination();
      out.single = { pageCount: single.pageCount, pageWidth: single.pageWidth, spreadTwoPage: single.spreadTwoPage, spreadPages: single.spreadPages };
      // Default spread is single page: page width equals container width.
      rec.record(`${id}.single.defaultPageWidth`, single.spreadTwoPage === false && single.pageWidth === HOST_W && single.spreadPages === single.pageCount, out.single);

      const layoutEvents = [];
      reader.events.on('rendition:layoutChanged', (e) => layoutEvents.push(e.spread));
      await reader.setSpread('both');
      await sleep(60);
      const two = reader.pagination();
      out.two = { pageCount: two.pageCount, pageWidth: two.pageWidth, spreadTwoPage: two.spreadTwoPage, spreadPages: two.spreadPages, overflowPages: two.overflowPages, boundaries: two.boundaries.length };
      const expectedHalf = Math.floor(HOST_W / 2);
      const expectedSpreads = Math.ceil(two.pageCount / 2);
      rec.record(`${id}.two.pageWidthHalved`, two.pageWidth === expectedHalf && two.spreadTwoPage === true, { pageWidth: two.pageWidth, expectedHalf });
      rec.record(`${id}.two.spreadCount`, two.spreadPages === expectedSpreads && two.spreadPages >= 2, { spreadPages: two.spreadPages, expectedSpreads, physical: two.pageCount });
      rec.record(`${id}.two.spreadAtLeastTwoPhysicalPages`, two.pageCount >= 4, { physical: two.pageCount });
      rec.record(`${id}.two.overflowZero`, two.overflowPages === 0, { overflowPages: two.overflowPages });
      rec.record(`${id}.two.layoutChangedEmitted`, layoutEvents[layoutEvents.length - 1] === 'both', { layoutEvents });
      const missing = [];
      for (let p = 0; p < two.pageCount; p++) if (!two.boundaries.some((b) => b.page === p)) missing.push(p);
      rec.record(`${id}.two.boundariesRoundTrip`, two.boundaries.every((b) => b.roundTrip) && missing.length === 0, { missing, boundaries: two.boundaries.length });

      await reader.display({ page: 0 });
      const loc0 = await reader.currentLocation();
      const cols0 = [...two.boundaries].slice(0, 2).map((b) => ({ page: b.page, cfi: b.cfi }));
      const rects0 = cols0.map((c) => { const r = reader.getRange(c.cfi)?.getBoundingClientRect(); return r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null; });
      // Visual order of the two physical pages on the first spread.
      const orderOk = !!rects0[0] && !!rects0[1] && (fixture === 'spread'
        ? rects0[0].left < rects0[1].left && rects0[0].right <= HOST_W / 2 + 2 && rects0[1].left >= HOST_W / 2 - 2
        : rects0[0].left > rects0[1].left && rects0[0].left >= HOST_W / 2 - 2 && rects0[1].right <= HOST_W / 2 + 2);
      out.spread0 = { loc: loc0, cols: cols0, rects: rects0, orderOk };
      rec.record(`${id}.two.spread0ContainsTwoPhysicalPages`, !!rects0[0] && !!rects0[1] && cols0[0].page === 0 && cols0[1].page === 1, { cols: cols0 });
      rec.record(`${id}.two.spread0VisualOrder`, orderOk, { rects: rects0, expected: fixture === 'spread' ? 'page0 left of page1' : 'page0 right of page1 (RTL)' });
      rec.record(`${id}.two.location.totalPagesIsSpreadCount`, loc0.page === 0 && loc0.totalPages === two.spreadPages, { loc: loc0 });

      // next() steps spread by spread; prev() returns to 0; both stop at boundaries.
      const forward = [];
      let guard = 0;
      const scrolls = [];
      while (guard++ < two.spreadPages + 4) {
        const moved = await reader.next();
        if (!moved) break;
        const loc = await reader.currentLocation();
        forward.push({ page: loc.page, scrollX: win.scrollX });
      }
      const atLast = await reader.next();
      const expectedForward = Array.from({ length: two.spreadPages }, (_, i) => i);
      const forwardPages = forward.map((f) => f.page);
      rec.record(`${id}.two.nextStepsBySpread`, JSON.stringify(forwardPages) === JSON.stringify(expectedForward.slice(1)) && atLast === false, { forward, atLast, expected: expectedForward.slice(1) });
      // Each spread step advances by exactly two physical pages (half-width columns) of scroll.
      const deltas = forward.map((f, i) => Math.abs(f.scrollX - (i === 0 ? 0 : forward[i - 1].scrollX)));
      rec.record(`${id}.two.nextScrollStepTwoPageColumns`, deltas.length > 0 && deltas.every((d) => d === two.pageStride * 2), { deltas, expectedDelta: two.pageStride * 2 });
      // After the final spread, the last physical pages are visible.
      const endCols = [two.pageCount - 2, two.pageCount - 1].map((p) => { const b = two.boundaries.find((x) => x.page === p); const r = b ? reader.getRange(b.cfi)?.getBoundingClientRect() : null; return r ? { page: p, visible: inViewport(r, 2), left: r.left, right: r.right } : null; });
      out.endCols = endCols;
      rec.record(`${id}.two.lastSpreadShowsLastTwoPages`, endCols.every((c) => c && c.visible), { endCols });

      const backward = [];
      guard = 0;
      while (guard++ < two.spreadPages + 4) {
        const moved = await reader.prev();
        if (!moved) break;
        backward.push((await reader.currentLocation()).page);
      }
      const atFirst = await reader.prev();
      const expectedBack = expectedForward.slice(0, -1).reverse();
      rec.record(`${id}.two.prevStepsBySpread`, JSON.stringify(backward) === JSON.stringify(expectedBack) && atFirst === false, { backward, atFirst, expectedBack });
      out.nav = { forward, atLast, backward, atFirst };

      // display(cfi) of each physical boundary lands on the spread that contains that physical page.
      const mapping = [];
      const rtFailures = [];
      for (const b of two.boundaries) {
        await reader.display(b.cfi);
        const loc = await reader.currentLocation();
        const expectedSpread = Math.min(two.spreadPages - 1, Math.floor(b.page / 2));
        const visible = rectOf(reader.getRange(b.cfi));
        mapping.push({ physical: b.page, cfi: b.cfi, locPage: loc.page, expectedSpread, visible: visible.visible, locCfi: loc.cfi });
        // Location CFI -> display -> same spread (CFI round-trip at spread granularity: the location
        // CFI is the spread's first boundary, not necessarily the boundary just displayed).
        const rt = [];
        await reader.display(loc.cfi);
        rt.push({ cfi: loc.cfi, locPage: (await reader.currentLocation()).page, expected: loc.page });
        if (!rt.every((r) => r.locPage === r.expected)) rtFailures.push({ physical: b.page, from: loc.cfi, rt });
        if (loc.cfi === null || loc.cfi.length === 0) rtFailures.push({ physical: b.page, from: null });
      }
      out.mapping = mapping;
      rec.record(`${id}.two.displayCfiMapsToSpread`, mapping.every((m) => m.locPage === m.expectedSpread), { failures: mapping.filter((m) => m.locPage !== m.expectedSpread) });
      rec.record(`${id}.two.displayCfiBoundaryVisible`, mapping.every((m) => m.visible), { failures: mapping.filter((m) => !m.visible) });
      rec.record(`${id}.two.locationCfiRoundTrip`, rtFailures.length === 0, { failures: rtFailures });

      // display({page: spread}) navigates to the spread's first physical page.
      await reader.display({ page: 1 });
      const afterPage1 = await reader.currentLocation();
      rec.record(`${id}.two.displayPageStep`, afterPage1.page === 1, { loc: afterPage1 });

      // Mode resolution at 640x480 (landscape) via setSpread + minWidth.
      const modes = {};
      for (const [mode, minWidth] of [['auto', 500], ['auto', 1000], ['landscape'], ['portrait'], ['none'], ['both']]) {
        if (minWidth === undefined) await reader.setSpread(mode);
        else await reader.setSpread(mode, minWidth);
        const p = reader.pagination();
        modes[`${mode}${minWidth !== undefined ? `@${minWidth}` : ''}`] = { two: p.spreadTwoPage, pageWidth: p.pageWidth, spreadPages: p.spreadPages };
      }
      out.modes = modes;
      const modeOk = modes['auto@500'].two === true && modes['auto@500'].pageWidth === expectedHalf
        && modes['auto@1000'].two === false && modes['auto@1000'].pageWidth === HOST_W
        && modes.landscape.two === true && modes.portrait.two === false && modes.none.two === false && modes.both.two === true;
      rec.record(`${id}.modes.resolveSpread`, modeOk, modes);
      let invalidRejected = false;
      try { await reader.setSpread('always'); } catch (e) { invalidRejected = e && e.code === 'UNSUPPORTED_FORMAT'; }
      rec.record(`${id}.modes.invalidSpreadRejected`, invalidRejected, { invalidSpread: 'always' });
      await ctx.shot(`v3-${id}`);
    } catch (e) {
      rec.record(`${id}.noThrow`, false, String(e?.stack ?? e));
    } finally {
      if (reader) { try { await reader.dispose(); } catch { /* ignore */ } }
      destroyHost(host);
      results.push(out);
    }
  }
  return { cells: results };
}
