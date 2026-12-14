"""方向 3：风险调整动量 + 多周期一致性 + 同月季节性
----------------------------------------------------
1. 风险调整动量：MOM/σ —— 同样是 20 日涨 10%，波动 10% 与 30% 的含金量不同。
2. 多周期一致性：5/10/20/60/120 日收益符号一致 → 趋势更可信。
3. 同月季节性（Heston-Sadka）：去年同月的 20 日收益；A 股 ETF 的主题轮动
   有「每年同一个政策月」的记忆。
4. 动量加速度：短期动量 − 长期动量/3。
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from sprint_lib import Ctx, show


def main():
    C = Ctx()
    P = C.P
    r = P.close.pct_change(fill_method=None)
    mom = lambda n: P.close.pct_change(n, fill_method=None)

    vol60 = r.rolling(60, min_periods=40).std()
    vol120 = r.rolling(120, min_periods=80).std()

    m20_risk = mom(20) / vol60.replace(0, np.nan)
    m60_risk = mom(60) / vol120.replace(0, np.nan)
    signs = sum(np.sign(mom(n)) for n in (5, 10, 20, 60, 120)) / 5.0
    accel = mom(20) - mom(60) / 3.0
    season = mom(20).shift(244)

    rows = [
        C.eval('MOM20_RISK', m20_risk, 'L 风险调整动量', '20 日收益 / 60 日波动'),
        C.eval('MOM60_RISK', m60_risk, 'L 风险调整动量', '60 日收益 / 120 日波动'),
        C.eval('MOM_CONSIST', signs, 'L 风险调整动量', '5/10/20/60/120 日收益符号一致性'),
        C.eval('MOM_ACCEL', accel, 'L 风险调整动量', '20 日动量 − 60 日动量/3'),
        C.eval('SEASON_12', season, 'L 风险调整动量', '去年同期 20 日收益（同月季节性）'),
    ]
    D = C.commit(rows, 'mom')
    show(D)


if __name__ == '__main__':
    main()
