#!/usr/bin/env python3
"""tl_plot：分层择时结论图

四张子图：
  ① 净值：B1 不择时 / L1a 只调A股 / L2 每簇 / L3 逐只（同一信号 SMA200）
  ② 回撤：同上
  ③ 分层增量：10 个信号在 4 层的夏普，按 L2−L1a 排序（回答"择大盘 vs 择单只"）
  ④ 安慰剂：L2 最优信号的真实夏普 vs 300 次循环移位分布
"""
from __future__ import annotations

import sys
from pathlib import Path

import matplotlib
matplotlib.use('Agg')
import matplotlib.dates as mdates
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import tl_core as T

OUT = HERE / 'out_tl'
PIC = Path('/workspace/timing_v2.png')

plt.rcParams['font.sans-serif'] = ['Noto Sans CJK SC', 'Noto Sans CJK JP',
                                   'WenQuanYi Zen Hei', 'DejaVu Sans']
plt.rcParams['axes.unicode_minus'] = False
plt.rcParams['figure.dpi'] = 150
plt.rcParams['savefig.dpi'] = 150

C_BASE = '#9a9a9a'
C_L1 = '#e08a3c'
C_L2 = '#2f6fd0'
C_L3 = '#7a4fa0'
C_BAD = '#c0392b'
C_GOOD = '#2e7d32'


def main():
    navs = pd.read_csv(OUT / 'p2_navs.csv', index_col=0, parse_dates=True)
    R = pd.read_csv(OUT / 'p2_l123.csv')
    p_b1 = T.perf(T.to_rets(navs['B1']))

    fig = plt.figure(figsize=(12.6, 8.6))
    gs = fig.add_gridspec(2, 2, height_ratios=[1.25, 1.0],
                          hspace=0.30, wspace=0.19,
                          left=0.078, right=0.985, top=0.855, bottom=0.098)

    # ---------------------------------------------------------- ① 净值
    ax = fig.add_subplot(gs[0, 0])
    pick = [('B1', 'B1 不择时（六簇等权）', C_BASE, 2.2, '-'),
            ('L1a_SMA200', 'L1a 只调 A 股', C_L1, 1.6, '-'),
            ('L2_SMA200', 'L2 每簇各自（SMA200）', C_L2, 2.0, '-'),
            ('L2_TSscaled', 'L2 每簇各自（12M动量×波动）', C_L2, 1.5, '--'),
            ('L3_SMA200', 'L3 逐只', C_L3, 1.6, '-')]
    for k, lab, c, lw, ls in pick:
        if k not in navs.columns:
            continue
        s = navs[k].dropna()
        p = T.perf(T.to_rets(s))
        ax.plot(s.index, s.values, color=c, lw=lw, ls=ls,
                label=f'{lab}   {p["年化"]*100:.1f}% / {p["最大回撤"]*100:.1f}% / {p["夏普"]:.2f}')
    ax.set_yscale('log')
    ax.yaxis.set_major_formatter(matplotlib.ticker.FuncFormatter(lambda v, _: f'{v:g}x'))
    ax.yaxis.set_minor_formatter(matplotlib.ticker.NullFormatter())
    ax.set_title('① 净值（对数）  年化 / 最大回撤 / 夏普', loc='left', pad=6, fontsize=10)
    ax.legend(frameon=False, fontsize=7.3, loc='upper left', labelspacing=0.35,
              handlelength=1.8)
    ax.grid(True, axis='y', alpha=0.3)

    # ---------------------------------------------------------- ② 回撤
    ax2 = fig.add_subplot(gs[0, 1])
    for k, lab, c, lw, ls in pick:
        if k not in navs.columns:
            continue
        s = navs[k].dropna()
        dd = (s / s.cummax() - 1) * 100
        ax2.plot(dd.index, dd.values, color=c, lw=lw, ls=ls)
    ax2.axhline(-10, color='#bbb', lw=0.7, ls=':')
    ax2.set_title('② 回撤（%，颜色同①）', loc='left', pad=6, fontsize=10)
    ax2.grid(True, axis='y', alpha=0.3)
    ax2.set_ylabel('%', fontsize=8)

    for a in (ax, ax2):
        a.xaxis.set_major_locator(mdates.YearLocator(2))
        a.xaxis.set_major_formatter(mdates.DateFormatter('%Y'))
        for sp in ('top', 'right'):
            a.spines[sp].set_visible(False)
        a.tick_params(labelsize=8)

    # ---------------------------------------------------------- ③ 分层夏普
    ax3 = fig.add_subplot(gs[1, 0])
    piv = R.pivot(index='信号', columns='层', values='夏普')
    for c in ('L1a', 'L1b', 'L2', 'L3'):
        if c not in piv.columns:
            piv[c] = np.nan
    piv = piv.sort_values('L2')
    y = np.arange(len(piv))
    h = 0.20
    for i, (c, lab, col) in enumerate([('L1a', 'L1a 只调A股', C_L1),
                                       ('L1b', 'L1b 全组合', '#b9a24d'),
                                       ('L2', 'L2 每簇', C_L2),
                                       ('L3', 'L3 逐只', C_L3)]):
        ax3.barh(y + (i - 1.5) * h, piv[c].values, height=h, color=col, label=lab)
    ax3.axvline(p_b1['夏普'], color=C_BAD, lw=1.2, ls='--')

    ax3.set_yticks(y)
    ax3.set_yticklabels(piv.index, fontsize=8)
    ax3.set_title(f'③ 同一信号在四层的夏普（红虚线 = B1 基准 {p_b1["夏普"]:.2f}）',
                  loc='left', pad=6, fontsize=10)
    h3, l3 = ax3.get_legend_handles_labels()
    fig.legend(h3, l3, loc='lower center', ncol=4, frameon=False,
               fontsize=7.8, bbox_to_anchor=(0.52, 0.012), handlelength=1.4,
               columnspacing=1.8)
    ax3.grid(True, axis='x', alpha=0.3)
    for sp in ('top', 'right'):
        ax3.spines[sp].set_visible(False)
    ax3.tick_params(labelsize=8)

    # ---------------------------------------------------------- ④ 同回撤超额
    ax4 = fig.add_subplot(gs[1, 1])
    D = pd.read_csv(OUT / 'p3_same_dd.csv')
    D = D.sort_values('超额', ascending=True).tail(10)
    lab = [k.replace('_', ' ') for k in D.策略]
    col = [C_L3 if k.startswith('L3') else (C_L2 if k.startswith('L2')
           else (C_L1 if k.startswith('L1a') else '#b9a24d')) for k in D.策略]
    ax4.barh(np.arange(len(D)), D.超额.values, color=col, height=0.62)
    for i2, (v, y_) in enumerate(zip(D.超额.values, D.年化.values)):
        ax4.text(v + 0.06, i2, f'{v:+.2f}pp  (年化 {y_:.1f}%)',
                 va='center', fontsize=7.0, color='#333')
    ax4.set_yticks(np.arange(len(D)))
    ax4.set_yticklabels(lab, fontsize=7.6)
    ax4.axvline(0, color='#888', lw=0.9)
    ax4.set_xlim(0, D.超额.max() * 1.55)
    ax4.set_xlabel('同一最大回撤下，相对「B1 按比例缩仓」的超额（pp/年）', fontsize=7.8)
    ax4.set_title('④ 同回撤超额：择时是不是只是"降仓位"', loc='left', pad=6, fontsize=10)
    ax4.grid(True, axis='x', alpha=0.3)
    for sp in ('top', 'right'):
        ax4.spines[sp].set_visible(False)
    ax4.tick_params(labelsize=7.6)

    fig.text(0.078, 0.962, 'ETF 择时：择的是什么"时"',
             fontsize=14, fontweight='bold', va='top')
    fig.text(0.078, 0.930,
             'B1 六簇等权 · 2016-01→2026-11 · 月频调仓 · 单边 5bp     '
             'L1a 只调 A 股 β   /   L1b 全组合同一个 β   /   '
             'L2 每簇一个 β   /   L3 每只一个 β',
             fontsize=7.6, color='#666', va='top')

    fig.savefig(PIC, bbox_inches='tight', facecolor='white')
    print(f'→ {PIC}')


if __name__ == '__main__':
    main()
