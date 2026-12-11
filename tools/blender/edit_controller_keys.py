"""試作の確認用: .blend のボーンの位置のキーに値を足して保存する（Blender でアニメーターがコントローラーを動かした代わり）。

    python tools/blender/edit_controller_keys.py in.blend out.blend ボーン名 軸(0-2) 足す量
"""
import bpy, sys
bpy.ops.wm.open_mainfile(filepath=sys.argv[1])
obj = next(o for o in bpy.data.objects if o.type == "ARMATURE")
bone, idx, delta = sys.argv[3], int(sys.argv[4]), float(sys.argv[5])
path = f'pose.bones["{bone}"].location'
n = 0
from bpy_extras import anim_utils
cb = anim_utils.action_get_channelbag_for_slot(obj.animation_data.action, obj.animation_data.action_slot)
for fc in cb.fcurves:
    if fc.data_path == path and fc.array_index == idx:
        for k in fc.keyframe_points:
            k.co.y += delta; n += 1
        fc.update()
bpy.ops.wm.save_as_mainfile(filepath=sys.argv[2])
print("edited keys", n)
