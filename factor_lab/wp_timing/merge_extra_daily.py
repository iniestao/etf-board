#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把补齐的 990 只沪深股票日线合进 stocks.db
============================================
基线 stocks.db（Release data-2026-11-06）来自 ETF 股票池，只有 4,348 只，
缺 991 只沪深股票（其中 437 只市值低于微盘 400 的门槛）。v2 微盘要全 A 样本，
2026-12-28 用新浪 klc 补抓了这 991 只的全历史未复权价 + 后复权因子（688845
没抓到，实际 990 只），导出成 daily_extra.parquet（234 万行）/ meta_extra.parquet
随仓库走；每天在 update_stocks.sh 之后用本脚本合入（INSERT OR IGNORE，幂等）。

用法：python3 factor_lab/wp_timing/merge_extra_daily.py [--db path/to/stocks.db]
"""
from __future__ import annotations

import argparse
import sqlite3
from pathlib import Path

import pandas as pd

HERE = Path(__file__).parent


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--db', default=str(HERE.parent / 'stocks.db'))
    a = ap.parse_args()

    con = sqlite3.connect(a.db)
    before = con.execute('SELECT COUNT(*) FROM daily').fetchone()[0]

    d = pd.read_parquet(HERE / 'daily_extra.parquet')
    d['code'] = d['code'].astype(str).str.zfill(6)
    d['date'] = pd.to_datetime(d['date']).dt.strftime('%Y-%m-%d')
    rows = list(d[['code', 'date', 'close', 'close_adj', 'volume']].itertuples(index=False, name=None))
    con.executemany('INSERT OR IGNORE INTO daily(code,date,close,close_adj,volume) VALUES (?,?,?,?,?)', rows)

    m = pd.read_parquet(HERE / 'meta_extra.parquet')
    m['code'] = m['code'].astype(str).str.zfill(6)
    con.executemany('INSERT OR IGNORE INTO meta(code,bars,first,last,adj_events) VALUES (?,?,?,?,?)',
                    list(m[['code', 'bars', 'first', 'last', 'adj_events']].itertuples(index=False, name=None)))
    con.commit()

    after = con.execute('SELECT COUNT(*) FROM daily').fetchone()[0]
    ncode = con.execute('SELECT COUNT(DISTINCT code) FROM daily').fetchone()[0]
    dmax = con.execute('SELECT MAX(date) FROM daily').fetchone()[0]
    con.close()
    print(f'补充日线：{len(rows):,} 行（{d.code.nunique()} 只）→ 日线 {before:,} -> {after:,}'
          f'（新增 {after-before:,}），股票数 {ncode:,}，止点 {dmax}')


if __name__ == '__main__':
    main()
