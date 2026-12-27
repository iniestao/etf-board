"""第二十轮补充 · GFlowNet 采样 top-15 候选 × ILLIQ20 的权重插值 / 筛选法
==========================================================================
#33 说「这类方法的价值应当用组合 IR 提升来评价」。sprint_gfn.py 里只做了等权合并，
这里把 GFlowNet 采样 top-15 的每个候选都与 +ILLIQ20 做小权重插值：
    score = (1-α)·rank(ILLIQ20) + α·rank(候选)      α ∈ {0.2, 0.3}
以及「筛子」用法：ILLIQ20 top20% 之内再取候选的前一半。
输出 out_gfn_combo3.csv（含 in/out）
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.chdir(Path(__file__).resolve().parent.parent)

import sprint_gfn as G
import sprint_hold_stk as H

COST, ANN, TOPQ, Hd = 0.0015, 244.0, 0.1, 20


def main():
    dates, codes, raw, ca, vol, amount, ret, la, lv = G.load_all()
    B = G.build_bases(ca, ret, la, lv)
    fwd = np.full_like(ca, np.nan)
    fwd[:-21] = ca[21:] / ca[1:-20] - 1
    thr = np.where(codes.str[:2].isin(['30', '68']), 0.195, 0.095).astype(np.float32)
    valid_d = (np.isfinite(ca) & (raw >= 2) & (amount >= 1e7) & (np.abs(ret) < thr[None, :])
               & (amount > 5e6))
    si = int(dates.searchsorted(pd.Timestamp('2019-06-01')))
    widx = np.arange(si, len(dates), 5)
    dates_w = dates[widx]
    Tw = len(widx)
    valid_w = valid_d[widx]
    fwd_w = fwd[widx]
    grid = np.arange(0, Tw, 4)
    seg = {'in': (np.asarray(dates_w >= np.datetime64('2020-01-01'))
                  & np.asarray(dates_w <= np.datetime64('2023-12-31'))),
           'out': np.asarray(dates_w >= np.datetime64('2024-01-01'))}

    ill = (np.abs(ret) / np.where(amount > 0, amount, np.nan) * 1e8).astype(np.float32)
    ill_w = G.rmean(ill, 20)[widx]

    def rk(s, v):
        return pd.DataFrame(s).where(v).rank(axis=1, pct=True).to_numpy(np.float32)

    r_ill = rk(ill_w, valid_w)
    samp = pd.read_csv('out_gfn_sampled.csv')
    cands = samp.head(15)['name'].tolist()
    icmap = dict(zip(samp['name'], samp['ic']))

    rows = []
    for nm in cands:
        k = samp.loc[samp['name'] == nm, 'key'].iloc[0]
        k = eval(k) if isinstance(k, str) else k
        x = G.expr_from_key(k, B)[widx]
        sgn = -1.0 if icmap[nm] < 0 else 1.0
        rc = sgn * rk(x, valid_w)
        for a in (0.2, 0.3):
            sc = (1 - a) * r_ill + a * rc
            for s in ['in', 'out']:
                mm = seg[s][grid]
                rec = H.eval_grid(sc[grid][mm], dates_w[grid][mm], valid_w[grid][mm],
                                  fwd_w[grid][mm], Hd, codes, name=nm, topq=TOPQ, cost=COST)
                rows.append(dict(cand=nm, alpha=a, seg=s,
                                 **{kk: rec[kk] for kk in ['ic', 't_ic', 'ann', 't', 'to', 'net']}))
        for s in ['in', 'out']:
            mm = seg[s][grid]
            exs = []
            for gi in grid[mm]:
                ok = valid_w[gi] & np.isfinite(ill_w[gi]) & np.isfinite(x[gi])
                if ok.sum() < 200:
                    continue
                q20 = np.quantile(r_ill[gi][ok], 0.8)
                pool = ok & (r_ill[gi] >= q20)
                if pool.sum() < 50:
                    continue
                sel = pool & (rc[gi] >= np.median(rc[gi][pool]))
                exs.append((np.nanmean(fwd_w[gi][sel]) - np.nanmean(fwd_w[gi][ok])) / Hd)
            exs = np.array(exs)
            exs = exs[np.isfinite(exs)]
            rows.append(dict(cand=nm, alpha='filt50', seg=s, ic=np.nan, t_ic=np.nan,
                             ann=round(float(exs.mean() * ANN), 4),
                             t=round(float(exs.mean() / exs.std() * np.sqrt(len(exs))), 2),
                             to=np.nan, net=np.nan))

    df = pd.DataFrame(rows)
    df.to_csv('out_gfn_combo3.csv', index=False)
    pd.set_option('display.width', 250)
    print('=== out 期（按 net 排序，基准 ILLIQ20 net 10.69 / t_ic 2.10） ===')
    print(df[df.seg == 'out'].sort_values(['alpha', 'net'], ascending=[True, False])
          .head(25).to_string(index=False))
    print('\n=== in 期 top 10（同排序） ===')
    print(df[df.seg == 'in'].sort_values('net', ascending=False).head(10).to_string(index=False))


if __name__ == '__main__':
    main()
