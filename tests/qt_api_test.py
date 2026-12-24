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


def same_image(a, b, tolerance=24):
    """見た目が同じか。開いた直後は、小さなジョイントの縁の色がごくわずかに変わることがある（ソフトウェアの描画で 40 画素・12/255 まで）"""
    from PySide6.QtGui import QImage
    x, y = (bytes(QImage.fromData(base64.b64decode(d)).convertToFormat(QImage.Format.Format_RGB888).constBits()) for d in (a, b))
    return len(x) == len(y) and max(abs(p - q) for p, q in zip(x, y)) <= tolerance


def raw(info, body, **headers):
    conn = http.client.HTTPConnection("127.0.0.1", info["port"], timeout=10)
    h = {"Authorization": "Bearer " + info["token"], "Content-Type": "application/json"}
    h.update({k.replace("_", "-"): v for k, v in headers.items()})
    conn.request("POST", "/rpc", body, {k: v for k, v in h.items() if v is not None})
    r = conn.getresponse()
    return r.status, json.loads(r.read().decode("utf-8"))


# 足が 10〜30 フレームで床（高さ 1 以下）に着き、そのうち 16〜20 フレームだけ X に滑る。anim は「ノード.属性」→ [(フレーム, 値)]
WALK = {"foot.tx": [(1, 0), (10, 10), (16, 10), (20, 14), (30, 14), (40, 30)],
        "foot.ty": [(1, 8), (10, 0.5), (30, 0.5), (40, 8)],
        "body.rz": [(1, 0), (40, 390)]}


def write_ma(path, anim):
    lines = ['//Maya ASCII 2025 scene', 'requires maya "2025";', 'currentUnit -l centimeter -a degree -t film;',
             'createNode transform -n "root";', 'createNode joint -n "body" -p "root";', '\tsetAttr ".t" -type "double3" 0 20 0 ;',
             'createNode joint -n "foot" -p "root";', 'createNode joint -n "hand" -p "body";', '\tsetAttr ".t" -type "double3" 5 0 0 ;']
    for i, (plug, keys) in enumerate(anim.items()):
        attr = plug.split(".")[1]
        lines += ['createNode animCurveT%s -n "c%d";' % ("A" if attr[0] == "r" else "L", i), '\tsetAttr ".tan" 2;',
                  '\tsetAttr -s %d ".ktv[0:%d]" %s;' % (len(keys), len(keys) - 1, " ".join("%g %g" % k for k in keys)),
                  'connectAttr "c%d.o" "%s";' % (i, plug)]
    lines += ['createNode script -n "conf";', '\tsetAttr ".b" -type "string" "playbackOptions -min 1 -max 40 -ast 1 -aet 40 ";', '\tsetAttr ".st" 6;']
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    return path


def measure(v, win, gui):
    """測る・示す: rig.sample・anim.keys・skin.weights・marks"""
    v.scene.open(path=write_ma(os.path.join(TMP, "walk.ma"), WALK))
    before, img0 = v.state.get(), v.image.capture(width=320, height=240)["data"]
    r = v.rig.sample(measures=[{"id": "h", "type": "position", "of": "foot", "axis": "y"}, {"id": "slide", "type": "speed", "of": "foot", "axis": "xz"},
                               {"id": "p", "type": "position", "of": "foot"}, {"id": "rz", "type": "channel", "of": "body", "attr": "rz"},
                               {"id": "d", "type": "distance", "of": "foot", "to": "body"},
                               {"id": "a", "type": "angle", "of": [0, 0, 0], "from": [1, 0, 0], "to": "body"}],
                     where=[{"measure": "h", "below": 1}, {"measure": "slide", "above": 1}], min_frames=2)
    m = {x["id"]: x for x in r["measures"]}
    check([(x["start"], x["end"]) for x in r["intervals"]] == [(17, 20)] and abs(r["intervals"][0]["slide"]["max"] - 24) < 1e-3,
          "足滑りの区間だけを見つける: %s" % r["intervals"])
    check(m["h"]["min"]["frame"] == 10 and abs(m["h"]["min"]["value"] - 0.5) < 1e-4 and abs(m["rz"]["last"] - 390) < 1e-3 and abs(m["a"]["last"] - 90) < 1e-3,
          "高さ・値（360 度を超えても続く）・角度")
    where = v.nodes.get(nodes="foot", frame=18)["nodes"][0]["world"]["position"]
    at = r["at"].index(18)
    check(all(abs(a - b) < 1e-3 for a, b in zip(m["p"]["values"][at], where)), "画面の値と同じ: %s" % where)
    check(v.state.get() == before and same_image(v.image.capture(width=320, height=240)["data"], img0), "測っても、画面は変わらない")
    check(not v.app.info()["load"].get("error") and gui(lambda: win.a_undo.isEnabled()) is False, "測っても、元に戻す履歴は増えない")
    check("values" not in v.rig.sample(measures=[{"type": "position", "of": "foot"}], values=False)["measures"][0], "まとめだけを返す")
    fails("invalid_params", lambda: v.rig.sample(measures=[{"type": "position", "of": "foot"}], where=[{"measure": "x", "above": 1}]), "ない測り方の条件")
    fails("invalid_params", lambda: v.rig.sample(measures=[{"type": "distance", "of": "foot"}]), "足りない引数")

    k = v.anim.keys(nodes=["foot"], attrs=["tx"], range=[10, 20])["curves"]
    check(len(k) == 1 and [x[:2] for x in k[0]["keys"]] == [[10, 10], [16, 10], [20, 14]] and k[0]["keys"][0][2] == "linear" and k[0]["count"] == 6, "キーを返す: %s" % k)

    r = v.marks.set(title="足滑り", items=[{"type": "path", "at": "foot", "label": "足"}, {"type": "point", "at": "foot", "frame": 18, "label": "滑り 24/秒", "note": "説明"},
                                          {"type": "line", "from": "foot", "to": "body"}])
    check(r["count"] == 3 and v.image.capture(width=320, height=240)["data"] != img0, "印は画像にも写る")
    fails("node_not_found", lambda: v.marks.set(items=[{"type": "point", "at": "foot"}, {"type": "point", "at": "nai"}]), "誤りがあれば")
    ui = js(gui, win, "(()=>{const e=document.getElementById('marks-panel');return JSON.stringify({n:e.querySelectorAll('li').length,t:e.textContent})})()")
    check(ui["n"] == 3 and "足滑り" in ui["t"] and "18 f" in ui["t"], "前の印は残り、一覧に出る: %s" % ui)
    js(gui, win, "document.querySelectorAll('#marks-panel li button')[1].click()")
    st = v.state.get()
    check(st["frame"] == 18 and st["selection"] == ["|root|foot"], "一覧をクリックすると、そのフレームとノードへ移る")
    js(gui, win, "document.querySelector('#api-panel [data-act=restore]').click()")
    check(js(gui, win, "document.getElementById('marks-panel').hidden") is True and v.marks.clear()["cleared"] == 0, "操作の前に戻すと、印も消える")

    v.scene.open(path=SAMPLE("sample_arm.ma"))
    mesh = [n["path"] for n in v.nodes.find(type="mesh")["nodes"] if v.nodes.get(nodes=n["path"])["nodes"][0]["meshes"][0].get("skin")][0]
    w = v.skin.weights(mesh=mesh)
    check(w["influences"] and w["problems"]["no_weight"] >= 0, "ウェイトのまとめ: %s" % w["influences"][0])
    one = v.skin.weights(mesh=mesh, joint=w["influences"][0]["joint"], limit=3)
    vs = [x[0] for x in one["weights"]]
    got = v.skin.weights(mesh=mesh, vertices=vs)["weights"][0]
    check(one["influenced"] == w["influences"][0]["vertices"] and abs(sum(x["weight"] for x in got["weights"]) - 1) < 1e-3, "ジョイント・頂点ごとのウェイト")
    check(v.marks.set(items=[{"type": "vertices", "mesh": mesh, "vertices": vs, "values": [0, 0.5, 1]}])["count"] == 1, "頂点に色を付ける")
    fails("no_animation", lambda: v.rig.sample(measures=[{"type": "position", "of": mesh}]), "アニメーションがない")


def takes(v, win, gui):
    """直す案を作る: takes.*・scene.export・history"""
    path = write_ma(os.path.join(TMP, "walk2.ma"), WALK)
    src = open(path, encoding="utf-8").read()
    v.scene.open(path=path)
    slide = {"id": "x", "type": "position", "of": "foot", "axis": "x"}

    def xs(take=None, of="foot", axis="x", frames=(5, 12, 16, 20, 30, 38)):
        return v.rig.sample(measures=[dict(slide, of=of, axis=axis)], frames=list(frames), take=take)["measures"][0]["values"]
    before, img0, old = v.state.get(), v.image.capture(width=320, height=240)["data"], xs()

    r = v.takes.create(name="足を止める", edits=[{"op": "pin", "node": "foot", "range": [10, 30], "axis": "xz", "blend": 2}])
    new = xs(r["index"])
    check(r["index"] == 0 and r["name"] == "足を止める" and abs(r["pinned"][0]["drift_before"] - 4) < 1e-3 and r["pinned"][0]["drift_after"] < 1e-3, "足を止めた案を作る: %s" % r["pinned"])
    check(new[1:5] == [10] * 4 and abs(new[0] - old[0]) < 1e-3 and abs(new[5] - old[5]) < 1e-3, "範囲の中は止まり、外は元のまま: %s → %s" % (old, new))
    check(v.state.get() == before and xs() == old and gui(lambda: win.a_undo.isEnabled()) is False, "作っても、表示の状態・元のアニメーション・履歴は変わらない")
    check(same_image(v.image.capture(width=320, height=240)["data"], img0), "作っても、画面は変わらない")
    h = v.takes.create(edits=[{"op": "pin", "node": "hand", "range": [5, 20], "at": 8}])
    check(h["pinned"][0]["drift_before"] > 1 and h["pinned"][0]["drift_after"] < 0.01 and h["name"] == "シーン 案", "親が回っていても、キーのないノードを止められる: %s" % h["pinned"])
    check(v.takes.list()["active"] == -1 and [t["name"] for t in v.takes.list()["takes"]] == ["足を止める", "シーン 案"], "テイクの一覧")

    r2 = v.takes.create(base=0, replace=1, show=True, name="足を止める", edits=[
        {"op": "offset", "node": "foot", "attrs": ["ty"], "value": 1}, {"op": "hold", "node": "body", "attrs": ["rz"], "range": [10, 20], "blend": 2},
        {"op": "set", "node": "hand", "attr": "rx", "keys": [[1, 0], [40, 90]], "tangent": "linear"}])
    st = v.state.get()
    check(r2["index"] == 1 and r2["name"] == "足を止める 2" and r2["base"] == "足を止める" and st["takes"]["active"] == 1, "案を元に作り直し、画面に出す")
    k = v.anim.keys(nodes=["hand", "body"], take=1)["curves"]
    rz = [x[:2] for x in next(c for c in k if c["attr"] == "rz")["keys"]]
    check(abs(xs(1, axis="y")[1] - 1.5) < 1e-3 and xs(1)[1:5] == [10] * 4 and [x[0] for x in rz] == [1, 8, 10, 20, 22, 40] and rz[2][1] == rz[3][1], "値を足す・同じ値にする・前の案の直しも残る: %s" % rz)
    check([x[:2] for x in next(c for c in k if c["attr"] == "rx")["keys"]] == [[1, 0], [40, 90]], "キーのなかった属性に、キーを置く")
    v.session.restore()
    check(v.state.get()["takes"]["active"] == -1 and xs() == old, "操作の前に戻すと、元のアニメーションに戻る（案は一覧に残る）")

    n = len(v.takes.list()["takes"])
    e = fails("invalid_params", lambda: v.takes.create(edits=[{"op": "hold", "node": "foot", "attrs": ["tx"]}]), "範囲のない hold")
    check(e is not None and "range" in e.data["param"], "どの項目かが分かる")
    fails("invalid_params", lambda: v.takes.create(edits=[{"op": "offset", "node": "foot", "attrs": ["tx"], "value": 1}, {"op": "delete", "node": "foot", "attrs": ["tx"], "range": [0, 99]}]), "キーがなくなる直し方")
    fails("invalid_params", lambda: v.takes.create(edits=[{"op": "smooth", "node": "root"}]), "キーのないノード")
    fails("invalid_params", lambda: v.takes.create(edits=[{"op": "offset", "node": "foot", "attrs": ["nai"], "value": 1}]), "ない属性")
    fails("node_not_found", lambda: v.takes.create(edits=[{"op": "smooth", "node": "nai"}]), "ないノード")
    check(len(v.takes.list()["takes"]) == n, "誤りがあれば、何も作らない")

    out = os.path.join(TMP, "fix.msva")
    r = v.takes.export(path=out, takes=[0])
    check(r["takes"] == ["足を止める"] and os.path.getsize(out) == r["bytes"] and "data" not in r, "テイクを書き出す")
    fails("file_exists", lambda: v.takes.export(path=out), "同じ名前のファイルは、上書きしない")
    msv = os.path.join(TMP, "fix.msv")
    r = v.scene.export(path=msv, view=True)
    check(r["takes"] == 2 and r["view"] and os.path.getsize(msv) == r["bytes"], "シーンとテイクを .msv に書き出す")
    fails("invalid_params", lambda: v.scene.export(path=out), "拡張子が違う")
    check([len(v.takes.remove(takes=[1])["takes"]), len(v.takes.remove(takes=0)["takes"])] == [1, 0], "一覧から消す")
    fails("invalid_params", lambda: v.takes.create(replace=0, edits=[{"op": "smooth", "node": "foot"}]), "ない番号")
    r = v.takes.add(path=out)
    check(r["added"] == 1 and max(abs(a - b) for a, b in zip(xs(0), new)) < 1e-4, "書き出したテイクを足すと、同じ動き")
    fails("load_failed", lambda: v.takes.add(path=out), "同じファイルは 2 回足さない")
    fails("invalid_params", lambda: v.takes.create(replace=0, edits=[{"op": "smooth", "node": "foot"}]), "利用者のテイクは置き換えない")
    fails("load_failed", lambda: v.takes.add(path=SAMPLE("sample_arm.ma")), "アニメーションのないファイル")
    fails("invalid_params", lambda: v.takes.add(path=path), "開いているシーン自身")

    v.state.set(poses=[{"path": "body", "r": [0, 30, 0]}])
    p = v.takes.create(edits=[{"op": "pin", "node": "foot", "range": [10, 30], "axis": "xz", "blend": 2}])
    check(max(abs(a - b) for a, b in zip(xs(p["index"]), new)) < 1e-4 and len(v.state.get()["poses"]) == 1, "ポーズ確認で動かした分は、案に入らない（表示には残る）")
    u = v.history.undo()
    check(u["done"] and u["label"] and v.state.get()["poses"] == [] and v.history.redo()["done"] and len(v.state.get()["poses"]) == 1, "元に戻す・やり直す")
    check(v.scene.open(path=msv)["takes"] and xs(0)[1:5] == [10] * 4, "書き出した .msv を開くと、案も入っている")
    check(open(path, encoding="utf-8").read() == src, "元のファイルは変わらない")

    # アニメーションレイヤーを通して動いているもの・リグの接続で動いているもの・アニメーションのないシーン
    v.scene.open(path=SAMPLE("ik_sample.ma"))
    fails("not_keyable", lambda: v.takes.create(edits=[{"op": "set", "node": "q_jnt", "attr": "rx", "value": 10}]), "リグの接続で動くジョイントには、キーを打てない")
    fails("not_keyable", lambda: v.takes.create(edits=[{"op": "set", "node": "rp4_b", "attr": "rz", "value": 10}]), "IK で動くジョイントにも、キーを打てない")
    fails("not_maya", lambda: v.scene.open_maya(), "Maya の外")
    v.scene.open(path=SAMPLE("rig6_sample.ma"))
    layered = {"id": "a", "type": "channel", "of": "lay_jnt", "attr": "rx"}
    old = v.rig.sample(measures=[layered])["measures"][0]["values"]
    r = v.takes.create(edits=[{"op": "offset", "node": "lay_jnt", "attrs": ["rx"], "value": 5}])
    new = v.rig.sample(measures=[layered], take=r["index"])["measures"][0]["values"]
    check(max(abs(b - a - 5) for a, b in zip(old, new)) < 1e-2 and "レイヤー" in r["notes"][0], "レイヤーを通して動く属性は、キーに焼き込んでから直す")
    v.scene.open(path=SAMPLE("sample_arm.ma"))
    j = v.nodes.find(type="joint")["nodes"][1]["path"]
    r = v.takes.create(name="新しい動き", show=True, edits=[{"op": "set", "node": j, "attr": "rz", "keys": [[1, 0], [24, 45]]}])
    check(r["frames"] == [1, 24] and v.state.get()["takes"]["active"] == 0, "アニメーションのないシーンにも、動きを付けられる")
    val = v.rig.sample(measures=[{"type": "channel", "of": j, "attr": "rz"}], frames=[24])["measures"][0]["values"][0]
    check(abs(val - 45) < 1e-3, "付けた動きになる（%s）" % val)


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
    check(png_size(base64.b64decode(img["data"])) == (200, 150) and img["frame"] == 5, "指定した大きさの画像")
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

    measure(v, win, gui)
    takes(v, win, gui)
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
