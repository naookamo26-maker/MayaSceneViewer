// 外部からの操作（api.js）のうち、表示の状態を変える部分: 値の検査（validateState）・反映（applyState）・
// いまの状態の写しと復元（snapshotView・restoreView。画像を撮るあいだだけ見た目を変えるとき・AI の操作の前に戻すとき）。
import { Vector3 } from 'three';
import { CONTROL_ROLES } from './controlRoles.js';
import { identityPose, isIdentityPose } from './pose.js';
import { sameChanges } from './history.js';

/** API の誤り。kind は種類、data は手がかり（ma_viewer/api/methods.py の ApiError と同じ形） */
export class ApiError extends Error {
  constructor(kind, message, data = {}) {
    super(message);
    this.kind = kind;
    this.data = data;
  }
}
export const invalid = (message, data) => new ApiError('invalid_params', message, data);

const oneOf = (...list) => ({ test: (v) => list.includes(v), text: list.join('・') });
const BOOL = { test: (v) => typeof v === 'boolean', text: 'true・false' };
const range = (lo, hi) => ({ test: (v) => Number.isFinite(v) && v >= lo && v <= hi, text: `${lo}〜${hi} の数` });
const MAPS = ['normal', 'roughness', 'metalness', 'ao', 'emissive', 'opacity'];
/** 表示の設定（main.js の VIEW_SETTING_KEYS）に使える値 */
export const SETTING_SPECS = {
  shading: oneOf('smooth', 'flat', 'none'), wire: BOOL, skin: BOOL, joints: BOOL, xray: BOOL, grid: BOOL, curves: BOOL, controls: BOOL,
  controlColor: oneOf('role', 'side'), controlSizeMode: oneOf('bone', 'screen'), controlSize: range(0.25, 4),
  controlHidden: { test: (v) => Array.isArray(v) && v.every((x) => CONTROL_ROLES.includes(x)), text: `${CONTROL_ROLES.join('・')} の配列` },
  axes: oneOf('none', 'selected', 'all'), jointSize: range(0.2, 4), weightMode: oneOf('off', 'selected', 'all'),
  textures: BOOL, alpha: oneOf('material', 'all', 'none'), alphaStyle: oneOf('cutout', 'blend'), poseSource: oneOf('bind', 'file'),
  lighting: oneOf('standard', 'flat'), mapView: oneOf('combined', 'baseColor', ...MAPS),
  maps: { test: (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.entries(v).every(([k, x]) => MAPS.includes(k) && typeof x === 'boolean'),
    text: `{ ${MAPS.join('・')}: true/false }` },
  normalFlipY: BOOL, cameraIcons: BOOL, cameraGate: BOOL, hud: BOOL,
};
const STATE_KEYS = ['settings', 'takes', 'range', 'frame', 'sequence', 'visibility', 'poses', 'selection', 'camera', 'playing', 'version'];

/** 見る向き → 注視点からカメラへの向き（Y が上。キャラクターが +Z を向いているときの、キャラクターから見た左右） */
export const DIRECTIONS = {
  front: [0, 0, 1], back: [0, 0, -1], left: [1, 0, 0], right: [-1, 0, 0], top: [0, 1, 1e-3], bottom: [0, -1, 1e-3], perspective: [1, 0.75, 1],
};

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isVec = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const isSpan = (v) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite) && v[0] <= v[1];

/** 名前の似ているもの（候補として出す）。名前（最後の階層・名前空間なし）の 2 文字ずつの並びが、どれだけ重なるかで決める */
function similar(paths, want, n = 8) {
  const leaf = (x) => String(x).toLowerCase().split('|').pop().split(':').pop();
  const pairs = (x) => { const m = new Map(); for (let i = 0; i < x.length - 1; i++) { const k = x.slice(i, i + 2); m.set(k, (m.get(k) || 0) + 1); } return m; };
  const w = leaf(want), wp = pairs(w);
  const score = (x) => {
    if (x === w) return 2;
    let same = 0;
    for (const [k, c] of pairs(x)) same += Math.min(c, wp.get(k) || 0);
    return (2 * same) / Math.max(x.length + w.length - 2, 1);
  };
  return paths.map((p) => [score(leaf(p)), p]).filter((x) => x[0] >= 0.4).sort((x, y) => y[0] - x[0] || x[1].length - y[1].length).slice(0, n).map((x) => x[1]);
}

/** ノードを、パスか名前で 1 つに決める */
export class NodeNames {
  /** @param data 共通 JSON（nodes・meshes） */
  constructor(data) {
    this.nodes = data.nodes;
    this.byPath = new Map(data.nodes.map((n, i) => [n.path, i]));
    this.byName = new Map();
    const add = (name, i) => { const l = this.byName.get(name); if (!l) this.byName.set(name, [i]); else if (!l.includes(i)) l.push(i); };
    data.nodes.forEach((n, i) => { add(n.name, i); const leaf = n.path.split('|').pop(); if (leaf !== n.name) add(leaf, i); });
    this.meshByPath = new Map();                 // メッシュ（シェイプ）のパス・名前 → transform のノード
    for (const m of data.meshes || []) { this.meshByPath.set(m.path, m.transform); if (!this.byName.has(m.name)) add(m.name, m.transform); }
  }

  /** 見つからない・1 つに決まらないときは、候補つきの誤り */
  find(name) {
    if (typeof name !== 'string' || !name) throw invalid('ノードはパスか名前（文字列）で指定してください。');
    const exact = this.byPath.get(name) ?? this.meshByPath.get(name);
    if (exact !== undefined) return exact;
    let hits = this.byName.get(name) || [];
    if (!hits.length && name.includes('|')) {
      const tail = `|${name.replace(/^\|/, '')}`;
      hits = this.nodes.flatMap((n, i) => (n.path.endsWith(tail) ? [i] : []));
    }
    if (hits.length === 1) return hits[0];
    if (hits.length) {
      throw new ApiError('node_ambiguous', `${name} は ${hits.length} 個あります。パスで指定してください。`,
        { name, candidates: hits.slice(0, 20).map((i) => this.nodes[i].path) });
    }
    throw new ApiError('node_not_found', `${name} はシーンにありません。`, { name, candidates: similar(this.nodes.map((n) => n.path), name) });
  }
}

/**
 * 表示の状態の指定を確かめて、番号などに直したものを返す（何も変えない）。
 * @param ctx { names: NodeNames, cameras: [{ path, name }], takes: テイクの数, hasTimeline, hasClip, sequence, meshes: パスの一覧 }
 */
export function validateState(v, ctx) {
  if (!isObj(v)) throw invalid('表示の状態は { settings, camera, … } の形で渡してください。');
  for (const k of Object.keys(v)) if (!STATE_KEYS.includes(k)) throw invalid(`表示の状態に ${k} はありません。`, { param: k, allowed: STATE_KEYS });
  const out = {};
  if (v.settings !== undefined) {
    if (!isObj(v.settings)) throw invalid('settings は { shading: "smooth", … } の形で渡してください。');
    for (const [k, x] of Object.entries(v.settings)) {
      const spec = SETTING_SPECS[k];
      if (!spec) throw invalid(`表示の設定に ${k} はありません。`, { param: `settings.${k}`, allowed: Object.keys(SETTING_SPECS) });
      if (!spec.test(x)) throw invalid(`settings.${k} に使えるのは ${spec.text} です。`, { param: `settings.${k}` });
    }
    out.settings = v.settings;
  }
  const time = (what) => { if (!ctx.hasTimeline) throw new ApiError('no_animation', `このシーンにはアニメーションがないので、${what}は指定できません。`); };
  if (v.takes !== undefined) {
    const a = isObj(v.takes) ? v.takes.active : null;
    if (!Number.isInteger(a) || a < -1 || a >= ctx.takes) {
      throw invalid(`takes.active は -1（シーンのアニメーション）${ctx.takes ? `〜${ctx.takes - 1}` : 'だけです（テイクはありません）'}。`, { param: 'takes.active' });
    }
    out.take = a;
  }
  // テイクを選ぶときは、そのテイクにアニメーションがあるので、いまのシーンにタイムラインがなくても指定できる
  const timed = (what) => { if (!(out.take >= 0)) time(what); };
  if (v.range !== undefined) {
    if (!isSpan(v.range)) throw invalid('range は [開始, 終了] で、開始は終了以下にしてください。', { param: 'range' });
    timed('再生範囲');
    out.range = v.range;
  }
  if (v.frame !== undefined) {
    if (!Number.isFinite(v.frame)) throw invalid('frame は数で渡してください。', { param: 'frame' });
    timed('フレーム');
    out.frame = v.frame;
  }
  if (v.sequence !== undefined && v.sequence !== null) {
    if (!ctx.sequence) throw invalid('このシーンにはカメラシーケンサのショットがありません。', { param: 'sequence' });
    const { follow = false, frame = null } = v.sequence;
    if (typeof follow !== 'boolean' || (frame !== null && !Number.isFinite(frame))) throw invalid('sequence は { follow: true/false, frame: 数 } です。', { param: 'sequence' });
    out.sequence = { follow, frame };
  }
  if (v.visibility !== undefined) {
    if (!isObj(v.visibility)) throw invalid('visibility は { hidden: [...], shown: [...], reset: [...] } の形です。', { param: 'visibility' });
    const vis = { hidden: [], shown: [], reset: [], meshes: [] };
    for (const [k, list] of Object.entries(v.visibility)) {
      if (!(k in vis)) throw invalid(`visibility に ${k} はありません。`, { param: `visibility.${k}`, allowed: Object.keys(vis) });
      if (!Array.isArray(list)) throw invalid(`visibility.${k} は配列で渡してください。`, { param: `visibility.${k}` });
      vis[k] = k !== 'meshes' ? list.map((p) => ctx.names.find(p)) : list.map((m) => {
        const mi = isObj(m) ? ctx.meshes.indexOf(m.path) : -1;
        if (mi < 0 || typeof m.visible !== 'boolean') throw invalid('visibility.meshes は [{ path: メッシュのパス, visible: true/false }] です。', { param: 'visibility.meshes' });
        return { mesh: mi, visible: m.visible };
      });
    }
    out.visibility = vis;
  }
  if (v.poses !== undefined) {
    if (!Array.isArray(v.poses)) throw invalid('poses は [{ path, t, r, s }] の形です。', { param: 'poses' });
    out.poses = v.poses.map((p) => {
      if (!isObj(p)) throw invalid('poses は [{ path, t, r, s }] の形です。', { param: 'poses' });
      const node = ctx.names.find(p.path);
      for (const k of Object.keys(p)) if (!['path', 't', 'r', 's', 'reset'].includes(k)) throw invalid(`poses に ${k} はありません。`, { param: `poses.${k}`, allowed: ['path', 't', 'r', 's', 'reset'] });
      for (const k of ['t', 'r', 's']) if (p[k] !== undefined && !isVec(p[k])) throw invalid(`poses の ${k} は [x, y, z] の数で渡してください。`, { param: `poses.${k}` });
      if (!p.reset && !p.t && !p.r && !p.s) throw invalid('poses には t・r・s のどれかか、reset: true が必要です。', { param: 'poses' });
      return { node, reset: !!p.reset, t: p.t, r: p.r, s: p.s };
    });
  }
  if (v.selection !== undefined) {
    if (!Array.isArray(v.selection)) throw invalid('selection はノードの配列で渡してください（空なら解除）。', { param: 'selection' });
    out.selection = v.selection.map((p) => ctx.names.find(p));
  }
  if (v.camera !== undefined) out.camera = validateCamera(v.camera, ctx);
  if (v.playing !== undefined) {
    if (typeof v.playing !== 'boolean') throw invalid('playing は true・false です。', { param: 'playing' });
    if (v.playing) timed('再生');
    out.playing = v.playing;
  }
  return out;
}

function validateCamera(c, ctx) {
  const modes = ['free', 'scene', 'fit'];
  if (!isObj(c) || !modes.includes(c.mode)) throw invalid('camera.mode は free（位置と注視点）・scene（シーンのカメラ）・fit（ノードに合わせる）のどれかです。', { param: 'camera.mode', allowed: modes });
  if (c.mode === 'free') {
    if (!isVec(c.position) || !isVec(c.target)) throw invalid('camera には position と target（[x, y, z]）が必要です。', { param: 'camera' });
    if (c.position.every((x, i) => Math.abs(x - c.target[i]) < 1e-9)) throw invalid('camera の position と target は、違う位置にしてください。', { param: 'camera' });
    if (c.fov !== undefined && !(c.fov > 1 && c.fov < 170)) throw invalid('camera.fov は 1〜170 度です。', { param: 'camera.fov' });
    return { mode: 'free', position: c.position, target: c.target, fov: c.fov };
  }
  if (c.mode === 'scene') {
    const want = c.path || c.name;
    const hits = ctx.cameras.flatMap((x, i) => (x.path === want || x.name === want || (x.path || '').split('|').pop() === want ? [i] : []));
    if (hits.length !== 1) {
      throw new ApiError(hits.length ? 'node_ambiguous' : 'node_not_found', want ? `カメラ ${want} が${hits.length ? '複数あります' : 'ありません'}。` : 'camera には path（カメラのパスか名前）が必要です。',
        { candidates: ctx.cameras.map((x) => x.path) });
    }
    const e = c.edited;
    if (e && !(isVec(e.position) && isVec(e.target))) throw invalid('camera.edited は { position, target, zoom } です。', { param: 'camera.edited' });
    return { mode: 'scene', index: hits[0], edited: e || null };
  }
  let dir = null;
  if (c.direction !== undefined && c.direction !== null) {
    dir = typeof c.direction === 'string' ? DIRECTIONS[c.direction] : c.direction;
    if (!isVec(dir) || dir.every((x) => Math.abs(x) < 1e-9)) throw invalid(`camera.direction は ${Object.keys(DIRECTIONS).join('・')} か [x, y, z] です。`, { param: 'camera.direction' });
  }
  if (c.margin !== undefined && !(c.margin >= 0.2 && c.margin <= 20)) throw invalid('camera.margin は 0.2〜20 です。', { param: 'camera.margin' });
  if (c.nodes !== undefined && !Array.isArray(c.nodes)) throw invalid('camera.nodes はノードの配列です。', { param: 'camera.nodes' });
  return { mode: 'fit', nodes: (c.nodes || []).map((p) => ctx.names.find(p)), direction: dir, margin: c.margin || 1.05, fov: c.fov };
}

/** 読み込み中の行を除いたテイクの一覧（API の番号は、この一覧の位置） */
export const readyTakes = (app) => app.takes.filter((e) => !e.pending);

/** 検査に使う、いまのシーンのこと */
export function stateContext(app, names) {
  return {
    names, takes: readyTakes(app).length, hasTimeline: app.hasTimeline, sequence: !!app.sequence,
    cameras: app.cameras.map((c) => ({ name: c.name, path: (app.data.nodes[c.transform] || {}).path })),
    meshes: app.built.meshes.map((e) => e.data.path),
  };
}

const copy = (v) => JSON.parse(JSON.stringify(v));
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 設定を入れる（覚える設定は変えない）。いまと同じものは飛ばす */
function putSettings(app, st) {
  for (const [k, x] of Object.entries(st)) {
    const v = k === 'maps' ? { ...app.settings.maps, ...x } : copy(x);
    if (!equal(v, app.settings[k])) app.setSetting(k, v);
  }
}

function resetVisibility(app, ni) {
  app.rigShown.delete(ni);
  if (app.data.nodes[ni].visible === false) {
    app.fileHidden.add(ni);
    if (!(app.rig && app.rig.props.some((p) => p.kind === 'node' && p.index === ni))) app.hidden.add(ni);
    else app.hidden.delete(ni);
  } else app.hidden.delete(ni);
}

/**
 * validateState の結果を反映する。opts.history: false なら、動かした分を元に戻す履歴に積まない（一時的な見た目）
 * @returns 知らせること（ロックで動かない成分など）の一覧
 */
export function applyState(app, p, opts = {}) {
  const notes = [];
  app.quietPrefs++;
  try {
    const { poseSource, ...st } = p.settings || {};
    putSettings(app, st);
    if (p.take !== undefined) {
      const i = p.take < 0 ? -1 : app.takes.indexOf(readyTakes(app)[p.take]);
      if (i !== app.activeTake && !app.setTake(i, { quiet: true })) throw new ApiError('internal', 'テイクを当てられませんでした。');
    }
    if (p.range) app.setPlaybackRange(p.range[0], p.range[1]);
    if (p.frame !== undefined) app.scrubTo(p.frame);
    if (poseSource && poseSource !== app.settings.poseSource) { app.poseSourceChosen = true; app.setSetting('poseSource', poseSource); }
    if (p.sequence) {
      const f = p.sequence.frame ?? app.seqFrame;
      if (p.sequence.follow) app.setSequenceFrame(f, { follow: true });
      else { app.setSequenceFollow(false); app.seqFrame = Math.min(Math.max(f, app.sequence.start), app.sequence.end); app.updateSequencePanel(); }
    }
    if (p.visibility) {
      const v = p.visibility;
      for (const ni of v.reset) resetVisibility(app, ni);
      for (const ni of v.hidden) { app.fileHidden.delete(ni); app.hidden.add(ni); app.rigShown.delete(ni); }
      for (const ni of v.shown) { app.fileHidden.delete(ni); app.hidden.delete(ni); if (app.rigHidden.has(ni)) app.rigShown.add(ni); }
      for (const m of v.meshes) {
        const e = app.built.meshes[m.mesh];
        e.selfVisible = m.visible; e.fileHidden = false; e.rigShown = m.visible && e.rigHidden;
      }
      app.updateVisibility();
      const kept = v.shown.filter((ni) => app.hiddenEff[ni]).map((ni) => app.data.nodes[ni].path);
      if (kept.length) notes.push(`親が非表示なので、まだ見えません: ${kept.slice(0, 5).join('・')}`);
    }
    if (p.poses && p.poses.length) notes.push(...applyPoses(app, p.poses, opts));
    if (p.selection) { if (p.selection.length) app.setSelection(p.selection, { notify: false }); else app.clearSelection(); }
    if (p.camera) applyCamera(app, p.camera, opts.aspect);
    if (p.playing === true) app.play();
    else if (p.playing === false) { app.pause(); app.pauseSequence(); }
  } finally { app.quietPrefs--; }
  app.requestRender();
  return notes;
}

function applyPoses(app, poses, opts) {
  const notes = [];
  const nodes = [...new Set(poses.map((x) => x.node))];
  app.endPoseEdit();
  if (opts.history !== false) app.beginPoseEdit(nodes, opts.label || '外部からの操作', nodes.length > 1);
  for (const x of poses) {
    if (x.reset) app.pose.reset(x.node);
    if (!x.t && !x.r && !x.s) continue;
    const now = app.pose.get(x.node);
    const want = { t: x.t || now.t, r: x.r || now.r, s: x.s || now.s };
    app.beforeDriverPose(x.node);
    app.pose.set(x.node, app.lockedPose(x.node, want));
    const got = app.pose.get(x.node);
    const off = ['t', 'r', 's'].flatMap((k) => (x[k] ? [0, 1, 2].filter((i) => Math.abs(got[k][i] - want[k][i]) > 1e-3).map((i) => k + 'xyz'[i]) : []));
    if (off.length) notes.push(`${app.data.nodes[x.node].name}: ロック・制限・スケールの下限のため、${off.join('・')} は指定どおりになりません`);
  }
  if (opts.history !== false) app.endPoseEdit(); else app.edit = null;
  app.afterPoseChange();
  if (app.selected >= 0) { app.ui.showPoseFor(app.selected, app.pose.get(app.selected)); app.syncGizmo(); }
  return notes;
}

function placeFree(app, pos, target, fov) {
  if (app.seqFollow) app.setSequenceFollow(false);
  app.setCamera(-1, { quiet: true });
  const cam = app.camera;
  if (fov) cam.fov = fov;
  app.controls.target.copy(target);
  cam.position.copy(pos);
  const dist = Math.max(pos.distanceTo(target), 1e-6);
  cam.near = Math.max(dist / 2000, 1e-4);
  cam.far = dist * 50 + app.sceneRadius * 10;
  cam.updateProjectionMatrix();
  app.controls.update();
}

/**
 * 箱が、縦の画角 fov（度）・縦横比 aspect の画面にちょうど収まる、注視点（箱の中心）からの距離
 * （dir: 注視点からカメラへの向き。箱の角が 8 つとも視野に入るいちばん近い距離）
 */
export function fitDistance(size, dir, fov, aspect) {
  const d = new Vector3().fromArray(dir).normalize();
  const right = new Vector3(0, 1, 0).cross(d);
  if (right.lengthSq() < 1e-12) right.set(1, 0, 0);
  right.normalize();
  const up = d.clone().cross(right);
  const tv = Math.tan((fov * Math.PI) / 360), th = tv * aspect;
  let dist = 0;
  for (let i = 0; i < 8; i++) {
    const c = new Vector3((i & 1 ? 0.5 : -0.5) * size.x, (i & 2 ? 0.5 : -0.5) * size.y, (i & 4 ? 0.5 : -0.5) * size.z);
    dist = Math.max(dist, c.dot(d) + Math.max(Math.abs(c.dot(right)) / th, Math.abs(c.dot(up)) / tv));
  }
  return dist;
}

export function applyCamera(app, c, aspect = null) {
  if (c.mode === 'free') { placeFree(app, new Vector3().fromArray(c.position), new Vector3().fromArray(c.target), c.fov); return; }
  if (c.mode === 'scene') {
    if (app.seqFollow) app.setSequenceFollow(false);
    app.setCamera(c.index, { quiet: true });
    app.endCameraEdit();
    if (c.edited) {
      app.camEdit = { ci: c.index, frame: app.frame };
      app.syncViewCamera();
      const cam = app.activeCamera();
      app.controls.target.fromArray(c.edited.target);
      cam.position.fromArray(c.edited.position);
      if (cam.isOrthographicCamera && c.edited.zoom > 0) cam.zoom = c.edited.zoom;
      app.controls.update();
      app.updateNavigation();
    }
    return;
  }
  const { box, minRadius } = c.box ? { box: c.box, minRadius: app.boundsOf([]).minRadius } : app.boundsOf(c.nodes);
  const target = box.getCenter(new Vector3());
  const size = box.getSize(new Vector3());
  if (size.length() / 2 < minRadius) size.setScalar(minRadius * 2 / Math.sqrt(3));
  const cam = app.activeCamera();
  let dir = c.direction;
  if (!dir) {
    dir = cam.position.clone().sub(app.controls.target);
    if (app.viewCamera >= 0) dir = new Vector3(0, 0, 1).applyQuaternion(cam.quaternion);   // シーンのカメラの向きのまま
    dir = dir.lengthSq() < 1e-12 ? DIRECTIONS.perspective : dir.toArray();
  }
  const fov = c.fov || app.camera.fov;
  const dist = fitDistance(size, dir, fov, aspect || app.camera.aspect) * c.margin;
  placeFree(app, target.clone().addScaledVector(new Vector3().fromArray(dir).normalize(), dist), target, fov);
}

// ---------------------------------------------------------------------- 写しと復元
/** いまの表示の写し（restoreView で完全に戻す） */
export function snapshotView(app) {
  const free = app.camera;
  const take = app.activeTake >= 0 ? app.takes[app.activeTake] : null;
  return {
    data: app.data, settings: copy(app.settings), autoShown: new Set(app.autoShown), poseSourceChosen: app.poseSourceChosen,
    camera: { index: app.viewCamera, position: free.position.clone(), quaternion: free.quaternion.clone(), fov: free.fov, near: free.near, far: free.far,
      target: (app.viewCamera >= 0 && app.freeTarget ? app.freeTarget : app.controls.target).clone() },
    edit: app.camEdit ? { ...app.camEdit, position: app.activeCamera().position.clone(), quaternion: app.activeCamera().quaternion.clone(),
      zoom: app.activeCamera().zoom, target: app.controls.target.clone() } : null,
    take, frame: app.frame, range: app.clip ? [app.clip.start, app.clip.end] : null, sceneRange: app.sceneRange,
    sequence: app.sequence ? { follow: app.seqFollow, frame: app.seqFrame, playing: app.seqPlaying } : null, playing: app.playing,
    hidden: new Set(app.hidden), fileHidden: new Set(app.fileHidden), rigShown: new Set(app.rigShown),
    meshes: app.built.meshes.map((e) => [e.selfVisible, e.fileHidden, e.rigShown]),
    poses: [...app.pose.poses.keys()].map((ni) => [ni, app.pose.get(ni)]),
    undo: app.history.undoStack.slice(), redo: app.history.redoStack.slice(),
    selection: app.selection.slice(), mesh: app.selectedMesh, picked: app.picked,
  };
}

/**
 * 写しのときの表示に戻す。opts.history: 履歴も写しのときのものに戻す（一時的な見た目のあと）。
 * そうでなければ、動かした分の変化を 1 つの操作として積む（［AI の操作の前に戻す］も、元に戻せるように）
 */
export function restoreView(app, s, opts = {}) {
  if (s.data !== app.data) return false;                       // 別のシーンになった
  app.quietPrefs++;
  try {
    app.endPoseEdit();
    const before = [...app.pose.poses.keys()].map((ni) => [ni, app.pose.get(ni)]);
    app.pause();
    app.pauseSequence();
    const { poseSource, ...st } = s.settings;
    putSettings(app, st);
    const take = s.take ? app.takes.indexOf(s.take) : -1;
    let moved = false;
    if (take !== app.activeTake) { app.setTake(take, { quiet: true }); moved = true; }
    if (s.range && app.clip && !equal(s.range, [app.clip.start, app.clip.end])) app.setPlaybackRange(s.range[0], s.range[1]);
    if (!s.take) app.sceneRange = s.sceneRange;
    const same = !moved && s.frame === app.frame
      && sameChanges([...before].sort((a, b) => a[0] - b[0]), [...s.poses].sort((a, b) => a[0] - b[0]));
    if (!same) {
      app.pose.resetAll();                                     // 残しておくと、フレームを変えたときに「カーブに戻す」操作が積まれる
      if (app.clip) app.applyFrame(s.frame, false);
      for (const [ni, p] of s.poses) app.pose.set(ni, p);
      app.afterPoseChange();
    }
    if (poseSource !== app.settings.poseSource) app.setSetting('poseSource', poseSource);
    app.poseSourceChosen = s.poseSourceChosen;
    const visible = [s.hidden, s.fileHidden, s.rigShown].every((x, i) => { const y = [app.hidden, app.fileHidden, app.rigShown][i]; return x.size === y.size && [...x].every((v) => y.has(v)); })
      && s.meshes.every((m, i) => equal(m, [app.built.meshes[i].selfVisible, app.built.meshes[i].fileHidden, app.built.meshes[i].rigShown]));
    if (!visible) {
      app.hidden = new Set(s.hidden); app.fileHidden = new Set(s.fileHidden); app.rigShown = new Set(s.rigShown);
      s.meshes.forEach((m, i) => { const e = app.built.meshes[i]; [e.selfVisible, e.fileHidden, e.rigShown] = m; });
      app.updateVisibility();
    }
    app.autoShown = new Set(s.autoShown);
    if (!equal(s.selection, app.selection)) {
      if (s.selection.length) app.setSelection(s.selection, { notify: false, mesh: s.mesh }); else app.clearSelection();
    }
    if (s.picked && s.picked !== app.picked) app.pickVertex(s.picked.mesh, s.picked.vertex);
    if (s.sequence) {
      if (s.sequence.follow) app.setSequenceFrame(s.sequence.frame, { follow: true });
      else { if (app.seqFollow) app.setSequenceFollow(false); app.seqFrame = s.sequence.frame; app.updateSequencePanel(); }
    }
    // 視点は最後（フレーム・表示で動かないように）
    const c = s.camera, cam = app.camera;
    app.endCameraEdit();
    app.setCamera(-1, { quiet: true, fromSequence: true });
    cam.position.copy(c.position); cam.quaternion.copy(c.quaternion);
    Object.assign(cam, { fov: c.fov, near: c.near, far: c.far });
    app.controls.target.copy(c.target);
    cam.updateProjectionMatrix();
    if (c.index >= 0) app.setCamera(c.index, { quiet: true, fromSequence: true });
    if (s.edit) {
      app.camEdit = { ci: s.edit.ci, frame: s.edit.frame };
      const v = app.activeCamera();
      v.position.copy(s.edit.position); v.quaternion.copy(s.edit.quaternion); v.zoom = s.edit.zoom;
      app.controls.target.copy(s.edit.target);
      app.updateNavigation();
    }
    if (opts.history) {
      app.history.undoStack.splice(0, Infinity, ...s.undo);
      app.history.redoStack.splice(0, Infinity, ...s.redo);
      app.history.changed();
    } else if (!same) {
      const after = new Map(s.poses);
      const all = [...new Set([...before.map((x) => x[0]), ...after.keys()])];
      const was = new Map(before);
      const a = all.map((ni) => [ni, was.get(ni) || null]), b = all.map((ni) => [ni, after.get(ni) || null]);
      if (!sameChanges(a, b)) app.history.push({ label: 'AI の操作の前に戻す', before: a, after: b });
    }
    if (app.selected >= 0) { app.ui.showPoseFor(app.selected, app.pose.get(app.selected) || identityPose()); app.syncGizmo(); }
    if (s.sequence && s.sequence.playing) app.playSequence(); else if (s.playing) app.play();
  } finally { app.quietPrefs--; }
  app.requestRender();
  return true;
}

/** state.get・state.set の返事: .msv の view.json と同じ形に、選択・再生・一覧を足したもの */
export function describeState(app) {
  const v = app.viewState();
  const paths = (list) => list.map((ni) => app.data.nodes[ni].path);
  const ready = readyTakes(app);
  v.selection = paths(app.selection);
  v.playing = !!(app.playing || app.seqPlaying);
  v.takes = { active: ready.indexOf(app.takes[app.activeTake]) };
  v.poses = app.pose ? [...app.pose.poses].filter(([, p]) => !isIdentityPose(p)).map(([ni, p]) => ({ path: app.data.nodes[ni].path, t: p.t.slice(), r: p.r.slice(), s: p.s.slice() })) : [];
  return v;
}
