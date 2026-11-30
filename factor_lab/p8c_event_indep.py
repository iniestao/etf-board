"""P8-C 独立事件检验：每只 ETF 每天只取第一次信号，避免同一波行情被重复计数

核心对照：事件后收益 − 当日「随机时点买入持有到收盘」的收益
（11 月整体上涨，不减这个基准，任何追涨策略都会显得赚钱）
"""
import os
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(__file__))
OUT = os.path.join(os.path.dirname(__file__), 'out_tl')


def daily_base(sc):
    """每只 ETF 每天的「全天持有收益」作为基准"""
    m = pd.read_parquet(f'{OUT}/p8_min{sc}.parquet')
    m = m.sort_values(['sym', 'dt'])
    m['d'] = m.dt.dt.date
    g = m.groupby(['sym', 'd'])
    base = g.agg(o=('open', 'first'), c=('close', 'last'))
    base['r_day'] = base.c / base.o - 1
    return base.reset_index()[['sym', 'd', 'r_day']]


def events(sc, win=6, thr=0.01, side='up'):
    """win: 回看根数；thr: 触发阈值"""
    df = pd.read_parquet(f'{OUT}/p8_ev{sc}.parquet')
    col = f'r{win}'
    df = df.dropna(subset=[col, 'fEOD'])
    if side == 'up':
        ev = df[df[col] >= thr]
    else:
        ev = df[df[col] <= -thr]
    if ev.empty:
        return ev
    # 每 (sym, d) 只保留第一次触发
    ev = ev.sort_values(['sym', 'd', 'dt']).groupby(['sym', 'd'], as_index=False).first()
    return ev


def main():
    for sc, win, mins in [(5, 6, 30), (15, 2, 30), (60, 1, 60)]:
        print()
        print('=' * 92)
        print(f'■ {sc} 分钟粒度（回看 {mins} 分钟）')
        print('=' * 92)
        base = daily_base(sc)
        for side in ('up', 'dn'):
            print(f'\n【{"冲高" if side=="up" else "跳水"}】')
            print(f'{"阈值":>6}{"事件数":>7}{"涉及天":>7}{"事件后到收盘":>12}'
                  f'{"当日基准":>10}{"超额":>9}{"胜率":>8}{"日胜率":>8}')
            for thr in (0.005, 0.01, 0.015, 0.02, 0.03):
                ev = events(sc, win, thr, side)
                if len(ev) < 30:
                    continue
                ev = ev.merge(base, on=['sym', 'd'], how='left')
                ev['ex'] = ev.fEOD - ev.r_day
                # 日胜率：按天聚合后超额为正的比例
                dly = ev.groupby('d').ex.mean()
                print(f'{thr:>6.1%}{len(ev):>7d}{ev.d.nunique():>7d}'
                      f'{ev.fEOD.mean()*1e4:>11.1f}bp{ev.r_day.mean()*1e4:>9.1f}bp'
                      f'{ev.ex.mean()*1e4:>8.1f}bp{(ev.ex>0).mean():>7.0%}'
                      f'{(dly>0).mean():>8.0%}')
            # 强度分档（仅 up 方向细看）
            if side == 'up':
                print('  按冲高幅度细分（超额，bp）：')
                for lo, hi in [(0.005, 0.01), (0.01, 0.02), (0.02, 0.03), (0.03, 0.05), (0.05, 1)]:
                    ev = events(sc, win, lo, side)
                    if len(ev) < 30:
                        continue
                    ev = ev[ev[f'r{win}'] < hi]
                    if len(ev) < 30:
                        continue
                    ev = ev.merge(base, on=['sym', 'd'], how='left')
                    ev['ex'] = ev.fEOD - ev.r_day
                    dly = ev.groupby('d').ex.mean()
                    print(f'    {lo:>5.1%}~{hi:>5.1%}  n={len(ev):5d}  '
                          f'超额 {ev.ex.mean()*1e4:+7.1f}bp  '
                          f'胜率 {(ev.ex>0).mean():.0%}  日胜率 {(dly>0).mean():.0%}')
        print()


if __name__ == '__main__':
    main()
