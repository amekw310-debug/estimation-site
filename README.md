# K.seq 建築構造積算（躯体専門）Webサイト

個人で建築構造積算業務（躯体工事の数量拾い出し）を受託するための
Webサイトです。フレームワークは使わず、素のHTML / CSS / JavaScript で
作っています。文章や画像を後から差し替えやすい構造にしています。

---

## ファイル構成

```
new-company-site/
├── index.html        … HOME（トップページ）
├── services.html     … 事業内容
├── flow.html         … ご依頼の流れ
├── contact.html      … お問い合わせ（フォームの見た目のみ）
├── css/
│   └── style.css     … サイト全体のデザイン（色・文字・余白をここで管理）
├── js/
│   └── main.js       … スマホ用ハンバーガーメニューの開閉
├── assets/
│   └── img/          … 画像置き場（使い方は img/README.md 参照）
└── README.md         … このファイル
```

---

## 表示・確認方法

特別なソフトは不要です。次のどちらかで確認できます。

1. **かんたんな方法**
   `index.html` をダブルクリックして、ブラウザで開く。

2. **おすすめの方法（ローカルサーバー）**
   フォルダ内で以下を実行し、表示されたURL（例 `http://localhost:8000`）を
   ブラウザで開きます。ページ間のリンクも正しく動きます。

   Python がある場合：
   ```bash
   python -m http.server 8000
   ```

---

## よくある編集ポイント

- **サイト名を変える**：各HTMLの `K.seq`（ロゴ・フッター・著作権表示
  `© 2026 K.seq`）を書き換え。
- **色・フォントを変える**：`css/style.css` の先頭 `:root { ... }` を編集。
  ここを変えるだけでサイト全体の見た目が変わります。
- **文章を変える**：各HTMLの本文テキストを直接書き換え。
- **画像を入れる**：`assets/img/` に画像を置き、`<img>` で読み込み。

---

## 反映済みの内容

- 屋号「K.seq」、躯体専門（土・コンクリート・型枠・鉄筋）の事業内容
- 対応内容（①〜⑧）／こんな方におすすめ／ご依頼の流れ
- 仮設・鉄骨・仕上・設備は対応不可の明記、インボイス未登録の明記

## 現時点で未対応・準備中の箇所

以下はまだ未確定・未実装のため、後から差し替え・追加してください。

- お問い合わせフォームの**送信機能**（現状は見た目のみ）
- 個人情報の取り扱い（プライバシーポリシー）の記載
- 連絡先（電話・メールなど）や料金の目安
- 画像・写真

---

## 今後ページを追加したいとき

`services.html` などをコピーして中身を書き換えると、同じヘッダー／
フッターで新しいページを作れます。作ったらヘッダーとフッターの
ナビゲーションにリンクを追加してください。
（例：プロフィール / 実績紹介 / よくある質問 など）

---

## 積算コラム（ブログ）の仕組み

Markdown の原稿を追加して Python のビルドスクリプトを実行するだけで、
記事ページ・一覧・トップの新着・サイトマップが自動生成されます。
外部ライブラリは不要（Python 3 標準ライブラリのみ）です。

```
content/columns/スラッグ.md      … 記事原稿（YAMLフロントマター＋Markdown）
templates/column-*.html          … 記事ページ・一覧ページのひな形
scripts/build_columns.py         … ビルド（記事HTML・一覧・新着・sitemap.xml を生成）
scripts/validate_site.py         … 検証（リンク切れ・SEO必須項目・URL重複）
css/column.css / js/column.js    … コラム専用のスタイル・カテゴリー絞り込み
column/                          … 生成されたコラムページ（自動生成）
assets/img/column/               … コラム用画像（default.png は共通サムネイル）
sitemap.xml                      … 公開ページと公開記事のサイトマップ（自動生成）
```

### 記事を追加する最短手順

```bash
# 1) テンプレートをコピーして原稿を書く
cp content/columns/_TEMPLATE.md.txt content/columns/your-slug.md
#    （status を published にし、date を設定、本文を記入）

# 2) ビルド（記事・一覧・新着・sitemap を自動生成）
python3 scripts/build_columns.py

# 3) 検証（任意）
python3 scripts/validate_site.py

# 4) 作業ブランチへコミット＆プッシュ（main へ直接 push しない）
git add . && git commit -m "コラム追加：タイトル" && git push
```

詳しい運用手順は **`COLUMN_GUIDE.md`**、記事計画は **`COLUMN_PLAN.md`**、
作業ルールは **`CLAUDE.md`** を参照してください。
