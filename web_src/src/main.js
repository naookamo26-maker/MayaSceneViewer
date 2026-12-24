// ビューア本体。window.mayaViewer を通じて Python（Qt）から操作される。
import {
  BufferGeometry, Color, DirectionalLight, Float32BufferAttribute, HemisphereLight, LineBasicMaterial, LineSegments,
  Matrix4, Object3D, OrthographicCamera, PerspectiveCamera, Points, PointsMaterial, Quaternion, Raycaster, SRGBColorSpace, Scene,
  Vector2, Vector3, WebGLRenderer, Box3,
} from 'three';
import { MayaControls } from './mayaControls.js';
import { combineSelection, makeProjector, normRect, pointHitsRect, polylineHitsRect, selectionModeOf, trianglesHitRect } from './marquee.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { commonLocks, installGizmoLocks } from './gizmoLocks.js';
import { PoseState, fixChannels, hasFixed, identityPose, isIdentityPose, limitPose, nodeChannels, poseFromTransform, poseKey, poseMatrix, poseQuaternion, propagatePoseDelta } from './pose.js';
import {
  applyPoseSource, hasBindPose, poseBaseMatrix, worldMatrixOf as leafWorldMatrix, nextCullFrame, buildWorldList, updateWorldList, updateWorldListDirty, flushLeaves, BASE_COLOR, buildScene, characterRadius, computeBounds, disposeScene, originalVertex, renderVertexWorldPosition, validateScene,
  vertexWorldPosition, writeVertexColors,
} from './sceneBuilder.js';
import { base64ToArrayBuffer } from './textures.js';
import { MapManager, usageFor } from './mapManager.js';
import { PACKAGE_EXT, TAKES_EXT, openPackage, openTakes } from './package.js';
import { chooseTarget, composeAnimation, countMatches, decodeTake, encodeTake, exportedTakeIndex, extractTakes, namespaceOf, reasonText, splitAnimation, takeRange, takeTargetLabel } from './takes.js';
import { TakePanel } from './takePanel.js';
import { buildTakesFile } from './takeFile.js';
import { buildShareQuery, fetchFailureMessage, isZip, parseShareQuery } from './share.js';
import { base64ToBytes } from './arrays.js';
import { JointOverlay } from './jointOverlay.js';
import { classifyControls } from './controlRoles.js';
import { fillHeatmap, fillInfluenceBlend, fillSolid, vertexWeights } from './weights.js';
import { UI, referenceOf } from './ui.js';
import { connectBridge, isQtHost } from './bridge.js';
import { HelpDialog } from './helpDialog.js';
import { attachPrefs, getPref, prefsInApp, removePref, setPref, validSettings } from './prefs.js';
import { mostlySameNodes, sceneIdentity } from './reopen.js';
import { History, sameChanges } from './history.js';
import { compareGpuCpuSkinning } from './skinCheck.js';
import { AnimationClip, clipRange, worldRotationDegrees } from './animation.js';
import { RigEvaluator, hiddenByProps, readSnapshotMat, snapshotStride } from './rig.js';
import { Timeline } from './timeline.js';
import { CurveOverlay } from './curveOverlay.js';
import { TEMPLATE_HEX, isTemplated } from './displayType.js';
import { CameraIcons, cameraFrustum, cameraParams } from './cameraView.js';
import { SequencerPanel, activeShot, bakeOrder, shotStarts, shotTime } from './sequencer.js';
import { CurveEditor } from './curveEditor.js';
import { findNodeNames, nodeLookup, warningsText } from './warnGroups.js';
import { BakeWorkers } from './bakeWorkers.js';
import { bakeFrames, createBaker } from './rigBakeCore.js';
import { EvalProfiler } from './profiler.js';
import { ProfilerPanel } from './profilerPanel.js';
import { BATCHED_LAYER, MeshBatches, SkinBatches } from './meshBatches.js';
import { intersectNearest, skinnedWorldPositions } from './skinPick.js';
import { TransferBuffer } from './transfer.js';
import { ViewerApi } from './api.js';

// ビューアのバージョン（ma_viewer/version.py。ビルド時に build.mjs が埋め込む）
// eslint-disable-next-line no-undef
const VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0-dev';
const D2R = Math.PI / 180;
// 切り替えたテイク（とシーンのアニメーション）の評価器を、いまのものを含めていくつまで取っておくか（戻したときに作り直さない）
const PREPARED_MAX = 3;
const DEFAULTS = {
  shading: 'smooth', wire: false, skin: true, joints: false, xray: true, grid: true,   // 骨は初期状態で非表示（J で切り替え）
  curves: false,                 // NURBS カーブ（コントローラーの形など。初期状態は表示しない）
  controls: false,               // カーブの形のないコントローラーの目印（八面体。L で切り替え。初期状態では隠す）
  controlColor: 'role',          // コントローラーの色: 'role'（役割）・'side'（左右）。Maya の描画のオーバーライドの色が優先
  controlSizeMode: 'bone',       // コントローラーの大きさの基準: 'bone'（近くの骨）・'screen'（画面上で一定）
  controlSize: 1,                // コントローラーの大きさの倍率（ジョイントの大きさとは別）
  controlHidden: [],             // 隠すコントローラーの種別（controlRoles.js の CONTROL_ROLES）
  axes: 'selected', jointSize: 1, weightMode: 'off',
  textures: true, alpha: 'material', alphaStyle: 'cutout',
  poseSource: 'bind',
  lighting: 'standard',          // 'standard' | 'flat'（ライトの影響なし。Maya のフラットライト）
  mapView: 'combined',           // 'combined'（合成）または単独表示するマップの種類
  maps: { normal: true, roughness: false, metalness: false, ao: false, emissive: false, opacity: false },
  normalFlipY: false,            // ノーマルマップの緑を反転（DirectX 形式）
  tool: 'select', space: 'local', gizmoSize: 1,
  cameraIcons: false,            // シーンのカメラの形を描く（初期状態は表示しない）
  cameraGate: true,              // カメラから見るとき、解像度ゲートの外側を暗くする
  hud: true,                     // ヘッドアップディスプレイ（再生のフレームレート）
  playbackCacheMB: 512,          // リグの再生キャッシュの上限（MB。0 なら使わない。次回の起動でも使う）
  pickMode: 'object',            // クリックで選ぶもの: 'object'（オブジェクト）・'vertex'（頂点とそのウェイト）
  pickAll: false,                // Maya で選択できないもの（テンプレート・リファレンス）もクリックで選ぶ
};
const TOOLS = ['select', 'translate', 'rotate', 'scale'];
// .msv に保存する表示の設定（見た目に関わるもの。ツール・ハンドル・クリックで選ぶもの・再生キャッシュなどの操作の好みは除く）
const VIEW_SETTING_KEYS = ['shading', 'wire', 'skin', 'joints', 'xray', 'grid', 'curves', 'controls', 'controlColor',
  'controlSizeMode', 'controlSize', 'controlHidden', 'axes', 'jointSize', 'weightMode', 'textures', 'alpha', 'alphaStyle',
  'poseSource', 'lighting', 'mapView', 'maps', 'normalFlipY', 'cameraIcons', 'cameraGate', 'hud'];
// 次の起動でも使う表示の設定（Qt 版）。姿勢の基準はシーンごとに決まり、ウェイトとマップの単独表示は調べるときだけのものなので覚えない
const PREF_KEYS = VIEW_SETTING_KEYS.filter((k) => !['poseSource', 'weightMode', 'mapView'].includes(k));
const VIEW_STATE_VERSION = 1;
const num = (n) => n.toLocaleString('ja-JP');
const MB = 1024 * 1024;
const SETTLE_RENDER_MS = 200;
const GPU_WAIT_MAX_MS = 500;     // GPU が前のフレームを描き終えるのを待つ上限（gpuBusy）     // 再生していないとき、描いてから描き直すまでの間（scheduleSettleRender）


const _v = new Vector3();
const _v2 = new Vector3();
const _q = new Quaternion();
const _m4 = new Matrix4();

/** ブラウザで選んだ・落としたファイルの印（同じファイルか見分ける。名前・大きさ・更新日時） */
function browserFileKey(f) {
  return f ? `file:${f.name}|${f.size}|${f.lastModified}` : '';
}

/** 書き出すテイク（当てている先を appliedTo に入れる。読み込み直したときに同じ先へ当てる） */
function withTarget(e) {
  return { ...e.take, appliedTo: { namespace: e.namespace || '', root: e.root || null } };
}

class ViewerApp {
  constructor() {
    this.userView = prefsInApp() ? validSettings(getPref('view'), DEFAULTS, PREF_KEYS) : {};   // 自分で変えた表示の設定（覚える分）
    this.settings = { ...DEFAULTS, ...this.userView };
    this.quietPrefs = 0;        // 1 以上の間に変えた表示の設定は覚えない（.msv・URL の表示の状態を入れている間など）
    this.autoShown = new Set(); // メッシュのないシーンで、自動でオンにした表示（'joints'・'curves'）
    this.reopenFrame = null;    // 開き直したシーンで、アニメーションが届いたら戻すフレームなど（applyReopenFrame）
    this.data = null;
    this.built = null;
    this.selected = -1;         // リード（最後に選んだノード。パネル・ハンドル・カーブエディタはこのノード）
    this.selection = [];        // 選択中のノード（選んだ順。最後がリード）
    this.selectedMesh = -1;     // 階層のメッシュの行から選んだメッシュ（なければ -1）
    this.picked = null;
    this.pose = null;           // PoseState（シーン読み込み時に作る）
    this.maps = new MapManager();
    this.edit = null;           // 記録中の操作（元に戻す用）
    this.history = new History((changes) => this.applyPoseChanges(changes));
    // 再生キャッシュを Web Worker で作る（使えなければ、画面のスレッドの空き時間に作る）
    this.bakers = new BakeWorkers({
      onImported: () => this.updateCacheView(),
      onDone: () => {
        if (this.freePlaybackRoom()) this.scheduleBake();       // 上限に達していたら、ほかのテイクの分を空けて続きを作る
        this.updateCacheView();
      },
      onError: (message) => {
        this.log('warn', `再生キャッシュのワーカーを使えないため、画面のスレッドで作ります: ${message}`);
        setTimeout(() => this.scheduleBake(), 0);         // フレームを変えるのを待たずに、画面のスレッドで作り始める
      },
    });
    this.history.onChange = (h) => this.historyChanged(h);
    this.profiler = new EvalProfiler();   // 評価のプロファイラ（記録中だけ計測する。画面は profilerPanel.js）
    this.profilerPanel = null;            // 最初に開くときに作る
    this.poseDirty = false;
    this.gizmoDragging = false;
    this.bridge = null;
    this.transfer = null;
    this.sceneRadius = 50;
    this.clip = null;           // AnimationClip（アニメーションを読み込んだとき）
    this.frame = 0;             // 現在のフレーム
    this.playing = false;
    this.sceneLoading = false;  // シーンの転送が終わり、組み立てを待っている間
    this.loadSeq = 0;           // 読み込みの番号（新しく読み込み始めるたびに増やす。古い読み込みの続きは捨てる）
    this.loadBusy = false;      // 読み込み中（前のシーンの再生・再生キャッシュの作成を止めておく）
    this.pendingAnimation = null;   // シーンの組み立て前に届いたアニメーション
    // テイク（アニメーションだけ。takes.js）: 一覧 [{ take, namespace: 当てる先の名前空間, root: 当てる先のノード（同じリグが
    // 複数あるとき）, candidates: 当てる先の候補, report }]・いまのテイク（-1 は
    // シーンのアニメーション）・シーンのアニメーション（setAnimation で受け取ったもの）・名前空間ごとの土台
    this.takes = [];
    this.activeTake = -1;
    this.sceneAnim = null;
    this.sceneRange = null;         // シーンのアニメーションの、自分で変えた再生範囲 [開始, 終了]（null は元のまま）
    this.takeBases = new Map();
    this.prepared = new Map();      // 評価の準備を終えたアニメーション（テイクの項目か 'scene' → preparedOf の中身。古い順）
    this.poseSourceChosen = false;  // 読み込んでから、姿勢の基準を自分で切り替えたか（アニメーションの読み込みで自動で切り替えない）
    this.cameras = [];              // シーンのカメラ（共通 JSON の cameras）
    this.viewCamera = -1;           // いま見ているカメラ（-1 は自由視点）
    this.camEdit = null;            // 停止中にカメラのビューを動かしたとき { ci, frame }（フレームが変わると戻す）
    this.freeTarget = null;         // カメラから見ている間の、自由視点の注視点（戻すときに使う）
    this.cameraProps = new Map();   // カメラの番号 → アニメーション・リグで決まる属性の値（焦点距離など）
    this.sequence = null;           // カメラシーケンサ（共通 JSON の sequencer）
    this.seqFrame = 0;              // シーケンスのフレーム
    this.seqFollow = false;         // ビューポートをシーケンス（ショットのカメラとフレーム）で表示するか
    this.seqPlaying = false;
    this.fpsMeter = null;           // 再生のフレームレートの計測（startFpsMeter）
    this.captureSize = null;        // 画像を撮るあいだの描画の大きさ { width, height }（api.js。画面の大きさの代わりに使う）
    this.api = new ViewerApi(this);  // 外部（AI アプリなど）からの操作
    this.ui = new UI(this);
    this.timeline = new Timeline(this);
    this.seqPanel = new SequencerPanel(this);
    this.takePanel = new TakePanel(this);
    this.curveEditor = new CurveEditor(this);   // 画面の下のカーブエディタ（初期状態では最小化）
    this.ui.setHost(isQtHost() ? 'qt' : 'browser');
    this.ui.syncSettings(this.settings);     // ツールバーの表示を初期設定（DEFAULTS）に合わせる
    try {
      this.initRenderer();
    } catch (err) {
      this.renderer = null;
      this.ui.setEmpty(false);
      this.ui.showError('WebGL を初期化できませんでした。\n'
        + 'GPU ドライバを更新するか、環境変数 QTWEBENGINE_CHROMIUM_FLAGS に --ignore-gpu-blocklist を指定して起動してください。\n\n'
        + String(err && err.message || err), { sticky: true });
    }
    this.bindEvents();
    connectBridge((b) => {
      this.bridge = b;
      attachPrefs(b);
      if (b.jsReady) b.jsReady();
      this.logGpu();
      // 保存した設定（再生キャッシュの上限）を読み戻す
      if (b.loadSetting) {
        b.loadSetting('playbackCacheMB', (v) => {
          const n = Number(v);
          if (v !== '' && v !== null && Number.isFinite(n) && n >= 0) this.setSetting('playbackCacheMB', n, { restoring: true });
        });
      }
      this.historyChanged(this.history);
      this.onWarningsChanged(this.ui.warnings || []);
    });
  }

  // ------------------------------------------------------------------ 初期化
  initRenderer() {
    const canvas = document.getElementById('canvas');
    this.canvas = canvas;
    // preserveDrawingBuffer は使わない（描画のたびに画面の写しを作るため、重いシーンで GPU の負担が増え、
    // Qt WebEngine の合成で一瞬乱れることがある）。画面の色を読むときは、描画と同じタスクの中で読む
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
    // GPU のリセットなどで WebGL のコンテキストが失われたら、ログに残す（画面が一瞬乱れる・消える原因を確かめるため）。
    // 既定の動作（ブラウザが作り直す）を止めないよう preventDefault は three.js に任せ、戻ったら描き直す
    this.contextLost = 0;
    canvas.addEventListener('webglcontextlost', () => {
      this.contextLost++;
      this.log('warn', `WebGL のコンテキストが失われました（${this.contextLost} 回目）。GPU の負荷が高すぎるか、ドライバがリセットされた可能性があります`);
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.log('info', 'WebGL のコンテキストが戻りました。描き直します');
      this.requestRender();
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x000000, 0);
    this.scene = new Scene();
    this.camera = new PerspectiveCamera(35, 1, 0.1, 10000);
    this.camera.position.set(28, 21, 28);
    this.scene.add(this.camera);
    this.scene.add(new HemisphereLight(0xe4ecf2, 0x3b3631, 1.7));
    const key = new DirectionalLight(0xffffff, 2.0);
    key.position.set(0.4, 0.8, 1);
    key.target.position.set(0, 0, -1);
    this.camera.add(key, key.target);
    this.keyLight = key;
    // シーンのカメラから見るときの視点（透視投影・平行投影）。投影はカメラの属性から毎回作る
    this.viewPersp = new PerspectiveCamera();
    this.viewOrtho = new OrthographicCamera();
    this.scene.add(this.viewPersp, this.viewOrtho);
    this.cameraIcons = new CameraIcons();

    this.grid = null;
    this.updateGrid(new Box3(new Vector3(-10, 0, -10), new Vector3(10, 10, 10)));

    // 視点の操作は Maya と同じ（Alt + 左: タンブル、Alt + 中: トラック、Alt + 右: ドリー、ホイール: ドリー）。
    // Alt なしの左ドラッグは矩形選択に使う（bindEvents）
    this.controls = new MayaControls(this.camera, canvas);
    this.controls.zoomSpeed = 1.2;
    this.controls.addEventListener('change', () => { this.beginCameraEdit(); this.requestRender(); });
    this.controls.addEventListener('start', () => this.prepareCameraEdit());   // カメラのビューの操作を始めた

    // 移動・回転・スケールのハンドル。ノードを直接ではなく、基準フレーム内の代理オブジェクトを動かし、
    // その変換をポーズの追加分として読む（pose.js 参照）
    this.poseFrame = new Object3D();
    this.poseFrame.name = '__poseFrame';
    this.poseFrame.matrixAutoUpdate = false;
    this.poseProxy = new Object3D();
    this.poseProxy.name = '__poseProxy';
    this.poseFrame.add(this.poseProxy);
    this.scene.add(this.poseFrame);
    this.gizmo = new TransformControls(this.camera, canvas);
    this.gizmo.setSpace('local');
    this.gizmo.setSize(DEFAULTS.gizmoSize);
    installGizmoLocks(this.gizmo);                        // ロックした軸のハンドルは灰色で、つかめない（Maya と同じ）
    this.gizmo.addEventListener('change', () => this.requestRender());
    this.gizmo.addEventListener('dragging-changed', (e) => {
      this.gizmoDragging = e.value;
      this.controls.enabled = !e.value && this.canNavigate();
      // 1 回のドラッグを 1 つの操作として記録する（複数選んでいれば、一緒に動かすノードもまとめて記録する）
      if (e.value) {
        this.gizmoGroup = this.gizmoGroupStart();
        this.beginPoseEdit(this.gizmoGroup ? [this.selected, ...this.gizmoGroup.others.map((o) => o.ni)] : [this.selected],
          { translate: '移動', rotate: '回転', scale: 'スケール' }[this.gizmo.mode] || '変更');
      } else { this.gizmoGroup = null; this.endPoseEdit(); this.syncGizmo(); }
    });
    this.gizmo.addEventListener('objectChange', () => this.onGizmoChange());
    this.scene.add(this.gizmo.getHelper());               // r169 から、ハンドルの表示はヘルパーとして加える

    this.overlay = new JointOverlay();
    this.overlay.setPixelSize((p) => this.pixelSizeAt(p));
    this.curves = new CurveOverlay();
    this.scene.add(this.overlay.group);

    const mg = new BufferGeometry();
    mg.setAttribute('position', new Float32BufferAttribute([0, 0, 0], 3));
    this.marker = new Points(mg, new PointsMaterial({
      color: 0xf2a93b, size: 10, sizeAttenuation: false, depthTest: false, transparent: true,
    }));
    this.marker.renderOrder = 20;
    this.marker.visible = false;
    this.marker.frustumCulled = false;
    this.scene.add(this.marker);

    this.raycaster = new Raycaster();
    this.raycaster.layers.enable(BATCHED_LAYER);          // まとめて描くメッシュの元のオブジェクトも選べるように
    this.batches = null;                                  // スキンのないメッシュを材質ごとにまとめて描く（meshBatches.js）
    this.skinBatches = null;                              // 同じ骨・同じ材質のスキン付きメッシュをまとめて描く（meshBatches.js）
    const vp = document.getElementById('viewport');
    new ResizeObserver(() => this.resize()).observe(vp);
    this.resize();
  }

  resize() {
    if (!this.renderer || this.captureSize) return;
    const vp = document.getElementById('viewport');
    const w = Math.max(1, vp.clientWidth), h = Math.max(1, vp.clientHeight);
    this.setCanvasSize(w, h, this.renderer.getPixelRatio());
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  /** 描く大きさを変える（同じなら何もしない。変えるたびに描画バッファが作り直されるので、大きさと画素比を 1 回で変える） */
  setCanvasSize(w, h, ratio) {
    const r = this.renderer, c = r.domElement;
    if (c.width === Math.floor(w * ratio) && c.height === Math.floor(h * ratio) && r.getPixelRatio() === ratio) {
      const s = r.getSize(new Vector2());
      if (s.x === w && s.y === h) return;
    }
    r.setDrawingBufferSize(w, h, ratio);
  }

  requestRender() {
    if (this.renderPending || !this.renderer) return;
    this.renderPending = true;
    requestAnimationFrame(() => {
      this.renderPending = false;
      if (this.gpuBusy()) { this.requestRender(); return; }   // GPU がまだ前のフレームを描いている: 次の機会に描く
      this.render();
      this.scheduleSettleRender();
    });
  }

  /**
   * GPU が前のフレームをまだ描き終えていないか（render の最後に置いた印 gpuFence で調べる）。描き終えるまで次を描かない。
   * Chromium では WebGL の命令とページの画面の合成が GPU への同じ流れに並ぶので、重いシーン（頂点の多いスキンなど。
   * 解像度によらない）で描画を次々に積むと合成の番が回らず、Qt WebEngine ではボタン・アイコン・タイムラインの帯などの
   * 絵が欠けて点滅する。描き終えない状態が GPU_WAIT_MAX_MS 続いたら、待たずに描く（印が来ないときに表示を止めない）。
   * WebGL 1・コンテキストが失われたときは調べない
   */
  gpuBusy() {
    const fence = this.gpuFence;
    if (!fence) return false;
    const gl = this.renderer.getContext();
    let busy = false;
    try {
      busy = !gl.isContextLost() && gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED
        && performance.now() - this.gpuFenceAt < GPU_WAIT_MAX_MS;
    } catch (err) {
      busy = false;
    }
    if (busy) { this.gpuWaits = (this.gpuWaits || 0) + 1; return true; }
    this.dropGpuFence();
    return false;
  }

  /** 描いた命令の最後に「描き終えた」印を置く（WebGL 2 だけ）。前の印は捨てる */
  markGpuFrame() {
    this.dropGpuFence();
    const gl = this.renderer.getContext();
    if (typeof gl.fenceSync !== 'function' || gl.isContextLost()) return;
    try {
      this.gpuFence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      this.gpuFenceAt = performance.now();
      gl.flush();                                       // 印までの命令を GPU に送る（送らないと印がいつまでも来ない）
    } catch (err) {
      this.gpuFence = null;
    }
  }

  dropGpuFence() {
    const fence = this.gpuFence;
    this.gpuFence = null;
    if (!fence) return;
    const gl = this.renderer.getContext();
    try { if (!gl.isContextLost()) gl.deleteSync(fence); } catch (err) { /* 失われたコンテキストの印は捨てるだけ */ }
  }

  /**
   * 再生していないとき、描いてから少しあとに 1 回だけ描き直す（そのあいだに描いていれば待ち直す）。
   * Qt WebEngine では、重いシーンで GPU が詰まっているときに作った画面の合成で、ページの一部（ボタン・アイコン・
   * タイムラインの帯など）の絵が欠けることがある。次の画面で直るが、フレームを 1 つずつ進めたあとなどは、マウスを
   * 動かすまで次の画面が作られず、欠けたまま残る。GPU が落ち着いてから描き直して、欠けた画面を置き換える
   */
  scheduleSettleRender() {
    clearTimeout(this.settleTimer);
    if (this.playing || this.seqPlaying) return;          // 再生中は次々に描くので要らない
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      if (this.renderPending || !this.renderer) return;   // ほかの描画が控えている（そのあとで待ち直す）
      requestAnimationFrame(() => {
        if (this.renderPending) return;
        if (this.gpuBusy()) { this.scheduleSettleRender(); return; }   // GPU が描き終えるのを待ち直す（描画は増やさない）
        this.render();
      });
    }, SETTLE_RENDER_MS);
  }

  render() {
    if (!this.renderer) return;
    if (this.viewCamera >= 0) this.syncViewCamera();
    // 画面上で一定の大きさのコントローラーは、視点に合わせて大きさを決め直す
    if (this.built && this.settings.controls && this.settings.controlSizeMode === 'screen') this.overlay.updateControls();
    // three.js は描画のたびにシーンの行列を計算し直し、シーン（matrixAutoUpdate）からすべての子を強制的に計算する。
    // 描画の前に自分で計算し、描画の中では計算し直さない（まとめて描くメッシュに、元のメッシュのワールド行列を写すため）。
    //   * 直前に afterPoseChange でノードの行列を計算したとき（fresh）は、ノードの木（built.root）はたどらない（数万個を
    //     たどるだけで数 ms かかる）。非表示のあいだ後回しにした葉のうち、表示になったものだけ計算する（flushLeaves）。
    //     ほかの子（オーバーレイ・ハンドル・カメラなど）は、それぞれの matrixAutoUpdate で計算する
    //   * それ以外のときは、これまでどおりシーン全体を強制的に計算する
    const fresh = this.worldFresh;
    this.worldFresh = false;
    const recording = this.profiler.recording;
    const t0 = recording ? performance.now() : 0;
    nextCullFrame();                        // スキン付きメッシュの視錐台カリングで、骨ごとの値を計算し直す
    try {
      const root = this.built ? this.built.root : null;
      if (fresh && root && root.parent === this.scene) {
        for (const c of this.scene.children) if (c !== root) c.updateMatrixWorld();
        flushLeaves();
      } else this.scene.updateMatrixWorld();
      const ta = recording ? performance.now() : 0;
      // まとめて描くメッシュに、元のメッシュの表示・ワールド行列・材質を写す
      if (this.batches) this.batches.sync();
      const tb = recording ? performance.now() : 0;
      if (this.skinBatches) this.skinBatches.sync();
      this.curves.sync();
      if (this.api) this.api.marks.sync();                   // 外部からの操作で付けた印
      this.scene.matrixWorldAutoUpdate = false;
      if (recording) {
        const t1 = performance.now();
        this.renderer.render(this.scene, this.activeCamera());
        this.profiler.addRender(performance.now() - t1, this.renderer.info.render, t1 - t0, { check: ta - t0, batch: tb - ta, skin: t1 - tb });
      } else this.renderer.render(this.scene, this.activeCamera());
    } finally {
      this.scene.matrixWorldAutoUpdate = true;
    }
    this.markGpuFrame();
  }

  /** 描画・ピックに使うカメラ（シーンのカメラから見ているときはその視点） */
  activeCamera() {
    if (this.viewCamera < 0) return this.camera;
    const cam = this.cameras[this.viewCamera];
    return cam && cam.orthographic ? this.viewOrtho : this.viewPersp;
  }

  bindEvents() {
    if (this.canvas) {
      // Alt を押して始めた操作は視点の操作（MayaControls）。ハンドルの上でも視点を動かす（Maya と同じ）ため、
      // キャンバスより先（親の要素の捕捉段階）でハンドルを止めておき、離したら戻す
      const vp = this.canvas.parentElement || this.canvas;
      vp.addEventListener('pointerdown', (e) => {
        if (e.altKey && this.gizmo && !this.gizmoDragging) this.gizmo.enabled = false;
      }, true);
      const restoreGizmo = () => { if (this.gizmo && !this.gizmo.enabled && !this.controls.dragging) this.gizmo.enabled = true; };
      window.addEventListener('pointerup', restoreGizmo);
      this.controls.addEventListener('end', restoreGizmo);

      // Alt なしの左ボタン: クリックで選択、ドラッグで矩形選択（Shift: 切り替え、Ctrl: 外す、Ctrl+Shift: 加える）
      let down = null;
      this.canvas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || e.altKey || this.controls.dragging) { down = null; return; }
        // ハンドルの上で押したときは選択（ピック）しない
        const onGizmo = !!(this.gizmo && this.gizmo.object && this.gizmo.enabled
          && (this.gizmo.axis !== null || this.gizmo.lockedAxis !== null));
        // ロックした軸（灰色）のハンドル: 動かさず、選択も変えない（後ろのものを選んだり、選択を解除したりしない）
        if (onGizmo && this.gizmo.axis === null) this.showLockedHandleMessage(this.gizmo.lockedAxis);
        down = { x: e.clientX, y: e.clientY, id: e.pointerId, onGizmo, marquee: false };
        if (!onGizmo) { try { this.canvas.setPointerCapture(e.pointerId); } catch { /* 合成イベントなど */ } }
      });
      this.canvas.addEventListener('pointermove', (e) => {
        if (!down || down.onGizmo || e.pointerId !== down.id || this.gizmoDragging) return;
        if (!(e.buttons & 1)) { down = null; this.ui.setMarquee(null); return; }
        if (!down.marquee && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) return;
        down.marquee = true;
        this.ui.setMarquee(this.canvasRect(down.x, down.y, e.clientX, e.clientY));
      });
      const finish = (e) => {
        const d = down;
        down = null;
        if (!d || e.pointerId !== d.id) return;
        this.ui.setMarquee(null);
        if (d.onGizmo || this.gizmoDragging || e.type !== 'pointerup') return;
        if (d.marquee) this.marqueeSelect(this.canvasRect(d.x, d.y, e.clientX, e.clientY), selectionModeOf(e));
        else this.pick(e, selectionModeOf(e));
      };
      this.canvas.addEventListener('pointerup', finish);
      this.canvas.addEventListener('pointercancel', finish);
      this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    window.addEventListener('keydown', (e) => {
      if (document.querySelector('dialog[open]')) return;      // 操作方法・警告などを開いている間は、ビューアのキー操作をしない
      // 文字を入力する欄では、文字入力・取り消し（ブラウザ標準）を優先する。スライダー・チェックボックスなどは
      // 押したあともフォーカスが残るので、その欄自身の操作（スライダーの矢印キーなど）以外はビューアのキー操作にする
      if (isTextEntry(e.target, e.key)) return;
      if (this.curveEditor.handleKey(e)) return;          // カーブエディタの上では A・F をそちらで使う
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        if (k === 'h' && !e.shiftKey) this.setNodesVisible(this.selection, false);   // Maya と同じ: Ctrl+H = 隠す
        else if (k === 'z' && !e.shiftKey) this.undo();
        else if (k === 'y' || (k === 'z' && e.shiftKey)) this.redo();
        else return;
        e.preventDefault();
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && this.hasTimeline) {
        // Maya と同じ: Alt+V = 再生／停止、Alt+, / Alt+. = 前／次のフレーム（記号はキーの位置で判定）
        if (e.code === 'KeyV') this.togglePlay();
        else if (e.code === 'Comma') this.stepFrame(-1);
        else if (e.code === 'Period') this.stepFrame(1);
        else return;
        e.preventDefault();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (k === 'f1' && !isQtHost()) { this.showHelp(); e.preventDefault(); return; }   // Qt 版は［ヘルプ］のショートカット
      if (this.hasTimeline && (k === ',' || k === '.' || k === 'home' || k === 'end')) {
        if (k === ',') this.stepKey(-1);            // Maya と同じ: , / . = 前／次のキー
        else if (k === '.') this.stepKey(1);
        else this.goToEdge(k === 'home' ? -1 : 1);
        e.preventDefault();
        return;
      }
      if (k === 'h') {                                  // Maya と同じ: H = 切り替え、Shift+H = 表示
        if (e.shiftKey) this.setNodesVisible(this.selection, true);
        else this.toggleNodesVisible(this.selection);
        e.preventDefault();
        return;
      }
      if (k === 'z') {                                  // Maya と同じ: z = 元に戻す、Shift+Z = やり直す
        if (e.shiftKey) this.redo(); else this.undo();
        e.preventDefault();
        return;
      }
      if (!e.shiftKey && this.ui.treeKey(e)) { e.preventDefault(); return; }   // マウスが階層の上: アウトライナーの操作
      const set = (key, v) => { this.setSetting(key, v); this.ui.syncSettings(this.settings); };
      if (k === 'f') this.frameSelection();
      else if (k === 'a') this.frameAll();
      else if (k === 'escape') this.clearSelection({ notify: true });
      else if (k === '4') set('shading', 'none');
      else if (k === '5') { set('shading', 'smooth'); set('textures', false); }   // Maya と同じ: 5 = テクスチャなし
      else if (k === '6') { set('shading', 'smooth'); set('textures', true); }    //               6 = テクスチャあり
      else if (k === 'j') set('joints', !this.settings.joints);
      else if (k === 'l') set('controls', !this.settings.controls);
      else if (k === 'b') this.togglePoseSource();
      else if (k === 'f8') set('pickMode', this.settings.pickMode === 'vertex' ? 'object' : 'vertex');   // Maya と同じ: F8
      else if (k === 'c') {
        if (!this.cameras.length) this.ui.setMessage('このシーンにはカメラがありません');
        else this.setCamera(e.shiftKey ? -1 : this.nextCamera());
      }
      else if (k === 'q') set('tool', 'select');
      else if (k === 'w') set('tool', 'translate');
      else if (k === 'e') set('tool', 'rotate');
      else if (k === 'r') set('tool', 'scale');
      else if (k === '+' || k === '=' || k === ';') set('gizmoSize', Math.min(4, this.settings.gizmoSize * 1.25));
      else if (k === '-') set('gizmoSize', Math.max(0.25, this.settings.gizmoSize / 1.25));
      else return;
      e.preventDefault();
    });
    // ブラウザで開いたときの JSON ドロップ（Qt 版はウィンドウ側で .ma を受け取る）
    if (!isQtHost()) {
      document.addEventListener('dragover', (e) => {
        e.preventDefault();
        document.body.classList.add('drag-over');
        this.takePanel.dragOver(e.clientX, e.clientY);      // テイクの一覧の上なら、一覧の枠を強調する
      });
      document.addEventListener('dragleave', (e) => {
        if (e.relatedTarget) return;
        document.body.classList.remove('drag-over');
        this.takePanel.dragOver(-1, -1);
      });
      document.addEventListener('drop', (e) => {
        e.preventDefault();
        document.body.classList.remove('drag-over');
        const at = this.takePanel.dropIndex(e.clientX, e.clientY);     // テイクの一覧の中なら、入れる位置（外は -1）
        this.takePanel.dragOver(-1, -1);
        const files = [...(e.dataTransfer.files || [])];
        if (files.length) this.dropFiles(files, at);
      });
    }
    window.addEventListener('error', (e) => this.ui.setMessage('エラー: ' + e.message, 8000));
  }

  log(level, text) {
    if (this.bridge && this.bridge.log) this.bridge.log(level, String(text));
  }

  /** 使っている GPU・WebGL の設定をログに出す（描画の乱れなど、環境による問題を調べるため） */
  logGpu() {
    if (!this.renderer) return;
    try {
      const gl = this.renderer.getContext();
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const name = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      const vendor = ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
      const attr = gl.getContextAttributes() || {};
      this.log('info', `GPU: ${vendor} / ${name}（${gl.getParameter(gl.VERSION)}、MSAA ${attr.antialias ? 'あり' : 'なし'}`
        + `、画素比 ${this.renderer.getPixelRatio()}、最大テクスチャ ${gl.getParameter(gl.MAX_TEXTURE_SIZE)}）`);
    } catch (err) {
      this.log('warn', `GPU の情報を読めませんでした: ${err && err.message || err}`);
    }
  }

  /** 読み込みの段階がビューアで終わったことを Qt に知らせる（ログの「読み込みの経過」用） */
  loadEvent(name, detail = '') {
    if (this.bridge && this.bridge.loadEvent) this.bridge.loadEvent(name, String(detail));
  }

  // ------------------------------------------------------------------ 読み込み
  /**
   * 新しいシーンを読み込み始める。前のシーンの再生・シーケンスの再生・再生キャッシュの作成を止める（読み込みの
   * 処理と CPU を取り合わないように。どのみち新しいシーンで捨てる）。戻り値は読み込みの番号（あとで古い読み込みか確かめる）
   */
  beginLoad(number = 0) {
    this.loadSeq++;
    this.loadNumber = number;                            // Qt 版の読み込みの番号（loadResult で返す）
    this.loadBusy = true;
    this.pause();
    this.pauseSequence();
    this.stopBake();
    return this.loadSeq;
  }

  /**
   * 読み込みの結果を Qt に知らせる（描画を待たない。最小化していても届く）。name: built（組み立てた）・failed（組み立てられ
   * なかった。message・kept: 前のシーンが残っているか）・animated（アニメーションの準備が終わった。ok）
   */
  loadResult(name, data = {}) { this.loadEvent(name, JSON.stringify({ id: this.loadNumber || 0, ...data })); }

  loadFailed(err) { this.loadResult('failed', { message: String(err && err.message || err), kept: !!this.built }); }

  /** 読み込みが失敗した・中止された（前のシーンが残る）: 止めていた再生キャッシュの作成を続ける */
  endLoad() {
    if (!this.loadBusy) return;
    this.loadBusy = false;
    if (this.built) this.scheduleBake();
  }

  /** 番号 seq の読み込みが、あとから始めた読み込みで置き換わったか */
  staleLoad(seq) { return seq !== this.loadSeq; }

  /**
   * 落としたファイルを開く。テイクの一覧の中（at >= 0。入れる位置）ならテイクとして足し（.msva・.msv・共通 JSON）、
   * 外ならいままでどおりシーンを開く。.msva はどこに落としてもテイクとして足す
   */
  dropFiles(files, at = -1) {
    const takes = files.filter((f) => TAKES_EXT.test(f.name));
    if (at < 0 && takes.length === files.length) return this.loadTakeFiles(takes, -1, true);
    if (at < 0) return this.loadFile(files.find((f) => !TAKES_EXT.test(f.name)));
    return this.loadTakeFiles(files, at, true);
  }

  /**
   * ファイルからテイクを読み込んで、一覧の at の位置に足す（-1 は末尾）。ファイル名の順に足す。
   * drop: ドロップで足す（いまのシーンに当たらないテイクは足さない）
   */
  async loadTakeFiles(files, at = -1, drop = false) {
    if (!this.built) { this.ui.setMessage('先にシーンを開いてください（テイクはシーンに当てて使います）', 6000); return 0; }
    // まずファイルごとに読み込み中の行を足し（ファイル名の順）、1 つずつ読んで、読み終えたものからテイクに置き換える
    const sorted = [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const seq = (this.takeLoadSeq = (this.takeLoadSeq || 0) + 1);
    const items = sorted.map((f, k) => ({ id: `b${seq}-${k}`, name: f.name, file: f, key: browserFileKey(f) }));
    const ok = new Set(this.beginTakeLoads(items, at));
    let added = 0;
    for (const it of items) {
      if (!ok.has(it.id) || this.pendingIndex(it.id) < 0) continue;   // 足さなかった（同じファイル）・読み込み中に消した
      if (/\.(ma|mb)$/i.test(it.name)) {
        this.failTakeLoad(it.id, 'ブラウザでは .ma・.mb から取り出せません（.msva・.msv・共通 JSON を使ってください）');
        continue;
      }
      try {
        this.takeLoadProgress(it.id, 0.1, 'ファイルを読み込み中');
        const buf = await it.file.arrayBuffer();
        this.takeLoadProgress(it.id, 0.5, 'テイクを取り出し中');
        await new Promise((r) => setTimeout(r, 0));       // 進み具合を描いてから取り出す
        const list = await this.readTakes(it.name, buf);
        this.takeLoadProgress(it.id, 0.9, 'テイクを当てる先を調べ中');
        added += this.endTakeLoad(it.id, list, drop);
      } catch (err) {
        this.failTakeLoad(it.id, `読めませんでした: ${err && err.message || err}`);
      }
    }
    return added;
  }

  /** ファイルの中身（.msva・.msv・共通 JSON）→ テイクの一覧（.msv・共通 JSON はアニメーションから取り出す） */
  async readTakes(name, buffer) {
    if (TAKES_EXT.test(name)) return openTakes(buffer);
    if (isZip(buffer)) {
      const { scene } = await openPackage(buffer);
      return this.extractTakes(scene, name);
    }
    return this.extractTakes(JSON.parse(new TextDecoder().decode(buffer)), name);
  }

  /** 読み込んだシーン（共通 JSON・.msv）から、名前空間ごとのテイクを取り出す（.msv に入っているテイクも含める） */
  extractTakes(scene, fileName = '') { return extractTakes(scene, fileName); }

  loadFile(file) {
    if (!file) return;
    if (TAKES_EXT.test(file.name)) { this.loadTakeFiles([file], -1, false); return; }
    if (/\.(ma|mb)$/i.test(file.name)) {
      this.ui.showError(`${file.name} はブラウザでは直接読めません。\n`
        + 'パッケージ（.msv）・共通 JSON を開いてください。');
      return;
    }
    const seq = this.beginLoad();
    this.pendingSceneKey = browserFileKey(file);           // いま開いているシーンのファイル（テイクとして足さない）
    this.ui.showLoading(`${file.name} を読み込み中`);
    file.arrayBuffer().then((buf) => {
      if (this.staleLoad(seq)) return false;                // 読み込み中に別のファイルを開いた: 続きは捨てる
      return this.loadBuffer(file.name, buf, { sourceUrl: null, seq });
    }).catch((err) => {
      if (this.staleLoad(seq)) return;
      this.endLoad();
      this.ui.hideLoading();
      this.ui.showError(`${file.name} を読めませんでした。\n${err.message}`);
    });
  }

  /**
   * 読み込んだデータ（.msv か共通 JSON）を開く。中身で判定する（.msv は zip）。
   * opts.sourceUrl: URL から読んだときの URL（［URL をコピー］で file= に入れる）
   * opts.seq: 読み込みの番号（beginLoad。省略時はここで始める）。あとから別の読み込みを始めたら、続きは捨てる
   */
  loadBuffer(name, buffer, opts = {}) {
    const seq = opts.seq ?? this.beginLoad();
    const fail = (what, err) => {
      if (this.staleLoad(seq)) return false;
      this.endLoad();
      this.ui.hideLoading();
      this.ui.showError(`${name} を${what}として読めませんでした。\n${err.message || err}`);
      return false;
    };
    // 組み立てる直前に、同梱のテクスチャ（.msv）と URL をそのシーンの分だけ渡す（続けて開いたとき、別のファイルの
    // パッケージを持っていかないように）
    const open = (scene, pkg) => {
      if (this.staleLoad(seq)) return;
      this.pendingPackage = pkg;
      this.pendingSourceUrl = opts.sourceUrl || null;
      this.loadScene(scene);
    };
    this.ui.showLoading(`${name} を読み込み中`);
    if (isZip(buffer)) {
      // パッケージ（.msv）: zip をメモリの上で展開する。テクスチャは表示に必要になったときに展開する
      return openPackage(buffer).then(({ scene, pkg }) => {
        if (this.staleLoad(seq)) return false;
        if (scene.source && !scene.source.name) scene.source.name = name;
        setTimeout(() => open(scene, pkg), 0);
        return true;
      }).catch((err) => fail('パッケージ（.msv）', err));
    }
    try {
      const data = JSON.parse(new TextDecoder().decode(buffer));
      if (data.source && !data.source.name) data.source.name = name;
      setTimeout(() => open(data, null), 0);
      return Promise.resolve(true);
    } catch (err) {
      return Promise.resolve(fail(PACKAGE_EXT.test(name) ? 'パッケージ（.msv）' : 'パッケージ（.msv）・共通 JSON', err));
    }
  }

  /**
   * URL のファイル（.msv・共通 JSON）を開く。読めなければ理由を出す（CORS・見つからない・ログインが必要など）。
   * ログインが必要な場所（Teams・SharePoint など）や、この PC 上のファイル（file://）は、ブラウザの制限で読めない
   */
  async loadUrl(text) {
    const seq = this.beginLoad();
    // 思わぬ失敗でも黙って止まらず、理由を出す（押しても何も起きないように見えないように）
    try {
      return await this.loadUrlInner(text, seq);
    } catch (err) {
      if (this.staleLoad(seq)) return false;
      this.endLoad();
      this.ui.hideLoading();
      this.ui.showError(`読み込めませんでした。\n${(err && err.message) || err}`);
      this.log('error', err && err.stack || err);
      return false;
    }
  }

  async loadUrlInner(text, seq) {
    let url;
    try {
      url = new URL(String(text).trim(), location.href);
    } catch (err) {
      this.endLoad();
      this.ui.showError(`URL として読めません: ${text}`);
      return false;
    }
    let name = url.pathname.split('/').pop() || url.host || url.href;
    try { name = decodeURIComponent(name); } catch (err) { /* % の並びが崩れた名前はそのまま */ }
    const fail = (info) => {
      if (this.staleLoad(seq)) return false;
      this.endLoad();
      this.ui.hideLoading();
      this.ui.showError(fetchFailureMessage({ url: url.href, page: location.href, ...info }));
      return false;
    };
    if (location.protocol === 'https:' && url.protocol === 'http:') return fail({});
    this.ui.setEmpty(false);
    this.ui.showLoading(`${name} をダウンロード中`);
    let res;
    try {
      res = await fetch(url.href, { credentials: 'omit' });
    } catch (err) {
      return fail({ error: err });
    }
    if (!res.ok) return fail({ status: res.status });
    const type = res.headers.get('content-type') || '';
    const buffer = await res.arrayBuffer().catch((err) => null);
    if (!buffer) return fail({ error: new Error('ダウンロードが途中で止まりました') });
    if (/text\/html/i.test(type) && !isZip(buffer)) return fail({ contentType: type });
    if (this.staleLoad(seq)) return false;                  // ダウンロード中に別のファイルを開いた
    return this.loadBuffer(name, buffer, { sourceUrl: url.href, seq });
  }

  /** 表示の設定の既定値（クエリ・URL のコピーで使う項目と型） */
  viewDefaults() {
    return Object.fromEntries(VIEW_SETTING_KEYS.map((k) => [k, JSON.parse(JSON.stringify(DEFAULTS[k]))]));
  }

  /**
   * ブラウザで開いたとき: HTML に埋め込んだシーン（build-html --embed）か、クエリの file= を開く。
   * クエリのフレーム・カメラ・表示の設定は、最初に開いたシーンに入れる（.msv に保存した表示の状態より優先）
   */
  startFromPage() {
    if (isQtHost() || typeof location === 'undefined') return;
    const q = parseShareQuery(location.search, this.viewDefaults());
    this.queryView = q.view;
    if (q.invalid.length) this.ui.setMessage(`URL の指定を読めなかったため、使いません: ${q.invalid.join('・')}`, 8000);
    const embedded = document.getElementById('embedded-package');
    if (embedded && embedded.textContent.trim()) {
      const name = embedded.dataset.name || 'scene.msv';
      this.embedded = true;
      this.ui.setEmpty(false);
      this.ui.showLoading(`${name} を読み込み中`);
      // 少し待って、読み込み中の表示を先に描く
      setTimeout(() => {
        try {
          const bytes = base64ToBytes(embedded.textContent.trim());
          this.loadBuffer(name, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), { sourceUrl: null });
        } catch (err) {
          this.ui.hideLoading();
          this.ui.showError(`埋め込まれたシーンを読めませんでした。\n${err.message}`);
        }
      }, 30);
      return;
    }
    if (q.file) this.loadUrl(q.file);
  }

  /** ［URL をコピー］: いまのカメラ・フレーム・表示の設定をクエリに入れた URL */
  shareUrl() {
    const base = location.href.split(/[?#]/)[0];
    const state = this.viewState();
    const baseline = this.viewDefaults();
    const saved = this.data && this.data.savedView && this.data.savedView.settings;
    if (saved) for (const k of Object.keys(baseline)) if (k in saved) baseline[k] = saved[k];
    const query = buildShareQuery(state, baseline, { file: this.sourceUrl || null });
    return query ? `${base}?${query}` : base;
  }

  async copyShareUrl() {
    const url = this.shareUrl();
    let ok = false;
    try {
      await navigator.clipboard.writeText(url);
      ok = true;
    } catch (err) {
      // クリップボードの API が使えないとき（古いブラウザ・権限）
      const ta = document.createElement('textarea');
      ta.value = url;
      document.body.appendChild(ta);
      ta.select();
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      ta.remove();
    }
    const notes = [];
    if (this.data && !this.sourceUrl && !this.embedded) notes.push('ファイルは URL に入りません（この PC から開いたため。相手にもファイルを渡してください）');
    if (location.protocol === 'file:') notes.push('この PC 上の HTML を指す URL です（相手には、? 以降を自分の HTML の URL に付けて開いてもらう）');
    if (ok) this.ui.setMessage(`URL をコピーしました${notes.length ? '。' + notes.join('。') : ''}`, 10000);
    else this.showCopyDialog(url);
    return url;
  }

  /** クリップボードを使えないとき: URL を選択した状態で見せる（window.prompt はプレビューの枠などで禁止されていることがある） */
  showCopyDialog(url) {
    const dlg = document.getElementById('copy-dialog');
    const input = document.getElementById('copy-input');
    if (!dlg || !input) return;
    input.value = url;
    dlg.showModal();
    input.focus();
    input.select();
  }

  /** 操作方法（ブラウザのみ。Qt 版は別ウィンドウ） */
  showHelp() {
    if (!this.help) this.help = new HelpDialog(__HELP_SECTIONS__);
    this.help.open();
  }

  /** ［URL から開く］のダイアログ */
  bindShareUi() {
    const dlg = document.getElementById('url-dialog');
    const input = document.getElementById('url-input');
    const open = document.getElementById('btn-open-url');
    const copy = document.getElementById('btn-copy-url');
    const help = document.getElementById('btn-help');
    if (help) {
      help.addEventListener('click', () => {
        if (this.ui.closeMenus) this.ui.closeMenus();
        this.showHelp();
      });
    }
    const profiler = document.getElementById('btn-profiler');
    if (profiler) {
      profiler.addEventListener('click', () => {
        if (this.ui.closeMenus) this.ui.closeMenus();
        this.showProfiler();
      });
    }
    if (!dlg || !open || !copy) return;
    open.addEventListener('click', () => {
      if (this.ui.closeMenus) this.ui.closeMenus();
      input.value = this.sourceUrl || '';
      dlg.showModal();
      input.focus();
      input.select();
    });
    document.getElementById('url-dialog-close').addEventListener('click', () => dlg.close());
    // フォームの送信は使わない（送信が禁止された枠の中でも動くように）。ボタンと Enter キーで開く
    const submit = () => {
      const text = input.value.trim();
      if (!text) { input.focus(); return; }
      dlg.close();
      this.loadUrl(text);
    };
    document.getElementById('url-open').addEventListener('click', submit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); }
    });
    const copyDlg = document.getElementById('copy-dialog');
    if (copyDlg) document.getElementById('copy-dialog-close').addEventListener('click', () => copyDlg.close());
    copy.addEventListener('click', () => {
      if (this.ui.closeMenus) this.ui.closeMenus();
      this.copyShareUrl();
    });
  }

  loadScene(data) {
    this.sceneLoading = false;
    this.loadBusy = false;                 // 組み立てる（このあと新しいシーンで再生キャッシュを作る）
    // ブラウザで開いた .msv（同梱のテクスチャを読む）。Qt から届いたシーンは Python から受け取る
    this.package = this.pendingPackage || null;
    this.pendingPackage = null;
    this.sourceUrl = this.pendingSourceUrl || null;     // URL から開いたときの URL（［URL をコピー］で使う）
    this.pendingSourceUrl = null;
    const identity = sceneIdentity(data, { url: this.sourceUrl, fileName: this.pendingSceneKey && this.pendingSceneKey.replace(/^file:|\|[^|]*\|[^|]*$/g, '') });
    this.sceneFileKey = this.pendingSceneKey || null;  // ブラウザで開いたファイルの印（Qt 版は Python が見分ける）
    this.pendingSceneKey = null;
    if (!this.renderer) { this.loadFailed('WebGL を使えないため、シーンを表示できません'); return false; }
    const t0 = performance.now();
    this.pause();
    try {
      validateScene(data);
      const reopen = this.captureReopen(data, identity);     // 同じシーンの開き直しなら、見ていた状態を引き継ぐ
      this.clearScene();
      this.sceneIdentity = identity;
      const tb = performance.now();
      const built = buildScene(data);    // ウェイトは常に正規化する
      const buildMs = performance.now() - tb;
      this.scene.add(built.root);
      this.batches = new MeshBatches(built);         // スキンのないメッシュを材質ごとにまとめて描く（ドローコールを減らす）
      this.scene.add(this.batches.group);
      this.updateBatching();
      this.data = data;
      this.built = built;
      // 画面の準備の内訳（ログに出す）
      const marks = [];
      let tm0 = performance.now();
      const mark = (label) => { const t = performance.now(); marks.push([label, t - tm0]); tm0 = t; };
      this.pose = new PoseState(built, data);
      this.worldNeedsFull = true;            // 読み込んだばかり: 次はシーン全体の行列を計算する
      this.touchedRoots = null;
      this.worldList = null;
      this.edit = null;
      this.history.clear();
      this.poseSourceChosen = false;
      applyPoseSource(built, this.settings.poseSource);
      this.pose.reapplyAll();
      built.root.updateMatrixWorld(true);
      // 同じ骨・同じ材質のスキン付きメッシュをまとめて描く（ワールド行列を計算したあと。meshBatches.js）
      this.skinBatches = new SkinBatches(built);
      this.scene.add(this.skinBatches.group);
      this.updateBatching();
      this.curves.build(built, data.curves, this.scene);
      this.initVisibility();
      mark('姿勢');
      const bounds = computeBounds(built, true);
      this.sceneRadius = Math.max(bounds.getSize(_v).length() / 2, 1e-3);
      mark('範囲');
      this.overlay.build(built, data.nodes, this.sceneRadius);
      this.cameras = data.cameras || [];
      this.cameraIcons.build(built, this.cameras, Math.max(this.sceneRadius * 0.3, 1), this.data.nodes);
      this.ui.setCameras(this.cameras);
      this.updateGrid(bounds);
      mark('ジョイント');
      this.ui.populate(data, built);
      this.updateVisibility();
      mark('一覧');
      this.applyAll();
      mark('表示設定');

      const warnings = (data.warnings || []).slice();
      for (const e of built.meshes) {
        if (!e.skin) continue;
        const s = e.skin.stats;
        if (s.overMax) warnings.push(`${e.name}: 9 つ以上のインフルエンスを持つ頂点が ${num(s.overMax)} 個あります（変形表示は上位 8 つ）。`);
        if (s.unnormalized) warnings.push(`${e.name}: ウェイトの合計が 1 でない頂点が ${num(s.unnormalized)} 個あります（変形時に合計で割って表示しています）。`);
        if (s.zero) {
          const how = e.data.skin.weightDistribution === 1 ? '近傍' : '距離';
          warnings.push(`${e.name}: ウェイトの合計が 0 の頂点が ${num(s.zero)} 個あります。${e.data.skin.cluster} の「ウェイトの分配」（${how}）に合わせて割り当てて表示しています。`);
        }
      }
      this.ui.setWarnings(warnings);
      const src = data.source || {};
      const name = src.name || (src.path ? String(src.path).split(/[\\/]/).pop() : '') || (src.kind === 'maya' ? 'Maya シーン' : '');
      this.sceneName = name;
      this.updateTitle();
      this.ui.setFile(name || '（名前なし）');
      const tris = built.meshes.reduce((s, e) => s + e.triCount, 0);
      const verts = built.meshes.reduce((s, e) => s + e.vertexCount, 0);
      const nCurves = this.curves.items.filter(Boolean).length;
      const stats = `メッシュ ${num(built.meshes.length)} ・ 頂点 ${num(verts)} ・ 三角形 ${num(tris)} ・ ジョイント ${num(built.jointIndices.length)}`
        + (nCurves ? ` ・ カーブ ${num(nCurves)}` : '') + (this.cameras.length ? ` ・ カメラ ${num(this.cameras.length)}` : '');
      this.ui.setStats(stats);
      this.log('info', `シーン: ${stats}`);
      this.ui.setEmpty(false);
      this.ui.hideError();
      this.ui.hideLoading();
      this.ui.showNodeInfo(null);
      this.ui.showVertexInfo(null);
      this.ui.showPoseFor(-1);
      // 開き直しで、自動でオンにしたものがなければ（自分でオフにしたなど）、そのままにする
      if (!data.savedView && !this.queryView && (!reopen || reopen.auto)) this.showRigWithoutMeshes();
      this.frameAll(true);
      // 保存したときに Maya のビューで見ていたカメラから表示する（persp などの起動時のカメラなら自由視点）
      const vc = data.viewCamera ?? -1;
      if (vc >= 0 && vc < this.cameras.length) this.setCamera(vc, { quiet: true });
      this.sequence = data.sequencer && (data.sequencer.shots || []).length ? data.sequencer : null;
      this.seqFrame = this.sequence ? this.sequence.start : 0;
      this.seqFollow = false;
      this.seqPanel.build(this.sequence, this.cameras);
      this.updateSequencePanel();
      this.fpsMeter = null;
      this.updateHud();
      this.maps.reset(data);
      this.requestMaps();
      mark('マテリアル');
      this.ui.setMessage(`読み込みました（${Math.round(performance.now() - t0)} ms）`
        + (this.viewCamera >= 0 ? `。Maya のビューと同じく、カメラ ${this.cameras[this.viewCamera].name} から表示しています（Shift+C で自由視点）` : ''), 6000);
      // 読み込みの内訳（ビューア側）。最初の描画が終わったところまでを測る
      const tm = this.timing || {};
      const setupStart = tb + buildMs;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const ms = (x) => `${(x / 1000).toFixed(2)} 秒`;
        mark('最初の描画');                    // アニメーション・表示の状態の準備のあと、描き終わるまで待った時間
        this.lastTiming = { transfer: tm.transfer || 0, parse: tm.parse || 0, build: buildMs, setup: performance.now() - setupStart,
          setupParts: Object.fromEntries(marks) };
        this.log('info', `読み込みの内訳（ビューア）: 受け渡し ${ms(this.lastTiming.transfer)}・JSON の解釈 ${ms(this.lastTiming.parse)}`
          + `・シーンの組み立て ${ms(buildMs)}・画面の準備と最初の描画 ${ms(this.lastTiming.setup)}`
          + `（${marks.map(([k, v]) => `${k} ${ms(v)}`).join('・')}）`
          + (animParts ? `。アニメーションの準備の内訳: ${animParts.map(([k, v]) => `${k} ${ms(v)}`).join('・')}` : ''));
        this.timing = null;
        this.loadEvent('scene');
      }));
      // アニメーション（JSON に含まれているもの、またはシーンの組み立て前に届いたもの）
      const anim = this.pendingAnimation || data.animation;
      this.pendingAnimation = null;
      if (anim) this.setAnimation(anim);
      const animParts = anim ? this.animParts : null;
      if (anim) mark('アニメーション');
      // .msv に入れたテイク（一覧に足すだけ。選んでいたものは表示の状態で戻す）
      if (data.savedTakes && data.savedTakes.length) this.addTakes(data.savedTakes, { quiet: true });
      this.takePanel.render();
      // .msv に保存した表示の状態（カメラ・表示設定・非表示・フレーム・ポーズ）
      if (data.savedView) {
        try {
          // 開き直しでは、表示・テイクは引き継ぐほうを使う（ポーズなど、引き継がないものだけを入れる）
          const skipped = this.applyViewState(reopen ? { ...data.savedView, visibility: null, takes: null } : data.savedView);
          this.ui.setMessage('保存された表示の状態で開きました（A で全体を表示）'
            + (skipped ? `。シーンにないノード ${skipped} 個は飛ばしました` : ''), 6000);
        } catch (err) {
          this.log('warn', '保存された表示の状態を反映できませんでした: ' + (err && err.message || err));
        }
      }
      // URL のクエリの指定（フレーム・カメラ・表示の設定）。最初に開いたシーンにだけ入れる
      const qvUsed = !!this.queryView;
      if (this.queryView) {
        const qv = this.queryView;
        this.queryView = null;
        try {
          const missing = this.applyViewState(qv);
          this.ui.setMessage('URL の指定で表示しました' + (missing ? '（指定したカメラが見つかりません）' : ''), 6000);
        } catch (err) {
          this.log('warn', 'URL の指定を反映できませんでした: ' + (err && err.message || err));
        }
      }
      if (reopen && !qvUsed) this.applyReopen(reopen);
      this.updateToolbarHints();
      if (data.savedView || qvUsed) mark('表示の状態');
      this.loadResult('built');
      return true;
    } catch (err) {
      this.ui.hideLoading();
      this.ui.showError('シーンを表示できませんでした。\n' + (err && err.message || err));
      this.log('error', err && err.stack || err);
      this.loadFailed(err);
      return false;
    }
  }

  clearScene() {
    this.api.sceneCleared();
    this.reopenFrame = null;
    this.sceneIdentity = '';
    // 前のシーンのために自動でオンにした表示を戻す
    for (const k of this.autoShown) this.setSetting(k, false, { auto: true });
    this.autoShown.clear();
    this.takes = [];
    this.activeTake = -1;
    this.sceneAnim = null;
    this.sceneRange = null;
    this.takeBases.clear();
    this.prepared.clear();
    if (this.takePanel) this.takePanel.render();
    this.pauseSequence();
    this.sequence = null;
    this.seqFollow = false;
    if (this.seqPanel) this.seqPanel.build(null, []);
    this.setCamera(-1, { quiet: true });
    this.cameraIcons.clear();
    this.cameras = [];
    this.cameraProps = new Map();
    this.textureToken = (this.textureToken || 0) + 1;   // 読み込み中のテクスチャを無効にする
    if (this.maps) this.maps.reset(null);
    if (this.batches) { this.batches.dispose(); this.batches = null; }
    if (this.skinBatches) { this.skinBatches.dispose(); this.skinBatches = null; }
    if (this.built) disposeScene(this.built);
    this.built = null;
    this.data = null;
    this.overlay.clear();
    this.ui.setControlCounts(null);
    this.curves.clear();
    if (this.gizmo) this.gizmo.detach();
    this.pose = null;
    this.edit = null;
    this.history.clear();
    this.selected = -1;
    this.selection = [];
    this.selectedMesh = -1;     // 階層のメッシュの行から選んだメッシュ（なければ -1）
    this.picked = null;
    if (this.marker) this.marker.visible = false;
    this.pause();
    this.clip = null;
    this.rig = null;
    this.bakers.reset(null);
    this.profiler.clear();
    this.touchedRoots = null;
    this.worldList = null;
    this.worldNeedsFull = true;
    this.rigCurves = null;
    this.timeline.setClip(null);
    this.curveEditor.setClip(null, null);
    this.curveEditor.setNode(-1);
    this.updateCacheView();
  }

  clearAll() {
    this.pendingAnimation = null;
    this.clearScene();
    this.timeline.setStatus('');
    this.ui.populate({ nodes: [], meshes: [] }, { childrenOf: [], meshes: [] });
    this.ui.setWarnings([]);
    this.ui.setTitle('');
    this.ui.setFile('ファイル未読み込み');
    this.ui.setStats('');
    this.ui.setEmpty(true);
    this.ui.showNodeInfo(null);
    this.ui.showVertexInfo(null);
    this.ui.showPoseFor(-1);
    this.ui.setLegend('off');
    this.ui.setCameras([]);
    this.updateHud();
    this.updateToolbarHints();
    this.requestRender();
  }

  updateTitle() {
    let t = this.sceneName || '';
    if (this.built && hasBindPose(this.built)) t += this.settings.poseSource === 'bind' ? '（バインドポーズ）' : '（ファイルの値）';
    this.ui.setTitle(t);
  }

  updateGrid(bounds) {
    if (this.grid) { this.scene.remove(this.grid); this.grid.geometry.dispose(); this.grid.material.dispose(); }
    const ext = Math.max(Math.abs(bounds.min.x), Math.abs(bounds.max.x), Math.abs(bounds.min.z), Math.abs(bounds.max.z), 1e-3);
    const size = niceCeil(ext * 2.4);
    this.grid = makeGrid(size, 20);
    this.grid.material.depthWrite = false;
    this.grid.renderOrder = -1;
    this.grid.visible = !!this.settings.grid;
    this.scene.add(this.grid);
  }

  // ------------------------------------------------------------------ 設定
  setSetting(key, value, opts = {}) {
    if (key === 'tool' && !TOOLS.includes(value)) return;
    if (key === 'playbackCacheMB') {
      value = Math.max(0, Number(value) || 0);
      // 次回の起動でも使う（Python の QSettings に保存する。読み戻したときは保存し直さない）
      if (!opts.restoring && this.bridge && this.bridge.saveSetting) this.bridge.saveSetting(key, String(value));
    }
    this.settings[key] = value;
    if (!opts.auto) this.autoShown.delete(key);
    if (!opts.auto && !this.quietPrefs && prefsInApp() && PREF_KEYS.includes(key)) {
      this.userView[key] = value;
      setPref('view', this.userView);
    }
    if (key === 'playbackCacheMB') { this.sharePlayback(); this.updateCacheView(); this.scheduleBake(); }
    if (key === 'gizmoSize' && this.gizmo) this.gizmo.setSize(value);
    if (key === 'space' && this.gizmo) this.gizmo.setSpace(value);
    if (key === 'grid' && this.grid) this.grid.visible = !!value;      // シーンがなくても切り替えられる
    this.ui.syncSettings(this.settings);     // ツールバーの表示（押下状態・メニューの状態）を合わせる
    this.updateToolbarHints();
    if (!this.built) { this.requestRender(); return; }
    switch (key) {
      case 'tool':
      case 'space':
        this.updateGizmo();
        break;
      case 'shading':
      case 'wire':
        this.applyShading();
        this.applyWeights();
        break;
      case 'skin':
        this.applyShading();
        this.updateBatching();                           // スキン付きメッシュのまとめは、スキンを表示しているときだけ
        this.poseDirty = true;
        this.updateMarker();
        if (this.picked) this.ui.showVertexInfo(this.vertexInfo());
        break;
      case 'joints': this.overlay.setVisible(value); break;
      case 'controls': this.overlay.setControlsVisible(value); break;
      case 'controlColor':
      case 'controlSizeMode':
      case 'controlSize':
      case 'controlHidden':
        this.applyControlOptions();
        break;
      case 'cameraIcons': this.updateCameraIcons(); break;
      case 'hud': this.updateHud(); this.updateCacheView(); break;
      case 'pickMode':
        if (value !== 'vertex' && this.picked) { this.picked = null; this.marker.visible = false; }
        this.ui.showVertexInfo(this.vertexInfo(), value);
        break;
      case 'cameraGate': this.updateGate(); break;
      case 'curves': this.curves.setVisible(value); break;
      case 'xray': this.overlay.setXray(value); break;
      case 'axes': this.overlay.setAxesMode(value); break;
      case 'jointSize': this.overlay.setSize(value); break;
      case 'weightMode': this.applyWeights(); break;
      case 'textures':
      case 'alpha':
      case 'alphaStyle':
      case 'lighting':
      case 'mapView':
      case 'maps':
      case 'normalFlipY':
        this.requestMaps();
        break;
      case 'poseSource':
        applyPoseSource(this.built, value);
        this.pose.reapplyAll();
        this.afterPoseChange();
        this.updateTitle();
        break;
      default: break;
    }
    this.requestRender();
  }

  /** コントローラーの目印の色・大きさ・種別ごとの表示 */
  applyControlOptions() {
    const st = this.settings;
    this.overlay.setControlOptions({ color: st.controlColor, sizeMode: st.controlSizeMode, scale: st.controlSize, hiddenRoles: st.controlHidden });
  }

  applyAll() {
    const st = this.settings;
    this.overlay.setVisible(st.joints);
    this.overlay.setControlsVisible(st.controls);
    this.applyControlOptions();
    this.curves.setVisible(st.curves);
    this.overlay.setXray(st.xray);
    this.overlay.setAxesMode(st.axes);
    this.overlay.setSize(st.jointSize);
    this.applyShading();
    this.applyWeights();
    this.requestRender();
  }

  applyShading() {
    const st = this.settings;
    // 選択したノードとその子孫のメッシュは、選択の色のワイヤーを重ねる（Maya の選択の表示）
    // 複数選んだときは、リード（とその子孫）をオレンジ、ほかを淡い色にする
    const sel = new Set(), lead = new Set();
    if (this.selection.length && this.data) {
      for (const ni of this.selection) sel.add(ni);
      if (this.selected >= 0) lead.add(this.selected);
      this.data.nodes.forEach((n, i) => {
        if (lead.has(n.parent)) lead.add(i);
        if (sel.has(n.parent)) sel.add(i);
      });
    }
    const weightWire = st.weightMode !== 'off' && st.shading === 'none';
    for (const e of this.built.meshes) {
      const useSkin = st.skin && !!e.skinned;
      // テンプレートのメッシュは、Maya と同じくシェーディングせず、灰色のワイヤーだけで描く
      const template = isTemplated(e.data);
      const shaded = e.visible && st.shading !== 'none' && !template;
      const highlight = e.visible && sel.has(e.transform) && !(weightWire && !template);
      const wire = e.visible && (st.wire || st.shading === 'none' || highlight || template);
      e.staticMesh.visible = shaded && !useSkin;
      if (e.skinned) e.skinned.visible = shaded && useSkin;
      e.staticWire.visible = wire && !useSkin;
      if (e.skinnedWire) e.skinnedWire.visible = wire && useSkin;
      const wireOnly = st.shading === 'none';
      e.wireMaterial.opacity = highlight ? 0.9 : template ? 0.9 : wireOnly ? 0.95 : 0.5;
      e.wireMaterial.color.set(highlight ? (lead.has(e.transform) ? 0xf2a93b : 0xfff0c8) : template ? TEMPLATE_HEX : wireOnly ? 0xc8d2da : 0x1d2024);
    }
  }

  /**
   * スキンのないメッシュを材質ごとにまとめて描くか（meshBatches.js）。ウェイトの表示は頂点カラーを書き換えるので、
   * 元のメッシュで描く。meshBatching: 開発用の切り替え（window.mayaViewer.setMeshBatching）
   */
  updateBatching() {
    const on = this.meshBatching !== false && this.settings.weightMode === 'off';
    if (this.batches) this.batches.setEnabled(on);
    // スキン付きメッシュは、スキンを表示しているときだけ（スキンの表示をやめると、動かないメッシュとして描く）
    if (this.skinBatches) this.skinBatches.setEnabled(on && !!this.settings.skin);
    this.requestRender();
  }

  applyWeights() {
    const mode = this.settings.weightMode;
    const on = mode !== 'off';
    this.updateBatching();
    for (const e of this.built.meshes) {
      const wireColors = on && this.settings.shading === 'none' && !isTemplated(e.data);   // テンプレートは灰色のまま
      if (e.wireMaterial.vertexColors !== wireColors) { e.wireMaterial.vertexColors = wireColors; e.wireMaterial.needsUpdate = true; }
      if (wireColors) e.wireMaterial.color.set(0xffffff);
      if (!on) continue;
      // 元の頂点単位で色を作り、表示用頂点（UV の継ぎ目で分割）に展開する
      const colors = new Float32Array(e.vertexCount * 3);
      if (!e.skin) fillSolid(colors, 0.42, 0.43, 0.45);
      else if (mode === 'selected') {
        const slot = this.selected >= 0 ? e.data.skin.influences.indexOf(this.selected) : -1;
        fillHeatmap(colors, e.skin, slot, e.vertexCount);
      } else fillInfluenceBlend(colors, e.skin, e.data.skin.influences, e.vertexCount);
      writeVertexColors(e, colors);
    }
    this.applyMaterials();
    this.ui.setLegend(mode, this.selected >= 0 && this.data ? this.data.nodes[this.selected].name : null);
  }

  /** 表示設定（テクスチャ・透過・ウェイト・フラット）を、すべてのマテリアルに反映する */
  applyMaterials() {
    if (!this.built) return;
    const st = this.settings;
    const weights = st.weightMode !== 'off';
    const view = st.mapView || 'combined';
    const unlitMode = st.lighting === 'flat' || view !== 'combined';
    const flat = st.shading === 'flat';
    const M = this.maps;
    const show = st.textures && !weights;
    const tex = (ud, kind, isView) => {
      const mp = ud.maps[kind];
      return show && mp ? M.texture(mp.key, usageFor(kind, mp.channel, isView)) : null;
    };
    const setColorView = (c, v) => c.setRGB(v, v, v, SRGBColorSpace);   // 値をそのまま画面に出す
    for (const m of this.built.allMaterials) {
      const ud = m.userData;
      const base = tex(ud, 'baseColor', false);
      const baseKey = ud.maps.baseColor && ud.maps.baseColor.key;
      const hasAlpha = !!(base && M.hasAlpha(baseKey));
      const alphaOn = hasAlpha && st.alpha !== 'none' && (st.alpha === 'all' || ud.useAlpha);
      const opacityMap = st.maps.opacity ? tex(ud, 'opacity', false) : null;
      // 真偽値にそろえる（three.js は transparent が厳密に false のときだけ不透明として描く）
      const anyAlpha = !!(alphaOn || opacityMap);
      const cutout = anyAlpha && st.alphaStyle === 'cutout';
      const blend = anyAlpha && st.alphaStyle === 'blend';
      const alphaTest = cutout ? 0.5 : blend ? 0.01 : 0;
      const surfaceColor = (c) => {
        if (weights || base) c.set(0xffffff);
        else if (st.textures && ud.isMaya) c.copy(ud.baseColor);
        else c.set(BASE_COLOR);
      };

      // --- ライトあり（合成表示）
      surfaceColor(m.color);
      m.map = base;
      m.normalMap = st.maps.normal ? tex(ud, 'normal', false) : null;
      m.normalScale.set(1, st.normalFlipY ? -1 : 1);
      m.roughnessMap = st.maps.roughness ? tex(ud, 'roughness', false) : null;
      m.roughness = m.roughnessMap ? 1 : (ud.roughness ?? 0.78);
      m.metalnessMap = st.maps.metalness ? tex(ud, 'metalness', false) : null;
      m.metalness = m.metalnessMap ? 1 : (ud.metalness ?? 0);
      m.aoMap = st.maps.ao ? tex(ud, 'ao', false) : null;
      m.emissiveMap = st.maps.emissive ? tex(ud, 'emissive', false) : null;
      m.emissive.set(m.emissiveMap ? 0xffffff : 0x000000);
      m.alphaMap = opacityMap;
      m.vertexColors = weights;
      m.flatShading = flat;
      m.transparent = blend;
      m.alphaTest = alphaTest;

      // --- ライトなし（フラットライト・マップの単独表示）
      const u = ud.unlit;
      u.vertexColors = weights;
      u.alphaMap = null;
      if (view === 'combined' || weights) {
        surfaceColor(u.color);
        u.map = weights ? null : base;
        u.transparent = blend;
        u.alphaTest = weights ? 0 : alphaTest;
        u.alphaMap = weights ? null : opacityMap;
      } else {
        u.map = tex(ud, view, true);
        u.transparent = false;
        u.alphaTest = 0;
        if (u.map) u.color.set(0xffffff);
        else if (view === 'baseColor') surfaceColor(u.color);
        else if (view === 'normal') u.color.setRGB(0.5, 0.5, 1, SRGBColorSpace);        // 平らな法線の色
        else if (view === 'roughness') setColorView(u.color, ud.roughness ?? 0.78);
        else if (view === 'metalness') setColorView(u.color, ud.metalness ?? 0);
        else if (view === 'emissive') u.color.set(0x000000);
        else u.color.set(0xffffff);                                                     // AO・不透明度は 1
      }
      for (const x of [m, u]) {
        const sig = [x.map, x.normalMap, x.roughnessMap, x.metalnessMap, x.aoMap, x.emissiveMap, x.alphaMap]
          .map((t) => (t ? 1 : 0)).join('') + [x.vertexColors, x.flatShading, x.transparent, x.alphaTest > 0].join();
        if (x.userData.sig !== sig) { x.userData.sig = sig; x.needsUpdate = true; }
      }
    }
    // ライトあり／なしのマテリアルを差し替える
    for (const e of this.built.meshes) {
      const mats = unlitMode ? e.materials.map((m) => m.userData.unlit) : e.materials;
      const mat = mats.length > 1 ? mats : mats[0];
      e.staticMesh.material = mat;
      if (e.skinned) e.skinned.material = mat;
    }
    this.requestRender();
  }

  /** 表示設定に必要なマップを読み込み（足りないものだけ）、マテリアルに反映する */
  requestMaps() {
    if (!this.built) return;
    const keys = this.maps.neededKeys(this.built.allMaterials, this.settings);
    const readViaBridge = this.bridge && this.bridge.readFileBase64
      ? (path) => new Promise((resolve, reject) => this.bridge.readFileBase64(path, (b64) => (b64 ? resolve(base64ToArrayBuffer(b64)) : reject(new Error('Python から受け取れませんでした')))))
      : null;
    const pkg = this.package;
    const readPacked = pkg ? (name) => pkg.read(name)
      : this.bridge && this.bridge.readPackedBase64
        ? (name) => new Promise((resolve, reject) => this.bridge.readPackedBase64(name, (b64) => (b64 ? resolve(base64ToArrayBuffer(b64)) : reject(new Error('Python から受け取れませんでした')))))
        : null;
    const errors = [];
    const started = this.maps.ensure(keys, readViaBridge, { forceBridge: !!this.forceBridgeTextures, readPacked }, (done, total) => {
      this.applyMaterials();
      if (done === total) {
        this.showTextureState();
        if (errors.length) this.ui.addWarnings(errors);
        this.ui.setMessage(`テクスチャ ${total} 枚を読み込みました`);
        this.log('info', `テクスチャ ${total} 枚を読み込みました`);
      } else {
        this.ui.setMessage(`テクスチャを読み込み中（${done} / ${total}）`, 0);
      }
    }, (key, s) => errors.push(`${s.info.node}: テクスチャを読み込めませんでした（${s.resolved || s.packed + '（パッケージに同梱）'}）: ${s.message}`));
    if (started) this.ui.setMessage(`テクスチャを読み込み中（0 / ${started}）`, 0);
    else if (errors.length) this.ui.addWarnings(errors);     // 前に読み込めなかった画像を、ほかのマップでも使っている
    this.showTextureState();
    this.applyMaterials();
  }

  /** テクスチャの読み込み状況を、選択情報のメッシュの欄に反映する */
  showTextureState() {
    this.ui.setTextureState(this.textureStatusList());
    if (this.selected >= 0) this.ui.showNodeInfo(this.nodeInfo(this.selected));
  }

  textureStatusList() {
    return ((this.data && this.data.textures) || []).map((_, i) => this.maps.textureStatus(i));
  }

  setMapToggle(kind, on) {
    this.settings.maps = { ...this.settings.maps, [kind]: on };
    this.setSetting('maps', this.settings.maps);
  }

  // ------------------------------------------------------------------ 表示・非表示
  /** 読み込み時: Maya で非表示のノード・メッシュを、そのまま非表示にする */
  initVisibility() {
    this.hidden = new Set();
    this.rigHidden = new Set();     // リグ（接続・カーブ）で決まる表示が、いまのフレームで非表示のノード
    this.rigShown = new Set();      // そのうち、目のアイコンなどで表示し直したノード（リグより優先）
    // ロケーター（自作のシェイプも）のシェイプの表示: コントローラーの目印だけに効く（子には影響しない。Maya と同じ）。
    // ファイルで非表示のもの・表示がリグで決まるもの（props の shape）・いまのフレームでリグで隠れているもの
    this.markerFileHidden = new Set(this.data.nodes.flatMap((n, i) => (n.shapeHidden ? [i] : [])));
    this.markerDriven = new Set();
    this.markerRigHidden = new Set();
    // ファイルで非表示のノードのうち、まだ目のアイコンなどで変えていないもの。表示がリグで決まるもの（animation.props）は、
    // アニメーションを読み込んだら hidden から外してリグの評価に任せる（保存時に隠れていた IK のコントローラーなどを、
    // 切り替えのコントローラーを動かしたら表示する）
    this.fileHidden = new Set();
    this.data.nodes.forEach((n, i) => { if (n.visible === false) { this.hidden.add(i); this.fileHidden.add(i); } });
    for (const e of this.built.meshes) {
      e.selfVisible = e.data.visibleSelf !== undefined ? e.data.visibleSelf !== false : e.data.visible !== false;
      e.fileHidden = !e.selfVisible;
      e.rigHidden = false;
      e.rigShown = false;
    }
    this.computeVisibility();
  }

  /**
   * アニメーションの読み込み: 表示がリグで決まるノード・メッシュ・カーブ（props）は、ファイルで非表示でも隠したままにせず、
   * リグの評価（applyRigVisibility）で決める。目のアイコンなどで変えたものは、その状態のまま
   */
  releaseFileHidden(props) {
    for (const ni of this.fileHidden) this.hidden.add(ni);           // 前のアニメーションで外したものを戻す
    for (const e of this.built.meshes) if (e.fileHidden) e.selfVisible = false;
    this.curves.resetRig();
    this.markerDriven.clear();
    this.markerRigHidden.clear();
    for (const p of props || []) {
      if (p.kind === 'node') { if (this.fileHidden.has(p.index)) this.hidden.delete(p.index); }
      else if (p.kind === 'mesh') { const e = this.built.meshes[p.index]; if (e && e.fileHidden) e.selfVisible = true; }
      else if (p.kind === 'curve') this.curves.setRigDriven(p.index);
      else if (p.kind === 'shape') this.markerDriven.add(p.index);
    }
  }

  /** ノード自身が非表示か（目のアイコンの状態。リグで隠れている場合も含む） */
  isNodeHidden(ni) {
    return this.hidden.has(ni) || (this.rigHidden.has(ni) && !this.rigShown.has(ni));
  }

  /** メッシュ自身が表示されるか（親の表示状態は含まない） */
  isMeshShown(mi) {
    const e = this.built.meshes[mi];
    return e.selfVisible && !(e.rigHidden && !e.rigShown);
  }

  /** 親を含めた実際の表示状態（Maya と同じく、親が非表示なら子も非表示） */
  computeVisibility() {
    const nodes = this.data.nodes;
    const eff = new Array(nodes.length).fill(false);
    nodes.forEach((n, i) => { eff[i] = this.isNodeHidden(i) || (n.parent >= 0 && eff[n.parent]); });
    this.hiddenEff = eff;
    this.built.meshes.forEach((e, mi) => { e.visible = this.isMeshShown(mi) && !eff[e.transform]; });
  }

  /** アニメーション・リグで決まる表示（animation.props の .v など）を、いまのフレームの値にする。変わったら true */
  applyRigVisibility(props) {
    let changed = false;
    for (const p of props) {
      if (p.kind !== 'node' && p.kind !== 'mesh' && p.kind !== 'curve' && p.kind !== 'shape') continue;
      const hide = hiddenByProps(p.static, p.values);
      if (p.kind === 'shape') {
        if (hide !== this.markerRigHidden.has(p.index)) {
          changed = true;
          if (hide) this.markerRigHidden.add(p.index); else this.markerRigHidden.delete(p.index);
        }
      } else if (p.kind === 'curve') {
        if (this.curves.setRigHidden(p.index, hide)) changed = true;
      } else if (p.kind === 'node') {
        if (hide !== this.rigHidden.has(p.index)) { changed = true; if (hide) this.rigHidden.add(p.index); else this.rigHidden.delete(p.index); }
      } else {
        const e = this.built.meshes[p.index];
        if (e && e.rigHidden !== hide) { changed = true; e.rigHidden = hide; }
      }
    }
    return changed;
  }

  /** ロケーターのシェイプが非表示か（ファイルの値か、リグで決まるならいまのフレームの値） */
  isMarkerShapeHidden(ni) {
    return this.markerDriven.has(ni) ? this.markerRigHidden.has(ni) : this.markerFileHidden.has(ni);
  }

  /** ジョイント・コントローラーの目印に渡す非表示（親を含めた非表示に、ロケーターのシェイプの非表示を足したもの） */
  markerHiddenNodes() {
    if (!this.markerFileHidden.size && !this.markerDriven.size) return this.hiddenEff;
    return this.hiddenEff.map((h, i) => h || this.isMarkerShapeHidden(i));
  }

  updateVisibility() {
    if (!this.built) return;
    this.computeVisibility();
    this.overlay.setHiddenNodes(this.markerHiddenNodes());
    this.curves.setHiddenNodes(this.hiddenEff);
    this.ui.updateVisibilityMarks(this);
    this.updateCameraIcons();
    if (this.picked && !this.built.meshes[this.picked.mesh].visible) {
      this.picked = null;
      this.marker.visible = false;
      this.ui.showVertexInfo(null);
    }
    if (this.selected >= 0) this.ui.showNodeInfo(this.nodeInfo(this.selected));
    this.poseDirty = true;
    this.applyShading();
    this.requestRender();
  }

  setNodeVisible(ni, visible) {
    if (!this.built || ni < 0) return;
    this.fileHidden.delete(ni);                             // 自分で決めた表示は、アニメーションを読み込んでも変えない
    if (visible) {
      this.hidden.delete(ni);
      if (this.rigHidden.has(ni)) this.rigShown.add(ni);    // リグで隠れていても表示する
    } else {
      this.hidden.add(ni);
      this.rigShown.delete(ni);
    }
    this.updateVisibility();
    this.ui.setMessage(`${visible ? '表示' : '非表示に'}しました: ${this.data.nodes[ni].name}`);
  }

  toggleNodeVisible(ni) {
    if (ni >= 0 && this.hidden) this.setNodeVisible(ni, this.isNodeHidden(ni));
  }

  /** 複数のノードの表示をまとめて変える（H・Ctrl+H・Shift+H） */
  setNodesVisible(list, visible) {
    if (!this.built || !list.length) return;
    if (list.length === 1) { this.setNodeVisible(list[0], visible); return; }
    for (const ni of list) {
      this.fileHidden.delete(ni);
      if (visible) {
        this.hidden.delete(ni);
        if (this.rigHidden.has(ni)) this.rigShown.add(ni);
      } else {
        this.hidden.add(ni);
        this.rigShown.delete(ni);
      }
    }
    this.updateVisibility();
    this.ui.setMessage(`${visible ? '表示' : '非表示に'}しました: ${list.length} 個`);
  }

  /** 1 つずつ表示を切り替える（Maya の H と同じ） */
  toggleNodesVisible(list) {
    if (!this.built || !this.hidden || !list.length) return;
    if (list.length === 1) { this.toggleNodeVisible(list[0]); return; }
    const show = list.filter((ni) => this.isNodeHidden(ni)), hide = list.filter((ni) => !this.isNodeHidden(ni));
    for (const ni of list) this.fileHidden.delete(ni);
    for (const ni of show) { this.hidden.delete(ni); if (this.rigHidden.has(ni)) this.rigShown.add(ni); }
    for (const ni of hide) { this.hidden.add(ni); this.rigShown.delete(ni); }
    this.updateVisibility();
    this.ui.setMessage(`表示を切り替えました: ${list.length} 個（表示 ${show.length}・非表示 ${hide.length}）`);
  }

  setMeshVisible(mi, v) {
    if (!this.built) return;
    const e = this.built.meshes[mi];
    e.selfVisible = v;
    e.fileHidden = false;
    e.rigShown = v && e.rigHidden;                          // リグで隠れていても表示する
    this.updateVisibility();
  }

  // ------------------------------------------------------------------ 選択
  // ------------------------------------------------------------------ アニメーション
  /**
   * シーンのアニメーション（共通 JSON の animation）を読み込む。シーンの組み立て前なら、組み立て後に読み込む。
   * テイクの一覧の「シーンのアニメーション」として覚える（テイクを選んでいれば、その土台を作り直して当て直す）
   */
  setAnimation(anim) {
    if (this.sceneLoading || !this.built) {
      this.pendingAnimation = anim;
      return true;
    }
    this.sceneAnim = anim;
    this.sceneRange = null;
    this.takeBases.clear();
    this.prepared.clear();
    for (const e of this.takes) e.report = null;          // 土台が変わったので、当たり方を調べ直す
    let ok;
    if (this.activeTake >= 0 && this.takes[this.activeTake]) ok = this.setTake(this.activeTake);
    else {
      this.activeTake = -1;
      ok = this.applyAnimation(anim, { key: 'scene' });
      this.applyReopenFrame();                            // 開き直したシーン（Qt 版はアニメーションが後から届く）
      this.takePanel.render();
    }
    this.loadResult('animated', { ok: !!ok });
    return ok;
  }

  /**
   * アニメーションを評価器・再生キャッシュ・タイムライン・カーブエディタに入れる（シーンのアニメーションか、テイクを
   * 当てたもの）。opts.take: テイクの切り替え（警告の一覧に足さない・読み込みの経過を知らせない）
   */
  applyAnimation(anim, opts = {}) {
    // 準備の内訳（シーンと一緒に読み込んだときは、読み込みの内訳のログに出す）
    const parts = [];
    let tp = performance.now();
    const part = (label) => { const t = performance.now(); parts.push([label, t - tp]); tp = t; };
    this.animParts = parts;
    const ready = this.preparedOf(opts.key, anim);  // 前に切り替えたときの評価器（なければ作る）
    let clip;
    try {
      clip = ready ? ready.clip : new AnimationClip(anim, { keepKeyArrays: true });   // キーのデータは型付き配列にしてワーカーに送る
      const bad = clip.nodes.find((ni) => !(ni >= 0 && ni < this.data.nodes.length));
      if (bad !== undefined) throw new Error(`ノード番号 ${bad} がシーンにありません`);
    } catch (err) {
      this.timeline.setStatus('アニメーションを読み込めませんでした: ' + (err && err.message || err));
      this.log('error', err && err.stack || err);
      this.loadEvent('animation', 'failed');
      return false;
    }
    if (ready) {
      Object.assign(clip, clipRange(anim));        // 前に使っていたあいだに変えた範囲を、いまの anim の範囲に戻す
      ready.rig.play = null;
    }
    if (opts.range) [clip.start, clip.end] = opts.range;
    part('カーブ');
    this.pause();
    if (this.rig) this.resetMovedNodes();          // 前のアニメーションだけが動かしていたノードは、ファイルの値に戻す
    this.clip = clip;
    this.data.animation = anim;
    // 前のアニメーションで決めた表示・カメラの値を捨てる（このあとの applyFrame で評価し直す）
    this.rigHidden.clear();
    this.rigShown.clear();
    for (const e of this.built.meshes) { e.rigHidden = false; e.rigShown = false; }
    this.releaseFileHidden(anim.props);
    this.cameraProps = new Map();
    this.updateVisibility();
    // リグ（コンストレイント・IK・計算ノード）を含めて評価する（上で作成）。動かないノードはファイルの値
    // 姿勢の基準が変わったときに子のスケール補正も掛け直すよう、動くノードとその子を覚えておく
    this.rig = ready ? ready.rig
      : new RigEvaluator(clip, this.data.nodes, (ni) => this.built.nodeObjects[ni].userData.fileMatrix);
    this.sharePlayback();
    part('評価器');
    // ワーカーにも同じアニメーションを渡す（受け取った JSON の文字列があれば、それを渡す。複製より速い）
    // 文字列がなければ、キーのデータを型付き配列にしたもの（数のリストのままより、送る・受け取るときの複製がずっと速い）
    const compact = ready ? ready.compact : clip.takeKeyArrays(anim);
    const sent = this.animationText && this.animationText.anim === anim ? this.animationText.text : compact;
    // テイクの切り替えでは、先に画面に出し、ワーカーの用意はフレームを頼むとき（少しあと）にする。続けて切り替えたとき・
    // 再生キャッシュが残っているときは、用意しないで済む
    this.bakers.reset(this.rig, sent, this.data.nodes, !opts.take);
    part('ワーカー');
    const kept = ready || { anim, clip, rig: this.rig, compact, report: opts.report || null, saved: null, controls: null };
    this.keepPrepared(opts.key, kept);
    this.profiler.clear();
    this.animationText = null;
    const touched = new Set();
    for (const ni of this.rig.moving) {
      touched.add(ni);
      for (const c of this.built.childrenOf[ni]) touched.add(c);
    }
    this.animTouched = [...touched].sort((a, b) => a - b);
    // フレームを変えたときに行列を計算し直すノード: 動くノード（と子）のうち、祖先に動くノードがないもの（three.js の親で判定）
    const touchedObjs = new Set(this.animTouched.map((ni) => this.built.nodeObjects[ni]));
    this.touchedRoots = [...touchedObjs].filter((o) => {
      for (let p = o.parent; p; p = p.parent) if (touchedObjs.has(p)) return false;
      return true;
    });
    this.worldList = buildWorldList(this.touchedRoots);   // 親が先の平らな一覧（フレームごとのワールド行列の計算）
    this.trackWorld();
    this.worldNeedsFull = true;
    // 保存時の値は、保存したときのフレーム（time1）の値（カーブで決まる値は .ma に残っていないため）。
    // バインドポーズの表示で、バインドポーズの情報がないノードに使う
    if (!kept.saved || kept.saved.f !== clip.current) {
      kept.saved = { f: clip.current, mats: this.rig.evaluate(clip.current, undefined, new Map()) };
    }
    for (const [ni, m] of kept.saved.mats) {
      this.built.nodeObjects[ni].userData.savedMatrix.copy(m);
    }
    part('最初の評価');
    const warnings = clip.warnings.concat([...this.rig.problems].map((p) => `アニメーション: リグの評価を打ち切りました（${p}）。`));
    if (warnings.length && !opts.take) this.ui.setWarnings((this.ui.warnings || []).concat(warnings));
    // 推定・不明のノードをジョイントの表示で色分けする
    this.overlay.setStatus(this.rig.fallback.size || this.rig.tainted.size ? (ni) => this.rig.statusOf(ni) : null);
    // コントローラー（ジョイント・メッシュ以外でリグを動かすノード）の目印。役割（IK・ポールベクターなど）で形を変える
    if (!kept.controls) kept.controls = this.findControls(anim);
    const { controls, roles } = kept.controls;
    // 骨のない部分の大きさの基準: スキンのあるメッシュ（なければメッシュ全体）の大きさ
    this.overlay.setControllers(controls, roles, characterRadius(this.built) || this.sceneRadius);
    this.applyControlOptions();
    this.ui.setControlCounts(this.overlay.ctrl.counts());
    part('コントローラー');
    // リグで形が変わるカーブ（skinCluster・制御点の接続）: 共通 JSON の curves の番号 → グラフの id
    this.rigCurves = (anim.graph || []).filter((g) => g.type === 'nurbsCurve' && g.shape >= 0).map((g) => [g.shape, g.id]);
    // キーがなくリグだけのときは、タイムラインは出さずに評価だけする（ポーズ確認でコントローラーを動かせる）
    if (!this.hasTimeline) this.timeline.setStatus('');
    this.timeline.setClip(this.hasTimeline ? clip : null);
    this.curveEditor.setClip(clip.curves.length ? clip : null, this.rig);
    this.updateTimelineKeys();
    part('タイムライン・カーブエディタ');
    // キーのあるアニメーションは「ファイルの値」で見る（バインドポーズのままではアニメーションが見えないため）。
    // 読み込みのあとで自分でバインドポーズを選んでいたら、そのままにする
    const switched = this.hasTimeline && !this.poseSourceChosen && this.settings.poseSource === 'bind' && hasBindPose(this.built);
    if (switched) this.setSetting('poseSource', 'file');
    // 自分で変えた範囲の外になるなら、範囲の端のフレームにする
    this.applyFrame(opts.range ? Math.min(Math.max(clip.current, clip.start), clip.end) : clip.current);
    if (this.seqFollow) this.applySequence();
    part('フレームの反映');
    this.fpsMeter = null;
    this.updateHud();
    // 読み込みの経過（Qt のログ）: アニメーションの準備が終わった。再生キャッシュは、ここから作り終わるまでを測る
    this.bakeClock = { rig: this.rig, start: performance.now(), reported: !this.hasTimeline || !!opts.take };
    if (!opts.take) this.loadEvent('animation');
    this.updateToolbarHints();
    const st = anim.stats || {};
    if (!opts.take) this.ui.setMessage(`アニメーションを読み込みました（カーブ ${num(st.curves ?? clip.curves.length)} 本・`
      + `動くノード ${num(this.rig.moving.size)} 個・${clip.start}〜${clip.end} フレーム）`
      + (switched ? '。姿勢の基準を「ファイルの値」に切り替えました（B でバインドポーズ）' : ''), 6000);
    return true;
  }

  /** コントローラーの一覧と役割（グラフから決まり、フレームによらない） */
  findControls(anim) {
    const meshNodes = new Set(this.built.meshes.map((e) => e.transform));
    // （カーブの形を持つコントローラーは、カーブそのものが見えるので目印を出さない）
    const controls = [...this.rig.directDrivers].filter((ni) => this.data.nodes[ni].type !== 'joint'
      && !meshNodes.has(ni) && !this.curves.hasCurve(ni)).sort((a, b) => a - b);
    const roles = classifyControls(anim.graph || [], this.data.nodes, controls, anim.props || []);
    return { controls, roles };
  }

  /** いまのアニメーションで動いていたノード（と子）を、ファイルの値に戻す（アニメーションを入れ替える前） */
  resetMovedNodes() {
    if (!this.built || !this.rig) return;
    const mode = this.settings.poseSource;
    const sceneHasBind = hasBindPose(this.built);
    for (const ni of this.rig.moving) {
      const ud = this.built.nodeObjects[ni].userData;
      const m = this.data.nodes[ni].matrix;
      ud.fileMatrix.fromArray(m);
      ud.savedMatrix.fromArray(m);
      ud.baseMatrix.copy(poseBaseMatrix(ud, mode, sceneHasBind));
    }
    if (this.pose) for (const ni of this.animTouched || []) this.pose.apply(ni);
    this.worldNeedsFull = true;
  }

  /** アニメーションを外す（アニメーションのないシーンで、テイクから「アニメーションなし」に戻すとき） */
  clearAnimation() {
    this.pause();
    this.resetMovedNodes();
    this.clip = null;
    this.rig = null;
    this.data.animation = undefined;
    this.bakers.reset(null);
    this.profiler.clear();
    this.rigHidden.clear();
    this.rigShown.clear();
    for (const e of this.built.meshes) { e.rigHidden = false; e.rigShown = false; }
    this.cameraProps = new Map();
    this.rigCurves = null;
    this.animTouched = [];
    this.touchedRoots = null;
    this.worldList = null;
    this.overlay.setStatus(null);
    this.overlay.setControllers([], new Map(), this.sceneRadius);
    this.ui.setControlCounts(null);
    this.timeline.setClip(null);
    this.curveEditor.setClip(null, null);
    this.updateVisibility();
    this.built.root.updateMatrixWorld(true);
    this.updateCacheView();
    this.updateHud();
    this.updateToolbarHints();
    this.requestRender();
  }

  // ------------------------------------------------------------------ テイク
  /** テイクを当てるシーン（いまのシーンと、シーンのアニメーション） */
  takeScene() { return { ...this.data, animation: this.sceneAnim || undefined }; }

  /** テイクを土台に当てた animation と report*/
  composeTake(e) {
    return composeAnimation(this.takeScene(), this.takeBase(e), [{ take: e.take, namespace: e.namespace, root: e.root || null }]);
  }

  /** テイクを当てる土台（当てる先の名前空間・ノードごとに 1 回だけ作る） */
  takeBase(e) {
    const key = `${e.namespace}\u0000${e.root || ''}`;
    let base = this.takeBases.get(key);
    if (!base) {
      base = splitAnimation(this.takeScene(), e.namespace, { root: e.root || null }).base;
      this.takeBases.set(key, base);
    }
    return base;
  }

  /** 準備を終えたアニメーション（key: テイクの項目か 'scene'）。anim が違えば（作り直したもの）使わない */
  preparedOf(key, anim) {
    const p = key ? this.prepared.get(key) : null;
    return p && p.anim === anim ? p : null;
  }

  /** ほかのテイクのために取っておく評価器のうち、再生キャッシュのあるもの（古い順） */
  otherPlayback() { return [...this.prepared.values()].map((p) => p.rig).filter((r) => r !== this.rig && r.snapshotBytes > 0); }

  /**
   * 再生キャッシュの上限（設定）を、いまのアニメーションと、取っておく評価器で分け合う。取っておく分は上限の半分までにし、
   * 残りをいまのアニメーションの上限にする（足りなくなったら freePlaybackRoom で空ける）
   */
  sharePlayback() {
    const limit = this.settings.playbackCacheMB * MB;
    const others = this.otherPlayback();
    let kept = others.reduce((n, r) => n + r.snapshotBytes, 0);
    const mine = this.rig ? this.rig.snapshotBytes : 0;
    while (others.length && (kept > limit / 2 || kept + mine > limit)) {
      const r = others.shift();
      kept -= r.snapshotBytes;
      r.clearPlayback();
    }
    if (this.rig) this.rig.setPlaybackLimit(limit - kept);
  }

  /** いまのアニメーションの再生キャッシュが上限に達していたら、取っておく評価器の分を古いものから捨てて空ける。空けたら true */
  freePlaybackRoom() {
    let freed = false;
    while (this.rig && this.rig.playbackFull) {
      const [r] = this.otherPlayback();
      if (!r) break;
      r.clearPlayback();
      this.sharePlayback();
      freed = true;
    }
    return freed;
  }

  /** 準備を終えたアニメーションを覚える（古いものから捨てる） */
  keepPrepared(key, p) {
    if (!key) return;
    this.prepared.delete(key);
    this.prepared.set(key, p);
    while (this.prepared.size > PREPARED_MAX) this.prepared.delete(this.prepared.keys().next().value);
  }

  /** 前に切り替えたテイクなら、当てた animation と report（composeTake と同じ形。範囲はいまのテイクのもの）。なければ null */
  preparedTake(e) {
    const p = this.prepared.get(e);
    if (!p) return null;
    Object.assign(p.anim, takeRange(e.take));
    return { animation: p.anim, report: p.report };
  }

  /** テイクの当たり方（行の警告の印。まだ調べていなければ調べる） */
  takeReport(i) {
    const e = this.takes[i];
    if (!e || e.pending) return null;
    if (!e.report && this.built) {
      try { e.report = this.composeTake(e).report; } catch (err) { e.report = { applied: 0, missed: [], staticsMissed: 0, warnings: [String(err && err.message || err)] }; }
    }
    return e.report;
  }

  /**
   * テイクを一覧に足す（数値の配列は base64・数のリスト・型付き配列のどれでもよい）。当てる先の名前空間は、当たる結び付けの
   * いちばん多いもの。opts: { at: 入れる位置（省略・-1 は末尾）, drop: ドロップ（当たらないテイクは足さない）, quiet }
   * 戻り値: 足した数
   */
  /** テイク（読み込んだもの）→ 一覧の項目（当てる先を決める）。drop なら、いまのシーンに当たらないものは除く */
  makeTakeEntries(list, drop = false) {
    const scene = this.takeScene();
    const entries = [];
    const skipped = [];
    for (const raw of list || []) {
      let take;
      try { take = decodeTake(raw); } catch (err) { this.log('warn', `テイクを読めません: ${err && err.message || err}`); continue; }
      const pick = chooseTarget(scene, take);
      if (pick.count === 0 && drop) { skipped.push(take.name); continue; }
      // 書き出したときに当てていた先（appliedTo）が候補にあれば、それにする
      const was = take.appliedTo;
      let keep = was && pick.candidates.find((c) => c.namespace === (was.namespace || '') && (c.root || null) === (was.root || null));
      if (!keep && was && was.root) {                 // 自分で選んだノード（自動の候補にないもの）
        const n = countMatches(scene, take, was.namespace || '', null, was.root);
        if (n) { keep = { namespace: was.namespace || '', root: was.root, count: n }; pick.candidates.push(keep); }
      }
      const target = keep || pick;
      delete take.appliedTo;
      entries.push({ take, namespace: target.namespace, root: target.root || null, candidates: pick.candidates, report: null });
    }
    return { entries, skipped };
  }

  /** テイクの元（{ kind: 'takes', takes } | { kind: 'scene', scene, name, takes? }）の一覧 → テイクの一覧 */
  takesFromSources(sources) {
    const list = [];
    for (const src of sources || []) {
      if (src.kind === 'takes') list.push(...(src.takes || []));
      else if (src.kind === 'scene') list.push(...this.extractTakes(src.scene, src.name || ''), ...(src.takes || []));
    }
    return list;
  }

  addTakes(list, opts = {}) {
    if (!this.built) { this.ui.setMessage('先にシーンを開いてください（テイクはシーンに当てて使います）', 6000); return 0; }
    const { entries, skipped } = this.makeTakeEntries(list, opts.drop);
    const at = Number.isInteger(opts.at) && opts.at >= 0 ? Math.min(opts.at, this.takes.length) : this.takes.length;
    this.takes.splice(at, 0, ...entries);
    if (this.activeTake >= at) this.activeTake += entries.length;
    entries.forEach((_, k) => this.takeReport(at + k));
    const missed = entries.reduce((n, e) => n + ((e.report && e.report.missed.length) || 0), 0);
    if (skipped.length) this.log('info', `テイク: いまのシーンに当たらないため足しませんでした: ${skipped.join('・')}`);
    if (missed) this.log('info', `テイク: 当たらなかった結び付け ${missed} 件（一覧の行の印から確かめられます）`);
    if (!opts.quiet) {
      this.ui.setMessage(entries.length ? `テイクを ${entries.length} 個足しました`
        + (skipped.length ? `（当たらない ${skipped.length} 個は足しません）` : '') + '。一覧の行をクリックすると切り替えます'
        : 'いまのシーンに当たるテイクがありませんでした', 6000);
    }
    this.takePanel.render();
    if (entries.length && !opts.quiet) this.takePanel.showTab('tab-takes');    // 足したテイクが見えるように
    return entries.length;
  }

  // ---- 読み込み中の行（ファイルを落とす・選ぶと、まずファイルごとに行を足し、読み終えたものからテイクに置き換える）----

  /**
   * 読み込み中の行を足す。items: [{ id, name, key: ファイルの印（同じファイルか見分ける。省略可）}]（この順に at の位置へ。
   * -1 は末尾）。同じファイルの行（読み込み中・読み込み済み）があるもの、いま開いているシーンのファイル自身は足さない。
   * 戻り値: 足した行の id の一覧
   */
  beginTakeLoads(items, at = -1) {
    if (!this.built || !items || !items.length) return [];
    const have = new Set(this.takes.filter((e) => e.fileKey && !e.error).map((e) => e.fileKey));
    const skipped = [];
    const accepted = [];
    for (const it of items) {
      const key = it.key ? String(it.key) : '';
      if (key && (have.has(key) || key === this.sceneFileKey)) {
        skipped.push(`${it.name}（${key === this.sceneFileKey ? 'いま開いているシーン' : 'すでに一覧にある'}）`);
        continue;
      }
      if (key) have.add(key);
      accepted.push(it);
    }
    if (skipped.length) {
      this.ui.setMessage(`同じファイルは足しません: ${skipped.join('・')}`, 6000);
      this.log('info', `テイク: 同じファイルは足しません: ${skipped.join('・')}`);
    }
    if (!accepted.length) return [];
    const rows = accepted.map((it) => ({ pending: true, id: String(it.id), name: it.name || '', fileKey: it.key ? String(it.key) : '',
      progress: 0, status: '待っています', error: null }));
    const pos = Number.isInteger(at) && at >= 0 ? Math.min(at, this.takes.length) : this.takes.length;
    this.takes.splice(pos, 0, ...rows);
    if (this.activeTake >= pos) this.activeTake += rows.length;
    this.takePanel.render();
    this.takePanel.showTab('tab-takes');
    return rows.map((r) => r.id);
  }

  pendingIndex(id) { return this.takes.findIndex((e) => e.pending && e.id === String(id)); }

  /** 読み込み中の行の進み具合（0〜1）と、いまの段階 */
  takeLoadProgress(id, frac, text = '') {
    const e = this.takes[this.pendingIndex(id)];
    if (!e || e.error) return false;
    e.progress = Math.max(e.progress || 0, Math.min(1, +frac || 0));   // 後戻りさせない
    if (text) e.status = String(text);
    this.takePanel.updatePending(e);
    return true;
  }

  /**
   * 読み込み中の行を、読み終えたテイクに置き換える（行を消していれば何もしない）。drop: 当たらないテイクは足さない。
   * 戻り値: 足したテイクの数
   */
  endTakeLoad(id, list, drop = false) {
    const i = this.pendingIndex(id);
    if (i < 0) return 0;
    const name = this.takes[i].name;
    const fileKey = this.takes[i].fileKey || '';
    const { entries, skipped } = this.makeTakeEntries(list, drop);
    for (const e of entries) if (fileKey) e.fileKey = fileKey;      // 同じファイルをまた足さないための印
    if (!entries.length) {
      this.failTakeLoad(id, skipped.length ? 'いまのシーンに当たるテイクがありません' : 'テイクが見つかりません');
      return 0;
    }
    this.takes.splice(i, 1, ...entries);
    if (this.activeTake > i) this.activeTake += entries.length - 1;
    entries.forEach((_, k) => this.takeReport(i + k));
    if (skipped.length) this.log('info', `テイク: いまのシーンに当たらないため足しませんでした: ${skipped.join('・')}`);
    const missed = entries.reduce((n, e) => n + ((e.report && e.report.missed.length) || 0), 0);
    if (missed) this.log('info', `テイク: 当たらなかった結び付け ${missed} 件（一覧の行の印から確かめられます）`);
    this.takePanel.render();
    this.ui.setMessage(`${name}: テイクを ${entries.length} 個足しました。行をクリックすると切り替えます`, 5000);
    return entries.length;
  }

  /** 読み込み中の行を、読めなかった印にする（理由を出し、× で消せる） */
  failTakeLoad(id, message = '') {
    const e = this.takes[this.pendingIndex(id)];
    if (!e) return false;
    e.error = String(message || '読めませんでした');
    e.status = e.error;
    this.log('warn', `テイク: ${e.name}: ${e.error}`);
    this.takePanel.render();
    return true;
  }

  /**
   * テイクに切り替える（-1 はシーンのアニメーション）。範囲とフレームレートはテイクのものにし、先頭のフレームへ移す。
   * 再生中なら再生を続ける
   */
  setTake(i, opts = {}) {
    if (!this.built) return false;
    if (this.takes[i] && this.takes[i].pending) return false;     // 読み込み中の行は選べない
    const wasPlaying = this.playing;
    let ok = true;
    if (!(i >= 0 && this.takes[i])) {
      this.activeTake = -1;
      if (this.sceneAnim) ok = this.applyAnimation(this.sceneAnim, { take: true, key: 'scene', range: this.sceneRange });
      else if (this.clip) this.clearAnimation();
      if (!opts.quiet) this.ui.setMessage(this.sceneAnim ? 'シーンのアニメーションに戻しました' : 'アニメーションを外しました', 4000);
    } else {
      const e = this.takes[i];
      let r;
      try {
        r = this.preparedTake(e) || this.composeTake(e);
      } catch (err) {
        this.log('error', err && err.stack || err);
        this.ui.showError(`テイク ${e.take.name} を当てられませんでした。\n${err && err.message || err}`);
        return false;
      }
      e.report = r.report;
      this.activeTake = i;
      if (this.seqFollow) this.setSequenceFollow(false);    // テイクのあいだは、シーケンスで見る表示を外す
      ok = this.applyAnimation(r.animation, { take: true, key: e, report: r.report });
      const sceneFps = this.sceneAnim ? +this.sceneAnim.fps : null;
      if (sceneFps && +e.take.fps && Math.abs(sceneFps - e.take.fps) > 1e-6) {
        this.log('info', `テイク ${e.take.name}: フレームレート ${e.take.fps} fps で再生します（シーンは ${sceneFps} fps）`);
      }
      if (!opts.quiet) {
        const n = r.report.missed.length;
        this.ui.setMessage(`テイク ${e.take.name} に切り替えました（${e.take.start}〜${e.take.end}）`
          + (n ? `。当たらなかった結び付け ${n} 件` : ''), 5000);
      }
    }
    this.takePanel.render();
    this.api.takeChanged();
    if (ok && wasPlaying) this.play();
    return ok;
  }

  /** テイク i の当てる先を、候補の k 番目にする（選んでいるテイクなら当て直す） */
  setTakeTarget(i, k) {
    const e = this.takes[i];
    const c = e && !e.pending && (e.candidates || [])[k];
    if (!c) return false;
    e.namespace = c.namespace;
    e.root = c.root || null;
    e.report = null;
    this.prepared.delete(e);
    if (i === this.activeTake) this.setTake(i, { quiet: true });
    this.takeReport(i);
    this.takePanel.render();
    this.ui.setMessage(`テイク ${e.take.name} の当てる先: ${takeTargetLabel(c)}`, 4000);
    return true;
  }

  /**
   * テイク i の当てる先を、ノード ni（の下）にする（自動で見つからないとき。階層で選んだノード）。
   * 当たる結び付けがなければ変えない。戻り値: 変えたか
   */
  setTakeTargetNode(i, ni) {
    const e = this.takes[i];
    const n = this.data && this.data.nodes[ni];
    if (!e || e.pending || !n) return false;
    const ns = namespaceOf(n.path);
    const count = countMatches(this.takeScene(), e.take, ns, null, n.path);
    if (!count) {
      this.ui.setMessage(`${n.name} の下には、テイク ${e.take.name} の相手がありません`, 6000);
      return false;
    }
    const cands = e.candidates || (e.candidates = []);
    let k = cands.findIndex((c) => c.namespace === ns && c.root === n.path);
    if (k < 0) { cands.push({ namespace: ns, root: n.path, count }); k = cands.length - 1; }
    return this.setTakeTarget(i, k);
  }

  /** テイクを from から to の位置へ動かす（選んでいるテイクは、そのまま選んでおく） */
  moveTake(from, to) {
    const n = this.takes.length;
    if (!(from >= 0 && from < n) || !(to >= 0 && to < n) || from === to) return false;
    const active = this.takes[this.activeTake] || null;
    const [e] = this.takes.splice(from, 1);
    this.takes.splice(to, 0, e);
    this.activeTake = active ? this.takes.indexOf(active) : -1;
    this.takePanel.render();
    return true;
  }

  /**
   * テイクを並べ替える。by: 'name'（名前）・'start'（開始フレーム）・'length'（フレーム数）・'target'（当てる先）。
   * desc で逆順。同じ値のものは、いまの順のまま
   */
  sortTakes(by, desc = false) {
    const active = this.takes[this.activeTake] || null;
    const coll = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });
    // 読み込み中の行は、名前（ファイル名）で並べ、ほかの並べ方では後ろに置く
    const keyOf = {
      name: (e) => (e.pending ? e.name : e.take.name),
      start: (e) => (e.pending ? Infinity : +e.take.start),
      length: (e) => (e.pending ? Infinity : (+e.take.end) - (+e.take.start)),
      target: (e) => (e.pending ? '\uffff' : takeTargetLabel(e)),
    }[by];
    if (!keyOf) return false;
    const cmp = (a, b) => {
      const x = keyOf(a), y = keyOf(b);
      const c = typeof x === 'string' ? coll.compare(x, y) : (x === y ? 0 : x - y);
      return desc ? -c : c;
    };
    this.takes = this.takes.map((e, i) => [e, i]).sort((a, b) => cmp(a[0], b[0]) || a[1] - b[1]).map((x) => x[0]);
    this.activeTake = active ? this.takes.indexOf(active) : -1;
    this.takePanel.render();
    return true;
  }

  /** テイクを一覧から消す（選んでいたものなら、シーンのアニメーションに戻す） */
  removeTake(i) {
    if (!this.takes[i]) return;
    const name = this.takes[i].pending ? this.takes[i].name : this.takes[i].take.name;
    if (i === this.activeTake) this.setTake(-1, { quiet: true });
    this.prepared.delete(this.takes[i]);
    this.takes.splice(i, 1);
    if (this.activeTake > i) this.activeTake--;
    this.takePanel.render();
    this.ui.setMessage(`テイク ${name} を一覧から消しました`, 4000);
  }

  renameTake(i, name) {
    const e = this.takes[i];
    const v = String(name || '').trim();
    if (!e || e.pending || !v) return;
    e.take.name = v;
    this.takePanel.render();
  }

  /**
   * 書き出すテイク（当てていた先 appliedTo つき）。indices の -1 はシーンのアニメーション（名前空間ごとに取り出す）。
   * indices を省くと一覧のすべて、一覧が空ならシーンのアニメーション
   */
  takesForExport(indices = null) {
    const sceneTakes = () => (this.sceneAnim && this.data
      ? extractTakes({ ...this.takeScene(), savedTakes: undefined }, this.sceneName || 'scene') : []);
    const ready = this.takes.filter((e) => !e.pending);
    if (!indices) return ready.length ? ready.map(withTarget) : sceneTakes();
    const out = [];
    for (const i of indices) {
      if (i === -1) out.push(...sceneTakes());
      else if (this.takes[i] && !this.takes[i].pending) out.push(withTarget(this.takes[i]));
    }
    return out;
  }

  /** テイクを書き出せる形（JSON の文字列。数値の配列は base64）。indices は takesForExport と同じ */
  takesJson(indices = null) {
    return JSON.stringify(this.takesForExport(indices).map(encodeTake));
  }

  /** テイクを .msva にしてダウンロードする（ブラウザ。Qt 版は Python が書く）。indices を省くとすべて */
  async downloadTakes(indices = null, name = 'takes') {
    const list = this.takesForExport(indices);
    if (!list.length) { this.ui.setMessage('書き出すテイクがありません（シーンにもアニメーションがありません）', 5000); return false; }
    try {
      const bytes = await buildTakesFile(list, { version: VERSION });
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${String(name).replace(/[\\/:*?"<>|]/g, '_') || 'takes'}.msva`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      this.ui.setMessage(`テイクを書き出しました: ${a.download}（${list.length} 個）`, 6000);
      return true;
    } catch (err) {
      this.ui.showError(`テイクを書き出せませんでした。\n${err && err.message || err}`);
      return false;
    }
  }

  /** 当たらなかった結び付けの一覧（行の警告の印から開く） */
  takeMissedText(i) {
    const r = this.takeReport(i);
    if (!r) return '';
    const lines = r.missed.map((m) => `${m.target}.${m.attr}（${reasonText(m.reason)}）`);
    if (r.staticsMissed) lines.push(`キーのない値 ${r.staticsMissed} 個を当てられませんでした`);
    return lines.concat(r.warnings).join('\n');
  }

  /** 現在のフレームの、リグ（カーブ・コンストレイント・IK）を評価した値 { t, r, s }（動かないノードは null） */
  rigValues(ni) {
    const c = this.rig.rest(ni) ? this.rig.chan(ni) : null;
    return c ? { t: c.t.slice(), r: c.r.slice(), s: c.s.slice() } : null;
  }

  /**
   * 保存時のフレームの再現チェック（IK の解き方が Maya と合っているか）。表示は変えない。
   * 戻り値は RigEvaluator.verifySaved() の一覧に frame を足したもの（アニメーションがなければ null）
   */
  verifyRig() {
    if (!this.rig || !this.clip) return null;
    this.rig.evaluate(this.clip.current, undefined, new Map());
    // ファイルに書かれた回転（Maya の答え）と比べる。表示用の行列（nodes の matrix）は、移動などが接続で決まる
    // ノードではバインドポーズ・既定値に置き換えてあるので使わない
    const list = this.rig.verifySaved((ni) => this.rig.fileRestLocal(ni));
    this.applyFrame(this.frame);                       // 表示中のフレームの評価に戻す
    return { frame: this.clip.current, handles: list };
  }

  /** 汎用の経路だけで評価したときの理由（評価のプロファイラに出す） */
  genericReason(posed) {
    const rig = this.rig;
    if (!rig) return '';
    if (posed) return 'ポーズ確認の追加分があるあいだ';
    if (!rig.useCompiled) return '専用の評価を使わない設定';
    if (rig.compiledPlan === undefined) return '最初の評価（このあとで専用の評価の計画を作る）';
    if (rig.ikVariant !== null || rig.aimMode !== null) return '再現チェックの候補を試している';
    return `専用の評価を使えない: ${rig.compiledReason || '理由不明'}`;
  }

  /**
   * いまのフレームの評価と表示を確かめる（評価のプロファイラの［このフレームを確かめる］）。
   *   リグ: 同じフレームを、新しい評価器の汎用の経路（基準）・専用の評価・再生キャッシュ（覚えた値）・いま表示している値で
   *         比べ、違う動くノードを出す
   *   表示: 表示中のオブジェクトのワールド行列を、親から直接たどって求めた値と比べ、違うものを出す
   * @returns { frame, posed, rig: [{ label, compared, diff: [{ name, err }] }], display: { checked, diff: [{ name, err }] } }
   */
  async checkFrame() {
    if (!this.rig || !this.clip || !this.built) return null;
    const f = Math.round(this.frame);
    const nodes = this.data.nodes;
    const nameOf = (ni) => (nodes[ni] && (nodes[ni].path || nodes[ni].name)) || `ノード ${ni}`;
    const staticLocal = (ni) => this.built.nodeObjects[ni].userData.fileMatrix;
    // 再生キャッシュの並び（12 個か 16 個ずつ）の i 番目の行列の 16 個の要素
    const snapMat = (mats, i) => readSnapshotMat(mats, snapshotStride(mats, this.rig.moving.size), i, new Matrix4()).elements;
    const fresh = (compiled) => {
      // 再生に使っている AnimationClip とは別に作る（評価の途中の値を共有しない）
      const clip = new AnimationClip(this.clip.raw);
      clip.start = this.clip.start; clip.end = this.clip.end;
      const r = new RigEvaluator(clip, nodes, staticLocal);
      r.useCompiled = compiled;
      r.setPlaybackLimit(0);
      if (compiled) r.evaluate(f, undefined, new Map());           // 1 回目で専用の評価の計画を作る
      const mats = r.evaluate(f, undefined, new Map());
      return { mats, path: r.lastPath, reason: r.compiledReason };
    };
    const base = fresh(false).mats;                                 // 基準: 汎用の経路
    const err = (a, b) => {
      let e = 0;
      for (let k = 0; k < 16; k++) {
        const d = Math.abs(a[k] - b[k]) / (1 + Math.abs(b[k]));
        if (!(d <= e)) e = Number.isNaN(d) ? Infinity : d;
      }
      return e;
    };
    const compareWith = (label, get) => {
      const diff = [];
      let compared = 0;
      for (const [ni, m] of base) {
        const x = get(ni);
        if (!x) continue;
        compared++;
        const e = err(x, m.elements);
        if (e > 1e-6) diff.push({ name: nameOf(ni), err: e });
      }
      diff.sort((p, q) => q.err - p.err);
      return { label, compared, diff };
    };
    const rig = [];
    const c = fresh(true);
    rig.push(compareWith(c.path === 'compiled' ? '専用の評価' : `専用の評価（使えない: ${c.reason || '不明'}）`, (ni) => c.mats.get(ni) && c.mats.get(ni).elements));
    const snap = this.rig.snapshots.get(f);
    if (snap) {
      const order = new Map([...this.rig.moving].map((ni, i) => [ni, i]));
      const snapMats = this.rig.fullMats(snap);
      rig.push(compareWith('再生キャッシュ（覚えた値）', (ni) => (order.has(ni) ? snapMat(snapMats, order.get(ni)) : null)));
    }
    const posed = !!(this.pose && this.pose.size);
    if (!posed) rig.push(compareWith('いま表示している値', (ni) => this.built.nodeObjects[ni].userData.fileMatrix.elements));
    // 原因の切り分け: 画面側の評価器でキャッシュを使わずに評価した値（時間で変わらない値は、読み込み後の最初の評価の
    // フレームのまま）と、ワーカーと同じ作り方（渡すデータ・評価器）で、このフレームから／再生範囲の先頭から評価した値
    if (!posed) {
      const saved = this.rig.bypassCache;
      this.rig.bypassCache = true;
      let live;
      try { live = this.rig.evaluate(f, undefined, new Map()); } finally { this.rig.bypassCache = saved; }
      rig.push(compareWith('画面側の評価器（キャッシュを使わない）', (ni) => live.get(ni) && live.get(ni).elements));
      this.rig.evaluate(f, undefined, new Map());   // いまのフレームの評価の状態に戻す
    }
    const init = this.bakers && this.bakers.init;
    if (init) {
      const byWorker = (frames, label) => {
        const b = createBaker(init.anim, init.nodes);
        const r = bakeFrames(b, { frames, poses: [] });
        const fr = r.frames.find((x) => x.f === f);
        if (!fr) return;
        const order = new Map([...b.rig.moving].map((ni, i) => [ni, i]));
        rig.push(compareWith(label, (ni) => (order.has(ni) ? snapMat(fr.mats, order.get(ni)) : null)));
      };
      byWorker([f], 'ワーカーと同じ作り方（このフレームから評価）');
      const start = Math.ceil(this.clip.start);
      if (start !== f) byWorker([start, f], `ワーカーと同じ作り方（再生範囲の先頭 ${start} から評価）`);
      // 実際のワーカー（別のスレッド）で評価した値と、ワーカーの中の状態（exprespy などを関数にできたか・専用の評価・問題）
      const order = new Map([...this.rig.moving].map((ni, i) => [ni, i]));
      const info = (x) => (x ? `（自作ノードを関数にした ${x.defsCompiled}/${x.defsTotal}${x.canGenerate ? '' : '・関数を作れない'}・`
        + `専用の評価 ${x.plan ? '使う' : `使わない: ${x.reason || '不明'}`}${x.problems ? `・問題 ${x.problems} 件: ${x.problem}` : ''}）` : '');
      for (const [fresh, label] of [[true, '実際のワーカー（新しく起動して、このフレームを評価）'], [false, '実際のワーカー（いま動いているもの）']]) {
        const r = await this.bakers.probe([f], fresh);
        const fr = r && r.frames.find((x) => x.f === f);
        if (!fr) { rig.push({ label: `${label}: 使えません`, compared: 0, diff: [] }); continue; }
        rig.push(compareWith(label + info(r.info), (ni) => (order.has(ni) ? snapMat(fr.mats, order.get(ni)) : null)));
      }
    }
    // 表示: 親から直接たどったワールド行列と比べる（非表示のものは計算を省いているので比べない）
    const diff = [];
    let checked = 0;
    const truth = new Matrix4(), chain = [];
    this.built.root.traverseVisible((o) => {
      chain.length = 0;
      for (let p = o; p; p = p.parent) chain.push(p.matrix);
      truth.copy(chain.pop());
      while (chain.length) truth.multiply(chain.pop());
      checked++;
      const e = err(o.matrixWorld.elements, truth.elements);
      if (e > 1e-6) {
        const ni = o.userData && Number.isInteger(o.userData.nodeIndex) ? o.userData.nodeIndex : this.built.nodeObjects.indexOf(o);
        diff.push({ name: o.name || (ni >= 0 ? nameOf(ni) : o.type), err: e });
      }
    });
    diff.sort((p, q) => q.err - p.err);
    return { frame: f, posed, rig, display: { checked, diff } };
  }

  /** 評価のプロファイラを開く（Qt:［ウインドウ］→［評価のプロファイラ］、ブラウザ:［ウインドウ］メニュー） */
  showProfiler() {
    if (!this.profilerPanel) this.profilerPanel = new ProfilerPanel(this);
    this.profilerPanel.open();
  }

  /** 評価のプロファイラに出す、シーンの数 */
  profilerScene() {
    const b = this.built;
    if (!b) return null;
    return {
      meshes: b.meshes.length, skinned: b.meshes.filter((e) => e.skinned).length,
      vertices: b.meshes.reduce((s, e) => s + e.vertexCount, 0), joints: b.jointIndices.length,
      curves: this.curves.items.filter(Boolean).length, rigCurves: this.rigCurves ? this.rigCurves.length : 0,
    };
  }

  /** タイムラインを出すか（キーのあるカーブか、frame・time を使う expression があるとき） */
  get hasTimeline() { return !!(this.clip && (this.clip.timeCurves.length || (this.rig && (this.rig.usesTime || this.rig.hasTrax)))); }

  /** フレーム f の姿勢にする（ポーズ確認の追加分はそのまま上に重ねる。リグはポーズ確認の結果も使って評価する） */
  applyFrame(f, light = this.playing) {
    if (!this.clip || !this.built) return;
    // 評価のプロファイラの記録中は、1 フレームの内訳を測る（中で呼び直したときは同じフレームとして測る）
    const prof = this.profiler.recording && !this.profiler.current ? this.profiler.beginFrame(f, this.preparingReason()) : null;
    try { this.applyFrameInner(f, light); } finally { if (prof) this.profiler.endFrame(); }
  }

  /**
   * 評価のプロファイラの記録を始めた・止めた。記録中は再生キャッシュを作らない（ワーカーと CPU を取り合うと、測る値が
   * 大きくなる。作り終えていないときに記録すると跳ねていた）。止めたら続きを作る
   */
  setProfilerRecording(on) {
    this.bakers.setPaused(on);
    if (!on && this.rig) this.scheduleBake();
  }

  /**
   * 評価のプロファイラで、いまのフレームを集計から除く理由（準備中。なければ null）。テクスチャの読み込み中と、読み終えた
   * 直後（GPU への転送・シェーダーの作り直しで描画が重い）。再生キャッシュは、記録中は作らない（scheduleBake）
   */
  preparingReason() {
    const m = this.maps;
    if (m && m.loading > 0) return 'テクスチャの読み込み中';
    if (m && m.lastDone && performance.now() - m.lastDone < 1000) return 'テクスチャを読み終えた直後';
    return null;
  }

  applyFrameInner(f, light) {
    if (this.camEdit && f !== this.camEdit.frame) this.endCameraEdit();   // 動かしたカメラの視点は、フレームが変わると戻す
    const frameChanged = f !== this.frame;
    // フレームを変えただけなら、動くノードの下だけ行列を計算し直せる（その前に全体を計算してあれば）
    const partial = frameChanged && !this.worldNeedsFull;
    this.frame = f;
    // ポーズ確認の追加分（なければ渡さない）。ノードごとの目印を渡し、リグの評価は変わったノードの影響を受ける値だけを
    // 作り直す（リグが読まないノード・前と同じ追加分に戻したときは、キャッシュをそのまま使う）
    const posed = this.pose && this.pose.size > 0;
    const poseOf = posed ? (ni) => (this.pose.has(ni) ? poseMatrix(this.pose.get(ni), new Matrix4()) : null) : undefined;
    const pr = this.profiler.current ? this.profiler : null;
    let tEval = 0, mats;
    if (pr) { tEval = performance.now(); this.rig.profile = pr; }
    try { mats = this.rig.evaluate(f, poseOf, undefined, posed ? this.pose.keys : undefined); } finally { this.rig.profile = null; }
    if (pr) pr.addEval(this.rig, performance.now() - tEval, this.genericReason(posed));
    const mode = this.settings.poseSource;
    const sceneHasBind = hasBindPose(this.built);
    let tSub = pr ? performance.now() : 0;
    // フレームを変えただけで、前のフレームの行列が当てになるとき（fast）は、リグの結果が前と同じノードを飛ばす
    // （写さない・姿勢を組み立て直さない・ワールド行列を計算し直さない。キーが平らなコントローラーなど）。
    // 変わったノードに印を付け、その下だけ計算する（afterPoseChange）。姿勢の基準・ポーズ確認の追加分が変わったら使わない
    const wt = this.worldTrack;
    const key = `${mode}|${sceneHasBind}|${this.pose ? this.pose.version : 0}`;
    const fast = !!(wt && partial && this.worldTrusted && wt.key === key);
    if (wt) { wt.fast = fast; wt.key = key; }
    const changed = fast ? [] : null;
    for (const [ni, m] of mats) {
      const ud = this.built.nodeObjects[ni].userData;
      if (fast) {
        const a = ud.fileMatrix.elements, b = m.elements;
        let same = true;
        for (let i = 0; i < 16; i++) if (a[i] !== b[i]) { same = false; break; }
        if (same) continue;
        changed.push(ni);
      }
      ud.fileMatrix.copy(m);
      ud.baseMatrix.copy(poseBaseMatrix(ud, mode, sceneHasBind));     // バインドポーズではフレームによらない
    }
    if (pr) { const t = performance.now(); pr.sub('matrices', t - tSub); tSub = t; }
    // フレームが変わった: キーのあるチャンネルを動かした分はカーブの値に戻し、その姿勢で評価し直す
    if (frameChanged && !(mode === 'bind' && sceneHasBind) && this.revertKeyedPoses()) {   // バインドポーズの表示では戻さない
      this.applyFrame(f, light);
      if (this.selected >= 0) { this.ui.showPoseFor(this.selected, this.pose.get(this.selected)); this.syncGizmo(); }
      return;
    }
    if (fast) {
      // 変わったノードと、その子（親のスケールの補正）だけ組み立て直す。ワールド行列は変わったノードの下だけ
      const { pos, dirty } = wt, kids = this.built.childrenOf;
      for (const ni of changed) {
        this.pose.apply(ni);
        for (const c of kids[ni]) this.pose.apply(c);
        if (pos[ni] >= 0) dirty[pos[ni]] = 1;
      }
    } else for (const ni of this.animTouched) this.pose.apply(ni);
    if (pr) pr.sub('pose', performance.now() - tSub);
    // カーブの形（バインドポーズの表示では変形前の形）
    const bindView = mode === 'bind' && sceneHasBind;
    let tPart = pr ? performance.now() : 0;
    for (const [ci, gid] of this.rigCurves || []) this.curves.setShape(ci, bindView ? null : this.rig.curveShape(gid));
    if (pr) { const t = performance.now(); pr.add('curves', t - tPart); tPart = t; }
    // 表示（.v など）・カメラの焦点距離などの、接続で決まる値（姿勢の基準によらず、いまのフレームの値）
    if (this.rig.props.length) {
      const props = this.rig.evaluateProps();
      for (const p of props) {
        if (p.kind === 'camera') this.cameraProps.set(p.index, p.values);
        else if (p.kind === 'place2d') this.maps.setPlace2d(p.index, p.values);   // テクスチャの UV の繰り返し・オフセット
      }
      if (this.applyRigVisibility(props)) this.updateVisibility();
    }
    if (pr) pr.add('props', performance.now() - tPart);
    this.timeline.setFrame(f);
    this.curveEditor.setFrame(f);
    this.rigBusy = true;
    try { this.afterPoseChange(light, partial); } finally { this.rigBusy = false; }
    this.updatePlaybackPose();
    this.updateCacheView();
    this.scheduleBake();
    if (frameChanged) this.api.frameChanged();
  }

  /**
   * 再生で使う追加分をリグに伝える。フレームを変えると、キーのあるチャンネルを動かした分はカーブの値に戻る
   * （revertKeyedPoses）ので、それを除いたもの。再生キャッシュはこの追加分で作り、タイムラインの帯もこれを示す
   * （いまのフレームだけで見える値のために、全フレームを作り直さない。戻した姿勢のキャッシュはそのまま使う）
   */
  updatePlaybackPose() {
    if (!this.rig) return;
    const reverts = this.clip && !(this.settings.poseSource === 'bind' && hasBindPose(this.built));
    if (!this.pose || !this.pose.size || !reverts) { this.rig.setPlaybackPose(null); return; }
    const poses = new Map(), keys = new Map();
    let changed = false;
    for (const ni of this.pose.poses.keys()) {
      let p = this.pose.get(ni);
      const keyed = this.keyedOf(ni);
      if (keyed) {
        const after = fixChannels(this.pose.restLocal(ni), p, keyed, this.channelFrame(ni));
        const k = poseKey(after);
        if (k !== this.pose.keys.get(ni)) { changed = true; p = after; }
      }
      if (isIdentityPose(p)) continue;
      poses.set(ni, p);
      keys.set(ni, poseKey(p));
    }
    if (!changed) { this.rig.setPlaybackPose(null); return; }          // 戻る分はない（いまの追加分のまま再生する）
    if (!poses.size) { this.rig.setPlaybackPose(); return; }            // すべて戻る（追加分なし）
    const mats = new Map();
    this.rig.setPlaybackPose((ni) => {
      const p = poses.get(ni);
      if (!p) return null;
      let m = mats.get(ni);
      if (!m) mats.set(ni, m = poseMatrix(p, new Matrix4()));
      return m;
    }, keys);
  }

  /**
   * 再生キャッシュの表示（タイムラインの帯とヘッドアップディスプレイの行）。覚えたフレームが変わったときだけ描き直す
   */
  updateCacheView() {
    const rig = this.hasTimeline ? this.rig : null;
    const st = rig ? rig.playbackStats() : null;
    const frames = rig ? rig.snapshots : null;               // 再生で使うレイヤーのフレーム
    const key = st ? `${st.frames}|${st.bytes}|${st.limit}|${this.clip.start}|${this.clip.end}|${this.settings.hud}` : '';
    if (key === this.cacheViewKey && rig === this.cacheViewRig && frames === this.cacheViewFrames) return;
    this.cacheViewKey = key;
    this.cacheViewRig = rig;
    this.cacheViewFrames = frames;
    this.ui.setCacheNeed(0);
    this.timeline.setCached(st && st.frames ? (f) => frames.has(f) : null);
    if (this.seqPanel) this.seqPanel.setCached(st && st.frames ? (f) => frames.has(f) : null);   // シーケンサの帯も
    // 再生キャッシュを作り終えた（読み込みの経過として Qt のログに出す。アニメーションごとに 1 回）
    const bc = this.bakeClock;
    if (bc && bc.rig === rig && !bc.reported && st && st.limit && frames) {
      let missing = false;
      for (let f = Math.ceil(this.clip.start); f <= this.clip.end; f++) if (!frames.has(f)) { missing = true; break; }
      if (!missing) {
        bc.reported = true;
        this.loadEvent('cache', ((performance.now() - bc.start) / 1000).toFixed(2));
      }
    }
    if (!st || !this.settings.hud || !rig.moving.size) { this.ui.setCacheHud(null); return; }
    if (!st.limit) { this.ui.setCacheHud('キャッシュ オフ', ''); return; }
    let total = 0, have = 0;
    for (let f = Math.ceil(this.clip.start); f <= this.clip.end; f++) { total++; if (frames.has(f)) have++; }
    const size = (b) => (b < MB ? `${Math.max(1, Math.ceil(b / 1024))} KB` : `${(b / MB).toFixed(b >= 100 * MB ? 0 : 1)} MB`);
    const full = st.full && have < total;
    const need = full ? rig.playbackNeed(total) || 0 : 0;
    this.ui.setCacheNeed(need, size(need));
    this.ui.setCacheHud(`キャッシュ ${num(have)} / ${num(total)} フレーム・${size(st.bytes)}${full ? `（上限 ${size(st.limit)}・全フレームには約 ${size(need)}）` : ''}`,
      full ? 'full' : '');
  }

  /** 再生キャッシュを作る順番（まだないフレーム。sequencer.js の bakeOrder）。have(f): もう作ってあるか */
  bakeOrder(have) {
    return bakeOrder({
      start: this.clip.start, end: this.clip.end, frame: this.frame,
      sequence: this.sequence, seqFrame: this.seqFrame, follow: this.seqFollow,
    }, have);
  }

  /** 再生キャッシュの作成を止める（作ったフレームは残る。scheduleBake で続きから作る） */
  stopBake() {
    clearTimeout(this.bakeTimer);
    this.bakeTimer = null;
    if (this.bakeHandle) { (window.cancelIdleCallback || clearTimeout)(this.bakeHandle); this.bakeHandle = null; }
    if (this.bakers) this.bakers.cancel();
  }

  /**
   * 再生キャッシュ（RigEvaluator.bake）を空き時間に少しずつ作る。2 周目を待たずに、再生が実時間で進むようにする。
   * 再生で使う追加分（updatePlaybackPose）のレイヤーを作る。ポーズ確認でリグに効く追加分を変えると、新しいレイヤーを
   * 影響を受けるノードだけ計算して作る（前と同じ追加分に戻せば、前のレイヤーをそのまま使う）
   */
  scheduleBake() {
    if (this.loadBusy) { this.stopBake(); return; }       // 読み込み中は作らない（終わってから作る）
    this.freePlaybackRoom();
    clearTimeout(this.bakeTimer);
    if (this.bakeHandle) { (window.cancelIdleCallback || clearTimeout)(this.bakeHandle); this.bakeHandle = null; }
    if (!this.rig || !this.hasTimeline || this.rig.playbackFull) { this.bakers.cancel(); return; }
    const rig = this.rig;
    // Web Worker で作る（画面のスレッドを止めない・コアの数だけ並べる）。作っている途中なら、再生中も続ける
    // 作る順番は、いまの位置から再生したときに通る順（bakeOrder。シーケンスで見ているときはショットの順）。位置が飛んだとき
    // （シークした・シーケンスで見るを切り替えた）は、作っている途中でも残りを並べ替える（再生中は 1 フレームずつなので変えない）
    const anchor = this.sequence && this.seqFollow ? `s${this.seqFrame}` : `f${this.frame}`;
    const prev = this.bakeAnchor;
    this.bakeAnchor = anchor;
    const jumped = !prev || prev[0] !== anchor[0] || Math.abs(+anchor.slice(1) - +prev.slice(1)) > 2;
    const pose = this.bakers.available ? rig.playbackPoseData() : null;
    if (pose) {
      const todo = () => {
        if (rig !== this.rig || !this.clip) return [];
        const L = rig.layerFor(pose.keys);
        return this.bakeOrder((f) => !!(L && L.frames.has(f)));
      };
      if (this.bakers.request(pose, todo, jumped)) return;
    }
    const idle = window.requestIdleCallback || ((fn) => setTimeout(() => fn({ timeRemaining: () => 8 }), 50));
    const step = (deadline) => {
      this.bakeHandle = null;
      if (rig !== this.rig || !this.clip || rig.playbackFull) return;
      if (this.profiler.recording) return;     // 評価のプロファイラの記録中は作らない（止めたら作り直しを頼む: setProfilerRecording）
      const have = rig.snapshots;
      const todo = this.bakeOrder((f) => have.has(f));
      if (!todo.length) return;
      // 空き時間が残っているあいだ続ける（作り終えたら、いまのフレームの状態に戻す）
      const made = rig.bake(todo, () => deadline.timeRemaining() > 4);
      this.updateCacheView();
      if (this.freePlaybackRoom()) { this.scheduleBake(); return; }
      if (made && made < todo.length) this.bakeHandle = idle(step, { timeout: 2000 });
    };
    // 再生中・ポーズ確認の操作中は作らない（フレームごとに待ち直す。止まってから作り始める）
    this.bakeTimer = setTimeout(() => { this.bakeHandle = idle(step, { timeout: 2000 }); }, 300);
  }

  /** 姿勢の基準（バインドポーズ／ファイルの値）を切り替える（ツールバーのボタン・B キー） */
  togglePoseSource() {
    this.setPoseSource(this.settings.poseSource === 'bind' ? 'file' : 'bind');
  }

  setPoseSource(mode) {
    this.poseSourceChosen = true;
    this.setSetting('poseSource', mode);
    if (this.built && !hasBindPose(this.built)) this.ui.setMessage('このシーンにはバインドポーズの情報がありません（ファイルの値で表示します）');
    else this.ui.setMessage(mode === 'bind' ? 'バインドポーズで表示します' : 'ファイルの値（アニメーションのフレームの姿勢）で表示します');
  }

  /** タイムラインを操作したとき。バインドポーズの表示中なら「ファイルの値」に切り替える（アニメーションが見えないため） */
  ensureAnimatedPose() {
    if (this.settings.poseSource === 'bind' && hasBindPose(this.built)) {
      this.setSetting('poseSource', 'file');
      this.ui.setMessage('アニメーションを確認するため、姿勢の基準を「ファイルの値」に切り替えました', 6000);
    }
  }

  scrubTo(f) {
    if (!this.hasTimeline) return;
    if (this.seqFollow) this.setSequenceFollow(false);   // シーンのタイムラインを操作した
    this.pauseSequence();
    this.pause();
    this.ensureAnimatedPose();
    this.applyFrame(f);
  }

  stepFrame(d) {
    if (!this.hasTimeline) return;
    this.scrubTo(this.clip.wrap(Math.round(this.frame) + d));
  }

  /** 前・次のキー（選択ノードにキーがあればそのノードのキー、なければすべてのキー） */
  stepKey(d) {
    if (!this.hasTimeline) return;
    const times = this.keyTimesForSelection();
    const eps = 1e-6;
    const t = d > 0 ? times.find((x) => x > this.frame + eps) : [...times].reverse().find((x) => x < this.frame - eps);
    if (t !== undefined) this.scrubTo(t);
    else this.ui.setMessage(d > 0 ? 'これより後のキーはありません' : 'これより前のキーはありません');
  }

  goToEdge(d) {
    if (this.hasTimeline) this.scrubTo(d < 0 ? this.clip.start : this.clip.end);
  }

  setPlaybackRange(start, end) {
    if (!this.clip) return;
    if (!(Number.isFinite(start) && Number.isFinite(end))) { this.timeline.setRange(this.clip.start, this.clip.end); return; }
    if (end < start) [start, end] = [end, start];
    this.clip.start = start;
    this.clip.end = end;
    if (this.activeTake >= 0 && this.takes[this.activeTake]) {       // テイクの範囲として覚える（書き出しにも入る）
      const t = this.takes[this.activeTake].take;
      t.start = start;
      t.end = end;
    } else {
      this.sceneRange = [start, end];                               // テイクから戻したときに使う（アニメーションの元の値は変えない）
    }
    this.takePanel.render();
    this.timeline.setRange(start, end);
    this.curveEditor.render();
    if (this.frame < start || this.frame > end) this.scrubTo(Math.min(Math.max(this.frame, start), end));
    this.updateCacheView();
    this.scheduleBake();                                  // 広げた範囲のフレームを作る
  }

  /** 再生／停止（下部の再生ボタン・Alt+V）。シーケンスの再生中は、シーンの再生に切り替えずにシーケンスを止める */
  togglePlay() {
    if (this.seqPlaying) this.pauseSequence();
    else if (this.playing) this.pause();
    else this.play();
  }

  /** 下部の再生ボタンの表示（シーケンスの再生中もシーンのフレームが進むので、停止のボタンにする） */
  updatePlayButton() { this.timeline.setPlaying(this.playing || this.seqPlaying); }

  /** 再生（実時間。間に合わないときはフレームを飛ばす。範囲の最後まで行くと先頭に戻る） */
  play() {
    if (!this.hasTimeline || this.playing || this.loadBusy) return;     // 読み込み中は前のシーンを再生しない
    this.pauseSequence();
    if (this.seqFollow) this.setSequenceFollow(false);
    this.ensureAnimatedPose();
    this.endPoseEdit();
    const from = this.frame >= this.clip.start && this.frame <= this.clip.end ? Math.round(this.frame) : this.clip.start;
    this.endCameraEdit();
    this.playing = true;
    this.api.playbackChanged();
    this.updateNavigation();
    this.updatePlayButton();
    const t0 = performance.now();
    this.startFpsMeter(this.clip.fps);
    const tick = (now) => {
      if (!this.playing || !this.clip) return;
      // requestAnimationFrame の時刻は t0 より前のことがある（そのまま使うと 1 フレーム前に戻る）
      const f = this.clip.wrap(from + Math.floor((Math.max(now - t0, 0) / 1000) * this.clip.fps));
      if (f !== this.frame) { this.applyFrame(f); this.countShownFrame(now); }
      this.playHandle = requestAnimationFrame(tick);
    };
    this.playHandle = requestAnimationFrame(tick);
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    this.api.playbackChanged();
    cancelAnimationFrame(this.playHandle);
    this.updateNavigation();
    this.stopFpsMeter();
    this.updatePlayButton();
    // 再生中は省いていた、パネルの情報を更新する
    if (this.built) this.afterPoseChange();
  }

  keyTimesForSelection() {
    if (!this.clip) return [];
    const own = this.selected >= 0 ? this.clip.keyTimes(this.selected) : [];
    return own.length ? own : this.clip.keyTimes();
  }

  updateTimelineKeys() {
    if (!this.clip) return;
    const own = this.selected >= 0 && this.clip.keyTimes(this.selected).length;
    this.timeline.setKeys(this.keyTimesForSelection(),
      own ? `${this.data.nodes[this.selected].name} のキー` : 'すべてのキー');
  }

  /**
   * ノードを選ぶ。opts.mode: 'replace'（既定。選び直す）・'toggle'（Shift）・'remove'（Ctrl）・'add'（Ctrl+Shift）。
   * opts.mesh: 階層のメッシュの行から選んだときのメッシュの番号（その行を強調する）
   */
  select(ni, opts = {}) {
    if (!this.built || ni < 0 || ni >= this.data.nodes.length) return;
    const mode = opts.mode || 'replace';
    this.setSelection(combineSelection(this.selection, [ni], mode), { ...opts, mesh: mode === 'remove' ? -1 : opts.mesh });
  }

  /**
   * 選択をまとめて決める（list は選んだ順。最後がリード）。空なら選択を解除する。
   * opts.notify: Maya（Qt）へ知らせる  opts.mesh: リードを階層のメッシュの行から選んだときのメッシュの番号
   */
  setSelection(list, opts = {}) {
    if (!this.built) return;
    const nodes = this.data.nodes;
    const sel = [];
    for (const ni of list) if (ni >= 0 && ni < nodes.length && !sel.includes(ni)) sel.push(ni);
    if (!sel.length) { this.clearSelection(opts); return; }
    const ni = sel[sel.length - 1];
    this.selection = sel;
    this.selected = ni;
    this.selectedMesh = opts.mesh != null && opts.mesh >= 0 && this.built.meshes[opts.mesh] && this.built.meshes[opts.mesh].transform === ni ? opts.mesh : -1;
    const set = new Set(sel);
    this.overlay.setSelected(ni, set);
    this.curves.setSelected(ni, set);
    this.updateCameraIcons();
    this.applyShading();
    this.ui.highlightNode(ni, nodes, this.selectedMesh, sel);
    this.ui.showNodeInfo(this.nodeInfo(ni));
    this.ui.showPoseFor(ni, this.pose.get(ni));
    this.ui.setPoseLocks(this.lockedOf(ni));
    this.updateGizmo();
    if (this.settings.weightMode === 'selected') this.applyWeights();
    this.updateTimelineKeys();
    this.curveEditor.setNodes(sel);
    if (opts.notify) this.notifySelection();
    this.api.selectionChanged();
    this.requestRender();
  }

  /** 選択を Maya（Qt）へ知らせる。複数のときはパスを改行で区切る（最後がリード）。選択なしは空文字（Maya の選択も解除する） */
  notifySelection() {
    if (!(this.bridge && this.bridge.nodeSelected) || !this.data) return;
    this.bridge.nodeSelected(this.selection.map((ni) => this.data.nodes[ni].path).join('\n'));
  }

  /** 選択中か */
  isSelected(ni) { return this.selection.includes(ni); }

  /** 選択はそのままで、ni をリードにする（右パネルの一覧から） */
  makeLead(ni) {
    if (!this.selection.includes(ni) || ni === this.selected) return;
    this.setSelection([...this.selection.filter((n) => n !== ni), ni], { notify: true });
  }

  /** 複数選択の数値欄の情報: 成分ごとにノードで値が違うか（mixed[t|r|s][0..2]・any）・数・リードの名前 */
  selectionPoseInfo() {
    const poses = this.selection.map((ni) => this.pose.get(ni));
    const lead = this.pose.get(this.selected);
    const mixed = { any: false };
    for (const k of ['t', 'r', 's']) {
      mixed[k] = [0, 1, 2].map((i) => poses.some((p) => Math.abs(p[k][i] - lead[k][i]) > 1e-6));
      if (mixed[k].some(Boolean)) mixed.any = true;
    }
    return { count: this.selection.length, leadName: this.data.nodes[this.selected].name, mixed };
  }

  /**
   * 数値欄の 1 つの成分（k = 't' | 'r' | 's'、i = 0..2）を、選んだものすべてに同じ値で入れる（Maya のチャンネルボックスと同じ）。
   * ほかの成分はそれぞれの値のまま。ロック・制限はノードごとに守る
   */
  setPoseChannelForSelection(k, i, value) {
    if (!this.pose || !this.selection.length) return;
    for (const ni of this.selection) {
      const p = this.pose.get(ni);
      p[k][i] = value;
      const pose = this.lockedPose(ni, p);
      this.beforeDriverPose(ni);
      this.pose.set(ni, pose);
    }
    this.afterPoseChange();
    this.ui.showPoseFor(this.selected, this.pose.get(this.selected));
    this.syncGizmo();
  }

  selectMesh(mi, opts = {}) {
    if (!this.built) return;
    this.select(this.built.meshes[mi].transform, { notify: true, ...opts, mesh: mi });
  }

  selectByPath(path) {
    if (!this.data) return false;
    const nodes = this.data.nodes;
    let ni = nodes.findIndex((n) => n.path === path);
    if (ni < 0) ni = nodes.findIndex((n) => n.path.endsWith('|' + path.replace(/^\|/, '')) || n.name === path);
    let mesh = -1;
    if (ni < 0) {
      mesh = this.data.meshes.findIndex((m) => m.path === path || m.name === path);
      if (mesh >= 0) ni = this.data.meshes[mesh].transform;
    }
    if (ni < 0) return false;
    this.select(ni, { notify: false, mesh });
    return true;
  }

  /** パスの一覧で選ぶ（Maya の選択に合わせるとき。最後がリード）。見つかった数を返す。空の一覧なら選択を解除する */
  selectByPaths(paths) {
    if (!this.data || !Array.isArray(paths)) return 0;
    if (!paths.length) { this.clearSelection(); return 0; }
    const nodes = this.data.nodes;
    const list = [];
    let mesh = -1;
    for (const path of paths) {
      let ni = nodes.findIndex((n) => n.path === path);
      if (ni < 0) ni = nodes.findIndex((n) => n.path.endsWith('|' + String(path).replace(/^\|/, '')) || n.name === path);
      let mi = -1;
      if (ni < 0) {
        mi = this.data.meshes.findIndex((m) => m.path === path || m.name === path);
        if (mi >= 0) ni = this.data.meshes[mi].transform;
      }
      if (ni < 0) continue;
      list.push(ni);
      mesh = mi;
    }
    if (!list.length) return 0;
    this.setSelection(list, { notify: false, mesh });
    return list.length;
  }

  /** 選択を解除する。opts.notify: Maya（Qt）へ知らせる（何もないところのクリック・Esc など、ビューアで解除したとき） */
  clearSelection(opts = {}) {
    if (!this.built) return;
    const had = this.selection.length > 0;
    this.selected = -1;
    this.selection = [];
    this.selectedMesh = -1;     // 階層のメッシュの行から選んだメッシュ（なければ -1）
    this.picked = null;
    this.marker.visible = false;
    this.overlay.setSelected(-1);
    this.curves.setSelected(-1);
    this.curveEditor.setNode(-1);
    this.updateCameraIcons();
    this.applyShading();
    this.ui.highlightNode(-1, this.data.nodes);
    this.ui.showNodeInfo(null);
    this.ui.showVertexInfo(null);
    this.ui.showPoseFor(-1);
    this.updateGizmo();
    if (this.settings.weightMode === 'selected') this.applyWeights();
    this.updateTimelineKeys();
    if (opts.notify && had) this.notifySelection();
    if (had) this.api.selectionChanged();
    this.requestRender();
  }

  nodeInfo(ni) {
    const n = this.data.nodes[ni];
    const obj = this.built.nodeObjects[ni];
    const usage = (this.built.influenceUsage.get(ni) || []).map((u) => {
      const e = this.built.meshes[u.mesh];
      return { meshName: e.name, count: e.skin.stats.affected[u.slot], total: e.vertexCount };
    });
    const meshes = this.built.meshes.filter((e) => e.transform === ni).map((e) => ({
      index: e.index, selected: e.index === this.selectedMesh,
      name: e.name, vertices: e.vertexCount, faces: e.data.counts.length,
      cluster: e.data.skin ? e.data.skin.cluster : '', skin: e.skin ? e.skin.stats : null,
      normalizeSetting: e.data.skin ? (e.data.skin.normalize ?? 1) : null,
      normalized: e.skin ? e.skin.normalize : false,
    }));
    // このノードがカメラの transform なら、いまのフレームの値（キー・リグで決まる焦点距離など）
    const cameras = [];
    this.cameras.forEach((cam, ci) => {
      if (cam.transform !== ni) return;
      const over = this.cameraProps.get(ci);
      cameras.push({ index: ci, cam, p: cameraParams(cam, over), animated: over ? Object.keys(over) : [],
        viewing: ci === this.viewCamera, render: this.data.render });
    });
    // 複数選んでいれば、選んだ順の一覧（最後がリード）。右パネルの見出しに出す
    const selection = this.selection.length > 1 ? this.selection.map((si) => ({ node: si, name: this.data.nodes[si].name,
      type: this.cameras.some((c) => c.transform === si) ? 'カメラ' : this.data.nodes[si].type, lead: si === this.selected })) : null;
    return {
      node: n,
      selection,
      worldPos: _v.setFromMatrixPosition(obj.matrixWorld).toArray(),
      worldRot: worldRotationDegrees(obj.matrixWorld, (n.attrs && n.attrs.ro) || 0),
      usage, meshes, cameras, posed: this.pose.has(ni),
      hiddenSelf: !!(this.hidden && this.isNodeHidden(ni)),
      hiddenByRig: !!(this.rigHidden && this.rigHidden.has(ni) && !this.rigShown.has(ni) && !this.hidden.has(ni)),
      hiddenByParent: !!(this.hiddenEff && this.hiddenEff[ni] && !(this.hidden && this.isNodeHidden(ni))),
      bindSource: n.bindSource || null,
      bindPoses: n.bindPoses || null,
      unselectable: n.unselectable || null,
      reference: referenceOf(this.data, n.name),
      usingBind: this.settings.poseSource === 'bind' && !!n.bindMatrix,
      drivenBy: n.drivenBy || null,
      animChannels: this.clip ? this.clip.channelsOf(ni) : [],
      rigDrivers: this.rig ? this.rig.driversOf(ni) : [],
      rigStatus: this.rig ? this.rig.statusOf(ni) : null,     // 'estimated'・'unknown'（リグで求められない）・null
      animLoaded: !!this.clip,
      animValues: this.rig ? this.rigValues(ni) : null,
      frame: this.frame,
    };
  }

  /** クリックで選ぶ。mode は select() と同じ（修飾キーから selectionModeOf で決める） */
  pick(ev, mode = 'replace') {
    if (!this.built) return;
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new Vector2(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
    const cam = this.activeCamera();
    this.raycaster.setFromCamera(ndc, cam);
    // Maya のビューポートで選べないもの（テンプレート・リファレンス）は、「選択の制限を無視」がオフなら選ばない
    const force = !!this.settings.pickAll;
    const nodes = this.data.nodes;
    const okNode = (ni) => force || !nodes[ni].unselectable;
    if (this.settings.joints || this.settings.controls) {
      const project = makeProjector(cam, rect.width, rect.height);
      const ni = this.overlay.pick(this.raycaster, { project, x: ev.clientX - rect.left, y: ev.clientY - rect.top });
      if (ni >= 0 && okNode(ni)) { this.select(ni, { notify: true, mode }); return; }
    }
    // カーブ: 画面上で約 5 ピクセル以内を通る線（メッシュより手前なら優先）
    const perPx = this.pixelSize(rect.height);
    const curveHit = this.curves.pick(this.raycaster, perPx * 5, (c) => force || !(c.unselectable || nodes[c.transform].unselectable));
    const useSkin = this.settings.skin;
    if (this.poseDirty) {
      for (const e of this.built.meshes) if (e.skinned) { e.skinned.boundingSphere = null; e.skinned.boundingBox = null; }
      this.poseDirty = false;
    }
    const targets = [];
    const fast = new Map();                              // スキン付きメッシュ → エントリ（skinPick.js で調べる）
    for (const e of this.built.meshes) {
      if (!e.visible || !(force || !e.data.unselectable)) continue;
      const o = useSkin && e.skinned ? e.skinned : e.staticMesh;
      targets.push(o);
      if (o === e.skinned) fast.set(o, e);
    }
    // いちばん手前の当たり（three.js の intersectObjects の先頭と同じ。スキン付きメッシュは骨ごとの行列を 1 回だけ作って調べる）
    const h = intersectNearest(this.raycaster, targets, (o) => fast.get(o));
    if (curveHit.node >= 0 && (!h || curveHit.distance <= h.distance)) {
      this.select(curveHit.node, { notify: true, mode });
      return;
    }
    // 何もないところ: 選び直すときだけ解除する（Maya と同じく、Shift・Ctrl では何もしない）
    if (!h) { if (mode === 'replace') this.clearSelection({ notify: true }); return; }
    const e = this.built.meshes[h.object.userData.meshIndex];
    if (this.settings.pickMode !== 'vertex') {
      // オブジェクトの選択: メッシュの transform を選ぶ
      this.picked = null;
      this.marker.visible = false;
      this.select(e.transform, { notify: true, mode });
      return;
    }
    // face の番号は表示用頂点（UV の継ぎ目で分割）なので、元の頂点番号に戻す
    let best = -1, bestD = Infinity;
    for (const rv of [h.face.a, h.face.b, h.face.c]) {
      const d = renderVertexWorldPosition(e, rv, useSkin, _v2).distanceToSquared(h.point);
      if (d < bestD) { bestD = d; best = originalVertex(e, rv); }
    }
    this.pickVertex(e.index, best);
  }

  /** 画面上の 2 点（clientX, clientY）から、キャンバスの中の矩形（ピクセル。キャンバスの左上が原点） */
  canvasRect(x0, y0, x1, y1) {
    const r = this.canvas.getBoundingClientRect();
    const cl = (v, max) => Math.min(max, Math.max(0, v));
    return normRect(cl(x0 - r.left, r.width), cl(y0 - r.top, r.height), cl(x1 - r.left, r.width), cl(y1 - r.top, r.height));
  }

  /**
   * 矩形選択（Maya のオブジェクトのマーキー選択）。矩形に一部でもかかるもの（メッシュ・カーブ・表示中のジョイントと
   * コントローラー）を選ぶ。隠れて見えないもの（手前のメッシュの後ろ）も選ぶ。Maya で選べないもの（テンプレートなど）は除く
   */
  marqueeSelect(rect, mode = 'replace') {
    if (!this.built) return;
    if (this.settings.pickMode === 'vertex') {
      this.ui.setMessage('矩形選択はオブジェクトの選択のときに使えます（頂点の選択はクリックで 1 つずつ。F8 で切り替え）');
      return;
    }
    const hits = this.nodesInRect(rect);
    if (!hits.length && mode !== 'replace') return;
    this.picked = null;
    this.marker.visible = false;
    this.ui.showVertexInfo(null);
    this.setSelection(combineSelection(this.selection, hits, mode), { notify: true });
    if (hits.length > 1 || this.selection.length > 1) this.ui.setMessage(`${this.selection.length} 個を選択しています（リード: ${this.data.nodes[this.selected]?.name ?? 'なし'}）`);
  }

  /** 矩形（canvasRect の形）にかかるノードの番号（ノード番号の順） */
  nodesInRect(rect) {
    const rc = this.canvas.getBoundingClientRect();
    const project = makeProjector(this.activeCamera(), rc.width, rc.height);
    const force = !!this.settings.pickAll;
    const nodes = this.data.nodes;
    const okNode = (ni) => force || !nodes[ni].unselectable;
    const out = new Set();
    // ジョイント（表示しているもの）: 中心が矩形の中。コントローラー: 線が矩形にかかる
    if (this.settings.joints && this.overlay.jointGroup.visible) {
      for (const ni of this.overlay.joints) {
        if (out.has(ni) || !okNode(ni) || (this.hiddenEff && this.hiddenEff[ni])) continue;
        _v2.setFromMatrixPosition(this.built.nodeObjects[ni].matrixWorld);
        if (pointHitsRect(_v2.x, _v2.y, _v2.z, project, rect)) out.add(ni);
      }
    }
    if (this.settings.controls && this.overlay.controlGroup.visible) {
      // 目印の線が一部でも矩形にかかる（Maya と同じ）
      for (const ni of this.overlay.ctrl.inRect(project, rect)) if (okNode(ni)) out.add(ni);
    }
    // カーブ: 線が矩形にかかる
    for (const it of this.curves.items) {
      if (!it || !it.line.visible || out.has(it.node)) continue;
      if (!(force || !(it.entry.unselectable || nodes[it.node].unselectable))) continue;
      const pos = it.line.geometry.getAttribute('position');
      const lineWorld = leafWorldMatrix(it.line);
      const w = new Float32Array(pos.count * 3);
      for (let k = 0; k < pos.count; k++) {
        _v2.fromBufferAttribute(pos, k).applyMatrix4(lineWorld);
        w[k * 3] = _v2.x; w[k * 3 + 1] = _v2.y; w[k * 3 + 2] = _v2.z;
      }
      if (polylineHitsRect(w, project, rect)) out.add(it.node);
    }
    // メッシュ: 頂点か面が矩形にかかる（スキンは変形後の形で）
    const useSkin = this.settings.skin;
    for (const e of this.built.meshes) {
      if (!e.visible || out.has(e.transform) || !(force || !e.data.unselectable)) continue;
      const geo = e.geometry;
      const n = geo.attributes.position.count;
      const w = new Float32Array(n * 3);
      // スキン付きメッシュは、変形した位置（skinPick.js。骨ごとの行列を 1 回だけ作る）をまとめて使う。値は頂点ごとに求めるのと同じ
      if (!(useSkin && e.skinned && skinnedWorldPositions(e, leafWorldMatrix(e.skinned), w))) {
        for (let rv = 0; rv < n; rv++) {
          renderVertexWorldPosition(e, rv, useSkin, _v2);
          w[rv * 3] = _v2.x; w[rv * 3 + 1] = _v2.y; w[rv * 3 + 2] = _v2.z;
        }
      }
      if (trianglesHitRect(w, geo.index ? geo.index.array : null, project, rect)) out.add(e.transform);
    }
    return [...out].sort((a, b) => a - b);
  }

  pickVertex(mi, v) {
    this.picked = { mesh: mi, vertex: v };
    this.updateMarker();
    this.ui.showVertexInfo(this.vertexInfo());
    this.requestRender();
  }

  vertexInfo() {
    if (!this.picked || !this.built) return null;
    const e = this.built.meshes[this.picked.mesh];
    const v = this.picked.vertex;
    const useSkin = this.settings.skin && !!e.skinned;
    const worldPos = vertexWorldPosition(e, v, useSkin, _v2).toArray();
    const base = { meshName: e.name, vertex: v, worldPos, skinned: !!e.skin };
    if (!e.skin) return base;
    const nodes = this.data.nodes;
    const weights = vertexWeights(e.skin, v).map((w) => {
      const ni = e.data.skin.influences[w.slot];
      return { name: nodes[ni].name, path: nodes[ni].path, nodeIndex: ni, weight: w.weight, effective: w.effective, assigned: !!w.assigned };
    });
    return { ...base, weights, sum: weights.reduce((s, w) => s + w.weight, 0), normalized: e.skin.normalize,
      assigned: weights.some((w) => w.assigned), distribution: e.data.skin.weightDistribution === 1 ? '近傍' : '距離' };
  }

  updateMarker() {
    if (!this.picked || !this.built) { if (this.marker) this.marker.visible = false; return; }
    const e = this.built.meshes[this.picked.mesh];
    vertexWorldPosition(e, this.picked.vertex, this.settings.skin && !!e.skinned, _v2);
    const pos = this.marker.geometry.attributes.position;
    pos.setXYZ(0, _v2.x, _v2.y, _v2.z);
    pos.needsUpdate = true;
    this.marker.visible = true;
  }

  // ------------------------------------------------------------------ ポーズ確認
  /** パネルの入力欄から（{t, r, s}） */
  setPoseForSelected(pose) {
    if (this.selected >= 0) this.setPose(this.selected, pose);
  }

  setPose(ni, pose) {
    if (!this.pose) return;
    pose = this.lockedPose(ni, pose);
    this.beforeDriverPose(ni);
    this.pose.set(ni, pose);
    this.afterPoseChange();
    if (ni === this.selected) { this.ui.showPoseFor(ni, pose); this.syncGizmo(); }
  }

  /** ノードの回転の値の分け方（回転順・jointOrient・rotateAxis。度） */
  channelFrame(ni) {
    const rest = this.rig ? this.rig.rest(ni) : null;
    const a = this.data.nodes[ni].attrs || {};
    const roOf = (v) => (typeof v === 'string' ? Math.max(0, ['xyz', 'yzx', 'zxy', 'xzy', 'yxz', 'zyx'].indexOf(v)) : Math.round(v || 0));
    const isJoint = this.data.nodes[ni].type === 'joint';
    if (rest) return { ro: rest.ro || 0, jo: isJoint ? rest.jo || null : null, ra: rest.ra || null };
    return { ro: roOf(a.ro), jo: isJoint ? a.jo || null : null, ra: a.ra || null };
  }

  /** ハンドルで一緒に動かすノード（リードと、複数選んでいるときのほかの選択。選んだノードの子孫は親と一緒に動くので除く） */
  gizmoNodes() {
    if (this.selected < 0) return [];
    if (this.selection.length < 2) return [this.selected];
    const nodes = this.data.nodes, set = new Set(this.selection);
    const underSelected = (ni) => { for (let p = nodes[ni].parent; p >= 0; p = nodes[p].parent) if (set.has(p)) return true; return false; };
    return [this.selected, ...this.selection.filter((ni) => ni !== this.selected && !underSelected(ni))];
  }

  /** ハンドルの灰色にする軸（tool のチャンネルを、一緒に動かすノードすべてでロックしている軸。[X, Y, Z] か null） */
  gizmoLocks(tool = this.settings.tool) {
    const key = { translate: 't', rotate: 'r', scale: 's' }[tool];
    if (!key) return null;
    return commonLocks(this.gizmoNodes().map((ni) => (this.lockedOf(ni) || {})[key] || null));
  }

  /** ロックした軸（灰色）のハンドルを押したときの説明 */
  showLockedHandleMessage(axis) {
    if (this.selected < 0) return;
    const mode = this.gizmo.mode;
    const label = { translate: '移動', rotate: '回転', scale: 'スケール' }[mode] || '';
    const key = { translate: 't', rotate: 'r', scale: 's' }[mode];
    const locks = this.gizmoLocks(mode) || [];
    const names = ['X', 'Y', 'Z'].filter((a, i) => locks[i]).map((a) => `${key}${a.toLowerCase()}`);
    const axisText = axis === 'E' || axis === 'XYZE' || axis === 'XYZ' ? '' : ` ${axis} `;
    const n = this.gizmoNodes().length;
    const who = n > 1 ? `選んだ ${n} 個すべてで、` : `${this.data.nodes[this.selected].name} の`;
    this.ui.setMessage(`${who}${label}${axisText}は Maya でロックされているため動かせません（ロック: ${names.join('・')}）`, 4000);
  }

  /** Maya でロックした移動・回転・スケール（{ t | r | s: [X, Y, Z] } か null） */
  lockedOf(ni) {
    return this.data && this.data.nodes[ni] ? this.data.nodes[ni].locked || null : null;
  }

  /**
   * ポーズ確認の追加分を、Maya で動かせる範囲のものにする（Maya ではロックした属性は動かせず、移動・回転・スケールの
   * 制限（limit）の外には出ない）
   */
  lockedPose(ni, pose) {
    if (!this.pose) return pose;
    const locked = this.lockedOf(ni);
    if (hasFixed(locked)) pose = fixChannels(this.pose.restLocal(ni), pose, locked, this.channelFrame(ni));
    const ch = this.limitChannels(ni);
    return ch ? limitPose(ch.c, ch.isScale, pose) : pose;
  }

  /**
   * 制限（limit）のあるノードの、いまのチャンネルの値 { c, isScale }（制限がなければ null）。リグで値の決まるノードは
   * いまのフレームの評価の値、それ以外はファイルの値（共通 JSON の nodes の attrs・pivots・limits）
   */
  limitChannels(ni) {
    if (this.rig && this.rig.rest(ni)) {
      const c = this.rig.chan(ni);
      return c && c.lim ? { c, isScale: this.rig.isScaleOf(ni) } : null;
    }
    const c = this.data ? nodeChannels(this.data.nodes[ni]) : null;
    return c ? { c, isScale: null } : null;
  }

  /** キーのあるチャンネル（カーブで決まる移動・回転・スケールの成分。{ t | r | s: [X, Y, Z] } か null） */
  keyedOf(ni) {
    if (!this.clip) return null;
    const out = { t: [false, false, false], r: [false, false, false], s: [false, false, false] };
    const mark = (attr) => {
      const m = /^([trs])([xyz])?$/.exec(attr);
      if (!m) return;
      if (m[2]) out[m[1]]['xyz'.indexOf(m[2])] = true;
      else out[m[1]] = [true, true, true];
    };
    const e = this.clip.byNode.get(ni);
    for (const ch of e ? e.channels : []) mark(ch.attr);
    const g = this.rig && this.rig.dagGraph ? this.rig.dagGraph.get(ni) : null;
    for (const [attr, src] of Object.entries((g && g.inputs) || {})) if (src.curve !== undefined) mark(attr);
    return hasFixed(out) ? out : null;
  }

  /**
   * フレームが変わったとき: ポーズ確認でキーのあるチャンネルを動かしていたら、その成分をカーブの値に戻す
   * （Maya と同じく、キーを打たずに動かした値はフレームを変えると戻る。キーのない成分はそのまま）。
   * 元に戻す（Ctrl+Z）で取り消せるよう、1 つの操作として記録する。ハンドルのドラッグ・数値入力の途中（再生中に
   * 動かしているときなど）は、フレームごとに別の操作にせず、記録中の操作にまとめる。戻したら true
   */
  revertKeyedPoses() {
    if (!this.pose || !this.pose.size || !this.clip) return false;
    const list = [];
    for (const ni of [...this.pose.poses.keys()]) {
      const keyed = this.keyedOf(ni);
      if (!keyed) continue;
      const before = this.pose.get(ni);
      const after = fixChannels(this.pose.restLocal(ni), before, keyed, this.channelFrame(ni));
      const same = ['t', 'r', 's'].every((k) => before[k].every((v, i) => Math.abs(v - after[k][i]) < 1e-9));
      if (!same) list.push([ni, after]);
    }
    if (!list.length) return false;
    if (this.edit) {
      this.extendPoseEdit(list.map(([ni]) => ni));
      for (const [ni, p] of list) this.pose.set(ni, p);
      return true;
    }
    this.beginPoseEdit(list.map(([ni]) => ni), 'キーのある値をカーブに戻す', list.length > 1);
    for (const [ni, p] of list) this.pose.set(ni, p);
    this.endPoseEdit();
    return true;
  }

  /** 記録中の操作に、ノードを加える（変える前の姿勢を覚える。すでに入っていれば何もしない） */
  extendPoseEdit(nodes) {
    const e = this.edit;
    if (!e) return;
    for (const ni of nodes) {
      if (ni < 0 || e.nodes.includes(ni)) continue;
      e.nodes.push(ni);
      e.before.push([ni, this.snapshotPose(ni)]);
    }
  }

  resetPose(ni) {
    if (ni < 0 || !this.pose) return;
    this.endPoseEdit();
    this.beginPoseEdit([ni], 'ノードを戻す');
    this.pose.reset(ni);
    this.endPoseEdit();
    this.afterPoseChange();
    this.ui.showPoseFor(ni, identityPose());
  }

  /** 複数のノードの動かした分を、まとめて 1 操作で戻す（右パネルの［選択を戻す］） */
  resetPoses(list) {
    list = (list || []).filter((ni) => ni >= 0);
    if (!this.pose || !list.length) return;
    if (list.length === 1) { this.resetPose(list[0]); return; }
    this.endPoseEdit();
    this.beginPoseEdit(list, `選択を戻す（${list.length} 個）`, true);
    for (const ni of list) this.pose.reset(ni);
    this.endPoseEdit();
    this.afterPoseChange();
    if (this.selected >= 0) this.ui.showPoseFor(this.selected, this.pose.get(this.selected));
  }

  resetAllPoses() {
    if (!this.pose) return;
    this.endPoseEdit();
    this.beginPoseEdit([...this.pose.poses.keys()], 'すべて戻す', true);
    this.pose.resetAll();
    this.endPoseEdit();
    this.afterPoseChange();
    if (this.selected >= 0) this.ui.showPoseFor(this.selected, identityPose());
  }

  // ------------------------------------------------------------------ 元に戻す・やり直し
  snapshotPose(ni) {
    return this.pose && this.pose.has(ni) ? this.pose.get(ni) : null;
  }

  /** 操作の記録を始める（すでに記録中なら何もしない）。終わったら endPoseEdit() */
  beginPoseEdit(nodes, label, noNodeName = false) {
    if (this.edit || !this.pose) return;
    nodes = nodes.filter((ni) => ni >= 0);
    if (!nodes.length) return;
    const name = !noNodeName && nodes.length === 1 && this.data ? `（${this.data.nodes[nodes[0]].name}）` : '';
    this.edit = { label: label + name, nodes, before: nodes.map((ni) => [ni, this.snapshotPose(ni)]) };
  }

  endPoseEdit() {
    const e = this.edit;
    if (!e) return;
    this.edit = null;
    const after = e.nodes.map((ni) => [ni, this.snapshotPose(ni)]);
    if (!sameChanges(e.before, after)) this.history.push({ label: e.label, before: e.before, after });
  }

  /** ハンドルをドラッグ中は、元に戻す・やり直しを受け付けない（ドラッグの記録が途中で切れ、動かした分を戻せなくなるため） */
  historyBlocked() {
    if (!this.gizmoDragging) return false;
    this.ui.setMessage('ハンドルの操作中は、元に戻す・やり直しはできません（ボタンを離してから）');
    return true;
  }

  undo() {
    if (this.historyBlocked()) return false;
    this.endPoseEdit();
    const e = this.history.undo();
    this.ui.setMessage(e ? `元に戻しました: ${e.label}` : '元に戻せる操作はありません');
    return !!e;
  }

  redo() {
    if (this.historyBlocked()) return false;
    this.endPoseEdit();
    const e = this.history.redo();
    this.ui.setMessage(e ? `やり直しました: ${e.label}` : 'やり直せる操作はありません');
    return !!e;
  }

  /** 履歴の変更一覧（[ノード番号, 姿勢 or null]）を適用する */
  applyPoseChanges(changes) {
    if (!this.pose) return;
    for (const [ni, p] of [...changes].sort((a, b) => a[0] - b[0])) this.pose.set(ni, p || identityPose());
    // 1 つのノードだけの操作なら、そのノードを選択して変化を見やすくする
    if (changes.length === 1 && changes[0][0] !== this.selected) this.select(changes[0][0], { notify: false });
    this.afterPoseChange();
    if (this.selected >= 0) this.ui.showPoseFor(this.selected, this.pose.get(this.selected));
  }

  // ------------------------------------------------------------------ 警告
  onWarningsChanged(list) {
    // Qt には一覧と、分類ごとに見出し・仕切りで分けた文章を送る（warnGroups.js。ブラウザのダイアログと同じ分け方）
    if (!this.bridge || !this.bridge.warningsChanged) return;
    // links: 文章の中のノードの名前の場所 [開始, 終わり, [ノードの番号]]（Qt のパネルでクリックできるようにする）
    const text = warningsText(list);
    const links = findNodeNames(text, nodeLookup(this.data)).map((f) => [f.start, f.end, f.nodes]);
    this.bridge.warningsChanged(JSON.stringify({ list, text, links }));
  }

  /** 警告の中のノードの名前をクリックした: 選んで、階層でも見えるようにする */
  selectFromWarning(nodes) {
    if (!this.built || !nodes.length) return;
    this.setSelection(nodes, { notify: true });
    this.ui.revealSelected();
    this.ui.setMessage(`${this.data.nodes[this.selected].name} を選択しました${nodes.length > 1 ? `（同じ名前のノード ${nodes.length} 個）` : ''}。F で画面に収めます`, 6000);
  }

  /** 警告の一覧を開く（Qt では別ウィンドウ、ブラウザではページ内のダイアログ） */
  showWarnings() {
    if (this.bridge && this.bridge.showWarnings) this.bridge.showWarnings();
    else this.ui.openWarningDialog();
  }

  historyChanged(h) {
    this.ui.setHistoryState(h);
    if (this.bridge && this.bridge.historyChanged) this.bridge.historyChanged(h.canUndo, h.canRedo, h.undoLabel, h.redoLabel);
  }

  /**
   * フレームごとのワールド行列の計算の準備（一覧を作り直したとき）。ノード番号 → 一覧の中の位置と、変わったノードの印
   */
  trackWorld() {
    const wl = this.worldList;
    this.worldTrusted = false;
    if (!wl) { this.worldTrack = null; return; }
    const at = new Map(wl.map((o, i) => [o, i]));
    const pos = new Int32Array(this.built.nodeObjects.length).fill(-1);
    this.built.nodeObjects.forEach((o, ni) => { const i = at.get(o); if (i !== undefined) pos[ni] = i; });
    this.worldTrack = { pos, dirty: new Uint8Array(wl.length), fast: false, key: null };
  }

  /** @param light 再生中など、パネルの情報の更新を省くとき */
  /**
   * @param partial フレームを変えただけのとき（applyFrame から）: 動くノードの下だけ行列を計算し直す（ほかのノードの行列は
   *   前の計算のまま正しい）。それ以外（ポーズ確認・設定の変更など、外から呼んだとき）は全体を計算し直す
   */
  afterPoseChange(light = false, partial = false) {
    // リグがあれば、ポーズ確認の結果（コントローラーの移動など）でコンストレイント・IK を評価し直す
    if (this.rig && this.rig.hasGraph && !this.rigBusy) {
      this.worldNeedsFull = true;
      this.applyFrame(this.frame, light);
      return;
    }
    const pr = this.profiler.current ? this.profiler : null;
    let tSub = pr ? performance.now() : 0;
    if (partial && !this.worldNeedsFull && this.touchedRoots) {
      // 動くノードの下だけ。木をたどらずに、親が先の平らな一覧で計算する（sceneBuilder.js）。前のフレームから
      // リグの結果が変わったノードの下だけ（applyFrameInner の fast）
      const wl = this.worldList, wt = this.worldTrack;
      if (wl) {
        let n;
        if (wt.fast) n = updateWorldListDirty(wl, wt.dirty);
        else {
          // すべて組み立て直したフレーム: 一覧のすべてを計算する（次のフレームからは変わったノードの下だけ）
          wt.dirty.fill(0);
          updateWorldList(wl);
          n = wl.length;
          this.worldTrusted = true;
        }
        wt.fast = false;
        if (pr) pr.count('world', n, wl.length);
      } else for (const o of this.touchedRoots) o.updateMatrixWorld(true);
    } else {
      this.built.root.updateMatrixWorld(true);
      this.worldNeedsFull = false;
      this.worldTrusted = false;
    }
    this.worldFresh = true;                 // 次の描画では、シーン全体の行列を強制的に計算し直さない（render）
    if (pr) { const t = performance.now(); pr.sub('world', t - tSub); tSub = t; }
    this.overlay.update();
    if (pr) pr.sub('overlay', performance.now() - tSub);
    this.poseDirty = true;
    this.updateMarker();
    if (!light && this.picked) this.ui.showVertexInfo(this.vertexInfo());
    if (!light && this.selected >= 0) this.ui.showNodeInfo(this.nodeInfo(this.selected));
    if (!light) this.updateToolbarHints();
    if (!this.gizmoDragging) this.syncGizmo(false, true);
    this.requestRender();
  }

  /** リグを動かすノード（コントローラーなど）をポーズ確認で動かすときは、骨が動いて見えるよう「ファイルの値」にする */
  beforeDriverPose(ni) {
    if (this.rig && this.rig.drivers.has(ni) && this.settings.poseSource === 'bind' && hasBindPose(this.built)) {
      this.setSetting('poseSource', 'file');
      this.ui.setMessage('コントローラーの動きを確認するため、姿勢の基準を「ファイルの値」に切り替えました', 6000);
    }
  }

  /** 選択と操作モードに合わせてハンドルを付け外しする */
  updateGizmo() {
    if (!this.gizmo) return;
    const tool = this.settings.tool;
    if (!this.built || this.selected < 0 || tool === 'select') {
      this.gizmo.detach();
    } else {
      // 代理オブジェクトを選択ノードの位置に合わせてから付ける
      this.syncGizmo(true);
      this.gizmo.setMode(tool);
      this.gizmo.setSpace(this.settings.space);
      // Maya と同じく、ロックした成分（移動・回転・スケール）の軸のハンドルは灰色で表示し、つかめない
      // （3 成分ともロックならすべて灰色。平面・中央のハンドルは、含む軸がすべてロックのときだけ灰色で、一部なら結果で固定する）。
      // 複数選んでいるときは、一緒に動かすノードすべてでロックしている軸だけ（動かせるノードがあればつかめ、ノードごとに固定する）
      this.gizmo.setLockedAxes(this.gizmoLocks(tool));
      if (this.gizmo.object !== this.poseProxy) this.gizmo.attach(this.poseProxy);
    }
    this.requestRender();
  }

  /** 代理オブジェクトを、選択ノードの基準フレームと現在の追加分に合わせる */
  /** @param worldReady ノードのワールド行列を計算したばかり（afterPoseChange から。シーン全体を計算し直さない） */
  syncGizmo(force = false, worldReady = false) {
    if (!this.gizmo || this.selected < 0 || !this.pose) return;
    if (!force && !this.gizmo.object) return;
    if (!worldReady) this.built.root.updateMatrixWorld(true);
    this.pose.frameMatrix(this.selected, this.poseFrame.matrix);
    const p = this.pose.get(this.selected);
    this.poseProxy.position.fromArray(p.t);
    poseQuaternion(p, this.poseProxy.quaternion);
    this.poseProxy.scale.fromArray(p.s);
    this.poseFrame.updateMatrixWorld(true);
  }

  /** ハンドルを動かしたとき: 代理オブジェクトの変換を追加分として適用する */
  onGizmoChange() {
    if (this.selected < 0 || !this.pose) return;
    const pr = this.poseProxy;
    let pose = poseFromTransform(pr.position, pr.quaternion, pr.scale);
    // スケールを 0 付近で止めたときは代理オブジェクトにも反映する
    pr.scale.fromArray(pose.s);
    // Maya でロックしたチャンネルは変えない（ハンドルはドラッグを終えたときに結果の位置へ戻す）。
    // 一緒に動かすノードには、リードのロック・制限で固定する前の量（ハンドルを動かした量）を伝え、ノードごとに固定する
    // （リードでロックした軸でも、ほかのノードはその軸に動かせる）
    const handled = pose;
    pose = this.lockedPose(this.selected, pose);
    this.beforeDriverPose(this.selected);
    this.pose.set(this.selected, pose);
    if (this.gizmoGroup) this.applyGizmoGroup(handled);
    this.afterPoseChange();
    this.ui.showPoseFor(this.selected, pose);
  }

  /**
   * 複数選んでいるときにハンドルで一緒に動かすノード（リード以外。選んだノードの子孫は親と一緒に動くので除く）の、
   * ドラッグを始めたときの姿勢と基準フレーム。一緒に動かすものがなければ null
   */
  gizmoGroupStart() {
    if (!this.pose || this.selection.length < 2 || this.selected < 0) return null;
    this.built.root.updateMatrixWorld(true);
    const others = this.gizmoNodes().slice(1)
      .map((ni) => ({ ni, start: this.pose.get(ni), frame: this.pose.frameMatrix(ni, new Matrix4()) }));
    if (!others.length) return null;
    return { lead: this.pose.get(this.selected), leadFrame: this.pose.frameMatrix(this.selected, new Matrix4()), others };
  }

  /** リードをハンドルで動かした分を、一緒に動かすノードに加える（Maya で複数選んで動かすのと同じ） */
  applyGizmoGroup(leadPose) {
    const g = this.gizmoGroup;
    const world = this.settings.space === 'world';
    for (const o of g.others) {
      const p = this.lockedPose(o.ni, propagatePoseDelta(this.gizmo.mode, world, g.lead, leadPose, g.leadFrame, o.start, o.frame));
      this.beforeDriverPose(o.ni);
      this.pose.set(o.ni, p);
    }
  }

  // ------------------------------------------------------------------ ツールバーの状態
  /**
   * いまの表示設定では押しても見た目が変わらない切り替えに、理由を付けて示す（押せないのではなく、効果がない）。
   * 例: ワイヤーのみの表示中のワイヤー、ウェイトの表示中のテクスチャ、ジョイントを隠しているときの前面表示
   */
  updateToolbarHints() {
    const st = this.settings, b = this.built;
    const hints = {};
    if (!b) {
      for (const id of ['opt-wire', 'opt-tex', 'opt-skin', 'opt-joints', 'opt-controls', 'opt-curves', 'opt-xray', 'opt-bind']) hints[id] = 'シーンを読み込むと使えます';
      this.ui.setToolbarHints(hints);
      return;
    }
    const hasSkin = b.meshes.some((e) => e.skinned);
    const hasBind = hasBindPose(b);
    if (st.shading === 'none') hints['opt-wire'] = 'ワイヤーのみの表示（4）では、常にワイヤーを表示します（5 でシェーディングに戻す）';
    if (st.weightMode !== 'off') hints['opt-tex'] = 'ウェイトの表示中は、テクスチャとマテリアルの色を表示しません';
    else if (st.shading === 'none') hints['opt-tex'] = 'ワイヤーのみの表示（4）では、テクスチャを表示しません';
    else if (!(this.data.materials || []).length) hints['opt-tex'] = 'このシーンにはマテリアル・テクスチャがありません';
    if (!hasSkin) hints['opt-skin'] = 'スキン（skinCluster）のあるメッシュがありません';
    else if (st.poseSource === 'bind' && hasBind && !(this.pose && this.pose.size)) {
      hints['opt-skin'] = 'バインドポーズでは、スキン変形の有無で形は変わりません（B でファイルの値にするか、ポーズ確認で動かすと違いが出ます）';
    }
    if (!b.jointIndices.length) hints['opt-joints'] = 'ジョイントがありません';
    if (!(this.overlay.controls || []).length) {
      hints['opt-controls'] = this.rig ? 'カーブの形のないコントローラーがありません（カーブのコントローラーはカーブの表示で切り替えます）'
        : 'コントローラーはアニメーション（リグ）を読み込むと表示します';
    }
    const controlsShown = st.controls && (this.overlay.controls || []).length;
    if (!st.joints && !controlsShown) hints['opt-xray'] = 'ジョイント・コントローラーを表示していないため効果がありません（J でジョイント、L でコントローラーを表示）';
    if (!this.curves.items.some(Boolean)) hints['opt-curves'] = 'このシーンには NURBS カーブがありません';
    if (!hasBind) hints['opt-bind'] = 'このシーンにはバインドポーズの情報がありません（ファイルの値で表示します）';
    this.ui.setToolbarHints(hints);
  }

  // ------------------------------------------------------------------ 再生のフレームレート（ヘッドアップディスプレイ）
  /**
   * 再生を始めたとき。再生は実時間で、描画が間に合わないとフレームを飛ばすので、
   * 実際に表示できたフレーム数（直近 1 秒）を、シーンのフレームレート（目標）と並べて表示する
   */
  startFpsMeter(target) {
    this.fpsMeter = { target, times: [], start: performance.now(), shown: 0, shownAt: 0, first: 0, last: 0 };
    this.updateHud(true);
  }

  /** 再生で新しいフレームを表示したとき */
  countShownFrame(now) {
    const m = this.fpsMeter;
    if (!m) return;
    m.times.push(now);
    if (!m.shown) m.first = now;
    m.last = now;
    m.shown++;
    while (m.times.length && m.times[0] < now - 1000) m.times.shift();
    if (now - m.shownAt > 250) { m.shownAt = now; this.updateHud(); }   // 表示の更新は 1 秒に 4 回まで
  }

  stopFpsMeter() {
    const m = this.fpsMeter;
    if (!m) return;
    const sec = (m.last - m.first) / 1000;                    // 最初と最後に表示したフレームの間
    // 直前の再生の平均（再生は時間からフレームを決めるので目標を超えない。超えるのは表示の間隔の量子化の誤差）
    m.average = sec > 0.25 ? Math.min((m.shown - 1) / sec, m.target) : null;
    m.stopped = true;
    this.updateHud();
  }

  /** 直近 1 秒のフレームレート（フレームが 2 つ以上あるとき） */
  currentFps() {
    const t = this.fpsMeter ? this.fpsMeter.times : [];
    if (t.length < 2) return null;
    return Math.min(((t.length - 1) * 1000) / Math.max(t[t.length - 1] - t[0], 1), this.fpsMeter.target);
  }

  updateHud(starting = false) {
    const m = this.fpsMeter;
    const show = !!(this.settings.hud && this.built && (this.hasTimeline || this.sequence));
    let text = '', cls = 'idle';
    if (show) {
      const target = (m && m.target) || (this.clip && this.clip.fps) || 24;
      const f1 = (v) => v.toFixed(1);
      if (m && !m.stopped) {
        const fps = starting ? null : this.currentFps();
        text = `再生 ${fps === null ? '--.-' : f1(fps)} / ${f1(target)} fps`;
        // 立ち上がり（0.5 秒）を過ぎて、目標の 9 割に届かなければ処理落ち
        cls = fps !== null && performance.now() - m.start > 500 && fps < target * 0.9 ? 'slow' : '';
      } else {
        text = m && m.average ? `直前の再生 ${f1(m.average)} / ${f1(target)} fps` : `${f1(target)} fps`;
      }
    }
    this.ui.setHud(show ? text : null, cls);
  }

  // ------------------------------------------------------------------ カメラシーケンサ
  /** シーケンスのフレームを f にする。follow: true ならビューポートもシーケンスで表示する */
  setSequenceFrame(f, opts = {}) {
    if (!this.sequence) return;
    this.seqFrame = Math.min(Math.max(f, this.sequence.start), this.sequence.end);
    if (this.seqPlaying) this.seqClock = { from: this.seqFrame, t0: performance.now() };   // 再生中なら、ここから再生を続ける
    if (opts.follow && !this.seqFollow) this.seqFollow = true;
    if (this.seqFollow) this.applySequence();
    this.updateSequencePanel();
  }

  setSequenceFollow(on) {
    this.seqFollow = !!on && !!this.sequence;
    if (this.seqFollow) this.applySequence();
    else this.pauseSequence();
    this.updateSequencePanel();
  }

  /** いまのシーケンスのフレームのショットの、カメラとシーンのフレームにする */
  applySequence() {
    const shot = activeShot(this.sequence && this.sequence.shots, this.seqFrame);
    if (!shot) return;
    if (shot.camera >= 0 && shot.camera !== this.viewCamera) this.setCamera(shot.camera, { quiet: true, fromSequence: true });
    if (this.hasTimeline) {
      if (this.playing) this.pause();
      this.ensureAnimatedPose();
      this.applyFrame(shotTime(shot, this.seqFrame), this.seqPlaying);
    } else {
      this.requestRender();
    }
  }

  updateSequencePanel() {
    if (!this.sequence) return;
    this.seqPanel.update(this.seqFrame, activeShot(this.sequence.shots, this.seqFrame), this.cameras, this.seqFollow, this.seqPlaying);
  }

  /** 前・次のショットの先頭へ（使うショットが変わるフレーム。shotStarts） */
  stepShot(d) {
    if (!this.sequence) return;
    const starts = shotStarts(this.sequence.shots);
    const t = d > 0 ? starts.find((x) => x > this.seqFrame + 1e-6) : [...starts].reverse().find((x) => x < this.seqFrame - 1e-6);
    if (t !== undefined) this.setSequenceFrame(t, { follow: true });
  }

  toggleSequencePlay() { if (this.seqPlaying) this.pauseSequence(); else this.playSequence(); }

  /** シーケンスを実時間で再生する（最後まで行くと先頭に戻る） */
  playSequence() {
    if (!this.sequence || this.seqPlaying || this.loadBusy) return;
    this.pause();
    this.seqFollow = true;
    this.endCameraEdit();
    this.seqPlaying = true;
    this.api.playbackChanged();
    this.updateNavigation();
    this.updatePlayButton();
    const fps = (this.clip && this.clip.fps) || 24;
    const { start, end } = this.sequence;
    this.seqClock = { from: this.seqFrame >= end ? start : Math.floor(this.seqFrame), t0: performance.now() };
    this.startFpsMeter(fps);
    const tick = (now) => {
      if (!this.seqPlaying) return;
      const span = end - start + 1;
      const { from, t0 } = this.seqClock;      // 再生中にショット送りなどでフレームを動かすと変わる
      const f = start + ((Math.floor(from) - start + Math.floor((Math.max(now - t0, 0) / 1000) * fps)) % span);
      if (f !== this.seqFrame) { this.seqFrame = f; this.applySequence(); this.updateSequencePanel(); this.countShownFrame(now); }
      this.seqHandle = requestAnimationFrame(tick);
    };
    this.updateSequencePanel();
    this.seqHandle = requestAnimationFrame(tick);
  }

  pauseSequence() {
    if (!this.seqPlaying) return;
    this.seqPlaying = false;
    this.api.playbackChanged();
    cancelAnimationFrame(this.seqHandle);
    this.updateNavigation();
    this.updatePlayButton();
    this.stopFpsMeter();
    if (this.built) this.afterPoseChange();
    this.updateSequencePanel();
  }

  // ------------------------------------------------------------------ シーンのカメラ
  /** 次のカメラ（C キー）。最後のカメラの次は自由視点 */
  nextCamera() {
    if (!this.cameras.length) return -1;
    return this.viewCamera + 1 < this.cameras.length ? this.viewCamera + 1 : -1;
  }

  /** シーンのカメラから見る（-1 で自由視点に戻す） */
  setCamera(ci, opts = {}) {
    if (!opts.fromSequence && !opts.quiet && this.seqFollow) this.setSequenceFollow(false);   // 自分でカメラを選んだ
    if (!(ci >= 0 && ci < this.cameras.length)) ci = -1;
    if (ci === this.viewCamera) return;
    if (!this.renderer) { this.viewCamera = -1; return; }
    if (this.viewCamera < 0 && ci >= 0) this.freeTarget = this.controls.target.clone();
    if (ci < 0 && this.freeTarget) { this.controls.target.copy(this.freeTarget); this.freeTarget = null; }
    this.viewCamera = ci;
    this.endCameraEdit();
    const cam = this.activeCamera();
    cam.add(this.keyLight, this.keyLight.target);     // ライトは見ている視点についていく
    this.controls.object = cam;                         // 視点の操作の対象（カメラから見ているときはそのカメラ）
    this.updateNavigation();
    if (this.gizmo) this.gizmo.camera = cam;
    this.updateCameraIcons();
    this.updateGate();
    if (!opts.quiet) this.ui.setMessage(ci >= 0 ? `カメラ ${this.cameras[ci].name} から表示します（Shift+C で自由視点）` : '自由視点に戻しました');
    if (this.selected >= 0 && this.built) this.ui.showNodeInfo(this.nodeInfo(this.selected));   // 「このカメラから見る」の状態
    this.requestRender();
  }

  /** 見ているカメラの位置・向き・投影を、いまのフレームのカメラに合わせる（描画のたびに呼ぶ） */
  syncViewCamera() {
    const c = this.cameras[this.viewCamera];
    const obj = c && this.built ? this.built.nodeObjects[c.transform] : null;
    if (!obj) return;
    const cam = this.activeCamera();
    if (!(this.camEdit && this.camEdit.ci === this.viewCamera)) {   // 停止中に動かした視点は、フレームが変わるまで保つ
      // ノードの行列は直接書き換えるので（matrixAutoUpdate = false）、three.js の更新の印（r185 から updateWorldMatrix は
      // matrixWorldNeedsUpdate を見る）に頼らず、親からたどってワールド行列を求める
      worldMatrixOf(obj, _m4).decompose(cam.position, _q, _v);
      cam.quaternion.copy(_q);
    }
    cam.updateMatrixWorld(true);
    const vp = document.getElementById('viewport');
    const cap = this.captureSize;
    const W = Math.max(1, cap ? cap.width : vp.clientWidth), H = Math.max(1, cap ? cap.height : vp.clientHeight);
    const render = (this.data && this.data.render) || {};
    // 解像度ゲートは、左上のタイトルと下端のタイムライン（ビューポートに重ねて表示）を避けた範囲に収める
    const title = document.getElementById('vp-title'), tl = document.getElementById('timeline');
    const inset = cap ? null : { top: title && title.textContent ? title.offsetTop + title.offsetHeight + 4 : 0,
      bottom: tl && !tl.hidden ? tl.offsetHeight : 0 };
    const fr = cameraFrustum(cameraParams(c, this.cameraProps.get(this.viewCamera)), W, H, render.deviceAspectRatio, cap ? 1 : 1.06, inset);
    if (fr.ortho) {
      Object.assign(cam, { left: fr.left, right: fr.right, top: fr.top, bottom: fr.bottom, near: fr.near, far: fr.far });
      cam.updateProjectionMatrix();
    } else {
      cam.near = fr.near;
      cam.far = fr.far;
      cam.projectionMatrix.makePerspective(fr.left, fr.right, fr.top, fr.bottom, fr.near, fr.far);
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
      cam.fov = 2 * Math.atan((fr.top - fr.bottom) / 2 / fr.near) / D2R;   // 視点の操作（パンの量）に使う縦の画角
    }
    if (cap) return;
    this.gateRect = fr.gate;
    this.ui.setGate(this.settings.cameraGate, fr.gate, W, H);
  }

  /** 視点を動かせるか（自由視点はいつでも、シーンのカメラから見ているときは再生していない間） */
  canNavigate() {
    return this.viewCamera < 0 || !(this.playing || this.seqPlaying);
  }

  updateNavigation() {
    if (this.controls) this.controls.enabled = this.canNavigate() && !this.gizmoDragging;
    this.ui.setViewCamera(this.viewCamera, this.viewCamera >= 0 ? this.cameras[this.viewCamera].name : '', !!this.camEdit);
  }

  /**
   * カメラから見ているときに視点の操作を始めたら、いまの位置・向きから動かせるよう、回転の中心（注視点）を
   * 視線の先のシーンの中心あたりに置く（中心が後ろにあれば、シーンの大きさの距離）。視点はまだ変えない
   */
  prepareCameraEdit() {
    if (this.viewCamera < 0 || this.camEdit) return;
    const cam = this.activeCamera();
    const fwd = new Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    const center = this.built ? computeBounds(this.built, this.settings.skin).getCenter(new Vector3()) : new Vector3();
    const d = center.sub(cam.position).dot(fwd);
    this.controls.target.copy(cam.position).addScaledVector(fwd, d > this.sceneRadius * 0.05 ? d : Math.max(this.sceneRadius, 1));
  }

  /**
   * カメラから見ているときに視点が動いたら、その視点を保つ（表示だけ。フレームを動かすか再生すると、カメラの位置に戻る）
   */
  beginCameraEdit() {
    if (this.viewCamera < 0 || this.camEdit) return;
    this.camEdit = { ci: this.viewCamera, frame: this.frame };
    this.updateNavigation();
    this.ui.setMessage(`カメラ ${this.cameras[this.viewCamera].name} の視点を一時的に動かしています（保存しません。フレームを動かすか再生すると戻ります）`, 6000);
  }

  /** 動かしたカメラの視点を、カメラの位置に戻す */
  endCameraEdit() {
    if (!this.camEdit) return;
    this.camEdit = null;
    this.viewOrtho.zoom = 1;
    this.updateNavigation();
    this.requestRender();
  }

  updateGate() {
    if (this.viewCamera < 0) this.ui.setGate(null);
    else this.requestRender();                         // 描画のときに位置を合わせる
  }

  updateCameraIcons() {
    if (!this.cameraIcons || !this.built) return;
    this.cameraIcons.update(!!this.settings.cameraIcons, (ni) => !!(this.hiddenEff && this.hiddenEff[ni]), this.viewCamera, new Set(this.selection));
  }

  /** ビューポートの 1 ピクセルが、注視点のあたりでワールドの何単位か（カーブのピックの許容範囲） */
  /** ワールドの位置 p での、1 ピクセルのワールドでの長さ（画面上で一定の大きさのコントローラーに使う） */
  pixelSizeAt(p) {
    const cam = this.activeCamera();
    const h = Math.max(this.captureSize ? this.captureSize.height : this.canvas ? this.canvas.clientHeight : 1, 1);
    if (cam.isOrthographicCamera) return (cam.top - cam.bottom) / cam.zoom / h;
    const depth = Math.max(_v2.subVectors(p, cam.position).dot(cam.getWorldDirection(_v)), cam.near);
    return (2 / cam.projectionMatrix.elements[5]) * depth / h;      // 透視投影: 視野の縦の広がり 2 / e[5]
  }

  pixelSize(heightPx) {
    const cam = this.activeCamera();
    const h = Math.max(heightPx, 1);
    if (cam.isOrthographicCamera) return (cam.top - cam.bottom) / cam.zoom / h;
    if (this.viewCamera >= 0) {
      const center = this.built ? computeBounds(this.built, this.settings.skin).getCenter(new Vector3()) : new Vector3();
      const e = cam.projectionMatrix.elements;               // 透視投影: 視野の縦の広がり 2 / e[5]
      return (2 / e[5]) * cam.position.distanceTo(center) / h;
    }
    return 2 * cam.position.distanceTo(this.controls.target) * Math.tan(cam.fov * D2R / 2) / h;
  }

  // ------------------------------------------------------------------ カメラ
  frameAll(resetDirection = false) {
    if (!this.built || !this.renderer) return;
    // Maya の「すべてをフレーム」（A）と同じく、ビューに見えているものだけを包む。何も見えていなければシーン全体
    let box = this.visibleBounds();
    if (box.isEmpty()) box = computeBounds(this.built, this.settings.skin, true);
    this.fit(box.getCenter(new Vector3()), Math.max(box.getSize(_v).length() / 2, 1e-3), resetDirection);
  }

  /**
   * いまビューに描いているものの範囲: 表示中のメッシュ・カーブと、表示をオンにしているジョイント・コントローラーの目印・
   * カメラの形（隠れているもの・表示をオフにした種類は含めない）。何もなければ空の箱
   */
  visibleBounds() {
    const box = new Box3();
    for (const e of this.built.meshes) {
      if (!e.visible) continue;
      const step = Math.max(1, Math.floor(e.vertexCount / 20000));
      for (let v = 0; v < e.vertexCount; v += step) box.expandByPoint(vertexWorldPosition(e, v, this.settings.skin, _v2));
    }
    this.built.root.updateMatrixWorld(true);
    for (const it of this.curves.items) {                // 表示中のカーブ（ツールバーでカーブを隠していれば含めない）
      if (!it || !it.line.visible) continue;
      const pos = it.line.geometry.getAttribute('position');
      const step = Math.max(1, Math.floor(pos.count / 16));
      for (let k = 0; k < pos.count; k += step) box.expandByPoint(_v2.fromBufferAttribute(pos, k).applyMatrix4(leafWorldMatrix(it.line)));
    }
    const hidden = (ni) => !!(this.hiddenEff && this.hiddenEff[ni]);
    if (this.settings.joints && this.overlay.jointGroup.visible) {
      for (const ji of this.built.jointIndices) {
        if (!hidden(ji)) box.expandByPoint(_v2.setFromMatrixPosition(this.built.nodeObjects[ji].matrixWorld));
      }
    }
    if (this.settings.controls && this.overlay.controlGroup.visible) {
      this.overlay.updateControls();                    // 目印の位置・表示をいまの姿勢に合わせる
      for (const it of this.overlay.ctrl.items) if (it.shown) box.expandByPoint(it.obj.position);
    }
    for (const it of this.cameraIcons.items || []) {     // 表示しているカメラの形
      if (it && it.line.visible) box.expandByPoint(_v2.setFromMatrixPosition(this.built.nodeObjects[it.node].matrixWorld));
    }
    return box;
  }

  frameSelection() {
    if (!this.built) return;
    if (this.picked) {
      const e = this.built.meshes[this.picked.mesh];
      const p = vertexWorldPosition(e, this.picked.vertex, this.settings.skin && !!e.skinned, new Vector3());
      this.fit(p, this.sceneRadius * 0.12);
      return;
    }
    if (!this.selection.length) { this.frameAll(); return; }
    // 大きさのないもの（ジョイント 1 つ・ロケーターなど）は、目印が見える程度の大きさにする
    const { box, minRadius } = this.boundsOf(this.selection);
    const size = box.getSize(_v).length() / 2;
    const r = size > 1e-9 ? Math.max(size, this.sceneRadius * 0.005) : minRadius;
    this.fit(box.getCenter(new Vector3()), r);
  }

  /**
   * ノードの一覧（とその下）を包む箱と、大きさのないものを見るときの半径。一覧が空なら、見えているもの全体
   * （何も見えていなければシーン全体）
   */
  boundsOf(list) {
    const minRadius = Math.max(this.overlay.radius() * 12, this.sceneRadius * 0.05);
    if (!list.length) {
      const all = this.visibleBounds();
      return { box: all.isEmpty() ? computeBounds(this.built, this.settings.skin, true) : all, minRadius };
    }
    // Maya の「選択をフレーム」と同じく、選択ノード以下の形（メッシュ・カーブ）と、それ自身が形を持つノード
    // （ジョイント・ロケーター・カメラ）の位置を包む。形のない transform（グループ）の原点・ピボットは含めない。
    // 包むものが何もなければ（空のグループなど）、ノードの位置に合わせる
    const nodes = this.data.nodes;
    const sub = new Set(list);
    nodes.forEach((n, i) => { if (sub.has(n.parent)) sub.add(i); });
    const box = new Box3();
    for (const e of this.built.meshes) {
      if (!sub.has(e.transform)) continue;
      const step = Math.max(1, Math.floor(e.vertexCount / 5000));
      for (let v = 0; v < e.vertexCount; v += step) box.expandByPoint(vertexWorldPosition(e, v, this.settings.skin, _v2));
    }
    this.curves.expandBox(box, sub);
    const cameraNodes = new Set(this.cameras.map((c) => c.transform));
    for (const ni of sub) {
      const n = nodes[ni];
      if (n.type === 'joint' || n.shape === 'locator' || cameraNodes.has(ni)) {
        box.expandByPoint(_v2.setFromMatrixPosition(this.built.nodeObjects[ni].matrixWorld));
      }
    }
    if (box.isEmpty()) {
      for (const ni of sub) box.expandByPoint(_v2.setFromMatrixPosition(this.built.nodeObjects[ni].matrixWorld));
    }
    return { box, minRadius };
  }

  fit(center, radius, resetDirection = false) {
    // 自分で視点を選び直したので、C キーでカメラを選んだときと同じく「シーケンスで見る」をやめる（再生も止まる）
    if (this.seqFollow) this.setSequenceFollow(false);
    this.setCamera(-1, { quiet: true });          // カメラから見ているときは自由視点に戻す
    const cam = this.camera;
    const dir = resetDirection ? new Vector3(1, 0.75, 1) : cam.position.clone().sub(this.controls.target);
    if (dir.lengthSq() < 1e-12) dir.set(1, 0.75, 1);
    dir.normalize();
    const dist = radius / Math.sin((cam.fov * D2R) / 2) * 1.05;
    this.controls.target.copy(center);
    cam.position.copy(center).addScaledVector(dir, dist);
    cam.near = Math.max(dist / 2000, 1e-4);
    cam.far = dist * 50 + radius * 10;
    cam.updateProjectionMatrix();
    this.controls.update();
    this.requestRender();
  }

  /**
   * 表示の状態（.msv の view.json。docs/data_format.md）。ノードはパスで持つ。選択は含めない。
   * ポーズの変更は、アニメーションカーブのあるノードのものを除く（再生・フレームで決まるため）
   */
  viewState() {
    if (!this.built) return null;
    const nodes = this.data.nodes;
    const path = (ni) => nodes[ni] && nodes[ni].path;
    const settings = {};
    for (const k of VIEW_SETTING_KEYS) settings[k] = JSON.parse(JSON.stringify(this.settings[k]));
    const v = { version: VIEW_STATE_VERSION, settings };
    const cam = this.activeCamera();
    if (this.viewCamera >= 0) {
      const c = this.cameras[this.viewCamera];
      v.camera = { mode: 'scene', path: path(c.transform) || null, name: c.name };
      if (this.camEdit) v.camera.edited = { position: cam.position.toArray(), target: this.controls.target.toArray(), zoom: cam.zoom || 1 };
    } else {
      v.camera = { mode: 'free', position: cam.position.toArray(), target: this.controls.target.toArray(), fov: cam.fov };
    }
    if (this.clip) {
      v.frame = this.frame;
      v.range = [this.clip.start, this.clip.end];
    }
    if (this.sequence) v.sequence = { follow: !!this.seqFollow, frame: this.seqFrame };
    const active = exportedTakeIndex(this.takes, this.activeTake);
    if (active !== null) v.takes = { active };
    // 自分で変えた表示だけ（ファイルのままのものは入れない）
    const hidden = [], shown = [];
    nodes.forEach((n, i) => {
      if (this.fileHidden.has(i)) return;
      if (this.hidden.has(i)) hidden.push(n.path);
      else if (n.visible === false || this.rigShown.has(i)) shown.push(n.path);
    });
    const meshes = this.built.meshes.filter((e) => !e.fileHidden && (!e.selfVisible || e.rigShown || e.data.visibleSelf === false))
      .map((e) => ({ path: e.data.path, visible: !!e.selfVisible }));
    v.visibility = { hidden, shown, meshes };
    v.poses = [];
    if (this.pose) {
      for (const [ni, p] of this.pose.poses) {
        const keyed = this.keyedOf(ni);
        if (keyed && ['t', 'r', 's'].some((k) => keyed[k].some(Boolean))) continue;
        v.poses.push({ path: path(ni), t: p.t.slice(), r: p.r.slice(), s: p.s.slice() });
      }
    }
    return v;
  }

  /**
   * メッシュのないシーン（リグ・骨だけ）: ジョイントとカーブの表示が両方オフだと何も見えないので、このシーンの間だけオンにする
   * （次のシーンでは戻す。覚える設定も変えない）
   */
  showRigWithoutMeshes() {
    if (this.built.meshes.length || this.settings.joints || this.settings.curves) return;
    if (this.built.jointIndices.length) this.autoShown.add('joints');
    if (this.curves.items.some(Boolean)) this.autoShown.add('curves');
    for (const k of this.autoShown) this.setSetting(k, true, { auto: true });
  }

  /** ［表示の設定を既定に戻す］（Qt 版の［設定］）: 覚えた表示の設定を消して、いまの表示も既定にする */
  resetViewPrefs() {
    this.quietPrefs++;
    try { for (const k of PREF_KEYS) this.setSetting(k, JSON.parse(JSON.stringify(DEFAULTS[k]))); } finally { this.quietPrefs--; }
    this.userView = {};
    removePref('view');
    this.ui.setMessage('表示の設定を既定に戻しました');
  }

  // ------------------------------------------------------------------ 開き直し（見ていた状態の引き継ぎ）
  /** いまのシーンと同じものを開き直すなら、引き継ぐ状態（そうでなければ null）。前のシーンを消す前に呼ぶ */
  captureReopen(data, identity) {
    if (!this.built || !identity || identity !== this.sceneIdentity || !mostlySameNodes(this.data.nodes, data.nodes)) return null;
    const v = this.viewState();
    for (const k of this.autoShown) delete v.settings[k];     // 自動でオンにした表示は、読み直した内容で決め直す
    const paths = (list) => list.map((ni) => this.data.nodes[ni].path);
    const take = this.activeTake >= 0 ? this.takes[this.activeTake] : null;
    return {
      auto: this.autoShown.size > 0,
      // ポーズ確認の変更は引き継がない（読み直したファイルの姿勢を見るため）。フレームはアニメーションが届いてから入れる
      view: { version: v.version, settings: v.settings, camera: v.camera, visibility: v.visibility },
      selection: paths(this.selection),
      tree: this.ui.treeState(),
      take: take && take.take ? { index: v.takes ? v.takes.active : -1, name: take.take.name } : null,
      // まだアニメーションが届いていなければ（続けて開き直した）、前回から引き継いだものをそのまま渡す
      frame: this.clip ? { frame: this.frame, range: take ? null : this.sceneRange, poseSource: this.settings.poseSource,
        sequence: v.sequence || null, camera: v.camera } : this.reopenFrame,
    };
  }

  /** 引き継いだ状態を入れる（シーンの読み込みの最後） */
  applyReopen(r) {
    this.applyViewState(r.view);
    this.ui.restoreTreeState(r.tree);
    const byPath = new Map(this.data.nodes.map((n, i) => [n.path, i]));
    const sel = r.selection.map((p) => byPath.get(p)).filter((ni) => ni !== undefined);
    if (sel.length) this.setSelection(sel, { notify: false });
    this.reopenFrame = r.frame;
    if (r.take) {
      // テイクの一覧は、.msv に入っているもの以外は開き直すと空になる。見ていたテイクがなければ、フレームは引き継がない
      const e = this.takes[r.take.index];
      if (e && e.take && e.take.name === r.take.name) this.setTake(r.take.index, { quiet: true });
      else this.reopenFrame = null;
    }
    this.applyReopenFrame();
    this.ui.setMessage('開き直しました。視点・フレーム・選択はそのままです（A で全体を表示）', 6000);
  }

  /** 引き継いだフレーム・再生範囲・姿勢の基準・シーケンスを入れる（アニメーションがまだなら、届いてから） */
  applyReopenFrame() {
    const r = this.reopenFrame;
    if (!r || !this.hasTimeline) return;
    this.reopenFrame = null;
    // カメラのビューを動かした分はフレームを変えると戻るので、読み込み中に視点を変えていなければ入れ直す
    const same = JSON.stringify(this.viewState().camera) === JSON.stringify(r.camera);
    if (r.range) this.setPlaybackRange(r.range[0], r.range[1]);         // 自分で変えた範囲だけ。変えていなければ、ファイルの範囲
    this.applyFrame(Math.min(Math.max(r.frame, this.clip.start), this.clip.end));
    if (r.sequence && this.sequence) {
      if (r.sequence.follow) this.setSequenceFrame(r.sequence.frame, { follow: true });
      else this.seqFrame = Math.min(Math.max(r.sequence.frame, this.sequence.start), this.sequence.end);
      this.updateSequencePanel();
    }
    if (r.poseSource !== this.settings.poseSource) {
      this.poseSourceChosen = true;
      this.setSetting('poseSource', r.poseSource);
    }
    if (same && r.camera.edited && !(r.sequence && r.sequence.follow)) this.applyViewState({ version: VIEW_STATE_VERSION, camera: r.camera });
  }

  /** 保存した表示の状態を入れる（シーンの読み込みの最後）。戻り値: シーンに見つからなかったノードの数 */
  applyViewState(v) {
    this.quietPrefs++;                                   // ファイル・URL の設定は、自分の設定として覚えない
    try { return this.putViewState(v); } finally { this.quietPrefs--; }
  }

  putViewState(v) {
    if (!this.built || !v || typeof v !== 'object') return 0;
    if ((v.version || 1) > VIEW_STATE_VERSION) throw new Error(`新しい版の表示の状態です（version ${v.version}）`);
    const byPath = new Map(this.data.nodes.map((n, i) => [n.path, i]));
    let skipped = 0;
    const find = (p) => { const ni = byPath.get(p); if (ni === undefined) skipped++; return ni; };
    // 1. 表示の設定（姿勢の基準はフレームのあと）
    const st = v.settings || {};
    for (const k of VIEW_SETTING_KEYS) {
      if (k === 'poseSource' || !(k in st)) continue;
      this.setSetting(k, k === 'maps' ? { ...this.settings.maps, ...st.maps } : st[k]);
    }
    // 2. テイク（選んでいたもの）、再生範囲とフレーム
    const ta = v.takes && Number.isInteger(v.takes.active) ? v.takes.active : -1;
    if (ta >= 0 && this.takes[ta] && ta !== this.activeTake) this.setTake(ta, { quiet: true });
    if (this.clip && Number.isFinite(v.frame)) {
      if (Array.isArray(v.range) && v.range.length === 2) this.setPlaybackRange(+v.range[0], +v.range[1]);
      if (this.hasTimeline) this.scrubTo(+v.frame);
    }
    if (st.poseSource === 'bind' || st.poseSource === 'file') {
      this.poseSourceChosen = true;
      this.setSetting('poseSource', st.poseSource);
    }
    if (v.sequence && this.sequence) {
      if (v.sequence.follow) this.setSequenceFrame(+v.sequence.frame, { follow: true });
      else this.seqFrame = Math.min(Math.max(+v.sequence.frame || this.sequence.start, this.sequence.start), this.sequence.end);
      this.updateSequencePanel();
    }
    // 3. 自分で変えた表示（目のアイコンと同じ扱い）
    const vis = v.visibility || {};
    for (const p of vis.hidden || []) {
      const ni = find(p);
      if (ni === undefined) continue;
      this.fileHidden.delete(ni);
      this.hidden.add(ni);
      this.rigShown.delete(ni);
    }
    for (const p of vis.shown || []) {
      const ni = find(p);
      if (ni === undefined) continue;
      this.fileHidden.delete(ni);
      this.hidden.delete(ni);
      if (this.rigHidden.has(ni)) this.rigShown.add(ni);
    }
    const meshByPath = new Map(this.built.meshes.map((e) => [e.data.path, e]));
    for (const m of vis.meshes || []) {
      const e = meshByPath.get(m.path);
      if (!e) { skipped++; continue; }
      e.selfVisible = !!m.visible;
      e.fileHidden = false;
      e.rigShown = !!m.visible && e.rigHidden;
    }
    this.updateVisibility();
    // 4. ポーズの変更（元に戻す履歴には積まない）
    let posed = false;
    for (const p of v.poses || []) {
      const ni = find(p.path);
      if (ni === undefined || !this.pose) continue;
      this.pose.set(ni, { t: p.t, r: p.r, s: p.s });
      posed = true;
    }
    if (posed) this.afterPoseChange();
    // 5. カメラ（最後。フレームや表示で動かないように）
    const c = v.camera || {};
    const vec = (a) => (Array.isArray(a) && a.length === 3 && a.every(Number.isFinite) ? new Vector3().fromArray(a) : null);
    if (c.mode === 'scene') {
      // パス（view.json）か、名前（URL の camera=。transform・カメラの名前）で探す
      const ci = this.cameras.findIndex((x) => {
        const n = this.data.nodes[x.transform];
        return (n && (n.path === c.path || n.name === c.path)) || x.name === c.path;
      });
      if (ci >= 0) {
        this.setCamera(ci, { quiet: true });
        const pos = c.edited && vec(c.edited.position), tgt = c.edited && vec(c.edited.target);
        if (pos && tgt) {
          this.camEdit = { ci, frame: this.frame };
          const cam = this.activeCamera();
          this.controls.target.copy(tgt);
          cam.position.copy(pos);
          if (cam.isOrthographicCamera && Number.isFinite(c.edited.zoom)) cam.zoom = c.edited.zoom;
          this.controls.update();
          this.updateNavigation();
        }
      } else if (c.path) skipped++;
    } else if (c.mode === 'free') {
      const pos = vec(c.position), tgt = vec(c.target);
      if (pos && tgt) {
        this.setCamera(-1, { quiet: true });
        const cam = this.camera;
        if (Number.isFinite(c.fov) && c.fov > 0 && c.fov < 180) cam.fov = c.fov;
        this.controls.target.copy(tgt);
        cam.position.copy(pos);
        const dist = Math.max(pos.distanceTo(tgt), 1e-6);
        cam.near = Math.max(dist / 2000, 1e-4);
        cam.far = dist * 50 + this.sceneRadius * 10;
        cam.updateProjectionMatrix();
        this.controls.update();
      }
    }
    this.requestRender();
    return skipped;
  }

  stats() {
    if (!this.built) return { loaded: false };
    return {
      loaded: true,
      meshes: this.built.meshes.length,
      vertices: this.built.meshes.reduce((s, e) => s + e.vertexCount, 0),
      triangles: this.built.meshes.reduce((s, e) => s + e.triCount, 0),
      joints: this.built.jointIndices.length,
      curves: this.curves.items.filter(Boolean).length,
      cameras: this.cameras.map((c) => c.name),
      viewCamera: this.viewCamera >= 0 ? this.cameras[this.viewCamera].name : null,
      cameraEdited: !!this.camEdit, navigation: !!(this.controls && this.controls.enabled),
      fps: this.fpsMeter ? { current: this.currentFps(), average: this.fpsMeter.average ?? null, target: this.fpsMeter.target,
        playing: !this.fpsMeter.stopped } : null,
      sequence: this.sequence ? { frame: this.seqFrame, follow: this.seqFollow, playing: this.seqPlaying,
        shot: (activeShot(this.sequence.shots, this.seqFrame) || {}).shotName || null, shots: this.sequence.shots.length } : null,
      hiddenMeshes: this.built.meshes.filter((e) => !e.visible).map((e) => e.name),
      selected: this.selected >= 0 ? this.data.nodes[this.selected].path : null,
      selection: this.selection.map((ni) => this.data.nodes[ni].path),
      posedNodes: this.pose ? this.pose.size : 0,
      textures: this.textureStatusList().map((t, i) => ({ node: this.data.textures[i].node, status: t.status,
        via: t.via || null, hasAlpha: !!t.hasAlpha, size: t.width ? [t.width, t.height] : null, tiles: t.tiles || 0 })),
      gizmoAttached: !!(this.gizmo && this.gizmo.object),
      timing: this.lastTiming || null,
      settings: { ...this.settings },
      webgl: !!this.renderer,
      animation: this.clip ? {
        frame: this.frame, playing: this.playing, start: this.clip.start, end: this.clip.end, fps: this.clip.fps,
        curves: this.clip.curves.length, nodes: this.rig ? this.rig.moving.size : this.clip.nodes.length,
        graphNodes: this.rig ? this.rig.graph.length : 0, rigProblems: this.rig ? [...this.rig.problems] : [],
      } : null,
    };
  }
}

/**
 * 地面のグリッド（XZ 平面）。原点を通る線は軸の色にして、背景の暗い色に溶けないようにする
 * （X 軸 = 赤、Z 軸 = 青。Maya のビューの軸の色と同じ系統）
 */
function makeGrid(size, divisions) {
  const half = size / 2, step = size / divisions;
  const line = new Color(0x5d656e), axisX = new Color(0xd0675f), axisZ = new Color(0x5f8fd8);
  const pos = [], col = [];
  const add = (a, b, c) => { pos.push(...a, ...b); col.push(c.r, c.g, c.b, c.r, c.g, c.b); };
  for (let i = 0; i <= divisions; i++) {
    const k = -half + i * step;
    const center = Math.abs(k) < step * 1e-6;
    add([-half, 0, k], [half, 0, k], center ? axisX : line);    // X 方向の線（中央は X 軸）
    add([k, 0, -half], [k, 0, half], center ? axisZ : line);    // Z 方向の線（中央は Z 軸）
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new Float32BufferAttribute(col, 3));
  const grid = new LineSegments(g, new LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.7 }));
  grid.name = '__grid';
  return grid;
}

/**
 * キー操作をその欄に任せるか。文字を入力する欄（数値・文字・検索など）はすべて、スライダーは矢印・Home・End・
 * PageUp・PageDown（値を動かすキー）だけ。チェックボックス・ラジオ・ボタンは任せない（Space はブラウザ標準のまま）
 */
function isTextEntry(t, key) {
  if (!t || !t.tagName) return false;
  if (t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable) return true;
  if (t.tagName !== 'INPUT') return false;
  const type = (t.type || 'text').toLowerCase();
  if (type === 'range') return /^(Arrow(Left|Right|Up|Down)|Home|End|PageUp|PageDown)$/.test(key);
  return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'color', 'image'].includes(type);
}

function niceCeil(x) {
  const p = 10 ** Math.floor(Math.log10(x));
  for (const m of [1, 2, 5, 10]) if (m * p >= x) return m * p;
  return 10 * p;
}

// ---------------------------------------------------------------------- 外部 API
const app = new ViewerApp();
app.bindShareUi();
app.startFromPage();

/** obj のワールド行列（親の行列からたどって求める。matrixWorld は書き換えない） */
function worldMatrixOf(obj, target) {
  target.copy(obj.matrix);
  for (let p = obj.parent; p; p = p.parent) target.premultiply(p.matrix);
  return target;
}

// 何も開いていないときの画面に、ソフト名とバージョンを出す
{
  const ve = typeof document !== 'undefined' && document.getElementById('app-version');
  if (ve) ve.textContent = `Maya Scene Viewer ${VERSION}`;
}

/** 転送の進み具合（1% ごとに表示を更新する） */
function showTransferProgress() {
  const tr = app.transfer;
  if (!tr || !app.transferMessage) return;
  const f = tr.fraction;
  const pct = f < 0 ? -1 : Math.floor(f * 100);
  if (pct === app.transferShown) return;
  app.transferShown = pct;
  app.ui.showLoading(app.transferMessage, f);
}

/** 受け取りに失敗した（止まったままにせず、理由を出す） */
function failTransfer(err) {
  app.loadFailed(err);
  app.transfer = null;
  app.sceneLoading = false;
  app.endLoad();
  app.ui.hideLoading();
  app.ui.showError('データを受け取れませんでした。\n' + (err && err.message ? err.message : String(err)));
  return false;
}

window.mayaViewer = {
  version: VERSION,
  /** 評価のプロファイラを開く（Qt の［ウインドウ］→［評価のプロファイラ］） */
  showProfiler() { app.showProfiler(); return true; },
  /** 開発用: スキンのないメッシュを材質ごとにまとめて描くか（比べるとき） */
  setMeshBatching(on) {
    app.meshBatching = !!on;
    app.updateBatching();
    app.render();                                         // すぐ描いて、ドローコールの数を返す
    return { ...(app.batches ? app.batches.stats() : {}), skin: app.skinBatches ? app.skinBatches.stats() : null,
      calls: app.renderer ? app.renderer.info.render.calls : null };
  },
  loadScene(data) {
    try {
      const t = performance.now();
      const obj = typeof data === 'string' ? JSON.parse(data) : data;
      app.timing = { ...(app.timing || {}), parse: typeof data === 'string' ? performance.now() - t : 0 };
      return app.loadScene(obj);
    } catch (err) {
      app.sceneLoading = false;
      app.endLoad();
      app.ui.hideLoading();
      app.ui.showError('データを読めませんでした。\n' + err.message);
      app.loadFailed(err);
      return false;
    }
  },
  /**
   * 新しいシーンを読み込み始めた（Qt が .ma などを読み始めたとき）。前のシーンの再生・再生キャッシュの作成を止め、
   * まだ組み立てていない前の読み込みのシーンは捨てる
   */
  beginLoad(number = 0) { app.beginLoad(number); return app.loadSeq; },
  /**
   * 大きなデータを分割して受け取る（Python の runJavaScript 用。viewer.py の set_scene）。大きな数値の配列は JSON から
   * 抜き出して先に届く（appendBlobChunk・endBlob。その場でバイト列に戻す）。そのあと JSON の骨組み（appendChunk）が届く。
   * total: 届く文字数の合計（進み具合の表示）
   */
  beginTransfer(message, total = 0) {
    app.transfer = new TransferBuffer(total);
    app.transferMessage = message || 'データを受け取り中';
    app.transferShown = -1;
    app.transferStart = performance.now();
    app.ui.showLoading(app.transferMessage, app.transfer.fraction);
    return true;
  },
  appendChunk(text) { if (app.transfer) { app.transfer.append(text); showTransferProgress(); } return true; },
  appendBlobChunk(b64) {
    if (!app.transfer) return false;
    try { app.transfer.appendBlob(b64); } catch (err) { return failTransfer(err); }
    showTransferProgress();
    return true;
  },
  endBlob() { return app.transfer ? app.transfer.endBlob() : -1; },
  endTransfer() {
    const tr = app.transfer;
    app.transfer = null;
    if (!tr) return 0;
    let obj;
    try {
      obj = tr.finish().obj;
    } catch (err) {
      return failTransfer(err);
    }
    app.sceneLoading = true;            // 組み立てまでに届いたアニメーションは、組み立て後に読み込む
    app.timing = { transfer: performance.now() - (app.transferStart || performance.now()) };
    app.ui.showLoading('シーンを組み立て中');
    const seq = app.loadSeq;
    app.buildSeq = seq;
    // 組み立てを待つあいだに次の読み込みが始まったら（beginLoad）、このシーンは組み立てない
    setTimeout(() => {
      if (!app.staleLoad(seq)) { this.loadScene(obj); return; }
      if (app.buildSeq === seq) app.sceneLoading = false;   // 次のシーンがまだ届いていなければ、組み立て待ちを解く
    }, 16);
    return tr.received;
  },
  /** アニメーションを分割して受け取る（シーンのあとに届く。受け取り方はシーンと同じ） */
  beginAnimationTransfer(total = 0) { app.transfer = new TransferBuffer(total); app.transferMessage = null; return true; },
  endAnimationTransfer() {
    const tr = app.transfer;
    app.transfer = null;
    try {
      const { obj: anim, text } = tr.finish();
      // 再生キャッシュのワーカーにそのまま渡す（setAnimation で使って消す）。配列を抜き出したものは、文字列がないので
      // 型付き配列にしたキーのデータを渡す
      app.animationText = text !== null ? { anim, text } : null;
      return app.setAnimation(anim);
    } catch (err) {
      app.timeline.setStatus('アニメーションを読めませんでした: ' + err.message);
      app.loadResult('animated', { ok: false });
      return false;
    }
  },
  setAnimation(data) { return app.setAnimation(typeof data === 'string' ? JSON.parse(data) : data); },
  /** アニメーションの読み込み状況（空文字で消す） */
  setAnimationStatus(text) {
    // 組み立て待ちのシーンがあれば、いまのアニメーションはこのあと消えるので状況を出す
    app.timeline.setStatus(app.clip && !app.sceneLoading ? '' : text);
    return true;
  },
  setFrame(f) { app.scrubTo(+f); return app.frame; },
  /** 表示の状態（.msv の view.json）を JSON の文字列で返す（Qt の書き出しで使う。シーンがなければ空文字） */
  getViewState() { const v = app.viewState(); return v ? JSON.stringify(v) : ''; },
  // テイク（Qt 版: Python が読んだ .msva のテイク・.msv/共通 JSON のシーンを受け取る。書き出しはテイクの JSON を返す）
  /** テイクを足す（text: テイクの配列の JSON。at: 入れる位置（-1 は末尾）。drop: 当たらないテイクは足さない） */
  addTakes(text, at = -1, drop = false) { return app.addTakes(JSON.parse(text), { at, drop }); },
  /** シーン（共通 JSON）からテイクを取り出して足す */
  extractTakes(text, fileName = '', at = -1, drop = false) {
    try {
      return app.addTakes(app.extractTakes(JSON.parse(text), fileName), { at, drop });
    } catch (err) {
      app.ui.showError(`${fileName} からテイクを取り出せませんでした。\n${err && err.message || err}`);
      return 0;
    }
  },
  /**
   * いくつかのファイルのテイクを、ファイルの順に足す（Qt 版。Python が読んだもの）。
   * text: [{ kind: 'takes', takes } | { kind: 'scene', scene, name }] の JSON（シーンはアニメーションから取り出す）
   */
  addTakeSources(text, at = -1, drop = false) {
    let list = [];
    try {
      list = app.takesFromSources(JSON.parse(text));
    } catch (err) {
      app.ui.showError(`テイクを取り出せませんでした。\n${err && err.message || err}`);
    }
    if (!list.length) { app.ui.setMessage('テイクが見つかりませんでした', 5000); return 0; }
    return app.addTakes(list, { at, drop });
  },
  /** 読み込み中の行を足す（items: [{ id, name }] の JSON）。Qt 版がファイルを読み始めるときに呼ぶ */
  beginTakeLoads(items, at = -1) { return JSON.stringify(app.beginTakeLoads(JSON.parse(items), at)); },
  takeLoadProgress(id, frac, text = '') { return app.takeLoadProgress(id, frac, text); },
  /** 読み終えたファイルのテイクの元（JSON の配列）で、読み込み中の行を置き換える */
  endTakeLoad(id, sources, drop = false) {
    try {
      return app.endTakeLoad(id, app.takesFromSources(JSON.parse(sources)), drop);
    } catch (err) {
      app.failTakeLoad(id, `取り出せませんでした: ${err && err.message || err}`);
      return 0;
    }
  },
  failTakeLoad(id, message) { return app.failTakeLoad(id, message); },
  /** 読み込み中の行の数（テスト用） */
  pendingTakeCount() { return app.takes.filter((e) => e.pending && !e.error).length; },
  /** 一覧のテイク（JSON の文字列。indices（JSON の配列）を省くとすべて） */
  getTakes(indices = '') { return app.takesJson(indices ? JSON.parse(indices) : null); },
  takeCount() { return app.takes.filter((e) => !e.pending).length; },
  setTake(i) { return app.setTake(i); },
  activeTake() { return app.activeTake; },
  /** ページの座標 (x, y)（CSS の px）がテイクの一覧の中なら、入れる位置（外は -1）。ドラッグ中の強調もする */
  takeDropIndex(x, y) { return app.takePanel.dropIndex(x, y); },
  takeDragOver(x, y) { return app.takePanel.dragOver(x, y); },
  play() { app.play(); },
  pause() { app.pause(); },
  showLoading(text, frac, subText, subFrac) { app.ui.setEmpty(false); app.ui.showLoading(text, frac, subText, subFrac); },
  hideLoading() { app.endLoad(); app.ui.hideLoading(); if (!app.built) app.ui.setEmpty(true); },
  showError(text) { app.endLoad(); app.ui.hideLoading(); app.ui.showError(text); },
  setMessage(text) { app.ui.setMessage(text); },
  selectByPath(path) { return app.selectByPath(path); },
  /** パスの一覧で選ぶ（最後がリード。Maya の選択に合わせるとき） */
  selectByPaths(paths) { return app.selectByPaths(paths); },
  clear() { app.clearAll(); return true; },
  getStats() { return app.stats(); },
  /** 保存時のフレームの再現チェック（IK の結果とファイルの値の比較） */
  verifyRig() { return app.verifyRig(); },
  /** テクスチャの読み込み状況 */
  getTextureState() { return app.stats().textures; },
  frameAll() { app.frameAll(); },
  undo() { return app.undo(); },
  redo() { return app.redo(); },
  /** 警告のパネル（Qt）で、ノードの名前をクリックした */
  selectFromWarning(nodes) { app.selectFromWarning(nodes); return true; },
  /** ［表示の設定を既定に戻す］（Qt 版の［設定］） */
  resetViewPrefs() { app.resetViewPrefs(); return true; },
  getWarnings() { return (app.ui.warnings || []).slice(); },
  showWarnings() { app.showWarnings(); },
  getHistory() {
    const h = app.history;
    return { canUndo: h.canUndo, canRedo: h.canRedo, undo: h.undoStack.map((e) => e.label), redo: h.redoStack.map((e) => e.label) };
  },
  /** 外部からの操作（ma_viewer/api/dispatcher.py が呼ぶ。api.js） */
  api: {
    call(id, method, params, client) { return app.api.call(id, method, params, client); },
    note(client, method) { return app.api.note(client, method); },
    setEnabled(on) { return app.api.setEnabled(on); },
  },
  /** 開発者ツールでの調査用（window.mayaViewer.debug.app） */
  debug: {
    get app() { return app; },
    /** GPU のスキン変形と CPU の計算（Maya の式）を描画結果で比べる */
    checkSkinning(meshIndex = 0, opts = {}) { return compareGpuCpuSkinning(app, meshIndex, opts); },
  },
};
