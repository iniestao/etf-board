"""第十四轮 · 特征工程数据层：把 201 个基础因子扩成「变换族」周频面板
==========================================================================
借鉴灵均 Kaggle 复盘（2026-06）的第一条结论：高分方案拼的是特征工程，
不是更复杂的模型。它对特征的分类正是四类：

  时序处理   Lag / Diff / Rolling / EWM
  截面处理   Rank / Z-score
  时间特征   月份、月初月末等日历
  历史基线   当前值相对自身历史的位置（zhist）

本脚本给每个基础因子（factors.py 的 100 个 + Alpha101 的 101 个）生成 7 个变换：
  rk    截面组内 rank（0..1）          —— 已有（sprint_ml 的旧口径）
  z     截面组内 z-score（winsor ±3）  —— 截面处理之二
  d5    5 日 rank 差（Diff）
  lag20 20 日前的 rank（Lag）
  ma20  20 日 rank 均值（Rolling）
  ewm   EMA(halflife=5) 的 rank（EWM）
  zh   (rk − 250日均值) / 250日std（历史基线）

周频采样：每 5 个交易日一个调仓日（短周期口径），
保存 X 形状 (T_w, N, F) float32 + y（下一段 5 日收益的组内 rank − 0.5）。

缓存：fe_cache.npz（首次约 2~4 分钟，之后直接读）。
"""
from __future__ import annotations

import time
from pathlib import Path

import numpy as np
import pandas as pd

from panel import load_universe
from factors import compute_all
from evaluate import mask_valid, group_rank, forward_return, smooth

HERE = Path(__file__).parent
CACHE = HERE / 'fe_cache.npz'


def _cross_z(f: pd.DataFrame, group: pd.Series) -> pd.DataFrame:
    """截面 z-score：按组减均值除标准差，截断 ±3。"""
    g = group.reindex(f.columns)
    codes = g.astype('category').cat.codes.to_numpy()
    vals = f.to_numpy(dtype=np.float32)
    out = np.full_like(vals, np.nan)
    for c in np.unique(codes):
        m = codes == c
        sub = vals[:, m]
        if sub.shape[1] < 2:
            continue
        mu = np.nanmean(sub, axis=1, keepdims=True)
        sd = np.nanstd(sub, axis=1, keepdims=True)
        z = (sub - mu) / np.where(sd > 0, sd, np.nan)
        out[:, m] = np.clip(z, -3, 3)
    return pd.DataFrame(out, index=f.index, columns=f.columns).astype(np.float32)


def build_feature_blocks(f: pd.DataFrame, P) -> dict[str, pd.DataFrame]:
    """一个基础因子 → 7 个变换（全部日频 T×N）。"""
    f = f.reindex(index=P.close.index, columns=P.close.columns)
    r = group_rank(mask_valid(f, P), P.group, min_n=4)       # 0..1 组内 rank
    out = {'rk': r}
    out['z'] = _cross_z(mask_valid(f, P), P.group)
    out['d5'] = r - r.shift(5)
    out['lag20'] = r.shift(20)
    out['ma20'] = r.rolling(20, min_periods=10).mean()
    out['ewm'] = r.ewm(halflife=5, min_periods=3).mean()
    mu = r.rolling(250, min_periods=120).mean()
    sd = r.rolling(250, min_periods=120).std()
    out['zh'] = (r - mu) / sd.replace(0, np.nan)
    return out


def load_base_factors(P) -> dict[str, pd.DataFrame]:
    """100 个 factors.py 因子 + 101 个 Alpha101（指数级 parquet）。"""
    fs = compute_all(P, verbose=False)
    a = pd.read_parquet(HERE / 'alpha101_index.parquet')
    fac, nm = a.columns.str.split('|').str[0], a.columns.str.split('|').str[1]
    out = {}
    for k in pd.unique(fac):
        sub = a.loc[:, fac == k]
        sub.columns = nm[fac == k]
        sub = sub.reindex(index=P.close.index, columns=P.close.columns)
        out[k] = sub.astype(np.float32)
    # factors.py 里重名的（不该有）加前缀避免覆盖
    for k, v in fs.items():
        out[k if k not in out else 'F_' + k] = v
    return out


def main():
    t0 = time.time()
    P = load_universe()
    print('面板', P.close.shape, P.date.min().date(), '→', P.date.max().date())
    base = load_base_factors(P)
    print('基础因子', len(base), '耗时', round(time.time() - t0, 1), 's')

    widx = np.arange(0, len(P.date), 5)
    dates_w = P.date[widx]
    cols = list(P.close.columns)

    feats, blocks = [], []
    for bi, (name, f) in enumerate(base.items(), 1):
        for tk, tf in build_feature_blocks(f, P).items():
            x = tf.iloc[widx].to_numpy(dtype=np.float32)
            cov = np.isfinite(x).mean()
            if cov < 0.15:                    # 覆盖率太低不要
                continue
            feats.append(f'{name}__{tk}')
            blocks.append(x)
        if bi % 20 == 0:
            print(f'  {bi}/{len(base)} → {len(feats)} 列，{time.time()-t0:.0f}s', flush=True)

    X = np.stack(blocks, axis=2)              # (T_w, N, F)
    fwd = forward_return(P)
    yw = (group_rank(fwd, P.group, min_n=4) - 0.5).iloc[widx].to_numpy(dtype=np.float32)

    # 时间特征（每个调仓日一个标量组，广播到全部标的）
    dt = pd.DatetimeIndex(dates_w)
    cal = np.stack([
        np.sin(2 * np.pi * dt.month.values / 12),
        np.cos(2 * np.pi * dt.month.values / 12),
        dt.dayofweek.values / 4.0,
        (dt.day.values - 1) / 30.0,
    ], axis=1).astype(np.float32)

    print('X', X.shape, 'y', yw.shape, 'feats', len(feats),
          'nan fraction', round(float(np.isfinite(X).mean()), 3))
    np.savez_compressed(CACHE, X=X, y=yw, dates=dates_w.values.astype('datetime64[D]'),
                        cols=np.array(cols), feats=np.array(feats), cal=cal)
    print('saved', CACHE, f'{(CACHE.stat().st_size/1e6):.0f}MB',
          'elapsed', round(time.time() - t0, 1), 's')


if __name__ == '__main__':
    main()
