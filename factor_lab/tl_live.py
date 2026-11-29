#!/usr/bin/env python3
"""tl_live：把 L2 六簇闸门做成「今天该怎么做」的每日信号

研究结论（tl_layer / tl_eval，2016-01→2026-11）
------------------------------------------------
B1 六簇等权不择时   8.01% / −17.63% / 0.79
L2 + SMA200 闸门    7.88% / −12.64% / 1.065   ← 收益几乎不掉，回撤砍 5pp
L1a 只给 A 股加闸门  7.99% / −12.80% / 0.86    ← 不想配六簇时的简化版

这个脚本不重跑研究，只把已成立的规则变成当日信号：
  每簇等权净值 vs 200 日均线 → 线上满仓、线下空仓
  月末定，月中不动（避免鞭打；研究就是这个口径）

输出
----
  out_tl/live_signal.csv     每簇的净值/均线/偏离/闸门/仓位
  out_tl/live_nav.csv        三个方案的历史净值
  /workspace/timing_live.html 单文件报告，离线可开
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import tl_core as T      # noqa: E402
import tl_layer as L     # noqa: E402

OUT = T.OUT
COST = 5e-4
MIN_AMT = 1e7

CN_NAME = {'cn': 'A 股', 'hk': '港股', 'dm': '发达市场', 'gold': '黄金',
           'bond': '国债', 'cmdty': '商品'}
CN_DESC = {'cn': '宽基 + 行业 + 风格', 'hk': '恒生 / 港股通 / 中概',
           'dm': '纳指 / 标普 / 日经 / 欧洲', 'gold': '黄金 ETF',
           'bond': '国债 / 政金债', 'cmdty': '豆粕 / 有色 / 能化'}


# ------------------------------------------------------------------ 信号
def month_last(dates: pd.DatetimeIndex) -> set:
    s = pd.Series(dates, index=dates)
    return set(s.groupby([dates.year, dates.month]).max().values)


def build_signals(nav: pd.DataFrame, win: int = 200):
    """返回 (ma, beta_strict, beta_half)。

    β 只在月末更新——月中不管净值怎么穿均线都不动，与回测口径一致。
    """
    ma = nav.rolling(win, min_periods=int(win * 0.75)).mean()
    raw = (nav > ma).astype(float).where(ma.notna())
    ml = month_last(nav.index)
    hold = pd.Series(False, index=nav.index)
    hold[[d in ml for d in nav.index]] = True
    beta = raw.where(hold).ffill()
    beta_strict = beta.fillna(0.0)
    beta_half = beta_strict.replace({0.0: 0.5})
    return ma, beta_strict, beta_half, raw


def bt_cluster(nav: pd.DataFrame, beta: pd.DataFrame, cost: float = COST) -> pd.Series:
    """月频调仓、月内权重漂移 —— 与 tl_layer 的引擎口径一致。

    不能图省事写成「每天把权重拉回 β/C」：日频再平衡会在高波动资产上白拿
    再平衡溢价，B1 的回撤会从 −17.6% 变成 −13.8%，跟自己研究的数字对不上。
    实盘也不会天天调。所以这里按月重置权重、月内随价格漂移。
    """
    r = nav.pct_change(fill_method=None).fillna(0.0).to_numpy()
    C = beta.shape[1]
    bt = beta.to_numpy()
    ml = month_last(nav.index)
    is_reb = np.array([d in ml for d in nav.index])
    w = np.zeros(C)
    cash = 1.0
    out = np.empty(len(nav))
    for i in range(len(nav)):
        if is_reb[i]:
            tgt = bt[i] / C
            turn = abs(tgt - w).sum() + abs((1 - tgt.sum()) - cash)
            w, cash = tgt.copy(), 1 - tgt.sum()
        else:
            turn = 0.0
        pnl = float((w * r[i]).sum())
        out[i] = pnl - turn * cost
        # 漂移：持仓随价格变，现金不变
        tot = 1 + pnl
        w = w * (1 + r[i]) / tot
        cash = cash / tot
    return pd.Series((1 + out).cumprod(), index=nav.index)


# ------------------------------------------------------------------ SVG
def spark(nav: pd.Series, ma: pd.Series, beta: pd.Series, w=430, h=150) -> str:
    """净值 + 均线 + 空仓阴影，最近 3 年。"""
    n = min(760, len(nav))
    nv, mv, bt = nav.iloc[-n:], ma.iloc[-n:], beta.iloc[-n:]
    lo = float(np.nanmin([nv.min(), mv.min()]))
    hi = float(np.nanmax([nv.max(), mv.max()]))
    pad = (hi - lo) * 0.12 or 0.01
    lo, hi = lo - pad, hi + pad
    m = dict(l=6, r=34, t=10, b=16)
    iw, ih = w - m['l'] - m['r'], h - m['t'] - m['b']

    def X(i):
        return m['l'] + iw * i / max(n - 1, 1)

    def Y(v):
        return m['t'] + ih * (1 - (v - lo) / (hi - lo))

    out = [f'<svg viewBox="0 0 {w} {h}" width="100%" preserveAspectRatio="none" '
           f'style="display:block">']
    # 空仓区间
    off = bt.fillna(1).values < 0.5
    i = 0
    while i < n:
        if off[i]:
            j = i
            while j < n and off[j]:
                j += 1
            out.append(f'<rect x="{X(i):.1f}" y="{m["t"]}" width="{X(min(j, n - 1)) - X(i):.1f}" '
                       f'height="{ih}" fill="#eceff3"/>')
            i = j
        else:
            i += 1
    # 均线
    pts = [(X(k), Y(v)) for k, v in enumerate(mv.values) if not np.isnan(v)]
    if pts:
        out.append('<polyline fill="none" stroke="#c2c9d1" stroke-width="1.1" '
                   'stroke-dasharray="3,2" points="' +
                   ' '.join(f'{x:.1f},{y:.1f}' for x, y in pts) + '"/>')
    # 净值：持有用红，空仓用深灰（不能用浅灰，否则和均线糊在一起）
    pts = [(X(k), Y(v)) for k, v in enumerate(nv.values) if not np.isnan(v)]
    if pts:
        last = bt.iloc[-1] if len(bt) else 1
        col = '#c0392b' if last >= 0.5 else '#5b6470'
        out.append('<polyline fill="none" stroke="%s" stroke-width="1.7" '
                   'points="%s"/>' % (col, ' '.join(f'{x:.1f},{y:.1f}' for x, y in pts)))
    out.append(f'<line x1="{m["l"]}" y1="{m["t"] + ih}" x2="{w - m["r"]}" '
               f'y2="{m["t"] + ih}" stroke="#d8dde3" stroke-width="0.8"/>')
    out.append(f'<text x="{m["l"]}" y="{h - 3}" font-size="9" fill="#9aa3ad">'
               f'{nv.index[0]:%Y-%m}</text>')
    out.append(f'<text x="{w - m["r"]}" y="{h - 3}" font-size="9" fill="#9aa3ad" '
               f'text-anchor="end">{nv.index[-1]:%Y-%m}</text>')
    out.append('</svg>')
    return ''.join(out)


# ------------------------------------------------------------------ HTML
def render(sig: pd.DataFrame, perf: pd.DataFrame, asof: pd.Timestamp,
           act: list, note_cmdty: str) -> str:
    """sig 的列：簇/代码/净值/均线/偏离/仓位/簇闸门/簇偏离/svg"""
    C = len(sig)
    total = float(sig['仓位'].sum()) / C
    n_on = int((sig['仓位'] > 0.5).sum())

    def card(r):
        on = r['仓位'] > 0.5
        dot = ('<span style="display:inline-block;width:9px;height:9px;border-radius:50%;'
               'background:#c0392b;margin-right:6px"></span>' if on else
               '<span style="display:inline-block;width:9px;height:9px;border-radius:50%;'
               'border:1.6px solid #9aa3ad;margin-right:6px"></span>')
        st = '持有' if on else '空仓'
        dv = r['偏离'] * 100
        conflict = bool(r['簇闸门']) != bool(on)
        mix = (f'<div class="row"><span>簇净值口径</span>'
               f'<b style="color:{"#c0392b" if r["簇闸门"] else "#7b8794"}">'
               f'{"开" if r["簇闸门"] else "关"}{" ★" if conflict else ""}</b></div>')
        return f'''
      <div class="card">
        <div class="hd">{dot}<b>{r['簇']}</b>
          <span class="sub">{r.name}</span></div>
        <div class="big" style="color:{'#c0392b' if dv > 0 else '#2e7d32'}">{dv:+.1f}%<span class="unit"> 距均线</span></div>
        <div class="row"><span>复权净值</span><b>{r['净值']:.3f}</b></div>
        <div class="row"><span>200 日均值</span><b>{r['均线']:.3f}</b></div>
        <div class="row"><span>状态</span><b style="color:{'#c0392b' if on else '#7b8794'}">{st}</b></div>
        {mix}
        <div class="chart">{r['svg']}</div>
      </div>'''

    cards = ''.join(card(r) for _, r in sig.iterrows())

    if act:
        act_html = ''.join(f'<li>{a}</li>' for a in act)
    else:
        act_html = '<li>无变动，维持现有持仓。</li>'

    prow = ''
    for k in perf.index:
        p = perf.loc[k]
        cls = ' class="hl"' if k.startswith('L2') else ''
        prow += (f'<tr{cls}><td>{k}</td><td>{p["年化"]*100:.2f}%</td>'
                 f'<td>{p["最大回撤"]*100:.2f}%</td><td>{p["波动"]*100:.2f}%</td>'
                 f'<td>{p["夏普"]:.3f}</td><td>{p["Calmar"]:.2f}</td></tr>')

    return f'''<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ETF 六簇闸门 · {asof:%Y-%m-%d}</title>
<style>
*{{box-sizing:border-box}}
body{{margin:0;padding:22px 20px 40px;background:#f6f4f0;color:#2c3038;
  font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
  font-size:13px;line-height:1.55;-webkit-font-smoothing:antialiased}}
.wrap{{max-width:980px;margin:0 auto}}
h1{{font-size:19px;margin:0 0 4px;font-weight:650;letter-spacing:-.2px}}
.meta{{color:#8b939e;font-size:11.5px;margin-bottom:18px}}
.hero{{background:#fff;border:1px solid #e3e7ec;border-radius:10px;
  padding:16px 18px;margin-bottom:16px;display:flex;align-items:center;
  justify-content:space-between;flex-wrap:wrap;gap:14px}}
.hero .l{{font-size:11.5px;color:#8b939e;letter-spacing:.3px;margin-bottom:2px}}
.hero .v{{font-size:26px;font-weight:640;letter-spacing:-.5px}}
.hero .v small{{font-size:13px;font-weight:400;color:#8b939e;margin-left:4px}}
.hero .r{{text-align:right;font-size:12px;color:#5c6470;line-height:1.7}}
.grid{{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:18px}}
.card{{background:#fff;border:1px solid #e3e7ec;border-radius:10px;padding:13px 14px 8px}}
.card .hd{{font-size:12.5px;margin-bottom:6px}}
.card .sub{{color:#9aa3ad;font-size:10.5px;margin-left:4px}}
.card .big{{font-size:21px;font-weight:640;letter-spacing:-.4px;margin:2px 0 8px;
  font-variant-numeric:tabular-nums}}
.card .unit{{font-size:10.5px;font-weight:400;color:#9aa3ad;letter-spacing:0}}
.card .row{{display:flex;justify-content:space-between;font-size:11.5px;
  color:#7b838f;padding:1.5px 0}}
.card .row b{{color:#2c3038;font-weight:550;font-variant-numeric:tabular-nums}}
.card .chart{{margin:8px -6px 0;border-top:1px solid #f0f2f5;padding-top:6px}}
h2{{font-size:13.5px;margin:22px 0 9px;font-weight:620}}
h2 span{{color:#9aa3ad;font-weight:400;font-size:11.5px;margin-left:6px}}
ul{{margin:0;padding-left:19px}}
li{{margin:3px 0}}
table{{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e3e7ec;
  border-radius:10px;overflow:hidden;font-size:12px}}
th,td{{padding:7px 11px;text-align:right;border-bottom:1px solid #f0f2f5;
  font-variant-numeric:tabular-nums}}
th:first-child,td:first-child{{text-align:left}}
th{{background:#fafbfc;color:#7b838f;font-weight:550;font-size:11px}}
tr:last-child td{{border-bottom:none}}
tr.hl td{{background:#fdf7f6;font-weight:600}}
.note{{margin-top:16px;padding:13px 15px;background:#fff;border:1px solid #e3e7ec;
  border-radius:10px;font-size:11.5px;color:#5c6470;line-height:1.72}}
.note b{{color:#2c3038}}
.legend{{margin:-6px 0 18px;font-size:11px;color:#9aa3ad;line-height:1.7}}
@media(max-width:760px){{
 .grid{{grid-template-columns:repeat(2,1fr)}}
 body{{padding:16px 13px 32px}}
 .hero .v{{font-size:22px}}
 .hero{{flex-direction:column;align-items:flex-start;gap:8px}}
 .hero .r{{text-align:left}}
 .tblwrap{{overflow-x:auto;-webkit-overflow-scrolling:touch}}
 table{{min-width:520px}}
}}
@media(max-width:560px){{.grid{{grid-template-columns:1fr}}}}
</style></head><body><div class="wrap">
<h1>六簇闸门 · 今日状态</h1>
<div class="meta">数据截至 {asof:%Y-%m-%d}（收盘）　·　规则：每簇只看 200 日均线，线上满仓、线下空仓；<b>月末判一次，月中不动</b>　·　主口径为各簇代表 ETF（卡片右上角代码）</div>

<div class="hero">
  <div>
    <div class="l">建议总仓位</div>
    <div class="v">{total*100:.0f}<small>%　（{n_on} / {C} 簇持有）</small></div>
  </div>
  <div class="r">
    严格 0/1 口径，空出的仓位放货基<br>
    <span style="color:#9aa3ad">半仓兜底：{n_on} 簇满仓 + {C - n_on} 簇半仓 = {(n_on + (C - n_on) * 0.5) / C * 100:.0f}%</span>
  </div>
</div>

<div class="grid">{cards}</div>
<div class="legend"><span style="color:#c0392b">●</span> 持有　<span style="color:#9aa3ad">○</span> 空仓　·　灰底 = 空仓区间　·　虚线 = 200 日均线　·　★ = 该簇「簇净值口径」与「代表 ETF 口径」不一致，以代表 ETF 为准</div>

<h2>今天要动什么<span>若明日为调仓执行日</span></h2>
<ul>{act_html}</ul>

<h2>这套规则的历史表现<span>2016-01 → 2026-11，月频，单边 5bp</span></h2>
<div class="tblwrap">
<table>
<tr><th>方案</th><th>年化</th><th>最大回撤</th><th>波动</th><th>夏普</th><th>Calmar</th></tr>
{prow}
</table>
</div>

<div class="note">
<b>这套信号管什么、不管什么</b>　闸门是<b>资产簇级</b>的：A 股看 510300（沪深300），港股看 159920（恒生指数）。它回答「这个资产类别整体该不该在场」，不回答「哪只行业 ETF 更强」。如果你要买的是某只行业 ETF（港股创新药、半导体、军工），簇闸门只能给大环境，具体那一只还要看它自己的 200 日均线——两者经常不一致，因为行业 ETF 与宽基的相关性只有 0.6~0.8，不是 1。卡片里的「复权净值」以 2013-08 为 1。<br>
<b>为什么主口径是「每簇一只代表」</b>　簇净值是几十只 ETF 等权算出来的，实盘买不了那么多；而且簇内日频等权本身就白拿了再平衡溢价。换成每簇一只代表 ETF 后，回撤反而从 −11.6% 降到 <b>−8.7%</b>，Calmar 从 0.62 到 0.85——更干净，也更可执行。<br>
<b>怎么读这张表</b>　B1 是六簇等权不择时，是公平基准：只要把六个低相关资产簇等权分散，夏普就从 0.38（瞎买所有 ETF）升到 0.83。闸门在此基础上把回撤压掉约 5pp，收益基本不掉。<br>
<b>为什么不是每只 ETF 各自择时</b>　实测 217 只 ETF 的有效独立维度只有 3.3 个（A 股宽基与行业相关 0.96）。逐只择时看似夏普 1.27，但把 β 在同簇内随机打乱后中位仍有 0.97、90 分位 1.25——收益来自总仓位和低波动倾斜，不是「选对了标的」。<br>
<b>为什么不用波动率择时</b>　A 股的波动率与未来收益<b>正相关</b>（与美股相反），按波动率减仓等于在涨得最猛时下车。实测这类信号在 500 次循环移位安慰剂里排 0 分位。<br>
<b>局限</b>　样本 11 年、两次半熊市；40 个配置里挑最优，Bonferroni 校正后 p≈0.4，不显著。IS/OOS 切分（2016-2020 → 2021-2026）未见衰减（1.20 → 1.26）是更强的证据，但仍不足以称为确定。{note_cmdty}
</div>
</div></body></html>'''


# ------------------------------------------------------------------ main
def main():
    book = T.load_book(min_amt=MIN_AMT)
    # 信号从 2013-08 起算（长历史让 MA200 在 2016 前就预热好），
    # 但绩效统计从 2016-01 起 —— 与 tl_layer 同口径，此时五簇才都真有成交。
    dates = book.dates[book.dates >= '2013-08-01']
    nav = L.cluster_nav(book, book.dates).loc[dates]
    nav = nav.dropna(axis=1, how='all')

    ma, beta_s, beta_h, raw = build_signals(nav, 200)
    asof = nav.index[-1]
    BT0 = '2016-01-01'

    # --- 可执行版：每簇只买一只代表 ETF，闸门用该 ETF 自己的 200 日均线
    # 簇净值是几十只等权出来的，实盘买不了；这一版才是「按这个做」的真实结果。
    pr = {}
    for c in nav.columns:
        code = T.L2_PROXY.get(c, (None,))[0]
        if code and code in book.close.columns:
            s = book.close[code].loc[nav.index].dropna()
            if len(s) > 300:
                pr[c] = s / s.iloc[0]
    PRX = pd.DataFrame(pr)
    ma_p, beta_p, _, _ = build_signals(PRX, 200)
    L2p = bt_cluster(PRX, beta_p)   # bt_cluster 内部自己算 pct_change，别重复算

    # --- 当前快照（主口径 = 代表 ETF）
    rows = []
    for c in PRX.columns:
        rows.append(dict(代码=T.L2_PROXY[c][0], 簇=CN_NAME.get(c, c),
                         净值=PRX[c].iloc[-1], 均线=ma_p[c].iloc[-1],
                         偏离=PRX[c].iloc[-1] / ma_p[c].iloc[-1] - 1,
                         仓位=float(beta_p[c].iloc[-1]),
                         簇闸门=bool(beta_s[c].iloc[-1] > 0.5) if c in beta_s else False,
                         svg=spark(PRX[c], ma_p[c], beta_p[c])))
    sig = pd.DataFrame(rows).set_index('代码')
    print('\n=== 当前状态 %s（主口径：代表 ETF）===' % asof.date())
    sh = sig[['簇', '净值', '均线', '偏离', '仓位', '簇闸门']].copy()
    sh['偏离'] = (sh['偏离'] * 100).round(2)
    sh['仓位'] = sh['仓位'].map({1.0: '持有', 0.0: '空仓'})
    sh['簇闸门'] = sh['簇闸门'].map({True: '开', False: '关'})
    print(sh.to_string())

    # --- 方案对照
    one = pd.Series(1.0, index=nav.index)
    B1 = bt_cluster(nav, pd.DataFrame({c: one for c in nav.columns}), 0.0)
    L2 = bt_cluster(nav, beta_s)
    L2h = bt_cluster(nav, beta_h)
    bid = pd.DataFrame({c: one for c in nav.columns})
    L1a = bid.copy()
    L1a['cn'] = beta_s['cn']
    L1a = bt_cluster(nav, L1a)

    NAVS = pd.DataFrame({'B1 六簇等权': B1, 'L2 六簇闸门': L2,
                         'L2 半仓兜底': L2h, 'L1a 只A股闸门': L1a,
                         'L2p 单只代表': L2p})
    NAVS = NAVS.loc[BT0:]
    perf = pd.DataFrame({k: T.perf(T.to_rets(NAVS[k].dropna()))
                         for k in NAVS.columns}).T
    perf = perf[['年化', '最大回撤', '波动', '夏普', 'Calmar']]
    print('\n=== 历史表现 ===')
    print(perf.assign(年化=(perf.年化 * 100).round(2),
                      最大回撤=(perf.最大回撤 * 100).round(2),
                      波动=(perf.波动 * 100).round(2),
                      夏普=perf.夏普.round(3), Calmar=perf.Calmar.round(2)).to_string())

    # --- 行动清单：上一个调仓日的 β vs 今天（主口径）
    ml = sorted(month_last(nav.index))
    prev_reb = [d for d in ml if d < asof]
    act = []
    if prev_reb:
        p = beta_p.loc[prev_reb[-1]]
        t = beta_p.loc[asof]
        d0 = pd.Timestamp(prev_reb[-1])
        for c in PRX.columns:
            if t[c] != p[c]:
                act.append(f'{CN_NAME[c]}（{T.L2_PROXY[c][0]}）：'
                           f'{"加到满仓" if t[c] > p[c] else "清到空仓"}'
                           f'　上次调仓 {d0:%Y-%m-%d} 时为 {p[c]:.0f}')
    print('\n=== 相对上次调仓的变动 ===')
    print('  ' + ('\n  '.join(act) if act else '无'))

    # 商品簇数据不足的提示
    note_cmdty = ''
    if 'cmdty' in PRX.columns:
        first = PRX['cmdty'].first_valid_index()
        if first is not None and first > pd.Timestamp('2016-06-01'):
            note_cmdty = (f'<br><b>商品簇的坑</b>　代表 159985（豆粕）要到 '
                          f'{first:%Y-%m} 才有数据，此前该簇是空仓——'
                          f'这既是真实约束，也顺带压低了早期回撤，读数字时要打点折扣。')

    # --- 落盘
    sig.drop(columns=['svg']).to_csv(OUT / 'live_signal.csv', encoding='utf-8-sig')
    NAVS.to_csv(OUT / 'live_nav.csv', encoding='utf-8-sig')
    perf.to_csv(OUT / 'live_perf.csv', encoding='utf-8-sig')

    html = render(sig, perf, asof, act, note_cmdty)
    p = Path('/workspace/timing_live.html')
    p.write_text(html, encoding='utf-8')
    print(f'\n报告已写 {p}  ({len(html)/1024:.0f} KB)')


if __name__ == '__main__':
    main()
