// テイクのキーを直す（takeEdit.js）。画面を通すテストは tests/qt_api_test.py
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deleteKeys, draftOf, editValues, holdValue, packDraft, putKeys, reader, setKeys, shiftKeys, smoothKeys, weightAt } from '../src/takeEdit.js';
import { splitAnimation } from '../src/takes.js';

const curve = (list) => { const c = { meta: { type: 'TL', name: 'c' }, keys: [] }; setKeys(c, { keys: list }); return c; };
const pairs = (c) => c.keys.map((k) => [k.t, +k.v.toFixed(4)]);
const near = (a, b, e = 1e-4) => assert.ok(Math.abs(a - b) < e, `${a} と ${b}`);

test('テイクを直せる形にして戻すと、同じになる。元のテイクは変わらない', () => {
  for (const name of ['anim_sample.json', 'rig6_sample.json']) {
    const scene = JSON.parse(readFileSync(new URL(`../../samples/${name}`, import.meta.url)));
    const { take } = splitAnimation(scene, '');
    const was = JSON.stringify([...take.values]);
    const d = draftOf(take), back = packDraft(d);
    for (const k of ['times', 'values', 'tangentTypes', 'fixedTangents']) assert.deepEqual([...back[k]].sort(), [...take[k]].sort(), `${name} ${k}`);
    assert.deepEqual(back.curves, take.curves);
    d.curves.forEach((c) => editValues(c, { add: 1 }));
    d.take.bindings[0].attr = 'x';
    assert.equal(JSON.stringify([...take.values]), was);
    assert.notEqual(take.bindings[0].attr, 'x');
  }
});

test('長さの単位が違えば、移動の値だけを直す', () => {
  const take = { curves: [{ type: 'TL', offset: 0, count: 1 }, { type: 'TA', offset: 1, count: 1 }], times: [1, 1], values: [2, 3], tangentTypes: [1, 1, 1, 1],
    fixedTangents: [0, 1, 2, 1, 4], statics: [{ target: 'a', values: { tx: 1, rx: 1 } }], bindings: [] };
  const d = draftOf(take, 100);
  assert.deepEqual([d.curves[0].keys[0].v, d.curves[1].keys[0].v, d.curves[0].keys[0].fx, d.take.statics[0].values], [200, 3, [1, 200, 1, 400], { tx: 100, rx: 1 }]);
});

test('値を足す・倍率: 範囲の中だけ。blend があれば、外へなめらかにつなぐ', () => {
  const c = curve([[1, 0], [10, 10], [20, 10], [30, 0]]);
  assert.equal(editValues(c, { range: [10, 20], add: 5 }), 2);
  assert.deepEqual(pairs(c), [[1, 0], [10, 15], [20, 15], [30, 0]]);
  assert.equal(editValues(c, { range: [12, 18], add: 5 }), 0);
  const b = curve([[1, 0], [40, 39]]), old = reader(b);
  editValues(b, { range: [15, 20], add: 5, blend: 4 });
  const now = reader(b);
  assert.deepEqual(b.keys.map((k) => k.t), [1, 11, 15, 20, 24, 40]);
  for (const t of [11, 24, 40]) near(now(t), old(t), 1e-3);
  for (const t of [15, 20]) near(now(t), old(t) + 5, 1e-3);
  const s = curve([[1, 0], [2, 10]]);
  editValues(s, { scale: 0.5 });
  assert.deepEqual(pairs(s), [[1, 2.5], [2, 7.5]]);
  editValues(s, { scale: 2, pivot: 0 });
  assert.deepEqual(pairs(s), [[1, 5], [2, 15]]);
  assert.deepEqual([weightAt(5, 5, 9, 0), weightAt(4, 5, 9, 0), weightAt(3, 5, 9, 4)], [1, 0, 0.5]);
});

test('同じ値にする: 範囲のあいだは一定で、外は元のまま', () => {
  const c = curve([[1, 0], [10, 9], [12, 14], [15, 10], [40, 39]]), old = reader(c);
  holdValue(c, { range: [10, 20], blend: 2 });
  const now = reader(c);
  for (let t = 10; t <= 20; t += 0.5) near(now(t), 9);
  for (const t of [1, 8, 22, 40]) near(now(t), old(t), 1e-3);
  holdValue(c, { range: [10, 10], value: 3 });
  near(reader(c)(10), 3);
});

test('なめらかにする: 細かい揺れが減り、両端は変わらない', () => {
  const c = curve(Array.from({ length: 41 }, (_, i) => [i, i + (i % 2 ? 1 : -1)]));
  const shake = () => c.keys.slice(6, 35).reduce((s, k) => s + Math.abs(k.v - k.t), 0);
  const was = shake(), ends = [c.keys[0].v, c.keys[40].v];
  smoothKeys(c, { width: 4 });
  assert.ok(shake() < was * 0.15, `${was} → ${shake()}`);
  assert.deepEqual([c.keys[0].v, c.keys[40].v], ends);
  const d = curve([[0, 0], [1, 5], [2, 0]]);
  assert.equal(smoothKeys(d, { strength: 0 }), 1);
  assert.deepEqual(pairs(d), [[0, 0], [1, 5], [2, 0]]);
});

test('ずらす・消す・置く', () => {
  const c = curve([[1, 1], [5, 5], [6, 6], [10, 10]]);
  assert.equal(shiftKeys(c, { range: [5, 6], frames: 4 }), 2);
  assert.deepEqual(pairs(c), [[1, 1], [9, 5], [10, 6]]);
  assert.equal(shiftKeys(c, { range: [2, 3], frames: 1 }), 0);
  assert.equal(deleteKeys(c, { range: [0, 99] }), -1);
  assert.equal(deleteKeys(c, { range: [9, 9] }), 1);
  assert.equal(setKeys(c, { range: [0, 20], keys: [[3, 1], [2, 7], [3, 4]] }), 2);
  assert.deepEqual(pairs(c), [[2, 7], [3, 4]]);
  putKeys(c, [{ t: 2, v: 0, tin: 1, tout: 1, fx: null }]);
  assert.deepEqual(pairs(c), [[2, 0], [3, 4]]);
});
