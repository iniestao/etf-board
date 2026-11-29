#!/usr/bin/env python3
"""审计结果图：为什么「一个 20 日动量」的夏普 1.03 站不住。"""
from __future__ import annotations

import sys

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

sys.path.insert(0, 'factor_lab')
from audit_mom import greedy, prep, simulate  # noqa: E402
from dedup_test import perf  # noqa: E402

plt.rcParams['font.sans-serif'] = ['Noto Sans CJK JP', 'DejaVu Sans']
plt.rcParams['axes.unicode_minus'] = False
plt.rcParams['figure.dpi'] = 160


def main():
    ps, _ = prep(lag=1)
    rB, _ = simulate(ps, lambda p: greedy(p, list(p['sig'].index)))
    rBase, _ = simulate(ps, lambda p: list(p['cand']))
    sB = perf(rB)['夏普']
    pl = pd.read_csv('factor_lab/out_placebo.csv')

    fig = plt.figure(figsize=(12.4, 3.9))
    gs = fig.add_gridspec(1, 3, width_ratios=[1.25, 1.15, 1.0],
                          wspace=0.30, left=0.055, right=0.985,
                          top=0.80, bottom=0.19)

    # --- ① 安慰剂分布
    ax = fig.add_subplot(gs[0])
    ax.hist(pl.pure, bins=34, color='#b9c6d8', edgecolor='white',
            linewidth=0.6, label='随机选 8 只（400 次）')
    ax.hist(pl.greedy, bins=34, color='#8fa8c8', alpha=0.55,
            edgecolor='white', linewidth=0.6, label='随机 + 相关性去重')
    ax.axvline(sB, color='#c0392b', lw=2.0, label=f'真实策略  {sB:.2f}')
    ax.axvline(pl.pure.max(), color='#6b7a8f', lw=1.2, ls=':',
               label=f'随机最好一次  {pl.pure.max():.2f}')
    ax.set_title('① 安慰剂：随便选 8 只能做到多少', loc='left', fontsize=9.5)
    ax.set_xlabel('夏普', fontsize=8.5)
    ax.set_ylabel('次数', fontsize=8.5)
    ax.legend(frameon=False, fontsize=7.4, loc='upper left')
    ax.grid(True, axis='y', lw=0.5, alpha=0.5)

    # --- ② 分段超额
    ax = fig.add_subplot(gs[1])
    key = [rB.index.year, (rB.index.month > 6).astype(int)]
    hB = rB.groupby(key).apply(lambda x: (1 + x).prod() - 1)
    hS = rBase.groupby(key).apply(lambda x: (1 + x).prod() - 1)
    exc = (hB - hS) * 100
    lab = [f'{k[0]}H{1+k[1]}' for k in exc.index]
    col = ['#c0392b' if v > 0 else '#27ae60' for v in exc.values]
    bars = ax.bar(range(len(exc)), exc.values, color=col, width=0.62)
    for b, v in zip(bars, exc.values):
        ax.text(b.get_x() + b.get_width() / 2, v + (0.9 if v > 0 else -0.9),
                f'{v:+.1f}', ha='center', fontsize=7.4,
                va='bottom' if v > 0 else 'top', color='#333')
    ax.set_ylim(min(exc.values) - 5.5, max(exc.values) + 5.5)
    ax.axhline(0, color='#666', lw=0.9)
    ax.set_xticks(range(len(lab)))
    ax.set_xticklabels(lab, fontsize=7.8)
    ax.set_title('② 超额全在两个半年里', loc='left', fontsize=9.5)
    ax.set_ylabel('相对全池等权（pp）', fontsize=8.5)
    ax.grid(True, axis='y', lw=0.5, alpha=0.5)
    ax.text(0.02, 0.97, '去掉最高两段 → −0.9pp/年', transform=ax.transAxes,
            fontsize=7.6, color='#444', va='top', ha='left',
            bbox=dict(boxstyle='round,pad=0.30', fc='#f4f1ea', ec='none'))

    # --- ③ 分层
    ax = fig.add_subplot(gs[2])
    rows = []
    for p in ps:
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
    mu = D.groupby('q').ret.mean() * 100
    ax.bar(range(5), mu.values, color='#7f9bb8', width=0.62)
    for i, v in enumerate(mu.values):
        ax.text(i, v + 0.03, f'{v:.2f}', ha='center', fontsize=7.4, color='#333')
    ax.set_xticks(range(5))
    ax.set_xticklabels(['Q1\n最弱', 'Q2', 'Q3', 'Q4', 'Q5\n最强'], fontsize=7.6)
    ax.set_title('③ 按动量排序五分位：不单调', loc='left', fontsize=9.5)
    ax.set_ylabel('每期平均收益（%）', fontsize=8.5)
    ax.grid(True, axis='y', lw=0.5, alpha=0.5)
    ax.set_ylim(0, max(mu.values) * 1.30)
    ax.text(0.97, 0.94, 'Q5 还不如 Q3', transform=ax.transAxes,
            fontsize=7.8, color='#c0392b', ha='right', va='top')

    fig.suptitle('一个 20 日动量的夏普 1.03，经不起四项检验',
                 x=0.055, y=0.955, ha='left', fontsize=12.5, weight='bold')
    fig.text(0.055, 0.885, '2024-01 → 2026-11，8 只等权、20 日调仓、单边 5bp，'
             '共 34 个独立调仓期', fontsize=8, color='#666', ha='left')
    fig.savefig('/workspace/audit_mom.png', bbox_inches='tight', facecolor='white')
    print('saved /workspace/audit_mom.png')


if __name__ == '__main__':
    main()
