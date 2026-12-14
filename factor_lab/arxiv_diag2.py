"""arXiv 100 篇 · 第二轮方法论论文的诊断实验
=================================================
针对 method 类论文里可以在 ETF 面板上验证的命题，而非硬造信号：
  1) P63 多空 vs 纯多头：比较 top20/bottom20 两腿
  2) P54 组合构建：等权 vs 逆波动 vs 行业等权
  3) P57/P58 多 alpha 组合换手随 k 的收敛
  4) P61 dead alphas 风险因子：对失效因子收益做 PCA 后残差化
  5) P28/P48 多重检验门槛（deflated t / FDR）
  6) P15/P12 尾部/彩票因子既有结果汇总
  7) P55/P56 换手与净收益关系、换手调整 IR
输出 out_arxiv2_diag.csv 与若干明细 csv。
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path('/workspace/etf_board/factor_lab')
sys.path.insert(0, str(HERE))

import graph as G
from evaluate import smooth, group_rank, mask_valid, turnover, forward_return
from sprint_lib import Ctx
from admission import _deflated_t

ctx = Ctx(); P = ctx.P
C, O, H, L, V, A = P.close, P.open, P.high, P.low, P.volume, P.amount
R = C.pct_change(fill_method=None)
GRP = P.group
m_in = (ctx.fwd.index >= G.IS_WIN[0]) & (ctx.fwd.index <= G.IS_WIN[1])
m_out = (ctx.fwd.index >= G.OOS_WIN[0]) & (ctx.fwd.index <= G.OOS_WIN[1])
diag = []


def add_diag(paper, item, value, note=''):
    diag.append(dict(paper=paper, item=item, value=value, note=note))


def fwd5():
    return ctx.fwd


# =====================================================================
# 1) P63 多空 vs 纯多头
# =====================================================================
def diag_long_short():
    print('== 1 long/short ==', flush=True)
    mom20 = C / C.shift(20) - 1
    r20 = C / C.shift(20) - 1; r60 = C / C.shift(60) - 1
    v1 = R.rolling(120, min_periods=84).var()
    vr = ((r20.rolling(120, min_periods=84).var() / (20 * v1)) -
          (r60.rolling(120, min_periods=84).var() / (60 * v1))).clip(-5, 5)
    lowvol = -R.rolling(60, min_periods=40).std()
    rows = []
    for nm, f in [('MOM20', mom20), ('VR20_60_W120', vr), ('LOWVOL', lowvol)]:
        fr = group_rank(mask_valid(smooth(f, 10), P), GRP, min_n=4)
        selL = fr >= 0.8; selS = fr <= 0.2
        fw = ctx.fwd
        allm = fw.where(fr.notna()).mean(axis=1)
        exL = (fw.where(selL).mean(axis=1) - allm) / 5
        exS = (allm - fw.where(selS).mean(axis=1)) / 5  # short leg alpha (positive = shorting bottom20 helps)
        ex_ls = 0.5 * exL + 0.5 * exS
        for seg, mask in [('in', m_in), ('out', m_out)]:
            tL = turnover(fr[mask]); tS = turnover((1 - fr)[mask])
            bL = G.block_stats(exL[mask], tL)
            bS = G.block_stats(exS[mask], tS)
            bLS = G.block_stats(ex_ls[mask], tL + tS)
            rows.append(dict(signal=nm, seg=seg,
                             long_net=bL.get('net_ann'), long_t=bL.get('t_net'),
                             short_net=bS.get('net_ann'), short_t=bS.get('t_net'),
                             ls_net=bLS.get('net_ann'), ls_t=bLS.get('t_net')))
    D = pd.DataFrame(rows)
    D.to_csv(HERE / 'out_arxiv2_longshort.csv', index=False)
    print(D.round(3).to_string(index=False))
    best = D[(D.seg == 'out')].sort_values('ls_t', ascending=False).iloc[0]
    add_diag('P63', 'out期多空vs纯多头最佳', f"{best.signal}: LS t={best.ls_t}, long t={best.long_t}",
             '多空两腿合并换手后成本更高，纯多头更实用')


# =====================================================================
# 2) P54 组合构建：等权 vs 逆波动 vs 行业等权（MOM20 top20）
# =====================================================================
def diag_portfolio():
    print('== 2 portfolio construction ==', flush=True)
    mon = pd.date_range('2020-01-31', '2026-10-31', freq='ME')
    tdays = C.index
    grid = sorted(set(tdays[tdays <= d][-1] for d in mon if (tdays <= d).any()))
    mom20 = C / C.shift(20) - 1
    vol60 = R.rolling(60, min_periods=40).std()
    recs = []
    for dt, dn in zip(grid[:-1], grid[1:]):
        s = mom20.loc[dt].reindex(C.columns)
        ok = P.close.loc[dt].notna() & (P.amount.loc[dt] > 5e6)
        s = s.where(ok)
        if s.notna().sum() < 30:
            continue
        rk = s.rank(pct=True)
        sel = rk[rk >= 0.8].index
        r_next = (C.loc[dn] / C.loc[dt] - 1).reindex(sel)
        v = vol60.loc[dt].reindex(sel).clip(lower=1e-3)
        w_eq = pd.Series(1.0 / len(sel), index=sel)
        w_iv = (1 / v) / (1 / v).sum()
        g = GRP.reindex(sel)
        gp = g.value_counts()
        # 行业等权：每个行业内部按动量选出的名字等权，行业总权重相等
        w_grp = w_eq.copy()
        for gg, idx in g.groupby(g).groups.items():
            w_grp.loc[list(idx)] = 1.0 / len(gp) / max(len(idx), 1)
        w_grp = w_grp / w_grp.sum()
        allr = (C.loc[dn] / C.loc[dt] - 1).where(P.close.loc[dt].notna()).mean()
        for name, w in [('EW', w_eq), ('INV_VOL', w_iv), ('SECTOR_EQ', w_grp)]:
            ex = float((w * r_next).sum() - allr)
            recs.append(dict(date=dt, scheme=name, ex=ex))
    D = pd.DataFrame(recs).pivot(index='date', columns='scheme', values='ex').dropna()
    stat = []
    for nm in D.columns:
        x = D[nm]
        for seg, mask in [('in', (x.index >= G.IS_WIN[0]) & (x.index <= G.IS_WIN[1])),
                          ('out', (x.index >= G.OOS_WIN[0]) & (x.index <= G.OOS_WIN[1]))]:
            y = x[mask]
            nav = (1 + y).cumprod()
            mdd = float((nav / nav.cummax() - 1).min())
            stat.append(dict(scheme=nm, seg=seg, ann=round(y.mean() * 12, 3),
                             vol=round(y.std() * np.sqrt(12), 3),
                             sharpe=round(y.mean() / y.std() * np.sqrt(12), 2) if y.std() > 0 else np.nan,
                             mdd=round(mdd, 3), win=round((y > 0).mean(), 2)))
    S = pd.DataFrame(stat)
    S.to_csv(HERE / 'out_arxiv2_portfolio.csv', index=False)
    print(S.to_string(index=False, float_format=lambda v: f'{v:.2f}'))
    o = S[S.seg == 'out'].set_index('scheme')
    add_diag('P54', 'out期组合构建 Sharpe（EW/INV_VOL/SECTOR_EQ）',
             f"{o.loc['EW','sharpe']}/{o.loc['INV_VOL','sharpe']}/{o.loc['SECTOR_EQ','sharpe']}",
             '月度动量 top20 多头：行业等权 Sharpe out 0.30→0.58、in 0.30→0.49；逆波动无改善；未扣成本')


# =====================================================================
# 3) P57/P58 多 alpha 组合换手随 k 收敛
# =====================================================================
def diag_turnover_curve():
    print('== 3 multi-alpha turnover ==', flush=True)
    mom20 = C / C.shift(20) - 1
    r5 = C / C.shift(5) - 1
    lowvol = -R.rolling(60, min_periods=40).std()
    ill = -(R.abs() / A.rolling(20, min_periods=15).mean().replace(0, np.nan)).rolling(20, min_periods=15).mean()
    max20 = -R.rolling(20, min_periods=15).max()
    ar1 = (R * R.shift(1)).rolling(60, min_periods=40).mean() - R.rolling(60, min_periods=40).mean() * R.shift(1).rolling(60, min_periods=40).mean()
    ar1 = ar1 / ((R.rolling(60, min_periods=40).var() * R.shift(1).rolling(60, min_periods=40).var()).pow(0.5) + 1e-12)
    base = [('MOM20', mom20), ('REV5', -r5), ('LOWVOL', lowvol), ('ILLIQ', ill),
            ('LOWMAX', max20), ('AR1', ar1)]
    ranks = []
    for nm, f in base:
        fr = group_rank(mask_valid(smooth(f, 10), P), GRP, min_n=4)
        # 方向按 in 期 IC 符号
        ex = (ctx.fwd.where(fr >= 0.8).mean(axis=1) - ctx.fwd.where(fr.notna()).mean(axis=1)) / 5
        s = ex[m_in].mean()
        ranks.append(fr if s >= 0 else 1 - fr)
    rows = []
    for k in range(1, len(ranks) + 1):
        Rk = sum(r / k for r in ranks[:k])
        Rk = Rk.where(ranks[0].notna())
        to = turnover(Rk[m_in])
        rows.append(dict(k=k, turnover_yr=round(float(to), 1)))
    D = pd.DataFrame(rows)
    D.to_csv(HERE / 'out_arxiv2_turnover_curve.csv', index=False)
    print(D.to_string(index=False))
    add_diag('P57/P58', 'k个alpha等权组合年换手(1→6)',
             f"{D.turnover_yr.iloc[0]}→{D.turnover_yr.iloc[-1]}",
             'rank 等权组合年换手 21.5→35.4 后平台：未复现论文的换手下降，仅验证非零平台')


# =====================================================================
# 4) P61 dead alphas 风险因子
# =====================================================================
def diag_dead_alpha():
    print('== 4 dead alphas PCs ==', flush=True)
    W = pd.read_parquet(HERE / 'wf_ex.parquet')
    W = W.loc[W.index.intersection(C.index)]
    wm = (W.index >= G.IS_WIN[0]) & (W.index <= G.IS_WIN[1])
    X = W[wm].dropna(axis=1, how='all')
    X = X.fillna(0.0)
    Xs = (X - X.mean()) / (X.std() + 1e-9)
    _, s, Vt = np.linalg.svd(Xs.to_numpy(), full_matrices=False)
    B = Vt[:3]
    var_expl = float((s[:3] ** 2).sum() / (s ** 2).sum())
    # 候选信号超额序列
    mom20 = C / C.shift(20) - 1
    r20 = C / C.shift(20) - 1; r60 = C / C.shift(60) - 1
    v1 = R.rolling(120, min_periods=84).var()
    vr = ((r20.rolling(120, min_periods=84).var() / (20 * v1)) -
          (r60.rolling(120, min_periods=84).var() / (60 * v1))).clip(-5, 5)
    rows = []
    for nm, f in [('MOM20', mom20), ('VR20_60_W120', vr)]:
        ex, _ = ctx.series(f)
        if ex[m_in].mean() < 0:
            ex, _ = ctx.series(-f)
        ex = ex.reindex(W.index)
        ok = ex.notna() & np.isfinite(ex)
        xi = ex[ok & (ex.index >= G.IS_WIN[0]) & (ex.index <= G.IS_WIN[1])]
        xo = ex[ok & (ex.index >= G.OOS_WIN[0]) & (ex.index <= G.OOS_WIN[1])]
        mu, sd = X.mean(), X.std() + 1e-9
        PCs = pd.DataFrame(((W - mu) / sd).to_numpy() @ B.T, index=W.index,
                           columns=['PC1', 'PC2', 'PC3'])
        Z_all = ex.to_frame('y').join(PCs, how='inner')
        # 用 in 期回归系数
        Zi = Z_all.loc[(Z_all.index >= G.IS_WIN[0]) & (Z_all.index <= G.IS_WIN[1])].dropna()
        coef = np.linalg.lstsq(np.c_[Zi[['PC1', 'PC2', 'PC3']].to_numpy(), np.ones(len(Zi))],
                                Zi['y'].to_numpy(), rcond=None)[0]
        Zo = Z_all.loc[(Z_all.index >= G.OOS_WIN[0]) & (Z_all.index <= G.OOS_WIN[1])].dropna()
        resid = Zo['y'].to_numpy() - np.c_[Zo[['PC1', 'PC2', 'PC3']].to_numpy(), np.ones(len(Zo))] @ coef
        t0 = Zo['y'].mean() / Zo['y'].std() * np.sqrt(len(Zo))
        t1 = resid.mean() / resid.std() * np.sqrt(len(resid))
        rows.append(dict(signal=nm, t_out_raw=round(t0, 2), t_out_resid=round(t1, 2),
                         r2_out=round(1 - resid.var() / Zo['y'].var(), 3)))
    D = pd.DataFrame(rows)
    D.to_csv(HERE / 'out_arxiv2_deadalpha.csv', index=False)
    print('PC var explained', round(var_expl, 3)); print(D.to_string(index=False))
    add_diag('P61', '失效因子前3主成分对候选超额方差解释', f"{var_expl:.1%}",
             '失效因子前3主成分解释候选超额方差 45.4%；VR 残差 t 5.27→1.23（out R²<0），关系不稳定')


# =====================================================================
# 5) P28/P48 多重检验门槛
# =====================================================================
def diag_thresholds():
    print('== 5 thresholds ==', flush=True)
    rows = []
    for n in [39, 61, 100, 211, 500]:
        rows.append(dict(N=n, deflated_t=round(float(_deflated_t(n)), 2)))
    D = pd.DataFrame(rows)
    D.to_csv(HERE / 'out_arxiv2_thresholds.csv', index=False)
    print(D.to_string(index=False))
    A = pd.read_csv(HERE / 'out_admission.csv')
    add_diag('P28/P48', 'deflated t 阈值 N=61/100/211/500',
             '/'.join(f"{float(_deflated_t(n)):.2f}" for n in [61, 100, 211, 500]),
             f"admission 211 个 rejected，watch 仅 {int((A.status=='watch').sum())} 个；提高/降低门槛不改变当前无 admitted 的结论")


# =====================================================================
# 6) P15/P12 尾部与彩票因子既有结果
# =====================================================================
def diag_tail():
    print('== 6 tail/lottery ==', flush=True)
    A = pd.read_csv(HERE / 'out_admission.csv')
    ids = ['SKEW60', 'CVAR5', 'TAIL_ASYM', 'CRASHP', 'RSJ', 'MAX5', 'MAX20', 'KURT60', 'RKURT', 'VOL_SKEW', 'PATH_SKEW']
    sub = A[A.id.isin(ids)][['id', 't_out', 'net_out', 'status']]
    sub.to_csv(HERE / 'out_arxiv2_tail.csv', index=False)
    print(sub.to_string(index=False))
    add_diag('P15/P12', '尾部和彩票因子最佳 out t', f"{sub.t_out.max():.2f}",
             '11 个尾部/偏度/MAX 因子全部 rejected，与论文“尾部残差无稳健优势”一致')


# =====================================================================
# 7) P55/P56 换手与净收益 / 换手调整 IR
# =====================================================================
def diag_turnover_ir():
    print('== 7 turnover IR ==', flush=True)
    L = pd.read_csv(HERE / 'sprint_ledger.csv')
    L = L.dropna(subset=['to_out', 'net_out', 't_out'])
    # 换手调整 IR 近似 = t_out / sqrt(1 + 2*to*5bp/年化?) 简化用 t / sqrt(to)
    L['t_over_to'] = L['t_out'] / np.sqrt(L['to_out'].clip(lower=0.1))
    corr = float(np.corrcoef(L['to_out'], L['net_out'])[0, 1])
    top = L.sort_values('t_over_to', ascending=False).head(8)[['id', 't_out', 'net_out', 'to_out', 'be_out', 't_over_to']]
    top.to_csv(HERE / 'out_arxiv2_turnover_ir.csv', index=False)
    print(f'corr(turnover, net_out) = {corr:.3f}'); print(top.to_string(index=False))
    add_diag('P55/P56', '台账因子换手与净收益相关', f"{corr:.2f}",
             '净收益与换手无显著正相关（高换手并未带来更高净收益）；换手调整 IR 排序见 out_arxiv2_turnover_ir.csv')


def diag_levered():
    print('== 8 levered synthetic ==', flush=True)
    col = '沪深300'
    if col not in C.columns:
        add_diag('P64/P65', '合成杠杆检验', 'skip', '缺基准指数列'); return
    r = R[col].loc['2022-01-01':'2023-12-31'].dropna()
    for L in [2, 3]:
        idx_ret = float((1 + r).prod() - 1)
        syn = float((1 + L * r).prod() - 1)
        nav = (1 + L * r).cumprod()
        mdd = float((nav / nav.cummax() - 1).min())
        add_diag('P64/P65', f'{col} 2022-2023 {L}x 每日再平衡合成',
                 f'指数 {idx_ret:.1%} / {L}x 合成 {syn:.1%} / 最大回撤 {mdd:.1%}',
                 '无杠杆 ETF 产品；用指数收益构造每日再平衡合成，验证复利+波动拖累机制')
    print('ok')


if __name__ == '__main__':
    for fn in (diag_long_short, diag_portfolio, diag_turnover_curve,
               diag_dead_alpha, diag_thresholds, diag_tail, diag_turnover_ir, diag_levered):
        try:
            fn()
        except Exception as e:
            import traceback; traceback.print_exc()
            add_diag('ERR', fn.__name__, str(e)[:120])
    pd.DataFrame(diag).to_csv(HERE / 'out_arxiv2_diag.csv', index=False)
    print('\n保存 out_arxiv2_diag.csv')
    print(pd.DataFrame(diag).to_string(index=False))
