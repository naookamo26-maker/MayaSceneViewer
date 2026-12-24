# 外部からの操作（API）と AI アプリ

このページは [README](../README.md) から分けたものです。

同じ PC で動くプログラムから、開いているビューアを操作できます。使い方は 2 つあります。

- **AI アプリから**: Claude Desktop・Claude Code などに「3 人目の足が滑っているフレームを探して」のように頼むと、AI がビューアの画像と値を見て答え、必要なら画面を動かします。
- **Python などから**: `ma_viewer_client.py` を使って、同じ操作を自分のスクリプトから呼びます。

```
Claude Desktop・Claude Code ──標準入出力──▶ mcp/（橋渡し） ─┐
                                                            ├─ HTTP（127.0.0.1）─▶ ビューア（Python → 画面）
Python のスクリプト（ma_viewer_client.py） ─────────────────┘
```

## はじめに: 操作を許可する

初めは**オフ**です。ビューアの［設定］→［外部からの操作を許可］をオンにします（次の起動でも使います）。`--api` を付けて起動すると、その起動のあいだだけオンになります。オンのあいだは、ステータスバーに「外部からの操作: 許可中」と出ます。

AI アプリが操作しているあいだは、ビューポートに「AI が操作中」と出ます。

- ［止める］: 画面やファイルを変える操作を受け付けなくします（見る操作は続けられます）。［再開する］で戻ります。
- ［操作の前に戻す］: AI が画面を変える前の表示（視点・フレーム・選択・ポーズなど）に戻します。

AI アプリを使うと、**画像・ノードの名前・位置などの値が、その AI のサービスに送られます**。社外に出せないシーンでは使わないでください。シーンファイルそのものは送りません。

## AI アプリから使う

### Claude Desktop

1. 拡張のファイル `MayaSceneViewer.mcpb` を用意します（`python packaging/build_mcpb.py` で `dist/` に作れます）。
2. Claude Desktop の設定 → 拡張機能（Extensions）→ 詳細設定で、このファイルをインストールします。
3. 拡張の設定で次を決めます（どちらも省略できます）。
   - **MayaSceneViewer.exe の場所**: ビューアが動いていないときに、Claude が起動できるようになります。
   - **書き出し用のフォルダ**: Claude が画像などを保存する場所です（既定は「ドキュメント」の `MayaSceneViewer`）。Claude が書き込むのはこのフォルダだけです。

Node.js を入れる必要はありません（Claude Desktop に入っているものを使います）。

### Claude Code・ほかの MCP のアプリ

Node.js 20 以降が要ります。

```
claude mcp add --transport stdio maya-scene-viewer -- node C:/tools/maya_ma_viewer/mcp/server/index.mjs
```

環境変数 `MSV_VIEWER` に起動のしかた（exe のパス、または `["python", "C:/tools/maya_ma_viewer/run_viewer.py"]` のような JSON の配列）、`MSV_OUTPUT_DIR` に書き出し用のフォルダを指定できます。

### AI ができること

| 道具 | すること |
|---|---|
| `viewer_status` | 開いているシーンの概要・読み込みの状態・いまの表示 |
| `open_scene` | シーンを開く（ビューアが動いていなければ起動する） |
| `find_nodes` | 名前・種類・役割（IK コントローラーなど）でノードを探す |
| `inspect_node` | 位置・値・ロック・スキンなどと、何が動かしているか（コンストレイント・IK・計算ノードをたどる） |
| `look` | 好きな向き・フレーム・表示の設定の画像を見る（いくつか並べられる）。利用者の画面は変わらない |
| `set_state` | 利用者の画面を変える（フレーム・視点・表示・選択・ポーズなど） |
| `export_file` | 書き出し用のフォルダに保存する（同じ名前があれば番号を付ける。上書きしない） |

頼み方の例:

- 「いま開いているシーンを、正面・横・上から見て説明して」
- 「右手首を動かしているのは何？　たどって教えて」
- 「1・12・24 フレームのポーズを並べた画像を書き出して」

元のシーンファイル（.ma・.msv）は書き換えません。プログラムを送り込んで実行させる操作はありません。

## Python から使う

`ma_viewer_client.py` の 1 ファイルだけをコピーして使えます（標準ライブラリだけ。Python 3.8 以降）。

```python
import ma_viewer_client as mvc

v = mvc.connect()                                  # 動いているビューア（最後に前面に出したもの）
# v = mvc.launch(r"C:/tools/MayaSceneViewer.exe")  # 起動してつなぐ（許可の設定は要らない）

v.scene.open(path=r"C:/work/shot.ma")              # 読み込みが終わるまで待つ
for f in (1, 12, 24):
    v.image.capture(path=r"C:/work/front_%d.png" % f, width=1920, height=1080,
                    state={"frame": f, "camera": {"mode": "fit", "direction": "front"}})
print(v.nodes.get(nodes=["L_wrist_jnt"], frame=12)["nodes"][0]["world"]["position"])
```

失敗すると `ViewerError` になります。`kind` で種類、`data` で手がかりが分かります。

| kind | 意味 |
|---|---|
| `invalid_params` | 引数の間違い（`param` に項目、`allowed` に使える値） |
| `node_not_found`・`node_ambiguous` | ノードがない・1 つに決まらない（`candidates` に候補） |
| `no_scene`・`loading`・`no_animation` | シーンを開いていない・読み込み中・アニメーションがない |
| `load_failed`・`superseded` | 読み込めなかった・待っている間に別のファイルを開いた |
| `file_not_found`・`file_exists`・`file_error` | ファイルがない・同じ名前がある（`overwrite=True` で上書き）・書けない |
| `scene_changed` | `expect_scene` の番号と違うシーンになっている |
| `stopped` | 利用者が［止める］を押した |
| `busy`・`timeout`・`closed`・`not_running` | ほかの操作の途中・時間切れ・終了した・つながらない |

操作は届いた順に 1 つずつ実行します。返事の `scene` はシーンの番号で、開き直すたびに変わります。次の操作に `expect_scene` として渡すと、途中で別のシーンに変わったときに実行しません。

### 表示の状態

`state.get` の返事と同じ形を、`state.set`・`image.capture` に渡します。渡した項目だけが変わり、1 つでも間違いがあれば何も変えません。

```python
v.state.set(
    settings={"joints": True, "shading": "flat"},          # 表示の設定（使えるものは state.get の settings）
    frame=12, range=[1, 48], playing=False,
    camera={"mode": "fit", "nodes": ["L_arm_grp"], "direction": "left", "margin": 1.2},
    visibility={"hidden": ["prop_grp"], "shown": [], "reset": []},
    poses=[{"path": "L_wrist_ctrl", "r": [0, 0, 30]}],      # いまの姿勢に足す分（ローカル軸）。{"path": …, "reset": True} で消す
    selection=["L_wrist_ctrl"],
    takes={"active": -1})
```

カメラは `free`（`position`・`target`・`fov`）、`scene`（シーンのカメラ。`path`）、`fit`（`nodes` が収まる位置。省略すると見えているもの全体）の 3 つです。向きの `left`・`right` は、+Z を向いたキャラクターから見た左右です。

`image.capture` に `state` か `views` を渡すと、その見た目で撮ってから画面を元に戻します。画面には途中の様子は出ません。元に戻す（Ctrl+Z）の履歴にも残りません。

### 出来事を待つ

```python
last = v.app.info()["last_event"]
while True:
    r = v.events.wait(after=last, timeout=60)
    for e in r["events"]:
        print(e["type"], e)                                # load.ready・selection・frame・take・scene.closed など
    last = r["last"]
```

## ほかの言語から使う（通信の形）

- 接続ファイル: Windows は `%LOCALAPPDATA%/MayaSceneViewer/api/*.json`、それ以外は `~/.cache/MayaSceneViewer/api/*.json`（環境変数 `MA_VIEWER_API_DIR` で変更）。`port`・`token`・`pid`・`active`（最後に前面に出した時刻）などが入っています。
- 要求: `POST http://127.0.0.1:<port>/rpc`、ヘッダーに `Authorization: Bearer <token>`、本文は JSON-RPC 2.0（`{"jsonrpc": "2.0", "id": 1, "method": "nodes.find", "params": {"name": "*wrist*"}}`。まとめて送る形は使えません）。
- ポートと合言葉は、起動するたびに変わります。待ち受けるのは 127.0.0.1 だけで、合言葉のない要求・Web ページからの要求は断ります。

## 操作の一覧

<!-- 操作の一覧: tools/make_api_doc.py が書く -->

### `app.info`

ビューアの版・開いているシーン・読み込みの状態。

### `app.methods`

使える操作と引数の一覧。

### `scene.open`

ファイル（.ma・.msv・.json）を開く。［止める］のあいだは使えません。

| 引数 | 型 | 説明 |
|---|---|---|
| `path`（必須） | 文字列 | ファイルのパス |
| `wait` | 文字列 | どこまで待つか: animation（既定。アニメーションまで）・scene（形まで）・none（待たない） |
| `timeout` | 数 | 待つ秒数の上限（既定 600） |

### `scene.close`

開いているシーンを閉じる。［止める］のあいだは使えません。

### `scene.info`

シーンの概要（数・範囲・カメラ・警告）。

| 引数 | 型 | 説明 |
|---|---|---|
| `warnings` | true・false | 警告の文章も返す（既定 false。数だけ） |

### `nodes.find`

ノードを探す。

| 引数 | 型 | 説明 |
|---|---|---|
| `name` | 文字列 | 名前。* は任意の文字。\| を含めるとパスで探す |
| `type` | 文字列 | 種類: joint・transform・mesh・curve・camera・locator など |
| `role` | 文字列 | コントローラーの役割: ik・pole・spline・constraint・aim・switch・driven・locator・other・any |
| `under` | 文字列 | このノードの下だけを探す |
| `animated` | true・false | キーのあるノードだけ |
| `limit` | 整数 | 返す数（既定 50、最大 1000） |
| `offset` | 整数 | 何件目から返すか（既定 0） |

### `nodes.get`

ノードの情報（位置・値・キー・動かしているもの・スキンなど）。

| 引数 | 型 | 説明 |
|---|---|---|
| `nodes`（必須） | 配列・文字列 | ノード（パスか、1 つに決まる名前）の一覧（最大 50） |
| `frame` | 数 | このフレームでの値（省略時は、いま表示しているフレーム。画面は変えない） |

### `rig.trace`

ノードを動かしているもの（上流）・ノードが動かしているもの（下流）をたどる。

| 引数 | 型 | 説明 |
|---|---|---|
| `node`（必須） | 文字列 | ノード（計算ノードの名前でもよい） |
| `attr` | 文字列 | この属性からたどる（例 rx。省略時はすべて） |
| `direction` | 文字列 | up（既定。上流）・down（下流） |
| `depth` | 整数 | たどる段数（既定 4、最大 20） |
| `limit` | 整数 | 返すノードの数の上限（既定 60、最大 500） |

### `state.get`

いまの表示の状態（設定・カメラ・フレーム・表示・ポーズ・選択）。

### `state.set`

表示の状態を変える。誤りがあれば何も変えない。［止める］のあいだは使えません。

| 引数 | 型 | 説明 |
|---|---|---|
| `settings` | オブジェクト | 表示の設定 |
| `takes` | オブジェクト | {active: テイクの番号（-1 はシーンのアニメーション）} |
| `range` | 配列 | 再生範囲 [開始, 終了] |
| `frame` | 数 | フレーム |
| `sequence` | オブジェクト | カメラシーケンサ {follow, frame} |
| `visibility` | オブジェクト | 表示・非表示 {hidden, shown, reset, meshes} |
| `poses` | 配列 | 動かした分 [{path, t, r, s}] か [{path, reset: true}] |
| `selection` | 配列 | 選択（最後がリード） |
| `camera` | オブジェクト | カメラ {mode: free・scene・fit, …} |
| `playing` | true・false | 再生するか |
| `version` | 整数 | state.get の返事をそのまま渡せるように受け取る |

### `view.frame`

ノード（省略時は全体）が画面に収まるように視点を動かす。［止める］のあいだは使えません。

| 引数 | 型 | 説明 |
|---|---|---|
| `nodes` | 配列・文字列 | ノード（パスか、1 つに決まる名前）の一覧 |
| `direction` | 文字列・配列 | 見る向き: front・back・left・right・top・bottom・perspective か [x, y, z]（省略時はいまの向き） |
| `margin` | 数 | 余白の倍率（既定 1.05） |

### `image.capture`

画像を撮る。state・views を渡すと、一時的にその見た目にして撮り、画面を元に戻す。

| 引数 | 型 | 説明 |
|---|---|---|
| `width` | 整数 | 幅（1 枚分。既定 1024） |
| `height` | 整数 | 高さ（1 枚分。既定 768） |
| `background` | 文字列 | 背景の色（#rrggbb）か transparent |
| `format` | 文字列 | png（既定）・jpeg |
| `quality` | 数 | jpeg の品質（0〜1。既定 0.9） |
| `state` | オブジェクト | 表示の状態（state.get と同じ形。渡した項目だけ変える） |
| `views` | 配列 | [{label, state}] を並べた 1 枚にする（最大 16） |
| `columns` | 整数 | views を並べる列の数 |
| `path` | 文字列 | このファイルに保存する（省略時は返事に入れる） |
| `overwrite` | true・false | 同じ名前のファイルを上書きしてよいか（既定 false） |

### `events.wait`

出来事（読み込み・選択・フレーム・テイクなど）を待つ。

| 引数 | 型 | 説明 |
|---|---|---|
| `after` | 整数 | この番号より後の出来事（省略時はいまから） |
| `timeout` | 数 | 待つ秒数の上限（既定 30、最大 300） |

### `session.restore`

外部からの操作を始める前の表示に戻す。［止める］のあいだは使えません。

どの操作にも付けられる引数: `expect_scene`（シーンの番号。いまのシーンと違えば実行しない）。

<!-- ここまで -->

## しくみ（開発）

- `ma_viewer/api/methods.py` … 操作の表（名前・引数・説明）。操作を足すときは、ここと実行する側に書き、`python tools/make_api_doc.py` でこのページを直します。
- `ma_viewer/api/server.py` … HTTP サーバー、`discovery.py` … 接続ファイル、`dispatcher.py` … 受付（画面のスレッドで順に実行。読み込みの完了待ち・ファイル・出来事）。
- `web_src/src/api.js` … 画面側の入り口。`apiState.js`（表示の状態）、`apiQueries.js`（シーンのことを答える）、`apiPanel.js`（操作中の表示）。
- `mcp/` … AI アプリとの橋渡し（MCP サーバー。Node.js）。変えたら `cd mcp && npm ci && node build.mjs && npm test` をして、`server/index.mjs` もコミットします。
- テスト: `tests/test_api.py`・`web_src/tests/api.test.mjs`・`mcp/tests/`・`tests/qt_api_test.py`（画面を通す）。
