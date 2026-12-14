"""
最小试点：三种选种策略同预算对比（AlphaPROBE 5.5）
====================================================
生成器固定（规则变异，不接 LLM），每个种子生成 4 个变异：
    gate_vol_low   f × 1[vol20 滚动分位 ≤ 0.3]
    gate_vol_high  f × 1[vol20 滚动分位 ≥ 0.7]
    zscore60       因子值 60 日时序 z-score
    smooth5        因子值 5 日均值（降换手）

预算固定 25 种子 × 4 变异 = 100 候选 / 策略；三种选种策略：
    random     固定种子随机 25 个
    heuristic  按 in 期（2020–2023）净超额 t 排序 top 25（不看深度、不看相关性）
    bayes      检索器（第 2 步）score 排序 top 25

评估只用 OOS（2024-01 ~ 2026-11），与 out_cross 同口径（EMA10、5 日持有折算日、
top20% 多头 − 全池、双边 5bp）。通过 = 净超额 t≥1.5 且净>0 且 be≥10bp 且
(maxcorr<0.5 或 比种子 t 高 ≥1)。maxcorr 用候选 OOS 日超额序列 vs 池 184 因子。

输出 out_pilot.csv / out_pilot_summary.csv
"""
from __future__ import annotations

import time
from pathlib import Path

import numpy as np
import pandas as pd

import graph as G

HERE = Path(__file__).parent
SEED_N = 25
N_RANDOM_SEED = 20261214
VARIANTS = ['gate_vol_low', 'gate_vol_high', 'zscore60', 'smooth5']
START = '2022-06-01'


def main():
    from panel import load_universe
    from factors import FACTORS, compute_all
    from evaluate import forward_return, smooth, group_rank, mask_valid, layered, turnover

    P = load_universe()
    fs = compute_all(P, verbose=False)
    fwd = forward_return(P)
    S = pd.read_parquet(HERE / 'state.parquet')
    q_vol = S.vol20.rolling(252, min_periods=120).rank(pct=True).shift(1).reindex(P.date)
    m_lo = (q_vol <= 0.30).fillna(False)
    m_hi = (q_vol >= 0.70).fillna(False)

    # 候选种子：100 新因子中有 wf 的（90 个）
    gdf = G.load().set_index('id')
    R = pd.read_csv(HERE / 'out_retriever.csv').set_index('id')
    seeds = [k for k in FACTORS if bool(gdf.at[k, 'metrics'].get('wf'))]
    t_in = {k: (gdf.at[k, 'metrics'].get('in') or {}).get('t_net', np.nan) for k in seeds}
    t_out_parent = {k: (gdf.at[k, 'metrics'].get('out') or {}).get('t_net', np.nan) for k in seeds}

    rng = np.random.default_rng(N_RANDOM_SEED)
    picks = {
        'random': list(rng.choice(seeds, SEED_N, replace=False)),
        'heuristic': sorted(seeds, key=lambda k: -t_in[k])[:SEED_N],
        'bayes': sorted(seeds, key=lambda k: -R.at[k, 'score'])[:SEED_N] if all(k in R.index for k in seeds) else None,
    }
    # 若 bayes 有空值，退回全部 184 池内排名
    if picks['bayes'] is None:
        picks['bayes'] = sorted([k for k in seeds if k in R.index], key=lambda k: -R.at[k, 'score'])[:SEED_N]

    print('种子重叠：',
          {k: len(set(v)) for k, v in picks.items()},
          'random∩bayes', len(set(picks['random']) & set(picks['bayes'])),
          'heuristic∩bayes', len(set(picks['heuristic']) & set(picks['bayes'])))

    # 池的 OOS 日超额（用于 maxcorr）
    wf = pd.read_parquet(HERE / 'wf_ex.parquet')
    pool_ex = wf.loc[G.OOS_WIN[0]:G.OOS_WIN[1]]

    # 因子值限定在 START 之后，减少内存与算力
    fs = {k: v.loc[START:].astype(np.float32) for k, v in fs.items()}
    fwd_s = fwd.loc[START:]
    date_s = P.date[P.date >= pd.Timestamp(START)]
    # P 的 mask 用切片后的
    ok = (P.close.loc[START:].notna() & (P.amount.loc[START:] > 5e6))
    group = P.group

    def make_variant(base: pd.DataFrame, v: str) -> pd.DataFrame:
        if v == 'gate_vol_low':
            return base.where(m_lo.loc[base.index], np.nan)
        if v == 'gate_vol_high':
            return base.where(m_hi.loc[base.index], np.nan)
        if v == 'zscore60':
            mu = base.rolling(60, min_periods=30).mean()
            sd = base.rolling(60, min_periods=30).std()
            return (base - mu) / sd.replace(0, np.nan)
        if v == 'smooth5':
            return base.rolling(5, min_periods=3).mean()
        raise KeyError(v)

    def eval_one(v: pd.DataFrame, sgn: float) -> dict | None:
        f = (v * sgn).where(ok)
        fr = group_rank(smooth(f, 10), group, min_n=4)
        fr_oos = fr.loc[G.OOS_WIN[0]:G.OOS_WIN[1]]
        fw_oos = fwd_s.loc[G.OOS_WIN[0]:G.OOS_WIN[1]]
        lay = layered(fr_oos, fw_oos)
        ex = lay['excess'].dropna()
        if len(ex) < 60:
            return None
        to = float(turnover(fr_oos))
        m, sd = ex.mean(), ex.std()
        cost_d = to * 2 * 0.0005 / 244
        t_net = (m - cost_d) / sd * np.sqrt(len(ex)) if sd > 0 else np.nan
        net_ann = m * 244 - to * 2 * 0.0005
        be = (m * 244 / (2 * to) * 1e4) if to > 0 else np.nan
        # 与池的 maxcorr（OOS 日超额序列）
        c = pool_ex.corrwith(ex)
        mc = float(c.abs().max())
        return dict(t=round(float(t_net), 2), net=round(float(net_ann), 4),
                    to=round(to, 2), be=round(float(be), 1), mc=round(mc, 3))

    rows = []
    t0 = time.time()
    cache = {}
    for strat, seed_list in picks.items():
        for k in seed_list:
            sgn = FACTORS[k]['direction']
            for v in VARIANTS:
                key = (k, v)
                if key not in cache:
                    try:
                        vals = make_variant(fs[k], v)
                        cache[key] = eval_one(vals, sgn)
                    except Exception as e:
                        cache[key] = None
                r = cache[key]
                if r is None:
                    continue
                passed = bool(r['t'] >= 1.5 and r['net'] > 0 and r['be'] >= 10 and
                              (r['mc'] < 0.5 or (r['t'] - t_out_parent[k]) >= 1.0))
                rows.append(dict(strategy=strat, seed=k, variant=v, t_out=r['t'], net_out=r['net'],
                                 to=r['to'], be_bp=r['be'], maxcorr=r['mc'],
                                 t_parent=t_out_parent[k], passed=passed))
        print(f'{strat} 完成，{time.time()-t0:.0f}s', flush=True)

    D = pd.DataFrame(rows)
    D.to_csv(HERE / 'out_pilot.csv', index=False)

    S_ = D.groupby('strategy').agg(
        n=('passed', 'size'), passed=('passed', 'sum'),
        pass_rate=('passed', 'mean'),
        t_med=('t_out', 'median'), t_mean=('t_out', 'mean'),
        mc_med=('maxcorr', 'median'),
        repeat_rate=('maxcorr', lambda s: float((s > 0.8).mean())),
    ).reset_index()
    S_['pass_rate'] = (S_.pass_rate * 100).round(1)
    S_['t_med'] = S_.t_med.round(2)
    S_['t_mean'] = S_.t_mean.round(2)
    S_['mc_med'] = S_.mc_med.round(3)
    S_['repeat_rate'] = (S_.repeat_rate * 100).round(1)
    S_.to_csv(HERE / 'out_pilot_summary.csv', index=False)
    print('\n=== 试点汇总（100 候选 / 策略）===')
    print(S_.to_string(index=False))
    print('\n变异类型通过率：')
    print(D.groupby('variant').agg(passed=('passed', 'sum'), n=('passed', 'size'),
                                   t_med=('t_out', 'median')).to_string())


if __name__ == '__main__':
    main()
