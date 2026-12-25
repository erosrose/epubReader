import type { DocKind, EncodingSource } from '../types/prototype.ts';
import { resolveLabel } from './labels.ts';
import { parseTagAttributes } from './delivery.ts';

export type BomEncoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'utf-32le' | 'utf-32be';

export interface BomInfo {
  readonly encoding: BomEncoding;
  readonly length: number;
}

export interface Detection {
  readonly declared: string | null;
  readonly selectedLabel: string;
  readonly source: EncodingSource;
  readonly bomLength: number;
  readonly warnings: readonly string[];
  readonly unsupportedUtf32: boolean;
}

export interface DetectOptions {
  readonly kind?: DocKind;
  readonly override?: string;
  readonly hint?: string;
  readonly defaultEncoding?: string;
}

export function detectBom(bytes: Uint8Array): BomInfo | null {
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0x00 && bytes[3] === 0x00) {
    return { encoding: 'utf-32le', length: 4 };
  }
  if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0xfe && bytes[3] === 0xff) {
    return { encoding: 'utf-32be', length: 4 };
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { encoding: 'utf-8', length: 3 };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { encoding: 'utf-16le', length: 2 };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { encoding: 'utf-16be', length: 2 };
  }
  return null;
}

/** BOM-less UTF-16 detection using the raw byte pattern of `<?xm` (little/big endian). */
export function looksLikeUtf16(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  const le = [0x3c, 0x00, 0x3f, 0x00, 0x78, 0x00, 0x6d, 0x00];
  const be = [0x00, 0x3c, 0x00, 0x3f, 0x00, 0x78, 0x00, 0x6d];
  if (bytes.length < 8) return null;
  if (le.every((b, i) => bytes[i] === b)) return 'utf-16le';
  if (be.every((b, i) => bytes[i] === b)) return 'utf-16be';
  return null;
}

function latin1(bytes: Uint8Array, start = 0, end = Math.min(bytes.length, start + 1024)): string {
  let out = '';
  for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i]!);
  return out;
}

function decodeUtf16Prefix(bytes: Uint8Array, encoding: 'utf-16le' | 'utf-16be', start: number): string {
  const slice = bytes.subarray(start, Math.min(bytes.length, start + 2048));
  const even = slice.subarray(0, slice.length - (slice.length % 2));
  try {
    return new TextDecoder(encoding).decode(even);
  } catch {
    return '';
  }
}

const XML_DECL_RE = /^<\?xml\s+[^>]*?encoding\s*=\s*["']\s*([^"'\s]+)\s*["']/i;

export function sniffXmlDeclString(text: string): string | null {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const m = XML_DECL_RE.exec(clean);
  return m ? m[1]! : null;
}

export function sniffXmlDeclBytes(bytes: Uint8Array, start = 0): string | null {
  return sniffXmlDeclString(latin1(bytes, start));
}

export interface MetaSniff {
  readonly label: string;
  readonly source: 'meta-charset' | 'meta-http-equiv';
}

function attrValue(tag: string, name: string): string | null {
  for (const attr of parseTagAttributes(tag)) {
    if (attr.name === name) return (attr.value ?? '').trim();
  }
  return null;
}

export function sniffMetaString(text: string): MetaSniff | null {
  const prefix = text.slice(0, 1024);
  const tagRe = /<meta\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(prefix)) !== null) {
    const tag = m[0];
    const charset = attrValue(tag, 'charset');
    if (charset !== null && charset !== '') return { label: charset, source: 'meta-charset' };
    const httpEquiv = attrValue(tag, 'http-equiv');
    const content = attrValue(tag, 'content');
    if (httpEquiv !== null && httpEquiv.toLowerCase() === 'content-type' && content !== null) {
      const cm = /charset\s*=\s*["']?([^"';\s]+)/i.exec(content);
      if (cm) return { label: cm[1]!, source: 'meta-http-equiv' };
    }
  }
  return null;
}

export function sniffMetaBytes(bytes: Uint8Array, start = 0): MetaSniff | null {
  return sniffMetaString(latin1(bytes, start));
}

const CSS_CHARSET_RE = /^@charset\s+"([^"]+)"\s*;/;

export function sniffCssCharsetString(text: string): string | null {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const m = CSS_CHARSET_RE.exec(clean);
  return m ? m[1]! : null;
}

export function sniffCssCharsetBytes(bytes: Uint8Array, start = 0): string | null {
  return sniffCssCharsetString(latin1(bytes, start));
}

function codecOf(label: string): string | null {
  try {
    return resolveLabel(label).codec;
  } catch {
    return label.trim().toLowerCase();
  }
}

function isCompatibleWithBom(declared: string, bomEncoding: 'utf-8' | 'utf-16le' | 'utf-16be'): boolean {
  const lower = declared.trim().toLowerCase();
  if (bomEncoding === 'utf-8') {
    return codecOf(declared) === 'utf-8';
  }
  if (lower === 'utf-16' || lower === 'ucs-2' || lower === 'unicode') return true;
  return codecOf(declared) === bomEncoding;
}

function sniffDeclared(bytes: Uint8Array, bom: BomInfo | null, kind: DocKind): string | null {
  if (bom && bom.encoding === 'utf-16le') {
    const text = decodeUtf16Prefix(bytes, 'utf-16le', bom.length);
    return sniffByKindString(text, kind);
  }
  if (bom && bom.encoding === 'utf-16be') {
    const text = decodeUtf16Prefix(bytes, 'utf-16be', bom.length);
    return sniffByKindString(text, kind);
  }
  const start = bom && bom.encoding === 'utf-8' ? bom.length : 0;
  return sniffByKindBytes(bytes, start, kind);
}

function sniffByKindString(text: string, kind: DocKind): string | null {
  if (kind === 'xml') return sniffXmlDeclString(text);
  if (kind === 'html') return sniffMetaString(text)?.label ?? null;
  return sniffCssCharsetString(text);
}

function sniffByKindBytes(bytes: Uint8Array, start: number, kind: DocKind): string | null {
  if (kind === 'xml') return sniffXmlDeclBytes(bytes, start);
  if (kind === 'html') return sniffMetaBytes(bytes, start)?.label ?? null;
  return sniffCssCharsetBytes(bytes, start);
}

export function detectEncoding(bytes: Uint8Array, options: DetectOptions = {}): Detection {
  const kind = options.kind ?? 'xml';
  const bom = detectBom(bytes);

  if (bom && (bom.encoding === 'utf-32le' || bom.encoding === 'utf-32be')) {
    return {
      declared: null,
      selectedLabel: bom.encoding,
      source: 'bom',
      bomLength: bom.length,
      warnings: [`UTF-32 BOM (${bom.encoding}) is detected but unsupported; refusing to misdecode as UTF-16`],
      unsupportedUtf32: true
    };
  }

  if (options.override !== undefined) {
    const declared = sniffDeclared(bytes, bom, kind);
    const warnings: string[] = [];
    if (bom && bom.encoding !== 'utf-32le' && bom.encoding !== 'utf-32be' && !isCompatibleWithBom(options.override, bom.encoding)) {
      warnings.push(`override "${options.override}" conflicts with BOM ${bom.encoding}`);
    }
    if (declared !== null && declared.trim().toLowerCase() !== options.override.trim().toLowerCase()) {
      warnings.push(`override "${options.override}" overrides declared "${declared}"`);
    }
    return { declared, selectedLabel: options.override, source: 'override', bomLength: bom ? bom.length : 0, warnings, unsupportedUtf32: false };
  }

  if (bom) {
    const bomEnc: 'utf-8' | 'utf-16le' | 'utf-16be' =
      bom.encoding === 'utf-8' ? 'utf-8' : bom.encoding === 'utf-16le' ? 'utf-16le' : 'utf-16be';
    if (bomEnc === 'utf-8') {
      const declared = sniffByKindBytes(bytes, bom.length, kind);
      const warnings: string[] = [];
      if (declared !== null && !isCompatibleWithBom(declared, 'utf-8')) {
        warnings.push(`bom-decl-conflict: UTF-8 BOM overrides declared "${declared}"`);
      }
      return { declared, selectedLabel: 'utf-8', source: 'bom', bomLength: bom.length, warnings, unsupportedUtf32: false };
    }
    const declared = sniffByKindString(decodeUtf16Prefix(bytes, bomEnc, bom.length), kind);
    const warnings: string[] = [];
    if (declared !== null && !isCompatibleWithBom(declared, bomEnc)) {
      warnings.push(`bom-decl-conflict: ${bomEnc.toUpperCase()} BOM overrides declared "${declared}"`);
    }
    return { declared, selectedLabel: bomEnc, source: 'bom', bomLength: bom.length, warnings, unsupportedUtf32: false };
  }

  if (kind === 'xml') {
    const pattern = looksLikeUtf16(bytes);
    if (pattern !== null) {
      const declared = sniffXmlDeclString(decodeUtf16Prefix(bytes, pattern, 0));
      const warnings = ['utf-16 pattern detected without BOM (<?xml byte pattern)'];
      if (declared !== null && !isCompatibleWithBom(declared, pattern)) {
        warnings.push(`bom-decl-conflict: ${pattern.toUpperCase()} byte pattern overrides declared "${declared}"`);
      }
      // The draft's source union has no separate "pattern" member; classify as BOM-class signal.
      return { declared, selectedLabel: pattern, source: 'bom', bomLength: 0, warnings, unsupportedUtf32: false };
    }
  }

  if (kind === 'xml') {
    const declared = sniffXmlDeclBytes(bytes);
    if (declared !== null) {
      return { declared, selectedLabel: declared, source: 'xml-decl', bomLength: 0, warnings: [], unsupportedUtf32: false };
    }
  } else if (kind === 'html') {
    const meta = sniffMetaBytes(bytes);
    if (meta !== null) {
      return { declared: meta.label, selectedLabel: meta.label, source: meta.source, bomLength: 0, warnings: [], unsupportedUtf32: false };
    }
  } else {
    const charset = sniffCssCharsetBytes(bytes);
    if (charset !== null) {
      return { declared: charset, selectedLabel: charset, source: 'css-charset', bomLength: 0, warnings: [], unsupportedUtf32: false };
    }
  }

  if (options.hint !== undefined) {
    return { declared: null, selectedLabel: options.hint, source: 'hint', bomLength: 0, warnings: [], unsupportedUtf32: false };
  }
  if (options.defaultEncoding !== undefined) {
    return { declared: null, selectedLabel: options.defaultEncoding, source: 'default', bomLength: 0, warnings: [], unsupportedUtf32: false };
  }
  return { declared: null, selectedLabel: 'utf-8', source: 'default', bomLength: 0, warnings: [], unsupportedUtf32: false };
}
