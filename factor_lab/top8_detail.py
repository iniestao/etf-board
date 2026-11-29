#!/usr/bin/env python3
"""把 TOP_N=8 那套拆开看：每期买了什么、换手多少、信号怎么切。

运行：cd etf_board && python3 factor_lab/top8_detail.py
"""
import sqlite3
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, 'factor_lab')
from dedup_test import COST, load, perf, run  # noqa: E402


def names() -> dict:
    con = sqlite3.connect('data/etf.db')
    m = pd.read_sql('SELECT code, name FROM etf_meta', con)
    con.close()
    return dict(zip(m.code, m.name))


def main():
    out8, L8 = run(top_n=8)
    out12, L12 = run(top_n=12)

    NM = names()
    r = out8['B']
    p = perf(r)
    print(f'\n=== TOP_N=8 全样本 ===')
    print(f'区间 {r.index[0].date()} → {r.index[-1].date()}   {len(r)} 个交易日')
    print(f'调仓 {len(L8)} 次   年化 {p["年化"]*100:.2f}%   波动 {p["波动"]*100:.2f}%   '
          f'回撤 {p["最大回撤"]*100:.2f}%   夏普 {p["夏普"]:.2f}   Calmar {p["Calmar"]:.2f}')
    print(f'实际持仓数 {L8.B.mean():.2f} 只（目标 8）   两两 ρ {L8.ρB.mean():.3f}')

    # 换手
    turn = []
    for i in range(1, len(L8)):
        prev, cur = set(L8.pickB.iloc[i - 1]), set(L8.pickB.iloc[i])
        turn.append(len(cur - prev) / max(len(cur), 1))
    print(f'每期换仓 {np.mean(turn)*100:.0f}%（约 {np.mean(turn)*8:.1f} 只）  '
          f'年化单边换手 {np.mean(turn)*250/20:.1f} 倍  成本拖累 ≈ '
          f'{np.mean(turn)*250/20*COST*2*100:.2f}%/年')

    print(f'\n=== 最近 6 期持仓 ===')
    for _, row in L8.tail(6).iterrows():
        picks = row.pickB
        nm = ' / '.join(f'{c} {NM.get(c, "")}' for c in picks)
        print(f'\n{row.date}  [{row.状态}]  池 {row.池} 只  选 {len(picks)} 只  '
              f'ρ {row.ρB:.2f}  本期 {row.rB*100:+.2f}%')
        print(f'  {nm}')

    print(f'\n=== 各期收益分布（B, top8）===')
    s = L8.rB * 100
    print(f'  均值 {s.mean():+.2f}%   中位 {s.median():+.2f}%   胜率 {(s>0).mean()*100:.0f}%   '
          f'最好 {s.max():+.2f}%   最差 {s.min():+.2f}%')

    print(f'\n=== top8 vs top12 ===')
    for tag, L in (('top8', L8), ('top12', L12)):
        t = [len(set(L.pickB.iloc[i]) - set(L.pickB.iloc[i - 1])) / len(L.pickB.iloc[i])
             for i in range(1, len(L))]
        print(f'  {tag:<6s} 持仓 {L.B.mean():.1f} 只  ρ {L.ρB.mean():.3f}  '
              f'每期换 {np.mean(t)*100:4.0f}%  年化 {perf((out8 if tag=="top8" else out12)["B"])["年化"]*100:5.1f}%  '
              f'夏普 {perf((out8 if tag=="top8" else out12)["B"])["夏普"]:.2f}')

    # 状态统计
    print(f'\n=== 状态切换 ===')
    for st in ('动量', '反转'):
        sub = L8[L8.状态 == st]
        if len(sub):
            print(f'  {st}期 {len(sub):2d} 次   平均 {sub.rB.mean()*100:+.2f}%   '
                  f'胜率 {(sub.rB>0).mean()*100:.0f}%')

    L8.to_csv('factor_lab/out_top8_log.csv', index=False)
    print('\n已存 factor_lab/out_top8_log.csv')


if __name__ == '__main__':
    main()
