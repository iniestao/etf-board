#!/usr/bin/env python3
"""P4-4：把用户的框架完整跑一遍

前面三个脚本拆开了零件，这里装回去：
    月末判状态 → 牛市买 β 最高 / 动量最强 → 震荡等权 → 熊市空仓或买低 β

必须拆成两层看，否则永远说不清是"状态择时"的功劳还是"选标的"的功劳：
    纯状态择时   牛/震荡满仓等权，熊空仓        ← 状态值不值钱
    状态+选标的  牛换高 β，熊换低 β             ← 换标的还额外加分吗

Part 1  状态 → 左尾概率（P3 结论是"降回撤不增收益"，价值应在左尾）
Part 2  六种配置同期对比，含成本

输出 out_tl/p4_state_perf.csv / p4_tail.csv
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
COST = 5e-4


def eff_ratio(mnav, n=60):
    net = (mnav - mnav.shift(n)).abs()
    path = mnav.diff().abs().rolling(n, min_periods=n).sum()
    return (net / path.replace(0, np.nan)).clip(0, 1)


def month_ends(idx):
    s = pd.Series(idx, index=idx)
    return pd.DatetimeIndex(s.groupby([idx.year, idx.month]).last().values)


def main() -> None:
    b = C.load_book('2013-01-01')
    rt = b.ret(1)
    broad = b.cls[b.cls == 'broad'].index
    tb = b.tradable[broad].fillna(False).astype(bool)
    mkt = rt[broad].where(tb).mean(axis=1, skipna=True)
    mkt = mkt.where(tb.sum(axis=1) >= 3)
    mnav = (1 + mkt.fillna(0)).cumprod()

    # ---------- 事前状态 ----------
    r60m = mnav / mnav.shift(60) - 1
    er = eff_ratio(mnav, 60)
    er_hi = er.rolling(250, min_periods=120).quantile(.67)
    state = pd.Series(0, index=mnav.index)
    state[(er > er_hi) & (r60m > 0)] = 1
    state[(er > er_hi) & (r60m < 0)] = -1
    ma200 = mnav.rolling(200, min_periods=200).mean()

    # ---------- Part 1：左尾 ----------
    print('=' * 78)
    print('Part 1  状态 → 未来 60 日收益的**左尾**（均值可能一样，尾巴不一样）')
    print('=' * 78)
    fwd60 = mnav.shift(-60) / mnav - 1
    rows = []
    for s in [-1, 0, 1]:
        x = fwd60[state == s].dropna()
        rows.append(dict(状态=NAME[s], n=len(x), 均值=x.mean(), 中位=x.median(),
                         标准差=x.std(), P跌10=(x < -.10).mean(),
                         P跌20=(x < -.20).mean(), q05=x.quantile(.05),
                         最差=x.min(), 最好=x.max()))
    # 对照：SMA200 二态
    for lab, mask in [('线上(SMA200)', mnav > ma200), ('线下(SMA200)', mnav <= ma200)]:
        x = fwd60[mask].dropna()
        rows.append(dict(状态=lab, n=len(x), 均值=x.mean(), 中位=x.median(),
                         标准差=x.std(), P跌10=(x < -.10).mean(),
                         P跌20=(x < -.20).mean(), q05=x.quantile(.05),
                         最差=x.min(), 最好=x.max()))
    T = pd.DataFrame(rows)
    print(T.round(4).to_string(index=False))
    print()
    print('  → 若三态的均值几乎一样，但 P跌10 差异明显，说明状态只值"保险"钱。')
    print('  → 若 SMA200 两态的左尾差异比三态更干净，说明把状态分细是在丢信息。')
    T.to_csv(OUT / 'p4_tail.csv', index=False)

    # ---------- Part 2：回测 ----------
    print()
    print('=' * 78)
    print('Part 2  六种配置同期对比（A 股池，月频，单边 5bp，2016-01 起）')
    print('=' * 78)

    cn = b.cls[b.cls.isin(['broad', 'style', 'sector'])].index
    r60 = b.close.pct_change(60, fill_method=None)
    cov = rt[cn].rolling(120, min_periods=60).cov(mkt)
    var = mkt.rolling(120, min_periods=60).var()
    beta = cov.div(var, axis=0)

    me = month_ends(b.dates)
    me = me[me >= pd.Timestamp('2016-01-01')]

    def pick(t, factor, n=5, low=False):
        liq = b.amt_ma.loc[t]
        ok = ((liq > 3e7) & factor.loc[t].notna()).reindex(cn).fillna(False)
        if ok.sum() < 10:
            return None
        codes = cn[ok]
        ded = pd.DataFrame({'code': codes,'idx': [b.idx.get(c, '') for c in codes],
                            'liq': liq[codes].values})
        ded = ded.sort_values('liq', ascending=False).drop_duplicates('idx')
        codes = pd.Index(ded.code.values)
        v = factor.loc[t, codes].dropna()
        if len(v) < n:
            return None
        sel = v.nsmallest(n).index if low else v.nlargest(n).index
        return sel

    def ew(t):
        liq = b.amt_ma.loc[t]
        ok = (liq > 3e7).reindex(cn).fillna(False)
        codes = cn[ok]
        ded = pd.DataFrame({'code': codes,'idx': [b.idx.get(c, '') for c in codes],
                            'liq': liq[codes].values})
        ded = ded.sort_values('liq', ascending=False).drop_duplicates('idx')
        return pd.Index(ded.code.values)

    tgt = {k: pd.DataFrame(0.0, index=me, columns=b.codes) for k in
           ['EW', 'SMA200', 'ST_EW', 'ST_BETA', 'ST_MOM', 'ST_LOWB']}
    for t in me:
        s = state.get(t, np.nan)
        sma_on = bool(mnav.get(t, np.nan) > ma200.get(t, np.nan)) if pd.notna(ma200.get(t, np.nan)) else False

        u = ew(t)
        if len(u):
            tgt['EW'].loc[t, u] = 1.0 / len(u)

        if sma_on and len(u):
            tgt['SMA200'].loc[t, u] = 1.0 / len(u)

        # 纯状态择时：熊空仓，其余等权
        if s != -1 and len(u):
            tgt['ST_EW'].loc[t, u] = 1.0 / len(u)

        # 状态 + 选标的：牛→高β，震荡→等权，熊→空仓
        if s == 1:
            sel = pick(t, beta, 5)
            if sel is not None:
                tgt['ST_BETA'].loc[t, sel] = 1.0 / len(sel)
        elif s == 0 and len(u):
            tgt['ST_BETA'].loc[t, u] = 1.0 / len(u)

        if s == 1:
            sel = pick(t, r60, 5)
            if sel is not None:
                tgt['ST_MOM'].loc[t, sel] = 1.0 / len(sel)
        elif s == 0 and len(u):
            tgt['ST_MOM'].loc[t, u] = 1.0 / len(u)

        # 牛高β / 震荡等权 / 熊低β（反转思路，试探）
        if s == 1:
            sel = pick(t, beta, 5)
        elif s == -1:
            sel = pick(t, beta, 5, low=True)
        else:
            sel = None
        if sel is not None:
            tgt['ST_LOWB'].loc[t, sel] = 1.0 / len(sel)
        elif s == 0 and len(u):
            tgt['ST_LOWB'].loc[t, u] = 1.0 / len(u)

    res = {}
    for k, tg in tgt.items():
        nav = C.run_bt(tg, b, cost=COST)
        nav = nav.loc[nav.index >= me[0]]
        r = C.to_rets(nav)
        p = C.perf(r, nav)
        res[k] = dict(年化=p['年化'], 最大回撤=p['最大回撤'], 波动=p['波动'],
                      夏普=p['夏普'], Calmar=p['Calmar'],
                      持仓天数=(tg.sum(axis=1) > 0).mean())
        print(f'  {k:<10} 年化 {p["年化"]:6.2%}  回撤 {p["最大回撤"]:7.2%}  '
              f'波动 {p["波动"]:6.2%}  夏普 {p["夏普"]:5.3f}  Calmar {p["Calmar"]:5.3f}')
        res[k]['nav'] = nav
    P = pd.DataFrame({k: {kk: vv for kk, vv in v.items() if kk != 'nav'}
                      for k, v in res.items()}).T
    P.to_csv(OUT / 'p4_state_perf.csv')

    # 净值对齐导出，供画图
    NAV = pd.DataFrame({k: v['nav'] for k, v in res.items()})
    NAV.to_csv(OUT / 'p4_state_nav.csv')

    print()
    print('  关键对照：')
    print('    ST_EW  vs  EW      = 状态择时（只是熊市空仓）的净效果')
    print('    ST_BETA vs ST_EW   = 换标的（高β）还额外加分吗')
    print('    ST_MOM vs ST_EW    = 换标的（动量）还额外加分吗')
    print()
    d1 = res['ST_EW']['夏普'] - res['EW']['夏普']
    d2 = res['ST_BETA']['夏普'] - res['ST_EW']['夏普']
    d3 = res['ST_MOM']['夏普'] - res['ST_EW']['夏普']
    print(f'    状态择时贡献 Δ夏普 = {d1:+.3f}')
    print(f'    高β选标贡献 Δ夏普 = {d2:+.3f}')
    print(f'    动量选标贡献 Δ夏普 = {d3:+.3f}')


if __name__ == '__main__':
    main()
