# -*- coding: utf-8 -*-
"""接続ファイル: 動いているビューアのポートと合言葉を、同じ利用者のプログラムだけが読める場所に置く。

置き場所: 環境変数 MA_VIEWER_API_DIR、なければ Windows は %LOCALAPPDATA%/MayaSceneViewer/api（利用者のフォルダなので
ほかの利用者は読めない）、それ以外は ~/.cache/MayaSceneViewer/api（0700）。1 つのビューアにつき 1 つの .json（0600）。
ma_viewer_client.py と mcp/ の橋渡しも同じ場所を読む（決まりを変えるときは 3 か所をそろえる）。
"""
from __future__ import annotations

import json
import os
import sys
from typing import List, Optional


def api_dir() -> str:
    d = os.environ.get("MA_VIEWER_API_DIR")
    if d:
        return d
    if sys.platform == "win32" and os.environ.get("LOCALAPPDATA"):
        return os.path.join(os.environ["LOCALAPPDATA"], "MayaSceneViewer", "api")
    return os.path.join(os.path.expanduser("~"), ".cache", "MayaSceneViewer", "api")


def write(info: dict, name: Optional[str] = None) -> str:
    """接続ファイルを書く（書きかけを読まれないように、別名で書いてから置き換える）。戻り値: パス"""
    d = api_dir()
    os.makedirs(d, mode=0o700, exist_ok=True)
    if os.name == "posix":
        os.chmod(d, 0o700)
    path = os.path.join(d, name or "%d-%d.json" % (info["pid"], info["port"]))
    tmp = path + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(info, f, ensure_ascii=False)
    os.replace(tmp, path)
    return path


def remove(path: Optional[str]) -> None:
    if path:
        try:
            os.remove(path)
        except OSError:
            pass


def read_all() -> List[dict]:
    """接続ファイルの一覧（最後に前面に出したものから）。動いているかは確かめない"""
    out = []
    try:
        names = os.listdir(api_dir())
    except OSError:
        return out
    for name in names:
        if not name.endswith(".json"):
            continue
        path = os.path.join(api_dir(), name)
        try:
            with open(path, encoding="utf-8") as f:
                info = json.load(f)
        except (OSError, ValueError):
            continue
        if isinstance(info, dict) and isinstance(info.get("port"), int) and info.get("token"):
            out.append(dict(info, file=path))
    return sorted(out, key=lambda i: -float(i.get("active") or 0))


def remove_dead(alive) -> None:
    """落ちたビューアの接続ファイルを消す。alive(info): つながるか"""
    for info in read_all():
        if not alive(info):
            remove(info["file"])
