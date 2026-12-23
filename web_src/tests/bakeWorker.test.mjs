// 再生キャッシュを別の評価器（Web Worker）で作る: ワーカーで作って取り込んだものが、画面のスレッドで作るものと同じか
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { AnimationClip } from '../src/animation.js';
import { RigEvaluator } from '../src/rig.js';
import { bakeFrames, createBaker, decodeBaked } from '../src/rigBakeCore.js';
import { packJson, unpackJson } from '../src/packJson.js';
import { composeAnimation, splitAnimation, takeRange } from '../src/takes.js';
import { near } from './near.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(here, '../../samples');
const files = readdirSync(dir).filter((f) => f.endsWith('.json') && !f.includes('expected') && !f.includes('_defs'))
  .filter((f) => { const d = JSON.parse(readFileSync(path.join(dir, f), 'utf8')); return d.animation && (d.animation.graph || []).length; });

function mainRig(data) {
  const statics = data.nodes.map((n) => new Matrix4().fromArray(n.matrix));
  return new RigEvaluator(new AnimationClip(data.animation), data.nodes, (ni) => statics[ni]);
}

/** フレーム f の値（行列・props・カーブの形）を比べられる形にする（near で比べる。キャッシュの値は 32 ビットに丸めてある） */
function snapshotOf(rig, f, poseOf, poseKey) {
  const mats = rig.evaluate(f, poseOf, new Map(), poseKey);
  const r = (x) => (Math.abs(x) < 1e-12 ? 0 : x);
  return JSON.parse(JSON.stringify({
    mats: [...mats].sort((a, b) => a[0] - b[0]).map(([ni, m]) => [ni, m.elements.map(r)]),
    props: (rig.props.length ? rig.evaluateProps() : []).map((p) => [p.kind, p.index, Object.entries(p.values)]),
    curves: rig.curveIds().map((g) => { const c = rig.curveShape(g); return c && c.cvs ? c.cvs.map((p) => [r(p.x), r(p.y), r(p.z)]) : c; }),
  }));
}

/** ワーカーと同じ処理（postMessage の代わりに structuredClone）で作って取り込む */
function bakeInWorker(rig, data, frames, chunk = 5) {
  const baker = createBaker(JSON.stringify(data.animation), structuredClone(data.nodes));
  const pose = rig.playbackPoseData();
  let n = 0;
  for (let i = 0; i < frames.length; i += chunk) {
    const msg = structuredClone(bakeFrames(baker, { frames: frames.slice(i, i + chunk), poses: pose.poses }));
    const r = decodeBaked(msg);
    n += rig.importSnapshots(pose.keys, r.frames, r.deps, r.poseReads);
  }
  return n;
}

const framesOf = (rig) => { const out = []; for (let f = Math.ceil(rig.clip.start); f <= rig.clip.end; f++) out.push(f); return out; };

test('ワーカーで作った再生キャッシュは、画面のスレッドで作るものと同じ値を返す（追加分なし）', () => {
  assert.ok(files.length >= 10, `リグのあるサンプル ${files.length} 個`);
  for (const f of files) {
    const data = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
    const a = mainRig(data), b = mainRig(data), fresh = mainRig(data);
    fresh.setPlaybackLimit(0);
    a.setPlaybackLimit(1e12); b.setPlaybackLimit(1e12);
    const frames = framesOf(a);
    a.bake(frames);
    const n = bakeInWorker(b, data, frames);
    assert.equal(n, frames.length, `${f}: すべてのフレームを取り込む`);
    for (const fr of frames) assert.ok(b.snapshots.has(fr) && a.snapshots.has(fr), `${f} フレーム ${fr} が再生キャッシュにある`);
    for (const fr of frames) {
      const want = snapshotOf(fresh, fr);
      near(snapshotOf(b, fr), want, `${f} フレーム ${fr}（取り込んだもの）`);
      near(snapshotOf(a, fr), want, `${f} フレーム ${fr}（画面のスレッド）`);
    }
  }
});

test('追加分（ポーズ確認）があっても同じ。取り込んだあとに追加分を変えると、影響を受けるノードだけ計算し直して合う', () => {
  let checked = 0;
  for (const f of files) {
    const data = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
    const b = mainRig(data), fresh = mainRig(data);
    fresh.setPlaybackLimit(0);
    b.setPlaybackLimit(1e12);
    const drivers = [...b.directDrivers].filter((ni) => b.sceneNodes[ni].type !== 'joint').slice(0, 2);
    if (!drivers.length) continue;
    const frames = framesOf(b);
    const mk = (deg) => new Map(drivers.map((ni) => [ni, new Matrix4().compose(new Vector3(0.3, 0, 0),
      new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), deg * Math.PI / 180), new Vector3(1, 1, 1))]));
    const p1 = mk(25), k1 = new Map(drivers.map((ni) => [ni, 'p1']));
    const poseOf1 = (ni) => p1.get(ni) || null;
    b.setPlaybackPose(poseOf1, k1);
    assert.equal(bakeInWorker(b, data, frames), frames.length, f);
    for (const fr of frames) near(snapshotOf(b, fr, poseOf1, k1), snapshotOf(fresh, fr, poseOf1, k1), `${f} 追加分あり ${fr}`);
    // 1 つ目のノードだけ追加分を変える: 取り込んだフレームから、影響を受けないノードを写して作る（seed）
    const p2 = new Map(p1); p2.set(drivers[0], mk(-40).get(drivers[0]));
    const k2 = new Map(k1); k2.set(drivers[0], 'p2');
    const poseOf2 = (ni) => p2.get(ni) || null;
    for (const fr of frames) near(snapshotOf(b, fr, poseOf2, k2), snapshotOf(fresh, fr, poseOf2, k2), `${f} 追加分を変えた ${fr}`);
    checked++;
  }
  assert.ok(checked >= 5, `コントローラーのあるサンプル ${checked} 個`);
});

test('上限に達したら途中で止め、動くノードの数が違う結果は入れない', () => {
  const data = JSON.parse(readFileSync(path.join(dir, 'ik_sample.json'), 'utf8'));
  const b = mainRig(data);
  const frames = framesOf(b);
  b.setPlaybackLimit(1e12);
  b.evaluate(frames[0]);
  const one = b.playbackStats().bytes;
  b.clearPlayback();
  b.setPlaybackLimit(one * 5.5);
  const n = bakeInWorker(b, data, frames);
  // 1 フレーム目には時間で変わらないカーブの形の分も入るので、入るフレームは 5 より少ないこともある
  assert.ok(n >= 2 && n <= 6 && n < frames.length, `上限まで: ${n} / ${frames.length}`);
  assert.ok(b.playbackStats().bytes <= b.playbackStats().limit, '上限を超えない');
  const c = mainRig(data);
  c.setPlaybackLimit(1e12);
  const pose = c.playbackPoseData();
  assert.equal(c.importSnapshots(pose.keys, [{ f: 1, mats: new Float32Array(16), props: null, curves: new Map() }]), 0);
});

test('キーのデータを型付き配列にして送ったアニメーション（takeKeyArrays）でも、同じ再生キャッシュになる', () => {
  for (const f of files.slice(0, 8)) {
    const data = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
    const clip = new AnimationClip(data.animation, { keepKeyArrays: true });
    const compact = structuredClone(clip.takeKeyArrays(data.animation));
    assert.ok(ArrayBuffer.isView(compact.times) && ArrayBuffer.isView(compact.values), f);
    assert.equal(clip.takeKeyArrays(data.animation), data.animation, `${f}: 2 回目はそのまま`);
    const a = createBaker(JSON.stringify(data.animation), structuredClone(data.nodes));
    const b = createBaker(compact, structuredClone(data.nodes));
    const frames = [1, 5, 12];
    const ra = bakeFrames(a, { frames, poses: [] }), rb = bakeFrames(b, { frames, poses: [] });
    assert.deepEqual(rb.frames.map((x) => [...x.mats]), ra.frames.map((x) => [...x.mats]), f);
  }
});

test('ワーカーと同じ作り方: 行列は Float32Array で送り、取り込める', () => {
  const data = JSON.parse(readFileSync(path.join(dir, 'rig6_mapped.json'), 'utf8'));
  const rig = mainRig(data);
  const baker = createBaker(JSON.stringify(data.animation), structuredClone(data.nodes));
  const msg = structuredClone(bakeFrames(baker, { frames: [1, 2, 3], poses: [] }));
  assert.ok(msg.frames.every((fr) => fr.mats instanceof Float32Array));
  const r = decodeBaked(msg);
  assert.equal(rig.importSnapshots(rig.playbackPoseData().keys, r.frames, r.deps, r.poseReads), 3);
  const ref = mainRig(data);
  const want = ref.evaluate(2, undefined, new Map());
  const got = rig.evaluate(2, undefined, new Map());
  assert.equal(rig.lastPath, 'cache');
  for (const [ni, m] of want) m.elements.forEach((v, k) => assert.ok(Math.abs(got.get(ni).elements[k] - v) <= 1e-6 * (1 + Math.abs(v)), `${ni}・${k}`));
});

test('packJson: JSON で表せない値も、キーの順も、元と同じに戻る', () => {
  const src = { a: -0, b: [1, NaN, -Infinity, 0, null, 'x'], c: undefined, d: { e: [undefined, -0], f: undefined, g: true },
    times: Float32Array.from([1, -0, 2.5]), z: 0.1 };
  const before = structuredClone(src);
  const p = packJson(src);
  assert.equal(p.packed, true);
  assert.deepStrictEqual(src, before, '元は書き換えない');
  const back = unpackJson(structuredClone(p));
  assert.deepStrictEqual(back, src);
  assert.deepEqual(Object.keys(back), Object.keys(src));
  assert.deepEqual(Object.keys(back.d), Object.keys(src.d));
});

test('packJson: 扱えないものは、そのまま渡す', () => {
  for (const x of ['文字列', null, { m: new Map([[1, 2]]) }, { deep: { t: new Uint8Array(2) } }]) {
    assert.equal(packJson(x), x);
    assert.equal(unpackJson(x), x);
  }
});

test('packJson: 当てたテイクのアニメーション・ノードの一覧が元と同じに戻る', () => {
  for (const f of files) {
    const data = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
    const { base, take } = splitAnimation(data, '');
    const { animation } = composeAnimation(data, base, [{ take, namespace: '' }]);
    for (const x of [animation, data.nodes]) {
      const p = packJson(x);
      assert.equal(p.packed, true, f);
      assert.deepStrictEqual(unpackJson(structuredClone(p)), x, f);
    }
  }
});

test('takeRange: テイクの範囲から、当てた animation の範囲を決める', () => {
  assert.deepEqual(takeRange({ start: 3, end: 9 }), { start: 3, end: 9, animStart: 3, animEnd: 9, current: 3 });
  assert.deepEqual(takeRange({ start: 3, end: 9, animStart: 1, animEnd: 20 }), { start: 3, end: 9, animStart: 1, animEnd: 20, current: 3 });
});
