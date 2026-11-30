"""P7a 条件 β：分状态下，β 分组与动量分组的收益结构。

用户的框架：牛市放大 β（选行业），熊市控回撤。
本脚本先不判状态，用**事后**状态看这个框架的天花板存不存在：
  Q1 牛市月份里，高 β 组是否跑赢低 β 组？
  Q2 熊市月份里，高 β 组是否跌得更多？
  Q3 动量分组是否比 β 分组更好？
  Q4 上行/下行捕获率是多少？
"""
import sys
sys.path.insert(0, '.')
import numpy as np
import pandas as pd
import tl_core as C

START = '2020-01-01'
MIN_AMT = 3e7
NGRP = 5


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
    rt = b.ret(1)
    pool = b.cls[b.cls.isin(['sector', 'style'])].index

    broad = b.cls[b.cls == 'broad'].index
    tb = b.tradable[broad].fillna(False).astype(bool)
    mkt = rt[broad].where(tb).mean(axis=1, skipna=True)
    mkt = mkt.where(tb.sum(axis=1) >= 3)
    mnav = (1 + mkt.fillna(0)).cumprod()

    # β：120 日滚动，对宽基等权
    cov = rt[pool].rolling(120, min_periods=60).cov(mkt)
    var = mkt.rolling(120, min_periods=60).var()
    beta = cov.div(var, axis=0)

    me = [d for d in month_ends(b.dates) if d >= pd.Timestamp(START)]

    recs = []
    for i, t in enumerate(me[:-1]):
        t1 = me[i + 1]
        liq = b.amt_ma.loc[t]
        ok = (liq > MIN_AMT).reindex(pool).fillna(False)
        cs = pool[ok.values]
        if len(cs) < 15:
            continue
        # 去重：同跟踪指数留流动性最好的
        d = pd.DataFrame({'c': cs, 'i': [b.idx.get(x, '') for x in cs],
                          'a': liq[cs].values})
        d = d.sort_values('a', ascending=False).drop_duplicates('i')
        cs = pd.Index(d.c.values)

        bs = beta.loc[t, cs].dropna()
        if len(bs) < 12:
            continue
        cs = bs.index
        # 动量
        px = b.close
        mom20 = (px[cs].loc[t] / px[cs].loc[:t].iloc[-21] - 1)
        mom60 = (px[cs].loc[t] / px[cs].loc[:t].iloc[-61] - 1)
        mom120 = (px[cs].loc[t] / px[cs].loc[:t].iloc[-121] - 1)

        # 下月收益
        seg = px[cs].loc[t:t1]
        if len(seg) < 2:
            continue
        r1 = seg.iloc[-1] / seg.iloc[0] - 1
        # 市场下月收益
        sm = mnav.loc[t:t1]
        mret = sm.iloc[-1] / sm.iloc[0] - 1 if len(sm) > 1 else np.nan
        # 未来 60 日市场收益（判状态用）
        fwd = mnav.loc[t:].iloc[:min(61, len(mnav.loc[t:]))]
        mfwd = fwd.iloc[-1] / fwd.iloc[0] - 1 if len(fwd) > 20 else np.nan

        for name, v in (('beta', bs), ('mom20', mom20.reindex(cs)),
                        ('mom60', mom60.reindex(cs)),
                        ('mom120', mom120.reindex(cs))):
            vv = v.dropna()
            if len(vv) < 12:
                continue
            q = pd.qcut(vv.rank(method='first'), NGRP, labels=False)
            for g in range(NGRP):
                sel = vv.index[q == g]
                recs.append(dict(date=t1, signal=name, grp=g + 1,
                                 n=len(sel), ret=r1[sel].mean(),
                                 sig=v.loc[sel].mean(), mret=mret, mfwd=mfwd))
    R = pd.DataFrame(recs)
    R.to_csv('out_tl/p7a_groups.csv', index=False)
    print(f'观测 {len(R)} 条（{R.date.nunique()} 个月）')

    # ---------- 状态划分（事后）----------
    R['state'] = pd.cut(R.mfwd, [-9, -0.05, 0.05, 9], labels=['熊', '震荡', '牛'])
    print('\n事后状态分布（按月）：')
    st = R.drop_duplicates('date').state.value_counts()
    for k in ['牛', '震荡', '熊']:
        print(f'  {k}: {st.get(k,0)} 个月')

    # ---------- Q1/Q2 状态 × 组别 ----------
    for sig in ('beta', 'mom20', 'mom60', 'mom120'):
        S = R[R.signal == sig]
        print('\n' + '=' * 84)
        print(f'【{sig}】分 5 组的月均收益（%）  粗体=该状态最优')
        print('=' * 84)
        pv = S.pivot_table(index='grp', columns='state', values='ret',
                           aggfunc='mean') * 100
        pv = pv[['牛', '震荡', '熊']]
        cnt = S[S.grp == 1].groupby('state').size()
        hdr = '  '.join(f'{s}({cnt.get(s,0)}月)' for s in ['牛', '震荡', '熊'])
        print(f'  {"组":<4}{hdr}')
        for g in range(1, NGRP + 1):
            row = pv.loc[g]
            cells = []
            for s in ['牛', '震荡', '熊']:
                v = row[s]
                best = (pv[s].idxmax() == g) if s == '牛' else (pv[s].idxmin() == g)
                cells.append(f'{v:+7.2f}' + ('*' if best else ' '))
            print(f'  Q{g:<3}' + '  '.join(cells))
        print(f'  {"均值":<4}' + '  '.join(f'{pv[s].mean():+7.2f} ' for s in ['牛', '震荡', '熊']))
        spread = pv.loc[NGRP] - pv.loc[1]
        print(f'  Q5−Q1:  牛 {spread["牛"]:+.2f}pp   震荡 {spread["震荡"]:+.2f}pp   '
              f'熊 {spread["熊"]:+.2f}pp')

    # ---------- Q4 捕获率 ----------
    print('\n' + '=' * 84)
    print('上行/下行捕获：策略组 vs 宽基（同月）')
    print('=' * 84)
    for sig in ('beta', 'mom60'):
        S = R[R.signal == sig].copy()
        print(f'\n  【{sig}】')
        print(f'  {"组":<5}{"上行月均":>9}{"市场上行":>9}{"上行捕获":>9}'
              f'{"下行月均":>9}{"市场下行":>9}{"下行捕获":>9}{"捕获比":>8}')
        for g in range(1, NGRP + 1):
            x = S[S.grp == g].dropna(subset=['mret'])
            up, dn = x[x.mret > 0], x[x.mret <= 0]
            u = up.ret.mean() * 100
            m_u = up.mret.mean() * 100
            d = dn.ret.mean() * 100
            m_d = dn.mret.mean() * 100
            print(f'  Q{g:<4}{u:>9.2f}{m_u:>9.2f}{u/m_u:>9.2f}'
                  f'{d:>9.2f}{m_d:>9.2f}{d/m_d:>9.2f}'
                  f'{(u/m_u)/abs(d/m_d):>8.2f}')

    # ---------- β 与动量的相关性 ----------
    print('\n' + '=' * 84)
    print('β 与动量是否同一件事（月均截面 rank 相关）')
    print('=' * 84)
    cors = []
    for t in sorted(R.date.unique()):
        x = R[(R.date == t) & (R.signal == 'beta')].set_index('grp').sig
        y = R[(R.date == t) & (R.signal == 'mom60')].set_index('grp').sig
        if len(x) == len(y) == NGRP:
            cors.append(x.corr(y, method='spearman'))
    print(f'  组均值序列的 rank 相关中位 {np.nanmedian(cors):+.3f}')


if __name__ == '__main__':
    main()
