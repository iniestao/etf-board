#!/usr/bin/env python3
"""P4-6：判定要多准才够本？

P4-5 拆出了一个关键事实：
    ORACLE_HB（上帝视角 + 牛市高β）夏普 0.782
    ORACLE_EW（上帝视角，只调仓位）   0.595
    EW（啥也不做）                    0.347
    ST_HB（事前三态 + 牛市高β）        0.137

结论：用户的**逻辑链是对的**（判定完美时高β 确实加分 +0.19），
但**判定器不行**（事前三态反而把 EW 拉低）。

于是唯一有意义的问题变成：**状态的判定准确率要达到多少，这套框架才开始赚钱？**

做法：拿 ORACLE 当"满分答案"，按概率 p 保留、按 1−p 随机改成别的状态，
造出一系列"准确率 = p"的假判定器，看夏普随 p 怎么走。
    曲线在 p* 处穿过 EW → p* 就是这套框架的及格线
再拿现实判定器的准确率去比 p*，就知道差多远、还值不值得投入。

同时给现实判定器的真实准确率（含 balanced accuracy 与 kappa，
因为三态类别不平衡，raw accuracy 会虚高）。

输出 out_tl/p4_accuracy_curve.csv
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).parent))
import tl_core as C

OUT = C.OUT
COST = 5e-4
RNG = np.random.default_rng(20261129)


def eff_ratio(mnav, n=60):
    net = (mnav - mnav.shift(n)).abs()
    path = mnav.diff().abs().rolling(n, min_periods=n).sum()
    return (net / path.replace(0, np.nan)).clip(0, 1)


def month_ends(idx):
    s = pd.Series(idx, index=idx)
    return pd.DatetimeIndex(s.groupby([idx.year, idx.month]).last().values)


def main() -> None:
    b = C.load_book('2013-01-01')
    rt = b.ret(1)
    broad = b.cls[b.cls == 'broad'].index
    tb = b.tradable[broad].fillna(False).astype(bool)
    mkt = rt[broad].where(tb).mean(axis=1, skipna=True).where(tb.sum(axis=1) >= 3)
    mnav = (1 + mkt.fillna(0)).cumprod()

    r60m = mnav / mnav.shift(60) - 1
    er = eff_ratio(mnav, 60)
    er_hi = er.rolling(250, min_periods=120).quantile(.67)
    st = pd.Series(0, index=mnav.index)
    st[(er > er_hi) & (r60m > 0)] = 1
    st[(er > er_hi) & (r60m < 0)] = -1

    f60 = mnav.shift(-60) / mnav - 1
    oracle = pd.Series(0, index=mnav.index)
    oracle[f60 > .10] = 1
    oracle[f60 < -.10] = -1

    cn = b.cls[b.cls.isin(['broad', 'style', 'sector'])].index
    cov = rt[cn].rolling(120, min_periods=60).cov(mkt)
    var = mkt.rolling(120, min_periods=60).var()
    beta = cov.div(var, axis=0)

    me = month_ends(b.dates)
    me = me[me >= pd.Timestamp('2016-01-01')]

    # ---------- 现实判定器的准确率 ----------
    ok = oracle.notna() & st.notna()
    common = me.intersection(oracle[ok].index)
    O = oracle.loc[common].astype(int)
    S = st.loc[common].astype(int)
    acc = (O == S).mean()
    # balanced accuracy：各真实类别的召回率平均
    rec = []
    for k in [-1, 0, 1]:
        m = O == k
        if m.sum():
            rec.append((S[m] == k).mean())
    bacc = np.mean(rec)
    # Cohen's kappa
    po = acc
    pe = sum((O == k).mean() * (S == k).mean() for k in [-1, 0, 1])
    kappa = (po - pe) / (1 - pe)
    print('=' * 78)
    print('现实判定器（ER 67 分位 + 区间收益方向）vs 上帝视角')
    print('=' * 78)
    print(f'  raw accuracy     = {acc:.1%}   （三态随机 = 33%）')
    print(f'  balanced accuracy= {bacc:.1%}   （类别不平衡下更公平）')
    print(f"  Cohen's kappa    = {kappa:+.3f}   （0 = 与瞎猜无差别）")
    ct = pd.crosstab(S, O).reindex(index=[-1, 0, 1], columns=[-1, 0, 1]).fillna(0).astype(int)
    print('\n  混淆矩阵  行=事前判定  列=事后真实')
    print('        ' + ''.join(f'{"熊":>8}{"震荡":>8}{"牛":>8}'[:24] if False else
                              f'{"熊":>8}{"震荡":>8}{"牛":>8}'))
    for r in [-1, 0, 1]:
        nm = {-1: '熊', 0: '震荡', 1: '牛'}[r]
        print(f'  事前{nm:<3}' + ''.join(f'{ct.loc[r,c]:>9}' for c in [-1, 0, 1]))
    print()
    print('  → 看对角线：牛市里判定器只认出 %d/%d，熊市认出 %d/%d。' % (
        ct.loc[1, 1], ct.loc[1].sum(), ct.loc[-1, -1], ct.loc[-1].sum()))

    # ---------- 准确率-夏普曲线 ----------
    print()
    print('=' * 78)
    print('准确率 p → 夏普（p 用 ORACLE 保留、其余随机替换）')
    print('=' * 78)

    def uni(t):
        liq = b.amt_ma.loc[t]
        okk = (liq > 3e7).reindex(cn).fillna(False)
        codes = cn[okk]
        ded = pd.DataFrame({'code': codes, 'idx': [b.idx.get(c, '') for c in codes],
                            'liq': liq[codes].values})
        ded = ded.sort_values('liq', ascending=False).drop_duplicates('idx')
        return pd.Index(ded.code.values)

    def run(labels: dict, n: int = 5) -> dict:
        tg = pd.DataFrame(0.0, index=me, columns=b.codes)
        for t in me:
            u = uni(t)
            if not len(u):
                continue
            s = labels.get(t)
            if s is None:
                continue
            if s == 1:
                v = beta.loc[t, u].dropna().nlargest(n)
                if len(v):
                    tg.loc[t, v.index] = 1.0 / len(v)
            elif s == 0:
                tg.loc[t, u] = 1.0 / len(u)
            # -1 → 空仓
        nav = C.run_bt(tg, b, cost=COST)
        nav = nav.loc[nav.index >= me[0]]
        return C.perf(C.to_rets(nav), nav)

    base = {}
    for t in me:
        v = oracle.get(t, np.nan)
        base[t] = None if pd.isna(v) else int(v)
    p100 = run(base)
    print(f'  p=100%  夏普 {p100["夏普"]:.3f}  年化 {p100["年化"]:.2%}  回撤 {p100["最大回撤"]:.2%}')

    curve = []
    for p in (0.35, 0.40, 0.45, 0.50, 0.55, 0.60, 0.70, 0.80, 0.90):
        ss, aa = [], []
        for rep in range(12):
            lab = {}
            for t, v in base.items():
                if v is None:
                    continue
                if RNG.random() < p:
                    lab[t] = v
                else:
                    lab[t] = int(RNG.choice([-1, 0, 1]))
            r = run(lab)
            ss.append(r['夏普'])
            aa.append(r['年化'])
        curve.append(dict(p=p, 夏普中位=np.median(ss), 夏普p10=np.percentile(ss, 10),
                          夏普p90=np.percentile(ss, 90), 年化中位=np.median(aa)))
        print(f'  p={p:>4.0%}  夏普中位 {np.median(ss):.3f}  '
              f'[p10 {np.percentile(ss,10):.3f}, p90 {np.percentile(ss,90):.3f}]  '
              f'年化 {np.median(aa):+.2%}')

    Cv = pd.DataFrame(curve)
    Cv.to_csv(OUT / 'p4_accuracy_curve.csv', index=False)

    # 找穿零点
    ew_sharpe = 0.347
    print(f'\n  参照：EW（什么都不做）夏普 = {ew_sharpe:.3f}')
    above = Cv[Cv.夏普中位 > ew_sharpe]
    if len(above):
        print(f'  及格线 p* ≈ {above.p.iloc[0]:.0%}（第一个超过 EW 的档）')
    else:
        print('  全部档位都没超过 EW —— 这套框架的门槛高于 90%')

    print()
    print('  现实判定器 balanced accuracy = %.1f%%' % (bacc * 100))
    print('  → 与及格线的距离，就是这套框架还值不值得做的答案。')
    print()
    print('  注意：p 是"每个月都按概率随机"的独立翻转，比真实的"系统性偏差"更乐观。')
    print('  真实判定器不是随机错，而是**在转折点系统性错**（均线永远滞后），')
    print('  那种错法比随机错更致命，所以真实情况只会比这条曲线更差。')


if __name__ == '__main__':
    main()
