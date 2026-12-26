#!/usr/bin/env python3
"""K.seq コラムサムネイル共通生成スクリプト

使い方：
  python3 scripts/gen_column_thumbnail.py \
      --no 009 \
      --category 躯体積算・数量拾い \
      --title "鉄筋工事の数量拾い" \
      --subtitle "外注するメリットと依頼時の確認事項" \
      --out assets/img/column/rebar-estimation-outsourcing.png

すべてのコラムサムネイルは COLUMN 007 の体裁を基準とする共通テンプレートで
生成する。記事ごとに差し替えるのは記事番号／カテゴリー／メインタイトル／
サブタイトルの4要素のみ。K.seq ロゴ・左オレンジバー・方眼紙背景・右下の
ビル装飾は全記事で同一スペック。

必要パッケージ: Pillow

既存のサムネイル画像ファイル:
  assets/img/column/<slug>.png   (1200x675)

テンプレートの寸法は COLUMN 007 (sekisan-outsourcing-flow.png) をピクセル
測定して得た値を根拠にしている。
"""
import argparse
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

# ============================================================
# デザイン定数（全コラム共通。COLUMN 007 基準）
# ============================================================
W, H = 1200, 675
PAPER   = (244, 243, 239)
INK     = (34, 52, 86)
ACCENT  = (193, 90, 36)
MUTED   = (106, 113, 131)
GRID    = (34, 52, 86, 24)
SKETCH  = (34, 52, 86, 35)
SKETCH_GROUND = ACCENT + (120,)

# 方眼紙グリッド
GRID_STEP = 40

# 左の縦オレンジバー
LEFT_BAR_WIDTH = 11

# 左上：COLUMN NNN ラベル（等幅ボールド、アクセント色）
LEFT_PAD      = 94
TOP_PAD       = 92
COL_LABEL_FONT_SIZE = 30
COL_SUB_FONT_SIZE   = 17
COL_LINE_GAP        = 38   # COLUMN ラベルと ESTIMATION COLUMN の間

# カテゴリー行（小さな縦オレンジバー＋ ink 文字）
CAT_Y            = 184
CAT_BAR_WIDTH    = 6
CAT_BAR_HEIGHT   = 34
CAT_TEXT_X_GAP   = 14      # 小バーとカテゴリー文字の間
CAT_FONT_SIZE    = 22

# メインタイトル（和文ゴシック、ink、大）
TITLE_Y          = 254
TITLE_FONT_SIZE  = 72
TITLE_LINE_HEIGHT = 92
TITLE_MAX_WIDTH  = 990     # はみ出し防止の折り返し基準

# サブタイトル（和文ゴシック、muted、小）
SUBTITLE_FONT_SIZE = 28
SUBTITLE_GAP       = 32    # 最終行タイトル下からの空き

# 右上：K.seq ロゴ（Sans Bold）
LOGO_FONT_SIZE     = 32
LOGO_RIGHT_MARGIN  = 95
LOGO_TOP           = 92

# 右下：ビル装飾（細線）
SKETCH_W, SKETCH_H = 260, 170
SKETCH_RIGHT       = 95
SKETCH_BOTTOM      = 95

# フォントパス
FONT_JP        = "/usr/share/fonts/truetype/fonts-japanese-gothic.ttf"
FONT_MONO_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"
FONT_MONO      = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
FONT_SANS_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"


def _font(path, size):
    return ImageFont.truetype(path, size)


def _wrap_jp(draw, text, font, max_width):
    """日本語テキストを 1 文字ずつ折り返す（最大 max_width に収まるように）。"""
    if draw.textlength(text, font=font) <= max_width:
        return [text]
    lines, cur = [], ""
    for ch in text:
        if draw.textlength(cur + ch, font=font) > max_width:
            lines.append(cur)
            cur = ch
        else:
            cur += ch
    if cur:
        lines.append(cur)
    return lines


def generate_thumbnail(no: str, category: str, title: str, subtitle: str, out_path: str):
    """1枚のサムネイル画像を生成して PNG で保存する。"""
    base = Image.new("RGB", (W, H), PAPER)
    d = ImageDraw.Draw(base, "RGBA")

    # --- 方眼紙グリッド ---
    for x in range(0, W, GRID_STEP):
        d.line([(x, 0), (x, H)], fill=GRID, width=1)
    for y in range(0, H, GRID_STEP):
        d.line([(0, y), (W, y)], fill=GRID, width=1)

    # --- 左の縦オレンジバー ---
    d.rectangle([(0, 0), (LEFT_BAR_WIDTH, H)], fill=ACCENT)

    # --- COLUMN NNN ラベル（アクセント・等幅ボールド）---
    f_col = _font(FONT_MONO_BOLD, COL_LABEL_FONT_SIZE)
    d.text((LEFT_PAD, TOP_PAD), f"COLUMN {no}", font=f_col, fill=ACCENT)

    # --- ESTIMATION COLUMN サブラベル（muted・等幅） ---
    f_sub = _font(FONT_MONO, COL_SUB_FONT_SIZE)
    d.text((LEFT_PAD, TOP_PAD + COL_LINE_GAP), "ESTIMATION COLUMN", font=f_sub, fill=MUTED)

    # --- カテゴリー行（小バー＋ ink 文字） ---
    d.rectangle([(LEFT_PAD, CAT_Y), (LEFT_PAD + CAT_BAR_WIDTH, CAT_Y + CAT_BAR_HEIGHT)], fill=ACCENT)
    f_cat = _font(FONT_JP, CAT_FONT_SIZE)
    d.text((LEFT_PAD + CAT_BAR_WIDTH + CAT_TEXT_X_GAP, CAT_Y + 4), category, font=f_cat, fill=INK)

    # --- メインタイトル（ink・和文ゴシック・大） ---
    f_title = _font(FONT_JP, TITLE_FONT_SIZE)
    title_lines = _wrap_jp(d, title, f_title, TITLE_MAX_WIDTH)
    y = TITLE_Y
    for line in title_lines:
        d.text((LEFT_PAD, y), line, font=f_title, fill=INK)
        y += TITLE_LINE_HEIGHT

    # --- サブタイトル（muted・小） ---
    f_sub_title = _font(FONT_JP, SUBTITLE_FONT_SIZE)
    sub_lines = _wrap_jp(d, subtitle, f_sub_title, TITLE_MAX_WIDTH)
    y = y - TITLE_LINE_HEIGHT + TITLE_FONT_SIZE + SUBTITLE_GAP
    for line in sub_lines:
        d.text((LEFT_PAD, y), line, font=f_sub_title, fill=MUTED)
        y += SUBTITLE_FONT_SIZE + 10

    # --- K.seq ロゴ（右上、Sans Bold） ---
    f_logo = _font(FONT_SANS_BOLD, LOGO_FONT_SIZE)
    logo_text = "K.seq"
    logo_w = d.textlength(logo_text, font=f_logo)
    d.text((W - LOGO_RIGHT_MARGIN - logo_w, LOGO_TOP), logo_text, font=f_logo, fill=INK)

    # --- 右下のビル装飾（薄い細線＋地盤線） ---
    bx = W - SKETCH_RIGHT - SKETCH_W
    by = H - SKETCH_BOTTOM - SKETCH_H
    d.rectangle([(bx, by), (bx + SKETCH_W, by + SKETCH_H)], outline=SKETCH, width=2)
    # 水平床線（4本）
    for i in range(1, 5):
        yy = by + (SKETCH_H // 5) * i
        d.line([(bx, yy), (bx + SKETCH_W, yy)], fill=SKETCH, width=1)
    # 柱線（3本）
    for i in range(1, 4):
        xx = bx + (SKETCH_W // 4) * i
        d.line([(xx, by), (xx, by + SKETCH_H)], fill=SKETCH, width=1)
    # 地盤線
    d.line([(bx - 40, by + SKETCH_H + 2), (bx + SKETCH_W + 20, by + SKETCH_H + 2)],
           fill=SKETCH_GROUND, width=2)

    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    base.save(out_path, "PNG", optimize=True)
    return out_path


def main():
    ap = argparse.ArgumentParser(description="K.seq コラムサムネイル共通テンプレート")
    ap.add_argument("--no",       required=True, help="COLUMN 番号 (3桁 zero-padded、例: 009)")
    ap.add_argument("--category", required=True, help="カテゴリー表記（例: 躯体積算・数量拾い）")
    ap.add_argument("--title",    required=True, help="メインタイトル（和文）")
    ap.add_argument("--subtitle", required=True, help="サブタイトル（和文）")
    ap.add_argument("--out",      required=True, help="出力 PNG パス")
    args = ap.parse_args()
    out = generate_thumbnail(args.no, args.category, args.title, args.subtitle, args.out)
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
