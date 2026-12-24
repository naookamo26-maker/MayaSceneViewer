// 外部からの操作（API）の、画面の要らない部分: 名前の解決・表示の状態の検査・カメラの距離。画面を通すテストは tests/qt_api_test.py
import { PerspectiveCamera, Vector3 } from 'three';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fitDistance, NodeNames, validateState } from '../src/apiState.js';
import { nameMatcher } from '../src/apiQueries.js';

import { compareMirror, frameList, mirrorNames, runs, summarize, unwrap } from '../src/apiMeasure.js';

const node = (path) => ({ path, name: path.split('|').pop(), type: 'joint' });
const data = {
  nodes: ['|rig', '|rig|L_wrist_jnt', '|rig|R_wrist_jnt', '|rig|a', '|rig|b', '|rig|a|end', '|rig|b|end', '|rig|ch:hand'].map(node),
  meshes: [{ path: '|rig|a|aShape', name: 'aShape', transform: 3 }],
};
const names = new NodeNames(data);
const ctx = { names, takes: 2, hasTimeline: true, sequence: false, cameras: [{ name: 'camShape', path: '|cam' }], meshes: ['|rig|a|aShape'] };
const fails = (kind, f) => { try { f(); } catch (e) { assert.equal(e.kind, kind, e.message); return e; } assert.fail(`${kind} になるはず`); return null; };

test('ノードの名前: パス・名前・メッシュの名前・途中からのパス', () => {
  assert.equal(names.find('|rig|a'), 3);
  assert.equal(names.find('L_wrist_jnt'), 1);
  assert.equal(names.find('aShape'), 3);
  assert.equal(names.find('b|end'), 6);
  assert.deepEqual(fails('node_ambiguous', () => names.find('end')).data.candidates, ['|rig|a|end', '|rig|b|end']);
  assert.ok(fails('node_not_found', () => names.find('L_writs_jnt')).data.candidates.includes('|rig|L_wrist_jnt'));
  assert.deepEqual(fails('node_not_found', () => names.find('zzzz')).data.candidates, []);
});

test('探すときの * と、名前空間を省いた名前', () => {
  const hit = (p) => data.nodes.filter(nameMatcher(p)).map((n) => n.name);
  assert.deepEqual(hit('*wrist*'), ['L_wrist_jnt', 'R_wrist_jnt']);
  assert.deepEqual(hit('HAND'), ['ch:hand']);
  assert.deepEqual(hit('|rig|a*'), ['a', 'end']);
  assert.deepEqual(hit('a.*'), []);
});

test('表示の状態の検査: 誤りは、どの項目かと使える値を返す', () => {
  const v = validateState({ frame: 3, takes: { active: 1 }, selection: ['L_wrist_jnt'], poses: [{ path: 'a', r: [0, 1, 0] }], camera: { mode: 'fit', nodes: ['b'], direction: 'left' } }, ctx);
  assert.equal(v.take, 1);
  assert.deepEqual(v.selection, [1]);
  assert.deepEqual(v.camera.direction, [1, 0, 0]);
  assert.equal(fails('invalid_params', () => validateState({ settings: { shading: 'x' } }, ctx)).data.param, 'settings.shading');
  assert.ok(fails('invalid_params', () => validateState({ setings: {} }, ctx)).data.allowed.includes('settings'));
  fails('invalid_params', () => validateState({ takes: { active: 2 } }, ctx));
  fails('invalid_params', () => validateState({ range: [5, 1] }, ctx));
  fails('invalid_params', () => validateState({ poses: [{ path: 'a' }] }, ctx));
  fails('invalid_params', () => validateState({ camera: { mode: 'free', position: [0, 0, 0], target: [0, 0, 0] } }, ctx));
  fails('node_not_found', () => validateState({ camera: { mode: 'scene', path: 'nai' } }, ctx));
  fails('no_animation', () => validateState({ frame: 1 }, { ...ctx, hasTimeline: false }));
  assert.equal(validateState({ frame: 1, takes: { active: 0 } }, { ...ctx, hasTimeline: false }).frame, 1);   // テイクにアニメーションがある
});

test('合わせる距離: 箱の角がすべて画面に入り、どれかは端に届く', () => {
  const size = new Vector3(2, 5, 1);
  for (const dir of [[0, 0, 1], [1, 0.75, 1], [0, 1, 1e-3], [-3, 1, 0.2]]) for (const aspect of [0.5, 1, 1.8]) {
    const cam = new PerspectiveCamera(35, aspect, 0.01, 1000);
    cam.position.fromArray(dir).setLength(fitDistance(size, dir, 35, aspect));
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();
    let max = 0;
    for (let i = 0; i < 8; i++) {
      const p = new Vector3((i & 1 ? 0.5 : -0.5) * size.x, (i & 2 ? 0.5 : -0.5) * size.y, (i & 4 ? 0.5 : -0.5) * size.z).project(cam);
      max = Math.max(max, Math.abs(p.x), Math.abs(p.y));
    }
    assert.ok(Math.abs(max - 1) < 1e-3, `${dir} ${aspect}: ${max}`);
  }
});

test('フレームの範囲・区間・まとめ・角度のつなぎ', () => {
  const clip = { start: 1, end: 4 };
  assert.deepEqual(frameList(undefined, clip), [1, 2, 3, 4]);
  assert.deepEqual(frameList({ step: 0.5, end: 2 }, clip), [1, 1.5, 2]);
  assert.deepEqual(frameList([5, 1], clip), [1, 5]);
  for (const bad of [{ stop: 3 }, { step: 0 }, { start: 9 }, [], { end: 1e9 }]) fails('invalid_params', () => frameList(bad, clip));
  const f = [0, 1, 1, 0, 1, 0, 0, 1].map(Boolean);
  assert.deepEqual(runs(f), [{ from: 1, to: 2 }, { from: 4, to: 4 }, { from: 7, to: 7 }]);
  assert.deepEqual(runs(f, 2), [{ from: 1, to: 2 }]);
  assert.deepEqual(runs(f, 1, 1), [{ from: 1, to: 4 }, { from: 7, to: 7 }]);
  const s = summarize([1, 2, 3], [null, 4, -2]);
  assert.deepEqual([s.min, s.max, s.mean], [{ value: -2, frame: 3 }, { value: 4, frame: 2 }, 1]);
  assert.deepEqual(unwrap([170, -170, 170, null, 5]), [170, 190, 170, null, 5]);
});

test('左右を入れ替えた名前', () => {
  const swap = (n) => mirrorNames(n);
  assert.ok(swap('L_wrist_jnt').includes('R_wrist_jnt'));
  assert.ok(swap('ch:arm_l').includes('ch:arm_r'));
  assert.ok(swap('leftArm').includes('rightArm'));
  assert.ok(swap('mixamorig:RightHand').includes('mixamorig:LeftHand'));
  assert.ok(swap('armLeft').includes('armRight'));
  assert.deepEqual(swap('spine_01'), []);
  assert.deepEqual(swap('collar'), []);
});

test('ウェイトの左右の比較: 差のある頂点だけを、大きい順に返す', () => {
  const P = [1, 0, 0, -1, 0, 0, 2, 0, 0, -2, 0, 0, 0, 1, 0, 3, 3, 0];       // 1↔2 番目・3↔4 番目が対、5 番目は中心、6 番目は対がない
  const W = [[[0, 1]], [[1, 1]], [[0, 0.8], [2, 0.2]], [[1, 0.5], [2, 0.5]], [[0, 0.5], [1, 0.5]], [[2, 1]]];
  const offsets = [0]; const slots = [], values = [];
  for (const w of W) { for (const [s, x] of w) { slots.push(s); values.push(x); } offsets.push(slots.length); }
  const attr = { isBufferAttribute: true, getX: (i) => P[i * 3], getY: (i) => P[i * 3 + 1], getZ: (i) => P[i * 3 + 2] };
  const e = { vertexCount: 6, firstRender: [0, 1, 2, 3, 4, 5], geometry: { attributes: { position: attr } }, skin: { offsets, slots, values },
    data: { skin: { geomMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } } };
  const r = compareMirror(e, [{ name: 'L_a' }, { name: 'R_a' }, { name: 'root' }], { limit: 10, tolerance: 0.01, top: (v) => v });
  assert.deepEqual([r.pairs, r.unpaired, r.different], [3, 1, 1]);
  assert.deepEqual([r.differences[0].vertex, r.differences[0].mirror, r.differences[0].difference], [2, 3, 0.3]);
});
