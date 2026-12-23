// マップの読み込み: 同じ画像を使う file ノードが複数あっても、1 回だけ読んで画像を共有する
import test from 'node:test';
import assert from 'node:assert/strict';
import { MapManager, imageKey } from '../src/mapManager.js';

/** 1 × 1 の 24 ビットの TGA */
function tga(r, g, b) {
  const head = new Uint8Array(18);
  head[2] = 2; head[12] = 1; head[14] = 1; head[16] = 24;
  return new Uint8Array([...head, b, g, r]).buffer;
}

const tex = (node, packed, extra = {}) => ({ node, packed, format: 'tga', resolved: null, url: null, ...extra });
const uv = (place2d, repeat) => ({ uv: { place2d, repeat, offset: [0, 0] } });

/** ensure を最後まで待つ。読んだ名前・進み・エラーを返す */
async function load(m, keys, read = () => tga(10, 20, 30)) {
  const out = { reads: [], progress: [], errors: [] };
  out.started = m.ensure(keys, null, { readPacked: async (name) => { out.reads.push(name); return read(name); } },
    (done, total) => out.progress.push([done, total]), (key) => out.errors.push(key));
  await Promise.all([...m.images.values()].map((x) => x.promise));
  await new Promise((r) => setTimeout(r, 0));
  return out;
}

function manager(textures) {
  const m = new MapManager();
  m.reset({ textures });
  return m;
}

test('同じ画像の file ノードは 1 回だけ読み、画像を共有する。UV の配置は file ノードごと', async () => {
  const m = manager([tex('a', 'textures/0.tga', uv(0, [2, 2])), tex('b', 'textures/0.tga', uv(1, [3, 1])), tex('c', 'textures/2.tga')]);
  const r = await load(m, ['0', '1', '2']);
  assert.deepEqual(r.reads, ['textures/0.tga', 'textures/2.tga']);
  assert.equal(r.started, 2);
  assert.deepEqual(r.progress, [[1, 2], [2, 2]]);
  assert.equal(m.loading, 0);
  const [a, b, c] = ['0', '1', '2'].map((k) => m.texture(k, 'scalar:g'));
  assert.notEqual(a, b);
  assert.equal(a.source, b.source);                      // three.js は source が同じなら GPU の画像も共有する
  assert.notEqual(a.source, c.source);
  assert.deepEqual([a.repeat.x, a.repeat.y, b.repeat.x, b.repeat.y, c.repeat.x], [2, 2, 3, 1, 1]);
  assert.equal(m.setPlace2d(1, { reu: 5 }), true);
  assert.deepEqual([a.repeat.x, b.repeat.x], [2, 5]);
  assert.equal(a.image.data[0], 20);
});

test('あとから同じ画像を共有しても、GPU への転送をやり直させない', async () => {
  const m = manager([tex('a', 'x'), tex('b', 'x')]);
  await load(m, ['0', '1']);
  const a = m.texture('0', 'color');
  const version = a.source.version;
  const b = m.texture('1', 'color');
  assert.ok(b.version > 0);
  assert.equal(b.source.version, version);
});

test('読み込み済みの画像を使うマップを足すときは、すぐに使える', async () => {
  const m = manager([tex('a', 'x'), tex('b', 'x')]);
  await load(m, ['0']);
  const r = await load(m, ['0', '1']);
  assert.deepEqual([r.started, r.reads.length, m.loading], [0, 0, 0]);
  assert.ok(m.texture('1', 'color'));
  assert.equal(m.textureStatus(1).status, 'ok');
});

test('読み込み中の画像を使うマップを足すときは、同じ読み込みを待つ', async () => {
  const m = manager([tex('a', 'x'), tex('b', 'x')]);
  const [r0, r1] = await Promise.all([load(m, ['0']), load(m, ['0', '1'])]);
  assert.deepEqual([r0.reads.length, r1.reads.length, r1.started, m.loading], [1, 0, 1, 0]);
  assert.ok(m.texture('0', 'color') && m.texture('1', 'color'));
});

test('読み込めない画像は、それを使う file ノードをすべて知らせる（あとから足したものも）', async () => {
  const m = manager([tex('a', 'x'), tex('b', 'x'), tex('c', 'x')]);
  const fail = () => { throw new Error('だめ'); };
  const r = await load(m, ['0', '1'], fail);
  assert.deepEqual([r.errors, r.progress, r.reads.length], [['0', '1'], [[1, 1]], 1]);
  assert.equal(m.textureStatus(1).message, 'だめ');
  assert.deepEqual((await load(m, ['2'], fail)).errors, ['2']);
});

test('読み込み中に別のシーンを開いたら、前のシーンの結果は入れない', async () => {
  const m = manager([tex('a', 'x')]);
  const before = load(m, ['0']);
  m.reset({ textures: [tex('b', 'x')] });
  await before;
  assert.deepEqual([m.state.size, m.images.size, m.loading], [0, 0, 0]);
  assert.equal((await load(m, ['0'])).reads.length, 1);
});

test('imageKey: ドライブのパスは大文字・小文字と区切りの違いを無視し、ほかのパスは区別する', () => {
  const key = (resolved) => imageKey({ resolved });
  assert.equal(key('C:\\proj\\Tex.png'), key('c:/proj/tex.png'));
  assert.notEqual(key('/proj/Tex.png'), key('/proj/tex.png'));
  assert.notEqual(imageKey({ packed: 'a.webp' }), key('a.webp'));
});
