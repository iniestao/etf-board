"""方向 5：ETF 分红/除权事件研究
--------------------------------
etf_dividend 有 846 条分红记录（code, ex-date, 每份分红）。
两个问题：
  1) 除权日前后是否存在可交易的日历漂移（抢权/填权）？
  2) 分红率（div/价格）高低是否是一个「价值/防御」横截面信号？
用原始全量 ETF 面板（1737 只），相对自身同类（group）的平均收益算 AR。
"""
from __future__ import annotations

import sqlite3

import numpy as np
import pandas as pd

from panel import load_panel

COST = 0.0005


def main():
    con = sqlite3.connect('/workspace/etf_board/data/etf.db')
    dv = pd.read_sql('SELECT code, date, div FROM etf_dividend', con)
    con.close()
    dv['code'] = dv['code'].astype(str)
    dv['date'] = pd.to_datetime(dv['date'])
    P = load_panel()
    px = P.close
    r = px.pct_change(fill_method=None)
    grp = P.group
    # 同类平均收益（每日）
    gm = r.T.groupby(grp.reindex(r.columns)).mean().T
    # 每只 ETF 的 AR = 自身 - 同类
    ar = r.sub(gm.reindex(columns=r.columns), axis=1) if False else None
    # 上面按 group 直接算的 gm 是 group→date，转成 date×code
    gm2 = pd.DataFrame({c: gm[grp[c]] for c in r.columns}, index=r.index)
    ar = r - gm2

    dates = px.index
    rows = []
    for _, e in dv.iterrows():
        c, d0 = e['code'], e['date']
        if c not in px.columns or pd.isna(d0):
            continue
        pos = dates.searchsorted(d0)
        if pos >= len(dates):
            continue
        # 若除权日非交易日，取之后第一个交易日
        d_ex = dates[pos]
        if d_ex > d0 + pd.Timedelta(days=7):
            continue
        if pos - 12 < 0 or pos + 11 >= len(dates):
            continue
        win = dates[pos - 12:pos + 11]
        s = ar[c].reindex(win)
        base = px[c].iloc[pos - 1] if pos - 1 >= 0 else np.nan
        yld = e['div'] / base if base and base > 0 else np.nan
        pre = s.iloc[:12]   # -12..-1
        post = s.iloc[12:]  # 0..+10
        rows.append(dict(code=c, date=d0, yld=yld, div=e['div'],
                         car_pre5=pre.iloc[-5:].sum(), car_pre10=pre.sum(),
                         ar0=s.iloc[12], car_post5=post.iloc[1:6].sum()),
                    )
    E = pd.DataFrame(rows)
    print('events', len(E), 'unique codes', E.code.nunique(), 'dates', E.date.min().date(), E.date.max().date())
    print('yield median %', round(E.yld.median() * 100, 3), 'p90 %', round(E.yld.quantile(.9) * 100, 3))
    for col in ['car_pre10', 'car_pre5', 'ar0', 'car_post5']:
        x = E[col].dropna()
        print(col, 'mean%', round(x.mean() * 100, 3), 't', round(x.mean() / x.std() * np.sqrt(len(x)), 2), 'n', len(x))
    # 按年份看 ar0 / car_post5
    E['year'] = E.date.dt.year
    print('\nby year:')
    print(E.groupby('year')[['car_pre5', 'ar0', 'car_post5']].agg(['mean', 'count']).round(4).to_string())
    # 高股息分组：yield 前 20% vs 后 20% 的除权日 AR 差
    E2 = E.dropna(subset=['yld'])
    q = E2.yld.quantile([0.2, 0.8])
    hi = E2[E2.yld >= q[0.8]]
    lo = E2[E2.yld <= q[0.2]]
    print('\nhigh yield vs low yield: ar0', round(hi.ar0.mean() * 100, 3), 'vs', round(lo.ar0.mean() * 100, 3),
          '; post5', round(hi.car_post5.mean() * 100, 3), 'vs', round(lo.car_post5.mean() * 100, 3))
    E.to_csv('out_sprint_dividend.csv', index=False)


if __name__ == '__main__':
    main()
