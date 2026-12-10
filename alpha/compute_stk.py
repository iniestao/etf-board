"""
个股日线 → ETH1 bin（与 ETF 完全同格式、同指标口径）
=====================================================
输入是 pipeline/gen_stk_hist.mjs 抓下来的 dist/stk/raw/<sym>.json，
每行 [日期, 开, 高, 低, 收, 量(股), 额]。

为什么不在这里重写指标：ETF 的 bin 是 alpha/compute.py 算的，前端补「今天」
那根时又有一份 JS 实现（page.js 的 hPatchToday）。再加第三份 Node 版，迟早
会出现「个股图和 ETF 图同名指标不同值」——这种错没有任何报错，只是线不一样，
最难查。所以指标一律 import alpha/indicators.py，参数照抄 compute.py。

复权：源给的就是前复权（东财 fqt=1 / 腾讯 qfq），最新一根等于真实成交价，
历史按除权比例往前调。所以 adj_factor 不写，adj_ratio 自动全 1。

用法：
    python compute_stk.py --base              # 全量重写 dist/stk/*.bin + manifest
    python compute_stk.py --inc 20261128      # 只产当天增量（dist/stk/inc）
"""
from __future__ import annotations

import argparse
import json
import os
import re
import struct
import sys
from collections import Counter
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).parent))
import indicators as ind
from compute import HIST_FIELDS, HIST_ROWS, write_hist_bin

RAW = Path('dist/stk/raw')
OUT = Path('dist/stk')
INC = OUT / 'inc'
SHARDS = 16
STATE = OUT / 'state.json'

# 除权检测阈值：同一交易日、同一口径下重算出来的收盘价差超过这个比例，
# 只有一种解释——复权基座变了（分红送转），整段 500 根都得换掉
SHIFT_TOL = 0.003


def fnv1a(s: str) -> int:
    h = 2166136261
    for b in s.encode('utf-8'):
        h = ((h ^ b) * 16777619) & 0xFFFFFFFF
    return h


def shard_of(sym: str) -> int:
    return fnv1a(sym) % SHARDS


def read_shard(path: Path) -> dict[str, tuple[np.ndarray, np.ndarray]]:
    """读回一个增量分片（STK1 格式，与 gen_stk_hist 落盘的结构一致）。

    分片没有索引，是按标的顺序排列的：8 字节 symbol + 4 字节根数 +
    根数×int32 日期 + 根数×17×float32 指标。读的时候必须严格按这个布局
    走完整个文件，中途错一个字节后面全乱——所以末尾断言 offset == 文件长度。
    """
    b = path.read_bytes()
    if b[:4] != b'STK1':
        raise ValueError(f'{path} 不是 STK1')
    n = struct.unpack('<I', b[4:8])[0]
    nc = len(HIST_FIELDS)
    off = 8
    out = {}
    for _ in range(n):
        sym = b[off:off + 8].rstrip(b'\0').decode('ascii')
        off += 8
        m = struct.unpack('<I', b[off:off + 4])[0]
        off += 4
        ds = np.frombuffer(b, dtype='<i4', count=m, offset=off).astype(np.int32)
        off += 4 * m
        vs = np.frombuffer(b, dtype='<f4', count=m * nc, offset=off).astype(np.float32)
        off += 4 * m * nc
        out[sym] = (ds, vs.reshape(m, nc))
    if off != len(b):
        raise ValueError(f'{path} 长度对不上：{off} != {len(b)}')
    return out


def load(sym: str) -> pd.DataFrame | None:
    f = RAW / (sym + '.json')
    if not f.exists():
        return None
    j = json.loads(f.read_text())
    rows = j.get('r') or []
    if len(rows) < 5:
        return None
    a = np.asarray(rows, dtype='float64')
    idx = pd.to_datetime(a[:, 0].astype('int64').astype(str), format='%Y%m%d')
    return pd.DataFrame({
        'open': a[:, 1], 'high': a[:, 2], 'low': a[:, 3],
        'close': a[:, 4], 'volume': a[:, 5], 'amount': a[:, 6],
    }, index=idx)


def with_indicators(df: pd.DataFrame) -> pd.DataFrame:
    """与 compute.py:compute_indicators 同参数、同实现。"""
    o, h, l, c = df['open'], df['high'], df['low'], df['close']
    v = df['volume']
    out = df.copy()
    out['ma20'] = ind.sma(c, 20)
    out['ma60'] = ind.sma(c, 60)
    out['rsi14'] = ind.rsi(c, 14)
    dif, dea, _ = ind.macd(c)
    out['macd_dif'], out['macd_dea'] = dif, dea
    bu, _, bl, _, _ = ind.boll(c)
    out['boll_up'], out['boll_low'] = bu, bl
    out['atr14'] = ind.atr(h, l, c)
    out['hvol20'] = ind.hist_vol(c, 20)
    out['vol_ratio5'] = ind.vol_ratio(v, 5)
    return out


def bin_bytes(df: pd.DataFrame, sym: str) -> bytes:
    """复用 compute.write_hist_bin 落盘再读回：格式只有一份实现。"""
    tmp = OUT / '_tmp.bin'
    write_hist_bin(df, 1.0, sym, tmp)
    b = tmp.read_bytes()
    tmp.unlink()
    return b


def tail_rows(df: pd.DataFrame) -> list[list[float]]:
    """尾部 500 根的 17 列，行序与 HIST_FIELDS 一致：日期单独存。"""
    t = df.iloc[-HIST_ROWS:]
    cols = [f for f in HIST_FIELDS if f != 'adj_ratio']
    vals = t[cols].to_numpy(np.float32)
    # adj_ratio 固定 1，插回它在 HIST_FIELDS 里的位置
    j = HIST_FIELDS.index('adj_ratio')
    vals = np.insert(vals, j, np.float32(1.0), axis=1)
    dates = (t.index.year * 10000 + t.index.month * 100 + t.index.day).to_numpy(np.int32)
    return dates, vals


def read_state() -> dict:
    if STATE.exists():
        try:
            return json.loads(STATE.read_text())
        except Exception:
            pass
    return {'d': '', 's': {}}


def market_of(sym: str) -> str:
    if sym.startswith('gb_'):
        return 'us'
    if sym.startswith('hk'):
        return 'hk'
    if re.match(r'^(sh|sz|bj)\d{6}$', sym):
        return 'a'
    return 'idx'


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--base', action='store_true', help='全量重写 bin + manifest')
    ap.add_argument('--inc', default='', help='增量日期 YYYYMMDD')
    ap.add_argument('--market', default='',
                    help='只处理一个市场（a/hk/us）。给 update-us.yml 用：美股收盘后'
                         '单独跑一轮，raw 里只有美股，分片名按 max 而不是众数')
    args = ap.parse_args()

    syms = sorted(p.stem for p in RAW.glob('*.json'))
    if args.market:
        syms = [s for s in syms if market_of(s) == args.market]
    if not syms:
        print('没有原始数据，先跑 gen_stk_hist.mjs')
        return

    OUT.mkdir(parents=True, exist_ok=True)
    state = read_state()

    if args.inc:
        day = args.inc
        INC.mkdir(parents=True, exist_ok=True)
        buckets: dict[int, list[tuple[str, int, np.ndarray, np.ndarray]]] = {}
        new_state: dict[str, list] = {}
        prev_state = state.get('s', {})
        n_add = n_full = n_skip = 0
        # EU_REBUILD=1：欧股抓的是翻满 16 页的全量（约 90 根），但 state 里
        # 已经有这些日期，按 dates > pdate 判就一根都不写，基线重建时 bin 只剩
        # 最近几天。这个开关让欧股一律整段写入——欧股接口总共只给 ~93 根，
        # 一份分片装得下，也让 merge_us_bins 能重建出完整曲线。
        eu_rebuild = os.environ.get('EU_REBUILD') == '1'
        if eu_rebuild:
            try:
                EU_SET = set(json.loads(Path('pipeline/eu_syms.json').read_text())['syms'])
            except Exception:
                EU_SET = set()
        else:
            EU_SET = set()
        last_seen = 0
        tails: list[int] = []
        for sym in syms:
            df = load(sym)
            if df is None:
                continue
            df = with_indicators(df)
            dates, vals = tail_rows(df)
            last_seen = max(last_seen, int(dates[-1]))
            tails.append(int(dates[-1]))
            prev = state.get('s', {}).get(sym)
            pdate, pclose = (int(prev[0]), float(prev[1])) if prev else (0, 0.0)
            last_d = int(dates[-1])
            # 本轮最后一根比 state 还旧：这只票在源侧停更了，或者换源拿回了
            # 「同名不同股」——2026-12-02 补美股时，15 只跨境 ETF 成分（巴黎的
            # 法农 ACA、法兰克福的巴斯夫 BAS）走了新浪，拿回来的是同名美股
            # （Arcosa 149.15 顶掉法农 15.59），state 被从 11-27 拉回 10-22。
            # 这种一律不认，宁可在旧值上停着。
            if prev and last_d < pdate:
                n_skip += 1
                continue
            new_state[sym] = [last_d, round(float(vals[-1, HIST_FIELDS.index('close')]), 4)]
            if not prev:
                # 没有上一次的收盘就没有「补哪几根」的依据：整段塞进增量会让
                # 一份补丁变成 187MB。新上市的等周六重打基线时自然进来。
                n_skip += 1
                continue
            hit = np.where(dates == pdate)[0]
            shifted = bool(len(hit)) and pclose > 0 and abs(
                float(vals[hit[0], HIST_FIELDS.index('close')]) / pclose - 1) > SHIFT_TOL
            if shifted or (sym in EU_SET):
                # 基座变了（分红送转）：整段替换，否则补上去的一根会和历史接不上。
                # 欧股在 EU_REBUILD 轮同样整段写，理由见上面 eu_rebuild 那段。
                keep = np.ones(len(dates), dtype=bool)
                n_full += 1
            else:
                keep = dates > pdate
                n_add += 1
            if not keep.any():
                n_skip += 1
                continue
            k = shard_of(sym)
            buckets.setdefault(k, []).append((sym, int(keep.sum()), dates[keep], vals[keep]))

        # 分片名必须跟着数据走，不能跟着运行日走：GitHub 的 schedule 偶尔会
        # 延迟十几个小时（2026-11-30 那轮 17:20 的 cron 到次日 06:38 才跑），
        # 那时 --inc 传的是新的一天，但 K 线里最新还是上一交易日。分片名写成
        # 运行日，前端按 days 过滤时就会把已经补过的那根再取一遍。
        # 分片名取「多数标的的最后一根日期」，不是全市场最大值。A50 期指
        # （ft_cn）在新加坡 17:00 就切到下一交易日，2026-12-02 17:08 那轮抓到
        # 一根 12-03，把 6263 只 12-02 的数据整批命名成了 20261203，index.days
        # 里 20261202 直接消失。取众数，一只 24 小时品种带不偏六千只。
        if args.market == 'us':
            # 只抓美股时没有 ft_cn 那种会切到下一交易日的 24 小时品种，用 max
            # 比众数准：本轮只补到 3 只时，827 只旧数据会把众数拉回昨天，
            # 新行就写进昨天那个分片里（前端仍能读到，但分片名和内容日期
            # 对不上，排查时非常费劲）。
            realday = str(max(tails)) if tails else str(last_seen or day)
        else:
            realday = str(Counter(tails).most_common(1)[0][0]) if tails else str(last_seen or day)
        if realday != day:
            print(f'  数据最新 {realday}（运行日 {day}），分片按 {realday} 命名')

        for k, items in buckets.items():
            items.sort(key=lambda x: x[0])
            f = INC / (realday + '-' + str(k) + '.bin')
            # 发布是「按标的覆盖」：同一个交易日跑两轮时，本轮没抓到的标的
            # 必须原样保留。2026-12-02 补美股时踩过——分片里只有 830 只美股，
            # 直接整体覆盖就把上一轮的 5580 只 A 股、669 只港股全抹掉了。
            # 覆盖率 90% 的轮次同理，会安静地丢 10%。读回来逐只合并，
            # 新数据覆盖同名条目，谁先谁后都不会互相删除。
            rows = read_shard(f) if f.exists() else {}
            for sym, n, ds, vs in items:
                rows[sym] = (ds, vs)
            buf = bytearray(b'STK1')
            buf += len(rows).to_bytes(4, 'little')
            for sym in sorted(rows):
                ds, vs = rows[sym]
                m = len(ds)
                buf += sym.encode('ascii').ljust(8, b'\0')[:8]
                buf += int(m).to_bytes(4, 'little')
                buf += ds.astype('<i4').tobytes()
                buf += vs.astype('<f4').tobytes()
            f.write_bytes(bytes(buf))

        merged = {**prev_state, **new_state}
        idxf = INC / 'index.json'
        idx = {'days': [], 'base': '', 'shards': SHARDS}
        if idxf.exists():
            try:
                idx = json.loads(idxf.read_text())
            except Exception:
                pass
        if realday not in idx['days'] and any((INC / f'{realday}-{k}.bin').exists() for k in range(SHARDS)):
            idx['days'] = sorted(set(idx['days'] + [realday]))[-30:]
        idx['n'] = len(merged)
        idxf.write_text(json.dumps(idx, separators=(',', ':')))

        # 只覆盖本轮抓到的标的：抓取会有 1%~10% 的缺口，整份覆盖会把没抓到的
        # 从 state 里抹掉，下一轮它们就成了「没有上一次收盘」的新标的，一直被
        # 跳过、直到重打基线。2026-12-01 覆盖率 83.7% 那次差点就这么干。
        # d 是「全市场最新日」。只抓美股的批次在早上跑，拿到的日期是美股的
        # 前一交易日（A 股已经到 12-03、美股才 12-02），直接写 realday 会把
        # 全局水位拉回去。取两者最大。
        prev_d = str(state.get('d') or '')
        STATE.write_text(json.dumps({'d': max(prev_d, realday) if prev_d else realday, 's': merged},
                                    separators=(',', ':')))
        print(f'增量 {realday}: 新增 {n_add} 只 / 整段替换 {n_full} 只 / 无变化 {n_skip} 只 / '
              f'状态 {len(merged)} 只（本轮抓到 {len(new_state)}，沿用旧 {len(merged) - len(new_state)}）/ '
              f'{len(buckets)} 个分片 / {sum(p.stat().st_size for p in INC.glob(realday + "-*.bin")) // 1024} KB')
        return

    # ---- 全量 ----
    manifest = {'base': '', 'n': 0, 'rows': HIST_ROWS, 'cols': HIST_FIELDS,
                'files': [], 'bars': {}}
    for sym in syms:
        df = load(sym)
        if df is None:
            continue
        df = with_indicators(df)
        p = OUT / (sym + '.bin')
        p.write_bytes(bin_bytes(df, sym))
        n = min(len(df), HIST_ROWS)
        manifest['files'].append(sym)
        manifest['bars'][sym] = n
        last = df.index[-1]
        if not manifest['base'] or last.strftime('%Y%m%d') > manifest['base']:
            manifest['base'] = last.strftime('%Y%m%d')

    manifest['n'] = len(manifest['files'])
    (OUT / 'manifest.json').write_text(json.dumps(manifest, separators=(',', ':')))
    print(f'全量: {manifest["n"]} 只 / base {manifest["base"]} / '
          f'{sum((OUT / (s + ".bin")).stat().st_size for s in manifest["files"]) // 1024 // 1024} MB')


if __name__ == '__main__':
    main()
