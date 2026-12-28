#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""自编微盘 400 指数 —— 日 K 线（OHLC）
=====================================
panel.csv 只有收盘（proxy_close / proxy_ret），因为 stocks.db 只存 close / close_adj / volume。
本脚本用 fetch_ohlc.mjs 抓到的成分股 OHLC（新浪 klc，未复权）+ stocks.db 的复权因子，
把「日度等权、收盘再平衡」的微盘 400 指数的开/高/低/收 都算出来。

口径
----
- 成分：沿用 build_panel.py（每日收盘后按总市值排前 400，次日起生效，等权）
- 复权：open/high/low × f_t，f_t = close_adj / close（stocks.db 同一天）
- 指数
    open_t  = close_{t-1} × (1 + mean_i(open_adj_i,t / close_adj_i,t-1 − 1))
    high_t  = close_{t-1} × (1 + mean_i(high_adj_i,t / close_adj_i,t-1 − 1))
    low_t   = close_{t-1} × (1 + mean_i(low_adj_i,t / close_adj_i,t-1 − 1))
    close_t = close_{t-1} × (1 + proxy_ret_t)      ← 与 panel.csv 完全一致
  注意 high/low 是「成分高点的均值」，数学上是真实指数高点的上界（各成分不同时到高点），
  会偏宽一点；只适合看形态，不宜拿来做日内振幅统计。
- close_t 直接用 panel 的 proxy_ret，保证与既有研究/择时回测同一条线。

输出 wp_timing/wp_kline.csv：date, open, high, low, close, amount, n_member, ret,
                              ma5, ma15, ma60, amp
"""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).parent
LAB = HERE.parent
SRC = Path('/tmp/wp_ohlc.ndjson')
OUT = HERE / 'wp_kline.csv'
START = '2016-12-27'


def main():
    mk = np.load(HERE / 'member_mask.npz', allow_pickle=True)
    dates = pd.to_datetime(mk['dates'])
    codes = pd.Index(mk['codes'].astype(str))
    member = mk['member']                       # (T, N) bool
    T, N = member.shape
    print(f'mask {T}×{N} {dates[0].date()}~{dates[-1].date()}  {member.sum():,} member-days')

    # ---------- 复权因子 ----------
    con = sqlite3.connect(LAB / 'stocks.db')
    d = pd.read_sql("select code,date,close,close_adj from daily where date>='2016-01-01'", con)
    con.close()
    d['date'] = pd.to_datetime(d['date'])
    di = dates.get_indexer(d['date']); ci = pd.Index(codes).get_indexer(d['code'])
    ok = (di >= 0) & (ci >= 0)
    f = np.full((T, N), np.nan, dtype=np.float32)
    f[di[ok], ci[ok]] = (d['close_adj'].to_numpy()[ok] / d['close'].to_numpy()[ok])
    print('factor ready', np.isfinite(f).sum())

    # ---------- OHLC ----------
    CACHE = HERE / 'ohlc_cache.npz'
    if CACHE.exists():
        z = np.load(CACHE)
        O, Hi, Lo, Cl = z['O'], z['Hi'], z['Lo'], z['Cl']
        print('ohlc cache', O.shape, 'coverage', int(np.isfinite(O).sum()))
    else:
        O = np.full((T, N), np.nan, np.float32); Hi = O.copy(); Lo = O.copy(); Cl = O.copy()
        date2i = {d: i for i, d in enumerate(dates.strftime('%Y-%m-%d'))}
        code2j = {c: j for j, c in enumerate(codes)}
        n_read = 0
        for line in open(SRC):
            try:
                o = json.loads(line)
            except Exception:
                continue
            j = code2j.get(o['code'])
            if j is None:
                continue
            n_read += 1
            ii = np.array([date2i.get(b[0], -1) for b in o['bars'][-3000:]], dtype=np.int32)
            vv = np.array([b[1:5] for b in o['bars'][-3000:]], dtype=np.float32)
            k = ii >= 0
            O[ii[k], j], Hi[ii[k], j], Lo[ii[k], j], Cl[ii[k], j] = vv[k].T
        np.savez(CACHE, O=O, Hi=Hi, Lo=Lo, Cl=Cl)
        print('ohlc read', n_read, 'coverage', np.isfinite(O).sum())

    Oa, Ha, La, Ca = O * f, Hi * f, Lo * f, Cl * f

    # ---------- 指数 K 线 ----------
    panel = pd.read_csv(HERE / 'panel.csv', parse_dates=['date']).set_index('date')
    pr = panel['proxy_ret'].reindex(dates).to_numpy(dtype=np.float64)
    c0 = float(panel['proxy_close'].dropna().iloc[0])   # 2016-12-27 的 1733.01

    prev = np.vstack([np.full((1, N), np.nan), Ca[:-1]])
    wprev = np.vstack([np.zeros((1, N), bool), member[:-1]])
    base = np.where(wprev & np.isfinite(prev) & (prev > 0), prev, np.nan)
    ro = Oa / base - 1
    rh = Ha / base - 1
    rl = La / base - 1
    bad = lambda x: np.where(np.abs(x) > 0.5, np.nan, x)      # 异常复权跳变

    def avg(x, t):
        m = wprev[t] & np.isfinite(x[t])
        return float(np.nanmean(x[t, m])) if m.any() else np.nan

    idx = pd.DatetimeIndex(dates)
    i0 = idx.get_loc(pd.Timestamp(START))
    # close 序列（面板口径）
    close = np.full(T, np.nan)
    close[i0] = c0
    for t in range(i0 + 1, T):
        close[t] = close[t - 1] * (1 + pr[t]) if np.isfinite(pr[t]) else close[t - 1]
    op = np.full(T, np.nan); hi = np.full(T, np.nan); lo = np.full(T, np.nan)
    for t in range(i0 + 1, T):
        if not np.isfinite(close[t]):
            continue
        a, b, c = avg(bad(ro), t), avg(bad(rh), t), avg(bad(rl), t)
        op[t] = close[t - 1] * (1 + a)
        hi[t] = close[t - 1] * (1 + b)
        lo[t] = close[t - 1] * (1 + c)
    hi = np.fmax.reduce([hi, op, close])
    lo = np.fmin.reduce([lo, op, close])
    op = np.where(np.isfinite(close), np.where(np.isfinite(op), op, close), np.nan)

    out = pd.DataFrame({'date': idx, 'open': op, 'high': hi, 'low': lo, 'close': close})
    # 交易日历对齐万得微盘（stocks.db 里多出 2021-06-27/2026-08-21/2026-08-31 三天）；
    # 收盘直接取 panel 的 proxy_close（level 口径一致，避免我按 ret 重算的累积漂移）
    out = out[out.date.isin(panel.index)].reset_index(drop=True)
    out = out[out.date >= START].reset_index(drop=True)
    out['close'] = panel['proxy_close'].reindex(out.date).to_numpy()
    out['high'] = out[['high', 'open', 'close']].max(axis=1)
    out['low'] = out[['low', 'open', 'close']].min(axis=1)
    out['amount'] = panel['amt_sum'].reindex(out.date).to_numpy()
    out['n_member'] = panel['n_member'].reindex(out.date).to_numpy()
    out['ret'] = out.close.pct_change()
    for k in (5, 15, 60):
        out[f'ma{k}'] = out.close.rolling(k).mean()
    out['amp'] = (out.high - out.low) / out.close.shift(1)

    # ---------- 校验 ----------
    chk = out.dropna(subset=['open', 'high', 'low', 'close'])
    print('rows', len(out), 'ohlc rows', len(chk))
    print('violations high<max(o,c):', int((chk.high + 1e-9 < chk[['open', 'close']].max(axis=1)).sum()),
          ' low>min(o,c):', int((chk.low - 1e-9 > chk[['open', 'close']].min(axis=1)).sum()))
    print('close 与 panel proxy_close 最大偏差:',
          float(np.nanmax(np.abs(out.close / panel['proxy_close'].reindex(out.date).to_numpy() - 1))))
    print('振幅 amp 中位数 %.2f%%  均值 %.2f%%' % (chk.amp.median() * 100, chk.amp.mean() * 100))
    print('|open-prevclose| 中位数 %.2f%%' % (np.abs(chk.open / chk.close.shift(1) - 1).median() * 100))
    # 与真实（万得）微盘指数对比
    wr = panel['ret'].reindex(out.date)
    mm = pd.DataFrame({'a': out.ret.to_numpy(), 'b': wr.to_numpy()}).dropna()
    print('vs 万得微盘: corr %.4f  n=%d' % (mm.a.corr(mm.b), len(mm)))
    tot = out.close.iloc[-1] / out.close.iloc[0] - 1
    yrs = (out.date.iloc[-1] - out.date.iloc[0]).days / 365.25
    print('区间 %s→%s  累计 %.0f%%  年化 %.1f%%  末值 %.0f'
          % (out.date.iloc[0].date(), out.date.iloc[-1].date(), tot * 100,
             ((1 + tot) ** (1 / yrs) - 1) * 100, out.close.iloc[-1]))
    out.to_csv(OUT, index=False)
    print('saved', OUT)


if __name__ == '__main__':
    main()
