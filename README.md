# CVerse（シーバース）

声優・キャラ・作品を 1 枚のネットワークで辿る閲覧サイト。CV（キャラクターボイス）＋ Universe。

ノードを押すたびに中心が移り、「声優 → キャラ → 同じ作品のキャラ → そのキャラの声優 → 別作品」と
声優と作品をまたいで派生し続けられる。どのノードが中心でも、声優と作品に 1 クリックで戻れる。

- サーバーなしの「事前生成＋静的配信」。閲覧時に外部 API は呼ばない
- グラフの中核（CSR・最短経路・近傍抽出・検索）は Rust の 1 クレートにまとめ、データ生成（ネイティブ）と
  ブラウザ（WASM / Web Worker）の両方で同じコードを使う
- 設計の考え方と計測結果: [docs/design.md](docs/design.md)
- デザインの約束（色・文字・形・動線）: [docs/design-system.md](docs/design-system.md)
- 収集データの形式: [docs/data-schema.md](docs/data-schema.md)

## 構成

```
crates/
  cverse-core/   グラフ中核。I/O なし（CSR 形式・双方向 BFS・ダイクストラ・近傍抽出・検索・正規化・Jaro-Winkler）
  cverse-cli/    検証・配信データ生成・経路探索・計測・名寄せ候補出しの CLI
  cverse-wasm/   cverse-core のブラウザ向けバインディング（wasm-bindgen）
web/             画面（TypeScript + React + Vite、描画は Sigma.js + graphology）
data/
  sample/        開発用サンプル（手書きの小さな表から scripts/gen_sample.py で生成）
  source/        実データ（AniList のアニメと、日本語版 Wikipedia の主要ゲーム 25 本。scripts/ のスクリプトで取得）
scripts/         データの取得・生成
docs/
```

## 動かす

必要なもの: Rust（stable、`wasm32-unknown-unknown` ターゲット）、[wasm-pack](https://rustwasm.github.io/wasm-pack/)、Node.js 22。

```sh
cd web
npm install
npm run wasm     # cverse-wasm を web/src/wasm/pkg にビルド
npm run data     # data/source（実データ）から配信データを web/public/data に生成
npm run dev      # http://localhost:5173
```

小さなサンプルで動かすときは `CVERSE_DATA=sample npm run data`。
実データを取り直す・広げるときは、リポジトリの直下で次のコマンドを順に実行する。

```sh
node scripts/fetch-anilist.mjs --works 800 --cast-pages 2 --va-pages 1 --va-min-favourites 1 \
  --seasons 2014-2026 --season-works 25 --genre-works 60 --tag-works 40 --decade-works 50 --refresh   # アニメ（AniList）
node scripts/fix-anilist-home-works.mjs                                             # 抜けた主役を足し、端役だけのキャラを本来の作品につなぐ（AniList）
node scripts/check-main-cast.mjs                                                    # 主役が抜けた作品が残っていないか確かめる（抜けがあれば終了コード 1）
node scripts/fetch-wikipedia-games.mjs                                              # 主要ゲーム（日本語版 Wikipedia）
node scripts/fetch-wikidata-images.mjs                                              # ゲームと Wikipedia 由来の声優の画像（Wikidata / Commons）
node scripts/fetch-anilist-game-images.mjs                                          # ゲームキャラの画像（AniList）
node scripts/fetch-bangumi-game-images.mjs                                          # 残りのゲームキャラの画像と、画像の無いゲーム作品のカバー（Bangumi）
node scripts/fetch-schaledb-images.mjs                                              # ブルーアーカイブの生徒アイコン（SchaleDB）
node scripts/enrich-wikidata.mjs                                                    # Wikidata / Wikipedia で読み・活動開始年などを補う
python3 scripts/guess_readings.py                                                   # まだ読みの無い作品に推定の読み（pip install pykakasi）
```

AniList は 1 分 30 回までで、別名でまとめた問い合わせも別名 1 つを 1 回と数えるらしい（まとめても速くならない）。
上の設定だと、fetch-anilist が 4〜5 時間、fix-anilist-home-works が 4 時間ほどかかる（2026 年 12 月の実測。応答は `scripts/.cache/` に残るので、止まっても続きから）。
`--works` は人気順に集めるアニメの本数（シーズン違いと劇場版は 1 本に数える）。人気順だけだと最近の作品や、昔の作品・子ども向け・ロボット・
特撮などが薄くなるので、`--seasons` の各季節の人気上位 `--season-works` 本、ジャンルごと（`--genre-works`）・タグごと（`--tag-works`。子ども向け・
アイドル・スーパーロボット・特撮・時代もの・料理・カードゲームなど）・1960〜2000 年代の年代ごと（`--decade-works`）の人気上位、
AniList では人気が低く出る国民的な長寿アニメ（ドラえもん・サザエさんなど、スクリプトの `PICKS`）も、同じように配役をまとめて取る。
`--va-pages` は集まった声優それぞれの出演作を人気順に何ページ（1 ページ 25 作品）足すか。声優は増やさず、その声優のキャラだけを足す。
お気に入りが `--va-min-favourites` 未満の声優（端役が中心）は省く。
`scripts/fix-anilist-home-works.mjs` は、登場がすべて端役（BACKGROUND）のキャラを AniList のキャラのページで照合し、
収集済みの声優が演じている本来の作品への登場を足す（例: エロマンガ先生のカメオにだけつながっていた五更瑠璃を俺の妹がこんなに可愛いわけがないへ）。
人気上位に入らない作品は声優の出演作から足すので、主役でも登場が抜けることがあるため。あわせて、声の無い登場と、
別の作品で主役・脇役のキャラがシリーズでつながらない作品に端役で出る登場（ゲスト出演）を外す（`--keep-cameos` で残す）。
その前に、全作品の配役 1 ページ目（主役が先）を取り、まだ収集していない主役（MAIN）と、お気に入りが `--supporting-favourites`
（既定 100）以上の脇役を足す（例: 魔都精兵のスレイブの羽前京香）。主役の声優をまだ収集していなければその声優も足す
（`--fixed-voice-actors` で声優を増やさない）。`scripts/check-main-cast.mjs` は同じ配役の一覧（キャッシュを使い回す）と収集データを
照らし、AniList で声の付いた主役が、収集データでその作品の主役として登場していなければ作品ごとに並べる。
お気に入りが `--min-favourites`（既定 1）未満のキャラは照合しない。1,300 人ほどで 50 分ほどかかる。
ゲームは `scripts/fetch-wikipedia-games.mjs` の `GAMES` に並べた作品の記事から、キャラと声優の対応を読む（新しく足すときは
`node scripts/fetch-wikipedia-games.mjs --check 記事名…` で、記事から何人読めるかを先に確かめる。データは書き換えない）。
足したゲームは `scripts/fetch-bangumi-game-images.mjs` の `GAMES` にも Bangumi の作品 ID を書く。
アニメのあとに実行すること（アニメ版の同じキャラにまとめ、声優も名前でアニメ側に寄せる）。
Wikipedia 由来の作品と声優には画像が無いので、`scripts/fetch-wikidata-images.mjs` が Wikidata のロゴ（P154）・画像（P18）から、
Commons で再利用できるライセンスのものだけを足す。対象は ID が `:wp-` で画像の無い行だけで、それ以外の行には触らない。
足した画像は、ゲームのスクリプトを実行し直しても同じ ID の行に引き継がれる。横長のロゴは切り抜かず、白い台紙に収めて表示する。
ゲームキャラの画像は `scripts/fetch-anilist-game-images.mjs` が、AniList に載っている関連作品（アンソロジーコミック・PV・
短編アニメなど）のキャラから、名前が一致する人物を探して付ける。名前の一部だけが合うときは声優も一致したときだけ使い、
「〔オルタ〕」「丹恒・飲月」などの別の姿には元の姿の画像を使わない。キャラの ID は変えない（公開済みの ID は URL と
お気に入りに使われるので、アニメ側に同じ人物がいてもまとめない）。ゲームの取り込みのあとに実行すること。
AniList で見つからなかったキャラは `scripts/fetch-bangumi-game-images.mjs` が Bangumi（bgm.tv）から同じ規則で探す。
Bangumi はゲームそのものを作品として登録していて、中国語名で載っているキャラも詳細の別名と声優で照合できる。
ブルーアーカイブの生徒は `scripts/fetch-schaledb-images.mjs` が [SchaleDB](https://github.com/nico0748/SchaleDB) の生徒アイコンに差し替える。
姓名（と声優）で照合し、「（水着）」などの別衣装のアイコンは使わない。SchaleDB にいない人物（先生・アロナ・NPC など）は AniList / Bangumi の画像のまま。
`scripts/enrich-wikidata.mjs` は AniList の ID（作品 P8729、声優 P11227）で Wikidata の項目に照合し、かな表記（P1814）・活動開始（P2031）・所属・
日本語の別名・日本語版 Wikipedia の記事名を足す。名前では照合しないので、別人に付くことはない。読みの無い作品のうち人気上位（`--lead-limit`、既定 200）と、
かな表記の無い声優（`--va-lead-limit`、既定 200）は、日本語版 Wikipedia の冒頭「『鬼滅の刃』（きめつのやいば）」から読みを取る。
Wikimedia の API は共有の回線だと回数制限に当たりやすいので、検索は Special:Search、項目は Special:EntityData から取り、応答は `scripts/.cache/` に置く。
最後に `scripts/guess_readings.py` が、まだ読みの無い作品に辞書で推定した読みを付ける（ひらがな検索の補助。固有名詞は外れることがある）。
`--refresh` を付けないと、前回の応答（`scripts/.cache/`）を使い回す。途中で止まった取得の続きには付けずに実行する。
画像を載せる範囲はビルド時に選べる（`cargo run --release -p cverse-cli -- build data/source --out web/public/data --images licensed`。
`all` が既定、`licensed` は再利用できるライセンス（パブリックドメイン、CC0、クレジット付きの CC BY / CC BY-SA）の画像だけ、`none` は画像なし）。

| コマンド | 内容 |
|---|---|
| `cargo test --workspace` | Rust のテスト |
| `npm test`（web/） | レイアウト・URL・Rust との取り決め・配色のコントラストのテスト |
| `npm run build`（web/） | 型チェックして `web/dist` に静的ビルド |
| `cargo run -p cverse-cli -- validate data/source` | 収集データの検証（ID 重複・参照切れ・必須欠落） |
| `cargo run --release -p cverse-cli -- path web/public/data <id> <id> --mode weighted` | 最短経路を表示 |
| `cargo run --release -p cverse-cli -- bench web/public/data` | 片方向 BFS と双方向 BFS の比較計測 |
| `cargo run -p cverse-cli -- candidates data/source` | 名寄せの候補（自動統合 / 確認待ち）を JSON で出力 |

デプロイは `web/dist` を静的ホスティング（Cloudflare Pages など）に置くだけでよい（手順と設定は [docs/deploy.md](docs/deploy.md)）。X などで共有したときに
OGP の画像が出るよう、ビルド時に公開先の URL を `VITE_SITE_URL`（例: `https://cverse.pages.dev`）で渡す。

## 実装済みの機能

| ID | 機能 | 状態 |
|---|---|---|
| F-01 | グラフ表示（ズーム・パン・ドラッグ） | ✓ |
| F-02 | 中心切替（位置を引き継いでアニメーション） | ✓ |
| F-03 | 声優を上・作品を下に固定 | ✓ |
| F-04 | 種類別の色と形、凡例 | ✓ |
| F-05 | パンくず、URL 連動、ブラウザの「戻る」 | ✓ |
| F-06 | 表示段数スライダー（1〜3） | ✓ |
| F-07 | 詳細パネル（出演一覧・外部リンク・出典・取得日） | ✓ |
| F-08 | 検索（ひらがな・カタカナ・読み・部分一致） | ✓ |
| F-09 | 絞り込み（媒体・形態・年代・主役のみ） | ✓ |
| F-10 | 最短経路（最短 / 主役のみ / 主役を優先）と「共演で何ステップ」 | ✓ |
| F-11 | お気に入り（ブラウザ内に保存） | ✓ |
| F-12 | 誤り報告 | GitHub Issue のみ（Google フォームは未設定） |
| F-13 | 経路・表示の URL 共有 | ✓ |
| — | つながりタイムアタック（今日の 1 問・難易度別のランダム出題、タイム・手数・最短との比較、X で共有） | ✓ |

つながりタイムアタック（`?ta=1`）は、出題された声優かキャラから、相関図のノードを押して隣へ渡り、ゴールの声優か
キャラに着くまでのタイムを競う 1 問完結のモード。出題は人気上位の声優・キャラから、最短経路の段数が難易度の範囲
（やさしい 3〜4・ふつう 5〜6・むずかしい 7〜9）に入る組を選ぶ。今日の 1 問は日本時間の日付を種にするので、同じ
データなら誰が開いても同じ問題になる。結果の URL（`?ta=<始点>~<終点>`）を開くと同じ問題に挑戦できる。共有する
文には経路の名前を出さず、種類の並び（🟠声優・🟦キャラ・🟩作品）だけを載せる。自己ベストはブラウザ内に保存する。

まだ無いもの: AniList / Wikipedia からの収集を行う Rust CLI と作業用 SQLite、名寄せの確認画面、週次更新の
GitHub Actions、Cloudflare Pages へのデプロイ設定。

## データとライセンス

- アニメの配役は [AniList](https://anilist.co)、ゲームなどは [Wikipedia 日本語版](https://ja.wikipedia.org)（CC BY-SA 4.0）を出典とする
- 各ノードに取得元と取得日を持たせ、詳細パネルに表示する
- キャラ・声優・作品の画像は、データに `image` があれば表示する。画像はこのサイトに保存せず、出典元の URL を直接参照し、
  出典とクレジットを詳細パネルに出す。著作権は各権利者にある。画像が無いノードは頭文字のアイコンになる
- 画像を載せたくない場合や、再利用できるライセンスのものだけにしたい場合は、ビルド時の `--images none` / `--images licensed` で切り替える。
  `licensed` で残るのは、パブリックドメイン・CC0 と、作者名か掲載元ページのある CC BY / CC BY-SA だけ（非営利限定や改変禁止は含めない）
- `data/sample/images/` は自動生成した仮の絵（CC0）。実在の人物・作品の画像ではない
- `data/sample/` は動作確認用の手書きデータで、お気に入り数・人気は仮の値
- `data/source/` は実データ（声優 2,586 人、キャラ 34,588 人、アニメ 4,218 作品とゲーム 25 本。シーズン違いと劇場版は 1 作品にまとめてある）。
  アニメは AniList、ゲームは日本語版 Wikipedia（CC BY-SA 4.0）から取った。Wikipedia 由来のゲームのキャラは 2,541 人中 1,920 人に画像がある（AniList 936 人、Bangumi 844 人、SchaleDB 140 人。残りは画像なし）。
  作品の読み・声優の読み・活動開始年は Wikidata（CC0）と日本語版 Wikipedia の冒頭の文でも補っている（作品 1,950 件、声優 1,765 人を AniList の ID で Wikidata に照合）。
  それでも読みの無い作品 1,262 件は辞書（pykakasi）で推定した読みで、`readingGuessed: true` が付いている。アニメの画像は AniList、ゲームキャラの画像は AniList・Bangumi・SchaleDB（ブルーアーカイブの生徒アイコン）の URL を
  直接参照していて、再利用のライセンスは無い（`license: null`）。`--images licensed` でビルドすると、これらの画像は載らない
- 読み（ひらがな）は AniList に無いので、ローマ字表記から機械的に起こしている。「しんいち」が「しにち」になるなど
  一部は正しくない（検索は名前そのものでも当たる）
