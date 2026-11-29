#!/usr/bin/env python3
"""净值对比：全池等权 / 纯动量 / 状态切换 / 切换+去重 / a060 因子。

复权后重画——上一版用未复权收盘价，除权日的假阴线恰好落在「持有到那天」的
组合上，把 A 的回撤从真实的 −20.7% 放大成了 −33.1%，整个结论因此走偏。

运行：cd etf_board && python3 factor_lab/plot_dedup.py
"""
import sys

import matplotlib
matplotlib.use('Agg')
import matplotlib.dates as mdates
import matplotlib.pyplot as plt
import matplotlib.ticker as mticker
import pandas as pd

sys.path.insert(0, 'factor_lab')
from dedup_test import perf, run  # noqa: E402

plt.rcParams.update({
    'figure.facecolor': 'white', 'axes.facecolor': 'white',
    'axes.edgecolor': '#d8dde5', 'axes.linewidth': 0.8,
    'grid.color': '#eef1f5', 'grid.linewidth': 0.8,
    'font.size': 9, 'axes.titlesize': 10, 'axes.labelsize': 9,
    'xtick.color': '#5a6472', 'ytick.color': '#5a6472',
    'axes.labelcolor': '#3a4250', 'text.color': '#3a4250',
})


def main():
    out, _L = run(top_n=8)          # 这张图画 TOP_N=8 那套

    # a060 单因子的净值从 factor_bt.py 的产物读回来
    navs = pd.read_csv('factor_lab/out_factor_nav.csv',
                       index_col=0, parse_dates=True)
    a060 = navs['a060 top12'].pct_change().dropna()

    SERIES = [
        ('BASE  pool equal-weight', out['BASE'], '#8b95a5', 1.5),
        ('C  pure MOM20, no switch', out['C'], '#c0392b', 1.4),
        ('A  top8, no corr dedup', out['A'], '#e08a3c', 1.7),
        ('B  top8 + corr<0.8', out['B'], '#2f6fd0', 2.1),
        ('a060  Alpha101 single', a060, '#2e8b57', 1.5),
    ]

    fig, (ax1, ax2) = plt.subplots(
        1, 2, figsize=(11.8, 4.6), gridspec_kw={'width_ratios': [1.45, 1]})

    for label, r, c, lw in SERIES:
        p = perf(r)
        eq = (1 + r).cumprod()
        lab = (f'{label}   {p["年化"]*100:.1f}% / {p["最大回撤"]*100:.1f}% / '
               f'{p["夏普"]:.2f}')
        ax1.plot(eq.index, eq.values, color=c, lw=lw, label=lab)
        dd = eq / eq.cummax() - 1
        ax2.plot(dd.index, dd.values * 100, color=c, lw=lw)

    ax1.set_yscale('log')
    ax1.set_title('Cumulative NAV (log scale)', loc='left', pad=8)
    ax1.grid(True, axis='y')
    ax1.legend(frameon=False, fontsize=8.2, loc='upper left',
               labelspacing=0.5, handlelength=1.6)
    ax1.yaxis.set_major_locator(mticker.FixedLocator([0.9, 1.0, 1.25, 1.6, 2.0]))
    ax1.yaxis.set_major_formatter(mticker.FuncFormatter(lambda v, _: f'{v:g}x'))
    ax1.yaxis.set_minor_formatter(mticker.NullFormatter())
    ax1.set_ylabel('NAV')

    ax2.set_title('Drawdown', loc='left', pad=8)
    ax2.grid(True, axis='y')
    ax2.set_ylabel('%')
    ax2.axhline(0, color='#c8ced8', lw=0.8)

    for ax in (ax1, ax2):
        for sp in ('top', 'right'):
            ax.spines[sp].set_visible(False)
        ax.xaxis.set_major_locator(mdates.MonthLocator(bymonth=(1, 7)))
        ax.xaxis.set_major_formatter(mdates.DateFormatter('%Y-%m'))
        for lb in ax.get_xticklabels():
            lb.set_rotation(0)

    fig.suptitle('ETF cross-section after dividend adjustment   '
                 '2024-01 → 2026-11, 20-day rebalance, 5bp one-way'
                 '   |   legend: annual / maxDD / Sharpe',
                 x=0.012, ha='left', fontsize=10.5, y=0.985)
    fig.tight_layout(rect=[0, 0.01, 1, 0.96])
    fig.savefig('/workspace/dedup_result.png', dpi=170)
    print('saved /workspace/dedup_result.png')
    for label, r, c, lw in SERIES:
        p = perf(r)
        print(f'{label:<28s} 年化 {p["年化"]*100:6.2f}%  波动 {p["波动"]*100:6.2f}%  '
              f'回撤 {p["最大回撤"]*100:7.2f}%  夏普 {p["夏普"]:.2f}')


if __name__ == '__main__':
    main()
