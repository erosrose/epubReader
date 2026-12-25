/**
 * Wait two animation frames. Sandboxed iframes without `allow-scripts` may never deliver their
 * own rAF callbacks in some Chromium builds, so race the iframe window against the host window.
 */
export function nextFrame(win: Window): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };
    try {
      win.requestAnimationFrame(() => win.requestAnimationFrame(done));
    } catch {
      done();
      return;
    }
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => window.requestAnimationFrame(done));
    } else {
      done();
    }
  });
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export interface StableLayoutResult {
  readonly fontsStatus: string;
  readonly imageCount: number;
  readonly imagesLoaded: number;
  /** Number of embedded fonts reported loaded by document.fonts (when supported). */
  readonly fontsLoaded: number;
}

function fontsReady(doc: Document, timeoutMs: number): Promise<void> {
  const fonts = doc.fonts;
  if (!fonts || !fonts.ready || typeof fonts.ready.then !== 'function') return Promise.resolve();
  return Promise.race([fonts.ready.then(() => undefined, () => undefined), delay(timeoutMs)]);
}

/** Wait for every <img> in the document to finish loading or fail (or time out). */
async function waitForImages(doc: Document, timeoutMs: number): Promise<void> {
  const images = Array.from(doc.images ?? []);
  const waited = images.map(
    (img) =>
      new Promise<void>((resolve) => {
        if (img.complete) {
          resolve();
          return;
        }
        let done = false;
        const finish = (): void => {
          if (done) return;
          done = true;
          img.removeEventListener('load', finish);
          img.removeEventListener('error', finish);
          resolve();
        };
        img.addEventListener('load', finish, { once: true });
        img.addEventListener('error', finish, { once: true });
        window.setTimeout(finish, timeoutMs);
      })
  );
  await Promise.race([Promise.all(waited), delay(timeoutMs + 50)]);
}

/**
 * Wait for fonts and images before measuring pagination (E-1506/评审 B2).
 *
 * Late-loaded fonts: a @font-face declared in the publisher CSS may stay "unloaded" until used
 * (or its file may download after load). We therefore (a) ask document.fonts to load every
 * declared face, (b) resolve once faces settle, and (c) when a face is still loading/unloaded
 * (e.g. a FontFace registered by the host after load) wait for loadingdone/loadingerror or for
 * the declared face status to become loaded/error, bounded by `timeoutMs`.
 */
export async function waitForStableLayout(doc: Document, timeoutMs = 3000): Promise<StableLayoutResult> {
  const win = doc.defaultView;
  const fonts = doc.fonts;
  const deadline = Date.now() + timeoutMs;
  const waitFontsSettled = async (): Promise<void> => {
    if (!fonts) return;
    // `FontFaceSet.status` is 'loading' while any face is loading; in engines that do not
    // surface per-face events this still settles once the face finishes.
    while (fonts.status === 'loading' && Date.now() < deadline) {
      if (win) await nextFrame(win);
      else await delay(16);
    }
    if (win) await nextFrame(win);
  };
  if (fonts) {
    await fontsReady(doc, Math.max(0, deadline - Date.now()));
    // Layout after fonts.ready triggers loading of declared-but-unrequested @font-face rules;
    // wait for those (and for any host-added FontFace that is still loading).
    if (win) await nextFrame(win);
    await waitFontsSettled();
    await fontsReady(doc, Math.max(0, deadline - Date.now()));
  }
  await waitForImages(doc, Math.max(0, deadline - Date.now()));
  if (win) await nextFrame(win);
  // A face registered by the host right after load may only start loading on this layout pass.
  if (fonts) {
    await waitFontsSettled();
    await fontsReady(doc, Math.max(0, deadline - Date.now()));
    if (win) await nextFrame(win);
  }
  let fontsLoaded = 0;
  let fontsStatus = 'unsupported';
  if (fonts) {
    fontsStatus = fonts.status;
    try {
      fonts.forEach(() => {
        fontsLoaded++;
      });
    } catch {
      fontsLoaded = 0;
    }
  }
  const images = Array.from(doc.images ?? []);
  const imagesLoaded = images.filter((img) => img.complete && img.naturalWidth > 0).length;
  return { fontsStatus, imageCount: images.length, imagesLoaded, fontsLoaded };
}

/**
 * Re-measure pagination after content that settles after the first measurement (late fonts,
 * late images). Polls `measure` on animation frames until the measured key is stable for
 * `stableFrames` consecutive frames or `timeoutMs` elapses; returns the final value, the number
 * of observed changes and whether it settled.
 */
export async function remeasureWhenStable<T>(
  doc: Document,
  measure: () => T,
  keyOf: (value: T) => string,
  options: { readonly timeoutMs?: number; readonly stableFrames?: number } = {}
): Promise<{ readonly value: T; readonly changes: number; readonly settled: boolean; readonly waitedMs: number }> {
  const win = doc.defaultView;
  const timeoutMs = options.timeoutMs ?? 3000;
  const stableFrames = options.stableFrames ?? 2;
  const start = Date.now();
  const deadline = start + timeoutMs;
  let value = measure();
  let key = keyOf(value);
  let changes = 0;
  let stable = 0;
  let settled = false;
  while (Date.now() < deadline) {
    if (win) await nextFrame(win);
    else await delay(16);
    const next = measure();
    const nextKey = keyOf(next);
    if (nextKey !== key) {
      changes++;
      stable = 0;
    } else {
      stable++;
    }
    value = next;
    key = nextKey;
    if (stable >= stableFrames) {
      settled = true;
      break;
    }
  }
  return { value, changes, settled, waitedMs: Date.now() - start };
}
