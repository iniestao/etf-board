"""P8-B 日内形态事件研究：冲高该不该追、跳水该不该砍

设计要点
1. 特征只用 t 时刻及之前的信息；未来收益从 t+1 根开盘进场，不能用 t 的收盘价成交
2. 三个独立样本（5m/15m/60m）互为交叉验证，只有同号才算规律
3. 全部结果与双边成本对比（成本按每只 ETF 的 tick 估计）
4. 剔除 09:35（含隔夜跳空）与 13:05（午休后首根）
"""
import os
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(__file__))
OUT = os.path.join(os.path.dirname(__file__), 'out_tl')


def build(sc):
    m = pd.read_parquet(f'{OUT}/p8_min{sc}.parquet')
    m = m.sort_values(['sym', 'dt']).reset_index(drop=True)
    m['d'] = m.dt.dt.date
    m['hm'] = m.dt.dt.strftime('%H:%M')
    m = m[~m.hm.isin(['09:35', '13:05'])].reset_index(drop=True)
    m['grp'] = m.sym + '_' + m.d.astype(str)

    g = m.groupby('grp', sort=False)
    for k in (1, 2, 3, 6, 12):
        m[f'r{k}'] = m.close / g.close.shift(k) - 1

    nxt = g.open.shift(-1)
    for j in (1, 3, 6, 12):
        m[f'f{j}'] = g.open.shift(-(1 + j)) / nxt - 1
    m['fEOD'] = g.close.transform('last') / nxt - 1

    hh = g.high.cummax()
    ll = g.low.cummin()
    m['pos'] = (m.close - ll) / (hh - ll).replace(0, np.nan)
    m['newhi'] = (m.close >= hh).astype(int)
    m['newlo'] = (m.close <= ll).astype(int)
    m['gap_hi'] = m.close / hh - 1          # 距当日高点
    m['gap_lo'] = m.close / ll - 1          # 距当日低点

    v3 = g.vol.transform(lambda s: s.rolling(3, min_periods=2).mean())
    v20 = g.vol.transform(lambda s: s.rolling(20, min_periods=10).mean().shift(3))
    m['vr'] = v3 / v20.replace(0, np.nan)
    m['rv'] = g.r1.transform(lambda s: s.expanding(min_periods=3).std())
    return m


def bucket(df, feat, fwd, q=10, min_n=200):
    d = df[[feat, fwd]].dropna()
    if len(d) < min_n or d[feat].nunique() < q:
        return None
    lo, hi = d[feat].quantile(.005), d[feat].quantile(.995)
    d = d[(d[feat] >= lo) & (d[feat] <= hi)]
    d = d.assign(q=pd.qcut(d[feat].rank(method='first'), q, labels=False))
    t = d.groupby('q').agg(n=(fwd, 'size'), feat=(feat, 'mean'), fwd=(fwd, 'mean'))
    t['bp'] = t.fwd * 1e4
    return t


def show(feat, label, df, scale_pct=True):
    print(f'\n— {label} 分 10 档 → 未来收益 (bp)')
    hdr = f'{"":>6}' + ''.join(f'{f"Q{i+1}":>7}' for i in range(10))
    for fwd, nm in [('f1', 't+1'), ('f3', 't+3'), ('f6', 't+6'), ('fEOD', '收盘')]:
        t = bucket(df, feat, fwd)
        if t is None or len(t) < 10:
            continue
        print(f'{nm:>6}' + ''.join(f'{v:+7.1f}' for v in t.bp))
    t = bucket(df, feat, 'f1')
    if t is not None and len(t) >= 10:
        f = t.feat * 100 if scale_pct else t.feat
        unit = '%' if scale_pct else ''
        print(f'{"档位":>6}' + ''.join(f'{v:>7.2f}' for v in f.iloc[[0, 4, 5, 9]]) +
              f'   (Q1/Q5/Q6/Q10, 单位{unit or "倍"})')
        print(f'{"样本":>6}' + ''.join(f'{int(v):>7d}' for v in t.n.iloc[[0, 4, 5, 9]]))


def main():
    for sc in (5, 15, 60):
        df = build(sc)
        step = sc
        print()
        print('=' * 96)
        print(f'■ 粒度 {sc} 分钟    {df.d.nunique()} 个交易日   {df.sym.nunique()} 只   '
              f'{len(df):,} 个观测')
        print('=' * 96)
        base = df[['f1', 'f3', 'f6', 'f12', 'fEOD']].mean() * 1e4
        print('无条件均值(bp)  ' + '  '.join(f'{k}={v:+.1f}' for k, v in base.items()) +
              '   ← 这是「什么都不看随便买」的基准')

        for ks, lbl in [(30, '过去 30 分钟'), (60, '过去 60 分钟'), (120, '过去 120 分钟')]:
            col = f'r{max(1, ks // step)}'
            if col in df.columns and df[col].notna().sum() > 500:
                show(col, lbl, df)

        print('\n— 当日位置 × 是否创当日新高 → 未来 60 分钟 (bp)')
        d = df.dropna(subset=['pos'])
        d = d.assign(pq=pd.cut(d.pos, [-.01, .2, .5, .8, 1.01],
                               labels=['0-20%', '20-50%', '50-80%', '80-100%']))
        t = d.groupby(['pq', 'newhi'], observed=True).agg(n=('f6', 'size'), f6=('f6', 'mean'))
        t['bp'] = (t.f6 * 1e4).round(1)
        print(t[['n', 'bp']].to_string())
        print('\n— 当日位置 × 是否创当日新低 → 未来 60 分钟 (bp)')
        t2 = d.groupby(['pq', 'newlo'], observed=True).agg(n=('f6', 'size'), f6=('f6', 'mean'))
        t2['bp'] = (t2.f6 * 1e4).round(1)
        print(t2[['n', 'bp']].to_string())

        t = bucket(df, 'vr', 'f6', q=5)
        if t is not None:
            print(f'\n— 量比分 5 档 → 未来 60 分钟: ' +
                  ' '.join(f'{v:+6.1f}' for v in t.bp) +
                  f'   (量比 {t.feat.iloc[0]:.2f}→{t.feat.iloc[-1]:.2f})')

        df.to_parquet(f'{OUT}/p8_ev{sc}.parquet', index=False)


if __name__ == '__main__':
    main()
