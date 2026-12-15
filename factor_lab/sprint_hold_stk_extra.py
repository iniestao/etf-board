"""第十六轮补充：持仓集中度（topq）扫描 + 盈亏平衡成本（be）对照
输出：out_sprint_hold_topq.csv
"""
from __future__ import annotations

import warnings

import numpy as np
import pandas as pd

import sprint_fe_stk_models as M
import sprint_hold_stk as H
from evaluate import ic_series, ic_stats


def main():
    meta = M.load_meta()
    dates_w, valid_w, cols = meta['dates'], meta['valid'], meta['cols']
    Tw, N = valid_w.shape
    feats = meta['feats']
    ca = H.load_close_adj()
    wpos = ca.index.get_indexer(dates_w)
    fwd = {}
    for Hd in (5, 20):
        f = ca.shift(-(Hd + 1)) / ca.shift(-1) - 1
        fwd[Hd] = f.to_numpy(dtype=np.float32)
        del f

    def rk(nm):
        j = int(np.where(feats == nm)[0][0])
        return meta['X'].read(j, 0, Tw).astype(np.float32) - 0.5

    sig = {'-AMT20': -rk('AMT20__rk'), '+ILLIQ20': rk('ILLIQ20__rk')}
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', RuntimeWarning)
        parts = [sig['-AMT20'], sig['+ILLIQ20'], -rk('MAX20__rk'), -rk('IVOL60__rk')]
        sig['comp4'] = np.nanmean(np.stack(parts), axis=0).astype(np.float32)
    zf = np.load('stk_fe_preds.npz')
    et_w = np.full((Tw, N), np.nan, dtype=np.float32)
    te_w = np.asarray(dates_w >= np.datetime64('2024-01-01'))
    et_w[te_w] = zf['te_et']
    sig['et'] = et_w
    del zf

    out = np.asarray(dates_w >= np.datetime64('2024-01-01'))
    rows = []
    for sname in ['-AMT20', '+ILLIQ20', 'comp4', 'et']:
        for k in [1, 4]:
            Hd = 5 * k
            grid = np.arange(0, Tw, k)
            mm = out[grid]
            dg = dates_w[grid][mm]
            vg = valid_w[grid][mm]
            fg = fwd[Hd][wpos[grid]][mm]
            sg = sig[sname][grid][mm]
            for topq in [0.1, 0.15, 0.2, 0.3]:
                rec = H.eval_grid(sg, dg, vg, fg, Hd, cols, topq=topq)
                rec.update(signal=sname, k=k, topq=topq)
                rows.append(rec)
    df = pd.DataFrame(rows)[['signal', 'k', 'topq', 'n', 'ann', 't', 'to', 'net', 'be', 'ic', 't_ic']]
    df.to_csv('out_sprint_hold_topq.csv', index=False)
    print(df.to_string(index=False), flush=True)


if __name__ == '__main__':
    main()
