// シーンのパッケージ（.msv。ma_viewer/package.py が書き出す zip）の読み込み。
//   * zip の目次（セントラルディレクトリ）を読み、必要な項目だけをメモリの上で展開する（ファイルは作らない）
//   * 展開はブラウザ標準の DecompressionStream('deflate-raw')（Chromium 103 以降。Qt 6.5 以降の WebEngine も同じ）
//   * scene.json の数値の配列 {dtype, count, buffer, offset} は、bin の該当部分を型付き配列にして置き換える
//     （配列ごとに独立したバッファにする。Worker に送るとき、大きなバッファ全体を複製しないように）
//   * テクスチャは read(name) で必要になったときに展開する
//   * view.json（書き出したときの表示の状態）は scene.savedView に入れる
//   * takes.json（テイク。数値の配列は bin/takes.bin）は scene.savedTakes に入れる。テイクだけのファイル（.msva）は openTakes

export const PACKAGE_EXT = /\.msv$/i;
export const TAKES_EXT = /\.msva$/i;
const FORMAT_NAME = 'maya-scene-viewer-package';
const TAKES_FORMAT = 'maya-scene-viewer-takes';
const TAKES_VERSION = 1;
export const TAKES_ONLY = 'テイクだけのファイル（.msva）です。シーンを開いてから、テイクとして読み込んでください';
const FORMAT_VERSION = 2;          // 2: 数値の配列を詰め直す（ref.encoding）。1 の .msv も読める
const TYPES = { float32: Float32Array, int32: Int32Array, uint16: Uint16Array, uint8: Uint8Array };

/** zip の目次: 名前 → { method, crc, compSize, size, dataStart } */
export function readZipDirectory(buffer) {
  const u8 = new Uint8Array(buffer);
  const dv = new DataView(buffer instanceof ArrayBuffer ? buffer : u8.buffer, u8.byteOffset, u8.byteLength);
  // 終端レコード（End of Central Directory）を後ろから探す（コメントは最大 65535 バイト）
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip として読めません（壊れているか、.msv ではありません）');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  if (count === 0xffff || p === 0xffffffff) throw new Error('4 GB を超えるパッケージ（ZIP64）には対応していません');
  const dec = new TextDecoder();
  const entries = new Map();
  for (let k = 0; k < count; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('zip の目次が壊れています');
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const compSize = dv.getUint32(p + 20, true);
    const size = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
    // 中身の位置は、各項目の前のローカルヘッダの大きさ（名前・拡張の長さは目次と違うことがある）で決まる
    if (dv.getUint32(local, true) !== 0x04034b50) throw new Error(`zip の項目が壊れています: ${name}`);
    const dataStart = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    entries.set(name, { method, crc, compSize, size, dataStart });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

let crcTable = null;

/** zip の検査値（CRC-32） */
export function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  const T = crcTable;
  let c = -1;
  for (let i = 0, n = bytes.length; i < n; i++) c = T[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 開いた .msv */
export class ScenePackage {
  constructor(buffer) {
    this.bytes = new Uint8Array(buffer);
    this.entries = readZipDirectory(buffer);
  }

  has(name) { return this.entries.has(name); }

  /** 項目を展開して Uint8Array で返す。壊れていれば（展開できない・大きさか検査値が目次と違う）誤りにする */
  async read(name) {
    const e = this.entries.get(name);
    if (!e) throw new Error(`パッケージに ${name} がありません`);
    const raw = this.bytes.subarray(e.dataStart, e.dataStart + e.compSize);
    if (e.method !== 0 && e.method !== 8) throw new Error(`対応していない圧縮方式です（${e.method}）: ${name}`);
    if (e.method === 8 && typeof DecompressionStream === 'undefined') throw new Error('このブラウザは展開（DecompressionStream）に対応していません');
    let out = null;
    try {
      out = e.method === 0 ? raw.slice() : await inflateRaw(raw);
    } catch (err) { /* 展開できない: 下で誤りにする */ }
    if (!out || out.length !== e.size || crc32(out) !== e.crc) {
      throw new Error(`ファイルが壊れています（${name} を正しく読めません）。もう一度コピーするか、書き出し直してください`);
    }
    return out;
  }

  async readJson(name) {
    return JSON.parse(new TextDecoder().decode(await this.read(name)));
  }

  /** シーン（共通 JSON）。数値の配列は型付き配列にする */
  async scene() {
    const manifest = this.has('manifest.json') ? await this.readJson('manifest.json') : {};
    if (manifest.format === TAKES_FORMAT) throw new Error(TAKES_ONLY);
    if (manifest.format && manifest.format !== FORMAT_NAME) throw new Error(`対応していないパッケージです（format: ${manifest.format}）`);
    if ((manifest.version || 1) > FORMAT_VERSION) {
      throw new Error(`新しい版のビューアで作られたパッケージです（version ${manifest.version}）。ビューアを更新してください`);
    }
    if (!this.has('scene.json')) throw new Error('シーンのパッケージ（.msv）ではありません（scene.json がありません）');
    const data = await this.readJson('scene.json');
    await this.resolveArrays(data);
    // 書き出したときの表示の状態（カメラ・表示設定・非表示・フレーム・ポーズ）。ビューアが読み込みの最後に入れる
    if (this.has('view.json')) {
      try {
        data.savedView = await this.readJson('view.json');
      } catch (err) {
        (data.warnings = data.warnings || []).push(`保存された表示の状態（view.json）を読めません: ${err.message}`);
      }
    }
    if (this.has('takes.json')) {
      try {
        data.savedTakes = await this.takes();
      } catch (err) {
        (data.warnings = data.warnings || []).push(`テイク（takes.json）を読めません: ${err.message}`);
      }
    }
    this.manifest = manifest;
    return data;
  }

  /** バイナリを指す配列を、型付き配列に置き換える（その場で書き換える） */
  async resolveArrays(data) {
    const buffers = new Map();
    const refs = [];
    collectRefs(data, refs);
    for (const r of refs) if (!buffers.has(r.ref.buffer)) buffers.set(r.ref.buffer, await this.read(r.ref.buffer));
    for (const r of refs) r.set(toTyped(r.ref, buffers.get(r.ref.buffer)));
    return data;
  }

  /** テイクの一覧（takes.json。数値の配列は型付き配列。なければ空） */
  async takes() {
    if (!this.has('takes.json')) return [];
    const data = await this.resolveArrays(await this.readJson('takes.json'));
    if (!data || !Array.isArray(data.takes)) throw new Error('takes.json の形が正しくありません（takes がありません）');
    return data.takes;
  }
}

/** ArrayBuffer（.msva か、テイクを入れた .msv）→ テイクの一覧 */
export async function openTakes(buffer) {
  const pkg = new ScenePackage(buffer);
  const manifest = pkg.has('manifest.json') ? await pkg.readJson('manifest.json') : {};
  if (manifest.format && manifest.format !== TAKES_FORMAT && manifest.format !== FORMAT_NAME) {
    throw new Error(`対応していないファイルです（format: ${manifest.format}）`);
  }
  if (manifest.format === TAKES_FORMAT && (manifest.version || 1) > TAKES_VERSION) {
    throw new Error(`新しい版のビューアで作られたテイクのファイルです（version ${manifest.version}）。ビューアを更新してください`);
  }
  if (manifest.format === TAKES_FORMAT && !pkg.has('takes.json')) throw new Error('テイクがありません（takes.json がありません）');
  return pkg.takes();
}

function isRef(x) {
  return x && typeof x === 'object' && !Array.isArray(x) && typeof x.buffer === 'string' && 'dtype' in x && 'count' in x && !('data' in x);
}

/** 配列の参照と、置き換える関数を集める */
function collectRefs(obj, out) {
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      const v = obj[i];
      if (v && typeof v === 'object') {
        if (isRef(v)) out.push({ ref: v, set: (a) => { obj[i] = a; } });
        else collectRefs(v, out);
      }
    }
  } else if (obj && typeof obj === 'object') {
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (v && typeof v === 'object') {
        if (isRef(v)) out.push({ ref: v, set: (a) => { obj[k] = a; } });
        else collectRefs(v, out);
      }
    }
  }
}

function toTyped(ref, bin) {
  const T = TYPES[ref.dtype];
  if (!T) throw new Error(`対応していない配列の型です: ${ref.dtype}`);
  const size = T.BYTES_PER_ELEMENT;
  const start = ref.offset || 0, len = ref.count * size;
  if (start + len > bin.length) throw new Error('パッケージの数値のデータが足りません（壊れている可能性があります）');
  const enc = ref.encoding;
  if (!enc || enc === 'none') return new T(bin.slice(start, start + len).buffer);   // そのまま並ぶ（version 1 は encoding なし）
  if (enc !== 'shuffle' && !(enc === 'delta-shuffle' && T !== Float32Array)) {
    throw new Error(`対応していない配列の詰め方です: ${enc}（${ref.dtype}）`);
  }
  // 桁ごとに並べたバイト（全要素の 1 バイト目、2 バイト目、…）を、要素ごとの並びに戻す（ma_viewer/package.py の encode_array）
  const out = new Uint8Array(len), n = ref.count;
  if (size === 1) out.set(bin.subarray(start, start + len));
  else {
    for (let b = 0; b < size; b++) {
      const src = bin.subarray(start + b * n, start + (b + 1) * n);
      for (let i = 0, o = b; i < n; i++, o += size) out[o] = src[i];
    }
  }
  const a = new T(out.buffer);
  // 整数: 前の要素との差を足し戻す（型の桁で回り込む。代入で Int32・Uint16・Uint8 に切り詰められる）
  if (enc === 'delta-shuffle') for (let i = 1; i < n; i++) a[i] = a[i] + a[i - 1];
  return a;
}

/** ArrayBuffer（.msv の中身）→ { scene, pkg } */
export async function openPackage(buffer) {
  const pkg = new ScenePackage(buffer);
  const scene = await pkg.scene();
  return { scene, pkg };
}
