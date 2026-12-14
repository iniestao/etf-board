"""方向 7：指数估值（PE）—— 真正的基本面/估值维度
--------------------------------------------------------
dist/idxpe/{idx_code}.txt 有 323 个指数 2015 年以来的日频 PE-TTM（中证 index-perf）。
因子（全部日频可得、低换手）：
  VAL_PE         log(PE)
  VAL_PE_PCT3Y   PE 在自身过去 3 年（730 交易日）的分位
  VAL_PE_PCT5Y   PE 在自身过去 5 年（1215 交易日）的分位
  VAL_PE_PCT1Y   PE 在自身过去 1 年（244 交易日）的分位
  VAL_PE_CHG1Y   PE 一年变化率（log）
这是 100 个量价因子 + 正交叶子之外的新信息源：估值。
"""
from __future__ import annotations

import glob
import json
import os
from pathlib import Path

import numpy as np
import pandas as pd

from panel import load_universe
from sprint_lib import Ctx, show


def main():
    C = Ctx()
    P = C.P
    m = json.load(open('/workspace/etf_board/pipeline/etf_idx_map.json'))
    idxname = {v['n'].replace('指数', ''): k for k, v in m['idx'].items()}
    # 也保留原名
    for k, v in m['idx'].items():
        idxname.setdefault(v['n'], k)

    pe_files = {os.path.basename(f)[:-4] for f in glob.glob('/workspace/etf_board/dist/idxpe/*.txt')}
    col2code = {}
    for c in P.close.columns:
        code = idxname.get(c) or idxname.get(str(c) + '指数')
        if code and code in pe_files:
            col2code[c] = code
    print('universe 有 PE 的列', len(col2code), 'of', len(P.close.columns))
    codes_need = sorted(set(col2code.values()))
    raw = {}
    for code in codes_need:
        d = pd.read_csv(f'/workspace/etf_board/dist/idxpe/{code}.txt', sep='\t', header=None,
                        names=['date', 'pe'], dtype={'date': str, 'pe': float})
        d['date'] = pd.to_datetime(d['date'], format='%Y%m%d')
        raw[code] = d.set_index('date')['pe']
    print('loaded', len(raw))

    # 对齐到 P.date
    pe = pd.DataFrame({c: raw[code].reindex(raw[code].index.union(P.date)).ffill().reindex(P.date)
                       for c, code in col2code.items()})
    print('pe panel', pe.shape, 'nonnull last', pe.iloc[-1].notna().sum(),
          'pe median', round(float(pe.stack().median()), 1),
          'min', round(float(pe.stack().min()), 1), 'max', round(float(pe.stack().max()), 1))
    pe = pe.where(pe > 0)

    logpe = np.log(pe)
    pct3 = pe.rolling(730, min_periods=250).rank(pct=True)
    pct5 = pe.rolling(1215, min_periods=250).rank(pct=True)
    pct1 = pe.rolling(244, min_periods=120).rank(pct=True)
    chg1 = logpe - logpe.shift(244)
    print('coverage pct3', round(float(pct3.notna().mean().mean()), 3))

    rows = [
        C.eval('VAL_PE', logpe, 'N 估值', 'log(指数 PE-TTM)'),
        C.eval('VAL_PE_PCT1Y', pct1, 'N 估值', 'PE 在自身过去 1 年分位'),
        C.eval('VAL_PE_PCT3Y', pct3, 'N 估值', 'PE 在自身过去 3 年分位'),
        C.eval('VAL_PE_PCT5Y', pct5, 'N 估值', 'PE 在自身过去 5 年分位'),
        C.eval('VAL_PE_CHG1Y', chg1, 'N 估值', 'PE 一年变化率（log 差分）'),
    ]
    D = C.commit(rows, 'val')
    show(D)


if __name__ == '__main__':
    main()
