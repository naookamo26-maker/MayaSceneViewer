// 試作の確認: Maya（ビューアの評価）→ Blender → Maya（テイクをリグに当てて評価）で、全ノードのワールド行列がどれだけ合うか。
//   node web_src/tools/blender/roundtrip_check.mjs scene.json pose.json [--expect edited.json]
//   1. Blender の姿勢（ベイク）と、ビューアの評価のずれ（Maya → Blender の再現）
//   2. Blender のコントローラーから作ったテイクを元のリグに当てて評価したものと、Blender の姿勢のずれ（Blender → Maya の再現）
import { readFileSync } from 'node:fs';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { decodeArray } from '../../src/animation.js';
import { evaluateWorlds } from './maya_to_blender.mjs';
import { applyTake, takeFromBlender } from './blender_to_take.mjs';

function diff(a, b) {
  const pa = new Vector3(), qa = new Quaternion(), sa = new Vector3();
  const pb = new Vector3(), qb = new Quaternion(), sb = new Vector3();
  a.decompose(pa, qa, sa); b.decompose(pb, qb, sb);
  const ang = 2 * Math.acos(Math.min(1, Math.abs(qa.dot(qb)))) * 180 / Math.PI;
  return { dp: pa.distanceTo(pb), da: ang, ds: sa.distanceTo(sb) };
}

export function compare(scene, worldsA, worldsB, nodeFilter = () => true) {
  let dp = 0, da = 0, ds = 0, worst = null;
  worldsA.forEach((wa, fi) => wa.forEach((m, ni) => {
    if (!m || !worldsB[fi][ni] || !nodeFilter(ni)) return;
    const d = diff(m, worldsB[fi][ni]);
    if (d.dp > dp) { dp = d.dp; worst = `${scene.nodes[ni].name} @${fi}`; }
    da = Math.max(da, d.da); ds = Math.max(ds, d.ds);
  }));
  return { dp, da, ds, worst };
}

export function poseWorlds(scene, pose) {
  const flat = decodeArray(pose.worlds);
  const k = new Map(pose.bones.map((p, i) => [p, i]));
  const nb = pose.bones.length;
  return pose.frames.map((_, fi) => scene.nodes.map((n) => {
    const j = k.get(n.path);
    return j === undefined ? null : new Matrix4().fromArray(flat.subarray((fi * nb + j) * 16, (fi * nb + j + 1) * 16));
  }));
}

export async function roundtrip(scene, pose) {
  const W0 = evaluateWorlds(scene, scene.animation, pose.frames).worlds;
  const Wb = poseWorlds(scene, pose);
  const { take, warnings } = takeFromBlender(scene, pose);
  const { animation, report } = await applyTake(scene, take);
  const W2 = evaluateWorlds(scene, animation, pose.frames).worlds;
  const size = Math.max(1e-6, ...W0[0].map((m) => new Vector3().setFromMatrixPosition(m).length()));
  return { size, toBlender: compare(scene, W0, Wb), back: compare(scene, Wb, W2), take, report, warnings, W0, Wb, W2 };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const scene = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const pose = JSON.parse(readFileSync(process.argv[3], 'utf8'));
  const r = await roundtrip(scene, pose);
  const fmt = (c) => `位置 ${c.dp.toExponential(2)}（シーンの大きさの ${(c.dp / r.size * 100).toFixed(4)}%）・回転 ${c.da.toFixed(4)}°・スケール ${c.ds.toExponential(2)}${c.worst ? `（最大: ${c.worst}）` : ''}`;
  console.log(`Maya → Blender: ${fmt(r.toBlender)}`);
  console.log(`Blender → Maya: ${fmt(r.back)}　当てた結び付け ${r.report.applied}・当たらない ${r.report.missed.length}`);
  for (const w of r.warnings) console.log(`  注意: ${w}`);
}
