#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成《华福微盘择时复现与当前判断》单文件 HTML 报告"""
from __future__ import annotations

import numpy as np
import pandas as pd

import sprint_huafu as H
from pathlib import Path

HERE = Path(__file__).parent
OUT = Path('/workspace/华福微盘择时_复现与当前判断.html')


def pct(x, d=1):
    return f'{x * 100:.{d}f}%'


def main():
    d = pd.read_csv(HERE / 'huafu_signals.csv', parse_dates=['date']).set_index('date')

    # ---------- 校准指标 ----------
    bt_ma, _ = H.run_backtest(d, '2016-12-28', '2026-06-30', use_bottom=False, use_top=False)
    p_ma = H.perf(bt_ma['nav'])
    bt_comp, ev = H.run_backtest(d, '2016-12-28', '2026-06-30')
    p_comp = H.perf(bt_comp['nav'])
    bt_comp0720, _ = H.run_backtest(d, '2016-12-28', '2026-07-20')
    p_comp0720 = H.perf(bt_comp0720['nav'])
    bt_now, ev_now = H.run_backtest(d, '2016-12-28', '2026-12-28')
    p_now = H.perf(bt_now['nav'])
    ev_b, wins_b, pf_b = H.bottom_stats(d)

    # BH 与 BH+top
    x = d.loc['2016-12-28':'2026-06-30']
    r = x['close'].pct_change().fillna(0).to_numpy()
    T = len(x)
    bh = pd.Series(np.cumprod(1 + np.r_[0, r[1:]]), index=x.index)
    p_bh = H.perf(bh)
    tt = x['top_trigger'].to_numpy()
    pos = np.ones(T)
    tu = -1
    nev = 0
    for t in range(T):
        if t <= tu:
            pos[t] = 0
            continue
        if tt[t]:
            tu = t + 9
            pos[t] = 0
            nev += 1
    pnl = np.r_[0, pos[:-1] * r[1:]]
    pnl -= np.r_[0, np.abs(np.diff(pos))] * 0.001
    p_bhtop = H.perf(pd.Series(np.cumprod(1 + pnl), index=x.index))

    # ---------- 当前值 ----------
    last = d.loc['2026-12-25']          # 资金/扩散最后一根
    now = d.loc['2026-12-28']           # 指数最后一根
    close = now['close']
    ma15 = now['ma15']
    ma20 = now['ma20']
    dd60 = now['dd60']
    dev20 = now['dev20']
    rsi7 = now['rsi7']
    fb2d = last['fb_2d']
    fbimp = last['fb_imp']
    mnr2d = last['mnr_2d']
    fb = last['flow_breadth']
    mnr = last['main_net_ratio']
    diff = last['diffusion']
    diffmax = last['diff_max20']
    diffchg = last['diff_chg5']
    confirm_high = now['confirm_high']
    style = d['style_ma5'].dropna().iloc[-1]
    style_date = d['style_ma5'].dropna().index[-1]
    crisis_dd = d['close'].rolling(60).max().iloc[-1] * 0.65
    crisis_dev = ma20 * 0.80
    # 868008 交叉验证
    w8 = pd.read_csv(HERE / 'wind_868008_1y.csv', parse_dates=['date']).set_index('date')
    c8 = w8['close']
    ma15_8 = c8.rolling(15).mean().iloc[-1]
    ma20_8 = c8.rolling(20).mean().iloc[-1]
    dd60_8 = (c8 / c8.rolling(60).max() - 1).iloc[-1]
    dev20_8 = (c8 / c8.rolling(20).mean() - 1).iloc[-1]
    d8 = c8.diff()
    up8 = d8.clip(lower=0).ewm(alpha=1 / 7, adjust=False).mean()
    dn8 = (-d8.clip(upper=0)).ewm(alpha=1 / 7, adjust=False).mean()
    rsi8 = (100 - 100 / (1 + up8 / dn8)).iloc[-1]
    close8 = c8.iloc[-1]

    # ---------- 2026 信号事件 ----------
    ev26 = [(pd.Timestamp(a), k) for a, k in ev_now if a.year == 2026]
    ev26_txt = '、'.join(f"{a.strftime('%m-%d')}{'顶部' if k == 'top' else ('危机底' if k == 'crisis' else '底部')}" for a, k in ev26)

    # ---------- SVG 图 ----------
    ch = d.loc['2026-06-01':]
    n = len(ch)
    xs = np.linspace(0, 1, n)

    def poly(vals, top, h, vmin, vmax, color, width=2.0):
        arr = np.asarray(vals, float)
        seg = []
        cur = []
        for i, v in enumerate(arr):
            if np.isnan(v):
                if cur:
                    seg.append(cur)
                    cur = []
                continue
            x = 60 + xs[i] * (1100 - 80)
            y = top + h - (v - vmin) / (vmax - vmin) * h
            cur.append(f'{x:.1f},{y:.1f}')
        if cur:
            seg.append(cur)
        return ' '.join(f'<polyline fill="none" stroke="{color}" stroke-width="{width}" points="{" ".join(s)}"/>' for s in seg if len(s) > 1)

    def y_of(v, top, h, vmin, vmax):
        return top + h - (v - vmin) / (vmax - vmin) * h

    def x_of(dt):
        i = ch.index.get_indexer([dt])[0]
        return 60 + xs[i] * 1020

    svg = []
    # panel1 price
    p1_top, p1_h, p1_min, p1_max = 20, 210, 440000, 690000
    svg.append(poly(ch['close'], p1_top, p1_h, p1_min, p1_max, '#2563eb', 2.2))
    svg.append(poly(ch['ma15'], p1_top, p1_h, p1_min, p1_max, '#f59e0b', 2.0))
    for g in (450000, 500000, 550000, 600000, 650000):
        y = y_of(g, p1_top, p1_h, p1_min, p1_max)
        svg.append(f'<line x1="60" y1="{y:.1f}" x2="1080" y2="{y:.1f}" stroke="#e5e7eb" stroke-width="1"/>')
        svg.append(f'<text x="54" y="{y + 4:.1f}" text-anchor="end" font-size="11" fill="#6b7280">{g // 10000}万</text>')
    for a, k in ev26:
        if a < ch.index[0]:
            continue
        x = x_of(a)
        if k == 'top':
            svg.append(f'<path d="M{x:.1f},{y_of(ch.loc[a, "high"], p1_top, p1_h, p1_min, p1_max) - 6:.1f} l6,10 l-12,0 z" fill="#dc2626"/>')
        else:
            svg.append(f'<path d="M{x:.1f},{y_of(ch.loc[a, "low"], p1_top, p1_h, p1_min, p1_max) + 6:.1f} l6,-10 l-12,0 z" fill="#16a34a"/>')
    svg.append(f'<text x="60" y="14" font-size="12" fill="#374151">8841431.WI 收盘（蓝）与 MA15（橙）｜▲绿=底部信号 ▼红=顶部信号</text>')
    # panel2 breadth
    p2_top, p2_h = 285, 180
    svg.append(poly(ch['diffusion'], p2_top, p2_h, 0, 1.0, '#7c3aed', 2.0))
    svg.append(poly(ch['flow_breadth'], p2_top, p2_h, 0, 1.0, '#0891b2', 1.6))
    for g, lab in ((0.85, '扩散 0.85'), (0.55, '资金广度 55%')):
        y = y_of(g, p2_top, p2_h, 0, 1.0)
        svg.append(f'<line x1="60" y1="{y:.1f}" x2="1080" y2="{y:.1f}" stroke="#dc2626" stroke-width="1" stroke-dasharray="5 4"/>')
        svg.append(f'<text x="1084" y="{y + 4:.1f}" font-size="10" fill="#dc2626">{lab}</text>')
    svg.append(f'<text x="60" y="279" font-size="12" fill="#374151">扩散指数（紫，20日收益&gt;0占比）与资金流广度（青）</text>')
    for i in range(0, n, max(1, n // 7)):
        dt = ch.index[i]
        x = 60 + xs[i] * 1020
        svg.append(f'<text x="{x:.1f}" y="486" text-anchor="middle" font-size="10" fill="#6b7280">{dt.strftime("%m-%d")}</text>')
    svg.append('</svg>')
    svg_html = '<svg viewBox="0 0 1150 500" width="100%" xmlns="http://www.w3.org/2000/svg">' + ''.join(svg)

    # ---------- HTML ----------
    def row(label, report, ours, note=''):
        return f'<tr><td>{label}</td><td class="num">{report}</td><td class="num strong">{ours}</td><td class="note">{note}</td></tr>'

    html = f'''<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>华福微盘择时研报 · 复现与当前判断</title>
<style>
:root{{--ink:#111827;--muted:#6b7280;--line:#e5e7eb;--bg:#f6f7f9;--card:#fff;--blue:#2563eb;--red:#dc2626;--green:#16a34a;--amber:#b45309;}}
*{{box-sizing:border-box}}
body{{margin:0;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;font-size:14px;line-height:1.65}}
.wrap{{max-width:1120px;margin:0 auto;padding:28px 22px 60px}}
h1{{font-size:26px;line-height:1.35;margin:0 0 6px}}
h2{{font-size:18px;margin:34px 0 12px;padding-left:10px;border-left:4px solid var(--blue)}}
h3{{font-size:15px;margin:18px 0 8px}}
.sub{{color:var(--muted);font-size:13px}}
.card{{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px 20px;margin:14px 0;box-shadow:0 1px 2px rgba(0,0,0,.03)}}
.verdict{{border-left:5px solid var(--green);}}
.verdict .big{{font-size:22px;font-weight:700;color:var(--green);margin-bottom:6px}}
.verdict .warn{{color:var(--red);font-weight:600}}
.grid{{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:12px 0}}
.kpi{{background:#fff;border:1px solid var(--line);border-radius:8px;padding:10px 12px}}
.kpi .k{{font-size:11px;color:var(--muted)}}
.kpi .v{{font-size:18px;font-weight:700;margin-top:2px}}
.kpi .g{{font-size:11px;color:var(--muted)}}
table{{width:100%;border-collapse:collapse;background:#fff;border:1px solid var(--line);border-radius:8px;overflow:hidden;font-size:13px}}
th,td{{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}}
th{{background:#f3f4f6;font-weight:600;font-size:12px;color:#374151}}
tr:last-child td{{border-bottom:0}}
td.num{{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}}
td.strong{{font-weight:700}}
td.note{{color:var(--muted);font-size:12px}}
table.calib{{table-layout:fixed}}
table.calib td, table.calib th{{word-break:break-word;vertical-align:top}}
table.calib td.num{{white-space:normal}}
.ok{{color:var(--green);font-weight:700}}
.no{{color:var(--red);font-weight:700}}
.warnrow{{background:#fff7ed}}
.tag{{display:inline-block;padding:1px 7px;border-radius:99px;font-size:11px;font-weight:600}}
.tag.red{{background:#fee2e2;color:#991b1b}}
.tag.green{{background:#dcfce7;color:#166534}}
.tag.gray{{background:#e5e7eb;color:#374151}}
ul{{margin:6px 0 6px 20px;padding:0}}
li{{margin:4px 0}}
.small{{font-size:12px;color:var(--muted)}}
.two{{display:grid;grid-template-columns:1fr 1fr;gap:14px}}
.foot{{margin-top:26px;color:var(--muted);font-size:12px;border-top:1px solid var(--line);padding-top:12px}}
code{{background:#f3f4f6;padding:1px 5px;border-radius:4px;font-size:12px}}
@media(max-width:820px){{.grid{{grid-template-columns:repeat(2,1fr)}}.two{{grid-template-columns:1fr}}}}
</style></head><body><div class="wrap">

<h1>华福「微盘股择时」研报复现与当前判断</h1>
<div class="sub">研报：华福证券《有效识别顶部风险&amp;底部机遇的增强策略：微盘股择时》（2026-08-11）｜数据截至 2026-12-28 收盘｜标的：万得微盘股日频等权指数 8841431.WI（附 868008.WI 交叉验证）</div>

<div class="card verdict">
  <div class="big">当前状态：空仓 / 防守，不是买点</div>
  <div>① 12-23 收盘 525,077 跌破 MA15（535,622），趋势锚转空；② 12-25 触发<b>顶部锁定</b>信号 → 强制空仓 10 个交易日，约至 2027-01-08，期间忽略其他信号，1/11 起重新评估；③ <b>底部未触发</b>：超跌三件套已经满足（60日回撤 −24.4%、MA20 偏离 −7.6%、RSI7 26.2，且 10 日超跌记忆有效），但<span class="warn">资金条件严重不合格</span>——资金流广度 2 日均值仅 <b>11.5%</b>（门槛 55%），主力净流入率 2 日均值 <b>−13.95%</b>（门槛 &gt;0），广度改善 <b>−31.6%</b>（门槛 +5%）。</div>
</div>

<div class="grid">
  <div class="kpi"><div class="k">最新收盘（12-28）</div><div class="v">490,221</div><div class="g">当日 −1.34%</div></div>
  <div class="kpi"><div class="k">MA15</div><div class="v">531,099</div><div class="g">收盘低于均线 7.7%</div></div>
  <div class="kpi"><div class="k">60日回撤</div><div class="v">−24.4%</div><div class="g">门槛 −10%（已满足）</div></div>
  <div class="kpi"><div class="k">RSI7</div><div class="v">26.2</div><div class="g">门槛 ≤45（已满足）</div></div>
</div>

<h2>一、当前信号的逐条体检</h2>
<div class="card">
<table>
<tr><th style="width:22%">模块</th><th style="width:30%">条件</th><th style="width:24%">当前值（12-28，资金为 12-25）</th><th>判定</th></tr>
<tr><td rowspan="2">趋势锚</td><td>收盘 &gt; MA15</td><td>490,221 vs 531,099</td><td><span class="no">空仓</span>（12-23 跌破）</td></tr>
<tr><td>收复 MA15 需上涨</td><td>+{pct(ma15 / close - 1)}</td><td><span class="tag gray">动态下移中</span></td></tr>
<tr class="warnrow"><td rowspan="5">普通底部<br>（超跌记忆）</td><td>dd60 &lt; −10%</td><td>{pct(dd60)}</td><td><span class="ok">满足</span></td></tr>
<tr class="warnrow"><td>MA20 偏离 &lt; −3%</td><td>{pct(dev20)}</td><td><span class="ok">满足</span></td></tr>
<tr class="warnrow"><td>RSI7 ≤ 45</td><td>{rsi7:.1f}</td><td><span class="ok">满足</span></td></tr>
<tr class="warnrow"><td>10 日内出现过超跌三件套</td><td>是（12-25、12-28），记忆有效至约 1/11</td><td><span class="ok">满足</span></td></tr>
<tr class="warnrow"><td>资金流广度 2 日均值 ≥ 55%</td><td><b>{pct(fb2d)}</b>（当日广度 {pct(fb)}）</td><td><span class="no">不满足</span>，差 43.5 个点</td></tr>
<tr class="warnrow"><td rowspan="4">普通底部<br>（资金·价格）</td><td>资金流广度改善（当日 − 前5日均值）≥ 5%</td><td><b>{pct(fbimp)}</b></td><td><span class="no">不满足</span></td></tr>
<tr class="warnrow"><td>主力净流入率 2 日均值 &gt; 0</td><td><b>{pct(mnr2d, 2)}</b>（当日 {pct(mnr, 2)}）</td><td><span class="no">不满足</span></td></tr>
<tr class="warnrow"><td>收盘 &gt; 前 3 日盘中最高（小盘占优）</td><td>490,221 vs <b>546,035</b></td><td><span class="no">不满足</span>，需 +{pct(confirm_high / close - 1)}</td></tr>
<tr><td>普通底部综合</td><td>超跌 ✓ / 资金 ✗ / 价格 ✗</td><td><span class="no">未触发</span></td></tr>
<tr><td rowspan="4">危机型底部</td><td>dd60 ≤ −35%</td><td>{pct(dd60)}（对应指数约 {crisis_dd:,.0f}）</td><td><span class="no">不满足</span></td></tr>
<tr><td>MA20 偏离 ≤ −20%</td><td>{pct(dev20)}（对应约 {crisis_dev:,.0f}）</td><td><span class="no">不满足</span></td></tr>
<tr><td>RSI7 ≤ 30；近10日有5日跌幅≤−10%；ATR20 较5日前≥+20%</td><td>RSI {rsi7:.1f} ✓；其余需继续下跌观察</td><td><span class="tag gray">部分</span></td></tr>
<tr><td>当日涨幅 ≥ 5%，且单日资金广度 ≥ 40%、主力净流入率 ≥ 0</td><td>12-28 −1.34%；资金广度 {pct(fb)}</td><td><span class="no">不满足</span></td></tr>
<tr><td rowspan="3">顶部</td><td>近20日扩散最高 ≥ 0.85</td><td>{diffmax:.2f}（12-21 曾达 0.905）</td><td><span class="ok">满足</span></td></tr>
<tr><td>扩散 5 日回落 ≥ 0.05</td><td>{diffchg:+.2f}（0.905 → {diff:.2f}，12-25）</td><td><span class="ok">满足</span></td></tr>
<tr><td>资金流广度或主力净流入率 5 日均值走弱</td><td>均转弱</td><td><span class="ok">满足 → 12-25 顶部锁定，空仓10日</span></td></tr>
</table>
<div class="small" style="margin-top:8px">补充：{style_date.date()} 大小盘 19 日收益差 MA5 = {pct(style)}（小盘占优，故价格确认用 3 日高）。前 3 日高当前为 546,035，但 12-23 的高点会在 3 个交易日后滚出窗口，在不再出现新高的前提下，确认位将快速下移至约 529,285（12-29）、521,788（12-30）——即价格确认门槛本身在下降。<br>
868008.WI 交叉验证（研报 7 月信号页实际用的月频指数）：12-28 收盘 {close8:,.0f}，MA15 {ma15_8:,.0f}（低于均线 {pct(ma15_8 / close8 - 1)}），dd60 {pct(dd60_8)}，MA20 偏离 {pct(dev20_8)}，RSI7 {rsi8:.1f}——同样指向「空仓、等资金」。</div>
</div>

<h2>二、这套机制在等什么（可执行观察清单）</h2>
<div class="card">
<ul>
<li><b>1 月中旬前不做多</b>：顶部锁定从 12-25 起覆盖 10 个交易日（约至 2027-01-08，1/11 起重新评估），期间即使出现 MA15 收复或底部信号也被忽略。</li>
<li><b>普通底部的必要条件</b>（当前一个都没有）：资金流广度 2 日均值回到 55% 以上、广度改善 ≥5%、主力净流入率 2 日均值转正；同时收盘突破 3 日高（约 52–53 万，动态）。超跌记忆目前有效到约 1/11，若届时资金仍未修复，需要新的超跌日来刷新窗口。</li>
<li><b>危机型底部的必要条件</b>：指数再跌约 14% 到 <b>42 万</b>附近（dd60≤−35%、MA20偏离≤−20%），叠加 5 日跌幅≤−10%、ATR 放大 20%、RSI≤30，然后出现<b>单日 ≥5% 的强反转 + 单日资金广度≥40%、主力净流入率≥0</b>。这是「暴跌后首日」通道，不满足就不接飞刀。</li>
<li><b>趋势回归</b>：收盘重新站上 MA15（当前 531,099、每天下移）且不在顶部锁定期，才恢复常态多头。</li>
</ul>
</div>

<h2>三、复现结果：与研报基准的对照</h2>
<div class="card">
<p class="small" style="margin-top:0">复现区间为 2016-12-28～2026-06-30（研报从 2016-01-04 起，缺 2016 年 1–12 月真实点位，原因见第五节；年化不可直接比，回撤/信号统计可比）。</p>
<table class="calib">
<colgroup><col style="width:25%"><col style="width:25%"><col style="width:23%"><col style="width:27%"></colgroup>
<tr><th>指标</th><th>研报</th><th>本次复现</th><th>说明</th></tr>
{row('MA15：年化 / 波动 / Sharpe / MDD', '22.96% / 18.64% / 1.23 / 17.65%', f"{pct(p_ma['ann'],2)} / {pct(p_ma['vol'],2)} / {p_ma['sharpe']:.2f} / {pct(p_ma['mdd'],2)}", '最大回撤 17.65% 完全一致；年化差在缺 2016')}
{row('底部独立信号：次数 / 15日胜率 / 年化 / 净值', '16 次 / 93.75% / 11.66% / 3.09', f"{len(ev_b)} 次 / {pct(np.mean([w > 0 for w in wins_b]),2)} / {pct(pf_b['ann'],2)} / {pf_b['nav']:.2f}", '几乎逐项对齐；少 2 次主要因缺 2016')}
{row('危机型底部（2024-02-08）', '触发', '触发', '两项资金条件用单日值才能对上（见第四节）')}
{row('顶部叠加（买入持有 → 顶部退出）：年化 / 波动 / MDD', '20.31% → 20.52% / 29.54% → 25.44% / 46.73% → 46.45%', f"{pct(p_bh['ann'],2)} → {pct(p_bhtop['ann'],2)} / {pct(p_bh['vol'],2)} → {pct(p_bhtop['vol'],2)} / {pct(p_bh['mdd'],2)} → {pct(p_bhtop['mdd'],2)}", '方向一致：降波动、回撤几乎不变；收益略降（代理资金噪声）')}
{row('综合策略（底部+顶部+MA15）：年化 / 波动 / Sharpe / MDD / Calmar', '30.60% / 17.02% / 1.80 / 20.40% / 1.50', f"{pct(p_comp['ann'],2)} / {pct(p_comp['vol'],2)} / {p_comp['sharpe']:.2f} / {pct(p_comp['mdd'],2)} / {p_comp['calmar']:.2f}", '年化低 7pp：缺 2016（报告 2016 约贡献×1.51）＋资金代理；Calmar 1.45 接近')}
{row('综合策略至 2026-07-20（研报止点）', '30.60%（至 06-30）', f"{pct(p_comp0720['ann'],2)} / MDD {pct(p_comp0720['mdd'],2)}", '2026-07 之后为样本外')}
{row('综合策略至 2026-12-28（含样本外）', '—', f"{pct(p_now['ann'],2)} / {pct(p_now['vol'],2)} / Sharpe {p_now['sharpe']:.2f} / MDD {pct(p_now['mdd'],2)}", '2026-11-11 底部信号后遭遇下跌，MDD 由 16.3% 扩至 20.6%')}
</table>
</div>

<h2>四、把研报「文字口径」和「数据口径」对了一遍：6 处不一致</h2>
<div class="card">
<p style="margin-top:0">研报正文的指标定义有多处与它自己给出的表格数值对不上。复现时以<b>表格数值</b>为准反推参数（否则信号无法对上），每一处都做了逐日验证：</p>
<table>
<tr><th style="width:18%">指标</th><th style="width:22%">研报文字</th><th style="width:26%">用表格反推的真实口径</th><th>验证证据</th></tr>
<tr><td>均线偏离</td><td>距 MA15 偏离</td><td><b>MA20 偏离</b>（close/MA20−1）</td><td>2026-07-16～07-31 共 12 日与「20日均线偏离」列逐日完全一致（0.75 / −3.21 / −5.98 …）</td></tr>
<tr><td>RSI</td><td>7 日 RSI</td><td><b>Wilder RSI(7)</b>（α=1/7）</td><td>同表 12 日逐日一致（55.55 / 39.04 / 30.87 …）</td></tr>
<tr><td>扩散指数</td><td>成分中收盘站上自身 MA15 的占比</td><td><b>成分中 20 日收益 &gt; 0 的占比</b></td><td>2024-11-04～12-18 的 12 个披露值相关 0.988（0.33/0.92/0.89/0.76 … 几乎逐日吻合）；「站上MA15」口径相关仅 0.15</td></tr>
<tr><td>大小盘收益差</td><td>大盘相对小盘过去 20 日收益差</td><td><b>沪深300 − 中证2000 的 19 日收益差</b>（20 个收盘点），再取 MA5</td><td>2026-07-16～07-31 逐日完全一致（7-31：12.46% / MA5 13.80%）</td></tr>
<tr><td>价格确认</td><td>「站上5日线或突破前三日高点」/「突破五日前高」混用</td><td><b>收盘 &gt; 前 N 日盘中最高价</b>（大盘占优 N=5、小盘占优 N=3）</td><td>7-31 收盘 507,549.83 突破前 5 日高 506,813.70（用的是盘中最高，不是收盘最高）</td></tr>
<tr><td>复权/标的</td><td>回测标的 8841431.WI</td><td><b>正文回测用 8841431，7 月信号页用 868008</b></td><td>7-31 收盘 507,549.83 是 868008；同日 8841431 为 542,079.74。2024-11-04 的 306,299 又是 8841431。868008 于 2025-01-02 起改为月频调仓，历史继承 8841431</td></tr>
</table>
<p class="small" style="margin-bottom:0">另外：普通底部的资金条件用「2 日均值」（7-31 的文字：广度 2 日均值 56.98%、主力净流入率 2 日均值 1.38%）；危机型底部必须用「单日值」才会在 2024-02-08 触发（该日广度 2 日均值仅 37.7% 不达标，单日 70.8% 达标）。这些差异都不影响当前结论，但会改变回测信号日期。</p>
</div>

<h2>五、难点在哪：数据缺口与影响</h2>
<div class="card">
<table>
<tr><th style="width:20%">难点</th><th style="width:38%">实际情况</th><th>处理与影响</th></tr>
<tr><td><b>十年「主力资金」历史</b></td><td>东财 <code>push2his fflow</code> 在沙箱和 GitHub runner 均被断连，只能回 121 天；Wind 无批量接口；同花顺只给当日榜单。</td><td>用新浪「个股资金流向」2010 年至今的 netamount 作代理，按 400 成分聚合。7 月与研报资金广度相关 <b>0.95</b>，但绝对值有 ±10~30pp 偏差，导致 7-31 的信号提前到 <b>7-28</b>。这是本次复现最大的折扣。</td></tr>
<tr><td><b>8841431 历史 OHLC</b></td><td>Wind 官网只开放近 1 年日线；韭圈儿只有收盘价。</td><td>2025-12-29 起用真实 OHLC；此前用自编 400 指数的日内振幅比例合成（振幅相关 <b>0.973</b>），ATR 与前高确认均受此影响。</td></tr>
<tr><td><b>2016 年缺失</b></td><td>韭圈儿 10 年窗口从 2016-12-28 开始；研报从 2016-01-04 开始。</td><td>不拼接。用自编指数回推 2016 会把 2016 做成 +30%，而研报 MA15 净值隐含 2016 约 ×1.51，明显不一致，宁可不补。影响：年化、信号次数（16→14）偏低。</td></tr>
<tr><td><b>Wind 微盘 400 成分名单</b></td><td>历史每日成分不公开。</td><td>用自编 400 重建（全 A 5,338 只、剔 ST、PIT 总市值最小 400、每日调仓）；与万得微盘日收益 corr <b>0.9992</b>、年化 TE 1.17%。资金广度/扩散均在此成分上计算。</td></tr>
<tr><td><b>顶部规则本身的脆弱性</b></td><td>研报自己承认：0.85 阈值没有稳定平台（0.80/0.90 明显变弱）；8 个历史高点中扩散仅 4/8 提前回落、资金恶化仅 1–2/8；MA15 超额年化仅 1.36%。</td><td>这不是复现误差，是原策略的固有缺陷。我们复现的顶部叠加同样只降波动（28.4%→22.8%）、不增收益（18.96%→17.67%）——不要把顶部模块当成可靠的逃顶工具。</td></tr>
</table>
</div>

<h2>六、2026 年信号复盘（我们的复现口径）</h2>
<div class="card">
{svg_html}
<div class="small" style="margin-top:8px">2026 年触发记录：{ev26_txt}。其中 7-28 底部（研报为 7-31，代理资金差异导致提前 3 天）后持有 20 日；11-11 底部信号在 12 月下跌中亏损，是本复现区间内的一次失败信号；12-23 收盘跌破 MA15 转空，12-25 顶部锁定。</div>
</div>

<h2>七、一句话总结</h2>
<div class="card">
<p style="margin:0">这套机制的核心不是「猜底」，而是<b>三层闸门</b>：趋势（MA15）决定常态仓位，底部信号只在「超跌 + 资金回流 + 价格突破」三者同时成立时提前加仓，顶部信号在高扩散衰减 + 资金恶化时空仓 10 日。按此口径，<b>当前处于「超跌但资金仍在夺路而逃」的阶段</b>：价格条件、资金条件、趋势条件三者皆未到位，机制给出的动作是<b>保持空仓，等资金广度回到 55% 以上且指数突破 3 日高，或等危机型底部的 42 万附近强反转</b>。不要因为 RSI 26、回撤 24% 就提前抄底——研报的底部规则里，超跌只是三个条件之一，资金和价格确认一个都不能少。</p>
</div>

<div class="foot">
复现脚本：<code>etf_board/factor_lab/wp_timing/sprint_huafu.py</code>（因子与回测）、<code>fetch_sina_flow.py</code>（资金流代理抓取）｜数据：<code>huafu_signals.csv</code>、<code>huafu_factors.csv</code>、<code>sina_flow.npz</code>、<code>wind_8841431_1y.csv</code>、<code>wind_868008_1y.csv</code>｜
本报告为量化复现，不构成投资建议。
</div>
</div></body></html>'''
    OUT.write_text(html, encoding='utf-8')
    print('saved', OUT, len(html))


if __name__ == '__main__':
    main()
