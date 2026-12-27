"""微盘择时（华福 #4）数据面板：万得微盘指数 + 自建微盘 400 成分面板
=====================================================================
- 指数：韭圈儿公开接口 8841431.WI 收盘（2016-12-27 起，10 年）
- 成分：stocks.db 日线 + stock_meta.csv 快照总市值，按 R17 的口径回推历史总市值
        mcap_t = mcap_2026-12-17 × close_adj_t / close_adj_last
  每日取最小的 400 只等权，用 close_adj 算收益 → 自建微盘 400 代理指数
- 面板：diffusion（成分中收盘站上自身 MA15 的占比）、flow_breadth（放量上涨占比）、
        flow_strength（成交额加权涨幅）等，全部只用当日收盘可知的信息
输出：wp_timing/panel.csv（日频）、wp_timing/meta.json
"""
from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).parent
LAB = HERE.parent
t0 = time.time()


IDX_URL = ('https://ai2.jiucaishuo.com/api/index-valuation/history'
           '?code=8841431.WI&metric=close&years2=10')


def load_index():
    """万得微盘股指数 8841431.WI 收盘：优先本地落盘，缺失则请求韭圈儿公开接口。"""
    p = HERE / 'wp_index.csv'
    if p.exists():
        df = pd.read_csv(p, parse_dates=['date'])
        return df.sort_values('date').reset_index(drop=True)
    import requests
    j = requests.get(IDX_URL, timeout=30).json()
    df = pd.DataFrame([(x['date'], x['close']) for x in j['series']], columns=['date', 'close'])
    df['date'] = pd.to_datetime(df['date'])
    df = df.sort_values('date').reset_index(drop=True)
    df.to_csv(p, index=False)
    return df


def build_panel(n_pick=400, min_listed=60):
    con = sqlite3.connect(LAB / 'stocks.db')
    d = pd.read_sql("select code,date,close,close_adj,volume from daily where date>='2015-06-01'", con)
    con.close()
    d['date'] = pd.to_datetime(d['date'])
    dates = pd.DatetimeIndex(sorted(d['date'].unique()))
    codes = pd.Index(sorted(d['code'].unique()))
    di = dates.get_indexer(d['date'])
    ci = codes.get_indexer(d['code'])
    T, N = len(dates), len(codes)

    def mat(col, dtype=np.float32):
        m = np.full((T, N), np.nan, dtype=dtype)
        m[di, ci] = d[col].to_numpy(dtype=dtype)
        return m

    close = mat('close')
    ca = mat('close_adj')
    vol = mat('volume')
    amount = close * vol
    print(f'mats {T}x{N} {dates[0].date()}~{dates[-1].date()} [{time.time()-t0:.0f}s]', flush=True)

    meta = pd.read_csv(LAB / 'stock_meta.csv', dtype={'code': str}).drop_duplicates('code')
    meta = meta.set_index('code').reindex(codes)
    mcap_now = meta['mktcap_wan'].to_numpy(dtype=np.float64) / 1e4  # 亿元
    has_cap = np.isfinite(mcap_now)

    # 最后有效 close_adj（停止交易前最后一天）
    last_ca = np.full(N, np.nan)
    for j in range(N):
        v = ca[:, j]
        k = np.where(np.isfinite(v))[0]
        if len(k):
            last_ca[j] = v[k[-1]]
    mcap = ca.astype(np.float64) / last_ca[None, :] * mcap_now[None, :]
    mcap[:, ~has_cap] = np.nan

    # 上市天数（有效交易日计数）
    valid = np.isfinite(ca) & (close > 0) & (amount > 0)
    listed = np.cumsum(valid, axis=0)
    ok = valid & (listed >= min_listed) & np.isfinite(mcap)

    # 每日取市值最小 400
    rank = np.full((T, N), -1, dtype=np.int32)
    for t in range(T):
        idx = np.where(ok[t])[0]
        if len(idx) < n_pick:
            continue
        order = idx[np.argsort(mcap[t, idx], kind='stable')[:n_pick]]
        rank[t, order] = 0
    member = rank == 0

    # 代理指数收益（t→t+1，成分按 t 收盘确定）
    ret1 = np.full((T, N), np.nan, dtype=np.float32)
    ret1[1:] = ca[1:] / ca[:-1] - 1          # 第 t 行 = t 日当天收益（t-1 → t）
    ret1 = np.where(np.abs(ret1) > 0.5, np.nan, ret1)  # 异常复权跳变
    # 收益记在「实现日」：t 日收益用 t-1 收盘确定的成分（等权、日度再平衡）
    w = member.astype(np.float32)
    w_prev = np.vstack([np.zeros((1, N), dtype=np.float32), w[:-1]])
    # 次日停牌/退市的成分：不计入（权重再归一）
    rr = np.where(np.isfinite(ret1), ret1, 0.0)
    ww = w_prev * np.isfinite(ret1)
    cnt = ww.sum(axis=1)
    proxy_ret = np.full(T, np.nan)
    proxy_ret = (rr * ww).sum(axis=1) / np.maximum(cnt, 1)
    proxy_ret[cnt == 0] = np.nan

    # 扩散：成分收盘站上自身 MA15 占比
    ma15 = pd.DataFrame(ca).rolling(15, min_periods=15).mean().to_numpy(dtype=np.float32)
    above = (ca > ma15) & np.isfinite(ca) & np.isfinite(ma15)
    diffusion = (above * member).sum(axis=1) / np.maximum(member.sum(axis=1), 1)
    ma5 = pd.DataFrame(ca).rolling(5, min_periods=5).mean().to_numpy(dtype=np.float32)
    above5 = (ca > ma5) & np.isfinite(ca) & np.isfinite(ma5)
    above5_share = (above5 * member).sum(axis=1) / np.maximum(member.sum(axis=1), 1)

    # 资金流代理：放量上涨占比、成交额加权涨幅
    amt20 = pd.DataFrame(amount).rolling(20, min_periods=20).mean().to_numpy(dtype=np.float32)
    up = ret1 > 0
    heavy = (amount > amt20 * 1.1) & np.isfinite(amt20)
    flow_breadth = ((up & heavy) * member).sum(axis=1) / np.maximum(member.sum(axis=1), 1)
    up_share = (up * member).sum(axis=1) / np.maximum(member.sum(axis=1), 1)
    # 成交额加权的上涨占比（资金流广度的量价代理）
    m_amt = np.where(member, amount, 0.0)
    flow_breadth_amt = np.where(member & up, amount, 0.0).sum(axis=1) / np.maximum(m_amt.sum(axis=1), 1)
    fs_num = np.nansum(np.where(member, amount * ret1, 0.0), axis=1)
    fs_den = np.nansum(np.where(member, amount, 0.0), axis=1)
    flow_strength = fs_num / np.maximum(fs_den, 1)
    amt_sum = fs_den

    # 市值中位数/最小值（供报告）
    mcap_med = np.array([np.nanmedian(mcap[t, member[t]]) if member[t].any() else np.nan for t in range(T)])
    mcap_max = np.array([np.nanmax(mcap[t, member[t]]) if member[t].any() else np.nan for t in range(T)])

    out = pd.DataFrame({
        'date': dates, 'proxy_ret': proxy_ret, 'n_member': member.sum(axis=1),
        'diffusion': diffusion, 'above5': above5_share, 'flow_breadth': flow_breadth,
        'up_share': up_share, 'flow_breadth_amt': flow_breadth_amt, 'flow_strength': flow_strength, 'amt_sum': amt_sum,
        'mcap_med': mcap_med, 'mcap_max': mcap_max,
    })
    proxy_lvl = (1 + out['proxy_ret'].fillna(0)).cumprod()
    out['proxy_close'] = proxy_lvl / proxy_lvl.iloc[0] * 1000
    return out


def main():
    out = build_panel()
    idx = load_index()
    df = idx.merge(out, on='date', how='left')
    # 基准收益、MA 等
    df['ret'] = df['close'].pct_change()
    df['ma5'] = df['close'].rolling(5).mean()
    df['ma15'] = df['close'].rolling(15).mean()
    df['ma60'] = df['close'].rolling(60).mean()
    df['dd60'] = df['close'] / df['close'].rolling(60).max() - 1
    d = df['close'].diff()
    up = d.clip(lower=0).rolling(14).mean()
    dn = (-d.clip(upper=0)).rolling(14).mean()
    df['rsi14'] = 100 - 100 / (1 + up / dn.replace(0, np.nan))
    d6 = df['close'].diff()
    up6 = d6.clip(lower=0).rolling(6).mean()
    dn6 = (-d6.clip(upper=0)).rolling(6).mean()
    df['rsi6'] = 100 - 100 / (1 + up6 / dn6.replace(0, np.nan))
    df['dev15'] = df['close'] / df['ma15'] - 1
    df['ret5'] = df['close'] / df['close'].shift(5) - 1
    df.to_csv(HERE / 'panel.csv', index=False)
    # 同步回测用的 2016-12 起点
    m = df.dropna(subset=['ret']).copy()
    print('panel rows', len(df), 'with proxy', df['proxy_ret'].notna().sum())
    # 对比自建代理与真实指数
    mm = df.dropna(subset=['ret', 'proxy_ret'])
    corr = mm['ret'].corr(mm['proxy_ret'])
    diff = (mm['proxy_ret'] - mm['ret']).std() * np.sqrt(244)
    print(f'代理 vs 真实：日收益相关 {corr:.4f}，跟踪误差 {diff*100:.2f}%/年，样本 {len(mm)} 天')
    for y in (2018, 2020, 2024, 2025):
        a = mm[mm.date.dt.year == y]
        print(f'  {y}: 真实 {(1+a.ret).prod()*100-100:.1f}%  代理 {(1+a.proxy_ret).prod()*100-100:.1f}%  相关 {a.ret.corr(a.proxy_ret):.3f}')
    print('members median mcap 亿', df['mcap_med'].median(), 'max', df['mcap_max'].median())


if __name__ == '__main__':
    main()
