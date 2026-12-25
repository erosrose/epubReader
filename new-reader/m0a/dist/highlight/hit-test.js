import { hitTestAnnotationRanges } from "../geometry/selection.js";
/** Shared, renderer-agnostic hit test for both CSS Highlight and overlay backends. */
export function hitTest(point, entries) {
    return hitTestAnnotationRanges(entries, point);
}
export function contentPoint(sectionIndex, href, x, y) {
    return { sectionIndex, href, x, y, space: 'content-client' };
}
