// 外部（AI アプリ・Python など）からの操作の、ビューア側の入り口。
//   Python（ma_viewer/api/dispatcher.py）→ window.mayaViewer.api.call(番号, 操作, 引数, 相手)
//   返事は bridge.apiReply(番号, JSON)、出来事は bridge.apiEvent(種類, JSON)
// 操作の一覧と引数の型は ma_viewer/api/methods.py（docs/api.md）。
import { Vector2 } from 'three';
import { ApiError, applyState, describeState, invalid, NodeNames, restoreView, snapshotView, stateContext, validateState } from './apiState.js';
import { findNodes, nodeDetails, sceneInfo, traceRig } from './apiQueries.js';
import { keysOf, sample, skinWeights } from './apiMeasure.js';
import { createTake, exportTakes, listTakes, removeTakes } from './apiTakes.js';
import { ApiPanel } from './apiPanel.js';
import { Marks } from './marks.js';

const MAX_SIDE = 4096;
const MAX_PIXELS = 4096 * 4096;
const TEXTURE_WAIT_MS = 15000;
const SESSION_MS = 5 * 60 * 1000;
const DEFAULT_BACKGROUND = '#3a424a';
/** 表示を変える操作（最初の 1 回の前に、いまの表示を写しておく。［AI の操作の前に戻す］で戻す） */
const CHANGES = new Set(['state.set', 'view.frame', 'marks.set', 'takes.create', 'takes.remove', 'history.undo', 'history.redo']);

export class ViewerApi {
  constructor(app) {
    this.app = app;
    this.enabled = false;
    this.quiet = 0;                 // 1 以上の間は、出来事を知らせない（画像を撮るための一時的な変更）
    this.names = null;              // いまのシーンの NodeNames
    this.before = null;             // 最初の操作の前の表示（snapshotView）
    this.lastChange = 0;            // 最後に表示を変えた操作の時刻
    this.frameTimer = null;
    this.panel = new ApiPanel(this);
    this.marks = new Marks(this);   // 画面の印
    this.methods = {
      'scene.info': (p) => sceneInfo(app, p),
      'nodes.find': (p) => findNodes(app, this.nodeNames(), p),
      'nodes.get': (p) => this.nodesGet(p),
      'rig.trace': (p) => traceRig(app, this.nodeNames(), p),
      'rig.sample': (p) => sample(this, p),
      'anim.keys': (p) => keysOf(this, p),
      'skin.weights': (p) => skinWeights(this, p),
      'marks.set': (p) => this.marks.set(p),
      'marks.clear': () => ({ cleared: this.marks.clear() }),
      'state.get': () => describeState(app),
      'state.set': (p) => this.setState(p),
      'view.frame': (p) => this.setState({ camera: { mode: 'fit', nodes: p.nodes === undefined ? [] : [].concat(p.nodes), direction: p.direction, margin: p.margin } }),
      'image.capture': (p) => this.capture(p),
      'takes.list': () => listTakes(app),
      'takes.create': (p) => createTake(this, p),
      'takes.remove': (p) => removeTakes(app, p),
      'takes.export': (p) => exportTakes(app, p),
      'history.undo': () => this.history('undo'),
      'history.redo': () => this.history('redo'),
      'session.restore': () => this.restore(),
    };
  }

  // ------------------------------------------------------------------ 受け付け
  call(id, method, params, client) {
    this.run(method, params, client).then((result) => ({ result }), (err) => {
      if (!(err instanceof ApiError)) this.app.log('warn', `外部からの操作 ${method}: ${err && err.stack || err}`);
      return { error: err instanceof ApiError ? { ...err.data, kind: err.kind, message: err.message } : { kind: 'internal', message: String(err && err.message || err) } };
    }).then((answer) => this.app.bridge && this.app.bridge.apiReply(id, JSON.stringify(answer)));
    return true;
  }

  async run(method, params, client = '') {
    const app = this.app;
    const f = this.methods[method];
    if (!f) throw new ApiError('unknown_method', `操作 ${method} はありません。`);
    if (!app.built || !app.renderer) throw new ApiError('no_scene', 'シーンを表示していません。');
    if (CHANGES.has(method) && app.gizmoDragging) throw new ApiError('busy', '利用者がハンドルを操作しています。少し待ってから、もう一度試してください。');
    if (client || method !== 'scene.info') this.note(client, method);
    if (CHANGES.has(method)) {
      // しばらく操作がなければ、次は新しいひとまとまりとして、その前の表示を写し直す
      const now = Date.now();
      if (!this.before || now - this.lastChange > SESSION_MS) this.before = snapshotView(app);
      this.lastChange = now;
    }
    const out = await f(params || {});
    this.panel.update();
    return out;
  }

  /** 操作が来た（画面に「AI が操作中」を出す） */
  note(client, method) { this.panel.activity(client, method); return true; }

  nodeNames() {
    if (!this.names || this.names.nodes !== this.app.data.nodes) this.names = new NodeNames(this.app.data);
    return this.names;
  }

  // ------------------------------------------------------------------ 操作
  nodesGet(p) {
    const list = [].concat(p.nodes);
    if (!list.length || list.length > 50) throw invalid('nodes は 1〜50 個で指定してください。', { param: 'nodes' });
    const ids = list.map((x) => this.nodeNames().find(x));
    const read = () => ({ frame: this.app.clip ? this.app.frame : null, nodes: ids.map((ni) => nodeDetails(this.app, ni)) });
    return p.frame === undefined || p.frame === this.app.frame ? read() : this.atFrame(p.frame, read);
  }

  /** フレームを変えて read し、元の表示に戻す（描く前に戻すので、画面には出ない） */
  atFrame(frame, read) {
    const plan = this.plan({ frame });
    const snap = snapshotView(this.app);
    this.quiet++;
    try {
      applyState(this.app, plan, { history: false });
      return read();
    } finally {
      restoreView(this.app, snap, { history: true });
      this.quiet--;
    }
  }

  plan(state) { return validateState(state, stateContext(this.app, this.nodeNames())); }

  setState(p) {
    const plan = this.plan(p);
    const notes = applyState(this.app, plan);
    const out = { state: describeState(this.app) };
    if (notes.length) out.notes = notes;
    return out;
  }

  /** 利用者と同じ、元に戻す・やり直し（ポーズ確認・表示） */
  history(what) {
    const { history } = this.app, stack = what === 'undo' ? history.undoStack : history.redoStack;
    const label = stack.length ? stack[stack.length - 1].label : null;
    const done = this.app[what]();
    return { done, label: done ? label : null, can_undo: history.canUndo, can_redo: history.canRedo };
  }

  // ------------------------------------------------------------------ 画像
  /**
   * 画像を撮る。state・views があれば、そのあいだだけ見た目を変え、撮り終えたら元に戻す（描き直しまで同じタスクで行うので、
   * 画面には出ない。テクスチャの読み込みを待つときだけ、途中の見た目が見えることがある）
   */
  async capture(p) {
    const app = this.app;
    const side = (v, d, name) => {
      const n = v ?? d;
      if (!(n >= 16 && n <= MAX_SIDE)) throw invalid(`${name} は 16〜${MAX_SIDE} です。`, { param: name });
      return n;
    };
    const w = side(p.width, 1024, 'width'), h = side(p.height, 768, 'height');
    const format = p.format || 'png';
    if (!['png', 'jpeg'].includes(format)) throw invalid('format は png か jpeg です。', { param: 'format' });
    const bg = p.background || DEFAULT_BACKGROUND;
    if (bg !== 'transparent' && !/^#[0-9a-f]{6}$/i.test(bg)) throw invalid('background は #rrggbb か transparent です。', { param: 'background' });
    if (p.views && p.state) throw invalid('state と views は、どちらか 1 つにしてください（views の中に state を入れます）。', { param: 'views' });
    if (p.views && !(p.views.length >= 1 && p.views.length <= 16)) throw invalid('views は 1〜16 枚です。', { param: 'views' });
    const views = (p.views || [{ state: p.state || null }]).map((v, i) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw invalid('views は [{ label, state }] の形です。', { param: 'views' });
      for (const k of Object.keys(v)) if (!['label', 'state'].includes(k)) throw invalid(`views に ${k} はありません（label・state）。カメラやフレームは state の中に入れます。`, { param: `views[${i}].${k}` });
      return { label: v.label === undefined ? '' : String(v.label), plan: v.state ? this.plan(v.state) : null };
    });
    const cols = Math.min(p.columns || Math.ceil(Math.sqrt(views.length)), views.length), rows = Math.ceil(views.length / cols);
    if (!(cols >= 1)) throw invalid('columns は 1 以上です。', { param: 'columns' });
    if (cols * w > MAX_SIDE * 2 || rows * h > MAX_SIDE * 2 || cols * w * rows * h > MAX_PIXELS) throw invalid('画像が大きすぎます。width・height を小さくしてください。', { param: 'width' });

    await this.texturesReady();
    const out = document.createElement('canvas');
    out.width = cols * w;
    out.height = rows * h;
    const ctx = out.getContext('2d');
    if (bg !== 'transparent') { ctx.fillStyle = bg; ctx.fillRect(0, 0, out.width, out.height); }
    const temporary = views.some((v) => v.plan);
    const snap = temporary ? snapshotView(app) : null;
    const r = app.renderer, ratio = r.getPixelRatio(), size = r.getSize(new Vector2());
    let waited = false, shown = null;                             // shown: 写したフレーム（いくつか並べたときは null）
    this.quiet++;
    try {
      for (let i = 0; i < views.length; i++) {
        const v = views[i];
        const x = (i % cols) * w, y = Math.floor(i / cols) * h;
        if (snap && (i > 0 || waited)) restoreView(app, snap, { history: true });       // 1 枚ごとに、元の表示から始める
        if (v.plan) {
          applyState(app, { ...v.plan, playing: false }, { history: false, aspect: w / h });
          if (app.maps && app.maps.loading > 0) { waited = true; await this.texturesReady(); }
          if (app.data !== snap.data) throw new ApiError('scene_changed', '画像を撮るあいだに、シーンが変わりました。');
        }
        this.renderInto(ctx, x, y, w, h);
        shown = views.length === 1 && app.clip ? app.frame : null;
        if (views.length > 1 || v.label) label(ctx, v.label || String(i + 1), x, y, w, h, views.length > 1);
      }
    } finally {
      if (snap) restoreView(app, snap, { history: true });
      this.quiet--;
      app.setCanvasSize(size.x, size.y, ratio);
      app.resize();                                              // 画面の大きさに戻して描き直す
    }
    const url = format === 'jpeg' ? out.toDataURL('image/jpeg', Math.min(Math.max(p.quality ?? 0.9, 0.1), 1)) : out.toDataURL('image/png');
    const res = { width: out.width, height: out.height, format, frame: shown, data: url.slice(url.indexOf(',') + 1) };
    if (app.maps && app.maps.loading > 0) res.notes = ['テクスチャの一部をまだ読み込んでいます。'];
    return res;
  }

  /** いまの表示を、w × h で描いて ctx の (x, y) に写す（描く大きさは戻さない。撮り終えたら capture が画面の大きさに戻す） */
  renderInto(ctx, x, y, w, h) {
    const app = this.app, aspect = app.camera.aspect;
    app.captureSize = { width: w, height: h };
    try {
      app.setCanvasSize(w, h, 1);
      app.camera.aspect = w / h;
      app.camera.updateProjectionMatrix();
      app.render();
      ctx.drawImage(app.renderer.domElement, x, y, w, h);
    } finally {
      app.captureSize = null;
      app.camera.aspect = aspect;
      app.camera.updateProjectionMatrix();
    }
  }

  async texturesReady() {
    const t0 = performance.now();
    while (this.app.maps && this.app.maps.loading > 0 && performance.now() - t0 < TEXTURE_WAIT_MS) await new Promise((ok) => setTimeout(ok, 50));
  }

  // ------------------------------------------------------------------ 出来事
  emit(kind, data) {
    if (this.enabled && !this.quiet && this.app.bridge && this.app.bridge.apiEvent) this.app.bridge.apiEvent(kind, JSON.stringify(data));
  }

  selectionChanged() {
    if (!this.enabled || this.quiet || !this.app.data) return;
    this.emit('selection', { nodes: this.app.selection.slice(-50).map((ni) => this.app.data.nodes[ni].path), count: this.app.selection.length });
  }

  /** フレームが変わった（スライダーのドラッグなどは、止まってから 1 回だけ知らせる。再生中は知らせない） */
  frameChanged() {
    if (!this.enabled || this.quiet || this.app.playing || this.app.seqPlaying) return;
    clearTimeout(this.frameTimer);
    const f = this.app.frame;
    this.frameTimer = setTimeout(() => { if (this.app.frame === f) this.emit('frame', { frame: f }); }, 150);
  }

  playbackChanged() { this.emit(this.app.playing || this.app.seqPlaying ? 'play.started' : 'play.stopped', { frame: this.app.frame }); }

  takeChanged() {
    const e = this.app.takes[this.app.activeTake];
    this.emit('take', { name: e && e.take ? e.take.name : null });
  }

  // ------------------------------------------------------------------ 利用者の操作
  setEnabled(on) {
    this.enabled = !!on;
    if (!on) { this.before = null; this.panel.hide(); }
    return true;
  }

  /** ［止める］・［再開する］ */
  control(what) {
    this.panel.setStopped(what === 'stop');
    if (this.app.bridge && this.app.bridge.apiControl) this.app.bridge.apiControl(what);
  }

  get canRestore() { return !!this.before && this.before.data === this.app.data; }

  /** 最初の操作の前の表示に戻す。戻すものがなければ false */
  restore() {
    const ok = this.canRestore && restoreView(this.app, this.before);
    if (ok) this.marks.clear();
    this.before = null;
    if (ok) this.app.ui.setMessage('AI の操作の前の表示に戻しました', 5000);
    this.panel.update();
    return { restored: ok };
  }

  /** シーンを消した・入れ替えた */
  sceneCleared() {
    this.names = null;
    this.before = null;
    this.marks.clear();
    this.panel.update();
  }
}

/** 並べた画像の左上に、見出しを書く */
function label(ctx, text, x, y, w, h, grid) {
  const size = Math.max(12, Math.round(h * 0.035));
  ctx.save();
  ctx.font = `600 ${size}px "Noto Sans JP", "Yu Gothic UI", Meiryo, sans-serif`;
  ctx.textBaseline = 'middle';
  const tw = Math.min(ctx.measureText(text).width, w - size * 1.6);
  ctx.fillStyle = 'rgba(20, 22, 25, 0.72)';
  ctx.fillRect(x + size * 0.4, y + size * 0.4, tw + size * 0.8, size * 1.5);
  ctx.fillStyle = '#f2f6f9';
  ctx.fillText(text, x + size * 0.8, y + size * 1.17, w - size * 1.6);
  if (grid) { ctx.strokeStyle = 'rgba(20, 22, 25, 0.9)'; ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1); }
  ctx.restore();
}
