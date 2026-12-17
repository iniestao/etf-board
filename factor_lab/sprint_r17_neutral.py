"""R17 检验：ILLIQ20 的超额是否只是小市值/行业暴露
==========================================================================
第 16 轮：+ILLIQ20 月频 20 日 top10% 净 11.70%/年、t_out 1.88、换手 8.9×。
R17 单一改动：把 ILLIQ20 做「申万一级行业 + 市值」中性化，看超额是否还在。
事前门槛（rounds/R17/brief.md）：
  中性化后 out 净 > 0 且 t_out ≥ 1.5，且五分位单调 —— 达不到判为 size beta 否决。

口径与第 16 轮一致：月频 k=4（20 交易日），top10% 等权多头、相对全池等权、
单边 15bp、年化 244；in=2020-01..2023-12 只诊断、out=2024-01 起定去留。
行业/市值来自 stock_meta.csv（2026-12-17 新浪快照：申万一级 + 总市值）；
历史市值 = 快照总市值 × close_adj_t / close_adj_末日（后复权比自动吸收送转）。
"""
from __future__ import annotations

import sqlite3
import time
import warnings

import numpy as np
import pandas as pd

import sprint_hold_stk as H
from evaluate import ic_series, ic_stats

COST, ANN, TOPQ = 0.0015, 244.0, 0.1
t0 = time.time()


def load_mats():
    con = sqlite3.connect('stocks.db')
    d = pd.read_sql(
        "select code,date,close,close_adj,volume from daily where date>='2017-01-01'", con)
    con.close()
    d['date'] = pd.to_datetime(d['date'])
    dates = pd.DatetimeIndex(sorted(d['date'].unique()))
    codes = pd.Index(sorted(d['code'].unique()))
    di = dates.get_indexer(d['date'])
    ci = codes.get_indexer(d['code'])
    T, N = len(dates), len(codes)

    def mat(col):
        m = np.full((T, N), np.nan, dtype=np.float32)
        m[di, ci] = d[col].to_numpy(dtype=np.float32)
        return pd.DataFrame(m, index=dates, columns=codes)

    raw = mat('close')
    ca = mat('close_adj')
    vol = mat('volume')
    del d
    print(f'mats {T}x{N} {dates[0].date()}~{dates[-1].date()} [{time.time()-t0:.0f}s]', flush=True)
    return dates, codes, raw, ca, vol


def main():
    dates, codes, raw, ca, vol = load_mats()
    amount = raw * vol
    ret = ca.pct_change(fill_method=None)
    ill = (ret.abs().div(amount.replace(0, np.nan)) * 1e8)
    ill20 = ill.rolling(20, min_periods=20).mean()
    del ill
    print(f'ill20 [{time.time()-t0:.0f}s]', flush=True)

    thr = np.where(codes.str[:2].isin(['30', '68']), 0.195, 0.095).astype(np.float32)
    limit_hit = ret.abs() >= pd.Series(thr, index=codes)
    tradable = (ca.notna() & (raw >= 2) & (amount >= 1e7) & (~limit_hit))
    valid_d = (ca.notna() & (amount > 5e6) & tradable)

    start_i = int(dates.searchsorted(pd.Timestamp('2019-01-01')))
    widx = np.arange(start_i, len(dates), 5)
    dates_w = dates[widx]
    Tw, N = len(widx), len(codes)
    print('周频网格', Tw, dates_w[0].date(), '→', dates_w[-1].date(), flush=True)

    valid_w = valid_d.iloc[widx].to_numpy()
    ill_w = ill20.iloc[widx].to_numpy(dtype=np.float32)
    fwd = {}
    for Hd in (5, 20):
        f = ca.shift(-(Hd + 1)) / ca.shift(-1) - 1
        fwd[Hd] = f.iloc[widx].to_numpy(dtype=np.float32)
        del f

    # ---------- 行业 & 市值 ----------
    meta = pd.read_csv('stock_meta.csv', dtype={'code': str}).drop_duplicates('code')
    meta = meta.set_index('code').reindex(codes)
    ind = meta['industry'].fillna('未知').to_numpy()
    mv_now = meta['mktcap_wan'].to_numpy(dtype=np.float64) / 1e4   # 亿元
    ca_np = ca.to_numpy()
    last = np.where(np.isfinite(ca_np[-1]), ca_np[-1], np.nan)
    # 每只股票最后一个有效 close_adj
    last = np.array([ca_np[np.isfinite(ca_np[:, j]), j][-1] if np.isfinite(ca_np[:, j]).any()
                     else np.nan for j in range(N)])
    mv = mv_now[None, :] * (ca_np / last[None, :])   # (T,N) 亿元
    mv_w = mv[widx].astype(np.float32)
    del mv
    logmv_w = np.log(np.where(mv_w > 0, mv_w, np.nan))
    size_w = np.where(np.isfinite(logmv_w), logmv_w, np.nan)
    has_meta = np.isfinite(mv_now) & (ind != '未知')
    print('meta cover', int(has_meta.sum()), 'of', N, flush=True)

    # 网格内先复现基准：原信号 = valid 池内 ILLIQ20 rank
    def rk_valid(s, valid):
        df = pd.DataFrame(s).where(valid)
        return df.rank(axis=1, pct=True).to_numpy(dtype=np.float32)

    base_all = rk_valid(ill_w, valid_w)
    # 与第 16 轮完全一致口径的信号（对所有 valid 计算）
    segs = {
        'in': (np.asarray(dates_w >= np.datetime64('2020-01-01')) &
               np.asarray(dates_w <= np.datetime64('2023-12-31'))),
        'out': np.asarray(dates_w >= np.datetime64('2024-01-01')),
    }

    # ---------- 中性化：每个网格日截面 OLS 残差 ----------
    ind_codes = sorted(set(ind[has_meta]))
    ind_id = np.full(N, -1)
    for k, nm in enumerate(ind_codes):
        ind_id[ind == nm] = k
    K = len(ind_codes)

    def neutralize(y_rank, x_size, valid, use_ind=True, use_size=True):
        """每个日期：y = a + b·x_size + Σ c_k·1[industry=k] 的残差（NaN 保持）。"""
        df = pd.DataFrame(y_rank).where(valid)
        out = np.full(df.shape, np.nan, dtype=np.float32)
        yv = df.to_numpy()
        xs = x_size.to_numpy() if isinstance(x_size, pd.DataFrame) else x_size
        for i in range(len(dates_w)):
            xok = np.isfinite(xs[i]) if xs is not None else np.ones(len(has_meta), bool)
            ok = np.isfinite(yv[i]) & xok & has_meta
            if ok.sum() < 50:
                continue
            y = yv[i, ok]
            cols = [np.ones(ok.sum())]
            if use_ind:
                dum = np.zeros((ok.sum(), K))
                ids = ind_id[ok]
                dum[np.arange(ok.sum()), ids] = 1.0
                if K > 1:
                    cols.append(dum[:, 1:])
            if use_size:
                x = xs[i, ok]
                x = (x - x.mean()) / x.std()
                cols.append(x[:, None])
            X = np.hstack([c if c.ndim == 2 else c[:, None] for c in cols])
            beta, *_ = np.linalg.lstsq(X, y, rcond=None)
            r = y - X @ beta
            out[i, ok] = r.astype(np.float32)
        return out

    size_rank = pd.DataFrame(size_w).where(valid_w).rank(axis=1, pct=True).to_numpy(dtype=np.float32)
    variants = {
        'base': base_all,
        'ind_only': neutralize(ill_w, None, valid_w, True, False),
        'size_only': neutralize(ill_w, size_rank, valid_w, False, True),
        'ind_size': neutralize(ill_w, size_rank, valid_w, True, True),
    }
    # 诊断口径：对 log(ill20) 做行业+size 回归
    logill = np.where(ill_w > 0, np.log(ill_w), np.nan)
    variants['ind_size_log'] = neutralize(logill, size_rank, valid_w, True, True)
    np.savez('out_sprint_r17_scores.npz', base=base_all, ind_only=variants['ind_only'],
             size_only=variants['size_only'], ind_size=variants['ind_size'],
             ind_size_log=variants['ind_size_log'], ill_w=ill_w, size_w=size_w,
             size_rank=size_rank, valid_w=valid_w, dates=dates_w.values,
             codes=np.array(codes), fwd20=fwd[20], ind=ind.astype(str))
    print(f'neutralized [{time.time()-t0:.0f}s]', flush=True)

    # ---------- 评估：月频 k=4，20 日持有 ----------
    k, Hd = 4, 20
    grid = np.arange(0, Tw, k)
    dg = dates_w[grid]
    vg = valid_w[grid]
    fg = fwd[Hd][grid]
    rows = []
    for vname, sc in variants.items():
        sg = sc[grid]
        for seg, m in segs.items():
            mm = m[grid]
            for topq in ([TOPQ] if vname != 'base' else [TOPQ]):
                rec = H.eval_grid(sg[mm], dg[mm], vg[mm], fg[mm], Hd, codes,
                                  name=vname, topq=topq, cost=COST)
                rec.update(variant=vname, seg=seg, k=k)
                rows.append(rec)
        # 也在全样本（2019 起）上给出
        rec = H.eval_grid(sg, dg, vg, fg, Hd, codes, name=vname, topq=TOPQ, cost=COST)
        rec.update(variant=vname, seg='all', k=k)
        rows.append(rec)
        if vname == 'base':
            # 5 日持有（周频 k=1）交互相 for 诊断
            grid1 = np.arange(0, Tw, 1)
            rec2 = H.eval_grid(sc[grid1][segs['out']], dates_w[grid1][segs['out']],
                               valid_w[grid1][segs['out']], fwd[5][grid1][segs['out']], 5, codes,
                               name='base|k1', topq=TOPQ, cost=COST)
            rec2.update(variant='base|k1', seg='out', k=1)
            rows.append(rec2)
    df = pd.DataFrame(rows)[['variant', 'seg', 'k', 'n', 'ann', 't', 'to', 'net', 'be', 'ic', 't_ic']]
    df.to_csv('out_sprint_r17_neutral.csv', index=False)
    print(df.to_string(index=False), flush=True)

    # ---------- 五分位 ----------
    def quint(sc, d_sel, v_sel, f_sel, seg_name):
        dfq = pd.DataFrame(sc).where(v_sel)
        r = dfq.rank(axis=1, pct=True).to_numpy()
        rowsq = []
        Y = f_sel / Hd
        for qi in range(1, 6):
            pick = (r > (qi - 1) / 5) & (r <= qi / 5)
            ex = np.full(len(d_sel), np.nan)
            for i in range(len(d_sel)):
                ok = np.isfinite(r[i])
                p = pick[i] & ok
                if p.sum() and ok.sum():
                    ex[i] = np.nanmean(Y[i][p]) - np.nanmean(Y[i][ok])
            n = np.isfinite(ex).sum()
            rowsq.append(dict(seg=seg_name, q=qi, ann=float(np.nanmean(ex) * ANN),
                              t=float(np.nanmean(ex) / np.nanstd(ex) * np.sqrt(n)),
                              n=int(n)))
        return pd.DataFrame(rowsq)

    qrows = []
    for vname in ['base', 'ind_size', 'ind_size_log']:
        for seg in ['in', 'out']:
            mm = segs[seg][grid]
            q = quint(variants[vname][grid][mm], dg[mm], vg[mm], fg[mm], seg)
            q['variant'] = vname
            qrows.append(q)
    Q = pd.concat(qrows)
    Q.to_csv('out_sprint_r17_quint.csv', index=False)
    print('\n五分位（相对全池等权，年化毛超额）：', flush=True)
    for (vn, sg), g in Q.groupby(['variant', 'seg'], sort=False):
        print(f'{vn:14s} {sg:4s}', ' '.join(f'{x:+.3f}' for x in g['ann']), flush=True)

    # ---------- 诊断 ----------
    # 1) ILLIQ20 与 size 的相关（valid 内，逐期 spearman 平均）
    cor = []
    for i in range(len(dates_w)):
        ok = np.isfinite(ill_w[i]) & np.isfinite(size_w[i]) & valid_w[i] & has_meta
        if ok.sum() > 100:
            a = pd.Series(ill_w[i, ok]).rank()
            b = pd.Series(size_w[i, ok]).rank()
            cor.append(a.corr(b))
    print(f'\nSpearman(ILLIQ20, log市值) 逐期均值 = {np.nanmean(cor):+.3f}', flush=True)

    # 2) 中性化前后 top10% 重叠、行业/市值分布（out）
    def top_analysis(sc, seg='out'):
        ov, nsize, hitop = [], [], []
        for gi in grid[segs[seg][grid]]:
            ok = np.isfinite(sc[gi]) & valid_w[gi]
            if ok.sum() < 100:
                continue
            thr_ = np.quantile(sc[gi][ok], 1 - TOPQ)
            pick = ok & (sc[gi] >= thr_)
            thr_b = np.quantile(base_all[gi][np.isfinite(base_all[gi]) & valid_w[gi]], 1 - TOPQ)
            pb = valid_w[gi] & (base_all[gi] >= thr_b)
            ov.append((pick & pb).sum() / max(pick.sum(), 1))
            nsize.append(np.nanmean(size_rank[gi][pick]))
            # 行业集中度：最大行业占比
            vals, cnts = np.unique(ind[pick], return_counts=True)
            hitop.append(cnts.max() / pick.sum())
        return np.nanmean(ov), np.nanmean(nsize), np.nanmean(hitop)

    for vn in ['base', 'ind_size']:
        ov, ns, hc = top_analysis(variants[vn])
        print(f'{vn:10s} top10%: 与原信号重叠={ov:.1%} 平均市值分位={ns:.2f} 最大行业占比={hc:.1%}',
              flush=True)

    # 3) 年度拆分（out）
    yr = {}
    for vn in ['base', 'ind_size']:
        mm = segs['out'][grid]
        y = H.yearly(variants[vn][grid][mm], dg[mm], vg[mm], fg[mm], Hd, codes)
        yr[vn] = y['ann'].round(4)
        print(vn, 'yearly', y.round(3).to_dict(), flush=True)
    pd.DataFrame(yr).to_csv('out_sprint_r17_yearly.csv')
    print('done', f'[{time.time()-t0:.0f}s]', flush=True)


if __name__ == '__main__':
    main()
