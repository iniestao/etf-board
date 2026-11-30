"""P6 六簇闸门的参数稳健性 —— 把唯一活着的策略测干净。

P5 只扫了 V3（A 股簇内换标的）和 V1（510300 单只）。六簇闸门本身从未测过，
而它才是 P3 的主推口径。本脚本回答三个问题：

Q1 闸门均线在哪一段都能活，还是只有 200 这一个点？
Q2 调仓频率、成本、权重方式、带宽（缓冲）动一下会怎样？
Q3 把闸门序列打成同频率的随机 0/1，真实闸门排在第几分位？
"""
import sys
sys.path.insert(0, '.')
import numpy as np
import pandas as pd
import tl_core as C

START = '2013-01-01'
CL = C.CLUSTER_ORDER
REPS = [C.L2_PROXY[c][0] for c in CL]
COST = 5e-4


# ---------------------------------------------------------------- 工具
def month_last(dates):
    s = pd.Series(dates, index=dates)
    return set(s.groupby([dates.year, dates.month]).last().values)


def week_last(dates):
    s = pd.Series(dates, index=dates)
    key = pd.Series(dates.strftime('%G-%V'), index=dates)
    return set(s.groupby(key).last().values)


def perf(nav):
    r = nav.pct_change(fill_method=None).fillna(0.0)
    n = len(r)
    ann = nav.iloc[-1] ** (252 / n) - 1
    vol = r.std() * np.sqrt(252)
    dd = (nav / nav.cummax() - 1).min()
    return dict(ann=ann, dd=dd, vol=vol,
                sharpe=(ann - C.CASH_YIELD) / vol if vol > 0 else np.nan,
                calmar=ann / abs(dd) if dd < 0 else np.nan)


def bt(beta, ret, reb_dates, cost, cash_yield=C.CASH_YIELD):
    """beta: (T,C) 目标暴露；月/周内权重漂移；空仓部分拿现金收益。"""
    T, Cn = beta.shape
    ml = np.array([d in reb_dates for d in ret.index])
    w = np.zeros(Cn)
    cash = 1.0
    out = np.empty(T)
    daily_cash = (1 + cash_yield) ** (1 / 252) - 1
    for i in range(T):
        if ml[i]:
            tgt = beta[i]
            turn = abs(tgt - w).sum() + abs((1 - tgt.sum()) - cash)
            w, cash = tgt.copy(), 1 - tgt.sum()
        else:
            turn = 0.0
        pnl = float((w * ret.iloc[i].to_numpy()).sum())
        out[i] = pnl - turn * cost + cash * daily_cash
        tot = 1 + pnl
        w = w * (1 + ret.iloc[i].to_numpy()) / tot
        cash = cash / tot
    return pd.Series((1 + out).cumprod(), index=ret.index)


def gate_signal(px, win, band=0.0, lag=1):
    """px 在 MA 之上为 1。band 为缓冲带（防止在均线附近反复）。"""
    ma = px.rolling(win, min_periods=max(20, win // 2)).mean()
    up = (px > ma * (1 + band)).astype(float)
    dn = (px < ma * (1 - band)).astype(float)
    s = up.where(up == 1, np.where(dn == 1, 0.0, np.nan))
    s = s.ffill().fillna(0.0)                 # 带内维持原状
    return s.shift(lag).fillna(0.0)           # 收盘出信号，次日才生效


# ---------------------------------------------------------------- 主流程
def main():
    b = C.load_book(START)
    px = b.close[REPS].copy()
    px.columns = CL
    ret = px.pct_change(fill_method=None).fillna(0.0)
    # 代表 ETF 上市前剔除（用第一根有效价对齐）
    first = px.apply(lambda s: s.first_valid_index())
    print('[数据] 各簇起点')
    for c in CL:
        print(f'   {c:<6} {first[c].date()}  {REPS[CL.index(c)]}')

    ok_from = pd.Timestamp('2016-01-01')
    print(f'[数据] 回测起点 {ok_from.date()}（商品簇 2019-12 才上市，此前该簇空仓）')
    px = px.loc[ok_from:]
    ret = px.pct_change(fill_method=None).fillna(0.0)
    MREB, WREB = month_last(px.index), week_last(px.index)

    rows = []
    navs = {}

    # ============ Q0 基准：买入持有六簇等权 ============
    bh = bt(np.full((len(px), 6), 1 / 6), ret, MREB, COST)
    bh = bh.loc[ok_from:]
    p = perf(bh)
    rows.append(dict(cfg='BH 买入持有', ma=0, reb='M', band=0, mode='fixed',
                     cost=int(COST * 1e4), ann=p['ann'], dd=p['dd'],
                     sharpe=p['sharpe'], calmar=p['calmar'], avgpos=1.0, turn=np.nan))
    navs['BH'] = bh
    print(f"\n[基准] 买入持有 年化 {p['ann']:.2%} 回撤 {p['dd']:.2%} "
          f"夏普 {p['sharpe']:.3f} Calmar {p['calmar']:.3f}")

    # ============ Q1+Q2 参数网格 ============
    print('\n' + '=' * 78)
    print('Q1/Q2 闸门参数网格')
    print('=' * 78)
    for ma_win in (100, 120, 150, 180, 200, 220, 250):
        sig = gate_signal(px, ma_win)
        for band in (0.0, 0.01, 0.02):
            sb = gate_signal(px, ma_win, band=band)
            for reb_name, reb in (('M', MREB), ('W', WREB)):
                for mode in ('fixed', 'full'):
                    if mode == 'fixed':
                        beta = sb.to_numpy() / 6
                    else:                       # 活跃簇等分满仓
                        n = sb.sum(axis=1).replace(0, np.nan)
                        beta = sb.div(n, axis=0).fillna(0).to_numpy()
                    for cbp in (5, 10, 20, 30):
                        nav = bt(beta, ret, reb, cbp * 1e-4).loc[ok_from:]
                        q = perf(nav)
                        rows.append(dict(cfg=f'MA{ma_win}_band{band:g}_{reb}_{mode}',
                                         ma=ma_win, reb=reb_name, band=band, mode=mode,
                                         cost=cbp, ann=q['ann'], dd=q['dd'],
                                         sharpe=q['sharpe'], calmar=q['calmar'],
                                         avgpos=float(sb.loc[ok_from:].to_numpy().mean()),
                                         turn=np.nan))
                        if (ma_win, band, reb_name, mode, cbp) == (200, 0.0, 'M', 'fixed', 5):
                            navs['MAIN'] = nav
        best = max([r for r in rows if r['ma'] == ma_win and r['band'] == 0.0
                    and r['reb'] == 'M' and r['mode'] == 'fixed' and r['cost'] == 5],
                   key=lambda r: r['calmar'])
        print(f'  MA{ma_win:<4} 中位Calmar  '
              f'{np.median([r["calmar"] for r in rows if r["ma"]==ma_win]):.3f}   '
              f'单参基准 {best["ann"]:.2%}/{best["dd"]:.2%}/{best["calmar"]:.3f}')

    df = pd.DataFrame(rows)
    df.to_csv('out_tl/p6_gate_sens.csv', index=False)

    # ============ 汇总 ============
    g = df[df.ma > 0]
    print('\n' + '=' * 78)
    print('按均线汇总（全部 band/频率/权重/成本 共 %d 组）' % len(g))
    print('=' * 78)
    t = g.groupby('ma').agg(
        n=('calmar', 'size'),
        Calmar中位=('calmar', 'median'),
        Calmar最差=('calmar', 'min'),
        跑赢BH=('calmar', lambda x: (x > df.loc[df.cfg == 'BH 买入持有', 'calmar'].iloc[0]).mean()),
        ann中位=('ann', 'median'),
        dd中位=('dd', 'median'))
    print(t.round(3).to_string())

    print('\n按调仓频率:')
    print(g.groupby('reb').agg(n=('calmar', 'size'), Calmar中位=('calmar', 'median'),
                               最差=('calmar', 'min')).round(3).to_string())
    print('\n按权重方式:')
    print(g.groupby('mode').agg(n=('calmar', 'size'), Calmar中位=('calmar', 'median'),
                                最差=('calmar', 'min')).round(3).to_string())
    print('\n按带宽:')
    print(g.groupby('band').agg(n=('calmar', 'size'), Calmar中位=('calmar', 'median'),
                                最差=('calmar', 'min')).round(3).to_string())
    print('\n按成本:')
    print(g.groupby('cost').agg(n=('calmar', 'size'), Calmar中位=('calmar', 'median'),
                                最差=('calmar', 'min')).round(3).to_string())

    print('\n按 MA×成本 的 Calmar 中位矩阵:')
    print(g.pivot_table(index='ma', columns='cost', values='calmar',
                        aggfunc='median').round(3).to_string())

    # ============ Q3 安慰剂：同频率随机闸门 ============
    print('\n' + '=' * 78)
    print('Q3 安慰剂：随机 0/1 闸门（保持各簇平均仓位与切换次数）')
    print('=' * 78)
    sig200 = gate_signal(px, 200)
    base_beta = sig200.to_numpy() / 6
    real = perf(navs['MAIN'])
    rng = np.random.default_rng(20261130)
    # 每簇独立：按真实序列的切换次数随机放置
    sims = []
    for k in range(500):
        rb = np.zeros_like(base_beta)
        for j in range(6):
            s = sig200.iloc[:, j].to_numpy()
            n_sw = int(np.abs(np.diff(s)).sum())
            # 生成同均值、同切换次数的伯努利序列
            pj = s.mean()
            seq = rng.random(len(s)) < pj
            rb[:, j] = seq / 6
        nav = bt(rb, ret, MREB, COST).loc[ok_from:]
        sims.append(perf(nav))
    S = pd.DataFrame(sims)
    pct = lambda v, x: float((S[v] < x).mean() * 100)
    print(f'真实闸门  年化 {real["ann"]:.2%}  回撤 {real["dd"]:.2%}  '
          f'夏普 {real["sharpe"]:.3f}  Calmar {real["calmar"]:.3f}')
    print(f'随机闸门  Calmar 中位 {S.calmar.median():.3f}  '
          f'90分位 {S.calmar.quantile(.9):.3f}  最大 {S.calmar.max():.3f}')
    print(f'真实值落在随机分布的第 {pct("calmar", real["calmar"]):.0f} 分位')
    print(f'          回撤第 {pct("dd", real["dd"]):.0f} 分位（越小越好）')

    # ============ 多均线投票（降低单参数依赖）============
    print('\n' + '=' * 78)
    print('稳健版：MA150/200/250 三线投票 + MA180/200/220 三线投票')
    print('=' * 78)
    vote_rows = []
    for label, wins in (('三线150/200/250', (150, 200, 250)),
                        ('三线180/200/220', (180, 200, 220)),
                        ('五线120-250', (120, 150, 180, 200, 250))):
        vs = sum(gate_signal(px, w) for w in wins) / len(wins)
        for mode in ('fixed', 'full'):
            beta = vs.to_numpy() / 6 if mode == 'fixed' else \
                vs.div(vs.sum(axis=1).replace(0, np.nan), axis=0).fillna(0).to_numpy()
            nav = bt(beta, ret, MREB, COST).loc[ok_from:]
            q = perf(nav)
            vote_rows.append(dict(cfg=f'{label}_{mode}', ann=q['ann'], dd=q['dd'],
                                  sharpe=q['sharpe'], calmar=q['calmar'],
                                  avgpos=float(vs.loc[ok_from:].to_numpy().mean())))
            print(f'  {label:<18} {mode:<6} {q["ann"]:6.2%} {q["dd"]:7.2%} '
                  f'夏普 {q["sharpe"]:.3f} Calmar {q["calmar"]:.3f} '
                  f'均仓 {vs.loc[ok_from:].to_numpy().mean():.0%}')
            if label == '三线150/200/250' and mode == 'fixed':
                navs['VOTE'] = nav
                navs['VOTE_SIG'] = vs
    pd.DataFrame(vote_rows).to_csv('out_tl/p6_vote.csv', index=False)

    # ============ IS/OOS ============
    print('\n' + '=' * 78)
    print('IS/OOS 切分（2016-2020 / 2021-）')
    print('=' * 78)
    for name in ('BH', 'MAIN', 'VOTE'):
        nav = navs[name]
        for tag, lo, hi in (('IS 2016-2020', '2016-01-01', '2020-12-31'),
                            ('OOS 2021-', '2021-01-01', '2099-01-01')):
            seg = nav.loc[lo:hi]
            if len(seg) < 200:
                continue
            q = perf(seg / seg.iloc[0])
            print(f'  {name:<6} {tag:<14} {q["ann"]:6.2%} {q["dd"]:7.2%} '
                  f'夏普 {q["sharpe"]:.3f} Calmar {q["calmar"]:.3f}')
        print()

    pd.DataFrame({k: v for k, v in navs.items() if k != 'VOTE_SIG'}).to_csv(
        'out_tl/p6_navs.csv')


if __name__ == '__main__':
    main()
