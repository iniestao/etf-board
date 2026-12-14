"""方向 2：PCF 持仓结构 —— 集中度、调仓、新进、现金
--------------------------------------------------------
前几轮把 PCF 当「成分股收益的聚合」（TRACK / CS_MOM20 / 涨停占比）全失败，
但没看过 ETF 自身组合的*结构*：持仓集中不集中、调仓快不快、新买了什么。

数据：pcf.db（96 个月末，432 个指数，2019-01..2026-11）
      权重用 pcf_hold.qty × stocks.db 当日 close 归一化
口径：月频换仓（用 PCF 日期），top20% 多头超额，min_n=30，成本按换手扣
"""
from __future__ import annotations

import sqlite3

import numpy as np
import pandas as pd

from panel import load_universe
from sprint_lib import Ctx, show


def main():
    C = Ctx()
    P = C.P
    con = sqlite3.connect('pcf.db')
    meta = pd.read_sql('SELECT code, date, n_hold, cash, nav FROM pcf_meta', con)
    hold = pd.read_sql('SELECT code, date, stock, qty FROM pcf_hold', con)
    con.close()
    meta['code'] = meta['code'].astype(str)
    hold['code'] = hold['code'].astype(str)
    hold['sdate'] = pd.to_datetime(hold['date'].astype(str), format='%Y%m%d').dt.strftime('%Y-%m-%d')
    meta['sdate'] = pd.to_datetime(meta['date'].astype(str), format='%Y%m%d')
    dates = sorted(hold['sdate'].unique())

    s = sqlite3.connect('stocks.db')
    px = pd.read_sql(
        "SELECT code, date, close FROM daily WHERE date IN (%s)" % ','.join(['?'] * len(dates)),
        s, params=dates)
    s.close()
    px = px.rename(columns={'code': 'scode'})
    px['scode'] = px['scode'].astype(str)
    h = hold.merge(px, left_on=['stock', 'sdate'], right_on=['scode', 'date'], how='left')
    h['w'] = h['qty'] * h['close']
    h['w'] = h['w'].where(h['w'] > 0)
    g = h.groupby(['code', 'sdate'])
    h['wsum'] = g['w'].transform('sum')
    h['wn'] = h['w'] / h['wsum']
    h = h.dropna(subset=['wn'])

    # ---- 结构指标（每 code × date）
    def agg(x):
        w = x['wn'].values
        w = np.sort(w)[::-1]
        return pd.Series(dict(hhi=float((w ** 2).sum()), top5=float(w[:5].sum()),
                              top10=float(w[:10].sum()), n=len(w)))
    S = h.groupby(['code', 'sdate']).apply(agg, include_groups=False).reset_index()
    S['date'] = pd.to_datetime(S['sdate'])

    # ---- 换手与新进权重
    rows = []
    for code, x in h.sort_values('sdate').groupby('code'):
        prev, prev_d = {}, None
        for d, y in x.groupby('sdate'):
            w = dict(zip(y['stock'], y['wn']))
            if prev:
                keys = set(w) | set(prev)
                ov = sum(min(w.get(k, 0), prev.get(k, 0)) for k in keys)
                turn = 1 - ov
                neww = sum(v for k, v in w.items() if k not in prev)
            else:
                turn, neww = np.nan, np.nan
            rows.append((code, pd.Timestamp(d), turn, neww))
            prev = w
    T = pd.DataFrame(rows, columns=['code', 'date', 'turn', 'neww'])
    S = S.merge(T, on=['code', 'date'], how='left')

    # ---- 现金占比（现金/净值）
    m = meta.copy()
    m['date'] = pd.to_datetime(m['sdate'])
    m['cash_ratio'] = pd.to_numeric(m['cash'], errors='coerce') / pd.to_numeric(m['nav'], errors='coerce')
    S = S.merge(m[['code', 'date', 'cash_ratio', 'n_hold']], on=['code', 'date'], how='left')

    # ---- 映射到 universe 列（用 probe 代表代码）
    probe = P.meta['probe'].astype(str)
    rev = {c: col for col, c in probe.items()}
    S['col'] = S['code'].map(rev)
    S = S.dropna(subset=['col'])
    print('pcF rows mapped', len(S), 'dates', S.date.nunique(), 'cols', S.col.nunique(),
          'cash coverage', S.cash_ratio.notna().mean().round(3))

    def pane(col):
        v = S.pivot_table(index='date', columns='col', values=col, aggfunc='last')
        return v.reindex(columns=P.close.columns).reindex(sorted(S.date.unique()))

    grid = sorted(set(S.date.unique()) & set(P.close.index))
    # 样本量检查
    for col in ['hhi', 'top5', 'turn']:
        print(col, 'per date median n', pane(col).notna().sum(axis=1).median())

    specs = [
        ('PCF_HHI', 'hhi', 'PCF 持仓集中度 HHI（越高越集中）'),
        ('PCF_TOP5', 'top5', 'PCF 前五大权重占比'),
        ('PCF_NHOLD', 'n', 'PCF 持仓只数'),
        ('PCF_TURN', 'turn', 'PCF 两期间调仓幅度（1−重叠权重）'),
        ('PCF_NEWW', 'neww', 'PCF 新进个股的权重占比'),
        ('PCF_CASH', 'cash_ratio', 'PCF 现金/净值（仅部分样本有值）'),
    ]
    out = []
    for name, col, desc in specs:
        V = pane(col)
        r = C.eval_periodic(name, V, grid, 'K PCF结构', desc, min_n=30, ppy=12.0)
        if r:
            out.append(r)
            print(name, 'ok', r['t_in'], r['t_out'], r['net_out'], r['to_out'])
        else:
            print(name, 'insufficient')
    D = C.commit(out, 'pcf')
    show(D)


if __name__ == '__main__':
    main()
