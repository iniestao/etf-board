"""第十五轮 · 个股版：特征工程 × 各种模型 × 异构融合（灵均 Kaggle 复盘落地 二）
==========================================================================
数据：sprint_fe_stk.py 产出的周频变换族面板（memmap 磁盘版 stk_fe_X.bin）
  X (F, T_w, 4348) = 77 个基础因子 × 7 个变换 + 4 日历（实得 525 列）
  meta：y = 未来 5 日收益横截面 rank − 0.5；fwd / valid 同周频网格
训练 2020-01..2023-12（in），检验 2024-01..2026-11（out）。只看 out。

与第十四轮（473 条 ETF 指数面板）逐项对照：
  A 特征工程消融：rk → +z → +时序 → +历史基线 → +日历
  B 各种模型：Ridge / XGBoost / HistGB / ExtraTrees / MLP
  C 异构融合：等权 rank 平均、2023 验证 IC 加权、预测平滑
  D 单因子基线 + 特征重要性

内存：cgroup 8GB（另有 ~2GB 其他进程常驻）→ 训练集 30% 抽样、
      检验集按 48 周分批抽取+预测、每批后 fadvise 丢页缓存。

口径：周频（每 5 交易日）、横截面 top20% 多头、相对全池等权基准，
      单边 15bp（与 stock_portfolio.py 一致），换手为周度成员变动比例年化。
"""
from __future__ import annotations

import gc
import os
import time

import numpy as np
import pandas as pd

from evaluate import ic_series, ic_stats

COST = 0.0015          # 单边，含佣金+印花税+冲击（同 stock_portfolio.py）
X_PATH = 'stk_fe_X.bin'
M_PATH = 'stk_fe_meta.npz'
SUB = 0.30             # 训练集抽样比例（检验集全量）
CHUNK_W = 48           # 检验集分批预测的周数


def mem_mb():
    try:
        with open('/sys/fs/cgroup/memory.current') as f:
            return round(int(f.read()) / 1e6)
    except Exception:
        return -1


def drop_cache(path):
    try:
        fd = os.open(path, os.O_RDONLY)
        os.posix_fadvise(fd, 0, 0, os.POSIX_FADV_DONTNEED)
        os.close(fd)
    except Exception as e:  # noqa: BLE001
        print('  drop_cache fail', e, flush=True)


# ------------------------------------------------------------------ 数据
def load_meta():
    z = np.load(M_PATH, allow_pickle=True)
    meta = dict(
        y=z['y'].astype(np.float32),
        fwd=z['fwd'],
        valid=z['valid'],
        dates=pd.DatetimeIndex(z['dates']),
        cols=z['cols'],
        feats=z['feats'],
        cal=z['cal'],
    )
    suf = np.array([f.split('__')[1] if '__' in f else 'cal' for f in meta['feats']])
    meta['suf'] = suf
    meta['cent'] = np.isin(suf, ['rk', 'lag20', 'ma20', 'ewm'])
    meta['X'] = RawX(X_PATH, len(meta['dates']), len(meta['cols']))
    return meta


class RawX:
    """按列 pread 读取 (F,T,N) float32 文件；不用 mmap，页缓存可被 fadvise 释放。"""

    def __init__(self, path, Tw, N):
        self.fd = os.open(path, os.O_RDONLY)
        self.Tw, self.N = Tw, N

    def read(self, j, t0, t1):
        off = (j * self.Tw + t0) * self.N * 4
        buf = os.pread(self.fd, (t1 - t0) * self.N * 4, off)
        return np.frombuffer(buf, dtype=np.float32).reshape(t1 - t0, self.N)

    def drop(self):
        os.posix_fadvise(self.fd, 0, 0, os.POSIX_FADV_DONTNEED)


def extract_ts(meta, ts, rowmask, cols_idx):
    """(F,T,N) memmap → (n_rows, n_cols) float32。ts 为绝对周位置数组。"""
    X = meta['X']
    t0, t1 = int(ts.min()), int(ts.max()) + 1
    loc = ts - t0
    flat = rowmask.reshape(-1)
    n = int(flat.sum())
    idx = np.asarray(cols_idx, dtype=int)
    out = np.empty((n, len(idx)), dtype=np.float32)
    cent = meta['cent']
    for k, j in enumerate(idx):
        blk = X.read(j, t0, t1)[loc].reshape(-1)[flat]
        if cent[j]:
            blk = blk - 0.5
        out[:, k] = np.where(np.isfinite(blk), blk, 0.0)
        if (k + 1) % 120 == 0:
            X.drop()
    return out


# ------------------------------------------------------------------ 评估
def evaluate(score, tmask, meta, name='', extra=None, topq=0.2) -> dict:
    """score (Tsub, N) 对齐 dates[tmask]；周频 topq 多头超额，单边 COST。"""
    dates = meta['dates'][tmask]
    valid = meta['valid'][tmask]
    fwd = meta['fwd'][tmask]
    cols = meta['cols']
    df = pd.DataFrame(score, index=dates, columns=cols).where(valid)
    fr = df.rank(axis=1, pct=True).where(df.notna().sum(axis=1) >= 4, np.nan)
    sel = fr >= (1 - topq)
    fw = pd.DataFrame(fwd, index=dates, columns=cols)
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


def predict_score(model, meta, pos, valid_rows, cols_idx, mname=None):
    """分批抽取+预测，返回 (len(pos), N) 的 score（无效格 = 0）。"""
    N = len(meta['cols'])
    out = np.zeros((len(pos), N), dtype=np.float32)
    for c0 in range(0, len(pos), CHUNK_W):
        c1 = min(c0 + CHUNK_W, len(pos))
        ts = pos[c0:c1]
        rm = valid_rows[c0:c1]
        Xc = extract_ts(meta, ts, rm, cols_idx)
        drop_cache(X_PATH)
        if mname in ('ridge', 'mlp'):
            mu, sd = model._mu_sd
            pr = model.predict((Xc - mu) / sd)
        else:
            pr = model.predict(Xc)
        o = out[c0:c1]
        o[rm] = pr
        del Xc, pr
    return out


# ------------------------------------------------------------------ 模型
def get_models(seed=0):
    import xgboost as xgb
    from sklearn.linear_model import Ridge
    from sklearn.ensemble import HistGradientBoostingRegressor, ExtraTreesRegressor
    from sklearn.neural_network import MLPRegressor
    return {
        'ridge': lambda: Ridge(alpha=300.0),
        'xgb': lambda: xgb.XGBRegressor(
            n_estimators=180, learning_rate=0.05, max_depth=4, subsample=0.8,
            colsample_bytree=0.4, min_child_weight=30, reg_lambda=2.0,
            tree_method='hist', n_jobs=32, random_state=seed, verbosity=0),
        'hgb': lambda: HistGradientBoostingRegressor(
            max_iter=150, learning_rate=0.05, max_leaf_nodes=31,
            min_samples_leaf=150, l2_regularization=1.0, random_state=seed),
        'et': lambda: ExtraTreesRegressor(
            n_estimators=80, max_depth=10, min_samples_leaf=50,
            max_features=0.15, n_jobs=32, random_state=seed),
        'mlp': lambda: MLPRegressor(
            hidden_layer_sizes=(64, 32), batch_size=2048, max_iter=12,
            learning_rate_init=1e-3, early_stopping=True, n_iter_no_change=3,
            validation_fraction=0.05, random_state=seed),
    }


def fit_model(mname, mk, Xtr, ytr):
    m = mk()
    if mname in ('ridge', 'mlp'):
        mu = Xtr.mean(axis=0)
        sd = Xtr.std(axis=0) + 1e-8
        Xs = (Xtr - mu) / sd
        m.fit(Xs, ytr)
        del Xs
        m._mu_sd = (mu, sd)
    else:
        m.fit(Xtr, ytr)
    return m


def main():
    t0 = time.time()
    drop_cache(X_PATH)
    meta = load_meta()
    y, dates, cols, feats, suf = meta['y'], meta['dates'], meta['cols'], meta['feats'], meta['suf']
    Tw, N = y.shape
    tr = (dates >= '2020-01-01') & (dates <= '2023-12-31')
    te = dates >= '2024-01-01'
    va = (dates >= '2023-01-01') & (dates <= '2023-12-31')
    trv = (dates >= '2020-01-01') & (dates <= '2022-12-31')
    all_idx = np.arange(len(feats))
    suf_idx = {s: np.where(suf == s)[0] for s in np.unique(suf)}
    rng = np.random.default_rng(0)
    sub = rng.random(y.shape) < SUB

    te_pos = np.where(te)[0]
    te_valid_rows = meta['valid'][te]
    va_pos = np.where(va)[0]
    va_valid_rows = meta['valid'][va]

    print('X', (len(feats), Tw, N), 'feats', len(feats), 'train周', int(tr.sum()),
          'test周', int(te.sum()), f'mem={mem_mb()}MB', flush=True)

    # ================= D1. 单因子基线 =================
    single_names = ['AMT20', 'MAX20', 'REV5', 'IVOL60', 'ILLIQ20', 'MOM20', 'VR20']  # LIMIT20 离散并列太多，pct-rank top20% 选不出（见注）
    rowsS = []
    for nm in single_names:
        key = f'{nm}__rk'
        if key not in list(feats):
            continue
        j = int(np.where(feats == key)[0][0])
        t0s, t1s = int(te_pos[0]), int(te_pos[-1]) + 1
        blk = meta['X'].read(j, t0s, t1s)[te_pos - t0s] - 0.5
        for sgn, tag in [(1, '+'), (-1, '-')]:
            sc = np.zeros((len(te_pos), N), dtype=np.float32)
            o = np.where(np.isfinite(blk), sgn * blk, 0.0)
            sc[te_valid_rows] = o[te_valid_rows]
            rec = evaluate(sc, te, meta, name=tag + nm)
            rec['base'] = nm
            rowsS.append(rec)
    dfS = pd.DataFrame(rowsS)
    best = dfS.sort_values('t', ascending=False).drop_duplicates(subset='base', keep='first')
    best = best.drop(columns=['base']).sort_values('net', ascending=False)
    best.to_csv('out_sprint_fe_stk_single.csv', index=False)
    print('D1 单因子基线:', best[['name', 'ann', 't', 'to', 'net', 'ic']].head(6).to_dict('records'),
          f'[{time.time()-t0:.0f}s]', flush=True)
    del rowsS, dfS, best

    # ================= A. 特征工程消融（HistGB 固定参数） =================
    tr_ok = np.isfinite(y[tr]) & sub[tr]
    ytr = y[tr][tr_ok]
    blocks_def = {
        'rk': ['rk'],
        '+z': ['rk', 'z'],
        '+ts': ['rk', 'z', 'd5', 'lag20', 'ma20', 'ewm'],
        '+hist': ['rk', 'z', 'd5', 'lag20', 'ma20', 'ewm', 'zh'],
        '+cal': ['rk', 'z', 'd5', 'lag20', 'ma20', 'ewm', 'zh', 'cal'],
    }
    rowsA = []
    for bname, blks in blocks_def.items():
        idx = np.concatenate([suf_idx[b] for b in blks])
        Xtr = extract_ts(meta, np.where(tr)[0], tr_ok, idx)
        drop_cache(X_PATH)
        m = get_models()['hgb']()
        m.fit(Xtr, ytr)
        del Xtr
        gc.collect()
        pred = predict_score(m, meta, te_pos, te_valid_rows, idx)
        del m
        gc.collect()
        rec = evaluate(pred, te, meta, name=bname, extra={'n_feat': len(idx)})
        rowsA.append(rec)
        print('  A', bname, rec, f'mem={mem_mb()}MB', f'[{time.time()-t0:.0f}s]', flush=True)
    pd.DataFrame(rowsA).to_csv('out_sprint_fe_stk_blocks.csv', index=False)

    # ================= B. 各种模型（全特征） =================
    Xtr = extract_ts(meta, np.where(tr)[0], tr_ok, all_idx)
    drop_cache(X_PATH)
    print('  train', Xtr.shape, f'mem={mem_mb()}MB', f'[{time.time()-t0:.0f}s]', flush=True)

    va_ok = np.isfinite(y[va])
    trv_ok = np.isfinite(y[trv]) & sub[trv]
    ytrv = y[trv][trv_ok]

    rowsB, preds_te, preds_va = [], {}, {}
    importances = None
    for mname, mk in get_models().items():
        t1 = time.time()
        m = fit_model(mname, mk, Xtr, ytr)
        p_te = predict_score(m, meta, te_pos, te_valid_rows, all_idx, mname=mname)
        preds_te[mname] = p_te
        if mname == 'xgb':
            importances = pd.Series(m.feature_importances_, index=feats)
        del m
        gc.collect()
        # 验证集：train 2020-2022 → 2023
        Xtr2 = extract_ts(meta, np.where(trv)[0], trv_ok, all_idx)
        m2 = fit_model(mname, mk, Xtr2, ytrv)
        del Xtr2
        gc.collect()
        p_va = predict_score(m2, meta, va_pos, va_valid_rows, all_idx, mname=mname)
        preds_va[mname] = p_va
        del m2
        gc.collect()
        rec = evaluate(p_te, te, meta, name=mname)
        rec['fit_s'] = round(time.time() - t1, 1)
        rec['val_t'] = evaluate(p_va, va, meta, name=mname + '_val2023')['t']
        rowsB.append(rec)
        print('  B', rec, f'mem={mem_mb()}MB', f'[{time.time()-t0:.0f}s]', flush=True)

    del Xtr
    gc.collect()
    np.savez_compressed('stk_fe_preds.npz',
                        **{f'te_{k}': v for k, v in preds_te.items()},
                        **{f'va_{k}': v for k, v in preds_va.items()},
                        te_dates=dates[te].values.astype('datetime64[D]'),
                        va_dates=dates[va].values.astype('datetime64[D]'))

    if importances is not None:
        imp = importances.sort_values(ascending=False)
        imp.to_csv('out_sprint_fe_stk_importance.csv', header=['gain'])
        keys = pd.Series(imp.index)
        key = keys.str.split('__').str[-1].where(keys.str.contains('__'), 'cal').to_numpy()
        imps = imp.groupby(key).sum()
        imps = (imps / imps.sum()).sort_values(ascending=False)
        print('  importance by suffix:', imps.round(3).to_dict(), flush=True)
        print('  top features:', imp.head(10).round(1).to_dict(), flush=True)

    # ================= C. 异构融合 =================
    def rankify(ps, tmask):
        out = {}
        dates_s = dates[tmask]
        for k, v in ps.items():
            df = pd.DataFrame(v, index=dates_s, columns=cols).where(meta['valid'][tmask])
            out[k] = df.rank(axis=1, pct=True).to_numpy()
        return out

    rte = rankify(preds_te, te)
    rva = rankify(preds_va, va)
    avg = np.nanmean(np.stack(list(rte.values()), axis=0), axis=0)
    rec = evaluate(np.nan_to_num(avg, nan=0.0), te, meta, name='ens_equal')
    rowsB.append(rec)
    print('  C ens_equal', rec, f'[{time.time()-t0:.0f}s]', flush=True)

    vics = {}
    for k, v in preds_va.items():
        df = pd.DataFrame(v, index=dates[va], columns=cols).where(meta['valid'][va])
        fr = df.rank(axis=1, pct=True)
        fw = pd.DataFrame(meta['fwd'][va], index=dates[va], columns=cols)
        ic = ic_series(fr, fw).dropna()
        vics[k] = max(float(ic.mean()), 0.0)
    print('  val IC', {k: round(v, 4) for k, v in vics.items()}, flush=True)
    tot = sum(vics.values())
    if tot > 0:
        wavg = np.zeros_like(avg)
        for k in rte:
            wavg += (vics[k] / tot) * rte[k]
        rec = evaluate(np.nan_to_num(wavg, nan=0.0), te, meta, name='ens_icw')
        rowsB.append(rec)
        print('  C ens_icw', rec, flush=True)

    def ew_smooth(p, hl=2.0):
        return pd.DataFrame(p).ewm(halflife=hl, min_periods=2).mean().to_numpy()

    for mname in list(preds_te):
        rec = evaluate(ew_smooth(preds_te[mname]), te, meta, name=mname + '_ew2')
        rowsB.append(rec)
        print('  C', rec, f'[{time.time()-t0:.0f}s]', flush=True)
    rte_ew = {}
    for k, v in preds_te.items():
        sc = ew_smooth(v)
        df = pd.DataFrame(sc, index=dates[te], columns=cols).where(meta['valid'][te])
        rte_ew[k] = df.rank(axis=1, pct=True).to_numpy()
    ens_ew = np.nan_to_num(np.nanmean(np.stack(list(rte_ew.values()), axis=0), axis=0), nan=0.0)
    rec = evaluate(ens_ew, te, meta, name='ens_equal_ew2')
    rowsB.append(rec)
    print('  C', rec, flush=True)

    keys = list(preds_te)
    sub_idx = np.arange(0, int(te.sum()), 4)
    M = np.stack([rte[k][sub_idx].ravel() for k in keys])
    C = np.zeros((len(keys), len(keys)))
    for i in range(len(keys)):
        for j in range(len(keys)):
            okm = np.isfinite(M[i]) & np.isfinite(M[j])
            C[i, j] = np.corrcoef(M[i][okm], M[j][okm])[0, 1] if okm.sum() > 100 else np.nan
    pd.DataFrame(C, index=keys, columns=keys).round(3).to_csv('out_sprint_fe_stk_modelcorr.csv')
    print('  model corr\n', pd.DataFrame(C, index=keys, columns=keys).round(2).to_string(), flush=True)

    # ================= D2. 最优模型的年度拆分 =================
    dfB = pd.DataFrame(rowsB)
    dfB.to_csv('out_sprint_fe_stk_models.csv', index=False)
    best_name = dfB.sort_values('net', ascending=False).iloc[0]['name']
    if best_name.endswith('_ew2'):
        sco = ew_smooth(preds_te[best_name[:-4]])
    elif best_name == 'ens_equal':
        sco = np.nan_to_num(avg, nan=0.0)
    elif best_name == 'ens_equal_ew2':
        sco = ens_ew
    elif best_name == 'ens_icw':
        sco = np.nan_to_num(wavg, nan=0.0)
    else:
        sco = preds_te[best_name]
    dfsc = pd.DataFrame(sco, index=dates[te], columns=cols).where(meta['valid'][te])
    fr = dfsc.rank(axis=1, pct=True)
    sel = fr >= 0.8
    fw = pd.DataFrame(meta['fwd'][te], index=dates[te], columns=cols)
    ex = (fw.where(sel).mean(axis=1) - fw.where(fr.notna()).mean(axis=1)) / 5.0
    yr = ex.groupby(ex.index.year).agg(['mean', 'std', 'count'])
    yr['ann'] = yr['mean'] * 244
    yr['t'] = yr['mean'] / yr['std'] * np.sqrt(yr['count'])
    yr[['ann', 't', 'count']].round(3).to_csv('out_sprint_fe_stk_yearly.csv')
    print('  yearly best', best_name, yr[['ann', 't']].round(3).to_dict('index'), flush=True)
    print('done', f'[{time.time()-t0:.0f}s]', flush=True)


if __name__ == '__main__':
    main()
