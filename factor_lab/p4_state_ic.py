#!/usr/bin/env python3
"""P4-3：横截面动量 / β 因子，在**不同状态下**的 IC

P4-2 的 T2 测的是**市场自身的时序动量**（过去 60 日涨 → 未来涨？），
结论是反转（r60×ER 系数 −0.0195，t=−1.66）。但用户说的「牛市干动量最强」
指的是**横截面**：在 ETF 之间挑过去涨得最猛的那只。这是两件事，不能混。

P3 已在**全样本**上证伪了横截面动量（257 个因子无一成立，有效维度 3.3）。
但「分状态」是 P3 没做的：也许全样本被熊市拖累，牛市里动量其实有效？

本文按状态分组算 rank IC，直接回答这一条。
    IC = 因子值 与 未来 20 日收益 的 Spearman 相关（截面）
    分状态统计 IC 均值 / t 值 / 胜率

同时检验三个因子：
    mom60   过去 60 日收益（横截面动量）
    mom20   过去 20 日收益（短动量）
    beta120 对宽基等权的 120 日 β（用户说的高 β）

以及一个**β 中性化后的 mom60**（剔除"高动量=高β"的混淆）：
    mom60_resid = mom60 − β×(市场过去60日)
若 mom60 的 IC 在 β 中性化后消失，说明"动量"只是"高 β"的代理。

输出 out_tl/p4_state_ic.csv
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).parent))
import tl_core as C

OUT = C.OUT
NAME = {-1: '熊', 0: '震荡', 1: '牛'}
FWD = 20          # 未来 20 日
NW = 4            # 周频重叠 20 日 → lag 4


def eff_ratio(mnav: pd.Series, n: int = 60) -> pd.Series:
    net = (mnav - mnav.shift(n)).abs()
    path = mnav.diff().abs().rolling(n, min_periods=n).sum()
    return (net / path.replace(0, np.nan)).clip(0, 1)


def weekly(idx):
    s = pd.Series(idx, index=idx)
    return pd.DatetimeIndex(s.groupby([idx.year, idx.isocalendar().week]).last().values)


def newey_t(x: pd.Series, lag: int = NW) -> tuple[float, float]:
    """单变量均值的 Newey-West t 值。"""
    x = x.dropna()
    if len(x) < 10:
        return np.nan, np.nan
    mu = x.mean()
    e = x - mu
    n = len(e)
    g0 = (e ** 2).mean()
    var = g0
    for k in range(1, lag + 1):
        w = 1 - k / (lag + 1)
        var += 2 * w * (e.iloc[k:].values * e.iloc[:-k].values).mean()
    se = np.sqrt(max(var, 1e-12) / n)
    return mu, mu / se


def main() -> None:
    b = C.load_book('2013-01-01')
    rt = b.ret(1)
    broad = b.cls[b.cls == 'broad'].index
    tb = b.tradable[broad].fillna(False).astype(bool)
    mkt = rt[broad].where(tb).mean(axis=1, skipna=True)
    mkt = mkt.where(tb.sum(axis=1) >= 3)
    mnav = (1 + mkt.fillna(0)).cumprod()

    # 事前状态
    r60m = mnav / mnav.shift(60) - 1
    er = eff_ratio(mnav, 60)
    er_hi = er.rolling(250, min_periods=120).quantile(.67)
    st = pd.Series(0, index=mnav.index)
    st[(er > er_hi) & (r60m > 0)] = 1
    st[(er > er_hi) & (r60m < 0)] = -1
    state = st

    # 池：A 股，去重后按月算 IC（月频，避免周频重叠过重）
    cn = b.cls[b.cls.isin(['broad', 'style', 'sector'])].index
    wk = weekly(b.dates)
    # 因子
    r60 = b.close.pct_change(60, fill_method=None)
    r20 = b.close.pct_change(20, fill_method=None)
    mnav_r60 = mnav / mnav.shift(60) - 1

    # 滚动 β
    cov = rt[cn].rolling(120, min_periods=60).cov(mkt)
    var = mkt.rolling(120, min_periods=60).var()
    beta = cov.div(var, axis=0)

    fwd = b.close.shift(-FWD) / b.close - 1

    rows = []
    for t in wk:
        if t not in b.close.index:
            continue
        s = state.get(t, np.nan)
        if pd.isna(s):
            continue
        liq = b.amt_ma.loc[t]
        ok = (liq > 3e7) & fwd.loc[t].notna() if t in fwd.index else None
        if ok is None:
            continue
        ok = ok.reindex(cn).fillna(False)
        if ok.sum() < 25:
            continue
        # 去重
        codes = cn[ok]
        ded = pd.DataFrame({'code': codes,
                            'idx': [b.idx.get(c, '') for c in codes],
                            'liq': liq[codes].values})
        ded = ded.sort_values('liq', ascending=False).drop_duplicates('idx')
        codes = pd.Index(ded.code.values)
        if len(codes) < 20:
            continue

        y = fwd.loc[t, codes]
        fac = {
            'mom60': r60.loc[t, codes],
            'mom20': r20.loc[t, codes],
            'beta120': beta.loc[t, codes],
        }
        # β 中性化动量
        bb = beta.loc[t, codes]
        fac['mom60_β中性'] = fac['mom60'] - bb * mnav_r60.get(t, np.nan)

        for k, v in fac.items():
            vv = v.replace([np.inf, -np.inf], np.nan)
            ok2 = vv.notna() & y.notna()
            if ok2.sum() < 15:
                continue
            ic = vv[ok2].rank().corr(y[ok2].rank())
            rows.append(dict(date=t, state=s, factor=k, ic=ic, n=int(ok2.sum())))

    R = pd.DataFrame(rows)
    print(f'IC 观测 {len(R)} 条，覆盖 {R.date.nunique()} 个周频截面\n')

    print('=' * 78)
    print('分状态 rank IC（未来 20 日）')
    print('=' * 78)
    out = []
    for k in ['mom60', 'mom20', 'beta120', 'mom60_β中性']:
        for s in [-1, 0, 1, 9]:
            sub = R[(R.factor == k) & ((R.state == s) if s != 9 else True)]
            if len(sub) < 20:
                continue
            mu, t = newey_t(sub.ic, NW)
            out.append(dict(因子=k, 状态=NAME.get(s, '全样本'), n=len(sub),
                            IC均值=mu, NW_t=t, IC胜率=(sub.ic > 0).mean(),
                            IC标准差=sub.ic.std()))
    O = pd.DataFrame(out)
    print(O.round(4).to_string(index=False))
    print()
    print('  判读：|IC| < 0.03 且 |t| < 2 就是没有信息。')
    print('       A 股 ETF 的横截面有效维度只有 3.3，IC 天然上不去。')
    O.to_csv(OUT / 'p4_state_ic.csv', index=False)

    # 多空分位收益：每个状态下，因子最高 1/5 vs 最低 1/5
    print()
    print('=' * 78)
    print('分状态 多空组合（每期因子前 20% 减后 20%，未来 20 日）')
    print('=' * 78)
    rows2 = []
    # 重新算，需要因子原值 → 直接在这里重跑一遍更省事
    ls = []
    for t in wk:
        if t not in b.close.index:
            continue
        s = state.get(t, np.nan)
        if pd.isna(s):
            continue
        liq = b.amt_ma.loc[t]
        ok = ((liq > 3e7) & fwd.loc[t].notna()).reindex(cn).fillna(False)
        if ok.sum() < 25:
            continue
        codes = cn[ok]
        ded = pd.DataFrame({'code': codes,
                            'idx': [b.idx.get(c, '') for c in codes],
                            'liq': liq[codes].values})
        ded = ded.sort_values('liq', ascending=False).drop_duplicates('idx')
        codes = pd.Index(ded.code.values)
        if len(codes) < 20:
            continue
        y = fwd.loc[t, codes]
        for k, v in [('mom60', r60.loc[t, codes]), ('beta120', beta.loc[t, codes])]:
            vv = v.replace([np.inf, -np.inf], np.nan)
            ok2 = vv.notna() & y.notna()
            if ok2.sum() < 15:
                continue
            v2, y2 = vv[ok2], y[ok2]
            k5 = max(3, len(v2) // 5)
            hi = v2.nlargest(k5).index
            lo = v2.nsmallest(k5).index
            ls.append(dict(date=t, state=s, factor=k,
                           spread=y2[hi].mean() - y2[lo].mean()))
    L = pd.DataFrame(ls)
    o2 = []
    for k in ['mom60', 'beta120']:
        for s in [-1, 0, 1, 9]:
            sub = L[(L.factor == k) & ((L.state == s) if s != 9 else True)]
            if len(sub) < 20:
                continue
            mu, t = newey_t(sub.spread, NW)
            o2.append(dict(因子=k, 状态=NAME.get(s, '全样本'), n=len(sub),
                           多空均值20日=mu, NW_t=t, 胜率=(sub.spread > 0).mean()))
    O2 = pd.DataFrame(o2)
    print(O2.round(4).to_string(index=False))
    print('\n  → 20 日多空均值若无量级优势且 t<2，就是噪声。')
    O2.to_csv(OUT / 'p4_state_ls.csv', index=False)
    L.to_csv(OUT / 'p4_state_ls_raw.csv', index=False)


if __name__ == '__main__':
    main()
