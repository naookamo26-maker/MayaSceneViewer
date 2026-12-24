# -*- coding: utf-8 -*-
"""開き直し（F5）で視点・フレーム・選択を引き継ぐこと、表示の設定・右パネルの幅・ウィンドウの大きさを次の起動でも使うこと、
メッシュのないリグを表示することの確認（画面なしでも動く）。

  python tests/qt_reopen_test.py --offscreen
"""
from __future__ import annotations

import json
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

if "--offscreen" in sys.argv:
    os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
    os.environ.setdefault("QTWEBENGINE_DISABLE_SANDBOX", "1")
    os.environ.setdefault("QTWEBENGINE_CHROMIUM_FLAGS", "--no-sandbox --ignore-gpu-blocklist --use-gl=angle "
                          "--use-angle=swiftshader --enable-unsafe-swiftshader")

STATE = """JSON.stringify((() => { const a = window.mayaViewer.debug.app, s = a.settings; return {
  loaded: !!a.built, frame: a.frame, start: a.clip && a.clip.start, end: a.clip && a.clip.end, busy: !a.clip,
  sel: a.selection.map((i) => a.data.nodes[i].path), cam: a.camera.position.toArray().map((x) => +x.toFixed(3)),
  open: a.ui.treeState().open, wire: s.wire, joints: s.joints, curves: s.curves, poseSource: s.poseSource, weight: s.weightMode,
  right: Math.round(document.getElementById('right').getBoundingClientRect().width), posed: a.pose ? a.pose.poses.size : 0 }; })())"""


def main() -> int:
    from ma_viewer.qt_compat import QtCore, QtWidgets
    QtCore.QSettings.setDefaultFormat(QtCore.QSettings.Format.IniFormat)
    from ma_viewer import viewer as V
    ini = os.path.join(tempfile.mkdtemp(), "settings.ini")          # 使っている人の設定を変えない
    V._settings = lambda: QtCore.QSettings(ini, QtCore.QSettings.Format.IniFormat)
    QtCore.QCoreApplication.setAttribute(QtCore.Qt.ApplicationAttribute.AA_ShareOpenGLContexts, True)
    app = QtWidgets.QApplication(sys.argv[:1])
    bad = []

    def check(ok, text):
        print("OK:" if ok else "NG:", text)
        if not ok:
            bad.append(text)

    def wait(ms):
        loop = QtCore.QEventLoop()
        QtCore.QTimer.singleShot(ms, loop.quit)
        loop.exec()

    def js(win, code):
        out = []
        win.viewer.run_js(code, out.append)
        for _ in range(100):
            if out:
                return out[0]
            wait(50)
        return None

    def state(win):
        return json.loads(js(win, STATE) or "{}")

    def until(win, cond, tries=100):
        s = {}
        for _ in range(tries):
            s = state(win)
            if s and cond(s):
                break
            wait(100)
        return s

    def opened(win, name):
        done = []
        win.viewer.loadEvent.connect(lambda n, _d: done.append(n))
        if name:
            win.open_file(os.path.join(ROOT, "samples", name))
        else:
            win.reload()
        for _ in range(150):
            if "animation" in done and "scene" in done:
                break
            wait(100)
        return state(win)

    win = V.ViewerWindow(host="standalone")
    win.show()
    s = opened(win, "anim_sample.ma")
    check(s["loaded"] and s["frame"] == 1 and not s["wire"], "最初は既定の表示: %s" % s)
    js(win, """(() => { const a = window.mayaViewer.debug.app; a.setSetting('wire', true); a.setSetting('weightMode', 'all');
      a.selectByPaths(['|rig_grp', '|rig_grp|shoulder']); a.ui.revealSelected(); a.scrubTo(10);
      a.pose.set(a.selected, { t: [0, 1, 0], r: [0, 0, 0], s: [1, 1, 1] });
      a.camera.position.set(5, 6, 7); a.controls.target.set(1, 2, 3); a.controls.update(); a.ui.setRightWidth(420); return 1; })()""")
    before = state(win)
    after = opened(win, None)
    for k in ("frame", "sel", "cam", "open", "wire", "poseSource", "start", "end"):
        check(after.get(k) == before.get(k), "F5 のあとも同じ: %s（%s → %s）" % (k, before.get(k), after.get(k)))
    check(before["posed"] == 1 and after["posed"] == 0, "ポーズ確認の変更は、F5 で消える")
    js(win, "window.mayaViewer.debug.app.togglePoseSource(); 1")
    check(opened(win, None)["poseSource"] == "bind", "自分で選んだバインドポーズも、F5 のあと同じ")

    s = opened(win, "rig6_sample.ma")
    check(s["joints"] and s["curves"], "メッシュのないリグは、ジョイントとカーブを自動で表示する")
    check(s["frame"] == 1 and s["sel"] == [], "別のシーンには引き継がない")
    s = opened(win, None)
    check(s["joints"] and s["curves"], "開き直しても自動で表示する")
    js(win, "window.mayaViewer.debug.app.setSetting('joints', false); window.mayaViewer.debug.app.setSetting('curves', false); 1")
    s = opened(win, None)
    check(not s["joints"] and not s["curves"], "自分でオフにしたら、開き直してもオフのまま")
    opened(win, "hik_sample.ma")
    s = opened(win, "anim_sample.ma")
    check(not s["joints"] and not s["curves"], "自動でオンにした表示は、メッシュのあるシーンでは戻る")
    win.resize(780, 640)         # 画面なしの実行の仮想の画面（800 px）に収まる大きさ
    wait(500)
    win.close()
    wait(300)

    win = V.ViewerWindow(host="standalone")
    win.show()
    check((win.width(), win.height()) == (780, 640), "ウィンドウの大きさを覚える: %s" % win.size())
    s = opened(win, "anim_sample.ma")
    check(s["wire"] and s["right"] == 420, "ワイヤーと右パネルの幅を覚える: %s" % s)
    check(not s["joints"] and s["weight"] == "off", "自動の表示・ウェイトの表示は覚えない")
    win.reset_view_settings()
    s = until(win, lambda v: not v["wire"])
    check(not s["wire"], "［表示の設定を既定に戻す］")
    wait(400)
    check("view" not in json.loads(win.viewer.bridge.loadSetting("ui")), "覚えた設定も消える")
    win.close()
    wait(300)
    print("失敗 %d 件" % len(bad))
    sys.stdout.flush()
    os._exit(1 if bad else 0)


if __name__ == "__main__":
    main()
