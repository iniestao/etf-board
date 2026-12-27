# -*- coding: utf-8 -*-
"""第 22 轮 补充：把「上期全持仓」当先验，扫收缩强度 λ（λ→∞ 退化为 NAIVE）"""
import numpy as np, pandas as pd, time
from scipy.optimize import minimize
import eval_methods as EM
from pathlib import Path
import sqlite3

HERE = Path(__file__).resolve().parent
LAB = HERE.parent
OUT = HERE / 'probe_out2'


def ewls_prior(X, y, half, prior, lam, lo, hi):
    T, K = X.shape
    w = 0.5 ** (np.arange(T)[::-1] / half)
    w = w / w.sum()
    sw = np.sqrt(w)
    A = X * sw[:, None]
    b = y * sw

    def f(th):
        r = A @ th - b
        return float(r @ r + lam * ((th - prior) ** 2).sum())

    def g(th):
        return 2 * A.T @ (A @ th - b) + 2 * lam * (th - prior)

    cons = [{'type': 'ineq', 'fun': lambda th: float(th.sum() - lo), 'jac': lambda th: np.ones(K)},
            {'type': 'ineq', 'fun': lambda th: float(hi - th.sum()), 'jac': lambda th: -np.ones(K)}]
    r = minimize(f, prior.copy(), jac=g, method='SLSQP', bounds=[(0, None)] * K,
                 constraints=cons, options={'maxiter': 200, 'ftol': 1e-12})
    return np.maximum(r.x, 0)


def main():
    t0 = time.time()
    ret = EM.load_returns()
    meta = pd.read_csv(LAB / 'stock_meta.csv', dtype={'code': str})
    meta['code'] = meta.code.str.zfill(6)
    meta = meta.dropna(subset=['industry']).drop_duplicates('code')
    ind = EM.build_industry(ret, meta)
    ind_np = ind.to_numpy(np.float32)
    dates = ind.index.to_list(); date2i = {d: i for i, d in enumerate(dates)}
    ind_cols = list(ind.columns); col2j = {h: j for j, h in enumerate(ind_cols)}
    codes = list(ret.columns); code2i = {c: i for i, c in enumerate(codes)}
    R = ret.to_numpy(np.float32)

    nav = pd.read_csv(OUT / 'navs.csv.gz', dtype={'code': str})
    H = pd.read_csv(OUT / 'holdings.csv', dtype={'fund': str, 'code': str})
    H['code'] = H.code.str.zfill(6); H = H.drop_duplicates(['fund', 'quarter', 'code'])
    Hn = H.groupby(['fund', 'quarter']).size().rename('n').reset_index()
    H['industry'] = H.code.map(meta.set_index('code').industry.to_dict())
    Tr = H[H.quarter.isin(EM.TRUTH_Q)].merge(Hn, on=['fund', 'quarter'])
    Tr = Tr[Tr.n >= 30].copy(); Tr['ind'] = Tr.industry.fillna('未分类')
    truth = Tr.groupby(['fund', 'quarter', 'ind']).pct.sum().unstack(fill_value=0.0)

    HZ = pd.read_csv(OUT / 'hypz.csv', dtype={'fund': str})
    hz_sum = HZ.groupby(['fund', 'date']).pct.sum().reset_index()
    hz_sum['q'] = hz_sum.date.map(lambda d: f'{d[:4]}Q{(int(d[5:7]) - 1) // 3 + 1}')
    anchor = hz_sum.set_index(['fund', 'q']).pct
    import sys
    USE_SIM = len(sys.argv) > 1 and sys.argv[1] == 'sim'
    LAMS = [0.0, 0.01, 0.03, 0.1, 0.3, 1.0, 3.0, 10.0, 1e4]
    rec = []
    for f in sorted(Tr.fund.unique()):
        y_all = nav[nav.code == f].set_index('date')['ret'].reindex(dates).to_numpy(np.float64)
        for iq, q in enumerate(EM.TRUTH_Q):
            if iq == 0 or (f, q) not in truth.index or (f, EM.TRUTH_Q[iq - 1]) not in truth.index:
                continue
            T = EM.QDATE[q]; ti = date2i.get(T)
            if ti is None:
                continue
            w_true = truth.loc[(f, q)].reindex(ind_cols).fillna(0.0).to_numpy()
            pall = truth.loc[(f, EM.TRUTH_Q[iq - 1])]
            prior = pall.reindex(ind_cols).fillna(0.0).to_numpy() / 100.0
            pn = (pall.reindex(ind_cols).fillna(0.0) / max(pall.sum(), 1e-6)).to_numpy()
            have = [x for x in H[H.fund == f].quarter.unique() if EM.q_disc(x) <= T]
            aq = max(have) if have else None
            h10 = H[(H.fund == f) & (H.quarter == aq)] if aq else None
            w10 = np.zeros(len(ind_cols)); w10_all = 0.0
            if h10 is not None and len(h10):
                gg = h10.dropna(subset=['industry']).groupby('industry').pct.sum() / 100.0
                w10 = gg.reindex(ind_cols).fillna(0.0).to_numpy(); w10_all = float(gg.sum())
            ah = [x for x in hz_sum[hz_sum.fund == f].q if EM.q_disc(x) <= T]
            anc = float(anchor.get((f, max(ah)), 85.0)) / 100 if ah else 0.85
            w_sim = w10 + max(anc - w10_all, 0.0) * pn
            prior_use = w_sim if USE_SIM else prior
            rows_idx = np.arange(ti - 119, ti + 1)
            X = ind_np[rows_idx]; y = y_all[rows_idx]
            ok = np.isfinite(y) & np.isfinite(X).all(1)
            X, y = X[ok], y[ok]
            if len(y) < 60:
                continue
            for lam in LAMS:
                b = prior_use if lam >= 1e3 else ewls_prior(X, y, 30, prior_use, lam, 0.0, 1.0)
                m = EM.metrics(b, w_true)
                m.update(fund=f, quarter=q, lam=lam)
                rec.append(m)
    D = pd.DataFrame(rec)
    g = D.groupby('lam').agg(n=('mae31', 'size'), mae31=('mae31', 'mean'), mae_held=('mae_held', 'mean'),
                             mae_shape=('mae_shape', 'mean'), err_sum=('err_sum', 'mean'),
                             corr=('corr', 'mean'), spearman=('spearman', 'mean'), top5=('top5', 'mean'))
    print('USE_SIM', USE_SIM); print(g.round(3).to_string())
    g.to_csv(OUT / 'tune_prior.csv')
    D.to_csv(OUT / 'tune_prior_detail.csv', index=False)
    print(f'{time.time()-t0:.0f}s')


if __name__ == '__main__':
    main()
