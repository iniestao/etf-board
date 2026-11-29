#!/usr/bin/env python3
"""为什么「一个 20 日动量」做不出来：池子的有效横截面维度

如果 260 只 ETF 实际上只有 6 个独立方向，那"在 260 只里选 8 只"这件事
从数学上就没有横截面可言 —— rank 出来的差异主要是噪声。

顺带看两段贡献全部超额的窗口，持仓到底是什么。
"""
from __future__ import annotations

import sys

import numpy as np
import pandas as pd

sys.path.insert(0, 'factor_lab')
from audit_mom import greedy, prep  # noqa: E402


def eff_dim(C: np.ndarray):
    """参与率 PR = (Σλ)² / Σλ²，等价于「有效独立标的数」。"""
    e = np.linalg.eigvalsh(C)
    e = e[e > 1e-10]
    pr = e.sum() ** 2 / (e ** 2).sum()
    return pr, e[-1] / e.sum(), e[::-1][:5] / e.sum()


def main():
    ps, close = prep(lag=1)

    print('=' * 72)
    print('池子的有效横截面维度（60 日相关系数矩阵，每期独立计算）')
    print('=' * 72)
    print(f'{"期":<12}{"标的数":>7}{"有效维度":>10}{"PC1":>8}{"PC1~3":>10}')
    out = []
    for p in ps:
        C = p['Cm'].to_numpy()
        ok = np.isfinite(C).all(axis=1)
        C = C[ok][:, ok]
        if len(C) < 50:
            continue
        pr, pc1, top = eff_dim(C)
        out.append((p['t'], len(C), pr, pc1, top[:3].sum()))
    D = pd.DataFrame(out, columns=['t', 'n', 'pr', 'pc1', 'pc3'])
    for _, r in D.head(6).iterrows():
        print(f'{str(r.t.date()):<12}{int(r.n):>7}{r.pr:>10.1f}'
              f'{r.pc1*100:>7.0f}%{r.pc3*100:>9.0f}%')
    print(f'{"…":<12}')
    print(f'{"均值":<12}{D.n.mean():>7.0f}{D.pr.mean():>10.1f}'
          f'{D.pc1.mean()*100:>7.0f}%{D.pc3.mean()*100:>9.0f}%')
    print(f'\n  → 平均 {D.n.mean():.0f} 只 ETF，有效独立维度只有 {D.pr.mean():.1f} 个')
    print(f'  → 第一个主成分解释 {D.pc1.mean()*100:.0f}% 的横截面方差')

    print('\n' + '=' * 72)
    print('两段贡献全部超额的窗口，B 的持仓长什么样')
    print('=' * 72)
    import json
    g = json.load(open('factor_lab/idx_groups.json'))
    c2i = {c: k for k, v in g.items() for c in v}

    for lo, hi, tag in (('2024-01-01', '2024-07-01', '2024H1  +13.68pp'),
                        ('2025-07-01', '2026-01-01', '2025H2  +21.77pp'),
                        ('2025-01-01', '2025-07-01', '2025H1   -0.06pp'),
                        ('2024-07-01', '2025-01-01', '2024H2   -7.33pp')):
        pick = [p for p in ps if lo <= str(p['t'].date()) < hi]
        print(f'\n【{tag}】共 {len(pick)} 期')
        for p in pick:
            pk = greedy(p, list(p['sig'].index))
            names = [c2i.get(c, c) for c in pk]
            print(f'  {str(p["t"].date())} '
                  f'{"反转" if p["hv"] else "动量"}  {len(pk)}只  '
                  + ' | '.join(n[:14] for n in names))

    print('\n' + '=' * 72)
    print('B 的持仓在两段窗口之外的「指数重复度」')
    print('=' * 72)
    from collections import Counter
    cnt = Counter()
    for p in ps:
        for c in greedy(p, list(p['sig'].index)):
            cnt[c] += 1
    print(f'  34 期共 {sum(cnt.values())} 个持仓位，涉及 {len(cnt)} 只不同 ETF')
    print(f'  出现最多的 8 只：')
    for c, n in cnt.most_common(8):
        print(f'    {c}  {c2i.get(c, "(无映射)")[:22]:<24} {n} 次 / 34 期')


if __name__ == '__main__':
    main()
