"""P8-H 最后一关：剔除市场方向后的相对强度有没有预测力

若 rel = 个股涨幅 − 同刻市场中位涨幅 能预测 后续超额收益，
那才是真正的日内 alpha；否则日内形态全部是 β 的伪装。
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
    m['pEOD'] = g.close.transform('last') / g.open.shift(-1) - 1
    v3 = g.vol.transform(lambda s: s.rolling(3, min_periods=2).mean())
    v20 = g.vol.transform(lambda s: s.rolling(20, min_periods=10).mean().shift(3))
    m['vr'] = v3 / v20.replace(0, np.nan)
    return m


def main():
    for sc in (5, 15):
        m = load(sc)
        # 同刻市场中位涨幅
        m['mkt'] = m.groupby(['d', 'hm']).rd.transform('median')
        m['rel'] = m.rd - m.mkt
        # 后续超额 = 到收盘收益 − 同期市场剩余涨幅
        eod_mkt = m.groupby('d').rd.transform('last')     # 当日收盘时市场涨幅
        m['ex'] = m.pEOD - (eod_mkt - m.mkt)

        print()
        print('=' * 92)
        print(f'■ {sc} 分钟   相对强度 → 后续超额收益')
        print('=' * 92)

        d = m.dropna(subset=['rel', 'ex']).copy()
        d['rq'] = pd.qcut(d.rel.rank(method='first'), 10, labels=False)
        t = d.groupby('rq').agg(n=('ex', 'size'), rel=('rel', 'mean'),
                                ex_bp=('ex', lambda x: x.mean() * 1e4),
                                med_bp=('ex', lambda x: x.median() * 1e4),
                                win=('ex', lambda x: (x > 0).mean()))
        print('\n按相对强度分 10 档 → 之后到收盘的超额收益 (bp)')
        print('  均值 ' + ' '.join(f'{v:+6.0f}' for v in t.ex_bp))
        print('  中位 ' + ' '.join(f'{v:+6.0f}' for v in t.med_bp))
        print('  胜率 ' + ' '.join(f'{v:6.0%}' for v in t.win))
        print(f'  档位 {t.rel.iloc[0]*100:+.2f}% … {t.rel.iloc[-1]*100:+.2f}%')

        # 按天看：选相对最强 3 只，持有到收盘，与等权全池比
        d['slot'] = d.hm
        rows = []
        for (dd, sl), x in d.groupby(['d', 'slot']):
            if len(x) < 30:
                continue
            top = x.nlargest(3, 'rel')
            rows.append(dict(d=dd, top=top.ex.mean(), allm=x.ex.mean(),
                             n=len(x)))
        if rows:
            R = pd.DataFrame(rows)
            print(f'\n每时点选相对最强 3 只：单次超额均值 {R.top.mean()*1e4:+.1f}bp  '
                  f'中位 {R["top"].median()*1e4:+.1f}bp  胜率 {(R.top>0).mean():.0%}')
            dly = R.groupby('d').top.mean()
            print(f'   按日聚合：日胜率 {(dly>0).mean():.0%}  '
                  f'日均 {dly.mean()*1e4:+.1f}bp  n={len(dly)} 天')
            print(f'   扣 20bp 成本后日均 {(dly.mean()*1e4-20):+.1f}bp')

        # 相对强度 × 量能
        d['vq'] = pd.qcut(d.vr.rank(method='first'), 3, labels=['缩量', '中等', '放量'])
        d['rq3'] = pd.qcut(d.rel.rank(method='first'), 3, labels=['弱', '中', '强'])
        p = d.pivot_table(index='rq3', columns='vq', values='ex',
                          aggfunc=lambda x: x.median() * 1e4, observed=True)
        print('\n超额收益中位(bp)：相对强度 × 量能')
        print(p.round(0).to_string())


if __name__ == '__main__':
    main()
