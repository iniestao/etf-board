#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""沪市 ETF 份额历史往前回补 → data/shares/sh_hist.json 的日期轴向更早延伸。

为什么只有沪市能补
------------------
上交所「ETF 规模」报表（COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L）支持按
STAT_DATE 回查任意历史交易日（实测 2012 年都有）。深交所 1945 报表的 txtDate
只认最近一两天，更早一律返回最新一张表——深市份额只能从用户导出的 Excel
（2025-10-09 起）+ 上线后每日采集。

回补后两份文件的日期轴不再等长：沪市从 2015-01-05 起，深市从 2025-10-09 起。
gen_shares.mjs 按日期并集对齐，深市早段是 null（不插值），指数汇总早段只含沪市成员。
tools/sse_hist.py 的常规增量仍只认 sz_hist.json 的轴，不受这里的影响。

用法：
  python3 tools/sse_hist_backfill.py --from 2015-01-05            # 一直补到现有轴首日之前
  python3 tools/sse_hist_backfill.py --from 2015-01-05 --limit 40 # 先试一个月
  python3 tools/sse_hist_backfill.py --from 2015-01-05 --dry

幂等：已在轴里的日期跳过；重跑只抓缺的。
节假日/周末会抓到空表 → 记 None，不入轴（轴只在有数据的交易日上长）。
"""
import argparse
import datetime as dt
import json
import os
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sse_hist  # noqa: E402  复用 fetch_day

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SH = os.path.join(ROOT, 'data/shares/sh_hist.json')


def weekdays(a, b):
    d, e = dt.date.fromisoformat(a), dt.date.fromisoformat(b)
    out = []
    while d <= e:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d += dt.timedelta(days=1)
    return out


def write_sh(path, head, names, data):
    """每只一行（与 sse_hist.py / xlsx2shares.py 同格式，git delta 只存增量）。"""
    codes = list(data.keys())
    lines = [json.dumps(head, ensure_ascii=False, separators=(',', ':'))[:-1] + ',"n":{']
    for i, code in enumerate(codes):
        lines.append('"%s":%s%s' % (code, json.dumps(names.get(code, ''), ensure_ascii=False),
                                    ',' if i < len(codes) - 1 else ''))
    lines.append('},"c":{')
    for i, code in enumerate(codes):
        lines.append('"%s":%s%s' % (code, json.dumps(data[code], separators=(',', ':')),
                                    ',' if i < len(codes) - 1 else ''))
    lines.append('}}')
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines) + '\n')
    os.replace(tmp, path)


def fast_fetch(day):
    """一轮 3 次，间隔短一点：fetch_day(retries=1) 失败时内部会 sleep 1.5s。"""
    for k in range(3):
        m = sse_hist.fetch_day(day, retries=1)
        if m:
            return m
        time.sleep(0.5 + 0.5 * k)
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--from', dest='frm', default='2015-01-05', help='回补起点（含）')
    ap.add_argument('--to', default=None, help='回补终点（含），默认现有轴首日的前一天')
    ap.add_argument('--workers', type=int, default=6)
    ap.add_argument('--limit', type=int, default=0, help='只跑前 N 个工作日（试跑用）')
    ap.add_argument('--dry', action='store_true')
    a = ap.parse_args()

    old = json.load(open(SH, encoding='utf-8'))
    axis0 = old['d'][0]
    to = a.to or (dt.date.fromisoformat(axis0) - dt.timedelta(days=1)).isoformat()
    have = set(old['d'])
    todo = [d for d in weekdays(a.frm, to) if d not in have]
    if a.limit:
        todo = todo[:a.limit]
    if not todo:
        print('没有要补的交易日（区间 %s ~ %s，现有轴从 %s 起）' % (a.frm, to, axis0))
        return
    print('现有轴 %s ~ %s（%d 天）；本次补 %s ~ %s 共 %d 个工作日，%d 线程'
          % (axis0, old['d'][-1], len(old['d']), todo[0], todo[-1], len(todo), a.workers))

    got = {}
    lock = threading.Lock()
    t0 = time.time()
    done = [0]

    def work(chunk):
        for d in chunk:
            m = fast_fetch(d)
            with lock:
                done[0] += 1
                if m:
                    got[d] = m
                if done[0] % 50 == 0 or (m and len(got) % 200 == 0):
                    print('  [%4d/%4d] 成功 %d 天，当前 %s → %s 只  (%.0fs)'
                          % (done[0], len(todo), len(got), d, len(m) if m else '-', time.time() - t0),
                          flush=True)

    chunks = [todo[i::a.workers] for i in range(a.workers)]
    ths = [threading.Thread(target=work, args=(c,)) for c in chunks]
    [t.start() for t in ths]
    [t.join() for t in ths]

    ok = sorted(got)
    fail = [d for d in todo if d not in got]
    print('\n成功 %d 天、无数据 %d 天（周末之外的节假日或抓失败）  %.0fs'
          % (len(ok), len(fail), time.time() - t0))
    if fail:
        print('  无数据日期前 30 个：%s' % ' '.join(fail[:30]))
    if not ok:
        sys.exit('全部失败，检查网络')

    print('样例 %s：%d 只  510300=%s  510050=%s'
          % (ok[0], len(got[ok[0]]), got[ok[0]].get('510300'), got[ok[0]].get('510050')))
    if a.dry:
        print('--dry：不写文件')
        return

    # 合并：新轴 = 回补成功的交易日（升序） + 旧轴
    new_dates = sorted(ok) + old['d']
    old_idx = {d: i for i, d in enumerate(old['d'])}
    codes = set(old['c'])
    for m in got.values():
        codes |= set(m)
    names = old.get('n') or {}
    data = {}
    for c in sorted(codes):
        arr = []
        oldc = old['c'].get(c)
        for d in new_dates:
            if d in got:
                arr.append(got[d].get(c))
            elif oldc is not None:
                arr.append(oldc[old_idx[d]])
            else:
                arr.append(None)
        data[c] = arr

    head = {k: v for k, v in old.items() if k not in ('n', 'c', 'd')}
    head['d'] = new_dates
    head['imported'] = dt.datetime.now().astimezone().strftime('%Y-%m-%dT%H:%M:%S%z')
    head['backfill'] = (old.get('backfill') or {}).copy()
    bf = head['backfill']
    bf['from'] = ok[0]
    bf['to'] = ok[-1]
    bf['days'] = len(ok)

    write_sh(SH, head, names, data)
    print('已写 %s：%d 只 × %d 天（%s ~ %s），%.1f MB'
          % (SH, len(data), len(new_dates), new_dates[0], new_dates[-1],
             os.path.getsize(SH) / 1048576))


if __name__ == '__main__':
    main()
