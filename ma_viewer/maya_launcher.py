# -*- coding: utf-8 -*-
"""Maya からビューアを開く。

    import ma_viewer.maya_launcher as mv
    mv.show()              # 現在のシーンを表示
    mv.show("selection")   # 選択したノード以下だけを表示
    mv.show(None)          # 空のウィンドウを開く（.ma を開く用途）
    mv.show(r"C:/path/scene.ma")
    mv.show(api=True)      # 外部（AI アプリなど）からの操作を受け付ける（省略時は［設定］→［外部からの操作を許可］のとおり）
    v = mv.api()           # 開いているビューアを、同じ Maya のスクリプトから操作する（docs/api.md）
    mv.export(r"C:/path/out.msv")   # ウィンドウを開かずに、現在のシーンをパッケージ（.msv）に書き出す
    mv.reload_and_show()   # 開発用: モジュールを読み直してから開く
"""
from __future__ import annotations

import os
import sys

_WINDOW = None


def maya_main_window():
    from maya import OpenMayaUI as omui
    from .qt_compat import QtWidgets, wrapInstance
    ptr = omui.MQtUtil.mainWindow()
    return wrapInstance(int(ptr), QtWidgets.QWidget) if ptr is not None else None


def show(load="scene", api=None):
    """ビューアを開く（既に開いていれば作り直す）。api: 外部からの操作を受け付けるか（None なら前回の設定）"""
    global _WINDOW
    from .qt_compat import QtCore, require_webengine
    require_webengine()
    from .viewer import ViewerWindow

    close()
    win = ViewerWindow(parent=maya_main_window(), host="maya")
    win.show()
    win.raise_()
    win.activateWindow()
    _WINDOW = win
    if api is None:
        win.start_api_from_settings()
    elif api:
        win.set_api_enabled(True)
    if load in ("scene", "selection"):
        QtCore.QTimer.singleShot(0, lambda: win.load_from_maya(load == "selection"))
    elif load and os.path.isfile(str(load)):
        win.open_file(str(load))
    return win


class _Group:
    def __init__(self, api, name):
        self._api = api
        self._name = name

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)
        return lambda **params: self._api.call("%s.%s" % (self._name, name), **params)


class Api:
    """開いているビューアを、同じプロセス（Maya の中）のスクリプトから操作する。ma_viewer_client と同じ書き方で使える。
    通信をしないので、［外部からの操作を許可］はオフのままでよい。失敗すると ApiError（kind・message・data）"""

    def __init__(self, window):
        self._window = window

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)
        return _Group(self, name)

    def call(self, method, **params):
        """操作を 1 つ実行して、終わるまで待つ。戻り値は結果（dict）"""
        from .api.methods import ApiError
        from .qt_compat import QtCore, isValid
        if not isValid(self._window):
            raise ApiError("closed", "ビューアを閉じました。mv.show() で開き直して、mv.api() を取り直してください。")
        if QtCore.QThread.currentThread() is not self._window.thread():
            raise RuntimeError("mv.api() は Maya のメインスレッドで使ってください（別スレッドからは maya.utils.executeInMainThreadWithResult か ma_viewer_client）")
        answer = self._window.api_dispatcher().call_local(method, params)
        if "error" in answer:
            data = dict(answer["error"]["data"])
            raise ApiError(data.pop("kind"), answer["error"]["message"], **data)
        return answer["result"]


def api():
    """開いているビューアを操作するもの（Api）。mv.show() で開いてから使う"""
    from .qt_compat import isValid
    if _WINDOW is None or not isValid(_WINDOW):
        raise RuntimeError("ビューアを開いていません。先に mv.show() を実行してください。")
    return Api(_WINDOW)


def export(path, selection=False, animation=True, textures=None, max_size=None, quality=None):
    """ウィンドウを開かずに、現在のシーン（selection なら選択したノード以下）をパッケージ（.msv）に書き出す。
    読み込みはビューアで開いたときと同じ（maya_scene）。textures・max_size・quality は package.write_package と同じ
    （省略時は既定値）。戻り値は write_package と同じ（path・size・textures・converted・warnings）"""
    from . import maya_scene, package
    if not str(path).lower().endswith(package.EXT):
        raise ValueError("書き出し先は %s のファイルにしてください: %s" % (package.EXT, path))
    scene, load_animation = maya_scene.load_staged(maya_scene.collect(selection))
    anim = load_animation() if animation else None
    if anim is not None:
        scene["animation"] = anim
    opts = {k: v for k, v in (("textures", textures), ("max_size", max_size), ("quality", quality)) if v is not None}
    return package.write_package(scene, str(path), view=None, **opts)


def close():
    global _WINDOW
    if _WINDOW is not None:
        from .qt_compat import isValid
        try:
            if isValid(_WINDOW):
                _WINDOW.close()
        except RuntimeError:
            pass
    _WINDOW = None


def reload_and_show(load="scene"):
    """開発用: ma_viewer パッケージを読み直してから開く。"""
    close()
    for name in [n for n in sys.modules if n == "ma_viewer" or n.startswith("ma_viewer.")]:
        del sys.modules[name]
    import ma_viewer.maya_launcher as fresh
    return fresh.show(load)
