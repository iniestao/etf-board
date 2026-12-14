"""方向 6：机器学习组合 201 个因子 —— 非线性到底能不能救
------------------------------------------------------------
问题：184 个单因子都过不了准入，但也许它们的「组合/非线性交互」能。
做法（严格 walk-forward）：
  - 特征：100 新因子 + 101 Alpha101，各自 EMA10 → mask → 组内 rank，月末截面
  - 标签：该月到下一月末的组内相对收益（组内 rank 0..1 中心化）
  - 训练：2020-01..2023-12（48 个月），测试：2024-01..2026-10（不参与调参）
  - 模型：Ridge（线性组合）与 HistGradientBoosting（非线性）
  - 组合：每期选预测分数 top20%，等权持有一个月；扣换手 5bp 单边
对比基准：等权全因子、MOM20、随机。
"""
from __future__ import annotations

import sys
import time

import numpy as np
import pandas as pd
from sklearn.linear_model import Ridge
from sklearn.ensemble import HistGradientBoostingRegressor

from pathlib import Path
from sprint_lib import Ctx
from factors import FACTORS, compute_all
from evaluate import smooth, group_rank, mask_valid

sys.path.insert(0, '/workspace/etf_board/alpha')
from alpha101 import Alpha101  # noqa: E402

COST = 0.0005


def main():
    C = Ctx()
    P = C.P
    # 月末交易日
    s = pd.Series(P.date, index=P.date)
    me = pd.DatetimeIndex(s.groupby([P.date.year, P.date.month]).last().values)
    me = me[(me >= '2019-12-31') & (me <= '2026-09-30')]
    nxt = {me[i]: me[i + 1] for i in range(len(me) - 1)}
    print('月末日期', len(me), me[0].date(), me[-1].date())

    # 特征矩阵（带缓存）
    t0 = time.time()
    cache = Path('sprint_ml_X.npz')
    if cache.exists():
        z = np.load(cache, allow_pickle=True)
        X = z['X']; used = list(z['used']); me = pd.DatetimeIndex(z['me'])
        Y = z['Y']; px = P.close.reindex(me)
        print('loaded cache', X.shape)
    else:
        fs = compute_all(P, verbose=False)
        data = dict(open=P.open, high=P.high, low=P.low, close=P.close,
                    volume=P.volume, amount=P.amount)
        A = Alpha101(data, P.group).compute_all()
        cols = list(FACTORS.keys()) + list(A.keys())
        X_blocks = []
        used = []
        for i, k in enumerate(cols, 1):
            f = fs[k] if k in fs else A[k]
            fr = group_rank(mask_valid(smooth(f, 10), P), P.group, min_n=4)
            x = fr.reindex(me).to_numpy(dtype=np.float32)
            if np.isfinite(x).mean() < 0.25:
                continue
            X_blocks.append(x)
            used.append(k)
            if i % 50 == 0:
                print(f'  features {i}/{len(cols)} elapsed {time.time()-t0:.0f}s', flush=True)
        X = np.stack(X_blocks, axis=2)
        print('X', X.shape, 'features used', len(used), 'elapsed', round(time.time() - t0, 1))
        px = P.close.reindex(me)
        Y = np.full((len(me) - 1, len(P.close.columns)), np.nan, dtype=np.float32)
        for i in range(len(me) - 1):
            r = (px.iloc[i + 1] / px.iloc[i] - 1).to_numpy()
            grp = P.group.reindex(P.close.columns).astype('category').cat.codes.to_numpy()
            out = np.full(len(r), np.nan)
            for g in np.unique(grp):
                m = (grp == g) & np.isfinite(r)
                if m.sum() >= 8:
                    out[m] = pd.Series(r[m]).rank(pct=True).to_numpy() - 0.5
            Y[i] = out
        np.savez_compressed(cache, X=X, used=np.array(used), me=me.values, Y=Y)
    Xd = X[:-1]  # 对齐 Y

    dates = me[:-1]
    tr = dates <= pd.Timestamp('2023-12-31')
    te = dates >= pd.Timestamp('2024-01-01')
    print('训练月', tr.sum(), '测试月', te.sum())

    def flatten(Xa, Ya):
        n_d, n_c, n_f = Xa.shape
        xa = Xa.reshape(-1, n_f)
        ya = Ya.reshape(-1)
        ok = np.isfinite(ya) & (np.isfinite(xa).mean(axis=1) >= 0.3)
        xa = np.where(np.isfinite(xa), xa, 0.5)
        return xa[ok], ya[ok]

    Xtr, ytr = flatten(Xd[tr], Y[tr])
    Xte, yte = flatten(Xd[te], Y[te])
    print('rows train/test', Xtr.shape, Xte.shape)

    # 时序标准化？特征已是 0..1 rank，直接中心化
    mu = Xtr.mean(axis=0)
    Xtr_c, Xte_c = Xtr - mu, Xte - mu

    models = {}
    t1 = time.time()
    ridge = Ridge(alpha=50.0)
    ridge.fit(Xtr_c, ytr)
    models['ridge'] = ridge
    print('ridge fit', round(time.time() - t1, 1))
    t1 = time.time()
    hgb = HistGradientBoostingRegressor(max_iter=250, learning_rate=0.04, max_depth=4,
                                        min_samples_leaf=400, l2_regularization=1.0,
                                        random_state=0)
    hgb.fit(Xtr, ytr)
    models['hgb'] = hgb
    print('hgb fit', round(time.time() - t1, 1))

    def score_portrait(pred, dates_sel):
        """pred: dict model -> (ndates, ncode) 预测；按 top20% 选，持有一个月。"""
        res = {}
        rows = []
        for m in list(pred) + ['equal_all']:
            prev = set()
            ex = []
            turns = []
            for i, d in enumerate(dates_sel):
                if m == 'equal_all':
                    sc = Xd[te][i].mean(axis=1)
                else:
                    sc = pred[m][i]
                valid = np.isfinite(Y[te][i])
                sc = np.where(valid, sc, -np.inf)
                n = valid.sum()
                if n < 30:
                    continue
                k = max(int(n * 0.2), 1)
                sel = set(np.argsort(sc)[-k:])
                idx_global = np.nonzero(te)[0][i]
                rr = (px.iloc[idx_global + 1] / px.iloc[idx_global] - 1).to_numpy()
                ok = np.isfinite(rr) & valid
                exr = rr[list(sel)].mean() - rr[ok].mean()
                turn = 1.0 if not prev else len(sel ^ prev) / len(sel)
                ex.append(exr)
                turns.append(turn)
                prev = sel
            ex = np.array(ex)
            turns = np.array(turns)
            ann = ex.mean() * 12
            to = turns.mean() * 12
            net = ann - to * 2 * COST
            t = ex.mean() / ex.std() * np.sqrt(len(ex)) if ex.std() > 0 else np.nan
            res[m] = dict(n=len(ex), ann=round(ann, 4), t=round(float(t), 2),
                          to=round(to, 1), net=round(net, 4),
                          be=round(ann / (2 * to) * 1e4, 1) if to > 0 else np.nan)
        return res

    # 对测试月预测
    te_idx = np.nonzero(te)[0]
    pred = {}
    for m, mod in models.items():
        ps = []
        for i in te_idx:
            xa = Xd[i]
            xa = np.where(np.isfinite(xa), xa, 0.5)
            ps.append(mod.predict(xa if m == 'hgb' else xa - mu))
        pred[m] = ps
    out = score_portrait(pred, dates[te])
    print('\n=== 测试期 2024-01..2026-09 ===')
    print(pd.DataFrame(out).T.to_string())
    # 特征重要性（ridge 系数绝对值）
    coef = pd.Series(ridge.coef_, index=used)
    print('\nRidge 绝对值前 15:')
    print(coef.abs().sort_values(ascending=False).head(15).round(3).to_string())
    pd.DataFrame(out).T.to_csv('out_sprint_ml.csv')


if __name__ == '__main__':
    main()
