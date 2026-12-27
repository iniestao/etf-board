# -*- coding: utf-8 -*-
"""第 22 轮 · FACT 频率检验 —— 季频 SIM_anc vs 周度 β

输出（probe_out3/）:
  fact_weekly.csv    周度 FACT / MA4 / 状态
  fact_quarterly.csv 季频 FACT / 状态
  perf_table.csv     同一窗口（2022-05-05~2026-09-30）的各版本择时表现
  perf_yearly.csv    分年度收益
  episodes_w.csv     周度缓冲版观点周期
  sens.csv           阈值/平滑敏感性
"""
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.stats import spearmanr

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import eval_methods as EM  # noqa: E402

OUT3 = HERE / 'probe_out3'
LAB = HERE.parent
WIN = ('2022-05-05', '2026-09-30')


def state_machine(s, lo=-0.1, hi=0.1):
    out, cur = [], 0
    for x in s:
        if not np.isfinite(x):
            out.append(cur); continue
        if x > hi: cur = 1
        elif x < lo: cur = -1
        out.append(cur)
    return pd.Series(out, index=s.index)


def perf(p, r):
    x = (p * r).dropna(); n = len(x); nav = (1 + x).cumprod()
    ann = nav.iloc[-1] ** (244 / n) - 1 if nav.iloc[-1] > 0 else np.nan
    sh = x.mean() / x.std() * np.sqrt(244) if x.std() > 0 else np.nan
    return dict(ann=round(ann * 100, 1), sharpe=round(sh, 2),
                maxdd=round((nav / nav.cummax() - 1).min() * 100, 1), n=n)


def main():
    ret = EM.load_returns()
    meta = pd.read_csv(LAB / 'stock_meta.csv', dtype={'code': str})
    meta['code'] = meta.code.str.zfill(6)
    meta = meta.dropna(subset=['industry']).drop_duplicates('code')
    ind = EM.build_industry(ret, meta)
    dates = ind.index.to_list()

    Wq = (pd.read_csv(OUT3 / 'simq.csv', index_col=[0, 1], dtype={0: str, 1: str})
          .drop(columns=['sum']).groupby(level=1).mean() * 100)
    bw = pd.read_csv(OUT3 / 'beta_week.csv.gz', index_col=[0, 1], dtype={0: str})
    Ww = bw.groupby(level=1).mean() * 100
    mk = pd.read_csv(OUT3 / 'market_ret.csv', index_col=0).fillna(0)

    # ---------------- 周度 FACT ----------------
    wd = list(Ww.index)
    indw = ind.reindex(wd)
    rw = indw.pct_change()
    dw = Ww.diff()
    fw = pd.Series({t: spearmanr(rw.loc[t].values, dw.loc[t].values).statistic for t in wd[1:]})
    ma4 = fw.rolling(4).mean()
    st_w_buf = state_machine(ma4)
    st_w_base = pd.Series(np.where(fw > 0, 1, np.where(fw < 0, -1, 0)), index=fw.index)

    # ---------------- 季频 FACT ----------------
    qs = sorted(Wq.index)
    QEND = {'1': '-03-31', '2': '-06-30', '3': '-09-30', '4': '-12-31'}

    def last_td(d):
        s = [x for x in dates if x <= d]
        return s[-1] if s else None

    qe = {q: last_td(f'{q[:4]}{QEND[q[-1]]}') for q in qs}
    fq = {}
    for i in range(1, len(qs)):
        q, qp = qs[i], qs[i - 1]
        r = ind.loc[qe[q]] / ind.loc[qe[qp]] - 1
        dW = Wq.loc[q] - Wq.loc[qp]
        m = np.isfinite(r.to_numpy()) & np.isfinite(dW.to_numpy())
        fq[q] = spearmanr(r.to_numpy()[m], dW.to_numpy()[m]).statistic
    fq = pd.Series(fq).sort_index()
    st_q_buf = state_machine(fq)
    st_q_base = pd.Series(np.where(fq > 0, 1, np.where(fq < 0, -1, 0)), index=fq.index)

    def next_td(d):
        s = [x for x in dates if x > d]
        return s[0] if s else None

    def daily_pos_weekly(st_w):
        p = pd.Series(0.0, index=dates)
        w = st_w.dropna()
        for i, t in enumerate(w.index):
            s0 = dates.index(t) + 1
            s1 = dates.index(w.index[i + 1]) + 1 if i + 1 < len(w) else len(dates)
            p.iloc[s0:s1] = w.iloc[i]
        return p

    def daily_pos_quarterly(st_q):
        p = pd.Series(0.0, index=dates)
        qq = list(st_q.index)
        for i, q in enumerate(qq):
            d0 = next_td(EM.q_disc(q))
            d1 = next_td(EM.q_disc(qq[i + 1])) if i + 1 < len(qq) else dates[-1]
            if d0 is None: continue
            s0 = dates.index(d0); s1 = dates.index(d1) if d1 in dates else len(dates)
            p.iloc[s0:s1] = st_q.iloc[i]
        return p

    pos = {'W-buf': daily_pos_weekly(st_w_buf), 'W-base': daily_pos_weekly(st_w_base),
           'Q-buf': daily_pos_quarterly(st_q_buf), 'Q-base': daily_pos_quarterly(st_q_base)}

    # ---------------- 主表（同一窗口） ----------------
    rows = []
    for col in ['cap', 'eq', 'hs300']:
        r = mk[col].loc[WIN[0]:WIN[1]]
        rows.append(dict(market=col, label='B&H', ann=perf(pd.Series(1.0, index=r.index), r)['ann'],
                         sharpe=perf(pd.Series(1.0, index=r.index), r)['sharpe'],
                         maxdd=perf(pd.Series(1.0, index=r.index), r)['maxdd']))
        for k, p in pos.items():
            pp = p.reindex(r.index).loc[WIN[0]:WIN[1]]
            for mode, pv in (('long', (pp > 0).astype(float)), ('ls', pp)):
                d = perf(pv, r); d.update(market=col, label=f'{k} {mode}')
                rows.append(d)
    T = pd.DataFrame(rows)
    T.to_csv(OUT3 / 'perf_table.csv', index=False)
    print('== 主表（%s ~ %s）==' % WIN)
    print(T[T.market == 'cap'].round(2).to_string(index=False))

    # ---------------- 分年度 ----------------
    r = mk['cap'].loc[WIN[0]:WIN[1]]
    yr = []
    for y in range(2022, 2027):
        ry = r[r.index.str[:4] == str(y)]
        d = {'year': y, 'B&H': round((ry.add(1).prod() - 1) * 100, 1)}
        for k, p in pos.items():
            x = (p.reindex(ry.index).fillna(0) > 0).astype(float) * ry
            d[k + ' long'] = round((x.add(1).prod() - 1) * 100, 1)
        yr.append(d)
    Y = pd.DataFrame(yr); Y.to_csv(OUT3 / 'perf_yearly.csv', index=False)
    print('\n== 分年度（cap，仅多头）==')
    print(Y.to_string(index=False))

    # ---------------- 观点周期（周度缓冲） ----------------
    s = st_w_buf.loc['2022-05-06':]
    ch = s[s.diff() != 0]
    idx = list(ch.index) + [None]
    ep = []
    for i in range(len(ch) - 1):
        t0, t1 = idx[i], idx[i + 1]
        m = mk['cap'].loc[t0:t1].iloc[1:]
        ep.append(dict(start=t0, end=t1 or '2026-09-30', state=int(s.loc[t0]),
                       mkt=round(((1 + m).prod() - 1) * 100, 1)))
    E = pd.DataFrame(ep); E.to_csv(OUT3 / 'episodes_w.csv', index=False)
    win = ((E.state > 0) & (E.mkt > 0)) | ((E.state < 0) & (E.mkt < 0))
    print('\n== 周度缓冲版观点周期 %d 段，胜率 %.0f%% (%d/%d) ==' %
          (len(E), win.mean() * 100, win.sum(), len(E)))

    # ---------------- 敏感性 ----------------
    sens = []
    r2 = mk['cap'].loc[WIN[0]:WIN[1]]
    for b in [0.0, 0.05, 0.10, 0.15, 0.20]:
        st = state_machine(ma4, -b, b); p = daily_pos_weekly(st).reindex(r2.index)
        d = perf((p > 0).astype(float), r2); d.update(kind=f'缓冲 ±{b:.2f}')
        sens.append(d)
    for k in [1, 2, 4, 6, 8]:
        st = state_machine(fw.rolling(k).mean(), -0.1, 0.1); p = daily_pos_weekly(st).reindex(r2.index)
        d = perf((p > 0).astype(float), r2); d.update(kind=f'MA{k}')
        sens.append(d)
    S = pd.DataFrame(sens); S.to_csv(OUT3 / 'sens.csv', index=False)
    print('\n== 敏感性 =='); print(S.round(2).to_string(index=False))

    # ---------------- IC / 分层 ----------------
    cum = (1 + mk).cumprod()
    wr = cum.loc[wd].pct_change().dropna()
    y = wr['cap'].shift(-1)
    d = pd.DataFrame({'f': fw, 'y': y}).dropna()
    print('\n周度 IC: FACT %.3f | MA4 %.3f (n=%d)' %
          (np.corrcoef(d.f, d.y)[0, 1],
           np.corrcoef(pd.DataFrame({'m': ma4, 'y': y}).dropna().m,
                       pd.DataFrame({'m': ma4, 'y': y}).dropna().y)[0, 1], len(d)))
    q5 = pd.qcut(ma4.reindex(d.index), 5, labels=False, duplicates='drop')
    print('MA4 五分组下周收益均值(%):', (d.y.groupby(q5).mean() * 100).round(3).to_dict())

    # ---------------- 全期（2017-11 起，基金 8→30）----------------
    for w0 in ['2017-11-01', '2020-01-01']:
        rr = mk['cap'].loc[w0:WIN[1]]; pp = pos['W-buf'].reindex(rr.index)
        print('\n全期 %s: B&H %s' % (w0, perf(pd.Series(1.0, index=rr.index), rr)))
        print('        W-buf long %s' % perf((pp > 0).astype(float), rr))

    # ---------------- 落盘 ----------------
    pd.DataFrame({'fact': fw, 'ma4': ma4, 'state_buf': st_w_buf, 'state_base': st_w_base}).to_csv(
        OUT3 / 'fact_weekly.csv')
    pd.DataFrame({'fact': fq, 'state_buf': st_q_buf, 'state_base': st_q_base}).to_csv(
        OUT3 / 'fact_quarterly.csv')

    # ---------------- 额外：日度仓位落盘 / 剔除2024 / 成本 / t值 ----------------
    pd.DataFrame(pos)[['W-buf', 'W-base', 'Q-buf', 'Q-base']].to_csv(OUT3 / 'pos_daily.csv')
    # 剔除 2024
    r_ex = mk['cap'].loc[WIN[0]:WIN[1]]
    r_ex = r_ex[r_ex.index.str[:4] != '2024']
    print('\n== 剔除 2024（cap，%s）==' % WIN[1])
    print('B&H', perf(pd.Series(1.0, index=r_ex.index), r_ex),
          '| W-buf long', perf((pos['W-buf'].reindex(r_ex.index) > 0).astype(float), r_ex),
          '| Q-buf long', perf((pos['Q-buf'].reindex(r_ex.index) > 0).astype(float), r_ex))
    # 成本（0.1% 单边，按 |Δpos| 计）
    for k in ['W-buf', 'Q-buf']:
        pp = (pos[k].reindex(r2.index).fillna(0) > 0).astype(float)
        dpos = pp.diff().abs().fillna(0)
        x = pp * r2 - dpos * 0.001
        nav = (1 + x).cumprod()
        print('成本后 %s long: ann %.1f sharpe %.2f' %
              (k, (nav.iloc[-1] ** (244 / len(x)) - 1) * 100, x.mean() / x.std() * np.sqrt(244)))

    print('\nsaved -> probe_out3/*.csv')


if __name__ == '__main__':
    main()
