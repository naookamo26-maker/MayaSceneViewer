// 操作方法（ブラウザ版の［ウインドウ］→［操作方法］・F1）。内容は ma_viewer/web/help.json で、Qt 版のウィンドウ（help_dialog.py）と
// 共通。ビルド時に埋め込む（build.mjs の __HELP_SECTIONS__）

/** host（'qt' | 'browser'）で使う項目と行だけにする（host のないものは両方で使う） */
export function sectionsFor(sections, host) {
  const ok = (x) => !x.host || x.host === host;
  return sections.filter(ok).map((s) => ({ ...s, rows: s.rows.filter(ok) }));
}

/** 検索語（空白区切り。すべて含むもの）に合う行と補足だけにする。項目の名前に合えば、その項目をすべて出す */
export function searchHelp(sections, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const has = (text) => { const t = text.toLowerCase(); return words.every((w) => t.includes(w)); };
  if (!words.length) return sections;
  return sections.map((s) => (has(`${s.name} ${s.lead}`) ? s : {
    ...s, rows: s.rows.filter((r) => has(`${r.ops.join(' ')} ${r.text}`)), notes: s.notes.filter(has),
  })).filter((s) => s.rows.length || s.notes.length);
}

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

/** 1 つの操作（キー・［メニュー］・"@ボタンの id"（ツールバーと同じアイコン））の要素 */
function opEl(op) {
  if (!op.startsWith('@')) return el('span', op.startsWith('［') ? 'help-menu' : 'help-key', op);
  const id = op.slice(1);
  const b = document.getElementById(id) || document.querySelector(`[data-tool="${id}"], [data-pick="${id}"]`);
  const svg = b && b.querySelector('svg');
  if (!svg) return null;
  const s = el('span', 'help-icon');
  s.appendChild(svg.cloneNode(true));
  return s;
}

function sectionEl(s) {
  const box = el('section', 'help-section');
  box.append(el('h3', '', s.name), el('p', 'muted small', s.lead));
  const table = el('table');
  for (const r of s.rows) {
    const tr = el('tr'), ops = el('td', 'help-ops');
    for (const o of r.ops) { const e = opEl(o); if (e) ops.appendChild(e); }
    tr.append(ops, el('td', '', r.text));
    table.appendChild(tr);
  }
  box.appendChild(table);
  if (s.notes.length) {
    const ul = el('ul', 'muted small');
    for (const n of s.notes) ul.appendChild(el('li', '', n));
    box.appendChild(ul);
  }
  return box;
}

export class HelpDialog {
  constructor(sections) {
    this.sections = sectionsFor(sections, 'browser');
    this.dialog = document.getElementById('help-dialog');
    this.body = document.getElementById('help-body');
    this.nav = document.getElementById('help-nav');
    this.input = document.getElementById('help-search');
    document.getElementById('help-dialog-close').addEventListener('click', () => this.dialog.close());
    this.input.addEventListener('input', () => this.render());
    for (const s of this.sections) {
      const b = el('button', '', s.name);
      b.type = 'button';
      b.addEventListener('click', () => {
        if (this.input.value) { this.input.value = ''; this.render(); }
        this.body.children[this.sections.indexOf(s)].scrollIntoView({ block: 'start' });
      });
      this.nav.appendChild(b);
    }
  }

  render() {
    const q = this.input.value.trim();
    const found = searchHelp(this.sections, q);
    this.body.replaceChildren(...(found.length ? found.map(sectionEl) : [el('p', 'muted', `「${q}」に合う操作はありません。`)]));
    this.body.scrollTop = 0;
  }

  open() {
    if (this.dialog.open) return;
    this.render();
    this.dialog.showModal();
    this.input.focus();
  }
}
