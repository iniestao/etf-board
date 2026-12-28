#!/usr/bin/env bash
# 把 factor-data 分支的日线增量合进本地 stocks.db
# =================================================
# 背景：stocks.db 是 2026-11-06 的基线快照（Release data-2026-11-06）。
# 「每日数据备份」工作流只把当天增量（最近 5 日）推到 factor-data 分支，
# 不会回写这个 1.1GB 的本地库——所以不跑这个脚本，stocks.db 就停在基线日。
#
# 用法：bash factor_lab/update_stocks.sh
# 过程：拉 factor-data 的 daily/*.parquet（约 30MB）→ merge_increments.py
#       → 写 stocks.merged.db → 校验日期推进后原子替换 stocks.db
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
CACHE="${FACTOR_DATA_DIR:-/tmp/etf-factor-data}"

if [ ! -d "$CACHE/.git" ]; then
  echo "首次拉取 factor-data（稀疏只取 daily/）…"
  git clone -q --depth 1 --branch factor-data --filter=blob:none --sparse \
    https://github.com/iniestao/etf-board.git "$CACHE"
  git -C "$CACHE" sparse-checkout set daily
else
  git -C "$CACHE" fetch -q --depth 1 origin factor-data
  git -C "$CACHE" reset -q --hard FETCH_HEAD
  git -C "$CACHE" sparse-checkout set daily
fi
echo "增量文件：$(ls "$CACHE"/daily/*.parquet | wc -l) 天，最新 $(ls "$CACHE"/daily | tail -1)"

python3 "$HERE/merge_increments.py" --baseline "$HERE/stocks.db" --inc "$CACHE"

python3 - "$HERE" <<'PY'
import os, sqlite3, sys
from pathlib import Path
lab = Path(sys.argv[1]); new = lab / 'stocks.merged.db'; old = lab / 'stocks.db'
c = sqlite3.connect(new)
dmax, n = c.execute('select max(date), count(*) from daily').fetchone()
c.close()
c = sqlite3.connect(old)
omax = c.execute('select max(date) from daily').fetchone()[0]
c.close()
print(f'stocks.db 日线止点 {omax} -> {dmax}，共 {n:,} 行')
assert dmax >= omax, '合并后日期倒退了'
os.replace(new, old)
PY
