"""第十四轮报告：特征工程 × 各种模型 × 异构融合（灵均 Kaggle 复盘落地）
输出 /workspace/第十四轮_特征工程模型融合报告.html
"""
from __future__ import annotations

import pandas as pd

HERE = '/workspace/etf_board/factor_lab/'
OUT = '/workspace/第十四轮_特征工程模型融合报告.html'

B = pd.read_csv(HERE + 'out_sprint_fe_blocks.csv')
M = pd.read_csv(HERE + 'out_sprint_fe_models.csv')
S = pd.read_csv(HERE + 'out_sprint_fe_seq.csv')
C = pd.read_csv(HERE + 'out_sprint_fe_modelcorr.csv', index_col=0)
SC = pd.read_csv(HERE + 'out_sprint_fe_singlescan.csv')


def pct(x):
    return f'{x * 100:.2f}%'


def tbl_blocks():
    rows = []
    names = {'rk': 'rk（组内 rank）', '+z': '+ 截面 z-score', '+ts': '+ 时序（d5/lag20/ma20/ewm）',
             '+hist': '+ 历史基线 zh', '+cal': '+ 日历特征'}
    for _, r in B.iterrows():
        rows.append(f"<tr><td>{names.get(r['name'], r['name'])}</td><td>{int(r['n_feat'])}</td>"
                    f"<td>{pct(r['ann'])}</td><td>{r['t']}</td><td>{r['to']}</td>"
                    f"<td>{pct(r['net'])}</td><td>{r['ic']:.4f}</td><td>{r['t_ic']}</td></tr>")
    return '<table><thead><tr><th>特征块</th><th>列数</th><th>毛年化</th><th>t</th><th>换手×/年</th>' \
           '<th>净年化</th><th>IC</th><th>t_IC</th></tr></thead><tbody>' + ''.join(rows) + '</tbody></table>'


def tbl_models():
    mm = {r['name']: r for _, r in M.iterrows()}
    vv = {r['name']: r for _, r in S.iterrows()}
    alld = {**vv, **mm}
    order = ['ridge', 'xgb', 'hgb', 'et', 'mlp', 'gru', 'tcn']
    label = {'ridge': 'Ridge（线性）', 'xgb': 'XGBoost（树 boosting）', 'hgb': 'HistGB（sklearn boosting）',
             'et': 'ExtraTrees（bagging 森林）', 'mlp': 'MLP（64,32）',
             'gru': 'GRU（12周 × 24特征）', 'tcn': 'TCN（12周 × 24特征）'}
    val_t = {'ridge': '0.98', 'xgb': '-1.21', 'hgb': '-0.83', 'et': '-0.93', 'mlp': '0.67'}
    rows = []
    for k in order:
        r = alld[k]
        e = alld.get(k + '_ew2')
        rows.append(f"<tr><td>{label[k]}</td><td>{pct(r['ann'])}</td><td>{r['t']}</td><td>{r['to']}</td>"
                    f"<td>{pct(r['net'])}</td><td>{r['ic']:.4f}</td><td>{r['t_ic']}</td>"
                    f"<td>{e['t'] if e is not None else '—'}</td><td>{val_t.get(k, '—')}</td></tr>")
    return '<table><thead><tr><th>模型</th><th>毛年化</th><th>t</th><th>换手×/年</th><th>净年化</th>' \
           '<th>IC</th><th>t_IC</th><th>ew2 后 t</th><th>2023 验证 t</th></tr></thead><tbody>' + ''.join(rows) + '</tbody></table>'


def tbl_ens():
    rows = []
    for nm, lab in [('ens_equal', '等权 rank 平均（5 模型）'), ('ens_icw', '2023 验证 IC 加权（退化为 MLP）'),
                    ('ens_equal_ew2', '等权 rank 平均 + 平滑')]:
        r = M[M.name == nm].iloc[0]
        rows.append(f"<tr><td>{lab}</td><td>{pct(r['ann'])}</td><td>{r['t']}</td><td>{r['to']}</td>"
                    f"<td>{pct(r['net'])}</td><td>{r['ic']:.4f}</td><td>{r['t_ic']}</td></tr>")
    return '<table><thead><tr><th>融合方式</th><th>毛年化</th><th>t</th><th>换手×/年</th><th>净年化</th>' \
           '<th>IC</th><th>t_IC</th></tr></thead><tbody>' + ''.join(rows) + '</tbody></table>'


def tbl_corr():
    h = '<table><thead><tr><th></th>' + ''.join(f'<th>{c}</th>' for c in C.columns) + '</tr></thead><tbody>'
    for i, r in C.iterrows():
        h += f'<tr><td><b>{i}</b></td>' + ''.join(f'<td>{r[c]:.2f}</td>' for c in C.columns) + '</tr>'
    return h + '</tbody></table>'


def tbl_scan():
    top = SC.reindex(SC.t_out.abs().sort_values(ascending=False).index).head(12)
    rows = []
    for _, r in top.iterrows():
        rows.append(f"<tr><td><code>{r['feat']}</code></td><td>{r['suf']}</td><td>{r['ic_in']:.4f}</td>"
                    f"<td>{r['t_in']:.2f}</td><td>{r['ic_out']:.4f}</td><td>{r['t_out']:.2f}</td></tr>")
    return '<table><thead><tr><th>特征</th><th>变换</th><th>IC_in</th><th>t_in</th><th>IC_out</th>' \
           '<th>t_out</th></tr></thead><tbody>' + ''.join(rows) + '</tbody></table>'


def kpi(name, val, lab, color=''):
    return f'<div class="kpi"><b style="{color}">{val}</b><span>{lab}</span></div>'


HTML = f"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>第十四轮 · 特征工程 × 各种模型 × 异构融合</title>
<style>
:root{{--bg:#f4f6fa;--card:#fff;--ink:#1a2332;--mut:#5b6b82;--line:#e3e8f0;--blue:#2563eb;--red:#c53030}}
*{{box-sizing:border-box}} body{{margin:0;background:var(--bg);color:var(--ink);font-family:'Noto Sans CJK SC','Microsoft YaHei',system-ui,sans-serif;line-height:1.65}}
.wrap{{max-width:1240px;margin:0 auto;padding:0 22px 60px}}
header{{background:linear-gradient(135deg,#0f2b5b,#1e4e8c 55%,#2563eb);color:#fff;padding:38px 22px 32px;margin-bottom:24px}}
header .wrap{{padding:0 22px}} h1{{margin:0 0 8px;font-size:28px}}
.sub{{opacity:.88;font-size:14.5px}} .kpis{{display:flex;gap:14px;margin-top:20px;flex-wrap:wrap}}
.kpi{{background:rgba(255,255,255,.13);border:1px solid rgba(255,255,255,.22);border-radius:12px;padding:12px 18px;min-width:150px}}
.kpi b{{display:block;font-size:25px;line-height:1.2}} .kpi span{{font-size:12.5px;opacity:.86}}
h2{{font-size:21px;margin:34px 0 14px;padding-left:11px;border-left:5px solid var(--blue)}}
.panel{{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px 22px;box-shadow:0 2px 8px rgba(20,40,80,.04);margin-bottom:18px}}
.quote{{background:#fff8e6;border-left:4px solid #d69e2e;padding:12px 16px;border-radius:8px;margin:12px 0;font-size:14.5px}}
table{{width:100%;border-collapse:collapse;font-size:13px;background:#fff}}
th{{background:#eef3fb;color:#203a5c;text-align:left;padding:8px 9px;border-bottom:2px solid #d7e2f2;white-space:nowrap}}
td{{padding:7px 9px;border-bottom:1px solid #eef1f6;vertical-align:top}}
tr:hover td{{background:#f7faff}}
code{{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;background:#f1f5f9;padding:1px 5px;border-radius:4px}}
ul{{margin:8px 0 8px 18px;padding:0}} li{{margin:5px 0}}
.muted{{color:var(--mut);font-size:13px}}
.bad{{color:var(--red);font-weight:600}} .ok{{color:#166534;font-weight:600}}
</style></head><body>
<header><div class="wrap">
<h1>第十四轮 · 特征工程 × 各种模型 × 异构融合</h1>
<div class="sub">灵均 Kaggle 复盘落地 · 199 基础因子 × 7 变换 = 1369 特征 · 周频 5 日 · train 2020-2023 / out 2024-2026 · 5bp · top20%</div>
<div class="kpis">
{kpi('199×7', '1369', '特征（变换族）')}
{kpi('7', '7', '模型家族 + 2 序列模型')}
{kpi('0', '0', 'out t &gt; 1.5 的模型', 'color:#ffe08a')}
{kpi('−0.09', '−0.09', '最好模型的 t（ET 平滑后）')}
{kpi('65/1369', '65', '|t_out|&gt;2 的单特征 ≈ 零假设 5%')}
</div></div></header>
<div class="wrap">

<h2>一、结论</h2>
<div class="panel"><ul>
<li><b>特征工程不救</b>：只有 +截面 z-score 比 rk 略好（t 0.36 → 0.86），加时序（d5/lag20/ma20/ewm）、
历史基线（zh）、日历全部变差。单特征扫描 1369 个变换特征：|t_out|&gt;2 的 65 个 ≈ 5% 零假设。</li>
<li><b>各种模型都失败</b>：Ridge / XGBoost / HistGB / ExtraTrees / MLP / GRU / TCN，out t 全在 −1.4~+0.2，
毛年化 −5.2%~+1.2%，扣成本后全是负；2023 验证期大多也为负（不是样本外过拟合，是特征矩阵里就没信号）。</li>
<li><b>异构融合不提升</b>：模型间分数相关 0.08~0.62（确实异构），等权 rank 平均 t −0.43、平滑后 −0.50，
不如最好的单模型（ET：−0.18 / 平滑后 −0.09）；IC 加权被 2023 验证期全负权重击穿，退化成 MLP。</li>
<li>与上一轮月频 <code>sprint_ml</code>（Ridge −3.95%/年、HGB −4.85%/年）结论一致：
<b>ETF 指数横截面上 5 日收益预测 ⇒ 没有可用信号</b>，文章的「特征工程+异构融合」是放大器不是发动机。</li>
</ul></div>

<h2>二、实验设计</h2>
<div class="panel">
<p>199 个基础因子（98 个 factors.py 因子 + 101 个 Alpha101）各自生成 7 个变换 → <b>1369 维</b> 周频特征（每 5 个交易日一个采样点，410 周 × 473 指数）。
标签：未来 5 日收益的组内 rank − 0.5。训练 2020-01..2023-12（33,383 行），检验 2024-01..2026-11（44,074 行）。
评估与 <code>sprint_lib.Ctx</code> 同口径：组内 rank top20% 多头超额、双边 5bp、年化换手。</p>
<p class="muted">变换：<code>rk</code> 截面组内 rank · <code>z</code> 截面 z-score（winsor ±3）· <code>d5</code> 5 日 rank 差 ·
<code>lag20</code> 20 日前 rank · <code>ma20</code> 20 日 rank 均值 · <code>ewm</code> EMA(halflife=5) ·
<code>zh</code> (rk − 250 日均值)/250 日 std 历史基线 · 另有 4 个日历标量（月 sin/cos、星期、月内日）。</p>
</div>

<h2>三、A 特征工程消融（HistGB 固定参数）</h2>
<div class="panel">
{tbl_blocks()}
<div class="quote">只有 <b>rk → +z</b> 有微弱改善（毛 1.26%→3.60%、t 0.36→0.86、IC 0.0222→0.0269），
后面每加一块都在变差——1369 维下树模型把训练期噪声全学了。换手 58~65×/年，毛超额连成本都不够。</div>
</div>

<h2>四、单特征扫描（1369 个变换特征 × 周频 IC）</h2>
<div class="panel">
<p><b>|t_out| &gt; 2：65 / 1369 = 4.7%</b>（零假设 5%）；in/out 同号率 60.9%；七类变换的中位 t_out 全在 ±0.35 内
（rk 0.35 / d5 0.30 / zh 0.26 / ewm 0.24 / ma20 0.15 / z 0.06 / lag20 −0.16）。最高的一批：</p>
{tbl_scan()}
</div>

<h2>五、B 各种模型（全 1369 特征，out）</h2>
<div class="panel">
{tbl_models()}
<p class="muted">ew2 = 预测再过 halflife 2 周的 EWMA（对应单因子的 EMA10 平滑）；「2023 验证 t」= 用 2020-2022 训练、预测 2023。</p>
<div class="quote">七种模型没有一个 out t 为正：最好的 GRU 毛年化 +1.20%（t 0.19），ET −1.09%（t −0.18）。
换手 45~70×/年，净年化 −3.2%~−11.5%。平滑把换手降到 17~34×/年，毛超额同样转负。</div>
</div>

<h2>六、C 异构融合</h2>
<div class="panel">
<div style="display:flex;gap:24px;flex-wrap:wrap">
<div style="min-width:280px"><h3 style="font-size:15px;margin:0 0 8px">模型分数相关（out 期日 spearman 均值）</h3>{tbl_corr()}</div>
<div style="flex:1;min-width:320px"><h3 style="font-size:15px;margin:0 0 8px">融合结果</h3>{tbl_ens()}</div>
</div>
<div class="quote">模型确实异构（树 vs MLP 只有 0.08~0.10，树之间 0.49~0.62），但融合后介于中游，无法超越最佳单模型；
「2023 验证 IC 加权」因为只有 MLP 的验证 IC 为正（0.005）直接退化成 MLP。信号不存在时，融合抬不动。</div>
</div>

<h2>七、四条结论</h2>
<div class="panel"><ul>
<li><b>1. 特征工程是有前提的</b>：论文里高质量特征的前提是短周期微观结构信号真实存在（竞赛数据有做市/盘口类信息）。
在 473 条指数、周频 5 日预测的 ETF 面板上，信噪比低到任何变换都被噪声淹没。</li>
<li><b>2. 模型选择也没有区别</b>：线性、三类树、MLP、GRU、TCN 的 out t 全部落在 −1.4~+0.2；2023 验证期也大多为负。
与上一轮 <code>sprint_ml</code> 月频结论一致，换周频、换模型、加特征工程都不改变。</li>
<li><b>3. 异构融合是放大器不是发动机</b>：相关性确实低，但融合表现介于中游、落后于最佳单模型。</li>
<li><b>4. 成本是第二道杀手</b>：周频 top20% 的 ML 分数换手 45~70×/年，成本 4.5~7%/年；
平滑到 17~34× 之后，毛超额也跟着变负——不存在「高换手 + 高毛alpha」可以互相补的组合。</li>
</ul></div>

<p class="muted">脚本：<code>factor_lab/sprint_fe.py</code>（特征工程缓存 57s）· <code>sprint_fe_models.py</code>（消融+模型+融合 184s）·
<code>sprint_fe_seq.py</code>（GRU/TCN 89s）· 输出：<code>out_sprint_fe_blocks.csv</code> / <code>out_sprint_fe_models.csv</code> /
<code>out_sprint_fe_seq.csv</code> / <code>out_sprint_fe_modelcorr.csv</code> / <code>out_sprint_fe_singlescan.csv</code>。2026-12-15。</p>
</div></body></html>
"""

open(OUT, 'w', encoding='utf-8').write(HTML)
print('written', OUT, len(HTML))
