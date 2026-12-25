/**
 * Book-layer opener (V1 encoding closed loop, prototype subset of interfaces.draft.ts v1.2).
 *
 * Pipeline: ZIP (ZIP filename chain) → container.xml → OPF → NCX/nav → manifest CSS/XHTML.
 * Decoded documents are served as UTF-8 with their legacy declaration rewritten (delivery).
 * Strict decoding is the default; `lenientDecoding: true` is the only path to U+FFFD.
 */
import { parseZip } from '../zip/minizip.ts';
import type { MiniZip, ZipEntry } from '../zip/minizip.ts';
import { decodeCss, decodeHtml, decodeXmlLike } from '../encoding/decode.ts';
import { normalizeDelivery, parseTagAttributes } from '../encoding/delivery.ts';
import { decodeOptionsForFile } from '../encoding/lenient.ts';
import { createEventBus } from '../state/event-bus.ts';
import type { ReadonlyEventBus } from '../state/event-bus.ts';
import { readerError, toReaderError } from '../errors.ts';
import { attr, findFirst, parseXml } from './xml-lite.ts';
import type { XmlNode } from './xml-lite.ts';
import type {
  BookEventMap,
  BookHandle,
  BookMetadata,
  BookOpenOptions,
  BookSource,
  BookSummary,
  Direction,
  EncodingDiagnostic,
  LayoutMode,
  ManifestItem,
  NavItem,
  NavigationMap,
  SpineItem
} from './types.ts';

export type { BookHandle, BookOpenOptions, BookSource, BookSummary } from './types.ts';

const CONTAINER_PATH = 'META-INF/container.xml';

export interface ZipNameEntryDiagnostic {
  readonly rawNameHex: string;
  readonly decoded: string;
  readonly source: string;
  readonly codec: string;
  readonly warnings: readonly string[];
}

export interface SectionView {
  readonly index: number;
  readonly href: string;
  readonly layout: LayoutMode;
  readonly mediaType?: string;
  load(): Promise<void>;
  unload(): void;
  cfiFromRange(range: Range): string;
  /** Decoded + delivery-normalised XHTML text, available after load(). */
  text(): string;
}

export interface LocationIndexLike {
  readonly total: number;
  locationFromCfi(cfi: string): number;
  percentageFromCfi(cfi: string): number;
  cfiFromLocation(location: number): string;
  cfiFromPercentage(percentage: number): string;
}

export interface OpenedBook extends BookHandle {
  readonly zipNames: readonly ZipNameEntryDiagnostic[];
  readonly zipNameWarnings: readonly string[];
  /** All archive entry paths (ZIP name chain applied), for resource delivery to the browser. */
  readonly archivePaths: readonly string[];
  /** Decoded (UTF-8, declaration-normalised) document text keyed by resolved archive path. */
  readonly documents: ReadonlyMap<string, string>;
  /** Last diagnostics, including the diagnostic attached to a strict-mode failure. */
  readonly diagnostics: Readonly<Record<string, EncodingDiagnostic>>;
}

export function dirnameOf(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx < 0 ? '' : path.slice(0, idx + 1);
}

/** Normalise a relative href against a directory base; keeps names verbatim (no percent-decoding). */
export function resolveHref(baseDir: string, href: string): string {
  const clean = href.split('#')[0]!.trim();
  const combined = clean.startsWith('/') ? clean.slice(1) : baseDir + clean;
  const out: string[] = [];
  for (const part of combined.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function base64ToBytes(data: string): Uint8Array {
  const buf = atob(data.replace(/\s+/g, ''));
  const out = new Uint8Array(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = buf.charCodeAt(i);
  return out;
}

function hexOf(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

type ResolvedSource =
  | { readonly kind: 'archive'; readonly bytes: Uint8Array }
  | { readonly kind: 'opf'; readonly xml: string; readonly baseUrl: string };

function resolveSource(source: BookSource): ResolvedSource {
  if (source.type === 'arrayBuffer') return { kind: 'archive', bytes: new Uint8Array(source.data) };
  if (source.type === 'base64') return { kind: 'archive', bytes: base64ToBytes(source.data) };
  if (source.type === 'opf') return { kind: 'opf', xml: source.xml, baseUrl: source.baseUrl ?? '' };
  throw readerError('UNSUPPORTED_FORMAT', `BookSource type "${source.type}" is not supported by the M0a book layer`);
}

function firstText(node: XmlNode, local: string): string {
  const found = findFirst(node, local);
  return found ? found.text.trim() : '';
}

function allTexts(node: XmlNode, local: string): string[] {
  const out: string[] = [];
  const walk = (n: XmlNode): void => {
    for (const child of n.children) {
      if (child.local === local) out.push(child.text.trim());
      walk(child);
    }
  };
  walk(node);
  return out;
}

function findAllLocal(node: XmlNode, local: string): XmlNode[] {
  const out: XmlNode[] = [];
  const walk = (n: XmlNode): void => {
    for (const c of n.children) {
      if (c.local === local) out.push(c);
      walk(c);
    }
  };
  walk(node);
  return out;
}

function navPointsFrom(navMap: XmlNode | null, baseDir: string): NavItem[] {
  if (!navMap) return [];
  const items: NavItem[] = [];
  for (const point of navMap.children) {
    if (point.local !== 'navpoint') continue;
    const label = firstText(point, 'text');
    const content = findFirst(point, 'content');
    const src = content ? attr(content, 'src') ?? '' : '';
    const id = attr(point, 'id');
    items.push({
      ...(id !== null ? { id } : {}),
      label,
      href: resolveHref(baseDir, src),
      children: navPointsFrom(point.children.length > 0 ? { name: 'navmap', local: 'navmap', attrs: {}, children: point.children, text: '' } : null, baseDir)
    });
  }
  return items;
}

function navItemsFromList(list: XmlNode, baseDir: string): NavItem[] {
  const out: NavItem[] = [];
  for (const li of list.children) {
    if (li.local !== 'li') continue;
    const anchor = findFirst(li, 'a');
    const span = findFirst(li, 'span');
    const labelNode = anchor ?? span;
    const label = labelNode ? labelNode.text.trim() : '';
    const href = anchor ? resolveHref(baseDir, attr(anchor, 'href') ?? '') : '';
    const nested = findFirst(li, 'ol');
    out.push({ label, href, children: nested ? navItemsFromList(nested, baseDir) : [] });
  }
  return out;
}

function navDocToc(doc: XmlNode, baseDir: string): NavItem[] {
  const navs = findAllLocal(doc, 'nav');
  const tocNav = navs.find((n) => `${attr(n, 'epub:type') ?? attr(n, 'type') ?? ''}`.toLowerCase().includes('toc'));
  const chosen = tocNav ?? navs[0];
  if (!chosen) return [];
  const list = findFirst(chosen, 'ol');
  return list ? navItemsFromList(list, baseDir) : [];
}

function parseContainerXml(containerText: string): string {
  const doc = parseXml(containerText);
  const rootfile = findFirst(doc, 'rootfile');
  const fullPath = rootfile ? attr(rootfile, 'full-path') : null;
  if (!fullPath) throw readerError('MISSING_OPF', 'container.xml has no rootfile full-path');
  return resolveHref('', fullPath);
}

interface ParsedOpf {
  readonly metadata: BookMetadata;
  readonly manifest: Record<string, ManifestItem>;
  readonly spine: SpineItem[];
  readonly layout: LayoutMode;
  readonly direction: Direction;
  readonly tocId: string | null;
  readonly navHref: string | null;
  readonly opfDir: string;
}

function parseOpfDocument(opfXml: string, opfPath: string): ParsedOpf {
  const doc = parseXml(opfXml);
  const pkg = findFirst(doc, 'package');
  if (!pkg) throw readerError('MISSING_OPF', 'OPF package element not found');
  const opfDir = dirnameOf(opfPath);
  const metadataNode = findFirst(pkg, 'metadata') ?? pkg;
  const raw: Record<string, string[]> = {};
  for (const node of metadataNode.children) {
    const bucket = raw[node.local] ?? [];
    bucket.push(node.text.trim());
    raw[node.local] = bucket;
  }
  const publisher = firstText(metadataNode, 'publisher');

  const manifest: Record<string, ManifestItem> = {};
  const manifestNode = findFirst(pkg, 'manifest');
  let navHref: string | null = null;
  if (manifestNode) {
    for (const item of manifestNode.children) {
      if (item.local !== 'item') continue;
      const id = attr(item, 'id') ?? '';
      const href = resolveHref(opfDir, attr(item, 'href') ?? '');
      const mediaType = attr(item, 'media-type') ?? '';
      const properties = (attr(item, 'properties') ?? '').split(/\s+/).filter((p) => p !== '');
      const fallback = attr(item, 'fallback');
      manifest[id] = { id, href, mediaType, properties, ...(fallback !== null ? { fallback } : {}) };
      if (properties.includes('nav')) navHref = href;
    }
  }

  const spineNode = findFirst(pkg, 'spine');
  const tocId = spineNode ? attr(spineNode, 'toc') : null;
  const spine: SpineItem[] = [];
  if (spineNode) {
    for (const ref of spineNode.children) {
      if (ref.local !== 'itemref') continue;
      const idref = attr(ref, 'idref') ?? '';
      const item = manifest[idref];
      if (!item) continue;
      spine.push({
        index: spine.length,
        id: idref,
        href: item.href,
        linear: (attr(ref, 'linear') ?? 'yes').toLowerCase() !== 'no',
        ...(item.mediaType ? { mediaType: item.mediaType } : {}),
        properties: (attr(ref, 'properties') ?? '').split(/\s+/).filter((p) => p !== '')
      });
    }
  }

  let layout: LayoutMode = 'reflowable';
  for (const meta of findAllLocal(metadataNode, 'meta')) {
    if (attr(meta, 'property') === 'rendition:layout' && meta.text.trim() === 'pre-paginated') layout = 'pre-paginated';
  }
  const progression = spineNode ? attr(spineNode, 'page-progression-direction') : null;
  const direction: Direction = progression !== null && progression.toLowerCase() === 'rtl' ? 'rtl' : 'ltr';

  return {
    metadata: {
      title: firstText(metadataNode, 'title'),
      authors: allTexts(metadataNode, 'creator').filter((a) => a !== ''),
      language: firstText(metadataNode, 'language'),
      identifier: firstText(metadataNode, 'identifier'),
      ...(publisher !== '' ? { publisher } : {}),
      raw
    },
    manifest,
    spine,
    layout,
    direction,
    tocId,
    navHref,
    opfDir
  };
}

class OpenedBookImpl implements OpenedBook {
  readonly key: string;
  readonly summary: BookSummary;
  readonly navigation: NavigationMap;
  readonly events: ReadonlyEventBus<BookEventMap>;
  readonly zipNames: readonly ZipNameEntryDiagnostic[];
  readonly zipNameWarnings: readonly string[];
  readonly archivePaths: readonly string[];
  readonly documents: ReadonlyMap<string, string>;
  readonly diagnostics: Readonly<Record<string, EncodingDiagnostic>>;
  private readonly archive: MiniZip | null;
  private readonly opfDir: string;
  private readonly sectionByHref: Map<string, SpineItem>;
  private readonly bus: ReturnType<typeof createEventBus<BookEventMap>>;
  private readonly sectionText = new Map<string, string>();
  private disposed = false;
  private disposePromise: Promise<void> | null = null;
  private readonly knownPaths = new Set<string>();

  constructor(init: {
    readonly key: string;
    readonly summary: BookSummary;
    readonly navigation: NavigationMap;
    readonly archive: MiniZip | null;
    readonly opfDir: string;
    readonly sectionByHref: Map<string, SpineItem>;
    readonly zipNames: readonly ZipNameEntryDiagnostic[];
    readonly zipNameWarnings: readonly string[];
    readonly archivePaths: readonly string[];
    readonly documents: ReadonlyMap<string, string>;
    readonly diagnostics: Readonly<Record<string, EncodingDiagnostic>>;
  }) {
    this.key = init.key;
    this.summary = init.summary;
    this.navigation = init.navigation;
    this.archive = init.archive;
    this.opfDir = init.opfDir;
    this.sectionByHref = init.sectionByHref;
    this.zipNames = init.zipNames;
    this.zipNameWarnings = init.zipNameWarnings;
    this.archivePaths = init.archivePaths;
    this.documents = init.documents;
    this.diagnostics = init.diagnostics;
    this.bus = createEventBus<BookEventMap>();
    this.events = this.bus.bus;
    for (const item of Object.values(init.summary.manifest)) this.knownPaths.add(item.href);
    for (const sp of init.summary.spine) this.knownPaths.add(sp.href);
    for (const name of init.archive?.names() ?? []) this.knownPaths.add(name);
  }

  resolve(href: string): string {
    const clean = href.split('#')[0]!.trim();
    if (clean.startsWith('/')) return resolveHref('', clean);
    // Callers may pass either an archive-root path (spine href / manifest href) or a path
    // relative to the OPF directory; prefer an exact archive/manifest match first.
    if (this.knownPaths.has(clean)) return clean;
    const relative = resolveHref(this.opfDir, clean);
    if (this.knownPaths.has(relative)) return relative;
    if (this.archive?.byPath.has(clean)) return clean;
    return relative;
  }

  private entryFor(resolvedHref: string, report: boolean): ZipEntry {
    if (!this.archive) {
      throw readerError('RESOURCE_MISSING', `OPF-only source has no archive entry for ${resolvedHref}`);
    }
    const entry = this.archive.byPath.get(resolvedHref);
    if (entry) return entry;
    const lower = resolvedHref.toLowerCase();
    const caseInsensitive = this.archive.names().filter((n) => n.toLowerCase() === lower);
    if (caseInsensitive.length === 1) return this.archive.byPath.get(caseInsensitive[0]!)!;
    throw readerError(report ? 'MISSING_SECTION' : 'RESOURCE_MISSING', `Resource not found in archive: ${resolvedHref}`);
  }

  async load(href: string): Promise<ArrayBuffer> {
    if (this.disposed) throw readerError('DISPOSED', 'BookHandle has been disposed');
    const resolved = this.resolve(href);
    const decoded = this.documents.get(resolved);
    if (decoded !== undefined) return bytesToArrayBuffer(new TextEncoder().encode(decoded));
    if (!this.archive) throw readerError('RESOURCE_MISSING', `OPF-only source has no archive entry for ${resolved}`);
    const entry = this.entryFor(resolved, false);
    try {
      return bytesToArrayBuffer(await this.archive.readEntry(entry));
    } catch (error) {
      throw toReaderError(error);
    }
  }

  section(target: string | number): SectionView {
    if (this.disposed) throw readerError('DISPOSED', 'BookHandle has been disposed');
    let item: SpineItem | undefined;
    if (typeof target === 'number') {
      item = this.summary.spine[target];
    } else {
      item = this.sectionByHref.get(this.resolve(target)) ?? this.summary.spine.find((s) => s.id === target);
    }
    if (!item) throw readerError('MISSING_SECTION', `Spine section not found: ${target}`);
    const resolved = item.href;
    if (!this.archive) {
      throw readerError('MISSING_SECTION', `Archive-backed section required: ${resolved}`);
    }
    // The spine href must resolve to a real archive entry (ZIP name chain); a missing entry is a
    // MISSING_SECTION, never a fuzzy name match.
    const entry = this.archive.byPath.get(resolved) ?? this.archive.byPath.get(
      this.archive.names().find((n) => n.toLowerCase() === resolved.toLowerCase()) ?? ''
    );
    if (!entry) throw readerError('MISSING_SECTION', `Spine section entry not found in archive: ${resolved}`);
    const hasDiagnostic = this.documents.has(resolved) || this.diagnostics[resolved] !== undefined;
    if (!hasDiagnostic) {
      const failed = this.diagnostics[resolved];
      void failed;
      throw readerError('MISSING_SECTION', `Spine section could not be decoded: ${resolved}`);
    }
    const self = this;
    return {
      index: item.index,
      href: item.href,
      layout: this.summary.layout,
      ...(item.mediaType ? { mediaType: item.mediaType } : {}),
      async load(): Promise<void> {
        if (self.disposed) throw readerError('DISPOSED', 'BookHandle has been disposed');
        const text = self.documents.get(resolved);
        if (text === undefined) throw readerError('MISSING_SECTION', `Spine section could not be decoded: ${resolved}`);
        self.sectionText.set(resolved, text);
      },
      unload(): void {
        self.sectionText.delete(resolved);
      },
      cfiFromRange(): string {
        return `epubcfi(/6/${(item!.index + 1) * 2}!/4/2/2)`;
      },
      text(): string {
        return self.sectionText.get(resolved) ?? '';
      }
    };
  }

  async coverUrl(): Promise<string | null> {
    return null;
  }

  async generateLocations(): Promise<LocationIndexLike> {
    const total = Math.max(1, this.summary.spine.length);
    return {
      total,
      locationFromCfi: (cfi: string): number => Math.min(total, Math.max(1, spineStep(cfi))),
      percentageFromCfi: (cfi: string): number => Math.min(1, Math.max(0, (Math.max(1, spineStep(cfi)) - 1) / total)),
      cfiFromLocation: (location: number): string => `epubcfi(/6/${Math.min(total, Math.max(1, Math.round(location))) * 2}!/4/2/2)`,
      cfiFromPercentage: (percentage: number): string =>
        `epubcfi(/6/${Math.min(total, Math.max(1, Math.ceil(Math.min(1, Math.max(0, percentage)) * total))) * 2}!/4/2/2)`
    };
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    this.disposed = true;
    this.disposePromise = Promise.resolve().then(() => {
      this.bus.emit('book:disposed', undefined);
    });
    return this.disposePromise;
  }

  emitEncodingDetected(path: string, diagnostic: EncodingDiagnostic): void {
    this.bus.emit('encoding:detected', { path, diagnostic });
  }

  emitOpened(): void {
    this.bus.emit('book:opened', { key: this.key });
  }
}

function spineStep(cfi: string): number {
  const m = /epubcfi\(\/6\/(\d+)/.exec(cfi);
  return m ? Math.floor(Number(m[1]) / 2) : 1;
}

function withWarnings(diagnostic: EncodingDiagnostic, extra: readonly string[]): EncodingDiagnostic {
  if (extra.length === 0) return diagnostic;
  return { ...diagnostic, warnings: [...diagnostic.warnings, ...extra] };
}

export async function openBookImpl(source: BookSource, options: BookOpenOptions = {}): Promise<OpenedBook> {
  const resolvedSource = resolveSource(source);
  const encodings: Record<string, EncodingDiagnostic> = {};
  const documents = new Map<string, string>();
  const zipNames: ZipNameEntryDiagnostic[] = [];
  const zipNameWarnings: string[] = [];
  const cssHints = new Map<string, string>();

  /**
   * Lenient recovery for a declared UTF-8 document whose bytes are actually legacy GBK.
   * Only runs in lenientDecoding mode, only when the UTF-8 attempt produced many replacement
   * characters (>= 4), and only when GBK decoding produces strictly fewer replacements. The
   * diagnostic keeps the declared codec and the original replacement count, and adds a warning
   * recording the recovery (review B5: never silently mojibake, always observable).
   */
  const maybeLenientGbkRecover = (
    path: string,
    bytes: Uint8Array,
    mediaType: string | null,
    result: { readonly text: string; readonly diagnostic: EncodingDiagnostic }
  ): { readonly text: string; readonly diagnostic: EncodingDiagnostic } => {
    if (options.lenientDecoding !== true) return result;
    if (result.diagnostic.codec !== 'utf-8') return result;
    if (result.diagnostic.replacementCount < 4) return result;
    const lower = path.toLowerCase();
    const type = (mediaType ?? '').toLowerCase();
    let gbkResult: { readonly text: string; readonly diagnostic: EncodingDiagnostic };
    try {
      const gbkOpts = { ...decodeOptionsForFile(path, options), override: 'gbk', lenient: true };
      if (type === 'text/css' || lower.endsWith('.css')) gbkResult = decodeCss(bytes, gbkOpts);
      else if (type === 'text/html' || lower.endsWith('.html') || lower.endsWith('.htm')) gbkResult = decodeHtml(bytes, gbkOpts);
      else gbkResult = decodeXmlLike(bytes, gbkOpts);
    } catch {
      return result;
    }
    if (gbkResult.diagnostic.replacementCount >= result.diagnostic.replacementCount) return result;
    const n = result.diagnostic.replacementCount;
    const m = gbkResult.diagnostic.replacementCount;
    const warnings = [
      ...result.diagnostic.warnings,
      `lenient recovery: declared utf-8 produced ${n} U+FFFD; decoded as gb18030 (${m} U+FFFD) and kept declared label`
    ];
    return {
      text: gbkResult.text,
      diagnostic: { ...result.diagnostic, replacementCount: n, warnings }
    };
  };

  const decodeFile = (
    path: string,
    bytes: Uint8Array,
    mediaType: string | null,
    hint?: string
  ): { readonly text: string; readonly diagnostic: EncodingDiagnostic } => {
    const baseOpts = decodeOptionsForFile(path, options);
    const opts = hint !== undefined && baseOpts.override === undefined && baseOpts.hint === undefined
      ? { ...baseOpts, hint }
      : baseOpts;
    const lower = path.toLowerCase();
    const type = (mediaType ?? '').toLowerCase();
    try {
      if (type === 'text/css' || lower.endsWith('.css')) {
        // Review B5 #7: a stylesheet with no valid byte-0 @charset inherits the environment
        // encoding of the referencing first spine document (documented as hint, never declared).
        const cssHint = hint ?? [...cssHints.values()][0];
        const cssOpts = cssHint !== undefined && opts.override === undefined && opts.hint === undefined
          ? { ...opts, hint: cssHint }
          : opts;
        const raw = decodeCss(bytes, cssOpts);
        const r = maybeLenientGbkRecover(path, bytes, mediaType, { text: raw.text, diagnostic: raw.diagnostic });
        const diagnostic = withWarnings(r.diagnostic, zipNameWarnings);
        encodings[path] = diagnostic;
        const text = normalizeDelivery(r.text, 'css');
        documents.set(path, text);
        return { text, diagnostic };
      }
      if (type === 'text/html' || lower.endsWith('.html') || lower.endsWith('.htm')) {
        const raw = decodeHtml(bytes, opts);
        const r = maybeLenientGbkRecover(path, bytes, mediaType, { text: raw.text, diagnostic: raw.diagnostic });
        const diagnostic = withWarnings(r.diagnostic, zipNameWarnings);
        encodings[path] = diagnostic;
        const text = normalizeDelivery(r.text, 'html');
        documents.set(path, text);
        return { text, diagnostic };
      }
      const raw = decodeXmlLike(bytes, opts);
      const r = maybeLenientGbkRecover(path, bytes, mediaType, { text: raw.text, diagnostic: raw.diagnostic });
      const diagnostic = withWarnings(r.diagnostic, zipNameWarnings);
      encodings[path] = diagnostic;
      const text = normalizeDelivery(r.text, 'xml');
      documents.set(path, text);
      return { text, diagnostic };
    } catch (error) {
      const diagnostic = (error as { diagnostic?: EncodingDiagnostic | null }).diagnostic;
      if (diagnostic) encodings[path] = diagnostic;
      throw error;
    }
  };

  let archive: MiniZip | null = null;
  let opfPath = '';
  let opfXml = '';

  if (resolvedSource.kind === 'archive') {
    try {
      archive = parseZip(resolvedSource.bytes, {
        zipNameFallback: options.zipNameFallback ?? 'cp437',
        ...(options.maxUncompressedBytes !== undefined ? { maxUncompressedBytes: options.maxUncompressedBytes } : {})
      });
    } catch (error) {
      throw toReaderError(error);
    }
    const zip: MiniZip = archive;
    for (const entry of zip.entries) {
      const warnings = [...entry.nameWarnings];
      // Explicit fallback-gbk is a lossy legacy-name fallback: record it as an archive warning.
      if (entry.nameSource === 'fallback-gbk') {
        warnings.push(`zip-name: entry decoded with explicit fallback (gbk), lossy legacy path (entry: ${entry.path})`);
      }
      zipNames.push({
        rawNameHex: hexOf(entry.rawName),
        decoded: entry.path,
        source: entry.nameSource,
        codec: entry.nameCodec,
        warnings
      });
      zipNameWarnings.push(...warnings);
    }

    let containerBytes: Uint8Array;
    try {
      containerBytes = await zip.read(CONTAINER_PATH);
    } catch (error) {
      throw toReaderError(error);
    }
    let containerText: string;
    try {
      containerText = decodeFile(CONTAINER_PATH, containerBytes, 'application/xml').text;
    } catch (error) {
      throw toReaderError(error);
    }
    const declaredOpfPath = parseContainerXml(containerText);
    let opfEntry = zip.byPath.get(declaredOpfPath);
    if (!opfEntry) {
      // Archive name recovery: the OPF declared inside container.xml names the real entry; it is
      // used only when it matches an entry under the deterministic CP437 fallback (never a fuzzy
      // guess), and the recovery is recorded as a warning.
      const matched = zip.names().filter((n) => n.toLowerCase().endsWith('.opf'));
      const byTail = matched.find((n) => {
        const entry = zip.byPath.get(n)!;
        return entry.nameSource.startsWith('recovery-') && n !== declaredOpfPath && n.toLowerCase().endsWith(declaredOpfPath.split('/').pop()!.toLowerCase());
      });
      if (byTail) {
        opfEntry = zip.byPath.get(byTail)!;
      }
    }
    if (!opfEntry) throw readerError('MISSING_OPF', `OPF entry not found in archive: ${declaredOpfPath}`);
    opfPath = opfEntry.path;
    let opfBytes: Uint8Array;
    try {
      opfBytes = await zip.readEntry(opfEntry);
    } catch (error) {
      throw toReaderError(error);
    }
    try {
      opfXml = decodeFile(opfPath, opfBytes, 'application/xml').text;
    } catch (error) {
      throw toReaderError(error);
    }
  } else {
    opfPath = resolvedSource.baseUrl.toLowerCase().endsWith('.opf')
      ? resolveHref('', resolvedSource.baseUrl)
      : resolveHref(resolvedSource.baseUrl, 'book.opf');
    try {
      opfXml = decodeFile(opfPath, new TextEncoder().encode(resolvedSource.xml), 'application/xml').text;
    } catch (error) {
      throw toReaderError(error);
    }
  }

  const parsed = parseOpfDocument(opfXml, opfPath);
  const sectionByHref = new Map<string, SpineItem>();
  for (const item of parsed.spine) sectionByHref.set(item.href, item);

  const navItems: NavItem[] = [];
  if (archive) {
    const zip: MiniZip = archive;
    const candidates: { readonly href: string; readonly mediaType: string | null; readonly mode: 'ncx' | 'nav' }[] = [];
    const ncxItem = parsed.tocId ? parsed.manifest[parsed.tocId] : undefined;
    if (ncxItem) candidates.push({ href: ncxItem.href, mediaType: ncxItem.mediaType, mode: 'ncx' });
    if (parsed.navHref) candidates.push({ href: parsed.navHref, mediaType: 'application/xhtml+xml', mode: 'nav' });
    for (const candidate of candidates) {
      const entry = zip.byPath.get(candidate.href);
      if (!entry) continue;
      let navBytes: Uint8Array;
      try {
        navBytes = await zip.readEntry(entry);
      } catch (error) {
        throw toReaderError(error);
      }
      let navText: string;
      try {
        navText = decodeFile(candidate.href, navBytes, candidate.mediaType).text;
      } catch (error) {
        throw toReaderError(error);
      }
      const doc = parseXml(navText);
      const items = candidate.mode === 'ncx' ? navPointsFrom(findFirst(doc, 'navmap'), parsed.opfDir) : navDocToc(doc, parsed.opfDir);
      if (items.length > 0) {
        navItems.push(...items);
        break;
      }
    }

    // Eagerly decode manifest documents so strict-mode failures surface from openBook and the
    // encoding diagnostics are complete for CSS, XHTML and HTML resources. Chapters decode
    // before stylesheets so the stylesheet hint (referencing document encoding) is available.
    const isTextDoc = (mediaType: string): boolean =>
      mediaType === 'application/xhtml+xml' || mediaType === 'text/html' || mediaType === 'text/css';
    const decodeManifestItem = async (item: ManifestItem): Promise<void> => {
      if (encodings[item.href] !== undefined) return;
      const entry = zip.byPath.get(item.href);
      if (!entry) {
        if (parsed.spine.some((sp) => sp.href === item.href)) {
          throw readerError('RESOURCE_MISSING', `Spine resource not found in archive: ${item.href}`);
        }
        return;
      }
      let docBytes: Uint8Array;
      try {
        docBytes = await zip.readEntry(entry);
      } catch (error) {
        throw toReaderError(error);
      }
      try {
        const decoded = decodeFile(item.href, docBytes, item.mediaType);
        if (item.mediaType !== 'text/css') collectCssHints(item.href, decoded.text, decoded.diagnostic.codec);
      } catch (error) {
        throw toReaderError(error);
      }
    };
    const collectCssHints = (docPath: string, text: string, codec: string): void => {
      const baseDir = dirnameOf(docPath);
      const tagRe = /<link\b[^>]*>/gi;
      let m: RegExpExecArray | null;
      while ((m = tagRe.exec(text)) !== null) {
        const attrs = parseTagAttributes(m[0]);
        let rel = '';
        let href = '';
        for (const a of attrs) {
          if (a.name === 'rel' && a.value !== null) rel = a.value.toLowerCase();
          if (a.name === 'href' && a.value !== null) href = a.value;
        }
        if (href === '' || !rel.split(/\s+/).includes('stylesheet')) continue;
        const resolved = resolveHref(baseDir, href);
        if (!cssHints.has(resolved)) cssHints.set(resolved, codec);
      }
    };
    const manifestItems = Object.values(parsed.manifest);
    for (const item of manifestItems) {
      if (item.mediaType === 'text/css' || !isTextDoc(item.mediaType)) continue;
      await decodeManifestItem(item);
    }
    for (const item of manifestItems) {
      if (item.mediaType !== 'text/css') continue;
      await decodeManifestItem(item);
    }
  }

  const summary: BookSummary = {
    key: opfPath,
    metadata: parsed.metadata,
    spine: parsed.spine,
    manifest: parsed.manifest,
    layout: parsed.layout,
    direction: parsed.direction,
    encodings
  };
  const navigation: NavigationMap = { toc: navItems, landmarks: [] };

  const book = new OpenedBookImpl({
    key: opfPath,
    summary,
    navigation,
    archive,
    opfDir: parsed.opfDir,
    sectionByHref,
    zipNames,
    zipNameWarnings,
    archivePaths: archive?.names() ?? [opfPath],
    documents,
    diagnostics: encodings
  });
  for (const [path, diagnostic] of Object.entries(encodings)) {
    book.emitEncodingDetected(path, diagnostic);
  }
  book.emitOpened();
  return book;
}

/** Deterministic key for an archive: sha-256 not needed here; OPF path + entry count is enough for M0a. */
export type { OpenedBook as BookHandleImpl };
export type { LocationIndexLike as LocationIndex };