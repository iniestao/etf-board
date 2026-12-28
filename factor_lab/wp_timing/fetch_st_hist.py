"""历史 ST 区间：深市用交易所简称变更表，沪市用「曾用名 + 风险警示公告」还原
=====================================================================
- SZ（000/001/002/003/300/301）：深交所「简称变更」全量表（带日期，精确）。
- SH（600/601/603/605/688）：沪市没有公开的带日期简称变更表，用两步近似：
    1) 东财 F10 公司概况拿 SECURITY_NAME_ABBR / FORMERNAME，筛出「曾用名含 ST/*ST/退」的股票；
    2) 东财公告接口按股票翻页，抓 2016 年以来标题含「风险警示」的公告，解析
       「实施/被实施」= 戴帽、「撤销」= 摘帽；「可能/提示/申请」类排除。
  公告日 ≈ 生效日（差 1-2 个交易日），对日频调仓的影响可忽略。
输出：st_spells_sz.csv / st_spells_sh.csv（code,start,end,note）
"""
from __future__ import annotations

import re
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import akshare as ak
import pandas as pd
import requests

HERE = Path(__file__).parent
LAB = HERE.parent
H = {'User-Agent': 'Mozilla/5.0', 'Referer': 'https://emweb.securities.eastmoney.com/'}
ANN = 'https://np-anotice-stock.eastmoney.com/api/security/ann'
SURVEY = 'https://emweb.securities.eastmoney.com/PC_HSF10/CompanySurvey/PageAjax'


def is_st_name(n: str) -> bool:
    n = str(n or '')
    return ('ST' in n) or ('退' in n)


def sz_spells():
    nm = ak.stock_info_sz_change_name(symbol='简称变更')
    nm['变更日期'] = pd.to_datetime(nm['变更日期'])
    nm = nm.sort_values(['证券代码', '变更日期'])
    rows = []
    for code, g in nm.groupby('证券代码'):
        cur = None
        start = None
        for d, name in zip(g['变更日期'], g['变更后简称']):
            st = is_st_name(name)
            if st and not cur:
                start = d
                cur = True
            elif (not st) and cur:
                rows.append((code, start.date(), d.date(), '简称:' + str(name)))
                cur = False
        if cur:
            rows.append((code, start.date(), pd.Timestamp('2026-12-25').date(), '简称:未摘帽'))
    df = pd.DataFrame(rows, columns=['code', 'start', 'end', 'note'])
    df['code'] = df['code'].astype(str).str.zfill(6)
    return df


def get_survey(code):
    try:
        r = requests.get(SURVEY, params={'code': 'SH' + code}, headers=H, timeout=20)
        jb = (r.json().get('jbzl') or [{}])[0]
        return code, jb.get('SECURITY_NAME_ABBR') or '', jb.get('FORMERNAME') or ''
    except Exception:
        return code, None, None


def fetch_surveys(codes, out):
    rows = []
    t0 = time.time()
    with ThreadPoolExecutor(8) as ex:
        futs = [ex.submit(get_survey, c) for c in codes]
        for i, f in enumerate(as_completed(futs)):
            rows.append(f.result())
            if (i + 1) % 500 == 0:
                print(f'  survey {i+1}/{len(codes)} {time.time()-t0:.0f}s', flush=True)
    df = pd.DataFrame(rows, columns=['code', 'name', 'former'])
    df.to_csv(out, index=False)
    return df


def ann_titles(code, max_pages=12):
    """返回该股票 2016 年以来标题含风险警示的公告 [(date,title)]"""
    out = []
    for pi in range(1, max_pages + 1):
        p = {'sr': -1, 'page_size': 100, 'page_index': pi, 'ann_type': 'A',
             'client_source': 'web', 'stock_list': code, 'f_node': 0, 's_node': 0}
        try:
            j = requests.get(ANN, params=p, headers=H, timeout=20).json()
        except Exception:
            break
        d = (j.get('data') or {}).get('list') or []
        if not d:
            break
        for x in d:
            t = x.get('title') or ''
            if '风险警示' in t:
                out.append((x.get('notice_date', '')[:10], t))
        if d[-1].get('notice_date', '')[:10] < '2016-01-01':
            break
    return code, out


def parse_spells(code, anns, name_now, former):
    """由公告标题还原 ST 区间"""
    ev = []
    for d, t in anns:
        if d < '2016-01-01':
            continue
        if ('可能' in t) or ('申请' in t) or ('预' in t and '实施' not in t):
            continue
        impl = ('实施' in t) or ('实行' in t)
        if ('撤销' in t) and ('风险警示' in t):
            # 撤销退市风险警示但继续/并实施其他风险警示 → 仍是 ST
            if ('继续' in t) or impl:
                continue
            ev.append((d, 'end', t[:40]))
        elif impl and ('风险警示' in t):
            ev.append((d, 'start', t[:40]))
    ev.sort()
    rows = []
    st = False
    start = None
    for d, kind, t in ev:
        if kind == 'start' and not st:
            st, start = True, d
        elif kind == 'end' and st:
            rows.append((code, start, d, t)); st = False
    if st:
        rows.append((code, start, '2026-12-25', '未摘帽'))
    # 2016 前已戴帽、2016 后才有摘帽公告
    if ev and ev[0][1] == 'end' and (not rows or rows[0][1] > ev[0][0]):
        rows.insert(0, (code, '2016-01-01', ev[0][0], '2016前已ST'))
    return rows


def main():
    meta = pd.read_csv(LAB / 'stock_meta.csv', dtype={'code': str})
    meta = meta[~meta.code.str.startswith('920')]
    sh_codes = sorted(meta[meta.code.str.startswith('6')].code.unique())

    sz = sz_spells()
    sz.to_csv(HERE / 'st_spells_sz.csv', index=False)
    print('SZ spells', len(sz), 'codes', sz.code.nunique(), flush=True)

    survey_path = HERE / 'sh_former_names.csv'
    if survey_path.exists():
        sv = pd.read_csv(survey_path, dtype={'code': str})
    else:
        print('fetch surveys', len(sh_codes), flush=True)
        sv = fetch_surveys(sh_codes, survey_path)
    sv['ever_st'] = sv['name'].map(is_st_name) | sv['former'].fillna('').map(lambda s: is_st_name(s))
    cand = sv[sv.ever_st].code.tolist()
    print('SH ever-ST candidates', len(cand), flush=True)

    rows = []
    t0 = time.time()
    with ThreadPoolExecutor(6) as ex:
        futs = {ex.submit(ann_titles, c): c for c in cand}
        for i, f in enumerate(as_completed(futs)):
            code, anns = f.result()
            row = sv[sv.code == code].iloc[0]
            rows += parse_spells(code, anns, row['name'], row['former'])
            if (i + 1) % 50 == 0:
                print(f'  ann {i+1}/{len(cand)} {time.time()-t0:.0f}s', flush=True)
    sh = pd.DataFrame(rows, columns=['code', 'start', 'end', 'note'])
    sh.to_csv(HERE / 'st_spells_sh.csv', index=False)
    print('SH spells', len(sh), 'codes', sh.code.nunique(), flush=True)
    print(sh.head(10).to_string(index=False), flush=True)


if __name__ == '__main__':
    main()
