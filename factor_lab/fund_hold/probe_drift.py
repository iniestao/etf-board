# -*- coding: utf-8 -*-
"""第 22 轮 补充 3：把 SIM_anc 当持仓、按行业指数收益「被动漂移」，看半年后还准不准"""
import numpy as np, pandas as pd
import eval_methods as EM
from pathlib import Path

HERE = Path(__file__).resolve().parent
LAB = HERE.parent
OUT = HERE / 'probe_out2'


def main():
    ret = EM.load_returns()
    meta = pd.read_csv(LAB / 'stock_meta.csv', dtype={'code': str})
    meta['code'] = meta.code.str.zfill(6)
    meta = meta.dropna(subset=['industry']).drop_duplicates('code')
    ind = EM.build_industry(ret, meta); ind_np = ind.to_numpy(np.float32)
    dates = ind.index.to_list(); date2i = {d: i for i, d in enumerate(dates)}
    ind_cols = list(ind.columns)

    H = pd.read_csv(OUT / 'holdings.csv', dtype={'fund': str, 'code': str})
    H['code'] = H.code.str.zfill(6); H = H.drop_duplicates(['fund', 'quarter', 'code'])
    Hn = H.groupby(['fund', 'quarter']).size().rename('n').reset_index()
    H['industry'] = H.code.map(meta.set_index('code').industry.to_dict())
    Tr = H[H.quarter.isin(EM.TRUTH_Q)].merge(Hn, on=['fund', 'quarter'])
    Tr = Tr[Tr.n >= 30].copy(); Tr['ind'] = Tr.industry.fillna('未分类')
    truth = Tr.groupby(['fund', 'quarter', 'ind']).pct.sum().unstack(fill_value=0.0)

    HZ = pd.read_csv(OUT / 'hypz.csv', dtype={'fund': str})
    hz = HZ.groupby(['fund', 'date']).pct.sum().reset_index()
    hz['q'] = hz.date.map(lambda d: f'{d[:4]}Q{(int(d[5:7]) - 1) // 3 + 1}')
    anchor = hz.set_index(['fund', 'q']).pct

    rec = []
    for f in sorted(Tr.fund.unique()):
        for iq in range(1, len(EM.TRUTH_Q)):
            q0, q1 = EM.TRUTH_Q[iq - 1], EM.TRUTH_Q[iq]
            if (f, q0) not in truth.index or (f, q1) not in truth.index or (f, EM.TRUTH_Q[iq - 2]) not in truth.index:
                continue
            T0, T1 = EM.QDATE[q0], EM.QDATE[q1]
            ti0 = date2i.get(T0)
            if ti0 is None:
                continue
            # q0 时点可得的模拟组合
            pall = truth.loc[(f, EM.TRUTH_Q[iq - 2])]
            pn = (pall.reindex(ind_cols).fillna(0.0) / max(pall.sum(), 1e-6)).to_numpy()
            have = [x for x in H[H.fund == f].quarter.unique() if EM.q_disc(x) <= T0]
            aq = max(have) if have else None
            h10 = H[(H.fund == f) & (H.quarter == aq)] if aq else None
            w10 = np.zeros(len(ind_cols)); w10_all = 0.0
            if h10 is not None and len(h10):
                gg = h10.dropna(subset=['industry']).groupby('industry').pct.sum() / 100.0
                w10 = gg.reindex(ind_cols).fillna(0.0).to_numpy(); w10_all = float(gg.sum())
            ah = [x for x in hz[hz.fund == f].q if EM.q_disc(x) <= T0]
            anc = float(anchor.get((f, max(ah)), 85.0)) / 100 if ah else 0.85
            w0 = w10 + max(anc - w10_all, 0.0) * pn

            # 漂移：持仓不动，行业指数收益复利
            X1 = ind_np[ti0 + 1: date2i[T1] + 1] / 100.0  # 需要用收益率非百分比 -> ind 是小数
            X1 = ind_np[ti0 + 1: date2i[T1] + 1]
            w = w0.copy()
            for t in range(X1.shape[0]):
                r = X1[t]
                if not np.isfinite(r).all():
                    continue
                w = w * (1 + r)
                w = w * (w0.sum() / max(w.sum(), 1e-9))
            w_true = truth.loc[(f, q1)].reindex(ind_cols).fillna(0.0).to_numpy()
            for nm, ww in (('SIM_drift', w), ('SIM_static', w0)):
                m = EM.metrics(ww, w_true); m.update(fund=f, quarter=q1, method=nm); rec.append(m)

    D = pd.DataFrame(rec)
    g = D.groupby('method').agg(n=('mae31', 'size'), mae31=('mae31', 'mean'), mae_held=('mae_held', 'mean'),
                                mae_shape=('mae_shape', 'mean'), err_sum=('err_sum', 'mean'),
                                corr=('corr', 'mean'), spearman=('spearman', 'mean'), top5=('top5', 'mean'))
    print(g.round(3).to_string())
    D.to_csv(OUT / 'drift_detail.csv', index=False)


if __name__ == '__main__':
    main()
