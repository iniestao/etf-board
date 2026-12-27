"""第十八轮报告：华福 #4 微盘择时复现
输出：/workspace/第十八轮_微盘择时复现报告.html
"""
from __future__ import annotations

import pandas as pd

HERE = '/workspace/etf_board/factor_lab/'
OUT = '/workspace/第十八轮_微盘择时复现报告.html'

S = pd.read_csv(HERE + 'out_wp_strat_202607.csv').set_index('strategy')   # 至研报止点
SF = pd.read_csv(HERE + 'out_wp_strat.csv').set_index('strategy')         # 全样本
Y = pd.read_csv(HERE + 'out_wp_year.csv')
MA = pd.read_csv(HERE + 'out_wp_ma.csv')
BOT = pd.read_csv(HERE + 'out_wp_bot.csv', parse_dates=['date'])
TOP = pd.read_csv(HERE + 'out_wp_top.csv')
COND = pd.read_csv(HERE + 'out_wp_top_cond.csv')
G = pd.read_csv(HERE + 'out_wp_gate.csv')
GY = pd.read_csv(HERE + 'out_wp_gate_year.csv')
GD_OUT = pd.read_csv(HERE + 'out_wp_gate_daily_out_2024-2026.csv')
GD_IN = pd.read_csv(HERE + 'out_wp_gate_daily_in_2020-2023.csv')
GD_ALL = pd.read_csv(HERE + 'out_wp_gate_daily_all_2020-2026.csv')
GDY = pd.read_csv(HERE + 'out_wp_gate_daily_year_all_2020-2026.csv')


def p(x, d=1):
    return '—' if pd.isna(x) else f'{x*100:.{d}f}%'


def kpi(val, lab, note=''):
    return (f'<div class="kpi"><b>{val}</b><span>{lab}</span>'
            + (f'<em>{note}</em>' if note else '') + '</div>')


def tbl_strat(tbl, title_tag):
    order = ['买入持有', 'MA15 趋势锚', 'MA15+底部', 'MA15+顶部(报告口径)', 'MA15+底部+顶部(报告口径)']
    lab = {'买入持有': '买入持有（微盘指数）', 'MA15 趋势锚': '① MA15 趋势锚',
           'MA15+底部': '①+② MA15 + 底部拐点', 'MA15+顶部(报告口径)': '①+③ MA15 + 顶部拐点',
           'MA15+底部+顶部(报告口径)': '①②③ 三段式（报告口径）'}
    rows = []
    for k in order:
        r = tbl.loc[k]
        rows.append(
            f"<tr><td>{lab[k]}</td><td><b>{p(r.ann)}</b></td><td>{p(r.vol)}</td>"
            f"<td>{r.sharpe:.2f}</td><td>{p(r.mdd)}</td><td>{r.calmar:.2f}</td>"
            f"<td>{p(r.pos_share, 0)}</td><td>{int(r.switches)}</td></tr>")
    return ('<table><thead><tr><th>策略</th><th>年化</th><th>波动</th><th>夏普</th>'
            '<th>最大回撤</th><th>Calmar</th><th>持仓占比</th><th>切换次数</th></tr></thead>'
            '<tbody>' + ''.join(rows) + '</tbody></table>')


def tbl_year():
    rows = []
    for _, r in Y.iterrows():
        if r['n_days'] < 100:
            continue
        rows.append(f"<tr><td>{int(r['year'])}</td><td>{r['买入持有']:.1f}%</td>"
                    f"<td>{r['MA15']:.1f}%</td><td><b>{r['MA15+底部']:.1f}%</b></td>"
                    f"<td>{r['MA15+顶部']:.1f}%</td><td>{r['MA15+底+顶']:.1f}%</td></tr>")
    return ('<table><thead><tr><th>年份</th><th>买入持有</th><th>MA15</th><th>MA15+底部</th>'
            '<th>MA15+顶部</th><th>MA15+底+顶</th></tr></thead><tbody>'
            + ''.join(rows) + '</tbody></table>')


def tbl_ma():
    rows = []
    for _, r in MA.iterrows():
        hl = ' style="background:#f0fdf4;font-weight:600"' if int(r['ma']) == 15 else ''
        rows.append(f"<tr{hl}><td>MA{int(r['ma'])}</td><td>{p(r.ann)}</td><td>{p(r.vol)}</td>"
                    f"<td>{r.sharpe:.2f}</td><td>{p(r.mdd)}</td><td>{r.calmar:.2f}</td>"
                    f"<td>{p(r.pos_share,0)}</td><td>{int(r.switches)}</td></tr>")
    return ('<table><thead><tr><th>均线</th><th>年化</th><th>波动</th><th>夏普</th><th>最大回撤</th>'
            '<th>Calmar</th><th>持仓占比</th><th>切换次数</th></tr></thead><tbody>'
            + ''.join(rows) + '</tbody></table>')


def tbl_bot():
    rows = []
    for _, r in BOT.iterrows():
        cr = '<span class="bad">危机型</span>' if r['crisis'] else '常规'
        rows.append(f"<tr><td>{r['date'].date()}</td><td>{cr}</td><td>{r['ret_day']:+.1f}%</td>"
                    f"<td>{r['fb']:.2f}</td><td>{r['fs']:+.1f}%</td>"
                    f"<td><b>{r['fwd15']:+.1f}%</b></td></tr>")
    return ('<table><thead><tr><th>信号日</th><th>通道</th><th>当日涨跌</th><th>flow_breadth</th>'
            '<th>flow_strength</th><th>后 15 日收益</th></tr></thead><tbody>'
            + ''.join(rows) + '</tbody></table>')


def tbl_top():
    rows = []
    for _, r in TOP.iterrows():
        rows.append(f"<tr><td>{r['top']}</td><td>{int(r['days'])}</td><td>{int(r['segs'])}</td>"
                    f"<td>{r['fwd10_mean']:+.2f}%</td><td>{r['fwd10_win']:.0f}%</td>"
                    f"<td>{r['only_top_ann']:.1f}%</td><td>{r['only_top_sh']:.2f}</td>"
                    f"<td><b>{r['combo_ann']:.1f}%</b></td><td>{r['combo_sh']:.2f}</td>"
                    f"<td>{r['combo_cal']:.2f}</td></tr>")
    return ('<table><thead><tr><th>顶部口径</th><th>触发日数</th><th>触发段</th>'
            '<th>触发起 10 日均值</th><th>胜率</th><th>仅顶部(MA15+顶)</th><th>夏普</th>'
            '<th>MA15+底+顶 年化</th><th>夏普</th><th>Calmar</th></tr></thead><tbody>'
            + ''.join(rows) + '</tbody></table>')


def tbl_cond():
    rows = []
    for _, r in COND.iterrows():
        rows.append(f"<tr><td>{r['sample']}</td><td>{r['group']}</td><td>{int(r['n'])}</td>"
                    f"<td>{r['fwd10_mean']:+.2f}%</td><td>{r['fwd10_win']:.1f}%</td></tr>")
    return ('<table><thead><tr><th>样本</th><th>分组</th><th>天数</th><th>后 10 日均值</th>'
            '<th>胜率</th></tr></thead><tbody>' + ''.join(rows) + '</tbody></table>')


def tbl_gate():
    rows = []
    for _, r in G.iterrows():
        rows.append(f"<tr><td>{r['gate']}</td><td>{r['in_mkt']:.1f}%</td>"
                    f"<td>{r['abs_base']:.1f}%</td><td><b>{r['abs_gate']:.1f}%</b></td>"
                    f"<td>{r['rel_base']:.1f}%</td><td>{r['rel_gate']:.1f}%</td>"
                    f"<td>{r['mdd_base']:.1f}%</td><td>{r['mdd_gate']:.1f}%</td></tr>")
    return ('<table><thead><tr><th>gate</th><th>在仓比例（月频）</th><th>绝对收益 基准</th>'
            '<th>绝对收益 gate 后</th><th>超额 基准</th><th>超额 gate 后</th>'
            '<th>回撤 基准</th><th>回撤 gate 后</th></tr></thead><tbody>'
            + ''.join(rows) + '</tbody></table>')


def tbl_gate_year():
    rows = []
    for _, r in GY.iterrows():
        rows.append(f"<tr><td>{int(r['year'])}</td><td>{int(r['n'])}</td>"
                    f"<td>{r['abs_无gate']:.1f}%</td><td>{r['abs_MA15+底部']:.1f}%</td>"
                    f"<td>{r['rel_无gate']:.1f}%</td><td>{r['rel_MA15+底部']:.1f}%</td></tr>")
    return ('<table><thead><tr><th>年份</th><th>期数</th><th>绝对 无gate</th>'
            '<th>绝对 MA15+底部</th><th>超额 无gate</th><th>超额 MA15+底部</th></tr></thead><tbody>'
            + ''.join(rows) + '</tbody></table>')


def tbl_daily(tbl):
    rows = []
    for _, r in tbl.iterrows():
        rows.append(f"<tr><td>{r['gate']}</td><td><b>{r['ann']:.1f}%</b></td><td>{r['vol']:.1f}%</td>"
                    f"<td>{r['sharpe']:.2f}</td><td>{r['mdd']:.1f}%</td>"
                    f"<td>{r['in_mkt']:.1f}%</td><td>{int(r['switches'])}</td></tr>")
    return ('<table><thead><tr><th>gate</th><th>年化（复利）</th><th>波动</th><th>夏普</th>'
            '<th>最大回撤</th><th>在仓比例</th><th>切换次数</th></tr></thead><tbody>'
            + ''.join(rows) + '</tbody></table>')


def tbl_daily_year():
    rows = []
    for _, r in GDY.iterrows():
        rows.append(f"<tr><td>{int(r['year'])}</td><td>{r['n']}</td><td>{r['无gate']:.1f}%</td>"
                    f"<td>{r['MA15']:.1f}%</td><td><b>{r['MA15+底部']:.1f}%</b></td>"
                    f"<td>{r['MA15+底+顶']:.1f}%</td></tr>")
    return ('<table><thead><tr><th>年份</th><th>天数</th><th>无 gate</th><th>MA15</th>'
            '<th>MA15+底部</th><th>MA15+底+顶</th></tr></thead><tbody>'
            + ''.join(rows) + '</tbody></table>')


HTML = f"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>第十八轮 · 华福 #4 微盘择时复现</title>
<style>
:root{{--bg:#f4f6fa;--card:#fff;--ink:#1a2332;--mut:#5b6b82;--line:#e3e8f0;--blue:#2563eb;--red:#c53030}}
*{{box-sizing:border-box}} body{{margin:0;background:var(--bg);color:var(--ink);font-family:'Noto Sans CJK SC','Microsoft YaHei',system-ui,sans-serif;line-height:1.65}}
.wrap{{max-width:1240px;margin:0 auto;padding:0 22px 60px}}
header{{background:linear-gradient(135deg,#0f2b5b,#1e4e8c 55%,#2563eb);color:#fff;padding:38px 22px 32px;margin-bottom:24px}}
header .wrap{{padding:0 22px}} h1{{margin:0 0 8px;font-size:28px}}
.sub{{opacity:.88;font-size:14.5px}} .kpis{{display:flex;gap:14px;margin-top:20px;flex-wrap:wrap}}
.kpi{{background:rgba(255,255,255,.13);border:1px solid rgba(255,255,255,.22);border-radius:12px;padding:12px 18px;min-width:150px}}
.kpi b{{display:block;font-size:25px;line-height:1.2}} .kpi span{{font-size:12.5px;opacity:.86}} .kpi em{{display:block;font-size:11.5px;opacity:.7;font-style:normal;margin-top:2px}}
h2{{font-size:21px;margin:34px 0 14px;padding-left:11px;border-left:5px solid var(--blue)}}
h3{{font-size:15px;margin:0 0 8px}}
.panel{{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px 22px;box-shadow:0 2px 8px rgba(20,40,80,.04);margin-bottom:18px}}
.quote{{background:#fff8e6;border-left:4px solid #d69e2e;padding:12px 16px;border-radius:8px;margin:12px 0;font-size:14.5px}}
.good{{background:#f0fdf4;border-left:4px solid #16a34a;padding:12px 16px;border-radius:8px;margin:12px 0;font-size:14.5px}}
table{{width:100%;border-collapse:collapse;font-size:13px;background:#fff}}
th{{background:#eef3fb;color:#203a5c;text-align:left;padding:8px 9px;border-bottom:2px solid #d7e2f2;white-space:nowrap}}
td{{padding:7px 9px;border-bottom:1px solid #eef1f6;vertical-align:top}}
tr:hover td{{background:#f7faff}}
code{{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;background:#f1f5f9;padding:1px 5px;border-radius:4px}}
ul{{margin:8px 0 8px 18px;padding:0}} li{{margin:5px 0}}
.muted{{color:var(--mut);font-size:13px}}
.bad{{color:var(--red);font-weight:600}} .ok{{color:#166534;font-weight:600}}
.scroll{{overflow-x:auto}} .two{{display:flex;gap:16px;flex-wrap:wrap}} .two>div{{flex:1;min-width:420px}}
</style></head><body>
<header><div class="wrap">
<h1>第十八轮 · 华福 #4《微盘股择时》复现</h1>
<div class="sub">万得微盘股指数 8841431.WI · 2016-12-27 ~ 2026-12-24（研报止点 2026-07-20）· MA15 趋势锚 + 底部拐点 + 顶部拐点 ·
自建微盘 400 成分代理（与真实指数日收益相关 0.9916）· 单边 10bp · 日频状态机</div>
<div class="kpis">
{kpi('19.4%', 'MA15 趋势锚年化', '买入持有 18.3% · 回撤 −17.6% vs −46.7%')}
{kpi('23.9%', 'MA15 + 底部拐点年化', '夏普 1.31 · 回撤 −16.4% · Calmar 1.46')}
{kpi('14 次', '独立底部信号（研报 16 次）', '15 日胜率 92.9%（研报 93.75%）')}
{kpi('−9.6pp', '加顶部模块后年化', '23.9% → 14.3%（夏普 1.31 → 0.96）')}
{kpi('0.88 → 1.90', '+ILLIQ20 月频组合日频 gate 夏普', '2024-26：回撤 −36.1% → −16.2%')}
</div></div></header>
<div class="wrap">

<h2>一、结论</h2>
<div class="panel"><ul>
<li><b>这篇研报的「趋势锚 + 底部拐点」是可复现的，而且在我们自建的 400 成分代理上也成立</b>：
MA15 趋势锚年化 {p(S.loc['MA15 趋势锚','ann'])}（买入持有 {p(S.loc['买入持有','ann'])}），最大回撤从 −46.7% 压到 −17.6%；
再加底部拐点，年化 <b>{p(S.loc['MA15+底部','ann'])}</b>、夏普 {S.loc['MA15+底部','sharpe']:.2f}、Calmar {S.loc['MA15+底部','calmar']:.2f}——
与研报的「趋势锚 MA15 22.96% / 夏普 1.23 / 回撤 17.65%」量级和形状都对得上。</li>
<li><b>底部模块的复现精度很高</b>：我们按研报参数表（10 日超跌记忆 + 三因子超跌 + 资金流三条件 + 突破 5 日前高 + 危机型通道）
数出 <b>{len(BOT)} 次独立信号</b>（研报 16 次）、后 15 日胜率 {BOT.fwd15.gt(0).mean()*100:.1f}%（研报 93.75%），
研报点名的 2024-02-08 被危机型通道抓到，后 15 日 +{BOT.loc[BOT.date=='2024-02-08','fwd15'].iloc[0]:.1f}%。</li>
<li><b>顶部模块在我们的复现里是负贡献，而且是明确的失效而不是噪声</b>：
报告口径「扩散指数 5 日峰 ≥ 0.85 → 回落 0.05 → 资金恶化」叠加后年化从 {p(S.loc['MA15+底部','ann'])} 掉到
<b>{p(S.loc['MA15+底部+顶部(报告口径)','ann'])}</b>（夏普 1.31 → {S.loc['MA15+底部+顶部(报告口径)','sharpe']:.2f}）。
条件检验更直接：<b>同样在高位（diff 5 日峰 ≥ 0.85）的样本里，触发日之后 10 日均值 +2.06%，非触发日 +2.18% —— 没有差异</b>；
在 MA15 满仓日里，触发日之后 10 日反而 +2.30% vs 非触发 +0.96%。它砍掉的是上涨的交易日。</li>
<li><b>最可能的原因：我们没有「主力资金」数据，研报的资金流因子被换成了价量代理</b>。
研报的 <code>flow_breadth</code>/<code>main_net_ratio</code> 来自盘口逐笔大单；我们只能用「放量上涨占比」「成交额加权涨幅」顶替，
这类代理<b>天然滞后</b>（先跌才有资金流出特征），所以「资金恶化」这一条在我们这里几乎等于「已经跌了」。
其次是自建 400 代理的偏差（无 ST 剔除、无人事变动式换血、幸存者偏差）——但代理与指数的日收益相关 0.99/跟踪误差 3.9%，
不足以解释 10pp 的差距，<b>第一嫌疑还是资金流代理</b>。</li>
<li><b>把它当 +ILLIQ20 月频组合的 gate：用法比信号本身更重要</b>。
月频只在调仓日看状态：绝对收益 {G.loc[G.gate=='无 gate（基准）','abs_base'].iloc[0]:.1f}% → {G.loc[G.gate=='MA15+底部','abs_gate'].iloc[0]:.1f}%，
超额 11.6% → −3.2%（<span class="bad">灾难</span>）——因为 2024-02-06 正好是它叫你空仓、随后 20 日 +34.7% 的那天。
改成<b>日频 overlay</b>（月频选股、日频开关，15bp/次）：2024-26 夏普 0.88 → <b>1.90</b>、回撤 −36.1% → −16.2%；
但 2020-23 同期是 33.7% → 16.6%（夏普 1.66 → 1.13）。<b>2020-2026 全段看：收益 30.9% → 25.4%，夏普 1.23 → 1.46，回撤 −38.5% → −16.2%
—— 是一个合格的「风险开关」，不是 alpha 来源。</b></li>
<li><b>研报自己的两个自述值得记下来</b>：①「高位本身不是卖出信号」「0.80/0.90 相邻阈值效果明显变弱，无参数稳定平台」——
我们复现的顶部模块失效与这条完全一致；②三段式 30.60%/夏普 1.80 我们复现不出来（最好的 MA15+底部 23.9%/1.31），
<b>差距全部来自顶部模块的正贡献（研报里它单独 20.52%，我们这里是负）</b>。</li>
</ul></div>

<h2>二、数据与口径</h2>
<div class="panel">
<p>研报用的万得微盘股指数（8841431.WI）只有收盘价没有成分。我们用两条腿拼：
<b>① 指数收盘</b>来自韭圈儿公开接口（2,425 个交易日，2016-12-27 ~ 2026-12-24）；
<b>② 成分指标</b>用 <code>stocks.db</code>（4,348 只 A 股，含 118 只退市）自建「微盘 400」代理——
每日取总市值最小 400 只等权、日度再平衡，市值按 R17 口径从 2026-12-17 快照回推
（<code>mcap_t = mcap_now × close_adj_t / close_adj_last</code>）。</p>
<div class="two"><div class="scroll">
<table><thead><tr><th>代理 vs 真实</th><th>2018</th><th>2020</th><th>2024</th><th>2025</th><th>全样本</th></tr></thead><tbody>
<tr><td>万得微盘指数</td><td>−13.5%</td><td>+17.6%</td><td>+10.0%</td><td>+81.6%</td><td>—</td></tr>
<tr><td>自建 400 代理</td><td>−14.9%</td><td>+30.7%</td><td>+17.9%</td><td>+68.8%</td><td>—</td></tr>
<tr><td>日收益相关</td><td colspan="4">0.990~0.997，全样本 <b>0.9916</b></td><td>跟踪误差 3.93%/年</td></tr>
</tbody></table></div>
<div style="font-size:13.5px;line-height:1.7">
<b>已知偏差（报告的口径限制，先说清）</b>
<ul>
<li><b>无盘口主力资金</b>：<code>flow_breadth</code> = 成分中「上涨且成交额 &gt; 20 日均额×1.1」占比；
<code>flow_strength</code> = 成交额加权涨幅（Σ amount×ret / Σ amount）；<code>flow_improvement</code> = 当日 − 前 5 日均值。
和研报的「主力净流入个股占比 / 全板块主力净买额 ÷ 总成交额」是<b>形似而神不同</b>的代理。</li>
<li><b>幸存者偏差 / 无历史 ST</b>：116 只退市股没有快照市值、进不了池；历史 ST 无法剔除；
市值用当前快照回推→早年成分偏大（2020 代理 +30.7% vs 真实 +17.6%）。</li>
<li><b>diffusion</b>（成分收盘站上自身 MA15 的占比）与研报定义一致，但成分是我们自己的 400 只。</li>
</ul></div></div>
</div>

<h2>三、研报规则与我们的实现</h2>
<div class="panel scroll">
<table><thead><tr><th>模块</th><th>研报参数（公开摘要 + 研报客参数表）</th><th>我们的实现</th></tr></thead><tbody>
<tr><td><b>① 趋势锚</b></td><td>收盘价 &gt; MA15 → 次日开盘买入（研报：年化 22.96%、夏普 1.23、回撤 17.65%、持仓 63%）</td>
<td><code>close[t] &gt; MA15[t]</code> → pos[t+1] = 1；我们：年化 {p(S.loc['MA15 趋势锚','ann'])}、夏普 {S.loc['MA15 趋势锚','sharpe']:.2f}、回撤 {p(S.loc['MA15 趋势锚','mdd'])}、持仓 {p(S.loc['MA15 趋势锚','pos_share'],0)}</td></tr>
<tr><td><b>② 底部拐点</b><br>（最高优先级）</td>
<td>超跌记忆 10 日：60 日回撤 &gt; 10%、距 MA15 跌出 &gt; 3 个点、RSI14 &lt; 45；<br>
资金：flow_breadth &gt; 55%（研报客表）/ &gt; 0.30（摘要口径）、flow_improvement &gt; 5%、main_net_ratio &gt; 0；<br>
价格：收盘突破 5 日前高；<br>
<b>危机型</b>：回撤 &gt; 35% + 当日涨 &gt; 5% + 资金广度 &gt; 40% 且环比改善 &gt; 5% + 主力由负转正</td>
<td><code>dd60&lt;−10% &amp; dev15&lt;−3% &amp; rsi14&lt;45</code> 取 10 日滚动 max 作记忆；
<code>flow_breadth&gt;0.30 &amp; fb_imp&gt;0.05 &amp; flow_strength&gt;0</code>；
<code>close &gt; 前 5 日最高</code>；危机通道：<code>dd60&lt;−35% &amp; ret&gt;5% &amp; fb&gt;0.40 &amp; fb_imp&gt;0.05 &amp; fs&gt;0</code>。<br>
触发 → 次日满仓锁定 10 日（不受 MA15 约束）</td></tr>
<tr><td><b>③ 顶部拐点</b></td>
<td>高位前提（扩散指数曾 ≥ 0.85）+ 5 日内回落 ≥ 0.05 + 资金恶化（flow_breadth 或 main_net_ratio 边际走弱）→ 触发后 10 日退出期</td>
<td><code>max5(diffusion)≥0.85 &amp; diffusion ≤ max5−0.05 &amp; (fb &lt; 前5日均 | fs &lt; 前5日均)</code> → 次日空仓 10 个交易日；
另测 10 种口径（见第六节）</td></tr>
<tr><td><b>优先级</b></td><td>启动确认 &gt; 风险确认 &gt; 趋势锚</td><td>底部锁定 &gt; 顶部退出期 &gt; MA15 趋势锚</td></tr>
<tr><td><b>成本 / 频率</b></td><td>单边千分之一，次日开盘成交</td><td>单边 0.1%，<code>|Δpos|×0.1%</code>；年化 244 日；信号用 t 日收盘，作用于 t+1</td></tr>
</tbody></table>
<div class="muted" style="margin-top:8px">说明：研报正文摘要的 flow_breadth 阈值（55%）与研报客参数表（0.30）不一致，我们采用 0.30（与「连续 10 日保留记忆 + 价格确认」组合后信号数 14 次最接近研报的 16 次）；若按研报摘要的 55% 阈值，独立信号只剩 5 次（胜率 80%，且会漏掉 2024-02-08 这类危机日以外的常规底）。</div>
</div>

<h2>四、模块拆解：趋势锚站得住，底部加 4.5pp，顶部倒扣 9.6pp</h2>
<div class="panel">
<h3>至研报止点（2016-12-27 ~ 2026-07-20，2,320 个交易日）</h3>
<div class="scroll">{tbl_strat(S, 'S')}</div>
<h3 style="margin-top:16px">全样本（至 2026-12-24，2,425 个交易日）</h3>
<div class="scroll">{tbl_strat(SF, 'SF')}</div>
<div class="quote"><b>研报对照</b>：研报 MA15 22.96%/1.23/回撤 17.65% vs 我们 19.44%/1.11/17.57%；
研报三段式 30.60%/1.80/20.40% vs 我们 14.32%/0.96/21.92%。
<b>趋势锚和底部拐点对得上，差就差在顶部模块</b>（研报顶部增强单独 20.52%、夏普 0.81、回撤 46.45%，说明它本身也只是「买入持有 + 微调」，贡献很小）。</div>
</div>

<div class="panel">
<h3>分年度收益（%）</h3>
<div class="scroll">{tbl_year()}</div>
<div class="quote">MA15+底部在 <b>2024 年 +78.2%</b>（买入持有 +10.1%、MA15 +41.9%）——这一年的超额几乎全来自 2 月 8 日的危机型底部信号：
它让你在 2 月 5-8 日的崩盘里不被洗出去、并在 2 月 19 日之后照常跟住 MA15。
而顶部模块把 2024 年打到 +9.7%、2025 年从 61.8% 砍到 36.0%——被砍掉的都是上涨段。</div>
</div>

<div class="panel">
<h3>MA 参数遍历（研报称 MA15 最优、且相邻窗口有稳定平台）</h3>
<div class="scroll">{tbl_ma()}</div>
<div class="quote">我们这边 <b>MA15 确实是五个窗口里最好的</b>（年化 18.7%、夏普 1.03、回撤 −17.6%），
但 MA10/MA20 掉得比较快（10.4% / 17.2%），<b>平台不算宽</b>——这一点研报自己也没回避（它说的是顶部阈值 0.85 没有平台）。</div>
</div>

<h2>五、底部拐点：14 次独立信号，胜率 92.9%（研报 16 次 / 93.75%）</h2>
<div class="panel">
<p>信号日去重规则：相邻两次信号间隔 &lt; 15 个交易日算同一次。
共 {len(BOT)} 次（其中 2 次走危机型通道：2024-02-08、2024-02-19），
后 15 日收益均值 <b>+{BOT.fwd15.mean():.1f}%</b>、胜率 <b>{(BOT.fwd15>0).mean()*100:.1f}%</b>；
研报口径是 16 次、胜率 93.75%（15/16）、均值量级相当。</p>
<div class="scroll">{tbl_bot()}</div>
<div class="quote"><b>案例日 2024-02-08</b>（研报原文点名）：当日涨 +10.6%、flow_breadth 0.775、flow_strength +9.65%，
危机型通道识别，后 15 日 +27.4%。我们用的是价量代理，居然也抓到了——说明<b>危机型底部（极端回撤 + 强反转 + 广度骤升）
不依赖盘口数据，是最稳的一条</b>；而常规底部（依赖资金改善）在我们这里只有 12 次、胜率 91.7%。</div>
</div>

<h2>六、顶部拐点：为什么它在我们这里是负的</h2>
<div class="panel">
<p>先看 10 种口径（都保留研报的「高位 + 回落 + 资金恶化」骨架，只改阈值/平滑/加高位确认）：
「触发起 10 日均值」是<b>信号日之后 10 个交易日的绝对收益</b>，无条件基准是 +0.87%（胜率 59.9%）。</p>
<div class="scroll">{tbl_top()}</div>
<div class="quote">① <b>所有 10 种口径的「触发起 10 日收益」都是正的（+1.1% ~ +3.6%），全部高于无条件 +0.87%</b>——
也就是说，在我们的数据上这些信号之后<b>不是跌，是涨</b>。
② 「仅顶部」（MA15+顶）年化 6.6~16.5%，远低于 MA15 的 19.4%；叠在 MA15+底部上更是把 23.9% 打到 10~21%。
③ 最接近「说得通」的是平滑 10 日口径（年化 20.8%/1.16）——但它的触发段只剩 22 段，
<b>等于把 230 天砍到 49 天，用「少做」换来接近 MA15 的表现</b>，不是 alpha。</div>

<h3 style="margin-top:14px">条件检验：同一个「高位」样本里，触发 vs 非触发没有差别</h3>
<div class="scroll">{tbl_cond()}</div>
<div class="quote">看第一行：<b>同样处于「diff 5 日峰 ≥ 0.85」的 482 天里，触发日（191 天）之后 10 日 +2.06%，非触发日（291 天）+2.18%</b>——
我们的扩散指数一旦走到 0.85 以上，市场就处于「强势延续」状态，回落 0.05 只是强势中的正常呼吸。
研报里这条能工作，靠的是 <code>main_net_ratio</code>（主力净流入率）的边际恶化——<b>那是我们唯一没有的数据</b>。</div>

<h3 style="margin-top:14px">我们的判断</h3>
<ul>
<li><b>不采纳顶部模块</b>：在缺少盘口资金数据的前提下，「扩散回落 + 价量资金恶化」不足以识别微盘顶（微盘是「高抛低吸式换血」的指数，扩散指数天然在 0.8-0.95 高位抖动）。</li>
<li><b>研报也说它弱</b>：顶部增强单独只有 20.52%（vs 买入持有 20.31%）、回撤 46.45%（vs 46.73%），
即「几乎等于没做」；且它自述 0.80/0.90 阈值「效果明显变弱，无参数稳定平台」。<b>它是三段式里最脆的一环，我们复现的负贡献只是把这一点放大了。</b></li>
<li><b>想继续做的话</b>：要么接入真正的逐笔大单/龙虎榜数据重造 <code>main_net_ratio</code>；要么换成「个股层面」的顶部信号（如 MAX20 拥挤度、涨跌停比），而不是指数扩散度。</li>
</ul>
</div>

<h2>七、把择时当 +ILLIQ20 月频组合的 gate</h2>
<div class="panel">
<p>第十六轮的最优组合：<code>+ILLIQ20</code>（Amihud 非流动性）月频（20 日）top10% 等权多头，样本外净年化 11.7%（t 1.88，换手 8.9×）。
这一轮直接从 <code>stocks.db</code> 重建该组合（复现校验：毛 14.26%、t 1.84、换手 8.9×、净 11.59%，与第十六轮一致），
然后套微盘择时当风险开关。<b>两种用法都试了</b>：</p>

<h3>用法 A：月频 gate（每 20 日周期起点看前一日收盘的择时状态，空仓则整期不持有）</h3>
<div class="scroll">{tbl_gate()}</div>
<div class="scroll">{tbl_gate_year()}</div>
<div class="quote"><b>月频 gate 是灾难</b>：绝对收益 29.7% → 14.9%，相对全池等权的超额 11.6% → <b>−3.2%</b>。
原因是很具体的：<b>2024-01-09 那期 −34.0%（微盘崩盘），2024-02-06 那期 +34.7%（反弹）</b>，
而 2 月 6 日收盘时 MA15 早已跌破 → 月频 gate 让你在最低点清仓、错过整段反弹；
底部信号 2 月 8 日才出现，月频网格根本踩不上。
<b>月频调仓 + 日频择时信号 = 用最差的价格去执行最好的信号。</b></div>

<h3 style="margin-top:16px">用法 B：日频 overlay（月频选股，持有期内每日按择时开关，15bp/次，复利）</h3>
<div class="two"><div><div class="muted">out：2024-01 ~ 2026-11</div><div class="scroll">{tbl_daily(GD_OUT)}</div></div>
<div><div class="muted">in：2020-01 ~ 2023-12</div><div class="scroll">{tbl_daily(GD_IN)}</div></div></div>
<div style="margin-top:12px"><div class="muted">全段：2020-01 ~ 2026-11</div><div class="scroll">{tbl_daily(GD_ALL)}</div></div>
<div style="margin-top:12px"><div class="muted">全段分年（%）</div><div class="scroll">{tbl_daily_year()}</div></div>
<div class="quote"><b>同一个信号，用法不同结论完全相反</b>：日频 overlay 下，out 期（2024-26）夏普 0.88 → <b>1.90</b>、回撤 −36.1% → −16.2%、
2024 年 11.7% → 46.4%；但 in 期（2020-23）年化 33.7% → 16.6%、夏普 1.66 → 1.13（2020 年 45.1% → 6.5%）。
全段 7 年：收益 30.9% → 25.4%（−5.5pp/年）、夏普 1.23 → 1.46、回撤 −38.5% → −16.2%。<br>
<b>结论：它是风险开关，不是 alpha</b>——把回撤砍半的代价是 5pp/年的收益；而「哪几年该信它」本身就是择时问题。
放在 <code>+ILLIQ20</code> 上，我并不认为值得无条件常开；只在 <b>组合自己处于高波动/高换手（如 2024 年初的微盘流动性冲击）</b>时开是合理的，
但这需要另一层状态判断，留给下一轮。</div>
</div>

<h2>八、结论、限制与下一步</h2>
<div class="panel"><ul>
<li><b>1. 可复现、值得留下的部分</b>：MA15 趋势锚（19.4%/1.11/−17.6%）+ 底部拐点（→ 23.9%/1.31/−16.4%），
底部信号数、胜率、案例日都与研报吻合。这条可以直接作为 <b>微盘类组合（含 +ILLIQ20 的月频组合）的候选风控层</b>，
但必须<b>日频执行</b>（月频 gate 会把 2024-02 的底卖在地板上）。</li>
<li><b>2. 复现不了的部分</b>：顶部模块（10 种口径全部为负贡献）；三段式 30.60%/1.80 因此无法复现（我们最好 23.9%/1.31）。
差异第一嫌疑是<b>没有盘口主力资金数据</b>（<code>main_net_ratio</code> 无法构造），第二是自建 400 代理的偏差，第三是研报参数的过拟合（研报自述 0.85 无稳定平台）。</li>
<li><b>3. 对 factor_lab 的直接产出</b>：① <code>wp_timing/panel.csv</code> 日频面板（指数 + 自建 400 的 diffusion/flow_breadth/flow_strength 等 20 列，
2016-12-27 起，可直接被其他 sprint 复用）；② 一条<b>可执行的微盘风险状态变量</b>（pos 序列）；
③ 一个负面结论：<b>扩散指数顶部择时在没有资金流数据时不要用</b>。</li>
<li><b>4. 下一步（按性价比）</b>：① 用 <code>panel.csv</code> 的 pos 去 gate 别的组合（−AMT20 / comp4）看是否同样「回撤砍半、收益掉 5pp」；
② 如果要做资金流，先解决数据（龙虎榜/大单/北向/两融的日频代理），再谈顶部模块；③ 底部信号可以单独抽出来做「+ILLIQ20 组合的再入场信号」。</li>
</ul></div>

<p class="muted">
脚本：<code>factor_lab/wp_timing/build_panel.py</code>（指数 + 自建 400 面板，14 秒；指数落盘 <code>wp_timing/wp_index.csv</code>）·
<code>wp_timing/sprint_wp.py</code>（三段式 + 底部事件 + 顶部 10 口径 + MA 遍历，0.6 秒）·
<code>wp_timing/sprint_wp_gate.py</code>（+ILLIQ20 重建 + 月频/日频 gate，11 秒）· <code>build_wp_report.py</code>。
输出：<code>out_wp_strat*.csv</code> / <code>out_wp_year.csv</code> / <code>out_wp_bot.csv</code> / <code>out_wp_top.csv</code> /
<code>out_wp_top_cond.csv</code> / <code>out_wp_ma.csv</code> / <code>out_wp_gate*.csv</code>。
数据：韭圈儿指数接口 + <code>stocks.db</code>（4,348 只，1990-12 ~ 2026-11-05）。2026-12-24。
</p>
</div></body></html>
"""

open(OUT, 'w', encoding='utf-8').write(HTML)
print('written', OUT, len(HTML))
