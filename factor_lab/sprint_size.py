"""方向 1：ETF 结构属性 —— 规模、上市年龄、换手率、同指数竞争
----------------------------------------------------------------
和 100 个量价因子正交的一个维度：基金本身的大小/年龄/流动性结构。
数据：shares.db（季度 net_asset，亿元；季末 +45 天可用）、etf_meta（first_date）、
      panel meta（n_etf = 同指数 ETF 数量）。

假设：
  SIZE   小 ETF 有更大的散户情绪弹性/小盘暴露（也可能只是流动性差）
  AGE    次新 ETF 有建仓/做市行为差异
  AMT_AUM 成交额/规模 = 真实换手率，和成交额绝对水平是两回事
  N_ETF  同一指数被 N 只 ETF 跟踪，竞争越激烈越可能对投资者有利/不利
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
    idx = P.close.columns
    dates = P.date

    # ---- 规模（net_asset 亿元），季度披露 +45 天可用
    con = sqlite3.connect('shares.db')
    s = pd.read_sql('SELECT idx, date, net_asset FROM shares', con)
    con.close()
    s['date'] = pd.to_datetime(s['date'])
    s = s.dropna(subset=['net_asset'])
    s = s.sort_values('date').drop_duplicates(['idx', 'date'], keep='last')
    aum = s.pivot(index='date', columns='idx', values='net_asset').reindex(columns=idx)
    aum.index = aum.index + pd.Timedelta(days=45)
    aum = aum.reindex(aum.index.union(dates)).ffill().reindex(dates)

    # ---- 上市年龄
    con = sqlite3.connect('/workspace/etf_board/data/etf.db')
    m = pd.read_sql('SELECT code, first_date, last_date FROM etf_meta', con)
    con.close()
    m['first_date'] = pd.to_datetime(m['first_date'])
    m = m.set_index('code')
    probe = P.meta['probe'].astype(str)
    first = m.reindex(probe.values)['first_date'].values
    age = pd.DataFrame((dates.values[:, None] - first[None, :]).astype('timedelta64[D]').astype(float),
                       index=dates, columns=idx)
    age = age.clip(lower=1)

    # ---- 成交额 / AUM（日换手率）
    aum_yuan = aum * 1e8
    amt20 = P.amount.rolling(20, min_periods=15).mean()
    amt_aum = amt20 / aum_yuan.replace(0, np.nan)

    # ---- 同指数 ETF 数量（point-in-time：只数当时已经上市的）
    from panel import load_index_map
    imap = load_index_map()
    fm = m.reset_index().rename(columns={'code': 'c'})
    fm['c'] = fm['c'].astype(str)
    fm['idx'] = fm['c'].map(imap)
    fm = fm.dropna(subset=['idx'])
    n_etf = pd.DataFrame(np.nan, index=dates, columns=idx, dtype=np.float32)
    for ix in idx:
        g = fm[fm['idx'] == ix]
        if len(g) == 0:
            continue
        fd = g['first_date'].dropna().sort_values().values
        n_etf[ix] = (dates.values[:, None] >= fd[None, :]).sum(axis=1)

    rows = []
    rows.append(C.eval('SIZE', np.log(aum_yuan.replace(0, np.nan)), 'J 基金结构',
                       '规模：log(季报净资产)，季末+45天可用'))
    rows.append(C.eval('AGE', np.log(age), 'J 基金结构', '上市年龄（天）的对数'))
    rows.append(C.eval('NEW_ETF', (age < 365).astype(float), 'J 基金结构', '是否成立不满 1 年'))
    rows.append(C.eval('AMT_AUM', amt_aum, 'J 基金结构', '20 日成交额 / 净资产（日换手率）'))
    rows.append(C.eval('N_ETF', n_etf, 'J 基金结构', '跟踪同一指数的 ETF 数量'))
    D = C.commit(rows, 'size')
    show(D)


if __name__ == '__main__':
    main()
