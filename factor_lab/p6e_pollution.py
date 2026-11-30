"""P6e 两个污染源排查 + 各类资产明细。

污染 1：商品 ETF（159985）2019-12 才上市，IS(2016-2020) 里只有 1 年，
        但「纳指+黄金+国债+商品」被评为 IS 最优。要剔除重验。
污染 2：国债 OOS Calmar 2.11，来自 2021-2026 的降息周期，
        10Y 收益率从 3.2% 降到 1.6%，这段不可复制。
"""
import sys
sys.path.insert(0, '.')
import itertools
import numpy as np
import pandas as pd
import tl_core as C

CL = C.CLUSTER_ORDER
REPS = [C.L2_PROXY[c][0] for c in CL]
CN_NAME = {'cn': 'A股', 'hk': '港股', 'dm': '纳指', 'gold': '黄金',
           'bond': '国债', 'cmdty': '商品'}
COST = 5e-4


def month_last(dates):
    s = pd.Series(dates, index=dates)
    return set(s.groupby([dates.year, dates.month]).last().values)


def perf(nav):
    r = nav.pct_change(fill_method=None).fillna(0.0)
    ann = nav.iloc[-1] ** (252 / len(r)) - 1
    vol = r.std() * np.sqrt(252)
    dd = (nav / nav.cummax() - 1).min()
    return dict(ann=ann, dd=dd, vol=vol,
                sharpe=(ann - C.CASH_YIELD) / vol if vol > 0 else np.nan,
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


def run(px, cs, lo, hi, gate_on=True):
    idx = [CL.index(c) for c in cs]
    k = len(cs)
    sp = px.iloc[:, idx].loc[lo:hi]
    sr = sp.pct_change(fill_method=None).fillna(0.0)
    ss = (sp > sp.rolling(200, min_periods=100).mean()).astype(float).shift(1).fillna(0.0)
    reb = month_last(sp.index)
    if gate_on:
        nav = bt(ss.to_numpy() / k, sr, reb)
    else:
        nav = bt(np.full((len(sp), k), 1 / k), sr, reb)
    return perf(nav), nav


def main():
    b = C.load_book('2013-01-01')
    px = b.close[REPS].copy()
    px.columns = CL
    px = px.loc['2016-01-01':]

    # ---------- 污染 1：剔除商品重跑 ----------
    print('=' * 92)
    print('污染 1 排查：剔除商品（2019-12 才上市），五类重跑 IS/OOS')
    print('=' * 92)
    print(f'  {"组合":<26}{"IS_BH":>8}{"OOS_BH":>9}{"IS_闸门":>9}{"OOS_闸门":>10}')
    tests = [
        ('纳指+黄金+国债+商品', ['dm', 'gold', 'bond', 'cmdty']),
        ('纳指+黄金+国债', ['dm', 'gold', 'bond']),
        ('纳指+黄金', ['dm', 'gold']),
        ('纳指+国债', ['dm', 'bond']),
        ('A股+纳指+黄金+国债+商品', ['cn', 'dm', 'gold', 'bond', 'cmdty']),
        ('五类（无商品）', ['cn', 'hk', 'dm', 'gold', 'bond']),
        ('六类全配', CL),
    ]
    for nm, cs in tests:
        p1, _ = run(px, cs, '2016-01-01', '2020-12-31', gate_on=False)
        p2, _ = run(px, cs, '2021-01-01', '2099-01-01', gate_on=False)
        p3, _ = run(px, cs, '2016-01-01', '2020-12-31', gate_on=True)
        p4, _ = run(px, cs, '2021-01-01', '2099-01-01', gate_on=True)
        print(f'  {nm:<26}{p1["calmar"]:>8.3f}{p2["calmar"]:>9.3f}'
              f'{p3["calmar"]:>9.3f}{p4["calmar"]:>10.3f}')

    # ---------- 只从 2019-12 起（商品齐全）----------
    print('\n' + '=' * 92)
    print('污染 1 补充：2019-12 起（所有资产齐全）2.9 年小样本')
    print('=' * 92)
    lo = '2019-12-05'
    print(f'  {"组合":<26}{"BH年化":>9}{"BH回撤":>9}{"BH_Calmar":>11}'
          f'{"闸门年化":>10}{"闸门回撤":>10}{"GT_Calmar":>11}')
    for nm, cs in tests[-3:]:
        p1, _ = run(px, cs, lo, '2099-01-01', gate_on=False)
        p2, _ = run(px, cs, lo, '2099-01-01', gate_on=True)
        print(f'  {nm:<26}{p1["ann"]:>9.2%}{p1["dd"]:>9.2%}{p1["calmar"]:>11.3f}'
              f'{p2["ann"]:>10.2%}{p2["dd"]:>10.2%}{p2["calmar"]:>11.3f}')

    # ---------- 污染 2：各类资产分段明细 ----------
    print('\n' + '=' * 92)
    print('污染 2 排查：各类资产逐段表现（买入持有）')
    print('=' * 92)
    print(f'  {"资产":<8}{"16-20年化":>11}{"16-20回撤":>11}{"21-26年化":>11}'
          f'{"21-26回撤":>11}{"全段年化":>10}{"全段回撤":>10}{"全段Calmar":>12}')
    for c in CL:
        segs = []
        for lo2, hi2 in (('2016-01-01', '2020-12-31'), ('2021-01-01', '2099-01-01'),
                         ('2016-01-01', '2099-01-01')):
            q, _ = run(px, [c], lo2, hi2, gate_on=False)
            segs.append(q)
        print(f'  {CN_NAME[c]:<8}{segs[0]["ann"]:>11.2%}{segs[0]["dd"]:>11.2%}'
              f'{segs[1]["ann"]:>11.2%}{segs[1]["dd"]:>11.2%}'
              f'{segs[2]["ann"]:>10.2%}{segs[2]["dd"]:>10.2%}{segs[2]["calmar"]:>12.3f}')

    # ---------- 国债：降息周期还能延续吗 ----------
    print('\n' + '=' * 92)
    print('国债 ETF（511010）分年收益 —— 看 Calmar 2.1 依赖什么')
    print('=' * 92)
    s = px['bond'].dropna()
    yr = s.resample('YE').last().pct_change().dropna()
    for t, v in yr.items():
        bar = '#' * max(1, int(abs(v) * 300))
        print(f'  {t.year}  {v:+7.2%}  {bar}')
    print(f'\n  2016-2020 累计 {(1+yr[yr.index.year<=2020]).prod()-1:+.2%}  '
          f'2021-2026 累计 {(1+yr[yr.index.year>=2021]).prod()-1:+.2%}')
    print('  注：2021-2026 中债 10Y 收益率由 3.2% 降至约 1.6%，是历史级降息周期。')


if __name__ == '__main__':
    main()
