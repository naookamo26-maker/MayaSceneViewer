// 橋渡し（MCP サーバー）のテスト: まとめた server/index.mjs を実際に起動し、偽のビューア（HTTP）につないで確かめる。
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { toState, toViews } from '../src/tools.js';
import { configured, launchCommand } from '../src/viewer.js';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'msv-mcp-'));
const calls = [];
const answers = {
  'app.info': () => ({ version: '1.53.0', scene: 3, load: { state: 'ready', name: 'a.ma' }, path: 'C:/secret/a.ma' }),
  'scene.info': () => ({ name: 'a.ma', scene: 3, counts: { nodes: 2 } }),
  'state.get': () => ({ version: 1, frame: 1, settings: {} }),
  'state.set': (p) => ({ state: { version: 1, settings: {}, frame: p.frame } }),
  'nodes.find': () => ({ total: 1, nodes: [{ path: '|a' }] }),
  'nodes.get': (p) => { throw Object.assign(new Error(`${p.nodes[0]} はシーンにありません。`), { data: { kind: 'node_not_found', candidates: ['|wrist'] } }); },
  'takes.create': (p) => ({ index: 1, name: p.name }),
  'takes.export': (p) => { writeFileSync(p.path, 'x'); return { path: p.path, bytes: 1, takes: ['a'], scene: 3 }; },
  'scene.export': (p) => { writeFileSync(p.path, 'x'); return { path: p.path, bytes: 1, takes: 1, scene: 3 }; },
  'takes.add': () => ({ added: 1 }),
  'image.capture': (p) => {
    if (p.path) { writeFileSync(p.path, 'png'); return { width: p.width, height: p.height, bytes: 3, path: p.path }; }
    return { width: p.width, height: p.height, format: p.format, data: 'A'.repeat(p.quality > 0.8 ? 900 * 1024 : 100) };
  },
};
const fake = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const m = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    calls.push({ method: m.method, params: m.params, auth: req.headers.authorization, client: req.headers['x-viewer-client'] });
    let out;
    try { out = { result: answers[m.method](m.params) }; } catch (e) { out = { error: { message: e.message, data: e.data } }; }
    res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...out }));
  });
});
let client;
const env = { ...process.env, MA_VIEWER_API_DIR: path.join(tmp, 'api'), MSV_OUTPUT_DIR: path.join(tmp, 'out'), MSV_VIEWER: '${user_config.viewer}' };
const call = async (name, args = {}) => client.callTool({ name, arguments: args });
const last = (method) => [...calls].reverse().find((c) => c.method === method);

const connect = async (mode) => {
  const c = new Client({ name: 'test', version: '1' }, mode ? { versionNegotiation: { mode } } : {});
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [new URL('../server/index.mjs', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')], env }));
  return c;
};

before(async () => {
  await new Promise((ok) => { fake.listen(0, '127.0.0.1', ok); });
  client = await connect();
});
after(async () => { await client.close(); fake.close(); rmSync(tmp, { recursive: true, force: true }); });

test('ビューアがなければ、起動の仕方を伝える', async () => {
  const r = await call('viewer_status');
  assert.match(r.content[0].text, /外部からの操作を許可/);
  assert.equal((await call('look')).isError, true);
  (await import('node:fs')).mkdirSync(env.MA_VIEWER_API_DIR, { recursive: true });
  writeFileSync(path.join(env.MA_VIEWER_API_DIR, '1.json'), JSON.stringify({ port: fake.address().port, token: 'tok', pid: 7, active: 1, host: 'standalone' }));
});

test('道具の一覧: 名前・注釈・説明がそろっている（新しい接続の形でも同じ）', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), JSON.parse(readFileSync(new URL('../tools.json', import.meta.url))).map((t) => t.name).sort());
  for (const t of tools) assert.ok(t.description && t.annotations && t.annotations.readOnlyHint !== undefined, t.name);
  const modern = await connect('auto');
  assert.equal(modern.getProtocolEra(), 'modern');
  assert.equal((await modern.listTools()).tools.length, tools.length);
  await modern.close();
});

test('viewer_status: 合言葉を付けて聞き、ファイルのパスは出さない', async () => {
  const r = await call('viewer_status');
  assert.ok(!r.isError);
  assert.ok(!r.content[0].text.includes('secret'));
  assert.equal(last('scene.info').auth, 'Bearer tok');
  assert.equal(last('scene.info').client, 'ai');
});

test('look: 画像を返す。大きすぎるときは品質を下げて撮り直す', async () => {
  const r = await call('look', { frames: [1, 5], directions: ['front'], nodes: ['a'], display: { joints: true } });
  assert.equal(r.content[0].type, 'image');
  assert.equal(r.content[0].mimeType, 'image/jpeg');
  const p = last('image.capture').params;
  assert.equal(p.quality, 0.7);
  assert.deepEqual(p.views.map((v) => v.label), ['front 1 フレーム', 'front 5 フレーム']);
  assert.deepEqual(p.views[1].state, { settings: { joints: true }, frame: 5, camera: { mode: 'fit', nodes: ['a'], direction: 'front' } });
  await call('look');
  assert.equal(last('image.capture').params.state, undefined);       // 何も指定しなければ、いまの画面のまま
});

test('誤り: 候補と、次にすることを伝える', async () => {
  const r = await call('inspect_node', { nodes: ['wrst'] });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /\|wrist/);
  assert.match(r.content[0].text, /find_nodes/);
  assert.equal((await call('look', { nazo: 1 })).isError, true);
});

test('export_file: 決めたフォルダだけに書き、同じ名前は上書きしない', async () => {
  const a = JSON.parse((await call('export_file', { kind: 'image', name: '../../evil.png' })).content[0].text);
  const b = JSON.parse((await call('export_file', { kind: 'image', name: 'evil' })).content[0].text);
  assert.deepEqual([a.saved, b.saved], ['evil.png', 'evil-2.png']);
  assert.deepEqual(readdirSync(env.MSV_OUTPUT_DIR).sort(), ['evil-2.png', 'evil.png']);
  assert.ok(!JSON.stringify(a).includes(tmp));
});

test('make_take: 案を作って見せる。シーン・テイクの書き出しと、テイクとして足す', async () => {
  const edits = [{ op: 'pin', node: 'foot', range: [1, 5], axis: 'xz' }];
  assert.ok(!(await call('make_take', { edits, name: '案' })).isError);
  assert.deepEqual(last('takes.create').params, { edits, name: '案', show: true });
  assert.equal((await call('make_take', { edits: [{ op: 'explode', node: 'foot' }] })).isError, true);
  const a = JSON.parse((await call('export_file', { kind: 'takes', name: '案', takes: [1] })).content[0].text);
  assert.deepEqual([a.saved, last('takes.export').params.takes], ['案.msva', [1]]);
  const b = await call('export_file', { kind: 'scene', name: 'shot' });
  assert.match(b.content[0].text, /shot\.msv/);
  assert.ok(!(JSON.stringify(a) + b.content[0].text).includes(tmp));
  await call('open_scene', { path: 'C:/b.msva', as_take: true });
  assert.equal(last('takes.add').params.path, 'C:/b.msva');
  assert.equal((await call('open_scene', {})).isError, true);
});

test('指定の組み合わせ', () => {
  assert.throws(() => toState({ camera: 'cam', direction: 'front' }));
  assert.deepEqual(toViews({ direction: 'front', views: [{ camera: 'cam' }, { label: 'x' }] }).map((v) => v.state.camera),
    [{ mode: 'scene', path: 'cam' }, { mode: 'fit', nodes: [], direction: 'front', margin: undefined }]);
  assert.throws(() => toViews({ frames: [1, 2, 3, 4], directions: ['front', 'left', 'top', 'back'] }), /12 枚/);
  assert.equal(configured('${user_config.viewer}'), '');
  assert.deepEqual(launchCommand('["python","-m","ma_viewer"]'), ['python', '-m', 'ma_viewer']);
  assert.deepEqual(launchCommand('C:\\tools\\MayaSceneViewer.exe'), ['C:\\tools\\MayaSceneViewer.exe']);
});
