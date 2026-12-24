# -*- coding: utf-8 -*-
"""API の受付（画面のスレッド）。

HTTP サーバーのスレッドから届いた操作を画面のスレッドに渡し、届いた順に 1 つずつ実行する。
  * 画面側（web_src/src/api.js）の操作は、window.mayaViewer.api.call で頼み、返事を Bridge.apiReply で受け取る
  * 読み込みの完了待ち（scene.open）・出来事の待ち（events.wait）は、待つあいだほかの操作を止めない
"""
from __future__ import annotations

import base64
import collections
import json
import os
import time
import traceback

from ..qt_compat import Qt, QtCore, Signal, Slot
from . import discovery
from .methods import API_VERSION, METHODS, ApiError, describe, validate
from .server import ApiServer, is_alive

JS_TIMEOUT = 180.0               # 画面側の 1 つの操作を待つ秒数の上限（返事が来ないときに受付を止めない）
EVENTS_KEPT = 1000


class _Job:
    __slots__ = ("method", "params", "client", "reply", "local", "timer", "done")

    def __init__(self, method, params, client, reply, local=False):
        self.method = method
        self.params = params
        self.client = client             # "ai"・""（ほかのプログラム）
        self.reply = reply
        self.local = local               # 同じプロセスの中から（call_local。サーバーがなくても受ける）
        self.timer = None
        self.done = False


class Dispatcher(QtCore.QObject):
    _incoming = Signal(object)

    def __init__(self, window):
        super().__init__(window)
        self.window = window
        self.viewer = window.viewer
        self.server = None
        self.file = None                 # 接続ファイルのパス
        self.launch = ""                 # 起動したプログラムが渡した合図（--api-id）
        self.active = time.time()
        self.stopped = False             # 利用者が［止める］を押した
        self.queue = collections.deque()
        self.running = None
        self.waiting_js = {}             # 番号 → 返事を受け取る関数
        self.open_waits = []             # 読み込みを待っている scene.open: (job, 読み込みの番号, どこまで)
        self.events = collections.deque(maxlen=EVENTS_KEPT)
        self.last_event = 0
        self.event_waits = []            # (job, after)
        self._seq = 0
        self._incoming.connect(self._accept, Qt.ConnectionType.QueuedConnection)
        b = self.viewer.bridge
        b.apiReplySignal.connect(self._on_js_reply)
        b.apiEventSignal.connect(self._on_js_event)
        b.apiControlSignal.connect(self._on_control)
        window.loadStateChanged.connect(self._on_load_state)

    # ------------------------------------------------------------------ 始める・終える
    def start(self, launch: str = "") -> None:
        """サーバーを始めて、接続ファイルを書く"""
        self.launch = launch or self.launch
        if self.server is not None:
            return
        server = ApiServer(self.submit)
        server.start()
        self.server = server
        self.stopped = False
        try:
            discovery.remove_dead(is_alive)
            self._write_file()
        except OSError:
            self.stop()
            raise

    def stop(self) -> None:
        server, self.server = self.server, None
        discovery.remove(self.file)
        self.file = None
        self.add_event("exit")
        closed = ApiError("closed", "外部からの操作の受け付けを終えました。")
        for job in [j for j, *_ in self.open_waits] + [j for j, _ in self.event_waits] + list(self.queue) + [self.running]:
            if job is not None:
                self._fail(job, closed)
        self.open_waits, self.event_waits, self.running = [], [], None
        self.queue.clear()
        self.waiting_js.clear()
        if server is not None:
            server.close()

    def _write_file(self) -> None:
        from .. import __version__
        path = self.window.current_path
        self.file = discovery.write({
            "port": self.server.port, "token": self.server.token, "pid": os.getpid(), "version": __version__,
            "api": API_VERSION, "host": self.window.host, "launch": self.launch, "active": self.active,
            "title": os.path.basename(path) if path else self.window.windowTitle()})

    def touch(self) -> None:
        """ウィンドウが前面に出た（いくつか開いているとき、外からは最後に前面に出したものにつなぐ）"""
        self.active = time.time()
        if self.server is not None:
            try:
                self._write_file()
            except OSError:
                pass

    # ------------------------------------------------------------------ 受け付け
    def submit(self, method, params, client, reply) -> None:
        """操作を受け付ける（どのスレッドからでも）。終わったら reply({"result"|"error": …}) を 1 回呼ぶ"""
        self._incoming.emit(_Job(method, params, client, reply))

    def call_local(self, method, params) -> dict:
        """同じプロセスの中（Maya のスクリプトなど。画面のスレッド）から操作して、終わるまで待つ。戻り値: {"result"|"error": …}。
        待つあいだも画面と読み込みは動く（利用者の入力は、終わってから届く）"""
        loop = QtCore.QEventLoop()
        box = {}

        def reply(answer):
            box.update(answer)
            loop.quit()
        if method == "events.wait":
            self.viewer.run_js("window.mayaViewer && window.mayaViewer.api.setEnabled(true)")      # 選択などの出来事を知らせる
        self._incoming.emit(_Job(method, params, "", reply, True))
        loop.exec(QtCore.QEventLoop.ProcessEventsFlag.ExcludeUserInputEvents)
        return box or {"error": ApiError("closed", "ビューアを閉じました。").to_json()}

    @Slot(object)
    def _accept(self, job) -> None:
        if self.server is None and not job.local:
            return self._fail(job, ApiError("closed", "外部からの操作の受け付けを終えました。"))
        try:
            job.params = validate(job.method, job.params)
            if job.method == "events.wait":
                return self._wait_events(job)
            if job.method in ("app.info", "app.methods"):      # 前の操作を待たずに答える（様子を見るため）
                return self._finish(job, self._app(job.method))
        except ApiError as exc:
            return self._fail(job, exc)
        self.queue.append(job)
        self._next()

    def _next(self) -> None:
        while self.running is None and self.queue:
            job = self.queue.popleft()
            self.running = job
            try:
                self._run(job)
            except ApiError as exc:
                self._fail(job, exc)
            except Exception as exc:  # noqa: BLE001
                self.window.log("warn", traceback.format_exc())
                self._fail(job, ApiError("internal", "%s: %s" % (type(exc).__name__, exc)))

    def _release(self, job) -> None:
        """次の操作へ進む（job は返事をまだ待っていてもよい）"""
        if self.running is job:
            self.running = None
            QtCore.QTimer.singleShot(0, self._next)

    def _finish(self, job, result: dict) -> None:
        if not job.done:
            result.setdefault("scene", self.window.scene_number)
            self._answer(job, {"result": result})

    def _fail(self, job, exc: ApiError) -> None:
        self._answer(job, {"error": exc.to_json()})

    def _answer(self, job, answer: dict) -> None:
        if job.done:
            return
        job.done = True
        if job.timer is not None:
            job.timer.stop()
            job.timer.deleteLater()
            job.timer = None
        job.reply(answer)
        self._release(job)

    def _after(self, job, seconds: float, func) -> None:
        job.timer = QtCore.QTimer(self)
        job.timer.setSingleShot(True)
        job.timer.timeout.connect(func)
        job.timer.start(int(max(seconds, 0) * 1000))

    # ------------------------------------------------------------------ 実行
    def _run(self, job) -> None:
        m = METHODS[job.method]
        w = self.window
        if self.stopped and m.changes:
            raise ApiError("stopped", "利用者がビューアで［止める］を押しました。利用者が［再開する］を押すまで、画面やファイルを変える操作はできません。")
        want = job.params.pop("expect_scene", None)
        if want is not None and want != w.scene_number:
            raise ApiError("scene_changed", "シーンが変わっています（いまの番号は %d）。scene.info で確かめてください。" % w.scene_number)
        if m.needs_scene:
            st = w.load_state
            if st["state"] in ("loading", "building"):
                raise ApiError("loading", "%s を読み込み中です。events.wait で load.ready を待ってください。" % (st["name"] or "シーン"),
                               progress=st.get("progress"))
            if not w.scene_number:
                raise ApiError("no_scene", "シーンを開いていません。scene.open で開いてください。")
        if m.side == "py":
            getattr(self, "_do_" + job.method.replace(".", "_"))(job)
            return
        before = getattr(self, "_before_" + job.method.replace(".", "_"), None)
        after = getattr(self, "_after_" + job.method.replace(".", "_"), None)
        if before:
            before(job)

        def got(answer):
            self._fail_or(job, answer, finish)

        def finish(result):
            try:
                self._finish(job, after(job, result) if after else result)
            except ApiError as exc:
                self._fail(job, exc)
            except OSError as exc:
                self._fail(job, ApiError("file_error", "ファイルに書けませんでした: %s" % exc))
        self.call_js(job.method, job.params, job.client, got, job)

    def call_js(self, method, params, client, got, job=None) -> None:
        """画面側（api.js）で実行する。got({"result"|"error": …})"""
        self._seq += 1
        n = self._seq
        self.waiting_js[n] = got
        if job is not None:
            def late():
                self.waiting_js.pop(n, None)
                self._fail(job, ApiError("timeout", "%s が %d 秒以内に終わりませんでした。" % (method, JS_TIMEOUT)))
            self._after(job, JS_TIMEOUT, late)

        def started(ok):
            if ok is not True and n in self.waiting_js:
                self.waiting_js.pop(n)({"error": {"kind": "internal", "message": "ビューアの画面を操作できませんでした。"}})
        self.viewer.run_js("!!(window.mayaViewer && window.mayaViewer.api.call(%d, %s, %s, %s))" % (
            n, json.dumps(method), json.dumps(params, ensure_ascii=True), json.dumps(client)), started)

    @Slot(int, str)
    def _on_js_reply(self, n, text) -> None:
        got = self.waiting_js.pop(n, None)
        if got is not None:
            got(json.loads(text))

    # ------------------------------------------------------------------ アプリ・シーン
    def _app(self, method) -> dict:
        if method == "app.methods":
            return {"api": API_VERSION, "methods": describe()}
        from .. import __version__
        w = self.window
        return {"api": API_VERSION, "version": __version__, "pid": os.getpid(), "host": w.host, "stopped": self.stopped,
                "load": dict(w.load_state), "path": w.current_path if w.scene_number else None, "last_event": self.last_event}

    def _do_scene_open(self, job) -> None:
        w = self.window
        path = os.path.abspath(os.path.expanduser(job.params["path"]))
        wait = self._wait_param(job)
        if not os.path.isfile(path):
            raise ApiError("file_not_found", "ファイルが見つかりません: %s" % os.path.basename(path))
        if not path.lower().endswith((".ma", ".msv", ".json")):
            raise ApiError("invalid_params", "開けるのは .ma・.msv・.json です（.mb は Maya で .ma に保存し直してください）。", param="path")
        self._note(job)
        n = w.open_file(path)
        if not n:
            raise ApiError("busy", "いまは開けません（Maya からの読み込みなどの途中です）。終わってから、もう一度試してください。")
        self._wait_load(job, n, wait)

    @staticmethod
    def _wait_param(job) -> str:
        wait = job.params.get("wait", "animation")
        if wait not in ("animation", "scene", "none"):
            raise ApiError("invalid_params", "wait は animation・scene・none のどれかです。", param="wait")
        return wait

    def _wait_load(self, job, n, wait) -> None:
        """番号 n の読み込みを待って答える（wait が none なら、すぐに答える）"""
        if wait == "none":
            return self._finish(job, {"load": n, "state": self.window.load_state["state"]})
        self.open_waits.append((job, n, wait))
        self._after(job, job.params.get("timeout", 600), lambda: self._open_timeout(job))
        self._release(job)
        self._check_open(job, n, wait)

    def _do_scene_open_maya(self, job) -> None:
        w = self.window
        wait = self._wait_param(job)
        if w.host != "maya":
            raise ApiError("not_maya", "Maya の中で開いたビューアだけの操作です。ファイルは scene.open で開けます。")
        self._note(job)
        before = w.load_state["id"]
        w.load_from_maya(bool(job.params.get("selection")))
        n = w.load_state["id"]
        if n == before:
            raise ApiError("busy", "読み込みの途中です。終わってから、もう一度試してください。")
        self._wait_load(job, n, wait)

    def _open_timeout(self, job) -> None:
        self.open_waits = [x for x in self.open_waits if x[0] is not job]
        self._fail(job, ApiError("timeout", "時間内に読み込みが終わりませんでした（読み込みは続いています）。events.wait で load.ready を待てます。"))

    def _check_open(self, job, n, wait) -> bool:
        """待っている読み込みが終わっていれば答える"""
        st = self.window.load_state
        if st["id"] != n:
            exc = ApiError("superseded", "別のファイルを開いたため、この読み込みは取りやめになりました。")
        elif st["state"] == "failed":
            exc = ApiError("load_failed", "読み込めませんでした: %s" % st["error"], kept=st["kept"])
        elif st["state"] == "ready" or (wait == "scene" and st["state"] == "animation"):
            exc = None
        else:
            return False
        self.open_waits = [x for x in self.open_waits if x[0] is not job]
        if exc is not None:
            self._fail(job, exc)
            return True
        extra = {"state": st["state"]}
        if st.get("animation_error"):
            extra["animation_error"] = st["animation_error"]

        def got(answer):
            self._finish(job, dict(answer.get("result") or {}, **extra))
        self.call_js("scene.info", {}, "", got)
        return True

    @Slot(object)
    def _on_load_state(self, st) -> None:
        names = {"loading": "load.started", "animation": "load.scene", "ready": "load.ready", "failed": "load.failed",
                 "none": "scene.closed"}
        if st["state"] in names:
            keep = {k: st[k] for k in ("id", "name", "error", "kept", "animation_error") if st.get(k) not in (None, "")}
            self.add_event(names[st["state"]], **keep)
        for job, n, wait in list(self.open_waits):
            self._check_open(job, n, wait)

    def _do_scene_close(self, job) -> None:
        self._note(job)
        if not self.window.new_scene():
            raise ApiError("loading", "読み込み中は閉じられません。")
        self._finish(job, {"closed": True})

    def _note(self, job) -> None:
        """画面側を通らない操作でも、「AI が操作中」を出す"""
        self.viewer.run_js("window.mayaViewer && window.mayaViewer.api.note(%s, %s)"
                           % (json.dumps(job.client), json.dumps(job.method)))

    # ------------------------------------------------------------------ 画像をファイルに書く
    @staticmethod
    def _check_target(params, exts) -> str:
        """書き出し先を確かめる。既にあるファイルは、overwrite のときだけ上書きする"""
        path = os.path.abspath(os.path.expanduser(params["path"]))
        if not path.lower().endswith(tuple(exts)):
            raise ApiError("invalid_params", "保存先の拡張子は %s にしてください。" % "・".join(exts), param="path")
        if not os.path.isdir(os.path.dirname(path)):
            raise ApiError("file_not_found", "保存先のフォルダがありません: %s" % os.path.basename(os.path.dirname(path)))
        if os.path.exists(path) and not params.get("overwrite"):
            raise ApiError("file_exists", "同じ名前のファイルがあります: %s（上書きするなら overwrite: true）" % os.path.basename(path))
        return path

    def _before_image_capture(self, job) -> None:
        if "path" in job.params:
            exts = (".jpg", ".jpeg") if job.params.get("format") == "jpeg" else (".png",)
            job.params["path"] = self._check_target(job.params, exts)

    def _after_image_capture(self, job, result) -> dict:
        path = job.params.get("path")
        if path:
            data = base64.b64decode(result.pop("data"))
            with open(path, "wb" if job.params.get("overwrite") else "xb") as f:
                f.write(data)
            result.update(path=path, bytes=len(data))
        return result

    # ------------------------------------------------------------------ テイク・パッケージ
    def _before_takes_export(self, job) -> None:
        job.params["path"] = self._check_target(job.params, (".msva",))

    def _after_takes_export(self, job, result) -> dict:
        from .. import package
        r = package.write_takes(result["takes"], job.params["path"])
        self.window.log("info", "テイクを書き出しました: %s（%d 個）" % (r["path"], r["takes"]))
        return {"path": r["path"], "bytes": r["size"], "takes": [t["name"] for t in result["takes"]]}

    def _do_takes_add(self, job) -> None:
        path = os.path.abspath(os.path.expanduser(job.params["path"]))
        if not os.path.isfile(path):
            raise ApiError("file_not_found", "ファイルが見つかりません: %s" % os.path.basename(path))
        if not path.lower().endswith((".msva", ".ma", ".msv", ".json")):
            raise ApiError("invalid_params", "読めるのは .msva・.ma・.msv・.json です。", param="path")
        cur = self.window.current_path
        if cur and os.path.normcase(os.path.abspath(cur)) == os.path.normcase(path):
            raise ApiError("invalid_params", "いま開いているシーンのファイルは、テイクとして足せません。", param="path")
        self._note(job)

        def listed(then):
            self.call_js("takes.list", {}, job.client, lambda a: self._fail_or(job, a, then))

        def load(before):
            def done(error):
                if error:
                    self._fail(job, ApiError("load_failed", "テイクを足せませんでした: %s" % error))
                else:
                    listed(added)

            def added(after):
                n = len(after["takes"]) - len(before["takes"])
                if n <= 0:
                    self._fail(job, ApiError("load_failed", "%s に、いまのシーンに足せるテイクがありません。" % os.path.basename(path)))
                else:
                    self._finish(job, dict(after, added=n))
            self.window.load_take_files([path], done=done)
        self._after(job, job.params.get("timeout", 600),
                    lambda: self._fail(job, ApiError("timeout", "時間内に読み込みが終わりませんでした（読み込みは続いています）。")))
        listed(load)

    def _fail_or(self, job, answer, then) -> None:
        """画面側の返事が誤りなら job の誤りとして答え、そうでなければ then に渡す"""
        if "error" in answer:
            e = dict(answer["error"])
            self._fail(job, ApiError(e.pop("kind", "internal"), e.pop("message", "失敗しました"), **e))
        elif not job.done:
            then(answer.get("result") or {})

    def _do_scene_export(self, job) -> None:
        w, p = self.window, job.params
        path = self._check_target(p, (".msv",))
        opts = w.package_options()
        for k, name, lo, hi in (("max_size", "maxSize", 0, 16384), ("quality", "quality", 1, 100)):
            if k in p:
                if not lo <= p[k] <= hi:
                    raise ApiError("invalid_params", "%s は %d〜%d です。" % (k, lo, hi), param=k)
                opts[name] = p[k]
        if "textures" in p:
            modes = [k for k, _ in w.PACKAGE_TEXTURE_MODES]
            if p["textures"] not in modes:
                raise ApiError("invalid_params", "textures は %s のどれかです。" % "・".join(modes), param="textures", allowed=modes)
            opts["textures"] = p["textures"]
        opts["view"] = p.get("view", opts["view"])
        if w.load_state["state"] != "ready":
            raise ApiError("loading", "アニメーションを読み込み中です。events.wait で load.ready を待ってください。")
        self._note(job)
        scene, src = w.current_scene, (w.current_scene.get("source") or {}).get("packagePath")

        def write(raw):
            view = json.loads(raw) if isinstance(raw, str) and raw else None

            def got(takes):
                if job.done:
                    return
                try:
                    r = w.write_package_file(scene, path, opts, src, view, "keep" if takes is None else takes)
                except Exception as exc:  # noqa: BLE001
                    w.log("warn", traceback.format_exc())
                    self._fail(job, ApiError("file_error", "書き出せませんでした: %s" % exc))
                    return
                out = {"path": path, "bytes": r["size"], "textures": r["textures"], "takes": r.get("takes") or 0, "view": bool(r["view"])}
                if r["warnings"]:
                    out["notes"] = r["warnings"][:20]
                self._finish(job, out)
            w.viewer.get_takes(got)
        self._after(job, JS_TIMEOUT, lambda: self._fail(job, ApiError("timeout", "ビューアの画面から応答がありません。")))
        w.viewer.run_js("window.mayaViewer.getViewState()" if opts["view"] else "''", write)

    # ------------------------------------------------------------------ 出来事
    def add_event(self, kind: str, **data) -> None:
        self.last_event += 1
        self.events.append(dict(data, id=self.last_event, type=kind, scene=self.window.scene_number))
        waits, self.event_waits = self.event_waits, []
        for job, after in waits:
            if not self._reply_events(job, after):
                self.event_waits.append((job, after))

    def _wait_events(self, job) -> None:
        after = job.params.get("after", self.last_event)
        timeout = min(max(job.params.get("timeout", 30), 0), 300)
        if self._reply_events(job, after):
            return

        def end():
            self.event_waits = [x for x in self.event_waits if x[0] is not job]
            self._finish(job, {"events": [], "last": self.last_event, "missed": False})
        self.event_waits.append((job, after))
        self._after(job, timeout, end)

    def _reply_events(self, job, after) -> bool:
        found = [e for e in self.events if e["id"] > after]
        if not found:
            return False
        self._finish(job, {"events": found, "last": self.last_event, "missed": found[0]["id"] > after + 1})
        return True

    @Slot(str, str)
    def _on_js_event(self, kind, text) -> None:
        self.add_event(kind, **json.loads(text or "{}"))

    # ------------------------------------------------------------------ 利用者の［止める］［再開する］
    @Slot(str)
    def _on_control(self, what) -> None:
        self.stopped = what == "stop"
        self.add_event("control.stopped" if self.stopped else "control.resumed")
        self.window.log("info", "外部からの操作を%sました（ビューアのボタン）" % ("止め" if self.stopped else "再開し"))
        if self.stopped:
            exc = ApiError("stopped", "利用者がビューアで［止める］を押しました。")
            waiting = [j for j in self.queue if METHODS[j.method].changes]
            for job in waiting:
                self.queue.remove(job)
                self._fail(job, exc)
