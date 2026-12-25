/**
 * V7 SelectionContext + async selection action + navigation serialization (round 4).
 *
 * Covers the Expert re-review gaps:
 *  a) Selection invalidation (blank click / native clear / ctx.clear() / page turn / reflow / dispose):
 *     signal.aborted === true, isAlive() === false, range() === null, context === null, and the
 *     event order selection:clear -> reader selection:invalidated {id, reason} -> selection:change null
 *     -> selection:menu:close {reason} (when the menu was open).
 *  b) Async SelectionAction.run during invalidation: abort is visible in run's ctx.signal, later
 *     resolution does not touch state/menu; closeOnRun default true closes with 'action',
 *     closeOnRun:false keeps the menu open (and refreshes menu:open); throwing run emits
 *     selection:action:error and resolves.
 *  c) registerAction / duplicate id error / replace:true / handle.dispose() / unregisterAction /
 *     listActions; open()/isOpen/close()/setEnabled().
 *  d) Navigation serialization: next/next/display resolve in order after each own commit;
 *     dispose during queued navigation rejects with ReaderError(DISPOSED); post-dispose calls
 *     reject DISPOSED.
 */
import * as api from '/dist/index.js';
import { createHost, destroyHost, fetchEpubSource, makeRecorder, sleep } from './harness.mjs';

const HOST_W = 640;
const HOST_H = 480;

function findSelectableNode(doc, minLen = 12) {
  const w = doc.createTreeWalker(doc.body ?? doc.documentElement, 4);
  let n = w.nextNode();
  while (n) {
    if ((n.data ?? '').replace(/\s+/g, ' ').trim().length >= minLen) return n;
    n = w.nextNode();
  }
  return null;
}

/** Select text in the content document; backward uses setBaseAndExtent (anchor=end, focus=start). */
function selectIn(win, doc, { start = 1, end = 7, backward = false } = {}) {
  const node = findSelectableNode(doc);
  if (!node) return null;
  const sel = win.getSelection();
  sel.removeAllRanges();
  if (backward && typeof sel.setBaseAndExtent === 'function') {
    sel.setBaseAndExtent(node, end, node, start);
  } else {
    const r = doc.createRange();
    r.setStart(node, start);
    r.setEnd(node, end);
    sel.addRange(r);
  }
  return { node, text: node.data.slice(start, end) };
}

async function waitFor(fn, timeout = 2000, step = 16) {
  const t0 = performance.now();
  for (;;) {
    let v = null;
    try { v = fn(); } catch { v = null; }
    if (v) return v;
    if (performance.now() - t0 > timeout) return null;
    await sleep(step);
  }
}

function recorderFor(reader) {
  const events = [];
  const attach = (bus, name) => bus.on(name, (payload) => events.push({ name, payload }));
  attach(reader.events, 'selection:invalidated');
  attach(reader.events, 'rendition:displayed');
  attach(reader.selection.events, 'selection:change');
  attach(reader.selection.events, 'selection:clear');
  attach(reader.selection.events, 'selection:menu:open');
  attach(reader.selection.events, 'selection:menu:close');
  attach(reader.selection.events, 'selection:action:invoke');
  attach(reader.selection.events, 'selection:action:error');
  return events;
}

const namesOf = (evts) => evts.map((e) => e.name);
const firstOf = (evts, name) => evts.find((e) => e.name === name) ?? null;
const lastOf = (evts, name) => [...evts].reverse().find((e) => e.name === name) ?? null;

async function rejection(promise) {
  try {
    await promise;
    return { rejected: false, code: null, message: null };
  } catch (e) {
    return { rejected: true, code: e?.code ?? null, message: String(e?.message ?? e) };
  }
}

function syncThrow(fn) {
  try {
    const value = fn();
    return { threw: false, code: null, value: value === null ? null : 'value' };
  } catch (e) {
    return { threw: true, code: e?.code ?? null, message: String(e?.message ?? e) };
  }
}

async function openReader(host, fixture = 'reflow-en') {
  const source = await fetchEpubSource(fixture);
  return api.readerFactory.open({ source, container: host, config: { rendition: { flow: 'paginated' } } });
}

export async function run(ctx) {
  const rec = makeRecorder('v7');
  await sessionLifecycle(rec, ctx);
  await sessionInvalidationByClear(rec, ctx);
  await sessionSerialization(rec, ctx);
  await sessionDispose(rec, ctx);
  const failed = rec.failed();
  return { suite: 'v7', checks: rec.checks, passed: rec.checks.length - failed, failed };
}

/* ------------------------------------ session 1: context fields, menu/actions, page-turn & reflow invalidation */
async function sessionLifecycle(rec, ctx) {
  const host = createHost({ width: HOST_W, height: HOST_H });
  let reader = null;
  try {
    reader = await openReader(host);
    await sleep(60);
    const doc = reader.iframe.contentDocument;
    const win = reader.iframe.contentWindow;
    const content = reader.contents()[0];
    const pagination = reader.pagination();
    rec.record('lifecycle.fixture.multiPage', !!pagination && pagination.pageCount >= 3, { pageCount: pagination?.pageCount });
    const events = recorderFor(reader);
    const s = reader.selection;

    // ---- A1 forward selection: context fields ----
    const sel1 = selectIn(win, doc, { start: 1, end: 7 });
    const c1 = sel1 ? await waitFor(() => s.context) : null;
    rec.record('context.created', !!c1 && !!sel1, { hasCtx: !!c1, text: c1?.text ?? null });
    if (c1 && sel1) {
      const rr = c1.range();
      const startCfi = content.cfiFromNode(sel1.node, 1);
      const endCfi = content.cfiFromNode(sel1.node, 7);
      const fields = {
        id: c1.id,
        revision: c1.revision,
        aborted: c1.signal instanceof AbortSignal ? c1.signal.aborted : 'not-abortsignal',
        text: c1.text,
        textOk: c1.text === sel1.text && c1.text.length === 6,
        cfiRange: { value: c1.cfiRange, expected: `${startCfi}..${endCfi}` },
        anchor: c1.anchor,
        startCfi,
        endCfi,
        isCollapsed: c1.isCollapsed,
        pointerType: c1.pointerType,
        direction: c1.direction,
        flow: c1.flow,
        layout: c1.layout,
        isAlive: c1.isAlive(),
        hasHitTestAt: typeof c1.hitTestAt === 'function',
        clearFn: typeof c1.clear === 'function'
      };
      rec.record(
        'context.fields',
        typeof c1.id === 'string' && c1.id.length > 0 && typeof c1.revision === 'number' && c1.revision >= 1 &&
          fields.aborted === false && fields.textOk && c1.cfiRange === `${startCfi}..${endCfi}` &&
          !!c1.anchor && c1.anchor.startCfi === startCfi && c1.anchor.endCfi === endCfi &&
          typeof c1.anchor.href === 'string' && c1.anchor.href.length > 0 && typeof c1.anchor.sectionIndex === 'string' &&
          c1.anchor.spansPages === false && c1.isCollapsed === false && c1.pointerType === 'mouse' &&
          c1.direction === 'forward' && c1.flow === 'paginated' && c1.layout === 'reflowable' &&
          c1.isAlive() === true && fields.hasHitTestAt && fields.clearFn,
        fields
      );
      const nativeRange = win.getSelection().rangeCount > 0 ? win.getSelection().getRangeAt(0) : null;
      const rangeCloneOk = rr instanceof win.Range && rr !== nativeRange &&
        rr.startContainer === sel1.node && rr.startOffset === 1 && rr.endOffset === 7 && rr.toString() === sel1.text;
      rec.record('context.rangeClone', rangeCloneOk, { isRange: rr instanceof win.Range, start: rr?.startOffset, end: rr?.endOffset, text: rr?.toString() });
      const rectsOk = Array.isArray(c1.rects) && c1.rects.length >= 1 &&
        c1.rects.every((r) => r.space === 'host-client' && r.width > 0 && r.height > 0) &&
        !!c1.boundingBox && c1.boundingBox.space === 'host-client' && c1.boundingBox.width > 0 && c1.boundingBox.height > 0 &&
        !!c1.anchorPoint && c1.anchorPoint.space === 'host-client' && Number.isFinite(c1.anchorPoint.x) && Number.isFinite(c1.anchorPoint.y);
      rec.record('context.geometry', rectsOk, { rects: c1.rects, boundingBox: c1.boundingBox, anchorPoint: c1.anchorPoint });
      const tf = c1.transform;
      const transformOk = !!tf && Array.isArray(tf.matrix) && tf.matrix.length === 6 && tf.matrix.every((n) => Number.isFinite(n)) && !!tf.hostViewport;
      rec.record('context.transform', transformOk, { transform: tf });
      const changeFirst = events.find((e) => e.name === 'selection:change');
      rec.record('context.changeEvent', !!changeFirst && changeFirst.payload === c1, { firstEvent: changeFirst?.name ?? null, sameCtx: changeFirst?.payload === c1 });
    } else {
      for (const id of ['context.fields', 'context.rangeClone', 'context.geometry', 'context.transform', 'context.changeEvent']) rec.record(id, false, 'no context');
    }

    // ---- A2 backward selection replaces context, invalidates the old one ----
    if (c1) {
      const markA2 = events.length;
      selectIn(win, doc, { start: 1, end: 7, backward: true });
      const c2 = await waitFor(() => { const c = s.context; return c && c.id !== c1.id ? c : null; });
      const ev2 = events.slice(markA2);
      const r2 = c2 ? c2.range() : null;
      rec.record(
        'context.backward.direction',
        !!c2 && c2.direction === 'backward' && c2.text === c1.text && c2.revision > c1.revision && c2.isAlive() === true && !!r2 && r2.startOffset === 1 && r2.endOffset === 7,
        { direction: c2?.direction ?? null, revision: c2?.revision ?? null, oldRevision: c1.revision, rangeStart: r2?.startOffset ?? null, rangeEnd: r2?.endOffset ?? null }
      );
      rec.record(
        'context.backward.oldInvalidated',
        c1.signal.aborted === true && c1.isAlive() === false && c1.range() === null &&
          firstOf(ev2, 'selection:invalidated')?.payload?.id === c1.id &&
          firstOf(ev2, 'selection:invalidated')?.payload?.reason === 'selection-clear' &&
          namesOf(ev2).includes('selection:clear') && !!firstOf(ev2, 'selection:change') && firstOf(ev2, 'selection:change').payload === null &&
          ev2[ev2.length - 1]?.name === 'selection:change' && ev2[ev2.length - 1]?.payload === c2,
        { aborted: c1.signal.aborted, isAlive: c1.isAlive(), range: c1.range(), events: namesOf(ev2), invalidated: firstOf(ev2, 'selection:invalidated')?.payload ?? null }
      );

      // ---- A3 collapsed caret clears the context ----
      const markA3 = events.length;
      const sel = win.getSelection();
      sel.removeAllRanges();
      sel.collapse(findSelectableNode(doc), 3);
      const cleared = await waitFor(() => s.context === null);
      const ev3 = events.slice(markA3);
      rec.record(
        'context.collapsedClears',
        !!cleared && c2.signal.aborted === true && c2.isAlive() === false && c2.range() === null &&
          firstOf(ev3, 'selection:invalidated')?.payload?.reason === 'selection-clear' &&
          lastOf(ev3, 'selection:change')?.payload === null,
        { cleared: !!cleared, events: namesOf(ev3) }
      );
    }

    // ---- B4 page-turn invalidation (menu open) ----
    selectIn(win, doc, { start: 1, end: 7 });
    const cp = await waitFor(() => s.context);
    const openedTurn = cp ? await s.open() : false;
    const markTurn = events.length;
    const moved = await reader.next();
    const evTurn = events.slice(markTurn);
    rec.record(
      'invalidate.pageTurn',
      !!cp && openedTurn === true && moved === true &&
        cp.signal.aborted === true && cp.isAlive() === false && cp.range() === null &&
        s.context === null && s.isOpen === false && win.getSelection().rangeCount === 0 &&
        firstOf(evTurn, 'selection:invalidated')?.payload?.id === cp.id &&
        firstOf(evTurn, 'selection:invalidated')?.payload?.reason === 'page-change' &&
        namesOf(evTurn).includes('selection:clear') &&
        lastOf(evTurn, 'selection:change')?.payload === null &&
        lastOf(evTurn, 'selection:menu:close')?.payload?.reason === 'page-change',
      { moved, aborted: cp?.signal.aborted, isAlive: cp?.isAlive(), range: cp?.range() ?? null, events: namesOf(evTurn), invalidated: firstOf(evTurn, 'selection:invalidated')?.payload ?? null, close: lastOf(evTurn, 'selection:menu:close')?.payload ?? null, loc: reader.lastLocation }
    );
    rec.record('invalidate.pageTurn.locMoved', reader.lastLocation?.page === 1, { page: reader.lastLocation?.page });

    // ---- B5 reflow invalidation: fontSize then flow ----
    selectIn(win, doc, { start: 1, end: 7 });
    const cf = await waitFor(() => s.context);
    const openedF = cf ? await s.open() : false;
    const markFont = events.length;
    await reader.themes.setFontSize(20);
    const evFont = events.slice(markFont);
    rec.record(
      'invalidate.reflowFontSize',
      !!cf && openedF === true && cf.signal.aborted === true && cf.isAlive() === false && cf.range() === null &&
        s.context === null && s.isOpen === false &&
        firstOf(evFont, 'selection:invalidated')?.payload?.reason === 'page-change' &&
        lastOf(evFont, 'selection:change')?.payload === null &&
        lastOf(evFont, 'selection:menu:close')?.payload?.reason === 'page-change',
      { aborted: cf?.signal.aborted, isAlive: cf?.isAlive(), events: namesOf(evFont), reason: firstOf(evFont, 'selection:invalidated')?.payload?.reason ?? null, close: lastOf(evFont, 'selection:menu:close')?.payload ?? null }
    );
    await reader.themes.setFontSize(16);
    await reader.display({ page: 0 });
    selectIn(win, doc, { start: 1, end: 7 });
    const cfl = await waitFor(() => s.context);
    const markFlow = events.length;
    await reader.setFlow('scrolled');
    const evFlow = events.slice(markFlow);
    rec.record(
      'invalidate.reflowFlow',
      !!cfl && cfl.flow === 'paginated' && cfl.signal.aborted === true && cfl.isAlive() === false && cfl.range() === null &&
        firstOf(evFlow, 'selection:invalidated')?.payload?.reason === 'page-change',
      { flowAtCreate: cfl?.flow ?? null, aborted: cfl?.signal.aborted, events: namesOf(evFlow) }
    );
    await reader.setFlow('paginated');
    await reader.display({ page: 0 });

    // ---- D registerAction management ----
    let dupErr = null;
    const hCopy = s.registerAction({ id: 'copy', label: 'Copy', order: 2, run: () => {} });
    try { s.registerAction({ id: 'copy', label: 'Copy2' }); } catch (e) { dupErr = e; }
    rec.record('actions.duplicateThrows', dupErr?.code === 'UNSUPPORTED_FORMAT', { code: dupErr?.code ?? null, message: String(dupErr?.message ?? '') });
    let invalidIdErr = null, invalidLabelErr = null, invalidNullErr = null;
    try { s.registerAction({ id: '', label: 'X' }); } catch (e) { invalidIdErr = e; }
    try { s.registerAction({ id: 'bad-label', label: 42 }); } catch (e) { invalidLabelErr = e; }
    try { s.registerAction(null); } catch (e) { invalidNullErr = e; }
    rec.record(
      'actions.invalidThrows',
      invalidIdErr?.code === 'UNSUPPORTED_FORMAT' && invalidLabelErr?.code === 'UNSUPPORTED_FORMAT' && invalidNullErr?.code === 'UNSUPPORTED_FORMAT',
      { invalidId: invalidIdErr?.code ?? null, invalidLabel: invalidLabelErr?.code ?? null, invalidNull: invalidNullErr?.code ?? null }
    );
    rec.record('actions.duplicateKeepsOriginal', JSON.stringify(s.listActions().map((a) => a.id)) === JSON.stringify(['copy']), { list: s.listActions().map((a) => a.id) });

    const copy2 = { id: 'copy', label: 'Copy v2', order: 2, run: () => {} };
    const hCopy2 = s.registerAction(copy2, { replace: true });
    hCopy.dispose();
    const afterOldDispose = s.listActions();
    const replaceOk = afterOldDispose.length === 1 && afterOldDispose[0] === copy2 && afterOldDispose[0].label === 'Copy v2';
    hCopy2.dispose();
    const afterNewDispose = s.listActions().map((a) => a.id);
    rec.record('actions.replaceAndHandleDispose', replaceOk && afterNewDispose.length === 0, { afterOldDispose: afterOldDispose.map((a) => a.label), afterNewDispose });

    let keepRan = 0;
    s.registerAction({ id: 'keep', label: (c) => `Keep ${c.text.length}`, order: 5, closeOnRun: false, run: () => { keepRan++; } });
    s.registerAction({ id: 'zero', label: 'Zero', order: 0, run: () => {} });
    s.registerAction({ id: 'hidden', label: 'Hidden', order: 1, when: (c) => c.text.length > 1000, run: () => {} });
    s.registerAction({ id: 'shown', label: 'Shown', order: 1, when: (c) => c.text.length > 0, run: () => {} });
    const hTmp = s.registerAction({ id: 'tmp', label: 'Tmp', run: () => {} });
    hTmp.dispose();
    s.registerAction({ id: 'unreg', label: 'Unreg', run: () => {} });
    s.unregisterAction('unreg');
    s.unregisterAction('does-not-exist');
    const listIds = s.listActions().map((a) => a.id);
    rec.record('actions.listAndUnregister', JSON.stringify(listIds) === JSON.stringify(['keep', 'zero', 'hidden', 'shown']), { listIds });

    // ---- C menu open/close/setEnabled ----
    selectIn(win, doc, { start: 1, end: 7 });
    const cm = await waitFor(() => s.context);
    const markMenu = events.length;
    const open1 = await s.open();
    const evMenu = events.slice(markMenu);
    const openEv = lastOf(evMenu, 'selection:menu:open');
    rec.record(
      'menu.open',
      open1 === true && s.isOpen === true && !!cm && !!openEv && openEv.payload.ctx === cm && openEv.payload.source === 'selection' &&
        JSON.stringify(openEv.payload.actions.map((a) => a.id)) === JSON.stringify(['zero', 'shown', 'keep']),
      { open1, isOpen: s.isOpen, actions: openEv?.payload?.actions?.map((a) => a.id) ?? null, source: openEv?.payload?.source ?? null }
    );
    const markClose = events.length;
    s.close();
    const evClose = events.slice(markClose);
    rec.record('menu.close', s.isOpen === false && lastOf(evClose, 'selection:menu:close')?.payload?.reason === 'outside', { isOpen: s.isOpen, events: namesOf(evClose), close: lastOf(evClose, 'selection:menu:close')?.payload ?? null });
    const open2 = await s.open();
    s.setEnabled(false);
    const markDisabled = events.length;
    const openDisabled = await s.open();
    const evDisabled = events.slice(markDisabled);
    rec.record(
      'menu.setEnabled',
      open2 === true && openDisabled === false && s.isOpen === false && !namesOf(evDisabled).includes('selection:menu:open') &&
        lastOf(events.slice(markClose), 'selection:menu:close')?.payload?.reason === 'outside',
      { open2, openDisabled, isOpen: s.isOpen, events: namesOf(evDisabled) }
    );
    s.setEnabled(true);
    const openAgain = await s.open();
    rec.record('menu.reopenAfterEnabled', openAgain === true && s.isOpen === true, { openAgain, isOpen: s.isOpen });

    // keep (closeOnRun:false): stays open, refreshes menu:open, does not emit menu:close.
    const markKeep = events.length;
    await s.invoke({ id: 'keep' });
    const evKeep = events.slice(markKeep);
    const refresh = lastOf(evKeep, 'selection:menu:open');
    rec.record(
      'action.closeOnRunFalse',
      keepRan === 1 && s.isOpen === true && !namesOf(evKeep).includes('selection:menu:close') &&
        !!refresh && refresh.payload.ctx === cm && refresh.payload.actions.some((a) => a.id === 'keep') &&
        namesOf(evKeep).includes('selection:action:invoke'),
      { keepRan, isOpen: s.isOpen, events: namesOf(evKeep), refreshed: !!refresh }
    );

    // boom: error event emitted, invoke resolves, live context closes the menu with 'action'.
    s.registerAction({ id: 'boom', label: 'Boom', run: () => { throw new Error('boom'); } });
    const markBoom = events.length;
    const boomResult = await rejection(s.invoke({ id: 'boom' }));
    const evBoom = events.slice(markBoom);
    rec.record(
      'action.throws',
      boomResult.rejected === false && s.isOpen === false &&
        firstOf(evBoom, 'selection:action:error')?.payload?.error?.message === 'boom' &&
        firstOf(evBoom, 'selection:action:error')?.payload?.action?.id === 'boom' &&
        lastOf(evBoom, 'selection:menu:close')?.payload?.reason === 'action',
      { boomResult, isOpen: s.isOpen, events: namesOf(evBoom), close: lastOf(evBoom, 'selection:menu:close')?.payload ?? null }
    );

    // Action without run: emits invoke and closes 'action' when closeOnRun (default true).
    s.registerAction({ id: 'nodoc', label: 'NoRun' });
    await s.open();
    const markNoRun = events.length;
    await s.invoke({ id: 'nodoc' });
    const evNoRun = events.slice(markNoRun);
    rec.record('action.noRun', s.isOpen === false && namesOf(evNoRun).includes('selection:action:invoke') && lastOf(evNoRun, 'selection:menu:close')?.payload?.reason === 'action', { isOpen: s.isOpen, events: namesOf(evNoRun) });

    // ---- async action default closeOnRun true ----
    let starts = 0;
    let releaseFn = null;
    let runCtx = null;
    s.registerAction({
      id: 'async',
      label: 'Async',
      run: (c) => {
        starts += 1;
        runCtx = c;
        return new Promise((resolve) => { releaseFn = resolve; });
      }
    });
    await s.open();
    const markAsync1 = events.length;
    const inv1 = s.invoke({ id: 'async' });
    const started1 = await waitFor(() => starts === 1 && typeof releaseFn === 'function');
    const duringOpen = s.isOpen;
    const ctxAliveDuring = runCtx ? runCtx.isAlive() && runCtx.signal.aborted === false : false;
    const rel1 = releaseFn;
    releaseFn = null;
    rel1();
    await inv1;
    const evAsync1 = events.slice(markAsync1);
    rec.record(
      'action.async.closeOnRunDefault',
      !!started1 && duringOpen === true && ctxAliveDuring === true && runCtx === cm &&
        s.isOpen === false && lastOf(evAsync1, 'selection:menu:close')?.payload?.reason === 'action' &&
        namesOf(evAsync1).includes('selection:action:invoke') && !namesOf(evAsync1).includes('selection:action:error'),
      { started: !!started1, duringOpen, ctxAliveDuring, sameCtx: runCtx === cm, isOpen: s.isOpen, events: namesOf(evAsync1) }
    );

    // ---- hitTestAt on a live selection context with an annotation; null after invalidation ----
    const selCtx = s.context;
    let hitAlive = null;
    let hitPoint = null;
    if (selCtx) {
      const liveRange = selCtx.range();
      const rect = liveRange ? liveRange.getClientRects()[0] : null;
      if (rect) {
        const sectionIndex = content.sectionIndex ?? 'spine-0';
        const href = content.href ?? 'chapter.xhtml';
        await reader.annotations.add({ id: 'v7-ann', ranges: [liveRange], color: 'rgba(255, 214, 0, 0.45)', sectionIndex, href });
        hitPoint = api.contentPoint(sectionIndex, href, rect.left + rect.width / 2, rect.top + rect.height / 2);
        hitAlive = selCtx.hitTestAt(hitPoint);
      }
    }
    rec.record('context.hitTestAt.annotation', hitAlive?.id === 'v7-ann', { hit: hitAlive?.id ?? null, point: hitPoint });

    // ---- b) async action during invalidation (page turn) ----
    await s.open();
    const markAsync2 = events.length;
    const inv2 = s.invoke({ id: 'async' });
    const started2 = await waitFor(() => starts === 2 && typeof releaseFn === 'function');
    const ctx2 = runCtx;
    const rel2 = releaseFn;
    releaseFn = null;
    const openBeforeTurn = s.isOpen;
    const aliveBeforeTurn = ctx2 ? ctx2.isAlive() && ctx2.signal.aborted === false : false;
    const movedDuring = await reader.next();
    const abortVisibleInRun = ctx2 ? ctx2.signal.aborted === true && ctx2.isAlive() === false && ctx2.range() === null : false;
    const openAfterTurn = s.isOpen;
    const evBeforeRelease = events.slice(markAsync2);
    const markAfterRelease = events.length;
    rel2();
    await inv2;
    const evAfterRelease = events.slice(markAfterRelease);
    const afterSettle = {
      open: s.isOpen,
      context: s.context,
      hit: selCtx ? selCtx.hitTestAt(hitPoint) : 'no-selCtx',
      runAlive: ctx2 ? ctx2.isAlive() : null
    };
    rec.record(
      'action.async.invalidatedMidRun',
      !!started2 && openBeforeTurn === true && aliveBeforeTurn === true && movedDuring === true &&
        abortVisibleInRun && openAfterTurn === false &&
        firstOf(evBeforeRelease, 'selection:invalidated')?.payload?.reason === 'page-change' &&
        lastOf(evBeforeRelease, 'selection:menu:close')?.payload?.reason === 'page-change' &&
        lastOf(evBeforeRelease, 'selection:change')?.payload === null,
      { started: !!started2, openBeforeTurn, aliveBeforeTurn, moved, abortVisibleInRun, openAfterTurn, eventsBeforeRelease: namesOf(evBeforeRelease), invalidated: firstOf(evBeforeRelease, 'selection:invalidated')?.payload ?? null, close: lastOf(evBeforeRelease, 'selection:menu:close')?.payload ?? null }
    );
    rec.record(
      'action.async.noUpdateAfterInvalidate',
      afterSettle.open === false && afterSettle.context === null && afterSettle.hit === null && afterSettle.runAlive === false &&
        evAfterRelease.length === 0,
      { afterSettle, eventsAfterRelease: namesOf(evAfterRelease) }
    );

    // ---- invoke with dead / unknown context; inline action; open() with no selection ----
    const noCtxRes = await rejection(s.invoke({ id: 'async' }));
    rec.record('invoke.noLiveContextRejects', noCtxRes.rejected && noCtxRes.code === 'ABORTED', noCtxRes);

    selectIn(win, doc, { start: 1, end: 7 });
    const cl = await waitFor(() => s.context);
    const unknownRes = cl ? await rejection(s.invoke({ id: 'no-such-action' })) : { rejected: false, code: null };
    rec.record('invoke.unknownRejects', unknownRes.rejected && unknownRes.code === 'UNSUPPORTED_FORMAT', unknownRes);

    let inlineRan = 0;
    const inlineRes = cl ? await rejection(s.invoke({ id: 'inline-1', label: 'Inline', run: () => { inlineRan++; } })) : { rejected: true, code: 'no-ctx' };
    rec.record('invoke.inlineAction', inlineRes.rejected === false && inlineRan === 1, { inlineRes, inlineRan });

    // open() with no selection returns false.
    win.getSelection().removeAllRanges();
    await waitFor(() => s.context === null);
    const openNone = await s.open();
    rec.record('menu.openWithoutSelection', openNone === false && s.isOpen === false, { openNone, isOpen: s.isOpen });
  } catch (e) {
    rec.record('lifecycle.noThrow', false, String(e?.stack ?? e));
  } finally {
    if (reader) { try { await reader.dispose(); } catch { /* ignore */ } }
    destroyHost(host);
  }
}


/* ------------------------------------ session 2: invalidation by blank click / native clear / ctx.clear() */
async function sessionInvalidationByClear(rec, ctx) {
  const host = createHost({ width: HOST_W, height: HOST_H });
  let reader = null;
  try {
    reader = await openReader(host);
    await sleep(60);
    const doc = reader.iframe.contentDocument;
    const win = reader.iframe.contentWindow;
    const s = reader.selection;
    const events = recorderFor(reader);

    // Non-blank press: a pointerdown whose target is the content iframe must NOT clear the selection.
    selectIn(win, doc, { start: 1, end: 7 });
    const cIframe = await waitFor(() => s.context);
    await s.open();
    reader.iframe.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    await sleep(40);
    rec.record(
      'clear.iframePointerDownKeepsSelection',
      !!cIframe && cIframe.isAlive() === true && cIframe.signal.aborted === false && s.context === cIframe && s.isOpen === true,
      { isAlive: cIframe?.isAlive() ?? null, sameCtx: s.context === cIframe, isOpen: s.isOpen }
    );

    // Blank click on the host page (target !== iframe): capture listener clears the selection.
    const markBlank = events.length;
    const stage = document.getElementById('stage') ?? document.body;
    stage.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    await sleep(40);
    const evBlank = events.slice(markBlank);
    rec.record(
      'clear.blankClick',
      !!cIframe && cIframe.signal.aborted === true && cIframe.isAlive() === false && cIframe.range() === null &&
        s.context === null && s.isOpen === false && win.getSelection().rangeCount === 0 &&
        firstOf(evBlank, 'selection:invalidated')?.payload?.id === cIframe.id &&
        firstOf(evBlank, 'selection:invalidated')?.payload?.reason === 'selection-clear' &&
        namesOf(evBlank).includes('selection:clear') && lastOf(evBlank, 'selection:change')?.payload === null &&
        lastOf(evBlank, 'selection:menu:close')?.payload?.reason === 'selection-clear',
      { aborted: cIframe?.signal.aborted, isAlive: cIframe?.isAlive(), range: cIframe?.range() ?? null, context: s.context, isOpen: s.isOpen, nativeRangeCount: win.getSelection().rangeCount, events: namesOf(evBlank), invalidated: firstOf(evBlank, 'selection:invalidated')?.payload ?? null, close: lastOf(evBlank, 'selection:menu:close')?.payload ?? null }
    );

    // Programmatic native clear (removeAllRanges) with menu open.
    selectIn(win, doc, { start: 1, end: 7 });
    const cNative = await waitFor(() => s.context);
    await s.open();
    const markNative = events.length;
    win.getSelection().removeAllRanges();
    const clearedNative = await waitFor(() => s.context === null);
    const evNative = events.slice(markNative);
    rec.record(
      'clear.nativeRemoveAllRanges',
      !!cNative && !!clearedNative && cNative.signal.aborted === true && cNative.isAlive() === false && cNative.range() === null &&
        s.isOpen === false &&
        firstOf(evNative, 'selection:invalidated')?.payload?.id === cNative.id &&
        firstOf(evNative, 'selection:invalidated')?.payload?.reason === 'selection-clear' &&
        lastOf(evNative, 'selection:change')?.payload === null &&
        lastOf(evNative, 'selection:menu:close')?.payload?.reason === 'selection-clear',
      { cleared: !!clearedNative, aborted: cNative?.signal.aborted, isAlive: cNative?.isAlive(), events: namesOf(evNative), invalidated: firstOf(evNative, 'selection:invalidated')?.payload ?? null, close: lastOf(evNative, 'selection:menu:close')?.payload ?? null }
    );

    // ctx.clear() clears synchronously and closes the menu with 'selection-clear'.
    selectIn(win, doc, { start: 1, end: 7 });
    const cCtx = await waitFor(() => s.context);
    await s.open();
    const markCtx = events.length;
    if (cCtx) cCtx.clear();
    const evCtx = events.slice(markCtx);
    rec.record(
      'clear.ctxClear',
      !!cCtx && cCtx.signal.aborted === true && cCtx.isAlive() === false && cCtx.range() === null &&
        s.context === null && s.isOpen === false && win.getSelection().rangeCount === 0 &&
        firstOf(evCtx, 'selection:invalidated')?.payload?.id === cCtx.id &&
        firstOf(evCtx, 'selection:invalidated')?.payload?.reason === 'selection-clear' &&
        namesOf(evCtx).includes('selection:clear') &&
        lastOf(evCtx, 'selection:change')?.payload === null &&
        lastOf(evCtx, 'selection:menu:close')?.payload?.reason === 'selection-clear',
      { aborted: cCtx?.signal.aborted, isAlive: cCtx?.isAlive(), range: cCtx?.range() ?? null, context: s.context, isOpen: s.isOpen, nativeRangeCount: win.getSelection().rangeCount, events: namesOf(evCtx), invalidated: firstOf(evCtx, 'selection:invalidated')?.payload ?? null, close: lastOf(evCtx, 'selection:menu:close')?.payload ?? null }
    );

    // A stale ctx.clear() (already invalidated) is a no-op: no duplicate events.
    const markStale = events.length;
    if (cCtx) cCtx.clear();
    rec.record('clear.staleCtxClearNoop', events.length === markStale, { events: namesOf(events.slice(markStale)) });
  } catch (e) {
    rec.record('invalidationClear.noThrow', false, String(e?.stack ?? e));
  } finally {
    if (reader) { try { await reader.dispose(); } catch { /* ignore */ } }
    destroyHost(host);
  }
}

/* ------------------------------------ session 3: rapid concurrent navigation serialization */
async function sessionSerialization(rec, ctx) {
  const host = createHost({ width: HOST_W, height: HOST_H });
  let reader = null;
  try {
    reader = await openReader(host);
    await sleep(60);
    const events = recorderFor(reader);
    const displayed = () => events.filter((e) => e.name === 'rendition:displayed').map((e) => e.payload.page);

    // next() / next() / display({page:0}) fired without awaiting: each resolves after its own commit, in order.
    const mark1 = events.length;
    const order1 = [];
    const p1 = reader.next().then((v) => { order1.push({ op: 'next1', v, page: reader.lastLocation?.page ?? null }); return v; });
    const p2 = reader.next().then((v) => { order1.push({ op: 'next2', v, page: reader.lastLocation?.page ?? null }); return v; });
    const p3 = reader.display({ page: 0 }).then(() => { order1.push({ op: 'display0', page: reader.lastLocation?.page ?? null }); });
    const vals1 = await Promise.all([p1, p2, p3]);
    const ev1 = events.slice(mark1);
    const final1 = await reader.currentLocation();
    rec.record(
      'serial.nextNextDisplay',
      vals1[0] === true && vals1[1] === true && vals1[2] === undefined &&
        JSON.stringify(order1.map((o) => o.op)) === JSON.stringify(['next1', 'next2', 'display0']) &&
        JSON.stringify(order1.map((o) => o.page)) === JSON.stringify([1, 2, 0]) &&
        JSON.stringify(displayed()) === JSON.stringify([1, 2, 0]) && final1.page === 0 &&
        ev1.filter((e) => e.name === 'rendition:displayed').length === 3,
      { vals1, order1, displayed: displayed(), evCount: ev1.filter((e) => e.name === 'rendition:displayed').length, finalPage: final1.page }
    );

    // next / prev / next fired together: strictly serial, each resolved at its own committed page.
    const mark2 = events.length;
    const order2 = [];
    const q1 = reader.next().then((v) => { order2.push({ op: 'next', v, page: reader.lastLocation?.page ?? null }); return v; });
    const q2 = reader.prev().then((v) => { order2.push({ op: 'prev', v, page: reader.lastLocation?.page ?? null }); return v; });
    const q3 = reader.next().then((v) => { order2.push({ op: 'next', v, page: reader.lastLocation?.page ?? null }); return v; });
    const vals2 = await Promise.all([q1, q2, q3]);
    const ev2 = events.slice(mark2);
    const displayed2 = ev2.filter((e) => e.name === 'rendition:displayed').map((e) => e.payload.page);
    const final2 = await reader.currentLocation();
    rec.record(
      'serial.nextPrevNext',
      JSON.stringify(vals2) === JSON.stringify([true, true, true]) &&
        JSON.stringify(order2.map((o) => o.op)) === JSON.stringify(['next', 'prev', 'next']) &&
        JSON.stringify(order2.map((o) => o.page)) === JSON.stringify([1, 0, 1]) &&
        JSON.stringify(displayed2) === JSON.stringify([1, 0, 1]) && final2.page === 1,
      { vals2, order2, displayed2, finalPage: final2.page }
    );

    // display(cfi) mixed with next(): the CFI navigation is applied after the queued next() commits.
    await reader.display({ page: 0 });
    const boundaries = reader.pagination()?.boundaries ?? [];
    const cfiTarget = boundaries[boundaries.length - 1]?.cfi ?? null;
    const mark3 = events.length;
    const r1 = reader.next().then((v) => ({ op: 'next', v, page: reader.lastLocation?.page ?? null }));
    const r2 = reader.display(cfiTarget).then(() => ({ op: 'displayCfi', page: reader.lastLocation?.page ?? null }));
    const vals3 = await Promise.all([r1, r2]);
    const ev3 = events.slice(mark3).filter((e) => e.name === 'rendition:displayed').map((e) => e.payload.page);
    const final3 = await reader.currentLocation();
    rec.record(
      'serial.nextDisplayCfi',
      vals3[0].v === true && vals3[0].page === 1 && vals3[1].page === boundaries.length - 1 && final3.page === boundaries.length - 1 &&
        JSON.stringify(ev3) === JSON.stringify([1, boundaries.length - 1]) && final3.cfi === cfiTarget,
      { target: cfiTarget, vals3, displayed: ev3, final: final3, pageCount: reader.pagination()?.pageCount ?? null }
    );

    // A rejected navigation (invalid CFI does not advance) must not poison the queue.
    await reader.display({ page: 0 });
    const afterErr = await reader.display(boundaries[1]?.cfi ?? 0);
    const locAfter = await reader.currentLocation();
    rec.record('serial.queueSurvivesOperations', afterErr === undefined && locAfter.page === 1, { page: locAfter.page, cfi: locAfter.cfi });
  } catch (e) {
    rec.record('serialization.noThrow', false, String(e?.stack ?? e));
  } finally {
    if (reader) { try { await reader.dispose(); } catch { /* ignore */ } }
    destroyHost(host);
  }
}

/* ------------------------------------ session 4: dispose during selection / queued nav / post-dispose */
async function sessionDispose(rec, ctx) {
  // 4a: dispose while a selection + menu are live.
  {
    const host = createHost({ width: HOST_W, height: HOST_H });
    let reader = null;
    try {
      reader = await openReader(host);
      await sleep(60);
      const doc = reader.iframe.contentDocument;
      const win = reader.iframe.contentWindow;
      const s = reader.selection;
      const events = recorderFor(reader);
      selectIn(win, doc, { start: 1, end: 7 });
      const cd = await waitFor(() => s.context);
      const opened = cd ? await s.open() : false;
      const mark = events.length;
      await reader.dispose();
      const ev = events.slice(mark);
      rec.record(
        'dispose.invalidatesSelection',
        !!cd && opened === true && cd.signal.aborted === true && cd.isAlive() === false && cd.range() === null &&
          s.context === null && s.isOpen === false &&
          firstOf(ev, 'selection:invalidated')?.payload?.id === cd.id &&
          firstOf(ev, 'selection:invalidated')?.payload?.reason === 'dispose' &&
          namesOf(ev).includes('selection:clear') &&
          lastOf(ev, 'selection:change')?.payload === null &&
          lastOf(ev, 'selection:menu:close')?.payload?.reason === 'destroy',
        { aborted: cd?.signal.aborted, isAlive: cd?.isAlive(), range: cd?.range() ?? null, events: namesOf(ev), invalidated: firstOf(ev, 'selection:invalidated')?.payload ?? null, close: lastOf(ev, 'selection:menu:close')?.payload ?? null }
      );

      // Post-dispose API calls reject with ReaderError(DISPOSED).
      const post = {
        display: await rejection(reader.display({ page: 0 })),
        next: await rejection(reader.next()),
        prev: await rejection(reader.prev()),
        currentLocation: await rejection(reader.currentLocation()),
        getRange: syncThrow(() => reader.getRange('cfi-lite:/2/1|0:0')),
        selectionOpen: await rejection(s.open()),
        selectionInvoke: await rejection(s.invoke({ id: 'anything' })),
        annotationsAdd: await rejection(reader.annotations.add({ type: 'highlight', cfiRange: 'cfi-lite:/2/1|0:0', href: 'chapter.xhtml', text: 'x' })),
        setSpread: await rejection(reader.setSpread('both')),
        setDirection: await rejection(reader.setDirection('rtl')),
        setFlow: await rejection(reader.setFlow('scrolled'))
      };
      const allDisposed = Object.entries(post).every(([k, v]) => (k === 'getRange' ? v.threw && v.code === 'DISPOSED' : v.rejected && v.code === 'DISPOSED'));
      rec.record('dispose.postDisposeDisposed', allDisposed, Object.fromEntries(Object.entries(post).map(([k, v]) => [k, { rejected: v.rejected ?? v.threw, code: v.code }])));
    } catch (e) {
      rec.record('dispose.a.noThrow', false, String(e?.stack ?? e));
    } finally {
      destroyHost(host);
    }
  }

  // 4b: dispose while navigations are queued: queued + in-flight promises reject with DISPOSED.
  {
    const host = createHost({ width: HOST_W, height: HOST_H });
    let reader = null;
    try {
      reader = await openReader(host);
      await sleep(60);
      const events = recorderFor(reader);
      await reader.display({ page: 0 });
      const locBefore = await reader.currentLocation();
      const mark = events.length;
      const p1 = reader.next();
      const p2 = reader.next();
      const p3 = reader.display({ page: 0 });
      const p4 = reader.setFlow('scrolled');
      const results = await Promise.all([rejection(p1), rejection(p2), rejection(p3), rejection(p4), Promise.resolve(reader.dispose()).then(() => ({ disposed: true }))]);
      const ev = events.slice(mark);
      const lastLoc = reader.lastLocation;
      rec.record(
        'dispose.duringQueuedNav',
        results.slice(0, 4).every((r) => r.rejected === true && r.code === 'DISPOSED') && results[4].disposed === true &&
          !namesOf(ev).includes('rendition:displayed') && lastLoc?.page === locBefore.page,
        { results: results.slice(0, 4), displayedAfterDispose: namesOf(ev).filter((n) => n === 'rendition:displayed').length, pageBefore: locBefore.page, pageAfter: lastLoc?.page ?? null }
      );
      // A second dispose() returns the same settled promise and stays idempotent.
      const again = await rejection(reader.dispose());
      rec.record('dispose.idempotent', again.rejected === false, again);
    } catch (e) {
      rec.record('dispose.b.noThrow', false, String(e?.stack ?? e));
    } finally {
      destroyHost(host);
    }
  }
}
