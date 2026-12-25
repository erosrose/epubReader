import { clipRectToRect, contentRectsFromRange, contentViewportRectInHost, toHostRects, transformForIframe } from "../geometry/selection.js";
/**
 * Range geometry overlay renderer (host side, never inside content DOM).
 * Rectangles are clipped to the iframe content viewport, so off-screen columns/pages do not
 * paint stray boxes in the host overlay.
 */
export class OverlayRenderer {
    layer;
    iframe;
    entries = [];
    lastRects = [];
    constructor(hostDocument, iframe) {
        this.iframe = iframe;
        this.layer = hostDocument.createElement('div');
        this.layer.setAttribute('data-m0a-overlay', '1');
        this.layer.style.position = 'fixed';
        this.layer.style.left = '0';
        this.layer.style.top = '0';
        this.layer.style.width = '100%';
        this.layer.style.height = '100%';
        this.layer.style.pointerEvents = 'none';
        this.layer.style.zIndex = '2147483000';
        this.layer.style.overflow = 'hidden';
        hostDocument.body.appendChild(this.layer);
    }
    setEntries(entries) {
        this.entries = entries;
        this.render();
    }
    render() {
        this.layer.replaceChildren();
        this.lastRects = [];
        const doc = this.iframe.contentDocument;
        if (!doc)
            return;
        const transform = transformForIframe(this.iframe, window);
        const clip = contentViewportRectInHost(this.iframe, transform);
        for (const entry of this.entries) {
            for (const range of entry.ranges) {
                const hostRects = toHostRects(contentRectsFromRange(range), transform);
                for (const hostRect of hostRects) {
                    const clipped = clipRectToRect(hostRect, clip);
                    if (!clipped)
                        continue;
                    this.lastRects.push(clipped);
                    const div = this.layer.ownerDocument.createElement('div');
                    div.setAttribute('data-m0a-overlay-id', entry.id);
                    div.style.position = 'absolute';
                    div.style.left = `${clipped.left}px`;
                    div.style.top = `${clipped.top}px`;
                    div.style.width = `${clipped.width}px`;
                    div.style.height = `${clipped.height}px`;
                    div.style.background = entry.color;
                    div.style.borderRadius = '2px';
                    div.style.pointerEvents = 'none';
                    div.style.boxSizing = 'border-box';
                    this.layer.appendChild(div);
                }
            }
        }
    }
    rects() {
        return this.lastRects;
    }
    elementCount() {
        return this.layer.childElementCount;
    }
    clear() {
        this.entries = [];
        this.lastRects = [];
        this.layer.replaceChildren();
    }
    destroy() {
        this.clear();
        this.layer.remove();
    }
}
