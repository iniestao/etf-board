# -*- coding: utf-8 -*-
"""第 22 轮 补充 2：
  (A) 模拟组合：最近季报十大 + 上期全持仓的行业结构填充
  (B) 专属行业因子用「上期全持仓」（而非最近季报十大）→ 覆盖率从 5~8 个行业升到 31 个
"""
import numpy as np, pandas as pd, time
import eval_methods as EM
from pathlib import Path

HERE = Path(__file__).resolve().parent
LAB = HERE.parent
OUT = HERE / 'probe_out2'


def main():
    t0 = time.time()
    ret = EM.load_returns()
    meta = pd.read_csv(LAB / 'stock_meta.csv', dtype={'code': str})
    meta['code'] = meta.code.str.zfill(6)
    meta = meta.dropna(subset=['industry']).drop_duplicates('code')
    ind = EM.build_industry(ret, meta); ind_np = ind.to_numpy(np.float32)
    dates = ind.index.to_list(); date2i = {d: i for i, d in enumerate(dates)}
    ind_cols = list(ind.columns); col2j = {h: j for j, h in enumerate(ind_cols)}
    code2i = {c: i for i, c in enumerate(ret.columns)}
    R = ret.to_numpy(np.float32)

    nav = pd.read_csv(OUT / 'navs.csv.gz', dtype={'code': str})
    H = pd.read_csv(OUT / 'holdings.csv', dtype={'fund': str, 'code': str})
    H['code'] = H.code.str.zfill(6); H = H.drop_duplicates(['fund', 'quarter', 'code'])
    Hn = H.groupby(['fund', 'quarter']).size().rename('n').reset_index()
    H['industry'] = H.code.map(meta.set_index('code').industry.to_dict())
    Tr = H[H.quarter.isin(EM.TRUTH_Q)].merge(Hn, on=['fund', 'quarter'])
    Tr = Tr[Tr.n >= 30].copy(); Tr['ind'] = Tr.industry.fillna('未分类')
    truth = Tr.groupby(['fund', 'quarter', 'ind']).pct.sum().unstack(fill_value=0.0)

    HZ = pd.read_csv(OUT / 'hypz.csv', dtype={'fund': str})
    hz_sum = HZ.groupby(['fund', 'date']).pct.sum().reset_index()
    hz_sum['q'] = hz_sum.date.map(lambda d: f'{d[:4]}Q{(int(d[5:7]) - 1) // 3 + 1}')
    anchor = hz_sum.set_index(['fund', 'q']).pct

    # 6 大板块（申万一级归并）
    BLK = {
        '上游': ['石油石化', '煤炭', '有色金属', '钢铁', '基础化工', '建筑材料'],
        '制造': ['机械设备', '电力设备', '国防军工', '汽车', '建筑装饰', '环保'],
        '消费': ['食品饮料', '家用电器', '纺织服饰', '商贸零售', '社会服务', '美容护理',
                '轻工制造', '农林牧渔', '医药生物'],
        'TMT': ['电子', '计算机', '通信', '传媒'],
        '金融地产': ['银行', '非银金融', '房地产'],
        '公用交运': ['公用事业', '交通运输'],
    }
    BLOCKS = [[ind_cols.index(x) for x in v if x in ind_cols] for v in BLK.values()]
    print('板块', {k: len(v) for k, v in BLK.items()})

    pool = pd.read_csv(OUT / 'pool.csv', dtype={'code': str}).set_index('code')
    typ = pool.type.to_dict()

    def contract(t):
        return {'股票型': (0.80, 0.95), '混合型-偏股': (0.60, 0.95), '混合型-平衡': (0.30, 0.80)}.get(t, (0.0, 0.95))

    rec = []
    for f in sorted(Tr.fund.unique()):
        y_all = nav[nav.code == f].set_index('date')['ret'].reindex(dates).to_numpy(np.float64)
        sub = H[H.fund == f]
        for iq, q in enumerate(EM.TRUTH_Q):
            if iq == 0 or (f, q) not in truth.index or (f, EM.TRUTH_Q[iq - 1]) not in truth.index:
                continue
            T = EM.QDATE[q]; ti = date2i.get(T); prev = EM.TRUTH_Q[iq - 1]
            if ti is None:
                continue
            w_true = truth.loc[(f, q)].reindex(ind_cols).fillna(0.0).to_numpy()
            prior = truth.loc[(f, prev)].reindex(ind_cols).fillna(0.0).to_numpy() / 100.0
            rows_idx = np.arange(ti - 119, ti + 1)
            X = ind_np[rows_idx]; y = y_all[rows_idx]
            ok = np.isfinite(y) & np.isfinite(X).all(1)
            X, y = X[ok], y[ok]
            if len(y) < 60:
                continue

            # ---------- (A) 模拟组合 ----------
            have = [x for x in sub.quarter.unique() if EM.q_disc(x) <= T]
            aq = max(have) if have else None
            h10 = sub[sub.quarter == aq] if aq else None
            w10 = np.zeros(len(ind_cols)); w10_all = 0.0
            if h10 is not None and len(h10):
                gg = h10.groupby('industry').pct.sum() / 100.0
                w10 = gg.reindex(ind_cols).fillna(0.0).to_numpy()
                w10_all = float(gg.sum())
            pall = truth.loc[(f, prev)]
            pn = (pall.reindex(ind_cols).fillna(0.0) / max(pall.sum(), 1e-6)).to_numpy()
            ah = [x for x in hz_sum[hz_sum.fund == f].q if EM.q_disc(x) <= T]
            anc = float(anchor.get((f, max(ah)), 85.0)) / 100 if ah else 0.85
            for nm, rest in (('SIM_hold', max(1.0 - w10_all, 0.0)), ('SIM_anc', max(anc - w10_all, 0.0))):
                wv = w10 + rest * pn
                m = EM.metrics(wv, w_true); m.update(fund=f, quarter=q, method=nm); rec.append(m)
            m = EM.metrics(prior, w_true); m.update(fund=f, quarter=q, method='PRIOR'); rec.append(m)

            # ---------- (C) 层级：6 大板块先估计，再按 prior 结构分配 ----------
            Xb = np.stack([X[:, blk].mean(1) for blk in BLOCKS], 1)
            bb = EM.ewls_qp(Xb, y, 30, 0.0, 1.0)
            bi = np.zeros(len(ind_cols))
            for i, blk in enumerate(BLOCKS):
                ps = prior[blk].sum()
                bi[blk] = bb[i] * (prior[blk] / ps if ps > 1e-6 else 1.0 / len(blk))
            m = EM.metrics(bi, w_true); m.update(fund=f, quarter=q, method='HIER'); rec.append(m)

            # ---------- (B) 专属因子用上期全持仓 ----------
            h_full = sub[sub.quarter == prev]
            Xc = EM.custom_ind_ret(h_full, rows_idx, R, code2i, ind_np, col2j)[ok]
            cL, cU = contract(typ.get(f, ''))
            b = EM.ewls_qp(Xc, y, 30, cL, cU)
            m = EM.metrics(b, w_true); m.update(fund=f, quarter=q, method='QP_CUSFULL'); rec.append(m)

    D = pd.DataFrame(rec)
    g = D.groupby('method').agg(n=('mae31', 'size'), mae31=('mae31', 'mean'), mae_held=('mae_held', 'mean'),
                                mae_shape=('mae_shape', 'mean'), err_sum=('err_sum', 'mean'),
                                corr=('corr', 'mean'), spearman=('spearman', 'mean'), top5=('top5', 'mean'))
    print(g.sort_values('mae31').round(3).to_string())
    D.to_csv(OUT / 'sim_detail.csv', index=False)
    print(f'{time.time()-t0:.0f}s')


if __name__ == '__main__':
    main()
