"""第十五轮补充：只用基础 rank 的模型 + 手工合成基线 + 候选策略年度拆分
==========================================================================
主实验显示「加变换就变差」：rk 74 列 t 1.39 → +ts 447 列 t 0.32。
于是补两问：
  1. 只用 74 个基础 rank（不加任何变换），ET / XGB 能不能打过单因子？
  2. 几个已知方向的手工等权 rank 合成（-AMT20、+ILLIQ20、-MAX20、-IVOL60）
     与模型比如何？
  3. 候选策略（单因子、et、et_ew2、合成）逐年拆分 2024/2025/2026。

输出：out_sprint_fe_stk_extra.csv  out_sprint_fe_stk_yearly.csv
"""
from __future__ import annotations

import gc
import time

import numpy as np
import pandas as pd

import sprint_fe_stk_models as M
from evaluate import ic_series, ic_stats


def yearly_ex(score, meta, tmask):
    dates = meta['dates'][tmask]
    cols = meta['cols']
    df = pd.DataFrame(score, index=dates, columns=cols).where(meta['valid'][tmask])
    fr = df.rank(axis=1, pct=True)
    sel = fr >= 0.8
    fw = pd.DataFrame(meta['fwd'][tmask], index=dates, columns=cols)
    ex = (fw.where(sel).mean(axis=1) - fw.where(fr.notna()).mean(axis=1)) / 5.0
    yr = ex.groupby(ex.index.year).agg(['mean', 'std', 'count'])
    yr['ann'] = yr['mean'] * 244
    yr['t'] = yr['mean'] / yr['std'] * np.sqrt(yr['count'])
    return yr[['ann', 't']]


def main():
    t0 = time.time()
    M.drop_cache(M.X_PATH)
    meta = M.load_meta()
    y, dates, cols, feats, suf = meta['y'], meta['dates'], meta['cols'], meta['feats'], meta['suf']
    Tw, N = y.shape
    tr = (dates >= '2020-01-01') & (dates <= '2023-12-31')
    te = dates >= '2024-01-01'
    va = (dates >= '2023-01-01') & (dates <= '2023-12-31')
    trv = (dates >= '2020-01-01') & (dates <= '2022-12-31')
    rng = np.random.default_rng(0)
    sub = rng.random(y.shape) < M.SUB
    tr_ok = np.isfinite(y[tr]) & sub[tr]
    ytr = y[tr][tr_ok]
    te_pos = np.where(te)[0]
    te_valid = meta['valid'][te]
    va_pos = np.where(va)[0]
    va_valid = meta['valid'][va]

    rk_idx = np.where(suf == 'rk')[0]
    rkz_idx = np.where(np.isin(suf, ['rk', 'z']))[0]
    rows, preds = [], {}

    def run(tag, cols_idx, mnames=('et', 'xgb')):
        Xtr = M.extract_ts(meta, np.where(tr)[0], tr_ok, cols_idx)
        M.drop_cache(M.X_PATH)
        for mn in mnames:
            mk = M.get_models()[mn]
            m = M.fit_model(mn, mk, Xtr, ytr)
            p = M.predict_score(m, meta, te_pos, te_valid, cols_idx, mname=mn)
            preds[f'{tag}_{mn}'] = p
            rec = M.evaluate(p, te, meta, name=f'{tag}_{mn}', extra={'n_feat': len(cols_idx)})
            rows.append(rec)
            print(' ', rec, f'[{time.time()-t0:.0f}s]', flush=True)
            rec2 = M.evaluate(pd.DataFrame(p).ewm(halflife=2, min_periods=2).mean().to_numpy(),
                              te, meta, name=f'{tag}_{mn}_ew2', extra={'n_feat': len(cols_idx)})
            rows.append(rec2)
            print(' ', rec2, f'[{time.time()-t0:.0f}s]', flush=True)
            del m, p
            gc.collect()
        del Xtr
        gc.collect()

    run('rk', rk_idx)
    run('rkz', rkz_idx, mnames=('et',))

    # ---- 手工 rank 合成：-AMT20 + ILLIQ20 - MAX20 - IVOL60 ----
    def get_col(nm):
        j = int(np.where(feats == nm)[0][0])
        t0s, t1s = int(te_pos[0]), int(te_pos[-1]) + 1
        return meta['X'].read(j, t0s, t1s)[te_pos - t0s] - 0.5

    parts = [np.where(np.isfinite(get_col(k)), sgn * get_col(k), 0.0)
             for k, sgn in [('AMT20__rk', -1), ('ILLIQ20__rk', 1),
                            ('MAX20__rk', -1), ('IVOL60__rk', -1)]]
    comp = np.mean(np.stack(parts, 0), 0)
    sc = np.zeros((len(te_pos), N), dtype=np.float32)
    sc[te_valid] = comp[te_valid]
    preds['comp4'] = sc
    rec = M.evaluate(sc, te, meta, name='comp4')
    rows.append(rec)
    print(' ', rec, flush=True)
    rec = M.evaluate(pd.DataFrame(sc).ewm(halflife=2, min_periods=2).mean().to_numpy(),
                     te, meta, name='comp4_ew2')
    rows.append(rec)
    print(' ', rec, flush=True)

    dfX = pd.DataFrame(rows)
    dfX.to_csv('out_sprint_fe_stk_extra.csv', index=False)

    # ---- 年度拆分 ----
    # 单因子 -AMT20 / +ILLIQ20
    j = int(np.where(feats == 'AMT20__rk')[0][0])
    t0s, t1s = int(te_pos[0]), int(te_pos[-1]) + 1
    blk = meta['X'].read(j, t0s, t1s)[te_pos - t0s] - 0.5
    sc_amt = np.zeros((len(te_pos), N), dtype=np.float32)
    sc_amt[te_valid] = -np.where(np.isfinite(blk), blk, 0.0)[te_valid]
    j = int(np.where(feats == 'ILLIQ20__rk')[0][0])
    blk = meta['X'].read(j, t0s, t1s)[te_pos - t0s] - 0.5
    sc_ill = np.zeros((len(te_pos), N), dtype=np.float32)
    sc_ill[te_valid] = np.where(np.isfinite(blk), blk, 0.0)[te_valid]

    cands = {'-AMT20': sc_amt, '+ILLIQ20': sc_ill}
    if 'rk_et' in preds:
        cands['rk_et'] = preds['rk_et']
        cands['rk_et_ew2'] = pd.DataFrame(preds['rk_et']).ewm(halflife=2, min_periods=2).mean().to_numpy()
    # 从主实验加载 et / et_ew2
    z = np.load('stk_fe_preds.npz')
    et = z['te_et']
    cands['et'] = et
    cands['et_ew2'] = pd.DataFrame(et).ewm(halflife=2, min_periods=2).mean().to_numpy()
    cands['comp4'] = sc
    out = {}
    for k, v in cands.items():
        yr = yearly_ex(v, meta, te)
        out[k] = yr['ann']
        print(f'  yearly {k:12s}', yr['ann'].round(3).to_dict(), 't', yr['t'].round(2).to_dict(), flush=True)
    pd.DataFrame(out).round(4).to_csv('out_sprint_fe_stk_yearly.csv')
    print('done', f'[{time.time()-t0:.0f}s]', flush=True)


if __name__ == '__main__':
    main()
