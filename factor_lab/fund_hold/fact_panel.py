# -*- coding: utf-8 -*-
"""第 22 轮 · FACT 频率检验 —— 面板构建

产物（probe_out3/）:
  simq.csv          季度 SIM_anc 权重（30 只基金 × 2019Q3–2026Q3 × 31 行业，单位：占净值 %）
  beta_week.csv.gz  周度约束 QP β（30 只基金 × 每周最后一个交易日 × 31 行业，单位：占净值小数）

口径衔接（与 eval_methods.py 完全一致）:
  SIM_anc(q) = 十大(q) + max(股票仓位 anchor(q) − 十大合计, 0) × 上期全持仓(半年报/年报)行业结构
  β(t)       = EWLS(120日窗 / 30日半衰) + β≥0 + 合同仓位区间（EWLS-QP，中金参数）
               回归元 = 专属行业因子（最近披露的持仓合成，未覆盖行业退回申万一级指数）
"""
import time
from pathlib import Path

import numpy as np
import pandas as pd

import eval_methods as EM

HERE = Path(__file__).resolve().parent
LAB = HERE.parent
OUT = HERE / 'probe_out2'
OUT3 = HERE / 'probe_out3'
OUT3.mkdir(exist_ok=True)


def q_of_date(d):
    """'2024-06-30' → '2024Q2'"""
    return f'{d[:4]}Q{(int(d[5:7]) - 1) // 3 + 1}'


def contract(t):
    if t == '股票型':
        return 0.80, 0.95
    if t == '混合型-偏股':
        return 0.60, 0.95
    if t == '混合型-平衡':
        return 0.30, 0.80
    return 0.0, 0.95


def main():
    t0 = time.time()
    ret = EM.load_returns()
    meta = pd.read_csv(LAB / 'stock_meta.csv', dtype={'code': str})
    meta['code'] = meta.code.str.zfill(6)
    meta = meta.dropna(subset=['industry']).drop_duplicates('code')
    ind = EM.build_industry(ret, meta)
    ind_np = ind.to_numpy(np.float32)
    ind_cols = list(ind.columns)
    dates = ind.index.to_list()
    date2i = {d: i for i, d in enumerate(dates)}
    code2i = {c: i for i, c in enumerate(ret.columns)}
    R = ret.to_numpy(np.float32)
    col2j = {h: j for j, h in enumerate(ind_cols)}
    print('行业', len(ind_cols), '| 日期', dates[0], dates[-1], f'{time.time()-t0:.0f}s')

    H = pd.read_csv(OUT / 'holdings.csv', dtype={'fund': str, 'code': str})
    H['code'] = H.code.str.zfill(6)
    H = H.drop_duplicates(['fund', 'quarter', 'code'])
    H['industry'] = H.code.map(meta.set_index('code').industry.to_dict())
    Hn = H.groupby(['fund', 'quarter']).size().rename('n').reset_index()
    H = H.merge(Hn, on=['fund', 'quarter'])

    HZ = pd.read_csv(OUT / 'hypz.csv', dtype={'fund': str})
    hz = HZ.groupby(['fund', 'date']).pct.sum().reset_index()
    hz['q'] = hz.date.map(q_of_date)
    anchor = hz.set_index(['fund', 'q']).pct

    # ------------------------------------------------------------------
    # (1) 季度 SIM_anc 面板：SIM(q) 用 q 当期的季报十大 + 当期 HYPZ + 最近一期全持仓结构
    #     （季报在次月末才披露，信号时点放到披露日；这里是「季度快照」）
    # ------------------------------------------------------------------
    full_q = set(H[H.n >= 30].quarter.unique())
    recs = []
    for f in sorted(H.fund.unique()):
        sub = H[H.fund == f]
        qs = sorted(sub.quarter.unique(), key=EM.q_disc)
        w_full = {}
        for q in qs:
            if q in full_q:
                g = sub[sub.quarter == q].groupby('industry').pct.sum()
                w_full[q] = g.reindex(ind_cols).fillna(0.0).to_numpy() / 100.0
        for q in qs:
            d = sub[sub.quarter == q].sort_values('pct', ascending=False).head(10)
            gg = d.groupby('industry').pct.sum() / 100.0
            w10 = gg.reindex(ind_cols).fillna(0.0).to_numpy()
            w10_all = float(gg.sum())
            prev = [x for x in qs if x < q and x in w_full]
            if not prev:
                continue
            pq = max(prev)
            pn = w_full[pq]
            a = float(anchor.get((f, q), np.nan))
            if not np.isfinite(a):
                continue
            sim = w10 + max(a / 100.0 - w10_all, 0.0) * pn
            recs.append(pd.Series(sim, index=ind_cols).rename((f, q)))
    simq = pd.DataFrame(recs)
    simq.index.names = ['fund', 'quarter']
    simq.insert(0, 'sum', simq.sum(axis=1))
    simq.to_csv(OUT3 / 'simq.csv')
    print('simq', simq.shape, ' quarters', simq.index.get_level_values(1).min(), '→',
          simq.index.get_level_values(1).max(), f'{time.time()-t0:.0f}s')
    print('每季基金数', simq.groupby(level=1).size().to_dict())

    # 校验：与 5 个半年报真值的 MAE（去年同期十大口径 → 应显著好于 1.66，因为是「当季披露」）
    truth = (H[H.quarter.isin(EM.TRUTH_Q)]
             .groupby(['fund', 'quarter', 'industry']).pct.sum().unstack(fill_value=0.0))
    err = []
    for (f, q), row in simq.iterrows():
        if q not in EM.TRUTH_Q or (f, q) not in truth.index:
            continue
        w = truth.loc[(f, q)].reindex(ind_cols).fillna(0.0).to_numpy()
        err.append(np.abs(row[ind_cols].to_numpy() * 100 - w).mean())
    print('SIM(q 用当季披露) 对 5 期真值的 MAE31 = %.2f pp (n=%d)' % (np.mean(err), len(err)))

    # ------------------------------------------------------------------
    # (2) 周度约束 QP β：每周最后一个交易日跑一次 120 日窗 EWLS-QP（专属行业因子）
    # ------------------------------------------------------------------
    nav = pd.read_csv(OUT / 'navs.csv.gz', dtype={'code': str})
    pool = pd.read_csv(OUT / 'pool.csv', dtype={'code': str}).set_index('code')
    typ = pool.type.to_dict()
    ds = pd.to_datetime(dates)
    wends = pd.Series(dates, index=ds).groupby(ds.to_period('W')).max()
    wdate = [d for d in wends if d <= '2026-09-30']
    print('周频日期', len(wdate), wdate[0], wdate[-1])

    recs = []
    for f in sorted(H.fund.unique()):
        y = nav[nav.code == f].set_index('date')['ret'].reindex(dates).to_numpy(np.float64)
        sub = H[H.fund == f]
        qs = sorted(sub.quarter.unique(), key=EM.q_disc)
        Xc = ind_np.copy()
        for i, qq in enumerate(qs):
            d0 = EM.q_disc(qq)
            d1 = EM.q_disc(qs[i + 1]) if i + 1 < len(qs) else '2099-01-01'
            m = np.asarray((ind.index >= d0) & (ind.index < d1))
            if not m.any():
                continue
            Xc[m] = EM.custom_ind_ret(sub[sub.quarter == qq], np.where(m)[0], R, code2i, ind_np, col2j)
        cL, cU = contract(typ.get(f, ''))
        nfit = 0
        for wd in wdate:
            ti = date2i.get(wd)
            if ti is None or ti < 119:
                continue
            sl = slice(ti - 119, ti + 1)
            Xw, yw = Xc[sl], y[sl]
            ok = np.isfinite(yw) & np.isfinite(Xw).all(1)
            if ok.sum() < 60:
                continue
            b = EM.ewls_qp(Xw[ok], yw[ok], 30, cL, cU)
            recs.append(pd.Series(b, index=ind_cols).rename((f, wd)))
            nfit += 1
        print(' ', f, '周度 β 完成', nfit, f'{time.time()-t0:.0f}s', end='\r')
    beta_w = pd.DataFrame(recs)
    beta_w.index.names = ['fund', 'date']
    beta_w.to_csv(OUT3 / 'beta_week.csv.gz', compression='gzip')
    print('\nbeta_week', beta_w.shape, f'{time.time()-t0:.0f}s')
    print('β 之和: mean %.2f  min %.2f  max %.2f' % (beta_w.sum(axis=1).mean(),
                                                     beta_w.sum(axis=1).min(), beta_w.sum(axis=1).max()))
    print(f'done {time.time()-t0:.0f}s')


if __name__ == '__main__':
    main()
