#!/usr/bin/env python3
"""把本地算出来的 etfopt 历史逐格合并进线上版本。

规则只有一条：**线上有值的一律保留，只有线上是 null 且本地有值才写入。**
所以谁先发布、谁后发布都不会互相覆盖。

为什么需要这个：repair-etfopt 串行补 9 只时，每只都基于「自己启动那一刻读到的
线上版本」整体覆盖。哪怕加了 no-cache 的 query，两次 clone 之间也可能有别的 run
推了新值——510500 和 588080 的 11-30 就是这么反复丢的。

用法：
    python3 tools/merge_etfopt.py <线上.json> <本地.json> <输出.json>
"""
import json
import sys

KEYS = ('nb', 'na', 'nd', 'nm')


def main():
    live_p, mine_p, out_p = sys.argv[1], sys.argv[2], sys.argv[3]
    live = json.load(open(live_p))
    mine = json.load(open(mine_p))

    ld = list(live.get('d') or [])
    md = list(mine.get('d') or [])
    for d in md:
        if d not in ld:
            ld.append(d)
    ld.sort()
    idx = {d: i for i, d in enumerate(ld)}

    added = 0
    live_s = live.setdefault('s', {})
    for code, mv in (mine.get('s') or {}).items():
        lv = live_s.get(code)
        if not lv:
            live_s[code] = mv
            continue
        for k in KEYS:
            src = mv.get(k) or []
            dst = lv.get(k)
            if not isinstance(dst, list):
                dst = [None] * len(ld)
                lv[k] = dst
            if len(dst) < len(ld):
                dst.extend([None] * (len(ld) - len(dst)))
            for i, d in enumerate(md):
                if i >= len(src) or src[i] is None:
                    continue
                j = idx[d]
                if dst[j] is None:
                    dst[j] = src[i]
                    added += 1

    live['d'] = ld
    live['gen'] = mine.get('gen') or live.get('gen')
    json.dump(live, open(out_p, 'w'), ensure_ascii=False)
    print(f"合并：线上 {len(ld)} 天，补进 {added} 格")


if __name__ == '__main__':
    main()
