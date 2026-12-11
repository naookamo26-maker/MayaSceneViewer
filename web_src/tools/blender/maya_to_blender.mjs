// 試作: 共通 JSON（.ma を変換したもの）をビューアの評価器で全フレーム評価し、Blender で組み立てる材料（bake JSON）にする。
//   node web_src/tools/blender/maya_to_blender.mjs scene.json -o bake.json [--start N --end N]
// 出力（行列はすべて Maya の行ベクトル規約・行優先の 16 要素。ワールド空間・Maya の単位と軸のまま）:
//   nodes:  [{ name, path, type, parent, rest, controller }]   rest = Blender のボーンのレスト（スキンのインフルエンスは .pm の逆行列）
//   meshes: [{ name, positions（レストのワールド）, counts, indices, uv, groups: [{ node, idx, w }] }]
//   frames: [フレーム…], worlds: { dtype: float32, data: base64 }（フレーム × ノード × 16）
//   custom: [{ node, attr, values }]（テイクの結び付けのうち、移動・回転・スケール以外の独自の属性。フレームごとの値）
//   take:   元のシーンのテイク（コントローラーの結び付け。Blender から戻すときの「どのチャンネルを書くか」の型）
import { readFileSync, writeFileSync } from 'node:fs';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { AnimationClip, decodeArray, evaluateCurve, prepareCurve } from '../../src/animation.js';
import { RigEvaluator } from '../../src/rig.js';
import { encodeTake, splitAnimation, takeNamespaces } from '../../src/takes.js';

const TRS = new Set(['tx', 'ty', 'tz', 'rx', 'ry', 'rz', 'sx', 'sy', 'sz']);

/** フレームごとの全ノードのワールド行列（three.js の Matrix4。要素の並びは Maya の行優先と同じ） */
export function evaluateWorlds(scene, anim, frames) {
  const nodes = scene.nodes;
  const statics = nodes.map((n) => new Matrix4().fromArray(n.matrix));
  const rig = new RigEvaluator(new AnimationClip(anim), nodes, (ni) => statics[ni]);
  rig.playbackLimit = 0;
  const out = [];
  for (const f of frames) {
    const mats = rig.evaluate(f);
    const w = new Array(nodes.length);
    nodes.forEach((n, i) => {
      const L = mats.get(i) || statics[i];
      w[i] = n.parent >= 0 && n.inheritsTransform !== false ? w[n.parent].clone().multiply(L) : L.clone();
    });
    out.push(w);
  }
  return { worlds: out, problems: [...rig.problems] };
}

export function framesOf(anim, start, end) {
  const lo = Math.round(start ?? anim.start), hi = Math.round(end ?? anim.end);
  const out = [];
  for (let f = lo; f <= hi; f++) out.push(f);
  return out;
}

export function bakeForBlender(scene, opts = {}) {
  const nodes = scene.nodes;
  const anim = scene.animation;
  const warnings = [];
  // テイク（コントローラーの結び付け）。名前空間ごとに 1 つ（試作では最初のもの）
  const nss = takeNamespaces(scene);
  const ns = nss.includes('') ? '' : nss[0] || '';
  const { take } = anim ? splitAnimation(scene, ns, { name: 'blender' }) : { take: null };
  if (nss.length > 1) warnings.push(`名前空間が複数あります（${nss.join(', ')}）。試作では「${ns}」だけを運びます`);
  const frames = anim ? framesOf(anim, opts.start, opts.end) : [1];
  const { worlds, problems } = anim ? evaluateWorlds(scene, anim, frames) : { worlds: [nodes.map((n) => new Matrix4().fromArray(n.worldMatrix))], problems: [] };
  if (problems.length) warnings.push(`評価できないノード: ${problems.slice(0, 5).join(', ')}`);

  // レスト: バインドポーズ（bindMatrix）の階層。スキンのインフルエンスは .pm の逆行列（スキンの変形が Maya と同じになる）
  const rest = new Array(nodes.length);
  nodes.forEach((n, i) => {
    const L = new Matrix4().fromArray(n.bindMatrix || n.matrix);
    rest[i] = n.parent >= 0 && n.inheritsTransform !== false ? rest[n.parent].clone().multiply(L) : L;
  });
  const pmSet = new Set();
  for (const m of scene.meshes || []) {
    const sk = m.skin;
    if (!sk) continue;
    sk.influences.forEach((ni, k) => {
      const R = new Matrix4().fromArray(sk.bindPreMatrices[k]).invert();
      if (pmSet.has(ni) && !near(rest[ni], R)) warnings.push(`${nodes[ni].name}: スキンごとにバインド行列が違います（最初のものを使います）`);
      if (!pmSet.has(ni)) {
        rest[ni] = R; pmSet.add(ni);
        const sc = new Vector3(); R.decompose(new Vector3(), new Quaternion(), sc);
        if (Math.abs(sc.x - 1) + Math.abs(sc.y - 1) + Math.abs(sc.z - 1) > 1e-4) warnings.push(`${nodes[ni].name}: バインド時にスケールがあります（Blender のボーンのレストはスケールを持てないので、スキンの形がずれます）`);
      }
    });
  }
  const controllers = new Set();
  const pathIndex = new Map(nodes.map((n, i) => [n.path, i]));
  for (const b of (take && take.bindings) || []) if (!b.prop && pathIndex.has(b.target)) controllers.add(pathIndex.get(b.target));

  const meshes = (scene.meshes || []).map((m) => meshOf(m, nodes, rest, warnings)).filter(Boolean);

  // 独自の属性（IK/FK の切り替えなど）: テイクのカーブの値をフレームごとに
  const custom = [];
  if (take) {
    const times = decodeArray(take.times), values = decodeArray(take.values);
    const types = decodeArray(take.tangentTypes, Uint8Array), fixed = decodeArray(take.fixedTangents);
    const fixedOf = new Map();
    for (let i = 0; i + 4 < fixed.length; i += 5) fixedOf.set(fixed[i], [fixed[i + 1], fixed[i + 2], fixed[i + 3], fixed[i + 4]]);
    const curves = take.curves.map((c) => prepareCurve(c, times, values, types, fixedOf));
    for (const b of take.bindings) {
      if (TRS.has(b.attr) || b.prop) continue;
      const ni = pathIndex.get(b.target);
      if (ni === undefined) { warnings.push(`${b.target}.${b.attr}: DAG でないノードの属性は運びません`); continue; }
      if (b.curve === undefined) { warnings.push(`${b.target}.${b.attr}: アニメーションレイヤーなどを通る値は運びません`); continue; }
      custom.push({ node: ni, attr: b.attr, values: frames.map((f) => evaluateCurve(curves[b.curve], f)) });
    }
  }
  const flat = new Float32Array(frames.length * nodes.length * 16);
  worlds.forEach((w, fi) => w.forEach((m, ni) => flat.set(m.elements, (fi * nodes.length + ni) * 16)));
  return {
    format: 'maya-scene-viewer-blender-bake', version: 1,
    source: scene.source || {}, fps: anim ? +anim.fps || 24 : 24, upAxis: (scene.source && scene.source.upAxis) || 'y',
    linearUnit: (scene.source && scene.source.linearUnit) || 'cm',
    nodes: nodes.map((n, i) => ({ name: n.name, path: n.path, type: n.type, parent: n.inheritsTransform === false ? -1 : n.parent,
      rest: rest[i].toArray(), controller: controllers.has(i),
      // segmentScaleCompensate: 親ジョイントのスケールを受けない（Blender の Inherit Scale「None」と同じ形）
      ssc: n.type === 'joint' && n.segmentScaleCompensate !== false && n.parent >= 0 && nodes[n.parent].type === 'joint' })),
    meshes, frames,
    worlds: { dtype: 'float32', count: flat.length, data: Buffer.from(flat.buffer).toString('base64') },
    custom, take: take ? encodeTake(take) : null, warnings,
  };
}

function unscaled(m) {
  const p = new Vector3(), q = new Quaternion(), s = new Vector3();
  m.decompose(p, q, s);
  return new Matrix4().compose(p, q, new Vector3(1, 1, 1));
}

function near(a, b, eps = 1e-4) { return a.elements.every((v, i) => Math.abs(v - b.elements[i]) < eps); }

function meshOf(m, nodes, rest, warnings) {
  const pos = decodeArray(m.positions);
  const counts = Array.from(decodeArray(m.counts, Int32Array));
  const indices = Array.from(decodeArray(m.indices, Int32Array));
  const out = new Float64Array(pos.length);
  const v = new Vector3();
  const sk = m.skin;
  // スキンありは .gm でバインド時のワールドへ、なしは親 transform のレストでワールドへ（そのボーンに 100% で付ける）
  // スキンなしは、Blender のボーンのレスト（スケールを除いたもの）で置く（ボーンの変形 = 姿勢 · レスト⁻¹ が Maya のワールド行列になる）
  const M = sk ? new Matrix4().fromArray(sk.geomMatrix || new Matrix4().toArray()) : unscaled(rest[m.transform]);
  for (let i = 0; i < pos.length; i += 3) {
    v.set(pos[i], pos[i + 1], pos[i + 2]).applyMatrix4(M);
    out[i] = v.x; out[i + 1] = v.y; out[i + 2] = v.z;
  }
  const groups = new Map();
  const add = (ni, vi, w) => {
    if (!groups.has(ni)) groups.set(ni, { node: ni, idx: [], w: [] });
    const g = groups.get(ni); g.idx.push(vi); g.w.push(w);
  };
  if (sk) {
    const c = decodeArray(sk.counts, Int32Array), ix = decodeArray(sk.indices, Int32Array), ws = decodeArray(sk.weights);
    let o = 0;
    for (let vi = 0; vi < c.length; vi++) {
      let sum = 0;
      for (let k = 0; k < c[vi]; k++) sum += ws[o + k];
      for (let k = 0; k < c[vi]; k++, o++) if (ws[o] > 0) add(sk.influences[ix[o]], vi, sum > 0 ? ws[o] / sum : 0);
    }
    if (sk.method) warnings.push(`${m.name}: デュアルクォータニオンなどのスキニングはリニアで組みます（Blender の Preserve Volume で近づけられます）`);
  } else {
    for (let vi = 0; vi < pos.length / 3; vi++) add(m.transform, vi, 1);
  }
  let uv = null;
  if (m.uv) uv = { values: Array.from(decodeArray(m.uv.values)), indices: Array.from(decodeArray(m.uv.indices, Int32Array)) };
  return { name: m.name, path: m.path, visible: m.visible !== false, positions: Array.from(out), counts, indices, uv, groups: [...groups.values()] };
}

// --- コマンドライン ----------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
  const outPath = opt('-o'), start = opt('--start'), end = opt('--end');
  const scene = JSON.parse(readFileSync(args[0], 'utf8'));
  const t0 = performance.now();
  const bake = bakeForBlender(scene, { start: start && +start, end: end && +end });
  writeFileSync(outPath, JSON.stringify(bake));
  console.log(`書き出しました: ${outPath}（ノード ${bake.nodes.length}・メッシュ ${bake.meshes.length}・フレーム ${bake.frames.length}・`
    + `コントローラー ${bake.nodes.filter((n) => n.controller).length}・独自の属性 ${bake.custom.length}・${((performance.now() - t0) / 1000).toFixed(2)} 秒）`);
  for (const w of bake.warnings) console.log(`  注意: ${w}`);
}
