"""
正交数据叶子节点：份额、折溢价、基差（AlphaPROBE 备忘录第 6 节第 3 条）
========================================================================
前 8 轮 + 第九轮全部在 OHLCV 量价里挖；本脚本把三块「与量价正交」的数据接进
factor_graph，作为叶子节点。

三类数据的频率不同，所以按各自的自然频率评估，再折算成年化（统一 5bp 单边成本）：

  - 份额（季度）：季末 + 45 天披露滞后 → 可用日；季度截面，持有到下个季度可用日
  - 折溢价 PREM_NAV 族（月频）：PCF 发布日用官方净值算的溢价，持有到下个 PCF 日
  - 折溢价 PREM_IOPV 族（日频）：2023-07-31 起，5 日远期超额 / 5，与 201 个量价因子
    同一套日频口径；**不平滑**（折溢价是快信号，EMA10 会把 5 日 IC 从 −0.023
    打到 −0.004），成本按实际换手扣
  - 基差：市场级变量，只能做状态 → out_basis_orth.csv + gate.py 里的 STATE_BASIS

指标键与 graph.block_stats 一致（net_ann / t_net / to / be_bp / mdd / n），
retriever / admission 不需要区分来源。

输出：
  out_orthogonal.csv            因子级汇总
  out_orthogonal_mono.csv       out 期五分位单调性（admission.py 合并）
  orth_ex.parquet               日频超额序列（retriever 算 max|ρ| 用）
  graph/orthogonal_nodes.json   写回图的节点（graph.py 建图时合并）
  out_basis_orth.csv            基差状态分段统计
"""
from __future__ import annotations

import json
import sqlite3
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))

import graph as G                                    # noqa: E402
from panel import Panel, load_universe               # noqa: E402
from evaluate import (forward_return, smooth, group_rank, mask_valid,  # noqa: E402
                      layered, turnover, ic_series, ic_stats, HOLD, COST)

DATE_TAG = G.DATE_TAG
TOP = 0.20


# ------------------------------------------------------------------ 区间评估
def periodic_eval(V: pd.DataFrame, grid: list[pd.Timestamp], price: pd.DataFrame,
                  min_n: int = 20, group: pd.Series | None = None) -> pd.DataFrame:
    """按 grid 切非重叠区间：区间内 top20% 多头 − 全池，换手与 rank IC。"""
    rows, prev = [], set()
    for d0, d1 in zip(grid[:-1], grid[1:]):
        if d0 not in V.index or d0 not in price.index or d1 not in price.index:
            continue
        r = price.loc[d1] / price.loc[d0] - 1
        df = pd.DataFrame({'s': V.loc[d0], 'r': r}).dropna()
        if len(df) < min_n:
            continue
        if group is not None:
            g = group.reindex(df.index)
            rk = df.groupby(g)['s'].rank(pct=True)
            cnt = df.groupby(g)['s'].transform('count')
            rk = rk.where(cnt >= min_n)
        else:
            rk = df['s'].rank(pct=True)
        sel = set(df.index[(rk >= 1 - TOP).fillna(False)])
        if len(sel) < 2:
            continue
        ex = float(df.loc[list(sel), 'r'].mean() - df['r'].mean())
        ic = float(df['s'].corr(df['r'], method='spearman'))
        ch = 1.0 if not prev else len(sel ^ prev) / len(sel)
        rows.append((d0, len(df), ex, ch, ic))
        prev = sel
    return pd.DataFrame(rows, columns=['date', 'n', 'ex', 'turn', 'ic']).set_index('date')


def pstats(R: pd.DataFrame, lo: str, hi: str, ppy: float) -> dict:
    x = R.loc[lo:hi]
    if len(x) < 5:
        return {}
    e, c = x.ex.astype(float), x.turn.astype(float)
    gross = float(e.mean() * ppy)
    to = float(c.mean() * ppy)
    net_s = e - 2 * COST * c
    sd = float(net_s.std())
    t_net = float(net_s.mean() / sd * np.sqrt(len(net_s))) if sd > 0 else np.nan
    nav = (1 + net_s).cumprod()
    mdd = float((nav / nav.cummax() - 1).min())
    return dict(net_ann=round(gross - to * 2 * COST, 4), gross_ann=round(gross, 4),
                t_net=round(t_net, 2),
                t_gross=round(float(e.mean() / e.std() * np.sqrt(len(e))), 2),
                to=round(to, 2),
                be_bp=round(gross / (2 * to) * 1e4, 1) if to > 0 else None,
                mdd=round(mdd, 3), n=int(len(x)))


def periodic_mono(V: pd.DataFrame, grid: list[pd.Timestamp], price: pd.DataFrame,
                  lo: str, min_n: int = 20) -> tuple[float, float]:
    """out 期五分位单调性（逐区间取 5 组分位收益，再对区间平均）。"""
    arr = []
    for d0, d1 in zip(grid[:-1], grid[1:]):
        if d0 < pd.Timestamp(lo) or d0 not in V.index or d0 not in price.index or d1 not in price.index:
            continue
        r = price.loc[d1] / price.loc[d0] - 1
        df = pd.DataFrame({'s': V.loc[d0], 'r': r}).dropna()
        if len(df) < min_n:
            continue
        q = pd.qcut(df['s'].rank(method='first'), 5, labels=False)
        arr.append(df.groupby(q)['r'].mean().to_numpy())
    if not arr:
        return np.nan, np.nan
    m = np.nanmean(np.vstack(arr), axis=0)
    sp = pd.Series(m).corr(pd.Series(range(5)), method='spearman')
    return round(float(sp), 2), round(float(m[-1] - m[0]), 5)


# ------------------------------------------------------------------ 份额
def quarter_to_daily(qdf: pd.DataFrame, P: Panel, lag_days: int = 45) -> pd.DataFrame:
    """季度信号按「季末 + 45 天后的首个交易日」广播到日频（只用于 corr 口径）。"""
    avail = qdf.index + pd.Timedelta(days=lag_days)
    pos = P.date.searchsorted(avail).clip(0, len(P.date) - 1)
    pos = np.maximum.accumulate(pos)
    out = pd.DataFrame(np.nan, index=P.date, columns=qdf.columns, dtype=np.float32)
    for i in range(len(qdf)):
        a = int(pos[i])
        b = int(pos[i + 1]) if i + 1 < len(pos) else len(P.date)
        if b > a:
            out.iloc[a:b] = qdf.iloc[i].to_numpy(dtype=np.float32)[None, :]
    return out


def shares_block(P: Panel):
    s = pd.read_sql('SELECT idx, date, total_share FROM shares',
                    sqlite3.connect(HERE / 'shares.db'))
    s['date'] = pd.to_datetime(s['date'])
    s['q'] = s.date.dt.to_period('Q')
    q = s.sort_values('date').groupby(['idx', 'q'], as_index=False).last()
    piv = q.pivot(index='q', columns='idx', values='total_share')
    piv.index = piv.index.to_timestamp(how='end').normalize()
    cols = [c for c in piv.columns if c in P.close.columns]
    piv = piv[cols].sort_index()

    chg = piv.pct_change(fill_method=None)
    chg2 = piv.pct_change(2, fill_method=None)
    yoy = piv.pct_change(4, fill_method=None)
    accel = chg - chg.shift(1)
    pxq = P.close.resample('QE').last()
    pxq.index = pxq.index.normalize()
    ret_q = pxq.pct_change(fill_method=None).reindex(chg.index)
    zr = lambda x: x.rank(axis=1, pct=True)             # noqa: E731
    diverg = zr(chg) - zr(ret_q)

    specs = [
        ('SH_CHG', chg, -1, '份额环比变动（季度）'),
        ('SH_CHG2', chg2, -1, '份额两季累计变动'),
        ('SH_CHG_YOY', yoy, -1, '份额同比变动（备忘录点名的叶子）'),
        ('SH_ACCEL', accel, None, '份额变动加速度（本季 − 上季）'),
        ('SH_DIVERG', diverg, None, '份额 vs 价格背离（份额 rank − 季收益 rank）'),
    ]
    # 季度可用日（季末 + 45 天的首个交易日）
    pos = P.date.searchsorted(piv.index + pd.Timedelta(days=45)).clip(0, len(P.date) - 1)
    grid_dates = P.date[pos]

    rows, nodes = [], []
    exs = {}
    for fid, qdf, sign, desc in specs:
        raw = qdf.copy()
        raw.index = grid_dates
        raw = raw[~raw.index.duplicated(keep='last')]
        grid = list(raw.index)

        # 方向只用 in 期 IC 符号定（out 不参与）
        R0 = periodic_eval(raw, grid, P.close, min_n=30)
        ic_in = R0.loc[G.IS_WIN[0]:G.IS_WIN[1], 'ic'].mean()
        sgn = sign if sign is not None else (-1 if ic_in < 0 else 1)
        V = raw * sgn
        R = periodic_eval(V, grid, P.close, min_n=30)
        i_in = pstats(R, *G.IS_WIN, ppy=4.0)
        i_out = pstats(R, *G.OOS_WIN, ppy=4.0)
        ms, d51 = periodic_mono(V, grid, P.close, G.OOS_WIN[0], min_n=30)

        # 日频广播序列（只用于 retriever 的 max|ρ|；口径同 wf_ex 的 5 日远期）
        Vd = quarter_to_daily(qdf * sgn, P)
        fr = group_rank(mask_valid(smooth(Vd, 10), P), pd.Series('all', index=P.close.columns), min_n=30)
        fwd = forward_return(P)
        exs[fid] = (fwd.where(fr >= 1 - TOP).mean(axis=1) - fwd.where(fr.notna()).mean(axis=1)) / HOLD

        rows.append(dict(id=fid, family='份额', direction=sgn, freq='quarterly(4/y)',
                         t_in=i_in.get('t_net'), net_in=i_in.get('net_ann'),
                         to_in=i_in.get('to'), be_in=i_in.get('be_bp'), n_in=i_in.get('n'),
                         t_out=i_out.get('t_net'), net_out=i_out.get('net_ann'),
                         to_out=i_out.get('to'), be_out=i_out.get('be_bp'), n_out=i_out.get('n'),
                         ic_in=round(float(R.loc[G.IS_WIN[0]:G.IS_WIN[1], 'ic'].mean()), 4),
                         ic_out=round(float(R.loc[G.OOS_WIN[0]:G.OOS_WIN[1], 'ic'].mean()), 4),
                         mono_spearman=ms, d5_d1=d51))
        nodes.append(dict(
            id=fid, kind='factor', source='orth', family='份额', desc=desc,
            parents=['ROOT_DATA_SHARES'], edge_type='family', depth=1,
            created_at=DATE_TAG, universe=G.UNIVERSE, horizon=G.HORIZON,
            status='rejected', uses=0,
            metrics=dict(wf=True, freq='quarterly', **{'in': i_in, 'out': i_out},
                         ic_in=rows[-1]['ic_in'], ic_out=rows[-1]['ic_out']),
            notes=(f'季度自然频率（季末+45 天披露滞后），全池排序（不分组），方向 {sgn:+d}；'
                   f'每期 top20% 持有到下一披露日，t 为季度独立样本 t（in n={i_in.get("n")}, '
                   f'out n={i_out.get("n")}）')))
    return rows, nodes, exs


# ------------------------------------------------------------------ 折溢价
def _etf_panel():
    con = sqlite3.connect(HERE / 'pcf.db')
    meta = pd.read_sql('SELECT code, fund_type FROM pcf_meta', con).drop_duplicates('code')
    con.close()
    meta = meta.set_index('code')['fund_type']
    codes = sorted(meta.index)
    con = sqlite3.connect('/workspace/etf_board/data/etf.db')
    d = pd.read_sql(
        "SELECT code, date, open, close, amount, adj_factor FROM etf_daily "
        "WHERE date >= '2018-06-01'", con)
    con.close()
    d['date'] = pd.to_datetime(d['date'])
    d = d[d.code.isin(codes)]
    d['o'] = d['open'] * d['adj_factor']
    d['c'] = d['close'] * d['adj_factor']
    O = d.pivot_table(index='date', columns='code', values='o', aggfunc='last').sort_index()
    C = d.pivot_table(index='date', columns='code', values='c', aggfunc='last').sort_index()
    A = d.pivot_table(index='date', columns='code', values='amount', aggfunc='last').sort_index()
    grp = meta.reindex(C.columns)
    Px = Panel(open=O, high=O, low=O, close=C, volume=A, amount=A,
               meta=None, group=grp, idx_map=pd.Series(dtype=object), tradable=None)
    return Px, codes


def _broadcast(V: pd.DataFrame, idx: pd.DatetimeIndex, fixed_idx: bool = False) -> pd.DataFrame:
    """把月频/季频行值铺到日频：每个区间用区间起点的整行（不留旧代码的僵尸值）。"""
    out = pd.DataFrame(np.nan, index=idx, columns=V.columns, dtype=np.float32)
    if fixed_idx:
        pos = idx.searchsorted(V.index)
        for i in range(len(V)):
            a = int(pos[i])
            b = int(pos[i + 1]) if i + 1 < len(V) else len(idx)
            if a >= len(idx):
                break
            if b > a:
                out.iloc[a:b] = V.iloc[i].to_numpy(dtype=np.float32)[None, :]
    return out


def premium_block(P: Panel):
    Px, codes = _etf_panel()
    idx = Px.close.index
    allg = pd.Series('all', index=Px.close.columns)
    fwd = forward_return(Px)

    F = pd.read_csv(HERE / 'out_pcf_daily.csv', usecols=['code', 'date', 'PREM_NAV', 'PREM_IOPV'],
                    dtype={'code': str}, parse_dates=['date'])
    navm = F.pivot_table(index='date', columns='code', values='PREM_NAV').reindex(columns=codes)
    iopv = F.pivot_table(index='date', columns='code', values='PREM_IOPV').reindex(
        index=idx, columns=codes)

    # ---- 1) 官方净值折溢价：月频，PCF 日截面，持有到下个 PCF 日
    nav_family = {
        'PREM_NAV': (navm, -1, '官方净值折溢价（PCF 月频，5 日 IC t −4.64 的原始口径）'),
        'PREM_NAV_MA2': (navm.rolling(2).mean(), -1, '官方折溢价 2 期均值'),
        'PREM_NAV_CHG': (navm.diff(), None, '官方折溢价环比变化（溢价走阔 vs 收敛）'),
        'PREM_NAV_Z12': ((navm - navm.rolling(12, min_periods=8).mean()) /
                         navm.rolling(12, min_periods=8).std(), -1,
                         '官方折溢价自身 12 期 z-score（剔除结构性溢价漂移）'),
    }
    grid_m = sorted(navm.dropna(how='all').index)

    rows, nodes, exs = [], [], {}
    for fid, (V0, sign, desc) in nav_family.items():
        V0 = V0.reindex(columns=codes)
        R0 = periodic_eval(V0, grid_m, Px.close, min_n=20)
        ic_in = R0.loc[G.IS_WIN[0]:G.IS_WIN[1], 'ic'].mean()
        sgn = sign if sign is not None else (-1 if ic_in < 0 else 1)
        V = V0 * sgn
        R = periodic_eval(V, grid_m, Px.close, min_n=20)
        i_in = pstats(R, *G.IS_WIN, ppy=11.6)
        i_out = pstats(R, *G.OOS_WIN, ppy=11.6)
        ms, d51 = periodic_mono(V, grid_m, Px.close, G.OOS_WIN[0], min_n=20)

        # 日频广播（给 corr 用）：月度行值铺到日频，5 日远期超额
        Vd = _broadcast(V, idx, fixed_idx=True)
        fr = group_rank(mask_valid(smooth(Vd, 10), Px), allg, min_n=20)
        exs[fid] = (fwd.where(fr >= 1 - TOP).mean(axis=1) - fwd.where(fr.notna()).mean(axis=1)) / HOLD

        rows.append(dict(id=fid, family='折溢价', direction=sgn, freq='monthly(11.6/y)',
                         t_in=i_in.get('t_net'), net_in=i_in.get('net_ann'),
                         to_in=i_in.get('to'), be_in=i_in.get('be_bp'), n_in=i_in.get('n'),
                         t_out=i_out.get('t_net'), net_out=i_out.get('net_ann'),
                         to_out=i_out.get('to'), be_out=i_out.get('be_bp'), n_out=i_out.get('n'),
                         ic_in=round(float(R.loc[G.IS_WIN[0]:G.IS_WIN[1], 'ic'].mean()), 4),
                         ic_out=round(float(R.loc[G.OOS_WIN[0]:G.OOS_WIN[1], 'ic'].mean()), 4),
                         mono_spearman=ms, d5_d1=d51))
        nodes.append(dict(
            id=fid, kind='factor', source='orth', family='折溢价', desc=desc,
            parents=['ROOT_DATA_PREM'], edge_type='family', depth=1,
            created_at=DATE_TAG, universe='etf_pcf_156', horizon=G.HORIZON,
            status='rejected', uses=0,
            metrics=dict(wf=True, freq='monthly', **{'in': i_in, 'out': i_out},
                         ic_in=rows[-1]['ic_in'], ic_out=rows[-1]['ic_out']),
            notes=(f'PCF 月频 {len(grid_m)} 期（2019-01 起），ETF 全池排序（与 pcf_ic 一致，不按 fund_type 分组），'
                   f'方向 {sgn:+d}；每期 top20% 持有到下个 PCF 日，t 为月频独立样本 t'
                   f'（in n={i_in.get("n")}, out n={i_out.get("n")}）')))

    # ---- 2) IOPV 折溢价：日频（2023-07-31 起），不平滑
    iopv_family = {
        'PREM_IOPV': (iopv, -1, '盘中重算 IOPV 折溢价（日频，2023-07-31 起，不平滑）'),
        'PREM_IOPV_MA5': (iopv.rolling(5).mean(), -1, 'IOPV 折溢价 5 日均值'),
        'PREM_IOPV_CHG5': (iopv - iopv.shift(5), None, 'IOPV 折溢价 5 日变化'),
    }
    for fid, (V0, sign, desc) in iopv_family.items():
        V0 = V0.reindex(index=idx, columns=codes)
        raw_fr = group_rank(mask_valid(V0, Px), allg, min_n=20)
        ic_raw = ic_series(raw_fr, fwd)
        ic_in = ic_raw.loc[G.IS_WIN[0]:G.IS_WIN[1]].mean()
        sgn = sign if sign is not None else (-1 if ic_in < 0 else 1)
        fr = group_rank(mask_valid(V0 * sgn, Px), allg, min_n=20)   # hl=1：不平滑
        ex = (fwd.where(fr >= 1 - TOP).mean(axis=1) - fwd.where(fr.notna()).mean(axis=1)) / HOLD
        exs[fid] = ex

        i_in = _seg(ex, fr, *G.IS_WIN)
        i_out = _seg(ex, fr, *G.OOS_WIN)
        ic = ic_series(fr, fwd)
        st_in = ic_stats(ic.loc[G.IS_WIN[0]:G.IS_WIN[1]])
        st_out = ic_stats(ic.loc[G.OOS_WIN[0]:G.OOS_WIN[1]])
        ms, d51 = _mono(fr, fwd, G.OOS_WIN[0])

        rows.append(dict(id=fid, family='折溢价', direction=sgn, freq='daily(5d hold)',
                         t_in=i_in.get('t_net'), net_in=i_in.get('net_ann'),
                         to_in=i_in.get('to'), be_in=i_in.get('be_bp'), n_in=i_in.get('n'),
                         t_out=i_out.get('t_net'), net_out=i_out.get('net_ann'),
                         to_out=i_out.get('to'), be_out=i_out.get('be_bp'), n_out=i_out.get('n'),
                         ic_in=round(float(st_in['ic']), 4), ic_out=round(float(st_out['ic']), 4),
                         mono_spearman=ms, d5_d1=d51))
        nodes.append(dict(
            id=fid, kind='factor', source='orth', family='折溢价', desc=desc,
            parents=['ROOT_DATA_PREM'], edge_type='family', depth=1,
            created_at=DATE_TAG, universe='etf_pcf_156', horizon=G.HORIZON,
            status='rejected', uses=0,
            metrics=dict(wf=True, freq='daily', **{'in': i_in, 'out': i_out},
                         ic_in=rows[-1]['ic_in'], ic_out=rows[-1]['ic_out']),
            notes=(f'ETF 全池日频（2023-07-31 起，仅 {len(ex.dropna())} 天有效），方向 {sgn:+d}；'
                   f'**不平滑**（EMA10 会把 5 日 IC 从 −0.023 打到 −0.004），'
                   f'换手 {i_out.get("to")}×/年，成本已按实际换手扣')))
    return rows, nodes, exs


# ------------------------------------------------------------------ 日频评估辅助
def _seg(ex: pd.Series, fr: pd.DataFrame, lo: str, hi: str) -> dict:
    m = (ex.index >= pd.Timestamp(lo)) & (ex.index <= pd.Timestamp(hi))
    e, f = ex.loc[m], fr.loc[m]
    to = turnover(f, 5)
    return G.block_stats(e, to)


def _mono(fr: pd.DataFrame, fwd: pd.DataFrame, lo: str) -> tuple[float, float]:
    m = fr.index >= pd.Timestamp(lo)
    lay = layered(fr.loc[m], fwd.loc[m])
    lm = lay['layers'].mean()
    sp = pd.Series(lm.values).corr(pd.Series(range(1, len(lm) + 1)), method='spearman')
    return round(float(sp), 2), round(float(lm.iloc[-1] - lm.iloc[0]), 5)


# ------------------------------------------------------------------ 基差（市场级状态）
def basis_block(P: Panel) -> pd.DataFrame:
    S = pd.read_parquet(HERE / 'state.parquet')
    b = S['basis_avg'].reindex(P.date)
    q = b.rolling(252, min_periods=120).rank(pct=True).shift(1)
    f = S['fwd20'].reindex(P.date)
    rows = []
    for tag, (lo, hi) in [('in', G.IS_WIN), ('out', G.OOS_WIN)]:
        m = (q.index >= pd.Timestamp(lo)) & (q.index <= pd.Timestamp(hi))
        qq, ff = q[m], f[m]
        ok = qq.notna() & ff.notna()
        qq, ff = qq[ok], ff[ok]
        low, high = qq <= 0.3, qq >= 0.7
        rows.append(dict(window=tag, n=int(ok.sum()),
                         ic=round(float(qq.corr(ff, method='spearman')), 3),
                         t_all=round(float(ff.mean() / ff.std() * np.sqrt(len(ff))), 2),
                         t_low=round(float(ff[low].mean() / ff[low].std() * np.sqrt(low.sum())), 2) if low.sum() > 10 else None,
                         t_high=round(float(ff[high].mean() / ff[high].std() * np.sqrt(high.sum())), 2) if high.sum() > 10 else None,
                         mean_low=round(float(ff[low].mean() * 100), 2) if low.sum() > 10 else None,
                         mean_high=round(float(ff[high].mean() * 100), 2) if high.sum() > 10 else None,
                         n_low=int(low.sum()), n_high=int(high.sum())))
    return pd.DataFrame(rows)


# ------------------------------------------------------------------ 主
def main():
    P = load_universe()
    print(f'universe {P.close.shape}')

    rows, nodes, exs = [], [], {}
    r1, n1, e1 = shares_block(P)
    rows += r1; nodes += n1; exs.update(e1)
    print(f'份额：{len(r1)} 个因子')

    r2, n2, e2 = premium_block(P)
    rows += r2; nodes += n2; exs.update(e2)
    print(f'折溢价：{len(r2)} 个因子')

    T = pd.DataFrame(rows)
    T.to_csv(HERE / 'out_orthogonal.csv', index=False)
    T[['id', 'mono_spearman', 'd5_d1']].to_csv(HERE / 'out_orthogonal_mono.csv', index=False)
    pd.DataFrame(exs).to_parquet(HERE / 'orth_ex.parquet')

    for n in nodes:
        o = n['metrics']['out']
        t, net = (o or {}).get('t_net', np.nan), (o or {}).get('net_ann', np.nan)
        if np.isfinite(t) and t >= 1.5 and net > 0:
            n['status'] = 'pool'
        elif np.isfinite(t) and t >= 0.5 and net > 0:
            n['status'] = 'probation'
        else:
            n['status'] = 'rejected'
    G.GRAPH_DIR.mkdir(exist_ok=True)
    (G.GRAPH_DIR / 'orthogonal_nodes.json').write_text(
        json.dumps(nodes, ensure_ascii=False, indent=1, default=lambda x: None), encoding='utf-8')

    bb = basis_block(P)
    bb.to_csv(HERE / 'out_basis_orth.csv', index=False)

    print('\n=== out_orthogonal.csv ===')
    cols = ['id', 'family', 'direction', 'freq', 'n_in', 't_in', 'net_in', 'to_in', 'be_in',
            'n_out', 't_out', 'net_out', 'to_out', 'be_out', 'ic_in', 'ic_out',
            'mono_spearman']
    print(T[cols].to_string(index=False))
    print('\n=== 基差状态（basis_avg 滚动 252 日分位）===')
    print(bb.to_string(index=False))


if __name__ == '__main__':
    main()
