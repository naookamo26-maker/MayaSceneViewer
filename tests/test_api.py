# -*- coding: utf-8 -*-
"""外部からの操作（ma_viewer/api・ma_viewer_client.py・拡張の作成）の、画面の要らない部分。画面を通すテストは qt_api_test.py"""
from __future__ import annotations

import http.client
import importlib.util
import json
import os
import re
import stat
import sys
import tempfile
import threading
import unittest
import zipfile
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

import ma_viewer_client as mvc  # noqa: E402
from ma_viewer.api import discovery  # noqa: E402
from ma_viewer.api.methods import METHODS, ApiError, describe, validate  # noqa: E402
from ma_viewer.api.server import ApiServer, is_alive  # noqa: E402
from ma_viewer.version import __version__  # noqa: E402


def read(*path):
    with open(os.path.join(ROOT, *path), encoding="utf-8") as f:
        return f.read()


class MethodsTest(unittest.TestCase):
    def fails(self, kind, *args):
        with self.assertRaises(ApiError) as cm:
            validate(*args)
        self.assertEqual(cm.exception.kind, kind)
        return cm.exception

    def test_validate(self):
        self.assertEqual(validate("nodes.find", {"name": "a*", "type": None}), {"name": "a*"})
        self.assertEqual(validate("nodes.get", {"nodes": "a"}), {"nodes": "a"})
        self.assertEqual(validate("state.get", None), {})
        self.assertEqual(validate("state.set", {"frame": 3, "expect_scene": 2}), {"frame": 3, "expect_scene": 2})

    def test_errors(self):
        self.assertIn("nodes.find", self.fails("unknown_method", "nodes.search", {}).data["candidates"])
        self.assertIn("name", self.fails("invalid_params", "nodes.find", {"nme": "a"}).data["allowed"])
        self.fails("invalid_params", "nodes.find", {"limit": True})
        self.fails("invalid_params", "nodes.find", {"limit": 1.5})
        self.fails("invalid_params", "state.set", {"frame": float("inf")})
        self.fails("invalid_params", "nodes.get", {})
        self.fails("invalid_params", "nodes.get", ["a"])

    def test_implemented(self):
        """表にある操作は、どちらかの側に必ず実装がある"""
        js, py = read("web_src", "src", "api.js"), read("ma_viewer", "api", "dispatcher.py")
        for name, m in METHODS.items():
            if m.side == "js":
                self.assertIn("'%s':" % name, js, name)
            elif name not in ("app.info", "app.methods", "events.wait"):       # _accept が、ほかの操作を待たずに答える
                self.assertIn("def _do_%s(" % name.replace(".", "_"), py, name)
        for name in re.findall(r"^      '([a-z]+\.[a-z_]+)': \(", js, re.M):
            self.assertIn(name, METHODS)

    def test_documented(self):
        spec = importlib.util.spec_from_file_location("make_api_doc", os.path.join(ROOT, "tools", "make_api_doc.py"))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        doc = read("docs", "api.md")
        self.assertEqual(mod.render(doc), doc, "python tools/make_api_doc.py で書き直す")
        self.assertEqual([m["name"] for m in describe()], list(METHODS))


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="api_test_")
        env = mock.patch.dict(os.environ, {"MA_VIEWER_API_DIR": self.dir})
        env.start()
        self.addCleanup(env.stop)
        self.server = ApiServer(self.submit)
        self.server.start()
        self.closed = False
        self.addCleanup(self.close)
        self.info = {"pid": os.getpid(), "port": self.server.port, "token": self.server.token, "active": 1}

    def close(self):
        if not self.closed:
            self.closed = True
            self.server.close()

    def submit(self, method, params, client, reply):
        if method == "slow":
            return                                     # 返事をしない（終了で打ち切られる）
        if method == "fail":
            return reply({"error": ApiError("node_not_found", "ありません", candidates=["a"]).to_json()})
        threading.Thread(target=reply, args=({"result": {"method": method, "params": params, "client": client}},)).start()

    def post(self, body=b'{"jsonrpc":"2.0","id":7,"method":"x"}', path="/rpc", verb="POST", **headers):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.port, timeout=10)
        h = {"Authorization": "Bearer " + self.server.token}
        h.update({k.replace("_", "-"): v for k, v in headers.items()})
        try:
            conn.request(verb, path, body, {k: v for k, v in h.items() if v is not None})
            r = conn.getresponse()
            return r.status, json.loads(r.read().decode("utf-8")), dict(r.getheaders())
        finally:
            conn.close()

    def test_guards(self):
        self.assertEqual(self.post()[0], 200)
        self.assertEqual(self.post(Authorization=None)[0], 401)
        self.assertEqual(self.post(Authorization="Bearer x")[0], 401)
        self.assertEqual(self.post(Origin="http://127.0.0.1:%d" % self.server.port)[0], 403)
        self.assertEqual(self.post(Host="evil.example:%d" % self.server.port)[0], 403)
        self.assertEqual(self.post(verb="GET", body=None)[0], 405)
        self.assertEqual(self.post(path="/")[0], 404)
        self.assertNotIn("Access-Control-Allow-Origin", self.post()[2])
        self.assertEqual(self.server.http.server_address[0], "127.0.0.1")

    def test_requests(self):
        status, body, _ = self.post(json.dumps({"id": "a", "method": "m", "params": {"名前": [1]}}).encode("utf-8"), X_Viewer_Client="ai")
        self.assertEqual((status, body["id"]), (200, "a"))
        self.assertEqual(body["result"], {"method": "m", "params": {"名前": [1]}, "client": "ai"})
        self.assertEqual(self.post(b"{")[1]["error"]["data"]["kind"], "parse")
        self.assertEqual(self.post(b'{"method":"m","params":{"a":NaN}}')[1]["error"]["data"]["kind"], "parse")
        self.assertEqual(self.post(b"[]")[1]["error"]["data"]["kind"], "invalid_request")

    def test_client(self):
        with self.assertRaises(mvc.NotRunning):
            mvc.connect()
        path = discovery.write(self.info)
        if os.name == "posix":
            self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        dead = discovery.write(dict(self.info, pid=1, port=9, active=5))    # 落ちたビューアのもの
        self.assertEqual([i["pid"] for i in discovery.read_all()], [1, os.getpid()])
        v = mvc.connect()
        self.assertEqual(v.nodes.find(name="a")["params"], {"name": "a"})
        self.assertEqual(v.call("scene.open", path="x.ma")["params"]["path"], os.path.abspath("x.ma"))
        with self.assertRaises(mvc.ViewerError) as cm:
            v.call("fail")
        self.assertEqual((cm.exception.kind, cm.exception.data["candidates"]), ("node_not_found", ["a"]))
        discovery.remove_dead(is_alive)
        self.assertFalse(os.path.exists(dead))
        self.assertTrue(os.path.exists(path))
        self.close()
        with self.assertRaises(mvc.NotRunning):
            v.call("x")

    def test_close_while_waiting(self):
        """返事を待っている間に終了しても、待っている側は打ち切られる"""
        got = []
        t = threading.Thread(target=lambda: got.append(self.server.call("slow", {}, "")))
        t.start()
        self.close()
        t.join(5)
        self.assertEqual(got[0]["error"]["data"]["kind"], "closed")


class ExtensionTest(unittest.TestCase):
    def test_mcpb(self):
        spec = importlib.util.spec_from_file_location("build_mcpb", os.path.join(ROOT, "packaging", "build_mcpb.py"))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        with zipfile.ZipFile(mod.build(os.path.join(tempfile.mkdtemp(prefix="mcpb_test_"), "a.mcpb"))) as z:
            manifest = json.loads(z.read("manifest.json"))
            self.assertEqual(manifest["version"], __version__)
            self.assertIn(manifest["server"]["entry_point"], z.namelist())
            self.assertIn(manifest["icon"], z.namelist())
            self.assertIn("look", [t["name"] for t in manifest["tools"]])


if __name__ == "__main__":
    unittest.main()
