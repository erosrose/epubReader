import { crc32 } from './crc32.ts';
import { decodeZipNameWithRecovery } from '../encoding/zip-name.ts';
import type { ZipNameFallback, ZipNameResult } from '../encoding/zip-name.ts';

export class ZipError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ZipError';
    this.code = code;
  }
}

export interface ZipEntry {
  readonly path: string;
  readonly rawName: Uint8Array;
  readonly flags: number;
  readonly method: number;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
  readonly extra: Uint8Array;
  readonly nameSource: ZipNameResult['source'];
  readonly nameCodec: string;
  readonly nameWarnings: readonly string[];
}

export interface ParseZipOptions {
  readonly zipNameFallback?: ZipNameFallback;
  readonly manifestNames?: ReadonlySet<string>;
  readonly maxUncompressedBytes?: number;
}

const DEFAULT_MAX_UNCOMPRESSED = 64 * 1024 * 1024;

function u16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function u32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

function findEocd(bytes: Uint8Array, view: DataView): number {
  const min = Math.max(0, bytes.length - 22 - 0xffff);
  for (let pos = bytes.length - 22; pos >= min; pos--) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      const commentLen = u16(view, pos + 20);
      if (pos + 22 + commentLen === bytes.length) return pos;
    }
  }
  throw new ZipError('INVALID_ARCHIVE', 'ZIP end-of-central-directory record not found');
}

export class MiniZip {
  readonly entries: readonly ZipEntry[];
  readonly byPath: ReadonlyMap<string, ZipEntry>;
  private readonly bytes: Uint8Array;
  private readonly maxUncompressedBytes: number;

  constructor(bytes: Uint8Array, entries: ZipEntry[], maxUncompressedBytes: number) {
    this.bytes = bytes;
    this.entries = entries;
    const map = new Map<string, ZipEntry>();
    for (const entry of entries) {
      if (!map.has(entry.path)) map.set(entry.path, entry);
    }
    this.byPath = map;
    this.maxUncompressedBytes = maxUncompressedBytes;
  }

  names(): string[] {
    return this.entries.map((e) => e.path);
  }

  has(path: string): boolean {
    return this.byPath.has(path);
  }

  async read(path: string): Promise<Uint8Array> {
    const entry = this.byPath.get(path);
    if (!entry) throw new ZipError('RESOURCE_MISSING', `ZIP entry not found: ${path}`);
    return this.readEntry(entry);
  }

  async readEntry(entry: ZipEntry): Promise<Uint8Array> {
    if ((entry.flags & 0x0001) !== 0) {
      throw new ZipError('INVALID_ARCHIVE', `Encrypted ZIP entry is unsupported: ${entry.path}`);
    }
    if (entry.method !== 0 && entry.method !== 8) {
      throw new ZipError('INVALID_ARCHIVE', `Unsupported ZIP compression method ${entry.method} for ${entry.path}`);
    }
    if (entry.uncompressedSize > this.maxUncompressedBytes) {
      throw new ZipError('INVALID_ARCHIVE', `ZIP entry exceeds size limit (${entry.uncompressedSize} > ${this.maxUncompressedBytes}): ${entry.path}`);
    }
    const local = entry.localHeaderOffset;
    if (local < 0 || local + 30 > this.bytes.length) {
      throw new ZipError('INVALID_ARCHIVE', `Local header out of bounds for ${entry.path}`);
    }
    const view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    if (u32(view, local) !== 0x04034b50) {
      throw new ZipError('INVALID_ARCHIVE', `Bad local header signature for ${entry.path}`);
    }
    // Local extra/name lengths may differ from the central directory; always use local values.
    const nameLen = u16(view, local + 26);
    const extraLen = u16(view, local + 28);
    const dataStart = local + 30 + nameLen + extraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > this.bytes.length) {
      throw new ZipError('INVALID_ARCHIVE', `Compressed data out of bounds for ${entry.path}`);
    }
    const compressed = this.bytes.subarray(dataStart, dataEnd);
    let data: Uint8Array;
    if (entry.method === 0) {
      data = compressed.slice();
    } else {
      const copy = new Uint8Array(compressed.length);
      copy.set(compressed);
      try {
        const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        data = new Uint8Array(await new Response(stream).arrayBuffer());
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new ZipError('INVALID_ARCHIVE', `Inflate failed for ${entry.path}: ${detail}`);
      }
    }
    if (data.length !== entry.uncompressedSize) {
      throw new ZipError('INVALID_ARCHIVE', `Uncompressed size mismatch for ${entry.path}: got ${data.length}, expected ${entry.uncompressedSize}`);
    }
    if (entry.uncompressedSize > this.maxUncompressedBytes) {
      throw new ZipError('INVALID_ARCHIVE', `ZIP entry exceeds size limit after inflate: ${entry.path}`);
    }
    const actualCrc = crc32(data);
    if (actualCrc !== entry.crc32) {
      throw new ZipError('INVALID_ARCHIVE', `CRC mismatch for ${entry.path}: got 0x${actualCrc.toString(16)}, expected 0x${entry.crc32.toString(16)}`);
    }
    return data;
  }
}

export function parseZip(input: ArrayBuffer | Uint8Array, options: ParseZipOptions = {}): MiniZip {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 22) throw new ZipError('INVALID_ARCHIVE', 'Input is too short to be a ZIP archive');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEocd(bytes, view);
  const diskNumber = u16(view, eocd + 4);
  const cdDisk = u16(view, eocd + 6);
  const entriesOnDisk = u16(view, eocd + 8);
  const totalEntries = u16(view, eocd + 10);
  const cdSize = u32(view, eocd + 12);
  const cdOffset = u32(view, eocd + 16);
  if (diskNumber !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new ZipError('INVALID_ARCHIVE', 'Multi-disk ZIP archives are unsupported');
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ZipError('ZIP64_UNSUPPORTED', 'ZIP64 archives are not supported by the M0a prototype parser');
  }
  if (cdOffset + cdSize > bytes.length) {
    throw new ZipError('INVALID_ARCHIVE', 'Central directory out of bounds');
  }

  const fallback = options.zipNameFallback ?? 'cp437';
  const entries: ZipEntry[] = [];
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;
  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > cdEnd || u32(view, pos) !== 0x02014b50) {
      throw new ZipError('INVALID_ARCHIVE', `Bad central directory record at entry ${i}`);
    }
    const flags = u16(view, pos + 8);
    const method = u16(view, pos + 10);
    const crc = u32(view, pos + 16);
    const compressedSize = u32(view, pos + 20);
    const uncompressedSize = u32(view, pos + 24);
    const nameLen = u16(view, pos + 28);
    const extraLen = u16(view, pos + 30);
    const commentLen = u16(view, pos + 32);
    const localHeaderOffset = u32(view, pos + 42);
    const nameStart = pos + 46;
    const extraStart = nameStart + nameLen;
    const next = extraStart + extraLen + commentLen;
    if (next > cdEnd) throw new ZipError('INVALID_ARCHIVE', `Central directory entry ${i} out of bounds`);
    const rawName = bytes.slice(nameStart, extraStart);
    const extra = bytes.slice(extraStart, extraStart + extraLen);
    const name = decodeZipNameWithRecovery(rawName, flags, extra, fallback, options.manifestNames);
    entries.push({
      path: name.name,
      rawName,
      flags,
      method,
      crc32: crc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      extra,
      nameSource: name.source,
      nameCodec: name.codec,
      nameWarnings: name.warnings
    });
    pos = next;
  }

  return new MiniZip(bytes, entries, options.maxUncompressedBytes ?? DEFAULT_MAX_UNCOMPRESSED);
}
