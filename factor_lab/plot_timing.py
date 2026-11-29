#!/usr/bin/env python3
"""择时检验图：横截面没 alpha，时序上到底有没有。"""
from __future__ import annotations

import sys

import matplotlib
matplotlib.use('Agg')
import matplotlib.dates as mdates
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

sys.path.insert(0, 'factor_lab')
from dedup_test import perf  # noqa: E402
from timing2 import (BT_START, bt, build, half_tab, s_ma, s_ts,  # noqa: E402
                     s_voltgt)

plt.rcParams['font.sans-serif'] = ['Noto Sans CJK JP', 'DejaVu Sans']
plt.rcParams['axes.unicode_minus'] = False
plt.rcParams['figure.dpi'] = 160


def main():
    close, mkt, nav, vol, ok = build('all')
    mkt_vol = mkt.rolling(20, min_periods=15).std() * np.sqrt(250)

    sigs = {
        '买入持有': pd.Series(1.0, index=mkt.index),
        'MA200': s_ma(nav, 200),
        'TSMOM120': s_ts(nav, 120),
        'vol分位>0.8减半': pd.Series(
            np.where(mkt_vol.rolling(250, min_periods=60).rank(pct=True) > 0.8,
                     0.5, 1.0), index=mkt.index),
    }
    rs = {k: bt(mkt, v) for k, v in sigs.items()}

    fig = plt.figure(figsize=(12.6, 6.9))
    gs = fig.add_gridspec(2, 3, height_ratios=[1.22, 1.0],
                          width_ratios=[1.5, 1.15, 1.0],
                          hspace=0.42, wspace=0.28,
                          left=0.055, right=0.985, top=0.855, bottom=0.135)

    # ---------------------------------------------------------- ① 净值
    ax = fig.add_subplot(gs[0, :2])
    cols = {'买入持有': '#8a8f98', 'MA200': '#c0392b',
            'TSMOM120': '#2f6fd0', 'vol分位>0.8减半': '#b8860b'}
    for k in ('买入持有', 'vol分位>0.8减半', 'TSMOM120', 'MA200'):
        q = perf(rs[k])
        nv = (1 + rs[k]).cumprod()
        ax.plot(nv.index, nv.values, color=cols[k], lw=2.1 if k != '买入持有' else 1.9,
                ls='--' if k == 'vol分位>0.8减半' else '-',
                label=f'{k}   {q["年化"]*100:.1f}%  /  {q["最大回撤"]*100:.1f}%  /  {q["夏普"]:.2f}')
    ax.set_ylabel('净值', fontsize=8.5)
    ax.set_title('① 全池等权：趋势跟踪 vs 波动率择时 vs 躺平', loc='left', fontsize=9.5)
    h, l = ax.get_legend_handles_labels()
    fig.legend(h, l, loc='lower center', ncol=4, frameon=False, fontsize=8.2,
               bbox_to_anchor=(0.52, 0.005), handlelength=2.0,
               title='年化  /  最大回撤  /  夏普', title_fontsize=7.6)
    ax.grid(True, lw=0.5, alpha=0.45)
    ax.xaxis.set_major_locator(mdates.MonthLocator(bymonth=(1, 7)))
    ax.xaxis.set_major_formatter(mdates.DateFormatter('%y-%m'))
    ax.set_ylim(0.75, 1.56)
    for d, txt, ha in (('2024-01-15', '24-01 暴跌', 'center'),
                       ('2024-09-25', '924 行情', 'left'),
                       ('2026-06-20', '2026H2', 'right')):
        ax.axvline(pd.Timestamp(d), color='#c4c4c4', lw=0.9, ls=':')
        ax.text(pd.Timestamp(d), 1.545, txt, fontsize=6.9, color='#8a8a8a',
                va='top', ha=ha)


    # ---------------------------------------------------------- ② 仓位带
    ax = fig.add_subplot(gs[0, 2])
    p = sigs['MA200'].shift(1).loc[rs['MA200'].index]
    ax.fill_between(p.index, 0, p.values, step='post', color='#c0392b',
                    alpha=0.22, linewidth=0)
    ax.step(p.index, p.values, where='post', color='#c0392b', lw=1.1)
    ax.set_ylim(-0.05, 1.15)
    ax.set_yticks([0, 1])
    ax.set_yticklabels(['空仓', '满仓'], fontsize=8)
    ax.set_title('② MA200 的实际仓位', loc='left', fontsize=9.5)
    ax.grid(True, lw=0.5, alpha=0.45)
    ax.xaxis.set_major_locator(mdates.MonthLocator(bymonth=(1, 7)))
    ax.xaxis.set_major_formatter(mdates.DateFormatter('%y-%m'))
    ax.tick_params(axis='x', labelsize=7.5)
    ax.text(0.04, 0.90, f'平均持仓 {p.mean()*100:.0f}%\n年换手 5.5 次',
            transform=ax.transAxes, fontsize=7.6, ha='left', va='top',
            color='#6b3030',
            bbox=dict(boxstyle='round,pad=0.26', fc='white', ec='none', alpha=0.8))

    # ---------------------------------------------------------- ③ 分半年
    ax = fig.add_subplot(gs[1, 0])
    hb = half_tab(rs['买入持有']) * 100
    hm = half_tab(rs['MA200']) * 100
    lab = [f'{k[0]}H{1+k[1]}' for k in hb.index]
    x = np.arange(len(lab))
    ax.bar(x - 0.19, hb.values, 0.36, color='#aeb6c0', label='买入持有')
    ax.bar(x + 0.19, hm.values, 0.36, color='#c0392b', label='MA200')
    for i, (a, b) in enumerate(zip(hb.values, hm.values)):
        d = b - a
        top = max(a, b)
        ax.text(i, top + 1.1, f'{d:+.1f}', ha='center', fontsize=7.1,
                color='#c0392b' if d > 0 else '#2e7d32', va='bottom')
    ax.axhline(0, color='#666', lw=0.9)
    ax.set_xticks(x)
    ax.set_xticklabels(lab, fontsize=7.4, rotation=0)
    ax.set_ylabel('半年收益（%）', fontsize=8.5)
    ax.set_title('③ 逐段：3 胜 2 负 2 平', loc='left', fontsize=9.5)
    ax.legend(frameon=False, fontsize=7.4, loc='lower left')
    ax.grid(True, axis='y', lw=0.5, alpha=0.45)
    ax.set_ylim(min(hb.min(), hm.min()) - 5, max(hb.max(), hm.max()) + 6)

    # ---------------------------------------------------------- ④ 失败者
    ax = fig.add_subplot(gs[1, 1])
    names = ['买入\n持有', 'MA200', 'TSMOM\n120', '目标波动\n15%', 'vol分位\n减半']
    vals = []
    for k in ('买入持有', 'MA200', 'TSMOM120'):
        vals.append(perf(rs[k])['最大回撤'] * 100)
    vals.append(perf(bt(mkt, s_voltgt(mkt_vol)))['最大回撤'] * 100)
    vals.append(perf(rs['vol分位>0.8减半'])['最大回撤'] * 100)
    c = ['#aeb6c0', '#c0392b', '#2f6fd0', '#b8860b', '#8d6e63']
    bars = ax.barh(range(len(vals))[::-1], vals, color=c, height=0.6)
    for b, v in zip(bars, vals):
        ax.text(v - 0.6, b.get_y() + b.get_height() / 2, f'{v:.1f}%',
                va='center', ha='right', fontsize=7.4, color='white')
    ax.set_yticks(range(len(vals))[::-1])
    ax.set_yticklabels(names, fontsize=7.6)
    ax.set_xlabel('最大回撤（%）', fontsize=8.5)
    ax.set_title('④ 波动率类择时：回撤一点没救', loc='left', fontsize=9.5)
    ax.grid(True, axis='x', lw=0.5, alpha=0.45)
    ax.set_xlim(min(vals) * 1.12, 0)

    # ---------------------------------------------------------- ⑤ 安慰剂
    ax = fig.add_subplot(gs[1, 2])
    rng = np.random.default_rng(20261129)
    v = sigs['MA200'].reindex(mkt.index).fillna(0).to_numpy()
    sh = []
    for _ in range(500):
        k = int(rng.integers(30, len(v) - 30))
        sh.append(perf(bt(mkt, pd.Series(np.roll(v, k), index=mkt.index)))['夏普'])
    sh = np.array(sh)
    s = perf(rs['MA200'])['夏普']
    ax.hist(sh, bins=28, color='#b9c6d8', edgecolor='white', linewidth=0.6)
    ax.axvline(s, color='#c0392b', lw=2.0)
    ax.text(s, ax.get_ylim()[1] * 0.93, f'  {s:.2f}', color='#c0392b',
            fontsize=8.4, va='top')
    ax.set_xlabel('夏普', fontsize=8.5)
    ax.set_ylabel('次数', fontsize=8.5)
    ax.set_title(f'⑤ 安慰剂：分位 {(sh<s).mean()*100:.0f}%', loc='left', fontsize=9.5)
    ax.grid(True, axis='y', lw=0.5, alpha=0.45)
    ax.text(0.04, 0.96, f'中位 {np.median(sh):.2f}\n90% {np.percentile(sh,90):.2f}',
            transform=ax.transAxes, fontsize=7.2, color='#555', va='top')

    fig.suptitle('ETF 上唯一能验证的东西不在横截面，在时序',
                 x=0.055, y=0.972, ha='left', fontsize=13, weight='bold')
    fig.text(0.055, 0.912, '全池等权，2023-07 → 2026-11（含 2023 熊市、2024 年 1 月暴跌、'
             '924 行情、2026H2 下跌），单边 5bp', fontsize=8, color='#666')
    fig.savefig('/workspace/timing_result.png', bbox_inches='tight', facecolor='white')
    print('saved /workspace/timing_result.png')


if __name__ == '__main__':
    main()
