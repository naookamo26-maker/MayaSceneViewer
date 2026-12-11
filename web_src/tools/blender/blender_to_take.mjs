// 試作: Blender の姿勢（dump_blender_pose.py の出力）を、Maya のリグのコントローラーのキー（テイク .msva）に戻す。
//   node web_src/tools/blender/blender_to_take.mjs scene.json pose.json -o take.msva [--json take.json]
// コントローラー = 組み立てたときのテイクの結び付けの相手。ボーンのワールド行列から親の空間のローカル行列を求め、
// ノードの回転順・jointOrient・rotateAxis・ピボット・offsetParentMatrix を使って Maya のチャンネルの値（移動・回転（度）・スケール）に分ける。
// キーは毎フレーム（リニア）。独自の属性はポーズボーンのカスタムプロパティの値。
import { readFileSync, writeFileSync } from 'node:fs';
import { Matrix4 } from 'three';
import { composeLocalMatrix, decodeArray, poseChannels } from '../../src/animation.js';
import { buildTakesFile } from '../../src/takeFile.js';
import { decodeTake, splitAnimation } from '../../src/takes.js';

const AX = { x: 0, y: 1, z: 2 };
const RO = ['xyz', 'yzx', 'zxy', 'xzy', 'yxz', 'zyx'];

/** ノードのチャンネルの材料（restNodes → animation.nodes → attrs の順） */
function restEntry(scene, ni) {
  const r = (scene.restNodes || []).find((e) => e.node === ni) || ((scene.animation && scene.animation.nodes) || []).find((e) => e.node === ni);
  if (r) return { ...r, ro: typeof r.ro === 'string' ? Math.max(0, RO.indexOf(r.ro)) : r.ro || 0 };
  const n = scene.nodes[ni], a = n.attrs || {};
  return { node: ni, joint: n.type === 'joint', ro: Math.max(0, RO.indexOf(a.ro || 'xyz')), t: a.t || [0, 0, 0], r: a.r || [0, 0, 0],
    s: a.s || [1, 1, 1], jo: n.type === 'joint' ? a.jo || null : null, ...(n.pivots || {}), opm: n.opm || null };
}

export function takeFromBlender(scene, pose) {
  const nodes = scene.nodes;
  const template = pose.take ? decodeTake(pose.take) : null;
  if (!template) throw new Error('.blend にテイクの型がありません（build_blender_scene.py で作ったものではない）');
  const frames = pose.frames;
  const pathIndex = new Map(nodes.map((n, i) => [n.path, i]));
  const boneIndex = new Map(pose.bones.map((p, k) => [p, k]));
  const flat = decodeArray(pose.worlds);
  const nb = pose.bones.length;
  const worldOf = (ni, fi) => {
    const k = boneIndex.get(nodes[ni].path);
    if (k === undefined) return null;
    return new Matrix4().fromArray(flat.subarray((fi * nb + k) * 16, (fi * nb + k + 1) * 16));
  };
  const warnings = [];
  const prevR = new Map();
  const memo = new Map();
  const channelsAt = (ni, fi) => {
    const key = `${ni}:${fi}`;
    if (memo.has(key)) return memo.get(key);
    const n = nodes[ni];
    const x = restEntry(scene, ni);
    const W = worldOf(ni, fi);
    if (!W) { memo.set(key, null); return null; }
    let L = W;
    if (n.parent >= 0 && n.inheritsTransform !== false) {
      const Wp = worldOf(n.parent, fi);
      if (Wp) L = Wp.invert().multiply(W);
    }
    let isScale = x.isScale || null;
    if (x.isNode >= 0) { const pc = channelsAt(x.isNode, fi); if (pc) isScale = pc.s; }
    if (prevR.has(ni)) x.r = prevR.get(ni);             // 前のフレームに近い角度を選ぶ（±180° の飛びを避ける）
    const D = composeLocalMatrix(x, isScale, new Matrix4()).invert().multiply(L);
    const c = poseChannels(x, isScale, D);
    prevR.set(ni, c.r);
    memo.set(key, c);
    return c;
  };
  const customOf = new Map((pose.custom || []).map((c) => [`${c.path}.${c.attr}`, c.values]));
  const curves = [], times = [], values = [], bindings = [];
  for (const b of template.bindings) {
    if (b.prop) { warnings.push(`${b.target}.${b.attr}: 表示などの属性は戻しません（試作）`); continue; }
    const ni = pathIndex.get(b.target);
    let vals = null, type = 'TU';
    const m = /^([trs])([xyz])$/.exec(b.attr);
    if (m && ni !== undefined) {
      type = m[1] === 't' ? 'TL' : m[1] === 'r' ? 'TA' : 'TU';
      vals = frames.map((_, fi) => { const c = channelsAt(ni, fi); return c ? c[m[1]][AX[m[2]]] : NaN; });
      if (vals.some(Number.isNaN)) vals = null;
    } else {
      vals = customOf.get(`${b.target}.${b.attr}`) || null;
    }
    if (!vals) { warnings.push(`${b.target}.${b.attr}: Blender に値がありません`); continue; }
    const offset = times.length;
    frames.forEach((f, i) => { times.push(f); values.push(vals[i]); });
    bindings.push({ target: b.target, attr: b.attr, ...(b.raw ? { raw: true } : {}), curve: curves.length });
    curves.push({ name: `${b.target.split('|').pop()}_${b.attr}`, type, offset, count: frames.length, tangent: 2, weighted: false, pre: 0, post: 0 });
  }
  const take = {
    ...template, name: `${template.name || 'take'} (Blender)`, source: { kind: 'blender', name: 'blender' },
    fps: pose.fps || template.fps, start: frames[0], end: frames[frames.length - 1], animStart: frames[0], animEnd: frames[frames.length - 1],
    curves, times: new Float32Array(times), values: new Float32Array(values),
    tangentTypes: new Uint8Array(times.length * 2).fill(2), fixedTangents: new Float32Array(0),
    bindings, nodes: [], warnings: [...(template.warnings || []), ...warnings],
  };
  return { take, warnings };
}

/** テイクをシーンに当てた animation（ビューアの［テイク］で選んだときと同じ） */
export async function applyTake(scene, take) {
  const { composeAnimation } = await import('../../src/takes.js');
  const ns = take.namespace || '';
  const { base } = splitAnimation(scene, ns);
  return composeAnimation(scene, base, [{ take, namespace: ns }]);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
  const outPath = opt('-o'), jsonPath = opt('--json');
  const scene = JSON.parse(readFileSync(args[0], 'utf8'));
  const pose = JSON.parse(readFileSync(args[1], 'utf8'));
  const { take, warnings } = takeFromBlender(scene, pose);
  if (outPath) writeFileSync(outPath, await buildTakesFile([take]));
  if (jsonPath) writeFileSync(jsonPath, JSON.stringify({ ...take, times: [...take.times], values: [...take.values], tangentTypes: [...take.tangentTypes], fixedTangents: [] }));
  console.log(`テイク: 結び付け ${take.bindings.length}・フレーム ${pose.frames.length}${outPath ? ` → ${outPath}` : ''}`);
  for (const w of warnings) console.log(`  注意: ${w}`);
}
