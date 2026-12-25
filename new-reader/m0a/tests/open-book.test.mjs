import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { openBook, readerFactory } from '../dist/index.js';
import { parseZip } from '../dist/zip/minizip.js';
import { crc32 } from '../dist/zip/crc32.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

function toSource(rel) {
  const buf = readFileSync(path.join(root, rel));
  return { type: 'arrayBuffer', data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
}

test('openBook opens a UTF-8 EPUB: metadata, spine, TOC, chapter text and encodings', async () => {
  const source = toSource('fixtures/epub/render.epub');
  const zip = parseZip(new Uint8Array(source.data));
  const opfPath = zip.names().find((n) => n.endsWith('.opf'));
  assert.ok(opfPath);

  const book = await openBook(source);
  try {
    assert.equal(book.key, opfPath);
    assert.equal(book.summary.metadata.title, 'render');
    assert.equal(book.summary.spine.length, 1);
    assert.equal(book.navigation.toc[0].label, 'render');
    assert.equal(book.summary.layout, 'reflowable');
    assert.equal(book.summary.direction, 'ltr');

    const opf = book.summary.encodings[opfPath];
    assert.equal(opf.codec, 'utf-8');
    assert.equal(opf.fallbackUsed, false);
    assert.ok(Array.isArray(opf.warnings));

    const href = book.summary.spine[0].href;
    const section = book.section(href);
    await section.load();
    const text = new TextDecoder().decode(await book.load(href));
    assert.match(text, /<html/);
    assert.ok(!text.includes('�'));
  } finally {
    await book.dispose();
  }
});

test('section() accepts archive path, spine id and rejects unknown sections with MISSING_SECTION', async () => {
  const book = await openBook(toSource('fixtures/epub/reflow-en.epub'));
  try {
    const href = book.summary.spine[0].href;
    const id = book.summary.spine[0].id;
    assert.equal(book.section(href).href, href);
    assert.equal(book.section(id).href, href);
    assert.equal(book.section(0).href, href);
    assert.throws(() => book.section('nope.xhtml'), { code: 'MISSING_SECTION' });
  } finally {
    await book.dispose();
  }
});

test('encodings expose codec and replacement diagnostics; GBK chapter decodes without U+FFFD', async () => {
  const source = toSource('fixtures/epub/reflow-zh.epub');
  const book = await openBook(source);
  try {
    const href = book.summary.spine[0].href;
    const diag = book.summary.encodings[href];
    assert.ok(diag);
    assert.equal(typeof diag.fallbackUsed, 'boolean');
    assert.equal(diag.replacementCount, 0);
    const text = new TextDecoder().decode(await book.load(href));
    assert.ok(!text.includes('�'));
  } finally {
    await book.dispose();
  }
});

test('openBook rejects unsupported sources with a stable code; readerFactory.openBook shares the path', async () => {
  await assert.rejects(
    () => openBook({ type: 'url', url: 'file:///nope.epub' }),
    (e) => typeof e.code === 'string'
  );
  const book = await readerFactory.openBook(toSource('fixtures/epub/fixed.epub'), {});
  try {
    assert.ok(book.key.endsWith('.opf'));
  } finally {
    await book.dispose();
  }
});

test('event bus is read-only and dispose is idempotent', async () => {
  const book = await openBook(toSource('fixtures/epub/reflow-zh.epub'));
  assert.equal('emit' in book.events, false);
  let disposed = 0;
  book.events.on('book:disposed', () => { disposed += 1; });
  await Promise.all([book.dispose(), book.dispose()]);
  assert.equal(disposed, 1);
  await assert.rejects(() => book.load(book.summary.spine[0].href), { code: 'DISPOSED' });
});

/** Build a minimal stored (method 0) ZIP in memory from {nameBytes, data} entries. */
function buildZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  const u16 = (n) => [n & 0xff, (n >> 8) & 0xff];
  const u32 = (n) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
  for (const { nameBytes, data } of entries) {
    const name = typeof nameBytes === 'string' ? new TextEncoder().encode(nameBytes) : nameBytes;
    const crc = crc32(data);
    const local = new Uint8Array([
      ...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
      ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0)
    ]);
    chunks.push(local, name, data);
    central.push(new Uint8Array([
      ...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
      ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0),
      ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset)
    ]), name);
    offset += local.length + name.length + data.length;
  }
  const cd = [];
  let cdSize = 0;
  for (const c of central) { cd.push(c); cdSize += c.length; }
  const eocd = new Uint8Array([
    ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entries.length), ...u16(entries.length),
    ...u32(cdSize), ...u32(offset), ...u16(0)
  ]);
  const all = [...chunks, ...cd, eocd];
  const total = all.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of all) { out.set(c, p); p += c.length; }
  return out;
}

test('zipNameFallback=gbk opens a legacy GBK-named chapter and records a fallback warning', async () => {
  const container = new TextEncoder().encode(
    '<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
  );
  const opf = new TextEncoder().encode(
    '<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>legacy</dc:title><dc:language>zh</dc:language><dc:identifier id="id">urn:legacy</dc:identifier></metadata><manifest><item id="ch" href="第1章.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch"/></spine></package>'
  );
  const chapter = new TextEncoder().encode(
    '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章</title></head><body><p>正文</p></body></html>'
  );
  // GBK bytes for "OEBPS/第1章.xhtml": OEBPS/ = 4f454250532f, 第=b5da, 1=31, 章=d5c2, .xhtml=2e7868746d6c
  const gbkName = new Uint8Array([0x4f, 0x45, 0x42, 0x50, 0x53, 0x2f, 0xb5, 0xda, 0x31, 0xd5, 0xc2, 0x2e, 0x78, 0x68, 0x74, 0x6d, 0x6c]);
  const bytes = buildZip([
    { nameBytes: 'META-INF/container.xml', data: container },
    { nameBytes: 'OEBPS/content.opf', data: opf },
    { nameBytes: gbkName, data: chapter }
  ]);
  const source = { type: 'arrayBuffer', data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };

  const book = await openBook(source, { zipNameFallback: 'gbk' });
  try {
    assert.equal(book.summary.metadata.title, 'legacy');
    assert.deepEqual(book.summary.spine.map((s) => s.href), ['OEBPS/第1章.xhtml']);
    const diag = book.summary.encodings['OEBPS/content.opf'];
    assert.ok(diag);
    assert.ok(diag.warnings.some((w) => w.includes('zip-name')));
    assert.ok(new TextDecoder().decode(await book.load('OEBPS/第1章.xhtml')).includes('正文'));
  } finally {
    await book.dispose();
  }
});
