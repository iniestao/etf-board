"""审计修正：wf_ex.parquet 的 42 个 direction=-1 因子没有翻向
------------------------------------------------------------------
发现：wf.py 直接用原始因子值算 top20% 多头超额，没乘 factors.FACTORS 的 direction。
graph.py 用 wf_ex 算节点指标，于是 42 个 NEG 方向因子的 in/out 指标与 out_cross 相反，
准入 watch 名单里的 SHADOW / RV_RATIO 实为「反着用」的假阳性。

修正：只重算这 42 列的 top20% 超额（方向乘 -1 后走同一管道），备份原文件为
wf_ex.raw.parquet。不改动 Alpha101（alpha_stats 已按 in 期 IC 符号定向）。
"""
from __future__ import annotations

import shutil
from pathlib import Path

import numpy as np
import pandas as pd

from panel import load_universe
from factors import FACTORS, compute_all
from evaluate import forward_return, smooth, group_rank, mask_valid
import graph as G
import time

HERE = Path('.')


def main():
    w = pd.read_parquet('wf_ex.parquet')
    raw_p = HERE / 'wf_ex.raw.parquet'
    if not raw_p.exists():
        shutil.copy('wf_ex.parquet', raw_p)
    neg = [k for k, v in FACTORS.items() if v['direction'] == -1 and k in w.columns]
    print('需要翻向的新因子', len(neg))
    P = load_universe()
    fwd = forward_return(P)
    fs = compute_all(P, verbose=False)
    t0 = time.time()
    for i, k in enumerate(neg, 1):
        f = -fs[k]
        fr = group_rank(mask_valid(smooth(f, 10), P), P.group, min_n=4)
        sel = fr >= 0.8
        ex = (fwd.where(sel).mean(axis=1) - fwd.where(fr.notna()).mean(axis=1)) / 5.0
        w[k] = ex.astype('float64')
        if i % 10 == 0:
            print(f'  {i}/{len(neg)}', round(time.time() - t0, 1), flush=True)
    w.to_parquet('wf_ex.parquet')

    # 校验：与 out_cross 的 net/t 对比（block_stats 口径）
    cross = pd.read_csv('out_cross.csv').set_index('factor')
    for k in ['SHADOW', 'RV_RATIO', 'PE', 'MOM20']:
        b_in = G.block_stats(w.loc[G.IS_WIN[0]:G.IS_WIN[1], k], cross.at[k, 'to_in'])
        b_out = G.block_stats(w.loc[G.OOS_WIN[0]:G.OOS_WIN[1], k], cross.at[k, 'to_out'])
        print(k, 'out t_net', b_out['t_net'], 'vs cross', cross.at[k, 't_out'],
              '| net', b_out['net_ann'], 'vs', cross.at[k, 'net_out'])


if __name__ == '__main__':
    main()
