#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""深交所 ETF 份额历史回补 → data/shares/sz_hist.json（与 sh_hist.json 同格式）。

数据源：深交所「基金规模」报表（CATALOGID=scsj_fund_jjgm，jjlb=ETF）
  https://fund.szse.cn/api/report/ShowReport?SHOWTYPE=xlsx&CATALOGID=scsj_fund_jjgm
    &TABKEY=tab1&jjlb=ETF&txtStart=YYYY-MM-DD&txtEnd=YYYY-MM-DD
  列：日期 / 基金代码 / 基金简称 / 基金规模(份)

  这跟 pipeline 里抓当日用的 ShowReport 1945（「ETF 列表」）不是同一张表：
  1945 没有日期条件，txtDate 传什么都只返回最新一张表；这张「基金规模」
  支持 txtStart/txtEnd，能按历史区间回查（最早 2016-12-26），
  所以深市份额也能回补、缺天也能修——2026-12-22 的教训。

用法：
  python3 tools/szse_hist_backfill.py --days 14            # 补最近 14 天里的空洞（每日 CI）
  python3 tools/szse_hist_backfill.py --start 2016-12-26   # 全量回补到最新
  python3 tools/szse_hist_backfill.py --start 2025-10-01 --end 2025-12-31
  python3 tools/szse_hist_backfill.py --check              # 只看覆盖，不抓
"""
import argparse
import datetime as dt
import io
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
import zipfile
import xml.etree.ElementTree as ET

URL = ('https://fund.szse.cn/api/report/ShowReport?SHOWTYPE=xlsx'
       '&CATALOGID=scsj_fund_jjgm&TABKEY=tab1&jjlb=ETF'
       '&txtStart={s}&txtEnd={e}')
HDRS = {
    'Referer': 'https://fund.szse.cn/',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
    'Accept': '*/*',
}
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SZ = os.path.join(ROOT, 'data/shares/sz_hist.json')

NS = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}


def parse_xlsx(raw):
    """把深交所的 xlsx 解析成 [(日期, 代码, 简称, 份额)]。
    这张表全是 inlineStr，不需要 sharedStrings；用 ElementTree 逐行读。"""
    z = zipfile.ZipFile(io.BytesIO(raw))
    xml = z.read('xl/worksheets/sheet1.xml')
    root = ET.fromstring(xml)
    sd = root.find('m:sheetData', NS)
    if sd is None:
        return []
    out = []
    for row in sd:
        cols = {}
        for c in row:
            ref = c.attrib.get('r', '')
            m = re.match(r'[A-Z]+', ref)
            if not m:
                continue
            t = c.attrib.get('t')
            if t == 'inlineStr':
                is_ = c.find('m:is', NS)
                val = ''.join(x.text or '' for x in is_.iter('{%s}t' % NS['m'])) if is_ is not None else ''
            else:
                v = c.find('m:v', NS)
                val = v.text if v is not None else ''
            cols[m.group(0)] = val
        a, b, cc, d = cols.get('A'), cols.get('B'), cols.get('C'), cols.get('D')
        if not a or not b:
            continue
        if a in ('日期', '没有找到符合条件的数据！'):
            continue
        if not re.match(r'^\d{4}-\d{2}-\d{2}$', a) or not re.match(r'^\d{6}$', str(b)):
            continue
        try:
            shares = int(round(float(str(d).replace(',', ''))))
        except (TypeError, ValueError):
            continue
        if shares <= 0:
            continue
        out.append((a, str(b), str(cc or ''), shares))
    return out


def fetch_range(start, end, retries=5):
    """返回 {date: {code: shares}}；失败抛异常。"""
    url = URL.format(s=start, e=end)
    last = None
    for k in range(retries):
        try:
            req = urllib.request.Request(url, headers=HDRS)
            raw = urllib.request.urlopen(req, timeout=120).read()
            if len(raw) < 1000 or raw[:2] != b'PK':
                raise RuntimeError('返回的不是 xlsx（%d 字节）' % len(raw))
            rows = parse_xlsx(raw)
            got = {}
            names = {}
            for day, code, name, v in rows:
                got.setdefault(day, {})[code] = v
                if name:
                    names[code] = name
            return got, names
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(2 + 2 * k)
    raise RuntimeError('%s~%s 抓取失败: %s' % (start, end, last))


def chunks(start, end):
    """按季度切块（深交所这张表一次查整年有时会返回空表，季度窗口稳定）。"""
    s = dt.date.fromisoformat(start)
    e = dt.date.fromisoformat(end)
    while s <= e:
        q_end_month = ((s.month - 1) // 3 + 1) * 3
        y, m = s.year, q_end_month
        qe = dt.date(y + (m == 12 and 1 or 0), 1 if m == 12 else m + 1, 1) - dt.timedelta(days=1)
        ce = min(qe, e)
        yield s.isoformat(), ce.isoformat()
        s = ce + dt.timedelta(days=1)


def merge(got, names, dry=False):
    sz = json.load(open(SZ, encoding='utf-8'))
    old_d = sz['d']
    old_c = sz['c']
    old_n = sz.get('n', {})
    old_idx = {d: i for i, d in enumerate(old_d)}

    alld = sorted(set(old_d) | set(got.keys()))
    print('  轴：%s ~ %s，%d 天（原 %d 天，新增 %d 天）'
          % (alld[0], alld[-1], len(alld), len(old_d), len(alld) - len(old_d)))

    codes = sorted(set(old_c.keys()) | set().union(*[set(v.keys()) for v in got.values()]) if got else set(old_c.keys()))
    new_c = {}
    for code in codes:
        arr = []
        for d in alld:
            v = None
            g = got.get(d)
            if g is not None:
                v = g.get(code)
            if v is None:
                i = old_idx.get(d)
                if i is not None and code in old_c:
                    v = old_c[code][i]
            arr.append(v)
        new_c[code] = arr

    new_n = dict(old_n)
    for code, nm in names.items():
        if code not in new_n or not new_n[code]:
            new_n[code] = nm

    # 覆盖统计
    filled = 0
    for i, d in enumerate(alld):
        n = sum(1 for c in new_c.values() if c[i] is not None)
        if i % 400 == 0 or i == len(alld) - 1:
            print('    %s 覆盖 %d 只' % (d, n))
        if d in got:
            filled += len(got[d])

    out = {
        'v': sz.get('v', 1),
        'market': 'SZ',
        'unit': sz.get('unit', 'share'),
        'src': '深交所基金规模报表 scsj_fund_jjgm + 深市ETF历史份额.xlsx',
        'imported': dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.000Z'),
        'd': alld,
        'n': new_n,
        'c': new_c,
    }
    if dry:
        print('  --dry：不写盘（新增/回填 %d 格）' % filled)
        return
    # 与 pipeline/gen_shares.mjs 的 writeSharesFile 同格式：每只一行
    lines = [json.dumps({k: out[k] for k in ('v', 'market', 'unit', 'src', 'imported')}, ensure_ascii=False, separators=(',', ':'))[:-1] + ',"d":' + json.dumps(alld, ensure_ascii=False, separators=(',', ':')) + ',"n":{']
    ks = list(new_c.keys())
    for i, c in enumerate(ks):
        lines.append('%s:%s%s' % (json.dumps(c), json.dumps(new_n.get(c, ''), ensure_ascii=False), ',' if i < len(ks) - 1 else ''))
    lines.append('},"c":{')
    for i, c in enumerate(ks):
        lines.append('%s:%s%s' % (json.dumps(c), json.dumps(new_c[c], separators=(',', ':')), ',' if i < len(ks) - 1 else ''))
    lines.append('}}')
    tmp = SZ + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines) + '\n')
    os.replace(tmp, SZ)
    print('  ✓ 已写 %s（%d 只 × %d 天）' % (SZ, len(ks), len(alld)))


def coverage_report(sz, scan=30):
    d, c = sz['d'], sz['c']
    cnt = []
    for i in range(len(d)):
        cnt.append(sum(1 for arr in c.values() if arr[i] is not None))
    print('覆盖（最近 %d 天）：' % scan)
    for i in range(max(0, len(d) - scan), len(d)):
        print('  %s %4d' % (d[i], cnt[i]))
    holes = []
    for i in range(len(d)):
        n = cnt[i]
        nb = [cnt[j] for j in range(max(0, i - 5), min(len(d), i + 6)) if j != i]
        if not nb:
            continue
        mx = max(nb)
        if mx >= 100 and n < mx * 0.9:
            holes.append((d[i], n, mx))
    if holes:
        print('疑似空洞 %d 天：%s' % (len(holes), ' '.join('%s(%d/%d)' % h for h in holes[:40])))
    else:
        print('无空洞')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--days', type=int, default=0, help='补最近 N 个日历日')
    ap.add_argument('--start', help='起始日 YYYY-MM-DD（全量回补）')
    ap.add_argument('--end', help='结束日（缺省今天）')
    ap.add_argument('--check', action='store_true', help='只打印覆盖，不抓')
    ap.add_argument('--dry', action='store_true')
    a = ap.parse_args()

    sz = json.load(open(SZ, encoding='utf-8'))
    if a.check:
        coverage_report(sz)
        return

    today = dt.date.today().isoformat()
    if a.start:
        start, end = a.start, (a.end or today)
    else:
        days = a.days or 7
        start, end = (dt.date.today() - dt.timedelta(days=days)).isoformat(), today
    print('窗口：%s ~ %s' % (start, end))

    got, names = {}, {}
    failed = []
    for s, e in chunks(start, end):
        for k in range(3):
            try:
                g, nm = fetch_range(s, e)
                for day, v in g.items():
                    got.setdefault(day, {}).update(v)
                names.update(nm)
                print('  %s~%s → %d 天 %d 只' % (s, e, len(g), len(nm)))
                break
            except Exception as ex:  # noqa: BLE001
                if k == 2:
                    failed.append((s, e, str(ex)))
                    print('  ✗ %s~%s %s' % (s, e, ex), file=sys.stderr)
                else:
                    time.sleep(3 * (k + 1))
        time.sleep(1.0)

    if not got:
        print('没有抓到任何数据', file=sys.stderr)
        sys.exit(1)
    merge(got, names, a.dry)
    if failed:
        print('有 %d 块失败：%s' % (len(failed), failed), file=sys.stderr)
        sys.exit(2)


if __name__ == '__main__':
    main()
