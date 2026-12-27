"""第十九轮 · 借 DFQ~TimesNet 的「周期建模」：FFT 周期特征能不能挖出因子
==========================================================================
来源：Top44 #32 东方证券《DFQ~TimesNet：捕捉量价特征周期规律》。
研报本身是端到端深度学习模型（FFT 找周期 → 1D 序列 reshape 成 2D → 2D 卷积）。
这里不做复现，直接借它的核心思想「量价序列的周期规律」，落成可检验的横截面特征：

  A. 谱特征（60 日窗口，rfft，k=1..30 频率）
     - amt_top / amt_low / amt_ent：成交额谱的 top1 功率占比 / 低频（≥12日）占比 / 谱熵
     - amp_ret：收益主频振幅 / 日波动
     - ret_top / ret_low / ret_ent
     - align：成交额谱与收益谱的余弦相似度（量价周期共振）
     - amt_phase：成交额主周期相位
  B. 周期外推（top3 频率重构未来 5 / 20 日）
     - ret_fc5 / ret_fc20 / amt_fc5
  C. 周期残差（周期拟合后的「意外」）
     - amt_surp / ret_surp：当日偏离周期拟合值多少个残差 std
     - r2_amt / r2_ret：周期拟合 R²（周期性强弱）
  D. 对照：同样口径的「简单 z-score」zamt = (log 成交额 − 60 日均值)/60 日 std

评估口径同第 16-17 轮：周频网格（5 日）、20 日持有、top10% 等权多头相对全池等权、
单边 15bp、年化 244；in=2020-01..2023-12、out=2024-01..2026-11；
另做「分域检验」：按周期特征高低分两组，看 ILLIQ20 top10% 超额是否不同（研报说的
「周期类特征易受风格切换影响」→ 是否是一个分域开关）。

输出：out_cycle_feat.csv / out_cycle_domain.csv / out_cycle_compare.csv / out_cycle_combo.csv
"""
from __future__ import annotations

import os
import sqlite3
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.chdir(Path(__file__).resolve().parent.parent)

import sprint_hold_stk as H

COST, ANN, TOPQ, Hd = 0.0015, 244.0, 0.1, 20
W = 60
t0 = time.time()


def load_mats():
    con = sqlite3.connect('stocks.db')
    d = pd.read_sql(
        "select code,date,close,close_adj,volume from daily where date>='2017-01-01'", con)
    con.close()
    d['date'] = pd.to_datetime(d['date'])
    dates = pd.DatetimeIndex(sorted(d['date'].unique()))
    codes = pd.Index(sorted(d['code'].unique()))
    di = dates.get_indexer(d['date'])
    ci = codes.get_indexer(d['code'])
    T, N = len(dates), len(codes)

    def mat(col):
        m = np.full((T, N), np.nan, dtype=np.float32)
        m[di, ci] = d[col].to_numpy(dtype=np.float32)
        return m

    raw = mat('close'); ca = mat('close_adj'); vol = mat('volume')
    del d
    print(f'mats {T}x{N} {dates[0].date()}~{dates[-1].date()} [{time.time()-t0:.0f}s]', flush=True)
    return dates, codes, raw, ca, vol


def build(dates, codes, raw, ca, vol):
    amount = pd.DataFrame(raw * vol).ffill().fillna(0).to_numpy(dtype=np.float32)
    ret = np.full_like(ca, np.nan)
    ret[1:] = ca[1:] / ca[:-1] - 1
    ret = np.where(np.isfinite(ret) & (np.abs(ret) < 0.6), ret, 0.0).astype(np.float32)
    la = np.log(np.where(amount > 0, amount, np.nan)).astype(np.float32)
    la = pd.DataFrame(la).ffill().fillna(0).to_numpy(dtype=np.float32)

    start_i = int(dates.searchsorted(pd.Timestamp('2019-01-01')))
    widx = np.arange(start_i, len(dates), 5)
    Tw, N = len(widx), ca.shape[1]

    K = W // 2
    freq = np.arange(1, K + 1)
    period = W / freq
    names = ['amt_top', 'amt_low', 'amt_ent', 'amt_phase', 'ret_top', 'ret_low', 'ret_ent',
             'amp_ret', 'align', 'ret_fc5', 'ret_fc20', 'amt_fc5', 'r2_amt', 'r2_ret',
             'amt_surp', 'ret_surp', 'amt_surp5']
    F = {k: np.full((Tw, N), np.nan, dtype=np.float32) for k in names}
    win = np.hanning(W).astype(np.float32)
    win = win / win.mean()
    nn5 = np.arange(1, 6)
    nn20 = np.arange(1, 21)
    nnW = np.arange(W)

    for j, i in enumerate(widx):
        # ---------- log 成交额 ----------
        x = la[i - W + 1:i + 1].T.copy()
        x -= x.mean(1, keepdims=True)
        X = np.fft.rfft(x * win[None, :], axis=1)
        P = (np.abs(X[:, 1:]) ** 2).astype(np.float32)
        p = P / (P.sum(1) + 1e-12)[:, None]
        F['amt_top'][j] = p.max(1)
        F['amt_low'][j] = p[:, :5].sum(1)
        F['amt_ent'][j] = -(p * np.log(p + 1e-12)).sum(1) / np.log(K)
        kmax = P.argmax(1)
        F['amt_phase'][j] = np.angle(X[np.arange(N), kmax + 1])

        # 周期外推 + 残差（无窗）
        Xa = np.fft.rfft(x, axis=1)
        Pa = np.abs(Xa[:, 1:]) ** 2
        idx = np.argsort(-Pa, axis=1)[:, :3] + 1
        ac = np.zeros((N, 5), dtype=np.float32)
        fit = np.zeros((N, W), dtype=np.float32)
        for s in range(3):
            kk = idx[:, s]
            coef = Xa[np.arange(N), kk]
            ac += np.real(coef[:, None] * np.exp(2j * np.pi * kk[:, None] * nn5[None, :] / W))
            fit += np.real(coef[:, None] * np.exp(2j * np.pi * kk[:, None] * nnW[None, :] / W))
        F['amt_fc5'][j] = (2.0 / W) * ac.sum(1)
        fit *= 2.0 / W
        res = x - fit
        F['amt_surp'][j] = res[:, -1] / (res.std(1) + 1e-12)
        F['r2_amt'][j] = 1 - (res ** 2).mean(1) / ((x ** 2).mean(1) + 1e-12)

        # ---------- 收益 ----------
        r = ret[i - W + 1:i + 1].T
        rc = r - r.mean(1, keepdims=True)
        Xr = np.fft.rfft(rc, axis=1)
        Pr = (np.abs(Xr[:, 1:]) ** 2).astype(np.float32)
        pr = Pr / (Pr.sum(1) + 1e-12)[:, None]
        F['ret_top'][j] = pr.max(1)
        F['ret_low'][j] = pr[:, :5].sum(1)
        F['ret_ent'][j] = -(pr * np.log(pr + 1e-12)).sum(1) / np.log(K)
        F['amp_ret'][j] = np.sqrt(Pr.max(1)) / (np.sqrt((r ** 2).mean(1)) + 1e-12)

        idxr = np.argsort(-Pr, axis=1)[:, :3] + 1
        ac = np.zeros((N, 5), dtype=np.float32)
        a20 = np.zeros((N, 20), dtype=np.float32)
        fitr = np.zeros((N, W), dtype=np.float32)
        for s in range(3):
            kk = idxr[:, s]
            coef = Xr[np.arange(N), kk]
            ac += np.real(coef[:, None] * np.exp(2j * np.pi * kk[:, None] * nn5[None, :] / W))
            a20 += np.real(coef[:, None] * np.exp(2j * np.pi * kk[:, None] * nn20[None, :] / W))
            fitr += np.real(coef[:, None] * np.exp(2j * np.pi * kk[:, None] * nnW[None, :] / W))
        F['ret_fc5'][j] = (2.0 / W) * ac.sum(1) * 100
        F['ret_fc20'][j] = (2.0 / W) * a20.sum(1) * 100
        fitr *= 2.0 / W
        resr = rc - fitr
        F['ret_surp'][j] = resr[:, -1] / (resr.std(1) + 1e-12)
        F['r2_ret'][j] = 1 - (resr ** 2).mean(1) / ((rc ** 2).mean(1) + 1e-12)

        a = p / (np.linalg.norm(p, axis=1, keepdims=True) + 1e-12)
        b = pr / (np.linalg.norm(pr, axis=1, keepdims=True) + 1e-12)
        F['align'][j] = (a * b).sum(1)
        if j % 100 == 0:
            print('fft', j, round(time.time() - t0), flush=True)

    F['amt_surp5'] = pd.DataFrame(F['amt_surp']).rolling(5, min_periods=3).mean().to_numpy(np.float32)

    # 对照组：简单 z-score
    m60 = pd.DataFrame(la).rolling(W, min_periods=40).mean().to_numpy(np.float32)
    s60 = pd.DataFrame(la).rolling(W, min_periods=40).std().to_numpy(np.float32)
    zamt = ((la - m60) / (s60 + 1e-6)).astype(np.float32)
    F['zamt'] = zamt[widx]

    return widx, F, amount, ret, la


def main():
    dates, codes, raw, ca, vol = load_mats()
    widx, F, amount, ret, la = build(dates, codes, raw, ca, vol)
    dates_w = dates[widx]
    Tw = len(widx)

    # ---------- 评测基础 ----------
    fwd = np.full_like(ca, np.nan)
    fwd[:-21] = ca[21:] / ca[1:-20] - 1
    thr = np.where(codes.str[:2].isin(['30', '68']), 0.195, 0.095).astype(np.float32)
    valid_d = (np.isfinite(ca) & (raw >= 2) & (amount >= 1e7) & (np.abs(ret) < thr[None, :])
               & (amount > 5e6))
    valid_w = valid_d[widx]
    fwd_w = fwd[widx]
    grid = np.arange(0, Tw, 4)
    segs = {
        'in': (np.asarray(dates_w >= np.datetime64('2020-01-01'))
               & np.asarray(dates_w <= np.datetime64('2023-12-31'))),
        'out': np.asarray(dates_w >= np.datetime64('2024-01-01')),
    }

    ill = (np.abs(ret) / np.where(amount > 0, amount, np.nan) * 1e8).astype(np.float32)
    ill20 = pd.DataFrame(ill).rolling(20, min_periods=20).mean().to_numpy(np.float32)
    ill_w = ill20[widx]

    rows = []
    for nm, f in F.items():
        if nm == 'zamt':
            continue
        for seg in ['in', 'out']:
            mm = segs[seg][grid]
            rec = H.eval_grid(f[grid][mm], dates_w[grid][mm], valid_w[grid][mm],
                              fwd_w[grid][mm], Hd, codes, name=nm, topq=TOPQ, cost=COST)
            rows.append(dict(feat=nm, seg=seg, **{k: rec[k] for k in
                                                   ['n', 'ic', 't_ic', 'ann', 't', 'to', 'net']}))
    df_f = pd.DataFrame(rows)
    df_f.to_csv('out_cycle_feat.csv', index=False)
    print('\n=== 周期特征单因子（in/out） ===')
    print(df_f.to_string(index=False), flush=True)

    # ---------- 分域检验：ILLIQ20 在「周期特征」高/低组内的超额 ----------
    def cond_spread(cond, score, seg):
        out = {}
        mm = segs[seg][grid]
        for grp in ['high', 'low']:
            exs = []
            for gi in grid[mm]:
                ok = valid_w[gi] & np.isfinite(cond[gi]) & np.isfinite(score[gi])
                if ok.sum() < 200:
                    continue
                q = np.nanmedian(cond[gi][ok])
                g = ok & ((cond[gi] > q) if grp == 'high' else (cond[gi] <= q))
                idx = np.where(g)[0]
                r = pd.Series(score[gi][g]).rank(pct=True).to_numpy()
                sel = idx[r >= 0.9]
                if len(sel) < 10:
                    continue
                exs.append((np.nanmean(fwd_w[gi][sel]) - np.nanmean(fwd_w[gi][g])) / Hd)
            exs = np.array(exs)
            exs = exs[np.isfinite(exs)]
            out[grp] = (float(exs.mean() * ANN), float(exs.mean() / exs.std() * np.sqrt(len(exs))))
        return out

    rows = []
    for nm in ['amp_ret', 'amt_top', 'amt_ent', 'amt_low', 'ret_top', 'align', 'ret_fc5', 'amt_fc5']:
        for seg in ['in', 'out']:
            r = cond_spread(F[nm], ill_w, seg)
            rows.append(dict(cond=nm, seg=seg,
                             high_ann=round(r['high'][0], 4), high_t=round(r['high'][1], 2),
                             low_ann=round(r['low'][0], 4), low_t=round(r['low'][1], 2)))
    df_d = pd.DataFrame(rows)
    df_d.to_csv('out_cycle_domain.csv', index=False)
    print('\n=== 分域：ILLIQ20 top10% 在 周期特征 高/低 两组内的年化超额 ===')
    print(df_d.to_string(index=False), flush=True)

    # ---------- 对照：周期 surprise vs 简单 z-score vs AMT_SURGE ----------
    lamt20 = np.log(pd.DataFrame(amount).rolling(20, min_periods=15).mean().to_numpy(np.float32) + 1)
    a5 = pd.DataFrame(amount).rolling(5, min_periods=3).mean().to_numpy(np.float32)
    a60 = pd.DataFrame(amount).rolling(60, min_periods=40).mean().to_numpy(np.float32)
    surge = np.log(a5 / (a60 + 1)).astype(np.float32)
    amt_surp_w = F['amt_surp']
    zamt_w = F['zamt']
    sw = surge[widx]
    lam_w = lamt20[widx]

    def rcorr(a, b):
        cs = []
        for i in range(Tw):
            ok = valid_w[i] & np.isfinite(a[i]) & np.isfinite(b[i])
            if ok.sum() > 200:
                cs.append(np.corrcoef(pd.Series(a[i][ok]).rank(),
                                      pd.Series(b[i][ok]).rank())[0, 1])
        return float(np.nanmean(cs))

    pairs = [('amt_surp', amt_surp_w, 'zamt', zamt_w),
             ('amt_surp', amt_surp_w, 'AMT_SURGE', sw),
             ('zamt', zamt_w, 'AMT_SURGE', sw),
             ('amt_surp', amt_surp_w, 'ILLIQ20', ill_w),
             ('zamt', zamt_w, 'ILLIQ20', ill_w),
             ('AMT_SURGE', sw, 'ILLIQ20', ill_w)]
    rows = []
    for n1, a, n2, b in pairs:
        rows.append(dict(a=n1, b=n2, rank_corr=round(rcorr(a, b), 3)))
    df_c = pd.DataFrame(rows)
    df_c.to_csv('out_cycle_compare_corr.csv', index=False)
    print('\n=== 相关（逐期 rank corr 均值） ===')
    print(df_c.to_string(index=False), flush=True)

    # 单因子 + 正交残差 IC
    def resid_ic(f, ref, seg):
        ics = []
        for gi in grid[segs[seg][grid]]:
            ok = valid_w[gi] & np.isfinite(f[gi]) & np.isfinite(ref[gi]) & np.isfinite(fwd_w[gi])
            if ok.sum() < 200:
                continue
            y = pd.Series(f[gi][ok]).rank().to_numpy(float)
            x = pd.Series(ref[gi][ok]).rank().to_numpy(float)
            x = (x - x.mean()) / (x.std() + 1e-9)
            y = (y - y.mean()) / (y.std() + 1e-9)
            res = y - x * (x @ y) / (x @ x)
            fr = pd.Series(fwd_w[gi][ok]).rank().to_numpy(float)
            fr = (fr - fr.mean()) / (fr.std() + 1e-9)
            ics.append((res @ fr) / len(fr))
        ics = np.array(ics)
        return float(ics.mean()), float(ics.mean() / ics.std() * np.sqrt(len(ics)))

    rows = []
    for nm, f in [('amt_surp', amt_surp_w), ('zamt', zamt_w), ('AMT_SURGE', sw)]:
        for seg in ['in', 'out']:
            mm = segs[seg][grid]
            rec = H.eval_grid(f[grid][mm], dates_w[grid][mm], valid_w[grid][mm],
                              fwd_w[grid][mm], Hd, codes, name=nm, topq=TOPQ, cost=COST)
            rec2 = resid_ic(f, lam_w, seg)
            rows.append(dict(feat=nm, seg=seg, **{k: rec[k] for k in ['n', 'ic', 't_ic', 'ann', 't', 'to', 'net']},
                             resid_ic=round(rec2[0], 4), resid_t=round(rec2[1], 2)))
    # 分别以 zamt / AMT_SURGE 为参照的残差
    for nm, f, ref_n, ref in [('amt_surp|zamt', amt_surp_w, 'zamt', zamt_w),
                              ('zamt|SURGE', zamt_w, 'SURGE', sw),
                              ('SURGE|zamt', sw, 'zamt', zamt_w)]:
        for seg in ['in', 'out']:
            ri = resid_ic(f, ref, seg)
            rows.append(dict(feat=nm, seg=seg, n=np.nan, ic=np.nan, t_ic=np.nan, ann=np.nan,
                             t=np.nan, to=np.nan, net=np.nan,
                             resid_ic=round(ri[0], 4), resid_t=round(ri[1], 2)))
    df_s = pd.DataFrame(rows)
    df_s.to_csv('out_cycle_compare.csv', index=False)
    print('\n=== amt_surp / zamt / AMT_SURGE 单因子 + 正交残差 IC（对 logAMT20）===')
    print(df_s.to_string(index=False), flush=True)

    # ---------- 组合：ILLIQ20 + 成交额偏离 ----------
    def rk(s, v):
        return pd.DataFrame(s).where(v).rank(axis=1, pct=True).to_numpy(np.float32)

    r_ill = rk(ill_w, valid_w)
    r_z = rk(-zamt_w, valid_w)
    r_s = rk(-amt_surp_w, valid_w)
    combos = [('ILLIQ20', r_ill),
              ('ILLIQ20+zamt(0.3)', 0.7 * r_ill + 0.3 * r_z),
              ('ILLIQ20+zamt(0.5)', 0.5 * r_ill + 0.5 * r_z),
              ('ILLIQ20+surp(0.3)', 0.7 * r_ill + 0.3 * r_s),
              ('zamt', r_z),
              ('surp', r_s)]
    rows = []
    for nm, sc in combos:
        for seg in ['in', 'out']:
            mm = segs[seg][grid]
            rec = H.eval_grid(sc[grid][mm], dates_w[grid][mm], valid_w[grid][mm],
                              fwd_w[grid][mm], Hd, codes, name=nm, topq=TOPQ, cost=COST)
            rows.append(dict(combo=nm, seg=seg, **{k: rec[k] for k in
                                                    ['n', 'ic', 't_ic', 'ann', 't', 'to', 'net']}))
    df_m = pd.DataFrame(rows)
    df_m.to_csv('out_cycle_combo.csv', index=False)
    print('\n=== 组合：ILLIQ20 + 成交额偏离 ===')
    print(df_m.to_string(index=False), flush=True)
    print(f'\ndone {time.time()-t0:.0f}s')


if __name__ == '__main__':
    main()
