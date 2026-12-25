/**
 * Shared browser harness utilities for the M0a V2–V6 checks.
 * The page is served by scripts/run-browser-checks.mjs from 127.0.0.1 only.
 */
export async function nextFrame(win = window) {
  await new Promise((resolve) => win.requestAnimationFrame(() => win.requestAnimationFrame(resolve)));
}

export async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export async function fetchEpubSource(name) {
  const response = await fetch(`/fixtures/epub/${name}.epub`);
  if (!response.ok) throw new Error(`fetch ${name}.epub failed: HTTP ${response.status}`);
  return { type: 'arrayBuffer', data: await response.arrayBuffer() };
}

export async function fetchVectors() {
  const response = await fetch('/fixtures/probe/vectors.json');
  if (!response.ok) throw new Error(`fetch vectors.json failed: HTTP ${response.status}`);
  return response.json();
}

export function readFileAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export function createHost(options = {}) {
  const {
    width = 640,
    height = 480,
    border = 0,
    left = 12,
    top = 12,
    position = 'relative',
    className = 'host'
  } = options;
  const stage = document.getElementById('stage');
  const host = document.createElement('div');
  host.className = className;
  host.style.position = position;
  if (position !== 'relative') {
    host.style.left = `${left}px`;
    host.style.top = `${top}px`;
  }
  host.style.width = `${width}px`;
  host.style.height = `${height}px`;
  host.style.borderWidth = `${border}px`;
  host.style.borderStyle = border > 0 ? 'solid' : 'none';
  host.style.borderColor = '#444';
  host.style.boxSizing = border > 0 ? 'border-box' : 'content-box';
  stage.appendChild(host);
  return host;
}

export function destroyHost(host) {
  try { host.remove(); } catch { /* ignore */ }
}

function approxEqual(a, b, tolerance) {
  return Math.abs(a - b) <= tolerance;
}

export function rectDiff(a, b) {
  return {
    left: a.left - b.left,
    top: a.top - b.top,
    right: a.right - b.right,
    bottom: a.bottom - b.bottom,
    width: a.width - b.width,
    height: a.height - b.height
  };
}

export function maxAbsRectError(a, b) {
  const d = rectDiff(a, b);
  return Math.max(Math.abs(d.left), Math.abs(d.top), Math.abs(d.right), Math.abs(d.bottom));
}

export function makeRecorder(suite) {
  const checks = [];
  let failed = 0;
  const record = (id, pass, detail) => {
    if (!pass) failed++;
    checks.push({ id, pass, detail });
    const line = `${pass ? 'PASS' : 'FAIL'} ${suite} :: ${id}${detail !== undefined ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`;
    const out = document.getElementById('out');
    if (out) out.textContent += line + '\n';
  };
  return { checks, record, failed: () => failed };
}

export async function runSuite(name, options = {}) {
  const out = document.getElementById('out');
  if (out) out.textContent = '';
  const status = document.getElementById('status');
  if (status) status.textContent = `running ${name}…`;
  try {
    let mod;
    if (name === 'probe' || name === 'v6') mod = await import('./probe.mjs');
    else if (name === 'v2' || name === 'render') mod = await import('./render.mjs');
    else if (name === 'v3' || name === 'pagination') mod = await import('./pagination.mjs');
    else if (name === 'v4' || name === 'geometry') mod = await import('./geometry.mjs');
    else if (name === 'v5' || name === 'highlight') mod = await import('./highlight.mjs');
    else if (name === 'v7' || name === 'selection') mod = await import('./selection.mjs');
    else throw new Error(`unknown suite: ${name}`);
    const ctx = {
      browser: options.browser ?? 'unknown',
      shot: async (label) => {
        if (typeof window.__m0aShot === 'function') await window.__m0aShot(label);
      },
      nextFrame,
      sleep
    };
    const result = await mod.run(ctx);
    if (status) status.textContent = `${name}: ${result.failed === 0 ? 'PASS' : 'FAIL'} (${result.passed}/${result.checks.length})`;
    return result;
  } catch (error) {
    const message = String(error?.stack ?? error);
    if (status) status.textContent = `${name}: ERROR`;
    return { suite: name, checks: [{ id: 'suite', pass: false, detail: message }], passed: 0, failed: 1, error: message };
  }
}

export { approxEqual };
/** Start a suite without awaiting it in the evaluate: results land in window.__m0aSlot[name].
 *  Child-iframe navigations during reader.open can transiently destroy the evaluate context
 *  while the parent document stays alive; the runner polls the slot instead of awaiting a
 *  long evaluate. */
function runSuiteToSlot(name, options = {}) {
  window.__m0aSlot = window.__m0aSlot || {};
  window.__m0aSlot[name] = { status: 'pending', startedAt: Date.now() };
  runSuite(name, options).then(
    (result) => {
      window.__m0aSlot[name] = { status: 'done', result, finishedAt: Date.now() };
    },
    (error) => {
      window.__m0aSlot[name] = { status: 'error', error: String(error?.stack ?? error), finishedAt: Date.now() };
    }
  );
  return true;
}

window.__m0a = { runSuite, runSuiteToSlot };
