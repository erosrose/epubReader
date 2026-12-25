import type { BookOpenOptions } from '../book/types.ts';
import type { DecodeOptions } from '../types/prototype.ts';

/**
 * Map BookOpenOptions (draft v1.2) onto the prototype decoder's DecodeOptions.
 * `lenientDecoding: true` is the only way to allow U+FFFD; strict is the default (review B5).
 */
export function decodeOptionsForFile(
  path: string,
  options: Pick<BookOpenOptions, 'defaultEncoding' | 'encodingOverrides' | 'lenientDecoding'>
): Omit<DecodeOptions, 'kind'> {
  const override = options.encodingOverrides?.[path];
  const out: Omit<DecodeOptions, 'kind'> = {
    ...(options.lenientDecoding === true ? { lenient: true } : {}),
    ...(override !== undefined ? { override } : {}),
    ...(options.defaultEncoding !== undefined ? { defaultEncoding: options.defaultEncoding } : {})
  };
  return out;
}

/** XML-declared vs HTML meta: XHTML follows XML declaration semantics; real HTML uses meta sniff. */
export function docKindForPath(path: string): 'xml' | 'html' {
  const lower = path.toLowerCase().split('?')[0]!.split('#')[0]!;
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  return 'xml';
}
