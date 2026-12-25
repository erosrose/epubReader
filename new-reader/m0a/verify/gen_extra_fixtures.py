#!/usr/bin/env python3
"""Tester-owned auxiliary fixtures for the browser suites (V3 pagination matrix).

Kept separate from gen_fixtures.py so the V1 encoding fixture set and oracle stay frozen.
Run:  python3 -I verify/gen_extra_fixtures.py --out verify/fixtures
Writes v3-multi.epub (40 paragraphs, LTR) and v3-rtl.epub (40 paragraphs, dir="rtl").
The rtl direction is declared in the chapter markup, not via a Reader option, so the
browser resolves it from content the same way a real RTL book does.
"""
import argparse
import io
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent


def _chapter(title: str, heading: str, rtl: bool, vertical: bool = False) -> str:
    direction = ' dir="rtl" lang="ar"' if rtl else ""
    html_style = ' style="writing-mode:vertical-rl"' if vertical else ""
    paras = "\n".join(f"<p>第{i:02d}段：独立验证用的分页测试段落，内容足够长以便在默认视口下产生多列分页。</p>"
                      for i in range(1, 41))
    return ('<?xml version="1.0" encoding="UTF-8"?>\n'
            f'<html xmlns="http://www.w3.org/1999/xhtml"{direction}{html_style}><head>'
            f'<title>{title}</title>'
            '<style>p{margin:0 0 0.6em 0;line-height:1.6}</style></head>'
            f'<body><h1>{heading}</h1>{paras}</body></html>')


def build(fid: str, title: str, rtl: bool, vertical: bool = False) -> bytes:
    uid = f"urn:uuid:00000000-0000-4000-8000-{abs(hash(fid)) % 10**12:012d}"
    container = ('<?xml version="1.0" encoding="UTF-8"?>\n'
                 '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
                 '<rootfiles><rootfile full-path="OEBPS/content.opf" '
                 'media-type="application/oebps-package+xml"/></rootfiles></container>')
    opf = ('<?xml version="1.0" encoding="UTF-8"?>\n'
           '<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">'
           f'<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{title}</dc:title>'
           f'<dc:identifier id="uid">{uid}</dc:identifier><dc:language>zh</dc:language></metadata>'
           '<manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>'
           '<item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/></manifest>'
           '<spine toc="ncx"><itemref idref="c1"/></spine></package>')
    ncx = ('<?xml version="1.0" encoding="UTF-8"?>\n'
           '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">'
           f'<head><meta name="dtb:uid" content="{uid}"/></head><docTitle><text>{title}</text></docTitle>'
           f'<navMap><navPoint id="n1" playOrder="1"><navLabel><text>第一章</text></navLabel>'
           '<content src="chapter1.xhtml"/></navPoint></navMap></ncx>')
    chapter = _chapter(title, "第一章", rtl, vertical)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z:
        z.writestr("mimetype", "application/epub+zip")
        z.writestr("META-INF/container.xml", container)
        z.writestr("OEBPS/content.opf", opf)
        z.writestr("OEBPS/toc.ncx", ncx)
        z.writestr("OEBPS/chapter1.xhtml", chapter)
    return buf.getvalue()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(HERE / "fixtures"))
    args = ap.parse_args()
    out = Path(args.out)
    for fid, title, rtl, vertical in [("v3-multi", "分页矩阵测试（LTR）", False, False),
                                      ("v3-rtl", "اختبار الاتجاه", True, False),
                                      ("v3-vertical", "分页矩阵测试（竖排）", False, True)]:
        data = build(fid, title, rtl, vertical)
        (out / f"{fid}.epub").write_bytes(data)
        print(f"{fid}.epub {len(data)} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
