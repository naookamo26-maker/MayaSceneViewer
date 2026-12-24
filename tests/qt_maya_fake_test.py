# -*- coding: utf-8 -*-
"""Maya 用ウィンドウ（host="maya"）の動作確認を偽の Maya で行う。

  xvfb-run python tests/qt_maya_fake_test.py

Maya シーンの読み込み（Maya の API で集める maya_scene.collect は、サンプルの .ma から同じ形を作るものに差し替える。
test_maya_scene と同じ）→ .ma と同じ読み込みスレッドで表示するか → ビューアでの選択が cmds.select に届くか →
Maya 側の選択変更（scriptJob）がビューアに反映されるか → 閉じたときに scriptJob を消すか。
"""
import os
import sys
import types

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.join(ROOT, "tests"))

import test_maya_scene as T  # noqa: E402
from ma_viewer import maya_scene  # noqa: E402

SAMPLE = os.path.join(ROOT, "samples", "anim_sample.ma")
maya_scene.collect = lambda selection_only=False, progress=None: T.scene_text(SAMPLE)
calls = {"select": [], "jobs": {}, "killed": [], "selection": []}


def scriptJob(**kw):
    if "event" in kw:
        calls["jobs"][1] = kw["event"][1]
        return 1
    if "exists" in kw:
        return kw["exists"] in calls["jobs"]
    if "kill" in kw:
        calls["killed"].append(kw["kill"])
        calls["jobs"].pop(kw["kill"], None)


cmds = types.ModuleType("maya.cmds")
cmds.scriptJob = scriptJob
cmds.objExists = lambda p: True
cmds.select = lambda p=None, replace=True, clear=False: calls["select"].append(p)
cmds.ls = lambda selection=False, long=False: list(calls["selection"])
maya = types.ModuleType("maya")
maya.cmds = cmds
sys.modules.update({"maya": maya, "maya.cmds": cmds})

from ma_viewer.qt_compat import QtCore, QtWidgets  # noqa: E402
QtCore.QCoreApplication.setAttribute(QtCore.Qt.ApplicationAttribute.AA_ShareOpenGLContexts, True)
app = QtWidgets.QApplication(sys.argv[:1])
from ma_viewer.viewer import ViewerWindow  # noqa: E402

win = ViewerWindow(host="maya")
win.show()
result = {"ok": True}


def check(cond, msg):
    print(("OK " if cond else "NG ") + msg)
    if not cond:
        result["ok"] = False


def step1():
    win.load_from_maya(False)
    QtCore.QTimer.singleShot(2000, step2)


def step2():
    scene = win.current_scene or {}
    check(scene.get("source", {}).get("kind") == "maya" and scene.get("animation"),
          "スタンドアロンと同じくアニメーションも読む: %s" % bool(scene.get("animation")))
    win.viewer.get_stats(lambda st: (check(st and st["loaded"] and st["meshes"] == 3, "Maya シーンを表示: %s" % (st and st.get("meshes"))),
                                     step3()))


def step3():
    js = ("(()=>{const r=[...document.querySelectorAll('#tree .row')].find(e=>e.textContent.trim()=='▾elbow');"
          "r.querySelector('.name').click(); return 1;})()")
    win.viewer.run_js(js, lambda _: QtCore.QTimer.singleShot(500, step4))


def step4():
    # 複数選択に対応して、cmds.select にはパスの一覧（最後がリード）を渡す
    check(calls["select"] and calls["select"][-1][-1].endswith("|elbow"), "ビューアの選択を Maya へ: %s" % calls["select"])
    # Maya 側で wrist を選択したことにして scriptJob のコールバックを呼ぶ
    calls["selection"] = ["|rig_grp|shoulder|elbow|forearm_twist|wrist"]
    calls["jobs"][1]()
    QtCore.QTimer.singleShot(400, step5)


def step5():
    win.viewer.get_stats(lambda st: (check(st["selected"].endswith("|wrist"), "Maya の選択に追従: %s" % st["selected"]),
                                     step6()))


def step6():
    win.rig_report_text = ""
    win.show_rig_report()            # Maya で開いているシーンからも、リグの診断を作る

    def opened(tries=[0]):
        text = getattr(win, "rig_report_text", "")
        if not text and tries[0] < 100:
            tries[0] += 1
            QtCore.QTimer.singleShot(100, opened)
            return
        check("保存時のフレームの再現チェック" in text and "診断できませんでした" not in text, "リグの診断（Maya のシーン）")
        win.rig_report_dialog.close()
        step_take()
    opened()


def step_take():
    # ［Maya］→［開いているシーンからテイクを取り出す］: Maya のシーンのアニメーションを、いまのシーンのテイクとして足す
    win.take_from_maya()

    def done(tries=[0]):
        def got(n):
            if (not isinstance(n, (int, float)) or n < 1) and tries[0] < 100:
                tries[0] += 1
                QtCore.QTimer.singleShot(100, done)
                return
            check(n == 1, "開いているシーンからテイクを取り出す: %s 個" % n)
            step7()
        win.viewer.run_js("window.mayaViewer.takeCount()", got)
    done()


def step7():
    # mv.api(): 接続の許可なしで、同じプロセスのスクリプトから操作する
    from ma_viewer import maya_launcher as mv
    from ma_viewer.api.methods import ApiError
    mv._WINDOW = win
    v = mv.api()
    r = v.scene.open_maya()
    check(r["state"] == "ready" and r["animation"] and not win.api_enabled, "Maya のスクリプトから、開いているシーンを読み込む（終わるまで待つ）")
    r = v.takes.create(edits=[{"op": "offset", "node": "elbow", "attrs": ["r"], "value": 5}])
    check(r["index"] == 0 and v.state.set(takes={"active": 0})["state"]["takes"]["active"] == 0, "案を作って切り替える: %s" % r["changed"][:1])
    try:
        v.nodes.get(nodes=["nai"])
        check(False, "ないノード")
    except ApiError as exc:
        check(exc.kind == "node_not_found" and "candidates" in exc.data, "誤りは ApiError になる: %s" % exc)
    win.close()
    check(calls["killed"] == [1], "閉じたときに scriptJob を削除: %s" % calls["killed"])
    app.quit()


win.viewer.pageReady.connect(lambda: QtCore.QTimer.singleShot(200, step1))
QtCore.QTimer.singleShot(40000, app.quit)
app.exec()
print("結果:", "OK" if result["ok"] else "NG")
sys.exit(0 if result["ok"] else 1)
