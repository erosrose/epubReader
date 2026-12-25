/**
 * V7 compile-time tests: prototype types and state-model signatures against the (unfrozen)
 * draft interface file docs/design/interfaces.draft.ts (v1.2). The draft file is read-only.
 */
import type {
  BookHandle,
  BookOpenOptions,
  ContentPoint as DraftContentPoint,
  Disposable as DraftDisposable,
  EncodingDiagnostic as DraftEncodingDiagnostic,
  EventBus,
  Reader,
  ReaderEventMap,
  Rect as DraftRect,
  RenditionOptions,
  SelectionContext,
  ViewTransform as DraftViewTransform,
  readerFactory
} from '../../../docs/design/interfaces.draft.ts';
import type {
  ContentPoint as ProtoContentPoint,
  Disposable as ProtoDisposable,
  EncodingDiagnostic as ProtoEncodingDiagnostic,
  Rect as ProtoRect,
  ViewTransform as ProtoViewTransform
} from '../src/types/prototype.ts';
import type { ReadonlyEventBus } from '../src/state/event-bus.ts';
import type { ReaderStatus, SelectionHandle, StateErrorCode, StateEventMap } from '../src/state/state-model.ts';
import type { ZipNameFallback } from '../src/encoding/zip-name.ts';
import type {
  ReaderEventMap as ProtoReaderEventMap,
  SelectionContextLike,
  SelectionEventMap as ProtoSelectionEventMap,
  SelectionMenuController as ProtoSelectionMenuController,
  SpreadLayoutMode
} from '../src/index.ts';
import type {
  ReaderEventMap as DraftReaderEventMap,
  SelectionAnchor,
  SelectionContext as DraftSelectionContext,
  SelectionEventMap as DraftSelectionEventMap,
  SelectionMenuController as DraftSelectionMenuController,
  SpreadMode
} from '../../../docs/design/interfaces.draft.ts';
import type { Assert, Equal, IsAssignable } from './type-assert.ts';

/* ---- EncodingDiagnostic: prototype extends draft with fallbackUsed ---------- */

export type T01_ProtoDiagnosticAssignableToDraft = Assert<IsAssignable<ProtoEncodingDiagnostic, DraftEncodingDiagnostic>>;
export type T02_DraftDiagnosticNotAssignableToProto = Assert<
  Equal<IsAssignable<DraftEncodingDiagnostic, ProtoEncodingDiagnostic>, false>
>;
export type T03_ProtoDiagnosticHasFallbackUsed = Assert<Equal<ProtoEncodingDiagnostic['fallbackUsed'], boolean>>;
export type T04_SourceUnionMatchesDraft = Assert<
  Equal<ProtoEncodingDiagnostic['source'], DraftEncodingDiagnostic['source']>
>;
export type T05_DiagnosticCommonFieldsMatch = Assert<
  Equal<
    Omit<ProtoEncodingDiagnostic, 'fallbackUsed'>,
    DraftEncodingDiagnostic
  >
>;

/* ---- Core coordinate/value types are exact matches -------------------------- */

export type T06_RectExact = Assert<Equal<ProtoRect, DraftRect>>;
export type T07_ViewTransformExact = Assert<Equal<ProtoViewTransform, DraftViewTransform>>;
export type T08_ContentPointExact = Assert<Equal<ProtoContentPoint, DraftContentPoint>>;
export type T09_DisposableExact = Assert<Equal<ProtoDisposable, DraftDisposable>>;

/* ---- Event bus: prototype read-only bus fits the draft interface ------------- */

export type T10_ReadonlyBusAssignableToDraftBus = Assert<
  IsAssignable<ReadonlyEventBus<StateEventMap>, EventBus<StateEventMap>>
>;

/* ---- SelectionHandle provides the draft SelectionContext core members ------- */

export type T11_SelectionHandleMatchesContextPick = Assert<
  IsAssignable<SelectionHandle, Pick<SelectionContext, 'id' | 'revision' | 'signal' | 'range' | 'isAlive'>>
>;

/* ---- State model unions ----------------------------------------------------- */

export type T12_ReaderStatusUnion = Assert<
  Equal<ReaderStatus, 'idle' | 'opening' | 'ready' | 'disposing' | 'disposed' | 'failed'>
>;
export type T13_StateErrorCodeUnion = Assert<
  Equal<StateErrorCode, 'INVALID_STATE' | 'ABORTED' | 'DISPOSED' | 'SELECTION_INVALIDATED' | 'NO_LOCATION'>
>;

/* ---- Draft options constraints that shape prototype behavior ---------------- */

export type T14_ZipFallbackMatchesDraft = Assert<
  Equal<ZipNameFallback, NonNullable<BookOpenOptions['zipNameFallback']>>
>;
export type T15_DraftViewHostIsIframeOnly = Assert<Equal<NonNullable<RenditionOptions['viewHost']>, 'iframe'>>;
export type T16_DraftReaderIsDisposable = Assert<IsAssignable<Reader, DraftDisposable>>;
export type T17_FactoryOpenResolvesReader = Assert<Equal<Awaited<ReturnType<typeof readerFactory.open>>, Reader>>;
export type T18_FactoryOpenBookResolvesBookHandle = Assert<
  Equal<Awaited<ReturnType<typeof readerFactory.openBook>>, BookHandle>
>;

/* ---- Spread (round 4): draft SpreadMode == prototype SpreadLayoutMode ------------- */

export type T19_SpreadModeMatchesDraft = Assert<Equal<SpreadLayoutMode, SpreadMode>>;

/* ---- Selection (round 4): prototype context/events/controller mirror the draft ---- */

type ProtoCtxCore = Pick<
  SelectionContextLike,
  'id' | 'revision' | 'signal' | 'text' | 'cfiRange' | 'anchor' | 'range' | 'rects' | 'boundingBox' | 'transform'
  | 'isCollapsed' | 'pointerType' | 'direction' | 'anchorPoint' | 'flow' | 'layout' | 'isAlive' | 'clear'
>;
type DraftCtxCore = Pick<
  DraftSelectionContext,
  'id' | 'revision' | 'signal' | 'text' | 'cfiRange' | 'anchor' | 'range' | 'rects' | 'boundingBox' | 'transform'
  | 'isCollapsed' | 'pointerType' | 'direction' | 'anchorPoint' | 'flow' | 'layout' | 'isAlive' | 'clear'
>;
export type T20_ProtoSelectionContextCoreAssignableToDraft = Assert<IsAssignable<ProtoCtxCore, DraftCtxCore>>;
export type T21_ProtoSelectionAnchorMatchesDraft = Assert<Equal<SelectionContextLike['anchor'], SelectionAnchor>>;
export type T22_ProtoSelectionEventKeysSubsetOfDraft = Assert<IsAssignable<keyof ProtoSelectionEventMap, keyof DraftSelectionEventMap>>;
export type T23_ProtoSelectionEventKeysCoverDraftSelectionEvents = Assert<
  IsAssignable<Extract<keyof DraftSelectionEventMap, `selection:${string}`>, keyof ProtoSelectionEventMap>
>;
export type T24_ProtoMenuCloseReasonsMatchDraft = Assert<
  Equal<ProtoSelectionEventMap['selection:menu:close']['reason'], DraftSelectionEventMap['selection:menu:close']['reason']>
>;
export type T25_ProtoMenuOpenSourceMatchesDraft = Assert<
  Equal<ProtoSelectionEventMap['selection:menu:open']['source'], DraftSelectionEventMap['selection:menu:open']['source']>
>;
export type T26_ProtoInvalidatedReasonMatchesDraft = Assert<
  Equal<ProtoReaderEventMap['selection:invalidated'], DraftReaderEventMap['selection:invalidated']>
>;
export type T27_ProtoMenuControllerCoreAssignableToDraft = Assert<
  IsAssignable<
    Pick<ProtoSelectionMenuController, 'setEnabled' | 'open' | 'close' | 'isOpen' | 'unregisterAction' | 'dispose'>,
    Pick<DraftSelectionMenuController, 'setEnabled' | 'open' | 'close' | 'isOpen' | 'unregisterAction' | 'dispose'>
  >
>;
export type T28_ProtoRegisterActionOptionsMatchDraft = Assert<
  Equal<
    NonNullable<Parameters<ProtoSelectionMenuController['registerAction']>[1]>,
    NonNullable<Parameters<DraftSelectionMenuController['registerAction']>[1]>
  >
>;

/* ---- Negative checks: these MUST be compile errors (verified by @ts-expect-error) */

declare const readOnlyBus: ReadonlyEventBus<StateEventMap>;
// @ts-expect-error ReadonlyEventBus must not expose emit (review B6)
readOnlyBus.emit('rendition:started', undefined);

declare const draftBus: EventBus<ReaderEventMap>;
// @ts-expect-error Draft EventBus has no emit (review B6)
draftBus.emit('reader:disposed', undefined);

// @ts-expect-error Draft viewHost only allows 'iframe' (review B1)
const badViewHost: NonNullable<RenditionOptions['viewHost']> = 'inline';

// @ts-expect-error ZIP fallback is explicit only: cp437 | gbk, never utf-8 (review B5)
const badZipFallback: NonNullable<BookOpenOptions['zipNameFallback']> = 'utf-8';

// @ts-expect-error EncodingDiagnostic.codec is required (review B5)
const missingCodec: DraftEncodingDiagnostic = { declared: null, source: 'default', replacementCount: 0, warnings: [] };

// @ts-expect-error Draft source union has no 'pattern' member; BOM-less UTF-16 pattern is reported as 'bom'
const badSource: DraftEncodingDiagnostic['source'] = 'pattern';

// @ts-expect-error StateErrorCode is a closed union
const badStateCode: StateErrorCode = 'NOT_A_CODE';

// @ts-expect-error Proto EncodingDiagnostic requires fallbackUsed
const missingFallbackUsed: ProtoEncodingDiagnostic = {
  declared: null,
  codec: 'utf-8',
  source: 'default',
  replacementCount: 0,
  warnings: []
};

export { badViewHost, badZipFallback, missingCodec, badSource, badStateCode, missingFallbackUsed };
