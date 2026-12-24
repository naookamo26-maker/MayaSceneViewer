// 画面の印（外部からの操作 marks.set）: 点・線・軌跡・文字・頂点の色を 3D の画面に重ね、一覧からその場所へ移る。
// 印は見るためのもので、シーン・.msv には入らない。画像（image.capture）には写る。
import {
  Box3, BufferGeometry, CanvasTexture, Color, Float32BufferAttribute, Group, Line, LineBasicMaterial, LineSegments, Points, PointsMaterial, Sprite, SpriteMaterial, Vector3,
} from 'three';
import { applyState, applyCamera, invalid } from './apiState.js';
import { frameList, meshOf, overFrames, resolvePlace } from './apiMeasure.js';
import { vertexWorldPosition } from './sceneBuilder.js';

const MAX_MARKS = 200, MAX_PATH = 5000;
const COLORS = ['#ff6fae', '#ffd24a', '#6fe08a', '#7db4ff', '#ff9a5c', '#c79bff'];
const COMMON = ['type', 'label', 'note', 'color', 'frame'];
const FIELDS = { point: ['at', 'size'], text: ['at'], line: ['from', 'to'], path: ['at', 'frames'], vertices: ['mesh', 'vertices', 'values', 'size'] };
const ORDER = 30;                                    // ジョイント・頂点の印より手前に描く
const _v = new Vector3();

/** 0〜1 の値の色（青 → 黄 → 赤） */
export function heat(x) {
  const t = Math.min(Math.max(x, 0), 1);
  const a = [0.25, 0.5, 1], b = [1, 0.85, 0.2], c = [1, 0.2, 0.15];
  const [p, q, k] = t < 0.5 ? [a, b, t * 2] : [b, c, t * 2 - 1];
  return p.map((v, i) => v + (q[i] - v) * k);
}

export class Marks {
  constructor(api) {
    this.api = api;
    this.group = new Group();
    this.group.name = '__marks';
    this.items = [];
    this.title = '';
    this.el = null;
  }

  get app() { return this.api.app; }

  // ------------------------------------------------------------------ 作る
  /** marks.set: items を確かめてから（誤りがあれば何も変えない）入れ替える。add なら足す */
  async set(p) {
    if (!Array.isArray(p.items) || !p.items.length) throw invalid('items には印を 1 つ以上入れてください（消すときは marks.clear）。', { param: 'items' });
    if (p.items.length + (p.add ? this.items.length : 0) > MAX_MARKS) throw invalid(`印は ${MAX_MARKS} 個までです。`, { param: 'items' });
    const base = p.add ? this.items.length : 0;
    const plans = p.items.map((m, i) => this.plan(m, i, COLORS[(base + i) % COLORS.length]));
    for (const it of plans) if (it.type === 'path') await this.trace(it);
    if (!p.add) this.clear();
    if (p.title !== undefined || !p.add) this.title = p.title || '';
    for (const it of plans) { this.build(it); this.items.push(it); }
    if (!this.group.parent) this.app.scene.add(this.group);
    this.showList();
    this.app.requestRender();
    return { count: this.items.length, marks: this.items.map((it, i) => ({ index: i, type: it.type, label: it.label, ...(it.frame === undefined ? {} : { frame: it.frame }) })) };
  }

  plan(m, i, color) {
    const app = this.app, names = this.api.nodeNames(), param = `items[${i}]`;
    if (!m || typeof m !== 'object' || !FIELDS[m.type]) throw invalid(`${param}.type は ${Object.keys(FIELDS).join('・')} のどれかです。`, { param, allowed: Object.keys(FIELDS) });
    const allowed = [...COMMON, ...FIELDS[m.type]];
    for (const k of Object.keys(m)) if (!allowed.includes(k)) throw invalid(`${param}（${m.type}）に ${k} はありません。`, { param: `${param}.${k}`, allowed });
    if (m.color !== undefined && !/^#[0-9a-f]{6}$/i.test(m.color)) throw invalid(`${param}.color は #rrggbb です。`, { param: `${param}.color` });
    if (m.size !== undefined && !(m.size >= 1 && m.size <= 40)) throw invalid(`${param}.size は 1〜40（ピクセル）です。`, { param: `${param}.size` });
    if (m.frame !== undefined && !(Number.isFinite(m.frame) && app.hasTimeline)) throw invalid(`${param}.frame は、アニメーションのあるシーンのフレームです。`, { param: `${param}.frame` });
    const place = (k) => {
      if (m[k] === undefined) throw invalid(`${param}（${m.type}）には ${k} が必要です。`, { param: `${param}.${k}` });
      return resolvePlace(app, names, m[k], `${param}.${k}`);
    };
    const it = { type: m.type, label: String(m.label || '').slice(0, 200), note: String(m.note || '').slice(0, 1000), color: m.color || color, frame: m.frame, size: m.size, nodes: [], objects: [] };
    if (m.type === 'point' || m.type === 'text' || m.type === 'path') { it.at = place('at'); it.nodes = it.at.nodes; }
    if (m.type === 'text' && !it.label) throw invalid(`${param}（text）には label が必要です。`, { param: `${param}.label` });
    if (m.type === 'line') { it.from = place('from'); it.to = place('to'); it.nodes = [...it.from.nodes, ...it.to.nodes]; }
    if (m.type === 'path') {
      if (!app.clip) throw invalid('アニメーションがないので、軌跡は描けません。', { param });
      it.frames = frameList(m.frames, app.clip);
      if (it.frames.length > MAX_PATH) throw invalid(`軌跡のフレームは ${MAX_PATH} 個までです。`, { param: `${param}.frames` });
    }
    if (m.type === 'vertices') {
      it.mesh = meshOf(app, names, m.mesh);
      const n = it.mesh.vertexCount;
      if (!Array.isArray(m.vertices) || !m.vertices.length || !m.vertices.every((v) => Number.isInteger(v) && v >= 0 && v < n)) throw invalid(`${param}.vertices は、0〜${n - 1} の頂点の番号の配列です。`, { param: `${param}.vertices` });
      if (m.values !== undefined && !(Array.isArray(m.values) && m.values.length === m.vertices.length && m.values.every(Number.isFinite))) throw invalid(`${param}.values は、vertices と同じ数の 0〜1 の数です。`, { param: `${param}.values` });
      it.vertices = m.vertices; it.values = m.values;
      it.nodes = [it.mesh.transform];
    }
    return it;
  }

  /** 軌跡の点を求める（いまのテイク・ポーズでの動き。あとで動きを変えても、作ったときのまま） */
  async trace(it) {
    it.points = [];
    await overFrames(this.api, it.frames, () => { it.points.push(it.at.read(new Vector3()).clone()); });
  }

  build(it) {
    const color = new Color(it.color);
    const add = (o) => { o.renderOrder = ORDER; o.frustumCulled = false; o.matrixAutoUpdate = false; it.objects.push(o); this.group.add(o); return o; };
    const geometry = (n, colors) => {
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute(new Float32Array(n * 3), 3));
      if (colors) g.setAttribute('color', new Float32BufferAttribute(colors, 3));
      return g;
    };
    const see = { depthTest: false, depthWrite: false, transparent: true };
    const dots = (n, size, colors) => add(new Points(geometry(n, colors), new PointsMaterial({ size, sizeAttenuation: false, ...see, ...(colors ? { vertexColors: true } : { color }) })));
    if (it.type === 'point') it.dots = dots(1, it.size || 11);
    if (it.type === 'line') { it.line = add(new LineSegments(geometry(2), new LineBasicMaterial({ color, ...see }))); it.dots = dots(2, 6); }
    if (it.type === 'path') {
      it.line = add(new Line(new BufferGeometry().setFromPoints(it.points), new LineBasicMaterial({ color, ...see })));
      it.trail = add(new Points(it.line.geometry, new PointsMaterial({ color, size: 4, sizeAttenuation: false, ...see })));
      it.dots = dots(1, 11);                                      // いまのフレームの位置
    }
    if (it.type === 'vertices') {
      const c = it.values ? it.values.flatMap((x) => new Color().setRGB(...heat(x), 'srgb').toArray()) : null;
      it.dots = dots(it.vertices.length, it.size || 5, c);
      // 奥の頂点は隠し、メッシュの面と同じ深さの点は少し手前に出す
      it.dots.material.depthTest = true;
      it.dots.material.onBeforeCompile = (s) => { s.vertexShader = s.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n gl_Position.z -= 0.0008 * gl_Position.w;'); };
    }
    if (it.label) it.text = add(textSprite(it.label, it.color));
  }

  /** 描く直前: 動くノード・頂点についていき、文字を画面上で同じ大きさにする */
  sync() {
    if (!this.items.length || !this.app.built) return;
    for (const it of this.items) {
      const top = _v.set(0, 0, 0);
      const put = (g, i, v) => g.attributes.position.setXYZ(i, v.x, v.y, v.z);
      if (it.type === 'line') {
        const a = it.from.read(new Vector3()), b = it.to.read(new Vector3());
        for (const o of [it.line, it.dots]) { put(o.geometry, 0, a); put(o.geometry, 1, b); o.geometry.attributes.position.needsUpdate = true; }
        top.addVectors(a, b).multiplyScalar(0.5);
      } else if (it.type === 'vertices') {
        const p = new Vector3();
        const skin = this.app.settings.skin;
        it.vertices.forEach((v, i) => { put(it.dots.geometry, i, vertexWorldPosition(it.mesh, v, skin, p)); if (!i) top.copy(p); });
        it.dots.geometry.attributes.position.needsUpdate = true;
        it.dots.visible = it.mesh.visible !== false;
      } else {
        if (it.type === 'path') {
          // いまのフレームにいちばん近い点（範囲の外は端）
          let k = 0;
          it.frames.forEach((f, i) => { if (Math.abs(f - this.app.frame) < Math.abs(it.frames[k] - this.app.frame)) k = i; });
          top.copy(it.points[k]);
        } else it.at.read(top);
        if (it.dots) { put(it.dots.geometry, 0, top); it.dots.geometry.attributes.position.needsUpdate = true; }
      }
      it.where = (it.where || new Vector3()).copy(top);
      if (it.text) {
        const s = this.app.pixelSizeAt(top);
        it.text.position.copy(top);
        it.text.scale.set(it.text.userData.w * s, it.text.userData.h * s, 1);
        it.text.updateMatrix();
      }
    }
    this.group.updateMatrixWorld(true);
  }

  clear() {
    for (const it of this.items) for (const o of it.objects) {
      this.group.remove(o);
      if (o.geometry && !o.isSprite) o.geometry.dispose();
      if (o.material.map) o.material.map.dispose();
      o.material.dispose();
    }
    const n = this.items.length;
    this.items = [];
    this.title = '';
    this.showList();
    if (n) this.app.requestRender();
    return n;
  }

  // ------------------------------------------------------------------ 一覧
  showList() {
    const vp = document.getElementById('viewport');
    if (!vp) return;
    if (!this.items.length) { if (this.el) this.el.hidden = true; return; }
    if (!this.el) {
      const el = document.createElement('section');
      el.id = 'marks-panel';
      el.setAttribute('aria-label', '画面の印');
      el.innerHTML = '<header><button type="button" class="marks-fold" aria-expanded="true"></button>'
        + '<button type="button" class="marks-close" aria-label="印を消す" title="印を消す">×</button></header><ul></ul>';
      el.addEventListener('click', (e) => {
        const li = e.target.closest('[data-i]');
        if (li) this.jump(+li.dataset.i);
        else if (e.target.closest('.marks-close')) this.clear();
        else if (e.target.closest('.marks-fold')) {
          const open = el.classList.toggle('folded');
          el.querySelector('.marks-fold').setAttribute('aria-expanded', String(!open));
        }
      });
      // 一覧の上の操作は、ビューポート（視点・選択）に渡さない
      for (const k of ['pointerdown', 'wheel', 'dblclick']) el.addEventListener(k, (e) => e.stopPropagation());
      vp.appendChild(el);
      this.el = el;
    }
    this.el.hidden = false;
    this.el.querySelector('.marks-fold').textContent = `${this.title || '印'}（${this.items.length}）`;
    const ul = this.el.querySelector('ul');
    ul.replaceChildren(...this.items.map((it, i) => {
      const li = document.createElement('li'), b = document.createElement('button');
      b.type = 'button';
      b.dataset.i = i;
      b.title = it.note || 'クリックでこの場所へ移る';
      const dot = document.createElement('span'), name = document.createElement('span');
      dot.className = 'marks-dot';
      dot.style.background = it.color;
      name.className = 'marks-name';
      name.textContent = it.label || this.describe(it);
      b.append(dot, name);
      if (it.frame !== undefined) { const f = document.createElement('span'); f.className = 'marks-frame'; f.textContent = `${+it.frame.toFixed(2)} f`; b.append(f); }
      if (it.note) { const n = document.createElement('span'); n.className = 'marks-note'; n.textContent = it.note; b.append(n); }
      li.append(b);
      return li;
    }));
  }

  describe(it) {
    const kind = { point: '点', line: '線', path: '軌跡', vertices: `頂点 ${it.vertices ? it.vertices.length : ''} 個` }[it.type];
    return it.nodes.length ? `${kind}: ${[...new Set(it.nodes)].map((ni) => this.app.data.nodes[ni].name).join(' - ')}` : kind;
  }

  /** 一覧をクリックした: フレームを移り、ノードを選び、画面の外なら視点も移す */
  jump(i) {
    const app = this.app, it = this.items[i];
    if (!it) return;
    applyState(app, { ...(it.frame === undefined ? {} : { frame: it.frame }), playing: false, ...(it.nodes.length ? { selection: [...new Set(it.nodes)] } : {}) });
    this.sync();
    const box = new Box3();
    if (it.type === 'vertices') for (let k = 0; k < it.vertices.length; k++) box.expandByPoint(_v.fromBufferAttribute(it.dots.geometry.attributes.position, k));
    else if (it.type === 'line') { box.expandByPoint(it.from.read(_v)); box.expandByPoint(it.to.read(_v)); } else box.expandByPoint(it.where);
    const cam = app.activeCamera();
    cam.updateMatrixWorld();
    const out = [box.min, box.max].some((p) => { _v.copy(p).project(cam); return Math.abs(_v.x) > 0.9 || Math.abs(_v.y) > 0.9 || _v.z > 1; });
    if (out) applyCamera(app, { mode: 'fit', box, margin: 1.6, direction: null });
    app.requestRender();
  }
}

/** 文字の板（画面上で同じ大きさ。位置の右上に出す） */
function textSprite(text, color) {
  const ratio = 2, size = 13, pad = 5;
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
  const font = `600 ${size * ratio}px "Noto Sans JP", "Yu Gothic UI", Meiryo, sans-serif`;
  const lines = text.split('\n').slice(0, 6);
  ctx.font = font;
  const w = Math.min(Math.ceil(Math.max(...lines.map((l) => ctx.measureText(l).width)) / ratio), 480) + pad * 2, h = Math.round(size * 1.35) * lines.length + pad;
  canvas.width = w * ratio; canvas.height = h * ratio;
  ctx.font = font;
  ctx.fillStyle = 'rgba(20, 22, 25, 0.78)';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 3 * ratio, canvas.height);
  ctx.fillStyle = '#f2f6f9';
  ctx.textBaseline = 'middle';
  lines.forEach((l, i) => ctx.fillText(l, (pad + 2) * ratio, (pad / 2 + size * 1.35 * (i + 0.5)) * ratio, (w - pad * 2) * ratio));
  const map = new CanvasTexture(canvas);
  map.colorSpace = 'srgb';
  const s = new Sprite(new SpriteMaterial({ map, depthTest: false, depthWrite: false, transparent: true, toneMapped: false }));
  s.center.set(-10 / w, -6 / h);
  s.userData = { w, h };
  return s;
}
