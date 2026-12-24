// 外部からの操作（api.js）のうち、テイク: 一覧・直した案を新しいテイクとして作る・消す・書き出す。
// 元のシーンと元のテイクは変えない。直した結果は、いつも新しいテイクになる。
import { Euler, Matrix4, Vector3 } from 'three';
import { worldMatrixOf } from './sceneBuilder.js';
import { bindingNodes, chooseTarget, emptyAnimation, encodeTake, namespaceOf, reasonText, splitAnimation, stripNamespace, takeTargetLabel, underRoot, unitRatio } from './takes.js';
import { addCurve, bakeKeys, deleteKeys, draftOf, editValues, holdValue, packDraft, reader, setKeys, shiftKeys, smoothKeys, TANGENTS, weightAt } from './takeEdit.js';
import { ApiError, invalid, readyTakes } from './apiState.js';
import { round, shownLocal } from './apiQueries.js';
import { overFrames, resolvePlace, unwrap } from './apiMeasure.js';

const CHANNEL = /^[trs][xyz]$/;
const MAX_EDITS = 200, MAX_BAKE = 20000;
/** 直し方ごとの、使える引数 */
const OPS = {
  set: ['node', 'attr', 'keys', 'value', 'range', 'tangent'],
  offset: ['nodes', 'node', 'attrs', 'value', 'range', 'blend'],
  scale: ['nodes', 'node', 'attrs', 'value', 'pivot', 'range', 'blend'],
  hold: ['nodes', 'node', 'attrs', 'value', 'range', 'blend'],
  smooth: ['nodes', 'node', 'attrs', 'range', 'width', 'strength'],
  shift: ['nodes', 'node', 'attrs', 'range', 'frames'],
  delete: ['nodes', 'node', 'attrs', 'range'],
  pin: ['node', 'range', 'axis', 'at', 'of', 'blend'],
};
const NEEDS = { set: [], offset: ['value'], scale: ['value'], hold: ['range'], smooth: [], shift: ['frames'], delete: ['range'], pin: ['range'] };

function takeRow(app, e, i) {
  const t = e.take;
  const row = { index: i, name: t.name, frames: [t.start, t.end], fps: t.fps, target: takeTargetLabel(e), channels: t.bindings.length, active: app.takes[app.activeTake] === e };
  const missed = e.report ? e.report.missed.length : 0;
  if (missed) row.missed = missed;
  if (e.made) row.made = true;                                    // 外部からの操作で作った案
  return row;
}

export function listTakes(app) {
  return { active: readyTakes(app).indexOf(app.takes[app.activeTake]), scene_animation: !!app.sceneAnim, takes: readyTakes(app).map((e, i) => takeRow(app, e, i)) };
}

function entryAt(app, n, param) {
  const e = readyTakes(app)[n];
  if (!e) throw invalid(`${param} は 0〜${readyTakes(app).length - 1} のテイクの番号です（takes.list で確かめられます）。`, { param });
  return e;
}

export function removeTakes(app, p) {
  const list = [].concat(p.takes).map((n) => entryAt(app, n, 'takes'));
  for (const e of new Set(list)) app.removeTake(app.takes.indexOf(e));
  return listTakes(app);
}

/** 書き出すテイク（ファイルには Python が書く）。takes を省くと一覧のすべて（なければシーンのアニメーション） */
export function exportTakes(app, p) {
  const list = p.takes === undefined ? null : [].concat(p.takes).map((n) => (n === -1 ? -1 : app.takes.indexOf(entryAt(app, n, 'takes'))));
  const takes = app.takesForExport(list);
  if (!takes.length) throw new ApiError('no_animation', '書き出すテイクがありません（シーンにもアニメーションがありません）。');
  return { takes: takes.map(encodeTake) };
}

// ---------------------------------------------------------------------- 直し方の検査
const isRange = (r) => Array.isArray(r) && r.length === 2 && r.every(Number.isFinite) && r[0] <= r[1];

/** edits を確かめて、ノードを番号にした一覧にする */
function checkEdits(api, edits) {
  if (!Array.isArray(edits) || !edits.length || edits.length > MAX_EDITS) throw invalid(`edits は 1〜${MAX_EDITS} 個です。`, { param: 'edits' });
  const names = api.nodeNames();
  return edits.map((e, i) => {
    const param = `edits[${i}]`;
    if (!e || typeof e !== 'object' || !OPS[e.op]) throw invalid(`${param}.op は ${Object.keys(OPS).join('・')} のどれかです。`, { param: `${param}.op`, allowed: Object.keys(OPS) });
    for (const k of Object.keys(e)) if (k !== 'op' && !OPS[e.op].includes(k)) throw invalid(`${param}（${e.op}）に ${k} はありません。`, { param: `${param}.${k}`, allowed: OPS[e.op] });
    const need = (ok, k, text) => { if (!ok) throw invalid(`${param}（${e.op}）の ${k} は、${text}。`, { param: `${param}.${k}` }); };
    for (const k of NEEDS[e.op]) need(e[k] !== undefined, k, '省略できません');
    if (e.range !== undefined) need(isRange(e.range), 'range', '[開始, 終了] です');
    for (const k of ['value', 'pivot', 'frames', 'strength', 'at']) if (e[k] !== undefined) need(Number.isFinite(e[k]), k, '数です');
    if (e.blend !== undefined) need(e.blend >= 0 && e.blend <= 1000, 'blend', '0〜1000 の数です');
    if (e.width !== undefined) need(e.width > 0 && e.width <= 1000, 'width', '0 より大きい数です');
    if (e.strength !== undefined) need(e.strength >= 0 && e.strength <= 1, 'strength', '0〜1 です');
    if (e.axis !== undefined) need(/^(?=.)x?y?z?$/.test(e.axis), 'axis', 'x・y・z・xy・xz・yz・xyz のどれかです');
    if (e.nodes !== undefined) need(Array.isArray(e.nodes) && e.nodes.length && e.node === undefined, 'nodes', 'ノードの配列です（node とは、どちらか 1 つにします）');
    need(e.nodes || typeof e.node === 'string', 'node', '省略できません');
    const nodes = (e.nodes || [e.node]).map((n) => names.find(n));
    const out = { ...e, param, nodes };
    if (e.op === 'pin') {
      if (e.of !== undefined) resolvePlace(api.app, names, e.of, `${param}.of`);
      if (e.at !== undefined) need(e.at >= e.range[0] && e.at <= e.range[1], 'at', 'range の中のフレームです');
      return { ...out, attrs: ['tx', 'ty', 'tz'] };
    }
    if (e.op === 'set') {
      need(typeof e.attr === 'string' && !/^[trs]$/.test(e.attr), 'attr', '属性 1 つ（tx・ry など）です');
      need(e.tangent === undefined || Object.hasOwn(TANGENTS, e.tangent), 'tangent', `${Object.keys(TANGENTS).join('・')} のどれかです`);
      need((e.keys === undefined) !== (e.value === undefined), 'keys', '[[フレーム, 値], …] です（同じ値にするなら、代わりに value）');
      if (e.keys) need(Array.isArray(e.keys) && e.keys.length && e.keys.length <= 20000 && e.keys.every((k) => Array.isArray(k) && k.length === 2 && k.every(Number.isFinite)), 'keys', '[[フレーム, 値], …] です');
      return { ...out, attrs: [e.attr] };
    }
    if (e.attrs !== undefined) need(Array.isArray(e.attrs) && e.attrs.length && e.attrs.every((a) => typeof a === 'string'), 'attrs', '属性の配列（tx・r など。t・r・s は 3 成分）です');
    out.attrs = e.attrs ? [...new Set(e.attrs.flatMap((a) => (/^[trs]$/.test(a) ? [`${a}x`, `${a}y`, `${a}z`] : [a])))] : null;     // null: キーのあるものすべて
    if (e.op === 'offset') need(out.attrs, 'attrs', '省略できません（移動と回転に同じ値を足さないため）');
    return out;
  });
}

// ---------------------------------------------------------------------- 作る
class Editor {
  constructor(api, base, edits) {
    this.api = api;
    this.app = api.app;
    this.notes = [];
    const app = this.app, { data } = app, scene = app.takeScene(), unit = (data.source && data.source.linearUnit) || 'cm';
    const nodes = [...new Set(edits.flatMap((e) => e.nodes))];
    let take;
    if (base) {
      this.target = { namespace: base.namespace, root: base.root, candidates: base.candidates };
      take = base.take;
      const out = nodes.find((ni) => namespaceOf(data.nodes[ni].path) !== base.namespace || !underRoot(data.nodes[ni].path, base.root));
      if (out !== undefined) throw invalid(`${data.nodes[out].path} は、テイク ${take.name} を当てているリグ（${takeTargetLabel(base)}）のノードではありません。`, { param: 'edits' });
    } else {
      const spaces = [...new Set(nodes.map((ni) => namespaceOf(data.nodes[ni].path)))];
      if (spaces.length > 1) throw invalid(`1 つのテイクで直せるのは、名前空間 1 つ（キャラクター 1 体）のノードだけです（${spaces.map((x) => x || 'なし').join('・')}）。分けて作ってください。`, { param: 'edits' });
      const ns = spaces[0];
      take = splitAnimation(scene, ns, { name: 'シーン' }).take
        || { ...emptyAnimation(data), name: 'シーン', namespace: ns, linearUnit: unit, source: { kind: 'api', name: '' }, bindings: [], nodes: [], statics: [], warnings: [], start: null };
      this.target = { namespace: ns, root: null, candidates: null };
    }
    this.scene = scene;
    this.baseName = take.name;
    this.draft = draftOf(take, unitRatio(take.linearUnit, unit));
    this.draft.take.linearUnit = unit;
    this.where = bindingNodes(scene, app.takeBase(this.target), this.draft.take, this.target.namespace, this.target.root);
    this.touched = new Map();                                     // 直した属性: `ノードの番号.属性` → { node, attr, keys: 変えたキーの数 }
  }

  entry(name) {
    const take = packDraft(this.draft);
    if (name) take.name = name;
    return { take, namespace: this.target.namespace, root: this.target.root, candidates: this.target.candidates || [], report: null };
  }

  binding(ni, attr) { return this.where.findIndex((w) => w.node === ni && w.attr === attr); }

  /** ノードの、キーのある属性 */
  keyed(ni) { return this.where.flatMap((w, i) => (w.node === ni ? [this.draft.take.bindings[i].prop ? null : w.attr] : [])).filter(Boolean); }

  /** キーのないときの値（当てた結果の、動かないときの値） */
  rest(ni, attr) {
    const { animation } = this.app.composeTake(this.entry());
    if (CHANNEL.test(attr)) {
      const e = (animation.nodes || []).find((n) => n.node === ni);
      const n = this.app.data.nodes[ni].attrs || {};
      const v = (e || n)[attr[0]];
      return Array.isArray(v) ? v['xyz'.indexOf(attr[1])] : attr[0] === 's' ? 1 : 0;
    }
    const g = (animation.graph || []).find((x) => x.dag === ni);
    const v = g && g.attrs && g.attrs[attr];
    if (typeof v === 'number') return v;
    throw invalid(`${this.app.data.nodes[ni].name} に、キーを打てる属性 ${attr} はありません。`, { param: 'edits', allowed: ['tx', 'ty', 'tz', 'rx', 'ry', 'rz', 'sx', 'sy', 'sz', ...this.keyed(ni).filter((a) => !CHANNEL.test(a))] });
  }

  /** 直すカーブ。なければ作る（create）。ほかの属性と共有していれば写して分ける */
  curve(ni, attr, create = true) {
    const { take, curves } = this.draft;
    let i = this.binding(ni, attr);
    if (i < 0) {
      if (!create) return null;
      const v = this.rest(ni, attr), path = this.app.data.nodes[ni].path;
      const leaf = path.split('|').pop().split(':').pop();
      const ci = addCurve(this.draft, `${leaf}_${attr}`, attr);
      // 相手の名前は、テイクの名前空間のもの（当てる先と違うときは、名前空間を外す）
      take.bindings.push({ target: take.namespace === this.target.namespace ? path : stripNamespace(path, this.target.namespace), attr, curve: ci });
      this.where.push({ node: ni, attr });
      setKeys(curves[ci], { keys: [[this.start(), v]] });
      return curves[ci];
    }
    const b = take.bindings[i];
    if (b.curve === undefined) throw new ApiError('internal', `${attr} のカーブがありません。`);
    const shared = take.bindings.some((x, k) => k !== i && x.curve === b.curve)
      || take.nodes.some((n) => Object.values(n.inputs || {}).some((s) => s.curve === b.curve));
    if (shared) {
      const c = curves[b.curve];
      curves.push({ meta: { ...c.meta }, keys: c.keys.map((k) => ({ ...k, fx: k.fx && k.fx.slice() })) });
      b.curve = curves.length - 1;
    }
    return curves[b.curve];
  }

  start() { return this.draft.take.start ?? 1; }

  /** レイヤーなどを通して動いている属性を、フレームごとのキーにする（直せるように） */
  async bakeLayers(edits) {
    const { take } = this.draft;
    const list = [];
    for (const e of edits) for (const ni of e.nodes) for (const attr of e.attrs || this.keyed(ni)) {
      const i = this.binding(ni, attr);
      if (i < 0 || !take.bindings[i].from || list.some((x) => x.i === i)) continue;
      if (!CHANNEL.test(attr)) throw invalid(`${this.app.data.nodes[ni].name} の ${attr} はアニメーションレイヤーなどを通して動いているので、直せません（直せるのは移動・回転・スケールです）。`, { param: e.param });
      list.push({ i, ni, attr, values: [] });
    }
    if (!list.length) return;
    const frames = this.frames(Math.floor(take.start), Math.ceil(take.end));
    await this.read(frames, () => { for (const x of list) x.values.push(shownLocal(this.app, x.ni)[x.attr[0]]['xyz'.indexOf(x.attr[1])]); });
    for (const x of list) {
      const ci = addCurve(this.draft, `${this.app.data.nodes[x.ni].name.split(':').pop()}_${x.attr}`, x.attr);
      bakeKeys(this.draft.curves[ci], frames, x.attr[0] === 'r' ? unwrap(x.values) : x.values);
      const b = take.bindings[x.i];
      delete b.from;
      b.curve = ci;
    }
    this.notes.push(`アニメーションレイヤーなどを通して動いていた属性を、1 フレームごとのキーにしました: ${list.slice(0, 12).map((x) => `${this.app.data.nodes[x.ni].name}.${x.attr}`).join('・')}${list.length > 12 ? ' など' : ''}`);
  }

  frames(a, b) {
    const n = b - a + 1;
    if (n > MAX_BAKE) throw invalid(`一度に扱えるのは ${MAX_BAKE} フレームまでです。range を狭めてください。`, { param: 'edits' });
    return Array.from({ length: n }, (_, i) => a + i);
  }

  /** いまの案を当てて、フレームごとに読む（ポーズ確認で動かした分は入れない） */
  read(frames, f) {
    const poses = [...this.app.pose.poses.keys()].map((node) => ({ node, reset: true }));
    return overFrames(this.api, frames, f, { poses }, this.entry());
  }

  /** 範囲のあいだ、ノード（of があれば of）の画面での位置を固定する。移動のキーを 1 フレームごとに打つ */
  async pin(e) {
    const app = this.app, ni = e.nodes[0], blend = e.blend ?? 3;
    const [a, b] = [Math.floor(e.range[0]), Math.ceil(e.range[1])], at = Math.round(e.at ?? a);
    const frames = this.frames(a - Math.ceil(blend), b + Math.ceil(blend));
    const place = resolvePlace(app, this.api.nodeNames(), e.of ?? e.node, `${e.param}.of`);
    const axes = ['x', 'y', 'z'].filter((x) => (e.axis || 'xyz').includes(x));
    const { opm } = app.data.nodes[ni], parent = app.data.nodes[ni].parent;
    const rows = [];
    await this.read(frames, () => {
      const m = parent >= 0 ? worldMatrixOf(app.built.nodeObjects[parent]).clone() : new Matrix4();
      if (opm) m.multiply(new Matrix4().fromArray(opm));
      rows.push({ p: place.read(new Vector3()), t: shownLocal(app, ni).t, inv: m.setPosition(0, 0, 0).invert() });
    });
    const goal = rows[at - frames[0]].p, values = [[], [], []];
    const drift = (k) => Math.hypot(...axes.map((x) => rows[k].p[x] - goal[x]));
    rows.forEach((r, k) => {
      const d = new Vector3();
      for (const x of axes) d[x] = goal[x] - r.p[x];
      d.multiplyScalar(weightAt(frames[k], a, b, blend)).applyMatrix4(r.inv);
      d.toArray().forEach((x, i) => values[i].push(r.t[i] + x));
    });
    if (values.every((v, i) => v.every((x, k) => Math.abs(x - rows[k].t[i]) < 1e-5))) throw invalid(`${e.param}（pin）: 範囲の中で、もう止まっています。range・axis・of を確かめてください。`, { param: e.param });
    const inside = frames.map((f, k) => k).filter((k) => frames[k] >= a && frames[k] <= b);
    const before = Math.max(...inside.map(drift));
    ['tx', 'ty', 'tz'].forEach((attr, i) => {
      if (values[i].every((v, k) => Math.abs(v - rows[k].t[i]) < 1e-5)) return;            // 変わらない軸のキーは、そのままにする
      const c = this.curve(ni, attr), had = c.keys.length > 1, edge = had && [frames[0] - 1, frames[frames.length - 1] + 1].map(reader(c));
      bakeKeys(c, frames, values[i]);
      if (edge) setKeys(c, { keys: [[frames[0] - 1, edge[0]], [frames[frames.length - 1] + 1, edge[1]]].filter(([t]) => !c.keys.some((k) => Math.abs(k.t - t) < 1e-3)) });
      this.touch(ni, attr, frames.length);
    });
    return { node: app.data.nodes[ni].path, range: [a, b], drift_before: round(before, 4), check: { place, goal: goal.clone(), axes, frames: this.frames(a, b) } };
  }

  /** ノードの t・r・s の 3 成分をまとめて受け取る接続（コンストレイントや計算ノードの出力）があるか */
  driven(ni, attr) {
    const g = CHANNEL.test(attr) && (this.app.takeBase(this.target).graph || []).find((x) => x.dag === ni);
    const src = g && g.inputs && g.inputs[attr[0]];
    return !!src && src.curve === undefined;
  }

  /** 直した属性のうち、画面の値がキーの値と合わないもの（IK・コンストレイントなどが上書きしている） */
  async ineffective(entry) {
    const { app } = this, groups = new Map();                      // `ノード.t|r|s` → { ni, k, attrs, want: 3 成分を読む関数 }
    for (const { node, attr } of this.touched.values()) {
      if (!CHANNEL.test(attr)) continue;
      const ni = app.data.nodes.findIndex((n) => n.path === node), id = `${ni}.${attr[0]}`;
      if (!groups.has(id)) groups.set(id, { ni, k: attr[0], attrs: [], hit: false });
      groups.get(id).attrs.push(attr);
    }
    for (const [id, g] of groups) {
      g.want = ['x', 'y', 'z'].map((x) => {
        const i = this.binding(g.ni, g.k + x), b = this.draft.take.bindings[i];
        if (b && b.curve === undefined) return null;
        if (b) return reader(this.draft.curves[b.curve]);
        const v = this.rest(g.ni, g.k + x);
        return () => v;
      });
      if (g.want.includes(null)) groups.delete(id);                // 残りの成分の値が分からない
    }
    const { start, end } = entry.take;
    const frames = [...new Set([0, 0.25, 0.5, 0.75, 1].map((x) => Math.round(start + (end - start) * x)))];
    await this.read(frames, (i) => {
      for (const g of groups.values()) {
        const now = shownLocal(app, g.ni), want = g.want.map((f) => f(frames[i]));
        g.hit = g.hit || same(g.k, now[g.k], want, now.rotateOrder);
      }
    });
    return [...groups.values()].filter((g) => !g.hit).flatMap((g) => g.attrs.map((attr) => ({ target: app.data.nodes[g.ni].path, attr, reason: 'overridden' })));
  }

  touch(ni, attr, n) {
    const k = `${ni}.${attr}`;
    this.touched.set(k, { node: this.app.data.nodes[ni].path, attr, keys: n + (this.touched.has(k) ? this.touched.get(k).keys : 0) });
  }

  /** キーだけで決まる直し方 */
  apply(e) {
    let n = 0;
    for (const ni of e.nodes) {
      const name = this.app.data.nodes[ni].name;
      const attrs = e.attrs || this.keyed(ni);
      if (!attrs.length) throw invalid(`${name} にはキーがありません。attrs を指定するか、動かしているノードを rig.trace で調べてください。`, { param: `${e.param}.node` });
      for (const attr of attrs) {
        const c = this.curve(ni, attr, ['set', 'offset', 'hold'].includes(e.op));
        if (!c) continue;                                         // キーのない属性は、なめらかにする・消すなどの対象にならない
        let k = 0;
        if (e.op === 'set') k = setKeys(c, { ...e, keys: e.keys || (e.range ? [[e.range[0], e.value], [e.range[1], e.value]] : [[this.start(), e.value]]), range: e.range || (e.keys ? undefined : [-Infinity, Infinity]) });
        else if (e.op === 'offset') k = editValues(c, { ...e, add: e.value });
        else if (e.op === 'scale') k = editValues(c, { ...e, scale: e.value });
        else if (e.op === 'hold') k = holdValue(c, e);
        else if (e.op === 'smooth') k = smoothKeys(c, e);
        else if (e.op === 'shift') k = shiftKeys(c, e);
        else k = deleteKeys(c, e);
        if (k < 0) throw invalid(`${name} の ${attr} のキーが 1 つもなくなります。range を狭めるか、set で値を決めてください。`, { param: `${e.param}.range` });
        if (k) this.touch(ni, attr, k);
        n += k;
      }
    }
    if (!n) {
      throw invalid(`${e.param}（${e.op}）で変わるキーがありません。範囲の中にキーがあるかを anim.keys で確かめてください${OPS[e.op].includes('blend') ? '（blend を付けると、範囲の前後にキーを足して動かします）' : ''}。`, { param: e.param });
    }
  }
}

/** 画面の値 a と、キーの値 b が同じか（回転は、書き方が違っても同じ向きなら同じ） */
function same(k, a, b, order) {
  if (k !== 'r') return a.every((v, i) => Math.abs(v - b[i]) < 1e-3 * Math.max(1, Math.abs(b[i])));
  const m = (v) => new Matrix4().makeRotationFromEuler(new Euler(...v.map((x) => (x * Math.PI) / 180), [...order].reverse().join('').toUpperCase())).elements;
  const x = m(a), y = m(b);
  return x.every((v, i) => Math.abs(v - y[i]) < 1e-3);
}

/** takes.create: 直した案を、新しいテイクとして作る */
export async function createTake(api, p) {
  const { app } = api, { data } = app, names = api.nodeNames();
  const edits = checkEdits(api, p.edits);
  if (p.range !== undefined && !isRange(p.range)) throw invalid('range は [開始, 終了] です。', { param: 'range' });
  const n = p.base ?? readyTakes(app).indexOf(app.takes[app.activeTake]);
  const base = n === -1 ? null : entryAt(app, n, 'base');
  let old = null;
  if (p.replace !== undefined) {
    old = entryAt(app, p.replace, 'replace');
    if (!old.made) throw invalid(`置き換えられるのは、takes.create で作ったテイクだけです（${old.take.name} は違います）。`, { param: 'replace' });
  }
  const ed = new Editor(api, base, edits);
  if (ed.draft.take.start === null) {                             // アニメーションのないシーン: 範囲はキーから決める
    const ts = edits.flatMap((e) => [...(e.keys || []).map((k) => k[0]), ...(e.range || [])]);
    const [s, e] = p.range || (ts.length ? [Math.min(...ts), Math.max(...ts)] : [1, 1]);
    Object.assign(ed.draft.take, { start: s, end: e, animStart: s, animEnd: e });
  }
  if (p.range) Object.assign(ed.draft.take, { start: p.range[0], end: p.range[1], animStart: Math.min(p.range[0], ed.draft.take.animStart ?? p.range[0]), animEnd: Math.max(p.range[1], ed.draft.take.animEnd ?? p.range[1]) });

  await ed.bakeLayers(edits);
  const pins = [];
  for (const e of edits) { if (e.op === 'pin') pins.push(await ed.pin(e)); else ed.apply(e); }

  const used = new Set(app.takes.filter((e) => e.take && e !== old).map((e) => e.take.name));
  const want = String(p.name || '').trim() || `${ed.baseName} 案`;
  let name = want;
  for (let i = 2; used.has(name); i++) name = `${want} ${i}`;
  const entry = ed.entry(name);
  entry.take.source = { kind: 'api', name: ed.baseName };
  entry.made = true;
  entry.report = app.composeTake(entry).report;
  // 直した属性が、リグの接続などで当たらなければ、案を作らない
  const where = bindingNodes(ed.scene, app.takeBase(entry), entry.take, entry.namespace, entry.root);
  const lost = entry.report.missed.filter((m) => entry.take.bindings.some((b, i) => b.target === m.target && b.attr === m.attr && ed.touched.has(`${where[i].node}.${where[i].attr}`)));
  for (const k of ed.touched.values()) if (ed.driven(names.find(k.node), k.attr)) lost.push({ target: k.node, attr: k.attr, reason: 'connected' });
  if (!lost.length) lost.push(...await ed.ineffective(entry));
  if (lost.length) {
    throw new ApiError('not_keyable', `${lost.slice(0, 5).map((m) => `${m.target.split('|').pop()}.${m.attr}（${m.reason === 'overridden' ? 'IK・コンストレイントなどが動かしている' : reasonText(m.reason)}）`).join('・')} は、キーを打っても動きません。rig.trace で、動かしているコントローラーを調べて、そちらを直してください。`,
      { missed: lost.slice(0, 20).map((m) => ({ node: m.target, attr: m.attr })) });
  }
  if (!entry.candidates.length) entry.candidates = chooseTarget(ed.scene, entry.take).candidates;
  if (!entry.candidates.some((c) => c.namespace === entry.namespace && (c.root || null) === (entry.root || null))) {
    entry.candidates = [{ namespace: entry.namespace, root: entry.root, count: entry.report.applied }, ...entry.candidates];
  }
  // 固定した場所が、実際に止まっているか
  for (const pin of pins) {
    const { place, goal, axes, frames } = pin.check, v = new Vector3();
    let worst = 0;
    await ed.read(frames, () => { place.read(v); worst = Math.max(worst, Math.hypot(...axes.map((x) => v[x] - goal[x]))); });
    pin.drift_after = round(worst, 4);
    delete pin.check;
  }
  if (app.data !== data) throw new ApiError('scene_changed', '案を作っているあいだに、シーンが変わりました。');

  const wasActive = old && app.takes[app.activeTake] === old;
  if (old) {
    app.takes[app.takes.indexOf(old)] = entry;
    app.prepared.delete(old);
    if (api.before && api.before.take === old) api.before.take = entry;
  } else app.takes.push(entry);
  if (p.show || wasActive) app.setTake(app.takes.indexOf(entry), { quiet: true });
  else app.takePanel.render();
  if (p.show) app.takePanel.showTab('tab-takes');
  app.ui.setMessage(`テイク ${name} を${old ? '作り直し' : '作り'}ました（元のテイクは変えていません）`, 5000);

  const out = { ...takeRow(app, entry, readyTakes(app).indexOf(entry)), base: base ? base.take.name : 'シーンのアニメーション',
    changed: [...ed.touched.values()].slice(0, 100) };
  if (pins.length) out.pinned = pins;
  if (ed.notes.length) out.notes = ed.notes;
  return out;
}
