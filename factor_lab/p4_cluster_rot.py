#!/usr/bin/env python3
"""P4-7：在六簇框架内，把 A 股簇换成"状态轮动"

前面 P4-4/5/6 都是在**纯 A 股池**上测，回撤 −42%~−49%，不是用户的实际场景
（实际是六簇配置，A 股只占 1/6）。这里回到 P3 的落地框架，只动一个地方：

    其它五簇完全不变（各自代表 ETF 自己跟 200 日均线，权重 1/6）
    cn 簇的 1/6 仓位，闸门打开时内部怎么配 —— 四个变体

    A  510300（P3 基准 L2p）
    B  A 股行业 ETF 等权（不判状态，纯粹换成一篮子）
    C  行业等权 + 状态：牛市换高 β 5 只
    D  一直高 β 5 只（不判状态）

读法
    B − A   行业篮子 vs 单只宽基，值不值
    C − B   加状态判定，还额外加分吗（用户的核心主张）
    D − B   加 β 因子，还额外加分吗

四个变体的**总仓位完全相同**（同一个 cn 闸门管着），所以差异纯粹来自
"cn 内部选什么"，不会被仓位效应污染。

输出 out_tl/p4_cluster_rot.csv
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
REPS = C.L2_PROXY          # 六簇代表
NB = 5                     # 高 β 选几只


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

    # ---- A 股状态（用 A 股宽基等权，与 P4 前几个脚本一致）----
    broad = b.cls[b.cls == 'broad'].index
    tb = b.tradable[broad].fillna(False).astype(bool)
    mkt = rt[broad].where(tb).mean(axis=1, skipna=True).where(tb.sum(axis=1) >= 3)
    mnav = (1 + mkt.fillna(0)).cumprod()
    r60m = mnav / mnav.shift(60) - 1
    er = eff_ratio(mnav, 60)
    er_hi = er.rolling(250, min_periods=120).quantile(.67)
    state = pd.Series(0, index=mnav.index)
    state[(er > er_hi) & (r60m > 0)] = 1
    state[(er > er_hi) & (r60m < 0)] = -1

    # ---- 每簇代表自己的 200 日均线闸门（P3 的 L2p 口径）----
    gates = {}
    for c, (code, _) in REPS.items():
        if code not in b.close.columns:
            continue
        px = b.close[code]
        gates[c] = px > px.rolling(200, min_periods=200).mean()

    # ---- 行业池 + β ----
    sector = b.cls[b.cls == 'sector'].index
    cov = rt[sector].rolling(120, min_periods=60).cov(mkt)
    var = mkt.rolling(120, min_periods=60).var()
    beta = cov.div(var, axis=0)

    me = month_ends(b.dates)
    me = me[me >= pd.Timestamp('2016-01-01')]

    def sector_universe(t):
        liq = b.amt_ma.loc[t]
        ok = (liq > 3e7).reindex(sector).fillna(False)
        codes = sector[ok]
        if not len(codes):
            return pd.Index([])
        ded = pd.DataFrame({'code': codes, 'idx': [b.idx.get(c, '') for c in codes],
                            'liq': liq[codes].values})
        ded = ded.sort_values('liq', ascending=False).drop_duplicates('idx')
        return pd.Index(ded.code.values)

    def hi_beta(t, n=NB):
        u = sector_universe(t)
        if not len(u):
            return pd.Index([])
        v = beta.loc[t, u].dropna()
        return v.nlargest(n).index if len(v) >= n else pd.Index([])

    variants = ['A_510300', 'B_行业等权', 'C_状态高β', 'D_恒高β']
    tg = {k: pd.DataFrame(0.0, index=me, columns=b.codes) for k in variants}

    for t in me:
        # 五簇照旧
        def is_on(c):
            g = gates[c].get(t, np.nan)
            return pd.notna(g) and bool(g)
        live = [c for c in REPS if c != 'cn' and c in gates and is_on(c)]
        nlive = len([c for c in REPS if c in gates])       # 分母固定 6，空仓算现金
        base = 1.0 / nlive
        for c in live:
            code = REPS[c][0]
            tg['A_510300'].loc[t, code] = base
            tg['B_行业等权'].loc[t, code] = base
            tg['C_状态高β'].loc[t, code] = base
            tg['D_恒高β'].loc[t, code] = base

        # cn 簇
        cn_on = is_on('cn') if 'cn' in gates else False
        if cn_on:
            s = state.get(t, 0)
            u = sector_universe(t)
            hb = hi_beta(t)

            tg['A_510300'].loc[t, '510300'] = base

            if len(u):
                for k in ['B_行业等权', 'C_状态高β', 'D_恒高β']:
                    tg[k].loc[t, u] = base / len(u)

            # C：牛市切到高 β
            if s == 1 and len(hb):
                tg['C_状态高β'].loc[t, :] = 0.0
                for c in live:
                    tg['C_状态高β'].loc[t, REPS[c][0]] = base
                tg['C_状态高β'].loc[t, hb] = base / len(hb)

            # D：一直高 β
            if len(hb):
                tg['D_恒高β'].loc[t, :] = 0.0
                for c in live:
                    tg['D_恒高β'].loc[t, REPS[c][0]] = base
                tg['D_恒高β'].loc[t, hb] = base / len(hb)

    print('=' * 78)
    print('六簇框架内，只改 A 股簇的内部构成（总仓位完全相同）')
    print('=' * 78)
    res, navs = {}, {}
    for k in variants:
        nav = C.run_bt(tg[k], b, cost=COST)
        nav = nav.loc[nav.index >= me[0]]
        nav = nav / nav.iloc[0]
        p = C.perf(C.to_rets(nav), nav)
        res[k] = p
        navs[k] = nav
        print(f'  {k:<10} 年化 {p["年化"]:6.2%}  回撤 {p["最大回撤"]:7.2%}  '
              f'波动 {p["波动"]:6.2%}  夏普 {p["夏普"]:5.3f}  Calmar {p["Calmar"]:5.3f}')

    print()
    print('  增量分解（夏普）:')
    print(f'    B − A  行业篮子替代单只宽基  {res["B_行业等权"]["夏普"]-res["A_510300"]["夏普"]:+.3f}')
    print(f'    C − B  加状态判定            {res["C_状态高β"]["夏普"]-res["B_行业等权"]["夏普"]:+.3f}')
    print(f'    D − B  加 β 因子             {res["D_恒高β"]["夏普"]-res["B_行业等权"]["夏普"]:+.3f}')
    print()
    print('  增量分解（Calmar）:')
    print(f'    B − A  {res["B_行业等权"]["Calmar"]-res["A_510300"]["Calmar"]:+.3f}')
    print(f'    C − B  {res["C_状态高β"]["Calmar"]-res["B_行业等权"]["Calmar"]:+.3f}')
    print(f'    D − B  {res["D_恒高β"]["Calmar"]-res["B_行业等权"]["Calmar"]:+.3f}')

    pd.DataFrame(res).T.to_csv(OUT / 'p4_cluster_rot.csv')
    pd.DataFrame(navs).to_csv(OUT / 'p4_cluster_nav.csv')

    # A 股簇的独立表现（把 cn 单独拎出来看，不受 1/6 稀释）
    print()
    print('=' * 78)
    print('把 A 股簇**单独**拎出来看（不受 1/6 稀释，这才是内部改进的真实幅度）')
    print('=' * 78)
    for k in variants:
        sub = tg[k].loc[:, [c for c in tg[k].columns if c in set(sector) | {'510300'}]]
        w = sub.sum(axis=1)
        nav = C.run_bt(sub.div(w.replace(0, np.nan), axis=0).fillna(0), b, cost=COST)
        nav = nav.loc[nav.index >= me[0]]
        nav = nav / nav.iloc[0]
        p = C.perf(C.to_rets(nav), nav)
        print(f'  {k:<10} 年化 {p["年化"]:6.2%}  回撤 {p["最大回撤"]:7.2%}  '
              f'波动 {p["波动"]:6.2%}  夏普 {p["夏普"]:5.3f}  '
              f'持仓 {(w>0).mean():.0%} 时间')


if __name__ == '__main__':
    main()
