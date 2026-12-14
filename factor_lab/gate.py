"""
状态门控节点（AlphaPROBE 落地方案 第 4 步）
============================================
论文的图全是「无条件因子」。我们的研究（第三轮）已经证明状态是关键：
vol20 高位动量 IC 从 +0.05 翻 −0.04、mret20 高位反转翻正、trend 高位 PE 掉负。

这一步把状态做成一等公民：
  gate 节点 = parent × 1[state(t)]
  state 用**滚动 252 日分位**并 shift(1)（不用全样本分位，不偷看未来）
  评估在条件子样本内做，同时报告「开 / 关」两态，防止只在有利状态好看
  深度 +1（天然带深度惩罚，避免无节制叠条件）

输出：out_gate.csv；gate 与 state 节点写回 factor_graph.jsonl。
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

import graph as G

HERE = Path(__file__).parent
WIN = 252
MINP = 120


def _cmp(x: pd.Series, thr: float, hi: bool) -> pd.Series:
    return (x >= thr) if hi else (x <= thr)


def _stat(ex: pd.Series, mask: pd.Series) -> dict:
    s = ex.where(mask.reindex(ex.index).fillna(False)).dropna()
    if len(s) < 60:
        return dict(t=None, ann=None, n=int(len(s)))
    return dict(t=round(float(s.mean() / s.std() * np.sqrt(len(s))), 2),
                ann=round(float(s.mean() * G.ANN), 4), n=int(len(s)))


def main():
    from panel import load_universe
    from factors import FACTORS, compute_all
    from evaluate import forward_return, smooth, group_rank, mask_valid, layered

    P = load_universe()
    fs = compute_all(P, verbose=False)
    fwd = forward_return(P)
    S = pd.read_parquet(HERE / 'state.parquet')

    # 滚动分位（t 日用 t−1 及之前的状态，shift(1)）
    q_vol = S.vol20.rolling(WIN, min_periods=MINP).rank(pct=True).shift(1)
    q_mom = S.mom20.rolling(WIN, min_periods=MINP).rank(pct=True).shift(1)
    nav = (1 + S.mkt.fillna(0)).cumprod()
    trend = nav / nav.rolling(200, min_periods=MINP).mean()
    q_trend = trend.rolling(WIN, min_periods=MINP).rank(pct=True).shift(1)
    q_basis = S.basis_avg.rolling(WIN, min_periods=MINP).rank(pct=True).shift(1)

    STATES = {
        'STATE_VOL20': dict(desc='20 日已实现波动率滚动 252 日分位（shift 1）', q=q_vol),
        'STATE_MOM20': dict(desc='宽基等权 20 日收益滚动分位', q=q_mom),
        'STATE_TREND': dict(desc='宽基净值 / MA200，滚动 252 日分位', q=q_trend),
        'STATE_BASIS': dict(desc='股指期货年化基差（IF/IC/IM/IH 均值，贴水为负）滚动 252 日分位', q=q_basis),
    }

    GATES = [
        dict(id='GATE_MOM20_VOLLOW', parent='MOM20', state='STATE_VOL20', op='<=', thr=0.30,
             why='vol20 高位动量翻负 → 动量只在低波动时用'),
        dict(id='GATE_MOM20_VOLHIGH', parent='MOM20', state='STATE_VOL20', op='>=', thr=0.70,
             why='对照组：备忘录说高波动应切反转，这里预期变差'),
        dict(id='GATE_REV10_MOMHIGH', parent='REV10', state='STATE_MOM20', op='>=', thr=0.70,
             why='mret20 高位时反转族 IC 从 −0.05 翻 +0.05'),
        dict(id='GATE_PE_TRENDLOW', parent='PE', state='STATE_TREND', op='<=', thr=0.50,
             why='trend 高位 PE 掉负 → PE 是防守型，只在趋势弱时用'),
        dict(id='GATE_PE_VOLHIGH', parent='PE', state='STATE_VOL20', op='>=', thr=0.70,
             why='PE 防守属性是否只在高波动时生效'),
        dict(id='GATE_MOM20_BASISLOW', parent='MOM20', state='STATE_BASIS', op='<=', thr=0.30,
             why='基差贴水深处（情绪悲观）动量是否更有效（正交数据：股指期货基差）'),
        dict(id='GATE_MOM20_BASISHIGH', parent='MOM20', state='STATE_BASIS', op='>=', thr=0.70,
             why='对照：基差升水 / 情绪热时的动量（正交数据：股指期货基差）'),
    ]

    # 先把每个 parent 的日超额序列算出来
    ex_cache = {}
    for g in GATES:
        p = g['parent']
        if p in ex_cache:
            continue
        sgn = FACTORS[p]['direction']
        fr = group_rank(mask_valid(smooth(fs[p] * sgn, 10), P), P.group)
        ex_cache[p] = layered(fr, fwd)['excess']

    rows = []
    for g in GATES:
        ex = ex_cache[g['parent']]
        q = STATES[g['state']]['q'].reindex(P.date)
        mask = _cmp(q, g['thr'], g['op'] == '>=')
        rec = dict(id=g['id'], parent=g['parent'], state=g['state'],
                   rule=f"{g['state']} {g['op']} {g['thr']}", why=g['why'])
        for tag, lo, hi in [('in', *G.IS_WIN), ('out', *G.OOS_WIN)]:
            e = ex.loc[lo:hi]
            m = mask.loc[lo:hi]
            a = _stat(e, m)
            b = _stat(e, ~m.fillna(False))
            c = _stat(e, pd.Series(True, index=e.index))
            rec.update({f'{tag}_t_on': a['t'], f'{tag}_ann_on': a['ann'],
                        f'{tag}_t_off': b['t'], f'{tag}_ann_off': b['ann'],
                        f'{tag}_t_all': c['t'], f'{tag}_ann_all': c['ann'],
                        f'{tag}_n_on': a['n']})
        # 判定：无条件时是整体有效？门控后条件期显著更高且关闭期不更好
        ok = (rec['out_t_on'] is not None and rec['out_t_all'] is not None and
              rec['out_t_on'] > rec['out_t_all'] + 0.5 and rec['out_t_on'] >= 1.0 and
              (rec['out_t_off'] is None or rec['out_t_on'] > rec['out_t_off']))
        rec['status'] = 'candidate' if ok else 'rejected'
        rows.append(rec)

    T = pd.DataFrame(rows)
    T.to_csv(HERE / 'out_gate.csv', index=False)
    print(T[['id', 'rule', 'in_t_all', 'in_t_on', 'in_t_off', 'out_t_all', 'out_t_on', 'out_t_off', 'status']].to_string(index=False))

    # ---- 写回图：先删旧的 gate/state 节点再追加
    recs = [json.loads(l) for l in open(G.GRAPH_FILE, encoding='utf-8') if l.strip()]
    recs = [r for r in recs if r['kind'] not in ('gate',) and not str(r['id']).startswith('STATE_')]

    for sid, s in STATES.items():
        recs.append(dict(id=sid, kind='state', source='state.parquet', family='state',
                         desc=s['desc'], parents=['ROOT_STATE'], edge_type='state',
                         depth=1, created_at=G.DATE_TAG, universe=G.UNIVERSE, horizon=G.HORIZON,
                         status='root', uses=0, metrics={}, notes='滚动 252 日分位，shift(1)'))
    depth_map = {r['id']: r['depth'] for r in recs}
    for _, x in T.iterrows():
        recs.append(dict(id=x.id, kind='gate', source='gate.py', family='state gate',
                         desc=f"{x.parent} × 1[{x.rule}]", parents=[x.parent, x.state],
                         edge_type='gate', depth=int(depth_map.get(x.parent, 1)) + 1,
                         created_at=G.DATE_TAG, universe=G.UNIVERSE, horizon=G.HORIZON,
                         status=x.status, uses=0,
                         metrics={k: (None if pd.isna(v) else (float(v) if isinstance(v, (int, float, np.floating)) else v))
                                  for k, v in x.items() if k not in ('id', 'parent', 'state', 'rule', 'why', 'status')},
                         notes=x.why + '；开/关两态分别评估'))
    with open(G.GRAPH_FILE, 'w', encoding='utf-8') as fo:
        for r in recs:
            fo.write(json.dumps(r, ensure_ascii=False, default=lambda x: None) + '\n')
    print(f'写入 {len(T)} 个 gate 节点、{len(STATES)} 个 state 节点')
    G.write_summary()


if __name__ == '__main__':
    main()
