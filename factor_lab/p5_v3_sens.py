#!/usr/bin/env python3
"""P5-2：V3 到底稳健还是过拟合？

V3（线上高β / 线下低β）是我上一轮唯一推荐的方案，它的参数全是我拍的：
    β 窗口 120 日、选 5 只、闸门 200 日均线、流动性 3000 万、成本 5bp、月频调仓
如果它在别的参数下就失效，那这条建议不能给。

扫法分两层
----------
A. 单参数扫描（其余固定在基准值）
    N        3 / 5 / 8 / 10 / 15
    闸门均线  100 / 120 / 150 / 200 / 250
    β 窗口    60 / 120 / 250
    流动性    1000万 / 3000万 / 5000万 / 1亿
    成本      3 / 5 / 10 / 20 / 30 bp
    调仓      周 / 月

B. 动作选择（这不是调参，是策略设计的核心选择，必须测）
    线上 ∈ {510300, 高β}
    线下 ∈ {现金, 低β, 债券, 黄金}
    → 2×4 = 8 种，看"线下低β"是不是真的最好

C. 随机网格 60 组
    六个参数同时随机，看 ΔCalmar 的分布

判据
----
ΔCalmar = V3 − V1（同参数下的基准）。若在参数空间里 >0 的比例低于 60%，
这条建议就是过拟合的产物，必须撤回。

输出 out_tl/p5_v3_sens.csv / p5_v3_actions.csv
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).parent))
import tl_core as C

OUT = C.OUT
REPS = C.L2_PROXY
RNG = np.random.default_rng(20261130)


def month_ends(idx):
    s = pd.Series(idx, index=idx)
    return pd.DatetimeIndex(s.groupby([idx.year, idx.month]).last().values)


def week_ends(idx):
    s = pd.Series(idx, index=idx)
    return pd.DatetimeIndex(s.groupby([idx.year, idx.isocalendar().week]).last().values)


class Lab:
    """把所有重活缓存住，参数扫描时只重算必要的部分。"""

    def __init__(self, start='2013-01-01'):
        self.b = C.load_book(start)
        rt = self.b.ret(1)
        self.rt = rt
        broad = self.b.cls[self.b.cls == 'broad'].index
        tb = self.b.tradable[broad].fillna(False).astype(bool)
        self.mkt = rt[broad].where(tb).mean(axis=1, skipna=True).where(tb.sum(axis=1) >= 3)
        self.sector = self.b.cls[self.b.cls == 'sector'].index
        self._beta = {}
        self._gate = {}
        self._uni = {}

    def beta(self, win):
        if win not in self._beta:
            cov = self.rt[self.sector].rolling(win, min_periods=win // 2).cov(self.mkt)
            var = self.mkt.rolling(win, min_periods=win // 2).var()
            self._beta[win] = cov.div(var, axis=0)
        return self._beta[win]

    def gate(self, code, ma):
        key = (code, ma)
        if key not in self._gate:
            px = self.b.close[code]
            self._gate[key] = px > px.rolling(ma, min_periods=ma).mean()
        return self._gate[key]

    def uni(self, t, min_amt):
        key = (t, min_amt)
        if key not in self._uni:
            liq = self.b.amt_ma.loc[t]
            ok = (liq > min_amt).reindex(self.sector).fillna(False)
            codes = self.sector[ok]
            if not len(codes):
                self._uni[key] = pd.Index([])
            else:
                ded = pd.DataFrame({'code': codes,
                                    'idx': [self.b.idx.get(c, '') for c in codes],
                                    'liq': liq[codes].values})
                ded = ded.sort_values('liq', ascending=False).drop_duplicates('idx')
                self._uni[key] = pd.Index(ded.code.values)
        return self._uni[key]


def build(L, rebs, *, n_hi, ma, bwin, min_amt, up_asset, dn_asset):
    """构造目标权重。up_asset ∈ {'510300','hi'}；dn_asset ∈ {'cash','lo','bond','gold'}"""
    b = L.b
    beta = L.beta(bwin)
    gates = {c: L.gate(code, ma) for c, (code, _) in REPS.items() if code in b.close.columns}
    tg = pd.DataFrame(0.0, index=rebs, columns=b.codes)
    nd = len(gates)

    for t in rebs:
        def on(c):
            g = gates[c].get(t, np.nan)
            return pd.notna(g) and bool(g)

        live = [c for c in REPS if c != 'cn' and c in gates and on(c)]
        base = 1.0 / nd
        for c in live:
            tg.loc[t, REPS[c][0]] = base

        def put_assets(codes, weight):
            if not len(codes):
                return False
            for cd in codes:
                tg.loc[t, cd] = weight / len(codes)
            return True

        cn_on = on('cn') if 'cn' in gates else False
        if cn_on:
            if up_asset == '510300':
                tg.loc[t, '510300'] = base
            else:
                u = L.uni(t, min_amt)
                v = beta.loc[t, u].dropna() if len(u) else pd.Series(dtype=float)
                if len(v) >= n_hi:
                    put_assets(v.nlargest(n_hi).index, base)
                else:
                    tg.loc[t, '510300'] = base
        else:
            if dn_asset == 'cash':
                pass
            elif dn_asset == 'lo':
                u = L.uni(t, min_amt)
                v = beta.loc[t, u].dropna() if len(u) else pd.Series(dtype=float)
                if len(v) >= n_hi:
                    put_assets(v.nsmallest(n_hi).index, base)
            elif dn_asset == 'bond':
                if '511010' in b.close.columns:
                    tg.loc[t, '511010'] = base
            elif dn_asset == 'gold':
                if '518880' in b.close.columns:
                    tg.loc[t, '518880'] = base
    return tg


def evaluate(L, tg, rebs, cost, start):
    nav = C.run_bt(tg, L.b, cost=cost)
    nav = nav[nav.index >= rebs[0]]
    if len(nav) < 200:
        return None
    nav = nav / nav.iloc[0]
    return C.perf(C.to_rets(nav), nav)


def main() -> None:
    L = Lab()
    START = '2016-01-01'
    BASE = dict(n_hi=5, ma=200, bwin=120, min_amt=3e7)

    def run(rebs, **kw):
        cost = kw.pop('cost', 5e-4)
        p = {**BASE, **kw}
        v1 = build(L, rebs, up_asset='510300', dn_asset='cash', **p)
        v3 = build(L, rebs, up_asset='hi', dn_asset='lo', **p)
        return evaluate(L, v1, rebs, cost, START), evaluate(L, v3, rebs, cost, START)

    me = month_ends(L.b.dates)
    me = me[me >= pd.Timestamp(START)]

    print('=' * 78)
    print('A. 单参数扫描（月频，其余固定基准）')
    print('=' * 78)
    rows = []

    def add(tag, p, v1, v3):
        if v1 is None or v3 is None:
            return
        rows.append(dict(参数=tag, V1Calmar=v1['Calmar'], V3Calmar=v3['Calmar'],
                         dCalmar=v3['Calmar'] - v1['Calmar'],
                         V1夏普=v1['夏普'], V3夏普=v3['夏普'],
                         d夏普=v3['夏普'] - v1['夏普'],
                         V3年化=v3['年化'], V3回撤=v3['最大回撤']))
        print(f'  {tag:<18} V1 Calmar {v1["Calmar"]:.3f} → V3 {v3["Calmar"]:.3f}  '
              f'Δ {v3["Calmar"]-v1["Calmar"]:+.3f}   (年化 {v3["年化"]:.2%} '
              f'回撤 {v3["最大回撤"]:.2%})')

    # 基准
    v1, v3 = run(me)
    add('基准 N5/MA200/β120/3000万/5bp', {}, v1, v3)

    for n in (3, 8, 10, 15):
        v1, v3 = run(me, n_hi=n)
        add(f'N={n}', dict(n_hi=n), v1, v3)
    for ma in (100, 120, 150, 250):
        v1, v3 = run(me, ma=ma)
        add(f'闸门MA{ma}', dict(ma=ma), v1, v3)
    for bw in (60, 250):
        v1, v3 = run(me, bwin=bw)
        add(f'β窗口{bw}', dict(bwin=bw), v1, v3)
    for amt, lab in [(1e7, '1000万'), (5e7, '5000万'), (1e8, '1亿')]:
        v1, v3 = run(me, min_amt=amt)
        add(f'流动性{lab}', dict(min_amt=amt), v1, v3)
    for cst, lab in [(3e-4, '3bp'), (1e-3, '10bp'), (2e-3, '20bp'), (3e-3, '30bp')]:
        v1, v3 = run(me, cost=cst)
        add(f'成本{lab}', dict(cost=cst), v1, v3)

    # 调仓频率
    we = week_ends(L.b.dates)
    we = we[we >= pd.Timestamp(START)]
    v1, v3 = run(we)
    add('周频调仓', {}, v1, v3)

    S = pd.DataFrame(rows)
    S.to_csv(OUT / 'p5_v3_sens.csv', index=False)
    print()
    print(f'  ΔCalmar > 0 的比例: {(S.dCalmar>0).mean():.0%} ({int((S.dCalmar>0).sum())}/{len(S)})')
    print(f'  ΔCalmar 中位 {S.dCalmar.median():+.3f}  最小 {S.dCalmar.min():+.3f}  最大 {S.dCalmar.max():+.3f}')
    print(f'  Δ夏普  > 0 的比例: {(S.d夏普>0).mean():.0%}')
    print()
    neg = S[S.dCalmar <= 0]
    if len(neg):
        print('  ΔCalmar ≤ 0 的配置:')
        print('  ' + ', '.join(neg.参数.tolist()))

    # ---------------- B. 动作选择 ----------------
    print()
    print('=' * 78)
    print('B. 动作选择：线上买什么 × 线下买什么')
    print('=' * 78)
    acts = []
    print(f'  {"线上":<10}{"线下":<8}{"年化":>9}{"回撤":>10}{"夏普":>8}{"Calmar":>9}')
    for up in ('510300', 'hi'):
        for dn in ('cash', 'lo', 'bond', 'gold'):
            tg = build(L, me, up_asset=up, dn_asset=dn, **BASE)
            p = evaluate(L, tg, me, 5e-4, START)
            if p is None:
                continue
            acts.append(dict(线上=up, 线下=dn, 年化=p['年化'], 回撤=p['最大回撤'],
                             夏普=p['夏普'], Calmar=p['Calmar']))
            print(f'  {up:<10}{dn:<8}{p["年化"]:>9.2%}{p["最大回撤"]:>10.2%}'
                  f'{p["夏普"]:>8.3f}{p["Calmar"]:>9.3f}')
    A = pd.DataFrame(acts)
    A.to_csv(OUT / 'p5_v3_actions.csv', index=False)
    best = A.loc[A.Calmar.idxmax()]
    print(f'\n  Calmar 最高: 线上 {best.线上} / 线下 {best.线下} = {best.Calmar:.3f}')
    print('  → 若最优不是「hi/lo」，说明我原来的选择只是碰巧，不是结构性结论。')

    # ---------------- C. 随机网格 ----------------
    print()
    print('=' * 78)
    print('C. 随机网格 60 组（六参数同时随机）')
    print('=' * 78)
    grid = []
    for _ in range(60):
        p = dict(n_hi=int(RNG.choice([3, 5, 8, 10, 15])),
                 ma=int(RNG.choice([100, 120, 150, 200, 250])),
                 bwin=int(RNG.choice([60, 120, 250])),
                 min_amt=float(RNG.choice([1e7, 3e7, 5e7, 1e8])))
        cst = float(RNG.choice([3e-4, 5e-4, 1e-3, 2e-3]))
        v1, v3 = run(me, cost=cst, **p)
        if v1 is None or v3 is None:
            continue
        grid.append(dict(**p, cost=cst, V1Calmar=v1['Calmar'], V3Calmar=v3['Calmar'],
                         dCalmar=v3['Calmar'] - v1['Calmar'],
                         d夏普=v3['夏普'] - v1['夏普']))
    G = pd.DataFrame(grid)
    G.to_csv(OUT / 'p5_v3_grid.csv', index=False)
    print(f'  有效 {len(G)} 组')
    print(f'  ΔCalmar 中位 {G.dCalmar.median():+.3f}  '
          f'[5% {G.dCalmar.quantile(.05):+.3f}, 95% {G.dCalmar.quantile(.95):+.3f}]')
    print(f'  ΔCalmar > 0 的比例: {(G.dCalmar>0).mean():.0%}')
    print(f'  Δ夏普   > 0 的比例: {(G.d夏普>0).mean():.0%}')
    print()
    print('  → 这是最重要的一个数：如果 >0 的比例只有 50-60%，V3 就是过拟合。')


if __name__ == '__main__':
    main()
