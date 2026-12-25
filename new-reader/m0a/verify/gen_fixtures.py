#!/usr/bin/env python3
"""Independent M0a encoding fixture generator + oracle (Tester-owned).

Does NOT import or read any Coder fixture/expected file. Every expected value
is computed here from Python stdlib / the WHATWG windows-1252 table.

Usage:
  python3 -I verify/gen_fixtures.py --out verify/fixtures --oracle verify/oracle.json

Outputs (deterministic bytes; fixed DOS time; uuid derived from fixture id):
  <out>/<id>.epub      EPUB 2 fixture (raw ZIP, STORED entries, hand-built headers)
  <out>/manifest.json  sha256 of every fixture + generator metadata
  <oracle>             per-fixture runs with expected observable outcomes
"""
from __future__ import annotations

import argparse
import hashlib
import json
import struct
import sys
import zlib
from pathlib import Path

# ---------------------------------------------------------------------------
# WHATWG windows-1252 table (differs from Python cp1252 on 0x81 0x8D 0x8F 0x90 0x9D)
# ---------------------------------------------------------------------------
WHATWG_1252_HIGH = {
    0x80: "€", 0x81: "\u0081", 0x82: "‚", 0x83: "ƒ", 0x84: "„",
    0x85: "…", 0x86: "†", 0x87: "‡", 0x88: "ˆ", 0x89: "‰",
    0x8A: "Š", 0x8B: "‹", 0x8C: "Œ", 0x8D: "\u008d", 0x8E: "Ž",
    0x8F: "\u008f", 0x90: "\u0090", 0x91: "‘", 0x92: "’", 0x93: "“",
    0x94: "”", 0x95: "•", 0x96: "–", 0x97: "—", 0x98: "˜",
    0x99: "™", 0x9A: "š", 0x9B: "›", 0x9C: "œ", 0x9D: "\u009d",
    0x9E: "ž", 0x9F: "Ÿ",
}


def whatwg_1252_decode(data: bytes) -> str:
    out = []
    for b in data:
        if 0x80 <= b <= 0x9F:
            out.append(WHATWG_1252_HIGH[b])
        else:
            out.append(chr(b))
    return "".join(out)


def encode_1252(text: str) -> bytes:
    rev = {v: k for k, v in WHATWG_1252_HIGH.items()}
    out = bytearray()
    for ch in text:
        if ch in rev:
            out.append(rev[ch])
        else:
            out.extend(ch.encode("latin-1"))
    return bytes(out)


# ---------------------------------------------------------------------------
# Minimal raw ZIP writer (STORED only) so raw name bytes / flags / extra are exact
# ---------------------------------------------------------------------------
class Entry:
    def __init__(self, name: bytes, data: bytes, flags: int = 0, extra: bytes = b""):
        assert isinstance(name, bytes) and isinstance(data, bytes)
        self.name = name
        self.data = data
        self.flags = flags
        self.extra = extra


DOS_TIME = 0x0000  # 00:00:00
DOS_DATE = 0x0021  # 1980-01-01


def build_zip(entries: list[Entry]) -> bytes:
    out = bytearray()
    central = bytearray()
    for e in entries:
        crc = zlib.crc32(e.data) & 0xFFFFFFFF
        offset = len(out)
        out += struct.pack(
            "<IHHHHHIIIHH",
            0x04034B50, 20, e.flags, 0, DOS_TIME, DOS_DATE,
            crc, len(e.data), len(e.data), len(e.name), len(e.extra),
        )
        out += e.name + e.extra + e.data
        central += struct.pack(
            "<IHHHHHHIIIHHHHHII",
            0x02014B50, 20, 20, e.flags, 0, DOS_TIME, DOS_DATE,
            crc, len(e.data), len(e.data), len(e.name), len(e.extra), 0, 0, 0, 0,
            offset,
        )
        central += e.name + e.extra
    cd_offset = len(out)
    out += central
    out += struct.pack(
        "<IHHHHIIH", 0x06054B50, 0, 0, len(entries), len(entries),
        len(central), cd_offset, 0,
    )
    return bytes(out)


def unicode_path_extra(raw_name: bytes, utf8_name: str, crc_xor: int = 0) -> bytes:
    """Info-ZIP Unicode Path Extra Field 0x7075: version=1, crc32(raw name), utf8 name."""
    crc = (zlib.crc32(raw_name) ^ crc_xor) & 0xFFFFFFFF
    body = struct.pack("<BI", 1, crc) + utf8_name.encode("utf-8")
    return struct.pack("<HH", 0x7075, len(body)) + body


# ---------------------------------------------------------------------------
# Document templates
# ---------------------------------------------------------------------------
def uuid_for(fixture_id: str) -> str:
    h = hashlib.md5(f"m0a-verify:{fixture_id}".encode()).hexdigest()
    return f"urn:uuid:{h[:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:32]}"


def container_xml(decl: str | None) -> str:
    d = f'<?xml version="1.0" encoding="{decl}"?>\n' if decl else ""
    return (
        d + '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
        '<rootfiles><rootfile full-path="OEBPS/content.opf" '
        'media-type="application/oebps-package+xml"/></rootfiles></container>'
    )


def content_opf(decl: str | None, title: str, creator: str, lang: str, uid: str,
                chapter_href: str, chapter_mime: str = "application/xhtml+xml",
                extra_manifest: str = "") -> str:
    d = f'<?xml version="1.0" encoding="{decl}"?>\n' if decl else ""
    return (
        d + '<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">'
        '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
        f"<dc:title>{title}</dc:title><dc:creator>{creator}</dc:creator>"
        f"<dc:language>{lang}</dc:language><dc:identifier id=\"uid\">{uid}</dc:identifier>"
        "</metadata><manifest>"
        '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>'
        '<item id="css" href="style.css" media-type="text/css"/>'
        f'<item id="ch1" href="{chapter_href}" media-type="{chapter_mime}"/>'
        f"{extra_manifest}"
        '</manifest><spine toc="ncx"><itemref idref="ch1"/></spine></package>'
    )


def toc_ncx(decl: str | None, title: str, label: str, src: str, uid: str) -> str:
    d = f'<?xml version="1.0" encoding="{decl}"?>\n' if decl else ""
    return (
        d + '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">'
        f'<head><meta name="dtb:uid" content="{uid}"/></head>'
        f"<docTitle><text>{title}</text></docTitle>"
        f'<navMap><navPoint id="np1" playOrder="1"><navLabel><text>{label}</text></navLabel>'
        f'<content src="{src}"/></navPoint></navMap></ncx>'
    )


def chapter_xhtml(decl: str | None, title: str, heading: str, body_text: str) -> str:
    d = f'<?xml version="1.0" encoding="{decl}"?>\n' if decl else ""
    return (
        d + '<html xmlns="http://www.w3.org/1999/xhtml"><head>'
        f'<title>{title}</title>'
        '<link rel="stylesheet" type="text/css" href="style.css"/></head>'
        f'<body><h1>{heading}</h1><p id="p1">{body_text}</p></body></html>'
    )


def chapter_html(meta: str, title: str, heading: str, body_text: str) -> str:
    return (
        f'<!DOCTYPE html><html><head>{meta}<title>{title}</title>'
        '<link rel="stylesheet" type="text/css" href="style.css"/></head>'
        f'<body><h1>{heading}</h1><p id="p1">{body_text}</p></body></html>'
    )


def css_text(label: str, font: str, late_charset: bool = False) -> str:
    head = ("\n" if late_charset else "") + f'@charset "{label}";\n'
    return head + f'p {{ font-family: "{font}", serif; }}\n'


# ---------------------------------------------------------------------------
# Encoding helpers
# ---------------------------------------------------------------------------
PYCODEC = {
    "utf-8": "utf-8", "utf-16le": "utf-16-le", "utf-16be": "utf-16-be",
    "gbk": "gbk", "gb18030": "gb18030", "big5": "big5", "shift_jis": "shift_jis",
    "euc-jp": "euc_jp", "euc-kr": "euc_kr", "iso-8859-1": "latin-1",
    "windows-1252": "windows-1252",
}
BOM = {"utf-8": b"\xef\xbb\xbf", "utf-16le": b"\xff\xfe", "utf-16be": b"\xfe\xff"}


def enc(kind: str, text: str, *, bom: bool = False) -> bytes:
    if kind == "windows-1252":
        body = encode_1252(text)
    else:
        body = text.encode(PYCODEC[kind])
    return (BOM[kind] if bom else b"") + body


# ---------------------------------------------------------------------------
# Fixture builder
# ---------------------------------------------------------------------------
def base_entries(fixture_id: str, title: str, label: str, body: str, font: str,
                 *, decl: str | None, kind: str, bom: bool = False, creator: str = "作者",
                 lang: str = "zh", chapter_file: str = "chapter1.xhtml",
                 chapter_bytes: bytes | None = None, opf_bytes: bytes | None = None,
                 ncx_bytes: bytes | None = None, css_bytes: bytes | None = None,
                 container_bytes: bytes | None = None, chapter_mime: str = "application/xhtml+xml",
                 chapter_decl: str | None | object = ...,
                 css_label: str | None = None, late_charset: bool = False,
                 chapter_entry: Entry | None = None, opf_entry: Entry | None = None,
                 ncx_entry: Entry | None = None, css_entry: Entry | None = None,
                 container_entry: Entry | None = None) -> list[Entry]:
    uid = uuid_for(fixture_id)
    entries: list[Entry] = [
        Entry(b"mimetype", b"application/epub+zip"),
    ]
    c_decl = decl if container_bytes is None else ...
    if container_entry is not None:
        entries.append(container_entry)
    else:
        cb = container_bytes if container_bytes is not None else enc(kind, container_xml(decl), bom=bom)
        entries.append(Entry(b"META-INF/container.xml", cb))
    if opf_entry is not None:
        entries.append(opf_entry)
    else:
        if opf_bytes is None:
            opf_bytes = enc(kind, content_opf(decl, title, creator, lang, uid, chapter_file, chapter_mime), bom=bom)
        entries.append(Entry(b"OEBPS/content.opf", opf_bytes))
    if ncx_entry is not None:
        entries.append(ncx_entry)
    else:
        if ncx_bytes is None:
            ncx_bytes = enc(kind, toc_ncx(decl, title, label, chapter_file, uid), bom=bom)
        entries.append(Entry(b"OEBPS/toc.ncx", ncx_bytes))
    if css_entry is not None:
        entries.append(css_entry)
    else:
        if css_bytes is None:
            lab = css_label if css_label is not None else (decl or "UTF-8")
            css_bytes = enc(kind, css_text(lab, font, late_charset), bom=bom)
        entries.append(Entry(b"OEBPS/style.css", css_bytes))
    if chapter_entry is not None:
        entries.append(chapter_entry)
    else:
        ch_decl = decl if chapter_decl is ... else chapter_decl
        if chapter_bytes is None:
            chapter_bytes = enc(kind, chapter_xhtml(ch_decl, title, label, body), bom=bom)
        entries.append(Entry(b"OEBPS/" + chapter_file.encode("ascii", "strict") if chapter_file.isascii()
                             else b"OEBPS/" + chapter_file.encode("utf-8"), chapter_bytes))
    return entries


def mk_book(fixture_id: str, kind: str, title: str, label: str, body: str, font: str,
            *, decl_label: str | None, bom: bool = False, late_charset: bool = False,
            css_label: str | None = None, **kw) -> list[Entry]:
    return base_entries(fixture_id, title, label, body, font, decl=decl_label, kind=kind,
                        bom=bom, css_label=css_label, late_charset=late_charset, **kw)


# ---------------------------------------------------------------------------
# Fixture specs: (id, entries builder, runs)
# ---------------------------------------------------------------------------
FIXTURES: list[dict] = []


def add(fid: str, entries: list[Entry], runs: list[dict], *, category: str,
        note: str = "", zip_names: list[dict] | None = None) -> None:
    FIXTURES.append({
        "id": fid, "category": category, "note": note,
        "entries": entries, "runs": runs, "zipNames": zip_names or [],
    })


def enc_exp(declared, codecs, sources, repl: int = 0, warnings_min: int = 0) -> dict:
    return {
        "declaredIn": declared if isinstance(declared, list) else [declared],
        "codecIn": codecs, "sourceIn": sources,
        "replacementCount": repl, "warningsMin": warnings_min,
    }


# --- Valid full-book fixtures per encoding --------------------------------
def valid_runs(title: str, label: str, body: str, font: str, *, declared, codecs, sources,
                css_not_contain: list[str], codec_notes: str = "") -> list[dict]:
    return [{
        "name": "default",
        "options": {},
        "expect": {
            "outcome": "success",
            "title": title,
            "tocExact": [label],
            "chapterTextContains": [body],
            "cssContains": [{"path": "OEBPS/style.css", "contains": [font], "notContains": css_not_contain}],
            "noFFFD": True,
            "encodings": {
                "OEBPS/content.opf": enc_exp(declared, codecs, sources),
                "META-INF/container.xml": enc_exp(declared, codecs, sources),
                "OEBPS/toc.ncx": enc_exp(declared, codecs, sources),
            },
        },
        "codecNotes": codec_notes,
    }]


add("enc-utf8", mk_book("enc-utf8", "utf-8", "书名 Café", "第一章", "第一段：测试文字。", "宋体",
                        decl_label="UTF-8"),
    valid_runs("书名 Café", "第一章", "第一段：测试文字。", "宋体",
               declared="UTF-8", codecs=["utf-8"], sources=["xml-decl"],
               css_not_contain=['@charset "UTF-8"']),
    category="valid")

add("enc-utf8-bom", mk_book("enc-utf8-bom", "utf-8", "书名 Café", "第一章", "第一段：测试文字。", "宋体",
                            decl_label="UTF-8", bom=True),
    valid_runs("书名 Café", "第一章", "第一段：测试文字。", "宋体", declared="UTF-8",
               codecs=["utf-8"], sources=["bom"], css_not_contain=['@charset "UTF-8"']),
    category="valid", note="UTF-8 BOM + decl UTF-8; source must be bom")

add("enc-utf16le-bom", mk_book("enc-utf16le-bom", "utf-16le", "书名 Café", "第一章",
                               "第一段：测试文字。", "宋体", decl_label="UTF-16", bom=True),
    valid_runs("书名 Café", "第一章", "第一段：测试文字。", "宋体", declared="UTF-16",
               codecs=["utf-16le", "utf-16"], sources=["bom"], css_not_contain=['@charset "UTF-16"']),
    category="valid")

add("enc-utf16be-bom", mk_book("enc-utf16be-bom", "utf-16be", "书名 Café", "第一章",
                               "第一段：测试文字。", "宋体", decl_label="UTF-16", bom=True),
    valid_runs("书名 Café", "第一章", "第一段：测试文字。", "宋体", declared="UTF-16",
               codecs=["utf-16be", "utf-16"], sources=["bom"], css_not_contain=['@charset "UTF-16"']),
    category="valid")

add("enc-gbk", mk_book("enc-gbk", "gbk", "测试书名", "第一章", "第一段：测试文字。", "宋体",
                       decl_label="gbk"),
    valid_runs("测试书名", "第一章", "第一段：测试文字。", "宋体", declared="gbk",
               codecs=["gb18030", "gbk"], sources=["xml-decl"], css_not_contain=['@charset "gbk"'],
               codec_notes="WHATWG label gbk decodes via gb18030; codec may be normalised to gb18030 or kept gbk"),
    category="valid")

GB18030_BODY = "书名\U0001D11E边界\U0010FFFF\u0081结束"
add("enc-gb18030", mk_book("enc-gb18030", "gb18030", "测试书名", "第一章", GB18030_BODY, "宋体",
                           decl_label="gb18030"),
    valid_runs("测试书名", "第一章", GB18030_BODY, "宋体", declared="gb18030",
               codecs=["gb18030"], sources=["xml-decl"], css_not_contain=['@charset "gb18030"']),
    category="valid", note="4-byte GB18030: U+1D11E 94 32 be 34, U+10FFFF e3 32 9a 35, U+0081 81 30 81 31")

add("enc-big5", mk_book("enc-big5", "big5", "測試書名", "第一章", "第一段：測試文字。", "細明體",
                        decl_label="big5"),
    valid_runs("測試書名", "第一章", "第一段：測試文字。", "細明體", declared="big5",
               codecs=["big5"], sources=["xml-decl"], css_not_contain=['@charset "big5"']),
    category="valid")

add("enc-shift-jis", mk_book("enc-shift-jis", "shift_jis", "書名テスト", "第一章",
                             "第一段：テスト文字。", "明朝", decl_label="shift_jis"),
    valid_runs("書名テスト", "第一章", "第一段：テスト文字。", "明朝", declared="shift_jis",
               codecs=["shift_jis", "sjis", "windows-31j"], sources=["xml-decl"],
               css_not_contain=['@charset "shift_jis"']),
    category="valid")

add("enc-euc-jp", mk_book("enc-euc-jp", "euc-jp", "書名テスト", "第一章",
                          "第一段：テスト文字。", "明朝", decl_label="euc-jp"),
    valid_runs("書名テスト", "第一章", "第一段：テスト文字。", "明朝", declared="euc-jp",
               codecs=["euc-jp"], sources=["xml-decl"], css_not_contain=['@charset "euc-jp"']),
    category="valid")

add("enc-euc-kr", mk_book("enc-euc-kr", "euc-kr", "제목", "제1장", "제1장 본문입니다.", "바탕",
                          decl_label="euc-kr"),
    valid_runs("제목", "제1장", "제1장 본문입니다.", "바탕", declared="euc-kr",
               codecs=["euc-kr"], sources=["xml-decl"], css_not_contain=['@charset "euc-kr"']),
    category="valid")

add("enc-iso-8859-1", mk_book("enc-iso-8859-1", "iso-8859-1", "Café", "Chapitre 1",
                              "Café crème", "Café", decl_label="iso-8859-1", creator="Auteur", lang="fr"),
    valid_runs("Café", "Chapitre 1", "Café crème", "Café", declared="iso-8859-1",
               codecs=["iso-8859-1", "windows-1252"], sources=["xml-decl"],
               css_not_contain=['@charset "iso-8859-1"']),
    category="valid", note="0xE9 only: same output under strict ISO and WHATWG windows-1252")

# --- ISO-8859-1 0x80-0x9F boundary (decoded text depends on the chosen codec) ---
ISO_C1_BODY = "Café " + "".join(chr(c) for c in range(0x80, 0xA0))
iso_raw = ISO_C1_BODY.encode("latin-1")
iso_text_variants = {
    "windows-1252": whatwg_1252_decode(iso_raw),
    "iso-8859-1": ISO_C1_BODY,
}
add("enc-iso-c1", mk_book("enc-iso-c1", "iso-8859-1", "Café", "Chapitre 1", ISO_C1_BODY, "Café",
                          decl_label="iso-8859-1", css_label="iso-8859-1", creator="Auteur", lang="fr"),
    [{
        "name": "default",
        "options": {},
        "expect": {
            "outcome": "success",
            "title": "Café",
            "tocExact": ["Chapitre 1"],
            "chapterTextVariantByCodec": iso_text_variants,
            "noFFFD": True,
            "encodings": {
                "OEBPS/content.opf": enc_exp("iso-8859-1", ["iso-8859-1", "windows-1252"],
                                             ["xml-decl"]),
            },
        },
        "codecNotes": "declared iso-8859-1; if codec is windows-1252 expect WHATWG mapping; "
                      "if codec is strict iso-8859-1 expect C1 pass-through; no U+FFFD either way",
    }],
    category="boundary")

cp1252_body = "Café € ™"
add("enc-windows-1252", mk_book("enc-windows-1252", "windows-1252", "Café €", "Chapitre 1",
                                cp1252_body, "Café", decl_label="windows-1252",
                                creator="Auteur", lang="fr"),
    valid_runs("Café €", "Chapitre 1", cp1252_body, "Café", declared="windows-1252",
               codecs=["windows-1252"], sources=["xml-decl"], css_not_contain=['@charset "windows-1252"']),
    category="valid")

# --- HTML (not XHTML): meta charset / http-equiv sniffing (E-1402) ------------
def html_fixture(fid: str, meta: str, kind: str, title: str, label: str, body: str, font: str,
                 decl: str, expect_declared: str | None, expect_codec: str, expect_source: str) -> None:
    uid = uuid_for(fid)
    # OPF/NCX/CSS stay UTF-8; only the .html chapter uses the legacy meta encoding
    opf = enc("utf-8", content_opf("UTF-8", title, "作者", "zh", uid, "chapter1.html", "text/html"))
    ncx = enc("utf-8", toc_ncx("UTF-8", title, label, "chapter1.html", uid))
    css = enc("utf-8", css_text("UTF-8", font))
    html_text = chapter_html(meta, title, label, body)
    ch = enc(kind, html_text)
    entries = [
        Entry(b"mimetype", b"application/epub+zip"),
        Entry(b"META-INF/container.xml", enc("utf-8", container_xml("UTF-8"))),
        Entry(b"OEBPS/content.opf", opf),
        Entry(b"OEBPS/toc.ncx", ncx),
        Entry(b"OEBPS/style.css", css),
        Entry(b"OEBPS/chapter1.html", ch),
    ]
    add(fid, entries, [{
        "name": "default", "options": {},
        "expect": {
            "outcome": "success", "title": title, "tocExact": [label],
            "chapterTextContains": [body],
            "noFFFD": True,
            "encodings": {
                "OEBPS/content.opf": enc_exp("UTF-8", ["utf-8"], ["xml-decl"]),
                "OEBPS/chapter1.html": enc_exp(expect_declared, [expect_codec], [expect_source]),
            },
        },
    }], category="valid", note=f"true HTML decoded by {expect_source}")


html_fixture("html-meta-charset", '<meta charset="gbk">', "gbk", "测试书名", "第一章",
             "第一段：测试文字。", "宋体", "gbk", "gbk", "gb18030", "meta-charset")
html_fixture("html-meta-http-equiv",
             '<meta http-equiv="Content-Type" content="text/html; charset=big5">',
             "big5", "測試書名", "第一章", "第一段：測試文字。", "細明體", "big5",
             "big5", "big5", "meta-http-equiv")

# --- BOM / declaration conflicts (BOM wins; warning) -------------------------
def conflict_fixture(fid: str, kind: str, declared: str, title: str, body: str, codec_in: list[str],
                     bom: bool = True) -> None:
    entries = mk_book(fid, kind, title, "第一章", body, "宋体", decl_label=declared, bom=bom)
    add(fid, entries, [{
        "name": "default", "options": {},
        "expect": {
            "outcome": "success", "title": title, "tocExact": ["第一章"],
            "chapterTextContains": [body], "noFFFD": True,
            "encodings": {
                "OEBPS/content.opf": enc_exp(declared, codec_in, ["bom"], warnings_min=1),
            },
        },
    }], category="boundary", note="BOM prevails over conflicting XML declaration; warning required")


conflict_fixture("conflict-bom-utf8-decl-gbk", "utf-8", "gbk", "书名 Café", "第一段：测试文字。", ["utf-8"])
conflict_fixture("conflict-bom-utf16le-decl-gbk", "utf-16le", "gbk", "书名 Café",
                 "第一段：测试文字。", ["utf-16le", "utf-16"])

# --- No declaration ----------------------------------------------------------
add("nodecl-utf8",
    mk_book("nodecl-utf8", "utf-8", "书名", "第一章", "第一段：测试文字。", "宋体", decl_label=None,
            css_label="UTF-8"),
    [{
        "name": "default", "options": {},
        "expect": {
            "outcome": "success", "title": "书名", "tocExact": ["第一章"],
            "chapterTextContains": ["第一段：测试文字。"], "noFFFD": True,
            "encodings": {
                "OEBPS/content.opf": enc_exp(None, ["utf-8"], ["default"]),
            },
        },
    }], category="boundary", note="no BOM no decl -> default utf-8, source default")

_gbk_nodecl = mk_book("nodecl-gbk", "gbk", "测试书名", "第一章", "第一段：测试文字。", "宋体",
                      decl_label=None, css_label="gbk")
add("nodecl-gbk", _gbk_nodecl, [
    {
        "name": "default-strict",
        "options": {},
        "expect": {
            "outcome": "error",
            "errorCodeIn": ["DECODE_FAILED", "OPEN_FAILED", "UNSUPPORTED_ENCODING"],
            "encodingsOptional": {
                "OEBPS/content.opf": {"replacementCount": 0, "warningsMin": 1},
            },
        },
    },
    {
        "name": "defaultEncoding-gbk",
        "options": {"defaultEncoding": "gbk"},
        "expect": {
            "outcome": "success", "title": "测试书名", "tocExact": ["第一章"],
            "chapterTextContains": ["第一段：测试文字。"], "noFFFD": True,
            "encodings": {
                "OEBPS/content.opf": enc_exp(None, ["gb18030", "gbk"], ["default"]),
            },
        },
    },
], category="boundary", note="GBK bytes without BOM/decl: default utf-8 must fail strictly; defaultEncoding gbk succeeds")

# --- UTF-32 BOM must not be misdetected as UTF-16 (B5 #1) --------------------
def utf32_fixture(fid: str, kind: str, bom: bytes) -> None:
    text = container_xml(None)
    raw = bom + text.encode("utf-32-le" if kind == "le" else "utf-32-be")
    entries = [
        Entry(b"mimetype", b"application/epub+zip"),
        Entry(b"META-INF/container.xml", raw),
    ]
    # OPF etc. are irrelevant: container.xml itself is undecodable under utf-8 default
    entries += [
        Entry(b"OEBPS/content.opf", enc("utf-8", content_opf("UTF-8", "T", "A", "zh",
                                                              uuid_for(fid), "chapter1.xhtml"))),
    ]
    add(fid, entries, [{
        "name": "default", "options": {},
        "expect": {
            "outcome": "either",
            "errorCodeIn": ["UNSUPPORTED_ENCODING", "DECODE_FAILED", "OPEN_FAILED", "MISSING_OPF"],
            "successRequiresWarning": True,
            "forbiddenCodecs": ["utf-16le", "utf-16be", "utf-16"],
            "encodingsOptional": {
                "META-INF/container.xml": {"warningsMin": 1, "codecNotIn": ["utf-16le", "utf-16be", "utf-16"]},
            },
        },
    }], category="failure", note="UTF-32 BOM (FF FE 00 00 / 00 00 FE FF) must NOT be decoded as UTF-16")


utf32_fixture("utf32le-bom", "le", b"\xff\xfe\x00\x00")
utf32_fixture("utf32be-bom", "be", b"\x00\x00\xfe\xff")

# --- Invalid bytes: strict fails, lenient yields U+FFFD + diagnostics ---------
def invalid_fixture(fid: str, kind: str, decl: str, title: str, body: str,
                    bad: bytes, bad_in: str = "chapter") -> None:
    title_ok, label = title, "第一章"
    uid = uuid_for(fid)
    opf = enc(kind, content_opf(decl, title_ok, "作者", "zh", uid, "chapter1.xhtml"))
    ncx = enc(kind, toc_ncx(decl, title_ok, label, "chapter1.xhtml", uid))
    good_ch = enc(kind, chapter_xhtml(decl, title_ok, label, body))
    # splice an invalid byte sequence into the chapter's paragraph text
    marker = body.encode(PYCODEC[kind])
    idx = good_ch.index(marker)
    bad_ch = good_ch[:idx] + bad + good_ch[idx:]
    entries = [
        Entry(b"mimetype", b"application/epub+zip"),
        Entry(b"META-INF/container.xml", enc(kind, container_xml(decl))),
        Entry(b"OEBPS/content.opf", opf),
        Entry(b"OEBPS/toc.ncx", ncx),
        Entry(b"OEBPS/style.css", enc(kind, css_text(decl, "宋体"))),
        Entry(b"OEBPS/chapter1.xhtml", bad_ch),
    ]
    add(fid, entries, [
        {
            "name": "strict",
            "options": {},
            "expect": {
                "outcome": "error",
                "errorCodeIn": ["DECODE_FAILED", "OPEN_FAILED", "MISSING_SECTION"],
                "encodingsOptional": {
                    "OEBPS/chapter1.xhtml": {"replacementCount": 0, "warningsMin": 1},
                },
            },
        },
        {
            "name": "lenient",
            "options": {"lenientDecoding": True},
            "expect": {
                "outcome": "success",
                "title": title_ok,
                "tocExact": [label],
                "chapterTextContains": ["�"],
                "noFFFD": False,
                "encodingsOptional": {
                    "OEBPS/chapter1.xhtml": {"replacementCountMin": 1, "warningsMin": 1},
                },
            },
        },
    ], category="failure", note=f"invalid byte sequence {bad.hex(' ')} in chapter ({bad_in})")


invalid_fixture("invalid-gbk", "gbk", "gbk", "测试书名", "第一段：测试文字。", b"\xff")
invalid_fixture("invalid-utf8", "utf-8", "UTF-8", "书名", "第一段：测试文字。", b"\xe9")
invalid_fixture("decl-utf8-actually-gbk", "gbk", "UTF-8", "测试书名", "第一段：测试文字。", b"\xff")

# --- declaration says utf-8 but all bytes are GBK (except spliced invalid) ----
# Better: pure GBK bytes with decl UTF-8 -> any non-ASCII is invalid UTF-8
def decl_mismatch_fixture() -> None:
    fid = "decl-utf8-gbk-bytes"
    uid = uuid_for(fid)
    entries = mk_book(fid, "gbk", "测试书名", "第一章", "第一段：测试文字。", "宋体", decl_label="UTF-8")
    add(fid, entries, [
        {"name": "strict", "options": {}, "expect": {
            "outcome": "error", "errorCodeIn": ["DECODE_FAILED", "OPEN_FAILED"],
        }},
        {"name": "lenient", "options": {"lenientDecoding": True}, "expect": {
            "outcome": "success", "noFFFD": False,
            "encodingsOptional": {"OEBPS/content.opf": {"replacementCountMin": 1, "warningsMin": 1}},
        }},
    ], category="failure", note="decl UTF-8 but GBK bytes: strict must fail, never silently mojibake")


decl_mismatch_fixture()

# --- unknown/unsupported declared label --------------------------------------
add("decl-unknown-label",
    mk_book("decl-unknown-label", "utf-8", "书名", "第一章", "第一段：测试文字。", "宋体",
            decl_label="x-unknown-enc"),
    [{
        "name": "default", "options": {},
        "expect": {
            "outcome": "either",
            "errorCodeIn": ["UNSUPPORTED_ENCODING", "DECODE_FAILED", "OPEN_FAILED"],
            "successRequiresWarning": True,
            "encodingsOptional": {
                "OEBPS/content.opf": {"warningsMin": 1},
            },
        },
    }], category="failure", note="unknown declared encoding: must be observable (error or warning), not silent")

# --- override > BOM > declared > hint > defaultEncoding > utf-8 --------------
# declared gbk bytes overridden to windows-1252 -> codec/source observable, mojibake title expected
_ov_title = "测试书名"
_ov_body = "第一段：测试文字。"
_ov_uid = uuid_for("override-priority")
_ov_cp1252_title = whatwg_1252_decode(_ov_title.encode("gbk"))
add("override-priority",
    mk_book("override-priority", "gbk", _ov_title, "第一章", _ov_body, "宋体", decl_label="gbk"),
    [{
        "name": "override-opf-only",
        "options": {"encodingOverrides": {"OEBPS/content.opf": "windows-1252"}},
        "expect": {
            "outcome": "success",
            "title": _ov_cp1252_title,
            "tocExact": ["第一章"],
            "noFFFD": True,
            "encodings": {
                "OEBPS/content.opf": enc_exp("gbk", ["windows-1252"], ["override"]),
            },
        },
    }], category="boundary",
    note="override beats declared gbk; title is WHATWG-windows-1252 decode of GBK bytes (independent oracle)")

# --- BOM beats override? Priority says override > BOM ------------------------
# fixture: utf-8 BOM file, override to windows-1252 -> source override, title = cp1252 decode of raw bytes
_ob_id = "override-beats-bom"
_ob_title = "书名"
_ob_uid = uuid_for(_ob_id)
_ob_raw_opf = BOM["utf-8"] + content_opf("UTF-8", _ob_title, "作者", "zh", _ob_uid, "chapter1.xhtml").encode("utf-8")
_ob_expected_title = whatwg_1252_decode(_ob_title.encode("utf-8"))
_ob_expected_decl = whatwg_1252_decode(b"UTF-8")  # override replaces BOM/decl handling
add(_ob_id, [
    Entry(b"mimetype", b"application/epub+zip"),
    Entry(b"META-INF/container.xml", enc("utf-8", container_xml("UTF-8"))),
    Entry(b"OEBPS/content.opf", _ob_raw_opf),
    Entry(b"OEBPS/toc.ncx", enc("utf-8", toc_ncx("UTF-8", _ob_title, "第一章", "chapter1.xhtml", _ob_uid))),
    Entry(b"OEBPS/style.css", enc("utf-8", css_text("UTF-8", "宋体"))),
    Entry(b"OEBPS/chapter1.xhtml", enc("utf-8", chapter_xhtml("UTF-8", _ob_title, "第一章", "第一段。"))),
], [{
    "name": "override-windows-1252",
    "options": {"encodingOverrides": {"OEBPS/content.opf": "windows-1252"}},
    "expect": {
        "outcome": "success",
        "title": _ob_expected_title,
        "noFFFD": True,
        "encodings": {
            "OEBPS/content.opf": enc_exp("UTF-8", ["windows-1252"], ["override"]),
        },
    },
    "codecNotes": "override > BOM per E-1405; title is cp1252-decoded UTF-8 bytes (contains mojibake, no U+FFFD)",
}], category="boundary", note="priority override > BOM")

# --- CSS ---------------------------------------------------------------------
add("css-late-charset",
    mk_book("css-late-charset", "gbk", "测试书名", "第一章", "第一段：测试文字。", "宋体",
            decl_label="gbk", late_charset=True, css_label="gbk"),
    [{
        "name": "default", "options": {},
        "expect": {
            "outcome": "success", "title": "测试书名", "tocExact": ["第一章"],
            "chapterTextContains": ["第一段：测试文字。"],
            "cssContains": [{"path": "OEBPS/style.css", "contains": ["宋体"], "notContains": ['@charset "gbk"']}],
            "noFFFD": True,
        },
    }], category="boundary",
    note="@charset after whitespace is invalid per CSS spec (only byte 0 counts); font name must still decode correctly")

add("css-bom-utf8",
    mk_book("css-bom-utf8", "utf-8", "书名", "第一章", "第一段：测试文字。", "宋体", decl_label="UTF-8",
            bom=True, css_label="UTF-8"),
    [{
        "name": "default", "options": {},
        "expect": {
            "outcome": "success", "noFFFD": True,
            "cssContains": [{"path": "OEBPS/style.css", "contains": ["宋体"], "notContains": ['@charset "UTF-8"']}],
        },
    }], category="boundary", note="UTF-8 BOM CSS: @charset stripped or rewritten to UTF-8")

# --- ZIP filename fixtures (E-1403) -----------------------------------------
def zip_name_fixture(fid: str, *, chapter_raw_name: bytes, chapter_decoded_expected: str,
                     chapter_flags: int = 0, chapter_extra: bytes = b"",
                     opf_href: str = "第1章.xhtml", title: str = "书名", body: str = "第一段：测试文字。",
                     runs: list[dict], note: str = "", decoded_name_cp437: str | None = None) -> None:
    uid = uuid_for(fid)
    entries = [
        Entry(b"mimetype", b"application/epub+zip"),
        Entry(b"META-INF/container.xml", enc("utf-8", container_xml("UTF-8"))),
        Entry(b"OEBPS/content.opf", enc("utf-8", content_opf("UTF-8", title, "作者", "zh", uid, opf_href))),
        Entry(b"OEBPS/toc.ncx", enc("utf-8", toc_ncx("UTF-8", title, "第一章", opf_href, uid))),
        Entry(b"OEBPS/style.css", enc("utf-8", css_text("UTF-8", "宋体"))),
        Entry(chapter_raw_name, enc("utf-8", chapter_xhtml("UTF-8", title, "第一章", body)),
              flags=chapter_flags, extra=chapter_extra),
    ]
    zip_names = [{
        "rawNameHex": chapter_raw_name.hex(),
        "flags": chapter_flags,
        "expectedDecoded": chapter_decoded_expected,
        "cp437Fallback": decoded_name_cp437 if decoded_name_cp437 is not None else chapter_raw_name.decode("cp437"),
    }]
    add(fid, entries, runs, category="zip", note=note, zip_names=zip_names)


_UTF8_CH = "OEBPS/第1章.xhtml".encode("utf-8")
_GBK_CH = "OEBPS/第1章.xhtml".encode("gbk")

# 1) bit 11 UTF-8 name
zip_name_fixture(
    "zip-bit11", chapter_raw_name=_UTF8_CH, chapter_decoded_expected="OEBPS/第1章.xhtml",
    chapter_flags=0x0800, opf_href="第1章.xhtml",
    runs=[{
        "name": "default", "options": {},
        "expect": {
            "outcome": "success", "title": "书名", "tocExact": ["第一章"],
            "chapterTextContains": ["第一段：测试文字。"], "noFFFD": True,
            "zipNames": [{"rawNameHex": _UTF8_CH.hex(), "expectedDecoded": "OEBPS/第1章.xhtml", "warningsMin": 0}],
        },
    }],
    note="general purpose bit 11 set -> UTF-8 name")

# 2) 0x7075 valid CRC
zip_name_fixture(
    "zip-7075-valid", chapter_raw_name=_GBK_CH, chapter_decoded_expected="OEBPS/第1章.xhtml",
    chapter_flags=0, chapter_extra=unicode_path_extra(_GBK_CH, "OEBPS/第1章.xhtml"),
    opf_href="第1章.xhtml",
    runs=[{
        "name": "default", "options": {},
        "expect": {
            "outcome": "success", "title": "书名", "tocExact": ["第一章"],
            "chapterTextContains": ["第一段：测试文字。"], "noFFFD": True,
            "zipNames": [{"rawNameHex": _GBK_CH.hex(), "expectedDecoded": "OEBPS/第1章.xhtml", "warningsMin": 0}],
        },
    }],
    note="Info-ZIP Unicode Path 0x7075 with valid CRC32(raw name) -> utf-8 name")

# 3) 0x7075 bad CRC -> ignored, fall back CP437 + warning
zip_name_fixture(
    "zip-7075-badcrc", chapter_raw_name=_GBK_CH, chapter_decoded_expected="OEBPS/第1章.xhtml",
    chapter_flags=0, chapter_extra=unicode_path_extra(_GBK_CH, "OEBPS/第1章.xhtml", crc_xor=0xDEADBEEF),
    opf_href="第1章.xhtml",
    runs=[{
        "name": "default", "options": {},
        "expect": {
            "outcome": "either",
            "errorCodeIn": ["MISSING_SECTION", "RESOURCE_MISSING", "OPEN_FAILED", "MISSING_OPF"],
            "successRequiresWarning": True,
            "zipNames": [{"rawNameHex": _GBK_CH.hex(), "expectedDecoded": _GBK_CH.decode("cp437"),
                          "mustNotEqual": "OEBPS/第1章.xhtml", "warningsMin": 1}],
            "encodingsOptional": {"OEBPS/content.opf": {"warningsMin": 1}},
        },
    }],
    note="0x7075 CRC mismatch -> extra field ignored, CP437 fallback, warning; manifest href cannot match")

# 4) CP437 legacy name (café.xhtml with 0x82)
_CP437_CH = b"OEBPS/caf\x82.xhtml"
zip_name_fixture(
    "zip-cp437-legacy", chapter_raw_name=_CP437_CH, chapter_decoded_expected="OEBPS/café.xhtml",
    chapter_flags=0, opf_href="café.xhtml", title="Café", body="Café crème",
    runs=[{
        "name": "default", "options": {},
        "expect": {
            "outcome": "success", "title": "Café", "tocExact": ["第一章"],
            "chapterTextContains": ["Café crème"], "noFFFD": True,
            "zipNames": [{"rawNameHex": _CP437_CH.hex(), "expectedDecoded": "OEBPS/café.xhtml", "warningsMin": 0}],
        },
    }],
    note="legacy CP437 name byte 0x82 -> é; default fallback")

# 5) GBK legacy name: default cp437 mismatch; explicit zipNameFallback gbk recovers with warning
_GBK_CP437 = _GBK_CH.decode("cp437")
zip_name_fixture(
    "zip-gbk-legacy", chapter_raw_name=_GBK_CH,
    chapter_decoded_expected="OEBPS/第1章.xhtml", chapter_flags=0, opf_href="第1章.xhtml",
    runs=[
        {
            "name": "default-cp437",
            "options": {},
            "expect": {
                "outcome": "either",
                "errorCodeIn": ["MISSING_SECTION", "RESOURCE_MISSING", "OPEN_FAILED", "MISSING_OPF"],
                "successRequiresWarning": True,
                "zipNames": [{"rawNameHex": _GBK_CH.hex(), "expectedDecoded": _GBK_CP437,
                              "mustNotEqual": "OEBPS/第1章.xhtml", "warningsMin": 1}],
            },
        },
        {
            "name": "fallback-gbk",
            "options": {"zipNameFallback": "gbk"},
            "expect": {
                "outcome": "success", "title": "书名", "tocExact": ["第一章"],
                "chapterTextContains": ["第一段：测试文字。"], "noFFFD": True,
                "zipNames": [{"rawNameHex": _GBK_CH.hex(), "expectedDecoded": "OEBPS/第1章.xhtml",
                              "warningsMin": 1}],
            },
        },
    ],
    note="GBK raw name without bit11/0x7075: CP437 default mismatches; gbk fallback recovers with warning")

# 6) UTF-8 raw name without bit 11: default cp437 mismatches (gap: no utf-8 guess option in interface)
zip_name_fixture(
    "zip-utf8-nobit11", chapter_raw_name=_UTF8_CH, chapter_decoded_expected="OEBPS/第1章.xhtml",
    chapter_flags=0, opf_href="第1章.xhtml",
    runs=[{
        "name": "default",
        "options": {},
        "expect": {
            "outcome": "either",
            "errorCodeIn": ["MISSING_SECTION", "RESOURCE_MISSING", "OPEN_FAILED", "MISSING_OPF"],
            "successRequiresWarning": True,
            "zipNames": [{"rawNameHex": _UTF8_CH.hex(), "expectedDecoded": _UTF8_CH.decode("cp437"),
                          "mustNotEqual": "OEBPS/第1章.xhtml", "warningsMin": 1}],
        },
    }],
    note="UTF-8 raw name without bit 11 / 0x7075; B5 allows utf-8 guess only as warned recovery (no option in draft)")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
def build_entry_list(spec: dict) -> list[Entry]:
    return spec["entries"]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(Path(__file__).parent / "fixtures"))
    ap.add_argument("--oracle", default=str(Path(__file__).parent / "oracle.json"))
    args = ap.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    oracle: dict = {
        "schema": "m0a-independent-oracle/v1",
        "generator": "verify/gen_fixtures.py",
        "generatorSha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        "fixtures": {},
        "coverage": {
            "encodings": ["utf-8", "utf-16le", "utf-16be", "gbk", "gb18030", "big5", "shift_jis",
                          "euc-jp", "euc-kr", "iso-8859-1", "windows-1252"],
            "paths": ["html-meta-charset", "html-meta-http-equiv", "bom-conflict", "utf-32-bom",
                      "nodecl", "invalid-bytes", "decl-mismatch", "unknown-label", "override-priority",
                      "gb18030-4byte", "iso-8859-1-c1", "windows-1252-c1", "css-charset", "css-late-charset",
                      "zip-bit11", "zip-0x7075-valid", "zip-0x7075-badcrc", "zip-cp437", "zip-gbk-fallback"],
        },
    }
    manifest: dict = {"schema": "m0a-independent-fixtures/v1", "fixtures": {}}

    for spec in FIXTURES:
        fid = spec["id"]
        entries = spec["entries"]
        data = build_zip(entries)
        path = out / f"{fid}.epub"
        path.write_bytes(data)
        sha = hashlib.sha256(data).hexdigest()
        # remove internal entry objects from oracle
        oracle["fixtures"][fid] = {
            "file": f"fixtures/{fid}.epub",
            "sha256": sha,
            "size": len(data),
            "category": spec["category"],
            "note": spec["note"],
            "runs": spec["runs"],
            "zipNames": spec["zipNames"],
        }
        manifest["fixtures"][fid] = {
            "sha256": sha, "size": len(data),
            "entries": [{"nameHex": e.name.hex(), "flags": e.flags, "extraHex": e.extra.hex(),
                         "size": len(e.data)} for e in entries],
        }

    (out / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    Path(args.oracle).write_text(json.dumps(oracle, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    cats: dict[str, int] = {}
    for spec in FIXTURES:
        cats[spec["category"]] = cats.get(spec["category"], 0) + 1
    print(f"generated {len(FIXTURES)} fixtures -> {out}")
    print("categories:", json.dumps(cats, ensure_ascii=False))
    print(f"oracle -> {args.oracle}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
