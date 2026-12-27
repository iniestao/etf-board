# -*- coding: utf-8 -*-
"""第 22 轮方法对比 —— 第 1 步：抓样本池数据

产出（probe_out2/）:
  pool.csv        入选的 30 只主动权益基金
  navs.csv.gz     日净值收益
  holdings.csv    季报十大重仓 + 半年报/年报全持仓（按年抓，topline=300）
  hypz.csv        证监会门类行业占比（算股票仓位 anchor）

用法: python3 fetch_pool.py [--n 30] [--pool 70]
"""
import os, re, json, time, argparse, random
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import numpy as np, pandas as pd, requests

HERE = Path(__file__).resolve().parent
OUT = HERE / 'probe_out2'; OUT.mkdir(exist_ok=True)
UA = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      'Referer': 'https://fundf10.eastmoney.com/'}

NAV_URL = 'https://fund.eastmoney.com/pingzhongdata/{code}.js'
JJCC_URL = ('https://fundf10.eastmoney.com/FundArchivesDatas.aspx?type=jjcc&code={code}'
            '&topline=300&year={year}&month={month}')
HYPZ_URL = 'https://api.fund.eastmoney.com/f10/HYPZ?fundCode={code}&year={year}&callback='


def get(url, tries=3):
    last = None
    for i in range(tries):
        try:
            r = requests.get(url, headers=UA, timeout=25)
            r.raise_for_status()
            return r
        except Exception as e:
            last = e
            time.sleep(0.8 * (i + 1))
    raise last


# ---------------- 解析 ----------------
def parse_nav(js):
    m = re.search(r'Data_netWorthTrend\s*=\s*(\[.*?\])\s*;', js, re.S)
    if not m:
        return None
    arr = json.loads(m.group(1))
    df = pd.DataFrame({'ms': [a['x'] for a in arr], 'nav': [a['y'] for a in arr],
                       'ret': [a.get('equityReturn') for a in arr]})
    df['date'] = (pd.to_datetime(df.ms, unit='ms', utc=True).dt.tz_convert('Asia/Shanghai')
                  .dt.strftime('%Y-%m-%d'))
    df['ret'] = pd.to_numeric(df.ret, errors='coerce') / 100.0
    return df[['date', 'nav', 'ret']].drop_duplicates('date').sort_values('date')


def parse_jjcc(html, fund):
    """返回 (报告中所有季度块的行)  字段: quarter, code, name, pct"""
    rows = []
    txt = html.replace('&nbsp;', ' ')
    for blk in txt.split('boxitem w790')[1:]:
        mt = re.search(r'(\d{4})年(\d)季度股票投资明细', blk)
        if not mt:
            continue
        q = f'{mt.group(1)}Q{mt.group(2)}'
        for tr in re.findall(r'<tr>(.*?)</tr>', blk, re.S):
            td = [re.sub(r'<.*?>', '', c).strip() for c in re.findall(r'<td.*?>(.*?)</td>', tr, re.S)]
            if len(td) < 6:
                continue
            cd = td[1]
            if not re.match(r'^[0-9A-Za-z.]{5,6}$', cd):
                continue
            pc = next((x for x in td[3:] if x.endswith('%')), '0')
            try:
                pct = float(pc.replace('%', ''))
            except ValueError:
                pct = 0.0
            rows.append({'fund': fund, 'quarter': q, 'code': cd, 'name': td[2], 'pct': pct})
    return rows


def parse_hypz(js, fund):
    rows = []
    try:
        d = json.loads(js[js.index('(') + 1: js.rindex(')')]) if js.strip().startswith('(') else json.loads(js)
    except Exception:
        try:
            d = json.loads(js)
        except Exception:
            return rows
    for qi in d.get('Data', {}).get('QuarterInfos', []) or []:
        for x in qi.get('HYPZInfo', []):
            rows.append({'fund': fund, 'date': qi['JZRQ'], 'hy': x['HYMC'],
                         'pct': float(x['ZJZBL'] or 0)})
    return rows


# ---------------- 抓单只 ----------------
def do_nav(code):
    try:
        return code, parse_nav(get(NAV_URL.format(code=code)).text)
    except Exception:
        return code, None


def do_hold(code, years=(2022, 2023, 2024, 2025, 2026)):
    out = []
    try:
        for y in years:
            for m in (3, 6, 12):
                h = get(JJCC_URL.format(code=code, year=y, month=m)).text
                out += parse_jjcc(h, code)
                time.sleep(0.05)
    except Exception:
        pass
    return out


def do_hypz(code, years=(2023, 2024, 2025, 2026)):
    out = []
    try:
        for y in years:
            out += parse_hypz(get(HYPZ_URL.format(code=code, year=y)).text, code)
            time.sleep(0.05)
    except Exception:
        pass
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--n', type=int, default=30)
    ap.add_argument('--pool', type=int, default=80)
    ap.add_argument('--seed', type=int, default=20261227)
    a = ap.parse_args()
    t0 = time.time()

    # 1) 候选池
    js = get('http://fund.eastmoney.com/js/fundcode_search.js').text
    arr = json.loads(js[js.index('['): js.rindex(']') + 1])
    allf = pd.DataFrame(arr, columns=['code', 'pinyin', 'name', 'type', 'full'])
    m = allf['type'].isin(['股票型', '混合型-偏股', '混合型-灵活', '混合型-平衡'])
    m &= ~allf['name'].str.contains('指数|ETF|联接|量化|QDII|FOF|境外|港股通|沪港深|定开|持有', regex=True)
    cand = allf[m].drop_duplicates('code')
    cand = cand[cand['code'].str.match(r'^\d{6}$')]
    print('候选', len(cand))
    rng = random.Random(a.seed)
    pick = cand.sample(min(a.pool, len(cand)), random_state=a.seed).reset_index(drop=True)

    # 2) 净值过滤（成立早、存续到最近）
    navs = {}
    with ThreadPoolExecutor(6) as ex:
        for code, df in ex.map(do_nav, pick.code.tolist()):
            if df is not None and len(df) > 800:
                navs[code] = df
    sel = [c for c, d in navs.items() if d.date.iloc[0] <= '2021-12-31' and d.date.iloc[-1] >= '2026-06-30']
    print('净值通过', len(sel), f'{time.time()-t0:.0f}s')

    # 3) 证监会行业占比（股票仓位 anchor）过滤：最近一期股票合计 > 60%
    hz = {}
    with ThreadPoolExecutor(6) as ex:
        for rows in ex.map(do_hypz, sel):
            if rows:
                d = pd.DataFrame(rows)
                hz[d.fund.iloc[0]] = d
    keep = []
    for c in sel:
        d = hz.get(c)
        if d is None or d.empty:
            continue
        last = d[d.date == d.date.max()].pct.sum()
        if last >= 60:
            keep.append((c, last))
    keep = keep[:a.n]
    codes = [c for c, _ in keep]
    print('股票仓位>60% →', len(codes), f'{time.time()-t0:.0f}s')

    # 4) 重仓/全持仓
    hold = []
    with ThreadPoolExecutor(6) as ex:
        for rows in ex.map(do_hold, codes):
            hold += rows
    H = pd.DataFrame(hold)
    print('持仓行', len(H), f'{time.time()-t0:.0f}s')

    # 5) 落盘
    nm = dict(zip(allf.code, allf.name))
    tp = dict(zip(allf.code, allf.type))
    pool = pd.DataFrame({'code': codes, 'name': [nm.get(c, '') for c in codes],
                         'type': [tp.get(c, '') for c in codes],
                         'stock_pct': [dict(keep)[c] for c in codes]})
    pool.to_csv(OUT / 'pool.csv', index=False)
    navs = {c: navs[c] for c in codes if c in navs}
    pd.concat([v.assign(code=k) for k, v in navs.items()]).to_csv(OUT / 'navs.csv.gz', index=False, compression='gzip')
    H.to_csv(OUT / 'holdings.csv', index=False)
    pd.concat([hz[c].assign(fund_hold=c) for c in codes if c in hz]).to_csv(OUT / 'hypz.csv', index=False)
    print('done', f'{time.time()-t0:.0f}s')
    print(pool.head(12).to_string())


if __name__ == '__main__':
    main()
