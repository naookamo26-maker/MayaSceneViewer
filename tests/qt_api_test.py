# -*- coding: utf-8 -*-
"""外部からの操作（API）の確認（Qt）。

  python tests/qt_api_test.py      （画面のない Linux では xvfb-run -a を付ける）

別スレッドから ma_viewer_client で操作し、実際のビューア（HTTP サーバー・受付・画面側）を通して確かめる。
"""
from __future__ import annotations

import base64
import http.client
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import traceback

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
TMP = tempfile.mkdtemp(prefix="msv_api_")
os.environ["MA_VIEWER_API_DIR"] = os.path.join(TMP, "api")
os.environ["MA_VIEWER_NO_CACHE"] = "1"

import ma_viewer_client as mvc  # noqa: E402

SAMPLE = lambda name: os.path.join(ROOT, "samples", name)  # noqa: E731
OK = {"v": True}


def check(cond, msg):
    print(("OK " if cond else "NG ") + msg, flush=True)
    if not cond:
        OK["v"] = False


def fails(kind, func, msg):
    try:
        r = func()
    except mvc.ViewerError as exc:
        check(exc.kind == kind, "%s（%s: %s）" % (msg, exc.kind, exc))
        return exc
    check(False, "%s（通ってしまった: %s）" % (msg, str(r)[:200]))
    return None


def png_size(data):
    return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")


def raw(info, body, **headers):
    conn = http.client.HTTPConnection("127.0.0.1", info["port"], timeout=10)
    h = {"Authorization": "Bearer " + info["token"], "Content-Type": "application/json"}
    h.update({k.replace("_", "-"): v for k, v in headers.items()})
    conn.request("POST", "/rpc", body, {k: v for k, v in h.items() if v is not None})
    r = conn.getresponse()
    return r.status, json.loads(r.read().decode("utf-8"))


def scenario(win, gui):
    """gui(func): 画面のスレッドで実行して、結果を返す"""
    v = mvc.connect()
    v.client = "ai"
    info = v.info

    # ---- 接続の守り
    ping = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "app.info"})
    check(raw(info, ping)[0] == 200, "合言葉があれば答える")
    check(raw(info, ping, Authorization="Bearer x")[0] == 401 and raw(info, ping, Authorization=None)[0] == 401, "合言葉が違う・ないと断る")
    check(raw(info, ping, Origin="http://example.com")[0] == 403, "Web ページ（Origin あり）は断る")
    check(raw(info, ping, Host="evil.example:80")[0] == 403, "Host が違うと断る")
    check(raw(info, '{"jsonrpc":"2.0","id":1,"method":"state.set","params":{"frame":NaN}}')[1]["error"]["data"]["kind"] == "parse", "NaN は受け付けない")
    if os.name == "posix":
        f = [os.path.join(os.environ["MA_VIEWER_API_DIR"], n) for n in os.listdir(os.environ["MA_VIEWER_API_DIR"])]
        check(len(f) == 1 and os.stat(f[0]).st_mode & 0o777 == 0o600 and os.stat(os.path.dirname(f[0])).st_mode & 0o777 == 0o700,
              "接続ファイルは自分だけが読める")

    # ---- シーンを開く
    fails("no_scene", lambda: v.scene.info(), "何も開いていなければ no_scene")
    fails("unknown_method", lambda: v.scene.nothing(), "ない操作")
    fails("invalid_params", lambda: v.scene.open(path=SAMPLE("ik_sample.ma"), foo=1), "ない引数")
    fails("file_not_found", lambda: v.scene.open(path=SAMPLE("nai.ma")), "ないファイル")
    gui(win.showMinimized)
    t = time.time()
    r = v.scene.open(path=SAMPLE("ik_sample.ma"))
    check(r["state"] == "ready" and r["animation"] and r["counts"]["joints"] > 0, "最小化したままでも、読み込みの終わりまで待てる（%.1f 秒）" % (time.time() - t))
    gui(win.showNormal)
    scene = r["scene"]
    last = v.app.info()["last_event"]

    broken = os.path.join(TMP, "broken.json")
    with open(broken, "w", encoding="utf-8") as f:
        f.write('{"schema": "x"}')
    e = fails("load_failed", lambda: v.scene.open(path=broken), "壊れたファイルは load_failed")
    check(e is not None and e.data.get("kept") is True and v.scene.info()["scene"] == scene, "前のシーンが残っていることが分かる")
    check(os.path.basename(gui(lambda: win.current_path)) == "ik_sample.ma" and "ik_sample" in gui(win.windowTitle), "開けなかったら、パス・タイトルは前のシーンのまま")
    # ビューアでの組み立てに失敗するもの（Python の検査は通る）
    bad = json.load(open(SAMPLE("anim_sample.json"), encoding="utf-8"))
    bad["meshes"][0]["indices"] = "????"
    bad["meshes"][0]["counts"] = None
    bad_path = os.path.join(TMP, "bad_mesh.json")
    json.dump(bad, open(bad_path, "w", encoding="utf-8"))
    e = fails("load_failed", lambda: v.scene.open(path=bad_path, timeout=20), "画面側で組み立てられないときも load_failed")
    if e is not None and not e.data["kept"]:
        fails("no_scene", lambda: v.scene.info(), "前のシーンが残っていなければ no_scene")
        scene = v.scene.open(path=SAMPLE("ik_sample.ma"))["scene"]
    kinds = [x["type"] for x in v.events.wait(after=last, timeout=1)["events"]]
    check("load.started" in kinds and "load.failed" in kinds, "読み込みの出来事が届く（%s）" % ",".join(kinds))

    # 続けて開くと、前の読み込みは superseded
    got = {}

    def first():
        try:
            got["a"] = mvc.connect().scene.open(path=SAMPLE("rig6_sample.ma"))
        except mvc.ViewerError as exc:
            got["a"] = exc
    th = threading.Thread(target=first)
    th.start()
    time.sleep(0.05)
    r = v.scene.open(path=SAMPLE("ik_sample.ma"))
    th.join(30)
    a = got.get("a")
    check(r["name"] == "ik_sample.ma" and (isinstance(a, dict) or a.kind == "superseded"), "続けて開いたら、最後のものが開く（前のものは %s）" % ("完了" if isinstance(a, dict) else a.kind))
    fails("scene_changed", lambda: v.state.get(expect_scene=scene), "シーンの番号が違えば実行しない")

    # ---- 探す・調べる・たどる
    found = v.nodes.find(type="joint", limit=3)
    check(found["total"] > 3 and len(found["nodes"]) == 3 and found["next_offset"] == 3, "種類で探して、続きを返す")
    ik = v.nodes.find(role="ik")["nodes"]
    check(len(ik) > 0 and all(n["role"] == "ik" for n in ik), "役割で探す（IK %d 個）" % len(ik))
    e = fails("node_not_found", lambda: v.nodes.get(nodes="q_jntt"), "ない名前")
    check(e is not None and "|q_jnt" in e.data["candidates"], "候補を返す")
    d = v.nodes.get(nodes=["q_jnt"])["nodes"][0]
    check(abs(d["local"]["t"][2] - 30) < 1e-4 and "world" in d, "値を返す（%s）" % d["local"])
    tr = v.rig.trace(node="q_jnt")
    check(any(n["type"] == "quatToEuler" for n in tr["nodes"]) and any("q_ctrl" in n["node"] for n in tr["nodes"]), "上流をたどって、元のコントローラーまで出る")
    down = v.rig.trace(node="q_ctrl", direction="down", depth=10)
    check(any(n["node"] == "|q_jnt" for n in down["nodes"]), "下流をたどる")

    # ---- 表示を変える
    before = v.state.get()
    img0 = v.image.capture(width=320, height=240)["data"]
    fails("invalid_params", lambda: v.state.set(settings={"shading": "smooth", "wire": "yes"}), "使えない値")
    fails("invalid_params", lambda: v.state.set(frame=5, settings={"nazo": 1}), "ない設定")
    fails("node_not_found", lambda: v.state.set(frame=5, selection=["nai"]), "1 つでも誤りがあれば")
    check(v.state.get() == before, "誤りがあったときは、何も変わっていない")

    img = v.image.capture(width=200, height=150, state={"frame": 5, "settings": {"joints": True, "xray": True},
                                                          "camera": {"mode": "fit", "direction": "front"}, "poses": [{"path": "q_ctrl", "r": [40, 0, 0]}]})
    check(png_size(base64.b64decode(img["data"])) == (200, 150), "指定した大きさの画像")
    check(v.state.get() == before and v.image.capture(width=320, height=240)["data"] == img0, "一時的な見た目で撮ったあと、状態も画像も元のまま")
    check(gui(lambda: win.a_undo.isEnabled()) is False, "画像を撮っても、元に戻す履歴は増えない")
    many = v.image.capture(width=160, height=120, views=[{"label": x, "state": {"camera": {"mode": "fit", "direction": x}}} for x in ("front", "left", "top")])
    check((many["width"], many["height"]) == (320, 240), "並べた 1 枚にする")
    path = os.path.join(TMP, "out.png")
    r = v.image.capture(width=64, height=64, path=path)
    check(os.path.getsize(path) == r["bytes"] and "data" not in r, "ファイルに保存する")
    fails("file_exists", lambda: v.image.capture(width=64, height=64, path=path), "同じ名前のファイルは、上書きしない")
    check(v.image.capture(width=64, height=64, path=path, overwrite=True)["bytes"] > 0, "overwrite なら上書きする")

    last = v.app.info()["last_event"]
    r = v.state.set(frame=7, selection=["q_jnt"], settings={"joints": True}, poses=[{"path": "q_ctrl", "r": [0, 20, 0]}],
                    camera={"mode": "fit", "nodes": ["q_jnt"], "direction": "right"})
    st = r["state"]
    check(st["frame"] == 7 and st["selection"] == ["|q_jnt"] and st["settings"]["joints"] and len(st["poses"]) == 1 and st["poses"][0]["path"] == "|q_ctrl", "まとめて変える")
    time.sleep(0.5)
    ev = v.events.wait(after=last, timeout=5)["events"]
    check({"selection", "frame"} <= {x["type"] for x in ev}, "選択・フレームの出来事（%s）" % ",".join(x["type"] for x in ev))
    check(gui(lambda: win.viewer.bridge.loadSetting("ui") or "{}").find('"joints"') < 0, "外から変えた設定は、次の起動に覚えない")
    panel = js(gui, win, "(()=>{const e=document.getElementById('api-panel');return JSON.stringify({hidden:e.hidden,text:e.textContent})})()")
    check(panel["hidden"] is False and "AI" in panel["text"] and "前に戻す" in panel["text"], "画面に、AI が操作していることが出る")
    js(gui, win, "document.querySelector('#api-panel [data-act=restore]').click()")
    check(v.state.get() == before, "［AI の操作の前に戻す］で元に戻る")

    # ---- 待っているあいだも、ほかの操作ができる
    time.sleep(0.5)                              # 戻したときのフレームの出来事が届くまで
    box = {}
    th = threading.Thread(target=lambda: box.update(r=mvc.connect().events.wait(timeout=20)))
    th.start()
    time.sleep(0.3)
    t = time.time()
    v.nodes.find(name="q_*")
    quick = time.time() - t < 5
    js(gui, win, "(window.mayaViewer.debug.app.select(0,{notify:true}), true)")
    th.join(10)
    check(quick and box.get("r", {}).get("events", [{}])[0].get("type") == "selection", "events.wait の間も操作でき、利用者の選択が届く")

    # ---- 止める
    js(gui, win, "document.querySelector('#api-panel [data-act=stop]').click()")
    time.sleep(0.3)
    fails("stopped", lambda: v.state.set(frame=3), "［止める］のあとは、変える操作を断る")
    check(v.nodes.find(name="q_*")["total"] > 0 and v.app.info()["stopped"], "止めていても、読むことはできる")
    js(gui, win, "document.querySelector('#api-panel [data-act=stop]').click()")
    time.sleep(0.3)
    check(v.state.set(frame=3)["state"]["frame"] == 3, "［再開する］で、また操作できる")

    check(v.scene.close()["closed"] and v.app.info()["load"]["state"] == "none", "シーンを閉じる")
    gui(lambda: win.set_api_enabled(False))
    check(not os.listdir(os.environ["MA_VIEWER_API_DIR"]), "許可をやめると、接続ファイルを消す")
    fails("not_running", mvc.connect, "許可をやめると、つながらない")


def js(gui, win, code):
    box = {}
    done = threading.Event()
    gui(lambda: win.viewer.run_js(code, lambda r: (box.update(r=r), done.set())))
    done.wait(10)
    r = box.get("r")
    return json.loads(r) if isinstance(r, str) and r[:1] == "{" else r


def main() -> int:
    from ma_viewer.qt_compat import QtCore, QtWidgets, Signal
    QtCore.QCoreApplication.setAttribute(QtCore.Qt.ApplicationAttribute.AA_ShareOpenGLContexts, True)
    app = QtWidgets.QApplication.instance() or QtWidgets.QApplication(sys.argv[:1])
    from ma_viewer.viewer import ViewerWindow
    win = ViewerWindow(host="standalone")
    win.a_anim.setChecked(True)
    win.show()

    class Runner(QtCore.QObject):
        call = Signal(object)

        def __init__(self):
            super().__init__()
            self.call.connect(lambda f: f(), QtCore.Qt.ConnectionType.QueuedConnection)
    runner = Runner()

    def gui(func):
        box, done = {}, threading.Event()

        def run():
            try:
                box["r"] = func()
            finally:
                done.set()
        runner.call.emit(run)
        done.wait(30)
        return box.get("r")

    def work():
        try:
            scenario(win, gui)
        except Exception:  # noqa: BLE001
            traceback.print_exc()
            OK["v"] = False
        finally:
            runner.call.emit(app.quit)
    check(win.set_api_enabled(True), "受け付けを始める")
    win.viewer.pageReady.connect(lambda: threading.Thread(target=work, daemon=True).start())
    QtCore.QTimer.singleShot(240000, app.quit)
    app.exec()
    shutil.rmtree(TMP, ignore_errors=True)
    print("結果: " + ("すべて OK" if OK["v"] else "NG あり"))
    return 0 if OK["v"] else 1


if __name__ == "__main__":
    sys.exit(main())
