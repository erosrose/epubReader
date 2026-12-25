import { makeRect } from "../types/prototype.js";
import { computeViewTransform, contentClientToHost, hostClientToContentClient, transformRect } from "./view-transform.js";
/** Build the ViewTransform for an iframe from host-side metrics only. */
export function transformForIframe(iframe, hostWindow = window) {
    const rect = iframe.getBoundingClientRect();
    const cs = hostWindow.getComputedStyle(iframe);
    return computeViewTransform({
        rectLeft: rect.left,
        rectTop: rect.top,
        rectWidth: rect.width,
        rectHeight: rect.height,
        offsetWidth: iframe.offsetWidth,
        offsetHeight: iframe.offsetHeight,
        clientLeft: iframe.clientLeft,
        clientTop: iframe.clientTop,
        paddingLeft: Number.parseFloat(cs.paddingLeft) || 0,
        paddingTop: Number.parseFloat(cs.paddingTop) || 0
    }, { width: hostWindow.innerWidth, height: hostWindow.innerHeight });
}
export function contentRectsFromRange(range) {
    const rects = [];
    const list = range.getClientRects();
    for (let i = 0; i < list.length; i++) {
        const r = list[i];
        if (r.width <= 0 && r.height <= 0)
            continue;
        rects.push(makeRect('content-client', r.left, r.top, r.width, r.height));
    }
    return rects;
}
export function contentRectsFromSelection(doc) {
    const selection = doc.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed)
        return [];
    return contentRectsFromRange(selection.getRangeAt(0));
}
export function toHostRects(contentRects, transform) {
    return contentRects.map((r) => transformRect(transform, r.left, r.top, r.width, r.height, 'host-client'));
}
export function boundingBox(rects) {
    if (rects.length === 0)
        return null;
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const r of rects) {
        left = Math.min(left, r.left);
        top = Math.min(top, r.top);
        right = Math.max(right, r.right);
        bottom = Math.max(bottom, r.bottom);
    }
    return { left, top, right, bottom };
}
/** Menu anchor in host-client coordinates: center of the selection's top or bottom edge. */
export function anchorPointForRects(rects, placement) {
    const box = boundingBox(rects);
    if (!box)
        throw new Error('Cannot anchor an empty rect list');
    return { x: (box.left + box.right) / 2, y: placement === 'above' ? box.top : box.bottom, space: 'host-client' };
}
export function contentViewportRectInHost(iframe, transform) {
    return transformRect(transform, 0, 0, iframe.clientWidth, iframe.clientHeight, 'host-client');
}
export function clipRectToRect(inner, outer) {
    const left = Math.max(inner.left, outer.left);
    const top = Math.max(inner.top, outer.top);
    const right = Math.min(inner.right, outer.right);
    const bottom = Math.min(inner.bottom, outer.bottom);
    if (right <= left || bottom <= top)
        return null;
    return makeRect(inner.space, left, top, right - left, bottom - top);
}
export function findTextRange(doc, needle) {
    const root = doc.getElementsByTagName('body')[0] ?? doc.documentElement;
    if (!root)
        return null;
    const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
    let node = walker.nextNode();
    while (node) {
        const text = node;
        const idx = text.data.indexOf(needle);
        if (idx >= 0) {
            const range = doc.createRange();
            range.setStart(text, idx);
            range.setEnd(text, idx + needle.length);
            return range;
        }
        node = walker.nextNode();
    }
    return null;
}
export function hostPointToContentPoint(iframe, transform, hostX, hostY, meta) {
    const p = hostClientToContentClient(transform, hostX, hostY);
    return { sectionIndex: meta.sectionIndex, href: meta.href, x: p.x, y: p.y, space: 'content-client' };
}
export function contentPointToHostPoint(transform, point) {
    return contentClientToHost(transform, point.x, point.y);
}
/** Caret lookup from content-client coordinates (already viewport-relative). */
export function caretRangeAtContentPoint(doc, x, y) {
    const d = doc;
    if (typeof d.caretPositionFromPoint === 'function') {
        const pos = d.caretPositionFromPoint(x, y);
        if (pos) {
            const range = doc.createRange();
            range.setStart(pos.offsetNode, pos.offset);
            range.setEnd(pos.offsetNode, pos.offset);
            return range;
        }
    }
    if (typeof d.caretRangeFromPoint === 'function') {
        return d.caretRangeFromPoint(x, y);
    }
    return null;
}
/**
 * Renderer-agnostic hit test: point-in-Range-rect containment in content-client space.
 * Smallest area wins (so an inner annotation beats a larger overlapping one); ties resolve
 * to the later-registered annotation.
 */
export function hitTestAnnotationRanges(entries, point, tolerance = 1) {
    let bestId = null;
    let bestArea = Infinity;
    for (let e = 0; e < entries.length; e++) {
        const entry = entries[e];
        for (const range of entry.ranges) {
            const rects = range.getClientRects();
            for (let i = 0; i < rects.length; i++) {
                const r = rects[i];
                const inside = point.x >= r.left - tolerance &&
                    point.x <= r.right + tolerance &&
                    point.y >= r.top - tolerance &&
                    point.y <= r.bottom + tolerance;
                if (!inside)
                    continue;
                const area = r.width * r.height;
                if (area < bestArea || (area === bestArea && bestId !== null)) {
                    bestArea = area;
                    bestId = entry.id;
                }
            }
        }
    }
    return bestId;
}
