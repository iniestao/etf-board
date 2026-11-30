#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成 p4 报告 HTML（内嵌 echarts，单文件可离线打开）"""
from __future__ import annotations

import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / 'out_tl'
ECH = '/opt/sandbox-prefetched/blobs/skill/skill_2095529028653199360/8.4.0/smart-charts/assets/echarts.min.js'


def j(name):
    return json.loads((OUT / name).read_text())


BETA = j('p4_chart_beta.json')
BG = j('p4_chart_bgroup.json')
NAV = j('p4_chart_nav.json')
EX = j('p4_chart_excess.json')

ech = Path(ECH).read_text()

HTML = r'''<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>β、状态与择时 · 对「自上而下状态轮动」的检验</title>
<style>
*{box-sizing:border-box}
body{margin:0;padding:24px 20px 44px;background:#f6f4f0;color:#2c3038;
  font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
  font-size:13px;line-height:1.6;-webkit-font-smoothing:antialiased}
.wrap{max-width:1000px;margin:0 auto}
h1{font-size:20px;margin:0 0 5px;font-weight:650;letter-spacing:-.2px}
.meta{color:#8b939e;font-size:11.5px;margin-bottom:18px}
.lede{background:#fff;border:1px solid #e3e7ec;border-left:3px solid #b4453c;
  border-radius:8px;padding:15px 18px;margin-bottom:20px;font-size:13.5px;line-height:1.78}
.lede b{color:#b4453c}
h2{font-size:14px;margin:26px 0 4px;font-weight:640}
h2 em{font-style:normal;color:#a8afb8;font-weight:400;font-size:11.5px;margin-left:7px}
h3{font-size:12.5px;margin:16px 0 7px;font-weight:600;color:#414852}
p{margin:8px 0}
.sub{color:#7b838f;font-size:11.5px;margin:2px 0 10px}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e3e7ec;
  border-radius:9px;overflow:hidden;font-size:12px;margin:10px 0}
th,td{padding:7px 11px;text-align:right;border-bottom:1px solid #f0f2f5;
  font-variant-numeric:tabular-nums}
th:first-child,td:first-child{text-align:left}
th{background:#fafbfc;color:#7b838f;font-weight:550;font-size:11px;white-space:nowrap}
tr:last-child td{border-bottom:none}
tr.hl td{background:#fdf7f5;font-weight:600}
tr.dim td{color:#9aa3ad}
.up{color:#c0392b}.dn{color:#2e7d5b}.mut{color:#9aa3ad}
.tag{display:inline-block;padding:1px 7px;border-radius:4px;font-size:10.5px;
  font-weight:600;letter-spacing:.2px;white-space:nowrap}
.t-yes{background:#fbeceb;color:#b4453c}
.t-no{background:#eef2f5;color:#6b7683}
.chart{background:#fff;border:1px solid #e3e7ec;border-radius:10px;
  padding:12px 8px 4px;margin:10px 0}
.chart .cap{font-size:11px;color:#8b939e;padding:0 8px 8px;line-height:1.6}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.note{padding:13px 16px;background:#fff;border:1px solid #e3e7ec;border-radius:9px;
  font-size:11.8px;color:#5c6470;line-height:1.78;margin:12px 0}
.note b{color:#2c3038}
.warn{background:#fffaf6;border-color:#f0dfd0}
.warn b{color:#a8613a}
.kpi{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:12px 0}
.kpi div{background:#fff;border:1px solid #e3e7ec;border-radius:9px;padding:11px 12px}
.kpi .k{font-size:10.5px;color:#9aa3ad;margin-bottom:2px}
.kpi .v{font-size:19px;font-weight:640;letter-spacing:-.4px;font-variant-numeric:tabular-nums}
.kpi .v small{font-size:10.5px;font-weight:400;color:#9aa3ad;margin-left:2px}
ul{margin:6px 0;padding-left:19px}li{margin:4px 0}
.q{color:#b4453c;font-weight:600}
@media(max-width:780px){
 .grid2{grid-template-columns:1fr}.kpi{grid-template-columns:repeat(2,1fr)}
 body{padding:16px 13px 34px}h1{font-size:17px}
 table{font-size:11px}th,td{padding:6px 7px}
 table td:first-child,table th:first-child{width:auto}
}
</style></head><body><div class="wrap">

<h1>β、状态与择时</h1>
<div class="meta">对「先判牛熊震荡，再在状态内干最强」的检验 · 样本 2016-01 → 2026-11 · A 股 ETF 池（去重，成交额&gt;3000 万）</div>

<div class="lede">
你的想法里有三件事，必须分开判：<b>β 的存在</b>是真的，<b>β 的溢价</b>也是真的，但<b>「事前判断状态」这个环节做不到</b>——
它要求的预测精度，比任何人都能提供的都高。<br>
真正能落地的形态不是「预判后切换」，而是<b>「不预判、常驻高 β、用闸门控回撤」</b>。后者在样本外把年化从 6.63% 抬到 9.71%，
代价是 63% 的时间你在跑输。
</div>

<h2>一、四句话，逐条判决<em>先说结论，证据在后</em></h2>

<table>
<tr><th style="width:30%">你的断言</th><th style="width:10%">判决</th><th>关键数字</th></tr>
<tr><td>有些行业 ETF 的 β 远大于 1</td><td><span class="tag t-yes">成立</span></td>
<td>截面跨度 <b>−0.34 ~ 3.16</b>；β&gt;1.5 只占 <b>10.4%</b>，β&gt;2 只有 <b>0.2%</b>。最高科创芯片 2.11，最低银行 −0.34</td></tr>
<tr><td>应该先判断牛/熊/震荡</td><td><span class="tag t-no">做不到</span></td>
<td>三态判定与事后真值的 <b>κ = +0.017</b>（0 等于瞎猜）；牛市 25 次只认出 <b>3 次</b></td></tr>
<tr><td>牛市就干动量最强</td><td><span class="tag t-no">反了</span></td>
<td>牛市里横截面动量 IC = <b>0.0026</b>（t=0.04）；熊市里 IC = <b>−0.175</b>（t=−2.38，显著为负）</td></tr>
<tr><td>牛市就干 β 最大的</td><td><span class="tag t-no">无 alpha</span></td>
<td>β 分 5 组：Q5 年化 <b>5.30%</b> &lt; Q1 <b>6.33%</b>；β 中性化后 Q5 = −0.28%（t=0.11）</td></tr>
</table>

<div class="note">
<b>但有一点你是对的，而且很重要：</b>P3 用 ρ=0.96 把 A 股宽基、风格、行业全部合成一簇，
这个处理掩盖了一个事实 —— <b>相关高不等于风险相同</b>。同一个簇里，β 从 −0.34 到 3.16，
银行和科创芯片根本不是一个东西。你指出的这个问题真实存在，下面第二节就是它的量化。
</div>

<h2>二、β 确实拉开了档次<em>但你猜的量级偏高了</em></h2>

<div class="kpi">
<div><div class="k">中位 β</div><div class="v">0.98</div></div>
<div><div class="k">β &gt; 1.5 占比</div><div class="v">10.4<small>%</small></div></div>
<div><div class="k">β &gt; 2.0 占比</div><div class="v">0.2<small>%</small></div></div>
<div><div class="k">极差</div><div class="v">3.50<small>−0.34→3.16</small></div></div>
</div>

<div class="chart"><div id="c_beta" style="height:230px"></div>
<div class="cap">17,019 个「ETF×月」观测的 120 日滚动 β（对 A 股宽基等权）。虚线 = 1.0。
右尾很薄：真正 β&gt;1.5 的只有一成，绝大多数行业 ETF 的 β 在 0.7~1.3 之间。</div></div>

<div class="grid2">
<div class="chart"><div id="c_bgroup" style="height:230px"></div>
<div class="cap">按 β 分 5 组等权持有，下月收益（年化）。柱=原始，线=β 中性化后。
<b>高 β 组原始年化反而低于低 β 组，中性化后全部归零。</b><br>
各组实测 β：Q1 0.50 / Q2 0.80 / Q3 1.00 / Q4 1.20 / Q5 1.46。</div></div>
<div class="chart"><div id="c_ic" style="height:230px"></div>
<div class="cap">分状态的横截面 rank IC（未来 20 日）。牛市里动量几乎精确为零；
熊市里显著为负——该买跌得最惨的，不是最强的。</div></div>
</div>

<h2>三、致命的一环：状态判不出来<em>这是整个框架的生死点</em></h2>

<p class="sub">用 Kaufman 效率比（净位移 / 总路程，滚动 67 分位）+ 区间收益方向判三态，
与「未来 60 日 ±10%」的上帝视角对照。月末观测 122 个。</p>

<table>
<tr><th>行=事前判定</th><th>事后熊</th><th>事后震荡</th><th>事后牛</th><th>该状态实际含义</th></tr>
<tr><td>事前判「熊」</td><td>3</td><td>9</td><td>6</td><td class="mut">判熊之后，后续 56% 是震荡或上涨</td></tr>
<tr class="hl"><td>事前判「震荡」</td><td>9</td><td>65</td><td>14</td><td class="mut">绝大多数样本都掉进这里</td></tr>
<tr><td>事前判「牛」</td><td>1</td><td>21</td><td>3</td><td class="mut">判牛之后，后续 88% 不是牛</td></tr>
</table>

<div class="kpi">
<div><div class="k">raw accuracy</div><div class="v">54.2<small>%</small></div></div>
<div><div class="k">balanced accuracy</div><div class="v">34.8<small>%</small></div></div>
<div><div class="k">Cohen's κ</div><div class="v">+0.017</div></div>
<div><div class="k">牛市召回</div><div class="v">3/25</div></div>
</div>

<div class="note warn">
<b>raw accuracy 54.2% 是假象。</b>因为事后 74% 的时间都是震荡，无脑全猜震荡就能有这个数。
去掉类别不平衡后（balanced accuracy 34.8%）、再扣掉偶然一致（κ = +0.017），
这个判定器和抛硬币没有区别。<br><br>
更糟的是<b>错的方式</b>：均线类信号永远在趋势确立后才转多，所以「判牛」的时候往往是行情后半段。
这种系统性滞后错，比随机错更伤 —— 随机错有一半概率蒙对方向，滞后错是稳定地高位接盘。
</div>

<h2>四、完整框架跑一遍<em>两种口径，都是负的</em></h2>

<h3>A. 纯 A 股池（回撤大，不是你的实际场景，但最能暴露问题）</h3>
<table>
<tr><th>配置</th><th>年化</th><th>最大回撤</th><th>夏普</th><th>Calmar</th></tr>
<tr><td>等权不择时（EW）</td><td>5.57%</td><td class="dn">−42.57%</td><td>0.347</td><td>0.131</td></tr>
<tr><td>SMA200 二态闸门 + 等权</td><td>5.64%</td><td class="dn">−18.72%</td><td>0.412</td><td>0.301</td></tr>
<tr><td>状态择时（熊空仓，其余等权）</td><td>4.31%</td><td class="dn">−38.88%</td><td>0.299</td><td>0.111</td></tr>
<tr class="hl"><td>状态 + 牛市高 β 5 只</td><td class="dn">1.28%</td><td class="dn">−44.33%</td><td class="dn">0.149</td><td>0.029</td></tr>
<tr><td>状态 + 牛市动量 5 只</td><td>3.53%</td><td class="dn">−47.73%</td><td>0.248</td><td>0.074</td></tr>
<tr><td>牛高β / 熊低β</td><td>2.65%</td><td class="dn">−45.05%</td><td>0.211</td><td>0.059</td></tr>
</table>
<div class="sub">状态择时贡献 Δ夏普 = <span class="dn">−0.048</span>；高 β 选标 = <span class="dn">−0.150</span>；动量选标 = <span class="dn">−0.051</span>。
三种加法全是负的，加得越多亏得越多。</div>

<h3>B. 六簇框架内（你的实际场景，A 股只占 1/6，总仓位完全相同）</h3>
<table>
<tr><th>A 股簇内部怎么配</th><th>年化</th><th>最大回撤</th><th>夏普</th><th>Calmar</th></tr>
<tr class="hl"><td>510300 单只（P3 基准）</td><td>7.18%</td><td class="up">−8.78%</td><td>1.069</td><td>0.818</td></tr>
<tr><td>行业 ETF 等权（不判状态）</td><td>7.18%</td><td>−9.79%</td><td>1.037</td><td>0.733</td></tr>
<tr><td>行业等权 + 牛市切高 β</td><td>7.07%</td><td class="dn">−12.83%</td><td class="dn">0.983</td><td>0.551</td></tr>
<tr><td>一直满仓高 β（不判状态）</td><td class="up">7.87%</td><td>−9.92%</td><td>1.044</td><td>0.793</td></tr>
</table>
<div class="sub">B − A = <span class="dn">−0.032</span>；C − B（加状态判定）= <span class="dn">−0.054</span>；D − B（加 β 因子）= <span class="up">+0.007</span>。
<b>「加状态判定」这一列是负的，而「一直满仓高 β」反而年化最高</b> —— 这两个放在一起看，指向同一件事：
β 该用，但别用状态去择它。</div>

<h2>五、但你的逻辑本身是对的<em>上帝视角证明了这一点</em></h2>

<p>上面全是负结果，很容易得出「β 没用」的错误结论。所以做一个作弊的对照：用<b>未来 60 日真实收益</b>回填状态，
看这套框架的天花板。</p>

<table>
<tr><th>配置</th><th>性质</th><th>年化</th><th>最大回撤</th><th>夏普</th></tr>
<tr><td>EW 等权</td><td>什么都不做</td><td>5.57%</td><td>−42.57%</td><td>0.347</td></tr>
<tr><td>ORACLE 只调仓位</td><td>作弊：知道未来涨不涨</td><td>10.50%</td><td>−28.03%</td><td>0.595</td></tr>
<tr class="hl"><td>ORACLE + 牛市换高 β</td><td>作弊：知道且换标的</td><td class="up">16.55%</td><td>−31.34%</td><td class="up">0.782</td></tr>
<tr><td>现实：状态 + 牛市高 β</td><td>可交易</td><td class="dn">0.99%</td><td>−44.33%</td><td class="dn">0.137</td></tr>
</table>

<div class="note">
<b>ORACLE 只调仓位 = 0.595（+0.248）；再换高 β = 0.782（+0.187）。</b><br><br>
这两行是整个研究里唯一支持你想法的地方：<b>如果状态判得准，「牛市换高 β」确实能再加 0.19 夏普。</b>
问题不在逻辑，在于这个「如果」要求的精度是「提前 60 天知道未来会不会涨 10%」。
现实判定器在这个任务上的 κ 是 0.017 —— 差得不是一点，是差了一整个数量级。
</div>

<h2>六、唯一活着的那条路<em>把逻辑倒过来用</em></h2>

<p>既然「预判」做不到，那就<b>不预判</b>：上涨时不动，下跌时换防御。四个变体，全组合照旧六簇，
<b>总仓位完全相同</b>，差异只来自 A 股簇内部。</p>

<div class="chart"><div id="c_nav" style="height:280px"></div>
<div class="cap">净值（月末，起点 1.0）。灰色竖线 = IS/OOS 切点 2021-01。</div></div>

<table>
<tr><th>方案</th><th colspan="3" style="text-align:center">全样本 2016-2026</th><th colspan="3" style="text-align:center">OOS 2021-2026</th></tr>
<tr><th></th><th>年化</th><th>回撤</th><th>Calmar</th><th>年化</th><th>回撤</th><th>Calmar</th></tr>
<tr><td>V1 线上510300 / 线下空仓（基准）</td><td>7.18%</td><td>−8.78%</td><td>0.818</td><td>6.63%</td><td>−8.76%</td><td>0.756</td></tr>
<tr><td>V2 线上高β / 线下空仓</td><td>8.48%</td><td>−9.92%</td><td>0.855</td><td>8.92%</td><td class="up">−7.71%</td><td>1.157</td></tr>
<tr class="hl"><td>V3 线上高β / 线下低β</td><td class="up">9.26%</td><td>−9.92%</td><td class="up">0.933</td><td class="up">9.71%</td><td class="up">−7.71%</td><td class="up">1.260</td></tr>
<tr><td>V4 线上510300 / 线下低β</td><td>7.95%</td><td class="up">−8.78%</td><td>0.906</td><td>7.40%</td><td>−8.76%</td><td>0.845</td></tr>
</table>

<p class="sub">V3 在 OOS 里：年化 +3.1pp、回撤反而浅 1pp、Calmar 从 0.756 提到 1.260。
而且这个改进<b>不是靠降仓位换来的</b> —— 四个变体的总仓位由同一套闸门控制，完全一致。</p>

<h3>代价在哪<em>必须一起看</em></h3>

<div class="chart"><div id="c_ex" style="height:210px"></div>
<div class="cap">V3 相对 V1 的月度超额分布（130 个月）。中位 <b>0.00%</b>，均值 +0.17%，
正超额月份只占 <b>37%</b>，前 5 个月贡献了 70% 的累计超额。<br>
0 附近的灰柱（56 个月）是两者完全相同的月份 —— A 股线下时 V1 空仓、V3 持低 β，其余五簇一致，差异很小。</div></div>

<div class="note warn">
<b>这是典型的右偏收益，不是稳定 alpha。</b>63% 的月份你在跑输基准，赢的时候集中在少数暴涨月：
2024-09（+3.18pp）、2026-06（+3.86pp）、2026-04（+2.86pp）。<br><br>
换句话说，这条路能赚钱的机制<b>不是「判对了牛市」</b>，而是「一直拿着高 β，等暴涨月来砸你」。
你必须在 63% 的时间里忍住不换，才吃得到那 37%。这和你原本设想的「先判状态再切」是完全不同的心理负担：
前者是纪律，后者是预测。
</div>

<h2>七、所以该怎么做</h2>

<table>
<tr><th style="width:32%">结论</th><th>依据</th></tr>
<tr><td>别再试三态判定</td><td>κ=0.017。而且判错比不判更糟 —— C 变体（加状态）是所有变体里最差的，回撤从 −8.78% 恶化到 −12.83%</td></tr>
<tr><td>β 要用，但不能靠预判</td><td>ORACLE 证明判准了能加 0.19 夏普；现实里改用「常驻高 β + 闸门」，OOS 加 3.1pp 年化</td></tr>
<tr><td>熊市不要空仓，换低 β</td><td>V3 vs V2：线下从空仓改成低 β（银行/红利低波），年化再 +0.8pp，回撤不变</td></tr>
<tr><td>动量在 A 股是反向的</td><td>熊市 IC = −0.175（t=−2.38）。要买就买跌得最惨的，别追最强的</td></tr>
<tr><td>接受 63% 时间跑输</td><td>V3 的超额全靠右尾。如果这个心理负担接受不了，V1 仍是最稳的</td></tr>
</table>

<div class="note">
<b>诚实边界。</b>①V3 是看完 P4-7 结果之后才想到的变体，属于事后挖掘，所以只认 OOS（2021-2026）那一列；
②OOS 含 2024-09 这种十年一遇的暴涨，去掉它优势会明显缩水；
③高 β 篮子集中在科创芯片/半导体/软件，2020 与 2024 两次都是它们领涨，样本里只有两次半这样的行情，无法排除「恰好赶上」；
④全部结论基于 A 股 ETF 池，港股/美股的中概、纳指行业 ETF 没有单独验证。
</div>

<div class="meta" style="margin-top:26px;padding-top:14px;border-top:1px solid #e3e7ec">
脚本：<code>factor_lab/p4_beta.py</code>、<code>p4_regime.py</code>、<code>p4_state_ic.py</code>、
<code>p4_state_bt.py</code>、<code>p4_oracle.py</code>、<code>p4_accuracy.py</code>、
<code>p4_cluster_rot.py</code>、<code>p4_defensive.py</code><br>
数据：<code>out_tl/p4_*.csv</code> · 成本 单边 5bp · 月频调仓 · 后复权 · T+1 开盘执行
</div>

</div>
<script>__ECH__</script>
<script>
var UP='#c0392b',DN='#2e7d5b',INK='#2c3038',MUT='#8b939e',LINE='#e8ebef';
var AX={axisLine:{lineStyle:{color:LINE}},axisTick:{show:false},
  axisLabel:{color:MUT,fontSize:10},splitLine:{lineStyle:{color:'#f2f4f7'}}};
function mk(id,opt){var c=echarts.init(document.getElementById(id));c.setOption(opt);
  window.addEventListener('resize',function(){c.resize()});return c;}

var B=__BETA__;
mk('c_beta',{grid:{l:40,r:14,t:14,b:26},tooltip:{trigger:'axis'},
 xAxis:{type:'category',data:B.bins.map(function(x){return x.toFixed(1)}),axisLine:AX.axisLine,
   axisTick:AX.axisTick,axisLabel:{color:MUT,fontSize:9,interval:3}},
 yAxis:{type:'value',axisLine:{show:false},axisTick:{show:false},axisLabel:AX.axisLabel,splitLine:AX.splitLine},
 series:[{type:'bar',data:B.cnt,itemStyle:{color:'#c98b84'},barWidth:'86%',
  markLine:{silent:true,symbol:'none',data:[{xAxis:15,lineStyle:{color:'#b4453c',type:'dashed',width:1},
   label:{formatter:'β=1.0',color:'#b4453c',fontSize:10,position:'end',rotate:0,distance:5}}]}}]});

var G=__BG__;
mk('c_bgroup',{grid:{l:42,r:16,t:22,b:26},tooltip:{trigger:'axis'},
 legend:{data:['原始年化','β 中性化后'],right:8,top:0,itemWidth:10,itemHeight:8,
   textStyle:{color:MUT,fontSize:10}},
 xAxis:{type:'category',data:G.g.map(function(x){return 'Q'+x}),axisLine:AX.axisLine,
   axisTick:AX.axisTick,axisLabel:AX.axisLabel},
 yAxis:{type:'value',axisLine:{show:false},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10,formatter:function(v){return (v*100).toFixed(0)+'%'}},splitLine:AX.splitLine},
 series:[
  {name:'原始年化',type:'bar',data:G.ann,itemStyle:{color:'#c98b84'},barWidth:'46%'},
  {name:'β 中性化后',type:'line',data:G.ex,symbol:'circle',symbolSize:5,
   lineStyle:{color:'#3d6b8f',width:1.6},itemStyle:{color:'#3d6b8f'}}]});

var IC={cat:['mom60 动量','mom20 短动量','beta120 高β'],
 bull:[0.0026,0.0611,-0.0184],flat:[0.0376,0.0063,-0.0240],bear:[-0.1748,-0.1687,0.0827]};
mk('c_ic',{grid:{l:44,r:16,t:24,b:26},tooltip:{trigger:'axis'},
 legend:{data:['牛市','震荡','熊市'],right:6,top:0,itemWidth:10,itemHeight:8,
   textStyle:{color:MUT,fontSize:10}},
 xAxis:{type:'category',data:IC.cat,axisLine:AX.axisLine,axisTick:AX.axisTick,
   axisLabel:{color:MUT,fontSize:10}},
 yAxis:{type:'value',axisLine:{show:false},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10,formatter:function(v){return v.toFixed(2)}},splitLine:AX.splitLine},
 series:[
  {name:'牛市',type:'bar',data:IC.bull,itemStyle:{color:'#c0392b'},barWidth:'22%',
   label:{show:true,position:'top',fontSize:9,color:'#c0392b',formatter:function(p){return p.value.toFixed(3)}}},
  {name:'震荡',type:'bar',data:IC.flat,itemStyle:{color:'#c9ccd1'},barWidth:'22%'},
  {name:'熊市',type:'bar',data:IC.bear,itemStyle:{color:'#2e7d5b'},barWidth:'22%',
   label:{show:true,position:'bottom',fontSize:9,color:'#2e7d5b',formatter:function(p){return p.value.toFixed(3)}}}]});

var N=__NAV__;
var series=[{name:'V1 基准',type:'line',data:N.v1,symbol:'none',
  lineStyle:{width:1.8,color:'#9aa3ad'},itemStyle:{color:'#9aa3ad'}},
 {name:'V2 线上高β/线下空仓',type:'line',data:N.v2,symbol:'none',
  lineStyle:{width:1.2,color:'#7fa8c4'},itemStyle:{color:'#7fa8c4'}},
 {name:'V3 线上高β/线下低β',type:'line',data:N.v3,symbol:'none',
  lineStyle:{width:2.1,color:'#b4453c'},itemStyle:{color:'#b4453c'},
  areaStyle:{color:'rgba(180,69,60,0.06)'}},
 {name:'V4 线上510300/线下低β',type:'line',data:N.v4,symbol:'none',
  lineStyle:{width:1.3,color:'#8e7cc3'},itemStyle:{color:'#8e7cc3'}}];
mk('c_nav',{grid:{l:44,r:14,t:26,b:30},tooltip:{trigger:'axis'},
 legend:{data:['V1 基准','V2 线上高β/线下空仓','V3 线上高β/线下低β','V4 线上510300/线下低β'],
   top:0,left:0,itemWidth:12,itemHeight:8,textStyle:{color:MUT,fontSize:10}},
 xAxis:{type:'category',data:N.d,axisLine:AX.axisLine,axisTick:AX.axisTick,
   axisLabel:{color:MUT,fontSize:10,interval:23}},
 yAxis:{type:'value',scale:true,axisLine:{show:false},axisTick:{show:false},
   axisLabel:AX.axisLabel,splitLine:AX.splitLine},
 series:series.concat([{type:'line',data:[],markLine:{silent:true,symbol:'none',
   data:[{xAxis:'2021-01',lineStyle:{color:'#b0b8c1',type:'dotted',width:1.2},
    label:{formatter:'OOS 起',color:MUT,fontSize:9,position:'end',rotate:0,distance:4}}]}}])});

var E=__EX__;
mk('c_ex',{grid:{l:44,r:14,t:16,b:26},tooltip:{trigger:'axis'},
 xAxis:{type:'category',data:E.bins.map(function(x){return x.toFixed(1)}),axisLine:AX.axisLine,
   axisTick:AX.axisTick,axisLabel:{color:MUT,fontSize:9,interval:2,
   formatter:function(v){return v+'%'}}},
 yAxis:{type:'value',axisLine:{show:false},axisTick:{show:false},
   axisLabel:AX.axisLabel,splitLine:AX.splitLine},
 series:[{type:'bar',barWidth:'88%',
  data:E.cnt.map(function(v,i){return {value:v,itemStyle:{color:E.bins[i]<0?DN:(E.bins[i]>0?UP:'#cfd4da')}}}),
  markLine:{silent:true,symbol:'none',data:[{xAxis:'0.0',
   lineStyle:{color:'#b0b8c1',type:'dashed',width:1},
   label:{formatter:'0',color:MUT,fontSize:9,position:'end',rotate:0}}]}}]});
</script>
</body></html>'''

HTML = (HTML.replace('__ECH__', ech).replace('__BETA__', json.dumps(BETA))
        .replace('__BG__', json.dumps(BG)).replace('__NAV__', json.dumps(NAV))
        .replace('__EX__', json.dumps(EX)))
Path('/workspace/beta_regime.html').write_text(HTML, encoding='utf-8')
print('written', len(HTML) / 1024, 'KB')
