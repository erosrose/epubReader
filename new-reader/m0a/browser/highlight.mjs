/**
 * V5 highlight / annotation:
 *  - A/B overlapping ranges on highlight.epub.
 *  - Backend: CSS Custom Highlight API when supported, otherwise Range overlay (truthfully
 *    recorded; no DOM wrapping in either path).
 *  - Remove A -> B still hit; theme/font/flow/reflow changes keep digest + CFI unchanged and
 *    highlights hit.
 *  - Reader annotation controller (add/remove/hitTest) on a fresh reader in a second phase.
 */
import * as api from '/dist/index.js';
import { createHost, destroyHost, fetchEpubSource, makeRecorder, sleep } from './harness.mjs';

const ANCHOR = 'M0A_HL_ANCHOR';
// #hl1 text: 高亮重叠测试文本用于验证不修改正文 DOM 节点数与文本内容。M0A_HL_ANCHOR
// Partial overlap on purpose: A = chars [0,8) 高亮重叠测试文本, B = chars [4,12) 测试文本用于验证.
const OVERLAP_A = '高亮重叠测试文本';
const OVERLAP_B = '测试文本用于验证';
const A_START = 0;
const A_END = 8;
const B_START = 4;
const B_END = 12;

function rangeIn(doc, selector, start, end) {
  const node = doc.querySelector(selector)?.firstChild;
  if (!node || node.nodeType !== 3) return null;
  const range = doc.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  return range;
}

function rangeOf(doc, needle, occurrence = 0) {
  const walker = doc.createTreeWalker(doc.body ?? doc.documentElement, 4);
  let seen = 0;
  let node = walker.nextNode();
  while (node) {
    const text = node.data ?? '';
    let from = 0;
    for (;;) {
      const idx = text.indexOf(needle, from);
      if (idx < 0) break;
      if (seen === occurrence) {
        const range = doc.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + needle.length);
        return range;
      }
      seen++;
      from = idx + 1;
    }
    node = walker.nextNode();
  }
  return null;
}

function centerOf(range) {
  const rects = range.getClientRects();
  const r = rects.length > 0 ? rects[0] : range.getBoundingClientRect();
  return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }, rectCount: rects.length };
}

function rangeCfi(content, range) {
  const cfiFromRange = content?.cfiFromRange;
  if (typeof cfiFromRange !== 'function') return null;
  return cfiFromRange(range);
}

export async function run(ctx) {
  const rec = makeRecorder('v5');
  const host = createHost({ width: 640, height: 480 });
  let reader = null;
  try {
    const source = await fetchEpubSource('highlight');
    reader = await api.readerFactory.open({ source, container: host, config: { rendition: { flow: 'paginated' } } });
    await sleep(60);

    const iframe = reader.iframe;
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const content = reader.contents()[0];

    const cssSupported = api.supportsCssHighlights(win);
    const capability = {
      cssHighlightsSupported: cssSupported,
      hasHighlightCtor: typeof win.Highlight === 'function',
      hasCssHighlightsRegistry: !!(win.CSS && win.CSS.highlights),
      userAgent: navigator.userAgent
    };
    rec.record('capability.recorded', true, capability);

    const text = doc.body.textContent ?? '';
    rec.record('fixture.hl1Present', text.includes(ANCHOR) && text.includes(OVERLAP_A), { length: text.length });

    const rangeA = rangeIn(doc, '#hl1', A_START, A_END);
    const rangeB = rangeIn(doc, '#hl1', B_START, B_END);
    rec.record('ranges.overlapExists', !!rangeA && !!rangeB && rangeA.startContainer === rangeB.startContainer && rangeA.endOffset > rangeB.startOffset && rangeA.startOffset < rangeB.endOffset, { a: rangeA ? [rangeA.startOffset, rangeA.endOffset] : null, b: rangeB ? [rangeB.startOffset, rangeB.endOffset] : null });

    const digestBefore = api.digestDocument(doc);
    const cfiABefore = rangeCfi(content, rangeA);
    const cfiBBefore = rangeCfi(content, rangeB);
    rec.record('cfi.extracted', typeof cfiABefore === 'string' && cfiABefore.length > 0 && typeof cfiBBefore === 'string' && cfiBBefore.length > 0, { cfiA: cfiABefore, cfiB: cfiBBefore });
    const elementCountBefore = doc.querySelectorAll('*').length;

    const phases = [];

    /** Hit-test helper over the active backend. */
    const activeEntries = () => {
      if (cssSupported) {
        return [
          { id: 'A', ranges: [rangeA] },
          { id: 'B', ranges: [rangeB] }
        ];
      }
      return [
        { id: 'A', ranges: [rangeA] },
        { id: 'B', ranges: [rangeB] }
      ];
    };
    const hitAt = (point) => api.hitTest(point, activeEntries());

    // ---- CSS Custom Highlight path (only when engine supports it) ----
    const cssPath = { supported: cssSupported, steps: [] };
    if (cssSupported) {
      const okA = api.setCssHighlight(doc, 'm0a-A', [rangeA], 'background-color: rgba(255, 214, 0, 0.45); color: inherit;');
      const okB = api.setCssHighlight(doc, 'm0a-B', [rangeB], 'background-color: rgba(0, 160, 255, 0.45); color: inherit;');
      const hasAB = api.hasCssHighlight(doc, 'm0a-A') && api.hasCssHighlight(doc, 'm0a-B') && win.CSS.highlights.has('m0a-A') && win.CSS.highlights.has('m0a-B');
      const styleCount = doc.querySelectorAll('style[data-m0a-highlight]').length;
      cssPath.steps.push({ step: 'setA+B', okA, okB, hasAB, styleCount });
      rec.record('css.setBoth', okA && okB && hasAB && styleCount === 2, { okA, okB, hasAB, styleCount });

      // Hit inside overlap -> smallest-area or later-registered; both A and B should contain the overlap point.
      const overlapPoint = centerOfOverlap(doc, rangeA, rangeB);
      const hitOverlapAB = hitAt(api.contentPoint(content.sectionIndex ?? 'spine-0', content.href ?? 'chapter.xhtml', overlapPoint.x, overlapPoint.y));
      cssPath.steps.push({ step: 'hitTest.both', point: overlapPoint, hit: hitOverlapAB });
      rec.record('css.hitTest.bothOverlapHitsOne', hitOverlapAB === 'A' || hitOverlapAB === 'B', { hit: hitOverlapAB, point: overlapPoint });

      // Remove A -> B still hit.
      api.removeCssHighlight(doc, 'm0a-A');
      const hasAB2 = api.hasCssHighlight(doc, 'm0a-A') === false && api.hasCssHighlight(doc, 'm0a-B') === true;
      const hitOnlyB = hitAt(api.contentPoint(content.sectionIndex ?? 'spine-0', content.href ?? 'chapter.xhtml', overlapPoint.x, overlapPoint.y));
      // After removal, activeEntries should reflect only B (hitTest on activeEntries still lists A; call explicit B-only).
      const hitAfterRemove = api.hitTest(api.contentPoint(content.sectionIndex ?? 'spine-0', content.href ?? 'chapter.xhtml', overlapPoint.x, overlapPoint.y), [{ id: 'B', ranges: [rangeB] }]);
      cssPath.steps.push({ step: 'removeA', hasAB2, hitAfterRemove, hitOnlyB });
      rec.record('css.removeA_keepsB', hasAB2 && hitAfterRemove === 'B', { hasAB2, hitAfterRemove, point: overlapPoint });
      // Re-add A for later checks.
      api.setCssHighlight(doc, 'm0a-A', [rangeA], 'background-color: rgba(255, 214, 0, 0.45); color: inherit;');
    }

    // ---- Overlay path (always exercised; primary when CSS.highlights unsupported) ----
    const overlay = new api.OverlayRenderer(document, iframe);
    let overlayResult = null;
    try {
      overlay.setEntries([
        { id: 'A', color: 'rgba(255, 214, 0, 0.35)', ranges: [rangeA] },
        { id: 'B', color: 'rgba(0, 160, 255, 0.35)', ranges: [rangeB] }
      ]);
      const countBoth = overlay.elementCount();
      const rectsBoth = overlay.rects().length;
      overlay.setEntries([{ id: 'B', color: 'rgba(0, 160, 255, 0.35)', ranges: [rangeB] }]);
      const countOnlyB = overlay.elementCount();
      const rectsOnlyB = overlay.rects().length;
      // No DOM mutation from overlay rendering.
      const digestAfterOverlay = api.digestDocument(doc);
      overlayResult = { countBoth, rectsBoth, countOnlyB, rectsOnlyB, sameDigest: api.sameDigest(digestBefore, digestAfterOverlay) };
      rec.record('overlay.rendersAB', countBoth > 0 && rectsBoth > 0, overlayResult);
      rec.record('overlay.removeA_keepsB', countOnlyB > 0 && rectsOnlyB > 0 && countOnlyB <= countBoth, overlayResult);
      rec.record('overlay.noDomMutation', overlayResult.sameDigest, { digest: digestAfterOverlay });
      overlay.clear();
    } finally {
      overlay.destroy();
    }

    // ---- Both A and B hit at their own centers; overlap resolves deterministically ----
    // Use real element rects (not Range.getClientRects, which includes per-glyph sub-rects in
    // some engines): A-only point left of B's element start; B-only point right of A's end.
    const elA = rangeA.startContainer.parentElement;
    const elB = rangeB.startContainer.parentElement;
    const centerAOnly = onlyA(doc, rangeA, rangeB);
    const centerBOnly = onlyB(doc, rangeA, rangeB);
    const centerBothPoint = centerOfOverlap(doc, rangeA, rangeB);
    const hitAOnly = hitAt(api.contentPoint(content.sectionIndex ?? 'spine-0', content.href ?? 'chapter.xhtml', centerAOnly.x, centerAOnly.y));
    const hitBOnly = hitAt(api.contentPoint(content.sectionIndex ?? 'spine-0', content.href ?? 'chapter.xhtml', centerBOnly.x, centerBOnly.y));
    const hitBoth = hitAt(api.contentPoint(content.sectionIndex ?? 'spine-0', content.href ?? 'chapter.xhtml', centerBothPoint.x, centerBothPoint.y));
    rec.record('hitTest.aOnlyHitsA', hitAOnly === 'A', { hit: hitAOnly, point: centerAOnly });
    rec.record('hitTest.bOnlyHitsB', hitBOnly === 'B', { hit: hitBOnly, point: centerBOnly });
    rec.record('hitTest.overlapHitsEither', hitBoth === 'A' || hitBoth === 'B', { hit: hitBoth, point: centerBothPoint });

    // ---- Theme / font / flow / reflow transitions ----
    const transitions = [
      ['themes.select(sepia)', () => reader.themes.select('sepia')],
      ['themes.setFontSize(20)', () => reader.themes.setFontSize(20)],
      ['setFlow(scrolled)', () => reader.setFlow('scrolled')],
      ['setFlow(paginated)', () => reader.setFlow('paginated')],
      ['themes.select(default)', () => reader.themes.select('default')],
      ['themes.setFontSize(16)', () => reader.themes.setFontSize(16)]
    ];
    const transitionResults = [];
    for (const [name, fn] of transitions) {
      await fn();
      await sleep(20);
      const d = api.digestDocument(doc);
      const same = api.sameDigest(digestBefore, d);
      // Re-create ranges from the live DOM text to validate after reflow.
      const liveRangeA = rangeIn(doc, '#hl1', A_START, A_END);
      const liveRangeB = rangeIn(doc, '#hl1', B_START, B_END);
      const cfiA = rangeCfi(content, liveRangeA);
      const cfiB = rangeCfi(content, liveRangeB);
      const p = centerOfOverlap(doc, liveRangeA, liveRangeB);
      const hit = api.hitTest(api.contentPoint(content.sectionIndex ?? 'spine-0', content.href ?? 'chapter.xhtml', p.x, p.y), [
        { id: 'A', ranges: [liveRangeA] },
        { id: 'B', ranges: [liveRangeB] }
      ]);
      transitionResults.push({ step: name, sameDigest: same, cfiA: cfiA === cfiABefore, cfiB: cfiB === cfiBBefore, hit, cfiABefore, cfiAValue: cfiA, cfiBValue: cfiB, point: p, rectA: liveRangeA?.getBoundingClientRect().toJSON?.() ?? null, rectB: liveRangeB?.getBoundingClientRect().toJSON?.() ?? null });
      rec.record(`reflow.${name}.digestUnchanged`, same, { nodeCount: d.nodeCount, textNodeCount: d.textNodeCount, textHash: d.textHash, structureHash: d.structureHash });
      rec.record(`reflow.${name}.cfiUnchanged`, cfiA === cfiABefore && cfiB === cfiBBefore, { cfiA, cfiB, cfiABefore, cfiBBefore });
      rec.record(`reflow.${name}.hitStillWorks`, hit === 'A' || hit === 'B', { hit, point: p });
    }
    const elementCountAfter = doc.querySelectorAll('*').length;
    rec.record('dom.noElementAdded', elementCountAfter === elementCountBefore, { before: elementCountBefore, after: elementCountAfter });

    await ctx.shot('v5-highlight');

    // ---- Reader annotation controller phase (fresh reader to avoid registry interaction) ----
    if (cssSupported) api.clearCssHighlights(doc);
    await reader.dispose();
    reader = null;
    destroyHost(host);

    const host2 = createHost({ width: 640, height: 480 });
    let reader2 = null;
    let annotationResult = null;
    try {
      const source2 = await fetchEpubSource('highlight');
      reader2 = await api.readerFactory.open({ source: source2, container: host2, config: { rendition: { flow: 'paginated' } } });
      await sleep(60);
      const doc2 = reader2.iframe.contentDocument;
      const c2 = reader2.contents()[0];
      const a2 = rangeIn(doc2, '#hl1', A_START, A_END);
      const b2 = rangeIn(doc2, '#hl1', B_START, B_END);
      const digest2 = api.digestDocument(doc2);
      const sectionIndex = c2.sectionIndex ?? 'spine-0';
      const href = c2.href ?? 'chapter.xhtml';

      const annA = await reader2.annotations.add({ id: 'ann-A', ranges: [a2], color: 'rgba(255, 214, 0, 0.45)', sectionIndex, href });
      const annB = await reader2.annotations.add({ id: 'ann-B', ranges: [b2], color: 'rgba(0, 160, 255, 0.45)', sectionIndex, href });
      const listBoth = reader2.annotations.list().map((x) => x.id).sort();
      const backdrop = doc2.createElement('div'); // placeholder for potential overlay
      const overlayLayerCount = document.querySelectorAll('[data-m0a-overlay]').length;

      const overlap2 = centerOfOverlap(doc2, a2, b2);
      const aOnly2 = onlyA(doc2, a2, b2);
      const bOnly2 = onlyB(doc2, a2, b2);
      const hitA2 = reader2.annotations.hitTest(api.contentPoint(sectionIndex, href, aOnly2.x, aOnly2.y));
      const hitB2 = reader2.annotations.hitTest(api.contentPoint(sectionIndex, href, bOnly2.x, bOnly2.y));
      const hitOverlap2 = reader2.annotations.hitTest(api.contentPoint(sectionIndex, href, overlap2.x, overlap2.y));
      const renderer = reader2.annotations.renderer;

      // CSS registry state if supported.
      const registryHas = cssSupported ? { a: api.hasCssHighlight(doc2, 'm0a-ann-A'), b: api.hasCssHighlight(doc2, 'm0a-ann-B') } : null;

      await reader2.annotations.remove('ann-A');
      const listAfterRemoveA = reader2.annotations.list().map((x) => x.id);
      const hitAfterRemoveA = reader2.annotations.hitTest(api.contentPoint(sectionIndex, href, overlap2.x, overlap2.y));
      const hitAOnlyAfterRemoveA = reader2.annotations.hitTest(api.contentPoint(sectionIndex, href, aOnly2.x, aOnly2.y));
      const registryAfterRemoveA = cssSupported ? { a: api.hasCssHighlight(doc2, 'm0a-ann-A'), b: api.hasCssHighlight(doc2, 'm0a-ann-B') } : null;
      const overlayElementsAfterRemoveA = overlayLayerCount > 0 ? document.querySelectorAll('[data-m0a-overlay] > div').length : 0;
      const overlayIdsAfterRemoveA = [...document.querySelectorAll('[data-m0a-overlay] > div')].map((d) => d.getAttribute('data-m0a-overlay-id'));
      annotationResult = {
        renderer,
        cssSupported,
        ids: { annA: annA.id, annB: annB.id },
        listBoth,
        registryHas,
        backdropRemoved: true,
        overlayLayerCount,
        overlayElementsAfterRemoveA,
        overlayIdsAfterRemoveA,
        hits: { aOnly: hitA2?.id ?? null, bOnly: hitB2?.id ?? null, overlap: hitOverlap2?.id ?? null },
        afterRemoveA: { list: listAfterRemoveA, hitOverlap: hitAfterRemoveA?.id ?? null, hitAOnly: hitAOnlyAfterRemoveA?.id ?? null, registry: registryAfterRemoveA, overlayIds: overlayIdsAfterRemoveA },
        digestSame: api.sameDigest(digest2, api.digestDocument(doc2))
      };
      rec.record('annotations.addedBoth', listBoth.length === 2 && listBoth.includes('ann-A') && listBoth.includes('ann-B'), annotationResult);
      rec.record('annotations.hitOwnRanges', hitA2?.id === 'ann-A' && hitB2?.id === 'ann-B' && (hitOverlap2?.id === 'ann-A' || hitOverlap2?.id === 'ann-B'), annotationResult.hits);
      const removedFromRegistry = !cssSupported || (registryAfterRemoveA.a === false && registryAfterRemoveA.b === true);
      const removedFromOverlay = cssSupported || (overlayIdsAfterRemoveA.length > 0 && overlayIdsAfterRemoveA.every((id) => id === 'ann-B'));
      rec.record('annotations.removeA_keepsB', listAfterRemoveA.length === 1 && listAfterRemoveA[0] === 'ann-B' && hitAfterRemoveA?.id === 'ann-B' && hitAOnlyAfterRemoveA === null && removedFromRegistry && removedFromOverlay, annotationResult.afterRemoveA);
      rec.record('annotations.noDomMutation', annotationResult.digestSame, { renderer });
      await ctx.shot('v5-annotations');
    } finally {
      if (reader2) { try { await reader2.dispose(); } catch { /* ignore */ } }
      destroyHost(host2);
    }

    // ---- Overlay fallback end-to-end (M0a-only test hook disables CSS Custom Highlight) ----
    const overlayFallback = await runOverlayFallbackPhase(rec, ctx, cssSupported);

    const failed = rec.failed();
    return {
      suite: 'v5',
      checks: rec.checks,
      passed: rec.checks.length - failed,
      failed,
      capability,
      cssPath,
      overlay: overlayResult,
      transitions: transitionResults,
      annotations: annotationResult,
      overlayFallback
    };
  } finally {
    if (reader) { try { await reader.dispose(); } catch { /* ignore */ } }
    destroyHost(host);
  }
}

/** Point inside both ranges: use the full bounding box of the overlapping text via the
 *  element rects of the shared text node (Range.getClientRects can return per-glyph rects). */
function centerOfOverlap(doc, a, b) {
  const host = a.startContainer.parentElement;
  const hostRect = host.getBoundingClientRect();
  // Overlap of two ranges in the same text node: [max(starts), min(ends)).
  const start = Math.max(a.startOffset, b.startOffset);
  const end = Math.min(a.endOffset, b.endOffset);
  const range = doc.createRange();
  range.setStart(a.startContainer, start);
  range.setEnd(a.startContainer, end);
  const rects = range.getClientRects();
  const r = rects.length > 0 ? rects[0] : range.getBoundingClientRect();
  return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, hostRect: { left: hostRect.left, top: hostRect.top, right: hostRect.right, bottom: hostRect.bottom } };
}

function onlyA(doc, a, b) {
  // A-only region: [a.start, b.start) if A starts earlier.
  const start = a.startOffset;
  const end = b.startOffset > a.startOffset ? b.startOffset : a.startOffset;
  if (end > start) {
    const r = doc.createRange();
    r.setStart(a.startContainer, start);
    r.setEnd(a.startContainer, end);
    const rects = r.getClientRects();
    const rc = rects.length > 0 ? rects[0] : r.getBoundingClientRect();
    return { x: (rc.left + rc.right) / 2, y: (rc.top + rc.bottom) / 2 };
  }
  const rect = a.startContainer.parentElement.getBoundingClientRect();
  return { x: rect.left + 1, y: (rect.top + rect.bottom) / 2 };
}

function onlyB(doc, a, b) {
  // B-only region: [a.end, b.end) if B extends beyond A.
  const start = a.endOffset;
  const end = b.endOffset;
  if (end > start) {
    const r = doc.createRange();
    r.setStart(b.startContainer, start);
    r.setEnd(b.startContainer, end);
    const rects = r.getClientRects();
    const rc = rects.length > 0 ? rects[0] : r.getBoundingClientRect();
    return { x: (rc.left + rc.right) / 2, y: (rc.top + rc.bottom) / 2 };
  }
  const rect = b.startContainer.parentElement.getBoundingClientRect();
  return { x: rect.right - 1, y: (rect.top + rect.bottom) / 2 };
}


/**
 * V5 round 4: overlay fallback end-to-end. Uses the M0a-only non-public test hook
 * (window.__m0aDisableCssHighlights = true on the host before opening the reader) so that
 * annotations are rendered through the host-side OverlayRenderer even in engines that support
 * CSS Custom Highlight. Asserts: renderer === 'overlay'; no CSS highlight registry entries or
 * style elements are created; overlapping A/B annotations paint host overlay divs that track
 * the text rects; hitTest hits A-only/B-only/overlap; remove A keeps B hitting; theme + fontSize
 * + flow reflow keeps the overlay hit-testing on the live text rects; body DOM node count and
 * CFI are unchanged throughout.
 */
async function runOverlayFallbackPhase(rec, ctx, cssSupportedEngine) {
  const host = createHost({ width: 640, height: 480 });
  let reader = null;
  const out = { cssSupportedEngine, hook: 'window.__m0aDisableCssHighlights' };
  try {
    // Install the M0a-only test hook on the host before opening the reader.
    window.__m0aDisableCssHighlights = true;
    const source = await fetchEpubSource('highlight');
    reader = await api.readerFactory.open({ source, container: host, config: { rendition: { flow: 'paginated' } } });
    await sleep(80);
    const iframe = reader.iframe;
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    const content = reader.contents()[0];
    const sectionIndex = content.sectionIndex ?? 'spine-0';
    const href = content.href ?? 'chapter.xhtml';
    const renderer = reader.annotations.renderer;
    out.renderer = renderer;
    rec.record('overlayFallback.rendererIsOverlay', renderer === 'overlay', { renderer, cssSupportedEngine });

    const digestBefore = api.digestDocument(doc);
    const bodyNodesBefore = doc.body.querySelectorAll('*').length;
    const textNodesBefore = (() => { const w = doc.createTreeWalker(doc.body, 4); let n = 0; while (w.nextNode()) n++; return n; })();
    const cfiABefore = rangeCfi(content, rangeIn(doc, '#hl1', A_START, A_END));
    const cfiBBefore = rangeCfi(content, rangeIn(doc, '#hl1', B_START, B_END));

    const rangeA = rangeIn(doc, '#hl1', A_START, A_END);
    const rangeB = rangeIn(doc, '#hl1', B_START, B_END);
    const annA = await reader.annotations.add({ id: 'ov-A', ranges: [rangeA], color: 'rgba(255, 214, 0, 0.45)', sectionIndex, href });
    const annB = await reader.annotations.add({ id: 'ov-B', ranges: [rangeB], color: 'rgba(0, 160, 255, 0.45)', sectionIndex, href });
    const listAB = reader.annotations.list().map((x) => x.id).sort();
    out.listAB = listAB;

    const overlayLayerCount = document.querySelectorAll('[data-m0a-overlay]').length;
    const overlayDivs = [...document.querySelectorAll('[data-m0a-overlay] > div')].map((d) => ({
      id: d.getAttribute('data-m0a-overlay-id'),
      left: parseFloat(d.style.left), top: parseFloat(d.style.top), width: parseFloat(d.style.width), height: parseFloat(d.style.height)
    }));
    const overlayIdsAB = [...new Set(overlayDivs.map((d) => d.id))];
    out.overlayLayerCount = overlayLayerCount;
    out.overlayDivsAB = overlayDivs.length;
    out.overlayIdsAB = overlayIdsAB;
    // No CSS Custom Highlight registrations or style elements must exist in the CSS path.
    const registryAB = win.CSS && win.CSS.highlights ? [...win.CSS.highlights.keys()] : null;
    const cssStyleCount = doc.querySelectorAll('style[data-m0a-highlight]').length;
    out.registryAB = registryAB;
    out.cssStyleCount = cssStyleCount;
    rec.record('overlayFallback.addedBoth', listAB.length === 2 && listAB.includes('ov-A') && listAB.includes('ov-B'), { listAB, annA: !!annA, annB: !!annB });
    rec.record('overlayFallback.overlayRendered', overlayLayerCount === 1 && overlayIdsAB.length === 2 && overlayIdsAB.includes('ov-A') && overlayIdsAB.includes('ov-B'), { overlayLayerCount, overlayIdsAB, overlayDivs: overlayDivs.length });
    rec.record('overlayFallback.noCssHighlightUsed', (registryAB === null || registryAB.length === 0) && cssStyleCount === 0, { registryAB, cssStyleCount });

    // Overlay rects must cover the live text rects (content -> host transform).
    const transform = api.transformForIframe(iframe, window);
    const liveRectsOf = (sel, start, end) => {
      const r = rangeIn(doc, sel, start, end);
      return api.toHostRects(api.contentRectsFromRange(r), transform);
    };
    const hostA = liveRectsOf('#hl1', A_START, A_END);
    const hostB = liveRectsOf('#hl1', B_START, B_END);
    const coversLive = (live, divs) => live.length > 0 && live.every((r) => divs.some((d) => Math.abs(d.left - r.left) <= 2 && Math.abs(d.top - r.top) <= 2 && Math.abs(d.width - r.width) <= 2 && Math.abs(d.height - r.height) <= 2));
    const rectsCoverA = coversLive(hostA, overlayDivs.filter((d) => d.id === 'ov-A'));
    const rectsCoverB = coversLive(hostB, overlayDivs.filter((d) => d.id === 'ov-B'));
    out.rectsCover = { rectsCoverA, rectsCoverB, hostA: hostA.length, hostB: hostB.length };
    rec.record('overlayFallback.divsTrackTextRects', rectsCoverA && rectsCoverB, out.rectsCover);

    // Hit tests on live content points: A-only, B-only, overlap.
    const aOnly = onlyA(doc, rangeA, rangeB);
    const bOnly = onlyB(doc, rangeA, rangeB);
    const overlap = centerOfOverlap(doc, rangeA, rangeB);
    const hitA = reader.annotations.hitTest(api.contentPoint(sectionIndex, href, aOnly.x, aOnly.y));
    const hitB = reader.annotations.hitTest(api.contentPoint(sectionIndex, href, bOnly.x, bOnly.y));
    const hitO = reader.annotations.hitTest(api.contentPoint(sectionIndex, href, overlap.x, overlap.y));
    out.hitsAB = { aOnly: hitA?.id ?? null, bOnly: hitB?.id ?? null, overlap: hitO?.id ?? null };
    rec.record('overlayFallback.hitTestAB', hitA?.id === 'ov-A' && hitB?.id === 'ov-B' && (hitO?.id === 'ov-A' || hitO?.id === 'ov-B'), out.hitsAB);

    // Delete A -> B still hits, A-only no longer hits, overlay divs only hold ov-B.
    await reader.annotations.remove('ov-A');
    const divsAfterRemoveA = [...document.querySelectorAll('[data-m0a-overlay] > div')].map((d) => d.getAttribute('data-m0a-overlay-id'));
    const hitAOnlyAfter = reader.annotations.hitTest(api.contentPoint(sectionIndex, href, aOnly.x, aOnly.y));
    const hitBAfter = reader.annotations.hitTest(api.contentPoint(sectionIndex, href, bOnly.x, bOnly.y));
    const hitOAfter = reader.annotations.hitTest(api.contentPoint(sectionIndex, href, overlap.x, overlap.y));
    out.afterRemoveA = { divs: divsAfterRemoveA.length, ids: [...new Set(divsAfterRemoveA)], hitAOnly: hitAOnlyAfter?.id ?? null, hitBOnly: hitBAfter?.id ?? null, hitOverlap: hitOAfter?.id ?? null };
    rec.record('overlayFallback.removeA_keepsB', hitAOnlyAfter === null && hitBAfter?.id === 'ov-B' && hitOAfter?.id === 'ov-B' && divsAfterRemoveA.length > 0 && divsAfterRemoveA.every((id) => id === 'ov-B'), out.afterRemoveA);

    // Theme + fontSize reflow: digest/cfi unchanged, overlay still hits on live text rects.
    const reflowSteps = [
      ['themes.select(sepia)', () => reader.themes.select('sepia')],
      ['themes.setFontSize(20)', () => reader.themes.setFontSize(20)],
      ['themes.setFontSize(16)', () => reader.themes.setFontSize(16)]
    ];
    const reflowResults = [];
    for (const [name, fn] of reflowSteps) {
      await fn();
      await sleep(30);
      const d = api.digestDocument(doc);
      const liveRangeA = rangeIn(doc, '#hl1', A_START, A_END);
      const liveRangeB = rangeIn(doc, '#hl1', B_START, B_END);
      const p = centerOfOverlap(doc, liveRangeA, liveRangeB);
      const hit = reader.annotations.hitTest(api.contentPoint(sectionIndex, href, p.x, p.y));
      const divs = [...document.querySelectorAll('[data-m0a-overlay] > div')];
      const divsOk = divs.length > 0 && divs.every((d) => d.getAttribute('data-m0a-overlay-id') === 'ov-B');
      const cfiA = rangeCfi(content, liveRangeA);
      const cfiB = rangeCfi(content, liveRangeB);
      reflowResults.push({ step: name, digestSame: api.sameDigest(digestBefore, d), hit: hit?.id ?? null, overlayDivs: divs.length, divsOk, cfiA, cfiB });
      rec.record(`overlayFallback.reflow.${name}.digestUnchanged`, api.sameDigest(digestBefore, d), { nodeCount: d.nodeCount, textNodeCount: d.textNodeCount, textHash: d.textHash });
      rec.record(`overlayFallback.reflow.${name}.cfiUnchanged`, cfiA === cfiABefore && cfiB === cfiBBefore, { cfiA, cfiB, cfiABefore, cfiBBefore });
      rec.record(`overlayFallback.reflow.${name}.hitStillWorks`, hit?.id === 'ov-B' && divsOk, { hit: hit?.id ?? null, overlayDivs: divs.length });
    }
    // Flow round-trip: overlay re-renders on applyRendition (scrolled/paginated).
    await reader.setFlow('scrolled');
    await sleep(30);
    const midDivs = [...document.querySelectorAll('[data-m0a-overlay] > div')];
    await reader.setFlow('paginated');
    await sleep(30);
    const afterFlowDivs = [...document.querySelectorAll('[data-m0a-overlay] > div')];
    const liveA = rangeIn(doc, '#hl1', A_START, A_END);
    const liveB = rangeIn(doc, '#hl1', B_START, B_END);
    const bOnlyPoint = onlyB(doc, liveA, liveB);
    const hitAfterFlow = reader.annotations.hitTest(api.contentPoint(sectionIndex, href, bOnlyPoint.x, bOnlyPoint.y));
    out.flow = { midDivs: midDivs.length, afterFlowDivs: afterFlowDivs.length, hit: hitAfterFlow?.id ?? null };
    rec.record('overlayFallback.reflow.setFlowRoundTrip', midDivs.length > 0 && afterFlowDivs.length > 0 && hitAfterFlow?.id === 'ov-B', out.flow);
    out.dom = {
      bodyElementsBefore: bodyNodesBefore,
      bodyElementsAfter: doc.body.querySelectorAll('*').length,
      textNodesBefore,
      textNodesAfter: (() => { const w = doc.createTreeWalker(doc.body, 4); let n = 0; while (w.nextNode()) n++; return n; })(),
      digestSame: api.sameDigest(digestBefore, api.digestDocument(doc)),
      cfiABefore, cfiAAfter: rangeCfi(content, rangeIn(doc, '#hl1', A_START, A_END)),
      cfiBBefore, cfiBAfter: rangeCfi(content, rangeIn(doc, '#hl1', B_START, B_END))
    };
    rec.record('overlayFallback.noDomMutation', out.dom.digestSame && out.dom.bodyElementsAfter === out.dom.bodyElementsBefore && out.dom.textNodesAfter === out.dom.textNodesBefore, out.dom);
    rec.record('overlayFallback.cfiUnchanged', out.dom.cfiAAfter === cfiABefore && out.dom.cfiBAfter === cfiBBefore, out.dom);
    await ctx.shot('v5-overlay-fallback');
  } catch (e) {
    rec.record('overlayFallback.noThrow', false, String(e?.stack ?? e));
  } finally {
    try { delete window.__m0aDisableCssHighlights; } catch { /* ignore */ }
    if (reader) { try { await reader.dispose(); } catch { /* ignore */ } }
    destroyHost(host);
  }
  return out;
}
