"""arXiv 100 篇因子论文：可落地的因子构造与统一评估
====================================================
只实现能在现有 ETF 面板（日线 OHLCV/成交额 + PCF 持仓 + 份额/PE/基差）上
复现或近似的信号；无法落地的在 arxiv_factor_map.csv 里标注原因。

每行结果写入 out_sprint_arxiv.csv 并 merge 进 sprint_ledger.csv（tag=arxiv）。
评估口径完全复用 sprint_lib.Ctx：EMA10、组内 rank、top20% 多头超额、
in=2020-2023 定方向、out=2024-2026 检验、5bp 单边成本、maxcorr 对 184 因子。
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path('/workspace/etf_board/factor_lab')
sys.path.insert(0, str(HERE))

import graph as G
from evaluate import group_rank, ic_series, mask_valid
from panel import load_index_map
from sprint_lib import Ctx

ctx = Ctx()
P = ctx.P
C, O, H, L, V, A = P.close, P.open, P.high, P.low, P.volume, P.amount
R = C.pct_change(fill_method=None)
ON = O / C.shift(1) - 1
ID = C / O - 1
GRP = P.group
rows, ran = [], set()


def rank_eval(name, F, family, desc, note=''):
    """不平滑、按 in 期 IC 符号翻向的 rank 评估（用于布尔/掩码类信号）。"""
    fr = group_rank(mask_valid(F, P), GRP, min_n=4)
    ic = ic_series(fr, ctx.fwd)
    m = (ic.index >= G.IS_WIN[0]) & (ic.index <= G.IS_WIN[1])
    s = ic[m].mean()
    Rr = fr if (np.isnan(s) or s >= 0) else 1 - fr
    return ctx.eval_rank(name, Rr, family, desc, note)


def add(rec):
    if rec is None:
        return
    rows.append(rec)
    ran.add(rec['id'])
    print(f"{rec['id']:18s} t_in={rec['t_in']:6.2f} t_out={rec['t_out']:6.2f} "
          f"net_out={rec['net_out']:7.3f} to={rec['to_out']:6.1f} "
          f"maxcorr={rec['maxcorr']} ({rec['top_corr']})", flush=True)


# =====================================================================
# 1) 隔夜/日内拆分与日线形态（论文 3/14/16/41/43/85）
# =====================================================================
def block_price_shape():
    add(ctx.eval('ARX_ON5', ON.rolling(5, min_periods=4).mean(), 'arXiv-价量',
                 '隔夜收益 5 日均值（4-Factor Overnight + Intraday Patterns）', 'P3/P43'))
    add(ctx.eval('ARX_ID20', ID.rolling(20, min_periods=15).mean(), 'arXiv-价量',
                 '日内收益 20 日均值（close/open）', 'P43'))
    lo = np.log(O / C.shift(1))
    lc = np.log(C / C.shift(1))
    share = lo.rolling(20, min_periods=15).sum() / lc.rolling(20, min_periods=15).sum().replace(0, np.nan)
    add(ctx.eval('ARX_ONSHARE20', share.clip(-3, 3), 'arXiv-价量',
                 '隔夜收益占 20 日总收益比重', 'P43'))
    rng = (H - L).replace(0, np.nan)
    low_sh = (np.minimum(O, C) - L) / rng
    up_sh = (H - np.maximum(O, C)) / rng
    body = (C - O) / rng
    add(ctx.eval('ARX_LOWSH20', low_sh.rolling(20, min_periods=15).mean(), 'arXiv-形态',
                 '下影线占比 20 日均值（K 线形态，Do Candlestick Charts Suffice）', 'P16'))
    add(ctx.eval('ARX_UPSH20', up_sh.rolling(20, min_periods=15).mean(), 'arXiv-形态',
                 '上影线占比 20 日均值', 'P16'))
    add(ctx.eval('ARX_BODY20', body.rolling(20, min_periods=15).mean(), 'arXiv-形态',
                 '实体占振幅比重 20 日均值（带方向）', 'P16'))
    add(ctx.eval('ARX_MAG5', R.abs().rolling(5, min_periods=4).mean(), 'arXiv-波动',
                 '5 日平均绝对收益（Bounce Has No Direction 的 magnitude 通道）', 'P85'))


# =====================================================================
# 2) 动量/回撤/风险调整族（论文 1/5/7/19/22/39/41/42/46）
# =====================================================================
def block_momentum():
    mom20 = C / C.shift(20) - 1
    mom60 = C / C.shift(60) - 1
    # 1) ulcer-index 调整动量
    dd60 = C / C.rolling(60, min_periods=40).max() - 1
    ulcer = (dd60 ** 2).rolling(60, min_periods=40).mean().pow(0.5)
    add(ctx.eval('ARX_ULCER_MOM', mom60 / (ulcer + 1e-4), 'arXiv-动量',
                 '60 日动量 / Ulcer 回撤指数（Maximum drawdown 替代指标）', 'P5'))
    # 2) 组内相对（idiosyncratic）5 日动量 / 60 日残差波动
    grp_m = R.T.groupby(GRP).transform('mean').T
    rel = R - grp_m
    add(ctx.eval('ARX_IMOM5_REL', rel.rolling(5, min_periods=4).sum() /
                 (rel.rolling(60, min_periods=40).std() + 1e-5), 'arXiv-动量',
                 '组内残差 5 日动量 / 残差波动（weekly idiosyncratic momentum）', 'P1'))
    # 3) 下行半方差
    down = R.clip(upper=0).pow(2).rolling(60, min_periods=40).mean().pow(0.5)
    add(ctx.eval('ARX_DOWNSIDE60', down, 'arXiv-波动',
                 '60 日下行半方差（低波异象拆解）', 'P7'))
    # 4) Calmar 动量：20 日动量 / 60 日最大回撤
    add(ctx.eval('ARX_CALMAR20', mom20 / (dd60.abs() + 0.01), 'arXiv-动量',
                 '20 日动量 / 60 日最大回撤（reward-risk momentum）', 'P19'))
    # 5) 价格上涨速度 × 成交质量（物理动量 p=mv）
    mass = np.log(A.rolling(20, min_periods=15).mean().clip(lower=1))
    add(ctx.eval('ARX_PMOM20', mom20 * mass, 'arXiv-动量',
                 '物理动量：20 日涨幅 × log 成交额（velocity × mass）', 'P41'))
    # 6) capital gains overhang：收盘相对 250 日成交量加权均价
    vw = A.rolling(250, min_periods=120).sum() / V.rolling(250, min_periods=120).sum().replace(0, np.nan)
    add(ctx.eval('ARX_CGO250', C / vw - 1, 'arXiv-行为',
                 'CGO：收盘 / 250 日 VWAP − 1（reference-dependent preferences）', 'P46'))
    # 7) 波动调整后的 60 日动量
    vol60 = R.rolling(60, min_periods=40).std()
    add(ctx.eval('ARX_SHRP_MOM', mom60 / (vol60 + 1e-5), 'arXiv-动量',
                 '60 日动量 / 60 日波动（风险调整动量）', 'P19'))


# =====================================================================
# 3) 漂移状态 / 过度反应 / 交互（论文 10/14/22/29/73）
# =====================================================================
def block_interaction():
    drift = (R > 0).rolling(63, min_periods=40).mean()
    add(ctx.eval('ARX_DRIFT63', drift, 'arXiv-状态',
                 '63 日上涨天数占比（drift regime）', 'P22'))
    rev5 = -(C / C.shift(5) - 1)
    qual = drift > 0.6
    add(rank_eval('ARX_DRIFT_REV', rev5.where(qual), 'arXiv-状态',
                  '漂移状态(>60% 上涨日)下的 5 日反转（Drift Regimes 因子）', 'P22'))
    surge = A.rolling(5, min_periods=4).mean() / A.rolling(60, min_periods=40).mean()
    add(rank_eval('ARX_OVERREACT', rev5.where(surge > 1.5), 'arXiv-行为',
                  '放量过度反应：成交额激增时的 5 日反转', 'P14'))

    # 排名交互：用已有因子原始值重新算组内 rank（不读取 wf_ex，避免方向污染）
    def gr(F):
        return group_rank(mask_valid(F, P), GRP, min_n=4)

    rm = gr(C / C.shift(20) - 1)
    rv = gr(-R.rolling(20, min_periods=15).std())
    rs = gr(-np.log(A.rolling(20, min_periods=15).mean().clip(lower=1)))
    add(rank_eval('ARX_AND_MOM_LV', np.minimum(rm, rv), 'arXiv-组合',
                  '布尔规则 AND：动量高 且 低波（min of ranks）', 'P10'))
    add(rank_eval('ARX_OR_MOM_LV', np.maximum(rm, rv), 'arXiv-组合',
                  '布尔规则 OR：动量高 或 低波（max of ranks）', 'P10'))
    add(rank_eval('ARX_HOMOM_VOL', rm * rv, 'arXiv-组合',
                  '高阶交互：动量 rank × 低波 rank', 'P29'))
    add(rank_eval('ARX_HOMOM_SIZE', rm * rs, 'arXiv-组合',
                  '高阶交互：动量 rank × 小规模 rank', 'P29'))
    # 等权多因子（论文 73 的 ensemble 思想，用 3 个正交流）
    rr = gr(rev5)
    add(rank_eval('ARX_ENS3', (rm + rv + rr) / 3.0, 'arXiv-组合',
                  '等权多因子：动量 + 低波 + 反转 rank 均值', 'P73'))


# =====================================================================
# 4) 流动性 / 规模 / 微结构（论文 4/34/56/92）
# =====================================================================
def block_liquidity():
    amt20 = A.rolling(20, min_periods=15).mean()
    add(ctx.eval('ARX_AMT_LOW20', np.log(amt20.clip(lower=1)), 'arXiv-流动性',
                 'log 20 日均成交额（dollar-turnover 规模，CMH 冷门端）', 'P4'))
    # 成交额波动
    add(ctx.eval('ARX_AMT_CV20', amt20.rolling(60, min_periods=40).std() /
                 amt20.rolling(60, min_periods=40).mean().replace(0, np.nan), 'arXiv-流动性',
                 '成交额波动率（volume volatility）', 'P34'))
    # Amihud + IVOL 残差化（论文 92）
    ill = (R.abs() / A.rolling(20, min_periods=15).mean().replace(0, np.nan)).rolling(20, min_periods=15).mean() * 1e6
    ivol = R.rolling(60, min_periods=40).std()
    x = np.log(ill.clip(lower=1e-6))
    xm = x.sub(x.mean(axis=1), axis=0)
    ym = ivol.sub(ivol.mean(axis=1), axis=0)
    beta = (xm * ym).sum(axis=1) / (xm ** 2).sum(axis=1).replace(0, np.nan)
    resid = ym.sub(xm.mul(beta, axis=0))
    add(ctx.eval('ARX_IVOL_RESID', resid, 'arXiv-波动',
                 'IVOL 对 log Amihud 横截面回归残差（流动性修正 IVOL）', 'P92'))
    # 换手调整：用成交额相对自身长期水平的偏离 20 日
    add(ctx.eval('ARX_AMT_DEV', amt20 / A.rolling(250, min_periods=120).mean().replace(0, np.nan), 'arXiv-流动性',
                 '20 日均成交额 / 250 日均成交额（流动性活跃度）', 'P56'))


# =====================================================================
# 5) 方差比 / 偏度 / 市场级离散度（论文 24/45/80/86/89）
# =====================================================================
def block_stat():
    r5 = C / C.shift(5) - 1
    r20 = C / C.shift(20) - 1
    var1 = R.rolling(60, min_periods=40).var()
    vr5 = r5.rolling(60, min_periods=40).var() / (5 * var1)
    vr20 = r20.rolling(60, min_periods=40).var() / (20 * var1)
    add(ctx.eval('ARX_VR_DIFF', (vr20 - vr5).clip(-5, 5), 'arXiv-记忆',
                 '方差比 VR20 − VR5（多尺度记忆差，Spectral Variance Ratio）', 'P80'))
    # 论文 P80 的 5 因子多记忆结构的核心：中间周期(20d)相对长周期(60d)的方差比差
    for h, w in [(60, 120), (60, 60), (60, 100), (60, 90)]:
        r_s = C / C.shift(20) - 1
        r_l = C / C.shift(h) - 1
        v1w = R.rolling(w, min_periods=int(w * 0.7)).var()
        va = r_s.rolling(w, min_periods=int(w * 0.7)).var() / (20 * v1w)
        vb = r_l.rolling(w, min_periods=int(w * 0.7)).var() / (h * v1w)
        add(ctx.eval(f'ARX_VR20_{h}_W{w}', (va - vb).clip(-5, 5), 'arXiv-记忆',
                     f'方差比 VR20 − VR{h}（{w} 日窗口）', 'P80'))
    add(ctx.eval('ARX_SKEW60', R.rolling(60, min_periods=40).skew(), 'arXiv-偏度',
                 '60 日已实现偏度（正偏度/彩票异象）', 'P45'))
    return r5


# =====================================================================
# 6) PCF 持仓聚合（论文 53/66 的 ETF 适配）
# =====================================================================
def block_pcf():
    F = pd.read_csv(HERE / 'out_pcf_daily.csv', parse_dates=['date'], dtype={'code': str})
    imap = load_index_map()
    F['idx'] = F['code'].map(imap)
    F = F.dropna(subset=['idx'])
    for fid, col, desc in [
        ('ARX_HOLD_BREADTH', 'BREADTH', '成分股站上 MA20 的加权比例'),
        ('ARX_HOLD_CSMOM20', 'CS_MOM20', '成分股加权 20 日动量'),
        ('ARX_HOLD_WIDE', 'WIDE', '加权动量 − 等权动量（大市值强弱）'),
        ('ARX_HOLD_CONC', 'CONC', '成分股权重 HHI（持仓集中度）'),
        ('ARX_HOLD_TRACK', 'TRACK', 'ETF 相对成分股加权组合的跟踪偏离'),
    ]:
        V0 = F.pivot_table(index='date', columns='idx', values=col).reindex(
            index=C.index, columns=C.columns).ffill(limit=10)
        add(ctx.eval(fid, V0, 'arXiv-持仓', desc, 'P66/PCF'))


# =====================================================================
# 7) 月度：网络动量（论文 50/95）与同月季节性（论文 0）
# =====================================================================
def block_monthly():
    # ---- 网络动量：120 日收益相关网络 top10 关联 ETF 的 20 日动量均值
    mon = pd.date_range('2020-01-31', '2026-10-31', freq='ME')
    tdays = C.index
    grid = [tdays[tdays <= d][-1] for d in mon if (tdays <= d).any()]
    grid = sorted(set(grid))
    mom20 = C / C.shift(20) - 1
    Vnet = pd.DataFrame(np.nan, index=grid, columns=C.columns)
    for d in grid:
        i = tdays.get_loc(d)
        if i < 130:
            continue
        win = R.iloc[i - 119:i + 1]
        valid = win.columns[win.notna().sum() >= 60]
        if len(valid) < 30:
            continue
        corr = win[valid].corr(min_periods=60).to_numpy()
        mrow = mom20.iloc[i][valid].to_numpy()
        out = np.full(len(valid), np.nan)
        for j in range(len(valid)):
            cj = corr[j].copy()
            cj[j] = -np.inf
            ok = np.isfinite(cj) & np.isfinite(mrow)
            if ok.sum() < 10:
                continue
            idx = np.argsort(np.where(ok, cj, -np.inf))[-10:]
            out[j] = np.nanmean(mrow[idx])
        Vnet.loc[d, valid] = out
    rec = ctx.eval_periodic('ARX_NETMOM', Vnet, grid, 'arXiv-网络',
                            '相关网络 top10 邻居的 20 日动量（network momentum）',
                            note='P50/P95', min_n=30, group=None, ppy=12.0)
    add(rec)

    # ---- 同月季节性：过去 3 年同月收益均值
    M = C.resample('ME').last()
    MR = M.pct_change(fill_method=None)
    idx = MR.index
    Vsea = pd.DataFrame(np.nan, index=idx, columns=C.columns)
    for k in range(36, len(idx)):
        same = [k - 12, k - 24, k - 36]
        vals = MR.iloc[same]
        Vsea.iloc[k] = vals.mean(axis=0, skipna=True)
    grid2 = [tdays[tdays <= d][-1] for d in idx if (tdays <= d).any()]
    # Vsea 行对应月末，改索引到交易日
    Vsea2 = Vsea.copy()
    Vsea2.index = grid2[:len(Vsea2)]
    rec2 = ctx.eval_periodic('ARX_SEASON3Y', Vsea2, sorted(set(grid2)), 'arXiv-日历',
                             '过去 3 年同月平均收益（seasonality factor）',
                             note='P0', min_n=30, group=None, ppy=12.0)
    add(rec2)


for fn in (block_price_shape, block_momentum, block_interaction,
           block_liquidity, block_stat, block_pcf, block_monthly):
    print(f'\n== {fn.__name__} ==', flush=True)
    fn()

D = ctx.commit(rows, 'arxiv')
print(f'\n写入 {len(rows)} 个信号 -> out_sprint_arxiv.csv')
print(D[['id', 't_in', 't_out', 'net_out', 'to_out', 'be_out', 'maxcorr', 'top_corr']]
      .sort_values('t_out', ascending=False).to_string(index=False, float_format=lambda v: f'{v:.2f}'))
