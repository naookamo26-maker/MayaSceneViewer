# -*- coding: utf-8 -*-
"""127.0.0.1 だけで待つ HTTP サーバー（JSON-RPC 2.0。POST /rpc）。

要求ごとのスレッドで受け取り、submit(method, params, client, reply) に渡して返事を待つ。操作の中身は知らない。
Web ページからの要求は受け付けない: 合言葉（Authorization: Bearer）がない・Origin がある・Host が自分でないものは断る。
"""
from __future__ import annotations

import hmac
import json
import secrets
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Callable

from .methods import ApiError

MAX_BODY = 64 * 1024 * 1024


def _no_constant(name):
    raise ValueError("%s は使えません" % name)


class _Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "MayaSceneViewer"
    sys_version = ""
    timeout = 600                        # 使っていない接続を切るまでの秒数

    def log_message(self, *args):        # 標準エラーに出さない（コンソールのない exe では書けない）
        pass

    def _send(self, status: int, body: dict) -> None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        if status != 200:
            self.close_connection = True
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)

    def _refuse(self, status: int, message: str) -> None:
        self._send(status, {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": message, "data": {"kind": "refused"}}})

    def do_GET(self):  # noqa: N802
        self._refuse(405, "POST /rpc を使ってください。")

    do_PUT = do_DELETE = do_OPTIONS = do_HEAD = do_GET

    def do_POST(self):  # noqa: N802
        owner = self.server.owner
        if self.headers.get("Origin") is not None:
            return self._refuse(403, "Web ページからは使えません。")
        if self.headers.get("Host") not in owner.hosts:
            return self._refuse(403, "Host が違います。")
        auth = (self.headers.get("Authorization") or "").encode("utf-8", "replace")
        if not hmac.compare_digest(auth, ("Bearer " + owner.token).encode("utf-8")):
            return self._refuse(401, "合言葉（トークン）が違います。")
        if self.path != "/rpc":
            return self._refuse(404, "POST /rpc を使ってください。")
        try:
            size = int(self.headers.get("Content-Length") or "")
        except ValueError:
            size = -1
        if not 0 <= size <= MAX_BODY:
            return self._refuse(413 if size > MAX_BODY else 411, "本文の大きさ（Content-Length）が正しくありません。")
        raw = self.rfile.read(size)
        try:
            req = json.loads(raw.decode("utf-8"), parse_constant=_no_constant)
        except ValueError as exc:
            return self._send(200, {"jsonrpc": "2.0", "id": None,
                                    "error": {"code": -32700, "message": "JSON として読めません: %s" % exc, "data": {"kind": "parse"}}})
        if not isinstance(req, dict) or not isinstance(req.get("method"), str):
            return self._send(200, {"jsonrpc": "2.0", "id": None,
                                    "error": {"code": -32600, "message": "JSON-RPC の要求ではありません（まとめて送る形は使えません）。",
                                              "data": {"kind": "invalid_request"}}})
        self._send(200, dict(owner.call(req["method"], req.get("params"), self.headers.get("X-Viewer-Client") or ""),
                             jsonrpc="2.0", id=req.get("id")))


class _HTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    block_on_close = False
    allow_reuse_address = False          # Windows では、ほかのプログラムと同じポートを取り合えてしまう

    def handle_error(self, request, client_address):   # 相手が先に切ったなど
        pass


class ApiServer:
    """submit(method, params, client, reply): 操作を受け付ける関数。終わったら reply({"result": …} か {"error": …}) を
    どのスレッドからでも 1 回呼ぶ。serve の間、要求ごとに別のスレッドから呼ばれる"""

    def __init__(self, submit: Callable):
        self.submit = submit
        self.token = secrets.token_urlsafe(32)
        self.http = _HTTPServer(("127.0.0.1", 0), _Handler)
        self.http.owner = self
        self.port = self.http.server_address[1]
        self.hosts = {"127.0.0.1:%d" % self.port, "localhost:%d" % self.port}
        self.closed = threading.Event()
        self._thread = threading.Thread(target=self.http.serve_forever, kwargs={"poll_interval": 0.2},
                                        name="viewer-api", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def call(self, method: str, params, client: str) -> dict:
        done = threading.Event()
        box = {}

        def reply(answer: dict) -> None:
            box.setdefault("answer", answer)
            done.set()
        try:
            self.submit(method, params, client, reply)
        except Exception as exc:  # noqa: BLE001  受付が閉じているなど
            return {"error": ApiError("internal", str(exc)).to_json()}
        while not done.wait(0.5):
            if self.closed.is_set():
                return {"error": ApiError("closed", "ビューアが終了しました。").to_json()}
        return box["answer"]

    def close(self) -> None:
        self.closed.set()
        self.http.shutdown()
        self.http.server_close()


def is_alive(info: dict) -> bool:
    """接続ファイルのビューアが動いているか（ポートにつながるか）"""
    try:
        with socket.create_connection(("127.0.0.1", int(info["port"])), timeout=0.5):
            return True
    except (OSError, ValueError, KeyError):
        return False
