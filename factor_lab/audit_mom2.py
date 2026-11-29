#!/usr/bin/env python3
"""补充审计：把「1.03 到底算不算数」量化掉。

 1  分层单调性（修正连乘 bug 后）
 2  分段去尾：去掉最好的 1~2 个半年，还剩多少超额
 3  安慰剂分布的最大值：400 次随机里最好的那次是多少
 4  多重检验校正：我在这张池子上试过多少格，最优分位还值多少
"""
from __future__ import annotations

import sys

import numpy as np
import pandas as pd

sys.path.insert(0, 'factor_lab')
from audit_mom import COST, greedy, prep, simulate, tstat  # noqa: E402
from dedup_test import perf  # noqa: E402

TOP_N = 8


def main():
    ps, _ = prep(lag=1)
    pickB = lambda p: greedy(p, list(p['sig'].index))
    pickBase = lambda p: list(p['cand'])
    rB, perB = simulate(ps, pickB)
    rBase, perBase = simulate(ps, pickBase)

    # ---------------------------------------------------------- 1 分层
    print('=' * 72)
    print('1   MOM20 五分位的持有期收益（%，每期独立排序、等权持有 20 日）')
    print('=' * 72)
    rows = []
    for p in ps:
        m = p['mom'].dropna()
        if len(m) < 50:
            continue
        q = pd.qcut(m.rank(method='first'), 5, labels=False)
        for g in range(5):
            cs = [c for c in m.index[q == g] if c in p['hold'].columns]
            if cs:
                rows.append(dict(date=p['t'], q=g, ret=float(
                    (1 + p['hold'][cs].mean(axis=1)).prod() - 1)))
    D = pd.DataFrame(rows)
    tab = D.groupby('q').ret.agg(['mean', 'median', 'count'])
    tab.index = [f'Q{i+1}（{"最弱" if i == 0 else "最强" if i == 4 else ""}）'
                 for i in range(5)]
    tab[['mean', 'median']] *= 100
    print(tab.round(3).to_string())
    spread = (D[D.q == 4].ret.mean() - D[D.q == 0].ret.mean()) * 100
    print(f'\n  Q5 − Q1 价差 {spread:.3f}% / 期')
    mono = all(D[D.q == i].ret.mean() < D[D.q == i + 1].ret.mean() for i in range(4))
    print(f'  严格单调: {"是" if mono else "否"}')

    # ---------------------------------------------------------- 2 去尾
    print('\n' + '=' * 72)
    print('2   分段去尾：全样本超额有多少来自最好的那几个半年')
    print('=' * 72)
    key = [rB.index.year, (rB.index.month > 6).astype(int)]
    hB = rB.groupby(key).apply(lambda x: (1 + x).prod() - 1)
    hBase = rBase.groupby(key).apply(lambda x: (1 + x).prod() - 1)
    exc = (hB - hBase).sort_values(ascending=False)
    print(f'{"区间":<10}{"B":>9}{"BASE":>9}{"超额":>9}')
    for k in exc.index:
        print(f'{k[0]}H{1+k[1]:<8}{hB[k]*100:>8.2f}%{hBase[k]*100:>8.2f}%'
              f'{exc[k]*100:>8.2f}%')
    print()
    for k in (0, 1, 2):
        keep = [x for x in hB.index if x not in list(exc.index[:k])]
        b = (1 + hB[keep]).prod() - 1
        s = (1 + hBase[keep]).prod() - 1
        n_yr = len(keep) / 2
        ann_b = (1 + b) ** (1 / n_yr) - 1
        ann_s = (1 + s) ** (1 / n_yr) - 1
        tag = '全样本' if k == 0 else f'去掉最好 {k} 段'
        print(f'  {tag:<14} B 年化 {ann_b*100:>6.2f}%   BASE {ann_s*100:>6.2f}%   '
              f'超额 {(ann_b-ann_s)*100:>+6.2f}pp')

    # ---------------------------------------------------------- 3 安慰剂极值
    print('\n' + '=' * 72)
    print('3   400 次随机选股里的最好成绩')
    print('=' * 72)
    pl = pd.read_csv('factor_lab/out_placebo.csv')
    for c, nm in (('pure', '纯随机 8 只'), ('greedy', '随机+相关性去重')):
        s = pl[c].dropna()
        print(f'  {nm:<18} 中位 {s.median():.2f}   90分位 '
              f'{s.quantile(.90):.2f}   最大 {s.max():.2f}')
    print(f'  {"真实策略 B":<18} {perf(rB)["夏普"]:.2f}')
    print(f'\n  → 400 次纯随机里最好的一次是 {pl["pure"].max():.2f}，'
          f'真实策略 {perf(rB)["夏普"]:.2f}')

    # ---------------------------------------------------------- 4 多重检验
    print('\n' + '=' * 72)
    print('4   多重检验校正')
    print('=' * 72)
    try:
        g = pd.read_csv('factor_lab/out_grid.csv')
        cells = g['B夏普'].dropna().values
        print(f'  参数网格：{len(cells)} 格，夏普 '
              f'{cells.min():.2f} ~ {cells.max():.2f}，中位 {np.median(cells):.2f}')
    except Exception:
        cells = np.array([])
        print('  （未找到网格 csv）')
    N_TRIES = max(len(cells), 60)
    p_obs = float((pl['greedy'] < perf(rB)['夏普']).mean())
    print(f'  本池子上试过的独立配置数 N ≈ {N_TRIES}'
          f'（TOP_N 4 档 × ρ 5 档 × 调仓 3 档 + 动量窗口 6 个）')
    print(f'  最好那次的分位 p = {p_obs:.3f}')
    print(f'  纯噪声下「N 次里至少出现一次这么好」的概率 = '
          f'1 − p^N = {1 - p_obs**N_TRIES:.1%}')
    print(f'  → 校正后的显著性 ≈ {(p_obs**N_TRIES):.2%}，'
          f'{"不显著" if p_obs**N_TRIES > 0.1 else "勉强显著"}')

    # ---------------------------------------------------------- 5 期频显著性
    print('\n' + '=' * 72)
    print('5   期频 t 值（34 个独立观测）')
    print('=' * 72)
    for nm, a in (('B', perB), ('BASE', perBase), ('B − BASE', perB - perBase)):
        t, n = tstat(a)
        print(f'  {nm:<10} 均值 {a.mean()*100:>6.3f}%  t = {t:>5.2f}  n = {n}')
    t, n = tstat(perB)
    print(f'\n  34 期、t={t:.2f} 的 95% 置信区间（年化）：'
          f'[{perf(rB)["年化"]*100 - 1.96*perB.std(ddof=1)*np.sqrt(250/20)*100:.1f}%, '
          f'{perf(rB)["年化"]*100 + 1.96*perB.std(ddof=1)*np.sqrt(250/20)*100:.1f}%]')


if __name__ == '__main__':
    main()
