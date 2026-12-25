#!/usr/bin/env node
/**
 * V6 capability probe on the Node runtime (independent of Coder's probe).
 * Usage: node verify/node_v6_probe.mjs [--out <dir>]
 * Writes v6-node.json with TextDecoder label support and sample decodes across the
 * encodings E-1401..E-1408 rely on. Node has no CSS.highlights (not a browser DOM).
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const LABELS = ['utf-8', 'utf-16le', 'utf-16be', 'gbk', 'gb18030', 'big5', 'shift_jis', 'euc-jp', 'euc-kr',
  'iso-8859-1', 'windows-1252', 'windows-1251', 'x-unknown-enc'];
const SAMPLES = {
  'utf-8': [0xe4, 0xb8, 0xad],
  'utf-16le': [0x2d, 0x4e],
  'utf-16be': [0x4e, 0x2d],
  'gbk': [0xca, 0xe9, 0xc3, 0xfb],
  'gb18030': [0x94, 0x32, 0xbe, 0x34],
  'big5': [0xae, 0xd1, 0xa6, 0x57],
  'shift_jis': [0x8f, 0x91, 0x96, 0xbc],
  'euc-jp': [0xbd, 0xf1, 0xcc, 0xbe],
  'euc-kr': [0xc1, 0xa6, 0xb8, 0xf1],
  'iso-8859-1': [0x80, 0x9f],
  'windows-1252': [0x80, 0x9f],
  'windows-1251': [0xc0, 0xe0],
  'x-unknown-enc': [0x41],
};
const outDir = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : join(process.cwd(), 'verify', 'evidence');
const rows = [];
for (const label of LABELS) {
  let supported = false, sample = null, throws = null;
  try {
    const d = new TextDecoder(label, { fatal: true });
    supported = true;
    try { sample = d.decode(new Uint8Array(SAMPLES[label] ?? [0x41])); } catch (e) { throws = String(e); }
  } catch (e) { throws = String(e); }
  rows.push({ label, supported, fatal: true, sample, throws });
}
const result = {
  schema: 'm0a-independent-v6-node/v1',
  timestamp: new Date().toISOString(),
  node: process.version,
  icu: process.versions.icu ?? null,
  unicode: process.versions.unicode ?? null,
  textDecoder: rows,
  cssHighlights: false,
  note: 'Node has no DOM/CSS; CSS.highlights support is measured in the Chromium probe (browser.json).',
};
writeFileSync(join(outDir, 'v6-node.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ node: process.version, icu: process.versions.icu,
  supported: rows.filter(r => r.supported).map(r => r.label),
  unsupported: rows.filter(r => !r.supported).map(r => r.label) }));
