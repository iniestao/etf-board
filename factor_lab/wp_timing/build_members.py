#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""自编微盘 400 成分掩码 → member_mask.npz + member_codes.txt

口径与 build_panel.py 一致：每日收盘按「回推总市值」（close_adj / 最后一天
close_adj × 当前总市值快照）排序，取最小 400 只；上市满 60 个交易日、
close>0、amount>0 才参选。

输出：
  member_mask.npz  dates(T) / codes(N) / member(T×N bool)
  member_codes.txt 曾经进过成分的 code 并集（fetch_ohlc.mjs 的输入）

用法：python3 build_members.py  （stocks.db 更新后、build_kline.py 之前跑）
"""
from __future__ import annotations

import sqlite3
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).parent
LAB = HERE.parent


def main():
    con = sqlite3.connect(LAB / 'stocks.db')
    d = pd.read_sql("select code,date,close,close_adj,volume from daily "
                    "where date>='2015-06-01'", con)
    con.close()
    d['date'] = pd.to_datetime(d['date'])
    dates = pd.DatetimeIndex(sorted(d.date.unique()))
    codes = pd.Index(sorted(d.code.unique()))
    di = dates.get_indexer(d.date)
    ci = codes.get_indexer(d.code)
    T, N = len(dates), len(codes)
    print(f'mats {T}x{N} {dates[0].date()}~{dates[-1].date()}', flush=True)

    def mat(col, dtype=np.float32):
        m = np.full((T, N), np.nan, dtype=dtype)
        m[di, ci] = d[col].to_numpy(dtype=dtype)
        return m

    close = mat('close')
    ca = mat('close_adj')
    vol = mat('volume')
    amount = close * vol

    meta = pd.read_csv(LAB / 'stock_meta.csv', dtype={'code': str})
    meta = meta.drop_duplicates('code').set_index('code').reindex(codes)
    mcap_now = meta['mktcap_wan'].to_numpy(dtype=np.float64) / 1e4      # 亿元
    has = np.isfinite(mcap_now)
    last_ca = np.full(N, np.nan)
    for j in range(N):
        v = ca[:, j]
        k = np.where(np.isfinite(v))[0]
        if len(k):
            last_ca[j] = v[k[-1]]
    mcap = ca.astype(np.float64) / last_ca[None, :] * mcap_now[None, :]
    mcap[:, ~has] = np.nan

    valid = np.isfinite(ca) & (close > 0) & (amount > 0)
    listed = np.cumsum(valid, axis=0)
    ok = valid & (listed >= 60) & np.isfinite(mcap)

    member = np.zeros((T, N), bool)
    for t in range(T):
        idx = np.where(ok[t])[0]
        if len(idx) < 400:
            continue
        order = idx[np.argsort(mcap[t, idx], kind='stable')[:400]]
        member[t, order] = True

    u = np.where(member.any(0))[0]
    uc = codes[u]
    print('member rows', int(member.sum()), 'union codes', len(uc))
    np.savez_compressed(HERE / 'member_mask.npz',
                        dates=dates.values.astype('datetime64[D]').astype(str),
                        codes=codes.values, member=member)
    pd.DataFrame({'code': uc}).to_csv(HERE / 'member_codes.txt',
                                      index=False, header=False)
    ok_days = np.where(member.sum(1) > 0)[0]
    print('first/last member day', dates[ok_days[0]].date(), dates[ok_days[-1]].date())


if __name__ == '__main__':
    main()
