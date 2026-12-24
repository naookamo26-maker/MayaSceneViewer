// テイクのキーを直す（外部からの操作の takes.create）。DOM に依存しない純粋な関数（tests/takeEdit.test.mjs）。
//   draftOf(take) でカーブごとのキーの一覧にし、edit* で直して、packDraft でテイクに戻す。元のテイクは書き換えない。
import { evaluateCurve, prepareCurve, TANGENT } from './animation.js';
import { decodeTake } from './takes.js';

const CURVE_TYPE = { t: 'TL', r: 'TA', s: 'TU' };
const SAME = 1e-4;                            // これより近いキーは、同じフレームとみなす
export const TANGENTS = { auto: TANGENT.AUTO, linear: TANGENT.LINEAR, flat: TANGENT.FLAT, step: TANGENT.STEP, spline: TANGENT.SPLINE };

/**
 * テイク → 直せる形 { take, curves: [{ meta, keys: [{ t, v, tin, tout, fx }] }] }。fx は固定の接線 [入 x, 入 y, 出 x, 出 y] か null。
 * unitScale: 移動のカーブ（TL）の値に掛ける倍率（テイクとシーンの長さの単位が違うとき）
 */
export function draftOf(source, unitScale = 1) {
  const take = decodeTake(source);
  const fixed = new Map();
  for (let i = 0; i + 4 < take.fixedTangents.length; i += 5) fixed.set(take.fixedTangents[i], Array.from(take.fixedTangents.subarray(i + 1, i + 5)));
  const typed = take.tangentTypes.length > 0;
  const curves = (take.curves || []).map((c) => {
    const k = c.type === 'TL' ? unitScale : 1, keys = [];
    for (let i = c.offset; i < c.offset + c.count; i++) {
      const fx = fixed.get(i);
      keys.push({ t: take.times[i], v: take.values[i] * k, tin: typed ? take.tangentTypes[i * 2] : 0, tout: typed ? take.tangentTypes[i * 2 + 1] : 0,
        fx: fx ? [fx[0], fx[1] * k, fx[2], fx[3] * k] : null });
    }
    return { meta: { ...c }, keys };
  });
  const statics = (take.statics || []).map((s) => ({ target: s.target,
    values: Object.fromEntries(Object.entries(s.values).map(([a, v]) => [a, /^t[xyz]$/.test(a) ? v * unitScale : v])) }));
  return { take: { ...take, bindings: (take.bindings || []).map((b) => ({ ...b })), statics }, curves };
}

/** 直したもの → テイク（数値は型付き配列） */
export function packDraft(draft) {
  const n = draft.curves.reduce((s, c) => s + c.keys.length, 0);
  const times = new Float32Array(n), values = new Float32Array(n), types = new Uint8Array(n * 2), fixed = [];
  let at = 0;
  const curves = draft.curves.map((c) => {
    const meta = { ...c.meta, offset: at, count: c.keys.length };
    for (const k of c.keys) {
      times[at] = k.t; values[at] = k.v; types[at * 2] = k.tin; types[at * 2 + 1] = k.tout;
      if (k.fx) fixed.push(at, ...k.fx);
      at++;
    }
    return meta;
  });
  return { ...draft.take, curves, times, values, tangentTypes: types, fixedTangents: Float32Array.from(fixed) };
}

/** カーブを読む関数（フレーム → 値）。いまのキーで作るので、直したあとの値は変わらない */
export function reader(curve) {
  const { keys } = curve;
  const types = new Uint8Array(keys.length * 2), fixed = new Map();
  keys.forEach((k, i) => {
    types[i * 2] = k.tin; types[i * 2 + 1] = k.tout;
    if (k.fx) fixed.set(i, k.fx);
  });
  const c = prepareCurve({ ...curve.meta, offset: 0, count: keys.length }, keys.map((k) => k.t), keys.map((k) => k.v), types, fixed);
  return (t) => evaluateCurve(c, t);
}

/** 新しいカーブを足して、番号を返す */
export function addCurve(draft, name, attr) {
  const type = /^[trs][xyz]$/.test(attr) ? CURVE_TYPE[attr[0]] : 'TU';
  draft.curves.push({ meta: { name, type, pre: 0, post: 0, weighted: false }, keys: [] });
  return draft.curves.length - 1;
}

const key = (t, v, type = TANGENT.AUTO) => ({ t, v, tin: type === TANGENT.STEP ? TANGENT.AUTO : type, tout: type, fx: null });
const sortKeys = (c) => c.keys.sort((a, b) => a.t - b.t);

/** キーを置く（同じフレームのキーは置き換える） */
export function putKeys(curve, list) {
  curve.keys = curve.keys.filter((k) => !list.some((x) => Math.abs(x.t - k.t) < SAME));
  curve.keys.push(...list);
  sortKeys(curve);
}

/** 範囲 [a, b] の外側 blend フレームで 0 になる重み */
export function weightAt(t, a, b, blend) {
  const d = t < a ? a - t : t > b ? t - b : 0;
  if (d <= SAME) return 1;
  if (d >= blend) return 0;
  const x = 1 - d / blend;
  return x * x * (3 - 2 * x);
}

/** 範囲の両端とその外側（blend）に、いまの値のキーを足す（範囲の外の動きが変わらないように） */
function guard(curve, a, b, blend) {
  const read = reader(curve);
  const add = [a - blend, a, b, b + blend].filter((t) => !curve.keys.some((k) => Math.abs(k.t - t) < SAME));
  if (curve.keys.length) putKeys(curve, [...new Set(add)].map((t) => key(t, read(t))));
}

/** 値を足す・倍率を掛ける。範囲があって blend がなければ、範囲の中のキーだけを動かす */
export function editValues(curve, { range, blend = 0, add = 0, scale = 1, pivot }) {
  const [a, b] = range || [-Infinity, Infinity];
  if (range && blend > 0) guard(curve, a, b, blend);
  const hit = curve.keys.filter((k) => k.t >= a - SAME && k.t <= b + SAME);
  const p = pivot ?? (hit.length ? hit.reduce((s, k) => s + k.v, 0) / hit.length : 0);
  let n = 0;
  for (const k of curve.keys) {
    const w = weightAt(k.t, a, b, blend);
    if (!w) continue;
    const m = 1 + (scale - 1) * w;
    k.v = p + (k.v - p) * m + add * w;
    if (k.fx) k.fx = [k.fx[0], k.fx[1] * m, k.fx[2], k.fx[3] * m];
    n++;
  }
  return n;
}

/** 範囲のあいだ、同じ値にする（value を省くと、範囲の始めの値）。前後 blend フレームでなめらかにつなぐ */
export function holdValue(curve, { range: [a, b], blend = 3, value }) {
  const v = value ?? reader(curve)(a);
  guard(curve, a, b, blend);
  curve.keys = curve.keys.filter((k) => k.t <= a - blend + SAME || k.t >= b + blend - SAME);
  putKeys(curve, (b - a > SAME ? [a, b] : [a]).map((t) => key(t, v, TANGENT.FLAT)));
  return 2;
}

/** 範囲のキーを、前後 width フレームの重み付き平均に近づける（細かい揺れを取る）。範囲の両端の値は変えない */
export function smoothKeys(curve, { range, width = 3, strength = 1 }) {
  const { keys } = curve;
  if (keys.length < 3) return 0;
  const [a, b] = range || [keys[0].t, keys[keys.length - 1].t];
  const read = reader(curve);
  const next = keys.map((k) => {
    const w = Math.min(width, k.t - a, b - k.t);                 // 端に近いほど狭くして、端は動かさない
    if (w <= SAME) return null;
    let sum = 0, all = 0;
    for (let i = -4; i <= 4; i++) { const g = Math.exp(-(i * i) / 8); sum += g * read(k.t + (i / 4) * w); all += g; }
    return k.v + (sum / all - k.v) * strength;
  });
  let n = 0;
  next.forEach((v, i) => {
    if (v === null) return;
    const k = keys[i];
    k.v = v; n++;
    if (k.fx) { k.fx = null; k.tin = k.tout = TANGENT.AUTO; }
  });
  return n;
}

/** 範囲のキーを frames だけずらす（ずらした先にある、範囲の外のキーは消える） */
export function shiftKeys(curve, { range, frames }) {
  const [a, b] = range || [-Infinity, Infinity];
  const moved = curve.keys.filter((k) => k.t >= a - SAME && k.t <= b + SAME);
  if (!moved.length) return 0;
  const lo = moved[0].t + frames, hi = moved[moved.length - 1].t + frames;
  curve.keys = curve.keys.filter((k) => !moved.includes(k) && (k.t < lo - SAME || k.t > hi + SAME));
  for (const k of moved) k.t += frames;
  curve.keys.push(...moved);
  sortKeys(curve);
  return moved.length;
}

/** キーを置く。range があれば、範囲の中の前のキーを消してから置く */
export function setKeys(curve, { range, keys, tangent = 'auto' }) {
  if (range) curve.keys = curve.keys.filter((k) => k.t < range[0] - SAME || k.t > range[1] + SAME);
  const list = new Map(keys.map(([t, v]) => [t, key(t, v, TANGENTS[tangent])]));
  putKeys(curve, [...list.values()]);
  return list.size;
}

export function deleteKeys(curve, { range }) {
  const left = curve.keys.filter((k) => k.t < range[0] - SAME || k.t > range[1] + SAME);
  if (!left.length) return -1;                                   // 1 つもなくなる
  const n = curve.keys.length - left.length;
  curve.keys = left;
  return n;
}

/** フレームごとの値でキーを置き直す（焼き込み）。範囲の外のキーは残す */
export function bakeKeys(curve, frames, values) {
  const a = frames[0], b = frames[frames.length - 1];
  curve.keys = curve.keys.filter((k) => k.t < a - SAME || k.t > b + SAME);
  putKeys(curve, frames.map((t, i) => key(t, values[i], TANGENT.LINEAR)));
  return frames.length;
}
