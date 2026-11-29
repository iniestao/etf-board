#!/usr/bin/env python3
"""tl_layer：L1/L2/L3 三层择时对照 + 安慰剂 + 分段稳健（本方案的核心实验）

"择什么时"拆成四层，同一批信号跑四遍：

    B1   不择时（六簇等权）              主基准 8.01% / −17.63% / 0.79
    L1a  只调 A 股权益的 β_t             外部证据（myinvestpilot MA2）：对异质资产有害
    L1b  全组合同一个 β_t                退化成"择混合体的时"
    L2   每簇一个 β_c,t（6 个）          MA4 / 百元动量指向这条路
    L3   每只一个 β_i,t                  名义 N×T，实测有效维度约 3.3

读法
----
L2 ≫ L1a  → "择时只能按资产簇做，不能按大盘做"（用户直觉成立）
L1a ≈ L1b ≈ L2 ≈ B1 → 择时整体无效，收在配置 + 仓位
L3 ≤ L2   → 逐只择时在低维池里是负 alpha（换手成本）
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import tl_core as T      # noqa: E402
import tl_signal as S    # noqa: E402
import tl_p1 as P1       # noqa: E402

MIN_AMT = 1e7
COST = 5e-4
START = '2016-01-01'
END = '2026-11-10'
N_PLACEBO = 300

SIGS = ['SMA200', 'SMA120', 'MA20x60', 'TSMOM126', 'TSMOM252', 'TSvote',
        'TSscaled', 'VOLscale', 'DOWNvol', 'VOLinv']

PERIODS = {
    '2018熊': ('2018-01-01', '2018-12-31'),
    '2020疫情': ('2020-01-01', '2020-04-30'),
    '2022双杀': ('2022-01-01', '2022-12-31'),
    '2024暴涨': ('2024-09-01', '2024-12-31'),
    '2026H2': ('2026-07-01', '2026-11-10'),
}


def cluster_nav(book, dates) -> pd.DataFrame:
    ret = book.close.pct_change(fill_method=None)
    out = {}
    for c in T.CLUSTER_ORDER:
        cs = [x for x in book.cluster.index[book.cluster == c] if x in ret.columns]
        if not cs:
            continue
        r = ret[cs].where(book.tradable[cs]).mean(axis=1)
        if r.notna().sum() < 250:
            continue
        out[c] = (1 + r.fillna(0)).cumprod()
    return pd.DataFrame(out).reindex(dates)


_CU: dict = {}


def cu_cached(book, t):
    """cluster_universe 只跟 (book, t) 有关，缓存住——否则 40 次调用重复排序。"""
    key = id(book)
    if key not in _CU:
        _CU[key] = {}
    d = _CU[key]
    if t not in d:
        d[t] = {c: v for c, v in T.cluster_universe(book, t, MIN_AMT).items() if len(v)}
    return d[t]


def build_target(book, rebs, beta: pd.DataFrame, cluster_level=True) -> pd.DataFrame:
    rows = {}
    for t in rebs:
        cu = cu_cached(book, t)
        if not cu:
            continue
        base = 1.0 / len(cu)
        bt = beta.loc[t] if t in beta.index else pd.Series(dtype=float)
        if not isinstance(bt, pd.Series):
            bt = pd.Series(dtype=float)
        w = {}
        if cluster_level:
            for c, cs in cu.items():
                b = float(bt[c]) if c in bt.index else 1.0
                if b <= 0:
                    continue
                inner = T.ew_weights(cs) * (base * b)
                for k, v in inner.items():
                    w[k] = v
        else:
            for c, cs in cu.items():
                inner = T.ew_weights(cs)
                bb = bt.reindex(inner.index).fillna(1.0) if len(bt) else 1.0
                ww = inner * bb * base
                ww = ww[ww > 0]
                for k, v in ww.items():
                    w[k] = v
        rows[t] = pd.Series(w)
    return pd.DataFrame(rows).T


def run_layer(book, rebs, beta, cluster_level):
    tg = build_target(book, rebs, beta, cluster_level)
    if tg.empty:
        return None, None
    nav = T.run_bt(tg, book, COST)
    nav = nav[nav.index >= rebs[0]]
    nav = nav / nav.iloc[0]
    return nav, float(tg.sum(axis=1).mean())


def main():
    book = T.load_book(min_amt=MIN_AMT, min_age=120)
    dates = book.dates[(book.dates >= START) & (book.dates <= END)]
    rebs = P1.month_ends(dates)
    print(f'样本 {rebs[0].date()} → {rebs[-1].date()}  {len(rebs)} 个调仓日')

    cn = cluster_nav(book, dates)
    port = (1 + cn.pct_change(fill_method=None).mean(axis=1).fillna(0)).cumprod()

    ones = pd.DataFrame(1.0, index=rebs, columns=cn.columns)
    nav_b1, _ = run_layer(book, rebs, ones, True)
    p_b1 = T.perf(T.to_rets(nav_b1))
    print(f"B1 基准 {p_b1['年化']*100:.2f}% / {p_b1['最大回撤']*100:.2f}% / "
          f"夏普 {p_b1['夏普']:.3f}\n")

    print('计算日频信号 …')
    SIG_D = {nm: S.SIGNALS[nm](book.close) for nm in SIGS}
    SIG_C = {nm: {c: S.SIGNALS[nm](cn[c]) for c in cn.columns} for nm in SIGS}
    SIG_P = {nm: S.SIGNALS[nm](port) for nm in SIGS}

    rows, navs = [], {'B1': nav_b1}
    for nm in SIGS:
        b_l1a = pd.DataFrame({c: SIG_C[nm][c].reindex(dates) for c in cn.columns})
        for c in cn.columns:
            if c != 'cn':
                b_l1a[c] = 1.0
        b_l1a = b_l1a.reindex(rebs).fillna(0.0)

        b_l1b = pd.DataFrame({c: SIG_P[nm].reindex(dates) for c in cn.columns}) \
            .reindex(rebs).fillna(0.0)
        b_l2 = pd.DataFrame({c: SIG_C[nm][c].reindex(dates) for c in cn.columns}) \
            .reindex(rebs).fillna(0.0)
        b_l3 = SIG_D[nm].reindex(rebs).fillna(0.0)

        for layer, beta, cl in (('L1a', b_l1a, True), ('L1b', b_l1b, True),
                                ('L2', b_l2, True), ('L3', b_l3, False)):
            nav, pos = run_layer(book, rebs, beta, cl)
            if nav is None:
                continue
            p = T.perf(T.to_rets(nav))
            if not p:
                continue
            navs[f'{layer}_{nm}'] = nav
            rows.append(dict(层=layer, 信号=nm, 年化=p['年化'], 波动=p['波动'],
                             回撤=p['最大回撤'], 夏普=p['夏普'], Calmar=p['Calmar'],
                             仓位=pos, 超额夏普=p['夏普'] - p_b1['夏普'],
                             超额年化=p['年化'] - p_b1['年化'],
                             回撤改善=p['最大回撤'] - p_b1['最大回撤']))

    R = pd.DataFrame(rows)
    R.to_csv(T.OUT / 'p2_l123.csv', index=False, encoding='utf-8-sig')

    print('\n' + '=' * 92)
    print('① 各层 × 各信号：夏普（基准 B1 = %.3f）' % p_b1['夏普'])
    print('=' * 92)
    piv = R.pivot(index='信号', columns='层', values='夏普')[['L1a', 'L1b', 'L2', 'L3']]
    piv['L2−L1a'] = piv.L2 - piv.L1a
    piv['L3−L2'] = piv.L3 - piv.L2
    print(piv.round(3).to_string())

    print('\n' + '=' * 92)
    print('② 各层汇总（跨 10 个信号）')
    print('=' * 92)
    agg = R.groupby('层').agg(夏普中位=('夏普', 'median'),
                              夏普最好=('夏普', 'max'),
                              年化中位=('年化', 'median'),
                              回撤中位=('回撤', 'median'),
                              仓位中位=('仓位', 'median'),
                              超额为正=('超额夏普', lambda s: (s > 0).mean()))
    for c, f in (('年化中位', 100), ('回撤中位', 100), ('仓位中位', 100),
                 ('超额为正', 100)):
        agg[c] = (agg[c] * f).round(0)
    agg['夏普中位'] = agg['夏普中位'].round(3)
    agg['夏普最好'] = agg['夏普最好'].round(3)
    print(agg.to_string())

    print('\n' + '=' * 92)
    print('③ 最优 6 个配置（按夏普）')
    print('=' * 92)
    top = R.sort_values('夏普', ascending=False).head(6)
    t = top[['层', '信号', '年化', '回撤', '夏普', 'Calmar', '仓位']].copy()
    t['年化'] = (t['年化'] * 100).round(2)
    t['回撤'] = (t['回撤'] * 100).round(2)
    t['夏普'] = t['夏普'].round(3)
    t['Calmar'] = t['Calmar'].round(2)
    t['仓位'] = (t['仓位'] * 100).round(0)
    print(t.to_string(index=False))

    print('\n' + '=' * 92)
    print('④ 压力段（区间收益 %）：B1 vs 关键配置')
    print('=' * 92)
    key = ['B1', 'L1a_SMA200', 'L1b_SMA200', 'L2_SMA200', 'L2_TSscaled', 'L3_SMA200']
    key = [k for k in key if k in navs]
    seg = {}
    for k in key:
        r = T.to_rets(navs[k])
        d = {}
        for pn, (a, b) in PERIODS.items():
            sub = r[(r.index >= a) & (r.index <= b)]
            d[pn] = float((1 + sub).prod() - 1) * 100 if len(sub) else np.nan
        seg[k] = d
    SG = pd.DataFrame(seg)
    print(SG.round(2).to_string())
    SG.to_csv(T.OUT / 'p2_periods.csv', encoding='utf-8-sig')

    print('\n' + '=' * 92)
    print(f'⑤ 安慰剂（循环移位 {N_PLACEBO} 次，保留仓位分布、破坏择时相位）')
    print('=' * 92)
    rng = np.random.default_rng(20261130)
    plac = {}
    for nm in ('SMA200', 'TSscaled'):
        b_l2 = pd.DataFrame({c: SIG_C[nm][c].reindex(dates) for c in cn.columns}) \
            .reindex(rebs).fillna(0.0)
        real = float(R[(R.层 == 'L2') & (R.信号 == nm)].夏普.iloc[0])
        arr, n = b_l2.to_numpy(), len(b_l2)
        sh = []
        for _ in range(N_PLACEBO):
            k = int(rng.integers(12, n - 12))
            bp = pd.DataFrame(np.roll(arr, k, axis=0), index=b_l2.index,
                              columns=b_l2.columns)
            nv, _ = run_layer(book, rebs, bp, True)
            if nv is None:
                continue
            pp = T.perf(T.to_rets(nv))
            if pp:
                sh.append(pp['夏普'])
        sh = np.array(sh)
        pct = float((sh < real).mean() * 100)
        plac[nm] = dict(真实=real, 中位=float(np.median(sh)),
                        p90=float(np.percentile(sh, 90)),
                        最大=float(sh.max()), 分位=pct)
        print(f'  L2_{nm:10s} 真实 {real:.3f} | 安慰剂中位 {np.median(sh):.3f} '
              f'90分位 {np.percentile(sh, 90):.3f} 最大 {sh.max():.3f} '
              f'→ 分位 {pct:.0f}%')
    pd.DataFrame(plac).T.to_csv(T.OUT / 'p2_placebo.csv', encoding='utf-8-sig')

    pd.DataFrame(navs).to_csv(T.OUT / 'p2_navs.csv', encoding='utf-8-sig')
    return R, navs


if __name__ == '__main__':
    main()
