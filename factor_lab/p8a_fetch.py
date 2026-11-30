"""P8-A 抓取分钟线（新浪 1023 根上限）

三个粒度互相独立取样：
  scale=5  → 约 21 个交易日（细粒度形态）
  scale=15 → 约 64 个交易日（中期稳健性）
  scale=60 → 约 256 个交易日（长样本）
"""
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import pandas as pd
import requests

sys.path.insert(0, os.path.dirname(__file__))
import tl_core as C

OUT = os.path.join(os.path.dirname(__file__), 'out_tl')
os.makedirs(OUT, exist_ok=True)

UA = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      'Referer': 'https://finance.sina.com.cn/'}
URL = ('https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData'
       '?symbol={sym}&scale={sc}&ma=no&datalen=1023')


def fetch(sym, sc, retry=3):
    for k in range(retry):
        try:
            r = requests.get(URL.format(sym=sym, sc=sc), headers=UA, timeout=20)
            d = r.json()
            if isinstance(d, list) and d:
                return pd.DataFrame(d)
            time.sleep(0.4 + k)
        except Exception:
            time.sleep(0.6 + k)
    return None


def main():
    b = C.load_book('2024-01-01')
    pool = b.cls[b.cls.isin(['sector', 'style', 'broad'])].index
    liq = b.amt_ma.iloc[-20:][pool].mean()
    pool = [c for c in pool
            if liq.get(c, 0) > 3e7 and b.close[c].iloc[-1] > 0]
    print(f'[池] 沪深 A 股 ETF {len(pool)} 只（近 20 日均额>3000万）')

    meta = pd.DataFrame({'code': pool, 'name': [b.name.get(c, '') for c in pool],
                         'idx': [b.idx.get(c, '') for c in pool],
                         'cluster': [b.cluster.get(c, '') for c in pool],
                         'cls': [b.cls.get(c, '') for c in pool],
                         'amt20': [liq.get(c, 0) for c in pool]})
    meta['sym'] = ['sh' + c if c.startswith(('5', '6')) else 'sz' + c for c in pool]
    meta.to_csv(f'{OUT}/p8_meta.csv', index=False, encoding='utf-8-sig')

    for sc in (5, 15, 60):
        rows = []
        fail = []

        def job(sym):
            d = fetch(sym, sc)
            if d is None or d.empty:
                fail.append(sym)
                return
            d['sym'] = sym
            rows.append(d)

        t0 = time.time()
        with ThreadPoolExecutor(max_workers=6) as ex:
            list(ex.map(job, meta.sym.tolist()))
        if not rows:
            print(f'scale={sc}: 全部失败')
            continue
        df = pd.concat(rows, ignore_index=True)
        df = df.rename(columns={'day': 'dt', 'volume': 'vol'})
        for c in ('open', 'high', 'low', 'close', 'vol'):
            df[c] = pd.to_numeric(df[c], errors='coerce')
        df['dt'] = pd.to_datetime(df.dt)
        df.to_parquet(f'{OUT}/p8_min{sc}.parquet', index=False)
        nd = df.dt.dt.date.nunique()
        print(f'scale={sc:2d}: {len(df):7d} 根  {df.sym.nunique():3d} 只  '
              f'{df.dt.min():%Y-%m-%d}~{df.dt.max():%Y-%m-%d}  {nd:3d} 天  '
              f'失败 {len(fail)}  {time.time()-t0:.0f}s')


if __name__ == '__main__':
    main()
