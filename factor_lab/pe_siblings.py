"""
PE 的同父变异（备忘录 6·假设 2）
=================================
PE（净涨幅 / 路径总长度）是唯一两期都站得住的量价因子（out t_net 1.98）。
固定父节点 PE，生成 10 个深度 1–2 的变异，检验是否「增益大于噪声」：

  窗口    PE10 / PE30 / PE60
  路径    PE_STD   |r20| / (σ20·√20)      —— 路径长度换成波动率
          PE_SIGNED r20 / Σ|r|             —— 去掉绝对值
  时序    PE_RANK60 / PE_TSZ60 / PE_SMOOTH5
  门控    PE_VOLLOW（vol_q≤0.3） / PE_VOLHIGH（vol_q≥0.7）

评估与 wf_ex 同口径：EMA(hl=10)、组内 rank（min_n=4）、top20% 多头 − 全池、
5 日持有折算到日、双边 5bp。in=2020–2023 只用来对照，判增益看 out=2024–2026。
Δ 增益 = 变异 out 净超额 t − PE out 净超额 t（同一次计算，避免口径误差）。

输出 out_pe_siblings.csv；通过者写入 factor_graph.jsonl（kind=mutation，父=PE）。
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

import graph as G

HERE = Path(__file__).parent


def main():
    from panel import load_universe
    from evaluate import forward_return, smooth, group_rank, mask_valid, layered, turnover, ic_series, ic_stats

    P = load_universe()
    fwd = forward_return(P)
    r = P.close.pct_change(fill_method=None)
    S = pd.read_parquet(HERE / 'state.parquet')
    qv = S.vol20.rolling(252, min_periods=120).rank(pct=True).shift(1).reindex(P.date)

    def pe_n(n):
        return P.close.pct_change(n, fill_method=None).abs() / r.abs().rolling(n, min_periods=int(n * .75)).sum().replace(0, np.nan)

    net20 = P.close.pct_change(20, fill_method=None).abs()
    path20 = r.abs().rolling(20, min_periods=15).sum().replace(0, np.nan)
    pe = net20 / path20
    V = {
        'PE': (pe, '基线：净涨幅(20)/路径长度(20)'),
        'PE10': (pe_n(10), '窗口 10'),
        'PE30': (pe_n(30), '窗口 30'),
        'PE60': (pe_n(60), '窗口 60'),
        'PE_STD': (net20 / (r.rolling(20, min_periods=15).std() * np.sqrt(20)).replace(0, np.nan), '路径长度换成 σ20·√20'),
        'PE_SIGNED': (P.close.pct_change(20, fill_method=None) / path20, '净涨幅带符号'),
        'PE_RANK60': (pe.rolling(60, min_periods=30).rank(pct=True), 'PE 的 60 日时序分位'),
        'PE_TSZ60': ((pe - pe.rolling(60, min_periods=30).mean()) / pe.rolling(60, min_periods=30).std().replace(0, np.nan), 'PE 的 60 日 z-score'),
        'PE_SMOOTH5': (pe.rolling(5, min_periods=3).mean(), 'PE 5 日平滑'),
        'PE_VOLLOW': (pe.where(qv <= 0.30), 'PE × 1[vol_q≤0.3]'),
        'PE_VOLHIGH': (pe.where(qv >= 0.70), 'PE × 1[vol_q≥0.7]'),
    }

    pool_oos = pd.read_parquet(HERE / 'wf_ex.parquet').loc[G.OOS_WIN[0]:G.OOS_WIN[1]]

    rows = []
    for name, (v, desc) in V.items():
        fr = group_rank(mask_valid(smooth(v, 10), P), P.group, min_n=4)
        ex = layered(fr, fwd)['excess']
        rec = dict(id=name, desc=desc)
        for tag, lo, hi in [('in', *G.IS_WIN), ('out', *G.OOS_WIN)]:
            e = ex.loc[lo:hi]
            to = float(turnover(fr.loc[lo:hi]))
            st = G.block_stats(e, to)
            ics = ic_stats(ic_series(fr.loc[lo:hi], fwd.loc[lo:hi]))
            rec[f'{tag}_t'] = st.get('t_net')
            rec[f'{tag}_ann'] = st.get('net_ann')
            rec[f'{tag}_be'] = st.get('be_bp')
            rec[f'{tag}_to'] = round(to, 1)
            rec[f'{tag}_t_ic'] = round(ics['t'], 2) if np.isfinite(ics['t']) else None
        lay = layered(fr.loc[G.OOS_WIN[0]:G.OOS_WIN[1]], fwd.loc[G.OOS_WIN[0]:G.OOS_WIN[1]])
        lm = lay['layers'].mean()
        rec['mono_out'] = round(float(pd.Series(lm.values).corr(pd.Series(range(1, len(lm) + 1)), method='spearman')), 2)
        rec['maxcorr'] = round(float(pool_oos.corrwith(ex.loc[G.OOS_WIN[0]:G.OOS_WIN[1]]).abs().max()), 3)
        rows.append(rec)

    D = pd.DataFrame(rows)
    base_t = float(D.loc[D.id == 'PE', 'out_t'].iloc[0])
    D['delta_t_out'] = (D.out_t - base_t).round(2)
    D['verdict'] = np.where((D.id != 'PE') & (D.delta_t_out >= 1.0) & (D.out_t >= 1.5), 'upgrade',
                            np.where(D.id == 'PE', 'parent', 'reject'))
    D.to_csv(HERE / 'out_pe_siblings.csv', index=False)
    print('同一口径的父节点 t_out =', base_t)
    print(D[['id', 'in_t', 'out_t', 'delta_t_out', 'out_ann', 'out_to', 'out_be', 'mono_out', 'maxcorr', 'verdict']].to_string(index=False))

    # 写回图（kind=mutation，避免污染 factor 的统计口径）
    recs = [json.loads(l) for l in open(G.GRAPH_FILE, encoding='utf-8') if l.strip()]
    recs = [x for x in recs if x['kind'] != 'mutation']
    for _, x in D.iterrows():
        if x.id == 'PE':
            continue
        recs.append(dict(
            id=f"PEVAR_{x.id}", kind='mutation', source='pe_siblings.py', family='G 路径形态',
            desc=f'PE 变异：{x.desc}', parents=['PE'], edge_type='mutation', depth=2,
            created_at=G.DATE_TAG, universe=G.UNIVERSE, horizon=G.HORIZON,
            status='candidate' if x.verdict == 'upgrade' else 'rejected', uses=0,
            metrics=dict(
                **{k: (None if pd.isna(v) else float(v)) for k, v in x.items()
                   if k not in ('id', 'desc', 'verdict')},
                verdict=str(x.verdict)),
            notes=f"Δout t = {x.delta_t_out:+.2f} vs PE"))
    with open(G.GRAPH_FILE, 'w', encoding='utf-8') as fo:
        for x in recs:
            fo.write(json.dumps(x, ensure_ascii=False, default=lambda z: None) + '\n')
    G.write_summary()
    print(f'\n写入 {len(D)-1} 个 mutation 节点；upgrade {int((D.verdict=="upgrade").sum())} 个')


if __name__ == '__main__':
    main()
