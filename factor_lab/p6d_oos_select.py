"""P6d 「选组合」这件事本身可不可信 —— IS/OOS 排名检验。

P6c 显示：六类全配 Calmar 0.912，但「纳指+黄金+国债+商品」有 1.315。
问题是这 1.315 是 2016-2026 的**事后**结果。若 IS 排名能预测 OOS 排名，
就说明「挑资产」是可操作的；若不能，就只能等权全配，不要挑。

方法：IS 2016-2020 排 63 个组合 → 取 top5 / 等权全配 / 随机，看 OOS 2021- 表现。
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
CN_NAME = {'cn': 'A股', 'hk': '港股', 'dm': '纳指', 'gold': '黄金',
           'bond': '国债', 'cmdty': '商品'}
IS_END = '2020-12-31'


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
    px = px.loc['2016-01-01':]
    ret = px.pct_change(fill_method=None).fillna(0.0)
    MREB = month_last(px.index)
    ma = px.rolling(200, min_periods=100).mean()
    sig = (px > ma).astype(float).shift(1).fillna(0.0)

    rows = []
    for k in range(1, 7):
        for cs in itertools.combinations(CL, k):
            idx = [CL.index(c) for c in cs]
            sp, sr, ss = px.iloc[:, idx], ret.iloc[:, idx], sig.iloc[:, idx]
            for tag, lo, hi in (('IS', '2016-01-01', IS_END),
                                ('OOS', '2021-01-01', '2099-01-01')):
                srx = sr.loc[lo:hi]
                bhx = bt(np.full((len(srx), k), 1 / k), srx, MREB)
                gtx = bt(ss.loc[lo:hi].to_numpy() / k, srx, MREB)
                p1, p2 = perf(bhx), perf(gtx)
                rows.append(dict(k=k, combo='+'.join(CN_NAME[c] for c in cs),
                                 cs=','.join(cs), seg=tag,
                                 BH_calmar=p1['calmar'], BH_ann=p1['ann'],
                                 BH_dd=p1['dd'],
                                 GT_calmar=p2['calmar'], GT_ann=p2['ann'],
                                 GT_dd=p2['dd']))
    df = pd.DataFrame(rows)
    df.to_csv('out_tl/p6d_is_oos.csv', index=False)

    W = df.pivot_table(index='combo', columns='seg',
                       values=['BH_calmar', 'GT_calmar']).dropna()

    # ---------- 排名相关性 ----------
    print('=' * 90)
    print('IS(2016-2020) 排名 能否预测 OOS(2021-) 排名？63 个组合')
    print('=' * 90)
    for col, nm in (('BH_calmar', '买入持有'), ('GT_calmar', 'MA200 闸门')):
        a = W[(col, 'IS')].rank(ascending=False)
        bb = W[(col, 'OOS')].rank(ascending=False)
        rho = a.corr(bb, method='spearman')
        print(f'  {nm:<10} Spearman ρ = {rho:+.3f}   (n={len(a)})')

    # ---------- top5 逐段表现 ----------
    print('\n' + '=' * 90)
    print('用 IS 挑 top5，看 OOS 是否还在前列')
    print('=' * 90)
    for col, nm in (('BH_calmar', '买入持有'), ('GT_calmar', 'MA200 闸门')):
        top = W[(col, 'IS')].nlargest(5)
        print(f'\n  【{nm}】IS 前 5 名：')
        print(f'  {"组合":<22}{"IS_Calmar":>11}{"OOS_Calmar":>12}{"OOS排名":>9}{"OOS年化":>10}{"OOS回撤":>9}')
        oos_rank = W[(col, 'OOS')].rank(ascending=False)
        for combo, v in top.items():
            r = df[(df.combo == combo) & (df.seg == 'OOS')].iloc[0]
            key = col.replace('calmar', '')
            print(f'  {combo:<22}{v:>11.3f}{oos_rank[combo]:>12.0f}/63'
                  f'{r[key+"ann"]:>10.2%}{r[key+"dd"]:>9.2%}')
        # top5 的 OOS 中位
        med = W.loc[top.index, (col, 'OOS')].median()
        allmed = W[(col, 'OOS')].median()
        print(f'  → top5 的 OOS Calmar 中位 {med:.3f}  全体中位 {allmed:.3f}  '
              f'差 {med-allmed:+.3f}')

    # ---------- 等权全配 vs 事后最优 vs 随机 ----------
    print('\n' + '=' * 90)
    print('三条路线在 OOS 的实际结果')
    print('=' * 90)
    picks = {
        '六类等权（不挑）+ 闸门': ('cn,hk,dm,gold,bond,cmdty', 'GT'),
        '六类等权（不挑）买入持有': ('cn,hk,dm,gold,bond,cmdty', 'BH'),
        'IS 最优四类（纳指黄金国债商品）+ 闸门': ('dm,gold,bond,cmdty', 'GT'),
        'IS 最优四类 买入持有': ('dm,gold,bond,cmdty', 'BH'),
        '事后最优（纳指黄金国债商品）+ 闸门': ('dm,gold,bond,cmdty', 'GT'),
    }
    for nm, (cs, kind) in picks.items():
        r = df[(df.cs == cs) & (df.seg == 'OOS')].iloc[0]
        k2 = 'GT' if kind == 'GT' else 'BH'
        print(f'  {nm:<38} {r[k2+"_ann"]:6.2%} / {r[k2+"_dd"]:7.2%} / '
              f'Calmar {r[k2+"_calmar"]:5.3f}')

    # ---------- 单类资产的 IS→OOS 变化 ----------
    print('\n' + '=' * 90)
    print('单类资产：IS 与 OOS 的 Calmar（看谁稳定）')
    print('=' * 90)
    print(f'  {"资产":<8}{"IS_BH":>9}{"OOS_BH":>9}{"变化":>9}   '
          f'{"IS_闸门":>9}{"OOS_闸门":>10}{"变化":>9}')
    for c in CL:
        r1 = df[(df.cs == c) & (df.seg == 'IS')].iloc[0]
        r2 = df[(df.cs == c) & (df.seg == 'OOS')].iloc[0]
        print(f'  {CN_NAME[c]:<8}{r1.BH_calmar:>9.3f}{r2.BH_calmar:>9.3f}'
              f'{r2.BH_calmar-r1.BH_calmar:>+9.3f}   '
              f'{r1.GT_calmar:>9.3f}{r2.GT_calmar:>10.3f}'
              f'{r2.GT_calmar-r1.GT_calmar:>+9.3f}')

    # ---------- 闸门增益的 IS→OOS ----------
    print('\n' + '=' * 90)
    print('闸门增益（GT − BH）在 IS 与 OOS 的一致性')
    print('=' * 90)
    W['dIS'] = W[('GT_calmar', 'IS')] - W[('BH_calmar', 'IS')]
    W['dOOS'] = W[('GT_calmar', 'OOS')] - W[('BH_calmar', 'OOS')]
    print(f'  IS 里闸门增益中位 {W.dIS.median():+.3f}，为正 {(W.dIS>0).mean():.0%}')
    print(f'  OOS 里闸门增益中位 {W.dOOS.median():+.3f}，为正 {(W.dOOS>0).mean():.0%}')
    print(f'  两段增益的相关 ρ = {W.dIS.corr(W.dOOS, method="spearman"):+.3f}')
    print(f'  两段都为正的组合占比 {((W.dIS>0)&(W.dOOS>0)).mean():.0%}')
    print('\n  增益为负最多的组合（闸门拖后腿）：')
    for combo in W.nsmallest(3, 'dOOS').index:
        print(f'    {combo:<26} IS {float(W.loc[combo, "dIS"]):+.3f}  '
              f'OOS {float(W.loc[combo, "dOOS"]):+.3f}')


if __name__ == '__main__':
    main()
