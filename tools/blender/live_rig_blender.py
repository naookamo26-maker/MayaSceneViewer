"""試作: Blender の中で Maya のリグを動かす（ライブのリグ）。

build_blender_scene.py で作った .blend のアーマチュアに、ビューアの評価器（web_src/tools/blender/live_rig.mjs を Node.js で起動）を
つなぐ。コントローラーのボーン（キーを付けるもの）の値を評価器に送り、返ってきた Maya のリグの評価結果で、ほかのボーン（ジョイント・
リグで動くノード）を動かす。フレームを変えたとき・コントローラーを動かしたときに呼ばれる（bpy.app.handlers）。

Blender の中で使う（テキストエディタで実行するなど）:
    import live_rig_blender as L
    L.start(bpy.data.objects["scene.ma"], "/path/scene.json")   # .ma を ma_viewer export した共通 JSON
    L.stop()

確かめる（背景で全フレームを評価して、元の評価とのずれと 1 フレームの時間を出す）:
    python tools/blender/live_rig_blender.py scene.blend scene.json bake.json
"""
import json
import os
import struct
import subprocess
import sys
import time

import bpy
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.join(HERE, "..", "..", "web_src", "tools", "blender", "live_rig.mjs")


def _quat_from_mats(m):
    """(N, 3, 3) の回転行列 → (N, 4) の四元数（w, x, y, z）"""
    n = m.shape[0]
    q = np.empty((n, 4))
    tr = m[:, 0, 0] + m[:, 1, 1] + m[:, 2, 2]
    for i in range(n):  # 分岐があるので素直に（ボーン数千本でも数 ms）
        a = m[i]
        if tr[i] > 0:
            s = np.sqrt(tr[i] + 1.0) * 2
            q[i] = (0.25 * s, (a[2, 1] - a[1, 2]) / s, (a[0, 2] - a[2, 0]) / s, (a[1, 0] - a[0, 1]) / s)
        elif a[0, 0] > a[1, 1] and a[0, 0] > a[2, 2]:
            s = np.sqrt(1.0 + a[0, 0] - a[1, 1] - a[2, 2]) * 2
            q[i] = ((a[2, 1] - a[1, 2]) / s, 0.25 * s, (a[0, 1] + a[1, 0]) / s, (a[0, 2] + a[2, 0]) / s)
        elif a[1, 1] > a[2, 2]:
            s = np.sqrt(1.0 + a[1, 1] - a[0, 0] - a[2, 2]) * 2
            q[i] = ((a[0, 2] - a[2, 0]) / s, (a[0, 1] + a[1, 0]) / s, 0.25 * s, (a[1, 2] + a[2, 1]) / s)
        else:
            s = np.sqrt(1.0 + a[2, 2] - a[0, 0] - a[1, 1]) * 2
            q[i] = ((a[1, 0] - a[0, 1]) / s, (a[0, 2] + a[2, 0]) / s, (a[1, 2] + a[2, 1]) / s, 0.25 * s)
    return q


def _mats_from_trs(loc, quat, scale):
    w, x, y, z = quat[:, 0], quat[:, 1], quat[:, 2], quat[:, 3]
    n = loc.shape[0]
    r = np.empty((n, 3, 3))
    r[:, 0, 0] = 1 - 2 * (y * y + z * z); r[:, 0, 1] = 2 * (x * y - z * w); r[:, 0, 2] = 2 * (x * z + y * w)
    r[:, 1, 0] = 2 * (x * y + z * w); r[:, 1, 1] = 1 - 2 * (x * x + z * z); r[:, 1, 2] = 2 * (y * z - x * w)
    r[:, 2, 0] = 2 * (x * z - y * w); r[:, 2, 1] = 2 * (y * z + x * w); r[:, 2, 2] = 1 - 2 * (x * x + y * y)
    m = np.zeros((n, 4, 4))
    m[:, :3, :3] = r * scale[:, None, :]
    m[:, :3, 3] = loc
    m[:, 3, 3] = 1
    return m


class LiveRig:
    def __init__(self, obj, scene_json, node="node"):
        self.obj = obj
        self.proc = subprocess.Popen([node, SERVER, scene_json], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        info = json.loads(self.proc.stdout.readline())
        self.info = info
        bones = obj.data.bones
        self.names = [b.name for b in bones]
        index = {b.get("maya_path"): i for i, b in enumerate(bones)}
        # サーバーのノードの番号 → ボーンの番号（バイク JSON と同じ並び。build_blender_scene.py が maya_bone_names に残す）
        order = json.loads(bpy.context.scene["maya_bone_names"])
        self.node_bone = np.array([self.names.index(n) for n in order])
        self.parent_node = np.array([order.index(bones[n].parent.name) if bones[n].parent else -1 for n in order])
        self.ctrl_nodes = np.array([order.index(bones[index[p]].name) for p in info["controllers"]], dtype=int)
        self.custom = [(bones[index[c["path"]]].name, c["attr"]) for c in info["custom"]]
        nn = len(order)
        R = np.array([np.array(bones[n].matrix_local) for n in order])           # レスト（アーマチュア空間）
        self.offs = np.array([np.linalg.inv(R[p]) @ R[i] if p >= 0 else R[i] for i, p in enumerate(self.parent_node)])
        self.offs_inv = np.linalg.inv(self.offs)
        self.none = np.array([bones[n].inherit_scale == "NONE" for n in order])
        is_ctrl = np.zeros(nn, bool)
        is_ctrl[self.ctrl_nodes] = True
        self.driven = np.where(~is_ctrl)[0]
        self.busy = False
        self.last_msg = None
        self.last_ms = {}

    def remove_driven_keys(self):
        """リグで動くボーンのキー（ベイク）を消す（コントローラーのキーだけを残す）"""
        from bpy_extras import anim_utils
        ad = self.obj.animation_data
        if not ad or not ad.action:
            return 0
        cb = anim_utils.action_get_channelbag_for_slot(ad.action, ad.action_slot)
        keep = {self.names[self.node_bone[i]] for i in self.ctrl_nodes}
        n = 0
        for fc in list(cb.fcurves):
            if fc.data_path.startswith('pose.bones["'):
                bone = fc.data_path.split('"')[1]
                if bone not in keep:
                    cb.fcurves.remove(fc)
                    n += 1
        return n

    def update(self, frame):
        if self.busy:
            return
        self.busy = True
        try:
            t0 = time.perf_counter()
            pb = self.obj.pose.bones
            nb = len(pb)
            loc = np.empty(nb * 3, np.float32); quat = np.empty(nb * 4, np.float32); sc = np.empty(nb * 3, np.float32)
            pb.foreach_get("location", loc); pb.foreach_get("rotation_quaternion", quat); pb.foreach_get("scale", sc)
            loc, quat, sc = loc.reshape(-1, 3), quat.reshape(-1, 4), sc.reshape(-1, 3)
            cb = self.node_bone[self.ctrl_nodes]
            basis = _mats_from_trs(loc[cb], quat[cb] / np.linalg.norm(quat[cb], axis=1)[:, None], sc[cb])
            M = self.offs[self.ctrl_nodes] @ basis                     # Maya のローカル行列（IS を除く。列ベクトル規約）
            payload = M.transpose(0, 2, 1).astype(np.float32).tobytes()   # Maya の行優先 = 列ベクトルの行列の転置
            payload += np.array([float(pb[b][a]) if a in pb[b] else 0.0 for b, a in self.custom], np.float32).tobytes()
            msg = struct.pack("<d", float(frame)) + payload
            if msg == self.last_msg:
                return   # 値が変わっていない（自分の書き込みで呼ばれたときなど）
            self.last_msg = msg
            t1 = time.perf_counter()
            self.proc.stdin.write(struct.pack("<i", len(msg)) + msg)
            self.proc.stdin.flush()
            n = struct.unpack("<i", self.proc.stdout.read(4))[0]
            data = self.proc.stdout.read(n)
            t2 = time.perf_counter()
            W = np.frombuffer(data, np.float32, len(data) // 4 - 1).reshape(-1, 4, 4).transpose(0, 2, 1).astype(np.float64)
            eval_ms = struct.unpack("<f", data[-4:])[0]
            # リグで動くボーンの matrix_basis（build_blender_scene.py のベイクと同じ式）
            d = self.driven
            p = self.parent_node[d]
            out = np.empty((len(d), 4, 4))
            root = p < 0
            out[root] = self.offs_inv[d[root]] @ W[d[root]]
            full = ~root & ~self.none[d]
            out[full] = self.offs_inv[d[full]] @ np.linalg.inv(W[p[full]]) @ W[d[full]]
            nonei = ~root & self.none[d]
            if nonei.any():
                Pp = W[p[nonei]].copy()
                Pp[:, :3, :3] /= np.linalg.norm(Pp[:, :3, :3], axis=1)[:, None, :]   # 各軸（列）の長さを 1 に
                rs = np.linalg.inv((Pp @ self.offs[d[nonei]])[:, :3, :3]) @ W[d[nonei]][:, :3, :3]
                lc = np.linalg.inv(W[p[nonei]] @ self.offs[d[nonei]]) @ W[d[nonei]][:, :, 3:4]
                o = np.zeros((nonei.sum(), 4, 4)); o[:, :3, :3] = rs; o[:, :3, 3] = lc[:, :3, 0]; o[:, 3, 3] = 1
                out[nonei] = o
            s = np.linalg.norm(out[:, :3, :3], axis=1)
            s[np.linalg.det(out[:, :3, :3]) < 0, 0] *= -1
            rot = out[:, :3, :3] / s[:, None, :]
            q = _quat_from_mats(rot)
            bi = self.node_bone[d]
            loc[bi] = out[:, :3, 3]; quat[bi] = q; sc[bi] = s
            pb.foreach_set("location", loc.ravel()); pb.foreach_set("rotation_quaternion", quat.ravel()); pb.foreach_set("scale", sc.ravel())
            self.obj.update_tag()
            t3 = time.perf_counter()
            self.last_ms = {"send": (t1 - t0) * 1e3, "server": (t2 - t1) * 1e3, "eval": eval_ms, "apply": (t3 - t2) * 1e3, "total": (t3 - t0) * 1e3}
        finally:
            self.busy = False

    def close(self):
        self.proc.stdin.close()
        self.proc.wait()


_live = None


def _on_frame(scene, depsgraph=None):
    if _live:
        _live.update(scene.frame_current)


def _on_depsgraph(scene, depsgraph):
    # コントローラーを動かしたとき（ポーズボーンの変更）に評価し直す。自分の書き込みでもう一度呼ばれるのは busy で防ぐ
    if _live and not _live.busy and any(u.id.original in (_live.obj, _live.obj.data) for u in depsgraph.updates):
        _live.update(scene.frame_current)


def start(obj, scene_json, node="node"):
    global _live
    stop()
    _live = LiveRig(obj, scene_json, node)
    for pb in obj.pose.bones:
        pb.rotation_mode = "QUATERNION"
    _live.remove_driven_keys()
    bpy.app.handlers.frame_change_post.append(_on_frame)
    bpy.app.handlers.depsgraph_update_post.append(_on_depsgraph)
    _live.update(bpy.context.scene.frame_current)
    return _live


def stop():
    global _live
    for h, f in ((bpy.app.handlers.frame_change_post, _on_frame), (bpy.app.handlers.depsgraph_update_post, _on_depsgraph)):
        while f in h:
            h.remove(f)
    if _live:
        _live.close()
        _live = None


def _check_handlers(blend, scene_json, ctrl_name, driven):
    """ハンドラーを登録して、フレームの変更とコントローラーの変更で評価し直されるか（背景で）"""
    bpy.ops.wm.open_mainfile(filepath=blend)
    sc = bpy.context.scene
    obj = next(o for o in sc.objects if o.type == "ARMATURE")
    live = start(obj, scene_json)
    out = []
    for f in (sc.frame_start, sc.frame_start + 10):
        sc.frame_set(f)
        bpy.context.view_layer.update()
        out.append(tuple(round(v, 4) for v in obj.pose.bones[driven].matrix.translation))
    ctrl = obj.pose.bones[ctrl_name]
    ctrl.location.x += 1.0
    bpy.context.view_layer.update()
    out.append(tuple(round(v, 4) for v in obj.pose.bones[driven].matrix.translation))
    stop()
    print(json.dumps({"bone": driven, "positions": out}))


def _check(blend, scene_json, bake_json):
    import base64
    bpy.ops.wm.open_mainfile(filepath=blend)
    with open(bake_json, encoding="utf-8") as fp:
        bake = json.load(fp)
    sc = bpy.context.scene
    obj = next(o for o in sc.objects if o.type == "ARMATURE")
    live = LiveRig(obj, scene_json)
    for pb in obj.pose.bones:
        pb.rotation_mode = "QUATERNION"
    removed = live.remove_driven_keys()
    flat = np.frombuffer(base64.b64decode(bake["worlds"]["data"]), np.float32)
    nn = len(bake["nodes"])
    order = json.loads(sc["maya_bone_names"])
    worst, times, deps = 0.0, [], []
    for fi, f in enumerate(bake["frames"]):
        a = time.perf_counter()
        sc.frame_set(f)                 # コントローラーのキーを評価（ハンドラーは使わず、直接呼ぶ）
        b = time.perf_counter()
        live.update(f)
        c = time.perf_counter()
        bpy.context.view_layer.update()  # 骨・メッシュの変形を評価し直す
        d = time.perf_counter()
        times.append(dict(live.last_ms, frame_set=(b - a) * 1e3, deform=(d - c) * 1e3, all=(d - a) * 1e3))
        want = flat[fi * nn * 16:(fi + 1) * nn * 16].reshape(nn, 4, 4)
        for i, name in enumerate(order):
            got = np.array(obj.pose.bones[name].matrix)[:3, 3]
            worst = max(worst, float(np.linalg.norm(got - want[i, 3, :3])))
    live.close()
    med = {k: float(np.median([t[k] for t in times[1:]])) for k in times[0]}
    print(json.dumps({"bones": nn, "controllers": len(live.ctrl_nodes), "removed_fcurves": removed, "max_position_error": worst,
                      "median_ms": {k: round(v, 3) for k, v in med.items()}, "fps_estimate": round(1000 / med["all"], 1)}, ensure_ascii=False))


if __name__ == "__main__":
    if sys.argv[1] == "--handlers":
        _check_handlers(*sys.argv[2:6])
    else:
        _check(*sys.argv[1:4])
