"""抓取全部 A 股的「总股本变动史」（东财 F10 RPT_F10_EH_EQUITY）
==========================================================
用途：给自编微盘 400 提供 point-in-time 总市值 —— close_unadj(t) × 总股本(t)。
东财接口一次返回一只股票的全部股本变动记录（END_DATE / TOTAL_SHARES），
落盘 equity_hist.csv.gz，后续 build_panel_v2.py 读取。

用法：python3 fetch_equity_hist.py [--limit=N] [--out=equity_hist.csv.gz]
"""
from __future__ import annotations

import argparse
import csv
import gzip
import sqlite3
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import threading

import requests

HERE = Path(__file__).parent
LAB = HERE.parent
URL = 'https://datacenter.eastmoney.com/securities/api/data/v1/get'
HDR = {'User-Agent': 'Mozilla/5.0', 'Referer': 'https://emweb.securities.eastmoney.com/'}
CONC = 8


def secu(code: str) -> str:
    return f'{code}.SH' if code.startswith('6') else f'{code}.SZ'


_TLS = threading.local()


def _sess():
    if not hasattr(_TLS, 's'):
        _TLS.s = requests.Session()
        _TLS.s.headers.update(HDR)
    return _TLS.s


def fetch(code: str, tries: int = 3):
    sess = _sess()
    p = {
        'reportName': 'RPT_F10_EH_EQUITY',
        'columns': 'SECUCODE,END_DATE,TOTAL_SHARES,LIMITED_SHARES,CHANGE_REASON',
        'filter': f'(SECUCODE="{secu(code)}")',
        'pageNumber': 1, 'pageSize': 500,
        'sortColumns': 'END_DATE', 'sortTypes': -1,
        'source': 'WEB', 'client': 'WEB',
    }
    for i in range(tries):
        try:
            r = sess.get(URL, params=p, timeout=12)
            j = r.json()
            res = j.get('result') or {}
            rows = res.get('data') or []
            return code, rows
        except Exception:
            time.sleep(0.4 * (i + 1))
    return code, None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--out', default=str(HERE / 'equity_hist.csv.gz'))
    a = ap.parse_args()

    con = sqlite3.connect(LAB / 'stocks.db')
    codes = [r[0] for r in con.execute('select distinct code from daily order by code')]
    con.close()
    if a.limit:
        codes = codes[:a.limit]
    print(f'待抓 {len(codes)} 只 → {a.out}', flush=True)

    tmp = a.out + '.tmp'
    out = gzip.open(tmp, 'wt', encoding='utf-8', newline='')
    w = csv.writer(out)
    w.writerow(['code', 'end_date', 'total_shares', 'limited_shares', 'reason'])
    done = ok = 0
    fail = []
    t0 = time.time()
    with ThreadPoolExecutor(CONC) as ex:
        futs = []
        for c in codes:
            futs.append(ex.submit(fetch, c))
        for f in as_completed(futs):
            code, rows = f.result()
            done += 1
            if rows is None:
                fail.append(code)
            elif rows:
                ok += 1
                for r in rows:
                    d = (r.get('END_DATE') or '')[:10]
                    ts = r.get('TOTAL_SHARES')
                    if d and ts:
                        w.writerow([code, d, int(ts), r.get('LIMITED_SHARES') or '', r.get('CHANGE_REASON') or ''])
            if done % 500 == 0:
                print(f'  [{done}/{len(codes)}] ok={ok} fail={len(fail)} {time.time()-t0:.0f}s', flush=True)
    out.close()
    import os
    os.replace(tmp, a.out)
    print(f'完成：ok={ok} 无记录={done-ok-len(fail)} fail={len(fail)} {time.time()-t0:.0f}s', flush=True)
    if fail:
        print('失败样例', fail[:20], flush=True)


if __name__ == '__main__':
    main()
