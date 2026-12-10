"""基线重打时，把 data 分支的增量并进继承来的美股 bin。

update-stk 不再抓美股（见 update-stk.yml 顶部），--base 只写 A 股/港股，
gb_*.bin 从上一版 stk-data 原样继承，最后一根停在上一版基线的日期——
可能已经是 7~14 天前。而前端加载时 `from` 取的是 bin 的最后一根日期，
serveStkPatch 只回 `days > from` 的**最近 10 天**分片。bin 太旧，10 天
窗口外的增量就永远接不上，图上会缺几天。

这里把 dist/stk/inc/ 里该 sym 的增量行按日期合并进旧 bin，取最后 500 根
重写。增量里的整段替换（n=500）会自然覆盖旧历史，口径与 --base 一致。

用法：python3 alpha/merge_us_bins.py dist/stk dist/stk/inc
"""
import json
import struct
import sys
from pathlib import Path

import numpy as np

# 与 compute.py / compute_stk.py 的 HIST_FIELDS 保持一致
FIELDS = ['open', 'high', 'low', 'close', 'volume', 'amount', 'adj_ratio', 'ma20', 'ma60',
          'rsi14', 'macd_dif', 'macd_dea', 'boll_up', 'boll_low', 'atr14', 'hvol20', 'vol_ratio5']
ROWS = 500


def read_eth1(path: Path):
    b = path.read_bytes()
    if b[:4] != b'ETH1':
        raise ValueError(f'{path} 不是 ETH1')
    hlen = struct.unpack('<I', b[4:8])[0]
    hdr = json.loads(b[8:8 + hlen])
    n = int(hdr['n'])
    off = 8 + hlen
    dates = np.frombuffer(b, dtype='<i4', count=n, offset=off).astype(np.int32)
    off += 4 * n
    cols = {}
    for f in hdr['cols']:
        cols[f] = np.frombuffer(b, dtype='<f4', count=n, offset=off).astype(np.float32)
        off += 4 * n
    if off != len(b):
        raise ValueError(f'{path} 长度对不上：{off} != {len(b)}')
    return hdr, dates, cols


def write_eth1(path: Path, code: str, dates: np.ndarray, cols: dict, order: list) -> None:
    n = len(dates)
    header = json.dumps({'code': code, 'n': n, 'cols': order,
                         'start': int(dates[0]), 'end': int(dates[-1])},
                        separators=(',', ':')).encode()
    if len(header) % 4:
        header += b' ' * (4 - len(header) % 4)
    buf = bytearray(b'ETH1')
    buf += len(header).to_bytes(4, 'little')
    buf += header
    buf += dates.astype('<i4').tobytes()
    for f in order:
        buf += cols[f].astype('<f4').tobytes()
    path.write_bytes(buf)


def read_shard(path: Path):
    b = path.read_bytes()
    if b[:4] != b'STK1':
        raise ValueError(f'{path} 不是 STK1')
    n = struct.unpack('<I', b[4:8])[0]
    off = 8
    out = {}
    for _ in range(n):
        sym = b[off:off + 8].rstrip(b'\0').decode('ascii')
        off += 8
        m = struct.unpack('<I', b[off:off + 4])[0]
        off += 4
        ds = np.frombuffer(b, dtype='<i4', count=m, offset=off).astype(np.int32)
        off += 4 * m
        vs = np.frombuffer(b, dtype='<f4', count=m * len(FIELDS), offset=off).astype(np.float32)
        off += 4 * m * len(FIELDS)
        out[sym] = (ds, vs.reshape(m, len(FIELDS)))
    if off != len(b):
        raise ValueError(f'{path} 长度对不上：{off} != {len(b)}')
    return out


def main() -> None:
    bin_dir = Path(sys.argv[1])
    inc_dir = Path(sys.argv[2])
    # 欧股：旧 bin 可能是同名美股（gb_dte 曾是 DTE Energy 的 500 根），
    # 按日期合并会把两家不同公司的历史拼成一段。这 40 只一律用增量重建，
    # 旧历史直接丢弃——欧股接口本来就只给 82 根。
    try:
        EU = set(json.loads(Path('pipeline/eu_syms.json').read_text())['syms'])
    except Exception:
        EU = set()

    rows: dict[str, list] = {}
    nshard = 0
    for f in sorted(inc_dir.glob('*.bin')):
        try:
            part = read_shard(f)
        except ValueError as e:
            print(f'  跳过坏分片 {f.name}: {e}')
            continue
        nshard += 1
        for sym, v in part.items():
            if sym.startswith('gb_'):
                rows.setdefault(sym, []).append(v)

    syms = sorted(set(p.stem for p in bin_dir.glob('gb_*.bin')) | (EU & set(rows)))
    if not syms:
        print('没有美股 bin，跳过合并')
        return

    merged = 0
    rebuilt = 0
    for sym in syms:
        if sym not in rows:
            continue
        p = bin_dir / (sym + '.bin')
        if sym in EU:
            # 增量里不止一份：12-04 那份还留着同名美股的整段（gb_dte 的 500 根
            # DTE Energy，08-05 收 139.66），12-07 之后才是欧股（08-06 起 29.15）。
            # 直接按日期并集拼，就会把两家公司的历史接成一条 -79% 的断崖。
            # 按分片时间倒序往回接，接缝处收盘差 >5% 就停——欧股与同名美股差
            # 一个量级，这个判据不会误伤（gb_dte 379%、gb_or 1100%+）。
            chunks = sorted(rows[sym], key=lambda r: int(r[0][-1]), reverse=True)
            data: dict[int, dict[str, float]] = {}
            frontier = None       # 已拼部分的最早日期
            frontier_close = 0.0  # 该日的收盘
            for ds, vs in chunks:
                ds = [int(x) for x in ds]
                cl = [float(vs[i, FIELDS.index('close')]) for i in range(len(ds))]
                if frontier is None:
                    add = range(len(ds))
                else:
                    # 这份分片里最接近 frontier 的那天，用它做接缝校验。
                    # 整段都比已拼的新（重建轮只抓到几页时就是这样）就跳过。
                    j = len(ds) - 1
                    while j >= 0 and ds[j] >= frontier:
                        j -= 1
                    if j < 0:
                        continue
                    if frontier_close > 0 and abs(cl[j] / frontier_close - 1) > 0.05:
                        break
                    add = range(0, j + 1)
                for i in add:
                    data[ds[i]] = {f: float(vs[i, k]) for k, f in enumerate(FIELDS)}
                frontier = ds[0]
                frontier_close = cl[0]
            keep = sorted(data)[-ROWS:]
            if not keep:
                continue
            nd = np.array(keep, dtype=np.int32)
            nc = {f: np.array([data[d].get(f, np.nan) for d in keep], dtype=np.float32)
                  for f in FIELDS}
            write_eth1(p, sym, nd, nc, FIELDS)
            merged += 1
            rebuilt += 1
            continue
        hdr, dates, cols = read_eth1(p)
        data = {}
        for i, d in enumerate(dates):
            data[int(d)] = {f: cols.get(f, np.full(len(dates), np.nan, dtype=np.float32))[i]
                            for f in hdr['cols']}
        for ds, vs in rows[sym]:
            for i, d in enumerate(ds):
                data[int(d)] = {f: vs[i, j] for j, f in enumerate(FIELDS)}
        keep = sorted(data)[-ROWS:]
        nd = np.array(keep, dtype=np.int32)
        nc = {f: np.array([data[d].get(f, np.nan) for d in keep], dtype=np.float32)
              for f in hdr['cols']}
        write_eth1(p, sym, nd, nc, hdr['cols'])
        merged += 1

    print(f'美股 bin 合并：{merged}/{len(syms)} 只（其中欧股重建 {rebuilt} 只），读 {nshard} 个增量分片')


if __name__ == '__main__':
    main()
