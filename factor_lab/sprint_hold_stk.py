"""第十六轮：持有期 × 换手约束 —— 组合层优化（把 IC 变成净收益）
==========================================================================
第十五轮个股版把灵均 Kaggle 复盘搬上 4348 只 A 股，结论：
  信号是真的（ET 仅用 74 个 rk：IC 0.095 / t_IC 5.94）
  但组合端毛超额只有 9.4%/年（t 1.38），换手 20~40×/年把成本拖成 6~12%/年，
  最好的 rk_et 净 +3.5%、平滑后 +4.2%，而单因子 −AMT20 净 +7.7%（换手 11.8×）。
第四轮月频（20 日持有）的 −AMT20 组合年化曾到 17.7%（全样本、10% 持有、绝对收益）。

这一轮只动组合层，不动模型：
  A. 持有期扫描：调仓间隔 k 周（k=1/2/4/8 → 5/10/20/40 交易日），
     收益标签同步换成 H=k×5 日收益。
  B. 换手约束（buffer zone）：进入 top20%，跌出 top(1-q_exit) 才卖（0.3/0.4），
     周频与月频各测一遍。
  C. 联合最优：持有期 × buffer，看净收益/盈亏平衡成本能不能上一个台阶。
  另附：年度拆分 + 成本敏感度（be）。

口径同第十五轮：top20% 等权多头、相对全池等权、单边 15bp、
     t 为每期超额收益（除以 H 后）的 t，年化 = 均值×244。
数据：stocks.db（close_adj）+ stk_fe_meta.npz / stk_fe_X.bin（周频 rank 列）
      + stk_fe_preds.npz（out 段周频模型预测）
"""
from __future__ import annotations

import sqlite3
import time
import warnings

import numpy as np
import pandas as pd

from evaluate import ic_series, ic_stats
import sprint_fe_stk_models as M

COST = 0.0015
ANN = 244.0
TOPQ = 0.2
DB = 'stocks.db'


def load_close_adj():
    t0 = time.time()
    con = sqlite3.connect(DB)
    d = pd.read_sql("select code,date,close_adj from daily where date>='2017-01-01'", con)
    con.close()
    d['date'] = pd.to_datetime(d['date'])
    dates = pd.DatetimeIndex(sorted(d['date'].unique()))
    codes = pd.Index(sorted(d['code'].unique()))
    di = dates.get_indexer(d['date'])
    ci = codes.get_indexer(d['code'])
    m = np.full((len(dates), len(codes)), np.nan, dtype=np.float32)
    m[di, ci] = d['close_adj'].to_numpy(dtype=np.float32)
    del d
    df = pd.DataFrame(m, index=dates, columns=codes)
    print(f'close_adj {df.shape} {dates[0].date()}~{dates[-1].date()} {time.time()-t0:.0f}s',
          flush=True)
    return df


def eval_grid(score, dates, valid, fwd, H, cols, name='', topq=TOPQ,
              q_exit=None, cost=COST) -> dict:
    """网格口径评估：score (Tg,N) / valid (Tg,N) / fwd (Tg,N)=H日收益。
    q_exit=None → 每期重选 top20%；否则 buffer：持有者跌出 top(1-q_exit) 才卖。"""
    df = pd.DataFrame(score, index=dates, columns=cols).where(valid)
    fr = df.rank(axis=1, pct=True)
    fr = fr.where(df.notna().sum(axis=1) >= 4, np.nan)
    frv = fr.to_numpy()
    Tg, N = frv.shape
    prev = np.zeros(N, dtype=bool)
    lr = np.full(Tg, np.nan)
    ar = np.full(Tg, np.nan)
    to = np.full(Tg, np.nan)
    for i in range(Tg):
        r = frv[i]
        ok = np.isfinite(r)
        if not ok.any():
            prev = np.zeros(N, dtype=bool)
            continue
        if q_exit is None:
            new = ok & (r >= 1 - topq)
        else:
            new = ok & ((r >= 1 - topq) | (prev & (r >= 1 - q_exit)))
        if not new.any():
            new = ok & (r >= 1 - topq)
        fw = fwd[i]
        lr[i] = np.nanmean(fw[new]) if new.any() else np.nan
        ar[i] = np.nanmean(fw[ok])
        to[i] = ((new != prev).sum() / new.sum()) if new.any() else np.nan
        prev = new
    ex = (lr - ar) / H
    fin = np.isfinite(ex)
    n = int(fin.sum())
    ann = float(np.nanmean(ex) * ANN)
    t = float(np.nanmean(ex) / np.nanstd(ex) * np.sqrt(n)) if n > 1 else np.nan
    to_ann = float(np.nanmean(to) * ANN / H)
    net = ann - to_ann * 2 * cost
    be = ann / (2 * to_ann) * 1e4 if to_ann > 0 else np.nan
    fwdf = pd.DataFrame(fwd, index=dates, columns=cols)
    ic = ic_series(fr, fwdf).dropna()
    st = ic_stats(ic) if len(ic) > 2 else {'ic': np.nan, 't': np.nan}
    return dict(name=name, n=n, ann=round(ann, 4), t=round(t, 2),
                to=round(to_ann, 1), net=round(net, 4),
                be=round(float(be), 1) if np.isfinite(be) else np.nan,
                ic=round(float(st['ic']), 4), t_ic=round(float(st['t']), 2))


def yearly(score, dates, valid, fwd, H, cols, topq=TOPQ, q_exit=None):
    """年度毛超额（与 eval_grid 同口径）"""
    df = pd.DataFrame(score, index=dates, columns=cols).where(valid)
    fr = df.rank(axis=1, pct=True).where(df.notna().sum(axis=1) >= 4, np.nan).to_numpy()
    prev = np.zeros(len(cols), dtype=bool)
    ex = np.full(len(dates), np.nan)
    for i in range(len(dates)):
        r = fr[i]; ok = np.isfinite(r)
        if not ok.any():
            prev = np.zeros(len(cols), dtype=bool); continue
        if q_exit is None:
            new = ok & (r >= 1 - topq)
        else:
            new = ok & ((r >= 1 - topq) | (prev & (r >= 1 - q_exit)))
        if not new.any():
            new = ok & (r >= 1 - topq)
        ex[i] = (np.nanmean(fwd[i][new]) - np.nanmean(fwd[i][ok])) / H
        prev = new
    s = pd.Series(ex, index=pd.DatetimeIndex(dates))
    g = s.groupby(s.index.year)
    out = pd.DataFrame({'ann': g.mean() * ANN, 't': g.mean() / g.std() * np.sqrt(g.count())})
    return out


def main():
    t0 = time.time()
    M.drop_cache(M.X_PATH)
    meta = M.load_meta()
    dates_w, valid_w, cols = meta['dates'], meta['valid'], meta['cols']
    Tw, N = valid_w.shape
    feats = meta['feats']

    # ---------- 日线 close_adj → 各持有期收益 ----------
    ca = load_close_adj()
    assert list(ca.columns) == list(cols), 'stocks.db 列顺序与 meta 不一致'
    wpos = ca.index.get_indexer(dates_w)
    assert (wpos >= 0).all()
    fwd = {}
    for H in (5, 10, 20, 40):
        f = ca.shift(-(H + 1)) / ca.shift(-1) - 1
        fwd[H] = f.to_numpy(dtype=np.float32)
        del f
    dmax = np.nanmax(np.abs(fwd[5][wpos] - meta['fwd']))
    print(f'fwd5 对齐检查 maxdiff={dmax:.2e} [{time.time()-t0:.0f}s]', flush=True)

    # ---------- 信号（周频 (Tw,N)，NaN 保留） ----------
    def rk(nm):
        j = int(np.where(feats == nm)[0][0])
        return (meta['X'].read(j, 0, Tw).astype(np.float32) - 0.5)

    sig = {
        '-AMT20': -rk('AMT20__rk'),
        '+ILLIQ20': rk('ILLIQ20__rk'),
        '-IVOL60': -rk('IVOL60__rk'),
        '-MAX20': -rk('MAX20__rk'),
    }
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', RuntimeWarning)
        sig['comp4'] = np.nanmean(np.stack([sig['-AMT20'], sig['+ILLIQ20'],
                                            sig['-MAX20'], sig['-IVOL60']]), axis=0).astype(np.float32)
    zf = np.load('stk_fe_preds.npz')
    et_w = np.full((Tw, N), np.nan, dtype=np.float32)
    te_w = np.asarray(dates_w >= np.datetime64('2024-01-01'))
    et_w[te_w] = zf['te_et']
    sig['et'] = et_w
    del zf
    print('signals ready', list(sig), f'[{time.time()-t0:.0f}s]', flush=True)

    segs = {
        'in': (np.asarray(dates_w >= np.datetime64('2020-01-01')) &
               np.asarray(dates_w <= np.datetime64('2023-12-31'))),
        'out': np.asarray(dates_w >= np.datetime64('2024-01-01')),
    }

    # ---------- A. 持有期扫描 ----------
    rowsA = []
    ks = [1, 2, 4, 8]
    for sname in ['-AMT20', '+ILLIQ20', '-IVOL60', '-MAX20', 'comp4']:
        for k in ks:
            H = 5 * k
            grid = np.arange(0, Tw, k)
            dg = dates_w[grid]
            vg = valid_w[grid]
            fg = fwd[H][wpos[grid]]
            sg = sig[sname][grid]
            for segname, mseg in segs.items():
                mm = mseg[grid]
                if mm.sum() < 3:
                    continue
                rec = eval_grid(sg[mm], dg[mm], vg[mm], fg[mm], H, cols,
                                name=f'{sname}|k{k}')
                rec.update(signal=sname, k=k, H=H, seg=segname)
                rowsA.append(rec)
        print(' A', sname, 'done', f'[{time.time()-t0:.0f}s]', flush=True)
    dfA = pd.DataFrame(rowsA)[['signal', 'k', 'H', 'seg', 'n', 'ann', 't', 'to', 'net', 'be', 'ic', 't_ic']]
    dfA.to_csv('out_sprint_hold_scan.csv', index=False)
    print(dfA[dfA.seg == 'out'].sort_values(['signal', 'k']).to_string(index=False)[:2000], flush=True)

    # ---------- B. buffer zone 扫描 ----------
    rowsB = []
    for sname in ['-AMT20', 'comp4', 'et']:
        for k in [1, 4]:
            H = 5 * k
            grid = np.arange(0, Tw, k)
            dg = dates_w[grid]
            vg = valid_w[grid]
            fg = fwd[H][wpos[grid]]
            sg = sig[sname][grid]
            mm = segs['out'][grid]
            for qx in [None, 0.3, 0.4, 0.5]:
                rec = eval_grid(sg[mm], dg[mm], vg[mm], fg[mm], H, cols,
                                name=f'{sname}|k{k}|q{qx}', q_exit=qx)
                rec.update(signal=sname, k=k, H=H, q_exit=('none' if qx is None else qx))
                rowsB.append(rec)
    dfB = pd.DataFrame(rowsB)[['signal', 'k', 'H', 'q_exit', 'n', 'ann', 't', 'to', 'net', 'be', 'ic', 't_ic']]
    dfB.to_csv('out_sprint_hold_buffer.csv', index=False)
    print(dfB.to_string(index=False), flush=True)

    # ---------- C. 年度拆分：几个候选 ----------
    cands = [
        ('-AMT20 k1', '-AMT20', 1, None),
        ('-AMT20 k4', '-AMT20', 4, None),
        ('-AMT20 k4 buf40', '-AMT20', 4, 0.4),
        ('comp4 k1', 'comp4', 1, None),
        ('comp4 k4', 'comp4', 4, None),
        ('comp4 k4 buf40', 'comp4', 4, 0.4),
        ('et k1', 'et', 1, None),
        ('et k1 buf40', 'et', 1, 0.4),
    ]
    yrc = {}
    for label, sname, k, qx in cands:
        H = 5 * k
        grid = np.arange(0, Tw, k)
        dg = dates_w[grid]
        mm = segs['out'][grid]
        y = yearly(sig[sname][grid][mm], dg[mm], valid_w[grid][mm], fwd[H][wpos[grid]][mm],
                   H, cols, q_exit=qx)
        yrc[label] = y['ann'].round(4)
        print(f'  yearly {label:18s}', y['ann'].round(3).to_dict(),
              't', y['t'].round(2).to_dict(), flush=True)
    pd.DataFrame(yrc).to_csv('out_sprint_hold_yearly.csv')
    print('done', f'[{time.time()-t0:.0f}s]', flush=True)


if __name__ == '__main__':
    main()
