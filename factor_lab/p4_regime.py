#!/usr/bin/env python3
"""P4-2：状态在**事前**可分辨吗？

用户的框架：先判牛/熊/震荡 → 每个状态干不同的事（牛市追高 β / 动量最强）。
§3（p4_beta.py）已证：「涨月 高β−低β = +7.9%，跌月 = −6.4%，震荡月 = −0.9%」。
这是 β 的恒等式，**事后必然成立，不含信息**。全部价值押在"事前判定"上。

第一版做错过两件事，这里改掉：
  (1) ER 用绝对阈值 0.35 → 那是 A 股 ER 的 95 分位，95% 样本全落"震荡"，
      三态退化成两态。改用**滚动分位数**，阈值随市场自适应。
  (2) 月末观测只有 127 个，分三态后每组 20~40 个，什么都测不出来。
      改**周频**（约 700 个），t 值用 Newey-West 修正重叠（60 日 ≈ 12 周）。
  (3) 分类"命中率"在类别极不平衡时没有意义（全猜震荡就有 74% 命中）。
      改成**回归系数检验**：状态哑变量对未来收益的边际解释力。

三个检验，层层递进
------------------
  T1  状态哑变量 → 未来收益      状态本身有区分度吗
  T2  动量 × 趋势强度 交互        趋势明确时动量更强吗（用户的断言）
  T3  β × 状态 交互             牛市里高 β 真能多赚、且不是杠杆吗

输出 out_tl/p4_regime_*.csv
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd
import statsmodels.api as sm

sys.path.insert(0, str(Path(__file__).parent))
import tl_core as C

OUT = C.OUT
NAME = {-1: '熊', 0: '震荡', 1: '牛'}
NW = 12          # 周频重叠 60 日 → lag 12 周


def eff_ratio(mnav: pd.Series, n: int = 60) -> pd.Series:
    """Kaufman 效率比 = 净位移 / 总路程。趋势 vs 震荡的直接刻画。"""
    net = (mnav - mnav.shift(n)).abs()
    path = mnav.diff().abs().rolling(n, min_periods=n).sum()
    return (net / path.replace(0, np.nan)).clip(0, 1)


def hac(y: pd.Series, X: pd.DataFrame, lag: int = NW):
    """OLS + Newey-West，返回系数表。"""
    ok = X.notna().all(axis=1) & y.notna()
    Xc = sm.add_constant(X.loc[ok])
    m = sm.OLS(y.loc[ok], Xc).fit(cov_type='HAC', cov_kwds={'maxlags': lag})
    t = pd.DataFrame({'coef': m.params, 't': m.tvalues, 'p': m.pvalues})
    return t, m.rsquared, int(ok.sum())


def weekly(idx: pd.DatetimeIndex) -> pd.DatetimeIndex:
    """每周最后一个交易日。"""
    s = pd.Series(idx, index=idx)
    return pd.DatetimeIndex(s.groupby([idx.year, idx.isocalendar().week]).last().values)


def main() -> None:
    b = C.load_book('2013-01-01')
    rt = b.ret(1)
    broad = b.cls[b.cls == 'broad'].index
    tb = b.tradable[broad].fillna(False).astype(bool)
    mkt = rt[broad].where(tb).mean(axis=1, skipna=True)
    mkt = mkt.where(tb.sum(axis=1) >= 3)
    mnav = (1 + mkt.fillna(0)).cumprod()

    # 事后：未来 60 日收益
    fwd60 = mnav.shift(-60) / mnav - 1
    r60 = mnav / mnav.shift(60) - 1
    er = eff_ratio(mnav, 60)
    ma200 = mnav.rolling(200, min_periods=200).mean()

    # 事前状态：ER 用**滚动 250 日分位**自适应，避免绝对阈值失效
    er_hi = er.rolling(250, min_periods=120).quantile(.67)
    st = pd.Series(0, index=mnav.index)
    st[(er > er_hi) & (r60 > 0)] = 1        # 趋势明确 + 上涨 = 牛
    st[(er > er_hi) & (r60 < 0)] = -1       # 趋势明确 + 下跌 = 熊
    # 其余（ER 低于 67 分位）= 震荡

    wk = weekly(mnav.index)
    D = pd.DataFrame({'fwd60': fwd60, 'r60': r60, 'er': er,
                      'state': st, 'above200': (mnav > ma200).astype(float)
                      }).loc[wk].dropna(subset=['fwd60', 'r60', 'er'])
    # 前 250 日 er_hi 未成形，st 会是 0，但那是真"没趋势"，保留
    print(f'周频观测 n={len(D)}  {D.index[0].date()} → {D.index[-1].date()}')
    print('事前状态分布:', {NAME[k]: int(v) for k, v in D.state.value_counts().sort_index().items()})
    print('事后未来60日收益: 均值 %+.2f%%  中位 %+.2f%%  标准差 %.2f%%' % (
        D.fwd60.mean() * 100, D.fwd60.median() * 100, D.fwd60.std() * 100))
    print()

    # ---------------- T1：状态哑变量对未来的区分度 ----------------
    print('=' * 78)
    print('T1  事前状态 → 未来 60 日收益（Newey-West lag=12）')
    print('=' * 78)
    X = pd.DataFrame({'牛': (D.state == 1).astype(float),
                      '熊': (D.state == -1).astype(float)}, index=D.index)
    t1, r2, n = hac(D.fwd60, X)
    print(t1.round(4).to_string())
    print(f'  R²={r2:.4f}  n={n}')
    print('  基准组 = 震荡。系数就是相对震荡的超额。')
    print()
    for s in [-1, 0, 1]:
        x = D.fwd60[D.state == s]
        print(f'  事前{NAME[s]:<3} n={len(x):<4} 未来60日 均值 {x.mean():+6.2%} '
              f'中位 {x.median():+6.2%} 胜率 {(x>0).mean():5.1%} 标准差 {x.std():5.2%}')

    # 对照：事后分位阈值（三分位）看三态是否真的分得开
    print()
    Q = pd.qcut(D.fwd60, 3, labels=['后1/3跌', '中1/3', '后1/3涨'])
    print('  参照：如果按"事后"三分位切，三组当然是分开的——这不是证据，只是标尺')
    print('  ' + '  '.join(f'{k}:{v:+.1%}' for k, v in D.groupby(Q, observed=True).fwd60.mean().items()))

    # ---------------- T2：动量 × 趋势强度（用户的断言）----------------
    print()
    print('=' * 78)
    print('T2  趋势明确时，动量是否更有效？（用户的「牛市干动量最强」）')
    print('=' * 78)
    print('  模型:  fwd60 = a + b1·r60 + b2·ER + b3·(r60×ER)')
    print('  b3 > 0 且显著 ⇒ 趋势越明确，追动量越有效（用户对）')
    print('  b3 ≈ 0        ⇒ 动量效果与趋势强弱无关')
    er_c = (D.er - D.er.mean()) / D.er.std()
    r_c = (D.r60 - D.r60.mean()) / D.r60.std()
    X2 = pd.DataFrame({'r60': r_c, 'ER': er_c, 'r60×ER': r_c * er_c}, index=D.index)
    t2, r2b, n2 = hac(D.fwd60, X2)
    print(t2.round(4).to_string())
    print(f'  R²={r2b:.4f}  n={n2}')

    # 分档看：低 ER / 高 ER 各自的动量斜率
    print('\n  分档回归（fwd60 ~ r60），看斜率和 t 值:')
    rows = []
    for lab, mask in [('ER 低（震荡）', D.er <= D.er.quantile(.33)),
                      ('ER 中', (D.er > D.er.quantile(.33)) & (D.er <= D.er.quantile(.67))),
                      ('ER 高（趋势）', D.er > D.er.quantile(.67))]:
        sub = D[mask]
        tt, rr, nn = hac(sub.fwd60, pd.DataFrame({'r60': sub.r60}, index=sub.index))
        rows.append(dict(档=lab, n=nn, 动量斜率=tt.loc['r60', 'coef'],
                         t值=tt.loc['r60', 't'], R2=rr,
                         未来收益均值=sub.fwd60.mean()))
    print(pd.DataFrame(rows).round(4).to_string(index=False))
    print('\n  → 若「ER 高」那行的斜率没有明显更大，说明趋势明确时追动量并不更灵。')

    # ---------------- T3：状态内的 β 条件效应 ----------------
    print()
    print('=' * 78)
    print('T3  「牛市干高 β」有多少是 β 恒等式、多少是真超额？')
    print('=' * 78)
    print('  这一步要用个股面板，见 p4_state_bt.py。此处只给一个恒等式检验：')
    print('  β 组合的收益 = β×市场收益 + 残差。若残差随状态变化，才是真信息。')
    print()
    # 用市场自身的上下行拆分做近似：上行捕获 vs 下行捕获
    up = mkt[mkt > 0]
    dn = mkt[mkt < 0]
    print(f'  市场日均上行 {up.mean():+.3%} / 下行 {dn.mean():+.3%}')
    print(f'  上行/下行比 {abs(up.mean()/dn.mean()):.2f}（>1 说明涨得比跌得猛，长期正漂移）')

    # 保存
    D.to_csv(OUT / 'p4_regime_weekly.csv')
    t1.to_csv(OUT / 'p4_regime_t1.csv')
    t2.to_csv(OUT / 'p4_regime_t2.csv')

    # ---------------- 稳健性：非重叠窗口 ----------------
    print()
    print('=' * 78)
    print('稳健性：非重叠 60 日窗口（每 60 个交易日取一点，消除重叠自相关）')
    print('=' * 78)
    pos = np.arange(0, len(mnav) - 60, 60)
    sub = D.reindex(mnav.index[pos]).dropna(subset=['fwd60', 'r60', 'er'])
    print(f'  n={len(sub)}')
    for s in [-1, 0, 1]:
        x = sub.fwd60[sub.state == s]
        if len(x) < 3:
            print(f'  事前{NAME[s]:<3} n={len(x):<3} 样本不足')
            continue
        print(f'  事前{NAME[s]:<3} n={len(x):<3} 未来60日 均值 {x.mean():+6.2%} '
              f'中位 {x.median():+6.2%} 胜率 {(x>0).mean():5.1%}')
    # 牛 vs 熊 的差
    a = sub.fwd60[sub.state == 1]
    c = sub.fwd60[sub.state == -1]
    if len(a) >= 3 and len(c) >= 3:
        from scipy import stats as sps
        tt = sps.ttest_ind(a, c, equal_var=False)
        print(f'  牛−熊 差 = {a.mean()-c.mean():+.2%}  Welch t={tt.statistic:+.2f} p={tt.pvalue:.3f}')


if __name__ == '__main__':
    main()
