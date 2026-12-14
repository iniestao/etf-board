"""方向 9：持仓同质化/拥挤度（PCF 持仓的相似度网络）
--------------------------------------------------------
同一指数有 N 只 ETF、不同指数也可能买同一批股票。用 PCF 持仓算每只 ETF 与
其它 ETF 的余弦相似度：
  CROWD_GRP  与同一大类（broad/sector/...）其它 ETF 的平均持仓相似度
  CROWD_MAX  与任意一只其它 ETF 的最大相似度（克隆产品/拥挤）
  CROWD_ALL  与全池平均相似度
假设：被跟风/同质化的主题（高相似度）后续收益更差（拥挤交易）。
"""
from __future__ import annotations

import sqlite3

import numpy as np
import pandas as pd

from sprint_lib import Ctx, show


def main():
    C = Ctx()
    P = C.P
    con = sqlite3.connect('pcf.db')
    hold = pd.read_sql('SELECT code, date, stock, qty FROM pcf_hold', con)
    con.close()
    hold['code'] = hold['code'].astype(str)
    hold['dt'] = pd.to_datetime(hold['date'].astype(str), format='%Y%m%d')
    probe = P.meta['probe'].astype(str)
    rev = {c: col for col, c in probe.items()}
    hold['col'] = hold['code'].map(rev)
    hold = hold.dropna(subset=['col'])
    print('probe rows', len(hold), 'funds', hold.col.nunique(), 'dates', hold.dt.nunique())

    # qty 当作权重（同一日期同一 fund 内不同股票 qty 与市值成正比仅差股价，
    # 但股价差异会让权重失真；用 qty*close 更准确——这里用 stocks.db 价格）
    s = sqlite3.connect('stocks.db')
    ds = sorted(hold.dt.dt.strftime('%Y-%m-%d').unique())
    px = pd.read_sql("SELECT code, date, close FROM daily WHERE date IN (%s)" % ','.join(['?'] * len(ds)),
                     s, params=ds)
    s.close()
    px['stock'] = px['code'].astype(str)
    px['dstr'] = pd.to_datetime(px['date'])
    hold['dstr'] = hold.dt.dt.normalize()
    h = hold.merge(px[['stock', 'dstr', 'close']], on=['stock', 'dstr'], how='left')
    h['w'] = h['qty'] * h['close']
    h = h.dropna(subset=['w'])
    h = h[h.w > 0]

    rows_by_date = {}
    for dt, x in h.groupby('dt'):
        piv = x.pivot_table(index='stock', columns='col', values='w', aggfunc='sum').fillna(0)
        if piv.shape[1] < 10:
            continue
        W = piv.to_numpy(dtype=np.float64)
        n = np.linalg.norm(W, axis=0)
        n[n == 0] = np.nan
        Wn = W / n[None, :]
        S = np.clip(Wn.T @ Wn, 0, 1)
        cols = list(piv.columns)
        # group mask
        grp = P.group.reindex(cols).to_numpy()
        res = {}
        for j, c in enumerate(cols):
            others = np.arange(len(cols)) != j
            same = (grp == grp[j]) & others
            if same.sum() >= 2:
                res.setdefault('CROWD_GRP', {})[c] = float(S[j][same].mean())
            if others.any():
                res.setdefault('CROWD_ALL', {})[c] = float(S[j][others].mean())
                res.setdefault('CROWD_MAX', {})[c] = float(S[j][others].max())
        rows_by_date[dt] = res

    def pane(key):
        d = {dt: r.get(key, {}) for dt, r in rows_by_date.items()}
        v = pd.DataFrame(d).T
        return v.reindex(columns=P.close.columns)

    grid = sorted(set(rows_by_date) & set(P.close.index))
    out = []
    for name, key, desc in [
        ('CROWD_GRP', 'CROWD_GRP', '与同大类其他 ETF 的平均持仓余弦相似度'),
        ('CROWD_ALL', 'CROWD_ALL', '与全池 ETF 的平均持仓余弦相似度'),
        ('CROWD_MAX', 'CROWD_MAX', '与任意其他 ETF 的最大持仓相似度'),
    ]:
        V = pane(key)
        r = C.eval_periodic(name, V, grid, 'Q 持仓拥挤', desc, min_n=30, ppy=12.0)
        if r:
            out.append(r)
            print(name, 'in', r['t_in'], 'out', r['t_out'], 'net', r['net_out'], 'to', r['to_out'])
    if out:
        D = C.commit(out, 'crowd')
        show(D)


if __name__ == '__main__':
    main()
