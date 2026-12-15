"""第十四轮 · 特征工程 × 各种模型 × 异构融合（灵均 Kaggle 复盘落地）
==========================================================================
数据：sprint_fe.py 产出的周频变换族面板 fe_cache.npz
  X (410, 473, 1369)  = 199 个基础因子 × 7 个变换（rk/z/d5/lag20/ma20/ewm/zh）
  y (410, 473)        = 未来 5 个交易日组内 rank − 0.5
  cal (410, 4)        = 月份 sin/cos、星期、月内日

训练 2020-01..2023-12（in），检验 2024-01..2026-11（out）。只看 out。
评估与 sprint_lib/Ctx 同口径：组内 rank、top20% 多头、扣双边 5bp、年化换手。

三块实验：
  A 特征工程消融：rk → +z → +时序(rk/z/d5/lag20/ma20/ewm) → +历史基线(zh) → +日历
  B 各种模型：Ridge / XGBoost / HistGB / ExtraTrees / MLP（+ 序列 GRU，可选）
  C 异构融合：各模型预测转组内 rank 等权平均；efficient 按 2023 验证 IC 加权

输出：out_sprint_fe_blocks.csv  out_sprint_fe_models.csv
"""
from __future__ import annotations

import time

import numpy as np
import pandas as pd

from panel import load_universe
from evaluate import mask_valid, group_rank, forward_return, ic_series, ic_stats

COST = 0.0005
HERE_FE = 'fe_cache.npz'


# ------------------------------------------------------------------ 评估
def evaluate(score: np.ndarray, dates_sel, P, fwd, name='', extra=None) -> dict:
    """score (nt, N) → 与 Ctx.eval 同口径的 out 指标（但周频调仓）。"""
    df = pd.DataFrame(score, index=dates_sel, columns=P.close.columns)
    valid = (P.close.notna() & (P.amount > 5e6) & P.tradable).reindex(dates_sel)
    df = df.where(valid)
    fr = group_rank(df, P.group, min_n=4)
    sel = fr >= 0.8
    fw = fwd.reindex(dates_sel)
    long_r = fw.where(sel).mean(axis=1)
    all_r = fw.where(fr.notna()).mean(axis=1)
    ex = (long_r - all_r) / 5.0
    ann = float(ex.mean() * 244)
    t = float(ex.mean() / ex.std() * np.sqrt(len(ex))) if ex.std() > 0 else np.nan
    sel_b = sel.fillna(False)
    to_t = sel_b.ne(sel_b.shift(1)).sum(axis=1) / sel_b.sum(axis=1).replace(0, np.nan)
    to_t.iloc[0] = 1.0
    to_ann = float(to_t.mean() * 244 / 5)
    net = ann - to_ann * 2 * COST
    be = ann / (2 * to_ann) * 1e4 if to_ann > 0 else np.nan
    ic = ic_series(fr, fw).dropna()
    st = ic_stats(ic)
    rec = dict(name=name, n=int(len(ex)), ann=round(ann, 4), t=round(t, 2),
               to=round(to_ann, 1), net=round(net, 4),
               be=round(float(be), 1) if np.isfinite(be) else np.nan,
               ic=round(float(st['ic']), 4), t_ic=round(float(st['t']), 2))
    if extra:
        rec.update(extra)
    return rec


# ------------------------------------------------------------------ 数据
def load_all():
    z = np.load(HERE_FE, allow_pickle=True)
    X = z['X'].astype(np.float32, copy=True)
    y = z['y'].astype(np.float32)
    dates = pd.DatetimeIndex(z['dates'])
    cols = z['cols']
    feats = z['feats']
    cal = z['cal']
    suf = np.array([f.split('__')[1] for f in feats])
    # 中心化：0..1 的 rank 类减 0.5，其余（z/d5/zh）本来就在 0 附近
    cent = np.where(np.isin(suf, ['rk', 'lag20', 'ma20', 'ewm']), 0.5, 0.0).astype(np.float32)
    X -= cent[None, None, :]
    X[~np.isfinite(X)] = 0.0
    return X, y, dates, cols, feats, cal, suf


def block_cols(suf, blocks):
    """blocks: list of suffix names → column indices"""
    m = np.zeros(len(suf), dtype=bool)
    for b in blocks:
        if b == 'cal':
            continue
        m |= (suf == b)
    return np.where(m)[0]


def add_cal(X, cal, dates_sel_mask):
    """把 4 个日历标量广播到每只标的（返回拼接后的 X）"""
    c = cal[dates_sel_mask][:, None, :]
    return np.concatenate([X, np.broadcast_to(c, (X.shape[0], X.shape[1], c.shape[2]))], axis=2)


def rows_of(X, y):
    ok = np.isfinite(y)
    return X[ok], y[ok]


# ------------------------------------------------------------------ 模型
def get_models(seed=0):
    import xgboost as xgb
    from sklearn.linear_model import Ridge
    from sklearn.ensemble import HistGradientBoostingRegressor, ExtraTreesRegressor
    from sklearn.neural_network import MLPRegressor
    return {
        'ridge': lambda: Ridge(alpha=300.0),
        'xgb': lambda: xgb.XGBRegressor(
            n_estimators=250, learning_rate=0.05, max_depth=4, subsample=0.8,
            colsample_bytree=0.4, min_child_weight=30, reg_lambda=2.0,
            tree_method='hist', n_jobs=32, random_state=seed, verbosity=0),
        'hgb': lambda: HistGradientBoostingRegressor(
            max_iter=250, learning_rate=0.05, max_leaf_nodes=31,
            min_samples_leaf=100, l2_regularization=1.0, random_state=seed),
        'et': lambda: ExtraTreesRegressor(
            n_estimators=150, max_depth=10, min_samples_leaf=30,
            max_features=0.15, n_jobs=32, random_state=seed),
        'mlp': lambda: MLPRegressor(
            hidden_layer_sizes=(64, 32), batch_size=1024, max_iter=25,
            learning_rate_init=1e-3, early_stopping=True, n_iter_no_change=4,
            validation_fraction=0.1, random_state=seed),
    }


def fit_one(mname, mk, Xtr, ytr, Xte):
    """线性/神经网络先标准化（参数只用 train），树模型直接用。"""
    m = mk()
    if mname in ('ridge', 'mlp'):
        mu = Xtr.mean(axis=0)
        sd = Xtr.std(axis=0) + 1e-8
        m.fit((Xtr - mu) / sd, ytr)
        p = m.predict((Xte - mu) / sd)
    else:
        m.fit(Xtr, ytr)
        p = m.predict(Xte)
    return m, p


def main():
    t0 = time.time()
    X, y, dates, cols, feats, cal, suf = load_all()
    P = load_universe()
    fwd = forward_return(P)
    tr = (dates >= '2020-01-01') & (dates <= '2023-12-31')
    te = dates >= '2024-01-01'
    va = (dates >= '2023-01-01') & (dates <= '2023-12-31')
    trv = (dates >= '2020-01-01') & (dates <= '2022-12-31')
    print('X', X.shape, 'train', tr.sum(), 'val', va.sum(), 'test', te.sum())

    te_dates = dates[te]

    # ================= A. 特征工程消融（HistGB 固定参数） =================
    blocks_def = {
        'rk': ['rk'],
        '+z': ['rk', 'z'],
        '+ts': ['rk', 'z', 'd5', 'lag20', 'ma20', 'ewm'],
        '+hist': ['rk', 'z', 'd5', 'lag20', 'ma20', 'ewm', 'zh'],
    }
    rowsA = []
    for bname, blks in blocks_def.items():
        idx = block_cols(suf, blks)
        Xtr, ytr = rows_of(X[tr][:, :, idx], y[tr])
        Xte = X[te][:, :, idx]
        m = get_models()['hgb']()
        m.fit(Xtr, ytr)
        pred = m.predict(Xte.reshape(-1, Xte.shape[2])).reshape(len(te_dates), -1)
        rec = evaluate(pred, te_dates, P, fwd, name=bname, extra={'n_feat': len(idx)})
        rowsA.append(rec)
        print('  A', bname, rec, f'[{time.time()-t0:.0f}s]', flush=True)
    # + 日历
    idx = block_cols(suf, blocks_def['+hist'])
    Xall = add_cal(X, cal, slice(None))
    Xtr, ytr = rows_of(Xall[tr][:, :, list(idx) + [X.shape[2] + i for i in range(4)]], y[tr])
    Xte = Xall[te][:, :, list(idx) + [X.shape[2] + i for i in range(4)]]
    m = get_models()['hgb']().fit(Xtr, ytr)
    pred = m.predict(Xte.reshape(-1, Xte.shape[2])).reshape(len(te_dates), -1)
    rec = evaluate(pred, te_dates, P, fwd, name='+cal', extra={'n_feat': Xte.shape[2]})
    rowsA.append(rec)
    print('  A', 'cal', rec, flush=True)
    pd.DataFrame(rowsA).to_csv('out_sprint_fe_blocks.csv', index=False)

    # ================= B. 各种模型（全特征） =================
    idx = block_cols(suf, blocks_def['+hist'])
    Xtr, ytr = rows_of(X[tr][:, :, idx], y[tr])
    Xte = X[te][:, :, idx]
    # 验证集（2023 作为 in-period holdout）：train 2020-2022 拟合 → 预测 2023
    Xtr2, ytr2 = rows_of(X[trv][:, :, idx], y[trv])
    Xva = X[va][:, :, idx]
    va_dates = dates[va]

    rowsB = []
    preds_te, preds_va = {}, {}
    for mname, mk in get_models().items():
        t1 = time.time()
        _, p_te = fit_one(mname, mk, Xtr, ytr, Xte.reshape(-1, Xte.shape[2]))
        _, p_va = fit_one(mname, mk, Xtr2, ytr2, Xva.reshape(-1, Xva.shape[2]))
        p_te = p_te.reshape(len(te_dates), -1)
        p_va = p_va.reshape(len(va_dates), -1)
        preds_te[mname] = p_te
        preds_va[mname] = p_va
        rec = evaluate(p_te, te_dates, P, fwd, name=mname)
        rec['fit_s'] = round(time.time() - t1, 1)
        rowsB.append(rec)
        va_rec = evaluate(p_va, va_dates, P, fwd, name=mname + '_val2023')
        print('  B', rec, '| val t', va_rec['t'], f'[{time.time()-t0:.0f}s]', flush=True)

    np.savez_compressed('fe_preds.npz', **{f'te_{k}': v for k, v in preds_te.items()},
                        **{f'va_{k}': v for k, v in preds_va.items()},
                        te_dates=te_dates.values.astype('datetime64[D]'),
                        va_dates=va_dates.values.astype('datetime64[D]'))

    # ================= C. 异构融合 =================
    # C1 等权 rank 平均
    def rankify(ps, dsel):
        out = {}
        for k, v in ps.items():
            df = pd.DataFrame(v, index=dsel, columns=P.close.columns)
            out[k] = group_rank(df, P.group, min_n=4).to_numpy()
        return out

    rte = rankify(preds_te, te_dates)
    rva = rankify(preds_va, va_dates)
    avg = np.nanmean(np.stack(list(rte.values()), axis=0), axis=0)
    rec = evaluate(np.nan_to_num(avg, nan=0.0), te_dates, P, fwd, name='ens_equal')
    rowsB.append(rec)
    print('  C ens_equal', rec, flush=True)

    # C2 用 2023 验证 IC 加权（只从 in 期选权重）
    vics = {}
    for k, v in preds_va.items():
        df = pd.DataFrame(v, index=va_dates, columns=P.close.columns)
        fr = group_rank(df, P.group, min_n=4)
        ic = ic_series(fr, fwd.reindex(va_dates)).dropna()
        vics[k] = max(float(ic.mean()), 0.0)
    print('  val IC', {k: round(v, 4) for k, v in vics.items()})
    tot = sum(vics.values())
    if tot > 0:
        wavg = np.zeros_like(avg)
        for k in rte:
            wavg += (vics[k] / tot) * rte[k]
        rec = evaluate(np.nan_to_num(wavg, nan=0.0), te_dates, P, fwd, name='ens_icw')
        rowsB.append(rec)
        print('  C ens_icw', rec, flush=True)

    # C4 预测平滑（对应单因子评估的 EMA10 平滑）：周频用 halflife=2 周 ≈ 10 个交易日
    def ew_smooth(p, hl=2.0):
        df = pd.DataFrame(p, index=None)
        return df.ewm(halflife=hl, min_periods=2).mean().to_numpy()

    for mname in list(preds_te):
        rec = evaluate(ew_smooth(preds_te[mname]), te_dates, P, fwd, name=mname + '_ew2')
        rowsB.append(rec)
        print('  C', rec, flush=True)
    # 平滑后的等权 rank 融合
    rte_ew = {k: rankify({k: ew_smooth(v)}, te_dates)[k] for k, v in preds_te.items()}
    ens_ew = np.nan_to_num(np.nanmean(np.stack(list(rte_ew.values()), axis=0), axis=0), nan=0.0)
    rec = evaluate(ens_ew, te_dates, P, fwd, name='ens_equal_ew2')
    rowsB.append(rec)
    print('  C', rec, flush=True)

    # C3 两两相关（out 期日度分数 spearman 均值）
    keys = list(rte)
    corr = pd.DataFrame(index=keys, columns=keys, dtype=float)
    for i in keys:
        for j in keys:
            cs = []
            for t in range(len(te_dates)):
                a, b = rte[i][t], rte[j][t]
                ok = np.isfinite(a) & np.isfinite(b)
                if ok.sum() > 20:
                    cs.append(pd.Series(a[ok]).corr(pd.Series(b[ok]), method='spearman'))
            corr.loc[i, j] = round(float(np.nanmean(cs)), 3)
    corr.to_csv('out_sprint_fe_modelcorr.csv')
    print(corr.to_string())

    D = pd.DataFrame(rowsB)
    D.to_csv('out_sprint_fe_models.csv', index=False)
    print('\n== models ==')
    print(D[['name', 'ann', 't', 'to', 'net', 'be', 'ic', 't_ic']].to_string(index=False))
    print('elapsed', round(time.time() - t0, 1))


if __name__ == '__main__':
    main()
