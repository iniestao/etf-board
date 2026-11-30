#!/usr/bin/env python3
"""P4-8：唯一活着的那条路 —— 熊市不空仓，换低 β

P4-7 的结果里有一个反直觉的东西：
    D_恒高β（一直买高β）年化 7.87% > A_510300 7.18%，但回撤 −9.92% > −8.78%
    C_状态高β（牛市才换高β）最差，1.12%/−12.83%（把 A 股簇单独拎出来看）

C 差的原因很具体：ER 要"已经单边涨了一段"才升高，等它升高再切高 β，
正好接在回调前 —— 状态判定天然滞后，而高 β 在滞后点上是最脆的。

于是把逻辑倒过来试：**上涨时不动，下跌时换防御**。
    线上（SMA200）→ 510300 或 高β
    线下          → 空仓 或 低β（银行/红利低波这类 β≈0 甚至负的）

四个组合，全组合照旧六簇：
    V1  线上510300 / 线下空仓      ← P3 基准
    V2  线上高β   / 线下空仓
    V3  线上高β   / 线下低β
    V4  线上510300 / 线下低β       ← 只改下跌段，不动上涨段

**这是看完结果才想到的变体，属于事后挖掘。**
所以必须做 IS/OOS 切分，且只看 OOS（2021-2026）是否还在，否则就是自欺。

输出 out_tl/p4_defensive.csv
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).parent))
import tl_core as C

OUT = C.OUT
COST = 5e-4
REPS = C.L2_PROXY
NB = 5


def month_ends(idx):
    s = pd.Series(idx, index=idx)
    return pd.DatetimeIndex(s.groupby([idx.year, idx.month]).last().values)


def main() -> None:
    b = C.load_book('2013-01-01')
    rt = b.ret(1)
    broad = b.cls[b.cls == 'broad'].index
    tb = b.tradable[broad].fillna(False).astype(bool)
    mkt = rt[broad].where(tb).mean(axis=1, skipna=True).where(tb.sum(axis=1) >= 3)

    gates = {}
    for c, (code, _) in REPS.items():
        if code in b.close.columns:
            px = b.close[code]
            gates[c] = px > px.rolling(200, min_periods=200).mean()

    sector = b.cls[b.cls == 'sector'].index
    cov = rt[sector].rolling(120, min_periods=60).cov(mkt)
    var = mkt.rolling(120, min_periods=60).var()
    beta = cov.div(var, axis=0)

    me = month_ends(b.dates)
    me = me[me >= pd.Timestamp('2016-01-01')]

    def uni(t):
        liq = b.amt_ma.loc[t]
        ok = (liq > 3e7).reindex(sector).fillna(False)
        codes = sector[ok]
        if not len(codes):
            return pd.Index([])
        ded = pd.DataFrame({'code': codes, 'idx': [b.idx.get(c, '') for c in codes],
                            'liq': liq[codes].values})
        ded = ded.sort_values('liq', ascending=False).drop_duplicates('idx')
        return pd.Index(ded.code.values)

    def sel(t, low=False, n=NB):
        u = uni(t)
        if not len(u):
            return pd.Index([])
        v = beta.loc[t, u].dropna()
        if len(v) < n:
            return pd.Index([])
        return v.nsmallest(n).index if low else v.nlargest(n).index

    cfgs = ['V1_线上510300/线下空仓', 'V2_线上高β/线下空仓',
            'V3_线上高β/线下低β', 'V4_线上510300/线下低β']
    tg = {k: pd.DataFrame(0.0, index=me, columns=b.codes) for k in cfgs}

    for t in me:
        def is_on(c):
            g = gates[c].get(t, np.nan)
            return pd.notna(g) and bool(g)

        live = [c for c in REPS if c != 'cn' and c in gates and is_on(c)]
        nd = len([c for c in REPS if c in gates])
        base = 1.0 / nd
        for c in live:
            for k in cfgs:
                tg[k].loc[t, REPS[c][0]] = base

        on = is_on('cn') if 'cn' in gates else False
        if on:
            for k in cfgs:
                tg[k].loc[t, '510300'] = base
            hb, lb = sel(t, False), sel(t, True)
            if len(hb):
                for k in ['V2_线上高β/线下空仓', 'V3_线上高β/线下低β']:
                    tg[k].loc[t, :] = 0.0
                    for c in live:
                        tg[k].loc[t, REPS[c][0]] = base
                    tg[k].loc[t, hb] = base / len(hb)
        else:
            # 线下：V3/V4 换低β，V1/V2 空仓
            lb = sel(t, True)
            if len(lb):
                for k in ['V3_线上高β/线下低β', 'V4_线上510300/线下低β']:
                    tg[k].loc[t, :] = 0.0
                    for c in live:
                        tg[k].loc[t, REPS[c][0]] = base
                    tg[k].loc[t, lb] = base / len(lb)

    print('=' * 78)
    print('全样本 2016-2026')
    print('=' * 78)
    navs = {}
    for k in cfgs:
        nav = C.run_bt(tg[k], b, cost=COST)
        nav = nav.loc[nav.index >= me[0]]
        nav = nav / nav.iloc[0]
        navs[k] = nav
        p = C.perf(C.to_rets(nav), nav)
        print(f'  {k:<24} 年化 {p["年化"]:6.2%}  回撤 {p["最大回撤"]:7.2%}  '
              f'波动 {p["波动"]:6.2%}  夏普 {p["夏普"]:5.3f}  Calmar {p["Calmar"]:5.3f}')

    print()
    print('=' * 78)
    print('IS / OOS 切分（切点 2021-01-01，不看 IS 结果，只看 OOS 有没有活下来）')
    print('=' * 78)
    rows = []
    for lab, (a, z) in [('IS 2016-2020', ('2016-01-01', '2020-12-31')),
                        ('OOS 2021-2026', ('2021-01-01', '2026-11-30'))]:
        print(f'\n  【{lab}】')
        for k in cfgs:
            nav = navs[k]
            nav = nav[(nav.index >= a) & (nav.index <= z)]
            if len(nav) < 100:
                continue
            nav = nav / nav.iloc[0]
            p = C.perf(C.to_rets(nav), nav)
            rows.append(dict(段=lab, 方案=k, 年化=p['年化'], 回撤=p['最大回撤'],
                             夏普=p['夏普'], Calmar=p['Calmar']))
            print(f'    {k:<24} 年化 {p["年化"]:6.2%}  回撤 {p["最大回撤"]:7.2%}  '
                  f'夏普 {p["夏普"]:5.3f}  Calmar {p["Calmar"]:5.3f}')

    R = pd.DataFrame(rows)
    R.to_csv(OUT / 'p4_defensive.csv', index=False)
    pd.DataFrame(navs).to_csv(OUT / 'p4_defensive_nav.csv')

    print()
    print('=' * 78)
    print('判读')
    print('=' * 78)
    o = R[R.段 == 'OOS 2021-2026'].set_index('方案')
    v1 = o.loc['V1_线上510300/线下空仓']
    for k in cfgs[1:]:
        d = o.loc[k, 'Calmar'] - v1['Calmar']
        ds = o.loc[k, '夏普'] - v1['夏普']
        print(f'  {k:<24} vs V1: Δ夏普 {ds:+.3f}  ΔCalmar {d:+.3f}')
    print()
    print('  只有 OOS 里 ΔCalmar 明显为正、且回撤没有恶化的，才算真的改进。')
    print('  IS 里的漂亮数字一律不算 —— 这个变体本来就是看完结果才想的。')


if __name__ == '__main__':
    main()
