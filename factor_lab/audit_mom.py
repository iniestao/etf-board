#!/usr/bin/env python3
"""对「MOM20 + 状态切换 + 相关性去重」这套做审计：一个 20 日动量凭什么做出夏普 1.0？

七项检验：
 1  前视偏差     t 日收盘出信号，回测却从 t 日收盘就开始赚 —— 改成 t+1
 2  安慰剂①      同池纯随机抽 8 只 × 400 次，真实策略排第几
 3  安慰剂②      随机顺序 + 同样的相关性贪心 —— 分离「动量」和「低相关约束」各占多少
 4  显著性        每期收益的 t 值。35 个独立观测，不是 700 个交易日
 5  参数谱        MOM5/10/20/40/60/120，只有 20 好就是拟合噪声
 6  分段            按半年切，看超额集中在哪一段
 7  剔除赢家        把样本期涨幅前 30 的 ETF 整只剔掉再跑
 8  分层            MOM20 五分位的收益单调性

运行：cd etf_board && python3 factor_lab/audit_mom.py
"""
from __future__ import annotations

import sys

import numpy as np
import pandas as pd

sys.path.insert(0, 'factor_lab')
from dedup_test import CORR_WIN, WARM, index_tag, load, perf  # noqa: E402

COST = 5e-4
REBAL = 20
CORR_MAX = 0.80
TOP_N = 8
N_PLACEBO = 400


# ------------------------------------------------------------------ 准备
def prep(lag: int = 1, mom_win: int = 20):
    """lag=1 是无前视版本（t 日收盘出信号，t+1 开始持有）。"""
    close, amt_ma, tradable = load()
    tag = index_tag(close)
    ret1 = close.pct_change(fill_method=None)
    mom = close.pct_change(mom_win, fill_method=None)
    vol20 = ret1.rolling(20, min_periods=15).std()
    mkt_vol = vol20.where(tradable).median(axis=1)
    mkt_rank = mkt_vol.rolling(WARM, min_periods=60).rank(pct=True)

    dates = close.index
    idxs = list(range(WARM, len(dates), REBAL))
    periods = []

    for k, i in enumerate(idxs):
        t = dates[i]
        live = tradable.loc[t]
        codes = live[live].index
        if len(codes) < 30:
            continue
        sub = pd.DataFrame({'tag': tag[codes], 'amt': amt_ma.loc[t, codes]})
        cand = list(sub.sort_values('amt', ascending=False)
                    .groupby('tag').head(1).index)

        j = idxs[k + 1] if k + 1 < len(idxs) else len(dates)
        # 关键：信号在 t 日收盘可得，所以持仓收益必须从 t+1 开始
        lo = i + lag
        hi = min(j + lag, len(dates))
        hold = ret1.iloc[lo:hi]
        if len(hold) < 5:
            continue

        R = ret1.loc[:t, cand].iloc[-CORR_WIN:]
        Cm = R.corr()

        hv = bool(mkt_rank.loc[t] > 0.6) if pd.notna(mkt_rank.loc[t]) else False
        m = mom.loc[t, cand].dropna()
        sig = (-m if hv else m).sort_values(ascending=False)

        periods.append(dict(t=t, cand=cand, hold=hold, Cm=Cm,
                            sig=sig, mom=m, hv=hv))
    return periods, close


def greedy(p, order, n=TOP_N, thr=CORR_MAX):
    """按给定顺序做相关性贪心，用 numpy 加速。"""
    cols = p['Cm'].columns
    pos = {c: i for i, c in enumerate(cols)}
    M = p['Cm'].to_numpy()
    idx, pk = [], []
    for c in order:
        ci = pos.get(c)
        if ci is None:
            continue
        ok = True
        for qi in idx:
            v = M[ci, qi]
            if v == v and abs(v) >= thr:
                ok = False
                break
        if ok:
            idx.append(ci)
            pk.append(c)
            if len(pk) >= n:
                break
    return pk


def simulate(periods, picker, cost=COST):
    rs, pr, prev_w = [], [], None
    for p in periods:
        pk = [c for c in picker(p) if c in p['hold'].columns]
        if len(pk) < 2:
            continue
        w = pd.Series(1.0 / len(pk), index=pk)
        r = p['hold'][pk].mul(w, axis=1).sum(axis=1, min_count=1)
        if prev_w is not None:
            u = w.index.union(prev_w.index)
            turn = float((w.reindex(u).fillna(0)
                          - prev_w.reindex(u).fillna(0)).abs().sum())
            r = pd.concat([pd.Series([-turn * cost], index=[r.index[0]]),
                           r.iloc[1:]])
        rs.append(r)
        pr.append(float((1 + r).prod() - 1))
        prev_w = w
    return pd.concat(rs).sort_index(), np.array(pr)


def tstat(x):
    x = np.asarray(x, dtype=float)
    x = x[np.isfinite(x)]
    if len(x) < 3 or x.std(ddof=1) == 0:
        return np.nan, len(x)
    return x.mean() / (x.std(ddof=1) / np.sqrt(len(x))), len(x)


def line(txt):
    print('\n' + '=' * 72)
    print(txt)
    print('=' * 72)


# ------------------------------------------------------------------ 检验
def main():
    print('加载数据…')
    p0, close = prep(lag=0)          # 有前视（上一轮用的口径）
    p1, _ = prep(lag=1)              # 无前视
    print(f'调仓期数 {len(p1)}，'
          f'{p1[0]["t"].date()} → {p1[-1]["t"].date()}')

    pickA = lambda p: list(p['sig'].index[:TOP_N])
    pickB = lambda p: greedy(p, list(p['sig'].index))

    line('检验 1  前视偏差：t 日收盘出信号，回测从 t 日收盘就买入')
    r0, _ = simulate(p0, pickB)
    r1, per1 = simulate(p1, pickB)
    a, b = perf(r0), perf(r1)
    print(f'{"口径":<12}{"年化":>9}{"波动":>9}{"回撤":>9}{"夏普":>8}')
    for nm, q in (('t 日买入(旧)', a), ('t+1 买入(新)', b)):
        print(f'{nm:<12}{q["年化"]*100:>8.2f}%{q["波动"]*100:>8.2f}%'
              f'{q["最大回撤"]*100:>8.2f}%{q["夏普"]:>8.2f}')
    print(f'\n→ 前视贡献 {a["夏普"]-b["夏普"]:+.2f} 夏普、'
          f'{(a["年化"]-b["年化"])*100:+.2f}pp 年化')

    line('检验 2/3  安慰剂：同池随机选 8 只，跑 %d 次' % N_PLACEBO)
    rB, perB = simulate(p1, pickB)
    rA, perA = simulate(p1, pickA)
    sB, sA = perf(rB), perf(rA)

    rng = np.random.default_rng(20261127)
    sh_pure, sh_greedy = [], []
    for it in range(N_PLACEBO):
        order_list = [list(rng.permutation(p['cand'])) for p in p1]
        # ① 纯随机前 8 只
        q1 = [o[:TOP_N] for o in order_list]
        # ② 随机顺序 + 同样的相关性贪心
        q2 = [greedy(p, o) for p, o in zip(p1, order_list)]
        # 逐期拼净值（避免重复构造 picker 闭包）
        sh_pure.append(_sharpe_from_picks(p1, q1))
        sh_greedy.append(_sharpe_from_picks(p1, q2))
        if (it + 1) % 50 == 0:
            print(f'  {it+1}/{N_PLACEBO} …', flush=True)

    sh_pure = np.array(sh_pure)
    sh_greedy = np.array(sh_greedy)

    def pct_of(v, arr):
        return float((arr < v).mean() * 100)

    print(f'\n{"方案":<26}{"夏普":>8}{"安慰剂中位":>12}{"安慰剂90分位":>13}{"分位":>8}')
    print(f'{"A 动量 top8 不去重":<26}{sA["夏普"]:>8.2f}'
          f'{np.median(sh_pure):>12.2f}{np.percentile(sh_pure,90):>13.2f}'
          f'{pct_of(sA["夏普"], sh_pure):>7.0f}%')
    print(f'{"B 动量 top8 + 相关性":<26}{sB["夏普"]:>8.2f}'
          f'{np.median(sh_greedy):>12.2f}{np.percentile(sh_greedy,90):>13.2f}'
          f'{pct_of(sB["夏普"], sh_greedy):>7.0f}%')
    print(f'\n纯随机分布: 中位 {np.median(sh_pure):.2f}  '
          f'5%~95% [{np.percentile(sh_pure,5):.2f}, {np.percentile(sh_pure,95):.2f}]')
    print(f'随机+相关性: 中位 {np.median(sh_greedy):.2f}  '
          f'5%~95% [{np.percentile(sh_greedy,5):.2f}, {np.percentile(sh_greedy,95):.2f}]')
    print(f'\n→ 「相关性约束」本身带来的夏普增量（中位差）'
          f' {np.median(sh_greedy)-np.median(sh_pure):+.2f}')
    print(f'→ 「动量信号」在相关性约束之上的增量（分位差）'
          f' {sB["夏普"]-np.median(sh_greedy):+.2f}')

    line('检验 4  显著性：每期的 t 值（%d 个独立观测）' % len(perB))
    for nm, arr in (('A 不去重', perA), ('B 去重', perB),
                    ('BASE 全池等权', None)):
        if arr is None:
            continue
        t, n = tstat(arr)
        print(f'  {nm:<16} 每期均值 {arr.mean()*100:>6.3f}%  '
              f'标准差 {arr.std(ddof=1)*100:>5.2f}%  t = {t:>5.2f}  n = {n}')
    base = p1  # 全池等权
    rBASE, perBASE = simulate(p1, lambda p: list(p['cand']))
    t, n = tstat(perBASE)
    print(f'  {"BASE 全池等权":<16} 每期均值 {perBASE.mean()*100:>6.3f}%  '
          f'标准差 {perBASE.std(ddof=1)*100:>5.2f}%  t = {t:>5.2f}  n = {n}')
    t, n = tstat(perB - perBASE)
    print(f'  {"B − BASE 超额":<16} 每期均值 {(perB-perBASE).mean()*100:>6.3f}%  '
          f't = {t:>5.2f}')
    print(f'\n  （上一轮报的夏普 {a["夏普"]:.2f} 是按 700 个交易日算的，'
          f'自由度虚高；按 {len(perB)} 个独立期算，t 才是真实水平）')

    line('检验 5  参数谱：不同动量窗口')
    print(f'{"窗口":<8}{"年化":>9}{"回撤":>9}{"夏普":>8}{"夏普(BASE)":>12}')
    for w in (5, 10, 20, 40, 60, 120):
        pw, _ = prep(lag=1, mom_win=w)
        rw, _ = simulate(pw, pickB)
        rb, _ = simulate(pw, lambda p: list(p['cand']))
        q, qb = perf(rw), perf(rb)
        print(f'MOM{w:<5}{q["年化"]*100:>8.2f}%{q["最大回撤"]*100:>8.2f}%'
              f'{q["夏普"]:>8.2f}{qb["夏普"]:>12.2f}')

    line('检验 6  分段：超额集中在哪一段')
    half = rB.groupby([rB.index.year, (rB.index.month > 6) * 1]) \
        .apply(lambda x: (1 + x).prod() - 1)
    halfb = rBASE.groupby([rBASE.index.year, (rBASE.index.month > 6) * 1]) \
        .apply(lambda x: (1 + x).prod() - 1)
    print(f'{"区间":<12}{"B 收益":>10}{"BASE":>10}{"超额":>10}')
    for k in half.index:
        print(f'{k[0]}H{1+k[1]:<9}{half[k]*100:>9.2f}%{halfb[k]*100:>9.2f}%'
              f'{(half[k]-halfb[k])*100:>9.2f}%')

    line('检验 7  剔除赢家：删掉样本期涨幅前 30 的 ETF')
    tot = (close.iloc[-1] / close.iloc[0] - 1).dropna()
    winners = set(tot.nlargest(30).index)
    print(f'  剔除样本（涨幅前 5）: '
          f'{[(c, f"{v*100:.0f}%") for c, v in tot.nlargest(5).items()]}')
    p_ex = []
    for p in p1:
        q = dict(p)
        q['cand'] = [c for c in p['cand'] if c not in winners]
        # sig 与 Cm 不用改：picker 只从 order 里取，order 来自 sig
        q['sig'] = p['sig'][[c for c in p['sig'].index if c not in winners]]
        p_ex.append(q)
    rX, perX = simulate(p_ex, pickB)
    rXb, _ = simulate(p_ex, lambda p: list(p['cand']))
    qx, qxb = perf(rX), perf(rXb)
    print(f'\n{"":<14}{"年化":>9}{"回撤":>9}{"夏普":>8}')
    print(f'{"B 全样本":<14}{sB["年化"]*100:>8.2f}%{sB["最大回撤"]*100:>8.2f}%'
          f'{sB["夏普"]:>8.2f}')
    print(f'{"B 剔赢家":<14}{qx["年化"]*100:>8.2f}%{qx["最大回撤"]*100:>8.2f}%'
          f'{qx["夏普"]:>8.2f}')
    print(f'{"BASE 剔赢家":<14}{qxb["年化"]*100:>8.2f}%'
          f'{qxb["最大回撤"]*100:>8.2f}%{qxb["夏普"]:>8.2f}')

    line('检验 8  MOM20 五分位的持有期收益（%），每期独立排序')
    rows = []
    for p in p1:
        m = p['mom'].dropna()
        if len(m) < 50:
            continue
        q = pd.qcut(m.rank(method='first'), 5, labels=False)
        for g in range(5):
            cs = [c for c in m.index[q == g] if c in p['hold'].columns]
            if cs:
                rows.append(dict(q=g, ret=float(
                    (1 + p['hold'][cs].mean(axis=1)).prod() - 1)))
    D = pd.DataFrame(rows)
    g = D.groupby('q').ret.agg(['mean', 'median', 'count'])
    g[['mean', 'median']] *= 100
    print(g.round(3).to_string())
    print('\n（若单调性成立 → 信号有信息；若 Q1≈Q5 → 头部 8 只的收益是噪声）')

    line('汇总：这套策略的夏普，来源拆解')
    print(f'  上一轮报告值（有前视 / 日频自由度）        {a["夏普"]:.2f}')
    print(f'  修正前视后                                {sB["夏普"]:.2f}')
    print(f'  同期「随机+相关性去重」安慰剂中位          {np.median(sh_greedy):.2f}')
    print(f'  同期「纯随机」安慰剂中位                  {np.median(sh_pure):.2f}')

    pd.DataFrame({'pure': sh_pure, 'greedy': sh_greedy}).to_csv(
        'factor_lab/out_placebo.csv', index=False)
    print('\n已存 factor_lab/out_placebo.csv')


def _sharpe_from_picks(periods, picks):
    rs, prev_w = [], None
    for p, pk in zip(periods, picks):
        pk = [c for c in pk if c in p['hold'].columns]
        if len(pk) < 2:
            continue
        w = pd.Series(1.0 / len(pk), index=pk)
        r = p['hold'][pk].mul(w, axis=1).sum(axis=1, min_count=1)
        if prev_w is not None:
            u = w.index.union(prev_w.index)
            turn = float((w.reindex(u).fillna(0)
                          - prev_w.reindex(u).fillna(0)).abs().sum())
            r = pd.concat([pd.Series([-turn * COST], index=[r.index[0]]),
                           r.iloc[1:]])
        rs.append(r)
        prev_w = w
    if not rs:
        return np.nan
    return perf(pd.concat(rs).sort_index())['夏普']


if __name__ == '__main__':
    main()
