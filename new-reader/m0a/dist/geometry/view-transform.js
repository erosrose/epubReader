export function computeViewTransform(metrics, hostViewport) {
    if (metrics.offsetWidth <= 0 || metrics.offsetHeight <= 0) {
        throw new Error('Iframe has zero layout size; cannot compute ViewTransform');
    }
    const sx = metrics.rectWidth / metrics.offsetWidth;
    const sy = metrics.rectHeight / metrics.offsetHeight;
    const e = metrics.rectLeft + (metrics.clientLeft + metrics.paddingLeft) * sx;
    const f = metrics.rectTop + (metrics.clientTop + metrics.paddingTop) * sy;
    return { matrix: [sx, 0, 0, sy, e, f], hostViewport: { width: hostViewport.width, height: hostViewport.height } };
}
export function contentClientToHost(t, x, y) {
    const [a, b, c, d, e, f] = t.matrix;
    return { x: a * x + c * y + e, y: b * x + d * y + f };
}
export function hostClientToContentClient(t, x, y) {
    const [a, b, c, d, e, f] = t.matrix;
    const det = a * d - b * c;
    if (det === 0)
        throw new Error('Singular ViewTransform matrix');
    const dx = x - e;
    const dy = y - f;
    return { x: (d * dx - c * dy) / det, y: (-b * dx + a * dy) / det };
}
export function transformRect(t, left, top, width, height, space) {
    const p1 = contentClientToHost(t, left, top);
    const p2 = contentClientToHost(t, left + width, top + height);
    const x1 = Math.min(p1.x, p2.x);
    const y1 = Math.min(p1.y, p2.y);
    const x2 = Math.max(p1.x, p2.x);
    const y2 = Math.max(p1.y, p2.y);
    return { space, left: x1, top: y1, right: x2, bottom: y2, width: x2 - x1, height: y2 - y1 };
}
/** Visible region of the layout viewport expressed in layout (host-client) CSS px. */
export function visualViewportVisibleRect(vv) {
    return {
        space: 'host-client',
        left: vv.offsetLeft,
        top: vv.offsetTop,
        right: vv.offsetLeft + vv.width,
        bottom: vv.offsetTop + vv.height,
        width: vv.width,
        height: vv.height
    };
}
/** Layout-viewport point -> screen (visual viewport) coordinates; multiply by inverse scale for unscaled UI. */
export function hostLayoutPointToVisual(x, y, vv) {
    return { x: (x - vv.offsetLeft) * vv.scale, y: (y - vv.offsetTop) * vv.scale, scale: vv.scale };
}
/** Screen (visual viewport) coordinates -> layout-viewport point. */
export function visualPointToHostLayout(x, y, vv) {
    if (vv.scale === 0)
        throw new Error('VisualViewport scale must be non-zero');
    return { x: x / vv.scale + vv.offsetLeft, y: y / vv.scale + vv.offsetTop };
}
export function clampPointToRect(x, y, rect, margin = 0) {
    const minX = rect.left + margin;
    const maxX = rect.right - margin;
    const minY = rect.top + margin;
    const maxY = rect.bottom - margin;
    const cx = Math.min(Math.max(x, minX), Math.max(minX, maxX));
    const cy = Math.min(Math.max(y, minY), Math.max(minY, maxY));
    return { x: cx, y: cy, clampedX: cx !== x, clampedY: cy !== y };
}
