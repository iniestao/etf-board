"""
贝叶斯因子检索器（AlphaPROBE 落地方案 第 2 步）
================================================
按论文公式给图里每个因子打「下一个该往哪儿挖」的分：

    Prior  = σ(z(Q)) · (1−γ)^depth · (1−ω)^max(0, uses−2)
    Like   = 叶子：(1 − max|ρ|) · (1 − 结构相似)
             非叶子：子代增益 · (1 − ρ父-子) · (1 − 子代间 ρ)
    Score  = Prior · Like

我们改了两处（见研读备忘录 5.2）：
  - Q 用「扣成本后的 in 期多头净超额 t」（2020–2023），不是 ICIR；
    out（2024–2026）只打印出来做检验，绝不进打分。
  - 新颖度用 **max|ρ|**（out_corr 因子值相关），不是对全池的平均相关。
  - 结构相似用描述文本的字符 bigram Jaccard；语义相似（embedding）暂不做，不接 LLM。
  - 非叶子的子代增益只认「晚于父节点出生」的子代——本图里的 window 边是历史
    已发生的分支，不涉及时间穿越。

输出：out_retriever.csv，并写回 factor_graph.jsonl 的 retriever 字段。
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import pandas as pd

import graph as G

HERE = Path(__file__).parent
GAMMA = 0.05     # 深度惩罚
OMEGA = 0.10     # 检索惩罚
WF = 'wf_ex.parquet'


def _sigmoid(x):
    return 1.0 / (1.0 + np.exp(-x))


def _bigrams(s: str) -> set:
    s = ''.join(ch for ch in str(s) if ch.strip())
    return {s[i:i + 2] for i in range(len(s) - 1)} if len(s) >= 2 else {s}


def _jaccard(a: set, b: set) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def build_corr(G_df: pd.DataFrame) -> pd.DataFrame:
    """184 个有 wf 序列的因子之间的 |ρ| 矩阵。
    100 个新因子用 out_corr.csv（因子值相关，现成的、口径就是备忘录引用的那个）；
    涉及 Alpha101 的配对用 in 期日超额序列相关（同为 0~1 的策略重叠度）。"""
    ids = G_df[(G_df.kind == 'factor') & (G_df.metrics.map(lambda m: m.get('wf')))].id.tolist()
    id_set = set(ids)
    C = pd.DataFrame(np.nan, index=ids, columns=ids)

    w = pd.read_parquet(HERE / WF).loc[G.IS_WIN[0]:G.IS_WIN[1]]
    orth = HERE / 'orth_ex.parquet'
    if orth.exists():
        o = pd.read_parquet(orth).reindex(w.index)
        panel = pd.concat([w, o], axis=1)
    else:
        panel = w
    ex = panel.reindex(columns=ids).corr().abs()
    C.loc[:, :] = ex.values

    oc = pd.read_csv(HERE / 'out_corr.csv', index_col=0).abs()
    keep = [c for c in oc.columns if c in id_set]
    for a in keep:
        for b in keep:
            if a != b:
                C.at[a, b] = oc.at[a, b]
    arr = C.to_numpy().copy()
    np.fill_diagonal(arr, 0.0)
    C = pd.DataFrame(arr, index=ids, columns=ids)
    return C


def retrieve(verbose: bool = True) -> pd.DataFrame:
    Gdf = G.load()
    Gdf = Gdf.set_index('id')
    fac = Gdf[Gdf.kind == 'factor'].copy()
    fac['wf'] = fac.metrics.map(lambda m: bool(m.get('wf')))
    fac['q'] = fac.metrics.map(lambda m: (m.get('in') or {}).get('t_net', np.nan))
    fac['q_out'] = fac.metrics.map(lambda m: (m.get('out') or {}).get('t_net', np.nan))
    fac['net_out'] = fac.metrics.map(lambda m: (m.get('out') or {}).get('net_ann', np.nan))
    cand = fac[fac.wf].copy()

    C = build_corr(Gdf.reset_index())
    maxcorr = C.max(axis=1)
    maxcorr.name = 'maxcorr'

    # 结构相似：描述文本 bigram Jaccard 的均值（对全部候选）
    descs = {i: _bigrams(r.desc) for i, r in cand.iterrows()
             if str(r.source) in ('new', 'orth')}
    struct = {}
    for i in cand.index:
        if i not in descs:
            struct[i] = 0.0
            continue
        sims = [_jaccard(descs[i], descs[j]) for j in descs if j != i]
        struct[i] = float(np.mean(sims)) if sims else 0.0
    cand['struct'] = pd.Series(struct)

    # 非叶子判定：有成功子代（status in pool/probation）的节点
    children = {}
    for i in cand.index:
        ps = Gdf.at[i, 'parents']
        for p in ps:
            if p in cand.index:
                children.setdefault(p, []).append(i)
    children = {p: [c for c in cs if Gdf.at[c, 'status'] in ('pool', 'probation')]
                for p, cs in children.items()}
    is_nlf = {p: len(cs) >= 1 for p, cs in children.items()}

    # Q 标准化（只用有 wf 的因子；稳健：中位数/IQR 截断）
    q = cand.q.astype(float)
    z = (q - q.mean()) / q.std(ddof=0)
    z = z.clip(-3, 3).fillna(0.0)

    rows = []
    for i in cand.index:
        d = float(Gdf.at[i, 'depth'])
        uses = float(Gdf.at[i, 'uses'])
        prior = float(_sigmoid(z[i])) * (1 - GAMMA) ** d * (1 - OMEGA) ** max(0.0, uses - 2)
        mc = float(maxcorr.get(i, np.nan))
        st = float(cand.at[i, 'struct'])
        if not np.isfinite(mc):
            mc = 1.0
        if is_nlf.get(i):
            cs = children[i]
            gains = [max(0.0, (cand.at[c, 'q'] - q[i]) / max(abs(q[i]), 0.5)) for c in cs]
            pg = float(np.mean(gains)) if gains else 0.0
            spa_pc = 1.0 - float(np.mean([C.at[i, c] for c in cs]))
            if len(cs) >= 2:
                cc = [C.at[a, b] for k, a in enumerate(cs) for b in cs[k + 1:]]
                spa_cc = 1.0 - float(np.mean(cc))
            else:
                spa_cc = 1.0
            like = max(pg, 0.01) * max(spa_pc, 0.05) * max(spa_cc, 0.05)
            kind = 'nlf'
        else:
            like = max(0.0, 1 - mc) * (0.5 + 0.5 * (1 - st))   # 结构项权重减半，避免文本噪声主导
            kind = 'leaf'
        rows.append(dict(id=i, family=Gdf.at[i, 'family'], source=Gdf.at[i, 'source'],
                         depth=int(d), uses=int(uses), q_in=round(float(q[i]), 2) if np.isfinite(q[i]) else None,
                         t_out=round(float(cand.at[i, 'q_out']), 2) if np.isfinite(cand.at[i, 'q_out']) else None,
                         prior=round(prior, 4), like=round(float(like), 4),
                         score=round(prior * float(like), 5), maxcorr=round(mc, 3),
                         struct=round(st, 3), nlf=kind))

    R = pd.DataFrame(rows).sort_values('score', ascending=False).reset_index(drop=True)
    R['rank'] = R.index + 1
    R.to_csv(HERE / 'out_retriever.csv', index=False)

    # 写回图
    recs = [json.loads(l) for l in open(G.GRAPH_FILE, encoding='utf-8') if l.strip()]
    rmap = R.set_index('id')
    for r in recs:
        if r['id'] in rmap.index:
            x = rmap.loc[r['id']]
            r['retriever'] = dict(score=float(x.score), rank=int(x['rank']),
                                  q_in=x.q_in, maxcorr=float(x.maxcorr),
                                  like=float(x.like), nlf=str(x.nlf))
    with open(G.GRAPH_FILE, 'w', encoding='utf-8') as fo:
        for r in recs:
            fo.write(json.dumps(r, ensure_ascii=False, default=lambda x: None) + '\n')

    if verbose:
        print(f'候选 {len(R)} 个（有 wf 序列）')
        print('\nTop 15：')
        print(R.head(15)[['rank', 'id', 'family', 'q_in', 'maxcorr', 'prior', 'like', 'score', 'nlf', 't_out']].to_string(index=False))
        print('\n=== 事后检验（out 没参与打分）===')
        top = R.head(15)
        print(f"top15 的 out 净超额 t 中位 {top.t_out.median():.2f} / 均值 {top.t_out.mean():.2f}")
        print(f"全池 的 out 净超额 t 中位 {R.t_out.median():.2f} / 均值 {R.t_out.mean():.2f}")
        print(f"top15 中 out t>1.5 比例 {(top.t_out > 1.5).mean():.0%}；全池 {(R.t_out > 1.5).mean():.0%}")
    return R


if __name__ == '__main__':
    retrieve()
