"""第十五轮报告：个股版 特征工程 × 各种模型 × 异构融合
输出 /workspace/第十五轮_个股特征工程模型融合报告.html
"""
from __future__ import annotations

import pandas as pd

HERE = '/workspace/etf_board/factor_lab/'
OUT = '/workspace/第十五轮_个股特征工程模型融合报告.html'

B = pd.read_csv(HERE + 'out_sprint_fe_stk_blocks.csv')
M = pd.read_csv(HERE + 'out_sprint_fe_stk_models.csv')
S = pd.read_csv(HERE + 'out_sprint_fe_stk_single.csv')
X = pd.read_csv(HERE + 'out_sprint_fe_stk_extra.csv')
C = pd.read_csv(HERE + 'out_sprint_fe_stk_modelcorr.csv', index_col=0)
Y = pd.read_csv(HERE + 'out_sprint_fe_stk_yearly.csv', index_col=0)
IMP = pd.read_csv(HERE + 'out_sprint_fe_stk_importance.csv', index_col=0)


def pct(x):
    return f'{x * 100:.2f}%'


def tbl_single():
    rows = []
    for _, r in S.iterrows():
        rows.append(f"<tr><td><code>{r['name']}</code></td><td>{pct(r['ann'])}</td>"
                    f"<td>{r['t']}</td><td>{r['to']}</td><td>{pct(r['net'])}</td>"
                    f"<td>{r['ic']:.4f}</td><td>{r['t_ic']}</td></tr>")
    return ('<table><thead><tr><th>单因子（top20% 方向）</th><th>毛年化</th><th>t</th><th>换手×/年</th>'
            '<th>净年化</th><th>IC</th><th>t_IC</th></tr></thead><tbody>' + ''.join(rows) +
            '</tbody></table>')


def tbl_blocks():
    names = {'rk': 'rk（74 个基础因子截面 rank）', '+z': '+ 截面 z-score',
             '+ts': '+ 时序（d5/lag20/ma20/ewm）', '+hist': '+ 历史基线 zh', '+cal': '+ 日历特征'}
    rows = []
    for _, r in B.iterrows():
        rows.append(f"<tr><td>{names.get(r['name'], r['name'])}</td><td>{int(r['n_feat'])}</td>"
                    f"<td>{pct(r['ann'])}</td><td>{r['t']}</td><td>{r['to']}</td>"
                    f"<td>{pct(r['net'])}</td><td>{r['ic']:.4f}</td><td>{r['t_ic']}</td></tr>")
    return ('<table><thead><tr><th>特征块</th><th>列数</th><th>毛年化</th><th>t</th><th>换手×/年</th>'
            '<th>净年化</th><th>IC</th><th>t_IC</th></tr></thead><tbody>' + ''.join(rows) +
            '</tbody></table>')


def tbl_models():
    mm = {r['name']: r for _, r in M.iterrows()}
    order = ['ridge', 'xgb', 'hgb', 'et', 'mlp']
    label = {'ridge': 'Ridge（线性）', 'xgb': 'XGBoost（树 boosting）',
             'hgb': 'HistGB（sklearn boosting）', 'et': 'ExtraTrees（bagging 森林）',
             'mlp': 'MLP（64,32）'}
    rows = []
    for k in order:
        r = mm[k]
        e = mm.get(k + '_ew2')
        rows.append(
            f"<tr><td>{label[k]}</td><td>{pct(r['ann'])}</td><td>{r['t']}</td><td>{r['to']}</td>"
            f"<td>{pct(r['net'])}</td><td>{r['ic']:.4f}</td><td>{r['t_ic']}</td>"
            f"<td>{pct(e['net']) if e is not None else '—'}</td>"
            f"<td>{r['val_t'] if pd.notna(r['val_t']) else '—'}</td></tr>")
    return ('<table><thead><tr><th>模型（全 525 特征）</th><th>毛年化</th><th>t</th><th>换手×/年</th>'
            '<th>净年化</th><th>IC</th><th>t_IC</th><th>ew2 平滑后净</th><th>2023 验证 t</th></tr></thead>'
            '<tbody>' + ''.join(rows) + '</tbody></table>')


def tbl_extra():
    rows = []
    lab = {'rk_et': 'ET · 仅 74 个基础 rk', 'rk_et_ew2': 'ET · 仅 rk，平滑',
           'rk_xgb': 'XGB · 仅 74 个基础 rk', 'rk_xgb_ew2': 'XGB · 仅 rk，平滑',
           'rkz_et': 'ET · rk+z（148）', 'rkz_et_ew2': 'ET · rk+z，平滑',
           'comp4': '手工 4 因子 rank 合成', 'comp4_ew2': '手工合成，平滑'}
    for _, r in X.iterrows():
        rows.append(f"<tr><td>{lab.get(r['name'], r['name'])}</td><td>{int(r['n_feat']) if pd.notna(r['n_feat']) else '4'}</td>"
                    f"<td>{pct(r['ann'])}</td><td>{r['t']}</td><td>{r['to']}</td>"
                    f"<td>{pct(r['net'])}</td><td>{r['ic']:.4f}</td><td>{r['t_ic']}</td></tr>")
    return ('<table><thead><tr><th>补充实验</th><th>列数</th><th>毛年化</th><th>t</th><th>换手×/年</th>'
            '<th>净年化</th><th>IC</th><th>t_IC</th></tr></thead><tbody>' + ''.join(rows) +
            '</tbody></table>')


def tbl_ens():
    mm = {r['name']: r for _, r in M.iterrows()}
    rows = []
    for nm, lab in [('ens_equal', '等权 rank 平均（5 模型）'),
                    ('ens_icw', '2023 验证 IC 加权'),
                    ('ens_equal_ew2', '等权 rank 平均 + 平滑')]:
        r = mm[nm]
        rows.append(f"<tr><td>{lab}</td><td>{pct(r['ann'])}</td><td>{r['t']}</td><td>{r['to']}</td>"
                    f"<td>{pct(r['net'])}</td><td>{r['ic']:.4f}</td><td>{r['t_ic']}</td></tr>")
    return ('<table><thead><tr><th>融合方式</th><th>毛年化</th><th>t</th><th>换手×/年</th><th>净年化</th>'
            '<th>IC</th><th>t_IC</th></tr></thead><tbody>' + ''.join(rows) + '</tbody></table>')


def tbl_corr():
    h = '<table><thead><tr><th></th>' + ''.join(f'<th>{c}</th>' for c in C.columns) + '</tr></thead><tbody>'
    for i, r in C.iterrows():
        h += f'<tr><td><b>{i}</b></td>' + ''.join(f'<td>{r[c]:.2f}</td>' for c in C.columns) + '</tr>'
    return h + '</tbody></table>'


def tbl_yearly():
    rows = []
    for y, r in Y.iterrows():
        rows.append(f"<tr><td><b>{y}</b></td>" +
                    ''.join(f'<td>{pct(r[c])}</td>' for c in Y.columns) + '</tr>')
    head = ''.join(f'<th>{c}</th>' for c in Y.columns)
    return ('<table><thead><tr><th>年 · 毛年化</th>' + head + '</tr></thead><tbody>' +
            ''.join(rows) + '</tbody></table>')


def tbl_imp():
    top = IMP.head(12)
    rows = []
    for k, r in top.iterrows():
        rows.append(f"<tr><td><code>{k}</code></td><td>{float(r.iloc[0]) * 100:.2f}%</td></tr>")
    return ('<table><thead><tr><th>特征（XGB gain）</th><th>占比</th></tr></thead><tbody>' +
            ''.join(rows) + '</tbody></table>')


def kpi(val, lab, color=''):
    return f'<div class="kpi"><b style="{color}">{val}</b><span>{lab}</span></div>'


HTML = f"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>第十五轮 · 个股版 特征工程 × 各种模型 × 异构融合</title>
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
h3{{font-size:15px;margin:0 0 8px}}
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
<h1>第十五轮 · 个股版 特征工程 × 各种模型 × 异构融合</h1>
<div class="sub">灵均 Kaggle 复盘落地（二）· 4,348 只 A 股 × 77 基础因子 × 7 变换 = 525 特征 · 周频 5 日 · train 2020-2023 / out 2024-01..2026-11 · 单边 15bp · top20%</div>
<div class="kpis">
{kpi('4,348 × 381', '4,348 股 / 381 周', '个股截面（第十四轮是 473 条指数）')}
{kpi('525', '525', '特征 = 77 因子 × 7 变换 + 4 日历')}
{kpi('0.095', '0.095', '最好模型 IC（t_IC 5.94）· ETF 面板是 0.006')}
{kpi('+8.55%', '+8.55%', '单因子 +ILLIQ20 净年化（t 1.87）')}
{kpi('+4.19%', '+4.19%', '最好模型净年化（rk_et 平滑）· 仍未打过单因子')}
</div></div></header>
<div class="wrap">

<h2>一、结论</h2>
<div class="panel"><ul>
<li><b>换到个股，IC 立刻变真，但组合端还是薄</b>：模型 IC 0.08~0.095、t_IC 5.8~6.4（ETF 指数面板 0.006 / t 0.4）。
可 top20% 多头的毛超额年化只有 1.4%~9.4%、t 0.2~1.4；扣 15bp 成本后最好的 ML 策略净 +3.5%~+4.2%，
<b>仍不如最简单的单因子 +ILLIQ20（+12.4% 毛 / +8.6% 净，t 1.87）和 −AMT20（+11.2% / +7.7%）</b>。</li>
<li><b>特征工程照样「越加越差」</b>：74 个基础 rank 的 HistGB 毛 t 1.39（IC 0.083，t_IC 6.37）→ 加 z 1.26 →
加时序 0.32 → 加历史基线 0.65 → 加日历 0.22；IC 一路掉到 0.066。模型端也复现：ET 只用 74 个 rk 净 +3.49%，
用全 525 特征只剩 +1.66%。</li>
<li><b>模型排序：ExtraTrees 最好，其他都不如</b>：ET 毛 7.8%、换手 20.6×、净 +1.7%、IC 0.092；平滑后净 +3.2%。
XGB / Ridge / MLP / HistGB 净全是负。异构融合（等权 t 0.81、IC 加权 t 0.79）不如最好的单模型。</li>
<li><b>根因</b>：IC 是「中间段」的秩相关，组合吃的是「两端」。这批 5 日信号几乎都长在流动性/小市值（AMT20、ILLIQ20）
与短期极端收益（MAX5、REV10）上——XGB 重要性前列全是这几家的变换；模型只是把它们重新排了一遍，却背上了 20~40× 的换手。</li>
</ul></div>

<h2>二、实验设计</h2>
<div class="panel">
<p>数据：<code>stocks.db</code>（close / close_adj / volume，2017-01 起，到 2026-11-05）。amount ≈ 不复权收盘 × volume。
因为库里没有 OHLC，只用 <b>不依赖 open/high/low 的 75 个 factors.py 因子</b>，再加第四/五轮验证过的 <b>AMT20、LIMIT20</b>
= 77 个基础因子；每个因子 × 7 变换（rk / z / d5 / lag20 / ma20 / ewm / zh）+ 4 个日历特征，
3 个因子（RUV / VPS / UPDN_VOL）仅 ewm 通过覆盖率门槛，实得 <b>525 列</b>。</p>
<p>周频网格 381 周（2019-01 ~ 2026-11-04），y = 未来 5 日收益（close t+1 → t+6）的横截面 rank − 0.5。
可交易过滤 = 不复权价 ≥ 2、20 日均成交额 ≥ 1000 万、当日非涨跌停（创业板/科创板 19.5%，其余 9.5%）。
训练 2020-01..2023-12（194 周，抽 30% 样本 = 206,829 行），检验 2024-01..2026-11（138 周，558,513 个有效格）。</p>
<p class="muted">口径：横截面 top20% 等权多头，相对全池等权基准；单边 15bp（同 <code>stock_portfolio.py</code>），换手为周度成员变动比例年化。
与第十四轮相比只换了资产池（473 条指数 → 4,348 只个股）和因子集（带 Alpha101 的 199 个 → 纯量价的 77 个）。
30% 抽样与分批预测是为 8GB 内存上限；检验集全量。无 OHLC 故 Alpha101 与隔夜/日内因子未纳入，这是本轮主要局限。</p>
</div>

<h2>三、单因子基线（out 2024-2026）</h2>
<div class="panel">
{tbl_single()}
<div class="quote">个股横截面信号确认：<code>+ILLIQ20</code>（非流动性）毛 12.4% / 净 8.6% / t 1.87；
<code>−AMT20</code>（低成交额）毛 11.2% / 净 7.7% / t 1.81，是唯二净后还站得住的。
<code>−MAX20</code>/<code>−IVOL60</code>/<code>−MOM20</code> 毛 3~7% 但换手高、净为负；<code>VR20</code> 是倒 U 形（两头都差）。
另：<code>+LIMIT20</code>（涨停次数最多 20% 的股票）年化 <b>−19.6%、t −3.65</b>，与第五轮「涨停是虚火」一致；
因八成股票 LIMIT20=0，pct-rank 的反向 top20% 选不出来，未列入上表。</div>
</div>

<h2>四、A 特征工程消融（HistGB 固定参数）</h2>
<div class="panel">
{tbl_blocks()}
<div class="quote">同第十四轮一个形状：<b>rk 最好，每加一块都更差</b>。基础 74 个 rank 的 IC 0.0832（t 6.37）已经很强，
加 z / 时序 / 历史 / 日历 后被稀释到 0.0656（t 4.96），毛年化从 8.6% 掉到 1.4%。
在 4000 只股票的截面上，「更多变换 = 更多噪声」比 ETF 面板更明显。</div>
</div>

<h2>五、B 各种模型（全 525 特征，out）</h2>
<div class="panel">
{tbl_models()}
<p class="muted">ew2 = 预测再过 halflife 2 周的 EWMA（与单因子 EMA10 平滑同义）；「2023 验证 t」= 2020-2022 训练、预测 2023。</p>
<div class="quote">ExtraTrees 是唯一毛、净都还可以的：IC 0.092（所有模型最高）、换手 20.6×（最低）、净 +1.66%；平滑后换手 9.9×、净 +3.2%。
其余模型净 −4.6%~−14.9%；MLP 换手 61.6× 最差。所有模型的 2023 验证 t 都在 2.2~3.1，而 out 段 t 只有 0.2~1.2——
<b>信号强度在 2024-2026 是衰减的</b>，不是模型本身过拟合。</div>
</div>

<h2>六、补充：只用基础 rank 的模型 vs 手工合成</h2>
<div class="panel">
{tbl_extra()}
<div class="quote">既然「加变换变差」，那就只用 74 个基础 rank：ET 的 IC <b>0.0952</b>（比全 525 特征更高）、毛 9.38%、净 +3.49%，
平滑后净 +4.19%——<b>最好的 ML 结果</b>，但仍低于单因子 +ILLIQ20（+8.55%）与手工 4 因子等权 rank 合成 <code>comp4</code>（+8.99% 毛 / +4.66% 净，t 1.46）。
模型没有创造超过「基础因子线性合成」的增量。</div>
<div style="display:flex;gap:24px;flex-wrap:wrap;margin-top:8px">
<div style="min-width:300px"><h3>XGB 特征重要性（gain top 12）</h3>{tbl_imp()}</div>
<div style="flex:1;min-width:300px"><h3>按变换族看 gain 占比</h3>
<p class="muted">z 17.3% · rk 16.9% · ewm 14.7% · ma20 13.9% · lag20 12.4% · d5 12.3% · zh 11.5% · 日历 1.1%。
模型主要依赖的仍是 <code>AMT20</code>（成交额 / 规模）、<code>MAX5</code>（短期极端收益）、<code>REV10</code>（反转）——与单因子表同源。</p>
</div></div>
</div>

<h2>七、C 异构融合</h2>
<div class="panel">
<div style="display:flex;gap:24px;flex-wrap:wrap">
<div style="min-width:280px"><h3>模型分数相关（out 期每 4 周采样）</h3>{tbl_corr()}</div>
<div style="flex:1;min-width:320px"><h3>融合结果</h3>{tbl_ens()}</div>
</div>
<div class="quote">模型确实异构（树之间 0.63~0.88，MLP 与树 0.36~0.41），但等权融合 t 0.81、IC 加权 t 0.79，
都低于最好的单模型 rk_et（t 1.38）——「放大器不是发动机」在个股上再次成立。平滑让融合回到 +1.9% 净，仍低于 rk_et 平滑的 +4.2%。</div>
</div>

<h2>八、年度拆分（out 2024 / 2025 / 2026）</h2>
<div class="panel">
{tbl_yearly()}
<div class="quote">单因子每年都为正且稳定（<code>+ILLIQ20</code> 8.1 / 16.6 / 12.8%），模型 2024 年只有 2~6%、
2025-2026 才起来——模型对年份的依赖明显大于单因子。2024 初小盘流动性冲击正是单因子超额最容易受伤的时段，
但它扛住了；模型（含其全 525 变换）没有。</div>
</div>

<h2>九、与第十四轮对照 & 六条结论</h2>
<div class="panel">
<table><thead><tr><th>维度</th><th>第十四轮 · ETF 指数面板</th><th>第十五轮 · A 股个股</th></tr></thead><tbody>
<tr><td>横截面</td><td>473 条指数</td><td>4,348 只个股</td></tr>
<tr><td>基础因子 / 特征</td><td>199（含 Alpha101）× 7 = 1369</td><td>77（纯量价，无 OHLC）× 7 + 4 = 525</td></tr>
<tr><td>最好单因子 IC</td><td>0.022 量级</td><td>0.066（−AMT20，t_IC 4.42）</td></tr>
<tr><td>最好模型 IC</td><td>0.0288（t_IC 1.25）</td><td><b>0.0952（t_IC 5.94）</b></td></tr>
<tr><td>最好模型毛 t</td><td>−0.09（ET 平滑后）</td><td>1.38（rk_et）</td></tr>
<tr><td>最好模型净年化</td><td>−5.4%</td><td>+4.2%（rk_et 平滑）/ 单因子 +8.6%</td></tr>
<tr><td>结论</td><td>没有信号</td><td>有 IC（显著）、组合端薄、模型没打过单因子</td></tr>
</tbody></table>
<ul>
<li><b>1. 换资产池对了一半</b>：ETF 指数面板「没信号」是资产类别的限制，不是方法学坏了。个股上同一套特征-模型能检出 IC 0.09（t 6）的显著信号。</li>
<li><b>2. IC 与组合的裂缝被放大</b>：IC 0.095 的 ET，top20% 多头毛超额只有 9.4%/年（t 1.38）；IC 0.039 的 ILLIQ20 反而 12.4%/年（t 1.87）。
IC 是秩相关吃中间，组合吃两端——和第四轮「低波 IC 最高、组合最差」是同一个教训。</li>
<li><b>3. 特征工程依旧有害</b>：基础 rank 最好，任何变换都在稀释；这个结论在「有信号」的个股上同样成立。</li>
<li><b>4. 模型与融合没有增量</b>：最好的 ET（净 3.5~4.2%）仍低于手工 4 因子 rank 合成（4.7%）和单因子 ILLIQ20（8.6%）；模型重要性前列是 AMT20/MAX5/REV10——重新发现已知因子。</li>
<li><b>5. 成本是常项</b>：周频 top20% 换手 20~40×/年 = 6~12%/年成本。只有换手 12× 的单因子和 9× 的平滑版才留下正净收益。</li>
<li><b>6. 下一步</b>：如果要继续往前，方向不是再加模型/加变换，而是 ①把持有期从 5 日拉到 20 日（第四轮月频 AMT20 年化 17.7%）
②换手约束下的组合优化（L1/换手惩罚）③补 OHLC 历史后把隔夜/日内、Alpha101 纳入。</li>
</ul>
</div>

<p class="muted">脚本：<code>factor_lab/sprint_fe_stk.py</code>（个股特征缓存 4.5 分钟）· <code>sprint_fe_stk_models.py</code>（消融+模型+融合 6.3 分钟）·
<code>sprint_fe_stk_extra.py</code>（rk-only + 年度拆分 30 秒）· 输出：<code>out_sprint_fe_stk_single.csv</code> / <code>_blocks.csv</code> /
<code>_models.csv</code> / <code>_extra.csv</code> / <code>_modelcorr.csv</code> / <code>_importance.csv</code> / <code>_yearly.csv</code>。2026-12-15。</p>
</div></body></html>
"""

open(OUT, 'w', encoding='utf-8').write(HTML)
print('written', OUT, len(HTML))
