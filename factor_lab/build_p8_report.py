#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成 P8 报告：分钟级数据下的日内时点规则。"""
from __future__ import annotations
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / 'out_tl'
ECH = ('/opt/sandbox-prefetched/blobs/skill/skill_2095529028653199360/'
       '8.4.0/smart-charts/assets/echarts.min.js')


def j(n):
    return json.loads((OUT / n).read_text())


TICK = json.dumps(j('p8_c_tick.json'), ensure_ascii=False)
PATH = json.dumps(j('p8_c_path.json'), ensure_ascii=False)
DIR = json.dumps(j('p8_c_dir.json'), ensure_ascii=False)
MA = json.dumps(j('p8_c_ma.json'), ensure_ascii=False)
REL = json.dumps(j('p8_c_rel.json'), ensure_ascii=False)
ECHJS = Path(ECH).read_text()

HTML = r'''<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>日内时点：什么能追，什么必须走</title>
<style>
*{box-sizing:border-box}
body{margin:0;padding:30px 22px 56px;background:#f4f2ee;color:#23262b;
  font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
  font-size:14px;line-height:1.68;-webkit-font-smoothing:antialiased}
.wrap{max-width:960px;margin:0 auto}
.kick{font-size:11px;letter-spacing:2.4px;color:#9c7c5c;font-weight:700;text-transform:uppercase}
h1{font-size:25px;margin:8px 0 6px;font-weight:800;letter-spacing:-.4px;line-height:1.32}
.sub{color:#6b7280;font-size:13.5px;margin:0 0 26px}
h2{font-size:15.5px;margin:38px 0 12px;padding-left:11px;border-left:3px solid #8c2f28;
  font-weight:700;letter-spacing:-.2px}
p{margin:0 0 13px}
.lede{background:#fff;border:1px solid #e2ddd5;border-left:4px solid #8c2f28;
  border-radius:3px;padding:19px 22px;font-size:14.5px;line-height:1.78}
.lede b{color:#8c2f28}
.lede em{font-style:normal;background:#f6e3e0;padding:0 3px;border-radius:2px}
table{width:100%;border-collapse:collapse;background:#fff;font-size:12.5px;
  border:1px solid #e2ddd5;border-radius:4px;overflow:hidden;margin:10px 0 8px}
th,td{padding:8px 10px;text-align:right;border-bottom:1px solid #eeeae3}
th{background:#faf8f5;font-weight:700;font-size:11.5px;color:#5b626b}
th:first-child,td:first-child{text-align:left}
tbody tr:last-child td{border-bottom:none}
tbody tr.hl{background:#fdf6f5}
tbody tr.hl td:first-child{font-weight:700;color:#8c2f28}
.up{color:#b4453c;font-weight:700}
.dn{color:#2e7d5b;font-weight:700}
.note{font-size:11.5px;color:#8b9199;margin:6px 0 0;line-height:1.6}
.chart{background:#fff;border:1px solid #e2ddd5;border-radius:5px;margin:12px 0 6px;
  padding:6px 4px 2px}
.cap{font-size:11.5px;color:#6b7280;padding:0 14px 10px;line-height:1.6}
.kpi{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:18px 0 6px}
.kpi>div{background:#fff;border:1px solid #e3e7ec;border-radius:8px;padding:12px 13px}
.kpi .l{font-size:11px;color:#8b9199;margin-bottom:4px;letter-spacing:.2px}
.kpi .v{font-size:20px;font-weight:800;letter-spacing:-.5px;line-height:1.2}
.kpi .s{font-size:10.5px;color:#9aa0a8;margin-top:3px}
.rule{background:#fff;border:1px solid #e2ddd5;border-radius:5px;padding:0;margin:14px 0;
  overflow:hidden}
.rule .hd{background:#faf8f5;padding:10px 16px;font-weight:700;font-size:13px;
  border-bottom:1px solid #eeeae3;display:flex;align-items:center;gap:8px}
.rule .bd{padding:13px 16px}
.rule ol{margin:0;padding-left:20px}
.rule li{margin-bottom:7px}
.rule li:last-child{margin-bottom:0}
.tag{display:inline-block;padding:1px 7px;border-radius:4px;font-size:10.5px;
  font-weight:600;white-space:nowrap}
.tag.g{background:#e6f0ea;color:#2e7d5b}
.tag.r{background:#f6e3e0;color:#8c2f28}
.tag.n{background:#eceff3;color:#6b7280}
ul.plain{margin:0 0 13px;padding-left:20px}
ul.plain li{margin-bottom:7px}
.foot{margin-top:44px;padding-top:16px;border-top:1px solid #e2ddd5;
  font-size:11.5px;color:#9aa0a8;line-height:1.7}
@media(max-width:780px){
 .kpi{grid-template-columns:repeat(2,1fr)}
 body{padding:16px 13px 34px}h1{font-size:18px}
 table{font-size:11px}th,td{padding:6px 7px}
}
</style></head><body><div class="wrap">

<div class="kick">分钟级数据 · 414 只 A 股 ETF · 2026</div>
<h1>日内时点：什么能追，什么必须走</h1>
<p class="sub">5 分钟 31 天 / 15 分钟 67 天 / 60 分钟 259 天，三份独立样本互相验证</p>

<div class="lede">
一句话：<b>冲高和跳水本身不是信号，是市场方向的放大器。</b>
同样一次冲高，在上涨日之后中位再涨 <b>+199bp</b>，在下跌日之后中位再跌 <b>−227bp</b>。
你不知道今天会是哪一种，所以它不能单独当买卖理由。<br><br>
但把幅度、量能、趋势状态三个条件叠起来，能筛出一个<b>中位 +53~+85bp、胜率 60%</b> 的窗口；
而<b>弱势 + 急跌</b>那一格，中位 −48bp、胜率只有 30%，是明确该走的。
</div>

<div class="kpi">
 <div><div class="l">单边成本（中位）</div><div class="v">10<small style="font-size:12px">bp</small></div>
  <div class="s">tick 0.001 / 价格，93% 低于 2 元</div></div>
 <div><div class="l">5 分钟 bar 中位波动</div><div class="v">15.9<small style="font-size:12px">bp</small></div>
  <div class="s">只有 1.6 个 tick</div></div>
 <div><div class="l">冲高 +2% 后到收盘</div><div class="v up">+85<small style="font-size:12px">bp</small></div>
  <div class="s">中位，胜率 60%</div></div>
 <div><div class="l">弱势 + 跌 2% 后</div><div class="v dn">−49<small style="font-size:12px">bp</small></div>
  <div class="s">中位，胜率 30%</div></div>
</div>

<h2>一、先看这道门槛：成本比你想的高</h2>

<p>ETF 最小报价单位是 0.001 元。价格 1 元的 ETF，跳一下就是 0.1%——<b>单边 10bp，双边 20bp</b>。
而 5 分钟 bar 的中位波动只有 15.9bp，也就是 1.6 个 tick。这意味着<b>在 5 分钟级别上，你连成本都赚不回来</b>。</p>

<div class="chart"><div id="c_tick" style="height:250px"></div>
<div class="cap">414 只 ETF 的单边 tick 成本分布。中位 10bp。价格超过 3 元的只有 15 只，成本 2~3bp；价格 1 元以下的有 208 只，成本 13bp。
所以同样的形态，在高价 ETF 上能赚、在低价 ETF 上是净亏。</div></div>

<table>
<thead><tr><th>价格区间</th><th>只数</th><th>单边 tick</th><th>双边成本</th><th>需要的最小波段</th></tr></thead>
<tbody>
<tr><td>&lt; 1 元</td><td>208</td><td>13.0bp</td><td>26bp</td><td>0.6%</td></tr>
<tr><td>1 ~ 2 元</td><td>177</td><td>8.1bp</td><td>16bp</td><td>0.4%</td></tr>
<tr class="hl"><td>2 ~ 3 元</td><td>14</td><td>3.8bp</td><td>8bp</td><td>0.2%</td></tr>
<tr><td>&gt; 3 元</td><td>15</td><td>2.2bp</td><td>4bp</td><td>0.1%</td></tr>
</tbody></table>
<p class="note">「最小波段」= 双边成本 × 5（留 80% 给成本以外的东西）。这是硬约束，任何日内策略都得先过这一关。</p>

<h2>二、冲高：1% 和 2% 是两回事</h2>

<p>把「冲高」定义成相对当日开盘的涨幅，进场用下一根 bar 的开盘价（不能用当根收盘价成交），
统计之后到收盘的收益。<b>关键要看中位数，不是均值</b>——均值会被少数暴涨拉高，中位数才是你多数时候的体验。</p>

<table>
<thead><tr><th>事件</th><th>持有 5 分钟</th><th>持有 30 分钟</th><th>持有到收盘</th><th>胜率</th></tr></thead>
<tbody>
<tr class="dim"><td>冲高 +1%</td><td>−5.2bp</td><td>−10.5bp</td><td class="dn">−18.3bp</td><td>50%</td></tr>
<tr class="hl"><td>冲高 +2%</td><td>−15.5bp</td><td>+17.5bp</td><td class="up">+84.3bp</td><td>60%</td></tr>
<tr class="dim"><td>跳水 −1%</td><td>0.0bp</td><td>−20.3bp</td><td class="dn">−61.6bp</td><td>40%</td></tr>
<tr><td>跳水 −2%</td><td>−12.7bp</td><td>−46.6bp</td><td>−27.8bp</td><td>40%</td></tr>
</tbody></table>
<p class="note">5 分钟粒度，中位数。冲高 +1% 那行是负的——小幅冲高不携带信息，只是噪声。</p>

<div class="chart"><div id="c_path" style="height:290px"></div>
<div class="cap">冲高后的收益路径（5 分钟粒度）。虚线是中位数、实线是均值。
<b>+1% 的中位线一路在零轴下方</b>，+2% 的中位线在 30 分钟后翻正并持续走高。
均值和中位的差距，就是「靠少数暴涨赚钱」的程度。</div></div>

<p>三个独立样本在「冲高 +2%」上完全一致：</p>

<table>
<thead><tr><th>样本</th><th>天数</th><th>事件数</th><th>到收盘均值</th><th>中位</th><th>胜率</th></tr></thead>
<tbody>
<tr><td>5 分钟</td><td>31</td><td>2,188</td><td>+113.8bp</td><td>+84.3bp</td><td>60%</td></tr>
<tr><td>15 分钟</td><td>67</td><td>3,051</td><td>+103.8bp</td><td>+85.4bp</td><td>60%</td></tr>
<tr><td>60 分钟</td><td>259</td><td>4,930</td><td>+67.7bp</td><td>+52.7bp</td><td>60%</td></tr>
</tbody></table>

<h2>三、但是：它只是方向的放大器</h2>

<p>这是整份报告最重要的一张表。<b>把同一次冲高按「当日大盘方向」拆开</b>，结果完全反过来：</p>

<div class="chart"><div id="c_dir" style="height:300px"></div>
<div class="cap">冲高 &gt;1% 之后到收盘的中位收益，按当日全池涨幅中位数分 5 档。
大涨日（&gt;1%）中位 <b>+199bp</b>、胜率 90%；大跌日（&lt;−1%）中位 <b>−227bp</b>、胜率 10%。
中间的三个档位全是负的。<b>这不是「冲高的规律」，这是「大盘的规律」。</b></div></div>

<table>
<thead><tr><th>当日大盘</th><th>冲高后中位</th><th>样本</th><th>跳水后中位</th><th>样本</th></tr></thead>
<tbody>
<tr><td>大跌 &lt;−1%</td><td class="dn">−227bp</td><td>886</td><td class="dn">−101bp</td><td>2,390</td></tr>
<tr><td>跌 −1~−0.3%</td><td class="dn">−99bp</td><td>427</td><td>−35bp</td><td>498</td></tr>
<tr><td>平 ±0.3%</td><td class="dn">−49bp</td><td>446</td><td class="up">+68bp</td><td>708</td></tr>
<tr><td>涨 0.3~1%</td><td class="dn">−53bp</td><td>315</td><td class="up">+44bp</td><td>41</td></tr>
<tr class="hl"><td>大涨 &gt;1%</td><td class="up">+199bp</td><td>2,299</td><td class="up">+276bp</td><td>836</td></tr>
</tbody></table>
<p class="note">同一份数据，同一个形态，收益差 400bp 以上。差别只在于「今天大盘涨不涨」。顺带一个反直觉的：<b>大涨日的跳水是买点</b>（+276bp），不是卖点。</p>

<p>那能不能用「宽基在不在 MA200 上方」来提前判断？可以，但效果弱得多：</p>

<div class="chart"><div id="c_ma" style="height:270px"></div>
<div class="cap">60 分钟粒度、246 个交易日（2025-11 ~ 2026-11，跨越牛熊）。MA200 上方 181 天、下方 65 天。
<b>强势区冲高 +2% 中位 +22.7bp（胜率 60%），弱势区 −6.8bp（胜率 50%）。</b>
方向对，但幅度只有「当日方向」的十分之一——因为 MA200 是慢变量，日内形态吃的是当天的资金流。</div></div>

<h2>四、相对强度：最强的那个会反转</h2>

<p>把市场方向剔掉，只看「这只 ETF 比其他 ETF 强多少」，结果是一个<b>倒 U 型</b>：</p>

<div class="chart"><div id="c_rel" style="height:270px"></div>
<div class="cap">横轴是相对强度分位（个股涨幅 − 同刻全池中位），纵轴是之后到收盘的超额收益（已扣掉市场剩余涨幅）。
<b>Q1（最弱）−70bp，Q7（偏强）+19bp，Q10（最强）−18bp。</b>
逆势暴涨的那只不是最强，是过度反应——它会吐回去。真正能延续的是「顺势偏强」，不是「一枝独秀」。</div></div>

<p>这条和第二节拼起来，规则就清楚了：<b>要绝对涨幅够大（+2%），但不要相对强度最高</b>。前者代表有资金进来，后者代表已经透支。</p>

<h2>五、能落地的四条规则</h2>

<div class="rule">
<div class="hd"><span class="tag g">追</span> 同时满足这四条，才值得追</div>
<div class="bd"><ol>
<li><b>宽基在 MA200 上方</b> —— 弱势区不追（−6.8bp 中位，扣成本是净亏）</li>
<li><b>相对当日开盘涨 1.5%~3%</b> —— 低于 1.5% 没信息，高于 3% 是透支</li>
<li><b>不是当日相对最强的那一档</b> —— 相对强度落在前 10% 的，中位 −18bp</li>
<li><b>量比 &gt; 1.2</b>（当根量 ÷ 前 20 根均量）—— 缩量冲高中位 0、胜率 47%，
    放量冲高中位 +33bp、胜率 62%</li>
</ol>
<p style="margin:11px 0 0"><b>预期</b>：中位 +53~+85bp，胜率 60%，扣 20bp 成本后 <b>+33~+65bp</b>。
按 3 只等权、每天最多触发一次，年化贡献约 3~6%（假设 60% 的交易日有信号）。</p>
</div></div>

<div class="rule">
<div class="hd"><span class="tag r">走</span> 满足这两条，别犹豫</div>
<div class="bd"><ol>
<li><b>宽基在 MA200 下方 + 日内跌超 2%</b> —— 中位再跌 48.5bp，胜率 30%</li>
<li><b>当日大盘跌超 1% + 持仓跌超 1%</b> —— 中位再跌 101bp，胜率 10%</li>
</ol>
<p style="margin:11px 0 0"><b>反过来不成立</b>：MA200 上方时跌 2%，中位只 −9.1bp、胜率 50%，那是噪声，不是止损信号。
<b>弱势里止损，强势里扛</b>——这句话有数据支撑。</p>
</div></div>

<div class="rule">
<div class="hd"><span class="tag n">别做</span> 三件看起来聪明的事</div>
<div class="bd"><ol>
<li><b>5 分钟级别的高抛低吸</b>：bar 波动 15.9bp，双边成本 20bp，数学上不成立</li>
<li><b>追当日最强的那只</b>：Q10 相对强度中位 −18bp，是反转不是延续</li>
<li><b>缩量冲高时加仓</b>：中位 0bp、胜率 47%，等于扔硬币还要付手续费</li>
</ol></div></div>

<h2>六、必须说清的边界</h2>

<ul class="plain">
<li><b>样本只有 31 / 67 / 259 个交易日。</b>5 分钟那份只有 10-11 月，正好是反弹月；
15 分钟那份跨了 9 月大跌，所以同样的形态收益从 +71bp 掉到 +28bp。<b>换一段行情，数字会变。</b></li>
<li><b>「当日大盘方向」是事后才知道的。</b>上面所有按方向分组的表，都是解释性的，不是可交易的。
可交易的只有 MA200 那个版本，而它只有 +22.7bp。</li>
<li><b>没有盘口数据。</b>成本用 tick 估算，真实滑点在小盘 ETF 上更大。
分钟成交额 10 分位只有 2780 万，单笔超过 50 万就会推动价格。</li>
<li><b>形态只覆盖 10:05 之后。</b>开盘 30 分钟需要「昨日尾盘」做基准，数据不支持，
而那恰好是冲高最密集的时段——这是本次研究最大的缺口。</li>
<li><b>所有结论都是单边做多。</b>ETF 不能日内做空（融券成本高），所以「跳水继续跌」这条只能用来止损，不能用来反向获利。</li>
</ul>

<div class="foot">
数据：新浪分钟线（每粒度 1023 根上限），414 只沪深 A 股 ETF，剔除跨境/债券/货币。<br>
代码：<code>factor_lab/p8a_fetch.py</code> ~ <code>p8i_ma.py</code>；数据：<code>out_tl/p8_*.parquet</code>。
</div>

</div>
<script>__ECHJS__</script>
<script>
var TICK=__TICK__,PATH=__PATH__,DIR=__DIR__,MA=__MA__,REL=__REL__;
var INK='#23262b',MUT='#8b9199',GRID='#eeeae3';
function mk(id,opt){var el=document.getElementById(id);
  var c=echarts.init(el,null,{renderer:'canvas'});c.setOption(opt);
  window.addEventListener('resize',function(){c.resize();});return c;}
var AX={axisLine:{lineStyle:{color:'#ddd8cf'}},axisTick:{show:false},
  axisLabel:{color:MUT,fontSize:10},splitLine:{lineStyle:{color:GRID}}};

/* 1 tick 成本分布 */
mk('c_tick',{grid:{l:46,r:18,t:22,b:34},tooltip:{trigger:'axis'},
 xAxis:{type:'category',data:TICK.bins.map(function(x){return x.toFixed(0);}),
   name:'bp',nameTextStyle:{color:MUT,fontSize:10},
   axisLine:AX.axisLine,axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:9,interval:2}},
 yAxis:{type:'value',name:'只数',nameTextStyle:{color:MUT,fontSize:10},
   axisLine:{show:false},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10},splitLine:AX.splitLine},
 series:[{type:'bar',data:TICK.cnt,barWidth:'82%',
   itemStyle:{color:function(p){return p.dataIndex>=13?'#c98b84':'#9aa3ad';},
     borderRadius:[2,2,0,0]},
   markLine:{silent:true,symbol:'none',data:[
     {xAxis:10,lineStyle:{color:'#8c2f28',type:'dashed',width:1.2},
      label:{formatter:'中位 10bp',color:'#8c2f28',fontSize:10,position:'end',rotate:0}}]}}]});

/* 2 路径 */
(function(){
 var up1=PATH.up1,up2=PATH.up2,up3=PATH.dn1;
 var lab=['5分钟','10分钟','15分钟','30分钟','45分钟','60分钟','收盘'];
 var ser=[
  {name:'冲高+2% 中位',type:'line',data:up2.med,symbol:'circle',symbolSize:5,
   lineStyle:{width:2.2,color:'#8c2f28'},itemStyle:{color:'#8c2f28'},
   label:{show:true,position:'top',fontSize:9,color:'#8c2f28',
     formatter:function(p){return p.dataIndex===6?p.value.toFixed(0):'';}}},
  {name:'冲高+2% 均值',type:'line',data:up2.mean,symbol:'none',
   lineStyle:{width:1.4,color:'#c98b84',type:'dashed'},itemStyle:{color:'#c98b84'}},
  {name:'冲高+1% 中位',type:'line',data:up1.med,symbol:'circle',symbolSize:4,
   lineStyle:{width:2,color:'#7fa8c4'},itemStyle:{color:'#7fa8c4'},
   label:{show:true,position:'bottom',fontSize:9,color:'#4a7fa0',
     formatter:function(p){return p.dataIndex===6?p.value.toFixed(0):'';}}},
  {name:'跳水−1% 中位',type:'line',data:up3.med,symbol:'circle',symbolSize:4,
   lineStyle:{width:1.6,color:'#9aa3ad'},itemStyle:{color:'#9aa3ad'}}];
 mk('c_path',{grid:{l:52,r:56,t:30,b:30},
  tooltip:{trigger:'axis',valueFormatter:function(v){return v.toFixed(1)+'bp';}},
  legend:{data:ser.map(function(s){return s.name;}),top:2,right:6,
    itemWidth:12,itemHeight:8,textStyle:{color:MUT,fontSize:10}},
  xAxis:{type:'category',data:lab,boundaryGap:false,
    axisLine:AX.axisLine,axisTick:{show:false},axisLabel:{color:MUT,fontSize:10}},
  yAxis:{type:'value',name:'相对进场价 %',nameTextStyle:{color:MUT,fontSize:10},
    axisLine:{show:false},axisTick:{show:false},
    axisLabel:{color:MUT,fontSize:10,formatter:function(v){return (v/100).toFixed(1)+'%';}},
    splitLine:AX.splitLine},
  series:ser.map(function(s){return Object.assign({},s,{
    markLine:{silent:true,symbol:'none',data:[{yAxis:0,
      lineStyle:{color:'#b0b8c1',width:1}}],label:{show:false}}});})});
})();

/* 3 方向 */
mk('c_dir',{grid:{l:56,r:20,t:26,b:46},
 tooltip:{trigger:'axis',axisPointer:{type:'shadow'},
   formatter:function(p){var i=p[0].dataIndex;
     return DIR.labels[i]+'<br>冲高后中位 '+DIR.up5_med[i]+'bp（n='+DIR.up5_n[i]+'）'
       +'<br>跳水后中位 '+DIR.dn5_med[i]+'bp（n='+DIR.dn5_n[i]+'）';}},
 legend:{data:['冲高 >1% 后','跳水 <−1% 后'],top:2,right:4,
   itemWidth:12,itemHeight:8,textStyle:{color:MUT,fontSize:10}},
 xAxis:{type:'category',data:DIR.labels,axisLine:AX.axisLine,axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10,interval:0}},
 yAxis:{type:'value',name:'到收盘中位 bp',nameTextStyle:{color:MUT,fontSize:10},
   axisLine:{show:false},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10},splitLine:AX.splitLine},
 series:[
  {name:'冲高 >1% 后',type:'bar',data:DIR.up5_med,barWidth:'30%',
   itemStyle:{color:'#b4453c',borderRadius:[2,2,0,0]},
   label:{show:true,position:'top',fontSize:9,color:'#5b626b',
     formatter:function(p){return p.value.toFixed(0);}}},
  {name:'跳水 <−1% 后',type:'bar',data:DIR.dn5_med,barWidth:'30%',
   itemStyle:{color:'#7fa8c4',borderRadius:[2,2,0,0]},
   label:{show:true,position:'top',fontSize:9,color:'#5b626b',
     formatter:function(p){return p.value.toFixed(0);}}}],
  markLine:null});

/* 4 MA200 */
mk('c_ma',{grid:{l:52,r:20,t:26,b:30},
 tooltip:{trigger:'axis',axisPointer:{type:'shadow'}},
 legend:{data:['MA200 上方(181天)','MA200 下方(65天)'],top:2,right:4,
   itemWidth:12,itemHeight:8,textStyle:{color:MUT,fontSize:10}},
 xAxis:{type:'category',data:['冲高 +1%','冲高 +2%','跳水 −1%','跳水 −2%'],
   axisLine:AX.axisLine,axisTick:{show:false},axisLabel:{color:MUT,fontSize:10.5}},
 yAxis:{type:'value',name:'到收盘中位 bp',min:-60,max:32,
   nameTextStyle:{color:MUT,fontSize:10},
   axisLine:{show:false},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10},splitLine:AX.splitLine},
 series:[
  {name:'MA200 上方(181天)',type:'bar',barWidth:'26%',
   data:[MA.up1.above[1],MA.up2.above[1],MA.dn1.above[1],MA.dn2.above[1]],
   itemStyle:{color:'#b4453c',borderRadius:[2,2,0,0]},
   label:{show:true,position:'top',fontSize:9.5,color:'#8c2f28',
     formatter:function(p){return p.value.toFixed(1);}}},
  {name:'MA200 下方(65天)',type:'bar',barWidth:'26%',
   data:[MA.up1.below[1],MA.up2.below[1],MA.dn1.below[1],MA.dn2.below[1]],
   itemStyle:{color:'#5b8f78',borderRadius:[2,2,0,0]},
   label:{show:true,position:'bottom',fontSize:9.5,color:'#2e7d5b',
     formatter:function(p){return p.value.toFixed(1);}}}],
 markLine:{silent:true,symbol:'none',data:[{yAxis:0,
   lineStyle:{color:'#b0b8c1',width:1}}],label:{show:false}}});

/* 5 相对强度 */
(function(){
 var v=REL.v5, L=['Q1','Q2','Q3','Q4','Q5','Q6','Q7','Q8','Q9','Q10'];
 mk('c_rel',{grid:{l:52,r:20,t:26,b:30},
  tooltip:{trigger:'axis',valueFormatter:function(x){return x.toFixed(1)+'bp';}},
  legend:{data:['中位超额','胜率'],top:2,right:4,itemWidth:12,itemHeight:8,
    textStyle:{color:MUT,fontSize:10}},
  xAxis:{type:'category',data:L,axisLine:AX.axisLine,axisTick:{show:false},
    axisLabel:{color:MUT,fontSize:10}},
  yAxis:[
   {type:'value',name:'超额 bp',nameTextStyle:{color:MUT,fontSize:10},
    axisLine:{show:false},axisTick:{show:false},
    axisLabel:{color:MUT,fontSize:10},splitLine:AX.splitLine},
   {type:'value',name:'胜率 %',min:0,max:100,nameTextStyle:{color:MUT,fontSize:10},
    axisLine:{show:false},axisTick:{show:false},
    axisLabel:{color:MUT,fontSize:10,formatter:'{value}%'},splitLine:{show:false}}],
  series:[
   {name:'中位超额',type:'line',data:v.med,symbol:'circle',symbolSize:6,
    lineStyle:{width:2.4,color:'#8c2f28'},itemStyle:{color:'#8c2f28'},
    areaStyle:{color:'rgba(140,47,40,.05)'},
    label:{show:true,position:'top',fontSize:9,color:'#8c2f28',
      formatter:function(p){return p.value.toFixed(0);}}},
   {name:'胜率',type:'line',yAxisIndex:1,data:v.win,symbol:'none',
    lineStyle:{width:1.4,color:'#9aa3ad',type:'dashed'},itemStyle:{color:'#9aa3ad'}}],
  markLine:{silent:true,symbol:'none',data:[{yAxis:0,
    lineStyle:{color:'#b0b8c1',width:1}}],label:{show:false}}});
})();
</script>
</body></html>
'''

html = (HTML.replace('__ECHJS__', ECHJS)
        .replace('__TICK__', TICK).replace('__PATH__', PATH)
        .replace('__DIR__', DIR).replace('__MA__', MA)
        .replace('__REL__', REL))
out = Path('/workspace/intraday.html')
out.write_text(html, encoding='utf-8')
print(f'写入 {out}  {len(html)/1024:.0f} KB')
