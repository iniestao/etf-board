"""P6c 穷举 63 种资产组合 —— 给定只配 N 类，最优是哪 N 类。

用户是港股投资者，天然会配港股。但 P6b 显示「加港股 Calmar −0.011」。
本脚本把 2^6−1 种组合全跑，回答：
  Q1 每类资产的边际价值排序
  Q2 只配 2/3/4 类时的最优组合
  Q3 港股到底该不该留
"""
import sys
sys.path.insert(0, '.')
import itertools
import numpy as np
import pandas as pd
import tl_core as C

CL = C.CLUSTER_ORDER
REPS = [C.L2_PROXY[c][0] for c in CL]
COST = 5e-4
START = '2016-01-01'
CN_NAME = {'cn': 'A股', 'hk': '港股', 'dm': '纳指', 'gold': '黄金',
           'bond': '国债', 'cmdty': '商品'}


def month_last(dates):
    s = pd.Series(dates, index=dates)
    return set(s.groupby([dates.year, dates.month]).last().values)


def perf(nav):
    r = nav.pct_change(fill_method=None).fillna(0.0)
    ann = nav.iloc[-1] ** (252 / len(r)) - 1
    vol = r.std() * np.sqrt(252)
    dd = (nav / nav.cummax() - 1).min()
    return dict(ann=ann, dd=dd, sharpe=(ann - C.CASH_YIELD) / vol if vol > 0 else np.nan,
                calmar=ann / abs(dd) if dd < 0 else np.nan)


def bt(beta, ret, reb, cost=COST):
    T, Cn = beta.shape
    ml = np.array([d in reb for d in ret.index])
    w, cash = np.zeros(Cn), 1.0
    out = np.empty(T)
    dc = (1 + C.CASH_YIELD) ** (1 / 252) - 1
    R = ret.to_numpy()
    for i in range(T):
        if ml[i]:
            tgt = beta[i]
            turn = abs(tgt - w).sum() + abs((1 - tgt.sum()) - cash)
            w, cash = tgt.copy(), 1 - tgt.sum()
        else:
            turn = 0.0
        pnl = float((w * R[i]).sum())
        out[i] = pnl - turn * cost + cash * dc
        tot = 1 + pnl
        w = w * (1 + R[i]) / tot
        cash = cash / tot
    return pd.Series((1 + out).cumprod(), index=ret.index)


def main():
    b = C.load_book('2013-01-01')
    px = b.close[REPS].copy()
    px.columns = CL
    px = px.loc[START:]
    ret = px.pct_change(fill_method=None).fillna(0.0)
    MREB = month_last(px.index)
    ma = px.rolling(200, min_periods=100).mean()
    sig = (px > ma).astype(float).shift(1).fillna(0.0)

    rows = []
    for k in range(1, 7):
        for cs in itertools.combinations(CL, k):
            idx = [CL.index(c) for c in cs]
            n = k
            sp, sr, ss = px.iloc[:, idx], ret.iloc[:, idx], sig.iloc[:, idx]
            bh = bt(np.full((len(sp), n), 1 / n), sr, MREB)
            gt = bt(ss.to_numpy() / n, sr, MREB)
            p1, p2 = perf(bh), perf(gt)
            rows.append(dict(k=k, combo='+'.join(CN_NAME[c] for c in cs),
                             cs=','.join(cs),
                             BH年化=p1['ann'], BH回撤=p1['dd'], BH夏普=p1['sharpe'],
                             BH_Calmar=p1['calmar'],
                             GT年化=p2['ann'], GT回撤=p2['dd'], GT夏普=p2['sharpe'],
                             GT_Calmar=p2['calmar'],
                             均仓=float(ss.to_numpy().mean())))
    df = pd.DataFrame(rows)
    df.to_csv('out_tl/p6c_combos.csv', index=False)
    print(f'共 {len(df)} 种组合')

    print('\n' + '=' * 96)
    print('各 N 下的最优组合（按 Calmar）')
    print('=' * 96)
    print(f'{"N":>2}  {"BH 最优组合":<20}{"BH 年化/回撤/Calmar":<26}'
          f'{"闸门最优组合":<20}{"闸门 年化/回撤/Calmar":<26}')
    for k in range(1, 7):
        g = df[df.k == k].sort_values('GT_Calmar', ascending=False).iloc[0]
        gb = df[df.k == k].sort_values('BH_Calmar', ascending=False).iloc[0]
        print(f'{k:>2}  {gb.combo:<20}'
              f'{gb.BH年化:6.2%}/{gb.BH回撤:7.2%}/{gb.BH_Calmar:5.3f}      '
              f'{g.combo:<20}'
              f'{g.GT年化:6.2%}/{g.GT回撤:7.2%}/{g.GT_Calmar:5.3f}')

    print('\n' + '=' * 96)
    print('每类资产的边际价值：固定 N=5，逐个剔除，看 Calmar 掉多少')
    print('=' * 96)
    full = df[(df.k == 6)].iloc[0]
    print(f'  六类全配 BH Calmar {full.BH_Calmar:.3f} | 闸门 {full.GT_Calmar:.3f}')
    print(f'\n  {"剔除":<8}{"BH Calmar":>12}{"掉多少":>10}{"闸门Calmar":>13}{"掉多少":>10}')
    drops = []
    for c in CL:
        row = df[(df.k == 5) & (~df.cs.str.contains(c))]
        if len(row) == 0:
            continue
        r = row.iloc[0]
        drops.append((c, full.BH_Calmar - r.BH_Calmar, full.GT_Calmar - r.GT_Calmar))
        print(f'  {CN_NAME[c]:<8}{r.BH_Calmar:>12.3f}{full.BH_Calmar-r.BH_Calmar:>+10.3f}'
              f'{r.GT_Calmar:>13.3f}{full.GT_Calmar-r.GT_Calmar:>+10.3f}')
    print('\n  按「剔除后 Calmar 掉得最多」排序 = 重要性排序：')
    for i, (c, d1, d2) in enumerate(sorted(drops, key=lambda x: -x[1]), 1):
        print(f'    {i}. {CN_NAME[c]:<6} 剔除后 BH Calmar {d1:+.3f} / 闸门 {d2:+.3f}')

    print('\n' + '=' * 96)
    print('港股专项：含港股 vs 不含港股，同 N 对比')
    print('=' * 96)
    for k in range(2, 7):
        a = df[(df.k == k) & (df.cs.str.contains('hk'))].GT_Calmar
        b_ = df[(df.k == k) & (~df.cs.str.contains('hk'))].GT_Calmar
        if len(a) and len(b_):
            print(f'  N={k}  含港股 中位 {a.median():.3f} (n={len(a)})  |  '
                  f'不含港股 中位 {b_.median():.3f} (n={len(b_)})  → '
                  f'差 {a.median()-b_.median():+.3f}')

    print('\n' + '=' * 96)
    print('只配 2 类的全部 15 种（用户若只想两三种资产）')
    print('=' * 96)
    g2 = df[df.k == 2].sort_values('GT_Calmar', ascending=False)
    print(f'  {"组合":<16}{"BH Calmar":>11}{"闸门Calmar":>12}{"闸门年化":>10}{"回撤":>9}')
    for r in g2.itertuples():
        print(f'  {r.combo:<16}{r.BH_Calmar:>11.3f}{r.GT_Calmar:>12.3f}'
              f'{r.GT年化:>10.2%}{r.GT回撤:>9.2%}')


if __name__ == '__main__':
    main()
