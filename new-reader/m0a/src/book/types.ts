/** Book-layer public types (subset of docs/design/interfaces.draft.ts v1.2). */

import type { EncodingDiagnostic, Disposable } from '../types/prototype.ts';
import type { ReadonlyEventBus } from '../state/event-bus.ts';

export type { Disposable, EncodingDiagnostic };

/** Reflowable vs fixed-layout (E-1505/E-1506); declared here to avoid a layout-module dependency. */
export type LayoutMode = 'reflowable' | 'pre-paginated';
export type Direction = 'ltr' | 'rtl';

export interface BookMetadata {
  readonly title: string;
  readonly authors: readonly string[];
  readonly language: string;
  readonly identifier: string;
  readonly publisher?: string;
  readonly raw: Readonly<Record<string, readonly string[]>>;
}

export interface SpineItem {
  readonly index: number;
  readonly id: string;
  readonly href: string;
  readonly linear: boolean;
  readonly mediaType?: string;
  readonly properties: readonly string[];
}

export interface ManifestItem {
  readonly id: string;
  readonly href: string;
  readonly mediaType: string;
  readonly properties: readonly string[];
  readonly fallback?: string;
}

export interface BookSummary {
  readonly key: string;
  readonly metadata: BookMetadata;
  readonly spine: readonly SpineItem[];
  readonly manifest: Readonly<Record<string, ManifestItem>>;
  readonly layout: LayoutMode;
  readonly direction: Direction;
  readonly encodings: Readonly<Record<string, EncodingDiagnostic>>;
}

export type BookSource =
  | { readonly type: 'arrayBuffer'; readonly data: ArrayBuffer }
  | { readonly type: 'base64'; readonly data: string }
  | { readonly type: 'opf'; readonly xml: string; readonly baseUrl?: string }
  | { readonly type: 'url'; readonly url: string }
  | { readonly type: 'directory'; readonly baseUrl: string }
  | { readonly type: 'json'; readonly data: unknown };

export interface BookOpenOptions {
  readonly defaultEncoding?: string;
  readonly encodingOverrides?: Readonly<Record<string, string>>;
  readonly lenientDecoding?: boolean;
  readonly zipNameFallback?: 'cp437' | 'gbk';
  readonly maxUncompressedBytes?: number;
}

export interface NavItem {
  readonly id?: string;
  readonly label: string;
  readonly href: string;
  readonly children: readonly NavItem[];
}

export interface NavigationMap {
  readonly toc: readonly NavItem[];
  readonly landmarks: readonly NavItem[];
}

export interface BookEventMap {
  'book:opened': { readonly key: string };
  'book:disposed': undefined;
  'encoding:detected': { readonly path: string; readonly diagnostic: EncodingDiagnostic };
}

export interface SectionHandle {
  readonly index: number;
  readonly href: string;
  readonly layout: LayoutMode;
  load(): Promise<void>;
  unload(): void;
  cfiFromRange(range: Range): string;
}

export interface LocationIndex {
  readonly total: number;
  locationFromCfi(cfi: string): number;
  percentageFromCfi(cfi: string): number;
  cfiFromLocation(location: number): string;
  cfiFromPercentage(percentage: number): string;
}

export interface BookHandle extends Disposable {
  readonly key: string;
  readonly summary: BookSummary;
  readonly navigation: NavigationMap;
  readonly events: ReadonlyEventBus<BookEventMap>;
  load(href: string): Promise<ArrayBuffer>;
  resolve(href: string): string;
  coverUrl(): Promise<string | null>;
  generateLocations(options?: { readonly signal?: AbortSignal }): Promise<LocationIndex>;
  section(target: string | number): SectionHandle;
  dispose(): Promise<void>;
}

export type { EncodingSource } from '../types/prototype.ts';

