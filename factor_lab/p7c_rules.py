"""P7c 行业选择规则大比拼 —— 到底该选什么行业。

固定框架：宽基 > MA200 时持有 N 只，< MA200 时空仓/切债。
只变「选哪 N 只」：等权、β高/低、动量强/弱、低波/高波、相对强度、成交额。
"""
import sys
sys.path.insert(0, '.')
import numpy as np
import pandas as pd
import tl_core as C

START = '2020-01-01'
MIN_AMT = 3e7
N = 8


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

    cov = rt[pool].rolling(120, min_periods=60).cov(mkt)
    beta = cov.div(mkt.rolling(120, min_periods=60).var(), axis=0)
    vol60 = rt[pool].rolling(60, min_periods=40).std() * np.sqrt(252)

    me = [d for d in month_ends(b.dates) if d >= pd.Timestamp(START)]
    dates = px.loc[START:].index

    # 每月末候选池 + 各指标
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

        def mom(k):
            return (h.iloc[-1] / h.iloc[-min(k, len(h))] - 1) if len(h) > k else pd.Series(np.nan, index=h.columns)
        snap[t] = dict(
            all=cs,
            beta=beta.loc[t, cs],
            mom20=mom(21), mom60=mom(61), mom120=mom(121), mom250=mom(251),
            vol=vol60.loc[t, cs],
            amt=liq[cs],
        )
    ma200 = mnav.rolling(200, min_periods=100).mean()

    def run(selector, bear='cash'):
        """selector(snapshot) → 代码列表"""
        cur = pd.Series(dtype=float)
        nav = []
        for d in dates:
            if d in snap:
                s = snap[d]
                on = bool(mnav.loc[d] > ma200.loc[d]) if pd.notna(ma200.loc[d]) else False
                if on:
                    codes = selector(s)
                    cur = pd.Series(1.0 / len(codes), index=codes) if len(codes) else pd.Series(dtype=float)
                else:
                    cur = (pd.Series(1.0, index=['511010']) if bear == 'bond'
                           else pd.Series(dtype=float))
            if len(cur) == 0:
                nav.append(nav[-1] if nav else 1.0)
                continue
            r = rt.loc[d, cur.index].fillna(0.0)
            pnl = float((cur * r).sum())
            nav.append((nav[-1] if nav else 1.0) * (1 + pnl))
            tot = 1 + pnl
            cur = cur * (1 + r) / tot if tot > 0 else cur
        return pd.Series(nav, index=dates)

    def nz(x, n=N, asc=False):
        x = x.dropna()
        if len(x) < 3:
            return []
        return list(x.nsmallest(n).index if asc else x.nlargest(n).index)

    RULES = {
        '等权全池': lambda s: list(s['all']),
        'β最高 8': lambda s: nz(s['beta']),
        'β最低 8': lambda s: nz(s['beta'], asc=True),
        '动量20最强': lambda s: nz(s['mom20']),
        '动量20最弱': lambda s: nz(s['mom20'], asc=True),
        '动量60最强': lambda s: nz(s['mom60']),
        '动量60最弱': lambda s: nz(s['mom60'], asc=True),
        '动量120最强': lambda s: nz(s['mom120']),
        '动量250最强': lambda s: nz(s['mom250']),
        '波动最低 8': lambda s: nz(s['vol'], asc=True),
        '波动最高 8': lambda s: nz(s['vol']),
        '成交额最大 8': lambda s: nz(s['amt']),
    }

    print('=' * 100)
    print(f'趋势确认（宽基 MA200）下的行业选择规则对比  {START} ~ {dates[-1].date()}，选 {N} 只')
    print('=' * 100)
    print(f'{"规则":<16}{"年化":>8}{"回撤":>9}{"夏普":>7}{"Calmar":>8}'
          f'{"上行捕获":>9}{"下行捕获":>9}{"捕获比":>8}')
    rows = []
    navs = {}
    for k, f in RULES.items():
        nav = run(f)
        navs[k] = nav
        q = perf(nav)
        u, d, cr = capture(nav, mnav)
        rows.append(dict(rule=k, ann=q['ann'], dd=q['dd'], sharpe=q['sharpe'],
                         calmar=q['calmar'], up=u, dn=d, cr=cr))
        print(f'{k:<16}{q["ann"]:>8.2%}{q["dd"]:>9.2%}{q["sharpe"]:>7.2f}'
              f'{q["calmar"]:>8.3f}{u:>9.2f}{d:>9.2f}{cr:>8.2f}')
    D = pd.DataFrame(rows).sort_values('calmar', ascending=False)
    D.to_csv('out_tl/p7c_rules.csv', index=False)

    print('\n按 Calmar 排序：')
    for i, r in enumerate(D.itertuples(), 1):
        print(f'  {i}. {r.rule:<14} {r.ann:6.2%} / {r.dd:7.2%} / Calmar {r.calmar:.3f}')

    # 熊市动作对比（用最好的规则）
    print('\n' + '=' * 100)
    print('熊市动作对比（以「等权全池」为选股规则）')
    print('=' * 100)
    print(f'{"熊市动作":<16}{"年化":>8}{"回撤":>9}{"夏普":>7}{"Calmar":>8}'
          f'{"上行捕获":>9}{"下行捕获":>9}')
    for bear, nm in (('cash', '空仓'), ('bond', '切国债')):
        nav = run(lambda s: list(s['all']), bear=bear)
        q = perf(nav)
        u, d, _ = capture(nav, mnav)
        print(f'{nm:<16}{q["ann"]:>8.2%}{q["dd"]:>9.2%}{q["sharpe"]:>7.2f}'
              f'{q["calmar"]:>8.3f}{u:>9.2f}{d:>9.2f}')

    # 分年度
    print('\n' + '=' * 100)
    print('分年度（选几个关键规则）')
    print('=' * 100)
    yrs = sorted({d.year for d in dates})
    print(f'{"规则":<16}' + ''.join(f'{y:>9}' for y in yrs))
    for k in ['等权全池', 'β最高 8', '动量20最强', '动量20最弱', '波动最低 8']:
        y = navs[k].resample('YE').last().pct_change()
        y.iloc[0] = navs[k].resample('YE').last().iloc[0] - 1
        print(f'{k:<16}' + ''.join(f'{y.get(pd.Timestamp(f"{yy}-12-31"), np.nan):>9.1%}'
                                   for yy in yrs))
    hs = px['510300'].loc[START:]
    y = hs.resample('YE').last().pct_change()
    print(f'{"510300":<16}' + ''.join(f'{y.get(pd.Timestamp(f"{yy}-12-31"), np.nan):>9.1%}'
                                      for yy in yrs))


if __name__ == '__main__':
    main()
