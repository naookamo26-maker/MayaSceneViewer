// マップ（テクスチャ）の読み込みと管理。
//   * 表示設定から必要なマップだけを読み込む（ラフネスなどは有効にしたときに初めて読む）
//   * 同じ画像は、複数の file ノードが使っていても 1 回だけ読み、画素と GPU の画像を共有する。用途ごとのテクスチャ
//     （sRGB・リニア・チャンネル抽出）も使い回す。テクスチャの設定（UV の繰り返しなど）は file ノードごとに持つ
//   * UDIM はタイルごとに管理する
//   * place2dTexture の繰り返し・オフセット（textures[i].uv。リグで動く値は setPlace2d）をテクスチャに入れる
import { decodeImage, loadImage, makeTexture } from './textures.js';

/** マップの種類と用途 → makeTexture の usage */
export function usageFor(kind, channel, view) {
  const ch = !channel || channel === 'rgb' ? (kind === 'baseColor' || kind === 'emissive' || kind === 'normal' ? 'rgb' : 'r') : channel;
  if (view) return ch === 'rgb' ? 'view:rgb' : 'view:' + ch;
  if (kind === 'baseColor' || kind === 'emissive') return ch === 'rgb' ? 'color' : 'scalar:' + ch;
  if (kind === 'normal') return 'normal';
  return 'scalar:' + ch;
}

/** 表示設定 → 読み込む必要のあるマップの種類 */
export function neededKinds(st) {
  if (!st.textures) return [];
  if (st.mapView && st.mapView !== 'combined') return [st.mapView];
  const out = ['baseColor'];
  for (const k of ['normal', 'roughness', 'metalness', 'ao', 'emissive', 'opacity']) if (st.maps && st.maps[k]) out.push(k);
  return out;
}

/** 読み込み元（source() の戻り値）→ 同じ画像かを見分けるキー。Windows のドライブのパスは、大文字・小文字と区切りの違いを無視する */
export function imageKey(src) {
  if (src.packed) return 'package:' + src.packed;
  const path = String(src.resolved);
  return 'file:' + (/^[A-Za-z]:[\\/]/.test(path) ? path.replace(/\\/g, '/').toLowerCase() : path);
}

/** 元のテクスチャと画像を共有する複製。画像は変わらないので、GPU への転送はやり直させない */
function shareTexture(base) {
  const version = base.source.version;
  const t = base.clone();       // clone は画像も更新済みにするので、画像の版だけ戻す
  t.source.version = version;
  return t;
}

export class MapManager {
  constructor() {
    this.state = new Map();     // key → { status, ti, tile, info, image, decoded, via, textures: Map, message }
    this.images = new Map();    // imageKey → { status, decoded, via, message, bases: Map（用途 → 複製の元のテクスチャ）, promise }
    this.token = 0;
    this.data = null;
    this.loading = 0;           // 読み込み中の枚数（評価のプロファイラが、読み込み中のフレームを集計から除くため）
    this.lastDone = 0;          // 最後に読み終えた時刻（performance.now()。読み終えた直後は、GPU への転送などで描画が重い）
  }

  reset(data) {
    for (const s of this.state.values()) for (const t of s.textures.values()) t.dispose();
    this.state.clear();
    this.images.clear();
    this.token++;
    this.loading = 0;
    this.data = data;
    this.uv = new Map();        // テクスチャ番号 → { repeat: [u, v], offset: [u, v] }（いまの値）
    (data && data.textures || []).forEach((t, ti) => {
      if (t && t.uv) this.uv.set(ti, { repeat: t.uv.repeat.slice(0, 2), offset: t.uv.offset.slice(0, 2) });
    });
  }

  /** テクスチャ（three.js）に UV の繰り返し・オフセットを入れる（uv' = uv · repeat + offset。Maya の place2dTexture と同じ） */
  applyUv(t, ti) {
    const uv = this.uv && this.uv.get(ti);
    if (!uv) return;
    t.repeat.set(uv.repeat[0], uv.repeat[1]);
    t.offset.set(uv.offset[0], uv.offset[1]);
  }

  /**
   * リグ・アニメーションで決まる place2dTexture の値（animation.props の place2d）を、それを使うテクスチャに入れる。
   * values: { ofu, ofv, reu, rev, of: [u, v], re: [u, v] }（接続のある属性だけ。ないものはファイルの値）。変わったら true
   */
  setPlace2d(index, values) {
    let changed = false;
    (this.data && this.data.textures || []).forEach((info, ti) => {
      if (!info || !info.uv || info.uv.place2d !== index) return;
      const pick = (whole, u, v, base) => {
        const out = Array.isArray(whole) ? whole.slice(0, 2) : base.slice(0, 2);
        if (typeof u === 'number') out[0] = u;
        if (typeof v === 'number') out[1] = v;
        return out;
      };
      const next = {
        repeat: pick(values.re, values.reu, values.rev, info.uv.repeat),
        offset: pick(values.of, values.ofu, values.ofv, info.uv.offset),
      };
      const cur = this.uv.get(ti);
      if (cur && cur.repeat.every((x, i) => x === next.repeat[i]) && cur.offset.every((x, i) => x === next.offset[i])) return;
      this.uv.set(ti, next);
      changed = true;
      for (const [key, s] of this.state) {
        if (+String(key).split(':')[0] !== ti) continue;
        for (const t of s.textures.values()) this.applyUv(t, ti);
      }
    });
    return changed;
  }

  /** キー → 読み込み元（UDIM ならそのタイルのファイル） */
  source(key) {
    const [tiStr, tileStr] = String(key).split(':');
    const ti = +tiStr, tile = tileStr ? +tileStr : 0;
    const info = (this.data && this.data.textures || [])[ti];
    if (!info) return null;
    if (info.udim) {
      const t = (info.tiles || []).find((x) => x.tile === tile);
      return { ti, tile, info, url: t ? t.url : null, resolved: t ? t.resolved : null, packed: t ? t.packed || null : null, format: info.format };
    }
    return { ti, tile, info, url: info.url, resolved: info.resolved, packed: info.packed || null, format: info.format };
  }

  /** 設定に必要なマップのキー */
  neededKeys(materials, st) {
    const kinds = neededKinds(st);
    const keys = new Set();
    for (const m of materials) {
      for (const kind of kinds) {
        const mp = m.userData.maps[kind];
        if (mp) keys.add(mp.key);
      }
    }
    return keys;
  }

  /** 画像を読み込む（同じ画像の 2 回目からは、読み込み中・読み込み済みのものを返す）。promise は失敗しても reject しない */
  image(src, readViaBridge, opts) {
    const key = imageKey(src);
    let image = this.images.get(key);
    if (image) return image;
    image = { status: 'loading', bases: new Map() };
    this.images.set(key, image);
    const load = src.packed
      ? (opts && opts.readPacked
        ? opts.readPacked(src.packed).then(async (buf) => ({ decoded: await decodeImage(buf, src.format), via: 'package' }))
        : Promise.reject(new Error('同梱のテクスチャを読む方法がありません')))
      : loadImage(src.url, src.resolved, src.format, readViaBridge, opts);
    image.promise = load.then((r) => {
      Object.assign(image, { status: 'ok', decoded: r.decoded, via: r.via });
    }, (err) => {
      Object.assign(image, { status: 'error', message: String(err && err.message || err) });
    });
    return image;
  }

  /**
   * 足りないマップを読み込む。画像の読み込みが 1 枚終わるたびに onProgress(done, total) を呼ぶ（同じ画像は 1 枚と数える）。
   * .msv に同梱したもの（packed）は opts.readPacked(name) → ArrayBuffer・Uint8Array の Promise で読む。
   * @returns 読み込みを待つ画像の枚数（すべて読み込み済みの画像なら 0）
   */
  ensure(keys, readViaBridge, opts, onProgress, onError) {
    const token = this.token;
    const waiting = new Map();  // 画像 → それを使う [key, s] の一覧
    const settle = (key, s) => {
      const { status, decoded, via, message } = s.image;
      Object.assign(s, status === 'ok' ? { status, decoded, via } : { status, message });
      if (status === 'error' && onError) onError(key, s);
    };
    for (const key of keys) {
      if (this.state.has(key)) continue;
      const src = this.source(key);
      if (!src || !(src.resolved || src.packed) || !src.format) {
        this.state.set(key, { status: 'missing', ...src, textures: new Map() });
        continue;
      }
      const image = this.image(src, readViaBridge, opts);
      const s = { status: 'loading', ...src, image, textures: new Map() };
      this.state.set(key, s);
      if (image.status !== 'loading') settle(key, s);
      else if (waiting.has(image)) waiting.get(image).push([key, s]);
      else waiting.set(image, [[key, s]]);
    }
    let done = 0;
    this.loading += waiting.size;
    for (const [image, users] of waiting) {
      image.promise.then(() => {
        if (token !== this.token) return;
        for (const [key, s] of users) settle(key, s);
        this.loading--;
        this.lastDone = performance.now();
        done++;
        if (onProgress) onProgress(done, waiting.size);
      });
    }
    return waiting.size;
  }

  /** 読み込み済みならテクスチャ（用途ごとに 1 回だけ作る。同じ画像を使うほかのキーとは、画像だけを共有する） */
  texture(key, usage) {
    const s = this.state.get(key);
    if (!s || s.status !== 'ok') return null;
    let t = s.textures.get(usage);
    if (!t) {
      let base = s.image.bases.get(usage);
      if (!base) s.image.bases.set(usage, base = makeTexture(s.decoded, usage));
      t = shareTexture(base);
      this.applyUv(t, s.ti);
      s.textures.set(usage, t);
    }
    return t;
  }

  hasAlpha(key) {
    const s = this.state.get(key);
    return !!(s && s.status === 'ok' && s.decoded.hasAlpha);
  }

  /** テクスチャ番号ごとの状態（UDIM はタイルをまとめる）: ok / loading / error / missing / pending（未読み込み） */
  textureStatus(ti) {
    const info = (this.data && this.data.textures || [])[ti];
    if (!info) return { status: 'missing' };
    const keys = info.udim ? (info.tiles || []).map((t) => `${ti}:${t.tile}`) : [String(ti)];
    if (!keys.length) return { status: 'missing', info };
    const list = keys.map((k) => this.state.get(k));
    if (list.some((s) => s && s.status === 'loading')) return { status: 'loading', info };
    if (list.some((s) => s && s.status === 'error')) {
      return { status: 'error', info, message: list.find((s) => s && s.status === 'error').message };
    }
    if (list.some((s) => s && s.status === 'missing')) return { status: 'missing', info };
    if (list.every((s) => s && s.status === 'ok')) {
      const d = list[0].decoded;
      return {
        status: 'ok', info, via: list[0].via, tiles: keys.length, width: d.width, height: d.height,
        sourceWidth: d.sourceWidth, sourceHeight: d.sourceHeight, hasAlpha: list.some((s) => s.decoded.hasAlpha),
      };
    }
    return { status: 'pending', info };
  }
}
