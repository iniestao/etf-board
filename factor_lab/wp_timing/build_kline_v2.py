#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""自编微盘 400（v2）指数 —— 日 K 线（OHLC）
==========================================
与 build_kline.py 完全同一套合成公式，只是换成 v2 成分：
  - 样本 = 沪深全部 5,338 只（含补齐的 991 只），剔除 ST、PIT 总市值选最小 400（members_v2.npz）
  - close 直接取 panel_v2.csv 的 proxy_ret / proxy_close
  - 新增 618 只曾进入 v2 成分的股票 OHLC 从 /tmp/wp_ohlc_v2.ndjson 补进来

输出：wp_kline_v2.csv、ohlc_cache_v2.npz
"""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).parent
LAB = HERE.parent
NEW = Path('/tmp/wp_ohlc_v2_all.ndjson')
OUT = HERE / 'wp_kline_v2.csv'
CACHE = HERE / 'ohlc_cache_v2.npz'
START = '2016-12-27'


def load_ohlc(dates, codes, member):
    """返回 (T,N) 的 O/Hi/Lo/Cl（未复权，新浪价）"""
    T, N = member.shape
    O = np.full((T, N), np.nan, np.float32); Hi = O.copy(); Lo = O.copy(); Cl = O.copy()
    union = np.where(member.any(0))[0]
    pos = {int(j): k for k, j in enumerate(union)}          # 列号 → 压缩列号

    if CACHE.exists():
        z = np.load(CACHE)
        same = ('codes' in z.files) and np.array_equal(z['codes'].astype(str), codes[union])
        if same and z['O'].shape == (T, len(union)):
            print('ohlc cache v2 hit', z['O'].shape)
            return z['O'], z['Hi'], z['Lo'], z['Cl'], union

    # ---- v1 缓存（若存在），按日期/代码对齐 ----
    v1 = HERE / 'ohlc_cache.npz'
    if v1.exists():
        mk = np.load(HERE / 'member_mask.npz', allow_pickle=True)
        d1 = pd.to_datetime(mk['dates']); c1 = mk['codes'].astype(str)
        z1 = np.load(v1)
        r_idx = pd.Index(d1).get_indexer(dates)          # v2 日期在 v1 中的位置
        c_idx = pd.Index(c1).get_indexer(codes[union])   # 压缩列对应的 v1 列
        okr = r_idx >= 0; okc = c_idx >= 0
        cols = np.array([pos[int(j)] for j in union[okc]])
        for k, src in (('O', O), ('Hi', Hi), ('Lo', Lo), ('Cl', Cl)):
            src[np.ix_(okr, cols)] = z1[k][np.ix_(r_idx[okr], c_idx[okc])]
        print('v1 cache merged', okr.sum(), 'dates ×', okc.sum(), 'codes')

    # ---- 新抓的 618 只 ----
    if NEW.exists():
        date2i = {d: i for i, d in enumerate(dates.strftime('%Y-%m-%d'))}
        code2j = {c: pos[int(j)] for c, j in zip(codes, np.arange(N)) if int(j) in pos}
        n_read = 0
        for line in open(NEW):
            try:
                o = json.loads(line)
            except Exception:
                continue
            j = code2j.get(o['code'])
            if j is None:
                continue
            n_read += 1
            bars = o['bars'][-3000:]
            ii = np.array([date2i.get(b[0], -1) for b in bars], np.int32)
            vv = np.array([b[1:5] for b in bars], np.float32)
            k = ii >= 0
            O[ii[k], union[j]], Hi[ii[k], union[j]], Lo[ii[k], union[j]], Cl[ii[k], union[j]] = vv[k].T
        print('new ohlc read', n_read)

    np.savez(CACHE, O=O[:, union], Hi=Hi[:, union], Lo=Lo[:, union], Cl=Cl[:, union], codes=codes[union])
    print('saved', CACHE, O.shape)
    return O[:, union], Hi[:, union], Lo[:, union], Cl[:, union], union


def main():
    mk = np.load(HERE / 'members_v2.npz', allow_pickle=True)
    dates = pd.to_datetime(mk['dates']); codes = mk['codes'].astype(str)
    member = mk['member']; T, N = member.shape
    print(f'mask {T}×{N} {dates[0].date()}~{dates[-1].date()}  {member.sum():,} member-days')

    con = sqlite3.connect(LAB / 'stocks.db')
    d = pd.read_sql("select code,date,close,close_adj from daily where date>='2016-01-01'", con)
    con.close()
    d['date'] = pd.to_datetime(d['date'])
    di = dates.get_indexer(d['date']); ci = pd.Index(codes).get_indexer(d['code'])
    ok = (di >= 0) & (ci >= 0)
    f = np.full((T, N), np.nan, np.float32)
    f[di[ok], ci[ok]] = (d['close_adj'].to_numpy()[ok] / d['close'].to_numpy()[ok])

    O, Hi, Lo, Cl, union = load_ohlc(dates, codes, member)
    # 只保留 union 列计算，省内存
    memu = member[:, union]; fu = f[:, union]
    Ou, Hu, Lu, Cu = O, Hi, Lo, Cl
    Oa, Ha, La, Ca = Ou * fu, Hu * fu, Lu * fu, Cu * fu

    panel = pd.read_csv(HERE / 'panel_v2_full.csv', parse_dates=['date']).set_index('date')
    pr = panel['proxy_ret'].reindex(dates).to_numpy(dtype=np.float64)
    i0 = int(np.where(dates == pd.Timestamp(START))[0][0])
    c0 = float(panel['proxy_close'].loc[START])

    prev = np.vstack([np.full((1, memu.shape[1]), np.nan), Ca[:-1]])
    wprev = np.vstack([np.zeros((1, memu.shape[1]), bool), memu[:-1]])
    base = np.where(wprev & np.isfinite(prev) & (prev > 0), prev, np.nan)
    ro = Oa / base - 1; rh = Ha / base - 1; rl = La / base - 1
    bad = lambda x: np.where(np.abs(x) > 0.5, np.nan, x)
    ro, rh, rl = bad(ro), bad(rh), bad(rl)

    okm = wprev & np.isfinite(prev) & (prev > 0)
    def avg(x, t):
        m = okm[t] & np.isfinite(x[t])
        return float(np.nanmean(x[t, m])) if m.any() else np.nan

    close = np.full(T, np.nan); close[i0] = c0
    for t in range(i0 + 1, T):
        close[t] = close[t - 1] * (1 + pr[t]) if np.isfinite(pr[t]) else close[t - 1]
    op = np.full(T, np.nan); hi = np.full(T, np.nan); lo = np.full(T, np.nan)
    for t in range(i0 + 1, T):
        if not np.isfinite(close[t]):
            continue
        a, b, c = avg(ro, t), avg(rh, t), avg(rl, t)
        op[t] = close[t - 1] * (1 + a)
        hi[t] = close[t - 1] * (1 + b)
        lo[t] = close[t - 1] * (1 + c)
    hi = np.fmax.reduce([hi, op, close])
    lo = np.fmin.reduce([lo, op, close])
    op = np.where(np.isfinite(close), np.where(np.isfinite(op), op, close), np.nan)

    out = pd.DataFrame({'date': dates, 'open': op, 'high': hi, 'low': lo, 'close': close})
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

    chk = out.dropna(subset=['open', 'high', 'low', 'close'])
    print('rows', len(out), 'ohlc rows', len(chk))
    print('violations high<max(o,c):', int((chk.high + 1e-9 < chk[['open', 'close']].max(axis=1)).sum()),
          ' low>min(o,c):', int((chk.low - 1e-9 > chk[['open', 'close']].min(axis=1)).sum()))
    print('close 与 panel proxy_close 最大偏差:',
          float(np.nanmax(np.abs(out.close / panel['proxy_close'].reindex(out.date).to_numpy() - 1))))
    print('振幅 amp 中位数 %.2f%%  均值 %.2f%%' % (chk.amp.median() * 100, chk.amp.mean() * 100))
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
