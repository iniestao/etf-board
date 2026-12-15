"""第十六轮报告：持有期 × 换手约束（组合层优化）
输出 /workspace/第十六轮_持有期与换手约束报告.html
"""
from __future__ import annotations

import pandas as pd

HERE = '/workspace/etf_board/factor_lab/'
OUT = '/workspace/第十六轮_持有期与换手约束报告.html'

A = pd.read_csv(HERE + 'out_sprint_hold_scan.csv')
B = pd.read_csv(HERE + 'out_sprint_hold_buffer.csv')
T = pd.read_csv(HERE + 'out_sprint_hold_topq.csv')
Y = pd.read_csv(HERE + 'out_sprint_hold_yearly.csv', index_col=0)

SIG_LAB = {
    '-AMT20': '−AMT20（低成交额）',
    '+ILLIQ20': '+ILLIQ20（非流动性）',
    '-IVOL60': '−IVOL60（低波）',
    '-MAX20': '−MAX20（不买彩票）',
    'comp4': 'comp4（4 因子等权合成）',
    'et': 'ET（74 个 rk 的 ExtraTrees）',
}


def pct(x):
    return '—' if pd.isna(x) else f'{x * 100:.2f}%'


def tbl_hold():
    """A 持有期扫描（out），带 in 的 IC 对照"""
    out = A[A.seg == 'out'].copy()
    inn = A[A.seg == 'in'].set_index(['signal', 'k'])
    order = ['-AMT20', '+ILLIQ20', '-IVOL60', '-MAX20', 'comp4']
    rows = []
    for s in order:
        for k in [1, 2, 4, 8]:
            r = out[(out.signal == s) & (out.k == k)].iloc[0]
            ic_in = inn.loc[(s, k), 'ic'] if (s, k) in inn.index else float('nan')
            rows.append(
                f"<tr><td>{SIG_LAB[s]}</td><td>{k}周 / {int(r['H'])}日</td><td>{int(r['n'])}</td>"
                f"<td>{pct(r['ann'])}</td><td>{r['t']}</td><td>{r['to']}</td>"
                f"<td><b>{pct(r['net'])}</b></td><td>{r['be'] if pd.notna(r['be']) else '—'}</td>"
                f"<td>{r['ic'] if pd.notna(r['ic']) else '—'}</td>"
                f"<td>{r['t_ic'] if pd.notna(r['t_ic']) else '—'}</td>"
                f"<td class=muted>{ic_in if pd.notna(ic_in) else '—'}</td></tr>")
    return ('<table><thead><tr><th>信号</th><th>调仓间隔 / 持有期</th><th>期数</th><th>毛年化</th>'
            '<th>t</th><th>换手×/年</th><th>净年化</th><th>be(bp)</th><th>IC(out)</th><th>t_IC</th>'
            '<th>IC(in)</th></tr></thead><tbody>' + ''.join(rows) + '</tbody></table>')


def tbl_buffer():
    rows = []
    for s in ['-AMT20', 'comp4', 'et']:
        for k in [1, 4]:
            for q in ['none', 0.3, 0.4, 0.5]:
                r = B[(B.signal == s) & (B.k == k) & (B.q_exit.astype(str) == str(q))].iloc[0]
                lab = '无缓冲' if q == 'none' else f'跌出 top{int(float(q) * 100)}% 才卖'
                rows.append(
                    f"<tr><td>{SIG_LAB[s]}</td><td>{'周频 5日' if k == 1 else '月频 20日'}</td><td>{lab}</td>"
                    f"<td>{pct(r['ann'])}</td><td>{r['t']}</td><td>{r['to']}</td>"
                    f"<td><b>{pct(r['net'])}</b></td><td>{r['be']}</td></tr>")
    return ('<table><thead><tr><th>信号</th><th>网格</th><th>卖出规则（进入均为 top20%）</th>'
            '<th>毛年化</th><th>t</th><th>换手×/年</th><th>净年化</th><th>be(bp)</th></tr></thead>'
            '<tbody>' + ''.join(rows) + '</tbody></table>')


def tbl_topq():
    rows = []
    for s in ['-AMT20', '+ILLIQ20', 'comp4', 'et']:
        for q in [0.1, 0.15, 0.2, 0.3]:
            r = T[(T.signal == s) & (T.k == 4) & (T.topq == q)].iloc[0]
            rows.append(
                f"<tr><td>{SIG_LAB[s]}</td><td>top{int(q * 100)}%</td><td>{int(r['n'])}</td>"
                f"<td>{pct(r['ann'])}</td><td>{r['t']}</td><td>{r['to']}</td>"
                f"<td><b>{pct(r['net'])}</b></td><td>{r['be']}</td></tr>")
    return ('<table><thead><tr><th>信号（月频 20 日）</th><th>持仓比例</th><th>期数</th><th>毛年化</th>'
            '<th>t</th><th>换手×/年</th><th>净年化</th><th>be(bp)</th></tr></thead><tbody>' +
            ''.join(rows) + '</tbody></table>')


def tbl_yearly():
    cols = list(Y.columns)
    rows = []
    for y in Y.index:
        rows.append(f'<tr><td><b>{y}</b></td>' +
                    ''.join(f'<td>{pct(Y.loc[y, c])}</td>' for c in cols) + '</tr>')
    head = ''.join(f'<th>{c}</th>' for c in cols)
    return ('<table><thead><tr><th>年 · 毛年化</th>' + head + '</tr></thead><tbody>' +
            ''.join(rows) + '</tbody></table>')


def kpi(val, lab, note=''):
    return (f'<div class="kpi"><b>{val}</b><span>{lab}</span>'
            + (f'<em>{note}</em>' if note else '') + '</div>')


HTML = f"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>第十六轮 · 持有期 × 换手约束（组合层优化）</title>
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
.scroll{{overflow-x:auto}}
</style></head><body>
<header><div class="wrap">
<h1>第十六轮 · 持有期 × 换手约束（组合层优化）</h1>
<div class="sub">4,348 只 A 股 · 调仓间隔 1/2/4/8 周（5/10/20/40 日）× buffer zone（跌出 top30/40/50% 才卖）× 持仓比例 · 2020-2023 定方向 / 2024-01..2026-11 检验 · 单边 15bp</div>
<div class="kpis">
{kpi('+51%', 'IC 随持有期抬升', '−AMT20：0.066 → 0.0997（5→20 日）')}
{kpi('+11.7%', '+ILLIQ20 · 月频 top10% 净年化', 't 1.88 · 换手 8.9× · be 81bp')}
{kpi('3.4×', 'ET 净年化：1.66% → 5.64%', '拉长到 20 日持有（换手 20.6→8.9×）')}
{kpi('−36%', '−AMT20 换手：11.8 → 7.6×/年', '改为 20 日调仓')}
{kpi('+2.3pp', 'buffer zone 对 ET 的增益', '周频 1.66% → 4.54%（换手 20.6→9.7×）')}
</div></div></header>
<div class="wrap">

<h2>一、结论</h2>
<div class="panel"><ul>
<li><b>持有期是这批信号的“正确频率”</b>：把调仓间隔从 1 周拉到 4 周（5 → 20 日），
所有信号 IC 都明显抬升——<code>−AMT20</code> 0.066 → 0.0997、<code>comp4</code> 0.081 → 0.118、
<code>ET</code> 0.092 → 0.129；换手则同步砍掉三到五成（<code>−AMT20</code> 11.8 → 7.6×/年）。
<b>量价因子的溢价本来就是月度的</b>，5 日只是噪声更大的切片。</li>
<li><b>拉长持有期 + 集中度，把单因子净年化又抬了一档</b>：<code>+ILLIQ20</code> 周频 top20% 净 8.55%
→ 月频 top10% <b>11.7%</b>（t 1.88、换手 8.9×、盈亏平衡 81bp）；<code>−AMT20</code> 7.69% → <b>8.9%</b>（t 1.81）。
两者都高于第十五轮的所有模型结果。</li>
<li><b>buffer zone 是给高换手策略用的，不是给低换手因子用的</b>：
<code>ET</code> 周频净 1.66% → 4.54%（换手 20.6 → 9.7×）；<code>comp4</code> 4.63% → 6.25%；
但对 <code>−AMT20</code> 反而变差（7.65% → 6.85~7.31%）——它的 alpha 衰减快，持有差的票代价比省下的手续费更大。</li>
<li><b>优化组合层后排序没变</b>：月频最优 <code>+ILLIQ20</code>（11.7%）&gt; <code>−AMT20</code>（8.9%）&gt; <code>comp4</code>（6.3%）
&gt; <code>ET</code>（5.6%）——模型仍没有打过单因子，但差距从第十五轮的 4.2% vs 8.6% 缩小到 5.6% vs 11.7%。</li>
<li><b>剩余的问题不是成本而是衰减</b>：out 期 34 个 20 日周期里，各策略 t 只有 1.6~1.9（in 期 4~5.5），
2024 年毛超额全部只有 2~7%，2025-26 才回到 8~14%。成本已经压到 be 47~83bp（原来 19~48bp），
下一步的瓶颈是样本外信号强度本身。</li>
</ul></div>

<h2>二、实验设计</h2>
<div class="panel">
<p>第十五轮只做周频（5 日标签、周度调仓），发现 <code>IC 0.095 / t_IC 5.94</code> 的信号在组合端只剩 t 1.38：
换手 20~40×/年 × 30bp = 6~12%/年的成本吃掉了大半。这一轮<b>不动模型、不动特征</b>，只改组合层三件事：</p>
<ul>
<li><b>持有期扫描</b>：在周频网格上每 k 周取一点（k=1/2/4/8 → 5/10/20/40 交易日），
收益标签同步换成 <code>close_adj(t+1) → close_adj(t+H+1)</code> 的 H 日收益（不重叠），
信号仍取当周的 74 个基础 rank 列。样本区间不变（out 2024-01..2026-11，n=137/68/34/16 期）。</li>
<li><b>buffer zone（换手约束）</b>：每期新进仍是 top20%，但<b>已持有的只要没跌出 top(1−q_exit) 就不卖</b>
（q_exit=0.3/0.4/0.5 → 跌出 top30/40/50% 才卖），等权。对比「无缓冲 = 每期重选 top20%」。</li>
<li><b>持仓集中度</b>：top10% / 15% / 20% / 30%（月频 20 日）。</li>
</ul>
<p class="muted">口径同第十五轮：topq 等权多头、相对全池等权基准、单边 15bp；t 为每期（除以 H 后的）超额收益的 t，
年化 = 期均值 × 244；换手 = 每期成员变动 / 持仓数 × (244/H)；be = 盈亏平衡单边成本（bp）。
数据：<code>stocks.db</code>（close_adj）+ <code>stk_fe_X.bin</code>（周频 rank）+ <code>stk_fe_preds.npz</code>（ET 的 out 段预测）。
<b>注意</b>：out 期 k=4 只有 34 个不重叠的 20 日周期，t 的统计力有限；k=8 只有 16 期，IC 按旧口径干脆算不出（<20 期），已标注仅作参考。</p>
</div>

<h2>三、A 持有期扫描（out，2024-01..2026-11）</h2>
<div class="panel">
<div class="scroll">{tbl_hold()}</div>
<div class="quote"><b>三条一致的规律</b>：① IC 与持有期正相关（−AMT20 从 0.066 到 0.0997，IC(in) 从 0.070 到 0.124）；
② 换手随持有期近线性下降（−AMT20 11.8 → 9.8 → 7.6 → 4.9×/年）；
③ 净年化对单因子大体走平或抬升（−AMT20 7.65 → 7.79%，+ILLIQ20 8.43 → 9.35%），
对模型抬升最大（ET 1.66 → 5.64%）。<code>−IVOL60</code>/<code>−MAX20</code> 全程为负——
同第十五轮：它们的 IC 是中间段的，组合吃不到。<br>
k=8（40 日）数字更漂亮（<code>+ILLIQ20</code> 净 15.0%、<code>−AMT20</code> 10.9%），但只有 16 期，<b>不当作结论</b>。</div>
</div>

<h2>四、B buffer zone（换手约束，out）</h2>
<div class="panel">
<div class="scroll">{tbl_buffer()}</div>
<div class="quote"><b>buffer 的账很直观</b>：<code>et</code> 周频无缓冲换手 20.6×、净 1.66%；
改为「跌出 top40% 才卖」后换手 9.7×、净 <b>4.54%</b>（毛超额 7.84% → 7.45%，几乎没丢）。
<code>comp4</code> 也同样受益（4.63% → 6.25%）。但 <code>−AMT20</code> 是反向的：换手从 11.8 降到 5.7×
只省 1.8% 成本，毛超额却从 11.2% 掉到 8.6%——它的空头腿（被换掉的那 20% 以外的差票）也是 alpha。
<b>换手约束只对“信号衰减慢”的宽组合有用。</b></div>
</div>

<h2>五、C 持仓集中度（月频 20 日，out）</h2>
<div class="panel">
<div class="scroll">{tbl_topq()}</div>
<div class="quote">低换手单因子在<b>更集中的 top10%</b> 上收益更高：<code>+ILLIQ20</code> 11.43% 毛 / <b>11.70% 净</b>（t 1.88，be 81bp）、
<code>−AMT20</code> 11.74% 毛 / 8.87% 净（t 1.81）。<code>comp4</code> 则在 top30% 最高（6.27%，t 1.61）——
合成后尾巴更杂，放宽一些反而好；<code>et</code> 对 topq 不敏感（5.5~5.6%）。
第十五轮的周频 topq 表（在 <code>out_sprint_hold_topq.csv</code>）形状相同。</div>
</div>

<h2>六、年度拆分（out，毛超额）</h2>
<div class="panel">
<div class="scroll">{tbl_yearly()}</div>
<div class="quote">所有配置都是 2024 年最弱、2025-26 才起来（<code>−AMT20 k4</code>：6.0 / 10.7 / 14.1%）。
buffer 在 2024 年损失更大（6.0 → 3.0%）——低波/低成交额在 2024 初的小盘冲击里，
「拖延卖出」反而放大了回撤。2024 是这批策略的软肋，不是 2026。</div>
</div>

<h2>七、把三件事叠起来：最优配置 vs 第十五轮</h2>
<div class="panel">
<table><thead><tr><th>策略</th><th>第十五轮（周频 5 日 · top20%）净年化</th>
<th>第十六轮最优配置</th><th>净年化</th><th>t</th><th>换手×/年</th><th>be(bp)</th></tr></thead><tbody>
<tr><td><code>+ILLIQ20</code></td><td>+8.55%</td><td>月频 20 日 · top10%</td><td><b>+11.70%</b></td><td>1.88</td><td>8.9</td><td>80.8</td></tr>
<tr><td><code>−AMT20</code></td><td>+7.69%</td><td>月频 20 日 · top10%</td><td><b>+8.87%</b></td><td>1.81</td><td>9.6</td><td>61.3</td></tr>
<tr><td><code>comp4</code></td><td>+4.66%</td><td>月频 20 日 · top30%</td><td><b>+6.27%</b></td><td>1.61</td><td>7.4</td><td>57.4</td></tr>
<tr><td><code>ET</code></td><td>+1.66%</td><td>月频 20 日 · top20%</td><td><b>+5.64%</b></td><td>1.29</td><td>8.9</td><td>46.7</td></tr>
<tr><td><code>ET</code></td><td>+1.66%</td><td>周频 · buffer 跌出 top40% 才卖</td><td>+4.54%</td><td>1.16</td><td>9.7</td><td>38.4</td></tr>
</tbody></table>
<div class="good"><b>看法</b>：组合层优化的收益是真实存在的（ET +4pp、单因子 +1~3pp），
但它改变不了排序——<b>模型、合成、单因子的排序与第十五轮完全一致</b>。
这也符合「IC 吃中间、组合吃两端」的教训：<code>+ILLIQ20</code> 的 IC 只有 0.04，月频 top10% 的净收益
却是 <code>ET</code>（IC 0.129）的两倍。</div>
</div>

<h2>八、结论与下一步</h2>
<div class="panel"><ul>
<li><b>1. 持有期是这批因子的“正确频率”</b>：20 日持有 IC 提高 30~50%、换手降低 30~50%，两头都对净收益有利。</li>
<li><b>2. 换手约束（buffer）要挑对象</b>：对 ET/comp4 这类宽组合有效（+2~3pp 净），对已经低换手的单因子有害。</li>
<li><b>3. 集中度：单因子越集中越好（top10%），合成要放宽（top30%）</b>，ET 不敏感。</li>
<li><b>4. 全优组合</b>：月频 20 日 + top10% + <code>+ILLIQ20</code>，out 净年化 11.7%（t 1.88，be 81bp）。</li>
<li><b>5. 瓶颈换位置了</b>：成本已被压下来（be 47~83bp），out 期 t 仍只有 1.3~1.9；
in 期同配置 t 是 4~5.5 —— <b>样本外衰减比成本更值得担心</b>。</li>
<li><b>6. 下一步可选</b>：① 把 top10% 的 20 日组合做逐年滚动 IC 监控（何时失效）；
② 补 OHLC 后把 Alpha101 与隔夜/日内纳入同一月频框架；③ 20 日持有 × 周度分批调仓（每期换 1/4）进一步平滑。</li>
</ul></div>

<p class="muted">脚本：<code>factor_lab/sprint_hold_stk.py</code>（A 持有期扫描 + B buffer + C 年度，26 秒）·
<code>sprint_hold_stk_extra.py</code>（持仓集中度，20 秒）· <code>build_hold_report.py</code>。
输出：<code>out_sprint_hold_scan.csv</code> / <code>out_sprint_hold_buffer.csv</code> / <code>out_sprint_hold_topq.csv</code> / <code>out_sprint_hold_yearly.csv</code>。2026-12-15。</p>
</div></body></html>
"""

open(OUT, 'w', encoding='utf-8').write(HTML)
print('written', OUT, len(HTML))
