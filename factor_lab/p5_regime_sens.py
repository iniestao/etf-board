#!/usr/bin/env python3
"""P5-1：状态判定 —— 参数敏感性全扫描

上一轮我只测了一个设定（ER 窗口 60 / 阈值 67 分位 / 方向窗口 60 / 事后 ±10%×60日），
就下了「状态判不出来」的结论。这是武断的。如果 κ 只在那一组上接近 0，
换个参数就有效，那结论要推翻。

这里不是找最优参数（那是过拟合），而是回答：
**「判不出来」这个结论，在一片参数空间里成立吗？还是只在某个点上成立？**

扫三样
------
判定器族 78 个
    erN_q_MM    ER(N) 超滚动分位 q 且 r(MM) 定向        4×5×3 = 60
    maA_B       快线 A vs 慢线 B（两态）                2×3  = 6
    zW_T        r(W)/vol(W) 超阈值 T                   3×3  = 9
    comboW      ER(W) 与 MA200 方向一致才算趋势          3   = 3
事后标签 15 个
    h∈{20,60,120} × ±{5,8,10,15}%                     12
    分位三分法（h=60）                                  3

共 78×15 = 1170 个 κ。周频 683 个观测（不是月末 122 个，那太吵）。

判读
----
若 κ 的分布整体压在 0 附近 → 结论稳健，不是我挑的参数不好
若存在一批 κ>0.2 的组合 → 我错了，要找出是哪族

输出 out_tl/p5_regime_sens.csv
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).parent))
import tl_core as C

OUT = C.OUT


def eff_ratio(p: pd.Series, n: int) -> pd.Series:
    net = (p - p.shift(n)).abs()
    path = p.diff().abs().rolling(n, min_periods=n).sum()
    return (net / path.replace(0, np.nan)).clip(0, 1)


def weekly(idx):
    s = pd.Series(idx, index=idx)
    return pd.DatetimeIndex(s.groupby([idx.year, idx.isocalendar().week]).last().values)


def kappa(a: pd.Series, b: pd.Series) -> float:
    po = (a == b).mean()
    cats = set(a.unique()) | set(b.unique())
    pe = sum((a == k).mean() * (b == k).mean() for k in cats)
    return np.nan if pe >= 1 else (po - pe) / (1 - pe)


def main() -> None:
    b = C.load_book('2013-01-01')
    rt = b.ret(1)
    broad = b.cls[b.cls == 'broad'].index
    tb = b.tradable[broad].fillna(False).astype(bool)
    mkt = rt[broad].where(tb).mean(axis=1, skipna=True).where(tb.sum(axis=1) >= 3)
    mnav = (1 + mkt.fillna(0)).cumprod()
    wk = weekly(mnav.index)

    # ---------------- 预计算 ----------------
    ER = {w: eff_ratio(mnav, w) for w in (20, 40, 60, 120)}
    R = {w: mnav / mnav.shift(w) - 1 for w in (20, 60, 120)}
    VOL = {w: mkt.rolling(w, min_periods=max(10, w // 2)).std() * np.sqrt(w)
           for w in (20, 60, 120)}
    MA = {w: mnav.rolling(w, min_periods=w).mean() for w in (20, 60, 120, 150, 200, 250)}

    states: dict[str, pd.Series] = {}

    # erN_q_MM
    for w, er in ER.items():
        for q in (0.50, 0.60, 0.67, 0.75, 0.80):
            hi = er.rolling(250, min_periods=120).quantile(q)
            for w2, r in R.items():
                s = pd.Series(0, index=mnav.index, dtype=int)
                s[(er > hi) & (r > 0)] = 1
                s[(er > hi) & (r < 0)] = -1
                states[f'er{w}_q{int(q*100)}_r{w2}'] = s

    # maA_B（两态，用 ±1 表示，无 0）
    for f in (20, 60):
        for sl in (120, 200, 250):
            d = MA[f] - MA[sl]
            states[f'ma{f}_{sl}'] = np.sign(d).fillna(0).astype(int)

    # zW_T
    for w in (20, 60, 120):
        z = R[w] / VOL[w].replace(0, np.nan)
        for th in (0.5, 1.0, 1.5):
            s = pd.Series(0, index=mnav.index, dtype=int)
            s[z > th] = 1
            s[z < -th] = -1
            states[f'z{w}_t{int(th*10)}'] = s

    # comboW：ER 与 MA200 方向一致
    for w in (40, 60, 120):
        er = ER[w]
        hi = er.rolling(250, min_periods=120).quantile(.67)
        up = mnav > MA[200]
        s = pd.Series(0, index=mnav.index, dtype=int)
        s[(er > hi) & up] = 1
        s[(er > hi) & (~up)] = -1
        states[f'combo{w}'] = s

    print(f'判定器 {len(states)} 个')

    # ---------------- 事后标签 ----------------
    labels: dict[str, pd.Series] = {}
    for h in (20, 60, 120):
        f = mnav.shift(-h) / mnav - 1
        for t in (5, 8, 10, 15):
            s = pd.Series(0, index=mnav.index, dtype=float)
            s[f > t / 100] = 1
            s[f < -t / 100] = -1
            s[f.isna()] = np.nan
            labels[f'h{h}_p{t}'] = s
    for h in (20, 60, 120):
        f = mnav.shift(-h) / mnav - 1
        try:
            q = pd.qcut(f, 3, labels=[-1, 0, 1])
            labels[f'h{h}_q33'] = pd.Series(q.astype(float), index=mnav.index)
        except Exception:
            pass

    print(f'标签 {len(labels)} 个 → 共 {len(states)*len(labels)} 个 κ\n')

    rows = []
    for sn, st in states.items():
        sm = st.reindex(wk)
        for ln, lb in labels.items():
            lm = lb.reindex(wk)
            ok = sm.notna() & lm.notna()
            if ok.sum() < 200:
                continue
            a, c = sm[ok].astype(int), lm[ok].astype(int)
            k = kappa(a, c)
            # 条件收益差：判牛 vs 判熊 的未来 h 日收益
            h = int(ln.split('_')[0][1:]) if '_' in ln else 60
            fwd = (mnav.shift(-h) / mnav - 1).reindex(wk)
            bull = fwd[ok][a == 1]
            bear = fwd[ok][a == -1]
            spread = (bull.mean() - bear.mean()) if len(bull) > 20 and len(bear) > 20 else np.nan
            rows.append(dict(判定器=sn, 标签=ln, n=int(ok.sum()), kappa=k,
                             牛n=len(bull), 熊n=len(bear), 收益差=spread))

    D = pd.DataFrame(rows).dropna(subset=['kappa'])
    D.to_csv(OUT / 'p5_regime_sens.csv', index=False)

    print('=' * 78)
    print(f'κ 的分布（{len(D)} 组）')
    print('=' * 78)
    q = D.kappa.quantile([0, .05, .25, .5, .75, .95, 1])
    for k, v in q.items():
        print(f'  {int(k*100):>3}% 分位  κ = {v:+.4f}')
    print(f'\n  κ > 0.10 的占比: {(D.kappa>0.10).mean():.1%}')
    print(f'  κ > 0.20 的占比: {(D.kappa>0.20).mean():.1%}')
    print(f'  κ < 0      的占比: {(D.kappa<0).mean():.1%}')

    print('\n  最好的 10 个组合:')
    top = D.nlargest(10, 'kappa')[['判定器', '标签', 'n', 'kappa', '收益差']]
    print(top.round(4).to_string(index=False))

    print('\n  按判定器族看（各族的 κ 中位）:')
    D['族'] = D.判定器.str.extract(r'^([a-z]+)')[0]
    fam = D.groupby('族').agg(n=('kappa', 'size'), kappa中位=('kappa', 'median'),
                              kappa最大=('kappa', 'max'),
                              收益差中位=('收益差', 'median'))
    print(fam.round(4).to_string())

    print('\n  按事后标签看（档位松紧的影响）:')
    lab = D.groupby('标签').agg(n=('kappa', 'size'), kappa中位=('kappa', 'median'),
                                kappa最大=('kappa', 'max'))
    print(lab.round(4).to_string())
    print()
    print('  → 若"±5%"这类宽松档的 κ 明显更高，说明之前用 ±10% 人为加剧了不可分性。')
    print('  → 若各族 κ 都压在 0 附近，则「状态不可判」不是我挑参数的错。')

    # 收益差分布
    S = D.dropna(subset=['收益差'])
    print()
    print('=' * 78)
    print('条件收益差（判牛时未来收益 − 判熊时未来收益）')
    print('=' * 78)
    print(f'  中位 {S.收益差.median():+.2%}   5% {S.收益差.quantile(.05):+.2%}   '
          f'95% {S.收益差.quantile(.95):+.2%}')
    print(f'  >0 的占比 {(S.收益差>0).mean():.1%}   （>50% 才说明判定方向对）')

    # 判定器一致性：不同的判定器彼此像不像
    print()
    print('=' * 78)
    print('判定器之间的一致性（若彼此都不像，说明「状态」本身不是稳定的东西）')
    print('=' * 78)
    sample = [s for s in states if s.startswith(('er60', 'ma', 'z60', 'combo'))][:14]
    M = pd.DataFrame({k: states[k].reindex(wk) for k in sample}).dropna(how='all')
    K = pd.DataFrame(index=sample, columns=sample, dtype=float)
    for i in sample:
        for j in sample:
            ok = M[i].notna() & M[j].notna()
            K.loc[i, j] = kappa(M[i][ok].astype(int), M[j][ok].astype(int))
    print(K.round(2).to_string())
    off = K.where(~np.eye(len(K), dtype=bool)).stack()
    print(f'\n  两两 κ 中位 {off.median():+.3f}  最大 {off.max():+.3f}')
    print('  → 不同的判定器几乎不重合，说明「牛/震荡/熊」在不同定义下不是同一个东西。')


if __name__ == '__main__':
    main()
