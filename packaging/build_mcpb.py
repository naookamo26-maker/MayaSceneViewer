# -*- coding: utf-8 -*-
"""Claude Desktop の拡張（.mcpb）を作る:  python packaging/build_mcpb.py  → dist/MayaSceneViewer.mcpb

中身は mcp/ の manifest.json・icon.png・server/index.mjs（まとめ済みの JS。mcp/build.mjs で作ってコミットしてある）を zip にしたもの。
バージョンは ma_viewer/version.py のものを入れる。Node.js は要らない（Claude Desktop に入っているものを使う）。
"""
from __future__ import annotations

import json
import os
import re
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MCP = os.path.join(ROOT, "mcp")


def build(out: str) -> str:
    with open(os.path.join(ROOT, "ma_viewer", "version.py"), encoding="utf-8") as f:
        version = re.search(r'__version__\s*=\s*"([^"]+)"', f.read()).group(1)
    with open(os.path.join(MCP, "manifest.json"), encoding="utf-8") as f:
        manifest = json.load(f)
    manifest["version"] = version
    with open(os.path.join(MCP, "tools.json"), encoding="utf-8") as f:
        manifest["tools"] = json.load(f)                 # 道具の一覧（mcp/build.mjs が書き出す）
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
        for name in ("icon.png", "server/index.mjs", "THIRD_PARTY_LICENSES.md"):
            z.write(os.path.join(MCP, name), name)
    return out


if __name__ == "__main__":
    path = build(sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "dist", "MayaSceneViewer.mcpb"))
    print("作りました: %s（%d KB）" % (path, os.path.getsize(path) // 1024))
