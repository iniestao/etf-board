#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""抓取新浪「个股资金流向」历史，用于近似研报的资金流广度 / 主力净流入率。

背景：华福研报的 flow_breadth / main_net_ratio 需要成分股 2016 年以来的
「主力资金净流入」。东财 push2his 在沙箱与 GitHub runner 均被断连（只回 121 天），
Wind 终端无批量接口，故用新浪公开接口的 netamount（资金净流入总额）作代理：
  - flow_breadth       = 成分中 netamount > 0 的占比
  - main_net_ratio     = Σ 成分 netamount / Σ 成分成交额（成交额用 v2 面板 amt_sum）
  - r0_flow_breadth    = 成分中 r0_net（超大单净流入）> 0 的占比（备选）

输出：sina_flow.npz（dates, codes, net, r0, ratio），只保留 panel 日期与
曾经进过 400 成分的股票（约 2,700 只 × 2,800 天，float32）。
"""
from __future__ import annotations

import json
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd
import requests

HERE = Path(__file__).parent
S = requests.Session()
S.headers.update({'User-Agent': 'Mozilla/5.0', 'Referer': 'https://finance.sina.com.cn/'})
URL = ('https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/'
       'MoneyFlow.ssl_qsfx_zjlrqs?daima={code}&num=5000')


def to_sina(code: str) -> str:
    return ('sh' if code[0] in '56' else 'sz') + code


def fetch(code: str):
    u = URL.format(code=to_sina(code))
    for k in range(3):
        try:
            r = S.get(u, timeout=25)
            r.raise_for_status()
            arr = json.loads(r.text) if r.text.strip() not in ('', 'null') else []
            return code, arr
        except Exception:
            time.sleep(1.5 * (k + 1))
    return code, None


def main():
    z = np.load(HERE / 'members_v2.npz', allow_pickle=False)
    dates = z['dates'].astype(str)
    codes_all = z['codes'].astype(str)
    member = z['member']
    ever = np.where(member.any(0))[0]
    codes = codes_all[ever]
    di = {d: i for i, d in enumerate(dates)}
    T, N = len(dates), len(codes)
    net = np.full((T, N), np.nan, dtype=np.float32)
    r0 = np.full((T, N), np.nan, dtype=np.float32)
    ratio = np.full((T, N), np.nan, dtype=np.float32)
    t0 = time.time()
    done = 0
    with ThreadPoolExecutor(max_workers=8) as ex:
        for code, arr in ex.map(fetch, codes):
            done += 1
            if arr is None:
                print('FAIL', code, flush=True)
                continue
            col = int(np.where(codes == code)[0][0])
            for row in arr:
                i = di.get(row.get('opendate'))
                if i is None:
                    continue
                try:
                    net[i, col] = float(row.get('netamount') or 0)
                    r0[i, col] = float(row.get('r0_net') or 0)
                    ratio[i, col] = float(row.get('ratioamount') or 0)
                except (TypeError, ValueError):
                    pass
            if done % 200 == 0:
                print(f'{done}/{N}  {time.time() - t0:.0f}s', flush=True)
    np.savez_compressed(HERE / 'sina_flow.npz', dates=dates, codes=codes,
                        net=net, r0=r0, ratio=ratio)
    print('saved', net.shape, 'nan share %.3f' % np.isnan(net).mean(), flush=True)


if __name__ == '__main__':
    main()
