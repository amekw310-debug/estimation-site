#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
K.seq サイト検証スクリプト（読み取りのみ・外部ライブラリ不要）
=================================================================
  - 内部リンク／参照（href・src）のリンク切れ検出
  - コラム記事ページの必須SEO項目チェック
    （<title> / meta description / canonical / <h1>）
  - コラム記事URL（スラッグ）の重複チェック

使い方:  python3 scripts/validate_site.py
エラーがあれば終了コード 1 を返します（CIで利用）。
"""

import os
import re
import sys
import html as htmlmod

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

SKIP_PREFIX = ("http://", "https://", "mailto:", "tel:", "javascript:", "data:", "#", "/")

ATTR_RE = re.compile(r'(?:href|src)\s*=\s*"([^"]*)"', re.IGNORECASE)


def html_files():
    for dirpath, dirnames, filenames in os.walk(ROOT):
        # .git や templates は対象外（templates は {{TOKEN}} を含む雛形）
        parts = set(os.path.relpath(dirpath, ROOT).split(os.sep))
        if ".git" in parts or "templates" in parts:
            continue
        for fn in filenames:
            if fn.endswith(".html"):
                yield os.path.join(dirpath, fn)


def check_links(errors):
    for path in html_files():
        rel = os.path.relpath(path, ROOT)
        with open(path, encoding="utf-8") as f:
            text = f.read()
        base = os.path.dirname(path)
        for raw in ATTR_RE.findall(text):
            target = htmlmod.unescape(raw).strip()
            if not target or target.startswith(SKIP_PREFIX):
                continue
            # フラグメント・クエリを除去
            target = target.split("#", 1)[0].split("?", 1)[0]
            if not target:
                continue
            dest = os.path.normpath(os.path.join(base, target))
            if target.endswith("/"):
                dest = os.path.join(dest, "index.html")
            elif os.path.isdir(dest):
                dest = os.path.join(dest, "index.html")
            if not os.path.exists(dest):
                errors.append(f"[リンク切れ] {rel} → {raw}")


def check_seo(errors):
    col_dir = os.path.join(ROOT, "column")
    if not os.path.isdir(col_dir):
        return
    for name in os.listdir(col_dir):
        sub = os.path.join(col_dir, name)
        idx = os.path.join(sub, "index.html")
        if not os.path.isdir(sub) or not os.path.isfile(idx):
            continue
        with open(idx, encoding="utf-8") as f:
            t = f.read()
        rel = os.path.relpath(idx, ROOT)
        if "<title>" not in t:
            errors.append(f"[SEO] {rel}: <title> がありません。")
        if 'name="description"' not in t:
            errors.append(f"[SEO] {rel}: meta description がありません。")
        if 'rel="canonical"' not in t:
            errors.append(f"[SEO] {rel}: canonical がありません。")
        if "<h1" not in t:
            errors.append(f"[SEO] {rel}: <h1> がありません。")


def check_slug_dupes(errors):
    col_dir = os.path.join(ROOT, "column")
    if not os.path.isdir(col_dir):
        return
    seen = set()
    for name in os.listdir(col_dir):
        if name.startswith("."):
            continue
        sub = os.path.join(col_dir, name)
        if os.path.isdir(sub) and os.path.isfile(os.path.join(sub, "index.html")):
            if name in seen:
                errors.append(f"[重複] コラムURL（スラッグ）が重複: {name}")
            seen.add(name)


def main():
    errors = []
    check_links(errors)
    check_seo(errors)
    check_slug_dupes(errors)
    if errors:
        print("検証エラー:", file=sys.stderr)
        for e in errors:
            print("  - " + e, file=sys.stderr)
        sys.exit(1)
    print("検証OK：リンク切れ・SEO必須項目・URL重複は見つかりませんでした。")


if __name__ == "__main__":
    main()
