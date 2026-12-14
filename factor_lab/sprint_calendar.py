"""方向 4：日历效应（市场级，不是横截面因子）
------------------------------------------------
ETF 池等权日收益上，检验几类日历事件是否可交易：
  TOM（月末最后 2 日 + 月初前 2 日）、星期效应、长假前后、
  股指期货交割周（每月第三个周五）、季末。
做法：事件日 vs 非事件日的平均收益差、t 值，分 in/out 两段；
     对显著事件再算「只在事件日持有、其余空仓」的净收益（双边 5bp/次）。
"""
from __future__ import annotations

import numpy as np
import pandas as pd

import graph as G
from panel import load_universe

COST = 0.0005


def events(dates: pd.DatetimeIndex) -> pd.DataFrame:
    d = pd.DataFrame(index=dates)
    s = pd.Series(dates, index=dates)
    # 月内交易日序号 / 倒数序号
    ym = (dates.year * 100 + dates.month)
    d['ym'] = ym
    d['month'] = dates.month
    g = df_group = pd.Series(np.arange(len(dates)), index=dates).groupby(ym)
    rank = g.rank().astype(int)
    cnt = g.transform('count').astype(int)
    d['day_in_month'] = rank
    d['day_to_end'] = cnt - rank + 1
    d['tom'] = (d.day_to_end <= 2) | (d.day_in_month <= 2)
    d['month_end'] = d.day_to_end == 1
    d['month_start'] = d.day_in_month == 1
    d['quarter_end'] = d.month.isin([3, 6, 9, 12]) & (d.day_to_end == 1)
    d['dow'] = dates.dayofweek
    # 长假：前后两个交易日的自然日间隔 >= 4 天
    gap_prev = dates.to_series().diff().dt.days
    gap_next = dates.to_series().diff(-1).dt.days.abs()
    d['pre_holiday'] = (gap_next >= 4).values
    d['post_holiday'] = (gap_prev >= 4).values
    d['pre2_holiday'] = pd.Series(d.pre_holiday.values, index=dates).shift(1).fillna(False).astype(bool)
    # 期货交割周：包含每月第三个周五的那一周（周一至周五）
    d['dom'] = dates.day
    third_fri = dates[(dates.dayofweek == 4) & (dates.day >= 15) & (dates.day <= 21)]
    tf = set(third_fri)
    week = dates.to_period('W')
    exp_weeks = set(pd.DatetimeIndex(list(tf)).to_period('W'))
    d['expiry_week'] = week.isin(exp_weeks)
    d['expiry_day'] = pd.Series([x in tf for x in dates], index=dates)
    return d


def stat(x: pd.Series) -> dict:
    x = x.dropna()
    if len(x) < 8:
        return dict(n=len(x), mean=np.nan, t=np.nan, win=np.nan)
    return dict(n=len(x), mean=float(x.mean() * 244), t=float(x.mean() / x.std() * np.sqrt(len(x))),
                win=float((x > 0).mean()))


def main():
    P = load_universe()
    r = P.close.pct_change(fill_method=None)
    mkt = r.mean(axis=1).dropna()
    E = events(mkt.index)
    m_in = (mkt.index >= G.IS_WIN[0]) & (mkt.index <= G.IS_WIN[1])
    m_out = (mkt.index >= G.OOS_WIN[0]) & (mkt.index <= G.OOS_WIN[1])

    rows = []
    tests = [('tom', '月末+月初(±2日)'), ('month_start', '月初第1日'), ('month_end', '月末最后1日'),
             ('quarter_end', '季末最后1日'), ('pre_holiday', '长假前最后1日'),
             ('pre2_holiday', '长假前第2日'), ('post_holiday', '长假后第1日'),
             ('expiry_week', '交割周'), ('expiry_day', '交割日')]
    for k, name in tests:
        ev = E[k].reindex(mkt.index).fillna(False).astype(bool)
        for seg, mask in [('in', m_in), ('out', m_out)]:
            a = stat(mkt[ev & mask])
            b = stat(mkt[~ev & mask])
            rows.append(dict(event=k, name=name, seg=seg, n=a['n'],
                             ann_event=round(a['mean'], 4) if a['mean'] == a['mean'] else np.nan,
                             t_event=round(a['t'], 2) if a['t'] == a['t'] else np.nan,
                             win=round(a['win'], 3) if a['win'] == a['win'] else np.nan,
                             ann_other=round(b['mean'], 4) if b['mean'] == b['mean'] else np.nan,
                             t_other=round(b['t'], 2) if b['t'] == b['t'] else np.nan))
    # 星期
    for dw, nm in enumerate(['周一', '周二', '周三', '周四', '周五']):
        ev = (E.dow == dw).reindex(mkt.index).fillna(False).astype(bool)
        for seg, mask in [('in', m_in), ('out', m_out)]:
            a = stat(mkt[ev & mask])
            rows.append(dict(event=f'dow{dw}', name=nm, seg=seg, n=a['n'],
                             ann_event=round(a['mean'], 4), t_event=round(a['t'], 2),
                             win=round(a['win'], 3), ann_other=np.nan, t_other=np.nan))
    T = pd.DataFrame(rows)
    T.to_csv('out_sprint_calendar.csv', index=False)
    print(T.to_string(index=False))

    # TOM 策略：只在 tom 日持有，其它空仓；日内收益按 mkt，切换成本双边 5bp
    print('\n--- TOM 策略：事件日持有 mkt，其余空仓（含切换成本）---')
    for seg, mask in [('in', m_in), ('out', m_out)]:
        x = mkt[mask]
        ev = E.tom.reindex(x.index).fillna(False).astype(bool)
        pos = ev.astype(float)
        turn = pos.diff().abs().fillna(pos.iloc[0])
        ret = x * pos - turn * COST
        ann = ret.mean() * 244
        t = ret.mean() / ret.std() * np.sqrt(len(ret))
        print(seg, 'days', len(x), 'in-position', int(ev.sum()), 'ann', round(ann, 4),
              't', round(t, 2), 'cost/yr', round(float((turn * COST).mean() * 244), 4))


if __name__ == '__main__':
    main()
