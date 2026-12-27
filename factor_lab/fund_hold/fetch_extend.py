# -*- coding: utf-8 -*-
"""第 22 轮 FACT 检验 —— 补抓 2019–2022 的季度披露（在原 2022+ 数据上追加）

只做追加：jjcc 2019-2021、HYPZ 2019-2022；按 (fund, quarter, code) / (fund, date, hy) 去重。
用法: python3 fetch_extend.py
"""
import time
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import pandas as pd

import fetch_pool as FP

OUT = FP.OUT


def main():
    t0 = time.time()
    pool = pd.read_csv(OUT / 'pool.csv', dtype={'code': str})
    codes = pool.code.tolist()
    old_h = pd.read_csv(OUT / 'holdings.csv', dtype={'fund': str, 'code': str})
    old_z = pd.read_csv(OUT / 'hypz.csv', dtype={'fund': str})

    with ThreadPoolExecutor(6) as ex:
        hold = list(ex.map(lambda c: FP.do_hold(c, years=(2019, 2020, 2021)), codes))
    with ThreadPoolExecutor(6) as ex:
        hz = list(ex.map(lambda c: FP.do_hypz(c, years=(2019, 2020, 2021, 2022)), codes))
    nh = pd.DataFrame([r for rows in hold for r in rows])
    nz = pd.DataFrame([r for rows in hz for r in rows])
    print('新增 holding 行', len(nh), '| 新增 hypz 行', len(nz), f'{time.time()-t0:.0f}s')

    H = pd.concat([old_h, nh], ignore_index=True).drop_duplicates(['fund', 'quarter', 'code'])
    Z = pd.concat([old_z, nz], ignore_index=True).drop_duplicates(['fund', 'date', 'hy'])
    H.to_csv(OUT / 'holdings.csv', index=False)
    Z.to_csv(OUT / 'hypz.csv', index=False)
    print('合并后 holdings', H.shape, ' quarters', H.quarter.min(), '→', H.quarter.max())
    print('合并后 hypz', Z.shape, ' dates', Z.date.min(), '→', Z.date.max())
    print(f'done {time.time()-t0:.0f}s')


if __name__ == '__main__':
    main()
