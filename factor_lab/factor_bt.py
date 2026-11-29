#!/usr/bin/env python3
"""把真正的因子喂进同一个组合框架，看它能不能打败「全池等权」。

上一轮只用了 MOM20/REV20 一个信号，结论是「选股不如等权」。
但那是量价因子里最朴素的一个——不能代表 101 个 Alpha。
这里换成你自己两期都站得住的两个因子：

    a060  1 日 IC 0.0298（t 5.70）→ 20 日 0.0123（t 2.37）  唯一穿越所有持有期
    a032  20 日 IC 0.0420（t 6.88）                          全表最高

框架完全不变：同一池子、同指数去重①、20 日调仓、单边 5bp。
唯一的变量是信号源。如果 a060/a032 也打不过 BASE，那才叫「因子在 ETF 上确实无效」。

运行：cd etf_board && python3 factor_lab/factor_bt.py
"""
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, 'factor_lab')
from dedup_test import (COST, REBAL, TOP_N, WARM, index_tag, load,  # noqa: E402
                        perf)

PARQUET = 'factor_lab/alpha101_index.parquet'
FACTORS = ('a060', 'a032')
CORR_MAX = 0.80


def load_factors() -> dict[str, pd.DataFrame]:
    """因子文件是「因子|指数」的扁平宽表，拆回 date × 指数名。"""
    import pyarrow.parquet as pq
    names = pq.ParquetFile(PARQUET).schema.names
    cols = [c for c in names if c.split('|', 1)[0] in FACTORS]
    d = pd.read_parquet(PARQUET, columns=cols)
    out = {}
    for f in FACTORS:
        sub = d[[c for c in d.columns if c.startswith(f + '|')]]
        sub.columns = [c.split('|', 1)[1] for c in sub.columns]
        out[f] = sub.sort_index()
    return out


def to_etf(fac: pd.DataFrame, t: pd.Timestamp, codes, tag) -> pd.Series:
    """把「指数名 → 因子值」摊到「ETF 代码」上。"""
    row = fac.reindex([t]).iloc[0] if t in fac.index else None
    if row is None or row.isna().all():
        # 当天缺，往前找最近一个有值的交易日（最多退 3 天）
        pos = fac.index.searchsorted(t)
        for back in range(1, 4):
            if pos - back >= 0:
                r = fac.iloc[pos - back]
                if r.notna().any():
                    row = r
                    break
    if row is None:
        return pd.Series(dtype=float)
    v = pd.Series(tag[codes].values, index=codes)
    return row.reindex(v.values).set_axis(codes)


def bt(sig: dict[str, float] | str, facs: dict[str, pd.DataFrame],
       top_n: int = TOP_N, corr_max: float | None = CORR_MAX,
       rebal: int = REBAL, need_ic: bool = False):
    """sig: 'MOM20' / 'REV20' / dict(因子名→权重)。"""
    close, amt_ma, tradable = load()
    tag = index_tag(close)
    ret1 = close.pct_change(fill_method=None)
    mom20 = close.pct_change(20, fill_method=None)

    dates = close.index
    days = list(range(WARM, len(dates), rebal))

    rs, logs = [], []
    ic_pool = []

    for k, i in enumerate(days):
        t = dates[i]
        live = tradable.loc[t]
        codes = live[live].index
        if len(codes) < 30:
            continue

        sub = pd.DataFrame({'tag': tag[codes], 'amt': amt_ma.loc[t, codes]})
        cand = list(sub.sort_values('amt', ascending=False)
                    .groupby('tag').head(1).index)

        # 打分：统一转成截面百分位再加权
        if isinstance(sig, str):
            if sig == 'MOM20':
                s = mom20.loc[t, cand]
            elif sig == 'REV20':
                s = -mom20.loc[t, cand]
            else:
                raise ValueError(sig)
            score = s.dropna().rank(pct=True)
        else:
            parts, wts = [], []
            for f, w in sig.items():
                v = to_etf(facs[f], t, cand, tag)
                if v.empty:
                    continue
                parts.append(v.rank(pct=True))
                wts.append(w)
            if not parts:
                continue
            score = pd.concat(parts, axis=1).mul(wts, axis=1).sum(axis=1, min_count=1)
            score = score / sum(wts)
        score = score.dropna().sort_values(ascending=False)
        if len(score) < top_n:
            continue

        pick = list(score.index[:top_n])

        if corr_max is not None:
            R = ret1.loc[:t, cand].iloc[-60:]
            Cm = R.corr()
            pk = []
            for c in score.index:
                if len(pk) >= top_n:
                    break
                if all(abs(Cm.loc[c, p]) < corr_max for p in pk):
                    pk.append(c)
            pick = pk

        j = days[k + 1] if k + 1 < len(days) else len(dates)
        hold = ret1.iloc[i:j]
        w = pd.Series(1.0 / len(pick), index=pick)
        r = hold[pick].mul(w, axis=1).sum(axis=1, min_count=1)
        rs.append((t, r, w))

        if need_ic:
            fwd = close.iloc[j - 1] / close.iloc[i] - 1        # 下一个调仓周期的收益
            ic_pool.append((t, score, fwd))

        logs.append(dict(date=str(t.date()), n=len(cand), 持仓=len(pick)))

    # 拼净值
    out, prev = [], None
    for t, r, w in rs:
        if prev is not None:
            idx = w.index.union(prev.index)
            turn = float((w.reindex(idx).fillna(0)
                          - prev.reindex(idx).fillna(0)).abs().sum())
            r = pd.concat([pd.Series([-turn * COST], index=[r.index[0]]),
                           r.iloc[1:]])
        out.append(r)
        prev = w
    r = pd.concat(out).sort_index()

    ic = np.nan
    if need_ic and ic_pool:
        vals = []
        for t, sc, fwd in ic_pool:
            common = sc.index.intersection(fwd.dropna().index)
            if len(common) >= 30:
                vals.append(sc[common].corr(fwd[common], method='spearman'))
        ic = float(np.nanmean(vals)) if vals else np.nan

    return r, pd.DataFrame(logs), ic


def main():
    facs = load_factors()
    print(f'因子文件 {len(facs["a060"])} 行 × {facs["a060"].shape[1]} 指数，'
          f'{facs["a060"].index[0].date()} → {facs["a060"].index[-1].date()}')

    CASES = [
        ('BASE  全池等权',            None,                  None),
        ('MOM20 纯动量 top12',        'MOM20',               None),
        ('a060 top12',                {'a060': 1.0},         None),
        ('a032 top12',                {'a032': 1.0},         None),
        ('a060+a032 合成 top12',      {'a060': 0.5, 'a032': 0.5}, None),
        ('合成 + 相关性去重',          {'a060': 0.5, 'a032': 0.5}, CORR_MAX),
    ]

    rows, navs = [], {}
    for name, sig, cm in CASES:
        if sig is None:
            # BASE：同池子买全部，用 20 日调仓口径
            from dedup_test import run
            r = run()[0]['BASE']
            navs[name] = r
            p = perf(r)
            rows.append(dict(策略=name, 年化=p['年化'], 波动=p['波动'],
                             回撤=p['最大回撤'], 夏普=p['夏普'], IC=np.nan,
                             期数=35))
            continue
        r, L, ic = bt(sig, facs, corr_max=cm, need_ic=True)
        navs[name] = r
        p = perf(r)
        rows.append(dict(策略=name, 年化=p['年化'], 波动=p['波动'],
                         回撤=p['最大回撤'], 夏普=p['夏普'], IC=ic, 期数=len(L)))

    T = pd.DataFrame(rows)
    v = T.assign(年化=lambda x: (x.年化 * 100).round(2),
                 波动=lambda x: (x.波动 * 100).round(2),
                 回撤=lambda x: (x.回撤 * 100).round(2),
                 夏普=lambda x: x.夏普.round(2),
                 IC=lambda x: x.IC.round(3))
    print('\n=== 换信号源，框架不变（20 日调仓 / 单边 5bp / 同指数去重①）===')
    print(v.to_string(index=False))

    T.to_csv('factor_lab/out_factor_bt.csv', index=False)
    print('\n已存 factor_lab/out_factor_bt.csv')

    # 净值存下来给画图用
    pd.DataFrame({k: (1 + v_).cumprod() for k, v_ in navs.items()}) \
        .to_csv('factor_lab/out_factor_nav.csv')


if __name__ == '__main__':
    main()
