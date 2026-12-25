import { crc32 } from "../zip/crc32.js";
import { cp437Decode, UnsupportedEncodingError } from "./labels.js";
import { DecodeFailedError } from "./decode.js";
export function parseExtraFields(extra) {
    const out = [];
    let pos = 0;
    while (pos + 4 <= extra.length) {
        const id = extra[pos] | (extra[pos + 1] << 8);
        const size = extra[pos + 2] | (extra[pos + 3] << 8);
        pos += 4;
        if (pos + size > extra.length)
            break; // malformed trailing extra: stop safely
        out.push({ id, data: extra.subarray(pos, pos + size) });
        pos += size;
    }
    return out;
}
function strictUtf8(bytes) {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }
    catch {
        return null;
    }
}
function strictGbk(bytes) {
    try {
        return new TextDecoder('gb18030', { fatal: true }).decode(bytes);
    }
    catch {
        return null;
    }
}
function readUnicodePathExtra(raw, extra) {
    const warnings = [];
    let candidate = null;
    for (const field of parseExtraFields(extra)) {
        if (field.id !== 0x7075)
            continue;
        if (field.data.length < 5) {
            warnings.push('zip-name: malformed 0x7075 extra field (shorter than 5 bytes), ignored');
            continue;
        }
        const data = field.data;
        const version = data[0];
        const storedCrc = (data[1] | (data[2] << 8) | (data[3] << 16) | (data[4] << 24)) >>> 0;
        candidate = { version, storedCrc, nameBytes: data.subarray(5) };
        break;
    }
    if (candidate === null)
        return { name: null, warnings };
    if (candidate.version !== 1) {
        warnings.push(`zip-name: unsupported 0x7075 version ${candidate.version}, ignored`);
        return { name: null, warnings };
    }
    const actualCrc = crc32(raw);
    if (actualCrc !== candidate.storedCrc) {
        warnings.push(`zip-name: 0x7075 CRC mismatch (stored=0x${candidate.storedCrc.toString(16)}, actual=0x${actualCrc.toString(16)}), ignored`);
        return { name: null, warnings };
    }
    const decoded = strictUtf8(candidate.nameBytes);
    if (decoded === null) {
        warnings.push('zip-name: 0x7075 payload is not valid UTF-8, ignored');
        return { name: null, warnings };
    }
    return { name: decoded, warnings };
}
export function decodeZipName(rawName, flags, extra, fallback = 'cp437') {
    if ((flags & 0x0800) !== 0) {
        const decoded = strictUtf8(rawName);
        if (decoded === null) {
            throw new DecodeFailedError('DECODE_FAILED', 'ZIP entry has bit 11 set but the filename is not valid UTF-8');
        }
        return { name: decoded, source: 'bit11', codec: 'utf-8', warnings: [] };
    }
    const extraResult = readUnicodePathExtra(rawName, extra);
    const warnings = [...extraResult.warnings];
    if (extraResult.name !== null) {
        return { name: extraResult.name, source: 'extra-0x7075', codec: 'utf-8', warnings };
    }
    if (fallback === 'gbk') {
        const decoded = strictGbk(rawName);
        if (decoded === null) {
            throw new DecodeFailedError('DECODE_FAILED', 'ZIP entry filename is not valid GBK under explicit gbk fallback');
        }
        return { name: decoded, source: 'fallback-gbk', codec: 'gb18030', warnings };
    }
    return { name: cp437Decode(rawName), source: 'fallback-cp437', codec: 'cp437', warnings };
}
/**
 * Deterministic decode first. Only when the deterministic result does not match any known
 * manifest href do we try warned recovery candidates (UTF-8, then GBK) — never by default.
 */
export function decodeZipNameWithRecovery(rawName, flags, extra, fallback = 'cp437', manifestNames) {
    const primary = decodeZipName(rawName, flags, extra, fallback);
    if (!manifestNames || manifestNames.size === 0 || manifestNames.has(primary.name))
        return primary;
    const utf8 = strictUtf8(rawName);
    if (utf8 !== null && manifestNames.has(utf8)) {
        return {
            name: utf8,
            source: 'recovery-utf8',
            codec: 'utf-8',
            warnings: [...primary.warnings, `zip-name: recovery path used (utf-8) for "${utf8}" after deterministic ${primary.source} did not match manifest`]
        };
    }
    const gbk = strictGbk(rawName);
    if (gbk !== null && manifestNames.has(gbk)) {
        return {
            name: gbk,
            source: 'recovery-gbk',
            codec: 'gb18030',
            warnings: [...primary.warnings, `zip-name: recovery path used (gbk) for "${gbk}" after deterministic ${primary.source} did not match manifest`]
        };
    }
    return primary;
}
export function ensureKnownZipFallback(value) {
    if (value === 'cp437' || value === 'gbk')
        return value;
    throw new UnsupportedEncodingError(`Unsupported zipNameFallback "${value}"`);
}
