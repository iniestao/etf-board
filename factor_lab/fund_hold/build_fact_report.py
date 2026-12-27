# -*- coding: utf-8 -*-
"""生成《公募高频持仓 · FACT 频率检验》报告 -> /workspace/公募高频持仓_FACT频率检验.html"""
from pathlib import Path

import pandas as pd

OUT3 = Path(__file__).resolve().parent / 'probe_out3'
DST = Path('/workspace/公募高频持仓_FACT频率检验.html')

T = pd.read_csv(OUT3 / 'perf_table.csv')
Y = pd.read_csv(OUT3 / 'perf_yearly.csv')
S = pd.read_csv(OUT3 / 'sens.csv')
E = pd.read_csv(OUT3 / 'episodes_w.csv')
FQ = pd.read_csv(OUT3 / 'fact_quarterly.csv', index_col=0)

cap = T[T.market == 'cap'].set_index('label')
eq = T[T.market == 'eq'].set_index('label')
hs = T[T.market == 'hs300'].set_index('label')


def row(label, name, note=''):
    r = cap.loc[label]
    cls = ' class="hl"' if label in ('W-buf long', 'Q-buf long') else ''
    return (f'<tr{cls}><td>{name}</td><td>{note}</td>'
            f'<td>{r.ann:.1f}%</td><td><b>{r.sharpe:.2f}</b></td><td>{r.maxdd:.1f}%</td></tr>')


rows = [
    ('B&H', '买入持有 全A流通市值加权', '基准'),
    ('W-buf long', '周度 FACT · 缓冲版 · 仅多头', 'MA4 + ±0.1，state=+1 才持仓'),
    ('W-buf ls', '周度 FACT · 缓冲版 · 多空', 'state=±1'),
    ('W-base long', '周度 FACT · 基础版 · 仅多头', '无 MA4 / 无缓冲，FACT>0 即多'),
    ('W-base ls', '周度 FACT · 基础版 · 多空', ''),
    ('Q-buf long', '季频 FACT（SIM_anc）· 缓冲 · 仅多头', '季度更新，±0.1 缓冲'),
    ('Q-buf ls', '季频 FACT · 缓冲 · 多空', ''),
    ('Q-base long', '季频 FACT · 基础版 · 仅多头', 'sign(FACT)'),
    ('Q-base ls', '季频 FACT · 基础版 · 多空', ''),
]
main_rows = '\n'.join(row(a, b, c) for a, b, c in rows)

yr_rows = '\n'.join(
    f"<tr><td>{int(r.year)}</td><td>{r['B&H']:.1f}%</td><td><b>{r['W-buf long']:.1f}%</b></td>"
    f"<td>{r['W-base long']:.1f}%</td><td>{r['Q-buf long']:.1f}%</td><td>{r['Q-base long']:.1f}%</td></tr>"
    for _, r in Y.iterrows())

ep_rows = '\n'.join(
    f"<tr><td>{r.start}</td><td>{r.end}</td><td>{'多' if r.state > 0 else '空'}</td>"
    f"<td>{r.mkt:+.1f}%</td><td>{'✓' if (r.state > 0) == (r.mkt > 0) else '✗'}</td></tr>"
    for _, r in E.iterrows())

sens_rows = '\n'.join(
    f"<tr><td>{r.kind}</td><td>{r.ann:.1f}%</td><td>{r.sharpe:.2f}</td><td>{r.maxdd:.1f}%</td></tr>"
    for _, r in S.iterrows())

alt_rows = '\n'.join(
    f"<tr><td>{m}</td><td>{b.ann:.1f}% / {b.sharpe:.2f} / {b.maxdd:.1f}%</td>"
    f"<td><b>{w.ann:.1f}% / {w.sharpe:.2f} / {w.maxdd:.1f}%</b></td>"
    f"<td>{q.ann:.1f}% / {q.sharpe:.2f} / {q.maxdd:.1f}%</td></tr>"
    for m, b, w, q in [
        ('全A流通市值加权（主）', cap.loc['B&H'], cap.loc['W-buf long'], cap.loc['Q-buf long']),
        ('全A等权', eq.loc['B&H'], eq.loc['W-buf long'], eq.loc['Q-buf long']),
        ('沪深300', hs.loc['B&H'], hs.loc['W-buf long'], hs.loc['Q-buf long']),
    ])

qstate = FQ.loc['2021Q1':'2026Q3']

html = f'''<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>公募高频持仓 · FACT 频率检验：季频 SIM_anc vs 周度 β</title>
<style>
:root{{--bg:#f4f6fa;--card:#fff;--ink:#1a2332;--mut:#5b6b82;--line:#e3e8f0;--blue:#2563eb;--red:#c53030}}
*{{box-sizing:border-box}} body{{margin:0;background:var(--bg);color:var(--ink);font-family:'Noto Sans CJK SC','Microsoft YaHei',system-ui,sans-serif;line-height:1.65}}
.wrap{{max-width:1240px;margin:0 auto;padding:0 22px 60px}}
header{{background:linear-gradient(135deg,#0f2b5b,#1e4e8c 55%,#2563eb);color:#fff;padding:38px 22px 32px;margin-bottom:24px}}
header .wrap{{padding:0 22px}} h1{{margin:0 0 8px;font-size:26px}}
.sub{{opacity:.88;font-size:14.5px}} .kpis{{display:flex;gap:14px;margin-top:20px;flex-wrap:wrap}}
.kpi{{background:rgba(255,255,255,.13);border:1px solid rgba(255,255,255,.22);border-radius:12px;padding:12px 18px;min-width:150px}}
.kpi b{{display:block;font-size:24px;line-height:1.2}} .kpi span{{font-size:12.5px;opacity:.86}} .kpi em{{display:block;font-size:11.5px;opacity:.7;font-style:normal;margin-top:2px}}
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
ul{{margin:8px 0 8px 18px;padding:0}} li{{margin:6px 0}}
.muted{{color:var(--mut);font-size:13px}}
.bad{{color:var(--red);font-weight:600}} .ok{{color:#166534;font-weight:600}}
.scroll{{overflow-x:auto}} .two{{display:flex;gap:16px;flex-wrap:wrap}} .two>div{{flex:1;min-width:420px}}
.hl{{background:#f0fdf4 !important}}
</style></head><body>
<header><div class="wrap">
<h1>公募高频持仓 · FACT 频率检验：季频 SIM_anc vs 周度 β</h1>
<div class="sub">30 只主动权益基金 · 季度 SIM_anc 权重 vs 周度约束 QP β · FACT = 31 行业「过去一单位时间收益」与「仓位变化」的截面秩相关
· 研究窗口 2022-05-05 → 2026-09-30（1,073 个交易日）· 代码 <code>factor_lab/fund_hold/fact_*.py</code> · 2026-12-27</div>
<div class="kpis">
<div class="kpi"><b>1.69 vs 1.23</b><span>夏普：周度缓冲·仅多头 vs 买入持有</span><em>年化 21.2% vs 21.1% · 回撤 −9.5% vs −18.8%</em></div>
<div class="kpi"><b>1.05</b><span>季频（SIM_anc）缓冲·仅多头 夏普</span><em>年化 15.5% · 回撤 −15.6%</em></div>
<div class="kpi"><b>73%</b><span>周度观点周期胜率</span><em>11/15 段 · 研报 77.78%</em></div>
<div class="kpi"><b>0.103</b><span>周度 MA4 对下周收益的 IC</span><em>t=2.17 · FACT 原值 0.054</em></div>
<div class="kpi"><b>±0.10</b><span>缓冲阈值：孤立最优点</span><em>0.05→1.28 · 0.15→1.22</em></div>
</div>
</div></header>
<div class="wrap">

<div class="panel">
<h3 style="margin-bottom:6px">一句话</h3>
<p style="margin:0"><b>周度版明显赢季频版</b>（夏普 1.69 vs 1.05，年化 21.2% vs 15.5%，同一窗口、同一规则），<b>频率是值钱的</b>——
但周度版的夏普提升几乎全部来自<b>减回撤</b>（−9.5% vs −18.8%），年化与买入持有打平（21.2 vs 21.1）；
把 2024 年剔掉，它 15.4% vs B&amp;H 19.6%（夏普 1.82 vs 1.32）——<b>还是「少亏」，不是「多赚」</b>。
加上缓冲阈值高度敏感（0.10 最优点、0.15 就掉到 1.22）、placebo 边缘显著，
结论与第 18 / 21 轮一致：<b>FACT 是风险开关，不是 alpha</b>；季频的弱一半来自「一年只有 4 个信号 + 缓冲把状态粘死」。</p>
</div>

<h2>1. 两个频率的权重从哪来</h2>
<div class="panel">
<div class="scroll"><table>
<thead><tr><th>维度</th><th>季频：SIM_anc</th><th>周度：约束 QP β</th></tr></thead>
<tbody>
<tr><td>构造</td><td>季报<b>十大重仓</b> +（季报股票仓位 − 十大合计）× <b>上一期半年报/年报全持仓</b>的行业结构（占净值 %）</td>
<td>EWLS 回归（120 日窗 / 30 日半衰）+ β≥0 + 合同仓位区间（股票型 0.80–0.95、偏股 0.60–0.95、灵活 0–0.95）；回归元 = <b>专属行业因子</b>（最新披露持仓合成的行业收益）</td></tr>
<tr><td>覆盖</td><td>30 只 × <b>2019Q3–2026Q3</b>（29 个季度）；对 5 期半年报全持仓真值 <b>MAE31 = 1.06pp</b>（当季披露口径）</td>
<td>30 只 × <b>454 周</b>（2017-11 起）；2022 起 30 只齐全；β 之和均值 <b>0.84</b>（占净值）；同季度末与季频 SIM 截面相关 <b>0.88</b></td></tr>
<tr><td>更新频率</td><td>4 次/年（披露日 4-30 / 8-31 / 10-31 / 3-31 生效）</td><td>1 次/周（周五收盘算，下周一执行）</td></tr>
</tbody></table></div>
<p class="muted" style="margin-top:10px">
<b>FACT 定义</b>（照研报公众号原文）：以行业截面为单位，算「行业过去一周收益率」与「公募行业仓位变化」的 <b>Spearman 秩相关</b>；只关心排序一致性，不看幅度。
周度用过去 5 个交易日；季频用过去 1 个季度的行业收益。<b>MA4</b> = 周度 FACT 的 4 周均值；
<b>缓冲</b>：MA4 &gt; +0.1 看多、&lt; −0.1 看空、−0.1~+0.1 之间<b>延续上一期观点</b>。信号在 t 收盘算、t+1 起生效（不偷跑）。
<br><b>被测对象</b>：仅多头 = state=+1 才持仓（其余空仓）；多空 = state 取 ±1；基准 = 全A流通市值加权（另跑全A等权 / 沪深300）。</p>
</div>

<h2>2. 主表：同一窗口 2022-05-05 → 2026-09-30（全A流通市值加权）</h2>
<div class="panel">
<div class="scroll"><table>
<thead><tr><th>版本</th><th>规则</th><th>年化</th><th>夏普</th><th>最大回撤</th></tr></thead>
<tbody>
{main_rows}
</tbody></table></div>
<p class="muted" style="margin-top:10px">全表 1,073 个交易日；无风险利率=0；夏普 = 日均收益/日波动×√244。绿底两行 = 两个频率的「缓冲版·仅多头」正式对照。</p>
</div>

<h2>3. 为什么季频版输：不是信息差，是「更新太少 + 缓冲粘死」</h2>
<div class="panel">
<p style="margin-top:0">季频缓冲版在<b>评估窗口内（2022-05-05 ~ 2026-09-30）只翻 1 次</b>：</p>
<ul>
<li>2021Q1 的 FACT = −0.28 → 状态 −1，之后 2021Q2~2023Q2 的十几个季度里，FACT 都在 −0.1~+0.1 之间或偶尔更深 → <b>一直延续空仓，直到 2023Q3（+0.26）才翻多（2023-11-01 生效）</b>。</li>
<li>从 2023-11 起一路 +1 到 2026Q3（−0.12）才翻回 −1 —— 中间 2024Q1（−0.09）、2025Q1（−0.06）这些「轻微负」全部被缓冲吞掉。</li>
<li>于是季频缓冲版 2022 年<b>空仓（0.0%）</b>、2023 年几乎空仓（0.1%），2024、2025 两年<b>满仓（26.3% / 38.2%，与 B&amp;H 完全一样）</b> —— 它不是在择时，是「错过前两年、吃满后两年」。</li>
</ul>
<p class="muted">去掉缓冲的季频基础版（sign(FACT)）也只有 11.9% / 0.89：它在 2021Q1 −0.28、2022Q4 −0.43、2023Q2 −0.28 这些「负」信号上空仓，但 2025Q4 又给到 −0.06 的低分位，来回被打。
季频只有 <b>27 个「FACT vs 下一季收益」的观测</b>（corr 0.235，t=1.22，不显著）——样本量本身就不足以判生死。</p>
</div>

<h2>4. 周度版：胜率、IC、分层</h2>
<div class="panel">
<div class="scroll"><table>
<thead><tr><th>周度 IC（对下一周全A收益）</th><th>值</th><th>t</th><th>n</th></tr></thead>
<tbody>
<tr><td>FACT 原值</td><td>0.054</td><td>1.14</td><td>444</td></tr>
<tr class="hl"><td>MA4（信号用的是这个）</td><td><b>0.103</b></td><td><b>2.17</b></td><td>444</td></tr>
</tbody></table></div>
<p style="margin:12px 0 4px">按 MA4 分五组，下一周全A收益均值（%）——单调：</p>
<div class="scroll"><table><thead><tr><th>组</th><th>1（最空）</th><th>2</th><th>3</th><th>4</th><th>5（最多）</th></tr></thead>
<tbody><tr><td>下周收益</td><td>0.030</td><td>0.056</td><td>0.233</td><td>0.382</td><td><b>0.795</b></td></tr></tbody></table></div>
<p class="muted">Top-Bottom 差 0.76%/周，但要注意这是「因子暴露的排序差」，不是可交易的多空 alpha（多空版夏普只有 1.16，见主表）。</p>

<h3 style="margin-top:16px">周度缓冲版的 15 段「观点」（2022-05 起）</h3>
<div class="scroll"><table>
<thead><tr><th>起点</th><th>终点</th><th>观点</th><th>期间全A收益</th><th>对错</th></tr></thead>
<tbody>
{ep_rows}
</tbody></table></div>
<p class="muted">15 段中 11 段方向对 = <b>73%</b>（研报口径 77.78%）；平均每段 3.5 个月，观点切换 14 次（<b>3.2 次/年</b>）；
成本 0.1% 单边（14 次切换）→ 扣费后 20.8% / 1.66（原 21.2% / 1.69）。</p>
</div>

<h2>5. 稳健性：这条「周度有效」到底有多硬</h2>
<div class="panel">
<div class="two">
<div>
<h3>① 分年度（仅多头，全A市值加权）</h3>
<div class="scroll"><table>
<thead><tr><th>年</th><th>B&amp;H</th><th>W-buf</th><th>W-base</th><th>Q-buf</th><th>Q-base</th></tr></thead>
<tbody>
{yr_rows}
</tbody></table></div>
<p class="muted">周度版在 2022/2025/2026 都落后 B&amp;H，<b>唯一大赢是 2024（42.9% vs 26.3%）</b>——它 2024-02-02 翻多（恰在 2 月低点前一天）、2024-08-30 翻多（吃到 9·24 行情）。</p>
</div>
<div>
<h3>② 阈值 / 平滑敏感性（夏普）</h3>
<div class="scroll"><table>
<thead><tr><th>设定</th><th>年化</th><th>夏普</th><th>回撤</th></tr></thead>
<tbody>
{sens_rows}
</tbody></table></div>
<p class="muted"><b>±0.10 与 MA4 是孤立最优点</b>（恰好都是研报的参数）；±0.05 掉到 1.28、±0.15 掉到 1.22、±0.20 只剩 1.00。
→ 有「参数同义反复」的风险，不能当稳健的 alpha。</p>
</div>
</div>

<h3 style="margin-top:14px">③ 其它检验</h3>
<div class="scroll"><table>
<thead><tr><th>检验</th><th>结果</th><th>读法</th></tr></thead>
<tbody>
<tr><td>剔除 2024 年</td><td>W-buf 15.4% / 1.82 / −5.4% vs B&amp;H 19.6% / 1.32 / −12.2%</td><td>夏普仍高，但<b>年化低 4pp</b> → 是「少亏」不是「多赚」</td></tr>
<tr><td>长历史（2017-11 起，基金 8→30 只）</td><td>W-buf 13.0% / 1.22 / −14.1% vs B&amp;H 14.5% / 0.91 / −21.0%</td><td>同方向：降回撤，收益略低</td></tr>
<tr><td>2020-01 起</td><td>W-buf 16.8% / 1.38 / −14.1% vs B&amp;H 17.2% / 1.04 / −21.0%</td><td>同上</td></tr>
<tr><td>Placebo：打乱 FACT 周序 500 次</td><td>零分布 0.91±0.32，观测 1.42 → <b>P(≥obs)=0.050</b></td><td>边缘显著，刚好 5%</td></tr>
<tr><td>换市场：全A等权</td><td>B&amp;H 14.3%/0.69 → W-buf 21.8%/1.29；Q-buf 8.8%/0.50</td><td>同方向，周度仍胜</td></tr>
<tr><td>换市场：沪深300</td><td>B&amp;H 1.9%/0.19 → W-buf 11.6%/0.97；Q-buf 4.6%/0.38</td><td>同方向</td></tr>
<tr><td>多空版</td><td>W-buf ls 19.6%/1.16（&lt; 仅多头 21.2%/1.69）</td><td>空头是拖累 → 只适合当 long/flat 风险开关</td></tr>
</tbody></table></div>
</div>

<h2>6. 结论</h2>
<div class="panel">
<div class="good">
<b>回答「用 SIM_anc 做季频 FACT 能不能替代周度」：不能。</b>
同一窗口、同一套规则，季频（SIM_anc，季报十大 + 仓位锚 + 上期全持仓）缓冲版仅多头 <b>15.5% / 1.05</b>，
周度（约束 QP β）<b>21.2% / 1.69</b>，B&amp;H <b>21.1% / 1.23</b>。<b>频率值钱</b>：把周度信息降到季度，夏普从 1.69 掉到 1.05，几乎退回买入持有。
</div>
<ul>
<li><b>但别把「周度有效」读成「高频持仓有 alpha」</b>：它 4 年里年化与 B&amp;H 打平（21.2 vs 21.1），改善全在<b>回撤</b>（−9.5% vs −18.8%）；剔除 2024 年后年化还低 4pp、夏普仍高 0.5。→ 第 18 / 21 轮同一句话：<b>时序择时是风险开关，不是 alpha</b>。</li>
<li><b>季频输在哪</b>：4 次/年 × 缓冲 → 19 个季度只翻 1 次 → 2022-2023 两年空仓、2024-2025 两年满仓；这是規則的「慢」，不是「季频信息不行」（季频 FACT 对下一季收益 corr 0.235，n=27，无法判生死）。</li>
<li><b>脆弱点</b>：缓冲 ±0.10 与 MA4 是孤立最优点（都是研报用的参数）；placebo p=0.05 边缘；2024 一年贡献了几乎全部超额。</li>
<li><b>如果要用</b>：当 ILLIQ20 多头的风险 overlay（与第 18 轮的微盘 gate、第 21 轮的择时组合同构），用 long/flat，不要做多空；参数用 ±0 或 ±0.10 都行，别在 0.1 上精调。</li>
<li><b>样本限制</b>：30 只基金（非全市场），2022 起才 30 只齐全；周度 β 用的是约束 QP（上一轮实测 2.3pp MAE，优于无约束 Lasso 6.4pp）；季度 n=27、周度 n=450；研究窗口仅 4.4 年。</li>
</ul>
</div>

<h2>7. 复算</h2>
<div class="panel">
<p class="muted" style="margin-top:0">全部落盘在 <code>factor_lab/fund_hold/probe_out3/</code>：
<code>simq.csv</code>（季度 SIM 权重）· <code>beta_week.csv.gz</code>（周度 β）· <code>fact_weekly.csv</code> / <code>fact_quarterly.csv</code> · <code>perf_table.csv</code> · <code>perf_yearly.csv</code> · <code>episodes_w.csv</code> · <code>sens.csv</code> · <code>pos_daily.csv</code> · <code>market_ret.csv</code>。
<br>脚本：<code>fetch_extend.py</code>（补抓 2019–2022）→ <code>fact_panel.py</code>（两个面板）→ <code>fact_test.py</code>（FACT + 择时 + 稳健性）→ <code>build_fact_report.py</code>。</p>
</div>

</div></body></html>'''

DST.write_text(html, encoding='utf-8')
print('wrote', DST, len(html))
