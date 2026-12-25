import { removePagination } from './columns.ts';

export interface ScrolledMeasurement {
  readonly scrollTop: number;
  readonly scrollLeft: number;
  readonly scrollHeight: number;
  readonly scrollWidth: number;
  readonly clientHeight: number;
  readonly clientWidth: number;
  readonly canScroll: boolean;
}

export function applyScrolledMode(doc: Document): void {
  removePagination(doc);
  // Scrolled mode is native overflow scrolling; nothing is injected into the publisher layout.
}

export function measureScrolled(doc: Document): ScrolledMeasurement {
  const win = doc.defaultView;
  const docEl = doc.documentElement;
  const scrollTop = win?.scrollY ?? docEl.scrollTop;
  const scrollLeft = win?.scrollX ?? docEl.scrollLeft;
  const scrollHeight = docEl.scrollHeight;
  const clientHeight = docEl.clientHeight;
  return {
    scrollTop,
    scrollLeft,
    scrollHeight,
    scrollWidth: docEl.scrollWidth,
    clientHeight,
    clientWidth: docEl.clientWidth,
    canScroll: scrollHeight > clientHeight + 1
  };
}

export function scrollContentTo(doc: Document, x: number, y: number): void {
  const win = doc.defaultView;
  if (win) win.scrollTo(x, y);
  else {
    doc.documentElement.scrollLeft = x;
    doc.documentElement.scrollTop = y;
  }
}

/**
 * Scrolled-mode page-turn axis. The block axis is vertical for horizontal writing modes
 * (direction: rtl only flips the inline axis), and horizontal for vertical writing modes.
 * vertical-rl / sideways-rl overflow toward negative scrollLeft; vertical-lr toward positive.
 */
export interface ScrolledAxis {
  readonly axis: 'x' | 'y';
  readonly negative: boolean;
}

export function scrolledAxisOf(doc: Document): ScrolledAxis {
  const win = doc.defaultView;
  const cs = win ? win.getComputedStyle(doc.documentElement) : null;
  const wm = (cs?.writingMode ?? '').toLowerCase();
  if (wm.startsWith('vertical') || wm.startsWith('sideways')) {
    const negative = !wm.endsWith('lr');
    return { axis: 'x', negative };
  }
  return { axis: 'y', negative: false };
}

/** Normalized forward scroll position (always >= 0) along the page-turn axis. */
export function scrolledOffset(s: ScrolledMeasurement, axis: ScrolledAxis): number {
  if (axis.axis === 'y') return Math.max(0, s.scrollTop);
  return axis.negative ? Math.max(0, -s.scrollLeft) : Math.max(0, s.scrollLeft);
}

/** Scroll so the normalized forward offset along the page-turn axis equals `pos`. */
export function scrollScrolledTo(doc: Document, axis: ScrolledAxis, pos: number, s: ScrolledMeasurement): void {
  const clamped = Math.max(0, pos);
  if (axis.axis === 'y') scrollContentTo(doc, s.scrollLeft, clamped);
  else scrollContentTo(doc, axis.negative ? -clamped : clamped, s.scrollTop);
}
