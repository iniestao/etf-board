"""生成 arXiv 100 篇因子论文学习报告（Markdown + 单文件 HTML）"""
from __future__ import annotations
import base64
from pathlib import Path
import pandas as pd

HERE = Path('/workspace/etf_board/factor_lab')
OUT = Path('/workspace')
S = pd.read_csv(HERE / 'arxiv_selected100.csv')
M = pd.read_csv(HERE / 'arxiv_factor_map.csv')
R = pd.read_csv(HERE / 'out_sprint_arxiv.csv')
C = pd.read_csv(HERE / 'out_arxiv_vr_candidate.csv').iloc[0]
Y = pd.read_csv(HERE / 'out_arxiv_vr_yearly.csv')
NB = pd.read_csv(HERE / 'out_arxiv_vr_neighbors.csv')

STATUS_CN = {'tested': '已测试', 'proxy': '代理测试', 'method': '方法论', 'no_data': '缺数据'}
status_counts = M.status.value_counts().to_dict()

# signal → paper idx（取最小）
sig2paper = {}
for r in M.itertuples():
    for s in str(r.signals).split(';'):
        if s and s != 'nan':
            sig2paper.setdefault(s, r.idx)

R['paper'] = R.id.map(lambda s: sig2paper.get(s, -1))
R['verdict'] = '未过'
R.loc[R.id.str.startswith('ARX_VR20_60'), 'verdict'] = '同族稳健性'
R.loc[R.id == 'ARX_VR20_60_W120', 'verdict'] = '★ 全门槛通过'
R = R.sort_values('t_out', ascending=False).reset_index(drop=True)

# 按主题统计
theme_top = M.theme.value_counts().to_dict()

fig_b64 = base64.b64encode((HERE / 'figures' / 'arxiv_vr_candidate.png').read_bytes()).decode()

# ---------------- 候选指标 ----------------
cand_cards = [
    ('样本内净超额', f"{C.net_in*100:.2f}%", f"t = {C.t_in:.2f}（2020-2023）"),
    ('样本外净超额', f"{C.net_out*100:.2f}%", f"t = {C.t_out:.2f}（2024-2026）"),
    ('样本外 IC', f"{C.ic_out:.3f}", f"t = {C.t_ic_out:.2f}"),
    ('换手 / 盈亏平衡', f"{C.to_out:.1f}× / {C.be_out:.1f}bp", '单边 5bp 成本后'),
    ('最大相关', f"{C.maxcorr:.2f}", f"vs {C.top_corr}（< 0.5）"),
    ('单调性 Spearman', f"{C.mono_spearman_out:.2f}", '五分位 Q1→Q5，out 期'),
]

# ---------------- 100 篇表格 ----------------
def md_table(df, cols, headers):
    lines = ['| ' + ' | '.join(headers) + ' |', '|' + '|'.join(['---'] * len(headers)) + '|']
    for row in df[cols].itertuples(index=False):
        lines.append('| ' + ' | '.join('' if pd.isna(v) else str(v) for v in row) + ' |')
    return '\n'.join(lines)

tested_tbl = R[['paper', 'id', 'desc', 't_in', 'net_in', 't_out', 'net_out', 'to_out', 'be_out', 'maxcorr', 'verdict']].copy()
tested_tbl['net_in'] = (tested_tbl.net_in * 100).round(2)
tested_tbl['net_out'] = (tested_tbl.net_out * 100).round(2)
tested_tbl.columns = ['论文#', '信号', '构造', 't_in', 'net_in%', 't_out', 'net_out%', '换手', 'BE_bp', 'maxcorr', '判定']

map_tbl = M[['idx', 'year', 'title', 'theme', 'factor_idea', 'status', 'best_signal', 'best_t_out', 'note']].copy()
map_tbl['status'] = map_tbl.status.map(STATUS_CN)
map_tbl['year'] = map_tbl.year.astype(str)
map_tbl['best_t_out'] = map_tbl.best_t_out.map(lambda v: '' if pd.isna(v) else f'{v:.2f}')
map_tbl['title'] = map_tbl.title.str.replace('|', '/', regex=False)
map_tbl['factor_idea'] = map_tbl.factor_idea.str.replace('|', '/', regex=False)
map_tbl['note'] = map_tbl.note.str.replace('|', '/', regex=False)

nb_tbl = NB.copy()
nb_tbl['net_in'] = (nb_tbl.net_in * 100).round(2)
nb_tbl['net_out'] = (nb_tbl.net_out * 100).round(2)
nb_tbl['窗口'] = nb_tbl.h1.astype(str) + '/' + nb_tbl.h2.astype(str) + ' · ' + nb_tbl.w.astype(str) + 'd'
nb_tbl = nb_tbl[['窗口', 't_in', 'net_in', 't_out', 'net_out', 'maxcorr']]
nb_tbl.columns = ['参数（短/长 · 方差窗口）', 't_in', 'in 净%', 't_out', 'out 净%', 'maxcorr']

# ---------------- Markdown ----------------
md = f"""# arXiv 100 篇因子论文：逐篇学习与落地尝试

**日期**：2026-12-14 ｜ **范围**：arXiv 986 篇候选 → 精读 100 篇 → 39 个可评估信号 ｜ **数据**：473 只去重 ETF（2019-01 ～ 2026-11）

## 一、一句话结论

100 篇里只有 **26 篇** 的核心思想能在现有 ETF 面板（日线 OHLCV/成交额 + PCF 持仓 + 份额/PE/基差）上复现或近似，落成 **39 个信号**；其中 **38 个未过准入门槛**，但论文 **P80《A Spectral Generalisation of the Variance Ratio》** 的多尺度记忆思想产出了 **1 个通过全部硬门槛的新候选**：

> **ARX_VR20_60_W120 = 方差比 VR20 − VR60（120 日窗口）**
> 样本外净超额 **{C.net_out*100:.2f}%/年**（t={C.t_out:.2f}），IC {C.ic_out:.3f}（t={C.t_ic_out:.2f}），换手 {C.to_out:.1f}×，盈亏平衡 **{C.be_out:.1f}bp**，与 184 个旧因子 max|ρ| **{C.maxcorr:.2f}**，五分位单调性 **{C.mono_spearman_out:.2f}**，样本内也正（t={C.t_in:.2f}）。

## 二、选文与评估口径

- **检索**：arXiv API 52 组关键词（q-fin.PM/ST 的 cross-section、factor、momentum、liquidity、volatility、ETF、anomaly、machine learning 等），去重后 986 篇，按摘要相关性排序后人工精读 100 篇。
- **口径**：完全复用 `sprint_lib.Ctx` —— 5 日开盘到开盘远期收益；EMA10 平滑；组内 rank（min_n=4）；top20% 多头相对全池超额；方向只用 in 期（2020-2023）决定，out 期（2024-2026）检验；单边 5bp 成本；maxcorr 对 184 个旧因子 + 12 个正交叶子；deflated t 用 N=500 阈值 3.05，BH-FDR q=0.05。
- **落地分类**：

| 状态 | 篇数 | 含义 |
|---|---:|---|
| 已测试 tested | {status_counts.get('tested', 0)} | 构造了与论文思想对应的信号并统一评估 |
| 代理测试 proxy | {status_counts.get('proxy', 0)} | 用 ETF 可得数据近似（持仓聚合、日线拆隔夜/日内、市场级诊断） |
| 方法论 method | {status_counts.get('method', 0)} | ML/深度学习/统计/组合方法，无直接可测信号；第十一轮 ML 已证伪同类做法 |
| 缺数据 no_data | {status_counts.get('no_data', 0)} | 需要新闻文本、财务基本面、分析师覆盖、期权、分钟高频、杠杆 ETF 等 |

## 三、唯一通过全部门槛的候选：VR20 − VR60

### 定义与经济含义

对每只 ETF、每个交易日 t（用过去 120 个交易日估计）：

```
VR_h(t) = Var_120d(r_h) / (h · Var_120d(r_1))，  h ∈ {{20, 60}}
signal  = clip(VR_20 − VR_60, −5, 5)
```

方差比 > 1 表示该期限上收益呈趋势延续，< 1 表示均值回复。**VR20 高于 VR60** 意味着：近 20 日尺度趋势性仍强，而 60 日尺度已偏均值回复——“中期趋势还在、长期已不过度”。它是一个**波动结构/记忆**信号，不是收益方向信号（原始值与过去 20/60 日收益的秩相关仅 −0.05）。

### 准入指标（全部硬门槛通过）

| 指标 | in 2020-2023 | out 2024-2026 | 门槛 |
|---|---:|---:|---|
| 净超额（年化） | {C.net_in*100:.2f}% | **{C.net_out*100:.2f}%** | net > 0 |
| t（净） | {C.t_in:.2f} | **{C.t_out:.2f}** | ≥ 1.5；deflated t ≥ 3.05 ✅ |
| IC（rank） | {C.ic_in:.4f} (t={C.t_ic_in:.2f}) | {C.ic_out:.4f} (t={C.t_ic_out:.2f}) | — |
| 换手（年化） | {C.to_in:.1f}× | {C.to_out:.1f}× | — |
| 盈亏平衡成本 | {C.be_in:.1f}bp | **{C.be_out:.1f}bp** | ≥ 10bp ✅ |
| max\\|ρ\\| | {C.maxcorr:.2f}（{C.top_corr}） | — | < 0.5 ✅ |
| 五分位单调性 | {C.mono_spearman_in:.2f} | **{C.mono_spearman_out:.2f}** | ≥ 0.6 且 Q5−Q1>0 ✅ |
| p（单侧） | — | {C.pval:.1e} | BH-FDR ✅ |

### 年度与参数邻域

年度净超额（%，方向固定为 in 期选出的 VR20−VR60）：{', '.join(f'{int(r.year)}: {r.net_ann_pct:+.1f}' for r in Y.itertuples())}。
2024 +6.9%、2025 +4.4%、2026 +26.5%；2024-2025 单独看年化 +5.7%、t=2.64；2020 年小幅 −0.7%，其余年份全正。

参数邻域（同一构造换窗口）普遍显著，不是单点偶然：

{md_table(nb_tbl, list(nb_tbl.columns), list(nb_tbl.columns))}

> ⚠️ 风险提示：① 2026 年贡献了约一半的样本外超额，收益有一定集中度；② 该因子是在 5 个 VR 变体中选出的最强点，虽过了 N=500 的 deflated t（4.82 > 3.05），仍需按“候选”对待、继续跟踪；③ 它是波动结构因子，若市场进入低波震荡市（类似 2020）可能走平。**建议列入 watch / 下一步正式入图，而不是直接实盘。**

![VR 候选图表](figures/arxiv_vr_candidate.png)

## 四、39 个信号的评估结果

{md_table(tested_tbl, list(tested_tbl.columns), list(tested_tbl.columns))}

**次优/未过但有信息量的几个**：

- **ARX_VR_DIFF（VR20−VR5）**：out t=3.03、净 7.0%、maxcorr 0.40，但 in 只有 t=1.24、且 2026 集中，作为同族佐证。
- **ARX_AMT_CV20（成交额波动）**：out t=2.50，但 in t=−1.76（方向翻转），不稳。
- **ARX_HOLD_BREADTH（成分股站上 MA20 比例）**：out t=2.44、净 9.4%，但 in t≈0、maxcorr 0.80，疑似 2026 单边行情。
- **ARX_CALMAR20**（out 1.98，但 maxcorr 0.935 等于 MOM20）、**ARX_IMOM5_REL**（1.75，0.86）、**ARX_HOMOM_SIZE**（1.73，0.72）——都是动量马甲或换手过高。

## 五、按主题的失败归因

| 方向 | 代表论文 | 结果 | 归因 |
|---|---|---|---|
| 隔夜/日内拆分 | P3/P43 | ON5 in t3.17→out −1.16；ID20 out 1.12 且与 MOM 相关 .94 | 日线拆分信息已被 ID_REV/ON_MOM 覆盖，隔夜动量近年反转 |
| K 线形态 | P16 | 下影线 out 1.61 但 in −0.95；上影线 −2.91 | 形态信号弱且不稳，已被 SHADOW/BODY 覆盖 |
| 漂移状态门控 | P22 | DRIFT63 out −1.06；门控反转 −1.72、换手 78× | 与已有 gate 轮结论一致：状态门控只在少数族有效 |
| 布尔/高阶交互 | P10/P29 | AND/OR −0.17/−0.37；交互最好 1.73 | 交互项换手过高，成本吃掉收益 |
| 流动性/IVOL | P34/P92 | AMT_CV 方向翻转；IVOL 残差 −1.12 | 成交额类因子与 ILLIQ/AMT_CV 高度重叠（ρ 0.6-0.8） |
| 偏度/尾部 | P45/P85 | SKEW60 −1.31；MAG5 0.52 | 彩票/偏度异象在 ETF 池已被 TAIL_ASYM 吸收 |
| PCF 持仓 | P66 | BREADTH out 2.44 但 in 0；WIDE out −4.89（符号翻） | 持仓因子在 2024-2026 结构变化，不稳定 |
| 日历/网络 | P0/P50 | 3 年同月 −3.08；网络动量 0.36 | 换手高/样本短，月度信号弱 |
| 深度学习 | P8/P69/P73 等 | 第十一轮 ML 已为负；本轮集成 rank 也 −0.21 | 473 标的×7 年，样本不足以支撑高维模型（与 P79 结论一致） |

## 六、100 篇逐篇清单

状态说明：`已测试`=有对应信号并统一评估；`代理测试`=近似实现；`方法论`=无可直接测试信号；`缺数据`=现有数据无法复现。

{md_table(map_tbl, list(map_tbl.columns), ['#', '年', '标题', '主题', '提炼的因子思想', '状态', '最佳信号', 't_out', '结论/备注'])}

## 七、产物文件

- `factor_lab/arxiv_papers.csv`：986 篇 arXiv 候选题录（标题/作者/摘要/链接）
- `factor_lab/arxiv_selected100.csv`：精读 100 篇清单
- `factor_lab/arxiv_factor_map.csv`：100 篇 → 因子思想 → 落地状态映射
- `factor_lab/out_sprint_arxiv.csv`：39 个信号完整评估指标
- `factor_lab/out_arxiv_vr_candidate.csv` / `out_arxiv_vr_yearly.csv` / `out_arxiv_vr_neighbors.csv`：候选复核
- 代码：`arxiv_fetch.py`、`arxiv_map.py`、`arxiv_try.py`、`arxiv_vr_check.py`、`build_arxiv_report.py`
"""

(OUT / 'arXiv100_因子学习与实现报告.md').write_text(md, encoding='utf-8')
(HERE / 'arxiv_100_report.md').write_text(md, encoding='utf-8')

# ---------------- HTML ----------------
def esc(s):
    return (str(s).replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')
            .replace('"', '&quot;'))

sig_rows = ''
for r in R.itertuples():
    cls = 'cand' if r.id == 'ARX_VR20_60_W120' else ('same' if r.id.startswith('ARX_VR20_60') else '')
    sig_rows += (f'<tr class="{cls}"><td>{int(r.paper)}</td><td><code>{esc(r.id)}</code></td>'
                 f'<td class="txt">{esc(r.desc)}</td>'
                 f'<td>{r.t_in:.2f}</td><td>{r.net_in*100:.2f}</td>'
                 f'<td>{r.t_out:.2f}</td><td>{r.net_out*100:.2f}</td>'
                 f'<td>{r.to_out:.1f}</td><td>{r.be_out:.1f}</td><td>{r.maxcorr:.2f}</td>'
                 f'<td><span class="pill {"p-ok" if r.verdict.startswith("★") else "p-no"}">{esc(r.verdict)}</span></td></tr>')

paper_rows = ''
for r in M.itertuples():
    st = STATUS_CN[r.status]
    stc = {'已测试': 'p-ok', '代理测试': 'p-proxy', '方法论': 'p-method', '缺数据': 'p-nodata'}[st]
    bt = '' if pd.isna(r.best_t_out) else f'{r.best_t_out:.2f}'
    paper_rows += (f'<tr data-status="{esc(st)}"><td>{r.idx}</td><td>{r.year}</td>'
                   f'<td class="txt"><a href="{esc(r.url)}" target="_blank">{esc(r.title)}</a></td>'
                   f'<td>{esc(r.theme)}</td><td class="txt">{esc(r.factor_idea)}</td>'
                   f'<td><span class="pill {stc}">{st}</span></td>'
                   f'<td><code>{esc(r.best_signal) if isinstance(r.best_signal, str) else ""}</code></td>'
                   f'<td>{bt}</td><td class="txt">{esc(r.note)}</td></tr>')

nb_rows = ''
for r in nb_tbl.itertuples(index=False):
    hl = ' class="cand"' if str(r[0]).startswith('20/60 · 120') else ''
    nb_rows += (f'<tr{hl}><td>{esc(r[0])}</td><td>{r.t_in:.2f}</td><td>{r[2]:.2f}</td>'
                f'<td><b>{r.t_out:.2f}</b></td><td>{r[4]:.2f}</td><td>{r[5]:.2f}</td></tr>')

year_txt = ' · '.join(f'{int(y.year)} <b>{y.net_ann_pct:+.1f}%</b>' for y in Y.itertuples())
cards_html = ''.join(
    f'<div class="card"><div class="cl">{esc(a)}</div><div class="cv">{esc(b)}</div><div class="cs">{esc(c)}</div></div>'
    for a, b, c in cand_cards)

html = f"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>arXiv 100 篇因子论文：逐篇学习与落地尝试</title>
<style>
:root{{--bg:#f4f6fa;--card:#fff;--ink:#1a2332;--mut:#5b6b82;--line:#e3e8f0;--blue:#2563eb;--red:#c53030;--green:#15803d}}
*{{box-sizing:border-box}} body{{margin:0;background:var(--bg);color:var(--ink);font-family:'Noto Sans CJK SC','Microsoft YaHei',system-ui,sans-serif;line-height:1.65}}
.wrap{{max-width:1240px;margin:0 auto;padding:0 22px 60px}}
header{{background:linear-gradient(135deg,#0f2b5b,#1e4e8c 55%,#2563eb);color:#fff;padding:38px 22px 32px;margin-bottom:24px}}
header .wrap{{padding:0 22px}} h1{{margin:0 0 8px;font-size:29px;letter-spacing:.5px}}
.sub{{opacity:.88;font-size:14.5px}} .kpis{{display:flex;gap:14px;margin-top:20px;flex-wrap:wrap}}
.kpi{{background:rgba(255,255,255,.13);border:1px solid rgba(255,255,255,.22);border-radius:12px;padding:12px 18px;min-width:150px}}
.kpi b{{display:block;font-size:26px;line-height:1.2}} .kpi span{{font-size:12.5px;opacity:.85}}
h2{{font-size:21px;margin:34px 0 14px;padding-left:11px;border-left:5px solid var(--blue)}}
h3{{font-size:16.5px;margin:22px 0 10px}}
.panel{{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px 22px;box-shadow:0 2px 8px rgba(20,40,80,.04);margin-bottom:18px}}
.grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin:14px 0}}
.card{{background:#f8fafd;border:1px solid var(--line);border-radius:11px;padding:13px 15px}}
.cl{{font-size:12.5px;color:var(--mut)}} .cv{{font-size:23px;font-weight:700;color:#12315f;margin:2px 0}}
.cs{{font-size:12px;color:var(--mut)}}
.quote{{background:#fff8e6;border-left:4px solid #d69e2e;padding:12px 16px;border-radius:8px;margin:12px 0;font-size:14.5px}}
.warn{{background:#fff1f0;border-left:4px solid var(--red);padding:12px 16px;border-radius:8px;font-size:14px}}
table{{width:100%;border-collapse:collapse;font-size:13px;background:#fff}}
th{{background:#eef3fb;color:#203a5c;text-align:left;padding:8px 9px;border-bottom:2px solid #d7e2f2;position:sticky;top:0;white-space:nowrap}}
td{{padding:7px 9px;border-bottom:1px solid #eef1f6;vertical-align:top}}
tr:hover td{{background:#f7faff}} tr.cand td{{background:#fff8e6!important;font-weight:600}}
td.txt{{max-width:430px}} .tblwrap{{overflow:auto;max-height:680px;border:1px solid var(--line);border-radius:10px}}
.pill{{display:inline-block;padding:1px 9px;border-radius:99px;font-size:11.5px;white-space:nowrap}}
.p-ok{{background:#dcfce7;color:#166534}} .p-no{{background:#f1f5f9;color:#475569}}
.p-proxy{{background:#fef3c7;color:#92400e}} .p-method{{background:#e0e7ff;color:#3730a3}} .p-nodata{{background:#fee2e2;color:#991b1b}}
code{{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;background:#f1f5f9;padding:1px 5px;border-radius:4px}}
.filters{{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}}
.filters button{{border:1px solid #cbd5e1;background:#fff;border-radius:99px;padding:5px 14px;cursor:pointer;font-size:13px}}
.filters button.on{{background:var(--blue);color:#fff;border-color:var(--blue)}}
.filters input{{border:1px solid #cbd5e1;border-radius:8px;padding:6px 11px;font-size:13px;min-width:240px}}
.muted{{color:var(--mut);font-size:13px}} .fig{{width:100%;border-radius:10px;border:1px solid var(--line)}}
ul{{margin:8px 0 8px 18px;padding:0}} li{{margin:4px 0}}
</style></head><body>
<header><div class="wrap">
<h1>arXiv 100 篇因子论文：逐篇学习与落地尝试</h1>
<div class="sub">2026-12-14 · 986 篇 arXiv 候选 → 精读 100 篇 → 39 个可评估信号 · 473 只去重 ETF（2019-01 ～ 2026-11）</div>
<div class="kpis">
<div class="kpi"><b>986</b><span>arXiv 去重候选</span></div>
<div class="kpi"><b>100</b><span>逐篇精读</span></div>
<div class="kpi"><b>39</b><span>构造并评估的信号</span></div>
<div class="kpi"><b style="color:#ffe08a">1</b><span>通过全部硬门槛的候选</span></div>
</div></div></header>
<div class="wrap">

<h2>一、一句话结论</h2>
<div class="panel">
<p>100 篇里只有 <b>26 篇</b> 的核心思想能在现有 ETF 面板（日线 OHLCV/成交额 + PCF 持仓 + 份额/PE/基差）上复现或近似，落成 <b>39 个信号</b>；其中 <b>38 个未过准入门槛</b>，但论文 <b>P80《A Spectral Generalisation of the Variance Ratio》</b> 的多尺度记忆思想产出了 <b>1 个通过全部硬门槛的新候选</b>。</p>
<div class="quote"><b>ARX_VR20_60_W120 = 方差比 VR20 − VR60（120 日窗口）</b><br>
样本外净超额 <b>{C.net_out*100:.2f}%/年</b>（t={C.t_out:.2f}），IC {C.ic_out:.3f}（t={C.t_ic_out:.2f}），换手 {C.to_out:.1f}×，盈亏平衡 <b>{C.be_out:.1f}bp</b>，与 184 个旧因子 max|ρ| <b>{C.maxcorr:.2f}</b>，五分位单调性 <b>{C.mono_spearman_out:.2f}</b>，样本内也正（t={C.t_in:.2f}）。</div>
</div>

<h2>二、选文与评估口径</h2>
<div class="panel">
<ul>
<li><b>检索</b>：arXiv API 52 组关键词（q-fin.PM/ST 的 cross-section、factor、momentum、liquidity、volatility、ETF、anomaly、machine learning 等），去重后 986 篇，按摘要相关性排序后人工精读 100 篇。</li>
<li><b>口径</b>：完全复用 <code>sprint_lib.Ctx</code> —— 5 日开盘到开盘远期收益；EMA10 平滑；组内 rank（min_n=4）；top20% 多头相对全池超额；方向只用 in 期（2020-2023）决定，out 期（2024-2026）检验；单边 5bp 成本；maxcorr 对 184 个旧因子 + 12 个正交叶子；deflated t 用 N=500 阈值 3.05，BH-FDR q=0.05。</li>
</ul>
<table><thead><tr><th>落地状态</th><th>篇数</th><th>含义</th></tr></thead><tbody>
<tr><td><span class="pill p-ok">已测试</span></td><td>{status_counts.get('tested',0)}</td><td>构造了与论文思想对应的信号并统一评估</td></tr>
<tr><td><span class="pill p-proxy">代理测试</span></td><td>{status_counts.get('proxy',0)}</td><td>用 ETF 可得数据近似（持仓聚合、日线拆隔夜/日内、市场级诊断）</td></tr>
<tr><td><span class="pill p-method">方法论</span></td><td>{status_counts.get('method',0)}</td><td>ML/深度学习/统计/组合方法，无直接可测信号；第十一轮 ML 已证伪同类做法</td></tr>
<tr><td><span class="pill p-nodata">缺数据</span></td><td>{status_counts.get('no_data',0)}</td><td>需要新闻文本、财务基本面、分析师覆盖、期权、分钟高频、杠杆 ETF 等</td></tr>
</tbody></table>
</div>

<h2>三、唯一通过全部门槛的候选：VR20 − VR60</h2>
<div class="panel">
<h3>定义与经济含义</h3>
<p>对每只 ETF、每个交易日 t（用过去 120 个交易日估计）：</p>
<div class="quote"><code>VR_h(t) = Var_120d(r_h) / (h · Var_120d(r_1))，h ∈ {{20, 60}}</code><br>
<code>signal = clip(VR_20 − VR_60, −5, 5)</code></div>
<p>方差比 &gt; 1 表示该期限上收益呈趋势延续，&lt; 1 表示均值回复。<b>VR20 高于 VR60</b> 意味着：近 20 日尺度趋势性仍强，而 60 日尺度已偏均值回复——“中期趋势还在、长期已不过度”。它是一个<b>波动结构/记忆</b>信号，不是收益方向信号（原始值与过去 20/60 日收益的秩相关仅 −0.05）。</p>
<div class="grid">{cards_html}</div>
<h3>年度与参数邻域</h3>
<p class="muted">年度净超额（%）：{year_txt}。2024-2025 单独年化 +5.7%、t=2.64；2020 小幅 −0.7%，其余年份全正。</p>
<table><thead><tr><th>参数（短/长 · 方差窗口）</th><th>t_in</th><th>in 净%</th><th>t_out</th><th>out 净%</th><th>maxcorr</th></tr></thead><tbody>{nb_rows}</tbody></table>
<div class="warn" style="margin-top:12px"><b>风险提示</b>：① 2026 年贡献了约一半的样本外超额，收益有一定集中度；② 该因子是在 5 个 VR 变体中选出的最强点，虽过了 N=500 的 deflated t（4.82 &gt; 3.05），仍应按“候选”对待、继续跟踪；③ 波动结构因子在低波震荡市（类似 2020）可能走平。<b>建议列入 watch / 下一步正式入图，而不是直接实盘。</b></div>
<p style="margin-top:14px"><img class="fig" src="data:image/png;base64,{fig_b64}" alt="VR candidate"></p>
</div>

<h2>四、39 个信号的评估结果</h2>
<div class="panel">
<div class="tblwrap"><table><thead><tr><th>论文#</th><th>信号</th><th>构造</th><th>t_in</th><th>in 净%</th><th>t_out</th><th>out 净%</th><th>换手</th><th>BE_bp</th><th>maxcorr</th><th>判定</th></tr></thead>
<tbody>{sig_rows}</tbody></table></div>
<p class="muted" style="margin-top:10px">次优但未过：<b>ARX_VR_DIFF</b>（VR20−VR5）out t=3.03、净 7.0%、corr 0.40，但 in t=1.24；<b>ARX_AMT_CV20</b> out 2.50 但 in −1.76 方向翻转；<b>ARX_HOLD_BREADTH</b> out 2.44 但 in≈0、corr 0.80；<b>ARX_CALMAR20</b>（corr 0.94）、<b>ARX_IMOM5_REL</b>（corr 0.86）是动量马甲。</p>
</div>

<h2>五、按主题的失败归因</h2>
<div class="panel">
<table><thead><tr><th>方向</th><th>代表论文</th><th>结果</th><th>归因</th></tr></thead><tbody>
<tr><td>隔夜/日内拆分</td><td>P3/P43</td><td>ON5 in 3.17→out −1.16；ID20 out 1.12 且与 MOM 相关 .94</td><td>日线拆分信息已被 ID_REV/ON_MOM 覆盖，隔夜动量近年反转</td></tr>
<tr><td>K 线形态</td><td>P16</td><td>下影线 out 1.61 但 in −0.95；上影线 −2.91</td><td>形态信号弱且不稳，已被 SHADOW/BODY 覆盖</td></tr>
<tr><td>漂移状态门控</td><td>P22</td><td>DRIFT63 out −1.06；门控反转 −1.72、换手 78×</td><td>状态门控只在少数族有效（前序 gate 轮同样结论）</td></tr>
<tr><td>布尔/高阶交互</td><td>P10/P29</td><td>AND/OR −0.17/−0.37；交互最好 1.73</td><td>交互项换手过高，成本吃掉收益</td></tr>
<tr><td>流动性/IVOL</td><td>P34/P92</td><td>AMT_CV 方向翻转；IVOL 残差 −1.12</td><td>与 ILLIQ/AMT_CV 高度重叠（ρ 0.6-0.8）</td></tr>
<tr><td>偏度/尾部</td><td>P45/P85</td><td>SKEW60 −1.31；MAG5 0.52</td><td>已被 TAIL_ASYM 吸收</td></tr>
<tr><td>PCF 持仓</td><td>P66</td><td>BREADTH out 2.44 但 in 0；WIDE out −4.89</td><td>持仓因子在 2024-2026 结构变化，不稳定</td></tr>
<tr><td>日历/网络</td><td>P0/P50</td><td>3 年同月 −3.08；网络动量 0.36</td><td>换手高/样本短，月度信号弱</td></tr>
<tr><td>深度学习</td><td>P8/P69/P73</td><td>第十一轮 ML 为负；本轮集成 −0.21</td><td>473 标的×7 年，样本不足以支撑高维模型（与 P79 一致）</td></tr>
</tbody></table>
</div>

<h2>六、100 篇逐篇清单</h2>
<div class="panel">
<div class="filters">
<button class="on" data-f="all">全部 {len(M)}</button>
<button data-f="已测试">已测试 {status_counts.get('tested',0)}</button>
<button data-f="代理测试">代理测试 {status_counts.get('proxy',0)}</button>
<button data-f="方法论">方法论 {status_counts.get('method',0)}</button>
<button data-f="缺数据">缺数据 {status_counts.get('no_data',0)}</button>
<input id="q" placeholder="搜索标题 / 思想 / 主题 / 信号…">
</div>
<div class="tblwrap"><table id="ptbl"><thead><tr><th>#</th><th>年</th><th>标题</th><th>主题</th><th>提炼的因子思想</th><th>状态</th><th>最佳信号</th><th>t_out</th><th>结论/备注</th></tr></thead>
<tbody>{paper_rows}</tbody></table></div>
</div>

<h2>七、产物文件</h2>
<div class="panel">
<ul>
<li><code>factor_lab/arxiv_papers.csv</code>：986 篇 arXiv 候选题录（标题/作者/摘要/链接）</li>
<li><code>factor_lab/arxiv_selected100.csv</code>：精读 100 篇清单；<code>arxiv_factor_map.csv</code>：100 篇→思想→落地状态映射</li>
<li><code>factor_lab/out_sprint_arxiv.csv</code>：39 个信号完整评估；<code>out_arxiv_vr_candidate.csv</code> 等：候选复核</li>
<li>代码：<code>arxiv_fetch.py</code>、<code>arxiv_map.py</code>、<code>arxiv_try.py</code>、<code>arxiv_vr_check.py</code>、<code>build_arxiv_report.py</code></li>
</ul>
</div>
</div>
<script>
let curStatus='all';
function applyFilter(){{
  const q=document.getElementById('q').value.trim().toLowerCase();
  document.querySelectorAll('#ptbl tbody tr').forEach(tr=>{{
    const okS=(curStatus==='all'||tr.dataset.status===curStatus);
    const okQ=!q||tr.innerText.toLowerCase().includes(q);
    tr.style.display=(okS&&okQ)?'':'none';
  }});
}}
document.querySelectorAll('.filters button').forEach(b=>b.onclick=()=>{{
  document.querySelectorAll('.filters button').forEach(x=>x.classList.remove('on'));
  b.classList.add('on'); curStatus=b.dataset.f; applyFilter();
}});
document.getElementById('q').addEventListener('input',applyFilter);
</script>
</body></html>"""

(OUT / 'arXiv100_因子学习与实现报告.html').write_text(html, encoding='utf-8')
print('saved md/html, len', len(md), len(html))
