#!/usr/bin/env python3
"""tl_p1：基准体系（校准引擎 + 定义公平对手）

为什么基准要这么多
------------------
上一轮我拿「全池等权 + MA200」当结论，被指出"对照组选错"。agents-quant 的
判别式是：改进必须同时赢过 **同宇宙等权** 和 **逆波动零信号**，否则提升来自
分散而不是信号。所以这里把对手全部摆出来。

两种「仓位」口径必须分开
------------------------
上一轮的择时是「在等权组合上加减仓」——不换标的，只缩放 β。实盘执行时确实
不需要动篮子，成本只有 |Δβ|。但本引擎每次满仓都会按当日 universe 重新等权，
新 ETF 上市就换标的，成本结构完全不同。所以这里两套都跑：

  β 型（L1b）  固定底仓篮子，只调 β        ← 上一轮的口径
  权重型（L3） 每次调仓重新等权全宇宙      ← 本引擎默认

MA200d_beta 与 MA200d 的差就是「换标的」这件事本身的代价。

基准清单
--------
  S300       沪深300 单只满仓         市场参照
  B0         全宇宙等权（月频）         "瞎买所有 ETF"
  B0d        全宇宙等权（日频再平衡）    日频再平衡的损耗
  B1         六簇等权（簇内去重）      **主基准**：不择时的最优分散配置
  B1v        六簇逆波动              ⚠ 会变成"买债"，波动仅 4%，暴露风险平价陷阱
  B2         波动最低 20 只 1/σ       零信号对照
  B2v        全宇宙 1/σ               零信号对照
  MA200d_beta β 型日频判断（上一轮口径）
  MA200d      权重型日频判断
  MA200m      权重型月末判断（上一轮方案）
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import tl_core as T   # noqa: E402

MIN_AMT = 1e7
COST = 5e-4
START_A = '2013-08-01'
START_B = '2016-01-01'
END = '2026-11-10'


def month_ends(dates) -> list[pd.Timestamp]:
    s = pd.Series(dates, index=dates)
    return [pd.Timestamp(d) for d in s.groupby([dates.year, dates.month]).max().values]


def univ(book, t) -> pd.Index:
    ok = book.tradable.loc[t]
    return ok[ok].index


# ------------------------------------------------------------------ 基准
def s300(book, rebs):
    rows = {}
    for t in rebs:
        if '510300' in book.close.columns and book.tradable.loc[t].get('510300', False):
            rows[t] = pd.Series({'510300': 1.0})
    return pd.DataFrame(rows).T


def b0_ew(book, rebs):
    return pd.DataFrame({t: T.ew_weights(univ(book, t)) for t in rebs}).T


def b0_daily(book, dates):
    rows = {}
    for t in dates:
        cs = univ(book, t)
        if len(cs):
            rows[t] = T.ew_weights(cs)
    return pd.DataFrame(rows).T


def b1_cluster_ew(book, rebs):
    """六簇等权：簇内去重后等权，簇间等权（每簇 1/C）。"""
    rows = {}
    for t in rebs:
        cu = {c: v for c, v in T.cluster_universe(book, t, MIN_AMT).items() if len(v)}
        if not cu:
            continue
        w = {}
        for c, cs in cu.items():
            for k, v in T.ew_weights(cs).items():
                w[k] = v / len(cu)
        rows[t] = pd.Series(w)
    return pd.DataFrame(rows).T


def b1_cluster_ivol(book, rebs, win=60):
    rows = {}
    for t in rebs:
        cu = {c: v for c, v in T.cluster_universe(book, t, MIN_AMT).items() if len(v)}
        if not cu:
            continue
        i = book.dates.get_loc(t)
        ret = book.close.iloc[max(0, i - win):i].pct_change(fill_method=None)
        sig = pd.Series({c: ret[list(cs)].mean(axis=1).std() for c, cs in cu.items()})
        sig = sig.replace(0, np.nan).dropna()
        if sig.empty:
            continue
        cw = (1 / sig) / (1 / sig).sum()
        w = {}
        for c, cs in cu.items():
            if c not in cw.index:
                continue
            for k, v in T.ew_weights(cs).items():
                w[k] = v * cw[c]
        rows[t] = pd.Series(w)
    return pd.DataFrame(rows).T


def b2_lowvol(book, rebs, k=20, win=60):
    rows = {}
    for t in rebs:
        cs = univ(book, t)
        if len(cs) < k:
            rows[t] = T.ivol_weights(book, t, cs, win)
            continue
        i = book.dates.get_loc(t)
        v = book.close.iloc[max(0, i - win):i].pct_change(fill_method=None)[list(cs)].std()
        rows[t] = T.ivol_weights(book, t, v.dropna().nsmallest(k).index, win)
    return pd.DataFrame(rows).T


def b2_ivol_all(book, rebs, win=60):
    rows = {}
    for t in rebs:
        rows[t] = T.ivol_weights(book, t, univ(book, t), win)
    return pd.DataFrame(rows).T


def beta_target(book, dates, base, on: pd.Series) -> pd.DataFrame:
    """β 型：固定底仓（月末更新的 B0 权重），每个交易日只缩放 β∈{0,1}。

    这样仓位切换不换标的，成本只有 |Δβ|，与上一轮口径一致。
    """
    bdates = list(base.index)
    rows = {}
    cur = None
    k = 0
    for t in dates:
        while k < len(bdates) and bdates[k] <= t:
            cur = base.iloc[k]
            k += 1
        if cur is None:
            continue
        w = cur.dropna()
        if on.get(t, False):
            rows[t] = w
    return pd.DataFrame(rows).T


def ma_signal(book, dates, nav: pd.Series, n: int) -> pd.Series:
    ma = nav.rolling(n, min_periods=max(5, n // 3)).mean()
    return (nav > ma).reindex(dates).fillna(False)


def legacy_ma(book, dates, n=200, cost=COST) -> pd.Series:
    """完全复现上一轮 timing2.py 的口径：日频等权 mkt + 日频 0/1 仓位。"""
    ret1 = book.close.pct_change(fill_method=None)
    ok = book.tradable & book.close.notna()
    mkt = ret1.where(ok).mean(axis=1)
    nav = (1 + mkt.fillna(0)).cumprod()
    pos = ma_signal(book, mkt.index, nav, n).astype(float)
    p = pos.shift(1).reindex(mkt.index).fillna(0)
    r = p * mkt - (p - p.shift(1)).abs().fillna(0) * cost
    r = r[r.index >= pd.Timestamp(dates[0])]
    return (1 + r.fillna(0)).cumprod()


# ------------------------------------------------------------------ 主流程
def run(start: str, tag: str):
    book = T.load_book(min_amt=MIN_AMT, min_age=120)
    dates = book.dates[(book.dates >= start) & (book.dates <= END)]
    rebs = month_ends(dates)
    print(f'\n{"="*84}\n[{tag}] {rebs[0].date()} → {rebs[-1].date()}  '
          f'{len(rebs)} 个调仓日 / {len(dates)} 个交易日\n{"="*84}')

    tg, navs, extra = {}, {}, {}
    tg['S300'] = s300(book, rebs)
    tg['B0_全宇宙等权'] = b0_ew(book, rebs)
    tg['B0d_日频等权'] = b0_daily(book, dates)
    tg['B1_六簇等权'] = b1_cluster_ew(book, rebs)
    tg['B1v_六簇逆波动'] = b1_cluster_ivol(book, rebs)
    tg['B2_低波20只'] = b2_lowvol(book, rebs)
    tg['B2v_全宇宙逆波动'] = b2_ivol_all(book, rebs)

    nav0 = T.run_bt(tg['B0_全宇宙等权'], book, COST)
    on200d = ma_signal(book, dates, nav0, 200)
    on200m = ma_signal(book, month_ends(dates), nav0, 200).reindex(dates).ffill().fillna(False)

    tg['MA200d_beta'] = beta_target(book, dates, tg['B0_全宇宙等权'], on200d)
    tg['MA200d'] = beta_target(book, dates, tg['B0_全宇宙等权'], on200d)
    # 权重型：每次调仓重新等权全宇宙
    tg['MA200m'] = pd.DataFrame(
        {t: T.ew_weights(univ(book, t)) * (1.0 if on200m.get(t, False) else 0.0)
         for t in rebs}).T

    for k, t_ in tg.items():
        if t_.empty:
            continue
        nav = T.run_bt(t_, book, COST)
        nav = nav[nav.index >= pd.Timestamp(start)]
        navs[k] = nav / nav.iloc[0]

    navs['MA200_旧口径'] = legacy_ma(book, dates, 200)

    rows = []
    for k, nav in navs.items():
        r = T.to_rets(nav)
        p = T.perf(r)
        if not p:
            continue
        p['策略'] = k
        p['平均仓位'] = float(pd.Series(
            [1.0 if x else 0.0 for x in on200d.reindex(nav.index).fillna(False)]
        ).mean()) if 'MA' in k else 1.0
        rows.append(p)

    R = pd.DataFrame(rows).set_index('策略')
    cols = ['年化', '波动', '最大回撤', '夏普', 'Calmar', '月胜率', 't值']
    show = R[cols].copy()
    for c in ('年化', '波动', '最大回撤', '月胜率'):
        show[c] = (show[c] * 100).round(2)
    for c in ('夏普', 'Calmar', 't值'):
        show[c] = show[c].round(2)
    print(show.to_string())
    R.to_csv(T.OUT / f'p1_{tag}.csv', encoding='utf-8-sig')

    H = pd.DataFrame({k: T.half_tab(T.to_rets(v)) for k, v in navs.items()}) * 100
    H.index = [f'{y}H{1 + h}' for y, h in H.index]
    print('\n分半年：')
    print(H.round(2).to_string())
    H.to_csv(T.OUT / f'p1_{tag}_half.csv', encoding='utf-8-sig')
    return R, navs


if __name__ == '__main__':
    R1, N1 = run(START_A, 'A_2013')
    R2, N2 = run(START_B, 'B_2016')
    pd.DataFrame(N1).to_csv(T.OUT / 'p1_nav_A.csv', encoding='utf-8-sig')
    pd.DataFrame(N2).to_csv(T.OUT / 'p1_nav_B.csv', encoding='utf-8-sig')
