"""P6f 可执行套餐 —— 三档配置的完整指标与当前持仓。

不追求最优，追求「在参数扰动和样本外都不会错得太离谱」。
"""
import sys
sys.path.insert(0, '.')
import numpy as np
import pandas as pd
import tl_core as C

CL = C.CLUSTER_ORDER
REPS = [C.L2_PROXY[c][0] for c in CL]
NAME = dict(cn='A股 510300', hk='港股 159920', dm='纳指 513100',
            gold='黄金 518880', bond='国债 511010', cmdty='商品 159985')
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


def main():
    b = C.load_book('2013-01-01')
    px = b.close[REPS].copy()
    px.columns = CL
    px = px.loc['2016-01-01':]
    reb = month_last(px.index)
    ma = px.rolling(200, min_periods=100).mean()
    sig = (px > ma).astype(float).shift(1).fillna(0.0)

    PLANS = {
        'P0 只做A股·买入持有': (['cn'], False),
        'P1 六类等权·买入持有': (CL, False),
        'P2 六类等权·MA200闸门（推荐）': (CL, True),
        'P3 三类核心·买入持有': (['dm', 'gold', 'bond'], False),
        'P4 三类核心·闸门': (['dm', 'gold', 'bond'], True),
        'P5 四类（A股纳指黄金国债）·买入持有': (['cn', 'dm', 'gold', 'bond'], False),
        'P6 四类·闸门': (['cn', 'dm', 'gold', 'bond'], True),
        'P7 五类（除港股）·闸门': (['cn', 'dm', 'gold', 'bond', 'cmdty'], True),
    }
    rows = []
    print('=' * 100)
    print('八档配置：全样本 / IS / OOS')
    print('=' * 100)
    print(f'{"配置":<34}{"全段 年化/回撤/夏普/Calmar":<34}{"IS_Calmar":>10}{"OOS_Calmar":>11}')
    for nm, (cs, gate) in PLANS.items():
        idx = [CL.index(c) for c in cs]
        k = len(cs)
        sp, sr, ss = px.iloc[:, idx], px.iloc[:, idx].pct_change(fill_method=None).fillna(0.0), \
            sig.iloc[:, idx]
        beta = (ss.to_numpy() / k) if gate else np.full((len(sp), k), 1 / k)
        nav = bt(beta, sr, reb)
        q = perf(nav)
        oos = nav.loc['2021-01-01':]
        qo = perf(oos / oos.iloc[0])
        iss = nav.loc[:'2020-12-31']
        qi = perf(iss / iss.iloc[0])
        rows.append(dict(plan=nm, cs=','.join(cs), gate=gate,
                         ann=q['ann'], dd=q['dd'], sharpe=q['sharpe'],
                         calmar=q['calmar'], is_calmar=qi['calmar'],
                         oos_calmar=qo['calmar'], oos_ann=qo['ann'], oos_dd=qo['dd']))
        print(f'{nm:<34}{q["ann"]:6.2%}/{q["dd"]:7.2%}/{q["sharpe"]:5.2f}/{q["calmar"]:5.3f}'
              f'    {qi["calmar"]:>9.3f}{qo["calmar"]:>11.3f}')
    pd.DataFrame(rows).to_csv('out_tl/p6f_plans.csv', index=False)

    # ---- 推荐方案的压力测试 ----
    print('\n' + '=' * 100)
    print('推荐方案（P2 六类等权 + MA200）的压力测试')
    print('=' * 100)
    i2 = [CL.index(c) for c in CL]
    sp = px.iloc[:, i2]
    sr = sp.pct_change(fill_method=None).fillna(0.0)
    print(f'  {"条件":<28}{"年化":>9}{"回撤":>9}{"夏普":>8}{"Calmar":>9}')
    for ma_w in (150, 180, 200, 220, 250):
        s = (sp > sp.rolling(ma_w, min_periods=ma_w // 2).mean()).astype(float).shift(1).fillna(0.0)
        for cbp in ([5] if ma_w != 200 else [5, 10, 20, 30, 50]):
            nav = bt(s.to_numpy() / 6, sr, reb, cbp * 1e-4)
            q = perf(nav)
            tag = f'MA{ma_w}' if ma_w != 200 else f'MA200 成本{cbp}bp'
            print(f'  {tag:<28}{q["ann"]:>9.2%}{q["dd"]:>9.2%}{q["sharpe"]:>8.2f}'
                  f'{q["calmar"]:>9.3f}')
    # 滞后一天 / 一周
    print()
    for lag in (0, 1, 2, 5):
        s = (sp > sp.rolling(200, min_periods=100).mean()).astype(float).shift(1 + lag).fillna(0.0)
        nav = bt(s.to_numpy() / 6, sr, reb)
        q = perf(nav)
        print(f'  {"信号滞后 "+str(lag)+" 天":<28}{q["ann"]:>9.2%}{q["dd"]:>9.2%}'
              f'{q["sharpe"]:>8.2f}{q["calmar"]:>9.3f}')

    # ---- 当前持仓 ----
    print('\n' + '=' * 100)
    print(f'当前信号（数据截至 {px.index[-1].date()}）')
    print('=' * 100)
    last = px.index[-1]
    on = []
    for c in CL:
        v, m = px[c].loc[last], ma[c].loc[last]
        if pd.isna(v):
            print(f'  {NAME[c]:<14} 无数据')
            continue
        dev = v / m - 1
        flag = '持有' if dev > 0 else '空仓'
        if dev > 0:
            on.append(c)
        print(f'  {NAME[c]:<14} {v:8.3f}  MA200 {m:8.3f}  偏离 {dev:+7.2%}  {flag}')
    n = len(on)
    print(f'\n  P2（六类 fixed）：持仓 {n}/6 → 总仓位 {n/6:.0%}，'
          f'每只 {(1/6 if n else 0):.0%}，其余货币基金')
    if n:
        print(f'  P2 满仓变体（full）：{n} 个活跃簇各 {1/n:.0%} → '
              + '、'.join(NAME[c].split()[0] for c in on))

    # ---- 历史每年收益 ----
    print('\n' + '=' * 100)
    print('P2 逐年收益（六类 + MA200 闸门）')
    print('=' * 100)
    s200 = (sp > sp.rolling(200, min_periods=100).mean()).astype(float).shift(1).fillna(0.0)
    nav2 = bt(s200.to_numpy() / 6, sr, reb)
    nav1 = bt(np.full((len(sp), 6), 1 / 6), sr, reb)
    y2 = nav2.resample('YE').last().pct_change()
    y1 = nav1.resample('YE').last().pct_change()
    y2.iloc[0] = nav2.resample('YE').last().iloc[0] - 1
    y1.iloc[0] = nav1.resample('YE').last().iloc[0] - 1
    print(f'  {"年份":<6}{"P2 闸门":>10}{"六类买入持有":>14}{"差":>9}{"当年活跃簇":>10}')
    for t in y2.index:
        d = y2[t] - y1[t]
        avg = s200.loc[str(t.year)].to_numpy().mean()
        print(f'  {t.year:<6}{y2[t]:>10.2%}{y1[t]:>14.2%}{d:>+9.2%}{avg:>10.0%}')
    print(f'  {"合计":<6}{nav2.iloc[-1]**(252/len(nav2))-1:>10.2%}'
          f'{nav1.iloc[-1]**(252/len(nav1))-1:>14.2%}')


if __name__ == '__main__':
    main()
