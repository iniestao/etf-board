#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成 P7 报告：用户的牛熊框架在行业 ETF 上的可实现版本。"""
from __future__ import annotations
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / 'out_tl'
ECH = '/opt/sandbox-prefetched/blobs/skill/skill_2095529028653199360/8.4.0/smart-charts/assets/echarts.min.js'


def j(n):
    return json.loads((OUT / n).read_text())


NAV = json.dumps(j('p7_c_nav.json'), ensure_ascii=False)
VT = json.dumps(j('p7_c_vt.json'), ensure_ascii=False)
PL = json.dumps(j('p7_c_placebo.json'), ensure_ascii=False)
YR = json.dumps(j('p7_c_year.json'), ensure_ascii=False)
SIG = json.dumps(j('p7_signal.json'), ensure_ascii=False)
ECHJS = Path(ECH).read_text()

HTML = r'''<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>牛市放大 · 熊市收缩</title>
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
tbody tr.dim td{color:#9aa0a8}
.up{color:#b4453c;font-weight:700}
.dn{color:#2e7d5b;font-weight:700}
.note{font-size:11.5px;color:#8b9199;margin:6px 0 0;line-height:1.6}
.chart{background:#fff;border:1px solid #e2ddd5;border-radius:5px;margin:12px 0 6px;
  padding:6px 4px 2px}
.cap{font-size:11.5px;color:#6b7280;padding:0 14px 10px;line-height:1.6}
.three{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:16px 0 8px}
.p{background:#fff;border:1px solid #e2ddd5;border-radius:5px;padding:15px 16px}
.p .no{font-size:10.5px;font-weight:700;letter-spacing:1px;color:#b8a49f;margin-bottom:7px}
.p .ttl{font-size:13px;font-weight:700;margin-bottom:8px;line-height:1.4}
.p .txt{font-size:11.8px;color:#6b7280;line-height:1.66}
.p b{color:#3a3f47}
.p.hot{border:1.5px solid #8c2f28;box-shadow:0 2px 10px rgba(140,47,40,.09)}
.p.hot .no{color:#8c2f28}
.warn{background:#fdf8f2;border:1px solid #e8dcc8;border-radius:4px;padding:14px 17px;
  font-size:12.5px;line-height:1.74;color:#5b5247;margin:12px 0}
.warn b{color:#8a6a3a}
.steps{counter-reset:s;margin:12px 0 0;padding:0;list-style:none}
.steps li{counter-increment:s;position:relative;padding:0 0 0 34px;margin-bottom:13px;
  font-size:13.5px;line-height:1.62}
.steps li::before{content:counter(s);position:absolute;left:0;top:1px;width:23px;height:23px;
  border-radius:50%;background:#8c2f28;color:#fff;font-size:11.5px;font-weight:700;
  display:flex;align-items:center;justify-content:center}
.steps b{color:#8c2f28}
ul.tight{margin:6px 0 0;padding-left:18px;font-size:12.5px;line-height:1.78;color:#4a5058}
ul.tight li{margin-bottom:5px}
.foot{margin-top:40px;padding-top:16px;border-top:1px solid #e0dbd3;
  font-size:11.5px;color:#8b9199;line-height:1.75}
.big3{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:14px 0}
.b3{background:#fff;border:1px solid #e2ddd5;border-radius:5px;padding:14px 15px;text-align:center}
.b3 .k{font-size:11px;color:#8b9199;margin-bottom:5px}
.b3 .v{font-size:22px;font-weight:800;letter-spacing:-.6px}
.b3 .s{font-size:10.5px;color:#9aa0a8;margin-top:3px}
@media(max-width:780px){
  body{padding:20px 13px 40px;font-size:13.5px}
  h1{font-size:20px}.three,.big3{grid-template-columns:1fr}
  table{font-size:11.5px}th,td{padding:6px 7px}
}
@media print{body{background:#fff;padding:0}.p,.chart,table{box-shadow:none}}
</style></head><body><div class="wrap">

<div class="kick">A 股行业 ETF · 2020-2026 · 牛熊非对称</div>
<h1>你的框架能跑通，但引擎不是 β</h1>
<p class="sub">145 只行业 ETF · 83 次月频调仓 · 200 次随机对照 · 波动目标六档</p>

<div class="lede">
你说的是：<b>牛市放大弹性、熊市收缩防守、中间做行业选择</b>。这个结构成立，而且比配置型方案收益高一倍。<br>
但数据否掉了两个环节：<em>「放大」不能靠 β</em>（β 上下行完全对称，Q5 组上行捕获 1.38、下行 1.49），
<em>「选择」不能靠猜哪个行业景气</em>（β 与动量的个股相关 −0.004，选出来的 top8 只重合 9%）。<br>
真正有效的是三件套：<b>宽基 MA200 定多空 + 20 日动量选 8 只 + 波动目标定仓位</b>。
</div>

<div class="three">
  <div class="p">
    <div class="no">第一件</div>
    <div class="ttl">宽基 MA200<br>决定做不做</div>
    <div class="txt">宽基等权指数在 200 日线上方才持仓，下方<b>全部空仓</b>。不做预测，只确认当下。2020-2026 有 <b>59%</b> 的交易日在线。</div>
  </div>
  <div class="p hot">
    <div class="no">第二件</div>
    <div class="ttl">20 日动量<br>决定买哪 8 只</div>
    <div class="txt">全池 145 只里取近 20 日涨幅前 8，等权。样本外对照：随机选 8 只年化中位 <b>7.7%</b>，动量 <b>18.75%</b>，200 次里 0 次跑赢。</div>
  </div>
  <div class="p hot">
    <div class="no">第三件</div>
    <div class="ttl">波动目标<br>决定买多重</div>
    <div class="txt">按组合近 60 日实现波动反推仓位，目标 10%~25% 可选。<b>这是你「熊市控回撤」的真正抓手</b>，比任何信号都直接。</div>
  </div>
</div>

<h2>一、先看这张菜单：回撤是你选的，不是市场给的</h2>
<table>
<thead><tr><th>目标波动</th><th>年化</th><th>最大回撤</th><th>实现波动</th><th>夏普</th><th>Calmar</th><th>适合谁</th></tr></thead>
<tbody>
<tr><td>8%</td><td>9.58%</td><td>−11.58%</td><td>10.3%</td><td>0.85</td><td>0.827</td><td>只想跑赢理财</td></tr>
<tr class="hl"><td>10%</td><td>11.48%</td><td>−12.30%</td><td>11.8%</td><td class="up">0.97</td><td class="up">0.933</td><td><b>回撤优先</b></td></tr>
<tr><td>12%</td><td>12.99%</td><td>−14.53%</td><td>13.5%</td><td>0.96</td><td>0.894</td><td>均衡</td></tr>
<tr><td>15%</td><td>15.17%</td><td>−17.71%</td><td>16.1%</td><td>0.94</td><td>0.857</td><td>能扛震荡</td></tr>
<tr class="hl"><td>20%</td><td class="up">18.75%</td><td>−22.65%</td><td>20.1%</td><td>0.93</td><td>0.828</td><td><b>收益优先</b></td></tr>
<tr><td>25%</td><td>20.57%</td><td>−27.04%</td><td>23.3%</td><td>0.88</td><td>0.761</td><td>高风险偏好</td></tr>
<tr class="dim"><td>不设（满仓）</td><td>18.51%</td><td class="dn">−39.48%</td><td>28.8%</td><td>0.64</td><td>0.469</td><td>不推荐</td></tr>
</tbody></table>
<p class="note">夏普 =（年化 − 1.5%）/ 实现波动。样本 2020-01 ~ 2026-11-10，单边 5bp，月频调仓，空仓按 1.5% 年化计息。</p>

<div class="chart"><div id="c_vt" style="height:300px"></div>
<div class="cap"><b>这张图是全部结论的浓缩。</b>横轴越往右回撤越深，纵轴越往上收益越高。曲线在 10% 处出现明显的拐点——从 8% 到 10%，年化涨 1.9pp、回撤只多 0.7pp；从 25% 再往上，收益几乎不涨但回撤继续放大。<b>10% 和 15% 是两个甜点。</b></div></div>

<h2>二、净值长什么样</h2>
<div class="chart"><div id="c_nav" style="height:330px"></div>
<div class="cap">灰线是 510300 一直拿着。注意 2026 年那段：动量策略被 MA200 赶到场外，所以曲线是平的，而 510300 一路向下。</div></div>

<h2>三、逐年：这不是靠某一年</h2>
<div class="chart"><div id="c_year" style="height:280px"></div>
<div class="cap">2025 年 +45.0% 是最大贡献，剔除它之后其余六年（2020-2024、2026）仍有年化 13.5%。2022 年只跌 6.8%、2026 年还赚 13.4%，这两年 510300 分别跌 20.1% 和 10.7%。</div></div>

<h2>四、最关键的一关：随机选 8 只会不会也一样</h2>
<div class="chart"><div id="c_pl" style="height:260px"></div>
<div class="cap">200 次随机选 8 只，配同样的 MA200 过滤与 20% 波动目标。年化中位 7.7%、95 分位 11.5%、最好的一次 14.7%。<b>动量 18.75% 在 200 次里 0 次被追平。</b>同期「全池等权 + 同样框架」只有 8.26%。</div></div>

<div class="warn">
<b>这一关为什么重要。</b>行业 ETF 池子小、同涨同跌（有效维度仅 3.51，第一主成分占 51% 方差），任何选股方法都容易看起来有效。所以必须证明：随便选 8 只不行，只有按动量选才行。上面这张分布就是证明——但它也只能证明「在这个样本里」，见文末边界。
</div>

<h2>五、被数据否掉的两条路</h2>
<table>
<thead><tr><th>你的假设</th><th>实测</th><th>判决</th></tr></thead>
<tbody>
<tr><td>有些行业 β 远大于 1，牛市该放大 β</td><td>β 跨度 −0.34~3.16，确认存在。<b>但 Q5 组上行捕获 1.38、下行捕获 1.49</b>，完全对称</td><td class="dn">β 是杠杆，不是优势</td></tr>
<tr><td>选 β 最高的 8 只</td><td>7.36% / −28.69% / 夏普 0.36（同框架下）</td><td class="dn">不如等权</td></tr>
<tr><td>选动量最强的 8 只</td><td>18.75% / −22.65% / 夏普 0.93</td><td class="up">有效</td></tr>
<tr><td>β 和动量是同一件事</td><td>个股截面 rank 相关 <b>−0.004</b>，top8 重合度 <b>9%</b>（随机 13%）</td><td class="dn">完全不同的两件事</td></tr>
<tr><td>熊市空仓</td><td>16.61% / −21.29% / 夏普 0.79</td><td>可用</td></tr>
<tr><td>熊市切国债</td><td class="up">18.44% / −21.29% / 夏普 0.88</td><td class="up">更好，多赚 1.8pp</td></tr>
</tbody></table>

<h2>六、每月怎么做</h2>
<ol class="steps">
<li><b>看一个数：</b>沪深 300（或 A 股宽基等权）收盘价 vs 200 日均线。<b>线下 → 全部换成国债 ETF 或货币基金，本月结束。</b></li>
<li><b>线上 → 拉行业 ETF 涨幅榜：</b>剔除日均成交额低于 3000 万的、同一指数只留一只，取近 20 个交易日涨幅前 8 名，等权买入。</li>
<li><b>算仓位：</b>这 8 只近 60 日等权组合的年化波动率 ÷ 你的目标波动（比如 15%）= 应持仓比例，上限 100%，下限 20%。超出的钱放货币基金。</li>
</ol>
<p class="note">月频，每月最后一个交易日收盘后算，次月第一个交易日执行。年换手约 8.5 倍，5bp 成本下每年吃掉 0.43%。</p>

<h2>七、现在该拿什么（数据截至 2026-11-10）</h2>
<div class="big3">
  <div class="b3"><div class="k">宽基 vs MA200</div><div class="v" style="color:#2e7d5b">−16.3%</div><div class="s">在均线下方</div></div>
  <div class="b3"><div class="k">当前动作</div><div class="v" style="color:#2e7d5b">空仓</div><div class="s">持有国债 / 货基</div></div>
  <div class="b3"><div class="k">重新入场条件</div><div class="v" style="font-size:15px;line-height:1.4">宽基收复 MA200</div><div class="s">月频确认，不抢跑</div></div>
</div>
<p class="note">若下个月宽基回到线上，按当时动量榜取前 8。当前（11-10）动量前 8 是：机器人、影视、消费 50、酒、机器人、消费、食品饮料、消费——全部集中在消费与机器人两条线，说明这轮反弹的领涨结构很窄，<b>这也正是需要趋势确认才入场的原因</b>。</p>

<h2>八、必须说清的边界</h2>
<ul class="tight">
<li><b>样本只有 6.9 年、83 次调仓。</b>行业 ETF 在 2016 年只有 1 只、2019 年 26 只、2026 年 145 只，池子本身在扩张。这意味着两点：早期测试的"选择空间"远小于现在；以及<b>能活到今天的 ETF 是幸存者</b>，真实收益会低于回测。</li>
<li><b>2025 年 +43.5% 贡献过大。</b>剔除后年化降到 13.5%，仍然可用，但不要用 18.75% 做心理预期。</li>
<li><b>平均仓位只有 43%。</b>目标是 20% 波动时，大部分时间你其实是半仓——因为行业 ETF 组合的自然波动常在 40% 以上。想满仓就得接受 −39% 的回撤。</li>
<li><b>动量会追高。</b>它是"最近涨得最猛"，不是"最有价值"。2026 年 7 月那种单月 −16.65% 的急跌，动量组合会吃满，只能靠 MA200 在下个月才反应过来。</li>
<li><b>β 的结论只针对"用 β 选行业"。</b>如果是在六类资产之间做 β 配置（股/债比例），那是另一回事，见 <code>TIMING_PLAN.md</code>。</li>
<li><b>这次修复了两个错误</b>：一是 p7a 报的「β 与动量相关 +1.000」是组均值排序的伪相关，正确的个股相关是 −0.004；二是 p7g 首版漏了趋势过滤，修正后年化从 11.30% 变为 18.75%。</li>
</ul>

<div class="foot">
数据：本项目 ETF 日线库，2020-01-02 ~ 2026-11-10，1660 个交易日、83 个调仓点；候选池 35→145 只（日均成交额 ≥ 3000 万、同跟踪指数去重）。后复权，单边成本 5bp，空仓按 1.5% 年化计息。<br>
代码：<code>factor_lab/p7a_cond_beta.py</code>、<code>p7b_trend_beta.py</code>、<code>p7c_rules.py</code>、<code>p7d_mom_scan.py</code>、<code>p7e_vs_equal.py</code>、<code>p7f_final.py</code>、<code>p7g_placebo.py</code>、<code>p7_data.py</code>。原始数据 <code>out_tl/p7*.csv</code>。
</div>

</div>
<script>__ECH__</script>
<script>
var N=__NAV__,V=__VT__,P=__PL__,Y=__YR__,S=__SIG__;
var INK='#23262b',MUT='#8b9199',GRID='#eeeae3';
function mk(id,opt){var c=echarts.init(document.getElementById(id));c.setOption(opt);
  window.addEventListener('resize',function(){c.resize()});}

// 波动目标曲线
mk('c_vt',{
 grid:{l:56,r:38,t:24,b:44},
 tooltip:{trigger:'axis',backgroundColor:'rgba(255,255,255,.97)',borderColor:'#e2ddd5',
   textStyle:{color:INK,fontSize:11},
   formatter:function(p){
     var i=p[0].dataIndex,d=V[i];
     return '目标波动 '+(d.vt?d.vt+'%':'不设')+'<br>年化 '+d.ann.toFixed(2)+
       '%<br>回撤 '+d.dd.toFixed(2)+'%<br>Calmar '+d.calmar.toFixed(3);}},
 xAxis:{type:'value',name:'最大回撤 %',nameLocation:'middle',nameGap:26,
   nameTextStyle:{color:MUT,fontSize:10.5},
   axisLine:{show:false},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10,formatter:'{value}'},
   splitLine:{lineStyle:{color:GRID}},min:8,max:42},
 yAxis:{type:'value',name:'年化 %',nameTextStyle:{color:MUT,fontSize:10.5},
   axisLine:{show:false},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10},splitLine:{lineStyle:{color:GRID}},
   min:8,max:22},
 series:[
  {type:'line',data:V.map(function(d){return [Math.abs(d.dd),d.ann];}),
   symbol:'circle',symbolSize:9,lineStyle:{width:2,color:'#8c2f28'},
   itemStyle:{color:'#8c2f28'},
   label:{show:true,position:'top',fontSize:10,color:'#8c2f28',fontWeight:'bold',
     formatter:function(p){return V[p.dataIndex].vt?V[p.dataIndex].vt+'%':'满仓';},
     offset:[0,-2]},
   areaStyle:{color:'rgba(140,47,40,.05)'}}]
});

// 净值
mk('c_nav',{
 grid:{l:48,r:22,t:26,b:34},
 legend:{top:0,itemWidth:14,itemHeight:2,textStyle:{color:'#5b626b',fontSize:10.5},itemGap:13},
 tooltip:{trigger:'axis',backgroundColor:'rgba(255,255,255,.97)',borderColor:'#e2ddd5',
   textStyle:{color:INK,fontSize:11},axisPointer:{type:'line',lineStyle:{color:'#c9c4bb'}},
   valueFormatter:function(v){return v?Number(v).toFixed(2):'';}},
 xAxis:{type:'category',data:N.d,boundaryGap:false,
   axisLine:{lineStyle:{color:'#ddd8cf'}},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10,interval:Math.floor(N.d.length/7)}},
 yAxis:{type:'value',min:0.9,axisLine:{show:false},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10,formatter:function(v){return v.toFixed(1)}},
   splitLine:{lineStyle:{color:GRID}}},
 series:[
  {name:'510300',type:'line',data:N.HS300,symbol:'none',
   lineStyle:{width:1.4,color:'#b8b2a8'},itemStyle:{color:'#b8b2a8'}},
  {name:'等权池 VT20',type:'line',data:N.EQ20,symbol:'none',
   lineStyle:{width:1.4,color:'#7f8fa6'},itemStyle:{color:'#7f8fa6'}},
  {name:'动量 VT10',type:'line',data:N.VT10,symbol:'none',
   lineStyle:{width:1.5,color:'#2e7d5b'},itemStyle:{color:'#2e7d5b'}},
  {name:'动量 VT15',type:'line',data:N.VT15,symbol:'none',
   lineStyle:{width:1.7,color:'#c9a86a'},itemStyle:{color:'#c9a86a'}},
  {name:'动量 VT20',type:'line',data:N.VT20,symbol:'none',
   lineStyle:{width:2.3,color:'#8c2f28'},itemStyle:{color:'#8c2f28'},
   areaStyle:{color:'rgba(140,47,40,.05)'}}]
});

// 逐年
mk('c_year',{
 grid:{l:46,r:26,t:26,b:30},
 legend:{top:0,itemWidth:12,itemHeight:9,textStyle:{color:'#5b626b',fontSize:10.5},itemGap:14},
 tooltip:{trigger:'axis',backgroundColor:'rgba(255,255,255,.97)',borderColor:'#e2ddd5',
   textStyle:{color:INK,fontSize:11},axisPointer:{type:'shadow'},
   valueFormatter:function(v){return Number(v).toFixed(1)+'%';}},
 xAxis:{type:'category',data:Y.y,axisLine:{lineStyle:{color:'#ddd8cf'}},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10}},
 yAxis:{type:'value',axisLine:{show:false},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10,formatter:'{value}%'},splitLine:{lineStyle:{color:GRID}}},
 series:[
  {name:'动量 VT20',type:'bar',data:Y.VT20,barWidth:'26%',barGap:'12%',
   itemStyle:{color:'#8c2f28'}},
  {name:'等权池',type:'bar',data:Y.EQ20,barWidth:'26%',
   itemStyle:{color:'#c4c8ce'}},
  {name:'510300',type:'line',data:Y.HS300,symbol:'circle',symbolSize:4,
   lineStyle:{width:1.4,color:'#8a7a5c',type:'dashed'},itemStyle:{color:'#8a7a5c'},
   markLine:{silent:true,symbol:'none',data:[{yAxis:0,
     lineStyle:{color:'#b0b8c1',width:1}}],label:{show:false}}}]
});

// 安慰剂
mk('c_pl',{
 grid:{l:48,r:78,t:20,b:34},
 tooltip:{trigger:'item',backgroundColor:'rgba(255,255,255,.97)',borderColor:'#e2ddd5',
   textStyle:{color:INK,fontSize:11},
   formatter:function(p){return p.seriesName+'<br>年化 '+
     (p.value<0?'':'')+p.value+'% 区间';}},
 xAxis:{type:'category',
   data:P.bins.map(function(x){return x+'~'+(x+1);}).concat(['17~19']),
   axisLine:{lineStyle:{color:'#ddd8cf'}},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:9,interval:1,rotate:0}},
 yAxis:{type:'value',name:'次数',nameTextStyle:{color:MUT,fontSize:10},
   axisLine:{show:false},axisTick:{show:false},
   axisLabel:{color:MUT,fontSize:10},splitLine:{lineStyle:{color:GRID}}},
 series:[{name:'随机选 8 只',type:'bar',data:P.cnt.concat([0]),barWidth:'80%',
   itemStyle:{color:'#b8bfc7',borderRadius:[2,2,0,0]},
   markLine:{silent:true,symbol:'none',data:[
     {xAxis:Math.round(P.med)-1,lineStyle:{color:'#6b7280',type:'dashed',width:1.2},
      label:{formatter:'随机中位 '+P.med+'%',color:'#6b7280',fontSize:9.5,
        position:'insideMiddleTop',rotate:0,distance:2}},
     {xAxis:P.bins.length,lineStyle:{color:'#8c2f28',width:1.8},
      label:{formatter:'动量 '+P.real+'%',color:'#8c2f28',fontSize:10.5,
        fontWeight:'bold',position:'insideEndBottom',rotate:0,distance:6}}]}}]
});
</script></body></html>'''

HTML = (HTML.replace('__ECH__', ECHJS).replace('__NAV__', NAV)
        .replace('__VT__', VT).replace('__PL__', PL)
        .replace('__YR__', YR).replace('__SIG__', SIG))
Path('/workspace/regime_beta.html').write_text(HTML, encoding='utf-8')
print('written', len(HTML) // 1024, 'KB')
