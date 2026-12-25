/**
 * Browser-side reader factory (prototype subset of interfaces.draft.ts v1.2 §10).
 *
 * `open({ source, container, config })` opens the book, mounts the first spine section into a
 * sandboxed iframe (sandbox="allow-same-origin" only, never allow-scripts), then selects one of
 * the three mutually exclusive pagination paths (review B2):
 *   - reflowable + paginated  → native CSS multi-column
 *   - reflowable + scrolled   → native overflow scrolling
 *   - pre-paginated / viewport meta → fixed-layout scaling (never columns)
 */
import { openBookImpl } from "../book/open-book.js";
import { createEventBus } from "../state/event-bus.js";
import { readerError } from "../errors.js";
import { loadSandboxedIframe, normalizeArchivePath, prepareDocument, mimeForPath } from "../render/transport.js";
import { cfiFromTextNode, rangeFromCfiLite, resolveCfiLite } from "../render/cfi-lite.js";
import { applyColumnsPagination, columnAxisOf, columnPageForRect, columnPageForRectAt, currentColumnPage, DEFAULT_MIN_SPREAD_WIDTH, goToColumnPage, measureColumns, removePagination, resolveTwoPageSpread, spreadCountOf, spreadForPhysicalPage, spreadPagesOf, spreadPhysicalStart } from "../layout/columns.js";
import { applyScrolledMode, measureScrolled, scrollContentTo, scrolledAxisOf, scrolledOffset, scrollScrolledTo } from "../layout/scrolled.js";
import { applyFixedScale, hasColumnsInjection, parseViewportMeta } from "../layout/fixed.js";
import { nextFrame, waitForStableLayout } from "../layout/measure.js";
import { anchorPointForRects, boundingBox, contentPointToHostPoint, contentRectsFromRange, hitTestAnnotationRanges, toHostRects, transformForIframe } from "../geometry/selection.js";
import { makeRect } from "../types/prototype.js";
import { clearCssHighlights, hasCssHighlight, removeCssHighlight, setCssHighlight, supportsCssHighlights } from "../highlight/css-highlight.js";
import { OverlayRenderer } from "../highlight/overlay.js";
const DEFAULT_THEMES = [
    { name: 'default', definition: { foreground: '#1a1a1a', background: '#ffffff' } },
    { name: 'sepia', definition: { foreground: '#3b2f2f', background: '#f4ecd8' } },
    { name: 'dark', definition: { foreground: '#e6e6e6', background: '#1b1b1b' } }
];
function resolveContainer(container) {
    if (typeof container !== 'string')
        return container;
    const el = document.querySelector(container);
    if (!el)
        throw readerError('OPEN_FAILED', `Reader container not found: ${container}`);
    return el;
}
function bytesToUint8(buffer) {
    return new Uint8Array(buffer);
}
/** Build the resource map transport.prepareDocument needs from decoded docs + archive bytes. */
async function buildResources(book) {
    const resources = new Map();
    for (const [path, text] of book.documents) {
        resources.set(normalizeArchivePath(path), { text });
    }
    const manifestMime = new Map();
    for (const item of Object.values(book.summary.manifest)) {
        manifestMime.set(normalizeArchivePath(item.href), item.mediaType);
    }
    // Stylesheets, images and fonts referenced by documents need not be declared in the OPF
    // manifest, so iterate every archive entry as well (manifest entries cover OPF-only sources).
    const candidates = new Set();
    for (const path of book.archivePaths ?? [])
        candidates.add(path);
    for (const path of manifestMime.keys())
        candidates.add(path);
    for (const path of book.summary.spine.map((s) => s.href))
        candidates.add(path);
    for (const raw of candidates) {
        const path = normalizeArchivePath(raw);
        if (path === '' || path.endsWith('/'))
            continue;
        if (resources.has(path))
            continue;
        try {
            const bytes = bytesToUint8(await book.load(path));
            const mime = manifestMime.get(path) ?? mimeForPath(path);
            resources.set(path, { bytes, mime });
        }
        catch {
            // Missing non-text resources are reported by prepareDocument warnings.
        }
    }
    return resources;
}
class ReaderImpl {
    book;
    container;
    iframe;
    events;
    themes;
    annotations;
    selection;
    effectiveLayout;
    declaredLayout;
    layoutBasis;
    viewportMeta;
    bus = createEventBus();
    prepared;
    sectionIndex;
    sectionHref;
    _flow;
    _pagination = null;
    _spread = 'none';
    _spreadMinWidth;
    _twoPageSpread = false;
    _layoutBusy = false;
    _layoutSig = null;
    _fontPollRunning = false;
    _remeasureScheduled = false;
    _remeasureInFlight = false;
    _remeasurePending = false;
    _navChain = Promise.resolve();
    selectionBus = createEventBus();
    selectionActions = new Map();
    selectionEnabled = true;
    selectionOpen = false;
    selectionRevision = 0;
    selectionSeq = 0;
    selectionCtx = null;
    selectionAbort = null;
    selectionRange = null;
    selectionKey = null;
    selectionSuppressNative = false;
    _direction;
    /** Set only when the caller explicitly chose a direction (config or setDirection). */
    _directionOverride;
    _lastLocation = null;
    _scrolled = null;
    /**
     * Scrolled mode: leading-edge offset (px, relative to the viewport) of the visible text anchor
     * whose CFI is reported as the scrolled location. Kept across reflows so applyRendition can put
     * the same text back at the same viewport position (no reliance on engine scroll anchoring).
     */
    _scrolledAnchorOffset = null;
    _fixed = null;
    _hasColumns = false;
    columnsOptions = null;
    overlay;
    themeSheets = new Map();
    registeredThemes = new Map();
    themeName = null;
    fontSize = null;
    fontFamily = null;
    lineHeight = null;
    fontOverrideCss = null;
    annotationsVisible = true;
    readOnlySelection = null;
    annotationControllerRef = null;
    annotationsRender = null;
    disposed = false;
    disposePromise = null;
    preparePromise = null;
    listenerCleanups = [];
    constructor(init) {
        this.book = init.book;
        this.container = init.container;
        this.prepared = init.prepared;
        this.iframe = init.iframe;
        this.sectionIndex = init.sectionIndex;
        this.sectionHref = init.sectionHref;
        this.events = this.bus.bus;
        this.declaredLayout = init.book.summary.layout;
        this._flow = init.options.flow ?? 'paginated';
        this._direction = init.options.direction ?? init.book.summary.direction;
        this._directionOverride = init.options.direction ?? null;
        this._spread = init.options.spread ?? 'none';
        this._spreadMinWidth = init.options.minSpreadWidth ?? DEFAULT_MIN_SPREAD_WIDTH;
        for (const theme of [...DEFAULT_THEMES, ...(init.options.themes ?? [])])
            this.registeredThemes.set(theme.name, theme);
        this.themeName = init.options.theme ?? 'default';
        const doc = this.requireDoc();
        const viewport = parseViewportMeta(doc);
        this.viewportMeta = viewport;
        if (this.declaredLayout === 'pre-paginated') {
            this.effectiveLayout = 'pre-paginated';
            this.layoutBasis = 'opf rendition:layout=pre-paginated';
        }
        else if (viewport) {
            // The fixture fixed.epub declares rendition:layout=reflowable in the OPF but ships a
            // fixed-size viewport meta on the chapter; viewport meta is the authoritative fixed signal.
            this.effectiveLayout = 'pre-paginated';
            this.layoutBasis = `chapter meta viewport ${viewport.width}x${viewport.height} (opf rendition:layout=${this.declaredLayout})`;
        }
        else {
            this.effectiveLayout = 'reflowable';
            this.layoutBasis = `opf rendition:layout=${this.declaredLayout}; no viewport meta`;
        }
        this.overlay = new OverlayRenderer(document, this.iframe);
        this.themes = this.createThemes();
        this.annotations = this.createAnnotations();
        this.selection = this.createSelection();
        if (init.options.layoutSettings) {
            this.fontSize = init.options.layoutSettings.fontSize ?? null;
            this.fontFamily = init.options.layoutSettings.fontFamily ?? null;
            this.lineHeight = init.options.layoutSettings.lineHeight ?? null;
        }
        doc.addEventListener('selectionchange', this.onNativeSelectionChange);
        this.listenerCleanups.push(() => {
            try {
                doc.removeEventListener('selectionchange', this.onNativeSelectionChange);
            }
            catch { /* ignore */ }
        });
        if (typeof document !== 'undefined') {
            document.addEventListener('pointerdown', this.onHostPointerDown, true);
            document.addEventListener('mousedown', this.onHostPointerDown, true);
            this.listenerCleanups.push(() => {
                try {
                    document.removeEventListener('pointerdown', this.onHostPointerDown, true);
                    document.removeEventListener('mousedown', this.onHostPointerDown, true);
                }
                catch { /* ignore */ }
            });
        }
        this.startFontPoll();
        this.startSelectionPoll();
    }
    /**
     * Selection watcher: WebKit does not deliver `selectionchange` inside sandboxed iframes for
     * programmatic Selection changes (probed), so a light rAF poll mirrors the live native
     * selection into a SelectionContext (and detects clearing) in every engine.
     */
    startSelectionPoll() {
        if (this._selectionPollRunning)
            return;
        this._selectionPollRunning = true;
        const loop = async () => {
            try {
                while (!this.disposed) {
                    const win = this.iframe.contentWindow;
                    if (!win)
                        break;
                    await nextFrame(win);
                    if (this.disposed || this._layoutBusy)
                        continue;
                    this.syncSelectionFromNative();
                }
            }
            catch { /* ignore */ }
            this._selectionPollRunning = false;
        };
        void loop();
    }
    /** M0a host-blank click: a pointer press outside the content iframe clears the selection. */
    onHostPointerDown = (event) => {
        if (this.disposed)
            return;
        if (event.target === this.iframe)
            return;
        if (this.selectionCtx && this.selectionCtx.isAlive())
            this.clearSelection();
    };
    onNativeSelectionChange = () => {
        if (this.disposed || this.selectionSuppressNative)
            return;
        queueMicrotask(() => {
            if (this.disposed || this.selectionSuppressNative)
                return;
            this.syncSelectionFromNative();
        });
    };
    requireDoc() {
        if (this.disposed)
            throw readerError('DISPOSED', 'Reader has been disposed');
        const doc = this.iframe.contentDocument;
        if (!doc || !doc.documentElement)
            throw readerError('OPEN_FAILED', 'Sandboxed iframe document is not available');
        return doc;
    }
    currentLocationFromState() {
        const doc = this.requireDoc();
        if (this.effectiveLayout === 'pre-paginated') {
            this._scrolledAnchorOffset = null;
            return { index: this.sectionIndex, href: this.sectionHref, cfi: 'cfi-lite:/|0:0', page: 0, totalPages: 1, percentage: 0 };
        }
        if (this._flow === 'paginated') {
            this._scrolledAnchorOffset = null;
            const m = this._pagination;
            const two = this._twoPageSpread;
            const physicalTotal = m?.pageCount ?? 1;
            const physical = this.columnsOptions ? currentColumnPage(doc, this.columnsOptions) : 0;
            const page = spreadForPhysicalPage(physical, physicalTotal, two);
            const total = spreadCountOf(physicalTotal, two);
            let cfi = null;
            if (m) {
                const pages = spreadPagesOf(page, physicalTotal, two);
                const startPage = pages[0] ?? 0;
                const endPage = pages[pages.length - 1] ?? startPage;
                // The spread's first physical page boundary wins; otherwise the first boundary inside the
                // spread, otherwise the last boundary at or before the spread so display(cfi) stays in it.
                const exact = m.boundaries.find((b) => b.page === startPage);
                const within = m.boundaries.find((b) => b.page >= startPage && b.page <= endPage);
                const before = m.boundaries.filter((b) => b.page <= endPage).at(-1);
                cfi = (exact ?? within ?? before)?.cfi ?? null;
            }
            return {
                index: this.sectionIndex,
                href: this.sectionHref,
                cfi,
                page,
                totalPages: total,
                percentage: total <= 1 ? 0 : Math.min(1, page / (total - 1))
            };
        }
        const s = measureScrolled(doc);
        // RTL horizontal-tb text scrolls along the vertical block axis; only vertical writing modes
        // overflow along the horizontal (negative-scrollLeft) axis.
        const axis = scrolledAxisOf(doc);
        const scrollOnX = axis.axis === 'x';
        const scrollPos = scrolledOffset(s, axis);
        const viewExtent = Math.max(1, scrollOnX ? s.clientWidth : s.clientHeight);
        const scrollExtent = scrollOnX ? s.scrollWidth : s.scrollHeight;
        const total = Math.max(1, Math.ceil(scrollExtent / viewExtent));
        const page = Math.min(total - 1, Math.max(0, Math.round(scrollPos / viewExtent)));
        let anchor = null;
        try {
            anchor = findScrolledAnchor(doc, s, axis);
        }
        catch {
            anchor = null;
        }
        this._scrolledAnchorOffset = anchor ? anchor.offset : null;
        return {
            index: this.sectionIndex,
            href: this.sectionHref,
            cfi: anchor ? anchor.cfi : null,
            page,
            totalPages: total,
            percentage: scrollExtent - viewExtent > 1 ? Math.min(1, scrollPos / (scrollExtent - viewExtent)) : 0
        };
    }
    commitLocation() {
        const loc = this.currentLocationFromState();
        this._lastLocation = loc;
        // Overlay rects are computed from live Range client rects, so they must be re-projected after
        // any navigation (page turn / scroll) as well as after layout changes (applyRendition).
        try {
            this.annotationsRender?.();
        }
        catch { /* disposed or detached */ }
        this.bus.emit('rendition:displayed', loc);
        return loc;
    }
    pagination() {
        return this._pagination;
    }
    scrolled() {
        return this._scrolled;
    }
    fixed() {
        return this._fixed;
    }
    get hasColumns() {
        return this._hasColumns;
    }
    get flow() {
        return this._flow;
    }
    /**
     * Late-font / late-image watch (V3 round 4). Engines differ: Chromium fires `loadingdone` for
     * FontFaceSet.add(face); WebKit fires neither loading nor loadingdone although the face still
     * activates and reflows. The watcher therefore combines the font events with a bounded rAF poll
     * of document.fonts (status/loaded count) and the measured layout signature; when a late face
     * or image changes the layout the rendition is re-applied anchored at the current CFI so the
     * location keeps pointing at the same text (page numbers may change).
     */
    layoutSignature(doc) {
        if (this.effectiveLayout === 'pre-paginated')
            return 'fixed';
        return `${this._flow === 'paginated' ? 'p' : 's'}:${doc.documentElement.scrollWidth}:${doc.documentElement.scrollHeight}`;
    }
    fontsSnapshot(doc) {
        const fonts = doc.fonts;
        if (!fonts)
            return 'none';
        let loaded = 0;
        let total = 0;
        try {
            fonts.forEach(() => {
                total++;
            });
            fonts.forEach((face) => {
                if (face.status === 'loaded')
                    loaded++;
            });
        }
        catch {
            return `err:${fonts.status}`;
        }
        return `${fonts.status}:${loaded}/${total}`;
    }
    _lastFontsSnapshot = null;
    _selectionPollRunning = false;
    startFontPoll() {
        const doc = this.iframe.contentDocument;
        if (!doc || this._fontPollRunning)
            return;
        const fonts = doc.fonts;
        const onFonts = () => {
            this.scheduleRemeasure();
        };
        if (fonts && typeof fonts.addEventListener === 'function') {
            fonts.addEventListener('loadingdone', onFonts);
            fonts.addEventListener('loadingerror', onFonts);
            this.listenerCleanups.push(() => {
                try {
                    fonts.removeEventListener?.('loadingdone', onFonts);
                    fonts.removeEventListener?.('loadingerror', onFonts);
                }
                catch { /* ignore */ }
            });
        }
        this._layoutSig = this.layoutSignature(doc);
        this._lastFontsSnapshot = this.fontsSnapshot(doc);
        this._fontPollRunning = true;
        const startedAt = Date.now();
        const loop = async () => {
            try {
                while (!this.disposed && Date.now() - startedAt < 30000) {
                    const win = this.iframe.contentWindow;
                    if (!win)
                        break;
                    await nextFrame(win);
                    if (this.disposed)
                        break;
                    const d = this.iframe.contentDocument;
                    if (!d)
                        break;
                    if (this._layoutBusy)
                        continue;
                    const sig = this.layoutSignature(d);
                    const fontsNow = this.fontsSnapshot(d);
                    if (sig !== this._layoutSig) {
                        // Layout extent changed outside a rendition pass (late font activation / image load).
                        this._layoutSig = sig;
                        this._lastFontsSnapshot = fontsNow;
                        this.scheduleRemeasure();
                    }
                    else if (fontsNow !== this._lastFontsSnapshot) {
                        // A face finished loading (status/loaded count changed): its activation may reflow on
                        // the next frame even before the extent changes.
                        this._lastFontsSnapshot = fontsNow;
                        this.scheduleRemeasure();
                    }
                }
            }
            catch { /* ignore */ }
            this._fontPollRunning = false;
        };
        void loop();
    }
    scheduleRemeasure() {
        if (this.disposed)
            return;
        if (this._layoutBusy || this._remeasureInFlight) {
            this._remeasurePending = true;
            return;
        }
        this._remeasureInFlight = true;
        void (async () => {
            try {
                for (let attempt = 0; attempt < 6 && !this.disposed; attempt++) {
                    this._remeasurePending = false;
                    const cfi = this._lastLocation?.cfi ?? null;
                    // Scrolled reflowable position is restored explicitly from the anchor CFI/offset, so a
                    // font/layout change does not need the stability wait: applying it immediately keeps the
                    // re-anchor inside the same frame as the change (WebKit has no engine scroll anchoring).
                    await this.applyRenditionCore(cfi, this._flow === 'scrolled' && this.effectiveLayout === 'reflowable');
                    if (this.disposed)
                        return;
                    const loc = this.commitLocation();
                    this.bus.emit('rendition:relocated', loc);
                    if (!this._remeasurePending)
                        break;
                }
            }
            catch { /* disposed or detached during re-measure */ }
            finally {
                this._remeasureInFlight = false;
                if (this._remeasurePending && !this.disposed) {
                    this._remeasurePending = false;
                    this.scheduleRemeasure();
                }
            }
        })();
    }
    /**
     * Run a navigation/layout operation serialized with every other navigation (评审 B6 / V7):
     * later operations wait for the previous one to commit; each promise resolves after its own
     * location was committed; dispose rejects queued/in-flight operations with ReaderError(DISPOSED).
     */
    enqueueNav(op) {
        if (this.disposed)
            return Promise.reject(readerError('DISPOSED', 'Reader has been disposed'));
        const run = async () => {
            if (this.disposed)
                throw readerError('DISPOSED', 'Reader has been disposed');
            try {
                const value = await op();
                if (this.disposed)
                    throw readerError('DISPOSED', 'Reader was disposed during operation');
                return value;
            }
            catch (error) {
                if (this.disposed)
                    throw readerError('DISPOSED', 'Reader was disposed during operation');
                throw error;
            }
        };
        const result = this._navChain.then(run, run);
        this._navChain = result.then(() => undefined, () => undefined);
        return result;
    }
    /**
     * Apply theme/font override styles, then the active pagination path; returns measurement.
     * When `restoreCfi` is given, the page containing that CFI is kept in view.
     */
    async applyRendition(restoreCfi) {
        await this.applyRenditionCore(restoreCfi, false);
    }
    /** `fast`: skip the font/image stability waits (used by the scrolled reflow poll, which restores
     *  the viewport anchor explicitly and re-runs on the next extent change). */
    async applyRenditionCore(restoreCfi, fast) {
        if (this.disposed)
            throw readerError('DISPOSED', 'Reader has been disposed');
        this.invalidateSelection('page-change');
        this._layoutBusy = true;
        try {
            const doc = this.requireDoc();
            // An explicit direction (config or setDirection) is applied to the content document as an
            // inline style so it wins over publisher CSS; the column/scrolled axis helpers read the
            // resulting computed style. Without an override the publisher's own dir/writing-mode wins.
            if (this._directionOverride)
                doc.documentElement.style.setProperty('direction', this._directionOverride);
            else if (doc.documentElement.style.getPropertyValue('direction'))
                doc.documentElement.style.removeProperty('direction');
            this.applyThemeStyles(doc);
            if (!fast)
                await waitForStableLayout(doc);
            if (this.effectiveLayout === 'pre-paginated') {
                removePagination(doc);
                const viewport = this.viewportMeta ?? { width: Math.max(1, Math.round(this.iframe.clientWidth)), height: Math.max(1, Math.round(this.iframe.clientHeight)) };
                this._fixed = applyFixedScale(this.iframe, this.container, viewport);
                this._pagination = null;
                this._scrolled = null;
                this._scrolledAnchorOffset = null;
                this.columnsOptions = null;
                this._twoPageSpread = false;
                this._hasColumns = hasColumnsInjection(doc);
                this.annotationsRender?.();
                this.bus.emit('rendition:layoutChanged', { layout: this.effectiveLayout, flow: this._flow, spread: this._spread, direction: this._direction });
                return;
            }
            this._fixed = null;
            if (this._flow === 'paginated') {
                const width = Math.max(1, Math.round(this.container.clientWidth));
                const height = Math.max(1, Math.round(this.container.clientHeight));
                // Two-page spread: each column is half the container so two columns fill the viewport.
                const twoPage = resolveTwoPageSpread(this._spread, width, height, this._spreadMinWidth) && columnAxisOf(doc) !== 'vertical';
                const pageWidth = twoPage ? Math.max(1, Math.floor(width / 2)) : width;
                this._twoPageSpread = twoPage;
                const options = { width: pageWidth, height, gap: 0 };
                this.columnsOptions = options;
                applyColumnsPagination(doc, options);
                // Reset to page 0 before measuring so rect->page mapping is deterministic on every axis.
                goToColumnPage(doc, 0, options);
                await waitForStableLayout(doc);
                // In two-page RTL spreads the viewport's left half holds physical page 1 at reset (page 0
                // sits in the right half), so the rect->page anchor is 1 rather than 0.
                const anchor = columnAxisOf(doc) === 'horizontal-rtl' && twoPage ? 1 : 0;
                const measurement = measureColumns(doc, options, anchor);
                this._pagination = { ...measurement, spreadTwoPage: twoPage, spreadPages: spreadCountOf(measurement.pageCount, twoPage) };
                this._scrolled = null;
                this._scrolledAnchorOffset = null;
                this._hasColumns = hasColumnsInjection(doc);
                const physicalTotal = measurement.pageCount;
                let targetPhysical = 0;
                if (restoreCfi) {
                    const spreadIdx = spreadForPhysicalPage(this.pageForCfi(doc, measurement, options, restoreCfi, twoPage), physicalTotal, twoPage);
                    targetPhysical = spreadPhysicalStart(spreadIdx, physicalTotal, twoPage);
                }
                goToColumnPage(doc, Math.min(Math.max(0, targetPhysical), Math.max(0, physicalTotal - 1)), options);
            }
            else {
                removePagination(doc);
                applyScrolledMode(doc);
                // Restoring the same CFI that was last committed is a position hold: the anchor text must
                // come back at the viewport offset it had before the reflow (this is what keeps the reading
                // position across late fonts / resize / theme changes). A restore CFI that differs from the
                // last location (or a paginated CFI carried across a flow switch, where the scrolled anchor
                // offset is null) is aligned to the viewport edge instead. The offset is captured before
                // any await: once a pending font finishes activating, the engine's own scroll anchoring may
                // already have shifted the scroll position under the (now reflowed) content.
                const keepOffset = restoreCfi && restoreCfi === this._lastLocation?.cfi && this._scrolledAnchorOffset !== null
                    ? this._scrolledAnchorOffset
                    : 0;
                if (!fast)
                    await waitForStableLayout(doc);
                this.columnsOptions = null;
                this._pagination = null;
                this._twoPageSpread = false;
                this._hasColumns = false;
                const restoreScrolled = () => {
                    if (!restoreCfi)
                        return;
                    const target = this.targetRangeForCfi(doc, restoreCfi);
                    if (!target)
                        return;
                    const rect = target.getBoundingClientRect();
                    const axis = scrolledAxisOf(doc);
                    const s = measureScrolled(doc);
                    scrollScrolledTo(doc, axis, scrolledOffset(s, axis) + (axis.axis === 'x' ? rect.left : rect.top) - keepOffset, s);
                };
                restoreScrolled();
                // A face that is still activating after the wait reflows one frame later; WebKit then lets
                // its own scroll anchoring move the scroll position under the reflowed content. Put the
                // anchor back once more on the next frame when the layout extent changed in the meantime.
                if (restoreCfi && !fast) {
                    const win = doc.defaultView;
                    const extentBefore = `${doc.documentElement.scrollWidth}x${doc.documentElement.scrollHeight}`;
                    await nextFrame(win ?? window);
                    const extentAfter = `${doc.documentElement.scrollWidth}x${doc.documentElement.scrollHeight}`;
                    if (extentAfter !== extentBefore)
                        restoreScrolled();
                }
                this._scrolled = measureScrolled(doc);
            }
            // Re-project annotation geometry after reflow/scroll changes (CSS highlights track text
            // nodes automatically; the overlay must be re-rendered to avoid visual drift).
            this.annotationsRender?.();
            this.bus.emit('rendition:layoutChanged', { layout: this.effectiveLayout, flow: this._flow, spread: this._spread, direction: this._direction });
        }
        finally {
            this._layoutBusy = false;
            const d = this.iframe.contentDocument;
            if (d) {
                this._layoutSig = this.layoutSignature(d);
                this._lastFontsSnapshot = this.fontsSnapshot(d);
            }
            if (this._remeasurePending && !this._remeasureInFlight && !this.disposed) {
                this._remeasurePending = false;
                this.scheduleRemeasure();
            }
        }
    }
    /** A one-character range for a cfi-lite so the rect has real inline geometry. */
    targetRangeForCfi(doc, cfi) {
        return expandRangeForCfi(doc.documentElement, cfi);
    }
    pageForCfi(doc, measurement, options, cfi, twoPage = false) {
        const found = measurement.boundaries.find((b) => b.cfi === cfi);
        if (found)
            return found.page;
        const range = this.targetRangeForCfi(doc, cfi);
        if (!range)
            return 0;
        const rects = range.getClientRects();
        const rect = rects.length > 0 ? rects[0] : range.getBoundingClientRect();
        // A rect may straddle a column edge (a one-character range whose glyph overflows the column
        // box); resolve through any measured boundary on the same text node so an exact CFI maps to its
        // boundary page instead of the straddling rect's first column.
        const target = resolveCfiLite(doc.documentElement, cfi);
        if (target) {
            let sameNode = null;
            let sameOffset = -1;
            for (const b of measurement.boundaries) {
                const bt = resolveCfiLite(doc.documentElement, b.cfi);
                if (bt && bt.node === target.node && bt.offset <= target.offset && bt.offset > sameOffset) {
                    sameNode = b;
                    sameOffset = bt.offset;
                }
            }
            // The boundary's page is the page holding the start of this run of text on the same node;
            // offsets after that run may have moved to a later column, so only use it when the rect
            // still starts within that same column (otherwise fall through to rect mapping).
            if (sameNode) {
                const stride = options.width + (options.gap ?? 0);
                const axis = columnAxisOf(doc);
                const pos = axis === 'vertical' ? rect.top : Math.abs(rect.left);
                const pageDelta = axis === 'vertical' ? Math.floor(pos / stride) : Math.floor(pos / stride);
                if (pageDelta === 0)
                    return sameNode.page;
            }
        }
        // The rect is expressed in current client coordinates, so the mapping base is the physical page
        // currently at the viewport start (not page 0): a CFI lookup made while scrolled to page k must
        // add k to the in-view offset reported by the rect.
        const cur = currentColumnPage(doc, options);
        let anchor = cur;
        if (twoPage) {
            const spreadStart = spreadPhysicalStart(spreadForPhysicalPage(cur, measurement.pageCount, true), measurement.pageCount, true);
            // In two-page RTL spreads the viewport's left half holds spreadStart+1 at the spread start.
            anchor = columnAxisOf(doc) === 'horizontal-rtl' ? spreadStart + 1 : spreadStart;
        }
        return columnPageForRectAt(doc, options, rect, anchor);
    }
    applyThemeStyles(doc) {
        // 'default' is the built-in "no override" theme: publisher CSS must win (V2). Registered
        // theme definitions are emitted as low-specificity :where() rules so their color/background
        // never overrides publisher element rules; explicit theme css/overrides come after.
        const theme = this.themeName && this.themeName !== 'default' ? this.registeredThemes.get(this.themeName) : undefined;
        let rule = '';
        if (theme?.definition) {
            if (theme.definition.foreground)
                rule += `:where(body) { color: ${theme.definition.foreground}; }\n`;
            if (theme.definition.background)
                rule += `:where(html), :where(body) { background-color: ${theme.definition.background}; }\n`;
        }
        if (theme?.css)
            rule += `${theme.css}\n`;
        if (this.fontOverrideCss)
            rule += `${this.fontOverrideCss}\n`;
        if (this.fontSize !== null)
            rule += `body { font-size: ${this.fontSize}px !important; }\n`;
        if (this.fontFamily !== null)
            rule += `body { font-family: ${this.fontFamily} !important; }\n`;
        if (this.lineHeight !== null)
            rule += `body { line-height: ${this.lineHeight} !important; }\n`;
        let style = doc.querySelector('style[data-m0a-theme]');
        if (!style) {
            style = doc.createElement('style');
            style.setAttribute('data-m0a-theme', '1');
            (doc.head ?? doc.documentElement).appendChild(style);
        }
        style.textContent = rule;
        this.themeSheets.set('active', style);
    }
    /** Re-layout anchored at the last committed CFI (serialized with navigation). */
    relayout() {
        return this.enqueueNav(async () => {
            await this.applyRendition(this._lastLocation?.cfi ?? null);
            this.commitLocation();
        });
    }
    createThemes() {
        const self = this;
        return {
            get current() { return self.themeName; },
            register(theme) { self.registeredThemes.set(theme.name, theme); },
            registerMany(themes) { for (const t of themes)
                self.registeredThemes.set(t.name, t); },
            async select(name) {
                if (!self.registeredThemes.has(name))
                    throw readerError('OPEN_FAILED', `Unknown theme: ${name}`);
                self.themeName = name;
                await self.relayout();
            },
            async update(name, patch) {
                const existing = self.registeredThemes.get(name) ?? { name };
                self.registeredThemes.set(name, { ...existing, definition: { ...(existing.definition ?? {}), ...patch } });
                if (self.themeName === name)
                    await self.relayout();
            },
            async override(name, css, _level) {
                const existing = self.registeredThemes.get(name) ?? { name };
                self.registeredThemes.set(name, { ...existing, css: `${existing.css ?? ''}${css}` });
                if (self.themeName === name)
                    await self.relayout();
            },
            async removeOverride(name) {
                const existing = self.registeredThemes.get(name);
                if (existing)
                    self.registeredThemes.set(name, { name: existing.name, ...(existing.definition ? { definition: existing.definition } : {}) });
                if (self.themeName === name)
                    await self.relayout();
            },
            async setFontSize(px) { self.fontSize = px; await self.relayout(); },
            async setFontFamily(family) { self.fontFamily = family; await self.relayout(); },
            followSystem() { return { dispose() { } }; }
        };
    }
    createAnnotations() {
        const self = this;
        const bus = createEventBus();
        const entries = new Map();
        const useCss = !cssHighlightsDisabledByTestHook() && supportsCssHighlights(this.iframe.contentWindow);
        const render = () => {
            const doc = self.requireDoc();
            const visible = [...entries.values()].filter((a) => a.visible && self.annotationsVisible);
            if (useCss) {
                clearCssHighlights(doc);
                for (const a of visible)
                    setCssHighlight(doc, `m0a-${a.id}`, a.ranges, `background-color: ${a.color}; color: inherit;`);
            }
            else {
                self.overlay.setEntries(visible.map((a) => ({ id: a.id, color: a.color, ranges: a.ranges })));
            }
        };
        self.annotationsRender = render;
        const controller = {
            events: bus.bus,
            renderer: useCss ? 'css-highlight' : 'overlay',
            async add(input) {
                if (!input || typeof input !== 'object') {
                    throw readerError('UNSUPPORTED_FORMAT', 'annotations.add: input must be an object');
                }
                const doc = self.requireDoc();
                const root = doc.documentElement;
                let id;
                let ranges;
                let color;
                let sectionIndex;
                let href;
                let draftExtras = {};
                const proto = input;
                const draft = input;
                if (Array.isArray(proto.ranges)) {
                    // Prototype shape: { id, ranges: Range[], color?, sectionIndex?, href? }.
                    if (proto.ranges.length === 0 || !proto.ranges.every((r) => r instanceof (doc.defaultView?.Range ?? Range))) {
                        throw readerError('UNSUPPORTED_FORMAT', 'annotations.add: ranges must be a non-empty array of Range');
                    }
                    if (typeof proto.id !== 'string' || proto.id.length === 0) {
                        throw readerError('UNSUPPORTED_FORMAT', 'annotations.add: prototype shape requires a non-empty string id');
                    }
                    id = proto.id;
                    ranges = proto.ranges;
                    color = typeof proto.color === 'string' ? proto.color : 'rgba(255, 214, 0, 0.45)';
                    sectionIndex = typeof proto.sectionIndex === 'string' ? proto.sectionIndex : `spine-${self.sectionIndex}`;
                    href = typeof proto.href === 'string' ? proto.href : self.sectionHref;
                }
                else if (typeof draft.cfiRange === 'string' && draft.cfiRange.length > 0) {
                    // Interface-draft shape (v1.2 AnnotationInput): { type, cfiRange, href, text, color? }.
                    if (typeof draft.cfiRange !== 'string' || draft.color !== undefined && typeof draft.color !== 'string') {
                        throw readerError('UNSUPPORTED_FORMAT', 'annotations.add: color must be a string when supplied');
                    }
                    const range = expandRangeForCfi(root, draft.cfiRange);
                    if (!range)
                        throw readerError('INVALID_CFI', `annotations.add: cfiRange does not resolve: ${draft.cfiRange}`);
                    ranges = [range];
                    href = typeof draft.href === 'string' && draft.href.length > 0 ? draft.href : self.sectionHref;
                    id = typeof draft.id === 'string' && draft.id.length > 0 ? draft.id : `ann-${fnv1aHex(`${draft.cfiRange}|${href}`)}`;
                    color = typeof draft.color === 'string' ? draft.color : 'rgba(255, 214, 0, 0.45)';
                    sectionIndex = `spine-${self.sectionIndex}`;
                    draftExtras = { ...(typeof draft.type === 'string' ? { type: draft.type } : {}), cfiRange: draft.cfiRange, ...(typeof draft.text === 'string' ? { text: draft.text } : {}) };
                }
                else {
                    throw readerError('UNSUPPORTED_FORMAT', 'annotations.add: expected { id, ranges: Range[] } or { type, cfiRange, href, text }');
                }
                const annotation = {
                    id,
                    ranges,
                    color,
                    sectionIndex,
                    href,
                    visible: true,
                    ...draftExtras
                };
                entries.set(annotation.id, annotation);
                render();
                bus.emit('annotation:added', { id: annotation.id });
                return annotation;
            },
            async remove(id) {
                entries.delete(id);
                if (useCss)
                    removeCssHighlight(self.requireDoc(), `m0a-${id}`);
                render();
                bus.emit('annotation:removed', { id });
            },
            get(id) { return entries.get(id) ?? null; },
            list() { return [...entries.values()]; },
            setVisible(visible) { self.annotationsVisible = visible; render(); },
            hitTest(point) {
                const list = [...entries.values()].filter((a) => a.visible).map((a) => ({ id: a.id, ranges: a.ranges }));
                const id = hitTestAnnotationRanges(list, point);
                return id ? entries.get(id) ?? null : null;
            }
        };
        self.annotationControllerRef = controller;
        return controller;
    }
    /* ---- V7 selection context / menu controller ---------------------------------------- */
    selectionNative() {
        if (this.disposed)
            return null;
        const win = this.iframe.contentWindow;
        const sel = win ? win.getSelection() : null;
        if (!sel || sel.rangeCount === 0)
            return null;
        let range;
        try {
            range = sel.getRangeAt(0);
        }
        catch {
            return null;
        }
        if (range.collapsed)
            return null;
        if (!range.startContainer.isConnected || !range.endContainer.isConnected)
            return null;
        // A caret inside an empty block counts as collapsed even when the native range spans nodes.
        const text = range.toString();
        if (text.trim().length === 0)
            return null;
        return { range, text };
    }
    /** Direction of the live native selection (anchor/focus order; Range is always normalised). */
    nativeSelectionDirection() {
        try {
            const doc = this.requireDoc();
            const win = this.iframe.contentWindow;
            const sel = win ? win.getSelection() : null;
            if (!sel || !sel.anchorNode || !sel.focusNode)
                return 'forward';
            const cmp = sel.anchorNode === sel.focusNode
                ? sel.anchorOffset === sel.focusOffset ? 0 : sel.anchorOffset < sel.focusOffset ? -1 : 1
                : (() => {
                    const a = doc.createRange();
                    a.setStart(sel.anchorNode, sel.anchorOffset);
                    a.collapse(true);
                    const f = doc.createRange();
                    f.setStart(sel.focusNode, sel.focusOffset);
                    f.collapse(true);
                    return a.compareBoundaryPoints(Range.START_TO_START, f);
                })();
            return cmp === 0 ? 'none' : cmp < 0 ? 'forward' : 'backward';
        }
        catch {
            return 'forward';
        }
    }
    selectionKeyOf(native) {
        try {
            const root = this.requireDoc().documentElement;
            const r = native.range;
            const sc = r.startContainer.nodeType === 3 ? safeCfi(root, r.startContainer, r.startOffset) : 'el';
            const ec = r.endContainer.nodeType === 3 ? safeCfi(root, r.endContainer, r.endOffset) : 'el';
            return `${sc}|${ec}|${native.text}|${this.nativeSelectionDirection()}`;
        }
        catch {
            return `err|${native.text}`;
        }
    }
    buildSelectionContext(native) {
        const doc = this.requireDoc();
        const root = doc.documentElement;
        const range = native.range.cloneRange();
        const text = native.text;
        const startNode = range.startContainer;
        const endNode = range.endContainer;
        const startCfi = startNode.nodeType === 3 ? safeCfi(root, startNode, range.startOffset) : 'cfi-lite:/|0:0';
        const endCfi = endNode.nodeType === 3 ? safeCfi(root, endNode, range.endOffset) : 'cfi-lite:/|0:0';
        const transform = transformForIframe(this.iframe, window);
        const contentRects = contentRectsFromRange(range);
        const rects = toHostRects(contentRects, transform);
        const box = boundingBox(rects) ?? { left: 0, top: 0, right: 0, bottom: 0 };
        const bounding = makeRect('host-client', box.left, box.top, box.right - box.left, box.bottom - box.top);
        let anchorPoint;
        if (rects.length > 0) {
            anchorPoint = anchorPointForRects(rects, 'above');
        }
        else {
            const p = contentPointToHostPoint(transform, {
                sectionIndex: `spine-${this.sectionIndex}`,
                href: this.sectionHref,
                x: contentRects[0]?.left ?? 0,
                y: contentRects[0]?.top ?? 0,
                space: 'content-client'
            });
            anchorPoint = { x: p.x, y: p.y, space: 'host-client' };
        }
        // spansPages: whether the selection's content rects land on more than one spread/page.
        let spansPages = false;
        try {
            if (this._flow === 'paginated' && this.effectiveLayout === 'reflowable' && this.columnsOptions && this._pagination) {
                const pages = new Set();
                for (const r of contentRects) {
                    const physical = columnPageForRect(doc, this.columnsOptions, r);
                    pages.add(spreadForPhysicalPage(physical, this._pagination.pageCount, this._twoPageSpread));
                }
                spansPages = pages.size > 1;
            }
            else if (this._flow === 'scrolled' && this.effectiveLayout === 'reflowable') {
                const s = measureScrolled(doc);
                const axis = scrolledAxisOf(doc);
                const pos = scrolledOffset(s, axis);
                const extent = Math.max(1, axis.axis === 'x' ? s.clientWidth : s.clientHeight);
                const first = contentRects[0];
                const last = contentRects[contentRects.length - 1];
                if (first && last) {
                    const p1 = Math.floor((pos + (axis.axis === 'x' ? first.left : first.top)) / extent);
                    const p2 = Math.floor((pos + (axis.axis === 'x' ? last.right : last.bottom)) / extent);
                    spansPages = p1 !== p2;
                }
            }
        }
        catch { /* ignore */ }
        // Direction from the live Selection anchor/focus (Range is always normalised start <= end).
        const direction = this.nativeSelectionDirection();
        const self = this;
        const ctrl = new AbortController();
        this.selectionAbort = ctrl;
        this.selectionRevision += 1;
        const id = `sel-${this.sectionIndex}-${this.selectionRevision}`;
        const ctx = {
            id,
            revision: this.selectionRevision,
            signal: ctrl.signal,
            text,
            // Prototype range CFI format: `<startCfi>..<endCfi>` (cfi-lite).
            cfiRange: `${startCfi}..${endCfi}`,
            anchor: {
                startCfi,
                endCfi,
                href: this.sectionHref,
                sectionIndex: `spine-${this.sectionIndex}`,
                spansPages
            },
            range: () => {
                if (!ctx.isAlive())
                    return null;
                const live = self.selectionRange;
                if (!live)
                    return null;
                try {
                    return live.cloneRange();
                }
                catch {
                    return null;
                }
            },
            rects,
            boundingBox: bounding,
            transform,
            hitTestAt: (point) => (ctx.isAlive() ? self.annotationControllerRef?.hitTest(point) ?? null : null),
            isCollapsed: false,
            pointerType: 'mouse',
            direction,
            anchorPoint,
            flow: this._flow,
            layout: this.effectiveLayout,
            isAlive: () => ctx.signal.aborted === false && !self.disposed,
            clear: () => {
                if (self.selectionCtx === ctx)
                    self.clearSelection();
            }
        };
        return ctx;
    }
    syncSelectionFromNative() {
        if (this.disposed)
            return;
        const native = this.selectionNative();
        if (!native) {
            if (this.selectionCtx)
                this.invalidateSelection('selection-clear');
            return;
        }
        const key = this.selectionKeyOf(native);
        if (key === this.selectionKey && this.selectionCtx && this.selectionCtx.isAlive())
            return;
        // A different selection replaced the previous one: invalidate the old context without
        // clearing the native selection, then publish the new context.
        if (this.selectionCtx)
            this.invalidateSelection('selection-clear', { clearNative: false });
        const ctx = this.buildSelectionContext(native);
        this.selectionKey = key;
        this.selectionRange = native.range.cloneRange();
        this.selectionCtx = ctx;
        this.selectionBus.emit('selection:change', ctx);
    }
    /** Clear the content selection and invalidate the live context programmatically. */
    clearSelection() {
        this.invalidateSelection('selection-clear', { clearNative: true });
    }
    invalidateSelection(reason, options = {}) {
        const ctx = this.selectionCtx;
        if (!ctx)
            return;
        if (options.clearNative !== false) {
            this.selectionSuppressNative = true;
            try {
                const win = this.iframe.contentWindow;
                win?.getSelection()?.removeAllRanges();
            }
            catch { /* ignore */ }
            this.selectionSuppressNative = false;
        }
        this.selectionCtx = null;
        this.selectionRange = null;
        this.selectionKey = null;
        if (!ctx.signal.aborted) {
            this.selectionAbort?.abort();
            this.selectionBus.emit('selection:clear', undefined);
            this.bus.emit('selection:invalidated', { id: ctx.id, reason });
            this.selectionBus.emit('selection:change', null);
        }
        const menuReason = reason === 'page-change' ? 'page-change' : reason === 'selection-clear' ? 'selection-clear' : 'destroy';
        this.closeSelectionMenu(menuReason);
    }
    closeSelectionMenu(reason) {
        if (!this.selectionOpen)
            return;
        this.selectionOpen = false;
        this.selectionBus.emit('selection:menu:close', { reason });
    }
    effectiveActions(ctx) {
        const list = [...this.selectionActions.values()].filter((a) => {
            if (typeof a.when === 'function') {
                try {
                    return a.when(ctx) === true;
                }
                catch {
                    return false;
                }
            }
            return true;
        });
        return list
            .map((a, i) => ({ a, i }))
            .sort((x, y) => {
            const ox = typeof x.a.order === 'number' ? x.a.order : Number.POSITIVE_INFINITY;
            const oy = typeof y.a.order === 'number' ? y.a.order : Number.POSITIVE_INFINITY;
            if (ox !== oy)
                return ox < oy ? -1 : 1;
            return x.i - y.i;
        })
            .map((x) => x.a);
    }
    createSelection() {
        const self = this;
        const actions = this.selectionActions;
        const controller = {
            events: self.selectionBus.bus,
            setEnabled(value) {
                self.selectionEnabled = value;
                if (!value)
                    self.closeSelectionMenu('outside');
            },
            get isOpen() { return self.selectionOpen; },
            get context() { return self.selectionCtx && self.selectionCtx.isAlive() ? self.selectionCtx : null; },
            async open() {
                if (self.disposed)
                    throw readerError('DISPOSED', 'Reader has been disposed');
                if (!self.selectionEnabled) {
                    if (self.selectionOpen)
                        self.closeSelectionMenu('outside');
                    return false;
                }
                // Refresh from the live content selection (a menu may open before selectionchange ran).
                const native = self.selectionNative();
                if (!native) {
                    if (self.selectionCtx)
                        self.invalidateSelection('selection-clear');
                    if (self.selectionOpen)
                        self.closeSelectionMenu('selection-clear');
                    return false;
                }
                let ctx = self.selectionCtx;
                if (!ctx || !ctx.isAlive()) {
                    ctx = self.buildSelectionContext(native);
                    self.selectionKey = self.selectionKeyOf(native);
                    self.selectionRange = native.range.cloneRange();
                    self.selectionCtx = ctx;
                    self.selectionBus.emit('selection:change', ctx);
                }
                self.selectionOpen = true;
                self.selectionBus.emit('selection:menu:open', { ctx, actions: self.effectiveActions(ctx), source: 'selection' });
                return true;
            },
            close() {
                self.closeSelectionMenu('outside');
            },
            registerAction(action, options) {
                if (!action || typeof action !== 'object' || typeof action.id !== 'string' || action.id.length === 0) {
                    throw readerError('UNSUPPORTED_FORMAT', 'selection.registerAction: action must have a non-empty string id');
                }
                if (typeof action.label !== 'string' && typeof action.label !== 'function') {
                    throw readerError('UNSUPPORTED_FORMAT', 'selection.registerAction: action.label must be a string or a function');
                }
                if (actions.has(action.id) && !options?.replace) {
                    throw readerError('UNSUPPORTED_FORMAT', `selection.registerAction: duplicate action id ${action.id}`);
                }
                actions.set(action.id, action);
                return {
                    dispose: () => {
                        // Only remove this registration; a later replace:true with the same id stays.
                        if (actions.get(action.id) === action)
                            actions.delete(action.id);
                    }
                };
            },
            unregisterAction(id) { actions.delete(id); },
            listActions() { return [...actions.values()]; },
            async invoke(target) {
                if (self.disposed)
                    throw readerError('DISPOSED', 'Reader has been disposed');
                if (!target || typeof target.id !== 'string') {
                    throw readerError('UNSUPPORTED_FORMAT', 'selection.invoke: action needs a string id');
                }
                const action = actions.get(target.id) ?? (typeof target.run === 'function' ? target : null);
                if (!action)
                    throw readerError('UNSUPPORTED_FORMAT', `selection.invoke: unknown action id ${target.id}`);
                const ctx = self.selectionCtx && self.selectionCtx.isAlive() ? self.selectionCtx : null;
                if (!ctx)
                    throw readerError('ABORTED', 'selection.invoke: no live selection context');
                const invokeCtx = ctx;
                self.selectionBus.emit('selection:action:invoke', { action, ctx: invokeCtx });
                const closeOnRun = action.closeOnRun !== false;
                if (typeof action.run !== 'function') {
                    if (closeOnRun && self.selectionOpen && self.selectionCtx === invokeCtx)
                        self.closeSelectionMenu('action');
                    return;
                }
                try {
                    await action.run(invokeCtx);
                }
                catch (error) {
                    self.selectionBus.emit('selection:action:error', { action, error });
                    // Do not update menu state when the selection was invalidated while the action ran.
                    if (self.selectionCtx === invokeCtx && invokeCtx.isAlive() && closeOnRun && self.selectionOpen) {
                        self.closeSelectionMenu('action');
                    }
                    return;
                }
                // After the action settles: never touch the menu if the context was invalidated (the
                // invalidation path already closed it) or replaced by a newer selection/context.
                if (!invokeCtx.isAlive() || self.selectionCtx !== invokeCtx)
                    return;
                if (closeOnRun)
                    self.closeSelectionMenu('action');
                else if (self.selectionOpen && self.selectionCtx === invokeCtx) {
                    // closeOnRun:false keeps the menu open but re-emits its input so labels/actions can refresh.
                    self.selectionBus.emit('selection:menu:open', { ctx: invokeCtx, actions: self.effectiveActions(invokeCtx), source: 'selection' });
                }
            },
            dispose() {
                self.selectionOpen = false;
                actions.clear();
            }
        };
        return controller;
    }
    contents() {
        const self = this;
        let contentDisposed = false;
        const doc = this.requireDoc();
        const root = doc.documentElement;
        return [{
                sectionIndex: `spine-${this.sectionIndex}`,
                href: this.sectionHref,
                root: doc,
                get writingMode() { return getComputedStyle(doc.documentElement).writingMode; },
                addStylesheet(urlOrCss, options) {
                    if (contentDisposed)
                        return;
                    const el = doc.createElement('style');
                    el.setAttribute('data-m0a-content-style', '1');
                    el.textContent = options?.inline ? urlOrCss : `@import url("${urlOrCss}");`;
                    (doc.head ?? doc.documentElement).appendChild(el);
                },
                addStylesheetRules(rules) {
                    if (contentDisposed)
                        return;
                    if (typeof rules === 'string') {
                        this.addStylesheet(rules, { inline: true });
                        return;
                    }
                    const css = Object.entries(rules).map(([sel, decls]) => `${sel} { ${Object.entries(decls).map(([k, v]) => `${k}: ${v};`).join(' ')} }`).join('\n');
                    this.addStylesheet(css, { inline: true });
                },
                addClass(selector, className) { doc.querySelectorAll(selector).forEach((el) => el.classList.add(className)); },
                removeClass(selector, className) { doc.querySelectorAll(selector).forEach((el) => el.classList.remove(className)); },
                cfiFromRange(range) {
                    const node = range.startContainer;
                    if (node.nodeType !== 3)
                        return 'cfi-lite:/|0:0';
                    try {
                        return cfiFromTextNode(root, node, range.startOffset);
                    }
                    catch {
                        return 'cfi-lite:/|0:0';
                    }
                },
                cfiFromNode(node, offset = 0) {
                    if (node.nodeType !== 3)
                        return 'cfi-lite:/|0:0';
                    try {
                        return cfiFromTextNode(root, node, offset);
                    }
                    catch {
                        return 'cfi-lite:/|0:0';
                    }
                },
                range(cfiRange) { return expandRangeForCfi(root, cfiRange) ?? rangeFromCfiLite(root, cfiRange); },
                dispose() { contentDisposed = true; self.listenerCleanups.push(() => { }); }
            }];
    }
    get lastLocation() {
        return this._lastLocation;
    }
    display(target) {
        const targetCfi = typeof target === 'string' ? target : target.cfi;
        return this.enqueueNav(async () => {
            this.invalidateSelection('page-change');
            const doc = this.requireDoc();
            let requestedPage = null;
            if (typeof targetCfi === 'string') {
                requestedPage = null;
                if (targetCfi.startsWith('cfi-lite:')) {
                    // Use the non-collapsed character range (and exact boundary lookup): a collapsed caret at
                    // a column break reports client rects on both sides, whose union left belongs to the
                    // previous page and would display the boundary CFI one page early.
                    if (this._flow === 'paginated' && this.effectiveLayout === 'reflowable' && this.columnsOptions && this._pagination) {
                        const physical = this.pageForCfi(doc, this._pagination, this.columnsOptions, targetCfi, this._twoPageSpread);
                        requestedPage = spreadForPhysicalPage(physical, this._pagination.pageCount, this._twoPageSpread);
                    }
                    else if (this._flow === 'scrolled' && this.effectiveLayout === 'reflowable') {
                        const range = this.targetRangeForCfi(doc, targetCfi);
                        if (range) {
                            const s = measureScrolled(doc);
                            const axis = scrolledAxisOf(doc);
                            const rect = range.getBoundingClientRect();
                            scrollScrolledTo(doc, axis, scrolledOffset(s, axis) + (axis.axis === 'x' ? rect.left : rect.top), s);
                            this._scrolled = measureScrolled(doc);
                        }
                    }
                }
                if (requestedPage === null && !(this._flow === 'scrolled' && this.effectiveLayout === 'reflowable' && targetCfi.startsWith('cfi-lite:'))) {
                    this._lastLocation = { ...this.currentLocationFromState(), page: 0, percentage: 0 };
                }
            }
            else if (target !== null && typeof target === 'object' && target.page !== undefined) {
                requestedPage = target.page;
            }
            if (requestedPage !== null && this.effectiveLayout === 'reflowable') {
                if (this._flow === 'paginated' && this.columnsOptions && this._pagination) {
                    const physicalTotal = this._pagination.pageCount;
                    const two = this._twoPageSpread;
                    const maxSpread = Math.max(0, spreadCountOf(physicalTotal, two) - 1);
                    const spread = Math.min(Math.max(0, requestedPage), maxSpread);
                    const physical = spreadPhysicalStart(spread, physicalTotal, two);
                    goToColumnPage(doc, Math.min(physical, Math.max(0, physicalTotal - 1)), this.columnsOptions);
                }
                else {
                    // Scrolled mode: advance along the block axis (vertical for horizontal-tb, horizontal
                    // with negative scrollLeft for vertical-rl).
                    const s = measureScrolled(doc);
                    const axis = scrolledAxisOf(doc);
                    const viewExtent = Math.max(1, axis.axis === 'x' ? s.clientWidth : s.clientHeight);
                    scrollScrolledTo(doc, axis, Math.max(0, requestedPage) * viewExtent, s);
                    this._scrolled = measureScrolled(doc);
                }
            }
            const loc = this.commitLocation();
            this.bus.emit('rendition:relocated', loc);
        });
    }
    next() {
        return this.enqueueNav(async () => this.stepPage(1));
    }
    prev() {
        return this.enqueueNav(async () => this.stepPage(-1));
    }
    /** Advance one page (or one spread) along the active axis; returns false at the end boundary. */
    stepPage(delta) {
        if (this.effectiveLayout === 'pre-paginated')
            return false;
        this.invalidateSelection('page-change');
        const doc = this.requireDoc();
        if (this._flow === 'paginated') {
            if (!this.columnsOptions || !this._pagination)
                return false;
            const physicalTotal = this._pagination.pageCount;
            const two = this._twoPageSpread;
            const maxSpread = Math.max(0, spreadCountOf(physicalTotal, two) - 1);
            const currentSpread = spreadForPhysicalPage(currentColumnPage(doc, this.columnsOptions), physicalTotal, two);
            const targetSpread = currentSpread + delta;
            if (targetSpread < 0 || targetSpread > maxSpread) {
                // Snap back to the exact boundary spread (scroll rounding may leave a tiny offset).
                const snap = targetSpread < 0 ? 0 : spreadPhysicalStart(maxSpread, physicalTotal, two);
                goToColumnPage(doc, Math.min(snap, Math.max(0, physicalTotal - 1)), this.columnsOptions);
                this.commitLocation();
                return false;
            }
            const physical = spreadPhysicalStart(targetSpread, physicalTotal, two);
            goToColumnPage(doc, Math.min(physical, Math.max(0, physicalTotal - 1)), this.columnsOptions);
            this.commitLocation();
            return true;
        }
        const s = measureScrolled(doc);
        const axis = scrolledAxisOf(doc);
        const viewExtent = Math.max(1, axis.axis === 'x' ? s.clientWidth : s.clientHeight);
        const scrollExtent = axis.axis === 'x' ? s.scrollWidth : s.scrollHeight;
        const pos = scrolledOffset(s, axis);
        if (delta > 0) {
            if (pos + viewExtent >= scrollExtent - 1) {
                scrollScrolledTo(doc, axis, Math.max(0, scrollExtent - viewExtent), s);
                this._scrolled = measureScrolled(doc);
                this.commitLocation();
                return false;
            }
            scrollScrolledTo(doc, axis, pos + viewExtent, s);
        }
        else {
            if (pos <= 1) {
                scrollScrolledTo(doc, axis, 0, s);
                this._scrolled = measureScrolled(doc);
                this.commitLocation();
                return false;
            }
            scrollScrolledTo(doc, axis, pos - viewExtent, s);
        }
        this._scrolled = measureScrolled(doc);
        this.commitLocation();
        return true;
    }
    async resize(width, height) {
        return this.enqueueNav(async () => {
            if (width !== undefined)
                this.container.style.width = `${width}px`;
            if (height !== undefined)
                this.container.style.height = `${height}px`;
            await this.applyRendition(this._lastLocation?.cfi ?? null);
            this.bus.emit('rendition:resized', { width: this.container.clientWidth, height: this.container.clientHeight });
            this.commitLocation();
        });
    }
    async setFlow(flow) {
        return this.enqueueNav(async () => {
            const cfi = this._lastLocation?.cfi ?? null;
            this._flow = flow;
            await this.applyRendition(cfi);
            this.commitLocation();
        });
    }
    async setLayout(layout) {
        return this.enqueueNav(async () => {
            await this.applyRendition(this._lastLocation?.cfi ?? null);
            void layout;
            this.commitLocation();
        });
    }
    async setSpread(spread, minWidth) {
        const valid = ['none', 'auto', 'landscape', 'portrait', 'both'];
        if (!valid.includes(spread)) {
            throw readerError('UNSUPPORTED_FORMAT', `setSpread: unsupported spread ${String(spread)}`);
        }
        if (minWidth !== undefined && (typeof minWidth !== 'number' || !Number.isFinite(minWidth) || minWidth <= 0)) {
            throw readerError('UNSUPPORTED_FORMAT', 'setSpread: minWidth must be a positive number');
        }
        return this.enqueueNav(async () => {
            this._spread = spread;
            if (minWidth !== undefined)
                this._spreadMinWidth = minWidth;
            await this.applyRendition(this._lastLocation?.cfi ?? null);
            this.commitLocation();
            this.bus.emit('rendition:relocated', this._lastLocation);
        });
    }
    async setDirection(direction) {
        if (this.disposed)
            throw readerError('DISPOSED', 'Reader has been disposed');
        if (direction !== 'ltr' && direction !== 'rtl') {
            throw readerError('UNSUPPORTED_FORMAT', `setDirection: unsupported direction ${String(direction)}`);
        }
        return this.enqueueNav(async () => {
            this._direction = direction;
            this._directionOverride = direction;
            // Apply to the content document and re-layout (paginated axis or scrolled block axis).
            await this.applyRendition(this._lastLocation?.cfi ?? null);
            this.commitLocation();
            this.bus.emit('rendition:relocated', this._lastLocation);
        });
    }
    async setLayoutSettings(settings) {
        return this.enqueueNav(async () => {
            if (settings.fontSize !== undefined)
                this.fontSize = settings.fontSize;
            if (settings.fontFamily !== undefined)
                this.fontFamily = settings.fontFamily;
            if (settings.lineHeight !== undefined)
                this.lineHeight = settings.lineHeight;
            await this.applyRendition(this._lastLocation?.cfi ?? null);
            this.commitLocation();
        });
    }
    async currentLocation() {
        if (this.disposed)
            throw readerError('DISPOSED', 'Reader has been disposed');
        if (!this._lastLocation)
            throw readerError('OPEN_FAILED', 'No location committed yet');
        return this._lastLocation;
    }
    getRange(cfiRange) {
        // One-character range starting at the CFI offset: WebKit returns no client rects for a
        // collapsed Range inside vertical writing-mode text (Chromium does), so callers need the
        // non-collapsed range to get inline geometry.
        const doc = this.requireDoc();
        return expandRangeForCfi(doc.documentElement, cfiRange) ?? rangeFromCfiLite(doc.documentElement, cfiRange);
    }
    dispose() {
        if (this.disposePromise)
            return this.disposePromise;
        this.invalidateSelection('dispose');
        this.disposed = true;
        this.disposePromise = (async () => {
            try {
                this.selection.dispose();
            }
            catch { /* best effort */ }
            try {
                this.overlay.destroy();
            }
            catch { /* best effort */ }
            for (const cleanup of this.listenerCleanups)
                cleanup();
            this.listenerCleanups.length = 0;
            try {
                this.prepared.revoke();
            }
            catch { /* best effort */ }
            try {
                this.iframe.remove();
            }
            catch { /* best effort */ }
            try {
                await this.book.dispose();
            }
            catch { /* best effort */ }
            this.bus.emit('rendition:destroyed', undefined);
            this.bus.emit('reader:disposed', undefined);
        })();
        return this.disposePromise;
    }
}
/**
 * M0a-only test hook: force the annotation overlay fallback even when CSS Custom Highlight is
 * supported, so the fallback path can be exercised end-to-end in Chromium/WebKit.
 * Set `window.__m0aDisableCssHighlights = true` or `document.documentElement.setAttribute(
 * 'data-m0a-disable-css-highlights', '')` on the HOST document before opening the reader.
 * Not a public API; remove when M0a ends. Documented in README.md.
 */
function cssHighlightsDisabledByTestHook() {
    try {
        if (typeof window !== 'undefined' && window.__m0aDisableCssHighlights === true)
            return true;
        if (typeof document !== 'undefined' && document.documentElement?.hasAttribute('data-m0a-disable-css-highlights'))
            return true;
    }
    catch { /* ignore */ }
    return false;
}
/**
 * First visible text anchor for scrolled mode. Walks text nodes in document order and returns the
 * first character whose client rect intersects the viewport, together with its offset relative to
 * the viewport's leading edge on the page-turn axis (top for horizontal writing modes, left for
 * vertical ones). Scrolled mode has no engine scroll-anchoring contract to rely on, so this anchor
 * and offset are what applyRendition restores after a reflow (late fonts, resize, theme/font
 * changes). Returns null when no text is in view.
 */
function findScrolledAnchor(doc, s, axis) {
    const root = doc.documentElement;
    const body = doc.body ?? root;
    if (!root || !body || s.clientWidth <= 0 || s.clientHeight <= 0)
        return null;
    const onX = axis.axis === 'x';
    const leadOf = (r) => (onX ? r.left : r.top);
    const intersects = (r) => r.bottom > 0 && r.top < s.clientHeight && r.right > 0 && r.left < s.clientWidth;
    const walker = doc.createTreeWalker(body, 4 /* NodeFilter.SHOW_TEXT */);
    const range = doc.createRange();
    let node = walker.nextNode();
    while (node) {
        const text = node;
        const len = text.data.length;
        if (len > 0 && /\S/.test(text.data)) {
            range.setStart(text, 0);
            range.setEnd(text, len);
            const rects = range.getClientRects();
            let lineIdx = -1;
            for (let i = 0; i < rects.length; i++) {
                if (intersects(rects[i])) {
                    lineIdx = i;
                    break;
                }
            }
            if (lineIdx >= 0) {
                let first = 0;
                if (lineIdx > 0) {
                    // The visible part starts on a later line of this node: binary-search the first character
                    // of that line (character leads are non-decreasing across lines in document order).
                    const lineLead = leadOf(rects[lineIdx]);
                    let lo = 0;
                    let hi = len - 1;
                    while (lo < hi) {
                        const mid = (lo + hi) >> 1;
                        range.setStart(text, mid);
                        range.setEnd(text, mid + 1);
                        const midRects = range.getClientRects();
                        const mr = midRects.length > 0 ? midRects[0] : range.getBoundingClientRect();
                        if (leadOf(mr) >= lineLead - 1)
                            hi = mid;
                        else
                            lo = mid + 1;
                    }
                    first = lo;
                }
                range.setStart(text, first);
                range.setEnd(text, first + 1);
                const charRects = range.getClientRects();
                const cr = charRects.length > 0 ? charRects[0] : range.getBoundingClientRect();
                let cfi = null;
                try {
                    cfi = cfiFromTextNode(root, text, first);
                }
                catch {
                    cfi = null;
                }
                if (cfi)
                    return { cfi, offset: leadOf(cr) };
            }
        }
        node = walker.nextNode();
    }
    return null;
}
function safeCfi(root, node, offset) {
    try {
        return cfiFromTextNode(root, node, Math.max(0, Math.min(offset, node.data.length)));
    }
    catch {
        return 'cfi-lite:/|0:0';
    }
}
/** Stable 32-bit FNV-1a hex digest used to derive deterministic annotation ids. */
function fnv1aHex(input) {
    let h = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}
/**
 * A one-character range starting at the cfi-lite offset, so the range has inline geometry
 * (a collapsed range at a text offset reports no client rects in WebKit for vertical writing).
 * Returns null if the CFI does not resolve.
 */
function expandRangeForCfi(root, cfi) {
    const target = resolveCfiLite(root, cfi);
    if (!target)
        return null;
    const len = target.node.data.length;
    if (len === 0)
        return null;
    const start = target.offset >= len ? len - 1 : target.offset;
    const end = Math.min(len, start + 1);
    const doc = root.ownerDocument;
    if (!doc)
        return null;
    const range = doc.createRange();
    range.setStart(target.node, start);
    range.setEnd(target.node, end);
    return range;
}
/**
 * Replace <link rel="stylesheet" href="blob:..."> with <style data-m0a-inline-css> carrying the
 * rewritten CSS text fetched from the prepared blob URL (preserves document order).
 */
async function inlineLinkedStylesheets(html, resourceUrls) {
    let out = html;
    const links = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]);
    for (const tag of links) {
        if (!/rel\s*=\s*["']stylesheet["']/i.test(tag))
            continue;
        const href = /href\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
        if (!href)
            continue;
        const url = resourceUrls[href];
        if (!url || !url.startsWith('blob:'))
            continue;
        let css = '';
        try {
            const res = await fetch(url);
            if (res.ok)
                css = await res.text();
        }
        catch {
            continue;
        }
        out = out.replace(tag, () => `<style data-m0a-inline-css="1">${css.replace(/<\/style/gi, '<\\/style')}</style>`);
    }
    return out;
}
export async function openReader(input) {
    const container = resolveContainer(input.container);
    const options = input.config?.rendition ?? {};
    const book = await openBookImpl(input.source, input.config?.book ?? {});
    const first = book.summary.spine[0];
    if (!first)
        throw readerError('MISSING_SECTION', 'Book has no spine sections');
    const section = book.section(first.href);
    await section.load();
    const html = book.documents.get(first.href) ?? new TextDecoder().decode(await book.load(first.href));
    const resources = await buildResources(book);
    const mode = /\.html?$/i.test(first.href) ? 'html' : 'xml';
    const prepared = prepareDocument({ path: first.href, html, resources, mode });
    // Inline the already-rewritten stylesheets: a sandboxed blob XHTML document cannot reliably
    // fetch sibling blob: stylesheets, so native publisher CSS would silently not apply (V2).
    // Linked stylesheets are replaced in document order with <style data-m0a-inline-css> that
    // carries their already URL-rewritten text (a <link> is not a body node, so DOM digest is
    // unchanged).
    const srcdocHtml = mode === 'xml'
        ? await inlineLinkedStylesheets(prepared.srcdocHtml, prepared.resourceUrls)
        : prepared.srcdocHtml;
    const frameDoc = { ...prepared, srcdocHtml };
    let iframe;
    try {
        const frame = await loadSandboxedIframe(container, frameDoc, { width: '100%', height: '100%', border: '0' });
        iframe = frame.iframe;
        if (frame.timedOut || !frame.loadEvent) {
            throw readerError('OPEN_FAILED', 'Sandboxed iframe failed to load the section document');
        }
    }
    catch (error) {
        prepared.revoke();
        await book.dispose();
        throw error;
    }
    const doc = iframe.contentDocument;
    if (!doc) {
        prepared.revoke();
        await book.dispose();
        throw readerError('OPEN_FAILED', 'Sandboxed iframe document is not accessible');
    }
    await waitForStableLayout(doc);
    const reader = new ReaderImpl({
        book,
        container,
        prepared,
        iframe,
        sectionIndex: first.index,
        sectionHref: first.href,
        options
    });
    await reader.applyRendition(null);
    await reader.display({ page: 0 });
    return reader;
}
export const readerFactory = {
    open: openReader,
    openBook: (source, options) => openBookImpl(source, options ?? {})
};
