#!/bin/sh
# 試作: .ma → Blender（.blend）→ テイク（.msva）の往復を一度に行い、ずれを表示する。
#   sh tools/blender/roundtrip.sh scene.ma 作業フォルダ [Blender の Python]
# Blender の Python は bpy を入れた Python（pip install bpy。Python 3.13）か、"blender -b --python-exit-code 1 -P" の代わりに使うもの。
set -e
MA="$1"; OUT="$2"; PY="${3:-python}"
NAME=$(basename "$MA" .ma)
HERE=$(cd "$(dirname "$0")/../.." && pwd)
mkdir -p "$OUT"
python -m ma_viewer export "$MA" -o "$OUT/$NAME.json" > /dev/null
node "$HERE/web_src/tools/blender/maya_to_blender.mjs" "$OUT/$NAME.json" -o "$OUT/$NAME.bake.json"
"$PY" "$HERE/tools/blender/build_blender_scene.py" "$OUT/$NAME.bake.json" "$OUT/$NAME.blend" | grep -v '^[0-9][0-9]:' || true
"$PY" "$HERE/tools/blender/dump_blender_pose.py" "$OUT/$NAME.blend" "$OUT/$NAME.pose.json" | grep -v '^[0-9][0-9]:' || true
node "$HERE/web_src/tools/blender/blender_to_take.mjs" "$OUT/$NAME.json" "$OUT/$NAME.pose.json" -o "$OUT/$NAME.blender.msva"
node "$HERE/web_src/tools/blender/roundtrip_check.mjs" "$OUT/$NAME.json" "$OUT/$NAME.pose.json"
