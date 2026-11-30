"""P8-I 最后一击：日内形态是否只在「趋势向上」时有效

用 60 分钟粒度的 259 个交易日（2025-11 ~ 2026-11，跨越牛熊），
把每天归入「宽基在 MA200 上方/下方」，再看日内冲高/跳水的后续表现。
这样可以和 P3/P6/P7 的日线结论对接。
"""
import os
import sqlite3
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(__file__))
OUT = os.path.join(os.path.dirname(__file__), 'out_tl')
DB = os.path.join(os.path.dirname(__file__), '..', 'data', 'etf.db')


def ma200_state():
    con = sqlite3.connect(DB)
    d = pd.read_sql("select date,close,adj_factor from etf_daily where code='510300' "
                    "order by date", con)
    con.close()
    d['date'] = pd.to_datetime(d.date)
    d['adj'] = d.close * d.adj_factor
    d = d.set_index('date').adj
    ma = d.rolling(200, min_periods=150).mean()
    st = (d > ma).rename('above')
    return st, d / ma - 1


def main():
    m = pd.read_parquet(f'{OUT}/p8_min60.parquet')
    m = m.sort_values(['sym', 'dt']).reset_index(drop=True)
    m['d'] = m.dt.dt.date
    m['hm'] = m.dt.dt.strftime('%H:%M')
    m['grp'] = m.sym + '_' + m.d.astype(str)
    g = m.groupby('grp', sort=False)
    m['day_open'] = g.open.transform('first')
    m['bar_i'] = g.cumcount()
    m['rd'] = m.close / m.day_open - 1
    m['pEOD'] = g.close.transform('last') / g.open.shift(-1) - 1
    v3 = g.vol.transform(lambda s: s.rolling(3, min_periods=2).mean())
    v20 = g.vol.transform(lambda s: s.rolling(20, min_periods=10).mean().shift(3))
    m['vr'] = v3 / v20.replace(0, np.nan)

    st, dev = ma200_state()
    m['dts'] = pd.to_datetime(m.d)
    m['above'] = m.dts.map(st)
    m['dev'] = m.dts.map(dev) * 100

    print('=' * 92)
    print('■ 60 分钟粒度 · 259 个交易日 · 日内形态 × MA200 状态')
    print('=' * 92)
    v = m.dropna(subset=['above']).copy()
    v['above'] = v.above.astype(bool)
    print(f'样本 {v.d.nunique()} 天（MA200 上方 {v[v.above].d.nunique()} 天，'
          f'下方 {v[~v.above.astype(bool)].d.nunique()} 天）')

    for lab, mask in [('冲高 >1%', v.rd > 0.01), ('冲高 >2%', v.rd > 0.02),
                      ('跳水 <-1%', v.rd < -0.01), ('跳水 <-2%', v.rd < -0.02)]:
        e = v[mask & v.pEOD.notna()].copy()
        e = e.sort_values(['sym', 'd', 'bar_i']).groupby(['sym', 'd'], as_index=False).first()
        t = e.groupby('above').agg(n=('pEOD', 'size'), days=('d', 'nunique'),
                                   mean_bp=('pEOD', lambda x: x.mean() * 1e4),
                                   med_bp=('pEOD', lambda x: x.median() * 1e4),
                                   win=('pEOD', lambda x: (x > 0).mean()))
        t.index = ['MA200下方' if not i else 'MA200上方' for i in t.index]
        print(f'\n【{lab}】之后到收盘')
        print(t.round(1).to_string())

    # 量能叠加
    print('\n【冲高 >1%】MA200 状态 × 量能 → 到收盘中位(bp)')
    e = v[(v.rd > 0.01) & v.pEOD.notna() & v.vr.notna()].copy()
    e = e.sort_values(['sym', 'd', 'bar_i']).groupby(['sym', 'd'], as_index=False).first()
    e['vq'] = pd.qcut(e.vr.rank(method='first'), 3, labels=['缩量', '中等', '放量'])
    p = e.pivot_table(index='above', columns='vq', values='pEOD',
                      aggfunc=lambda x: x.median() * 1e4, observed=True)
    p.index = ['MA200下方' if not i else 'MA200上方' for i in p.index]
    print(p.round(0).to_string())
    print('\n（样本数）')
    print(e.pivot_table(index='above', columns='vq', values='pEOD',
                        aggfunc='size', observed=True).to_string())

    # 按 MA200 偏离度分档
    print('\n【冲高 >1%】按当日 MA200 偏离度分 5 档 → 到收盘 (bp)')
    e2 = v[(v.rd > 0.01) & v.pEOD.notna() & v.dev.notna()].copy()
    e2 = e2.sort_values(['sym', 'd', 'bar_i']).groupby(['sym', 'd'], as_index=False).first()
    if len(e2) > 100:
        e2['dq'] = pd.qcut(e2.dev.rank(method='first'), 5, labels=False)
        t = e2.groupby('dq').agg(n=('pEOD', 'size'), dev=('dev', 'mean'),
                                 mean_bp=('pEOD', lambda x: x.mean() * 1e4),
                                 med_bp=('pEOD', lambda x: x.median() * 1e4),
                                 win=('pEOD', lambda x: (x > 0).mean()))
        print(t.round(1).to_string())


if __name__ == '__main__':
    main()
