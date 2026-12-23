// NURBS カーブの線を、1 つの線分の集まりにまとめて描く（1 本ずつ描くと、数千本あるリグで描画の命令が増えて重い）。
//
// 点はカーブのローカル座標のまま 1 つのバッファに入れ、カーブごとのワールド行列・色・表示をテクスチャに入れて、頂点シェーダーで
// 掛ける。動いても点は送り直さず、変わった行列だけをテクスチャに書く。
// 元の線（CurveOverlay の line）は残し（選択の光線・矩形・範囲の計算に使う）、描画だけ外す（BATCHED_LAYER に移す）。
import {
  BufferAttribute, BufferGeometry, DataTexture, DynamicDrawUsage, FloatType, LineBasicMaterial, LineSegments, RGBAFormat,
} from 'three';
import { BATCHED_LAYER, nextVisibility, shownInTree } from './meshBatches.js';

const TEXELS = 5;                 // カーブ 1 本の画素の数: ワールド行列の 4 列と、色（rgb）・表示（a）
const PER_ROW = 256;              // テクスチャの 1 行に入れるカーブの数

function batchMaterial(texture) {
  const m = new LineBasicMaterial();
  m.onBeforeCompile = (shader) => {
    shader.uniforms.curveData = { value: texture };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform highp sampler2D curveData;
        attribute float curveSlot;
        flat varying vec3 vCurveColor;`)
      .replace('#include <begin_vertex>', `int slot = int(curveSlot + 0.5);
        ivec2 at = ivec2((slot % ${PER_ROW}) * ${TEXELS}, slot / ${PER_ROW});
        mat4 curveMatrix = mat4(texelFetch(curveData, at, 0), texelFetch(curveData, at + ivec2(1, 0), 0),
          texelFetch(curveData, at + ivec2(2, 0), 0), texelFetch(curveData, at + ivec2(3, 0), 0));
        vec4 curveColor = texelFetch(curveData, at + ivec2(4, 0), 0);
        vCurveColor = curveColor.rgb;
        vec3 transformed = (curveMatrix * vec4(position, 1.0)).xyz;`)
      // 非表示のカーブは、画面の外の 1 点に縮める
      .replace('#include <project_vertex>', `#include <project_vertex>
        if (curveColor.a < 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nflat varying vec3 vCurveColor;')
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( vCurveColor, opacity );');
  };
  return m;
}

export class CurveBatch {
  /** @param items CurveOverlay の items（{ line, … }。抜けた番号は空） */
  constructor(items) {
    this.members = [];            // { it, slot, start, count（点の範囲） }
    this.byItem = new Map();
    let points = 0, segments = 0;
    for (const it of items) {
      if (!it) continue;
      const count = it.line.geometry.getAttribute('position').count;
      if (count < 2) continue;
      const m = { it, slot: this.members.length, start: points, count };
      this.members.push(m);
      this.byItem.set(it, m);
      points += count;
      segments += count - 1;
    }
    this.mesh = null;
    if (this.members.length < 2) { this.members = []; this.byItem.clear(); return; }
    const pos = new Float32Array(points * 3), slot = new Float32Array(points), index = new Uint32Array(segments * 2);
    let n = 0;
    for (const m of this.members) {
      pos.set(m.it.line.geometry.getAttribute('position').array, m.start * 3);
      slot.fill(m.slot, m.start, m.start + m.count);
      for (let k = 0; k < m.count - 1; k++) { index[n++] = m.start + k; index[n++] = m.start + k + 1; }
      m.it.line.layers.set(BATCHED_LAYER);
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3).setUsage(DynamicDrawUsage));
    g.setAttribute('curveSlot', new BufferAttribute(slot, 1));
    g.setIndex(new BufferAttribute(index, 1));
    const rows = Math.ceil(this.members.length / PER_ROW);
    this.data = new Float32Array(PER_ROW * TEXELS * rows * 4);
    this.texture = new DataTexture(this.data, PER_ROW * TEXELS, rows, RGBAFormat, FloatType);
    this.mesh = new LineSegments(g, batchMaterial(this.texture));
    this.mesh.name = '__curveBatch';
    this.mesh.matrixAutoUpdate = false;                    // 点はワールド空間にしてから描く
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.raycast = () => {};                          // 選択は元の線で行う
  }

  /** 形を差し替えた（CurveOverlay.setShape）。点の数が変わったら、そのカーブは元の線で描く */
  updateShape(it) {
    const m = this.byItem.get(it);
    if (!m) return;
    const src = it.line.geometry.getAttribute('position');
    if (src.count !== m.count) {
      this.byItem.delete(it);
      m.it = null;
      this.data[(m.slot * TEXELS + 4) * 4 + 3] = 0;
      this.texture.needsUpdate = true;
      it.line.layers.set(0);
      return;
    }
    const attr = this.mesh.geometry.getAttribute('position');
    attr.array.set(src.array, m.start * 3);
    attr.addUpdateRange(m.start * 3, m.count * 3);
    attr.needsUpdate = true;
  }

  /** 描画の前に（シーンの行列を計算したあと）: 元の線の表示・ワールド行列・色を写す */
  sync() {
    if (!this.mesh) return;
    nextVisibility();
    const { data } = this;
    let any = false, dirty = false;
    for (const m of this.members) {
      if (!m.it) continue;
      const { line } = m.it;
      const d = m.slot * TEXELS * 4, flag = d + 19;
      if (!line.visible || !shownInTree(line)) {
        if (data[flag] !== 0) { data[flag] = 0; dirty = true; }
        continue;
      }
      any = true;
      if (data[flag] !== 1) { data[flag] = 1; dirty = true; }
      const e = line.matrixWorld.elements, c = line.material.color;
      for (let k = 0; k < 16; k++) {
        const v = Math.fround(e[k]);
        if (data[d + k] !== v) { data[d + k] = v; dirty = true; }
      }
      const r = Math.fround(c.r), g = Math.fround(c.g), b = Math.fround(c.b);
      if (data[d + 16] !== r || data[d + 17] !== g || data[d + 18] !== b) {
        data[d + 16] = r; data[d + 17] = g; data[d + 18] = b;
        dirty = true;
      }
    }
    this.mesh.visible = any;
    if (dirty) this.texture.needsUpdate = true;
  }

  dispose() {
    for (const it of this.byItem.keys()) it.line.layers.set(0);
    this.members = [];
    this.byItem.clear();
    if (!this.mesh) return;
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.texture.dispose();
    this.mesh = null;
  }
}
