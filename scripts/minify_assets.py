#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
K.seq - 簡易 CSS / JS minifier（Python 標準ライブラリのみ）
=================================================================
css/style.css   → css/style.min.css
css/column.css  → css/column.min.css
js/main.js      → js/main.min.js

目的：PageSpeed Insights のレンダーブロック CSS/JS サイズを削減。
方針：
  - /* ... */ コメント除去（ただし /*! ... */ ライセンスコメントは保持）
  - 連続する空白・改行を 1 つに
  - : ; { } , の前後の不要空白を削除
  - 末尾の ; を削除（} の直前のみ）
JS 側は行コメント // と連続空白のみ削除（構文破壊を防ぐため控えめ）。

ソースファイル（style.css など）は保守用にそのまま残し、HTML は
.min 版を参照します。
"""
import re
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def minify_css(src: str) -> str:
    # 1. /* ... */ コメント除去（/*! は保持）
    def strip_comment(m):
        body = m.group(0)
        return body if body.startswith("/*!") else ""
    src = re.sub(r"/\*[\s\S]*?\*/", strip_comment, src)
    # 2. 改行・タブ → スペース、連続空白 → 1つ
    src = re.sub(r"\s+", " ", src)
    # 3. 記号前後の空白削除
    src = re.sub(r"\s*([:;,{}>+~])\s*", r"\1", src)
    # 4. } の直前の ; を削除
    src = src.replace(";}", "}")
    # 5. 先頭末尾のトリム
    return src.strip()


def minify_js(src: str) -> str:
    """極めて控えめな JS minifier。行コメント除去・連続空白圧縮のみ。
    /* ... */ 複数行コメントと文字列リテラルは保持。"""
    out = []
    i = 0
    n = len(src)
    in_str = None  # " ' or `
    while i < n:
        ch = src[i]
        # 文字列中
        if in_str:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(src[i + 1])
                i += 2
                continue
            if ch == in_str:
                in_str = None
            i += 1
            continue
        # 文字列開始
        if ch in "\"'`":
            in_str = ch
            out.append(ch)
            i += 1
            continue
        # // 行コメント
        if ch == "/" and i + 1 < n and src[i + 1] == "/":
            j = src.find("\n", i)
            if j == -1:
                break
            i = j  # 改行は残す
            continue
        # /* 複数行コメント */
        if ch == "/" and i + 1 < n and src[i + 1] == "*":
            j = src.find("*/", i + 2)
            if j == -1:
                break
            i = j + 2
            continue
        out.append(ch)
        i += 1
    joined = "".join(out)
    # 連続空白・改行を 1 つに
    joined = re.sub(r"[ \t]+", " ", joined)
    joined = re.sub(r"\n[ \t]+", "\n", joined)
    joined = re.sub(r"[ \t]*\n", "\n", joined)
    joined = re.sub(r"\n{2,}", "\n", joined)
    return joined.strip()


def process(src_path: str, dst_path: str, fn) -> tuple:
    with open(src_path, encoding="utf-8") as f:
        src = f.read()
    out = fn(src)
    with open(dst_path, "w", encoding="utf-8") as f:
        f.write(out)
    return len(src), len(out)


def main() -> int:
    targets = [
        ("css/style.css",   "css/style.min.css",   minify_css),
        ("css/column.css",  "css/column.min.css",  minify_css),
        ("js/main.js",      "js/main.min.js",      minify_js),
    ]
    total_src, total_out = 0, 0
    for src, dst, fn in targets:
        s, o = process(os.path.join(ROOT, src), os.path.join(ROOT, dst), fn)
        total_src += s
        total_out += o
        print(f"  {src} → {dst}: {s:>6} → {o:>6}  ({100*o//s}%)")
    print(f"\n  TOTAL: {total_src} → {total_out}  削減 {total_src-total_out} bytes "
          f"({100*total_out//total_src}%)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
