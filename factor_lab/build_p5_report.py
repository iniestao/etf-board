#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成参数敏感性复核报告"""
from __future__ import annotations

import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / 'out_tl'
ECH = '/opt/sandbox-prefetched/blobs/skill/skill_2095529028653199360/8.4.0/smart-charts/assets/echarts.min.js'


def j(n):
    return json.loads((OUT / n).read_text())


K = j('p5_c_kappa.json')
DC = j('p5_c_dcal.json')
BYMA = j('p5_c_byma.json')
IC = j('p5_c_ic.json')

HTML = r'''<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>参数敏感性复核 · 上一轮哪些结论站不住</title>
<style>
*{box-sizing:border-box}
body{margin:0;padding:24px 20px 44px;background:#f6f4f0;color:#2c3038;
  font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
  font-size:13px;line-height:1.6;-webkit-font-smoothing:antialiased}
.wrap{max-width:1000px;margin:0 auto}
h1{font-size:20px;margin:0 0 5px;font-weight:650;letter-spacing:-.2px}
.meta{color:#8b939e;font-size:11.5px;margin-bottom:18px}
.lede{background:#fff;border:1px solid #e3e7ec;border-left:3px solid #b4453c;
  border-radius:8px;padding:15px 18px;margin-bottom:20px;font-size:13.5px;line-height:1.8}
.lede b{color:#b4453c}
h2{font-size:14px;margin:26px 0 4px;font-weight:640}
h2 em{font-style:normal;color:#a8afb8;font-weight:400;font-size:11.5px;margin-left:7px}
h3{font-size:12.5px;margin:18px 0 6px;font-weight:600;color:#414852}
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
.up{color:#c0392b}.dn{color:#2e7d5b}.mut{color:#9aa3ad}
.tag{display:inline-block;padding:1px 7px;border-radius:4px;font-size:10.5px;
  font-weight:600;letter-spacing:.2px;white-space:nowrap}
.t-ret{background:#fbeceb;color:#b4453c}
.t-fix{background:#fdf3e4;color:#a8613a}
.t-keep{background:#eef2f5;color:#5c6470}
.chart{background:#fff;border:1px solid #e3e7ec;border-radius:10px;
  padding:12px 8px 4px;margin:10px 0}
.chart .cap{font-size:11px;color:#8b939e;padding:0 8px 8px;line-height:1.65}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.note{padding:13px 16px;background:#fff;border:1px solid #e3e7ec;border-radius:9px;
  font-size:11.8px;color:#5c6470;line-height:1.8;margin:12px 0}
.note b{color:#2c3038}
.warn{background:#fffaf6;border-color:#f0dfd0}
.warn b{color:#a8613a}
.kpi{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:12px 0}
.kpi>div{background:#fff;border:1px solid #e3e7ec;border-radius:9px;padding:11px 12px}
.kpi .k{font-size:10.5px;color:#9aa3ad;margin-bottom:2px}
.kpi .v{font-size:19px;font-weight:640;letter-spacing:-.4px;font-variant-numeric:tabular-nums}
.kpi .v small{font-size:10.5px;font-weight:400;color:#9aa3ad;margin-left:2px}
ul{margin:6px 0;padding-left:19px}li{margin:4px 0}
@media(max-width:780px){
 .grid2{grid-template-columns:1fr}.kpi{grid-template-columns:repeat(2,1fr)}
 body{padding:16px 13px 34px}h1{font-size:17px}
 table{font-size:11px}th,td{padding:6px 7px}
 table td:first-child,table th:first-child{width:auto}
}
</style></head><body><div class="wrap">

<h1>参数敏感性复核</h1>
<div class="meta">对上一轮 P4 结论的重检 · 78 个状态判定器 × 15 种事后标签 · 6 参数随机网格 60 组 · 75 组 IC 参数 · 2016-01 → 2026-11</div>

<div class="lede">
你的批评成立。上一轮我给每个参数只跑了一次就下结论，其中<b>一个结论被推翻</b>（V3 是「唯一活着的路」），
<b>一个结论被修正</b>（「状态完全判不出来」说得太死，实际是微弱但非零），<b>两个结论经受住了扫描</b>（牛市动量无效、熊市动量反转）。<br>
更关键的是我发现<b>单参数扫描会骗人</b>：一次只动一个变量时，V3 在 89% 的配置里跑赢；六个参数同时随机，只剩 52%，中位增益 +0.026 —— 比基准自身的参数噪声（sd 0.048）还小。
</div>

<h2>一、总账：哪些结论改了<em>先把话说清楚</em></h2>

<table>
<tr><th style="width:34%">上一轮的结论</th><th style="width:12%">复核结果</th><th>依据</th></tr>
<tr class="hl"><td>V3（线上高β/线下低β）是唯一可行的改进</td><td><span class="tag t-ret">撤回</span></td>
<td>单参数扫描 89% 跑赢，六参数随机网格只有 <b>52%</b>，中位增益 +0.026 ＜ 基准噪声 0.048</td></tr>
<tr><td>状态完全判不出来（κ=0.017，等于瞎猜）</td><td><span class="tag t-fix">修正</span></td>
<td>1170 组里 κ 中位 0.037，最高 <b>0.163</b>；条件收益差中位 +2.08%，<b>92%</b> 的配置方向为正 —— 是微弱信号，不是零</td></tr>
<tr><td>牛市里横截面动量无效</td><td><span class="tag t-keep">维持</span></td>
<td>75 组参数里，t&gt;1.96 的占 <b>0%</b>，t&lt;−1.96 也占 0%。IC 中位 +0.013，全区间 −0.082~+0.067</td></tr>
<tr><td>熊市里动量显著为负（该买跌得最惨的）</td><td><span class="tag t-fix">部分维持</span></td>
<td>方向稳健（95% 的参数组合 IC 为负，中位 −0.089），但只有 <b>29%</b> 达到统计显著</td></tr>
</table>

<h2>二、状态判定：78 个判定器 × 15 种标签<em>结论从「完全判不出」改成「微弱」</em></h2>

<p class="sub">判定器：ER 族 60 个（窗口 20/40/60/120 × 分位 50/60/67/75/80 × 方向窗 20/60/120）、均线族 6 个、趋势 t 值族 9 个、组合族 3 个。
事后标签：{20,60,120} 日 × ±{5,8,10,15}% 共 12 个，加 3 个分位三分法。周频 695 个观测。</p>

<div class="chart"><div id="c_kappa" style="height:220px"></div>
<div class="cap">1,170 个 κ 的分布。中位 <b>0.037</b>，90 分位 0.08，最高 0.163。
κ&gt;0.10 的只占 1.6%，κ&gt;0.20 的一个都没有。</div></div>

<div class="kpi">
<div><div class="k">κ 中位</div><div class="v">0.037</div></div>
<div><div class="k">κ 最高</div><div class="v">0.163</div></div>
<div><div class="k">条件收益差中位</div><div class="v">+2.08<small>%</small></div></div>
<div><div class="k">方向为正的配置</div><div class="v">92.1<small>%</small></div></div>
</div>

<div class="note warn">
<b>这里我上一轮说错了。</b>我用一组参数（ER60 / 67 分位 / 周频 122 个月末观测）算出 κ=0.017，
就说「等于瞎猜」。全参数扫描后：κ 中位 0.037，最高 0.163；更关键的是<b>条件收益差</b>——
「判牛时的未来收益」减「判熊时的未来收益」，中位 <b>+2.08%</b>，92% 的配置为正。<br><br>
所以正确的说法是：<b>状态判定有微弱但真实的方向性，只是强度远不足以支撑「切换标的」这种高杠杆操作。</b>
另外 78 个判定器两两之间 κ 中位高达 0.77 —— 它们本质上是同一个信号（都在测趋势）的变体，
换窗口换分位不会改变性质，这也解释了为什么调参救不了它。
</div>

<h2>三、V3：单参数扫描骗了我<em>这是最该被批评的地方</em></h2>

<p>V3 即「A 股线上买高 β、线下买低 β」。它的六个参数（N、闸门均线、β 窗口、流动性、成本、调仓频率）
我上一轮<b>一个都没测</b>，直接用 N=5 / MA200 / β120 / 3000 万 / 5bp / 月频下了结论。</p>

<div class="chart"><div id="c_dcal" style="height:250px"></div>
<div class="cap">ΔCalmar（V3 − 同参数下的 V1 基准）。灰=单参数扫描（每次只动一个，其余固定）；
红=六参数随机网格 60 组。单参数中位 <b>+0.107</b>、89% 为正；网格中位 <b>+0.026</b>、<b>52%</b> 为正。</div></div>

<div class="kpi">
<div><div class="k">单参数 ΔCalmar</div><div class="v">+0.107</div></div>
<div><div class="k">网格 ΔCalmar</div><div class="v">+0.026</div></div>
<div><div class="k">V1 自身参数噪声(sd)</div><div class="v">0.048</div></div>
<div><div class="k">信号/噪声</div><div class="v">0.54</div></div>
</div>

<div class="note warn">
<b>为什么差这么多？</b>单参数扫描时，其余五个参数都钉在「基准」上，而基准恰好是有利值。
一次只动一个变量，等于让其他变量替它兜底 —— 这是参数敏感性检验里最常见的陷阱，我踩了。<br><br>
<b>信号比噪声还小：</b>V3 在网格里的平均增益是 +0.026，而 V1 基准<b>自己</b>换个均线参数就会波动 ±0.048。
也就是说，V3 带来的改善，还没有「均线选 120 还是 200」这个随意决定造成的差异大。
</div>

<h2>四、但扫描挖出了一个真机制<em>不是纯噪声</em></h2>

<p>把网格按闸门均线拆开，出现了一条干净的分界线：</p>

<table>
<tr><th>闸门均线</th><th>组合数</th><th>ΔCalmar 中位</th><th>跑赢比例</th><th>判读</th></tr>
<tr><td>MA100</td><td>12</td><td class="dn">−0.180</td><td class="dn">0%</td><td class="mut">短均线，全部跑输</td></tr>
<tr><td>MA120</td><td>17</td><td class="dn">−0.087</td><td class="dn">0%</td><td class="mut">同上，全部跑输</td></tr>
<tr class="hl"><td>MA150</td><td>10</td><td class="up">+0.127</td><td class="up">100%</td><td class="mut">全部跑赢</td></tr>
<tr class="hl"><td>MA200</td><td>11</td><td class="up">+0.129</td><td class="up">100%</td><td class="mut">全部跑赢</td></tr>
<tr><td>MA250</td><td>10</td><td class="up">+0.066</td><td class="up">100%</td><td class="mut">全部跑赢，幅度减半</td></tr>
</table>

<div class="chart"><div id="c_byma" style="height:250px"></div>
<div class="cap">每一列是一个闸门均线，点是 60 组网格里的单个配置。分界线极其干净：120 日以下全在零线下方，150 日以上全在上方。</div></div>

<div class="note">
<b>机制解释：</b>短均线进出频繁，每一次切换都要付出成本，而高 β 标的在频繁进出中被波动持续磨损；
长均线一年只动几次，高 β 的凸性收益（暴涨月的爆发）才盖得住成本。
所以这不是随机噪声，而是「切换频率 × 高 β 凸性」的取舍。<br><br>
<b>但我不能因此就说「用 MA200 就安全」。</b>因为：①这条分界线是我看完结果才注意到的；
②P3 用 MA200 是因为 Faber 2007 的文献先验，不是数据挖出来的 —— 这一点让 MA200 的结论比 MA150 更可信，
但也仅此而已；③样本里只有 11 年、两次半牛市，不足以为一条新规则背书。
</div>

<h2>五、IC 结论：两个里一个稳、一个半稳<em>75 组参数矩阵</em></h2>

<div class="grid2">
<div class="chart"><div id="c_icb" style="height:250px"></div>
<div class="cap">牛市：动量窗口 × 未来窗口的 IC。全区间 −0.082 ~ +0.067，75 组里<b>没有一组</b>达到 |t|&gt;1.96。</div></div>
<div class="chart"><div id="c_ics" style="height:250px"></div>
<div class="cap">熊市：同一个矩阵。整片为负，越往右下（动量越长、未来越远）负得越少。</div></div>
</div>

<table>
<tr><th>状态</th><th>参数组合</th><th>IC 中位</th><th>IC 区间</th><th>t 中位</th><th>显著正</th><th>显著负</th></tr>
<tr><td>牛</td><td>75</td><td>+0.013</td><td>−0.082 ~ +0.067</td><td>+0.32</td><td class="mut">0%</td><td class="mut">0%</td></tr>
<tr><td>震荡</td><td>50</td><td>+0.027</td><td>−0.029 ~ +0.096</td><td>+0.87</td><td>4%</td><td class="mut">0%</td></tr>
<tr class="hl"><td>熊</td><td>75</td><td class="dn">−0.089</td><td>−0.237 ~ +0.050</td><td class="dn">−1.63</td><td class="mut">0%</td><td class="dn">29%</td></tr>
</table>

<div class="note">
<b>牛市动量无效 —— 这个结论站得住。</b>75 组参数里，显著正 0%、显著负 0%，IC 中位 +0.013。
不存在「换个窗口就有效」的可能。<br><br>
<b>熊市动量反转 —— 方向站得住，强度要打折扣。</b>95% 的参数组合 IC 为负（IC 的 95 分位才 +0.016），
但只有 29% 达到统计显著。我上一轮说「显著为负（t=−2.38）」，
那是在 75 组里挑了最好看的一组 —— 这正是「武断」的定义。正确的说法是<b>「方向稳健，显著性依赖参数」</b>。
</div>

<h2>六、方法论上的账</h2>

<table>
<tr><th style="width:30%">毛病</th><th>这次怎么改的</th></tr>
<tr><td>一根参数跑一次就下结论</td><td>每个结论至少扫 60~1170 组，报分布而不是报单点</td></tr>
<tr><td>一次只动一个变量</td><td>加六参数随机网格 —— 这是唯一能暴露「参数互相兜底」的方法</td></tr>
<tr><td>只报最优的一组数字</td><td>改成报中位、区间、跑赢比例</td></tr>
<tr><td>把「不显著」写成「无效」</td><td>区分方向（符号一致性）和强度（t 值），两者分开说</td></tr>
<tr><td>「唯一可行」这种措辞</td><td>先看它能不能扛住参数随机化，扛不住就不该这么说</td></tr>
</table>

<div class="note warn">
<b>还没解决的问题（不装作已经干净了）：</b><br>
①<code>p5_v3_sens.py</code> 里周频调仓只测了一组参数，没进网格；
②流动性门槛只测了四档，没有更细的分档；
③状态判定器只覆盖趋势类（ER/均线/t 值），没测 HMM、波动率状态、成交量状态 —— 严格说「78 个判定器」是「趋势类判定器的 78 个变体」；
④所有结论仍基于 A 股 ETF 池、11 年样本、两次半熊市，样本量本身就不支持强结论；
⑤V3 在 MA200 下的 OOS 优势（Calmar 0.756→1.260）没有被推翻，但也没被独立样本验证 —— 它现在只能算「一个待观察的假设」。
</div>

<div class="meta" style="margin-top:26px;padding-top:14px;border-top:1px solid #e3e7ec">
脚本：<code>factor_lab/p5_regime_sens.py</code>、<code>p5_v3_sens.py</code>、<code>p5_ic_sens.py</code>、
<code>build_p5_report.py</code>　数据：<code>out_tl/p5_*.csv</code>　成本 3~30bp 分档 · 月频/周频 · 后复权 · T+1 开盘执行
</div>

</div>
<script>__ECH__</script>
<script>
var UP='#c0392b',DN='#2e7d5b',MUT='#8b939e',LINE='#e8ebef';
var AX={axisLine:{lineStyle:{color:LINE}},axisTick:{show:false},
  axisLabel:{color:MUT,fontSize:10},splitLine:{lineStyle:{color:'#f2f4f7'}}};
function mk(id,opt){var c=echarts.init(document.getElementById(id));c.setOption(opt);
  window.addEventListener('resize',function(){c.resize()});return c;}

var K=__K__;
mk('c_kappa',{grid:{l:42,r:16,t:16,b:28},tooltip:{trigger:'axis'},
 xAxis:{type:'category',data:K.bins.map(function(x){return x.toFixed(2)}),axisLine:AX.axisLine,
   axisTick:AX.axisTick,axisLabel:{color:MUT,fontSize:9,interval:2}},
 yAxis:{type:'value',axisLine:{show:false},axisTick:{show:false},axisLabel:AX.axisLabel,splitLine:AX.splitLine},
 series:[{type:'bar',data:K.cnt,barWidth:'88%',
  itemStyle:{color:function(p){return K.bins[p.dataIndex]>=0.10?'#b4453c':'#c98b84'}},
  markLine:{silent:true,symbol:'none',data:[{xAxis:'0.10',lineStyle:{color:'#b4453c',type:'dashed',width:1},
   label:{formatter:'κ=0.10（仅 1.6% 越过）',color:'#b4453c',fontSize:9,position:'end',rotate:0}}]}}]});

var D=__D__;
mk('c_dcal',{grid:{l:52,r:22,t:26,b:30},tooltip:{trigger:'item',
  formatter:function(p){
    if(p.seriesType!=='boxplot') return '';
    var v=p.value; return p.name+'<br>最大 '+v[5].toFixed(3)+'<br>Q3 '+v[4].toFixed(3)+
      '<br><b>中位 '+v[3].toFixed(3)+'</b><br>Q1 '+v[2].toFixed(3)+'<br>最小 '+v[1].toFixed(3);}},
 xAxis:{type:'category',data:['单参数扫描 (n=19)\n89% 为正','随机网格 (n=60)\n52% 为正'],
   axisLine:AX.axisLine,axisTick:AX.axisTick,
   axisLabel:{color:'#5c6470',fontSize:11,lineHeight:16}},
 yAxis:{type:'value',name:'ΔCalmar',nameTextStyle:{color:MUT,fontSize:10},
   axisLine:{show:false},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10,formatter:function(v){return v.toFixed(2)}},splitLine:AX.splitLine},
 series:[{type:'boxplot',boxWidth:['28%','34%'],
   data:[
     {value:[D.single[0],D.single[1],D.single[2],D.single[3],D.single[4]],
      itemStyle:{color:'#e8dedb',borderColor:'#b8a49f'}},
     {value:[D.grid[0],D.grid[1],D.grid[2],D.grid[3],D.grid[4]],
      itemStyle:{color:'#f6e2df',borderColor:'#b4453c'}}],
   markLine:{silent:true,symbol:'none',data:[
     {yAxis:0,lineStyle:{color:'#9aa3ad',width:1.2},
      label:{formatter:'0 = 与基准打平',color:MUT,fontSize:9,position:'insideEndTop'}}]}}]});

var B=__B__;
var cats=Object.keys(B).sort(function(a,b){return +a-+b});
var sc=[];cats.forEach(function(k,i){B[k].forEach(function(p){sc.push([i,p[1],p[2]])})});
mk('c_byma',{grid:{l:52,r:18,t:22,b:26},tooltip:{formatter:function(p){
   return '均线 '+cats[p.value[0]]+'<br>N='+p.value[2]+'<br>ΔCalmar '+p.value[1].toFixed(3)}},
 xAxis:{type:'category',data:cats.map(function(c){return 'MA'+c}),axisLine:AX.axisLine,
   axisTick:AX.axisTick,axisLabel:{color:MUT,fontSize:10}},
 yAxis:{type:'value',axisLine:{show:false},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10,formatter:function(v){return v.toFixed(2)}},splitLine:AX.splitLine},
 series:[{type:'scatter',data:sc,symbolSize:9,
  itemStyle:{color:function(p){return p.value[1]>0?UP:DN},opacity:.75},
  markLine:{silent:true,symbol:'none',data:[{yAxis:0,lineStyle:{color:'#9aa3ad',width:1},label:{show:false}}]}}]});

function heat(id,obj){
  var v=[],mx=0;
  obj.y.forEach(function(y,i){obj.x.forEach(function(x,j){
    var val=obj.v[i][j]; v.push([j,i,val]); mx=Math.max(mx,Math.abs(val));})});
  mk(id,{grid:{l:52,r:16,t:10,b:44},tooltip:{formatter:function(p){
     return '动量 '+obj.y[p.value[1]]+'日 / 未来 '+obj.x[p.value[0]]+'日<br>IC '+p.value[2].toFixed(3)}},
   xAxis:{type:'category',data:obj.x.map(function(x){return x+'日'}),axisLine:AX.axisLine,
     axisTick:AX.axisTick,axisLabel:{color:MUT,fontSize:9},splitLine:{show:false}},
   yAxis:{type:'category',data:obj.y.map(function(y){return y+'日'}),axisLine:AX.axisLine,
     axisTick:AX.axisTick,axisLabel:{color:MUT,fontSize:9},splitLine:{show:false}},
   visualMap:{min:-0.2,max:0.2,show:false,inRange:{color:['#2e7d5b','#eef2f5','#c0392b']}},
   series:[{type:'heatmap',data:v,label:{show:true,fontSize:8.5,color:'#2c3038',
     formatter:function(p){var v=p.value[2];return Math.abs(v)<0.005?'0.00':v.toFixed(2)}},
     itemStyle:{borderColor:'#fff',borderWidth:1.5}}]});
}
heat('c_icb',__ICB__);
heat('c_ics',__ICS__);
</script>
</body></html>'''

ech = Path(ECH).read_text()
HTML = (HTML.replace('__ECH__', ech)
        .replace('__K__', json.dumps(K)).replace('__D__', json.dumps(DC))
        .replace('__B__', json.dumps(BYMA))
        .replace('__ICB__', json.dumps(IC['bull'])).replace('__ICS__', json.dumps(IC['bear'])))
Path('/workspace/sensitivity.html').write_text(HTML, encoding='utf-8')
print('written', len(HTML) / 1024, 'KB')
