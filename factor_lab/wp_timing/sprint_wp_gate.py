"""第十八轮补充：把微盘择时（#4 华福）当成 +ILLIQ20 月频组合的风险开关（gate）
=========================================================================
背景：第十六轮 +ILLIQ20 月频 top10%（20 日持有）样本外净 11.70%/年（t 1.88），
      但 out 期 2024 弱，瓶颈是「弱年的风险开关」。
本脚本：直接从 stocks.db 重建 ILLIQ20（Amihud，20 日均值）月频 top10% 组合，
      不依赖已清理的 stk_fe_* 缓存；再把微盘择时状态当 gate：
        - 每 20 日周期起点看收盘的择时状态（pos ∈ {0,1}）；
        - gate=1 → 持有 top10% 多头；gate=0 → 空仓（现金收益 0）。
      评估两套口径：
        A. 多头绝对收益（含成本）：gate 后年化 vs 不加 gate
        B. 相对全池等权的超额（空仓期记 -bench）：gate 后超额 vs 不加 gate
输出：out_wp_gate.csv（汇总）、out_wp_gate_year.csv（分年）
"""
from __future__ import annotations

import sqlite3
import time
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).parent
LAB = HERE.parent
COST = 0.0015
ANN = 244.0
Hd = 20
TOPQ = 0.1


def load_panel():
    d = pd.read_csv(HERE / 'panel.csv', parse_dates=['date'])
    d['fb_ma5'] = d['flow_breadth'].shift(1).rolling(5).mean()
    d['fs_ma5'] = d['flow_strength'].shift(1).rolling(5).mean()
    mx5 = d['diffusion'].rolling(5).max()
    deter = (d['flow_breadth'] < d['fb_ma5']) | (d['flow_strength'] < d['fs_ma5'])
    d['top_A'] = (mx5 >= 0.85) & (d['diffusion'] <= mx5 - 0.05) & deter
    d['fb_imp'] = d['flow_breadth'] - d['fb_ma5']
    os_single = (d['dd60'] < -0.10) & (d['dev15'] < -0.03) & (d['rsi14'] < 45)
    os_mem = os_single.rolling(10).max().fillna(0).astype(bool)
    flow_ok = (d['flow_breadth'] > 0.30) & (d['fb_imp'] > 0.05) & (d['flow_strength'] > 0)
    confirm = d['close'] > d['close'].shift(1).rolling(5).max()
    d['bot_std'] = os_mem & flow_ok & confirm
    d['crisis'] = ((d['dd60'] < -0.35) & (d['ret'] > 0.05) & (d['flow_breadth'] > 0.40)
                   & (d['fb_imp'] > 0.05) & (d['flow_strength'] > 0))
    d['bot'] = d['bot_std'] | d['crisis']
    return d


def state_machine(d, bot=None, top=None, hold=10):
    close = d['close'].to_numpy(float)
    ma15 = d['ma15'].to_numpy(float)
    T = len(d)
    bu = tu = -1
    pos = np.zeros(T)
    b = bot.fillna(False).to_numpy() if bot is not None else None
    tf = top.fillna(False).to_numpy() if top is not None else None
    for t in range(T - 1):
        if b is not None and b[t]:
            bu = t + 1 + hold
        if tf is not None and tf[t]:
            tu = t + 1 + hold
        nxt = t + 1
        if nxt < bu:
            pos[nxt] = 1.0
        elif nxt < tu:
            pos[nxt] = 0.0
        else:
            pos[nxt] = 1.0 if (np.isfinite(ma15[t]) and close[t] > ma15[t]) else 0.0
    return pos


def load_stocks():
    """stocks.db → raw close / close_adj / amount 宽表（2017-01 起）。"""
    t0 = time.time()
    con = sqlite3.connect(LAB / 'stocks.db')
    d = pd.read_sql("select code,date,close,close_adj,volume from daily where date>='2017-01-01'", con)
    con.close()
    d['date'] = pd.to_datetime(d['date'])
    dates = pd.DatetimeIndex(sorted(d['date'].unique()))
    codes = pd.Index(sorted(d['code'].unique()))
    di = dates.get_indexer(d['date'])
    ci = codes.get_indexer(d['code'])
    T, N = len(dates), len(codes)

    def mat(col):
        m = np.full((T, N), np.nan, dtype=np.float32)
        m[di, ci] = d[col].to_numpy(dtype=np.float32)
        return m

    raw, ca, vol = mat('close'), mat('close_adj'), mat('volume')
    amount = raw * vol
    print(f'stocks {T}x{N} {dates[0].date()}~{dates[-1].date()} [{time.time()-t0:.0f}s]', flush=True)
    return dates, codes, raw, ca, amount


def build_illiq(ca, amount, half=20, min_cnt=15):
    """ILLIQ20 = 20 日均值(|ret| / amount) × 1e8（Amihud）。"""
    ret = np.full_like(ca, np.nan)
    ret[1:] = ca[1:] / ca[:-1] - 1
    with np.errstate(divide='ignore', invalid='ignore'):
        ill = np.abs(ret) / np.where(amount > 0, amount, np.nan)
    ill = np.where(np.isfinite(ill), ill, 0.0).astype(np.float64) * 1e8
    ok = (np.isfinite(ca) & (amount > 0)).astype(np.float64)
    cs = np.cumsum(ill, axis=0)
    cok = np.cumsum(ok, axis=0)
    s = np.zeros_like(ill)
    s[half:] = (cs[half:] - cs[:-half]) / np.maximum(cok[half:] - cok[:-half], 1)
    s[:half] = np.nan
    cnt = np.zeros_like(ill)
    cnt[half:] = cok[half:] - cok[:-half]
    s[cnt < min_cnt] = np.nan
    return s


def period_stats(score, dts, valid, fwd, Hd=Hd, topq=TOPQ):
    """复刻 eval_grid 的逐期 lr/ar/to。"""
    df = pd.DataFrame(score, index=range(len(dts)))
    fr = df.where(valid).rank(axis=1, pct=True).where(pd.DataFrame(valid).sum(axis=1) >= 4, np.nan).to_numpy()
    Tg, N = fr.shape
    prev = np.zeros(N, bool)
    lr = np.full(Tg, np.nan); ar = np.full(Tg, np.nan); to = np.full(Tg, np.nan)
    for i in range(Tg):
        r = fr[i]
        ok = np.isfinite(r)
        if not ok.any():
            prev = np.zeros(N, bool); continue
        new = ok & (r >= 1 - topq)
        if not new.any():
            new = ok & (r >= 1 - topq)
        lr[i] = np.nanmean(fwd[i][new])
        ar[i] = np.nanmean(fwd[i][ok])
        to[i] = (new != prev).sum() / new.sum()
        prev = new
    return lr, ar, to


def metrics(ex, Hd=Hd):
    e = ex[np.isfinite(ex)]
    ann = np.mean(e) * ANN / Hd * 100
    t = np.mean(e) / np.std(e, ddof=1) * np.sqrt(len(e)) if len(e) > 2 else np.nan
    return ann, t


def eval_gate(lr, ar, to, gate, label):
    g = np.asarray(gate, float)
    ok = np.isfinite(lr) & np.isfinite(g)
    lr, ar, to, g = lr[ok], ar[ok], to[ok], g[ok]
    prev_g = np.r_[1.0, g[:-1]]
    switch = np.abs(g - prev_g)
    cost = (to * g + switch) * 2 * COST
    base_cost = to * 2 * COST

    abs_base = lr - base_cost
    abs_gated = g * lr - cost
    rel_base = lr - ar - base_cost
    rel_gated = g * lr - ar - cost

    a_b, t_b = metrics(abs_base)
    a_g, t_g = metrics(abs_gated)
    r_b, tr_b = metrics(rel_base)
    r_g, tr_g = metrics(rel_gated)
    nav = np.cumprod(1 + abs_gated)
    mdd_g = (nav / np.maximum.accumulate(nav) - 1).min() * 100
    nav0 = np.cumprod(1 + abs_base)
    mdd_b = (nav0 / np.maximum.accumulate(nav0) - 1).min() * 100
    d = abs_gated - abs_base
    t_diff = np.mean(d) / np.std(d, ddof=1) * np.sqrt(len(d)) if len(d) > 2 else np.nan
    return dict(gate=label, n=int(len(g)), in_mkt=round(float(g.mean()) * 100, 1),
                abs_base=round(a_b, 2), abs_gate=round(a_g, 2), t_diff_abs=round(t_diff, 2),
                rel_base=round(r_b, 2), rel_gate=round(r_g, 2),
                t_rel_base=round(tr_b, 2), t_rel_gate=round(tr_g, 2),
                mdd_base=round(float(mdd_b), 1), mdd_gate=round(float(mdd_g), 1))


def main():
    panel = load_panel()
    pos = {
        'MA15': state_machine(panel),
        'MA15+底部': state_machine(panel, bot=panel['bot']),
        'MA15+底+顶': state_machine(panel, bot=panel['bot'], top=panel['top_A']),
    }

    dates, codes, raw, ca, amount = load_stocks()
    illiq = build_illiq(ca, amount)
    ret = np.full_like(ca, np.nan)
    ret[1:] = ca[1:] / ca[:-1] - 1
    thr = np.where(codes.str[:2].isin(['30', '68']), 0.195, 0.095).astype(np.float32)
    tradable = (np.isfinite(ca) & (raw >= 2) & (amount >= 1e7) & (np.abs(ret) < thr[None, :]))
    valid = tradable & (amount > 5e6)

    start_i = int(dates.searchsorted(pd.Timestamp('2019-01-01')))
    widx = np.arange(start_i, len(dates), 5)
    dts = dates[widx]
    valid_w = valid[widx]
    illiq_w = illiq[widx]
    score = np.full(illiq_w.shape, np.nan, dtype=np.float32)
    for i in range(len(widx)):
        v = valid_w[i] & np.isfinite(illiq_w[i])
        if v.sum() > 10:
            x = np.full(illiq_w.shape[1], np.nan)
            x[v] = pd.Series(illiq_w[i][v]).rank(pct=True).to_numpy()
            score[i] = x
    fwd = np.full_like(ca, np.nan)
    fwd[:-21] = ca[21:] / ca[1:-20] - 1

    grid = np.arange(0, len(widx), 4)
    out_m = np.asarray(dts[grid] >= np.datetime64('2024-01-01'))
    dg = dts[grid][out_m]
    vg = valid_w[grid][out_m]
    fg = fwd[widx[grid][out_m]]
    sg = score[grid][out_m]
    lr, ar, to = period_stats(sg, dg, vg, fg, Hd, topq=TOPQ)
    print(f'\n+ILLIQ20 月频 top10%：{len(dg)} 期 {pd.Timestamp(dg[0]).date()} ~ {pd.Timestamp(dg[-1]).date()}', flush=True)

    dd = pd.to_datetime(panel['date'])
    pidx = dd.searchsorted(pd.to_datetime(dg), side='right') - 1
    rows = [eval_gate(lr, ar, to, np.ones(len(lr)), '无 gate（基准）')]
    for k, p in pos.items():
        rows.append(eval_gate(lr, ar, to, p[pidx], k))
    df = pd.DataFrame(rows)
    df.to_csv(LAB / 'out_wp_gate.csv', index=False)
    print(df.to_string(index=False), flush=True)

    ys = pd.DatetimeIndex(dg).year
    yr = []
    for y in sorted(set(ys)):
        m = ys == y
        rec = {'year': int(y), 'n': int(m.sum())}
        for k, g in [('无gate', np.ones(len(lr))), ('MA15', pos['MA15'][pidx]),
                     ('MA15+底部', pos['MA15+底部'][pidx])]:
            gg = np.asarray(g, float)[m]
            prev_g = np.r_[1.0, gg[:-1]]
            cost = (to[m] * gg + np.abs(gg - prev_g)) * 2 * COST
            n = m.sum()
            rec[f'abs_{k}'] = round(float(np.nansum(gg * lr[m] - cost) / n * ANN / Hd * 100), 1)
            rec[f'rel_{k}'] = round(float(np.nansum(gg * lr[m] - ar[m] - cost) / n * ANN / Hd * 100), 1)
        yr.append(rec)
    df_y = pd.DataFrame(yr)
    df_y.to_csv(LAB / 'out_wp_gate_year.csv', index=False)
    print('\n分年（绝对收益 / 相对全池等权超额，%）')
    print(df_y.to_string(index=False), flush=True)

    to_ann = np.nanmean(to) * ANN / Hd
    print(f'\n复现校验：毛 {metrics(lr - ar)[0]:.2f}%/年，t {metrics(lr - ar)[1]:.2f}，'
          f'换手 {to_ann:.1f}×/年，净 {metrics(lr - ar - to*2*COST)[0]:.2f}%/年', flush=True)

    # ---- 日频 overlay：月频选股 + 日频择时开关（更接近研报的用法） --------
    daily_overlay(dates, ca, score, valid_w, widx, grid[out_m], panel, pos, 'out_2024-2026')
    in_m = np.asarray((dts[grid] >= np.datetime64('2020-01-01'))
                      & (dts[grid] < np.datetime64('2024-01-01')))
    daily_overlay(dates, ca, score, valid_w, widx, grid[in_m], panel, pos, 'in_2020-2023')
    all_m = np.asarray(dts[grid] >= np.datetime64('2020-01-01'))
    daily_overlay(dates, ca, score, valid_w, widx, grid[all_m], panel, pos, 'all_2020-2026')


def daily_overlay(dates, ca, score, valid_w, widx, wgrid, panel, pos, tag):
    """月频 top10% 名单持有 20 日，期间每日按择时 pos 开关（成本 15bp/次）。"""
    R = np.full_like(ca, np.nan)
    R[1:] = ca[1:] / ca[:-1] - 1
    T = len(dates)
    P = np.full(T, np.nan)
    for gi in wgrid:
        r = pd.Series(score[gi]).where(valid_w[gi]).rank(pct=True).to_numpy()
        sel = np.isfinite(r) & (r >= 1 - TOPQ)
        if not sel.any():
            continue
        w = widx[gi]
        for k in range(1, Hd + 1):
            if w + k < T:
                v = R[w + k][sel]
                v = v[np.isfinite(v)]
                if len(v):
                    P[w + k] = v.mean()
    lo = widx[wgrid[0]] + 1
    hi = min(widx[wgrid[-1]] + Hd, T - 1)
    P = P[lo:hi + 1]
    P = np.where(np.isfinite(P), P, 0.0)
    dts = dates[lo:hi + 1]
    dd = pd.to_datetime(panel['date'])
    pidx = dd.searchsorted(pd.to_datetime(dts), side='right') - 1
    rows = []
    for nm, p in [('无 gate（基准）', np.ones(len(dts)))] + [(k, v[pidx]) for k, v in pos.items()]:
        p = np.asarray(p, float)
        turn = np.abs(np.diff(p, prepend=1.0))
        strat = p * P - COST * turn
        nav = np.cumprod(1 + strat)
        ann = nav[-1] ** (ANN / len(strat)) - 1
        vol = np.std(strat, ddof=1) * np.sqrt(ANN)
        mdd = (nav / np.maximum.accumulate(nav) - 1).min()
        rows.append(dict(gate=nm, ann=round(ann * 100, 2), vol=round(vol * 100, 1),
                         sharpe=round(ann / vol, 2), mdd=round(mdd * 100, 1),
                         in_mkt=round(float(p.mean()) * 100, 1),
                         switches=int(turn.sum())))
    dfd = pd.DataFrame(rows)
    dfd.to_csv(LAB / f'out_wp_gate_daily_{tag}.csv', index=False)
    print(f'\n=== 日频 overlay {tag}（月频选股 + 日频择时开关，复利年化） ===')
    print(dfd.to_string(index=False), flush=True)

    # 日频 overlay 分年（复利）
    yrs = pd.DatetimeIndex(dts).year
    yrows = []
    for y in sorted(set(yrs)):
        m = yrs == y
        rec = {'year': int(y), 'n': int(m.sum())}
        for nm, p in [('无gate', np.ones(len(dts)))] + [(k, v[pidx]) for k, v in pos.items()]:
            pp = np.asarray(p, float)[m]
            turn = np.abs(np.diff(pp, prepend=1.0))
            strat = pp * P[m] - COST * turn
            rec[nm] = round(float((np.cumprod(1 + strat)[-1] - 1) * 100), 1)
        yrows.append(rec)
    dfy = pd.DataFrame(yrows)
    dfy.to_csv(LAB / f'out_wp_gate_daily_year_{tag}.csv', index=False)
    print(f'\n日频 overlay 分年收益 {tag}（复利，%）')
    print(dfy.to_string(index=False), flush=True)


if __name__ == '__main__':
    main()
