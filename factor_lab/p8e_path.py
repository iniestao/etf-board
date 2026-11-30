"""P8-E 事件后路径 + 可执行日内策略回测（向量化版）

路径：冲高/跳水触发后第 k 根 bar 的累计收益（进场 = t+1 根开盘）
策略：每个时点选符合条件的标的，买入持有到收盘，扣双边成本，同指数去重
"""
import os
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(__file__))
OUT = os.path.join(os.path.dirname(__file__), 'out_tl')
COST = 20e-4


def add_paths(df, kmax=12):
    if f'p{kmax}' in df.columns:
        return df
    g = df.groupby('grp', sort=False)
    nxt = g.open.shift(-1)
    for k in range(1, kmax + 1):
        df[f'p{k}'] = g.open.shift(-(1 + k)) / nxt - 1
    df['pEOD'] = g.close.transform('last') / nxt - 1
    return df


def path(df, win, thr, side, kmax=12):
    col = f'r{win}'
    d = df.dropna(subset=[col, 'pEOD']).copy()
    m = d[col] >= thr if side == 'up' else d[col] <= -thr
    ev = d[m].sort_values(['sym', 'd', 'dt']).groupby(['sym', 'd'], as_index=False).first()
    if len(ev) < 30:
        return None, 0
    out = []
    for k in [1, 2, 3, 6, 9, 12]:
        if f'p{k}' not in ev.columns:
            continue
        s = ev[f'p{k}'].dropna()
        if len(s) < 30:
            continue
        out.append(dict(步=f'{k}根', n=len(s), 均值=s.mean() * 1e4,
                        中位=s.median() * 1e4, 胜率=(s > 0).mean(),
                        p5=s.quantile(.05) * 1e4, p95=s.quantile(.95) * 1e4))
    s = ev.pEOD.dropna()
    out.append(dict(步='收盘', n=len(s), 均值=s.mean() * 1e4, 中位=s.median() * 1e4,
                    胜率=(s > 0).mean(), p5=s.quantile(.05) * 1e4,
                    p95=s.quantile(.95) * 1e4))
    return pd.DataFrame(out), len(ev)


def run_strategy(df, win, lo, hi, topn=3, cost=COST, hold='eod', k=6, side='up'):
    col = f'r{win}'
    df = df.copy()
    df['slot'] = df.dt.dt.strftime('%H:%M')
    slots = sorted(s for s in df.slot.unique() if '09:35' < s < '14:55')
    recs = []
    for t in slots:
        x = df[df.slot == t]
        m = (x[col] >= lo) & (x[col] <= hi) if side == 'up' else (x[col] <= -lo) & (x[col] >= -hi)
        x = x[m].dropna(subset=[col])
        if len(x) < topn:
            continue
        x = x.sort_values(col, ascending=(side != 'up')).head(topn * 4)
        x = x.drop_duplicates('idx').head(topn)
        ret = x.pEOD if hold == 'eod' else x[f'p{k}']
        for d, v in zip(x.d, ret):
            if pd.notna(v):
                recs.append((d, v - cost))
    if not recs:
        return None
    R = pd.DataFrame(recs, columns=['d', 'ret'])
    daily = R.groupby('d').ret.mean()
    nav = (1 + daily).cumprod()
    return dict(n=len(R), days=len(daily), mean=R.ret.mean() * 1e4,
                win=(R.ret > 0).mean(), d_win=(daily > 0).mean(),
                ann=nav.iloc[-1] ** (252 / max(len(daily), 1)) - 1,
                dd=(nav / nav.cummax() - 1).min(),
                sharpe=daily.mean() / daily.std() * np.sqrt(252) if daily.std() > 0 else 0,
                nav=nav)


def main():
    store = {}
    for sc, win in [(5, 6), (15, 2), (60, 1)]:
        df = pd.read_parquet(f'{OUT}/p8_ev{sc}.parquet')
        meta = pd.read_csv(f'{OUT}/p8_meta.csv', dtype={'code': str})
        df['idx'] = df.sym.map(meta.set_index('sym').idx)
        df = add_paths(df)
        store[sc] = df

        print()
        print('=' * 94)
        print(f'■ {sc} 分钟粒度 · 事件后路径（进场=t+1 开盘，扣费前，bp）')
        print('=' * 94)
        tabs = []
        for side, lab, thr in [('up', '冲高+1%', 0.01), ('up', '冲高+2%', 0.02),
                               ('dn', '跳水−1%', 0.01), ('dn', '跳水−2%', 0.02)]:
            P, n = path(df, win, thr, side)
            if P is None:
                print(f'{lab}: 样本不足')
                continue
            P.insert(0, '事件', lab)
            tabs.append(P)
        if tabs:
            T = pd.concat(tabs, ignore_index=True)
            print(T.round(1).to_string(index=False))
            T.to_csv(f'{OUT}/p8_path{sc}.csv', index=False, encoding='utf-8-sig')

    print()
    print('=' * 100)
    print('■ 可执行策略回测（每时点选 3 只、同指数去重、扣双边 20bp）')
    print('=' * 100)
    print(f'{"粒度":>4}{"条件":>15}{"持有":>6}{"笔数":>6}{"天":>5}{"单笔bp":>9}'
          f'{"单笔胜":>8}{"日胜":>7}{"年化":>9}{"回撤":>8}{"夏普":>7}')
    rows = []
    for sc, win in [(5, 6), (15, 2), (60, 1)]:
        df = store[sc]
        for lab, lo, hi, hold, k in [
            ('冲高0.5~1%', 0.005, 0.01, 'eod', 0),
            ('冲高1~2%', 0.01, 0.02, 'eod', 0),
            ('冲高2~5%', 0.02, 0.05, 'eod', 0),
            ('冲高1~3%短线', 0.01, 0.03, 'k', 3),
        ]:
            r = run_strategy(df, win, lo, hi, 3, hold=hold, k=k)
            if r is None:
                continue
            print(f'{sc:>4}{lab:>15}{hold:>6}{r["n"]:>6d}{r["days"]:>5d}'
                  f'{r["mean"]:>9.1f}{r["win"]:>8.0%}{r["d_win"]:>7.0%}'
                  f'{r["ann"]:>9.1%}{r["dd"]:>8.1%}{r["sharpe"]:>7.2f}')
            rows.append(dict(sc=sc, cond=lab, hold=hold,
                             **{k2: v for k2, v in r.items() if k2 != 'nav'}))
    pd.DataFrame(rows).to_csv(f'{OUT}/p8_strat.csv', index=False, encoding='utf-8-sig')


if __name__ == '__main__':
    main()
