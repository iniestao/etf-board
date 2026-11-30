#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成 P6 最终交付：一份可执行的操作手册。"""
from __future__ import annotations
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / 'out_tl'
ECH = '/opt/sandbox-prefetched/blobs/skill/skill_2095529028653199360/8.4.0/smart-charts/assets/echarts.min.js'


def j(n):
    return json.loads((OUT / n).read_text())


N = j('p6_c_nav.json')
Y = j('p6_c_year.json')
S = j('p6_c_sig.json')

NAV, YEAR, SIG = (json.dumps(x, ensure_ascii=False) for x in (N, Y, S))
ECHJS = Path(ECH).read_text()

HTML = r'''<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ETF 择时 · 可执行方案</title>
<style>
*{box-sizing:border-box}
body{margin:0;padding:30px 22px 56px;background:#f4f2ee;color:#23262b;
  font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
  font-size:14px;line-height:1.68;-webkit-font-smoothing:antialiased}
.wrap{max-width:960px;margin:0 auto}
.kick{font-size:11px;letter-spacing:2.4px;color:#9c7c5c;font-weight:700;text-transform:uppercase}
h1{font-size:25px;margin:8px 0 6px;font-weight:800;letter-spacing:-.4px;line-height:1.3}
.sub{color:#6b7280;font-size:13.5px;margin:0 0 26px}
h2{font-size:15.5px;margin:38px 0 12px;padding-left:11px;border-left:3px solid #8c2f28;
  font-weight:700;letter-spacing:-.2px}
h3{font-size:13.5px;margin:0 0 8px;font-weight:700;color:#3a3f47}
p{margin:0 0 13px}
.lede{background:#fff;border:1px solid #e2ddd5;border-left:4px solid #8c2f28;
  border-radius:3px;padding:19px 22px;font-size:14.5px;line-height:1.75}
.lede b{color:#8c2f28}
.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:16px 0 6px}
.card{background:#fff;border:1px solid #e2ddd5;border-radius:5px;padding:15px 16px}
.card.pick{border:1.5px solid #8c2f28;box-shadow:0 2px 10px rgba(140,47,40,.09)}
.card.no{border-style:dashed;opacity:.78}
.card .tag{display:inline-block;font-size:10px;font-weight:700;letter-spacing:.6px;
  padding:1.5px 7px;border-radius:2px;margin-bottom:9px}
.card.pick .tag{background:#f6e3e0;color:#8c2f28}
.card .tag{background:#eef0f2;color:#5b626b}
.card.no .tag{background:#eceae6;color:#8a8076}
.card .nm{font-size:13px;font-weight:700;margin-bottom:9px;line-height:1.4}
.card .big{font-size:23px;font-weight:800;letter-spacing:-.6px;line-height:1.1}
.card .big small{font-size:11px;font-weight:600;color:#8b9199;margin-left:3px}
.card .row{font-size:11.5px;color:#6b7280;margin-top:7px;display:flex;
  justify-content:space-between;border-top:1px dotted #e6e2db;padding-top:6px}
.card .row span:last-child{font-weight:700;color:#3a3f47;font-variant-numeric:tabular-nums}
table{width:100%;border-collapse:collapse;background:#fff;font-size:12.5px;
  border:1px solid #e2ddd5;border-radius:4px;overflow:hidden;margin:10px 0 8px}
th,td{padding:8px 10px;text-align:right;border-bottom:1px solid #eeeae3}
th{background:#faf8f5;font-weight:700;font-size:11.5px;color:#5b626b;letter-spacing:.2px}
th:first-child,td:first-child{text-align:left}
tbody tr:last-child td{border-bottom:none}
tbody tr.hl{background:#fdf6f5}
tbody tr.hl td:first-child{font-weight:700;color:#8c2f28}
tbody tr.dim td{color:#9aa0a8}
.up{color:#b4453c;font-weight:700}
.dn{color:#2e7d5b;font-weight:700}
.note{font-size:11.5px;color:#8b9199;margin:6px 0 0;line-height:1.6}
.chart{background:#fff;border:1px solid #e2ddd5;border-radius:5px;margin:12px 0 6px;
  padding:6px 4px 2px}
.cap{font-size:11.5px;color:#6b7280;padding:0 14px 10px;line-height:1.6}
.steps{counter-reset:s;margin:12px 0 0;padding:0;list-style:none}
.steps li{counter-increment:s;position:relative;padding:0 0 0 34px;margin-bottom:13px;
  font-size:13.5px;line-height:1.62}
.steps li::before{content:counter(s);position:absolute;left:0;top:1px;width:23px;height:23px;
  border-radius:50%;background:#8c2f28;color:#fff;font-size:11.5px;font-weight:700;
  display:flex;align-items:center;justify-content:center}
.steps b{color:#8c2f28}
.warn{background:#fdf8f2;border:1px solid #e8dcc8;border-radius:4px;padding:14px 17px;
  font-size:12.5px;line-height:1.72;color:#5b5247;margin:12px 0}
.warn b{color:#8a6a3a}
ul.tight{margin:6px 0 0;padding-left:18px;font-size:12.5px;line-height:1.78;color:#4a5058}
ul.tight li{margin-bottom:4px}
.foot{margin-top:40px;padding-top:16px;border-top:1px solid #e0dbd3;
  font-size:11.5px;color:#8b9199;line-height:1.75}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:14px}
@media(max-width:780px){
  body{padding:20px 13px 40px;font-size:13.5px}
  h1{font-size:20px}.cards{grid-template-columns:1fr}.grid2{grid-template-columns:1fr}
  table{font-size:11.5px}th,td{padding:6px 7px}
}
@media print{body{background:#fff;padding:0}.card,.chart,table{box-shadow:none}}
</style></head><body><div class="wrap">

<div class="kick">ETF Timing · 2016-2026 · 11 年回测</div>
<h1>能用的策略有，但它不负责让你多赚</h1>
<p class="sub">63 种资产组合 × 336 组参数 × 500 次安慰剂检验之后，剩下的这一套</p>

<div class="lede">
这 11 年数据里，<b>择时最多能把 Calmar 提高 0.10</b>，而<b>把资产从 1 类铺到 6 类能提高 0.79</b>。
前者需要预测未来，后者只需要每个月花五分钟守纪律。<br>
所以答案是：先解决"只买一类"这个致命问题，再谈择时。而择时的作用不是多赚，是把 −11% 的回撤压到 −8%。
</div>

<h2>三档方案</h2>
<div class="cards">
  <div class="card pick">
    <span class="tag">主力</span>
    <div class="nm">六类等权<br>MA200 闸门</div>
    <div class="big">8.32%<small>年化</small></div>
    <div class="row"><span>最大回撤</span><span>−8.22%</span></div>
    <div class="row"><span>夏普</span><span>0.99</span></div>
    <div class="row"><span>2016-20 / 21-26</span><span>1.06 / 1.01</span></div>
  </div>
  <div class="card pick">
    <span class="tag">精简</span>
    <div class="nm">五类（去港股）<br>MA200 闸门</div>
    <div class="big">8.94%<small>年化</small></div>
    <div class="row"><span>最大回撤</span><span>−9.18%</span></div>
    <div class="row"><span>夏普</span><span>1.09</span></div>
    <div class="row"><span>2016-20 / 21-26</span><span>1.04 / 1.26</span></div>
  </div>
  <div class="card no">
    <span class="tag">不要这样做</span>
    <div class="nm">只做 A 股<br>加什么闸门都没用</div>
    <div class="big">5.37%<small>年化</small></div>
    <div class="row"><span>最大回撤</span><span>−42.16%</span></div>
    <div class="row"><span>夏普</span><span>0.21</span></div>
    <div class="row"><span>加闸门后</span><span>−28.06%</span></div>
  </div>
</div>
<p class="note">最后一行是 2016-2020 与 2021-2026 两段的 Calmar。两段接近 = 不是在某一段特别走运。</p>

<h2>五条路线放在一起</h2>
<table>
<thead><tr><th>方案</th><th>年化</th><th>最大回撤</th><th>夏普</th><th>2016-20</th><th>2021-26</th></tr></thead>
<tbody>
<tr class="dim"><td>只做 A 股 · 一直拿着</td><td>5.37%</td><td>−42.16%</td><td>0.21</td><td>0.48</td><td>−0.06</td></tr>
<tr><td>六类等权 · 一直拿着</td><td class="up">9.88%</td><td>−10.83%</td><td>0.90</td><td>1.09</td><td>0.83</td></tr>
<tr class="hl"><td>六类等权 · MA200 闸门</td><td>8.32%</td><td><b>−8.22%</b></td><td>0.99</td><td>1.06</td><td>1.01</td></tr>
<tr class="hl"><td>五类（除港股）· MA200 闸门</td><td class="up">8.94%</td><td>−9.18%</td><td class="up">1.09</td><td>1.04</td><td class="up">1.26</td></tr>
<tr class="dim"><td>三类核心 · 一直拿着</td><td class="up">13.04%</td><td>−12.20%</td><td class="up">1.25</td><td>1.10</td><td>1.06</td></tr>
</tbody></table>
<p class="note">后三列是 Calmar 比率。回撤列只标最优，避免红绿色混用误读。</p>

<div class="chart"><div id="c_nav" style="height:300px"></div>
<div class="cap"><b>为什么灰色的那条（只做 A 股）看起来还在涨？</b>因为纵轴是对数坐标，它的累计涨幅并不小，但中间经历了 −42% 的回撤——同样一笔钱，你要在 2018 和 2024 年扛住账户腰斩。红线和绿线的终点低于灰线，但路径完全不同。</div></div>

<div class="warn">
<b>最后一行的 13.04% 看起来最好，但我不推荐它。</b>这三类（纳指 / 黄金 / 中国国债）是我用 2016-2020 的数据挑出来的，
它之所以在 2021-2026 也有效，是因为<b>这十年美股、黄金、中债恰好同时走牛</b>——三个不相关的资产同时上涨，是历史上罕见的状态。
而六类全配的 8.32% 里，含着 A 股和港股两个大熊市，仍然做到了 8.32%，这个更能复制。
</div>

<h2>闸门的真实代价</h2>
<div class="chart"><div id="c_year" style="height:290px"></div>
<div class="cap">柱状为年度收益（红=闸门，灰=一直拿着），折线为当年平均活跃簇数（右侧轴）。2026 年仅含 1–11 月，不可与整年直接比较。</div></div>
<table>
<thead><tr><th>年份</th><th>闸门</th><th>一直拿着</th><th>差</th><th>平均活跃簇</th><th>当年发生</th></tr></thead>
<tbody>
<tr><td>2016</td><td>6.27%</td><td>13.86%</td><td class="dn">−7.59pp</td><td>45%</td><td>熔断后休整，闸门一直没上车</td></tr>
<tr><td>2018</td><td>−0.99%</td><td>−4.55%</td><td class="up">+3.56pp</td><td>46%</td><td>A 股熊市，闸门砍在下跌前</td></tr>
<tr><td>2019</td><td>9.76%</td><td>19.44%</td><td class="dn">−9.68pp</td><td>72%</td><td>全年大反弹，闸门反复被打脸</td></tr>
<tr><td>2021</td><td>2.04%</td><td>−0.41%</td><td class="up">+2.45pp</td><td>63%</td><td>港股 A 股双杀</td></tr>
<tr><td>2022</td><td>5.49%</td><td>2.30%</td><td class="up">+3.19pp</td><td>48%</td><td>纳指 −33%，闸门 2 月就撤了</td></tr>
</tbody></table>
<p class="note">11 年里跑赢 4 年、跑输 6 年、打平 1 年。跑赢的都在熊市年，跑输的都在大反弹年。<b>净效果：每年少赚 1.5 个百分点，换回撤少 2.6 个百分点。</b></p>

<h2>每月只做三步</h2>
<ol class="steps">
<li><b>每月最后一个交易日收盘后</b>，查 6 只 ETF 的收盘价和 200 日均线（任意行情软件都能看，指标名 MA200 或"200 日简单均线"）。</li>
<li><b>收盘价高于 MA200 → 下个月持有这只；低于 → 清空这只，钱换成货币基金。</b>不做任何主观判断，不看新闻，不看研报。</li>
<li><b>下个月第一个交易日执行</b>，其余 29 天不看盘。六只等权，每只占 1/6 仓位。</li>
</ol>
<p class="note">如果你只想配三类，把第 3 步的"每只 1/6"换成"每只 1/3"，其它不变。但如果只配两三类，<b>建议直接用买入持有，不要加闸门</b>——见文末。</p>

<h2>当前信号 · 数据截至 2026-11-10</h2>
<div class="chart"><div id="c_sig" style="height:210px"></div>
<div class="cap">横轴为收盘价相对 MA200 的偏离幅度。红色 = 在均线上方（持有），绿色 = 下方（空仓）。</div></div>
<table>
<thead><tr><th>资产</th><th>代码</th><th>收盘价</th><th>MA200</th><th>偏离</th><th>动作</th></tr></thead>
<tbody>
<tr class="hl"><td>纳指</td><td>513100</td><td>11.361</td><td>10.653</td><td class="up">+6.64%</td><td><b>持有</b></td></tr>
<tr class="hl"><td>国债</td><td>511010</td><td>146.970</td><td>145.294</td><td class="up">+1.15%</td><td><b>持有</b></td></tr>
<tr class="dim"><td>商品</td><td>159985</td><td>2.127</td><td>2.134</td><td class="dn">−0.33%</td><td>空仓</td></tr>
<tr class="dim"><td>港股</td><td>159920</td><td>1.443</td><td>1.494</td><td class="dn">−3.43%</td><td>空仓</td></tr>
<tr class="dim"><td>黄金</td><td>518880</td><td>8.398</td><td>9.364</td><td class="dn">−10.32%</td><td>空仓</td></tr>
<tr class="dim"><td>A 股</td><td>510300</td><td>5.168</td><td>5.831</td><td class="dn">−11.38%</td><td>空仓</td></tr>
</tbody></table>
<p class="note">2/6 活跃 → 总仓位 33%（纳指 17% + 国债 17% + 货币基金 66%）。<b>但这是 11-10 的数据，今天已是 11-30，差 20 天。要动手必须先更新行情。</b></p>

<h2>参数禁区</h2>
<table>
<thead><tr><th>动了什么</th><th>结果</th><th>结论</th></tr></thead>
<tbody>
<tr><td>均线长度 180 / 200 / 220</td><td>Calmar 1.011 / 1.013 / 0.931</td><td class="up">这条线是缓坡，不是尖峰</td></tr>
<tr><td>均线长度 150 / 120 / 100</td><td>Calmar 0.865 / 0.800 / 0.670</td><td class="dn">别用 150 以下</td></tr>
<tr><td>单边成本 10 / 20 / 30 / 50bp</td><td>Calmar 0.995 / 0.959 / 0.923 / 0.853</td><td class="up">30bp 以内都成立</td></tr>
<tr><td>信号滞后 1 / 2 / 5 天</td><td>Calmar 0.965 / 0.935 / 0.717</td><td class="dn">滞后 5 天明显退化，要按时执行</td></tr>
<tr><td>改周频调仓</td><td>Calmar 中位 0.822（月频 0.798）</td><td>略好但多付成本，不值得折腾</td></tr>
<tr><td>带宽缓冲 ±1%</td><td>Calmar 中位 0.838（无缓冲 0.821）</td><td>略有帮助，可以用</td></tr>
</tbody></table>

<h2>必须知道的六件事</h2>
<ul class="tight">
<li><b>这套东西不会让你发财。</b>年化 8~9%，最好的年份 +17.6%，最差的年份 −1.0%。它的价值在于把"账户腰斩"换成"回撤 8%"，不是把 8% 变成 20%。</li>
<li><b>统计显著性不硬。</b>500 次安慰剂检验里，真实闸门落在第 92 分位（p≈0.08）。它比"随机开关仓"和"一直拿着"都好，但没到铁证如山的程度。</li>
<li><b>样本只有 11 年、2 轮半熊市。</b>夏普的标准误约 0.3，任何一年的表现都可能大幅偏离 8%。</li>
<li><b>闸门只在"组合里有长期下跌资产"时有用。</b>如果你只配纳指+黄金+国债这三个长期上涨的资产，闸门是纯亏（前五年 −0.31、后五年 −0.21 Calmar）。它是熊市保险，保费在牛市付。</li>
<li><b>港股是六类里分散效率最低的。</b>它跟 A 股相关性 0.63，加进来 Calmar 不升反降 0.01~0.17。如果你的港股仓位是主动选的个股，那另说；如果只是买恒生指数 ETF，它的分散作用很弱。</li>
<li><b>商品（159985 豆粕）规模只有 4.8 亿，</b>流动性一般。买之前看当天盘口，别一次打满。</li>
</ul>

<div class="foot">
数据：本项目 ETF 日线库，2016-01 至 2026-11-10，共 2644 个交易日；6 只代表 ETF，后复权，月频调仓，单边成本 5bp，空仓部分按 1.5% 年化计息。<br>
代码：<code>factor_lab/p6_gate_sens.py</code>、<code>p6b_subset.py</code>、<code>p6c_combos.py</code>、<code>p6d_oos_select.py</code>、<code>p6e_pollution.py</code>、<code>p6f_plans.py</code>。原始数据：<code>out_tl/p6*.csv</code>。
</div>

</div>
<script>__ECH__</script>
<script>
var N=__NAV__,Y=__YEAR__,S=__SIG__;
var INK='#23262b',MUT='#8b9199',GRID='#eeeae3';
function mk(id,opt){var c=echarts.init(document.getElementById(id));c.setOption(opt);
  window.addEventListener('resize',function(){c.resize()});}

mk('c_nav',{
 grid:{l:52,r:96,t:20,b:34},
 legend:{orient:'vertical',right:6,top:'middle',itemWidth:14,itemHeight:2,
   textStyle:{color:'#5b626b',fontSize:10.5},itemGap:11},
 tooltip:{trigger:'axis',backgroundColor:'rgba(255,255,255,.97)',borderColor:'#e2ddd5',
   textStyle:{color:INK,fontSize:11},axisPointer:{type:'line',lineStyle:{color:'#c9c4bb'}}},
 xAxis:{type:'category',data:N.d,boundaryGap:false,axisLine:{lineStyle:{color:'#ddd8cf'}},
   axisTick:{show:false},axisLabel:{color:MUT,fontSize:10,interval:Math.floor(N.d.length/7)}},
 yAxis:{type:'value',min:0.6,max:3.0,axisLine:{show:false},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10,formatter:function(v){return v.toFixed(1)}},
   splitLine:{lineStyle:{color:GRID}}},
 dataZoom:[{type:'inside',zoomOnMouseWheel:false,moveOnMouseMove:false,disabled:true}],
 series:[
  {name:'只做A股·一直拿着',type:'line',data:N.P0_A,symbol:'none',
   lineStyle:{width:1.3,color:'#b8b2a8'},itemStyle:{color:'#b8b2a8'}},
  {name:'六类·一直拿着',type:'line',data:N.P1_6bh,symbol:'none',
   lineStyle:{width:1.6,color:'#7f8fa6'},itemStyle:{color:'#7f8fa6'}},
  {name:'六类·MA200闸门',type:'line',data:N.P2_6gt,symbol:'none',
   lineStyle:{width:2.2,color:'#8c2f28'},itemStyle:{color:'#8c2f28'},
   areaStyle:{color:'rgba(140,47,40,.05)'}},
  {name:'五类·MA200闸门',type:'line',data:N.P7_5gt,symbol:'none',
   lineStyle:{width:1.6,color:'#2e7d5b'},itemStyle:{color:'#2e7d5b'}}]
});

mk('c_year',{
 grid:{l:48,r:52,t:26,b:30},
 legend:{top:0,itemWidth:12,itemHeight:9,textStyle:{color:'#5b626b',fontSize:10.5},itemGap:14},
 tooltip:{trigger:'axis',backgroundColor:'rgba(255,255,255,.97)',borderColor:'#e2ddd5',
   textStyle:{color:INK,fontSize:11}},
 xAxis:{type:'category',data:Y.y,axisLine:{lineStyle:{color:'#ddd8cf'}},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10}},
 yAxis:[{type:'value',name:'年度收益 %',nameTextStyle:{color:MUT,fontSize:9.5},
   axisLine:{show:false},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10,formatter:'{value}'},splitLine:{lineStyle:{color:GRID}}},
  {type:'value',name:'活跃簇',min:0,max:100,nameTextStyle:{color:'#a08b6a',fontSize:9.5},
   axisLine:{show:false},axisTick:{show:false},splitLine:{show:false},
   axisLabel:{color:'#a08b6a',fontSize:9.5,formatter:'{value}%'}}],
 series:[
  {name:'闸门',type:'bar',data:Y.a,barWidth:'30%',barGap:'10%',
   itemStyle:{color:'#8c2f28'}},
  {name:'一直拿着',type:'bar',data:Y.b,barWidth:'30%',
   itemStyle:{color:'#c4c8ce'}},
  {name:'平均活跃簇',type:'line',yAxisIndex:1,data:Y.pos,symbol:'circle',symbolSize:4,
   lineStyle:{width:1.3,color:'#c9a86a',type:'dashed'},itemStyle:{color:'#c9a86a'},
   markLine:{silent:true,symbol:'none',data:[{yAxis:0,
     lineStyle:{color:'#b0b8c1',width:1}}],label:{show:false}}}]
});

var sd=S.slice().sort(function(a,b){return a.dev-b.dev});
mk('c_sig',{
 grid:{l:132,r:56,t:14,b:26},
 tooltip:{trigger:'axis',axisPointer:{type:'shadow'},
   backgroundColor:'rgba(255,255,255,.97)',borderColor:'#e2ddd5',
   textStyle:{color:INK,fontSize:11},
   formatter:function(p){var d=p[0];return d.name+'<br>偏离 MA200 '+d.value+'%';}},
 xAxis:{type:'value',min:-13,max:9,axisLine:{show:false},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10,formatter:'{value}%'},
   splitLine:{lineStyle:{color:GRID}}},
 yAxis:{type:'category',data:sd.map(function(x){return x.c+' '+x.code;}),
   axisLine:{lineStyle:{color:'#ddd8cf'}},axisTick:{show:false},
   axisLabel:{fontSize:10,width:96,overflow:'none',
     formatter:function(v,i){
       return sd[i].on?'{a|'+v+'}':'{b|'+v+'}';},
     rich:{a:{color:'#b4453c',fontSize:10,fontWeight:'bold'},
           b:{color:'#5b8f78',fontSize:10}}}},
 series:[{type:'bar',data:sd.map(function(x){
   return {value:x.dev,
     label:{position:x.dev>0?'right':'left'},
     itemStyle:{color:x.on?'#b4453c':'#2e7d5b',
     borderRadius:x.dev>0?[0,2,2,0]:[2,0,0,2]}};}),
   barWidth:'52%',
   label:{show:true,fontSize:9.5,color:'#6b7280',distance:5,
     formatter:function(p){return (p.value>0?'+':'')+p.value.toFixed(2)+'%';}},
   markLine:{silent:true,symbol:'none',data:[{xAxis:0,
     lineStyle:{color:'#b0b8c1',width:1}}],label:{show:false}}}]
});
</script></body></html>'''

HTML = (HTML.replace('__ECH__', ECHJS)
        .replace('__NAV__', NAV).replace('__YEAR__', YEAR).replace('__SIG__', SIG))
Path('/workspace/timing_plan.html').write_text(HTML, encoding='utf-8')
print('written', len(HTML) // 1024, 'KB')
