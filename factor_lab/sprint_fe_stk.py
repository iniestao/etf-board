"""第十五轮 · 个股版特征工程缓存：把第十四轮的「特征变换族」搬到 4300 只 A 股
==========================================================================
第十四轮在 473 条 ETF 指数面板上验证了灵均 Kaggle 复盘的三条主张
（特征工程 × 各种模型 × 异构融合）——结论是无信号。
但灵均竞赛本身就是 A 股个股短周期预测，而第四轮已证明个股横截面存在真实、
逐年同号的 alpha（AMT20 / MAX20 / LIMIT20）。这一轮把同一套流程搬到个股。

数据：stocks.db（close / close_adj / volume，2017-01 起，到 2026-11-05）
  - amount ≈ raw close × volume（成交额近似，与第四轮口径一致）
  - 无 OHLC：只用「不依赖 open/high/low」的 75 个 factors.py 因子，
    再加 2 个第四/五轮验证过的个股因子（AMT20、LIMIT20）= 77 个基础因子
  - 每个因子 × 7 个变换 = 539 个特征 + 4 个日历特征
  - 周频采样（每 5 个交易日），y = 未来 5 日收益的横截面 rank − 0.5
  - 可交易过滤：raw close ≥ 2、20 日成交额 ≥ 1e7、当日非涨跌停
    （创业板/科创板阈值 19.5%，其余 9.5%）

内存：容器限额 8GB。所以：
  - X 用 memmap 按 (F, T_w, N) 逐因子写入磁盘，不全部常驻内存
  - 最终产物：stk_fe_X.bin（float32，~3.5GB）+ stk_fe_meta.npz（y/fwd/valid/dates/cols/feats）
"""
from __future__ import annotations

import os
import sqlite3
import time
from pathlib import Path

import numpy as np
import pandas as pd

from panel import Panel
from factors import compute_all
from sprint_fe import build_feature_blocks
from evaluate import group_rank, forward_return

HERE = Path(__file__).parent
DB = HERE / 'stocks.db'
X_PATH = HERE / 'stk_fe_X.bin'
M_PATH = HERE / 'stk_fe_meta.npz'
START = '2017-01-01'
GRID_START = '2019-01-01'

PURE = ('MOM20|MOM60|MOM120|MOM250|MOM_12_1|REV5|REV10|RESMOM60|RESMOM120|VMOM|'
        'W52|W52LOW|FROG|PEERMOM|IVOL60|IVOL120|RV_RATIO|VOV|RUV|RSJ|RKURT|'
        'VOL_SKEW|VOL_PERSIST|MAX5|MAX20|MIN20|CRASHP|CVAR5|TAIL_ASYM|SKEW60|'
        'KURT60|DBETA|UBETA|ILLIQ20|ILLIQ60|ROLL_SPREAD|ZERO_RET|AMT_SURGE|'
        'AMT_TREND|TURN_20_250|TURN_STAB|LIQ_BETA|AMT_CV|IMPACT_ELAST|'
        'CORR_RV60|CORR_RV20|CORR_RA60|VWAPDEV20|VWAPDEV5|VPS|VDS|AMTRET|'
        'VPDIV|VELAST|VOL_ASYM|OBV_SLOPE|MDD60|MDD120|PE|NH60|NL60|UPDN_VOL|'
        'STREAK|RECOVERY|MA_SLOPE20|MA_SLOPE60|MA_ALIGN|AR1_20|AR1_60|VR5|VR20|'
        'HURST|TREND_R2|TREND_SLOPE|MR_SPEED').split('|')


def load_stk_panel():
    """stocks.db → Panel（open/high/low 用 close_adj 占位，仅纯量价因子会被使用）。"""
    t0 = time.time()
    con = sqlite3.connect(DB)
    d = pd.read_sql(
        f"select code,date,close,close_adj,volume from daily where date>='{START}'", con)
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
        return pd.DataFrame(m, index=dates, columns=codes)

    close_adj = mat('close_adj')
    raw = mat('close')
    vol = mat('volume')
    del d
    amount = (raw * vol).astype(np.float32)
    ret = close_adj.pct_change(fill_method=None)

    thr = np.where(codes.str[:2].isin(['30', '68']), 0.195, 0.095).astype(np.float32)
    limit_hit = ret.abs() >= pd.Series(thr, index=codes)
    tradable = (close_adj.notna() & (raw >= 2) & (amount >= 1e7) & (~limit_hit))

    P = Panel(open=close_adj, high=close_adj, low=close_adj, close=close_adj,
              volume=vol, amount=amount,
              meta=pd.DataFrame({'name': codes}, index=codes),
              group=pd.Series('stock', index=codes),
              idx_map=pd.Series(index=codes, dtype=object),
              tradable=tradable)
    print(f'个股面板 {close_adj.shape}  {dates[0].date()} ~ {dates[-1].date()}  '
          f'读取 {time.time()-t0:.0f}s', flush=True)
    return P


def mem_mb():
    try:
        with open('/sys/fs/cgroup/memory.current') as f:
            return round(int(f.read()) / 1e6)
    except Exception:
        return -1


def main():
    t0 = time.time()
    P = load_stk_panel()
    close = P.close
    dates, codes = close.index, close.columns
    T, N = close.shape

    start_i = int(dates.searchsorted(pd.Timestamp(GRID_START)))
    widx = np.arange(start_i, len(dates), 5)
    dates_w = dates[widx]
    Tw = len(dates_w)
    print('周频网格', Tw, dates_w[0].date(), '→', dates_w[-1].date(), flush=True)

    FMAX = (len(PURE) + 2) * 7 + 4
    tmp_path = HERE / 'stk_fe_X.tmp.npy'
    Xtmp = np.memmap(tmp_path, dtype='float32', mode='w+', shape=(FMAX, Tw, N))

    # 额外两个个股因子（第四/五轮验证过的强因子）
    ret = close.pct_change(fill_method=None)
    amt20 = np.log1p(P.amount.rolling(20, min_periods=15).mean()).astype(np.float32)
    thr = np.where(codes.str[:2].isin(['30', '68']), 0.195, 0.095).astype(np.float32)
    lim_up = (ret.to_numpy() > thr[None, :]).astype(np.float32)
    lim20 = (pd.DataFrame(lim_up, index=dates, columns=codes)
             .rolling(20, min_periods=15).sum().astype(np.float32))
    del ret, lim_up

    feats, keep = [], []

    def emit(name, f):
        nonlocal_j = len(feats)
        for tk, tf in build_feature_blocks(f, P).items():
            x = tf.iloc[widx].to_numpy(dtype=np.float32)
            cov = float(np.isfinite(x).mean())
            j = len(feats)
            Xtmp[j] = x
            feats.append(f'{name}__{tk}')
            keep.append(cov >= 0.15)
        return nonlocal_j

    names = list(PURE)
    for bi, nm in enumerate(names, 1):
        fs = compute_all(P, names=[nm], verbose=False)
        f = fs.get(nm)
        if f is None:
            f = pd.DataFrame(np.nan, index=dates, columns=codes, dtype=np.float32)
        emit(nm, f)
        del fs, f
        Xtmp.flush()
        if bi % 5 == 0:
            print(f'  {bi}/{len(names)}  feats={len(feats)}  '
                  f'{time.time()-t0:.0f}s  mem={mem_mb()}MB', flush=True)

    emit('AMT20', amt20)
    emit('LIMIT20', lim20)
    del amt20, lim20

    # 日历特征
    dt = pd.DatetimeIndex(dates_w)
    cal = np.stack([
        np.sin(2 * np.pi * dt.month.values / 12),
        np.cos(2 * np.pi * dt.month.values / 12),
        dt.dayofweek.values / 4.0,
        (dt.day.values - 1) / 30.0,
    ], axis=1).astype(np.float32)
    for k, cname in enumerate(['CAL_sinm', 'CAL_cosm', 'CAL_dow', 'CAL_dom']):
        Xtmp[len(feats)] = np.broadcast_to(cal[:, k:k + 1], (Tw, N)).astype(np.float32)
        feats.append(cname)
        keep.append(True)
    del Xtmp

    # 压缩掉覆盖率不足的列
    keep_idx = np.where(np.array(keep))[0]
    keep_feats = [feats[i] for i in keep_idx]
    Xout = np.memmap(X_PATH, dtype='float32', mode='w+', shape=(len(keep_idx), Tw, N))
    Xsrc = np.memmap(tmp_path, dtype='float32', mode='r', shape=(FMAX, Tw, N))
    for jn, jo in enumerate(keep_idx):
        Xout[jn] = Xsrc[jo]
    del Xout, Xsrc
    os.remove(tmp_path)

    # 标签与评估用数组
    fwd = forward_return(P)                     # close t+1 → t+6
    ok = P.tradable
    y_daily = group_rank(fwd.where(ok), P.group, min_n=4) - 0.5
    yw = y_daily.iloc[widx].to_numpy(dtype=np.float32)
    fwd_w = fwd.iloc[widx].to_numpy(dtype=np.float32)
    valid_w = (P.close.notna() & (P.amount > 5e6) & P.tradable).iloc[widx].to_numpy()
    np.savez(M_PATH, y=yw, fwd=fwd_w, valid=valid_w,
             dates=dates_w.values.astype('datetime64[D]'),
             cols=np.array(codes), feats=np.array(keep_feats), cal=cal)

    print('X', (len(keep_idx), Tw, N), 'feats', len(keep_feats),
          'y finite/row', round(float(np.isfinite(yw).sum(1).mean()), 0),
          'valid frac', round(float(valid_w.mean()), 3), flush=True)
    print('saved', X_PATH, f'{(X_PATH.stat().st_size/1e6):.0f}MB',
          'elapsed', round(time.time() - t0, 1), 's', flush=True)


if __name__ == '__main__':
    main()
