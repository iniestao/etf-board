"""
状态门控扫描：90 因子 × 6 门控（540 格）
=========================================
第 4 步只手工挑了 5 个 gate。这里把「把状态做成一等公民」推到底：
  90 个新因子 × {vol20 低/高, mom20 低/高, trend 低/高} = 540 格
规则严格分两段：**只用 in（2020–2023）选**，out（2024–2026）只看不选。

选种规则（事前定）：in 期
  in_t_on ≥ 2.0
  且 in_t_on − in_t_all ≥ 1.0（门控带来增幅）
  且 in_t_off < in_t_on − 1.0（关掉时明显更差）
报告这批评选在 out 的通过率（out_t_on ≥ 1.5），对比 540 格的基础通过率。
若入选组 out 表现不比基础高，说明「按 in 期扫描找门控」是数据挖掘。

输出 out_gate_scan.csv
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd

import graph as G

HERE = Path(__file__).parent


def main():
    from panel import load_universe
    from factors import FACTORS, compute_all
    from evaluate import forward_return, smooth, group_rank, mask_valid, layered

    P = load_universe()
    fs = compute_all(P, verbose=False)
    fwd = forward_return(P)
    S = pd.read_parquet(HERE / 'state.parquet')

    def rollq(s, win=252):
        return s.rolling(win, min_periods=120).rank(pct=True).shift(1).reindex(P.date)

    qv = rollq(S.vol20)
    qm = rollq(S.mom20)
    nav = (1 + S.mkt.fillna(0)).cumprod()
    trend = nav / nav.rolling(200, min_periods=120).mean()
    qt = rollq(trend)

    GATES = {
        'vol_low': qv <= 0.30, 'vol_high': qv >= 0.70,
        'mom_low': qm <= 0.30, 'mom_high': qm >= 0.70,
        'trend_low': qt <= 0.50, 'trend_high': qt > 0.50,
    }

    gdf = G.load().set_index('id')
    seeds = [k for k in FACTORS if bool(gdf.at[k, 'metrics'].get('wf'))]
    print(f'扫描 {len(seeds)} 因子 × {len(GATES)} 门控 = {len(seeds)*len(GATES)} 格')

    def st(ex, m):
        s = ex.where(m.reindex(ex.index).fillna(False)).dropna()
        if len(s) < 30:
            return np.nan, np.nan
        return round(float(s.mean() / s.std() * np.sqrt(len(s))), 2), round(float(s.mean() * G.ANN), 4)

    rows = []
    for i, k in enumerate(seeds, 1):
        sgn = FACTORS[k]['direction']
        fr = group_rank(mask_valid(smooth(fs[k] * sgn, 10), P), P.group, min_n=4)
        ex = layered(fr, fwd)['excess']
        for gname, m in GATES.items():
            rec = dict(factor=k, gate=gname)
            for tag, lo, hi in [('in', *G.IS_WIN), ('out', *G.OOS_WIN)]:
                e = ex.loc[lo:hi]
                mm = m.loc[lo:hi].fillna(False)
                rec[f'{tag}_t_on'], rec[f'{tag}_ann_on'] = st(e, mm)
                rec[f'{tag}_t_off'], rec[f'{tag}_ann_off'] = st(e, ~mm)
                rec[f'{tag}_t_all'] = round(float(e.mean() / e.std() * np.sqrt(len(e))), 2)
                rec[f'{tag}_n_on'] = int(mm.sum())
            rows.append(rec)
        if i % 30 == 0:
            print(f'  {i}/{len(seeds)}', flush=True)

    D = pd.DataFrame(rows)
    D.to_csv(HERE / 'out_gate_scan.csv', index=False)

    sel_rule = (D.in_t_on >= 2.0) & (D.in_t_on - D.in_t_all >= 1.0) & (D.in_t_off < D.in_t_on - 1.0)
    S_ = D[sel_rule].copy()
    print(f'\n=== in 期规则选中 {len(S_)} / {len(D)} 格 ===')
    print(f'in 入选格的 out_t_on 中位 {S_.out_t_on.median():.2f}；out 通过(t≥1.5) '
          f'{int((S_.out_t_on >= 1.5).sum())}/{len(S_)} ({(S_.out_t_on >= 1.5).mean():.0%})')
    print(f'全部 540 格的 out_t_on 中位 {D.out_t_on.median():.2f}；out 通过 '
          f'{int((D.out_t_on >= 1.5).sum())}/{len(D)} ({(D.out_t_on >= 1.5).mean():.0%})')
    print('\n入选格（按 out_t_on 排序）：')
    print(S_.sort_values('out_t_on', ascending=False)[
        ['factor', 'gate', 'in_t_all', 'in_t_on', 'in_t_off', 'out_t_all', 'out_t_on', 'out_t_off', 'out_ann_on']
    ].head(20).to_string(index=False))
    print('\n=== 全表 out_t_on 前 12（含未入选的）===')
    print(D.sort_values('out_t_on', ascending=False)[
        ['factor', 'gate', 'in_t_on', 'out_t_on', 'out_t_all', 'out_ann_on', 'out_t_off']
    ].head(12).to_string(index=False))


if __name__ == '__main__':
    main()
