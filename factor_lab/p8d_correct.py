"""P8-D 正确对照：同一时点的横截面 + 同一只 ETF 的时序

原来的「事件后收益 − 当日开盘买入」混淆了两件事：
  ① 错过了冲高前那段涨幅（沉没，与决策无关）
  ② 冲高之后的相对表现（这才是决策相关的）
这里改用两个干净的对照：
  A. 横截面：同一 (日, 时点)，冲高组 vs 未冲高组，之后到收盘谁强
  B. 时序：同一只 ETF、同一时段，冲高时的后续收益 vs 它自己全样本的后续收益
"""
import os
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(__file__))
OUT = os.path.join(os.path.dirname(__file__), 'out_tl')


def load(sc):
    df = pd.read_parquet(f'{OUT}/p8_ev{sc}.parquet')
    df['slot'] = df.dt.dt.strftime('%H:%M')
    return df


def cross_section(df, win, fwd='fEOD', q=5, min_n=20):
    """每个 (日, 时点) 做一次截面分组，再对时间求平均"""
    d = df.dropna(subset=[f'r{win}', fwd]).copy()
    d['rq'] = d.groupby(['d', 'slot'])[f'r{win}'].transform(
        lambda s: pd.qcut(s.rank(method='first'), q, labels=False)
        if s.notna().sum() >= min_n and s.nunique() >= q else pd.Series(np.nan, index=s.index))
    t = d.dropna(subset=['rq']).groupby('rq').agg(
        n=(fwd, 'size'), r=(fwd, 'mean'), med=(fwd, 'median'),
        win=(fwd, lambda x: (x > 0).mean()))
    t['bp'] = t.r * 1e4
    t['med_bp'] = t.med * 1e4
    return t


def time_series(df, win, fwd='fEOD'):
    """同一只 ETF、同一时段，冲高状态下的后续收益 vs 该股该时段的长期均值"""
    d = df.dropna(subset=[f'r{win}', fwd]).copy()
    d['base'] = d.groupby(['sym', 'slot'])[fwd].transform('mean')
    d['ex'] = d[fwd] - d['base']
    rows = []
    for lab, m in [('冲高>1%', d[f'r{win}'] >= 0.01),
                   ('冲高>2%', d[f'r{win}'] >= 0.02),
                   ('跳水<-1%', d[f'r{win}'] <= -0.01),
                   ('跳水<-2%', d[f'r{win}'] <= -0.02),
                   ('横盘±0.2%', d[f'r{win}'].abs() <= 0.002)]:
        x = d[m]
        if len(x) < 50:
            continue
        dly = x.groupby('d').ex.mean()
        rows.append(dict(cond=lab, n=len(x), ex_bp=x.ex.mean() * 1e4,
                         med_bp=x.ex.median() * 1e4, win=(x.ex > 0).mean(),
                         d_win=(dly > 0).mean(), days=len(dly),
                         p5=x.ex.quantile(.05) * 1e4, p95=x.ex.quantile(.95) * 1e4))
    return pd.DataFrame(rows)


def main():
    for sc, win, mins in [(5, 6, 30), (15, 2, 30), (60, 1, 60)]:
        df = load(sc)
        print()
        print('=' * 100)
        print(f'■ {sc} 分钟粒度（过去 {mins} 分钟收益）  {df.d.nunique()} 天  {df.sym.nunique()} 只')
        print('=' * 100)

        print(f'\n【A 横截面】同一时点，按过去 {mins} 分钟涨幅分 5 组，之后到收盘的收益')
        print(f'{"组":>4}{"样本":>8}{"均值bp":>9}{"中位bp":>9}{"胜率":>7}{"组间差":>9}')
        t = cross_section(df, win)
        for i, r in t.iterrows():
            print(f'{"Q"+str(i+1):>4}{int(r.n):>8d}{r.bp:>9.1f}{r.med_bp:>9.1f}{r.win:>7.0%}', end='')
            print(f'{r.bp - t.bp.mean():>+9.1f}')
        print(f'   Q5−Q1 价差 = {t.bp.iloc[-1] - t.bp.iloc[0]:+.1f}bp   '
              f'（>0 = 动量，<0 = 反转）')

        print(f'\n【B 时序】同一只 ETF 同一时段，条件收益 − 自身均值')
        tt = time_series(df, win)
        print(tt.round(1).to_string(index=False))
        print()


if __name__ == '__main__':
    main()
