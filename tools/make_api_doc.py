# -*- coding: utf-8 -*-
"""docs/api.md の「操作の一覧」を ma_viewer/api/methods.py の表から書き直す:  python tools/make_api_doc.py"""
from __future__ import annotations

import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from ma_viewer.api.methods import COMMON, METHODS  # noqa: E402

DOC = os.path.join(ROOT, "docs", "api.md")
BEGIN, END = "<!-- 操作の一覧: tools/make_api_doc.py が書く -->", "<!-- ここまで -->"
TYPES = {"str": "文字列", "bool": "true・false", "int": "整数", "number": "数", "object": "オブジェクト", "list": "配列", "any": "何でも"}


def table() -> str:
    def cell(text):
        return text.replace("|", "\\|")
    out = []
    for name, m in METHODS.items():
        out.append("### `%s`\n\n%s。%s" % (name, m.doc, "［止める］のあいだは使えません。" if m.changes else ""))
        if m.params:
            out.append("\n| 引数 | 型 | 説明 |\n|---|---|---|")
            for k, p in m.params.items():
                out.append("| `%s`%s | %s | %s |" % (k, "（必須）" if p.required else "", "・".join(TYPES[t] for t in p.type.split("|")), cell(p.doc)))
        out.append("")
    out.append("どの操作にも付けられる引数: " + "、".join("`%s`（%s）" % (k, p.doc) for k, p in COMMON.items()) + "。")
    return "\n".join(out)


def render(text: str) -> str:
    a, b = text.index(BEGIN) + len(BEGIN), text.index(END)
    return text[:a] + "\n\n" + table() + "\n\n" + text[b:]


if __name__ == "__main__":
    with open(DOC, encoding="utf-8") as f:
        now = f.read()
    with open(DOC, "w", encoding="utf-8", newline="\n") as f:
        f.write(render(now))
    print("書きました: docs/api.md（操作 %d 個）" % len(METHODS))
