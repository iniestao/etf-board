# -*- coding: utf-8 -*-
"""第 22 轮方法对比 —— 第 2 步：在 30 只基金 × 5 个半年报点上对比 6 种估仓方法

M0 基线        行业指数 + 时间加权 Lasso(120d/60dB, α=3e-5, 无约束)  ← probe_fund.py 现状
M1 中金参数    行业指数 + EWLS(60d/30dB) + QP(β≥0, Σβ∈anchor±8pp, 无截距)
M2 中金+A1     专属行业因子 + EWLS-QP
M3 A1+Kalman   专属行业因子 + Kalman
M4 基线+A1     专属行业因子 + TW-Lasso
M5 Kalman      行业指数 + Kalman

真值：半年报/年报「股票投资明细」全持仓按申万一级汇总（占净值%）
"""
import sqlite3, time
from pathlib import Path
import numpy as np, pandas as pd
from scipy.optimize import minimize
from sklearn.linear_model import Lasso

HERE = Path(__file__).resolve().parent
LAB = HERE.parent
OUT = HERE / 'probe_out2'
TRUTH_Q = ['2024Q2', '2024Q4', '2025Q2', '2025Q4', '2026Q2']
QDATE = {'2024Q2': '2024-06-30', '2024Q4': '2024-12-31', '2025Q2': '2025-06-30',
         '2025Q4': '2025-12-31', '2026Q2': '2026-06-30'}


def q_disc(q):
    y, k = int(q[:4]), q[-1]
    return {'1': f'{y}-04-30', '2': f'{y}-08-31', '3': f'{y}-10-31', '4': f'{y + 1}-03-31'}[k]


def load_returns(start='2017-06-01'):
    con = sqlite3.connect(LAB / 'stocks.db')
    px = pd.read_sql("select code,date,close_adj from daily where date>=?", con, params=[start])
    con.close()
    px['code'] = px.code.astype(str).str.zfill(6)
    wide = px.pivot_table(index='date', columns='code', values='close_adj', aggfunc='last').sort_index()
    ret = wide.pct_change()
    ret = ret.where(ret.abs() < 0.5).astype(np.float32)
    return ret


def build_industry(ret, meta):
    ind = sorted(meta.industry.dropna().unique())
    R = ret.to_numpy(np.float32)
    cols = list(ret.columns)
    pos = {c: i for i, c in enumerate(cols)}
    out = np.full((len(ret), len(ind)), np.nan, np.float32)
    mm = meta.set_index('code')
    for j, h in enumerate(ind):
        cc = [c for c in mm.index[mm.industry == h] if c in pos]
        if not cc:
            continue
        idx = np.array([pos[c] for c in cc])
        w = mm.loc[cc, 'nmc_wan'].to_numpy(np.float32)
        ok = np.isfinite(w) & (w > 0)
        idx, w = idx[ok], w[ok]
        if len(idx) == 0:
            continue
        w = w / w.sum()
        x = R[:, idx]
        valid = np.isfinite(x)
        num = np.where(valid, x, 0).astype(np.float32) @ w
        den = valid.astype(np.float32) @ w
        out[:, j] = np.where(den > 0.2, num / np.maximum(den, 1e-6), np.nan)
    return pd.DataFrame(out, index=ret.index, columns=ind)


def tw_lasso(X, y, half, alpha=3e-5):
    T = len(y)
    w = 0.5 ** (np.arange(T)[::-1] / half)
    sw = np.sqrt(w)
    Xs, ys = X * sw[:, None], y * sw
    mu, sd = Xs.mean(0), Xs.std(0) + 1e-12
    m = Lasso(alpha=alpha, max_iter=3000, tol=1e-4, fit_intercept=False).fit((Xs - mu) / sd, ys)
    return m.coef_ / sd


def ewls_qp(X, y, half, lo, hi):
    T, K = X.shape
    w = 0.5 ** (np.arange(T)[::-1] / half)
    sw = np.sqrt(w)
    A = X * sw[:, None]
    b = y * sw
    s = A.std(0) + 1e-12
    A = A / s
    sc = 1.0 / s

    def f(th):
        r = A @ th - b
        return float(r @ r)

    def g(th):
        return 2 * A.T @ (A @ th - b)

    cons = [{'type': 'ineq', 'fun': lambda th: float(th @ sc - lo), 'jac': lambda th: sc},
            {'type': 'ineq', 'fun': lambda th: float(hi - th @ sc), 'jac': lambda th: -sc}]
    th0 = np.full(K, 0.85 / K / np.mean(sc))
    r = minimize(f, th0, jac=g, method='SLSQP', bounds=[(0, None)] * K,
                 constraints=cons, options={'maxiter': 300, 'ftol': 1e-12})
    return np.maximum(r.x * sc, 0)


def kalman(X, y, Q=1e-5, lead=120, p0=0.05, lam_r=0.94):
    T, K = X.shape
    A = np.c_[np.ones(T), X]
    th = np.linalg.lstsq(A[:lead], y[:lead], rcond=None)[0]
    P = np.diag([1e-8] + [p0] * K)
    Qm = np.diag([1e-10] + [Q] * K)
    R = max(float(np.var(y[:lead] - A[:lead] @ th)), 1e-6)
    out = np.zeros((T, K + 1)); out[:lead] = th
    for t in range(lead, T):
        P = P + Qm
        x = A[t]
        e = y[t] - x @ th
        S = x @ P @ x + R
        Kg = P @ x / S
        th = th + Kg * e
        P = P - np.outer(Kg, x @ P)
        P = 0.5 * (P + P.T)
        R = max(lam_r * R + (1 - lam_r) * e * e, 1e-8)
        out[t] = th
    return out


def custom_ind_ret(h_sub, rows, R, code2i, ind_np, col2j):
    """用 active report 的持仓(pct 加权)替换有持仓行业的指数收益；空行业退回指数"""
    X = ind_np[rows].copy()
    if h_sub is None or len(h_sub) == 0:
        return X
    for h, g in h_sub.groupby('industry'):
        j = col2j.get(h)
        if j is None:
            continue
        cc = [(c, p) for c, p in zip(g.code, g.pct) if c in code2i]
        if len(cc) < 2:
            continue
        idx = np.array([code2i[c] for c, _ in cc])
        ww = np.array([p for _, p in cc], np.float32)
        if ww.sum() <= 0:
            continue
        ww = ww / ww.sum()
        x = R[np.ix_(rows, idx)]
        valid = np.isfinite(x)
        num = np.where(valid, x, 0).astype(np.float32) @ ww
        den = valid.astype(np.float32) @ ww
        X[:, j] = np.where(den > 0.3, num / np.maximum(den, 1e-6), X[:, j])
    return X


def metrics(beta, w):
    b = beta * 100.0; wt = w.copy()  # 真值已是百分数
    held = wt > 0.5
    sb, sw = b.sum(), wt.sum()
    shape = b / max(sb, 1e-6) * sw
    rb = pd.Series(b).rank().to_numpy(); rw = pd.Series(wt).rank().to_numpy()
    return dict(mae31=np.abs(b - wt).mean(),
                mae_held=np.abs(b - wt)[held].mean() if held.any() else np.nan,
                err_sum=sb - sw,
                mae_shape=np.abs(shape - wt).mean(),
                corr=np.corrcoef(b, wt)[0, 1] if b.std() > 0 and wt.std() > 0 else np.nan,
                spearman=np.corrcoef(rb, rw)[0, 1] if rb.std() > 0 else np.nan,
                top5=len(set(np.argsort(-b)[:5]) & set(np.argsort(-wt)[:5])),
                sum_beta=sb, sum_true=sw)


def main():
    t0 = time.time()
    ret = load_returns()
    meta = pd.read_csv(LAB / 'stock_meta.csv', dtype={'code': str})
    meta['code'] = meta.code.str.zfill(6)
    meta = meta.dropna(subset=['industry']).drop_duplicates('code')
    ind = build_industry(ret, meta)
    ind_np = ind.to_numpy(np.float32)
    print('行业指数', ind.shape, f'{time.time()-t0:.0f}s')

    codes = list(ret.columns); code2i = {c: i for i, c in enumerate(codes)}
    R = ret.to_numpy(np.float32)
    dates = ind.index.to_list(); date2i = {d: i for i, d in enumerate(dates)}
    ind_cols = list(ind.columns); col2j = {h: j for j, h in enumerate(ind_cols)}

    nav = pd.read_csv(OUT / 'navs.csv.gz', dtype={'code': str})
    H = pd.read_csv(OUT / 'holdings.csv', dtype={'fund': str, 'code': str})
    H['code'] = H.code.str.zfill(6)
    H = H.drop_duplicates(['fund', 'quarter', 'code'])
    Hn = H.groupby(['fund', 'quarter']).size().rename('n').reset_index()
    H['industry'] = H.code.map(meta.set_index('code').industry.to_dict())
    HZ = pd.read_csv(OUT / 'hypz.csv', dtype={'fund': str})

    Tr = H[H.quarter.isin(TRUTH_Q)].merge(Hn, on=['fund', 'quarter'])
    Tr = Tr[Tr.n >= 30].copy()
    Tr['ind'] = Tr.industry.fillna('未分类')
    print('真值块', Tr.groupby('quarter').fund.nunique().to_dict())
    truth = Tr.groupby(['fund', 'quarter', 'ind']).pct.sum().unstack(fill_value=0.0)

    hz_sum = HZ.groupby(['fund', 'date']).pct.sum().reset_index().sort_values('date')
    hz_sum['q'] = hz_sum.date.map(lambda d: f'{d[:4]}Q{(int(d[5:7]) - 1) // 3 + 1}')
    anchor = hz_sum.set_index(['fund', 'q']).pct

    pool = pd.read_csv(OUT / 'pool.csv', dtype={'code': str}).set_index('code')
    typ = pool.type.to_dict()

    def contract(t):
        if t == '股票型':
            return 0.80, 0.95
        if t == '混合型-偏股':
            return 0.60, 0.95
        if t == '混合型-平衡':
            return 0.30, 0.80
        return 0.0, 0.95

    rows, betas = [], []
    fund_list = sorted(Tr.fund.unique())
    for f in fund_list:
        y_all = nav[nav.code == f].set_index('date')['ret'].reindex(dates).to_numpy(np.float64)
        sub = H[H.fund == f]
        for iq, q in enumerate(TRUTH_Q):
            if (f, q) not in truth.index:
                continue
            T = QDATE[q]; ti = date2i.get(T)
            if ti is None:
                continue
            w_true = truth.loc[(f, q)].reindex(ind_cols).fillna(0.0).to_numpy()
            have = [x for x in sub.quarter.unique() if q_disc(x) <= T]
            aq = max(have) if have else None
            h_sub = sub[sub.quarter == aq] if aq else None
            ah = [x for x in hz_sum[hz_sum.fund == f].q if q_disc(x) <= T]
            anc = float(anchor.get((f, max(ah)), 85.0)) / 100 if ah else 0.85
            cL, cU = contract(typ.get(f, ''))

            W = 120
            rows_idx = np.arange(ti - W + 1, ti + 1)
            X_ind = ind_np[rows_idx]
            y = y_all[rows_idx]
            X_cus = custom_ind_ret(h_sub, rows_idx, R, code2i, ind_np, col2j)
            ok = np.isfinite(y) & np.isfinite(X_ind).all(1) & np.isfinite(X_cus).all(1)
            X_ind, X_cus, y = X_ind[ok], X_cus[ok], y[ok]
            if len(y) < 60:
                continue
            out = {'BASE_lasso': tw_lasso(X_ind, y, 60),
                   'QP': ewls_qp(X_ind, y, 30, cL, cU),
                   'QP_NN': ewls_qp(X_ind, y, 30, 0.0, 1.0),
                   'QP_CUS': ewls_qp(X_cus, y, 30, cL, cU),
                   'LAS_CUS': tw_lasso(X_cus, y, 60)}
            # 参照：直接拿上一期全持仓当估计（不用模型）
            if iq > 0 and (f, TRUTH_Q[iq - 1]) in truth.index:
                wp = truth.loc[(f, TRUTH_Q[iq - 1])].reindex(ind_cols).fillna(0.0).to_numpy()
                out['NAIVE'] = wp / 100.0
            for k, b in out.items():
                m = metrics(b, w_true)
                m.update(fund=f, quarter=q, date=T, method=k, active=aq, anchor=anc * 100)
                rows.append(m)
                betas.append(pd.Series(b, index=ind_cols, name=(f, q, k)))
    print('滚动方法', len(rows), f'{time.time()-t0:.0f}s')

    # ---- Kalman 整段 ----
    t0i = date2i.get('2018-01-02', 250)
    for f in fund_list:
        yv = nav[nav.code == f].set_index('date')['ret'].reindex(dates).to_numpy(np.float64)
        sub = H[H.fund == f]
        Xc = ind_np[t0i:].copy()
        qs = sorted(sub.quarter.unique(), key=lambda x: q_disc(x))
        for i, qq in enumerate(qs):
            d0 = q_disc(qq)
            d1 = q_disc(qs[i + 1]) if i + 1 < len(qs) else '2099-01-01'
            m = np.asarray((ind.index >= d0) & (ind.index < d1))[t0i:]
            if m.sum() == 0:
                continue
            Xc[m] = custom_ind_ret(sub[sub.quarter == qq],
                                   np.where(m)[0] + t0i, R, code2i, ind_np, col2j)
        Xs = ind_np[t0i:]
        y = yv[t0i:]
        ok = np.isfinite(y) & np.isfinite(Xs).all(1) & np.isfinite(Xc).all(1)
        idx = np.where(ok)[0]
        th = kalman(Xs[ok].astype(np.float64), y[ok])
        thc = kalman(Xc[ok].astype(np.float64), y[ok])
        for q in TRUTH_Q:
            T = QDATE[q]; ti = date2i.get(T)
            if ti is None or (f, q) not in truth.index:
                continue
            w_true = truth.loc[(f, q)].reindex(ind_cols).fillna(0.0).to_numpy()
            pos = np.where(idx == (ti - t0i))[0]
            if len(pos) == 0:
                continue
            k = pos[0]
            for nm, mm_ in (('KAL', th[k, 1:]), ('KAL_CUS', thc[k, 1:])):
                m = metrics(mm_, w_true)
                m.update(fund=f, quarter=q, date=T, method=nm, active='', anchor=np.nan)
                rows.append(m)
                betas.append(pd.Series(mm_, index=ind_cols, name=(f, q, nm)))
        print('kalman', f, f'{time.time()-t0:.0f}s', end='\r')

    M = pd.DataFrame(rows)
    M.to_csv(OUT / 'metrics.csv', index=False)
    pd.DataFrame(betas).to_csv(OUT / 'beta_long.csv.gz', compression='gzip')
    agg = M.groupby('method').agg(n=('mae31', 'size'), mae31=('mae31', 'mean'),
                                  mae_held=('mae_held', 'mean'), err_sum=('err_sum', 'mean'),
                                  mae_shape=('mae_shape', 'mean'), corr=('corr', 'mean'),
                                  spearman=('spearman', 'mean'), top5=('top5', 'mean'),
                                  sum_beta=('sum_beta', 'mean'), sum_true=('sum_true', 'mean'))
    agg.sort_values('mae31').to_csv(OUT / 'summary.csv')
    print(agg.sort_values('mae31').round(3).to_string())


if __name__ == '__main__':
    main()
