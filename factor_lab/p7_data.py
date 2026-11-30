"""导出 P7 报告所需的图表数据（用 p7g 的正确口径：无前视）。"""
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


def main():
    b = C.load_book('2019-01-01')
    px, rt = b.close, b.ret(1)
    pool = b.cls[b.cls.isin(['sector', 'style'])].index
    broad = b.cls[b.cls == 'broad'].index
    tb = b.tradable[broad].fillna(False).astype(bool)
    mkt = rt[broad].where(tb).mean(axis=1, skipna=True).where(tb.sum(axis=1) >= 3)
    mnav = (1 + mkt.fillna(0)).cumprod()
    ma200 = mnav.rolling(200, min_periods=100).mean()

    dates = px.loc[START:].index
    cols = list(px.columns)
    ci = {c: i for i, c in enumerate(cols)}
    R = px.pct_change(fill_method=None).fillna(0.0).loc[START:].to_numpy()
    on = (mnav.loc[START:] > ma200.loc[START:]).to_numpy()

    me = [d for d in month_ends(b.dates) if d >= pd.Timestamp(START)]
    plan = {}
    for t in me:
        liq = b.amt_ma.loc[t]
        cs = pool[(liq > MIN_AMT).reindex(pool).fillna(False).values]
        if len(cs) < 15:
            continue
        d = pd.DataFrame({'c': cs, 'i': [b.idx.get(x, '') for x in cs], 'a': liq[cs].values})
        d = d.sort_values('a', ascending=False).drop_duplicates('i')
        codes = list(d.c.values)
        h = px[codes].loc[:t]
        if len(h) < 22:
            continue
        plan[t] = dict(cand=np.array([ci[c] for c in codes]),
                       mom=(h.iloc[-1] / h.iloc[-21] - 1).to_numpy(),
                       codes=codes)
    reb = np.array([d in plan for d in dates])

    def backtest(pick, vt=0.20, cost=5e-4):
        w = np.zeros(len(cols))
        out = np.empty(len(dates))
        for i in range(len(dates)):
            c = 0.0
            if reb[i]:
                if on[i]:
                    p = plan[dates[i]]
                    idx = pick(p)
                    lev = 1.0
                    if vt:
                        lo = max(0, i - 60)
                        if i - lo > 20 and len(idx):
                            rv = R[lo:i][:, idx].mean(axis=1).std() * np.sqrt(252)
                            if rv > 1e-6:
                                lev = min(1.0, max(0.2, vt / rv))
                    tgt = np.zeros(len(cols))
                    if len(idx):
                        tgt[idx] = lev / len(idx)
                else:
                    tgt = np.zeros(len(cols))
                c = np.abs(tgt - w).sum() * cost
                w = tgt
            pnl = float((w * R[i]).sum()) + (1 - w.sum()) * (1.015 ** (1 / 252) - 1)
            out[i] = pnl - c
            tot = 1 + pnl
            if tot > 0:
                w = w * (1 + R[i]) / tot
        return pd.Series((1 + out).cumprod(), index=dates)

    def mom_pick(p):
        m = p['mom']
        ok = ~np.isnan(m)
        idx, v = p['cand'][ok], m[ok]
        return idx[np.argsort(-v)[:8]] if len(idx) > 8 else idx

    def eq_pick(p):
        return p['cand']

    curves = {}
    for vt, nm in ((0.10, 'VT10'), (0.15, 'VT15'), (0.20, 'VT20'), (None, 'NoVT')):
        curves[nm] = backtest(mom_pick, vt=vt)
    curves['EQ20'] = backtest(eq_pick, vt=0.20)
    hs = px['510300'].loc[START:]
    curves['HS300'] = hs / hs.iloc[0]

    # 月度净值
    d = {}
    for k, s in curves.items():
        m = s.resample('ME').last()
        d[k] = [round(float(v), 4) for v in (m / m.iloc[0])]
    d['d'] = [x.strftime('%Y-%m') for x in curves['VT20'].resample('ME').last().index]
    json.dump(d, open(OUT + 'p7_c_nav.json', 'w'))
    print('nav', len(d['d']), '点')

    # 年度
    yrs = {}
    for k in ('VT10', 'VT15', 'VT20', 'EQ20', 'HS300'):
        s = curves[k]
        y = s.resample('YE').last()
        r = y.pct_change()
        r.iloc[0] = y.iloc[0] - 1
        yrs[k] = [round(float(v) * 100, 2) for v in r]
    yrs['y'] = [str(t.year) for t in curves['VT20'].resample('YE').last().index]
    json.dump(yrs, open(OUT + 'p7_c_year.json', 'w'))

    # 波动目标曲线
    vt_rows = []
    for vt in (0.08, 0.10, 0.12, 0.15, 0.20, 0.25, None):
        s = backtest(mom_pick, vt=vt)
        r = s.pct_change().fillna(0)
        ann = s.iloc[-1] ** (252 / len(s)) - 1
        dd = (s / s.cummax() - 1).min()
        vt_rows.append(dict(vt=0 if vt is None else vt * 100,
                            ann=round(float(ann) * 100, 2),
                            dd=round(float(dd) * 100, 2),
                            vol=round(float(r.std() * np.sqrt(252)) * 100, 1),
                            calmar=round(float(ann / abs(dd)), 3)))
    json.dump(vt_rows, open(OUT + 'p7_c_vt.json', 'w'))
    print('vt rows', len(vt_rows))

    # 安慰剂直方
    P = pd.read_csv(OUT + 'p7g_placebo.csv')
    h, e = np.histogram(P.ann * 100, bins=np.arange(0, 17, 1))
    real = [r for r in vt_rows if abs(r['vt']-20)<0.1][0]['ann']
    json.dump(dict(bins=[float(round(x, 0)) for x in e[:-1]], cnt=[int(v) for v in h],
                   real=real, med=round(float(P.ann.median() * 100), 1),
                   p95=round(float(P.ann.quantile(.95) * 100), 1)),
              open(OUT + 'p7_c_placebo.json', 'w'))
    print('placebo hist ok, real', real)

    # 统计
    for k in ('VT10', 'VT15', 'VT20', 'EQ20'):
        s = curves[k]
        r = s.pct_change().fillna(0)
        ann = s.iloc[-1] ** (252 / len(s)) - 1
        dd = (s / s.cummax() - 1).min()
        print(f'{k:<6} {ann:7.2%} / {dd:7.2%} / 夏普 {(ann-C.CASH_YIELD)/(r.std()*np.sqrt(252)):5.2f}')


if __name__ == '__main__':
    main()
