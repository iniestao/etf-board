"""arXiv 100 篇 · 第二轮：剩余 74 篇（23 no_data + 51 method）的补齐实验
=====================================================================
原则：能代理就用现有数据代理并如实标注；确实缺数据/纯理论的给出明确结论，
不硬造信号。评估口径完全复用 sprint_lib.Ctx（与第一轮 39 个信号一致）。

输出 out_sprint_arxiv2.csv 并 merge 进 sprint_ledger.csv（tag=arxiv2）。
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
GRP = P.group
rows, ran = [], set()


def add(rec):
    if rec is None:
        print('  [skip None]', flush=True)
        return
    rows.append(rec)
    ran.add(rec['id'])
    print(f"{rec['id']:20s} t_in={rec['t_in']:6.2f} t_out={rec['t_out']:6.2f} "
          f"net_out={rec['net_out']:7.3f} to={rec['to_out']:6.1f} "
          f"maxcorr={rec['maxcorr']} ({rec['top_corr']})", flush=True)


def rank_eval(name, F, family, desc, note=''):
    fr = group_rank(mask_valid(F, P), GRP, min_n=4)
    ic = ic_series(fr, ctx.fwd)
    m = (ic.index >= G.IS_WIN[0]) & (ic.index <= G.IS_WIN[1])
    s = ic[m].mean()
    Rr = fr if (np.isnan(s) or s >= 0) else 1 - fr
    return ctx.eval_rank(name, Rr, family, desc, note)


def xs_z(df):
    mu = df.mean(axis=1)
    sd = df.std(axis=1).replace(0, np.nan)
    return df.sub(mu, axis=0).div(sd, axis=0)


def roll_corr(a, b, w, minp=None):
    """向量化滚动相关（a、b 同形 DataFrame 或 Series 广播）。"""
    minp = minp or int(w * 0.7)
    if isinstance(b, pd.Series):
        b = pd.DataFrame({c: b for c in a.columns}, index=a.index)
    ma = a.rolling(w, min_periods=minp).mean()
    mb = b.rolling(w, min_periods=minp).mean()
    cov = (a * b).rolling(w, min_periods=minp).mean() - ma * mb
    va = (a * a).rolling(w, min_periods=minp).mean() - ma * ma
    vb = (b * b).rolling(w, min_periods=minp).mean() - mb * mb
    return cov / (np.sqrt(va * vb) + 1e-12)


def build_grid():
    mon = pd.date_range('2020-01-31', '2026-10-31', freq='ME')
    tdays = C.index
    grid = [tdays[tdays <= d][-1] for d in mon if (tdays <= d).any()]
    return sorted(set(grid))


# =====================================================================
# A. 微结构/趋势/动量（P2, P8, P11, P27, P30, P39, P42, P89, P91）
# =====================================================================
def block_trend():
    mom5 = C / C.shift(5) - 1
    mom20 = C / C.shift(20) - 1
    mom60 = C / C.shift(60) - 1
    vol60 = R.rolling(60, min_periods=40).std()
    mkt = R.mean(axis=1)

    # P2：tick size 微结构 —— 以价格水平代理相对 tick（低价 ETF 相对 tick 更大）
    add(ctx.eval('ARX2_TICK_TREND', xs_z(mom5) * xs_z(np.log(C.clip(lower=0.1))),
                 'arXiv2-微结构', '5 日动量 × log 价格（相对 tick 代理）：检验趋势是否只在高价(小相对tick)ETF有效', 'P2'))

    # P8：时空动量 —— 时序动量(TSMOM)与截面动量(CSMOM)排序等权
    tsmom60 = mom60 / (vol60 + 1e-4)
    r_cs = group_rank(mom60, GRP, min_n=4)
    r_ts = group_rank(tsmom60, GRP, min_n=4)
    add(rank_eval('ARX2_STMOM', 0.5 * r_cs + 0.5 * r_ts, 'arXiv2-动量',
                  '时空动量：截面 60 日动量 rank 与时间序列动量 rank 等权（单层网络线性化）', 'P8'))

    # P11：特质市场效应 —— 对市场等权收益回归后的残差时序动量
    resid = R.sub(mkt, axis=0)
    idio_ts = resid.rolling(120, min_periods=80).sum() / (resid.rolling(120, min_periods=80).std() + 1e-4)
    add(ctx.eval('ARX2_IDIO_TSMOM', idio_ts, 'arXiv2-时序动量',
                 '特质时序动量：120 日残差累计 / 残差波动（剔除市场后的 TSMOM）', 'P11'))

    # P42：L1/中值滤波趋势动量（中值滤波为 L1 趋势滤波的稳健近似）
    mf = C.rolling(21, min_periods=15).median()
    add(ctx.eval('ARX2_L1MOM', mf / mf.shift(20) - 1, 'arXiv2-动量',
                 '21 日中值滤波价格的 20 日动量（L1 滤波趋势的近似）', 'P42'))

    # P27：异常观测稳健性 —— 20 日中位数日收益替代均值
    add(ctx.eval('ARX2_MEDMOM20', R.rolling(20, min_periods=15).median() * 20, 'arXiv2-动量',
                 '20 日中位数日收益×20（异常值稳健动量）', 'P27'))

    # P89/P30：时变可预测性 —— 动量 × 一阶自相关状态
    ar1 = roll_corr(R, R.shift(1), 60)
    add(ctx.eval('ARX2_AR1MOM', xs_z(mom20) * xs_z(ar1), 'arXiv2-状态',
                 '20 日动量 × 60 日 AR(1)（正自相关时动量更强的交互）', 'P89/P30'))

    # P39/P91：状态切换 —— 市场上涨用动量、下跌用反转
    mkt20 = mkt.rolling(20, min_periods=15).sum()
    rm = group_rank(mom20, GRP, min_n=4)
    rr = group_rank(-mom5, GRP, min_n=4)
    cond = (mkt20 > 0).to_numpy()[:, None]
    S = pd.DataFrame(np.where(cond, rm.to_numpy(), rr.to_numpy()),
                     index=C.index, columns=C.columns)
    add(rank_eval('ARX2_REGIME_MOMREV', S, 'arXiv2-状态',
                  '市场 20 日涨跌切换：涨用 20 日动量，跌用 5 日反转', 'P39/P91'))

    # P15：收益衰减曲线残差（近 5 日相对 20 日线性衰减路径的偏离）
    decay = (C / C.shift(5) - 1) - (C / C.shift(20) - 1) / 4.0
    add(ctx.eval('ARX2_DECAY_RESID', decay, 'arXiv2-尾部',
                 '收益衰减残差：5 日收益 − 20 日收益/4（衰减曲线偏离）', 'P15'))


# =====================================================================
# B. 波动/尾部/分形/流动性（P36, P37, P38, P81, P90）
# =====================================================================
def block_vol():
    # P38：共同特质下尾因子 beta（横截面 10% 分位收益作为下尾共同因子）
    q10 = R.quantile(0.10, axis=1)
    q10d = pd.DataFrame({c: q10 for c in R.columns}, index=R.index)
    ma = R.rolling(120, min_periods=80).mean()
    mb = q10d.rolling(120, min_periods=80).mean()
    cov = (R * q10d).rolling(120, min_periods=80).mean() - ma * mb
    vb = (q10d * q10d).rolling(120, min_periods=80).mean() - mb * mb
    beta_tail = cov / (vb + 1e-10)
    add(ctx.eval('ARX2_QTAIL_BETA', beta_tail, 'arXiv2-尾部',
                 '对横截面 10% 分位收益（下尾共同因子）的 120 日 beta', 'P38'))

    # P37：IVOL 的共同成分 —— ETF IVOL 对全市场平均 IVOL 的 120 日 beta
    ivol = R.rolling(20, min_periods=15).std()
    civ = ivol.mean(axis=1)
    civd = pd.DataFrame({c: civ for c in R.columns}, index=R.index)
    ma2 = ivol.rolling(120, min_periods=80).mean()
    mb2 = civd.rolling(120, min_periods=80).mean()
    cov2 = (ivol * civd).rolling(120, min_periods=80).mean() - ma2 * mb2
    vb2 = (civd * civd).rolling(120, min_periods=80).mean() - mb2 * mb2
    add(ctx.eval('ARX2_IVOL_BETA', cov2 / (vb2 + 1e-12), 'arXiv2-波动',
                 'IVOL 对市场平均 IVOL 的 120 日 beta（IVOL 截面依赖）', 'P37'))

    # P90：多重分形谱宽代理（5/20 日尺度 q 阶矩的标度指数差）
    a1 = (R.abs().rolling(120, min_periods=80).apply(lambda x: np.mean(np.abs(x)) if np.isfinite(x).all() else np.nan, raw=True)
          if False else R.abs().rolling(120, min_periods=80).mean())
    r5 = (C / C.shift(5) - 1).abs()
    r20 = (C / C.shift(20) - 1).abs()
    def scale_exp(q):
        m5 = r5.pow(q).rolling(120, min_periods=80).mean()
        m20 = r20.pow(q).rolling(120, min_periods=80).mean()
        return np.log((m20 + 1e-12) / (m5 + 1e-12)) / np.log(4.0)
    width = scale_exp(-1.0) - scale_exp(1.0)
    add(ctx.eval('ARX2_MF_WIDTH', width.clip(-5, 5), 'arXiv2-分形',
                 '多重分形尺度谱宽代理：q=±1 的 5→20 日标度指数差（MF-DFA 简化）', 'P90'))

    # P81：随机波动率预测误差（简单 SV/OU 代理：20 日已实现波动相对 60 日慢波动的 surprise）
    v20 = R.rolling(20, min_periods=15).std()
    v60 = R.rolling(60, min_periods=40).std()
    surprise = np.log((v20 + 1e-5) / (v60.shift(1) + 1e-5))
    add(ctx.eval('ARX2_VOL_SURPRISE', surprise, 'arXiv2-波动',
                 '波动 surprise：log(20日波动 / 滞后60日波动)（SV 模型预测误差代理）', 'P81'))

    # P36：极端流动性下的流动性调整动量
    ill = (R.abs() / A.rolling(20, min_periods=15).mean().replace(0, np.nan)).rolling(20, min_periods=15).mean()
    mom20 = C / C.shift(20) - 1
    add(ctx.eval('ARX2_LIQADJ', xs_z(ill) * xs_z(mom20), 'arXiv2-流动性',
                 '流动性 × 动量交互（极端流动性下动量溢价的差异）', 'P36'))


# =====================================================================
# C. 异步/跨境 + 全球网络（P6, P44, P51, P95）
# =====================================================================
def block_cross():
    # P44：跨境 ETF 隔夜收益反转（异步市场代理）
    on5 = ON.rolling(5, min_periods=4).sum()
    xb = (GRP.reindex(C.columns) == 'cross_border').to_numpy()[None, :]
    mask = pd.DataFrame(np.broadcast_to(xb, C.shape), index=C.index, columns=C.columns)
    F = (-on5).where(mask, other=np.nan)
    add(rank_eval('ARX2_XB_ONREV', F, 'arXiv2-隔夜',
                  '跨境 ETF 5 日隔夜收益反转（异步 ADR 代理）', 'P44'))


def block_network():
    grid = build_grid()
    tdays = C.index
    mom5 = C / C.shift(5) - 1
    V = pd.DataFrame(np.nan, index=grid, columns=C.columns)
    for d in grid:
        i = tdays.get_loc(d)
        if i < 130:
            continue
        win = R.iloc[i - 119:i + 1]
        valid = win.columns[win.notna().sum() >= 80]
        if len(valid) < 30:
            continue
        X = win[valid].iloc[:-1]
        Y = win[valid].iloc[1:]
        Xz = (X - X.mean()) / (X.std().replace(0, np.nan) + 1e-12)
        Yz = (Y - Y.mean()) / (Y.std().replace(0, np.nan) + 1e-12)
        Cm = (Xz.T.to_numpy() @ Yz.to_numpy()) / max(len(X) - 1, 1)  # [leader i, follower j]
        np.fill_diagonal(Cm, -np.inf)
        m5 = mom5.iloc[i][valid].to_numpy()
        out = np.full(len(valid), np.nan)
        for j in range(len(valid)):
            col = Cm[:, j]
            ok = np.isfinite(col) & np.isfinite(m5)
            if ok.sum() < 10:
                continue
            idx = np.argsort(np.where(ok, col, -np.inf))[-10:]
            if np.all(col[idx] <= 0):
                continue
            out[j] = np.nanmean(m5[idx])
        V.loc[d, valid] = out
    rec = ctx.eval_periodic('ARX2_LEADLAG_NET', V, grid, 'arXiv2-网络',
                            '领先-滞后网络：过去 120 日 lag-1 相关最强的 10 个领先 ETF 的 5 日动量',
                            note='P6/P51/P95', min_n=30, group=None, ppy=12.0)
    add(rec)


# =====================================================================
# D. PCF 特征上的机器学习（P17/P67/P70）与月度图表检索（P20）
# =====================================================================
def load_pcf_panel():
    F = pd.read_csv(HERE / 'out_pcf_daily.csv', parse_dates=['date'], dtype={'code': str})
    imap = load_index_map()
    F['idx'] = F['code'].map(imap)
    F = F.dropna(subset=['idx'])
    return F


def block_ml_pcf():
    from sklearn.linear_model import Ridge, LogisticRegression
    from sklearn.cross_decomposition import PLSRegression
    F = load_pcf_panel()
    cols = ['BREADTH', 'BREADTH5', 'CS_UP', 'CS_MOM5', 'CS_MOM20', 'CS_DISP',
            'WIDE', 'CONC', 'TOP10', 'CS_R1', 'ETF_R1', 'TRACK', 'TRACK20', 'TRACK_D']
    cols = [c for c in cols if c in F.columns]
    piv = {}
    for c in cols:
        piv[c] = F.pivot_table(index='date', columns='idx', values=c).reindex(
            index=C.index, columns=C.columns).ffill(limit=10)
    grid = build_grid()
    tdays = C.index
    # 月度特征快照
    Xm, Ym = {}, {}
    for d in grid:
        arr = np.stack([piv[c].loc[d].to_numpy() for c in cols], axis=1)  # [N, K]
        Xm[d] = arr
    feats = np.stack([Xm[d] for d in grid])  # [T, N, K]
    codes = C.columns
    # 目标：下个月收益的截面 rank（0..1）
    Y = np.full((len(grid), len(codes)), np.nan)
    for t in range(len(grid) - 1):
        r = (C.loc[grid[t + 1]] / C.loc[grid[t]] - 1)
        r = r.reindex(codes).to_numpy(dtype=float)
        ok = np.isfinite(r)
        if ok.sum() < 30:
            continue
        rk = pd.Series(r).rank(pct=True).to_numpy()
        Y[t] = np.where(ok, rk, np.nan)

    for mode in ['RIDGE', 'LOGIT', 'PLS']:
        V = pd.DataFrame(np.nan, index=grid, columns=codes)
        for t in range(18, len(grid)):
            Xtr = feats[:t].reshape(-1, feats.shape[2])
            ytr = Y[:t].reshape(-1)
            ok = np.isfinite(ytr) & np.isfinite(Xtr).all(axis=1)
            if ok.sum() < 500:
                continue
            Xs, ys = Xtr[ok], ytr[ok]
            mu, sd = Xs.mean(axis=0), Xs.std(axis=0) + 1e-9
            Xn = (Xs - mu) / sd
            Xp = (feats[t] - mu) / sd
            okp = np.isfinite(Xp).all(axis=1)
            if okp.sum() < 20:
                continue
            Xp2 = Xp[okp]
            try:
                if mode == 'RIDGE':
                    m = Ridge(alpha=10.0).fit(Xn, ys)
                    s = m.predict(Xp2)
                elif mode == 'LOGIT':
                    yb = (ys >= 0.7).astype(int)
                    m = LogisticRegression(max_iter=300, C=0.5).fit(Xn, yb)
                    s = m.predict_proba(Xp2)[:, 1]
                else:
                    m = PLSRegression(n_components=2).fit(Xn, ys)
                    s = m.predict(Xp2).ravel()
            except Exception as e:
                continue
            row = np.full(len(codes), np.nan)
            row[np.where(okp)[0]] = s
            V.loc[grid[t]] = row
        rec = ctx.eval_periodic(f'ARX2_HOLD_{mode}', V, grid, 'arXiv2-ML',
                                f'PCF 持仓特征月度 {mode} 预测下月截面收益（walk-forward）',
                                note='P17/P67/P70', min_n=30, group=None, ppy=12.0)
        add(rec)


def block_chart_knn():
    """P20：历史价格形态近邻检索（每只 ETF 用过去 20 日收益形态找历史相似片段）。"""
    grid = build_grid()
    tdays = C.index
    Rn = R.to_numpy(dtype=np.float32)
    Cn = C.to_numpy(dtype=np.float32)
    T, N = Rn.shape
    V = pd.DataFrame(np.nan, index=grid, columns=C.columns)
    lookback, step, k = 20, 5, 20
    for d in grid:
        t = tdays.get_loc(d)
        if t < 260:
            continue
        # 历史窗口结束点：t-25 往前 750 个交易日，每 step 取一个
        ends = np.arange(t - 25, max(t - 25 - 750, lookback + 20), -step)
        for j in range(N):
            pat = Rn[t - lookback + 1:t + 1, j]
            if not np.isfinite(pat).all() or pat.std() < 1e-6:
                continue
            hist = np.stack([Rn[e - lookback + 1:e + 1, j] for e in ends])
            fwd = np.array([Cn[min(e + 20, T - 1), j] / Cn[e, j] - 1 for e in ends], dtype=np.float32)
            ok = np.isfinite(hist).all(axis=1) & np.isfinite(fwd)
            if ok.sum() < 30:
                continue
            H = hist[ok]
            H = (H - H.mean(axis=1, keepdims=True)) / (H.std(axis=1, keepdims=True) + 1e-6)
            p = (pat - pat.mean()) / (pat.std() + 1e-6)
            dist = ((H - p) ** 2).sum(axis=1)
            nn = np.argsort(dist)[:k]
            V.loc[d, C.columns[j]] = float(np.mean(fwd[ok][nn]))
    rec = ctx.eval_periodic('ARX2_CHART_KNN', V, grid, 'arXiv2-形态',
                            '20 日收益形态历史近邻(k=20)的后续 20 日收益（视觉检索的数值代理）',
                            note='P20', min_n=30, group=None, ppy=12.0)
    add(rec)


# =====================================================================
# E. 组合方法：已发表异象等权 / 有界回归组合（P49/P59/P60）
# =====================================================================
def block_combine():
    mom20 = C / C.shift(20) - 1
    rev5 = -(C / C.shift(5) - 1)
    lowvol = -R.rolling(60, min_periods=40).std()
    ill = -(R.abs() / A.rolling(20, min_periods=15).mean().replace(0, np.nan)).rolling(20, min_periods=15).mean()
    max20 = -R.rolling(20, min_periods=15).max()

    def gr(F):
        return group_rank(F, GRP, min_n=4)

    sigs = [gr(mom20), gr(rev5), gr(lowvol), gr(ill), gr(max20)]
    S = sum(s / 5.0 for s in sigs)  # 已是 0..1 rank 均值，方向为文献方向
    add(rank_eval('ARX2_EQCOMB', S, 'arXiv2-组合',
                  '经典异象等权组合：动量+反转+低波+非流动+低MAX（已发表异象/十亿alpha线性组合）', 'P49/P60'))

    # 有界回归（NNLS，权重≥0 且和=1）仅在 in 期拟合
    from scipy.optimize import nnls
    X = np.stack([s.to_numpy().ravel() for s in sigs], axis=1)
    y = ctx.fwd.to_numpy().ravel()
    dates = np.repeat(C.index.to_numpy(), len(C.columns))
    m_in = (dates >= np.datetime64(G.IS_WIN[0])) & (dates <= np.datetime64(G.IS_WIN[1]))
    ok = m_in & np.isfinite(X).all(axis=1) & np.isfinite(y)
    # 抽样加速
    idx = np.where(ok)[0][::5]
    w, _ = nnls(X[idx], y[idx])
    if w.sum() <= 0:
        w = np.ones(len(sigs)) / len(sigs)
    else:
        w = w / w.sum()
    print('  NNLS weights:', np.round(w, 3), flush=True)
    Sc = sum(w[i] * sigs[i] for i in range(len(sigs)))
    add(rank_eval('ARX2_BOUNDCOMB', Sc, 'arXiv2-组合',
                  f'有界回归(NNLS, in期拟合)组合 5 个经典信号，权重={np.round(w, 2).tolist()}', 'P59'))


def block_pca():
    """P25/P26/P87/P88：潜因子模型代理——过去 120 日 PCA 前 3 主成分残差的 20 日动量。"""
    grid = build_grid()
    tdays = C.index
    V = pd.DataFrame(np.nan, index=grid, columns=C.columns)
    for d in grid:
        i = tdays.get_loc(d)
        if i < 150:
            continue
        win = R.iloc[i - 120:i]
        valid = win.columns[win.notna().sum() >= 80]
        if len(valid) < 30:
            continue
        X = win[valid].fillna(0.0)
        X = (X - X.mean()) / (X.std() + 1e-9)
        _, _, Vt = np.linalg.svd(X.to_numpy(), full_matrices=False)
        B = Vt[:3]
        Rw = R.iloc[i - 19:i + 1][valid].fillna(0.0).to_numpy()
        resid = Rw - (Rw @ B.T) @ B
        sd = resid.std(axis=0) + 1e-6
        sig = resid.sum(axis=0) / sd
        row = np.full(len(C.columns), np.nan)
        pos = C.columns.get_indexer(valid)
        row[pos] = sig
        V.loc[d] = row
    rec = ctx.eval_periodic('ARX2_PCA_RESMOM', V, grid, 'arXiv2-因子模型',
                            '120 日 PCA 前 3 主成分残差的 20 日动量（潜因子模型代理）',
                            note='P25/P26/P87/P88', min_n=30, group=None, ppy=12.0)
    add(rec)


for fn in (block_trend, block_vol, block_cross, block_network,
           block_ml_pcf, block_chart_knn, block_combine, block_pca):
    print(f'\n== {fn.__name__} ==', flush=True)
    fn()

D = ctx.commit(rows, 'arxiv2')
print(f'\n写入 {len(rows)} 个信号 -> out_sprint_arxiv2.csv')
print(D[['id', 't_in', 't_out', 'net_out', 'to_out', 'be_out', 'maxcorr', 'top_corr']]
      .sort_values('t_out', ascending=False).to_string(index=False, float_format=lambda v: f'{v:.2f}'))
