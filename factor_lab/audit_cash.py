#!/usr/bin/env python3
"""把「反转期一半仓位是货币基金」这件事量化出来。

反转信号 = 选 20 日动量最低的。但货币 ETF 的动量天然接近 0（它本来就不动），
在普涨行情里它一定排在最低 —— 于是「反转」变成了「躲进货币基金」。
这不是策略，是没写在纸上的降仓。

检验：给池子加一条波动率下限（年化 8% ≈ 日 0.5%），把货币/短债剔出去，
其余一切不变，看夏普还剩多少。
"""
from __future__ import annotations

import sys

import numpy as np
import pandas as pd

sys.path.insert(0, 'factor_lab')
from audit_mom import greedy, prep, simulate  # noqa: E402
from dedup_test import perf  # noqa: E402

TOP_N = 8


def main():
    ps, close = prep(lag=1)
    rB, perB = simulate(ps, lambda p: greedy(p, list(p['sig'].index)))
    rBase, _ = simulate(ps, lambda p: list(p['cand']))
    print('注：以下「旧」为当前实现，「新」为剔除低波动标的后\n')

    # 用 20 日波动率下限剔掉货币 / 短债
    ret1 = close.pct_change(fill_method=None)
    vol20 = ret1.rolling(20, min_periods=15).std()

    for floor, tag in ((0.0, '不设下限（现状）'), (0.005, '年化 8%'), (0.010, '年化 16%')):
        rows = []
        for p in ps:
            keep = [c for c in p['cand']
                    if pd.notna(vol20.loc[p['t'], c]) and vol20.loc[p['t'], c] >= floor]
            q = dict(p)
            q['cand'] = keep
            q['sig'] = p['sig'][[c for c in p['sig'].index if c in set(keep)]]
            rows.append(q)
        r, per = simulate(rows, lambda p: greedy(p, list(p['sig'].index)))
        q = perf(r)
        # 反转期的实际波动率（看是不是在买货基）
        rev = [i for i, p in enumerate(rows) if p['hv']]
        mom_ = [i for i, p in enumerate(rows) if not p['hv']]
        pr = per[rev].mean() if rev else np.nan
        pm = per[mom_].mean() if mom_ else np.nan
        print(f'{tag:<16} 年化 {q["年化"]*100:>6.2f}%  回撤 {q["最大回撤"]*100:>7.2f}%  '
              f'夏普 {q["夏普"]:>5.2f}   反转期 {pr*100:>6.3f}%/期  '
              f'动量期 {pm*100:>6.3f}%/期  池 {len(rows[-1]["cand"]):>3d} 只')

    print('\n' + '=' * 72)
    print('反转期的持仓，波动率中位数（年化）')
    print('=' * 72)
    print(f'{"期":<12}{"状态":<6}{"持仓波动中位":>14}  持仓')
    for p in ps:
        if not p['hv']:
            continue
        pk = greedy(p, list(p['sig'].index))
        v = [float(vol20.loc[p['t'], c]) for c in pk if pd.notna(vol20.loc[p['t'], c])]
        if not v:
            continue
        print(f'{str(p["t"].date()):<12}{"反转":<6}{np.median(v)*np.sqrt(250)*100:>13.1f}%  '
              f'{" ".join(pk[:5])}')
    print('\n（货币 ETF 年化波动 ≈ 1~2%，债券 ETF ≈ 2~5%，股票 ETF 通常 20%+）')

    print('\n' + '=' * 72)
    print('结论口径')
    print('=' * 72)
    a, b = perf(rB), perf(rBase)
    print(f'  现状 B     年化 {a["年化"]*100:.2f}%  夏普 {a["夏普"]:.2f}')
    print(f'  现状 BASE  年化 {b["年化"]*100:.2f}%  夏普 {b["夏普"]:.2f}')


if __name__ == '__main__':
    main()
