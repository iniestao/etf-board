"""P7d 动量窗口与参数扫描 + 波动率目标 + 持仓集中度。

核心怀疑：动量20 的 18.52% 是不是孤立好点？
若 10/40/60 日都差，就是过拟合；若呈连续衰减，才是真规律。
"""
import sys
sys.path.insert(0, '.')
import numpy as np
import pandas as pd
import tl_core as C

START = '2020-01-01'
MIN_AMT = 3e7


def month_ends(dates):
    s = pd.Series(dates, index=dates)
    return list(s.groupby([dates.year, dates.month]).last().values)


def perf(nav):
    r = nav.pct_change(fill_method=None).fillna(0.0)
    ann = nav.iloc[-1] ** (252 / len(r)) - 1
    vol = r.std() * np.sqrt(252)
    dd = (nav / nav.cummax() - 1).min()
    return dict(ann=ann, dd=dd, vol=vol,
                sharpe=(ann - C.CASH_YIELD) / vol if vol > 0 else np.nan,
                calmar=ann / abs(dd) if dd < 0 else np.nan)


def main():
    b = C.load_book('2019-01-01')
    px, rt = b.close, b.ret(1)
    pool = b.cls[b.cls.isin(['sector', 'style'])].index
    broad = b.cls[b.cls == 'broad'].index
    tb = b.tradable[broad].fillna(False).astype(bool)
    mkt = rt[broad].where(tb).mean(axis=1, skipna=True).where(tb.sum(axis=1) >= 3)
    mnav = (1 + mkt.fillna(0)).cumprod()

    me = [d for d in month_ends(b.dates) if d >= pd.Timestamp(START)]
    dates = px.loc[START:].index
    ma = {w: mnav.rolling(w, min_periods=w // 2).mean() for w in (120, 200, 250)}

    # 每月末的候选池与各窗口动量
    snap = {}
    for t in me:
        liq = b.amt_ma.loc[t]
        cs = pool[(liq > MIN_AMT).reindex(pool).fillna(False).values]
        if len(cs) < 15:
            continue
        d = pd.DataFrame({'c': cs, 'i': [b.idx.get(x, '') for x in cs],
                          'a': liq[cs].values})
        d = d.sort_values('a', ascending=False).drop_duplicates('i')
        cs = pd.Index(d.c.values)
        h = px[cs].loc[:t]
        m = {}
        for w in (5, 10, 20, 40, 60, 120):
            m[w] = (h.iloc[-1] / h.iloc[-min(w + 1, len(h))] - 1) if len(h) > w else \
                pd.Series(np.nan, index=h.columns)
        snap[t] = dict(mom=m, all=cs,
                       sec=pd.Series([b.idx.get(x, '') for x in cs], index=cs))
    # 给每只 ETF 一个粗行业标签（用跟踪指数前两字做近似）
    for t, s in snap.items():
        s['tag'] = pd.Series([str(b.idx.get(x, ''))[:4] for x in s['all']], index=s['all'])

    def run(w=20, n=8, maw=200, vt=None, maxlev=1.0):
        cur = pd.Series(dtype=float)
        nav, hold = [], []
        for d in dates:
            if d in snap:
                s = snap[d]
                on = bool(mnav.loc[d] > ma[maw].loc[d]) if pd.notna(ma[maw].loc[d]) else False
                if on:
                    v = s['mom'][w].dropna()
                    codes = list(v.nlargest(n).index)
                    lev = 1.0
                    if vt and codes:
                        h = rt[codes].loc[:d].iloc[-60:]
                        rv = float(h.mean(axis=1).std() * np.sqrt(252)) if len(h) > 20 else 0.0
                        if rv > 1e-6:
                            lev = min(maxlev, max(0.2, vt / rv))
                    cur = pd.Series(lev / len(codes), index=codes) \
                        if codes else pd.Series(dtype=float)
                    hold.append((d, codes))
                else:
                    cur = pd.Series(dtype=float)
                    hold.append((d, []))
            if len(cur) == 0:
                nav.append(nav[-1] if nav else 1.0)
                continue
            r = rt.loc[d, cur.index].fillna(0.0)
            pnl = float((cur * r).sum())
            nav.append((nav[-1] if nav else 1.0) * (1 + pnl))
            tot = 1 + pnl
            cur = cur * (1 + r) / tot if tot > 0 else cur
        N = pd.Series(nav, index=dates)
        return N, hold

    print('=' * 92)
    print('① 动量窗口扫描（N=8, MA200, 满仓）')
    print('=' * 92)
    print(f'  {"窗口":<8}{"年化":>9}{"回撤":>9}{"夏普":>8}{"Calmar":>9}')
    for w in (5, 10, 20, 40, 60, 120):
        N, _ = run(w=w)
        q = perf(N)
        print(f'  {w:<8}{q["ann"]:>9.2%}{q["dd"]:>9.2%}{q["sharpe"]:>8.2f}{q["calmar"]:>9.3f}')

    print('\n' + '=' * 92)
    print('② N 与均线（用动量20）')
    print('=' * 92)
    print(f'  {"N":<4}{"MA120":>22}{"MA200":>22}{"MA250":>22}')
    print(f'  {"":<4}{"年化/回撤/Calmar":>22}{"年化/回撤/Calmar":>22}{"年化/回撤/Calmar":>22}')
    for n in (3, 5, 8, 15, 25):
        cells = []
        for maw in (120, 200, 250):
            N, _ = run(w=20, n=n, maw=maw)
            q = perf(N)
            cells.append(f'{q["ann"]:6.2%}/{q["dd"]:7.2%}/{q["calmar"]:5.3f}')
        print(f'  {n:<4}' + ''.join(f'{c:>22}' for c in cells))

    print('\n' + '=' * 92)
    print('③ 波动率目标（动量20, N=8, MA200）')
    print('=' * 92)
    print(f'  {"目标波动":<12}{"年化":>9}{"回撤":>9}{"实现波动":>10}{"夏普":>8}{"Calmar":>9}')
    for vt in (None, 0.10, 0.15, 0.20, 0.25, 0.30):
        N, _ = run(vt=vt)
        q = perf(N)
        print(f'  {("不设" if vt is None else f"{vt:.0%}"):<12}{q["ann"]:>9.2%}'
              f'{q["dd"]:>9.2%}{q["vol"]:>10.2%}{q["sharpe"]:>8.2f}{q["calmar"]:>9.3f}')

    # ④ 持仓集中度
    print('\n' + '=' * 92)
    print('④ 持仓集中度：8 只里有几个不同行业（用跟踪指数前 4 字近似）')
    print('=' * 92)
    _, hold = run(w=20, n=8)
    cnt = []
    for d, codes in hold:
        if not codes:
            continue
        s = snap.get(d)
        tags = [s['tag'].get(c, '') for c in codes] if s is not None else []
        cnt.append(len(set(tags)))
    cnt = pd.Series(cnt)
    print(f'  平均不同行业数 {cnt.mean():.1f} / 8')
    print(f'  分布: ' + '  '.join(f'{k}个:{v}' for k, v in cnt.value_counts().sort_index().items()))
    print(f'  只有 1~2 个行业的时间占比 {(cnt<=2).mean():.0%}')

    # ⑤ 起点敏感性
    print('\n' + '=' * 92)
    print('⑤ 起点敏感性（动量20, N=8, MA200）')
    print('=' * 92)
    for s0 in ('2020-01-01', '2021-01-01', '2022-01-01', '2023-01-01'):
        N, _ = run(w=20, n=8)
        seg = N.loc[s0:]
        if len(seg) < 100:
            continue
        q = perf(seg / seg.iloc[0])
        print(f'  起 {s0}  {q["ann"]:7.2%} / {q["dd"]:7.2%} / 夏普 {q["sharpe"]:.2f} / '
              f'Calmar {q["calmar"]:.3f}')


if __name__ == '__main__':
    main()
