#!/usr/bin/env python3
"""Generate tiny non-UTF-8 EPUB fixtures for the V6 device probe.

Writes fixtures/epub/enc-gbk.epub (GBK) and fixtures/epub/enc-shift-jis.epub (Shift_JIS).
The OPF and chapter XML declarations carry the real encoding; the surrounding
container/nav entries stay UTF-8. Output is deterministic (fixed timestamps, sorted entries).
The existing fixtures/manifest.json is NOT modified; this script is self-contained.
"""
from __future__ import annotations

import argparse
import os
import zipfile

FIXED_DATE = (1980, 1, 1, 0, 0, 0)


def _out_dir() -> str:
    return os.environ.get("M0A_ENC_OUT_DIR") or DEFAULT_OUT_DIR


def build_epub(name: str, encoding: str, title: str, heading: str, body: str, tail: str, lang: str) -> str:
    container = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
        '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>'
        '</rootfiles></container>\n'
    )
    opf = (
        f'<?xml version="1.0" encoding="{encoding}"?>\n'
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">\n'
        '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
        f'<dc:title>{title}</dc:title><dc:language>{lang}</dc:language>'
        f'<dc:identifier id="id">urn:m0a:{name}</dc:identifier>'
        '<meta property="rendition:layout">reflowable</meta></metadata>\n'
        '<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
        '<item id="chap" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest>\n'
        '<spine><itemref idref="chap"/></spine>\n</package>\n'
    ).encode(encoding)
    nav = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">'
        f'<head><title>{name}</title></head><body><nav epub:type="toc"><ol>'
        f'<li><a href="chapter.xhtml">{name}</a></li></ol></nav></body></html>'
    ).encode("utf-8")
    chapter = (
        f'<?xml version="1.0" encoding="{encoding}"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml">'
        f'<head><title>{heading}</title></head><body>'
        f'<h1 id="h">{heading}</h1><p id="p1">M0A_ENC_ANCHOR {body}</p>'
        f'<p id="p2">M0A_ENC_TAIL {tail}</p>'
        '</body></html>'
    ).encode(encoding)

    entries = {
        "mimetype": (b"application/epub+zip", zipfile.ZIP_STORED),
        "META-INF/container.xml": (container, zipfile.ZIP_DEFLATED),
        "OEBPS/content.opf": (opf, zipfile.ZIP_DEFLATED),
        "OEBPS/nav.xhtml": (nav, zipfile.ZIP_DEFLATED),
        "OEBPS/chapter.xhtml": (chapter, zipfile.ZIP_DEFLATED),
    }
    out_path = os.path.join(_out_dir(), f"{name}.epub")
    with zipfile.ZipFile(out_path, "w") as zf:
        for path in ["mimetype", "META-INF/container.xml", "OEBPS/content.opf", "OEBPS/nav.xhtml", "OEBPS/chapter.xhtml"]:
            data, method = entries[path]
            info = zipfile.ZipInfo(path, FIXED_DATE)
            info.external_attr = 0o644 << 16
            info.compress_type = method
            zf.writestr(info, data)
    return out_path


HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_OUT_DIR = os.path.normpath(os.path.join(HERE, "..", "fixtures", "epub"))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out-dir", default=DEFAULT_OUT_DIR)
    args = parser.parse_args()

    specs = [
        dict(
            name="enc-gbk",
            encoding="gbk",
            title="编码样本 GBK 中文测试",
            heading="GBK 章节标题：中文测试 Café",
            body="这是以 GBK 编码保存的章节正文。中文测试，标点、数字 123 与英文混排。",
            tail="第二段：编码在设备端由应用层探测解码，而非浏览器自动嗅探。",
            lang="zh",
        ),
        dict(
            name="enc-shift-jis",
            encoding="shift_jis",
            title="エンコーディング見本 Shift_JIS 日本語",
            heading="Shift_JIS 章タイトル：日本語",
            body="これは Shift_JIS で保存された章の本文です。日本語のテスト。123 ABC。",
            tail="第二段落：エンコーディングはブラウザではなくアプリ層で検出されます。",
            lang="ja",
        ),
    ]
    os.environ["M0A_ENC_OUT_DIR"] = args.out_dir
    for spec in specs:
        out = build_epub(**spec)
        print("wrote", out)


if __name__ == "__main__":
    main()
