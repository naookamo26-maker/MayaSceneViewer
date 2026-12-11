"""試作の確認: Blender のアーマチュアで変形したメッシュの頂点と、Maya の式（Σ w · 姿勢 · バインド行列⁻¹ · 頂点）で求めた頂点のずれ。

    python tools/blender/check_skin.py scene.blend bake.json [blender]
    （3 つ目を付けると、姿勢に Blender のボーンの姿勢を使う。付けなければビューアの評価のワールド行列）
スキンのないメッシュ（親のボーンに 100% で付けたもの）は、レストのスケールの扱いが違うため参考値。
"""
import bpy, sys, json, base64, array
from mathutils import Matrix, Vector
bake = json.load(open(sys.argv[2]))
bpy.ops.wm.open_mainfile(filepath=sys.argv[1])
sc = bpy.context.scene
def mm(a): return Matrix([[a[j*4+i] for j in range(4)] for i in range(4)])
flat = array.array('f'); flat.frombytes(base64.b64decode(bake['worlds']['data']))
nn = len(bake['nodes']); rest = [mm(n['rest']) for n in bake['nodes']]
worst = {}
for fi, f in enumerate(bake['frames']):
    if fi % 5: continue
    sc.frame_set(f)
    dg = bpy.context.evaluated_depsgraph_get()
    arm = next(o for o in sc.objects if o.type=="ARMATURE"); names=json.loads(sc["maya_bone_names"])
    P = [arm.pose.bones[names[i]].matrix.copy() for i in range(nn)] if len(sys.argv)>3 else [mm(flat[(fi*nn+i)*16:(fi*nn+i+1)*16]) for i in range(nn)]
    for m in bake['meshes']:
        ob = bpy.data.objects[m['name'].removesuffix('Shape')]
        ev = ob.evaluated_get(dg).to_mesh()
        pos = m['positions']; nv = len(pos)//3
        acc = [Vector() for _ in range(nv)]
        for g in m['groups']:
            M = P[g['node']] @ rest[g['node']].inverted()
            for vi, w in zip(g['idx'], g['w']):
                acc[vi] += w * (M @ Vector(pos[vi*3:vi*3+3]))
        for vi in range(nv):
            worst[m['name']] = max(worst.get(m['name'],0), (ev.vertices[vi].co - acc[vi]).length)
        ob.evaluated_get(dg).to_mesh_clear()
print("max vertex error (Maya units):", worst)
