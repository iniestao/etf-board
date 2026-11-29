#!/usr/bin/env python3
"""回撤到底该从哪控制：横截面选股 vs 时序仓位。

第一轮结果里有个刺眼的事实——全池等权（BASE）夏普 0.68、回撤 −18.66%，
而折腾了相关性去重的选股组合夏普 0.73、回撤 −27.34%。风险调整后几乎没赢。

那么「控回撤」这件事，是不是根本不在横截面里？
本脚本只做一件事：BASE + 波动率择时，看能不能在不牺牲收益的前提下把回撤压下来。

口径说明：BASE 必须沿用 dedup_test 的「20 日调仓、期内不动」。
另起一套「每日再平衡」会在分化行情里持续卖强买弱，年化能差 8 个点，
脚本末尾把两种口径并排打出来，这个差本身就是结论的一部分。

仓位规则（t 日收盘定，t+1 生效，无前视）：
    仓位 = clip((q_hi - vol_rank) / (q_hi - q_lo), 0, 1)
    vol_rank = 全池 vol20 中位数在过去 250 日的分位

运行：cd etf_board && python3 factor_lab/timing_test.py
"""
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, 'factor_lab')
from dedup_test import COST, WARM, index_tag, load, perf, run  # noqa: E402


def vol_rank() -> pd.Series:
    """全池 vol20 中位数在过去 250 日的分位——只取状态，不碰收益。"""
    close, _amt, tradable = load()
    ret1 = close.pct_change(fill_method=None)
    vol20 = ret1.rolling(20, min_periods=15).std()
    mkt = vol20.where(tradable).median(axis=1)
    return mkt.rolling(WARM, min_periods=60).rank(pct=True)


def daily_rebal_base() -> pd.Series:
    """对照用：每日再平衡的全池等权。

    存在的唯一目的是量化「每日再平衡」这个口径本身吃掉多少收益。
    """
    close, amt_ma, tradable = load()
    tag = index_tag(close)
    ret1 = close.pct_change(fill_method=None)
    amt = amt_ma.where(tradable)
    rk = amt.T.groupby(tag).rank(ascending=False, method='first')
    keep = (rk <= 1).T & tradable
    w = keep.astype(float)
    w = w.div(w.sum(axis=1).replace(0, np.nan), axis=0)
    return (ret1 * w.shift(1)).sum(axis=1, min_count=1).dropna()


RULES = [
    ('满仓不动',            0.00, 1.00),
    ('分位>0.9 减半',       0.90, 0.50),
    ('分位>0.8 线性减到 0', 0.80, 0.00),
    ('分位>0.7 线性减到 0', 0.70, 0.00),
    ('分位>0.6 线性减到 0.3', 0.60, 0.30),
]


def pos_of(name: str, q: float, floor: float, vr: pd.Series) -> pd.Series:
    """仓位序列：分位 < q 满仓，> q 线性降到 floor。"""
    if name == '满仓不动':
        return pd.Series(1.0, index=vr.index)
    if name == '分位>0.9 减半':
        p = pd.Series(1.0, index=vr.index)
        p[vr > 0.9] = 0.5
        return p
    return (1 - (vr - q) / (1 - q) * (1 - floor)).clip(floor, 1.0) \
        .where(vr > q, 1.0)


def main():
    out, L = run()
    r = out['BASE']                       # 20 日调仓，期内不动
    vr = vol_rank().reindex(r.index)
    ok = r.notna() & vr.notna()
    r, vr = r[ok], vr[ok]
    print(f'\n区间 {r.index[0].date()} → {r.index[-1].date()}  {len(r)} 个交易日')

    rows = []
    for name, q, floor in RULES:
        pos = pos_of(name, q, floor, vr)
        pos_l = pos.shift(1).fillna(1.0)
        turn = pos_l.diff().abs().fillna(0)
        pr = r * pos_l - turn * COST

        p = perf(pr)
        rows.append(dict(策略=name, 年化=p['年化'], 波动=p['波动'],
                         回撤=p['最大回撤'], 夏普=p['夏普'],
                         Calmar=p['Calmar'], 月胜率=p['月胜率'],
                         均仓=pos_l.mean(),
                         年换手=float(turn.sum() * 250 / len(turn))))

    T = pd.DataFrame(rows)
    v = T.assign(年化=lambda x: (x.年化 * 100).round(2),
                 波动=lambda x: (x.波动 * 100).round(2),
                 回撤=lambda x: (x.回撤 * 100).round(2),
                 月胜率=lambda x: (x.月胜率 * 100).round(1),
                 夏普=lambda x: x.夏普.round(2),
                 Calmar=lambda x: x.Calmar.round(2),
                 均仓=lambda x: x.均仓.round(2),
                 年换手=lambda x: x.年换手.round(1))
    print('\n=== BASE + 波动率择时（20 日调仓口径）===')
    print(v.to_string(index=False))

    d = daily_rebal_base().reindex(r.index).dropna()
    pd_ = perf(d)
    print(f'\n=== 口径对照：每日再平衡 vs 20 日调仓（同区间 {len(d)} 天）===')
    print(f'  每日再平衡  年化 {pd_["年化"]*100:6.2f}%  波动 {pd_["波动"]*100:6.2f}%  '
          f'回撤 {pd_["最大回撤"]*100:7.2f}%  夏普 {pd_["夏普"]:.2f}')
    print(f'  20 日调仓   年化 {rows[0]["年化"]*100:6.2f}%  波动 {rows[0]["波动"]*100:6.2f}%  '
          f'回撤 {rows[0]["回撤"]*100:7.2f}%  夏普 {rows[0]["夏普"]:.2f}')

    T.to_csv('factor_lab/out_timing_test.csv', index=False)
    print('\n已存 factor_lab/out_timing_test.csv')


if __name__ == '__main__':
    main()
