"""个股快照元数据：新浪行业分类 + 总市值（中性化用）
==========================================================================
R17 做「行业+市值中性化」需要两只横截面维度，本地 stocks.db 只有量价：
  - 行业：新浪「申万行业」31 个一级分类（Market_Center.getHQNodes 的 sw_* 节点）
  - 市值：新浪 hs_a 快照的 mktcap（万元，总市值）/ nmc（流通市值）
输出 stock_meta.csv：code,name,industry,mktcap_wan,nmc_wan,price,asof
注意：这是**当前时点**快照；历史市值用 close_t / close_asof 回溯
（总股本变动除权送股由未复权价格自然抵消；增发/回购为近似误差）。
"""
from __future__ import annotations

import json
import re
import time
from pathlib import Path

import pandas as pd
import requests

HERE = Path(__file__).parent
URL = 'https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData'
NODES_URL = 'https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodes'
H = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
     'Referer': 'https://finance.sina.com.cn'}
OUT = HERE / 'stock_meta.csv'


def get_node(node: str, max_pages: int = 80) -> list[dict]:
    out = []
    for pg in range(1, max_pages + 1):
        for attempt in range(3):
            try:
                r = requests.get(URL, params=dict(page=pg, num=100, sort='symbol',
                                                  asc=1, node=node), headers=H, timeout=20)
                d = json.loads(r.text) if r.text.strip().startswith('[') else []
                break
            except Exception:
                time.sleep(1 + attempt)
                d = []
        if not d:
            break
        out.extend(d)
        if len(d) < 100:
            break
        time.sleep(0.05)
    return out


def main():
    # 1) 全 A 快照（市值）
    allrows = get_node('hs_a')
    print('hs_a rows', len(allrows), flush=True)
    snap = pd.DataFrame(allrows)[['code', 'name', 'trade', 'mktcap', 'nmc']]

    # 2) 申万行业（新浪节点）→ 成分
    r = requests.get(NODES_URL, headers=H, timeout=20)
    tree = json.loads(r.text)

    def find_sw(x):
        if isinstance(x, list):
            if len(x) >= 3 and x[0] == '申万行业' and isinstance(x[1], list):
                return x[1]
            for y in x:
                z = find_sw(y)
                if z:
                    return z
        return None

    sw = find_sw(tree)
    rows = []
    for name, _, node in sw:
        mem = get_node(node)
        for x in mem:
            rows.append({'code': x['code'], 'industry': name})
        print(f'  {node:10s} {name:8s} {len(mem)}', flush=True)
        time.sleep(0.05)
    ind = pd.DataFrame(rows).drop_duplicates('code')
    print('industry covered', len(ind), 'of hs_a', len(snap), flush=True)

    m = snap.merge(ind, on='code', how='left')
    m['industry'] = m['industry'].fillna('未知')
    m = m.rename(columns={'trade': 'price', 'mktcap': 'mktcap_wan', 'nmc': 'nmc_wan'})
    m['asof'] = pd.Timestamp.today().strftime('%Y-%m-%d')
    m.to_csv(OUT, index=False)
    print(m['industry'].value_counts().to_string())
    print('saved', OUT, m.shape, m['asof'].iloc[0])


if __name__ == '__main__':
    main()
