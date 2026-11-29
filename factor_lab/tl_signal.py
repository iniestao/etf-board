#!/usr/bin/env python3
"""tl_signal：信号库（每个都对应一篇有出处的文献或公开策略）

全部信号统一成「仓位系数 β ∈ [0, BMAX]」，接口一致，可直接替换做对照：

  sma(n)          Faber (2007) 10 月均线。n=200 是 A 股常用的等价值。
  dual_ma(f,s)    金叉死叉（myinvestpilot MA1 用的 20/26）
  tsmom(n)        Moskowitz-Ooi-Pedersen (2012) 时序动量，单周期
  tsmom_vote()    MOP 的 1/3/6/12 月多周期投票（冲突时按多数）
  volscale()      Moreira-Muir (2017) 的中国修正版：**波动高时加仓**
                  —— 注意方向与美股相反，IRF 2020 证明 A 股滞后波动率正向预测收益
  downvol()       清华 (2020-24)：只对下行波动缩放，上行波动管理失效
  rsrs(N,M)       光大证券 (2017) 阻力支撑相对强度，右偏标准分 z·β·R²，±0.7 阈值

为什么 volscale 是「加仓」
-------------------------
《Volatility and returns: Evidence from China》(IRF 2020) 用 A 股因子数据证明：
滞后波动率**正向**预测未来收益，Moreira-Muir 的 vol-managed 组合被原组合张成
（无信息），而 volatility-scaled（高波动加仓）截距 +1~6%/年。
上一轮我照搬美股方向做「高波动减仓」，安慰剂分位 0%，不是实现错，是方向错。
"""
from __future__ import annotations

import numpy as np
import pandas as pd

BMAX = 1.0          # 单资产最大仓位（不加杠杆）


# ------------------------------------------------------------------ 趋势类
def sma(nav: pd.Series, n: int = 200) -> pd.Series:
    return (nav > nav.rolling(n, min_periods=max(5, n // 3)).mean()) \
        .astype(float).fillna(0.0) * BMAX


def dual_ma(nav: pd.Series, fast: int = 20, slow: int = 26) -> pd.Series:
    f = nav.rolling(fast, min_periods=max(3, fast // 2)).mean()
    s = nav.rolling(slow, min_periods=max(3, slow // 2)).mean()
    return (f > s).astype(float).fillna(0.0) * BMAX


def tsmom(nav: pd.Series, n: int = 252) -> pd.Series:
    return (nav > nav.shift(n)).astype(float).fillna(0.0) * BMAX


def tsmom_vote(nav, windows=(21, 63, 126, 252)):
    """MOP 多周期投票：各周期符号的均值 ∈ [0,1]，等于「几个周期看多」。

    对 DataFrame 输入也成立（逐列投），所以写成按元素相加而不是 concat+mean。
    """
    acc = None
    for w in windows:
        s = (nav > nav.shift(w)).astype(float)
        acc = s if acc is None else acc + s
    return (acc / len(windows)).fillna(0.0) * BMAX


def tsmom_scaled(nav: pd.Series, n: int = 126, win: int = 60) -> pd.Series:
    """MOP 官方版：sign(r) × (目标波动/已实现波动)，再做 0~1 截断。"""
    r = nav.pct_change(fill_method=None)
    vol = r.rolling(win, min_periods=win // 2).std() * np.sqrt(244)
    tgt = 0.15
    k = (tgt / vol.replace(0, np.nan)).clip(0, 1.0)
    sgn = (nav > nav.shift(n)).astype(float)
    return (sgn * k).fillna(0.0) * BMAX


# ------------------------------------------------------------------ 波动类
def volscale(ret: pd.Series, win: int = 20, cap: float = 1.0) -> pd.Series:
    """A 股修正版：β = σ_t / σ̄，高波动加仓（clip 到 [0,1]，不加杠杆）。"""
    v = ret.rolling(win, min_periods=win // 2).std()
    base = v.expanding(min_periods=250).median()
    b = (v / base.replace(0, np.nan)).clip(0, cap)
    return b.fillna(0.0) * BMAX


def downvol(ret: pd.Series, win: int = 20, cap: float = 1.0) -> pd.Series:
    """只对下行波动缩放：β = σ⁻_t / σ̄⁻。清华论文：下行有效、上行无效。"""
    neg = ret.where(ret < 0)
    v = neg.rolling(win, min_periods=max(3, win // 3)).std()
    base = v.expanding(min_periods=250).median()
    b = (base / v.replace(0, np.nan)).clip(0, cap)   # 下行波动大 → 减仓
    return b.fillna(0.0) * BMAX


def volinv(ret: pd.Series, win: int = 20, cap: float = 1.0) -> pd.Series:
    """美股原版（Moreira-Muir）：波动高时减仓。留作对照，预期在 A 股无效。"""
    v = ret.rolling(win, min_periods=win // 2).std()
    base = v.expanding(min_periods=250).median()
    b = (base / v.replace(0, np.nan)).clip(0, cap)
    return b.fillna(0.0) * BMAX


# ------------------------------------------------------------------ RSRS
def rsrs(high: pd.Series, low: pd.Series, N: int = 18, M: int = 600,
         right: bool = True) -> pd.Series:
    """光大证券 RSRS：N 日 high 对 low 做 OLS，斜率 β 再取 M 日标准分。

    right=True 用改良版「右偏标准分」= z × β × R²，抑制 β 大但拟合差的情况。
    """
    cov = low.rolling(N, min_periods=N).cov(high)
    var = low.rolling(N, min_periods=N).var()
    b = cov / var.replace(0, np.nan)
    m = b.rolling(M, min_periods=max(60, M // 6)).mean()
    s = b.rolling(M, min_periods=max(60, M // 6)).std()
    z = (b - m) / s.replace(0, np.nan)
    if right:
        corr = low.rolling(N, min_periods=N).corr(high)
        z = z * b * (corr ** 2)
    return (z > 0.7).astype(float).fillna(0.0) * BMAX


def rsrs_raw(high: pd.Series, low: pd.Series, N: int = 18, M: int = 600
             ) -> pd.Series:
    cov = low.rolling(N, min_periods=N).cov(high)
    var = low.rolling(N, min_periods=N).var()
    b = cov / var.replace(0, np.nan)
    m = b.rolling(M, min_periods=max(60, M // 6)).mean()
    s = b.rolling(M, min_periods=max(60, M // 6)).std()
    return ((b - m) / s.replace(0, np.nan)).fillna(0.0)


# ------------------------------------------------------------------ 组合
SIGNALS = {
    'SMA200': lambda px: sma(px, 200),
    'SMA120': lambda px: sma(px, 120),
    'MA20x60': lambda px: dual_ma(px, 20, 60),
    'MA20x26': lambda px: dual_ma(px, 20, 26),
    'TSMOM126': lambda px: tsmom(px, 126),
    'TSMOM252': lambda px: tsmom(px, 252),
    'TSvote': lambda px: tsmom_vote(px),
    'TSscaled': lambda px: tsmom_scaled(px),
    'VOLscale': lambda px: volscale(px.pct_change(fill_method=None)),
    'DOWNvol': lambda px: downvol(px.pct_change(fill_method=None)),
    'VOLinv': lambda px: volinv(px.pct_change(fill_method=None)),
}
