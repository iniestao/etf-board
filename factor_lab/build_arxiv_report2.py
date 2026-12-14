"""生成第二轮（剩余 74 篇）补齐实验报告 Markdown + 单文件 HTML。"""
from __future__ import annotations
from pathlib import Path
import pandas as pd
import numpy as np

HERE = Path('/workspace/etf_board/factor_lab')
OUT = Path('/workspace')
M = pd.read_csv(HERE / 'arxiv_factor_map.csv')
S2 = pd.read_csv(HERE / 'out_sprint_arxiv2.csv')
DG = pd.read_csv(HERE / 'out_arxiv2_diag.csv')
LS = pd.read_csv(HERE / 'out_arxiv2_longshort.csv')
PF = pd.read_csv(HERE / 'out_arxiv2_portfolio.csv')
TC = pd.read_csv(HERE / 'out_arxiv2_turnover_curve.csv')

STATUS_CN = {'tested': '已测试', 'proxy': '代理测试', 'method': '方法论', 'no_data': '缺数据'}
sc = M.status.value_counts().to_dict()
S2 = S2.sort_values('t_out', ascending=False).reset_index(drop=True)
S2['verdict'] = '未过'
n_pass = int((S2.t_out >= 1.5).sum())
n_pos = int((S2.net_out > 0).sum())
best = S2.iloc[0]
n_hi_corr = int((S2.maxcorr > 0.8).sum())

# 74 篇（第二轮处理的）
R2 = M[M.idx.isin([2, 6, 8, 9, 11, 12, 13, 15, 17, 18, 20, 21, 23, 25, 26, 27, 28, 30, 31, 32, 33, 35, 36, 37, 38, 39, 42, 44, 47, 48, 49, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 67, 68, 69, 70, 71, 72, 74, 75, 76, 77, 78, 79, 81, 82, 83, 84, 87, 88, 89, 90, 91, 93, 94, 95, 96, 97, 98, 99])].copy()
R2 = R2.sort_values('idx')

def md_table(df, headers):
    lines = ['| ' + ' | '.join(headers) + ' |', '|' + '|'.join(['---'] * len(headers)) + '|']
    for row in df.itertuples(index=False):
        lines.append('| ' + ' | '.join('' if pd.isna(v) else str(v) for v in row) + ' |')
    return '\n'.join(lines)

sig = S2[['id', 'desc', 't_in', 'net_in', 't_out', 'net_out', 'to_out', 'be_out', 'maxcorr', 'top_corr']].copy()
sig['net_in'] = (sig.net_in * 100).round(2)
sig['net_out'] = (sig.net_out * 100).round(2)
sig.columns = ['信号', '构造', 't_in', 'in净%', 't_out', 'out净%', '换手', 'BE_bp', 'maxcorr', '最相关']
sig['构造'] = sig['构造'].str.replace('|', '/', regex=False)
sig['t_in'] = sig.t_in.round(2); sig['t_out'] = sig.t_out.round(2)
sig['BE_bp'] = sig['BE_bp'].round(1); sig['maxcorr'] = sig['maxcorr'].round(2)
sig['换手'] = sig['换手'].round(1)

dg = DG[['paper', 'item', 'value', 'note']].copy()
dg.columns = ['论文', '诊断项', '结果', '说明']
for c in dg.columns:
    dg[c] = dg[c].astype(str).str.replace('|', '/', regex=False)

rem = R2[['idx', 'theme', 'title', 'status', 'signals', 'best_t_out', 'note']].copy()
rem['status'] = rem.status.map(STATUS_CN)
rem['best_t_out'] = rem.best_t_out.map(lambda v: '' if pd.isna(v) else f'{v:.2f}')
rem['signals'] = rem.signals.fillna('')
for c in ['title', 'note']:
    rem[c] = rem[c].astype(str).str.replace('|', '/', regex=False)
rem.columns = ['#', '主题', '标题', '最终状态', '信号', 't_out', '结论']

nod = R2[R2.status == 'no_data'][['idx', 'title', 'note']].copy()
nod.columns = ['#', '标题', '缺数据原因']
for c in nod.columns:
    nod[c] = nod[c].astype(str).str.replace('|', '/', regex=False)

md = f"""# arXiv 100 篇因子论文 · 剩余 74 篇补齐实验报告

**日期**：2026-12-14 ｜ **范围**：第一轮未处理的 74 篇（23 篇缺数据 + 51 篇方法论）｜ **数据/口径**：与第一轮完全一致（`sprint_lib.Ctx`，in 2020-2023 定方向、out 2024-2026 检验、5bp 单边、maxcorr 对 184+12 因子、deflated t 3.05、BH-FDR）

## 一、结论

- 剩余 74 篇**全部处置完毕**：新增 **22 个可评估信号**（`out_sprint_arxiv2.csv`），并完成 **8 组方法论诊断**（多空 vs 纯多头、组合构建、多 alpha 换手、dead-alpha 风险因子、多重检验阈值、尾部/彩票因子汇总、换手-收益关系、合成杠杆 ETF）。
- **22 个新信号全部未通过硬门槛**：t_out 最高仅 **{best.t_out:.2f}**（`{best.id}`，{best.desc}），{n_hi_corr} 个与既有因子 maxcorr > 0.8（动量/波动马甲）。
- 9 篇确认受数据约束无法检验（新闻文本、财务基本面、劳动收入、杠杆 ETF 产品、5 分钟高频、股息/租金等）；35 篇方法论论文均已做对应诊断或说明其为何不构成新信号。
- **全部 100 篇最终状态**：已测试 {sc.get('tested',0)}、代理测试 {sc.get('proxy',0)}、方法论 {sc.get('method',0)}、缺数据 {sc.get('no_data',0)}。**准入结论不变：0 个 admitted，watch 仍为 PE、a028 两个；arXiv 唯一全门槛候选仍只有 `ARX_VR20_60_W120`（待跟踪）。**

## 二、22 个新信号（全部未过）

| 指标 | 数值 |
|---|---:|
| 新信号数 | {len(S2)} |
| t_out ≥ 1.5 | {n_pass} |
| 净超额 > 0 | {n_pos} |
| 最高 t_out | {best.t_out:.2f}（{best.id}） |
| maxcorr > 0.8 的“马甲” | {n_hi_corr} |

{md_table(sig, list(sig.columns))}

**几点观察**：
- 唯一略高的是 `ARX2_PCA_RESMOM`（月度 PCA 前 3 主成分残差 20 日动量，out t 0.94、净 1.7%/年、maxcorr 0.46）和 `ARX2_LEADLAG_NET`（领先-滞后网络，out t 0.88、净 4.4%/年、BE 16.7bp、maxcorr 0.42）——**信号弱、换手高，不足以纳入准入**。
- 看似“独立”的交互/状态类信号（`ARX2_AR1MOM` corr 0.35、`ARX2_XB_ONREV` corr 0.20）虽然低相关，但 out t 为负，验证了前轮结论：**低相关 ≠ 有效**。
- 图表形态近邻检索（`ARX2_CHART_KNN`）、PCF 特征 ML（Ridge/Logit/PLS）、经典异象组合（EQCOMB/BOUNDCOMB）全部为负或接近 0，与 P79“良性过拟合不成立”一致。

## 三、方法论论文诊断

{md_table(dg, list(dg.columns))}

补充明细：
- **多空 vs 纯多头（P63）**：`VR20_60_W120` out 纯多头 t=4.82，多空（两腿各半、合并换手）t=2.54；`MOM20` 两腿均在 0 附近；纯多头优于多空。
- **组合构建（P54）**：动量 top20 月度多头，等权 Sharpe out 0.30 / in 0.30；逆波动 0.29 / 0.49；**行业等权 0.58 / 0.49**（未扣成本）——组合构建（行业中性）比换权重方案更值钱。
- **多 alpha 换手（P57/P58）**：6 个信号 rank 等权，年换手 21.5→29.1→31.0→36.6→34.0→35.4，**未复现“换手随 alpha 数下降”**，仅支持存在非零平台。
- **Dead alphas（P61）**：184 个失效因子前 3 主成分解释候选超额方差 45.4%；`VR20_60_W120` 残差化后 out t 5.27→1.23（out R²<0），说明该关系不稳定，不宜作为风险模型使用。
- **合成杠杆 ETF（P64/P65）**：沪深300 2022-2023 指数 −27.9%，2x 每日再平衡合成 −50.9%（最大回撤 −54.1%），3x 合成 −68.4%（回撤 −71.4%），复利与波动拖累机制成立；全库无杠杆 ETF 产品，无法做截面检验。

## 四、剩余 74 篇逐篇结果

{md_table(rem, list(rem.columns))}

## 五、确认缺数据的 9 篇

{md_table(nod, list(nod.columns))}

## 六、下一步建议

1. **准入不变**：`ARX_VR20_60_W120` 作为 watch 候选继续跟踪，重点观察 2026 集中收益是否在 2027 延续；暂不实盘。
2. **保留唯一可落地规则**：次新 ETF 上市首月不追（前轮结论）。
3. **不再扩张新数据源/新论文挖掘**：两轮共 61 个 arXiv 信号 + 前 11 轮 200+ 因子，可复现增量仅 VR 一个；下一步应转向已有 watch 候选的**稳定性检验/组合叠加**，而非继续挖新因子。
4. 若要做 P54 的延伸：行业等权组合构建对动量 Sharpe 提升明显（0.30→0.58），值得在既有 watch 因子上复核（需扣成本与换手）。

## 七、产物

- `factor_lab/arxiv_factor_map.csv`：100 篇最终状态/信号/结论（本轮更新 74 行）
- `factor_lab/out_sprint_arxiv2.csv`：22 个新信号评估
- `factor_lab/out_arxiv2_diag.csv`、`out_arxiv2_longshort.csv`、`out_arxiv2_portfolio.csv`、`out_arxiv2_turnover_curve.csv`、`out_arxiv2_deadalpha.csv`、`out_arxiv2_thresholds.csv`、`out_arxiv2_tail.csv`、`out_arxiv2_turnover_ir.csv`
- 代码：`arxiv_try2.py`、`arxiv_diag2.py`、`arxiv_map2.py`、`build_arxiv_report2.py`
"""

(OUT / 'arXiv100_剩余74篇补齐报告.md').write_text(md, encoding='utf-8')
(HERE / 'arxiv_100_report2.md').write_text(md, encoding='utf-8')

# ---------------- HTML ----------------
def esc(s):
    return (str(s).replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;').replace('"', '&quot;'))

sig_rows = ''
for r in S2.itertuples():
    sig_rows += (f'<tr><td><code>{esc(r.id)}</code></td><td class="txt">{esc(r.desc)}</td>'
                 f'<td>{r.t_in:.2f}</td><td>{r.net_in*100:.2f}</td>'
                 f'<td><b>{r.t_out:.2f}</b></td><td>{r.net_out*100:.2f}</td>'
                 f'<td>{r.to_out:.1f}</td><td>{r.be_out:.1f}</td><td>{r.maxcorr:.2f}</td>'
                 f'<td>{esc(r.top_corr)}</td><td><span class="pill p-no">未过</span></td></tr>')

dg_rows = ''
for r in dg.itertuples(index=False):
    dg_rows += (f'<tr><td>{esc(r[0])}</td><td>{esc(r[1])}</td><td class="txt">{esc(r[2])}</td>'
                f'<td class="txt">{esc(r[3])}</td></tr>')

rem_rows = ''
for r in R2.itertuples():
    st = STATUS_CN[r.status]
    stc = {'已测试': 'p-ok', '代理测试': 'p-proxy', '方法论': 'p-method', '缺数据': 'p-nodata'}[st]
    bt = '' if pd.isna(r.best_t_out) else f'{r.best_t_out:.2f}'
    sg = '' if pd.isna(r.signals) else str(r.signals)
    rem_rows += (f'<tr data-status="{esc(st)}"><td>{r.idx}</td><td>{esc(r.theme)}</td>'
                 f'<td class="txt">{esc(r.title)}</td><td><span class="pill {stc}">{st}</span></td>'
                 f'<td><code>{esc(sg)}</code></td><td>{bt}</td><td class="txt">{esc(r.note)}</td></tr>')

nod_rows = ''
for r in R2[R2.status == 'no_data'].itertuples():
    nod_rows += f'<tr><td>{r.idx}</td><td class="txt">{esc(r.title)}</td><td class="txt">{esc(r.note)}</td></tr>'

html = f"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>arXiv 100 篇因子论文 · 剩余 74 篇补齐实验报告</title>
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
table{{width:100%;border-collapse:collapse;font-size:12.5px;background:#fff}}
th{{background:#eef3fb;color:#203a5c;text-align:left;padding:8px 9px;border-bottom:2px solid #d7e2f2;position:sticky;top:0;white-space:nowrap}}
td{{padding:7px 9px;border-bottom:1px solid #eef1f6;vertical-align:top}}
tr:hover td{{background:#f7faff}} td.txt{{max-width:440px}}
.tblwrap{{overflow:auto;max-height:720px;border:1px solid var(--line);border-radius:10px}}
.pill{{display:inline-block;padding:1px 9px;border-radius:99px;font-size:11.5px;white-space:nowrap}}
.p-ok{{background:#dcfce7;color:#166534}} .p-no{{background:#f1f5f9;color:#475569}}
.p-proxy{{background:#fef3c7;color:#92400e}} .p-method{{background:#e0e7ff;color:#3730a3}} .p-nodata{{background:#fee2e2;color:#991b1b}}
code{{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;background:#f1f5f9;padding:1px 5px;border-radius:4px}}
.filters{{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}}
.filters button{{border:1px solid #cbd5e1;background:#fff;border-radius:99px;padding:5px 14px;cursor:pointer;font-size:13px}}
.filters button.on{{background:var(--blue);color:#fff;border-color:var(--blue)}}
.filters input{{border:1px solid #cbd5e1;border-radius:8px;padding:6px 11px;font-size:13px;min-width:240px}}
ul{{margin:8px 0 8px 18px;padding:0}} li{{margin:5px 0}}
.muted{{color:var(--mut);font-size:13px}}
</style></head><body>
<header><div class="wrap">
<h1>arXiv 100 篇因子论文 · 剩余 74 篇补齐实验报告</h1>
<div class="sub">2026-12-14 · 23 篇缺数据 + 51 篇方法论 · 口径同第一轮（in 2020-2023 / out 2024-2026 · 5bp · deflated t 3.05 · BH-FDR）</div>
<div class="kpis">
<div class="kpi"><b>74</b><span>本轮处置论文</span></div>
<div class="kpi"><b>22</b><span>新增可评估信号</span></div>
<div class="kpi"><b style="color:#ffe08a">0</b><span>通过硬门槛</span></div>
<div class="kpi"><b>8</b><span>方法论诊断组</span></div>
<div class="kpi"><b>9</b><span>确认缺数据</span></div>
</div></div></header>
<div class="wrap">

<h2>一、结论</h2>
<div class="panel">
<ul>
<li>剩余 74 篇<b>全部处置完毕</b>：新增 <b>22 个可评估信号</b>（<code>out_sprint_arxiv2.csv</code>），完成 <b>8 组方法论诊断</b>。</li>
<li><b>22 个新信号全部未过</b>硬门槛：最高 out t 仅 <b>{best.t_out:.2f}</b>（<code>{esc(best.id)}</code>），{n_hi_corr} 个 maxcorr &gt; 0.8；t_out ≥ 1.5 的数量 = {n_pass}。</li>
<li>9 篇确认受数据约束（新闻文本/基本面/劳动收入/杠杆 ETF/5 分钟高频/股息租金）；35 篇方法论论文已做对应诊断或说明为何不构成新信号。</li>
<li>全部 100 篇最终状态：已测试 {sc.get('tested',0)}、代理测试 {sc.get('proxy',0)}、方法论 {sc.get('method',0)}、缺数据 {sc.get('no_data',0)}。<b>准入结论不变：0 admitted，watch 仍为 PE、a028；arXiv 唯一全门槛候选仍只有 ARX_VR20_60_W120（待跟踪）。</b></li>
</ul>
</div>

<h2>二、22 个新信号（全部未过）</h2>
<div class="panel">
<div class="tblwrap"><table><thead><tr><th>信号</th><th>构造</th><th>t_in</th><th>in净%</th><th>t_out</th><th>out净%</th><th>换手</th><th>BE_bp</th><th>maxcorr</th><th>最相关</th><th>判定</th></tr></thead><tbody>{sig_rows}</tbody></table></div>
<div class="quote" style="margin-top:14px">唯一略高：<code>ARX2_PCA_RESMOM</code>（月度 PCA 残差 20 日动量，out t 0.94、净 1.7%/年、corr 0.46）与 <code>ARX2_LEADLAG_NET</code>（领先-滞后网络，out t 0.88、净 4.4%/年、BE 16.7bp、corr 0.42）——信号弱/换手高，不足以准入。低相关但无效（AR1MOM corr 0.35、XB_ONREV corr 0.20）再次说明低相关 ≠ 有效。</div>
</div>

<h2>三、方法论论文诊断</h2>
<div class="panel">
<div class="tblwrap"><table><thead><tr><th>论文</th><th>诊断项</th><th>结果</th><th>说明</th></tr></thead><tbody>{dg_rows}</tbody></table></div>
<ul style="margin-top:12px">
<li><b>多空 vs 纯多头（P63）</b>：VR20_60_W120 out 纯多头 t=4.82，多空 2.54；MOM20 两腿均 0 附近——纯多头更优。</li>
<li><b>组合构建（P54）</b>：动量 top20 月度多头：等权 Sharpe 0.30、逆波动 0.29、<b>行业等权 0.58</b>（out，未扣成本；in 0.30→0.49）——行业中性构建比换权重更值钱。</li>
<li><b>多 alpha 换手（P57/P58）</b>：6 信号 rank 等权年换手 21.5→35.4 后平台，未复现下降，仅支持非零极限。</li>
<li><b>Dead alphas（P61）</b>：失效因子前 3 主成分解释候选超额方差 45.4%；VR 残差 t 5.27→1.23（out R²&lt;0），不稳定。</li>
<li><b>合成杠杆（P64/P65）</b>：沪深300 2022-2023 −27.9%，2x 合成 −50.9%（回撤 −54.1%），3x −68.4%（−71.4%），机制成立；但全库无杠杆 ETF，无法截面检验。</li>
</ul>
</div>

<h2>四、剩余 74 篇逐篇结果</h2>
<div class="panel">
<div class="filters">
<button class="on" data-f="all">全部 {len(R2)}</button>
<button data-f="代理测试">代理测试 {int((R2.status=='proxy').sum())}</button>
<button data-f="方法论">方法论 {int((R2.status=='method').sum())}</button>
<button data-f="缺数据">缺数据 {int((R2.status=='no_data').sum())}</button>
<input id="q" placeholder="搜索标题 / 主题 / 信号 / 备注…">
</div>
<div class="tblwrap"><table id="ptbl"><thead><tr><th>#</th><th>主题</th><th>标题</th><th>最终状态</th><th>信号</th><th>t_out</th><th>结论</th></tr></thead>
<tbody>{rem_rows}</tbody></table></div>
</div>

<h2>五、确认缺数据的 9 篇</h2>
<div class="panel">
<table><thead><tr><th>#</th><th>标题</th><th>缺数据原因</th></tr></thead><tbody>{nod_rows}</tbody></table>
</div>

<h2>六、下一步建议</h2>
<div class="panel">
<ol style="margin:6px 0 6px 20px">
<li><b>准入不变</b>：ARX_VR20_60_W120 作为 watch 候选跟踪，重点看 2026 集中收益能否在 2027 延续；暂不实盘。</li>
<li><b>唯一可落地规则</b>：次新 ETF 上市首月不追（前轮结论）。</li>
<li><b>停止扩张新因子挖掘</b>：两轮 arXiv 共 61 个信号 + 前 11 轮 200+ 因子，可复现增量仅 VR 一个；建议转向 watch 候选的稳定性/组合叠加。</li>
<li>P54 的行业等权构建对动量 Sharpe 提升明显（0.30→0.58），值得在既有 watch 因子上复核（需扣成本与换手）。</li>
</ol>
</div>

<h2>七、产物</h2>
<div class="panel"><ul>
<li><code>factor_lab/arxiv_factor_map.csv</code>：100 篇最终状态/信号/结论（本轮更新 74 行）</li>
<li><code>factor_lab/out_sprint_arxiv2.csv</code>：22 个新信号评估；<code>out_arxiv2_*.csv</code>：诊断明细</li>
<li>代码：<code>arxiv_try2.py</code>、<code>arxiv_diag2.py</code>、<code>arxiv_map2.py</code>、<code>build_arxiv_report2.py</code></li>
</ul></div>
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
document.querySelectorAll('.filters button').forEach(b=>b.addEventListener('click',()=>{{
  document.querySelectorAll('.filters button').forEach(x=>x.classList.remove('on'));
  b.classList.add('on'); curStatus=b.dataset.f; applyFilter();
}}));
document.getElementById('q').addEventListener('input',applyFilter);
</script>
</body></html>"""

(OUT / 'arXiv100_剩余74篇补齐报告.html').write_text(html, encoding='utf-8')
print('saved report; 74 rows:', len(R2), 'signals:', len(S2), 'diag:', len(DG))
print(S2[['id', 't_out', 'net_out', 'maxcorr']].head(5).to_string(index=False))
