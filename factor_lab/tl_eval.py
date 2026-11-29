#!/usr/bin/env python3
"""tl_eval：严谨性检验（这一步决定结论能不能说出口）

三件事
------
① **换手与成本**：L3 逐只择时每月换掉多少？5bp 是不是太乐观？
② **伪改进判别**：agents-quant 的判别式——把 L3 的高夏普与「纯低波倾斜」
   （B2，零信号）对照。若 L3 ≈ B2，说明提升来自"买低波动标的"而不是择时。
   本脚本用「同 β 但打乱标的映射」的做法：把每只的 β 随机分配给同簇的另一只，
   簇级仓位总额完全不变、换手完全不变，只有"给谁"变了。若夏普不掉，说明
   L3 的收益不来自"选对标的"，只来自"总仓位"。
③ **多重检验**：40 个配置（10 信号 × 4 层）里挑最大值，必须按试验数折减。
   用 Bailey-López de Prado 的 Deflated Sharpe Ratio，按偏度/峰度/试验数算。
   夏普用**月频**算（131 个独立观测），不用日频——日频会把 t 值虚增 √20。
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import stats

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import tl_core as T      # noqa: E402
import tl_signal as S    # noqa: E402
import tl_p1 as P1       # noqa: E402
import tl_layer as L     # noqa: E402

MIN_AMT = 1e7
COST = 5e-4
START = '2016-01-01'
END = '2026-11-10'
N_PERM = 100

# IS/OOS：2016-2020 含 2018 熊；2021-2026 含 2022 双杀、2024 暴涨
IS = ('2016-01-29', '2020-12-31')
OOS = ('2021-01-01', '2026-11-10')


def m_sharpe(nav: pd.Series) -> float:
    """月频夏普（年化），用月末净值。避免日频自相关把 t 值抬高。"""
    m = nav.resample('ME').last().pct_change().dropna()
    if len(m) < 12 or m.std() == 0:
        return np.nan
    return float(m.mean() / m.std() * np.sqrt(12))


def dsr(sr: float, trials: np.ndarray, T_obs: int,
        skew: float = 0.0, kurt: float = 3.0) -> tuple[float, float]:
    """Deflated Sharpe Ratio（Bailey & López de Prado 2014）。

    返回 (dsr, p)。p 是"在 N 次试验下，纯运气达到该夏普的概率"。
    """
    trials = np.asarray(trials, float)
    trials = trials[~np.isnan(trials)]
    N = max(len(trials), 2)
    v = trials.var(ddof=1)
    if v <= 0:
        return np.nan, np.nan
    e = 0.5772156649
    z1 = stats.norm.ppf(1 - 1 / N)
    z2 = stats.norm.ppf(1 - 1 / (N * e))
    sr0 = np.sqrt(v) * ((1 - e) * z1 + e * z2)
    denom = np.sqrt(max(1 - skew * sr + (kurt - 1) / 4 * sr ** 2, 1e-9))
    z = (sr - sr0) * np.sqrt(max(T_obs - 1, 1)) / denom
    return float(stats.norm.cdf(z)), float(1 - stats.norm.cdf(z))


def turnover(tg: pd.DataFrame, years: float) -> float:
    """年化单边换手（|Δw| 之和 / 年数）。"""
    if len(tg) < 2:
        return 0.0
    s = tg.fillna(0.0)
    d = s.diff().abs().sum(axis=1).iloc[1:]
    return float(d.sum() / years)


def main():
    book = T.load_book(min_amt=MIN_AMT, min_age=120)
    dates = book.dates[(book.dates >= START) & (book.dates <= END)]
    rebs = P1.month_ends(dates)
    years = len(dates) / T.TRADING_DAYS
    cn = L.cluster_nav(book, dates)
    port = (1 + cn.pct_change(fill_method=None).mean(axis=1).fillna(0)).cumprod()
    ones = pd.DataFrame(1.0, index=rebs, columns=cn.columns)
    nav_b1, _ = L.run_layer(book, rebs, ones, True)
    p_b1 = T.perf(T.to_rets(nav_b1))
    print(f'B1 {p_b1["年化"]*100:.2f}% / {p_b1["最大回撤"]*100:.2f}% / '
          f'日频夏普 {p_b1["夏普"]:.3f} / 月频夏普 {m_sharpe(nav_b1):.3f}')

    SIG_D = {nm: S.SIGNALS[nm](book.close) for nm in L.SIGS}
    SIG_C = {nm: {c: S.SIGNALS[nm](cn[c]) for c in cn.columns} for nm in L.SIGS}
    SIG_P = {nm: S.SIGNALS[nm](port) for nm in L.SIGS}

    # ---------------------------------------------------------------- ① 换手与成本
    print('\n' + '=' * 92)
    print('① 换手率与成本口径（年化单边换手倍数）')
    print('=' * 92)
    rows = []
    for nm in ('SMA200', 'TSMOM126', 'TSscaled', 'VOLinv'):
        for layer, beta, cl in (
            ('L1a', pd.DataFrame({c: (SIG_C[nm][c].reindex(dates) if c == 'cn' else 1.0)
                                  for c in cn.columns}).reindex(rebs).fillna(0), True),
            ('L2', pd.DataFrame({c: SIG_C[nm][c].reindex(dates) for c in cn.columns})
             .reindex(rebs).fillna(0), True),
            ('L3', SIG_D[nm].reindex(rebs).fillna(0), False)):
            tg = L.build_target(book, rebs, beta, cl)
            if tg.empty:
                continue
            nv = T.run_bt(tg, book, COST)
            nv = nv[nv.index >= rebs[0]]
            nv = nv / nv.iloc[0]
            rows.append(dict(层=layer, 信号=nm, 年换手=turnover(tg, years),
                             年化=T.perf(T.to_rets(nv))['年化'],
                             夏普=T.perf(T.to_rets(nv))['夏普']))
    TO = pd.DataFrame(rows)
    print(TO.assign(年化=(TO.年化 * 100).round(2), 年换手=TO.年换手.round(2),
                    夏普=TO.夏普.round(3)).to_string(index=False))

    # 成本敏感性：对 L2_SMA200 / L3_TSscaled 扫 5~30bp
    print('\n成本敏感性（年化 %）：')
    cs = []
    for cb in (5, 10, 15, 20, 30):
        d = {}
        for layer, nm in (('L2', 'SMA200'), ('L2', 'TSscaled'), ('L3', 'TSscaled')):
            if layer == 'L2':
                beta = pd.DataFrame({c: SIG_C[nm][c].reindex(dates) for c in cn.columns}) \
                    .reindex(rebs).fillna(0)
                cl = True
            else:
                beta, cl = SIG_D[nm].reindex(rebs).fillna(0), False
            tg = L.build_target(book, rebs, beta, cl)
            nv = T.run_bt(tg, book, cb * 1e-4)
            nv = nv[nv.index >= rebs[0]]
            nv = nv / nv.iloc[0]
            d[f'{layer}_{nm}'] = T.perf(T.to_rets(nv))['年化'] * 100
        d['bp'] = cb
        cs.append(d)
    print(pd.DataFrame(cs).set_index('bp').round(2).to_string())

    # ---------------------------------------------------------------- ② 伪改进判别
    print('\n' + '=' * 92)
    print(f'② 伪改进判别：把 β 随机打乱到同簇另一只（{N_PERM} 次）')
    print('   簇总仓位不变、换手不变，只有"给谁"变了。夏普不掉 → 收益来自总仓位而非选标的。')
    print('=' * 92)
    rng = np.random.default_rng(20261201)
    perm_rows = []
    for nm in ('TSscaled', 'TSMOM126'):
        beta = SIG_D[nm].reindex(rebs).fillna(0.0)
        ci = {c: i for i, c in enumerate(beta.columns)}
        ci_list = [ci.get(k, -1) for k in beta.columns]
        real = T.perf(T.to_rets(
            (lambda nv: nv / nv.iloc[0])(T.run_bt(L.build_target(book, rebs, beta, False),
                                                  book, COST).loc[rebs[0]:])))['夏普']
        # 每次打乱：在每个调仓日，把该簇内的 β 值随机重排
        sh = []
        for _ in range(N_PERM):
            bp = beta.copy()
            arr = bp.to_numpy().copy()
            for j, t in enumerate(rebs):
                cu = L.cu_cached(book, t)
                for c, cs in cu.items():
                    idx = [ci[k] for k in cs if k in ci]
                    if len(idx) < 2:
                        continue
                    arr[j, idx] = rng.permutation(arr[j, idx])
            nv = T.run_bt(L.build_target(book, rebs, pd.DataFrame(
                arr, index=bp.index, columns=bp.columns), False), book, COST)
            nv = nv[nv.index >= rebs[0]]
            nv = nv / nv.iloc[0]
            pp = T.perf(T.to_rets(nv))
            if pp:
                sh.append(pp['夏普'])
        sh = np.array(sh)
        pct = float((sh < real).mean() * 100)
        perm_rows.append(dict(信号=nm, 真实=real, 打乱中位=float(np.median(sh)),
                              打乱90=float(np.percentile(sh, 90)), 分位=pct))
        print(f'  L3_{nm:10s} 真实 {real:.3f} | 打乱后中位 {np.median(sh):.3f} '
              f'90分位 {np.percentile(sh, 90):.3f} → 分位 {pct:.0f}%')
    pd.DataFrame(perm_rows).to_csv(T.OUT / 'p3_perm.csv', index=False,
                                   encoding='utf-8-sig')

    # ---------------------------------------------------------------- ③ DSR
    print('\n' + '=' * 92)
    print('③ 多重检验：月频夏普 + Deflated Sharpe Ratio（40 次试验）')
    print('=' * 92)
    R = pd.read_csv(T.OUT / 'p2_l123.csv')
    res = []
    for _, r in R.iterrows():
        key = f"{r['层']}_{r['信号']}"
        f = T.OUT / 'p2_navs.csv'
        res.append(dict(层=r['层'], 信号=r['信号'], 日频夏普=r['夏普']))
    NAVS = pd.read_csv(T.OUT / 'p2_navs.csv', index_col=0, parse_dates=True)
    out = []
    for r in res:
        k = f"{r['层']}_{r['信号']}"
        if k not in NAVS.columns:
            continue
        s = NAVS[k].dropna()
        msr = m_sharpe(s)
        mr = s.resample('ME').last().pct_change().dropna()
        out.append(dict(层=r['层'], 信号=r['信号'], 日频夏普=r['日频夏普'],
                        月频夏普=msr, 月数=len(mr),
                        偏度=float(mr.skew()), 峰度=float(mr.kurt() + 3)))
    D = pd.DataFrame(out)
    ms = D.月频夏普.to_numpy()
    T_obs = int(D.月数.median())
    for i, r in D.iterrows():
        d, p = dsr(r.月频夏普, ms, T_obs, r.偏度, r.峰度)
        D.loc[i, 'DSR'] = d
        D.loc[i, 'p'] = p
    D = D.sort_values('月频夏普', ascending=False)
    show = D.head(12).copy()
    for c in ('日频夏普', '月频夏普', 'DSR', 'p', '偏度', '峰度'):
        show[c] = show[c].round(3)
    print(show.to_string(index=False))
    print(f'\n月频夏普 > B1（{m_sharpe(nav_b1):.3f}）且 p<0.05 的配置数：'
          f'{int(((D.月频夏普 > m_sharpe(nav_b1)) & (D.p < 0.05)).sum())} / {len(D)}')
    D.to_csv(T.OUT / 'p3_dsr.csv', index=False, encoding='utf-8-sig')

    # ---------------------------------------------------------------- ④ IS/OOS
    print('\n' + '=' * 92)
    print('④ IS(2016-2020) / OOS(2021-2026) 分段')
    print('=' * 92)
    key = ['B1', 'L1a_SMA200', 'L2_SMA200', 'L2_TSscaled', 'L2_TSMOM126', 'L3_TSMOM126']
    key = [k for k in key if k in NAVS.columns]
    io = {}
    for k in key:
        s = NAVS[k].dropna()
        d = {}
        for tag, (a, b) in (('IS', IS), ('OOS', OOS)):
            sub = s[(s.index >= a) & (s.index <= b)]
            if len(sub) < 60:
                d[tag] = np.nan
                continue
            sub = sub / sub.iloc[0]
            d[tag] = m_sharpe(sub)
        d['OOS−IS'] = d.get('OOS', np.nan) - d.get('IS', np.nan)
        io[k] = d
    IO = pd.DataFrame(io).T
    print(IO.round(3).to_string())
    IO.to_csv(T.OUT / 'p3_is_oos.csv', encoding='utf-8-sig')


if __name__ == '__main__':
    main()


def same_dd_report():
    """同回撤下的收益对比 —— 用户诉求是"控回撤"，那就必须比同回撤下的收益。

    很多"高夏普"策略只是把仓位降下来：B1 缩到 55% 仓位，回撤同样减半，
    夏普一点没变。要证明择时有 alpha，必须在**相同回撤**下比收益。
    """
    NAVS = pd.read_csv(T.OUT / 'p2_navs.csv', index_col=0, parse_dates=True)
    b1 = NAVS['B1'].dropna()
    p1 = T.perf(T.to_rets(b1))
    rows = []
    for k in NAVS.columns:
        s = NAVS[k].dropna()
        p = T.perf(T.to_rets(s))
        if not p:
            continue
        # B1 缩放到同一回撤：k = 策略回撤 / B1 回撤，收益按 k 线性缩
        kk = p['最大回撤'] / p1['最大回撤']
        rows.append(dict(策略=k, 年化=p['年化'], 回撤=p['最大回撤'],
                         夏普=p['夏普'], Calmar=p['Calmar'],
                         同回撤下B1年化=p1['年化'] * kk,
                         超额=p['年化'] - p1['年化'] * kk))
    D = pd.DataFrame(rows).sort_values('超额', ascending=False)
    print('\n' + '=' * 92)
    print('⑤ 同回撤下的超额（把 B1 按回撤比例缩仓，作为"降低仓位"的对照）')
    print('=' * 92)
    sh = D.head(10).copy()
    for c in ('年化', '回撤', '同回撤下B1年化', '超额'):
        sh[c] = (sh[c] * 100).round(2)
    for c in ('夏普', 'Calmar'):
        sh[c] = sh[c].round(3)
    print(sh.to_string(index=False))
    D.to_csv(T.OUT / 'p3_same_dd.csv', index=False, encoding='utf-8-sig')
    return D


if __name__ == '__main__' and '--same-dd' in sys.argv:
    same_dd_report()
