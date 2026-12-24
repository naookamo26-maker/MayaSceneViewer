# -*- coding: utf-8 -*-
"""外部からビューアを操作する API（docs/api.md）。

methods.py    操作の表と、引数の検査（Qt を使わない）
discovery.py  接続ファイル（ポート・合言葉）の置き場所と読み書き（Qt を使わない）
server.py     127.0.0.1 だけで待つ HTTP サーバー（Qt を使わない）
dispatcher.py 受付。操作を 1 つずつ順に画面のスレッドで実行し、読み込み・JS の返事を待って答える
"""
from .methods import API_VERSION, ApiError  # noqa: F401
