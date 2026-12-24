# -*- coding: utf-8 -*-
"""Maya Scene Viewer を、ほかの Python から操作する（docs/api.md）。

このファイル 1 つだけをコピーして使えます（標準ライブラリだけ。Python 3.8 以降。Maya の Python でも、普通の Python でも）。

    import ma_viewer_client as mvc
    v = mvc.connect()                       # 動いているビューア（最後に前面に出したもの）につなぐ
    v = mvc.launch(r"C:/tools/MayaSceneViewer.exe")          # 起動してつなぐ

    v.scene.open(path=r"C:/work/shot.ma")   # 読み込みが終わるまで待つ
    v.state.set(frame=24, camera={"mode": "fit", "direction": "front"})
    v.image.capture(path=r"C:/work/front.png", width=1920, height=1080)
    v.nodes.find(name="*wrist*", type="joint")["nodes"]

操作の名前と引数は v.app.methods() か docs/api.md。失敗すると ViewerError（kind で種類が分かる）。
ビューアの側で［設定］→［外部からの操作を許可］をオンにしておく（launch で起動したときは不要）。
"""
from __future__ import annotations

import http.client
import itertools
import json
import os
import subprocess
import sys
import time
import uuid

__all__ = ["connect", "instances", "launch", "Viewer", "ViewerError", "NotRunning"]


class ViewerError(Exception):
    """ビューアが断った・失敗した。kind は種類（node_not_found など）、data は手がかり（candidates など）"""

    def __init__(self, error):
        super().__init__(error.get("message", "失敗しました"))
        self.data = error.get("data") or {}
        self.kind = self.data.get("kind", "")


class NotRunning(ViewerError):
    """つなげるビューアがない"""

    def __init__(self, message):
        super().__init__({"message": message, "data": {"kind": "not_running"}})


def api_dir():
    """接続ファイルの置き場所（ma_viewer/api/discovery.py と同じ決まり）"""
    d = os.environ.get("MA_VIEWER_API_DIR")
    if d:
        return d
    if sys.platform == "win32" and os.environ.get("LOCALAPPDATA"):
        return os.path.join(os.environ["LOCALAPPDATA"], "MayaSceneViewer", "api")
    return os.path.join(os.path.expanduser("~"), ".cache", "MayaSceneViewer", "api")


def instances():
    """動いているビューアの一覧（最後に前面に出したものから）。それぞれ pid・version・host・title など"""
    out = []
    try:
        names = os.listdir(api_dir())
    except OSError:
        return out
    for name in names:
        if name.endswith(".json"):
            try:
                with open(os.path.join(api_dir(), name), encoding="utf-8") as f:
                    info = json.load(f)
                Viewer(info).call("app.info")
            except (OSError, ValueError, KeyError, ViewerError):
                continue                          # 書きかけ・落ちたビューアのもの
            out.append(info)
    return sorted(out, key=lambda i: -float(i.get("active") or 0))


def connect(pid=None):
    """動いているビューアにつなぐ。pid を省くと、最後に前面に出したもの"""
    found = [i for i in instances() if pid is None or i["pid"] == pid]
    if not found:
        raise NotRunning("つなげるビューアがありません。ビューアを起動して、［設定］→［外部からの操作を許可］をオンにしてください。")
    return Viewer(found[0])


def launch(command, path=None, timeout=60.0):
    """ビューアを起動してつなぐ。command: exe のパスか、コマンドの一覧（[python, "-m", "ma_viewer"] など）。
    path: 開くファイル（読み込みが終わるまで待つ）"""
    mark = uuid.uuid4().hex                       # 起動したビューアを、接続ファイルから見つけるための合図
    args = [command] if isinstance(command, str) else list(command)
    proc = subprocess.Popen(args + ["--api", "--api-id", mark], stdin=subprocess.DEVNULL, close_fds=True)
    end = time.time() + timeout
    while time.time() < end:
        for info in instances():
            if info.get("launch") == mark:
                v = Viewer(info)
                if path:
                    v.scene.open(path=path)
                return v
        if proc.poll() not in (None, 0):
            raise NotRunning("ビューアを起動できませんでした（終了コード %s）。" % proc.returncode)
        time.sleep(0.2)
    raise NotRunning("%d 秒待ちましたが、ビューアが起動しませんでした。" % timeout)


class _Group(object):
    def __init__(self, viewer, name):
        self._viewer = viewer
        self._name = name

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)
        return lambda **params: self._viewer.call("%s.%s" % (self._name, name), **params)


class Viewer(object):
    """つないだビューア。v.scene.open(path=…) は v.call("scene.open", path=…) と同じ"""
    client = ""                                   # 相手の種類（ビューアの画面に出す）

    def __init__(self, info):
        self.info = info
        self._ids = itertools.count(1)

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)
        return _Group(self, name)

    def __repr__(self):
        return "<Viewer pid=%s %s>" % (self.info.get("pid"), self.info.get("title") or "")

    def call(self, method, **params):
        """操作を 1 つ実行して、結果（dict）を返す"""
        if params.get("path"):
            params["path"] = os.path.abspath(params["path"])     # ビューアとは、いまのフォルダが違う
        body = json.dumps({"jsonrpc": "2.0", "id": next(self._ids), "method": method, "params": params}).encode("utf-8")
        conn = http.client.HTTPConnection("127.0.0.1", int(self.info["port"]), timeout=float(params.get("timeout") or 600) + 30)
        try:
            conn.request("POST", "/rpc", body, {"Content-Type": "application/json", "X-Viewer-Client": self.client,
                                                "Authorization": "Bearer " + self.info["token"]})
            answer = json.loads(conn.getresponse().read().decode("utf-8"))
        except (OSError, ValueError, http.client.HTTPException) as exc:
            raise NotRunning("ビューアにつながりません（終了したか、外部からの操作の許可がオフになりました）: %s" % exc)
        finally:
            conn.close()
        if "error" in answer:
            raise ViewerError(answer["error"])
        return answer["result"]
