#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
K.seq 積算コラム ビルドスクリプト
=================================================================
content/columns/*.md （YAMLフロントマター付き Markdown）から、
コラムの記事ページ・一覧ページ・トップページ新着・sitemap.xml を生成します。

■ 特徴
  - 追加の外部ライブラリ不要（Python 3 標準ライブラリのみ）
  - 同じ原稿で何度ビルドしても差分が出ない（冪等）
  - draft・公開日が未来の記事は出力に含めない
  - 必須項目の不足・ID/スラッグ重複・不正な日付・画像不在をエラー検出
  - GitHub Pages のプロジェクトサイト（/estimation-site/）で壊れないパス

■ 使い方
  python3 scripts/build_columns.py          … ビルド
  python3 scripts/build_columns.py --check  … ビルド後、生成物に差分があれば失敗（CI用）

詳しい運用は COLUMN_GUIDE.md を参照してください。
"""

import os
import re
import sys
import html
import json
import shutil
import datetime
import subprocess

# ------------------------------------------------------------------
# 設定
# ------------------------------------------------------------------
SITE_URL = "https://amekw310-debug.github.io/estimation-site"  # 末尾スラッシュなし
SITE_NAME = "K.seq"
TITLE_SUFFIX = "K.seq"

CATEGORIES = [
    "積算代行・外注",
    "積算の基礎知識",
    "躯体積算・数量拾い",
    "費用・依頼方法",
    "業務効率化",
]

# 公開済みの固定ページ（sitemap 用）。パスは SITE_URL からの相対。
STATIC_PAGES = [
    "",                 # トップ（/）
    "services.html",
    "flow.html",
    "faq.html",
    "contact.html",
    "privacy.html",
    "column/",
]

DEFAULT_THUMB = "default.png"          # assets/img/column/ 内のファイル名

# カテゴリー別の共通アイキャッチ（記事に thumbnail 指定が無いときに使用）
CATEGORY_THUMBS = {
    "積算代行・外注": "cat-daiko.jpg",
    "積算の基礎知識": "cat-kiso.jpg",
    "躯体積算・数量拾い": "cat-kutai.jpg",
    "費用・依頼方法": "cat-hiyou.jpg",
    "業務効率化": "cat-kouritsu.jpg",
}
THUMB_DIR_REL = "assets/img/column"    # リポジトリルートからの相対

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONTENT_DIR = os.path.join(ROOT, "content", "columns")
TEMPLATE_DIR = os.path.join(ROOT, "templates")
COLUMN_DIR = os.path.join(ROOT, "column")
INDEX_HTML = os.path.join(ROOT, "index.html")
SITEMAP = os.path.join(ROOT, "sitemap.xml")
MANIFEST = os.path.join(COLUMN_DIR, ".generated.json")

TOP_MARK_START = "<!-- COLUMN:START -->"
TOP_MARK_END = "<!-- COLUMN:END -->"

RELATED_MAX = 3
HOME_MAX = 3


class BuildError(Exception):
    pass


# ------------------------------------------------------------------
# フロントマター解析（この原稿スキーマ専用の軽量パーサ）
# ------------------------------------------------------------------
def parse_front_matter(raw, src):
    if not raw.startswith("---"):
        raise BuildError(f"{src}: 先頭に '---' で始まる YAML フロントマターがありません。")
    # 最初の行(---)の次から、次の --- までを取り出す
    parts = raw.split("\n")
    if parts[0].strip() != "---":
        raise BuildError(f"{src}: 1行目は '---' だけにしてください。")
    meta_lines = []
    body_start = None
    for i in range(1, len(parts)):
        if parts[i].strip() == "---":
            body_start = i + 1
            break
        meta_lines.append(parts[i])
    if body_start is None:
        raise BuildError(f"{src}: フロントマターを閉じる '---' が見つかりません。")

    meta = {}
    cur_list_key = None
    for line in meta_lines:
        if line.strip() == "":
            continue
        # リスト項目（keywords 等）
        m = re.match(r"^\s*-\s+(.*)$", line)
        if m and cur_list_key:
            meta[cur_list_key].append(_unquote(m.group(1).strip()))
            continue
        m = re.match(r"^([A-Za-z_][\w-]*):\s*(.*)$", line)
        if not m:
            raise BuildError(f"{src}: フロントマターの書式が不正です → {line!r}")
        key, val = m.group(1), m.group(2).strip()
        if val == "":
            # 値が空＝この後にリストが続く可能性。空文字として保持しつつリストキー候補に。
            meta[key] = ""
            cur_list_key = key
            meta.setdefault(key, [])  # 後続が '- ' ならリストに
            meta[key] = []
        else:
            meta[key] = _unquote(val)
            cur_list_key = None
    body = "\n".join(parts[body_start:]).strip("\n")
    return meta, body


def _unquote(s):
    s = s.strip()
    if len(s) >= 2 and ((s[0] == s[-1] == '"') or (s[0] == s[-1] == "'")):
        return s[1:-1]
    return s


# ------------------------------------------------------------------
# Markdown → HTML（記事本文に必要な最小サブセット）
#   見出し(##,###) / 段落 / 箇条書き(-,*) / 番号リスト / 引用 / 水平線
#   強調(**太字**, *斜体*) / リンク[text](url) / インラインコード
# ------------------------------------------------------------------
def _esc(s):
    return html.escape(s, quote=True)


def _inline(s):
    s = _esc(s)
    s = re.sub(r"`([^`]+)`", lambda m: "<code>" + m.group(1) + "</code>", s)

    def link(m):
        text, url = m.group(1), m.group(2)
        # 自サイトの絶対URL（ホスト直下の公開パス）は内部扱いにして target=_blank を付けない
        if url.startswith("https://amekw310-debug.github.io/estimation-site"):
            return f'<a href="{url}">{text}</a>'
        if url.startswith(("http://", "https://")):
            return f'<a href="{url}" target="_blank" rel="noopener noreferrer">{text}</a>'
        return f'<a href="{url}">{text}</a>'

    s = re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)", link, s)
    s = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", s)
    s = re.sub(r"(?<!\*)\*([^*]+)\*(?!\*)", r"<em>\1</em>", s)
    return s


def _strip_md(s):
    s = re.sub(r"`([^`]+)`", r"\1", s)
    s = re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)", r"\1", s)
    s = re.sub(r"\*\*([^*]+)\*\*", r"\1", s)
    s = re.sub(r"\*([^*]+)\*", r"\1", s)
    return s.strip()


def render_markdown(text):
    """本文Markdownを (HTML, 目次リスト) に変換する。目次は (level, id, text)。"""
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    out, toc = [], []
    para, list_stack = [], []
    hcount = [0]

    def flush_para():
        if para:
            out.append("<p>" + _inline(" ".join(para).strip()) + "</p>")
            para.clear()

    def close_lists():
        while list_stack:
            out.append("</%s>" % list_stack.pop())

    i, n = 0, len(lines)
    while i < n:
        raw = lines[i]
        s = raw.strip()
        if s == "":
            flush_para(); close_lists(); i += 1; continue

        # Markdownテーブル（GFM風）
        #   | 列A | 列B |
        #   | --- | --- |
        #   | 値1 | 値2 |
        if (s.startswith("|") and s.endswith("|") and i + 1 < n
                and re.match(r"^\|[\s\-:|]+\|$", lines[i + 1].strip())):
            flush_para(); close_lists()
            headers = [c.strip() for c in s.strip("|").split("|")]
            rows = []
            j = i + 2
            while j < n:
                row_s = lines[j].strip()
                if not (row_s.startswith("|") and row_s.endswith("|")):
                    break
                cells = [c.strip() for c in row_s.strip("|").split("|")]
                rows.append(cells)
                j += 1
            out.append('<div class="col-table-wrap">')
            out.append('<table class="col-table">')
            out.append('<thead><tr>' + "".join(
                "<th>" + _inline(h) + "</th>" for h in headers) + "</tr></thead>")
            out.append("<tbody>")
            for row in rows:
                out.append("<tr>" + "".join(
                    "<td>" + _inline(c) + "</td>" for c in row) + "</tr>")
            out.append("</tbody></table></div>")
            i = j; continue

        m = re.match(r"^(#{2,3})\s+(.*)$", s)
        if m:
            flush_para(); close_lists()
            level = len(m.group(1))
            txt = m.group(2).strip()
            hcount[0] += 1
            hid = "h%d" % hcount[0]
            toc.append((level, hid, _strip_md(txt)))
            out.append('<h%d id="%s">%s</h%d>' % (level, hid, _inline(txt), level))
            i += 1; continue

        if re.match(r"^(-{3,}|\*{3,}|_{3,})$", s):
            flush_para(); close_lists(); out.append("<hr>"); i += 1; continue

        if s.startswith(">"):
            flush_para(); close_lists()
            q = []
            while i < n and lines[i].strip().startswith(">"):
                q.append(lines[i].strip()[1:].strip()); i += 1
            out.append("<blockquote><p>" + _inline(" ".join(q)) + "</p></blockquote>")
            continue

        m = re.match(r"^[-*]\s+(.*)$", s)
        if m:
            flush_para()
            if not (list_stack and list_stack[-1] == "ul"):
                close_lists(); out.append("<ul>"); list_stack.append("ul")
            out.append("<li>" + _inline(m.group(1).strip()) + "</li>"); i += 1; continue

        m = re.match(r"^\d+\.\s+(.*)$", s)
        if m:
            flush_para()
            if not (list_stack and list_stack[-1] == "ol"):
                close_lists(); out.append("<ol>"); list_stack.append("ol")
            out.append("<li>" + _inline(m.group(1).strip()) + "</li>"); i += 1; continue

        if list_stack:
            close_lists()
        para.append(s); i += 1

    flush_para(); close_lists()
    return "\n          ".join(out), toc


def render_toc(toc):
    if not toc:
        return ""
    items = []
    for level, hid, text in toc:
        cls = "col-toc__item" + (" col-toc__item--sub" if level == 3 else "")
        items.append(f'<li class="{cls}"><a href="#{hid}">{_esc(text)}</a></li>')
    inner = "\n            ".join(items)
    return (
        '<nav class="col-toc" aria-label="目次">\n'
        '            <p class="col-toc__title">目次</p>\n'
        f'            <ul class="col-toc__list">\n            {inner}\n            </ul>\n'
        '          </nav>'
    )


# ------------------------------------------------------------------
# 記事読み込み・検証
# ------------------------------------------------------------------
def load_articles():
    articles, errors = [], []
    if not os.path.isdir(CONTENT_DIR):
        return [], []
    seen_ids, seen_slugs = {}, {}
    today = datetime.date.today()

    for fn in sorted(os.listdir(CONTENT_DIR)):
        if not fn.endswith(".md"):
            continue  # .md 以外（テンプレート等）は無視
        path = os.path.join(CONTENT_DIR, fn)
        with open(path, encoding="utf-8") as f:
            raw = f.read()
        try:
            meta, body = parse_front_matter(raw, fn)
        except BuildError as e:
            errors.append(str(e)); continue

        def req(key):
            v = meta.get(key, "")
            if isinstance(v, list):
                return v
            return (v or "").strip()

        aid = req("id"); slug = req("slug"); title = req("title")
        status = (req("status") or "draft").lower()
        category = req("category")
        date_s = req("date")

        if not aid:
            errors.append(f"{fn}: id が未設定です。")
        if not slug:
            errors.append(f"{fn}: slug が未設定です。")
        elif not re.match(r"^[a-z0-9][a-z0-9-]*$", slug):
            errors.append(f"{fn}: slug は英小文字・数字・ハイフンのみ（先頭は英数字）→ {slug!r}")
        if not title:
            errors.append(f"{fn}: title が未設定です。")
        if category and category not in CATEGORIES:
            errors.append(f"{fn}: category が規定外です → {category!r}（許可: {' / '.join(CATEGORIES)}）")
        if status not in ("draft", "published"):
            errors.append(f"{fn}: status は draft か published → {status!r}")

        if aid:
            if aid in seen_ids:
                errors.append(f"{fn}: id が重複しています（{seen_ids[aid]} と同じ '{aid}'）。")
            else:
                seen_ids[aid] = fn
        if slug:
            if slug in seen_slugs:
                errors.append(f"{fn}: slug が重複しています（{seen_slugs[slug]} と同じ '{slug}'）。")
            else:
                seen_slugs[slug] = fn

        pub_date = None
        if date_s:
            try:
                pub_date = datetime.date.fromisoformat(date_s)
            except ValueError:
                errors.append(f"{fn}: date の書式が不正です（YYYY-MM-DD）→ {date_s!r}")
        updated_s = req("updated")
        upd_date = None
        if updated_s:
            try:
                upd_date = datetime.date.fromisoformat(updated_s)
            except ValueError:
                errors.append(f"{fn}: updated の書式が不正です（YYYY-MM-DD）→ {updated_s!r}")

        thumb = req("thumbnail") or CATEGORY_THUMBS.get(category, "") or DEFAULT_THUMB
        thumb_path = os.path.join(ROOT, THUMB_DIR_REL, thumb)
        if not os.path.isfile(thumb_path):
            errors.append(f"{fn}: thumbnail が見つかりません → {THUMB_DIR_REL}/{thumb}")

        published = status == "published"
        if published:
            if not pub_date:
                errors.append(f"{fn}: published の記事には date（公開日）が必要です。")
            if not category:
                errors.append(f"{fn}: published の記事には category が必要です。")
            if not req("description"):
                errors.append(f"{fn}: published の記事には description が必要です。")

        articles.append({
            "file": fn, "id": aid, "slug": slug, "title": title,
            "status": status, "category": category,
            "date": pub_date, "updated": upd_date,
            "description": req("description"),
            "summary": req("summary"),
            "seo_title": req("seo_title"),
            "main_keyword": req("main_keyword"),
            "keywords": meta.get("keywords") if isinstance(meta.get("keywords"), list) else [],
            "thumbnail": thumb, "thumbnail_alt": req("thumbnail_alt") or title,
            "cta_title": req("cta_title"),
            "cta_text": req("cta_text"),
            "cta_button": req("cta_button"),
            "body": body,
        })

    # 公開対象：published かつ 公開日が今日以前
    published = [
        a for a in articles
        if a["status"] == "published" and a["date"] and a["date"] <= today
    ]
    # 一覧・サイトマップ・関連記事の順序は「記事番号（id）降順」で統一する。
    # 記事の公開順が前後しても、コラム一覧では記事番号順を保てる。
    # （トップページの新着コラムは別途「公開日」でソート：build_home_section を参照）
    published.sort(key=lambda a: a["id"], reverse=True)
    return published, errors


# ------------------------------------------------------------------
# 生成ヘルパ
# ------------------------------------------------------------------
def fmt_date(d):
    return "%04d.%02d.%02d" % (d.year, d.month, d.day)


def thumb_src(a, prefix):
    return f"{prefix}{THUMB_DIR_REL}/{a['thumbnail']}"


def thumb_webp(a, prefix):
    """同名の .webp が存在すればパスを返す。なければ空文字。"""
    img = a["thumbnail"]
    base, _ = os.path.splitext(img)
    webp_rel = f"{THUMB_DIR_REL}/{base}.webp"
    if os.path.isfile(os.path.join(ROOT, webp_rel)):
        return f"{prefix}{webp_rel}"
    return ""


def thumb_picture(a, prefix, loading_attr='loading="lazy" '):
    """<picture> で WebP 優先、元形式フォールバックの HTML を返す。"""
    webp = thumb_webp(a, prefix)
    fallback = thumb_src(a, prefix)
    alt = _esc(a["thumbnail_alt"])
    img_tag = f'<img src="{fallback}" alt="{alt}" {loading_attr}width="1200" height="675">'
    if webp:
        return (
            f'<picture>'
            f'<source srcset="{webp}" type="image/webp">'
            f'{img_tag}'
            f'</picture>'
        )
    return img_tag


def article_card(a, link, thumb_prefix):
    return (
        f'<article class="col-card" data-category="{_esc(a["category"])}">\n'
        f'            <a class="col-card__link" href="{link}">\n'
        f'              <span class="col-card__thumb">{thumb_picture(a, thumb_prefix)}</span>\n'
        f'              <span class="col-card__body">\n'
        f'                <span class="col-card__meta">'
        f'<span class="col-card__cat">{_esc(a["category"])}</span>'
        f'<time class="col-card__date" datetime="{a["date"].isoformat()}">{fmt_date(a["date"])}</time></span>\n'
        f'                <span class="col-card__title">{_esc(a["title"])}</span>\n'
        f'                <span class="col-card__desc">{_esc(a.get("summary") or a["description"])}</span>\n'
        f'              </span>\n'
        f'            </a>\n'
        f'          </article>'
    )


def read_template(name):
    with open(os.path.join(TEMPLATE_DIR, name), encoding="utf-8") as f:
        return f.read()


# ------------------------------------------------------------------
# 一覧ページ
# ------------------------------------------------------------------
def build_list(published):
    tpl = read_template("column-list.html")
    if not published:
        body = (
            '<div class="col-empty">\n'
            '            <p class="col-empty__title">コラムは現在準備中です。</p>\n'
            '            <p class="col-empty__text">積算業務の外注・数量拾い・費用などに関する記事を順次公開してまいります。'
            'お急ぎのご相談は<a href="../contact.html">お問い合わせ</a>よりご連絡ください。</p>\n'
            '          </div>'
        )
    else:
        used_cats = [c for c in CATEGORIES if any(a["category"] == c for a in published)]
        buttons = ['<button type="button" class="col-filter__btn is-active" data-filter="all" aria-pressed="true">すべて</button>']
        for c in used_cats:
            buttons.append(
                f'<button type="button" class="col-filter__btn" data-filter="{_esc(c)}" aria-pressed="false">{_esc(c)}</button>'
            )
        filter_html = (
            '<div class="col-filter" role="group" aria-label="カテゴリーで絞り込み">\n            '
            + "\n            ".join(buttons)
            + "\n          </div>"
        )
        cards = "\n          ".join(article_card(a, f'{a["slug"]}/', "../") for a in published)
        grid = f'<div class="col-cards" id="col-list">\n          {cards}\n          </div>'
        noscript = (
            '<noscript><p class="col-note">※ カテゴリー絞り込みには JavaScript を使用します。'
            'JavaScript が無効な場合もすべての記事をご覧いただけます。</p></noscript>'
        )
        body = filter_html + "\n          " + noscript + "\n          " + grid

    out = tpl.replace("{{LIST_BODY}}", body)
    write_if_changed(os.path.join(COLUMN_DIR, "index.html"), out)


# ------------------------------------------------------------------
# 記事詳細ページ
# ------------------------------------------------------------------
def build_article(a, published):
    tpl = read_template("column-article.html")
    body_html, toc = render_markdown(a["body"])
    toc_html = render_toc(toc)

    # 関連記事（同カテゴリ優先→新着で補完）
    others = [x for x in published if x["slug"] != a["slug"]]
    same = [x for x in others if x["category"] == a["category"]]
    rest = [x for x in others if x["category"] != a["category"]]
    related = (same + rest)[:RELATED_MAX]
    if related:
        rel_cards = "\n          ".join(article_card(x, f'../{x["slug"]}/', "../../") for x in related)
        related_html = (
            '<section class="col-related" aria-labelledby="related-head">\n'
            '          <h2 class="col-related__head" id="related-head">関連記事</h2>\n'
            f'          <div class="col-cards col-cards--related">\n          {rel_cards}\n          </div>\n'
            '        </section>'
        )
    else:
        related_html = ""

    url = f"{SITE_URL}/column/{a['slug']}/"

    # SEOタイトル（指定が無ければ記事タイトルを使用）／記事末CTA（既定値あり）
    seo_base = a["seo_title"] or a["title"]
    cta_title = a["cta_title"] or "建築躯体積算・数量拾いの外注先をお探しですか？"
    cta_text = a["cta_text"] or (
        "K.seqでは、RC造を中心とした建築躯体積算・数量拾いに対応しています。"
        "一部工種のみのご依頼、スポットでの業務委託についても、お気軽にご相談ください。"
    )
    cta_button = a["cta_button"] or "積算のご相談・お見積りはこちら"

    updated_block = ""
    if a["updated"]:
        updated_block = (
            f'<span class="col-article__updated">更新日：'
            f'<time datetime="{a["updated"].isoformat()}">{fmt_date(a["updated"])}</time></span>'
        )

    # JSON-LD（捏造しない：著者は事業者名、画像・日付は実データのみ）
    # 全ページ共通の Organization と WebSite も同じ @graph に含めて、記事の
    # publisher/author/isPartOf を @id で参照することで、事業者・サイト・記事の
    # 関係性を機械可読に表現する。@id は全ページで同一のため、クローラーが
    # 複数ページを辿るときに同一エンティティとして集約される。
    org_id = f"{SITE_URL}/#organization"
    website_id = f"{SITE_URL}/#website"
    org_entity = {
        "@type": "Organization",
        "@id": org_id,
        "name": SITE_NAME,
        "url": f"{SITE_URL}/",
        "logo": f"{SITE_URL}/assets/img/favicon.svg",
        "sameAs": ["https://www.instagram.com/k.seq.office"],
        "contactPoint": {
            "@type": "ContactPoint",
            "contactType": "customer support",
            "email": "k.seq.office@gmail.com",
            "availableLanguage": ["Japanese"],
        },
        "description": "RC造を中心とした建築躯体積算・数量拾い。土・コンクリート・型枠・鉄筋・杭の数量算出、内訳書への数量入力に対応する個人事業。",
    }
    website_entity = {
        "@type": "WebSite",
        "@id": website_id,
        "url": f"{SITE_URL}/",
        "name": SITE_NAME,
        "description": "建築躯体積算・数量拾いの外注なら K.seq",
        "publisher": {"@id": org_id},
        "inLanguage": "ja",
    }
    article_ld = {
        "@type": "BlogPosting",
        "@id": f"{url}#blogposting",
        "headline": a["title"],
        "description": a["description"],
        "image": f"{SITE_URL}/{THUMB_DIR_REL}/{a['thumbnail']}",
        "datePublished": a["date"].isoformat(),
        "author": {"@id": org_id},
        "publisher": {"@id": org_id},
        "isPartOf": {"@id": website_id},
        "mainEntityOfPage": {"@type": "WebPage", "@id": url},
    }
    if a["updated"]:
        article_ld["dateModified"] = a["updated"].isoformat()
    breadcrumb_ld = {
        "@type": "BreadcrumbList",
        "itemListElement": [
            {"@type": "ListItem", "position": 1, "name": "HOME", "item": f"{SITE_URL}/"},
            {"@type": "ListItem", "position": 2, "name": "積算コラム", "item": f"{SITE_URL}/column/"},
            {"@type": "ListItem", "position": 3, "name": a["title"]},
        ],
    }
    graph_ld = {
        "@context": "https://schema.org",
        "@graph": [org_entity, website_entity, article_ld, breadcrumb_ld],
    }
    jsonld = (
        '<script type="application/ld+json">\n'
        + json.dumps(graph_ld, ensure_ascii=False, indent=2)
        + "\n  </script>"
    )

    repl = {
        "{{TITLE}}": _esc(a["title"]),
        "{{SEO_TITLE}}": _esc(seo_base),
        "{{META_DESCRIPTION}}": _esc(a["description"]),
        "{{CANONICAL}}": url,
        "{{OG_TITLE}}": _esc(f'{seo_base}｜{TITLE_SUFFIX}'),
        "{{CTA_TITLE}}": _esc(cta_title),
        "{{CTA_TEXT}}": _esc(cta_text),
        "{{CTA_BUTTON}}": _esc(cta_button),
        "{{OG_DESCRIPTION}}": _esc(a["description"]),
        "{{OG_URL}}": url,
        "{{OG_IMAGE}}": f"{SITE_URL}/{THUMB_DIR_REL}/{a['thumbnail']}",
        "{{CATEGORY}}": _esc(a["category"]),
        "{{DATE_ISO}}": a["date"].isoformat(),
        "{{DATE_DISP}}": fmt_date(a["date"]),
        "{{UPDATED_BLOCK}}": updated_block,
        "{{THUMB_SRC}}": thumb_src(a, "../../"),
        "{{THUMB_ALT}}": _esc(a["thumbnail_alt"]),
        "{{THUMB_PICTURE}}": thumb_picture(a, "../../", loading_attr=""),
        "{{BREADCRUMB_TITLE}}": _esc(a["title"]),
        "{{TOC}}": toc_html,
        "{{BODY}}": body_html,
        "{{RELATED}}": related_html,
        "{{JSONLD}}": jsonld,
    }
    out = tpl
    for k, v in repl.items():
        out = out.replace(k, v)
    out_dir = os.path.join(COLUMN_DIR, a["slug"])
    os.makedirs(out_dir, exist_ok=True)
    write_if_changed(os.path.join(out_dir, "index.html"), out)


# ------------------------------------------------------------------
# トップページ新着（マーカー間のみ置換）
# ------------------------------------------------------------------
def build_home_section(published):
    with open(INDEX_HTML, encoding="utf-8") as f:
        src = f.read()
    if TOP_MARK_START not in src or TOP_MARK_END not in src:
        raise BuildError(
            f"index.html に {TOP_MARK_START} / {TOP_MARK_END} のマーカーがありません。"
        )
    if not published:
        inner = ""  # 記事0件 → セクション非表示（マーカー間は空）
    else:
        # トップの新着コラムは「公開日降順」で最新のものを先頭に（従来方針を維持）。
        # published 自体は id 降順で渡ってくるため、ここで date で並べ直す。
        home_items = sorted(
            published, key=lambda a: (a["date"], a["id"]), reverse=True
        )[:HOME_MAX]
        cards = "\n          ".join(
            article_card(a, f'column/{a["slug"]}/', "") for a in home_items
        )
        inner = (
            "\n    <!-- =======================================================\n"
            "         積算コラム（新着）※ scripts/build_columns.py が自動生成\n"
            "         ======================================================= -->\n"
            '    <section class="section section--alt" id="column">\n'
            '      <div class="container split">\n'
            '        <div class="sec-head" data-stagger>\n'
            '          <span class="sec-head__label reveal">\n'
            '            <span class="sec-head__no">07</span>\n'
            '            <span class="sec-head__en">Column</span>\n'
            '          </span>\n'
            '          <h2 class="sec-head__ja reveal">積算コラム</h2>\n'
            '          <span class="sec-head__rule" aria-hidden="true"></span>\n'
            '        </div>\n'
            '        <div>\n'
            '          <p class="lead reveal">建築積算・数量拾い・積算業務の外注に関するお役立ち情報をお届けします。</p>\n'
            '          <div class="col-cards col-cards--home reveal" style="margin-top:24px">\n'
            f'          {cards}\n'
            '          </div>\n'
            '          <p class="reveal" style="margin-top:32px">\n'
            '            <a class="btn btn--outline btn--arrow" href="column/">積算コラム一覧を見る</a>\n'
            '          </p>\n'
            '        </div>\n'
            '      </div>\n'
            '    </section>\n'
        )
    pattern = re.compile(
        re.escape(TOP_MARK_START) + r".*?" + re.escape(TOP_MARK_END), re.DOTALL
    )
    new = pattern.sub(TOP_MARK_START + inner + "    " + TOP_MARK_END, src)
    write_if_changed(INDEX_HTML, new)


# ------------------------------------------------------------------
# sitemap.xml
# ------------------------------------------------------------------
def _git_last_mod(path_rel):
    """path_rel（リポジトリ相対）の最終コミット日を YYYY-MM-DD で返す。
    git から取得できなければ今日の日付にフォールバック。
    """
    try:
        result = subprocess.run(
            ["git", "log", "-1", "--format=%ad", "--date=short", "--", path_rel],
            cwd=ROOT, capture_output=True, text=True, check=True
        )
        d = result.stdout.strip()
        if d:
            return d
    except Exception:
        pass
    return datetime.date.today().isoformat()


# STATIC_PAGES の各エントリに対応する、lastmod 算出用のリポジトリ内ファイル
_STATIC_PAGE_SOURCES = {
    "":              "index.html",
    "services.html": "services.html",
    "flow.html":     "flow.html",
    "faq.html":      "faq.html",
    "contact.html":  "contact.html",
    "privacy.html":  "privacy.html",
    "column/":       "column/index.html",
}


def build_sitemap(published):
    lines = ['<?xml version="1.0" encoding="UTF-8"?>',
             '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
    for p in STATIC_PAGES:
        src = _STATIC_PAGE_SOURCES.get(p, p)
        lm = _git_last_mod(src)
        lines.append("  <url><loc>%s/%s</loc><lastmod>%s</lastmod></url>" % (SITE_URL, p, lm))
    for a in published:
        d = a["updated"] or a["date"]
        lines.append(
            "  <url><loc>%s/column/%s/</loc><lastmod>%s</lastmod></url>"
            % (SITE_URL, a["slug"], d.isoformat())
        )
    lines.append("</urlset>")
    write_if_changed(SITEMAP, "\n".join(lines) + "\n")


# ------------------------------------------------------------------
# 出力・掃除
# ------------------------------------------------------------------
_changed = []


def write_if_changed(path, content):
    old = None
    if os.path.isfile(path):
        with open(path, encoding="utf-8") as f:
            old = f.read()
    if old != content:
        with open(path, "w", encoding="utf-8") as f:
            f.write(content)
        _changed.append(os.path.relpath(path, ROOT))


def cleanup_stale(published):
    """以前生成した記事ディレクトリのうち、今回公開対象でないものを削除する。"""
    prev = []
    if os.path.isfile(MANIFEST):
        try:
            with open(MANIFEST, encoding="utf-8") as f:
                prev = json.load(f).get("slugs", [])
        except Exception:
            prev = []
    current = sorted(a["slug"] for a in published)
    for slug in prev:
        if slug not in current:
            d = os.path.join(COLUMN_DIR, slug)
            idx = os.path.join(d, "index.html")
            # 生成物（index.html のみを含むディレクトリ）だけを対象に安全削除
            if os.path.isdir(d) and os.path.isfile(idx):
                shutil.rmtree(d)
                _changed.append(os.path.relpath(d, ROOT) + "/ (removed)")
    manifest = json.dumps({"slugs": current}, ensure_ascii=False, indent=2) + "\n"
    write_if_changed(MANIFEST, manifest)


# ------------------------------------------------------------------
# メイン
# ------------------------------------------------------------------
def main():
    check = "--check" in sys.argv[1:]
    os.makedirs(COLUMN_DIR, exist_ok=True)

    published, errors = load_articles()
    if errors:
        print("ビルド中止：記事原稿にエラーがあります。", file=sys.stderr)
        for e in errors:
            print("  - " + e, file=sys.stderr)
        sys.exit(1)

    build_list(published)
    for a in published:
        build_article(a, published)
    cleanup_stale(published)
    build_home_section(published)
    build_sitemap(published)

    if _changed:
        print("更新したファイル:")
        for c in _changed:
            print("  - " + c)
    else:
        print("変更はありません（生成物は最新です）。")
    print(f"公開記事数: {len(published)}")

    if check:
        try:
            diff = subprocess.run(
                ["git", "status", "--porcelain"], cwd=ROOT,
                capture_output=True, text=True, check=True
            ).stdout.strip()
        except Exception as e:
            print(f"--check: git 実行に失敗: {e}", file=sys.stderr)
            sys.exit(2)
        if diff:
            print("--check 失敗：生成物が原稿と一致していません。"
                  "`python3 scripts/build_columns.py` を実行してコミットしてください。",
                  file=sys.stderr)
            print(diff, file=sys.stderr)
            sys.exit(1)
        print("--check OK：生成物は最新です。")


if __name__ == "__main__":
    main()
