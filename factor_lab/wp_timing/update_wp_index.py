#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""刷新万得微盘股指数（8841431.WI）日线 → wp_index.csv

数据源：韭圈儿公开接口（与 build_panel.load_index 同一 URL）。
已有文件时：用接口返回的新序列覆盖重叠日期，保留更早的行（2016-12-27
那一行接口没有）。接口失败重试 3 次，仍失败则非零退出。

用法：python3 update_wp_index.py
"""
from __future__ import annotations

import sys
import time

import pandas as pd
import requests

from pathlib import Path

HERE = Path(__file__).parent
OUT = HERE / 'wp_index.csv'
URL = ('https://ai2.jiucaishuo.com/api/index-valuation/history'
       '?code=8841431.WI&metric=close&years2=10')


def main():
    j = None
    for i in range(3):
        try:
            r = requests.get(URL, timeout=30)
            r.raise_for_status()
            j = r.json()
            break
        except Exception as e:
            print(f'第 {i + 1} 次请求失败：{e}')
            time.sleep(5 * (i + 1))
    if j is None:
        sys.exit('韭圈儿接口取不到，保留原 wp_index.csv')

    new = pd.DataFrame([(x['date'], x['close']) for x in j['series']],
                       columns=['date', 'close'])
    new['date'] = pd.to_datetime(new['date'])
    if OUT.exists():
        old = pd.read_csv(OUT, parse_dates=['date'])
        out = pd.concat([old[~old.date.isin(new.date)], new])
        out = out.sort_values('date').drop_duplicates('date', keep='last')
        print(f'wp_index.csv {len(old)} 行 → {len(out)} 行')
    else:
        out = new.sort_values('date').reset_index(drop=True)
        print(f'wp_index.csv 新建 {len(out)} 行')
    out = out.reset_index(drop=True)
    out.to_csv(OUT, index=False)
    print(f'区间 {out.date.min().date()} ~ {out.date.max().date()}')


if __name__ == '__main__':
    main()
