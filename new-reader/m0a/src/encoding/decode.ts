import type { DecodeOptions, DecodeResult, EncodingDiagnostic, EncodingSource } from '../types/prototype.ts';
import { detectEncoding } from './detect.ts';
import { cp437Decode, iso88591Decode, resolveLabel, UnsupportedEncodingError } from './labels.ts';
import { stripCssCharset } from './delivery.ts';

export { UnsupportedEncodingError };

export class DecodeFailedError extends Error {
  readonly code: string;
  readonly diagnostic: EncodingDiagnostic | null;
  constructor(code: string, message: string, diagnostic: EncodingDiagnostic | null = null) {
    super(message);
    this.name = 'DecodeFailedError';
    this.code = code;
    this.diagnostic = diagnostic;
  }
}

function makeDiagnostic(
  declared: string | null,
  codec: string,
  source: EncodingSource,
  warnings: readonly string[],
  fallbackUsed: boolean,
  replacementCount: number
): EncodingDiagnostic {
  return { declared, codec, source, replacementCount, warnings, fallbackUsed };
}

function countReplacements(text: string): number {
  let count = 0;
  for (const ch of text) if (ch === '�') count++;
  return count;
}

export function decodeText(bytes: Uint8Array, options: DecodeOptions = {}): DecodeResult {
  const kind = options.kind ?? 'xml';
  const detection = detectEncoding(bytes, {
    kind,
    ...(options.override !== undefined ? { override: options.override } : {}),
    ...(options.hint !== undefined ? { hint: options.hint } : {}),
    ...(options.defaultEncoding !== undefined ? { defaultEncoding: options.defaultEncoding } : {})
  });

  if (detection.unsupportedUtf32) {
    throw new UnsupportedEncodingError(detection.warnings[0] ?? 'UTF-32 is unsupported');
  }

  const resolved = resolveLabel(detection.selectedLabel);
  const warnings = [...detection.warnings, ...resolved.warnings];
  const start = detection.bomLength;
  const payload = start > 0 ? bytes.subarray(start) : bytes;
  const lenient = options.lenient === true;

  let text: string;
  if (resolved.custom === 'iso-8859-1') {
    text = iso88591Decode(payload);
    let c1 = 0;
    for (let i = 0; i < payload.length; i++) {
      const b = payload[i]!;
      if (b >= 0x80 && b <= 0x9f) c1++;
    }
    if (c1 > 0) warnings.push(`C1 control bytes (0x80-0x9F x${c1}) under strict ISO-8859-1; source may actually be windows-1252`);
  } else if (resolved.custom === 'cp437') {
    text = cp437Decode(payload);
  } else {
    try {
      const decoder = new TextDecoder(resolved.nativeLabel!, { fatal: !lenient });
      text = decoder.decode(payload);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const diagnostic = makeDiagnostic(detection.declared, resolved.codec, detection.source, warnings, resolved.fallbackUsed, 0);
      throw new DecodeFailedError('DECODE_FAILED', `Strict decoding failed for codec ${resolved.codec}: ${message}`, diagnostic);
    }
  }

  const replacementCount = countReplacements(text);
  if (replacementCount > 0) {
    if (!lenient) {
      const diagnostic = makeDiagnostic(detection.declared, resolved.codec, detection.source, warnings, resolved.fallbackUsed, replacementCount);
      throw new DecodeFailedError('DECODE_FAILED', `Decoded text contains ${replacementCount} replacement character(s) in strict mode`, diagnostic);
    }
    warnings.push(`lenient decoding produced ${replacementCount} replacement character(s) (U+FFFD)`);
  }

  const diagnostic = makeDiagnostic(detection.declared, resolved.codec, detection.source, warnings, resolved.fallbackUsed, replacementCount);
  return { text, diagnostic };
}

export function decodeXmlLike(bytes: Uint8Array, options: Omit<DecodeOptions, 'kind'> = {}): DecodeResult {
  return decodeText(bytes, { ...options, kind: 'xml' });
}

export function decodeHtml(bytes: Uint8Array, options: Omit<DecodeOptions, 'kind'> = {}): DecodeResult {
  return decodeText(bytes, { ...options, kind: 'html' });
}

export function decodeCss(bytes: Uint8Array, options: Omit<DecodeOptions, 'kind'> = {}): DecodeResult {
  const result = decodeText(bytes, { ...options, kind: 'css' });
  return { text: stripCssCharset(result.text), diagnostic: result.diagnostic };
}
