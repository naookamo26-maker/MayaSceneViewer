// 同じシーンを開き直した（F5・同じファイルを開く）ときに、見ていた状態を引き継ぐかの判定。引き継ぐ処理は main.js の
// captureReopen・applyReopen・applyReopenFrame

/**
 * シーンの見分け。Qt 版はファイルのパス、ブラウザはパスが分からないので URL かファイルの名前（中身・更新日時は、直して
 * 開き直すと変わるので使わない）。見分けられなければ ''
 */
export function sceneIdentity(data, opts = {}) {
  if (opts.url) return `url:${opts.url}`;
  if (opts.fileName) return `file:${opts.fileName}`;
  const s = (data && data.source) || {};
  const path = s.packagePath || s.path || '';
  return path || s.kind === 'maya' ? `${s.kind === 'maya' ? 'maya' : 'path'}:${path}` : '';
}

/**
 * 前のシーンのノードの半分以上が、新しいシーンにもあるか。名前が同じだけの別のシーン（ブラウザで開いた、別のフォルダの同じ名前の
 * ファイル・保存していない Maya のシーン）や、中身を入れ替えたファイルに、前の視点を当てない
 */
export function mostlySameNodes(before, after) {
  if (!before || !before.length || !after) return false;
  const paths = new Set(after.map((n) => n.path));
  let hit = 0;
  for (const n of before) if (paths.has(n.path)) hit++;
  return hit * 2 >= before.length;
}
