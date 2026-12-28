"""自编微盘 400 · v2（修正版）
================================
修正 v1 的三处口径问题：
  1) 样本空间：v1 只有 4,348 只（ETF 股票池），漏了 991 只沪深股票（其中 437 只小票）。
     v2 用 stocks.db 里全部 5,338 只（沪深，含刚补抓的 990 只）。
  2) ST：v1 不剔 ST。v2 每日剔除 ST/*ST/退市整理（深市=交易所简称变更表，沪市=曾用名+风险警示公告）。
  3) 市值：v1 用 2026-12 快照 × 复权价比回推。v2 用 point-in-time 总市值
     = 当日不复权收盘 × 当日总股本（东财 F10 股本变动史，equity_hist.csv.gz）。

输出：panel_v2.csv（列与 panel.csv 一致）、members_v2.npz（供 K 线重算）
"""
from __future__ import annotations

import sqlite3
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).parent
LAB = HERE.parent


def save_npz(path, **arrays):
    """写 .npz（内容与 np.savez_compressed 一致），但固定 zip 时间戳：
    否则同样的内容每次保存字节都不同，CI 会误判为「有变化」天天提交 npz。"""
    import io
    import zipfile
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        for k, v in arrays.items():
            buf = io.BytesIO()
            arr = np.asanyarray(v)
            if arr.dtype == object:          # pandas 字符串列 → 定长 unicode，避免 pickle
                arr = arr.astype(str)
            np.save(buf, arr, allow_pickle=False)
            zi = zipfile.ZipInfo(f'{k}.npy', date_time=(1980, 1, 1, 0, 0, 0))
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = 0o600 << 16
            z.writestr(zi, buf.getvalue())


def build(n_pick=400, min_listed=60):
    con = sqlite3.connect(LAB / 'stocks.db')
    d = pd.read_sql("select code,date,close,close_adj,volume from daily where date>='2015-06-01'", con)
    con.close()
    d['date'] = pd.to_datetime(d['date'])
    # 去掉坏日期（2021-06-27 周日只有 2 条脏数据）
    cnt = d.groupby('date').size()
    bad = cnt[cnt < 1000].index
    if len(bad):
        print('drop bad dates', [str(x.date()) for x in bad], flush=True)
        d = d[~d['date'].isin(bad)]
    dates = pd.DatetimeIndex(sorted(d['date'].unique()))
    codes = pd.Index(sorted(d['code'].unique()))
    di = dates.get_indexer(d['date']); ci = codes.get_indexer(d['code'])
    T, N = len(dates), len(codes)

    def mat(col, dtype=np.float32):
        m = np.full((T, N), np.nan, dtype=dtype)
        m[di, ci] = d[col].to_numpy(dtype=dtype)
        return m

    close = mat('close'); ca = mat('close_adj'); vol = mat('volume')
    amount = close * vol
    print(f'mats {T}x{N} {dates[0].date()}~{dates[-1].date()}', flush=True)

    # ---------- point-in-time 总股本 ----------
    eq = pd.read_csv(HERE / 'equity_hist.csv.gz', dtype={'code': str})
    eq['end_date'] = pd.to_datetime(eq['end_date'])
    eq = eq.sort_values(['code', 'end_date'])
    shares = np.full((T, N), np.nan, dtype=np.float64)
    code2j = {c: j for j, c in enumerate(codes)}
    n_have = 0
    for c, g in eq.groupby('code'):
        j = code2j.get(c)
        if j is None:
            continue
        ix = dates.searchsorted(g['end_date'].to_numpy(), side='right') - 1
        vals = g['total_shares'].to_numpy(dtype=float)
        import os as _os
        if _os.environ.get('FLOAT'):
            lim = pd.to_numeric(g['limited_shares'], errors='coerce').fillna(0).to_numpy(dtype=float)
            vals = vals - lim
        # 去掉落在首个交易日之前的记录
        for k in range(len(ix)):
            a = max(ix[k], 0)
            b = max(ix[k + 1], 0) if k + 1 < len(ix) else T
            if b > a:
                shares[a:b, j] = vals[k]          # 窗口前的记录向前沿用（股本未变的公司）
        if ix[-1] >= 0:
            n_have += 1
    print('shares coverage codes', n_have, flush=True)

    mcap = close.astype(np.float64) * shares / 1e8  # 亿元
    # 校验：2026-12-17 附近与 meta 快照比对
    meta = pd.read_csv(LAB / 'stock_meta.csv', dtype={'code': str}).drop_duplicates('code').set_index('code')
    ti = dates.get_indexer([pd.Timestamp('2026-12-17')])[0]
    cmp = pd.DataFrame({'code': codes, 'mcap_calc': mcap[ti], 'mcap_meta': meta.reindex(codes)['mktcap_wan'].to_numpy() / 1e4})
    cmp = cmp.dropna()
    rel = (cmp.mcap_calc / cmp.mcap_meta - 1).abs()
    print('mcap check 2026-12-17: n=%d 中位偏差 %.2f%% 90分位 %.2f%%' % (len(rel), rel.median() * 100, rel.quantile(.9) * 100), flush=True)

    # ---------- ST 区间 ----------
    st = np.zeros((T, N), bool)
    spells = []
    for fn in ('st_spells_sz.csv', 'st_spells_sh.csv'):
        f = HERE / fn
        if f.exists():
            spells.append(pd.read_csv(f, dtype={'code': str}))
    import os as _os_n
    if _os_n.environ.get('NOST'):
        spells = []
    if spells:
        sp = pd.concat(spells, ignore_index=True)
        lit = 0
        for _, r in sp.iterrows():
            j = code2j.get(str(r['code']).zfill(6))
            if j is None:
                continue
            a = dates.searchsorted(pd.Timestamp(r['start']))
            e = pd.Timestamp(r['end'])
            b = T if e >= dates[-1] else dates.searchsorted(e, side='left')
            if b > a:
                st[a:b, j] = True
                lit += 1
        print('st spells loaded', lit, 'of', len(sp), flush=True)
        import os
        if os.environ.get('EVERST'):
            ever = sorted({str(c).zfill(6) for c in sp.code.unique()})
            for c in ever:
                j = code2j.get(c)
                if j is not None:
                    st[:, j] = True
            print('EVERST mode: exclude ever-ST codes', len(ever), flush=True)

    import os as _ose
    if _ose.environ.get('EVERSH'):
        sv = pd.read_csv(HERE / 'sh_former_names.csv', dtype={'code': str})
        f = lambda v: ('ST' in str(v or '')) or ('退' in str(v or ''))
        ev = set(sv[(sv['name'].map(f)) | (sv['former'].fillna('').map(f))].code)
        k = 0
        for c in ev:
            j = code2j.get(c)
            if j is not None:
                st[:, j] = True; k += 1
        print('EVERSH: exclude', k, 'ever-ST SH codes', flush=True)

    # ---------- 选样 ----------
    import os as _os_s
    SUPS = bool(_os_s.environ.get('SUPS'))
    traded = np.isfinite(ca) & (close > 0) & (vol > 0)
    listed = np.cumsum(traded, axis=0)
    if SUPS:
        ca_f = pd.DataFrame(ca).ffill().to_numpy(np.float32)
        close_f = pd.DataFrame(close).ffill().to_numpy(np.float32)
        mcap = close_f.astype(np.float64) * shares / 1e8
        ok = np.isfinite(ca_f) & (listed >= min_listed) & np.isfinite(shares) & (shares > 0) & (~st)
    else:
        ok = traded & (listed >= min_listed) & np.isfinite(shares) & (shares > 0) & (~st)
    _ex = _os_s.environ.get('EX', '')
    if _ex:
        for j, c in enumerate(codes):
            if (('688' in _ex or '689' in _ex) and c.startswith(('688', '689'))) or ('30' in _ex and c.startswith('30')):
                ok[:, j] = False
    member = np.zeros((T, N), bool)
    for t in range(T):
        idx = np.where(ok[t])[0]
        if len(idx) < n_pick:
            continue
        order = idx[np.argsort(mcap[t, idx], kind='stable')[:n_pick]]
        member[t, order] = True

    # 次日收益
    ret1 = np.full((T, N), np.nan, dtype=np.float32)
    src = ca_f if SUPS else ca
    ret1[1:] = src[1:] / src[:-1] - 1
    ret1 = np.where(np.abs(ret1) > 0.5, np.nan, ret1)
    if SUPS:
        ret1[~traded] = 0.0
    w = member.astype(np.float32)
    w_prev = np.vstack([np.zeros((1, N), dtype=np.float32), w[:-1]])
    rr = np.where(np.isfinite(ret1), ret1, 0.0)
    ww = w_prev * np.isfinite(ret1)
    if SUPS:
        ww = w_prev
    cnt = ww.sum(axis=1)
    proxy_ret = (rr * ww).sum(axis=1) / np.maximum(cnt, 1)
    proxy_ret[cnt == 0] = np.nan

    ma15 = pd.DataFrame(ca).rolling(15, min_periods=15).mean().to_numpy(dtype=np.float32)
    above = (ca > ma15) & np.isfinite(ca) & np.isfinite(ma15)
    diffusion = (above * member).sum(axis=1) / np.maximum(member.sum(axis=1), 1)
    ma5 = pd.DataFrame(ca).rolling(5, min_periods=5).mean().to_numpy(dtype=np.float32)
    above5 = (ca > ma5) & np.isfinite(ca) & np.isfinite(ma5)
    above5_share = (above5 * member).sum(axis=1) / np.maximum(member.sum(axis=1), 1)

    amt20 = pd.DataFrame(amount).rolling(20, min_periods=20).mean().to_numpy(dtype=np.float32)
    up = ret1 > 0
    heavy = (amount > amt20 * 1.1) & np.isfinite(amt20)
    flow_breadth = ((up & heavy) * member).sum(axis=1) / np.maximum(member.sum(axis=1), 1)
    up_share = (up * member).sum(axis=1) / np.maximum(member.sum(axis=1), 1)
    m_amt = np.where(member, amount, 0.0)
    flow_breadth_amt = np.where(member & up, amount, 0.0).sum(axis=1) / np.maximum(m_amt.sum(axis=1), 1)
    fs_num = np.nansum(np.where(member, amount * ret1, 0.0), axis=1)
    fs_den = np.nansum(np.where(member, amount, 0.0), axis=1)
    flow_strength = fs_num / np.maximum(fs_den, 1)
    amt_sum = fs_den

    mcap_med = np.array([np.nanmedian(mcap[t, member[t]]) if member[t].any() else np.nan for t in range(T)])
    mcap_max = np.array([np.nanmax(mcap[t, member[t]]) if member[t].any() else np.nan for t in range(T)])
    # 成员里 ST 占比（应为 0）
    st_share = (st[member].sum() / max(member.sum(), 1)) if member.sum() else 0.0

    out = pd.DataFrame({
        'date': dates, 'proxy_ret': proxy_ret, 'n_member': member.sum(axis=1),
        'diffusion': diffusion, 'above5': above5_share, 'flow_breadth': flow_breadth,
        'up_share': up_share, 'flow_breadth_amt': flow_breadth_amt, 'flow_strength': flow_strength, 'amt_sum': amt_sum,
        'mcap_med': mcap_med, 'mcap_max': mcap_max,
    })
    proxy_lvl = (1 + out['proxy_ret'].fillna(0)).cumprod()
    out['proxy_close'] = proxy_lvl / proxy_lvl.iloc[0] * 1000

    # 合并万得指数
    idx = pd.read_csv(HERE / 'wp_index.csv', parse_dates=['date'])
    df = idx.merge(out, on='date', how='left')
    df['ret'] = df['close'].pct_change()
    for k in (5, 15, 60):
        df[f'ma{k}'] = df['close'].rolling(k).mean()
    df['dd60'] = df['close'] / df['close'].rolling(60).max() - 1
    dd = df['close'].diff()
    up14 = dd.clip(lower=0).rolling(14).mean(); dn14 = (-dd.clip(upper=0)).rolling(14).mean()
    df['rsi14'] = 100 - 100 / (1 + up14 / dn14.replace(0, np.nan))
    d6 = df['close'].diff()
    up6 = d6.clip(lower=0).rolling(6).mean(); dn6 = (-d6.clip(upper=0)).rolling(6).mean()
    df['rsi6'] = 100 - 100 / (1 + up6 / dn6.replace(0, np.nan))
    df['dev15'] = df['close'] / df['ma15'] - 1
    df['ret5'] = df['close'] / df['close'].shift(5) - 1

    import os as _o2
    if min_listed == 60 and not any(_o2.environ.get(k) for k in ('EVERST','FLOAT','SUPS','NOST','EVERSH','EX')):
        save_npz(HERE / 'members_v2.npz', dates=dates.values.astype('datetime64[D]').astype(str),
                 codes=codes.values, member=member)
        u = np.where(member.any(0))[0]
        pd.DataFrame({'code': codes.values[u]}).to_csv(HERE / 'member_codes_v2.txt',
                                                        index=False, header=False)
        print('member_codes_v2.txt', len(u), 'codes', flush=True)
    import os as _o
    tag = ('_ex_' + _o.environ['EX']) if _o.environ.get('EX') else ''
    tag += ('_eversh' if _o.environ.get('EVERSH') else '')
    tag += ('_sups' if _o.environ.get('SUPS') else '') + ('_nost' if _o.environ.get('NOST') else '') + (('_everst' if _o.environ.get('EVERST') else '') or ('_float' if _o.environ.get('FLOAT') else '') or ('' if min_listed == 60 else f'_L{min_listed}'))
    out.to_csv(HERE / f'panel_v2{tag}.csv', index=False)
    df.to_csv(HERE / f'panel_v2_full{tag}.csv', index=False)
    print('panel v2 rows', len(df), 'proxy days', out['proxy_ret'].notna().sum(), 'ST share', round(float(st_share), 5))
    mm = df.dropna(subset=['ret', 'proxy_ret'])
    print('vs Wind: corr %.4f TE %.2f%%/yr  cum %.1f%% vs %.1f%%' % (
        mm.ret.corr(mm.proxy_ret), (mm.proxy_ret - mm.ret).std() * np.sqrt(244) * 100,
        ((1 + mm.proxy_ret).prod() - 1) * 100, ((1 + mm.ret).prod() - 1) * 100))
    return out, df


if __name__ == '__main__':
    import sys
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 60
    build(min_listed=n)
