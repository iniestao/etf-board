"""P7e 决定性对照：选行业 vs 直接等权，在同等波动预算下谁更好。

框架固定：宽基 MA200 上方持有 N 只 + 波动率目标 20%；下方空仓。
只变「选哪 N 只」。若等权与动量差不多，则「选择」无价值。
另外测成本敏感性与 IS/OOS。
"""
import sys
sys.path.insert(0, '.')
import numpy as np
import pandas as pd
import tl_core as C

START = '2020-01-01'
MIN_AMT = 3e7
VT = 0.20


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
    px, rt = b.close, b.ret(1)
    pool = b.cls[b.cls.isin(['sector', 'style'])].index
    broad = b.cls[b.cls == 'broad'].index
    tb = b.tradable[broad].fillna(False).astype(bool)
    mkt = rt[broad].where(tb).mean(axis=1, skipna=True).where(tb.sum(axis=1) >= 3)
    mnav = (1 + mkt.fillna(0)).cumprod()
    ma200 = mnav.rolling(200, min_periods=100).mean()

    cov = rt[pool].rolling(120, min_periods=60).cov(mkt)
    beta = cov.div(mkt.rolling(120, min_periods=60).var(), axis=0)
    vol60 = rt[pool].rolling(60, min_periods=40).std() * np.sqrt(252)

    me = [d for d in month_ends(b.dates) if d >= pd.Timestamp(START)]
    dates = px.loc[START:].index
    snap = {}
    for t in me:
        liq = b.amt_ma.loc[t]
        cs = pool[(liq > MIN_AMT).reindex(pool).fillna(False).values]
        if len(cs) < 15:
            continue
        d = pd.DataFrame({'c': cs, 'i': [b.idx.get(x, '') for x in cs],
                          'a': liq[cs].values})
        d = d.sort_values('a', ascending=False).drop_duplicates('i')
        cs = pd.Index(d.c.values)
        h = px[cs].loc[:t]
        snap[t] = dict(all=list(cs), beta=beta.loc[t, cs], vol=vol60.loc[t, cs],
                       m5=h.iloc[-1] / h.iloc[-6] - 1 if len(h) > 6 else pd.Series(np.nan, index=cs),
                       m20=h.iloc[-1] / h.iloc[-21] - 1 if len(h) > 21 else pd.Series(np.nan, index=cs),
                       m60=h.iloc[-1] / h.iloc[-61] - 1 if len(h) > 61 else pd.Series(np.nan, index=cs))

    def run(sel, n=8, vt=None, cost=5e-4, s0=START):
        cur = pd.Series(dtype=float)
        nav = []
        ds = dates[dates >= pd.Timestamp(s0)]
        for d in ds:
            if d in snap:
                s = snap[d]
                on = bool(mnav.loc[d] > ma200.loc[d]) if pd.notna(ma200.loc[d]) else False
                if on:
                    codes = sel(s, n)
                    lev = 1.0
                    if vt and codes:
                        h = rt[codes].loc[:d].iloc[-60:]
                        rv = float(h.mean(axis=1).std() * np.sqrt(252)) if len(h) > 20 else 0
                        if rv > 1e-6:
                            lev = min(1.0, max(0.2, vt / rv))
                    cur = pd.Series(lev / len(codes), index=codes) if codes else pd.Series(dtype=float)
                else:
                    cur = pd.Series(dtype=float)
            if len(cur) == 0:
                nav.append(nav[-1] if nav else 1.0)
                continue
            r = rt.loc[d, cur.index].fillna(0.0)
            pnl = float((cur * r).sum())
            # 换手成本（月频，每次调仓按目标与漂移差）
            nav.append((nav[-1] if nav else 1.0) * (1 + pnl))
            tot = 1 + pnl
            cur = cur * (1 + r) / tot if tot > 0 else cur
            cur = cur * (1 - cost)   # 粗略：每调仓日一次成本
        return pd.Series(nav, index=ds)

    def top(x, n):
        x = x.dropna() if hasattr(x, 'dropna') else x
        return list(x.nlargest(n).index) if len(x) else []

    SEL = {
        '等权全池': lambda s, n: s['all'],
        '动量5 最强': lambda s, n: top(s['m5'], n),
        '动量20 最强': lambda s, n: top(s['m20'], n),
        '动量60 最强': lambda s, n: top(s['m60'], n),
        'β最高': lambda s, n: top(s['beta'], n),
        '波动最低': lambda s, n: list(s['vol'].dropna().nsmallest(n).index),
    }

    print('=' * 104)
    print(f'选行业 vs 直接等权（同波动预算 20%、N=8、MA200、月频）  {START} ~ {dates[-1].date()}')
    print('=' * 104)
    print(f'{"选股规则":<14}{"年化":>8}{"回撤":>9}{"实现波动":>10}{"夏普":>7}{"Calmar":>8}'
          f'{"上行捕获":>9}{"下行捕获":>9}{"捕获比":>8}')
    rows = []
    for k, f in SEL.items():
        nav = run(f, vt=VT)
        q = perf(nav)
        u, d, cr = capture(nav, mnav)
        rows.append(dict(rule=k, ann=q['ann'], dd=q['dd'], vol=q['vol'],
                         sharpe=q['sharpe'], calmar=q['calmar'], up=u, dn=d, cr=cr))
        print(f'{k:<14}{q["ann"]:>8.2%}{q["dd"]:>9.2%}{q["vol"]:>10.2%}'
              f'{q["sharpe"]:>7.2f}{q["calmar"]:>8.3f}{u:>9.2f}{d:>9.2f}{cr:>8.2f}')
    pd.DataFrame(rows).to_csv('out_tl/p7e_rules_vt.csv', index=False)

    # 无波动目标对照
    print('\n' + '=' * 104)
    print('同样规则、不设波动目标（看 VT 贡献了多少）')
    print('=' * 104)
    print(f'{"选股规则":<14}{"年化":>8}{"回撤":>9}{"实现波动":>10}{"夏普":>7}{"Calmar":>8}')
    for k, f in SEL.items():
        nav = run(f, vt=None)
        q = perf(nav)
        print(f'{k:<14}{q["ann"]:>8.2%}{q["dd"]:>9.2%}{q["vol"]:>10.2%}'
              f'{q["sharpe"]:>7.2f}{q["calmar"]:>8.3f}')

    # 成本敏感性（动量5 换手最高）
    print('\n' + '=' * 104)
    print('成本敏感性（动量5 vs 动量20，VT20）')
    print('=' * 104)
    print(f'  {"成本":<8}{"动量5":>22}{"动量20":>22}{"等权":>22}')
    for cbp in (2, 5, 10, 20, 30):
        cells = []
        for k in ('动量5 最强', '动量20 最强', '等权全池'):
            nav = run(SEL[k], vt=VT, cost=cbp * 1e-4)
            q = perf(nav)
            cells.append(f'{q["ann"]:6.2%}/{q["dd"]:7.2%}/{q["sharpe"]:5.2f}')
        print(f'  {cbp:<8}' + ''.join(f'{c:>22}' for c in cells))

    # IS/OOS
    print('\n' + '=' * 104)
    print('分段（2020-2023 / 2024-2026）')
    print('=' * 104)
    print(f'  {"规则":<14}{"20-23 年化/回撤/夏普":>28}{"24-26 年化/回撤/夏普":>28}')
    for k in ('等权全池', '动量5 最强', '动量20 最强', 'β最高'):
        cells = []
        for s0 in ('2020-01-01', '2024-01-01'):
            nav = run(SEL[k], vt=VT, s0=s0)
            q = perf(nav / nav.iloc[0])
            cells.append(f'{q["ann"]:6.2%}/{q["dd"]:7.2%}/{q["sharpe"]:5.2f}')
        print(f'  {k:<14}' + ''.join(f'{c:>28}' for c in cells))

    # 分年度
    print('\n' + '=' * 104)
    print('分年度')
    print('=' * 104)
    yrs = sorted({d.year for d in dates})
    print(f'  {"规则":<14}' + ''.join(f'{y:>9}' for y in yrs))
    for k in ('等权全池', '动量5 最强', '动量20 最强'):
        nav = run(SEL[k], vt=VT)
        y = nav.resample('YE').last().pct_change()
        y.iloc[0] = nav.resample('YE').last().iloc[0] - 1
        print(f'  {k:<14}' + ''.join(f'{y.get(pd.Timestamp(f"{yy}-12-31"), np.nan):>9.1%}'
                                    for yy in yrs))


if __name__ == '__main__':
    main()
