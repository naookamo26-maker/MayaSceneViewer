// 試作の確認: ライブのリグ（live_rig.mjs）に元のアニメーションのコントローラーの値を入れて評価すると、元の評価と同じになるか。速さも測る。
//   node web_src/tools/blender/live_rig_check.mjs scene.json
import { readFileSync } from 'node:fs';
import { Matrix4, Vector3 } from 'three';
import { AnimationClip } from '../../src/animation.js';
import { RigEvaluator } from '../../src/rig.js';
import { LiveRig } from './live_rig.mjs';

const scene = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const t0 = performance.now();
const live = new LiveRig(scene);
const setupMs = performance.now() - t0;
const nodes = scene.nodes;
const statics = nodes.map((n) => new Matrix4().fromArray(n.matrix));
const rig = new RigEvaluator(new AnimationClip(scene.animation), nodes, (ni) => statics[ni]);
rig.playbackLimit = 0;
const nc = live.controllers.length;
let worst = 0, worstAt = '', ms = [];
const custVals = (f) => live.custom.map((c) => {
  const ch = rig.clip; // 独自の属性: 元のカーブの値（グラフの入力のカーブ）
  const g = (scene.animation.graph || []).find((x) => x.dag === c.node);
  const src = g && g.inputs && g.inputs[c.attr];
  return src && src.curve !== undefined ? evaluateAt(src.curve, f) : (g && g.attrs && g.attrs[c.attr]) || 0;
});
import { evaluateCurve } from '../../src/animation.js';
const evaluateAt = (ci, f) => evaluateCurve(rig.clip.curves[ci], f);
for (let f = Math.round(scene.animation.start); f <= Math.round(scene.animation.end); f++) {
  const mats = rig.evaluate(f);
  const W = [];
  nodes.forEach((n, i) => { const L = mats.get(i) || statics[i]; W[i] = n.parent >= 0 && n.inheritsTransform !== false ? W[n.parent].clone().multiply(L) : L.clone(); });
  const ctl = new Float32Array(nc * 16);
  live.controllers.forEach((ni, i) => ctl.set((mats.get(ni) || statics[ni]).elements, i * 16));
  const a = performance.now();
  live.setControls(ctl, custVals(f));
  const w = live.evaluate(f);
  ms.push(performance.now() - a);
  nodes.forEach((n, i) => {
    const p = new Vector3().setFromMatrixPosition(W[i]), q = new Vector3(w[i * 16 + 12], w[i * 16 + 13], w[i * 16 + 14]);
    const d = p.distanceTo(q);
    if (d > worst) { worst = d; worstAt = `${n.name} @${f}`; }
  });
}
ms.sort((a, b) => a - b);
console.log(`ノード ${nodes.length}・コントローラー ${nc}・独自の属性 ${live.custom.length}・当たらない ${live.report.missed.length}`);
console.log(`元の評価とのずれ（位置の最大）: ${worst.toExponential(2)} ${worstAt}`);
console.log(`準備 ${setupMs.toFixed(0)} ms・1 フレーム 中央値 ${ms[ms.length >> 1].toFixed(2)} ms・最大 ${ms[ms.length - 1].toFixed(2)} ms`);
