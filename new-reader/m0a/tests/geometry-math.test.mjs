import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeViewTransform,
  contentClientToHost,
  hostClientToContentClient,
  transformRect,
  visualViewportVisibleRect,
  hostLayoutPointToVisual,
  visualPointToHostLayout,
  clampPointToRect
} from '../dist/geometry/view-transform.js';
import { boundingBox, anchorPointForRects, clipRectToRect } from '../dist/geometry/selection.js';
import { makeRect } from '../dist/types/prototype.js';

const metrics = (overrides = {}) => ({
  rectLeft: 100,
  rectTop: 50,
  rectWidth: 400,
  rectHeight: 300,
  offsetWidth: 800,
  offsetHeight: 600,
  clientLeft: 0,
  clientTop: 0,
  paddingLeft: 0,
  paddingTop: 0,
  ...overrides
});

test('uniform scale transform maps content-client to host-client', () => {
  const t = computeViewTransform(metrics(), { width: 1000, height: 800 });
  assert.deepEqual(t.matrix, [0.5, 0, 0, 0.5, 100, 50]);
  assert.deepEqual(t.hostViewport, { width: 1000, height: 800 });
  assert.deepEqual(contentClientToHost(t, 0, 0), { x: 100, y: 50 });
  assert.deepEqual(contentClientToHost(t, 200, 100), { x: 200, y: 100 });
  assert.deepEqual(hostClientToContentClient(t, 200, 100), { x: 200, y: 100 });
});

test('border + padding offsets are scaled into the matrix translation', () => {
  const t = computeViewTransform(
    metrics({ rectLeft: 100, rectTop: 50, rectWidth: 400, rectHeight: 150, clientLeft: 2, clientTop: 3, paddingLeft: 6, paddingTop: 5 }),
    { width: 1000, height: 800 }
  );
  assert.deepEqual(t.matrix, [0.5, 0, 0, 0.25, 104, 52]);
  assert.deepEqual(contentClientToHost(t, 0, 0), { x: 104, y: 52 });
  // A content-client point at the iframe's content-box origin maps to border + client + padding.
  assert.deepEqual(hostClientToContentClient(t, 104, 52), { x: 0, y: 0 });
});

test('translation-only transform (fixed layout 1:1) round-trips', () => {
  const t = computeViewTransform(
    metrics({ rectLeft: 12, rectTop: 34, rectWidth: 800, rectHeight: 1200, offsetWidth: 800, offsetHeight: 1200 }),
    { width: 1024, height: 1300 }
  );
  assert.deepEqual(t.matrix, [1, 0, 0, 1, 12, 34]);
  assert.deepEqual(contentClientToHost(t, 5, 7), { x: 17, y: 41 });
  assert.deepEqual(hostClientToContentClient(t, 17, 41), { x: 5, y: 7 });
});

test('inverse round-trips arbitrary points within float tolerance', () => {
  const t = computeViewTransform(
    metrics({ rectLeft: 33.5, rectTop: -12.25, rectWidth: 517.3, rectHeight: 389.7, offsetWidth: 801, offsetHeight: 599, clientLeft: 1, clientTop: 1, paddingLeft: 4, paddingTop: 3 }),
    { width: 1280, height: 720 }
  );
  for (const [x, y] of [[0, 0], [1.5, 2.5], [123.4, 567.8], [-20, 900], [800, 600]]) {
    const h = contentClientToHost(t, x, y);
    const back = hostClientToContentClient(t, h.x, h.y);
    assert.ok(Math.abs(back.x - x) < 1e-9, `x roundtrip ${back.x} vs ${x}`);
    assert.ok(Math.abs(back.y - y) < 1e-9, `y roundtrip ${back.y} vs ${y}`);
  }
});

test('zero layout size and singular matrix throw', () => {
  assert.throws(() => computeViewTransform(metrics({ offsetWidth: 0 }), { width: 100, height: 100 }));
  assert.throws(() => computeViewTransform(metrics({ offsetHeight: 0 }), { width: 100, height: 100 }));
  assert.throws(() => hostClientToContentClient({ matrix: [0, 0, 0, 0, 0, 0], hostViewport: { width: 1, height: 1 } }, 1, 1));
});

test('transformRect returns normalized host-client rect with space tag', () => {
  const t = computeViewTransform(metrics(), { width: 1000, height: 800 });
  const r = transformRect(t, 10, 20, 100, 40, 'host-client');
  assert.deepEqual(r, { space: 'host-client', left: 105, top: 60, right: 155, bottom: 80, width: 50, height: 20 });
  // negative dims normalize
  const r2 = transformRect(t, 110, 60, -100, -40, 'host-client');
  assert.equal(r2.left, 105);
  assert.equal(r2.top, 60);
});

test('VisualViewport mapping is a separate clamp/transform step', () => {
  const vv = { scale: 2, offsetLeft: 40, offsetTop: 30, width: 300, height: 500 };
  const visible = visualViewportVisibleRect(vv);
  assert.deepEqual(visible, { space: 'host-client', left: 40, top: 30, right: 340, bottom: 530, width: 300, height: 500 });
  const screen = hostLayoutPointToVisual(100, 80, vv);
  assert.deepEqual(screen, { x: 120, y: 100, scale: 2 });
  assert.deepEqual(visualPointToHostLayout(120, 100, vv), { x: 100, y: 80 });
  assert.throws(() => visualPointToHostLayout(1, 1, { ...vv, scale: 0 }));
});

test('clampPointToRect clamps with margin and reports clamps', () => {
  const rect = makeRect('host-client', 0, 0, 100, 50);
  assert.deepEqual(clampPointToRect(50, 25, rect), { x: 50, y: 25, clampedX: false, clampedY: false });
  assert.deepEqual(clampPointToRect(-10, 80, rect), { x: 0, y: 50, clampedX: true, clampedY: true });
  assert.deepEqual(clampPointToRect(-10, 80, rect, 5), { x: 5, y: 45, clampedX: true, clampedY: true });
  assert.deepEqual(clampPointToRect(500, 500, rect, 5), { x: 95, y: 45, clampedX: true, clampedY: true });
});

test('boundingBox, anchorPointForRects and clipRectToRect', () => {
  const rects = [
    makeRect('host-client', 10, 20, 30, 10),
    makeRect('host-client', 50, 40, 20, 10)
  ];
  assert.deepEqual(boundingBox(rects), { left: 10, top: 20, right: 70, bottom: 50 });
  assert.equal(boundingBox([]), null);
  assert.throws(() => anchorPointForRects([], 'above'));
  assert.deepEqual(anchorPointForRects(rects, 'above'), { x: 40, y: 20, space: 'host-client' });
  assert.deepEqual(anchorPointForRects(rects, 'below'), { x: 40, y: 50, space: 'host-client' });

  const outer = makeRect('host-client', 0, 0, 50, 50);
  const inner = makeRect('host-client', 30, 30, 40, 40);
  assert.deepEqual(clipRectToRect(inner, outer), makeRect('host-client', 30, 30, 20, 20));
  assert.equal(clipRectToRect(makeRect('host-client', 60, 60, 5, 5), outer), null);
});
