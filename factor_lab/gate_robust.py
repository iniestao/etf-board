"""
对唯一活着的门控做稳健性检验
============================
GATE_MOM20_VOLLOW（MOM20 × 1[vol20 滚动分位 ≤0.3]）的 OOS t=3.30，
但它是在 5 个 gate 里挑出来的，而且第三轮 27 组网格提示过 vol20 门控
只在部分参数下成立。这里按「事前定好的判据」检验四件事：

  1. 参数网格：q × 回看窗口 × 平滑 × 池子（全池 / 宽基）
  2. 分年度：逐个自然年看 on / off，不能只靠某一年
  3. 安慰剂：循环平移状态序列（保留自相关）+ 同占空比随机掩码，各 500 次
  4. 成本：只在 on 时持有 top20%（其余时间持基准），算换手与净值

输出 out_gate_robust.csv / out_gate_yearly.csv / out_gate_placebo.csv
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd

import graph as G

HERE = Path(__file__).parent
N_PLACEBO = 500


def main():
    from panel import load_universe
    from factors import FACTORS
    from evaluate import forward_return, smooth, group_rank, mask_valid, layered, turnover

    P = load_universe()
    S = pd.read_parquet(HERE / 'state.parquet')
    fwd = forward_return(P)
    raw = FACTORS['MOM20']['fn'](P)

    broad = [c for c in P.close.columns if P.group.get(c) == 'broad']
    print(f'全池 {raw.shape[1]} 列，宽基 {len(broad)} 列')

    # 预先算好 4 条日超额序列：hl ∈ {1,10} × 池 ∈ {full, broad}
    ex_cache, fr_cache = {}, {}
    for hl in (1, 10):
        for uni in ('full', 'broad'):
            v = raw if uni == 'full' else raw[broad]
            fr = group_rank(mask_valid(smooth(v, hl), P), P.group)
            ex_cache[(hl, uni)] = layered(fr, fwd)['excess']
            fr_cache[(hl, uni)] = fr

    def qser(win: int, src: str = 'vol20') -> pd.Series:
        return (S[src].rolling(win, min_periods=max(60, win // 2)).rank(pct=True)
                .shift(1).reindex(P.date))

    def st(ex: pd.Series, mask: pd.Series):
        s = ex.where(mask.reindex(ex.index).fillna(False)).dropna()
        if len(s) < 30:
            return np.nan, np.nan, len(s)
        return (round(float(s.mean() / s.std() * np.sqrt(len(s))), 2),
                round(float(s.mean() * G.ANN), 4), len(s))

    # 1) 网格 ------------------------------------------------------------
    rows = []
    for hl in (1, 10):
        for uni in ('full', 'broad'):
            ex = ex_cache[(hl, uni)]
            for win in (126, 252, 504):
                qv = qser(win)
                for q in (0.20, 0.25, 0.30, 0.40, 0.50):
                    m = qv <= q
                    r = dict(hl=hl, universe=uni, win=win, q=q)
                    for tag, lo, hi in [('in', *G.IS_WIN), ('out', *G.OOS_WIN)]:
                        e = ex.loc[lo:hi]
                        mm = m.loc[lo:hi]
                        r[f'{tag}_t_on'], r[f'{tag}_ann_on'], r[f'{tag}_n_on'] = st(e, mm)
                        r[f'{tag}_t_off'], _, _ = st(e, ~mm.fillna(False))
                        r[f'{tag}_t_all'] = round(float(e.mean() / e.std() * np.sqrt(len(e))), 2)
                    rows.append(r)
    A = pd.DataFrame(rows)
    A.to_csv(HERE / 'out_gate_robust.csv', index=False)
    base = A[(A.hl == 10) & (A.universe == 'full') & (A.win == 252)]
    print('\n=== 阈值敏感性（hl=10, win=252, 全池）===')
    print(base[['q', 'in_t_on', 'in_t_off', 'in_t_all', 'out_t_on', 'out_t_off', 'out_t_all']].to_string(index=False))
    print('\n=== 全部 60 格：out_t_on > 1.5 的比例 ===')
    for (hl, uni), g in A.groupby(['hl', 'universe']):
        print(f'  hl={hl:<2} {uni:5s}  {int((g.out_t_on > 1.5).sum())}/{len(g)} 格 >1.5   '
              f'out_t_on 中位 {g.out_t_on.median():.2f}   最差 {g.out_t_on.min():.2f}')

    # 2) 分年度（基准格） ------------------------------------------------
    ex = ex_cache[(10, 'full')]
    m0 = qser(252) <= 0.30
    yr = []
    for y in range(2019, 2027):
        e = ex.loc[f'{y}-01-01':f'{y}-12-31']
        mm = m0.loc[f'{y}-01-01':f'{y}-12-31']
        t_on, a_on, n_on = st(e, mm)
        t_off, a_off, _ = st(e, ~mm.fillna(False))
        yr.append(dict(year=y, t_on=t_on, ann_on=a_on, t_off=t_off, ann_off=a_off,
                       n_on=n_on, n_days=len(e)))
    Y = pd.DataFrame(yr)
    Y.to_csv(HERE / 'out_gate_yearly.csv', index=False)
    print('\n=== 分年度（全池, hl=10, q=0.3, win=252）===')
    print(Y.to_string(index=False))

    # 3) 安慰剂 ----------------------------------------------------------
    rng = np.random.default_rng(20261214)
    e_oos = ex.loc[G.OOS_WIN[0]:G.OOS_WIN[1]]
    m_oos = m0.loc[G.OOS_WIN[0]:G.OOS_WIN[1]].fillna(False).values
    real_t = float(e_oos.where(m_oos).dropna().mean() / e_oos.where(m_oos).dropna().std()
                   * np.sqrt(m_oos.sum()))
    # 3a 循环平移：保留状态序列的自相关
    n = len(e_oos)
    ts_shift = []
    for _ in range(N_PLACEBO):
        k = int(rng.integers(20, n - 20))
        mm = np.roll(m_oos, k)
        s = e_oos.values[mm]
        ts_shift.append(s.mean() / s.std() * np.sqrt(mm.sum()))
    # 3b 同占空比的 i.i.d. 随机掩码
    k_on = int(m_oos.sum())
    ts_rand = []
    for _ in range(N_PLACEBO):
        idx = rng.choice(n, k_on, replace=False)
        s = e_oos.values[idx]
        ts_rand.append(s.mean() / s.std() * np.sqrt(k_on))
    ts_shift, ts_rand = np.array(ts_shift), np.array(ts_rand)
    P_ = pd.DataFrame([dict(real_t=real_t, shift_mean=ts_shift.mean(), shift_p=float((ts_shift >= real_t).mean()),
                            rand_mean=ts_rand.mean(), rand_p=float((ts_rand >= real_t).mean()))])
    P_.to_csv(HERE / 'out_gate_placebo.csv', index=False)
    print(f'\n=== 安慰剂（OOS, {N_PLACEBO} 次）===')
    print(f'实际 t_on={real_t:.2f}；循环平移均值 {ts_shift.mean():.2f}，p={(ts_shift >= real_t).mean():.3f}；'
          f'随机掩码均值 {ts_rand.mean():.2f}，p={(ts_rand >= real_t).mean():.3f}')

    # 4) 成本与可执行形态 ------------------------------------------------
    fr = fr_cache[(10, 'full')]
    mask = m0.fillna(False)
    exg = ex.where(mask, 0.0)
    out = {}
    for tag, lo, hi in [('in', *G.IS_WIN), ('out', *G.OOS_WIN)]:
        e = exg.loc[lo:hi]
        frg = fr.loc[lo:hi].mul(mask.loc[lo:hi].astype(float), axis=0)
        to = float(turnover(frg))
        ann = float(e.mean() * G.ANN)
        cost = to * 2 * G.COST
        out[tag] = dict(ann_gross=round(ann, 4), to=round(to, 2), cost_ann=round(cost, 4),
                        net_ann=round(ann - cost, 4),
                        t=round(float(e.mean() / e.std() * np.sqrt(len(e))), 2),
                        n_on=int(mask.loc[lo:hi].sum()))
    T = pd.DataFrame(out).T.reset_index().rename(columns={'index': 'window'})
    T.to_csv(HERE / 'out_gate_strategy.csv', index=False)
    print('\n=== 只在 on 时持有 top20%（其余持基准）===')
    print(T.to_string(index=False))


if __name__ == '__main__':
    main()
