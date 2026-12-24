// AI に見せる道具（MCP の tools）。ビューアの API（docs/api.md）を、少ない道具と短い返事にまとめる。
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as z from 'zod/v4';
import { configured, instances, ViewerError } from './viewer.js';

const OPEN_WAIT = 50;                         // 秒。AI アプリの待ち時間の上限より短くして、続きは viewer_status で見てもらう
const IMAGE_LIMIT = 700 * 1024;               // 返事に入れる画像の大きさ（base64 の文字数。1 MB を超えると受け取れないアプリがある）
const TEXT_LIMIT = 40000;

export const INSTRUCTIONS = `Maya Scene Viewer（Maya のシーンを Maya なしで見るビューア）を操作します。利用者は同じ画面を見ています。
- はじめに viewer_status で、開いているシーンを確かめます。ノードの名前が分からないときは find_nodes で探します。
- 形・姿勢・見た目の質問には、look で画像を見て答えます。look は利用者の画面を変えません。利用者に見せたいときだけ set_state を使います。
- 向きは Y が上。front はキャラクターが +Z を向いているときの正面、left・right はキャラクターから見た左右です。長さの単位はシーンの単位（ふつう cm）、回転は度です。
- 位置や値は、画像の見た目で推測せず inspect_node で確かめます。動き（足滑り・めり込み・急な動き・距離の変化など）は measure で測り、怪しいフレームを look で確かめます。
- 問題の場所を見つけたら、mark で画面に印を付けると、利用者がクリックでその場所へ移れます。
- 元のシーンファイルは書き換えません。ポーズの変更はビューアの表示だけです。`;

// ---------------------------------------------------------------- 引数の形
const nodeName = z.string().describe('ノードのパスか、1 つに決まる名前');
const direction = z.union([z.enum(['front', 'back', 'left', 'right', 'top', 'bottom', 'perspective']), z.array(z.number()).length(3)])
  .describe('どちら側から見るか。[x, y, z] なら、注視点からカメラへの向き');
const display = z.object({
  shading: z.enum(['smooth', 'flat', 'none']).optional().describe('none はワイヤーフレームだけ'),
  wire: z.boolean().optional().describe('メッシュの線を重ねる'),
  textures: z.boolean().optional(),
  lighting: z.enum(['standard', 'flat']).optional(),
  skin: z.boolean().optional().describe('スキンの変形'),
  joints: z.boolean().optional().describe('ジョイントと骨'),
  xray: z.boolean().optional().describe('ジョイントなどをメッシュ越しに見せる'),
  axes: z.enum(['none', 'selected', 'all']).optional().describe('ジョイントの軸'),
  curves: z.boolean().optional().describe('コントローラーのカーブ'),
  controls: z.boolean().optional().describe('カーブの形のないコントローラーの目印'),
  grid: z.boolean().optional(),
  weightMode: z.enum(['off', 'selected', 'all']).optional().describe('ウェイトの色分け。selected は選択したジョイントの分（select と一緒に使う）'),
  poseSource: z.enum(['bind', 'file']).optional().describe('bind はバインドポーズ'),
  mapView: z.enum(['combined', 'baseColor', 'normal', 'roughness', 'metalness', 'ao', 'emissive', 'opacity']).optional(),
}).describe('表示の設定（変えるものだけ）');
const pose = z.object({
  node: nodeName,
  t: z.array(z.number()).length(3).optional(), r: z.array(z.number()).length(3).optional(), s: z.array(z.number()).length(3).optional(),
  reset: z.boolean().optional().describe('動かした分を消す'),
}).describe('いまの姿勢に足す分（ノード自身のローカル軸。t は移動、r は回転（度）、s は倍率）');
const viewFields = {
  frame: z.number().optional().describe('このフレームで'),
  direction: direction.optional(),
  nodes: z.array(nodeName).max(50).optional().describe('これが画面に収まるように見る（省略時は見えているもの全体。direction も camera も省略すると、いまの画面のまま）'),
  margin: z.number().min(0.2).max(20).optional().describe('余白の倍率（1.05 でほぼいっぱい。2 なら周りも見える）'),
  camera: z.string().optional().describe('シーンのカメラ（名前かパス）から見る'),
  display: display.optional(),
  select: z.array(nodeName).optional().describe('選択して強調する'),
  hide: z.array(nodeName).optional().describe('隠すノード（子も隠れる）'),
  show: z.array(nodeName).optional().describe('表示するノード'),
  poses: z.array(pose).optional(),
  take: z.number().int().optional().describe('テイクの番号（-1 はシーンのアニメーション）'),
};
const place = z.union([z.string(), z.array(z.number()).length(3), z.object({ node: z.string(), vertex: z.number().int().min(0) })])
  .describe('場所: ノードの名前・[x, y, z]・{ node: メッシュ, vertex: 頂点の番号 }');
const frameRange = z.object({ start: z.number().optional(), end: z.number().optional(), step: z.number().positive().optional() }).describe('フレームの範囲（省略時は再生範囲を 1 フレームずつ）');
const measureItem = z.object({
  id: z.string().optional().describe('結果と条件で使う名前'),
  type: z.enum(['position', 'distance', 'angle', 'speed', 'channel', 'lowest'])
    .describe('position: of の位置 / distance: of と to の距離 / angle: of を頂点に from と to がなす角（肘なら of が肘、from が肩、to が手首）/ speed: of の速さ（長さ / 秒。前のフレームからの動き）/ channel: of の attr の値 / lowest: メッシュ of のいちばん低い頂点の高さ'),
  of: place, to: place.optional(), from: place.optional(),
  relative_to: nodeName.optional().describe('position・speed を、このノードから見た値にする'),
  axis: z.enum(['x', 'y', 'z', 'xy', 'xz', 'yz', 'xyz']).optional().describe('この軸の分だけ（y が高さ、xz が地面の上）'),
  attr: z.string().optional().describe('channel の属性（tx・ry など）'),
});
const markItem = z.object({
  type: z.enum(['point', 'text', 'line', 'path', 'vertices']).describe('point: 点 / text: 文字 / line: 2 点を結ぶ線 / path: 動きの軌跡 / vertices: 頂点の色'),
  label: z.string().optional().describe('画面と一覧に出す短い名前'),
  note: z.string().optional().describe('一覧に出す説明'),
  frame: z.number().optional().describe('クリックしたときに移るフレーム'),
  color: z.string().optional().describe('#rrggbb'),
  at: place.optional().describe('point・text・path の場所（ノードなら動きについていく）'),
  from: place.optional(), to: place.optional(),
  frames: frameRange.optional().describe('path の範囲'),
  mesh: nodeName.optional(), vertices: z.array(z.number().int().min(0)).max(20000).optional(),
  values: z.array(z.number()).optional().describe('vertices と同じ数の 0〜1（青 → 黄 → 赤）'),
});
const view = z.object({ label: z.string().optional().describe('画像に書く見出し'), ...viewFields });
const lookFields = {
  ...viewFields,
  frames: z.array(z.number()).min(1).max(12).optional().describe('いくつかのフレームを並べて見る'),
  directions: z.array(direction).min(1).max(6).optional().describe('いくつかの向きを並べて見る'),
  views: z.array(view).min(1).max(12).optional().describe('1 枚ずつ指定して並べる（書いていない項目は、上の指定を使う）'),
};

/** 道具の指定（view）→ API の表示の状態 */
export function toState(v) {
  const s = {};
  if (v.display && Object.keys(v.display).length) s.settings = v.display;
  if (v.take !== undefined) s.takes = { active: v.take };
  if (v.frame !== undefined) s.frame = v.frame;
  if (v.hide || v.show) s.visibility = { hidden: v.hide || [], shown: v.show || [] };
  if (v.poses) s.poses = v.poses.map(({ node, ...p }) => ({ path: node, ...p }));
  if (v.select) s.selection = v.select;
  if (v.camera !== undefined) {
    if (v.direction || v.nodes) throw new ViewerError('camera（シーンのカメラ）と direction・nodes は、一緒には使えません。', { kind: 'invalid_params' });
    s.camera = { mode: 'scene', path: v.camera };
  } else if (v.direction || v.nodes || v.margin) s.camera = { mode: 'fit', nodes: v.nodes || [], direction: v.direction, margin: v.margin };
  return s;
}

/** look の指定 → 並べる 1 枚ずつ（{ label, state }） */
export function toViews(a) {
  const { frames, directions, views, label: _l, ...base } = a;
  let list = views || [{}];
  const each = (values, make) => { if (values) list = list.flatMap((v) => values.map((x) => ({ ...v, ...make(x, v) }))); };
  each(directions, (d, v) => ({ direction: d, label: [v.label, typeof d === 'string' ? d : d.join(',')].filter(Boolean).join(' ') }));
  each(frames, (f, v) => ({ frame: f, label: [v.label, `${f} フレーム`].filter(Boolean).join(' ') }));
  if (list.length > 12) throw new ViewerError(`並べる枚数は 12 枚までです（指定は ${list.length} 枚）。`, { kind: 'invalid_params' });
  return list.map((v) => {
    const one = { ...base, ...v };
    // 1 枚ごとの camera と、全体の direction（その逆も）は、1 枚ごとのほうを使う
    if (v.camera !== undefined) { delete one.direction; delete one.nodes; delete one.margin; }
    else if (v.direction || v.nodes) delete one.camera;
    if (base.display || v.display) one.display = { ...base.display, ...v.display };
    return { label: v.label, state: toState(one) };
  });
}

// ---------------------------------------------------------------- 返事
const text = (v) => {
  let s = typeof v === 'string' ? v : JSON.stringify(v);
  if (s.length > TEXT_LIMIT) s = `${s.slice(0, TEXT_LIMIT)}\n…（長いので省略しました。範囲や数を絞ってください）`;
  return { type: 'text', text: s };
};
const reply = (...content) => ({ content: content.map((c) => (c.type ? c : text(c))) });

const HINTS = {
  node_not_found: 'candidates に近い名前があれば、それを使ってください。なければ find_nodes で探してください。',
  node_ambiguous: 'candidates のパスのどれかを使ってください。',
  no_scene: 'open_scene でファイルを開くか、利用者にシーンを開いてもらってください。',
  loading: '読み込みが終わるまで待って、viewer_status で確かめてください。',
  stopped: '操作をやめて、何をしようとしていたかを利用者に伝えてください。続けてよいかは利用者が決めます。',
  busy: '少し待ってから、もう一度試してください。',
};

function failure(err) {
  if (!(err instanceof ViewerError)) return { isError: true, content: [text(`失敗しました: ${err && err.message || err}`)] };
  const { kind, ...data } = err.data;
  const more = Object.keys(data).length ? `\n${JSON.stringify(data)}` : '';
  return { isError: true, content: [text(`${err.message}${more}${HINTS[kind] ? `\n${HINTS[kind]}` : ''}`)] };
}

/** 書き出し先のフォルダ（AI が書けるのはここだけ） */
export function outputDir(env = process.env) {
  return configured(env.MSV_OUTPUT_DIR) || path.join(os.homedir(), 'Documents', 'MayaSceneViewer');
}

/** 書き出し先のパス。同じ名前のファイルがあれば、-2・-3 … を付ける（上書きしない） */
export async function outputPath(dir, name, ext) {
  const base = path.basename(String(name).replace(/\\/g, '/')).replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(new RegExp(`\\${ext}$`, 'i'), '').replace(/^\.+|[. ]+$/g, '') || 'viewer';
  await fs.mkdir(dir, { recursive: true });
  for (let i = 1; ; i++) {
    const p = path.join(dir, `${base}${i > 1 ? `-${i}` : ''}${ext}`);
    try { await fs.access(p); } catch { return p; }
  }
}

const loadText = (s) => ({ none: '何も開いていません', loading: '読み込み中', building: '組み立て中', animation: 'アニメーションを読み込み中', ready: '表示中', failed: '読み込み失敗' }[s] || s);

/** 道具の一覧を server に登録する */
export function registerTools(server, link, env = process.env) {
  const tool = (name, title, description, shape, annotations, run) => server.registerTool(name, {
    title, description, inputSchema: z.object(shape).strict(), annotations: { title, openWorldHint: false, ...annotations },
  }, async (args) => {
    try { return await run(args); } catch (err) { return failure(err); }
  });
  const READ = { readOnlyHint: true };
  const CHANGE = { readOnlyHint: false, destructiveHint: false };

  /** シーンの概要（AI に渡す形。ファイルのパスは出さない） */
  const describe = async () => {
    const { data: _d, ...info } = await link.call('scene.info', {});
    return info;
  };

  tool('viewer_status', 'ビューアの状態', 'ビューアが動いているか・開いているシーンの概要（数・範囲・カメラ・フレームの範囲・テイク）・読み込みの進み具合・いまの表示を調べる。', {
    use_viewer: z.number().int().optional().describe('いくつか開いているとき、使うビューアの番号（この道具の返事の viewers にある id）'),
  }, READ, async (a) => {
    const list = await instances();
    if (a.use_viewer !== undefined) {
      if (!list.some((i) => i.pid === a.use_viewer)) throw new ViewerError('その番号のビューアは動いていません。', { kind: 'not_running', viewers: list.map((i) => i.pid) });
      link.pid = a.use_viewer;
    }
    const now = await link.find();
    if (!now) return reply(link.command ? 'ビューアは動いていません。open_scene で起動して開けます。' : 'ビューアは動いていません（または、［設定］→［外部からの操作を許可］がオフです）。利用者に起動してもらってください。');
    const { load } = now.app;
    const out = { viewer: { id: now.pid, version: now.app.version, in: now.host === 'maya' ? 'Maya の中' : '単体' }, state: loadText(load.state) };
    if (list.length > 1) out.viewers = list.map((i) => ({ id: i.pid, title: i.title }));
    if (load.progress !== undefined && ['loading', 'building'].includes(load.state)) out.progress = load.progress;
    if (load.error) out.error = load.error;
    if (now.app.stopped) out.stopped = '利用者が操作を止めています。見ることはできますが、変えることはできません。';
    if (now.app.scene && !['loading', 'building'].includes(load.state)) {
      out.scene = await describe();
      const { version: _v, ...state } = await link.call('state.get', {});
      out.showing = state;
    }
    return reply(out);
  });

  tool('open_scene', 'シーンを開く', 'シーンファイル（.ma・.msv・共通 JSON）をビューアで開く。ビューアが動いていなければ起動する。利用者が見ているシーンは閉じるので、別のシーンを開いているときは、開いてよいか分かっているときだけ使う。', {
    path: z.string().describe('ファイルの絶対パス'),
  }, CHANGE, async (a) => {
    if (!(await link.find())) await link.launch();
    try {
      const { data: _d, ...info } = await link.call('scene.open', { path: a.path, timeout: OPEN_WAIT }, (OPEN_WAIT + 20) * 1000);
      return reply(info);
    } catch (err) {
      if (err.kind !== 'timeout') throw err;
      return reply('大きなシーンなので、まだ読み込んでいます。少し待ってから viewer_status で確かめてください。');
    }
  });

  tool('find_nodes', 'ノードを探す', 'ノードを名前（* は任意の文字）・種類・リグでの役割で探す。返事の数は total、続きは next_offset。', {
    name: z.string().optional().describe('例: *wrist*、*_L_*。大文字と小文字は区別しない'),
    type: z.string().optional().describe('joint・transform・mesh・curve・camera・locator など'),
    role: z.enum(['any', 'ik', 'pole', 'spline', 'constraint', 'aim', 'switch', 'driven', 'locator', 'other']).optional().describe('コントローラーの役割（any はコントローラーすべて）'),
    under: nodeName.optional().describe('このノードの下だけ'),
    animated: z.boolean().optional().describe('キーのあるものだけ'),
    limit: z.number().int().min(1).max(200).optional(),
    offset: z.number().int().min(0).optional(),
  }, READ, async (a) => reply(await link.call('nodes.find', a)));

  tool('inspect_node', 'ノードを調べる', 'ノードの位置・回転・値・ロック・動かしているもの・スキンなどを調べる。trace を付けると、何が動かしているか（up）・何を動かしているか（down）を、コンストレイント・IK・計算ノードを通してたどる。親が動いて動いているときは、親のノードを調べる。', {
    nodes: z.array(nodeName).min(1).max(20),
    frame: z.number().optional().describe('このフレームでの値（省略時は、いま表示しているフレーム）'),
    keys: z.boolean().optional().describe('キーの一覧（フレーム・値・接線）も返す'),
    key_attrs: z.array(z.string()).optional().describe('keys で返す属性（tx・r など）'),
    key_range: z.array(z.number()).length(2).optional().describe('keys で返すフレームの範囲 [開始, 終了]'),
    weights: z.object({
      vertices: z.array(z.number().int().min(0)).max(200).optional().describe('この頂点のウェイト'),
      joint: nodeName.optional().describe('このジョイントのウェイトが付いた頂点'),
      mirror: z.boolean().optional().describe('左右で対になる頂点を比べ、差の大きい順に返す'),
      tolerance: z.number().positive().optional(), limit: z.number().int().min(1).max(300).optional(),
    }).optional().describe('スキンのウェイト（nodes はメッシュ）。{} ならインフルエンスごとのまとめ'),
    trace: z.enum(['up', 'down']).optional(),
    trace_attr: z.string().optional().describe('この属性からたどる（例 rx・t）'),
    trace_depth: z.number().int().min(1).max(20).optional().describe('たどる段数（既定 4）'),
  }, READ, async (a) => {
    const out = await link.call('nodes.get', { nodes: a.nodes, frame: a.frame });
    if (a.keys) out.keys = await link.call('anim.keys', { nodes: a.nodes, attrs: a.key_attrs, range: a.key_range });
    if (a.weights) {
      out.weights = [];
      for (const n of a.nodes) out.weights.push(await link.call('skin.weights', { mesh: n, ...a.weights }));
    }
    if (a.trace) {
      out.trace = [];
      for (const n of a.nodes) out.trace.push(await link.call('rig.trace', { node: n, direction: a.trace, attr: a.trace_attr, depth: a.trace_depth }));
    }
    return reply(out);
  });

  tool('measure', '動きを測る', 'フレームごとの位置・距離・角度・速さ・値を測る。where を付けると、条件に合うフレームの区間だけを探せる（例: 足滑り = 足首の高さ（position・axis y）が低いのに、speed・axis xz が大きい区間。着地した瞬間を除くため min_frames は 2 以上にする）。フレームごとの値は 60 フレームまで返し、それより長いときはまとめ（最小・最大とそのフレーム）と区間だけを返す。画面は変わらない。', {
    measures: z.array(measureItem).min(1).max(20),
    frames: frameRange.optional(),
    where: z.array(z.object({ measure: z.string().describe('measures の id'), above: z.number().optional(), below: z.number().optional() })).optional().describe('すべてに合うフレームを探す'),
    min_frames: z.number().int().min(1).optional().describe('続いたフレームがこれより短い区間は除く'),
    gap: z.number().int().min(0).optional().describe('この数までの途切れはつなげる'),
    values: z.boolean().optional().describe('長くてもフレームごとの値を返す（300 フレームまで）'),
  }, READ, async (a) => {
    const out = await link.call('rig.sample', a, 600000);
    if (out.frames.count > (a.values ? 300 : 60) || a.values === false) {
      delete out.at;
      for (const m of out.measures) delete m.values;
      if (a.values !== false) out.note = 'フレームごとの値は省略しました。frames を絞るか step を大きくすると返します。';
    }
    return reply(out);
  });

  tool('mark', '画面に印を付ける', '利用者の画面に、点・文字・線・動きの軌跡・頂点の色と、クリックでその場所へ移る一覧を出す。前に付けた印は消える（add で残す）。look の画像にも写る。ファイルには保存しない。', {
    title: z.string().optional().describe('一覧の見出し'),
    items: z.array(markItem).max(100).optional(),
    add: z.boolean().optional().describe('前の印を残して足す'),
    clear: z.boolean().optional().describe('true なら印をすべて消す（ほかの項目は使わない）'),
  }, CHANGE, async ({ clear, ...a }) => reply(await (clear ? link.call('marks.clear', {}) : link.call('marks.set', { ...a, items: a.items || [] }))));

  const capture = async (a, w, h, extra) => {
    const views = toViews(a);
    const one = views.length === 1 && !views[0].label;
    const params = { width: w, height: h, ...extra };
    if (!one) params.views = views;
    else if (Object.keys(views[0].state).length) params.state = views[0].state;
    return link.call('image.capture', params);
  };

  tool('look', '画像で見る', '画面を画像で見る。フレーム・向き・見る対象・表示の設定を指定でき、いくつか並べて 1 枚にもできる。利用者の画面は変わらない。何も指定しなければ、いまの画面をそのまま見る。', {
    ...lookFields,
    size: z.enum(['small', 'normal', 'large']).optional().describe('全体の大きさ（既定 normal = 長い辺が約 1200。細かいところを見るなら large か、nodes で寄る）'),
  }, READ, async ({ size, ...a }) => {
    const n = toViews(a).length;
    const cols = Math.ceil(Math.sqrt(n));
    const long = { small: 720, normal: 1200, large: 1568 }[size || 'normal'];
    const w = Math.max(240, Math.floor(long / cols)), h = Math.round(w * (n > 1 ? 0.8 : 0.75));
    let img;
    for (const quality of [0.88, 0.7, 0.45]) {
      img = await capture(a, w, h, { format: 'jpeg', quality });
      if (img.data.length <= IMAGE_LIMIT) break;
    }
    const { data, format: _f, ...info } = img;
    return reply({ type: 'image', data, mimeType: 'image/jpeg' }, info);
  });

  tool('set_state', '利用者の画面を変える', '利用者が見ている画面を変える（フレーム・再生・視点・表示の設定・選択・表示と非表示・ポーズ・テイク）。書いた項目だけ変わる。自分で見るだけなら look を使う。利用者は画面のボタンで、操作の前の表示に戻せる。', {
    ...viewFields,
    range: z.array(z.number()).length(2).optional().describe('再生範囲 [開始, 終了]'),
    playing: z.boolean().optional().describe('再生する・止める'),
    unhide: z.array(nodeName).optional().describe('表示をファイルの状態に戻すノード'),
    restore: z.boolean().optional().describe('true なら、これまでの操作の前の表示に戻す（ほかの項目は使わない）'),
  }, CHANGE, async ({ restore, range, playing, unhide, ...v }) => {
    if (restore) return reply((await link.call('session.restore', {})).restored ? '操作の前の表示に戻しました。' : '戻すものはありません。');
    const s = toState(v);
    if (range) s.range = range;
    if (playing !== undefined) s.playing = playing;
    if (unhide) s.visibility = { ...s.visibility, reset: unhide };
    if (!Object.keys(s).length) throw new ViewerError('変える項目がありません。', { kind: 'invalid_params' });
    const { state: { settings: _s, version: _v, ...state }, notes } = await link.call('state.set', s);
    return reply(notes ? { ...state, notes } : state);
  });

  tool('export_file', 'ファイルに書き出す', `画像を、利用者が決めた書き出し用のフォルダに保存する。同じ名前のファイルがあれば、番号を付けて別の名前にする（上書きしない）。元のシーンファイルは書き換えない。`, {
    kind: z.enum(['image']).describe('image: 画像（PNG）'),
    name: z.string().describe('ファイルの名前（フォルダは指定できない）'),
    width: z.number().int().min(16).max(4096).optional().describe('1 枚分の幅（既定 1920）'),
    height: z.number().int().min(16).max(4096).optional().describe('1 枚分の高さ（既定 1080）'),
    background: z.string().optional().describe('背景の色 #rrggbb か transparent'),
    ...lookFields,
  }, CHANGE, async ({ kind: _k, name, width = 1920, height = 1080, background, ...a }) => {
    const p = await outputPath(outputDir(env), name, '.png');
    const r = await capture(a, width, height, { path: p, background });
    return reply({ saved: path.basename(p), folder: '書き出し用のフォルダ', width: r.width, height: r.height, bytes: r.bytes });
  });
}
