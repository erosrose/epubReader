/**
 * M0a prototype-local types. Mirrors the subset of docs/design/interfaces.draft.ts (v1.2)
 * needed by the prototype, plus the Leader-approved extension `fallbackUsed`.
 * The draft itself is never modified or copied.
 */

export type EncodingSource =
  | 'override'
  | 'bom'
  | 'xml-decl'
  | 'meta-charset'
  | 'meta-http-equiv'
  | 'css-charset'
  | 'hint'
  | 'default';

export interface EncodingDiagnostic {
  readonly declared: string | null;
  readonly codec: string;
  readonly source: EncodingSource;
  readonly replacementCount: number;
  readonly warnings: readonly string[];
  /** Prototype extension (Leader decision): true when a requested label is unsupported
   *  natively and a controlled alias/table fallback was used. */
  readonly fallbackUsed: boolean;
}

export type DocKind = 'xml' | 'html' | 'css';

export interface DecodeOptions {
  readonly kind?: DocKind;
  readonly override?: string;
  readonly hint?: string;
  readonly defaultEncoding?: string;
  readonly lenient?: boolean;
}

export interface DecodeResult {
  readonly text: string;
  readonly diagnostic: EncodingDiagnostic;
}

export type CoordinateSpace = 'content-client' | 'host-client' | 'host-local';

export interface Rect {
  readonly space: CoordinateSpace;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface ViewTransform {
  readonly matrix: readonly [number, number, number, number, number, number];
  readonly hostViewport: { readonly width: number; readonly height: number };
}

export interface ContentPoint {
  readonly sectionIndex: string;
  readonly href: string;
  readonly x: number;
  readonly y: number;
  readonly space: 'content-client';
}

export interface Disposable {
  dispose(): void;
}

export interface VisualViewportLike {
  readonly offsetLeft: number;
  readonly offsetTop: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

export function makeRect(space: CoordinateSpace, left: number, top: number, width: number, height: number): Rect {
  return { space, left, top, right: left + width, bottom: top + height, width, height };
}
