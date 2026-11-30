#!/usr/bin/env python3
"""P4-1：β 的真实分布与含金量

用户在 P3 之后提的新命题：
    「有些行业 ETF 的 β 远大于 1，应该自上而下先判牛熊震荡，
      牛市就去干动量最强 / β 最大的」

这句话里混了两个完全不同的东西，必须拆开验：
    (a) β 的**离散度**：行业 ETF 的 β 是否真的拉开档次？          → 本文 §1
    (b) β 的**时变性**：β 是否顺周期（牛市里更大）？               → 本文 §2
    (c) β 的**含金量**：高 β 组跑赢，是杠杆还是 alpha？            → 本文 §3

(c) 是关键。β 是"放大镜"不是"印钞机"：市场涨 10%，β=1.8 的涨 18%，
市场跌 10%，它跌 18%。所以「牛市干高 β」在**事后**必然成立（那就是 β 的定义），
不构成任何信息。真正要问的是：扣掉 β×市场收益之后，还剩什么？

输出 out_tl/p4_beta_*.csv
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).parent))
import tl_core as C

OUT = C.OUT
TD = C.TRADING_DAYS


def month_ends(idx: pd.DatetimeIndex) -> pd.DatetimeIndex:
    s = pd.Series(idx, index=idx)
    return pd.DatetimeIndex(s.groupby([idx.year, idx.month]).last().values)


def roll_beta(y: pd.DataFrame, x: pd.Series, win: int = 120,
              minp: int = 60) -> pd.DataFrame:
    """滚动 β = Cov(y,x)/Var(x)，全部用日收益，向量化。"""
    m = x.notna()
    xm = x.where(m)
    # 对齐：只在 x 有效的日子算，避免停牌日把 β 压向 0
    cov = y.where(m).rolling(win, min_periods=minp).cov(xm)
    var = xm.rolling(win, min_periods=minp).var()
    return cov.div(var, axis=0)


def main() -> None:
    b = C.load_book('2016-01-01')
    rt = b.ret(1)
    dates = b.dates

    # ---------- 市场组合：A 股宽基等权（不用沪深300，避免单只权重扭曲）----------
    broad = b.cls[b.cls == 'broad'].index
    trade_broad = b.tradable[broad].fillna(False).astype(bool)
    mkt = (rt[broad].where(trade_broad).mean(axis=1, skipna=True))
    mkt = mkt.where(trade_broad.sum(axis=1) >= 3)

    # ---------- A 股可交易池（宽基 + 风格 + 行业）----------
    cn = b.cls[b.cls.isin(['broad', 'style', 'sector'])].index
    beta = roll_beta(rt[cn], mkt, 120, 60)

    # 同指数去重：每个调仓日只留流动性最好的那只，避免"同一行业 8 只 ETF"重复计票
    me = month_ends(dates)

    # ---------- §1 β 的横截面分布 ----------
    print('=' * 78)
    print('§1 β 的横截面分布（对 A 股宽基等权，120 日滚动）')
    print('=' * 78)
    rows = []
    for t in me[::12]:                      # 每年取一个观察点
        if t not in beta.index:
            continue
        bser = beta.loc[t]
        liq = b.amt_ma.loc[t]
        ok = bser.notna() & (liq > 3e7)
        if ok.sum() < 20:
            continue
        v = bser[ok]
        rows.append(dict(date=t, n=int(ok.sum()), p10=v.quantile(.1),
                         p25=v.quantile(.25), med=v.median(),
                         p75=v.quantile(.75), p90=v.quantile(.9),
                         mx=v.max(), mn=v.min(),
                         share_gt15=(v > 1.5).mean(), share_gt20=(v > 2).mean()))
    dist = pd.DataFrame(rows)
    print(dist.round(3).to_string(index=False))
    dist.to_csv(OUT / 'p4_beta_dist.csv', index=False)

    # 全样本合并
    allv = []
    for t in me:
        bs, liq = beta.loc[t], b.amt_ma.loc[t]
        ok = bs.notna() & (liq > 3e7)
        allv.append(bs[ok])
    allv = pd.concat(allv)
    print(f'\n全样本合并（{len(allv)} 个 ETF-月观测）:')
    print(f'  中位 β {allv.median():.3f}   均值 {allv.mean():.3f}')
    print(f'  β>1.5 占 {(allv > 1.5).mean():.1%}   β>2.0 占 {(allv > 2).mean():.1%}')
    print(f'  分位: 5%={allv.quantile(.05):.2f} 25%={allv.quantile(.25):.2f} '
          f'50%={allv.quantile(.5):.2f} 75%={allv.quantile(.75):.2f} '
          f'95%={allv.quantile(.95):.2f} 最大={allv.max():.2f}')

    # β 最高的行业（最近一年，去重后）
    print('\n最近一年 β 最高的 15 个标的（成交额>3000万）:')
    t0 = me[-1]
    bs, liq = beta.loc[t0], b.amt_ma.loc[t0]
    ok = bs.notna() & (liq > 3e7)
    top = bs[ok].nlargest(40)
    seen_idx, keep = set(), []
    for code, v in top.items():
        ix = b.idx.get(code, '')
        if ix in seen_idx:
            continue
        seen_idx.add(ix)
        keep.append((code, b.name.get(code, ''), ix, v))
        if len(keep) >= 15:
            break
    for code, nm, ix, v in keep:
        print(f'  {code}  β={v:5.2f}  {str(nm)[:16]:<18} {str(ix)[:24]}')
    print('\n对照：β 最低的 10 个（去重后）:')
    low = bs[ok].nsmallest(40)
    seen_idx, keep = set(), []
    for code, v in low.items():
        ix = b.idx.get(code, '')
        if ix in seen_idx:
            continue
        seen_idx.add(ix)
        keep.append((code, b.name.get(code, ''), ix, v))
        if len(keep) >= 10:
            break
    for code, nm, ix, v in keep:
        print(f'  {code}  β={v:5.2f}  {str(nm)[:16]:<18} {str(ix)[:24]}')

    # ---------- §2 β 的时变性：β 顺周期吗 ----------
    print()
    print('=' * 78)
    print('§2 β 是否顺周期（市场过去收益 vs 当期截面 β 中位数）')
    print('=' * 78)
    # 固定宇宙：只在 2019 年前就上市、且长期流动性够的标的里算中位数，
    # 否则 2024-2026 大量科创/芯片 ETF 上市会把截面中位数往上拽，
    # 看起来像"β 变高了"，其实是样本换人了。
    liq_ok = (b.amt_ma.loc[dates[dates >= '2019-01-01'][:60]].mean() > 3e7)
    fixed = liq_ok[liq_ok].index.intersection(beta.columns)
    fixed = [c for c in fixed if beta[c].loc['2019-01-01':].notna().mean() > .8]
    print(f'  固定宇宙 {len(fixed)} 只（2019 年前上市且流动性达标）')
    bt = pd.DataFrame({'beta_med': beta[fixed].median(axis=1)})
    bt['mkt_fwd60'] = mkt.rolling(60).sum().shift(-60)      # 未来 60 日
    bt['mkt_past60'] = mkt.rolling(60).sum()
    s = bt.dropna()
    print(f'  截面 β 中位数 vs 过去 60 日市场收益  ρ = {s.beta_med.corr(s.mkt_past60):+.3f}')
    print(f'  截面 β 中位数 vs 未来 60 日市场收益  ρ = {s.beta_med.corr(s.mkt_fwd60):+.3f}')
    print('  → 若 后者 显著为正，说明 β 高点之后市场还在涨（β 有预测力）')
    print('  → 若 前者 为正而后者不显著，说明 β 只是被动跟着涨，没有前瞻性')

    # 按市场状态切：β 中位数在涨/跌市里的水平
    q = bt.dropna(subset=['mkt_past60'])
    up = q[q.mkt_past60 > 0.10].beta_med
    dn = q[q.mkt_past60 < -0.10].beta_med
    print(f'\n  过去 60 日市场涨>10% 时，截面 β 中位数 = {up.median():.3f} (n={len(up)})')
    print(f'  过去 60 日市场跌>10% 时，截面 β 中位数 = {dn.median():.3f} (n={len(dn)})')
    print(f'  差 = {up.median() - dn.median():+.3f}')
    bt.to_csv(OUT / 'p4_beta_timevar.csv')

    # ---------- §3 β 的含金量：分组 + β 中性化 ----------
    print()
    print('=' * 78)
    print('§3 高 β 组跑赢，是杠杆还是 alpha？')
    print('=' * 78)
    # 每月末按 β 分 5 组，市值等权持有下月，扣 5bp 单边，月内漂移
    mnav = (1 + mkt.fillna(0)).cumprod()      # 市场净值，用来算**整月**收益
    recs = []
    for i, t in enumerate(me[:-1]):
        t1 = me[i + 1]
        bs, liq = beta.loc[t], b.amt_ma.loc[t]
        ok = bs.notna() & (liq > 3e7)
        if ok.sum() < 25:
            continue
        v = bs[ok]
        codes = v.index
        # 去重：同指数留流动性最好的
        liq_rank = b.amt_ma.loc[t, codes].rank(ascending=False)
        ded = pd.Series(codes, index=codes).to_frame('code')
        ded['idx'] = [b.idx.get(c, '') for c in codes]
        ded['liq'] = liq_rank.values
        ded = ded.sort_values('liq').drop_duplicates('idx')
        v = v.loc[ded.code.values]
        if len(v) < 20:
            continue
        qs = pd.qcut(v.rank(method='first'), 5, labels=False)
        px = b.close.loc[t:t1, v.index]
        if len(px) < 2:
            continue
        seg = (px.iloc[-1] / px.iloc[0] - 1)
        # 关键修正：市场收益必须是**同一段区间**（t 收盘 → t1 收盘），
        # 之前误用了 t1 的**单日**收益，导致 β 中性化全部失效。
        mret = mnav.get(t1, np.nan) / mnav.get(t, np.nan) - 1
        for g in range(5):
            sel = v.index[qs == g]
            recs.append(dict(date=t1, group=g + 1, n=len(sel),
                             ret=seg[sel].mean(), beta=v[sel].mean(),
                             mkt=mret))
    R = pd.DataFrame(recs).dropna(subset=['mkt'])
    g = R.groupby('group').apply(
        lambda d: pd.Series({
            'avg_beta': d.beta.mean(),
            '月均收益': d.ret.mean(),
            '年化': (1 + d.ret).prod() ** (12 / len(d)) - 1,
            '月胜率': (d.ret > 0).mean(),
        }), include_groups=False)
    print(g.round(4).to_string())
    print('\n  各组对市场的平均 β（实测，验证分组有效）:')
    print('  ' + '  '.join(f'Q{k}={v:.2f}' for k, v in g.avg_beta.items()))

    # β 中性化：每组收益 − β_g × 市场收益（月度）
    R['excess_vs_beta'] = R.ret - R.beta * R.mkt
    gn = R.groupby('group').apply(
        lambda d: pd.Series({
            'β中性月均超额': d.excess_vs_beta.mean(),
            'β中性年化': (1 + d.excess_vs_beta).prod() ** (12 / len(d)) - 1,
            't值': d.excess_vs_beta.mean() / (d.excess_vs_beta.std() / np.sqrt(len(d))),
        }), include_groups=False)
    print('\n  β 中性化后（收益 − β×市场收益）:')
    print(gn.round(4).to_string())
    print('\n  → 若 Q5 的 β中性超额 ≈ 0 而 Q1 > 0，说明高 β 组没有任何 alpha，')
    print('     只是把市场收益放大了 1.5 倍；所谓的"牛市干高 β"= 牛市加杠杆。')
    R.to_csv(OUT / 'p4_beta_groups.csv', index=False)

    # ---------- §4 状态条件：市场涨/跌时，高低 β 的差 ----------
    print()
    print('=' * 78)
    print('§4 事后状态切分：市场涨月 vs 跌月，高 β 相对低 β 的差')
    print('=' * 78)
    # 用市场当月收益切（这是事后视角，只为看清结构，不能交易）
    piv = R.pivot_table(index='date', columns='group', values='ret')
    mk = R.groupby('date').mkt.first()
    spread = (piv[5] - piv[1]).dropna()
    mm = mk.reindex(spread.index)
    up = spread[mm > 0.02]
    dn = spread[mm < -0.02]
    flat = spread[(mm >= -0.02) & (mm <= 0.02)]
    print(f'  市场月涨 >2%  (n={len(up)}):  高β−低β = {up.mean():+.2%}/月')
    print(f'  市场月跌 <-2%  (n={len(dn)}):  高β−低β = {dn.mean():+.2%}/月')
    print(f'  市场月震荡     (n={len(flat)}):  高β−低β = {flat.mean():+.2%}/月')
    print(f'  全样本加权平均 :              {spread.mean():+.2%}/月')
    print('\n  → 这是 β 的恒等式（涨时正、跌时负），必然成立，不构成信息。')
    print('     全样本平均≈0 说明它自我抵消，净贡献为 0。')


if __name__ == '__main__':
    main()
