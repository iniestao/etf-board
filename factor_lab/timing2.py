#!/usr/bin/env python3
"""既然横截面没有 alpha，那时序（择时）到底有没有？

和上一轮那个「vol20 分位减半」不同，这里测的是先验合理的全套时序信号，
而且样本从 2023-07 起，把 2023 年熊市和 2024 年 1 月暴跌都包进来——
上一轮从 2024-01 起测择时，样本里根本没有熊市，等于让择时赤手空拳上场。

标的：全池等权（或只留股票型），没有一丁点选股成分，就是纯 beta。

安慰剂用「循环移位」：把仓位序列整体平移随机位，仓位的均值、换手率、
自相关结构全部保留，只破坏与收益的时序对齐。500 次。
"""
from __future__ import annotations

import sys

import numpy as np
import pandas as pd

sys.path.insert(0, 'factor_lab')
from dedup_test import load, perf  # noqa: E402

COST = 5e-4
BT_START = '2023-07-01'
N_PLACEBO = 500
rng = np.random.default_rng(20261129)


def build(universe='all'):
    close, amt_ma, tradable = load()
    ret1 = close.pct_change(fill_method=None)
    vol = ret1.rolling(20, min_periods=15).std() * np.sqrt(250)
    ok = tradable & close.notna()
    if universe == 'stock':
        ok = ok & (vol >= 0.15)
    mkt = ret1.where(ok).mean(axis=1)
    nav = (1 + mkt.fillna(0)).cumprod()
    return close, mkt, nav, vol, ok


# ------------------------------------------------------------------ 信号
def s_ma(nav, n):
    return (nav > nav.rolling(n, min_periods=max(5, n // 3)).mean()).astype(float)


def s_ts(nav, n):
    return (nav > nav.shift(n)).astype(float)


def s_voltgt(vol, target=0.15):
    return (target / vol).clip(0, 1)


def s_dd(nav, n=250, thr=0.10):
    dd = nav / nav.rolling(n, min_periods=60).max() - 1
    return (dd > -thr).astype(float) * 0.5 + 0.5


def s_breadth(close, ok, n=60):
    up = (close > close.shift(n)) & ok
    n_ok = ok.sum(axis=1).replace(0, np.nan)
    return (up.sum(axis=1) / n_ok).fillna(0.5)


def s_volregime(vol, q=0.8):
    r = vol.rolling(250, min_periods=60).rank(pct=True)
    return pd.Series(np.where(r > q, 0.5, 1.0), index=vol.index)


def bt(mkt, pos, cost=COST):
    p = pos.shift(1).reindex(mkt.index)
    p = p.where(p.notna(), 0.0).clip(0, 1)
    r = p * mkt - (p - p.shift(1)).abs().fillna(0) * cost
    return r.loc[BT_START:].dropna()


def half_tab(r):
    k = [r.index.year, (r.index.month > 6).astype(int)]
    return (1 + r).groupby(k).prod() - 1


def main():
    close, mkt, nav, vol, ok = build('all')
    closeS, mktS, navS, volS, okS = build('stock')
    # 目标波动 / 波动分位要作用于「组合」自身的波动，不是个股的
    mkt_vol = mkt.rolling(20, min_periods=15).std() * np.sqrt(250)
    mkt_volS = mktS.rolling(20, min_periods=15).std() * np.sqrt(250)

    sigs = {
        '买入持有': pd.Series(1.0, index=mkt.index),
        'MA20': s_ma(nav, 20),
        'MA60': s_ma(nav, 60),
        'MA120': s_ma(nav, 120),
        'MA200': s_ma(nav, 200),
        'TSMOM20': s_ts(nav, 20),
        'TSMOM60': s_ts(nav, 60),
        'TSMOM120': s_ts(nav, 120),
        'TSMOM250': s_ts(nav, 250),
        '目标波动15%': s_voltgt(mkt_vol),
        '回撤10%减半': s_dd(nav),
        '宽度>50%': s_breadth(close, ok),
        'vol分位>0.8减半': s_volregime(mkt_vol),
    }

    print('=' * 84)
    print(f'全池等权（含债/货基），{BT_START} → {mkt.index[-1].date()}，'
          f'单边 {COST*1e4:.0f}bp')
    print('=' * 84)
    print(f'{"信号":<16}{"年化":>8}{"波动":>8}{"回撤":>9}{"夏普":>7}'
          f'{"Calmar":>8}{"持仓":>7}{"换手/年":>9}')
    rows = {}
    for nm, pos in sigs.items():
        r = bt(mkt, pos)
        q = perf(r)
        p = pos.shift(1).loc[r.index].fillna(0)
        turn = float((p - p.shift(1)).abs().sum()) / (len(r) / 250)
        rows[nm] = (r, q, float(p.mean()), turn)
        print(f'{nm:<16}{q["年化"]*100:>7.2f}%{q["波动"]*100:>7.2f}%'
              f'{q["最大回撤"]*100:>8.2f}%{q["夏普"]:>7.2f}'
              f'{q["Calmar"]:>8.2f}{p.mean()*100:>6.0f}%{turn:>9.1f}')

    # ---------------------------------------------------------------- 分段
    print('\n' + '=' * 84)
    print('分半年：哪些信号真的避开了 2023H2 和 2024H1 的下跌')
    print('=' * 84)
    show = ['买入持有', 'MA60', 'MA200', 'TSMOM120', '目标波动15%', '回撤10%减半']
    tab = pd.DataFrame({nm: half_tab(rows[nm][0]) for nm in show}) * 100
    tab.index = [f'{k[0]}H{1+k[1]}' for k in tab.index]
    print(tab.round(2).to_string())
    print('\n各信号在该半年的平均仓位（%）：')
    pos_tab = pd.DataFrame({nm: sigs[nm].shift(1).loc[rows[nm][0].index]
                            for nm in show})
    pos_tab = pos_tab.groupby([pos_tab.index.year,
                               (pos_tab.index.month > 6).astype(int)]).mean() * 100
    pos_tab.index = [f'{k[0]}H{1+k[1]}' for k in pos_tab.index]
    print(pos_tab.round(0).to_string())

    # ---------------------------------------------------------------- 安慰剂
    print('\n' + '=' * 84)
    print(f'安慰剂：仓位序列循环移位 {N_PLACEBO} 次（保留均值/换手/自相关，破坏时序对齐）')
    print('=' * 84)
    print(f'{"信号":<16}{"夏普":>7}{"安慰剂中位":>11}{"安慰剂90%":>10}{"最大":>7}{"分位":>7}')
    for nm in ('MA20', 'MA60', 'MA120', 'MA200', 'TSMOM60', 'TSMOM120',
               'TSMOM250', '目标波动15%', '回撤10%减半', 'vol分位>0.8减半'):
        pos = sigs[nm]
        v = pos.reindex(mkt.index).fillna(0).to_numpy()
        sh = []
        rg = np.random.default_rng(20261129)   # 每个信号独立同种子，可复现
        for _ in range(N_PLACEBO):
            k = int(rg.integers(30, len(v) - 30))
            sp = pd.Series(np.roll(v, k), index=mkt.index)
            sh.append(perf(bt(mkt, sp))['夏普'])
        sh = np.array(sh)
        s = rows[nm][1]['夏普']
        print(f'{nm:<16}{s:>7.2f}{np.median(sh):>11.2f}'
              f'{np.percentile(sh,90):>10.2f}{sh.max():>7.2f}'
              f'{(sh<s).mean()*100:>6.0f}%')

    # ---------------------------------------------------------------- 关键日
    print('\n' + '=' * 84)
    print('关键窗口的实际仓位（MA60 / MA200 / TSMOM120）')
    print('=' * 84)
    win = [('2024-01-02', '2024-02-08', '2024年1月暴跌'),
           ('2024-09-20', '2024-10-10', '924 行情'),
           ('2025-04-01', '2025-05-01', '2025年4月调整'),
           ('2026-06-01', '2026-11-11', '2026 下半年')]
    for lo, hi, tag in win:
        sub = {nm: sigs[nm].shift(1).loc[lo:hi].mean() * 100
               for nm in ('MA60', 'MA200', 'TSMOM120')}
        r = bt(mkt, sigs['买入持有']).loc[lo:hi]
        print(f'  {tag:<14} 买入持有 {(1+r).prod()-1:>7.2%}   '
              + '  '.join(f'{k} {v:.0f}%' for k, v in sub.items()))

    # ---------------------------------------------------------------- 股票池
    print('\n' + '=' * 84)
    print('只留股票型（年化波动 ≥15%）：剔掉债/货基后的对照')
    print('=' * 84)
    print(f'{"信号":<16}{"年化":>8}{"回撤":>9}{"夏普":>7}{"持仓":>7}')
    for nm, f in (('买入持有', None), ('MA60', s_ma), ('MA120', s_ma),
                  ('TSMOM120', s_ts), ('目标波动15%', None)):
        if f is s_ma:
            pos = s_ma(navS, int(nm[2:]))
        elif f is s_ts:
            pos = s_ts(navS, int(nm[6:]))
        elif nm == '目标波动15%':
            pos = s_voltgt(mkt_volS)
        else:
            pos = pd.Series(1.0, index=mktS.index)
        r = bt(mktS, pos)
        q = perf(r)
        p = pos.shift(1).loc[r.index].fillna(0)
        print(f'{nm:<16}{q["年化"]*100:>7.2f}%{q["最大回撤"]*100:>8.2f}%'
              f'{q["夏普"]:>7.2f}{p.mean()*100:>6.0f}%')


if __name__ == '__main__':
    main()
