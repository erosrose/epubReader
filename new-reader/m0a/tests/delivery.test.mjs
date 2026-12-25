import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  stripCssCharset,
  normalizeXmlDelivery,
  normalizeHtmlDelivery,
  normalizeDelivery
} from '../dist/encoding/delivery.js';
import { decodeXmlLike } from '../dist/encoding/decode.js';

test('XML delivery rewrites encoding declaration to UTF-8 and keeps body intact', () => {
  const xml = '<?xml version="1.0" encoding="gbk"?><html><body><p title=\'encoding="gbk"\'>正文</p></body></html>';
  const out = normalizeXmlDelivery(xml);
  assert.equal(out, '<?xml version="1.0" encoding="UTF-8"?><html><body><p title=\'encoding="gbk"\'>正文</p></body></html>');
});

test('XML delivery handles single quotes and missing encoding pseudo-attribute', () => {
  assert.equal(
    normalizeXmlDelivery("<?xml version='1.0' encoding='Shift_JIS'?><html/>"),
    '<?xml version=\'1.0\' encoding="UTF-8"?><html/>'
  );
  assert.equal(
    normalizeXmlDelivery('<?xml version="1.0"?><html/>'),
    '<?xml version="1.0" encoding="UTF-8"?><html/>'
  );
  assert.equal(normalizeXmlDelivery('<html><body>no decl</body></html>'), '<html><body>no decl</body></html>');
});

test('HTML delivery rewrites meta charset and http-equiv to UTF-8', () => {
  const a = '<!DOCTYPE html><html><head><meta charset="gbk"><title>t</title></head><body>中文</body></html>';
  const outA = normalizeHtmlDelivery(a);
  assert.ok(outA.includes('<meta charset="UTF-8">'));
  assert.ok(!outA.includes('gbk'));
  assert.ok(outA.includes('<body>中文</body>'));

  const b = '<html><head><meta http-equiv="Content-Type" content="text/html; charset=gbk"><title>t</title></head><body>x</body></html>';
  const outB = normalizeHtmlDelivery(b);
  assert.ok(outB.includes('content="text/html; charset=UTF-8"'));
  assert.ok(!outB.includes('charset=gbk'));
  assert.ok(outB.includes('<title>t</title>'));
});

test('HTML delivery inserts meta charset when absent, inside head only', () => {
  const c = '<!DOCTYPE html><html><head><title>t</title></head><body><p>中文</p></body></html>';
  const outC = normalizeHtmlDelivery(c);
  assert.ok(outC.includes('<head><meta charset="UTF-8"><title>t</title></head>'));
  assert.ok(outC.endsWith('<body><p>中文</p></body></html>'));

  const d = '<title>t</title><meta charset="gbk">';
  assert.equal(normalizeHtmlDelivery(d), d);
});

test('CSS @charset sniffing is strict; delivery strips a leading legacy @charset', () => {
  assert.equal(stripCssCharset('@charset "gbk";\nbody { color: red; }'), 'body { color: red; }');
  assert.equal(stripCssCharset('﻿@charset "UTF-8";\nbody{}'), 'body{}');
  // Leading whitespace makes @charset invalid for sniffing, but delivery still removes the stale label.
  assert.equal(stripCssCharset(' @charset "gbk";\nbody{}'), 'body{}');
  assert.equal(stripCssCharset('\n@charset "gbk";\nbody{}'), 'body{}');
  assert.equal(stripCssCharset('/* c */ @charset "gbk";\nbody{}'), '/* c */ @charset "gbk";\nbody{}');
  assert.equal(normalizeDelivery('@charset "big5";\nbody{}', 'css'), 'body{}');
});

test('legacy decode + delivery normalization yields UTF-8-declared XML', () => {
  // "中文" in GBK
  const prefix = '<?xml version="1.0" encoding="gbk"?><html><body>';
  const suffix = '</body></html>';
  const enc = (s) => [...s].map((c) => c.charCodeAt(0));
  const bytes = new Uint8Array([...enc(prefix), 0xd6, 0xd0, 0xce, 0xc4, ...enc(suffix)]);
  const decoded = decodeXmlLike(bytes);
  assert.equal(decoded.diagnostic.source, 'xml-decl');
  const delivered = normalizeDelivery(decoded.text, 'xml');
  assert.equal(delivered, '<?xml version="1.0" encoding="UTF-8"?><html><body>中文</body></html>');
  // Decoding the delivered UTF-8 document with defaults gives the same text.
  const again = decodeXmlLike(new TextEncoder().encode(delivered));
  assert.equal(again.text, delivered);
  assert.equal(again.diagnostic.source, 'xml-decl');
  assert.equal(again.diagnostic.codec, 'utf-8');
});
