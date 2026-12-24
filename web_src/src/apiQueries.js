// 外部からの操作（api.js）のうち、シーンのことを答える部分: ノードを探す・ノードの情報・リグをたどる・シーンの概要。
import { Matrix4, Vector3 } from 'three';
import { decomposeMaya, mayaEuler, worldRotationDegrees } from './animation.js';
import { cameraParams } from './cameraView.js';
import { classifyControls, ROLE_LABELS } from './controlRoles.js';
import { ApiError, invalid } from './apiState.js';

const D2R = Math.PI / 180;
const ROTATE_ORDERS = ['xyz', 'yzx', 'zxy', 'xzy', 'yxz', 'zyx'];
export const round = (v, n = 6) => (Array.isArray(v) ? v.map((x) => round(x, n)) : typeof v === 'number' ? +v.toFixed(n) + 0 : v);

/** 名前の * と ? を使った探し方（大文字・小文字は区別しない）。| があればパス全体、なければ名前（名前空間を省いたものでも当たる） */
export function nameMatcher(pattern) {
  if (!pattern) return () => true;
  const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
  if (pattern.includes('|')) return (n) => re.test(n.path);
  return (n) => re.test(n.name) || (n.name.includes(':') && re.test(n.name.split(':').pop()));
}

/** コントローラー（リグを動かすノード。カーブの形があるものも含む）の役割: ノード番号 → 役割 */
export function controllerRoles(app) {
  if (!app.rig) return new Map();
  if (app.rig.apiRoles) return app.rig.apiRoles;                    // リグごとに 1 回だけ調べる
  const anim = app.data.animation;
  const meshNodes = new Set(app.built.meshes.map((e) => e.transform));
  const nodes = [...app.rig.directDrivers].filter((ni) => app.data.nodes[ni].type !== 'joint' && !meshNodes.has(ni)).sort((a, b) => a - b);
  const roles = new Map([...classifyControls(anim.graph || [], app.data.nodes, nodes, anim.props || [])].map(([ni, r]) => [ni, r.role]));
  app.rig.apiRoles = roles;
  return roles;
}

/** キーのある属性の名前の一覧（レイヤーなどを通した分は、つながっている元の種類で分かる） */
export function animatedAttrs(app, ni) {
  if (!app.clip) return [];
  const out = new Set(app.clip.channelsOf(ni));
  const g = app.rig && app.rig.dagGraph.get(ni);
  for (const [attr, src] of Object.entries((g && g.inputs) || {})) if (src.curve !== undefined) out.add(attr);
  return [...out];
}

/** ノードの種類（見つけるときの type）。形のある transform は、その形の種類 */
function kindsOf(app) {
  const kinds = app.data.nodes.map((n) => new Set([n.type, ...(n.shape ? [n.shape] : [])]));
  for (const e of app.built.meshes) kinds[e.transform].add('mesh');
  for (const c of app.cameras) kinds[c.transform].add('camera');
  app.data.nodes.forEach((n, i) => { if (app.curves.hasCurve(i)) kinds[i].add('curve'); });
  return kinds;
}

export function findNodes(app, names, p) {
  const match = nameMatcher(p.name);
  const kinds = kindsOf(app);
  const roles = controllerRoles(app);
  if (p.role && p.role !== 'any' && !(p.role in ROLE_LABELS)) throw invalid(`role に使えるのは ${Object.keys(ROLE_LABELS).join('・')}・any です。`, { param: 'role' });
  const nodes = app.data.nodes;
  let inside = null;
  if (p.under) {
    inside = new Set([names.find(p.under)]);
    nodes.forEach((n, i) => { if (inside.has(n.parent)) inside.add(i); });
  }
  const hits = [];
  nodes.forEach((n, i) => {
    if (!match(n) || (inside && !inside.has(i))) return;
    if (p.type && !kinds[i].has(p.type)) return;
    if (p.role && (p.role === 'any' ? !roles.has(i) : roles.get(i) !== p.role)) return;
    if (p.animated && !animatedAttrs(app, i).length) return;
    hits.push(i);
  });
  const offset = Math.max(p.offset || 0, 0), limit = Math.min(Math.max(p.limit ?? 50, 1), 1000);
  const page = hits.slice(offset, offset + limit).map((i) => {
    const out = { path: nodes[i].path, type: [...kinds[i]].join('・') };
    if (roles.has(i)) out.role = roles.get(i);
    const keys = animatedAttrs(app, i);
    if (keys.length) out.animated = keys;
    if (app.hiddenEff[i]) out.hidden = true;
    return out;
  });
  const out = { total: hits.length, nodes: page };
  if (offset + page.length < hits.length) out.next_offset = offset + page.length;
  if (!hits.length) {
    const types = new Set(kinds.flatMap((k) => [...k]));
    if (p.type && !types.has(p.type)) out.hint = `このシーンにある種類は ${[...types].join('・')} です。`;
    else if (p.name && !p.name.includes('*')) out.hint = `名前の一部で探すときは *${p.name}* のように * を付けます。`;
  }
  return out;
}

/** いま表示している姿勢の、親の空間での値（移動・回転（度。回転順・jointOrient を除いた値）・スケール） */
export function shownLocal(app, ni) {
  const f = app.channelFrame(ni);
  const { t, q, s } = decomposeMaya(app.built.nodeObjects[ni].matrix);
  const deg = (v) => new Matrix4().makeRotationFromEuler({ isEuler: true, x: v[0] * D2R, y: v[1] * D2R, z: v[2] * D2R, order: 'ZYX' });
  const m = new Matrix4().makeRotationFromQuaternion(q);
  if (f.jo) m.premultiply(deg(f.jo).invert());
  if (f.ra) m.multiply(deg(f.ra).invert());
  const r = mayaEuler(decomposeMaya(m).q, f.ro).map((v) => v / D2R);
  return { t: round(t.toArray()), r: round(r), s: round(s.toArray()), rotateOrder: ROTATE_ORDERS[f.ro] || 'xyz' };
}

export function nodeDetails(app, ni) {
  const n = app.data.nodes[ni];
  const nodes = app.data.nodes;
  const obj = app.built.nodeObjects[ni];
  const info = app.nodeInfo(ni);
  const kids = app.built.childrenOf[ni];
  const out = {
    path: n.path, type: n.type, parent: n.parent >= 0 ? nodes[n.parent].path : null,
    children: { count: kids.length, nodes: kids.slice(0, 20).map((c) => nodes[c].name) },
    world: { position: round(new Vector3().setFromMatrixPosition(obj.matrixWorld).toArray()), rotation: round(worldRotationDegrees(obj.matrixWorld, (n.attrs && n.attrs.ro) || 0)) },
    local: shownLocal(app, ni),
  };
  if (n.shape) out.shape = n.shape;
  const role = controllerRoles(app).get(ni);
  if (role) { out.role = role; out.roleLabel = ROLE_LABELS[role]; }
  if (n.locked) out.locked = ['t', 'r', 's'].flatMap((k) => (n.locked[k] || []).flatMap((x, i) => (x ? [k + 'xyz'[i]] : [])));
  if (n.limits) out.limits = n.limits;
  const keys = animatedAttrs(app, ni);
  if (keys.length) out.animated = keys;
  if (info.rigDrivers.length) out.drivenBy = info.rigDrivers;
  if (info.rigStatus) out.rigStatus = info.rigStatus === 'estimated' ? '推定した値（リグの値を求められない）' : '値を求められない（ファイルの値のまま）';
  if (info.posed) { const p = app.pose.get(ni); out.pose = { t: round(p.t), r: round(p.r), s: round(p.s) }; }
  if (info.hiddenSelf || info.hiddenByParent) out.hidden = info.hiddenByParent ? '親が非表示' : info.hiddenByRig ? 'リグの値で非表示' : '非表示';
  if (info.meshes.length) {
    out.meshes = info.meshes.map((m) => {
      const e = app.built.meshes[m.index];
      const r = { name: m.name, path: e.data.path, vertices: m.vertices, faces: m.faces };
      if (m.skin) {
        r.skin = { cluster: m.cluster, influences: e.data.skin.influences.length, maxPerVertex: m.skin.max, overMax: m.skin.overMax, unnormalized: m.skin.unnormalized, zero: m.skin.zero };
      }
      return r;
    });
  }
  if (info.usage.length) out.influences = info.usage.map((u) => ({ mesh: u.meshName, vertices: u.count, of: u.total }));
  if (info.cameras.length) {
    const p = info.cameras[0].p;
    out.camera = { name: info.cameras[0].cam.name, focalLength: round(p.fl, 3), orthographic: p.ortho, near: p.near, far: p.far };
  }
  if (info.reference) out.reference = info.reference.file || info.reference.name || info.reference;
  return out;
}

export function sceneInfo(app, p) {
  const d = app.data, src = d.source || {};
  const { box } = app.boundsOf([]);
  const warnings = app.ui.warnings || [];
  const st = app.stats();
  const out = {
    name: app.sceneName, upAxis: src.upAxis || 'y', unit: src.linearUnit || src.unit || undefined,
    counts: { nodes: d.nodes.length, meshes: st.meshes, vertices: st.vertices, triangles: st.triangles, joints: st.joints, curves: st.curves },
    bounds: box.isEmpty() ? null : { min: round(box.min.toArray(), 4), max: round(box.max.toArray(), 4) },
    cameras: app.cameras.map((c) => d.nodes[c.transform].path),
    animation: app.hasTimeline ? { start: app.clip.start, end: app.clip.end, fps: app.clip.fps, frame: app.frame, animatedNodes: app.rig.moving.size } : null,
    takes: app.takes.filter((e) => !e.pending).map((e) => e.take.name),
    top: d.nodes.filter((n) => n.parent < 0).slice(0, 30).map((n) => n.path),
    warnings: p.warnings ? warnings.slice(0, 100) : warnings.length,
  };
  if (app.sequence) out.shots = app.sequence.shots.map((s) => ({ name: s.shotName || s.name, start: s.seqStart ?? s.start, end: s.seqEnd ?? s.end }));
  return out;
}

/**
 * リグをたどる。接続（コンストレイント・計算ノード・ドリブンキー）と IK をたどり、出てきたノードと、つながりを返す。
 * 親子の関係はたどらないが、上流では親を parent に入れる（親が動いて動いているのかを調べられるように）
 */
export function traceRig(app, names, p) {
  const rig = app.rig;
  if (!rig) throw new ApiError('no_animation', 'このシーンには、キー・コンストレイント・IK などの動きの情報がありません。');
  const direction = p.direction || 'up';
  if (!['up', 'down'].includes(direction)) throw invalid('direction は up（上流）か down（下流）です。', { param: 'direction' });
  const nodes = app.data.nodes;
  const depth = Math.min(Math.max(p.depth ?? 4, 1), 20), limit = Math.min(Math.max(p.limit ?? 60, 1), 500);
  const dg = rig.graph.filter((g) => !(g.dag >= 0) && g.name === p.node);
  let start;
  if (dg.length === 1) start = `g${dg[0].id}`;
  else {
    const ni = names.find(p.node);
    const g = rig.dagGraph.get(ni);
    start = g ? `g${g.id}` : `n${ni}`;
  }
  const graphOf = (key) => (key[0] === 'g' ? rig.byId.get(+key.slice(1)) : null);
  const dagOf = (key) => (key[0] === 'n' ? +key.slice(1) : graphOf(key).dag);
  const attrOk = (attr) => !p.attr || attr === p.attr || attr.replace(/[xyz]$/, '') === p.attr || p.attr.replace(/[xyz]$/, '') === attr;
  const nameOf = (key) => { const ni = dagOf(key); return ni >= 0 ? nodes[ni].path : graphOf(key).name; };
  const keyOfDag = (ni) => { const g = rig.dagGraph.get(ni); return g ? `g${g.id}` : `n${ni}`; };

  // つながりの一覧を、たどる向きごとに作る
  const edgesUp = (key) => {
    const g = graphOf(key), out = [];
    for (const [attr, src] of Object.entries((g && g.inputs) || {})) {
      if (src.curve !== undefined) out.push({ attr, curve: src.curve });
      else if (src.node !== undefined && rig.byId.has(src.node)) out.push({ attr, other: `g${src.node}`, from: src.attr });
    }
    const ni = dagOf(key);
    if (ni >= 0) {
      for (const c of (rig.clip.byNode.get(ni) || { channels: [] }).channels) if (!out.some((x) => x.attr === c.attr)) out.push({ attr: c.attr, curve: rig.clip.curves.indexOf(c.curve) });
      if (rig.ikJoint.has(ni)) out.push({ attr: 'r', other: `g${rig.ikJoint.get(ni)}`, from: 'IK' });
    }
    return out;
  };
  let users = null;
  const edgesDown = (key) => {
    if (!users) {
      users = new Map();
      const add = (id, e) => { if (!users.has(id)) users.set(id, []); users.get(id).push(e); };
      for (const g of rig.graph) {
        for (const [attr, src] of Object.entries(g.inputs || {})) if (src.node !== undefined) add(src.node, { attr: src.attr, other: `g${g.id}`, from: attr });
        if (g.ik) for (const ni of g.ik.chain.slice(0, -1)) add(g.id, { attr: 'IK', other: keyOfDag(ni), from: 'r' });
      }
    }
    return key[0] === 'g' ? users.get(+key.slice(1)) || [] : [];
  };
  const next = direction === 'up' ? edgesUp : edgesDown;

  const seen = new Map([[start, 0]]);
  const queue = [start];
  const edges = [];
  let truncated = false;
  while (queue.length) {
    const key = queue.shift();
    const d = seen.get(key);
    for (const e of next(key)) {
      if (key === start && !attrOk(e.attr)) continue;
      const here = `${nameOf(key)}.${e.attr}`;
      if (e.other === undefined) {
        const c = rig.clip.curves[e.curve];
        edges.push({ from: `カーブ ${(app.data.animation.curves[e.curve] || {}).name || e.curve}（キー ${c ? c.n : 0} 個）`, to: here });
        continue;
      }
      if (d >= depth || (!seen.has(e.other) && seen.size >= limit)) { truncated = true; continue; }
      const there = `${nameOf(e.other)}.${e.from}`;
      edges.push(direction === 'up' ? { from: there, to: here } : { from: here, to: there });
      if (!seen.has(e.other)) { seen.set(e.other, d + 1); queue.push(e.other); }
    }
  }
  const roles = controllerRoles(app);
  const list = [...seen].map(([key, level]) => {
    const g = graphOf(key), ni = dagOf(key);
    const out = { node: nameOf(key), type: g ? g.type : nodes[ni].type, level };
    if (ni >= 0) {
      if (nodes[ni].parent >= 0) out.parent = nodes[nodes[ni].parent].path;
      if (roles.has(ni)) out.role = roles.get(ni);
      const st = rig.statusOf(ni);
      if (st) out.status = st === 'estimated' ? '推定した値' : '値を求められない';
    }
    if (g && g.ik) out.ik = { solver: g.ik.solver, chain: g.ik.chain.map((x) => nodes[x].name) };
    return out;
  });
  const out = { direction, nodes: list, connections: edges.slice(0, 1000) };
  if (truncated) out.truncated = '段数か数の上限で止めました。depth・limit を増やすか、途中のノードからたどってください。';
  if (!edges.length) out.hint = direction === 'up' ? '接続はありません。動いているなら、親のノードが動かしています（nodes.get の parent をたどってください）。' : 'このノードを読む接続はありません（子のノードは一緒に動きます）。';
  return out;
}
