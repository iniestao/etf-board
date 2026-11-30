#!/usr/bin/env python3
"""P4-5：给这套框架找天花板

P4-4 里用户的框架全线跑输（状态择时 Δ夏普 −0.05，高β选标 −0.15）。
但一个负结果有两种解释，必须分开：
    (a) 状态**判定**不准 → 换个更准的判定器就能救
    (b) "牛市干高β"这条路**本身**不通 → 判定再准也没用

区分办法：造一个作弊的 ORACLE，用**未来 60 日真实收益**回填状态。
这是纯前视、不可交易，只用来测天花板。

  ORACLE 赢 → 问题在判定，值得继续找更好的判定器
  ORACLE 也输 → 问题在逻辑本身，"牛市选高β"没有超额

同时给两个公平对照：
  SMA_HB    SMA200 线上买高β、线下空仓（二态，P3 已证二态有效）
  SMA_HL    SMA200 线上高β、线下低β（把"状态"用满）
  ORACLE_HL 上帝视角高β/低β（天花板 + 满状态）
  ORACLE_EW 上帝视角只做仓位（不换标的，测状态择时本身的天花板）

再补 N 敏感性（选 3/5/10 只），防止"输在集中度"这种可调参的借口。

输出 out_tl/p4_oracle.csv
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).parent))
import tl_core as C

OUT = C.OUT
COST = 5e-4
NAME = {-1: '熊', 0: '震荡', 1: '牛'}


def eff_ratio(mnav, n=60):
    net = (mnav - mnav.shift(n)).abs()
    path = mnav.diff().abs().rolling(n, min_periods=n).sum()
    return (net / path.replace(0, np.nan)).clip(0, 1)


def month_ends(idx):
    s = pd.Series(idx, index=idx)
    return pd.DatetimeIndex(s.groupby([idx.year, idx.month]).last().values)


def main() -> None:
    b = C.load_book('2013-01-01')
    rt = b.ret(1)
    broad = b.cls[b.cls == 'broad'].index
    tb = b.tradable[broad].fillna(False).astype(bool)
    mkt = rt[broad].where(tb).mean(axis=1, skipna=True).where(tb.sum(axis=1) >= 3)
    mnav = (1 + mkt.fillna(0)).cumprod()

    r60m = mnav / mnav.shift(60) - 1
    er = eff_ratio(mnav, 60)
    er_hi = er.rolling(250, min_periods=120).quantile(.67)
    st = pd.Series(0, index=mnav.index)
    st[(er > er_hi) & (r60m > 0)] = 1
    st[(er > er_hi) & (r60m < 0)] = -1
    ma200 = mnav.rolling(200, min_periods=200).mean()

    # 上帝视角：未来 60 日
    f60 = mnav.shift(-60) / mnav - 1
    oracle = pd.Series(0, index=mnav.index)
    oracle[f60 > .10] = 1
    oracle[f60 < -.10] = -1

    cn = b.cls[b.cls.isin(['broad', 'style', 'sector'])].index
    cov = rt[cn].rolling(120, min_periods=60).cov(mkt)
    var = mkt.rolling(120, min_periods=60).var()
    beta = cov.div(var, axis=0)

    me = month_ends(b.dates)
    me = me[me >= pd.Timestamp('2016-01-01')]

    def uni(t):
        liq = b.amt_ma.loc[t]
        ok = (liq > 3e7).reindex(cn).fillna(False)
        codes = cn[ok]
        ded = pd.DataFrame({'code': codes, 'idx': [b.idx.get(c, '') for c in codes],
                            'liq': liq[codes].values})
        ded = ded.sort_values('liq', ascending=False).drop_duplicates('idx')
        return pd.Index(ded.code.values)

    def pick(t, n, low=False):
        u = uni(t)
        v = beta.loc[t, u].dropna()
        if len(v) < n:
            return None
        return v.nsmallest(n).index if low else v.nlargest(n).index

    def build(rule, n=5):
        tg = pd.DataFrame(0.0, index=me, columns=b.codes)
        for t in me:
            u = uni(t)
            s = rule(t)
            if s is None or not len(u):
                continue
            if s == 1:
                sel = pick(t, n)
                w = 1.0 / len(sel) if sel is not None else 0
                if sel is not None:
                    tg.loc[t, sel] = w
            elif s == -1:
                if rule.allow_low:
                    sel = pick(t, n, low=True)
                    if sel is not None:
                        tg.loc[t, sel] = 1.0 / len(sel)
            else:
                tg.loc[t, u] = 1.0 / len(u)
        return tg

    class Rule:
        def __init__(self, f, allow_low=False):
            self.f, self.allow_low = f, allow_low
        def __call__(self, t):
            return self.f(t)

    def f_oracle(t):
        v = oracle.get(t, np.nan)
        return None if pd.isna(v) else int(v)

    def f_state(t):
        v = st.get(t, np.nan)
        return None if pd.isna(v) else int(v)

    def f_sma(t):
        m, a = mnav.get(t, np.nan), ma200.get(t, np.nan)
        if pd.isna(m) or pd.isna(a):
            return None
        return 1 if m > a else -1

    cfgs = {
        'EW':        (Rule(lambda t: 0), 5),
        'ST_HB':     (Rule(f_state), 5),
        'ORACLE_EW': (Rule(f_oracle), 5),          # 上帝视角，只调仓位（熊空仓）
        'ORACLE_HB': (Rule(f_oracle), 5),          # 上帝视角 + 牛高β
        'ORACLE_HL': (Rule(f_oracle, allow_low=True), 5),
        'SMA_HB':    (Rule(f_sma), 5),
        'SMA_HL':    (Rule(f_sma, allow_low=True), 5),
    }

    print('=' * 78)
    print('天花板检验：上帝视角 vs 事前判定')
    print('=' * 78)
    res = {}
    for k, (rule, n) in cfgs.items():
        # ORACLE_EW 不允许换标的：单独构造
        if k == 'ORACLE_EW':
            tg = pd.DataFrame(0.0, index=me, columns=b.codes)
            for t in me:
                u = uni(t)
                s = f_oracle(t)
                if s != -1 and len(u):
                    tg.loc[t, u] = 1.0 / len(u)
        else:
            tg = build(rule, n)
        nav = C.run_bt(tg, b, cost=COST)
        nav = nav.loc[nav.index >= me[0]]
        p = C.perf(C.to_rets(nav), nav)
        res[k] = p
        print(f'  {k:<11} 年化 {p["年化"]:6.2%}  回撤 {p["最大回撤"]:7.2%}  '
              f'波动 {p["波动"]:6.2%}  夏普 {p["夏普"]:5.3f}  Calmar {p["Calmar"]:5.3f}')

    print()
    d = {k: v['夏普'] for k, v in res.items()}
    print(f'  ORACLE_EW − EW      = {d["ORACLE_EW"]-d["EW"]:+.3f}  '
          f'← 若状态判定完美，纯择时能加多少')
    print(f'  ORACLE_HB − ORACLE_EW = {d["ORACLE_HB"]-d["ORACLE_EW"]:+.3f}  '
          f'← 判定完美时，"牛市换高β"还能加分吗')
    print(f'  SMA_HB − SMA(二态等权) = 见 P3 L1a 0.933；此处 {d["SMA_HB"]:+.3f}')

    # N 敏感性
    print()
    print('=' * 78)
    print('N 敏感性（防止"只是选太少/太多"的借口）')
    print('=' * 78)
    print(f'  {"N":<4}{"ST_HB":>10}{"SMA_HB":>10}{"ORACLE_HB":>12}')
    for n in (3, 5, 10, 20):
        row = []
        for lab, rule in [('ST', Rule(f_state)), ('SMA', Rule(f_sma)),
                          ('OR', Rule(f_oracle))]:
            tg = build(rule, n)
            nav = C.run_bt(tg, b, cost=COST)
            nav = nav.loc[nav.index >= me[0]]
            row.append(C.perf(C.to_rets(nav), nav)['夏普'])
        print(f'  {n:<4}{row[0]:>10.3f}{row[1]:>10.3f}{row[2]:>12.3f}')

    pd.Series({k: v['夏普'] for k, v in res.items()}).to_csv(OUT / 'p4_oracle.csv')


if __name__ == '__main__':
    main()
