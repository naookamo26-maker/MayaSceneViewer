"""試作: build_blender_scene.py で作った .blend（Blender で編集したあとのもの）から、フレームごとのボーンの姿勢を書き出す。

    blender -b in.blend -P tools/blender/dump_blender_pose.py -- pose.json
    （bpy モジュールなら: python tools/blender/dump_blender_pose.py in.blend pose.json）

出力: { frames, bones: [Maya のパス…], worlds: { float32 base64 }（フレーム × ボーン × 16。Maya の行ベクトル規約・行優先、
Maya の単位・軸のワールド = アーマチュア空間）, custom: [{ path, attr, values }], take: 組み立てたときのテイクの型 }
Blender で足したボーン（maya_path のないもの）は書き出さない。Blender の制約・IK・ドライバーで動くボーンも、評価した姿勢を書き出す。
"""
import array
import base64
import json
import sys

import bpy

TRS_KEYS = {"location", "rotation_quaternion", "rotation_euler", "scale"}


def maya_array(m):
    return [m[i][j] for j in range(4) for i in range(4)]


def dump(out_path):
    scene = bpy.context.scene
    obj = next(o for o in scene.objects if o.type == "ARMATURE" and any("maya_path" in b for b in o.data.bones))
    bones = [b for b in obj.data.bones if "maya_path" in b]
    custom = []
    for b in bones:
        pb = obj.pose.bones[b.name]
        for k in pb.keys():
            if k not in TRS_KEYS and isinstance(pb[k], (int, float)):
                custom.append({"bone": b.name, "path": b["maya_path"], "attr": k, "values": []})
    frames = list(range(scene.frame_start, scene.frame_end + 1))
    flat = array.array("f")
    for f in frames:
        scene.frame_set(f)
        for b in bones:
            flat.extend(maya_array(obj.pose.bones[b.name].matrix))
        for c in custom:
            c["values"].append(float(obj.pose.bones[c["bone"]][c["attr"]]))
    out = {
        "format": "maya-scene-viewer-blender-pose", "version": 1,
        "frames": frames, "fps": scene.render.fps / scene.render.fps_base,
        "bones": [b["maya_path"] for b in bones],
        "worlds": {"dtype": "float32", "count": len(flat), "data": base64.b64encode(flat.tobytes()).decode()},
        "custom": [{"path": c["path"], "attr": c["attr"], "values": c["values"]} for c in custom],
        "take": json.loads(scene["maya_take"]) if scene.get("maya_take") else None,
    }
    with open(out_path, "w", encoding="utf-8") as fp:
        json.dump(out, fp)


if __name__ == "__main__":
    if "--" in sys.argv:
        dump(sys.argv[sys.argv.index("--") + 1])
    else:
        bpy.ops.wm.open_mainfile(filepath=sys.argv[1])
        dump(sys.argv[2])
    print("書き出しました")
