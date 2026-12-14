"""arXiv 100 篇因子论文抓取
================================
用 arXiv API 多关键词检索，去重后保留与「横截面因子 / 收益预测 / 资产定价」直接相关的论文。
产物: arxiv_papers.csv (id,title,authors,published,cats,abs,url,query)
"""
from __future__ import annotations

import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

import pandas as pd

HERE = Path('/workspace/etf_board/factor_lab')
OUT = HERE / 'arxiv_papers.csv'
API = 'https://export.arxiv.org/api/query?'
NS = {'a': 'http://www.w3.org/2005/Atom', 'arxiv': 'http://arxiv.org/schemas/atom'}

QUERIES = [
    'cat:q-fin.PM AND abs:"cross-section"',
    'cat:q-fin.PM AND abs:"cross-sectional"',
    'cat:q-fin.PM AND abs:"factor"',
    'cat:q-fin.PM AND abs:"anomaly"',
    'cat:q-fin.PM AND abs:"asset pricing"',
    'cat:q-fin.PM AND abs:"momentum"',
    'cat:q-fin.PM AND abs:"reversal"',
    'cat:q-fin.PM AND abs:"liquidity"',
    'cat:q-fin.PM AND abs:"volatility"',
    'cat:q-fin.PM AND abs:"machine learning"',
    'cat:q-fin.PM AND abs:"ETF"',
    'cat:q-fin.PM AND abs:"alpha"',
    'cat:q-fin.ST AND abs:"return predictability"',
    'cat:q-fin.ST AND abs:"factor model"',
    'cat:q-fin.PM AND abs:"portfolio"',
]


def parse(xml: bytes, query: str) -> list[dict]:
    root = ET.fromstring(xml)
    rows = []
    for e in root.findall('a:entry', NS):
        aid = e.find('a:id', NS).text.split('/abs/')[-1]
        rows.append(dict(
            id=aid,
            title=' '.join(e.find('a:title', NS).text.split()),
            authors=', '.join(a.find('a:name', NS).text for a in e.findall('a:author', NS)[:4]),
            published=e.find('a:published', NS).text[:10],
            cats=','.join(c.get('term') for c in e.findall('a:category', NS)),
            summary=' '.join(e.find('a:summary', NS).text.split()),
            url=f'https://arxiv.org/abs/{aid}',
            query=query,
        ))
    return rows


def main():
    allrows, seen = [], set()
    for q in QUERIES:
        url = API + urllib.parse.urlencode({
            'search_query': q, 'start': 0, 'max_results': 50,
            'sortBy': 'relevance', 'sortOrder': 'descending'})
        try:
            xml = urllib.request.urlopen(url, timeout=60).read()
        except Exception as ex:
            print('FAIL', q, ex)
            time.sleep(3)
            continue
        rows = parse(xml, q)
        print(f'{len(rows):3d}  {q}')
        for r in rows:
            if r['id'] not in seen:
                seen.add(r['id'])
                allrows.append(r)
        time.sleep(3.2)
    D = pd.DataFrame(allrows)
    # 只保留近年/相关类别，且摘要里至少出现一个因子关键词
    kw = ('factor', 'cross-section', 'cross section', 'anomal', 'momentum', 'reversal',
          'predict', 'return', 'portfolio', 'alpha', 'liquidity', 'volatility', 'asset pricing')
    mask = D['summary'].str.lower().apply(lambda s: any(k in s for k in kw))
    D = D[mask].drop_duplicates('id')
    D = D.sort_values('published', ascending=False).reset_index(drop=True)
    D.to_csv(OUT, index=False)
    print('unique:', len(D), '->', OUT)


if __name__ == '__main__':
    main()
