// 動いているビューアを見つけて操作する（接続ファイルの決まりは ma_viewer/api/discovery.py と同じ）。
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

/** ビューアが断った・失敗した。kind は種類（ma_viewer/api/methods.py の ApiError） */
export class ViewerError extends Error {
  constructor(message, data = {}) {
    super(message);
    this.data = data;
    this.kind = data.kind || '';
  }
}

export function apiDir(env = process.env) {
  if (env.MA_VIEWER_API_DIR) return env.MA_VIEWER_API_DIR;
  if (process.platform === 'win32' && env.LOCALAPPDATA) return path.join(env.LOCALAPPDATA, 'MayaSceneViewer', 'api');
  return path.join(os.homedir(), '.cache', 'MayaSceneViewer', 'api');
}

/** 1 つの操作を送る。つながらなければ kind: not_running */
export function rpc(info, method, params = {}, timeoutMs = 200000) {
  const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), 'utf8');
  return new Promise((resolve, reject) => {
    const gone = (why) => reject(new ViewerError(`ビューアにつながりません（${why}）。`, { kind: 'not_running' }));
    const req = http.request({
      host: '127.0.0.1', port: info.port, path: '/rpc', method: 'POST', agent: false, timeout: timeoutMs,
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length, Authorization: `Bearer ${info.token}`, 'X-Viewer-Client': 'ai' },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', (e) => gone(e.message));
      res.on('end', () => {
        let a;
        try { a = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { gone('返事を読めません'); return; }
        if (a.error) reject(new ViewerError(a.error.message, a.error.data)); else resolve(a.result);
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new ViewerError('ビューアから返事がありません。', { kind: 'timeout' })); });
    req.on('error', (e) => gone(e.code || e.message));
    req.end(body);
  });
}

/** 動いているビューアの一覧（最後に前面に出したものから） */
export async function instances(dir = apiDir()) {
  let names = [];
  try { names = await fs.readdir(dir); } catch { return []; }
  const list = await Promise.all(names.filter((n) => n.endsWith('.json')).map(async (n) => {
    try {
      const info = JSON.parse(await fs.readFile(path.join(dir, n), 'utf8'));
      const app = await rpc(info, 'app.info', {}, 5000);
      return { ...info, app };
    } catch { return null; }                              // 書きかけ・落ちたビューアのもの
  }));
  return list.filter(Boolean).sort((a, b) => (b.active || 0) - (a.active || 0));
}

/** 設定の値（拡張の設定で何も選んでいないと、"${user_config.…}" のまま届くことがある） */
export const configured = (v) => (v && !v.startsWith('${') ? v.trim() : '');

/** 起動するコマンド: exe のパスか、["python", "-m", "ma_viewer"] のような JSON の配列 */
export function launchCommand(text) {
  const v = configured(text);
  if (!v) return null;
  if (v.startsWith('[')) return JSON.parse(v);
  return [v];
}

export class ViewerLink {
  constructor(env = process.env) {
    this.command = launchCommand(env.MSV_VIEWER);
    this.pid = null;                                      // 使っているビューア（なければ、最後に前面に出したもの）
  }

  /** 使うビューアを選ぶ。1 度使ったものは、動いているあいだ使い続ける */
  async find() {
    const list = await instances();
    const one = list.find((i) => i.pid === this.pid) || list[0] || null;
    this.pid = one ? one.pid : null;
    return one;
  }

  async call(method, params, timeoutMs) {
    const info = await this.find();
    if (!info) {
      throw new ViewerError('つなげるビューアがありません。Maya Scene Viewer を起動して、［設定］→［外部からの操作を許可］をオンにしてもらってください。'
        + (this.command ? 'シーンのファイルが分かっていれば、open_scene で起動して開くこともできます。' : ''), { kind: 'not_running' });
    }
    return rpc(info, method, params, timeoutMs);
  }

  /** ビューアを起動して、つながるまで待つ */
  async launch(waitMs = 45000) {
    if (!this.command) {
      throw new ViewerError('ビューアが動いていません。Maya Scene Viewer を起動して［設定］→［外部からの操作を許可］をオンにするか、'
        + '拡張の設定で MayaSceneViewer.exe の場所を指定してもらってください。', { kind: 'not_running' });
    }
    const mark = randomUUID().replace(/-/g, '');
    const [cmd, ...args] = this.command;
    let failed = null;
    const child = spawn(cmd, [...args, '--api', '--api-id', mark], { detached: true, stdio: 'ignore' });
    child.on('error', (e) => { failed = e.message; });
    child.on('exit', (code) => { if (code) failed = `終了コード ${code}`; });
    child.unref();
    const end = Date.now() + waitMs;
    while (Date.now() < end) {
      const one = (await instances()).find((i) => i.launch === mark);
      if (one) { this.pid = one.pid; return one; }
      if (failed) throw new ViewerError(`ビューアを起動できませんでした（${failed}）。拡張の設定の、ビューアの場所を確かめてもらってください。`, { kind: 'not_running' });
      await new Promise((ok) => { setTimeout(ok, 250); });
    }
    throw new ViewerError('ビューアを起動しましたが、時間内につながりませんでした。少し待ってから viewer_status で確かめてください。', { kind: 'timeout' });
  }
}
