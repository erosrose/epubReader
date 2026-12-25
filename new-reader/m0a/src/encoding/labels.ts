/**
 * Encoding label resolution for M0a.
 * - Deterministic aliases for labels TextDecoder does not accept natively (cp932, eucjp, cp437...).
 * - Strict ISO-8859-1 is a 1:1 byte->code point mapping (TextDecoder aliases iso-8859-1 to windows-1252).
 * - GBK/GB18030 codec is normalized to gb18030 while the original `declared` label is preserved.
 * - Controlled fallback is recorded via `fallbackUsed`.
 */

export type CustomCodec = 'iso-8859-1' | 'cp437';

export interface ResolvedLabel {
  readonly declaredLabel: string;
  readonly codec: string;
  readonly nativeLabel: string | null;
  readonly custom: CustomCodec | null;
  readonly fallbackUsed: boolean;
  readonly warnings: readonly string[];
}

export class UnsupportedEncodingError extends Error {
  readonly code = 'UNSUPPORTED_ENCODING';
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedEncodingError';
  }
}

/** CP437 upper half (0x80..0xFF). Needed because TextDecoder has no cp437 label. */
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';

/** Canonical alias table for labels that native TextDecoder rejects or that need strict handling. */
const ALIASES: Readonly<Record<string, string>> = {
  'cp437': 'cp437',
  'ibm437': 'cp437',
  '437': 'cp437',
  'oem-us': 'cp437',
  'cp932': 'shift_jis',
  'ms932': 'shift_jis',
  'windows-31j': 'shift_jis',
  'eucjp': 'euc-jp',
  'x-euc-jp': 'euc-jp',
  'cseucpkdfmtjapanese': 'euc-jp',
  'euckr': 'euc-kr',
  'ks_c_5601-1987': 'euc-kr',
  'ksc5601': 'euc-kr',
  'windows-949': 'euc-kr',
  'cp949': 'euc-kr',
  'gb2312': 'gb18030',
  'gb_2312': 'gb18030',
  'gb_2312-80': 'gb18030',
  'gbk': 'gb18030',
  'gb18030': 'gb18030',
  'gb-18030': 'gb18030',
  'cp936': 'gb18030',
  'ms936': 'gb18030',
  'x-gbk': 'gb18030',
  'big5': 'big5',
  'big5-hkscs': 'big5',
  'shift_jis': 'shift_jis',
  'shift-jis': 'shift_jis',
  'sjis': 'shift_jis',
  'x-sjis': 'shift_jis',
  'ms_kanji': 'shift_jis',
  'csshiftjis': 'shift_jis',
  'euc-jp': 'euc-jp',
  'euc-kr': 'euc-kr',
  'iso-8859-1': 'iso-8859-1',
  'iso_8859-1': 'iso-8859-1',
  'iso8859-1': 'iso-8859-1',
  'iso-ir-100': 'iso-8859-1',
  'csisolatin1': 'iso-8859-1',
  'latin1': 'iso-8859-1',
  'l1': 'iso-8859-1',
  'windows-1252': 'windows-1252',
  'cp1252': 'windows-1252',
  'x-cp1252': 'windows-1252',
  'us-ascii': 'utf-8',
  'ascii': 'utf-8',
  'utf-8': 'utf-8',
  'utf8': 'utf-8',
  'utf-16le': 'utf-16le',
  'utf16le': 'utf-16le',
  'utf-16be': 'utf-16be',
  'utf16be': 'utf-16be',
  'utf-16': 'utf-16le'
};

function normalizeRaw(label: string): string {
  return label.trim().toLowerCase();
}

function probeNative(label: string): string | null {
  try {
    return new TextDecoder(label, { fatal: true }).encoding;
  } catch {
    return null;
  }
}

function canonicalCodec(nativeEncoding: string, raw: string): string {
  if (nativeEncoding === 'gbk' || nativeEncoding === 'gb18030') return 'gb18030';
  if ((raw === 'iso-8859-1' || raw === 'latin1' || raw === 'latin-1') && nativeEncoding === 'windows-1252') {
    return 'iso-8859-1';
  }
  return nativeEncoding;
}

export function cp437Decode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    out += b < 0x80 ? String.fromCharCode(b) : CP437_HIGH[b - 0x80]!;
  }
  return out;
}

/** Strict 1:1 ISO-8859-1: each byte maps to the code point of the same value. */
export function iso88591Decode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]!);
  return out;
}

export function resolveLabel(label: string): ResolvedLabel {
  const raw = normalizeRaw(label);
  if (raw === '') throw new UnsupportedEncodingError('Empty encoding label');

  // ISO-8859-1 must be strict 1:1, not WHATWG's windows-1252 alias.
  if (raw === 'iso-8859-1' || raw === 'iso_8859-1' || raw === 'iso8859-1' || raw === 'iso-ir-100' || raw === 'csisolatin1' || raw === 'latin1' || raw === 'l1') {
    return { declaredLabel: label, codec: 'iso-8859-1', nativeLabel: null, custom: 'iso-8859-1', fallbackUsed: false, warnings: [] };
  }

  const native = probeNative(raw);
  if (native !== null) {
    if (native === 'replacement') {
      // WHATWG maps unknown labels to the replacement decoder. Never use it silently.
      throw new UnsupportedEncodingError(`Encoding label "${label}" resolves to the replacement decoder`);
    }
    if (raw === 'cp437') {
      return { declaredLabel: label, codec: 'cp437', nativeLabel: null, custom: 'cp437', fallbackUsed: true, warnings: [`label "${label}" unsupported natively; controlled cp437 table fallback`] };
    }
    const codec = canonicalCodec(native, raw);
    return { declaredLabel: label, codec, nativeLabel: native, custom: null, fallbackUsed: false, warnings: [] };
  }

  const alias = ALIASES[raw];
  if (alias === undefined) throw new UnsupportedEncodingError(`Unknown encoding label "${label}"`);

  const targetNative = probeNative(alias);
  if (alias === 'cp437') {
    return { declaredLabel: label, codec: 'cp437', nativeLabel: null, custom: 'cp437', fallbackUsed: true, warnings: [`label "${label}" unsupported natively; controlled cp437 table fallback`] };
  }
  if (targetNative === null || targetNative === 'replacement') {
    throw new UnsupportedEncodingError(`No runtime support for encoding label "${label}" (fallback "${alias}" also unavailable)`);
  }
  const codec = canonicalCodec(targetNative, alias);
  return {
    declaredLabel: label,
    codec,
    nativeLabel: targetNative,
    custom: null,
    fallbackUsed: true,
    warnings: [`label "${label}" unsupported natively; controlled fallback to "${alias}"`]
  };
}

export function canonicalizeLabel(label: string): string {
  return resolveLabel(label).codec;
}
