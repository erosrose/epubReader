/**
 * CSS Custom Highlight API renderer: styles ranges via ::highlight() without mutating the
 * content DOM. Fallback (older engines) is the Range geometry overlay.
 */

interface HighlightLike {
  priority?: number;
}

interface HighlightRegistryLike {
  set(name: string, highlight: HighlightLike): void;
  delete(name: string): boolean;
  has(name: string): boolean;
  get(name: string): HighlightLike | undefined;
  clear(): void;
}

interface HighlightCapableWindow extends Window {
  Highlight?: new (...ranges: Range[]) => HighlightLike;
  CSS?: { highlights?: HighlightRegistryLike };
}

interface HighlightCapableDocument {
  defaultView: HighlightCapableWindow | null;
}

export function supportsCssHighlights(win: Window | null): boolean {
  const w = win as HighlightCapableWindow | null;
  return !!w && typeof w.Highlight === 'function' && !!w.CSS?.highlights;
}

function registryOf(doc: Document): HighlightRegistryLike | null {
  const w = (doc as unknown as HighlightCapableDocument).defaultView;
  return w?.CSS?.highlights ?? null;
}

export function styleElementFor(doc: Document, name: string): HTMLStyleElement | null {
  return doc.querySelector(`style[data-m0a-highlight="${name}"]`);
}

export function setCssHighlight(doc: Document, name: string, ranges: readonly Range[], cssText: string): boolean {
  const w = (doc as unknown as HighlightCapableDocument).defaultView;
  const registry = registryOf(doc);
  if (!w || !registry || typeof w.Highlight !== 'function') return false;
  const highlight = new w.Highlight(...ranges);
  registry.set(name, highlight);
  let style = styleElementFor(doc, name);
  if (!style) {
    style = doc.createElement('style');
    style.setAttribute('data-m0a-highlight', name);
    (doc.head ?? doc.documentElement).appendChild(style);
  }
  style.textContent = `::highlight(${name}) { ${cssText} }`;
  return true;
}

export function removeCssHighlight(doc: Document, name: string): void {
  const registry = registryOf(doc);
  registry?.delete(name);
  styleElementFor(doc, name)?.remove();
}

export function hasCssHighlight(doc: Document, name: string): boolean {
  return registryOf(doc)?.has(name) ?? false;
}

export function clearCssHighlights(doc: Document): void {
  registryOf(doc)?.clear();
  doc.querySelectorAll('style[data-m0a-highlight]').forEach((el) => el.remove());
}
