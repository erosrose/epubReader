import type { ContentPoint } from '../types/prototype.ts';
import type { AnnotationRangeEntry } from '../geometry/selection.ts';
import { hitTestAnnotationRanges } from '../geometry/selection.ts';

/** Shared, renderer-agnostic hit test for both CSS Highlight and overlay backends. */
export function hitTest(point: ContentPoint, entries: readonly AnnotationRangeEntry[]): string | null {
  return hitTestAnnotationRanges(entries, point);
}

export function contentPoint(sectionIndex: string, href: string, x: number, y: number): ContentPoint {
  return { sectionIndex, href, x, y, space: 'content-client' };
}
