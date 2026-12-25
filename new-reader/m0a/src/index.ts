/**
 * Public entry surface for the M0a feasibility prototype.
 * Exports a stable set of functions for independent verification (see README.md).
 */
export { openBookImpl as openBook } from './book/open-book.ts';
export { readerFactory } from './web/reader-factory.ts';

/* ---- encoding closed loop (V1) ---- */
export { decodeText, decodeXmlLike, decodeHtml, decodeCss, DecodeFailedError, UnsupportedEncodingError } from './encoding/decode.ts';
export { detectBom, detectEncoding, looksLikeUtf16, sniffXmlDeclBytes, sniffMetaBytes, sniffCssCharsetBytes } from './encoding/detect.ts';
export type { BomEncoding, BomInfo, Detection, DetectOptions, MetaSniff } from './encoding/detect.ts';
export { resolveLabel, cp437Decode, iso88591Decode, canonicalizeLabel } from './encoding/labels.ts';
export type { ResolvedLabel, CustomCodec } from './encoding/labels.ts';
export { normalizeDelivery, normalizeXmlDelivery, normalizeHtmlDelivery, stripCssCharset, parseTagAttributes } from './encoding/delivery.ts';
export type { TagAttribute } from './encoding/delivery.ts';
export { parseZip, MiniZip, ZipError } from './zip/minizip.ts';
export { crc32 } from './zip/crc32.ts';
export { decodeZipName, decodeZipNameWithRecovery, parseExtraFields, ensureKnownZipFallback } from './encoding/zip-name.ts';
export type { ZipNameFallback, ZipNameSource, ZipNameResult, ExtraField } from './encoding/zip-name.ts';

/* ---- V7 state model ---- */
export { ReaderStateMachine, StateError, SelectionHandle, createDisposable } from './state/state-model.ts';
export type { ReaderStatus, StateErrorCode, StateEventMap, ReaderDriver, DriverSession, DisplayedLocationLike } from './state/state-model.ts';
export { createEventBus } from './state/event-bus.ts';
export type { ReadonlyEventBus } from './state/event-bus.ts';

/* ---- errors / shared types ---- */
export { ReaderErrorImpl, readerError, toReaderError } from './errors.ts';
export type { ReaderError, ReaderErrorCode } from './errors.ts';
export { makeRect } from './types/prototype.ts';
export type {
  EncodingDiagnostic,
  EncodingSource,
  DocKind,
  DecodeOptions,
  DecodeResult,
  CoordinateSpace,
  Rect,
  ViewTransform,
  ContentPoint,
  Disposable
} from './types/prototype.ts';

/* ---- book-layer public types ---- */
export type {
  BookSource,
  BookOpenOptions,
  LocationIndex,
  BookEventMap,
  BookHandle,
  BookSummary,
  BookMetadata,
  SpineItem,
  ManifestItem,
  LayoutMode,
  Direction,
  NavItem,
  NavigationMap,
  SectionHandle,
} from './book/types.ts';
export type { OpenedBook, SectionView } from './book/open-book.ts';

/* ---- render / layout / geometry / highlight (prototype V2–V5 building blocks) ---- */
export { prepareDocument, loadSandboxedIframe, rewriteCssUrls, rewriteXhtmlUrls, resolveArchivePath, normalizeArchivePath, mimeForPath } from './render/transport.ts';
export type { PreparedDocument, ResourceSource } from './render/transport.ts';
export { digestDocument, sameDigest, contentRootOf } from './render/dom-digest.ts';
export type { DomDigest } from './render/dom-digest.ts';
export { cfiFromTextNode, resolveCfiLite, rangeFromCfiLite } from './render/cfi-lite.ts';
export { applyColumnsPagination, removePagination, measureColumns, goToColumnPage, currentColumnPage, columnAxisOf, columnPageForRect, columnPageForRectAt, resolveTwoPageSpread, spreadCountOf, spreadPhysicalStart, spreadPagesOf, spreadForPhysicalPage, DEFAULT_MIN_SPREAD_WIDTH } from './layout/columns.ts';
export type { ColumnsOptions, ColumnsMeasurement, PageBoundary, ColumnAxis, SpreadLayoutMode } from './layout/columns.ts';
export { applyScrolledMode, measureScrolled, scrollContentTo, scrolledAxisOf, scrolledOffset, scrollScrolledTo } from './layout/scrolled.ts';
export type { ScrolledAxis, ScrolledMeasurement } from './layout/scrolled.ts';
export { parseViewportMeta, applyFixedScale, hasColumnsInjection } from './layout/fixed.ts';
export type { BookViewport, FixedScaleResult } from './layout/fixed.ts';
export { waitForStableLayout, remeasureWhenStable, nextFrame, delay } from './layout/measure.ts';
export { transformForIframe, contentRectsFromRange, contentRectsFromSelection, toHostRects, boundingBox, anchorPointForRects, contentViewportRectInHost, clipRectToRect, findTextRange, hostPointToContentPoint, contentPointToHostPoint, caretRangeAtContentPoint, hitTestAnnotationRanges } from './geometry/selection.ts';
export type { AnnotationRangeEntry } from './geometry/selection.ts';
export { computeViewTransform, contentClientToHost, hostClientToContentClient, transformRect, visualViewportVisibleRect, hostLayoutPointToVisual, visualPointToHostLayout, clampPointToRect } from './geometry/view-transform.ts';
export type { IframeGeometryMetrics, HostViewport } from './geometry/view-transform.ts';
export { supportsCssHighlights, setCssHighlight, removeCssHighlight, hasCssHighlight, clearCssHighlights } from './highlight/css-highlight.ts';
export { OverlayRenderer } from './highlight/overlay.ts';
export type { OverlayEntry } from './highlight/overlay.ts';
export { hitTest, contentPoint } from './highlight/hit-test.ts';

/* ---- browser reader factory (V2–V5) ---- */
export type {
  Reader,
  ReaderFactory,
  OpenReaderInput,
  ReaderOptions,
  ReaderLayoutSettings,
  StyleOverrideLevel,
  ThemeDefinitionLike,
  AnnotationEventMap,
  ReaderRenditionOptions,
  RenderedLocation,
  ContentHandle,
  FlowMode,
  SpreadMode,
  ThemeController,
  ReaderThemeOptions,
  AnnotationController,
  AnnotationLike,
  AnnotationInputLike,
  SelectionMenuController,
  SelectionContextLike,
  SelectionAnchorLike,
  SelectionActionLike,
  SelectionEventMap,
  ReaderEventMap
} from './web/reader-factory.ts';
