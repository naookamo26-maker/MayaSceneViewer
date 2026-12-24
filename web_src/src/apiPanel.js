// 外部からの操作の表示: ビューポートの上の「AI が操作中」と、［止める］［再開する］［AI の操作の前に戻す］。
const BUSY_MS = 4000;                   // 最後の操作からこの時間は「操作中」とする

const LABELS = {
  'scene.open': 'シーンを開いています', 'scene.close': 'シーンを閉じました', 'image.capture': '画面を見ています', 'state.set': '表示を変えています',
  'view.frame': '視点を動かしています', 'rig.sample': '動きを測っています', 'anim.keys': 'キーを調べています', 'skin.weights': 'ウェイトを調べています',
  'marks.set': '印を付けています', 'marks.clear': '印を消しました',
};

export class ApiPanel {
  constructor(api) {
    this.api = api;
    this.el = null;
    this.stopped = false;
    this.timer = null;
    this.who = 'AI';
    this.last = '';
  }

  build() {
    const vp = document.getElementById('viewport');
    if (this.el || !vp) return;
    const el = document.createElement('div');
    el.id = 'api-panel';
    el.setAttribute('role', 'status');
    el.innerHTML = '<span class="api-dot"></span><span class="api-text"></span>'
      + '<button type="button" class="btn" data-act="restore" title="視点・表示・動かした分・選択を、操作が始まる前の状態に戻します">操作の前に戻す</button>'
      + '<button type="button" class="btn" data-act="stop">止める</button>'
      + '<button type="button" class="btn" data-act="close" aria-label="この表示を閉じる" title="この表示を閉じる">×</button>';
    el.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.act === 'restore') this.api.restore();
      else if (b.dataset.act === 'stop') this.api.control(this.stopped ? 'resume' : 'stop');
      else { this.api.before = null; this.hide(); }           // 閉じる: いまの表示を認めた（次の操作から写し直す）
    });
    vp.appendChild(el);
    this.el = el;
  }

  /** 操作が来た */
  activity(client, method) {
    this.build();
    if (!this.el) return;
    this.who = client === 'ai' ? 'AI' : '外部のプログラム';
    this.last = LABELS[method] || '調べています';
    this.busy = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.busy = false; this.update(); }, BUSY_MS);
    this.update();
  }

  setStopped(on) { this.stopped = on; this.build(); this.update(); }

  hide() { if (this.el) this.el.hidden = true; this.busy = false; clearTimeout(this.timer); }

  update() {
    if (!this.el) return;
    const can = this.api.canRestore;
    this.el.hidden = !(this.busy || this.stopped || can);
    this.el.dataset.state = this.stopped ? 'stopped' : this.busy ? 'busy' : 'done';
    const q = (s) => this.el.querySelector(s);
    q('.api-text').textContent = this.stopped ? `${this.who}の操作を止めています` : this.busy ? `${this.who} が操作中: ${this.last}` : `${this.who} が表示を変えました`;
    q('[data-act=restore]').hidden = !can;
    q('[data-act=restore]').textContent = `${this.who === 'AI' ? 'AI の' : ''}操作の前に戻す`;
    q('[data-act=stop]').textContent = this.stopped ? '再開する' : '止める';
    q('[data-act=close]').hidden = this.busy || this.stopped;
  }
}
