"""試作: maya_to_blender.mjs の bake JSON から Blender のシーン（アーマチュア・メッシュ・スキン・キー）を組み立てて .blend に保存する。

    blender -b -P tools/blender/build_blender_scene.py -- bake.json out.blend
    （bpy モジュールなら: python tools/blender/build_blender_scene.py bake.json out.blend）

- Maya の DAG ノード（ジョイント・transform）をすべて 1 つのアーマチュアのボーンにする（親子もそのまま）。
  ボーンのレストはバインドポーズ（スキンのインフルエンスは skinCluster の .pm の逆行列）。
- 各フレームのワールド行列（ビューアの評価器で求めたもの）を、ボーンの loc・quat・scale のキーにする（ベイク）。
- メッシュは頂点グループ + アーマチュアのモディファイア。スキンのないメッシュは親 transform のボーンに 100% で付ける。
- Maya のコントローラー（テイクの結び付けの相手）はボーンのコレクション「controllers」、独自の属性はポーズボーンのカスタムプロパティ（キー付き）。
- アーマチュアのオブジェクトで、Maya の Y アップ・cm を Blender の Z アップ・m に直す（ボーンの中の値は Maya の単位・軸のまま）。
"""
import base64
import json
import math
import sys

import bpy
from mathutils import Matrix, Quaternion

UNIT_TO_M = {"mm": 0.001, "cm": 0.01, "m": 1.0, "km": 1000.0, "in": 0.0254, "ft": 0.3048, "yd": 0.9144, "mi": 1609.344}


def maya_matrix(a):
    """Maya の行ベクトル規約・行優先の 16 要素 → Blender（列ベクトル規約）の Matrix"""
    return Matrix([[a[j * 4 + i] for j in range(4)] for i in range(4)])


def normalized(m):
    loc, rot, _ = m.decompose()
    return Matrix.Translation(loc) @ rot.to_matrix().to_4x4()


def unique_names(nodes):
    used, out = set(), []
    for n in nodes:
        base = n["name"][:60] or "node"
        name, k = base, 1
        while name in used:
            name = f"{base[:56]}.{k:03d}"
            k += 1
        used.add(name)
        out.append(name)
    return out


def bone_lengths(nodes, rest):
    children = {}
    for i, n in enumerate(nodes):
        if n["parent"] >= 0:
            children.setdefault(n["parent"], []).append(i)
    heads = [m.to_translation() for m in rest]
    span = max((h.length for h in heads), default=1.0) or 1.0
    out = []
    for i in range(len(nodes)):
        ds = [(heads[c] - heads[i]).length for c in children.get(i, [])]
        ds = [d for d in ds if d > 1e-4]
        out.append(min(ds) if ds else span * 0.05)
    return [max(x, span * 0.01) for x in out]


def build(bake, out_path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    nodes = bake["nodes"]
    frames = bake["frames"]
    nn = len(nodes)
    raw = base64.b64decode(bake["worlds"]["data"])
    import array
    flat = array.array("f")
    flat.frombytes(raw)
    rest = [maya_matrix(n["rest"]) for n in nodes]
    names = unique_names(nodes)

    # --- アーマチュア ---
    arm = bpy.data.armatures.new("maya_rig")
    obj = bpy.data.objects.new(bake.get("source", {}).get("name", "maya_rig"), arm)
    scene.collection.objects.link(obj)
    if bake.get("upAxis", "y") == "y":
        obj.rotation_euler = (math.radians(90), 0, 0)
    obj.scale = (UNIT_TO_M.get(bake.get("linearUnit", "cm"), 0.01),) * 3
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    lengths = bone_lengths(nodes, rest)
    ebs = []
    for i, n in enumerate(nodes):
        eb = arm.edit_bones.new(names[i])
        eb.head = (0, 0, 0)
        eb.tail = (0, 1, 0)
        eb.matrix = normalized(rest[i])
        eb.length = lengths[i]
        eb.use_connect = False
        # Maya の segmentScaleCompensate は Blender の Inherit Scale「None」（回転・スケールは親のスケールを受けず、位置は受ける）
        eb.inherit_scale = "NONE" if n.get("ssc") else "FULL"
        ebs.append(eb)
    for i, n in enumerate(nodes):
        if n["parent"] >= 0:
            ebs[i].parent = ebs[n["parent"]]
    bpy.ops.object.mode_set(mode="OBJECT")
    ctrl_col = arm.collections.new("controllers")
    for i, n in enumerate(nodes):
        b = arm.bones[names[i]]
        b["maya_path"] = n["path"]
        b["maya_type"] = n["type"]
        if n["controller"]:
            ctrl_col.assign(b)
    # Blender が実際に持ったレスト（アーマチュア空間）。キーの計算はこれで行う（ロールの丸めなども含めて合う）
    R = [arm.bones[names[i]].matrix_local.copy() for i in range(nn)]
    Rinv = [m.inverted() for m in R]

    # --- キー（ベイク）---
    obj.animation_data_create()
    action = bpy.data.actions.new("maya_bake")
    obj.animation_data.action = action
    nf = len(frames)
    keys = {}  # (bone, path, index) → [f, v, f, v, ...]

    def put(bone, path, idx, f, v):
        keys.setdefault((bone, path, idx), []).extend((f, v))

    prev_q = [None] * nn
    for fi, f in enumerate(frames):
        P = []
        for i in range(nn):
            o = (fi * nn + i) * 16
            P.append(maya_matrix(flat[o:o + 16]))
        for i, n in enumerate(nodes):
            p = n["parent"]
            if p < 0:
                loc, q, sc = (Rinv[i] @ P[i]).decompose()
            else:
                offs = R[p].inverted() @ R[i]
                if n.get("ssc"):
                    # Blender の NONE: 回転・スケール = 正規化した親 @ offs @ basis、位置 = 親 @ offs @ basis の位置
                    pn = P[p].normalized()   # 各軸の長さを 1 に（Blender の normalize_m4 と同じ）
                    rs = ((pn @ offs).to_3x3().inverted() @ P[i].to_3x3())
                    loc = (P[p] @ offs).inverted() @ P[i].to_translation()
                    _, q, sc = rs.to_4x4().decompose()
                else:
                    loc, q, sc = (Rinv[i] @ R[p] @ P[p].inverted() @ P[i]).decompose()
            if prev_q[i] is not None and prev_q[i].dot(q) < 0:
                q.negate()
            prev_q[i] = q
            bp = f'pose.bones["{names[i]}"]'
            for k in range(3):
                put(names[i], bp + ".location", k, f, loc[k])
                put(names[i], bp + ".scale", k, f, sc[k])
            for k in range(4):
                put(names[i], bp + ".rotation_quaternion", k, f, q[k])
    for c in bake.get("custom", []):
        pb = obj.pose.bones[names[c["node"]]]
        pb[c["attr"]] = float(c["values"][0])
        for f, v in zip(frames, c["values"]):
            put(names[c["node"]], f'pose.bones["{names[c["node"]]}"]["{c["attr"]}"]', 0, f, v)
    for (bone, path, idx), co in keys.items():
        fc = action.fcurve_ensure_for_datablock(obj, path, index=idx, group_name=bone)
        fc.keyframe_points.add(len(co) // 2)
        fc.keyframe_points.foreach_set("co", co)
        fc.keyframe_points.foreach_set("interpolation", [bpy.types.Keyframe.bl_rna.properties["interpolation"].enum_items["LINEAR"].value] * (len(co) // 2))
        fc.update()
    for pb in obj.pose.bones:
        pb.rotation_mode = "QUATERNION"

    # --- メッシュ ---
    for m in bake.get("meshes", []):
        pos = m["positions"]
        verts = [tuple(pos[i:i + 3]) for i in range(0, len(pos), 3)]
        faces, o = [], 0
        for c in m["counts"]:
            faces.append(m["indices"][o:o + c])
            o += c
        me = bpy.data.meshes.new(m["name"])
        me.from_pydata(verts, [], faces)
        if m.get("uv"):
            uvl = me.uv_layers.new(name="map1")
            vals, ix = m["uv"]["values"], m["uv"]["indices"]
            for li, loop in enumerate(uvl.data):
                k = ix[li] if li < len(ix) else -1
                if k >= 0:
                    loop.uv = (vals[k * 2], vals[k * 2 + 1])
        me.update()
        mo = bpy.data.objects.new(m["name"].removesuffix("Shape") or m["name"], me)
        scene.collection.objects.link(mo)
        mo.parent = obj
        mo.hide_render = mo.hide_viewport = not m.get("visible", True)
        for g in m["groups"]:
            vg = mo.vertex_groups.get(names[g["node"]]) or mo.vertex_groups.new(name=names[g["node"]])
            for vi, w in zip(g["idx"], g["w"]):
                vg.add([vi], w, "REPLACE")
        mod = mo.modifiers.new("Armature", "ARMATURE")
        mod.object = obj

    scene.render.fps = int(round(bake.get("fps", 24)))
    scene.frame_start, scene.frame_end = int(frames[0]), int(frames[-1])
    scene["maya_source"] = json.dumps(bake.get("source", {}))
    scene["maya_take"] = json.dumps(bake.get("take")) if bake.get("take") else ""
    scene["maya_bone_names"] = json.dumps(names)
    bpy.ops.wm.save_as_mainfile(filepath=out_path)
    return obj


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
    with open(argv[0], encoding="utf-8") as fp:
        bake = json.load(fp)
    build(bake, argv[1])
    print(f"保存しました: {argv[1]}")
