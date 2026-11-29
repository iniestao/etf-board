#!/usr/bin/env python3
"""相关性去重（去重②）的增量检验

问：同样的动量/反转信号，加不加「ρ>0.8 只留信号最强的那只」这道贪心筛，
    组合的波动率、最大回撤、夏普差多少？

控制变量：A / B 共用同一信号、同一池子、同一调仓日、同一成本，
          唯一差别是 B 多一道相关性筛。C 用来单独看「状态切换」值不值。

    A  状态切换 + 无相关性去重
    B  状态切换 + 相关性去重      ← 待检验
    C  纯动量     + 无相关性去重   ← 对照
    BASE 池内等权                ← 基准

运行：cd etf_board && python3 factor_lab/dedup_test.py
"""
from __future__ import annotations

import json
import sqlite3

import numpy as np
import pandas as pd

DB = 'data/etf.db'
IDX_JSON = 'factor_lab/idx_groups.json'

MIN_AMT = 3e7        # 20 日均成交额下限（元）
MIN_AGE = 120        # 上市天数下限
TOP_N = 12           # 目标持仓数
REBAL = 20           # 调仓间隔（交易日）
CORR_WIN = 60        # 相关性窗口
CORR_MAX = 0.80      # 相关性阈值
COST = 5e-4          # 单边 5bp
START = '2023-01-01'
WARM = 250           # 状态分位的预热期


# ---------------------------------------------------------------- 数据
_CACHE = {}


def load():
    if 'd' in _CACHE:
        return _CACHE['d']
    con = sqlite3.connect(DB)
    meta = pd.read_sql('SELECT code, name, first_date FROM etf_meta', con)
    df = pd.read_sql(
        f"SELECT code, date, close, amount, adj_factor FROM etf_daily "
        f"WHERE date >= '{START}' ORDER BY date", con)
    con.close()

    df['date'] = pd.to_datetime(df['date'])
    close = df.pivot(index='date', columns='code', values='close').sort_index()
    amount = df.pivot(index='date', columns='code', values='amount').sort_index()

    # 复权：ETF 会分红、会份额折算。不复权的话，除权日是一根假阴线，
    # 红利类 ETF 每年 4~5% 的分红在两年回测里能吃掉 8~10 个点，
    # 而且这个损失只落在「恰好持有到除权日」的组合上，会系统性地惩罚低换手策略。
    adj = df.pivot(index='date', columns='code',
                   values='adj_factor').sort_index().reindex(close.index)
    close = (close * adj.fillna(1.0)).astype('float32')

    first = pd.to_datetime(meta.set_index('code')['first_date']).reindex(close.columns)
    age = (close.index.to_numpy()[:, None] - first.to_numpy()[None, :]) \
        / np.timedelta64(1, 'D')
    age = pd.DataFrame(age, index=close.index, columns=close.columns)

    amt_ma = amount.rolling(20, min_periods=10).mean()
    tradable = (amt_ma >= MIN_AMT) & (age >= MIN_AGE) & close.notna()

    _CACHE['d'] = (close, amt_ma, tradable)
    return _CACHE['d']


def index_tag(close: pd.DataFrame) -> pd.Series:
    """code → 跟踪指数名。没有映射的各自独立成组（用代码自身当组名）。"""
    g = json.load(open(IDX_JSON))
    c2i = {c: k for k, v in g.items() for c in v}
    return pd.Series([c2i.get(c, c) for c in close.columns], index=close.columns)


# ---------------------------------------------------------------- 指标
def perf(r: pd.Series) -> dict:
    r = r.dropna()
    n = len(r)
    eq = (1 + r).cumprod()
    ann = eq.iloc[-1] ** (250 / n) - 1
    vol = r.std() * np.sqrt(250)
    dd = (eq / eq.cummax() - 1).min()
    return dict(年化=ann, 波动=vol, 最大回撤=dd,
                夏普=ann / vol if vol > 0 else np.nan,
                Calmar=ann / abs(dd) if dd < 0 else np.nan,
                月胜率=(r.resample('ME').apply(lambda x: (1 + x).prod() - 1) > 0).mean())


# ---------------------------------------------------------------- 主循环
def run(top_n=TOP_N, corr_max=CORR_MAX, rebal=REBAL, cost=COST, quiet=False):
    close, amt_ma, tradable = load()
    tag = index_tag(close)
    ret1 = close.pct_change(fill_method=None)
    ret20 = close.pct_change(20, fill_method=None)
    vol20 = ret1.rolling(20, min_periods=15).std()

    # 市场状态：全池 vol20 中位数，在过去 250 日的分位
    mkt_vol = vol20.where(tradable).median(axis=1)
    mkt_rank = mkt_vol.rolling(WARM, min_periods=60).rank(pct=True)

    dates = close.index
    rebal = list(range(WARM, len(dates), rebal))

    res = {k: [] for k in ('A', 'B', 'C', 'BASE')}
    log = []

    for k, i in enumerate(rebal):
        t = dates[i]
        live = tradable.loc[t]
        codes = live[live].index
        if len(codes) < 30:
            continue

        # 同指数去重①：组内成交额最大的那只
        sub = pd.DataFrame({'tag': tag[codes], 'amt': amt_ma.loc[t, codes]})
        keep = sub.sort_values('amt', ascending=False).groupby('tag').head(1).index
        cand = list(keep)

        # 信号：vol20 高 → 反转；低 → 动量
        high_vol = bool(mkt_rank.loc[t] > 0.6) if pd.notna(mkt_rank.loc[t]) else False
        mom = ret20.loc[t, cand]
        sig = -mom if high_vol else mom
        sig = sig.dropna().sort_values(ascending=False)
        if len(sig) < top_n:
            continue

        pick_a = list(sig.index[:top_n])

        # 去重②：贪心，与已选全部 ρ<0.8
        R = ret1.loc[:t, cand].iloc[-CORR_WIN:]
        Cm = R.corr()
        pick_b = []
        for c in sig.index:
            if len(pick_b) >= top_n:
                break
            if all(abs(Cm.loc[c, p]) < corr_max for p in pick_b):
                pick_b.append(c)

        pick_c = list(mom.dropna().sort_values(ascending=False).index[:top_n])

        # 平均两两相关性（衡量分散度）
        def avg_corr(pk):
            if len(pk) < 2:
                return np.nan
            m = Cm.loc[pk, pk].to_numpy()
            iu = np.triu_indices(len(pk), 1)
            return float(np.nanmean(m[iu]))

        # 持有到下一个调仓日
        j = rebal[k + 1] if k + 1 < len(rebal) else len(dates)
        hold = ret1.iloc[i:j]

        for name, pk in (('A', pick_a), ('B', pick_b), ('C', pick_c),
                         ('BASE', cand)):
            w = pd.Series(1.0 / len(pk), index=pk)
            r = hold[pk].mul(w, axis=1).sum(axis=1, min_count=1)
            res[name].append((t, r, w))

        per = {}
        for name, pk in (('A', pick_a), ('B', pick_b), ('C', pick_c),
                         ('BASE', cand)):
            w = pd.Series(1.0 / len(pk), index=pk)
            per[name] = float((1 + hold[pk].mul(w, axis=1).sum(
                axis=1, min_count=1)).prod() - 1)

        log.append(dict(date=str(t.date()), 状态='反转' if high_vol else '动量',
                        池=len(cand), A=len(pick_a), B=len(pick_b),
                        ρA=avg_corr(pick_a), ρB=avg_corr(pick_b),
                        rA=per['A'], rB=per['B'], rC=per['C'],
                        rBASE=per['BASE'],
                        pickA=pick_a, pickB=pick_b))

    # 拼净值，扣成本
    out = {}
    for name, seq in res.items():
        rs, prev_w = [], None
        for t, r, w in seq:
            if prev_w is not None:
                # 换手必须对齐到「并集」再相减：两个权重序列各自的索引不同，
                # 直接拿一个新索引的 Series 去减另一个，pandas 会把交集之外
                # 全部变成 NaN，sum 一跳过，成本就变成 0 —— 这是个安静的 bug。
                idx = w.index.union(prev_w.index)
                turn = float((w.reindex(idx).fillna(0)
                              - prev_w.reindex(idx).fillna(0)).abs().sum())
                c = pd.Series(index=[r.index[0]], data=[-turn * cost])
                r = pd.concat([c, r.iloc[1:]])
            rs.append(r)
            prev_w = w
        out[name] = pd.concat(rs).sort_index()

    L = pd.DataFrame(log)
    return out, L


def main():
    out, L = run()

    print(f'\n回测区间 {out["A"].index[0].date()} → {out["A"].index[-1].date()}'
          f'  调仓 {len(L)} 次  单边 {COST*1e4:.0f}bp')

    tab = pd.DataFrame({k: perf(v) for k, v in out.items()}).T
    for c in ('年化', '波动', '最大回撤', '月胜率'):
        tab[c] = (tab[c] * 100).round(2).astype(str) + '%'
    tab['夏普'] = tab['夏普'].round(2)
    tab['Calmar'] = tab['Calmar'].round(2)
    print('\n=== 净值表现 ===')
    print(tab.to_string())

    print('\n=== 分散度（每期持仓两两相关性，括号内为持仓数）===')
    print(f'  A 无去重   ρ均值 {L.ρA.mean():.3f}   中位 {L.ρA.median():.3f}   '
          f'持仓 {L.A.mean():.1f} 只')
    print(f'  B 去重②   ρ均值 {L.ρB.mean():.3f}   中位 {L.ρB.median():.3f}   '
          f'持仓 {L.B.mean():.1f} 只')
    print(f'  ρ 下降 {L.ρA.mean() - L.ρB.mean():.3f}，'
          f'持仓减少 {L.A.mean() - L.B.mean():.1f} 只')

    print('\n=== 状态分布 ===')
    print(L.状态.value_counts().to_string())

    nrev = (L.状态 == '反转').sum()
    if 0 < nrev < len(L):
        print('\n=== 分状态（每期平均区间收益）===')
        g = L.groupby('状态')[['rA', 'rB', 'rC', 'rBASE']].mean() * 100
        g['次数'] = L.groupby('状态').size()
        print(g.round(3).to_string())

    print('\n=== 逐期明细（前 12 行）===')
    print(L.head(12).to_string(index=False,
                               float_format=lambda x: f'{x:.3f}'))

    L.to_csv('factor_lab/out_dedup_log.csv', index=False)
    np.save('factor_lab/out_dedup_nav.npy',
            np.vstack([out[k].resample('D').last().ffill().to_numpy()
                       for k in ('A', 'B', 'C', 'BASE')]))
    print('\n已存 factor_lab/out_dedup_log.csv')


if __name__ == '__main__':
    main()
