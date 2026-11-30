"""P7g 安慰剂：随机选 8 只，配同样的趋势过滤 + 波动目标。

若动量策略落在随机分布的 60 分位，说明「选择」无用；
若在 95 分位以上，说明动量真有信息。
"""
import sys
sys.path.insert(0, '.')
import numpy as np
import pandas as pd
import tl_core as C

START = '2020-01-01'
MIN_AMT = 3e7
OUT = 'out_tl/'


def month_ends(dates):
    s = pd.Series(dates, index=dates)
    return list(s.groupby([dates.year, dates.month]).last().values)


def perf_from_daily(r):
    nav = (1 + r).cumprod()
    ann = nav[-1] ** (252 / len(r)) - 1
    vol = r.std() * np.sqrt(252)
    dd = (nav / np.maximum.accumulate(nav) - 1).min()
    return ann, dd, vol, ann / abs(dd) if dd < 0 else np.nan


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
    mnav_s = mnav.loc[START:]
    ma_s = ma200.loc[START:]
    on = (mnav_s > ma_s).to_numpy()

    me = [d for d in month_ends(b.dates) if d >= pd.Timestamp(START)]
    # 每月末的候选池（列索引）与动量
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
        m20 = (h.iloc[-1] / h.iloc[-21] - 1)
        plan[t] = dict(cand=np.array([ci[c] for c in codes]),
                       mom=m20.to_numpy(),
                       codes=codes)
    print(f'调仓点 {len(plan)} 个，候选池 {len(plan[me[0]]["cand"])}~'
          f'{len(plan[me[-1]]["cand"])} 只')

    reb = np.array([d in plan for d in dates])
    print(f'回测 {len(dates)} 天，其中调仓日 {reb.sum()} 个')

    def backtest(pick_fn, vt=0.20, cost=5e-4, n=8):
        """pick_fn(plan_entry, rng) -> 列索引数组"""
        w = np.zeros(len(cols))
        out = np.empty(len(dates))
        for i in range(len(dates)):
            c = 0.0
            if reb[i] and on[i]:
                d = dates[i]
                p = plan[d]
                idx = pick_fn(p, i)
                lev = 1.0
                if vt:
                    # 近 60 日等权组合波动
                    lo = max(0, i - 60)
                    if i - lo > 20 and len(idx):
                        rr = R[lo:i][:, idx].mean(axis=1)
                        rv = rr.std() * np.sqrt(252)
                        if rv > 1e-6:
                            lev = min(1.0, max(0.2, vt / rv))
                tgt = np.zeros(len(cols))
                if len(idx):
                    tgt[idx] = lev / len(idx)
                c = np.abs(tgt - w).sum() * cost
                w = tgt
            elif reb[i]:
                # 趋势下：空仓（现金收益按 1.5%/年）
                tgt = np.zeros(len(cols))
                c = np.abs(tgt - w).sum() * cost
                w = tgt
            pnl = float((w * R[i]).sum()) + (1 - w.sum()) * (1.015 ** (1/252) - 1)
            out[i] = pnl - c
            tot = 1 + pnl
            if tot > 0:
                w = w * (1 + R[i]) / tot
        return out

    # 真实动量
    def mom_pick(p, i):
        m = p['mom']
        ok = ~np.isnan(m)
        idx = p['cand'][ok]
        v = m[ok]
        if len(idx) < 8:
            return idx
        return idx[np.argsort(-v)[:8]]

    r_mom = backtest(mom_pick)
    ann_m, dd_m, vol_m, cal_m = perf_from_daily(r_mom)
    print(f'\n动量20 真实：{ann_m:6.2%} / {dd_m:7.2%} / 夏普 {ann_m/vol_m:.2f} / Calmar {cal_m:.3f}')

    # 等权全池
    def eq_pick(p, i):
        return p['cand']
    r_eq = backtest(eq_pick)
    a, d, v, c = perf_from_daily(r_eq)
    print(f'等权全池  ：{a:6.2%} / {d:7.2%} / 夏普 {a/v:.2f} / Calmar {c:.3f}')

    # 随机 8 只
    print('\n随机选 8 只 × 200 次（同样趋势过滤 + VT20）...')
    rng = np.random.default_rng(20261130)
    res = []
    for k in range(200):
        def rnd_pick(p, i):
            idx = p['cand']
            if len(idx) <= 8:
                return idx
            return rng.choice(idx, 8, replace=False)
        r = backtest(rnd_pick)
        a, d, v, c = perf_from_daily(r)
        res.append(dict(ann=a, dd=d, vol=v, calmar=c))
    S = pd.DataFrame(res)
    S.to_csv(OUT + 'p7g_placebo.csv', index=False)

    print(f'  年化   中位 {S.ann.median():6.2%}  5% {S.ann.quantile(.05):6.2%}  '
          f'95% {S.ann.quantile(.95):6.2%}  最大 {S.ann.max():6.2%}')
    print(f'  回撤   中位 {S.dd.median():7.2%}  最深 {S.dd.min():7.2%}')
    print(f'  Calmar 中位 {S.calmar.median():.3f}  95% {S.calmar.quantile(.95):.3f}  '
          f'最大 {S.calmar.max():.3f}')
    print(f'\n  真实动量 年化 {ann_m:.2%} 落在随机分布第 {(S.ann < ann_m).mean()*100:.0f} 分位')
    print(f'  真实动量 Calmar {cal_m:.3f} 落在第 {(S.calmar < cal_m).mean()*100:.0f} 分位')
    print(f'  随机里跑赢真实动量的比例: 年化 {(S.ann >= ann_m).mean():.1%}，'
          f'Calmar {(S.calmar >= cal_m).mean():.1%}')

    # 波动目标档位
    print('\n' + '=' * 80)
    print('波动目标档位（动量20 + 熊市切债近似：下市时持债）')
    print('=' * 80)
    print(f'  {"目标":<8}{"年化":>8}{"回撤":>9}{"实现波动":>10}{"夏普":>7}{"Calmar":>8}')
    for vt in (0.08, 0.10, 0.12, 0.15, 0.20, 0.25, None):
        r = backtest(mom_pick, vt=vt)
        a, d, v, c = perf_from_daily(r)
        print(f'  {("不设" if vt is None else f"{vt:.0%}"):<8}{a:>8.2%}{d:>9.2%}'
              f'{v:>10.2%}{a/v:>7.2f}{c:>8.3f}')


if __name__ == '__main__':
    main()
