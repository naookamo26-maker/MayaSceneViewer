// 大きなデータ（アニメーション・ノードの一覧）を Web Worker に渡すための、JSON の文字列への詰め直し。
// postMessage にオブジェクトのまま渡すと、ワーカーごとに要素を 1 つずつ複製して画面のスレッドが止まる。1 回だけ文字列にすれば、
// ワーカーごとには文字列を写すだけで済む（受け取る側も JSON.parse のほうが速い）。
// JSON で表せない値（-0・NaN・無限大・undefined・型付き配列）は、置き場所と一緒に別に渡して戻す（値は 1 つも変えない）。

/** 詰められない（Map・Date など。オブジェクトのまま渡す） */
class Unsupported extends Error {}

/** JSON にできる普通の値だけのオブジェクト・配列か */
function isPlain(x) {
  if (Array.isArray(x)) return true;
  const p = Object.getPrototypeOf(x);
  return (p === Object.prototype || p === null) && typeof x.toJSON !== 'function';
}

/**
 * オブジェクトを詰める → { packed: true, json, patches: [[置き場所（キーの並び）, 値]] }。詰められなければ obj のまま返す。
 * 型付き配列は、いちばん外側の項目だけ扱う（times・values など）
 */
export function packJson(obj) {
  if (!obj || typeof obj !== 'object' || !isPlain(obj)) return obj;
  const patches = [], at = [];
  const check = (k, v) => {
    const t = typeof v;
    if (t === 'number') {
      // v - v は、無限大・NaN なら NaN（0 にならない）
      if (v - v !== 0 || (v === 0 && 1 / v < 0)) patches.push([[...at, k], v]);
    } else if (t === 'object') {
      if (ArrayBuffer.isView(v)) {
        if (at.length) throw new Unsupported();
        patches.push([[k], v]);
      } else {
        if (!isPlain(v)) throw new Unsupported();
        at.push(k);
        visit(v);
        at.pop();
      }
    } else if (t === 'undefined') patches.push([[...at, k], v]);
    else throw new Unsupported();
  };
  const visit = (x) => {
    if (Array.isArray(x)) {
      for (let i = 0; i < x.length; i++) {
        const v = x[i];
        if (v !== null && typeof v !== 'string' && typeof v !== 'boolean') check(i, v);
      }
      return;
    }
    for (const k of Object.keys(x)) {
      const v = x[k];
      if (v !== null && typeof v !== 'string' && typeof v !== 'boolean') check(k, v);
    }
  };
  let src = obj;
  try {
    visit(obj);
    for (const [path, v] of patches) {
      if (!ArrayBuffer.isView(v)) continue;
      if (src === obj) src = Array.isArray(obj) ? obj.slice() : { ...obj };
      src[path[0]] = null;                               // 場所（キーの順）だけ残す
    }
    // undefined の項目も、キーの順が変わらないよう場所を残す
    const json = patches.some((p) => p[1] === undefined)
      ? JSON.stringify(src, (k, v) => (v === undefined ? null : v)) : JSON.stringify(src);
    return { packed: true, json, patches };
  } catch (e) {
    if (e instanceof Unsupported || e instanceof RangeError) return obj;    // RangeError: 入れ子が深い・文字列の長さの上限
    throw e;
  }
}

/** packJson で詰めたものを戻す（詰めていないものは、そのまま返す） */
export function unpackJson(p) {
  if (!p || p.packed !== true || typeof p.json !== 'string') return p;
  const obj = JSON.parse(p.json);
  for (const [path, v] of p.patches) {
    let x = obj;
    for (let i = 0; i < path.length - 1; i++) x = x[path[i]];
    x[path[path.length - 1]] = v;
  }
  return obj;
}
