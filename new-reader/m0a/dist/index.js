/**
 * Public entry surface for the M0a feasibility prototype.
 * Exports a stable set of functions for independent verification (see README.md).
 */
export { openBookImpl as openBook } from "./book/open-book.js";
export { readerFactory } from "./web/reader-factory.js";
/* ---- encoding closed loop (V1) ---- */
export { decodeText, decodeXmlLike, decodeHtml, decodeCss, DecodeFailedError, UnsupportedEncodingError } from "./encoding/decode.js";
export { detectBom, detectEncoding, looksLikeUtf16, sniffXmlDeclBytes, sniffMetaBytes, sniffCssCharsetBytes } from "./encoding/detect.js";
export { resolveLabel, cp437Decode, iso88591Decode, canonicalizeLabel } from "./encoding/labels.js";
export { normalizeDelivery, normalizeXmlDelivery, normalizeHtmlDelivery, stripCssCharset, parseTagAttributes } from "./encoding/delivery.js";
export { parseZip, MiniZip, ZipError } from "./zip/minizip.js";
export { crc32 } from "./zip/crc32.js";
export { decodeZipName, decodeZipNameWithRecovery, parseExtraFields, ensureKnownZipFallback } from "./encoding/zip-name.js";
/* ---- V7 state model ---- */
export { ReaderStateMachine, StateError, SelectionHandle, createDisposable } from "./state/state-model.js";
export { createEventBus } from "./state/event-bus.js";
/* ---- errors / shared types ---- */
export { ReaderErrorImpl, readerError, toReaderError } from "./errors.js";
export { makeRect } from "./types/prototype.js";
/* ---- render / layout / geometry / highlight (prototype V2–V5 building blocks) ---- */
export { prepareDocument, loadSandboxedIframe, rewriteCssUrls, rewriteXhtmlUrls, resolveArchivePath, normalizeArchivePath, mimeForPath } from "./render/transport.js";
export { digestDocument, sameDigest, contentRootOf } from "./render/dom-digest.js";
export { cfiFromTextNode, resolveCfiLite, rangeFromCfiLite } from "./render/cfi-lite.js";
export { applyColumnsPagination, removePagination, measureColumns, goToColumnPage, currentColumnPage, columnAxisOf, columnPageForRect, columnPageForRectAt, resolveTwoPageSpread, spreadCountOf, spreadPhysicalStart, spreadPagesOf, spreadForPhysicalPage, DEFAULT_MIN_SPREAD_WIDTH } from "./layout/columns.js";
export { applyScrolledMode, measureScrolled, scrollContentTo, scrolledAxisOf, scrolledOffset, scrollScrolledTo } from "./layout/scrolled.js";
export { parseViewportMeta, applyFixedScale, hasColumnsInjection } from "./layout/fixed.js";
export { waitForStableLayout, remeasureWhenStable, nextFrame, delay } from "./layout/measure.js";
export { transformForIframe, contentRectsFromRange, contentRectsFromSelection, toHostRects, boundingBox, anchorPointForRects, contentViewportRectInHost, clipRectToRect, findTextRange, hostPointToContentPoint, contentPointToHostPoint, caretRangeAtContentPoint, hitTestAnnotationRanges } from "./geometry/selection.js";
export { computeViewTransform, contentClientToHost, hostClientToContentClient, transformRect, visualViewportVisibleRect, hostLayoutPointToVisual, visualPointToHostLayout, clampPointToRect } from "./geometry/view-transform.js";
export { supportsCssHighlights, setCssHighlight, removeCssHighlight, hasCssHighlight, clearCssHighlights } from "./highlight/css-highlight.js";
export { OverlayRenderer } from "./highlight/overlay.js";
export { hitTest, contentPoint } from "./highlight/hit-test.js";
