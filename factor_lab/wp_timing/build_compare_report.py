"""自编微盘 400 vs 万得微盘股指数（8841431.WI）· 对比细节报告
产出：/workspace/自编微盘400_vs_万得微盘_对比细节.html（单文件，内嵌 ECharts）
数据：wp_timing/wp_kline.csv、wp_timing/panel.csv、stock_meta.csv
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).parent
LAB = HERE.parent
OUT = Path('/workspace/自编微盘400_vs_万得微盘_对比细节.html')

d = pd.read_csv(HERE / 'wp_kline.csv', parse_dates=['date']).set_index('date')
p = pd.read_csv(HERE / 'panel.csv', parse_dates=['date']).set_index('date')
x = pd.DataFrame({'r': d['ret'], 'w': p['ret'].reindex(d.index)}).dropna()

# ---------------- 统计函数 ----------------
def stats(s):
    n = len(s)
    cum = (1 + s).prod() - 1
    ann = (1 + cum) ** (244 / n) - 1
    vol = s.std(ddof=1) * np.sqrt(244)
    sharpe = s.mean() / s.std(ddof=1) * np.sqrt(244)
    dn = s[s < 0].std(ddof=1) * np.sqrt(244)
    lvl = (1 + s).cumprod()
    dd = lvl / lvl.cummax() - 1
    mdd = dd.min(); tr = dd.idxmin(); pk = lvl[:tr].idxmax()
    return dict(n=n, cum=cum, ann=ann, vol=vol, sharpe=sharpe,
                sortino=s.mean() * 244 / dn if dn > 0 else np.nan,
                mdd=mdd, pk=pk, tr=tr, calmar=ann / abs(mdd),
                best=s.max(), best_d=s.idxmax(), worst=s.min(), worst_d=s.idxmin(),
                win=(s > 0).mean(), skew=s.skew(), kurt=s.kurt())

A, B = stats(x.r), stats(x.w)
ex = x.r - x.w
corr = x.r.corr(x.w)
beta = np.cov(x.r, x.w)[0, 1] / np.var(x.w, ddof=1)
te = ex.std(ddof=1) * np.sqrt(244)
ir = ex.mean() / ex.std(ddof=1) * np.sqrt(244)
up, dn = x[x.w > 0], x[x.w < 0]

# ---------------- 年度 ----------------
x['y'] = x.index.year
rows = []
for y, g in x.groupby('y'):
    if len(g) < 100 and y == 2016:
        continue
    a, b = stats(g.r), stats(g.w)
    m = pd.DataFrame({'r': (1 + g.r).resample('ME').prod() - 1,
                      'w': (1 + g.w).resample('ME').prod() - 1})
    md = (m.r - m.w) * 100
    rows.append(dict(y=y, rs=a['cum'], rw=b['cum'], diff=(a['cum'] - b['cum']) * 100,
                     logc=(np.log1p(g.r).sum() - np.log1p(g.w).sum()) * 100,
                     vol_s=a['vol'], vol_w=b['vol'], mdd_s=a['mdd'], mdd_w=b['mdd'],
                     corr=g.r.corr(g.w), win_m=int((md > 0).sum()), n_m=len(md),
                     n=len(g), partial=(y == 2026)))
tot_log = sum(r['logc'] for r in rows)

# ---------------- 月度 / 季度 ----------------
mq = pd.DataFrame({'r': (1 + x.r).resample('ME').prod() - 1,
                   'w': (1 + x.w).resample('ME').prod() - 1})
mq['d'] = (mq.r - mq.w) * 100
qq = pd.DataFrame({'r': (1 + x.r).resample('QE').prod() - 1,
                   'w': (1 + x.w).resample('QE').prod() - 1})
qq['d'] = (qq.r - qq.w) * 100
full_m = mq.loc['2017-01-01':'2026-11-30']

r1 = (1 + x.r).rolling(244).apply(np.prod, raw=True)
w1 = (1 + x.w).rolling(244).apply(np.prod, raw=True)
roll1 = (r1 / w1 - 1).dropna()
r3 = (1 + x.r).rolling(732).apply(np.prod, raw=True)
w3 = (1 + x.w).rolling(732).apply(np.prod, raw=True)
roll3 = (r3 / w3 - 1).dropna()

# ---------------- 回撤区间 ----------------
def episodes(s, topn=4):
    lvl = (1 + s).cumprod(); dd = lvl / lvl.cummax() - 1
    below = dd < 0
    grp = below.ne(below.shift()).cumsum()
    eps = []
    for _, g in dd.groupby(grp):
        if g.iloc[0] >= 0:
            continue
        tr = g.idxmin(); pk = lvl[:tr].idxmax()
        eps.append((pk, tr, g.min(), (tr - pk).days))
    return sorted(eps, key=lambda t: t[2])[:topn]

eps_s, eps_w = episodes(x.r), episodes(x.w)

# ---------------- 口径（成分） ----------------
meta = pd.read_csv(LAB / 'stock_meta.csv', dtype={'code': str})
meta = meta[~meta.code.str.startswith('920')].copy()
meta['mcap亿'] = meta.mktcap_wan / 1e4
import sqlite3
con = sqlite3.connect(LAB / 'stocks.db')
have = set(pd.read_sql('select distinct code from daily', con)['code']); con.close()
meta['in_db'] = meta.code.isin(have)
n_meta, n_db = len(meta), int(meta.in_db.sum())
thr = meta[meta.in_db].nsmallest(400, 'mcap亿').mcap亿.iloc[-1]
full400 = meta.nsmallest(400, 'mcap亿')
ours400 = meta[meta.in_db].nsmallest(400, 'mcap亿')
overlap = len(set(full400.code) & set(ours400.code))
miss_small = int((meta[~meta.in_db].mcap亿 <= thr).sum())
st_now = int(ours400.name.str.contains('ST', na=False).sum())

mk = np.load(HERE / 'member_mask.npz', allow_pickle=True)
M = mk['member']; dates = pd.to_datetime(mk['dates'])
chg = (M[1:] != M[:-1]).sum(1) / 2
avg_chg = chg[dates[1:] >= pd.Timestamp('2017-01-01')].mean()

# ---------------- 图数据 ----------------
ds = d.index.strftime('%Y-%m-%d').tolist()
nav_s = (d.close / d.close.iloc[0] * 1000).round(1).tolist()
nav_w = (p.close.reindex(d.index) / p.close.iloc[0] * 1000).round(1).tolist()
dd_s = ((d.close / d.close.cummax() - 1) * 100).round(2).tolist()
dd_w = ((p.close / p.close.cummax() - 1) * 100).round(2).tolist()
years = [str(r['y']) for r in rows]
ydiff = [round(r['diff'], 1) for r in rows]
roll1_d = roll1.index.strftime('%Y-%m-%d').tolist()
roll1_v = (roll1 * 100).round(2).tolist()


def pct(v, nd=1):
    return f'{v * 100:.{nd}f}%'


def signed(v, nd=1):
    return f'{"+" if v >= 0 else "−"}{abs(v):.{nd}f}'


# ---------------- 指标表 ----------------
ind_rows = [
    ('区间', f'{x.index[0].date()} → {x.index[-1].date()}（{len(x):,} 个交易日）', ''),
    ('累计收益', f'+{A["cum"]*100:.1f}%', f'+{B["cum"]*100:.1f}%'),
    ('年化收益', pct(A['ann']), pct(B['ann'])),
    ('年化波动', pct(A['vol']), pct(B['vol'])),
    ('夏普（rf=0）', f'{A["sharpe"]:.2f}', f'{B["sharpe"]:.2f}'),
    ('索提诺', f'{A["sortino"]:.2f}', f'{B["sortino"]:.2f}'),
    ('最大回撤', pct(A['mdd']), pct(B['mdd'])),
    ('最大回撤区间', f'{A["pk"].date()} → {A["tr"].date()}', f'{B["pk"].date()} → {B["tr"].date()}'),
    ('Calmar', f'{A["calmar"]:.2f}', f'{B["calmar"]:.2f}'),
    ('最好单日', f'{pct(A["best"],2)}（{A["best_d"].date()}）', f'{pct(B["best"],2)}（{B["best_d"].date()}）'),
    ('最差单日', f'{pct(A["worst"],2)}（{A["worst_d"].date()}）', f'{pct(B["worst"],2)}（{B["worst_d"].date()}）'),
    ('日胜率', pct(A['win']), pct(B['win'])),
    ('偏度 / 峰度', f'{A["skew"]:.2f} / {A["kurt"]:.2f}', f'{B["skew"]:.2f} / {B["kurt"]:.2f}'),
]
ind_html = '\n'.join(f'<tr><td>{k}</td><td>{v}</td><td>{w}</td></tr>' for k, v, w in ind_rows)

# 相关/捕获等
rel_rows = [
    ('日收益相关', f'{corr:.4f}', '—'),
    ('Beta（对万得）', f'{beta:.3f}', '1.000'),
    ('年跟踪误差', f'{te*100:.2f}%', '—'),
    ('信息比率', f'{ir:.2f}', '—'),
    ('上行捕获', f'{up.r.mean()/up.w.mean():.3f}', '1.000'),
    ('下行捕获', f'{dn.r.mean()/dn.w.mean():.3f}', '1.000'),
    ('上涨日跑赢比例', pct((up.r > up.w).mean()), '—'),
    ('下跌日跑赢比例', pct((dn.r > dn.w).mean()), '—'),
    ('日均 |差|', f'{(ex.abs().mean())*100:.3f}%', '—'),
    ('差 >1% 的天数', f'{int((ex.abs()>0.01).sum())} / {len(ex)}', '—'),
]
rel_html = '\n'.join(f'<tr><td>{k}</td><td>{v}</td><td>{w}</td></tr>' for k, v, w in rel_rows)

# ---------------- 年度表 ----------------
year_html = []
for r in rows:
    yl = f'{r["y"]}*' if r['partial'] else f'{r["y"]}'
    cls = 'ok' if r['diff'] >= 0 else 'bad'
    year_html.append(
        f"<tr><td>{yl}</td><td>{r['rs']*100:.1f}%</td><td>{r['rw']*100:.1f}%</td>"
        f"<td class='{cls}'>{signed(r['diff'])}pp</td><td>{signed(r['logc'])}pp</td>"
        f"<td>{r['vol_s']*100:.1f}% / {r['vol_w']*100:.1f}%</td>"
        f"<td>{r['mdd_s']*100:.1f}% / {r['mdd_w']*100:.1f}%</td>"
        f"<td>{r['corr']:.3f}</td><td>{r['win_m']}/{r['n_m']}</td></tr>")
year_html = '\n'.join(year_html)

# ---------------- 回撤表 ----------------
def ep_html(eps):
    return '\n'.join(
        f'<tr><td>{a.date()} → {b.date()}</td><td>{c*100:.1f}%</td><td>{d} 天</td></tr>'
        for a, b, c, d in eps)

# ---------------- 滚动/胜率 ----------------
roll_html = f"""
<tr><td>季度胜率</td><td>{int((qq.d>0).sum())} / {len(qq)}（{(qq.d>0).mean()*100:.1f}%）</td><td>平均 {signed(qq.d.mean(),2)}pp</td><td>最好 {signed(qq.d.max(),2)}pp<br>最差 {signed(qq.d.min(),2)}pp</td></tr>
<tr><td>月度胜率</td><td>{int((mq.d>0).sum())} / {len(mq)}（{(mq.d>0).mean()*100:.1f}%）</td><td>平均 {signed(mq.d.mean(),2)}pp</td><td>最好 {signed(mq.d.max(),2)}pp（2024-02）<br>最差 {signed(mq.d.min(),2)}pp（2023-07）</td></tr>
<tr><td>滚动 1 年超额</td><td>为正 {((roll1>0).mean()*100):.1f}%</td><td>中位 {signed(roll1.median()*100,2)}%</td><td>最好 {signed(roll1.max()*100,2)}%（2021-01-13）<br>最差 {signed(roll1.min()*100,2)}%（2026-04-30）</td></tr>
<tr><td>滚动 3 年超额</td><td>为正 {((roll3>0).mean()*100):.1f}%</td><td>中位 {signed(roll3.median()*100,2)}%</td><td>最好 {signed(roll3.max()*100,2)}%（2022-07-21）<br>最差 {signed(roll3.min()*100,2)}%（2026-05-18）</td></tr>
"""

# ---------------- 拼 HTML ----------------
tpl = (HERE / 'compare_report_tpl.html').read_text(encoding='utf-8')
echarts = (HERE / 'echarts.min.js').read_text(encoding='utf-8')
repl = {
    '__IND__': ind_html,
    '__REL__': rel_html,
    '__YEAR__': year_html,
    '__EPS_S__': ep_html(eps_s),
    '__EPS_W__': ep_html(eps_w),
    '__ROLL__': roll_html,
    '__TOTLOG__': f'{tot_log:.1f}',
    '__N__': f'{len(x):,}',
    '__ECHARTS__': echarts,
    '__DATA__': json.dumps({
        'ds': ds, 'nav_s': nav_s, 'nav_w': nav_w,
        'dd_s': dd_s, 'dd_w': dd_w,
        'years': years, 'ydiff': ydiff,
        'roll1_d': roll1_d, 'roll1_v': roll1_v,
    }, ensure_ascii=False, separators=(',', ':')),
    '__META_S__': f'{n_meta - n_db}/{n_meta}',
    '__THR__': f'{thr:.1f}',
    '__MISS_SMALL__': f'{miss_small}',
    '__OVERLAP__': f'{overlap}',
    '__ST__': f'{st_now}',
    '__CHG__': f'{avg_chg:.1f}',
}
html = tpl
for k, v in repl.items():
    html = html.replace(k, v)
OUT.write_text(html, encoding='utf-8')
print('written', OUT, len(html))
