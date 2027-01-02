#!/usr/bin/env python3
"""全コラムのサムネイルを共通テンプレートで一括再生成する。

既存の `scripts/gen_column_thumbnail.py` を各記事ぶん呼び出す。
今後サムネイルの統一仕様を変更したとき（デザイン定数の更新・装飾の追加/削除など）、
このスクリプトを 1 回実行すれば全記事に反映される。

新しいコラムを追加した際は、本スクリプト末尾の `COLUMNS` リストに
(id, slug, category, main_title, subtitle) の 1 行を追加してください。

使い方:
  python3 scripts/regenerate_all_column_thumbnails.py

Pillow が必要。CI 用ではなく、手動実行用。
"""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GEN  = ROOT / "scripts" / "gen_column_thumbnail.py"
OUT_DIR = ROOT / "assets" / "img" / "column"

# ---- 全コラムのサムネイル用タイトル／サブタイトル定義 ----
# フォーマット: (番号3桁, スラッグ, カテゴリー, メインタイトル, サブタイトル)
COLUMNS = [
    ("001", "sekisan-daiko",                 "積算代行・外注",     "積算代行とは？",
     "外注できる業務範囲と依頼するメリット"),
    ("002", "sekisan-outsourcing",           "積算代行・外注",     "積算業務の外注 メリット・デメリット",
     "社内業務との適切な切り分け方"),
    ("003", "sekisan-staff-shortage",        "業務効率化",         "積算の人手不足",
     "外注で補う業務負担の軽減方法"),
    ("004", "quantity-takeoff-outsourcing",  "積算代行・外注",     "数量拾いだけの外注",
     "スポット依頼の活用方法"),
    ("005", "sekisan-outsourcing-cost",      "費用・依頼方法",     "積算代行の費用",
     "見積金額を左右する5つのポイント"),
    ("006", "sekisan-required-documents",    "費用・依頼方法",     "積算外注の必要資料",
     "依頼前に準備したい図面と確認事項"),
    ("007", "sekisan-outsourcing-flow",      "費用・依頼方法",     "積算代行の依頼から納品までの流れ",
     "問い合わせ〜納品まで6つのステップ"),
    ("008", "rc-structural-estimation",      "躯体積算・数量拾い", "RC造の躯体積算",
     "数量拾いの対象となる5つの工種"),
    ("009", "rebar-estimation-outsourcing",  "躯体積算・数量拾い", "鉄筋工事の数量拾い",
     "外注するメリットと依頼時の確認事項"),
    ("010", "formwork-estimation",           "躯体積算・数量拾い", "型枠工事の積算",
     "数量拾いの基礎知識と外注時の確認事項"),
    ("011", "concrete-quantity-takeoff",     "躯体積算・数量拾い", "コンクリート数量拾い",
     "RC造の積算方法と外注時の確認事項"),
    ("012", "sekisan-workload-management",   "業務効率化",         "積算案件が重なったとき",
     "業務負担を減らす方法と外注の活用"),
    ("013", "sekisan-standardization",       "業務効率化",         "積算業務の属人化を防ぐ",
     "業務の標準化と外注の活用方法"),
    ("014", "rc-estimation-outsourcing",     "躯体積算・数量拾い", "RC造の積算代行・外注",
     "躯体の数量拾いを依頼する際のポイント"),
]


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    failures = []
    for no, slug, category, title, subtitle in COLUMNS:
        out = OUT_DIR / f"{slug}.png"
        cmd = [
            sys.executable, str(GEN),
            "--no", no,
            "--category", category,
            "--title", title,
            "--subtitle", subtitle,
            "--out", str(out),
        ]
        print(f"[{no}] {slug}: {title} / {subtitle}")
        r = subprocess.run(cmd, cwd=ROOT)
        if r.returncode != 0:
            failures.append((no, slug))

    if failures:
        print(f"\nFAIL: {len(failures)} 件の生成に失敗", file=sys.stderr)
        for no, slug in failures:
            print(f"  - {no} {slug}", file=sys.stderr)
        return 1
    print(f"\nOK: {len(COLUMNS)} 件のサムネイルを再生成しました。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
