// Maya Scene Viewer の橋渡し（MCP サーバー）。AI アプリがこのプログラムを起動し、標準入出力で話す。
// 標準出力は通信に使うので、ログは標準エラーに出す。
import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { INSTRUCTIONS, registerTools } from './tools.js';
import { ViewerLink } from './viewer.js';

// バージョンは、拡張の manifest.json のもの（packaging/build_mcpb.py がビューアのバージョンを入れる）
let version = '0.0.0';
try { version = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8')).version; } catch { /* このファイルだけを置いて使っている */ }
const link = new ViewerLink();

serveStdio(() => {
  const server = new McpServer({ name: 'maya-scene-viewer', title: 'Maya Scene Viewer', version }, { instructions: INSTRUCTIONS });
  registerTools(server, link);
  return server;
});
