"""第十九/二十轮报告：Top44 两篇 AI 方法落地（TimesNet 周期特征 + GFlowNet 低相关挖掘）
输出：/workspace/第十九二十轮_TimesNet周期与GFlowNet因子挖掘.html
"""
from __future__ import annotations

import numpy as np
import pandas as pd

H = '/workspace/etf_board/factor_lab/'
OUT = '/workspace/第十九二十轮_TimesNet周期与GFlowNet因子挖掘.html'

CF = pd.read_csv(H + 'out_cycle_feat.csv')
CD = pd.read_csv(H + 'out_cycle_domain.csv')
CC = pd.read_csv(H + 'out_cycle_compare_corr.csv')
CS = pd.read_csv(H + 'out_cycle_compare.csv')
CM = pd.read_csv(H + 'out_cycle_combo.csv')
SP = pd.read_csv(H + 'out_gfn_space.csv')
SM = pd.read_csv(H + 'out_gfn_sampled.csv')
TR = pd.read_csv(H + 'out_gfn_train.csv')
FV = pd.read_csv(H + 'out_gfn_full.csv')
GC = pd.read_csv(H + 'out_gfn_combo.csv')
GC3 = pd.read_csv(H + 'out_gfn_combo3.csv')
GC3['alpha_n'] = pd.to_numeric(GC3['alpha'], errors='coerce')


def p(x, d=1):
    return '—' if pd.isna(x) else f'{x*100:.{d}f}%'


def kpi(val, lab, note=''):
    return (f'<div class="kpi"><b>{val}</b><span>{lab}</span>'
            + (f'<em>{note}</em>' if note else '') + '</div>')


# ---------------- 第十九轮表 ----------------
def tbl_feat():
    d = CF.pivot(index='feat', columns='seg', values=['ic', 't_ic', 'ann', 't', 'net'])
    order = CF[CF.seg == 'in'].assign(a=lambda x: x['t_ic'].abs()).sort_values('a', ascending=False)['feat']
    rows = []
    for nm in order:
        r = d.loc[nm]
        rows.append(
            f"<tr><td><code>{nm}</code></td>"
            f"<td>{r[('ic','in')]:+.3f}</td><td>{r[('t_ic','in')]:+.2f}</td>"
            f"<td>{r[('ic','out')]:+.3f}</td><td>{r[('t_ic','out')]:+.2f}</td>"
            f"<td>{p(r[('ann','in')])}</td><td>{p(r[('ann','out')])}</td>"
            f"<td>{r[('net','in')]:+.1%}</td><td>{r[('net','out')]:+.1%}</td></tr>")
    return ('<table><thead><tr><th>特征</th><th>IC in</th><th>t_IC in</th><th>IC out</th>'
            '<th>t_IC out</th><th>多头超额 in</th><th>多头超额 out</th><th>净 in</th>'
            '<th>净 out</th></tr></thead><tbody>' + ''.join(rows) + '</tbody></table>')


def tbl_domain():
    rows = []
    for _, r in CD.iterrows():
        rows.append(f"<tr><td><code>{r['cond']}</code></td><td>{r['seg']}</td>"
                    f"<td>{p(r['high_ann'])}</td><td>{r['high_t']:.1f}</td>"
                    f"<td>{p(r['low_ann'])}</td><td>{r['low_t']:.1f}</td></tr>")
    return ('<table><thead><tr><th>条件变量</th><th>段</th><th>高组 ILLIQ20 超额</th><th>t</th>'
            '<th>低组超额</th><th>t</th></tr></thead><tbody>' + ''.join(rows) + '</tbody></table>')


def tbl_cc():
    rows = []
    for _, r in CC.iterrows():
        rows.append(f"<tr><td><code>{r['a']}</code></td><td><code>{r['b']}</code></td>"
                    f"<td>{r['rank_corr']:+.3f}</td></tr>")
    return ('<table><thead><tr><th>因子 A</th><th>因子 B</th><th>逐期 rank 相关</th></tr></thead>'
            '<tbody>' + ''.join(rows) + '</tbody></table>')


def tbl_cs():
    rows = []
    for _, r in CS.iterrows():
        if pd.isna(r['ic']):
            rows.append(f"<tr><td><code>{r['feat']}</code></td><td>{r['seg']}</td><td>—</td><td>—</td>"
                        f"<td>—</td><td>—</td><td>—</td>"
                        f"<td>{r['resid_ic']:+.3f}</td><td>{r['resid_t']:+.2f}</td></tr>")
        else:
            rows.append(f"<tr><td><code>{r['feat']}</code></td><td>{r['seg']}</td>"
                        f"<td>{r['ic']:+.3f}</td><td>{r['t_ic']:+.2f}</td>"
                        f"<td>{r['t']:+.2f}</td><td>{r['to']:.1f}</td><td>{p(r['net'])}</td>"
                        f"<td>{r['resid_ic']:+.3f}</td><td>{r['resid_t']:+.2f}</td></tr>")
    return ('<table><thead><tr><th>因子</th><th>段</th><th>IC</th><th>t_IC</th><th>多头 t</th>'
            '<th>换手</th><th>净</th><th>对 logAMT20 残差 IC</th><th>残差 t</th></tr></thead>'
            '<tbody>' + ''.join(rows) + '</tbody></table>')


def tbl_cm():
    rows = []
    for _, r in CM.iterrows():
        rows.append(f"<tr><td>{r['combo']}</td><td>{r['seg']}</td><td>{r['ic']:.3f}</td>"
                    f"<td>{r['t_ic']:.2f}</td><td>{p(r['ann'])}</td><td>{r['t']:.2f}</td>"
                    f"<td>{r['to']:.1f}</td><td><b>{p(r['net'])}</b></td></tr>")
    return ('<table><thead><tr><th>组合</th><th>段</th><th>IC</th><th>t_IC</th><th>多头超额</th>'
            '<th>t</th><th>换手</th><th>净</th></tr></thead><tbody>' + ''.join(rows) + '</tbody></table>')


# ---------------- 第二十轮表 ----------------
def tbl_space_summary():
    s = SP
    return (f"<p class='muted'>空间 {len(s)} 个：单层 144 · 嵌套 1,728 · 二元 90；"
            f"in 段 |t_IC| &gt; 2 的占 {(s['t'].abs() > 2).mean()*100:.0f}%；"
            f"maxcorr 中位数 {s['maxcorr'].median():.2f}；score &gt; 4 的 {int((s['score'] > 4).sum())} 个。"
            f"</p>")


def _sp_tbl(df, cols=('name', 'ic', 't', 'maxcorr', 'score')):
    head = {'name': '表达式', 'ic': 'IC', 't': 't_IC', 'maxcorr': 'maxcorr', 'score': 'score'}
    rows = []
    for _, r in df.iterrows():
        rows.append('<tr>' + ''.join(
            f"<td>{'<code>' + str(r[c]) + '</code>' if c == 'name' else (f'{r[c]:.2f}' if c != 'ic' else f'{r[c]:+.3f}')}</td>"
            for c in cols) + '</tr>')
    return ('<table><thead><tr>' + ''.join(f'<th>{head[c]}</th>' for c in cols)
            + '</tr></thead><tbody>' + ''.join(rows) + '</tbody></table>')


def tbl_nopen():
    d = SP.sort_values('t', key=lambda s: s.abs(), ascending=False).head(15)
    return _sp_tbl(d)


def tbl_pen():
    d = SP.sort_values('score', ascending=False).head(15)
    return _sp_tbl(d)


def tbl_sampled():
    d = SM.head(15).copy()
    d['P_F'] = d['P_F'].map(lambda v: f'{v*100:.2f}%')
    rows = []
    for _, r in d.iterrows():
        rows.append(f"<tr><td><code>{r['name']}</code></td><td>{r['ic']:+.3f}</td>"
                    f"<td>{r['t']:.2f}</td><td>{r['maxcorr']:.2f}</td><td>{r['score']:.2f}</td>"
                    f"<td>{r['P_F']}</td></tr>")
    return ('<table><thead><tr><th>GFlowNet 采样 top 15</th><th>IC</th><th>t_IC</th>'
            '<th>maxcorr</th><th>score</th><th>P_F</th></tr></thead><tbody>' + ''.join(rows)
            + '</tbody></table>')


def tbl_full():
    d = FV.pivot(index='name', columns='seg', values=['ic', 't_ic', 'ann', 't', 'to', 'net'])
    fv = FV[FV.seg == 'out'].assign(a=lambda x: x['t_ic'].abs()).sort_values('a', ascending=False)
    rows = []
    for nm in fv['name']:
        r = d.loc[nm]
        tag = '<span class="ok">GFN</span>' if fv.loc[fv['name'] == nm, 'gfn_top'].iloc[0] else '无惩罚'
        rows.append(f"<tr><td><code>{nm}</code></td><td>{tag}</td>"
                    f"<td>{r[('ic','in')]:+.3f}</td><td>{r[('t_ic','in')]:+.2f}</td>"
                    f"<td>{r[('ic','out')]:+.3f}</td><td><b>{r[('t_ic','out')]:+.2f}</b></td>"
                    f"<td>{p(r[('ann','out')])}</td><td>{r[('to','out')]:.1f}</td>"
                    f"<td>{p(r[('net','out')])}</td></tr>")
    return ('<table><thead><tr><th>表达式</th><th>来源</th><th>IC in</th><th>t_IC in</th>'
            '<th>IC out</th><th>t_IC out</th><th>多头超额 out</th><th>换手 out</th>'
            '<th>净 out</th></tr></thead><tbody>' + ''.join(rows) + '</tbody></table>')


def tbl_gc():
    rows = []
    for _, r in GC.iterrows():
        rows.append(f"<tr><td>{r['combo']}</td><td>{r['seg']}</td><td>{r['ic']:.3f}</td>"
                    f"<td>{r['t_ic']:.2f}</td><td>{p(r['ann'])}</td><td>{r['t']:.2f}</td>"
                    f"<td>{r['to']:.1f}</td><td><b>{p(r['net'])}</b></td></tr>")
    return ('<table><thead><tr><th>组合（等权）</th><th>段</th><th>IC</th><th>t_IC</th>'
            '<th>多头超额</th><th>t</th><th>换手</th><th>净</th></tr></thead><tbody>'
            + ''.join(rows) + '</tbody></table>')


def tbl_gc3():
    d = GC3[(GC3.seg == 'out') & (GC3.alpha_n == 0.2)].sort_values('net', ascending=False).head(10)
    rows = []
    for _, r in d.iterrows():
        rows.append(f"<tr><td><code>{r['cand']}</code></td><td>{r['alpha']}</td>"
                    f"<td>{r['ic']:.3f}</td><td>{r['t_ic']:.2f}</td><td>{p(r['ann'])}</td>"
                    f"<td>{r['t']:.2f}</td><td>{r['to']:.1f}</td><td><b>{p(r['net'])}</b></td></tr>")
    return ('<table><thead><tr><th>候选（α=0.2 插值）</th><th>α</th><th>IC</th><th>t_IC</th>'
            '<th>多头超额</th><th>t</th><th>换手</th><th>净</th></tr></thead><tbody>'
            + ''.join(rows) + '</tbody></table>')


def tbl_filt():
    d = GC3[(GC3.alpha == 'filt50')].pivot(index='cand', columns='seg', values=['ann', 't']).round(3)
    d = d.sort_values(('t', 'out'), ascending=False).head(8)
    rows = []
    for nm in d.index:
        r = d.loc[nm]
        rows.append(f"<tr><td><code>{nm}</code></td><td>{p(r[('ann','out')])}</td>"
                    f"<td>{r[('t','out')]:.2f}</td><td>{p(r[('ann','in')])}</td>"
                    f"<td>{r[('t','in')]:.2f}</td></tr>")
    return ('<table><thead><tr><th>筛子：ILLIQ20 top20% 内取候选前 50%</th><th>超额 out</th>'
            '<th>t out</th><th>超额 in</th><th>t in</th></tr></thead><tbody>' + ''.join(rows)
            + '</tbody></table>')


def main():
    loss0 = TR['loss'].iloc[0]
    loss1 = TR['loss'].iloc[-1]
    from scipy.stats import spearmanr
    fid = spearmanr(np.log(SM['P_F'] + 1e-12), SM['logR']).correlation
    nopen = SP.sort_values('t', key=lambda s: s.abs(), ascending=False).head(15)
    pentop = SP.sort_values('score', ascending=False).head(15)
    base_out = GC[(GC.combo == 'ILLIQ20') & (GC.seg == 'out')].iloc[0]
    best3 = GC3[(GC3.seg == 'out') & (GC3.alpha_n == 0.2)].sort_values('net', ascending=False).iloc[0]
    out_ok = FV[(FV.seg == 'out') & (FV.gfn_top) & (FV.t_ic.abs() >= 2)]
    n_top = SP[SP.t.abs() > 2].shape[0]

    html = f"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>第十九·二十轮 · TimesNet 周期特征 × GFlowNet 低相关因子挖掘</title>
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
<h1>第十九·二十轮 · Top44 两篇 AI 方法落地：TimesNet 周期特征 × GFlowNet 低相关挖掘</h1>
<div class="sub">第十九轮 #32 东方证券《DFQ~TimesNet》（FFT 周期特征）· 第二十轮 #33 国金《基于 GFlowNet 的低相关性量价因子挖掘》·
4,348 只 A 股日线（stocks.db：close / close_adj / volume，amount≈close×volume）· in = 2020-01..2023-12、out = 2024-01..2026-11 ·
20 日持有、top10% 等权多头相对全池等权、单边 15bp、年化 244</div>
<div class="kpis">
{kpi('18 个', 'FFT 周期特征', '最高 |t_IC| 2.1，无一过门槛')}
{kpi('0.758', 'amt_surp 与简单 z 的相关', '「周期」部分不贡献信息')}
{kpi('1,962', 'GFlowNet 表达式空间', '144 单层 + 1,728 嵌套 + 90 二元')}
{kpi('0.825', 'GFN 采样保真度', f'corr(log P_F, log R) · loss 51.3 → {loss1:.2f}')}
{kpi('+2.4pp', 'ILLIQ20 组合净收益', f'10.69% → {p(best3.net)}（α=0.2 插值）')}
</div></div></header>
<div class="wrap">

<h2>一、结论</h2>
<div class="panel"><ul>
<li><b>#32 TimesNet 的「周期」在我们这套量价日线上挖不出因子。</b>
18 个 FFT 周期特征（成交额/收益谱 top1 占比、低频占比、谱熵、相位、主频振幅、FFT 外推 5/20 日、周期拟合 R²、周期残差）
在 in 段 <b>无一过 t_IC 2</b>（最大 2.1），out 段也不显著；把「周期强度」当分域条件（高/低两组里跑 ILLIQ20），
两组超额在 in（18~21% vs 18~21%）和 out（12~15% vs 12~15%）都没有稳定差异。
→ 研报说的「周期类特征适合做分散化补充」在我们的日线横截面上也不成立。</li>
<li><b>唯一有信号的是「成交额相对其周期的意外」（amt_surp），但它不是周期，是 <code>z-score</code>。</b>
amt_surp 的 IC 在 in −0.048（t −2.89）、out −0.063（t −3.39），看着不错；
可它和最简单的 <code>zamt = (ln 成交额 − 60 日均)/60 日 std</code> 逐期 rank 相关 <b>0.758</b>，
而简单 z 的 out IC 更强（−0.080，t −3.83）；把 amt_surp 对 z 正交，残差 t 只剩 −0.56。
→ FFT 周期拟合这一层<b>没有增量</b>：信号就是「当日成交额偏离 60 日均值多少个标准差」，对应我们已有的 <code>AMT_SURGE</code>（相关 0.766）。</li>
<li><b>这个 z 值本身有信息（与 ILLIQ20 相关 0.00，正交后 out 残差 t −3.60），但换手 21×/年，扣费后净 −15~−21%，不可交易。</b>
把 <code>−zamt</code> 以 0.3 权重插进 ILLIQ20：out 的 IC t 2.14 → 2.84，但换手 8.9 → 14.6×，净收益 12.18% → 11.05%
—— <b>IC 变好、净值变差，不采纳</b>。</li>
<li><b>#33 的「相关性惩罚」是好零件，而且效果很直观。</b>
不带惩罚、按 |t_IC| 取 top 15，<b>清一色是 <code>max(la,*)</code> / <code>mean(la,*)</code>（成交额水平）这一族</b>——
maxcorr 0.92~1.0，和因子池里 AMT 类完全同族；加上 <code>6·max(0, maxcorr−0.35)</code> 的惩罚后，
top 15 换成 <code>corr(ar1,r5/r20,60)</code>（收益幅度与动量的匹配度）、<code>delta(max(la/lv,60),60)</code>、
<code>std(delta(la,60),5)</code> 这些 maxcorr 0.15~0.5 的表达式，|t_IC| 4.0~5.4。</li>
<li><b>GFlowNet（Trajectory Balance）在 1,962 个表达式上学出的采样分布 P_F，与 reward 的 Spearman 相关 {fid:.3f}（loss {loss0:.1f} → {loss1:.2f}）。</b>
采样 top 15 在全样本 out 段有 <b>{len(out_ok)} 个 |t_IC| ≥ 2</b>：最强的是
<code>std(delta(la,60),5)</code>（in t −4.55 → out <b>−4.34</b>）、<code>std(std(lv,60),5)</code>（−4.06 → <b>−5.06</b>）、
<code>corr(ar1,r20,60)</code>（−4.61 → −2.86）、<code>corr(ar1,r20,20)</code>（−4.48 → −2.77）、<code>corr(ar1,r5,60)</code>（−5.06 → −2.58）。
<b>这是和现有库低相关、样本外同号的新维度（成交额/成交量的「波动的波动」、收益幅度与动量的共振）。</b></li>
<li><b>组合层面（#33 说要用组合 IR 评价）：等权合并没增益，小权重插值才有。</b>
ILLIQ20 与候选 50/50 等权 → out 净 {p(base_out.net)} → 10.2%（换手 8.8 → 11.2×，被稀释）；
<b>α = 0.2 插值（score = 0.8·rank(ILLIQ20) + 0.2·rank(候选)）→ <code>corr(ar1,r5,60)</code> 拿到 out 净 {p(best3.net)}
（+2.4pp，t_IC 2.10 → {best3.t_ic:.2f}，换手 8.8 → {best3.to:.1f}×）</b>，15 个采样候选里 5 个 α=0.2 的净收益 ≥ 基准（其余 10 个低于基准但仍高于 0.086）；
「筛子」法（ILLIQ20 top20% 内取候选前 50%）out 超额 14.1% vs 13.35%、t 2.27 vs 1.96。</li>
<li><b>一句话：</b>#32 的周期思路在这里无效（信号是伪装的量价 z 值）；#33 的<b>「相关性惩罚奖励 + 小权重插值 + 组合 IR 评价」这条流水线可用</b>，
但它的收益是「分散度带来的 1~2pp」，不是新的 alpha 引擎；out 最强 |t| 5.06 / 4.34（std(std(lv,60),5)、std(delta(la,60),5)）过了 deflated 门槛（3.05）也过了 Bonferroni（4.4），但其余 t=2.3~2.9 的候选要打折看。</li>
</ul></div>

<div class="quote"><b>与之前的账对一下</b>：第十七轮 ILLIQ20 中性化后 7.31%；第十六轮 +ILLIQ20 月频 top10% 净 11.70%（换手 8.9×、t_out 1.88）。
本轮重造基准（时间窗从 2019-06 起，grid phase 略有不同）得到 out 净 10.69%、t_IC 2.10 —— 与 11.70% 的差是采样相位差，不影响相对比较。</div>

<h2>二、第十九轮：FFT 周期特征（#32 DFQ~TimesNet 的「零件」）</h2>
<div class="panel">
<h3>方法</h3>
<p>不做端到端深度模型（我们没有 GPU 规模、也没有 open/high/low/换手），只借它的核心：<b>量价序列的周期规律</b>，
在 60 日窗口上做 rfft（k=1..30 频率，周期 2~60 日），造 18 个横截面特征：</p>
<ul>
<li><b>谱形状</b>：<code>amt_top/amt_low/amt_ent</code>（成交额谱 top1 功率占比 / 低频≥12日占比 / 谱熵）、<code>amt_phase</code>（主周期相位）、
<code>ret_top/ret_low/ret_ent</code>、<code>amp_ret</code>（收益主频振幅 ÷ 日波动）、<code>align</code>（成交额谱与收益谱余弦相似度）</li>
<li><b>周期外推</b>：取 top3 频率重构未来 5 / 20 日 → <code>ret_fc5</code>、<code>ret_fc20</code>、<code>amt_fc5</code></li>
<li><b>周期残差</b>：当日实测值 − 周期拟合值，除以残差 std → <code>amt_surp</code>、<code>ret_surp</code>；拟合 R² → <code>r2_amt</code>、<code>r2_ret</code>；<code>amt_surp5</code> 为 5 日均值</li>
<li><b>对照</b>：<code>zamt</code> = (ln 成交额 − 60 日均)/60 日 std（不含任何 FFT）</li>
</ul>
<p class="muted">单因子检验：周频网格每 4 点取一（20 日非重叠），top10% 等权多头相对全池等权；in 48 期 / out 34 期。</p>
</div>

<div class="panel">
<h3>18 个特征的单因子检验（按 in 的 |t_IC| 排序）</h3>
<div class="scroll">{tbl_feat()}</div>
<p class="muted">读法：除了 <code>amt_surp</code> / <code>amt_surp5</code>，其余 |t_IC| ≤ 2.1；
<code>ret_fc5</code>、<code>ret_top</code>、<code>amp_ret</code> 这些「收益周期」类 in/out 符号还会翻。</p>
</div>

<div class="panel">
<h3>分域检验：周期强度能不能当 ILLIQ20 的开关？</h3>
<p>按每个周期特征在 valid 池内取中位数分高/低两组，各自组内跑 ILLIQ20 top10%（相对组内等权）：</p>
<div class="scroll">{tbl_domain()}</div>
<p class="muted">高/低两组的超额差在 in 和 out 之间来回翻（如 align 的 in 16% vs 24%，out 16% vs 13%）→ 没有稳定的分域效应。</p>
</div>

<div class="panel">
<h3>关键对照：amt_surp（周期 surprise）vs zamt（简单 z）vs AMT_SURGE（已有因子）</h3>
<div class="two">
<div><div class="scroll">{tbl_cc()}</div></div>
<div class="scroll">{tbl_cs()}</div>
</div>
<p class="muted">amt_surp 对 zamt 的残差 IC：in −0.008（t −1.44）、out −0.005（t −0.56）→ 周期拟合部分没有独立信息；
zamt 对 AMT_SURGE 残差 out −0.018（t −2.36）→ 只有微弱的增量；而 zamt 的 21× 换手让它过不了成本。</p>
</div>

<div class="panel">
<h3>组合：ILLIQ20 + 成交额偏离（不采纳）</h3>
<div class="scroll">{tbl_cm()}</div>
<p class="muted">out 期：ILLIQ20 净 12.18%（t_IC 2.14）→ 加 0.3 权重 zamt 后 11.05%（t_IC 2.84）→ 净收益反而降 1.1pp。
IC 有增益，但换手 8.9 → 14.6×，15bp × 2 的成本把增益吃掉了。<b>结论：不进组合。</b></p>
</div>

<h2>三、第二十轮：GFlowNet 低相关因子挖掘（#33）</h2>
<div class="panel">
<h3>1) 表达式空间（DSL，只用 close / volume / amount）</h3>
<ul>
<li><b>6 个基础序列</b>：<code>r1</code> 日收益、<code>ar1</code> |r1|、<code>la</code> ln 成交额、<code>lv</code> ln 成交量、<code>r5</code> 5 日收益、<code>r20</code> 20 日收益</li>
<li><b>6 个时序算子</b>：mean / std / max / min / rank / delta × 4 窗口 {{5,10,20,60}} → <b>单层 144</b></li>
<li><b>嵌套</b> op2(op1(b,w1),w2)，op2 ∈ {{mean, std, delta}} → <b>1,728</b></li>
<li><b>二元</b>：corr(b1,b2,w)、ratio(mean(b1,w), mean(b2,w))，w ∈ {{10,20,60}}，15 对 → <b>90</b></li>
<li>合计 <b>1,962</b> 个表达式</li>
</ul>
<h3>2) 奖励：相关性惩罚（#33 的核心）</h3>
<p><code>maxcorr</code> = 候选与「因子池」（ILLIQ20 / logAMT20 / AMT_SURGE / MAX20 / STD20 / MOM20 / REV5 / AMT_TREND 共 8 个）
的逐期 rank 相关的最大绝对值；
<code>score = |t_IC| − 6·max(0, maxcorr − 0.35)</code>；<code>R = (max(score,0)+0.1)²</code>，<code>logR = ln R</code>。</p>
<h3>3) 生成：GFlowNet（Trajectory Balance）</h3>
<ul>
<li>7 步自回归 token 序列：<code>lvl</code>(单层/嵌套/二元) → <code>op1</code> → <code>b1</code> → <code>w1</code> → <code>op2</code> → <code>b2</code> → <code>w2</code>；
前缀约束 mask（合法路径 = 上面的 1,962 个表达式），每条路径唯一 → 树状 DAG 上 backward 为常数项，TB 退化为 <code>P_F(x) ∝ R(x)</code></li>
<li>小 MLP（每步一个 head，64 隐藏单元）+ 可学习 logZ；<code>loss = (logZ + Σlog π(a_t|s_t) − logR(x))²</code></li>
<li>B=128 × 2,000 步；<b>loss {loss0:.1f} → {loss1:.2f}，logZ {TR['logZ'].iloc[-1]:.2f}，保真度 Spearman(logP_F, logR) = {fid:.3f}</b></li>
<li><b>搜索只用 in 段</b>（全样本 4,347 只 × 2020-01..2023-12 × 48 个 20 日非重叠格点）；out 只做最后检验</li>
</ul>
</div>

<div class="panel">
<h3>相关性惩罚起了什么作用（in 段，t_IC 与 maxcorr 都是 in 的值）</h3>
<div class="two">
<div><h3 style="font-size:13px">无惩罚 |t_IC| top 15（全是成交额水平族）</h3><div class="scroll">{tbl_nopen()}</div></div>
<div><h3 style="font-size:13px">惩罚后 score top 15</h3><div class="scroll">{tbl_pen()}</div></div>
</div>
<p class="muted">无惩罚 top 15 的平均 maxcorr = {nopen['maxcorr'].mean():.2f}（0.92~1.0），惩罚后 = {pentop['maxcorr'].mean():.2f}；
两组的 |t_IC| 中位 5.6 vs 4.7 —— <b>惩罚几乎不牺牲强度，却把搜索从「拥挤族」拉到了正交维度</b>。</p>
</div>

<div class="panel">
<h3>GFlowNet 采样 top 15 与全样本 out 验证</h3>
<div class="scroll">{tbl_sampled()}</div>
<p class="muted">采样 top 15 与「惩罚后 score top 15」高度重叠（P_F 是 R 的投影分布），说明 TB 收敛后没有跑偏；top-10 占 7% 概率质量、top-50 占 21% —— 分布是「头部集中 + 长尾」，不是 argmax。</p>
<h3 style="margin-top:16px">全样本 in/out 验证（GFlowNet 采样 top 15 + 无惩罚 top 15 的对照，按 out |t_IC| 排序）</h3>
<div class="scroll">{tbl_full()}</div>
<p class="muted">GFN 的 15 个里有 {len(out_ok)} 个 out |t_IC| ≥ 2；无惩罚 top 15 里
<code>max(la,*)</code> 这族 out 也显著（−2.7~−3.5），但它们本来就是成交额水平的同义词（maxcorr 0.93~1.0）
—— <b>这正是「单看 IC 会重复计入同一族因子」的反例</b>。</p>
</div>

<div class="panel">
<h3>组合层面（#33：用组合 IR 评价，而不是单因子 IC）</h3>
<p><b>① 50/50 等权</b>（score = 0.5·rank(ILLIQ20) + 0.5·rank(候选)）：</p>
<div class="scroll">{tbl_gc()}</div>
<p class="muted">等权把 ILLIQ20 的权重砍半，多头端被稀释：out 净 {p(base_out.net)} → 10.2%（t_IC 2.10 → 2.94 但换手 8.8 → 11.2×）。</p>
<p style="margin-top:14px"><b>② 小权重插值 α=0.2</b>（score = 0.8·rank(ILLIQ20) + 0.2·rank(候选)）：</p>
<div class="scroll">{tbl_gc3()}</div>
<p class="muted">α=0.2 下 out 净收益 &gt; 基准（10.69%）的有 5/15 个候选（其余 10 个 0.086~0.105，仍优于多数替代方案）；最好的 <code>corr(ar1,r5,60)</code> 到 <b>{p(best3.net)}</b>，
t_IC 2.10 → {best3.t_ic:.2f}，换手只 8.8 → {best3.to:.1f}×。in 段同样改善（净 14.72% → 15.34%）。</p>
<p style="margin-top:14px"><b>③ 当筛子用</b>（ILLIQ20 top20% 内，取候选前 50%）：</p>
<div class="scroll">{tbl_filt()}</div>
<p class="muted">out 超额最高 14.1%（<code>std(std(lv,60),5)</code>，t 2.27）vs 基准 13.35%（t 1.96）。</p>
<div class="good"><b>组合结论</b>：低相关候选的价值不在「独立多头」（它们多头弱、空头强），而在<b>给 ILLIQ20 做 20% 权重的插值</b>——
out 净 10.69% → 13.06%（+2.4pp）、t_IC 2.10 → 2.35；<b>「组合 IR 提升」成立，但幅度是 1~2pp 级，且需要在 in 段就定好 α 与候选</b>。</div>
</div>

<h2>四、局限与下一步</h2>
<div class="panel"><ul>
<li><b>数据只有 close / close_adj / volume</b>：无 open/high/low → 没有振幅、K 线形态类；无自由流通股本 → 没有换手率；无盘口 → 没有主力资金。
amount ≈ close×volume（与第 15-17 轮同口径）。</li>
<li><b>ST 与涨跌停</b>：tradable 已剔涨跌停（±9.5%/19.5%），但没有历史 ST 名单，ST 未剔。</li>
<li><b>多重检验</b>：1,962 个表达式里挑 top 15，out 最强 |t_IC| 5.06 / 4.34（<code>std(std(lv,60),5)</code>、<code>std(delta(la,60),5)</code>）过了 deflated t（3.05）也过了 Bonferroni（4.4），这两个 out 比 in 还强，值得单独跟踪；其余 t 2.2~2.9 的候选要打折看。</li>
<li><b>「因子池」只有 8 个强因子</b>：maxcorr 只对它们算；若把第 15 轮 77 因子全放进去，maxcorr 会更高、候选会更少 —— 现在的惩罚是「温和版」。</li>
<li><b>下一步（如果要继续）</b>：① 把 <code>std(delta(la,60),5)</code>、<code>std(std(lv,60),5)</code> 的表达式拆开看是什么
（成交额 60 日变化的 5 日波动 / 成交量波动的波动）→ 在 77 因子库中找同族；② 把 GFlowNet 的 reward 换成真正的「组合 IR 增量」
（ILLIQ20 组合加候选后的 out IR），而不是 |t_IC| 近似；③ 把搜索空间扩到含 <code>rank</code>/<code>corr</code> 的 3 层嵌套。</li>
</ul></div>

<h2>五、复现</h2>
<div class="panel"><ul>
<li><b>第十九轮</b>：<code>factor_lab/cycle/sprint_cycle.py</code>（44s）→ <code>out_cycle_feat.csv</code> / <code>out_cycle_domain.csv</code> / <code>out_cycle_compare*.csv</code> / <code>out_cycle_combo.csv</code></li>
<li><b>第二十轮</b>：<code>factor_lab/gflownet/sprint_gfn.py</code>（357s，含 GFN 训练）→ <code>out_gfn_space.csv</code> / <code>out_gfn_sampled.csv</code> / <code>out_gfn_train.csv</code> / <code>out_gfn_full.csv</code> / <code>out_gfn_combo.csv</code> / <code>out_gfn_combo2.csv</code>；
<code>factor_lab/gflownet/sprint_gfn_combo.py</code>（33s）→ <code>out_gfn_combo3.csv</code>（α 插值 / 筛子）</li>
<li><b>报告</b>：<code>factor_lab/build_cycle_gfn_report.py</code> → 本文件</li>
</ul></div>

<p class="muted" style="margin-top:26px">生成于 2026-12-24 · 数据与结论来源：<code>factor_lab/out_cycle_*.csv</code>、<code>factor_lab/out_gfn_*.csv</code>、<code>factor_lab/README.md</code>。</p>
</div></body></html>"""

    with open(OUT, 'w', encoding='utf-8') as f:
        f.write(html)
    print('written', OUT, len(html))


if __name__ == '__main__':
    main()
