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
| `inspect_node` | 位置・値・ロック・キー・スキンのウェイト（左右の比較も）などと、何が動かしているか（コンストレイント・IK・計算ノードをたどる） |
| `measure` | 動きを測る（位置・距離・角度・速さ・値・メッシュのいちばん低い点）。条件に合うフレームの区間を探す |
| `mark` | 画面に点・線・軌跡・文字・頂点の色を付け、クリックでその場所へ移る一覧を出す |
| `look` | 好きな向き・フレーム・表示の設定の画像を見る（いくつか並べられる）。利用者の画面は変わらない |
| `set_state` | 利用者の画面を変える（フレーム・視点・表示・選択・ポーズなど） |
| `make_take` | 動きを直した案を、新しいテイクとして作る（足を止める・同じ値にする・なめらかにする・値を足すなど） |
| `export_file` | 画像・シーン（.msv）・テイク（.msva）を、書き出し用のフォルダに保存する（同じ名前があれば番号を付ける。上書きしない） |

頼み方の例:

- 「いま開いているシーンを、正面・横・上から見て説明して」
- 「右手首を動かしているのは何？　たどって教えて」
- 「左足が滑っているフレームを探して、印を付けて」
- 「ウェイトが左右で違う頂点を見せて」
- 「左足の滑りを止めた案を作って、元と並べて見せて」
- 「上半身の動きを少しなめらかにした案と、大きくした案を作って」
- 「1・12・24 フレームのポーズを並べた画像を書き出して」

直した結果は、いつも新しいテイクになります。テイクの一覧で元と切り替えて見比べ、よければ .msva や .msv に書き出します。元のシーンファイル（.ma・.msv）と元のテイクは書き換えません。プログラムを送り込んで実行させる操作はありません。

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
| `no_scene`・`loading`・`no_animation`・`no_skin` | シーンを開いていない・読み込み中・アニメーションがない・スキンがない |
| `not_keyable` | リグの接続・IK・コンストレイントで動いているので、キーを打っても動かない（動かしている元のコントローラーを直す） |
| `not_maya` | Maya の中で開いたビューアだけの操作 |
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

### 動きを測る・印を付ける

```python
r = v.rig.sample(
    measures=[{"id": "height", "type": "position", "of": "L_ankle_jnt", "axis": "y"},      # 高さ
              {"id": "slide", "type": "speed", "of": "L_ankle_jnt", "axis": "xz"}],        # 地面の上での速さ（長さ / 秒）
    where=[{"measure": "height", "below": 9}, {"measure": "slide", "above": 5}], min_frames=2)
v.marks.set(title="足滑り", items=[{"type": "path", "at": "L_ankle_jnt", "label": "左足首"}] + [
    {"type": "point", "at": "L_ankle_jnt", "frame": x["slide"]["max_frame"], "label": "滑り %d〜%d" % (x["start"], x["end"])}
    for x in r["intervals"]])
```

| 測るもの（`type`） | 引数 | 値 |
|---|---|---|
| `position` | `of`・`relative_to`・`axis` | 位置。`relative_to` のノードがあれば、そこから見た位置 |
| `speed` | `of`・`relative_to`・`axis` | 前のフレームからの動きの速さ（長さ / 秒） |
| `distance` | `of`・`to`・`axis` | 2 点の距離 |
| `angle` | `of`・`from`・`to` | `of` を頂点にした角度（度） |
| `channel` | `of`・`attr` | ノードの値（`tx`〜`sz` か、キーのある属性） |
| `lowest` | `of`（メッシュ） | いちばん低い頂点の高さ（変形したあと） |

場所（`of`・`to`・`at` など）は、ノードの名前・`[x, y, z]`・`{"node": メッシュ, "vertex": 番号}` のどれかです。`axis` は `x`・`y`・`z` の組み合わせ（`"xz"` など）で、省略すると 3 軸です。
値は、画面と同じ評価で求めます（リグ・いまのテイク・ポーズ確認で動かした分・スキンの変形を含みます）。測っても画面は変わりません。
着地した瞬間は、そのフレームの速さに空中での動きが入ります。足滑りを探すときは `min_frames` を 2 以上にしてください。

| 印（`type`） | 引数 |
|---|---|
| `point`・`text` | `at`（ノード・頂点なら、動きについていく）。`point` は `size` も |
| `line` | `from`・`to` |
| `path` | `at`・`frames`（付けたときの動きの軌跡。あとで動きを変えても、軌跡は変わらない） |
| `vertices` | `mesh`・`vertices`・`values`（0〜1。青 → 黄 → 赤）・`size` |

どの印にも `label`・`note`・`color`（`#rrggbb`）・`frame`（一覧をクリックしたときに移るフレーム）を付けられます。印は `image.capture` の画像にも写り、ファイルには保存しません。

### 直した案をテイクとして作る

```python
r = v.takes.create(name="左足を止める", edits=[
    {"op": "pin", "node": "L_foot_ctrl", "of": "L_ankle_jnt", "range": [17, 32], "axis": "xz"},      # 足首が止まるように、コントローラーを動かす
    {"op": "smooth", "node": "body_ctrl", "attrs": ["r"], "width": 4}])
print(r["pinned"][0]["drift_before"], r["pinned"][0]["drift_after"])          # 範囲の中の、いちばん大きなずれ（直す前と後）
v.rig.sample(measures=[{"type": "speed", "of": "L_ankle_jnt", "axis": "xz"}], take=r["index"])       # 画面を変えずに、案を測る
v.state.set(takes={"active": r["index"]})                                    # 切り替えて見る（-1 で元に戻る）
v.takes.export(path=r"C:/work/fix.msva", takes=[r["index"]])
```

`edits` は上から順に行います。`base` で、元にするテイクを選べます（`-1` はシーンのアニメーション。省略するといまのテイク）。1 つでも誤りがあれば、何も作りません。

| 直し方（`op`） | 引数 | すること |
|---|---|---|
| `pin` | `node`・`range`・`axis`・`at`・`of`・`blend` | 範囲のあいだ、画面での位置を固定する。移動のキーを 1 フレームごとに打つ。`of` があれば、`node` を動かしてその場所を止める |
| `hold` | `node`・`attrs`・`range`・`value`・`blend` | 範囲のあいだ、同じ値にする（`value` を省くと、範囲の始めの値） |
| `offset` | `node`・`attrs`・`value`・`range`・`blend` | 値を足す |
| `scale` | `node`・`attrs`・`value`・`pivot`・`range`・`blend` | `pivot`（省略すると平均）を中心に、倍率を掛ける |
| `smooth` | `node`・`attrs`・`range`・`width`・`strength` | 前後 `width` フレームでならして、細かい揺れを取る（両端の値は変えない） |
| `shift` | `node`・`attrs`・`range`・`frames` | キーをずらす |
| `set` | `node`・`attr`・`keys` か `value`・`range`・`tangent` | キーを置く。`range` があれば、範囲の中の前のキーを消してから置く |
| `delete` | `node`・`attrs`・`range` | 範囲のキーを消す |

- `node` の代わりに `nodes` で、いくつかのノードを同じように直せます（`set`・`pin` は 1 つだけ）。`attrs` を省くと、キーのある属性すべてです（`offset` では省けません）。
- `blend` は、範囲の前後で元の動きになめらかにつなぐフレームの数です。`pin`・`hold` では 3（直すずれが大きいときに短いと、つなぎ目が急な動きになります。`speed` を測って長くしてください）、`offset`・`scale` では 0（範囲の中のキーだけを動かす）が既定です。
- アニメーションレイヤーなどを通して動いている移動・回転・スケールは、1 フレームごとのキーに直してから変えます（返事の `notes` に出ます）。
- 1 つのテイクで直せるのは、名前空間 1 つ（キャラクター 1 体）のノードです。ポーズ確認で動かした分は、テイクに入りません。

### Maya のスクリプトから使う

Maya の中で開いたビューアは、`mv.api()` で同じように操作できます。通信をしないので、［外部からの操作を許可］はオフのままで使えます。

```python
import ma_viewer.maya_launcher as mv
mv.show(None)
v = mv.api()
v.scene.open_maya()                                  # Maya で開いているシーンを読み込む（終わるまで待つ）
v.image.capture(path=r"C:/work/front.png", state={"camera": {"mode": "fit", "direction": "front"}})
```

失敗すると `ma_viewer.api.methods.ApiError` になります（`kind`・`message`・`data`）。Maya のメインスレッドで使ってください。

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

### `scene.open_maya`

Maya で開いているシーンを読み込む（Maya の中のビューアだけ）。［止める］のあいだは使えません。

| 引数 | 型 | 説明 |
|---|---|---|
| `selection` | true・false | Maya で選択しているノード以下だけ（既定 false） |
| `wait` | 文字列 | どこまで待つか: animation（既定。アニメーションまで）・scene（形まで）・none（待たない） |
| `timeout` | 数 | 待つ秒数の上限（既定 600） |

### `scene.export`

いまのシーンをパッケージ（.msv）に書き出す（テイクの一覧も入る）。［止める］のあいだは使えません。

| 引数 | 型 | 説明 |
|---|---|---|
| `path`（必須） | 文字列 | 書き出し先（.msv） |
| `textures` | 文字列 | テクスチャ: albedo・all・none（省略時は、ビューアの書き出しの設定） |
| `max_size` | 整数 | テクスチャの長い辺の上限（省略時は、ビューアの書き出しの設定） |
| `quality` | 整数 | テクスチャの品質 1〜100（省略時は、ビューアの書き出しの設定） |
| `view` | true・false | いまの表示の状態も入れる（省略時は、ビューアの書き出しの設定） |
| `overwrite` | true・false | 同じ名前のファイルを上書きしてよいか（既定 false） |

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

### `rig.sample`

動きを測る: フレームごとの位置・距離・角度・速さなどと、条件に合う区間（画面は変えない）。

| 引数 | 型 | 説明 |
|---|---|---|
| `measures`（必須） | 配列 | 測るもの [{id, type, …}]。type は position・distance・angle・speed・channel・lowest |
| `frames` | オブジェクト・配列 | {start, end, step} か、フレームの配列（省略時は再生範囲） |
| `where` | 配列 | 条件 [{measure: id, above, below}]。すべてに合うフレームの区間を intervals に返す |
| `min_frames` | 整数 | 区間として数える、続いたフレームの数（既定 1） |
| `gap` | 整数 | この数までの途切れはつなげて 1 つの区間にする（既定 0） |
| `values` | true・false | フレームごとの値も返す（既定 true。false なら、まとめと区間だけ） |
| `take` | 整数 | このテイクで調べる（番号。-1 はシーンのアニメーション。省略時はいまのテイク。画面は変えない） |

### `anim.keys`

ノードを動かすキー（フレーム・値・接線の種類）。

| 引数 | 型 | 説明 |
|---|---|---|
| `nodes`（必須） | 配列・文字列 | ノード（パスか、1 つに決まる名前）の一覧（最大 100） |
| `attrs` | 配列 | 属性（tx・ry など。t・r・s なら 3 成分） |
| `range` | 配列 | この範囲のキーだけ [開始, 終了] |
| `take` | 整数 | このテイクで調べる（番号。-1 はシーンのアニメーション。省略時はいまのテイク。画面は変えない） |

### `skin.weights`

スキンのウェイト。何も付けなければインフルエンスごとのまとめ。

| 引数 | 型 | 説明 |
|---|---|---|
| `mesh`（必須） | 文字列 | メッシュ（メッシュか transform の名前） |
| `vertices` | 配列 | この頂点のウェイトを返す（番号の配列、最大 1000） |
| `joint` | 文字列 | このジョイントのウェイトが付いた頂点を、大きい順に返す |
| `mirror` | true・false | 左右（バインド時の X の正負）で対になる頂点を比べ、差の大きい順に返す |
| `tolerance` | 数 | mirror で、差があるとみなす大きさ（既定 0.01） |
| `limit` | 整数 | 返す数（既定 50、最大 1000） |

### `marks.set`

画面に印を付け、クリックでその場所へ移る一覧を出す（前の印は消える。印はファイルに保存しない）。［止める］のあいだは使えません。

| 引数 | 型 | 説明 |
|---|---|---|
| `items`（必須） | 配列 | 印 [{type, label, note, color, frame, …}]。type は point・text・line・path・vertices |
| `title` | 文字列 | 一覧の見出し |
| `add` | true・false | 前の印を残して足す |

### `marks.clear`

印を消す。［止める］のあいだは使えません。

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

### `takes.list`

テイクの一覧（番号・名前・範囲・当てる先）。

### `takes.add`

ファイルのテイクを一覧に足す（.msva。.ma・.msv・.json なら、そのアニメーションを取り出す）。［止める］のあいだは使えません。

| 引数 | 型 | 説明 |
|---|---|---|
| `path`（必須） | 文字列 | ファイルのパス |
| `timeout` | 数 | 待つ秒数の上限（既定 600） |

### `takes.create`

キーを直した案を、新しいテイクとして作る。元のシーンとテイクは変えない。誤りがあれば何も作らない。［止める］のあいだは使えません。

| 引数 | 型 | 説明 |
|---|---|---|
| `edits`（必須） | 配列 | 直し方 [{op, node, …}] を順に行う。op は set・offset・scale・hold・smooth・shift・delete・pin |
| `base` | 整数 | 元にするテイクの番号（-1 はシーンのアニメーション。省略時はいまのテイク） |
| `name` | 文字列 | テイクの名前（省略時は「元の名前 案」） |
| `range` | 配列 | 再生範囲 [開始, 終了]（省略時は元と同じ） |
| `show` | true・false | 作ったテイクに切り替えて見せる（既定 false） |
| `replace` | 整数 | takes.create で前に作ったテイク（番号）を、新しい案に置き換える |

### `takes.remove`

テイクを一覧から消す（ファイルは消さない）。［止める］のあいだは使えません。

| 引数 | 型 | 説明 |
|---|---|---|
| `takes`（必須） | 配列・整数 | テイクの番号 |

### `takes.export`

テイクを .msva に書き出す。［止める］のあいだは使えません。

| 引数 | 型 | 説明 |
|---|---|---|
| `path`（必須） | 文字列 | 書き出し先（.msva） |
| `takes` | 配列・整数 | テイクの番号（-1 はシーンのアニメーション。省略時は一覧のすべて） |
| `overwrite` | true・false | 同じ名前のファイルを上書きしてよいか（既定 false） |

### `history.undo`

元に戻す（利用者の Ctrl+Z と同じ。ポーズ確認など）。［止める］のあいだは使えません。

### `history.redo`

やり直す。［止める］のあいだは使えません。

### `session.restore`

外部からの操作を始める前の表示に戻す。［止める］のあいだは使えません。

どの操作にも付けられる引数: `expect_scene`（シーンの番号。いまのシーンと違えば実行しない）。

<!-- ここまで -->

## しくみ（開発）

- `ma_viewer/api/methods.py` … 操作の表（名前・引数・説明）。操作を足すときは、ここと実行する側に書き、`python tools/make_api_doc.py` でこのページを直します。
- `ma_viewer/api/server.py` … HTTP サーバー、`discovery.py` … 接続ファイル、`dispatcher.py` … 受付（画面のスレッドで順に実行。読み込みの完了待ち・ファイル・出来事）。
- `web_src/src/api.js` … 画面側の入り口。`apiState.js`（表示の状態）、`apiQueries.js`（シーンのことを答える）、`apiMeasure.js`（動き・キー・ウェイトを測る）、`marks.js`（画面の印）、`apiPanel.js`（操作中の表示）。
- `mcp/` … AI アプリとの橋渡し（MCP サーバー。Node.js）。変えたら `cd mcp && npm ci && node build.mjs && npm test` をして、`server/index.mjs` もコミットします。
- テスト: `tests/test_api.py`・`web_src/tests/api.test.mjs`・`mcp/tests/`・`tests/qt_api_test.py`（画面を通す）。
