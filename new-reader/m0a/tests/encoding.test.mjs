import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  decodeText,
  decodeXmlLike,
  decodeHtml,
  decodeCss,
  DecodeFailedError,
  UnsupportedEncodingError
} from '../dist/encoding/decode.js';
import { resolveLabel, cp437Decode, iso88591Decode } from '../dist/encoding/labels.js';
import { detectBom, detectEncoding, looksLikeUtf16 } from '../dist/encoding/detect.js';
import { crc32 } from '../dist/zip/crc32.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(here, '../fixtures');
const manifest = JSON.parse(readFileSync(path.join(fixturesDir, 'manifest.json'), 'utf8'));

function decodeCase(c, bytes) {
  const options = c.options ?? {};
  if (c.kind === 'xml') return decodeXmlLike(bytes, options);
  if (c.kind === 'html') return decodeHtml(bytes, options);
  return decodeCss(bytes, options);
}

for (const c of manifest.docCases) {
  test(`V1 fixture ${c.id}`, () => {
    const bytes = new Uint8Array(readFileSync(path.join(fixturesDir, c.path)));
    if (c.expectError) {
      assert.throws(
        () => decodeCase(c, bytes),
        (err) => {
          assert.ok(err instanceof DecodeFailedError || err instanceof UnsupportedEncodingError, `unexpected error type: ${err}`);
          assert.equal(err.code, c.expectError);
          return true;
        }
      );
      return;
    }
    const { text, diagnostic } = decodeCase(c, bytes);
    assert.equal(text, c.expectedText);
    assert.equal(diagnostic.codec, c.expectedCodec);
    assert.equal(diagnostic.source, c.expectedSource);
    assert.equal(diagnostic.declared, c.expectedDeclared);
    assert.equal(diagnostic.fallbackUsed, c.expectedFallbackUsed);
    assert.equal(typeof diagnostic.fallbackUsed, 'boolean');
    for (const needle of c.expectedWarningsContain ?? []) {
      assert.ok(
        diagnostic.warnings.some((w) => w.includes(needle)),
        `warnings ${JSON.stringify(diagnostic.warnings)} missing ${needle}`
      );
    }
    if (c.expectedReplacementMin !== undefined) {
      assert.ok(diagnostic.replacementCount >= c.expectedReplacementMin, `replacementCount=${diagnostic.replacementCount}`);
    } else {
      assert.equal(diagnostic.replacementCount, 0);
    }
    if (c.kind === 'xml' && !(c.options && c.options.lenient)) {
      assert.ok(!text.includes('�'), 'strict-decoded XML must not contain U+FFFD');
    }
  });
}

test('manifest covers every mandatory encoding for OPF/NCX/XHTML/CSS', () => {
  const required = [
    'utf-8', 'utf-16le', 'utf-16be', 'gbk', 'gb18030', 'big5', 'shift_jis', 'euc-jp', 'euc-kr',
    'iso-8859-1', 'windows-1252'
  ];
  for (const enc of required) {
    for (const kind of ['xhtml', 'opf', 'ncx', 'css']) {
      assert.ok(manifest.docCases.some((c) => c.id === `${kind}-${enc}`), `missing ${kind}-${enc}`);
    }
  }
});

test('crc32 standard vector', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test('GBK label is normalized to gb18030 codec while declared label is preserved', () => {
  const r = resolveLabel('gbk');
  assert.equal(r.codec, 'gb18030');
  assert.equal(r.declaredLabel, 'gbk');
  assert.equal(r.fallbackUsed, false);
  const g = resolveLabel('GB2312');
  assert.equal(g.codec, 'gb18030');
  assert.equal(g.declaredLabel, 'GB2312');
  assert.equal(g.fallbackUsed, false);
});

test('ISO-8859-1 is strict 1:1, windows-1252 stays separate', () => {
  assert.equal(iso88591Decode(Uint8Array.from([0x80, 0x81, 0xe9])), '\u0080\u0081é');
  const iso = resolveLabel('iso-8859-1');
  assert.equal(iso.codec, 'iso-8859-1');
  assert.equal(iso.custom, 'iso-8859-1');
  assert.equal(iso.fallbackUsed, false);
  const win = resolveLabel('windows-1252');
  assert.equal(win.codec, 'windows-1252');
  assert.equal(win.custom, null);
  const decodedWin = new TextDecoder('windows-1252', { fatal: true }).decode(Uint8Array.from([0x80]));
  assert.equal(decodedWin, '€');
});

test('controlled fallbacks set fallbackUsed and unknown labels throw', () => {
  const cp932 = resolveLabel('cp932');
  assert.equal(cp932.codec, 'shift_jis');
  assert.equal(cp932.fallbackUsed, true);
  const eucjp = resolveLabel('eucjp');
  assert.equal(eucjp.codec, 'euc-jp');
  assert.equal(eucjp.fallbackUsed, true);
  const cp437 = resolveLabel('cp437');
  assert.equal(cp437.custom, 'cp437');
  assert.equal(cp437.fallbackUsed, true);
  assert.throws(() => resolveLabel('x-bogus'), UnsupportedEncodingError);
  assert.throws(() => resolveLabel(''), UnsupportedEncodingError);
  assert.throws(() => resolveLabel('replacement'), UnsupportedEncodingError);
});

test('cp437 table sanity', () => {
  assert.equal(cp437Decode(Uint8Array.from([0x63, 0x61, 0x66, 0x82])), 'café');
  assert.equal(cp437Decode(Uint8Array.from([0x41])), 'A');
});

test('BOM detection order: UTF-32 before UTF-16; BOM-less UTF-16 pattern', () => {
  assert.deepEqual(detectBom(Uint8Array.from([0xff, 0xfe, 0x00, 0x00])), { encoding: 'utf-32le', length: 4 });
  assert.deepEqual(detectBom(Uint8Array.from([0x00, 0x00, 0xfe, 0xff])), { encoding: 'utf-32be', length: 4 });
  assert.deepEqual(detectBom(Uint8Array.from([0xef, 0xbb, 0xbf, 0x41])), { encoding: 'utf-8', length: 3 });
  assert.deepEqual(detectBom(Uint8Array.from([0xff, 0xfe, 0x3c, 0x00])), { encoding: 'utf-16le', length: 2 });
  assert.deepEqual(detectBom(Uint8Array.from([0xfe, 0xff, 0x00, 0x3c])), { encoding: 'utf-16be', length: 2 });
  assert.equal(looksLikeUtf16(new TextEncoder().encode('<?xml version="1.0"?><html/>')), null);
  const le = new Uint8Array('<?xml'.split('').flatMap((ch) => [ch.charCodeAt(0), 0]));
  assert.equal(looksLikeUtf16(le), 'utf-16le');
});

test('priority: override > BOM > declaration > hint > defaultEncoding > utf-8', () => {
  const title = '中文优先级';
  const doc = `<?xml version="1.0" encoding="gbk"?><html><body>${title}</body></html>`;
  const bytes = new TextEncoder().encode(doc);
  // BOM wins over declaration even when default/hint given
  const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...bytes]);
  const r1 = decodeXmlLike(withBom, { hint: 'gbk', defaultEncoding: 'gbk' });
  assert.equal(r1.diagnostic.source, 'bom');
  assert.equal(r1.diagnostic.codec, 'utf-8');
  // override wins over BOM
  const r2 = decodeXmlLike(Uint8Array.from([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('<?xml version="1.0"?><html/>')]), {
    override: 'gbk'
  });
  assert.equal(r2.diagnostic.source, 'override');
  assert.equal(r2.diagnostic.codec, 'gb18030');
  assert.ok(r2.diagnostic.warnings.some((w) => w.includes('conflicts with BOM')));
  // no declaration: hint beats defaultEncoding
  const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
  const realGbk = new Uint8Array([...ascii('<html><body>'), 0xd6, 0xd0, 0xce, 0xc4, ...ascii('</body></html>')]);
  const r3 = decodeXmlLike(realGbk, { hint: 'gbk', defaultEncoding: 'big5' });
  assert.equal(r3.diagnostic.source, 'hint');
  assert.equal(r3.diagnostic.codec, 'gb18030');
  assert.equal(r3.text, '<html><body>中文</body></html>');
  // defaultEncoding used when nothing else
  const r4 = decodeXmlLike(realGbk, { defaultEncoding: 'gbk' });
  assert.equal(r4.diagnostic.source, 'default');
  assert.equal(r4.diagnostic.codec, 'gb18030');
  assert.equal(r4.text, '<html><body>中文</body></html>');
  // fallback utf-8
  const r5 = decodeXmlLike(new TextEncoder().encode('<html><body>ok</body></html>'));
  assert.equal(r5.diagnostic.source, 'default');
  assert.equal(r5.diagnostic.codec, 'utf-8');
});

test('strict decode default rejects invalid bytes with diagnostic', () => {
  const bad = new Uint8Array([0x3c, 0x70, 0x3e, 0xff, 0x3c, 0x2f, 0x70, 0x3e]);
  assert.throws(
    () => decodeXmlLike(bad, { override: 'utf-8' }),
    (err) => {
      assert.ok(err instanceof DecodeFailedError);
      assert.equal(err.code, 'DECODE_FAILED');
      assert.equal(err.diagnostic.codec, 'utf-8');
      return true;
    }
  );
  const lenient = decodeXmlLike(bad, { override: 'utf-8', lenient: true });
  assert.equal(lenient.diagnostic.replacementCount, 1);
  assert.equal(lenient.text, '<p>�</p>');
  assert.ok(lenient.diagnostic.warnings.some((w) => w.includes('lenient decoding')));
});

test('detectEncoding override on BOM-less doc keeps bomLength 0', () => {
  const d = detectEncoding(new TextEncoder().encode('<html/>'), { override: 'utf-8' });
  assert.equal(d.source, 'override');
  assert.equal(d.bomLength, 0);
  assert.equal(d.selectedLabel, 'utf-8');
});
