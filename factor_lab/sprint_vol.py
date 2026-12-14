"""方向 8：成交额结构的新构造（避开已有 100 因子的定义）
------------------------------------------------------------
已有：VPS/VDS（放量/缩量日收益）、VELAST（收益-成交量弹性）、VMOM、AMT_SURGE、
      ON_VSHARE、VPDIV、VDS… 本轮只试没覆盖过的「结构」：
  AMT_HHI60    过去 60 日成交额前 5 大交易日的占比（资金集中度）
  AMT_WRET20   成交额加权收益 − 等权收益（大资金日收益溢价）
  VOL_CHASE60  收益对「次日成交额变化」的预测相关（量是否追涨）
  CLV20        收盘位置均值 (2C−H−L)/(H−L)（日内买盘强度）
  UP_AMT20     过去 20 日上涨日成交额占比（资金流向）
"""
from __future__ import annotations

import numpy as np
import pandas as pd
from numpy.lib.stride_tricks import sliding_window_view

from sprint_lib import Ctx, show


def amt_hhi(amount: pd.DataFrame, win: int = 60, topk: int = 5) -> pd.DataFrame:
    A = amount.to_numpy(dtype=np.float64)
    T, N = A.shape
    out = np.full((T, N), np.nan, dtype=np.float32)
    W = sliding_window_view(A, win, axis=0)  # (T-win+1, N, win)
    step = 128
    for i in range(0, W.shape[0], step):
        blk = W[i:i + step]
        s = np.nansum(blk, axis=2)
        top = np.nansum(np.partition(blk, win - topk, axis=2)[..., win - topk:], axis=2)
        out[i + win - 1:i + step + win - 1] = (top / np.where(s > 0, s, np.nan)).astype(np.float32)
    return pd.DataFrame(out, index=amount.index, columns=amount.columns)


def main():
    C = Ctx()
    P = C.P
    r = P.close.pct_change(fill_method=None)
    amt = P.amount
    vol = P.volume

    hhi = amt_hhi(amt, 60, 5)
    ret_w = (r * amt).rolling(20, min_periods=15).sum() / amt.rolling(20, min_periods=15).sum().replace(0, np.nan)
    wret = ret_w - r.rolling(20, min_periods=15).mean()
    damt = np.log(amt.replace(0, np.nan)).diff()
    chase = r.shift(1).rolling(60, min_periods=40).corr(damt)
    clv = ((P.close - P.low) - (P.high - P.close)) / (P.high - P.low).replace(0, np.nan)
    clv20 = clv.rolling(20, min_periods=15).mean()
    up_amt = amt.where(r > 0).rolling(20, min_periods=15).sum() / amt.rolling(20, min_periods=15).sum().replace(0, np.nan)

    rows = [
        C.eval('AMT_HHI60', hhi, 'O 量能结构', '60 日成交额前 5 日占比（资金集中度）'),
        C.eval('AMT_WRET20', wret, 'O 量能结构', '20 日成交额加权收益 − 等权收益'),
        C.eval('VOL_CHASE60', chase, 'O 量能结构', '昨日收益与今日成交额变化的 60 日相关（量追涨）'),
        C.eval('CLV20', clv20, 'O 量能结构', '收盘位置均值 (2C−H−L)/(H−L)'),
        C.eval('UP_AMT20', up_amt, 'O 量能结构', '上涨日成交额占比（20 日）'),
    ]
    D = C.commit(rows, 'vol')
    show(D)


if __name__ == '__main__':
    main()
