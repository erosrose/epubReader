import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { parseZip, ZipError } from '../dist/zip/minizip.js';
import { crc32 } from '../dist/zip/crc32.js';
import {
  decodeZipName,
  decodeZipNameWithRecovery,
  parseExtraFields,
  ensureKnownZipFallback
} from '../dist/encoding/zip-name.js';
import { DecodeFailedError, UnsupportedEncodingError } from '../dist/encoding/decode.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(here, '../fixtures');
const manifest = JSON.parse(readFileSync(path.join(fixturesDir, 'manifest.json'), 'utf8'));

for (const c of manifest.zipCases) {
  test(`ZIP filename chain ${c.id}`, async () => {
    const bytes = new Uint8Array(readFileSync(path.join(fixturesDir, c.path)));
    const zip = parseZip(bytes, {
      zipNameFallback: c.fallback,
      ...(c.manifestNames ? { manifestNames: new Set(c.manifestNames) } : {})
    });
    assert.equal(zip.entries.length, c.entries.length);
    for (let i = 0; i < c.entries.length; i++) {
      const expected = c.entries[i];
      const entry = zip.entries[i];
      assert.equal(entry.path, expected.path);
      assert.equal(entry.nameSource, expected.source);
      for (const needle of expected.warningsContain ?? []) {
        assert.ok(
          entry.nameWarnings.some((w) => w.includes(needle)),
          `warnings ${JSON.stringify(entry.nameWarnings)} missing ${needle}`
        );
      }
      const data = await zip.readEntry(entry);
      assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(data), expected.dataText);
      assert.equal(crc32(data), entry.crc32);
    }
  });
}

test('no-flag UTF-8 name without manifest match is never guessed as UTF-8', async () => {
  const bytes = new Uint8Array(readFileSync(path.join(fixturesDir, 'zip/names-utf8-noflag-no-guess.zip')));
  const zip = parseZip(bytes, { zipNameFallback: 'cp437' });
  assert.equal(zip.entries[0].nameSource, 'fallback-cp437');
  assert.notEqual(zip.entries[0].path, '中文恢复.txt');
});

test('0x7075 with bad CRC / wrong version / invalid UTF-8 is ignored with warnings', () => {
  const raw = new TextEncoder().encode('café.txt');
  const goodCrc = crc32(raw);
  const makeExtra = (version, crc, payload) => {
    const data = new Uint8Array(5 + payload.length);
    data[0] = version;
    data[1] = crc & 0xff;
    data[2] = (crc >>> 8) & 0xff;
    data[3] = (crc >>> 16) & 0xff;
    data[4] = (crc >>> 24) & 0xff;
    data.set(payload, 5);
    const out = new Uint8Array(4 + data.length);
    out[0] = 0x75;
    out[1] = 0x70;
    out[2] = data.length & 0xff;
    out[3] = (data.length >>> 8) & 0xff;
    out.set(data, 4);
    return out;
  };
  const payload = new TextEncoder().encode('café.txt');
  const ok = decodeZipName(raw, 0, makeExtra(1, goodCrc, payload));
  assert.equal(ok.source, 'extra-0x7075');
  assert.equal(ok.name, 'café.txt');

  const badVersion = decodeZipName(raw, 0, makeExtra(2, goodCrc, payload));
  assert.equal(badVersion.source, 'fallback-cp437');
  assert.ok(badVersion.warnings.some((w) => w.includes('unsupported 0x7075 version')));

  const badCrc = decodeZipName(raw, 0, makeExtra(1, (goodCrc ^ 1) >>> 0, payload));
  assert.equal(badCrc.source, 'fallback-cp437');
  assert.ok(badCrc.warnings.some((w) => w.includes('CRC mismatch')));

  const invalidUtf8 = decodeZipName(raw, 0, makeExtra(1, goodCrc, Uint8Array.from([0xff, 0xfe])));
  assert.equal(invalidUtf8.source, 'fallback-cp437');
  assert.ok(invalidUtf8.warnings.some((w) => w.includes('not valid UTF-8')));
});

test('bit 11 with invalid UTF-8 throws DECODE_FAILED', () => {
  assert.throws(
    () => decodeZipName(Uint8Array.from([0xff, 0xfe]), 0x0800, new Uint8Array(0)),
    (err) => err instanceof DecodeFailedError && err.code === 'DECODE_FAILED'
  );
});

test('explicit gbk fallback rejects invalid GBK bytes', () => {
  assert.throws(
    () => decodeZipName(Uint8Array.from([0xff]), 0, new Uint8Array(0), 'gbk'),
    (err) => err instanceof DecodeFailedError && err.code === 'DECODE_FAILED'
  );
});

test('recovery tries UTF-8 then GBK only when manifest does not contain primary name', () => {
  const rawGbk = Uint8Array.from([0xd6, 0xd0, 0xce, 0xc4]); // 中文 in GBK
  const primary = decodeZipNameWithRecovery(rawGbk, 0, new Uint8Array(0), 'cp437');
  assert.equal(primary.source, 'fallback-cp437');

  // Without manifest match: identical to deterministic result (no recovery)
  const noMatch = decodeZipNameWithRecovery(rawGbk, 0, new Uint8Array(0), 'cp437', new Set(['unrelated.xhtml']));
  assert.equal(noMatch.source, 'fallback-cp437');

  // Manifest wants the GBK reading: recovery-gbk kicks in
  const gbkMatch = decodeZipNameWithRecovery(rawGbk, 0, new Uint8Array(0), 'cp437', new Set(['中文']));
  assert.equal(gbkMatch.name, '中文');
  assert.equal(gbkMatch.source, 'recovery-gbk');
  assert.ok(gbkMatch.warnings.some((w) => w.includes('recovery path used (gbk)')));

  // UTF-8 filename bytes without bit 11: deterministic CP437 result is rejected, recovery-utf8 matches manifest
  const rawUtf8 = new TextEncoder().encode('中文恢复.txt');
  const utf8Match = decodeZipNameWithRecovery(rawUtf8, 0, new Uint8Array(0), 'cp437', new Set(['中文恢复.txt']));
  assert.equal(utf8Match.name, '中文恢复.txt');
  assert.equal(utf8Match.source, 'recovery-utf8');
  assert.ok(utf8Match.warnings.some((w) => w.includes('recovery path used (utf-8)')));
});

test('parseExtraFields tolerates malformed trailing bytes', () => {
  const fields = parseExtraFields(Uint8Array.from([0x75, 0x70, 0x05, 0x00, 1, 2, 3, 4, 5, 0x99, 0x99, 0xff]));
  assert.equal(fields.length, 1);
  assert.equal(fields[0].id, 0x7075);
  assert.deepEqual([...fields[0].data], [1, 2, 3, 4, 5]);
});

test('invalid archive and ZIP64 are rejected with stable codes', () => {
  assert.throws(
    () => parseZip(new Uint8Array(10)),
    (err) => err instanceof ZipError && err.code === 'INVALID_ARCHIVE'
  );
  // Minimal EOCD claiming ZIP64 (totalEntries = 0xffff, saturated sizes/offsets)
  const eocd = new Uint8Array(22);
  const view = new DataView(eocd.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, 0xffff, true);
  view.setUint16(10, 0xffff, true);
  view.setUint32(12, 0xffffffff, true);
  view.setUint32(16, 0xffffffff, true);
  assert.throws(
    () => parseZip(eocd),
    (err) => err instanceof ZipError && err.code === 'ZIP64_UNSUPPORTED'
  );
  // Empty archive (0 entries) parses cleanly
  const empty = new Uint8Array(22);
  new DataView(empty.buffer).setUint32(0, 0x06054b50, true);
  const zip = parseZip(empty);
  assert.equal(zip.entries.length, 0);
});

test('ensureKnownZipFallback only accepts cp437 / gbk', () => {
  assert.equal(ensureKnownZipFallback('cp437'), 'cp437');
  assert.equal(ensureKnownZipFallback('gbk'), 'gbk');
  assert.throws(() => ensureKnownZipFallback('utf-8'), UnsupportedEncodingError);
});
