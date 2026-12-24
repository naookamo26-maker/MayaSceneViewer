// 外部からの操作（api.js）のうち、測る部分: フレームごとの位置・距離・角度・速さ、キー、スキンのウェイト。
// フレームごとの値は、表示に使っている評価をそのまま動かして読む（リグ・ポーズ確認の追加分・スキンの変形も、画面と同じ値になる）。
import { Matrix4, Vector3 } from 'three';
import { evaluateCurve, INFINITY, TANGENT } from './animation.js';
import { sideFromName } from './controlRoles.js';
import { collectChannels, curveAxis } from './curveEditor.js';
import { vertexWorldPosition, worldMatrixOf } from './sceneBuilder.js';
import { vertexWeights } from './weights.js';
import { ApiError, applyState, invalid, readyTakes, restoreView, snapshotView } from './apiState.js';
import { round, shownLocal } from './apiQueries.js';

const MAX_FRAMES = 20000;
const MAX_MEASURES = 50;
const CHUNK_MS = 60;                       // これだけ続けて計算したら、画面に戻す（利用者の操作を止めない）
const MAX_KEYS = 5000;
const MAX_VERTEX_READS = 50e6;

// ---------------------------------------------------------------------- 場所
/** 場所の指定（ノードの名前・[x, y, z]・{ node, vertex }）を確かめて、いまの位置を読む関数を作る。nodes: 選ぶときのノード */
export function resolvePlace(app, names, v, param) {
  if (Array.isArray(v)) {
    if (v.length !== 3 || !v.every(Number.isFinite)) throw invalid(`${param} の座標は [x, y, z] の数です。`, { param });
    return { read: (t) => t.fromArray(v), nodes: [], fixed: true };
  }
  if (typeof v === 'string') {
    const ni = names.find(v);
    return { read: (t) => t.setFromMatrixPosition(worldMatrixOf(app.built.nodeObjects[ni])), nodes: [ni] };
  }
  if (v && typeof v === 'object' && typeof v.node === 'string') {
    if (v.vertex === undefined) return resolvePlace(app, names, v.node, param);
    const e = meshOf(app, names, v.node);
    if (!(Number.isInteger(v.vertex) && v.vertex >= 0 && v.vertex < e.vertexCount)) throw invalid(`${e.name} の頂点は 0〜${e.vertexCount - 1} です。`, { param });
    return { read: (t) => vertexWorldPosition(e, v.vertex, app.settings.skin, t), nodes: [e.transform], vertex: v.vertex };
  }
  throw invalid(`${param} は、ノードの名前・[x, y, z]・{ node, vertex } のどれかです。`, { param });
}

/** メッシュを、メッシュか transform の名前で決める */
export function meshOf(app, names, name) {
  const exact = app.built.meshes.filter((e) => e.data.path === name || e.name === name);
  if (exact.length === 1) return exact[0];
  const ni = names.find(name);
  const hits = app.built.meshes.filter((e) => e.transform === ni);
  if (hits.length === 1) return hits[0];
  if (hits.length) throw new ApiError('node_ambiguous', `${name} にはメッシュが ${hits.length} 個あります。`, { candidates: hits.map((e) => e.data.path) });
  throw new ApiError('node_not_found', `${name} はメッシュではありません。`, { name, candidates: app.built.meshes.slice(0, 20).map((e) => e.data.path) });
}

// ---------------------------------------------------------------------- 数の並び
/** frames の指定（省略・{ start, end, step }・数の配列）→ フレームの一覧 */
export function frameList(frames, clip) {
  if (Array.isArray(frames)) {
    if (!frames.length || frames.length > MAX_FRAMES || !frames.every(Number.isFinite)) throw invalid(`frames は 1〜${MAX_FRAMES} 個の数です。`, { param: 'frames' });
    return [...frames].sort((a, b) => a - b);
  }
  const { start = clip.start, end = clip.end, step = 1, ...rest } = frames || {};
  if (Object.keys(rest).length) throw invalid('frames は { start, end, step } か、フレームの配列です。', { param: 'frames', allowed: ['start', 'end', 'step'] });
  if (![start, end, step].every(Number.isFinite) || end < start || step <= 0) throw invalid('frames は start <= end、step > 0 にしてください。', { param: 'frames' });
  const n = Math.floor((end - start) / step + 1e-9) + 1;
  if (n > MAX_FRAMES) throw invalid(`フレームは ${MAX_FRAMES} 個までです（指定は ${n} 個）。step を大きくしてください。`, { param: 'frames' });
  return Array.from({ length: n }, (_, i) => +(start + i * step).toFixed(6));
}

/** 値の並びのまとめ（最小・最大とそのフレーム・最初・最後・平均）。値のないフレーム（null）は除く */
export function summarize(frames, values) {
  let min = null, max = null, sum = 0, n = 0, first = null, last = null;
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) return;
    if (first === null) first = v;
    last = v;
    sum += v; n++;
    if (!min || v < min.value) min = { value: v, frame: frames[i] };
    if (!max || v > max.value) max = { value: v, frame: frames[i] };
  });
  if (!n) return { count: 0 };
  return { min: { ...min, value: round(min.value, 5) }, max: { ...max, value: round(max.value, 5) }, first: round(first, 5), last: round(last, 5), mean: round(sum / n, 5) };
}

/** 条件に合うフレームが続く区間 [{ from, to }]（frames の番号）。gap 個までの途切れはつなげる */
export function runs(flags, minLength = 1, gap = 0) {
  const out = [];
  flags.forEach((on, i) => {
    if (!on) return;
    const last = out[out.length - 1];
    if (last && i - last.to <= gap + 1) last.to = i; else out.push({ from: i, to: i });
  });
  return out.filter((r) => r.to - r.from + 1 >= minLength);
}

/** 角度（度）の並びを、360 度の飛びがないようにつなげる */
export function unwrap(values) {
  let add = 0;
  return values.map((v, i) => {
    if (i && v !== null && values[i - 1] !== null) {
      const d = v - values[i - 1];
      if (d > 180) add -= 360; else if (d < -180) add += 360;
    }
    return v === null ? null : v + add;
  });
}

// ---------------------------------------------------------------------- フレームを動かして読む
/**
 * 一時的に表示の状態 plan（validateState の結果）とテイク entry を当てて run し、元の表示に戻す（描く前に戻すので、画面には出ない）。
 * entry は一覧にないもの（作りかけの案）でもよい
 */
export function during(api, plan, entry, run) {
  const app = api.app;
  const added = entry && !app.takes.includes(entry);
  const snap = snapshotView(app);
  api.quiet++;
  try {
    if (added) app.takes.push(entry);
    if (entry && app.takes[app.activeTake] !== entry && !app.setTake(app.takes.indexOf(entry), { quiet: true })) throw new ApiError('internal', 'テイクを当てられませんでした。');
    applyState(app, { ...plan, playing: false }, { history: false });
    return run();
  } finally {
    restoreView(app, snap, { history: true });
    if (added) { app.takes.splice(app.takes.indexOf(entry), 1); app.takePanel.render(); }
    api.quiet--;
  }
}

/** 番号のテイク（省略・いまのテイクなら null）。-1 はシーンのアニメーション（{ take: -1 }） */
export function takePlan(app, n) {
  if (n === undefined) return {};
  const ready = readyTakes(app);
  if (n !== -1 && !ready[n]) throw invalid(`take は -1（シーンのアニメーション）${ready.length ? `〜${ready.length - 1}` : 'だけです（テイクはありません）'}。`, { param: 'take' });
  return { take: n };
}

/**
 * frames を順に表示の評価で動かし、read(番号) を呼ぶ。描く前に元の表示に戻すので、画面には出ない。
 * 長いときは、ときどき元に戻して画面に制御を返す。plan・entry: そのあいだの表示の状態とテイク（during と同じ）
 */
export async function overFrames(api, frames, read, plan = {}, entry = null) {
  const app = api.app, data = app.data;
  let i = 0;
  while (i < frames.length) {
    during(api, { ...plan, frame: frames[i] }, entry, () => {
      const t0 = performance.now();
      read(i++);
      while (i < frames.length && performance.now() - t0 < CHUNK_MS) { app.applyFrame(frames[i], true); read(i++); }
    });
    if (i < frames.length) {
      await new Promise((ok) => { setTimeout(ok, 0); });
      if (app.data !== data || !app.built) throw new ApiError('scene_changed', '測っているあいだに、シーンが変わりました。');
    }
  }
}

const axesOf = (m, param) => {
  const s = m.axis === undefined ? 'xyz' : m.axis;
  if (typeof s !== 'string' || !/^(?=.)x?y?z?$/.test(s)) throw invalid(`${param}.axis は x・y・z・xy・xz・yz・xyz のどれかです。`, { param: `${param}.axis` });
  return ['x', 'y', 'z'].filter((a) => s.includes(a));
};
const lengthOn = (v, axes) => Math.hypot(...axes.map((a) => v[a]));

const KEYS = {
  position: ['of', 'relative_to', 'axis'], distance: ['of', 'to', 'axis'], angle: ['of', 'from', 'to'], speed: ['of', 'relative_to', 'axis'],
  channel: ['of', 'attr'], lowest: ['of'],
};

/** 測るもの 1 つを確かめて、フレームごとに読む関数と、読んだ並びを仕上げる関数を作る */
function prepareMeasure(api, m, i, frames) {
  const app = api.app, names = api.nodeNames(), param = `measures[${i}]`, { fps } = app.clip;
  if (!m || typeof m !== 'object' || !KEYS[m.type]) throw invalid(`${param}.type は ${Object.keys(KEYS).join('・')} のどれかです。`, { param, allowed: Object.keys(KEYS) });
  const allowed = ['id', 'type', ...KEYS[m.type]];
  for (const k of Object.keys(m)) if (!allowed.includes(k)) throw invalid(`${param}（${m.type}）に ${k} はありません。`, { param: `${param}.${k}`, allowed });
  const id = m.id === undefined ? `m${i + 1}` : String(m.id);
  const place = (k) => {
    if (m[k] === undefined) throw invalid(`${param}（${m.type}）には ${k} が必要です。`, { param: `${param}.${k}` });
    return resolvePlace(app, names, m[k], `${param}.${k}`);
  };
  const out = { id, type: m.type, unit: '長さ', raw: new Array(frames.length).fill(null) };
  if (m.type === 'position' || m.type === 'speed') {
    const p = place('of'), axes = axesOf(m, param);
    const rel = m.relative_to === undefined ? null : app.built.nodeObjects[names.find(m.relative_to)];
    const inv = new Matrix4();
    out.read = (k) => {
      const v = p.read(new Vector3());
      if (rel) v.applyMatrix4(inv.copy(worldMatrixOf(rel)).invert());
      out.raw[k] = v;
    };
    if (m.type === 'position') {
      out.finish = () => { out.values = out.raw.map((v) => (axes.length === 1 ? v[axes[0]] : axes.map((a) => v[a]))); out.axes = axes; };
    } else {
      out.unit = '長さ / 秒';
      out.finish = () => {
        out.values = out.raw.map((v, k) => (k ? (lengthOn(v.clone().sub(out.raw[k - 1]), axes) / (frames[k] - frames[k - 1])) * fps : null));
        if (frames.length > 1) out.values[0] = out.values[1];                    // 最初のフレームは、次のフレームまでの速さ
      };
    }
  } else if (m.type === 'distance') {
    const a = place('of'), b = place('to'), axes = axesOf(m, param);
    out.read = (k) => { out.raw[k] = lengthOn(a.read(new Vector3()).sub(b.read(new Vector3())), axes); };
  } else if (m.type === 'angle') {
    const c = place('of'), a = place('from'), b = place('to');
    out.unit = '度';
    out.read = (k) => {
      const o = c.read(new Vector3()), u = a.read(new Vector3()).sub(o), v = b.read(new Vector3()).sub(o);
      out.raw[k] = u.lengthSq() < 1e-16 || v.lengthSq() < 1e-16 ? null : (u.angleTo(v) * 180) / Math.PI;
    };
  } else if (m.type === 'lowest') {
    const e = meshOf(app, names, m.of), v = new Vector3();
    if (e.vertexCount * frames.length > MAX_VERTEX_READS) {
      throw invalid(`${e.name} は頂点が多いので、測るフレームを ${Math.floor(MAX_VERTEX_READS / e.vertexCount)} 個までにしてください。`, { param: 'frames' });
    }
    out.vertices = [];
    out.read = (k) => {
      let low = Infinity, at = -1;
      for (let i2 = 0; i2 < e.vertexCount; i2++) { const { y } = vertexWorldPosition(e, i2, app.settings.skin, v); if (y < low) { low = y; at = i2; } }
      out.raw[k] = low; out.vertices[k] = at;
    };
    out.after = (s) => { if (s.min) s.min.vertex = out.vertices[frames.indexOf(s.min.frame)]; };
  } else {
    if (typeof m.of !== 'string' || typeof m.attr !== 'string') throw invalid(`${param}（channel）には of（ノード）と attr（tx・ry など）が必要です。`, { param });
    const ni = names.find(m.of);
    const direct = collectChannels(app.clip, app.rig, ni).find((c) => c.attr === m.attr && !c.via && curveAxis(c.curve) === 'time');
    const part = /^([trs])([xyz])$/.exec(m.attr);
    if (!direct && !part) throw invalid(`${m.of} の ${m.attr} は測れません。tx〜sz か、キーのある属性にしてください。`, { param: `${param}.attr`, allowed: collectChannels(app.clip, app.rig, ni).filter((c) => !c.via).map((c) => c.attr) });
    out.unit = part ? { t: '長さ', r: '度', s: '倍率' }[part[1]] : '属性の値';
    if (direct && !(app.pose && app.pose.has(ni))) out.read = (k) => { out.raw[k] = evaluateCurve(direct.curve, frames[k]); };
    else {
      out.read = (k) => { out.raw[k] = shownLocal(app, ni)[part[1]]['xyz'.indexOf(part[2])]; };
      if (part[1] === 'r') out.finish = () => { out.values = unwrap(out.raw); };
    }
  }
  if (!out.finish) out.finish = () => { out.values = out.raw; };
  return out;
}

/** rig.sample: フレームごとの値と、条件に合う区間 */
export async function sample(api, p) {
  const app = api.app, plan = takePlan(app, p.take);
  if (!app.clip && !(p.take >= 0)) throw new ApiError('no_animation', 'このシーンにはアニメーションがないので、フレームごとの値は測れません。');
  if (!Array.isArray(p.measures) || !p.measures.length || p.measures.length > MAX_MEASURES) throw invalid(`measures は 1〜${MAX_MEASURES} 個です。`, { param: 'measures' });
  const { frames, list, fps } = during(api, plan, null, () => {
    if (!app.clip) throw new ApiError('no_animation', 'シーンのアニメーションはありません。テイクの番号を take に渡してください。');
    const fr = frameList(p.frames, app.clip);
    return { frames: fr, list: p.measures.map((m, i) => prepareMeasure(api, m, i, fr)), fps: app.clip.fps };
  });
  if (new Set(list.map((m) => m.id)).size < list.length) throw invalid('measures の id が重なっています。', { param: 'measures' });
  const where = (p.where || []).map((w, i) => {
    const m = list.find((x) => x.id === (w && w.measure));
    if (!m) throw invalid(`where[${i}].measure は、measures の id（${list.map((x) => x.id).join('・')}）のどれかです。`, { param: `where[${i}].measure` });
    const { measure: _m, above, below, ...rest } = w;
    if (Object.keys(rest).length || (above === undefined && below === undefined) || ![above ?? 0, below ?? 0].every(Number.isFinite)) {
      throw invalid(`where[${i}] は { measure, above, below } で、above か below（数）が必要です。`, { param: `where[${i}]` });
    }
    if (m.type === 'position' && axesOf(p.measures[list.indexOf(m)], 'measures').length > 1) throw invalid('where に使う position は、axis を x・y・z のどれか 1 つにしてください。', { param: `where[${i}]` });
    return { m, above, below };
  });
  await overFrames(api, frames, (k) => { for (const m of list) m.read(k); }, plan);

  const out = { frames: { start: frames[0], end: frames[frames.length - 1], count: frames.length, fps }, measures: [] };
  for (const m of list) {
    m.finish();
    const r = { id: m.id, type: m.type, unit: m.unit };
    if (m.axes && m.axes.length > 1) {
      r.axes = m.axes;
      m.axes.forEach((a, k) => { r[a] = summarize(frames, m.values.map((v) => v[k])); });
      r.travel = round(m.raw.reduce((s, v, k) => (k ? s + lengthOn(v.clone().sub(m.raw[k - 1]), m.axes) : 0), 0), 5);
    } else { Object.assign(r, summarize(frames, m.values)); if (m.after) m.after(r); }
    if (p.values !== false) r.values = round(m.values, 5);
    out.measures.push(r);
  }
  if (p.values !== false) out.at = frames;
  if (where.length) {
    const flags = frames.map((_, k) => where.every(({ m, above, below }) => {
      const v = m.values[k];
      return v !== null && (above === undefined || v > above) && (below === undefined || v < below);
    }));
    const found = runs(flags, p.min_frames ?? 1, p.gap ?? 0);
    out.matched = flags.filter(Boolean).length;
    out.intervals = found.slice(0, 200).map((r) => {
      const it = { start: frames[r.from], end: frames[r.to], frames: r.to - r.from + 1 };
      for (const m of list) if (!(m.axes && m.axes.length > 1)) {
        const s = summarize(frames.slice(r.from, r.to + 1), m.values.slice(r.from, r.to + 1));
        if (s.min) it[m.id] = { min: s.min.value, max: s.max.value, max_frame: s.max.frame };
      }
      return it;
    });
    if (found.length > 200) out.more_intervals = found.length - 200;
  }
  return out;
}

// ---------------------------------------------------------------------- キー
const nameIn = (table, v) => { const e = Object.entries(table).find(([, x]) => x === v); return e ? e[0].toLowerCase() : `type${v}`; };

export function keysOf(api, p) {
  if (p.take !== undefined) return during(api, takePlan(api.app, p.take), null, () => keysOf(api, { ...p, take: undefined }));
  const app = api.app;
  if (!app.clip) throw new ApiError('no_animation', 'このシーンにはアニメーションがありません。');
  const nodes = [].concat(p.nodes).map((n) => api.nodeNames().find(n));
  if (!nodes.length || nodes.length > 100) throw invalid('nodes は 1〜100 個で指定してください。', { param: 'nodes' });
  if (p.range && !(p.range.length === 2 && p.range.every(Number.isFinite) && p.range[0] <= p.range[1])) throw invalid('range は [開始, 終了] です。', { param: 'range' });
  const curves = [];
  let left = MAX_KEYS, cut = false;
  for (const ni of nodes) {
    for (const ch of collectChannels(app.clip, app.rig, ni)) {
      if (p.attrs && !p.attrs.includes(ch.attr) && !p.attrs.includes(ch.attr.replace(/[xyz]$/, ''))) continue;
      const c = ch.curve, axis = curveAxis(c);
      const out = { node: app.data.nodes[ni].path, attr: ch.attr, curve: c.name, count: c.n };
      if (ch.via) out.via = ch.via;
      if (axis !== 'time') out.time = axis === 'driver' ? 'ドリブンキー（keys の 1 つ目はフレームではなく、ドライバーの値）' : 'Trax のクリップの中の時間';
      if (c.pre || c.post) out.infinity = { pre: nameIn(INFINITY, c.pre), post: nameIn(INFINITY, c.post) };
      if (c.weighted) out.weighted = true;
      const keys = [];
      for (let i = 0; i < c.n; i++) {
        if (p.range && axis === 'time' && (c.t[i] < p.range[0] || c.t[i] > p.range[1])) continue;
        if (left <= 0) { cut = true; break; }
        left--;
        keys.push([round(c.t[i], 4), round(c.v[i], 5), nameIn(TANGENT, c.tinType[i]), nameIn(TANGENT, c.toutType[i])]);
      }
      out.keys = keys;
      curves.push(out);
    }
  }
  const res = { columns: ['frame', 'value', 'in_tangent', 'out_tangent'], curves };
  if (cut) res.truncated = `キーは ${MAX_KEYS} 個までです。nodes・attrs・range を絞ってください。`;
  if (!curves.length) res.hint = 'キーのある属性はありません。nodes.get の drivenBy や rig.trace で、動かしているノードを調べてください。';
  return res;
}

// ---------------------------------------------------------------------- ウェイト
const SIDES = { L: 'R', R: 'L', l: 'r', r: 'l', Left: 'Right', Right: 'Left', left: 'right', right: 'left', LEFT: 'RIGHT', RIGHT: 'LEFT', Lf: 'Rt', Rt: 'Lf', lf: 'rt', rt: 'lf' };

/** 左右を入れ替えた名前の候補（L_arm → R_arm、leftArm → rightArm）。左右の単語がなければ空 */
export function mirrorNames(name) {
  const out = [];
  const re = /(^|[_:.\d-])(LEFT|RIGHT|Left|Right|left|right|Lf|Rt|lf|rt|L|R|l|r)(?=$|[_.\d-]|[A-Z])|([a-z\d])(Left|Right|L|R)(?=$|[_.\d-]|[A-Z][a-z])/g;
  for (const m of name.matchAll(re)) {
    const word = m[2] || m[4], at = m.index + (m[1] ?? m[3]).length;
    out.push(name.slice(0, at) + SIDES[word] + name.slice(at + word.length));
  }
  return out;
}

export function skinWeights(api, p) {
  const app = api.app, e = meshOf(app, api.nodeNames(), p.mesh);
  if (!e.skin) throw new ApiError('no_skin', `${e.name} にはスキンがありません。`, { candidates: app.built.meshes.filter((x) => x.skin).slice(0, 20).map((x) => x.data.path) });
  const inf = e.data.skin.influences, nodes = app.data.nodes;
  const limit = Math.min(Math.max(p.limit ?? 50, 1), 1000);
  const top = (v, n = 8) => vertexWeights(e.skin, v).filter((w) => w.weight > 0).slice(0, n).map((w) => ({ joint: nodes[inf[w.slot]].name, weight: round(w.weight, 5) }));
  const out = { mesh: e.data.path, vertices: e.vertexCount };
  if (p.vertices) {
    const bad = p.vertices.find((v) => !(Number.isInteger(v) && v >= 0 && v < e.vertexCount));
    if (bad !== undefined || p.vertices.length > 1000) throw invalid(`vertices は 0〜${e.vertexCount - 1} の番号で、1000 個までです。`, { param: 'vertices' });
    out.weights = p.vertices.map((v) => ({ vertex: v, position: round(vertexWorldPosition(e, v, app.settings.skin, new Vector3()).toArray(), 4), weights: top(v, 32) }));
    return out;
  }
  if (p.joint) {
    const slot = inf.indexOf(api.nodeNames().find(p.joint));
    if (slot < 0) throw invalid(`${p.joint} は ${e.name} のインフルエンスではありません。`, { param: 'joint', allowed: inf.map((ni) => nodes[ni].name).slice(0, 200) });
    const list = [];
    for (let v = 0; v < e.vertexCount; v++) for (let k = e.skin.offsets[v]; k < e.skin.offsets[v + 1]; k++) if (e.skin.slots[k] === slot && e.skin.values[k] > 0) list.push([v, round(e.skin.values[k], 5)]);
    list.sort((a, b) => b[1] - a[1]);
    out.joint = nodes[inf[slot]].path;
    out.influenced = list.length;
    out.columns = ['vertex', 'weight'];
    out.weights = list.slice(0, limit);
    return out;
  }
  if (p.mirror) return { ...out, ...compareMirror(e, inf.map((ni) => nodes[ni]), { limit, tolerance: p.tolerance ?? 0.01, top }) };
  const s = e.skin.stats;
  const sum = new Float64Array(inf.length), max = new Float64Array(inf.length);
  for (let k = 0; k < e.skin.values.length; k++) { const j = e.skin.slots[k], w = e.skin.values[k]; sum[j] += w; if (w > max[j]) max[j] = w; }
  out.problems = { over_8_influences: s.overMax, not_normalized: s.unnormalized, no_weight: s.zero, max_influences: s.maxCount };
  out.influences = inf.map((ni, j) => ({ joint: nodes[ni].path, vertices: s.affected[j], max: round(max[j], 4), total: round(sum[j], 2) })).sort((a, b) => b.total - a.total);
  out.unused = out.influences.filter((x) => !x.vertices).length;
  out.influences = out.influences.filter((x) => x.vertices).slice(0, limit);
  return out;
}

/** 左右（バインド時の X の正負）で対になる頂点のウェイトを比べる */
export function compareMirror(e, joints, { limit, tolerance, top }) {
  const n = e.vertexCount, pos = e.geometry.attributes.position, m = new Matrix4().fromArray(e.data.skin.geomMatrix), v = new Vector3();
  const P = new Float64Array(n * 3);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(pos, e.firstRender[i]).applyMatrix4(m).toArray(P, i * 3);
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], P[i * 3 + k]); hi[k] = Math.max(hi[k], P[i * 3 + k]); }
  }
  const tol = Math.max(Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * 1e-4, 1e-6);
  const cell = tol * 2, key = (x, y, z) => `${x},${y},${z}`, grid = new Map();
  for (let i = 0; i < n; i++) { const k = key(...[0, 1, 2].map((a) => Math.round(P[i * 3 + a] / cell))); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); }
  const find = (x, y, z) => {
    const c = [x, y, z].map((a) => Math.round(a / cell));
    let best = -1, bd = tol;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) {
      for (const i of grid.get(key(c[0] + a, c[1] + b, c[2] + d)) || []) { const r = Math.hypot(P[i * 3] - x, P[i * 3 + 1] - y, P[i * 3 + 2] - z); if (r <= bd) { bd = r; best = i; } }
    }
    return best;
  };
  const byName = new Map(joints.map((j, s) => [j.name, s]));
  const noPair = [];
  const mate = joints.map((j, s) => {
    for (const x of mirrorNames(j.name)) if (byName.has(x)) return byName.get(x);
    if (sideFromName(j.name)) noPair.push(j.name);
    return s;
  });
  const weightsOf = (i) => { const o = new Map(); for (let k = e.skin.offsets[i]; k < e.skin.offsets[i + 1]; k++) if (e.skin.values[k] > 0) o.set(e.skin.slots[k], e.skin.values[k]); return o; };
  let pairs = 0, unpaired = 0;
  const diffs = [];
  for (let i = 0; i < n; i++) {
    if (P[i * 3] < -tol) continue;                                  // +X の側から見る（両方から数えない）
    const j = find(-P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
    if (j < 0) { unpaired++; continue; }
    pairs++;
    const a = weightsOf(i), b = weightsOf(j);
    let worst = 0, slot = -1;
    const see = (s, d) => { if (d > worst) { worst = d; slot = s; } };
    for (const [s, w] of a) see(s, Math.abs(w - (b.get(mate[s]) || 0)));
    for (const [s, w] of b) see(mate[s], Math.abs(w - (a.get(mate[s]) || 0)));
    if (worst > tolerance) diffs.push([worst, i, j, slot]);
  }
  diffs.sort((x, y) => y[0] - x[0]);
  const out = { pairs, unpaired, different: diffs.length, tolerance,
    differences: diffs.slice(0, limit).map(([d, i, j, s]) => ({ vertex: i, mirror: j, difference: round(d, 4), joint: joints[s].name, weights: top(i), mirror_weights: top(j) })) };
  if (noPair.length) out.joints_without_pair = noPair.slice(0, 50);
  if (!pairs) out.hint = '左右で対になる頂点がありません。バインド時の形が X = 0 で左右対称ではないようです。';
  return out;
}
