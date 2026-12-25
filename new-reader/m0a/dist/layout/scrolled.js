import { removePagination } from "./columns.js";
export function applyScrolledMode(doc) {
    removePagination(doc);
    // Scrolled mode is native overflow scrolling; nothing is injected into the publisher layout.
}
export function measureScrolled(doc) {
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
export function scrollContentTo(doc, x, y) {
    const win = doc.defaultView;
    if (win)
        win.scrollTo(x, y);
    else {
        doc.documentElement.scrollLeft = x;
        doc.documentElement.scrollTop = y;
    }
}
export function scrolledAxisOf(doc) {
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
export function scrolledOffset(s, axis) {
    if (axis.axis === 'y')
        return Math.max(0, s.scrollTop);
    return axis.negative ? Math.max(0, -s.scrollLeft) : Math.max(0, s.scrollLeft);
}
/** Scroll so the normalized forward offset along the page-turn axis equals `pos`. */
export function scrollScrolledTo(doc, axis, pos, s) {
    const clamped = Math.max(0, pos);
    if (axis.axis === 'y')
        scrollContentTo(doc, s.scrollLeft, clamped);
    else
        scrollContentTo(doc, axis.negative ? -clamped : clamped, s.scrollTop);
}
