"""P7b 趋势确认 + 高 β 选择 —— 用户框架的可实现版本。

不预测牛熊（P4 已证明判不出来），只确认「当下是否在趋势中」：
  宽基 > MA200 → 持有 β 最高的 N 只行业 ETF
  宽基 < MA200 → 空仓 / 切低 β / 切债

对照：一直等权、一直高β、宽基+闸门、β topN + 闸门
"""
import sys
sys.path.insert(0, '.')
import numpy as np
import pandas as pd
import tl_core as C

START = '2020-01-01'
MIN_AMT = 3e7
COST = 5e-4


def month_ends(dates):
    s = pd.Series(dates, index=dates)
    return list(s.groupby([dates.year, dates.month]).last().values)


def perf(nav):
    r = nav.pct_change(fill_method=None).fillna(0.0)
    ann = nav.iloc[-1] ** (252 / len(r)) - 1
    vol = r.std() * np.sqrt(252)
    dd = (nav / nav.cummax() - 1).min()
    return dict(ann=ann, dd=dd, vol=vol,
                sharpe=(ann - C.CASH_YIELD) / vol if vol > 0 else np.nan,
                calmar=ann / abs(dd) if dd < 0 else np.nan)


def capture(nav, mnav):
    """上行/下行捕获（日频，按市场月收益符号分组）。"""
    r = nav.pct_change(fill_method=None).fillna(0.0)
    m = mnav.pct_change(fill_method=None).fillna(0.0)
    mm = (1 + m).resample('ME').prod() - 1
    rr = (1 + r).resample('ME').prod() - 1
    up, dn = mm > 0, mm <= 0
    u = rr[up].mean() / mm[up].mean()
    d = rr[dn].mean() / mm[dn].mean()
    return float(u), float(d), float(u / abs(d))


def main():
    b = C.load_book('2019-01-01')
    px = b.close
    rt = b.ret(1)
    pool = b.cls[b.cls.isin(['sector', 'style'])].index
    broad = b.cls[b.cls == 'broad'].index
    tb = b.tradable[broad].fillna(False).astype(bool)
    mkt = rt[broad].where(tb).mean(axis=1, skipna=True)
    mkt = mkt.where(tb.sum(axis=1) >= 3)
    mnav = (1 + mkt.fillna(0)).cumprod()
    mma200 = mnav.rolling(200, min_periods=100).mean()

    cov = rt[pool].rolling(120, min_periods=60).cov(mkt)
    beta = cov.div(mkt.rolling(120, min_periods=60).var(), axis=0)

    # 宽基代表（510300）与债（511010）
    hs300 = px['510300'].ffill()
    bond = px['511010'].ffill()

    me = [d for d in month_ends(b.dates) if d >= pd.Timestamp(START)]
    dates = px.loc[START:].index

    # 预计算每月末的持仓清单
    plan = {}
    for t in me:
        liq = b.amt_ma.loc[t]
        ok = (liq > MIN_AMT).reindex(pool).fillna(False)
        cs = pool[ok.values]
        if len(cs) < 15:
            continue
        d = pd.DataFrame({'c': cs, 'i': [b.idx.get(x, '') for x in cs],
                          'a': liq[cs].values})
        d = d.sort_values('a', ascending=False).drop_duplicates('i')
        cs = pd.Index(d.c.values)
        bs = beta.loc[t, cs].dropna()
        if len(bs) < 12:
            continue
        on = bool(mnav.loc[t] > mma200.loc[t]) if pd.notna(mma200.loc[t]) else False
        plan[t] = dict(beta=bs, on=on, all=bs.index)

    # 组合构造器：每天按目标权重
    def build(fn, cash_code=None):
        w = pd.Series(0.0, index=px.columns)
        nav = []
        cur = None
        for d in dates:
            if d in plan:
                cur = fn(plan[d], d)
                cur = cur[cur > 0]
            if cur is None or len(cur) == 0:
                nav.append(nav[-1] if nav else 1.0)
                continue
            r = rt.loc[d, cur.index].fillna(0.0)
            pnl = float((cur * r).sum())
            if nav:
                nav.append(nav[-1] * (1 + pnl))
            else:
                nav.append(1 + pnl)
            # 权重漂移
            tot = 1 + pnl
            cur = cur * (1 + r) / tot if tot > 0 else cur
        return pd.Series(nav, index=dates)

    def ew(d, codes):
        return pd.Series(1.0 / len(codes), index=codes)

    def top_beta(d, n):
        bs = d['beta']
        return ew(d, bs.nlargest(n).index)

    def bot_beta(d, n):
        bs = d['beta']
        return ew(d, bs.nsmallest(n).index)

    res = {}

    # 1 一直等权全池
    res['①一直等权（全池）'] = build(lambda d, t: ew(d, d['all']))

    # 2 一直高 β top10
    res['②一直高β top10'] = build(lambda d, t: top_beta(d, 10))

    # 3 趋势确认 + 高β（空仓）
    def s3(d, t):
        return top_beta(d, 10) if d['on'] else pd.Series(dtype=float)
    res['③趋势上→高β10，下→空仓'] = build(s3)

    # 4 趋势确认 + 高β（切债）
    def s4(d, t):
        if d['on']:
            return top_beta(d, 10)
        return pd.Series(1.0, index=['511010'])
    res['④趋势上→高β10，下→国债'] = build(s4)

    # 5 趋势确认 + 高β（切低β）
    def s5(d, t):
        return top_beta(d, 10) if d['on'] else bot_beta(d, 10)
    res['⑤趋势上→高β10，下→低β10'] = build(s5)

    # 6 宽基 + 闸门
    def s6(d, t):
        return pd.Series(1.0, index=['510300']) if d['on'] else pd.Series(dtype=float)
    res['⑥宽基510300+闸门'] = build(s6)

    # 7 一直宽基
    res['⑦一直持有510300'] = build(lambda d, t: pd.Series(1.0, index=['510300']))

    # 8 趋势确认 + 等权
    def s8(d, t):
        return ew(d, d['all']) if d['on'] else pd.Series(dtype=float)
    res['⑧趋势上→等权全池，下→空仓'] = build(s8)

    print('=' * 96)
    print(f'2020-01 ~ {dates[-1].date()}（{(dates[-1]-dates[0]).days/365:.1f} 年）')
    print('=' * 96)
    print(f'{"方案":<28}{"年化":>8}{"回撤":>9}{"夏普":>7}{"Calmar":>8}'
          f'{"上行捕获":>9}{"下行捕获":>9}{"捕获比":>8}')
    rows = []
    for k, nav in res.items():
        q = perf(nav)
        u, d, ratio = capture(nav, mnav)
        rows.append(dict(plan=k, ann=q['ann'], dd=q['dd'], sharpe=q['sharpe'],
                         calmar=q['calmar'], up=u, dn=d, cr=ratio))
        print(f'{k:<28}{q["ann"]:>8.2%}{q["dd"]:>9.2%}{q["sharpe"]:>7.2f}'
              f'{q["calmar"]:>8.3f}{u:>9.2f}{d:>9.2f}{ratio:>8.2f}')
    pd.DataFrame(rows).to_csv('out_tl/p7b_plans.csv', index=False)

    # 分年度
    print('\n' + '=' * 96)
    print('分年度收益')
    print('=' * 96)
    yrs = sorted({d.year for d in dates})
    print(f'{"方案":<28}' + ''.join(f'{y:>9}' for y in yrs))
    for k, nav in res.items():
        y = nav.resample('YE').last().pct_change()
        y.iloc[0] = nav.resample('YE').last().iloc[0] - 1
        print(f'{k:<28}' + ''.join(f'{y.get(pd.Timestamp(f"{yy}-12-31"), np.nan):>9.1%}'
                                   for yy in yrs))
    # 宽基
    y = hs300.resample('YE').last().pct_change()
    print(f'{"510300":<28}' + ''.join(f'{y.get(pd.Timestamp(f"{yy}-12-31"), np.nan):>9.1%}'
                                      for yy in yrs))

    # 趋势状态统计
    print('\n' + '=' * 96)
    print('趋势状态统计')
    print('=' * 96)
    on_days = (mnav.loc[START:] > mma200.loc[START:]).sum()
    tot = len(mnav.loc[START:])
    print(f'  宽基在 MA200 上方的交易日占比 {on_days/tot:.0%}')


if __name__ == '__main__':
    main()
