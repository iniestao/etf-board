"""P8-G 关键检验：日内追涨是「选时能力」还是「方向暴露」

如果追涨只在市场上涨日赚钱，那它就是 β 而不是 alpha —— 你追的不是形态，是当天的大盘。
做法：用当日全池中位数涨幅作为「市场方向」，把事件拆成上涨日/下跌日两组。
"""
import os
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(__file__))
OUT = os.path.join(os.path.dirname(__file__), 'out_tl')


def load(sc):
    m = pd.read_parquet(f'{OUT}/p8_min{sc}.parquet')
    m = m.sort_values(['sym', 'dt']).reset_index(drop=True)
    m['d'] = m.dt.dt.date
    m['hm'] = m.dt.dt.strftime('%H:%M')
    m['grp'] = m.sym + '_' + m.d.astype(str)
    g = m.groupby('grp', sort=False)
    m['day_open'] = g.open.transform('first')
    m['bar_i'] = g.cumcount()
    m['rd'] = m.close / m.day_open - 1
    m['r1'] = m.close / g.close.shift(1) - 1
    m['pEOD'] = g.close.transform('last') / g.open.shift(-1) - 1
    v3 = g.vol.transform(lambda s: s.rolling(3, min_periods=2).mean())
    v20 = g.vol.transform(lambda s: s.rolling(20, min_periods=10).mean().shift(3))
    m['vr'] = v3 / v20.replace(0, np.nan)
    return m


def market_dir(m):
    """当日市场方向：全池当日收盘涨幅的中位数"""
    base = m.groupby(['sym', 'd']).agg(o=('open', 'first'), c=('close', 'last'))
    base['r'] = base.c / base.o - 1
    return base.groupby('d').r.median()


def main():
    for sc in (5, 15):
        m = load(sc)
        mdir = market_dir(m)
        print()
        print('=' * 96)
        print(f'■ {sc} 分钟   当日市场方向分组（全池当日涨幅中位数）')
        print('=' * 96)
        print(f'样本天数 {len(mdir)}，上涨日 {(mdir > 0).sum()}，下跌日 {(mdir <= 0).sum()}')
        print('当日涨幅中位数分布：' + '  '.join(
            f'{p}%={mdir.quantile(p/100)*100:+.2f}%' for p in (5, 25, 50, 75, 95)))

        # 冲高事件：rd > 1%
        ev = m[(m.rd > 0.01) & m.pEOD.notna()].copy()
        ev = ev.sort_values(['sym', 'd', 'bar_i']).groupby(['sym', 'd'], as_index=False).first()
        ev['mkt'] = ev.d.map(mdir)
        ev['grp_m'] = pd.cut(ev.mkt, [-1, -0.01, -0.003, 0.003, 0.01, 1],
                             labels=['大跌<-1%', '跌-1~-0.3%', '平±0.3%', '涨0.3~1%', '大涨>1%'])
        t = ev.groupby('grp_m', observed=True).agg(
            n=('pEOD', 'size'), days=('d', 'nunique'),
            mean_bp=('pEOD', lambda x: x.mean() * 1e4),
            med_bp=('pEOD', lambda x: x.median() * 1e4),
            win=('pEOD', lambda x: (x > 0).mean()))
        print('\n【冲高 >1% 之后到收盘】按当日市场方向')
        print(t.round(1).to_string())

        # 量能 × 市场方向
        ev['vq'] = pd.qcut(ev.vr.rank(method='first'), 3, labels=['缩量', '中等', '放量'])
        t2 = ev.pivot_table(index='grp_m', columns='vq', values='pEOD',
                            aggfunc=lambda x: x.median() * 1e4, observed=True)
        print('\n【冲高 >1% 到收盘的中位收益(bp)】市场方向 × 量能')
        print(t2.round(0).to_string())
        t3 = ev.pivot_table(index='grp_m', columns='vq', values='pEOD',
                            aggfunc='size', observed=True)
        print('\n（样本数）')
        print(t3.to_string())

        # 跳水
        dn = m[(m.rd < -0.01) & m.pEOD.notna()].copy()
        dn = dn.sort_values(['sym', 'd', 'bar_i']).groupby(['sym', 'd'], as_index=False).first()
        dn['mkt'] = dn.d.map(mdir)
        dn['grp_m'] = pd.cut(dn.mkt, [-1, -0.01, -0.003, 0.003, 0.01, 1],
                             labels=['大跌<-1%', '跌-1~-0.3%', '平±0.3%', '涨0.3~1%', '大涨>1%'])
        t4 = dn.groupby('grp_m', observed=True).agg(
            n=('pEOD', 'size'), days=('d', 'nunique'),
            mean_bp=('pEOD', lambda x: x.mean() * 1e4),
            med_bp=('pEOD', lambda x: x.median() * 1e4),
            win=('pEOD', lambda x: (x > 0).mean()))
        print('\n【跳水 <-1% 之后到收盘】按当日市场方向')
        print(t4.round(1).to_string())
        print()


if __name__ == '__main__':
    main()
