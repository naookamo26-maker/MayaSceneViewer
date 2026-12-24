// 次に開いたときも使う、画面の好み（右パネルの幅・表示の設定など）。
//   Qt 版: QWebEngine の localStorage は終了すると消えるので、Python の QSettings に保存する。起動時の値は、ページができる前に
//          window.__msvPrefs として届く（viewer.py の _inject_prefs）。変えた分は bridge.saveSetting('ui', JSON) で送る
//   ブラウザ: localStorage
const SAVE_DELAY_MS = 150;       // スライダーのドラッグ中などに、続けて何度も送らない

const injected = typeof window !== 'undefined' && window.__msvPrefs && typeof window.__msvPrefs === 'object' ? window.__msvPrefs : null;
let store = injected ? { ...injected } : null;
let bridge = null;
let timer = null;
let dirty = false;

function send() {
  timer = null;
  if (!bridge || !dirty) return;           // つながる前の変更は、つながったときに送る（attachPrefs）
  dirty = false;
  bridge.saveSetting('ui', JSON.stringify(store));
}
function changed() {
  dirty = true;
  if (!timer) timer = setTimeout(send, SAVE_DELAY_MS);
}

/** Qt の QSettings に保存できるか（Qt 版だけ true） */
export const prefsInApp = () => !!store;

/** Qt との通信がつながった */
export function attachPrefs(b) {
  if (!store || !b || !b.saveSetting) return;
  bridge = b;
  if (dirty) send();
}

/** 保存した値（なければ null） */
export function getPref(key) {
  if (store) return store[key] ?? null;
  try { return localStorage.getItem(key); } catch (err) { return null; }
}

export function setPref(key, value) {
  if (store) { store[key] = value; changed(); return; }
  try { localStorage.setItem(key, String(value)); } catch (err) { /* 保存できなくてもよい */ }
}

export function removePref(key) {
  if (store) { delete store[key]; changed(); return; }
  try { localStorage.removeItem(key); } catch (err) { /* 保存できなくてもよい */ }
}

/** 保存した表示の設定のうち、既定値と同じ型のものだけを取り出す（壊れた値・古い版の値で画面を壊さない） */
export function validSettings(saved, defaults, keys) {
  const out = {};
  if (!saved || typeof saved !== 'object') return out;
  for (const k of keys) {
    const v = saved[k], d = defaults[k];
    if (v === undefined || v === null || typeof v !== typeof d || Array.isArray(v) !== Array.isArray(d)) continue;
    if (typeof v === 'number' && !Number.isFinite(v)) continue;
    out[k] = d && typeof d === 'object' && !Array.isArray(d) ? { ...d, ...v } : v;
  }
  return out;
}
