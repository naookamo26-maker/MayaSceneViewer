// 使い勝手のための小さな判定: 開き直しの見分け・表示の設定の読み戻し・階層の絞り込み・操作方法の検索
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mostlySameNodes, sceneIdentity } from '../src/reopen.js';
import { validSettings } from '../src/prefs.js';
import { nameMatcher } from '../src/ui.js';
import { searchHelp, sectionsFor } from '../src/helpDialog.js';

test('開き直し: 同じファイルだけを同じシーンとみなす', () => {
  const at = (path, more) => sceneIdentity({ source: { kind: 'ma', path, ...more } });
  assert.equal(at('/a/x.ma'), at('/a/x.ma'));
  assert.notEqual(at('/a/x.ma'), at('/b/x.ma'));
  assert.notEqual(at('x.ma', { packagePath: '/a/x.msv' }), at('x.ma', { packagePath: '/b/x.msv' }));
  assert.equal(sceneIdentity({}), '');
  assert.equal(sceneIdentity({}, { fileName: 'x.msv' }), 'file:x.msv');
  const n = (...p) => p.map((path) => ({ path }));
  assert.ok(mostlySameNodes(n('|a', '|b'), n('|a', '|c', '|d')));
  assert.ok(!mostlySameNodes(n('|a', '|b', '|c'), n('|a', '|x')));
  assert.ok(!mostlySameNodes([], n('|a')));
});

test('表示の設定: 型の違う値・知らない項目は使わない', () => {
  const d = { wire: false, jointSize: 1, shading: 'smooth', maps: { normal: true, ao: false }, controlHidden: [] };
  const keys = Object.keys(d);
  assert.deepEqual(validSettings({ wire: true, jointSize: '2', shading: null, maps: { ao: true }, controlHidden: {}, other: 1 }, d, keys),
    { wire: true, maps: { normal: true, ao: true } });
  assert.deepEqual(validSettings('x', d, keys), {});
});

test('階層の絞り込み: 名前の一部とワイルドカード', () => {
  const hit = (f, ...names) => names.filter(nameMatcher(f));
  assert.deepEqual(hit('RIS', 'wrist', 'elbow'), ['wrist']);
  assert.deepEqual(hit('wri*', 'wrist', 'L_wrist', 'arm:wrist'), ['wrist', 'arm:wrist']);
  assert.deepEqual(hit('*_ctrl', 'a_ctrl', 'a_ctrl1'), ['a_ctrl']);
  assert.deepEqual(hit('arm:*', 'arm:wrist', 'leg:wrist'), ['arm:wrist']);
  assert.deepEqual(hit('u_jnt?', 'u_jnt1', 'u_jnt10'), ['u_jnt1']);
  assert.deepEqual(hit('a.b[*', 'a.b[1]', 'axb[1]'), ['a.b[1]']);
});

test('操作方法: ブラウザ用の項目と検索', () => {
  const all = JSON.parse(readFileSync(new URL('../../ma_viewer/web/help.json', import.meta.url), 'utf8'));
  const b = sectionsFor(all, 'browser');
  assert.equal(b.filter((s) => s.name === 'メニュー').length, 1);
  assert.ok(!JSON.stringify(b).includes('Ctrl+O'));
  assert.ok(searchHelp(b, 'f8').some((s) => s.name === '選択' && s.rows.every((r) => /F8/.test(r.ops.join() + r.text))));
  assert.equal(searchHelp(b, '存在しない操作').length, 0);
});
