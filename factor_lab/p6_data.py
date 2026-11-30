"""生成 P6 最终报告：一份可执行的操作手册。"""
import sys
sys.path.insert(0, '.')
import json
import numpy as np
import pandas as pd
import tl_core as C

CL = C.CLUSTER_ORDER
REPS = [C.L2_PROXY[c][0] for c in CL]
COST = 5e-4
OUT = 'out_tl/'
NAME = dict(cn='A股', hk='港股', dm='纳指', gold='黄金', bond='国债', cmdty='商品')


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


def build():
    b = C.load_book('2013-01-01')
    px = b.close[REPS].copy()
    px.columns = CL
    px = px.loc['2016-01-01':]
    reb = month_last(px.index)
    ret = px.pct_change(fill_method=None).fillna(0.0)
    ma = px.rolling(200, min_periods=100).mean()
    sig = (px > ma).astype(float).shift(1).fillna(0.0)

    def run(cs, gate):
        idx = [CL.index(c) for c in cs]
        k = len(cs)
        sp = px.iloc[:, idx]
        sr = ret.iloc[:, idx]
        ss = sig.iloc[:, idx]
        beta = (ss.to_numpy() / k) if gate else np.full((len(sp), k), 1 / k)
        return bt(beta, sr, reb), ss

    PL = {
        'P0_A': (['cn'], False),
        'P1_6bh': (CL, False),
        'P2_6gt': (CL, True),
        'P7_5gt': (['cn', 'dm', 'gold', 'bond', 'cmdty'], True),
        'P3_3bh': (['dm', 'gold', 'bond'], False),
    }
    navs, stats, sigs = {}, {}, {}
    for k, (cs, g) in PL.items():
        nav, ss = run(cs, g)
        navs[k] = nav
        q = perf(nav)
        o = nav.loc['2021-01-01':]
        i = nav.loc[:'2020-12-31']
        q['is'] = perf(i / i.iloc[0])['calmar']
        q['oos'] = perf(o / o.iloc[0])['calmar']
        q['oos_ann'] = perf(o / o.iloc[0])['ann']
        q['oos_dd'] = perf(o / o.iloc[0])['dd']
        stats[k] = q
        sigs[k] = ss

    # ---- 图1 净值（月末，对数）----
    keys = ['P0_A', 'P1_6bh', 'P2_6gt', 'P7_5gt']
    nm = [navs[k].resample('ME').last() for k in keys]
    base = pd.DataFrame({k: v for k, v in zip(keys, nm)}).dropna(how='all')
    base = base / base.iloc[0]
    json.dump({'d': [x.strftime('%Y-%m') for x in base.index],
               **{k: [round(float(v), 3) for v in base[k]] for k in keys}},
              open(OUT + 'p6_c_nav.json', 'w'))

    # ---- 图2 逐年 P2 vs P1 ----
    y2 = navs['P2_6gt'].resample('YE').last().pct_change()
    y1 = navs['P1_6bh'].resample('YE').last().pct_change()
    y2.iloc[0] = navs['P2_6gt'].resample('YE').last().iloc[0] - 1
    y1.iloc[0] = navs['P1_6bh'].resample('YE').last().iloc[0] - 1
    pos2 = np.array(sigs['P2_6gt'].resample('YE').mean().mean(axis=1))
    json.dump({'y': [str(t.year) for t in y2.index],
               'a': [round(float(v) * 100, 2) for v in y2],
               'b': [round(float(v) * 100, 2) for v in y1],
               'pos': [round(float(v) * 100, 0) for v in pos2]},
              open(OUT + 'p6_c_year.json', 'w'))

    # ---- 图3 当前信号偏离度 ----
    last = px.index[-1]
    devs = []
    for c in CL:
        v, m = px[c].loc[last], ma[c].loc[last]
        devs.append(dict(c=NAME[c], code=REPS[CL.index(c)],
                         dev=round(float(v / m - 1) * 100, 2),
                         on=bool(v > m)))
    json.dump(devs, open(OUT + 'p6_c_sig.json', 'w'))

    # ---- 汇总表 ----
    rows = [
        ('只做 A 股 · 一直拿着', 'P0_A', '510300 单只'),
        ('六类等权 · 一直拿着', 'P1_6bh', '六只各 1/6'),
        ('六类等权 · MA200 闸门', 'P2_6gt', '六只各 1/6，线下清空'),
        ('五类（除港股）· MA200 闸门', 'P7_5gt', '五只各 1/5，线下清空'),
        ('三类核心 · 一直拿着', 'P3_3bh', '纳指/黄金/国债各 1/3'),
    ]
    tab = []
    for label, k, note in rows:
        q = stats[k]
        tab.append(dict(label=label, note=note, ann=q['ann'], dd=q['dd'],
                        sharpe=q['sharpe'], is_=q['is'], oos=q['oos']))
    json.dump(tab, open(OUT + 'p6_c_tab.json', 'w'), default=float)
    return tab, stats, navs, sigs, px, ma, last


if __name__ == '__main__':
    tab, stats, navs, sigs, px, ma, last = build()
    for t in tab:
        print(f"{t['label']:<28} {t['ann']:6.2%} {t['dd']:7.2%} "
              f"{t['sharpe']:5.2f}  IS {t['is_']:5.3f}  OOS {t['oos']:5.3f}")
    print('\n最新', last.date())
    print(json.load(open(OUT + 'p6_c_sig.json')))
