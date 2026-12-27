# CLAUDE.md — K.seq 公式サイト作業ルール

このファイルは、Claude Code（および開発者）が本リポジトリで作業するときに守るルールをまとめたものです。
特に「積算コラム」の記事追加・更新を、既存の仕組みに沿って安全に行うための指針です。

## このサイトについて

- 静的サイト（プレーンな HTML / CSS / JavaScript）。フレームワークは使用しません。
- 公開：GitHub Pages（プロジェクトサイト）。URL は `https://amekw310-debug.github.io/estimation-site/`。
  パスに `/estimation-site/` が含まれるため、**ルート直下前提の絶対パス（`/css/...`）は使わない**。
  既存ページは相対パス、コラム生成物も相対パス、canonical / OGP は絶対URLを使用します。
- 事業内容の事実基準は既存の公開ページ。RC造の躯体積算（土・コンクリート・型枠・鉄筋・杭）、
  内訳書への数量入力、一部工種・スポット対応。**木造・PC造・仕上積算・外構積算は対応不可**。
  設備積算・値入れ・公共工事・無料見積・全国対応・即日対応などは**勝手に追記しない**。
  料金・実績・経験年数は既存記載を優先し、創作しない。

## 絶対に守ること（既存サイトの保護）

- 既存ページのデザイン・配色・フォント・ロゴ・世界観を維持する。
- 既存ページの文章・画像を無断で変更しない。
- 既存のお問い合わせ機能・ナビゲーション・スマホメニューを壊さない。
- 既存のURLを変更しない。
- React / Next.js 等への移行はしない。不要な外部ライブラリ・有料サービスを足さない。
- APIキー・個人情報を公開リポジトリにコミットしない。
- 作業前に `git status`・ブランチ・未コミット変更を確認する。ユーザーの変更を上書き・削除しない。
- **作業用ブランチで作業し、確認前に main へ直接 push しない。**

## 積算コラムの仕組み（概要）

- 原稿：`content/columns/スラッグ.md`（YAMLフロントマター付き Markdown）。
- ビルド：`python3 scripts/build_columns.py`（Python標準ライブラリのみ・冪等）。
  - 生成物：`column/index.html`、`column/スラッグ/index.html`、`index.html` の新着（マーカー間）、`sitemap.xml`。
- 検証：`python3 scripts/validate_site.py`（リンク切れ・SEO必須項目・URL重複）。
- テンプレート：`templates/column-list.html`・`templates/column-article.html`。
- スタイル：`css/column.css`、絞り込み：`js/column.js`。
- 運用手順の詳細は `COLUMN_GUIDE.md`。

## 記事を追加・更新するときのルール

1. 原稿は `content/columns/` に `スラッグ.md` で作成（テンプレート `_TEMPLATE.md.txt` をコピー）。
   `.md.txt` などの拡張子はビルド対象外（テンプレートとして無視される）。
2. `category` は次の5つのいずれかと**完全一致**：
   `積算代行・外注` / `積算の基礎知識` / `躯体積算・数量拾い` / `費用・依頼方法` / `業務効率化`
3. `status` は `draft` か `published`。draft と未来日の記事は一切出力しない。
4. `slug` と `id` は全記事で一意。`slug` は英小文字・数字・ハイフンのみ。
5. **事実の捏造禁止**：著者・公開日・更新日・実績・料金・納期などを創作しない。
   JSON-LD の著者は事業者名（K.seq）、日付はフロントマターの実値のみ。
6. SEO：`title` は「記事タイトル｜K.seq」。canonical / OGP は公開URL（`/estimation-site/` を含む絶対URL）。
   キーワードの不自然な詰め込み・隠しテキスト・競合文章の転載・meta keywords 依存は禁止。
7. 記事本文のサイト内リンクは相対パス（記事ページからは `../../services.html` など）。
8. 画像は `assets/img/column/` に置き、他サイトからの無断転載はしない。
9. 原稿を変更したら**必ず** `python3 scripts/build_columns.py` を実行し、生成物も一緒にコミットする
   （CI の `--check` で原稿と生成物の不一致を検出するため）。
10. トップページへの自動反映は `<!-- COLUMN:START -->`〜`<!-- COLUMN:END -->` のマーカー間のみ。
    マーカー外の既存HTMLは触らない。

## してはいけない自動化

- GitHub Actions からの自動コミット・main への自動 push は行わない（`validate.yml` は検証のみ）。
- GitHub Pages の公開設定を勝手に変更しない。変更が必要な場合は理由と手順を報告し、承認を得る。

## SEO・構造化データの共通ルール

全ページに次を必ず設定する（既存ページ・新規追加ページとも）。

1. **canonical**：絶対URL（`https://amekw310-debug.github.io/estimation-site/<path>`）を `<link rel="canonical">` で設定。
2. **JSON-LD @graph**：全ページで共通の `Organization` と `WebSite` を同じ `@id` で宣言する。
   - Organization @id: `https://amekw310-debug.github.io/estimation-site/#organization`
   - WebSite @id: `https://amekw310-debug.github.io/estimation-site/#website`
   - サービスやブログ記事の `publisher`・`author`・`isPartOf` は上記 `@id` を参照する（`{"@id": "..."}`）。
3. **sitemap.xml** は `python3 scripts/build_columns.py` 実行時に自動生成。固定ページの `<lastmod>` は git 最終コミット日付から自動算出。
4. **コラム記事の JSON-LD** は `scripts/build_columns.py` の `build_sitemap`／記事生成ロジックが自動設定：
   - `@graph`: `Organization`, `WebSite`, `BlogPosting`, `BreadcrumbList`
   - BlogPosting は `author` / `publisher` を Organization の `@id` で参照
5. **コラム一覧ページ (`column/index.html`)** は `templates/column-list.html` 内に `Organization`, `WebSite`, `CollectionPage`, `BreadcrumbList` を固定で宣言。
6. **Service**（services.html のみ）は `#service` @id、`provider` は Organization の @id を参照。
7. **FAQPage**（faq.html のみ）は `#faqpage` @id、質問文と回答文は**ページ本文の `<details>/<summary>` の内容と 1 対 1 で一致**させる（不一致はガイドライン違反）。
8. **架空の著者・所在地・実績・資格・料金・納期を JSON-LD に書かない**。
9. **Google Search Console の所有権確認 meta タグ**は、**ユーザーから取得コードを受領してから** index.html に追加する。架空のコードを事前に埋め込まない。
   - 現在 index.html の `<head>` 内に `<meta name="google-site-verification" content="cxrt8ZTQfKS_G5BdkI6gq_Kx9zRy_nCuqVZ8YWrANeE" />` を配置済み。
   - **このタグは絶対に削除しない**。削除すると GSC で所有権確認が無効になり、インデックス状況・検索パフォーマンス・サイトマップ送信が機能しなくなる。
   - index.html の自動生成・テンプレート更新時も必ずこのタグを保持する（index.html は手動管理ファイル）。
10. **noindex を記事ページに付けない**（draft は `status: "draft"` で生成物自体を出さない運用）。
11. **リンクの説明文（アンカーテキスト）**：
    - 外部リンクを記事本文・参考資料セクションに書くとき、**アンカーテキストに URL をそのまま使わない**（PageSpeed Insights の「リンクにわかりやすいテキストが設定されていません」指摘の原因）。
    - 「ラベル：[URL](URL)」のように書かず、**「[ラベル](URL)」の形**で、リンク先の内容が分かるテキスト（公式資料名・ページ名など）をアンカーテキストに入れる。
    - 例：
      - ✗ 国土交通省「公共建築数量積算基準」：[https://www.mlit.go.jp/.../001178206.pdf](https://www.mlit.go.jp/.../001178206.pdf)
      - ✓ [国土交通省「公共建築数量積算基準（令和5年改定）」](https://www.mlit.go.jp/.../001178206.pdf)
    - 資料の正式名称・改定年を確認できない URL は、**推測でラベルを付けず、そもそも参考資料に掲載しない**。

## robots.txt について（GitHub Pages プロジェクトサイトの制約）

本サイトは GitHub Pages プロジェクトサイト（`amekw310-debug.github.io/estimation-site/`）のため、有効な `robots.txt` は**ホスト直下** (`amekw310-debug.github.io/robots.txt`) に配置する必要がある。これは別リポジトリ（`amekw310-debug/amekw310-debug.github.io`）が必要。

**本リポジトリ内に `robots.txt` を作成してもクローラーは参照しない**ため、作成しない。サイトマップは Google Search Console から直接 URL 送信する運用でカバーする。

## 記事計画

半年分（24本）のテーマ計画は `COLUMN_PLAN.md` を参照。実際の原稿は都度提供される。
