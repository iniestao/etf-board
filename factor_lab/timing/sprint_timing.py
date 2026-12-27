"""第二十一轮：东方证券《量化研究参考系列之三：高维环境下的最优因子择时》
（原文 Lehnherr, Mehta & Nagel, "Optimal Factor Timing in a High-Dimensional Setting",
FAJ 2025, 81(2): 51-66）→ 在我们的 4 因子池上直接检验

核心做法（paper）：
  1) 对每个因子 i、每个信号 k 构造「择时组合」 g_{ik,t} = z_{k,t-1} * f_{i,t}
     （常数信号=1 的那一列就是因子原始收益）→ 把动态择时变成对这 (I*K+I) 个
     组合的静态均值方差优化，得到固定权重 w；
  2) 三层收缩：Ledoit-Wolf 协方差收缩；权重 ridge 收缩 (Sigma + lam/T * diag(var))^-1 mu；
     总敞口归一（|h| 合计=1）；lam 用最近 12 个月验证集选；
  3) 扩展窗口重估。

我们的因子池：+ILLIQ20 / -AMT20 / -MAX20 / -VOL20（月频 20 日 top10% 多头相对全池等权的月超额）。
信号：因子自身 3m/12m 收益、6m 波动；市场 3m 收益、60d 波动、微盘扩散指数、资金广度。
输出：out_timing_*.csv
"""
from __future__ import annotations

import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.covariance import LedoitWolf

HERE = Path(__file__).resolve().parent
LAB = HERE.parent
sys.path.insert(0, str(LAB))
sys.path.insert(0, str(LAB / 'wp_timing'))

import sprint_wp_gate as WPG

Hd, ANN, TOPQ, COST = 20, 244.0, 0.1, 0.0015
LAMS = [0, 0.1, 0.3, 1, 3, 10, 30, 100, 300, 1000, 3000, 1e4, 1e6]


def rmean(x, w):
    return pd.DataFrame(x).rolling(w, min_periods=max(1, w - 5)).mean().to_numpy(np.float32)


def rstd(x, w):
    return pd.DataFrame(x).rolling(w, min_periods=max(1, w - 5)).std().to_numpy(np.float32)


def rmax(x, w):
    return pd.DataFrame(x).rolling(w, min_periods=max(1, w - 5)).max().to_numpy(np.float32)


def main():
    t0 = time.time()
    dates, codes, raw, ca, amount = WPG.load_stocks()
    ret = np.full_like(ca, np.nan)
    ret[1:] = ca[1:] / ca[:-1] - 1
    thr = np.where(codes.str[:2].isin(['30', '68']), 0.195, 0.095).astype(np.float32)
    tradable = (np.isfinite(ca) & (raw >= 2) & (amount >= 1e7) & (np.abs(ret) < thr[None, :]))
    valid = tradable & (amount > 5e6)

    illiq = WPG.build_illiq(ca, amount)
    amt20 = rmean(amount, 20)
    max20 = rmax(ret, 20)
    vol20 = rstd(ret, 20)
    F_raw = {'+ILLIQ20': illiq,
             '-AMT20': -np.log(np.where(amt20 > 0, amt20, np.nan)),
             '-MAX20': -max20,
             '-VOL20': -vol20}
    F_names = list(F_raw)

    fwd = np.full_like(ca, np.nan)
    fwd[:-21] = ca[21:] / ca[1:-20] - 1

    # 月频网格（20 交易日一调仓），从 2018-01 起，让 f12 信号在 2020 前可用
    start_i = int(dates.searchsorted(pd.Timestamp('2018-01-02')))
    widx = np.arange(start_i, len(dates), 5)
    grid = np.arange(0, len(widx), 4)
    gd = dates[widx[grid]]
    print(f'grid {len(grid)}: {gd[0].date()} ~ {gd[-1].date()}', flush=True)

    fw = fwd[widx[grid]]
    vw = valid[widx[grid]]
    Fmat = {k: np.full(len(grid), np.nan) for k in F_names}
    for j, gi in enumerate(grid):
        ok = vw[j] & np.isfinite(fw[j])
        if ok.sum() < 50:
            continue
        base = fw[j][ok].mean()
        for k in F_names:
            s = F_raw[k][widx[gi]]
            okk = ok & np.isfinite(s)
            if okk.sum() < 50:
                continue
            r = pd.Series(s[okk]).rank(pct=True).to_numpy()
            idx = np.where(okk)[0]
            pick = idx[r >= 1 - TOPQ]
            if len(pick) >= 5:
                Fmat[k][j] = np.nanmean(fw[j][pick]) - base

    Fdf = pd.DataFrame(Fmat, index=pd.DatetimeIndex(gd))
    Fdf.to_csv(LAB / 'out_timing_factors.csv')
    yr = (Fdf.groupby(Fdf.index.year).mean() * 100).round(2)
    yr.to_csv(LAB / 'out_timing_yearly.csv')
    print('\n因子月超额年度均值（%）')
    print(yr.to_string())

    # 市场状态（万得微盘 + 自建 400 指标）
    p = pd.read_csv(LAB / 'wp_timing' / 'panel.csv', parse_dates=['date']).sort_values('date').reset_index(drop=True)
    p['r3m'] = p['close'] / p['close'].shift(60) - 1
    p['vol60'] = p['ret'].rolling(60).std() * np.sqrt(ANN)
    pidx = p['date'].searchsorted(pd.DatetimeIndex(gd), side='right') - 1
    mkt3 = p['r3m'].to_numpy()[pidx]
    mktvol = p['vol60'].to_numpy()[pidx]
    diffu = p['diffusion'].to_numpy()[pidx]
    fb = p['flow_breadth'].to_numpy()[pidx]

    Fv = Fdf.to_numpy()
    T, I = Fv.shape

    def ez(x, min_obs=10, clip=3.0):
        s = pd.Series(np.asarray(x, float)).replace([np.inf, -np.inf], np.nan)
        mu = s.expanding(min_periods=min_obs).mean().shift(1)
        sd = s.expanding(min_periods=min_obs).std().shift(1)
        return ((s - mu) / sd).clip(-clip, clip).to_numpy()

    f3 = np.full((T, I), np.nan)
    f12 = np.full((T, I), np.nan)
    fv6 = np.full((T, I), np.nan)
    for t in range(T):
        if t >= 3:
            f3[t] = Fv[t - 3:t].sum(0)
        if t >= 12:
            f12[t] = Fv[t - 12:t].sum(0)
        if t >= 6:
            fv6[t] = Fv[t - 6:t].std(0)
    sig_fac = {'f3': np.column_stack([ez(f3[:, i]) for i in range(I)]),
               'f12': np.column_stack([ez(f12[:, i]) for i in range(I)]),
               'fvol6': np.column_stack([ez(fv6[:, i]) for i in range(I)])}
    sig_com = {'mkt3': ez(mkt3), 'mktvol': ez(mktvol),
               'diffusion': ez(diffu), 'flow_breadth': ez(fb)}
    sig_names = ['f3', 'f12', 'fvol6', 'mkt3', 'mktvol', 'diffusion', 'flow_breadth']
    K = len(sig_names)

    # ---- 诊断 1：信号对下一期因子收益的回归 t（逐因子、逐信号） ----
    inm = (gd >= '2020-01-01') & (gd <= '2023-12-31')
    outm = gd >= '2024-01-01'
    rows = []
    for i, nm in enumerate(F_names):
        for sn in sig_names:
            x = sig_fac[sn][:, i] if sn in sig_fac else sig_com[sn]
            for seg, m in [('in', inm), ('out', outm)]:
                y = Fv[m, i]
                xx = x[m]
                ok = np.isfinite(xx) & np.isfinite(y)
                if ok.sum() > 10 and np.std(xx[ok]) > 0:
                    corr = np.corrcoef(xx[ok], y[ok])[0, 1]
                    tv = corr * np.sqrt(ok.sum() - 2) / np.sqrt(max(1 - corr * corr, 1e-9))
                    rows.append(dict(fac=nm, sig=sn, seg=seg, n=int(ok.sum()),
                                     corr=round(float(corr), 2), t=round(float(tv), 2)))
    diag = pd.DataFrame(rows)
    diag.to_csv(LAB / 'out_timing_diag.csv', index=False)
    print('\n== 信号回归 t（in=2020-2023, out=2024-）==')
    pv = diag.pivot_table(index=['fac', 'sig'], columns='seg', values=['corr', 't'])
    print(pv.sort_values(('t', 'in'), key=lambda s: s.abs(), ascending=False).head(12).round(2).to_string())
    print('in |t|>2:', int(((diag.seg == 'in') & (diag.t.abs() > 2)).sum()),
          '/', int((diag.seg == 'in').sum()),
          ' out |t|>2:', int(((diag.seg == 'out') & (diag.t.abs() > 2)).sum()))

    # ---- 择时组合 g_{ik}=z_{k,t-1} f_{i,t} + 常数块 ----
    S = np.empty((T, I, K))
    for i in range(I):
        S[:, i, 0] = sig_fac['f3'][:, i]
        S[:, i, 1] = sig_fac['f12'][:, i]
        S[:, i, 2] = sig_fac['fvol6'][:, i]
    for j, sn in enumerate(sig_names[3:]):
        S[:, :, 3 + j] = sig_com[sn][:, None]
    okr = np.isfinite(Fv).all(1) & np.isfinite(S).all(axis=(1, 2))
    idx = np.where(okr)[0]
    Fv, Sv, dates = Fv[idx], S[idx], gd[idx]
    T = len(dates)
    G = np.empty((T, I * K + I))
    for i in range(I):
        for k in range(K):
            G[:, i * K + k] = Sv[:, i, k] * Fv[:, i]
        G[:, I * K + i] = Fv[:, i]
    const_mask = np.zeros(I * K + I, bool)
    const_mask[I * K:] = True
    print(f'\nfit rows {T} ({dates[0].date()} ~ {dates[-1].date()}), 参数 {G.shape[1]} 个', flush=True)

    def fit_w(Gm, lam):
        n = len(Gm)
        mu = Gm.mean(0)
        Sg = LedoitWolf().fit(Gm).covariance_
        v = np.var(Gm, axis=0, ddof=1)
        P = np.zeros_like(Sg)
        ii = np.where(~const_mask)[0]
        P[np.ix_(ii, ii)] = np.diag(v[ii])
        A = Sg + (lam / n) * P
        return np.linalg.solve(A, mu)

    def weights_from(w, Sx, longonly=False):
        wt = w[:I * K].reshape(I, K)
        h = (Sx * wt[None]).sum(2) + w[I * K:][None]
        if longonly:
            h = np.clip(h, 0, None)
            s = h.sum(1, keepdims=True)
            return np.where(s > 0, h / np.maximum(s, 1e-12), 1.0 / I)
        g = np.abs(h).sum(1, keepdims=True)
        return np.where(g > 0, h / np.maximum(g, 1e-12), 1.0 / I)

    out_start = int(np.searchsorted(dates.values, np.datetime64('2024-01-01')))
    print(f'out {T - out_start} 期: {dates[out_start].date()} ~ {dates[-1].date()}')

    def stats(r):
        r = np.asarray(r, float)
        r = r[np.isfinite(r)]
        nav = np.cumprod(1 + r)
        return dict(ann=round(float(r.mean() * 12 * 100), 2),
                    sharpe=round(float(r.mean() / r.std(ddof=1) * np.sqrt(12)), 2),
                    mdd=round(float((nav / np.maximum.accumulate(nav) - 1).min() * 100), 1))

    def run(longonly=False, lam_fixed=None, val_len=12):
        hs = np.zeros((T - out_start, I))
        lams = []
        for j, t in enumerate(range(out_start, T)):
            if lam_fixed is not None:
                lam = lam_fixed
            else:
                v0 = max(0, t - val_len)
                Gf, Gv, Sv_v, Fv_v = G[:v0], G[v0:t], Sv[v0:t], Fv[v0:t]
                best = None
                for lam in LAMS:
                    w = fit_w(Gf, lam)
                    h = weights_from(w, Sv_v, longonly)
                    r = (h * Fv_v).sum(1)
                    turn = np.abs(np.diff(np.vstack([np.full((1, I), 1 / I), h]), axis=0)).sum(1).mean()
                    sh = r.mean() / (r.std(ddof=1) + 1e-12) * np.sqrt(12) - 0.15 * turn
                    if best is None or sh > best[0]:
                        best = (sh, lam)
                lam = best[1]
            lams.append(lam)
            w = fit_w(G[:t], lam)
            hs[j] = weights_from(w, Sv[t:t + 1], longonly)[0]
        return hs, lams

    res = {}
    h = np.full((T - out_start, I), 1 / I)
    res['4因子等权'] = (h, (h * Fv[out_start:]).sum(1))
    h = np.zeros((T - out_start, I))
    h[:, 0] = 1
    res['+ILLIQ20 单因子'] = (h, (h * Fv[out_start:]).sum(1))
    hsm, _ = run(lam_fixed=1e12)
    res['静态MVO(λ→∞)'] = (hsm, (hsm * Fv[out_start:]).sum(1))
    for lam in (0, 10, 100, 1000):
        hh, _ = run(lam_fixed=lam)
        res[f'择时 λ={lam:g} 多空'] = (hh, (hh * Fv[out_start:]).sum(1))
    hv, lv = run()
    res['择时 λ验证 多空'] = (hv, (hv * Fv[out_start:]).sum(1))
    hvl, lvl = run(longonly=True)
    res['择时 λ验证 纯多'] = (hvl, (hvl * Fv[out_start:]).sum(1))

    rows = []
    for k, (hh, r) in res.items():
        st = stats(r)
        turn = np.abs(np.diff(np.vstack([np.full((1, I), 1 / I), hh]), axis=0)).sum(1)
        net = r - 0.003 * turn
        stn = stats(net)
        rows.append(dict(strategy=k, **st, turnover_yr=round(float(turn.mean() * 12), 2),
                         net_ann=stn['ann'], net_sharpe=stn['sharpe']))
    df = pd.DataFrame(rows)
    df.to_csv(LAB / 'out_timing_strategies.csv', index=False)
    print('\n== 样本外（2024-01 ~ 2026-09，34 期）==')
    print(df.to_string(index=False))

    pd.DataFrame({'date': dates[out_start:], 'lam': lv}).to_csv(LAB / 'out_timing_lambda.csv', index=False)
    print('\nλ 选择分布(多空):', pd.Series(lv).value_counts().to_dict())
    print('λ 选择分布(纯多):', pd.Series(lvl).value_counts().to_dict())
    print('择时(多空) 平均|h|:', dict(zip(F_names, np.round(np.abs(hv).mean(0), 2))))
    print('静态MVO 平均 h:', dict(zip(F_names, np.round(hsm.mean(0), 2))))
    print(f'\ndone {time.time() - t0:.0f}s')


if __name__ == '__main__':
    main()
