// 橋渡し（MCP サーバー）を 1 ファイルにまとめる: node build.mjs
//   server/index.mjs         まとめた JS（コミットする。使う側では npm install が要らない）
//   tools.json               道具の名前と説明の一覧（拡張の manifest.json に入れる。packaging/build_mcpb.py）
//   THIRD_PARTY_LICENSES.md  まとめた JS に入っているライブラリのライセンス
import { build } from 'esbuild';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const result = await build({
  entryPoints: ['src/index.js'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: ['node20'],
  minify: true,
  legalComments: 'eof',
  // CommonJS の依存が require を使うことがあるので、ESM でも使えるようにする
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  outfile: 'server/index.mjs',
  logLevel: 'warning',
  metafile: true,
});

const inputs = Object.keys(result.metafile.outputs['server/index.mjs'].inputs);
const packages = [...new Set(inputs.map((f) => (/^node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(f) || [])[1]).filter(Boolean))].sort();
writeFileSync('THIRD_PARTY_LICENSES.md', `# サードパーティのライセンス\n\nserver/index.mjs に入っているライブラリです（build.mjs が書き出します）。\n${packages.map((name) => {
  const dir = `node_modules/${name}`, info = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8'));
  const file = ['LICENSE', 'LICENSE.md', 'LICENSE.txt'].map((f) => `${dir}/${f}`).find(existsSync);
  return `\n## ${name} ${info.version}（${info.license}）\n${file ? `\n\`\`\`\n${readFileSync(file, 'utf8').trim()}\n\`\`\`\n` : ''}`;
}).join('')}`);

const client = new Client({ name: 'build', version: '1' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: ['server/index.mjs'] }));
const { tools } = await client.listTools();
await client.close();
writeFileSync('tools.json', `${JSON.stringify(tools.map((t) => ({ name: t.name, description: t.description })), null, 2)}\n`);
console.log(`ビルド完了: mcp/server/index.mjs（${(statSync('server/index.mjs').size / 1024).toFixed(0)} KB）`);
