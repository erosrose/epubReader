/**
 * Pre-paginated (fixed layout) path: never uses CSS columns or user typography overrides;
 * only reads the XHTML viewport and scales/centers the iframe as a whole (E-1505/E-1506).
 */

export interface BookViewport {
  readonly width: number;
  readonly height: number;
}

export interface FixedScaleResult {
  readonly scale: number;
  readonly left: number;
  readonly top: number;
  readonly hostWidth: number;
  readonly hostHeight: number;
  readonly bookWidth: number;
  readonly bookHeight: number;
}

export function parseViewportMeta(doc: Document): BookViewport | null {
  const metas = doc.getElementsByTagName('meta');
  for (let i = 0; i < metas.length; i++) {
    const meta = metas[i]!;
    const name = (meta.getAttribute('name') ?? '').toLowerCase();
    if (name !== 'viewport') continue;
    const content = meta.getAttribute('content') ?? '';
    const wm = /\bwidth\s*=\s*(\d+(?:\.\d+)?)/i.exec(content);
    const hm = /\bheight\s*=\s*(\d+(?:\.\d+)?)/i.exec(content);
    if (wm && hm) return { width: Number(wm[1]), height: Number(hm[1]) };
  }
  return null;
}

export function applyFixedScale(iframe: HTMLIFrameElement, container: HTMLElement, book: BookViewport): FixedScaleResult {
  const hostWidth = container.clientWidth;
  const hostHeight = container.clientHeight;
  const scale = Math.min(hostWidth / book.width, hostHeight / book.height);
  const left = (hostWidth - book.width * scale) / 2;
  const top = (hostHeight - book.height * scale) / 2;
  container.style.position = 'relative';
  container.style.overflow = 'hidden';
  const cs = getComputedStyle(iframe);
  const borderX = (Number.parseFloat(cs.borderLeftWidth) || 0) + (Number.parseFloat(cs.borderRightWidth) || 0);
  const borderY = (Number.parseFloat(cs.borderTopWidth) || 0) + (Number.parseFloat(cs.borderBottomWidth) || 0);
  iframe.style.position = 'absolute';
  iframe.style.boxSizing = 'border-box';
  iframe.style.width = `${book.width + borderX}px`;
  iframe.style.height = `${book.height + borderY}px`;
  iframe.style.left = `${left}px`;
  iframe.style.top = `${top}px`;
  iframe.style.transformOrigin = 'top left';
  iframe.style.transform = `scale(${scale})`;
  return { scale, left, top, hostWidth, hostHeight, bookWidth: book.width, bookHeight: book.height };
}

export function hasColumnsInjection(doc: Document): boolean {
  if (doc.querySelector('style[data-m0a-pagination]')) return true;
  const check = (el: Element | null): boolean => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    return cs.columnWidth !== 'auto' || cs.columnCount !== 'auto';
  };
  return check(doc.documentElement) || check(doc.body);
}
