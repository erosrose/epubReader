import { cfiFromTextNode, resolveCfiLite } from '../render/cfi-lite.ts';

/**
 * Reflowable paginated mode = browser-native CSS multi-column layout (E-1506).
 * The kernel only chooses column width/height/gap and scrolls the native result.
 */

export interface ColumnsOptions {
  readonly width: number;
  readonly height: number;
  readonly gap?: number;
  readonly root?: 'html' | 'body';
}

/** Scroll axis of the native multicol pagination; derived from the content's computed style. */
export type ColumnAxis = 'horizontal-ltr' | 'horizontal-rtl' | 'vertical';

export interface PageBoundary {
  readonly page: number;
  readonly cfi: string;
  readonly textOffset: number;
  readonly char: string;
  readonly roundTrip: boolean;
}

export interface ColumnsMeasurement {
  readonly pageCount: number;
  readonly scrollWidth: number;
  readonly bodyScrollWidth: number;
  readonly scrollHeight: number;
  readonly pageWidth: number;
  readonly gap: number;
  readonly pagesWithContent: number;
  readonly boundaries: readonly PageBoundary[];
  readonly overflowPages: number;
  readonly axis: ColumnAxis;
  /** Page extent along the scroll axis (width+gap for horizontal, height+gap for vertical). */
  readonly pageStride: number;
  /** M0a observability: whether pagination currently uses a two-page spread (set by the reader). */
  readonly spreadTwoPage?: boolean;
  /** M0a observability: spread count (physical pageCount split into two-page spreads). */
  readonly spreadPages?: number;
}

/** Spread modes from interfaces.draft.ts v1.2 (SpreadMode). */
export type SpreadLayoutMode = 'none' | 'auto' | 'both' | 'landscape' | 'portrait';

export const DEFAULT_MIN_SPREAD_WIDTH = 800;

/**
 * Decide whether a spread mode shows two pages side by side for a container of `width` x `height`.
 * - none: never
 * - both: always two pages
 * - landscape: width > height
 * - portrait: height >= width
 * - auto: container width >= minWidth (default DEFAULT_MIN_SPREAD_WIDTH)
 */
export function resolveTwoPageSpread(
  spread: SpreadLayoutMode,
  width: number,
  height: number,
  minWidth: number = DEFAULT_MIN_SPREAD_WIDTH
): boolean {
  if (spread === 'none') return false;
  if (spread === 'both') return true;
  if (spread === 'landscape') return width > height;
  if (spread === 'portrait') return height >= width;
  return width >= minWidth;
}

/** Number of spreads for a physical page count. */
export function spreadCountOf(physicalPageCount: number, twoPage: boolean): number {
  const total = Math.max(1, physicalPageCount);
  return twoPage ? Math.max(1, Math.ceil(total / 2)) : total;
}

/** Physical page scrolled to for a spread index (aligned to the spread's first page, clamped at the end). */
export function spreadPhysicalStart(spread: number, physicalPageCount: number, twoPage: boolean): number {
  const total = Math.max(1, physicalPageCount);
  const clamped = Math.min(Math.max(0, spread), spreadCountOf(total, twoPage) - 1);
  if (!twoPage) return Math.min(clamped, total - 1);
  // The browser clamps the final scroll offset to physicalPageCount - 2 pages when two pages are shown.
  return Math.min(clamped * 2, Math.max(0, total - 2));
}

/** Physical pages visible on a spread (two for a two-page spread when at least two pages exist). */
export function spreadPagesOf(spread: number, physicalPageCount: number, twoPage: boolean): readonly number[] {
  const total = Math.max(1, physicalPageCount);
  if (!twoPage) return [Math.min(Math.max(0, spread), total - 1)];
  const start = spreadPhysicalStart(spread, total, true);
  return total >= 2 ? [start, Math.min(total - 1, start + 1)] : [0];
}

/**
 * Spread index showing a physical column page. Physical pages 2k and 2k+1 share spread k; when the
 * physical count is odd the final spread starts at physicalPageCount-2 (the browser clamps the last
 * scroll offset), so the last two physical pages both map to the last spread.
 */
export function spreadForPhysicalPage(physicalPage: number, physicalPageCount: number, twoPage: boolean): number {
  const total = Math.max(1, physicalPageCount);
  if (!twoPage) return Math.min(Math.max(0, physicalPage), total - 1);
  const maxSpread = spreadCountOf(total, true) - 1;
  if (total % 2 === 1 && physicalPage >= total - 2) return maxSpread;
  return Math.min(maxSpread, Math.max(0, Math.floor(physicalPage / 2)));
}

/**
 * Which scroll axis the browser used for the multicol columns:
 * - horizontal-tb + ltr: columns advance to the right (scrollX grows).
 * - horizontal-tb + rtl: columns advance to the left (Chromium/WebKit negative scrollX).
 * - vertical-*: columns advance downward (scrollY grows); text lines progress right-to-left.
 */
export function columnAxisOf(doc: Document): ColumnAxis {
  const win = doc.defaultView;
  const el = doc.documentElement;
  const cs = win ? win.getComputedStyle(el) : null;
  const wm = (cs?.writingMode ?? '').toLowerCase();
  if (wm.startsWith('vertical') || wm.startsWith('sideways')) return 'vertical';
  const dir = (cs?.direction ?? '').toLowerCase();
  return dir === 'rtl' ? 'horizontal-rtl' : 'horizontal-ltr';
}

function pageStrideOf(options: ColumnsOptions, axis: ColumnAxis): number {
  const gap = options.gap ?? 0;
  return axis === 'vertical' ? options.height + gap : options.width + gap;
}

function paginationStyle(doc: Document, options: ColumnsOptions): HTMLStyleElement {
  const width = options.width;
  const height = options.height;
  const gap = options.gap ?? 0;
  const root = options.root ?? 'html';
  const axis = columnAxisOf(doc);
  // In vertical writing modes the inline axis is vertical, so column-width is the page height.
  const columnSize = axis === 'vertical' ? height : width;
  doc.querySelectorAll('style[data-m0a-pagination]').forEach((el) => el.remove());
  const style = doc.createElement('style');
  style.setAttribute('data-m0a-pagination', '1');
  if (root === 'html') {
    style.textContent = `
html {
  width: ${width}px !important;
  height: ${height}px !important;
  overflow: hidden !important;
  column-width: ${columnSize}px !important;
  column-gap: ${gap}px !important;
  column-fill: auto !important;
  -webkit-column-width: ${columnSize}px !important;
  -webkit-column-gap: ${gap}px !important;
  -webkit-column-fill: auto !important;
}
body { margin: 0 !important; }
`;
  } else {
    style.textContent = `
html { width: ${width}px !important; height: ${height}px !important; overflow: hidden !important; }
body {
  width: ${width}px !important;
  height: ${height}px !important;
  margin: 0 !important;
  column-width: ${columnSize}px !important;
  column-gap: ${gap}px !important;
  column-fill: auto !important;
  -webkit-column-width: ${columnSize}px !important;
  -webkit-column-gap: ${gap}px !important;
  -webkit-column-fill: auto !important;
}
`;
  }
  (doc.head ?? doc.documentElement).appendChild(style);
  return style;
}

export function removePagination(doc: Document): void {
  doc.querySelectorAll('style[data-m0a-pagination]').forEach((el) => el.remove());
}

function currentScrollX(doc: Document): number {
  const win = doc.defaultView;
  if (!win) return 0;
  const docEl = doc.documentElement;
  return win.scrollX || docEl.scrollLeft || doc.body?.scrollLeft || 0;
}

export function applyColumnsPagination(doc: Document, options: ColumnsOptions): { readonly pageWidth: number; readonly gap: number } {
  paginationStyle(doc, options);
  return { pageWidth: options.width, gap: options.gap ?? 0 };
}

/**
 * Page index of a content-client rect under the current scroll position and axis.
 * Uses the current column page as the reference so scroll offsets are never double-added.
 * `currentColumnPage` is the single source of truth (window scroll and document-element
 * scroll can disagree mid-scroll, which flipped boundary detection onto the previous page).
 */
/**
 * Axis-aware page index of a rect at the current scroll position. `pageOffset` is the page
 * currently displayed at the viewport start: the physical column page for single pages, or the
 * first physical page of the current spread for two-page spreads (a rect's half-width column
 * then maps forward/backward from that anchor like any single page).
 */
function pageIndexForRect(doc: Document, options: ColumnsOptions, rect: { readonly left: number; readonly top: number }, pageOffset: number): number {
  const axis = columnAxisOf(doc);
  const stride = pageStrideOf(options, axis);
  if (axis === 'vertical') return pageOffset + Math.floor((rect.top + 0.5) / stride);
  if (axis === 'horizontal-rtl') return pageOffset - Math.floor((rect.left + 0.5) / stride);
  return pageOffset + Math.floor((rect.left + 0.5) / stride);
}

/**
 * Page index of a content-client rect under the current scroll position and axis.
 * Uses the current column page as the reference so scroll offsets are never double-added.
 * `currentColumnPage` is the single source of truth (window scroll and document-element
 * scroll can disagree mid-scroll, which flipped boundary detection onto the previous page).
 */
export function columnPageForRect(doc: Document, options: ColumnsOptions, rect: { readonly left: number; readonly top: number }): number {
  return pageIndexForRect(doc, options, rect, currentColumnPage(doc, options));
}

/** Page index of a content-client rect when the viewport start shows physical page `pageOffset`. */
export function columnPageForRectAt(doc: Document, options: ColumnsOptions, rect: { readonly left: number; readonly top: number }, pageOffset: number): number {
  return pageIndexForRect(doc, options, rect, Math.max(0, pageOffset));
}

/**
 * Measure the native multicol result. With `pageOffset` the measurement starts at physical
 * page `pageOffset` (used for two-page spreads, where the viewport shows two half-width
 * columns and every column page index is shifted by the spread start).
 */
export function measureColumns(doc: Document, options: ColumnsOptions, pageOffset = 0): ColumnsMeasurement {
  const gap = options.gap ?? 0;
  const axis = columnAxisOf(doc);
  const stride = pageStrideOf(options, axis);
  const offsetBase = Math.max(0, Math.floor(pageOffset));
  const docEl = doc.documentElement;
  const scrollWidth = docEl.scrollWidth;
  const bodyScrollWidth = doc.body?.scrollWidth ?? 0;
  const scrollHeight = docEl.scrollHeight;
  const scrollExtent = axis === 'vertical' ? scrollHeight : scrollWidth;
  const pageCount = Math.max(1, Math.round(scrollExtent / stride));

  const boundaryMap = new Map<number, PageBoundary>();
  let overflowPages = 0;
  const root = docEl;
  const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */);
  let node = walker.nextNode() as Text | null;
  while (node) {
    const textNode = node;
    const data = textNode.data;
    for (let offset = 0; offset < data.length; offset++) {
      const ch = data[offset]!;
      if (/\s/.test(ch)) continue;
      const range = doc.createRange();
      range.setStart(textNode, offset);
      range.setEnd(textNode, offset + 1);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      const page = pageIndexForRect(doc, options, rect, offsetBase);
      if (page < 0 || page >= pageCount) {
        overflowPages++;
        continue;
      }
      if (!boundaryMap.has(page)) {
        const cfi = cfiFromTextNode(root, textNode, offset);
        const target = resolveCfiLite(root, cfi);
        const roundTrip = target !== null && target.node === textNode && target.offset === offset;
        boundaryMap.set(page, { page, cfi, textOffset: offset, char: ch, roundTrip });
      }
    }
    node = walker.nextNode() as Text | null;
  }

  const boundaries = [...boundaryMap.values()].sort((a, b) => a.page - b.page);
  return {
    pageCount,
    scrollWidth,
    bodyScrollWidth,
    scrollHeight,
    pageWidth: options.width + gap,
    gap,
    pagesWithContent: boundaries.length,
    boundaries,
    overflowPages,
    axis,
    pageStride: stride
  };
}

export function goToColumnPage(doc: Document, pageIndex: number, options: ColumnsOptions): number {
  const win = doc.defaultView;
  if (!win) return 0;
  const axis = columnAxisOf(doc);
  const stride = pageStrideOf(options, axis);
  const offset = Math.max(0, pageIndex) * stride;
  // Blink/WebKit use negative scrollX for RTL overflow; vertical-rl columns advance down scrollY.
  if (axis === 'vertical') win.scrollTo(0, offset);
  else if (axis === 'horizontal-rtl') win.scrollTo(-offset, 0);
  else win.scrollTo(offset, 0);
  return axis === 'vertical' ? win.scrollY : currentScrollX(doc);
}

export function currentColumnPage(doc: Document, options: ColumnsOptions): number {
  const win = doc.defaultView;
  if (!win) return 0;
  const axis = columnAxisOf(doc);
  const stride = pageStrideOf(options, axis);
  if (axis === 'vertical') return Math.round(win.scrollY / stride);
  if (axis === 'horizontal-rtl') return Math.round(-win.scrollX / stride);
  return Math.round(currentScrollX(doc) / stride);
}
