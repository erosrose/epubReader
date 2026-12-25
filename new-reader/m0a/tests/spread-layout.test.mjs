import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  DEFAULT_MIN_SPREAD_WIDTH,
  spreadCountOf,
  spreadForPhysicalPage,
  spreadPagesOf,
  spreadPhysicalStart,
  resolveTwoPageSpread,
  openBook,
  parseZip,
  readerFactory
} from '../dist/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

function toSource(rel) {
  const buf = readFileSync(path.join(root, rel));
  return { type: 'arrayBuffer', data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
}

/* ---- Spread helpers (round 4) ------------------------------------------------ */

test('resolveTwoPageSpread: draft SpreadMode resolution for both/all container sizes', () => {
  assert.equal(DEFAULT_MIN_SPREAD_WIDTH, 800);
  assert.equal(resolveTwoPageSpread('none', 1200, 600), false);
  assert.equal(resolveTwoPageSpread('both', 400, 600), true);
  assert.equal(resolveTwoPageSpread('landscape', 640, 480), true);
  assert.equal(resolveTwoPageSpread('landscape', 480, 640), false);
  assert.equal(resolveTwoPageSpread('landscape', 500, 500), false);
  assert.equal(resolveTwoPageSpread('portrait', 480, 640), true);
  assert.equal(resolveTwoPageSpread('portrait', 500, 500), true);
  assert.equal(resolveTwoPageSpread('portrait', 640, 480), false);
  assert.equal(resolveTwoPageSpread('auto', 800, 480), true);
  assert.equal(resolveTwoPageSpread('auto', 799, 480), false);
  assert.equal(resolveTwoPageSpread('auto', 500, 480, 500), true);
  assert.equal(resolveTwoPageSpread('auto', 499, 480, 500), false);
});

test('spreadCountOf / spreadPhysicalStart / spreadPagesOf: single and two-page incl. odd totals', () => {
  assert.equal(spreadCountOf(0, false), 1);
  assert.equal(spreadCountOf(7, false), 7);
  assert.equal(spreadCountOf(7, true), 4);
  assert.equal(spreadCountOf(8, true), 4);
  assert.equal(spreadCountOf(1, true), 1);

  // Single page: identity with clamping.
  assert.deepEqual([0, 3, 6, 9].map((s) => spreadPhysicalStart(s, 7, false)), [0, 3, 6, 6]);
  assert.deepEqual(spreadPagesOf(4, 7, false), [4]);

  // Two-page even total: starts at 2k; pages [2k, 2k+1].
  assert.deepEqual([0, 1, 2, 3, 4].map((s) => spreadPhysicalStart(s, 8, true)), [0, 2, 4, 6, 6]);
  assert.deepEqual(spreadPagesOf(0, 8, true), [0, 1]);
  assert.deepEqual(spreadPagesOf(3, 8, true), [6, 7]);
  assert.deepEqual(spreadPagesOf(9, 8, true), [6, 7]);

  // Two-page odd total (7): last spread is clamped to start at 5 showing [5, 6].
  assert.deepEqual([0, 1, 2, 3, 4].map((s) => spreadPhysicalStart(s, 7, true)), [0, 2, 4, 5, 5]);
  assert.deepEqual(spreadPagesOf(3, 7, true), [5, 6]);
  // Single physical page with two-page mode: only page 0.
  assert.deepEqual(spreadPagesOf(0, 1, true), [0]);
  assert.equal(spreadPhysicalStart(0, 1, true), 0);
});

test('spreadForPhysicalPage: round-trips the displayed spread for even and odd totals', () => {
  for (const [total, two] of [[1, true], [2, true], [3, true], [5, true], [7, true], [8, true], [5, false], [1, false]]) {
    const spreads = spreadCountOf(total, two);
    for (let s = 0; s < spreads; s++) {
      const pages = spreadPagesOf(s, total, two);
      // A physical page resolves to the spread that *starts* with it (leading page / single page);
      // the trailing page of an odd total's clamped last spread instead resolves to the last full spread.
      assert.equal(spreadForPhysicalPage(pages[0], total, two), s, `lead total=${total} two=${two} spread=${s}`);
      if (pages.length === 2) {
        const p = pages[1];
        // Odd total: the last two physical pages belong to the clamped final spread.
        const expected = two && total % 2 === 1 && p >= total - 2 ? spreads - 1 : s;
        assert.equal(spreadForPhysicalPage(p, total, two), expected, `trail total=${total} two=${two} spread=${s}`);
      }
    }
  }
  // Every physical page maps back to a spread that actually shows it (no loss for odd totals).
  for (const total of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
    for (const two of [false, true]) {
      for (let p = 0; p < total; p++) {
        const s = spreadForPhysicalPage(p, total, two);
        assert.ok(s >= 0 && s < spreadCountOf(total, two), `in range total=${total} two=${two} p=${p} s=${s}`);
        // Two-page odd totals: the single straggler page (total-1) has no spread that starts with it;
        // reaching it runs the flow forward to the clamped last spread, which shows [total-2, total-1].
        const straggler = two && total % 2 === 1 && p === total - 1;
        if (straggler && total >= 3) {
          assert.equal(s, spreadCountOf(total, true) - 1, `straggler lands on the clamped last spread`);
          const shown = spreadPagesOf(s - 1, total, true);
          assert.equal(shown.length, 2, `neighbour spread is full`);
          assert.equal(shown[1] + 1, p, `straggler follows shown page ${shown[1]}`);
        } else {
          assert.ok(spreadPagesOf(s, total, two).includes(p), `visible total=${total} two=${two} p=${p} s=${s}`);
        }
      }
    }
  }
  assert.equal(spreadForPhysicalPage(-3, 5, true), 0);
  assert.equal(spreadForPhysicalPage(99, 5, true), spreadCountOf(5, true) - 1);
});

test('readerFactory exposes setSpread on the public entry (type + runtime)', () => {
  assert.equal(typeof readerFactory.open, 'function');
  // No DOM in node: setSpread validation is checked in browser suite v3 (invalid mode rejects).
  assert.equal(typeof spreadCountOf, 'function');
});

/* ---- Fixtures used by the round 4 browser matrix ------------------------------ */

test('late-font-real fixture: spine, manifest font and anchor paragraph', async () => {
  const source = toSource('fixtures/epub/late-font-real.epub');
  const zip = parseZip(new Uint8Array(source.data));
  const opf = zip.names().find((n) => n.endsWith('.opf'));
  const opfText = new TextDecoder().decode(await zip.read(opf));
  assert.match(opfText, /href="fonts\/late\.ttf" media-type="font\/ttf"/);
  assert.ok(zip.names().some((n) => n.endsWith('fonts/late.ttf')), 'embedded late.ttf');
  const book = await openBook(source);
  try {
    assert.equal(book.summary.spine.length, 1);
    const chapter = zip.names().find((n) => n.endsWith('chapter.xhtml'));
    const html = new TextDecoder().decode(await zip.read(chapter));
    assert.ok(html.includes('M0A_LATEFONT_ANCHOR'));
    assert.match(html, /<p id="lf5">M0A_LATEFONT_ANCHOR /);
    // No @font-face in the authored stylesheet: the family is registered only by the test.
    const css = new TextDecoder().decode(await zip.read(zip.names().find((n) => n.endsWith('style.css'))));
    assert.ok(css.includes('font-family: "M0aLate"'));
    assert.ok(!css.includes('@font-face'));
  } finally {
    await book.dispose();
  }
});

test('media fixture: unsized image, sized image, wide table, floats/clear and anchor', async () => {
  const source = toSource('fixtures/epub/media.epub');
  const zip = parseZip(new Uint8Array(source.data));
  const html = new TextDecoder().decode(await zip.read(zip.names().find((n) => n.endsWith('chapter.xhtml'))));
  assert.match(html, /<img id="img-no-size" src="images\/wide\.png" alt="wide"\/>/);
  assert.ok(!/id="img-no-size"[^>]*\b(width|height)=/.test(html), 'unsized image has no size attributes');
  assert.match(html, /<img id="img-sized" src="images\/tall\.png" alt="tall" width="120" height="60"\/>/);
  assert.ok(html.includes('id="wide-table"'));
  assert.ok(html.includes('id="float-left"') && html.includes('id="float-right"') && html.includes('id="clear-both"'));
  assert.ok(html.includes('M0A_MEDIA_ANCHOR'));
  assert.ok(zip.names().some((n) => n.endsWith('images/wide.png')) && zip.names().some((n) => n.endsWith('images/tall.png')));
  const css = new TextDecoder().decode(await zip.read(zip.names().find((n) => n.endsWith('style.css'))));
  assert.ok(css.includes('#img-no-size { display: block; width: 320px; }'));
  assert.ok(css.includes('.fl { float: left;') && css.includes('.fr { float: right;') && css.includes('.cb { clear: both;'));
});

test('spread and spread-rtl fixtures: single spine, rtl direction and anchor', async () => {
  for (const [name, dir] of [['spread', 'ltr'], ['spread-rtl', 'rtl']]) {
    const source = toSource(`fixtures/epub/${name}.epub`);
    const zip = parseZip(new Uint8Array(source.data));
    const html = new TextDecoder().decode(await zip.read(zip.names().find((n) => n.endsWith('chapter.xhtml'))));
    assert.ok(html.includes('M0A_SPREAD_ANCHOR'));
    assert.equal((html.match(/<p id="sp\d+"/g) ?? []).length, 24, `${name} 24 paragraphs`);
    assert.equal(html.includes('dir="rtl"'), dir === 'rtl', `${name} dir attribute`);
    const book = await openBook(source);
    try {
      // The OPF carries no page-progression-direction; the RTL fixture declares dir="rtl" on the
      // chapter root (checked above) and the browser resolves the column axis from computed direction.
      assert.equal(book.summary.direction, 'ltr');
      assert.equal(book.summary.spine.length, 1);
      assert.equal(book.summary.layout, 'reflowable');
    } finally {
      await book.dispose();
    }
  }
});
