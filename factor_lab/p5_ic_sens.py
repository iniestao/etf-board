#!/usr/bin/env python3
"""P5-3：分状态 IC 的参数敏感性

上一轮的核心否定结论有两个：
    「牛市里动量 IC ≈ 0」
    「熊市里动量 IC 显著为负」
两者都只用了一组参数：动量 60 日、未来 20 日、状态用 ER67。

这里扫三维：
    动量窗口   20 / 40 / 60 / 120 / 250
    未来窗口   5 / 10 / 20 / 40 / 60
    状态定义   er67（ER 67 分位 + r60）/ ma200（线上/线下）/ z60（趋势 t 值）

共 5×5×3 = 75 组 × 3 个状态，看 IC 的符号和量级在参数空间里是否稳定。

若「牛市 IC」在 75 组里有一半显著为正 → 上一轮结论错，动量在牛市里是有效的。
若 90% 以上都压在 0 附近 → 结论稳健。

输出 out_tl/p5_ic_sens.csv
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


def eff_ratio(p, n):
    net = (p - p.shift(n)).abs()
    path = p.diff().abs().rolling(n, min_periods=n).sum()
    return (net / path.replace(0, np.nan)).clip(0, 1)


def weekly(idx):
    s = pd.Series(idx, index=idx)
    return pd.DatetimeIndex(s.groupby([idx.year, idx.isocalendar().week]).last().values)


def nw_t(x: pd.Series, lag: int = 4):
    x = x.dropna()
    if len(x) < 12:
        return np.nan, np.nan, len(x)
    mu = x.mean()
    e = (x - mu).values
    n = len(e)
    var = (e ** 2).mean()
    for k in range(1, lag + 1):
        var += 2 * (1 - k / (lag + 1)) * (e[k:] * e[:-k]).mean()
    se = np.sqrt(max(var, 1e-12) / n)
    return mu, mu / se, n


def main() -> None:
    b = C.load_book('2013-01-01')
    rt = b.ret(1)
    broad = b.cls[b.cls == 'broad'].index
    tb = b.tradable[broad].fillna(False).astype(bool)
    mkt = rt[broad].where(tb).mean(axis=1, skipna=True).where(tb.sum(axis=1) >= 3)
    mnav = (1 + mkt.fillna(0)).cumprod()
    wk = weekly(b.dates)

    # 三种状态定义
    r60m = mnav / mnav.shift(60) - 1
    er = eff_ratio(mnav, 60)
    er_hi = er.rolling(250, min_periods=120).quantile(.67)
    ma200 = mnav.rolling(200, min_periods=200).mean()
    vol60 = mkt.rolling(60, min_periods=40).std() * np.sqrt(60)
    z60 = r60m / vol60.replace(0, np.nan)

    S = {}
    s = pd.Series(0, index=mnav.index, dtype=int)
    s[(er > er_hi) & (r60m > 0)] = 1
    s[(er > er_hi) & (r60m < 0)] = -1
    S['er67'] = s
    S['ma200'] = pd.Series(np.where(mnav > ma200, 1, -1), index=mnav.index, dtype=int)
    s2 = pd.Series(0, index=mnav.index, dtype=int)
    s2[z60 > 1] = 1
    s2[z60 < -1] = -1
    S['z60'] = s2

    cn = b.cls[b.cls.isin(['broad', 'style', 'sector'])].index
    MOM = {w: b.close.pct_change(w, fill_method=None) for w in (20, 40, 60, 120, 250)}
    FWD = {h: b.close.shift(-h) / b.close - 1 for h in (5, 10, 20, 40, 60)}

    # 预建每个周频截面的去重宇宙（流动性一次算好）
    def uni(t):
        liq = b.amt_ma.loc[t]
        ok = (liq > 3e7).reindex(cn).fillna(False)
        codes = cn[ok]
        if not len(codes):
            return pd.Index([])
        ded = pd.DataFrame({'code': codes, 'idx': [b.idx.get(c, '') for c in codes],
                            'liq': liq[codes].values})
        ded = ded.sort_values('liq', ascending=False).drop_duplicates('idx')
        return pd.Index(ded.code.values)

    U = {t: uni(t) for t in wk if t in b.close.index}
    print(f'周频截面 {len(U)} 个')

    rows = []
    for wn, mom in MOM.items():
        for hn, fwd in FWD.items():
            recs = []
            for t, codes in U.items():
                if len(codes) < 20:
                    continue
                x = mom.loc[t, codes].replace([np.inf, -np.inf], np.nan)
                y = fwd.loc[t, codes]
                ok = x.notna() & y.notna()
                if ok.sum() < 15:
                    continue
                ic = x[ok].rank().corr(y[ok].rank())
                if pd.isna(ic):
                    continue
                recs.append((t, ic))
            if len(recs) < 100:
                continue
            R = pd.DataFrame(recs, columns=['date', 'ic']).set_index('date')
            for sn, st in S.items():
                sub = R.join(st.rename('s'), how='inner')
                for sv in (-1, 0, 1):
                    x = sub.ic[sub.s == sv]
                    mu, tv, n = nw_t(x)
                    if np.isnan(mu) or n < 20:
                        continue
                    rows.append(dict(动量窗口=wn, 未来窗口=hn, 状态定义=sn,
                                     状态=NAME[sv], n=n, IC=mu, t=tv))

    D = pd.DataFrame(rows)
    D.to_csv(OUT / 'p5_ic_sens.csv', index=False)
    print(f'共 {len(D)} 条\n')

    print('=' * 78)
    print('各状态下的 IC 分布（跨全部参数组合）')
    print('=' * 78)
    g = D.groupby('状态').agg(n=('IC', 'size'), IC中位=('IC', 'median'),
                              IC均值=('IC', 'mean'),
                              IC5=('IC', lambda x: x.quantile(.05)),
                              IC95=('IC', lambda x: x.quantile(.95)),
                              t中位=('t', 'median'),
                              显著正=('t', lambda x: (x > 1.96).mean()),
                              显著负=('t', lambda x: (x < -1.96).mean()))
    print(g.round(3).to_string())
    print()
    print('  「显著正/负」= |NW t| > 1.96 的占比。')

    # 牛市：不同参数下 IC 的分布
    print()
    print('=' * 78)
    print('牛市里，各动量窗口 × 未来窗口 的 IC（状态定义 er67）')
    print('=' * 78)
    pv = D[(D.状态 == '牛') & (D.状态定义 == 'er67')].pivot(
        index='动量窗口', columns='未来窗口', values='IC')
    print(pv.round(3).to_string())
    print()
    print('  对应的 t 值:')
    pv2 = D[(D.状态 == '牛') & (D.状态定义 == 'er67')].pivot(
        index='动量窗口', columns='未来窗口', values='t')
    print(pv2.round(2).to_string())

    print()
    print('=' * 78)
    print('熊市里同样的矩阵（看"显著为负"是否稳健）')
    print('=' * 78)
    pv3 = D[(D.状态 == '熊') & (D.状态定义 == 'er67')].pivot(
        index='动量窗口', columns='未来窗口', values='IC')
    print(pv3.round(3).to_string())
    pv4 = D[(D.状态 == '熊') & (D.状态定义 == 'er67')].pivot(
        index='动量窗口', columns='未来窗口', values='t')
    print('\n  t 值:')
    print(pv4.round(2).to_string())

    print()
    print('=' * 78)
    print('判读')
    print('=' * 78)
    for sv in (-1, 0, 1):
        x = D[D.状态 == NAME[sv]]
        print(f'  {NAME[sv]}: IC 中位 {x.IC.median():+.3f}  '
              f'|t|>1.96 的占比 {(x.t.abs()>1.96).mean():.0%}  '
              f'显著正 {(x.t>1.96).mean():.0%} / 显著负 {(x.t<-1.96).mean():.0%}')
    print()
    print('  → 若某状态「显著正」占比很高，说明该状态下动量确实有效，上一轮结论要改。')


if __name__ == '__main__':
    main()
