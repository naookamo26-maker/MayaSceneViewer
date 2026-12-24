# -*- coding: utf-8 -*-
"""操作方法（ヘルプ → 操作方法、F1）のウィンドウ。

左に項目の一覧と検索欄、右にその項目の操作を表で出す。キーはキーキャップの形、ツールバーのボタンは
ビューアと同じアイコン（web/index.html の SVG）で示す。内容は web/help.json（ブラウザ版と共通）、HTML にするのは
section_html()（Qt なしでも使える。テスト用）。
"""
from __future__ import annotations

import html
import json
import os
import re
from typing import Dict, List, Optional, Sequence, Tuple

from .resources import web_dir

# 1 行 = (操作, 説明)。操作はキー・マウスの操作の並び（"@ボタンの id" はツールバーのアイコン、"［…］" はメニュー・ボタンの名前）
Row = Tuple[Sequence[str], str]
# 項目 = (名前, 一言の説明, 行, 補足（箇条書き）)
Section = Tuple[str, str, List[Row], List[str]]


def _load_sections() -> List[Section]:
    """web/help.json（ブラウザ版の操作方法と共通）から、Qt 版で使う項目と行を読む（host が "browser" のものは除く）"""
    path = os.path.join(web_dir(), "help.json")
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    return [(s["name"], s["lead"], [(tuple(r["ops"]), r["text"]) for r in s["rows"] if r.get("host", "qt") == "qt"], s["notes"])
            for s in data if s.get("host", "qt") == "qt"]


SECTIONS: List[Section] = _load_sections()


def section_names() -> List[str]:
    return [s[0] for s in SECTIONS]


def _matches(text: str, words: List[str]) -> bool:
    t = text.lower()
    return all(w in t for w in words)


def search(query: str) -> List[Tuple[Section, List[Row], List[str]]]:
    """検索語（空白区切り。すべて含むもの）に合う行と補足を、項目ごとに返す"""
    words = [w.lower() for w in query.split() if w]
    out = []
    for sec in SECTIONS:
        name, lead, rows, notes = sec
        if words and _matches(name + " " + lead, words):
            out.append((sec, rows, notes))
            continue
        hit_rows = [r for r in rows if _matches(" ".join(r[0]) + " " + r[1], words)]
        hit_notes = [n for n in notes if _matches(n, words)]
        if hit_rows or hit_notes:
            out.append((sec, hit_rows, hit_notes))
    return out


def _colors(dark: bool) -> Dict[str, str]:
    if dark:
        return {"key_bg": "#3b4048", "key_fg": "#f1f3f4", "muted": "#a7adb5", "rule": "#454b54", "head": "#e8eaed",
                "accent": "#8ab4f8"}
    return {"key_bg": "#e8eaed", "key_fg": "#202124", "muted": "#5f6368", "rule": "#dadce0", "head": "#202124",
            "accent": "#1a73e8"}


def _op_html(op: str, c: Dict[str, str], icons: Dict[str, bool]) -> str:
    if op.startswith("@"):
        if icons.get(op[1:]):
            return '<img src="icon:%s" width="22" height="22">' % html.escape(op[1:])
        return ""
    if op.startswith("［"):
        return '<span style="color:%s;">%s</span>' % (c["accent"], html.escape(op))
    return ('<span style="background-color:%s; color:%s; font-family:Consolas,Menlo,monospace;">&nbsp;%s&nbsp;</span>'
            % (c["key_bg"], c["key_fg"], html.escape(op)))


def _rows_html(rows: List[Row], c: Dict[str, str], icons: Dict[str, bool]) -> str:
    if not rows:
        return ""
    out = ['<table width="100%" cellspacing="0" cellpadding="6" style="margin-top:4px;">']
    for k, (ops, text) in enumerate(rows):
        parts = [p for p in (_op_html(o, c, icons) for o in ops) if p]
        desc = html.escape(text)
        border = "" if k == len(rows) - 1 else "border-bottom:1px solid %s;" % c["rule"]
        out.append('<tr><td width="28%%" style="%s white-space:nowrap;">%s</td><td style="%s">%s</td></tr>'
                   % (border, "&nbsp;".join(parts), border, desc))
    out.append("</table>")
    return "".join(out)


def _notes_html(notes: List[str], c: Dict[str, str]) -> str:
    if not notes:
        return ""
    items = "".join('<li style="margin-bottom:4px;">%s</li>' % html.escape(n) for n in notes)
    return '<p style="color:%s; margin:12px 0 2px 0;">補足</p><ul style="margin-top:0;">%s</ul>' % (c["muted"], items)


def section_html(index: Optional[int] = None, query: str = "", dark: bool = False,
                 icons: Optional[Dict[str, bool]] = None) -> str:
    """項目 index（または検索語 query に合うもの）の HTML。icons は使えるアイコン（id → True）"""
    c = _colors(dark)
    icons = icons or {}
    if query.strip():
        found = search(query)
        if not found:
            return '<p style="color:%s;">「%s」に合う操作はありません。</p>' % (c["muted"], html.escape(query))
        blocks = []
        for (name, _lead, _rows, _notes), rows, notes in found:
            blocks.append('<h3 style="color:%s; margin:14px 0 2px 0;">%s</h3>%s%s'
                          % (c["head"], html.escape(name), _rows_html(rows, c, icons), _notes_html(notes, c)))
        return "".join(blocks)
    name, lead, rows, notes = SECTIONS[index or 0]
    return ('<h2 style="color:%s; margin:0;">%s</h2><p style="color:%s; margin:2px 0 8px 0;">%s</p>%s%s'
            % (c["head"], html.escape(name), c["muted"], html.escape(lead), _rows_html(rows, c, icons),
               _notes_html(notes, c)))


def used_icons() -> List[str]:
    """SECTIONS で使うツールバーのアイコンの id"""
    out = []
    for _n, _l, rows, _notes in SECTIONS:
        for ops, _t in rows:
            out += [o[1:] for o in ops if o.startswith("@") and o[1:] not in out]
    return out


def toolbar_svgs(index_html_path: str) -> Dict[str, str]:
    """web/index.html のボタン（id か data-tool・data-pick）のアイコンの SVG"""
    try:
        with open(index_html_path, encoding="utf-8") as f:
            text = f.read()
    except OSError:
        return {}
    out = {}
    for m in re.finditer(r'<button\b([^>]*)>\s*(<svg\b.*?</svg>)', text, re.S):
        attrs = m.group(1)
        key = re.search(r'\b(?:id|data-tool|data-pick)="([^"]+)"', attrs)
        if key and key.group(1) not in out:
            out[key.group(1)] = m.group(2)
    return out


def show_help(parent, index_html_path: Optional[str]):
    """操作方法のウィンドウを開く（同じ親から 2 回目以降は、前のウィンドウを前に出す）"""
    from .qt_compat import QtCore, QtGui, QtWidgets
    old = getattr(parent, "_help_dialog", None)
    if old is not None:
        try:
            old.show()
            old.raise_()
            old.activateWindow()
            return old
        except RuntimeError:
            pass
    dlg = QtWidgets.QDialog(parent)
    dlg.setWindowTitle("操作方法")
    dlg.resize(880, 640)
    pal = dlg.palette()
    dark = pal.color(QtGui.QPalette.ColorRole.Window).lightness() < 128
    text_color = pal.color(QtGui.QPalette.ColorRole.WindowText).name()

    search_box = QtWidgets.QLineEdit()
    search_box.setPlaceholderText("検索（例: 再生、ロック、F8）")
    search_box.setClearButtonEnabled(True)
    lst = QtWidgets.QListWidget()
    lst.addItems(section_names())
    lst.setFixedWidth(170)
    lst.setStyleSheet("QListWidget::item { padding: 6px 8px; }")
    view = QtWidgets.QTextBrowser()
    view.setOpenLinks(False)

    icons = {}
    svgs = toolbar_svgs(index_html_path) if index_html_path else {}
    try:
        from PySide6 import QtSvg
    except ImportError:  # pragma: no cover - QtSvg のない環境ではアイコンなし
        QtSvg = None
    if QtSvg is not None:
        doc = view.document()
        scale = 3
        for key in used_icons():
            svg = svgs.get(key)
            if not svg:
                continue
            r = QtSvg.QSvgRenderer(QtCore.QByteArray(svg.replace("currentColor", text_color).encode("utf-8")))
            if not r.isValid():
                continue
            img = QtGui.QImage(22 * scale, 22 * scale, QtGui.QImage.Format.Format_ARGB32_Premultiplied)
            img.fill(0)
            p = QtGui.QPainter(img)
            r.render(p, QtCore.QRectF(1 * scale, 1 * scale, 20 * scale, 20 * scale))
            p.end()                        # 大きく描いて、表示は width・height で縮める（高解像度の画面用。22 ピクセル）
            doc.addResource(QtGui.QTextDocument.ResourceType.ImageResource, QtCore.QUrl("icon:" + key), img)
            icons[key] = True

    def refresh():
        q = search_box.text()
        lst.setEnabled(not q.strip())
        view.setHtml(section_html(lst.currentRow(), q, dark, icons))

    lst.currentRowChanged.connect(lambda _r: refresh())
    search_box.textChanged.connect(lambda _t: refresh())
    left = QtWidgets.QVBoxLayout()
    left.addWidget(search_box)
    left.addWidget(lst, 1)
    body = QtWidgets.QHBoxLayout()
    body.addLayout(left)
    body.addWidget(view, 1)
    close = QtWidgets.QPushButton("閉じる")
    close.clicked.connect(dlg.close)
    row = QtWidgets.QHBoxLayout()
    row.addStretch(1)
    row.addWidget(close)
    lay = QtWidgets.QVBoxLayout(dlg)
    lay.addLayout(body, 1)
    lay.addLayout(row)
    lst.setCurrentRow(0)
    refresh()
    parent._help_dialog = dlg
    dlg.help_view = view                   # テスト用
    dlg.help_search = search_box
    dlg.help_list = lst
    dlg.show()
    return dlg

