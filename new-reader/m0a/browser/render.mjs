/**
 * V2 native-rendering vertical slice on render.epub:
 * sandboxed iframe (allow-same-origin only), publisher XHTML+CSS applied natively, no in-book
 * scripts, resource URLs rewritten, and DOM invariants across flow/theme/font changes.
 */
import * as api from '/dist/index.js';
import { createHost, destroyHost, fetchEpubSource, makeRecorder, sleep } from './harness.mjs';

export async function run(ctx) {
  const rec = makeRecorder('v2');
  const source = await fetchEpubSource('render');
  const host = createHost({ width: 640, height: 480 });
  let reader = null;
  try {
    reader = await api.readerFactory.open({
      source,
      container: host,
      config: { rendition: { flow: 'paginated' } }
    });
    await sleep(50);

    const iframe = reader.iframe;
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;

    rec.record('iframe.exists', !!iframe && !!doc && !!win, { attached: iframe?.isConnected === true });
    rec.record('iframe.sandboxExactlyAllowSameOrigin', iframe.getAttribute('sandbox') === 'allow-same-origin', { sandbox: iframe.getAttribute('sandbox') });
    rec.record('iframe.sandboxNoScripts', !(iframe.getAttribute('sandbox') ?? '').includes('allow-scripts'), { sandbox: iframe.getAttribute('sandbox') });

    const scriptState = {
      parentFlag: typeof window.__m0a_script_ran,
      windowFlag: typeof win.__m0a_script_ran,
      parentValue: window.__m0a_script_ran ?? null,
      windowValue: win.__m0a_script_ran ?? null,
      title: doc.title,
      scriptElements: doc.querySelectorAll('script').length
    };
    rec.record('inBookScriptDidNotRun', scriptState.parentFlag === 'undefined' && scriptState.windowFlag === 'undefined' && scriptState.title === 'M0A Render', scriptState);

    const cs = (sel, prop) => win.getComputedStyle(doc.querySelector(sel)).getPropertyValue(prop);
    const p1Color = cs('#p1', 'color');
    const h1Color = cs('#h', 'color');
    rec.record('publisherCss.pColor', p1Color.replace(/\s+/g, ' ').trim() === 'rgb(200, 30, 30)', { p1Color });
    rec.record('publisherCss.h1Color', h1Color.replace(/\s+/g, ' ').trim() === 'rgb(10, 20, 30)', { h1Color });

    const bg = cs('#p2', 'background-image');
    rec.record('publisherCss.backgroundUrlRewrittenToBlob', bg.includes('blob:'), { backgroundImage: bg });

    const img = doc.querySelector('#pic');
    rec.record('resource.imgLoaded', !!img && img.complete && img.naturalWidth > 0, { src: img?.getAttribute('src') ?? null, complete: img?.complete ?? null, naturalWidth: img?.naturalWidth ?? null });

    const bodyText = doc.body.textContent ?? '';
    rec.record('xhtml.selfClosingSpanTextKept', bodyText.includes('自闭合标签后的文本'), { snippet: bodyText.slice(0, 80) });
    rec.record('xhtml.anchorTextPresent', bodyText.includes('M0A_ANCHOR 锚点测试文本'), { hasAnchor: bodyText.includes('M0A_ANCHOR') });
    rec.record('xhtml.onclickAttrInert', doc.querySelector('#onclick')?.getAttribute('onclick') !== null && typeof window.__m0a_script_ran === 'undefined', { onclick: doc.querySelector('#onclick')?.getAttribute('onclick') ?? null });

    // Digest snapshots across flow/theme/font transitions (body content must not change).
    const before = api.digestDocument(doc);
    const snapshots = [{ step: 'before', digest: before }];
    const steps = [
      ['setFlow(scrolled)', () => reader.setFlow('scrolled')],
      ['setFlow(paginated)', () => reader.setFlow('paginated')],
      ['themes.select(sepia)', () => reader.themes.select('sepia')],
      ['themes.setFontSize(20)', () => reader.themes.setFontSize(20)],
      ['themes.select(default)', () => reader.themes.select('default')]
    ];
    let allSame = true;
    for (const [name, fn] of steps) {
      await fn();
      await sleep(20);
      const digest = api.digestDocument(doc);
      const same = api.sameDigest(before, digest);
      if (!same) allSame = false;
      snapshots.push({ step: name, digest, same });
      rec.record(`digest.${name}`, same, { nodeCount: digest.nodeCount, textNodeCount: digest.textNodeCount, textHash: digest.textHash, structureHash: digest.structureHash });
    }
    // Theme actually took effect visually while leaving the DOM alone.
    const sepiaCheck = await (async () => {
      await reader.themes.select('sepia');
      const bgColor = win.getComputedStyle(doc.body).backgroundColor;
      const color = win.getComputedStyle(doc.body).color;
      const digest = api.digestDocument(doc);
      await reader.themes.select('default');
      return { bgColor, color, same: api.sameDigest(before, digest) };
    })();
    rec.record('theme.sepiaAppliedWithoutDomMutation', sepiaCheck.bgColor === 'rgb(244, 236, 216)' && sepiaCheck.same, sepiaCheck);

    const readerState = {
      effectiveLayout: reader.effectiveLayout,
      declaredLayout: reader.declaredLayout,
      layoutBasis: reader.layoutBasis,
      flow: reader.flow,
      hasColumns: reader.hasColumns,
      lastLocation: reader.lastLocation
    };
    rec.record('rendition.reflowablePaginated', readerState.effectiveLayout === 'reflowable' && readerState.flow === 'paginated' && readerState.hasColumns === true, readerState);

    await ctx.shot('v2-render');

    // Dispose twice concurrently: both resolve.
    const d1 = reader.dispose();
    const d2 = reader.dispose();
    const settled = await Promise.allSettled([d1, d2]);
    rec.record('dispose.idempotentConcurrent', settled.every((s) => s.status === 'fulfilled'), { statuses: settled.map((s) => s.status), iframeDetached: !iframe.isConnected });
    reader = null;

    return { suite: 'v2', checks: rec.checks, passed: rec.checks.length - rec.failed(), failed: rec.failed(), snapshots, state: readerState };
  } finally {
    if (reader) {
      try { await reader.dispose(); } catch { /* ignore */ }
    }
    destroyHost(host);
  }
}
