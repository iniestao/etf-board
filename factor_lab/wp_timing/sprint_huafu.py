#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""华福证券《有效识别顶部风险&底部机遇的增强策略：微盘股择时》(2026-08-11) 复现

复现口径（按研报数据反推校准后的真实口径，详见报告）：
  标的：万得微盘股日频等权指数 8841431.WI（正文回测标的）
  - MA15 趋势锚：收盘 > MA15 次日持有，否则空仓；单边 0.1%
  - dd60 = 收盘 / 近60日最高收盘 - 1
  - 均线偏离：研报表格数值与 MA20 偏离完全一致（正文误写为 MA15）
  - RSI7：Wilder 平滑（alpha=1/7），与研报 2026-07 表格逐日一致
  - 扩散指数：研报表格数值 = 成分中「20日收益 > 0」的占比（正文误写为站上 MA15）
  - 资金流广度 / 主力净流入率：新浪个股 netamount 代理（东财/Wind 十年数据不可得）
  - 大小盘：沪深300 19日收益 − 中证2000 19日收益（即20个收盘点），取 MA5
  - 价格确认：收盘 > 前 N 日盘中最高价（N=5 大盘占优 / N=3 小盘占优）
  - 普通底部：10日超跌记忆 + 资金（2日均值）+ 价格确认；触发后持有20日
  - 危机底部：5日跌幅/ATR/深度超跌/RSI + 单日资金 + 当日涨幅≥5%；触发后持有20日
  - 顶部：20日扩散最高≥0.85 + 5日回落≥0.05 + 资金5日均值走弱；空仓10日
  - 优先级：底部 > 顶部 > MA15

数据文件：
  wp_index.csv / wind_8841431_1y.csv / wind_868008_1y.csv / panel_v2_full.csv
  wp_kline_v2.csv / members_v2.npz / sina_flow.npz / idx_style/close_all.csv
  stocks.db（计算 20 日收益扩散）
输出：huafu_factors.csv、huafu_signals.csv
"""
from __future__ import annotations

import sqlite3
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).parent
LAB = HERE.parent


def rsi_wilder(close: pd.Series, n: int = 7) -> pd.Series:
    d = close.diff()
    up = d.clip(lower=0).ewm(alpha=1 / n, adjust=False).mean()
    dn = (-d.clip(upper=0)).ewm(alpha=1 / n, adjust=False).mean()
    return 100 - 100 / (1 + up / dn.replace(0, np.nan))


def diffusion20_from_db() -> pd.Series:
    """成分中 20 日收益 > 0 的占比（研报表格真实口径）"""
    m = np.load(HERE / 'members_v2.npz', allow_pickle=False)
    dates = pd.to_datetime(m['dates'].astype(str))
    mem = m['member']
    codes = m['codes'].astype(str)
    con = sqlite3.connect(LAB / 'stocks.db')
    d = pd.read_sql("select code,date,close_adj from daily where date>='2015-06-01'", con)
    con.close()
    d['date'] = pd.to_datetime(d['date'])
    di = dates.get_indexer(d['date'])
    ci = pd.Index(codes).get_indexer(d['code'])
    ok = (di >= 0) & (ci >= 0)
    M = np.full((len(dates), len(codes)), np.nan, np.float32)
    M[di[ok], ci[ok]] = d.close_adj.to_numpy()[ok]
    ret20 = M / np.roll(M, 20, axis=0) - 1
    ret20[:20] = np.nan
    valid = np.isfinite(ret20) & mem
    share = ((ret20 > 0) & valid).sum(1) / np.maximum(valid.sum(1), 1)
    return pd.Series(share, index=dates, name='diffusion')


def build_factors() -> pd.DataFrame:
    idx = pd.read_csv(HERE / 'wp_index.csv', parse_dates=['date']).set_index('date')
    w = pd.read_csv(HERE / 'wind_8841431_1y.csv', parse_dates=['date']).set_index('date')
    idx = pd.concat([idx[~idx.index.isin(w.index)], w[['close']]]).sort_index()
    w = w.reindex(idx.index)

    df = idx.copy()
    df['ret'] = df['close'].pct_change()
    df['ma15'] = df['close'].rolling(15).mean()
    df['ma20'] = df['close'].rolling(20).mean()
    df['dd60'] = df['close'] / df['close'].rolling(60).max() - 1
    df['dev20'] = df['close'] / df['ma20'] - 1
    df['dev15'] = df['close'] / df['ma15'] - 1
    df['rsi7'] = rsi_wilder(df['close'], 7)
    df['ret5'] = df['close'] / df['close'].shift(5) - 1

    # ---- 高/低点：近1年 Wind 真实 OHLC；更早用自编微盘 400 的日内振幅比例合成 ----
    k = pd.read_csv(HERE / 'wp_kline_v2.csv', parse_dates=['date']).set_index('date').reindex(df.index)
    prev = df['close'].shift(1)
    hi_ratio = (k['high'] / k['close'].shift(1)).where(k['high'].notna())
    lo_ratio = (k['low'] / k['close'].shift(1)).where(k['low'].notna())
    hi = w['high'].fillna(prev * hi_ratio)
    lo = w['low'].fillna(prev * lo_ratio)
    df['high'] = np.maximum(hi.fillna(df['close']), df['close'])
    df['low'] = np.minimum(lo.fillna(df['close']), df['close'])
    tr = pd.concat([df['high'] - df['low'], (df['high'] - prev).abs(),
                    (df['low'] - prev).abs()], axis=1).max(axis=1)
    df['atr20'] = tr.rolling(20).mean()

    # ---- 扩散指数（20日收益>0 占比，研报表格真实口径）----
    d20 = diffusion20_from_db()
    df['diffusion'] = d20.reindex(df.index)
    df['diff_max20'] = df['diffusion'].rolling(20).max()
    df['diff_chg5'] = df['diffusion'] - df['diffusion'].shift(5)
    # 备选：站上自身MA15占比（正文文字口径）
    p = pd.read_csv(HERE / 'panel_v2_full.csv', parse_dates=['date']).set_index('date')
    df['diffusion_ma15'] = p['diffusion'].reindex(df.index)
    df['amt_sum'] = p['amt_sum'].reindex(df.index)

    # ---- 资金流代理（新浪 netamount）----
    z = np.load(HERE / 'sina_flow.npz', allow_pickle=False)
    sdates = pd.to_datetime(z['dates'].astype(str))
    net = z['net']
    m = np.load(HERE / 'members_v2.npz', allow_pickle=False)
    mem = m['member']
    mcodes = m['codes'].astype(str)
    col = {c: i for i, c in enumerate(mcodes)}
    cols = np.array([col[c] for c in z['codes'].astype(str)])
    sub = mem[:, cols]
    valid = np.isfinite(net) & sub
    fb = (np.where(np.isfinite(net) & (net > 0), 1, 0) * valid).sum(1) / np.maximum(valid.sum(1), 1)
    fb = pd.Series(fb, index=sdates)
    netsum = pd.Series(np.where(valid, net, 0).sum(1), index=sdates)
    mnr = netsum / df['amt_sum'].reindex(sdates)
    df['flow_breadth'] = fb.reindex(df.index)
    df['main_net_ratio'] = mnr.reindex(df.index)
    df['fb_2d'] = df['flow_breadth'].rolling(2).mean()
    df['fb_imp'] = df['flow_breadth'] - df['flow_breadth'].rolling(5).mean().shift(1)
    df['mnr_2d'] = df['main_net_ratio'].rolling(2).mean()
    df['fb_chg5'] = df['flow_breadth'].rolling(5).mean() - df['flow_breadth'].rolling(5).mean().shift(5)
    df['mnr_chg5'] = df['main_net_ratio'].rolling(5).mean() - df['main_net_ratio'].rolling(5).mean().shift(5)

    # ---- 大小盘风格：沪深300 − 中证2000，19日收益差，MA5 ----
    cl = pd.read_csv(HERE / 'idx_style' / 'close_all.csv', parse_dates=['date']).set_index('date')
    spread = (cl['000300'] / cl['000300'].shift(19) - 1) - (cl['932000'] / cl['932000'].shift(19) - 1)
    df['style_spread'] = spread.reindex(df.index)
    df['style_ma5'] = df['style_spread'].rolling(5).mean()
    return df


def add_signals(df: pd.DataFrame) -> pd.DataFrame:
    d = df.copy()
    # 普通底部
    d['oversold'] = (d['dd60'] < -0.10) & (d['dev20'] < -0.03) & (d['rsi7'] <= 45)
    d['oversold_10d'] = d['oversold'].rolling(10, min_periods=1).max().astype(bool)
    d['funds_ok'] = (d['fb_2d'] >= 0.55) & (d['fb_imp'] >= 0.05) & (d['mnr_2d'] > 0)
    h3 = d['high'].shift(1).rolling(3).max()
    h5 = d['high'].shift(1).rolling(5).max()
    d['confirm_n'] = np.where(d['style_ma5'] > 0, 5, 3)
    d['confirm_high'] = np.where(d['confirm_n'] == 5, h5, h3)
    d['confirm'] = d['close'] > d['confirm_high']
    d['bottom_trigger'] = d['oversold_10d'] & d['funds_ok'] & d['confirm']

    # 危机型底部（资金条件按 2024-02-08 实证用单日值）
    d['drop5_10d'] = d['ret5'].rolling(10, min_periods=1).min()
    d['atr_up5'] = d['atr20'] / d['atr20'].shift(5) - 1
    d['crisis_trigger'] = (
        (d['drop5_10d'] <= -0.10) & (d['atr_up5'] >= 0.20) &
        (d['dd60'] <= -0.35) & (d['dev20'] <= -0.20) & (d['rsi7'] <= 30) &
        (d['flow_breadth'] >= 0.40) & (d['fb_imp'] >= 0.05) &
        (d['main_net_ratio'] >= 0) & (d['ret'] >= 0.05)
    )

    # 顶部
    d['funds_worse'] = (d['fb_chg5'] < 0) | (d['mnr_chg5'] < 0)
    d['top_trigger'] = (d['diff_max20'] >= 0.85) & (d['diff_chg5'] <= -0.05) & d['funds_worse']
    return d


def run_backtest(d: pd.DataFrame, start=None, end=None, cost=0.001,
                 bottom_lock=20, top_lock=10, use_bottom=True, use_top=True):
    x = d.loc[start:end] if start or end else d
    close = x['close'].to_numpy()
    ma15 = x['ma15'].to_numpy()
    bt = x['bottom_trigger'].to_numpy()
    ct = x['crisis_trigger'].to_numpy()
    tt = x['top_trigger'].to_numpy()
    T = len(x)
    pos = np.zeros(T)
    bu = tu = -1
    events = []
    for t in range(T):
        if t <= bu:
            pos[t] = 1
            continue
        if t <= tu:
            pos[t] = 0
            continue
        if use_bottom and (bt[t] or ct[t]):
            bu = t + bottom_lock - 1
            pos[t] = 1
            events.append((x.index[t].date(), 'crisis' if ct[t] else 'bottom'))
            continue
        if use_top and tt[t]:
            tu = t + top_lock - 1
            pos[t] = 0
            events.append((x.index[t].date(), 'top'))
            continue
        pos[t] = 1.0 if close[t] > ma15[t] else 0.0
    ret = np.r_[np.nan, close[1:] / close[:-1] - 1]
    pnl = np.r_[0.0, pos[:-1] * ret[1:]] - np.r_[0.0, np.abs(np.diff(pos))] * cost
    nav = pd.Series(np.cumprod(1 + pnl), index=x.index)
    return pd.DataFrame({'close': close, 'ma15': ma15, 'pos': pos, 'ret': ret,
                         'pnl': pnl, 'nav': nav}, index=x.index), events


def perf(nav: pd.Series, rf=0.0):
    r = nav.pct_change().dropna()
    yrs = (nav.index[-1] - nav.index[0]).days / 365.25
    ann = nav.iloc[-1] ** (1 / yrs) - 1
    vol = r.std() * np.sqrt(244)
    sharpe = (r.mean() * 244 - rf) / vol
    dd = nav / nav.cummax() - 1
    mdd = dd.min()
    return dict(ann=ann, vol=vol, sharpe=sharpe, mdd=mdd, calmar=ann / abs(mdd), nav=nav.iloc[-1])


def bottom_stats(d: pd.DataFrame, start='2016-12-28', end='2026-06-30', hold=15):
    x = d.loc[start:end]
    sig = (x['bottom_trigger'] | x['crisis_trigger']).to_numpy()
    idx = x.index
    ev = []
    last = -99
    for t in range(len(x)):
        if sig[t] and t > last:
            ev.append(idx[t])
            last = t + 20 - 1
    fwd = x['close'].shift(-hold) / x['close'] - 1
    wins = [fwd.loc[e] for e in ev if pd.notna(fwd.loc[e])]
    pos = np.zeros(len(x))
    for e in ev:
        t = x.index.get_loc(e)
        pos[t + 1:t + 1 + hold] = 1
    r = x['close'].pct_change().fillna(0).to_numpy()
    nav = pd.Series(np.cumprod(1 + pos * r), index=x.index)
    return ev, wins, perf(nav)


if __name__ == '__main__':
    df = build_factors()
    df.to_csv(HERE / 'huafu_factors.csv')
    d = add_signals(df)
    d.to_csv(HERE / 'huafu_signals.csv')
    print('区间', df.index[0].date(), '~', df.index[-1].date())
    for end in ('2026-06-30', '2026-07-20', '2026-12-28'):
        bt, ev = run_backtest(d, start='2016-12-28', end=end)
        print('综合', end, {k: round(v, 4) for k, v in perf(bt['nav']).items()},
              '底部', sum(1 for e in ev if e[1] != 'top'), '顶部', sum(1 for e in ev if e[1] == 'top'))
    ev, wins, pf = bottom_stats(d)
    print('底部独立信号', len(ev), '15日胜率', round(float(np.mean([w > 0 for w in wins])), 4),
          '均值', round(float(np.mean(wins)), 4), pf)
    last = d.iloc[-1]
    print('\n最新一根', last.name.date())
    print(last[['close', 'ma15', 'dd60', 'dev20', 'rsi7', 'diffusion', 'diff_max20', 'diff_chg5',
                'flow_breadth', 'fb_2d', 'fb_imp', 'main_net_ratio', 'mnr_2d',
                'oversold', 'oversold_10d', 'funds_ok', 'confirm_high', 'confirm',
                'bottom_trigger', 'crisis_trigger', 'top_trigger']].to_string())
