"""P8-F 修正版：补回早盘信号 + 剔除隔夜跳空

上一版的三个问题：
1. build 时删掉 09:35，导致 r6 从 10:05 才有值 —— 最典型的「开盘冲高」全都丢了
2. 60 分钟粒度 r1 跨夜，混入隔夜跳空
3. 5 分钟粒度的 r6 在早盘为 NaN，不代表"没有冲高"，而是"算不出来"

修正：
- 早盘（10:05 前）改用「相对当日开盘」的涨幅作为冲高度量
- 60 分钟粒度只用日内相邻 bar
"""
import os
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(__file__))
OUT = os.path.join(os.path.dirname(__file__), 'out_tl')


def build2(sc):
    m = pd.read_parquet(f'{OUT}/p8_min{sc}.parquet')
    m = m.sort_values(['sym', 'dt']).reset_index(drop=True)
    m['d'] = m.dt.dt.date
    m['hm'] = m.dt.dt.strftime('%H:%M')
    m['grp'] = m.sym + '_' + m.d.astype(str)
    g = m.groupby('grp', sort=False)

    # 当日开盘价、当日第几根
    m['day_open'] = g.open.transform('first')
    m['bar_i'] = g.cumcount()
    m['rd_open'] = m.close / m.day_open - 1        # 相对当日开盘涨幅（早盘可用）

    # 组内相邻收益（不跨日）
    m['r1'] = m.close / g.close.shift(1) - 1
    # 60 分钟粒度：第 0 根是昨日收盘接入，置空
    if sc == 60:
        m.loc[m.bar_i == 0, 'r1'] = np.nan

    for k in (2, 3, 6, 12):
        m[f'r{k}'] = m.close / g.close.shift(k) - 1
    for k in (2, 3, 6, 12):
        m[f'p{k}'] = g.open.shift(-(1 + k)) / g.open.shift(-1) - 1
    m['pEOD'] = g.close.transform('last') / g.open.shift(-1) - 1

    # 量比
    v3 = g.vol.transform(lambda s: s.rolling(3, min_periods=2).mean())
    v20 = g.vol.transform(lambda s: s.rolling(20, min_periods=10).mean().shift(3))
    m['vr'] = v3 / v20.replace(0, np.nan)
    return m


def tab(df, col, fwd, q=10, min_n=100):
    d = df[[col, fwd]].dropna()
    if len(d) < min_n or d[col].nunique() < q:
        return None
    lo, hi = d[col].quantile([.005, .995])
    d = d[(d[col] >= lo) & (d[col] <= hi)]
    d = d.assign(qq=pd.qcut(d[col].rank(method='first'), q, labels=False))
    t = d.groupby('qq').agg(n=(fwd, 'size'), v=(col, 'mean'), f=(fwd, 'mean'),
                            m=(fwd, 'median'), w=(fwd, lambda x: (x > 0).mean()))
    return t


def main():
    for sc in (5, 15):
        df = build2(sc)
        print()
        print('=' * 98)
        print(f'■ {sc} 分钟   {df.d.nunique()} 天  {df.sym.nunique()} 只')
        print('=' * 98)

        # 1) 早盘：相对当日开盘涨幅 → 之后到收盘
        early = df[df.bar_i <= (6 if sc == 5 else 2)]
        late = df[df.bar_i > (6 if sc == 5 else 2)]
        for lbl, sub in [('早盘（10:05 前）', early), ('盘中（10:05 后）', late)]:
            t = tab(sub, 'rd_open', 'pEOD')
            if t is None:
                continue
            print(f'\n{lbl}：相对开盘涨幅分 10 档 → 之后到收盘 (bp)')
            print('  均值 ' + ' '.join(f'{v:+6.0f}' for v in t.f * 1e4))
            print('  中位 ' + ' '.join(f'{v:+6.0f}' for v in t.m * 1e4))
            print('  胜率 ' + ' '.join(f'{v:6.0%}' for v in t.w))
            print(f'  档位 {t.v.iloc[0]*100:+.2f}% … {t.v.iloc[-1]*100:+.2f}%   '
                  f'n={int(t.n.iloc[0])}~{int(t.n.iloc[-1])}')

        # 2) 盘中：过去 30 分钟 → 到收盘
        for col, lbl in [('r6' if sc == 5 else 'r2', '过去30分钟'),
                         ('r12' if sc == 5 else 'r6', '过去60分钟')]:
            t = tab(late if sc == 5 else df, col, 'pEOD')
            if t is None:
                continue
            print(f'\n{lbl}涨幅分 10 档 → 到收盘 (bp)')
            print('  均值 ' + ' '.join(f'{v:+6.0f}' for v in t.f * 1e4))
            print('  中位 ' + ' '.join(f'{v:+6.0f}' for v in t.m * 1e4))
            print('  胜率 ' + ' '.join(f'{v:6.0%}' for v in t.w))

        # 3) 量能确认：冲高时放量 vs 缩量
        print('\n冲高（rd_open>1%）时，量比高低 → 到收盘 (bp)')
        up = df[(df.rd_open > 0.01) & df.vr.notna()].copy()
        if len(up) > 100:
            up['vq'] = pd.qcut(up.vr.rank(method='first'), 3, labels=['缩量', '中等', '放量'])
            t = up.groupby('vq', observed=True).agg(n=('pEOD', 'size'),
                                                    f=('pEOD', 'mean'), m=('pEOD', 'median'),
                                                    w=('pEOD', lambda x: (x > 0).mean()),
                                                    vr=('vr', 'median'))
            t['f_bp'] = (t.f * 1e4).round(0)
            t['m_bp'] = (t.m * 1e4).round(0)
            print(t[['n', 'vr', 'f_bp', 'm_bp', 'w']].round(2).to_string())

        # 4) 跳水：相对开盘跌幅
        print('\n跌幅（相对开盘）分档 → 之后到收盘 (bp)')
        t = tab(df, 'rd_open', 'pEOD')
        if t is not None:
            print('  Q1(跌最多) 均值 %+.0f  中位 %+.0f  胜率 %.0f%%' %
                  (t.f.iloc[0] * 1e4, t.m.iloc[0] * 1e4, t.w.iloc[0] * 100))
            print('  Q10(涨最多) 均值 %+.0f  中位 %+.0f  胜率 %.0f%%' %
                  (t.f.iloc[-1] * 1e4, t.m.iloc[-1] * 1e4, t.w.iloc[-1] * 100))


if __name__ == '__main__':
    main()
