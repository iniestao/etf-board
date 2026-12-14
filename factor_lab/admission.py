"""
准入与反过拟合（AlphaPROBE 落地方案 第 3 步）
=============================================
对每个因子节点做三组检验并写回图的状态：

  A 通道（利用）：Q_c > floor 且 Q_c 比父代高出 ≥ 1 个 t（t 统计量的标准误≈1）
  B 通道（探索）：Q_c > floor 且 max|ρ| < 0.5（与已有池不再是双胞胎）
  硬条件：① 盈亏平衡成本 > 2×实际单边成本（5bp → 10bp）
          ② 十分位/五分位单调性：D5−D1 > 0 且 Spearman(组序, 收益) ≥ 0.6
          ③ deflated t：t_out ≥ E[max t | N 次试验]，N=500（8 轮共试了几百个）
             + BH-FDR（q=0.05）

口径：Q = out 期（2024-01 ~ 2026-11）扣双边 5bp 的**多头净超额 t**，不是 IC/ICIR。
单调性只对 100 个新因子重算（面板 8 秒）；Alpha101 的逐日因子面板太大，
标注 mono=None（未检验），不把它当作通过。

结果分三档：
  admitted  通过 A/B + 全部硬条件（可进实盘候选池）
  watch     通过 A/B 但硬条件不过（留观察名单）
  rejected  其余；也保留图上，写清拒绝原因，防下次重复挖
"""
from __future__ import annotations

import json
from pathlib import Path
from statistics import NormalDist

import numpy as np
import pandas as pd

import graph as G

HERE = Path(__file__).parent
FLOOR_T = 1.5
RIGHT_COST_BP = 10.0   # 2 × 5bp 单边
N_TRIALS = 500
BH_Q = 0.05


def _deflated_t(n: int = N_TRIALS) -> float:
    g = 0.5772156649015329
    nd = NormalDist()
    return (1 - g) * nd.inv_cdf(1 - 1 / n) + g * nd.inv_cdf(1 - 1 / (n * np.e))


def monotonicity(fs: dict, P, direction: dict) -> pd.DataFrame:
    """对 100 个新因子算 out 期五分位单调性。"""
    from evaluate import forward_return, smooth, group_rank, mask_valid, layered
    fwd = forward_return(P)
    m = P.date >= pd.Timestamp(G.OOS_WIN[0])
    rows = []
    for k, f in fs.items():
        try:
            fr = group_rank(mask_valid(smooth(f * direction[k], 10), P), P.group).loc[m]
            lay = layered(fr, fwd.loc[m])
            lm = lay['layers'].mean()
            sp = pd.Series(lm.values).corr(pd.Series(range(1, len(lm) + 1)), method='spearman')
            rows.append(dict(id=k, mono_spearman=round(float(sp), 2),
                             d5_d1=round(float(lm.iloc[-1] - lm.iloc[0]), 5)))
        except Exception as e:  # 单因子失败不拖全表
            rows.append(dict(id=k, mono_spearman=np.nan, d5_d1=np.nan))
    return pd.DataFrame(rows)


def main():
    Gdf = G.load().set_index('id')
    fac = Gdf[Gdf.kind == 'factor']
    R = pd.read_csv(HERE / 'out_retriever.csv').set_index('id')

    # 单调性：重算 100 新因子
    print('计算 100 个新因子的五分位单调性…', flush=True)
    from panel import load_universe
    from factors import FACTORS, compute_all
    P = load_universe()
    fs = compute_all(P, verbose=False)
    dirs = {k: v['direction'] for k, v in FACTORS.items()}
    mono = monotonicity(fs, P, dirs).set_index('id')
    om = HERE / 'out_orthogonal_mono.csv'
    if om.exists():
        mo = pd.read_csv(om).set_index('id')
        mono = pd.concat([mono, mo[['mono_spearman', 'd5_d1']]])

    t_star = _deflated_t()
    rows = []
    for i, r in fac.iterrows():
        m = r.metrics
        out = m.get('out') or {}
        t = out.get('t_net', np.nan)
        be = out.get('be_bp', np.nan)
        net = out.get('net_ann', np.nan)
        wf = bool(m.get('wf'))
        parent = r.parents[0] if r.parents else None
        p_t = np.nan
        if parent in fac.index:
            p_t = (fac.at[parent, 'metrics'].get('out') or {}).get('t_net', np.nan)
        mc = R.at[i, 'maxcorr'] if i in R.index else np.nan
        ms = mono.at[i, 'mono_spearman'] if i in mono.index else np.nan
        d51 = mono.at[i, 'd5_d1'] if i in mono.index else np.nan

        q_ok = bool(wf and np.isfinite(t) and t >= FLOOR_T and net > 0)
        a_ok = bool(q_ok and np.isfinite(p_t) and (t - p_t) >= 1.0)
        b_ok = bool(q_ok and np.isfinite(mc) and mc < 0.5)
        hard_cost = bool(np.isfinite(be) and be >= RIGHT_COST_BP)
        if i in mono.index:
            hard_mono = bool(np.isfinite(ms) and ms >= 0.6 and d51 > 0)
            mono_state = 'pass' if hard_mono else 'fail'
        else:
            hard_mono = None
            mono_state = 'unchecked' if wf else 'na'
        # p 值（单侧：只认多头净超额为正的显著，负显著不算发现）
        p_val = float(1 - NormalDist().cdf(t)) if (np.isfinite(t) and t > 0) else 1.0
        hard_def = bool(np.isfinite(t) and t >= t_star)

        # BH-FDR：全表 201 个因子
        rows.append(dict(id=i, source=r.source, family=r.family, wf=wf,
                         t_out=round(t, 2) if np.isfinite(t) else None,
                         net_out=round(net, 4) if np.isfinite(net) else None,
                         be_bp=round(be, 1) if np.isfinite(be) else None,
                         maxcorr=round(mc, 3) if np.isfinite(mc) else None,
                         parent=parent, t_parent=round(p_t, 2) if np.isfinite(p_t) else None,
                         q_ok=q_ok, a_ok=a_ok, b_ok=b_ok,
                         hard_cost=hard_cost, mono=mono_state,
                         mono_spearman=round(ms, 2) if np.isfinite(ms) else None,
                         d5_d1=d51 if np.isfinite(d51) else None,
                         pval=p_val, deflated_t=round(t_star, 2), hard_deflated=hard_def))
    A = pd.DataFrame(rows)

    # BH-FDR（仅对有 wf 的 184 个）
    pv = A.pval.values
    ok = np.isfinite(pv)
    order = np.argsort(pv[ok])
    m = ok.sum()
    thresh = BH_Q * (np.arange(1, m + 1) / m)
    passed_sorted = pv[ok][order] <= thresh
    bh = np.zeros(m, dtype=bool)
    if passed_sorted.any():
        kmax = np.where(passed_sorted)[0].max()
        bh[order[:kmax + 1]] = True
    fdr = np.zeros(len(A), dtype=bool)
    fdr[np.where(ok)[0]] = bh
    A['fdr_pass'] = fdr

    # 判定
    def judge(x):
        if not x.wf or x.t_out is None:
            return 'rejected', ['无 wf 日序列，无法按净超额评估']
        rs = []
        if not x.q_ok:
            if x.t_out < FLOOR_T:
                rs.append(f't_out {x.t_out} < {FLOOR_T}')
            if x.net_out is not None and x.net_out <= 0:
                rs.append('净超额为负')
        if not (x.a_ok or x.b_ok):
            if x.q_ok:
                if not x.a_ok:
                    rs.append('A 通道：不高于父代 1 个 t')
                if not x.b_ok:
                    rs.append(f'B 通道：max|ρ| {x.maxcorr} ≥ 0.5')
        hard_rs = []
        if not x.hard_cost:
            hard_rs.append(f'盈亏平衡 {x.be_bp}bp < {RIGHT_COST_BP}bp')
        if x.mono == 'fail':
            hard_rs.append(f'单调性 {x.mono_spearman} < 0.6' if x.mono_spearman is not None else '单调性不过')
        if not x.hard_deflated:
            hard_rs.append(f'未过 deflated t（{x.deflated_t}）')
        if not x.fdr_pass:
            hard_rs.append('未过 BH-FDR')
        if (x.a_ok or x.b_ok) and not hard_rs and x.mono != 'fail':
            return 'admitted', []
        if x.q_ok and (x.a_ok or x.b_ok):
            return 'watch', rs + hard_rs
        return 'rejected', rs + hard_rs

    adj = A.apply(judge, axis=1)
    A['status'] = [a[0] for a in adj]
    A['reasons'] = ['；'.join(a[1]) for a in adj]
    A.to_csv(HERE / 'out_admission.csv', index=False)

    # 写回图
    recs = [json.loads(l) for l in open(G.GRAPH_FILE, encoding='utf-8') if l.strip()]
    amap = A.set_index('id')
    for rec in recs:
        if rec['id'] in amap.index:
            x = amap.loc[rec['id']]
            rec['status'] = str(x.status)
            rec['admission'] = dict(
                t_out=x.t_out, net_out=x.net_out, be_bp=x.be_bp, maxcorr=x.maxcorr,
                q_ok=bool(x.q_ok), a_ok=bool(x.a_ok), b_ok=bool(x.b_ok),
                hard_cost=bool(x.hard_cost), mono=str(x.mono),
                hard_deflated=bool(x.hard_deflated), fdr_pass=bool(x.fdr_pass),
                reasons=str(x.reasons))
    with open(G.GRAPH_FILE, 'w', encoding='utf-8') as fo:
        for r in recs:
            fo.write(json.dumps(r, ensure_ascii=False, default=lambda x: None) + '\n')

    print(A.status.value_counts().to_string())
    print('\n=== watch / admitted ===')
    cols = ['id', 't_out', 'net_out', 'be_bp', 'maxcorr', 'mono_spearman', 'a_ok', 'b_ok', 'hard_deflated', 'fdr_pass']
    print(A[A.status.isin(['admitted', 'watch'])][cols].to_string(index=False))
    print(f'\ndeflated t 阈值 {t_star:.2f}，通过 {int(A.hard_deflated.sum())} 个；FDR 通过 {int(A.fdr_pass.sum())} 个')
    print('单调性通过：', int((A.mono == 'pass').sum()), '失败：', int((A.mono == 'fail').sum()))
    print('\n最常见的拒绝原因（前 8）：')
    rs = pd.Series([x for s in A.reasons for x in str(s).split('；') if x])
    print(rs.value_counts().head(8).to_string())


if __name__ == '__main__':
    main()
