#!/usr/bin/env python3
"""去重②的参数敏感性：阈值、持仓数、调仓周期。

目的不是找最优参数，是看「去重②优于不去重」这件事在每个格子上是否同向。
如果只在 CORR_MAX=0.8 上成立，那 35 期样本下的单点结果就是噪声。

运行：cd etf_board && python3 factor_lab/grid_dedup.py
"""
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, 'factor_lab')
from dedup_test import perf, run  # noqa: E402

ROWS = []


def add(tag, **kw):
    out, L = run(**kw)
    b = {k: perf(v) for k, v in out.items()}
    ROWS.append(dict(
        组=tag, 参数=', '.join(f'{k}={v}' for k, v in kw.items()) or '默认',
        年化A=b['A']['年化'], 年化B=b['B']['年化'],
        回撤A=b['A']['最大回撤'], 回撤B=b['B']['最大回撤'],
        夏普A=b['A']['夏普'], 夏普B=b['B']['夏普'],
        ρA=L.ρA.mean(), ρB=L.ρB.mean(),
    ))
    r = ROWS[-1]
    print(f"  {tag:<26s} 年化 {r['年化A']*100:6.2f} → {r['年化B']*100:6.2f}  "
          f"回撤 {r['回撤A']*100:7.2f} → {r['回撤B']*100:7.2f}  "
          f"夏普 {r['夏普A']:.2f} → {r['夏普B']:.2f}  "
          f"Δ夏普 {r['夏普B']-r['夏普A']:+.2f}")


def main():
    print('\n## 1. 相关性阈值（top12 / rebal20）')
    for c in (0.60, 0.70, 0.80, 0.90, 0.95):
        add(f'CORR_MAX={c}', corr_max=c)

    print('\n## 2. 持仓数（CORR_MAX=0.8 / rebal20）')
    for n in (6, 8, 12, 20):
        add(f'TOP_N={n}', top_n=n)

    print('\n## 3. 调仓周期（CORR_MAX=0.8 / top12）')
    for rb in (10, 20, 40):
        add(f'REBAL={rb}', rebal=rb)

    T = pd.DataFrame(ROWS)
    print('\n## 汇总：Δ夏普 为正的格子数')
    ok = (T['夏普B'] - T['夏普A'] > 0).sum()
    print(f'  {ok} / {len(T)} 个格子去重②的夏普更高')
    print(f'  Δ夏普 中位数 {(T["夏普B"]-T["夏普A"]).median():+.3f}，'
          f'均值 {(T["夏普B"]-T["夏普A"]).mean():+.3f}')
    print(f'  回撤改善（B 更浅）的格子 {(T["回撤B"] > T["回撤A"]).sum()} / {len(T)}')
    T.to_csv('factor_lab/out_dedup_grid.csv', index=False)
    print('\n已存 factor_lab/out_dedup_grid.csv')


if __name__ == '__main__':
    main()
