# -*- coding: utf-8 -*-
"""API の操作の表と、引数の検査。

引数の名前と型はここで確かめ、中身（ノードがあるか・設定の値が使えるかなど）は実行する側（dispatcher.py・
web_src/src/api.js）で確かめる。app.methods はこの表をそのまま返す。
"""
from __future__ import annotations

import math
from typing import Any, Dict, NamedTuple, Optional

API_VERSION = 1


class ApiError(Exception):
    """API の誤り。kind は種類（プログラム・AI が見分ける）、message は人が読む文、data は手がかり（候補など）"""

    def __init__(self, kind: str, message: str, **data):
        super().__init__(message)
        self.kind = kind
        self.message = message
        self.data = data

    def to_json(self) -> dict:
        codes = {"unknown_method": -32601, "invalid_params": -32602, "internal": -32603}
        return {"code": codes.get(self.kind, -32000), "message": self.message, "data": dict(self.data, kind=self.kind)}


class Param(NamedTuple):
    type: str                  # str・number・int・bool・object・list・any。「|」で並べる
    doc: str
    required: bool = False


class Method(NamedTuple):
    doc: str
    params: Dict[str, Param]
    side: str = "js"           # js: ビューアの画面側（api.js）で実行する・py: dispatcher.py で実行する
    changes: bool = False      # 画面・表示の状態・ファイルを変える（利用者が［止める］を押したら受け付けない）
    needs_scene: bool = True   # 開いているシーンが要る（読み込み中は loading にする）


P = Param
_NODES = P("list|str", "ノード（パスか、1 つに決まる名前）の一覧")
_TAKE = P("int", "このテイクで調べる（番号。-1 はシーンのアニメーション。省略時はいまのテイク。画面は変えない）")
_OVERWRITE = P("bool", "同じ名前のファイルを上書きしてよいか（既定 false）")
_WAIT = P("str", "どこまで待つか: animation（既定。アニメーションまで）・scene（形まで）・none（待たない）")
_TIMEOUT = P("number", "待つ秒数の上限（既定 600）")
_STATE = "表示の状態（state.get と同じ形。渡した項目だけ変える）"

METHODS: Dict[str, Method] = {
    "app.info": Method("ビューアの版・開いているシーン・読み込みの状態", {}, "py", needs_scene=False),
    "app.methods": Method("使える操作と引数の一覧", {}, "py", needs_scene=False),
    "scene.open": Method("ファイル（.ma・.msv・.json）を開く", {
        "path": P("str", "ファイルのパス", True),
        "wait": _WAIT,
        "timeout": _TIMEOUT,
    }, "py", True, False),
    "scene.open_maya": Method("Maya で開いているシーンを読み込む（Maya の中のビューアだけ）", {
        "selection": P("bool", "Maya で選択しているノード以下だけ（既定 false）"),
        "wait": _WAIT,
        "timeout": _TIMEOUT,
    }, "py", True, False),
    "scene.export": Method("いまのシーンをパッケージ（.msv）に書き出す（テイクの一覧も入る）", {
        "path": P("str", "書き出し先（.msv）", True),
        "textures": P("str", "テクスチャ: albedo・all・none（省略時は、ビューアの書き出しの設定）"),
        "max_size": P("int", "テクスチャの長い辺の上限（省略時は、ビューアの書き出しの設定）"),
        "quality": P("int", "テクスチャの品質 1〜100（省略時は、ビューアの書き出しの設定）"),
        "view": P("bool", "いまの表示の状態も入れる（省略時は、ビューアの書き出しの設定）"),
        "overwrite": _OVERWRITE,
    }, "py", True),
    "scene.close": Method("開いているシーンを閉じる", {}, "py", True, False),
    "scene.info": Method("シーンの概要（数・範囲・カメラ・警告）", {
        "warnings": P("bool", "警告の文章も返す（既定 false。数だけ）"),
    }),
    "nodes.find": Method("ノードを探す", {
        "name": P("str", "名前。* は任意の文字。| を含めるとパスで探す"),
        "type": P("str", "種類: joint・transform・mesh・curve・camera・locator など"),
        "role": P("str", "コントローラーの役割: ik・pole・spline・constraint・aim・switch・driven・locator・other・any"),
        "under": P("str", "このノードの下だけを探す"),
        "animated": P("bool", "キーのあるノードだけ"),
        "limit": P("int", "返す数（既定 50、最大 1000）"),
        "offset": P("int", "何件目から返すか（既定 0）"),
    }),
    "nodes.get": Method("ノードの情報（位置・値・キー・動かしているもの・スキンなど）", {
        "nodes": P("list|str", "ノード（パスか、1 つに決まる名前）の一覧（最大 50）", True),
        "frame": P("number", "このフレームでの値（省略時は、いま表示しているフレーム。画面は変えない）"),
    }),
    "rig.trace": Method("ノードを動かしているもの（上流）・ノードが動かしているもの（下流）をたどる", {
        "node": P("str", "ノード（計算ノードの名前でもよい）", True),
        "attr": P("str", "この属性からたどる（例 rx。省略時はすべて）"),
        "direction": P("str", "up（既定。上流）・down（下流）"),
        "depth": P("int", "たどる段数（既定 4、最大 20）"),
        "limit": P("int", "返すノードの数の上限（既定 60、最大 500）"),
    }),
    "rig.sample": Method("動きを測る: フレームごとの位置・距離・角度・速さなどと、条件に合う区間（画面は変えない）", {
        "measures": P("list", "測るもの [{id, type, …}]。type は position・distance・angle・speed・channel・lowest", True),
        "frames": P("object|list", "{start, end, step} か、フレームの配列（省略時は再生範囲）"),
        "where": P("list", "条件 [{measure: id, above, below}]。すべてに合うフレームの区間を intervals に返す"),
        "min_frames": P("int", "区間として数える、続いたフレームの数（既定 1）"),
        "gap": P("int", "この数までの途切れはつなげて 1 つの区間にする（既定 0）"),
        "values": P("bool", "フレームごとの値も返す（既定 true。false なら、まとめと区間だけ）"),
        "take": _TAKE,
    }),
    "anim.keys": Method("ノードを動かすキー（フレーム・値・接線の種類）", {
        "nodes": P("list|str", "ノード（パスか、1 つに決まる名前）の一覧（最大 100）", True),
        "attrs": P("list", "属性（tx・ry など。t・r・s なら 3 成分）"),
        "range": P("list", "この範囲のキーだけ [開始, 終了]"),
        "take": _TAKE,
    }),
    "skin.weights": Method("スキンのウェイト。何も付けなければインフルエンスごとのまとめ", {
        "mesh": P("str", "メッシュ（メッシュか transform の名前）", True),
        "vertices": P("list", "この頂点のウェイトを返す（番号の配列、最大 1000）"),
        "joint": P("str", "このジョイントのウェイトが付いた頂点を、大きい順に返す"),
        "mirror": P("bool", "左右（バインド時の X の正負）で対になる頂点を比べ、差の大きい順に返す"),
        "tolerance": P("number", "mirror で、差があるとみなす大きさ（既定 0.01）"),
        "limit": P("int", "返す数（既定 50、最大 1000）"),
    }),
    "marks.set": Method("画面に印を付け、クリックでその場所へ移る一覧を出す（前の印は消える。印はファイルに保存しない）", {
        "items": P("list", "印 [{type, label, note, color, frame, …}]。type は point・text・line・path・vertices", True),
        "title": P("str", "一覧の見出し"),
        "add": P("bool", "前の印を残して足す"),
    }, "js", True),
    "marks.clear": Method("印を消す", {}, "js", True),
    "state.get": Method("いまの表示の状態（設定・カメラ・フレーム・表示・ポーズ・選択）", {}),
    "state.set": Method("表示の状態を変える。誤りがあれば何も変えない", {
        "settings": P("object", "表示の設定"),
        "takes": P("object", "{active: テイクの番号（-1 はシーンのアニメーション）}"),
        "range": P("list", "再生範囲 [開始, 終了]"),
        "frame": P("number", "フレーム"),
        "sequence": P("object", "カメラシーケンサ {follow, frame}"),
        "visibility": P("object", "表示・非表示 {hidden, shown, reset, meshes}"),
        "poses": P("list", "動かした分 [{path, t, r, s}] か [{path, reset: true}]"),
        "selection": P("list", "選択（最後がリード）"),
        "camera": P("object", "カメラ {mode: free・scene・fit, …}"),
        "playing": P("bool", "再生するか"),
        "version": P("int", "state.get の返事をそのまま渡せるように受け取る"),
    }, "js", True),
    "view.frame": Method("ノード（省略時は全体）が画面に収まるように視点を動かす", {
        "nodes": _NODES,
        "direction": P("str|list", "見る向き: front・back・left・right・top・bottom・perspective か [x, y, z]（省略時はいまの向き）"),
        "margin": P("number", "余白の倍率（既定 1.05）"),
    }, "js", True),
    "image.capture": Method("画像を撮る。state・views を渡すと、一時的にその見た目にして撮り、画面を元に戻す", {
        "width": P("int", "幅（1 枚分。既定 1024）"),
        "height": P("int", "高さ（1 枚分。既定 768）"),
        "background": P("str", "背景の色（#rrggbb）か transparent"),
        "format": P("str", "png（既定）・jpeg"),
        "quality": P("number", "jpeg の品質（0〜1。既定 0.9）"),
        "state": P("object", _STATE),
        "views": P("list", "[{label, state}] を並べた 1 枚にする（最大 16）"),
        "columns": P("int", "views を並べる列の数"),
        "path": P("str", "このファイルに保存する（省略時は返事に入れる）"),
        "overwrite": _OVERWRITE,
    }),
    "events.wait": Method("出来事（読み込み・選択・フレーム・テイクなど）を待つ", {
        "after": P("int", "この番号より後の出来事（省略時はいまから）"),
        "timeout": P("number", "待つ秒数の上限（既定 30、最大 300）"),
    }, "py", needs_scene=False),
    "takes.list": Method("テイクの一覧（番号・名前・範囲・当てる先）", {}),
    "takes.add": Method("ファイルのテイクを一覧に足す（.msva。.ma・.msv・.json なら、そのアニメーションを取り出す）", {
        "path": P("str", "ファイルのパス", True),
        "timeout": _TIMEOUT,
    }, "py", True),
    "takes.create": Method("キーを直した案を、新しいテイクとして作る。元のシーンとテイクは変えない。誤りがあれば何も作らない", {
        "edits": P("list", "直し方 [{op, node, …}] を順に行う。op は set・offset・scale・hold・smooth・shift・delete・pin", True),
        "base": P("int", "元にするテイクの番号（-1 はシーンのアニメーション。省略時はいまのテイク）"),
        "name": P("str", "テイクの名前（省略時は「元の名前 案」）"),
        "range": P("list", "再生範囲 [開始, 終了]（省略時は元と同じ）"),
        "show": P("bool", "作ったテイクに切り替えて見せる（既定 false）"),
        "replace": P("int", "takes.create で前に作ったテイク（番号）を、新しい案に置き換える"),
    }, "js", True),
    "takes.remove": Method("テイクを一覧から消す（ファイルは消さない）", {
        "takes": P("list|int", "テイクの番号", True),
    }, "js", True),
    "takes.export": Method("テイクを .msva に書き出す", {
        "path": P("str", "書き出し先（.msva）", True),
        "takes": P("list|int", "テイクの番号（-1 はシーンのアニメーション。省略時は一覧のすべて）"),
        "overwrite": _OVERWRITE,
    }, "js", True),
    "history.undo": Method("元に戻す（利用者の Ctrl+Z と同じ。ポーズ確認など）", {}, "js", True),
    "history.redo": Method("やり直す", {}, "js", True),
    "session.restore": Method("外部からの操作を始める前の表示に戻す", {}, "js", True),
}

COMMON = {"expect_scene": P("int", "シーンの番号。いまのシーンと違えば実行しない")}

_CHECK = {
    "str": lambda v: isinstance(v, str),
    "bool": lambda v: isinstance(v, bool),
    "int": lambda v: isinstance(v, int) and not isinstance(v, bool),
    "number": lambda v: isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v),
    "object": lambda v: isinstance(v, dict),
    "list": lambda v: isinstance(v, list),
    "any": lambda v: True,
}
_TYPE_JA = {"str": "文字列", "bool": "true / false", "int": "整数", "number": "数", "object": "オブジェクト", "list": "配列"}


def validate(method: str, params: Optional[Any]) -> dict:
    """操作の名前と、引数の名前・型を確かめる。戻り値: 引数（なければ空の dict）"""
    m = METHODS.get(method)
    if m is None:
        near = sorted(k for k in METHODS if k.split(".")[0] == str(method).split(".")[0]) or sorted(METHODS)
        raise ApiError("unknown_method", "操作 %s はありません。" % method, candidates=near)
    if params is None:
        params = {}
    if not isinstance(params, dict):
        raise ApiError("invalid_params", "params は名前付きの引数（オブジェクト）で渡してください。")
    known = dict(COMMON, **m.params)
    for k, v in params.items():
        if k not in known:
            raise ApiError("invalid_params", "%s に引数 %s はありません。" % (method, k), param=k, allowed=sorted(known))
        if v is None and not known[k].required:
            continue
        types = known[k].type.split("|")
        if not any(_CHECK[t](v) for t in types):
            raise ApiError("invalid_params", "%s の %s は%sで渡してください。"
                           % (method, k, "か".join(_TYPE_JA.get(t, t) for t in types)), param=k)
    for k, p in m.params.items():
        if p.required and params.get(k) is None:
            raise ApiError("invalid_params", "%s には %s が必要です（%s）。" % (method, k, p.doc), param=k)
    return {k: v for k, v in params.items() if v is not None}


def describe() -> list:
    """操作の表（app.methods の返事）"""
    return [{"name": name, "doc": m.doc, "changes": m.changes,
             "params": {k: {"type": p.type, "doc": p.doc, "required": p.required} for k, p in m.params.items()}}
            for name, m in METHODS.items()]
