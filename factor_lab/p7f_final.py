"""P7f 最终版：修成本模型 + 波动目标三档 + 当前持仓。

成本改为「调仓日按真实换手扣净值」，不再缩放权重。
"""
import sys
sys.path.insert(0, '.')
import json
import numpy as np
import pandas as pd
import tl_core as C

START = '2020-01-01'
MIN_AMT = 3e7
OUT = 'out_tl/'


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
    return (float(rr[up].mean() / mm[up].mean()), float(rr[dn].mean() / mm[dn].mean()))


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
        codes = pd.Index(d.c.values)
        h = px[codes].loc[:t]
        snap[t] = dict(
            all=list(codes), beta=beta.loc[t, codes],
            m20=h.iloc[-1] / h.iloc[-21] - 1 if len(h) > 21 else pd.Series(np.nan, index=codes),
            m60=h.iloc[-1] / h.iloc[-61] - 1 if len(h) > 61 else pd.Series(np.nan, index=codes),
        )

    def run(sel, n=8, vt=None, cost=5e-4, s0=START, bear='cash'):
        """正确成本：调仓日按 |目标权重 − 漂移后权重| 之和扣。"""
        cur = pd.Series(dtype=float)
        nav, turn_log, lev_log = [], [], []
        base = 1.0
        ds = dates[dates >= pd.Timestamp(s0)]
        for d in ds:
            c = 0.0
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
                    tgt = pd.Series(lev / len(codes), index=codes) if codes else pd.Series(dtype=float)
                    lev_log.append((d, lev))
                else:
                    tgt = pd.Series(1.0, index=['511010']) if bear == 'bond' else pd.Series(dtype=float)
                    lev_log.append((d, 1.0 if bear == 'bond' else 0.0))
                allc = tgt.index.union(cur.index) if len(cur) else tgt.index
                turn = float((tgt.reindex(allc).fillna(0) - cur.reindex(allc).fillna(0)).abs().sum())
                c = turn * cost
                turn_log.append((d, turn))
                cur = tgt
            if len(cur) == 0:
                nav.append(nav[-1] if nav else base)
                continue
            r = rt.loc[d, cur.index].fillna(0.0)
            pnl = float((cur * r).sum())
            nav.append((nav[-1] if nav else base) * (1 + pnl - c))
            tot = 1 + pnl
            cur = cur * (1 + r) / tot if tot > 0 else cur
        return pd.Series(nav, index=ds), turn_log, lev_log

    def top(x, n):
        x = x.dropna()
        return list(x.nlargest(n).index) if len(x) else []

    SEL = {
        '等权全池': lambda s, n: s['all'],
        '动量20 最强': lambda s, n: top(s['m20'], n),
        '动量60 最强': lambda s, n: top(s['m60'], n),
        'β最高': lambda s, n: top(s['beta'], n),
    }

    # ---------- 主表 ----------
    print('=' * 106)
    print(f'主表：选股规则 × 波动目标（N=8, MA200, 月频, 5bp）  {START} ~ {dates[-1].date()}')
    print('=' * 106)
    print(f'{"规则":<12}{"目标波动":>9}{"年化":>8}{"回撤":>9}{"实现波动":>10}{"夏普":>7}'
          f'{"Calmar":>8}{"平均杠杆":>9}{"年换手":>8}')
    rows = []
    for k, f in SEL.items():
        for vt in (None, 0.15, 0.20, 0.25):
            nav, tl, ll = run(f, vt=vt)
            q = perf(nav)
            lev = np.mean([x[1] for x in ll]) if ll else 1
            # 年换手
            tt = pd.DataFrame(tl, columns=['d', 't']).set_index('d').t
            yr = tt.groupby(tt.index.year).sum().mean()
            rows.append(dict(rule=k, vt=vt, ann=q['ann'], dd=q['dd'], vol=q['vol'],
                             sharpe=q['sharpe'], calmar=q['calmar'], lev=lev, turn=yr))
            print(f'{k:<12}{("不设" if vt is None else f"{vt:.0%}"):>9}{q["ann"]:>8.2%}'
                  f'{q["dd"]:>9.2%}{q["vol"]:>10.2%}{q["sharpe"]:>7.2f}'
                  f'{q["calmar"]:>8.3f}{lev:>9.0%}{yr:>8.1f}')
    D = pd.DataFrame(rows)
    D.to_csv(OUT + 'p7f_main.csv', index=False)

    # ---------- 熊市动作 ----------
    print('\n' + '=' * 106)
    print('熊市动作对比（动量20, VT20）')
    print('=' * 106)
    for bear, nm in (('cash', '空仓'), ('bond', '切国债')):
        nav, tl, ll = run(SEL['动量20 最强'], vt=0.20, bear=bear)
        q = perf(nav)
        print(f'  {nm:<8}{q["ann"]:>8.2%} / {q["dd"]:>8.2%} / 夏普 {q["sharpe"]:.2f} / '
              f'Calmar {q["calmar"]:.3f}')

    # ---------- 与前面方案横向对比 ----------
    print('\n' + '=' * 106)
    print('与前几轮方案的横向对比（不同样本期，仅作量级参考）')
    print('=' * 106)
    nav, _, _ = run(SEL['动量20 最强'], vt=0.20)
    q = perf(nav)
    u, d = capture(nav, mnav)
    print(f'  本轮 动量20+VT20        {q["ann"]:6.2%} / {q["dd"]:7.2%} / 夏普 {q["sharpe"]:.2f} / '
          f'Calmar {q["calmar"]:.3f}  捕获 {u:.2f}/{d:.2f}')
    print(f'  P6 六类+MA200闸门       8.32% / -8.22% / 夏普 0.99 / Calmar 1.013（样本 2016-2026）')
    print(f'  P6 五类+MA200闸门       8.94% / -9.18% / 夏普 1.09 / Calmar 0.974（样本 2016-2026）')
    hs = px['510300'].loc[START:]
    q2 = perf(hs / hs.iloc[0])
    print(f'  同一段 一直持有510300   {q2["ann"]:6.2%} / {q2["dd"]:7.2%} / 夏普 {q2["sharpe"]:.2f} / '
          f'Calmar {q2["calmar"]:.3f}')

    # ---------- 分年度 ----------
    print('\n' + '=' * 106)
    print('分年度（VT20）')
    print('=' * 106)
    yrs = sorted({x.year for x in dates})
    print(f'  {"":<14}' + ''.join(f'{y:>9}' for y in yrs))
    for k in ('等权全池', '动量20 最强', '动量60 最强'):
        nav, _, _ = run(SEL[k], vt=0.20)
        y = nav.resample('YE').last().pct_change()
        y.iloc[0] = nav.resample('YE').last().iloc[0] - 1
        print(f'  {k:<14}' + ''.join(f'{y.get(pd.Timestamp(f"{yy}-12-31"), np.nan):>9.1%}'
                                    for yy in yrs))
    y = hs.resample('YE').last().pct_change()
    y.iloc[0] = hs.resample('YE').last().iloc[0] / px['510300'].loc[:START].iloc[-1] - 1
    print(f'  {"510300":<14}' + ''.join(f'{y.get(pd.Timestamp(f"{yy}-12-31"), np.nan):>9.1%}'
                                       for yy in yrs))

    # ---------- 当前信号 ----------
    print('\n' + '=' * 106)
    print(f'当前信号（数据截至 {px.index[-1].date()}）')
    print('=' * 106)
    last = px.index[-1]
    liq = b.amt_ma.loc[last]
    cs = pool[(liq > MIN_AMT).reindex(pool).fillna(False).values]
    d = pd.DataFrame({'c': cs, 'i': [b.idx.get(x, '') for x in cs], 'a': liq[cs].values})
    d = d.sort_values('a', ascending=False).drop_duplicates('i')
    codes = pd.Index(d.c.values)
    h = px[codes].loc[:last]
    m20 = (h.iloc[-1] / h.iloc[-21] - 1).dropna()
    top8 = m20.nlargest(8)
    on = bool(mnav.loc[last] > ma200.loc[last])
    print(f'  宽基(等权) {mnav.loc[last]:.4f}  MA200 {ma200.loc[last]:.4f}  '
          f'偏离 {mnav.loc[last]/ma200.loc[last]-1:+.2%}  → {"趋势上(持有)" if on else "趋势下(空仓)"}')
    # 杠杆
    hh = rt[list(top8.index)].loc[:last].iloc[-60:]
    rv = float(hh.mean(axis=1).std() * np.sqrt(252))
    lev = min(1.0, max(0.2, 0.20 / rv)) if rv > 0 else 1.0
    print(f'  候选池 {len(codes)} 只；组合近 60 日年化波动 {rv:.1%} → 目标 20% → 杠杆 {lev:.0%}')
    print()
    print(f'  {"代码":<8}{"名称":<18}{"20日动量":>10}{"跟踪指数":<22}')
    for c, v in top8.items():
        print(f'  {c:<8}{str(b.name.get(c,""))[:16]:<18}{v:>10.1%}  {b.idx.get(c,"")[:20]}')
    print(f'\n  → 若不看波动目标，8 只各 {1/8:.1%}')
    print(f'  → 若按 VT20 且趋势上，8 只各 {lev/8:.1%}，总仓位 {lev:.0%}')

    json.dump(dict(
        date=str(last.date()), on=on,
        mkt_dev=round(float(mnav.loc[last] / ma200.loc[last] - 1) * 100, 2),
        vol=round(rv * 100, 1), lev=round(lev * 100, 1),
        picks=[dict(code=str(c), name=str(b.name.get(c, ''))[:20],
                    idx=str(b.idx.get(c, ''))[:24], mom=round(float(v) * 100, 2))
               for c, v in top8.items()],
    ), open(OUT + 'p7_signal.json', 'w'), ensure_ascii=False, indent=1)

    # ---------- 净值曲线数据 ----------
    out = {}
    for k, vt in (('动量20_VT20', 0.20), ('等权_VT20', 0.20), ('动量20_无VT', None)):
        sel = SEL['动量20 最强'] if k.startswith('动量') else SEL['等权全池']
        nav, _, _ = run(sel, vt=vt)
        nm = nav.resample('ME').last()
        out[k] = [round(float(v), 4) for v in (nm / nm.iloc[0])]
    out['d'] = [x.strftime('%Y-%m') for x in nav.resample('ME').last().index]
    hs_m = hs.resample('ME').last()
    out['HS300'] = [round(float(v), 4) for v in (hs_m / hs_m.iloc[0])]
    json.dump(out, open(OUT + 'p7_nav.json', 'w'))
    print(f"\n  净值数据 {len(out['d'])} 点")

    # ---------- 逐年柱状 ----------
    nav1, _, _ = run(SEL['动量20 最强'], vt=0.20)
    nav2, _, _ = run(SEL['等权全池'], vt=0.20)
    y1 = nav1.resample('YE').last()
    y2 = nav2.resample('YE').last()
    r1 = y1.pct_change(); r1.iloc[0] = y1.iloc[0] - 1
    r2 = y2.pct_change(); r2.iloc[0] = y2.iloc[0] - 1
    json.dump(dict(y=[str(t.year) for t in r1.index],
                   mom=[round(float(v) * 100, 2) for v in r1],
                   eq=[round(float(v) * 100, 2) for v in r2]),
              open(OUT + 'p7_year.json', 'w'))
    print('  年度数据 ok')


if __name__ == '__main__':
    main()
