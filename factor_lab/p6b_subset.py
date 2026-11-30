"""P6b 资产范围的选择 —— 分散 vs 择时，哪个更值钱。

P6 显示：6 只代表等权买入持有的回撤只有 −10.83%（不是 P3 里 −17.63% 那种）。
这说明分散已经把回撤压掉了大半。本脚本量化：
  只做 A 股 / 加港股 / 加纳指 / 加黄金 / 加债券 —— 每加一类的边际贡献
  以及每一档上「闸门」相对「买入持有」的增量
"""
import sys
sys.path.insert(0, '.')
import numpy as np
import pandas as pd
import tl_core as C

CL = C.CLUSTER_ORDER
REPS = [C.L2_PROXY[c][0] for c in CL]
COST = 5e-4
START = '2016-01-01'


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


def bt(beta, ret, reb, cost):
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


def gate(px, win=200, lag=1):
    ma = px.rolling(win, min_periods=win // 2).mean()
    s = (px > ma).astype(float)
    return s.shift(lag).fillna(0.0)


def main():
    b = C.load_book('2013-01-01')
    px = b.close[REPS].copy()
    px.columns = CL
    px = px.loc[START:]
    ret = px.pct_change(fill_method=None).fillna(0.0)
    MREB = month_last(px.index)
    sig = gate(px, 200)

    subsets = [
        ('①A股', ['cn']),
        ('②+港股', ['cn', 'hk']),
        ('③+纳指', ['cn', 'hk', 'dm']),
        ('④+黄金', ['cn', 'hk', 'dm', 'gold']),
        ('⑤+国债', ['cn', 'hk', 'dm', 'gold', 'bond']),
        ('⑥+商品', ['cn', 'hk', 'dm', 'gold', 'bond', 'cmdty']),
    ]
    # 说明：商品 2019-12 才上市，为了让⑥和⑤可比，⑥另给一版去掉商品
    rows = []
    print('=' * 92)
    print('资产范围：买入持有 vs MA200 闸门（fixed=各 1/N，空仓拿现金）')
    print('=' * 92)
    print(f'{"组合":<8}{"N":>3}  {"买入持有 年化/回撤/夏普/Calmar":<34}'
          f'{"闸门 年化/回撤/夏普/Calmar":<34}{"ΔCalmar":>8}')
    for name, cs in subsets:
        idx = [CL.index(c) for c in cs]
        n = len(idx)
        sub_px, sub_ret = px.iloc[:, idx], ret.iloc[:, idx]
        sub_sig = sig.iloc[:, idx]
        # 买入持有
        bh = bt(np.full((len(sub_px), n), 1 / n), sub_ret, MREB, COST)
        # 闸门
        gb = sub_sig.to_numpy() / n
        gt = bt(gb, sub_ret, MREB, COST)
        p1, p2 = perf(bh), perf(gt)
        rows.append(dict(组合=name, N=n,
                         BH年化=p1['ann'], BH回撤=p1['dd'], BH夏普=p1['sharpe'],
                         BH_Calmar=p1['calmar'],
                         GT年化=p2['ann'], GT回撤=p2['dd'], GT夏普=p2['sharpe'],
                         GT_Calmar=p2['calmar'],
                         均仓=float(sub_sig.to_numpy().mean()),
                         dCalmar=p2['calmar'] - p1['calmar']))
        print(f'{name:<8}{n:>3}  '
              f'{p1["ann"]:6.2%}/{p1["dd"]:7.2%}/{p1["sharpe"]:5.2f}/{p1["calmar"]:5.3f}   '
              f'{p2["ann"]:6.2%}/{p2["dd"]:7.2%}/{p2["sharpe"]:5.2f}/{p2["calmar"]:5.3f}   '
              f'{p2["calmar"]-p1["calmar"]:+8.3f}')

    df = pd.DataFrame(rows)
    df.to_csv('out_tl/p6b_subset.csv', index=False)

    # ---- 边际贡献：每加一类的增量 ----
    print('\n' + '=' * 92)
    print('每加一类资产的边际贡献（相对上一档）')
    print('=' * 92)
    print(f'{"加什么":<10}{"BH回撤改善":>12}{"BH_Calmar改善":>15}'
          f'{"闸门回撤改善":>14}{"闸门_Calmar改善":>16}')
    for i in range(1, len(df)):
        a, bb = df.iloc[i - 1], df.iloc[i]
        add = subsets[i][0][1:]
        print(f'{add:<10}{bb.BH回撤-a.BH回撤:>12.2%}{bb.BH_Calmar-a.BH_Calmar:>15.3f}'
              f'{bb.GT回撤-a.GT回撤:>14.2%}{bb.GT_Calmar-a.GT_Calmar:>16.3f}')

    # ---- 闸门的增量 vs 分散的增量 ----
    print('\n' + '=' * 92)
    print('总账：从「只做A股买入持有」到「六簇+闸门」')
    print('=' * 92)
    a, z = df.iloc[0], df.iloc[-1]
    print(f'  起点  {a.组合:<8} {a.BH年化:6.2%} / {a.BH回撤:7.2%} / Calmar {a.BH_Calmar:.3f}')
    print(f'  只分散{a.组合:<7}→{z.组合:<8} {z.BH年化:6.2%} / {z.BH回撤:7.2%} / '
          f'Calmar {z.BH_Calmar:.3f}   ← 分散贡献 Calmar {z.BH_Calmar-a.BH_Calmar:+.3f}')
    print(f'  只闸门{a.组合:<7}→{a.组合}+闸门 {a.GT年化:6.2%} / {a.GT回撤:7.2%} / '
          f'Calmar {a.GT_Calmar:.3f}   ← 择时贡献 Calmar {a.GT_Calmar-a.BH_Calmar:+.3f}')
    print(f'  全都要{a.组合:<7}→{z.组合}+闸门 {z.GT年化:6.2%} / {z.GT回撤:7.2%} / '
          f'Calmar {z.GT_Calmar:.3f}   ← 合计 {z.GT_Calmar-a.BH_Calmar:+.3f}')

    # ---- 同一档位上，闸门 vs 加一类资产 ----
    print('\n' + '=' * 92)
    print('关键对比：加一类资产  vs  给现有资产加闸门')
    print('=' * 92)
    for i in range(len(df) - 1):
        a, bb = df.iloc[i], df.iloc[i + 1]
        print(f'  {a.组合:<8} 加{bb.组合[1:]:<6} → Calmar {bb.BH_Calmar:.3f} '
              f'(+{bb.BH_Calmar-a.BH_Calmar:.3f})   |   '
              f'同一档位加闸门 → Calmar {a.GT_Calmar:.3f} (+{a.GT_Calmar-a.BH_Calmar:.3f})')

    # ---- full 模式（活跃簇等分满仓）在六簇上的表现 ----
    print('\n' + '=' * 92)
    print('六簇 full 模式：不留现金，仓位在活跃簇间等分')
    print('=' * 92)
    for win in (150, 180, 200, 220, 250):
        s = gate(px, win)
        n = s.sum(axis=1).replace(0, np.nan)
        beta = s.div(n, axis=0).fillna(0).to_numpy()
        nav = bt(beta, ret, MREB, COST)
        q = perf(nav)
        print(f'  MA{win:<4} {q["ann"]:6.2%} / {q["dd"]:7.2%} / 夏普 {q["sharpe"]:5.3f} / '
              f'Calmar {q["calmar"]:5.3f}  均仓 {s.to_numpy().mean():.0%}')

    # ---- 当前信号 ----
    print('\n' + '=' * 92)
    print('最新信号（数据截至 %s）' % px.index[-1].date())
    print('=' * 92)
    last = px.index[-1]
    ma200 = px.rolling(200).mean()
    for c in CL:
        v = px[c].loc[last]
        m = ma200[c].loc[last]
        if pd.isna(v):
            print(f'  {c:<6} 无数据')
            continue
        dev = v / m - 1
        print(f'  {c:<6} {REPS[CL.index(c)]}  收盘 {v:8.3f}  MA200 {m:8.3f}  '
              f'偏离 {dev:+7.2%}  →  {"持有" if dev > 0 else "空仓"}')
    on = int(sig.loc[last].sum())
    print(f'\n  活跃簇 {on}/6 → fixed 模式建议总仓位 {on/6:.0%}，'
          f'full 模式 {on} 个活跃簇各 {1/on:.0%}' if on else '')


if __name__ == '__main__':
    main()
