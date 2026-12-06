"""把上一版 stk-data 的美股条目并回 --base 刚生成的 manifest。

update-stk 只抓 A 股 + 港股（美股走 update-us），compute_stk.py --base 的
syms 来自本地 raw，所以新 manifest 只有 A 股/港股。美股 bin 已经从上一版
stk-data 拷过来了，manifest 里的 files/bars 也得跟着并回来，否则前端按
manifest 渲染时美股整块是空的。

用法：python3 alpha/merge_manifest.py dist/stk/manifest.json /tmp/stk_man_prev.json
"""
import json
import os
import sys


def main() -> None:
    path = sys.argv[1]
    prev = sys.argv[2] if len(sys.argv) > 2 else ''
    new = json.load(open(path))
    if prev and os.path.exists(prev):
        old = json.load(open(prev))
        have = set(new.get('files', []))
        for sym in old.get('files', []):
            if sym.startswith('gb_') and sym not in have:
                new['files'].append(sym)
                new.setdefault('bars', {})[sym] = old.get('bars', {}).get(sym, 500)
        new['n'] = len(new['files'])
        if old.get('base', '') > new.get('base', ''):
            new['base'] = old['base']
    json.dump(new, open(path, 'w'), separators=(',', ':'))
    print(f'基线合并：{new["n"]} 只 / base {new["base"]}')


if __name__ == '__main__':
    main()
