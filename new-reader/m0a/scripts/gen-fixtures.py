#!/usr/bin/env python3
"""Deterministic M0a fixture generator (stdlib only).

Generates:
  fixtures/text/*     byte-level encoded OPF / NCX / XHTML / CSS samples + edge cases
  fixtures/zip/*      hand-built ZIP archives with raw filename bytes, flags, 0x7075 extras
  fixtures/epub/*     mini EPUBs for rendering / pagination / geometry / highlight suites
  fixtures/probe/     TextDecoder label vectors
  fixtures/manifest.json

Run from new-reader/m0a:  python3 -I scripts/gen-fixtures.py --out fixtures
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import struct
import sys
import zlib
from pathlib import Path

# --------------------------------------------------------------------------- #
# ZIP writer (raw control over flags / filename bytes / extra fields)
# --------------------------------------------------------------------------- #

DOS_TIME = 0
DOS_DATE = 0x0021  # 1980-01-01


def raws_deflate(data: bytes) -> bytes:
    comp = zlib.compressobj(9, zlib.DEFLATED, -15)
    return comp.compress(data) + comp.flush()


def build_zip(entries: list[dict]) -> bytes:
    """entries: name(bytes), data(bytes), flags=0, method=8, extra=b'', local_extra=None."""
    out = bytearray()
    central = bytearray()
    for ent in entries:
        name: bytes = ent["name"]
        data: bytes = ent["data"]
        flags: int = ent.get("flags", 0)
        method: int = ent.get("method", 8)
        extra: bytes = ent.get("extra", b"")
        local_extra: bytes = ent.get("local_extra", extra)
        crc = zlib.crc32(data) & 0xFFFFFFFF
        if method == 8:
            payload = raws_deflate(data)
        elif method == 0:
            payload = data
        else:
            raise ValueError(f"unsupported method {method}")
        local_offset = len(out)
        out += struct.pack(
            "<IHHHHHIIIHH",
            0x04034B50, 20, flags, method, DOS_TIME, DOS_DATE,
            crc, len(payload), len(data), len(name), len(local_extra),
        )
        out += name + local_extra + payload
        central += struct.pack(
            "<IHHHHHHIIIHHHHHII",
            0x02014B50, 20, 20, flags, method, DOS_TIME, DOS_DATE,
            crc, len(payload), len(data), len(name), len(extra), 0,
            0, 0, 0, local_offset,
        )
        central += name + extra
    cd_offset = len(out)
    out += central
    out += struct.pack(
        "<IHHHHIIH",
        0x06054B50, 0, 0, len(entries), len(entries), len(central), cd_offset, 0,
    )
    return bytes(out)


def extra_7075(raw_name: bytes, unicode_name: bytes, crc_override: int | None = None) -> bytes:
    crc = (zlib.crc32(raw_name) & 0xFFFFFFFF) if crc_override is None else crc_override
    payload = struct.pack("<BI", 1, crc) + unicode_name
    return struct.pack("<HH", 0x7075, len(payload)) + payload


def cp437_decode(raw: bytes) -> str:
    return raw.decode("cp437")


def build_tiny_ttf(units_per_em: int = 1000, advance: int = 1000, ascent: int = 800,
                    descent: int = -200) -> bytes:
    """Minimal valid TrueType font (head/hhea/maxp/hmtx/cmap/name/OS2/post/glyf/loca).

    Two empty glyphs (.notdef + one empty glyph); every mapped character uses the same fixed
    advance width. Glyph 1 is mapped directly via the cmap delta (1 - code), giving metrics far
    wider than system fallback fonts so an activated @font-face visibly reflows text."""
    import math

    def table_checksum(data: bytes) -> int:
        padded = data + b"\0" * ((-len(data)) % 4)
        total = 0
        for i in range(0, len(padded), 4):
            total = (total + struct.unpack(">I", padded[i:i + 4])[0]) & 0xFFFFFFFF
        return total

    def assemble(tag_list: list[tuple[bytes, bytes]]) -> bytes:
        tag_list = sorted(tag_list, key=lambda t: t[0])  # SFNT directory must be tag-ordered
        n = len(tag_list)
        es = int(math.floor(math.log2(n)))
        sr = (2 ** es) * 16
        rs = n * 16 - sr
        header = struct.pack(">IHHHH", 0x00010000, n, sr, es, rs)
        offset = 12 + 16 * n
        directory = b""
        body = b""
        for tag, data in tag_list:
            directory += struct.pack(">4sIII", tag, table_checksum(data), offset, len(data))
            pad = (-len(data)) % 4
            body += data + b"\0" * pad
            offset += len(data) + pad
        return header + directory + body

    # TrueType head (54 bytes).
    head_zero = struct.pack(">IIIIHHqqhhhhHHhhh", 0x00010000, 0x00010000, 0, 0x5F0F3CF5, 3, units_per_em,
                            0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0)
    assert len(head_zero) == 54
    hhea = struct.pack(">IhhhH", 0x00010000, ascent, descent, 0, advance) + struct.pack(">hhhhhhhhhhhH", 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 2)
    assert len(hhea) == 36
    # maxp v1.0 (32 bytes).
    maxp = struct.pack(">IHHHHHHHHHHHHHH", 0x00010000, 2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0)
    assert len(maxp) == 32
    hmtx = struct.pack(">HhHh", advance, 0, advance, 0)
    # Three BMP segments all mapped to glyph 1 through idRangeOffset -> glyphIdArray.
    segs = [(0x0020, 0x7E, 1), (0x3000, 0x3000, 1), (0x4E00, 0x9FFF, 1)]
    end_codes = [g[1] for g in segs] + [0xFFFF]
    start_codes = [g[0] for g in segs] + [0xFFFF]
    seg_count = len(end_codes)
    glyph_array = b"".join(struct.pack(">H", g[2]) for g in segs for _ in range(g[1] - g[0] + 1))
    range_offsets = b""
    for i, g in enumerate(segs):
        # byte offset from idRangeOffset[i] to glyphIdArray[i]: remaining entries + preceding glyphs
        preceding = sum(gg[1] - gg[0] + 1 for gg in segs[:i]) * 2
        range_offsets += struct.pack(">H", (seg_count - i) * 2 + preceding)
    range_offsets += struct.pack(">H", 0)
    deltas = bytes(2 * len(segs)) + struct.pack(">H", 1)  # sentinel: 0xFFFF + 1 -> glyph 0
    sub_body = b"".join(struct.pack(">H", e) for e in end_codes) + struct.pack(">H", 0)
    sub_body += b"".join(struct.pack(">H", st) for st in start_codes)
    sub_body += deltas + range_offsets + glyph_array
    sub_len = 14 + len(sub_body)
    es = int(math.floor(math.log2(seg_count)))
    sub = struct.pack(">HHHHHHH", 4, sub_len, 0, seg_count * 2, 2 * (2 ** es), es, seg_count * 2 - 2 * (2 ** es)) + sub_body
    cmap = struct.pack(">HH", 0, 1) + struct.pack(">HHI", 3, 1, 12) + sub
    name_records = [(1, "M0a"), (2, "Regular"), (3, "M0aRegular"), (4, "M0a Regular"), (5, "1.0"), (6, "M0aRegular")]
    string_storage = b""
    name_recs = b""
    for nid, text in name_records:
        raw = text.encode("utf-16-be")
        name_recs += struct.pack(">HHHHHH", 3, 1, 0x0409, nid, len(raw), len(string_storage))
        string_storage += raw
    name = struct.pack(">HHH", 0, len(name_records), 6 + 12 * len(name_records)) + name_recs + string_storage
    # OS/2 version 0 (78 bytes).
    os2 = struct.pack(">HhHHHhhhhhhhhhhh10sIIII4sHHHhhhHH", 0, advance // 2, 400, 5, 0, 650, 600, 0, 75,
                      650, 600, 0, 350, 50, 250, 0, b"\0" * 10, 1, 0, 0, 0, b"M0A ", 0x0040, 0x0020, 0x007E,
                      ascent, descent, 0, ascent, -descent)
    assert len(os2) == 78
    post = struct.pack(">IihhIIIII", 0x00030000, 0, -100, 50, 0, 0, 0, 0, 0)
    glyf = b"\0\0\0\0"
    loca = struct.pack(">HHH", 0, 0, 0)
    tables = [(b"cmap", cmap), (b"glyf", glyf), (b"hhea", hhea), (b"hmtx", hmtx), (b"loca", loca),
              (b"maxp", maxp), (b"name", name), (b"OS/2", os2), (b"post", post)]
    font = assemble([(b"head", head_zero)] + tables)
    # head.checkSumAdjustment = 0xB1B0AFBA - checksum(whole font with that field zeroed).
    adjust = (0xB1B0AFBA - table_checksum(font)) & 0xFFFFFFFF
    head = struct.pack(">IIIIHHqqhhhhHHhhh", 0x00010000, 0x00010000, adjust, 0x5F0F3CF5, 3, units_per_em,
                       0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0)
    return assemble([(b"head", head)] + tables)


# --------------------------------------------------------------------------- #
# EPUB writer
# --------------------------------------------------------------------------- #

def build_epub(entries: list[tuple[str, bytes, bool]]) -> bytes:
    zentries = []
    for name, data, compress in entries:
        zentries.append({
            "name": name.encode("utf-8"),
            "data": data,
            "flags": 0x0800,  # UTF-8 names
            "method": 8 if compress else 0,
        })
    return build_zip(zentries)


def container_xml() -> bytes:
    return (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
        '<rootfiles><rootfile full-path="OEBPS/content.opf" '
        'media-type="application/oebps-package+xml"/></rootfiles></container>'
    ).encode("utf-8")


def opf_xml(title: str, extra_manifest: str = "", spine: str = '<itemref idref="chapter"/>',
            layout: str = "reflowable") -> bytes:
    return (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">\n'
        f'<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{title}</dc:title>'
        f'<dc:language>zh</dc:language><dc:identifier id="id">urn:m0a:{title}</dc:identifier>'
        f'<meta property="rendition:layout">{layout}</meta></metadata>\n'
        '<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
        '<item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>'
        f'{extra_manifest}</manifest>\n'
        f'<spine>{spine}</spine>\n</package>'
    ).encode("utf-8")


def nav_xhtml(title: str) -> bytes:
    return (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">'
        f'<head><title>{title}</title></head><body><nav epub:type="toc"><ol>'
        f'<li><a href="chapter.xhtml">{title}</a></li></ol></nav></body></html>'
    ).encode("utf-8")


def png_1x1() -> bytes:
    sig = b"\x89PNG\r\n\x1a\n"
    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)
    idat = zlib.compress(b"\x00\xcc\x33\x33")
    return sig + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


# --------------------------------------------------------------------------- #
# Document builders for V1
# --------------------------------------------------------------------------- #

def xhtml_doc(title: str, body: str, decl: str | None) -> str:
    d = f'<?xml version="1.0" encoding="{decl}"?>\n' if decl is not None else ""
    return (
        f'{d}<html xmlns="http://www.w3.org/1999/xhtml"><head><title>{title}</title></head>'
        f'<body><h1>{title}</h1><p id="p">{body}</p></body></html>'
    )


def opf_doc(title: str, decl: str | None) -> str:
    d = f'<?xml version="1.0" encoding="{decl}"?>\n' if decl is not None else ""
    return (
        f'{d}<package xmlns="http://www.idpf.org/2007/opf" version="3.0">'
        f'<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{title}</dc:title></metadata></package>'
    )


def ncx_doc(title: str, decl: str | None) -> str:
    d = f'<?xml version="1.0" encoding="{decl}"?>\n' if decl is not None else ""
    return (
        f'{d}<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">'
        f'<navMap><navPoint id="n1"><navLabel><text>{title}</text></navLabel></navPoint></navMap></ncx>'
    )


def css_body(title: str) -> str:
    return f'/* {title} */\nbody {{ font-family: "{title}"; color: #333; }}\n'


def html_doc(meta: str, title: str, body: str) -> str:
    return f'<!DOCTYPE html><html><head>{meta}<title>{title}</title></head><body><p>{body}</p></body></html>'


def enc_text(text: str, py_codec: str, bom: bytes = b"") -> bytes:
    return bom + text.encode(py_codec)


# --------------------------------------------------------------------------- #

MAIN_SAMPLES = [
    # key, python codec, declaration label, title/sample text, BOM
    ("utf-8", "utf-8", "utf-8", "中文标题：编码测试 Café", b""),
    ("utf-16le", "utf-16-le", "UTF-16LE", "中文标题：编码测试 Café", b"\xff\xfe"),
    ("utf-16be", "utf-16-be", "UTF-16BE", "中文标题：编码测试 Café", b"\xfe\xff"),
    ("gbk", "gbk", "gbk", "中文标题：编码测试", b""),
    ("gb18030", "gb18030", "gb18030", "中文标题：编码测试 𠀀", b""),
    ("big5", "big5", "big5", "繁體中文標題：編碼測試", b""),
    ("shift_jis", "shift_jis", "shift_jis", "日本語のテスト：文字コード", b""),
    ("euc-jp", "euc_jp", "euc-jp", "日本語のテスト：文字コード", b""),
    ("euc-kr", "euc_kr", "euc-kr", "한국어 테스트: 문자 인코딩", b""),
    ("iso-8859-1", "latin-1", "iso-8859-1", "Café naïve résumé 100%", b""),
    ("windows-1252", "cp1252", "windows-1252", "Café € naïve – 100%", b""),
]


def main(out_dir: Path) -> None:
    text_dir = out_dir / "text"
    zip_dir = out_dir / "zip"
    epub_dir = out_dir / "epub"
    probe_dir = out_dir / "probe"
    for d in (text_dir, zip_dir, epub_dir, probe_dir):
        d.mkdir(parents=True, exist_ok=True)

    doc_cases: list[dict] = []
    written: list[str] = []

    def write_rel(rel: str, data: bytes) -> None:
        path = out_dir / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        written.append(rel)

    def add_doc(case_id: str, rel: str, kind: str, raw: bytes, expected: str | None,
                *, options: dict | None = None, codec: str | None = None, source: str | None = None,
                declared: object = ..., fallback_used: bool = False,
                warnings_contain: list[str] | None = None, expect_error: str | None = None,
                expected_replacement_min: int | None = None) -> None:
        write_rel(rel, raw)
        case: dict = {"id": case_id, "path": rel, "kind": kind}
        if options:
            case["options"] = options
        if expected is not None:
            case["expectedText"] = expected
        if expect_error is not None:
            case["expectError"] = expect_error
        else:
            case["expectedCodec"] = codec
            case["expectedSource"] = source
            if declared is not ...:
                case["expectedDeclared"] = declared
            case["expectedFallbackUsed"] = fallback_used
            if warnings_contain:
                case["expectedWarningsContain"] = warnings_contain
            if expected_replacement_min is not None:
                case["expectedReplacementMin"] = expected_replacement_min
        doc_cases.append(case)

    # --- mandatory encodings: OPF / NCX / XHTML / CSS --------------------------
    for key, pyc, decl, title, bom in MAIN_SAMPLES:
        exp_xhtml = xhtml_doc(title, f"{title} body M0A", decl)
        is_bom = bool(bom)
        xml_src = "bom" if is_bom else "xml-decl"
        css_src = "bom" if is_bom else "css-charset"
        expected_codec = "gb18030" if key == "gbk" else key
        declared = decl
        fallback_used = False
        add_doc(f"xhtml-{key}", f"text/xhtml-{key}.xhtml", "xml",
                enc_text(exp_xhtml, pyc, bom), exp_xhtml,
                codec=expected_codec, source=xml_src, declared=declared, fallback_used=fallback_used)
        add_doc(f"opf-{key}", f"text/opf-{key}.opf", "xml",
                enc_text(opf_doc(title, decl), pyc, bom), opf_doc(title, decl),
                codec=expected_codec, source=xml_src, declared=declared)
        add_doc(f"ncx-{key}", f"text/ncx-{key}.ncx", "xml",
                enc_text(ncx_doc(title, decl), pyc, bom), ncx_doc(title, decl),
                codec=expected_codec, source=xml_src, declared=declared)
        css_raw = f'@charset "{decl}";\n' + css_body(title)
        add_doc(f"css-{key}", f"text/css-{key}.css", "css",
                enc_text(css_raw, pyc, bom), css_body(title),
                codec=expected_codec, source=css_src, declared=declared)

    # --- BOM / declaration conflicts and BOM-less UTF-16 -----------------------
    conflict8 = xhtml_doc("中文冲突", "BOM 优先于声明", "gbk")
    add_doc("bom-decl-conflict-utf8", "text/edge-bom-decl-conflict-utf8.xhtml", "xml",
            b"\xef\xbb\xbf" + conflict8.encode("utf-8"), conflict8,
            codec="utf-8", source="bom", declared="gbk",
            warnings_contain=["bom-decl-conflict", 'overrides declared "gbk"'])
    conflict16 = xhtml_doc("中文冲突", "UTF16 BOM 优先", "utf-8")
    add_doc("bom-decl-conflict-utf16le", "text/edge-bom-decl-conflict-utf16le.xhtml", "xml",
            b"\xff\xfe" + conflict16.encode("utf-16-le"), conflict16,
            codec="utf-16le", source="bom", declared="utf-8",
            warnings_contain=["bom-decl-conflict", 'overrides declared "utf-8"'])
    nobom16 = xhtml_doc("中文无BOM", "UTF-16LE pattern", "UTF-16LE")
    add_doc("utf16le-nobom", "text/edge-utf16le-nobom.xhtml", "xml",
            nobom16.encode("utf-16-le"), nobom16,
            codec="utf-16le", source="bom", declared="UTF-16LE",
            warnings_contain=["without BOM"])
    nobom16be = xhtml_doc("中文无BOM", "UTF-16BE pattern", "UTF-16BE")
    add_doc("utf16be-nobom", "text/edge-utf16be-nobom.xhtml", "xml",
            nobom16be.encode("utf-16-be"), nobom16be,
            codec="utf-16be", source="bom", declared="UTF-16BE",
            warnings_contain=["without BOM"])
    add_doc("utf32-bom", "text/edge-utf32-bom.xhtml", "xml",
            b"\xff\xfe\x00\x00" + "test".encode("utf-32-le"), None,
            expect_error="UNSUPPORTED_ENCODING")

    # --- no declaration / default / hint / override ----------------------------
    nodecl = xhtml_doc("无声明中文", "默认 UTF-8 测试", None)
    add_doc("no-decl-utf8", "text/edge-no-decl-utf8.xhtml", "xml",
            nodecl.encode("utf-8"), nodecl, codec="utf-8", source="default", declared=None)
    nodecl_gbk = xhtml_doc("无声明中文", "默认编码 GBK 测试", None)
    add_doc("no-decl-default-gbk", "text/edge-no-decl-default-gbk.xhtml", "xml",
            nodecl_gbk.encode("gbk"), nodecl_gbk,
            options={"defaultEncoding": "gbk"}, codec="gb18030", source="default", declared=None)
    add_doc("hint-gbk", "text/edge-hint-gbk.xhtml", "xml",
            nodecl_gbk.encode("gbk"), nodecl_gbk,
            options={"hint": "gbk"}, codec="gb18030", source="hint", declared=None)
    override_doc = xhtml_doc("覆盖编码", "实际 GBK 但声明 utf-8", "utf-8")
    add_doc("override-gbk", "text/edge-override-gbk.xhtml", "xml",
            override_doc.encode("gbk"), override_doc,
            options={"override": "gbk"}, codec="gb18030", source="override", declared="utf-8",
            warnings_contain=["overrides declared"])

    # --- strict vs lenient invalid bytes ----------------------------------------
    invalid = b'<?xml version="1.0" encoding="utf-8"?><html><body><p>' + b"ok\xffbad" + b"</p></body></html>"
    add_doc("invalid-utf8-strict", "text/edge-invalid-utf8.xhtml", "xml", invalid, None,
            expect_error="DECODE_FAILED")
    add_doc("invalid-utf8-lenient", "text/edge-invalid-utf8.xhtml", "xml", invalid,
            '<?xml version="1.0" encoding="utf-8"?><html><body><p>ok�bad</p></body></html>',
            options={"lenient": True}, codec="utf-8", source="xml-decl", declared="utf-8",
            warnings_contain=["lenient decoding", "replacement"], expected_replacement_min=1)

    # --- GB18030 four-byte, ISO-8859-1 0x80, windows-1252 ----------------------
    gbk4 = xhtml_doc("GBK声明四字节", "汉字 𠀀 与 𠮷 测试", "gbk")
    add_doc("gbk-fourbyte", "text/edge-gbk-fourbyte.xhtml", "xml",
            gbk4.encode("gb18030"), gbk4, codec="gb18030", source="xml-decl", declared="gbk")
    iso_doc = '<?xml version="1.0" encoding="iso-8859-1"?><html><body><p>' + "A" + "\x80\x81" + "Z</p></body></html>"
    iso_raw = iso_doc.encode("ascii", errors="strict") if False else None
    iso_bytes = b'<?xml version="1.0" encoding="iso-8859-1"?><html><body><p>A' + b"\x80\x81" + b"Z</p></body></html>"
    iso_expected = '<?xml version="1.0" encoding="iso-8859-1"?><html><body><p>A\u0080\u0081Z</p></body></html>'
    add_doc("iso-0x80", "text/edge-iso-0x80.xhtml", "xml", iso_bytes, iso_expected,
            codec="iso-8859-1", source="xml-decl", declared="iso-8859-1",
            warnings_contain=["C1 control"])
    w1252 = xhtml_doc("Windows-1252", "Café € naïve – 100%", "windows-1252")
    add_doc("windows-1252-euro", "text/edge-windows-1252.xhtml", "xml",
            w1252.encode("cp1252"), w1252, codec="windows-1252", source="xml-decl", declared="windows-1252")

    # --- CSS @charset / HTML meta / http-equiv / meta after 1024 ---------------
    css_gbk_body = "/* 中文样式 */\nbody { font-family: \"中文标题\"; color: #333; }\n"
    css_gbk_raw = '@charset "gbk";\n' + css_gbk_body
    add_doc("css-charset-gbk", "text/edge-css-charset-gbk.css", "css",
            css_gbk_raw.encode("gbk"), css_gbk_body,
            codec="gb18030", source="css-charset", declared="gbk")
    html_gbk = html_doc('<meta charset="gbk">', "HTML元声明", "中文 HTML 正文测试")
    add_doc("html-meta-gbk", "text/edge-html-meta-gbk.html", "html",
            html_gbk.encode("gbk"), html_gbk,
            codec="gb18030", source="meta-charset", declared="gbk")
    html_http = html_doc('<meta http-equiv="Content-Type" content="text/html; charset=gbk">',
                         "HTML equiv", "中文 http-equiv 正文")
    add_doc("html-http-equiv-gbk", "text/edge-html-http-equiv-gbk.html", "html",
            html_http.encode("gbk"), html_http,
            codec="gb18030", source="meta-http-equiv", declared="gbk")
    padding = "a" * 1100
    html_late = ('<!DOCTYPE html><html><head><!--' + padding + '--><meta charset="gbk"><title>late</title></head>'
                 '<body><p>UTF-8 正文，meta 位于 1024 字节之后</p></body></html>')
    add_doc("html-meta-after-1024", "text/edge-html-meta-after-1024.html", "html",
            html_late.encode("utf-8"), html_late,
            codec="utf-8", source="default", declared=None)

    # --- controlled label fallback / unknown label -----------------------------
    cp932_doc = xhtml_doc("日本語", "Shift_JIS の本文", "cp932")
    add_doc("label-cp932-fallback", "text/edge-label-cp932.xhtml", "xml",
            cp932_doc.encode("shift_jis"), cp932_doc,
            codec="shift_jis", source="xml-decl", declared="cp932", fallback_used=True,
            warnings_contain=["controlled fallback"])
    eucjp_doc = xhtml_doc("日本語", "EUC-JP の本文", "eucjp")
    add_doc("label-eucjp-fallback", "text/edge-label-eucjp.xhtml", "xml",
            eucjp_doc.encode("euc_jp"), eucjp_doc,
            codec="euc-jp", source="xml-decl", declared="eucjp", fallback_used=True,
            warnings_contain=["controlled fallback"])
    unknown = xhtml_doc("未知编码", "unknown label", "x-bogus")
    add_doc("unknown-label", "text/edge-unknown-label.xhtml", "xml",
            unknown.encode("utf-8"), None, expect_error="UNSUPPORTED_ENCODING")

    # --- ZIP filename fixtures --------------------------------------------------
    zip_cases: list[dict] = []

    def add_zip_case(case_id: str, rel: str, entries: list[dict], expected: list[dict],
                     fallback: str = "cp437", manifest_names: list[str] | None = None) -> None:
        raw = build_zip(entries)
        write_rel(rel, raw)
        case: dict = {"id": case_id, "path": rel, "fallback": fallback, "entries": expected}
        if manifest_names is not None:
            case["manifestNames"] = manifest_names
        zip_cases.append(case)

    raw_cn = "中文.txt".encode("utf-8")
    add_zip_case("bit11-utf8", "zip/names-bit11-utf8.zip",
                 [{"name": raw_cn, "flags": 0x0800, "data": b"payload:bit11"}],
                 [{"path": "中文.txt", "source": "bit11", "dataText": "payload:bit11"}])
    raw_gbk = "中文路径.txt".encode("gbk")
    add_zip_case("7075-valid-crc", "zip/names-7075-valid-gbk.zip",
                 [{"name": raw_gbk, "flags": 0, "data": b"payload:7075",
                   "extra": extra_7075(raw_gbk, "中文路径.txt".encode("utf-8"))}],
                 [{"path": "中文路径.txt", "source": "extra-0x7075", "dataText": "payload:7075"}])
    add_zip_case("7075-bad-crc", "zip/names-7075-bad-crc.zip",
                 [{"name": raw_gbk, "flags": 0, "data": b"payload:badcrc",
                   "extra": extra_7075(raw_gbk, "中文路径.txt".encode("utf-8"),
                                       crc_override=(zlib.crc32(raw_gbk) ^ 0xFFFFFFFF) & 0xFFFFFFFF)}],
                 [{"path": cp437_decode(raw_gbk), "source": "fallback-cp437", "dataText": "payload:badcrc",
                   "warningsContain": ["CRC mismatch"]}])
    raw_cp437 = "café.txt".encode("cp437")
    add_zip_case("cp437-fallback", "zip/names-cp437.zip",
                 [{"name": raw_cp437, "flags": 0, "data": b"payload:cp437"}],
                 [{"path": "café.txt", "source": "fallback-cp437", "dataText": "payload:cp437"}])
    add_zip_case("gbk-explicit", "zip/names-gbk-explicit.zip",
                 [{"name": raw_gbk, "flags": 0, "data": b"payload:gbk"}],
                 [{"path": "中文路径.txt", "source": "fallback-gbk", "dataText": "payload:gbk"}],
                 fallback="gbk")
    raw_utf8_nf = "中文恢复.txt".encode("utf-8")
    add_zip_case("utf8-noflag-recovery", "zip/names-utf8-noflag-recovery.zip",
                 [{"name": raw_utf8_nf, "flags": 0, "data": b"payload:recovery"}],
                 [{"path": "中文恢复.txt", "source": "recovery-utf8", "dataText": "payload:recovery",
                   "warningsContain": ["recovery path"]}],
                 manifest_names=["中文恢复.txt"])
    add_zip_case("utf8-noflag-no-guess", "zip/names-utf8-noflag-no-guess.zip",
                 [{"name": raw_utf8_nf, "flags": 0, "data": b"payload:noguess"}],
                 [{"path": cp437_decode(raw_utf8_nf), "source": "fallback-cp437", "dataText": "payload:noguess"}])
    raw_bad_extra = b"bad-extra.txt"
    add_zip_case("7075-malformed", "zip/names-7075-malformed.zip",
                 [{"name": raw_bad_extra, "flags": 0, "data": b"payload:malformed",
                   "extra": struct.pack("<HH", 0x7075, 3) + b"\x01\x02\x03"}],
                 [{"path": "bad-extra.txt", "source": "fallback-cp437", "dataText": "payload:malformed",
                   "warningsContain": ["malformed 0x7075"]}])

    # --- EPUB fixtures ----------------------------------------------------------
    epubs: list[str] = []

    def add_epub(name: str, title: str, chapter: bytes, css: bytes,
                 extra_manifest: str = "", extra_entries: list[tuple[str, bytes, bool]] | None = None) -> None:
        entries: list[tuple[str, bytes, bool]] = [
            ("mimetype", b"application/epub+zip", False),
            ("META-INF/container.xml", container_xml(), True),
            ("OEBPS/content.opf", opf_xml(title, extra_manifest=extra_manifest), True),
            ("OEBPS/nav.xhtml", nav_xhtml(title), True),
            ("OEBPS/chapter.xhtml", chapter, True),
            ("OEBPS/style.css", css, True),
        ]
        if extra_entries:
            entries.extend(extra_entries)
        rel = f"epub/{name}.epub"
        write_rel(rel, build_epub(entries))
        epubs.append(rel)

    png = png_1x1()
    render_css = (
        "p { color: rgb(200, 30, 30); }\n"
        "h1 { color: rgb(10, 20, 30); }\n"
        ".bg { background-image: url(\"images/dot.png\"); background-repeat: repeat; }\n"
    ).encode("utf-8")
    render_chapter = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>M0A Render</title>'
        '<link rel="stylesheet" type="text/css" href="style.css"/></head><body>'
        '<h1 id="h">M0A 原生渲染纵切</h1>'
        '<p id="p1">正文第一段：原生 XHTML 与 CSS 由浏览器排版。M0A_ANCHOR 锚点测试文本。</p>'
        '<p id="p2" class="bg">背景图段落，用于验证 CSS url() 重写。</p>'
        '<p id="sc" class="selfclose"><span/>自闭合标签后的文本</p>'
        '<img id="pic" src="images/dot.png" alt="dot" width="24" height="24"/>'
        '<script>parent.__m0a_script_ran = true; window.__m0a_script_ran = true; document.title = "PWNED";</script>'
        '<p id="onclick" onclick="parent.__m0a_script_ran = true;">点击处理器不应执行</p>'
        '</body></html>'
    ).encode("utf-8")
    add_epub(
        "render", "render", render_chapter, render_css,
        extra_manifest='<item id="img" href="images/dot.png" media-type="image/png"/>',
        extra_entries=[("OEBPS/images/dot.png", png, True)],
    )

    zh_paras = []
    for i in range(1, 19):
        lead = "M0A_ANCHOR 第一段锚点测试文本。" if i == 1 else f"第 {i} 段："
        text = (f"{lead}这是用于验证浏览器原生 CSS 多栏分页的中文长段落，包含标点符号、数字 {i} 与英文 EPUB 混排，"
                "以及「引号」、省略号……和破折号——等排版场景。") * 2
        zh_paras.append(f'<p id="p{i}">{text}</p>')
    zh_chapter = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>分页中文</title>'
        '<link rel="stylesheet" href="style.css"/></head><body><h1>中文原生分页</h1>'
        + "".join(zh_paras) + '</body></html>'
    ).encode("utf-8")
    zh_css = "body { font-size: 18px; line-height: 1.6; }\np { margin: 0 0 0.8em; }\nh1 { font-size: 22px; }\n".encode("utf-8")
    add_epub("reflow-zh", "reflow-zh", zh_chapter, zh_css)

    en_paras = []
    for i in range(1, 21):
        lead = "M0A_ANCHOR " if i == 1 else f"Paragraph {i}. "
        en_paras.append(
            f'<p id="p{i}">{lead}The quick brown fox jumps over the lazy dog while native browser layout '
            "flows this English paragraph into CSS columns with hyphenation, numbers 12345, and punctuation; "
            "no manual line breaking is implemented by the reader kernel.</p>"
        )
    en_chapter = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Reflow EN</title>'
        '<link rel="stylesheet" href="style.css"/></head><body><h1>English Reflow</h1>'
        + "".join(en_paras) + '</body></html>'
    ).encode("utf-8")
    en_css = "body { font-size: 17px; line-height: 1.5; }\np { margin: 0 0 0.9em; }\n".encode("utf-8")
    add_epub("reflow-en", "reflow-en", en_chapter, en_css)

    ar_paras = []
    for i in range(1, 15):
        lead = "M0A_ANCHOR " if i == 1 else ""
        ar_paras.append(f'<p id="p{i}">{lead}هذا نص عربي للاختبار في تخطيط الصفحات原生方向测试 رقم {i}. '
                        "يجب أن يعمل الاتجاه من اليمين إلى اليسار مع أعمدة CSS.</p>")
    ar_chapter = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml" lang="ar" dir="rtl"><head><title>RTL</title>'
        '<link rel="stylesheet" href="style.css"/></head><body><h1>اتجاه RTL</h1>'
        + "".join(ar_paras) + '</body></html>'
    ).encode("utf-8")
    ar_css = "html { direction: rtl; }\nbody { font-size: 18px; line-height: 1.7; }\np { margin: 0 0 1em; }\n".encode("utf-8")
    add_epub("rtl-ar", "rtl-ar", ar_chapter, ar_css)

    vt_paras = []
    for i in range(1, 17):
        lead = "M0A_ANCHOR " if i == 1 else ""
        vt_paras.append(f'<p id="p{i}">{lead}竖排中文测试第{i}段：文字自上而下、行自右向左排列，用于验证竖排原生排版与分页。</p>')
    vt_chapter = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Vertical</title>'
        '<link rel="stylesheet" href="style.css"/></head><body><h1>竖排测试</h1>'
        + "".join(vt_paras) + '</body></html>'
    ).encode("utf-8")
    vt_css = ("html { writing-mode: vertical-rl; -epub-writing-mode: vertical-rl; }\n"
              "body { font-size: 18px; line-height: 1.8; }\np { margin: 0 0 0 1em; }\n").encode("utf-8")
    add_epub("vertical-zh", "vertical-zh", vt_chapter, vt_css)

    late_chapter = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Late Font</title>'
        '<link rel="stylesheet" href="style.css"/></head><body><h1>晚加载字体重排</h1>'
        + "".join(f'<p id="fp{i}">{"M0A_ANCHOR " if i == 0 else ""}字体加载完成后需要重新测量分页结果，'
                  f'并保持锚点文本与页边界映射稳定（段落 {i + 1}）。</p>' for i in range(12))
        + '</body></html>'
    ).encode("utf-8")
    late_css = "body { font-family: serif; font-size: 18px; line-height: 1.7; }\np { margin: 0 0 1em; }\n".encode("utf-8")
    add_epub("late-font", "late-font", late_chapter, late_css)

    fixed_chapter = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Fixed Layout</title>'
        '<meta name="viewport" content="width=800, height=1200"/>'
        '<link rel="stylesheet" href="style.css"/></head><body>'
        '<div id="page"><h1 id="fh">固定版式 M0A_FIXED_ANCHOR</h1>'
        '<p id="fixed-p">Pre-paginated：内容不得重排，不使用 CSS columns；仅整体缩放与平移。</p>'
        '<div class="box"></div></div></body></html>'
    ).encode("utf-8")
    fixed_css = (
        "html, body { margin: 0; padding: 0; width: 800px; height: 1200px; overflow: hidden; }\n"
        "#page { position: relative; width: 800px; height: 1200px; background: #f4efe6; }\n"
        "h1 { position: absolute; left: 80px; top: 120px; margin: 0; font-size: 52px; color: #224466; }\n"
        "#fixed-p { position: absolute; left: 80px; top: 260px; width: 600px; margin: 0; font-size: 28px; }\n"
        ".box { position: absolute; left: 80px; top: 560px; width: 640px; height: 360px; "
        "border: 6px solid #993333; box-sizing: border-box; }\n"
    ).encode("utf-8")
    add_epub("fixed", "fixed", fixed_chapter, fixed_css)

    hl_chapter = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Highlight</title>'
        '<link rel="stylesheet" href="style.css"/></head><body><h1>M0A 高亮 A/B</h1>'
        '<p id="hl1">高亮重叠测试文本用于验证不修改正文 DOM 节点数与文本内容。M0A_HL_ANCHOR</p>'
        '<p id="hl2">第二段包含嵌套范围：高亮重叠测试与更多普通文本，供选区和高亮命中分析使用。</p>'
        '<p id="hl3">第三段用于主题切换与重排验证，保持文本内容稳定。</p>'
        '<p id="hl4">第四段用于跨页与滚动场景的高亮几何覆盖测试，正文节点保持不变。</p>'
        '</body></html>'
    ).encode("utf-8")
    hl_css = "body { font-size: 18px; line-height: 1.7; }\np { margin: 0 0 1em; }\nh1 { font-size: 22px; }\n".encode("utf-8")
    add_epub("highlight", "highlight", hl_chapter, hl_css)

    # --- V3 late-loading font fixture: body text already references family "M0aLate", which is
    # only registered after initial layout (the test fetches fixtures/fonts/m0a-late.ttf, creates
    # `new FontFace('M0aLate', url(blob))`, loads it and adds it to document.fonts). Until then
    # the fallback serif is used, so activation visibly changes metrics and page count. The TTF
    # is also embedded in the EPUB manifest for completeness.
    tiny_ttf = build_tiny_ttf(1000, 1200)
    write_rel("fonts/m0a-late.ttf", tiny_ttf)
    late_real_chapter = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Late Font Real</title>'
        '<link rel="stylesheet" href="style.css"/></head><body><h1>晚加载字体重排</h1>'
        + "".join(
            f'<p id="lf{i}">{"M0A_LATEFONT_ANCHOR " if i == 5 else ""}'
            'The quick brown fox jumps over the lazy dog while this late font paragraph reflows '
            'after the web font activates; 晚加载字体加载完成后需要重新测量分页并保持当前位置。'
            f'（段落 {i + 1}）The quick brown fox jumps over the lazy dog.</p>'
            for i in range(14))
        + '</body></html>'
    ).encode("utf-8")
    late_real_css = (
        'body { font-family: "M0aLate", serif; font-size: 18px; line-height: 1.7; }\n'
        'p { margin: 0 0 1em; }\n'
        'h1 { font-size: 22px; }\n'
    ).encode("utf-8")
    add_epub(
        "late-font-real", "late-font-real", late_real_chapter, late_real_css,
        extra_manifest='<item id="font-late" href="fonts/late.ttf" media-type="font/ttf"/>',
        extra_entries=[("OEBPS/fonts/late.ttf", tiny_ttf, True)],
    )

    # --- V3 media fixture: unsized image + post-load height change + height attribute
    # mutation, wide table, floats + clears, then long text to overflow several pages.
    media_chapter = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Media Layout</title>'
        '<link rel="stylesheet" href="style.css"/></head><body>'
        '<h1 id="mh">媒体与表格分页</h1>'
        '<p id="m0">M0A_MEDIA_ANCHOR 图片、表格与浮动元素在原生分栏中的分页测试。</p>'
        '<img id="img-no-size" src="images/wide.png" alt="wide"/>'
        '<p id="m1">未设尺寸的图片之后继续排版，图片加载后高度会改变，页数应随之重新测量。</p>'
        '<img id="img-sized" src="images/tall.png" alt="tall" width="120" height="60"/>'
        '<p id="m2">固定属性尺寸的图片（加载后通过属性改变高度）。</p>'
        '<table id="wide-table"><thead><tr><th>列一</th><th>列二</th><th>列三</th><th>列四</th>'
        '<th>列五</th><th>列六</th><th>列七</th><th>列八</th></tr></thead><tbody>'
        + "".join(
            f'<tr><td>行{i}-甲</td><td>行{i}-乙</td><td>行{i}-丙</td><td>行{i}-丁</td>'
            f'<td>行{i}-戊</td><td>行{i}-己</td><td>行{i}-庚</td><td>行{i}-辛</td></tr>'
            for i in range(6))
        + '</tbody></table>'
        '<p id="m3">宽表格之后：'
        + '表格单元格文字与后续段落继续流式排入分栏，不应产生溢出页。' * 6
        + '</p>'
        '<div id="floats">'
        '<div id="float-left" class="fl">左浮动块：浮动元素参与分栏，不得溢出页边界。</div>'
        '<p id="m4">' + '左浮动旁的环绕文本用于验证浮动元素与正文的排版关系。' * 8 + '</p>'
        '<div id="clear-both" class="cb">清除浮动块：位于浮动之后并清除两侧。</div>'
        '<div id="float-right" class="fr">右浮动块</div>'
        '<p id="m5">' + '右浮动旁的环绕文本继续排版并进入后续页面。' * 8 + '</p>'
        '</div>'
        + "".join(
            f'<p id="mp{i}">第 {i} 段：媒体与表格之后的正文段落，用于让内容跨越多个分页并检验 '
            'next/prev 可达边界与 CFI 往返（The quick brown fox jumps over the lazy dog）。</p>'
            for i in range(1, 19))
        + '</body></html>'
    ).encode("utf-8")
    media_css = (
        "body { font-size: 18px; line-height: 1.7; }\n"
        "p { margin: 0 0 0.8em; }\n"
        "#img-no-size { display: block; width: 320px; }\n"
        "#img-sized { display: block; }\n"
        "table { border-collapse: collapse; margin: 0.5em 0; }\n"
        "td, th { border: 1px solid #888; padding: 4px 8px; white-space: nowrap; }\n"
        ".fl { float: left; width: 90px; height: 90px; margin: 0 8px 8px 0; background: #cde; }\n"
        ".fr { float: right; width: 90px; height: 70px; margin: 0 0 8px 8px; background: #edc; }\n"
        ".cb { clear: both; background: #eef; }\n"
    ).encode("utf-8")
    add_epub(
        "media", "media", media_chapter, media_css,
        extra_manifest='<item id="img-wide" href="images/wide.png" media-type="image/png"/>'
                       '<item id="img-tall" href="images/tall.png" media-type="image/png"/>',
        extra_entries=[("OEBPS/images/wide.png", png_1x1(), True), ("OEBPS/images/tall.png", png_1x1(), True)],
    )

    # --- V3 spread fixture: long enough text for several spreads, per-paragraph anchors.
    spread_paras = []
    for i in range(1, 25):
        lead = "M0A_SPREAD_ANCHOR " if i == 1 else ""
        spread_paras.append(
            f'<p id="sp{i}">{lead}Spread paragraph {i}. The quick brown fox jumps over the lazy dog; '
            'two-page spread columns must halve the page width, keep left/right order and step by a '
            'full spread.</p>'
        )
    spread_chapter = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Spread</title>'
        '<link rel="stylesheet" href="style.css"/></head><body><h1 id="sh">Spread 双页测试</h1>'
        + "".join(spread_paras) + '</body></html>'
    ).encode("utf-8")
    spread_css = "body { font-size: 18px; line-height: 1.6; }\np { margin: 0 0 0.9em; }\n".encode("utf-8")
    add_epub("spread", "spread", spread_chapter, spread_css)

    rtl_spread_chapter = spread_chapter.replace(b'<html xmlns="http://www.w3.org/1999/xhtml">',
                                                 b'<html xmlns="http://www.w3.org/1999/xhtml" lang="ar" dir="rtl">')
    add_epub("spread-rtl", "spread-rtl", rtl_spread_chapter,
             ("html { direction: rtl; }\n" + spread_css.decode("utf-8")).encode("utf-8"))

    # --- probe vectors ----------------------------------------------------------
    probe_labels = [
        "utf-8", "utf-16le", "utf-16be", "gbk", "gb18030", "big5", "shift_jis",
        "euc-jp", "euc-kr", "iso-8859-1", "windows-1252", "cp437",
        "cp932", "eucjp", "gb2312", "x-sjis", "ks_c_5601-1987",
    ]
    vectors: dict[str, dict] = {}

    def add_vec(label: str, raw: bytes, expected: str) -> None:
        vectors[label] = {"bytesHex": raw.hex(), "expected": expected}

    add_vec("utf-8", "Café 中文".encode("utf-8"), "Café 中文")
    add_vec("utf-16le", "Café 中文".encode("utf-16-le"), "Café 中文")
    add_vec("utf-16be", "Café 中文".encode("utf-16-be"), "Café 中文")
    add_vec("gbk", "中文测试".encode("gbk"), "中文测试")
    add_vec("gb18030", "中文测试 𠀀".encode("gb18030"), "中文测试 𠀀")
    add_vec("big5", "繁體中文".encode("big5"), "繁體中文")
    add_vec("shift_jis", "日本語".encode("shift_jis"), "日本語")
    add_vec("euc-jp", "日本語".encode("euc_jp"), "日本語")
    add_vec("euc-kr", "한국어".encode("euc_kr"), "한국어")
    add_vec("iso-8859-1", "Café".encode("latin-1"), "Café")
    add_vec("windows-1252", "Café € –".encode("cp1252"), "Café € –")
    add_vec("cp437", "café".encode("cp437"), "café")
    add_vec("cp932", "日本語".encode("shift_jis"), "日本語")
    add_vec("eucjp", "日本語".encode("euc_jp"), "日本語")
    add_vec("gb2312", "中文测试".encode("gbk"), "中文测试")
    add_vec("x-sjis", "日本語".encode("shift_jis"), "日本語")
    add_vec("ks_c_5601-1987", "한국어".encode("euc_kr"), "한국어")

    four_byte = "𠀀".encode("gb18030")
    probe = {
        "labels": probe_labels,
        "vectors": vectors,
        "fourByte": {"bytesHex": four_byte.hex(), "expected": "𠀀"},
        "iso0x80": {"bytesHex": "80", "expected": "€", "expectedStrictIso": "\u0080"},
        "gbkFourByteSameAsGb18030": "81308130",
    }
    write_rel("probe/vectors.json", json.dumps(probe, ensure_ascii=False, indent=2).encode("utf-8"))

    # --- manifest ---------------------------------------------------------------
    manifest = {
        "generatedBy": "scripts/gen-fixtures.py",
        "pythonVersion": sys.version.split()[0],
        "docCases": doc_cases,
        "zipCases": zip_cases,
        "epubs": epubs,
        "probe": "probe/vectors.json",
        "files": [],
    }
    for rel in sorted(written):
        data = (out_dir / rel).read_bytes()
        manifest["files"].append({"path": rel, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()})
    write_rel("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"))

    # write manifest last (not self-hashed)
    print(f"generated {len(written) - 1} fixture files under {out_dir}")
    print(f"docCases={len(doc_cases)} zipCases={len(zip_cases)} epubs={len(epubs)} written={len(written)}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default="fixtures")
    args = parser.parse_args()
    main(Path(args.out))
