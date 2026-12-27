"""第二十一轮报告：东方证券《量化研究参考系列之三：高维环境下的最优因子择时》→ 我们的 4 因子池检验
输出：/workspace/第二十一轮_高维因子择时检验.html
"""
from __future__ import annotations

import pandas as pd

H = '/workspace/etf_board/factor_lab/'
OUT = '/workspace/第二十一轮_高维因子择时检验.html'

F = pd.read_csv(H + 'out_timing_factors.csv', parse_dates=['Unnamed: 0']).rename(columns={'Unnamed: 0': 'date'})
YR = pd.read_csv(H + 'out_timing_yearly.csv').rename(columns={'Unnamed: 0': 'year'})
DG = pd.read_csv(H + 'out_timing_diag.csv')
ST = pd.read_csv(H + 'out_timing_strategies.csv')
LM = pd.read_csv(H + 'out_timing_lambda.csv')

FNAMES = ['+ILLIQ20', '-AMT20', '-MAX20', '-VOL20']
SIGCN = {'f3': '因子近 3 月收益', 'f12': '因子近 12 月收益', 'fvol6': '因子 6 月波动',
         'mkt3': '市场近 3 月收益', 'mktvol': '市场 60 日波动',
         'diffusion': '微盘扩散指数', 'flow_breadth': '资金广度(上涨占比)'}


def kpi(val, lab, note=''):
    return (f'<div class="kpi"><b>{val}</b><span>{lab}</span>'
            + (f'<em>{note}</em>' if note else '') + '</div>')


def tbl_corr():
    c = F[FNAMES].corr()
    rows = []
    for a in FNAMES:
        cells = ''.join(f'<td>{c.loc[a, b]:+.2f}</td>' for b in FNAMES)
        rows.append(f'<tr><td><code>{a}</code></td>{cells}</tr>')
    head = ''.join(f'<th>{b}</th>' for b in FNAMES)
    return ('<table><thead><tr><th></th>' + head + '</tr></thead><tbody>' + ''.join(rows) + '</tbody></table>')


def tbl_year():
    rows = []
    for _, r in YR.iterrows():
        rows.append(f"<tr><td>{int(r['year'])}</td>" + ''.join(
            f'<td>{r[k]:+.2f}%</td>' for k in FNAMES) + '</tr>')
    return ('<table><thead><tr><th>年</th>' + ''.join(f'<th>{k} 月均超额</th>' for k in FNAMES)
            + '</tr></thead><tbody>' + ''.join(rows) + '</tbody></table>')


def tbl_diag():
    p = DG.pivot_table(index=['fac', 'sig'], columns='seg', values=['corr', 't'])
    p['mx'] = p[('t', 'in')].abs()
    p = p.sort_values('mx', ascending=False).head(12).drop(columns='mx')
    rows = []
    for (fac, sig), r in p.iterrows():
        rows.append(f"<tr><td><code>{fac}</code></td><td>{SIGCN.get(sig, sig)}</td>"
                    f"<td>{r[('corr','in')]:+.2f}</td><td>{r[('t','in')]:+.2f}</td>"
                    f"<td>{r[('corr','out')]:+.2f}</td><td>{r[('t','out')]:+.2f}</td></tr>")
    return ('<table><thead><tr><th>因子</th><th>信号</th><th>corr in</th><th>t in</th>'
            '<th>corr out</th><th>t out</th></tr></thead><tbody>' + ''.join(rows) + '</tbody></table>')


def tbl_strat():
    rows = []
    for _, r in ST.iterrows():
        name = r['strategy']
        bold = name == '+ILLIQ20 单因子'
        rows.append(f"<tr><td>{'<b>' + name + '</b>' if bold else name}</td>"
                    f"<td>{r['ann']:.2f}%</td><td>{r['sharpe']:.2f}</td><td>{r['mdd']:.1f}%</td>"
                    f"<td>{r['turnover_yr']:.2f}×</td><td>{r['net_ann']:.2f}%</td>"
                    f"<td>{r['net_sharpe']:.2f}</td></tr>")
    return ('<table><thead><tr><th>策略</th><th>年化(毛)</th><th>夏普</th><th>最大回撤</th>'
            '<th>年换手</th><th>扣费年化</th><th>扣费夏普</th></tr></thead><tbody>'
            + ''.join(rows) + '</tbody></table>')


def main():
    lam_vc = LM['lam'].value_counts().to_dict()
    lam_str = ' / '.join(f'{k:g}×{v}' for k, v in sorted(lam_vc.items(), key=lambda x: -x[1])[:5])

    html = f"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>第二十一轮 · 高维环境下的最优因子择时：在我们的 4 因子池上检验</title>
<style>
:root{{--bg:#f4f6fa;--card:#fff;--ink:#1a2332;--mut:#5b6b82;--line:#e3e8f0;--blue:#2563eb;--red:#c53030}}
*{{box-sizing:border-box}} body{{margin:0;background:var(--bg);color:var(--ink);font-family:'Noto Sans CJK SC','Microsoft YaHei',system-ui,sans-serif;line-height:1.65}}
.wrap{{max-width:1240px;margin:0 auto;padding:0 22px 60px}}
header{{background:linear-gradient(135deg,#0f2b5b,#1e4e8c 55%,#2563eb);color:#fff;padding:38px 22px 32px;margin-bottom:24px}}
header .wrap{{padding:0 22px}} h1{{margin:0 0 8px;font-size:27px}}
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
</style></head><body>
<header><div class="wrap">
<h1>第二十一轮 · 东方证券《高维环境下的最优因子择时》：能帮到我们什么？</h1>
<div class="sub">#23 东方证券 2026-04-21（解读 Lehnherr, Mehta &amp; Nagel, <i>Optimal Factor Timing in a High-Dimensional Setting</i>, FAJ 2025, 81(2):51-66）·
4,348 只 A 股日线（stocks.db）· 月频 20 日 · 4 个因子腿 / 7 个信号 / 32 个择时组合 ·
in = 2020-01..2023-12、out = 2024-01..2026-09（34 期）· 单边 15bp、年化 244</div>
<div class="kpis">
{kpi('4 腿 · 2 簇', '我们的因子池', '相关 0.87（ILLIQ/AMT）、0.93（MAX/VOL）')}
{kpi('0 / 28', 'out 段 |t|&gt;2 的择时信号', 'in 段 4/28，全是 flow_breadth')}
{kpi('12.55%', '+ILLIQ20 单因子 out', '夏普 1.19；框架最好也没打过')}
{kpi('4.77%', '验证选 λ 的择时（多空）', '夏普 0.52；扣费 2.95%')}
{kpi('9.45×', 'λ=0 择时的年换手', '净收益 4.26%（单因子 12.39%）')}
</div></div></header>
<div class="wrap">

<h2>一、结论</h2>
<div class="panel"><ul>
<li><b>这篇是「反鸡汤」：高维自由择时在样本外会失败，要做就「低维 + 强收缩 + 验证集」。</b>
它把因子择时写成 <code>g<sub>ik,t</sub> = z<sub>k,t−1</sub> · f<sub>i,t</sub></code>（因子收益 × 滞后信号）的择时组合，
于是动态择时变成对这 (I·K+I) 个组合的<b>静态均值方差优化</b>；再用三层收缩（Ledoit-Wolf 协方差、权重 ridge <code>(Σ+λ/T·D)<sup>−1</sup>μ</code>、
总敞口归一）和 12 个月验证集选 λ。研报数字：FF 四因子 out 夏普 0.81、131 因子 1.48，相对静态最优 +0.25~0.30。</li>
<li><b>但它对我们的直接帮助很小——因为我们的输入不满足它的前提：</b>
我们只有<b>一个小盘流动性族</b>（ILLIQ / AMT / MAX / VOL 两两相关 0.87、0.93，实际是 2 个簇），
没有价值/动量/盈利那种「风格分散」可供轮动；训练样本 51 个月 vs 论文 37 年；也没有信用利差、收益率曲线、估值价差这些信号。
<b>因子择时不是我们当前瓶颈的对症药</b>——我们的瓶颈是「单个因子的 out 衰减」和「2024 弱年」，那更接近市场择时（第 18 轮已试过：是风险开关，不是 alpha）。</li>
<li><b>真的跑了一遍：没有择时信号，收缩框架自己也选择「退化为静态」。</b>
4 个因子 × 7 个信号 = 28 个回归检验：in 段有 4 个 |t|&gt;2（全是 <code>flow_breadth</code>，t 2.30~3.01），
<b>out 段 0 个</b>（最大 |t| 1.40）；把信号放进完整框架、λ 由 12 个月验证集选，
out 2024-01..2026-09：<b>+ILLIQ20 单因子 12.55%/夏普 1.19，4 因子等权 5.86%/0.51，静态 MVO 9.37%/1.03，
择时（多空）4.77%/0.52、扣费 2.95%，择时（纯多）12.28%/0.98、扣费 10.86%</b>——没有一个组合打过单因子。</li>
<li><b>框架的「收缩」确实在工作：</b>λ=0（只做 LW 协方差、不收缩权重）时择时组合年换手 <b>9.45×</b>、out 毛 7.09%、扣费 4.26%；
λ 越大越接近静态 MVO；验证集在 34 期里多次选到 λ=1e6（完全退化为静态）。
这正是论文想说的：<b>在噪声面前，最优动作是「别择时」</b>。</li>
<li><b>真正能拿走的两个零件</b>（等我们有了 2~3 个<u>真正低相关</u>的准入因子再用）：
① <b>timing portfolio 表示</b>：<code>h<sub>i,t</sub> = Σ<sub>k</sub> w<sub>ik</sub> z<sub>k,t−1</sub></code>，
把「多个信号 × 多个因子」融合进一次静态 MVO，比我们第 20 轮手工固定 α=0.2 插值更系统；
② <b>λ 由验证集定、换手进目标函数</b>的纪律：以后做多因子合成时，用验证集决定「信新因子几分」，而不是拍 α。
（本轮样本只有 51 个月训练，λ 选择本身也不稳，先用它当护栏、别当印钞机。）</li>
</ul></div>

<div class="quote"><b>和前面几轮对一下</b>：第 18 轮（华福微盘择时）试的是「<b>市场择时</b>」——MA15+底部当 +ILLIQ20 的开关，2024-26 夏普 0.88→1.90 但 2020-23 年化 33.7%→16.6%，结论是「风险开关，不是 alpha」。
第 21 轮（本篇）试的是「<b>因子择时</b>」——同一族 4 个因子之间轮动，out 无信号、框架退化为静态。两条路都指向同一个结论：<b>我们的 alpha 在截面上，不在时序上</b>。</div>

<h2>二、研报讲了什么（以及它没说的）</h2>
<div class="panel">
<h3>核心四步</h3>
<ul>
<li><b>因子与信号</b>：三档因子（FF 四因子 / 大盘版 / Jensen 131 因子）；两类信号（5 个宏观：实际利率、期限斜率、利率变化、3 月市场收益、Baa-Treasury 利差；
6 个因子特有：3m/12m 因子收益、3m 日频波动、B/M、资产增长、盈利价差）+ 常数项；月末 z-score 标准化。</li>
<li><b>择时组合</b>：<code>g<sub>ik,t</sub> = z<sub>k,t−1</sub> · f<sub>i,t</sub></code>。因子权重 <code>h<sub>i,t</sub> = Σ<sub>k</sub> w<sub>ik</sub> z<sub>k,t−1</sub></code>，
所以优化的是固定权重 w，不需要每月重新解一个嵌套的「预测→优化」问题。</li>
<li><b>三层收缩</b>：① Ledoit-Wolf 协方差；② 权重 ridge：<code>w = (Σ̂ + λ/T · D̂)<sup>−1</sup> μ̂</code>（D̂ 为择时组合方差对角阵，λ 用扩展窗口 + 累计验证集选）；
③ 总敞口归一（|h| 合计 = 1，纯因子轮动、不加杠杆）。</li>
<li><b>结果</b>：1986-2022 样本外，FF4 夏普 0.81、大盘 0.56、131 因子 1.48；扣费后 1.31~1.35；131 因子换手 11.12→2.36、成本 111→24bp。
研报自己也列了 5 条风险提示（模型失效、极端市场、美股迁移、交易成本、λ 对验证集敏感）。</li>
</ul>
<p class="muted">注意：这是东方证券对 FAJ 论文的<b>解读报告</b>（17 页），不是原创实证；所有数字来自美股长样本。它给 A 股的四条本土化建议（社融/北向/两融信号、非线性项、行业市值中性化、缩短验证窗）都还停留在「建议」。</p>
</div>

<h2>三、在我们的数据上怎么做</h2>
<div class="panel">
<h3>因子池：4 个「同族」因子腿（月频 20 日 top10% 多头 − 全池等权，%）</h3>
<p>沿用第 16 轮口径：4,348 只 A 股、每 20 个交易日调仓、tradable（raw≥2 元、20 日均额≥1e7、剔除涨跌停）；因子取 top10% 等权多头相对全池等权的 20 日超额。
不用 <code>LIMIT20</code>：<b>86%</b> 的股票-日 20 日涨停次数为 0，百分位排名在并列值上打不出 top10%（第 5 轮它是「排除规则」不是多头因子）。</p>
<div class="two">
<div><div class="scroll">{tbl_year()}</div></div>
<div><div class="scroll">{tbl_corr()}</div></div>
</div>
<p class="muted">读法：ILLIQ 与 AMT 相关 0.87（流动性/成交额簇），MAX 与 VOL 相关 0.93（尾部/波动簇），两簇之间只有 0.17~0.42。
「因子择时」需要的是风格之间低相关，我们这里是 <b>2 个簇、其中 1 个（流动性）是主力</b>——轮动空间天然很小。</p>
</div>

<div class="panel">
<h3>信号与择时组合</h3>
<ul>
<li><b>因子特有</b>（逐因子）：近 3 月 / 12 月因子收益、6 月因子波动；<b>市场</b>：微盘指数近 3 月收益、60 日波动、扩散指数、资金广度（上涨占比）。
全部用扩展窗口 z-score（只用 t 之前的数据，clip ±3）。</li>
<li>共 4 × 7 + 4（常数块）= <b>32 个择时组合</b>，训练期 51 个月（2019-10..2023-12）、OOS 34 个月（2024-01..2026-09）。</li>
</ul>
</div>

<h2>四、结果：没有择时信号，框架自动收缩到静态</h2>
<div class="panel">
<h3>4.1 先看信号有没有预测力（回归 t：f<sub>i,t</sub> ~ z<sub>i,k,t−1</sub>）</h3>
<div class="scroll">{tbl_diag()}</div>
<p class="muted">in 段（48 期）|t| 最大的 4 个全是「资金广度 → 4 个因子」（t 2.30~3.01），
但 out 段（34 期）<b>全部 t &lt; 1.5</b>、最大 |t| 1.40；其余信号 in/out 都不显著。
28 个检验在 in 段有 4 个 |t|&gt;2，按多重检验看只是刚好在噪声边缘；out 段 0/28。</p>
</div>

<div class="panel">
<h3>4.2 完整框架的样本外结果（2024-01 ~ 2026-09）</h3>
<div class="scroll">{tbl_strat()}</div>
<p class="muted">口径：因子组合本身是「top10% 多头 − 全池等权」，换手成本按 30bp × 权重变动扣；
「静态 MVO」= λ→∞（只有常数块）；「择时 λ 验证」= 每期用扩展窗口重估、最近 12 个月验证集选 λ（网格 0~1e6）。
<b>所有择时/合成版本都低于 +ILLIQ20 单因子（12.55%，扣费 12.39%）</b>；
无收缩（λ=0）的择时年换手 9.45×、扣费后只剩 4.26%——高维自由择时的失败在 A 股上一样成立。</p>
</div>

<div class="panel">
<h3>4.3 λ 选择：验证集频繁选到「最大收缩」</h3>
<p>34 个 OOS 月的 λ 选择：<code>{lam_str}</code>；λ=1e6 意味着权重只剩常数块（完全退化为静态 MVO）。
λ 的选择本身也不稳（这正好呼应研报风险提示第 5 条：λ 依赖验证集设计）。</p>
</div>

<h2>五、对我们的因子研究意味着什么</h2>
<div class="panel">
<div class="good"><b>可以拿走的（方法层）</b>
<ul>
<li><b>多因子/多信号合成的统一写法</b>：把每个信号 × 因子做成 timing portfolio，一次静态 MVO 得到 <code>h<sub>i,t</sub>=Σ w<sub>ik</sub> z<sub>k,t−1</sub></code>。
以后有 2~3 个<u>真正低相关</u>的准入因子（如第 20 轮的 GFN 候选 <code>std(std(lv,60),5)</code>、<code>std(delta(la,60),5)</code> 若过门槛），
用这套替代「固定 α=0.2 插值」；λ 用验证集选、把换手放进目标。</li>
<li><b>「默认不择时」的护栏</b>：框架在无信号时会自动收缩到静态（λ 选大），可作为以后所有择时/轮动想法的<b>标准对照组</b>——
先问「它比我直接静态持有 +ILLIQ20 好吗？好过 12.55%/1.19 再说」。</li>
</ul></div>
<div class="quote"><b>不能拿走的（我们的约束）</b>
<ul>
<li><b>它不是「救 +ILLIQ20」的工具</b>：我们没有多个风格、51 个月训练、也没有宏观/估值价差信号；研报的 0.81/1.48 是美股 37 年、4~131 个因子的结果，不能外推。</li>
<li><b>时序上的机会我们已经系统试过两次</b>：第 18 轮市场择时（风险开关，不是 alpha）+ 本轮因子择时（无信号）。
继续沿「预测因子收益」方向投入的边际收益很低；<b>alpha 仍在截面选股</b>（第 16 轮 +ILLIQ20、第 20 轮 +GFN 小权重插值）。</li>
</ul></div>
</div>

<p class="muted" style="margin-top:26px">数据与代码：<code>factor_lab/timing/sprint_timing.py</code>（13s 重跑）· 输出 <code>out_timing_factors.csv</code> /
<code>out_timing_diag.csv</code> / <code>out_timing_strategies.csv</code> / <code>out_timing_lambda.csv</code> ·
口径沿用第 16/18/20 轮：244 天、20 日持有、top10%、单边 15bp。因子择时在 2019-10 起可用（f12 信号需 12 个月历史）。
生成于 2026-12-27。</p>
</div></body></html>"""
    open(OUT, 'w', encoding='utf-8').write(html)
    print('written', OUT, len(html))


if __name__ == '__main__':
    main()
