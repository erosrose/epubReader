/**
 * CSS Custom Highlight API renderer: styles ranges via ::highlight() without mutating the
 * content DOM. Fallback (older engines) is the Range geometry overlay.
 */
export function supportsCssHighlights(win) {
    const w = win;
    return !!w && typeof w.Highlight === 'function' && !!w.CSS?.highlights;
}
function registryOf(doc) {
    const w = doc.defaultView;
    return w?.CSS?.highlights ?? null;
}
export function styleElementFor(doc, name) {
    return doc.querySelector(`style[data-m0a-highlight="${name}"]`);
}
export function setCssHighlight(doc, name, ranges, cssText) {
    const w = doc.defaultView;
    const registry = registryOf(doc);
    if (!w || !registry || typeof w.Highlight !== 'function')
        return false;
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
export function removeCssHighlight(doc, name) {
    const registry = registryOf(doc);
    registry?.delete(name);
    styleElementFor(doc, name)?.remove();
}
export function hasCssHighlight(doc, name) {
    return registryOf(doc)?.has(name) ?? false;
}
export function clearCssHighlights(doc) {
    registryOf(doc)?.clear();
    doc.querySelectorAll('style[data-m0a-highlight]').forEach((el) => el.remove());
}
