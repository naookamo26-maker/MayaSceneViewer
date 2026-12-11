// 試作: Blender から使う「ライブのリグ」。Blender のコントローラーの値を受け取り、ビューアの評価器で Maya のリグを評価して、
// 全ノードのワールド行列を返す（Blender の中で、コントローラーを動かすと骨・メッシュがついてくるようにする）。
//
//   サーバー: node web_src/tools/blender/live_rig.mjs scene.json
//     起動すると 1 行の JSON（コントローラーの一覧など）を標準出力に書き、以降はバイナリでやりとりする:
//       要求: [Int32 バイト数][Float64 フレーム][Float32 × 16 × コントローラー数（Maya のローカル行列。下記）][Float32 × 独自の属性の数]
//       応答: [Int32 バイト数][Float32 × 16 × ノード数（ワールド行列。Maya の行優先）][Float32 評価の時間（ms）]
//
// コントローラーのローカル行列は、segmentScaleCompensate の親のスケールの打ち消し（IS）を除いたもの（Blender のボーンの
// レストの親からの相対 · matrix_basis と同じ値）。これを Maya のチャンネルの値（移動・回転・スケール）に分けて、
// コントローラーのチャンネルを動かす「ライブのカーブ」の値にする（ほかのリグの計算はビューアのまま）。
import { readFileSync } from 'node:fs';
import { Matrix4 } from 'three';
import { AnimationClip, composeLocalMatrix, poseChannels } from '../../src/animation.js';
import { RigEvaluator } from '../../src/rig.js';
import { composeAnimation, splitAnimation, takeNamespaces } from '../../src/takes.js';

const TRS = ['tx', 'ty', 'tz', 'rx', 'ry', 'rz', 'sx', 'sy', 'sz'];
const RO = ['xyz', 'yzx', 'zxy', 'xzy', 'yxz', 'zyx'];

function restEntry(scene, ni) {
  const r = (scene.restNodes || []).find((e) => e.node === ni) || ((scene.animation && scene.animation.nodes) || []).find((e) => e.node === ni);
  if (r) return { ...r, ro: typeof r.ro === 'string' ? Math.max(0, RO.indexOf(r.ro)) : r.ro || 0 };
  const n = scene.nodes[ni], a = n.attrs || {};
  return { node: ni, joint: n.type === 'joint', ro: Math.max(0, RO.indexOf(a.ro || 'xyz')), t: a.t || [0, 0, 0], r: a.r || [0, 0, 0],
    s: a.s || [1, 1, 1], jo: n.type === 'joint' ? a.jo || null : null, ...(n.pivots || {}), opm: n.opm || null };
}

/** コントローラー（アニメーターが動かすノード）: テイクの相手と、リグの入力元で、移動・回転・スケールがリグで決まらないもの */
export function findControllers(scene) {
  const nodes = scene.nodes;
  const anim = scene.animation;
  const nss = takeNamespaces(scene);
  const ns = nss.includes('') ? '' : nss[0] || '';
  const { take } = splitAnimation(scene, ns, { name: 'live' });
  const pathIndex = new Map(nodes.map((n, i) => [n.path, i]));
  const set = new Set();
  const custom = [];
  for (const b of (take && take.bindings) || []) {
    const ni = pathIndex.get(b.target);
    if (ni === undefined || b.prop) continue;
    set.add(ni);
    if (!TRS.includes(b.attr) && !custom.some((c) => c.node === ni && c.attr === b.attr)) custom.push({ node: ni, attr: b.attr, raw: !!b.raw });
  }
  const statics = nodes.map((n) => new Matrix4().fromArray(n.matrix));
  const rig = new RigEvaluator(new AnimationClip(anim), nodes, (ni) => statics[ni]);
  const driven = new Set();
  for (const g of anim.graph || []) {
    if (g.dag < 0) continue;
    if (Object.keys(g.inputs || {}).some((k) => /^(t|r|s)[xyz]?$/.test(k) && !(g.inputs[k] && g.inputs[k].curve !== undefined))) driven.add(g.dag);
  }
  for (const d of anim.fallback || []) driven.add(d.node);
  for (const ni of rig.directDrivers) if (nodes[ni].type !== 'joint' && !driven.has(ni) && nodes[ni].type !== 'ikHandle') set.add(ni);
  return { ns, take, controllers: [...set].sort((a, b) => a - b), custom };
}

export class LiveRig {
  constructor(scene) {
    this.scene = scene;
    const nodes = scene.nodes;
    const { ns, take, controllers, custom } = findControllers(scene);
    this.controllers = controllers;
    this.custom = custom;
    this.entries = controllers.map((ni) => restEntry(scene, ni));
    // ライブのテイク: コントローラーの移動・回転・スケール 9 本と独自の属性を、値を書き換えられるカーブ（キー 2 つ・同じ値）に結ぶ
    const curves = [], times = [], values = [], bindings = [];
    const addCurve = (target, attr, value, raw) => {
      const k = curves.length;
      const type = attr[0] === 't' && attr.length === 2 ? 'TL' : attr[0] === 'r' && attr.length === 2 ? 'TA' : 'TU';
      curves.push({ name: `__live_${k}`, type, offset: times.length, count: 2, tangent: 2, weighted: false, pre: 0, post: 0 });
      times.push(-1e6, 1e6); values.push(value, value);
      bindings.push({ target, attr, curve: k, ...(raw ? { raw: true } : {}) });
    };
    controllers.forEach((ni, i) => {
      const e = this.entries[i];
      TRS.forEach((a, j) => addCurve(nodes[ni].path, a, [e.t, e.r, e.s][Math.floor(j / 3)][j % 3]));
    });
    custom.forEach((c) => addCurve(nodes[c.node].path, c.attr, 0, c.raw));
    const live = {
      name: 'live', namespace: ns, linearUnit: take ? take.linearUnit : undefined, timeUnit: take ? take.timeUnit : undefined,
      curves, times: new Float32Array(times), values: new Float32Array(values),
      tangentTypes: new Uint8Array(times.length * 2).fill(2), fixedTangents: new Float32Array(0), bindings, nodes: [], statics: [],
      fps: scene.animation.fps, start: scene.animation.start, end: scene.animation.end,
    };
    const { base } = splitAnimation(scene, ns);
    const { animation, report } = composeAnimation(scene, base, [{ take: live, namespace: ns }]);
    this.report = report;
    const clip = new AnimationClip(animation);
    this.statics = nodes.map((n) => new Matrix4().fromArray(n.matrix));
    this.rig = new RigEvaluator(clip, nodes, (ni) => this.statics[ni]);
    this.rig.playbackLimit = 0;
    const byName = new Map(clip.curves.map((c) => [c.name, c]));
    this.liveCurves = curves.map((c) => byName.get(c.name));
    this.worlds = new Float32Array(nodes.length * 16);
    this.prevR = this.entries.map((e) => e.r.slice());
  }

  /** コントローラーのローカル行列（Float32Array 16 × コントローラー数）と独自の属性の値をカーブに入れる */
  setControls(mats, customValues) {
    const m = new Matrix4();
    this.controllers.forEach((ni, i) => {
      const x = { ...this.entries[i], r: this.prevR[i], isNode: undefined };
      m.fromArray(mats, i * 16);
      const D = composeLocalMatrix(x, null, new Matrix4()).invert().multiply(m);
      const c = poseChannels(x, null, D);
      this.prevR[i] = c.r;
      const vals = [...c.t, ...c.r, ...c.s];
      for (let j = 0; j < 9; j++) this.setCurve(i * 9 + j, vals[j]);
    });
    if (customValues) customValues.forEach((v, k) => this.setCurve(this.controllers.length * 9 + k, v));
  }

  setCurve(k, v) {
    const c = this.liveCurves[k];
    if (c) { c.v[0] = v; c.v[1] = v; }
  }

  /** フレーム f を評価して、全ノードのワールド行列（Float32Array。Maya の行優先）を返す */
  evaluate(f) {
    const nodes = this.scene.nodes;
    const mats = this.rig.evaluate(f);
    const w = this.worldMats || (this.worldMats = nodes.map(() => new Matrix4()));
    nodes.forEach((n, i) => {
      const L = mats.get(i) || this.statics[i];
      if (n.parent >= 0 && n.inheritsTransform !== false) w[i].multiplyMatrices(w[n.parent], L); else w[i].copy(L);
      this.worlds.set(w[i].elements, i * 16);
    });
    return this.worlds;
  }
}

// --- サーバー ----------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
  const scene = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const live = new LiveRig(scene);
  const nodes = scene.nodes;
  process.stdout.write(JSON.stringify({
    nodes: nodes.length, controllers: live.controllers.map((ni) => nodes[ni].path),
    custom: live.custom.map((c) => ({ path: nodes[c.node].path, attr: c.attr })), missed: live.report.missed.length,
  }) + '\n');
  const nc = live.controllers.length, ncu = live.custom.length;
  let buf = Buffer.alloc(0);
  const out = Buffer.alloc(4 + nodes.length * 64 + 4);
  process.stdin.on('data', (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    while (buf.length >= 4) {
      const n = buf.readInt32LE(0);
      if (buf.length < 4 + n) break;
      const msg = buf.subarray(4, 4 + n);
      buf = buf.subarray(4 + n);
      const t0 = performance.now();
      const f = msg.readDoubleLE(0);
      const fl = new Float32Array(msg.buffer.slice(msg.byteOffset + 8, msg.byteOffset + 8 + (nc * 16 + ncu) * 4));
      live.setControls(fl.subarray(0, nc * 16), fl.subarray(nc * 16));
      const w = live.evaluate(f);
      out.writeInt32LE(nodes.length * 64 + 4, 0);
      Buffer.from(w.buffer, w.byteOffset, w.byteLength).copy(out, 4);
      out.writeFloatLE(performance.now() - t0, 4 + nodes.length * 64);
      process.stdout.write(out);
    }
  });
}
