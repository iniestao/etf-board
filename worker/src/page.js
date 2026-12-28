import { IDX_GROUPS } from './idx_data.js';
import { RESEARCH } from './research_data.js';
import { ALPHA_META } from './alpha_meta.js';
import { LAB } from './lab_data.js';
import { SEC_HIST } from './sec_hist.js';
import { MKT_HIST } from './mkt_hist.js';
import { STATE_HOLD } from './state_data.js';

// 注入到 HTML 里的紧凑映射：{ "沪深300": ["510300", ...], ... }
// 18KB 一次随页面下发，比再开一个 /api 接口划算——省一次 RTT，也省 Worker 的 CPU 配额。
// 注意 build.mjs 会把这个插值替换成实际 JSON 字面量，不能只靠模板字符串。
const IDX_JS = JSON.stringify(IDX_GROUPS);

// 因子研究的全部数据（101 个 IC、7 条回测、8 个入选组合），约 5KB。
// 同样在构建时固化，点开面板不需要额外请求。
const RESEARCH_JS = JSON.stringify(RESEARCH);

// 101 个因子的中文名、一句话解读和公式，约 20KB。
// 公式由 tools/gen_alpha_meta.py 从 alpha101.py 的 AST 生成，
// 所以页面上写的和实际在算的永远是同一份。
const ALPHA_META_JS = JSON.stringify(ALPHA_META);

// 第二批因子：468 个指数（同指数只留流动性最好的一只）、100 个新因子 + Alpha101 同池，
// 约 20KB。比上面那套大，主要是 201 行的两期统计和 90 个月末净值点。
const LAB_JS = JSON.stringify(LAB);

// 250 个交易日的板块占比（占本组行业格成交额），由 data/etf.db 的日线回算。
// 31KB：换一次「这条线在一年里走到什么位置」，值得。页面上只有今天，
// 而「今天 39%」和「今天 39%、一年 96 分位」是两个完全不同的判断。
const SEC_HIST_JS = JSON.stringify(SEC_HIST);

// 全 A 个股口径的 250 日集中度 / 宽度（EM2016 三级行业，244 个），18KB。
// 四象限用这份，不用 SEC_HIST——后者是 ETF 成交额口径，分母只有 18 个行业格，
// TOP3 天然占一半以上（58.7%），测的是「ETF 资金分布」不是「市场结构」。
const MKT_HIST_JS = JSON.stringify(MKT_HIST);

// 「国家队」持有名单：17 只 ETF + 报告期，约 1KB。半年报才更新一次，所以连同
// asOf 一起下发——页面上没有报告期，这个筛选就会被当成实时持仓。
const STATE_JSON = JSON.stringify(STATE_HOLD);

export const HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ETF 全市场盯盘</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2064%2064%22%3E%3Cdefs%3E%3ClinearGradient%20id%3D%22g%22%20gradientUnits%3D%22userSpaceOnUse%22%20x1%3D%2210%22%20y1%3D%220%22%20x2%3D%2254%22%20y2%3D%220%22%3E%3Cstop%20offset%3D%220%22%20stop-color%3D%22%23ff8a7a%22%2F%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23c62f34%22%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Crect%20x%3D%2210%22%20y%3D%2238%22%20width%3D%2212%22%20height%3D%2216%22%20rx%3D%223%22%20fill%3D%22url%28%23g%29%22%2F%3E%3Crect%20x%3D%2226%22%20y%3D%2226%22%20width%3D%2212%22%20height%3D%2228%22%20rx%3D%223%22%20fill%3D%22url%28%23g%29%22%2F%3E%3Crect%20x%3D%2242%22%20y%3D%2212%22%20width%3D%2212%22%20height%3D%2242%22%20rx%3D%223%22%20fill%3D%22url%28%23g%29%22%2F%3E%3C%2Fsvg%3E">
<!-- 主题要在样式表之前定下来：等 body 起来再切，白底会先闪一下。
     默认跟随系统，用户手动切过就按用户的选择走。 -->
<script>try{var _t=localStorage.getItem("etf_theme");if(_t==="dark"||(!_t&&matchMedia("(prefers-color-scheme: dark)").matches))document.documentElement.setAttribute("data-theme","dark")}catch(e){}</script>
<style>
:root{
/* 表面分三层：页面底、卡片白、卡内凹槽。凹槽用底色区分，不再套第二层边框
   ——原来衍生品区是 .sec > .futgrid > .mkbox(边框) > .tbl(边框) > table，
   三层白底三层灰线，眼睛分不出哪层是哪个。 */
--bg:#e8ebf1;--bg2:#ffffff;--surface:#ffffff;
--bg1:#f4f6fa;--bg3:#f4f6fa;--sunken:#f4f6fa;
/* 线分三档：卡片边、区块分界、图表网格。原来的 #e3e6eb 对白底只有 1.25:1，
   等于没画——111 处分隔线在多数屏上是消失的，这也是"看着平"的原因之一。 */
--line:#d8dde6;--line2:#c6cddb;--grid:#e6e9ef;--cardline:#e3e7ee;
/* 文本按 WCAG AA 反推，不是凭手感调灰。--txt3 原来 #939aa7 只有 2.77:1
   （bg3 上 2.47:1），却承担了 164 处小标题、注释、表头、坐标轴——
   10.5px 的字配 2.47:1 的灰，是整页"看着累"的第一成因。 */
--txt:#15181d;--txt1:#15181d;--txt2:#4b5565;--txt3:#667080;--axis:#667080;
/* 语义色一个语义只留一组：主色（数字）、ink（字）、bg（底）、line（边）。
   原来红有 #d93a3a/#c62f34/#b02a2a/#cf2f2f 四套，红底有五种，徽章体系四套并行。 */
--up:#c62f34;--up-ink:#b02a2a;--up-bg:#fdf2f2;--up-line:#f0d2d4;
--down:#0b7d55;--down-ink:#0a6b49;--down-bg:#eff8f3;--down-line:#c9e6d8;
--warn:#96600f;--warn-bg:#fdf6e8;--warn-line:#ecd9b3;
/* 数据状态点：只表达「这批数怎么来的」，不表达好坏，所以刻意避开涨红跌绿。
   青＝实时（几秒一刷）、蓝＝快照（一次抓取）、灰＝日频（收盘定住）、橙＝过期。 */
--st-live:#0d9488;--st-live-g:rgba(13,148,136,.16);--st-snap:#4a72a8;
--accent:#2563eb;--accent-ink:#1d4ed8;--accent-bg:#eef3fe;--accent-line:#c7d7f7;
/* 字号只留五档。原先 19 档、257 处声明，其中 10.5px 88 处、11.5px 81 处
   ——主次只差 1px，等于没有层级。 */
--fs-cap:10.5px;--fs-2xs:11.5px;--fs-xs:12.5px;--fs-sm:13.5px;--fs-md:15px;--fs-lg:21px;--fs-xl:30px;
--lh-tight:1.2;--lh-ui:1.4;--lh-body:1.55;--lh-read:1.7;
/* 字距按场合分三档，不再一处一个值。
   中文方块字本身齐边，字距只做「呼吸」不做「装饰」：
     小标签 +.3   —— 10.5/11.5px 的灰标签，撑开一点点才不至于糊成一块
     标题   +.25  —— 17px 的区块名，轻微张开，和右侧时点拉开层次
     大数字 -.5   —— 27/30px 的等宽数字，收紧才不会显得松散（小数点也更好对）
   负数只给数字用：等宽字体在大字号下字面偏宽，收 0.5px 后一列数字才立得住。 */
--ls-t:.3px;--ls-h:.25px;--ls-n:-.5px;
/* 圆角原来 2px 出现 73 次，视觉上等于直角，跟 Excel 截图没区别。
   抬到 8/14 以后卡片才有"一块板"的体积感。 */
--r-xs:5px;--r-sm:8px;--r-md:14px;--r-lg:16px;--r-card:12px;--r-pill:999px;
--s1:4px;--s2:6px;--s3:8px;--s4:12px;--s5:16px;--s6:24px;
--pad-card:10px 12px;--pad-dense:6px 8px;
/* 阴影只做「贴纸感」，悬浮才抬起。原来 20 多个卡片容器一个阴影都没有，
   彼此之间全靠 1px 灰线，所以看着像一张平铺的白纸。 */
--sh-1:0 1px 2px rgba(16,24,40,.05),0 2px 8px -3px rgba(16,24,40,.08);
--sh-2:0 2px 6px -1px rgba(16,24,40,.06),0 8px 24px -12px rgba(16,24,40,.16);
--sh-3:0 24px 64px -16px rgba(16,24,40,.28);
--mono:"SF Mono",Consolas,"Roboto Mono",Menlo,monospace;
--sans:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
/* ---------- 深色主题 ----------
   浅色是「白天在办公室看」的形态，深色是「晚上复盘、或者长时间盯盘」的形态。
   两套只换色板，不改任何布局和字号——所以切主题不会让任何一块错位。
   语义色在深色下必须整体提亮：--up 原来 #c62f34 放在 #14161b 上只有 2.1:1，
   红字会糊成一块砖；抬到 #e4636a 之后才回到 4.5:1 以上。
   深浅两套的 --up/--down 都保持"涨红跌绿"，跟 A 股习惯一致。 */
html[data-theme="dark"]{
--bg:#14161b;--bg2:#1c1f26;--surface:#1c1f26;--bg1:#23272f;--bg3:#23272f;--sunken:#23272f;
--line:#2d323d;--line2:#3b4250;--grid:#262a33;--cardline:#2d323d;
--txt:#e6e9ef;--txt1:#e6e9ef;--txt2:#a9b1c0;--txt3:#7e8798;--axis:#7e8798;
--up:#e4636a;--up-ink:#f08b90;--up-bg:#2b1e21;--up-line:#4d2f33;
--down:#34bf8d;--down-ink:#5cd6a7;--down-bg:#172a24;--down-line:#2b4b3e;
--warn:#d9a441;--warn-bg:#2a2418;--warn-line:#4a3f28;
--st-live:#3fd0c0;--st-live-g:rgba(63,208,192,.18);--st-snap:#7ea6de;
--accent:#5b8cf7;--accent-ink:#82a9ff;--accent-bg:#1b2337;--accent-line:#2f3d66;
--sh-1:0 1px 2px rgba(0,0,0,.45),0 2px 8px -3px rgba(0,0,0,.55);
--sh-2:0 2px 6px -1px rgba(0,0,0,.55),0 8px 24px -12px rgba(0,0,0,.75);
--sh-3:0 24px 64px -16px rgba(0,0,0,.75)}
/* 下面这些是历史遗留的硬编码浅色，深色下不改就是一块块白斑。
   新写样式请直接用变量，别再往这里塞。 */
html[data-theme="dark"] .secnav{background:var(--bg)}
html[data-theme="dark"] .secnav a.on{background:var(--bg2);border-color:var(--line2)}
html[data-theme="dark"] h1 .mk{background:linear-gradient(150deg,#3a2426,#2e1e20)}
html[data-theme="dark"] h1 .tag{background:#332326;color:#f08b90}
html[data-theme="dark"] h1 .tag b{color:#f39b9f}
html[data-theme="dark"] .dot{background:var(--bg1);border-color:var(--line)}
html[data-theme="dark"] #btnRs,html[data-theme="dark"] #btnHelp{background:var(--bg1)}
html[data-theme="dark"] .onfut span.up{background:#2b1e21;border-color:#4d2f33}
html[data-theme="dark"] .onfut span.down{background:#172a24;border-color:#2b4b3e}
html[data-theme="dark"] .ontrk{background:var(--bg1);border-color:var(--line)}
html[data-theme="dark"] thead th{background:var(--bg2);border-bottom-color:var(--line2)}
html[data-theme="dark"] tbody td{border-bottom-color:var(--grid)}
html[data-theme="dark"] tbody tr:hover td{background:#232833}
html[data-theme="dark"] .mtab.on{background:var(--accent-bg);border-color:var(--accent-line);color:var(--accent-ink)}
html[data-theme="dark"] .wbar{background:#262a33;box-shadow:inset 0 0 0 1px #2d323d}
html[data-theme="dark"] .posbar,html[data-theme="dark"] .hhbar{background:#2b303a}
html[data-theme="dark"] input,html[data-theme="dark"] select,html[data-theme="dark"] textarea{background:var(--bg1);color:var(--txt);border-color:var(--line)}
html[data-theme="dark"] .stalebar{background:#2a2418;border-color:#4a3f28;color:#d9a441}
html[data-theme="dark"] .stalebar.bad{background:#2b1e21;border-color:#4d2f33;color:#f08b90}
/* 徽章：浅色下是一块 0.96 明度的淡底，放到 #1c1f26 的卡片上就是一片白斑。
   按语义各给一档深底，文字同时提亮——深底配原来的 #b02a2a 只有 1.9:1，读不出来。 */
html[data-theme="dark"] .pm.hi,html[data-theme="dark"] .mtag.t-up,html[data-theme="dark"] .dtag.d4,
html[data-theme="dark"] .evt.lv2 .ek{background:#2b1e21;border-color:#4d2f33;color:#f08b90}
html[data-theme="dark"] .pm.lo,html[data-theme="dark"] .mtag.t-down,html[data-theme="dark"] .dtag.d1,
html[data-theme="dark"] .sthd .sttag.lo{background:#172a24;border-color:#2b4b3e;color:#5cd6a7}
html[data-theme="dark"] .pm.mid,html[data-theme="dark"] .mtag.t-warn,html[data-theme="dark"] .dtag.d2,
html[data-theme="dark"] .dtag.d3,html[data-theme="dark"] .sthd .sttag.hi{background:#2a2418;border-color:#4a3f28;color:#d9a441}
html[data-theme="dark"] .mtag.t-info,html[data-theme="dark"] .fq,html[data-theme="dark"] .t3,
html[data-theme="dark"] .ixb,html[data-theme="dark"] .scqtip .t3h{background:var(--bg1);border-color:var(--line);color:var(--txt3)}
html[data-theme="dark"] .tag.on,html[data-theme="dark"] .syn{background:var(--accent-bg);border-color:var(--accent-line);color:var(--accent-ink)}
html[data-theme="dark"] tr.hr:hover td,html[data-theme="dark"] tbody tr:hover,
html[data-theme="dark"] .spdrow:hover,html[data-theme="dark"] .hhrow:hover{background:#232833}
html[data-theme="dark"] .lbr>i{background:#39414f}
html[data-theme="dark"] .hhmore b:hover{background:var(--accent-bg)}
*{box-sizing:border-box;margin:0;padding:0}
body{background:var(--bg);color:var(--txt);font:13.5px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
font-variant-numeric:tabular-nums;padding:18px 22px 52px}
.wrap{max-width:1560px;margin:0 auto}
header{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:12px}
/* 标题：左边一个迷你柱线标识（三根递增柱），右边「ETF 盯盘」两段式——
   ETF 用等宽小字压成标识词，盯盘是主语。比原来「ETF 全市场盯盘」一大串
   平铺好读：一眼分得清「是什么」和「干什么」。
   红：页面底色是跌绿/涨红双色系统，标题取涨色（--up）才对得上「盯盘」这件
   事本身——蓝是通用 SaaS 味，跟行情没关系。 */
h1{display:flex;align-items:center;gap:10px;font-size:var(--fs-lg);font-weight:700;letter-spacing:-.2px}
h1 .mk{display:inline-flex;align-items:flex-end;gap:2px;width:27px;height:27px;padding:6px;
  box-sizing:border-box;background:linear-gradient(150deg,#fce4e4,#f9d2d2);border-radius:8px}
h1 .mk i{display:block;width:3px;border-radius:1px;background:var(--up)}
h1 .mk i:nth-child(1){height:5px;opacity:.4}
h1 .mk i:nth-child(2){height:9px;opacity:.7}
h1 .mk i:nth-child(3){height:14px}
/* 「盯盘」并进 ETF 这一格里，不再单独当大字号主词：两个词本来就是一个意思，
   拆成「小徽标 + 大字」会让人先读 ETF 再读盯盘，多一次停顿。 */
h1 .tag{display:inline-flex;align-items:center;gap:4px;font-family:var(--mono);
  font-size:var(--fs-2xs);font-weight:600;letter-spacing:1px;
  color:var(--up);background:#fbe6e6;border-radius:6px;padding:3px 8px 3px 7px}
/* 中文小字在同样的红下会比拉丁字母"显得"淡一档（笔画细、抗锯齿占比高），
   所以字号压到跟 ETF 一档、颜色深半格，两段看起来才是同一种红。 */
h1 .tag b{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
  font-size:var(--fs-xs);font-weight:700;letter-spacing:.5px;color:#cf2f2f}
h1 em{color:var(--txt3);font-weight:400;font-size:var(--fs-sm);font-style:normal;margin-left:2px;
  font-family:var(--mono);letter-spacing:var(--ls-t)}
.sp{flex:1}
.dot{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:20px;
background:var(--bg3);border:1px solid var(--line);font-size:var(--fs-xs);color:var(--txt2)}
.dot i{width:7px;height:7px;border-radius:50%;background:var(--txt3)}
.dot.up i{background:var(--down);box-shadow:0 0 0 3px rgba(14,154,97,.16)}
.dot.down i{background:var(--up);box-shadow:0 0 0 3px rgba(217,58,58,.16)}
.dot.down{color:var(--up)}
#btnTheme{padding:3px 11px;border-radius:20px;font-size:var(--fs-xs);color:var(--txt2);cursor:pointer;
display:inline-flex;align-items:center;gap:4px;background:var(--bg3);border:1px solid transparent;
user-select:none;-webkit-user-select:none}
#btnTheme:hover{color:var(--txt);border-color:var(--accent)}
/* 「深色」这两个字必须跟旁边「因子研究」「使用说明」是同一套字。原来给它
   挂了 --mono（等宽字体族）又小一号（11.5 vs 12.5）：中文在等宽字体里字面
   宽度不一样、笔画也发细，一排按钮里一眼看出它不是同一套。
   图标同理：<b> 默认 700 会让 ☾ 比汉字壮一档；字号写 em 不写 px，窄屏那档
   按钮整体降到 11.5，写死 13 就会让图标比旁边的字大一圈。 */
#btnTheme b{font-weight:400;font-size:1.04em;line-height:1;letter-spacing:0}
#btnTheme u{text-decoration:none;font-family:inherit;font-size:inherit;letter-spacing:0}
#btnRs,#btnHelp{padding:3px 11px;border-radius:20px;font-size:var(--fs-xs);color:var(--txt2);
display:inline-block;text-decoration:none;background:var(--bg3);border:1px solid transparent}
#btnHelp{margin-left:6px}
#btnRs:hover,#btnHelp:hover{color:var(--txt);border-color:var(--accent)}
/* 窄屏 header 是 wrap 的，两个按钮会把「使用说明」挤到第二行最左，看着像掉出来的 */
@media(max-width:560px){
  header{gap:8px}
  #btnRs,#btnHelp{font-size:var(--fs-2xs);padding:2px 8px}
  #btnTheme{font-size:var(--fs-2xs);padding:2px 9px}
  #btnHelp{margin-left:4px}
  h1 em{font-size:var(--fs-xs)}
  /* 秒级时钟在窄屏上把「使用说明」顶到第二行，而这一档屏幕上它本来也读不出
     什么信息（页面每 60 秒自己刷，盯着秒数看只会以为数据在跳）。整只收掉，
     时间改由各卡的「截至 xx:xx」交代。 */
  #clock{display:none}
}
/* 吸顶锚点导航：页面 7000px+，没有跳转每次找自选都要滚半天。
   top:0 吸顶（主页面 header 不吸顶，滚过就让它走）。
   原来这里是「0.92 透明度 + blur(8px) 毛玻璃」，底色本来就等于页面底色，
   磨出来的只有底下滚过去的内容——视觉上几乎看不出，代价却是每一帧都要
   把导航条背后的一大片重新取样、模糊一遍。滚动卡顿的第一嫌疑人。
   现在直接盖一块不透明的页面底色：同样的观感，零采样成本。
   --navH 由 JS 量出来，区块 scroll-margin-top 和表头 sticky 都引用它。 */
.secnav{position:sticky;top:0;z-index:6;display:flex;gap:2px;align-items:center;
  margin:-2px 0 10px;padding:4px 0;background:var(--bg);
  border-bottom:1px solid var(--line);
  /* 六项在 375px 上必然溢出，横滑比换行好：换行会把吸顶导航顶成两行，吃掉半屏 */
  overflow-x:auto;scrollbar-width:none;-webkit-overflow-scrolling:touch}
.secnav::-webkit-scrollbar{display:none}
.secnav a{font-size:var(--fs-sm);color:var(--txt2);padding:4px 14px;border-radius:6px;cursor:pointer;
  user-select:none;white-space:nowrap}
.secnav a:hover{color:var(--txt)}
.secnav a.on{background:var(--bg2);color:var(--txt);border:1px solid var(--line);padding:3px 13px;font-weight:600}
.sec[id],.oncard[id]{scroll-margin-top:var(--navH,42px)}
/* 板块地图头部的「全 A 成交额」（原「今日概况」统计卡 2026-12-21 删掉后挪来）：
   主数字放大加粗当量能主指标，标签与「较昨同刻」用小字，红涨绿跌由 .up/.down 给。 */
.smhead .aamt{display:inline-flex;align-items:baseline;gap:7px;flex-wrap:wrap}
.smhead .aamt .ak{font-size:var(--fs-xs);color:var(--txt2)}
.smhead .aamt .av{font-size:18px;font-weight:700;letter-spacing:-.4px;line-height:1.1;
  font-variant-numeric:tabular-nums;color:var(--txt)}
.smhead .aamt .av.up{color:var(--up)}
.smhead .aamt .av.down{color:var(--down)}
.smhead .aamt .as{font-size:var(--fs-xs);color:var(--txt2)}
.smhead .aamt .at{font-size:var(--fs-2xs);color:var(--txt3);white-space:nowrap}
/* 隔夜映射卡：美股收盘 + 外盘期货按「赛道」折算到 A 股 ETF。
   盘前打开页面第一眼要看的东西，所以放在页面最上面。
   涨红跌绿是 A 股习惯，美股数据进来也按这个上色——
   页面要迁就读者的眼睛，不是迁就数据源的习惯。 */
/* 头/体两段：卡片的 padding 拆成"头自己撑满 + 体留白"。
   原来整张卡共用 8px 12px 的 padding，标题和下面那排 pill 之间只有 5px，
   看着像一段连续的文字流，不像一张有表头的面板。现在头用负 margin 抵掉
   左右内边距、自己带 8/12/7 的内边距和一条底线，内容区从底线往下 7px 开始。
   和 .sechd 同一个骨架（底边线 + 左右 12px），只是不挂竖条——资讯条比章节低
   一级，加竖条反而把"隔夜"抬成和"短线情绪"同级。 */
.oncard{background:var(--bg2);border:1px solid var(--line);border-radius:var(--r-card);
  padding:0 12px 9px;margin-bottom:12px;font-size:var(--fs-sm)}
.onhd{display:flex;align-items:baseline;gap:8px;color:var(--txt2);
  margin:0 -12px 7px;padding:8px 12px 7px;border-bottom:1px solid var(--line)}
/* 窄屏上「隔夜」「收起」会被压成竖排两个字：.onhd 是 flex，中间那句说明
   很长，b 和 .ofold 没有收缩下限，一挤就按字断行。这两个词必须完整。 */
.onhd b{color:var(--txt1);font-size:var(--fs-sm);white-space:nowrap;flex:0 0 auto}
.onhd .n{font-size:var(--fs-xs);color:var(--txt3);min-width:0}
.onhd .ofold{margin-left:auto;cursor:pointer;color:var(--txt3);user-select:none;
white-space:nowrap;flex:0 0 auto}
.onfut{display:flex;gap:6px;flex-wrap:wrap}
/* 每个条目按自己的方向铺一层极淡底：隔夜卡原来是一排一模一样的灰 pill，
   只有末尾那三个数字有颜色，扫一眼分不出「昨晚是普跌还是分化」。整块上色后，
   一片淡绿就是普跌、红绿相间就是分化——不用读数字，形状先说话。
   底比文字淡两级，不跟数字抢；涨红跌绿仍按 A 股习惯。 */
.onfut span{background:var(--bg1);border:1px solid var(--line);border-radius:var(--r-sm);
  padding:3px 8px;font-size:var(--fs-xs);color:var(--txt2)}
.onfut span.up{background:#fbe8ea;border-color:#f0c9cc}
.onfut span.down{background:#e0f1e9;border-color:#bfdfd1}
/* 美债那条是异步补进来的：外层 #onBond 只是挂载点，不能自己占一个框，
   否则先出现一个空边框、再撑成两个框。display:contents 让它的子元素
   直接当 .onfut 的 flex item 参与排布。 */
.onfut #onBond{display:contents}
.onfut span i{font-style:normal;margin-left:4px;font-size:var(--fs-xs)}
.ontrks{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
.ontrk{cursor:pointer;border:1px solid var(--line);border-radius:5px;padding:3px 9px;
  background:var(--bg1);user-select:none;display:flex;gap:6px;align-items:baseline}
.ontrk b{font-weight:500;color:var(--txt1)}
.ontrk i{font-style:normal;font-size:var(--fs-xs)}
.ontrk.sel{border-color:var(--txt3)}
.ondet{margin-top:7px;padding:7px 10px;border-top:1px dashed var(--line);line-height:1.8}
.ondet .ot{color:var(--txt2);font-size:var(--fs-xs);letter-spacing:.3px}
.ondet .ous{display:flex;gap:5px 12px;flex-wrap:wrap;margin:3px 0 5px}
.ondet .ous span{white-space:nowrap}
.ondet .oetfs{display:flex;gap:5px 12px;flex-wrap:wrap}
.ondet .oetfs span{white-space:nowrap}
.ondet .mine{outline:1px solid currentColor;border-radius:3px;padding:0 3px}
/* 上游故障时的横幅：贴在卡片下面，一进页面就能看见。
   放在 footer 里等于没有——100 行的表格把 footer 顶到 4600px 之外。 */
.stalebar{margin:-2px 0 12px;padding:7px 10px;border-radius:6px;font-size:var(--fs-sm);line-height:1.5;
  background:#fff8e8;border:1px solid #f0dcb0;color:#8a5a00}
.stalebar.bad{background:#fdeeee;border-color:#f3c7c7;color:#b02a2a}
.card{background:var(--bg2);border:1px solid var(--line);border-radius:var(--r-card);padding:12px 14px}
.card .k{font-size:var(--fs-xs);color:var(--txt2);letter-spacing:.3px;margin-bottom:4px}
.card .v{font-size:var(--fs-xl);font-weight:600;font-family:var(--mono);line-height:1.25;
  letter-spacing:var(--ls-n)}
.card .v small{font-size:var(--fs-xs);font-weight:400;color:var(--txt3);margin-left:3px}
.card .s{font-size:var(--fs-2xs);color:var(--txt3);margin-top:2px}
/* ---------- 卡片外壳 ---------- */
.mkbox{background:var(--bg2);border:1px solid var(--line);border-radius:var(--r-card);padding:12px 14px}
.mtabs{display:flex;gap:5px;flex-wrap:wrap;margin-bottom:7px}
.mtab{font-size:var(--fs-xs);padding:2px 8px;border-radius:5px;border:1px solid var(--line);
  background:var(--bg3);color:var(--txt2);cursor:pointer;user-select:none;white-space:nowrap}
.mtab:hover{border-color:#c9d6ef}
.mtab.on{background:#eaf1ff;border-color:#b9cdf7;color:#1d4ed8;font-weight:600}
.mtab u{text-decoration:none;margin-left:5px;font-family:var(--mono);font-size:var(--fs-2xs);opacity:.7}
/* 分组间距 + 窄屏强制断行：桌面靠 margin 分出「股指 / ETF期权 / 口径」三段，
   手机上 11 个标签挤成随机三行读不出分组，改用 mbrk 主动换行 */
.mtab.grp{margin-left:10px}
/* ETF 期权组固定画当月（= 股指那边的「主力近月」），所以两个口径按钮都按不动：
   「30 天恒定」要同一天有两个到期月才能插值，历史上凑不齐；口径只有一个，藏掉按钮
   比留着让人反复点强。 */
.mtabs.etf .mtab[data-m]{display:none}
.mbrk{flex:0 0 0;height:0}
@media(max-width:820px){.mbrk{flex:0 0 100%}.mtab.grp{margin-left:0}}

/* 衍生品区块：五张卡，桌面两列、手机一列。
   「基差历史」占整行——曲线要横向空间，塞进半列会把 250 个点压成一团。 */
.futgrid{display:grid;grid-template-columns:1fr 1fr;gap:9px}
/* grid item 默认 min-width:auto，宽表的 min-content 会把列撑破，1320 视口下
   右边缘溢出 3px、整页多出一条横向滚动条。放开收缩，表格自己在框内横滚。 */
.futgrid>.mkbox{min-width:0}
.futgrid .wide{grid-column:1 / -1}
@media(max-width:1100px){.futgrid{grid-template-columns:1fr}.futgrid .wide{grid-column:auto}}
.futttl{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;margin-bottom:7px}
.futttl b{font-size:var(--fs-sm);font-weight:600;color:var(--txt);white-space:nowrap}
.futttl span{font-size:var(--fs-2xs);color:var(--txt3)}
/* 昨收基准掉了队时的强调色。只换颜色不换文案——「隔 2 个交易日」本身已经把事说清了，
   再加个感叹号反而像是页面坏了 */
.futttl span.lag{color:#a9660a}
.futgrp td{background:var(--bg3);font-size:var(--fs-xs);color:var(--txt2);font-weight:600;
padding:5px 9px!important;border-bottom:1px solid var(--line)}
.futgrp b{font-family:var(--mono);font-weight:600}
.futgh{display:flex;justify-content:space-between;align-items:baseline;gap:8px;min-width:0}
.futgh>span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fq{font-size:var(--fs-cap);padding:0 4px;border-radius:3px;background:#f4f6fa;border:1px solid var(--line);margin-left:4px;white-space:nowrap}
.tbl .nm + .code{margin-left:6px}
/* 期指的表格列多（合约/价格/涨跌/基差/基差率/年化/持仓），375px 一定放不下。
   这里放开横滑而不是砍列：砍掉哪一列都会有人要，「剩 11 天」和基差率是连着看的。 */
@media(max-width:900px){
  /* grid 项默认 min-width:auto，会被里面 400px 的表格反向撑破卡片：
     卡片 418px 塞进 354px 的列，结果是整页能横向平移 76px（2026-11-10 实测
     scrollX=76）。必须先把这个 min-width 放开，overflow-x:auto 才真的生效。 */
  #futSec .futgrid>div{min-width:0}
  #futSec .tbl{overflow-x:auto;-webkit-overflow-scrolling:touch}
  /* 横向滚动容器里的表头 sticky 会跟内容叠出重影（表头粘在左上角，行从下面穿过去），
     这几张表统共十几行，不需要吸顶。
     限定 :not(.hs)：加了 Δ基差率之后期指表变 8 列、手机上要滑 148px，得冻住
     「合约」列当锚点；而这条带 ID 的规则权重高过 .tbl.hs th:nth-child(1)，
     不排除掉就会冻了 td 冻不了 th，表头和内容错位。 */
  #futSec .tbl:not(.hs) thead th{position:static}
  #futSec table{min-width:400px}
}
/* 390 屏一行要塞 5 列，400px 的保底会让「基差率」留在屏幕外要滑一下才看得到，
   而这列恰恰是这张表最该被一眼看到的。压到 11px + 3px 内边距后 354px 正好放下 */
@media(max-width:560px){
  #futSec table{min-width:0}
  #futSec .tbl th,#futSec .tbl td{padding-left:3px;padding-right:3px;font-size:var(--fs-xs)}
  #futSec .tbl .nm{font-size:var(--fs-xs)}
  #futSec .tbl .code{font-size:var(--fs-cap)}
}
.futfoot{margin-top:7px;font-size:var(--fs-2xs);color:var(--txt3);line-height:1.7}
/* 基差图悬停：十字线要压住折线但不挡命中，光标给个 crosshair 提示「这里能读点」。
   touch-action:pan-y 让手机竖着滑还能滚页面，横着划才交给读点。 */
#futHistChart svg.fh{cursor:crosshair;touch-action:pan-y}
#futHistChart .fh-hov line{shape-rendering:crispEdges}
.quad{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.qcell{border:1px solid var(--line);border-radius:7px;padding:8px 10px;background:var(--bg)}
.qcell b{display:block;font-size:var(--fs-xs);color:var(--txt2);font-weight:500;margin-bottom:3px}
.qcell u{text-decoration:none;font-family:var(--mono);font-size:var(--fs-md);font-weight:600}
.qcell i{display:block;font-style:normal;font-size:var(--fs-cap);color:var(--txt3);margin-top:3px;
white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sechd .n.warn{color:#a9660a}
/* ---- 急涨急跌 ---- */
.spdgrid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.spdcol{min-width:0}
.spdcol + .spdcol{border-left:1px solid var(--line);padding-left:14px}
.spdcol:first-child{padding-right:14px}
.spdnone{padding:9px 0;color:var(--txt3);font-size:var(--fs-xs)}
.spdch{display:flex;align-items:center;gap:6px;font-size:var(--fs-2xs);color:var(--txt3);
  padding-bottom:5px;border-bottom:1px solid var(--line);margin-bottom:2px;letter-spacing:.3px}
.spdch b{font-weight:600;font-size:var(--fs-xs)}
.spdch b.up{color:var(--up)}.spdch b.dn{color:var(--down)}
/* 用 flex 而不是 grid：名称 + 走势线是「左边一块信息」，涨速和量比是
   「右边两个数」。网格会把走势线顶到栏宽的中段，两边各留一片空白，
   看着像中间缺了内容。 */
.spdrow{display:flex;gap:8px;align-items:center;padding:5px 0;
  border-bottom:1px dashed var(--line);cursor:pointer;font-size:var(--fs-sm)}
.spdrow:last-child{border-bottom:none}
.spdrow:hover{background:#f7f9fc}
.spdrow:hover .spdnm{color:#1d4ed8}
/* 给名字一个下限：不然「银行ETF华宝」和「沪深300ETF华泰柏瑞」两种长度
   会让走势线在每一行都往右挪一点，一列 spark 看着像锯齿。 */
/* 名字列给死宽度：名字长短不一时，走势线的左端会一行一行往右挪，
   一列 spark 参差错开，看着比数据本身还乱（这也是「比例怪」的一半原因）。
   死宽度 + 名字省略号，代码不缩——代码是拿来复制搜索的，比名字后半截有用。 */
.spdnm{flex:0 0 168px;display:flex;align-items:baseline;gap:4px;min-width:0;font-weight:500}
.spdnm .nmx{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.spdnm em{flex:0 0 auto;font-style:normal;font-size:var(--fs-2xs);color:var(--txt3);font-family:var(--mono)}
/* 走势线往右靠、紧贴两个数值：名字短的行中间留白，比「线飘在名字后面、
   数值孤零零在最右」稳。涨速/量比两个数成一组，才是「右块」。 */
.spk{display:block;flex:0 0 auto;margin-left:auto;overflow:visible}
.spdv{flex:0 0 56px;font-family:var(--mono);font-size:var(--fs-sm);
  text-align:right;font-weight:600}
.spdq{flex:0 0 40px;font-family:var(--mono);font-size:var(--fs-xs);text-align:right;color:var(--txt2)}
.spdq.hot{color:#a9660a;font-weight:600}
.spdnote{font-size:var(--fs-2xs);color:var(--txt3);margin-top:7px;padding-top:6px;
  border-top:1px solid var(--line);line-height:1.5}
/* 两列在 820 以下就放不下了：名字 168 + 走势线 + 56 + 40 + 间距 ≈ 352，
   而 768 屏上每列只有 327，最后那个量比会被挤出卡片外 13px——页面因此多出一条
   横向滚动条。760 断点只挡住了更窄的情况，761~820 这段一直漏着。
   这里先把列数降到 1，走势线留到 760 以下再隐藏（那时是没地方放，不是不够放）。 */
@media(max-width:820px){
  .spdgrid{grid-template-columns:1fr}
  .spdcol + .spdcol{border-left:none;border-top:1px solid var(--line);padding-left:0;padding-top:12px}
  .spdcol:first-child{padding-right:0}
}
@media(max-width:760px){
  .spdgrid{grid-template-columns:1fr;gap:10px}
  .spdcol + .spdcol{border-left:none;border-top:1px solid var(--line);padding-left:0;padding-top:12px}
  .spdcol:first-child{padding-right:0}
  /* 手机上挤不下走势线，让位给名字——名字被截成两三个字更伤 */
  .spdrow{gap:6px}
  .spdrow .spk{display:none}
  .spdnm{flex:1 1 auto;min-width:0}
  .spdv{flex:0 0 52px;font-size:var(--fs-xs)}
  .spdq{flex:0 0 36px;font-size:var(--fs-2xs)}
}

/* ---------- 今日变化 + 组合体检 ---------- */
.split{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);gap:9px;align-items:start}
@media(max-width:860px){.split{grid-template-columns:1fr}}
.evtbox,.portbox{background:var(--bg2);border:1px solid var(--line);border-radius:var(--r-card);padding:12px 14px}
.evt{display:flex;gap:9px;padding:7px 0;border-bottom:1px dashed var(--line)}
.evt:last-child{border-bottom:none;padding-bottom:1px}
.evt i{width:6px;height:6px;border-radius:50%;margin-top:6px;flex:0 0 auto;background:#c3c9d4}
.evt.lv3 i{background:var(--up)}
.evt.lv2 i{background:#e0a12a}
.evt.lv1 i{background:#9aa3b2}
.eb{min-width:0}
.eb b{font-size:var(--fs-sm);font-weight:600}
.eb .ek{margin-left:7px;font-size:var(--fs-2xs);color:var(--txt2);background:var(--bg3);
  border:1px solid var(--line);border-radius:4px;padding:0 5px;white-space:nowrap}
.evt.lv3 .ek{color:#b02a2a;background:#fdecee;border-color:#f3c7c7}
.evt.lv2 .ek{color:#a9660a;background:#fff6e5;border-color:#f0dcb4}
.es{font-size:var(--fs-xs);color:var(--txt2);margin-top:3px;line-height:1.55}
.eempty{padding:14px 2px 10px;font-size:var(--fs-sm);color:var(--txt2);line-height:1.7}
.eempty span{color:var(--txt3);font-size:var(--fs-xs)}
.prow{display:flex;gap:16px;margin-bottom:2px}
.pk{font-size:var(--fs-2xs);color:var(--txt3);margin-bottom:2px}
.pv{font-size:var(--fs-xl);font-weight:600;font-family:var(--mono);line-height:1.25;
  letter-spacing:var(--ls-n)}
.pv small{font-size:var(--fs-2xs);color:var(--txt3);font-weight:400;margin-left:2px}
.pnote{font-size:var(--fs-xs);color:var(--txt2);line-height:1.65;border-top:1px dashed var(--line);
  padding-top:8px;margin-top:9px}
.pnote b{color:var(--txt)}

/* ---------- 位置诊断 ---------- */
/* 这一栏是整页唯一「不是行情软件」的东西：行情软件给报价，这里给位置和量能。
   位置条用蓝色深浅而不是红绿——红绿在这页已经被涨跌占用，再用一次就乱了。 */
.dnote{font-size:var(--fs-xs);color:var(--txt3);margin:-1px 0 9px;line-height:1.6}
.dgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(272px,1fr));gap:9px}
@media(max-width:560px){.dgrid{grid-template-columns:1fr}}
.dcard{background:var(--bg2);border:1px solid var(--line);border-radius:var(--r-card);padding:11px 13px 12px;
  cursor:pointer;transition:border-color .15s,box-shadow .15s;display:flex;flex-direction:column}
.dcard:hover{border-color:#c9d6ef;box-shadow:0 3px 12px rgba(23,32,54,.1)}
.dcard.pend{opacity:.55}
.dtop{display:flex;align-items:baseline;gap:7px;margin-bottom:9px;min-width:0}
.dtop .dn{font-size:var(--fs-sm);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dtop .dc{font-family:var(--mono);font-size:var(--fs-xs);color:var(--txt3);flex:0 0 auto}
.dtag{margin-left:auto;font-size:var(--fs-xs);font-weight:600;padding:2px 7px;border-radius:5px;
  white-space:nowrap;flex:0 0 auto}
.dtag.d0{background:var(--bg1);color:var(--txt3);border:1px solid var(--line)}
.dtag.d1{background:#f2f8f5;color:#3a7a63;border:1px solid #dcebe3}
.dtag.d2{background:#fbf8f1;color:#8a6a3a;border:1px solid #eee4d0}
.dtag.d3{background:#fbf8f1;color:#8a6a3a;border:1px solid #eee4d0}
.dtag.d4{background:#fbf2f2;color:#a05055;border:1px solid #efdcde}
.posbar{position:relative;height:7px;border-radius:4px;background:var(--bg1);overflow:visible}
.posbar u{position:absolute;left:0;top:0;height:7px;border-radius:4px;
  background:linear-gradient(90deg,#c9dbff,#5c92ec)}
.posbar i{position:absolute;top:-2.5px;width:4px;height:12px;border-radius:2px;background:#1d4ed8;
  box-shadow:0 0 0 2px #fff,0 1px 3px rgba(20,26,40,.25);transform:translateX(-2px)}
.poslb{display:flex;align-items:baseline;justify-content:space-between;font-size:var(--fs-2xs);
  color:var(--txt3);font-family:var(--mono);margin-top:6px;letter-spacing:var(--ls-t)}
.poslb .pz{font-size:var(--fs-md);font-weight:600;color:var(--txt);font-family:var(--mono);line-height:1}
.poslb .pz em{font-style:normal;font-size:var(--fs-2xs);color:var(--txt3);font-weight:400;margin-left:5px;
  letter-spacing:var(--ls-t)}
.dchips{display:grid;grid-template-columns:1fr 1fr;gap:5px;margin-top:8px}
.dchip{font-size:var(--fs-2xs);color:var(--txt3);background:var(--bg3);border:1px solid var(--line);
  border-radius:5px;padding:2px 7px;font-family:var(--mono);white-space:nowrap;
  overflow:hidden;text-overflow:ellipsis}
.dchip b{color:var(--txt);font-weight:600;margin-left:2px}
.dchip b.up{color:var(--up)}.dchip b.down{color:var(--down)}
.dwhy{margin-top:auto;padding-top:7px;font-size:var(--fs-xs);color:var(--txt2);line-height:1.55}

.bar{display:flex;gap:6px;align-items:center;margin-bottom:10px;flex-wrap:wrap}
input,select,button{background:var(--bg2);color:var(--txt);border:1px solid var(--line);
border-radius:6px;padding:6px 10px;font-size:var(--fs-sm);font-family:inherit;outline:none}
input:focus,select:focus{border-color:var(--accent)}
input#q{width:180px}
button{cursor:pointer;transition:.15s}
button:hover{background:var(--bg3)}
button.pri{background:var(--accent-bg);border-color:var(--accent-line);color:var(--accent-ink)}
.tag{display:inline-block;padding:3px 10px;border-radius:5px;cursor:pointer;font-size:var(--fs-sm);
border:1px solid var(--line);background:var(--bg2);color:var(--txt2);transition:.15s;user-select:none}
.tag:hover{color:var(--txt)}
.tag.on{background:#eaf1ff;border-color:#b9cdf7;color:#1d4ed8}
.tag b{font-weight:400;opacity:.6;font-size:var(--fs-2xs);margin-left:3px}
/* 区块之间要能"断开"。原来 16px 间距 + 12.5px 标题 + 一排 10.5px 灰字，
   十二个区块连着往下排，看起来就是一张连续的白纸，找不到从哪开始读。 */
/* 一屏九个区块、四千多个节点、页面一万像素高：整页始终在渲染树里，
   滚到哪儿都要为重绘准备好整棵树。content-visibility:auto 让视口外的区块
   直接跳过布局与绘制，滚进来再算。
   4 倍 CPU 节流下实测：滚动帧间隔中位数 33ms → 16.7ms（30fps → 60fps）。
   contain-intrinsic-size 必须给——不给的话未渲染区块高度按 0 算，滚动条会
   一边滚一边变长。这里用的是写死的长度而不是 auto 关键字：auto 会优先用
   「上次渲染时记住的高度」，而首帧那个高度是残缺的，之后一直拿它算，
   整页反而比真实值矮一千多像素。写死长度里放的是 cvSync() 量到的真实高度。 */
.sec{margin-bottom:30px}
/* 跳过渲染只在量完真实高度之后才打开（body.cvon），否则一上来按 720px 估，
   九个区块能差出两三千像素，滚动条会一边滚一边变长。 */
body.cvon .sec{content-visibility:auto;contain-intrinsic-size:720px}
/* 章节头：十二个区块原来是十二行「标题 + 灰字」，长得一样、之间只隔二十
   几像素白，滚起来像一份没分节的表格。加一根左侧竖条 + 一条通到底的细分隔，
   区块才有"开头"这个动作。竖条用墨色不用红——红是涨跌的信号色，十二根红条
   会把信号稀释成装饰。 */
.sechd{display:flex;align-items:center;gap:10px;margin-bottom:14px;padding:0 0 9px 11px;
  position:relative;font-size:var(--fs-xs);color:var(--txt2);border-bottom:1px solid var(--line)}
.sechd::before{content:'';position:absolute;left:0;top:3px;width:4px;height:17px;
  border-radius:2px;background:linear-gradient(180deg,#c62f34,#e8794a)}
.sechd b{color:var(--txt);font-size:17px;font-weight:700;white-space:nowrap;flex:0 0 auto;
letter-spacing:var(--ls-h)}
.sechd .n{color:var(--txt3);font-size:var(--fs-2xs);min-width:0;overflow:hidden;text-overflow:ellipsis}
/* 「重算 / 刷新」原来在 CSS 里一条规则都没有，长得跟正文灰字一样，
   六个区块上都有、没一个看得出能点。补成最低限度的按钮样子。 */
.sync{cursor:pointer;font-size:var(--fs-2xs);color:var(--txt3);padding:2px 8px;
border:1px solid var(--line);border-radius:var(--r-sm);background:var(--surface);
user-select:none;transition:background .15s,border-color .15s,color .15s}
.sync:hover{color:var(--accent-ink);border-color:var(--accent-line);background:var(--accent-bg)}
.sync:active{transform:translateY(.5px)}
/* ---------- 数据状态槽 ----------
   时点原来跟在标题后面一起流动，位置随标题长短漂移：一屏十二个区块，时点落在
   十二个不同横坐标上，扫视时找不到"哪里写了时间"。现在标题后只留业务量
   （「17 只」「有行情 15 只」），时点单独立成一个靠右的槽，停在每张卡的同一条
   竖线上（具体靠 margin-left:auto 怎么分配，见下面「有按钮的卡」那段）。
   槽内两件东西：一个 6px 的状态点，一段「截至 … · 算于 …」。
   点色不用涨红跌绿——那两个色是行情方向，借来当状态灯会互相干扰：
     青  实时（几秒到几十秒一刷，自选/涨速/期货）
     蓝  快照（一分钟或一次抓取的整份数据）
     灰  日频（收盘就定住，情绪/诊断/收盘榜）
     橙  过期（盘中该动却没动，或上游明确 stale）
   呼吸动画只给实时，且被上面的 prefers-reduced-motion 块统一压停。 */
.stm{margin-left:auto;display:inline-flex;align-items:center;gap:6px;flex:0 0 auto;
  font-size:var(--fs-2xs);color:var(--txt3);white-space:nowrap}
.stm .stdot{width:6px;height:6px;border-radius:50%;background:var(--txt3);opacity:.7;
  flex:0 0 auto;transition:background .3s,box-shadow .3s,opacity .3s}
.stm[data-k="live"] .stdot{background:var(--st-live);opacity:1;
  box-shadow:0 0 0 2px var(--st-live-g);animation:stpulse 2.6s ease-in-out infinite}
.stm[data-k="snap"] .stdot{background:var(--st-snap);opacity:.85}
.stm[data-k="daily"] .stdot{background:var(--txt3);opacity:.6}
.stm.stale .stdot{background:var(--warn);opacity:1;box-shadow:0 0 0 2px var(--warn-line);
  animation:none}
.stm.stale .tsm{color:var(--warn)}
/* 尺寸收到 6px 后再缩就看不见了，呼吸只改外圈，不动元素本身——动尺寸会让
   整行文字跟着抖。 */
@keyframes stpulse{0%,100%{box-shadow:0 0 0 2px var(--st-live-g)}
50%{box-shadow:0 0 0 5px rgba(13,148,136,0)}}
.stm .tsm{white-space:nowrap;font-variant-numeric:tabular-nums}
/* 资讯条（.onhd）也挂同一个槽，但它的「收起」原来靠 margin-left:auto 顶到右边，
   现在 auto 归槽，「收起」退回普通排布。 */
.onhd .stm{margin-left:auto;font-size:var(--fs-xs)}
.onhd .ofold{margin-left:0}
/* 有「重算 / 刷新 / 导入导出」的卡：auto 归按钮，按钮吃光空白后槽紧跟在它右边，
   这样十二个区块的槽都停在同一条竖线上。没有按钮的卡（今日变化、
   全市场清单）仍是槽自己吃 auto。
   用 :has 而不是给按钮一律加 margin-left:auto——后者会让无按钮的卡把槽留在左边。
   不支持 :has 的浏览器回落到「槽在按钮左侧」，只是右边缘差几十像素，不影响读。 */
.sechd:has(>.sync) .stm,.sechd:has(>.io) .stm{margin-left:0}
.sechd:has(>.sync) >.sync,.sechd:has(>.io) >.io{margin-left:auto}
/* 700 以下允许章节头折成两行：标题 19px + 业务量 + 槽，390px 屏一行装不下，
   硬挤会把「全市场异动」压成竖排。折行后槽仍贴第一行右端。 */
@media (max-width:700px){
  .sechd{flex-wrap:wrap;row-gap:5px}
  .stm{font-size:var(--fs-cap)}
}
/* 手机竖屏再让一步：业务量（「7/7 只已诊断 · 2 只低位放量…」）经常比标题还长，
   挤在同一行会把槽顶到第二行、第一行只剩半句灰字。让它整条折到下面独占一行，
   第一行固定是「标题 + 时点 + 按钮」，时点始终贴在标题右端。 */
@media (max-width:560px){
  .sechd .n{order:3;flex:1 1 100%;white-space:normal}
  /* 业务量为空（短线情绪、板块地图、盘中衍生品）时不留一行 5px 的空隙 */
  .sechd .n:empty{display:none}
}
/* overflow 用 clip 不用 hidden：hidden 会把 .tbl 变成滚动容器，theadd 的
   sticky 就地失效（表头吸顶不出来）；clip 同样裁掉圆角外的内容但不建立滚动盒。 */
.tbl{background:var(--bg2);border:1px solid var(--line);border-radius:var(--r-card);overflow:clip}
table{width:100%;border-collapse:collapse}
/* 表头不做"色块"，只做"标签"：灰底去掉，改字重 600 + 字距 .5px 立住，
   下面一条细线交代列的范围。原来一块浅灰底 + 11.5px 常规字，跟数据行
   抢，一屏十张表就是十条灰带。 */
thead th{background:var(--bg2);font-size:var(--fs-cap);font-weight:600;color:var(--txt3);
letter-spacing:.5px;padding:9px;text-align:right;white-space:nowrap;
border-bottom:1px solid var(--line2);cursor:pointer;user-select:none}
/* 表头吸顶：榜单 100 行、自选表滚过去之后列名还在。top 对齐锚点导航下缘，
   背景色要实（不能透），否则行文字会从表头底下透出来。 */
.tbl thead th{position:sticky;top:var(--navH,42px);z-index:3}
/* 窄屏横滑：自选表常显 10 列、清单 11 列，390px 屏上按比例压缩到每列 39px 会挤成
   一条竖线，所以此前是裁掉——溢价率/IOPV/成交额/换手直接看不见，也没提示还有内容。
   改成 overflow-x:auto 让整表左右滑动，信息一条不少。
   代价：容器一旦成为滚动盒，thead 的 sticky top 就相对这个盒子而非视口，吸顶永久失效
   （盒子高度等于内容高度，永远到不了触发位置）。所以这里顺手改回 static，别留无效声明。
   隐藏列同时恢复：它们不再挤压常显宽度，而是躺在滑动方向的后半段。 */
@media(max-width:820px){
  .tbl{overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;overscroll-behavior-x:contain}
  /* top 必须一起清掉：只改 position 的话，下面冻结列把 position 改回 sticky 的瞬间
     top:42px 会复活，整个表头被往下推一行——看起来像 thead 裂成了两行。 */
  .tbl thead th{position:static;top:auto}
  .tbl th.hide-sm,.tbl td.hide-sm{display:table-cell}
  /* 移动端系统滚动条默认不出现，给一条 4px 的细条提示「右边还有」 */
  .tbl::-webkit-scrollbar{height:4px}
  .tbl::-webkit-scrollbar-track{background:transparent}
  .tbl::-webkit-scrollbar-thumb{background:#c9ced8;border-radius:2px}
  /* 名称整块冻结太占地方（175px 差不多是半屏），窄屏给它一个上限、超出用省略号。
     包一层 span 才截得动：td 上的 max-width 在 table-layout:auto 下会被内容顶开。
     96px 大致是「沪深300ETF」六个字的量——认标的够用，又不至于把右边可视区
     压到只剩一列（冻结多宽，滑到底就有多宽的内容被自己挡住）。 */
  .tbl.hs .nmx{display:block;max-width:96px;overflow:hidden;text-overflow:ellipsis}
  /* 「×30 同指数」徽章让出位置：它挤在名称后面会被省略号吃掉，还白占 35px 冻结宽度。
     点它还开同指数列表，露一半更糟，干脆收掉——手机上认标的靠名称+代码够了。 */
  .tbl.hs .ixb{display:none}
  .tbl.hs td:nth-child(1),.tbl.hs th:nth-child(1){padding-left:8px;padding-right:3px}
  /* 滑到「成交额/换手」那一段，整屏都是裸数字，认不出是哪只。把「代码+名称」
     钉在左边当锚点。第二列的 left 必须是第一列实宽，「代码」和「合约」宽度不同，
     写死会错位，所以由 markHS() 逐表量。只对真溢出的表加 .hs——窄表不该平白
     多一条投影。 */
  .tbl.hs td:nth-child(1),.tbl.hs th:nth-child(1){position:sticky;left:0;z-index:2}
  .tbl.hs td:nth-child(2),.tbl.hs th:nth-child(2){position:sticky;left:var(--w1,80px);z-index:2}
  .tbl.hs td:nth-child(1),.tbl.hs td:nth-child(2){background:var(--bg2)}
  .tbl.hs th:nth-child(1),.tbl.hs th:nth-child(2){background:var(--bg3);z-index:4}
  .tbl.hs tr:hover td:nth-child(1),.tbl.hs tr:hover td:nth-child(2){background:#f7f9fd}
  /* 分隔线只在滑出去之后出现（.shr 由 scroll 事件加）。首屏没滑动时多一条竖线，
     整张表看着像多了个框，反而脏。有了它，被切一半的列名才读成「滚出去了」而不是
     「字被裁坏了」。 */
  .tbl.hs.shr td:nth-child(2),.tbl.hs.shr th:nth-child(2){border-right:1px solid var(--line);
    box-shadow:8px 0 10px -8px rgba(16,24,40,.32)}
  /* 提示条：没有它，横滑等于把「被裁掉」换成了「看不见还有」。只在真溢出时由 JS 插入 */
  .hstip{margin:6px 0 0;font-size:var(--fs-xs);color:var(--txt3);text-align:right}
}
thead th:hover{color:var(--txt)}
thead th.l{text-align:left}
thead th.ctr{text-align:center}
thead th.on{color:var(--accent)}
/* 排序指示：箭头放在标题**前面**，用 ::before 而不是 ::after。
   「申赎」表头里那句「11-11」是 display:block 的小字，::after 会掉到第三行去。 */
thead th[data-sk].son{color:var(--accent)}
thead th[data-sk].son::before{content:'▼';margin-right:0;font-size:var(--fs-cap);opacity:.8}
thead th[data-sk].son.asc::before{content:'▲'}
/* 展开某指数时，标出哪只是代表标的（成交额最大的那只） */
tbody tr.rep td:first-child{box-shadow:inset 3px 0 0 var(--accent)}
tbody td{padding:6px 10px;text-align:right;border-bottom:1px solid var(--grid);
font-family:var(--mono);font-size:var(--fs-sm);white-space:nowrap}
/* 一张表里只有第一列是"人读"的，其余都是给眼睛扫的。给名称一档字重，
   扫的时候能顺着左边界走，不用每行重新找起点。 */
tbody td:first-child{font-weight:500;color:var(--txt)}
tbody tr:hover{background:#f7f9fd}
tbody tr:last-child td{border-bottom:none}
td.l{text-align:left;font-family:inherit}
td.ctr{text-align:center}
.code{color:var(--txt3);font-size:var(--fs-xs)}
.nm{font-weight:500}
.up{color:var(--up)}.down{color:var(--down)}.flat{color:var(--txt3)}
.pm{display:inline-block;padding:1px 7px;border-radius:4px;font-size:var(--fs-xs);font-weight:600;min-width:56px}
.pm.hi{background:#fbf2f2;color:#a8454a;border:1px solid #efdcde}
.pm.mid{background:#fbf8f1;color:#8a6a3a;border:1px solid #eee4d0}
.pm.lo{background:#f2f8f5;color:#3a7a63;border:1px solid #dcebe3}
.pm.na{background:transparent;color:var(--txt3);border:none;font-weight:400}
.act{color:var(--txt3);cursor:pointer;font-size:var(--fs-md);padding:1px 6px;border-radius:4px}
.act:hover{color:var(--accent);background:#eaf1ff}
.act.del:hover{color:var(--up);background:#fdeeee}
.ixb{display:inline-block;margin-left:5px;padding:0 5px;border-radius:3px;font-size:var(--fs-2xs);
font-weight:500;color:var(--txt3);background:#f0f2f5;border:1px solid var(--line);
vertical-align:1px;cursor:default}
.ixb.mx{color:#2563eb;background:#eaf1ff;border-color:#c9dbff}
.syn{display:inline-block;margin-left:6px;padding:0 5px;border-radius:3px;font-size:var(--fs-2xs);
color:#2563eb;background:#eaf1ff;border:1px solid #c9dbff;vertical-align:1px;font-weight:500}
tr.hr{cursor:pointer}
tr.hr:hover td{background:#f7f9fd}
@keyframes fu{0%{background:#ffe3e3}100%{background:transparent}}
@keyframes fd{0%{background:#d9f5ea}100%{background:transparent}}
.fu{animation:fu .7s ease-out}.fd{animation:fd .7s ease-out}
.err{color:var(--up)}
.empty{padding:20px;text-align:center;color:var(--txt3);font-size:var(--fs-sm)}
/* 现货整批缺失时压在期指表顶部的一行说明。左对齐、贴着表格，不要做成居中的空态——
   表本身是有内容的，缺的只是基差那三列。 */
.futnospot{padding:2px 0 8px;color:var(--txt3);font-size:var(--fs-xs);line-height:1.7}
/* 清单的加载态与失败态。
   为什么单独做：清单是整页最后一块、也是最高的一块，首屏拉全市场要等上游
   （冷启动现场拉两个源要十几二十秒）。原来这里只有一行 12.5px 灰字「加载中…」，
   失败时也只有一行小字，视觉上跟「表格空了」没区别——看着像数据没了。
   现在给足占位：加载三个跳动的点，失败写明原因并给一个能点的重试。 */
.lskel,.lerr{padding:34px 20px;text-align:center;font-size:var(--fs-sm);color:var(--txt3);line-height:1.8}
.lskel i{display:inline-block;width:5px;height:5px;border-radius:50%;background:var(--accent);
  margin:0 3px;vertical-align:middle;animation:ldot 1.2s infinite}
.lskel i:nth-child(2){animation-delay:.15s}
.lskel i:nth-child(3){animation-delay:.3s}
.lskel span{display:block;margin-top:6px}
@keyframes ldot{0%,80%,100%{opacity:.18}40%{opacity:1}}
.lerr b{display:block;font-size:var(--fs-sm);font-weight:600;color:var(--txt);margin-bottom:4px}
.lerr span{display:block;font-size:var(--fs-xs);opacity:.72;margin-bottom:11px;word-break:break-all}
.lerr button{font:inherit;font-size:var(--fs-sm);padding:5px 15px;border-radius:7px;border:1px solid var(--line);
  background:var(--bg2);color:var(--txt);cursor:pointer}
.lerr button:hover{background:var(--bg3)}
/* 「今日变化」两格的空态不是错误也不是加载，只是一句话——按正文排版收紧行高，
   不再占一大块空白。 */
.evtbox .empty,.portbox .empty{padding:6px 2px;text-align:left;line-height:1.7}
#toast{position:fixed;bottom:22px;left:50%;transform:translateX(-50%);background:var(--bg2);border:1px solid var(--line);box-shadow:var(--sh-2);
border:1px solid var(--line);padding:8px 16px;border-radius:6px;font-size:var(--fs-sm);opacity:0;
transition:.25s;pointer-events:none;z-index:9}
#toast.show{opacity:1}
@media(max-width:820px){.hide-sm{display:none}}
/* 「主要贡献」列到中等屏就收掉：自选表本来就有 14 列，1280 以下再加一列会把
   成交额和换手挤成一坨，反而更难读 */
@media(max-width:1280px){.hide-md{display:none}}
/* 「主要贡献」是本表唯一的文字列，也是唯一会被挤到越界的列。
   table 是 width:100% + 自动列宽：页面稍微挤一点（Windows 125% 缩放下
   1440 的屏只有 1536 CSS px，14 列一合计就超了），浏览器会按比例压缩每一列，
   而这一格是 nowrap，压缩后文字不换行也不裁剪，直接压到右边的「涨跌」数字上
   —— 看起来像两列叠在一起。
   修法分两层：这里负责「压缩时裁掉并出省略号」，渲染侧把内容包一层 .t3w
   （td 上直接写 text-overflow 在部分浏览器不生效，得有块级子元素接着）。
   不改成定宽：宽屏下 353px 正好装三只，定死 250px 反而白丢一档信息。 */
.t3cell{white-space:nowrap;text-align:left;overflow:hidden}
.t3cell .t3w{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* 三只成分压成一串小标签。用底色块而不是纯文字：三行名字连在一起时，
   靠颜色块才分得清哪一段是名称、哪一段是贡献数字 */
.t3{display:inline-block;padding:0 4px;margin-right:3px;border-radius:3px;
  background:#f3f6fb;font-size:var(--fs-2xs);line-height:17px;color:var(--txt2);
  font-family:var(--sans);font-weight:500}
.t3 em{font-style:normal;font-family:var(--mono);margin-left:3px;font-weight:600}
.t3.up em{color:var(--up)}
.t3.dn em{color:var(--down)}
.t3ph{color:var(--txt3);font-size:var(--fs-xs);font-family:var(--mono)}

/* ---------- 历史 K 线面板 ---------- */
#histMask{position:fixed;inset:0;background:rgba(23,28,38,.42);z-index:60;display:none;
align-items:center;justify-content:center;padding:18px}
#histMask.on{display:flex}
/* 从「异动抽屉」里点开的 K 线要压在抽屉上面（抽屉是 998）。只在那个入口加
   这个 class：其他入口保持 60，不然它会盖住份额/指数那些弹层。 */
#histMask.overEv{z-index:1001}
.hpanel{background:var(--bg2);border:1px solid var(--line);border-radius:10px;width:100%;min-width:0;
max-width:1060px;max-height:94vh;display:flex;flex-direction:column;overflow:hidden;
box-shadow:0 8px 28px rgba(23,32,54,.16)}
.hhd{display:flex;align-items:center;gap:10px;padding:11px 14px;border-bottom:1px solid var(--line);flex-wrap:wrap}
.hhd .nm{font-size:var(--fs-md);font-weight:600}
.hhd .cd{font-family:var(--mono);font-size:var(--fs-sm);color:var(--txt3)}
.hhd .px{font-family:var(--mono);font-size:var(--fs-lg);font-weight:600;margin-left:4px;
  letter-spacing:var(--ls-n)}
.hhd .ch{font-family:var(--mono);font-size:var(--fs-sm)}
.htabs{display:flex;gap:3px;margin-left:6px}
/* 分时 / K线 切换：做成独立分段控件，和右边周期条分开——
   两者语义不同（一个是「看什么」，一个是「看多长」），混在一排会读错 */
.hmodes{display:flex;gap:2px;background:var(--bg3);border:1px solid var(--line);
border-radius:6px;padding:2px;margin-left:auto}
.hmodes b{padding:2px 10px;border-radius:4px;font-size:var(--fs-xs);font-weight:400;
color:var(--txt2);cursor:pointer;user-select:none}
.hmodes b:hover{color:var(--txt)}
.hmodes b.on{background:var(--bg2);color:var(--txt);font-weight:600;box-shadow:0 3px 12px rgba(23,32,54,.1)}
.hmodes b[data-m="min"].on{color:var(--accent)}
.htabs span{padding:3px 9px;border-radius:5px;font-size:var(--fs-xs);color:var(--txt2);
cursor:pointer;border:1px solid transparent;user-select:none}
.htabs span:hover{color:var(--txt)}
.htabs span.on{background:var(--bg3);border-color:var(--line);color:var(--txt)}
.hx{width:26px;height:26px;border-radius:6px;border:1px solid var(--line);background:transparent;
color:var(--txt2);cursor:pointer;font-size:var(--fs-md);line-height:1;padding:0}
.hx:hover{color:var(--txt);background:var(--bg3)}
#histCv{display:block;width:100%;height:clamp(300px,62vh,430px);flex:0 0 auto;cursor:crosshair;min-width:0;max-width:100%}
/* ---- 估值分位 ----
   三档分位各一条刻度尺：底下的渐变条代表「这只指数的历史估值区间」，
   指针落在当前分位。只给数字不行——「62.7%」单独看没有参照，落在尺子上
   才有「偏贵还是偏便宜」的直觉。
   渐变用红黄绿，是「贵/便宜」的语义，和涨跌红绿无关，所以不加箭头也不标涨跌。 */
.hval{display:none;flex:0 1 auto;min-height:0;overflow:auto;padding:2px 14px 14px}
.hval.on{display:block}
.hvalhd{font-size:var(--fs-xs);color:var(--txt3);padding:8px 0 0;line-height:1.6}
.hvalhd b{color:var(--txt1);font-weight:600;font-size:var(--fs-sm)}
.hvalhd .vsrc{display:inline-block;padding:0 5px;border:1px solid var(--line);border-radius:4px;
  color:var(--txt2);font-size:var(--fs-2xs);line-height:1.5;vertical-align:1px}
.hvalbars{display:flex;gap:10px;flex-wrap:wrap;margin:10px 0 4px}
.vbar{flex:1 1 190px;min-width:160px;border:1px solid var(--line);border-radius:8px;padding:9px 11px 10px;cursor:help}
.vbar .vt{display:flex;align-items:baseline;gap:6px;margin-bottom:8px}
.vbar .vt b{font-size:var(--fs-xs);color:var(--txt2);font-weight:500}
.vbar .vt .vv{font-family:var(--mono);font-size:var(--fs-lg);font-weight:600;margin-left:auto;letter-spacing:var(--ls-n)}
.vbar .vs{position:relative;height:6px;border-radius:3px;
  background:linear-gradient(90deg,#39a86b 0%,#8fb84f 26%,#dcb43c 50%,#dd8b3c 74%,#d05252 100%)}
.vbar .vs i{position:absolute;top:50%;width:2px;height:15px;margin-left:-1px;border-radius:1px;
  background:var(--txt);transform:translateY(-50%);box-shadow:0 0 0 2px var(--bg2)}
.vbar .vn{font-size:var(--fs-2xs);color:var(--txt3);margin-top:7px}
#valCv{display:block;width:100%;height:230px;margin:6px 0 0;min-width:0;max-width:100%;cursor:crosshair}
.hvalnote{font-size:var(--fs-2xs);color:var(--txt3);line-height:1.7;margin-top:8px}
.hvalnote b{color:var(--txt2);font-weight:500}
/* 副图 / 叠加选择条：一行 chip，切换只重绘画布，不重新拉数据 */
.hsbar{display:flex;align-items:center;gap:4px;padding:8px 14px 2px;flex-wrap:wrap}
.hsbar .lb{font-size:var(--fs-2xs);color:var(--txt3);margin-right:2px}
.hsbar .lb+.sg+.lb{margin-left:8px}
.hsbar .sg{display:flex;gap:3px;flex-wrap:wrap;min-width:0}
.hsbar b{padding:2px 7px;border:1px solid var(--line);border-radius:5px;font-size:var(--fs-xs);
font-family:var(--mono);font-weight:400;color:var(--txt2);cursor:pointer;user-select:none}
.hsbar b:hover{color:var(--txt)}
.hsbar b.on{background:var(--bg3);color:var(--txt);border-color:#c9d6ef}

/* ---- 成分穿透 ----
   一行 = 一只成分：权重、今日涨跌、贡献（权重×涨跌），中间一条以中线为 0 的
   双向条。条不是为了好看：0.02 个百分点的贡献和 0.4 个用数字看只差一个字，
   用长度看是一眼。条按当前表里最大 |贡献| 归一，所以每次打开尺度会变——
   换来的是小票也能看见，代价是不能跨股票比长度。 */
/* 高度必须自己封顶：flex-basis:0 在高度 auto 的父容器里算不出剩余空间，
   面板会塌成只剩标题栏；不封顶则 30 行把底部的合计挤出屏幕。 */
.hhold{display:none;flex:0 1 auto;max-height:calc(94vh - 132px);overflow-y:auto;padding:0 14px}
.hhold.on{display:block}
.hholdhd{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;
  font-size:var(--fs-2xs);color:var(--txt3);padding:8px 0 7px;border-bottom:1px solid var(--line);
  position:sticky;top:0;background:var(--bg2);z-index:2}
.hholdhd b{color:var(--txt);font-weight:600}
.hcollapse{font-style:normal;cursor:pointer;color:#2f6fd0;border-bottom:1px dashed #9dbbeb}
.hhrow{display:grid;grid-template-columns:minmax(0,220px) 62px 66px minmax(70px,1fr) 62px;
  gap:10px;align-items:center;padding:5px 0;border-bottom:1px dashed var(--line);font-size:var(--fs-sm)}
.hhrow:hover{background:#f7f9fc}
/* 能点开的成分行（A 股）：指针 + 轻微高亮，明确「这里可以钻进去」 */
.hhrow.ptr{cursor:pointer}
.hhrow.ptr:hover{background:#eef3fb}
.hhrow.ptr .hhnm em{color:#2f6fd0}
/* ---------- 个股视图（在同一个弹窗里同层替换） ---------- */
#hBack{display:none;align-items:center;gap:4px;padding:2px 8px 2px 6px;margin-right:2px;
  border:1px solid var(--line);border-radius:6px;color:var(--txt2);font-size:var(--fs-xs);cursor:pointer}
#hBack:hover{background:var(--hover);color:var(--txt)}
#histMask.stk #hBack{display:inline-flex}
/* 个股视图只留「分时 / K线」两档：成分和估值都是 ETF 的事，留着点了会白屏 */
#histMask.stk #hMode b[data-m="hold"],#histMask.stk #hMode b[data-m="val"]{display:none}
#hStkCtx{display:none;padding:7px 14px;border-bottom:1px solid var(--line);
  font-size:var(--fs-xs);color:var(--txt3);gap:12px;flex-wrap:wrap}
#histMask.stk #hStkCtx{display:flex}
#hStkCtx b{color:var(--txt);font-weight:600;font-family:var(--mono)}
#hStkCtx .mkt{background:#eef3fb;color:#2f6fd0;border-radius:4px;padding:1px 6px;font-weight:600}
.hhrk{display:none}
.hhnm{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
.hhnm em{font-style:normal;font-size:var(--fs-2xs);color:var(--txt3);margin-left:5px;font-family:var(--mono)}
.hhw,.hhc,.hhctr{font-family:var(--mono);text-align:right;font-size:var(--fs-xs)}
.hhc.up{color:var(--up)}.hhc.dn{color:var(--down)}
/* 贡献列也要红涨绿跌：不写这条时负贡献会掉回默认的深灰，跟「-0.16 是坏事」
   这层意思对不上，整列看着像没上色 */
.hhctr{font-weight:600}
.hhctr.up{color:var(--up)}.hhctr.dn{color:var(--down)}
.hhbar{position:relative;height:7px;background:var(--bg1);border-radius:4px}
.hhbar:before{content:"";position:absolute;left:50%;top:0;width:1px;height:7px;background:#c9d2de}
.hhbar u{position:absolute;top:0;height:7px;border-radius:3px}
/* 合计行吸在底部：它是这一栏的结论（前 N 大解释了多少、剩下多少），
   被 30 行挤到屏幕外就等于没给。 */
.hhfoot{display:flex;flex-wrap:wrap;gap:14px;padding:9px 0 8px;font-size:var(--fs-xs);color:var(--txt2);
  position:sticky;bottom:0;background:var(--bg2);border-top:1px solid var(--line);z-index:1}
.hhfoot b{font-family:var(--mono);font-weight:600}
.hhfoot .k{color:var(--txt3)}
.hhnote{padding:8px 0 2px;font-size:var(--fs-2xs);color:var(--txt3);line-height:1.75}
/* 展开按钮：整行居中，视觉上明显是「表格到此为止」的分界，不是又一条成分 */
.hhmore{display:flex;justify-content:center;padding:9px 0 4px}
.hhmore b{font-size:var(--fs-xs);font-weight:500;color:var(--acc,#2f6fd0);cursor:pointer;
  padding:5px 14px;border:1px solid #cfdcf0;border-radius:14px;background:var(--bg2)}
.hhmore b:hover{background:#eef4fe;border-color:#9dbbeb}
.hhmore b:active{transform:translateY(1px)}
.hempty{padding:28px 0;text-align:center;color:var(--txt3);font-size:var(--fs-sm);line-height:1.9}
@media(max-width:760px){
  .hhrow{grid-template-columns:minmax(0,1fr) 48px 54px 52px;gap:6px;font-size:var(--fs-xs)}
  .hhbar{display:none}
  .hhw,.hhc,.hhctr{font-size:var(--fs-xs)}
  .hhold{padding:0 12px 8px}
}
.hind .i.on{border-color:#c9d6ef;background:var(--bg3)}
.hleg{display:flex;gap:16px;padding:7px 14px 0;font-size:var(--fs-xs);color:var(--txt2);flex-wrap:wrap}
.hleg i{display:inline-block;width:8px;height:2px;vertical-align:3px;margin-right:4px}
.hnote{padding:5px 14px 12px;font-size:var(--fs-2xs);color:var(--txt3);line-height:1.7}
.hnote:empty{display:none}
/* 指标明细：K 线下方一排小卡，把 17 个字段里最能看的那几个摊开 */
.hind{display:grid;grid-template-columns:repeat(auto-fit,minmax(96px,1fr));gap:6px;padding:6px 14px 2px;min-width:0}
.hind .i{background:var(--bg3);border:1px solid var(--line);border-radius:6px;padding:5px 8px;min-width:0}
.hind .i .k{font-size:var(--fs-2xs);color:var(--txt3);letter-spacing:var(--ls-t);white-space:nowrap}
.hind .i .v{font-size:var(--fs-sm);font-family:var(--mono);font-weight:600;margin-top:1px;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hind .i .s{font-size:var(--fs-2xs);color:var(--txt2);margin-top:1px;white-space:nowrap;
  overflow:hidden;text-overflow:ellipsis}
.hload{padding:70px 0;text-align:center;color:var(--txt2);font-size:var(--fs-sm);line-height:2}
@media(max-width:700px){
  /* 顶部一行装不下：名称/代码/价格/涨幅 + 4 个周期 + 关闭。
     不换行就会把面板撑得比屏幕还宽，连带右边价格轴一起被裁。 */
  /* 关闭按钮脱离 flex 流、钉在右上角。留在流里的话，它排在分段控件之后，
     一行剩不下 26px 就整颗掉到第二行，顶部凭空多出一行高度。 */
  .hhd{flex-wrap:wrap;gap:4px 6px;padding:9px 10px;padding-right:40px;position:relative}
  .hhd .cd{display:none}
  /* 名称不截断时，长名字（沪深300ETF华泰柏瑞）会把关闭按钮挤到第二行，
     面板顶部凭空多出一行，看着像渲染坏了 */
  .hhd .nm{font-size:var(--fs-sm);max-width:28vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .htabs{margin-left:0;order:9}
  .htabs span{padding:2px 7px}
  .hmodes{margin-left:auto;order:8;padding:2px}
  .hmodes b{padding:2px 5px;font-size:var(--fs-2xs)}
  .hx{position:absolute;right:8px;top:10px;margin:0}
  .hsbar{padding:7px 10px 2px;gap:3px;overflow:hidden}
  .hsbar .lb{font-size:var(--fs-2xs)}
  .hsbar .lb+.sg+.lb{margin-left:5px}
  .hsbar b{padding:2px 5px;font-size:var(--fs-2xs)}
  #histCv{height:300px}
  /* 窄屏三档分位竖排，卡片必须压紧：不压的话三张卡吃掉 300px，
     要滚一屏才能看到曲线，而曲线才是这个 tab 的主体 */
  .hval{padding:2px 10px 12px}
  .hvalbars{gap:7px;margin:8px 0 2px}
  .vbar{flex:1 1 100%;min-width:0;padding:6px 9px 7px}
  .vbar .vt{margin-bottom:6px}
  .vbar .vt .vv{font-size:var(--fs-md)}
  .vbar .vn{margin-top:5px}
  #valCv{height:190px}
  /* 小屏固定 3 列：auto-fit 在 400px 里会算出 4 列 96px，
     但 canvas 的固有宽度参与 flex 计算会把面板撑宽，导致第 4 列被裁掉 */
  .hind{grid-template-columns:repeat(3,minmax(0,1fr))}
}
/* 自选标题行右侧的小按钮：上一版这里是「同步」，复制一条带编号的链接，
   谁打开谁能写。换成纯文本导入导出后，只需要一个入口。 */
/* 「导入/导出」原来靠 margin-left:auto 顶到右边。现在 auto 归时点槽那套规则，
   按钮被推到右端、槽紧随其右——按钮仍在视觉右侧，只是不再是最右的元素。 */
.sechd .io{font-size:var(--fs-xs);color:var(--txt);background:var(--bg3);
border:1px solid var(--line);border-radius:5px;padding:3px 9px;cursor:pointer;
user-select:none;white-space:nowrap}
.sechd .io:hover{border-color:#c3cad8}

/* 板块地图标题下的一行体检：多少格、多少指数、多少只有报价、多少只进不来。
   被「229 个单只指数整组丢掉」坑过一次，覆盖率要写在明面上，不靠人去猜。 */
.secmeta{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:var(--fs-2xs);color:var(--txt3);
padding:0 2px 7px;line-height:1.5}
.secmeta b{color:var(--txt2);font-weight:600}
.secmeta span{white-space:nowrap}
/* 体检灯：一行灰字没人看，出事时必须先扎眼。绿=三项都过，
   黄/红=有异常且标签文字直接写出来，不用点开才知道。 */
.secmeta .mt{display:inline-flex;align-items:center;gap:5px;font-weight:600;
color:var(--txt2);cursor:pointer;user-select:none}
.secmeta .mt:hover{color:var(--txt)}
.secmeta .mt i{width:7px;height:7px;border-radius:50%;background:#2e9e5b;flex:none}
.secmeta .mt.warn i{background:#d9a013}
.secmeta .mt.bad i{background:#d64545}
.secmeta .mt.warn{color:#8a6a10}
.secmeta .mt.bad{color:#a03030}
/* 展开明细：flex-basis:100% 换到第二行，虚线隔开 */
.secmeta .mtdet{display:none;flex-basis:100%;align-items:center;flex-wrap:wrap;gap:3px 14px;
padding:3px 0 0;border-top:1px dashed var(--line);margin-top:2px;font-size:var(--fs-2xs)}
.secmeta.open .mtdet{display:flex}
.secmeta .mtdet .ok{color:#2e7d4f}
.secmeta .mtdet .warn{color:#a06a00}
.secmeta .mtdet .warnmsg{color:#a03030}

/* 格子点开后的占比走势。存在的理由：页面只有「今天占比多少」，
   看不出这个数是刚起步还是已经走了一半。 */
.strend{margin:2px 0 10px;padding:9px 12px 7px;background:var(--bg2);
border:1px solid var(--line);border-radius:8px;position:relative}
.sthd{display:flex;align-items:baseline;gap:7px;flex-wrap:wrap;font-size:var(--fs-xs);color:var(--txt3)}
.sthd b{font-size:var(--fs-md);color:var(--txt);font-variant-numeric:tabular-nums;letter-spacing:-.3px}
.sthd .sttag{font-size:var(--fs-2xs);padding:1px 6px;border-radius:4px;background:var(--bg3);
color:var(--txt2);border:1px solid var(--line)}
.sthd .sttag.hi{color:#a8541c;border-color:#f0dcc8;background:#fdf6ef}
.sthd .sttag.lo{color:#1c6b8a;border-color:#cfe3ee;background:#f2f9fc}
.strend svg{display:block;width:100%;height:86px;margin-top:5px;cursor:crosshair}
.stax{display:flex;justify-content:space-between;font-size:var(--fs-2xs);color:var(--txt3);
margin-top:1px;font-variant-numeric:tabular-nums}
/* 曲线上的悬停读数。250 个点画成一条线，横轴只有首尾两个月——中间任何一个
   凸起都读不出是哪天、到了什么位置。停一下给日期、占比、以及这一点在整年
   里排第几（分位口径与格子上那个「近一年分位」一致，都是 <= 计数）。 */
.stcur{position:absolute;left:0;top:0;width:0;height:0;border-left:1px dashed var(--accent);
opacity:0;pointer-events:none;transition:opacity .1s linear}
.stcur u{position:absolute;left:-3.5px;width:7px;height:7px;margin-top:-3.5px;border-radius:50%;
background:var(--accent);box-shadow:0 0 0 2px var(--bg2)}
.strend.hot .stcur{opacity:.8}
.sttip{position:absolute;z-index:1200;pointer-events:none;opacity:0;transition:opacity .1s linear;
padding:5px 8px;border-radius:7px;background:var(--surface);border:1px solid var(--line2);
box-shadow:0 6px 18px rgba(23,32,54,.14);font-size:var(--fs-2xs);color:var(--txt3);
line-height:1.5;white-space:nowrap;font-variant-numeric:tabular-nums}
.sttip b{font-size:var(--fs-xs);color:var(--txt);font-weight:600}
.strend.hot .sttip{opacity:1}
html[data-theme="dark"] .sttip{box-shadow:0 6px 18px rgba(0,0,0,.5)}

/* 集中度 × 宽度四象限。格子回答「钱在哪条线」，这张图回答
   「这种分布是常态还是异常」——只给一个 58.7% 没人知道算高算低。 */
.scq{margin:7px 0 8px;padding:8px 11px 6px;background:var(--bg2);
border:1px solid var(--line);border-radius:8px;position:relative}
.scqhd{display:flex;align-items:baseline;gap:7px;flex-wrap:wrap;font-size:var(--fs-2xs);color:var(--txt3)}
.scqhd>span:first-child{color:var(--txt2);font-weight:600}
.scqhd .scqb{font-style:normal;font-weight:700;font-size:var(--fs-xs);padding:1px 7px;border-radius:4px;
background:var(--bg3);border:1px solid var(--line)}
.scqhd .scqtag{margin-left:auto;font-size:var(--fs-2xs);color:var(--txt3);letter-spacing:var(--ls-t);cursor:help}
/* 四象限说明浮窗。四个角标签只有名字，不知道「抱团」和「涣散」差在哪，
   而且差的那一步正好决定该不该动手。浮窗用 2×2 小矩阵复刻图上的方位。 */
.scqhelp{flex:none;width:14px;height:14px;line-height:12px;text-align:center;border-radius:50%;
border:1px solid var(--line);background:var(--bg);color:var(--txt3);font-size:var(--fs-2xs);cursor:pointer;
user-select:none;font-style:normal}
.scqhelp:hover{color:var(--txt2);border-color:var(--txt3)}
.scqpop{display:none;position:absolute;right:8px;top:26px;z-index:40;
width:min(424px,calc(100% - 16px));padding:10px 12px 9px;background:var(--bg);
border:1px solid var(--line);border-radius:9px;box-shadow:0 8px 28px rgba(23,32,54,.16)}
.scq.open .scqpop{display:block}
.scqaxs{font-size:var(--fs-2xs);color:var(--txt3);margin:0 0 8px;letter-spacing:var(--ls-t)}
.scqgrid{display:grid;grid-template-columns:1fr 1fr;gap:8px 10px}
.scqcell{border-left:3px solid var(--line);padding:1px 0 1px 8px;min-width:0}
.scqcell b{display:block;font-size:var(--fs-xs);color:var(--txt2);margin-bottom:2px}
.scqcell b i{font-style:normal;font-size:var(--fs-2xs);color:#fff;background:var(--txt3);
border-radius:3px;padding:0 3px;margin-left:4px;vertical-align:1px}
.scqcell span{display:block;font-size:var(--fs-2xs);color:var(--txt3);line-height:1.55}
.scqcell span.act{color:var(--txt2)}
.scqfoot{margin:8px 0 0;padding-top:6px;border-top:1px solid var(--line);
font-size:var(--fs-2xs);color:var(--txt3);line-height:1.55}
.scqstk{margin:0;font-size:var(--fs-2xs);color:var(--txt3);font-variant-numeric:tabular-nums}
/* 点中某一天的浮窗。锚在被点的点上（left/top 是点的百分比坐标），
   默认出现在点的右下方；靠右（px>60%）翻到左侧、靠下（py>52%）翻到上方。
   不跟随鼠标——移动端没有 hover，跟随毫无意义，固定锚点反而稳。 */
.scqplot{position:relative}
.scqtip{display:none;position:absolute;z-index:6;box-sizing:border-box;
min-width:230px;max-width:min(376px,calc(100% - 14px));
padding:7px 10px;background:var(--bg);border:1px solid var(--line);border-radius:8px;
box-shadow:0 8px 28px rgba(23,32,54,.16);font-size:var(--fs-xs);color:var(--txt2);
line-height:1.65;font-variant-numeric:tabular-nums;pointer-events:none}
.scqtip.on{display:block}
.scqtip{transform:translate(10px,12px)}
.scqtip.rx{transform:translate(calc(-100% - 10px),12px)}
.scqtip.ry{transform:translate(10px,calc(-100% - 12px))}
.scqtip.rx.ry{transform:translate(calc(-100% - 10px),calc(-100% - 12px))}
.scqtip b{color:var(--txt);font-weight:600}
.scqtip i{font-style:normal;color:var(--txt);font-weight:700}
.scqtip em{font-style:normal;color:var(--txt3)}
/* 涨跌色要盖过上面的 .scqtip i（0,1,1），否则「额前三」的涨幅全是黑的 */
.scqtip i.up{color:var(--up)}.scqtip i.down{color:var(--down)}.scqtip i.flat{color:var(--txt3)}
.scqtip .t3h{display:inline-block;margin-right:2px;padding:0 4px;border-radius:3px;
background:#f1f3f7;color:var(--txt3);font-size:var(--fs-cap);line-height:15px;vertical-align:1px}
.scqtip .esc{font-size:var(--fs-2xs)}
.scqplot svg{cursor:crosshair}
/* 电脑为主：图独占一行、放到 1000px，统计和描述缩到图下方一行。
   原来的三栏（360 图 + 190 统计 + 1fr 说明）在 1440 屏上图只有 360px，
   而右边 660px 全是小字——主次反了。 */
/* 图占满左侧，统计和一句话判断缩进右侧 292px。
   用 1000px 定宽会把卡片右边空出 400px，而散点图本来还能再宽。 */
.scqbody{display:grid;grid-template-columns:minmax(0,1fr) 292px;gap:18px;
  align-items:start;margin-top:4px}
.scqplot{max-width:none}
.scqplot svg{display:block;width:100%;height:auto}
.scqplot svg.m{display:none}
.scqax{display:flex;justify-content:flex-start;gap:16px;flex-wrap:wrap;
font-size:var(--fs-2xs);color:var(--txt3);line-height:1.5;margin-top:1px}
/* 底部三块按图宽三等分：图 1000px，三项挤在左边 500px 会留下半屏空白，
   而且和上面的图对不齐。等分后每块一个竖排单元，读起来像一行表头。 */
.scqfoot{margin-top:0}
.scqstats{display:flex;flex-direction:column;gap:10px;
  padding:0 0 9px;border-bottom:1px solid var(--line)}
.scqe{display:flex;align-items:baseline;gap:6px;cursor:help}
.scqe>span{font-size:var(--fs-2xs);color:var(--txt3);flex:none}
.scqe b{font-size:var(--fs-lg);color:var(--txt);font-variant-numeric:tabular-nums;letter-spacing:var(--ls-n)}
.scqe em{font-style:normal;font-size:var(--fs-2xs);color:var(--txt3);line-height:1.45}
.scqdesc{display:flex;flex-direction:column;gap:5px;padding-top:0;min-width:260px;flex:1;max-width:680px}
.scqd{margin:0;font-size:var(--fs-sm);color:var(--txt2);line-height:1.7}
/* 描述句里的行业名可点。用虚下划线而不是蓝色链接：这句话整体是叙述，
   突然冒出三个蓝字会把「钱压在什么上」这件事切成三块，读起来更累。 */
.indlk{font-weight:600;color:var(--txt);cursor:pointer;
border-bottom:1px dotted var(--txt3);transition:border-color .12s}
.indlk:hover{border-bottom-color:var(--txt);color:var(--txt)}
.scqnote{margin:0;font-size:var(--fs-2xs);color:var(--txt3);line-height:1.75}
@media(max-width:820px){
  .scqbody{grid-template-columns:1fr;gap:4px}
  .scqplot{max-width:100%}
  /* 窄屏换成 360 画布，字号在原尺寸渲染，不再缩成 5px */
  .scqplot svg.d{display:none}
  .scqplot svg.m{display:block}
  .scqfoot{margin-top:4px}
  /* 三项等宽并排、各自竖排。横排 wrap 会在 390px 下折成 2+1，
     第三项孤零零占一整行，看着像漏了一块。 */
  .scqstats{display:grid;grid-template-columns:repeat(3,1fr);gap:2px 8px;padding-top:6px}
  .scqe{flex-direction:column;align-items:flex-start;gap:0}
  .scqdesc{padding-top:6px;min-width:0}
}
@media(max-width:560px){.scq{padding:7px 9px 5px}.scqe b{font-size:var(--fs-md)}.scqnote{font-size:var(--fs-2xs)}}

/* ---- 短线情绪 ----
   三类指标混排，但读法完全不同，所以分两层而不是摊平成一排数字：
     上半层（昨涨停 / 昨跌停池）盘中样本固定，直接看绝对值；
     下半层是今日的过程量，涨停/跌停只报绝对数，曾触板带「此刻中位」对照。
   故意没有 0-100 的温度分：各项的时间偏方向不一致（封板率有时早盘偏高、
   有时偏低），一组固定权重不可能同时标定盘中与收盘，分数只会显得很确定。 */
.snt{margin:0 0 8px;padding:8px 11px 7px;background:var(--bg2);
border:1px solid var(--line);border-radius:8px;position:relative}
.snthd{display:flex;align-items:baseline;gap:7px;flex-wrap:wrap;font-size:var(--fs-2xs);color:var(--txt3)}
.snthd>span:first-child{color:var(--txt2);font-weight:600}
.sntb{font-style:normal;font-weight:700;font-size:var(--fs-xs);padding:1px 7px;border-radius:4px;
background:var(--bg3);border:1px solid var(--line);cursor:pointer;user-select:none}
.snttag{margin-left:auto;font-size:var(--fs-2xs);color:var(--txt3);letter-spacing:var(--ls-t)}
/* 左右分栏：左「数」右「形」。通栏时一格宽 200px、曲线高 114px，宽高比
   11:1——一条线被摊成一张薄纸，横向全是留白，纵向又堆了五层。分栏后格子
   变 2 列 × 3 行、曲线接近 3:1，两者都回到正常阅读比例。 */
.sntcols{display:grid;grid-template-columns:minmax(0,434px) minmax(0,1fr);
  gap:0 26px;margin-top:11px;align-items:stretch}
/* 左栏撑到与右栏等高，把「涨停/炸板/跌停 →」推到底：内容短一截时空白
   堆在左下角，比两栏差一截还难看。 */
.sntL{display:flex;flex-direction:column}
.sntL>.sntline{margin-top:auto}
.sntL,.sntR{min-width:0}
/* 右栏也做列布局，让梯队沉到底。左栏（6+6 格数字）比右栏长，
   原来空白整块堆在卡片右下角，看着像图没加载完；沉底之后它变成「图」与
   「明细」之间的分组间距，是常规排版，不再是个缺口。 */
.sntR{padding-left:26px;border-left:1px solid var(--line);
  display:flex;flex-direction:column}
.sntR>.sntcv,.sntR>.sntcvph{flex:0 0 auto}
.sntR>.sntduo{margin-top:auto}
.sntgrp{margin-bottom:14px}
.sntgrp:last-child{margin-bottom:0}
/* 组标题：两行数字原来是「靠一条横线暗示分组」，读到第二行才知道换了口径。
   写明白「昨日涨停池 / 今日过程量」，加一行灰注说明该怎么读。 */
.sntgl{display:flex;align-items:baseline;gap:8px;margin:0 0 9px;padding-bottom:5px;
  border-bottom:1px solid var(--grid);font-size:var(--fs-cap);color:var(--txt3);
  letter-spacing:.4px;white-space:nowrap}
.sntgl>em{font-style:normal;margin-left:auto;color:var(--txt3);opacity:.8;letter-spacing:0}
/* 三列 × 两行：一格 132px，刚好放下「4 个字的标签 + 27px 的数 + 一行 10px 注释」。
   2 列时一格 200px，数值和注释并排，注释被迫跟数值抢同一行，读到「43% ≤-7%·100分位」
   要横着拼两遍才知道哪个数。 */
.sntgrid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:13px 16px;margin-top:0}
/* 900 以下退回单栏：曲线在 700px 以下本来就画不出细节，硬分两栏只会让
   左栏数字挤成两行。单栏时数字改 3 列，横着排更省高度。 */
@media(max-width:900px){
  .sntcols{grid-template-columns:1fr}
  .sntR{padding-left:0;border-left:0;margin-top:9px;padding-top:13px;
    border-top:1px solid var(--line)}
  .sntgrid{grid-template-columns:repeat(3,minmax(0,1fr))}
}
@media(max-width:560px){
  .sntgrid{grid-template-columns:repeat(2,minmax(0,1fr))}
  .sntgl>em{display:none}
}
.sntk{min-width:0}
.sntk>span{display:block;font-size:var(--fs-2xs);color:var(--txt3);white-space:nowrap;
overflow:hidden;text-overflow:ellipsis}
/* 首屏这几个数（昨涨停/红盘率/大面/中位）是打开页面最先要抓的东西，
   原来跟正文一样 21px，被周围 12.5px 的注释一衬只剩"稍大"，抓不住眼。
   抬到 27px / 700 之后才有主数字的分量。3 列下最长的「14.3%」约 76px，
   132px 的格子放得下，再宽就会和右边那格贴脸。 */
.sntk>b{font-size:27px;font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:var(--ls-n);
line-height:1.18;display:block;margin-top:1px}
/* 单位（只/家）跟着数字走，注释（分位/口径）另起一行：
   两者混在同一个 <b> 里时，3 列宽度的第一批溢出就出现在这里。 */
.sntk>b i.u{font-style:normal;font-size:var(--fs-cap);color:var(--txt3);font-weight:400;
margin-left:3px;letter-spacing:0}
.sntk>em.n{display:block;margin-top:2px;font-style:normal;font-size:var(--fs-cap);
color:var(--txt3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:var(--ls-t)}
.sntk>b.up{color:var(--up)}.sntk>b.down{color:var(--down)}
/* 同刻对照单独一行、缩进两格：它修饰的是上面那个涨停数，不是另一个指标。
   并排成两列会被读成「今天 38 家 / 历史 41 家」两个平行的事实。 */
/* 解释性注释：比结构性小字（表头、坐标轴）再退一档。盯盘时这些是
   「要看才看」的说明，和表头同重量就会在每个区块底部堆出一条灰带。 */
.sntref{margin:6px 0 0;font-size:var(--fs-2xs);color:#7d8698;line-height:1.68}
.sntref b{color:var(--txt2);font-variant-numeric:tabular-nums;font-weight:600}
/* 分层表：一列两行，指标名常驻。原来「首板 … ｜ 连板 …」挤成一行，434px 下折三行，
   读到第二段时已经忘了上面那个 30% 标的是首板还是连板——而这恰好是整段的关键。 */
.snlb2{display:grid;grid-template-columns:auto 1fr;gap:3px 12px;margin-top:10px;
  padding-top:8px;border-top:1px dashed var(--line);font-size:var(--fs-2xs);color:#7d8698}
.snlbk{color:var(--txt3);white-space:nowrap}
.snlbrs{display:flex;flex-direction:column;gap:3px}
.snlbr{display:flex;gap:14px;align-items:baseline;font-variant-numeric:tabular-nums}
.snlbh{color:var(--txt2);font-weight:600;flex:0 0 26px}
.snlbn{flex:0 0 46px}
.snlbr b{color:var(--txt2);font-weight:600}
/* 这条必须写在 .snlb2 定义之后：同优先级下后者胜，放在前面的 media 块里会被覆盖。
   326px 下「标签 + 首板 23 只 红盘 30% 中位 -5.08%」会顶到卡片边缘，
   标签单独占一行，两行数据左对齐，反而更像一张小表。 */
@media(max-width:560px){ .snlb2{grid-template-columns:1fr;gap:4px} }
.sntline{display:flex;gap:12px;flex-wrap:wrap;align-items:baseline;
margin-top:9px;padding-top:7px;border-top:1px solid var(--line);
font-size:var(--fs-2xs);color:var(--txt3);line-height:1.6}
.sntline>b{color:var(--txt2);font-variant-numeric:tabular-nums}
.sntlk{cursor:pointer;color:var(--txt2);border-bottom:1px dotted var(--txt3);white-space:nowrap}
.sntlk:hover{border-bottom-color:var(--txt2)}
.sntwhy{display:none;margin:7px 0 0;padding:6px 9px;border-radius:6px;background:var(--bg);
border:1px solid var(--line);font-size:var(--fs-2xs);color:var(--txt3);line-height:1.7}
.snt.open .sntwhy{display:block}
.sntwhy i{font-style:normal;color:var(--txt2)}
/* 梯队柱：8 档固定列宽，柱子按最大档归一。底部对齐，柱高才可比。 */
.sntlrow{display:flex;align-items:flex-end;gap:14px;margin-top:8px}
.sntbar{display:flex;align-items:flex-end;gap:11px}
.sntbar .sb{display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:2px}
.sntbar .sb>b{font-size:var(--fs-2xs);color:var(--txt2);font-variant-numeric:tabular-nums;line-height:1}
.sntbar .sb>i{display:block;width:20px;border-radius:2px 2px 0 0;background:var(--up);opacity:.55}
.sntbar .sb.hi>i{opacity:1}
.sntbar .sb>em{font-style:normal;font-size:var(--fs-cap);color:var(--txt3);white-space:nowrap;line-height:1}
.sntrl{font-size:var(--fs-2xs);color:var(--txt3);white-space:nowrap}
/* 曲线图：宽度跟着卡片走，viewBox 直接按屏宽选好（窄屏换一套坐标），
   所以这里只做「不超过容器」，不靠缩放——缩放会把刻度压到读不出。 */
.sntcv{display:block;width:100%;height:auto;max-width:100%;margin:7px 0 1px;overflow:visible}
.sntcv text{font-size:var(--fs-cap);fill:var(--txt3);font-family:inherit;letter-spacing:0}
.nw{white-space:nowrap}
.sntcv .cvg{stroke:var(--line);stroke-width:1}
/* 副图标题：比刻度字小一号、颜色更淡，它只在说明这块区域是什么，
   不该和曲线上的数字抢注意力。 */
.sntcv .cvlb{font-size:var(--fs-cap);fill:var(--txt2);opacity:.8}
/* ---- 图表带 ----
   卡片里的图必须有统一的宽度基线。改之前是三张各算各的：主曲线 1252px、
   梯队竖柱约 100px、20 日走势 128px，并排放在同一张卡里，看着像贴了三张
   不同尺寸的截图。现在主曲线吃满右栏，梯队贴在它下面。 */
.sntduo{display:grid;grid-template-columns:1fr;gap:11px;
  margin-top:13px;padding-top:12px;border-top:1px solid var(--line)}
.sntdc{min-width:0}
.sntdl{display:flex;align-items:baseline;gap:10px;font-size:var(--fs-2xs);
  color:var(--txt3);margin-bottom:7px;white-space:nowrap}
.sntdlr{margin-left:auto;font-size:var(--fs-cap);color:var(--txt3)}
.sntdlr b{color:var(--txt2);font-variant-numeric:tabular-nums;font-weight:600}
/* 梯队分段横条：段宽按家数分配，首板占掉大半、右侧迅速收窄。
   给一个最小宽度，否则「4板 1 家」只有 18px，字塞不下。 */
/* 梯队条形：一档一行，左档位名、中条、右家数。条长按最大档归一，
   宽屏只会让条更长，不会像分段条那样在中间留出一大片空白。 */
.lbbars{display:grid;gap:5px}
.lbr{display:grid;grid-template-columns:42px 1fr 30px;align-items:center;gap:10px}
.lbn{font-size:11px;color:var(--txt3);white-space:nowrap}
/* 条形用中性灰蓝，只有 4 板以上（高位）才用涨色：这张卡里已经有
   主曲线、副图柱、走势线三处红，梯队再整排红，四条红挤在一起谁也读不出来。
   高位板给红也不是装饰——它标的是「接力的高度」。 */
.lbr>i{display:block;height:11px;min-width:3px;border-radius:3px;
  background:#b3bdcc}
.lbr.hi>i{background:var(--up)}
.lbr>b{font-family:var(--mono);font-size:13px;font-weight:600;text-align:right;
  color:var(--txt2);font-variant-numeric:tabular-nums}


/* 曲线占位：撑住右栏高度，别让两栏在数据没到时一高一矮 */
.sntcvph{display:flex;flex-direction:column;align-items:center;justify-content:center;
  gap:5px;height:240px;border:1px dashed var(--line2);border-radius:8px;
  background:var(--bg);color:var(--txt3);font-size:var(--fs-2xs);letter-spacing:.3px}
.sntcvph>i{font-style:normal;font-size:var(--fs-cap);opacity:.72}
@media(max-width:560px){.sntcvph{height:172px}}
@media(max-width:700px){
  .lbr{grid-template-columns:38px 1fr 28px;gap:8px}
  .lbr>i{height:10px}
}
.sntlmx{margin-left:2px;font-size:var(--fs-2xs);color:var(--txt3);white-space:nowrap;padding-bottom:1px}
.sntlmx b{color:var(--txt2);font-variant-numeric:tabular-nums}
@media(max-width:820px){
  .sntgrid{gap:11px 12px}
  .sntk>b{font-size:var(--fs-md)}
  .sntbar{gap:9px}
  .sntbar .sb>i{width:17px}
  .sntlmx{margin-left:0}
  .sntlrow{flex-wrap:wrap;gap:6px}
  .snttag{display:none}
}
@media(max-width:560px){.snt{padding:7px 9px 6px}.snttag{letter-spacing:0}}

/* ---- 自选导入导出 ---- */
#ioMask{position:fixed;inset:0;background:rgba(23,28,38,.42);z-index:80;display:none;
align-items:center;justify-content:center;padding:18px}
#trigMask{position:fixed;inset:0;background:rgba(23,28,38,.42);z-index:80;display:none;
align-items:center;justify-content:center;padding:18px}
#trigMask.on,#ioMask.on{display:flex}
.trigrule{border:1px solid var(--line);border-radius:8px;padding:9px 11px;margin-bottom:9px;background:var(--bg)}
.trigrule.off{opacity:.55}
.trigrule .trow{display:flex;gap:6px;align-items:center;margin:5px 0;flex-wrap:wrap}
.trigrule select,.trigrule input[type=text]{border:1px solid var(--line);border-radius:5px;
  background:var(--bg2);color:var(--txt);padding:4px 6px;font-size:var(--fs-sm);outline:none}
.trigrule input[type=text]{width:78px;font-family:var(--mono)}
.trigrule .tand{font-size:var(--fs-xs);color:var(--txt3);margin-left:2px}
.trigrule .tdel,.trigrule .tcdel{cursor:pointer;color:var(--txt3);font-size:var(--fs-sm);padding:0 4px;user-select:none}
.trigrule .tdel:hover,.trigrule .tcdel:hover{color:var(--down)}
.trigrule .tadd{cursor:pointer;color:var(--accent);font-size:var(--fs-xs);user-select:none}
.trigrule .tname{font-size:var(--fs-xs);color:var(--txt3)}
.trigcnt{font-size:var(--fs-xs);color:var(--txt3);line-height:1.65;margin-top:4px}
/* 隔夜/亚太条目点击看分时：可点的条目加指针和悬停反馈 */
.onfut span.ovclk{cursor:pointer}
.onfut span.ovclk:hover,.ontrk:hover{border-color:var(--txt3)}
/* 这一只是上次抓到的值（源端刚断，KOSPI 只有东财一个源）。整行加标记太重，
   只把这一只压淡，鼠标移上去才说明原因。 */
.onfut span.ovclk.old{opacity:.55}
/* 赛道展开里的成分股与映射 ETF 都是可点条目，但它们外面是 .ous / .oetfs
   （一行挤 5~6 只），不给边框、只用虚下划线提示可点——加了边框会把这行撑成两行。 */
.ondet .ous span.ovclk,.ondet .oetfs span.ovclk{cursor:pointer;border-bottom:1px dotted transparent}
.ondet .ous span.ovclk:hover,.ondet .oetfs span.ovclk:hover{border-bottom-color:var(--txt3)}
#shMask{position:fixed;inset:0;background:rgba(23,28,38,.42);z-index:80;display:none;
align-items:center;justify-content:center;padding:18px}
#shMask.on{display:flex}
/* 弹窗里的两张图（分时/日线）都能悬停读数，光标给 crosshair 提示「这里能指」。
   touch-action:pan-y 让手机竖着滑还是滚页面，横着拖才落到图上——不设的话
   手指一碰图就被图表吃掉，弹窗再也滚不动。 */
.ovmeta{display:flex;gap:8px 16px;flex-wrap:wrap;font-size:var(--fs-xs);color:var(--txt2);
margin-top:6px;padding-top:6px;border-top:1px dashed var(--line)}
/* 「↑↓ 缩放」跟在统计行末尾，颜色再淡一档——它是提示，不是数据。
   不设 margin-left:auto：那个会把整行撑到溢出（iobox 是 overflow:hidden，
   最后一个字会被直接切掉），宁可让它自然换行。 */
.ovmeta .ovzoom{color:var(--txt3);white-space:nowrap}
/* 分时 / K 线 切换。和别处的 .mtabs 同一套手感，但这里塞在标题栏右边，
   所以不占一整行、也不带下边框 */

/* 份额（净申赎）列。数字等宽，正负一眼扫得出来；上标「合」表示这一行是
   同指数多只的合计——不加标记的话，去重行和展开行长得一样，很容易看错。 */
.shd{display:block;font-size:var(--fs-cap);line-height:11px;color:var(--txt3);font-weight:400}
.shcell{font-variant-numeric:tabular-nums;cursor:pointer;white-space:nowrap}
.shcell:hover{text-decoration:underline;text-underline-offset:2px}
.shcell .shagg{display:inline-block;margin-left:3px;padding:0 2px;font-size:var(--fs-cap);line-height:11px;
border-radius:3px;background:var(--line);color:var(--txt2);font-style:normal;vertical-align:1px;
letter-spacing:0}
.shcell.up{color:var(--up)} .shcell.down{color:var(--down)}
#shMask .iohd{position:relative}
#shMask .hx{position:static;margin-left:auto;flex:0 0 auto}
#shMask .iohd b{flex:0 0 auto;max-width:52%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#shMask .iohd .n{flex:1 1 auto;min-width:0;white-space:normal;line-height:1.45}
.shchart{position:relative}
.shchart svg{display:block;width:100%;height:auto}
.shfoot{display:flex;gap:6px 18px;flex-wrap:wrap;font-size:var(--fs-xs);color:var(--txt2);
margin-top:9px;padding-top:9px;border-top:1px solid var(--line)}
.shfoot b{color:var(--txt);font-weight:600;font-variant-numeric:tabular-nums}
.shnote{font-size:var(--fs-xs);color:var(--txt3);line-height:1.6;margin-top:8px}
/* 弹窗时间窗：三个预设 + 自定义起止日期，选中态实心。放图上方，不抢数据的视觉位。 */
.shwin{display:flex;gap:6px;margin:0 0 8px;flex-wrap:wrap;align-items:center}
.shwin button{font:inherit;font-size:var(--fs-xs);padding:2px 9px;border:1px solid var(--line);
border-radius:4px;background:transparent;color:var(--txt2);cursor:pointer}
.shwin button.on{background:var(--line);color:var(--txt);font-weight:600}
.shwin .shcus{display:inline-flex;align-items:center;gap:4px;margin-left:2px;font-size:var(--fs-xs);color:var(--txt3)}
.shwin .shcus i{font-style:normal}
.shwin .shcus input{font:inherit;font-size:var(--fs-xs);color:var(--txt);background:transparent;
border:1px solid var(--line);border-radius:4px;padding:1px 4px;height:22px;box-sizing:border-box}
html[data-theme="dark"] .shwin .shcus input{color-scheme:dark}
.shwin.cus .shcus input{border-color:var(--accent);color:var(--txt);font-weight:600}
/* 份额弹窗的图例：左轴柱、右轴折线各一条，不写清楚两根轴谁是谁会读反 */
.shleg{display:flex;gap:2px 16px;flex-wrap:wrap;align-items:center;font-size:var(--fs-xs);color:var(--txt2);margin:0 0 2px}
/* 两个图例项各是一条「图标 + 文字」的 flex，图标用 align-items 居中：
   之前方块靠 vertical-align:1px、折线靠 3px 各自凑基线，两个图标一个偏上
   一个偏下，同一行里看着高低不一。 */
.shleg span{display:inline-flex;align-items:center;gap:5px}
.shleg .sw{display:block;flex:0 0 auto;margin:0}
.shleg .sw.cb{width:8px;height:8px;border-radius:1px;background:linear-gradient(90deg,#d93a3a 0 50%,#0e9a61 50% 100%)}
.shleg .sw.ln{width:14px;height:2px;border-radius:1px;background:var(--accent)}
/* 行业成分股弹层。点卡片上那三个行业名进来——「TOP3 占 21%」只是个结论，
   真正要回答的是「这 21% 是哪几只票堆出来的」。
   z-index 比份额弹层(80)高一层：它是从卡片里点开的，被压在下面会看着像没反应。 */
#indMask{position:fixed;inset:0;background:rgba(23,28,38,.42);z-index:82;display:none;
align-items:center;justify-content:center;padding:18px}
#indMask.on{display:flex}
/* 比默认的 470 宽得多：这张表有七列，概念列要能并排放下三个标签。
   640 那版一行放不全，三个标签折成两行，整表行高忽高忽低。 */
#indMask .iobox{max-width:860px;flex:0 1 860px}
.indhd{display:flex;gap:5px 15px;flex-wrap:wrap;font-size:var(--fs-xs);color:var(--txt3);
padding-bottom:7px;margin-bottom:2px;border-bottom:1px solid var(--line)}
.indhd b{color:var(--txt);font-weight:600;font-variant-numeric:tabular-nums}
.indwrap{max-height:min(62vh,520px);overflow:auto;margin:0 -4px;padding:0 4px}
.indtb{width:100%;border-collapse:collapse;font-size:var(--fs-xs);font-variant-numeric:tabular-nums}
/* 表头吸顶：一个行业最多 224 只，滚到一半还得知道右边那列是成交额还是占比 */
.indtb th{position:sticky;top:0;z-index:1;background:var(--bg2);text-align:right;
font-weight:500;color:var(--txt3);padding:5px 4px;border-bottom:1px solid var(--line);font-size:var(--fs-2xs)}
.indtb th:first-child,.indtb td:first-child{text-align:left}
/* 「板块」列的内容是左对齐的标签，表头跟着左对齐，不然一行里两个基准 */
.indtb th:last-child,.indtb td:last-child{text-align:left}
.indtb td{padding:4px;border-bottom:1px solid var(--line);text-align:right;color:var(--txt2)}
.indtb tbody tr{cursor:pointer}
.indtb tbody tr:hover td{background:var(--bg3)}
.indtb td.nm{color:var(--txt)}
.indtb .cd{color:var(--txt3);font-size:var(--fs-cap);margin-left:5px;letter-spacing:var(--ls-t)}
.indtb td.up{color:var(--up)} .indtb td.down{color:var(--down)}
/* 占比条：数字已经很密，条只是让「谁占大头」在扫视时先跳出来 */
.indbar{display:inline-block;width:34px;height:3px;border-radius:2px;overflow:hidden;
background:var(--line);vertical-align:middle;margin-right:5px}
/* 每行的百分比都要占同样宽：不固定的话「12.2%」和「5.7%」宽度不同，
   整列右对齐会让条形左右浮动，扫一眼像是错位。 */
.indtb .pv{display:inline-block;min-width:38px;text-align:right;font-weight:400}
.indbar i{display:block;height:100%;background:var(--txt3)}
/* 情绪清单的板块：行业与概念各占一列，都是左对齐的文本/标签。
   行业是 EM2016 三级（「专用计算机设备」）长度不固定，给个上限 + 省略号，
   不让长名字把概念列挤到只剩一个字。 */
/* 这两列是「这只票是什么」的全部信息，扫清单时先看它们，比成交额更该被
   一眼看到。原来的 --txt3 是给轴标签用的灰，放在七列的表格里等于没有，
   所以都提到正文级 --txt1，概念再多一层淡底把标签块显出来。 */
.indtb td.hy{text-align:left;color:var(--txt1);font-weight:500;max-width:126px;
overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.indtb td.cn{text-align:left;max-width:340px;white-space:normal;line-height:1.7;color:var(--txt2)}
.indtb .tg{display:inline-block;padding:1px 6px;margin:1px 3px 1px 0;border:1px solid var(--line2);
border-radius:4px;background:var(--sunken);color:var(--txt1);font-weight:500;
font-size:var(--fs-2xs);white-space:nowrap}
/* 行 hover 的背景等于 --sunken，标签底会跟行底糊成一片，翻成白底保住块感 */
.indtb tbody tr:hover .tg{background:var(--bg2)}
.indnote{font-size:var(--fs-2xs);color:var(--txt3);line-height:1.65;margin:8px 0 0;
padding-top:7px;border-top:1px solid var(--line)}
/* 个股卡：从成分股列表点进来，同一层里换内容，不叠第二个弹窗 */
.stkk{display:flex;gap:5px 18px;flex-wrap:wrap;font-size:var(--fs-xs);color:var(--txt3);margin:0 0 4px}
.stkk b{color:var(--txt);font-weight:600;font-variant-numeric:tabular-nums;margin-left:4px}
.stkk b.up{color:var(--up)} .stkk b.down{color:var(--down)}
#indMin{margin-top:2px}
#indMin svg{display:block;width:100%;height:auto}
#indBack{margin:0 0 8px}
@media(max-width:560px){
  /* 窄屏藏「封单」「成交额」两列（按 class 而不是 nth-child：跌停表本来就没有
     封单列，按序号藏会把「板块」藏掉）。391px 实测：七列全放会溢出 43px，
     行业列挤到「其他专用…」、涨跌幅连符号都看不见；砍掉成交额刚好放得下，
     而成交额在手机上本来就只是扫一眼的量级。概念列同时收窄，行业只留一行。 */
  #indMask .seal,#indMask .amt{display:none}
  .indtb th,.indtb td{padding:4px 3px}
  /* 窄屏概念竖排：标签是 nowrap 的，三个并排会把表格撑到屏幕外（实测 390px
     下「拼多多概念/人工智能/大数据」整列溢出，连表头都被裁成「板」）。 */
  /* 表格 width:100% 不会自己缩列，各列最小内容宽度之和超过容器就直接溢出。
     390px 下六列（封单已藏）逐列封顶：简称 92 + 涨跌 48 + 连板 28 + 成交额 46
     + 行业 58 + 板块 72 ≈ 344，加 padding 42 正好卡进一屏。 */
  .indtb td.nm{max-width:100px;overflow:hidden}
  .indtb td.nm .cd{margin-left:3px}
  /* 行业列在窄屏只给一行，超出的省略：三级行业名最长的有 8 个字，
     10px 下 58px 装得下 5 个，剩下的靠点开个股卡看全名。 */
  .indtb td.hy{max-width:70px;font-size:10px;line-height:1.5}
  /* 窄屏只留前两个概念，字号降到 10px 且不折行：
     5 个字 10px ≈ 50px，配 80px 的列宽（含 3px×2 内边距与边框）正好一行一个，
     折成「拼多多/概念」反而更难读。第三个概念不显示——手机上一屏就那么宽，
     多塞一个只会把行高再顶高一截。 */
  .indtb td.cn{max-width:80px;line-height:1.5}
  .indtb td.cn .tg:nth-child(n+3){display:none}
  /* max-width 用 100%（不是定值）：加了内边距和边框后 78px 已经顶破 72px 的列宽，
     标签会横着溢出去被裁成「医疗器械概…」。border-box 下 100% 正好等于列宽。 */
  .indtb .tg{display:block;padding:0 3px;margin:0 0 2px;max-width:100%;font-size:10px;
  letter-spacing:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
}
#ioMask.on{display:flex}
.iobox{background:var(--bg2);border:1px solid var(--line);border-radius:10px;width:100%;
max-width:470px;box-shadow:0 8px 28px rgba(23,32,54,.16);overflow:hidden}
.iohd{display:flex;align-items:center;gap:8px;padding:11px 14px;border-bottom:1px solid var(--line);
font-size:var(--fs-sm)}
.iobody{padding:13px 14px}
.iotip{font-size:var(--fs-xs);color:var(--txt3);line-height:1.65;margin-bottom:9px}
#ioTxt{width:100%;height:104px;resize:vertical;font-family:var(--mono);font-size:var(--fs-sm);
line-height:1.7;padding:9px 10px;border:1px solid var(--line);border-radius:7px;
background:var(--bg);color:var(--txt);outline:none;box-sizing:border-box}
#ioTxt:focus{border-color:var(--accent)}
.iobar{display:flex;align-items:center;gap:8px;margin-top:10px;flex-wrap:wrap}
.iobar .iom{font-size:var(--fs-xs);color:var(--txt3);margin-left:auto}

/* ---- 市场日报（/report） ----
   与 /help 同一套独立页形态：.wrap 收起、#rpMask 进文档流、顶部自己的 sticky 栏。
   内容由 /api/report 动态取（仓库 reports/ 的 JSON），历史可切。 */
#rpMask{display:none}
.rphd{display:flex;align-items:center;gap:10px;padding:12px 20px;
  border-bottom:1px solid var(--line);flex-wrap:wrap}
.rphd b{font-size:var(--fs-md);white-space:nowrap;flex:0 0 auto}
.rphd .sub{font-size:var(--fs-xs);color:var(--txt3);font-family:var(--mono);
  min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1 1 auto}
.rpback{font-size:var(--fs-xs);color:var(--txt2);text-decoration:none;padding:2px 8px;
  border:1px solid var(--line);border-radius:5px;white-space:nowrap}
.rpback:hover{color:var(--txt)}
.rpnav{display:flex;align-items:center;gap:4px;flex:0 0 auto}
.rpnav select{font-size:var(--fs-xs);padding:3px 6px;border:1px solid var(--line);
  border-radius:5px;background:var(--bg2);color:var(--txt);font-family:inherit}
.rpnav a{cursor:pointer;padding:2px 9px;border:1px solid var(--line);border-radius:5px;
  font-size:var(--fs-xs);color:var(--txt2);user-select:none;line-height:1.5}
.rpnav a:hover{color:var(--txt);border-color:var(--line2)}
.rpnav a.off{opacity:.35;pointer-events:none}
body.rpmode{overflow:auto}
body.rpmode .wrap{display:none}
body.rpmode .evf,body.rpmode .rpf,body.rpmode #evPanel{display:none}
body.rpmode #rpMask{display:block;max-width:1120px;margin:0 auto}
body.rpmode .rphd{position:sticky;top:0;z-index:5;background:var(--bg)}
.rpbody{padding:20px 20px 70px;font-size:var(--fs-sm);line-height:var(--lh-body);color:var(--txt)}
.rp-hero{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;border-bottom:2px solid var(--txt);
  padding-bottom:12px;margin-bottom:16px}
.rp-hero h1{font-size:30px;margin:0;letter-spacing:.04em;border:0;padding:0}
.rp-hero .d{font-size:var(--fs-md);font-weight:700}
.rp-hero .m{font-size:var(--fs-xs);color:var(--txt3)}
.rp-brief{background:var(--bg2);border:1px solid var(--line);border-left:4px solid var(--accent);
  border-radius:8px;padding:14px 18px;margin-bottom:16px}
.rp-brief em{display:block;font-style:normal;font-size:var(--fs-2xs);letter-spacing:.14em;
  color:var(--accent);font-weight:700;margin-bottom:6px}
.rp-brief ol{list-style:none;margin:0;padding:0;counter-reset:rpb}
.rp-brief li{counter-increment:rpb;position:relative;padding:6px 0 6px 30px;
  font-size:var(--fs-sm);line-height:1.75;border-bottom:1px dashed var(--line)}
.rp-brief li:last-child{border-bottom:0}
.rp-brief li:before{content:counter(rpb, decimal-leading-zero);position:absolute;left:0;top:7px;
  font-size:var(--fs-2xs);font-weight:700;color:var(--txt3);font-variant-numeric:tabular-nums}
.rp-brief .rpn{font-size:var(--fs-sm);color:var(--txt3)}
.rp-sec{background:var(--bg2);border:1px solid var(--line);border-radius:10px;
  padding:14px 18px;margin-bottom:12px}
.rp-sec h2{font-size:var(--fs-md);margin:0 0 8px;letter-spacing:var(--ls-h);
  display:flex;align-items:center;gap:8px}
.rp-sec h2:before{content:"";width:6px;height:6px;background:var(--accent);
  display:inline-block;transform:rotate(45deg);flex:none}
.rp-sec p{margin:0 0 4px}
.rp-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
.rp-chip{border:1px solid var(--line);border-radius:6px;padding:4px 9px;
  font-size:var(--fs-2xs);background:var(--bg1);line-height:1.5}
.rp-chip b{font-weight:600;margin-right:5px;color:var(--txt2)}
.rp-chip span{font-variant-numeric:tabular-nums}
.rp-attn{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:10px}
.rp-ab{border:1px solid var(--line);border-radius:8px;background:var(--bg1);padding:8px 11px}
.rp-ab em{display:block;font-style:normal;font-size:var(--fs-cap);color:var(--txt3);
  letter-spacing:.04em;margin-bottom:3px}
.rp-ab>div{font-size:var(--fs-xs);line-height:1.85}
.rp-ab b{font-weight:600}
.rp-ab i{font-style:normal;color:var(--txt3);font-size:var(--fs-2xs);margin-left:3px}
.rp-ab .it{display:inline-block;margin-right:10px}
.rp-tbl{width:100%;border-collapse:collapse;font-size:var(--fs-xs);margin-top:10px}
.rp-tbl th,.rp-tbl td{text-align:left;padding:5px 7px;border-bottom:1px solid var(--grid);vertical-align:top;
  white-space:normal;font-family:inherit}
.rp-tbl th{color:var(--txt3);font-weight:600;font-size:var(--fs-cap)}
.rp-tbl td.r,.rp-tbl th.r{text-align:right;font-variant-numeric:tabular-nums}
.rp-pill{display:inline-block;font-size:var(--fs-cap);padding:1px 8px;border-radius:10px;
  font-weight:600;border:1px solid transparent}
.rp-pill.ok{background:var(--down-bg);color:var(--down-ink);border-color:var(--down-line)}
.rp-pill.no{background:var(--up-bg);color:var(--up-ink);border-color:var(--up-line)}
.rp-pill.wait{background:var(--warn-bg);color:var(--warn);border-color:var(--warn-line)}
.rp-status{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;margin-bottom:4px}
.rp-status .big{font-size:28px;font-weight:800;font-variant-numeric:tabular-nums;letter-spacing:var(--ls-n)}
.rp-lv{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:10px}
.rp-lv .lv{border:1px solid var(--line);border-radius:8px;padding:8px 10px;background:var(--bg1)}
.rp-lv em{display:block;font-style:normal;font-size:var(--fs-cap);color:var(--txt3)}
.rp-lv b{display:block;font-size:var(--fs-md);font-variant-numeric:tabular-nums;margin-top:1px}
.rp-lv i{display:block;font-style:normal;font-size:var(--fs-cap);color:var(--txt3)}
.rp-note{font-size:var(--fs-2xs);color:var(--txt3);line-height:1.65;margin-top:16px;
  border-top:1px solid var(--line);padding-top:10px}
.rp-foot{text-align:center;color:var(--txt3);font-size:var(--fs-cap);margin-top:14px}
.rp-empty{padding:60px 20px;text-align:center;color:var(--txt3);font-size:var(--fs-sm)}
@media(max-width:760px){
  .rpbody{padding:12px 12px 56px}
  .rp-attn{grid-template-columns:1fr}
  .rp-lv{grid-template-columns:repeat(2,minmax(0,1fr))}
  .rp-hero h1{font-size:24px}
  .rphd{padding:9px 12px}
  /* 表格在窄屏里列宽按百分比摊，内容换行；不加这会撑出横向滚动（条件表的
     长阈值字符串 min-content 有 1000px 宽） */
  .rp-tbl{table-layout:fixed;font-size:var(--fs-2xs)}
  .rp-tbl td,.rp-tbl th{overflow-wrap:anywhere;padding:4px 4px}
  .rp-tbl .rp-pill{padding:1px 4px;font-size:10px;white-space:nowrap}
}
/* 日报浮标：在「异动」正上方（bottom 让开 .evf 的高度），点开 /report */
.rpf{position:fixed;right:16px;bottom:58px;z-index:997;display:flex;align-items:center;gap:6px;
  padding:7px 13px 7px 11px;border-radius:22px;border:1px solid var(--line);
  background:var(--bg2);box-shadow:0 4px 16px rgba(16,24,40,.14);cursor:pointer;
  font-size:var(--fs-xs);color:var(--txt2);user-select:none;text-decoration:none;
  transition:box-shadow .16s ease,transform .16s ease}
.rpf:hover{box-shadow:0 6px 22px rgba(16,24,40,.2);transform:translateY(-1px);color:var(--txt)}
.rpf i{width:6px;height:6px;border-radius:50%;background:var(--accent);flex:none}
@media(max-width:700px){.rpf{right:12px;bottom:52px;padding:6px 11px 6px 9px}}
@media print{
  body.rpmode .rphd{position:static}
  body.rpmode #rpMask{max-width:none}
  .rp-sec,.rp-brief{border-color:#bbb}
  .rpbody{padding:0 4mm}
}

/* ---- 使用说明（/help） ----
   版式与 /research 完全一致：整份页面切到独立页状态，主站 header 一起收起，
   顶部换成自己的 sticky 栏 + 返回按钮。早先是保留首页外壳、只把说明区块放出来，
   点进去还带着导航和状态灯，跟因子研究是两种观感。 */
#hsMask{display:none}
.hshd{display:flex;align-items:center;gap:10px;padding:12px 20px;
  border-bottom:1px solid var(--line)}
.hshd b{font-size:var(--fs-md);white-space:nowrap;flex:0 0 auto}
.hshd .sub{font-size:var(--fs-xs);color:var(--txt3);font-family:var(--mono);
  min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hsback{font-size:var(--fs-xs);color:var(--txt2);text-decoration:none;padding:2px 8px;
  border:1px solid var(--line);border-radius:5px;white-space:nowrap}
.hsback:hover{color:var(--txt)}
body.hsmode{overflow:auto}
body.hsmode .wrap{display:none}
body.hsmode #hsMask{display:block;max-width:1120px;margin:0 auto}
body.hsmode .hshd{position:sticky;top:0;z-index:5;background:var(--bg)}
.hsbody{padding:18px 20px 60px}
.helpbody{font-size:var(--fs-sm);line-height:1.8;color:var(--txt);column-count:2;column-gap:46px}
.helpbody .hm{break-inside:avoid;page-break-inside:avoid}
@media(max-width:900px){.helpbody{column-count:1}}
@media(max-width:700px){
  .hshd{flex-wrap:wrap;gap:4px 8px;padding:9px 12px}
  .hshd .sub{flex:1 1 100%;order:9;white-space:normal}
  .hsbody{padding:12px 12px 48px}
}
.helpbody h3{font-size:var(--fs-sm);font-weight:600;margin:15px 0 4px;color:var(--txt);
  letter-spacing:var(--ls-t);padding-top:12px;border-top:1px solid var(--line)}
.helpbody h3:first-of-type{margin-top:0;padding-top:0;border-top:0}
.helpbody .hlead{margin:0 0 6px;font-size:var(--fs-sm);line-height:1.8;color:var(--txt);
  column-span:all;padding-bottom:10px;border-bottom:1px solid var(--line)}
.helpbody p{margin:0 0 7px;color:var(--txt2)}
.helpbody ul{margin:0 0 4px;padding-left:17px;color:var(--txt2)}
.helpbody li{margin:2px 0}
.helpbody b{color:var(--txt);font-weight:600}
.helpbody code{font-family:var(--mono);font-size:var(--fs-xs);background:var(--bg3);
  padding:1px 5px;border-radius:4px}

/* ---- 因子研究面板 ---- */
#rsMask{position:fixed;inset:0;background:rgba(23,28,38,.42);z-index:70;display:none;
align-items:center;justify-content:center;padding:18px}
#rsMask.on{display:flex}
.rspanel{background:var(--bg2);border:1px solid var(--line);border-radius:10px;width:100%;
max-width:900px;max-height:92vh;display:flex;flex-direction:column;overflow:hidden;
box-shadow:0 8px 28px rgba(23,32,54,.16)}
.rshd{display:flex;align-items:center;gap:10px;padding:11px 14px;border-bottom:1px solid var(--line)}
/* 标题不许被压缩换行：以前「因子研究」在 390px 屏上会折成「因子/研究」两行，
   还把日期挤到旁边，看着像排版坏了。标题固定宽度，元信息自己换行。 */
.rshd b{font-size:var(--fs-md);white-space:nowrap;flex:0 0 auto}
.rshd .sub{font-size:var(--fs-xs);color:var(--txt3);font-family:var(--mono);
min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rsbody{overflow-y:auto;padding:14px}
.rssec{margin-bottom:18px}
.rssec h4{font-size:var(--fs-sm);color:var(--txt2);font-weight:600;margin-bottom:8px;
letter-spacing:.3px;display:flex;align-items:center;gap:7px}
.rssec h4::after{content:'';flex:1;height:1px;background:var(--line)}
.rsk{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}
.rsk .i{background:var(--bg3);border:1px solid var(--line);border-radius:7px;padding:8px 10px}
.rsk .i .k{font-size:var(--fs-2xs);color:var(--txt3);margin-bottom:3px}
.rsk .i .v{font-size:var(--fs-lg);font-family:var(--mono);font-weight:600;letter-spacing:var(--ls-n)}
.rsk .i .s{font-size:var(--fs-2xs);color:var(--txt3);margin-top:2px}
.rstbl{width:100%;border-collapse:collapse;font-size:var(--fs-xs)}
/* 这几张表列多，手机上宽度不够时**宁可横向滚动**也不能把数字裁掉。
   之前直接裁在容器里，"最大回撤"和后面几列在 390px 宽的屏上完全看不见，
   但页面不报错、也不溢出，属于最难发现的一类排版 bug。 */
.rstwrap{overflow-x:auto;-webkit-overflow-scrolling:touch}
.rstwrap::-webkit-scrollbar{height:4px}
.rstwrap::-webkit-scrollbar-thumb{background:var(--line);border-radius:2px}
/* 指标说明表是整段说明文字，该换行而不是横向滚。
   权重必须写成 .rstbl.indtbl，否则会被下面 .rstbl td 的 nowrap 盖掉。 */
.rstbl.indtbl td{white-space:normal}
.rstbl th{text-align:right;font-weight:500;color:var(--txt3);padding:5px 7px;
border-bottom:1px solid var(--line);font-size:var(--fs-2xs);white-space:nowrap}
.rstbl th:first-child,.rstbl td:first-child{text-align:left}
.rstbl td{padding:4px 7px;border-bottom:1px solid rgba(38,44,55,.5);
font-family:var(--mono);text-align:right;white-space:nowrap}
.rstbl tr:hover td{background:var(--bg3)}
.rsnote{font-size:var(--fs-xs);color:var(--txt2);line-height:1.85;background:var(--bg3);
border-left:2px solid var(--accent);border-radius:0 6px 6px 0;padding:9px 12px}
.rsnote b{color:var(--txt)}
.rsnote .warn{border-left-color:var(--up)}
/* ---- 第二批因子：净值图、敏感性网格 ---- */
.labchart{background:var(--bg3);border:1px solid var(--line);border-radius:8px;
padding:10px 12px 6px;margin-top:10px}
.labchart svg{display:block;width:100%;height:auto;overflow:visible}
.labchart .cap{font-size:var(--fs-2xs);color:var(--txt3);line-height:1.6;margin-top:6px}
.lablg{display:flex;gap:14px;font-size:var(--fs-2xs);color:var(--txt2);margin-bottom:4px;flex-wrap:wrap}
.lablg i{display:inline-block;width:15px;height:2.5px;vertical-align:middle;margin-right:5px;border-radius:2px}
/* 两期热力表并排，窄屏自动上下叠 */
.labgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:10px}
.labgrid .box{background:var(--bg3);border:1px solid var(--line);border-radius:7px;padding:8px 10px}
.labgrid .box h5{font-size:var(--fs-2xs);color:var(--txt3);font-weight:500;margin-bottom:6px}
.labgrid table{width:100%;border-collapse:collapse;font-size:var(--fs-xs);font-family:var(--mono)}
.labgrid th{font-size:var(--fs-2xs);color:var(--txt3);font-weight:400;text-align:center;padding:3px 2px}
.labgrid td{text-align:center;padding:4px 2px;border-radius:3px}
.labgrid td.n{color:var(--txt3)}
.labtabs{display:flex;gap:6px;margin:0 0 9px;flex-wrap:wrap}
.labtabs button{padding:4px 11px;font-size:var(--fs-xs);border-radius:14px;background:var(--bg3);
border:1px solid var(--line);color:var(--txt2);cursor:pointer;font-family:inherit}
.labtabs button.on{background:rgba(76,141,255,.15);border-color:var(--accent);color:var(--txt)}
.labtbl td.nm{text-align:left;font-family:inherit;color:var(--txt3);white-space:normal;
font-size:var(--fs-2xs);line-height:1.5;max-width:270px}
.labtbl td.fam{text-align:left;font-family:inherit;color:var(--txt3);font-size:var(--fs-2xs);white-space:nowrap}
/* ---- 因子明细：点一行展开构造方式 ---- */
.fxtbl tr.fxr{cursor:pointer}
.fxtbl tr.fxr.on td{background:rgba(59,130,246,.10)}
.fxtbl tr.fxx{display:none}
.fxtbl td.fxnm{text-align:left;color:var(--txt2);font-family:inherit;white-space:normal}
.fxdet td{padding:0 0 7px!important;border-bottom:1px solid var(--line)!important;
text-align:left!important;white-space:normal!important;font-family:inherit!important;background:transparent!important}
.fxd{background:var(--bg);border-left:2px solid var(--accent);border-radius:0 7px 7px 0;padding:10px 13px}
.fxdn{font-size:var(--fs-xs);color:var(--txt2);margin-bottom:5px}
.fxdn b{color:#0e7490;font-family:var(--mono);font-weight:600;margin-right:7px}
.fxds{font-size:var(--fs-xs);color:var(--txt2);line-height:1.7;margin-bottom:8px}
.fxf{font-family:var(--mono);font-size:var(--fs-2xs);color:#2a2f38;background:var(--bg3);
border:1px solid var(--line);border-radius:6px;padding:8px 10px;margin:0;
white-space:pre-wrap;word-break:break-word;line-height:1.75}
.rsmore{margin-top:9px;text-align:center}
.rsmore button{font-size:var(--fs-xs);padding:5px 14px;border-radius:6px}
.rssrc{font-size:var(--fs-2xs);color:var(--txt3);margin-top:10px;text-align:right}
/* /research 是独立页面：复用同一份 DOM，把遮罩层改成文档流里的整页布局。
   好处是因子面板只有一套 HTML 和一套渲染代码，不会出现「弹窗里对、页面上错」。 */
.rback{display:none;font-size:var(--fs-xs);color:var(--txt2);text-decoration:none;padding:2px 8px;
border:1px solid var(--line);border-radius:5px;white-space:nowrap}
.rback:hover{color:var(--txt)}
body.rsmode{overflow:auto}
body.rsmode .wrap{display:none}
body.rsmode #rsMask{position:static;inset:auto;display:block;background:none;padding:0;
max-width:1120px;margin:0 auto}
body.rsmode .rspanel{max-width:none;max-height:none;border:0;border-radius:0;
background:transparent;box-shadow:none;overflow:visible}
body.rsmode .rshd{position:sticky;top:0;z-index:5;background:var(--bg);
border-bottom:1px solid var(--line);padding:12px 20px}
body.rsmode .rshd b{font-size:var(--fs-md)}
body.rsmode .rback{display:inline-block;margin-right:2px}
body.rsmode .rshd .hx{display:none}
body.rsmode .rsbody{overflow:visible;padding:18px 20px 60px}
@media(max-width:700px){
  .rsbody{padding:10px}
  /* 窄屏：标题和返回按钮占一行，日期/样本区间整体降到第二行 */
  .rshd{flex-wrap:wrap;gap:4px 8px;padding:9px 12px}
  .rshd .sub{flex:1 1 100%;order:9;white-space:normal;line-height:1.5}
  .rstbl{font-size:var(--fs-2xs)}
  .rstbl th,.rstbl td{padding:3px 4px}
  /* 列多的表给个宽度下限：窄屏下让它横向滚动，而不是把数字挤成省略或直接裁掉。
     指标说明表是整段文字，折行更好读，所以单独放开。 */
  .rstwrap>.rstbl{min-width:480px}
  .rstwrap>.btbl{min-width:620px}
  .rstwrap>.fxtbl{min-width:540px}
  .rstwrap>.indtbl{min-width:0}
  .rstwrap>.ytbl{min-width:0}
  .rstwrap>.labtbl{min-width:680px}
  /* 表格右侧被裁一半的样子容易被当成本站坏了，标一句「能滑」。
     只对会横向滚动的那几张表显示，指标说明表换了行不需要。 */
  .rssec:has(.rstwrap>table:not(.indtbl)) > h4::after{
    content:'  ← 左右滑动看全部列';color:var(--txt3);font-weight:400;font-size:var(--fs-2xs)}
}

/* ---------- 板块地图 ---------- */
.smhead{display:flex;align-items:baseline;gap:6px 12px;flex-wrap:wrap;margin-bottom:8px;
  font-size:var(--fs-xs);color:var(--txt2)}
.smhead b{font-variant-numeric:tabular-nums}
/* 三组（A股/港股/跨境）各自可折起。组头一行放得下「几个板块/合计/最强/最弱/分化/涨跌」，
   收起后这行本身就是摘要，不用点开也能看个大概。 */
.sgrp{margin-top:9px}
.sgrp:first-child{margin-top:0}
.sghd{display:flex;align-items:center;gap:3px 10px;flex-wrap:wrap;cursor:pointer;
  padding:5px 9px;margin-bottom:6px;border:1px solid var(--line);border-radius:6px;
  background:var(--bg3);font-size:var(--fs-xs);color:var(--txt2);user-select:none}
.sghd:hover{border-color:#c3cad8}
.sghd .sgc{width:0;height:0;flex:none;margin-right:2px;
  border-left:4.5px solid var(--txt3);border-top:3.5px solid transparent;
  border-bottom:3.5px solid transparent;transform:rotate(90deg);transition:transform .12s}
.sgrp.fold .sghd .sgc{transform:rotate(0)}
.sghd .sgk{font-size:var(--fs-sm);font-weight:700;color:var(--txt);letter-spacing:var(--ls-t)}
.sghd .sgt{color:var(--txt3)}
.sghd .sgm{white-space:nowrap}
.sghd .sgm b{font-variant-numeric:tabular-nums}
/* 集中度后面那个小数字是「近一年分位」，不是百分比，所以做得比正文轻一档，
   避免被读成「集中 53.0% 的 89%」。 */
.sghd .sgm em{font-style:normal;color:var(--txt3);font-size:var(--fs-2xs);margin-left:2px}

@media(max-width:880px){.sghd .sgm.opt{display:none}}
.sgrp.fold .smgrid,.sgrp.fold .sdet,.sgrp.fold .scq{display:none}
.smgrid{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:6px}
@media(max-width:1180px){.smgrid{grid-template-columns:repeat(4,minmax(0,1fr))}}
@media(max-width:760px){
  .smgrid{grid-template-columns:repeat(3,minmax(0,1fr));gap:5px}
  .scell{padding:6px 7px 5px}
  .scell .sn{font-size:var(--fs-2xs)}
  .scell .sv{font-size:var(--fs-md)}
  .scell .ss{font-size:var(--fs-2xs);gap:2px}
  .scell .sbar{display:none}
}
.scell{border:1px solid var(--line);border-radius:7px;padding:7px 9px 6px;background:var(--bg2);
  cursor:pointer;position:relative;overflow:hidden}
.scell:hover{border-color:#c3cad8}
.scell.on{border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}
/* 主题分界：AI / 新能源是跨行业的，虚线上方是行业格、下方是主题格。
   边框也用虚线，一眼能看出「这两格不能和上面的加在一起」。 */
.sth{grid-column:1/-1;display:flex;align-items:center;gap:6px;margin:4px 0 0;
  padding-top:6px;border-top:1px dashed #d7dce5;font-size:var(--fs-2xs);color:var(--txt3)}
.sth b{color:var(--txt2);font-weight:600}
.scell.th{border-style:dashed}
.scell .sn{font-size:var(--fs-xs);color:var(--txt);display:flex;align-items:baseline;gap:4px}
/* 箭头紧跟板块名，不推到格子右边：右对齐时它正好落在「-3.25%」上方，
   读起来像涨跌幅的一部分。 */
.scell .sn .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.scell .sn .sd{flex:none;font-size:var(--fs-2xs);font-weight:700;
  font-variant-numeric:tabular-nums;letter-spacing:-.2px}
.scell .sv{font-size:var(--fs-lg);font-weight:700;line-height:1.3;font-variant-numeric:tabular-nums;
  letter-spacing:var(--ls-n);
  letter-spacing:-.2px}
.scell .ss{font-size:var(--fs-2xs);color:var(--txt3);margin-top:1px;
  font-variant-numeric:tabular-nums;display:flex;align-items:baseline;gap:3px}
.scell .ss .si{white-space:nowrap}
.scell .ss .sa{color:var(--txt3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.scell .sn .sd.up{color:var(--up)}
.scell .sn .sd.down{color:var(--down)}
.scell .sn .sd.na{color:var(--txt3);font-weight:400;opacity:.55}
.scell .sbar{height:3px;border-radius:2px;background:var(--bg3);margin-top:7px;overflow:hidden}
.scell .sbar i{display:block;height:3px;border-radius:2px;background:var(--txt3);opacity:.55}
.scell .sz{position:absolute;left:0;top:0;bottom:0;width:2.5px}
/* 板块格的悬浮读数。格子里只放得下「涨跌 / 涨跌家数 / 成交额」三个数；这一格
   占本组成交额多少、近一年走到什么分位，塞进格子会把 6 列网格撑散。原生 title
   要悬停一秒才冒出来、样式也不跟主题，还和「点开看指数明细」抢同一个鼠标停留，
   所以在页面级自己画一个：跟鼠标走，贴到视口边上自动翻向。 */
.smtip{position:fixed;left:0;top:0;z-index:1200;pointer-events:none;min-width:196px;
  max-width:260px;padding:8px 11px;border-radius:8px;background:var(--surface);
  border:1px solid var(--line2);
  box-shadow:0 8px 24px rgba(23,32,54,.16);font-size:var(--fs-xs);color:var(--txt2);
  line-height:1.5;opacity:0;transition:opacity .1s linear}
.smtip.on{opacity:1}
html[data-theme="dark"] .smtip{box-shadow:0 8px 24px rgba(0,0,0,.55)}
.smtip .tt{display:flex;align-items:baseline;gap:8px}
.smtip .tt b{font-size:var(--fs-sm);font-weight:700;color:var(--txt)}
.smtip .tt em{margin-left:auto;font-style:normal;font-weight:700;
  font-variant-numeric:tabular-nums;letter-spacing:-.2px}
.smtip .tt em.up{color:var(--up)}
.smtip .tt em.down{color:var(--down)}
/* 主指标单独一档、加一条虚线隔开：这一格「占 A 股多少」才是悬浮要看的东西，
   其余三行是它的注解，字号压回次级，眼球才有主次。 */
.smtip .tm{margin-top:6px;padding-top:6px;border-top:1px dotted var(--line2);
  display:flex;align-items:baseline;gap:8px;color:var(--txt2);white-space:nowrap}
.smtip .tm b{font-size:var(--fs-sm);font-weight:700;color:var(--txt);
  font-variant-numeric:tabular-nums;letter-spacing:-.2px}
.smtip .tr{display:flex;align-items:baseline;gap:16px;margin-top:3px;color:var(--txt3);
  white-space:nowrap}
.smtip .tr b{margin-left:auto;font-weight:600;color:var(--txt2);font-variant-numeric:tabular-nums}
.smtip .tr b.up{color:var(--up)}
.smtip .tr b.down{color:var(--down)}
.sdet{margin-top:9px;border-top:1px dashed var(--line);padding-top:7px;display:none}
.sdet.show{display:block}
.sdet .sdhd{font-size:var(--fs-xs);color:var(--txt3);margin-bottom:4px}
/* 明细两列：指数多的时候（新能源 6 条、计算机 19 条）单列会把面板拉得很长，
   两列在 1500px 下正好，窄屏退回单列。 */
/* 用多列而不是 grid：这一列是按涨幅排序的，要竖着读。grid 是行优先，
   第二行会跳到右边一列，读起来是横着串的。column-rule 顺带把两列分开。 */
.sdet .sdrwrap{column-count:3;column-gap:26px;column-rule:1px solid #d7dce5}
@media(max-width:1240px){.sdet .sdrwrap{column-count:2}}
@media(max-width:900px){.sdet .sdrwrap{column-count:1}}
.sdet .sr{display:flex;gap:9px;align-items:baseline;padding:3px 0;font-size:var(--fs-xs);
  border-bottom:1px dotted var(--line)}
.sdet .sr:last-child{border-bottom:0}
.sdet .sr .nm2{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sdet .sr .cd2{font-family:var(--mono);color:var(--txt3);font-size:var(--fs-2xs);width:52px;text-align:right}
.sdet .sr .v2{font-variant-numeric:tabular-nums;width:56px;text-align:right;font-weight:600}
.sdet .sr .a2{font-variant-numeric:tabular-nums;width:62px;text-align:right;color:var(--txt3)}
/* ---------- 盘中提醒 ----------
   提醒条仍挂在自选栏上（那是打开页面第一眼会看到的位置），但扫的是全市场，
   跟自选没有关系——所以原来那个「范围 自选/全市场」的开关删掉了，
   换成一个只读的「池 212」标签，点开说清池子怎么来的。
   底下那套异动列表是独立的一块：右下角浮标 + 右侧抽屉，不占页面纵向空间。 */
.alertbar{margin-left:auto;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.abtn{cursor:pointer;padding:2px 9px;border-radius:20px;border:1px solid var(--line);
  color:var(--txt2);background:var(--bg2);white-space:nowrap;font-size:var(--fs-xs);user-select:none}
.abtn:hover{border-color:#c3cad8}
.abtn.on{background:#fdeeee;border-color:#f3c7c7;color:#b02a2a}
.abtn.on i{display:inline-block;width:5px;height:5px;border-radius:50%;background:var(--up);
  margin-right:4px;vertical-align:1px}
.aset{display:none;align-items:center;gap:5px;color:var(--txt3);font-size:var(--fs-xs)}
.aset.show{display:inline-flex}
.aset input{width:40px;padding:1px 3px;font-size:var(--fs-xs);border:1px solid var(--line);
  border-radius:4px;background:var(--bg2);color:var(--txt);text-align:center;
  font-variant-numeric:tabular-nums}
.aset input:focus{outline:none;border-color:var(--accent)}
#alertBox{position:fixed;right:14px;top:14px;z-index:999;display:flex;flex-direction:column;
  gap:6px;pointer-events:none}
.aitem{background:var(--bg2);border:1px solid var(--line);border-left:3px solid var(--txt3);
  border-radius:6px;padding:7px 11px;box-shadow:0 3px 12px rgba(23,32,54,.1);font-size:var(--fs-sm);
  min-width:220px;max-width:300px;animation:ain .18s ease-out}
@keyframes ain{from{opacity:0;transform:translateX(10px)}to{opacity:1;transform:none}}
.aitem.up{border-left-color:var(--up)}
.aitem.dn{border-left-color:var(--down)}
.aitem b{font-size:var(--fs-sm);font-variant-numeric:tabular-nums}
.aitem small{display:block;color:var(--txt2);font-size:var(--fs-xs);margin-top:2px;line-height:1.4}

/* ---------- 今日异动：右下角浮标 + 右侧抽屉 ----------
   为什么不放在页面里当一块：这个页面已经有八个区块要滚了，再加一栏 150 条
   的流水，等于让「异动」变成第九个要读的东西。浮标只说「今天有几条」，
   想看才拉开——它是一个查询入口，不是一块仪表。

   tabular-nums 在浮标数字上尤其重要：从 9 变 10 的时候，等宽数字不会让圆圈
   左右抽动一下。 */
.evf{position:fixed;right:16px;bottom:18px;z-index:997;display:flex;align-items:center;
  gap:6px;padding:7px 13px 7px 11px;border-radius:22px;border:1px solid var(--line);
  background:var(--bg2);box-shadow:0 4px 16px rgba(16,24,40,.14);cursor:pointer;
  font-size:var(--fs-xs);color:var(--txt2);user-select:none;
  transition:box-shadow .16s ease,transform .16s ease}
.evf:hover{box-shadow:0 6px 22px rgba(16,24,40,.2);transform:translateY(-1px)}
.evf b{font-variant-numeric:tabular-nums;font-size:var(--fs-sm);color:var(--txt);font-weight:600}
.evf b.hit{color:var(--up)}
.evf i{width:6px;height:6px;border-radius:50%;background:var(--txt3);flex:none}
.evf i.live{background:var(--up);animation:evpulse 2.4s ease-in-out infinite}
@keyframes evpulse{0%,100%{opacity:1}50%{opacity:.35}}
.evf em{font-style:normal;color:var(--txt3);font-size:var(--fs-2xs)}

#evPanel{position:fixed;top:0;right:0;bottom:0;z-index:998;width:min(410px,100vw);
  background:var(--bg2);border-left:1px solid var(--line);box-shadow:-8px 0 32px rgba(16,24,40,.16);
  display:flex;flex-direction:column;transform:translateX(102%);
  transition:transform .22s cubic-bezier(.22,.8,.3,1);will-change:transform}
#evPanel.show{transform:none}
#evPanel .eh{padding:10px 12px;border-bottom:1px solid var(--line);display:flex;
  align-items:center;gap:8px;flex:none}
#evPanel .eh b{font-size:var(--fs-md)}
#evPanel .eh span{color:var(--txt3);font-size:var(--fs-xs)}
#evPanel .eh u{margin-left:auto;cursor:pointer;text-decoration:none;color:var(--txt3);
  font-size:var(--fs-xs);padding:2px 6px;border-radius:5px}
#evPanel .eh u + u{margin-left:0}
#evPanel .eh u:hover{color:var(--txt);background:var(--bg3)}
/* 日期切换：默认今天，往左能翻最近的交易日。存 5 个交易日是「一周」的实物，
   再长就要开始算本地存储容量，而回头看两周前的异动本来也没什么用。 */
#evPanel .ed{display:flex;gap:4px;padding:6px 12px 0;flex-wrap:wrap;flex:none}
#evPanel .ed a{cursor:pointer;padding:1px 7px;border-radius:11px;font-size:var(--fs-2xs);
  color:var(--txt3);border:1px solid transparent}
#evPanel .ed a:hover{background:var(--bg3)}
#evPanel .ed a.on{background:var(--sunken);border-color:var(--line);color:var(--txt)}
/* 降级横幅：基线没取到时量能与位置两类整块不判，清单看上去只是「今天没事」。
   这种事必须在列表顶上明说，藏在池子标签的 title 里等于没说。 */
#evPanel .ew{display:none;padding:6px 12px;font-size:var(--fs-2xs);line-height:1.55;
  color:var(--warn);background:var(--warn-bg);border-bottom:1px solid var(--warn-line);flex:none}
#evPanel .ew.on{display:block}
#evPanel .ew u{text-decoration:none;cursor:pointer;border-bottom:1px dashed currentColor}
#evPanel .ec{display:flex;gap:5px;padding:8px 12px;flex-wrap:wrap;flex:none;
  border-bottom:1px solid var(--line)}
#evPanel .ec a{cursor:pointer;padding:2px 8px;border-radius:12px;font-size:var(--fs-2xs);
  color:var(--txt2);border:1px solid var(--line);background:var(--bg1);user-select:none}
#evPanel .ec a:hover{border-color:var(--line2)}
/* 选中态用 --txt 反白：浅色主题下是深底浅字，深色主题下是浅底深字。
   写死 #fff 的话，深色主题会变成浅灰底白字，读不出来。 */
#evPanel .ec a.on{background:var(--txt);border-color:var(--txt);color:var(--bg2)}
#evPanel .ec a i{font-style:normal;opacity:.6;margin-left:3px;font-variant-numeric:tabular-nums}
#evPanel .eb{flex:1;overflow-y:auto;overscroll-behavior:contain}
/* 位置类按形态分组的小标题。位置类是「状态」，一次几十条，
   不分组的话「一年新高 3 条」和「MA20 上方 80 条」混在一起，读不出结构。 */
#evPanel .eg{padding:8px 12px 4px;font-size:var(--fs-2xs);color:var(--txt3);
  display:flex;align-items:baseline;gap:6px;background:var(--bg1);
  border-bottom:1px solid var(--line)}
#evPanel .eg i{font-style:normal;opacity:.65;font-variant-numeric:tabular-nums}
#evPanel .eg.more{cursor:pointer;justify-content:center;color:var(--txt2);
  padding:7px 12px;background:transparent;user-select:none}
#evPanel .eg.more:hover{background:var(--bg1);color:var(--txt)}
#evPanel .ei{padding:6px 12px;border-bottom:1px solid var(--line);font-size:var(--fs-xs);
  display:flex;gap:8px;align-items:baseline;border-left:2px solid transparent;
  cursor:pointer}
/* 行可点（开 K 线/分时），hover 得给个反馈，否则没人知道它能点 */
#evPanel .ei:hover{background:var(--bg1)}
#evPanel .ei.up{border-left-color:var(--up)}
#evPanel .ei.dn{border-left-color:var(--down)}
#evPanel .ei em{font-style:normal;color:var(--txt3);font-variant-numeric:tabular-nums;flex:none;
  font-size:var(--fs-2xs);width:34px}
#evPanel .ei u{text-decoration:none;flex:none;font-size:var(--fs-2xs);padding:0 4px;
  border-radius:3px;background:var(--sunken);color:var(--txt3);border:1px solid var(--line)}
#evPanel .ei s{text-decoration:none;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;
  white-space:nowrap}
/* 名称和描述之间必须有间隔：中文字符本身没有词边界，挤在一起会读成
   「计算机创一年新低0.751」。margin-right 比空格可靠（空格在中文字体里很窄）。 */
#evPanel .ei s b{font-weight:600;font-variant-numeric:tabular-nums;margin-right:6px}
#evPanel .ei s small{color:var(--txt3);margin-left:6px;font-size:var(--fs-2xs)}
#evPanel .empty{padding:26px 14px;text-align:center;color:var(--txt3);
  font-size:var(--fs-sm);line-height:1.7}
/* 手机：抽屉铺满，浮标往上让出底部安全区 */
@media(max-width:700px){
  .evf{right:12px;bottom:14px;padding:6px 11px 6px 9px}
  #evPanel{width:100vw}
}

/* ---------- 卡片基线（后写覆盖，不删任何类名） ----------
   页面里有 14 个"白底 + 1px 边框 + 圆角"的容器，圆角 7/8/9、内边距各不相同，
   彼此之间又没有底色差和阴影——结果就是二十几个方块糊在一张白纸上，看不出
   哪一块是一个单元。这里用一条共用规则把它们对齐，各容器只保留 padding 差异。

   为什么不删类名合并成一个：这些类名字符串散在 8800 行渲染函数里
   （class="mkbox" 8 处、scq 25 处、snt 29 处），删一个就得改半个文件。
   放在样式表末尾 = 同权重后写胜出，零 DOM 改动。
   但注意：padding / font-size / display 不写在这里，末尾规则会反过来
   覆盖掉媒体查询里的移动端降级。 */
.card,.oncard,.mkbox,.evtbox,.portbox,.dcard,.strend,.scq,.snt,
.trigrule,.labchart,.scell,.tbl{
  background:var(--surface);border:1px solid var(--cardline);
  border-radius:var(--r-md);box-shadow:var(--sh-1)}
/* 凹槽格（qcell）不跟着走白卡：它是卡内的小格子，白底会让三十多格碎成一片 */
.qcell{background:var(--sunken);border:1px solid var(--line);border-radius:var(--r-sm)}
/* 表格不参与抬升：它要的是"嵌在卡里的一块"，不是浮起来的一张卡。
   clip 而不是 hidden——hidden 会让 .tbl 变成滚动容器，表头吸顶就地失效。 */
.tbl{overflow:clip;box-shadow:none}
/* 卡里套表不再给第二层框。衍生品区原来是
   .sec(底) > .futgrid > .mkbox(边框) > .tbl(边框) > table，三层白底三层灰线，
   眼睛根本分不清哪层是哪个——现在压成一层。 */
.futgrid .mkbox .tbl{border:0;border-radius:0;background:transparent}
/* 凹陷层：卡内的小格用底色区分，不再加第二道边框。
   板块地图有三十多格，全做成白卡就成了三十个小白方块，碎得没法看——
   它们是一张密度图里的格子，不是三十张卡。持仓四格同理。 */
.qcell,.labchart,.hind .i,.rsk .i,.dchip,
.scell{background:var(--sunken);border-color:var(--line)}
.scell,.qcell{border-radius:var(--r-sm)}
/* 只有能点的卡才允许抬头。全站都加 hover 会把"可交互"这个信号稀释掉。
   格子抬头时翻成白底，跟"选中/聚焦"的直觉一致。 */
.dcard:hover{box-shadow:var(--sh-2);border-color:var(--line2)}
.scell:hover{background:var(--surface);box-shadow:var(--sh-2);border-color:var(--line2)}

/* ---------- 当日曲线：悬停读点 ----------
   曲线是一条边走边抬的线，读不出「10:15 那一刻到底多少家」——横轴刻度一小时
   才一格，盘中的弯折全落在格与格之间。悬停给的是同一时刻的四组数，加一条竖线
   对齐上下两图（副图的柱属于同一档时间，没有竖线就对不上是哪根柱）。
   十字光标提示这里能读点；touch-action:pan-y 让手机竖着滑还是滚页面。 */
.sntcv{cursor:crosshair;touch-action:pan-y}
.sntcv .cvhov{pointer-events:none}
.sntcv .cvhov .gl{stroke:var(--txt3);opacity:.5;stroke-width:1;stroke-dasharray:3 3}
.sntcv .cvhov .tipbg{fill:#15181d;opacity:.94}
/* 气泡里的字要比刻度亮：底色是深的，再套 --txt3 那种给白底用的灰就糊了。
   这几条都写成 .sntcv .cvhov 两段，靠权重压过上面的 .sntcv text。 */
.sntcv .cvhov text{fill:#e5e9f0;font-size:10px;letter-spacing:0}
.sntcv .cvhov text.tl{fill:#98a2b3}

/* ---------- 全市场清单：国家队名单的说明条 ----------
   名单来自定期报告，行情是今天的，两者差着半年。这行字存在的唯一理由是
   别让人把「17 只」当成实时持仓——所以报告期用正文色加粗，其余压成次级灰。
   没有 [hidden] 兜底：display:flex 会盖掉 hidden 自带的 display:none。 */
.statehint{display:flex;flex-wrap:wrap;gap:3px 12px;align-items:baseline;
  margin:0 0 10px;padding:8px 11px;border:1px solid var(--cardline);
  border-radius:var(--r-sm);background:var(--sunken);
  font-size:11.5px;line-height:1.55;color:var(--txt2)}
.statehint[hidden]{display:none}
.statehint b{color:var(--txt);font-weight:600}
.statehint span:last-child{margin-left:auto;color:var(--txt3);white-space:nowrap}
/* 说明条里的「合计申赎」：名单 24 只昨日的净申赎汇总，点开与单只列同一个
   弹窗（每日柱 + 累计折线）。做成一枚 chip 而不是一段纯文字，是因为它可点：
   纯文字没有可点的暗示，用户只会读那个数，不会知道还能看历史。
   颜色要单独压过上面的 .statehint b（那是给报告期加粗用的正文色）。 */
.statehint .stsum{display:inline-flex;align-items:baseline;gap:4px;padding:1px 8px;
  border:1px solid var(--cardline);border-radius:999px;background:var(--card);
  font:inherit;font-size:11px;line-height:1.55;color:var(--txt2);cursor:pointer;
  white-space:nowrap;font-variant-numeric:tabular-nums}
.statehint .stsum:hover{border-color:var(--line2);box-shadow:var(--sh-2)}
.statehint .stsum b{font-weight:600;color:var(--txt)}
.statehint .stsum b.up{color:var(--up)}
.statehint .stsum b.down{color:var(--down)}
.statehint .stsum i{font-style:normal;font-size:10.5px;color:var(--txt3)}
@media (max-width:700px){
  .statehint{gap:2px 8px;font-size:11px;padding:7px 9px}
  .statehint span:last-child{margin-left:0;white-space:normal}
}

/* ---------- 键盘焦点 ----------
   整站都是 div + onclick，键盘 Tab 过去原先没有任何可见反馈：全站 4 处
   outline:none 把默认框抹了，只有输入框靠 border 变色暗示，按钮和卡片完全是
   黑的。用 :focus-visible 不用 :focus——鼠标点按钮不该留一圈框，Tab 进来才该有。
   !important 是必须的：.aset input:focus 这类选择器权重 (0,2,1)，压得过
   :focus-visible (0,1,0)，靠"后写胜出"救不回来（同权重才成立）。
   outline 不参与盒模型，加粗也不会推挤布局。 */
:focus-visible{outline:2px solid var(--accent)!important;outline-offset:2px}
/* 输入框的框线往外扩会顶到相邻格线，改成内缩，看起来是"输入区在发光" */
input:focus-visible,textarea:focus-visible,select:focus-visible{outline-offset:-1px!important}

/* ---------- 减少动态效果 ----------
   系统开了「减弱动态效果」（前庭敏感 / 晕动症）时，过渡和动画只保留终态。
   三处 tooltip 的 opacity 过渡、按钮 .15s、折叠箭头 .12s 全压到 0.01ms。
   写 duration 而不是 transition:none：部分浏览器要等 transitionend 才走回调，
   直接 none 会让那些回调永远不触发。iteration-count:1 是给脉冲类动画兜底，
   否则 0.01ms 的循环会变成高频闪烁，比原来更难受。 */
@media(prefers-reduced-motion:reduce){
  *,*::before,*::after{
    animation-duration:.01ms!important;animation-iteration-count:1!important;
    transition-duration:.01ms!important;scroll-behavior:auto!important;
  }
}
/* ---- 恐贪指数 ----
   放在「短线情绪」区块最上面：这张是 0–100 的合成分，下面 snt 卡是各分项的
   原始读数。颜色语义沿用涨红跌绿：0 = 恐慌（绿）→ 100 = 贪婪（红）。 */
.fear{margin:0 0 8px;padding:11px 13px 8px;background:var(--bg2);border:1px solid var(--line);border-radius:8px}
.fearhd{display:flex;align-items:flex-end;gap:8px 22px;flex-wrap:wrap}
.fearmain{display:flex;align-items:flex-end;gap:10px;min-width:0}
.fearbig{font-size:46px;font-weight:700;line-height:.94;font-variant-numeric:tabular-nums;letter-spacing:-1.2px}
.feartx{display:flex;flex-direction:column;gap:2px;padding-bottom:2px}
.fearrow{display:flex;align-items:center;gap:6px}
.fearcap{font-size:var(--fs-xs);color:var(--txt3);font-weight:600;letter-spacing:.2px}
.fearband{font-style:normal;font-size:var(--fs-2xs);font-weight:700;padding:1px 6px;border-radius:4px;
  border:1px solid var(--line);background:var(--bg3);color:var(--txt2);white-space:nowrap}
.fearband.bd{color:var(--down-ink);background:var(--down-bg);border-color:var(--down-line)}
.fearband.bu{color:var(--up-ink);background:var(--up-bg);border-color:var(--up-line)}
.feardelta{font-size:var(--fs-2xs);color:var(--txt3);white-space:nowrap;font-variant-numeric:tabular-nums}
.feardelta i{font-style:normal;font-weight:600}
.feardelta i.up{color:var(--up)} .feardelta i.down{color:var(--down)}
.fearscale{flex:1 1 320px;min-width:250px;position:relative;padding-top:18px;padding-bottom:2px}
.fsbar{display:flex;height:9px;border-radius:5px;overflow:hidden}
.fsbar i{display:block;flex:1 1 20%}
.fsbar i:nth-child(1){background:#0b7d55}
.fsbar i:nth-child(2){background:#6aa892}
.fsbar i:nth-child(3){background:#b9c0cc}
.fsbar i:nth-child(4){background:#d9877f}
.fsbar i:nth-child(5){background:#c62f34}
.fsmark{position:absolute;top:7px;height:15px;width:0;border-left:2px solid var(--txt)}
.fsmark:before{content:'';position:absolute;left:-5px;top:0;border:5px solid transparent;border-top:0;border-bottom:7px solid var(--txt)}
.fsmark span{position:absolute;left:6px;top:-13px;font-size:11px;font-weight:700;font-variant-numeric:tabular-nums;
  background:var(--txt);color:var(--bg2);padding:0 5px;border-radius:4px;white-space:nowrap;line-height:1.5}
.fszones{display:flex;margin-top:6px;font-size:var(--fs-cap);color:var(--txt3)}
.fszones span{flex:1 1 20%;text-align:center;border-left:1px solid var(--grid);white-space:nowrap}
.fszones span:first-child{border-left:0}
.fearcv{display:block;width:100%;height:104px;margin:7px 0 0;overflow:visible}
.fearcv text{font-family:inherit}
.fearcs{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:9px;margin-top:8px}
@media(max-width:1150px){.fearcs{grid-template-columns:repeat(4,minmax(0,1fr))}}
@media(max-width:620px){.fearcs{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:560px){
  /* 窄屏：昨收 / 较昨收 / 有效天数 这行字比卡片宽，允许折行但不裁字 */
  .feardelta{white-space:normal;line-height:1.5}
  .fearscale{min-width:0;flex-basis:100%}
  .fszones span{font-size:9px}
}
.fcomp{min-width:0;border:1px solid var(--line);border-radius:7px;padding:6px 8px 5px;background:var(--bg1);--fc:var(--txt3)}
.fcomp.f0{--fc:var(--down-ink)} .fcomp.f1{--fc:var(--down)} .fcomp.f2{--fc:var(--txt2)}
.fcomp.f3{--fc:var(--up)} .fcomp.f4{--fc:var(--up-ink)}
.fct{display:flex;align-items:baseline;gap:6px}
.fct span{font-size:var(--fs-2xs);color:var(--txt2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fct b{margin-left:auto;font-size:17px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--fc);line-height:1.2}
.fbar{height:4px;border-radius:2px;background:var(--grid);margin:4px 0;overflow:hidden}
.fbar i{display:block;height:100%;min-width:2px;border-radius:2px;background:var(--fc)}
.fcn{font-size:var(--fs-cap);color:var(--txt3);line-height:1.5;min-height:2.9em}
.fearft{margin-top:7px;font-size:var(--fs-cap);color:var(--txt3);line-height:1.6}
</style>
</head>
<body>
<div class="wrap">
<header>
  <h1><span class="mk"><i></i><i></i><i></i></span><span class="tag">ETF<b>盯盘</b></span><em id="clock">--:--:--</em></h1>
  <div class="sp"></div>
  <span id="btnTheme" role="button" tabindex="0" title="切换深色 / 浅色（记住选择）"><b id="thIco">☾</b><u id="thTxt">深色</u></span>
  <a id="btnRs" href="/research" title="201 个因子的 IC 检验、样本外回测与 PE 策略">因子研究</a>
  <a id="btnHelp" href="/help" title="怎么看这个页面">使用说明</a>
</header>

<nav class="secnav" id="secNav" aria-label="区块导航">
  <a data-t="onCard">隔夜</a>
  <a data-t="sentiSec">情绪</a>
  <a data-t="secSec">板块地图</a>
  <a data-t="watchSec">自选</a>
  <a data-t="spdSec">急涨急跌</a>
  <a data-t="futSec">衍生品</a>
  <a data-t="rankSec">清单</a>
</nav>

<div class="oncard" id="onCard" style="display:none"></div>
<div class="oncard" id="asiaCard" style="display:none"></div>

<!-- 短线情绪独立成一区：它看的是全 A 个股（涨停/跌停/连板），和下面按 ETF
     成交额画的板块地图是两套口径。原先挂在板块地图的 A 股分组里，滚到那
     才能看见，而且一旦折叠 A 股就把情绪一起藏了。 -->
<div class="sec" id="sentiSec">
  <div class="sechd"><b>短线情绪</b><span class="n" id="sentiN">-</span>
    <span class="sync" id="btnSenti" title="丢掉缓存，按最新行情重算">重算</span></div>
  <div id="fearWrap"><div class="empty">正在读取恐贪指数…</div></div>
  <div id="sentiBody"><div class="empty">正在读取情绪数据…</div></div>
</div>

<div class="sec" id="secSec">
  <div class="sechd"><b>板块地图</b><span class="n" id="secN">-</span>
    <span class="sync" id="btnSec" title="丢掉缓存，按最新快照重算">重算</span></div>
  <div class="smhead" id="secHead"></div>
  <div class="secmeta" id="secMeta"></div>
  <div id="secBody"><div class="empty">正在读取行情…</div></div>
</div>

<div class="sec" id="watchSec">
  <div id="staleBar" class="stalebar" style="display:none"></div>
  <div class="sechd"><b>自选盯盘</b><span class="n" id="watchN"></span>
    <span class="io" id="btnIO" title="导出一行代码清单，或粘贴清单导入（只追加，不覆盖）">导入/导出</span></div>
  <div class="bar">
    <input id="addIn" placeholder="添加代码，支持逗号批量：510300,513180" style="width:290px">
    <button class="pri" id="btnAdd">添加</button>
    <button id="btnClear">清空</button>
    <span class="alertbar">
      <span class="abtn" id="btnAlert" title="页面开着的时候，出现异动就提醒你（浏览器通知 + 右上浮层）">提醒 关</span>
      <span class="abtn" id="poolTag" title="提醒扫的是全市场：同指数去重后的代表标的（一个指数一票，取 20 日均额最大的那只），再剔掉债券货币、只留 20 日均额 ≥5000 万的。跟自选没有关系。">池 <b id="poolN">-</b></span>
      <span class="aset" id="alertSet">
        量能≥<input id="aEvr" value="2.0">×
        涨跌≥<input id="aChg" value="1.5">%
        前<input id="aRank" value="5">名
        <span class="abtn" id="btnPerm" title="允许后，页面在后台也能弹系统通知">桌面通知</span>
      </span>
      <span class="abtn" id="btnTrig" title="自定义组合触发器：自己拼条件（距新高、量能、位置、溢价……），全部满足才提醒">触发器 0</span>
    </span>
    <span class="n" id="quoteTip" style="font-size:11.5px;color:var(--txt3)"></span>
  </div>
  <div class="tbl"><table>
    <thead><tr>
      <th class="l">代码</th><th class="l">名称</th><th>现价</th><th>涨跌%</th>
      <th class="hide-md" title="贡献最大的三只成分股。贡献 = 权重 × 今日涨跌（百分点），
按绝对值排——涨的时候看谁在拉，跌的时候看谁在砸">主要贡献</th>
      <th>涨跌</th>
      <th class="ctr">溢价率</th><th>IOPV</th><th>成交额</th><th>换手</th>
      <th class="hide-sm">振幅</th><th class="hide-sm">最高</th><th class="hide-sm">最低</th>
      <th class="ctr" style="width:36px"></th>
    </tr></thead>
    <tbody id="watchBody"><tr><td colspan="14" class="empty">加载中…</td></tr></tbody>
  </table></div>
</div>

<div class="sec">
  <div class="sechd"><b>今日变化</b><span class="n" id="evtN"></span></div>
  <div class="dnote">只看「相比昨天变了什么」，没发生事的标的不会出现——空白本身是信息。</div>
  <div class="split">
    <div class="evtbox" id="evtList"><div class="empty">正在读取历史…</div></div>
    <div class="portbox" id="portBox"><div class="empty">组合体检需要至少 2 只自选</div></div>
  </div>
</div>

<div class="sec" id="diagSec">
  <div class="sechd"><b>位置诊断</b><span class="n" id="diagN">-</span>
    <span class="sync" id="btnDiag" title="丢掉缓存，重新读一遍历史">重算</span></div>
  <div class="dnote">行情软件告诉你今天涨了多少；这一栏告诉你它站在近一年区间的什么位置、量能配不配合。</div>
  <div class="dgrid" id="diagGrid"><div class="empty">正在读取历史…</div></div>
</div>

<div class="sec" id="spdSec">
  <div class="sechd"><b>急涨急跌</b><span class="n" id="spdN">-</span>
    <span class="sync" id="btnSpd" title="立刻重算一次">刷新</span></div>
  <div class="dnote">上面那栏看「今天」，这一栏看「刚才」：过去几分钟谁在急拉、谁在急砸，量跟不跟得上。</div>
  <div class="mkbox">
    <div class="mtabs" id="spdTabs">
      <span class="mtab on" data-w="3">3 分钟</span>
      <span class="mtab" data-w="5">5 分钟</span>
      <span class="mtab" id="spdVol" title="量比低于 1.5 倍的不显示">只看放量</span>
    </div>
    <div class="spdgrid" id="spdGrid"><div class="empty">读取中…</div></div>
    <div class="spdnote" id="spdNote"></div>
  </div>
</div>

<div class="sec" id="futSec">
  <div class="sechd"><b>衍生品</b><span class="n" id="futN"></span>
    <span class="sync" id="btnFut" title="重新读一遍中金所实时行情">刷新</span></div>
  <div class="dnote">期货基差＝期货−现货，负数即贴水；期权用 <b>K＋购−沽</b> 合成一张期货，再和同月期货对照。年化按自然日折算，剩余不足 3 天不给——那时分母太小，算出来是噪音。</div>

  <div class="futgrid">
    <div class="mkbox">
      <div class="futttl"><b>期货基差</b><span id="futBasisSub">四象限是「持仓量变化 × 价格方向」的推断，不是交易所多空</span></div>
      <div class="tbl" id="futBasis"><div class="lskel"><i></i><i></i><i></i><span>读取中…</span></div></div>
    </div>

    <div class="mkbox">
      <div class="futttl"><b>股指期权合成基差</b><span id="futOptIdxSub">IO/MO/HO</span></div>
      <div class="tbl" id="futOptIdx"><div class="lskel"><i></i><i></i><i></i><span>读取中…</span></div></div>
    </div>

    <div class="mkbox">
      <div class="futttl"><b>ETF 期权合成基差</b><span id="futOptEtfSub">沪深 9 个标的</span></div>
      <div class="tbl" id="futOptEtf"><div class="lskel"><i></i><i></i><i></i><span>读取中…</span></div></div>
    </div>

    <div class="mkbox">
      <div class="futttl"><b>多空持仓</b><span id="futPosSub"></span></div>
      <div class="mtabs" id="futPosTabs">
        <span class="mtab on" data-p="live">盘中推断</span>
        <span class="mtab" data-p="settle">收盘结算</span>
      </div>
      <div class="tbl" id="futPos"><div class="empty">读取中…</div></div>
    </div>

    <div class="mkbox wide">
      <div class="futttl"><b>基差历史</b><span id="futHistSub"></span></div>
      <div class="mtabs" id="futHistTabs"></div>
      <div id="futHistChart"><div class="lskel"><i></i><i></i><i></i><span>读取中…</span></div></div>
    </div>
  </div>
</div>

<div class="sec" id="rankSec">
  <div class="sechd"><b>全市场清单</b><span class="n" id="listN"></span></div>
  <div class="bar">
    <span class="tag on" data-g="all">全部<b id="n-all"></b></span>
    <span class="tag" data-g="broad">宽基<b id="n-broad"></b></span>
    <span class="tag" data-g="cross">跨境<b id="n-cross"></b></span>
    <span class="tag" data-g="industry">行业主题<b id="n-industry"></b></span>
    <span class="tag" data-g="bond">债券<b id="n-bond"></b></span>
    <span class="tag" data-g="money">货币<b id="n-money"></b></span>
    <span class="tag" data-g="commodity">商品<b id="n-commodity"></b></span>
    <span class="tag on" id="dedupTag" title="同一跟踪指数的多只 ETF 只保留成交额最大的一只（搜索时同样生效，点名称后 ×N 展开全部）。点击切换">同指数去重<b id="n-dedup"></b></span>
    <span class="tag" data-g="state" id="stateTag" title="2025 年报前十大披露 + 2026 年科技方向增持指向的产品。点击只看这些 ETF">国家队<b id="n-state"></b></span>
    <input id="q" placeholder="搜索代码/名称">
    <select id="limitSel">
      <option value="50">前 50</option>
      <option value="100" selected>前 100</option>
      <option value="200">前 200</option>
      <option value="500">前 500</option>
      <option value="9999">全部</option>
    </select>
    <button id="btnProbe">源自检</button>
  </div>
  <div class="statehint" id="stateHint" hidden></div>
  <div class="tbl"><table>
    <thead><tr>
      <th class="l" data-sk="c" title="点击按代码排序">代码</th><th class="l" data-sk="n" title="点击按名称排序">名称</th>
      <th data-sk="p" title="点击按现价排序">现价</th><th data-sk="chg" title="点击按涨跌幅排序">涨跌%</th>
      <th class="ctr" data-sk="pm" title="点击按溢价率排序">溢价率</th><th data-sk="amt" title="点击按成交额排序">成交额</th>
      <th class="ctr" data-sk="sh" data-shd title="点击排序。净申购=份额变化×收盘价（折算日已修正）；去重行显示同指数合计。点开看每日柱状图">申赎</th><th data-sk="tr" title="点击按换手率排序">换手</th>
      <th class="hide-sm" data-sk="amp" title="点击按振幅排序">振幅</th><th class="hide-sm" data-sk="hi" title="点击按最高价排序">最高</th><th class="hide-sm" data-sk="lo" title="点击按最低价排序">最低</th>
      <th class="ctr" style="width:36px"></th>
    </tr></thead>
    <tbody id="listBody"><tr><td colspan="12" class="lskel"><i></i><i></i><i></i><span>正在取全市场行情…</span></td></tr></tbody>
  </table></div>
</div>

<!-- 使用说明是独立页（/help），整块在 .wrap 之外，见文件后面的 #hsMask -->


</div>
<div id="toast"></div>
<div id="alertBox"></div>
<!-- 今日异动：浮标只说条数，点开是右侧抽屉。
     列表默认是空的、浮标上是 0，这是对的——它要表达的就是「今天没什么事」。 -->
<!-- 日报浮标：在「异动」正上方，点开是 /report 独立页 -->
<a class="rpf" id="rpFloat" href="/report" title="每日收盘市场日报"><i></i><span>日报</span></a>
<div class="evf" id="evFloat" title="今日异动清单：量能、折溢价、位置、横截面，按类型筛">
  <i id="evDot"></i><b id="evN">0</b><span>异动</span><em id="evSub"></em>
</div>
<div id="evPanel">
  <div class="eh"><b>今日异动</b><span id="evHead"></span><u id="evClose">关闭</u></div>
  <div class="ew" id="evWarn"></div>
  <div class="ed" id="evDays"></div>
  <div class="ec" id="evCats"></div>
  <div class="eb" id="evBody"><div class="empty">正在读取…</div></div>
</div>

<div id="histMask">
  <div class="hpanel">
    <div class="hhd">
      <span id="hBack" title="返回成分（Esc 也行）">‹ 返回</span>
      <span class="nm" id="hName">-</span>
      <span class="cd" id="hCode"></span>
      <span class="px" id="hPx">-</span>
      <span class="ch" id="hChg"></span>
      <div class="hmodes" id="hMode">
        <b data-m="min">分时</b><b data-m="k">K线</b><b data-m="hold">成分</b><b data-m="val">估值</b>
      </div>
      <div class="htabs" id="hTabs">
        <span data-r="63">3M</span>
        <span data-r="126">6M</span>
        <span data-r="250" class="on">1Y</span>
        <span data-r="0">全部</span>
      </div>
      <button class="hx" id="hClose" title="关闭 (Esc)">×</button>
    </div>
    <div id="hStkCtx"></div>
    <div class="hsbar" id="hSbar">
      <span class="lb">副图</span>
      <span class="sg" id="hSubs">
        <b data-s="rsi" class="on">RSI</b><b data-s="macd">MACD</b><b data-s="vr">量比</b><b data-s="hvol">波动率</b><b data-s="atr">ATR</b><b data-s="pb">BOLL%B</b>
      </span>
      <span class="lb">叠加</span>
      <span class="sg" id="hOv">
        <b data-o="ma" class="on">均线</b><b data-o="boll">布林</b>
      </span>
      <span class="lb">口径</span>
      <span class="sg" id="hAdjSel">
        <b data-a="1" class="on">复权</b><b data-a="0">原始</b>
      </span>
    </div>
    <canvas id="histCv"></canvas>
    <div class="hhold" id="hHold">
      <div class="hholdhd" id="hHoldHd"></div>
      <div id="hHoldBody"></div>
    </div>
    <div class="hval" id="hVal">
      <div class="hvalhd" id="hValHd"></div>
      <div class="hvalbars" id="hValBars"></div>
      <canvas id="valCv"></canvas>
      <div class="hvalnote" id="hValNote"></div>
    </div>
    <div class="hleg" id="hLeg"></div>
    <div class="hind" id="hInd"></div>
    <div class="hnote" id="hNote"></div>
  </div>
</div>

<div id="ioMask">
  <div class="iobox">
    <div class="iohd"><b>自选清单</b>
      <button class="hx" id="ioClose" title="关闭 (Esc)" style="margin-left:auto">×</button></div>
    <div class="iobody">
      <div class="iotip">一行代码，逗号、空格或换行分隔，多余的字符会被忽略。
        导入<b>只追加</b>，不会删掉现有自选；重复的自动跳过。</div>
      <textarea id="ioTxt" spellcheck="false" placeholder="510300, 513180, 515880"></textarea>
      <div class="iobar">
        <button id="ioCopy">复制清单</button>
        <button class="pri" id="ioImport">导入清单</button>
        <span class="iom" id="ioMsg"></span>
      </div>
    </div>
  </div>
</div>

<div id="trigMask">
  <div class="iobox" style="max-width:680px">
    <div class="iohd"><b>自定义触发器</b>
      <button class="hx" id="trigClose" title="关闭 (Esc)" style="margin-left:auto">×</button></div>
    <div class="iobody">
      <div class="iotip">一条规则里的多个条件是<b>且</b>的关系，全部满足才算命中；从「不满足」
        变成「满足」的那一刻触发一次，同一条规则同一只 30 分钟内不重复响。
        触发器随顶部「提醒」开关一起工作，通知走同一条通道。
        带 ⏳ 的条件要等页面把该自选的历史拉完才生效（位置/量能类都从日线算）。</div>
      <div id="trigList"></div>
      <div class="iobar">
        <button class="pri" id="trigAdd">+ 新建规则</button>
        <span class="iom" id="trigMsg"></span>
      </div>
    </div>
  </div>
</div>

<div id="shMask">
  <div class="iobox" style="max-width:780px;flex:0 1 780px">
    <div class="iohd"><b id="shTitle">份额变化</b><span class="n" id="shSub" style="font-size:11.5px;color:var(--txt3)"></span>
      <button class="hx" id="shClose" title="关闭 (Esc)">×</button></div>
    <div class="iobody" id="shBody"><div class="iotip">读取中…</div></div>
  </div>
</div>

<div id="indMask">
  <div class="iobox">
    <div class="iohd"><b id="indTitle">行业成分股</b><span class="n" id="indSub" style="font-size:11.5px;color:var(--txt3)"></span>
      <button class="hx" id="indClose" title="关闭 (Esc)">×</button></div>
    <div class="iobody" id="indBody"><div class="iotip">读取中…</div></div>
  </div>
</div>

<!-- 使用说明页（/help）。与 #rsMask 同一套版式：整块在 .wrap 之外，hsmode 时
     连首页外壳一起收起，只留自己的 sticky 标题栏 + 返回。 -->
<div id="hsMask">
  <div class="hspanel">
    <div class="hshd">
      <a class="hsback" href="/">← 盯盘</a>
      <b>使用说明</b>
      <span class="sub">指标口径 · 数据来源 · 已知限制</span>
    </div>
    <div class="hsbody">
      <div class="helpbody">
        <p class="hlead">本页说明各区块的指标定义、计算口径与数据来源。指标均基于收盘后的日线或当日分钟线计算。配色沿用 A 股惯例，涨红跌绿，外盘数据同样处理。</p>

        <div class="hm"><h3>隔夜</h3>
        <p>美股收盘与外盘期货按赛道折算为对应 A 股 ETF 的隐含涨跌。映射关系挂在跟踪指数上，ETF 变更代码或简称不影响折算结果。行末的 <b>美债10年</b> 为美国 10 年期国债收益率，数值取收益率本身（非债券价格），变动以基点计，1bp = 0.01 个百分点；收益率上行通常压制高久期成长股的估值。</p></div>

        <div class="hm"><h3>亚太</h3>
        <p>四个 A 股与港股指数为当日实时，日经 225 与韩国 KOSPI 为当日已收盘或正在交易的最新价。点条目查看最近一个交易时段的分时与日线。行末的<b>微盘400</b>为自建：沪深剔 ST 后总市值最小的 400 只等权，盘中由全 A 快照实时合成，无分时与日线。</p></div>

        <div class="hm"><h3>隔夜与亚太的数字为什么可能与别处不同</h3>
        <p>这两行与条目弹窗的行情按覆盖范围从多个厂商分别取用。同一条目在各家的报价时点相差几秒到十几分钟，跨源的价格基准也可能不同——期货的涨跌以昨结算为基准，指数的涨跌以前收盘为基准。卡片与分时图不一致时，以卡片上带时间戳的报价为准。</p></div>

        <div class="hm"><h3>短线情绪</h3>
        <p>看的是全 A 个股的涨跌停。单个数字本身没有意义——涨停家数是单向往上累积的量，10:00 的 30 家和收盘的 80 家不是同一件事。所以按参照物分成三类：<b>昨日涨停池今日表现</b>（样本盘中固定，09:35 就能定调）、<b>封板率</b>（分子分母同为「到此刻」的累积量，比值抗时间）、<b>涨停 / 炸板 / 跌停家数</b>（只能与历史同刻对标）。</p>
        <ul>
          <li><b>晋级率</b>：昨日涨停池里今天又封住的占比。分母是池子大小，所以比家数可比；旁边的小字是它在近 250 个交易日里的分位。</li>
          <li><b>大面</b>：昨日涨停池里今日跌超 7% 的占比。这个指标二元性极强，0% 和 15% 是两个世界。</li>
          <li><b>分层</b>：同一批票按昨日板数切成首板与连板。整体红盘率会被池子结构加权——一波首板普涨日里九成是首板，龙头那几只的表现被稀释，分开看才知道是「接力资金撤了」还是「高位票自己在走」。</li>
          <li><b>一字 / T 字 / 换手</b>：一字板最低价即涨停价，全天买不到；T 字开过口又回封；换手板盘中才封上。三者之和等于涨停家数——一字板再多也和你没关系。</li>
          <li><b>炸而未崩</b>：炸板股里现价仍在 +7% 以上的只数。只看炸板家数分不清是主动分歧还是被动错杀。</li>
          <li><b>涨停行业</b>：38 家涨停散在 30 个行业里是普涨，挤在 3 个里是单赛道行情——同样是「涨停 38 家」，对第二天的意义正好相反。</li>
          <li><b>当日曲线</b>：红实线是今天到此刻为止的曾触板累积，灰虚线是近 14 个交易日同一时刻的中位数，中间那片是 25–75 分位。上方的线回答「今天比平常强还是弱」，弯曲的走势回答「在加速还是熄火」——同样 31 家曾触板，从 8 家一路冲上来和从 50 家掉下来，第二天的做法完全相反。</li>
          <li><b>曲线下方那排竖条</b>：<b>每 15 分钟新封了几家</b>，也就是「封板速度」。上面的曲线是「累积进度」——只说明今天到此刻一共走了多远，说明不了现在还有没有人往里冲。同样是 62 家，一路匀速堆上去和开盘半小时堆完再躺平，第二天的应对完全相反，区别只在这排柱子上。<br>三件事：<b>柱高＝这 15 分钟新增的家数</b>（右侧标了满格是几家，线性刻度，可以直接读）；<b>灰横＝历史同一时段的中位新增</b>；<b>深红柱表示比历史同期快、浅红表示慢</b>，不用比高度也能一眼看出后半场是熄火还是加速。柱子按速率换算，末档不满 15 分钟会折算，所以盘中最后一根不会因为窗口没走完就显得矮；末档与前一档相隔不足 3 分钟时干脆不画（会和前一根叠住），当前速度由下方「最近 15 分 +N 家」那行文字给。鼠标停在柱子上能看到具体数字。<br>涨停家数的当日轨迹只能靠本机采样画点（炸板池没有炸板时间，重建不出「此刻是否封住」），换台机器或清了缓存就没有这批点，曲线本身不受影响——它由服务端按两个池的首次封板时间回算，页面没打开的那些时段也在。</li>
          <li><b>曾触板同刻中位</b>：近 15 个交易日里，到同一时刻为止曾封上涨停的只数区间。这一项能从东财两个池精确重建，所以只有它配同刻对照。</li>
        </ul>
        <p>跌停不给同刻基准：跌停池只有「最后封板时间」，没有「首次跌停时间」，拿它重建盘中值是严格下界——11-13 收盘 33 家里 26 家当天开过板，10:00 重建值仅 2 家，比盘中真实的 5 家少一半以上，方向恰好是最坏的那种假恐慌。所以跌停只报绝对值，另配「昨日跌停池今日表现」做交叉验证。</p>
        <p>收盘后读到的是当日收盘数据；周末与节假日沿用最近一个完整交易日，标题右侧会写明日期。上游不可用时退回本地回算的日档，卡片上会标「（回算）」并说明缺了哪几项。</p></div>

        <div class="hm"><h3>板块地图</h3>
        <p>按跟踪指数聚合，同一指数只计一票（取成交额最大者）。若不去重，同指数发行数量多的板块会因权重堆叠而虚高，得到的是发行结构而不是资金轮动。A 股、港股、跨境分别计算分母。表内只含行业与主题类，宽基、债券、货币、商品不入表。附 250 个交易日占比曲线，用于判断当前占比处于扩张初期还是已过半程。</p></div>

        <div class="hm"><h3>位置诊断</h3>
        <p>指标全部取自日线收盘，不依赖当日涨跌，且均已通过样本外检验：</p>
        <ul>
          <li><b>位置</b>：现价在近 250 个交易日区间内的百分位。0 为区间新低，100 为区间新高。</li>
          <li><b>路径效率</b>：20 日净涨幅 ÷ 20 日累计路径长度。趋近 1 表示单边推进，趋近 0 表示区间震荡——后者在量能收缩时回吐更快。</li>
          <li><b>量能倍数</b>：当日成交额 ÷ 前 20 日日均成交额，盘中按已交易分钟折算为全天口径。</li>
        </ul>
        <p>三项交叉输出动作标签。标签为固定映射，不含预测成分。</p></div>

        <div class="hm"><h3>今日变化 / 组合体检</h3>
        <p>只输出相对上一交易日发生变化的标的：创新高、创新低、上穿或下破 80/20 分位、量能突变、距新高 1% 以内、溢价异常。未发生变化的标的不占行。</p>
        <p>组合体检取最近 60 个交易日日收益的两两相关系数，折算为有效独立仓位数 <code>n / (1 + (n−1)·ρ̄)</code>。10 只高相关标的，实际暴露可能仅相当于 2 个仓位。</p></div>

        <div class="hm"><h3>急涨急跌</h3>
        <p>用分钟线回溯涨速。样本池按成交额取前 40 只并按指数去重——涨速榜的增量信息在于可交易标的的异动，同指数多只重复上榜没有意义。</p></div>

        <div class="hm"><h3>衍生品</h3>
        <p>股指期货基差 = 期货 − 现货，负值为贴水。期权按 <b>K + 认购 − 认沽</b> 合成期货价格，与同月份期货对照，覆盖三个股指期权与九个 ETF 期权标的。年化收益按自然日折算，剩余期限不足 3 日不给值。三张表的 <b>Δ基差率</b> 口径一致：相对上一交易日同一合约的基差率变化，单位百分点，正为贴水收窄。四象限由持仓量变化与价格方向推断；中金所公布的是双边合计持仓，不构成多空归属。</p></div>

        <div class="hm"><h3>全市场清单</h3>
        <p>900 余只标的、12 列。点击表头排序，再次点击反向。两个口径需要单独说明：</p>
        <ul>
          <li><b>同指数去重</b>：同一指数默认只保留成交额最大的一只，搜索时同样生效（搜「科创50」只出代表一只；搜 6 位代码则保留该只本身）。名称后的 ×N 为当前有行情的同指数只数，点击展开对应行。</li>
          <li><b>申赎</b>：当日净申购金额 = 份额变化 × 收盘价。红色为净申购，绿色为净赎回，份额折算日已做修正。去重行显示同指数合计并标注「合」字，点击查看历史柱状图（2015 年以来，深市 2016-12 起），折算日柱顶标黄点。</li>
        </ul></div>

        <div class="hm"><h3>点开一只之后</h3>
        <p>分时图固定 240 格，午休不占位，以昨收为中轴上下对称。日线近 250 个交易日，含 MA、BOLL、RSI。成分穿透以当日<b>申购赎回清单（PCF）</b>为准：清单覆盖全部成分，权重按股数 × 昨收归一化、合计 100%，<b>贡献</b> = 权重 × 涨跌；合计与当日涨跌幅的差额来自现金差额与折溢价，属残差项。清单取不到时退回基金季报的前十大持仓，此时权重合计只有二三十个点，剩余部分整体记为「其余仓位」，含未披露持仓与现金。份额明细为该标的的申赎历史。</p></div>

        <div class="hm"><h3>因子研究</h3>
        <p>独立页面，含 201 个因子的 IC 检验、样本外回测与 PE 策略。另有一组先按指数去重再计算的因子，避免同指数多只 ETF 在横截面上重复投票、稀释 IC。</p></div>

        <div class="hm"><h3>提醒</h3>
        <p>页面保持打开时生效，通过浏览器通知投递。扫的是<b>全市场</b>：同指数去重后的代表标的（一个指数一票，取 20 日均额最大的那只），再剔掉债券货币、只留 20 日均额 ≥5000 万的，约 210 只。跟自选没有关系——自选只是恰好落在这个池子里的一个子集。</p>
        <p>逐只弹窗的只有三类，都是「指数解释不了的那部分」：<b>放量</b>（今日成交额按交易进度折算后 ≥2 倍 20 日均额，且涨跌 ≥1.5%、成交额 ≥5000 万——光放量不算事，套利和换仓也能把量拉起来）、<b>折溢价越界</b>（阈值按类别伸缩：跨境 8%、商品 1.8%、股票 1.2%。QDII 有额度限制，纳指日经这类常年溢价 3~6% 是结构性的，一个绝对值套所有类别等于对跨境天天响）、<b>横截面极端</b>（当日涨跌在池内 ≥99 分位且 ≥3%——用分位不用固定阈值，牛市里前 5 名是 +6%，震荡市里是 +2%）。</p>
        <p>右下角浮标是<b>今日异动</b>清单：上面三类之外，再加位置类（一年新高新低含逼近 1%、20 日新高新低、站上/跌破 MA20、连阳连阴 ≥3、布林上下轨），全部「边沿触发」——从不在变进入的那一刻记一条，否则普跌日一天 60 只创 20 日新低，列表没法看。清单一天一百多条，不弹窗，想看才拉开，保留 5 个交易日。基线来自每日收盘后生成的 etf_base.json；取不到时量能与位置两类静默关闭，只留横截面与折溢价。</p></div>

        <div class="hm"><h3>数据与口径</h3>
        <ul>
          <li>行情 60 秒刷新；日线于交易日 15:10 入库；份额 21:00 入库。沪市份额来自上交所报表，通常在 22:00 之后至次日才齐备，缺失交易日自动回补。</li>
          <li>申赎依据 T 日盘后登记的份额，盘中显示为上一交易日数据，表头标注日期。</li>
          <li>溢价率依赖 IOPV，仅东财源提供。</li>
        </ul></div>

        <div class="hm"><h3>已知限制</h3>
        <ul>
          <li>指数归属取自基金档案，新上市 ETF 可能尚未归组，此类不参与去重。</li>
          <li>部分债券 ETF 无日线数据，K 线与申赎为空。</li>
        </ul></div>
      </div>
    </div>
  </div>
</div>

<div id="rsMask">
  <div class="rspanel">
    <div class="rshd">
      <a class="rback" href="/">← 盯盘</a>
      <b>因子研究</b>
      <span class="sub" id="rsSub"></span>
      <button class="hx" id="rsClose" title="关闭 (Esc)" style="margin-left:auto">×</button>
    </div>
    <div class="rsbody" id="rsBody"></div>
  </div>
</div>

<!-- 市场日报（/report）：与 /help 同一套独立页形态，内容由 /api/report 动态渲染。 -->
<div id="rpMask">
  <div class="rppanel">
    <div class="rphd">
      <a class="rpback" href="/">← 盯盘</a>
      <b>市场日报</b>
      <span class="sub" id="rpSub">每日收盘生成</span>
      <span class="rpnav">
        <a id="rpPrev" title="更早一份">‹</a>
        <select id="rpDate" aria-label="选择日期"></select>
        <a id="rpNext" title="更新一份">›</a>
      </span>
    </div>
    <div class="rpbody" id="rpBody"><div class="rp-empty">正在读取…</div></div>
  </div>
</div>

<script>
'use strict';
var IDX_GROUPS = ${IDX_JS};
var RESEARCH = ${RESEARCH_JS};
var ALPHA_META = ${ALPHA_META_JS};
var LAB = ${LAB_JS};
var SEC_HIST = ${SEC_HIST_JS};
var MKT_HIST = ${MKT_HIST_JS};
var STATE_HOLD = ${STATE_JSON};
/* 名单 → 集合。筛选在每次重排都会跑，17 条用对象查表比数组 filter 便宜，
   也省得在渲染路径里再写一遍 indexOf。 */
var STATE_SET = (function(){
  var o = {};
  for (var i = 0; i < STATE_HOLD.list.length; i++) o[STATE_HOLD.list[i][0]] = STATE_HOLD.list[i][1];
  return o;
})();
var DEFAULT_WATCH = ['510300','159915','588000','513180','513120','513050','518880'];
var LS = 'etf_watch_v3';
var watch = loadWatch();

var DATA = [];                 // 全市场归一化数据
var STATS = null;
var LIVE = {};                 // 自选高频覆盖 {code: item}
var LIVE_TS = 0;               // 自选行情最近一次到的时刻（腾讯直连）
var g = 'all', limit = 100, kw = '';
/* 排序状态：k = 字段，d = -1 降序 / 1 升序。
   为什么不放在本地存储里：清单的默认视角是「成交额最大的在最上面」，
   上次点了「按最低价升序」第二天打开还是那个顺序，反而要手动改回来。 */
var SORT = { k: 'amt', d: -1 };
var DATA_SRC = '', DATA_TS = 0;
var lastP = {}, timerSlow = null, timerFast = null, timerSpd = null, timerT3 = null, timerMkt = null, retryTimer = null;
var timerFut = null;

/* ---------- 分类（浏览器端，带缓存；Worker 端做会吃掉 10ms CPU 预算） ---------- */
var GROUP_CACHE = new Map();
var RULES = [
  ['cross', ['恒生','港股','中概','纳指','标普','日经','德国','法国','东南亚','亚太','海外',
             '全球','美国','QDII','越南','沙特','印度','日本','韩国','中韩']],
  ['commodity', ['黄金','白银','豆粕','有色','能源化工','商品','原油','饲料','铜']],
  ['bond', ['债','政金','信用','国开','短融','融资','城投']],
  ['money', ['货币','现金','保证金','日利','添益','快线','快钱','理财','财富宝','金管家']]
];
var BROAD = ['沪深300','中证300','中证500','中证1000','中证2000','中证100',
             '上证50','科创50','创业板','科创','上证','深证','中证','A50','A500','A100',
             '红利','价值','成长','超大盘','180','大盘','中小板','双创'];
/* 「科创」「创业板」「中证」这些是**板块前缀**，不是宽基。名字里带「科创」的
   588170 科创半导体ETF 有 117 亿成交额，被 BROAD 的 '科创' 抓成宽基后整块从
   板块地图里消失——半导体一格只剩 54 亿，比通信传媒还小，方向读反。
   所以先认行业主题词，再退到宽基前缀。主题词命中即算行业，不管带不带「科创」。 */
var THEME = ['半导体','芯片','集成电路','存储','光刻','晶圆',
             '医药','医疗','生物','创新药','疫苗','中药','器械','健康','制药',
             '人工智能','算力','云计算','数据中心','大数据',
             '软件','计算机','信息技术','信创','数字经济',
             '通信','5G','互联网','传媒','游戏','影视',
             '光伏','电池','储能','新能源','风电','锂','碳中和','氢',
             '军工','航天','航空','国防','卫星','兵器',
             '证券','银行','保险','金融','非银','券商',
             '食品','饮料','白酒','消费','家电','旅游','零售','美容','纺织',
             '农业','畜牧','养殖','粮食','种植','饲料',
             '化工','有色','钢铁','煤炭','石油','天然气','稀有金属','矿业','建材','水泥',
             '地产','基建','建筑','工程机械','机械','工业','制造','机器人','汽车','智能驾驶',
             '电力','公用','水务','环保','燃气'];
function calcGroup(n){
  /* 「自由现金流」「300现金流」是因子策略，名字里的「现金」不是现金管理，
     别被下面的 money 规则抓走（会被显示成「货币」，还会被速度榜排除）。 */
  if (n.indexOf('现金流') >= 0 || n.indexOf('自由现金') >= 0) return 'broad';
  for (var i=0;i<RULES.length;i++){
    var ws = RULES[i][1];
    for (var j=0;j<ws.length;j++) if (n.indexOf(ws[j]) >= 0) return RULES[i][0];
  }
  for (var t=0;t<THEME.length;t++) if (n.indexOf(THEME[t]) >= 0) return 'industry';
  for (var k=0;k<BROAD.length;k++) if (n.indexOf(BROAD[k]) >= 0) return 'broad';
  return 'industry';
}
function group(n){
  var v = GROUP_CACHE.get(n);
  if (v) return v;
  v = calcGroup(n);
  GROUP_CACHE.set(n, v);
  return v;
}

/* ---------- 工具 ---------- */
function loadWatch(){
  try{ var s = localStorage.getItem(LS); if(s){ var a = JSON.parse(s); if(a && a.length) return a; } }catch(e){}
  return DEFAULT_WATCH.slice();
}

/* ---------- 自选云端存储（Workers KV） ----------
   本地先写，云端异步推，800ms 防抖——用户连点几下删除不会打出 5 个请求。
   云端未配置（Deno 无 KV、或 wrangler.toml 没绑）时静默降级为纯本地。 */
var WATCH_CLOUD = false;
var pushTimer = null;

/* 自选分桶用的匿名编号。
   不同的人打开同一个网址，各自有一份，互不覆盖——共用一份的话，
   陌生人一按「+」就把别人的自选改掉了。
   跨设备不再走链接（「同步」按钮已删，那条 /?u= 链接谁拿到谁能写），
   改用标题行的「导入/导出」：文本没有写权限可外泄。 */
var WATCH_UID = (function(){
  var LSK = 'etfUid';
  var u = '';
  try { u = localStorage.getItem(LSK) || ''; } catch (e) {}
  // 不再认 URL 上的 ?u=。以前是「复制一条带编号的链接给另一台设备」，等于把这份
  // 自选的写权限发给任何拿到链接的人；现在跨设备走导入/导出文本，没有写权限可外泄。
  u = String(u).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
  if (u.length < 6){
    u = 'u' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);
  }
  try { localStorage.setItem(LSK, u); } catch (e) {}
  return u;
})();

function watchUrl(){
  return '/api/watch?u=' + encodeURIComponent(WATCH_UID);
}

function saveWatch(){
  try{ localStorage.setItem(LS, JSON.stringify(watch)); }catch(e){}
  pushWatch();
}

function pushWatch(){
  if (!WATCH_CLOUD) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(function(){
    fetch(watchUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ list: watch })
    }).then(function(r){ return r.json(); }).then(function(j){
      if (!j.ok){ WATCH_CLOUD = false; refreshWatchUI(); }
    }).catch(function(){ WATCH_CLOUD = false; refreshWatchUI(); });
  }, 800);
}

/* 行情还没到就重绘自选表，会整表闪一下「未取到」——等 loadFull 之后再说 */
function refreshWatchUI(){
  if (DATA.length || Object.keys(LIVE).length) renderWatch();
}

function pullWatch(){
  if (!window.fetch) return Promise.resolve();
  return fetch(watchUrl()).then(function(r){ return r.json(); }).then(function(j){
    if (!j.ok){ WATCH_CLOUD = false; refreshWatchUI(); return; }
    WATCH_CLOUD = true;

    if (!j.exists){
      // 云端从没写过：把本地列表作为初始值推上去
      if (watch.length) pushWatch();
      refreshWatchUI();
      return;
    }
    // 云端写过：完全以云端为准。不做并集——并集会让别处删掉的标的重生。
    var cloud = j.list || [];
    if (cloud.join() !== watch.join()){
      watch = cloud;
      try{ localStorage.setItem(LS, JSON.stringify(watch)); }catch(e){}
      LIVE = {};
      refreshWatchUI();
      loadTXQuotes();
    } else {
      refreshWatchUI();
    }
  }).catch(function(){ WATCH_CLOUD = false; refreshWatchUI(); });
}
function toast(m){ var e=document.getElementById('toast'); e.textContent=m; e.classList.add('show');
  clearTimeout(toast._t); toast._t=setTimeout(function(){ e.classList.remove('show'); },2000); }
function fp(v){ return (v==null||!isFinite(v))?'-':Number(v).toFixed(3); }
function fpc(v){ if(v==null||!isFinite(v)) return '-'; return (v>0?'+':'')+Number(v).toFixed(2)+'%'; }
function famt(v){ if(!v||!isFinite(v)) return '-'; if(v>=1e8) return (v/1e8).toFixed(2)+' 亿';
  if(v>=1e4) return (v/1e4).toFixed(0)+' 万'; return String(Math.round(v)); }
/* 全 A 成交额在接口里是「亿元整数」（mkt.hist.a 和 /api/mkt 的 amt 同口径）。
   famt 是元口径，直接套会把 2 万亿写成 20000.00 亿，所以单独写一个。 */
function fyamt(v){
  if (!(v > 0) || !isFinite(v)) return '-';
  if (v >= 10000) return (v / 10000).toFixed(2) + ' 万亿';
  return Math.round(v).toLocaleString('en-US') + ' 亿';
}
function cc(v){ return v>0?'up':(v<0?'down':'flat'); }
/* 因子公式里有 < > 这类符号，直接塞进 innerHTML 会被当成标签咬掉半截 */
function esc(s){
  return String(s == null ? '' : s).replace(/[&<>"]/g, function(c){
    return c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;';
  });
}
function pbadge(p){
  if(p==null||!isFinite(p)) return '<span class="pm na">-</span>';
  var a=Math.abs(p), c='lo';
  if(a>=2) c='hi'; else if(a>=1) c='mid';
  return '<span class="pm '+c+'">'+(p>0?'+':'')+p.toFixed(2)+'%</span>';
}
function isOpen(){
  var d=new Date(), w=d.getDay();
  if(w===0||w===6) return false;
  var m=d.getHours()*60+d.getMinutes();
  return (m>=555&&m<=690)||(m>=780&&m<=905)||(m>=570&&m<=720)||(m>=780&&m<=970);
}

/* ---------- 同指数去重 ----------
   背景：538 只 ETF 里，沪深300 有 29 只、中证A500 有 40 只、科创50 有 20 只。
   盯盘时看这 40 只 A500 没有意义——它们跟踪同一个指数，日内涨跌幅几乎一样，
   区别只在跟踪误差、费率和盘口厚度。按成交额留一只就够，剩下的不提供新信息。

   映射来源：天天基金基金档案"跟踪标的"，逐只抓取 + 归一化。
   只有 2 只以上的指数才参与去重（单只的没有重复可言）。 */
var IX_OF = {};                // code -> 指数名
var IX_N  = {};                // 指数名 -> 该指数下 ETF 只数
(function(){
  for (var k in IDX_GROUPS){
    var arr = IDX_GROUPS[k];
    IX_N[k] = arr.length;
    for (var i=0;i<arr.length;i++) IX_OF[arr[i]] = k;
  }
})();

var DEDUP = true;              // 当前视图的去重开关（普通视图 / 国家队各记一份，见 DEDUP_MEM）
var KEEP = {};                 // 指数名 -> 当前保留的 code
var IXF = null;                // 当前展开的指数（点 ×N 标签进入，看该指数全部成员）

/* ---------- 国家队名单自己的同指数分组 ----------
   国家队不是「全市场按指数去重」的一个子集：名单只有 24 只，沪深300 在里面只有 4 只、
   上证50 只有 2 只。拿全市场的代表（KEEP）来套，会出现「代表不在名单里 → 一只是筛掉
   整个指数组」；拿全市场的成员数来标 ×N、拿全市场的同指数合计来填申赎，也都不等于
   这一行代表的东西。所以国家队单独一套：分组只取名单内成员，代表在名单内选（成交额
   最大，同样 15% 滞后），只数、展开、申赎合计、份额弹窗全部按名单内这几只算。 */
var ST_GRP = {};               // 指数名 -> [国家队名单里的 code]
var ST_IXOF = {};              // code -> 指数名（仅国家队名单内的）
var ST_KEEP = {};              // 指数名 -> 国家队名单内的当前代表 code
var ST_N = {};                 // 指数名 -> 当前快照里有行情的国家队成员数
(function(){
  for (var i = 0; i < STATE_HOLD.list.length; i++){
    var c = STATE_HOLD.list[i][0], ix = IX_OF[c];
    if (!ix) continue;
    (ST_GRP[ix] || (ST_GRP[ix] = [])).push(c);
    ST_IXOF[c] = ix;
  }
})();

/* 去重开关的记忆分两套：普通视图 / 国家队。进国家队不覆盖用户在普通视图的选择，
   退出也不把国家队的开关顺手写回普通视图（和之前的「强制关掉」正好相反）。 */
var DEDUP_MEM = { main: true, state: true };
/* 指数名 -> 当前快照里**真有行情**的成员数。
   徽章上的「×N」必须等于「点开能看到几行」，所以用它，不用静态映射的 IX_N。
   静态映射来自基金档案，里面有几类当天不会出现在行情里的成员：停牌、新发未上市、
   已清盘但档案还挂着。按 IX_N 画徽章就会出现「写着 ×10，点开只有 5 行」——
   用户报过这个 bug，而页面里没有任何东西能解释少了的那 5 只。 */
var LIVE_N = {};

/** 该指数当前能点开几只。快照没到（首次加载）时退回静态映射，别把徽章全抹了 */
function ixCount(ix){
  var n = LIVE_N[ix];
  return (n == null || n === 0) ? (IX_N[ix] || 0) : n;
}

function markKeep(items){
  // 选代表的顺序：
  //   1. 先只在"今天有成交"的里面挑，停牌/涨跌停封死的不该代表这个指数
  //   2. 有成交的按成交额挑；全组都没成交（盘前）才退到流通市值
  //   3. 带 15% 滞后：两只成交额差 2% 时不该每 60 秒换一次，看着像在闪
  var buckets = {}, i, x;
  for (i=0;i<items.length;i++){
    x = items[i];
    if (!x.ix) continue;
    (buckets[x.ix] || (buckets[x.ix] = [])).push(x);
  }
  LIVE_N = {};
  for (var b in buckets) LIVE_N[b] = buckets[b].length;
  var score = function(o){ return o.amt > 0 ? o.amt : (o.mc || 0); };

  for (var k in buckets){
    var list = buckets[k];
    var live = [];
    for (i=0;i<list.length;i++) if (list[i].amt > 0) live.push(list[i]);
    var pool = live.length ? live : list;

    var best = pool[0];
    for (i=1;i<pool.length;i++) if (score(pool[i]) > score(best)) best = pool[i];

    // 现任还在、也没停牌，且差距在 15% 以内 → 不换
    var cur = null;
    for (i=0;i<list.length;i++) if (list[i].c === KEEP[k]) cur = list[i];
    if (cur && cur.amt > 0 && score(cur) >= score(best) * 0.85) best = cur;

    KEEP[k] = best.c;
  }
  markStateKeep(items);
}

/* 国家队名单内的代表：只从名单成员里选，规则与全市场一致（先有成交、按成交额、
   15% 滞后），但结果存在 ST_KEEP，不碰 KEEP——两个视图互不影响。 */
function markStateKeep(items){
  var buckets = {}, i, x;
  for (i = 0; i < items.length; i++){
    x = items[i];
    if (!STATE_SET[x.c] || !x.ix || !ST_GRP[x.ix]) continue;
    (buckets[x.ix] || (buckets[x.ix] = [])).push(x);
  }
  ST_N = {};
  var score = function(o){ return o.amt > 0 ? o.amt : (o.mc || 0); };
  for (var k in buckets){
    var list = buckets[k];
    ST_N[k] = list.length;
    if (list.length < 2){ ST_KEEP[k] = list[0].c; continue; }
    var live = [];
    for (i = 0; i < list.length; i++) if (list[i].amt > 0) live.push(list[i]);
    var pool = live.length ? live : list;
    var best = pool[0];
    for (i = 1; i < pool.length; i++) if (score(pool[i]) > score(best)) best = pool[i];
    var cur = null;
    for (i = 0; i < list.length; i++) if (list[i].c === ST_KEEP[k]) cur = list[i];
    if (cur && cur.amt > 0 && score(cur) >= score(best) * 0.85) best = cur;
    ST_KEEP[k] = best.c;
  }
}

/** 是不是这个跟踪指数的代表标的（成交额最大的那只）。
    没抓到跟踪标的的（ix 为空）判断不了重复，一律算代表——
    宁可多扫一只，也不要把一只没人跟的票静默藏掉。 */
function isRep(x){
  return !x.ix || !KEEP[x.ix] || KEEP[x.ix] === x.c;
}

/** 国家队名单内是不是本组代表。名单外的代码（自选表里出现）一律按代表处理。 */
function stIsRep(x){
  if (!x.ix || !ST_IXOF[x.c]) return true;
  return !ST_KEEP[x.ix] || ST_KEEP[x.ix] === x.c;
}

function dedupCount(){
  // 去重后还剩几行：普通视图按全市场算，国家队只数名单内成员
  var n = 0, i, x, live = 0;
  if (g === 'state'){
    for (i = 0; i < DATA.length; i++){
      x = DATA[i];
      if (!STATE_SET[x.c]) continue;
      live++;
      if (!stIsRep(x)) n++;
    }
    return live - n;
  }
  for (i=0;i<DATA.length;i++) if (!isRep(DATA[i])) n++;
  return DATA.length - n;
}

/* ---------- 归一化：把两种源格式统一 ---------- */
/* 盘前（9:15 前）和停牌时，上游的当前价字段是 0.000，昨收字段还有值。
   早期版本直接判 p 为假就 continue，结果 9:30 之前打开页面只有 5 只——剩下 1712 只全被丢掉。
   现在用昨收兜底：价格显示昨收、涨跌 0，至少全市场结构看得见。 */
function normalize(src, raw){
  var out = [], i, x, p, pc, iopv;
  if (src === 'sina'){
    for (i=0;i<raw.length;i++){
      x = raw[i];
      if (!x.code) continue;
      pc = +x.settlement || 0;
      p = +x.trade || pc;
      if (!p) continue;
      out.push({ c:x.code, n:x.name, p:p, pc:pc, chg:(+x.changepercent || 0),
        amt:(+x.amount || 0), tr:(+x.turnoverratio || 0), hi:+x.high, lo:+x.low, op:+x.open,
        pre: !(+x.trade), mc: (+x.nmc || 0) * 1e4,
        iopv:null, pm:null, g:group(x.name), ix: IX_OF[x.code] || null });
    }
  } else {
    for (i=0;i<raw.length;i++){
      x = raw[i];
      if (!x.f12) continue;
      pc = +x.f18 || 0;
      p = +x.f2 || pc;
      if (!p) continue;
      iopv = +x.f441 || 0;
      out.push({ c:x.f12, n:x.f14, p:p, pc:pc, chg:(+x.f3 || 0), amt:(+x.f6 || 0), tr:(+x.f8 || 0),
        hi:+x.f15, lo:+x.f16, op:+x.f17,
        pre: !(+x.f2), mc: 0,
        iopv: iopv>0?iopv:null,
        pm: iopv>0 ? +(((p-iopv)/iopv)*100).toFixed(2) : null,
        g:group(x.f14), ix: IX_OF[x.f12] || null });
    }
  }
  return out;
}

function computeStats(items){
  var up=0,down=0,flat=0,amt=0;
  for (var i=0;i<items.length;i++){
    var x=items[i];
    if (x.chg>0) up++; else if (x.chg<0) down++; else flat++;
    amt += x.amt;
  }
  return { up:up, down:down, flat:flat, amt:amt, count:items.length };
}

function groupCounts(){
  var c = {all:DATA.length, broad:0, cross:0, industry:0, bond:0, money:0, commodity:0};
  for (var i=0;i<DATA.length;i++){ var k=DATA[i].g; if(c[k]!=null) c[k]++; }
  return c;
}

/* ---------- 板块地图 ----------
   为什么按「跟踪指数」聚合而不是按 ETF 名：
   中证A500 有 40 只 ETF、沪深300 有 29 只、半导体主题下 6 个不同的指数。
   直接对 ETF 求平均，权重被「同指数发得多」的板块吃掉，看到的不是轮动而是发行数量。
   所以先把 ETF 归到指数（一个指数只出一票），再按指数归到板块。

   2026-11-07 第三次重划：分三组（A股 / 港股 / 跨境），各组独立分母。
   为什么必须拆——A 股和港股同用一个分母时，半导体 41.8% 会被港股 190 亿稀释成 30.3%，
   这个数既不表示 A 股内部分布，也不表示港股内部分布；跨市场涨跌幅同样不可比
   （汇率、交易时段、投资者结构都不同），混排出来的「最强/最弱」没有意义。

   A 股用申万一级做骨架，按 ETF 实际供给合并/拆分：
   1) 通信与传媒拆开。光模块/CPO 是通信设备，游戏影视才是传媒；
   2) 半导体从电子里单列。ETF 供给上半导体占电子类绝大多数，合起来等于只剩半导体；
   3) 上游与中游分开。资源＝有色/煤炭/石油石化（申万上游），
      材料＝化工/钢铁/建材（申万中游材料），机械＝机械设备/电网设备，
      地产基建＝地产/建筑。原来把钢铁、建材塞进「资源」，读起来像上游涨价，
      实际是地产链，方向会读反。
   港股按同一套行业口径分格（互联网/科技/医药/金融/消费/汽车/红利/地产）。
   跨境只按国家分（美国/日本/德国/欧洲/东南亚/印度/沙特/巴西/韩国/全球），不做行业。

   商品价格指数（黄金9999、上海金、原油、豆粕）三组都不进：那是金价油价，不是行业。
   宽基、风格（红利/价值/成长/现金流）、债券、货币同样不进——它们不回答「钱往哪条线走」。 */
var SEC_GROUPS = [
  { g:'A股', code:'a', defs:[
    ['半导体',   ['半导体','芯片','集成电路','存储','光刻','晶圆','封测']],
    ['电子',     ['消费电子','面板','PCB','元件','光学','安防','物联网','电子']],
    ['通信',     ['通信','5G','光模块','光通信','CPO','运营商','电信']],
    ['传媒',     ['传媒','游戏','影视','动漫','出版','广告','院线','文化']],
    ['计算机',   ['软件','计算机','信息技术','信创','云计算','大数据','网络安全',
                  '数字经济','金融科技','操作系统','数据库','工业互联网']],
    ['人工智能', ['人工智能','算力','数据中心','AI'], 1],
    ['医药',     ['医药','医疗','生物','创新药','疫苗','中药','器械','健康','制药']],
    ['汽车',     ['汽车','智能驾驶','汽零']],
    ['光伏',     ['光伏','太阳能']],
    ['电池储能', ['电池','储能','锂']],
    ['新能源',   ['新能源','风电','核电','氢','碳中和','低碳'], 1],
    ['军工',     ['军工','航天','航空','国防','卫星','兵器','船舶']],
    ['金融',     ['证券','银行','保险','金融','非银','券商']],
    ['消费',     ['食品','饮料','白酒','消费','家电','家用电器','旅游','零售','美容',
                  '纺织','酒店','免税','轻工','家居','酒']],
    ['农业',     ['农业','畜牧','养殖','粮食','种植','饲料','农牧渔','种业']],
    ['资源',     ['有色','煤炭','石油','天然气','石化','稀土','稀有金属','矿业',
                  '能源','黄金','油气']],
    ['材料',     ['化工','钢铁','建材','水泥','玻璃','新材料']],
    ['机械',     ['机械','工程机械','机床','机器人','工业','制造','装备','电网',
                  '电力设备','工业母机']],
    ['地产基建', ['地产','基建','建筑']],
    ['公用环保', ['电力','公用','水务','环保','燃气','运输','物流','港口','高速',
                  '交运','航运']]
  ]},
  { g:'港股', code:'hk', defs:[
    ['港股互联网', ['互联网','中国互联网','电商']],
    ['港股医药',   ['医药','医疗','生物','创新药','疫苗','中药','器械','健康']],
    ['港股科技',   ['科技','信息技术','半导体','芯片','软件','云计算','通信']],
    ['港股金融',   ['金融','银行','保险','证券','非银']],
    ['港股消费',   ['消费','食品','饮料','家电','旅游','零售','美容']],
    ['港股汽车',   ['汽车','汽零']],
    ['港股红利',   ['红利','高股息','股息','低波']],
    ['港股地产',   ['地产','建筑','基建']]
  ]},
  { g:'跨境', code:'x', defs:[
    // 中韩半导体 513310 一天 121 亿，占跨境一半以上。它一半仓位是 A 股半导体、
    // 一半是韩国，不是「配置韩国」，塞进韩国格会让韩国凭空变成跨境第一大市场。
    // 单列成跨境主题，和 A 股的 AI/新能源一样不进分母。
    ['中韩半导体', ['中韩'], 1],
    ['美国',   ['纳斯达克','纳指','标普500','标准普尔','标普油气','S&P','MSCIUSA',
                '美国','美股','道琼斯']],
    ['日本',   ['日经','东京','日本','东证']],
    ['德国',   ['德国','法兰克福','DAX']],
    ['欧洲',   ['法国','欧洲','英国','意大利','西班牙','荷兰']],
    ['东南亚', ['东南亚','越南','泰国','印尼','马来西亚','新加坡']],
    ['印度',   ['印度']],
    ['沙特',   ['沙特']],
    ['巴西',   ['巴西']],
    ['韩国',   ['韩国','中韩']],
    ['全球',   ['全球','海外','亚太','世界','亚洲','新兴市场']]
  ]}
];
/* 港股判定词。任一命中即进港股组，且不再进 A 股组——否则「中证港股通信息技术综合」
   会被「信息技术」抓进 A 股计算机，「中证港股通医药」会被「医药」抓进 A 股医药。
   「恒生A股XX」是恒生编的 A 股行业指数（恒生A股电网设备），判定前先摘掉品牌前缀。 */
var SEC_HK = ['恒生','港股通','港股','中概','中国互联网','香港','H股','港币'];
/* 商品价格指数：黄金9999 一天 37.8 亿，进「资源」会占 68%，把有色/化工全盖住。
   只挡纯商品指数名——「中证沪深港黄金产业股票」是黄金股，仍算资源。 */
var SEC_COMMOD = ['黄金9999','上海金','白银','原油','豆粕','商品'];
var SEC_CACHE = {};
function secClass(ix){
  var v = SEC_CACHE[ix];
  if (v !== undefined) return v;
  var probe = ix.indexOf('恒生A股') >= 0 ? ix.split('恒生A股').join('') : ix;
  var i, j;
  /* 名字里同时带两个行业的词时，defs 的顺序会替你做决定，而它常常做错。
     「国证商用卫星通信产业」先撞上「通信」（defs 第 3 位），可它装的是卫星制造、
     发射、地面站——跟光模块/CPO/运营商不是一条线。留在通信格里，卫星这条线
     +6% 会把通信整格抬上去，同时军工那边白丢一个当日最强的指数。
     「中证卫星产业」「中证全指航空航天」本来就走军工格，这里只是把同类补齐。
     写成函数内的局部数组（不是外面的 var）是因为 pipeline/gen_sec_hist.mjs
     用文本切片抽 secClass 整段去重算历史日档，写在外面会抽不到。 */
  var FIX = [['卫星', '军工'], ['商业航天', '军工']];
  for (i=0;i<SEC_COMMOD.length;i++){
    if (probe.indexOf(SEC_COMMOD[i]) >= 0){ SEC_CACHE[ix] = null; return null; }
  }
  var isHK = false;
  for (i=0;i<SEC_HK.length;i++) if (probe.indexOf(SEC_HK[i]) >= 0){ isHK = true; break; }
  // 港股只跟港股组比；非港股先比跨境、再比 A 股——海外行业指数不能进 A 股同名格
  var order = isHK ? ['hk'] : ['x','a'];
  v = null;
  for (var m=0;m<order.length && !v;m++){
    var G = null;
    for (var gi=0;gi<SEC_GROUPS.length;gi++) if (SEC_GROUPS[gi].code === order[m]) G = SEC_GROUPS[gi];
    if (!G) continue;
    // 先按纠偏表定夺，表里没有的才回到 defs 顺序
    for (i=0;i<FIX.length && !v;i++){
      if (probe.indexOf(FIX[i][0]) < 0) continue;
      for (j=0;j<G.defs.length;j++){
        if (G.defs[j][0] === FIX[i][1]){
          v = { g:G.g, code:G.code, k:G.defs[j][0], th:G.defs[j][2] ? 1 : 0 };
          break;
        }
      }
    }
    if (v) break;
    for (i=0;i<G.defs.length;i++){
      var ws = G.defs[i][1];
      for (j=0;j<ws.length;j++){
        if (probe.indexOf(ws[j]) >= 0){
          v = { g:G.g, code:G.code, k:G.defs[i][0], th:G.defs[i][2] ? 1 : 0 };
          break;
        }
      }
      if (v) break;
    }
  }
  SEC_CACHE[ix] = v;
  return v;
}

var SECS = [], SEC_OPEN = null;
/* 哪些格子是「主题」（跨行业）。占比分母要把它们剔出去，否则 AI 的成交额
   既算在自己头上、又通过成分股算在半导体/通信/计算机里，分母被撑大。 */
var THEME_KEYS = {};

/* 每日板块成交额日档：存下来的三十二个数字（A股 20 + 港股 7 + 跨境 5），
   用来回答「钱在进还是在出」。
   为什么比「占比」不比「绝对额」——盘中 10:30 的 3 亿和昨天全天的 8 亿不是一回事，
   直接比会得出「缩量」的错误结论。占比（板块 ÷ 行业合计）里分子分母同受时间进度
   影响，比值基本抵消。它衡量的是「钱有多集中在这条线」，不是「放了多大成交量」。
   这也是唯一能做的：没有历史分钟数据（新浪 minline 只给当天），「昨日同期」算不出来。 */
var SEC_BASE = null, SEC_SAVE_TS = 0, SEC_REQ = false;

function loadSecBase(){
  return fetch('/api/secdaily').then(function(r){ return r.json(); }).then(function(j){
    if (j && j.ok && Array.isArray(j.days)){
      SEC_BASE = j.days;
      SEC_EXTRA = null;                 // 日档换了，增量的缓存作废
      // 盘子已经画出来了（用户先看了页面、日档后到）：重画一次，让曲线尾巴接上
      if (SEC_OPEN) renderSectors();
      else renderSecMeta();             // 体检里的「板块日档」要等这份才完整
    }
    return SEC_BASE;
  }).catch(function(){ return null; });
}

/* 最近一个完整交易日的全 A 快照（集中度 / 宽度 / 涨跌家数），给四象限卡片的
   「今天」那个点用。60 秒边缘缓存。
   注意它不再是「盘中实时」：集中度要逐只个股按行业加总，Worker 端翻不完 56 页
   个股列表，所以由管线在收盘后算一次，接口只读结果。盘中看到的是昨晚那根，
   卡片上的日期标签会如实写成「11-12 收盘」。 */
var MKT_REQ = false, MKT_RETRY = null, MKT_AT = 0;

/* 情绪卡：与四象限同频（30 秒），但两者互不依赖——/api/senti 挂了不该让
   集中度卡片跟着停，所以是各自加载、各自 replaceChild。 */
var SENTI = null, SENTI_REQ = false, SENTI_RETRY = null, SENTI_OPEN = null;
var SENTI_CV_REQ = false;   // 曲线独立请求在飞，避免重算连点时叠起来

function repaintSenti(){
  var body = document.getElementById('sentiBody');
  if (!body) return;
  // 30 秒一刷会把整块重建，展开着的「判定依据」要跟着活下来，否则每次刷新都收起
  var old = body.querySelector('#sentiCard');
  var wasOpen = !!(old && old.classList.contains('open'));
  body.innerHTML = sentiCard();
  var nw = body.querySelector('#sentiCard');
  if (nw && wasOpen) nw.classList.add('open');
  /* 重建会把曲线那张 svg 换成新的，悬停中的气泡跟着一起没了。鼠标没动的时候
     看起来就像「悬停坏了」，所以重建后按上次的坐标把气泡接回来。 */
  cvHovRestore();
  var n = document.getElementById('sentiN');
  if (n){
    var S = SENTI;
    /* 时点全部交给状态槽：盘中是「截至 10:40」，收盘是「截至 11-20 收盘」。
       标题里只剩「读取中 / 暂不可用」这类状态词，两个时刻不再挤在一行里。 */
    n.textContent = !S ? '读取中' : !S.ok ? '暂不可用' : '';
    var st = (!S || !S.ok) ? null
      : S.mode === 'live' ? (S.snapAt || '')
        : (S.d || '').slice(5) + ' 收盘' + (S.src === 'hist' ? '（回算）' : '');
    /* 收盘数据也要交代"什么时候算的"：S.d 是 11-20，但这段文字是今天 10:48 算的。
       不写这一句，读者会以为整块是 11-20 那天生成的。 */
    stampN('sentiN', st, 'daily');
  }
  paintFear();                     // 情绪数据一换，恐贪指数的实时分项也要跟着重算
}

function loadSenti(force){
  if (SENTI_REQ) return;
  if (force){ SENTI = null; SENTI_REQ = false; SENTI_CV_REQ = false; SENTI_CV_TRY = 0; repaintSenti(); }
  SENTI_REQ = true;
  // 不走浏览器缓存：盘中是 30 秒一变，被缓存 120 秒就等于不刷新了。
  // 服务端的 Cache-Control 仍然生效（那是给边缘节点的），这里只挡浏览器。
  return fetch('/api/senti', { cache: 'no-store' }).then(function(r){ return r.json(); }).then(function(j){
    SENTI_REQ = false;
    // ok:false 也照常渲染：卡片会写「暂时取不到」，比留个空壳诚实
    SENTI = j || null;
    /* 采样必须在 repaintSenti 之前：曲线图要拿这批点画散点，
       画完再记就等于永远差一个点，而且第一次打开时一个点都没有。 */
    sntRecord(SENTI);
    repaintSenti();
    // 曲线晚一步到：主数据先落屏，这张图自己再等 3 秒，不挡着看家数
    loadSentiCurve();
    return SENTI;
  }).catch(function(){
    SENTI_REQ = false;
    if (!SENTI_RETRY){
      SENTI_RETRY = setTimeout(function(){ SENTI_RETRY = null; loadSenti(); }, 20000);
    }
    return null;
  });
}

/* 横竖屏切换时重画曲线：viewBox 是按屏宽选的，不重画就会用桌面的坐标去挤
   手机的宽度，刻度先糊成一团。防抖 300ms，转屏过程里只画一次。 */
var _sntRz = 0;
window.addEventListener('resize', function(){
  if (!SENTI || !SENTI.curve) return;
  clearTimeout(_sntRz);
  _sntRz = setTimeout(function(){ repaintSenti(); }, 300);
});

/* 当日曲线单独取。慢（服务端要打两次 push2ex，CF 出口实测 3.5 秒），
   所以不并进 /api/senti：卡片上那些数字不需要等池子，等它就意味着首屏空 3.5 秒。
   收盘态不用发这个请求——后端已经把基准表里那一天的整条序列带回来了。
   失败重试两次（间隔 3 秒）：push2ex 偶发超时，而卡片 30 秒才重画一次，
   不自己重试的话这一格要空到下一个周期，看起来就是「老是读不出来」。 */
var SENTI_CV_TRY = 0;
function loadSentiCurve(){
  if (SENTI_CV_REQ || !SENTI || !SENTI.ok || SENTI.curve) return;
  SENTI_CV_REQ = true;
  var q = (SENTI.touch > 0 ? '?touch=' + SENTI.touch : '');
  function again(){
    if (SENTI_CV_TRY >= 2) return;
    SENTI_CV_TRY++;
    setTimeout(function(){ loadSentiCurve(); }, 3000);
  }
  fetch('/api/senti/curve' + q, { cache: 'no-store' })
    .then(function(r){ return r.json(); })
    .then(function(j){
      SENTI_CV_REQ = false;
      // 失败就不画：空着比画一条错的强，反正下面的文字指标都还在
      if (j && j.ok && j.curve){ SENTI_CV_TRY = 0; SENTI.curve = j.curve; repaintSenti(); }
      else again();
    })
    .catch(function(){ SENTI_CV_REQ = false; again(); });
}

/* 情绪卡。四行，读法从「已定局」到「还在动」：
   ① 昨日涨停池今日表现（样本固定，09:35 就定调）
   ② 昨日跌停池今日表现（样本固定，跌停侧唯一的干净指标）
   ③ 今日涨停 / 曾触 / 炸板 / 跌停（过程量，只报绝对数）+ 曾触板的同刻中位
   ④ 连板梯队 + 三份名单入口
   没有「当前涨停 N 家」与「历史此刻 N 家」并排：两者口径不同（前者是收盘仍
   封住的，后者是到此刻曾触板的），并排一定会被读成两个平行的事实。同刻对照
   只挂在曾触板上——那才是能精确重建的那个量。 */
/* ---- 恐贪指数 ----
   「短线情绪」区块最上面那张合成分。250 天分项分位与原始序列来自 /api/fear；
   盘中的原始值直接取 SENTI / MKT_NOW / FUT——页面本来就在轮询这三个接口，
   不再单开上游。分位规则必须和服务端 fearRankAt 一致：<=、近 250 个有效值、
   样本 <60 不出分；一个用 <、一个用 <= 就会差出一两分。 */
var FEAR = null, FEAR_REQ = false, FEAR_RETRY = null, FEAR_AT = 0;

function fearMean(a){
  var s = 0, c = 0;
  for (var i = 0; i < a.length; i++){ var x = a[i]; if (x != null && isFinite(x)){ s += x; c++; } }
  return c ? s / c : null;
}
function fearRank(arr, v){
  if (!arr || arr.length < 60 || v == null || !isFinite(v)) return null;
  var c = 0, n = 0;
  for (var i = 0; i < arr.length; i++){
    var x = arr[i];
    if (x == null || !isFinite(x)) continue;
    n++; if (x <= v) c++;
  }
  return n >= 60 ? c / n * 100 : null;
}
function fearCls(s){ return s == null ? 'f2' : s < 20 ? 'f0' : s < 40 ? 'f1' : s < 60 ? 'f2' : s < 80 ? 'f3' : 'f4'; }
function fearBand(s){
  if (s == null) return ['—', ''];
  if (s < 20) return ['极度恐慌', 'bd'];
  if (s < 40) return ['恐慌', 'bd'];
  if (s < 60) return ['中性', ''];
  if (s < 80) return ['贪婪', 'bu'];
  return ['极度贪婪', 'bu'];
}
function fearSnapMin(M){
  if (M && M.snapAt){
    var p = String(M.snapAt).split(':');
    if (p.length === 2){
      var hh = parseInt(p[0], 10), mm = parseInt(p[1], 10);
      if (isFinite(hh) && isFinite(mm)) return hh * 60 + mm;
    }
  }
  var d = new Date();
  return d.getHours() * 60 + d.getMinutes();
}
/* 盘中成交额折算：用 /api/fear 带回来的分时进度（4 天平均的分钟累计占比）。
   09:45 前不启用——此时进度只有 0.15 左右，任何数除以它都会被放大成「放量」。 */
function fearProgAt(H, M){
  if (!M || M.mode !== 'live') return 1;
  var mm = fearSnapMin(M);
  if (mm < 585) return 0;
  if (H.prog && H.prog.length){
    var k = mm - 570;
    if (k < 0) return 0;
    if (k >= H.prog.length) return 1;
    return H.prog[k];
  }
  return dayProgress();
}

function fearCalc(){
  var H = FEAR, S = SENTI, M = MKT_NOW, F = FUT;
  if (!H || !H.ok) return null;
  if (!M) return null;                   // 日档模式只要日期，实时模式下面还要求 SENTI
  var R = H.raw || {};
  /* 历史日档是否已经把「今天」写进去了（盘后管线追平 / 次日早间快照）。
     是的话，20 日均额和基差基准（昨日 c30）都要往前挪一格，否则今天会被当成自己的基准。 */
  var todayInHist = !!(M.d && H.d && H.d[H.d.length - 1] === M.d);
  /* 日档已含今天（盘后落库 / 次日早间）就直接用日档分项与合成分。
     收盘后 /api/senti 仍是新浪快照现算的，盘后还会被修订（涨停 65→66→67、
     曾触板 98→92→94），封板率这种分布很窄的分项能差 20 分，导致卡片与
     历史曲线对不上（2026-12-24 出现过 38.0 / 39.6 / 39.4 三个版本）。
     以日档为准后，卡片数字 = 曲线最后一点。 */
  if (todayInHist && H.comp && H.tot && H.comp.br){
    var ai = H.d.length - 1, RR = H.raw || {};
    if (H.tot[ai] != null && H.comp.br[ai] != null){
      function av(k){
        var a = RR[k];
        var v = a ? a[ai] : null;
        return (v == null || !isFinite(v)) ? null : v;
      }
      function pc2(v){ return v == null ? '—' : (v * 100).toFixed(1) + '%'; }
      var defs = [
        ['br',    '涨跌宽度',     '上涨占比 ' + pc2(av('br'))],
        ['seal',  '封板率',       '封板率 ' + pc2(av('seal'))],
        ['prem',  '昨涨停池承接', '红盘 ' + pc2(av('rRed')) + ' · 大面 ' + pc2(av('rBig'))],
        ['still', '昨跌停池承接', '仍跌停 ' + pc2(av('still'))],
        ['amt',   '量能比',       av('amt') == null ? '—' : av('amt').toFixed(2) + '× 20 日均'],
        ['basis', '基差 · 30d',   av('b1') == null ? '—' : '1日 ' + (av('b1') >= 0 ? '+' : '') + av('b1').toFixed(2) + 'pct'],
        ['pcr',   '期权 PCR',     av('pcr') == null ? '—' : 'IO/MO/HO 均值 ' + av('pcr').toFixed(2)],
      ];
      var aout = [], avs = [];
      for (var di = 0; di < defs.length; di++){
        var dk = defs[di][0], ds = H.comp[dk] ? H.comp[dk][ai] : null;
        aout.push({ k: dk, label: defs[di][1], s: (ds == null || !isFinite(ds)) ? null : +ds, raw: defs[di][2] });
        if (ds != null && isFinite(ds)) avs.push(+ds);
      }
      var atot = +H.tot[ai];
      var ayc = ai > 0 ? H.tot[ai - 1] : null;
      return {
        total: atot, comps: aout, yclose: ayc,
        delta: ayc != null ? Math.round((atot - ayc) * 10) / 10 : null,
        valid: H.meta ? H.meta.valid : null,
        when: (M.d || '').slice(5) + ' 收盘',
        ncomp: avs.length, archived: true,
      };
    }
  }
  if (!S) return null;                   // 实时重算必须有情绪快照
  var out = [];
  function push(k, label, s, raw){
    out.push({ k: k, label: label, s: (s == null || !isFinite(s)) ? null : Math.round(s * 10) / 10, raw: raw });
  }
  /* 1 涨跌宽度 */
  if (M.stockUp != null && M.stockDn != null && (M.stockUp + M.stockDn) > 0){
    var br = M.stockUp / (M.stockUp + M.stockDn);
    push('br', '涨跌宽度', fearRank(R.br, br),
      '上涨 ' + M.stockUp + ' / 下跌 ' + M.stockDn + ' = ' + (br * 100).toFixed(1) + '%');
  } else push('br', '涨跌宽度', null, '全市场快照缺家数');
  /* 2 封板率 */
  if (S.zt != null && S.touch > 0){
    var slv = S.zt / S.touch;
    push('seal', '封板率', fearRank(R.seal, slv),
      '涨停 ' + S.zt + ' / 曾触板 ' + S.touch + ' = ' + (slv * 100).toFixed(1) + '%');
  } else push('seal', '封板率', null, S.touch === 0 ? '今日无曾触板' : '等待情绪快照');
  /* 3 昨涨停池承接 = 红盘率分位 与 大面率分位反号 的平均 */
  if (S.prem && S.prem.n > 0 && S.prem.red != null && S.prem.big != null){
    var pr = fearRank(R.rRed, S.prem.red / 100), pb = fearRank(R.rBig, S.prem.big / 100);
    push('prem', '昨涨停池承接', (pr == null || pb == null) ? null : (pr + 100 - pb) / 2,
      '红盘 ' + S.prem.red + '% · 大面 ' + S.prem.big + '%（' + S.prem.n + ' 只）');
  } else push('prem', '昨涨停池承接', null, '昨日涨停池样本不足');
  /* 4 昨跌停池承接；样本不足 10 只跳过（一只继续跌停就是 10%+） */
  if (S.yprem && S.yprem.n >= 10 && S.yprem.still != null){
    var ps = fearRank(R.still, S.yprem.still / 100);
    push('still', '昨跌停池承接', ps == null ? null : 100 - ps,
      '仍跌停 ' + S.yprem.still + '%（' + S.yprem.n + ' 只）');
  } else if (S.yprem) push('still', '昨跌停池承接', null, '样本 ' + S.yprem.n + ' 只 · 不足 10 只跳过');
  else push('still', '昨跌停池承接', null, '昨日无跌停');
  /* 5 量能比：成交额 ÷ 前 20 日均额。盘中按分时进度折算出全天估算 */
  if (M.amt > 0 && R.a && R.a.length >= 20){
    var aBase = todayInHist ? R.a.slice(-21, -1) : R.a.slice(-20);
    var m20 = aBase.length >= 20 ? fearMean(aBase) : null;
    var pg = fearProgAt(H, M);
    var mmn = fearSnapMin(M);
    if (pg > 0.15 && m20 > 0 && (M.mode !== 'live' || mmn >= 585)){
      var est = M.amt / pg;
      var rr = est / m20;
      push('amt', '量能比', fearRank(R.amt, rr),
        rr.toFixed(2) + '× 20 日均（' + (M.mode === 'live' ? '估全天 ' + fyamt(est) : '全天 ' + fyamt(est)) + ' ÷ 20日 ' + fyamt(m20) + '）');
    } else push('amt', '量能比', null, '09:45 前不计');
  } else push('amt', '量能比', null, '成交额缺数');
  /* 6 基差：30 天恒定到期年化的 1 日变化分位；水平值只展示、不进分 */
  var fv = [], ov = [];
  if (F && F.cm && F.opt){
    var fp = ['IF', 'IC', 'IH', 'IM'];
    for (var fi = 0; fi < fp.length; fi++){ var c1 = F.cm[fp[fi]]; if (c1 && c1.v != null) fv.push(c1.v); }
    var op = ['IO', 'MO', 'HO'];
    for (var oi = 0; oi < op.length; oi++){
      var rws = F.opt.filter(function(x){ return x.p === op[oi] && x.bp != null && x.dte > 0; })
        .sort(function(a, b){ return a.dte - b.dte; });
      if (!rws.length) continue;
      var bp30 = null;
      if (rws[0].dte > 30) bp30 = rws[0].bp;
      else {
        for (var rj = 0; rj < rws.length - 1; rj++){
          if (rws[rj].dte <= 30 && rws[rj + 1].dte >= 30){
            bp30 = rws[rj].bp + (rws[rj + 1].bp - rws[rj].bp) * (30 - rws[rj].dte) / (rws[rj + 1].dte - rws[rj].dte);
            break;
          }
        }
        if (bp30 == null) bp30 = rws[rws.length - 1].bp;
      }
      ov.push(bp30);
    }
  }
  var cbi = (R.c30 ? R.c30.length : 0) - (todayInHist ? 2 : 1);
  var cbase = R.c30 && cbi >= 0 ? R.c30[cbi] : null;
  if (F && fv.length >= 3 && ov.length >= 2 && cbase != null){
    var fm = fearMean(fv), om = fearMean(ov);
    var liveC = (fm + om) * 365 / 60;
    var chg = liveC - cbase;
    var bdir = chg >= 0 ? (liveC < 0 ? '贴水收窄' : '升水走阔') : (liveC < 0 ? '贴水走阔' : '升水收窄');
    push('basis', '基差 · 30d', fearRank(R.b1, chg),
      '30d ' + liveC.toFixed(2) + '% · 1日 ' + (chg >= 0 ? '+' : '') + chg.toFixed(2) + 'pct（' + bdir + '）');
  } else push('basis', '基差 · 30d', null, '等待期指/期权实时');
  /* 7 期权 PCR 近月，反向计分 */
  var pcs = [];
  if (F && F.opt && F.opt.length){
    var pp = ['IO', 'MO', 'HO'];
    for (var pi = 0; pi < pp.length; pi++){
      var prs = F.opt.filter(function(x){ return x.p === pp[pi] && x.pcr != null; })
        .sort(function(a, b){ return a.dte - b.dte; });
      if (prs.length) pcs.push(prs[0].pcr);
    }
  }
  if (pcs.length >= 2){
    var pv = fearMean(pcs), ppc = fearRank(R.pcr, pv);
    push('pcr', '期权 PCR', ppc == null ? null : 100 - ppc,
      'IO/MO/HO 近月 ' + pcs.map(function(x){ return (+x).toFixed(2); }).join(' / ') + ' → ' + pv.toFixed(2));
  } else push('pcr', '期权 PCR', null, '等待期权链');
  var vs = [];
  for (var vi = 0; vi < out.length; vi++) if (out[vi].s != null) vs.push(out[vi].s);
  var total = vs.length ? Math.round(vs.reduce(function(a, b){ return a + b; }, 0) / vs.length * 10) / 10 : null;
  /* 昨收：日档最后一条若已是今天（盘后管线追平），往前退一格 */
  var hi = H.d.length - 1;
  if (M.d && H.d[hi] === M.d) hi--;
  var yc = hi >= 0 ? H.tot[hi] : null;
  return {
    total: total, comps: out, yclose: yc,
    delta: (total != null && yc != null) ? Math.round((total - yc) * 10) / 10 : null,
    valid: H.meta ? H.meta.valid : null,
    when: (M.mode === 'live' && M.snapAt) ? (M.snapAt + ' 盘中估算') : (M.mode === 'close' ? ((M.d || '').slice(5) + ' 收盘') : ''),
    ncomp: vs.length,
  };
}

function fearSparkPts(H, live, today){
  var idx = [];
  for (var i = 0; i < H.tot.length; i++) if (H.tot[i] != null) idx.push(i);
  var lastIsToday = !!(today && H.d[H.d.length - 1] === today);
  var take = lastIsToday ? idx.slice(-61, -1) : idx.slice(-60);
  var pts = [];
  for (var k = 0; k < take.length; k++) pts.push({ d: H.d[take[k]], v: H.tot[take[k]], live: false });
  if (live != null) pts.push({ d: today || '', v: live, live: true });
  else if (lastIsToday && idx.length){ var li = idx[idx.length - 1]; pts.push({ d: H.d[li], v: H.tot[li], live: false }); }
  return pts;
}

function fearSvg(pts, W){
  var n = pts.length;
  if (n < 2) return '';
  var x0 = 34, x1 = W - 8, yb = 92, k = 0.8;
  function X(i){ return x0 + (x1 - x0) * i / (n - 1); }
  function Y(v){ return yb - v * k; }
  var line = '', fill = 'M ' + X(0).toFixed(1) + ',' + yb, i;
  for (i = 0; i < n; i++){
    var px = X(i).toFixed(1), py = Y(pts[i].v).toFixed(1);
    line += (i ? ' L ' : 'M ') + px + ',' + py;
    fill += ' L ' + px + ',' + py;
  }
  fill += ' L ' + X(n - 1).toFixed(1) + ',' + yb + ' Z';
  var h = '<svg class="fearcv" viewBox="0 0 ' + W + ' 110" preserveAspectRatio="none">'
    + '<defs><linearGradient id="fgd" x1="0" y1="0" x2="1" y2="0">'
    + '<stop offset="0" stop-color="#0b7d55" stop-opacity=".14"/><stop offset=".5" stop-color="#8b95a5" stop-opacity=".08"/>'
    + '<stop offset="1" stop-color="#c62f34" stop-opacity=".14"/></linearGradient></defs>'
    + '<rect x="' + x0 + '" y="12" width="' + (x1 - x0) + '" height="80" fill="url(#fgd)"/>'
    + '<g stroke="var(--grid)" stroke-width="1">';
  [20, 40, 60, 80].forEach(function(v){ var y = Y(v).toFixed(0); h += '<line x1="' + x0 + '" x2="' + x1 + '" y1="' + y + '" y2="' + y + '"/>'; });
  h += '</g>';
  [20, 40, 60, 80].forEach(function(v){ h += '<text x="' + (x0 - 4) + '" y="' + (Y(v) + 3).toFixed(0) + '" text-anchor="end" font-size="10" fill="var(--txt3)">' + v + '</text>'; });
  h += '<path d="' + fill + '" fill="rgba(37,99,235,.06)"/>'
    + '<path d="' + line + '" fill="none" stroke="#2563eb" stroke-width="1.6"/>';
  if (pts[n - 1].live){
    h += '<path d="M ' + X(n - 2).toFixed(1) + ',' + Y(pts[n - 2].v).toFixed(1) + ' L ' + X(n - 1).toFixed(1) + ',' + Y(pts[n - 1].v).toFixed(1)
      + '" fill="none" stroke="#2563eb" stroke-width="1.6" stroke-dasharray="3 3"/>'
      + '<circle cx="' + X(n - 1).toFixed(1) + '" cy="' + Y(pts[n - 1].v).toFixed(1) + '" r="3.2" fill="#2563eb"/>';
  }
  var imin = -1, imax = -1;
  for (i = 0; i < n; i++){
    if (pts[i].live) continue;
    if (imin < 0 || pts[i].v < pts[imin].v) imin = i;
    if (imax < 0 || pts[i].v > pts[imax].v) imax = i;
  }
  function mark(ix, up){
    if (ix < 0) return '';
    var x = X(ix), y = Y(pts[ix].v);
    if (x < x0 + 45 || x > x1 - 70) return '';
    var col = up ? 'var(--up)' : 'var(--down)';
    var ty = up ? Math.max(9, y - 7) : Math.min(106, y + 14);
    return '<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="2.6" fill="' + col + '"/>'
      + '<text x="' + x.toFixed(1) + '" y="' + ty.toFixed(0) + '" text-anchor="middle" font-size="10" fill="' + col + '">'
      + pts[ix].d.slice(5) + ' ' + pts[ix].v.toFixed(1) + '</text>';
  }
  h += mark(imin, false) + mark(imax, true);
  var last = pts[n - 1];
  if (last.live) h += '<text x="' + (W - 6) + '" y="9" text-anchor="end" font-size="10" fill="#2563eb">此刻 ' + last.v.toFixed(1) + '</text>';
  h += '<text x="' + x0 + '" y="106" font-size="10" fill="var(--txt3)">' + pts[0].d.slice(5) + '</text>'
    + '<text x="' + x1 + '" y="106" text-anchor="end" font-size="10" fill="var(--txt3)">' + (last.d ? last.d.slice(5) : '') + '</text>';
  return h + '</svg>';
}

function fearHtml(C){
  var H = FEAR, M = MKT_NOW;
  var box = document.getElementById('fearWrap');
  var host = box ? box.clientWidth : 900;
  var W = Math.max(560, Math.min(1500, (host || 900) - 30));
  var pts = fearSparkPts(H, C.archived ? null : C.total, (M && M.d) || '');
  var bd = fearBand(C.total);
  var h = '<div class="fear" id="fearCard"><div class="fearhd">'
    + '<div class="fearmain"><b class="fearbig">' + C.total.toFixed(1) + '</b><div class="feartx">'
    + '<div class="fearrow"><span class="fearcap">恐贪指数</span><em class="fearband ' + bd[1] + '">' + bd[0] + '</em></div>'
    + '<div class="feardelta">';
  if (C.yclose != null && C.delta != null){
    h += '昨收 ' + C.yclose.toFixed(1) + ' · 较昨收 <i class="' + (C.delta >= 0 ? 'up' : 'down') + '">'
      + (C.delta >= 0 ? '+' : '') + C.delta.toFixed(1) + '</i>';
  }
  if (C.valid) h += (C.yclose != null ? ' · ' : '') + '近 ' + C.valid + ' 个交易日有效';
  if (C.when) h += ' · ' + esc(C.when);
  h += '</div></div></div>';
  h += '<div class="fearscale"><div class="fsbar"><i></i><i></i><i></i><i></i><i></i></div>'
    + '<div class="fsmark" style="left:' + C.total + '%"><span>' + C.total.toFixed(1) + '</span></div>'
    + '<div class="fszones"><span>极度恐慌</span><span>恐慌</span><span>中性</span><span>贪婪</span><span>极度贪婪</span></div></div>';
  h += '</div>';
  h += fearSvg(pts, W);
  h += '<div class="fearcs">';
  for (var i = 0; i < C.comps.length; i++){
    var c = C.comps[i];
    h += '<div class="fcomp ' + fearCls(c.s) + '"><div class="fct"><span>' + c.label + '</span><b>'
      + (c.s == null ? '—' : c.s.toFixed(1)) + '</b></div>'
      + '<div class="fbar"><i style="width:' + (c.s == null ? 0 : Math.max(0, Math.min(100, c.s))) + '%"></i></div>'
      + '<div class="fcn">' + c.raw + '</div></div>';
  }
  h += '</div>';
  if (C.ncomp < 7) h += '<div class="fearft">当前 ' + C.ncomp + '/7 项有数</div>';
  h += '</div>';
  return h;
}

function paintFear(){
  var box = document.getElementById('fearWrap');
  if (!box) return;
  if (!FEAR){
    if (!FEAR_REQ) loadFear();
    return;
  }
  if (!FEAR.ok){
    box.innerHTML = '<div class="fear"><div class="empty">恐贪指数历史暂不可用（' + esc(FEAR.error || '') + '）</div></div>';
    return;
  }
  var C = fearCalc();
  if (!C || C.total == null){
    box.innerHTML = '<div class="fear"><div class="empty">正在读取实时行情…</div></div>';
    return;
  }
  /* 期货还没回来时先别出分：基差和 PCR 两项缺席，总分会在几秒内从 5 项均值跳到 7 项均值 */
  if (!C.archived && !FUT && !FUT_TRIED){
    box.innerHTML = '<div class="fear"><div class="empty">正在读取期货行情…</div></div>';
    return;
  }
  box.innerHTML = fearHtml(C);
}

function loadFear(){
  if (FEAR_REQ) return;
  if (FEAR && FEAR.ok && Date.now() - FEAR_AT < 60000) return;
  FEAR_REQ = true;
  fetch('/api/fear', { cache: 'no-store' }).then(function(r){ return r.json(); }).then(function(j){
    FEAR_REQ = false;
    if (j && j.ok && j.d && j.tot){ FEAR = j; FEAR_AT = Date.now(); }
    else if (!FEAR){
      FEAR = { ok: false, error: (j && (j.error || j.msg)) || '数据为空' };
      FEAR_AT = Date.now();
    }
    paintFear();
  }).catch(function(){
    FEAR_REQ = false;
    if (!FEAR) FEAR = { ok: false, error: '接口读取失败' };
    paintFear();
    if (!FEAR_RETRY) FEAR_RETRY = setTimeout(function(){ FEAR_RETRY = null; FEAR = null; loadFear(); }, 20000);
  });
}

/* 窗口宽度变了，曲线 viewBox 要按新容器宽度重画，不然会被拉扁/压扁 */
var _fearRz = 0;
window.addEventListener('resize', function(){
  clearTimeout(_fearRz);
  _fearRz = setTimeout(function(){ paintFear(); }, 300);
});

function sentiCard(){
  var S = SENTI;
  if (!S || !S.ok){
    return '<div class="snt" id="sentiCard"><div class="snthd">'
      + '<em class="sntb" style="color:var(--txt3)">' + (S ? '不可用' : '读取中') + '</em>'
      + (S && S.error ? '<span class="snttag">' + esc(S.error) + '</span>' : '')
      + '</div></div>';
  }

  var mode = S.mode || 'close';
  var STC = { '冰点': 'var(--down)', '退潮': 'var(--down)',
    '修复': 'var(--up)', '发酵': 'var(--up)' };
  var stCol = STC[S.state] || 'var(--txt3)';
  var P = S.prem, Y = S.yprem, F = S.form, pct = S.pct || {};

  /* 每格三段：标签 / 数值（+ 单位）/ 小字注释。单位跟着数值走、注释单独一行——
     原来数值、单位、分位全挤在 <b> 里，3 列之后 132px 装不下「43% ≤-7% · 100分位」，
     浏览器只能一路缩字号或溢出。拆成两行后，注释统一 10px 灰字，扫一眼就能跳过。 */
  function cell(k, v, unit, note, cls){
    return '<div class="sntk"><span>' + k + '</span>'
      + '<b' + (cls ? ' class="' + cls + '"' : '') + '>' + v
      + (unit ? '<i class="u">' + unit + '</i>' : '') + '</b>'
      + (note ? '<em class="n">' + note + '</em>' : '')
      + '</div>';
  }
  function pq(v){ return v == null ? '' : v + ' 分位'; }

  var h = '<div class="snt" id="sentiCard">';

  /* 第一行只放状态灯 + 一句分位摘要：「短线情绪」四个字已经在区块标题上了，
     卡里再写一遍是重复；把那一行省下来放真正要看的东西。 */
  var brief = [];
  if (pct.red != null) brief.push('红盘 ' + pct.red + ' 分位');
  if (pct.big != null) brief.push('大面 ' + pct.big + ' 分位');
  if (pct.promo != null) brief.push('晋级 ' + pct.promo + ' 分位');
  h += '<div class="snthd">'
    + '<em class="sntb" style="color:' + stCol + '" data-snt="why"'
    + ' title="点一下看判定依据">' + (S.state || '样本不足') + '</em>'
    + '<span class="snttag">' + (brief.length
      ? '近 250 天：' + brief.join(' · ') : '点状态灯看判定依据') + '</span></div>';

  /* 左栏放「数」，右栏放「形」。两组各六格，3 列 × 2 行：
     第 1 组是「昨天的池子今天怎么样」（样本盘中固定，A 类）；
     第 2 组是「今天到现在为止的过程量」（累积量，C 类 + 封板率 B 类）。
     两组口径完全不同，所以各有各的组标题，别让人以为可以横向加减。 */
  h += '<div class="sntcols"><div class="sntL">';
  var h1 = '';
  if (P){
    h1 += cell('昨涨停', P.n, '只')
      + cell('今日红盘', Math.round(P.red) + '%', '', pq(pct.red), P.red >= 50 ? 'up' : 'down')
      + cell('大面', Math.round(P.big) + '%', '',
        '≤-7%' + (pct.big == null ? '' : ' · ' + pct.big + ' 分位'), P.big >= 15 ? 'down' : '')
      + cell('中位', fpc(P.mid), '', '', P.mid >= 0 ? 'up' : 'down')
      + cell('晋级', P.promoRate == null ? '—' : P.promoRate + '%', '',
        P.promo == null ? pq(pct.promo)
          : (pq(pct.promo) ? pq(pct.promo) + ' · ' : '') + P.promo + '/' + P.n,
        P.promoRate >= 30 ? 'up' : '');
  } else {
    h1 += cell('昨涨停', '—', '', '样本不足');
  }
  /* 跌停侧只有两个数，排在第六格——和涨停池同一组（都是「昨天那个池子今天怎么样」），
     但池子不同。标题改成「昨日两池」把这件事先说明，不然「昨跌停 83 只」会被
     读成「这 83 只来自上面那个涨停池」。 */
  h1 += Y
    ? cell('昨跌停', Y.n, '只', '仍跌 ' + Math.round(Y.still) + '%', Y.still >= 30 ? 'down' : '')
    : cell('昨跌停', 0, '只', '昨日无跌停');
  h += '<div class="sntgrp"><div class="sntgl">昨日两池'
    + '<em>样本固定 · 看今天表现</em></div>'
    + '<div class="sntgrid">' + h1 + '</div></div>';

  var h2 = cell('今日涨停', S.zt, '家')
    + cell('一字板', F ? F.yz : '—', '', F ? '买不到' : '盘中才有')
    + cell('炸板', S.zb, '家', S.zbHold == null ? '' : '未崩 ' + S.zbHold)
    + cell('跌停', S.dt, '家')
    + cell('封板率', S.seal == null ? '—' : Math.round(S.seal * 100) + '%', '', '封住 / 触板')
    + cell('曾触板', S.touch, '家');
  h += '<div class="sntgrp"><div class="sntgl">今日过程量'
    + '<em>累积到此刻</em></div>'
    + '<div class="sntgrid">' + h2 + '</div></div>';

  /* 分层：整体红盘率被池子结构加权，首板和连板分开看才知道是「接力资金撤了」
     还是「高位票自己在走」。这两个结论对应的动作完全相反。
     做成一列两行、指标名常驻：原来挤在一行里用「｜」分隔，434px 下折成三行，
     读第二段时已经忘了第一段的「红盘 30%」标的是首板还是连板。 */
  var LB = P && P.lb;
  if (LB && (LB.n1 || LB.n2)){
    var lbr = function(n, red, mid){
      return '<span class="snlbn"><b>' + n + '</b> 只</span>'
        + '<span>红盘 <b>' + (red == null ? '—' : Math.round(red) + '%') + '</b></span>'
        + '<span>中位 <b>' + fpc(mid) + '</b></span>';
    };
    h += '<div class="snlb2"><span class="snlbk">昨涨停分层</span>'
      + '<div class="snlbrs">'
      + '<div class="snlbr"><span class="snlbh">首板</span>' + lbr(LB.n1, LB.red1, LB.mid1) + '</div>'
      + '<div class="snlbr"><span class="snlbh">连板</span>' + lbr(LB.n2, LB.red2, LB.mid2) + '</div>'
      + '</div></div>';
  }

  /* 行业集中度：38 家涨停散在 30 个行业里是普涨，挤在 3 个里是单赛道行情。
     同样是「涨停 38 家」，对第二天的意义正好相反。 */
  if (S.ind && S.ind.length){
    var seg = [], i;
    for (i = 0; i < S.ind.length; i++) seg.push(esc(S.ind[i].k) + ' <b>' + S.ind[i].c + '</b>');
    h += '<p class="sntref">涨停行业　' + seg.join(' · ')
      + (S.zt > 0 ? '　前 ' + S.ind.length + ' 占 <b>'
        + Math.round(S.indTop3 / S.zt * 100) + '%</b>' : '') + '</p>';
  }

  h += '<div class="sntline">'
    + '<span class="sntlk" data-snt="zt">涨停 ' + S.zt + ' 只 →</span>'
    + '<span class="sntlk" data-snt="zb">炸板 ' + S.zb + ' 只 →</span>'
    + '<span class="sntlk" data-snt="dt">跌停 ' + S.dt + ' 只 →</span>'
    + '</div>';
  h += '</div><div class="sntR">';


  /* 曲线现在住在右栏里，宽度不再是卡片内宽。分栏布局是左栏 434 固定 +
     26 间隙 + 右栏 26 左内边距，所以右栏 = 内宽 - 486。视口 900 以下退回
     单栏（与 CSS 断点一致），此时曲线重新吃满整卡。 */
  /* 这是「900 及以上算不算两栏」。CSS 的断点是 max-width:900，也就是 900
     本身已经是单栏——用 >= 会把 900 当两栏，右栏宽度少算 486，曲线被压窄
     一大截。用 > 900 才和布局一致。 */
  var wideL = (window.innerWidth || 999) > 900;
  var colR = (function(){
    /* 优先量上一帧就已经在 DOM 里的右栏：估算式（内宽 − 434 − 间隙 − 内边距）
       在 1024 这类中间宽度上会差二十几像素，SVG 于是被 CSS 再缩一次，
       10px 的刻度字变成 9.5px。重量一次比推算准。 */
    var r = document.querySelector('#sentiBody .sntR');
    if (r && r.clientWidth > 200) return r.clientWidth - (wideL ? 26 : 0);
    var b = document.getElementById('sentiBody');
    var w = b ? b.clientWidth : 0;
    if (!(w > 240)) w = Math.max(320, (window.innerWidth || 1200) - 96);
    w = w - 22;
    return wideL ? Math.max(320, w - 486) : w;
  })();

  /* 当日曲线：唯一的「形态」信息。别的格子都是此刻的一个数，只有这条线
     能看出今天是在加速堆板还是一路熄火——同样 31 家曾触板，从 8 家冲上来和
     从 50 家掉下来，第二天的做法完全相反。 */
  var CV = S.curve;
  /* 两点就画。档位是 5 分钟一格，开盘头几分钟只有「09:30 + 此刻」两个点；
     原来要求三点，等于每个交易日 09:30–09:40 都显示「读取中」，而那正是
     短线最需要看一眼的十分钟。 */
  if (CV && CV.today && CV.today.length >= 2){
    var vd = curveVerdict(CV);
    var cvLast = CV.today[CV.today.length - 1], cvMed = null, q;
    for (q = CV.med.length - 1; q >= 0; q--){ if (CV.med[q] != null){ cvMed = CV.med[q]; break; } }
    h += curveChart(CV, S, colR);
    /* 每段包一个 nowrap：中文会在任意字之间折行，手机上一个「全程弱于历史」
       被拆成「全程弱于历」+「史」比换行本身更难看。 */
    var cvs = [];
    cvs.push('<span class="nw">' + (mode === 'live' ? '此刻' : '收盘') + ' <b>' + cvLast + '</b> 家</span>');
    cvs.push('<span class="nw">历史中位 <b>' + (cvMed == null ? '—' : cvMed) + '</b> 家（' + CV.n + ' 天）</span>');
    if (vd) cvs.push('<span class="nw"><b style="color:var(--' + vd.c + ')">' + vd.k + '</b></span>');
    if (CV.v15 != null){
      cvs.push('<span class="nw">最近 15 分 <b>' + (CV.v15 >= 0 ? '+' : '') + CV.v15 + '</b> 家'
        + (CV.v15med == null ? '' : ' · 历史 ' + (CV.v15med > 0 ? '+' : '') + CV.v15med) + '</span>');
    }
    /* 副图第一根柱是顶到边的：它代表开盘 5 分钟（含集合竞价）那一下，被排除在
       定标之外，所以真实家数必须在这里说，否则读者会把满格当成最大值。 */
    cvs.push('<span class="nw">开盘 <b>+' + CV.today[0] + '</b> 家</span>');
    h += '<p class="sntref" style="margin-top:7px">当日曾触板　' + cvs.join(' · ') + '</p>';
  } else {
    /* 曲线是异步来的。通栏时它没到只是少一行；分栏后右栏会整块塌下去，
       左栏被拉到同样高度、下半截空着，看着像没加载完。占位框撑住高度。 */
    h += '<div class="sntcvph"><span>当日曲线读取中…</span>'
      + '<i>非交易时段不会有当日数据</i></div>';
  }

  /* 曲线下面只剩梯队这一张图（原先并排还有一条近 20 日红盘率，2026-11-23 去掉：
     它和当日曲线回答的是两个时间尺度，20 个点的折线又只能在 434px 左栏里画成
     一根小尾巴，读不出「横住」和「正在掉」的差别）。梯队吃满右栏宽度，条长按
     家数归一，宽屏只会让条更长，不会多出留白。 */
  var duo = [];
  var L = S.ladder;
  if (L && L.t && L.mx > 0){
    duo.push('<div class="sntdc"><div class="sntdl">今日涨停梯队'
      + '<span class="sntdlr">共 <b>' + S.zt + '</b> 家 · 最高 <b>' + L.mx + '</b> 板'
      + (S.yMx ? '（昨 ' + S.yMx + ' 板）' : '') + '</span></div>'
      + ladderBars(L) + '</div>');
  }
  if (duo.length) h += '<div class="sntduo' + (duo.length === 1 ? ' one' : '') + '">'
    + duo.join('') + '</div>';

  var bits = [];
  if (S.ref && S.ref.med != null){
    var a6 = ('00000' + S.ref.at).slice(-6);
    var hhmm = a6.slice(0, 2) + ':' + a6.slice(2, 4);
    bits.push('曾触板此刻历史中位 <b>' + S.ref.med + '</b>（' + S.ref.lo + '–' + S.ref.hi
      + '，近 ' + S.ref.n + ' 日 ' + hhmm + '）');
  } else if (mode === 'live'){
    // 收盘态没有「此刻」可言，别把「没数据」写在正确的地方上
    bits.push('曾触板同刻基准暂缺');
  }
  if (bits.length) h += '<p class="sntref">' + bits.join(' · ') + '</p>';

  h += '</div></div>';

  if (S.why && S.why.length){
    h += '<div class="sntwhy">判定依据：' + S.why.map(function(x){ return esc(x); }).join(' · ')
      + '</div>';
  }
  if (S.note) h += '<p class="sntref" style="color:var(--down)">' + esc(S.note) + '</p>';
  return h + '</div>';
}

/* ---- 当日情绪曲线 ----
 *
 * 面板上每一格都是「现在多冷」，没有一格回答「还在往下掉还是已经横住」。
 * 后者是短线唯一真正要判的事：同样 31 家曾触板，从 8 家一路冲上来和从 50 家
 * 掉下来，第二天的做法完全相反。
 *
 * 画两条线：今日曾触板累积（实线）与历史同刻中位（灰虚线），中间那片是
 * 近 14 天同时刻的 25–75 分位。今日线的数据来自服务端按当日两个池的首次封板
 * 时间回算——它包含页面没打开的那些时段，所以一打开就是完整的一天。
 *
 * 为什么只有「曾触板」能这么画：涨停池和炸板池的 fbt 都是首次封板时间，
 * 累积是精确的；而「t 时刻是否封住」重建不出来（炸板池只有炸板次数没有
 * 炸板时间）。涨停家数的当日轨迹只能靠本地采样（见下面 sntRecord），
 * 量纲同样是「家」，所以两种点型叠在同一张图上。
 */
var SNT_SMP_KEY = 'ecb.senti.smp.v1';
var _sntSmp = null;

function sntSamples(){
  if (_sntSmp) return _sntSmp;
  var o = null;
  try { o = JSON.parse(localStorage.getItem(SNT_SMP_KEY) || 'null'); } catch (e) { o = null; }
  _sntSmp = (o && o.d && o.p && o.p.length) ? o : { d: '', p: [] };
  return _sntSmp;
}

/* 记一个采样点。只有盘中（live）才有意义：收盘态的涨停家数就是终点，
   再记一百个也是同一个数。同一分钟只留第一个——tab 反复重画不该灌满配额。 */
function sntRecord(S){
  if (!S || !S.ok || S.mode !== 'live' || !S.d || !S.snapAt) return;
  var hm = String(S.snapAt).split(':');
  if (hm.length !== 2) return;
  var mins = (+hm[0]) * 60 + (+hm[1]);
  if (!(mins > 0)) return;
  var o = sntSamples();
  if (o.d !== S.d){ o.d = S.d; o.p = []; }
  var last = o.p.length ? o.p[o.p.length - 1] : null;
  if (last && mins <= last[0]) {
    last[1] = S.zt; last[2] = S.dt;      // 同一分钟刷新：覆盖，不新增
  } else {
    o.p.push([mins, S.zt, S.dt]);
    if (o.p.length > 480) o.p = o.p.slice(-480);
  }
  try { localStorage.setItem(SNT_SMP_KEY, JSON.stringify(o)); } catch (e) { /* 存不下就算了 */ }
}

/* 把 HHMMSS 时点表换算成「采样点落在第几格」的浮点索引。
   午休那一段 HHMMSS 之差不是真实分钟数（113000→131500 是 105 分钟），
   但只在格与格之间插值，误差落在午休两侧，视觉上无害。 */
function curvePos(mins){
  if (mins < 570) return 0;
  if (mins > 900) return 1;
  if (mins <= 690) return (mins - 570) / 240;
  /* 午休（11:30–13:00）必须停在上下午的分界线上。原来这里直接套下午的公式
     (120+m-780)/240，11:35 算出 0.146——比 11:30 的 0.5 还靠左，末点被画回
     10:05 的位置，曲线从 11:30 斜穿整张图回到左边。盘中每次午休都会画成
     「下午崩了又拉回」，实际那段时间根本没有数据。 */
  if (mins < 780) return 0.5;
  return (120 + (mins - 780)) / 240;
}

/* 前半段与后半段各自相对历史中位的平均偏离。「全程弱」和「午后转弱」是
   两件事：前者是全天没人愿意打板，后者是资金在午后撤退——盘中的动作完全不同。 */
function curveVerdict(C){
  var a = C.today, m = C.med;
  if (!a || !m || a.length < 4) return null;
  var n = a.length, k = Math.max(1, Math.floor(n / 3)), i, e = 0, b = 0;
  for (i = 0; i < k; i++){ if (a[i] == null || m[i] == null) continue; e += a[i]; b += m[i]; }
  var early = e / k - b / k;
  e = 0; b = 0;
  for (i = n - k; i < n; i++){ if (a[i] == null || m[i] == null) continue; e += a[i]; b += m[i]; }
  var late = e / k - b / k;
  if (early >= 0 && late >= 0) return { k: '全程强于历史', c: 'up' };
  if (early < 0 && late >= 0) return { k: '午后追上历史', c: 'up' };
  if (early >= 0 && late < 0) return { k: '午后转弱', c: 'down' };
  return { k: '全程弱于历史', c: 'down' };
}

function curveChart(C, S, W0){
  /* 两点就画：开盘 1 分钟时只有 09:30 和此刻，一条斜线也能读出「已经堆了几家」，
     空白则什么都说不了。下面的绘图逻辑对 n=2 是安全的（多边形退化成三角形）。 */
  if (!C || !C.today || C.today.length < 2) return '';
  var a = C.today, med = C.med || [], lo = C.lo || [], hi = C.hi || [];
  var n = a.length, i;
  /* viewBox 直接按屏宽定，不用「固定 640 再缩放」：那张图在 1320px 的卡片里
     会被拉到 1260 显示（1.97 倍），10px 的字变成 19.7px、线变成 3.4px；在手机上
     又反过来把字压到 5px。宽度跟着容器走，字号才是真的 10px。 */
  /* viewBox 按「卡片实际内宽」定，不按屏宽猜。以前用 innerWidth-96，在 1320 的
     屏上算出 1224，而卡片内宽只有 1068——SVG 被 CSS width:100% 又缩了 0.87 倍，
     10px 的字实际只有 8.7px，副图标题小到读不出。sentiBody 在生成字符串时还在
     DOM 里（旧内容，宽度不变），可以直接量。 */
  var mob = (window.innerWidth || 999) < 700;
  var W = (function(){
    if (W0 > 0) return Math.max(320, Math.min(1240, W0));
    var b = document.getElementById('sentiBody');
    var w = b ? b.clientWidth : 0;
    if (!(w > 240)) w = Math.max(320, (window.innerWidth || 1200) - 96);
    return Math.max(320, Math.min(1240, w - 22));   // 22 = 卡片左右 padding 11×2
  })();
  var pL = 26, pR = mob ? 30 : 38, pT = 8;
  var iw = W - pL - pR;
  /* 「图窄」和「屏窄」是两件事：分栏之后 960 视口下右栏只有 405px，但
     innerWidth 还是 960，刻度照 9 个画，09:30 和 10:00 会叠在一起。
     一切与密度有关的降级都按图本身的宽度判断。 */
  var tight = W < 580;
  var HB = mob ? 32 : 40;           // 增量柱区高度
  /* 绘图区高度：先按「右栏还剩多少空间」倒推，再用按图宽算的自然高度兜底。
     原来只用自然高度（图宽的 0.30，上限 210），在 1440 上算出 210、右栏却
     有 589 高，底部空 67px；到 1024–1280 更糟，曲线只有 247 高、空出 120px。
     那一版的上限理由写的是「再高就会顶出左栏数字区」——方向搞反了：左栏
     12 格数字才是撑高行的那一方，右栏总比它短。
     右栏高度由左栏决定、与曲线自身无关，所以上一帧量到的 clientHeight
     就是本帧的目标高度。首次渲染时 body 还是空的、量不到，就用自然高度；
     曲线数据到达后那次重绘会自动校正，用户看不出中间换过一次。
     单栏（<900）不倒推：那时右栏高度由自己内容撑开，倒推会锁死在上一帧。 */
  var ihFit = (function(){
    /* 断点要和 CSS 那条 @media(max-width:900px) 对齐：900 本身已经是单栏，
       单栏时右栏高度由自己内容撑开，倒推会一帧一帧往上爬。 */
    if (mob || (window.innerWidth || 999) <= 900) return 0;
    var r = document.querySelector('#sentiBody .sntR');
    if (!r || !(r.clientHeight > 380)) return 0;
    var duo = r.querySelector('.sntduo');
    /* 删掉「近 20 日红盘率」之后这里只剩梯队一张，高度约 96（标题 + 3 行条）。
       首帧量不到时按 96 估——还按 183 估会让曲线先矮 90px 再弹一下。 */
    var duoH = (duo && duo.offsetHeight > 60) ? duo.offsetHeight : 96;
    var ref = r.querySelector('.sntref');
    var refH = (ref && ref.offsetHeight > 10) ? ref.offsetHeight : 20;
    /* 固定占用：SVG 自身上下 8+16、副图标题带 14+5、柱区 HB、说明那行
       上边距 7 + 行高 refH、梯队前的分隔线 12+1。 */
    var used = 8 + 14 + 5 + HB + 16 + 7 + refH + 13 + duoH;
    return r.clientHeight - used;
  })();
  var ihNat = mob
    ? Math.min(150, Math.max(96, iw * 0.26))
    : Math.min(258, Math.max(150, iw * 0.34));
  /* 倒推值同时受「宽高比不低于 1.35:1」约束：960 那档图宽只有 341，
     纯按剩余空间能拉到 283，一条日内的累计曲线画成近方形反而读不出斜度。 */
  var ih = Math.round(ihFit > 0
    ? Math.max(150, Math.min(ihFit, iw / 1.35, 340))
    : ihNat);                        // 累积线绘图区
  var Hh = pT + ih + 14 + 5 + HB + 16;   // 总高
  var y0 = pT + ih;                 // 累积线 0 基线
  var yT = y0 + 12;                 // 副图标题基线（间隙里，不压柱子）
  var yR = y0 + 17;                 // 副图底色顶
  var ib = yR + HB;                 // 副图基线，柱子从这往上画

  /* 纵轴按「今日线」和「历史中位」定标，不按区间带上界：14 天里有一次 132 家
     的爆发日，拿它定标会把 18–62 的今日线压成一条贴地的线，而这条线要看的
     恰恰是它的弯曲。区间带超出部分由下面的 clip 裁掉。 */
  var ytop = 0;
  for (i = 0; i < n; i++){
    if (a[i] != null && a[i] > ytop) ytop = a[i];
    if (med[i] != null && med[i] > ytop) ytop = med[i];
  }
  if (!(ytop > 0)) return '';
  var ymax = Math.ceil(ytop * 1.1 / 20) * 20;

  /* X 轴按真实交易时间定位，不按数组索引。按索引排的话，盘中只有 4 档时
     第 4 档会被甩到最右边——10:07 的图看起来像「全天已经走完，最后一家封在
     15:00」，这是最容易看错的一种错。09:30–11:30 与 13:00–15:00 各占一半宽，
     午休不占宽度。 */
  var m2 = function(t){ return Math.floor(t / 10000) * 60 + Math.floor(t % 10000 / 100); };
  var xp = function(t){
    var m = m2(t);
    if (m < 570) return 0;
    if (m > 900) return 1;
    if (m <= 690) return (m - 570) / 240;
    if (m < 780) return 0.5;   // 午休：停在分界线上，不往回走（见 curvePos）
    return (120 + (m - 780)) / 240;
  };
  var nx = function(j){ return pL + xp(C.at[j]) * iw; };
  var ny = function(v){ return y0 - v / ymax * ih; };
  var f1 = function(v){ return v.toFixed(1); };
  var clip = 'cvc' + (mob ? 'm' : 'd') + n;

  var h = '<svg class="sntcv" viewBox="0 0 ' + W + ' ' + Hh + '" width="' + W + '" height="' + Hh
    + '" role="img" aria-label="当日曾触板累积与历史同刻中位对比；下方副图为每 15 分钟新增家数，灰横为历史同期">'
    + '<defs><clipPath id="' + clip + '"><rect x="' + pL + '" y="' + pT + '" width="' + iw
    + '" height="' + ih + '"/></clipPath></defs>';

  h += '<g clip-path="url(#' + clip + ')">';
  /* 这里原来铺着一片 lo–hi 的灰色区间多边形，是这张图最乱的东西：
     近 14 天里有过 132 家的极值，hi 换算成 y 就是负数，clip 一裁，右半张图成了
     「从顶到底一整片灰」，看着像底色漏了；左半张却是条窄带。同一条带子在一天里
     从细变粗再撑满，读者没法判断哪块是数据哪块是背景。
     而且 37–84 这样的区间本来也不构成可读的区域——「历史今天在 37 到 84 之间」
     这句话不提供任何决策依据。区间挪进悬停气泡（那里写得出「65 家（37–54）」），
     图上只留中位一条虚线当参照。腾出来的位置给今日曲线的面积填充：
     谁是被看的对象，靠一层浅浅的填充就分明了，不必再加线。 */
  var mp = [];
  for (i = 0; i < n; i++) if (med[i] != null) mp.push(f1(nx(i)) + ',' + f1(ny(med[i])));
  if (mp.length > 1) {
    h += '<polyline points="' + mp.join(' ') + '" fill="none" stroke="var(--txt3)"'
      + ' stroke-width="1" stroke-dasharray="2 4" opacity=".55"/>';
  }

  var tp = [], ap = [], lastI = -1, firstI = -1;
  for (i = 0; i < n; i++) if (a[i] != null){
    var axs = f1(nx(i)) + ',' + f1(ny(a[i]));
    tp.push(axs); ap.push(axs); lastI = i;
    if (firstI < 0) firstI = i;
  }
  if (ap.length > 1) {
    h += '<polygon points="' + f1(nx(firstI)) + ',' + y0 + ' ' + ap.join(' ') + ' '
      + f1(nx(lastI)) + ',' + y0 + '" fill="var(--up)" opacity=".06"/>';
  }
  if (tp.length > 1) {
    h += '<polyline points="' + tp.join(' ') + '" fill="none" stroke="var(--up)"'
      + ' stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>';
  }

  /* ---- 「此刻封住」的当日轨迹 ----
     这条线的数据只能来自本地采样，服务端算不出来：涨停池和炸板池里的 fbt 都是
     「首次封板时间」，累积精确；而「t 时刻是否还封着」重建不了——炸板池只有炸板
     次数、没有炸板时间。所以只能在页面开着的时候每分钟记一笔（见 sntRecord），
     换设备、清缓存就没有。它是辅助线，主图仍然是曾触板。

     以前这里画的是一串散点（涨停红点、跌停绿点），读者第一句就是「这些点是啥」。
     散点在这个尺寸上读不出趋势，还和主曲线抢眼。现在换成阶梯线：和主曲线同一个
     读法，两条线之间的缝就是当天炸掉的那部分——缝变宽＝封不住，缝收窄＝回封。
     跌停那组不再画：数量本来就在个位到十几家，全贴在下边界上，除了脏没有信息，
     它的数在左栏「跌停 N 只」里。 */
  var smp = sntSamples();
  var sp = (S && S.mode === 'live' && smp.d === S.d && smp.p.length >= 3) ? smp.p : null;
  var spEnd = null;
  if (sp){
    var sdp = '', sst = false, scnt = 0;
    var lastM = m2(C.at[n - 1]);
    for (i = 0; i < sp.length; i++){
      if (sp[i][1] == null) continue;
      /* 采样可能比主图领先一格（曲线是几秒前取的那份），画出去就是一条尾巴甩到
         图外面。主图走到哪，辅助线就画到哪。 */
      if (sp[i][0] > lastM) break;
      var sx = pL + curvePos(sp[i][0]) * iw;
      var sy = ny(Math.min(sp[i][1], ymax));
      if (!sst){ sdp = 'M' + f1(sx) + ',' + f1(sy); sst = true; }
      else sdp += 'H' + f1(sx) + 'V' + f1(sy);   // 阶梯：先走平再抬，不画对角斜线
      spEnd = [sx, sy]; scnt++;
    }
    /* 只有一个点等于没画（path 只有 M，屏幕上什么都没有），但图例里会多出一条
       指向空气的「此刻封住」。少于两个点就当它不存在。 */
    if (scnt < 2) spEnd = null;
    if (spEnd) h += '<path d="' + sdp + '" fill="none" stroke="var(--up)" stroke-width="1.3"'
      + ' opacity=".5" stroke-linejoin="round" stroke-linecap="round"/>';
  }
  h += '</g>';

  /* 图例。曲线从开盘那个位置往右上走，左上角是空的——图例放那儿才不压线。
     三种线型不给图例的话，最浅的那条只能被当成噪声，或者被当成上一条的阴影。 */
  var lgx = pL + 2, lgy = pT + 9;
  var lgs = tight ? [['s', '曾触板'], ['d', '历史'], ['f', '封住']]
    : [['s', '曾触板累积'], ['d', '历史中位'], ['f', '此刻封住']];
  if (!spEnd) lgs.length = 2;
  for (i = 0; i < lgs.length; i++){
    var lt = lgs[i][0];
    h += '<line x1="' + f1(lgx) + '" y1="' + lgy + '" x2="' + f1(lgx + 11) + '" y2="' + lgy
      + '" stroke="var(--' + (lt === 'd' ? 'txt3' : 'up') + ')"'
      + ' stroke-width="' + (lt === 'd' ? 1.2 : (lt === 'f' ? 1.3 : 1.7)) + '"'
      + (lt === 'd' ? ' stroke-dasharray="3 3"' : '') + (lt === 'f' ? ' opacity=".5"' : '') + '/>';
    h += '<text x="' + f1(lgx + 15) + '" y="' + (lgy + 3) + '">' + lgs[i][1] + '</text>';
    lgx += 15 + lgs[i][1].length * 10 + 13;
  }

  /* 刻度与基线画在 clip 外面。放里面会被裁掉——pL 边上的「0」正好压在裁剪边界上，
     整张图会变成「有曲线但没有纵轴」的样子，看起来只是数据缺了，不容易发现。 */
  h += '<line class="cvg" x1="' + pL + '" y1="' + y0 + '" x2="' + f1(pL + iw) + '" y2="' + y0 + '"/>';
  h += '<text x="' + (pL - 5) + '" y="' + (y0 + 3) + '" text-anchor="end">0</text>';
  h += '<text x="' + (pL - 5) + '" y="' + (ny(ymax) + 3) + '" text-anchor="end">' + ymax + '</text>';

  /* 午休竖线：11:30–13:00 一定平，不标一道会被读成「午后开不动」。 */
  if (xp(C.at[n - 1]) > 0.5){
    var xm = pL + 0.5 * iw;
    h += '<line x1="' + f1(xm) + '" y1="' + pT + '" x2="' + f1(xm) + '" y2="' + f1(ib)
      + '" stroke="var(--line)" stroke-width="1" stroke-dasharray="2 4"/>';
  }

  /* 「此刻」竖线。横轴铺的是整个交易日（4 小时），盘中十点打开时右边 2/3 是
     空的——那片空白没有标注，读起来像「数据没加载完」。钉一道竖线，右边立刻
     变成「还没到」，而不是「丢了」。收盘后走到底，就不画了。 */
  var xNow = pL + xp(C.at[n - 1]) * iw;
  if (xp(C.at[n - 1]) < 0.995){
    h += '<line x1="' + f1(xNow) + '" y1="' + pT + '" x2="' + f1(xNow) + '" y2="' + f1(ib)
      + '" stroke="var(--txt3)" stroke-width="1" stroke-dasharray="2 3" opacity=".45"/>';
    /* 竖线太靠左时不写字：左上角是图例的地盘，两三个字压上去比没有标注更糟。 */
    if (xNow > 215){
      h += '<text x="' + f1(xNow - 4) + '" y="' + (pT + 8) + '" text-anchor="end"'
        + ' class="cvlb">此刻</text>';
    }
  }

  if (lastI >= 0){
    h += '<circle cx="' + f1(nx(lastI)) + '" cy="' + f1(ny(a[lastI])) + '" r="2.6" fill="var(--up)"/>';
    h += '<text x="' + f1(nx(lastI) + 4) + '" y="' + f1(ny(a[lastI]) + 3)
      + '" text-anchor="start" style="font-weight:600;fill:var(--up)">' + a[lastI] + '</text>';
  }

  /* 增量柱：累积线只说明「今天走了多远」，说明不了「现在还有没有人封板」。
     同样 62 家，一路匀速堆上去和开盘半小时堆完再躺平，是两种完全不同的局面。
     柱子是每 15 分钟新增的曾触板家数，灰横是历史同期中位——柱比灰横矮就是熄火。

     这块以前没有标题、柱子又是平方根缩放的，结果被读成「曲线下面的投影」：
     高度读不出数值，灰横不知道是什么，整块等于没画。现在三件事一起改：
     ① 独立底色 + 左侧标题 + 右侧图例，先说明它是另一个指标；
     ② 改线性缩放，高度直接对应家数，右侧标出满格是多少家；
     ③ 颜色二分：高过历史同期用实红、低于用浅红，不比高度也能看出快慢。 */
  /* 增量必须换成「每 15 分钟」的速率再比：盘中最后一档往往只有几分钟
     （10:07 打开页面，末档 10:00–10:07 只有 7 分钟），直接拿家数画柱子会
     永远比历史同期矮，看着像熄火，其实只是窗口没走完。
     跨午休那一档要扣掉 90 分钟，否则 11:30→13:15 会被当成 105 分钟的交易时间。 */
  var inc = [], incm = [], mxi = 0;
  for (i = 0; i < n; i++){
    var span = 15;
    if (i > 0){
      span = m2(C.at[i]) - m2(C.at[i - 1]);
      if (m2(C.at[i - 1]) <= 690 && m2(C.at[i]) > 690) span -= 90;
      if (!(span > 0)) span = 15;
    }
    /* 末档离前一档不到 3 分钟时整档作废：窗口没走完，按速率放大反而会造出
       一根比谁都高的柱（实测 09:47 的 2 分钟窗口折成 15 分钟是 105 家），
       不只柱高失真，mxi 被它顶到 105 之后其余柱子全被压成一条线。 */
    var shortLast = (i === n - 1 && i > 0 && span < 3);
    var v1 = shortLast ? null
      : (i === 0) ? a[0] : (a[i] == null || a[i - 1] == null ? null : (a[i] - a[i - 1]) / span * 15);
    var v2 = shortLast ? null
      : (i === 0) ? med[0] : (med[i] == null || med[i - 1] == null ? null : (med[i] - med[i - 1]) / span * 15);
    inc.push(v1); incm.push(v2);
    /* 定标排除首档。09:30–09:35 那 5 分钟里封住的是集合竞价那一批，它不是一个
       「每 15 分钟」的流量——拿它顶格，后面 16 根柱全被压成贴地的条，这条副图
       就只剩「开盘很猛」一句话，而这句本来就是废话。首档超量程就顶到边，刻度
       与下方图例会把真实家数说清楚。 */
    if (i > 0 && !shortLast){
      if (v1 != null && v1 > mxi) mxi = v1;
      if (v2 != null && v2 > mxi) mxi = v2;
    }
  }
  if (!(mxi > 0)) mxi = Math.max(a[0] || 1, 1);
  if (mxi > 0){
    /* 柱宽按全天的时间槽算，不按档数算。5 分钟一档是 48 个槽（上午 24、下午 23，
       开盘那一段合并），iw/48 才是柱距；用 iw/n 在盘中点少时会把柱宽算成 70px，
       五根柱叠成一块红砖。 */
    var bw = Math.max(2, Math.min(iw / 16, iw / 48) * 0.62);
    var bmax = HB - 3;
    /* 底色跟着「此刻」截断，不铺满整行。盘中 10:15 打开时，铺满的底框右侧
       一大片空白会被读成「后面十几档都是 0 家」——那不是熄火，是还没到。 */
    var xR = Math.min(pL + iw, nx(n - 1) + bw);
    /* 垫一层底色把副图圈出来：两层的量纲完全不同（上是累积家数，下是每 15 分钟
       新增），没有底色时读者会顺着上图的 0 线往下读成负值。 */
    h += '<rect x="' + pL + '" y="' + yR + '" width="' + f1(xR - pL) + '" height="' + HB
      + '" fill="var(--bg3)" opacity=".85" rx="2"/>';
    h += '<text x="' + (pL + 2) + '" y="' + yT + '" class="cvlb">'
      + (tight ? '新增 / 15 分' : '新增（家 / 15 分钟）') + '</text>';
    h += '<text x="' + f1(pL + iw) + '" y="' + yT + '" text-anchor="end" class="cvlb">'
      + (tight ? '灰阶＝历史 · 深红＝快' : '灰阶＝历史同期中位　深红＝快于历史') + '</text>';
    /* 历史同期原来是一档一根粗灰横（1.8px、85% 不透明），十几根排下来像一排
       刻度尺压着柱子，柱子反而退成背景。改成一条连续浅灰阶梯：同样的信息，
       只占一条线，柱子还是主角。 */
    var hdp = '', hst = false;
    for (i = 0; i < n; i++){
      /* 末档与前一档只差几分钟时不画柱：它的窗口没走完，柱子会和前一档叠在
         一起，而且高度已经是按速率换算过的，与左边的柱子不同量纲。
         「现在多快」由下面那行「末档 +N」负责说。
         档位本身是 5 分钟一格，阈值必须低于 5，否则盘中每根末档柱都被吞掉。 */
      if (i === n - 1 && i > 0){
        var gapM = m2(C.at[i]) - m2(C.at[i - 1]);
        if (gapM > 0 && gapM < 3) continue;
      }
      var bx = Math.min(pL + iw - bw, Math.max(pL, nx(i) - bw / 2));
      if (inc[i] != null && inc[i] > 0){
        var over = inc[i] > mxi + 0.01;
        var bh = Math.max(2, Math.min(bmax, inc[i] / mxi * bmax));
        var fast = (incm[i] == null) || (inc[i] >= incm[i]);
        h += '<rect x="' + f1(bx) + '" y="' + f1(ib - bh) + '" width="' + f1(bw) + '" height="' + f1(bh)
          + '" fill="var(--up)" opacity="' + (fast ? '.78' : '.32') + '" rx=".8"/>';
        /* 不再挂 <title>：原生提示要悬停一秒才弹、样式跟着系统走，而且和下面
           自绘的气泡会同时出现两层。柱子的数值现在由悬停气泡统一给。 */
        /* 超出量程的柱顶到边，柱顶抹一道底色做出「被裁断」的缺口——不标一下的话，
           读者会把满格当成真实最大值，把「开盘 23 家」读成「开盘 6 家」。 */
        if (over){
          h += '<rect x="' + f1(bx) + '" y="' + f1(ib - bmax) + '" width="' + f1(bw)
            + '" height="1.6" fill="var(--bg3)" opacity=".95"/>';
        }
      }
      if (incm[i] != null && incm[i] > 0){
        var yh = ib - Math.min(bmax, incm[i] / mxi * bmax);
        if (!hst){ hdp = 'M' + f1(bx) + ',' + f1(yh); hst = true; }
        else hdp += 'H' + f1(bx) + 'V' + f1(yh);
        hdp += 'H' + f1(bx + bw);
      }
    }
    if (hst) h += '<path d="' + hdp + '" fill="none" stroke="var(--txt3)" stroke-width="1"'
      + ' stroke-dasharray="2 3" opacity=".5" stroke-linejoin="round"/>';
    h += '<line x1="' + pL + '" y1="' + ib + '" x2="' + f1(pL + iw) + '" y2="' + ib
      + '" stroke="var(--line)" stroke-width="1"/>';
    /* 副图自己的刻度。不标的话读者不知道满格是几家，只能看相对高低——而
       「相对高低」上面那条曲线已经回答过了，副图要答的是「每分钟进了几家」。 */
    h += '<text x="' + f1(xR + 4) + '" y="' + f1(ib - bmax + 3) + '" text-anchor="start">'
      + Math.round(mxi) + '</text>';
    h += '<text x="' + f1(xR + 4) + '" y="' + f1(ib + 3) + '" text-anchor="start">0</text>';
  }

  /* 刻度钉在时间上而不是钉在档位上：盘中的 x 轴要能读出「才走到 10 点」，
     钉在档位上会让 4 个点均匀铺满全天。 */
  var marks = [[570, '09:30'], [600, '10:00'], [630, '10:30'], [660, '11:00'],
    [690, '11:30'], [810, '13:30'], [840, '14:00'], [870, '14:30'], [900, '15:00']];
  var mEnd = m2(C.at[n - 1]);
  for (i = 0; i < marks.length; i++){
    if (marks[i][0] > mEnd) break;
    if (tight && marks[i][0] !== 570 && marks[i][0] !== 690 && marks[i][0] !== 900) continue;
    var xm2 = pL + curvePos(marks[i][0]) * iw;
    var anc = (marks[i][0] === 570) ? 'start' : (marks[i][0] === 900 ? 'end' : 'middle');
    h += '<text x="' + f1(xm2) + '" y="' + (Hh - 2) + '" text-anchor="' + anc + '">'
      + marks[i][1] + '</text>';
  }

  /* 悬停层：一条命中用的透明矩形 + 一个空壳 <g>。矩形要 fill="transparent"
     而不是 none——none 不参与命中测试，鼠标落在空白处就收不到事件。
     空壳放最后 = 画在最上层，竖线才不会被柱子和曲线盖住；内容由 cvHovAt 现填，
     它只在鼠标移动时改一次，进不了这张每次都要重新生成的字符串。 */
  h += '<rect x="' + pL + '" y="' + pT + '" width="' + iw + '" height="' + (ib - pT)
    + '" fill="transparent"/>';
  h += '<g class="cvhov" style="display:none"></g>';

  /* 几何与数据挂在模块级变量上，悬停时按它反查下标。卡片每 30 秒重建一次，
     重建会把这张 svg 换成新的，悬停状态由 repaintSenti 里的 cvHovRestore 接回来。 */
  CVG = { W: W, H: Hh, pL: pL, iw: iw, pT: pT, ib: ib, ymax: ymax, n: n,
    at: C.at, a: a, med: med, lo: lo, hi: hi, inc: inc, incm: incm,
    tight: tight, smp: sp, nx: nx, ny: ny };
  cvHovBind();
  return h + '</svg>';
}

/* ---- 当日曲线悬停 ----
 *
 * 曲线是一条边走边抬的线，回答不了「10:15 那一刻多少家」——横轴刻度一小时一格，
 * 盘中的弯折全在格与格之间。所以悬停要同时给出四组数：累积、历史同刻中位（带
 * 区间）、本档新增速率、以及本地采样到的「此刻封住」。四个数放在一个深色气泡里，
 * 两三行字比在图上再加四条线便宜得多。
 *
 * 事件挂在 document 上，不挂在 svg 上：卡片 30 秒重建一次，挂在 svg 上的监听每次
 * 都要重绑，漏一次就静默失效；而「没绑上」和「没悬停」在屏幕上长得一模一样。
 */
var CVG = null, _cvX = null, _cvY = null;

function cvHovBind(){
  if (window._cvBound) return;
  window._cvBound = 1;
  document.addEventListener('pointermove', cvHovMove, { passive: true });
  document.addEventListener('pointerdown', cvHovMove, { passive: true });
  window.addEventListener('scroll', cvHovOff, { passive: true });
}

function cvHovOff(){
  _cvX = null; _cvY = null;
  var g = document.querySelector('#sentiBody svg.sntcv .cvhov');
  if (g){ g.style.display = 'none'; g.innerHTML = ''; }
}

function cvHovMove(e){
  var t = e.target;
  var svg = (t && t.closest) ? t.closest('svg.sntcv') : null;
  if (!svg){ cvHovOff(); return; }
  _cvX = e.clientX; _cvY = e.clientY;
  cvHovAt(svg, e.clientX, e.clientY);
}

/* 重建后把气泡接回来。没有这一步的话，鼠标停在图上不动时，每 30 秒气泡会闪掉一次，
   得动一下鼠标才回来——看着像悬停坏了。 */
function cvHovRestore(){
  if (_cvX == null) return;
  var svg = document.querySelector('#sentiBody svg.sntcv');
  if (svg) cvHovAt(svg, _cvX, _cvY);
}

function cvHovAt(svg, cx, cy){
  var G = CVG, g = svg.querySelector('.cvhov');
  if (!G || !g){ cvHovOff(); return; }
  var q1 = function(v){ return v.toFixed(1); };
  /* 用 CTM 反解，不自己按 rect 宽度折算：svg 有 width="W" 又有 CSS width:100%，
     两者差几像素时手算的坐标会横着偏，越靠右边偏得越多。 */
  var ctm = svg.getScreenCTM();
  if (!ctm) return;
  var p0 = svg.createSVGPoint();
  p0.x = cx; p0.y = cy;
  var v = p0.matrixTransform(ctm.inverse());
  if (v.x < G.pL - 2 || v.x > G.pL + G.iw + 2 || v.y < G.pT - 2 || v.y > G.ib + 6){
    cvHovOff(); return;
  }
  /* 按 x 找最近的一档，不按「第几格」：横轴是真实时间，格与格之间不等距。 */
  var i = 0, k, best = 1e9;
  for (k = 0; k < G.n; k++){
    var dx = Math.abs(G.nx(k) - v.x);
    if (dx < best){ best = dx; i = k; }
  }
  var t = G.at[i];
  var mins = Math.floor(t / 10000) * 60 + Math.floor(t % 10000 / 100);
  var hhmm = ('0' + Math.floor(mins / 60)).slice(-2) + ':' + ('0' + (mins % 60)).slice(-2);
  var x = G.nx(i);

  var rows = [];
  /* 窄图（分栏右栏、手机）上气泡要缩：176 宽放在 366 的图上就是半张图，把要读的
     那段线全盖住了。窄图只留「一个数」，横向对比在宽的图上再看。 */
  var tT = !!G.tight;
  if (G.a[i] != null) rows.push([tT ? '曾触板' : '曾触板累积', G.a[i] + ' 家']);
  if (G.med[i] != null){
    var rg = (G.lo[i] != null && G.hi[i] != null) ? '（' + G.lo[i] + '–' + G.hi[i] + '）' : '';
    rows.push(['历史中位', G.med[i] + ' 家' + rg]);
  }
  if (G.inc[i] != null && G.inc[i] > 0){
    var s2 = '+' + G.inc[i].toFixed(1);
    if (G.incm[i] != null && !tT) s2 += '｜历史 ' + (G.incm[i] >= 0 ? '+' : '') + G.incm[i].toFixed(1);
    rows.push([tT ? '新增/15分' : '新增 / 15 分', s2]);
  }
  var sv = cvSmpAt(G.smp, mins);
  if (sv != null) rows.push([tT ? '封住' : '此刻封住', sv + ' 家']);

  var w = tT ? 146 : 176, lh = 13, hgt = 12 + rows.length * lh + 7;
  var tx = x + 12, ty = v.y - hgt - 12;
  if (tx + w > G.W - 2) tx = x - w - 12;      // 贴右边就翻到左侧
  if (tx < 2) tx = 2;
  if (ty < 2) ty = v.y + 14;                  // 贴顶就翻到下方
  if (ty + hgt > G.H - 2) ty = G.H - hgt - 2;

  var s3 = '<line class="gl" x1="' + q1(x) + '" y1="' + G.pT + '" x2="' + q1(x) + '" y2="' + G.ib + '"/>';
  s3 += '<rect class="tipbg" x="' + q1(tx) + '" y="' + q1(ty) + '" width="' + w + '" height="' + hgt
    + '" rx="4"/>';
  s3 += '<text class="tl" x="' + q1(tx + 8) + '" y="' + q1(ty + 13) + '">' + hhmm + '</text>';
  for (k = 0; k < rows.length; k++){
    var yy = ty + 13 + (k + 1) * lh;
    s3 += '<text class="tl" x="' + q1(tx + 8) + '" y="' + q1(yy) + '">' + rows[k][0] + '</text>';
    s3 += '<text x="' + q1(tx + w - 8) + '" y="' + q1(yy) + '" text-anchor="end">' + rows[k][1] + '</text>';
  }
  /* 点只标主曲线和「此刻封住」两处；副图的柱子不给点——柱高是「这一档 15 分钟
     的流量」，点上去会被读成某一刻的瞬时值，和竖线对不上。 */
  if (G.a[i] != null){
    s3 += '<circle cx="' + q1(x) + '" cy="' + q1(G.ny(G.a[i])) + '" r="2.6"'
      + ' fill="var(--up)" stroke="var(--surface)" stroke-width="1"/>';
  }
  if (sv != null){
    s3 += '<circle cx="' + q1(x) + '" cy="' + q1(G.ny(Math.min(sv, G.ymax))) + '" r="2.2"'
      + ' fill="var(--up)" opacity=".55"/>';
  }
  g.innerHTML = s3;
  g.style.display = '';
}

/* 本地采样是 [距零点的分钟, 涨停家数, 跌停家数]。取「不晚于此刻的最后一次」，
   不外推也不插值：10:20 悬停而手上只有 10:12 的采样时，显示 10:12 那个数比画一条
   推出来的线诚实。 */
function cvSmpAt(smp, mins){
  if (!smp) return null;
  var v = null;
  for (var i = 0; i < smp.length; i++){
    if (smp[i][0] > mins + 2) break;
    if (smp[i][1] != null) v = smp[i][1];
  }
  return v;
}

/* 连板梯队的形状。满宽之下有两种画法：分段堆叠条（一段一家、段宽占比）和
   横向条形（一档一行、条长按家数）。前者在 1252px 里会让首板那一段宽到
   845px、中间孤零零一个「31」；后者每档都有自己的行，宽屏只会让条更长，
   不会让留白变大。所以取横向条形。 */
function ladderBars(L){
  var nm = ['首板', '2板', '3板', '4板', '5板', '6板', '7板', '8板+'];
  var i, mx = 0;
  for (i = 0; i < L.t.length; i++) if (L.t[i] > mx) mx = L.t[i];
  if (!mx) return '';
  var h = '<div class="lbbars">';
  for (i = 0; i < L.t.length; i++){
    if (!L.t[i]) continue;
    h += '<div class="lbr' + (i >= 3 ? ' hi' : '') + '">'
      + '<span class="lbn">' + nm[i] + '</span>'
      + '<i style="width:' + (L.t[i] / mx * 100).toFixed(1) + '%"></i>'
      + '<b>' + L.t[i] + '</b></div>';
  }
  return h + '</div>';
}

/* 只换四象限那张卡，不重建整个板块地图。
   整块重画会把 hover 态、展开的明细、滚动位置一起清掉，而每 60 秒来一次
   就够烦了——盘中这张卡片要跟着 30 秒的接口节奏动，更不能整块刷。 */
function repaintQuad(){
  var el = document.getElementById('scqCard');
  if (!el) return;
  var wrap = document.createElement('div');
  wrap.innerHTML = secQuadCard();
  var nw = wrap.firstChild;
  if (nw && nw.className && nw.className.indexOf('scq') >= 0) el.parentNode.replaceChild(nw, el);
}

/* 板块地图头部的「全 A 成交额」（原「今日概况」统计卡，2026-12-21 挪到这儿）。
   数据：/api/mkt 的 amt（沪深全 A 个股成交额，亿元整数）与 hist.a 同口径。
   - 盘中（live/snap）：只能和「昨日同刻」比（接口附带的 intra：昨日分时累计）。
     10:30 的 6,000 亿和昨日全天 1.35 万亿算出来的 -55% 是时间没走完，不能上卡片；
     昨日同刻没拿到（管线未生成/读不到）时只显示昨全天当尺子，不算百分比。
   - 收盘静态模式（close）：hist 最后一天就是今天，昨 = 退一格，日环比是收盘对收盘。
   对比用日期比较而不是下标硬退：接口失败/节假日时最后一条不一定正好是昨天。
   头部每次 renderSectors 重建后会再调一次本函数，所以 DOM 节点每次重新查。 */
function paintAamt(){
  var el = document.getElementById('cAamt');
  if (!el) return;
  var nw = MKT_NOW || {}, H = MKT_HIST || {};
  var amt = nw.amt, day = nw.d, a = H.a, d = H.d;
  if (!(amt > 0) && a && a.length){            // 接口还没回：先用内联基线兜底
    amt = a[a.length - 1]; day = d && d[d.length - 1];
  }
  var sEl = document.getElementById('cAamts');
  /* 时刻：盘中/快照模式是 /api/mkt 的 snapAt（请求那刻的 HH:MM），跨日补上日期；
     收盘/内联基线只有交易日，写「MM-DD 收盘」。不标出来就看不出是几点的量。 */
  var tEl = document.getElementById('cAamtT');
  if (tEl){
    var at = nw.snapAt || '';
    var tt = '';
    if (amt > 0){
      if (at) tt = '截至 ' + (day && day !== bjToday() ? day.slice(5) + ' ' : '') + at;
      else if (day) tt = day.slice(5) + ' 收盘';
    }
    tEl.textContent = tt;
  }
  if (!(amt > 0)){
    el.className = 'av'; el.textContent = '-';
    if (sEl) sEl.textContent = '沪深全 A';
    return;
  }
  var isLive = (nw.mode === 'live' || nw.mode === 'snap');
  var intr = isLive ? nw.intra : null;
  var hhmm = +(String(nw.snapAt || '').replace(':', '')) || 0;
  if (intr && intr.a && intr.a.length && intr.at && intr.at.length && hhmm){
    /* 昨日 at 是升序的 HHMM 整数（931..1500，无 1459），取 <= 当前时刻的最后一档。
       午休（11:30~13:00）自然落在 1130——今日成交额也停在那儿，两边对齐。 */
    var yi = -1;
    for (var k = 0; k < intr.at.length; k++){
      if (intr.at[k] <= hhmm) yi = k; else break;
    }
    if (yi >= 0 && intr.a[yi] > 0){
      var ya = intr.a[yi], yp = (amt / ya - 1) * 100, yc = cc(yp);
      el.textContent = fyamt(amt);
      el.className = 'av ' + yc;
      /* 15:00 之后（settle 段）今日已收盘，昨日最后一档就是昨全天：文案回到「昨」 */
      var pre = hhmm > 1500 ? '昨 ' : '较昨同刻 ';
      if (sEl) sEl.innerHTML = pre + fyamt(ya) + ' · <span class="' + yc + '">' + fpc(yp) + '</span>';
      return;
    }
  }
  var y = 0, i = (a && a.length) ? a.length - 1 : -1;
  if (i >= 0 && d && day && d[i] >= day) i--;
  if (i >= 0 && a[i] > 0) y = a[i];
  el.textContent = fyamt(amt);
  if (!y){
    el.className = 'av';
    if (sEl) sEl.textContent = '沪深全 A · 昨 -';
    return;
  }
  if (isLive){
    /* 盘中拿不到昨日同刻：不给百分比，只给昨全天当尺子 */
    el.className = 'av';
    if (sEl) sEl.textContent = '昨 ' + fyamt(y) + ' · 沪深全 A';
    return;
  }
  var pct = (amt / y - 1) * 100, cls = cc(pct);
  el.className = 'av ' + cls;
  if (sEl) sEl.innerHTML = '昨 ' + fyamt(y) + ' · <span class="' + cls + '">' + fpc(pct) + '</span>';
}

function loadMktSnap(force){
  if (MKT_REQ) return;
  /* 30 秒的成交额轮询和 60 秒的 loadFull 都会调到这里，错开 15 秒免得同一分钟打两发。
     force（点「重算」）时跳过防抖和服务端 30 秒桶，强制向 Worker 要一次最新值。 */
  if (!force && MKT_AT && Date.now() - MKT_AT < 15000) return;
  MKT_REQ = true; MKT_AT = Date.now();
  return fetch('/api/mkt' + (force ? '?fresh=1' : ''), force ? { cache: 'no-store' } : undefined)
    .then(function(r){ return r.json(); }).then(function(j){
    MKT_REQ = false;                    // 每轮都重新拉：盘中这个数是会动的
    if (!(j && j.ok && j.c > 0 && j.n >= 100)) throw new Error('empty');
    MKT_NOW = j;
    // 接口顺带带回 250 天历史（Actions 每天重写）。内联那份是部署时固化的，
    // 不覆盖的话，一个月不发布散点云就停在原地，而「今天」每天往里走。
    if (j.hist && j.hist.d && j.hist.d.length >= 60) MKT_HIST = j.hist;
    repaintQuad();
    paintAamt();
    paintFear();                   // 全市场家数/成交额变了，恐贪指数跟着重算
    return MKT_NOW;
  }).catch(function(){
    // 失败时卡片显示的是基线最后一天（日期标签会写明是哪天），不会有错数。
    // 但用户多半是刚打开页面，20 秒后再试一次比让他手动刷新强。
    MKT_REQ = false;
    paintAamt();
    if (!MKT_RETRY){
      MKT_RETRY = setTimeout(function(){ MKT_RETRY = null; loadMktSnap(); }, 20000);
    }
    return null;
  });
}

/* ---------- 板块占比走势 ----------
   数据来自 worker/src/sec_hist.js：250 个交易日的「占本组行业格成交额」，
   按当前口径回算（每个指数只算成交额最大那只、主题不进分母、三组各算各的）。
   页面原本只有今天一个点，看不出这个占比是刚起来还是已经走了一半；
   一条曲线加一个分位，比再看十个涨跌幅有用。 */
function bjToday(){
  var bj = new Date(Date.now() + 8 * 3600 * 1000);
  return bj.toISOString().slice(0, 10);
}
function dayGap(a, b){
  var A = Date.parse(a + 'T00:00:00Z'), B = Date.parse(b + 'T00:00:00Z');
  if (!isFinite(A) || !isFinite(B)) return 999;
  return Math.round((B - A) / 86400000);
}

/* 静态基线只到生成那天（sec_hist.js 由日线回算）。不接增量的话，
   一周后曲线就永远停在那个日期——图上看着「没变化」，实际是没数据。
   这里用 secdaily 的日档（每天收盘存一份 36 格成交额）把尾巴接上：
   日档只存成交额，占比在这里按当天的组内行业合计现算，口径和基线一致。
   日档最多 64 条，约三个月，之后旧记录滑出——但基线覆盖更早的部分，接得上。 */
var SEC_EXTRA = null, SEC_EXTRA_TS = 0;
function secHistExtra(){
  if (SEC_EXTRA && Date.now() - SEC_EXTRA_TS < 60000) return SEC_EXTRA;
  var H = SEC_HIST, base = SEC_BASE || [];
  if (!H || !H.d || !H.d.length || !base.length){ SEC_EXTRA = {}; SEC_EXTRA_TS = Date.now(); return SEC_EXTRA; }
  var last = H.d[H.d.length-1], thMap = {}, i, k;
  for (i=0;i<SECS.length;i++) if (SECS[i].th) thMap[SECS[i].key] = 1;
  var out = {};
  for (i=0;i<base.length;i++){
    var r = base[i];
    if (!r || !r.d || r.d <= last || !r.s) continue;
    var den = {};
    for (k in r.s){
      if (thMap[k]) continue;
      var g = k.split('/')[0];
      den[g] = (den[g] || 0) + r.s[k];
    }
    for (k in r.s){
      var g2 = k.split('/')[0];
      if (!(den[g2] > 0)) continue;
      if (!out[k]) out[k] = [];
      out[k].push([r.d, Math.round(r.s[k] / den[g2] * 1000)]);
    }
  }
  SEC_EXTRA = out; SEC_EXTRA_TS = Date.now();
  return out;
}

/** 一格的完整占比序列：基线（跳掉上市前的 0）+ 日档增量。 */
function secHistArr(key){
  var H = SEC_HIST;
  if (!H || !H.s || !H.s[key]) return null;
  var raw = H.s[key], i, n = raw.length, started = false;
  var v = [], d = [];
  for (i=0;i<n;i++){
    if (raw[i] > 0) started = true;
    if (started){ v.push(raw[i]); d.push(H.d[i]); }
  }
  var ex = secHistExtra()[key] || [];
  for (i=0;i<ex.length;i++){
    if (!d.length || ex[i][0] > d[d.length-1]){ v.push(ex[i][1]); d.push(ex[i][0]); }
  }
  return { v:v, d:d };
}

/** 某格当前占比在过去一年里的分位。格子太多，不可能每格都点开看曲线，
    所以把分位塞进 tooltip——鼠标停一下就知道「这条线是不是已经走到高位」。 */
function secSharePct(key, share){
  var h = secHistArr(key);
  if (!h || h.v.length < 40) return null;
  var a = h.v, cur = Math.round(share * 1000), n = 0, i;
  for (i=0;i<a.length;i++) if (a[i] <= cur) n++;
  return n / a.length * 100;
}

/** 某个值在一条历史序列里的分位（0 最低、100 最高）。没有历史返回 null。 */
function mktPct(arr, v){
  if (!arr || arr.length < 40) return null;
  var n = 0;
  for (var i=0;i<arr.length;i++) if (arr[i] / 10 <= v) n++;
  return n / arr.length * 100;
}

/* 最近完整交易日的全 A 快照，来自 /api/mkt。null 的时候卡片退回内联基线，
   并标注日期——宁可显示「截至 11-12」，也不要在页面上留一块空白。 */
var MKT_NOW = null;

/* 散点的点阵（secQuadCard 填充）。250 个点若各做一个 <circle>，DOM 多 500 个节点、
   HTML 多 25KB；这里只在 <g> 上接事件，点击坐标反算回 viewBox 再找最近点。 */
var SCQ_PTS = null;

/* 集中度 × 宽度 四象限。
   单看集中度会误判：半导体占到 40%，可以是「主线就在这儿」，也可以是「别的全塌了
   只剩它在成交」。单看宽度也会误判：18 个行业 15 个在涨，可能是普涨，也可能是
   每个都涨 0.1% 的假扩散。两个数放一张图，四种状态才分得开：
     高集中 + 窄  → 抱团（赚指数不赚面）
     高集中 + 宽  → 主线上攻（有主线也在扩散）
     低集中 + 宽  → 轮动扩散（追高容易挨打）
     低集中 + 窄  → 涣散（没有主线）
   灰色点＝近一年每个交易日的位置，蓝点＝今天。今天在哪个象限、这个象限过去
   一年出现过多少次，一眼可见——单个数字没有「常态」作参照，就只是数字。 */
var QUAD_INFO = {
  hl:{ n:'抱团',  c:'#a8541c' },
  hw:{ n:'主线上攻', c:'#b3383d' },
  lw:{ n:'轮动扩散', c:'#2563eb' },
  ll:{ n:'涣散无主线', c:'#5b6472' }
};
function secQuadCard(){
  var H = MKT_HIST;
  if (!H || !H.c || H.c.length < 60 || !H.b) return '';

  var last = H.c.length - 1;
  var now = MKT_NOW;
  var conc = now ? now.c : H.c[last] / 10;
  var brd = now ? now.b : (H.b[last] || 0) / 10;
  // 宽度是个股口径：上涨家数 ÷ (上涨+下跌)。行业数只用来做数据完整性校验
  // （MKT_INDS 匹配不全时 /api/mkt 会直接抛错，这里再兜一层）。
  var upN = now ? now.stockUp : (H.u ? H.u[last] : 0);
  var dnN = now ? now.stockDn : (H.w ? H.w[last] : 0);
  // n 是「当日有成交的个股数」，stockN 是「涨+跌」（不含平盘）。
  // 文案写的是「有成交 X 只」，得用前者，否则平盘那几十只被悄悄漏掉。
  var nStk = now ? (now.n || now.stockN || (upN + dnN)) : (H.n ? H.n[last] : 0);
  var top3 = (now && now.top3 && now.top3.length) ? now.top3 : (H.t3 || []);
  if (!(conc > 0) || !(upN + dnN >= 1000)) return '';

  // 「今天」这个词只在真的是今天时才用。周六早上打开页面，行情还是周五收盘的，
  // 标成「今天」会让人以为周末在交易。
  var bjDay = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  var curDay = now ? now.d : H.d[last];
  // 盘中的 c 只走了半截成交额，收盘值会和它不一样。标出来，别让人把 14:30 的
  // 21.6% 当成今天的终值记在心里。
  var mode = (now && now.mode) || 'close';
  var snapAt = (now && now.snapAt) || '';
  var dayTag = mode === 'live' ? '盘中 ' + snapAt
    : mode === 'snap' ? '快照 ' + snapAt
      : curDay === bjDay ? '今天收盘' : curDay.slice(5) + ' 收盘';

  var i, C = [], B = [], CI = [];
  for (i=0;i<H.c.length;i++){
    // CI 存回原始下标：点云跳过了 c=0 的天，不记映射就找不回那天是哪日。
    if (H.c[i] > 0){ C.push(H.c[i] / 10); B.push((H.b[i] || 0) / 10); CI.push(i); }
  }
  if (C.length < 60) return '';

  var sortedC = C.slice().sort(function(x,y){ return x - y; });
  var cMed = sortedC[Math.floor(sortedC.length / 2)];
  var hiC = conc >= cMed, wide = brd >= 50;
  var qKey = (hiC ? 'h' : 'l') + (wide ? 'w' : 'l');
  var q = QUAD_INFO[qKey];
  var cMax = Math.max.apply(null, C.concat([conc]));
  var cMin = Math.min.apply(null, C.concat([conc]));
  var pad = (cMax - cMin) * 0.13 || 2;
  var ylo = Math.max(0, cMin - pad), yhi = cMax + pad;

  // 历史里落在同一象限的比例——单点没有「常态」参照，这个数才是参照。
  var sameN = 0;
  for (i=0;i<C.length;i++) if ((C[i] >= cMed) === hiC && (B[i] >= 50) === wide) sameN++;
  var samePct = sameN / C.length * 100;

  // 同一张图出两套画布：桌面 620×210（渲染到约 1050px，字号≈15px），
  // 手机 360×190（渲染到 370px，几乎 1:1，字号 9.5px）。
  // SVG 是矢量的，宽度缩小所有字等比缩小——用一套 620 的画布塞进 370px 屏，
  // 9px 字会变成 5.4px，等于没有。两套各约 2KB，比自己算缩放便宜。
  var mkSvg = function (W, HT, ml, mr, mt, mb, fs, dot, cls) {
    var x0 = ml, x1 = W - mr, y0 = mt, y1 = HT - mb;
    var px = function(v){ return x0 + Math.max(0, Math.min(100, v)) / 100 * (x1 - x0); };
    var py = function(v){ return y1 - (v - ylo) / (yhi - ylo) * (y1 - y0); };

    // 250 个点不用 250 个 <circle>：一个 path 里串起来，描边圆头就是点。
    var pG = '', pA = '';
    for (i=0;i<C.length;i++){
      var seg = 'M' + px(B[i]).toFixed(1) + ' ' + py(C[i]).toFixed(1) + 'h0';
      if ((C[i] >= cMed) === hiC && (B[i] >= 50) === wide) pA += seg; else pG += seg;
    }
    var tX = px(brd), tY = py(conc);
    var txAnchor = tX > x1 - W * 0.08 ? 'end' : (tX < x0 + W * 0.08 ? 'start' : 'middle');
    var txDx = txAnchor === 'end' ? -7 : (txAnchor === 'start' ? 7 : 0);

    var yTick = [cMax, cMed, cMin];
    var tk = '';
    for (i=0;i<yTick.length;i++){
      tk += '<text x="' + (ml - 4) + '" y="' + (py(yTick[i]) + 3).toFixed(1)
        + '" text-anchor="end" font-size="' + fs + '" fill="#a7aeb9">'
        + yTick[i].toFixed(0) + '%</text>';
    }
    var xRow = '';
    var xs = [0, 50, 100];
    for (i=0;i<xs.length;i++){
      xRow += '<text x="' + px(xs[i]).toFixed(1) + '" y="' + (y1 + 15)
        + '" text-anchor="' + (i === 0 ? 'start' : (i === 2 ? 'end' : 'middle'))
        + '" font-size="' + fs + '" fill="#a7aeb9">' + xs[i] + '%</text>';
    }

    // 角标签垫一圈白：点云密的地方（左下、右上）纯灰字会被点淹没，
    // paint-order=stroke 让描边只画在字的外圈，不啃字形
    var lbl = function(t, x, y, anch){
      return '<text x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" text-anchor="' + anch
        + '" font-size="' + (fs * 1.05).toFixed(1) + '" fill="#b6bdc9" stroke="#fff"'
        + ' stroke-width="' + (fs * 0.3).toFixed(1) + '"'
        + ' paint-order="stroke" stroke-linejoin="round">' + t + '</text>';
    };

    // data-g 把绘图区几何带出去：点击时按同一组数反算每个点的位置，
    // 就不用在页面里重新实现一遍映射，也不会两处漂移。
    return '<svg class="' + cls + '" viewBox="0 0 ' + W + ' ' + HT + '"'
      + ' data-g="' + [x0, x1, y0, y1, ylo.toFixed(2), yhi.toFixed(2)].join(',') + '"'
      + ' role="img" aria-label="集中度与宽度四象限散点图">'
      + '<line x1="' + px(50).toFixed(1) + '" y1="' + y0 + '" x2="' + px(50).toFixed(1)
      + '" y2="' + y1 + '" stroke="#dde2ea" stroke-dasharray="3 3"/>'
      + '<line x1="' + x0 + '" y1="' + py(cMed).toFixed(1) + '" x2="' + x1 + '" y2="'
      + py(cMed).toFixed(1) + '" stroke="#dde2ea" stroke-dasharray="3 3"/>'
      + '<path d="' + pG + '" stroke="#c3cad6" stroke-width="' + dot + '" stroke-linecap="round" fill="none"/>'
      + '<path d="' + pA + '" stroke="' + q.c + '" stroke-width="' + (dot * 1.13).toFixed(2)
      + '" stroke-linecap="round" fill="none" stroke-opacity=".6"/>'
      + '<circle cx="' + tX.toFixed(1) + '" cy="' + tY.toFixed(1) + '" r="' + (dot * 3).toFixed(1)
      + '" fill="' + q.c + '" fill-opacity=".14"/>'
      + '<circle cx="' + tX.toFixed(1) + '" cy="' + tY.toFixed(1) + '" r="' + (dot * 1.47).toFixed(1)
      + '" fill="' + q.c + '" stroke="#fff" stroke-width="1.4"/>'
      + '<text x="' + (tX + txDx).toFixed(1) + '" y="' + (tY - dot * 2.7).toFixed(1)
      + '" text-anchor="' + txAnchor + '" font-size="' + (fs * 1.1).toFixed(1)
      + '" font-weight="700" fill="' + q.c + '">'
      + (mode === 'live' ? '盘中' : mode === 'snap' ? '快照'
        : curDay === bjDay ? '今天' : curDay.slice(5)) + '</text>'
      + lbl('抱团', x0 + 5, y0 + fs + 2, 'start')
      + lbl('主线上攻', x1 - 5, y0 + fs + 2, 'end')
      + lbl('涣散', x0 + 5, y1 - 5, 'start')
      + lbl('轮动扩散', x1 - 5, y1 - 5, 'end')
      + tk + xRow
      + '<g class="scqs"></g>'
      + '</svg>';
  };
  var svgD = mkSvg(620, 210, 42, 16, 14, 24, 9, 3, 'd');
  var svgM = mkSvg(360, 190, 36, 10, 12, 20, 9.5, 2.6, 'm');
  var svg = svgD + svgM;

  // 点阵挂到模块级，事件监听里直接查，不用把闭包层层传下去。
  // T/IND 是「那天的前三大行业」：只有 24% 这个数字回答不了「钱堆在哪条线」。
  // T3P 是那三个行业当天的涨幅（百分数×100）——名字不带数字，
  // 普跌的日子会被读成「这三个在涨」。老日档没有这个数组，读了给空。
  SCQ_PTS = { C: C, B: B, I: CI, D: H.d, U: H.u || [], W: H.w || [],
              T: H.t || [], IND: H.ind || [], T3P: H.t3p || [],
              RC: H.c, RB: H.b,
              cur: C.length - 1, BRD: brd, CONC: conc };

  var c3 = mktPct(H.c, conc), b3 = mktPct(H.b, brd);
  // 个股口径集中度：成交额最大的 5% 个股 ÷ 全 A（margin-dashboard 借来的数）。
  // 行业口径抓行业抱团，这个抓个股抱团——单票吃下大份额时行业口径看不见它。
  var p5 = (now && now.p5 != null) ? now.p5 : (H.p5 ? H.p5[last] / 10 : null);
  var p53 = (p5 != null && H.p5) ? mktPct(H.p5, p5) : null;
  /* 行业名做成可点的：21.2% 只是一个结论，真正想知道的是「这 21% 是哪几只票
     堆出来的」。点开就是那个三级行业的成分股，带当日涨跌和成交额——这是
     「钱压在什么上」能落到具体标的上的最短路径。
     用 <b> 而不是 <a>：这句是叙述，蓝色下划线会把句子切成三块。 */
  var names = top3.length
    ? top3.map(function(n){
        return '<b class="indlk" data-n="' + esc(n) + '" role="button" tabindex="0">'
          + esc(n) + '</b>';
      }).join('、')
    : '前三大行业';
  var upTxt = upN + '/' + (upN + dnN);
  // 描述里用「767 涨 4793 跌」而不是「767/5560 只在涨」——后者要读两遍才懂，
  // 而且分母到底是「全部股票」还是「涨+跌」在句子里看不清。
  var tally = upN + ' 涨 ' + dnN + ' 跌';
  var desc;
  if (hiC && !wide) desc = '钱压在 ' + names + ' 上（TOP3 占 ' + conc.toFixed(1) + '%），'
    + '全 A ' + tally + '——钱只挤在这几个赛道，面没跟上。';
  // 这里原来写「X 领涨」：TOP3 取的是成交额，不是涨幅，普跌的日子里照样是它们三个，
  // 一句「领涨」就把结论说反了。改成只说「钱集中在哪」，涨跌交给数字。
  else if (hiC && wide) desc = '钱集中在 ' + names + '（TOP3 占 ' + conc.toFixed(1) + '%），'
    + tally + '——主线在，也在往外扩散。';
  else if (!hiC && wide) desc = tally + '，TOP3 只占 ' + conc.toFixed(1)
    + '%——钱在轮着走，追高容易挨打。';
  else desc = tally + '，TOP3 只占 ' + conc.toFixed(1)
    + '%——没有主线，别硬找。';

  // 成交额单列：宽度回答「多少票在涨」，成交额回答「这个市场今天有多热」，
  // 两个数放一起才看得出「缩量普涨」这类组合。
  var stockLine = ''
    + '<p class="scqstk">全 A 有成交 ' + nStk + ' 只'
    + ((now && now.amt > 0) ? ' · 成交 ' + now.amt + ' 亿' : '') + '</p>';

  // 四个象限各是什么、该不该动手。按图上的方位排（左上→右上→左下→右下），
  // 浮窗里的小矩阵和散点图对得上，不用再看第二遍。
  var QUAD_DOC = {
    hl: ['抱团', '钱压在少数行业，其余在跌', '只做主线，别抄底边缘'],
    hw: ['主线上攻', '主线领涨，而且在扩散', '跟随主线，可以加仓'],
    ll: ['涣散', '没主线，也没普涨', '降仓，等信号'],
    lw: ['轮动扩散', '钱在轮着走，谁都能涨一点', '别追高，等回落']
  };
  var cell = function (k) {
    var doc = QUAD_DOC[k];
    return '<div class="scqcell" style="border-left-color:' + QUAD_INFO[k].c + '">'
      + '<b>' + doc[0] + (k === qKey ? '<i>现在</i>' : '') + '</b>'
      + '<span>' + doc[1] + '</span>'
      + '<span class="act">→ ' + doc[2] + '</span></div>';
  };
  var pop = '<div class="scqpop">'
    + '<p class="scqaxs">纵轴 上高下低＝集中度 · 横轴 左低右高＝宽度</p>'
    + '<div class="scqgrid">' + cell('hl') + cell('hw') + cell('ll') + cell('lw') + '</div>'
    + '<p class="scqfoot">近一年有 ' + samePct.toFixed(0) + '% 的交易日站在你这一格（'
    + sameN + '/' + C.length + '）。同格天数越多，说明眼下越像常态；'
    + '越少，越可能是转折。</p></div>';

  return '<div class="scq" id="scqCard">'
    + '<div class="scqhd"><span>全 A 集中度 × 宽度</span>'
    + '<em class="scqb" style="color:' + q.c + '">' + q.n + '</em>'
    + '<span class="scqtag" title="全 A 个股口径：5223 只 A 股逐只统计涨跌，当日有成交的 '
    + nStk + ' 只进样本。集中度按 EM2016 三级行业（244 个）的个股成交额加总。'
    + '盘中每 30 秒按当时的累计成交额重算一次，所以数字会一直动；收盘后由管线'
    + '按全天成交额回算，以那个为准。'
    + '与下方 36 格（ETF 成交额，532 亿）不是同一套数据，差 30 倍是正常的。">'
    + nStk + ' 只 · ' + dayTag + '</span>'
    + '<i class="scqhelp" role="button" tabindex="0" title="四个象限是什么意思"'
    + ' onclick="var s=this.closest(&#39;.scq&#39;);s.classList.toggle(&#39;open&#39;);event.stopPropagation()"'
    + '>?</i></div>'
    + '<div class="scqbody"><div class="scqplot">' + svg
    + '<div class="scqtip"></div>'
    + '<div class="scqax"><span>灰点＝近一年每个交易日，点任意一点看当天</span>'
    + '<span>横轴 上涨个股占比</span></div></div>'
    + '<div class="scqfoot"><div class="scqstats">'
    // 个股块紧挨着集中块：两个都是集中度，行业口径 24% vs 个股口径 43.5%，
    // 放一起才读得出「行业抱团」和「个股抱团」是两件事。放最后会被当成凑数的。
    + '<div class="scqe" title="成交额最大的 3 个三级行业（EM2016，244 个）合计占全市场'
    + '成交额的比重——抓「钱压在几个细分赛道里」。高于近一年中位算高集中，虚线就是那条中位线。'
    + '分位数＝今天这个数排在近一年第几：90 分位＝比一年里 90% 的日子都更集中。'
    + '单看会误判：25% 可以是主线就在这儿，也可以是别的全塌了只剩它在成交，'
    + '所以要配合右边「宽度」一起读。2026-11 之前按申万二级 128 个行业算，'
    + '行业更粗、数值偏高 5pt 左右，两段不要直接比。">'
    + '<span>集中</span><b>' + conc.toFixed(1) + '%</b>'
    + '<em>TOP3 行业 · ' + (c3 != null ? c3.toFixed(0) + ' 分位' : '—') + '</em></div>'
    + '<div class="scqe" title="成交额最大的 5% 个股占全市场成交额的比重——上一行的「集中」'
    + '按行业加总，抓的是行业抱团；这个数抓个股抱团：一只票单日吃下全市场百分之几的成交，'
    + '行业口径看不见它。两个口径一起看，才分得清钱压在一个行业还是压在几只票。">'
    + '<span>个股</span><b>' + (p5 != null ? p5.toFixed(1) + '%' : '—') + '</b>'
    + '<em>前 5% 成交 · ' + (p53 != null ? p53.toFixed(0) + ' 分位' : '—') + '</em></div>'
    + '<div class="scqe" title="全 A 个股口径：上涨家数 ÷（上涨＋下跌），50% 线以上算「宽」。'
    + '衡量涨的是不是普涨——15 个行业在涨也可能是每个都涨 0.1% 的假扩散，这个数能分辨。'
    + '分位数＝今天排在近一年第几。和「集中」配着读：高集中＋窄＝抱团，高集中＋宽＝主线上攻，'
    + '低集中＋宽＝轮动扩散，低集中＋窄＝涣散（点右上角 ? 看四格详解）。">'
    + '<span>宽度</span><b>' + brd.toFixed(0) + '%</b>'
    + '<em>' + upTxt + ' · ' + (b3 != null ? b3.toFixed(0) + ' 分位' : '—') + '</em></div>'
    + '<div class="scqe"><span>同象限</span><b>' + samePct.toFixed(0) + '%</b>'
    + '<em>' + sameN + ' / ' + C.length + ' 天</em></div>'
    + '</div>'
    + '<div class="scqdesc"><p class="scqd">' + desc + '</p>' + stockLine
    + '<p class="scqnote">虚线＝近一年中位（' + cMed.toFixed(1) + '% / 50%）。'
    + '轴向和四格含义点右上角 ? 看。</p></div>'
    + '</div></div>' + pop + '</div>';
}

/** 一格占比的走势卡。返回空串表示没有历史（新板块），不占位。
    顺带把这条序列登记到 TREND_REG，悬停读数要按 data-k 反查回去——
    250 个点不可能塞进 data 属性，也不可能每个点都做一个 DOM 节点。 */
var TREND_REG = {};
function secTrend(s){
  var h = secHistArr(s.key);
  if (!h || h.v.length < 20) return '';
  var a = h.v.slice(), dates = h.d.slice(), i;
  // 历史库只到上个交易日；差几天就把此刻的值接在后面。超过 5 天不接
  // （长假、数据管道没跑），否则会把周五的读数画成今天。
  var cur = Math.round(s.share * 1000);
  var appended = false;
  var lastD = dates[dates.length-1], today = bjToday();
  // 只在「值真的变了」时补。休市日快照等于上个交易日收盘，补上去会多一个平点，
  // 看起来像「最近几天没动」，实际是没数据。
  if (lastD !== today && dayGap(lastD, today) <= 5 && Math.abs(cur - a[a.length-1]) > 2){
    a.push(cur); dates.push(today); appended = true;
  }

  var mn = a[0], mx = a[0];
  for (i=1;i<a.length;i++){ if (a[i] < mn) mn = a[i]; if (a[i] > mx) mx = a[i]; }
  var pad = (mx - mn) * 0.14 || 1;
  var lo = Math.max(0, mn - pad), hi = mx + pad;
  var W = 640, H0 = 84, yOf = function(v){ return H0 - 6 - (v - lo) / (hi - lo) * (H0 - 12); };
  var xOf = function(k){ return k / (a.length - 1) * W; };

  // 最后一点如果是「补上来的此刻」，单独用虚线连——中间漏了几个交易日，
  // 画成实线等于假装这几天有数据。
  var joined = appended && a.length > 1 && dayGap(dates[a.length-2], dates[a.length-1]) > 1;
  var solidN = joined ? a.length - 1 : a.length;
  var d = '';
  for (i=0;i<solidN;i++){
    d += (i ? 'L' : 'M') + xOf(i).toFixed(1) + ' ' + yOf(a[i]).toFixed(1);
  }
  var tail = joined
    ? '<path d="M' + xOf(solidN-1).toFixed(1) + ' ' + yOf(a[solidN-1]).toFixed(1)
      + 'L' + xOf(a.length-1).toFixed(1) + ' ' + yOf(a[a.length-1]).toFixed(1)
      + '" fill="none" stroke="var(--accent)" stroke-width="1.7" stroke-dasharray="4 4"'
      + ' vector-effect="non-scaling-stroke"/>'
    : '';
  var sorted = a.slice().sort(function(u,v){ return u - v; });
  var med = sorted[Math.floor(sorted.length / 2)];
  var yMed = yOf(med).toFixed(1);

  var below = 0;
  for (i=0;i<a.length;i++) if (a[i] <= a[a.length-1]) below++;
  var pct = below / a.length * 100;

  // 分位只说事实，不替人下结论。颜色分开只是为了扫一眼能找到。
  var tagCls = pct >= 85 ? ' hi' : (pct <= 15 ? ' lo' : '');

  var head = s.th ? '占本组行业合计（与行业格重叠）'
    : '占' + s.g + 'ETF 成交额';
  // 悬停读数要用：序列、日期、y 轴换算（lo/hi/H0 已经折进 yOf 里了）
  TREND_REG[s.key] = { a:a, d:dates, yOf:yOf, H0:H0 };
  return '<div class="strend">'
    + '<div class="sthd"><span>' + head + '</span>'
    + '<b>' + (a[a.length-1] / 10).toFixed(1) + '%</b>'
    + '<span class="sttag' + tagCls + '">近一年 ' + pct.toFixed(0) + ' 分位</span>'
    + '<span style="margin-left:auto">区间 ' + (mn/10).toFixed(1) + '–' + (mx/10).toFixed(1)
    + '% · 中位 ' + (med/10).toFixed(1) + '%</span></div>'
    + '<svg class="stsvg" data-k="' + s.key + '" viewBox="0 0 ' + W + ' ' + H0 + '" preserveAspectRatio="none">'
    + '<line x1="0" y1="' + yMed + '" x2="' + W + '" y2="' + yMed
    + '" stroke="#aeb6c4" stroke-dasharray="5 5" vector-effect="non-scaling-stroke"/>'
    + '<path d="' + d + '" fill="none" stroke="var(--accent)" stroke-width="1.7"'
    + ' stroke-linejoin="round" vector-effect="non-scaling-stroke"/>'
    + tail
    + '<line x1="' + W + '" y1="' + (yOf(a[a.length-1]) - 5).toFixed(1) + '" x2="' + W
    + '" y2="' + (yOf(a[a.length-1]) + 5).toFixed(1)
    + '" stroke="var(--accent)" stroke-opacity=".45" vector-effect="non-scaling-stroke"/>'
    + '</svg>'
    + '<i class="stcur"><u></u></i><div class="sttip"></div>'
    + '<div class="stax"><span>' + dates[0].slice(0, 7) + '</span>'
    + '<span>虚线＝一年中位</span>'
    + '<span>' + dates[dates.length-1].slice(0, 7) + '</span></div>'
    + '</div>';
}

/** 今日各板块占比相对「上一交易日收盘」的变化（百分点）。没有基准返回 null。
    为什么只跟一个日终比、不取近 5 日均值：均值口径要攒够几天才出数，而且「比一周
    平均高」读不出「今天钱在往哪挪」。有一条日档就该出箭头，盘中也能读——分子分母
    同受时间进度影响（10:30 的 3 亿 ÷ 同时点的行业合计），比值基本抵消，所以箭头
    不必等收盘。它衡量的是「钱有多集中在这条线」，不是「放了多大成交量」。
    分母按「组」分别算：A股占比在 A股内、港股占比在港股内，不混。
    key 形如 "a/半导体"，组码就是斜杠前那段。 */
function secShareDelta(cur){
  var recs = SEC_BASE || [];
  if (!recs.length) return null;
  var nCur = 0, totCur = {};
  for (var k in cur){
    nCur++;
    var c0 = k.slice(0, k.indexOf('/'));
    if (!THEME_KEYS[k]) totCur[c0] = (totCur[c0] || 0) + cur[k];
  }
  if (nCur < 6) return null;

  // 从最近一天往前找第一条「与当前不一样」的日档。一样就说明现在看到的正是那天的
  // 收盘值（休市、或刚收完盘写进去），拿它当基准会恒等于 0，必须跳过。
  var base = null;
  for (var i=recs.length-1;i>=0;i--){
    var r = recs[i];
    if (!r || !r.s) continue;
    var keys = 0, same = 0;
    for (var k2 in cur){
      if (r.s[k2] == null) continue;
      keys++;
      if (Math.abs(cur[k2] - r.s[k2]) <= Math.max(1, r.s[k2] * 0.003)) same++;
    }
    if (keys >= 6 && same === keys) continue;
    base = r; break;
  }
  if (!base) return null;

  var totB = {};
  for (var kb in base.s){
    if (THEME_KEYS[kb]) continue;                 // 主题格不进分母
    var c1 = kb.slice(0, kb.indexOf('/'));
    totB[c1] = (totB[c1] || 0) + base.s[kb];
  }

  var out = {};
  for (var name in cur){
    var code = name.slice(0, name.indexOf('/'));
    if (!(totCur[code] > 0) || !(totB[code] > 0)) continue;
    if (base.s[name] == null) continue;
    var now = cur[name] / totCur[code];
    var was = base.s[name] / totB[code];
    out[name] = { share: now, prev: was, ds: (now - was) * 100, d: base.d };
  }
  return out;
}

/* 收盘后把当天板块成交额存一份。三个约束：
   1) 盘中不存——存进去的是半天的量，会污染基准；
   2) 同一天 30 分钟节流——收盘后成交额不再变，没必要反复写；
   3) 值几乎不变就不存——长假打开页面时行情还是节前那天的，会多出一条错位记录。

   日期取「行情对应的交易日」，不是「今天」。原先是「15:00 前直接 return、周末直接
   return」，等于基准只在「收盘后恰好有人打开页面」那天才记得下来；漏一天，箭头就
   跨两天比，漏几天就彻底没基准。现在非交易时段打开会补记最近一个工作日（行情正是
   那天的收盘值），盘中只读不写。 */
function maybeSaveSecDaily(){
  if (!SECS.length) return;
  if (SEC_SAVE_TS && Date.now() - SEC_SAVE_TS < 30 * 60000) return;

  var bj = new Date(Date.now() + 8 * 3600 * 1000);
  var hh = bj.getUTCHours(), mm = bj.getUTCMinutes(), wd = bj.getUTCDay();
  var mins = hh * 60 + mm;
  if (wd >= 1 && wd <= 5 && mins >= 9 * 60 && mins < 15 * 60) return;   // 盘中不写

  var dObj = new Date(Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), bj.getUTCDate()));
  var closed = wd >= 1 && wd <= 5 && mins >= 15 * 60;
  if (!closed){
    // 退到最近一个工作日：周末退到周五，开盘前退到昨天
    do { dObj.setUTCDate(dObj.getUTCDate() - 1); }
    while (dObj.getUTCDay() === 0 || dObj.getUTCDay() === 6);
  }
  var d = dObj.toISOString().slice(0, 10);

  var s = {};
  // 键必须和 secShareDelta 里读的一致（"a/半导体"），早先这里写的是 SECS[i].k，
  // 存进去是「半导体」、读的是「a/半导体」，永远对不上——基准攒了一年也画不出箭头。
  for (var i=0;i<SECS.length;i++) s[SECS[i].key] = Math.round(SECS[i].amt);

  var recs = SEC_BASE || [];
  var last = recs.length ? recs[recs.length-1] : null;
  // 同一天已经记过、而且带上了集中度/宽度就停。只判日期的话，早期写的那些
  // 没有 c/b 的旧记录会永远补不上，四象限的云就少一截。
  if (last && last.d === d && last.c > 0 && last.b > 0) return;
  if (last && last.s){
    var keys = 0, same = 0;
    for (var k in s){
      if (last.s[k] == null) continue;
      keys++;
      if (Math.abs(s[k] - last.s[k]) <= Math.max(1, last.s[k] * 0.003)) same++;
    }
    // 一格都没动，说明行情没换日（长假、临时休市），不能记成新的一天
    if (keys >= 6 && same === keys) return;
  }
  SEC_SAVE_TS = Date.now();
  var pad = function(v){ return (v < 10 ? '0' : '') + v; };
  // 这里只是兜底：主来源是 Actions 每天回算的 sec_daily.json（不依赖有人打开页面）。
  // 以前还顺带记集中度/宽度，现在四象限改用全 A 口径、由 gen_mkt_hist 回算，
  // 这两个字段已经没人读，再写进去只会让两套口径的数据混在同一个文件里。
  var body = { d: d, t: pad(hh) + ':' + pad(mm), s: s };
  fetch('/api/secdaily', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }).then(function(r){ return r.json(); }).then(function(j){
    if (j && j.ok) loadSecBase();
  }).catch(function(){});
}

/* 一个指数只出一票：成交额和涨跌幅都取「代表标的」（KEEP = 同指数里成交额最大那只）。
   为什么不把同指数所有 ETF 的成交额相加：一个指数发 14 只，14 只全进分子，
   等于把「发行数量」混进「资金关注度」——2026-11-07 收盘实测克隆倍数 1.1×~2.3×，
   人工智能因此被抬到 5.7%（只算代表是 2.9%），通信传媒被压到 10.8%（14.6%）。
   与涨跌幅的「一指数一票」对齐之后，占比才是「钱落在哪条线」，不是「哪条线发得多」。 */
var SEC_GROUPS_OUT = [];
function buildGroups(){
  var byIx = {};
  THEME_KEYS = {};
  for (var i=0;i<DATA.length;i++){
    var x = DATA[i];
    // 不再用「行业/宽基/跨境」那一层筛：那是按 ETF 简称判的，简称里没写「港股」的
    // 「互联网ETF」会被当成 A 股行业。板块归属一律看跟踪指数名。
    if (x.g === 'bond' || x.g === 'money') continue;   // 债/货币没有行业可言
    if (!isFinite(x.chg) || !isFinite(x.amt)) continue;
    // 新发/冷门 ETF 天天基金还没录「跟踪标的」（index_map 缺失 27 只，全是货币）
    // 或字段为空。这类不能直接丢——159516 半导体设备一天 37 亿，丢了半导体就少一块。
    // 用简称当临时指数名，自己去当一票。
    var kix = x.ix || ('~' + x.n);
    var o = byIx[kix];
    if (!o) o = byIx[kix] = { ix:x.ix || x.n, c:x.c, n:x.n, chg:x.chg, amt:0, cnt:0, rep:null, best:null };
    o.cnt++;
    if (KEEP[kix] === x.c) o.rep = x;
    if (!o.best || x.amt > o.best.amt) o.best = x;
  }
  // 代表标的今天没成交（停牌/新发）就退到组内成交额最大的那只，
  // 否则这个指数会带着 0 成交额混进板块，把涨幅加权拉向 0
  for (var k0 in byIx){
    var q0 = byIx[k0];
    var pick = (q0.rep && q0.rep.amt > 0) ? q0.rep : q0.best;
    q0.c = pick.c; q0.n = pick.n; q0.chg = pick.chg; q0.amt = pick.amt;
  }

  // 先归组、再归格。key 用「组码/板块名」——A股与港股都有「医药」「消费」「汽车」，
  // 只用板块名当日档 key 会互相覆盖。
  var gmap = {};
  for (var k in byIx){
    var cls = secClass(k);
    if (!cls) continue;
    var G = gmap[cls.code];
    if (!G) G = gmap[cls.code] = { g:cls.g, code:cls.code, amt:0, core:0, nth:0, cells:{} };
    var c = G.cells[cls.k];
    if (!c) c = G.cells[cls.k] = { k:cls.k, key:cls.code + '/' + cls.k, g:cls.g,
                                   code:cls.code, th:cls.th, ix:[], amt:0 };
    c.ix.push(byIx[k]);
    c.amt += byIx[k].amt;
    G.amt += byIx[k].amt;
    // nth 数的是「格子」，不是指数——一个主题格里可能躺着 8 个 AI 指数，
    // 累加指数个数会写成「2 个行业 · 14 个主题」。格数在下面 cells 拼好后数。
    if (cls.th) THEME_KEYS[cls.code + '/' + cls.k] = 1; else G.core += byIx[k].amt;
  }

  var out = [];
  for (var gi=0; gi<SEC_GROUPS.length; gi++){
    var def = SEC_GROUPS[gi], GG = gmap[def.code];
    if (!GG) continue;
    var cells = [];
    for (var kk in GG.cells){
      var t = GG.cells[kk], wsum = 0, vsum = 0, up = 0;
      if (!(t.amt > 0)) continue;    // 全天没成交的格子不显示
      for (var j=0;j<t.ix.length;j++){
        var q = t.ix[j];
        // 成交额为 0 的（停牌/新发）不参与加权，否则会把板块涨幅拉向 0
        if (q.amt > 0){ wsum += q.amt; vsum += q.chg * q.amt; }
        if (q.chg > 0) up++;
      }
      cells.push({ k:t.k, key:t.key, g:t.g, code:t.code, amt:t.amt, th:t.th,
                   ret: wsum > 0 ? vsum / wsum : 0, n:t.ix.length, up:up,
                   share: GG.core > 0 ? t.amt / GG.core : 0,
                   ix: t.ix.slice().sort(function(a,b){ return b.chg - a.chg; }) });
    }
    if (!cells.length) continue;
    // 行业格在前、主题格在后，各自按涨幅排。主题（AI / 新能源）是跨行业的，
    // 与上面几格的成交额重叠，混在一张榜里排「最强」会把同一笔钱数两遍。
    cells.sort(function(a,b){ return (a.th - b.th) || (b.ret - a.ret); });
    var nth = 0;
    for (var cn=0;cn<cells.length;cn++) if (cells[cn].th) nth++;
    out.push({ g:def.g, code:def.code, cells:cells, amt:GG.amt, core:GG.core,
               n:cells.length, nth:nth });
  }
  return out;
}

/* 折叠状态存本地：三个组三十多个格子同屏太挤，默认只展开 A 股。
   用户的展开/收起选择记在 localStorage，下次打开还是他上次的样子。 */
var SEC_FOLD = null;
function secFoldState(){
  if (SEC_FOLD) return SEC_FOLD;
  var s = null;
  try { s = JSON.parse(localStorage.getItem('secFold') || 'null'); } catch(e){}
  var fresh = (!s || typeof s !== 'object');
  if (fresh) s = { a:false, hk:true, x:true };
  SEC_FOLD = s;
  if (fresh) saveSecFold();   // 第一次进来就把默认值落盘，别每次重新猜
  return s;
}
function saveSecFold(){
  try { localStorage.setItem('secFold', JSON.stringify(SEC_FOLD)); } catch(e){}
}

function fmtAmt(v){
  if (!(v > 0)) return '—';
  if (v >= 1e8) return (v/1e8).toFixed(v >= 1e9 ? 1 : 2) + '亿';
  return Math.round(v/1e4) + '万';
}

/* ================= 数据体检 =================
   这一行被「229 个单只指数整组丢掉、页面毫无异样」坑出来过：数字照样显示，
   只是悄悄小了一截。既然是防复发的仪表，就必须让人一眼看出「今天出事没有」——
   纯灰小字等于没有。灯取三项里最差的：无跟踪标的暴增（映射表又丢组）、
   两份 Actions 回算的历史停更（管道挂了，页面数字停在原地不动）。 */
var SEC_COV = null;

function renderSecMeta(){
  var sm = document.getElementById('secMeta');
  if (!sm || !SEC_COV) return;
  var chk = secHealth();
  sm.innerHTML =
      '<span class="mt ' + chk.cls + '" role="button" tabindex="0"'
    + ' onclick="secMetaToggle()" title="点开看数据管道体检：两份历史停更情况"> '
    + '<i></i>数据体检' + (chk.cls !== 'ok' ? ' · 有异常' : '') + '</span>'
    + '<span class="mtdet" id="secMetaDet"></span>';
}
function secHealth(){
  var today = bjToday();
  var cls = 'ok', msgs = [];
  var worse = function (c) {
    if (c === 'bad') cls = 'bad';
    else if (c === 'warn' && cls === 'ok') cls = 'warn';
  };
  // 全 A 散点（250 天）：Actions 每天回算，停 3 个工作日以上就是挂了。
  // 上次 etf.db 停在 11-03 三天没人发现，就是这种形状——页面全正常，只是不动。
  var m = MKT_HIST && MKT_HIST.d && MKT_HIST.d.length ? MKT_HIST.d[MKT_HIST.d.length - 1] : null;
  var gM = m ? dayGap(m, today) : 99;
  if (!m || gM > 3 || MKT_HIST.d.length < 200){
    worse(gM > 6 || !m ? 'bad' : 'warn');
    msgs.push('全 A 散点历史停在 ' + (m ? m.slice(5) : '—') + (m ? '（' + gM + ' 天前）' : '')
      + '，Actions 没跑或没把快照回写进 Worker');
  }
  var sd = SEC_BASE && SEC_BASE.length ? SEC_BASE[SEC_BASE.length - 1].d : null;
  if (sd){
    var gS = dayGap(sd, today);
    if (gS > 3){
      worse(gS > 6 ? 'bad' : 'warn');
      msgs.push('板块日档停在 ' + sd.slice(5) + '（' + gS + ' 天前）');
    }
  }
  if (SEC_COV && SEC_COV.nNoIx > 20){
    worse('warn');
    msgs.push('无跟踪标的 ' + SEC_COV.nNoIx + ' 只，映射表可能又丢组了');
  }
  return { cls: cls, msgs: msgs };
}
function secMetaToggle(){
  var sm = document.getElementById('secMeta');
  if (!sm) return;
  var on = sm.classList.toggle('open');
  var det = document.getElementById('secMetaDet');
  if (!on || !det) return;
  var today = bjToday();
  var m = MKT_HIST && MKT_HIST.d && MKT_HIST.d.length ? MKT_HIST.d[MKT_HIST.d.length - 1] : null;
  var sd = SEC_BASE && SEC_BASE.length ? SEC_BASE[SEC_BASE.length - 1].d : null;
  var gM = m ? dayGap(m, today) : 99;
  var gS = sd ? dayGap(sd, today) : 99;
  var it = function (ok, label, val) {
    return '<span class="' + (ok ? 'ok' : 'warn') + '">' + (ok ? '✓' : '⚠') + ' ' + label
      + ' <b>' + val + '</b></span>';
  };
  det.innerHTML =
      it(m && gM <= 3, '全 A 散点', (MKT_HIST && MKT_HIST.d ? MKT_HIST.d.length : 0)
        + ' 天 · 最新 ' + (m ? m.slice(5) : '—'))
    + it(sd && gS <= 3, '板块日档', (SEC_BASE ? SEC_BASE.length : 0)
        + ' 天 · 最新 ' + (sd ? sd.slice(5) : '—'))
    + (secHealth().msgs.length ? '<span class="warnmsg">⚠ ' + secHealth().msgs.join('；') + '</span>' : '');
}

/* ---------- 板块格悬浮读数 ----------
   格子里只有三行：涨跌、涨跌家数、成交额。但读者最想知道的其实是「这一格占了
   多少成交额」——判断钱往哪条线走靠的是它，不是绝对金额。放不进格子：6 列网格
   里再加一行，每格都要多两行高，一屏装不下三组。所以做成悬浮，停一下就有。

   为什么不用原生 title：要悬停一秒才冒出来、样式不跟主题、窄屏和触屏干脆没有，
   而且它跟「点开看指数明细」抢同一个手势。自己画一个<div>，跟鼠标走。 */
var SMTIP = null, SEC_BY = {}, SEC_SDEL = null, SEC_GTOT = {};
function smTipEl(){
  if (SMTIP) return SMTIP;
  SMTIP = document.createElement('div');
  SMTIP.id = 'smTip';
  SMTIP.className = 'smtip';
  document.body.appendChild(SMTIP);   // 挂在 body 上：格子 overflow:hidden，放里面会被裁掉
  return SMTIP;
}
/* 主指标是「占本组 ETF 成交额」。A 股格算占 A 股，港股、跨境各算各的分母——
   跨市场加总没有交易含义（汇率、交易时段都不同），这和地图分三组是同一个理由。
   主题格（AI / 新能源）的分子不计入分母，占比会算出 135% 那种数，所以只报重叠。

   为什么写「ETF」而不只写「A股成交额」：分母是这 19 个格子的 ETF 成交额合计
   （几百亿到几千亿），而「A股成交额」在全市场口径下是万亿级——差三十倍。
   少了 ETF 两个字，14.3% 会被读成「这只 ETF 占了全 A 股一成四」，那是另一个数。
   所以主指标带 ETF，下面再跟上分子（本格成交额）和分母（同组多少格合计），
   三个数并排放着，怎么读都不会读岔。 */
function smTipHTML(s){
  var cls = s.ret > 0 ? 'up' : (s.ret < 0 ? 'down' : 'flat');
  var pct = secSharePct(s.key, s.share);
  var h = '<div class="tt"><b>' + s.k + '</b><em class="' + cls + '">' + fpc(s.ret) + '</em></div>';
  h += s.th
    ? '<div class="tm">主题格 <b>与行业格重叠</b></div>'
    : '<div class="tm">占' + s.g + 'ETF 成交额 <b>' + (s.share * 100).toFixed(1) + '%</b></div>';
  h += '<div class="tr"><span>成交额</span><b>' + fmtAmt(s.amt) + '</b></div>';
  var gt = SEC_GTOT[s.code];
  if (!s.th && gt && gt.amt > 0){
    h += '<div class="tr"><span>同组 ' + gt.n + ' 格合计</span><b>' + fmtAmt(gt.amt) + '</b></div>';
  }
  h += '<div class="tr"><span>跟踪指数</span><b>' + s.up + ' / ' + s.n + ' 涨</b></div>';
  /* 占比变化只在超过 0.5pt 时报，门槛跟格子里那个 ↑/↓ 一致——
     小到 0.05pt 的变化天天有，报出来只会把浮层变成噪声。 */
  var dl = SEC_SDEL && SEC_SDEL[s.key];
  if (dl && Math.abs(dl.ds) > 0.5){
    h += '<div class="tr"><span>占比 vs ' + (dl.d ? dl.d.slice(5) : '上一日') + '</span>'
      + '<b class="' + (dl.ds > 0 ? 'up' : 'down') + '">' + (dl.ds > 0 ? '+' : '')
      + dl.ds.toFixed(1) + 'pt</b></div>';
  }
  if (pct != null) h += '<div class="tr"><span>占比近一年分位</span><b>' + pct.toFixed(0) + '</b></div>';
  return h;
}
function smTipMove(e){
  if (!SMTIP) return;
  var w = SMTIP.offsetWidth, h = SMTIP.offsetHeight;
  var vw = window.innerWidth, vh = window.innerHeight;
  var x = e.clientX + 14, y = e.clientY + 16;
  if (x + w > vw - 8) x = e.clientX - w - 14;   // 贴右边就翻到光标左侧
  if (y + h > vh - 8) y = e.clientY - h - 12;   // 贴底就翻到光标上方
  SMTIP.style.left = (x < 8 ? 8 : x) + 'px';
  SMTIP.style.top  = (y < 8 ? 8 : y) + 'px';
}
function smTipHide(){ if (SMTIP) SMTIP.className = 'smtip'; }
function bindSMTip(){
  var box = document.getElementById('secBody');
  if (!box || box.__smtip) return;
  /* 触屏没有 hover：点一下会先补一次 mouseover，浮层闪一下再跟着点开明细，
     看起来像卡住。这类设备直接不绑——它本来就走「点开看明细」那条路。 */
  try { if (window.matchMedia && window.matchMedia('(hover:none)').matches) return; } catch(e){}
  box.__smtip = 1;
  var cellOf = function(t){
    while (t && t !== box){
      if (t.classList && t.classList.contains('scell')) return t;
      t = t.parentNode;
    }
    return null;
  };
  box.addEventListener('mouseover', function(e){
    var c = cellOf(e.target);
    if (!c) return;
    var s = SEC_BY[c.getAttribute('data-sec')];
    if (!s) return;
    var el = smTipEl();
    el.innerHTML = smTipHTML(s);
    el.className = 'smtip on';
    smTipMove(e);
  });
  box.addEventListener('mousemove', function(e){
    if (!SMTIP || !SMTIP.classList.contains('on')) return;
    if (!cellOf(e.target)){ smTipHide(); return; }
    smTipMove(e);
  });
  box.addEventListener('mouseout', function(e){
    var c = cellOf(e.target);
    if (!c) return;
    if (e.relatedTarget && c.contains(e.relatedTarget)) return;   // 移到格子内部不算离开
    smTipHide();
  });
  // 滚走了不跟着散，就会变成贴在页面上的鬼影
  window.addEventListener('scroll', smTipHide, { passive: true });
}

/* ---------- 占比走势的悬停读数 ----------
   250 个点画成一条线，横轴只标首尾两个月，中间任何一个峰谷都读不出是哪天、
   到了什么位置——「现在 3.2% 算高吗」还是只能靠旁边那个分位标签硬记。
   鼠标停上去给三个数：日期、当天占比、这一点在整年里的分位。

   分位口径跟格子上那个「近一年分位」完全一致（<= 计数 ÷ 样本数），同一根线
   在两处读出来的数不会打架。这里额外算而不是复用 secSharePct，是因为那个函数
   只接受「当前 share」、固定比到序列末尾，而这里要按光标所在的点算。

   吸附到最近的数据点而不是跟着像素走：线是 250 个离散交易日，停在第 37 天和
   第 38 天之间时给出一个中间值，会让人以为图上真有这个点。 */
/* 挂在 document 上的 mousemove 每帧能派发十几条，而处理函数里要读
   getBoundingClientRect、写几处样式、重排提示框——一条事件一次强制布局。
   合并成每帧最多算一次：画面最多晚一帧，计算量降到 1/3 以下。 */
function rafMove(fn){
  var pending = false, last = null;
  return function(e){
    last = e;
    if (pending) return;
    pending = true;
    requestAnimationFrame(function(){ pending = false; if (last) fn(last); });
  };
}
function bindTrendTip(){
  if (document.__stb) return;
  /* 触屏没有 hover，但 Chrome 的触摸会补一次 mousemove —— 浮层会闪一下然后永远
     停在那儿（没有 mouseleave 来收）。这类设备直接不绑。 */
  try { if (window.matchMedia && window.matchMedia('(hover:none)').matches) return; } catch(e){}
  document.__stb = 1;
  var hot = null;
  var off = function(){
    if (hot){ hot.classList.remove('hot'); hot = null; }
  };
  document.addEventListener('mousemove', rafMove(function(e){
    var t = e.target;
    var svg = (t && t.closest) ? t.closest('.strend svg') : null;
    if (!svg){ off(); return; }
    var box = svg.parentNode;
    var R = svg.getAttribute('data-k') && TREND_REG[svg.getAttribute('data-k')];
    if (!R || !box || !box.classList || !box.classList.contains('strend')){ off(); return; }

    var br = svg.getBoundingClientRect();
    if (br.width < 2) return;
    var n = R.a.length;
    var rx = (e.clientX - br.left) / br.width;
    if (rx < 0) rx = 0; else if (rx > 1) rx = 1;
    var idx = Math.round(rx * (n - 1));
    if (idx < 0) idx = 0; else if (idx >= n) idx = n - 1;
    var v = R.a[idx];

    if (hot !== box){ off(); box.classList.add('hot'); hot = box; }

    /* svg 是 SVGSVGElement，没有 offsetLeft/offsetTop/offsetTop 这些 HTMLElement
       属性（拿到 undefined，再点 toFixed 就整段抛错）。只能用 rect 相减，
       再减掉 .strend 自己的边框宽度——绝对定位的 left/top 是相对 padding box 的。 */
    var boxr = box.getBoundingClientRect();
    var ox = br.left - boxr.left - box.clientLeft;
    var oy = br.top - boxr.top - box.clientTop;
    var x = ox + (n > 1 ? idx / (n - 1) : 0) * br.width;
    var y = oy + R.yOf(v) / R.H0 * br.height;
    var cur = box.querySelector('.stcur');
    if (cur){
      cur.style.left = x.toFixed(1) + 'px';
      cur.style.top = oy.toFixed(1) + 'px';
      cur.style.height = br.height.toFixed(1) + 'px';
      var dot = cur.firstChild;
      if (dot) dot.style.top = (y - oy).toFixed(1) + 'px';
    }
    var tip = box.querySelector('.sttip');
    if (!tip) return;
    var c = 0, k;
    for (k=0;k<n;k++) if (R.a[k] <= v) c++;
    tip.innerHTML = '<b>' + R.d[idx] + '</b>&nbsp; ' + (v / 10).toFixed(1) + '%'
      + '<br>近一年 ' + (c / n * 100).toFixed(0) + ' 分位';
    var tw = tip.offsetWidth, th2 = tip.offsetHeight;
    // 横向贴边翻到左侧；纵向夹在曲线那一条带子里，让它跟着点上下但不盖住
    // 上面的标题（那里有当前值、区间、中位）和下面的月份轴。
    var left = x + 10;
    if (left + tw > ox + br.width) left = x - tw - 10;
    if (left < ox + 2) left = ox + 2;
    var top = y - th2 / 2;
    var tMax = oy + br.height - th2 - 1;
    if (top < oy + 1) top = oy + 1;
    if (top > tMax) top = tMax;
    tip.style.left = left.toFixed(1) + 'px';
    tip.style.top = top.toFixed(1) + 'px';
}), { passive: true });
  // 切标签页、鼠标从窗口边缘出去时不会再有 mousemove，得单独收一次
  document.addEventListener('mouseleave', off, { passive: true });
  // 滚走之后竖线会停在旧位置（scroll 不触发 mousemove），那根线就成了鬼影
  window.addEventListener('scroll', off, { passive: true });
}

/* 板块地图头部只放「全 A 成交额」（原「今日概况」区块删掉后挪来，2026-12-21）。
   renderSectors 每次重绘都会重建整个 secHead，所以这里只生成骨架，
   赋完 innerHTML 紧跟 paintAamt() 把当前值填回去（paintAamt 每次现查节点）。 */
function secHeadAmtHtml(){
  return '<span class="aamt"><span class="ak">全 A 成交额</span>'
    + '<b id="cAamt" class="av">-</b>'
    + '<span class="as" id="cAamts">沪深全 A</span>'
    + '<span class="at" id="cAamtT"></span></span>';
}

function renderSectors(){
  SEC_GROUPS_OUT = buildGroups();
  SECS = [];
  SEC_BY = {};
  for (var a=0;a<SEC_GROUPS_OUT.length;a++){
    for (var b=0;b<SEC_GROUPS_OUT[a].cells.length;b++){
      var sc0 = SEC_GROUPS_OUT[a].cells[b];
      SECS.push(sc0);
      SEC_BY[sc0.key] = sc0;      // 悬浮读数按格子的 data-sec 反查，不解析 DOM 文本
    }
  }
  var body = document.getElementById('secBody');
  var hd = document.getElementById('secHead');
  smTipHide();          // 重绘会把光标下那个格子换掉，浮层不主动散就成了孤儿
  if (!SECS.length){
    body.innerHTML = '<div class="empty">暂无行业主题数据（非交易时段或行情源未就绪）</div>';
    hd.innerHTML = secHeadAmtHtml();
    paintAamt();
    return;
  }
  var curAmt = {};
  for (var ci=0;ci<SECS.length;ci++) curAmt[SECS[ci].key] = SECS[ci].amt;
  /* 分组的占比分母，和 secShareDelta 里 totCur 同一口径：主题格的分子不进分母。
     存在这儿是为了让悬浮读数能把「58.9 / 4126.3 亿」两个数并排摆出来——
     只给一个 14.3%，分母藏在代码里，读的人没法验算，也分不清是占 ETF 还是占全 A。 */
  SEC_GTOT = {};
  for (var ci2=0;ci2<SECS.length;ci2++){
    var sz0 = SECS[ci2];
    if (sz0.th) continue;
    var gt0 = SEC_GTOT[sz0.code] || (SEC_GTOT[sz0.code] = { amt:0, n:0 });
    gt0.amt += sz0.amt; gt0.n++;
  }
  var sdel = secShareDelta(curAmt);
  SEC_SDEL = sdel;      // 悬浮读数要用（占比较上一日的变化），格子里的箭头只是摘要

  /* 原头部的三组总量（A 股/港股/跨境——地图内 ETF 成交额、板块/主题数）2026-12-21 删了：
     每个分组标题里已经写着各自的「行业·主题·成交额」，头部再列一遍只是重复，
     而全 A 成交额（个股口径、大盘量能）比它们更值得占这一行。 */
  hd.innerHTML = secHeadAmtHtml();
  paintAamt();

  // 这一行只回答「地图漏了什么」。被「229 个单只指数整组丢掉」坑过一次，
  // 覆盖率得写在明面上：多少格、多少个指数、多少只有报价、多少只进不来。
  var nQ = 0, nSt = 0, nNoIx = 0, noIxAmt = 0, nIx = 0, i0;
  for (i0=0;i0<DATA.length;i0++){
    var x0 = DATA[i0];
    if (x0.p > 0) nQ++; else nSt++;
    // 只数「本该进图却进不来」的：行业/主题、跨境。宽基、债券、货币、商品
    // 本来就不进板块地图，把它们算成「漏掉」会把 592 亿的债券货基写得像事故。
    if (!x0.ix && (x0.g === 'industry' || x0.g === 'cross')){
      nNoIx++; noIxAmt += (x0.amt || 0);
    }
  }
  for (i0=0;i0<SECS.length;i0++) nIx += SECS[i0].n;
  SEC_COV = { nIx: nIx, nQ: nQ, nSt: nSt, nNoIx: nNoIx, noIxAmt: noIxAmt };
  renderSecMeta();

  var h = '';
  var cellHtml = function(G2, cs, mxAmt, sdel){
    var o = '';
    for (var j2=0;j2<cs.length;j2++){
      var s = cs[j2];
      var cls = s.ret > 0 ? 'up' : (s.ret < 0 ? 'down' : 'flat');
      var sh = Math.min(1, Math.abs(s.ret) / 2);
      var rgb = s.ret > 0 ? '217,58,58' : '14,154,97';
      var share = s.share * 100;
      // 条长用开方：半导体 175 亿、公用环保 5.6 亿，线性比例下后者只有 3%、肉眼是空的。
      // 开方后 3% 变 18%，量级差还在，但不至于看不出有没有量。
      var barW = mxAmt > 0 ? Math.sqrt(s.amt / mxAmt) * 100 : 0;
      var dl = sdel && sdel[s.key];
      // 0.5 个百分点的门槛：再小就是噪声。三十几个格子里大半写着「0.1pt」，
      // 读数的人两天就学会无视这一列——那这个指标等于没做。
      var dsCls = !dl ? 'na' : (dl.ds > 0.5 ? 'up' : (dl.ds < -0.5 ? 'down' : 'na'));
      var dsTxt = (!dl || Math.abs(dl.ds) <= 0.5) ? ''
        : (dl.ds > 0 ? '↑' : '↓') + Math.abs(dl.ds).toFixed(1) + 'pt';
      // 主题格的分子不计入分母，占比会算出 135% 这种数——不是错，是「重叠」的定义。
      // 不报这个数，只报「与行业格重叠」，否则读者会以为分母算错了。
      var shPct = secSharePct(s.key, s.share);
      var shNote = s.th ? '（主题：与行业格重叠，不计入分母）'
        : '（占' + s.g + '板块 ' + share.toFixed(1) + '%）'
          + (shPct != null ? '，近一年 ' + shPct.toFixed(0) + ' 分位' : '');
      /* 原生 title 拿掉：悬浮读数已经覆盖同样的信息，两边都留会让浏览器在
         自制浮层下面再弹一个系统黄框。aria-label 只留一句无障碍摘要。 */
      o += '<div class="scell' + (SEC_OPEN === s.key ? ' on' : '') + (s.th ? ' th' : '') + '" data-sec="' + s.key + '"'
        + ' aria-label="' + s.k + '：' + s.n + ' 个跟踪指数，成交额 ' + fmtAmt(s.amt) + shNote + '"'
        + '>'
        + '<i class="sz" style="background:rgba(' + rgb + ',' + (0.15 + 0.85*sh).toFixed(2) + ')"></i>'
        + '<div class="sn"><span class="nm">' + s.k + '</span>'
        + '<span class="sd ' + dsCls + '">' + dsTxt + '</span></div>'
        + '<div class="sv ' + cls + '">' + fpc(s.ret) + '</div>'
        + '<div class="ss"><span class="si">' + s.up + '/' + s.n + '</span>'
        + '<span class="sa">' + fmtAmt(s.amt) + '</span></div>'
        + '<div class="sbar"><i style="width:'
        + barW.toFixed(1) + '%;background:rgba(' + rgb + ',.55)"></i></div>'
        + '</div>';
    }
    return o;
  };
  for (var g2=0;g2<SEC_GROUPS_OUT.length;g2++){
    var G2 = SEC_GROUPS_OUT[g2], cs = G2.cells;
    var core = [], ths = [];
    for (var c9=0;c9<cs.length;c9++) (cs[c9].th ? ths : core).push(cs[c9]);
    if (!core.length) continue;
    // 「最强/最弱/分化」只在行业格里选。主题格与行业格是同一批股票，
    // 让 AI 参与排名会出现「AI 最强、半导体也最强」的同义反复。
    var mxAmt = 0, nUp = 0;
    for (var m2=0;m2<core.length;m2++){ mxAmt = Math.max(mxAmt, core[m2].amt); if (core[m2].ret > 0) nUp++; }
    var top = core[0], bot = core[core.length-1];
    var spread = top.ret - bot.ret;
    // 组内资金占比上升最多的那一格（不到 0.5pt 不报，噪声）
    var bk = null, bv = 0;
    if (sdel){
      for (var m3=0;m3<core.length;m3++){
        var dl0 = sdel[core[m3].key];
        if (dl0 && dl0.ds > bv){ bv = dl0.ds; bk = core[m3].k; }
      }
    }
    h += '<div class="sgrp' + (secFoldState()[G2.code] ? ' fold' : '') + '" data-g="' + G2.code + '">'
      + '<div class="sghd" data-fold="' + G2.code + '">'
      + '<i class="sgc"></i><span class="sgk">' + G2.g + '</span>'
      + '<span class="sgt">' + core.length + (G2.code === 'x' ? ' 个地区' : ' 个行业')
      + (ths.length ? ' · ' + ths.length + ' 个主题' : '')
      + ' · ' + fmtAmt(G2.amt) + '</span>'
      + '<span class="sgm">强 <b class="' + (top.ret >= 0 ? 'up' : 'down') + '">'
      + top.k + ' ' + fpc(top.ret) + '</b></span>'
      + '<span class="sgm">弱 <b class="down">' + bot.k + ' ' + fpc(bot.ret) + '</b></span>'
      + '<span class="sgm">分化 <b>' + spread.toFixed(2) + '</b></span>'
      + (bk ? '<span class="sgm">资金 <b class="up">' + bk + ' +' + bv.toFixed(1) + 'pt</b></span>' : '')
      + '<span class="sgm t3">' + nUp + ' 涨 ' + (core.length - nUp) + ' 跌</span>'
      + '</div>'
      + (G2.code === 'a' ? secQuadCard() : '')
      + '<div class="smgrid">'
      + cellHtml(G2, core, mxAmt, sdel)
      + (ths.length
        ? '<div class="sth">主题 · 跨行业需求，成分落在上面几格里，<b>不计入占比分母</b></div>'
          + cellHtml(G2, ths, mxAmt, sdel)
        : '')
      + '</div><div class="sdet" id="secDet_' + G2.code + '"></div></div>';
  }
  body.innerHTML = h;
  bindSMTip();
  bindTrendTip();
  maybeSaveSecDaily();
  stampN('secN', DATA_TS);

  // 明细：只显示当前点开的那一格，放在它所属组的格子里。
  // 全部指数都列出来（原先截前 8 个，新能源这种十几条线的板块，
  // 光伏就被挤出列表了——看不看得见取决于它今天涨没涨，那是错的）。
  var cur = null;
  for (var q=0;q<SECS.length;q++) if (SECS[q].key === SEC_OPEN) cur = SECS[q];
  if (!cur){ SEC_OPEN = null; return; }
  if (secFoldState()[cur.code]){ secFoldState()[cur.code] = false; saveSecFold(); }
  var det = document.getElementById('secDet_' + cur.code);
  if (!det) return;
  var grp = document.querySelector('.sgrp[data-g="' + cur.code + '"]');
  if (grp) grp.className = 'sgrp';
  var rows = cur.ix, dh = secTrend(cur) + '<div class="sdhd">' + cur.k + ' · 按涨幅排序 · '
    + cur.n + ' 个跟踪指数（每个指数只算成交额最大那只，点一行看 K 线）</div>'
    + '<div class="sdrwrap">';
  for (var r=0;r<rows.length;r++){
    var o = rows[r];
    var c2 = o.chg > 0 ? 'up' : (o.chg < 0 ? 'down' : 'flat');
    dh += '<div class="sr" data-code="' + esc(o.c) + '">'
      + '<span class="nm2">' + esc(o.ix) + '</span>'
      + '<span class="cd2">' + esc(o.c) + '</span>'
      + '<span class="v2 ' + c2 + '">' + fpc(o.chg) + '</span>'
      + '<span class="a2">' + fmtAmt(o.amt) + '</span></div>';
  }
  dh += '</div>';
  det.innerHTML = dh;
  det.className = 'sdet show';
}


/* ================= 份额变化（净申赎） =================
   列里显示的是**金额**而不是份额，两条理由都不是审美问题：
   1) 份额跨基金不能相加。去重后一行代表同指数 N 只，把 588000 的「亿份」和
      159915 的「亿份」加起来是个没有意义的数；折成金额才有可加性。
   2) 折算日份额会跳变（1 份拆 2 份、净值从 2 元砍到 1 元），只按 ΔS 看是
      几百亿的假申购。派生层已经用 (S_t − S_{t−1}×k)×close_t 把 k 除掉，
      前端拿到的就是真实净申购，折算那天只会剩一个小柱子。

   数据分两个请求：last.json（当日值，约 130KB）先到先画；ix.json（249 组
   2015 年以来序列，约 3.5MB）跟上，去重行才有合计值。份额是 T 日盘后披露的，
   日期通常比行情晚一天，所以标题里必须写清楚是哪天，别让人以为是当天。
*/
var SH_D = '';                  // 份额数据截至日
var SH_F = {};                  // code -> 当日净申购（亿元）
var SH_S = {};                  // code -> 最新份额（亿份）
var SH_IXOF = {};               // code -> 跟踪指数名
var SH_IX = null;               // 指数名 -> {v:[全量交易日], n:成员数}
var SH_AX = [];                 // 全量日期轴（沪市 2015-01-05 起）
var SH_IXD = '';                // 指数汇总那份 ix.json 的末日（可能比 last.json 早一天）
var SH_ST = 0;                  // 0 未请求 / 1 请求中 / 2 就绪 / -1 失败
var SH_VIEW = null;             // 弹窗当前在看的序列
var SH_WIN = 0;                 // 弹窗时间窗：0=全部（2015 年起），否则最近 N 个交易日
var SH_CUS = false;             // 自选起止日期（优先于 SH_WIN）
var SH_FROM = '', SH_TO = '';   // 自选区间（YYYY-MM-DD，含端点；非交易日由比较就近取）
var SH_GEO = null;              // 柱状图的几何，hover 时按它反查下标

function loadShares(){
  if (SH_ST === 1 || SH_ST === 2) return;
  SH_ST = 1;
  fetch('/api/shares').then(function(r){ return r.json(); }).then(function(j){
    if (!j || !j.ok) throw new Error((j && j.error) || '没有份额数据');
    SH_D = j.d || '';
    SH_AX = j.ax || [];
    SH_F = j.f || {};
    SH_S = j.c || {};
    SH_IXOF = j.ix || {};
    return fetch('/api/shares?ix=1').then(function(r){ return r.json(); });
  }).then(function(k){
    if (k && k.ok){ SH_IX = k.ix || {}; SH_IXD = k.d || ''; }
    SH_ST = 2;
    shStampHead();
    shRepaint();
  }).catch(function(){
    SH_ST = -1;
    shRepaint();
  });
}

/* 这一行代表的是「同指数合计」还是「本只」：
   去重开着、没展开某个指数、该指数下不止一只、而且这行就是本组代表——
   四个条件同时成立才算合计。展开（IXF 非空）后每一行都是具体一只，必须回到单只口径；
   搜 6 位代码时也会出现非代表行（如 588000），它占着 ×20 徽章但展示的是自己这一只，
   套用合计就会把「科创50 全体」的数字记到 588000 名下。
   国家队视图的合计是「名单内成员合计」，键带 ST: 前缀，口径与全市场分开。 */
function shIsAgg(x){
  if (!DEDUP || IXF) return null;
  /* 国家队：合计只算名单内同指数成员，返回 'ST:' 前缀的键——shIxLast / 弹窗
     看到前缀走名单内口径，不会混进全市场 ix.json 里的同指数合计。 */
  if (g === 'state'){
    if (!ST_IXOF[x.c] || !x.ix) return null;
    var gm = ST_GRP[x.ix] || [];
    return (gm.length > 1 && ST_KEEP[x.ix] === x.c) ? ('ST:' + x.ix) : null;
  }
  return (x.ix && ixCount(x.ix) > 1 && KEEP[x.ix] === x.c) ? x.ix : null;
}

function shIxLast(ix){
  /* 国家队名单内的合计：成员逐只取最新一期净申赎再相加（亿元）。
     和弹窗口径一致——弹窗那边也是把这几只的日序列逐日加起来。 */
  if (ix && ix.indexOf('ST:') === 0){
    var codes = ST_GRP[ix.slice(3)] || [], s = 0, got = false;
    for (var j = 0; j < codes.length; j++){
      var f = SH_F[codes[j]];
      if (f == null || !isFinite(f)) continue;
      s += f; got = true;
    }
    return got ? Math.round(s * 100) / 100 : null;
  }
  var g = SH_IX && SH_IX[ix];
  if (!g || !g.v || !g.v.length) return null;
  var v = g.v[g.v.length - 1];
  return (v == null || !isFinite(v)) ? null : v;
}

/* 亿元这个量级跨度太大：宽基一天几十亿、小票一天零点零几亿。
   三位小数挤成一片，所以按量级收：>=100 取整，>=10 一位，其余两位。 */
function shNum(v){
  if (v == null || !isFinite(v)) return '-';
  var a = Math.abs(v), t;
  if (a >= 100) t = v.toFixed(0);
  else if (a >= 10) t = v.toFixed(1);
  else t = v.toFixed(2);
  return (v > 0 ? '+' : '') + t;
}

function shCell(x){
  var ix = shIsAgg(x);
  var v = ix ? shIxLast(ix) : (SH_F[x.c] == null ? null : SH_F[x.c]);
  var cls = (v == null || v === 0) ? '' : (v > 0 ? 'up' : 'down');
  var tip;
  if (ix && ix.indexOf('ST:') === 0){
    var stIx = ix.slice(3);
    tip = '「' + stIx + '」国家队名单内 ' + (ST_GRP[stIx] || []).length + ' 只合计 · '
      + (SH_D || '-') + ' · 点开看柱状图';
  } else if (ix){
    tip = '「' + ix + '」' + ixCount(ix) + ' 只合计 · ' + (SH_D || '-') + ' · 点开看柱状图';
  } else {
    tip = '本只净申赎（亿元）· ' + (SH_D || '-') + ' · 点开看柱状图';
  }
  return '<td class="ctr shcell ' + cls + '" data-sh="' + (ix || x.c) + '"'
    + (ix ? ' data-agg="1"' : '') + ' title="' + tip + '">'
    + shNum(v) + (ix ? '<i class="shagg">合</i>' : '') + '</td>';
}

/* 表头标一次「截至 MM-DD」：份额是 T 日盘后披露的，盘中看到的是前一日。
   不标出来，这一列会被当成「今天的申赎」，而它其实是昨天的。 */
function shStampHead(){
  var th = document.querySelector('#rankSec th[data-shd]');
  if (!th || !SH_D) return;
  th.innerHTML = '申赎<i class="shd">' + esc(SH_D.slice(5)) + '</i>';
}

/* 数据到了只改单元格，不重绘整张表：清单 60 秒自己会刷一次，这里再来一次
   重建 tbody 的话，用户正在看的那一屏会跳回顶部。 */
function shRepaint(){
  var cells = document.querySelectorAll('#listBody td[data-sh]');
  for (var i = 0; i < cells.length; i++){
    var td = cells[i];
    var key = td.getAttribute('data-sh');
    var agg = td.getAttribute('data-agg') === '1';
    var v = agg ? shIxLast(key) : (SH_F[key] == null ? null : SH_F[key]);
    td.className = 'ctr shcell ' + ((v == null || v === 0) ? '' : (v > 0 ? 'up' : 'down'));
    td.innerHTML = shNum(v) + (agg ? '<i class="shagg">合</i>' : '');
  }
  stSumPaint();
}

/* ---------------- 弹窗：每日增减柱状图 ---------------- */
function shOpen(key, agg, nm, retry){
  var name = nm || key;
  var stAgg = !!agg && key.indexOf('ST:') === 0;
  /* ST:* = 国家队名单「全部成员」的合计（说明条上的合计申赎），
     不是某个指数的合计：成员是所有名单，标题/副标题口径也不同。 */
  var stAll = key === 'ST:*';
  SH_VIEW = { key: key, agg: !!agg, stAgg: stAgg, stAll: stAll, name: name, v: null, cv: null, s: null,
    n: agg ? (stAll ? STATE_HOLD.list.length
      : (stAgg ? ((ST_GRP[key.slice(3)] || []).length || 1) : (ixCount(key) || 1))) : 1 };
  // 窄屏标题栏只有 200 多像素，把「同指数合计」钉在标题上会折成两行，
  // 位置让给名字，口径交给副标题
  document.getElementById('shTitle').textContent = name;
  document.getElementById('shSub').textContent = '';
  document.getElementById('shBody').innerHTML = '<div class="iotip">读取中…</div>';
  document.getElementById('shMask').classList.add('on');

  if (stAll){ shOpenStSum(0); return; }
  if (stAgg){ shOpenStAgg(key); return; }
  if (agg){
    var g = SH_IX && SH_IX[key];
    if (g && g.v){ SH_VIEW.v = g.v; SH_VIEW.n = g.n || SH_VIEW.n; SH_VIEW.dt = SH_IXD || SH_D; shRender(); return; }
    // ix.json 还没回来（首屏刚打开就点）：单独再拉一次，别让用户盯着「读取中」
    if (SH_ST === 2){ shFail('这组指数没有份额数据'); return; }
    var tries = retry || 0;
    if (tries > 8){ shFail('指数汇总还在路上，稍后再点一次'); return; }
    setTimeout(function(){
      if (SH_VIEW && SH_VIEW.key === key) shOpen(key, agg, name, tries + 1);
    }, 500);
    return;
  }

  if (SH_F[key] == null && SH_ST === 2){ shFail('这只没有份额披露（货币 ETF 不走该口径）'); return; }
  fetch('/api/shares?code=' + encodeURIComponent(key)).then(function(r){ return r.json(); }).then(function(j){
    if (!SH_VIEW || SH_VIEW.key !== key) return;
    if (!j || !j.ok) throw new Error((j && j.error) || '没有数据');
    SH_VIEW.v = j.v || [];
    SH_VIEW.cv = j.cv || null;
    SH_VIEW.s = j.s;
    SH_VIEW.dt = j.dt || '';
    shRender();
  }).catch(function(e){
    if (!SH_VIEW || SH_VIEW.key !== key) return;
    shFail(e.message || String(e));
  });
}

/* 现场把若干只的份额序列拉下来、按日期轴对齐后逐日相加，写进弹窗。
   国家队两种合计共用：某个指数在名单内的成员（最多 4 只）和全名单（24 只）。
   共同口径：只把有值的那天加进去（某只缺某天不拖累其他只），末日取最晚的
   那份；份额 s 直接相加（亿份）。total 是「应该有」的只数，用来说明缺了几只。 */
function shStSumList(okList, total){
  var ax = (SH_AX && SH_AX.length) ? SH_AX : null;
  var n = ax ? ax.length : okList[0].v.length;
  var sum = new Array(n), has = new Array(n), dt = '', i, j;
  for (i = 0; i < n; i++){ sum[i] = 0; has[i] = false; }
  var sSum = 0, sGot = false;
  for (j = 0; j < okList.length; j++){
    var o = okList[j], raw = o.v, off = 0;
    if (ax){
      var at = o.dt ? ax.indexOf(o.dt) : -1;
      if (at >= 0) off = at - raw.length + 1;
      else if (ax.length !== raw.length) off = ax.length - raw.length;
    }
    for (i = 0; i < raw.length; i++){
      var t = off + i, v = raw[i];
      if (t < 0 || t >= n || v == null || !isFinite(v)) continue;
      sum[t] += v; has[t] = true;
    }
    if (o.dt && o.dt > dt) dt = o.dt;
    if (o.s != null && isFinite(o.s)){ sSum += o.s; sGot = true; }
  }
  var v2 = new Array(n);
  for (i = 0; i < n; i++) v2[i] = has[i] ? Math.round(sum[i] * 100) / 100 : null;
  return { v: v2, s: sGot ? sSum : null, dt: dt || SH_D || '', n: okList.length,
    miss: total == null ? 0 : Math.max(0, total - okList.length) };
}

/* 国家队名单内的「同指数合计」：没有预生成的 ix.json（那是全市场口径），
   现场把名单内这几只的份额序列逐只拉下来后相加。
   最多 4 只（沪深300/中证1000 各 4 只），一次并发 4 个请求，量级和单只弹窗相当。 */
function shOpenStAgg(key){
  var codes = (ST_GRP[key.slice(3)] || []).slice();
  if (!codes.length){ shFail('这组没有成员'); return; }
  Promise.all(codes.map(function(c){
    return fetch('/api/shares?code=' + encodeURIComponent(c))
      .then(function(r){ return r.json(); })
      .catch(function(){ return null; });
  })).then(function(list){
    if (!SH_VIEW || SH_VIEW.key !== key) return;
    var okList = [], i;
    for (i = 0; i < list.length; i++){
      if (list[i] && list[i].ok && list[i].v && list[i].v.length) okList.push(list[i]);
    }
    if (!okList.length) throw new Error('这组没有份额数据');
    var o = shStSumList(okList, codes.length);
    SH_VIEW.v = o.v;
    SH_VIEW.cv = null;
    SH_VIEW.s = o.s;
    SH_VIEW.dt = o.dt;
    SH_VIEW.n = o.n;
    shRender();
  }).catch(function(e){
    if (!SH_VIEW || SH_VIEW.key !== key) return;
    shFail(e.message || String(e));
  });
}

/* 国家队名单全部成员的「合计申赎」：名单不属于某个指数，也没有预生成的汇总文件，
   点击时现场并发拉每只的份额序列，按日期轴对齐后逐日相加——口径与单只、
   名单内同指数合计完全一致。24 只一次点开会发 24 个请求（浏览器同域并发 6 个，
   每个文件 16~20KB），算出来在本次会话缓存一份，反复开关不再拉；
   失败的补拉一次，仍缺的记在 miss 里，副标题如实写「缺 k 只」，不把少一只的
   合计当成全量。 */
var ST_SUM = null;               // {d, v, s, dt, n, miss}，份额末日 d 一变就失效
function shOpenStSum(retry){
  /* 轴还没到就先等它：没轴时逐日对齐、横轴刻度、自选日期全都做不了 */
  if (!SH_AX || !SH_AX.length){
    if (SH_ST === -1){ shFail('份额数据加载失败，稍后再点一次'); return; }
    var tr = retry || 0;
    if (tr > 15){ shFail('份额数据还在路上，稍后再点一次'); return; }
    setTimeout(function(){
      if (SH_VIEW && SH_VIEW.key === 'ST:*') shOpenStSum(tr + 1);
    }, 300);
    return;
  }
  if (ST_SUM && ST_SUM.v && ST_SUM.d === SH_D){ shStSumShow(ST_SUM); return; }
  var codes = STATE_HOLD.list.map(function(x){ return x[0]; });
  function one(c){
    return fetch('/api/shares?code=' + encodeURIComponent(c))
      .then(function(r){ return r.json(); })
      .catch(function(){ return null; });
  }
  function okOf(o){ return !!(o && o.ok && o.v && o.v.length); }
  Promise.all(codes.map(one)).then(function(list){
    if (!SH_VIEW || SH_VIEW.key !== 'ST:*') return null;
    var bad = [], i;
    for (i = 0; i < list.length; i++) if (!okOf(list[i])) bad.push(i);
    if (!bad.length) return list;
    /* 少一只合计就少一块，不能当成功：失败的那几只再拉一次 */
    return Promise.all(bad.map(function(i){ return one(codes[i]); })).then(function(re){
      for (var j = 0; j < bad.length; j++) if (okOf(re[j])) list[bad[j]] = re[j];
      return list;
    });
  }).then(function(list){
    if (!list || !SH_VIEW || SH_VIEW.key !== 'ST:*') return;
    var okList = [], i;
    for (i = 0; i < list.length; i++) if (okOf(list[i])) okList.push(list[i]);
    if (!okList.length) throw new Error('名单没有份额数据');
    var o = shStSumList(okList, codes.length);
    o.d = SH_D;
    ST_SUM = o;
    shStSumShow(o);
  }).catch(function(e){
    if (!SH_VIEW || SH_VIEW.key !== 'ST:*') return;
    shFail(e.message || String(e));
  });
}
function shStSumShow(o){
  SH_VIEW.v = o.v;
  SH_VIEW.cv = null;
  SH_VIEW.s = o.s;
  SH_VIEW.dt = o.dt || SH_D || '';
  SH_VIEW.n = o.n;
  SH_VIEW.miss = o.miss || 0;
  shRender();
}

function shFail(msg){
  document.getElementById('shBody').innerHTML = '<div class="iotip">' + esc(msg) + '</div>';
}

function shRender(){
  var d = SH_VIEW;
  if (!d) return;
  var raw = d.v || [];
  var ax = SH_AX || [];
  /* 份额文件是逐只写的，某一只写晚了就停在旧日期。这里不能拿「长度和轴一样长」
     当同一天的证据：旧文件的长度也是 250（轴长固定），这条判据一个都发现不了，
     最后就是日期标 11-19、柱高是 11-12 的，还和左边那一列对不上。
     文件自带 dt（末日）就按它定位，对不上的日子在右侧留空——空着比错着强。 */
  var vals = raw, dates = ax, off = 0;
  if (ax.length){
    var at = d.dt ? ax.indexOf(d.dt) : -1;
    if (at >= 0) off = at - raw.length + 1;
    else if (ax.length !== raw.length) off = ax.length - raw.length;
    if (off !== 0 || raw.length !== ax.length){
      var arr = new Array(ax.length), i, t;
      for (i = 0; i < ax.length; i++) arr[i] = null;
      for (i = 0; i < raw.length; i++){
        t = off + i;
        if (t >= 0 && t < ax.length) arr[t] = raw[i];
      }
      vals = arr;
    }
    dates = ax;
  }
  var cv = d.cv || null;
  if (cv && off){
    var cv2 = {};
    for (var k in cv) cv2[String(parseInt(k, 10) + off)] = cv[k];
    cv = cv2;
  }
  /* 时间窗。全轴 2910 天（沪市 2015 起、深市 2016-12 起），2910 根柱挤在 700px
     的图里只剩轮廓，所以给「近 1 年 / 全部」两档，默认全部；另外可以
     自选起止日期（含端点，落在周末/节假日就取区间内最近的交易日）。深市
     2016-12 前是一长段 null——不管哪一档都把前导空段跳过，否则左端全空。 */
  var allN = vals.length;
  var w0 = 0, w1 = allN;
  if (SH_CUS && SH_FROM && SH_TO && dates && dates.length === allN){
    /* 日期是 YYYY-MM-DD，按字符串比较即可：lower_bound 找第一个 ≥ from，
       upper_bound-1 找最后一个 ≤ to（跨周末自动落到区间内的交易日）。 */
    var lo = 0, hi = allN;
    while (lo < hi){ var md = (lo + hi) >> 1; if (dates[md] < SH_FROM) lo = md + 1; else hi = md; }
    var a = lo;
    lo = 0; hi = allN;
    while (lo < hi){ var md2 = (lo + hi) >> 1; if (dates[md2] <= SH_TO) lo = md2 + 1; else hi = md2; }
    var b = lo - 1;
    /* 区间里一个交易日都没有（跨长假、或整个区间在该 ETF 上市之前）：画空图，
       不要静默退回全历史——那会让人以为自选日期没生效。 */
    if (a <= b && a < allN){ w0 = a; w1 = b + 1; }
    else { w0 = 0; w1 = 0; }
  } else if (SH_WIN > 0 && allN > SH_WIN){
    w0 = allN - SH_WIN;
  }
  while (w0 < w1 - 1 && vals[w0] == null) w0++;
  if (w0 > 0 || w1 < allN){
    vals = vals.slice(w0, w1);
    dates = dates.slice(w0, w1);
    if (cv){
      var cv3 = {};
      for (var kk3 in cv){
        var jj3 = parseInt(kk3, 10);
        if (jj3 >= w0 && jj3 < w1) cv3[String(jj3 - w0)] = cv[kk3];
      }
      cv = cv3;
    }
  }
  var lag = 0;
  if (d.dt && SH_D && ax.length){
    var i1 = ax.indexOf(d.dt), i2 = ax.indexOf(SH_D);
    if (i1 >= 0 && i2 > i1) lag = i2 - i1;
  }
  /* 区间里没有任何有效值（跨长假、或落在上市前/未披露段）：只说清楚，不画空轴、
     也不显示 "- 亿" 的页脚。自选日期框还留着原样，好让用户直接改。 */
  var anyv = false;
  for (var iv = 0; iv < vals.length; iv++){
    if (vals[iv] != null && isFinite(vals[iv])){ anyv = true; break; }
  }
  if (!anyv){
    SH_GEO = null;
    document.getElementById('shSub').textContent = '截至 ' + (d.dt || SH_D || '-') + ' · 0 个交易日';
    document.getElementById('shBody').innerHTML = shWinBar(dates)
      + '<div class="iotip">所选区间内没有交易日或没有份额数据，换个日期试试</div>';
    return;
  }
  document.getElementById('shSub').textContent =
    (d.agg ? (d.stAll ? '国家队名单合计 · '
      : (d.stAgg ? '国家队同指数合计 · ' : '同指数合计 · ')) : '')
    + '截至 ' + (d.dt || SH_D || '-') + ' · ' + vals.length + ' 个交易日'
    + (lag ? ' · 落后 ' + lag + ' 天' : '')
    + (d.agg && d.n ? ' · ' + d.n + ' 只合计' : '')
    + (d.miss ? ' · 缺 ' + d.miss + ' 只未取到' : '')
    + (d.s ? ' · 最新份额 ' + d.s.toFixed(2) + ' 亿份' : '');
  document.getElementById('shBody').innerHTML = shWinBar(dates) + shSvg(vals, dates, cv) + shFoot(vals, d, lag, dates);
  shBindHover();
}

/* 弹窗里的时间窗切换（近 1 年 / 全部）+ 自选起止日期。和上面的走势图
   同一套数据，只是截取区间，不额外发请求。日期框里显示的是当前窗口真正画出来
   的首尾交易日（不是用户输入的原值），所以选了周末也会看到被就近到哪天。 */
function shWinBar(dates){
  var opts = [['近 1 年', 250], ['全部', 0]];
  var s = '<div class="shwin' + (SH_CUS ? ' cus' : '') + '">';
  for (var i = 0; i < opts.length; i++){
    var w = opts[i][1];
    s += '<button data-shw="' + w + '"' + (!SH_CUS && SH_WIN === w ? ' class="on"' : '') + '>' + opts[i][0] + '</button>';
  }
  var f = (dates && dates.length) ? dates[0] : (SH_CUS ? SH_FROM : '');
  var t = (dates && dates.length) ? dates[dates.length - 1] : (SH_CUS ? SH_TO : '');
  var mn = (SH_AX && SH_AX.length) ? SH_AX[0] : f;
  var mx = (SH_AX && SH_AX.length) ? SH_AX[SH_AX.length - 1] : t;
  s += '<span class="shcus"><i>自选</i>'
    + '<input type="date" id="shFrom" value="' + esc(f) + '" min="' + esc(mn) + '" max="' + esc(mx) + '"'
    + ' title="自选起始日（含当天）">'
    + '<span>–</span>'
    + '<input type="date" id="shTo" value="' + esc(t) + '" min="' + esc(mn) + '" max="' + esc(mx) + '"'
    + ' title="自选结束日（含当天）">'
    + '</span>';
  return s + '</div>';
}

function shFoot(v, d, lag, dates){
  var last = null, s20 = 0, sAll = 0, pos = 0, neg = 0, nn = 0;
  for (var i = 0; i < v.length; i++){
    var x = v[i];
    if (x == null || !isFinite(x)) continue;
    nn++;
    sAll += x;
    if (i >= v.length - 20) s20 += x;
    if (x > 0) pos++; else if (x < 0) neg++;
    last = x;
  }
  var col = function(z){ return z > 0 ? 'var(--up)' : (z < 0 ? 'var(--down)' : 'var(--txt2)'); };
  var nCv = 0;
  if (d.cv) for (var k in d.cv) nCv++;
  var lastD = (dates && dates.length) ? String(dates[dates.length - 1]).slice(5) : '';
  var firstLbl = SH_CUS
    ? ('区间末日（' + lastD + '）')
    : ('最新一日' + (lag ? '（' + esc(String(d.dt || '').slice(5)) + '）' : ''));
  return '<div class="shfoot">'
    + '<span>' + firstLbl
    + ' <b style="color:' + col(last) + '">' + shNum(last) + '</b> 亿</span>'
    + '<span>' + (SH_CUS ? '末 20 日' : '近 20 日') + ' <b style="color:' + col(s20) + '">' + shNum(s20) + '</b> 亿</span>'
    + '<span>区间累计（' + nn + ' 日） <b style="color:' + col(sAll) + '">' + shNum(sAll) + '</b> 亿</span>'
    + '<span>申购 <b style="color:var(--up)">' + pos + '</b> 天 / 赎回 <b style="color:var(--down)">' + neg + '</b> 天</span>'
    + (nCv ? '<span>含 ' + nCv + ' 次份额折算（已换算，柱子上方有小圆点）</span>' : '')
    + '</div>'
    + '<div class="shnote">柱子 = 当日净申购金额（份额变化 × 收盘价），红申购绿赎回；蓝色折线 = 自窗口首日起把柱子逐日累加（右轴，零线与左轴同高，起点就是 0），切换时间窗或改自选日期时从头累起；折算日已按份额乘子对齐。'
    + (d.agg ? (d.stAll
        ? '合计 = 国家队名单全部 ' + STATE_HOLD.list.length + ' 只逐只取当日净申赎再相加（与单只同口径），不随同指数去重、筛选或搜索变化；历史按当前名单回溯，名单调整后不重算。'
        : (d.stAgg ? '合计按国家队名单内当前成员回溯，历史不重算。' : '合计按当前成员回溯，历史不重算。')) : '')
    + (d.miss ? '有 ' + d.miss + ' 只的份额没取到，合计里不含它们。' : '')
    + (lag ? (d.agg ? '这份' : '这只') + '的份额只到 ' + esc(String(d.dt || '')) + '，右边的空白是还没披露，不是零申赎。' : '')
    + '</div>';
}

function shSvg(vals, dates, cv){
  /* 宽度跟窗口走：svg 是 width:100% 缩放的，写死 880 在
     手机上 250 根柱子会糊成一片色块，写 1:1 出图反而能一根根数出来。
     右边距给累计折线的右轴留 44px（数字最多四个字符 + 一点空隙）。 */
  var W = Math.max(320, Math.min(720, (window.innerWidth || 900) - 76));
  var H = 200, ml = 52, mr = 44, mt = 16, mb = 22;
  var n = vals.length;
  if (!n) return '<div class="iotip">没有数据</div>';

  var mn = 0, mx = 0, i;
  for (i = 0; i < n; i++){
    var t = vals[i];
    if (t == null || !isFinite(t)) continue;
    if (t < mn) mn = t;
    if (t > mx) mx = t;
  }
  if (mn === 0 && mx === 0) mx = 1;
  var span = mx - mn || 1;
  // 上边多留一点：柱顶要放折算标记，贴边会被裁
  var lo = mn - span * 0.08, hi = mx + span * 0.14;
  var bw0 = (W - ml - mr) / n;
  var bw = Math.max(1, Math.min(9, bw0 * 0.74));
  var yOf = function(v){ return mt + (1 - (v - lo) / (hi - lo)) * (H - mt - mb); };
  var xOf = function(idx){ return ml + bw0 * (idx + 0.5); };
  var y0 = yOf(0);

  /* 累计净申购：窗口内从第一根起逐日累加（跟页脚「累计」是同一个口径，
     切时间窗就从头累起）。份额变化本身有符号——申购正、赎回负——累加出来
     就是这段时间的净申购总额，所以量级往往比单日柱子大一两个数量级，
     必须走独立的右轴，不能和柱子共用一套刻度（否则柱子会被压成一条线）。 */
  var cum = new Array(n), run = 0, started = false;
  for (i = 0; i < n; i++){
    var q = vals[i];
    if (q != null && isFinite(q)){ run += q; started = true; }
    cum[i] = started ? run : null;
  }
  var cmn = 0, cmx = 0;
  for (i = 0; i < n; i++){
    if (cum[i] == null) continue;
    if (cum[i] < cmn) cmn = cum[i];
    if (cum[i] > cmx) cmx = cum[i];
  }
  if (cmn === 0 && cmx === 0) cmx = 1;
  /* 累计轴必须和左轴共用一条零线：各用各的 [min,max] 独立缩放时，柱子的 0
     在 y0、折线的 0 在另一个高度，于是「累计 -415」的谷底与「累计 0」的
     起点在图上看着几乎一样高——数值明明是负的，画出来却像平的。
     这里以 y0 为零点，而且正负两侧必须用同一个「每亿元多少像素」：
     之前两侧各自铺满半格，正侧只有 +5.5 亿也会被拉到满格——沪深300 累计
     最大 +5.5、最小 -10080，那 +5.5 在图上顶出一根看着像 +600 亿的尖刺。
     取两侧里更紧的那个比例，小的一侧如实显小；两端各留 12% / 8% 余量。 */
  var cup = cmx > 0 ? cmx * 1.12 : 1;
  var cdn = cmn < 0 ? (-cmn) * 1.08 : 1;
  var csc = Math.min((y0 - mt) / cup, ((H - mb) - y0) / cdn);
  var cyOf = function(v){ return y0 - v * csc; };

  var g = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" height="' + H + '" xmlns="http://www.w3.org/2000/svg">';
  g += '<line x1="' + ml + '" y1="' + y0.toFixed(1) + '" x2="' + (W - mr) + '" y2="' + y0.toFixed(1)
    + '" stroke="var(--line)" stroke-width="1"/>';
  // 纵轴只标上下两端（中间那几档在 250 根柱子里没人读，反而把柱子压得看不见）
  var ax1 = Math.abs(hi) >= 100 ? String(Math.round(hi)) : hi.toFixed(1);
  var ax2 = Math.abs(lo) >= 100 ? String(Math.round(lo)) : lo.toFixed(1);
  g += '<text x="' + (ml - 6) + '" y="' + (yOf(hi) + 8).toFixed(1) + '" font-size="10" fill="var(--txt3)" text-anchor="end">' + ax1 + '</text>';
  g += '<text x="' + (ml - 6) + '" y="' + (yOf(lo) - 2).toFixed(1) + '" font-size="10" fill="var(--txt3)" text-anchor="end">' + ax2 + '</text>';
  g += '<text x="' + (ml - 6) + '" y="' + (y0 + 4).toFixed(1) + '" font-size="10" fill="var(--txt3)" text-anchor="end">0</text>';
  // 累计折线的右轴：颜色跟折线一致。零点与左轴同高（y0），上下两端标实际极值
  var cax1 = Math.abs(cmx) >= 100 ? String(Math.round(cmx)) : cmx.toFixed(1);
  var cax2 = Math.abs(cmn) >= 100 ? String(Math.round(cmn)) : cmn.toFixed(1);
  var ycTop = cyOf(cmx), ycBot = cyOf(cmn);
  if (cmx > 0 && y0 - ycTop >= 14){
    g += '<text x="' + (W - mr + 5) + '" y="' + (ycTop + 9).toFixed(1) + '" font-size="10" fill="var(--accent)" text-anchor="start">' + cax1 + '</text>';
  }
  if (cmn < 0 && ycBot - y0 >= 14){
    g += '<text x="' + (W - mr + 5) + '" y="' + (ycBot - 2).toFixed(1) + '" font-size="10" fill="var(--accent)" text-anchor="start">' + cax2 + '</text>';
  }
  g += '<text x="' + (W - mr + 5) + '" y="' + (y0 + 4).toFixed(1) + '" font-size="10" fill="var(--accent)" text-anchor="start">0</text>';

  /* 最后一根不透明，用来标「这根是末日」。不能直接取 n-1：数据滞后时尾巴是空的，
     高亮会落在空白上，看着像那天申赎为零。 */
  var lastIdx = -1;
  for (i = 0; i < n; i++) if (vals[i] != null && isFinite(vals[i])) lastIdx = i;

  for (i = 0; i < n; i++){
    var v = vals[i];
    if (v == null || !isFinite(v)) continue;
    var y = yOf(v);
    var top = Math.min(y, y0);
    var h = Math.max(1, Math.abs(y - y0));   // 0.00 那种也给 1px，不然那天像没数据
    g += '<rect x="' + (xOf(i) - bw / 2).toFixed(1) + '" y="' + top.toFixed(1)
      + '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1)
      + '" fill="' + (v >= 0 ? '#d93a3a' : '#0e9a61') + '" opacity="' + (i === lastIdx ? '1' : '0.8') + '"/>';
  }
  // 折算标记：份额乘子不为 1 的那天顶上点一个小圆点
  if (cv){
    for (var kk in cv){
      var j = parseInt(kk, 10);
      if (!(j >= 0 && j < n)) continue;
      var vv = vals[j];
      if (vv == null || !isFinite(vv)) continue;
      g += '<circle cx="' + xOf(j).toFixed(1) + '" cy="' + (yOf(vv) - (vv >= 0 ? 5 : -5)).toFixed(1)
        + '" r="2" fill="#f0b23c"/>';
    }
  }
  /* 累计折线画在柱子上层。停牌/未披露的空白日 cum 沿用前值，线直接连过去 */
  var dpath = '', pen = false;
  for (i = 0; i < n; i++){
    if (cum[i] == null){ pen = false; continue; }
    dpath += (pen ? 'L' : 'M') + xOf(i).toFixed(1) + ' ' + cyOf(cum[i]).toFixed(1);
    pen = true;
  }
  if (dpath){
    g += '<path d="' + dpath + '" fill="none" stroke="var(--accent)" stroke-width="1.6"'
      + ' stroke-linejoin="round" stroke-linecap="round" opacity="0.95"/>';
    if (lastIdx >= 0 && cum[lastIdx] != null){
      g += '<circle cx="' + xOf(lastIdx).toFixed(1) + '" cy="' + cyOf(cum[lastIdx]).toFixed(1)
        + '" r="2.6" fill="var(--accent)"/>';
    }
  }
  g += '<text x="' + ml + '" y="' + (H - 6) + '" font-size="10" fill="var(--txt3)">'
    + esc(String((dates && dates[0]) || '').slice(2)) + '</text>';
  g += '<text x="' + (W - mr) + '" y="' + (H - 6) + '" font-size="10" fill="var(--txt3)" text-anchor="end">'
    + esc(String((dates && dates[n - 1]) || '').slice(2)) + '</text>';

  /* 悬停层。和 futHistSvg 一样全部用 SVG 坐标：250 根柱子每根不到 3px，
     没有竖线和气泡的话，柱高只能看个大概，具体哪天多少读不出来。 */
  g += '<g class="sh-hov" style="display:none;pointer-events:none">'
    + '<line class="sh-ln" y1="' + mt + '" y2="' + (H - mb) + '" stroke="#9aa4b2" stroke-width="1" stroke-dasharray="3 3"/>'
    + '<circle class="sh-dot" r="2.6" fill="var(--accent)" style="display:none"/>'
    + '<g class="sh-tip"><rect class="sh-bg" rx="4" width="150" height="50" fill="#15181d" opacity="0.92"/>'
    + '<text class="sh-d" font-size="10" fill="#cbd5e1"></text>'
    + '<text class="sh-v" font-size="11" font-weight="600" fill="#fff"></text>'
    + '<text class="sh-c" font-size="10" fill="#93c5fd"></text></g></g>';
  g += '</svg>';

  SH_GEO = { vals: vals, dates: dates, n: n, ml: ml, mr: mr, W: W, H: H, mt: mt, mb: mb,
    lo: lo, hi: hi, bw0: bw0, cum: cum, csc: csc };
  var legend = '<div class="shleg">'
    + '<span><i class="sw cb"></i>柱：当日净申购（左轴，亿）</span>'
    + '<span><i class="sw ln"></i>折线：自窗口首日累计净申购（右轴，亿）</span>'
    + '</div>';
  return '<div class="shchart">' + legend + g + '</div>';
}

/* 坐标换算走 getScreenCTM：图是 100% 宽自适应，用像素直接算会随窗口和
   padding 漂，反过来用矩阵把屏幕坐标变回 viewBox 坐标最稳。 */
function shHoverAt(e){
  var geo = SH_GEO;
  var svg = document.querySelector('#shBody svg');
  if (!geo || !svg) return;
  var ctm = svg.getScreenCTM();
  if (!ctm) return;
  var pt = svg.createSVGPoint();
  pt.x = e.clientX; pt.y = e.clientY;
  var vx = pt.matrixTransform(ctm.inverse()).x;
  var idx = Math.floor((vx - geo.ml) / geo.bw0);
  if (idx < 0) idx = 0;
  if (idx > geo.n - 1) idx = geo.n - 1;
  // 停在没有数据的那天，往两边各找 3 根：气泡不该整个消失
  var at = idx, step = 1;
  while ((geo.vals[at] == null || !isFinite(geo.vals[at])) && step <= 3){
    if (idx - step >= 0 && geo.vals[idx - step] != null && isFinite(geo.vals[idx - step])){ at = idx - step; break; }
    if (idx + step < geo.n && geo.vals[idx + step] != null && isFinite(geo.vals[idx + step])){ at = idx + step; break; }
    step++;
  }
  var val = geo.vals[at];
  if (val == null || !isFinite(val)){ shHoverOff(); return; }

  var px = geo.ml + geo.bw0 * (at + 0.5);
  var py = geo.mt + (1 - (val - geo.lo) / (geo.hi - geo.lo)) * (geo.H - geo.mt - geo.mb);
  var y0 = geo.mt + (1 - (0 - geo.lo) / (geo.hi - geo.lo)) * (geo.H - geo.mt - geo.mb);
  var ln = svg.querySelector('.sh-ln');
  var layer = svg.querySelector('.sh-hov'), bg = svg.querySelector('.sh-bg');
  var td = svg.querySelector('.sh-d'), tv = svg.querySelector('.sh-v');
  var tc = svg.querySelector('.sh-c'), dot = svg.querySelector('.sh-dot');
  if (!ln || !layer) return;
  ln.setAttribute('x1', px.toFixed(1)); ln.setAttribute('x2', px.toFixed(1));
  td.textContent = String(geo.dates[at] || '').slice(5);
  tv.textContent = shNum(val) + ' 亿';
  // 气泡第三行给当天的累计值，折线上同一横坐标处再点一个圆点，读数不用去右轴估
  var cvv = (geo.cum && geo.cum[at] != null) ? geo.cum[at] : null;
  if (tc) tc.textContent = cvv == null ? '' : ('累计 ' + shNum(cvv) + ' 亿');
  if (dot){
    if (cvv == null) dot.style.display = 'none';
    else {
      var cy = y0 - cvv * geo.csc;
      dot.setAttribute('cx', px.toFixed(1)); dot.setAttribute('cy', cy.toFixed(1));
      dot.style.display = '';
    }
  }
  var tw = 150, th = 50;
  var tx = px + 8, ty = (val >= 0 ? py : y0) - th - 8;
  if (tx + tw > geo.W - 2) tx = px - tw - 8;
  if (ty < 2) ty = (val >= 0 ? py : y0) + 8;
  if (ty + th > geo.H - 2) ty = geo.H - 2 - th;
  if (ty < 2) ty = 2;
  if (tx < 2) tx = 2;
  bg.setAttribute('x', tx.toFixed(1)); bg.setAttribute('y', ty.toFixed(1));
  td.setAttribute('x', (tx + 8).toFixed(1)); td.setAttribute('y', (ty + 13).toFixed(1));
  tv.setAttribute('x', (tx + 8).toFixed(1)); tv.setAttribute('y', (ty + 28).toFixed(1));
  if (tc){
    tc.setAttribute('x', (tx + 8).toFixed(1));
    tc.setAttribute('y', (ty + 42).toFixed(1));
  }
  tv.setAttribute('fill', val > 0 ? '#fca5a5' : (val < 0 ? '#86efac' : '#ffffff'));
  layer.style.display = '';
}

function shHoverOff(){
  var layer = document.querySelector('#shBody svg .sh-hov');
  if (layer) layer.style.display = 'none';
}

function shBindHover(){
  var box = document.getElementById('shBody');
  if (!box || box.getAttribute('data-hv')) return;
  box.setAttribute('data-hv', '1');
  box.addEventListener('pointermove', shHoverAt);
  box.addEventListener('pointerdown', shHoverAt);
  box.addEventListener('pointerleave', shHoverOff);
  box.addEventListener('pointercancel', shHoverOff);
  // 时间窗按钮走委托：shBody 的 innerHTML 每次重画都换掉，挂到按钮上会一起丢
  box.addEventListener('click', function(e){
    var b = e.target && e.target.closest ? e.target.closest('button[data-shw]') : null;
    if (!b) return;
    SH_WIN = parseInt(b.getAttribute('data-shw'), 10) || 0;
    SH_CUS = false;
    shRender();
  });
  // 自选起止日期：改了任一端就进「自选」模式（预设按钮的选中态随之取消）。
  // 两端反了就对调，不报错、不空白；清空则重画回当前区间。
  box.addEventListener('change', function(e){
    var id = e.target && e.target.id;
    if (id !== 'shFrom' && id !== 'shTo') return;
    var fa = document.getElementById('shFrom'), ta = document.getElementById('shTo');
    if (!fa || !ta) return;
    var a = fa.value, b = ta.value;
    if (!a || !b) return;   // 还在输入中（空值）就先不动，别把输入框重画掉
    if (a > b){ var tmp = a; a = b; b = tmp; }
    SH_FROM = a; SH_TO = b; SH_CUS = true; SH_WIN = 0;
    shRender();
  });
}

(function(){
  var m = document.getElementById('shMask');
  var c = document.getElementById('shClose');
  if (c) c.onclick = function(){ m.classList.remove('on'); };
  if (m) m.onclick = function(e){ if (e.target === m) m.classList.remove('on'); };
})();

/* ---------- 渲染 ---------- */
/* st = 国家队视图：徽章只数代表名单内成员（ST_N），代表是 ST_KEEP。
   自选表和普通视图不传 st，仍走全市场的 KEEP / ixCount。 */
function ixBadge(x, st){
  if (!x.ix) return '';
  if (st){
    if (!ST_IXOF[x.c]) return '';
    var sn = ST_N[x.ix] == null ? ((ST_GRP[x.ix] || []).length) : ST_N[x.ix];
    if (!(sn > 1)) return '';
    var sm = ST_KEEP[x.ix] === x.c;
    return '<span class="ixb'+(sm?' mx':'')+'" data-ix="'+x.ix+'" title="跟踪 '+x.ix+' · 国家队名单内 '+sn+' 只'
      + (sm ? ' · 代表' : '') + '">×'+sn+'</span>';
  }
  var n = ixCount(x.ix);
  if (!(n > 1)) return '';
  var mx = KEEP[x.ix] === x.c;
  return '<span class="ixb'+(mx?' mx':'')+'" data-ix="'+x.ix+'" title="跟踪 '+x.ix+' · '+n+' 只'
    + (mx ? ' · 代表' : '') + '">×'+n+'</span>';
}

function rowHtml(x, withDel, st){
  var lp = lastP[x.c], fl = '';
  if (lp!=null && x.p!==lp) fl = x.p>lp?'fu':'fd';
  lastP[x.c] = x.p;
  var amp = (x.hi>0 && x.lo>0 && x.pc>0) ? ((x.hi-x.lo)/x.pc*100) : null;
  var act = withDel
    ? '<span class="act del" data-del="'+x.c+'" title="移除">×</span>'
    : '<span class="act" data-add="'+x.c+'" title="加自选">+</span>';
  return '<td class="l code">'+x.c+'</td>'
    + '<td class="l nm"><span class="nmx">'+x.n+'</span>'+ixBadge(x, st)+'</td>'
    + '<td class="'+cc(x.chg)+' '+fl+'">'+fp(x.p)+'</td>'
    + '<td class="'+cc(x.chg)+'">'+fpc(x.chg)+'</td>'
    + (withDel ? '<td class="hide-md t3cell" data-t3="'+x.c+'">'+top3Html(x.c)+'</td>' : '')
    + (withDel ? '<td class="'+cc(x.chg)+'">'+(x.pc?(x.p-x.pc>0?'+':'')+(x.p-x.pc).toFixed(3):'-')+'</td>' : '')
    + '<td class="ctr">'+pbadge(x.pm)+'</td>'
    + (withDel ? '<td style="color:var(--txt2)">'+(x.iopv?x.iopv.toFixed(4):'-')+'</td>' : '')
    + '<td>'+famt(x.amt)+'</td>'
    + (withDel ? '' : shCell(x))
    + '<td style="color:var(--txt2)">'+(x.tr?x.tr.toFixed(2)+'%':'-')+'</td>'
    + '<td class="hide-sm" style="color:var(--txt2)">'+(amp?amp.toFixed(2)+'%':'-')+'</td>'
    + '<td class="hide-sm">'+(x.hi?fp(x.hi):'-')+'</td>'
    + '<td class="hide-sm">'+(x.lo?fp(x.lo):'-')+'</td>'
    + '<td class="ctr">'+act+'</td>';
}

/* 原先这里写「今日概况」三张统计卡（全市场 ETF / 涨·跌 / A 股成交额）。
   2026-12-21 整块删掉：只数和涨跌家数用处不大，成交额挪进了板块地图头部。
   这个函数只剩筛选标签上的计数要更新，所以顺手改了名。 */
function renderCounts(){
  var gc = groupCounts();
  var dc = dedupCount();
  var nd = document.getElementById('n-dedup');
  if (nd) nd.textContent = (DATA.length && DEDUP) ? (' ' + dc) : '';
  /* 国家队 chip 上的数字是「名单里有行情的只数」，不是名单总数。名单是半年前的
     快照，拿 17 去标一个今天只有 15 只能点的筛选，会让人以为漏了两只。 */
  var ns = document.getElementById('n-state');
  if (ns){
    var sc = 0;
    for (var si = 0; si < DATA.length; si++) if (STATE_SET[DATA[si].c]) sc++;
    ns.textContent = DATA.length ? (' ' + sc) : '';
  }
  // 分类标签上的数量
  ['all','broad','cross','industry','bond','money','commodity'].forEach(function(k){
    var el = document.getElementById('n-'+k);
    if (el) el.textContent = gc[k] || '';
  });
}

/* ================= 自选「主要贡献」 =================
   一行一只 ETF，看得到「涨了 0.8%」，看不到是谁拉的。这一栏补上贡献最大的三只
   成分股——涨的时候看谁在拉，跌的时候看谁在砸。

   按 |贡献| 排、不是只取正贡献：一只跌 1% 的 ETF，列三只红的对它毫无解释力。

   成本：/api/top3 一次最多 10 只，这里按 10 只一批**串行**发。并发发三批会让
   上游同时抓二三十只 PCF，上交所那边会空回复（实测并发 6 只就有失败）。
   自选超过 30 只只算前 30：再往后是长尾，等一屏滚下去时这一列早就不在视野里了。
*/
var TOP3 = {};          // code -> {ok, day, n, ctr, items:[{n,c,w,chg,ctr}]}
var TOP3_SIG = '';      // 上一次请求的自选指纹：列表没变就不重复请求
var TOP3_BUSY = false;

function t3short(n){
  // 超过 6 个字截断：「华夏中证新能源汽车」这种全名会把三只挤成两行
  return (n && n.length > 6) ? n.slice(0, 6) + '…' : (n || '');
}

function top3Html(c){
  var r = TOP3[c];
  if (!r) return '<span class="t3ph">·</span>';
  if (!r.ok || !r.items || !r.items.length) return '<span class="t3ph">-</span>';
  var buf = [];
  for (var i = 0; i < r.items.length; i++){
    var x = r.items[i];
    var v = (Math.abs(x.ctr) < 0.005) ? 0 : x.ctr;
    buf.push('<span class="t3 ' + cc(v) + '" title="' + esc(x.n) + ' ' + esc(x.c)
      + '\u3000权重 ' + x.w.toFixed(2) + '%，今日 ' + (x.chg == null ? '-' : fpc(x.chg))
      + '，贡献 ' + fpt(x.ctr) + ' 个百分点">'
      + esc(t3short(x.n)) + '<em>' + fpt(x.ctr) + '</em></span>');
  }
  /* 包一层 .t3w：列被压窄时由它出省略号，别让标签压到右边的数字上 */
  return '<span class="t3w">' + buf.join('') + '</span>';
}

function paintTop3(){
  var cells = document.querySelectorAll('#watchBody td[data-t3]');
  for (var i = 0; i < cells.length; i++){
    var h = top3Html(cells[i].getAttribute('data-t3'));
    if (cells[i].innerHTML !== h) cells[i].innerHTML = h;
  }
}

function runTop3(list){
  if (TOP3_BUSY || !list.length) return;
  TOP3_BUSY = true;
  var i = 0;
  function next(){
    if (i >= list.length){ TOP3_BUSY = false; return; }
    var part = list.slice(i, i + 10);
    i += 10;
    fetch('/api/top3?codes=' + part.join(',')).then(function(r){ return r.json(); })
      .then(function(j){
        if (j && j.rows) for (var c in j.rows) TOP3[c] = j.rows[c];
        paintTop3();
        next();
      })['catch'](function(){ next(); });
  }
  next();
}

function ensureTop3(){
  if (!watch.length) return;
  var list = watch.slice(0, 30);
  var sig = list.join(',');
  if (sig === TOP3_SIG) return;
  TOP3_SIG = sig;
  // 列表变了就整批丢掉：留着旧的会让删掉的代码一直显示、新加的顶着上一只的名字
  TOP3 = {};
  paintTop3();
  runTop3(list);
}

/* 现价必须落在当日 [最低, 最高] 之内——这是唯一一条不用外部数据就能验的
   自洽性。LIVE（腾讯直连）那条万一字段错位，宁可退回全市场快照里的同一只，
   也不能把「比当日最高还高」的价格画到表格上。两边都不自洽才用原值，
   免得因为源端 hi/lo 缺失把整行变空。 */
function pickRow(c, map){
  var ok = function(x){ return x && (!(x.hi > 0 && x.lo > 0)
    || (x.p >= x.lo - 1e-9 && x.p <= x.hi + 1e-9)); };
  var a = LIVE[c], b = map.get(c);
  if (ok(a)) return a;
  if (ok(b)) return b;
  return a || b;
}

function renderWatch(){
  var body = document.getElementById('watchBody');
  if (!watch.length){
    body.innerHTML = '<tr><td colspan="14" class="empty">还没有自选，点下方清单的 + 添加</td></tr>';
    document.getElementById('watchN').innerHTML = WATCH_CLOUD
      ? '<span class="syn">云端</span>' : '';
    return;
  }
  var map = new Map();
  for (var i=0;i<DATA.length;i++) map.set(DATA[i].c, DATA[i]);
  var html = '', miss = 0;
  for (var k=0;k<watch.length;k++){
    var c = watch[k];
    var x = pickRow(c, map);      // 东财高频数据优先，但不自洽的会被挡掉
    if (!x){
      miss++;
      html += '<tr class="hr" data-c="'+c+'"><td class="l code">'+c+'</td>'
        + '<td class="l" colspan="12" style="color:var(--txt3)">未取到（可能已退市或非场内 ETF）</td>'
        + '<td class="ctr"><span class="act del" data-del="'+c+'">×</span></td></tr>';
      continue;
    }
    html += '<tr class="hr" data-c="' + x.c + '">' + rowHtml(x, true) + '</tr>';
  }
  body.innerHTML = html;
  document.getElementById('watchN').innerHTML = watch.length + ' 只'
    + (miss ? ('，' + miss + ' 只未取到') : '')
    // 贡献列只算前 30 只（后端硬上限 + 上游并发限制），超了要说一声，
    // 否则第 31 行起一直是「-」，看着像坏了
    + (watch.length > 30 ? '<span class="syn" title="「主要贡献」列只算自选的前 30 只（按自选顺序），'
      + '再往后是长尾，滚到那里时这一列早就不在视野里了">贡献列前 30</span>' : '')
    + (WATCH_CLOUD ? '<span class="syn" title="已存到云端（按本机匿名编号分桶）。换设备请用「导入/导出」搬清单">云端</span>' : '');
  ensureTop3();
  paintTop3();     // tbody 刚被整块重写，单元格是新的，得重画一遍
  diagSync();
  // 自选走腾讯直连（5 秒/30 秒），比全市场快照新，时点要用它自己的
  stampN('watchN', LIVE_TS || DATA_TS, 'live');
}

/* ================= 位置诊断 =================
   整页唯一不看「今天涨跌」的东西。行情软件告诉你涨了多少，这里回答两个
   行情软件不回答的问题：它现在站在近一年区间的哪个位置、这次上涨是走出来的
   还是震出来的。两个指标都不是现编的，是研究页里穿过样本外检验的那两个：

     RANGE_POS  现价在近 250 日高低区间的百分位（0 = 一年新低，100 = 一年新高）
     PE         20 日净涨幅 ÷ 20 日路径长度。接近 1 是单边拉上去的，接近 0 是
                来回震荡堆出来的——后者量能一旦跟不上，涨幅还回去的速度更快

   量能倍数 = 今日成交量 ÷ 前 20 日均量，判断这个位置有没有人接。
   三者交叉给一个动作标签，标签只是把数字翻成人话，不预测涨跌。
*/
var DIAG = {};        // code -> {ok,pos,pe,r20,evr,d60,vol20,cls,tag,rk,why}
var DIAG_Q = [];      // 待取历史的代码队列
var DIAG_BUSY = 0;
var DIAG_HTML = '';   // 上一次渲染的 HTML：一样就不重写，避免整块闪
var DIAG_MAX = 3;     // 并发上限：一次拉太多会把 /api/hist 打出 429

/* 交易日进度：9:30–11:30 + 13:00–15:00 共 240 分钟。
   盘中拿到的「今日成交额」是半截的，直接和 20 日均额比会系统性偏低，
   早盘十点能显示成「缩量一半」，所以按已交易分钟折算。 */
function dayProgress(){
  var d = new Date(), t = d.getHours() * 60 + d.getMinutes();
  if (t < 570) return 0;
  if (t <= 690) return (t - 570) / 240;
  if (t < 780) return 0.5;
  if (t <= 900) return (120 + (t - 780)) / 240;
  return 1;
}

/* 位置一律以「昨天」为锚：
   区间取到昨天那根为止，今天只用实时价去比。这样昨天位置和今天位置是同一个
   坐标系里的两个点，能直接相减做「今天变了什么」；否则区间跟着今天一起变，
   位置永远在自己的区间里，看不出变化。 */
function diagFrom(raw, it){
  if (!raw || !raw.col || !raw.col.close) return null;
  var cl = raw.col.close, hi = raw.col.high, lo = raw.col.low;
  // 量能用成交额而不是成交量：同一指数换一只 ETF，份额和净值都不同，成交量没法比
  var vo = raw.col.amount || raw.col.volume;
  var n = raw.n, i;
  if (!n || n < 80) return null;

  var td = (function(){ var d = new Date(); return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); })();
  // 收盘后 Actions 会把今天写进 .bin，此时最后一根就是今天，锚点要往前挪一根
  var e = (raw.dates && raw.dates[n - 1] === td) ? n - 2 : n - 1;
  if (e < 60) return null;

  var s = Math.max(0, e - 249);
  var hh = -1e18, ll = 1e18;
  for (i = s; i <= e; i++){
    if (hi && hi[i] > hh) hh = hi[i];
    if (lo && lo[i] > 0 && lo[i] < ll) ll = lo[i];
  }
  var cur = (it && it.p > 0) ? it.p : cl[e];
  if (cur > hh) hh = cur;
  if (cur < ll) ll = cur;
  if (!(hh > ll)) return null;
  var pos = (cur - ll) / (hh - ll) * 100;
  var posPrev = (cl[e] - ll) / (hh - ll) * 100;

  var m = Math.min(21, e + 1), path = 0, sq = 0, cnt = 0;
  for (i = e - m + 2; i <= e; i++){
    if (cl[i - 1] > 0){
      var rr = cl[i] / cl[i - 1] - 1;
      path += Math.abs(rr); sq += rr * rr; cnt++;
    }
  }
  if (cl[e] > 0) path += Math.abs(cur / cl[e] - 1);
  var r20 = cl[e - 20] > 0 ? cur / cl[e - 20] - 1 : 0;
  var pe = path > 1e-6 ? Math.max(-1, Math.min(1, r20 / path)) : 0;

  // 20 日均额（到昨天为止），以及昨天的量能倍数
  var sum = 0, k = 0;
  for (i = Math.max(0, e - 19); i <= e; i++){ if (vo && vo[i] > 0){ sum += vo[i]; k++; } }
  var ma = k ? sum / k : 0;
  var evrPrev = (ma > 0 && vo && vo[e] > 0) ? vo[e] / ma : null;
  var evr = evrPrev;
  var pr = dayProgress();
  var liveAmt = (it && it.amt > 0) ? it.amt : null;
  if (liveAmt && pr >= 0.12 && ma > 0) evr = (liveAmt / pr) / ma;

  // 20 日年化波动，只给「震出来的」提供个量化注脚
  var vol20 = cnt > 1 ? Math.sqrt(sq / cnt) * Math.sqrt(252) * 100 : null;

  return { pos:pos, posPrev:posPrev, pe:pe, r20:r20, evr:evr, evrPrev:evrPrev,
           dHi:hh > 0 ? cur / hh - 1 : null, dLo:ll > 0 ? cur / ll - 1 : null,
           vol20:vol20, bars:n, anchor:e, hi:hh, lo:ll };
}

function diagTag(d){
  var pos = d.pos, evr = d.evr;
  if (pos < 20){
    return evr != null && evr >= 1.6
      ? ['低位放量','d2',1,'底部位置突然放量：可能是破位，也可能是启动，先看能不能站住']
      : ['低位缩量','d1',3,'一年来的低位，量能也萎缩：无人问津的位置适合分批，不适合追'];
  }
  if (pos > 80){
    return evr != null && evr >= 1.6
      ? ['高位放量','d4',0,'位置和量能同时到高位：有人在交货，别在这里加']
      : ['高位缩量','d3',2,'位置很高但没量：涨得没人接，追进去容易接最后一棒'];
  }
  return ['中位','d0',4,'位置中性：上下都留得住，等突破或破位再动手'];
}

/* ================= 今日变化 =================
   行情软件的默认视图是「现在是什么样」。真正稀缺的是「相比昨天变了什么」——
   只有变化才对应动作。这里把每只自选今天发生的事抽成一条条事件：
   创一年新高/新低、穿过 80/20 分位、量能突变、贴到新高 1% 以内、溢价异常。
   没事件的标的不出现，页面短下来本身就是信息。 */
function buildEvents(){
  var out = [];
  for (var c in DIAG){
    var d = DIAG[c];
    if (!d || !d.ok) continue;
    var nm = d.n || c, ev = d.evr, ep = d.evrPrev;
    var evs = ev == null ? '-' : ev.toFixed(2);
    var mine = [];
    function add(lv, t, txt){ mine.push({ lv:lv, t:t, s:txt }); }

    if (d.pos >= 99.5 && d.posPrev < 99.5){
      add(3, '创一年新高', '位置 ' + d.pos.toFixed(0) + '%，量能 ×' + evs
        + '。不放量的新高是常态，放量新高反而要防冲高回落');
    } else if (d.posPrev < 80 && d.pos >= 80){
      add(2, '升破 80 分位', '位置从 ' + d.posPrev.toFixed(0) + ' 抬到 ' + d.pos.toFixed(0)
        + '，量能 ×' + evs + '，进入高位区');
    }
    if (d.pos <= 0.5 && d.posPrev > 0.5){
      add(3, '创一年新低', '位置归零，量能 ×' + evs
        + '。新低之后的第一根放量阳线才是信号，别在阴线里接');
    } else if (d.posPrev > 20 && d.pos <= 20){
      add(2, '跌破 20 分位', '位置从 ' + d.posPrev.toFixed(0) + ' 掉到 ' + d.pos.toFixed(0)
        + '，量能 ×' + evs + '，进入低位区');
    }
    if (ev != null && ev >= 2 && (ep == null || ep < 1.4)){
      add(2, '量能 2 倍', '今天成交额是 20 日均额的 ' + ev.toFixed(1) + ' 倍，昨天只有 '
        + (ep == null ? '-' : ep.toFixed(2)) + ' 倍');
    }
    if (ev != null && ev <= 0.55 && ep != null && ep >= 1){
      add(1, '量能腰斩', '量能从 ×' + ep.toFixed(2) + ' 掉到 ×' + ev.toFixed(2) + '，关注度退潮');
    }
    if (d.dHi != null && d.dHi > -0.012 && d.dHi < 0 && d.pos < 99){
      add(1, '贴新高', '还差 ' + Math.abs(d.dHi * 100).toFixed(1) + '% 到一年高点，突破与否是分水岭');
    }
    var it = findItem(c);
    if (it && it.pm != null && Math.abs(it.pm) >= 0.8){
      add(it.pm > 0 ? 2 : 1, (it.pm > 0 ? '溢价 ' : '折价 ') + Math.abs(it.pm).toFixed(2) + '%',
        '价格偏离 IOPV ' + it.pm.toFixed(2) + '%，超过 0.8% 通常是流动性或情绪问题，别当便宜捡');
    }
    if (!mine.length) continue;
    var top = mine[0];
    for (var q = 1; q < mine.length; q++) if (mine[q].lv > top.lv) top = mine[q];
    // 事件多的排前面：同一只身上同时出现两件事，比单件事更值得看
    out.push({ c:c, nm:nm, lv:top.lv, tags:mine.map(function(x){ return x.t; }),
               s:top.s, k:mine.length * 10 + top.lv });
  }
  out.sort(function(a, b){ return b.k - a.k; });
  return out;
}

function renderEvents(){
  var box = document.getElementById('evtList');
  if (!box) return;
  var nEl = document.getElementById('evtN');
  var done = 0;
  for (var c in DIAG) if (DIAG[c] && DIAG[c].ok) done++;
  if (!watch.length){
    box.innerHTML = '<div class="empty">加自选后这里显示每天的变化</div>';
    if (nEl) nEl.textContent = '';
    return;
  }
  if (!done){
    var busy = DIAG_Q.length + DIAG_BUSY;
    box.innerHTML = '<div class="empty">'
      + (busy ? '正在读取历史…' : '历史还没准备好，点右上角「重算」再试一次') + '</div>';
    return;
  }
  var ev = buildEvents();
  if (nEl) nEl.textContent = ev.length ? (ev.length + ' 只有动作') : '无';
  stampN('evtN', DATA_TS, 'daily');
  if (!ev.length){
    box.innerHTML = '<div class="eempty">自选里今天没有值得动手的变化。<br>'
      + '<span>' + done + ' 只都在原来位置附近震荡，量能没有突变，也没贴到新高低。</span></div>';
    return;
  }
  var h = '', cap = 6;
  for (var i = 0; i < ev.length && i < cap; i++){
    var e = ev[i], tg = '';
    for (var j = 0; j < e.tags.length; j++) tg += '<span class="ek">' + esc(e.tags[j]) + '</span>';
    h += '<div class="evt lv' + e.lv + '" data-c="' + e.c + '"><i></i><div class="eb">'
      + '<b>' + esc(e.nm) + '</b>' + tg
      + '<div class="es">' + esc(e.s) + '</div></div></div>';
  }
  if (ev.length > cap){
    h += '<div class="es" style="padding:6px 0 0;color:var(--txt3)">还有 ' + (ev.length - cap)
      + ' 只变化更小，没列出来</div>';
  }
  box.innerHTML = h;
}

/* ================= 组合体检 =================
   自选列表看起来是 N 个仓位，实际承担的风险由相关性决定。
   用最近 60 个共同交易日的日收益算两两相关，再用
   n_eff = n / (1 + (n-1)·ρ̄) 折算成「有效独立仓位数」。
   这是全页最不像行情软件的一块：行情软件永远只盯着单只标的。 */
function corrOf(a, b){
  var n = a.length, ma = 0, mb = 0, i;
  for (i = 0; i < n; i++){ ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  var sa = 0, sb = 0, sab = 0, x, y;
  for (i = 0; i < n; i++){
    x = a[i] - ma; y = b[i] - mb;
    sa += x * x; sb += y * y; sab += x * y;
  }
  return (sa > 0 && sb > 0) ? sab / Math.sqrt(sa * sb) : 0;
}

function portStats(){
  var codes = [], c;
  for (c in DIAG){ var d = DIAG[c]; if (d && d.ok && d.raw) codes.push(c); }
  if (codes.length < 2) return null;
  var maps = [], common = null, i, j;
  for (i = 0; i < codes.length; i++){
    var raw = DIAG[codes[i]].raw, m = {};
    for (j = 1; j < raw.n; j++){
      var p0 = raw.col.close[j - 1], p1 = raw.col.close[j];
      if (p0 > 0 && p1 > 0) m[raw.dates[j]] = p1 / p0 - 1;
    }
    maps.push(m);
    var ds = [];
    for (var k in m) ds.push(k);
    common = common ? common.filter(function(x){ return m[x] != null; }) : ds;
  }
  common.sort();
  var use = common.slice(-60);
  if (use.length < 20) return null;
  var R = [];
  for (i = 0; i < codes.length; i++){
    var arr = [];
    for (j = 0; j < use.length; j++) arr.push(maps[i][use[j]]);
    R.push(arr);
  }
  var sum = 0, cnt = 0, best = { r:-2, a:'', b:'' }, worst = { r:2, a:'', b:'' };
  for (i = 0; i < codes.length; i++){
    for (j = i + 1; j < codes.length; j++){
      var r = corrOf(R[i], R[j]);
      sum += r; cnt++;
      if (r > best.r) best = { r:r, a:codes[i], b:codes[j] };
      if (r < worst.r) worst = { r:r, a:codes[i], b:codes[j] };
    }
  }
  var avg = cnt ? sum / cnt : 0;
  var neff = codes.length / (1 + (codes.length - 1) * Math.max(0, avg));
  return { n:codes.length, avg:avg, neff:neff, best:best, worst:worst, days:use.length };
}

function renderPort(){
  var box = document.getElementById('portBox');
  if (!box) return;
  var p = portStats();
  if (!p){
    box.innerHTML = '<div class="empty">组合体检需要至少 2 只自选</div>';
    return;
  }
  var an = (findItem(p.best.a) || {}).n || p.best.a;
  var bn = (findItem(p.best.b) || {}).n || p.best.b;
  var wn = (findItem(p.worst.a) || {}).n || p.worst.a;
  var wb = (findItem(p.worst.b) || {}).n || p.worst.b;
  var tone = p.avg >= 0.75 ? '基本在赌同一个方向' : (p.avg >= 0.5 ? '同涨同跌的成分不小' : '分散度还可以');
  var h = '<div class="prow">'
    + '<div><div class="pk">有效独立仓位</div><div class="pv">' + p.neff.toFixed(1)
    + '<small>/ ' + p.n + ' 只</small></div></div>'
    + '<div><div class="pk">平均相关</div><div class="pv">' + p.avg.toFixed(2) + '</div></div>'
    + '</div>'
    + '<div class="pnote">看着是 <b>' + p.n + ' 个仓位</b>，按最近 ' + p.days
    + ' 个交易日的相关性折算，实际只承担了 <b>' + p.neff.toFixed(1) + ' 个</b>仓位的风险，' + tone + '。'
    + '<br>最像的两只：<b>' + esc(an) + '</b> × <b>' + esc(bn) + '</b>，相关 ' + p.best.r.toFixed(2)
    + '；最不像的：<b>' + esc(wn) + '</b> × <b>' + esc(wb) + '</b>，' + p.worst.r.toFixed(2)
    + '，想加分散度往这对的方向找。</div>';
  box.innerHTML = h;
}

function diagCard(code){
  var d = DIAG[code], it = findItem(code);
  var nm = esc((it && it.n) || (d && d.n) || code);
  if (!d || !d.ok){
    return '<div class="dcard pend" data-c="' + code + '">'
      + '<div class="dtop"><span class="dn">' + nm + '</span><span class="dc">' + code + '</span>'
      + '<span class="dtag d0">' + (d && d.err ? '无数据' : '计算中') + '</span></div>'
      + '<div class="posbar"></div><div class="poslb"><span>'
      + esc((d && d.err) || '读取历史…') + '</span></div></div>';
  }
  var w = Math.max(0, Math.min(100, d.pos));
  var peTxt = d.pe >= 0.45 ? '单边拉上来的' : (d.pe <= 0.15 ? '来回震出来的' : '涨跌交错堆的');
  return '<div class="dcard" data-c="' + code + '">'
    + '<div class="dtop"><span class="dn">' + nm + '</span><span class="dc">' + code + '</span>'
    + '<span class="dtag ' + d.cls + '">' + d.tag + '</span></div>'
    + '<div class="posbar"><u style="width:' + w.toFixed(1) + '%"></u>'
    + '<i style="left:' + w.toFixed(1) + '%"></i></div>'
    + '<div class="poslb"><span>低</span><span class="pz">' + d.pos.toFixed(0)
    + '<em>位置</em></span><span>高</span></div>'
    + '<div class="dchips">'
    + '<span class="dchip">量能 <b>' + (d.evr == null ? '-' : '×' + d.evr.toFixed(2)) + '</b></span>'
    + '<span class="dchip">20日 <b class="' + cc(d.r20) + '">' + fpc(d.r20 * 100) + '</b></span>'
    + '<span class="dchip">距高点<b>' + (d.dHi == null ? '-' : fpc(d.dHi * 100)) + '</b></span>'
    + '<span class="dchip">距低点<b>' + (d.dLo == null ? '-' : fpc(d.dLo * 100)) + '</b></span>'
    + '</div>'
    + '<div class="dwhy">' + d.why + '；' + peTxt + '（路径效率 ' + d.pe.toFixed(2) + '）。</div>'
    + '</div>';
}

function renderDiag(){
  var g = document.getElementById('diagGrid');
  if (!g) return;
  var nEl = document.getElementById('diagN');
  if (!watch.length){
    g.innerHTML = '<div class="empty">还没有自选，加了之后这里自动诊断</div>';
    if (nEl) nEl.textContent = '';
    return;
  }
  var cnt = {d0:0,d1:0,d2:0,d3:0,d4:0}, have = 0, list = [], i;
  for (i = 0; i < watch.length; i++){
    var d = DIAG[watch[i]];
    if (d && d.ok){ have++; if (cnt[d.cls] != null) cnt[d.cls]++; }
    list.push(watch[i]);
  }
  list.sort(function(a, b){
    var A = DIAG[a], B = DIAG[b];
    var ra = A && A.ok ? A.rk : 9, rb = B && B.ok ? B.rk : 9;
    if (ra !== rb) return ra - rb;
    return (B && B.ok ? B.pos : 0) - (A && A.ok ? A.pos : 0);
  });
  var html = '';
  for (i = 0; i < list.length; i++) html += diagCard(list[i]);
  if (html !== DIAG_HTML){ DIAG_HTML = html; g.innerHTML = html; }
  renderEvents();
  renderPort();
  if (nEl){
    var p = [];
    if (cnt.d4) p.push(cnt.d4 + ' 只高位放量');
    if (cnt.d3) p.push(cnt.d3 + ' 只高位缩量');
    if (cnt.d2) p.push(cnt.d2 + ' 只低位放量');
    if (cnt.d1) p.push(cnt.d1 + ' 只低位缩量');
    nEl.textContent = have + '/' + watch.length + ' 只已诊断'
      + (p.length ? ' · ' + p.join(' · ') : '');
    // 诊断读的是日线历史（最后一天是上一交易日），行情部分是今天的快照
    stampN('diagN', DATA_TS, 'daily');
  }
}

function diagFetch(code){
  DIAG_BUSY++;
  DIAG[code] = { ok:false };
  fetch('/api/hist?code=' + code).then(function(r){
    var ct = r.headers.get('Content-Type') || '';
    if (ct.indexOf('json') >= 0){
      return r.json().then(function(j){ throw new Error(j.error || '没有历史'); });
    }
    return r.arrayBuffer();
  }).then(function(buf){
    var raw = parseHist(buf);
    var it = findItem(code);
    var d = diagFrom(raw, it);
    if (!d) throw new Error('历史不足 60 根');
    var tg = diagTag(d);
    d.ok = true; d.c = code; d.n = (it && it.n) || raw.code || code;
    d.cls = tg[1]; d.tag = tg[0]; d.rk = tg[2]; d.why = tg[3];
    d.raw = raw;                       // 存原始序列：下一次行情刷新就地重算，不再请求
    DIAG[code] = d;
  }).catch(function(e){
    DIAG[code] = { ok:false, c:code, err:(e && e.message) || '读取失败' };
  }).then(function(){
    DIAG_BUSY--; renderDiag(); diagPump();
  });
}

function diagPump(){
  while (DIAG_BUSY < DIAG_MAX && DIAG_Q.length) diagFetch(DIAG_Q.shift());
}

/* 行情每 60 秒刷一次，位置要跟着走。历史已经在手上，重算只是几次浮点运算 */
function diagReprice(){
  for (var c in DIAG){
    var d = DIAG[c];
    if (!d || !d.ok || !d.raw) continue;
    var it = findItem(c);
    var nd = diagFrom(d.raw, it);
    if (!nd) continue;
    var tg = diagTag(nd);
    nd.ok = true; nd.c = c; nd.n = d.n; nd.raw = d.raw;
    nd.cls = tg[1]; nd.tag = tg[0]; nd.rk = tg[2]; nd.why = tg[3];
    DIAG[c] = nd;
  }
}

/* 自选变化时补算：已经在 DIAG 里的不重复拉，历史走边缘缓存，第二次几乎瞬时 */
function diagSync(){
  diagReprice();
  for (var i = 0; i < watch.length; i++){
    var c = watch[i];
    if (!DIAG[c] && DIAG_Q.indexOf(c) < 0) DIAG_Q.push(c);
  }
  renderDiag();
  diagPump();
}

function diagInit(){
  var g = document.getElementById('diagGrid');
  if (g){
    g.addEventListener('click', function(e){
      var el = e.target;
      while (el && el !== g && !el.getAttribute('data-c')) el = el.parentNode;
      if (!el || el === g) return;
      var c = el.getAttribute('data-c');
      var it = findItem(c);
      openHist(c, (it && it.n) || c);
    });
  }
  var ev = document.getElementById('evtList');
  if (ev){
    ev.addEventListener('click', function(e){
      var el = e.target;
      while (el && el !== ev && !el.getAttribute('data-c')) el = el.parentNode;
      if (!el || el === ev || !el.getAttribute('data-c')) return;
      var c = el.getAttribute('data-c');
      var it = findItem(c);
      openHist(c, (it && it.n) || c);
    });
  }
  var b = document.getElementById('btnDiag');
  if (b){
    b.addEventListener('click', function(){
      DIAG = {}; DIAG_Q = []; DIAG_HTML = '';
      renderDiag(); diagSync();
      toast('已清缓存，重新读历史');
    });
  }
  diagSync();
}

/* ---------------- 点表头排序 ----------------
   原先只有一个下拉框（成交额/涨幅/换手/溢价），想按「申赎」或「振幅」排根本没有入口，
   而这些恰恰是看资金流时最常排的两列。现在每一列都能点：
   第一次点按该列的默认方向（数字降序、文本升序），再点一次翻过来。 */

/** 取排序值。申赎列必须跟单元格同口径：去重行是「同指数合计」，
    展开或单只行是「本只」，否则点了排序会和眼睛看到的数字对不上。 */
function sortVal(x, k){
  if (k === 'c') return x.c;
  if (k === 'n') return x.n || '';
  if (k === 'amp') return (x.hi > 0 && x.lo > 0 && x.pc > 0) ? (x.hi - x.lo) / x.pc * 100 : null;
  if (k === 'sh'){
    var ix = shIsAgg(x);
    return ix ? shIxLast(ix) : (SH_F[x.c] == null ? null : SH_F[x.c]);
  }
  return x[k];
}

function sortRows(list){
  var k = SORT.k, d = SORT.d, txt = (k === 'c' || k === 'n');
  return list.slice().sort(function(a, b){
    var va = sortVal(a, k), vb = sortVal(b, k);
    if (txt) return String(va == null ? '' : va).localeCompare(String(vb == null ? '' : vb), 'zh') * d;
    /* 空值永远沉底，不随方向翻转：按申赎排序时，一堆「-」浮到最上面
       等于把有数据的行全挤到屏幕外面。 */
    var na = (va == null || !isFinite(va)), nb = (vb == null || !isFinite(vb));
    if (na && nb) return 0;
    if (na) return 1;
    if (nb) return -1;
    return (va - vb) * d;
  });
}

function setSort(k){
  if (!k) return;
  if (SORT.k === k) SORT.d = -SORT.d;
  else SORT = { k: k, d: (k === 'c' || k === 'n') ? 1 : -1 };
  syncSortUi();
  renderList();
}

function syncSortUi(){
  var ths = document.querySelectorAll('th[data-sk]');
  for (var i = 0; i < ths.length; i++){
    var t = ths[i], on = t.getAttribute('data-sk') === SORT.k;
    t.classList.toggle('son', on);
    t.classList.toggle('asc', on && SORT.d === 1);
    t.classList.toggle('desc', on && SORT.d === -1);
  }
}

function renderList(){
  syncSortUi();               // 表头箭头跟着 SORT 走，任何一次重绘都对得上
  var arr = DATA;
  var stMode = (g === 'state');
  if (IXF){
    /* 展开单个指数：列出该指数在**当前快照**里的全部成员，标出哪只是代表。
       国家队视图只展开名单内成员——徽章上的 ×N 就是按名单内只数画的，
       多展开外面的人会让「写着 ×4、点开 30 行」。 */
    var all = arr.filter(function(x){
      return x.ix === IXF && (!stMode || STATE_SET[x.c]);
    });
    arr = sortRows(all);
    var keepExp = (stMode ? ST_KEEP : KEEP)[IXF];
    var body0 = document.getElementById('listBody');
    body0.innerHTML = arr.length
      ? arr.map(function(x){
          return '<tr class="hr' + (keepExp === x.c ? ' rep' : '') + '" data-c="'+x.c+'">'
            + rowHtml(x, false, stMode) + '</tr>';
        }).join('')
      : '<tr><td colspan="12" class="empty">该指数今天没有行情</td></tr>';
    document.getElementById('listN').textContent =
      '「' + IXF + '」' + (stMode ? '国家队名单内 ' : '') + arr.length + ' 只';
    stampN('listN', DATA_TS, 'snap');
    return;
  }
  /* 「国家队」是一个独立维度，不和宽基/跨境/行业主题叠加：名单里全是宽基，
     两个条件一叠只剩宽基那部分，反而看不出名单本身有没有漏。
     同指数去重在国家队里也做，但只在名单内部另起一套（ST_GRP / ST_KEEP）：
     去重后留名单内成交额最大的那只，×N 只数、展开、申赎合计、份额弹窗
     都只算名单内这几只；开关状态和普通视图分开记（DEDUP_MEM）。 */
  var stateLive = 0;
  if (stMode){
    arr = arr.filter(function(x){ return STATE_SET[x.c]; });
    /* 记在 kw 过滤之前：名单里「今天有行情」是 17 只还是 15 只，与用户搜了什么
       无关。用过滤后的数量去算会得出「搜 510300 之后有 16 只没行情」。 */
    stateLive = arr.length;
  } else if (g !== 'all'){
    arr = arr.filter(function(x){ return x.g === g; });
  }
  if (kw){
    var k2 = kw.toLowerCase();
    arr = arr.filter(function(x){
      return x.c.indexOf(k2) >= 0 || x.n.toLowerCase().indexOf(k2) >= 0;
    });
  }
  /* 去重开关开着就一律生效，搜索也不例外。
     原先这里写了 !kw：搜索时跳过去重，理由是「搜 300 就是想看所有 300ETF」。
     但标签一直亮着、数字也还写着 527，搜「科创50」出来 20 行同指数 ETF——
     看起来就是「开了去重却没生效」。要看同指数全部成员，点名称后的 ×N 就展开
     （这个入口本来就有），不需要让搜索单独绕过开关。
     两个例外：
       ① 搜 6 位代码＝找具体一只产品。它可能不是本组代表（比如 588000 的成交额
          排在 588080 后面），去重会把它藏掉，变成「搜代码查无此基」；
       ② 去重后一条不剩（搜的是某只非代表的部分代码）→ 退回不去重，别给空表。 */
  var matchedAll = arr.length;
  if (DEDUP && !/^\d{6}$/.test(kw)){
    var reps = arr.filter(function(x){ return stMode ? stIsRep(x) : isRep(x); });
    if (reps.length) arr = reps;
  }
  var dedupHid = matchedAll - arr.length;
  arr = sortRows(arr);
  var matched = arr.length;
  arr = arr.slice(0, limit);

  var body = document.getElementById('listBody');
  if (!arr.length){
    body.innerHTML = '<tr><td colspan="12" class="empty">没有匹配结果</td></tr>';
  } else {
    var buf = [];
    for (var i=0;i<arr.length;i++)
      buf.push('<tr class="hr" data-c="'+arr[i].c+'">'+rowHtml(arr[i], false, stMode)+'</tr>');
    body.innerHTML = buf.join('');
  }
  /* 名单是半年报的快照，而行情是今天的。两个数必须分开说：名单 17 只，今天
     有行情的可能只有 15 只（停牌、清盘、代码合并），混成一个「可用 15 只」
     会让人以为名单本身缺了两只。去重后还剩几行也单独写出来。 */
  var listNEl = document.getElementById('listN');
  if (stMode){
    var stTxt = '名单 ' + STATE_HOLD.list.length + ' 只 · 有行情 ' + stateLive + ' 只';
    if (kw) stTxt += ' · 筛出 ' + matchedAll + ' 只';
    if (dedupHid > 0) stTxt += ' · 同指数去重后 ' + matched + ' 只（隐藏 ' + dedupHid + ' 只）';
    listNEl.textContent = stTxt;
  } else {
    /* 搜索时把「同指数隐藏了几只」写出来：只显示 1 行、却一句不解释，
       用户只会以为去重又没生效（或以为搜索坏了）。点 ×N 就能展开。 */
    listNEl.textContent = (kw && dedupHid > 0)
      ? ('显示 ' + arr.length + ' / 匹配 ' + matchedAll + ' 只 · 同指数去重隐藏 ' + dedupHid + ' 只')
      : ('显示 ' + arr.length + ' / 可用 ' + matched + ' 只');
  }
  stampN('listN', DATA_TS, 'snap');
  renderStateHint(stateLive);
}

/* 选中国家队时，在筛选栏和表格之间插一行说明。名单是半年前的定期报告，
   页面不写报告期就是在暗示「这是实时持仓」——那是这类数据最常见的误读。 */
function renderStateHint(live){
  var el = document.getElementById('stateHint');
  if (!el) return;
  if (g !== 'state'){ el.hidden = true; el.innerHTML = ''; return; }
  var miss = STATE_HOLD.list.length - live;
  el.hidden = false;
  /* 报告期 + 为什么停在那个报告期，两件事必须同时出现。只写「2025 年报」会被
     当成偷懒没更新；写了新规，读者才知道是披露口径改了，不是我们没跟。 */
  el.innerHTML = '<b>' + STATE_HOLD.src + '</b>'
    + '<span>共 ' + STATE_HOLD.list.length + ' 只'
    + (miss > 0 ? '，今天没行情 ' + miss + ' 只（停牌/合并/清盘）' : '') + '</span>'
    + '<button type="button" class="stsum" id="stSum" data-stsum="1"></button>'
    + '<span>' + (STATE_HOLD.note || '') + '</span>';
  stSumPaint();
}

/* 国家队名单昨日的合计净申赎（亿元）：名单内每只有值就加，和弹窗里那条逐日
   合计序列同口径（不看去重开关、筛选或搜索——说明条写的是「这份名单整体」）。
   只算名单成员，不混入名单外同指数 ETF。返回 n = 实际参与只数，缺数据的跳过。 */
function stSumInfo(){
  var s = 0, n = 0, l = STATE_HOLD.list;
  for (var i = 0; i < l.length; i++){
    var f = SH_F[l[i][0]];
    if (f == null || !isFinite(f)) continue;
    s += f; n++;
  }
  return { s: Math.round(s * 100) / 100, n: n };
}

/* 说明条里那枚 chip 的文字。份额数据还没到（首屏）时只写「…」，到了由 shRepaint
   再调一次；按钮本身在 data-stsum 的点击委托里打开弹窗，这里不绑事件。 */
function stSumPaint(){
  var b = document.getElementById('stSum');
  if (!b) return;
  var inf = stSumInfo();
  var d = SH_D ? SH_D.slice(5) : '';
  if (!inf.n){
    b.innerHTML = '合计申赎 …';
    b.title = '国家队名单 ' + STATE_HOLD.list.length + ' 只昨日净申赎合计（亿元）；点开看每日柱状图和历史累计';
    return;
  }
  var cls = inf.s > 0 ? 'up' : (inf.s < 0 ? 'down' : '');
  b.innerHTML = '合计申赎 <b class="' + cls + '">' + shNum(inf.s) + '</b> 亿'
    + (d ? ' <i>' + esc(d) + '</i>' : '');
  b.title = '国家队名单 ' + inf.n + ' 只' + (d ? '（' + SH_D + '）' : '')
    + '净申赎合计 ' + shNum(inf.s) + ' 亿 · 不随筛选/去重变化 · 点开看每日柱状图与历史累计';
}

/* ================= 急涨急跌 =================
   为什么自己算，不用现成的涨速字段：
   - 东财 f22 就是涨速，但 push2 / push2his 这条线在沙箱和 Worker 两侧都是
     TLS 握手完成后空响应，整条链路不可用（见 README 的分时一节）；
   - 新浪排行接口 sort=speed 不生效——传 changepercent 能正确排序，传 speed
     返回的还是代码序，说明它根本不认这个字段。
   所以回到最原始的口径：拿分钟线，自己回溯。

   为什么池子只有 40 只：
   涨速要逐只拉分时，一只一个子请求。Cloudflare 免费计划每请求上限 50 个，
   服务端截到 48，前端主动取 40 留余量。按成交额取，是因为涨速榜的意义是
   「有机会下手的标的在动」——成交额小的票就算 3 分钟拉 3%，也成交不了。
   同指数去重照旧：三只 A500 一起涨，占三个坑没有任何信息量。
*/

var SPD = { rows: [], w: 3, volOnly: false, ts: 0, ms: 0, ask: 0, err: '', loading: false };
var SPD_POOL_MAX = 40;
var SPD_VOL_HOT = 1.5;         // 量比到这个倍数算「放量」
var SPD_SHOW = 5;              // 每边显示几只
/* 现金管理类日内振幅常年 0.0x%，挤进榜只会稀释信号。group() 已经把它们
   归到 money/bond，这里再按名称兜一道——有些短融 ETF 名称不带「货币」二字，
   被分到了 industry，漏进池子就会一直霸占榜首（实测 551550、511150 都这样）。
   「现金」要排除「现金流」：那是因子策略，日内波动正常，不该被挡。 */
var SPD_SKIP = /短融|货币|日利|添益|现金(?!流)|理财|保证金|快线/;

function spdPool(){
  if (!DATA.length) return [];
  var out = [], seen = {}, i, c, it;
  function push(code){
    if (seen[code] || out.length >= SPD_POOL_MAX) return;
    seen[code] = 1; out.push(code);
  }
  function usable(x){
    return x && x.amt > 0 && x.g !== 'bond' && x.g !== 'money' && !SPD_SKIP.test(x.n);
  }

  /* 自选优先。盯盘时最先想知道的是自己手里那几只有没有突然动起来，
     而它们大半不在成交额前 40（比如一只 8 亿的行业 ETF）。
     用户主动加的债券/货币类仍然剔掉——那类涨速恒为 0.00%，占位没意义。 */
  for (i = 0; i < watch.length; i++){
    c = watch[i];
    it = findItem(c);
    // 快照里查不到（新上市、停牌）也照样试一次，服务端拿不到会滤掉
    if (it ? usable(it) : true) push(c);
  }

  var arr = [];
  for (i = 0; i < DATA.length; i++) if (usable(DATA[i])) arr.push(DATA[i]);
  // KEEP 表要等指数映射加载完才有；没加载时 !KEEP[ix] 为真，等于不去重，
  // 比「把同指数的票全藏掉」安全
  if (DEDUP){
    arr = arr.filter(function(x){ return !x.ix || !KEEP[x.ix] || KEEP[x.ix] === x.c; });
  }
  arr.sort(function(a, b){ return b.amt - a.amt; });
  for (i = 0; i < arr.length; i++) push(arr[i].c);
  return out;
}

function spdFetch(force){
  var pool = spdPool();
  if (!pool.length){
    // 池子是从全市场快照里挑的。快照没到（或挂了）就一直「读取中」，
    // 那块地方看起来像卡死，得说清楚卡在哪一步
    if (!DATA.length && !SPD.err){
      SPD.err = '全市场快照还没到，涨速榜要等它先选出活跃池';
      renderSpeed();
    }
    return;
  }
  if (SPD.loading) return;
  SPD.loading = true;
  var url = '/api/speed?codes=' + pool.join(',') + (force ? '&f=' + Date.now() : '');
  fetch(url).then(function(r){ return r.json(); }).then(function(j){
    SPD.loading = false;
    if (!j || !j.ok){ SPD.err = (j && j.error) || '读取失败'; renderSpeed(); return; }
    SPD.rows = j.rows || [];
    SPD.err = '';
    SPD.ts = Date.now();
    SPD.ms = j.ms || 0;
    SPD.ask = j.ask || 0;
    renderSpeed();
  }).catch(function(e){
    SPD.loading = false;
    SPD.err = '网络错误：' + (e.message || e);
    renderSpeed();
  });
}

/* 最后一根停在 15:00 就是收完了。盘中 14:59:xx 时最后一根还是 14:59，
   所以这个判据不会提前把运行中的行情判成收盘。 */
function spdClosed(){
  return !!(SPD.rows.length && SPD.rows[0].t >= '15:00');
}

function spdPct(v){
  if (v == null || !isFinite(v)) return '-';
  // 一律两位：混着 0.15% 和 0.082% 排一列，眼睛没法比大小
  return (v > 0 ? '+' : '') + v.toFixed(2) + '%';
}

/* 服务端给的 pv 是相对**今开**的百分比（0 = 今开）。但行情软件的 0 轴是**昨收**，
   两者在跳空日会彻底背离：588000 低开 4.6%，全天都在昨收下方运行，按今开算却是
   一路上扬 +2.2%——迷你线画出来像在涨，左边数字却是绿的，和分时图对照就是「对不上」。

   这里换算到昨收基准，让迷你线、涨跌幅、分时图三者同向。不需要额外请求：服务端
   给的最后一点 pv_last 对应现价 price，于是今开 = price / (1 + pv_last/100)，
   再套一遍就得到相对昨收的百分比。用快照的 price/prev 而不是 chg 字段，
   因为 chg 只有两位小数，低价品种会带来 0.01% 级别的抖动。 */
function toPrevBase(pv, price, prev){
  if (!pv || pv.length < 3 || !(price > 0) || !(prev > 0)) return pv;
  var lastPct = pv[pv.length - 1];
  if (!isFinite(lastPct)) return pv;
  var open = price / (1 + lastPct / 100);
  if (!(open > 0)) return pv;
  var k = open / prev, out = [], i;
  for (i = 0; i < pv.length; i++) out.push(+((k * (1 + pv[i] / 100) - 1) * 100).toFixed(2));
  return out;
}

/* 迷你线：横轴是当日 9:30 至今的完整分时，与「涨速」的窗口不是一回事，所以颜色
   按全天方向给、形状按全天给——「上午冲高、午后一路阴跌、最后两分钟拉起来」这种
   形态，只有拉长到全天才看得见。颜色硬编码是因为 SVG 的 stroke 属性不吃 CSS 变量
   （--up/--down 改主题时这里要跟着改）。

   纵向尺度是这一栏最容易画错的地方。原先每行按自己的 min/max 拉满，结果
   0.18% 的横盘和 0.45% 的急拉画出来一样高、一样陡——一列全是同形状的锯齿，
   看起来「比例很怪」，而且丢掉了「动得多不多」这个信息。
   现在：
   - 中线 = 昨收，虚线画出来当基准，和分时图的 0 轴是同一根线；
   - 全池共用一把尺子（spdScale），幅度按同一比例换算，行与行之间可比；
   - 超尺的顶到边，短的自然就矮——10 只里谁走得最远一眼能排出来。 */
function spdSpark(vals, up, sc){
  // vals 是相对昨收的百分比：0 就是昨收，中线画在那儿
  if (!vals || vals.length < 3) return '<span class="spk"></span>';
  var w = 88, h = 24, pad = 3, i;
  // sc 是全池统一幅度（百分比），缺省 0.8% 不至于把线画成一条直杠
  var rng = sc > 0 ? sc : 0.8;
  var mid = h / 2, half = mid - pad, d = '';
  for (i = 0; i < vals.length; i++){
    var x = pad + (i / (vals.length - 1)) * (w - pad * 2);
    var y = mid - (vals[i] / rng) * half;
    if (y < pad) y = pad;
    if (y > h - pad) y = h - pad;
    d += (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
  }
  // 2px 虚线基准线：没有它，「线偏上还是偏下」就没有参照，读起来还是怪
  return '<svg class="spk" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">'
    + '<line x1="' + pad + '" y1="' + mid + '" x2="' + (w - pad) + '" y2="' + mid
    + '" stroke="#bfc8d4" stroke-width="1" stroke-dasharray="2.5 2.5"/>'
    + '<path d="' + d + '" fill="none" stroke="' + (up ? '#d93a3a' : '#0e9a61')
    + '" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/></svg>';
}

/* 全池共用一把纵向尺子：取每只「当日相对昨收最大偏离（%）」的 65 分位。
   0.15% 是下限（那种一根直线的心电图没必要占满），5% 是上限（有一只暴涨
   时不至于把其余 39 只全压成直线）。分位从 75 降到 65 是配合全天窗口调的：
   20 分钟窗口里大家的振幅都在 0.3%~0.5%，75 分位正好把线铺满；拉到全天之后
   振幅差得远（题材 ETF 3%、宽基 0.8%），75 分位会把大半的线压成矮墩墩一条，
   降到 65 让多数线用掉六七成高度，代价是四分之一的线会顶到框边——顶边本身
   也是信息（「这只今天动得比同类猛」）。

   上限从 3% 放到 5%：基准换成昨收之后，跳空日的幅度不再被今开吃掉，
   低开高走的那几只 max|pv| 能到 5%~7%，卡在 3% 会让一整列全顶边。 */
function spdScale(rows){
  var a = [], i, j, pv, m, dv;
  for (i = 0; i < rows.length; i++){
    pv = rows[i].pvn || rows[i].pv;
    if (!pv || pv.length < 3) continue;
    m = 0;
    for (j = 0; j < pv.length; j++){
      dv = Math.abs(pv[j]);
      if (dv > m) m = dv;
    }
    if (m > 0) a.push(m);
  }
  if (!a.length) return 0.8;
  a.sort(function(x, y){ return x - y; });
  var q = a[Math.min(a.length - 1, Math.floor(a.length * 0.65))];
  return Math.min(5, Math.max(0.3, q));
}

function renderSpeed(){
  var box = document.getElementById('spdGrid');
  var note = document.getElementById('spdNote');
  var nEl = document.getElementById('spdN');
  if (!box) return;

  if (SPD.err){
    box.innerHTML = '<div class="empty">' + SPD.err + '</div>';
    if (note) note.textContent = '';
    if (nEl) nEl.textContent = '';
    return;
  }
  if (!SPD.rows.length){
    box.innerHTML = '<div class="empty">还没有数据</div>';
    return;
  }

  var kR = SPD.w === 5 ? 'r5' : 'r3';
  var kQ = SPD.w === 5 ? 'q5' : 'q3';
  var up = [], dn = [], i, r, v, q;
  for (i = 0; i < SPD.rows.length; i++){
    r = SPD.rows[i];
    v = r[kR];
    if (v == null || !isFinite(v)) continue;
    q = r[kQ];
    if (SPD.volOnly && !(q >= SPD_VOL_HOT)) continue;
    (v >= 0 ? up : dn).push({ r: r, v: v, q: q });
  }
  up.sort(function(a, b){ return b.v - a.v; });
  dn.sort(function(a, b){ return a.v - b.v; });

  /* 先把 pv 从「相对今开」换算到「相对昨收」——迷你线和分时图的 0 轴必须是同一根，
     否则跳空日会出现「线在涨、数字在跌」。换算要用快照里的现价和昨收，缺任一只
     就退回今开基准（线照样能画，只是那一行的 0 轴和别的行不是一个意思）。 */
  var it0;
  for (i = 0; i < SPD.rows.length; i++){
    it0 = findItem(SPD.rows[i].c);
    SPD.rows[i].pvn = (it0 && it0.p > 0 && it0.pc > 0)
      ? toPrevBase(SPD.rows[i].pv, it0.p, it0.pc)
      : SPD.rows[i].pv;
  }

  // 尺子按整个池子算，不按这两栏算：左右两栏、切换 3/5 分钟都得同一把尺，
  // 否则「急涨第一名」和「急跌第一名」的波形幅度没法放在一起看
  var SC = spdScale(SPD.rows);

  function rowHtmlOf(o){
    var x = o.r, it = findItem(x.c);
    var nm = it ? it.n : x.c;
    var hot = o.q >= SPD_VOL_HOT;
    /* 线的颜色跟全天方向走（相对昨收），不跟 3 分钟涨速走：否则跳空低开的日子
       会出现「绿线一路向上」这种自相矛盾的图形。左边数字仍是涨速、仍按涨速
       配色——那才是这一栏排序的依据，「急跌但今天还涨着」本身就是有用的信息。 */
    var pvx = x.pvn || x.pv;
    var dayUp = pvx && pvx.length ? pvx[pvx.length - 1] >= 0 : true;
    // sp 和标称窗口差得多就标 ~：可能是数据缺口把基准推远了（尾盘 14:56
    // 直接跳 15:00，3 分钟实际跨了 4 分钟），也可能是午后刚开盘窗口还没走满
    var far = Math.abs(x.sp - SPD.w) >= 2;
    return '<div class="spdrow" data-c="' + x.c + '">'
      + '<div class="spdnm" title="' + nm + '  ' + x.c + '">'
        + '<span class="nmx">' + nm + '</span><em>' + x.c + '</em></div>'
      + spdSpark(pvx, dayUp, SC)
      + '<div class="spdv" style="color:' + (o.v >= 0 ? 'var(--up)' : 'var(--down)') + '">'
        + (far ? '~' : '') + spdPct(o.v) + '</div>'
      + '<div class="spdq' + (hot ? ' hot' : '') + '" title="量比：最近 ' + SPD.w
        + ' 分钟每分钟成交量 ÷ 此前 30 分钟每分钟成交量">'
        + (o.q > 0 ? o.q.toFixed(1) + '×' : '-') + '</div>'
      + '</div>';
  }

  function colHtmlOf(list, dir){
    var buf = [], n = Math.min(list.length, SPD_SHOW);
    for (var j = 0; j < n; j++) buf.push(rowHtmlOf(list[j]));
    if (!n) buf.push('<div class="spdnone">'
      + (SPD.volOnly ? '没有量比 ≥ ' + SPD_VOL_HOT + ' 倍的标的' : '暂无数据') + '</div>');
    return '<div class="spdcol">'
      + '<div class="spdch"><b class="' + (dir > 0 ? 'up' : 'dn') + '">'
      + (dir > 0 ? '急涨 ↑' : '急跌 ↓') + '</b><span>'
      + list.length + ' 只' + (list.length > n ? '，显示前 ' + n : '') + '</span></div>'
      + buf.join('') + '</div>';
  }

  box.innerHTML = colHtmlOf(up, 1) + colHtmlOf(dn, -1);

  // 「截至」取分时最后一根的时间，不取本地时钟：前者能显示「15:00」，
  // 后者永远显示「刚刚」，就分不出这是不是实时行情
  var t = SPD.rows[0].t || '';
  if (nEl){
    // 手机上这一行会把「急涨急跌」标题挤到第二行，所以只留最要紧的两个数
    nEl.textContent = '有效 ' + SPD.rows.length + ' 只 · 扫描 ' + SPD.ask + ' 只';
    nEl.title = SPD.ms ? ('本次扫描耗时 ' + SPD.ms + 'ms') : '';
    stampN('spdN', t || null, 'live');
  }
  if (note){
    // 「收盘了没有」按分时最后一根判断，不能复用 isOpen()——那个函数为了
    // 让收盘后的快照继续刷新，一直算到 16:10，拿它当收盘标志会晚一个多小时
    note.innerHTML = '池子 = 自选 + 当日成交额靠前的 ETF，同指数只留一只。'
      + '量比 = 最近 ' + SPD.w + ' 分钟每分钟量 ÷ 此前 30 分钟每分钟量，'
      + '到 <b>' + SPD_VOL_HOT + '×</b> 标黄。收盘集合竞价那根按 4 分钟折算，'
      + '否则尾盘会凭空多出十倍放量。'
      + '小走势线是<b>当日 9:30 至今</b>的分时，虚线是<b>昨收</b>，和分时图同一根 0 轴——'
      + '线在虚线上方就是全天还在涨，颜色也按这条线的方向给（数字仍是 ' + SPD.w + ' 分钟涨速，两者可以不同向）。'
      + (spdClosed() ? '<br>已收盘：这里是<b>今天最后几分钟</b>的涨速，明天 9:30 才重新走动。' : '');
  }
}

Array.prototype.forEach.call(document.querySelectorAll('#spdTabs .mtab[data-w]'), function(t){
  t.onclick = function(){
    var w = +t.getAttribute('data-w');
    if (w === SPD.w) return;
    SPD.w = w;
    Array.prototype.forEach.call(document.querySelectorAll('#spdTabs .mtab[data-w]'), function(x){
      x.classList.toggle('on', x === t);
    });
    renderSpeed();
  };
});
(function(){
  var vol = document.getElementById('spdVol');
  if (!vol) return;
  vol.onclick = function(){
    SPD.volOnly = !SPD.volOnly;
    vol.classList.toggle('on', SPD.volOnly);
    renderSpeed();
  };
})();
(function(){
  var b = document.getElementById('btnSpd');
  if (b) b.onclick = function(){ spdFetch(true); };
  var g = document.getElementById('spdGrid');
  if (g) g.addEventListener('click', function(e){
    var row = e.target.closest ? e.target.closest('.spdrow[data-c]') : null;
    if (!row) return;
    var c = row.getAttribute('data-c');
    var it = findItem(c);
    openHist(c, it ? it.n : c);
  });
})();

/* ================= 历史 K 线面板 =================
   数据来自 R2 上的精简二进制（近 500 天 × 17 字段），Worker 只做透传。
   为什么不在 Worker 里解 Parquet：单只 2.27MB / 165 列，光 zstd 解压
   就要几百毫秒，免费版只有 10ms CPU。所以解析全部放在这里。

   画图用原生 canvas，不引图表库——一个 K 线面板带 3 个子图，
   引库要多 100KB+，还得跟着库的版本走。 */

var HC = {
  up:'#d93a3a', dn:'#0e9a61', ma20:'#d68910', ma60:'#4c8dff',
  grid:'#e9ecf1', axis:'#939aa7', cross:'#8b93a1', vol:'#dfe4ec', rsi:'#7c5cd6',
  boll:'#98a3b5', panel:'#ffffff', text:'#2b303a'
};
/* canvas 的 fillStyle 是「画的那一刻取一次」的值，跟 CSS 变量没有绑定关系。
   所以切主题必须重画，而重画前要先把这套色换成新主题的——不然深色底上
   继续用 #e9ecf1 的网格线和 #939aa7 的坐标字，等于什么都看不见。 */
function hcTheme(){
  var dark = document.documentElement.getAttribute('data-theme') === 'dark';
  if (dark) {
    HC.up='#e4636a'; HC.dn='#34bf8d'; HC.ma20='#d9a441'; HC.ma60='#6f9fff';
    HC.grid='#282d37'; HC.axis='#7e8798'; HC.cross='#5c6675'; HC.vol='#2b303a';
    HC.rsi='#a78bfa'; HC.boll='#8b95a8'; HC.panel='#1c1f26'; HC.text='#d7dce5';
  } else {
    HC.up='#d93a3a'; HC.dn='#0e9a61'; HC.ma20='#d68910'; HC.ma60='#4c8dff';
    HC.grid='#e9ecf1'; HC.axis='#939aa7'; HC.cross='#8b93a1'; HC.vol='#dfe4ec';
    HC.panel='#ffffff'; HC.text='#2b303a';
    HC.rsi='#7c5cd6'; HC.boll='#98a3b5';
  }
}

var H = {
  code:'', name:'', d:null, range:250, hover:-1, ok:false, adj:true,
  /* 复权视图缓存：hBarView 按 (d, adj) 惰性重建，避免每帧重算 4 条 OHLC */
  _v:null, _vD:null, _vAdj:null,
  sub:'rsi', ov:{ ma:true, boll:false },
  cv:null, ctx:null, off:null, octx:null,
  W:0, Ht:0, dpr:1, geo:null,
  mode:'min', m:null, mgeo:null, holdAll:false, hj:null,
  /* 视图层：'etf' 是常规弹窗；'stk' 是从成分行钻进去的个股视图，
     back 里存着「从哪只 ETF、哪个 tab、滚到哪」——返回要一模一样地还原 */
  view:'etf', stk:null, back:null
};
/* 默认分时：点开一只标的，第一反应是「今天怎么了」，而不是「过去一年怎么样」。
   用户手动切过就记住——K 线是深度分析时才会进的门。 */
try {
  var _hmode = localStorage.getItem('etf_hmode');
  if (_hmode === 'k' || _hmode === 'min' || _hmode === 'hold' || _hmode === 'val') H.mode = _hmode;
  /* 口径也记住：习惯看真实成交价的人不用每次点开都切一遍 */
  if (localStorage.getItem('etf_hadj') === '0') H.adj = false;
} catch (e) { /* 隐私模式下 localStorage 会抛 */ }

/* TypedArray 要求 byteOffset 是元素大小的整数倍，而 JSON header 长度不固定。
   新版本写入时补过 4 字节对齐，旧文件没有——这里两条路都走。
   未对齐时 slice 一段出来：slice 返回的 ArrayBuffer 从 0 起，偏移归零。 */
function hView(buf, base, n, Type){
  if (base % 4 === 0) return new Type(buf, base, n);
  return new Type(buf.slice(base, base + n * 4), 0, n);
}

function parseHist(buf){
  var v = new DataView(buf);
  if (v.getUint32(0, false) !== 0x45544831) throw new Error('不是 ETH1 格式');
  var hl = v.getUint32(4, true);
  var hdr = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hl)));
  var n = hdr.n, cols = hdr.cols, base = 8 + hl;
  var dates = hView(buf, base, n, Int32Array);
  base += 4 * n;
  var col = {};
  for (var i = 0; i < cols.length; i++){
    col[cols[i]] = hView(buf, base, n, Float32Array);
    base += 4 * n;
  }
  return { code:hdr.code, n:n, dates:dates, col:col, cols:cols };
}

function fnum(v, d){
  if (v == null || !isFinite(v)) return '-';
  return Number(v).toFixed(d == null ? 3 : d);
}

/* 涨跌一律以「前一交易日收盘」为基准——这是行情软件的通行口径，也是「今天涨没涨」
   的语义。以开盘价为基准算出来的是「日内振幅方向」：跳空低开再收回一半，
   会显示成上涨、还标红，跟账户里的盈亏正好相反。
   159108 就是一个现成的例子：2026-11-06 前收 0.894、开 0.850、收 0.866，
   实际 -3.13%，按开盘算却成了 +1.88%。 */
function hChgPct(c, i){
  var cl = c.close, op = c.open;
  if (!isFinite(cl[i])) return NaN;
  if (i > 0 && isFinite(cl[i - 1]) && cl[i - 1] > 0) return (cl[i] / cl[i - 1] - 1) * 100;
  if (isFinite(op[i]) && op[i] > 0) return (cl[i] / op[i] - 1) * 100;   // 首根没有前收
  return NaN;
}

/* ================= 当日补丁：把今天接成最后一根 K 线 =================
   .bin 由 Actions 每天 16:35 生成，盘中打开时最后一根永远是昨天——
   盯盘最需要看的「今天」反而没有，副图指标也停在昨天。
   这里把实时快照接成最后一根，指标从完整序列重算到该点。

   算法必须与 alpha/indicators.py 严格对齐，否则接出来的今天会和
   明天 Actions 跑完的值对不上，图上看起来就是最后一根莫名跳一下：
     · EMA：pandas ewm(adjust=False)，alpha = 2/(n+1)，首个有效值即起点
     · RSI / ATR：Wilder 平滑，alpha = 1/n
     · 布林带：样本标准差（ddof=1），与 pandas rolling.std() 默认一致
     · 均线/量比/波动率：rolling 窗口，min_periods = 窗口长度
*/

function hMeanEnd(a, end, n){
  var from = end - n + 1;
  if (from < 0) return NaN;
  var s = 0;
  for (var i = from; i <= end; i++){
    if (!isFinite(a[i])) return NaN;   // min_periods=n：窗口内有一个 NaN 就整体 NaN
    s += a[i];
  }
  return s / n;
}

function hStdEnd(a, end, n){
  var m = hMeanEnd(a, end, n);
  if (!isFinite(m)) return NaN;
  var s = 0, from = end - n + 1;
  for (var i = from; i <= end; i++){ var d = a[i] - m; s += d * d; }
  return Math.sqrt(s / (n - 1));
}

/* adjust=False 的 EMA 全序列。NaN 位置沿用前值，与 pandas 行为一致。 */
function hEmaArr(a, n){
  var al = 2 / (n + 1), e = NaN, out = new Float64Array(a.length);
  for (var i = 0; i < a.length; i++){
    var v = a[i];
    if (isFinite(v)) e = isFinite(e) ? al * v + (1 - al) * e : v;
    out[i] = e;
  }
  return out;
}

/* Wilder 平滑的末值（alpha = 1/n）。RSI 的 up/dn 两路、ATR 的 TR 都用它。 */
function hWilderLast(a, n){
  var al = 1 / n, e = NaN;
  for (var i = 0; i < a.length; i++){
    var v = a[i];
    if (!isFinite(v)) continue;
    e = isFinite(e) ? al * v + (1 - al) * e : v;
  }
  return e;
}

function hCalcLast(d, it){
  var n = d.n, N = n + 1, i, p = it.p;
  var C = new Float64Array(N), Hh = new Float64Array(N),
      Ll = new Float64Array(N), V = new Float64Array(N);
  /* 指标按复权价算：ETF 的 close 是原始价，折算日那根 -66% 的假跳空
     会把 MA/RSI/ATR 全部带偏，也会和 bin 里已有的复权口径指标接不上。 */
  var ar0 = d.col.adj_ratio;
  for (i = 0; i < n; i++){
    var k0 = (ar0 && isFinite(ar0[i]) && ar0[i] > 0) ? ar0[i] : 1;
    C[i] = d.col.close[i] * k0; Hh[i] = d.col.high[i] * k0;
    Ll[i] = d.col.low[i] * k0;  V[i] = d.col.volume[i];
  }
  C[n] = p;
  Hh[n] = (it.hi > 0) ? it.hi : p;
  Ll[n] = (it.lo > 0) ? it.lo : p;

  /* 成交额/均价近似成交量。东财的 f5 是「手」、新浪的 volume 是「份」，
     两个源单位不一致，直接用会让柱子差 100 倍；成交额两边都是元，
     除一个当日均价就统一到「份」，误差 0.2% 以内。 */
  var vwap = (it.hi > 0 && it.lo > 0) ? (it.hi + it.lo + p) / 3 : p;
  V[n] = (it.amt > 0 && vwap > 0) ? it.amt / vwap : NaN;

  var row = {
    open: (it.op > 0) ? it.op : p, high: Hh[n], low: Ll[n], close: p,
    volume: V[n], amount: it.amt, adj_ratio: 1,
  };

  row.ma20 = hMeanEnd(C, n, 20);
  row.ma60 = hMeanEnd(C, n, 60);

  var sd = hStdEnd(C, n, 20);
  row.boll_up = isFinite(sd) ? row.ma20 + 2 * sd : NaN;
  row.boll_low = isFinite(sd) ? row.ma20 - 2 * sd : NaN;

  // RSI14：pandas 的 diff 首行是 NaN，所以从 1 开始
  var up = new Float64Array(N), dn = new Float64Array(N);
  for (i = 1; i < N; i++){
    var df = C[i] - C[i - 1];
    up[i] = df > 0 ? df : 0;
    dn[i] = df < 0 ? -df : 0;
  }
  var au = hWilderLast(up, 14), ad = hWilderLast(dn, 14);
  row.rsi14 = (au + ad > 0) ? 100 * au / (au + ad) : NaN;

  // MACD：DIF = EMA12 − EMA26，DEA = EMA9(DIF)，柱 = 2×(DIF−DEA)（国内惯例）
  var e12 = hEmaArr(C, 12), e26 = hEmaArr(C, 26);
  var dif = new Float64Array(N);
  for (i = 0; i < N; i++) dif[i] = e12[i] - e26[i];
  var dea = hEmaArr(dif, 9);
  row.macd_dif = dif[n];
  row.macd_dea = dea[n];

  // ATR14
  var tr = new Float64Array(N);
  for (i = 0; i < N; i++){
    tr[i] = Hh[i] - Ll[i];
    if (i > 0 && isFinite(C[i - 1])){
      var d1 = Math.abs(Hh[i] - C[i - 1]), d2 = Math.abs(Ll[i] - C[i - 1]);
      if (d1 > tr[i]) tr[i] = d1;
      if (d2 > tr[i]) tr[i] = d2;
    }
  }
  row.atr14 = hWilderLast(tr, 14);

  // 年化历史波动率（%）
  var r = new Float64Array(N);
  for (i = 1; i < N; i++) r[i] = (C[i - 1] > 0) ? C[i] / C[i - 1] - 1 : NaN;
  var rsd = hStdEnd(r, n, 20);
  row.hvol20 = isFinite(rsd) ? 100 * rsd * Math.sqrt(244) : NaN;

  var vm = hMeanEnd(V, n, 5);
  row.vol_ratio5 = (isFinite(vm) && vm > 0) ? V[n] / vm : NaN;

  return row;
}

function hYmd(dt){
  return dt.getFullYear() * 10000 + (dt.getMonth() + 1) * 100 + dt.getDate();
}

function hDayDiff(a, b){
  var da = Date.UTC(Math.floor(a / 10000), Math.floor(a / 100) % 100 - 1, a % 100);
  var db = Date.UTC(Math.floor(b / 10000), Math.floor(b / 100) % 100 - 1, b % 100);
  return Math.round((db - da) / 86400000);
}

/* yyyymmdd → 星期几（0 周日）。走 UTC 算，避免本地时区把日期挪一天。 */
function ymdDow(y){
  if (!y) return 9;
  return new Date(Date.UTC(Math.floor(y / 10000), Math.floor(y / 100) % 100 - 1, y % 100)).getUTCDay();
}

/* 该市场此刻是否在交易时段内（返回当地日期/星期/是否开盘）。
   A 股返回 null，让 hPatchToday 走原来的北京时间逻辑。

   为什么非要有这个判断：港美休市时东财快照里的成交额**还是上一交易日的**，
   不是 0。光看 amt>0 会把「昨天那根」当成今天接上去——图上凭空多一根跟
   昨天一模一样的 K 线，而且日期是今天。 */
function mktNow(tz){
  try {
    var f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(new Date());
    var o = {};
    for (var i = 0; i < f.length; i++) o[f[i].type] = f[i].value;
    return { ymd: +(o.year + o.month + o.day), min: (+o.hour) * 60 + (+o.minute) };
  } catch (e) { return null; }
}
function mktSession(sym){
  var us = /^gb_/.test(sym || ''), hk = /^hk/.test(sym || '');
  if (!us && !hk) return null;
  var t = mktNow(us ? 'America/New_York' : 'Asia/Hong_Kong');
  if (!t) return null;
  var seg = us ? [[570, 960]] : [[570, 720], [780, 960]];
  var open = false;
  for (var i = 0; i < seg.length; i++) if (t.min >= seg[i][0] && t.min < seg[i][1]) open = true;
  var dow = ymdDow(t.ymd);
  return { ymd: t.ymd, dow: dow, open: open && dow !== 0 && dow !== 6 };
}

function hPatchToday(d, it, opt){
  if (!d || !d.n) return null;
  opt = opt || {};
  var dt = new Date(), today = opt.ymd || hYmd(dt);
  var last = d.dates[d.n - 1];
  if (today <= last) return null;                     // 历史里已经有今天
  if (!it || !(it.p > 0) || !(it.amt > 0)) return null; // 未开盘 / 停牌 / 休市
  var dow = (opt.dow != null) ? opt.dow : dt.getDay();
  if (dow === 0 || dow === 6) return null;            // 周末兜底（休市时成交额为 0 已挡住）
  if (hDayDiff(last, today) > 10) return null;        // 数据太久没更新，硬接会留下大段空洞

  var row = hCalcLast(d, it);
  var n = d.n + 1, k;
  var dates = new Int32Array(n);
  dates.set(d.dates, 0);
  dates[n - 1] = today;

  var col = {};
  for (k in d.col){
    var src = d.col[k], a = new Float32Array(n);
    a.set(src, 0);
    var v = row[k];
    a[n - 1] = (v != null && isFinite(v)) ? v : NaN;
    col[k] = a;
  }
  return { code: d.code, n: n, dates: dates, col: col, ext: 1 };
}

/* 今日那根的说明文案。刷新节奏写进文案里，免得看的人猜它到底会不会动。 */function hExtNote(){
  return '最后一根为今日行情（交易时段每 60 秒跟随最新快照重算），'
    + '技术指标已按今日价格重算。';
}

/* 弹窗打开期间跟随行情刷新
   ---------------------------------------------------------------
   原来只在 openHist 里补一次今天，页面每 60 秒刷的是列表和卡片，
   弹窗里那根 K 线就停在打开那一刻——文案却写着「会随实时价跳动」。
   这里基于 H.raw（打开时取到的原始历史）重算，所以刷多少次都只有一根今天：
   每次都是从同一份 500 根重来，不会累积成 502、503 根。

   快照暂时补不上时（东财限流导致缺成交额、或停牌）保持原图不动——
   宁可显示上一次的值，也不要让已经画上的今天忽隐忽现。 */
function hRefresh(){
  var mask = document.getElementById('histMask');
  if (!mask || !mask.classList.contains('on')) return;   // 弹窗没开，白算
  if (!H.raw || !H.code || !H.ok) return;

  var it = findItem(H.code);
  if (!it || !(it.p > 0)) return;

  var ext = hPatchToday(H.raw, it);
  if (!ext && H.ext) return;          // 这一轮补不上，保留上一轮的今日 K 线
  H.d = ext || H.raw;
  H.ext = !!ext;

  var px = document.getElementById('hPx');
  if (px) px.textContent = fnum(it.p, 3);
  var ch = document.getElementById('hChg');
  if (ch){ ch.textContent = fpc(it.chg); ch.className = 'ch ' + cc(it.chg); }

  hDraw();
  hLegend(H.hover);
  var note = hAdjNote();
  if (ext) note = (note ? note + ' ' : '') + hExtNote();
  document.getElementById('hNote').textContent = note;
}

/* ================= 估值分位 =================
   「这只 ETF 现在贵不贵」——K 线只回答「涨了多少」，回答不了这个。
   弹窗里加第四个 tab：它跟踪的那只指数，PE 站在过去 3/5/10 年的什么位置。

   数据来源两条，每条指数只用一个源、不混拼：(1) 中证官网 indexCsiDsPe
   （PE-TTM 总股本口径，476 个里 323 个，11 年日频）；(2) 中证没收录的用
   韭圈儿补缺（第三方自算的整体法 PE-TTM，34 个，近 10 年）。两者口径不同，
   141 只重合指数里 44 只差 >20%，所以弹窗按 meta.src 分别写口径说明。
   目前仍然只有 PE：韭圈儿虽有 PB / 股息率 / ROE 序列（188 只），尚未接入。
   不拿价格分位冒充估值——两者不是一回事。

   分位高的意思只是「比过去贵」，不是「要跌」。这句话必须写在 tab 里：
   估值分位最常见的误用就是当择时信号，2020-2021 年半导体分位 95% 之后还涨了半年。

   曲线的纵轴裁掉最高/最低 1%：一只指数从亏损转盈利时 PE 会冲到几百，
   不裁的话其余十年被压成一条平线，什么形态都看不出来。
*/
var VAL = { req:null, j:null, curve:{}, pts:null, meta:null, hov:-1, wins:null };

/* 分位配色：低=绿(便宜)、高=红(贵)。这里借用涨跌的红绿，但语义不同，
   所以只染数字和指针，不画箭头、不标「涨」「跌」。 */
function vcol(p){
  if (p == null || !isFinite(p)) return 'var(--txt3)';
  return p <= 30 ? '#2f9e63' : (p >= 70 ? '#cf4f4f' : '#b8860b');
}
function vday(k){ return k && k.length === 8 ? k.slice(0, 4) + '-' + k.slice(4, 6) + '-' + k.slice(6) : (k || ''); }
function vmon(k){ return k && k.length === 8 ? k.slice(0, 4) + '-' + k.slice(4, 6) : (k || ''); }

/* 汇总表只取一次（483 个指数 + ETF 反查表，约 110KB）。失败后清掉 req，
   下次点开还能重试——网络抖一下不该让这一晚都看不了估值。 */
function valSummary(){
  if (!VAL.req){
    VAL.req = fetch('/api/idxpe').then(function(r){ return r.json(); }).then(function(j){
      if (!j || !j.items || !j.items.length) throw new Error((j && (j.error || j.code)) || '估值数据未就绪');
      VAL.j = j;
      return j;
    });
    VAL.req.catch(function(){ VAL.req = null; });
  }
  return VAL.req;
}

function loadVal(code){
  var hd = document.getElementById('hValHd');
  var bars = document.getElementById('hValBars');
  var note = document.getElementById('hValNote');
  if (!hd) return;
  hd.textContent = '读取估值…';
  bars.innerHTML = '';
  note.innerHTML = '';
  // 无 PE 的指数不画图，画布必须一起收起来——留着它，弹窗底部会空出 230px
  // 的白色区域，看着像「图没加载出来」
  document.getElementById('valCv').style.display = '';

  valSummary().then(function(j){
    if (H.code !== code || H.mode !== 'val') return;
    var idx = (j.map || {})[code];
    if (!idx){ hd.textContent = '这只 ETF 没有跟踪指数代码'; return; }
    var meta = null;
    for (var i = 0; i < j.items.length; i++) if (j.items[i].c === idx){ meta = j.items[i]; break; }
    var nm = (meta && meta.n) || idx;

    if (!meta || meta.pe == null){
      hd.innerHTML = '<b>' + esc(nm) + '</b> · 无 PE 口径';
      document.getElementById('valCv').style.display = 'none';
      note.innerHTML = '该指数没有可用的市盈率：债券、商品、货币类本来就没有盈利，'
        + '少数境外或新指数中证和韭圈儿都未收录。<b>这里不做替代指标</b>——价格分位和估值分位不是一回事，'
        + '混着给会让人以为「跌得多＝便宜」。';
      return;
    }
    if (VAL.curve[idx]){ renderVal(meta, VAL.curve[idx]); return; }
    fetch('/api/idxpe?code=' + encodeURIComponent(idx)).then(function(r){
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    }).then(function(t){
      var pts = parseValCurve(t);
      VAL.curve[idx] = pts;
      if (H.code !== code || H.mode !== 'val') return;
      renderVal(meta, pts);
    }).catch(function(e){
      if (H.code !== code || H.mode !== 'val') return;
      hd.textContent = '估值曲线读取失败：' + (e.message || e);
    });
  }).catch(function(e){
    if (H.code !== code || H.mode !== 'val') return;
    hd.textContent = '估值数据读取失败：' + (e.message || e);
  });
}

function parseValCurve(t){
  /* 注意这里的 \\n 和 \\t：整份页面是模板字符串，写单反斜杠会被解析成
     真实的换行/制表符嵌进字符串字面量，整段 JS 直接语法错误（实测:白屏）。 */
  var out = [], lines = String(t || '').split('\\n');
  for (var i = 0; i < lines.length; i++){
    var s = lines[i].split('\\t');
    if (s.length < 2) continue;
    var v = parseFloat(s[1]);
    if (!isFinite(v) || v <= 0) continue;
    out.push({ d: s[0], pe: v });
  }
  return out;
}

function renderVal(meta, pts){
  var hd = document.getElementById('hValHd');
  var bars = document.getElementById('hValBars');
  var note = document.getElementById('hValNote');

  var isJq = meta.src === 'jq';
  hd.innerHTML = '<b>' + esc(meta.n) + '</b> '
    + '<span style="font-family:var(--mono);font-size:var(--fs-xs)">' + esc(meta.c) + '</span>'
    + ' · <span class="vsrc" title="' + (isJq ? '韭圈儿（第三方）整体法 PE-TTM，与中证口径不同' : '中证指数官网 PE-TTM 总股本口径') + '">'
    + (isJq ? '韭圈儿源' : '中证源') + '</span>'
    + ' · 当前 PE ' + meta.pe.toFixed(2) + ' · 截至 ' + vday(meta.l);

  var ws = [['3 年', 'p3', 'n3', 730], ['5 年', 'p5', 'n5', 1215], ['10 年', 'p10', 'n10', 2430]];
  var html = '', wins = [];
  for (var i = 0; i < ws.length; i++){
    var lb = ws[i][0], p = meta[ws[i][1]], n = meta[ws[i][2]], need = ws[i][3];
    if (p == null || !isFinite(p)) continue;
    /* 每档分位背后的那一段曲线：悬停时要答「这个 62.7% 是怎么来的」——
       哪一段日子、PE 排过多少人、区间上下沿和中位在哪。只报百分比，
       读者只能接受，没法核对。 */
    var sub = pts.slice(Math.max(0, pts.length - n));
    var vs = [], cnt = 0, j;
    for (j = 0; j < sub.length; j++){
      vs.push(sub[j].pe);
      if (sub[j].pe <= meta.pe) cnt++;
    }
    vs.sort(function(a, b){ return a - b; });
    wins.push({
      lb: lb, p: p, n: n, need: need, cnt: cnt,
      from: sub.length ? sub[0].d : '', to: sub.length ? sub[sub.length - 1].d : '',
      lo: vs.length ? vs[0] : null,
      hi: vs.length ? vs[vs.length - 1] : null,
      mid: vs.length ? vs[Math.floor(vs.length / 2)] : null
    });
    html += '<div class="vbar" data-i="' + (wins.length - 1) + '"><div class="vt"><b>' + lb + '</b>'
      + '<span class="vv" style="color:' + vcol(p) + '">' + p.toFixed(1) + '%</span></div>'
      + '<div class="vs"><i style="left:' + Math.max(0, Math.min(100, p)) + '%"></i></div>'
      + '<div class="vn">样本 ' + n + ' 个交易日'
      + (n < need * 0.9 ? '（成立不足 ' + lb + '，按成立以来）' : '') + '</div></div>';
  }
  VAL.wins = wins;
  bars.innerHTML = html;
  bindValBars();

  if (isJq){
    note.innerHTML = '曲线来自<b>韭圈儿</b>（第三方，基于公开数据计算）的 PE-TTM：整体法，∑成分股市值 / ∑净利润(TTM)，'
      + '亏损股计入分母，<b>口径与中证官方不同</b>，绝对值不要和中证源的指数横比，分位只跟这只指数自己的历史比。'
      + '该源最多给近 10 年（成立不足 10 年按成立以来）；纵轴同样裁掉了最高和最低各 1% 的极值。';
  } else {
    note.innerHTML = '曲线是中证指数公布的 PE-TTM（总股本口径），绝对值较官方估值表低约 5%，看形态即可；'
      + '纵轴裁掉了最高和最低各 1% 的极值，否则一次由亏转盈会把整条线压平。';
  }

  VAL.pts = pts; VAL.meta = meta; VAL.hov = -1;
  drawVal(pts);
}

/* 估值的坐标尺。hover 反算下标要用同一套边距——两处各写一遍，改一处忘一处
   就会出现「竖线比光标偏几十像素」那种说不清的错位。 */
var VPL = 46, VPR = 10;

function drawVal(pts){
  var cv = document.getElementById('valCv');
  if (!cv || !pts || pts.length < 2) return;
  if (cv.__vb !== 1) valHoverBind(cv);
  var dpr = window.devicePixelRatio || 1;
  var W = cv.clientWidth || 860, Ht = cv.clientHeight || 230;
  if (!W) return;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(Ht * dpr)){
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(Ht * dpr);
  }
  var g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, Ht);

  var PL = VPL, PR = VPR, PT = 10, PB = 20;
  var iw = Math.max(10, W - PL - PR), ih = Math.max(10, Ht - PT - PB);

  var vals = [], i;
  for (i = 0; i < pts.length; i++) vals.push(pts[i].pe);
  vals.sort(function(a, b){ return a - b; });
  var q = function(f){
    var k = Math.round(f * (vals.length - 1));
    return vals[Math.max(0, Math.min(vals.length - 1, k))];
  };
  var lo = q(0.01), hi = q(0.99);
  if (!(hi > lo)){ lo = vals[0]; hi = vals[vals.length - 1]; }
  if (!(hi > lo)) hi = lo + 1;
  var pad = (hi - lo) * 0.08;
  lo = Math.max(0, lo - pad);
  hi = hi + pad;

  var n = pts.length;
  var X = function(k){ return PL + iw * (k / (n - 1)); };
  var Y = function(v){ return PT + ih * (1 - (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)); };

  g.font = '10px ' + (getComputedStyle(document.body).fontFamily || 'sans-serif');
  g.textBaseline = 'middle';
  g.textAlign = 'right';
  for (var t = 0; t <= 3; t++){
    var gv = lo + (hi - lo) * t / 3, gy = Y(gv);
    g.strokeStyle = HC.grid; g.lineWidth = 1;
    g.beginPath(); g.moveTo(PL, gy); g.lineTo(PL + iw, gy); g.stroke();
    g.fillStyle = HC.axis;
    /* 最底下那条刻度正好落在 ih 底边，文字中心在那里会有一半被画布裁掉，
       看着像「y 轴没有最低值」。钳到画布内。 */
    g.fillText(gv.toFixed(1), PL - 6, Math.max(PT + 7, Math.min(PT + ih - 7, gy)));
  }

  /* 面积：从曲线垂到基线。用淡蓝渐隐，不抢折线。 */
  g.beginPath();
  g.moveTo(X(0), Y(pts[0].pe));
  for (i = 1; i < n; i++) g.lineTo(X(i), Y(pts[i].pe));
  g.lineTo(X(n - 1), PT + ih);
  g.lineTo(X(0), PT + ih);
  g.closePath();
  var grd = g.createLinearGradient(0, PT, 0, PT + ih);
  grd.addColorStop(0, 'rgba(76,141,255,.22)');
  grd.addColorStop(1, 'rgba(76,141,255,.02)');
  g.fillStyle = grd;
  g.fill();

  g.strokeStyle = HC.ma60; g.lineWidth = 1.5; g.lineJoin = 'round';
  g.beginPath();
  for (i = 0; i < n; i++){
    if (i === 0) g.moveTo(X(i), Y(pts[i].pe)); else g.lineTo(X(i), Y(pts[i].pe));
  }
  g.stroke();

  /* 当前 PE 横虚线：分位看的是「现在站在哪」，所以这条线必须有，
     否则读图的人得自己在右端找最后一个点。 */
  var ly = Y(pts[n - 1].pe);
  g.strokeStyle = HC.cross; g.lineWidth = 1; g.setLineDash([4, 4]);
  g.beginPath(); g.moveTo(PL, ly); g.lineTo(PL + iw, ly); g.stroke();
  g.setLineDash([]);

  /* 当前值标签贴右端，靠顶部时翻到线下方——左上角是最高刻度线，放那里会跟
     「19.1」叠一起（第一版就叠了）。标签带一块底色：窄屏上曲线会正好从这里
     穿过，不垫底就是一团糊字。 */
  var last = pts[n - 1].pe;
  var lbl = 'PE ' + last.toFixed(2);
  var tw = g.measureText(lbl).width;
  var bx = PL + iw - tw - 10;
  var by = (ly - PT < 20) ? ly + 3 : ly - 20;
  g.fillStyle = HC.panel;
  g.fillRect(bx, by, tw + 8, 18);
  g.fillStyle = HC.axis;
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.fillText(lbl, bx + 4, by + 9);
  /* 记住当前值标签的位置：hover 浮标要避让它。两者都在右端，不避就是
     「PE 13.09 PE 13.27」并排，读的人分不清哪个是当前值。 */
  var lx0 = bx, ly0 = by, lw = tw + 8, lh = 18;

  g.fillStyle = HC.axis;
  g.fillText(vmon(pts[0].d), PL, PT + ih + 5);
  g.textAlign = 'center';
  g.fillText(vmon(pts[Math.floor((n - 1) / 2)].d), PL + iw / 2, PT + ih + 5);
  g.textAlign = 'right';
  g.fillText(vmon(pts[n - 1].d), PL + iw, PT + ih + 5);

  /* 悬浮：竖线 + 该日圆点 + 日期/PE 浮标。分位是拿当前值去比历史，历史本身
     也得能逐日读——否则「现在 71%」这句话没有可比的对象。 */
  var k = VAL.hov;
  if (k >= 0 && k < n){
    var hx = X(k), hy = Y(pts[k].pe);
    g.strokeStyle = HC.cross; g.lineWidth = 1; g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(hx, PT); g.lineTo(hx, PT + ih); g.stroke();
    g.setLineDash([]);
    g.fillStyle = HC.panel; g.strokeStyle = HC.ma60; g.lineWidth = 1.5;
    g.beginPath(); g.arc(hx, hy, 3.2, 0, Math.PI * 2); g.fill(); g.stroke();

    var ht = vday(pts[k].d) + '  PE ' + pts[k].pe.toFixed(2);
    g.font = '11px ' + (getComputedStyle(document.body).fontFamily || 'sans-serif');
    g.textBaseline = 'middle';
    var hw = g.measureText(ht).width + 12, hh = 18;
    /* 默认挂光标右侧；贴近右边界就翻到左边，别让浮标被画布裁掉 */
    var bx2 = hx + 10;
    if (bx2 + hw > PL + iw) bx2 = Math.max(PL, hx - hw - 10);
    var by2 = Math.max(PT + 1, Math.min(PT + ih - hh, hy - 28));
    /* 与「当前 PE」标签重叠时整体挪到它下面一行；下面也放不下就回到上面 */
    if (bx2 < lx0 + lw && bx2 + hw > lx0 && by2 < ly0 + lh && by2 + hh > ly0){
      by2 = ly0 + lh + 4;
      if (by2 + hh > PT + ih) by2 = Math.max(PT + 1, ly0 - hh - 4);
    }
    g.fillStyle = HC.panel;
    g.fillRect(bx2, by2, hw, hh);
    g.strokeStyle = HC.grid; g.lineWidth = 1;
    g.strokeRect(bx2 + 0.5, by2 + 0.5, hw - 1, hh - 1);
    g.fillStyle = HC.text;
    g.textAlign = 'left';
    g.fillText(ht, bx2 + 6, by2 + hh / 2);
  }
}

/* 悬浮取点：像素 x 反算下标。曲线按序号等距铺开，所以线性映射就够，不用回查
   日期轴；pts 里没有空洞（一个交易日一个点），等距和按日期画是一回事。 */
function valHoverAt(e){
  var cv = document.getElementById('valCv');
  if (!cv || cv.style.display === 'none' || H.mode !== 'val') return;
  var pts = VAL.pts;
  if (!pts || pts.length < 2) return;
  var r = cv.getBoundingClientRect();
  var iw = Math.max(10, cv.clientWidth - VPL - VPR);
  var n = pts.length;
  var k = Math.round((e.clientX - r.left - VPL) / iw * (n - 1));
  k = Math.max(0, Math.min(n - 1, k));
  if (k === VAL.hov) return;
  VAL.hov = k;
  drawVal(pts);
}

function valHoverBind(cv){
  if (cv.__vb === 1) return;
  cv.__vb = 1;
  cv.addEventListener('pointermove', valHoverAt, { passive: true });
  cv.addEventListener('pointerdown', valHoverAt, { passive: true });
  /* 触屏划过去不会再有 move 事件，得等抬手自己收；否则竖线停在最后一格，
     手机上看着像卡住了。桌面端的 pointerleave 负责收起。 */
  var clear = function(){
    if (VAL.hov < 0) return;
    VAL.hov = -1;
    if (VAL.pts) drawVal(VAL.pts);
  };
  cv.addEventListener('pointerleave', clear);
  cv.addEventListener('pointercancel', clear);
  cv.addEventListener('pointerup', function(e){
    if (e.pointerType === 'touch') clear();
  });
}

/* ---------- 分位刻度尺的悬停 ----------
   三条尺子只写了「62.7%」，可这个数是怎么来的、比的是哪一段日子、尺子两端
   对应多少 PE，全都不在画面上。悬停把这些一次说清：
     样本天数、起止日期、当前 PE 在样本里赢过多少天、区间上下沿与中位。
   分位口径与柱子上那个百分比完全一致（<= 计数 ÷ 样本数），同一根尺子两处
   读数不会打架。 */
function valWinHTML(w){
  var h = '<div class="tt"><b>' + w.lb + '分位</b><em>' + w.p.toFixed(1) + '%</em></div>';
  h += '<div class="tm">样本 <b>' + w.n + ' 个交易日</b>'
    + (w.n < w.need * 0.9 ? '（成立不足 ' + w.lb + '）' : '') + '</div>';
  if (w.from) h += '<div class="tr"><span>区间</span><b>' + vday(w.from) + ' → ' + vday(w.to) + '</b></div>';
  h += '<div class="tr"><span>PE ≤ 当前 的天数</span><b>' + w.cnt + ' / ' + w.n + '</b></div>';
  h += '<div class="tr"><span>当前 PE</span><b>' + VAL.meta.pe.toFixed(2) + '</b></div>';
  if (w.lo != null){
    h += '<div class="tr"><span>区间 PE</span><b>' + w.lo.toFixed(2) + ' – ' + w.hi.toFixed(2) + '</b></div>';
    h += '<div class="tr"><span>中位 PE</span><b>' + w.mid.toFixed(2) + '</b></div>';
  }
  return h;
}

function bindValBars(){
  var box = document.getElementById('hValBars');
  if (!box || box.__vb2) return;
  /* 触屏没有 hover，点一下只会闪一下浮层；这类设备走的是「直接读柱子上那个
     百分比」，不绑。 */
  try { if (window.matchMedia && window.matchMedia('(hover:none)').matches) return; } catch(e){}
  box.__vb2 = 1;
  var barOf = function(t){
    while (t && t !== box){
      if (t.classList && t.classList.contains('vbar')) return t;
      t = t.parentNode;
    }
    return null;
  };
  box.addEventListener('mouseover', function(e){
    var b = barOf(e.target);
    if (!b) return;
    var w = VAL.wins && VAL.wins[+b.getAttribute('data-i')];
    if (!w) return;
    var el = smTipEl();
    el.innerHTML = valWinHTML(w);
    el.className = 'smtip on';
    smTipMove(e);
  });
  box.addEventListener('mousemove', function(e){
    if (!SMTIP || !SMTIP.classList.contains('on')) return;
    if (!barOf(e.target)){ smTipHide(); return; }
    smTipMove(e);
  });
  box.addEventListener('mouseout', function(e){
    var b = barOf(e.target);
    if (!b) return;
    if (e.relatedTarget && b.contains(e.relatedTarget)) return;
    smTipHide();
  });
  /* 滚走了浮层还钉在屏幕上，就成了鬼影 */
  window.addEventListener('scroll', smTipHide, { passive: true });
}

/* 分时 / K线 / 成分 / 估值 切换。force=true 表示「模式没变也要重新加载」——
   新点开一只标的时必须走这条路，否则会因为模式相同而什么都不做，图停在上一只。 */
var holdTimer = null;
function setHMode(m, force){
  m = (m === 'k' || m === 'hold' || m === 'val') ? m : 'min';
  if (!force && H.mode === m) return;
  H.mode = m;
  // 个股视图里的「分时/日K」不写 localStorage：那是 ETF 弹窗的默认档，
  // 从个股退出来时不该把用户原来停的那一档改掉
  if (H.view !== 'stk') { try { localStorage.setItem('etf_hmode', m); } catch (e) {} }
  Array.prototype.forEach.call(document.querySelectorAll('#hMode b'), function(b){
    b.classList.toggle('on', b.getAttribute('data-m') === m);
  });
  var isK = m === 'k', isMin = m === 'min', isHold = m === 'hold', isVal = m === 'val';
  // 副图/叠加/周期条只对 K 线有意义，分时和成分都没有它们
  document.getElementById('hSbar').style.display = isK ? '' : 'none';
  document.getElementById('hTabs').style.display = isK ? '' : 'none';
  // 画布与它下面那几块（图例/指标卡/备注）在成分档和估值档整体让位
  var noCv = isHold || isVal;
  document.getElementById('histCv').style.display = noCv ? 'none' : '';
  document.getElementById('hLeg').style.display = noCv ? 'none' : '';
  document.getElementById('hInd').style.display = noCv ? 'none' : '';
  document.getElementById('hNote').style.display = noCv ? 'none' : '';
  document.getElementById('hHold').classList.toggle('on', isHold);
  document.getElementById('hVal').classList.toggle('on', isVal);
  clearInterval(minTimer); minTimer = null;
  clearInterval(holdTimer); holdTimer = null;
  H.hover = -1;
  if (!H.code) return;
  if (isVal){
    // 估值一天只变一次，不做轮询：切走再切回来走的是本地缓存
    loadVal(H.code);
    return;
  }
  if (isHold){
    loadHold(H.code, false);
    // 30 秒一轮：上游行情按 30 秒分桶缓存，更密的轮询只会反复命中同一个桶
    holdTimer = setInterval(function(){
      if (H.code && H.mode === 'hold'
          && document.getElementById('histMask').classList.contains('on')) {
        loadHold(H.code, true);
      }
    }, 30000);
    return;
  }
  if (isMin){
    loadMin(H.code);
    // 35 秒一轮：接口按 30 秒分桶缓存，更密的轮询只会反复命中同一个桶
    minTimer = setInterval(function(){
      if (H.code && H.mode === 'min'
          && document.getElementById('histMask').classList.contains('on')) {
        fetchMinOnce(H.code, false);
      }
    }, 35000);
  } else {
    loadK(H.code);
  }
}

/* ================= 成分穿透 =================
   「ETF 涨了 0.4%，是哪几只票拉的？」——只有涨跌幅回答不了，得拆到底层。

   /api/hold 的主口径是交易所当日的申购赎回清单（PCF），覆盖全部成分；
   清单取不到才退回基金季报的前 N 大（宽基 40 只上下、行业 20 只、跨境 10 只）。
   两个口径在表头和脚注里分别标（PCF 写「权重合计 100%」，季报写「前 N 大 · 权重
   合计 xx%」），不能混着说——混了就会出现「前 20 大 26%」这种 PCF 下不可能的
   数字。这里只做三件事：按贡献排序、画双向条、把「前 N 大能解释多少 / 剩下的
   怎么解释」分开写清。不画图：这一栏的价值在排序，不在形态。

   权重 × 涨跌 = 贡献（百分点）。ETF 的涨跌幅近似等于所有成分贡献之和，
   差额来自现金差额、折溢价与未归一化的零头——所以「其余」那是一个残差，
   不是算错。
*/
function fpt(v){
  if (v == null || !isFinite(v)) return '-';
  // |v| < 0.005 会被 toFixed(2) 写成 -0.00，正负号在这儿没有意义，按 0 处理
  var x = Math.abs(v) < 0.005 ? 0 : v;
  return (x > 0 ? '+' : '') + x.toFixed(2);
}

function loadHold(code, silent){
  var box = document.getElementById('hHoldBody');
  if (!box) return;
  var slow = null;
  if (!silent){
    document.getElementById('hHoldHd').innerHTML = '';
    box.innerHTML = '<div class="hempty">读取成分…</div>';
    /* 盘前只预热了每个指数里成交额最大的那只，其余要现场抓交易所清单（3–6 秒）。
       超过两秒还没回来就换个说法，免得看着像卡死。 */
    slow = setTimeout(function(){
      if (H.code !== code || H.mode !== 'hold') return;
      var e = box.querySelector('.hempty');
      if (e) e.textContent = '这只不是同指数的龙头，成分要现场抓取，约 3–6 秒…';
    }, 2000);
  }
  fetch('/api/hold?code=' + code).then(function(r){ return r.json(); }).then(function(j){
    clearTimeout(slow);
    if (H.code !== code || H.mode !== 'hold') return;   // 用户已经切走了
    if (!j || !j.ok){
      box.innerHTML = '<div class="hempty">' + esc((j && j.error) || '读取失败') + '</div>';
      return;
    }
    H.hj = j;
    renderHold(j);
  }).catch(function(e){
    clearTimeout(slow);
    if (H.code !== code || H.mode !== 'hold') return;
    box.innerHTML = '<div class="hempty">网络错误：' + esc(e.message || String(e)) + '</div>';
  });
}

function renderHold(j){
  var hd = document.getElementById('hHoldHd');
  var box = document.getElementById('hHoldBody');
  /* 两个口径的持仓不是一回事，界面必须分开写：
       src=pcf    → 交易所当日申购赎回清单，**全部**成分，权重合计 100%；
       src=report → 基金季报只披露前十大，权重合计二十几个点，剩下全是「其余」。
     混着写会出现「前 20 大 26%」这种在 PCF 下永远不可能的数字，用户会以为算错。 */
  var isPcf = j.src === 'pcf';

  /* 一律按权重从大到小。权重 0.00% 的条目不进表——贡献恒为 0，只占行高。

     行数分两档：默认只列权重前 20，脚注写清还剩多少只、占多少权重，想看全量
     就点一下「展开全部」。PCF 是全量清单，中证500 那只有 500 个成分，一上来就
     铺 500 行等于把「这只 ETF 押在哪」埋进几十屏的滚动里——20 行刚好一屏，
     权重排序下前几只就是这只 ETF 的仓位骨架。展开后仍然是同一份数据，不重新请求。 */
  var all = (j.rows || []).filter(function(x){ return x.w >= 0.005; })
    .sort(function(a, b){ return b.w - a.w; });
  var lim = Math.min(H.holdAll ? all.length : 20, all.length);
  var rows = all.slice(0, lim);
  var cut = all.length - rows.length;
  var cutW = 0;
  for (var q0 = rows.length; q0 < all.length; q0++) cutW += all[q0].w;
  var it = findItem(H.code);
  var ec = (it && isFinite(it.chg)) ? it.chg : null;

  /* 按权重从大到小：这一栏回答的是「持仓长什么样」，先看谁占得重。
     原来按贡献（权重×涨跌）排，涨得多的中小权重会挤到茅台前面，翻半天找不到
     「这只 ETF 到底押在哪」；贡献有颜色条和数值，谁在拉谁在砸扫一眼就看得到，
     不需要靠排序来回答。 */
  rows.sort(function(a, b){ return b.w - a.w; });

  var sum = 0, got = 0, mx = 0, wsum = 0, i, r;
  for (i = 0; i < rows.length; i++){
    r = rows[i];
    wsum += r.w;
    if (r.ctr == null) continue;
    sum += r.ctr; got++;
    if (Math.abs(r.ctr) > mx) mx = Math.abs(r.ctr);
  }

  // 注意这里是模板字符串：正则里的反斜杠要写两个，写成 \d 会被当成 d
  var dayTxt = (j.asof || '-').replace(/^(\\d{4})(\\d{2})(\\d{2})$/, '$2-$3');
  if (isPcf){
    /* miss = 清单里有、但行情没取到的只数（退市、停牌无昨收、代码换过）。
       这些不进行，权重就按剩下的归一化到 100%——数字看着正常，其实分母缩了。
       所以「全部 N 只 · 权重合计 100%」这句话只在 miss=0 时成立，有缺就把缺的
       只数写出来，别让人拿一张静默缩过水的表当全量。 */
    var missN = j.miss || 0;
    hd.innerHTML = '<span>清单 <b>' + (j.total || all.length + missN) + '</b> 只'
      + (missN > 0 ? ' · <b>' + missN + '</b> 只无行情（权重按其余归一化）' : '')
      + ' · 权重合计 <b>100%</b>'
      + ' · 交易所 PCF <b>' + esc(dayTxt) + '</b>'
      + (cut > 0 ? ' · 列出权重前 <b>' + rows.length + '</b>（可展开）' : '')
      // 展开后表头给一个「收起」：几百行滚到底才能收，太远了
      + (H.holdAll ? ' · <i class="hcollapse" data-holdm="0">收起</i>' : '')
      + '</span><span>权重 = 股数 × 昨收归一化 · 贡献 = 权重 × 今日涨跌（百分点）</span>';
  } else {
    hd.innerHTML = '<span>前 <b>' + rows.length + '</b> 大 · 权重合计 <b>'
      + wsum.toFixed(1) + '%</b> · 季报 <b>' + esc(dayTxt) + '</b>'
      + (got < rows.length ? ' · <b>' + (rows.length - got) + '</b> 只无行情' : '')
      + '</span><span>贡献 = 权重 × 今日涨跌，单位百分点</span>';
  }

  var buf = [];
  for (i = 0; i < rows.length; i++){
    r = rows[i];
    var wpc = (r.ctr == null || !mx || Math.abs(r.ctr) < 0.005) ? 0 : Math.abs(r.ctr) / mx * 50;
    var bar = '';
    if (wpc > 0){
      bar = r.ctr > 0
        ? '<u style="left:50%;width:' + wpc.toFixed(1) + '%;background:var(--up)"></u>'
        : '<u style="right:50%;width:' + wpc.toFixed(1) + '%;background:#0e9a61"></u>';
    }
    buf.push('<div class="hhrow' + (STK_PTR_RE.test(r.sym || '') ? ' ptr' : '') + '" data-s="' + esc(r.c)
      + '" data-sym="' + esc(r.sym || '') + '" title="' + esc(r.n) + ' ' + r.c
      + '　权重 ' + r.w.toFixed(2) + '%，今日 ' + (r.chg == null ? '-' : fpc(r.chg))
      + '，贡献 ' + fpt(r.ctr) + ' 个百分点'
      + (STK_PTR_RE.test(r.sym || '') ? '　点开看分时与日 K' : '') + '">'
      + '<span class="hhnm">' + esc(r.n) + '<em>' + esc(r.c) + '</em></span>'
      + '<span class="hhw">' + r.w.toFixed(2) + '%</span>'
      + '<span class="hhc ' + cc(r.chg) + '">' + (r.chg == null ? '-' : fpc(r.chg)) + '</span>'
      + '<span class="hhbar">' + bar + '</span>'
      + '<span class="hhctr ' + cc(Math.abs(r.ctr || 0) < 0.005 ? 0 : r.ctr) + '">'
      + fpt(r.ctr) + '</span>'
      + '</div>');
  }

  var foot = '';
  if (!got){
    // 持仓拿到了、行情一条都没回来：说清是上游的问题，别让人以为持仓是空的
    foot = '<div class="hhfoot"><span class="k">成分行情暂时没拿到（上游偶发空响应），'
      + '30 秒后自动重试</span></div>';
  }
  // 「合计贡献」只统计列出来的行，所以标签跟着行数走：展开前是「前 20 只」，
  // 展开后是「全部 N 只」——同一个数字配上两种口径的标签，才会被读成算错
  foot += '<div class="hhfoot"><span class="k">'
    + (H.holdAll ? '全部 ' + got + ' 只合计贡献'
      : (cut > 0 ? '列出 ' + got + ' 只合计贡献' : '前 ' + got + ' 只合计贡献')) + '</span>'
    + '<span><b class="' + cc(sum) + '">' + (got ? fpt(sum) : '-') + '</b></span>';
  // 一条行情都没有时不谈残差：那时 sum=0，「其余仓位 +3.50%」等于把 ETF 涨幅
  // 整个算到未披露仓位上，纯属瞎猜
  if (ec != null && got){
    foot += '<span class="k">ETF 今日</span><span><b class="' + cc(ec) + '">' + fpc(ec) + '</b></span>';
    if (!isPcf || cut > 0){
      foot += '<span class="k">' + (isPcf
        ? '其余 ' + cut + ' 只（权重 ' + cutW.toFixed(1) + '%）约'
        : '其余 ' + Math.max(0, 100 - wsum).toFixed(1) + '% 仓位（未披露持仓 / 现金 / 折溢价）约')
        + '</span>'
        + '<span><b class="' + cc(ec - sum) + '">' + fpt(ec - sum) + '</b></span>';
    }
  }
  foot += '</div>';

  var note;
  if (isPcf){
    note = '<div class="hhnote">权重由交易所申购赎回清单（PCF）的股数 × 昨收归一化算得，'
      + '每日开盘前更新，覆盖全部成分——所以「前 N 大合计贡献」加上「其余部分」'
      + '就约等于 ETF 今日涨跌，差额来自现金差额和折溢价（折溢价收敛几个 bp 很正常）。'
      + '跨境 ETF 的成分是当地市场的涨跌（港币 / 美元计价），与 A 股不同步，'
      + '白天看纳指 ETF 时成分股涨跌反映的是昨夜美股。'
      + (cut > 0 ? '另有 ' + cut + ' 只权重最小的没列出来，合计占 ' + cutW.toFixed(1) + '%。' : '')
      + '</div>';
  } else {
    note = '<div class="hhnote">权重取自基金季报（持仓截止 ' + esc(dayTxt)
      + '），只披露前十大，所以「其余仓位」是一个残差——'
      + '里面既有没披露的持仓，也有现金拖累和折溢价，不要当成某一只票的涨跌。'
      + (j.pcfErr ? '（交易所 PCF 本次取不到：' + esc(j.pcfErr) + '）' : '')
      + (cut > 0 ? '另有 ' + cut + ' 只权重不足 0.1%，没列出来。' : '') + '</div>';
  }

  /* 展开/收起按钮。渲染完 20 行之后还剩多少只、占多少权重都写在按钮上——
     「展开」两个字不说清代价，点下去才发现在一屏几百行里找不着北。 */
  var more = '';
  if (cut > 0){
    more = '<div class="hhmore"><b data-holdm="1">展开全部 ' + all.length + ' 只'
      + '（还有 ' + cut + ' 只 · 合计权重 ' + cutW.toFixed(1) + '%）</b></div>';
  } else if (H.holdAll && all.length > 20){
    more = '<div class="hhmore"><b data-holdm="0">收起，只看权重前 20</b></div>';
  }

  // 脚注排在合计行之前：合计是 sticky 吸底的，放在最后才不会被脚注顶开
  box.innerHTML = buf.join('') + more + note + foot;

  /* 从个股视图返回时把滚动位置放回去。放在这里（而不是 StkView.back 里）
     是因为成分表要等 /api/hold 回来才有内容，在空容器上设 scrollTop 永远是 0。 */
  if (H.pendScroll){
    var hb = document.getElementById('hHold');
    var y = H.pendScroll;
    H.pendScroll = 0;
    if (hb) hb.scrollTop = y;
  }
}

function openHist(code, name, over){
  // 从别处新打开一只 ETF：个股视图与返回栈作废，否则会带着上一只的上下文
  if (H.view === 'stk'){
    H.view = 'etf'; H.stk = null; H.back = null;
    document.getElementById('histMask').classList.remove('stk');
  }
  H.pendScroll = 0;
  H.code = code; H.name = name || code;
  H.d = null; H.m = null; H.hover = -1; H.ok = false; H.ext = false;
  // 展开状态跟着标的走：换一只就回到 20 行，否则上一只的「展开」会让人以为
  // 这一只的权重结构也是几百行
  H.holdAll = false;
  document.getElementById('hName').textContent = H.name;
  document.getElementById('hCode').textContent = code;
  document.getElementById('hPx').textContent = '-';
  document.getElementById('hChg').textContent = '';
  document.getElementById('hLeg').innerHTML = '';
  document.getElementById('hInd').innerHTML = '';
  document.getElementById('hNote').textContent = '';
  // 上一只的成分表先清掉：不清的话切到分时的瞬间还能看到它
  document.getElementById('hHoldBody').innerHTML = '';
  document.getElementById('hHoldHd').innerHTML = '';
  var mk = document.getElementById('histMask');
  /* 从异动抽屉点进来时抬到抽屉上面；其他入口照旧压在页面里。
     「已经是抬上去的」要保持：K 线面板里点成分股会再进来一次，那一路调用
     不带 over 参数，不继承的话层级会掉回 60，被抽屉盖住。 */
  if (over || mk.classList.contains('overEv')) mk.classList.add('overEv');
  else mk.classList.remove('overEv');
  mk.classList.add('on');

  var x = findItem(code);
  if (x){
    document.getElementById('hPx').textContent = fnum(x.p, 3);
    var ch = document.getElementById('hChg');
    ch.textContent = fpc(x.chg);
    ch.className = 'ch ' + cc(x.chg);
  }
  hSize();
  setHMode(H.mode, true);
}

function loadK(code){
  // 个股视图走另一条数据链路（/api/stkhist + /api/stkpatch），绘制完全复用
  if (H.view === 'stk' && H.stk) return loadStkK(H.stk, code);
  document.getElementById('hLeg').innerHTML = '<span>加载中…</span>';
  document.getElementById('hInd').innerHTML = '';
  document.getElementById('hNote').textContent = '';

  fetch('/api/hist?code=' + code).then(function(r){
    var ct = r.headers.get('Content-Type') || '';
    if (ct.indexOf('json') >= 0) return r.json().then(function(j){ throw new Error(j.error || '读取失败'); });
    return r.arrayBuffer();
  }).then(function(buf){
    if (H.code !== code) return;          // 加载期间用户已经换了标的
    var raw = parseHist(buf);

    function finish(it){
      if (H.code !== code) return;
      // 存下原始历史：定时刷新要基于这同一份重算，否则每刷一次就多接一根今天
      H.raw = raw;
      // 历史里没有今天就把实时快照接上去，盘中也能看到当天走势
      var ext = hPatchToday(raw, it);
      H.d = ext || raw;
      H.ext = !!ext;
      H.ok = true;
      hDraw();
      hLegend(-1);
      var note = hAdjNote();
      if (ext){
        note = (note ? note + ' ' : '') + hExtNote();
      }
      document.getElementById('hNote').textContent = (note ? note + ' ' : '') + HK_ZOOM_TIP;
    }

    /* 全市场快照里找不到这只、或者拿到的快照没有高低价/成交额（东财限流时
       会只回一半标的），就单独问一次 /api/quote——单只接口走的是另一条通道，
       命中率高得多。拿不到就按原样画，不因为一个补丁把整张图卡住。 */
    var it = findItem(code);
    if (it && it.amt > 0 && it.hi > 0){ finish(it); return; }

    fetch('/api/quote?codes=' + encodeURIComponent(code))
      .then(function(r){ return r.json(); })
      .then(function(j){
        if (H.code !== code) return;
        var x = (j && j.ok && j.raw && j.raw[0]) ? j.raw[0] : null;
        var p = x ? +x.f2 : 0;
        finish(p > 0 ? {
          p: p, hi: +x.f15 || 0, lo: +x.f16 || 0, op: +x.f17 || 0, amt: +x.f6 || 0,
        } : it);
      })
      .catch(function(){ finish(it); });
  }).catch(function(e){
    if (H.code !== code) return;
    var msg = e.message || String(e);
    var hint = /NO_HIST|未配置/.test(msg)
      ? '历史数据未启用：Worker 没有绑定 R2，也没有设置 <code>HIST_BASE</code>。'
      : /NOT_FOUND|无此标的/.test(msg)
        ? '历史数据还没生成。去 GitHub Actions 手动跑一次「更新 ETF 数据」，'
          + '跑完会自动推到 <code>data</code> 分支。'
        : msg;
    document.getElementById('hLeg').innerHTML = '';
    document.getElementById('hNote').innerHTML = hint;
    var g = H.cv.getContext('2d');
    g.setTransform(1,0,0,1,0,0);
    g.clearRect(0, 0, H.cv.width, H.cv.height);
  });
}

function closeHist(){
  document.getElementById('histMask').classList.remove('on');
  document.getElementById('histMask').classList.remove('overEv');
  document.getElementById('histMask').classList.remove('stk');
  clearInterval(minTimer); minTimer = null;
  clearInterval(holdTimer); holdTimer = null;
  H.code = ''; H.d = null; H.m = null;
  H.view = 'etf'; H.stk = null; H.back = null;
}

/* ================= 个股视图 =================
   从成分表点一只票钻进来：「它最近走得怎么样」。同层替换，不叠第二个弹窗——
   手机上两层弹窗一寸屏都放不下，而且返回时要还原滚动位置和展开状态。

   头部沿用 ETF 那套（名称/代码/现价/涨跌），只是在前面多一个返回键、
   下面多一行上下文（「占 510300 3.21% · 贡献 +0.08pt」）。
   分时和日 K 仍复用 loadMin / hDraw，K 线画布还是 #histCv ——
   个股 bin 与 ETF bin 同为 ETH1、同 17 列，渲染这条路一行都不用改。
*/
var STK_FIELDS = ['open','high','low','close','volume','amount','adj_ratio','ma20','ma60',
  'rsi14','macd_dif','macd_dea','boll_up','boll_low','atr14','hvol20','vol_ratio5'];
/* 哪些成分行可以点：A 股（含北交所）+ 港股 + 美股。港美第二批接进来后
   三地的日 K 都走同一份 STK1 基线包，只是横轴格数和分时源不同。 */
var STK_PTR_RE = /^(sh|sz|bj)\\d{6}$|^hk\\d{5}$|^gb_[a-z][a-z0-9_]{0,7}$|^ix_[a-z0-9]{2,10}$|^ft_[a-z0-9]{2,10}$/;

/* 隔夜/亚太那些条目手上是东财 secid（100.NDX100、105.NVDA），个股视图只认
   sym。这张表就是两套编号之间的桥：表里没有的再按市场号推（105/106/107 是
   美股三个交易所，185/186 是德交所/欧交所）。推不出来就返回空串，chip 会
   退化成不可点——总比点开一个空图好。 */
var SID2SYM = {
  '100.NDX100':'ix_ndx', '100.SPX':'ix_spx', '100.DJIA':'ix_dji', '251.SOX':'ix_sox',
  '1.000001':'ix_sh', '1.000688':'ix_kc50', '0.399006':'ix_cyb',
  '124.HSTECH':'ix_hstech', '100.N225':'ix_n225', '100.KS11':'ix_ks11',
  '103.NQ00Y':'ft_nq', '104.CN00Y':'ft_cn', '101.GC00Y':'ft_gc', '102.CL00Y':'ft_cl'
};
function sidToSym(sid){
  var s = String(sid || '');
  if (SID2SYM[s]) return SID2SYM[s];
  var us = /^(?:10[5-7]|18[5-6])\.([A-Z0-9_]+)$/.exec(s);
  if (us) return 'gb_' + us[1].toLowerCase();
  var hk = /^11[0-9]\.(\d{5})$/.exec(s);
  if (hk) return 'hk' + hk[1];
  return '';
}

/* 市场标签 + 本地交易时段。头部那行与分时说明共用一份，免得「美股（美东时间）」
   和「美股 09:30–16:00（美东）」两种写法各写一遍、还写岔。 */
function mktOf(sym){
  var s = String(sym || '');
  if (s.slice(0, 3) === 'ft_') return { tag: '期货', seg: '连续交易，横轴按实际时段铺开' };
  if (s === 'ix_n225') return { tag: '日经225', seg: '09:00–11:30 / 12:30–15:30（东京时间）' };
  if (s === 'ix_ks11') return { tag: '韩国KOSPI', seg: '09:00–15:30（首尔时间）' };
  if (s === 'ix_hstech') return { tag: '恒生科技', seg: '09:30–12:00 / 13:00–16:00（香港时间）' };
  if (s === 'ix_sh' || s === 'ix_kc50' || s === 'ix_cyb')
    return { tag: 'A 股指数', seg: '09:30–11:30 / 13:00–15:00' };
  if (s === 'ix_ndx' || s === 'ix_spx' || s === 'ix_dji' || s === 'ix_sox')
    return { tag: '美股指数', seg: '09:30–16:00（美东时间）' };
  if (s.slice(0, 3) === 'gb_') return { tag: '美股', seg: '09:30–16:00（美东时间）' };
  if (s.slice(0, 2) === 'hk') return { tag: '港股', seg: '09:30–12:00 / 13:00–16:00（香港时间）' };
  return { tag: 'A 股', seg: '09:30–11:30 / 13:00–15:00' };
}

/* 增量行的守门人。
   一行固定是 [日期, 17 列]：日期必须是 8 位 yyyymmdd，OHLC 必须为正且
   高 ≥ 低。2026-12-03 那张「日期 1068-98-15、均线插到轴底」的图，根因在
   Worker 拼行时按错位布局取字节（见 stk1.js 文件头），但前端原本
   对补丁行**零校验**，一行坏数据就能把 dates 和整列写穿、纵轴被打到 1.0。
   这里补一道：坏行整行丢掉——宁可少一根，也不要整张图陪葬。 */
function stkOkYmd(v){
  if (!(v >= 19900101 && v <= 21001231)) return false;
  var m = Math.floor(v / 100) % 100, d = v % 100;
  return m >= 1 && m <= 12 && d >= 1 && d <= 31;
}
/* minDate 给了就要求严格更新（合并时用，顺便把重复日期去重） */
function stkRowOk(r, minDate){
  if (!r || r.length < STK_FIELDS.length + 1) return false;
  if (!stkOkYmd(r[0])) return false;
  if (minDate && r[0] <= minDate) return false;
  var o = +r[1], h = +r[2], l = +r[3], c = +r[4];
  if (!(o > 0) || !(h > 0) || !(l > 0) || !(c > 0)) return false;
  return h >= l;
}

/* STK1 增量行（[日期, 17 列]）→ 与 parseHist 同构的对象 */
function stkRowHist(code, rows){
  var keep = [], i;
  for (i = 0; i < (rows || []).length; i++) if (stkRowOk(rows[i], 0)) keep.push(rows[i]);
  rows = keep;
  var n = rows.length, dates = new Int32Array(n), col = {}, k;
  for (k = 0; k < STK_FIELDS.length; k++) col[STK_FIELDS[k]] = new Float32Array(n);
  for (i = 0; i < n; i++){
    var r = rows[i];
    dates[i] = r[0];
    for (k = 0; k < STK_FIELDS.length; k++) col[STK_FIELDS[k]][i] = r[1 + k];
  }
  return { code: code, n: n, dates: dates, col: col, cols: STK_FIELDS };
}

/* 基线 bin + 每日增量。整段替换（复权基座变了）优先，否则只追加基座之后的日期。 */
function stkMerge(raw, j){
  var rows = (j && j.rows) || [];
  if (!rows.length) return raw;
  if (j.full && rows.length >= 60){
    /* 整段替换的 500 行必须按日期重排去重再建图：旧版 Worker 会把替换前
       那几天的零散行留在最前面，日期从 2026-12 倒回 2024-12（2026-12-05
       有 516 只美股中招）。这里兜一道，缓存回放旧响应也不会画歪。
       60 根而不是 400：欧洲票的源只给 82 根，换标的时整段替换也只有 82 根。 */
    var sorted = rows.slice().sort(function(a, b){ return a[0] - b[0]; });
    var uniq = [], prev = 0, ii;
    for (ii = 0; ii < sorted.length; ii++){
      if (stkRowOk(sorted[ii], prev)){ uniq.push(sorted[ii]); prev = sorted[ii][0]; }
    }
    var rep = stkRowHist(raw.code || (H.stk && H.stk.sym), uniq);
    if (rep.n >= 60) return rep;         // 过滤后还够长才认，否则宁可留着旧基线
  }
  var last = raw.dates[raw.n - 1], add = [], cur = last, i;
  for (i = 0; i < rows.length; i++){
    if (!stkRowOk(rows[i], cur)) continue;
    add.push(rows[i]); cur = rows[i][0];
  }
  if (!add.length) return raw;
  var n = raw.n + add.length, dates = new Int32Array(n);
  dates.set(raw.dates, 0);
  var col = {}, k;
  for (k in raw.col){ var a = new Float32Array(n); a.set(raw.col[k], 0); col[k] = a; }
  var names = raw.cols || STK_FIELDS;
  for (i = 0; i < add.length; i++){
    dates[raw.n + i] = add[i][0];
    for (k = 0; k < names.length; k++){
      if (col[names[k]]) col[names[k]][raw.n + i] = add[i][1 + k];
    }
  }
  return { code: raw.code, n: n, dates: dates, col: col, cols: names };
}

var StkView = {
  /* o = { sym:'sh600519', code:'600519', name:'贵州茅台', px, chg, w, ctr, etf, ctx } */
  open: function(o){
    var mask = document.getElementById('histMask');
    /* 港股代码在东财/PCF 里是 '700' 这种短写，显示成 '00700' 才对得上行情软件 */
    if (/^hk/.test(o.sym || '')) o.code = String(o.code || '').replace(/^hk/i, '').padStart(5, '0');
    /* 从隔夜/亚太进来只带 sym（没有 6 位代码）：H.code 得有个值，
       否则下面 hDraw / 轮询的 H.code !== code 比对会拿 undefined 去比，静默不画。 */
    if (!o.code) o.code = o.sym;
    if (H.view !== 'stk'){
      H.back = {
        code: H.code, name: H.name, mode: H.mode, range: H.range,
        holdAll: H.holdAll, scrollTop: document.getElementById('hHold').scrollTop,
        from: o.from || 'hold',
      };
    }
    H.view = 'stk'; H.stk = o;
    H.code = o.code; H.name = o.name;
    minSetMarket(o.sym);
    H.d = null; H.raw = null; H.m = null; H.ok = false; H.ext = false;
    H.range = 0;                      // 个股默认看全部 500 根（约两年）
    hSetRange(0);                     // 顺手把「全部」档点亮，别让上次的 3M 留在高亮上
    document.getElementById('hName').textContent = o.name;
    /* 指数/期货没有 6 位代码，ix_ndx 这种内部编号不该出现在界面上，留空 */
    var codeTxt = o.code || o.sym || '';
    if (codeTxt.slice(0, 3) === 'ix_' || codeTxt.slice(0, 3) === 'ft_') codeTxt = '';
    else if (codeTxt.slice(0, 3) === 'gb_') codeTxt = codeTxt.slice(3).toUpperCase();
    document.getElementById('hCode').textContent = codeTxt;
    document.getElementById('hPx').textContent = (o.px > 0) ? fnum(o.px, 3) : '-';
    var ch = document.getElementById('hChg');
    if (o.chg == null || !isFinite(o.chg)){ ch.textContent = ''; ch.className = 'ch'; }
    else { ch.textContent = fpc(o.chg); ch.className = 'ch ' + cc(o.chg); }
    var ctx = document.getElementById('hStkCtx');
    var mi = mktOf(o.sym);
    if (o.etf){
      ctx.innerHTML = '<span class="mkt">' + esc(mi.tag) + '</span>'
        + '<span>在 <b>' + esc(o.etf) + '</b> 里的权重 <b>'
        + (o.w == null ? '-' : o.w.toFixed(2) + '%') + '</b></span>'
        + '<span>今日贡献 <b>' + fpt(o.ctr) + '</b> 个百分点</span>';
    } else {
      /* 从隔夜/亚太/情绪点进来：只说清楚这是哪个市场、横轴按什么时段读 */
      ctx.innerHTML = '<span class="mkt">' + esc(mi.tag) + '</span>'
        + '<span>' + esc(mi.seg) + '</span>'
        + (o.ctx ? '<span>' + esc(o.ctx) + '</span>' : '');
    }
    document.getElementById('hHoldBody').innerHTML = '';
    document.getElementById('hHoldHd').innerHTML = '';
    document.getElementById('hValBars').innerHTML = '';
    mask.classList.add('on');
    mask.classList.add('stk');
    /* 从行业格子/情绪清单的个股卡钻进来时，底下还压着 #indMask(82)，
       histMask 默认 60 会被它盖住——抬到抽屉那一层（overEv = 1001）。 */
    if (o.from === 'ind') mask.classList.add('overEv');
    hSize();
    var md = (H.stk && H.stk.mode) ? H.stk.mode : 'k';
    setHMode(md, true);
    // K 线那条路自己会取一次报价（要拿今开/最高/最低接今天那根），别重复请求
    if (md !== 'k') stkQuote(o.code);
  },

  back: function(){
    if (H.view !== 'stk') return;
    var b = H.back || { mode: 'hold', range: 0, scrollTop: 0 };
    /* 从行业格子/情绪清单/隔夜/亚太进来的：底下没有 ETF 弹窗可回，
       直接收掉这一层就是「返回」——面板本身还在原处，滚动位置没动过。 */
    if (b.from === 'ind' || b.from === 'ov'){ closeHist(); return; }
    H.view = 'etf'; H.stk = null;
    document.getElementById('histMask').classList.remove('stk');
    H.code = b.code; H.name = b.name;
    document.getElementById('hName').textContent = b.name || b.code;
    document.getElementById('hCode').textContent = b.code || '';
    H.holdAll = !!b.holdAll;
    H.range = b.range;
    // 成分表重画完之后再回填滚动位置，否则会在空容器上滚 0
    H.pendScroll = b.scrollTop || 0;
    var m = (b.mode === 'hold' || b.mode === 'val') ? b.mode : 'hold';
    setHMode(m, true);
  }
};

/* 个股实时快照：头部现价/涨跌 + 分时卡里的成交额。拿不到不影响画图。
   东财这个接口偶发一次空回复（实测三连里有一次 fetch failed），重试一次就稳。
   港美走 /api/sq：/api/quote 是按 A 股规则拼 secid 的，喂 hk00700 会查成
   不存在的代码，返回一堆空字段而不是报错——那种"看起来有数据"的失败最难发现。 */
function stkQuote(code, cb, tryNo){
  var st = (H.view === 'stk') ? H.stk : null;
  var sym = (st && st.sym) ? st.sym : '';
  var over = /^(hk|gb_)/.test(sym);
  if (!over && (!code || !/^\\d{6}$/.test(code))) return;
  var n = tryNo || 0;
  var url = over ? ('/api/sq?code=' + encodeURIComponent(sym))
    : ('/api/quote?codes=' + code);
  fetch(url).then(function(r){ return r.json(); }).then(function(j){
    var x = over
      ? (j && j.ok && j.px > 0
        ? { f2: j.px, f3: j.chg, f6: j.amt, f18: j.pre, f15: j.hi, f16: j.lo, f17: j.op }
        : null)
      : ((j && j.ok && j.raw && j.raw[0]) ? j.raw[0] : null);
    if (!x){
      if (n < 1) return setTimeout(function(){ stkQuote(code, cb, n + 1); }, 700);
      return;
    }
    if (H.view === 'stk' && H.code === code && H.stk){
      H.stk.amt = +x.f6 || 0;
      H.stk.pre = +x.f18 || 0;
      var p = +x.f2, ch = +x.f3;
      if (p > 0) document.getElementById('hPx').textContent = fnum(p, 3);
      if (isFinite(ch)){
        var el = document.getElementById('hChg');
        el.textContent = fpc(ch);
        el.className = 'ch ' + cc(ch);
      }
      // 分时卡里的成交额是算在 hLegendMin 里的，换完数据得重排一次
      if (H.mode === 'min' && H.m) hLegendMin(-1);
    }
    if (cb) cb(x);
  }).catch(function(){
    if (n < 1) setTimeout(function(){ stkQuote(code, cb, n + 1); }, 700);
  });
}

/* 个股日 K：基线 bin + 增量，接上今天那一根，然后走与 ETF 完全相同的绘制路径 */
function loadStkK(o, code){
  var sym = o.sym;
  document.getElementById('hLeg').innerHTML = '<span>加载中…</span>';
  document.getElementById('hInd').innerHTML = '';
  document.getElementById('hNote').textContent = '';

  fetch('/api/stkhist?code=' + encodeURIComponent(sym)).then(function(r){
    var ct = r.headers.get('Content-Type') || '';
    if (ct.indexOf('json') >= 0) return r.json().then(function(j){ throw new Error(j.error || '读取失败'); });
    return r.arrayBuffer();
  }).then(function(buf){
    if (H.view !== 'stk' || H.code !== code) return;
    var raw = parseHist(buf);
    var last = raw.dates[raw.n - 1];
    return fetch('/api/stkpatch?code=' + encodeURIComponent(sym) + '&from=' + last)
      .then(function(r){ return r.json(); })
      .catch(function(){ return null; })
      .then(function(j){
        if (H.view !== 'stk' || H.code !== code) return;
        var d = stkMerge(raw, j);
        H.raw = d; H.d = d; H.ok = true; H.ext = false;
        hDraw(); hLegend(-1);
        document.getElementById('hNote').textContent = HK_ZOOM_TIP;
        /* 指数/期货没有实时快照：头部用日 K 最后一根收盘顶上，涨幅对前一根 */
        if (!(o.px > 0) && d.n > 1){
          var lc = d.col.close[d.n - 1], pv2 = d.col.close[d.n - 2];
          document.getElementById('hPx').textContent = fnum(lc, 3);
          var ck = pv2 > 0 ? (lc / pv2 - 1) * 100 : null;
          var ce = document.getElementById('hChg');
          if (ck == null){ ce.textContent = ''; ce.className = 'ch'; }
          else { ce.textContent = fpc(ck); ce.className = 'ch ' + cc(ck); }
        }
        stkQuote(code, function(x){
          if (H.view !== 'stk' || H.code !== code) return;
          var p = +x.f2;
          if (!(p > 0)) return;
          var it = { p: p, hi: +x.f15 || 0, lo: +x.f16 || 0, op: +x.f17 || 0, amt: +x.f6 || 0 };
          /* 美股那根要按美东日期接，且必须确认此刻真在交易时段里：
             休市时快照的成交额还是上一交易日的，接上去等于凭空造一根。 */
          var sess = mktSession(sym);
          var ext = (sess && !sess.open) ? null : hPatchToday(d, it, sess);
          if (ext){
            H.d = ext; H.ext = true;
            hDraw(); hLegend(-1);
            document.getElementById('hNote').textContent = hExtNote() + ' ' + HK_ZOOM_TIP;
          }
        });
      });
  }).catch(function(e){
    if (H.view !== 'stk' || H.code !== code) return;
    var msg = e.message || String(e);
    document.getElementById('hLeg').innerHTML = '<span>日 K 读不到</span>';
    document.getElementById('hNote').textContent = /NOT_FOUND|还没生成/.test(msg)
      ? '该股日 K 还没收录（新上市或不在本次范围内），分时照常可看。'
      : '读取失败：' + msg;
  });
}


function findItem(code){
  for (var i = 0; i < DATA.length; i++) if (DATA[i].c === code) return DATA[i];
  return LIVE[code] || null;
}

function hSize(){
  var cv = document.getElementById('histCv');
  if (!cv) return;
  var dpr = window.devicePixelRatio || 1;
  var W = cv.clientWidth || 900, Ht = cv.clientHeight || 460;
  H.cv = cv; H.dpr = dpr; H.W = W; H.Ht = Ht;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(Ht * dpr)){
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(Ht * dpr);
  }
  H.ctx = cv.getContext('2d');
  H.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  if (!H.off){ H.off = document.createElement('canvas'); }
  if (H.off.width !== cv.width || H.off.height !== cv.height){
    H.off.width = cv.width; H.off.height = cv.height;
  }
  H.octx = H.off.getContext('2d');
  H.octx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

/* 折线：遇 NaN 必须断线，否则停牌日的缺口会被连成一条直穿过去的线 */
function hLine(ctx, arr, i0, n, xOf, yFn, color, lw){
  ctx.strokeStyle = color; ctx.lineWidth = lw || 1.3; ctx.beginPath();
  var started = false;
  for (var j = i0; j < n; j++){
    if (!isFinite(arr[j])){ started = false; continue; }
    var X = xOf(j), Y = yFn(arr[j]);
    if (!started){ ctx.moveTo(X, Y); started = true; } else ctx.lineTo(X, Y);
  }
  ctx.stroke();
}

/* 副图定义表。有的指标必须固定量程才读得出来（RSI 的 30/70、%B 的 0~100），
   有的必须跟着数据自适应（ATR 的绝对值在 0.02~2 之间都有，固定量程等于没画）。 */
var SUB_DEF = {
  rsi:  { nm:'RSI14',  col:'#7c5cd6', fixed:[0,100], refs:[30,70],
          arr:function(c){ return c.rsi14; }, fmt:function(v){ return v.toFixed(0); } },
  vr:   { nm:'量比5',  col:'#d68910', refs:[1],
          arr:function(c){ return c.vol_ratio5; }, fmt:function(v){ return v.toFixed(2); } },
  hvol: { nm:'波动率', col:'#4c8dff',
          arr:function(c){ return c.hvol20; }, fmt:function(v){ return v.toFixed(1) + '%'; } },
  atr:  { nm:'ATR14',  col:'#0e9a61',
          arr:function(c){ return c.atr14; }, fmt:function(v){ return v.toFixed(3); } },
  pb:   { nm:'BOLL%B', col:'#d68910', fixed:[0,100], refs:[0,50,100], arr:null,
          fmt:function(v){ return v.toFixed(0); } }
};

/* %B 不在二进制里，用 (收盘-下轨)/(上轨-下轨) 现算，比单独存一列省 4 字节/天 */
function pbArr(c){
  var n = c.close.length, a = new Float32Array(n);
  var bu = c.boll_up, bl = c.boll_low, cl = c.close;
  for (var i = 0; i < n; i++){
    a[i] = (isFinite(bu[i]) && isFinite(bl[i]) && bu[i] > bl[i])
      ? (cl[i] - bl[i]) / (bu[i] - bl[i]) * 100 : NaN;
  }
  return a;
}

function drawSub(ctx, c, i0, n, xOf, padL, plotW, yR, hR){
  var kind = H.sub || 'rsi';
  ctx.font = '9px ui-monospace,Menlo,monospace';
  ctx.lineWidth = 1;

  /* MACD 是双线加柱，量程必须以 0 为轴左右对称，否则金叉死叉看着像在同一个位置 */
  if (kind === 'macd'){
    var dif = c.macd_dif, dea = c.macd_dea, i, mx = 1e-9;
    for (i = i0; i < n; i++){
      if (isFinite(dif[i]) && Math.abs(dif[i]) > mx) mx = Math.abs(dif[i]);
      if (isFinite(dea[i]) && Math.abs(dea[i]) > mx) mx = Math.abs(dea[i]);
      if (isFinite(dif[i]) && isFinite(dea[i]) && Math.abs(dif[i] - dea[i]) > mx) mx = Math.abs(dif[i] - dea[i]);
    }
    mx *= 1.12;
    var y0 = yR + hR / 2;
    var yM = function(v){ return y0 - (v / mx) * (hR / 2); };

    ctx.strokeStyle = '#c9d2e0'; ctx.setLineDash([3,4]);
    ctx.beginPath(); ctx.moveTo(padL, Math.round(y0) + 0.5);
    ctx.lineTo(padL + plotW, Math.round(y0) + 0.5); ctx.stroke();
    ctx.setLineDash([]);

    var bw = Math.max(1, plotW / (n - i0) * 0.6);
    for (i = i0; i < n; i++){
      if (!isFinite(dif[i]) || !isFinite(dea[i])) continue;
      var hv = dif[i] - dea[i], X = xOf(i);
      ctx.fillStyle = hv >= 0 ? 'rgba(217,58,58,.6)' : 'rgba(14,154,97,.6)';
      ctx.fillRect(X - bw / 2, Math.min(yM(hv), y0), bw, Math.max(1, Math.abs(yM(hv) - y0)));
    }
    hLine(ctx, dif, i0, n, xOf, yM, '#d68910', 1.1);
    hLine(ctx, dea, i0, n, xOf, yM, '#4c8dff', 1.1);

    ctx.fillStyle = HC.axis; ctx.textAlign = 'left';
    ctx.textBaseline = 'top'; ctx.fillText(mx.toFixed(2), padL + plotW + 5, yR + 1);
    ctx.textBaseline = 'bottom'; ctx.fillText('-' + mx.toFixed(2), padL + plotW + 5, yR + hR);
    subName(ctx, 'MACD', padL, yR, '#6b7380');
    return;
  }

  var def = SUB_DEF[kind] || SUB_DEF.rsi;
  var arr = (kind === 'pb') ? pbArr(c) : def.arr(c);
  var lo, hi, i, v;
  if (def.fixed){
    lo = def.fixed[0]; hi = def.fixed[1];
  } else {
    lo = Infinity; hi = -Infinity;
    for (i = i0; i < n; i++){
      v = arr[i];
      if (isFinite(v)){ if (v < lo) lo = v; if (v > hi) hi = v; }
    }
    if (!isFinite(lo)){ lo = 0; hi = 1; }
    // 量比、ATR 这类正数指标从 0 起画才看得出「放大了几倍」
    if (lo > 0) lo = 0;
    if (hi <= lo) hi = lo + 1;
    hi += (hi - lo) * 0.12;
  }
  var yS = function(v){ return yR + hR * (hi - v) / (hi - lo); };

  if (def.refs){
    ctx.strokeStyle = '#c9d2e0'; ctx.setLineDash([3,4]);
    for (i = 0; i < def.refs.length; i++){
      var lv = def.refs[i];
      if (lv < lo || lv > hi) continue;
      var yy = Math.round(yS(lv)) + 0.5;
      ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + plotW, yy); ctx.stroke();
      if (kind === 'rsi' && hR >= 74){
        ctx.fillStyle = '#8b93a1'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(String(lv), padL + plotW + 5, yy);
      }
    }
    ctx.setLineDash([]);
  }
  hLine(ctx, arr, i0, n, xOf, yS, def.col, 1.2);

  ctx.fillStyle = HC.axis; ctx.textAlign = 'left';
  ctx.textBaseline = 'top'; ctx.fillText(def.fmt(hi), padL + plotW + 5, yR + 1);
  ctx.textBaseline = 'bottom'; ctx.fillText(def.fmt(lo), padL + plotW + 5, yR + hR);
  subName(ctx, def.nm, padL, yR, def.col);
}

/* 指标名画在图内左上角。放右侧会和上下两个刻度值抢位置——
   副图只有 60px 高时三行标签会叠成一团。 */
function subName(ctx, name, padL, yR, col){
  ctx.save();
  ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.font = '9px ui-monospace,Menlo,monospace';
  ctx.fillStyle = col; ctx.globalAlpha = 0.75;
  ctx.fillText(name, padL + 3, yR + 1);
  ctx.restore();
}

/* ================= 日内分时 =================
   数据来自 /api/min（A 股走新浪 minline，港美走腾讯 minute/usMinute），
   含价格、成交额加权均价、分钟量。

   横轴不用「有几个点画几格」：按市场固定格数，午休不占位，盘中只画已经
   走过的部分。这样早盘打开图不会是一条被拉伸的怪线，而且 10:30 永远在
   图的固定位置——位置本身就是信息。

   三个市场的交易时段不一样，格数必须跟着换（写死 240 会让港美把一整天
   挤进 A 股的两小时里，14:00 之后的点全部叠在右边界上）：
     A 股  09:30–11:30 + 13:00–15:00  240 格
     港股  09:30–12:00 + 13:00–16:00  330 格
     美股  09:30–16:00（美东，连续）    390 格

   价格范围以昨收为中心上下对称。K 线那套「跟着最高最低自适应」在分时上
   是错的：昨收会跑到图边角，一眼看不出此刻是涨是跌。 */

var MC = {
  line:'#2563eb', avg:'#d68910', base:'#b9c0cc', cross:'#8b93a1',
  fillUp:'rgba(217,58,58,.06)', fillDn:'rgba(14,154,97,.06)',
  volUp:'rgba(217,58,58,.42)', volDn:'rgba(14,154,97,.42)'
};
/* 市场时段：MIN_SEG 是 [开, 收] 的分钟数（首尾相接、午休不占格），
   MIN_SLOTS 是各段长度之和，MIN_TICKS 是横轴刻度。 */
var MIN_MKT = 'a';                  // a / hk / us / jp / kr / ft，决定时段、格数和文案
var MIN_FREE = false;               // 等距模式：期货 24 小时连续，没有固定开收盘
var MIN_SEG = [[570, 690], [780, 900]];
var MIN_SLOTS = 240;
var MIN_TICKS = [[0, '09:30'], [60, '10:30'], [120, '11:30/13:00'], [180, '14:00'], [240, '15:00']];
var minTimer = null;

/* 换市场时切横轴。sym 为空即 A 股（ETF 分时也走这条） */
function minSetMarket(sym){
  var s0 = String(sym || '');
  MIN_FREE = false;
  /* 期货：24 小时连续、跨日，没有「开盘几分钟」这种基准，格数按点数走等距模式 */
  if (s0.slice(0, 3) === 'ft_'){
    MIN_MKT = 'ft'; MIN_FREE = true;
    MIN_SEG = [[0, 1]]; MIN_SLOTS = 1; MIN_TICKS = [[0, '']];
    return;
  }
  /* 东京 09:00–11:30 / 12:30–15:30（2024-11 起东证延长到 15:30，日经同步） */
  if (s0 === 'ix_n225'){
    MIN_MKT = 'jp'; MIN_SEG = [[540, 690], [750, 930]]; MIN_SLOTS = 330;
    MIN_TICKS = [[0, '09:00'], [150, '11:30/12:30'], [240, '14:00'], [330, '15:30']];
    return;
  }
  if (s0 === 'ix_ks11'){
    MIN_MKT = 'kr'; MIN_SEG = [[540, 930]]; MIN_SLOTS = 390;
    MIN_TICKS = [[0, '09:00'], [120, '11:00'], [210, '12:30'], [300, '14:00'], [390, '15:30']];
    return;
  }
  var hkM = s0.slice(0, 2) === 'hk' || s0 === 'ix_hstech';
  var usM = s0.slice(0, 3) === 'gb_' || s0 === 'ix_ndx' || s0 === 'ix_spx'
    || s0 === 'ix_dji' || s0 === 'ix_sox';
  MIN_MKT = hkM ? 'hk' : (usM ? 'us' : 'a');
  if (MIN_MKT === 'hk'){
    MIN_SEG = [[570, 720], [780, 960]];
    MIN_SLOTS = 330;
    MIN_TICKS = [[0, '09:30'], [90, '11:00'], [150, '12:00/13:00'], [240, '14:30'], [330, '16:00']];
  } else if (MIN_MKT === 'us'){
    MIN_SEG = [[570, 960]];
    MIN_SLOTS = 390;
    MIN_TICKS = [[0, '09:30'], [60, '10:30'], [195, '12:45'], [330, '15:00'], [390, '16:00']];
  } else {
    MIN_SEG = [[570, 690], [780, 900]];
    MIN_SLOTS = 240;
    MIN_TICKS = [[0, '09:30'], [60, '10:30'], [120, '11:30/13:00'], [180, '14:00'], [240, '15:00']];
  }
}

/* 09:30→0，11:30→120，13:00 也→120（两段接起来），15:00→240；
   港股 12:00→150 接 13:00→150，16:00→330；美股 16:00→390。 */
function minSlot(t){
  var v = (+t.slice(0, 2)) * 60 + (+t.slice(3, 5));
  var acc = 0, i, s, e;
  for (i = 0; i < MIN_SEG.length; i++){
    s = MIN_SEG[i][0]; e = MIN_SEG[i][1];
    if (v <= e) return acc + Math.max(0, Math.min(e - s, v - s));
    acc += e - s;
  }
  return MIN_SLOTS;
}

/* 槽位换算。定盘市场按时刻换格（10:30 永远在正中间，午休不占位）；
   期货走等距模式，直接用点的序号。两者都收在这一处，画线、量柱、十字线
   才不会各算各的。 */
function slotOf(i, t){
  return MIN_FREE ? i : minSlot(t);
}

function loadMin(code){
  // 横轴格数按市场换（A 240 / 港股 330 / 美股 390），换标的时先归位再画
  minSetMarket((H.view === 'stk' && H.stk) ? H.stk.sym : '');
  var it = findItem(code);
  H.m = { code:code, pre:(it && it.pc > 0 ? it.pc : 0), pts:[] };
  document.getElementById('hLeg').innerHTML = '<span>加载中…</span>';
  document.getElementById('hInd').innerHTML = '';
  document.getElementById('hNote').textContent = '';
  document.getElementById('hTabs').style.display = 'none';
  document.getElementById('hSbar').style.display = 'none';
  fetchMinOnce(code, true);
}

function fetchMinOnce(code, first){
  /* 个股视图直接带完整 sym：北交所不带 bj 会被新浪当深市（回空数组），
     港美不带 hk/gb_ 前缀压根认不出市场。ETF 那边仍是 6 位代码。 */
  var q = (H.view === 'stk' && H.stk && H.stk.sym) ? H.stk.sym : code;
  fetch('/api/min?code=' + q).then(function(r){ return r.json(); }).then(function(j){
    if (H.code !== code || H.mode !== 'min') return;   // 期间换了标的或切了模式
    if (!j || !j.ok || !j.pts || !j.pts.length) throw new Error((j && j.error) || '分时无数据');
    var it = findItem(code);
    // 昨收优先取全市场快照（新浪 settlement，全天不变）；个股不在快照里，
    // 用 /api/quote 带回来的 f18；都拿不到才退回当天第一个价格当基准
    /* 昨收按可靠度排：全市场快照（ETF）→ 服务端随分时给的 preClose（指数/期货
       走这条，趋势接口本来就带）→ /api/quote 的 f18（A股/港美个股）→ 首点兜底 */
    var pre = (it && it.pc > 0) ? it.pc
      : (j.pre > 0 ? j.pre
        : ((H.view === 'stk' && H.stk && H.stk.pre > 0) ? H.stk.pre : 0));
    var guess = !pre;
    if (!pre) pre = j.pts[0][1];
    H.m = { code:code, pre:pre, pts:j.pts, guess:guess, src:j.src, day:j.day || '' };
    H.hover = -1;
    // 面板顶部那个现价是打开时的快照，分时每 35 秒会重拉，顺手把它带上——
    // 否则盘中会出现「图走到 4.21 了，顶栏还写着 4.19」的错位
    if (it && it.p > 0){
      document.getElementById('hPx').textContent = fnum(it.p, 3);
      var chEl = document.getElementById('hChg');
      chEl.textContent = fpc(it.chg);
      chEl.className = 'ch ' + cc(it.chg);
    } else if (H.view === 'stk' && H.m.pts.length){
      /* 指数/期货拿不到 /api/quote（那套只认 6 位股票代码），头部现价用分时
         最后一点顶上；涨幅对 j.pre，两者同源，不会和图上 0 轴打架 */
      var lp = H.m.pts[H.m.pts.length - 1][1];
      document.getElementById('hPx').textContent = fnum(lp, 3);
      var chEl2 = document.getElementById('hChg');
      var cp2 = pre > 0 ? (lp / pre - 1) * 100 : null;
      if (cp2 == null){ chEl2.textContent = ''; chEl2.className = 'ch'; }
      else { chEl2.textContent = fpc(cp2); chEl2.className = 'ch ' + cc(cp2); }
    }
    hDraw();
    hLegend(-1);
    document.getElementById('hNote').textContent = minNote();
  }).catch(function(e){
    if (H.code !== code || H.mode !== 'min' || !first) return;
    document.getElementById('hLeg').innerHTML = '';
    document.getElementById('hNote').textContent =
      '分时取不到：' + (e.message || e) + '。这条链路走新浪分时接口，'
      + '上游偶发空回；切到「K线」不受影响，过一会儿再点回来即可。';
    if (H.cv){
      var g = H.cv.getContext('2d');
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, H.cv.width, H.cv.height);
    }
  });
}

function minNote(){
  var m = H.m;
  if (!m) return '';
  var s = '共 ' + m.pts.length + ' 个分钟点，';
  /* 均价线只在第 3 列有值时才画：腾讯美股/CNBC 那几路都不带成交额，
     A 股新浪那路带。按数据判断，别按市场猜。 */
  s += (m.pts.length && !m.pts.some(function (x) { return x[2] > 0; }))
    ? '该源不含成交额，不画均价线；' : '均价线是当日成交额加权（VWAP）；';
  if (m.guess) s += '昨收未取到，基准用当日首个价格代替，涨跌幅仅供参考；';
  /* 周末/假期：日经、KOSPI、费半的最新分时其实是最近一个交易日的。
     不提示的话会被当成今天的分时读——横轴刻度一样，只有日期不同。 */
  if (m.day) {
    var tz = MIN_MKT === 'jp' ? 'Asia/Tokyo'
      : MIN_MKT === 'kr' ? 'Asia/Seoul'
      : MIN_MKT === 'us' ? 'America/New_York'
      : MIN_MKT === 'hk' ? 'Asia/Hong_Kong' : 'Asia/Shanghai';
    var today = '';
    try { today = new Date().toLocaleDateString('en-CA', { timeZone: tz }); } catch (e) {}
    if (today && m.day !== today) {
      s += '图上是最近交易日 ' + m.day.slice(5).replace('-', '/') + ' 的分时，今日休市；';
    }
  }
  if (MIN_MKT === 'ft'){
    s += '期货一天连续二十多小时，横轴按点等距铺开，刻度是实际时刻。';
    return s;
  }
  s += '时段按 ' + (MIN_MKT === 'hk' ? '港股 09:30–12:00 / 13:00–16:00 '
    : MIN_MKT === 'us' ? '美股 09:30–16:00（美东）'
    : MIN_MKT === 'jp' ? '日经 09:00–11:30 / 12:30–15:30（东京）'
    : MIN_MKT === 'kr' ? '韩国 09:00–15:30（首尔）'
    : 'A 股 09:30–11:30 / 13:00–15:00 ')
    + '留白，横轴刻度固定，方便和昨天同一时刻对比。';
  return s;
}

function hDrawMin(){
  hcTheme();
  hSize();
  var W = H.W, Ht = H.Ht, ctx = H.octx, m = H.m;
  if (!W) return;
  ctx.clearRect(0, 0, W, Ht);
  if (!m || !m.pts || !m.pts.length){
    H.ctx.setTransform(1, 0, 0, 1, 0, 0);
    H.ctx.clearRect(0, 0, H.cv.width, H.cv.height);
    return;
  }

  var pts = m.pts, pre = m.pre, n = pts.length, i;
  /* 等距模式：格数 = 点数-1，刻度取首/25%/中/75%/尾，标的是实际时刻。
     期货一天 1156 个点，按 1440 固定格画会挤在左半边，按索引铺满才读得出来。 */
  if (MIN_FREE){
    MIN_SLOTS = Math.max(1, n - 1);
    MIN_TICKS = [0, 0.25, 0.5, 0.75, 1].map(function (f) {
      var q = Math.round(f * (n - 1));
      return [q, pts[q][0]];
    });
  }
  var padL = 46, padR = 58, padT = 10, padB = 16;
  var plotW = Math.max(40, W - padL - padR);
  var bodyH = Ht - padT - padB;
  /* 有些源不给分钟量：东财对指数只在个别点回累计值（211 个点里只有 2 个有数），
     期货那份干脆全是 0。这时候把量区收掉、价格占满整块，比留一条空带子像样。 */
  var volN = 0;
  for (i = 0; i < n; i++) if (pts[i][3] > 0) volN++;
  var showVol = volN >= n * 0.2;
  var hV = showVol ? Math.round(bodyH * 0.22) : 0;
  var hP = showVol ? bodyH - hV - 10 : bodyH;
  var yP = padT, yV = showVol ? padT + hP + 10 : padT + hP;

  var dmax = 0, hi = -Infinity, lo = Infinity, vs = [];
  for (i = 0; i < n; i++){
    var p = pts[i][1], a = pts[i][2], vv = pts[i][3];
    if (p > hi) hi = p;
    if (p < lo) lo = p;
    if (Math.abs(p - pre) > dmax) dmax = Math.abs(p - pre);
    if (a > 0 && Math.abs(a - pre) > dmax) dmax = Math.abs(a - pre);
    if (vv > 0) vs.push(vv);
  }
  if (!(dmax > 0)) dmax = pre * 0.005 || 0.01;
  dmax *= 1.1;
  var pmin = pre - dmax, pmax = pre + dmax;

  /* 量柱刻度取 95 分位而不是最大值：开盘第一分钟含集合竞价，量常是平时的
     4~10 倍，用最大值当上限会让其余 239 根全部贴地，等于没画量。超出刻度
     的柱截断到顶部并描一道白边，表示这根已经出界。 */
  vs.sort(function(x, y){ return x - y; });
  var vmax = vs.length ? vs[Math.min(vs.length - 1, Math.floor(vs.length * 0.95))] : 1;
  if (!(vmax > 0)) vmax = 1;

  function xOf(sl){ return padL + (sl / MIN_SLOTS) * plotW; }
  function yOf(q){ return yP + hP * (pmax - q) / (pmax - pmin); }
  function yVol(v){ return yV + hV * (1 - Math.min(v, vmax) / vmax); }

  /* --- 网格按涨跌幅整档画（±0.5% / ±1% …），而不是把价格区间等分：
     等分出来是 4.132 / 4.154 / 4.196 这种数，既不好读也对不上盘口整数位 --- */
  var spanPct = pre > 0 ? dmax / pre * 100 : 1;
  var stepPct = spanPct > 8 ? 5 : spanPct > 4 ? 2 : spanPct > 2 ? 1 : 0.5;
  var kMax = pre > 0 ? Math.floor(spanPct / stepPct) : 1;
  if (kMax < 1) kMax = 1;

  ctx.font = '10px ui-monospace,Menlo,monospace';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 1;
  for (var j = -kMax; j <= kMax; j++){
    var pv = pre * (1 + j * stepPct / 100);
    if (pv < pmin || pv > pmax) continue;
    var yy = Math.round(yOf(pv)) + 0.5;
    if (j !== 0){                       // 0 档由昨收虚线代表，不重复画
      ctx.strokeStyle = HC.grid;
      ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + plotW, yy); ctx.stroke();
    }
    var upC = j > 0, dnC = j < 0;
    ctx.textAlign = 'right';
    ctx.fillStyle = upC ? 'rgba(217,58,58,.85)' : dnC ? 'rgba(14,154,97,.85)' : HC.axis;
    ctx.fillText((j > 0 ? '+' : '') + (j * stepPct).toFixed(2) + '%', padL - 6, yy);
    ctx.textAlign = 'left';
    ctx.fillStyle = upC ? HC.up : dnC ? HC.dn : HC.axis;
    ctx.fillText(pv.toFixed(pre < 10 ? 3 : 2), padL + plotW + 8, yy);
  }

  /* --- 昨收基准线 --- */
  var yb = Math.round(yOf(pre)) + 0.5;
  ctx.strokeStyle = MC.base; ctx.setLineDash([4, 3]); ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(padL, yb); ctx.lineTo(padL + plotW, yb); ctx.stroke();
  ctx.setLineDash([]);

  /* --- 分钟量 --- */
  var bw = Math.max(1, (plotW / (MIN_SLOTS + 1)) * 0.7);
  for (i = 0; showVol && i < n; i++){
    var v = pts[i][3];
    if (!(v > 0)) continue;
    var rise = i === 0 ? pts[i][1] >= pre : pts[i][1] >= pts[i - 1][1];
    ctx.fillStyle = rise ? MC.volUp : MC.volDn;
    var y0 = yVol(v), x0 = xOf(slotOf(i, pts[i][0])) - bw / 2;
    ctx.fillRect(x0, y0, bw, Math.max(1, yV + hV - y0));
    if (v > vmax){
      ctx.fillStyle = 'rgba(255,255,255,.9)';
      ctx.fillRect(x0, y0, bw, 1);
    }
  }

  /* --- 涨跌两色填充：昨收以上红、以下绿。
     和「现价涨了所以整块涂红」不同——分时图要看的是此刻在基准的哪一侧，
     而不是收盘那一瞬间的方向。 --- */
  function fillSide(yTop, yBot, color){
    ctx.save();
    ctx.beginPath(); ctx.rect(padL, yTop, plotW, Math.max(0, yBot - yTop)); ctx.clip();
    ctx.beginPath();
    ctx.moveTo(xOf(slotOf(0, pts[0][0])), yb);
    for (var q = 0; q < n; q++) ctx.lineTo(xOf(slotOf(q, pts[q][0])), yOf(pts[q][1]));
    ctx.lineTo(xOf(slotOf(n - 1, pts[n - 1][0])), yb);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }
  fillSide(yP, yb, MC.fillUp);
  fillSide(yb, yV + hV, MC.fillDn);

  /* --- 均价线（VWAP） --- */
  var started = false;
  ctx.strokeStyle = MC.avg; ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (i = 0; i < n; i++){
    if (!(pts[i][2] > 0)) continue;
    var ax = xOf(slotOf(i, pts[i][0])), ay = yOf(pts[i][2]);
    if (!started){ ctx.moveTo(ax, ay); started = true; } else ctx.lineTo(ax, ay);
  }
  ctx.stroke();

  /* --- 价格线 --- */
  ctx.strokeStyle = MC.line; ctx.lineWidth = 1.6; ctx.lineJoin = 'round';
  ctx.beginPath();
  for (i = 0; i < n; i++){
    var lx = xOf(slotOf(i, pts[i][0])), ly = yOf(pts[i][1]);
    if (i === 0) ctx.moveTo(lx, ly); else ctx.lineTo(lx, ly);
  }
  ctx.stroke();

  /* --- 最新点：收盘后也保留，方便看收在哪 --- */
  var lastP = pts[n - 1][1];
  var up = lastP >= pre;
  // 末端点往左收一格：15:00 那一点正好落在绘图区右边界，
  // 光晕会压到右侧的价格刻度上，看起来像刻度被涂花了
  var xe = Math.min(xOf(slotOf(n - 1, pts[n - 1][0])), padL + plotW - 2), ye = yOf(lastP);
  ctx.beginPath(); ctx.arc(xe, ye, 5, 0, Math.PI * 2);
  ctx.fillStyle = up ? 'rgba(217,58,58,.16)' : 'rgba(14,154,97,.16)';
  ctx.fill();
  ctx.beginPath(); ctx.arc(xe, ye, 2.6, 0, Math.PI * 2);
  ctx.fillStyle = up ? HC.up : HC.dn;
  ctx.fill();

  /* --- 时间轴 --- */
  ctx.fillStyle = HC.axis; ctx.textBaseline = 'top';
  ctx.font = '10px ui-monospace,Menlo,monospace';
  // 窄屏只留首/中/尾三个刻度，否则文字会挤成一团
  var marks = plotW < 560
    ? [MIN_TICKS[0], MIN_TICKS[Math.floor(MIN_TICKS.length / 2)], MIN_TICKS[MIN_TICKS.length - 1]]
    : MIN_TICKS;
  for (var t = 0; t < marks.length; t++){
    ctx.textAlign = t === 0 ? 'left' : (t === marks.length - 1 ? 'right' : 'center');
    ctx.fillText(marks[t][1], xOf(marks[t][0]), yV + hV + 4);
  }

  H.mgeo = { padL:padL, plotW:plotW, yP:yP, hP:hP, yV:yV, hV:hV, showVol:showVol,
             pmin:pmin, pmax:pmax, vmax:vmax, pre:pre, pts:pts };

  H.ctx.setTransform(1, 0, 0, 1, 0, 0);
  H.ctx.clearRect(0, 0, H.cv.width, H.cv.height);
  H.ctx.setTransform(H.dpr, 0, 0, H.dpr, 0, 0);
  H.ctx.drawImage(H.off, 0, 0, W, Ht);
  if (H.hover >= 0) hCrossMin(H.hover);
}

/* 鼠标 x → 最近的分时点索引。点数 ≤ 240，直接扫比二分更快也更不容易写错 */
function minIdxAt(x){
  var g = H.mgeo;
  if (!g) return -1;
  var s = (x - g.padL) / g.plotW * MIN_SLOTS;
  var pts = g.pts, best = -1, bd = 1e9;
  for (var i = 0; i < pts.length; i++){
    var d = Math.abs(slotOf(i, pts[i][0]) - s);
    if (d < bd){ bd = d; best = i; }
  }
  return best;
}

function hCrossMin(idx){
  var g = H.mgeo, ctx = H.ctx, m = H.m;
  if (!g || !m || !m.pts) return;
  var pts = g.pts;
  if (idx < 0 || idx >= pts.length) return;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, H.cv.width, H.cv.height);
  ctx.setTransform(H.dpr, 0, 0, H.dpr, 0, 0);
  ctx.drawImage(H.off, 0, 0, H.W, H.Ht);

  var pt = pts[idx];
  var slot = slotOf(idx, pt[0]);
  var x = Math.round(g.padL + (slot / MIN_SLOTS) * g.plotW) + 0.5;
  var yTop = g.yP, yBot = g.yV + g.hV;

  ctx.strokeStyle = MC.cross; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
  ctx.beginPath(); ctx.moveTo(x, yTop); ctx.lineTo(x, yBot); ctx.stroke();

  var py = Math.round(g.yP + g.hP * (g.pmax - pt[1]) / (g.pmax - g.pmin)) + 0.5;
  ctx.beginPath(); ctx.moveTo(g.padL, py); ctx.lineTo(g.padL + g.plotW, py); ctx.stroke();
  ctx.setLineDash([]);

  // 右侧价格牌
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(g.padL + g.plotW + 2, py - 7, 54, 14);
  ctx.fillStyle = '#15181d';
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.font = '10px ui-monospace,Menlo,monospace';
  ctx.fillText(fnum(pt[1], 3), g.padL + g.plotW + 5, py);

  // 该点的圆点
  ctx.beginPath(); ctx.arc(x, py, 2.4, 0, Math.PI * 2);
  ctx.fillStyle = MC.line; ctx.fill();

  hLegendMin(idx);
}

function hLegendMin(idx){
  var m = H.m, g = H.mgeo;
  var leg = document.getElementById('hLeg');
  var ind = document.getElementById('hInd');
  if (!m || !m.pts || !m.pts.length){ leg.innerHTML = ''; ind.innerHTML = ''; return; }
  var pts = m.pts, pre = m.pre, n = pts.length, i;

  var hi = -Infinity, lo = Infinity, sumV = 0, last = pts[n - 1][1];
  for (i = 0; i < n; i++){
    if (pts[i][1] > hi) hi = pts[i][1];
    if (pts[i][1] < lo) lo = pts[i][1];
    if (pts[i][3] > 0) sumV += pts[i][3];
  }
  var pctOf = function(q){ return pre > 0 ? (q / pre - 1) * 100 : NaN; };
  var volTxt = function(v){
    if (!(v > 0)) return '-';
    if (v >= 1e8) return (v / 1e8).toFixed(2) + ' 亿股';
    if (v >= 1e4) return (v / 1e4).toFixed(0) + ' 万股';
    return v + ' 股';
  };
  var posIn = (hi > lo) ? (last - lo) / (hi - lo) * 100 : 50;

  if (idx >= 0 && idx < n){
    var pt = pts[idx];
    var dev = pt[2] > 0 ? (pt[1] / pt[2] - 1) * 100 : NaN;
    leg.innerHTML =
      '<span>时刻 <b>' + pt[0] + '</b></span>'
      + '<span>价 <b class="' + cc(pctOf(pt[1])) + '">' + fnum(pt[1], 3) + '</b>'
      + ' <b class="' + cc(pctOf(pt[1])) + '">' + fpc(pctOf(pt[1])) + '</b></span>'
      + '<span>均价 <b>' + (pt[2] > 0 ? fnum(pt[2], 3) : '-') + '</b></span>'
      + '<span>偏离 <b class="' + cc(dev) + '">' + (isFinite(dev) ? fpc(dev) : '-') + '</b></span>'
      + '<span>分钟量 <b>' + volTxt(pt[3]) + '</b></span>';
  } else {
    leg.innerHTML =
      '<span>现价 <b class="' + cc(pctOf(last)) + '">' + fnum(last, 3) + '</b>'
      + ' <b class="' + cc(pctOf(last)) + '">' + fpc(pctOf(last)) + '</b></span>'
      + '<span>日内高 <b>' + fnum(hi, 3) + '</b> <b class="up">' + fpc(pctOf(hi)) + '</b></span>'
      + '<span>日内低 <b>' + fnum(lo, 3) + '</b> <b class="dn">' + fpc(pctOf(lo)) + '</b></span>'
      + '<span>昨收 <b>' + fnum(pre, 3) + '</b></span>'
      + '<span>振幅 <b>' + (pre > 0 ? fpc((hi - lo) / pre * 100) : '-') + '</b></span>';
  }

  // 小卡：把分时里真正能用的几个数摊开，凑不出 7 个就不凑
  var vwap = 0;
  for (i = 0; i < n; i++) if (pts[i][2] > 0) vwap = pts[i][2];
  var devNow = vwap > 0 ? (last / vwap - 1) * 100 : NaN;
  var card = function(k, v, s, cls){
    return '<div class="i"><div class="k">' + k + '</div><div class="v ' + (cls || '') + '">'
      + v + '</div><div class="s">' + (s || '') + '</div></div>';
  };
  var posTxt = posIn >= 70 ? '贴近日内高位' : posIn <= 30 ? '贴近日内低位' : '日内中枢';
  ind.innerHTML =
    card('日内位置', posIn.toFixed(0) + '%', posTxt)
    + card('均价偏离', isFinite(devNow) ? fpc(devNow) : '-',
        !isFinite(devNow) ? '无均价线' :
          (devNow > 0.15 ? '价在均价上' : devNow < -0.15 ? '价在均价下' : '贴着均价走'), cc(devNow))
    + card('振幅', pre > 0 ? fpc((hi - lo) / pre * 100) : '-', fnum(hi, 3) + ' / ' + fnum(lo, 3))
    + card('分钟点数', String(n), n >= MIN_SLOTS ? '已走完整日' : '盘中 ' + Math.round(n / MIN_SLOTS * 100) + '%')
    + card('成交额', (function(){
        // 个股不在全市场 ETF 快照里，用它自己那次 /api/quote 的成交额
        if (H.view === 'stk' && H.stk && H.stk.amt > 0) return famt(H.stk.amt);
        var it = findItem(H.code);
        return it && it.amt > 0 ? famt(it.amt) : '—';
      })(), H.view === 'stk'
        /* 指数和期货那份分时不带成交额（东财只给价格和量，部分还不给量），
           与其写「当日累计 —」不如说清楚为什么没有 */
        ? (MIN_MKT === 'jp' || MIN_MKT === 'kr' || MIN_MKT === 'ft'
            ? '该源不提供' : '当日' + (MIN_MKT === 'hk' ? '（港元）' : MIN_MKT === 'us' ? '（美元）' : '累计'))
        : '全市场快照口径');
}

/* 前复权视图。
   ETF 的 close 存的是原始成交价（为了和券商软件对得上），adj_ratio 是
   「相对最新日」的复权比率——折算日会出现 1:3 的假断崖（588200 在
   2026-07-21 折算，3.539 → 1.349，看图像 -62%，实际 +12.2%）。
   股票源本身就是前复权（东财 fqt=1 / 腾讯 qfq），adj_ratio 恒为 1，
   乘不乘都一样。这里统一乘，K 线 / 涨跌 / 区间统计全部走复权口径；
   均线、布林、RSI 在数据层本来就是复权价算的，不再重复乘。
   H.adj=false 时原样返回 d.col（看当日真实成交价）。 */
function hBarView(d){
  if (H._vD === d && H._vAdj === H.adj) return H._v;
  var c = d.col, n = d.n, a = c.adj_ratio, v = c, j;
  if (!H.adj || !a){
    v = c;
    /* 原始口径下均线/布林也得换回原始价重算：数据层那两列是复权口径，
       588200 折算前 K 线在 5.2、均线却画在 0.88，等于两条线各说各的。 */
    if (!H.adj && a){
      var m20 = new Float32Array(n), m60 = new Float32Array(n),
          bu0 = new Float32Array(n), bl0 = new Float32Array(n);
      for (j = 0; j < n; j++){
        m20[j] = hMeanEnd(c.close, j, 20);
        m60[j] = hMeanEnd(c.close, j, 60);
        var sd0 = hStdEnd(c.close, j, 20);
        bu0[j] = (isFinite(m20[j]) && isFinite(sd0)) ? m20[j] + 2 * sd0 : NaN;
        bl0[j] = (isFinite(m20[j]) && isFinite(sd0)) ? m20[j] - 2 * sd0 : NaN;
      }
      v = {
        open:c.open, high:c.high, low:c.low, close:c.close,
        volume:c.volume, amount:c.amount, adj_ratio:a,
        ma20:m20, ma60:m60, rsi14:c.rsi14,
        macd_dif:c.macd_dif, macd_dea:c.macd_dea,
        boll_up:bu0, boll_low:bl0,
        atr14:c.atr14, hvol20:c.hvol20, vol_ratio5:c.vol_ratio5,
      };
    }
  } else {
    var o = new Float32Array(n), h = new Float32Array(n),
        l = new Float32Array(n), cl = new Float32Array(n), i, k;
    for (i = 0; i < n; i++){
      k = (isFinite(a[i]) && a[i] > 0) ? a[i] : 1;
      o[i] = c.open[i] * k; h[i] = c.high[i] * k;
      l[i] = c.low[i] * k;  cl[i] = c.close[i] * k;
    }
    v = {
      open:o, high:h, low:l, close:cl,
      volume:c.volume, amount:c.amount, adj_ratio:a,
      ma20:c.ma20, ma60:c.ma60, rsi14:c.rsi14,
      macd_dif:c.macd_dif, macd_dea:c.macd_dea,
      boll_up:c.boll_up, boll_low:c.boll_low,
      atr14:c.atr14, hvol20:c.hvol20, vol_ratio5:c.vol_ratio5,
    };
  }
  H._v = v; H._vD = d; H._vAdj = H.adj;
  return v;
}

function hDraw(){
  hcTheme();
  if (H.mode === 'min') return hDrawMin();
  // 成分档下画布是 display:none，再画只会白烧 CPU，还会把隐藏画布上的旧图刷新
  if (H.mode === 'hold') return;
  var d = H.d;
  if (!d || !H.W) return;
  hSize();

  var W = H.W, Ht = H.Ht, ctx = H.octx;
  var n = d.n, rng = H.range || n;
  var i0 = Math.max(0, n - rng), cnt = n - i0;

  ctx.clearRect(0, 0, W, Ht);
  if (cnt < 2){
    H.ctx.clearRect(0, 0, W, Ht);
    document.getElementById('hNote').textContent = '历史数据不足 2 个交易日，无法绘图';
    return;
  }

  var padL = 2, padR = 56, padT = 8, padB = 15;
  var plotW = W - padL - padR;
  var bodyH = Ht - padT - padB;
  var hP = Math.round(bodyH * 0.58);
  var hV = Math.round(bodyH * 0.14);
  var hR = bodyH - hP - hV - 14;
  var yP = padT, yV = padT + hP + 6, yR = yV + hV + 8;

  var c = hBarView(d);
  var o = c.open, hi = c.high, lo = c.low, cl = c.close, vol = c.volume;
  var m20 = c.ma20, m60 = c.ma60, bu = c.boll_up, bl = c.boll_low;

  var pmin = Infinity, pmax = -Infinity, vmax = 0, i, vv;
  for (i = i0; i < n; i++){
    if (isFinite(lo[i]) && lo[i] < pmin) pmin = lo[i];
    if (isFinite(hi[i]) && hi[i] > pmax) pmax = hi[i];
    if (isFinite(vol[i]) && vol[i] > vmax) vmax = vol[i];
  }
  /* 均线与布林只在「离价格区间不远」时才参与定标。滚动窗口的均值必然落在
     窗口的最高最低之间，一条 ma20 跑到 1.0（同期价格 28）只可能是那一列
     坏了——2026-12-03 的纵轴 -0.200~32.21 就是这么被打穿的，图上还多出
     一条从顶部直插到底的竖线（就是那条掉到 1.0 的均线）。留 0.5×~1.5×
     的余量，给布林上下轨这种会略微越界的指标。 */
  var gl = (isFinite(pmin) && pmin > 0) ? pmin * 0.5 : -Infinity;
  var gh = (isFinite(pmax) && pmax > 0) ? pmax * 1.5 : Infinity;
  for (i = i0; i < n; i++){
    if (isFinite(m20[i]) && m20[i] >= gl && m20[i] <= gh){
      if (m20[i] < pmin) pmin = m20[i];
      if (m20[i] > pmax) pmax = m20[i];
    }
    if (isFinite(m60[i]) && m60[i] >= gl && m60[i] <= gh){
      if (m60[i] < pmin) pmin = m60[i];
      if (m60[i] > pmax) pmax = m60[i];
    }
    if (H.ov.boll && isFinite(bu[i]) && isFinite(bl[i])){
      if (bu[i] >= gl && bu[i] < pmin) pmin = bu[i];
      if (bl[i] <= gh && bl[i] > pmax) pmax = bl[i];
    }
  }
  if (!isFinite(pmin) || !isFinite(pmax) || pmax <= pmin){ pmin = 0; pmax = 1; }
  var pad = (pmax - pmin) * 0.04;
  pmin -= pad; pmax += pad;
  if (vmax <= 0) vmax = 1;

  var bw = plotW / cnt;
  var ew = Math.max(1, Math.min(bw * 0.68, 12));
  function xOf(i){ return padL + (i - i0 + 0.5) * bw; }
  function yPx(p){ return yP + hP * (pmax - p) / (pmax - pmin); }
  function yVx(v){ return yV + hV * (1 - v / vmax); }

  /* --- 网格与价格刻度 --- */
  ctx.strokeStyle = HC.grid; ctx.lineWidth = 1;
  ctx.font = '10px ' + 'ui-monospace,Menlo,monospace';
  ctx.textBaseline = 'middle';
  for (var k = 0; k <= 4; k++){
    var pv = pmin + (pmax - pmin) * k / 4;
    var yy = Math.round(yPx(pv)) + 0.5;
    ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(padL + plotW, yy); ctx.stroke();
    ctx.fillStyle = HC.axis;
    ctx.textAlign = 'left';
    ctx.fillText(pv.toFixed(pv < 10 ? 3 : 2), padL + plotW + 5, yy);
  }

  /* --- 成交量 --- */
  for (i = i0; i < n; i++){
    if (!isFinite(vol[i]) || vol[i] <= 0) continue;
    // 量柱跟着 K 线染色，K 线跟涨跌（昨收基准）走，不跟「开 vs 收」走
    var cUp = (i > 0 && isFinite(cl[i - 1])) ? cl[i] >= cl[i - 1] : cl[i] >= o[i];
    ctx.fillStyle = cUp ? 'rgba(217,58,58,.55)' : 'rgba(14,154,97,.55)';
    var x0 = xOf(i) - ew / 2, hgt = yV + hV - yVx(vol[i]);
    ctx.fillRect(x0, yVx(vol[i]), ew, Math.max(1, hgt));
  }
  ctx.fillStyle = HC.axis; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
  ctx.fillText(famt(vmax), padL + plotW + 5, yV + hV - 3);

  /* --- K 线 --- */
  for (i = i0; i < n; i++){
    if (!isFinite(o[i]) || !isFinite(cl[i])) continue;
    // 红绿是「涨跌」不是「阴阳」：跳空低开但收回开盘上方，只要没回到昨收，
    // 这根仍然是跌的，必须画绿。首根没有前收才退回开盘价。
    var up = (i > 0 && isFinite(cl[i - 1])) ? cl[i] >= cl[i - 1] : cl[i] >= o[i];
    var col = up ? HC.up : HC.dn;
    var xc = xOf(i);
    ctx.strokeStyle = col; ctx.fillStyle = col;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(xc) + 0.5, yPx(hi[i]));
    ctx.lineTo(Math.round(xc) + 0.5, yPx(lo[i]));
    ctx.stroke();
    var y1 = yPx(Math.max(o[i], cl[i])), y2 = yPx(Math.min(o[i], cl[i]));
    var bh = Math.max(1, y2 - y1);
    ctx.fillRect(xc - ew / 2, y1, ew, bh);
  }

  /* --- 均线 / 布林带 ---
     必须传入各自的纵轴映射：早期版本把 RSI 也用 yPx 画，结果
     28~65 的数值被映射到价格刻度之外，整条线飞到画布上方看不见。 */
  if (H.ov.ma){
    hLine(ctx, m60, i0, n, xOf, yPx, HC.ma60, 1.3);
    hLine(ctx, m20, i0, n, xOf, yPx, HC.ma20, 1.3);
  }
  if (H.ov.boll){
    hLine(ctx, bu, i0, n, xOf, yPx, HC.boll, 1);
    hLine(ctx, bl, i0, n, xOf, yPx, HC.boll, 1);
  }

  /* --- 副图：可切换，映射与主图完全独立 --- */
  drawSub(ctx, c, i0, n, xOf, padL, plotW, yR, hR);

  /* --- 时间轴 --- */
  ctx.fillStyle = HC.axis; ctx.textBaseline = 'top';
  // 窄屏放 5 个日期会叠在一起，按绘图宽度降级
  var ticks = Math.min(plotW < 300 ? 3 : (plotW < 520 ? 4 : 5), cnt);
  for (var t = 0; t < ticks; t++){
    var idx = i0 + Math.round((cnt - 1) * t / Math.max(1, ticks - 1));
    var dvi = d.dates[idx];
    var label = stkOkYmd(dvi) ? String(dvi).slice(0, 4) + '-' + String(dvi).slice(4, 6) : '';
    ctx.textAlign = t === 0 ? 'left' : (t === ticks - 1 ? 'right' : 'center');
    var tx = Math.max(padL, Math.min(padL + plotW, xOf(idx)));
    ctx.fillText(label, tx, Ht - padB + 2);
  }

  H.geo = { i0:i0, cnt:cnt, padL:padL, plotW:plotW, bw:bw, yP:yP, hP:hP,
            yV:yV, hV:hV, yR:yR, hR:hR, pmin:pmin, pmax:pmax };

  H.ctx.setTransform(1,0,0,1,0,0);
  H.ctx.clearRect(0, 0, H.cv.width, H.cv.height);
  H.ctx.setTransform(H.dpr, 0, 0, H.dpr, 0, 0);
  H.ctx.drawImage(H.off, 0, 0, W, Ht);
  if (H.hover >= 0) hCross(H.hover);
}

function hCross(idx){
  if (H.mode === 'min') return hCrossMin(idx);
  var d = H.d, g = H.geo, ctx = H.ctx;
  if (!d || !g) return;
  var i0 = g.i0, i1 = g.i0 + g.cnt;
  if (idx < i0 || idx >= i1) return;

  ctx.setTransform(1,0,0,1,0,0);
  ctx.clearRect(0, 0, H.cv.width, H.cv.height);
  ctx.setTransform(H.dpr, 0, 0, H.dpr, 0, 0);
  ctx.drawImage(H.off, 0, 0, H.W, H.Ht);

  var x = g.padL + (idx - i0 + 0.5) * g.bw;
  var c = hBarView(d);
  var yTop = g.yP, yBot = g.yR + g.hR;
  ctx.strokeStyle = HC.cross; ctx.lineWidth = 1; ctx.setLineDash([3,3]);
  ctx.beginPath();
  ctx.moveTo(Math.round(x) + 0.5, yTop); ctx.lineTo(Math.round(x) + 0.5, yBot);
  ctx.stroke();
  ctx.setLineDash([]);

  // 收盘价横线
  if (isFinite(c.close[idx])){
    var yy = Math.round(g.yP + g.hP * (g.pmax - c.close[idx]) / (g.pmax - g.pmin)) + 0.5;
    ctx.beginPath(); ctx.moveTo(g.padL, yy); ctx.lineTo(g.padL + g.plotW, yy); ctx.stroke();
    ctx.fillStyle = '#ffffff';
    var lab = fnum(c.close[idx], 3);
    ctx.fillRect(g.padL + g.plotW + 2, yy - 7, 50, 14);
    ctx.fillStyle = '#15181d'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.font = '10px ui-monospace,Menlo,monospace';
    ctx.fillText(lab, g.padL + g.plotW + 6, yy);
  }
  hLegend(idx);
}

function hLegend(idx){
  if (H.mode === 'min') return hLegendMin(idx);
  var d = H.d;
  if (!d){ document.getElementById('hInd').innerHTML = ''; return; }
  hInd(idx);
  var leg = document.getElementById('hLeg');
  var c = hBarView(d), n = d.n;

  if (idx < 0){
    // 区间概览
    var rng = H.range || n, i0 = Math.max(0, n - rng);
    var first = c.close[i0], last = c.close[n - 1];
    var hi = -Infinity, lo = Infinity;
    for (var i = i0; i < n; i++){
      if (c.high[i] > hi) hi = c.high[i];
      if (c.low[i] < lo) lo = c.low[i];
    }
    /* first/last 取自复权视图，ret 已经是复权口径；原始口径按
       原始收益 = (1+复权收益) × a0/a1 - 1 反推。159922 曾因把折算
       算成暴跌显示 -56%，实际复权后是正收益，两个口径都要能看到。 */
    var ret = (isFinite(first) && first > 0) ? (last / first - 1) * 100 : NaN;
    var ar = c.adj_ratio, r0 = ar ? ar[i0] : 1, r1 = ar ? ar[n - 1] : 1;
    /* ret 跟随视图口径（复权模式下是复权收益，原始模式下是原始收益），
       另一口径按「(1+r)×系数」换算：复权→原始乘 a0/a1，原始→复权乘 a1/a0。
       之前固定用 a0/a1，切到原始后把两侧算成了同一个方向，图例出现
       「-85.21% 原始 / -56.44% 复权」两个都比真实值偏——正确是 -56.44 / +28.24。 */
    var ret2 = (isFinite(ret) && isFinite(r0) && r0 > 0 && isFinite(r1) && r1 > 0)
      ? ((1 + ret / 100) * (H.adj ? (r0 / r1) : (r1 / r0)) - 1) * 100 : NaN;
    var adjSpan = (isFinite(r0) && r0 > 0 && isFinite(r1)) ? Math.abs(r0 / r1 - 1) * 100 : 0;
    var retHtml;
    if (adjSpan >= 0.5 && isFinite(ret2)){
      retHtml = H.adj
        ? '<span>累计 <b class="' + cc(ret) + '">' + fpc(ret) + '</b> 复权'
          + '<span style="color:var(--txt3)"> / ' + fpc(ret2) + ' 原始</span></span>'
        : '<span>累计 <b class="' + cc(ret) + '">' + fpc(ret) + '</b> 原始'
          + '<span style="color:var(--txt3)"> / ' + fpc(ret2) + ' 复权</span></span>';
    } else {
      retHtml = '<span>累计 <b class="' + cc(ret) + '">' + fpc(ret) + '</b></span>';
    }
    leg.innerHTML =
      '<span>区间 <b>' + (n - i0) + '</b> 个交易日</span>'
      + retHtml
      + '<span>最高 <b>' + fnum(hi,3) + '</b></span>'
      + '<span>最低 <b>' + fnum(lo,3) + '</b></span>'
      + '<span><i style="background:' + HC.ma20 + '"></i>MA20 <b>' + fnum(c.ma20[n-1],3) + '</b></span>'
      + '<span><i style="background:' + HC.ma60 + '"></i>MA60 <b>' + fnum(c.ma60[n-1],3) + '</b></span>'
      + '<span>RSI14 <b>' + fnum(c.rsi14[n-1],1) + '</b></span>';
    return;
  }

  /* 日期只认 8 位 yyyymmdd。原来直接 slice 三段，一行坏数据会被切成
     「1068-98-15」这种看着像日期、其实不是的东西——比空着更误导。 */
  var dvv = d.dates[idx];
  var dt = stkOkYmd(dvv)
    ? String(dvv).slice(0,4) + '-' + String(dvv).slice(4,6) + '-' + String(dvv).slice(6,8)
    : '日期异常';
  var chg = hChgPct(c, idx);
  var hc = HC.up;
  leg.innerHTML =
    '<span style="color:var(--txt)"><b>' + dt + '</b></span>'
    + '<span>开 <b>' + fnum(c.open[idx],3) + '</b></span>'
    + '<span>高 <b>' + fnum(c.high[idx],3) + '</b></span>'
    + '<span>低 <b>' + fnum(c.low[idx],3) + '</b></span>'
    + '<span>收 <b class="' + cc(chg) + '">' + fnum(c.close[idx],3) + '</b></span>'
    + '<span>涨跌 <b class="' + cc(chg) + '">' + fpc(chg) + '</b></span>'
    + '<span>量 <b>' + famt(c.volume[idx]) + '</b></span>'
    + '<span>额 <b>' + famt(c.amount[idx]) + '</b></span>'
    + '<span>RSI <b>' + fnum(c.rsi14[idx],1) + '</b></span>';
}

/* 指标明细：把 17 个字段里最能看的那几个摊开成小卡。
   hover 时跟着游标走，不 hover 就是最后一根。 */
function hInd(idx){
  var el = document.getElementById('hInd');
  var d = H.d;
  if (!d){ el.innerHTML = ''; return; }
  var c = hBarView(d), n = d.n;
  var i = (idx >= 0 && idx < n) ? idx : n - 1;
  var px = c.close[i];

  /* key 用来标记「当前副图画的就是这张卡」，切换副图时跟着高亮 */
  function cell(k, v, s, cls, key){
    var on = key && (key === H.sub || (H.sub === 'macd' && key === 'dea'));
    return '<div class="i' + (on ? ' on' : '') + '"><div class="k">' + k + '</div>'
      + '<div class="v' + (cls ? ' ' + cls : '') + '">' + v + '</div>'
      + (s ? '<div class="s">' + s + '</div>' : '') + '</div>';
  }
  var out = '';

  // 均线：值 + 当前价相对均线的偏离
  var m20 = c.ma20 ? c.ma20[i] : NaN, m60 = c.ma60 ? c.ma60[i] : NaN;
  out += cell('MA20', fnum(m20, 3),
    isFinite(m20) && m20 > 0 ? fpc((px / m20 - 1) * 100) : '-',
    isFinite(m20) && m20 > 0 ? cc(px - m20) : '', 'ma20');
  out += cell('MA60', fnum(m60, 3),
    isFinite(m60) && m60 > 0 ? fpc((px / m60 - 1) * 100) : '-',
    isFinite(m60) && m60 > 0 ? cc(px - m60) : '', 'ma60');

  // RSI：70 以上超买、30 以下超卖，中间给中性描述
  var r = c.rsi14 ? c.rsi14[i] : NaN;
  var rTag = '-';
  if (isFinite(r)) rTag = r >= 70 ? '超买' : (r <= 30 ? '超卖' : (r >= 55 ? '偏强' : (r <= 45 ? '偏弱' : '中性')));
  out += cell('RSI14', fnum(r, 1), rTag,
    isFinite(r) ? (r >= 70 ? 'up' : (r <= 30 ? 'down' : '')) : '', 'rsi');

  // MACD：DIF 与 DEA 的差决定金叉/死叉（这里用的是已算好的两条线）
  var dif = c.macd_dif ? c.macd_dif[i] : NaN;
  var dea = c.macd_dea ? c.macd_dea[i] : NaN;
  var cross = '-';
  if (isFinite(dif) && isFinite(dea)) cross = dif > dea ? '金叉之上' : '死叉之下';
  out += cell('MACD DIF', fnum(dif, 4), isFinite(dif) ? (dif >= 0 ? '零轴上' : '零轴下') : '-',
    isFinite(dif) ? cc(dif) : '', 'macd');
  out += cell('MACD DEA', fnum(dea, 4), cross,
    isFinite(dif) && isFinite(dea) ? (dif > dea ? 'up' : 'down') : '', 'dea');

  // 布林带：直接给 %B（当前价在上下轨之间的位置），比给两个价格好读
  var bu = c.boll_up ? c.boll_up[i] : NaN;
  var bl = c.boll_low ? c.boll_low[i] : NaN;
  var pb = (isFinite(bu) && isFinite(bl) && bu > bl) ? (px - bl) / (bu - bl) * 100 : NaN;
  out += cell('BOLL %B', isFinite(pb) ? pb.toFixed(0) + '%' : '-',
    isFinite(bu) && isFinite(bl) ? fnum(bl, 3) + ' ~ ' + fnum(bu, 3) : '-',
    isFinite(pb) ? (pb >= 100 ? 'up' : (pb <= 0 ? 'down' : '')) : '', 'pb');

  // ATR 与历史波动率：都换成占比/百分比，绝对值没意义
  var atr = c.atr14 ? c.atr14[i] : NaN;
  out += cell('ATR14', fnum(atr, 4),
    isFinite(atr) && px > 0 ? '占价 ' + (atr / px * 100).toFixed(2) + '%' : '-', '', 'atr');
  var hv = c.hvol20 ? c.hvol20[i] : NaN;
  // hvol20 在 alpha/indicators.py 里已经乘过 100 变成百分数，这里不能再乘
  out += cell('HVOL20', isFinite(hv) ? hv.toFixed(1) + '%' : '-', '年化波动', '', 'hvol');

  var vr = c.vol_ratio5 ? c.vol_ratio5[i] : NaN;
  out += cell('量比5', isFinite(vr) ? vr.toFixed(2) : '-', '5 日均量对比',
    isFinite(vr) ? (vr >= 1.5 ? 'up' : (vr <= 0.6 ? 'down' : '')) : '', 'vr');

  el.innerHTML = out;
}

/* 分红/折算会让原始价出现跳空。adj_ratio 是「相对最新日的复权比率」，
   首尾变化就是区间内的累计调整幅度——超过 0.5% 才提示，免得噪声吓人。 */
function hAdjNote(){
  var d = H.d; if (!d) return '';
  var c = d.col, n = d.n, rng = H.range || n;
  var i0 = Math.max(0, n - rng);
  var a = c.adj_ratio, p = 1;
  if (!a) return '';
  for (var i = i0; i < n; i++) if (isFinite(a[i]) && a[i] > 0){ p = a[i]; break; }
  var r0 = a[i0], r1 = a[n - 1];
  if (!isFinite(r0) || !isFinite(r1) || r0 <= 0) return '';
  var adj = (r0 / r1 - 1) * 100;
  if (Math.abs(adj) < 0.5) return '';
  var sp = (adj > 0 ? '+' : '') + adj.toFixed(2) + '%';
  return H.adj
    ? '本区间内有分红或份额折算，累计调整 ' + sp + '；K 线已按前复权绘制，'
      + '折算日不构成涨跌（切「原始」可看当日真实成交价）。'
    : '本区间内有分红或份额折算，原始价存在跳空；按复权口径计算的累计调整约 ' + sp + '。';
}

/* ---------- 因子研究面板 ----------
   数据在构建时固化成 research_data.js（5KB），随 HTML 一起下发，
   点开就是 0ms，不需要额外请求，也不占 Worker 请求额度。 */
function rsCard(k, v, s, cls){
  return '<div class="i"><div class="k">' + k + '</div>'
    + '<div class="v' + (cls ? ' ' + cls : '') + '">' + v + '</div>'
    + (s ? '<div class="s">' + s + '</div>' : '') + '</div>';
}
function rsPct(v, d){
  if (v == null || !isFinite(v)) return '-';
  return (v > 0 ? '+' : '') + (v * 100).toFixed(d == null ? 2 : d) + '%';
}
/* ---------- 第二批因子：指数去重池 ----------
   上面那一套是 1617 只 ETF 的「个股口径」：同一指数常有 3~4 只 ETF，
   在横截面里各占一行，等于同一件事投了 3~4 票，IC 被同质化噪声稀释。
   这一批先按指数去重（每天留 20 日均额最大的那只，收益累乘拼接），
   再跑 100 个新因子 + 101 个 Alpha101，口径完全一致。
   数据由 factor_lab/export_lab.py 生成，构建时固化成 lab_data.js。 */

function labSvg(nav){
  if (!nav || nav.length < 2) return '';
  var W = 1000, H = 300, PL = 10, PR = 10, PT = 12, PB = 24;
  var lo = Infinity, hi = -Infinity, i;
  for (i = 0; i < nav.length; i++){
    lo = Math.min(lo, nav[i][1], nav[i][2]);
    hi = Math.max(hi, nav[i][1], nav[i][2]);
  }
  var pad = (hi - lo) * 0.08 || 0.1;
  lo -= pad; hi += pad;
  function X(k){ return PL + k / (nav.length - 1) * (W - PL - PR); }
  function Y(v){ return PT + (hi - v) / (hi - lo) * (H - PT - PB); }
  function d(col){
    var s = '';
    for (var k = 0; k < nav.length; k++){
      s += (k ? 'L' : 'M') + X(k).toFixed(1) + ' ' + Y(nav[k][col]).toFixed(1);
    }
    return s;
  }
  var g = '';
  // 年份分隔线 + 年份标签：90 个月末点不标年份就看不出横轴是什么
  var lastY = '';
  for (i = 0; i < nav.length; i++){
    var y = nav[i][0].slice(0, 4);
    if (y !== lastY){
      lastY = y;
      g += '<line x1="' + X(i).toFixed(1) + '" y1="' + PT + '" x2="' + X(i).toFixed(1)
        + '" y2="' + (H - PB) + '" stroke="#e3e6eb" stroke-width="1"/>'
        + '<text x="' + (X(i) + 3).toFixed(1) + '" y="' + (H - 7)
        + '" fill="#939aa7" font-size="11">' + y + '</text>';
    }
  }
  // 三条水平参考线（净值刻度）
  for (var q = 0; q <= 2; q++){
    var vv = lo + (hi - lo) * q / 2;
    g += '<line x1="' + PL + '" y1="' + Y(vv).toFixed(1) + '" x2="' + (W - PR)
      + '" y2="' + Y(vv).toFixed(1) + '" stroke="#e3e6eb" stroke-width="1" stroke-dasharray="3 4"/>'
      + '<text x="' + PL + '" y="' + (Y(vv) - 4).toFixed(1)
      + '" fill="#4a5260" font-size="10">' + vv.toFixed(2) + '</text>';
  }
  var last = nav[nav.length - 1];
  return '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" role="img">'
    + g
    + '<path d="' + d(2) + '" fill="none" stroke="#5b6472" stroke-width="1.6" opacity=".85"/>'
    + '<path d="' + d(1) + '" fill="none" stroke="#d93a3a" stroke-width="2.2"/>'
    + '<circle cx="' + X(nav.length - 1).toFixed(1) + '" cy="' + Y(last[1]).toFixed(1)
    + '" r="3.5" fill="#d93a3a"/>'
    + '</svg>';
}

/* 超额热力格：正红负绿（A 股习惯），透明度按幅度缩放，上限 0.45 免得糊成一片 */
function labHeat(v){
  if (v == null || !isFinite(v)) return '<td class="n">-</td>';
  var a = Math.min(0.45, 0.08 + Math.abs(v) * 1.9);
  var bg = v >= 0 ? 'rgba(217,58,58,' + a.toFixed(2) + ')'
                  : 'rgba(14,154,97,' + a.toFixed(2) + ')';
  return '<td style="background:' + bg + '">' + (v > 0 ? '+' : '') + (v * 100).toFixed(1) + '</td>';
}

function renderLab(){
  var L = LAB;
  if (!L) return '';
  var E = L.pe.all, C = L.counts, U = L.universe;
  var newAlive = C.alive - (C.fam_alive['Alpha101'] || 0);
  var h = '';

  h += '<div class="rssec"><h4>第二批 · 指数去重后的 ' + C.n_new + ' 个新因子</h4>';

  h += '<div class="rsnote">'
    + '上面那套是 <b>' + U.n_etf + ' 只 ETF 的个股口径</b>——同一指数常有 3~4 只 ETF，'
    + '在横截面里各占一行，等于同一件事投了 3~4 票，算出来的 IC 被同质化噪声稀释。'
    + '这一批先按指数去重：<b>' + U.n_etf + ' 只 → ' + U.n_idx + ' 个指数</b>'
    + '（股票 + 商品，剔除债券与货币），每天在指数内留 20 日均成交额最大的一只，'
    + '收益按累乘拼接，不是直接取价格——否则换券那天会出现假跳空。'
    + '<br>然后在这 ' + U.n_idx + ' 个指数上，用同一套分段（' + L.window[0] + ' ~ ' + L.window[1]
    + '，2023 年底切分）跑 ' + C.n_new + ' 个新因子和 ' + C.n_alpha + ' 个 Alpha101。'
    + '</div>';

  h += '<div class="rsk" style="margin-top:10px">'
    + rsCard('标的池', U.n_idx, U.n_etf + ' 只 ETF 去重')
    + rsCard('因子数', C.n_new + C.n_alpha, '新 ' + C.n_new + ' + Alpha ' + C.n_alpha)
    + rsCard('两期都显著', C.alive, '新 ' + newAlive + ' + Alpha ' + (C.fam_alive['Alpha101'] || 0), 'down')
    + rsCard('PE 策略年化', rsPct(E.ann), '基准 ' + rsPct(E.b_ann), E.ann > 0 ? 'up' : 'down')
    + rsCard('夏普', E.sharpe.toFixed(2), '基准 ' + E.b_sharpe.toFixed(2))
    + rsCard('最大回撤', rsPct(E.mdd, 1), '基准 ' + rsPct(E.b_mdd, 1))
    + '</div>';

  // ---- 净值 ----
  h += '<div class="labchart">'
    + '<div class="lablg">'
    + '<span><i style="background:var(--up)"></i>PE 单因子（做多前 20%）</span>'
    + '<span><i style="background:#5b6472"></i>' + U.n_idx + ' 个指数等权</span>'
    + '<span style="margin-left:auto;color:var(--txt3)">持有 20 日 · 双边各 5bp</span></div>'
    + labSvg(L.pe.nav)
    + '<div class="cap">净值 ' + L.pe.nav[0][0] + ' 起算，末值策略 '
    + L.pe.nav[L.pe.nav.length - 1][1].toFixed(2) + ' / 基准 '
    + L.pe.nav[L.pe.nav.length - 1][2].toFixed(2)
    + '。平均持仓 ' + Math.round(E.holding) + ' 只，年换手 ' + E.to.toFixed(1) + ' 倍。</div>'
    + '</div>';

  // ---- 分年度 ----
  // ytbl：只有 4 列，窄屏下别跟着 480px 的下限一起横滚
  h += '<div class="rstwrap" style="margin-top:10px"><table class="rstbl ytbl">'
    + '<thead><tr><th>年度</th><th>PE 策略</th><th>指数等权</th><th>超额</th></tr></thead><tbody>';
  for (var i = 0; i < L.pe.yearly.length; i++){
    var r = L.pe.yearly[i];
    var tag = (i === 0 ? '2019*' : (i === L.pe.yearly.length - 1 ? r[0] + '*' : String(r[0])));
    h += '<tr><td>' + tag + '</td>'
      + '<td class="' + cc(r[1]) + '">' + rsPct(r[1]) + '</td>'
      + '<td>' + rsPct(r[2]) + '</td>'
      + '<td class="' + cc(r[3]) + '"><b>' + rsPct(r[3]) + '</b></td></tr>';
  }
  h += '</tbody></table></div>'
    + '<div class="cap" style="font-size:10.5px;color:var(--txt3);margin-top:5px">'
    + '* 2019 从 6 月起、2026 到 11 月止，都不是完整年度。'
    + '超额全在下跌年：2022 赢 28 个点、2026 赢 22 个点，2020 输 13 个点。</div>';

  // ---- 敏感性 ----
  var HOLDS = [10, 20, 30], WINS = [10, 20, 40, 60, 120];
  function grid(field){
    var s = '<table><thead><tr><th>窗口\\持有</th>';
    for (var j = 0; j < HOLDS.length; j++) s += '<th>' + HOLDS[j] + ' 日</th>';
    s += '</tr></thead><tbody>';
    for (var a = 0; a < WINS.length; a++){
      s += '<tr><td class="n">' + WINS[a] + ' 日</td>';
      for (var b = 0; b < HOLDS.length; b++){
        var val = null;
        for (var k = 0; k < L.sens.length; k++){
          var t = L.sens[k];
          if (t[0] === WINS[a] && t[1] === HOLDS[b] && Math.abs(t[2] - 0.2) < 1e-6){
            val = field === 'a' ? t[3] : t[4];
            break;
          }
        }
        s += labHeat(val);
      }
      s += '</tr>';
    }
    return s + '</tbody></table>';
  }
  h += '<div class="labgrid" style="margin-top:12px">'
    + '<div class="box"><h5>样本内 2021–2023 超额（%）· 持仓前 20%</h5>' + grid('a') + '</div>'
    + '<div class="box"><h5>样本外 2024–2026 超额（%）· 持仓前 20%</h5>' + grid('b') + '</div>'
    + '</div>'
    + '<div class="cap" style="font-size:10.5px;color:var(--txt3);margin-top:6px">'
    + '45 组参数里 33 组样本外超额为正，但只有 <b>10~20 日窗口</b>有效，40 日以上衰减到零。'
    + '它抓的是月度尺度的路径质量，拉到季度就不成立——这不是一个「万能」因子。</div>';

  h += '</div>';   // rssec

  // ---- 201 个因子 ----
  var rows = L.cross.slice();
  rows.sort(function(x, y){
    var a1 = x[7] == null ? -9 : x[7], b1 = y[7] == null ? -9 : y[7];
    return b1 - a1;
  });
  var LIMIT = 25;
  h += '<div class="rssec"><h4>' + C.n_new + ' 个新因子 vs ' + C.n_alpha + ' 个 Alpha101 · 按样本外超额排序</h4>';
  h += '<div class="labtabs" id="labTabs">'
    + '<button data-m="all" class="on">全部 ' + rows.length + '</button>'
    + '<button data-m="sig">两期都显著 ' + C.alive + '</button>'
    + '<button data-m="new">只看新因子 ' + C.n_new + '</button>'
    + '<button data-m="alp">只看 Alpha101 ' + C.n_alpha + '</button>'
    + '</div>';
  h += '<div class="rstwrap"><table class="rstbl labtbl" id="labTbl"><thead><tr>'
    + '<th>因子</th><th style="text-align:left">含义 / 家族</th>'
    + '<th>内 IC</th><th>t</th><th>内超额</th>'
    + '<th>外 IC</th><th>t</th><th>外超额</th></tr></thead><tbody>';
  for (var m = 0; m < rows.length; m++){
    var x = rows[m];
    var isNew = x[1] !== 'Alpha101';
    var sigOk = (x[3] != null && x[3] > 2 && x[4] != null && x[4] > 0
                 && x[6] != null && x[6] > 1.5 && x[7] != null && x[7] > 0) ? 1 : 0;
    var nm = x[8] || (ALPHA_META[x[0]] && ALPHA_META[x[0]].nm) || '';
    h += '<tr data-s="' + sigOk + '" data-n="' + (isNew ? 1 : 0) + '"'
      + (m >= LIMIT ? ' class="labx" style="display:none"' : '') + '>'
      + '<td><b' + (sigOk ? ' style="color:#c2410c"' : '') + '>' + esc(x[0]) + '</b></td>'
      + '<td class="nm">' + esc(nm) + '<br><span class="fam">' + esc(x[1]) + '</span></td>'
      + '<td class="' + cc(x[2]) + '">' + (x[2] == null ? '-' : x[2].toFixed(4)) + '</td>'
      + '<td>' + (x[3] == null ? '-' : x[3].toFixed(2)) + '</td>'
      + '<td class="' + cc(x[4]) + '">' + rsPct(x[4]) + '</td>'
      + '<td class="' + cc(x[5]) + '">' + (x[5] == null ? '-' : x[5].toFixed(4)) + '</td>'
      + '<td>' + (x[6] == null ? '-' : x[6].toFixed(2)) + '</td>'
      + '<td class="' + cc(x[7]) + '"><b>' + rsPct(x[7]) + '</b></td></tr>';
  }
  h += '</tbody></table></div>';
  if (rows.length > LIMIT){
    h += '<div class="rsmore"><button id="labMore" data-open="0">展开全部 '
      + rows.length + ' 个</button></div>';
  }
  h += '<div class="rsnote" style="margin-top:8px">'
    + '<b>样本内筛不出样本外。</b>这 ' + rows.length + ' 个因子里，样本内显著的有 ' + C.sig_in
    + ' 个，但其中只有 ' + C.alive + ' 个在样本外还站得住；反过来，样本外有效的 '
    + (C.alive + C.only_out) + ' 个里有 ' + C.only_out + ' 个样本内根本看不出（t&lt;2 或超额为负）。'
    + '样本内最显著的 <b>MOM_12_1</b>（t=4.5）样本外超额 <b>−4.1%</b>——'
    + 'IC 靠空头端撑起来，而 ETF 融不到券，多头拿不到。<br>'
    + '<b>所以这张表要倒过来读：</b>看样本外那一列，别用样本内排序去挑。'
    + '</div></div>';

  return h;
}

function labBind(){
  var tabs = document.getElementById('labTabs');
  var tbl = document.getElementById('labTbl');
  if (!tabs || !tbl) return;
  var body = tbl.tBodies[0];
  function apply(mode){
    var shown = 0;
    for (var i = 0; i < body.rows.length; i++){
      var r = body.rows[i];
      var ok = mode === 'all' ? true
        : (mode === 'sig' ? r.getAttribute('data-s') === '1'
        : (mode === 'new' ? r.getAttribute('data-n') === '1'
        : r.getAttribute('data-n') === '0'));
      // 筛选后全部展开；回到「全部」时恢复前 25 行
      var vis = ok && (mode !== 'all' || i < 25);
      r.style.display = vis ? '' : 'none';
      if (vis) shown++;
    }
    var more = document.getElementById('labMore');
    if (more) more.style.display = mode === 'all' ? '' : 'none';
    var btns = tabs.getElementsByTagName('button');
    for (var j = 0; j < btns.length; j++){
      btns[j].className = btns[j].getAttribute('data-m') === mode ? 'on' : '';
    }
    return shown;
  }
  tabs.onclick = function(e){
    var b = e.target;
    if (b.tagName !== 'BUTTON') return;
    apply(b.getAttribute('data-m'));
  };
  var more = document.getElementById('labMore');
  if (more){
    more.onclick = function(){
      for (var i = 0; i < body.rows.length; i++) body.rows[i].style.display = '';
      more.style.display = 'none';
    };
  }
}

function renderRs(){
  var R = RESEARCH;
  if (!R) return;
  document.getElementById('rsSub').textContent =
    R.window[0] + ' ~ ' + R.window[1] + ' · Alpha101 ' + R.ic.n
    + (LAB ? ' + 新因子 ' + LAB.counts.n_new : '')
    + ' · 生成 ' + String(R.generated_at || '').replace('T', ' ').slice(0, 16);

  var h = '';

  // ---- 关键数字 ----
  var multi = null, eqLong = null;
  for (var i = 0; i < R.bt.length; i++){
    if (R.bt[i][0].indexOf('101因子等权') === 0 && R.bt[i][0].indexOf('多空') > 0) multi = R.bt[i];
    if (R.bt[i][0].indexOf('全市场等权') === 0) eqLong = R.bt[i];
  }
  h += '<div class="rssec"><h4>关键结论</h4><div class="rsk">'
    + rsCard('因子数', R.ic.n, 'Alpha101 全集')
    + rsCard('IC 为负', R.ic.neg + ' / ' + R.ic.n,
      (R.ic.neg / R.ic.n * 100).toFixed(0) + '% 方向是反的', 'down')
    + rsCard('相关性均值', R.corr.mean.toFixed(3),
      '中位 ' + R.corr.median.toFixed(3) + ' · |ρ|>0.6 占 ' + (R.corr.gt06 * 100).toFixed(1) + '%')
    + rsCard('相关性簇', R.clusters, '阈值 ' + R.cluster_thresh)
    + rsCard('样本外夏普', multi ? multi[4].toFixed(2) : '-',
      '101 因子等权多空 · ' + (multi ? multi[1] : '-') + ' 天', 'down')
    + rsCard('基准（全市场等权）', eqLong ? eqLong[4].toFixed(2) : '-',
      '同期多头 · 年化 ' + (eqLong ? rsPct(eqLong[2]) : '-'))
    + '</div></div>';

  // ---- 样本外回测 ----
  h += '<div class="rssec"><h4>样本外回测 · ' + R.test[0] + ' ~ ' + R.test[1]
    + '（' + R.test_days + ' 个交易日，持有 ' + R.horizon + ' 日）</h4>';
  h += '<div class="rstwrap"><table class="rstbl btbl"><thead><tr><th>策略</th><th>天数</th><th>年化</th>'
    + '<th>年化波动</th><th>夏普</th><th>最大回撤</th><th>胜率</th>'
    + '<th>IC 均值</th><th>IR</th></tr></thead><tbody>';
  for (var k = 0; k < R.bt.length; k++){
    var r = R.bt[k];
    var isBase = r[0].indexOf('全市场等权') === 0;
    h += '<tr' + (isBase ? ' style="color:var(--txt3)"' : '') + '>'
      + '<td>' + r[0] + '</td><td>' + (r[1] == null ? '-' : r[1]) + '</td>'
      + '<td class="' + cc(r[2]) + '">' + rsPct(r[2]) + '</td>'
      + '<td>' + rsPct(r[3]) + '</td>'
      + '<td class="' + cc(r[4]) + '">' + (r[4] == null ? '-' : r[4].toFixed(2)) + '</td>'
      + '<td class="down">' + rsPct(r[5]) + '</td>'
      + '<td>' + (r[6] == null ? '-' : (r[6] * 100).toFixed(1) + '%') + '</td>'
      + '<td>' + (r[7] == null ? '-' : r[7].toFixed(4)) + '</td>'
      + '<td>' + (r[8] == null ? '-' : r[8].toFixed(3)) + '</td></tr>';
  }
  h += '</tbody></table></div></div>';

  // ---- 全部因子 ----
  // 原来只列 IC 最大的 12 个，看着像「就算出这么几个」。实际算了 101 个，
  // 全部摊开、每行都能点开看构造方式，才回答得了「这因子到底在算什么」。
  var rows = R.ic.rows.slice().sort(function(a, b){
    return Math.abs(b[1] || 0) - Math.abs(a[1] || 0);
  });
  var LIMIT = 20;
  h += '<div class="rssec"><h4>全部 ' + rows.length + ' 个因子 · 点任一行看它怎么算'
    + '（按 |IC| 排序）</h4>';
  h += '<div class="rstwrap"><table class="rstbl fxtbl" id="rsAll"><thead><tr><th>因子</th><th>含义</th>'
    + '<th>IC 均值</th><th>IR</th><th>t 值</th><th>胜率</th><th>有效天数</th></tr></thead><tbody>';
  for (var m = 0; m < rows.length; m++){
    var x = rows[m], mi = ALPHA_META[x[0]] || {};
    h += '<tr class="fxr' + (m >= LIMIT ? ' fxx' : '') + '" data-f="' + x[0] + '">'
      + '<td><b>' + x[0] + '</b></td>'
      + '<td class="fxnm">' + esc(mi.nm || '—') + '</td>'
      + '<td class="' + cc(x[1]) + '">' + (x[1] == null ? '-' : x[1].toFixed(4)) + '</td>'
      + '<td>' + (x[2] == null ? '-' : x[2].toFixed(3)) + '</td>'
      + '<td>' + (x[3] == null ? '-' : x[3].toFixed(2)) + '</td>'
      + '<td>' + (x[4] == null ? '-' : (x[4] * 100).toFixed(1) + '%') + '</td>'
      + '<td>' + (x[5] == null ? '-' : x[5]) + '</td></tr>';
  }
  h += '</tbody></table></div>';
  if (rows.length > LIMIT){
    h += '<div class="rsmore"><button id="rsMore" data-open="0" data-n="'
      + rows.length + '">展开全部 ' + rows.length + ' 个</button></div>';
  }
  h += '<div class="rsnote" style="margin-top:8px">IC 均值到 0.03 就算「强」了，'
    + '这里最大的只有 ' + (rows[0] ? Math.abs(rows[0][1]).toFixed(3) : '-')
    + '；而 t 值超过 2 只能说明「不是零」，不代表能赚钱——'
    + '2671 天的样本下，t=2 的因子随手就能找到一堆。'
    + 'IC 为负说明因子和收益方向相反，反着用才有意义。</div></div>';

  // ---- 入选组合 ----
  h += '<div class="rssec"><h4>相关性去重后入选的 ' + R.picks.length + ' 个因子</h4>';
  h += '<div class="rstwrap"><table class="rstbl"><thead><tr><th>因子</th><th>IC 均值</th><th>IR</th>'
    + '<th>t 值</th><th>胜率</th><th>所属簇</th></tr></thead><tbody>';
  for (var p = 0; p < R.picks.length; p++){
    var q = R.picks[p];
    h += '<tr><td>' + q[0] + '</td>'
      + '<td class="' + cc(q[1]) + '">' + q[1].toFixed(4) + '</td>'
      + '<td>' + q[2].toFixed(3) + '</td>'
      + '<td>' + q[3].toFixed(2) + '</td>'
      + '<td>' + (q[4] * 100).toFixed(1) + '%</td>'
      + '<td>' + q[5] + '</td></tr>';
  }
  h += '</tbody></table></div></div>';

  // ---- 第二批：指数去重池（201 个因子的两期对照 + PE 策略） ----
  h += renderLab();

  // ---- 指标说明 ----
  var IND = [
    ['MA20', '20 日移动平均', '价格在均线上方偏强；偏离超过 ±5% 容易回归'],
    ['MA60', '60 日移动平均', '中期趋势线，跌破后反弹常在此受阻'],
    ['RSI14', '14 日相对强弱', '>70 超买、<30 超卖；低波动标的（债券 ETF）在 30~90 间摆动，参考价值有限'],
    ['MACD DIF', '快慢均线差', '在零轴上方说明中期动能偏多'],
    ['MACD DEA', 'DIF 的均线', 'DIF 上穿 DEA 为金叉，下穿为死叉'],
    ['BOLL %B', '价格在布林带中的位置', '0% 贴下轨、100% 贴上轨；突破上下轨说明波动放大'],
    ['ATR14', '14 日平均真实波幅', '换成占价百分比，就是这只标的的「日常抖动幅度」'],
    ['HVOL20', '20 日年化波动率', '股票型 ETF 通常 15~30%，债券型 2~5%'],
    ['量比5', '当日成交量 / 5 日均量', '>1.5 放量，>3 异动，<0.6 缩量']
  ];
  h += '<div class="rssec"><h4>K 线里那 9 个指标怎么看</h4>'
    + '<div class="rstwrap"><table class="rstbl indtbl"><thead><tr><th>指标</th><th style="text-align:left">含义</th>'
    + '<th style="text-align:left">怎么读</th></tr></thead><tbody>';
  for (var n2 = 0; n2 < IND.length; n2++){
    h += '<tr><td>' + IND[n2][0] + '</td>'
      + '<td style="text-align:left;font-family:inherit">' + IND[n2][1] + '</td>'
      + '<td style="text-align:left;font-family:inherit;color:var(--txt2)">' + IND[n2][2] + '</td></tr>';
  }
  h += '</tbody></table></div>'
    + '<div class="rsnote" style="margin-top:8px">'
    + '这 9 个是盯盘时真正看得上眼的。完整算了 <b>56 个指标 + 101 个 Alpha 因子</b>，'
    + '全量存在 Parquet 里给回测用，页面上摊开反而干扰判断。'
    + '每个指标的公式、参数、失效场景见仓库 <b>docs/FACTORS.md</b>。</div></div>';

  // ---- 结论 ----
  h += '<div class="rssec"><h4>怎么读这些数</h4>'
    + '<div class="rsnote">'
    + '<b>结论是「不要用」。</b>训练段（' + R.train[0] + ' ~ ' + R.train[1] + '，'
    + R.train_days + ' 天）夏普 1.21 / 1.61，同几个因子到测试段（'
    + R.test_days + ' 天）变成 −0.67 / −0.71，IC 持续性只有 0.184、同号率 53%——'
    + '和抛硬币分不开。<br><br>'
    + '<b>不是因为因子互相重复。</b>两两相关性均值 ' + R.corr.mean.toFixed(3)
    + '、中位 ' + R.corr.median.toFixed(3) + '，|ρ|>0.6 只有 ' + (R.corr.gt06 * 100).toFixed(1)
    + '%，' + R.ic.n + ' 个因子聚成 ' + R.clusters + ' 簇、其中 60 个是单因子簇——'
    + '它们确实各不相同，只是每个都很弱。弱信号被噪声主导，这叫衰减偏差。'
    + '<br><br>'
    + '<b>ETF 上尤其弱的原因：</b>Alpha101 是给个股设计的，衡量的是「这只股票会跑赢同行多少」。'
    + 'ETF 是一篮子股票，成分股的 alpha 互相抵消，剩下的主要是风格暴露（大小盘、成长价值），'
    + '而风格暴露靠资产配置就能拿到，不需要 101 个因子。<br><br>'
    + '<b>但换个池子，结论变了一半。</b>上面这套是 ' + '1717 只 ETF 的个股口径，'
    + '压到 468 个指数后（同指数只留流动性最好的那只），Alpha101 有 6 个、'
    + '新因子有 3 个在两期里都站得住。其中 PE 单独做多前 20%，2019-06 以来年化 12.68%、'
    + '等权基准 5.44%——代价是 2020 年跑输 13 个点、2025 年只赢 1.6 个点，超额全在下跌年。'
    + '详见下面「第二批」那一节。<br><br>'
    + '<b>所以这个页面的价值在盯盘和 K 线，选股信号只是副产物。</b>'
    + '因子部分留两个记录：个股口径的 101 个跑过了、结论是负的；'
    + '指数口径的换了池子才有信号，而且只活在特定年份。'
    + '</div><div class="rssrc">完整推导见仓库 docs/FACTORS.md（620 行）</div></div>';

  document.getElementById('rsBody').innerHTML = h;
  rsBind();
  labBind();
}

/* 因子详情行。数据来自 ALPHA_META——构建时由 tools/gen_alpha_meta.py
   从 alpha101.py 的 AST 生成，所以这里显示的就是代码里真正在跑的那条式子，
   不是另写一份文档等着过期。 */
function rsDetailRow(id){
  var m = ALPHA_META[id];
  var body = m
    ? '<div class="fxdn"><b>' + esc(id) + '</b>' + esc(m.nm) + '</div>'
      + '<div class="fxds">' + esc(m.ds) + '</div>'
      + '<pre class="fxf">' + esc(m.f) + '</pre>'
    : '<div class="fxdn"><b>' + esc(id) + '</b></div>'
      + '<div class="fxds">这个因子没有录入说明。</div>';
  return '<tr class="fxdet"><td colspan="7"><div class="fxd">' + body + '</div></td></tr>';
}

function rsBind(){
  var tbl = document.getElementById('rsAll');
  if (tbl){
    tbl.onclick = function(e){
      var tr = e.target;
      while (tr && tr.tagName !== 'TR') tr = tr.parentNode;
      if (!tr || !tr.className || tr.className.indexOf('fxdet') >= 0) return;
      var id = tr.getAttribute('data-f');
      if (!id) return;
      var nx = tr.nextElementSibling;
      if (nx && nx.className.indexOf('fxdet') >= 0){   // 再点一次收起
        nx.parentNode.removeChild(nx);
        tr.classList.remove('on');
        return;
      }
      tr.insertAdjacentHTML('afterend', rsDetailRow(id));
      tr.classList.add('on');
    };
  }
  var more = document.getElementById('rsMore');
  if (more){
    more.onclick = function(){
      var open = this.getAttribute('data-open') === '1';
      var next = !open;
      var all = tbl.getElementsByTagName('tr');
      for (var i = 0; i < all.length; i++){
        if (all[i].className.indexOf('fxx') >= 0){
          all[i].style.display = next ? 'table-row' : 'none';
        }
      }
      // 展开时把详情行一起露出，否则点开的构造方式还藏在 display:none 里
      for (var j = 0; j < all.length; j++){
        if (all[j].className.indexOf('fxdet') >= 0) all[j].style.display = next ? 'table-row' : '';
      }
      this.setAttribute('data-open', next ? '1' : '0');
      this.textContent = next ? '收起，只看前 20 个'
        : ('展开全部 ' + (this.getAttribute('data-n') || '全部') + ' 个');
    };
  }
}

/* 内嵌的那份是部署时的快照，先画出来（0ms，断网也有）；再向服务端要当天的。
   远端拿不到就保持现状，不弹错——这个页面不该因为一次请求失败变成空白。 */
function pullResearch(){
  fetch('/api/research').then(function(r){ return r.json(); }).then(function(j){
    if (!j || j.ok === false || !j.ic || !j.bt) return;
    RESEARCH = j;
    var body = document.getElementById('rsBody');
    var top = body.scrollTop;
    renderRs();
    body.scrollTop = top;
  }).catch(function(){});
}

function openRs(){
  if (!document.getElementById('rsBody').innerHTML) renderRs();
  document.getElementById('rsMask').classList.add('on');
}
function closeRs(){
  document.getElementById('rsMask').classList.remove('on');
}
document.getElementById('rsClose').onclick = closeRs;
document.getElementById('rsMask').onclick = function(e){
  if (e.target === this) closeRs();
};

document.getElementById('hSubs').onclick = function(e){
  var b = e.target;
  if (!b || b.tagName !== 'B') return;
  var k = b.getAttribute('data-s');
  if (!k || k === H.sub) return;
  H.sub = k;
  var kids = this.getElementsByTagName('b');
  for (var i = 0; i < kids.length; i++) kids[i].classList.toggle('on', kids[i] === b);
  if (H.d){ hDraw(); hLegend(H.hover); }
};
document.getElementById('hOv').onclick = function(e){
  var b = e.target;
  if (!b || b.tagName !== 'B') return;
  var k = b.getAttribute('data-o');
  if (!k) return;
  H.ov[k] = !H.ov[k];
  b.classList.toggle('on', !!H.ov[k]);
  if (H.d){ hDraw(); hLegend(H.hover); }
};
/* 口径切换：复权（默认）/ 原始。ETF 折算日原始价有 1:3 的假断崖，
   默认复权能让区间收益和均线对得上；要看当天真实成交价时切原始。 */
document.getElementById('hAdjSel').onclick = function(e){
  var b = e.target;
  if (!b || b.tagName !== 'B') return;
  var on = b.getAttribute('data-a') === '1';
  if (on === H.adj) return;
  H.adj = on;
  var kids = this.getElementsByTagName('b');
  for (var i = 0; i < kids.length; i++) kids[i].classList.toggle('on', kids[i] === b);
  try { localStorage.setItem('etf_hadj', on ? '1' : '0'); } catch (err) {}
  if (H.d){
    hDraw(); hLegend(H.hover);
    /* 底部说明跟着口径走：hDraw 不管它，不主动刷新就会留着上一次的文案 */
    var nt = hAdjNote();
    if (H.ext) nt = (nt ? nt + ' ' : '') + hExtNote();
    document.getElementById('hNote').textContent = (nt ? nt + ' ' : '') + HK_ZOOM_TIP;
  }
};
(function(){
  var kids = document.getElementById('hAdjSel').getElementsByTagName('b');
  for (var i = 0; i < kids.length; i++)
    kids[i].classList.toggle('on', (kids[i].getAttribute('data-a') === '1') === H.adj);
})();

document.getElementById('hClose').onclick = function(e){
  // 拦住冒泡：document 上挂着「点空白关抽屉」，不拦的话关掉 K 线顺手把抽屉也关了，
  // 用户想接着看下一只还得重新点浮标
  if (e) e.stopPropagation();
  closeHist();
};
document.getElementById('histMask').onclick = function(e){
  if (e.target !== this) return;
  e.stopPropagation();          // 同上：点遮罩关 K 线，不该连带关抽屉
  closeHist();
};
/* ↑↓ 缩放 K 线。只认箭头的两种按下（带 Ctrl/Alt/Cmd 的不抢，那是浏览器手势），
   并且避开输入框——自选、搜索里按上下是要翻候选的。
   两处 K 线任一个开着就归它管：弹窗（隔夜/亚太）优先，其次详情面板。 */
document.addEventListener('keydown', function(e){
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  var t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  var dir = e.key === 'ArrowUp' ? 'in' : 'out';
  if (document.getElementById('histMask').classList.contains('on')){
    if (histKZoom(dir)) e.preventDefault();
  }
});

document.addEventListener('keydown', function(e){
  if (e.key !== 'Escape') return;
  if (document.getElementById('ioMask').classList.contains('on')) { ioClose(); return; }
  if (document.getElementById('trigMask').classList.contains('on')) { trigClose(); return; }
  if (document.getElementById('indMask').classList.contains('on')) { indClose(); return; }
  if (document.getElementById('shMask').classList.contains('on')) { document.getElementById('shMask').classList.remove('on'); return; }
  if (document.getElementById('rsMask').classList.contains('on')) { closeRs(); return; }
  if (H.view === 'stk' && document.getElementById('histMask').classList.contains('on')){
    StkView.back(); return;
  }
  if (document.getElementById('histMask').classList.contains('on')) closeHist();
});

document.getElementById('histCv').addEventListener('mousemove', function(e){
  var rect = this.getBoundingClientRect();
  var x = e.clientX - rect.left;
  if (H.mode === 'min'){
    if (!H.mgeo) return;
    var mi = minIdxAt(x);
    if (mi < 0 || mi === H.hover) return;
    H.hover = mi;
    hCrossMin(mi);
    return;
  }
  var g = H.geo; if (!g || !H.d) return;
  var idx = g.i0 + Math.floor((x - g.padL) / g.bw);
  var rng = H.range || H.d.n;
  idx = Math.max(g.i0, Math.min(H.d.n - 1, idx));
  if (idx === H.hover) return;
  H.hover = idx;
  hCross(idx);
});
document.getElementById('histCv').addEventListener('mouseleave', function(){
  if (!H.geo && !H.mgeo) return;
  H.hover = -1;
  H.ctx.setTransform(1,0,0,1,0,0);
  H.ctx.clearRect(0, 0, H.cv.width, H.cv.height);
  H.ctx.setTransform(H.dpr, 0, 0, H.dpr, 0, 0);
  H.ctx.drawImage(H.off, 0, 0, H.W, H.Ht);
  hLegend(-1);
});

Array.prototype.forEach.call(document.querySelectorAll('#hMode b'), function(b){
  b.onclick = function(){ setHMode(b.getAttribute('data-m'), false); };
});

document.getElementById('hBack').onclick = function(){ StkView.back(); };

/* 展开/收起：用上一次的响应重画，不重新请求——PCF 盘中也变不了，
   为了一次折叠去等 300ms 甚至撞一次上游超时都不值得。
   监听挂在整块 #hHold 上：表头和底部按钮用的是同一个 data-holdm。 */
document.getElementById('hHold').addEventListener('click', function(e){
  /* 成分行点开个股：只认 A 股（港股/美股第二批再接），其余行保持不可点 */
  var rw = e.target && e.target.closest ? e.target.closest('.hhrow.ptr') : null;
  if (rw && H.hj && H.hj.rows){
    var sc = rw.getAttribute('data-s'), sy = rw.getAttribute('data-sym'), row = null;
    for (var i = 0; i < H.hj.rows.length; i++) if (H.hj.rows[i].c === sc){ row = H.hj.rows[i]; break; }
    if (row && sy){
      StkView.open({
        sym: sy, code: sc, name: row.n, px: row.p, chg: row.chg,
        w: row.w, ctr: row.ctr, etf: H.name || H.code,
      });
      return;
    }
  }
  var b = e.target && e.target.closest ? e.target.closest('[data-holdm]') : null;
  if (!b) return;
  H.holdAll = b.getAttribute('data-holdm') === '1';
  if (H.hj){
    renderHold(H.hj);
    // 收起时滚回顶部：不然停在 300 行处的滚动位置会落到一段空白上
    if (!H.holdAll) document.getElementById('hHold').scrollTop = 0;
  }
});

var HK_ZOOM_TIP = 'K 线可 ↑↓ 缩放区间（右端始终对齐最新一根）。';

/* 区间档位唯一入口：按钮点、键盘缩放都走这里，两份逻辑不会各自漂。
   rng = 0 是「全部」（DOM 上 data-r=0），内部一律按 0 存，取值时再兜成 d.n。 */
function hSetRange(rng){
  H.range = rng;
  H.hover = -1;
  var tot = (H.d && H.d.n) ? H.d.n : 0;
  var tabs = document.querySelectorAll('#hTabs span');
  for (var i=0;i<tabs.length;i++){
    var r = parseInt(tabs[i].getAttribute('data-r'), 10);
    var on = (r === rng) || (r === 0 && tot > 0 && rng >= tot);
    if (on) tabs[i].classList.add('on'); else tabs[i].classList.remove('on');
  }
  if (!H.d) return;
  hDraw();
  hLegend(-1);
  /* 备注要拼全三块，缺一块都会让人误判：
     根数（缩放了多少）→ 复权/分红（原始价有跳空）→ 末根是不是今日实时。
     原来这里是「只留 hAdjNote」，缩放一次「最后一根为今日行情」就消失了。 */
  var tot2 = H.d.n || 0;
  var nt = (rng > 0 && rng < tot2)
    ? ('近 ' + rng + ' / ' + tot2 + ' 个交易日。')
    : ('全部 ' + tot2 + ' 个交易日。');
  var a2 = hAdjNote();
  if (a2) nt += ' ' + a2;
  if (H.ext) nt += ' ' + hExtNote();
  document.getElementById('hNote').textContent = nt + ' ' + HK_ZOOM_TIP;
}

/* ↑↓ 缩放详情 K 线。这里改的是 H.range（显示最近多少根），数据本来就全在
   内存里（H.d 是整段历史），所以缩放是纯重绘，不发请求、不重新解析。
   贴近全量时吸附到「全部」（0），免得出现 231 根里的 230 根这种半截数。 */
var ZOOM_STEP = 1.35;
function histKZoom(dir){
  if (!document.getElementById('histMask').classList.contains('on')) return false;
  if (H.mode !== 'k' || !H.d || !H.d.n) return false;
  var tot = H.d.n;
  var cur = (H.range > 0 && H.range < tot) ? H.range : 0;   // 0 = 全部
  var base = cur || tot;
  var next = dir === 'in' ? base / ZOOM_STEP : base * ZOOM_STEP;
  next = Math.max(20, Math.min(tot, Math.round(next)));
  if (next >= tot - 1) next = 0;
  if (next === cur) return true;        // 到头了也吃掉按键，别让背景滚
  hSetRange(next);
  return true;
}

Array.prototype.forEach.call(document.querySelectorAll('#hTabs span'), function(t){
  t.onclick = function(){ hSetRange(parseInt(t.getAttribute('data-r'), 10)); };
});

var hResizeTimer = null;
window.addEventListener('resize', function(){
  if (!document.getElementById('histMask').classList.contains('on')) return;
  clearTimeout(hResizeTimer);
  hResizeTimer = setTimeout(function(){
    // 分时用 H.m 而不是 H.d，两个都要认，否则改窗口大小后图会被拉变形
    if (H.mode === 'val'){
      if (VAL.pts) drawVal(VAL.pts);
      return;
    }
    var ready = (H.mode === 'min') ? !!H.m : !!H.d;
    if (ready){ H.hover = -1; hDraw(); hLegend(-1); }
  }, 140);
});

/* ---------- 数据加载 ---------- */
/* 模块时间标记。两个时刻用同一套写法：
     截至 HH:MM  = 这批数据本身是什么时候的（快照 ts / 美股收盘 / 分时最后一根）
     算于 HH:MM:SS = 浏览器把它算完的时刻
   分开写是因为它们经常差几十秒：清单快照 09:52 到，位置诊断要串行读几十只历史，
   算完可能 09:52:40。只写「更新 09:52:40」会让人以为行情是 40 秒前的。

   pointTs 收三种：
     时间戳 → 「截至 MM-DD HH:MM」，跨日自动补日期（周末打开时 DATA_TS 还是上周五）
     字符串 → 原样当「截至」的宾语（"11-20 收盘"、"美东 11-21 收盘"）
     null   → 只写「算于」，给日频模块用：它们的时刻已经写在业务量里了

   kind 表示这批数怎么来的，决定状态点颜色（青实时／蓝快照／灰日频／橙过期）。
   槽是每个章节头里唯一的 .stm：先找后建，重复渲染不会堆出第二个。 */
function _p2(n){ return (n < 10 ? '0' : '') + n; }
function _hms(t){
  var d = new Date(t || Date.now());
  return _p2(d.getHours()) + ':' + _p2(d.getMinutes()) + ':' + _p2(d.getSeconds());
}
function _hm(t){
  var d = new Date(t || Date.now());
  return _p2(d.getHours()) + ':' + _p2(d.getMinutes());
}
/* 跨日的快照必须带日期：周末打开页面时 DATA_TS 还是上周五 15:00，
   只写「截至 15:00」会让人以为这是今天尾盘的数据。 */
function _when(t){
  var d = new Date(t), n = new Date();
  var same = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth()
    && d.getDate() === n.getDate();
  return (same ? '' : _p2(d.getMonth() + 1) + '-' + _p2(d.getDate()) + ' ') + _hm(t);
}
function stampN(id, pointTs, kind){
  var el = typeof id === 'string' ? document.getElementById(id) : id;
  if (!el) return;
  // 上游挂掉时调用方会给标题挂 warn（衍生品的 .n.warn），槽跟着一起变橙，
  // 别出现「文字说有问题、灯还是绿的」这种自相矛盾
  if (el.classList && el.classList.contains('warn')) kind = 'stale';
  kind = kind || 'snap';
  var box = el.parentNode.querySelector('.stm');
  if (!box){
    box = document.createElement('span');
    box.className = 'stm';
    /* 槽挂在行的最右端，「重算 / 刷新」在它左边。这样十二个区块的时点落在同一条
       竖线上（按钮宽度不同，若槽排在按钮左边，右边缘会差 30–50px）。
       资讯条的「收起」是折叠开关，必须留在最右，槽插在它前面。 */
    var fold = el.parentNode.querySelector('.ofold');
    if (fold) el.parentNode.insertBefore(box, fold);
    else el.parentNode.appendChild(box);
  }
  // 标题里的占位符「-」清掉，否则「- 截至 15:00」这种看着像负号
  var base = String(el.textContent || '').trim();
  if (base === '-' || base === '—') el.textContent = '';
  var lead = typeof pointTs === 'string' ? ('截至 ' + pointTs)
    : pointTs ? ('截至 ' + _when(pointTs)) : '';
  box.setAttribute('data-k', kind);
  box.setAttribute('data-at', String(Date.now()));
  // 字符串时刻（"11-20 收盘"、"15:00"）没法换算成毫秒，用本次渲染时刻当基准：
  // 它跟着这批数到达的时间走，断流时同样能把灯点橙
  if (typeof pointTs === 'number') box.setAttribute('data-ts', String(pointTs));
  else if (typeof pointTs === 'string') box.setAttribute('data-ts', String(Date.now()));
  else box.removeAttribute('data-ts');
  // 没有「截至」时，算于就是槽里唯一的内容，不能再挂 hide-sm——否则手机上
  // 只剩一个孤零零的点（衍生品收盘态、情绪暂不可用都是这种情况）
  box.innerHTML = '<i class="stdot"></i><span class="tsm">' + lead
    + (lead ? '<span class="hide-sm">' : '<span>') + (lead ? ' · ' : '')
    + '算于 ' + _hms() + '</span></span>';
  tickStamps();
}

/* 过期判定只在「数据本该在动」的时候做：收盘后停在 15:00 是正常的，不该报橙。
   实时类三分钟没动、快照类十五分钟没动，盘中就一定是哪一环断了。
   日频不判——它的时点已经写明是哪个交易日，变不变都说得清楚。 */
var ST_TTL = { live: 180000, snap: 900000 };
function tickStamps(){
  var now = Date.now(), open = isOpen();
  var els = document.querySelectorAll('.stm');
  for (var i = 0; i < els.length; i++){
    var b = els[i];
    var k = b.getAttribute('data-k') || 'snap';
    var stale = (k === 'stale');
    if (!stale && open && ST_TTL[k]){
      var ts = parseInt(b.getAttribute('data-ts') || '0', 10);
      if (ts && now - ts > ST_TTL[k]) stale = true;
    }
    if (stale){ if (b.className.indexOf('stale') < 0) b.className = 'stm stale'; }
    else if (b.className.indexOf('stale') >= 0) b.className = 'stm';
  }
}
setInterval(tickStamps, 10000);

function setStale(msg, bad){
  var el = document.getElementById('staleBar');
  if (!msg){ el.style.display = 'none'; el.textContent = ''; el.className = 'stalebar'; return; }
  el.style.display = 'block';
  el.className = 'stalebar' + (bad ? ' bad' : '');
  el.textContent = msg;
}

function loadFull(){
  return fetch('/api/all').then(function(r){ return r.json(); }).then(function(j){
    if (!j.raw){ throw new Error(j.error || '无数据'); }
    DATA_SRC = j.src;
    var items = normalize(j.src, j.raw);
    markKeep(items);                 // 先定每组的代表标的，渲染和统计都依赖它
    // 价格变动闪烁依赖前后对比，保留 lastP
    DATA = items;
    STATS = computeStats(items);
    renderOvernight();               // 隔夜卡里映射的 ETF 涨跌跟着快照走
    // 时间以服务端为准：这是「数据本身」的时刻，不是「浏览器收到」的时刻。
    // 上游挂了的时候后端会把旧快照原样发回来并打上 stale，这里必须照实标出来，
    // 而不是盖一个「更新 17:52」让人以为是最新的。
    DATA_TS = j.ts || Date.now();
    if (retryTimer){ clearTimeout(retryTimer); retryTimer = null; }

    // 页脚不再显示「更新 时间 · 数据源 · 只数」：时间戳已经在各卡片标题右侧，
    // 数据源异常走下面的 stale 横幅与 /help 里的实测入口，不需要常驻一行。
    // 横幅贴在卡片下面：表格很长，旧 footer 里的提示根本看不见
    setStale(j.stale
      ? '行情源暂时不可用，正在显示 ' + Math.max(1, Math.round((Date.now() - DATA_TS) / 60000))
        + ' 分钟前的快照，后台自动重试中（自选行情不受影响，走腾讯直连）'
      : '', false);

    var hasPm = items.some(function(x){ return x.pm != null; });
    void hasPm;

    renderCounts(); renderList(); renderWatch(); renderSectors();
    // 这几块共用同一份快照，「截至」一致；各模块自己也可能再打一次（重算按钮），幂等
    stampN('secN', DATA_TS, 'snap');
    stampN('listN', DATA_TS, 'snap');
    // 提醒跟着全量快照走（60 秒一刷），不挂在 5 秒的自选行情上——
    // 池子是全市场的，拿自选那几十只的价格去扫「全市场」是假的
    scanAll();
    // 板块基准和历史是两个来源：基准走 /api/secdaily（KV，60 秒边缘缓存），
    // 首屏不等它——先把涨跌画出来，基准回来再补一次，页面不会白等一个来回
    if (SEC_BASE === null && !SEC_REQ){
      SEC_REQ = true;
      loadSecBase().then(function(){ if (SECS.length) renderSectors(); });
    }
    loadMktSnap();
    loadSenti();                     // 情绪卡独立加载：/api/senti 挂了不该拖住四象限
    hRefresh();                      // 弹窗开着就跟着这次快照重算最后一根
    // 涨速榜的池子是从这份快照里挑的，第一次拿到数据才有得挑
    if (!SPD.rows.length && !SPD.loading) spdFetch();
  }).catch(function(e){
    setStale('行情源暂时不可用（' + e.message + '），15 秒后自动重试；自选行情走腾讯直连，不受影响', true);
    if (!DATA.length){
      var lbody = document.getElementById('listBody');
      lbody.innerHTML =
        '<tr><td colspan="12" class="lerr">'
        + '<b>行情源暂时不可用</b>'
        + '<span>' + esc(String(e.message || e)) + '</span>'
        + '<button type="button" id="btnListRetry">立即重试</button></td></tr>';
      // 自动重试是 15 秒后，但人不会盯着时钟等——给一个能点的
      var rb = document.getElementById('btnListRetry');
      if (rb) rb.addEventListener('click', function(){
        rb.disabled = true; rb.textContent = '重试中…';
        if (retryTimer){ clearTimeout(retryTimer); retryTimer = null; }
        loadFull();
      });
    }
    // 15 秒后自己再试一次，别干等下一个 60 秒周期
    if (!retryTimer) retryTimer = setTimeout(function(){ retryTimer = null; loadFull(); }, 15000);
  });
}

/* 自选高频：浏览器 <script> 直连腾讯
   ---------------------------------------------------------------
   腾讯 qt.gtimg.cn 返回 GBK，Cloudflare Worker 的 TextDecoder 不支持 gbk，
   但浏览器加载外部 <script> 时会按响应头 charset 自动用 GBK 解码，中文正常。
   且 <script> 不受 CORS 限制（返回的是 v_sh510300="..." 这种赋值语句）。
   结果：零后端成本、不消耗 Worker 请求额度、无 CPU 限制的高频通道。 */
function toTX(c){
  if (c.charAt(0) === '5' || c.charAt(0) === '6') return 'sh' + c;
  if (c.charAt(0) === '0' || c.charAt(0) === '1') return 'sz' + c;
  return 'sh' + c;
}

/* ---------- 盘中提醒 ----------
   ETF 的现价是派生的：约等于篮子价值 × (1 + 溢价)。所以「今天涨 2%」这件事里，
   绝大部分信息属于它跟踪的指数，只有很小一部分属于这只 ETF 自己。
   拿绝对涨跌幅当唯一条件，两头的错都犯了：
   指数拉 3% 的日子，池子里几十只同时越线，弹窗等于复读大盘；
   指数横盘的日子，一只盘口薄的票被一笔单子打出 1.5%，反而不报。

   盯市要盯的是「指数解释不了的那部分」，四类：

   1) 放量异动 —— 今日成交额按进度折算后 ÷ 前 20 日均额。量是唯一没法伪造的东西，
      但它必须和价格同向才构成事件：只放量不动价，多半是套利或换仓。
   2) 折溢价越界 —— 阈值必须按类别给。跨境 8%（QDII 有额度限制，常年溢价 3~6%
      是结构性的，用 2.5% 等于天天响）、商品 1.8%、股票 1.2%。一个绝对值套所有
      类别，等于对跨境天天响、对股票永不响。
   3) 横截面极端 —— 当日涨跌在池子里的分位（≥99 分位且 ≥3%）。
      用分位不用固定阈值：名次天然随市场伸缩，牛市里前 5 名是 +6%，震荡市里是 +2%。
   4) 位置突破 —— 一年新高新低、20 日新高新低、站上/跌破 MA20、连阳连阴、布林轨。
      这类必须「边沿触发」：从「不在」变「进入」的那一刻记一条。按状态报的话，
      普跌日一天 60 只创 20 日新低，列表直接没法看。

   输出分两层，因为「多」和「不打扰」只能靠分层同时满足：
     · 弹窗/系统通知 —— 只有 1、2、3 三类，一天十来条，都是「这只出事了」；
     · 今日异动列表 —— 上面三类 + 4 的全部，门槛降到 1.3 倍/1%，一天一百多条，
       挂在右下角浮标上，想看才拉开。不打断，但想查的时候全在。

   范围是全市场同指数去重池，不是自选。池子在服务端定（gen_etf_base.mjs）：
   一个指数一票、留 20 日均额最大的那只，再剔债券货币、只留 ≥5000 万。
   为什么不用自选：自选那几十只本来就是池里的子集，单独一套阈值等于把
   「我关注了它」当成「它更值得报警」，而实际问题从来不是漏掉自选。

   能力边界写在明处：这是**页面内**提醒，标签页关掉就没了。真要做 7×24 推送得配
   Web Push（需要 VAPID 密钥和订阅端点持久化），或走企业微信机器人，那是另一套东西。
   这里不假装自己是推送。 */

var ALERT = { on:false, evr:2.0, chg:1.5, rank:5 };
/* 折溢价阈值（%），按跟踪标的类别伸缩。cross 给到 8 是因为 QDII 的额度限制
   让溢价变成了结构性的：纳指、日经、标普这类常年 3~6%，2.5% 的阈值等于天天响，
   响到第三天就没人看了。真要抓「炒起来了」，得靠同组内相对中位偏离，那是下一步。 */
var ALERT_PMK = { cross:8.0, commodity:1.8, stock:1.2 };
/* 列表收录门槛：比弹窗松一档。1.3 倍量 / 1% 涨跌是实测出来的——
   再松（1.0 倍、0.5%）就是「所有 ETF 都在呼吸」，一天三百条。 */
var EV_LOW_EVR = 1.3, EV_LOW_CHG = 1.0;
/* 放量还要求绝对成交额兜底：几百万的小票放量 3 倍也只有两千万，走不掉货，
   而且它的「放量」经常只是做市商报价刷新。 */
var EV_MIN_AMT = 5e7;

var ALERT_HIT = {};           // 当日已入列 key（cat|tag|code），防同一条报两遍
var ALERT_MUTE = {};          // 弹窗冷却：key -> 上次弹的时间
var ALERT_DAY = '';
var ALERT_LOG = [];           // 本次会话的弹窗流水（抽屉里的主数据是 EVD_STORE）
var ETFB = null;              // 日线基线：{d, c:[code], f:[字段名], data:[[...]]}
var ETFB_IDX = null;          // code -> data 下标
var BASE_BAD = false;         // 基线取不到：退化成纯横截面 + 折溢价
var POOL = [];                // 当前池子（DATA 里的对象引用）
var EVD_STORE = {};           // 交易日 -> 条目数组
var EVD = null;               // 正在看的那个交易日的数组（EVD_STORE 里的引用）
var EV_VIEW = '';             // 正在看的交易日
var EV_CAT = 'all';
var EV_SAVE_T = 0;            // 排程中的写盘定时器
var EV_DIRTY = false;         // 有未落盘的变化
var EV_PICK = '';             // 用户手动点过哪一天；空 = 跟着最新交易日走
var BASE_TRY = 0;             // 基线取失败过几次（用于退避重试）

try {
  var aj = localStorage.getItem('etf_alert');
  if (aj){ var ao = JSON.parse(aj);
    /* 只认 v=2。旧版存的是 {chg:2.0, spd:0.8, pm:2.0, scope:'all'}，那个 chg 是
       「绝对涨跌幅阈值」，语义跟现在的「配量能用的涨跌门槛」不是一回事——
       照读会让老用户一直卡在 2%，而新阈值默认是 1.5%，他改都没地方改。
       宁可让他重设一次，也不要静默沿用一套已经失效的口径。 */
    if (ao.v === 2){
      if (+ao.evr > 0) ALERT.evr = +ao.evr;
      if (+ao.chg > 0) ALERT.chg = +ao.chg;
      if (+ao.rank > 0) ALERT.rank = +ao.rank;
    }
  }
} catch(e){}

function alertSave(){
  try { localStorage.setItem('etf_alert', JSON.stringify({
    v:2,
    evr:ALERT.evr, chg:ALERT.chg, rank:ALERT.rank })); } catch(e){}
}

/* 交易日 key，YYYYMMDD。用本地日期而不是 UTC：北京时间 16:00 收盘后
   再看页面，不该被算成第二天（UTC 那天才 08:00）。 */
function dayKey(d){
  d = d || new Date();
  var m = d.getMonth() + 1, dd = d.getDate();
  return '' + d.getFullYear() + (m < 10 ? '0' : '') + m + (dd < 10 ? '0' : '') + dd;
}
ALERT_DAY = dayKey();

/* 「交易日」不等于「日历日」。
   周六早上打开页面，行情快照还是周五 15:00 收盘那一刻，但 dayKey() 已经是新的
   日历日：按日历日分桶会凭空开一个空桶，浮标显示 0 或几条零星记录，而周五那天的
   收盘状态躺在日期切换里——用户看到的就是「记录全没了」。

   所以桶按「这份数据属于哪个交易日」分，两条规则：
   1) 快照时间落后当前 20 分钟以上，就认快照那一刻的日期（上游停了、缓存了，
      页面显示的其实还是那天的收盘）；
   2) 周六周日没有交易，一律退回上一个周五。
   两个条件都不满足（盘中、盘后不久）就是今天。 */
function tradeDay(){
  var now = new Date(), d = now;
  if (typeof DATA_TS === 'number' && DATA_TS > 0 && (now - DATA_TS) > 20 * 60000){
    var s = new Date(DATA_TS);
    if (s.getTime() < now.getTime()) d = s;
  }
  var w = d.getDay();
  if (w === 0) d = new Date(d.getTime() - 2 * 86400000);
  else if (w === 6) d = new Date(d.getTime() - 86400000);
  return dayKey(d);
}

/* ---------- 基线 ---------- */
function baseGet(code){
  if (!ETFB || !ETFB_IDX) return null;
  var i = ETFB_IDX[code];
  if (i == null) return null;
  var v = ETFB.data[i];
  if (!v) return null;
  // 字段顺序由文件里 f 决定，不在这里写死下标——加字段时旧文件不会静默错位
  var o = {};
  for (var k = 0; k < ETFB.f.length; k++) o[ETFB.f[k]] = v[k];
  o.amt20 = (o.amt20 || 0) * 1e4;       // 文件里存的是万元，换回元
  return o;
}

function loadBase(done){
  fetch('/api/etfbase').then(function(r){ return r.json(); }).then(function(j){
    if (!j || !j.c || !j.data || !j.data.length) throw new Error('基线为空');
    ETFB = j;
    ETFB_IDX = {};
    for (var i = 0; i < j.c.length; i++) ETFB_IDX[j.c[i]] = i;
    BASE_BAD = false;
    BASE_TRY = 0;
    paintPoolN();
    if (done) done(true);
  }).catch(function(){
    // 基线取不到不报错：横截面和折溢价不依赖它，页面照常提醒。
    // 但量能和位置这两类会静默消失——所以面板顶上要挂横幅，池子标签上也有提示。
    BASE_BAD = true;
    paintPoolN();
    if (done) done(false);
    /* 这个文件只有 15KB，一次冷启动抖动就永久降级太亏：位置类整块消失，清单只剩
       横截面那十条，看上去就像「今天没事」，而真相是「没算」。退避重试三次
       （5s / 20s / 60s），取到后立刻补扫一轮，位置类自己会长回来。 */
    if (BASE_TRY < 3){
      var wait = [5000, 20000, 60000][BASE_TRY] || 60000;
      BASE_TRY++;
      setTimeout(function(){
        loadBase(function(ok){ evPaint(); if (ok) scanAll(); });
      }, wait);
    }
  });
}

/* ---------- 池子 ----------
   有基线就直接认基线里的代码：池子的定义只有一个事实来源（服务端），
   页面不自己再算一遍「谁是同指数代表」，两端不会因为按当日成交额选
   还是按 20 日均额选而错位。 */
function alertPool(){
  var arr = [], i, x;
  if (ETFB_IDX){
    for (i = 0; i < DATA.length; i++){
      x = DATA[i];
      if (ETFB_IDX[x.c] == null) continue;
      if (!(x.p > 0) || x.pre) continue;
      if (!isFinite(x.chg)) continue;
      arr.push(x);
    }
    return arr;
  }
  // 降级：基线还没回来（或 data 分支上还没有这个文件）。
  // 退回「同指数去重 + 当日成交额」，只够支撑横截面与折溢价两类。
  for (i = 0; i < DATA.length; i++){
    x = DATA[i];
    if (!x || !isFinite(x.chg) || !(x.amt > 0) || x.pre) continue;
    if (x.g === 'bond' || x.g === 'money') continue;
    if (!isRep(x)) continue;
    arr.push(x);
  }
  return arr;
}

function paintPoolN(){
  var el = document.getElementById('poolN');
  if (!el) return;
  if (ETFB) el.textContent = ETFB.n;
  else el.textContent = BASE_BAD ? '—' : '…';
}

/* ---------- 异动列表 ---------- */
/* 分类名不用「位置↑ / 位置↓」：箭头在部分中文字体里是半角符号，11.5px 下
   要么被挤掉、要么看起来像标点。用「走强/走弱」四个字，意思一样，宽度稳定。
   这两类装的是「创新高、站上 MA20、连阳」和「创新低、跌破 MA20、连阴」。 */
var EV_CATS = [
  { k:'all',   n:'全部' },
  { k:'evr',   n:'量能' },
  { k:'pm',    n:'溢价' },
  { k:'posup', n:'走强' },
  { k:'posdn', n:'走弱' },
  { k:'rank',  n:'横截面' },
];
var EV_CATN = { evr:'量能', pm:'溢价', posup:'走强', posdn:'走弱', rank:'横截面' };

function evLoad(){
  try {
    var o = JSON.parse(localStorage.getItem('etf_evd_v1') || '{}');
    EVD_STORE = (o && typeof o === 'object' && !Array.isArray(o)) ? o : {};
  } catch(e){ EVD_STORE = {}; }
  // 留最近 5 个交易日。再长就开始吃容量，而两周前的异动本来也没人回看。
  var ks = Object.keys(EVD_STORE).sort();
  while (ks.length > 5) delete EVD_STORE[ks.shift()];
  /* 默认看「最新那个交易日」，而不是「今天」：周末和节假日没有今天这一桶，
     硬指向它只会造出一个空页面，把最后一天的收盘状态藏到切换条后面。 */
  var td = tradeDay();
  EV_VIEW = EVD_STORE[td] ? td : (ks.length ? ks[ks.length - 1] : td);
  if (!EVD_STORE[EV_VIEW] && !ks.length) EVD_STORE[EV_VIEW] = [];
  EVD = EVD_STORE[EV_VIEW] || [];
}

/* 存盘合并写：一次扫描可能连着加十几条，每条都写 localStorage 会在弱机上
   卡出一帧 30ms。所以攒 700ms 写一次。

   必须是「防抖 + 尾写」而不是「节流丢弃」：一开始写成「1.5 秒内只写第一次」，
   结果一轮扫描 51 条只落盘了前 34 条——开头几条触发写入，1.5 秒内的后续全被
   挡掉，而下一轮扫描因为 ALERT_HIT 已记过、加不出新条目，就再也不会补写。
   刷新一次页面，当天的记录无声少一截。
   收尾用定时器补写，外加藏页/关页时各 flush 一次（移动端 beforeunload 常常不触发）。 */
function evSave(){
  EV_DIRTY = true;
  if (EV_SAVE_T) return;
  EV_SAVE_T = setTimeout(function(){ EV_SAVE_T = 0; evFlush(); }, 700);
}

function evFlush(){
  if (!EV_DIRTY) return;
  EV_DIRTY = false;
  try { localStorage.setItem('etf_evd_v1', JSON.stringify(EVD_STORE)); } catch(e){}
}

function evToday(){
  var k = tradeDay();
  if (!EVD_STORE[k]) EVD_STORE[k] = [];
  return EVD_STORE[k];
}

/* 入列。tag 区分同类别下的不同形态（新高 / 站上 MA20 …），否则一只票
   创了新高又站上 MA20 会被并成一条，丢掉一半信息。

   只给「事件」用：量能、折溢价、横截面。这些是「此刻发生了一次」，
   记下来就不该再变。位置类走 evPosAdd / evPosSync 那套（状态，整批替换）。 */
function evAdd(cat, tag, x, txt, sub, cls, pop){
  var k = cat + '|' + tag + '|' + x.c;
  if (ALERT_HIT[k]) return false;
  /* ALERT_HIT 只在内存里，刷新页面就空。记录本身存在 localStorage，
     空了再扫一轮会把一天前的条目重新 push 一遍——同一只票在列表里出现两次，
     日期计数也跟着虚高。按「当天已有同 key」再挡一次。 */
  var day = evToday();
  for (var i = 0; i < day.length; i++){
    var e = day[i];
    if (e.cat === cat && e.tag === tag && e.c === x.c){ ALERT_HIT[k] = 1; return false; }
  }
  ALERT_HIT[k] = 1;
  day.push({ t: Date.now(), c: x.c, n: x.n, cat: cat, tag: tag,
    txt: txt, sub: sub, cls: cls || '' });
  evSave();
  if (pop) alertPop(x.n + ' ' + txt, sub, cls, k);
  return true;
}

/* ---------- 位置类：状态，不是事件 ----------
   原来按边沿触发（昨天不在、今天在），一天只记「刚进入」那一条。问题是你
   十点开页面看到的是一只票，下午再看还是那一条，而那些已经在新高 / 已经在
   MA20 上方的票从头到尾没露过面——「有谁在走强」这件事根本看不到。

   改成快照：每轮扫描重算「此刻处于该状态的全体」，整批替换掉上一轮的位置类
   条目。掉出状态的自动消失，一直在的持续出现。t 沿用上一轮同 key 的时间，
   所以「从 10:23 起就在新高」不会每轮都刷新成当前时刻。 */
function evPosAdd(snap, cat, tag, x, txt, sub, cls){
  var k = cat + '|' + tag + '|' + x.c;
  if (snap[k]) return;
  snap[k] = { t: Date.now(), c: x.c, n: x.n, cat: cat, tag: tag,
    txt: txt, sub: sub, cls: cls || '' };
}

function evPosSync(snap){
  var day = evToday();
  var oldT = {}, keep = [], i, e, k;
  for (i = 0; i < day.length; i++){
    e = day[i];
    if (e.cat === 'posup' || e.cat === 'posdn') oldT[e.cat + '|' + e.tag + '|' + e.c] = e.t;
    else keep.push(e);
  }
  for (k in snap){
    e = snap[k];
    if (oldT[k]) e.t = oldT[k];
    keep.push(e);
  }
  /* 就地改。EVD 指向的就是 EVD_STORE[dayKey()] 这个数组，换引用会让
     正在看的抽屉指向一块没人再更新的旧数据。 */
  day.length = 0;
  for (i = 0; i < keep.length; i++) day.push(keep[i]);
  if (EVD !== day) EVD = day;
  return keep.length;
}

/* ---------- 弹窗 ---------- */
function alertPop(title, body, cls, key){
  var box = document.getElementById('alertBox');
  var panel = document.getElementById('evPanel');
  var panelOpen = panel && panel.className.indexOf('show') >= 0;
  // 抽屉开着的时候不弹浮层：两者一个右上、一个右侧，浮层会正好压在列表上，
  // 而且列表本来就是浮层的完整版——同一件事没必要说两遍。
  if (box && !panelOpen){
    var d = document.createElement('div');
    d.className = 'aitem ' + (cls || '');
    d.innerHTML = '<b>' + esc(title) + '</b><small>' + esc(body) + '</small>';
    // 拦住冒泡：document 上挂着「点空白关抽屉」，不拦的话点浮层会先开抽屉、
    // 再被同一个 click 关掉
    d.onclick = function(ev){ ev.stopPropagation(); evOpen(); };
    d.style.pointerEvents = 'auto';
    box.appendChild(d);
    setTimeout(function(){ if (d.parentNode) d.parentNode.removeChild(d); }, 9000);
    while (box.children.length > 4) box.removeChild(box.firstChild);
  }

  ALERT_LOG.push({ t:Date.now(), title:title, body:body, cls:cls || '' });
  if (ALERT_LOG.length > 100) ALERT_LOG = ALERT_LOG.slice(-100);

  if (window.Notification && Notification.permission === 'granted'){
    try { new Notification(title, { body: body, tag: key, silent: false }); } catch(e){}
  }
  if (document.hidden){
    document.title = '● ' + title.replace(/^.*?·/, '') + ' · ETF 盯盘';
  }
}

/* 冷却：同一标的同一类型 N 分钟内只弹一次。没有这个，一只票在阈值附近
   来回抖，60 秒一条，比不提醒更糟。 */
function alertCool(key, min){
  var now = Date.now(), last = ALERT_MUTE[key];
  if (last && now - last < (min || 30) * 60000) return false;
  ALERT_MUTE[key] = now;
  return true;
}

/* ---------- 扫描 ----------
   一轮扫描做四件事：算池内横截面上下文、逐只判四类信号、入列、限量弹窗。
   挂在全量快照（60 秒）上跑，不挂在 5 秒的自选行情上——池子是全市场的，
   拿自选那几十只的价格去扫「全市场」是假的。 */
function scanAll(){
  if (!DATA.length) return;
  var pool = alertPool();
  POOL = pool;
  paintPoolN();
  var n = pool.length;
  if (!n) return;

  /* 开盘前什么都不判：9:30 之前快照里的「现价」还是昨收，位置类会把昨天的
     收盘状态原样重记一遍到「今天」这个新桶里，看起来就像今天已经走出了一整
     套行情；横截面的涨跌幅也全是 0，前 N 名等于随机排。这段保持上一交易日的
     视图不动，等第一笔成交再说。 */
  var prog = dayProgress();
  var open = isOpen();
  /* 「提醒 关」关的是打扰，不是记录：清单照记得，只是不弹浮层/系统通知。
     这两件事得分开——关掉提醒的人，盘后还是想回看今天都出了什么事；
     而正在开会的人，要的是别响，不是「连记录一起丢」。 */
  var canPop = ALERT.on && open;
  if (prog <= 0 && !open) return;

  /* 桶按「快照属于哪个交易日」走（周末、节假日都不翻页），
     并且只在用户没手动翻日期的时候把视图拉回最新那天。 */
  var today = tradeDay();
  if (today !== ALERT_DAY){
    ALERT_DAY = today; ALERT_HIT = {}; ALERT_MUTE = {};
    /* 清掉「未来桶」：旧版按日历日分桶，周末会凭空造出一个只装了几条
       横截面的假日期。现在桶跟交易日走，比最新交易日还新的桶一定是那个残渣。 */
    for (var dk in EVD_STORE){ if (dk > today) delete EVD_STORE[dk]; }
    if (!EVD_STORE[EV_VIEW]) EV_PICK = '';
  }
  if (!EV_PICK || EV_PICK === today) EV_VIEW = today;
  EVD = evToday();

  var i, x, b;
  var posSnap = {};        // 本轮位置类的全量，扫完整批替换进记录

  /* ---- 横截面：分位与排名 ----
     排序一次，正负两端各取。99 分位用线性插值——200 只的池子里 1% 就是第 2 名，
     取整会变成「第 2 名永远触发」，插值能让阈值随分布慢慢移动。 */
  var chgs = [];
  for (i = 0; i < n; i++) if (isFinite(pool[i].chg)) chgs.push(pool[i].chg);
  chgs.sort(function(a, b2){ return a - b2; });
  var p99 = quantile(chgs, 0.99), p01 = quantile(chgs, 0.01);

  var up = [], dn = [];
  for (i = 0; i < n; i++){
    x = pool[i];
    if (!isFinite(x.chg)) continue;
    if (x.chg > 0) up.push(x); else if (x.chg < 0) dn.push(x);
  }
  up.sort(function(a, b2){ return b2.chg - a.chg; });
  dn.sort(function(a, b2){ return a.chg - b2.chg; });
  var rk = Math.max(1, Math.round(ALERT.rank) || 5);

  // 排名类进列表：涨跌各取前 N 名。
  // tag 用 'top'/'bot' 而不是名次——按名次做 tag 的话，10:00 的第 1 名和 14:00
  // 的第 1 名是「同一条」，但换了一只票就成了新的一条，一天下来能攒出几十条
  // 「池内第 1」。按票去重，一只一天只记一次首次进榜。
  for (i = 0; i < up.length && i < rk; i++){
    x = up[i];
    if (x.chg < EV_LOW_CHG) break;
    evAdd('rank', 'top', x, fpc(x.chg) + ' 池内领涨',
      '第 ' + (i + 1) + ' 名 · 成交 ' + fmtAmt(x.amt) + (x.ix ? ' · 跟踪 ' + x.ix : ''), 'up', false);
  }
  for (i = 0; i < dn.length && i < rk; i++){
    x = dn[i];
    if (x.chg > -EV_LOW_CHG) break;
    evAdd('rank', 'bot', x, fpc(x.chg) + ' 池内领跌',
      '倒数第 ' + (i + 1) + ' · 成交 ' + fmtAmt(x.amt) + (x.ix ? ' · 跟踪 ' + x.ix : ''), 'dn', false);
  }

  var pops = 0, popMax = 2;      // 一轮最多弹两条：池子 200 只，同时触发的概率不低
  var settled = prog >= 0.999;   // 收盘了：amt 就是全天额，不需要按进度折算

  for (i = 0; i < n; i++){
    x = pool[i];
    b = baseGet(x.c);
    var cat = x.g === 'cross' ? 'cross' : (x.g === 'commodity' ? 'commodity' : 'stock');

    /* ---- 1) 放量 ----
       早盘 25% 进度内不判：分母是「已交易分钟」，10 点前 prog 只有 0.12，
       今日累计额除以它会放大 8 倍，任何一只都在「放量 5 倍」。

       收盘后要再判一次：prog=1、amt 就是全天成交额，此时的「放量 X 倍」是当天
       最干净的那一个读数，没有折算误差。不判的话，下午两点半以后才放出来的量、
       以及那些页面当时没开着的时段，收盘一看清单就是空的——而盘后要看的恰恰
       就是「今天谁真的放量了」。 */
    if (b && b.amt20 > 0 && prog >= 0.25 && (open || settled)){
      /* 判定和显示用同一个数：直接拿原始 evr 判、用 toFixed(2) 显示，
         会出现「界面写着 2.00 倍、却没弹窗」——实际是 1.9996。
         先四舍五入到显示精度再判，两处永远一致。 */
      var evr = Math.round((x.amt / prog) / b.amt20 * 100) / 100;
      var evrTxt = evr.toFixed(2) + ' 倍';
      if (evr >= ALERT.evr && Math.abs(x.chg) >= ALERT.chg && x.amt >= EV_MIN_AMT){
        if (evAdd('evr', 'hi', x, '放量 ' + evrTxt + ' · ' + fpc(x.chg),
          '今日折算 ' + fmtAmt(x.amt / prog) + ' / 20 日均 ' + fmtAmt(b.amt20)
            + (x.ix ? ' · 跟踪 ' + x.ix : ''),
          x.chg > 0 ? 'up' : 'dn', canPop && pops < popMax && alertCool('evr|' + x.c, 45))){
          pops++;
        }
      } else if (evr >= EV_LOW_EVR && Math.abs(x.chg) >= EV_LOW_CHG){
        evAdd('evr', 'lo', x, evrTxt + '量 · ' + fpc(x.chg),
          '今日折算 ' + fmtAmt(x.amt / prog) + ' / 20 日均 ' + fmtAmt(b.amt20),
          x.chg > 0 ? 'up' : 'dn', false);
      }
    }

    /* ---- 2) 折溢价 ----
       两个方向都报，但含义相反：溢价是「追高要付的钱」，折价是「便宜买的机会」。
       文案跟着方向变，不然「溢价 -1.2%」会被读成「溢价很小」。 */
    if (x.pm != null && isFinite(x.pm)){
      var thr = ALERT_PMK[cat];
      if (Math.abs(x.pm) >= thr){
        var pmTxt = (x.pm > 0 ? '溢价 +' : '折价 ') + x.pm.toFixed(2) + '%';
        var pmSub = (x.pm > 0
          ? '场内比净值贵 ' + x.pm.toFixed(2) + '%，追高要付这笔钱'
          : '场内比净值便宜 ' + Math.abs(x.pm).toFixed(2) + '%，注意流动性与限购')
          + (x.iopv != null ? ' · IOPV ' + x.iopv.toFixed(3) : '')
          + ' · 阈值 ' + thr + '%（' + (cat === 'cross' ? '跨境' : cat === 'commodity' ? '商品' : '股票') + '）';
        if (evAdd('pm', x.pm > 0 ? 'p' : 'd', x, pmTxt, pmSub,
          x.pm > 0 ? 'up' : 'dn', canPop && pops < popMax && alertCool('pm|' + x.c, 60))){
          pops++;
        }
      }
    }

    /* ---- 3) 横截面极端 ----
       两个条件都要：分位（今天在池子里算不算极端）和绝对值（是否真够大）。
       只有分位，死水日会把 +0.4% 报成异动；只有绝对值，普跌日等于复读大盘。

       只弹窗、不入列：极端的前 1% 一定已经在上面「前 N 名」里了，
       再记一条就是同一只票在列表里出现两次。 */
    if ((x.chg >= p99 && x.chg >= 3) || (x.chg <= p01 && x.chg <= -3)){
      var ek = 'ext|' + x.c;
      if (canPop && pops < popMax && alertCool(ek, 90)){
        pops++;
        alertPop(x.n + ' ' + fpc(x.chg),
          '池内 ' + (x.chg > 0 ? '前 1%' : '后 1%') + '（' + (x.chg > 0 ? p99 : p01).toFixed(2)
            + '% 分位线）· 成交 ' + fmtAmt(x.amt) + (x.ix ? ' · 跟踪 ' + x.ix : ''),
          x.chg > 0 ? 'up' : 'dn', ek);
      }
    }

    /* ---- 4) 位置 ----
       这一类是「状态」不是「事件」：现在有哪些票在新高、在均线上方、连阳几根。
       所以不按边沿采集，全部写进 posSnap，一轮扫完整批替换。十点看到的和
       下午看到的都是「此刻的全集」，而不是「这中间变化的那几只」。

       MA20 这条要加偏离门槛（3%）：普跌日池子里 160 只有 131 只在均线下方，
       不设门槛的话「走弱」栏整栏就是「今天在跌的全体」，等于没有信息。
       一年/20 日高低、布林轨、连阳连阴本身稀有，不需要门槛。 */
    if (b && x.p > 0){
      var p = x.p;
      if (b.hi250 > 0){
        if (p >= b.hi250){
          evPosAdd(posSnap, 'posup', 'yhi', x, '创一年新高 ' + p.toFixed(3),
            '前 250 日最高 ' + b.hi250.toFixed(3) + ' · 现价高出 '
              + ((p / b.hi250 - 1) * 100).toFixed(2) + '%', 'up');
        } else if (p >= b.hi250 * 0.99){
          evPosAdd(posSnap, 'posup', 'yhi9', x, '逼近一年新高 ' + p.toFixed(3),
            '距 ' + b.hi250.toFixed(3) + ' 还差 ' + ((b.hi250 / p - 1) * 100).toFixed(2) + '%', 'up');
        }
        // 已经创一年新高的不再重复记 20 日新高
        if (p >= b.up20 && p < b.hi250){
          evPosAdd(posSnap, 'posup', 'dhi', x, '创 20 日新高 ' + p.toFixed(3),
            '前 20 日最高 ' + b.up20.toFixed(3), 'up');
        }
        if (p <= b.lo250){
          evPosAdd(posSnap, 'posdn', 'ylo', x, '创一年新低 ' + p.toFixed(3),
            '前 250 日最低 ' + b.lo250.toFixed(3) + ' · 现价低出 '
              + ((1 - p / b.lo250) * 100).toFixed(2) + '%', 'dn');
        } else if (p <= b.lo250 * 1.01){
          evPosAdd(posSnap, 'posdn', 'ylo9', x, '逼近一年新低 ' + p.toFixed(3),
            '距 ' + b.lo250.toFixed(3) + ' 还差 ' + ((p / b.lo250 - 1) * 100).toFixed(2) + '%', 'dn');
        }
        if (p <= b.dn20 && p > b.lo250){
          evPosAdd(posSnap, 'posdn', 'dlo', x, '创 20 日新低 ' + p.toFixed(3),
            '前 20 日最低 ' + b.dn20.toFixed(3), 'dn');
        }
      }
      if (b.ma20 > 0){
        var dev = (p / b.ma20 - 1) * 100;
        if (dev >= 3){
          evPosAdd(posSnap, 'posup', 'ma20', x, 'MA20 上方 ' + dev.toFixed(1) + '%',
            'MA20 ' + b.ma20.toFixed(3) + ' · 现价 ' + p.toFixed(3), 'up');
        } else if (dev <= -3){
          evPosAdd(posSnap, 'posdn', 'ma20', x, 'MA20 下方 ' + Math.abs(dev).toFixed(1) + '%',
            'MA20 ' + b.ma20.toFixed(3) + ' · 现价 ' + p.toFixed(3), 'dn');
        }
      }
      if (b.bup > 0 && p > b.bup){
        evPosAdd(posSnap, 'posup', 'boll', x, '布林上轨上方 ' + p.toFixed(3),
          '上轨 ' + b.bup.toFixed(3) + ' · MA20 ' + b.ma20.toFixed(3), 'up');
      } else if (b.blo > 0 && p < b.blo){
        evPosAdd(posSnap, 'posdn', 'boll', x, '布林下轨下方 ' + p.toFixed(3),
          '下轨 ' + b.blo.toFixed(3) + ' · MA20 ' + b.ma20.toFixed(3), 'dn');
      }
      /* 连阳连阴：b.streak 是截至昨日（锚点退一根）的连阳根数，加上今天
         就是当前根数。状态口径下只要 ≥3 就一直列，根数逐日累加——「第 5 根
         连阳」和「刚连上第 3 根」不是一回事，持续本身是信息。 */
      var prev = b.prev, st = b.streak || 0;
      if (prev > 0){
        var cur = st > 0 ? (p > prev ? st + 1 : (p < prev ? -1 : 0))
                : st < 0 ? (p < prev ? st - 1 : (p > prev ? 1 : 0))
                : (p > prev ? 1 : (p < prev ? -1 : 0));
        if (cur >= 3){
          evPosAdd(posSnap, 'posup', 'up3', x, '连阳 ' + cur + ' 根',
            '今日 ' + fpc(x.chg) + ' · 现价 ' + p.toFixed(3), 'up');
        } else if (cur <= -3){
          evPosAdd(posSnap, 'posdn', 'dn3', x, '连阴 ' + Math.abs(cur) + ' 根',
            '今日 ' + fpc(x.chg) + ' · 现价 ' + p.toFixed(3), 'dn');
        }
      }
    }
  }

  // 收尾：位置类整批替换（存量），再统一刷一次 DOM
  evPosSync(posSnap);
  evPaint();
  evSave();
}

/* 线性插值分位。chgs 已升序。 */
function quantile(arr, q){
  if (!arr.length) return 0;
  if (arr.length === 1) return arr[0];
  var pos = (arr.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  if (lo === hi) return arr[lo];
  return arr[lo] + (arr[hi] - arr[lo]) * (pos - lo);
}

/* ---------- 抽屉渲染 ---------- */
function evCatCount(cat){
  var d = EVD_STORE[EV_VIEW] || [], n = 0;
  for (var i = 0; i < d.length; i++) if (cat === 'all' || d[i].cat === cat) n++;
  return n;
}

function evPaint(){
  var f = document.getElementById('evFloat');
  if (!f) return;
  /* 浮标上的数字跟「抽屉正在看的那一天」一致，而不是硬绑今天：
     周末/节假日没有今天这一桶，硬绑上去就是个 0，用户以为记录丢了。 */
  var cur = EVD_STORE[EV_VIEW] || [];
  var nEl = document.getElementById('evN');
  nEl.textContent = cur.length;
  nEl.className = cur.length > 0 ? 'hit' : '';
  var dot = document.getElementById('evDot');
  dot.className = ALERT.on ? 'live' : '';
  var sub = document.getElementById('evSub');
  sub.textContent = ALERT.on ? '盯盘中'
    : (EV_VIEW !== tradeDay() ? fmtDay(EV_VIEW) : (isOpen() ? '' : '收盘'));
  if (!EVD_STORE[EV_VIEW]) EVD = []; else EVD = EVD_STORE[EV_VIEW];
  if (document.getElementById('evPanel').className.indexOf('show') >= 0) evRenderPanel();
}

function evRenderPanel(){
  var d = EVD_STORE[EV_VIEW] || [];
  var td = tradeDay();
  var head = document.getElementById('evHead');
  if (head){
    // 分子是「这轮有行情的」，分母是池子的定义。两个数不等是正常的：
    // 停牌、当日无成交、以及快照只抓到一部分，都会让分子小一截。
    var pn = POOL.length || (ETFB ? ETFB.n : 0);
    head.textContent = (ETFB ? '池 ' + pn + '/' + ETFB.n : (BASE_BAD ? '基线缺' : '池 —'))
      + ' · ' + (EV_VIEW === td ? (isOpen() ? '今天' : '收盘') : fmtDay(EV_VIEW) + ' 收盘')
      + ' ' + d.length + ' 条';
  }

  /* 降级横幅。基线缺的时候量能、走强、走弱三类一条都不会有，清单里只剩横截面
     那十来条——不说明的话，看起来就是「盘后没什么好看的」，而实际是「没算」。 */
  var wn = document.getElementById('evWarn');
  if (wn){
    if (BASE_BAD){
      wn.className = 'ew on';
      wn.innerHTML = '基线没取到，量能与走强/走弱暂不判，只剩横截面 · '
        + (BASE_TRY >= 3 ? '自动重试已用完' : '正在重试…')
        + ' <u id="evRetry">立即重试</u>';
      var rt = document.getElementById('evRetry');
      if (rt) rt.onclick = function(e){ e.stopPropagation(); BASE_TRY = 0; loadBase(function(ok){ evPaint(); if (ok) scanAll(); }); };
    } else {
      wn.className = 'ew';
      wn.innerHTML = '';
    }
  }

  // 日期切换：只有存了不止一天才显示——只有今天一天的时候，
  // 一个孤零零的「今天 53」占掉一整行，什么也没换来。
  var dd = document.getElementById('evDays');
  var days = Object.keys(EVD_STORE).sort().reverse();
  if (days.length <= 1){
    dd.innerHTML = '';
  } else {
    var dh = '';
    for (var i = 0; i < days.length; i++){
      var k = days[i], cnt = (EVD_STORE[k] || []).length;
      dh += '<a data-d="' + k + '" class="' + (k === EV_VIEW ? 'on' : '') + '">'
        + (k === td ? '今日' : fmtDay(k)) + ' ' + cnt + '</a>';
    }
    dd.innerHTML = dh;
  }

  // 分类筛选：带上条数，一眼能看出今天哪一类最吵
  var ch = '';
  for (i = 0; i < EV_CATS.length; i++){
    var c = EV_CATS[i];
    /* 横截面两条边各取前 N 名，但都要求 |涨跌| ≥1%：涨的只有两三天，跌的一百多天，
       所以「涨 2 跌 5」是市场结构，不是漏算。这句话得挂在标签上，否则每次看到
       不对称都要怀疑一遍。 */
    var ttl = c.k === 'rank'
      ? '池内涨跌各取前 ' + Math.round(ALERT.rank) + ' 名，且当日涨跌幅 ≥'
        + EV_LOW_CHG + '%；两边独立取，涨的少就只列少的那几只'
      : '';
    ch += '<a data-c="' + c.k + '" class="' + (c.k === EV_CAT ? 'on' : '') + '"'
      + (ttl ? ' title="' + esc(ttl) + '"' : '') + '>'
      + c.n + '<i>' + evCatCount(c.k) + '</i></a>';
  }
  document.getElementById('evCats').innerHTML = ch;

  /* 列表分两种读法：
     事件类（量能 / 溢价 / 横截面）按时间倒序，最新的在最上面；
     位置类是「此刻的状态」，按形态分组（一年新高 → 20 日新高 → …），
     组内按首次进入时间正序——持续最久的排在最前，因为它最可能是「一直在强」，
     而不是刚被一笔单子打上去的。 */
  var body = document.getElementById('evBody');
  var h = '';
  if (EV_CAT === 'all'){
    var evs = [];
    for (i = d.length - 1; i >= 0; i--){
      if (d[i].cat !== 'posup' && d[i].cat !== 'posdn') evs.push(d[i]);
    }
    var pos = [];
    for (i = 0; i < d.length; i++){
      if (d[i].cat === 'posup' || d[i].cat === 'posdn') pos.push(d[i]);
    }
    h += evRowsHtml(evs);
    if (pos.length) h += '<div class="eg">当前状态<i>' + pos.length + '</i></div>' + posGroupsHtml(pos);
  } else if (EV_CAT === 'posup' || EV_CAT === 'posdn'){
    var one = [];
    for (i = 0; i < d.length; i++) if (d[i].cat === EV_CAT) one.push(d[i]);
    h = one.length ? posGroupsHtml(one) : '';
  } else {
    var evs2 = [];
    for (i = d.length - 1; i >= 0; i--) if (d[i].cat === EV_CAT) evs2.push(d[i]);
    h = evRowsHtml(evs2);
  }
  body.innerHTML = h || ('<div class="empty">'
    + (d.length ? '这一类今天还没有条目' : '这个交易日没有异动<br>'
      + (BASE_BAD ? '基线没取到，量能与位置两类暂时不判' : '池子平静，或者还没到开盘时间'))
    + '</div>');
}

/* 位置类的形态顺序与中文名。顺序即优先级：越罕见的越靠前，
   用户从上往下看，第一眼看到的就是最值得看的那几条。 */
var EV_GRP_OPEN = {};      // 展开过的分组，key = cat|tag。内存即可，刷新收起来
/* 每组默认铺几条。稀有形态（新高新低、连阳连阴）铺满前 12 条就够；
   MA20 和布林轨在普跌日能占掉整个池子（实测 108 只 / 79 只），它们的
   价值在「有多少只」，不在「是哪 79 只」——默认只留计数，点开才铺。 */
var EV_POS_LIMIT = { ma20: 0, boll: 5 };
var EV_POS_LIMIT_DEF = 12;
var POS_ORDER = {
  posup: [['yhi','一年新高'], ['yhi9','逼近一年新高'], ['dhi','20 日新高'],
          ['boll','布林上轨'], ['up3','连阳'], ['ma20','MA20 上方']],
  posdn: [['ylo','一年新低'], ['ylo9','逼近一年新低'], ['dlo','20 日新低'],
          ['boll','布林下轨'], ['dn3','连阴'], ['ma20','MA20 下方']],
};

function evRowsHtml(rows){
  var h = '', i, r, t, hm, view = EV_VIEW;
  for (i = 0; i < rows.length; i++){
    r = rows[i];
    t = new Date(r.t);
    /* 收盘后补判出来的条目（比如周六才打开页面，用周五的全天成交额判出的放量），
       时间戳是「打开页面的那一刻」，写 22:15 会被误读成夜里发生的异动。
       时间戳不落在这一天里的，统一写「收盘」——它们说的都是收盘那个状态。 */
    hm = dayKey(t) !== view ? '收盘'
      : (t.getHours() < 10 ? '0' : '') + t.getHours() + ':'
        + (t.getMinutes() < 10 ? '0' : '') + t.getMinutes();
    h += '<div class="ei ' + r.cls + '" data-c="' + esc(r.c) + '" title="'
      + esc(r.sub) + '（点开看 K 线）">'
      + '<em>' + hm + '</em>'
      + '<u>' + (EV_CATN[r.cat] || r.cat) + '</u>'
      + '<s><b>' + esc(r.n) + '</b>' + esc(r.txt)
      + '<small>' + esc(r.c) + '</small></s></div>';
  }
  return h;
}

/* em 位显示「首次进入的时间」。跨天存活的条目（昨天就在新高、今天还在）
   时间戳是昨天的，直接渲染会显示成昨天下午 15:00 这种看不懂的东西，
   所以不是今天就统一写「持续」。 */
function posGroupsHtml(rows){
  var by = {}, h = '', i, j, r, cat, grp, today = EV_VIEW;

  /* 每组默认只铺 12 条。普跌日「布林下轨下方」能有 79 只，全铺出来
     抽屉第一屏就是 79 行同一件事。折叠不是砍数据——组头的数字是真实的
     全量，点一下就展开，想看全随时能看。 */
  function emit(list, label, key){
    list.sort(function(a, b2){ return a.t - b2.t; });
    var all = list.length;
    var cap = EV_POS_LIMIT.hasOwnProperty(list[0].tag) ? EV_POS_LIMIT[list[0].tag] : EV_POS_LIMIT_DEF;
    var lim = EV_GRP_OPEN[key] ? all : Math.min(all, cap);
    var out = '<div class="eg">' + label + '<i>' + all + '</i></div>';
    for (var q = 0; q < lim; q++){
      var it = list[q], t = new Date(it.t);
      var hm = dayKey(t) === today
        ? (t.getHours() < 10 ? '0' : '') + t.getHours() + ':'
          + (t.getMinutes() < 10 ? '0' : '') + t.getMinutes()
        : '持续';
      out += '<div class="ei ' + it.cls + '" data-c="' + esc(it.c) + '" title="'
        + esc(it.sub) + '（点开看 K 线）">'
        + '<em>' + hm + '</em>'
        + '<s><b>' + esc(it.n) + '</b>' + esc(it.txt)
        + '<small>' + esc(it.c) + '</small></s></div>';
    }
    if (all > lim){
      out += '<div class="eg more" data-g="' + key + '">'
        + (lim ? '展开其余 ' + (all - lim) + ' 条' : '展开 ' + all + ' 只')
        + '</div>';
    }
    return out;
  }

  for (i = 0; i < rows.length; i++){
    r = rows[i];
    cat = r.cat;
    if (!by[cat]) by[cat] = {};
    if (!by[cat][r.tag]) by[cat][r.tag] = [];
    by[cat][r.tag].push(r);
  }
  for (cat in by){
    var seen = {};
    var order = POS_ORDER[cat] || [];
    for (j = 0; j < order.length; j++){
      seen[order[j][0]] = 1;
      grp = by[cat][order[j][0]];
      if (grp && grp.length) h += emit(grp, order[j][1], cat + '|' + order[j][0]);
    }
    // 兜底：基线升版后可能出现 order 里没登记的新形态，别让它整组消失
    for (var k in by[cat]){
      if (seen[k]) continue;
      h += emit(by[cat][k], k, cat + '|' + k);
    }
  }
  return h;
}

function fmtDay(k){
  return k.length === 8 ? (k.slice(4, 6) + '-' + k.slice(6, 8)) : k;
}

function evOpen(){
  var p = document.getElementById('evPanel');
  if (!p) return;
  if (!EVD_STORE[EV_VIEW]) EV_VIEW = tradeDay();
  p.className = 'show';
  evRenderPanel();
  var bx = document.getElementById('alertBox');
  if (bx) bx.innerHTML = '';
}
function evClose(){
  var p = document.getElementById('evPanel');
  if (p) p.className = '';
}
function histOpen(){
  var m = document.getElementById('histMask');
  return !!(m && m.className.indexOf('on') >= 0);
}

/* ---------- 绑定 ---------- */
(function(){
  var btn = document.getElementById('btnAlert');
  var set = document.getElementById('alertSet');
  if (!btn) return;
  var paint = function(){
    btn.className = 'abtn' + (ALERT.on ? ' on' : '');
    btn.innerHTML = ALERT.on ? '<i></i>提醒 开' : '提醒 关';
    set.className = 'aset' + (ALERT.on ? ' show' : '');
    evPaint();
  };
  paint();

  btn.onclick = function(){
    ALERT.on = !ALERT.on;
    ALERT_MUTE = {}; ALERT_HIT = {};
    paint();
    if (ALERT.on){
      var n = alertPool().length;
      alertPop('盯盘提醒已开启',
        '扫 ' + n + ' 只（全市场同指数去重）· 量能 ≥' + ALERT.evr + '× 且涨跌 ≥'
          + ALERT.chg + '% · 折溢价按类别 8%/1.8%/1.2% · 横截面前 1%'
          + (BASE_BAD ? ' · 基线没取到，量能与位置不判' : ''),
        '', 'on');
      scanAll();
    }
    if (ALERT.on && window.Notification && Notification.permission === 'default'){
      try { Notification.requestPermission(); } catch(e){}
    }
  };

  // 池子标签：点一下说清池子是怎么来的，不然「212」这个数字没有任何解释力
  var pt = document.getElementById('poolTag');
  if (pt) pt.onclick = function(){
    var pool = alertPool();
    var msg = ETFB
      ? '池 ' + ETFB.n + ' 只：全市场同指数去重（一个指数一票，取 20 日均额最大的）'
        + ' → 剔债券货币 → 20 日均额 ≥5000 万。基线截止 ' + fmtDay(ETFB.d)
        + '，本轮匹配到 ' + pool.length + ' 只'
      : '基线 etf_base.json 还没取到（' + (BASE_BAD ? '请求失败' : '加载中') + '），'
        + '暂用当日成交额去重，量能与位置两类不判';
    toast(msg);
  };

  var bind = function(id, key, fx){
    var el = document.getElementById(id);
    if (!el) return;
    el.onchange = function(){
      var v = parseFloat(this.value);
      if (!isFinite(v) || v <= 0){ this.value = fx(ALERT[key]); return; }
      ALERT[key] = v; alertSave();
      ALERT_HIT = {}; ALERT_MUTE = {};
      scanAll();
    };
  };
  bind('aEvr', 'evr', function(v){ return v.toFixed(1); });
  bind('aChg', 'chg', function(v){ return v.toFixed(1); });
  bind('aRank', 'rank', function(v){ return String(Math.round(v)); });

  var pb = document.getElementById('btnPerm');
  if (pb) pb.onclick = function(){
    if (!window.Notification){ toast('这台设备的浏览器不支持桌面通知'); return; }
    Notification.requestPermission().then(function(r){
      toast(r === 'granted' ? '已允许桌面通知' : '通知被拒绝，只能看页面浮层');
    });
  };

  // 浮标 / 抽屉。浮标这里必须 stopPropagation：document 上挂着「点空白关抽屉」，
  // 不拦的话点击会先开、再被同一个 click 冒泡上去关掉，抽屉等于打不开。
  var fl = document.getElementById('evFloat');
  if (fl) fl.onclick = function(e){ e.stopPropagation(); evOpen(); };
  var cl = document.getElementById('evClose');
  if (cl) cl.onclick = function(e){ e.stopPropagation(); evClose(); };
  var pc = document.getElementById('evPanel');
  if (pc) pc.onclick = function(e){ e.stopPropagation(); };
  document.addEventListener('click', function(){
    // K 线是从抽屉里点开的，别顺手把抽屉关掉：关掉 K 线还要接着看下一只
    if (histOpen()) return;
    evClose();
  });
  document.addEventListener('keydown', function(e){
    if (e.key === 'Escape' && !histOpen()) evClose();
  });

  document.getElementById('evDays').onclick = function(e){
    var a = e.target.closest ? e.target.closest('a') : null;
    if (!a) return;
    e.stopPropagation();
    EV_PICK = a.getAttribute('data-d');
    EV_VIEW = EV_PICK;
    evRenderPanel();
  };
  document.getElementById('evCats').onclick = function(e){
    var a = e.target.closest ? e.target.closest('a') : null;
    if (!a) return;
    e.stopPropagation();
    EV_CAT = a.getAttribute('data-c');
    evRenderPanel();
  };
  document.getElementById('evBody').onclick = function(e){
    var more = e.target.closest ? e.target.closest('.more') : null;
    if (more){
      e.stopPropagation();
      EV_GRP_OPEN[more.getAttribute('data-g')] = 1;
      evRenderPanel();
      return;
    }
    /* 点条目开 K 线/分时/成分，跟表格里点一行是同一个面板。
       抽屉本身不关——一只一只顺着看是常态，关掉再开等于每看一只点两次。 */
    var row = e.target.closest ? e.target.closest('.ei[data-c]') : null;
    if (!row) return;
    e.stopPropagation();
    var c = row.getAttribute('data-c');
    var it = findItem(c);
    openHist(c, (it && it.n) || c, true);
  };

  // 藏页时补写一次。手机上切走标签页之后进程随时可能被回收，
  // 光靠定时器不够——那 700ms 的窗口里用户切走，这一轮就丢了。
  document.addEventListener('visibilitychange', function(){ if (document.hidden) evFlush(); });
  window.addEventListener('beforeunload', evFlush);

  evLoad();
  evPaint();
  /* 基线回来后无条件补扫一轮。原来这里写的是 if (ALERT.on) scanAll()——
     可是位置类是「状态」，跟提醒开关没关系：提醒关着、基线又比首轮扫描晚到，
     这一整块就一直空着，等到下一个 60 秒快照才补上，用户看到的就是「只剩十条」。 */
  loadBase(function(ok){ evPaint(); if (ok) scanAll(); });
})();

document.addEventListener('visibilitychange', function(){
  if (!document.hidden) document.title = 'ETF 全市场盯盘';
});

// 四象限说明浮窗：点 ? 打开，点别处关掉。
// 按钮自己的 onclick 里 stopPropagation 了，所以这里冒泡上来的一定是「点了空白」。
document.addEventListener('click', function(){
  var o = document.querySelector('.scq.open');
  if (o) o.classList.remove('open');
});

/* ================= 散点的点击：每一天都能翻出来看 =================
   灰点不是装饰，250 个点各是一个交易日。原来只有「今天」那一个点有数字，
   想找「上一次宽度这么低是什么时候、那天钱在哪」只能干瞪眼。

   命中判定不用 250 个事件节点：把点击坐标按 data-g 反算回 viewBox，
   在点阵里取最近的一个，屏幕上 16px 内才算点到——避免远处误点跳出一个日子。 */
function scqGeo(svg){
  var g = (svg.getAttribute('data-g') || '').split(',');
  var vb = svg.viewBox && svg.viewBox.baseVal;
  var r = svg.getBoundingClientRect();
  if (g.length < 6 || !vb || !r.width) return null;
  return { x0: +g[0], x1: +g[1], y0: +g[2], y1: +g[3], ylo: +g[4], yhi: +g[5],
           vb: vb, r: r, kx: vb.width / r.width };
}
function scqXY(G, c, b){
  return [G.x0 + Math.max(0, Math.min(100, b)) / 100 * (G.x1 - G.x0),
          G.y1 - (c - G.ylo) / (G.yhi - G.ylo) * (G.y1 - G.y0)];
}
function scqHit(svg, cx, cy){
  var P = SCQ_PTS, G = scqGeo(svg);
  if (!P || !G) return -1;
  var mx = (cx - G.r.left) * G.kx;
  var my = (cy - G.r.top) * (G.vb.height / G.r.height);
  /* 今天那个大圆点优先判。它半径 9（光晕）、是图上唯一的视觉焦点，
     点它就是要看今天；不先判会被旁边一两个历史点抢走——历史点离得更近，
     但它们只是背景点云里的一个，用户根本瞄不到那么准。 */
  var tp = scqXY(G, P.CONC, P.BRD);
  var tx0 = tp[0] - mx, ty0 = tp[1] - my;
  if (Math.sqrt(tx0 * tx0 + ty0 * ty0) <= 11) return P.C.length;
  var best = -1, bd = 1e9, i, x, y, p, dx, dy, d2;
  for (i = 0; i < P.C.length; i++){
    p = scqXY(G, P.C[i], P.B[i]); x = p[0]; y = p[1];
    dx = x - mx; dy = y - my; d2 = dx * dx + dy * dy;
    if (d2 < bd){ bd = d2; best = i; }
  }
  return Math.sqrt(bd) <= 16 * G.kx ? best : -1;
}
function scqRing(svg, sel){
  var g = svg.querySelector('.scqs');
  if (!g) return;
  while (g.firstChild) g.removeChild(g.firstChild);
  var P = SCQ_PTS, G = scqGeo(svg);
  if (!P || !G || sel < 0) return;
  // 盘中「今天」那个点不在历史序列里，用哨兵 P.C.length 表示，坐标取实时的
  var p = sel === P.C.length ? scqXY(G, P.CONC, P.BRD) : scqXY(G, P.C[sel], P.B[sel]);
  var NS = 'http://www.w3.org/2000/svg';
  // 白圈描边 + 外圈灰：点云密的时候单环会跟邻居粘成一片
  [[10, 'none', '#fff', 3.2], [10, 'none', '#6b7280', 1.3]].forEach(function (a) {
    var c = svg.ownerDocument.createElementNS(NS, 'circle');
    c.setAttribute('cx', p[0].toFixed(1)); c.setAttribute('cy', p[1].toFixed(1));
    c.setAttribute('r', a[0]); c.setAttribute('fill', a[1]);
    c.setAttribute('stroke', a[2]); c.setAttribute('stroke-width', a[3]);
    g.appendChild(c);
  });
}
/* TOP3 是「成交额最大的三个三级行业」，不是「涨幅最大的三个」。
   普跌的日子里照样是这三个（钱没地方去，还是它们成交量最大），
   所以名字后面必须跟当天涨幅——只写名字会被读成「这三个在涨」，
   早先那版甚至写成了「领涨」，全 A 只有 14% 的票在涨的时候格外刺眼。
   涨幅按成交额加权（IND 口径，见 aggLive），历史点读日档里的 t3p/t3a。 */
function scqT3(names, pcts, amts, oneLine){
  if (!names || !names.length) return '';
  var i, p, a;
  if (oneLine){
    // 历史点用的是同一行紧凑写法：浮窗里已经有一行「较今天 −4.2pt」，
    // 再拆三行会把浮窗顶到图外面去。
    var parts = [];
    for (i = 0; i < names.length; i++){
      p = pcts ? pcts[i] : null;
      parts.push('<b>' + esc(names[i]) + '</b>'
        + (p != null ? '<i class="' + (p > 0 ? 'up' : p < 0 ? 'down' : 'flat') + '"> '
          + fpc(p) + '</i>' : ''));
    }
    return '<br><em class="t3h">额前三</em> ' + parts.join('、');
  }
  var out = '<br><em class="t3h">额前三</em>';
  for (i = 0; i < names.length; i++){
    p = pcts ? pcts[i] : null;
    a = amts ? amts[i] : null;
    out += (i ? '<br>' : ' ')
      + '<b>' + esc(names[i]) + '</b>'
      + (p != null ? '<i class="' + (p > 0 ? 'up' : p < 0 ? 'down' : 'flat') + '"> '
        + fpc(p) + '</i>' : '')
      + (a ? '<em> ' + a + ' 亿</em>' : '');
  }
  return out;
}
function scqShow(svg, sel){
  var P = SCQ_PTS;
  var card = svg.closest ? svg.closest('.scq') : null;
  if (!P || !card) return;
  var list = card.querySelectorAll('.scqplot svg'), i;
  for (i = 0; i < list.length; i++) scqRing(list[i], sel);
  var bar = card.querySelector('.scqtip');
  if (!bar) return;
  if (sel < 0){
    bar.className = 'scqtip'; bar.innerHTML = ''; card.removeAttribute('data-sel'); return;
  }
  // 哨兵：今天那个点。它不在历史序列里，所有字段直接从实时值取
  if (sel === P.C.length){
    var nw = MKT_NOW || {};
    var cq0 = mktPct(P.RC, P.CONC), bq0 = mktPct(P.RB, P.BRD);
    /* 这个点的头衔要跟着数据走。收盘后（close）它代表的是**最后一个交易日**，
       不是「今天」——周六打开页面还写「今天」，等于说周末在交易。 */
    var bjNow0 = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    var ttl0 = nw.mode === 'live' ? '今天 盘中 ' + (nw.snapAt || '')
      : nw.mode === 'snap' ? '快照 ' + (nw.snapAt || '')
        : nw.mode === 'close'
          ? (nw.d === bjNow0 ? '今天收盘' : (nw.d || '').slice(5) + ' 收盘')
          : '今天';
    bar.innerHTML = '<b>' + ttl0 + '</b>'
      + ' · 集中 <i>' + P.CONC.toFixed(1) + '%</i>'
      + (cq0 != null ? '<em>（' + cq0.toFixed(0) + ' 分位）</em>' : '')
      + ' · 宽度 <i>' + P.BRD.toFixed(0) + '%</i>'
      + (bq0 != null ? '<em>（' + bq0.toFixed(0) + ' 分位）</em>' : '')
      + scqT3(nw.top3, nw.t3p, nw.t3a)
      + ' <em class="esc">再点一次取消</em>';
    var G0 = scqGeo(svg);
    if (G0){
      var p0 = scqXY(G0, P.CONC, P.BRD);
      var px0 = p0[0] / G0.vb.width * 100, py0 = p0[1] / G0.vb.height * 100;
      bar.style.left = px0.toFixed(1) + '%';
      bar.style.top = py0.toFixed(1) + '%';
      bar.className = 'scqtip on' + (px0 > 60 ? ' rx' : '') + (py0 > 52 ? ' ry' : '');
    } else bar.className = 'scqtip on';
    card.setAttribute('data-sel', sel);
    return;
  }
  var hi = P.I[sel], d = P.D[hi];
  var c = P.C[sel], b = P.B[sel], u = P.U[hi] || 0, w = P.W[hi] || 0;
  // 行业名按原始下标取（U/W 也是 hi）。之前这里用 sel：点云跳过了 c=0 的天时
  // sel 与 hi 会错开，名字和涨跌家数会指向不同的日子。
  var nm = (P.T[hi] || []).map(function (k) { return P.IND[k] || ''; })
    .filter(function (x) { return !!x; });
  // 那三个行业当天的涨幅（老日档没有这个数组，取了是空）
  var pv3 = (P.T3P && P.T3P[hi]) || [];
  var cq = mktPct(P.RC, c), bq = mktPct(P.RB, b);
  var wd = '日一二三四五六'.charAt(new Date(d + 'T00:00:00+08:00').getUTCDay());
  // 跟今天比：单看「那天 15.5%」没有参照，加减量才读得出这次是不是更极端
  // 跟今天比用带符号的差值，不用「更集中／更分散」——两个词要配对读，
  // 而「集中度 +5.5pt」一眼就知道方向。
  var dc = P.CONC - c, db = P.BRD - b, dcs = [];
  if (Math.abs(dc) >= 0.5) dcs.push('集中度 ' + (dc > 0 ? '+' : '−') + Math.abs(dc).toFixed(1) + 'pt');
  if (Math.abs(db) >= 0.5) dcs.push('宽度 ' + (db > 0 ? '+' : '−') + Math.abs(db).toFixed(1) + 'pt');

  bar.innerHTML = '<b>' + d.slice(5) + '</b> 周' + wd
    + ' · 集中 <i>' + c.toFixed(1) + '%</i><em>（' + (cq != null ? cq.toFixed(0) + ' 分位' : '—') + '）</em>'
    + ' · 宽度 <i>' + b.toFixed(0) + '%</i><em>（' + u + ' 涨 ' + w + ' 跌'
    + (bq != null ? '，' + bq.toFixed(0) + ' 分位' : '') + '）</em>'
    + (nm.length ? scqT3(nm, pv3.length ? pv3.map(function (v) { return v / 100; }) : null, null, true) : '')
    + (dcs.length ? ' <em>较今天 ' + dcs.join('、') + '</em>' : '')
    + ' <em class="esc">再点一次取消</em>';

  // 浮窗锚在被点的点上：坐标用 viewBox 百分比（两套画布同一容器，百分比通用），
  // 靠右翻到左边、靠下翻到上面，否则 390px 屏上会裁出去。
  var G = scqGeo(svg);
  if (G){
    var p = scqXY(G, c, b);
    var px = p[0] / G.vb.width * 100, py = p[1] / G.vb.height * 100;
    bar.style.left = px.toFixed(1) + '%';
    bar.style.top = py.toFixed(1) + '%';
    bar.className = 'scqtip on' + (px > 60 ? ' rx' : '') + (py > 52 ? ' ry' : '');
  } else bar.className = 'scqtip on';
  card.setAttribute('data-sel', sel);
}
document.addEventListener('click', function (e) {
  var t = e.target;
  if (!t || !t.closest) return;
  var svg = t.closest('.scqplot svg');
  if (svg){
    var hit = scqHit(svg, e.clientX, e.clientY);
    var card = svg.closest('.scq');
    var cur = card.getAttribute('data-sel');
    scqShow(svg, (hit >= 0 && String(hit) === cur) ? -1 : hit);
    return;
  }
  if (!t.closest('.scq')){
    var o = document.querySelector('.scq[data-sel]');
    if (o){ var s0 = o.querySelector('.scqplot svg'); if (s0) scqShow(s0, -1); }
  }
});
document.addEventListener('mousemove', function (e) {
  var t = e.target;
  if (!t || !t.closest) return;
  var svg = t.closest('.scqplot svg');
  if (svg) svg.style.cursor = scqHit(svg, e.clientX, e.clientY) >= 0 ? 'pointer' : 'crosshair';
});

function loadTXQuotes(){
  if (!watch.length) return;
  var tx = [];
  for (var w=0; w<watch.length; w++) tx.push(toTX(watch[w]));
  var s = document.createElement('script');
  s.src = 'https://qt.gtimg.cn/q=' + tx.join(',') + '&_=' + Date.now();
  var done = false;
  var finish = function(){ if (!done){ done = true; try { s.remove(); } catch(e){} } };

  s.onload = function(){
    if (done) return;
    var out = {};
    for (var i=0;i<tx.length;i++){
      var tc = tx[i];
      var v = window['v_' + tc];
      if (!v) continue;
      var a = v.split('~');
      if (a.length < 40) continue;
      var p = +a[3];
      if (!p) continue;
      var code = tc.replace(/^(sh|sz)/, '');
      var hi = +a[33], lo = +a[34], pc = +a[4], chg = +a[32];
      /* 自洽守门。腾讯这批是 <script> 一次性注入的，任何一只的字段错位都会
         直接画进表格，而且错得很隐蔽：现价看着像个数，只是比当日最高还高。
         2026-11-24 用户截图里 510300 现价显示 4.649、同日最高 4.084；513120
         显示成 513050 的 0.852。两条都是「现价跑到 [最低,最高] 外面」。
         真实价格不可能在当日区间之外，所以先用区间挡一道，再用 p/pc 反算
         涨跌% 跟报文里的对一遍——对不上就说明这两个字段不是同一时点的。 */
      if (hi > 0 && lo > 0 && (p > hi + 1e-9 || p < lo - 1e-9)){
        console.warn('[quote] ' + code + ' 现价 ' + p + ' 不在当日 ' + lo + '~' + hi
          + ' 区间内，丢弃这条，回落到全市场快照');
        continue;
      }
      if (pc > 0){
        var calc = (p - pc) / pc * 100;
        if (Math.abs(calc - chg) > 0.5){
          console.warn('[quote] ' + code + ' 涨跌% ' + chg + ' 与现价反算的 '
            + calc.toFixed(2) + ' 不符，按现价重算');
          chg = calc;
        }
      }
      out[code] = { c:code, n:a[1], p:p, pc:pc, chg:chg,
        amt:(+a[37])*1e4, tr:+a[38], hi:hi, lo:lo, op:+a[5],
        iopv:null, pm:null, mc:0, g:group(a[1]), ix: IX_OF[code] || null };
    }
    if (Object.keys(out).length){
      LIVE = out;
      LIVE_TS = Date.now();
      renderWatch();
      trigScan(out);
      hRefresh();                    // 自选 5 秒一刷，弹窗里那只也一起动
      var tip = document.getElementById('quoteTip');
      if (tip) tip.textContent = '自选经浏览器直连腾讯 · ' + (isOpen()?'5 秒':'30 秒') + '刷新';
    }
    finish();
  };
  s.onerror = function(){
    if (done) return;
    var tip = document.getElementById('quoteTip');
    if (tip) tip.textContent = '腾讯直连失败，自选跟随全市场数据 · '
        + new Date().toLocaleTimeString('zh-CN');
    finish();
  };
  document.head.appendChild(s);
  setTimeout(finish, 6000);
}

function schedule(){
  clearInterval(timerSlow); clearInterval(timerFast); clearInterval(timerSpd);
  clearInterval(timerT3);
  clearInterval(timerMkt);
  var open = isOpen();
  // 全市场：交易时段 60 秒，非交易 300 秒（保护新浪上游，避免被风控）
  timerSlow = setInterval(loadFull, open ? 60000 : 300000);
  /* A 股成交额：盘中 30 秒一轮（/api/mkt 盘中也是 30 秒桶）。
     与 60 秒的 loadFull 撞上时由 loadMktSnap 里的 15 秒防抖挡掉；后台标签页不刷。 */
  timerMkt = setInterval(function(){
    if (!isOpen() || document.visibilityState === 'hidden') return;
    loadMktSnap();
  }, 30000);
  // 自选高频：浏览器直连腾讯，不经过 Worker，5 秒一次也不消耗任何配额
  timerFast = setInterval(loadTXQuotes, open ? 5000 : 30000);
  /* 涨速榜 30 秒一轮，和 /api/min 的 30 秒分桶对齐——再密也只是反复命中
     同一个缓存桶。服务端已经对同一批代码做 30 秒缓存，这里多刷一次不会
     多打一次上游；真正省的是「切到后台标签页时停掉」。 */
  timerSpd = setInterval(function(){
    if (isOpen() && !spdClosed() && document.visibilityState !== 'hidden') spdFetch();
  }, 30000);
  /* 「主要贡献」60 秒一轮，和 /api/top3 的 60 秒分桶对齐。带 force 走一遍：
     指纹没变时 ensureTop3 会直接返回，这里要的是「同一份自选重算一次」。
     切到后台标签页时跳过——它比行情重得多（每轮要拉上千只成分的行情）。 */
  clearInterval(timerT3);
  timerT3 = setInterval(function(){
    if (!watch.length || document.visibilityState === 'hidden') return;
    if (TOP3_BUSY) return;
    runTop3(watch.slice(0, 30));
  }, 60000);

  /* 衍生品：盘中 60 秒，盘后 5 分钟。收盘后 16:00~17:00 这段单独加一把劲——
     中金所的会员持仓和结算价要等它发出来，而这时段的页面如果一直显示昨天的
     多空表，比不显示更容易误导。查到当天那份出现就自然停止（pos.d === td）。 */
  clearInterval(timerFut);
  timerFut = setInterval(function(){
    if (document.visibilityState === 'hidden') return;
    loadFut();
    loadFutOpt('main');
    if (!isOpen()){
      var bj = new Date(Date.now() + 8 * 3600e3);
      var hh = bj.getUTCHours();
      var td = bj.toISOString().slice(0, 10);
      if (hh >= 16 && hh < 17 && FUT && FUT.pos && FUT.pos.d !== td){
        FUTHIST = null;           // 强制重读，Actions 可能刚把新的 fut_daily.json 推上去
        loadFutHist();
      }
    }
  }, isOpen() ? 60000 : 300000);
}

/* ---------- 事件 ---------- */
document.getElementById('btnAdd').onclick = function(){
  var v = document.getElementById('addIn').value.trim();
  if (!v) return;
  var codes = v.split(/[\\s,，]+/).map(function(s){ return s.trim().replace(/^(sh|sz|hk)/i,''); }).filter(Boolean);
  var n = 0;
  codes.forEach(function(c){
    if (!/^\\d{5,6}$/.test(c)){ toast('代码格式不对: '+c); return; }
    if (watch.indexOf(c) >= 0){ toast(c+' 已在自选'); return; }
    watch.push(c); n++;
  });
  if (n){ saveWatch(); document.getElementById('addIn').value=''; toast('已添加 '+n+' 只');
    renderWatch(); loadTXQuotes(); }
};
document.getElementById('addIn').addEventListener('keydown', function(e){
  if (e.key === 'Enter') document.getElementById('btnAdd').click();
});
document.getElementById('btnClear').onclick = function(){
  watch = []; LIVE = {}; saveWatch(); renderWatch(); toast('已清空自选');
};

/* ---------- 自选导入 / 导出 ----------
   上一版这里是「同步」：复制一条 /?u=编号 的链接，换台设备打开就变成这份自选。
   问题在于那条链接本身就是写权限——本来发给自己的链接，顺手转给别人、贴到群里，
   对方加一只删一只都会写进你的桶。为了搬一次家留一个永久后门，不划算。
   换成纯文本：谁拿到这串代码都只能自己粘，改不动你的。 */
/* ================= 隔夜映射卡 =================
   盘前 8:30 打开页面，第一个问题是「隔夜发生了什么」。这条链路把美股收盘和
   外盘期货按「赛道」折算到 A 股 ETF：

   - 美股/期货行情来自 /api/overnight（Worker 代理，边缘缓存 10 分钟）；
   - 赛道 → ETF 的映射用的是 IDX_GROUPS（跟踪指数名 → 全部跟踪该指数的 ETF），
     和「同指数去重」同一份数据。每个赛道列几个候选指数，从每个指数里挑出
     展示标的：自选优先 → 代表标的 → 成交额最大。映射写死具体代码会漂
     （ETF 会换名、发新的），写指数名永远是有效引用。
   - A 股 ETF 的当日涨跌直接取 DATA：开盘前显示的是昨收涨跌（页面会标
     「非交易时段」），盘中就是实时值。它回答「映射的这只现在什么价」，
     不回答「开盘会怎么开」——后者没有人知道。

   颜色统一用 A 股习惯：涨红跌绿，美股数据进来也一样，页面迁就读者的眼睛。 */
var ON = null;               // /api/overnight 的响应 {us, fut, ts}
var ON_SEL = null;           // 展开详情的赛道 key
var ON_FOLD = false;
try { ON_FOLD = localStorage.getItem('etf_onfold') === '1'; } catch(e){}

/* 赛道成分股 → 东财 secid。quote 用腾讯（卡片上的价、涨跌幅来自那边），
   点开看分时/日线是东财，两边代码体系不同：东财美股要带市场号，105=NASDAQ、
   106=NYSE，而且**不能靠规则猜**——同一批 45 只里 25 只挂在 105、20 只在 106，
   猜错了接口返回空壳（HTTP 200 空体），弹窗只会显示「读取失败」。
   这张表是逐只用 push2delay 的 ulist 打靶打出来的，45 只全命中，名字也对得上
   （英伟达/台积电/阿斯麦…）。新加标的必须同样探一遍再写进来。 */
var ON_USID = {
  NVDA:'105.NVDA', AMD:'105.AMD', AVGO:'105.AVGO', TSM:'106.TSM', MRVL:'105.MRVL',
  AMAT:'105.AMAT', LRCX:'105.LRCX', KLAC:'105.KLAC', ASML:'105.ASML',
  ANET:'106.ANET', COHR:'106.COHR', CIEN:'106.CIEN', LITE:'105.LITE', FN:'106.FN',
  MSFT:'105.MSFT', GOOG:'105.GOOG', AMZN:'105.AMZN', META:'105.META',
  ORCL:'106.ORCL', SNOW:'106.SNOW', ADBE:'105.ADBE', CRM:'106.CRM', NOW:'106.NOW',
  PLTR:'105.PLTR', APP:'105.APP',
  VST:'106.VST', CEG:'105.CEG', TLN:'105.TLN', NRG:'106.NRG', GEV:'106.GEV',
  AAPL:'105.AAPL', DELL:'106.DELL', SMCI:'105.SMCI', TSLA:'105.TSLA', UBER:'106.UBER',
  BABA:'106.BABA', JD:'105.JD', PDD:'105.PDD', BIDU:'105.BIDU', NTES:'105.NTES',
  LLY:'106.LLY', MRK:'106.MRK', AZN:'106.AZN', NVO:'106.NVO', PFE:'106.PFE',
  CRWD:'105.CRWD', PANW:'105.PANW', FTNT:'105.FTNT', OKTA:'105.OKTA',
  GEN:'105.GEN', AKAM:'105.AKAM'
};
/* 横轴是不是北京时间。A 股、港股本来就是；美股与日韩、外盘期货这几类在源端
   有的是美东钟点（腾讯美股、CNBC）、有的是本地钟点，取数时统一换成了北京，
   副标题要标出来——不标的话，纳指那条 22:30 起的线会被读成「早上开盘」，
   形状全对、时间全错。日经/韩国本地 09:00 对应北京 08:00，同样需要这一句。
   这里用字符串切分而不是正则：本文件整段是一层模板字面量，正则里的反斜杠
   要先写两个才会剩一个，只写一个会被当成无效转义吃掉，正则退化成「任意字符」，
   于是 /^[01]./ 连 100.NDX100 也命中，标签永远不出现。 */
function needsBjTag(sid){
  var s = String(sid || '');
  var dot = s.indexOf('.');
  if (dot < 1) return false;
  var pre = s.slice(0, dot);
  if (pre === '0' || pre === '1' || pre === '124') return false;   // 深市、沪市、港股
  /* 251 是费城半导体那一档（东财的纳斯达克国际指数号段），分时同样打北京时间
     标签，漏了它副标题就不标「分时（北京时间）」，22:30 会被读成早盘。 */
  return pre === '100' || pre === '101' || pre === '102' || pre === '103'
    || pre === '104' || pre === '105' || pre === '106' || pre === '107'
    || pre === '251';
}

var ON_TRACKS = [
  { k:'chip',  n:'算力芯片',    us:['NVDA','AMD','AVGO','TSM','MRVL'],
    ix:['中证全指半导体产品与设备','国证半导体芯片','中证芯片产业','中华交易服务半导体芯片行业'] },
  { k:'equip', n:'芯片设备',    us:['AMAT','LRCX','KLAC','ASML'],
    ix:['中证半导体材料设备主题','上证科创板半导体材料设备主题','中证半导体产业'] },
  { k:'opt',   n:'光通信',      us:['ANET','COHR','CIEN','LITE','FN'],
    ix:['中证全指通信设备','中证5G通信主题','国证通信','中证通信设备主题'] },
  { k:'cloud', n:'云平台',      us:['MSFT','GOOG','AMZN','META','ORCL','SNOW'],
    ix:['中证计算机主题','中证云计算与大数据主题','中证全指软件','中证大数据产业'] },
  { k:'app',   n:'AI 应用',     us:['ADBE','CRM','NOW','PLTR','APP'],
    ix:['中证人工智能主题','中证人工智能产业','创业板人工智能','上证科创板人工智能'] },
  { k:'pow',   n:'电力能源',    us:['VST','CEG','TLN','NRG','GEV'],
    ix:['中证全指电力公用事业','国证绿色电力','中证绿色电力'] },
  { k:'hw',    n:'消费电子',    us:['AAPL','DELL','SMCI'],
    ix:['国证消费电子主题','中证消费电子主题','中证电子','中证电子50'] },
  { k:'bot',   n:'机器人/智驾', us:['TSLA','UBER'],
    ix:['中证机器人','国证机器人产业','中证智能汽车主题','中证智能电动汽车'] },
  { k:'hk',    n:'中概/港股科技', us:['BABA','JD','PDD','BIDU','NTES'],
    ix:['恒生科技','中证海外中国互联网50','中证海外中国互联网30','恒生互联网科技业'] },
  { k:'ph',    n:'全球创新药',  us:['LLY','MRK','AZN','NVO','PFE'],
    ix:['中证香港创新药','国证港股通创新药','中证港股通创新药','中证创新药产业','恒生创新药'] },
  /* 网络安全只用 stk 历史池里已有的 6 只（CRWD/PANW/FTNT/OKTA/GEN/AKAM）：
     ZS、NET、CHKP 这些更「纯」的安全股不在 790 只美股池里，点开没有日 K，
     放进赛道等于给一个点进去报错的入口。等它们进池再换。A 股映射用
     「中证信息安全主题」——IDX_GROUPS 里唯一直接对应网络安全的跟踪指数
     （159613、562920 两只 ETF）。 */
  { k:'sec',   n:'网络安全',    us:['CRWD','PANW','FTNT','OKTA','GEN','AKAM'],
    ix:['中证信息安全主题'] }
];
var ON_HEAD = ['NDX', 'INX', 'DJI', 'SOX'];   // 美股三大指数 + 费半，摆在前排不当赛道
var ON_FUT_ORDER = ['hf_NQ', 'hf_CHA50CFD', 'hf_GC', 'hf_CL'];
/* 点条目看分时：东财 trends2 的 secid。美股三大指数在腾讯叫 usNDX/usINX/usDJI，
   到东财那边是另一套代码：标普 100.SPX、道指 100.DJIA（报价与腾讯逐个对得上），
   但纳指要的是 100.NDX100——100.NDX 是「纳斯达克综合」（24579），不是
   纳斯达克100（26990），两者差 10%，点「纳斯达克100」弹出综合指的走势，
   图上的涨跌幅也就跟着对不上卡片。 */
var ON_SECID = { NDX:'100.NDX100', INX:'100.SPX', DJI:'100.DJIA', SOX:'251.SOX',
  'hf_NQ':'103.NQ00Y', 'hf_CHA50CFD':'104.CN00Y', 'hf_GC':'101.GC00Y', 'hf_CL':'102.CL00Y' };

/* 十年美债收益率：隔夜那一行的最后一条。单独一个 300 秒缓存的接口，不并进
   /api/overnight——那个接口 55 秒刷一次、整卡一起闪，而收益率一天动不了几个 bp，
   为它多拉一次美股/期货的批量没有意义。取不到就整条不显示，不留占位空框。 */
var BOND = null, BOND_TRIED = 0;
function bondChip(){
  if (!BOND || !(BOND.p > 0)) return '';
  var bp = BOND.bp || 0;
  var cls = bp > 0.05 ? 'up' : (bp < -0.05 ? 'down' : '');
  return '<span class="ovbond" title="美国 10 年期国债收益率 · 变动单位 bp（1bp = 0.01 个百分点）'
    + (BOND.t ? ' · ' + esc(String(BOND.t).slice(0, 16).replace('T', ' ')) : '') + '">'
    + '美债10年 <b>' + BOND.p.toFixed(3) + '%</b>'
    + '<i class="' + cls + '">' + (bp > 0 ? '+' : '') + bp.toFixed(1) + 'bp</i></span>';
}
function bondLoad(){
  if (BOND_TRIED && Date.now() - BOND_TRIED < 180000) return;   // 失败别每轮都打
  BOND_TRIED = Date.now();
  fetch('/api/bond').then(function(r){ return r.json(); }).then(function(j){
    if (!j || !j.ok) return;
    BOND = j;
    var el = document.getElementById('onBond');
    if (el) el.innerHTML = bondChip();
  }).catch(function(){});
}

function onCls(v){ return v > 0.05 ? 'up' : (v < -0.05 ? 'down' : ''); }
function onTxt(v){ return (v > 0 ? '+' : '') + v.toFixed(2) + '%'; }

/** 可点进个股视图的条目：名字 + 涨跌 + data-stk（sym）。
 *  old=true 表示这一只是上一轮抓到的值（服务端只在这一只的源断掉时才这么标），
 *  压淡 + 单独说明，别让它跟旁边几条实时值长得一样。
 *  映射不出 sym 的（新加的标的还没登记 secid）退化成纯文本，不挡住别的内容。 */
function ovChip(n, chg, sid, old){
  var sym = sidToSym(sid);
  if (!sym){
    /* 自建微盘 400 没有分时/日线可点，hover 给一句口径说明；底色仍按涨跌着色 */
    var tip0 = sid === 'wp400' ? ' title="自建：全 A 最小 400 只等权，盘中由全 A 快照实时合成"' : '';
    var cl0 = onCls(chg);
    return '<span' + (cl0 ? ' class="' + cl0 + '"' : '') + tip0 + '>'
      + esc(n) + ' <b class="' + cl0 + '">' + onTxt(chg) + '</b></span>';
  }
  var tip = (old ? '这一只是上次抓到的值，当前未刷新 · ' : '') + '点看分时 / 日 K';
  var dir = onCls(chg);
  /* 用 data-sym 而不是 data-stk：情绪/行业表格的行也在用 data-stk 存 6 位代码，
     两者混用的话一次点行会同时命中两条委托（一条拼 sym、一条直取 code）。 */
  return '<span class="ovclk' + (old ? ' old' : '') + (dir ? ' ' + dir : '') + '" data-sym="' + sym
    + '" data-symn="' + esc(n) + '" title="' + tip + '">'
    + esc(n) + ' <b class="' + onCls(chg) + '">' + onTxt(chg) + '</b></span>';
}

/* 分时弹窗：东财 trends2 最近一个完整时段。美股/期货拿到的是昨晚那场，
   亚太是今天。图上有两套纵轴：左边涨跌幅（0 轴＝昨收，虚线），右边价格。
   只标价格的话，「涨了 2.1%」在图上占多少、是急拉还是缓抬，全得自己心算。 */
/* 弹窗状态：看的是谁、哪一档。切 tab 不重新 open，只换数据源，
   这样标题和滚动位置都稳。 */
var IND = null;          // 当前打开的那个行业（服务端原样返回）
var SENTI_LIST = null, SENTI_OPEN = null;
var SENTI_TITLE = { zt: '今日涨停', zb: '今日炸板', dt: '今日跌停' };

function indOpen(name){
  var m = document.getElementById('indMask');
  if (!m) return;
  IND = null;
  document.getElementById('indTitle').textContent = name;
  document.getElementById('indSub').textContent = '读取中…';
  document.getElementById('indBody').innerHTML = '<div class="iotip">读取中…</div>';
  m.classList.add('on');
  fetch('/api/ind?n=' + encodeURIComponent(name))
    .then(function(r){ return r.json(); })
    .then(function(j){
      if (!j || !j.ok) throw new Error((j && j.error) || '读取失败');
      IND = j;
      indRender();
    })
    .catch(function(e){
      document.getElementById('indSub').textContent = '';
      document.getElementById('indBody').innerHTML =
        '<div class="iotip">' + esc(String(e.message || e)) + '</div>';
    });
}

function indClose(){
  var m = document.getElementById('indMask');
  if (m) m.classList.remove('on');
  IND = null;
  SENTI_OPEN = null;
  SENTI_LIST = null;
}

function indRender(){
  if (!IND) return;
  var j = IND, tot = j.amt > 0 ? j.amt : 1;
  document.getElementById('indTitle').textContent = j.ind;
  document.getElementById('indSub').textContent = j.n + ' 只 · ' + j.day;
  var h = '<div class="indhd">'
    + '<span>行业成交 <b>' + j.amt.toFixed(0) + ' 亿</b></span>'
    + '<span>加权 <b class="' + cc(j.pct) + '">' + fpc(j.pct) + '</b></span>'
    + '<span><b class="up">' + j.up + '</b> 涨 <b class="down">' + j.dn + '</b> 跌</span>'
    + (j.halt ? '<span>' + j.halt + ' 只停牌/无成交</span>' : '')
    + '</div><div class="indwrap"><table class="indtb"><thead><tr>'
    + '<th>简称</th><th>涨跌幅</th><th>成交额（亿）</th><th>占行业</th>'
    + '</tr></thead><tbody>';
  for (var i = 0; i < j.mem.length; i++){
    var x = j.mem[i];
    var sh = x.a > 0 ? x.a / tot * 100 : 0;
    h += '<tr data-stk="' + x.c + '">'
      + '<td class="nm">' + esc(x.n || x.c) + '<span class="cd">' + x.c + '</span></td>'
      + '<td class="' + (x.p == null ? '' : cc(x.p)) + '">'
      + (x.p == null ? '—' : fpc(x.p)) + '</td>'
      + '<td>' + (x.a > 0 ? x.a.toFixed(2) : '—') + '</td>'
      + '<td>' + (sh > 0
        ? '<span class="indbar"><i style="width:' + Math.max(2, Math.min(100, sh)).toFixed(0)
          + '%"></i></span><b class="pv">' + sh.toFixed(1) + '%</b>'
        : '—') + '</td>'
      + '</tr>';
  }
  h += '</tbody></table></div>'
    + '<p class="indnote">按成交额降序。行业归属取 EM2016 三级（东财 F10，每周刷新），'
    + '当周新上市的几只不在名单里；北交所不在本表口径内。点任意一行看这只票的分时。</p>';
  var body = document.getElementById('indBody');
  body.innerHTML = h;
  body.scrollTop = 0;
}

function codeSym(code){
  if (/^(4|8|920)/.test(code)) return 'bj' + code;
  return (/^(6|9)/.test(code) ? 'sh' : 'sz') + code;
}

function isEtfCode(code){ return /^(5|1[56])\d{4}$/.test(code); }

function stkOpen(code){
  if (!IND) return;
  var x = null;
  for (var i = 0; i < IND.mem.length; i++) if (IND.mem[i].c === code){ x = IND.mem[i]; break; }
  if (!x) return;
  /* 点一行就直接进图，和 ETF 成分是同一个视图。原来中间还有一张卡片
     （现价/成交/占行业 + 小分时），点了才给「日 K」按钮——同一件事两次点击，
     而且那张图的画法和个股视图不一样。占行业这种信息列表里本来就有。 */
  if (isEtfCode(code)){ openHist(code, x.n); return; }
  StkView.open({
    sym: codeSym(code), code: code, name: x.n,
    px: x.px, chg: x.p, from: 'ind',
  });
}

function sntCn(x){
  var a = (x && x.cn) || [];
  if (!a.length) return '—';
  var h = '';
  for (var i = 0; i < a.length; i++) h += '<span class="tg">' + esc(a[i]) + '</span>';
  return h;
}

function sentiOpen(kind){
  var m = document.getElementById('indMask');
  if (!m) return;
  IND = null;                       // 情绪名单进来时先把行业丢掉，否则委托会走错分支
  SENTI_OPEN = kind;
  SENTI_LIST = null;
  document.getElementById('indTitle').textContent = SENTI_TITLE[kind] || '名单';
  document.getElementById('indSub').textContent = '读取中…';
  document.getElementById('indBody').innerHTML = '<div class="iotip">读取中…</div>';
  m.classList.add('on');
  fetch('/api/senti?list=' + encodeURIComponent(kind), { cache: 'no-store' })
    .then(function(r){ return r.json(); })
    .then(function(j){
      if (!j || !j.ok) throw new Error((j && j.error) || '读取失败');
      SENTI_LIST = (j.list && j.list.items) || [];
      sentiRender();
    })
    .catch(function(e){
      document.getElementById('indSub').textContent = '';
      document.getElementById('indBody').innerHTML =
        '<div class="iotip">' + esc(String(e.message || e)) + '</div>';
    });
}

function sentiRender(){
  var kind = SENTI_OPEN;
  if (!kind) return;
  var arr = SENTI_LIST || [];
  var S = SENTI || {};
  document.getElementById('indTitle').textContent = SENTI_TITLE[kind] || '名单';
  document.getElementById('indSub').textContent = arr.length + ' 只 · ' + (S.d || '');
  var h, i, x;
  if (kind === 'dt'){
    h = '<div class="indwrap"><table class="indtb"><thead><tr>'
      + '<th>简称</th><th>涨跌幅</th><th class="amt">成交额（亿）</th><th>行业</th><th>板块</th></tr></thead><tbody>';
    for (i = 0; i < arr.length; i++){
      x = arr[i];
      h += '<tr data-stk="' + x.c + '"><td class="nm">' + esc(x.n || x.c)
        + '<span class="cd">' + x.c + '</span>'
        + '</td>'
        + '<td class="' + cc(x.p) + '">' + fpc(x.p) + '</td>'
        + '<td class="amt">' + (x.a > 0 ? (x.a / 1e8).toFixed(2) : '—') + '</td>'
        + '<td class="hy">' + (x.hy ? esc(x.hy) : '—') + '</td>'
        + '<td class="cn">' + sntCn(x) + '</td></tr>';
    }
  } else {
    h = '<div class="indwrap"><table class="indtb"><thead><tr>'
      + '<th>简称</th><th>涨跌幅</th><th>连板</th><th class="seal">封单（亿）</th><th class="amt">成交额（亿）</th><th>行业</th><th>板块</th>'
      + '</tr></thead><tbody>';
    for (i = 0; i < arr.length; i++){
      x = arr[i];
      h += '<tr data-stk="' + x.c + '"><td class="nm">' + esc(x.n || x.c)
        + '<span class="cd">' + x.c + '</span>'
        + '</td>'
        + '<td class="' + cc(x.p) + '">' + fpc(x.p) + '</td>'
        + '<td>' + (x.lb ? x.lb + ' 板' : '—') + '</td>'
        + '<td class="seal">' + (x.seal > 0 ? (x.seal / 1e8).toFixed(2) : '—') + '</td>'
        + '<td class="amt">' + (x.a > 0 ? (x.a / 1e8).toFixed(2) : '—') + '</td>'
        + '<td class="hy">' + (x.hy ? esc(x.hy) : '—') + '</td>'
        + '<td class="cn">' + sntCn(x) + '</td></tr>';
    }
  }
  h += '</tbody></table></div>';
  var body = document.getElementById('indBody');
  body.innerHTML = h;
  body.scrollTop = 0;
}

function sentiStkOpen(code){
  var arr = SENTI_LIST || [], x = null;
  for (var i = 0; i < arr.length; i++) if (arr[i].c === code){ x = arr[i]; break; }
  if (!x) return;
  if (isEtfCode(code)){ openHist(code, x.n); return; }
  StkView.open({
    sym: codeSym(code), code: code, name: x.n,
    px: x.px, chg: x.p, from: 'ind',
  });
}

(function(){
  var m = document.getElementById('indMask');
  var c = document.getElementById('indClose');
  if (c) c.onclick = indClose;
  if (m) m.onclick = function(e){ if (e.target === m) indClose(); };
  var b = document.getElementById('indBody');
  if (b) b.addEventListener('click', function(e){
    if (!e.target || !e.target.closest) return;
    var tr = e.target.closest('tr[data-stk]');
    if (!tr) return;
    /* 必须截住冒泡：页面里另有一层委托按 [data-c] 找元素并打开「历史详情」
       弹层，不拦的话点一行会同时弹出两层——底下那层还会盖住背景板，
       看着像页面自己发疯了。 */
    e.stopPropagation();
    var code = tr.getAttribute('data-stk');
    // 同一个 #indBody 里装着三种名单，按当前打开的那份分派
    if (IND) stkOpen(code); else if (SENTI_OPEN) sentiStkOpen(code);
  });
  /* 卡片每次重绘都会换一批 .indlk 节点，绑定要放在 document 上。
     绑在卡片上就得每次渲染后重绑，忘了就变成「点了没反应」。 */
  /* 情绪卡上的两个入口：状态灯（展开判定依据）与三份名单。
     按钮是每次重绘都换的新节点，所以同样绑在 document 上。 */
  document.addEventListener('click', function(e){
    if (!e.target || !e.target.closest) return;
    var t = e.target.closest('[data-snt]');
    if (!t) return;
    e.preventDefault();
    e.stopPropagation();
    var k = t.getAttribute('data-snt');
    if (k === 'why'){
      var box = t.closest('.snt');
      if (box) box.classList.toggle('open');
      return;
    }
    sentiOpen(k);
  });
  document.addEventListener('click', function(e){
    if (!e.target || !e.target.closest) return;
    var t = e.target.closest('.indlk');
    if (!t) return;
    e.preventDefault();
    e.stopPropagation();
    indOpen(t.getAttribute('data-n'));
  });
})();

function loadOvernight(){
  fetch('/api/overnight').then(function(r){ return r.json(); }).then(function(j){
    if (!j.ok) throw new Error(j.error || '无数据');
    ON = j;
    renderOvernight();
  }).catch(function(){ /* 隔夜卡拿不到就保持隐藏，不占位 */ });
}

/** 从一个跟踪指数里挑展示标的：自选优先，其次代表标的，最后成交额最大 */
function onPickIx(ixName){
  var codes = (typeof IDX_GROUPS !== 'undefined' && IDX_GROUPS[ixName]) || [];
  var best = null;
  for (var i=0;i<codes.length;i++){
    var it = findItem(codes[i]);
    if (!it || !isFinite(it.chg) || !(it.amt > 0)) continue;
    if (it.g === 'bond' || it.g === 'money') continue;
    var mine = watch.indexOf(codes[i]) >= 0;
    if (!best) best = { it:it, mine:mine, r:mine ? 3 : (isRep(it) ? 2 : 1) };
    else {
      var r = mine ? 3 : (isRep(it) ? 2 : 1);
      if (r > best.r || (r === best.r && it.amt > best.it.amt)) best = { it:it, mine:mine, r:r };
    }
  }
  return best;
}

/** 赛道 → 展示 ETF（跨指数去重，最多 3 只） */
function onEtfs(trk){
  var out = [], seen = {};
  for (var i=0;i<trk.ix.length && out.length<3;i++){
    var p = onPickIx(trk.ix[i]);
    if (p && !seen[p.it.c]){ seen[p.it.c] = 1; out.push({ c:p.it.c, n:p.it.n, chg:p.it.chg, mine:p.mine }); }
  }
  return out;
}

function onChgOf(trk){
  if (!ON || !ON.us) return null;
  var s = 0, n = 0;
  for (var i=0;i<trk.us.length;i++){
    var q = ON.us['us' + trk.us[i].toLowerCase()];
    if (q && isFinite(q.chg)){ s += q.chg; n++; }
  }
  return n ? s / n : null;
}

function renderOvernight(){
  var el = document.getElementById('onCard');
  if (!el) return;
  if (!ON || !ON.us){ el.style.display = 'none'; return; }

  // 美东日期取任意一条美股记录的（同一次响应里它们一致）
  var d = '';
  for (var k in ON.us){ d = (ON.us[k].d || '').slice(5, 10); break; }
  /* 「美东 11-21 收盘」是数据时刻，交给状态槽；「点赛道看映射」是操作提示，
     留在标题旁。两件事原来挤在一句话里，槽建起来之后必须拆开。 */
  var h = '<div class="onhd"><b>隔夜</b>'
    + '<span class="n" id="onN">点赛道看映射</span>'
    + '<span class="ofold" id="onFold">' + (ON_FOLD ? '展开' : '收起') + '</span></div>';

  var fut = '', i, q;
  for (i=0;i<ON_HEAD.length;i++){
    q = ON.us['us' + ON_HEAD[i].toLowerCase()];
    if (q) fut += ovChip(q.n, q.chg, ON_SECID[ON_HEAD[i]]);
  }
  if (ON.fut){
    for (i=0;i<ON_FUT_ORDER.length;i++){
      q = ON.fut[ON_FUT_ORDER[i]];
      if (q) fut += ovChip(q.n, q.chg, ON_SECID[ON_FUT_ORDER[i]]);
    }
  }
  h += '<div class="onfut">' + fut + '<span id="onBond">' + bondChip() + '</span></div>';
  if (!BOND) bondLoad();

  if (!ON_FOLD){
    h += '<div class="ontrks">';
    for (i=0;i<ON_TRACKS.length;i++){
      var t = ON_TRACKS[i], v = onChgOf(t);
      if (v == null) continue;
      h += '<span class="ontrk' + (ON_SEL === t.k ? ' sel' : '') + '" data-onk="' + t.k
        + '" title="' + esc(t.us.join(' · ')) + '（隔夜均涨跌）"><b>' + esc(t.n) + '</b>'
        + '<i class="' + onCls(v) + '">' + onTxt(v) + '</i></span>';
    }
    h += '</div>';
    var det = '';
    for (i=0;i<ON_TRACKS.length;i++){
      if (ON_SEL !== ON_TRACKS[i].k) continue;
      var t2 = ON_TRACKS[i];
      det += '<div class="ondet"><div class="ot">隔夜成分</div><div class="ous">';
      for (var j=0;j<t2.us.length;j++){
        var qq = ON.us['us' + t2.us[j].toLowerCase()];
        if (!qq) continue;
        /* 成分股也能点开：卡片上只有一个均涨跌（赛道内 5 只美股的平均），
           看不出是哪只拖的。点开看它自己的分时/日线，比看平均值有用。
           没有 secid 的（新加的标的还没探过）降级成纯文本，不挡住别的内容。 */
        var usid = ON_USID[t2.us[j]];
        det += usid
          ? ovChip(qq.n, qq.chg, usid)
          : '<span>' + esc(qq.n) + ' <b class="' + onCls(qq.chg) + '">' + onTxt(qq.chg) + '</b></span>';
      }
      det += '</div><div class="ot">映射到 A 股（自选优先' + (isOpen() ? '' : ' · 非交易时段显示昨收') + '）</div><div class="oetfs">';
      var ets = onEtfs(t2);
      if (!ets.length) det += '<span class="n" style="color:var(--txt3)">行情还没就绪，稍后自动补上</span>';
      for (j=0;j<ets.length;j++){
        var e2 = ets[j];
        /* 和成分股一样点开看 K 线：映射的 ETF 走 ETF 详情抽屉（openHist），
           不是 StkView——那一路接的是个股/指数接口，6 位 ETF 代码喂进去查不到。 */
        det += '<span class="ovclk' + (e2.mine ? ' mine' : '') + '" data-etf="' + esc(e2.c)
          + '" data-etfn="' + esc(e2.n) + '" title="' + (e2.mine ? '在你的自选里 · ' : '')
          + '点看 K 线 / 成分">' + esc(e2.n) + ' ' + e2.c
          + ' <b class="' + onCls(e2.chg) + '">' + onTxt(e2.chg) + '</b></span>';
      }
      det += '</div></div>';
    }
    h += det;
  }
  el.innerHTML = h;
  el.style.display = '';
  // 美股是最近一个完整交易日：时刻写「美东 11-21 收盘」，不写抓取时间。
  // ON.ts 是「今天上午几点抓的」，挂上去只会让人以为美股行情是今天 10:49 的。
  stampN('onN', d ? ('美东 ' + d + ' 收盘') : null, 'daily');

  // 亚太卡：独立一块，排在隔夜下面。今天已经在交易（或刚收盘）的市场，
  // 和隔夜（昨晚美股）正好互补；点条目看最近一个完整时段的分时。
  var ac = document.getElementById('asiaCard');
  if (!ac) return;
  if (ON.asia && ON.asia.length){
    var ap = '';
    for (i=0;i<ON.asia.length;i++){
      q = ON.asia[i];
      ap += ovChip(q.n, q.chg, q.sid, q.old);
    }
    // 服务端三档（主源/备源/KV 上次值）也可能全是旧的，那就如实标出来，
    // 别让「几分钟前抓的数」顶着「今日实时」的名头。状态词留在标题，时刻进槽。
    ac.innerHTML = '<div class="onhd"><b>亚太</b><span class="n" id="asN">'
      + (ON.asiaStale ? '未刷新 · ' : '') + '点看分时 / 日线</span></div>'
      + '<div class="onfut">' + ap + '</div>';
    ac.style.display = '';
    stampN('asN', ON.asiaTs || ON.ts || null, ON.asiaStale ? 'stale' : 'live');
  } else if (ac.querySelector && ac.querySelector('.onfut')){
    // 空数组＝这一轮抓取失败（主源整批断连，备源也没中）。已经有上一轮的值就留着，
    // 只把副标题改掉——把内容抹掉会让整块凭空消失，比给旧值更糟
    var asn = document.getElementById('asN');
    if (asn) asn.textContent = '未刷新 · 显示上次的值';
    var asb = ac.querySelector('.stm');
    if (asb){ asb.setAttribute('data-k', 'stale'); asb.className = 'stm stale'; }
  } else {
    ac.style.display = 'none';
  }
}

document.addEventListener('click', function(e){
  /* 赛道映射的 ETF：点开 ETF 详情抽屉（K 线/成分），和列表里点某只 ETF 一致。
     必须排在 data-sym 之前单独走 openHist——ETF 是 6 位代码，没有 ovChip 那种
     secid→sym 的映射。 */
  var etfItem = e.target && e.target.closest ? e.target.closest('[data-etf]') : null;
  if (etfItem){
    var ec = etfItem.getAttribute('data-etf');
    openHist(ec, etfItem.getAttribute('data-etfn') || ec);
    return;
  }
  var ov = e.target && e.target.closest ? e.target.closest('[data-sym]') : null;
  if (ov){
    /* 隔夜/亚太点进去和 ETF 成分点进去是同一个视图、同一套接口。
       这两个面板本身就在主页面上，不需要 overEv。 */
    var sy = ov.getAttribute('data-sym');
    StkView.open({
      sym: sy,
      name: ov.getAttribute('data-symn') || sy,
      from: 'ov',
    });
    return;
  }
  var trk = e.target && e.target.closest ? e.target.closest('.ontrk') : null;
  if (trk){
    var k = trk.getAttribute('data-onk');
    ON_SEL = (ON_SEL === k) ? null : k;
    renderOvernight();
    return;
  }
  if (e.target && e.target.id === 'onFold'){
    ON_FOLD = !ON_FOLD;
    try { localStorage.setItem('etf_onfold', ON_FOLD ? '1' : '0'); } catch(err){}
    renderOvernight();
  }
});

/* ================= 自定义组合触发器 =================
   固定阈值提醒回答「它动得够不够大」，触发器回答「我等的那个组合条件到了没」。
   条件之间是且的关系，全部满足才算命中；边沿触发——从「不满足」翻成「满足」
   那一刻响一次，持续满足不重复（否则距新高 <1% 这种条件会一直挂着一直响），
   加 30 分钟冷却兜底条件的抖动。规则存 localStorage：它和自选清单不同，
   是「本机盯盘习惯」，不值得进云端。

   数据面零新增：涨跌/溢价/成交额来自 5 秒一刷的实时快照，位置/量能/距高距低
   复用位置诊断的 DIAG（历史已在手上，重算是纯浮点运算）。带 ⏳ 的字段在
   DIAG 就绪前一律判 false，不猜。 */
var TRIG = [];
var TRIG_ST = {};            // '规则序号|code' -> 上次是否满足
try {
  var _tj = JSON.parse(localStorage.getItem('etf_trig') || '[]');
  if (Array.isArray(_tj)) TRIG = _tj;
} catch(e){}

var TRIG_FIELDS = {
  chg: { n:'当日涨跌幅', u:'%', g:1, hint:'当天涨跌 %，正=涨' },
  pm:  { n:'溢价率',     u:'%', g:1, hint:'现价对 IOPV 的溢价 %，跨境 ETF 出事故的都是这个字段' },
  amt: { n:'成交额',     u:'亿', g:1, hint:'当日成交额（亿元）' },
  evr: { n:'量能倍数',   u:'×', g:0, hint:'今日量 ÷ 前 20 日均量（按交易进度折算），2 = 放了一倍量' },
  pos: { n:'一年位置',   u:'分位', g:0, hint:'现价在近一年高低区间的百分位，0=一年新低 100=一年新高' },
  dhi: { n:'距一年新高', u:'%', g:0, hint:'现价距一年最高价的 %，永远 ≤0；≥-1 就是「贴新高 1% 以内」' },
  dlo: { n:'距一年新低', u:'%', g:0, hint:'现价距一年最低价的 %，永远 ≥0；≥10 就是「离开低点至少 10%」' },
  pe:  { n:'路径效率',   u:'',  g:0, hint:'20 日净涨幅 ÷ 20 日路径长度，-1~1；>0.6 是单边拉，<0.2 是震荡堆' },
  r20: { n:'20日涨幅',   u:'%', g:0, hint:'相对 20 个交易日前的累计涨跌 %' }
};
var TRIG_F_ORDER = ['chg','pm','amt','dhi','dlo','pos','evr','pe','r20'];

function trigSave(){
  try { localStorage.setItem('etf_trig', JSON.stringify(TRIG)); } catch(e){}
}
function trigCount(){ var n=0; for (var i=0;i<TRIG.length;i++) if (TRIG[i].on && TRIG[i].cs && TRIG[i].cs.length) n++; return n; }
function renderTrigCount(){
  var b = document.getElementById('btnTrig');
  if (b) b.textContent = '触发器 ' + trigCount();
}
function trigCondTxt(cd){
  var f = TRIG_FIELDS[cd[0]] || { n:'?', u:'' };
  return f.n + (cd[1] === '>=' ? ' ≥ ' : ' ≤ ') + cd[2] + f.u;
}

function trigScan(items){
  if (!ALERT.on || !TRIG.length || !isOpen()) return;
  for (var i=0;i<TRIG.length;i++){
    var r = TRIG[i];
    if (!r.on || !r.cs || !r.cs.length) continue;
    for (var c in items){
      var x = items[c];
      if (!x || !isFinite(x.chg)) continue;
      var d = DIAG[c], ok = true, parts = [];
      for (var j=0;j<r.cs.length;j++){
        var cd = r.cs[j], f = TRIG_FIELDS[cd[0]];
        if (!f){ ok = false; break; }
        var v = null;
        if (f.g === 1){
          if (cd[0] === 'chg') v = x.chg;
          else if (cd[0] === 'pm') v = x.pm;
          else if (cd[0] === 'amt') v = x.amt != null ? x.amt / 1e8 : null;
        } else if (d && d.ok){
          if (cd[0] === 'evr') v = d.evr;
          else if (cd[0] === 'pos') v = d.pos;
          else if (cd[0] === 'dhi') v = d.dHi != null ? d.dHi * 100 : null;
          else if (cd[0] === 'dlo') v = d.dLo != null ? d.dLo * 100 : null;
          else if (cd[0] === 'pe') v = d.pe;
          else if (cd[0] === 'r20') v = d.r20 != null ? d.r20 * 100 : null;
        }
        if (v == null || !isFinite(v)){ ok = false; break; }   // 数据没到位不猜
        if (cd[1] === '>=' ? !(v >= cd[2]) : !(v <= cd[2])){ ok = false; break; }
        parts.push(f.n + ' ' + (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2)) + f.u);
      }
      var key = i + '|' + c;
      if (!ok){ TRIG_ST[key] = 0; continue; }
      if (TRIG_ST[key]) continue;                 // 持续满足只算一次
      TRIG_ST[key] = 1;
      if (!alertCool('trig|' + key, 30)) continue;
      alertPush(x.n + ' 命中触发器', '条件全满足：' + parts.join(' · '), 'up', 'trig|' + key);
    }
  }
}

function trigRender(){
  var box = document.getElementById('trigList');
  if (!box) return;
  if (!TRIG.length){
    box.innerHTML = '<div class="iotip">还没有规则。点「+ 新建规则」拼一组条件，'
      + '比如：距一年新高 ≥ -1 且 量能倍数 ≥ 2 —— 一贴新高就放量，典型的高位换手信号。</div>';
    renderTrigCount();
    return;
  }
  var h = '';
  for (var i=0;i<TRIG.length;i++){
    var r = TRIG[i];
    h += '<div class="trigrule' + (r.on ? '' : ' off') + '" data-ti="' + i + '">'
      + '<div class="trow"><span class="tname">规则 ' + (i+1) + '</span>'
      + '<label style="font-size:11.5px;cursor:pointer"><input type="checkbox" data-ton="' + i + '"'
      + (r.on ? ' checked' : '') + '> 启用</label>'
      + '<span class="tdel" data-tdel="' + i + '" title="删除这条规则">删除</span></div>';
    if (!r.cs || !r.cs.length) r.cs = [];
    for (var j=0;j<r.cs.length;j++){
      h += '<div class="trow">'
        + (j ? '<span class="tand">且</span>' : '<span class="tand" style="visibility:hidden">且</span>')
        + '<select data-tf="' + i + ',' + j + '">';
      for (var q=0;q<TRIG_F_ORDER.length;q++){
        var fk = TRIG_F_ORDER[q], f = TRIG_FIELDS[fk];
        h += '<option value="' + fk + '"' + (r.cs[j][0] === fk ? ' selected' : '') + '>'
          + f.n + (f.g ? '' : ' ⏳') + '</option>';
      }
      h += '</select><select data-top="' + i + ',' + j + '">'
        + '<option value=">="' + (r.cs[j][1] === '>=' ? ' selected' : '') + '>≥</option>'
        + '<option value="<="' + (r.cs[j][1] === '<=' ? ' selected' : '') + '>≤</option>'
        + '</select><input type="text" data-tv="' + i + ',' + j + '" value="' + esc(String(r.cs[j][2])) + '">'
        + '<span class="tcdel" data-tcdel="' + i + ',' + j + '" title="删掉这个条件">×</span></div>';
    }
    h += '<div class="trow"><span class="tadd" data-tadd="' + i + '">+ 加条件</span></div>'
      + '<div class="trigcnt">' + (r.cs.length ? r.cs.map(trigCondTxt).join(' 且 ') : '（空规则，不会触发）')
      + '</div></div>';
  }
  box.innerHTML = h;
  renderTrigCount();
}

function trigOpen(){
  trigRender();
  document.getElementById('trigMsg').textContent = '';
  document.getElementById('trigMask').classList.add('on');
}
function trigClose(){ document.getElementById('trigMask').classList.remove('on'); }

document.getElementById('btnTrig').onclick = trigOpen;
document.getElementById('trigClose').onclick = trigClose;
document.getElementById('trigMask').onclick = function(e){ if (e.target === this) trigClose(); };
document.getElementById('trigAdd').onclick = function(){
  TRIG.push({ on:true, cs:[['chg','>=',2]] });
  trigSave(); trigRender();
  document.getElementById('trigMsg').textContent = '已新建，记得把条件改成你要的';
};
document.getElementById('trigList').addEventListener('click', function(e){
  var t = e.target;
  if (!t.getAttribute) return;
  var ti, cj;
  if (t.getAttribute('data-tadd') != null){
    ti = +t.getAttribute('data-tadd');
    TRIG[ti].cs.push(['chg','>=',2]); trigSave(); trigRender();
  } else if (t.getAttribute('data-tcdel') != null){
    cj = t.getAttribute('data-tcdel').split(',');
    TRIG[+cj[0]].cs.splice(+cj[1], 1); trigSave(); trigRender();
  } else if (t.getAttribute('data-tdel') != null){
    ti = +t.getAttribute('data-tdel');
    TRIG.splice(ti, 1); TRIG_ST = {}; trigSave(); trigRender();
  }
});
document.getElementById('trigList').addEventListener('change', function(e){
  var t = e.target, v;
  if (t.getAttribute('data-ton') != null){
    TRIG[+t.getAttribute('data-ton')].on = t.checked; trigSave(); trigRender();
  } else if (t.getAttribute('data-tf') != null){
    v = t.getAttribute('data-tf').split(',');
    TRIG[+v[0]].cs[+v[1]][0] = t.value; trigSave(); trigRender();
  } else if (t.getAttribute('data-top') != null){
    v = t.getAttribute('data-top').split(',');
    TRIG[+v[0]].cs[+v[1]][1] = t.value; trigSave(); trigRender();
  } else if (t.getAttribute('data-tv') != null){
    v = t.getAttribute('data-tv').split(',');
    var nv = parseFloat(t.value);
    if (!isFinite(nv)){ document.getElementById('trigMsg').textContent = '数值要写数字'; trigRender(); return; }
    TRIG[+v[0]].cs[+v[1]][2] = nv; trigSave(); trigRender();
  }
});

function ioOpen(){
  var t = document.getElementById('ioTxt');
  t.value = watch.join(',');
  document.getElementById('ioMsg').textContent = '当前 ' + watch.length + ' 只';
  document.getElementById('ioMask').classList.add('on');
  setTimeout(function(){ t.focus(); t.select(); }, 30);
}
function ioClose(){ document.getElementById('ioMask').classList.remove('on'); }

document.getElementById('btnIO').onclick = ioOpen;
document.getElementById('ioClose').onclick = ioClose;
document.getElementById('ioMask').onclick = function(e){ if (e.target === this) ioClose(); };

document.getElementById('ioCopy').onclick = function(){
  var t = document.getElementById('ioTxt'), txt = t.value.trim();
  var msg = document.getElementById('ioMsg');
  if (!txt){ msg.textContent = '清单是空的'; return; }
  function done(){ msg.textContent = '已复制 ' + watch.length + ' 只'; toast('清单已复制'); }
  if (navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(txt).then(done).catch(function(){
      t.select();
      try{ document.execCommand('copy'); done(); }
      catch(e){ msg.textContent = '复制失败，请手动选中'; }
    });
  } else {
    t.select();
    try{ document.execCommand('copy'); done(); }
    catch(e){ msg.textContent = '复制失败，请手动选中'; }
  }
};

document.getElementById('ioImport').onclick = function(){
  var raw = document.getElementById('ioTxt').value || '';
  var msg = document.getElementById('ioMsg');
  // 只认 5~6 位数字，逗号、空格、换行、代码前缀、名称里的其他字都当分隔符
  var codes = raw.match(/\\d{6}|\\d{5}/g) || [];
  var seen = {}, add = [], dup = 0, bad = [];
  for (var i=0;i<codes.length;i++){
    var c = codes[i];
    if (seen[c]) continue;
    seen[c] = 1;
    if (watch.indexOf(c) >= 0){ dup++; continue; }
    // DATA 还没到就别校验——否则整份清单会被判成「不在全市场」
    if (DATA.length && !findItem(c)){ bad.push(c); continue; }
    add.push(c);
  }
  if (!add.length){
    var why = [];
    if (dup) why.push(dup + ' 只已在自选');
    if (bad.length) why.push(bad.length + ' 只不在全市场');
    msg.textContent = why.length ? '没有可导入的：' + why.join('，') : '没识别到代码';
    return;
  }
  watch = watch.concat(add);
  saveWatch(); renderWatch(); loadTXQuotes();
  var out = '新增 ' + add.length + ' 只';
  if (dup) out += '，跳过重复 ' + dup;
  if (bad.length) out += '，未收录 ' + bad.length;
  msg.textContent = out;
  toast(out);
};

document.body.addEventListener('click', function(e){
  // 组头折叠：只切 class，不重绘——重绘会把滚动位置弹回去
  var fg = e.target.closest('[data-fold]');
  if (fg){
    var fcode = fg.getAttribute('data-fold');
    var st = secFoldState();
    st[fcode] = !st[fcode];
    saveSecFold();
    var grpEl = document.querySelector('.sgrp[data-g="' + fcode + '"]');
    if (grpEl) grpEl.className = 'sgrp' + (st[fcode] ? ' fold' : '');
    return;
  }
  var sc = e.target.closest('[data-sec]');
  if (sc){
    var sk = sc.getAttribute('data-sec');
    SEC_OPEN = (SEC_OPEN === sk) ? null : sk;
    renderSectors();
    return;
  }
  var sr = e.target.closest('.sdet .sr[data-code]');
  if (sr){
    var scd = sr.getAttribute('data-code');
    openHist(scd, (findItem(scd) || {}).n || scd);
    return;
  }
  var ix = e.target.closest('[data-ix]');
  if (ix){
    var v = ix.getAttribute('data-ix');
    IXF = (IXF === v) ? null : v;
    renderList();
    return;
  }
  // 国家队说明条里的「合计申赎」：打开全名单合计的份额弹窗（每日柱 + 累计）
  var sts = e.target.closest('[data-stsum]');
  if (sts){
    shOpen('ST:*', true, '国家队名单合计');
    return;
  }
  // 份额单元格：点数字看每日柱状图。必须排在 tr[data-c] 那条前面，
  // 否则会被「点整行看 K 线」吃掉（openHist 里没有份额这一档）
  var shc = e.target.closest('td[data-sh]');
  if (shc){
    var shKey = shc.getAttribute('data-sh');
    var shAgg = shc.getAttribute('data-agg') === '1';
    var shRow = shc.closest('tr[data-c]');
    var shNm = shAgg
      ? (shKey.indexOf('ST:') === 0 ? '国家队 · ' + shKey.slice(3) : shKey)
      : ((shRow && shRow.querySelector('td.nm .nmx'))
        ? shRow.querySelector('td.nm .nmx').textContent : shKey);
    shOpen(shKey, shAgg, shNm);
    return;
  }
  var a = e.target.closest('[data-add]');
  if (a){
    var c = a.getAttribute('data-add');
    if (watch.indexOf(c) >= 0){ toast(c+' 已在自选'); return; }
    watch.push(c); saveWatch(); renderWatch(); loadTXQuotes(); toast('已加入自选 '+c);
    return;
  }
  var d = e.target.closest('[data-del]');
  if (d){
    var c2 = d.getAttribute('data-del');
    watch = watch.filter(function(x){ return x !== c2; });
    delete LIVE[c2];
    saveWatch(); renderWatch(); toast('已移除 '+c2);
    return;
  }
  // 点行看历史 K 线。放在最后：上面的 ×N 标签和 +/- 按钮都自带 return
  var row = e.target.closest('tr[data-c]');
  if (row){
    var rc = row.getAttribute('data-c');
    var nmEl = row.querySelector('td.nm');
    // 名称外面包了一层 .nmx（窄屏截断用），所以不能再直接取 firstChild 文本节点
    var nmSpan = nmEl && nmEl.querySelector('.nmx');
    var nm = nmSpan ? nmSpan.textContent
      : (nmEl && nmEl.firstChild && nmEl.firstChild.nodeType === 3) ? nmEl.firstChild.nodeValue : '';
    openHist(rc, nm || (findItem(rc) || {}).n || rc);
  }
});

/* 去重开关的视觉同步。开关分两套记忆（普通视图 / 国家队），进出国家队时
   DEDUP 会换成对应那一套的值，chip 的亮/灭跟着 syncDedupTag 走。 */
function syncDedupTag(){
  var t = document.getElementById('dedupTag');
  if (!t) return;
  t.classList.toggle('on', DEDUP);
  t.title = DEDUP
    ? '同一跟踪指数的多只 ETF 只保留成交额最大的一只（搜索时同样生效）。点击切换'
    : '已显示全部 ETF。点击按同指数去重';
}

Array.prototype.forEach.call(document.querySelectorAll('.tag'), function(t){
  if (t.id === 'dedupTag') return;      // 去重开关有自己的处理
  t.onclick = function(){
    var wasState = (g === 'state');
    Array.prototype.forEach.call(document.querySelectorAll('.tag'), function(x){ x.classList.remove('on'); });
    t.classList.add('on');
    g = t.getAttribute('data-g');
    IXF = null;
    var nowState = (g === 'state');
    /* 两套开关记忆：先把当前视图的选择存回去，再换成目标视图的那一份。
       国家队不再被强制关掉——它有自己的去重（名单内按指数分组），默认开。 */
    if (nowState !== wasState){
      DEDUP_MEM[wasState ? 'state' : 'main'] = DEDUP;
      DEDUP = nowState ? DEDUP_MEM.state : DEDUP_MEM.main;
    }
    syncDedupTag();
    renderCounts();
    renderList();
  };
});
(function(){
  var b = document.getElementById('btnSec');
  if (b) b.onclick = function(){
    SEC_CACHE = {}; renderSectors();
    loadMktSnap(true);               // 成交额是独立接口，重算时顺带强制拉一次最新
    toast('已重算板块，正在拉取最新成交额');
  };
})();
/* 情绪卡的重算。服务端有两层缓存（内部 Cache API + 浏览器），只清前端没用：
   内部 cache key 是固定的内部 URL，加时间戳绕不过去，所以走 fresh=1 显式让开。 */
(function(){
  var b = document.getElementById('btnSenti');
  if (b) b.onclick = function(){
    SENTI = null; SENTI_REQ = false; SENTI_CV_REQ = false;
    repaintSenti();
    fetch('/api/senti?fresh=1', { cache: 'no-store' })
      .then(function(r){ return r.json(); })
      .then(function(j){
        SENTI = j || null;
        repaintSenti();
        loadSentiCurve();          // 曲线跟着一起换，否则重算后曲线还是旧的
        toast('已按最新行情重算情绪');
      })
      .catch(function(){ repaintSenti(); toast('重算失败，保留原数据'); });
  };
})();
document.getElementById('limitSel').onchange = function(){ limit = parseInt(this.value,10); renderList(); };
/* 表头点击排序。绑在表头上而不是每行：thead 只有一行，重绘时也不会被换掉 */
(function(){
  var ths = document.querySelectorAll('th[data-sk]');
  for (var i = 0; i < ths.length; i++){
    ths[i].addEventListener('click', function(){ setSort(this.getAttribute('data-sk')); });
  }
})();
(function(){
  var t = document.getElementById('dedupTag');
  if (!t) return;
  try{
    if (localStorage.getItem('etf_dedup') === '0') DEDUP = false;
    if (localStorage.getItem('etf_dedup_state') === '0') DEDUP_MEM.state = false;
  }catch(e){}
  DEDUP_MEM.main = DEDUP;
  syncDedupTag();
  t.onclick = function(){
    DEDUP = !DEDUP;
    IXF = null;
    var st = (g === 'state');
    DEDUP_MEM[st ? 'state' : 'main'] = DEDUP;
    syncDedupTag();
    try{ localStorage.setItem(st ? 'etf_dedup_state' : 'etf_dedup', DEDUP ? '1' : '0'); }catch(e){}
    renderCounts(); renderList();
    toast(DEDUP
      ? (st ? '国家队名单内已按同指数去重，每组只留成交额最大的一只（点 ×N 看名单内全部）'
            : '已按同指数去重，每组只留成交额最大的一只（点名称后 ×N 看全部）')
      : (st ? '已显示国家队名单全部 ' + STATE_HOLD.list.length + ' 只' : '已显示全部 ETF'));
  };
})();
var qt = null;
document.getElementById('q').addEventListener('input', function(){
  var v = this.value;
  clearTimeout(qt);
  qt = setTimeout(function(){ kw = v.trim(); IXF = null; renderList(); }, 250);
});

document.getElementById('btnProbe').onclick = function(){
  toast('正在实测数据源…', 3000);
  fetch('/api/probe').then(function(r){ return r.json(); }).then(function(j){
    var em = j.eastmoney || {}, sn = j.sina || {};
    var fmt = function(o){ return o.ok > 0 ? ('可用 ' + o.ok + ' 只 / ' + o.ms + 'ms') : ('不可用 ' + (o.err || '')); };
    alert('数据源实测（当前部署环境）\\n\\n'
      + '东财: ' + fmt(em) + '\\n' + '新浪: ' + fmt(sn)
      + '\\n\\n东财可用时才有 IOPV / 溢价率，且自选可 5 秒高频刷新。');
    console.log('probe', j);
  }).catch(function(e){ toast('自检失败: ' + e.message); });
};

/* 窄屏这一档把时钟藏了（见 @media 560 处）。offsetParent 为 null 就是 display:none，
   此时别写 textContent——每秒一次重排，白白浪费在没人看的地方。宽窄切换回来时
   最多晚一秒补上，看不出差别。 */
function clock(){
  var el = document.getElementById('clock');
  if (!el || !el.offsetParent) return;
  el.textContent = new Date().toLocaleTimeString('zh-CN');
}

/* ---------- 深浅主题 ----------
   只切 data-theme，色板全在 CSS 里；JS 这边负责按钮文案、记住选择、
   以及把 canvas 画过的那几张图重画一遍（SVG 都吃 CSS 变量，会自己跟着变）。 */
function applyThemeUI(){
  var dark = document.documentElement.getAttribute('data-theme') === 'dark';
  var i = document.getElementById('thIco'), t = document.getElementById('thTxt');
  if (i) i.textContent = dark ? '\u2600' : '\u263e';
  if (t) t.textContent = dark ? '浅色' : '深色';
}
function toggleTheme(){
  var h = document.documentElement;
  var wasDark = h.getAttribute('data-theme') === 'dark';
  if (wasDark) h.removeAttribute('data-theme'); else h.setAttribute('data-theme', 'dark');
  try { localStorage.setItem('etf_theme', wasDark ? 'light' : 'dark'); } catch (e) {}
  applyThemeUI();
  try { hcTheme(); } catch (e) {}
  try { if (H && H.ok && H.d) hDraw(); } catch (e) {}
  try { if (H && H.m && H.min) hDrawMin(); } catch (e) {}
  // 估值曲线也是 canvas，配色写死在绘制那一刻，不重画就会在深色底上
  // 继续用浅色的网格和坐标字
  try { if (VAL && VAL.pts && H.mode === 'val') drawVal(VAL.pts); } catch (e) {}
}
(function(){
  var b = document.getElementById('btnTheme');
  if (!b) return;
  b.addEventListener('click', toggleTheme);
  b.addEventListener('keydown', function(e){
    if (e.key === 'Enter' || e.key === ' '){ e.preventDefault(); toggleTheme(); }
  });
  applyThemeUI();
})();

/* ---------- 衍生品 ----------
   三块数据各走各的接口，互不阻塞：
     /api/fut      中金所实时（期货 + 股指期权 + 现货）+ 收盘日档里的会员持仓
     /api/futopt   东财 ETF 期权链，main / rest 两批
     /api/futhist  Actions 生成的 250 天基线
   任何一块挂了只影响自己那张卡，整块不消失——这是这个页面一贯的处理方式。 */
var FUT = null, FUTOPT = {}, FUTHIST = null;
var FUT_BUSY = false, FUT_OPT_BUSY = false, FUT_TRIED = false;   // TRIED：首次请求已回过（成功或失败）
var FUT_TAB = 'live', FUT_HP = 'IF', FUT_HM = 'cmp';
/* 基差历史的 ETF 期权组。历史上限受数据源限制（见 pipeline/gen_fut_daily.mjs 注释）：
   已到期合约没有可回查的行情，只能从上线那天起一天记一条，所以这组的曲线会短很多。
   清单必须和上面实时表的 9 个标的、以及 etfopt_backfill.mjs 的 LIST 完全一致，
   否则标签会比表里少几个，那些品种点不进来。 */
var ETF_HP = ['510050', '510300', '510500', '588000', '588080', '159919', '159922', '159915', '159901'];
var ETF_HP_NAME = {
  '510050': '50ETF', '510300': '300ETF', '510500': '500ETF',
  '588000': '科创50', '588080': '科创板50',
  '159919': '300ETF深', '159922': '500ETF深', '159915': '创业板', '159901': '深100',
};

function fNum(v, d){
  if (v == null || v === '' || !isFinite(v)) return '—';
  return (+v).toFixed(d);
}
function fPct(v, d){
  if (v == null || v === '' || !isFinite(v)) return '—';
  return (v > 0 ? '+' : '') + (+v).toFixed(d) + '%';
}
function fSign(v){ return v > 0 ? 'up' : (v < 0 ? 'down' : 'flat'); }
function fInt(v){
  if (v == null || v === '' || !isFinite(v)) return '—';
  var n = Math.round(v), neg = n < 0, s = String(Math.abs(n)), out = '';
  for (var i = 0; i < s.length; i++){
    if (i && (s.length - i) % 3 === 0) out += ',';
    out += s.charAt(i);
  }
  return (neg ? '-' : '') + out;
}
// 持仓量变化推出来的四种状态。名字已经说明它是推断：中金所的持仓量是双边合计，
// 看不出是哪个方向在开、哪个在平，只能从「仓增还是仓减」+「价涨还是价跌」倒推。
// 徽章只留「增仓/减仓」两字：价涨价跌左边那列已经写了，箭头是重复信息，
// 而加了 Δ基差率之后 8 列塞不进 670px，一个箭头的宽度就能把最后一列挤到溢出。
// 完整说法（谁在开、谁在平）在 title 里。
var FQ = {
  'up-open':  ['增仓', '#c62f34'],
  'dn-open':  ['增仓', '#0b7d55'],
  'up-close': ['减仓', '#a9660a'],
  'dn-close': ['减仓', '#2563eb'],
  'flat':     ['持平', '#8b95a5'],
};
var FQ_TIP = {
  'up-open': '增仓上涨：有新资金进场做多，涨势有燃料',
  'dn-open': '增仓下跌：有新资金进场做空，跌势有燃料',
  'up-close': '减仓上涨：空头平仓回补推动，缺新多',
  'dn-close': '减仓下跌：多头止损离场，卖压来自平仓',
};

function futStatus(){
  if (!FUT) return '';
  if (FUT.stale || FUT.src === 'daily') return '降级 · ' + String(FUT.td || '').slice(5) + ' 收盘';
  /* 盘中返回空串，让 stampN 只写「截至 HH:MM」。原来这里返回「盘中」，
     后面再挂「截至」就成了「盘中 · 截至 11:17」，同一句话说两遍。 */
  return isOpen() ? '' : String(FUT.td || '').slice(5) + ' 收盘';
}

/** p 到 t 之间隔了几个交易日（含 t，不含 p）。用来判「昨收基准是不是掉了队」 */
function wdGap(p, t){
  var a = Date.parse(p + 'T00:00:00Z'), b = Date.parse(t + 'T00:00:00Z');
  if (!(a < b)) return 0;
  var n = 0;
  for (var x = a + 86400000; x <= b; x += 86400000){
    var d = new Date(x).getUTCDay();
    if (d !== 0 && d !== 6) n++;
  }
  return n;
}

/* 昨收基准是哪一天。Δ基差率和四象限都建在它上面，跨几天就等于「变化」跨了几天。
   任务被 GitHub 排到次日凌晨是常态，日档会慢一天——那时数字本身看不出错，
   只有把基准日期摆出来才会露馅，所以这行不能省。 */
function futBaseNote(){
  if (!FUT) return { txt: '', lag: false };
  if (!FUT.prevTd){
    // 连基准日期都拿不到（快照还是旧格式，或 prev 没落盘）。这时整表的 Δ 和
    // 四象限要么空着、要么是错的，不能当成正常状态混过去
    return { txt: '昨收基准未知 · 增减仓与 Δ基差率可能为空', lag: true };
  }
  var g = wdGap(FUT.prevTd, FUT.td);
  return {
    txt: '昨收基准 ' + String(FUT.prevTd).slice(5) + (g >= 2 ? ' · 隔 ' + g + ' 个交易日' : ''),
    lag: g >= 2,
  };
}

function futFail(msg){
  FUT_TRIED = true;
  paintFear();                     // 期货挂了也要让恐贪卡退出「等待期货」，按 5/7 项出分
  var box = document.getElementById('futBasis');
  if (box){
    box.innerHTML = '<div class="lerr"><b>衍生品行情没读上来</b><span>' + esc(msg || '') + '</span>'
      + '<button id="futRetry">立即重试</button></div>';
    var b = document.getElementById('futRetry');
    if (b) b.onclick = function(){ loadFut(); loadFutOpt('main'); };
  }
  var n = document.getElementById('futN');
  if (n) n.textContent = '';
}

function loadFut(){
  if (FUT_BUSY) return;
  FUT_BUSY = true;
  fetch('/api/fut').then(function(r){ return r.json(); }).then(function(j){
    FUT_BUSY = false;
    FUT_TRIED = true;
    if (!j || !j.ok){ futFail((j && j.error) || '返回为空'); return; }
    FUT = j;
    renderFutAll();
    paintFear();                   // 基差 / PCR 的实时值来自 /api/fut
  }).catch(function(e){
    FUT_BUSY = false;
    futFail(e && e.message || String(e));
  });
}

function loadFutOpt(g){
  if (FUT_OPT_BUSY) return;
  FUT_OPT_BUSY = true;
  var want = g || 'main';
  fetch('/api/futopt?g=' + want).then(function(r){ return r.json(); }).then(function(j){
    FUT_OPT_BUSY = false;
    if (j && j.ok){ FUTOPT[want] = j; }
    renderFutOptEtf();
    // 主标的先回来先看，冷的四个紧接着补——分成两批就是为了这个
    if (want === 'main' && !FUTOPT.rest) loadFutOpt('rest');
  }).catch(function(){
    FUT_OPT_BUSY = false;
    renderFutOptEtf();
  });
}

function renderFutAll(){
  // 昨收持仓还没生成时，「盘中推断」必然空着——直接落到收盘结算，别让人看到一片空白
  var anyOi = false;
  for (var i = 0; i < (FUT.fut || []).length; i++) if (FUT.fut[i].oiD != null){ anyOi = true; break; }
  if (!anyOi && FUT.pos && FUT_TAB === 'live') FUT_TAB = 'settle';

  renderFutBasis();
  renderFutOptIdx();
  renderFutPos();
  var sub = document.getElementById('futBasisSub');
  if (sub){
    var nb = futBaseNote();
    sub.textContent = nb.txt;
    sub.className = nb.lag ? 'lag' : '';
  }
  var n = document.getElementById('futN');
  if (n){
    /* partial 里是内部键（spot / IO / IF …），直接拼给用户看是一串天书。
       换成人话：缺的是哪一端，才解释得了对应那几列为什么是空的。 */
    var PN = { spot: '现货指数', opt: '期权链', IO: 'IO 期权', MO: 'MO 期权', HO: 'HO 期权' };
    var miss = (FUT.partial || []).map(function (k) {
      return PN[k] || (k.length <= 2 ? k + ' 期货' : k);
    }).join('、');
    /* 日期进状态槽，状态词（降级 / 缺哪一段）留在标题——一句话里不能同时
       有时刻和状态，否则槽里会出现「截至 降级 · 11-20 收盘」这种。 */
    var fs = futStatus();
    var deg = fs.indexOf('降级') >= 0;
    n.textContent = (deg ? '降级' : '') + (miss ? (deg ? ' · ' : '') + '缺 ' + miss : '');
    n.className = 'n' + (FUT.stale ? ' warn' : '');
  }
  /* 收盘时把「11-20 收盘」放进槽；盘中那一段没有日期，槽才挂「截至 11:17」。
     点色跟着走：收盘定住是灰的日频，盘中才亮青。 */
  var fday = String(FUT.td || '').slice(5);
  stampN('futN', (isOpen() && !deg) ? DATA_TS : (fday ? fday + ' 收盘' : null),
    FUT.stale ? 'stale' : ((isOpen() && !deg) ? 'live' : 'daily'));
}

function renderFutBasis(){
  var box = document.getElementById('futBasis');
  if (!box) return;
  var list = FUT.fut || [];
  if (!list.length){ box.innerHTML = '<div class="empty">没有合约数据</div>'; return; }

  /* 基差 = 期货 − 现货。现货整批缺失时三列会同时变空，而期货价照常有值，
     看上去像「这个时点算不出来」。说清楚缺的是哪一端，别让人以为是计算错误。 */
  var noSpot = Object.keys(FUT.spot || {}).length < 3;

  var order = ['IF', 'IH', 'IC', 'IM'], byP = {};
  for (var i = 0; i < list.length; i++){
    var x = list[i];
    (byP[x.p] = byP[x.p] || []).push(x);
  }
  // 昨收持仓还没生成时（收盘日档还没跑），这一列只会是一排「—」，不如整列撤掉
  var hasOi = false;
  for (var z = 0; z < list.length; z++) if (list[z].oiD != null){ hasOi = true; break; }
  // 同理：老快照没有 prev，bpc 会全是 null，撤列而不是挂一排「—」
  var hasBpc = false;
  for (var z2 = 0; z2 < list.length; z2++) if (list[z2].bpc != null){ hasBpc = true; break; }

  var h = '<table><thead><tr><th class="l">合约</th><th>价格</th><th>涨跌</th>'
    + '<th title="期货 − 现货，点数。负数=贴水">基差</th>'
    + '<th title="基差 ÷ 现货 × 100%">基差率</th>'
    + (hasBpc ? '<th title="相对上一交易日收盘的基差率变化，单位百分点。盘中盯这列看贴水是在扩大还是修复">Δ基差率</th>' : '')
    + '<th class="hide-sm" title="基差率 × 365 ÷ 剩余自然日">年化</th>'
    + (hasOi ? '<th class="hide-sm" title="持仓量双边合计的当日变化，只能推断谁在动">持仓变化</th>' : '')
    + '</tr></thead><tbody>';

  for (var k = 0; k < order.length; k++){
    var p = order[k], rows = byP[p];
    if (!rows || !rows.length) continue;
    var sp = (FUT.spot || {})[rows[0].u];
    // 分组行整行只放一个格子，内部 flex 分开左右。
    // 之前拆成「colspan=4 + colspan=span-4」两格，右侧现货点位那串宽度会被摊到
    // 最后一列上（手机断点下基差率列被撑到 101px），表比容器宽 18px、最后一列被切掉；
    // 一格跨完所有列（99 会被浏览器按实际列数收拢），列宽就只由数据行决定。
    h += '<tr class="futgrp"><td colspan="99" class="l"><div class="futgh"><span>' + p
      + (sp ? ' · ' + esc(sp.n || '') : '') + '</span><span>'
      + (sp ? fNum(sp.p, 2) + ' <b class="' + fSign(sp.chg) + '">' + fPct(sp.chg, 2) + '</b>' : '现货缺失')
      + '</span></div></td></tr>';

    for (var j = 0; j < rows.length; j++){
      var r = rows[j];
      var q = FQ[r.q] || null;
      h += '<tr>'
        + '<td class="l"><span class="nm">' + r.c + '</span>'
        + '<span class="code">剩 ' + r.dte + ' 天</span></td>'
        + '<td>' + fNum(r.px, 2) + '</td>'
        + '<td class="' + fSign(r.chg) + '">' + fPct(r.chg, 2) + '</td>'
        + '<td class="' + fSign(r.basis) + '">' + fNum(r.basis, 2) + '</td>'
        + '<td class="' + fSign(r.bp) + '">' + fPct(r.bp, 3) + '</td>'
        + (hasBpc ? '<td class="bpc ' + fSign(r.bpc) + '">' + fPct(r.bpc, 3) + '</td>' : '')
        + '<td class="hide-sm ' + fSign(r.ann) + '">' + fPct(r.ann, 2) + '</td>'
        + (hasOi ? '<td class="hide-sm">' + (r.oiD == null
            ? '<span class="code">—</span>'
            : '<span class="' + fSign(r.oiD) + '">' + (r.oiD > 0 ? '+' : '') + fInt(r.oiD) + '</span>'
              // 持仓没动就别挂徽章：16 行全写「持仓持平」比一排 0 还吵
              + (q && r.q !== 'flat'
                  ? ' <span class="fq" style="color:' + q[1] + '" title="' + (FQ_TIP[r.q] || '') + '">' + q[0] + '</span>'
                  : ''))
          + '</td>' : '')
        + '</tr>';
    }
  }
  h += '</tbody></table>';
  if (noSpot){
    h = '<div class="futnospot">现货指数这一轮没取到，基差、基差率、年化留空——期货价不受影响，'
      + '下一轮自动重试。</div>' + h;
  }
  box.innerHTML = h;
}

function renderFutOptIdx(){
  var box = document.getElementById('futOptIdx');
  if (!box) return;
  var list = (FUT && FUT.opt) || [];
  /* 中金所那三份 quote 文件盘中偶发整段超时，后端此时会退到日档里上一交易日的
     合成基差（FUT.optDaily>0）。副标题带上那天，别让人拿隔夜的基差率当实时。 */
  var sub = document.getElementById('futOptIdxSub');
  if (sub){
    var bits = ['IO/MO/HO'];
    if (FUT && FUT.optDaily) bits.push((FUT.lastTd || FUT.td || '上一交易日') + ' 收盘');
    else if (FUT && FUT.optBaseTd) bits.push('Δ基准 ' + String(FUT.optBaseTd).slice(5));
    sub.textContent = bits.join(' · ');
  }
  if (!list.length){
    // 「还没回来」和「回来了但是空的」要分开：后者一直转圈会让人以为页面卡死
    box.innerHTML = FUT
      ? '<div class="empty">中金所期权链这轮没返回，下一轮自动重试</div>'
      : (FUT_BUSY
        ? '<div class="lskel"><i></i><i></i><i></i><span>读取中…</span></div>'
        : '<div class="empty">行情接口没返回，下一轮自动重试</div>');
    return;
  }

  /* Δ基差率：相对上一交易日同一合约的合成基差率，单位百分点。和期货那张表
     同一套读法——贴水是在扩大还是修复，看这一列比看绝对值直接。
     老日档没有 optPrev、日档又已追平今天时，这一列会整个撤掉，不挂一排「—」。 */
  var hasBpc = false;
  for (var q2 = 0; q2 < list.length; q2++) if (list[q2].bpc != null){ hasBpc = true; break; }

  var ncol = 6 + (hasBpc ? 1 : 0);
  var h = '<table><thead><tr><th class="l">合约</th><th>合成期货</th>'
    + '<th title="合成期货 − 现货">基差率</th>'
    + (hasBpc ? '<th title="相对上一交易日同一合约的合成基差率变化，单位百分点">Δ基差率</th>' : '')
    + '<th class="hide-sm">年化</th>'
    + '<th title="合成期货 − 同月期货。两个市场各算一遍，差得多就是套利空间">与期货差</th>'
    + '<th class="hide-sm" title="认沽成交量 ÷ 认购成交量">PCR</th>'
    + '</tr></thead><tbody>';
  var order = ['IO', 'HO', 'MO'], byP = {};
  for (var i = 0; i < list.length; i++) (byP[list[i].p] = byP[list[i].p] || []).push(list[i]);
  for (var k = 0; k < order.length; k++){
    var p = order[k], rows = byP[p];
    if (!rows || !rows.length) continue;
    h += '<tr class="futgrp"><td class="l" colspan="' + ncol + '">' + p + ' · ' + esc(rows[0].u === '000300' ? '沪深300' : rows[0].u === '000016' ? '上证50' : '中证1000') + '</td></tr>';
    for (var j = 0; j < rows.length; j++){
      var r = rows[j];
      h += '<tr>'
        + '<td class="l"><span class="nm">' + r.m + '</span><span class="code">剩 ' + r.dte + ' 天</span></td>'
        + '<td>' + fNum(r.syn, 2) + '</td>'
        + '<td class="' + fSign(r.bp) + '">' + fPct(r.bp, 3) + '</td>'
        + (hasBpc ? '<td class="bpc ' + fSign(r.bpc) + '">' + fPct(r.bpc, 3) + '</td>' : '')
        + '<td class="hide-sm ' + fSign(r.ann) + '">' + fPct(r.ann, 2) + '</td>'
        + '<td class="' + fSign(r.fb) + '">' + (r.fb == null ? '—' : (r.fb > 0 ? '+' : '') + fNum(r.fb, 2)) + '</td>'
        + '<td class="hide-sm">' + fNum(r.pcr, 2) + '</td></tr>';
    }
  }
  h += '</tbody></table>';
  box.innerHTML = h;
}

function renderFutOptEtf(){
  var box = document.getElementById('futOptEtf');
  if (!box) return;
  var main = (FUTOPT.main && FUTOPT.main.items) || [];
  var rest = (FUTOPT.rest && FUTOPT.rest.items) || [];
  var all = main.concat(rest);
  if (!all.length){
    // 还没回来 ≠ 回来了但是空的。后者要说明原因，不然会一直转圈
    var loaded = !!FUTOPT.main || !!FUTOPT.rest;
    if (!loaded){
      box.innerHTML = '<div class="lskel"><i></i><i></i><i></i><span>读取中…</span></div>';
      return;
    }
    var none = (FUTOPT.main && FUTOPT.main.mode === 'none') || (FUTOPT.rest && FUTOPT.rest.mode === 'none');
    box.innerHTML = '<div class="empty">' + (none
      ? '期权链或标的现价暂时取不到，合成基差先不显示（下一轮自动重试）'
      : '没有可用的期权链') + '</div>';
    return;
  }
  /* Δ基差率对的是「近月那一档」，和表里主看的那列对齐；次月不给——
     两档各挂一个 Δ 会把这张表撑成 8 列，而近月的 Δ 才是要盯的那个。 */
  var hasBpc = false;
  for (var q3 = 0; q3 < all.length; q3++){
    if (((all[q3].months || [])[0] || {}).bpc != null){ hasBpc = true; break; }
  }
  var sub = document.getElementById('futOptEtfSub');
  if (sub){
    var bt = (FUTOPT.main && FUTOPT.main.optBaseTd) || (FUTOPT.rest && FUTOPT.rest.optBaseTd) || '';
    sub.textContent = '沪深 9 个标的' + (hasBpc && bt ? ' · Δ基准 ' + String(bt).slice(5) : '');
  }
  var h = '<table><thead><tr><th class="l">标的</th><th>现价</th>'
    + '<th title="最近到期那一档的合成期货基差率">近月</th>'
    + (hasBpc ? '<th class="hide-sm" title="近月合成基差率相对上一交易日的变化，单位百分点">Δ基差率</th>' : '')
    + '<th class="hide-sm">年化</th>'
    + '<th class="hide-sm" title="第二个到期月">次月</th>'
    + '<th class="hide-sm" title="认沽 ÷ 认购 成交量">PCR</th>'
    + '</tr></thead><tbody>';
  for (var i = 0; i < all.length; i++){
    var it = all[i], ms = it.months || [];
    var m0 = ms[0] || {}, m1 = ms[1] || {};
    h += '<tr>'
      + '<td class="l"><span class="nm">' + esc(it.n) + '</span><span class="code">' + it.c + '</span></td>'
      + '<td>' + fNum(it.S, 3) + '</td>'
      + '<td class="' + fSign(m0.bp) + '">' + fPct(m0.bp, 3) + '</td>'
      + (hasBpc ? '<td class="hide-sm bpc ' + fSign(m0.bpc) + '">' + fPct(m0.bpc, 3) + '</td>' : '')
      + '<td class="hide-sm ' + fSign(m0.ann) + '">' + fPct(m0.ann, 2) + '</td>'
      + '<td class="hide-sm ' + fSign(m1.bp) + '">' + fPct(m1.bp, 3) + '</td>'
      + '<td class="hide-sm">' + fNum(m0.pcr, 2) + '</td></tr>';
  }
  h += '</tbody></table>';
  if (rest.length < 4) h += '<div class="futfoot">另外 ' + (4 - rest.length) + ' 个标的还在读…</div>';
  // 东财对海外出口的期权链接口只回昨收（最新价全是「-」），这时整块按昨收算，
  // 现价那一列也是昨收——不说明的话会被当成盘中实时数字
  var onPrev = (FUTOPT.main && FUTOPT.main.mode === 'prev')
    || (FUTOPT.rest && FUTOPT.rest.mode === 'prev');
  var td = (FUTOPT.main && FUTOPT.main.td) || (FUTOPT.rest && FUTOPT.rest.td) || '';
  if (onPrev) {
    h += '<div class="futfoot">拿不到期权最新价，本表用的是东财的<b>滞后收盘价</b>（比最新交易日再早一天，现价列同理），只能看个大概；有最新价时自动切回实时</div>';
  } else if (td) {
    // 新浪给的是「最新一笔成交价」：盘中就是实时，盘前/收盘后就是那个交易日的收盘。
    // 标出来免得把上周五的收盘当成今天盘中的数
    h += '<div class="futfoot">行情日期 ' + td + ' 收盘（新浪期权快照），盘中自动跟随</div>';
  }
  box.innerHTML = h;
}

function renderFutPos(){
  var box = document.getElementById('futPos');
  if (!box) return;
  var sub = document.getElementById('futPosSub');
  var tabs = document.querySelectorAll('#futPosTabs .mtab');
  for (var t = 0; t < tabs.length; t++) tabs[t].classList.toggle('on', tabs[t].getAttribute('data-p') === FUT_TAB);

  if (FUT_TAB === 'live'){
    var list = (FUT.fut || []).filter(function(x){ return x.oiD != null; });
    if (!sub) ;
    if (sub) sub.textContent = '持仓量双边合计 → 只能推断，不是交易所多空';
    if (!list.length){
      box.innerHTML = '<div class="empty">还没有上一交易日的持仓可比<br><span class="code">快照里没带上一天的基准时会出现，下一轮自动补上</span></div>';
      return;
    }
    var cnt = { 'up-open': [], 'dn-open': [], 'up-close': [], 'dn-close': [], 'flat': [] };
    for (var i = 0; i < list.length; i++) (cnt[list[i].q] = cnt[list[i].q] || []).push(list[i]);
    var cells = [['up-open', '增仓 · 价涨'], ['dn-open', '增仓 · 价跌'], ['up-close', '减仓 · 价涨'], ['dn-close', '减仓 · 价跌']];
    var h = '<div class="quad">';
    for (var k = 0; k < cells.length; k++){
      var key = cells[k][0], arr = cnt[key] || [];
      h += '<div class="qcell"><b>' + cells[k][1] + '</b>'
        + '<u style="color:' + FQ[key][1] + '">' + arr.length + ' 个合约</u>'
        + '<i>' + (arr.length ? arr.slice(0, 4).map(function(x){ return x.c; }).join(' ') : '—') + '</i></div>';
    }
    h += '</div>';
    var flat = (cnt.flat || []).length;
    h += '<div class="futfoot">共 ' + list.length + ' 个合约有昨日持仓可比，其中 ' + flat + ' 个变化不足阈值（按昨仓 0.2%、最少 50 手）。</div>';
    box.innerHTML = h;
    return;
  }

  var pos = FUT.pos;
  if (!pos || !pos.rows || !pos.rows.length){
    if (sub) sub.textContent = '前 20 会员';
    box.innerHTML = '<div class="empty">收盘结算还没出来<br><span class="code">中金所每天收盘后发布前 20 会员持仓，约 16:00 前后</span></div>';
    return;
  }
  if (sub) sub.textContent = '前 20 会员 · ' + String(pos.d || '').slice(5) + ' 收盘';
  var h2 = '<table><thead><tr><th class="l">合约</th><th>多单</th><th class="hide-sm">增减</th>'
    + '<th>空单</th><th class="hide-sm">增减</th><th title="空单 − 多单，正数=净空">净空</th>'
    + '<th class="hide-sm">净空变化</th></tr></thead><tbody>';
  var ord = ['IF', 'IH', 'IC', 'IM'];
  var rows = pos.rows.slice().sort(function(a, b){
    var ia = ord.indexOf(a.p), ib = ord.indexOf(b.p);
    if (ia !== ib) return ia - ib;
    return a.c < b.c ? -1 : 1;
  });
  for (var j = 0; j < rows.length; j++){
    var r = rows[j];
    h2 += '<tr>'
      + '<td class="l"><span class="nm">' + r.c + '</span></td>'
      + '<td>' + fInt(r.lv) + '</td>'
      + '<td class="hide-sm ' + fSign(r.lvD) + '">' + (r.lvD > 0 ? '+' : '') + fInt(r.lvD) + '</td>'
      + '<td>' + fInt(r.sv) + '</td>'
      + '<td class="hide-sm ' + fSign(r.svD) + '">' + (r.svD > 0 ? '+' : '') + fInt(r.svD) + '</td>'
      + '<td class="' + fSign(r.netS) + '">' + (r.netS > 0 ? '+' : '') + fInt(r.netS) + '</td>'
      + '<td class="hide-sm ' + fSign(r.netSD) + '">' + (r.netSD > 0 ? '+' : '') + fInt(r.netSD) + '</td></tr>';
  }
  h2 += '</tbody></table>';
  box.innerHTML = h2;
}

function loadFutHist(){
  if (FUTHIST) { renderFutHist(); return; }
  fetch('/api/futhist').then(function(r){ return r.json(); }).then(function(j){
    FUTHIST = j || { ok: false };
    renderFutHist();
  }).catch(function(e){
    FUTHIST = { ok: false, error: e && e.message };
    renderFutHist();
  });
}

function fQuant(sorted, q){
  if (!sorted.length) return null;
  var i = (sorted.length - 1) * q;
  var lo = Math.floor(i), hi = Math.ceil(i);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

function renderFutHist(){
  var box = document.getElementById('futHistChart');
  var tabs = document.getElementById('futHistTabs');
  if (!box || !tabs) return;

  // 品种 tab + 口径 tab 只建一次，之后只切 class
  if (!tabs.getAttribute('data-built')){
    var prods = ['IF', 'IH', 'IC', 'IM', 'IO', 'HO', 'MO'];
    var s = '';
    for (var i = 0; i < prods.length; i++){
      s += '<span class="mtab' + (prods[i] === FUT_HP ? ' on' : '') + '" data-h="' + prods[i] + '">' + prods[i] + '</span>';
    }
    // ETF 期权单独一组：它们的历史只有上线之后那几天，和股指那七个不是一回事。
    // mbrk 是个只占位不显示的断行符，窄屏把三组拆成三行，否则标签会挤成随机三行
    s += '<span class="mbrk"></span>';
    for (var e = 0; e < ETF_HP.length; e++){
      s += '<span class="mtab' + (e === 0 ? ' grp' : '') + (ETF_HP[e] === FUT_HP ? ' on' : '')
        + '" data-h="' + ETF_HP[e] + '">' + (ETF_HP_NAME[ETF_HP[e]] || ETF_HP[e]) + '</span>';
    }
    s += '<span class="mbrk"></span>'
      + '<span class="mtab grp' + (FUT_HM === 'cmp' ? ' on' : '') + '" data-m="cmp">30 天恒定</span>'
      + '<span class="mtab' + (FUT_HM === 'bp' ? ' on' : '') + '" data-m="bp">主力近月</span>';
    tabs.innerHTML = s;
    tabs.setAttribute('data-built', '1');
  }
  var ks = tabs.getElementsByTagName('span');
  for (var k = 0; k < ks.length; k++){
    if (ks[k].getAttribute('data-h')) ks[k].classList.toggle('on', ks[k].getAttribute('data-h') === FUT_HP);
    if (ks[k].getAttribute('data-m')) ks[k].classList.toggle('on', ks[k].getAttribute('data-m') === FUT_HM);
  }

  if (!FUTHIST){ box.innerHTML = '<div class="lskel"><i></i><i></i><i></i><span>读取中…</span></div>'; return; }
  if (!FUTHIST.ok || !FUTHIST.d || FUTHIST.d.length < 10){
    box.innerHTML = '<div class="empty">历史基线还没生成<br><span class="code">' +
      esc((FUTHIST && (FUTHIST.error || FUTHIST.msg)) || 'fut_daily.json 不存在') + '</span></div>';
    return;
  }

  var isEtf = ETF_HP.indexOf(FUT_HP) >= 0;
  // ETF 组只有一个口径：当月（等同股指那边的「主力近月」）。所以把两个口径 tab 藏掉。
  if (tabs.classList) tabs.classList.toggle('etf', isEtf);
  if (isEtf){ renderFutHistEtf(box); return; }

  var isOpt = FUT_HP !== 'IF' && FUT_HP !== 'IH' && FUT_HP !== 'IC' && FUT_HP !== 'IM';
  var src = ((isOpt ? FUTHIST.opt : FUTHIST.fut) || {})[FUT_HP] || {};
  var vals = src[FUT_HM] || [];
  var dates = FUTHIST.d || [];
  if (!vals.length){
    box.innerHTML = '<div class="empty">这个品种还没有历史</div>';
    return;
  }

  var clean = [];
  for (var t = 0; t < vals.length; t++) if (vals[t] != null && isFinite(vals[t])) clean.push(vals[t]);
  clean.sort(function(a, b){ return a - b; });
  /* 前面一长串 null 要裁掉。ETF 期权是从上线那天才开始记的，x 轴却还是 231 天，
     不裁的话曲线会挤在右边一小撮、左边一大片空白，看着像图坏了。 */
  var i0 = 0;
  while (i0 < vals.length && (vals[i0] == null || !isFinite(vals[i0]))) i0++;
  if (i0 > 0 && i0 < vals.length){
    vals = vals.slice(i0);
    dates = dates.slice(i0);
  }
  var cur = null;
  for (var t2 = vals.length - 1; t2 >= 0; t2--) if (vals[t2] != null){ cur = vals[t2]; break; }
  var p10 = fQuant(clean, 0.1), p50 = fQuant(clean, 0.5), p90 = fQuant(clean, 0.9);
  var rank = 0;
  for (var t3 = 0; t3 < clean.length; t3++) if (clean[t3] <= cur) rank++;
  var pctile = clean.length ? Math.round(rank / clean.length * 100) : 0;

  /* 只有一两天数据时画不出曲线，p10/p50/p90 还会退化成同一个数，图上是一条没有
     意义的横线。不如把当前值和「还要等几天」直接写出来——ETF 期权这一组上线头几天
     就是这个状态。 */
  if (clean.length < 3){
    var sub0 = document.getElementById('futHistSub');
    if (sub0){
      sub0.innerHTML = (FUT_HM === 'cmp' ? '30 天恒定到期' : '主力近月')
        + ' · 当前 <b class="' + fSign(cur) + '">' + fPct(cur, 3) + '</b>'
        + ' · 已记 ' + clean.length + ' 个交易日';
    }
    box.innerHTML = '<div class="empty">还画不出曲线：目前只记了 ' + clean.length + ' 个交易日'
      + '<br><span class="code">'
      + (isEtf ? 'ETF 期权基差从上线那天起逐日累积，满 3 天后这里自动出图' : '等数据补齐')
      + '</span></div>';
    return;
  }

  var sub = document.getElementById('futHistSub');
  if (sub){
    sub.innerHTML = (FUT_HM === 'cmp' ? '30 天恒定到期' : '主力近月')
      + ' · 当前 <b class="' + fSign(cur) + '">' + fPct(cur, 3) + '</b>'
      + ' · 分位 ' + pctile + '%（' + clean.length + ' 天样本）'
      + ' · p10 ' + fPct(p10, 2) + ' / 中位 ' + fPct(p50, 2) + ' / p90 ' + fPct(p90, 2);
  }
  box.innerHTML = futHistSvg(vals, dates, { p10: p10, p50: p50, p90: p90, cur: cur });

  if (clean.length < 60){
    box.insertAdjacentHTML('beforeend', '<div class="futfoot">样本只有 ' + clean.length + ' 天，分位会偏极端，先当参考。</div>');
  }
}

/* ETF 期权历史：单独一条数据源（etfopt_hist.json → FUTHIST.eh）。
 *
 * 和上面那七个品种的根本区别：中金所把每天的 XML 永久留档，所以能回补 250 天；
 * 上交所/深交所只给「当前状态」接口，合约一到期就从所有免费源里消失——东财连
 * secid 都删了，2026-11-10 扫过 10010000~10012440 共 2441 个号，命中的全是在市
 * 合约。所以「当时的当月合约价格」这条数据根本不存在，不是抓失败。
 *
 * 只能从「今天还在市的合约」里挑：某天它恰好是当月，那天就有真近月；否则宁可不画。
 * 2026-10-29 起 11 月合约成为当月、且它今天仍在市，所以这条线从那天开始，只有
 * 九个交易日——再往前补不出来。这和股指期权那七个品种的「主力近月」是同一口径
 * （同一个到期月、画基差率本身，不年化），因此可以直接横向比。
 */
function renderFutHistEtf(box){
  var sub = document.getElementById('futHistSub');
  var eh = FUTHIST && FUTHIST.eh;
  var o = eh && eh.s && eh.s[FUT_HP];
  if (!eh || !eh.d || !o){
    if (sub) sub.textContent = '';
    box.innerHTML = '<div class="empty">ETF 期权历史还没发布<br>'
      + '<span class="code">etfopt_hist.json 不在 data 分支上，等下次收盘后的任务生成</span></div>';
    return;
  }

  var vals = (o.nb || []).slice(), dates = eh.d.slice();
  var i0 = 0, t;
  while (i0 < vals.length && (vals[i0] == null || !isFinite(vals[i0]))) i0++;
  if (i0 >= vals.length){
    if (sub) sub.textContent = '';
    box.innerHTML = '<div class="empty">' + (ETF_HP_NAME[FUT_HP] || FUT_HP)
      + ' 还没有可还原的近月<br><span class="code">当月合约一到期就从所有免费源消失，只能从「今天还在市的合约」里挑</span></div>';
    return;
  }
  vals = vals.slice(i0); dates = dates.slice(i0);

  var clean = [];
  for (t = 0; t < vals.length; t++) if (vals[t] != null && isFinite(vals[t])) clean.push(vals[t]);
  clean.sort(function(a, b){ return a - b; });
  var cur = null;
  for (t = vals.length - 1; t >= 0; t--) if (vals[t] != null){ cur = vals[t]; break; }

  if (clean.length < 3){
    if (sub) sub.innerHTML = '当月合约基差率 · 当前 <b class="' + fSign(cur) + '">' + fPct(cur, 3) + '</b>'
      + ' · 已记 ' + clean.length + ' 个交易日';
    box.innerHTML = '<div class="empty">还画不出曲线：目前只还原了 ' + clean.length + ' 个交易日</div>';
    return;
  }

  var p10 = fQuant(clean, 0.1), p50 = fQuant(clean, 0.5), p90 = fQuant(clean, 0.9);
  var rank = 0;
  for (t = 0; t < clean.length; t++) if (clean[t] <= cur) rank++;
  var pctile = Math.round(rank / clean.length * 100);

  if (sub){
    sub.innerHTML = '当月合约 · 当前 <b class="' + fSign(cur) + '">' + fPct(cur, 3) + '</b>'
      + ' · 分位 ' + pctile + '%（' + clean.length + ' 天样本）'
      + ' · p10 ' + fPct(p10, 2) + ' / 中位 ' + fPct(p50, 2) + ' / p90 ' + fPct(p90, 2);
  }
  box.innerHTML = futHistSvg(vals, dates, { p10: p10, p50: p50, p90: p90, cur: cur });
}

var FH_GEO = null;   // 当前这张图的几何与数据，hover 时按它反查下标

/* 基差率曲线的纵轴是百分比、0 就是平水。这里没有复用分时图那套：
   那个函数的语义是「相对某个基准的涨跌幅」，标题文案、右侧价格标牌都不适用，
   硬套会把「较本时段开盘」这种话印在基差图上。 */
function futHistSvg(vals, dates, st){
  /* 宽度跟容器走。原来写死 880 再 width:100%，手机上（约 350px）会被等比缩到
     2/5，字和点糊成一团、图形只占中间一小块。现在按实际像素 1:1 出图，
     窄屏的区别只是点更密。 */
  var host = document.getElementById('futHistChart');
  var W = Math.max(300, Math.round((host && host.clientWidth) || 880));
  var H = 190, ml = 46, mr = 12, mt = 12, mb = 20;
  var n = vals.length;
  var mn = Infinity, mx = -Infinity, i;
  for (i = 0; i < n; i++){
    if (vals[i] == null || !isFinite(vals[i])) continue;
    if (vals[i] < mn) mn = vals[i];
    if (vals[i] > mx) mx = vals[i];
  }
  if (!isFinite(mn)) return '<div class="empty">没有有效数据</div>';
  if (st.p90 != null) mx = Math.max(mx, st.p90);
  if (st.p10 != null) mn = Math.min(mn, st.p10);
  var padV = (mx - mn) * 0.12 || 0.2;
  var lo = mn - padV, hi = mx + padV;
  var xOf = function(idx){ return ml + (n <= 1 ? 0 : idx / (n - 1)) * (W - ml - mr); };
  var yOf = function(v){ return mt + (1 - (v - lo) / (hi - lo)) * (H - mt - mb); };

  var d = '', open = false, lastX = 0, lastY = 0;
  for (i = 0; i < n; i++){
    var v = vals[i];
    if (v == null || !isFinite(v)){ open = false; continue; }
    var x = xOf(i), y = yOf(v);
    d += (open ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
    open = true; lastX = x; lastY = y;
  }

  var y0 = yOf(0);
  var g = '<svg class="fh" viewBox="0 0 ' + W + ' ' + H + '" width="100%" height="' + H + '" xmlns="http://www.w3.org/2000/svg">';
  // 0 轴：基差率过 0 就是平水，这条线是整张图的分界
  if (y0 > mt && y0 < H - mb){
    g += '<line x1="' + ml + '" y1="' + y0.toFixed(1) + '" x2="' + (W - mr) + '" y2="' + y0.toFixed(1)
      + '" stroke="var(--line)" stroke-width="1"/>';
    g += '<text x="' + (ml - 6) + '" y="' + (y0 + 4).toFixed(1) + '" font-size="10" fill="var(--txt3)" text-anchor="end">0</text>';
  }
  // p10 / p90 虚线：贴水是不是极端，看的是「现在离这对线有多远」
  var bands = [[st.p90, '#f0b6b6'], [st.p10, '#b6dcc9']];
  for (i = 0; i < bands.length; i++){
    if (bands[i][0] == null) continue;
    var by = yOf(bands[i][0]);
    if (by < mt || by > H - mb) continue;
    g += '<line x1="' + ml + '" y1="' + by.toFixed(1) + '" x2="' + (W - mr) + '" y2="' + by.toFixed(1)
      + '" stroke="' + bands[i][1] + '" stroke-width="1" stroke-dasharray="4 4"/>';
    // 窄屏不印 p10/p90 的数字：350px 宽里这两串会把线盖住，副标题里本来就有
    if (W >= 520){
      g += '<text x="' + (W - mr - 2) + '" y="' + (by - 3).toFixed(1) + '" font-size="10" fill="var(--txt3)" text-anchor="end">'
        + (i === 0 ? 'p90 ' : 'p10 ') + (+bands[i][0]).toFixed(2) + '%</text>';
    }
  }
  g += '<path d="' + d + '" fill="none" stroke="#2563eb" stroke-width="1.4" stroke-linejoin="round"/>';
  g += '<circle cx="' + lastX.toFixed(1) + '" cy="' + lastY.toFixed(1) + '" r="2.8" fill="#2563eb"/>';
  g += '<text x="' + ml + '" y="' + (H - 5) + '" font-size="10" fill="var(--txt3)">' + esc(String(dates[0] || '').slice(2)) + '</text>';
  g += '<text x="' + (W - mr) + '" y="' + (H - 5) + '" font-size="10" fill="var(--txt3)" text-anchor="end">' + esc(String(dates[n - 1] || '').slice(2)) + '</text>';
  g += '<text x="' + (ml - 6) + '" y="' + (yOf(hi) + 10).toFixed(1) + '" font-size="10" fill="var(--txt2)" text-anchor="end">' + hi.toFixed(2) + '%</text>';
  g += '<text x="' + (ml - 6) + '" y="' + (yOf(lo) - 2).toFixed(1) + '" font-size="10" fill="var(--txt2)" text-anchor="end">' + lo.toFixed(2) + '%</text>';
  /* 悬停层：250 个点铺在 880 宽的折线上，相邻两天只差 3.5px——折线只有形状，
     具体哪天多少必须能读出来。竖线 + 圆点 + 一个小气泡，全部走 SVG 坐标，
     由 pointermove 反算下标。pointer-events:none，别挡住命中区。 */
  g += '<g class="fh-hov" style="display:none;pointer-events:none">'
    + '<line class="fh-ln" y1="' + mt + '" y2="' + (H - mb) + '" stroke="#9aa4b2" stroke-width="1" stroke-dasharray="3 3"/>'
    + '<circle class="fh-dot" r="3.4" fill="#2563eb" stroke="#fff" stroke-width="1.5"/>'
    + '<g class="fh-tip"><rect class="fh-bg" rx="4" width="94" height="34" fill="#15181d" opacity="0.9"/>'
    + '<text class="fh-d" font-size="10" fill="#cbd5e1"></text>'
    + '<text class="fh-v" font-size="11" font-weight="600" fill="#fff"></text></g></g>';
  g += '</svg>';
  FH_GEO = { vals: vals, dates: dates, n: n, ml: ml, mr: mr, W: W, H: H, mt: mt, mb: mb, lo: lo, hi: hi };
  return g;
}

/* 把 client 坐标换成 viewBox 坐标：图宽是 100% 自适应，用像素算会随窗口漂。
   getScreenCTM 把缩放和 padding 一起吃掉，比手算比例稳。 */
function futHoverAt(e){
  var geo = FH_GEO;
  var box = document.getElementById('futHistChart');
  var svg = box && box.querySelector('svg.fh');
  if (!geo || !svg) return;
  var ctm = svg.getScreenCTM();
  if (!ctm) return;
  var pt = svg.createSVGPoint();
  pt.x = e.clientX; pt.y = e.clientY;
  var vx = pt.matrixTransform(ctm.inverse()).x;
  var span = geo.W - geo.ml - geo.mr;
  var idx = Math.round((vx - geo.ml) / span * (geo.n - 1));
  if (idx < 0) idx = 0;
  if (idx > geo.n - 1) idx = geo.n - 1;
  // 缺口附近往两边各找 5 个点：停在没有数据的那天上时，提示不该整个消失
  var at = idx, step = 1;
  while ((geo.vals[at] == null || !isFinite(geo.vals[at])) && step <= 5){
    if (idx - step >= 0 && geo.vals[idx - step] != null && isFinite(geo.vals[idx - step])){ at = idx - step; break; }
    if (idx + step < geo.n && geo.vals[idx + step] != null && isFinite(geo.vals[idx + step])){ at = idx + step; break; }
    step++;
  }
  var val = geo.vals[at];
  if (val == null || !isFinite(val)){ futHoverOff(); return; }

  var px = geo.ml + (geo.n <= 1 ? 0 : at / (geo.n - 1)) * span;
  var py = geo.mt + (1 - (val - geo.lo) / (geo.hi - geo.lo)) * (geo.H - geo.mt - geo.mb);
  var ln = svg.querySelector('.fh-ln'), dot = svg.querySelector('.fh-dot');
  var layer = svg.querySelector('.fh-hov'), bg = svg.querySelector('.fh-bg');
  var td = svg.querySelector('.fh-d'), tv = svg.querySelector('.fh-v');
  ln.setAttribute('x1', px.toFixed(1)); ln.setAttribute('x2', px.toFixed(1));
  dot.setAttribute('cx', px.toFixed(1)); dot.setAttribute('cy', py.toFixed(1));
  td.textContent = String(geo.dates[at] || '').slice(5);
  tv.textContent = fPct(val, 3);
  var tw = 94, th = 34;
  var tx = px + 10, ty = py - th - 8;
  if (tx + tw > geo.W - 2) tx = px - tw - 10;      // 贴右边就翻到左侧
  if (ty < 2) ty = py + 10;                        // 贴顶就翻到下方
  if (tx < 2) tx = 2;
  bg.setAttribute('x', tx.toFixed(1)); bg.setAttribute('y', ty.toFixed(1));
  td.setAttribute('x', (tx + 8).toFixed(1)); td.setAttribute('y', (ty + 13).toFixed(1));
  tv.setAttribute('x', (tx + 8).toFixed(1)); tv.setAttribute('y', (ty + 28).toFixed(1));
  // 气泡底色是深色，用浅一档的红/绿，别拿 --up/--down 那两个（深色在白底上才够）
  tv.setAttribute('fill', val > 0 ? '#fca5a5' : (val < 0 ? '#86efac' : '#ffffff'));
  layer.style.display = '';
}

function futHoverOff(){
  var box = document.getElementById('futHistChart');
  var layer = box && box.querySelector('svg.fh .fh-hov');
  if (layer) layer.style.display = 'none';
}

function futInit(){
  var btn = document.getElementById('btnFut');
  if (btn) btn.onclick = function(){ FUT = null; FUT_TRIED = false; paintFear(); loadFut(); loadFutOpt('main'); if (FUTHIST) loadFutHist(); };
  var tabs = document.getElementById('futPosTabs');
  if (tabs) tabs.addEventListener('click', function(e){
    var t = e.target && e.target.closest ? e.target.closest('.mtab') : null;
    if (!t) return;
    FUT_TAB = t.getAttribute('data-p') || 'live';
    renderFutPos();
  });
  var ht = document.getElementById('futHistTabs');
  if (ht) ht.addEventListener('click', function(e){
    var t = e.target && e.target.closest ? e.target.closest('.mtab') : null;
    if (!t) return;
    var h = t.getAttribute('data-h'), m = t.getAttribute('data-m');
    if (h) FUT_HP = h;
    if (m) FUT_HM = m;
    renderFutHist();
  });
  // hover 绑在容器上而不是 svg 上：图表每次重绘都换一个 svg 节点，绑在图里会随 node 一起消失
  var hc = document.getElementById('futHistChart');
  if (hc && !hc.getAttribute('data-hover')){
    hc.setAttribute('data-hover', '1');
    hc.addEventListener('pointermove', futHoverAt);
    hc.addEventListener('pointerdown', futHoverAt);
    hc.addEventListener('pointerleave', futHoverOff);
    hc.addEventListener('pointercancel', futHoverOff);
    // 图宽是按容器像素算的，横竖屏切换/窗口拉伸后必须重画一次，否则点距和命中区错位
    var rz;
    window.addEventListener('resize', function(){
      if (!FUTHIST || !FUTHIST.ok) return;
      clearTimeout(rz);
      rz = setTimeout(renderFutHist, 180);
    });
  }
  loadFut();
  loadFutOpt('main');
  loadFutHist();
}

/* 锚点导航：点击平滑滚动；滚动时把视口上缘以下 120px 处的区块点亮。
   量出来的 --navH 同时供区块 scroll-margin-top 和表格表头 sticky 用，
   窗口尺寸变化（转屏、缩放）时重算。 */
var NAV_SECS = ['onCard', 'sentiSec', 'secSec', 'watchSec', 'spdSec', 'futSec', 'rankSec'];   // 按文档顺序
function navMeasure(){
  var nav = document.getElementById('secNav');
  if (nav) document.documentElement.style.setProperty('--navH', (nav.offsetHeight + 8) + 'px');
}
function navScrollTo(id){
  var el = document.getElementById(id);
  if (!el) return;
  var nav = document.getElementById('secNav');
  var navH = nav ? nav.offsetHeight + 8 : 42;
  var y = el.getBoundingClientRect().top + window.pageYOffset - navH;
  /* 平滑滚动要三五百毫秒，途中「急涨急跌」几秒一刷、行数在变，落点会被推移。
     原来每 150ms 就 scrollTo(auto) 校正一次——每次都会把正在跑的平滑动画打断重来，
     连打断六次，看起来就是一顿一顿地蹭过去。现在只在滚动真正停下之后校一次，
     而且中途用户一动滚轮/触摸就放弃校正，不跟人抢。 */
  var fixed = false, fixT = 0;
  function end(){
    if (fixed) return;
    fixed = true;
    if (fixT) clearTimeout(fixT);
    window.removeEventListener('scrollend', end);
    window.removeEventListener('wheel', cancel);
    window.removeEventListener('pointerdown', cancel);
    if (cancel.done) return;
    var dy = el.getBoundingClientRect().top - navH;
    if (Math.abs(dy) > 2) window.scrollTo({ top: window.pageYOffset + dy, behavior: 'auto' });
    /* 落定之后下面那些区块才开始真正渲染，布局还会再挪几像素，补一次 */
    setTimeout(function(){
      if (cancel.done) return;
      var d2 = el.getBoundingClientRect().top - navH;
      if (Math.abs(d2) > 2) window.scrollTo({ top: window.pageYOffset + d2, behavior: 'auto' });
    }, 180);
  }
  function cancel(){ cancel.done = true; end(); }
  window.addEventListener('scrollend', end, { once: true });
  window.addEventListener('wheel', cancel, { passive: true });
  window.addEventListener('pointerdown', cancel, { passive: true });
  window.scrollTo({ top: y, behavior: 'smooth' });
  fixT = setTimeout(end, 900);
}
function navActive(){
  var nav = document.getElementById('secNav');
  if (!nav) return;
  // 取「视口线以上、离它最近的区块」当前高亮——不能用数组顺序挑最后一个：
  // 数组顺序一旦和文档顺序不一致（区块挪过位置），上面两个区块同时越线时
  // 就会点亮错的那一个（实测：滚到急涨急跌，板块地图却亮着）。
  var cur = '', best = -Infinity;
  for (var i = 0; i < NAV_SECS.length; i++){
    var el = document.getElementById(NAV_SECS[i]);
    if (!el || !el.offsetHeight) continue;      // 隐藏的（如隔夜卡还没数据）跳过
    var t = el.getBoundingClientRect().top;
    if (t <= 120 && t > best){ best = t; cur = NAV_SECS[i]; }
  }
  var as = nav.querySelectorAll('a');
  for (i = 0; i < as.length; i++) as[i].classList.toggle('on', as[i].getAttribute('data-t') === cur);
}
/* 窄屏横滑表的收尾工作：标 .hs、量第一列宽度、插提示条。
   为什么要逐个量：冻结列的第二列 left 偏移得等于第一列实宽，而「代码」(510300)
   和「合约」(IF2611) 差着十几像素，写死一个值总有一边对不齐。
   触发的三种时机都要覆盖：首屏、表格内容重绘（数字每 5 秒在变、行数也会变）、
   窗口尺寸变化。前两者用 MutationObserver 盯每张表，比在每个渲染函数里塞一行
   可靠——渲染入口有七八个，漏一个就有一张表不带锚点。 */
function markHS(){
  var narrow = window.matchMedia('(max-width:820px)').matches;
  var ts = document.querySelectorAll('.tbl');
  for (var i = 0; i < ts.length; i++){
    var t = ts[i];
    var over = narrow && t.scrollWidth > t.clientWidth + 1;
    // 冻结只给真的滑得远的表。原先卡在 9 列，加了 Δ基差率之后期指表变 8 列、
    // 手机要滑 148px，滑过去就只剩数字认不出合约，所以门槛降到 8。
    // 期权表 6 列、滑 60 来像素就到头，仍然不冻——冻「合约+现价」等于白占半屏。
    var ncol = t.querySelector('thead th') ? t.querySelectorAll('thead th').length : 0;
    if (over && ncol >= 8){
      var th = t.querySelector('thead th');
      if (th) t.style.setProperty('--w1', th.offsetWidth + 'px');
      t.classList.add('hs');
    } else {
      t.classList.remove('hs');
    }
    var next = t.nextElementSibling;
    var hasTip = !!(next && next.classList && next.classList.contains('hstip'));
    if (over && !hasTip){
      // 放表格下方而不是上方：吸顶导航 42px，滚到表格时上方的提示正好被它压住
      t.insertAdjacentHTML('afterend', '<div class="hstip">← 左右滑动看全部列 →</div>');
    } else if (!over && hasTip){
      next.parentNode.removeChild(next);
    }
  }
}
(function watchHS(){
  var tm = 0;
  function bump(){ if (tm) return; tm = setTimeout(function(){ tm = 0; markHS(); }, 80); }
  var ts = document.querySelectorAll('.tbl');
  for (var i = 0; i < ts.length; i++){
    if (window.MutationObserver) new MutationObserver(bump).observe(ts[i], { childList: true, subtree: true, characterData: true });
    (function(t){
      t.addEventListener('scroll', function(){
        if (t.scrollLeft > 2){ t.classList.add('shr'); }
        else t.classList.remove('shr');
      }, { passive: true });
    })(ts[i]);
  }
  window.addEventListener('resize', bump, { passive: true });
  window.addEventListener('orientationchange', bump, { passive: true });
  markHS();
})();

(function initNav(){
  var nav = document.getElementById('secNav');
  if (!nav) return;
  nav.addEventListener('click', function(e){
    var a = e.target && e.target.closest ? e.target.closest('a') : null;
    if (a) navScrollTo(a.getAttribute('data-t'));
  });
  var tm;
  window.addEventListener('scroll', function(){
    if (tm) return;
    tm = setTimeout(function(){ tm = null; navActive(); }, 120);
  }, { passive: true });
  window.addEventListener('resize', navMeasure);
  navMeasure();
  setTimeout(navMeasure, 800);                  // 字体/卡片就位后再量一次
})();

/* 视口外区块跳过渲染（CSS 里的 body.cvon）。
   先量后开：content-visibility 一旦生效，没渲染过的区块只能拿 720px 估高度，
   九个区块的误差累加起来有几千像素——滚动条会随滚动一路变长，点导航落点也会偏。
   所以这里在页面正常渲染的状态下把每个区块的真实高度量一遍，写成各自的
   contain-intrinsic-size，量完才挂 cvon。写进去的是测出来的像素值，
   不是让浏览器自己记——浏览器记的是「上次看到它时的高度」，首帧那次是残缺的。
   窗口宽度变了要重量——手机竖屏和桌面的区块高度完全是两回事。 */
(function cvSync(){
  var pn = location.pathname;
  if (pn === '/help' || pn === '/help/' || pn === '/h' || pn === '/h/'
    || pn === '/research' || pn === '/research/' || pn === '/r' || pn === '/r/'
    || pn === '/report' || pn === '/report/' || pn === '/rp' || pn === '/rp/') return;   // 说明页/因子页/日报页没有这九个区块
  var secs = document.querySelectorAll('.sec');
  if (!secs.length || !window.CSS || !CSS.supports('contain-intrinsic-size', 'auto 1px')) return;
  var tm = 0;
  function sync(){
    tm = 0;
    if (document.hidden) return;
    var on = document.body.classList.contains('cvon');
    if (on) document.body.classList.remove('cvon');        // 量之前必须先放出来
    var h = [];
    for (var i = 0; i < secs.length; i++) h.push(secs[i].offsetHeight);
    for (i = 0; i < secs.length; i++){
      secs[i].style.setProperty('contain-intrinsic-size', h[i] + 'px');
    }
    if (on) document.body.classList.add('cvon');
  }
  function later(){ if (tm) clearTimeout(tm); tm = setTimeout(sync, 260); }
  function start(){ sync(); document.body.classList.add('cvon'); }
  /* 首帧之后先开一次（这时首屏已经画出来了，剩下的区块按量到的高度跳过），
     2.5 秒后再重量一次——图表、榜单是分批填进来的，刚 load 完时高度还没定。 */
  requestAnimationFrame(function(){ requestAnimationFrame(start); });
  /* 榜单、衍生品是分批填进来的，2 秒时还没长到最终高度——那时量出来的数比实际小
     一截，页面滚到下面还会再涨一截，滚动条跟着变短。所以 3 秒、9 秒各重量一次，
     等数据都到位；之后的缓慢变化交给浏览器自己记（auto 关键字）。 */
  setTimeout(sync, 3000);
  setTimeout(sync, 9000);
  window.addEventListener('resize', later, { passive: true });
  window.addEventListener('orientationchange', later, { passive: true });
})();
clock(); setInterval(clock, 1000);
/* 恐贪指数的 250 天历史每天收盘后才会换一份；5 分钟拉一次就够，盘后管线
   追平当天数据时页面不用整页刷新也能跟上。 */
setInterval(function(){ if (!document.hidden) loadFear(); }, 300000);

renderTrigCount();
loadOvernight();
/* 60 秒，和板块地图、自选、衍生品同一档。原来这里是 10 分钟，本意是「美股收盘后
   一整天都不动」，可亚太那张卡跟它共用这份响应：日经、KOSPI、恒生在盘中每分钟
   都在跳，10 分钟才换一次，看着就是卡死了。后台标签页跳过，切回来立刻补一次。 */
setInterval(function(){ if (!document.hidden) loadOvernight(); }, 60000);
document.addEventListener('visibilitychange', function(){ if (!document.hidden) loadOvernight(); });

/* ---------- 市场日报（/report） ----------
   数据走 /api/report（Worker 透传仓库 reports/ 下的 JSON），页面只做展示：
   今日要点 + 四栏（大盘与风格 / 板块与情绪 / ETF 与基金 / 微盘择时）。
   数字口径与离线预览 build_report_html.py 一致；没写文字时显示底稿并标「文字待生成」。 */
var RP = { dates: [], cur: '', miss: {} };

function rpEsc(s){
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function rpFmt(v, nd){
  if (v == null || !isFinite(v)) return '—';
  var s = Number(v).toFixed(nd == null ? 0 : nd);
  var p = s.split('.');
  var a = p[0], neg = a.charAt(0) === '-';
  if (neg) a = a.slice(1);
  var r = '';
  while (a.length > 3){ r = ',' + a.slice(-3) + r; a = a.slice(0, -3); }
  r = a + r;
  if (neg) r = '-' + r;
  return r + (p.length > 1 ? '.' + p[1] : '');
}
function rpSgn(v, nd){
  if (v == null || !isFinite(v)) return '—';
  var n = Number(v);
  var s = (n > 0 ? '+' : '') + n.toFixed(nd == null ? 2 : nd) + '%';
  var c = n > 0 ? 'up' : (n < 0 ? 'down' : '');
  return '<span class="' + c + ' num">' + s + '</span>';
}
function rpChip(k, v){
  return '<span class="rp-chip"><b>' + rpEsc(k) + '</b><span>' + v + '</span></span>';
}
function rpNum(v, nd){
  if (v == null || !isFinite(v)) return '—';
  return Number(v).toFixed(nd == null ? 1 : nd);
}
function rpSigned(v, nd){
  if (v == null || !isFinite(v)) return '—';
  var n = Number(v);
  return (n > 0 ? '+' : '') + n.toFixed(nd == null ? 1 : nd);
}

function rpErr(msg){
  var b = document.getElementById('rpBody');
  if (b) b.innerHTML = '<div class="rp-empty">' + rpEsc(msg) + '</div>';
}

function rpInit(){
  fetch('/api/report').then(function(r){ return r.json(); }).then(function(j){
    if (!j || !j.ok){ rpErr((j && j.error) || '读取失败'); return; }
    RP.dates = j.dates || [];
    (j.missing_text || []).forEach(function(x){ RP.miss[x] = 1; });
    var sel = document.getElementById('rpDate');
    if (!RP.dates.length){ rpErr('还没有日报：等第一个交易日 15:10 收盘后生成'); return; }
    if (sel){
      sel.innerHTML = RP.dates.map(function(d){
        return '<option value="' + d + '">' + d + (RP.miss[d] ? '（文字待生成）' : '') + '</option>';
      }).join('');
      sel.onchange = function(){ rpLoad(sel.value, true); };
    }
    var q = qs('d') || j.latest || RP.dates[0];
    if (RP.dates.indexOf(q) < 0) q = j.latest || RP.dates[0];
    if (sel) sel.value = q;
    var p = document.getElementById('rpPrev'), n = document.getElementById('rpNext');
    if (p) p.onclick = function(){ rpStep(1); };
    if (n) n.onclick = function(){ rpStep(-1); };
    rpLoad(q, false);
  }).catch(function(e){ rpErr('读取失败：' + e); });
}

function rpStep(k){
  var i = RP.dates.indexOf(RP.cur);
  if (i < 0) return;
  var ni = i + k;
  if (ni < 0 || ni >= RP.dates.length) return;
  var sel = document.getElementById('rpDate');
  if (sel) sel.value = RP.dates[ni];
  rpLoad(RP.dates[ni], true);
}

function rpLoad(d, push){
  RP.cur = d;
  if (push && history.replaceState) history.replaceState(null, '', '/report?d=' + d);
  var sub = document.getElementById('rpSub');
  if (sub) sub.textContent = '每日收盘生成 · ' + d;
  var body = document.getElementById('rpBody');
  if (body) body.innerHTML = '<div class="rp-empty">正在读取 ' + rpEsc(d) + ' …</div>';
  fetch('/api/report?date=' + encodeURIComponent(d))
    .then(function(r){ return r.json(); })
    .then(function(j){
      if (!j || !j.ok){ rpErr((j && j.error) || '读取失败'); return; }
      RP.j = j;
      rpPaint(j);
      var i = RP.dates.indexOf(d);
      var p = document.getElementById('rpPrev'), n = document.getElementById('rpNext');
      if (p) p.className = (i >= RP.dates.length - 1) ? 'off' : '';
      if (n) n.className = (i <= 0) ? 'off' : '';
    })
    .catch(function(e){ rpErr('读取失败：' + e); });
}

function rpPaint(j){
  var d = j.data || {}, m = d.market || {}, s = d.sectors || {}, e = d.etf || {}, h = d.microcap || {};
  var t = j.text || {}, secs = t.sections || {};
  var rv = s.review || null;
  var out = [];

  out.push('<div class="rp-hero"><h1>市场日报</h1>'
    + '<span class="d">' + rpEsc(j.date) + ' 周' + rpEsc(j.weekday || '') + '</span>'
    + '<span class="m">收盘后生成 ' + rpEsc(String(j.generated_at || '').slice(11, 16))
    + ' · 数据来自收盘快照</span></div>');

  var hl = t.headline || [];
  if (hl.length){
    out.push('<div class="rp-brief"><em>今日要点</em><ol>'
      + hl.map(function(x){ return '<li>' + rpEsc(x) + '</li>'; }).join('')
      + '</ol></div>');
  } else {
    out.push('<div class="rp-brief"><em>今日要点</em><div class="rpn">文字待生成：底稿数字已出，要点与栏目结论等次日早晨补写。</div></div>');
  }

  /* ---- 大盘与风格 ---- */
  var mc = (m.indices || []).map(function(x){
    return rpChip(x.name, rpFmt(x.close, 2) + ' ' + rpSgn(x.chg, 2));
  }).join('');
  if (m.up != null) mc += rpChip('涨 / 跌 / 平', m.up + ' / ' + m.down + ' / ' + (m.flat == null ? '—' : m.flat));
  if (m.amount != null) mc += rpChip('全 A 成交', rpFmt(m.amount / 1e8, 0) + ' 亿（前 ' + rpFmt(m.amount_prev, 0) + ' 亿）');
  if (m.style_spread != null) mc += rpChip('大小盘 19 日差', rpSgn(m.style_spread, 2) + ' / 5日均 ' + rpSgn(m.style_ma5, 2));
  out.push('<div class="rp-sec"><h2>大盘与风格</h2>'
    + (secs.market ? '<p>' + rpEsc(secs.market) + '</p>' : '')
    + '<div class="rp-chips">' + mc + '</div></div>');

  /* ---- 板块与情绪 ---- */
  var ph = '';
  if (rv){
    var sc = Number(rv.score) || 0;
    var pcl = sc < -1 ? 'no' : (sc <= 2 ? 'wait' : 'ok');
    ph = ' <span class="rp-pill ' + pcl + '">' + rpEsc(rv.phase) + '</span>';
  }
  var sc2 = [];
  if (rv){
    var pm = rv.prem || {};
    sc2.push(rpChip('情绪分', (rv.score > 0 ? '+' : '') + rv.score));
    sc2.push(rpChip('涨停 / 炸板 / 跌停', rv.n_zt + ' / ' + rv.n_zb + ' / ' + rv.n_dt));
    sc2.push(rpChip('炸板率', rpNum(rv.zb_rate, 1) + '%'));
    sc2.push(rpChip('最高连板', rv.max_lbc + ' 板'));
    sc2.push(rpChip('封成比中位', rpNum(rv.med_fcr, 2) + '（虚封 ' + Math.round(Number(rv.weak_rate) || 0) + '%）'));
    sc2.push(rpChip('昨涨停溢价', rpSigned(pm.mean, 2) + '%'));
    sc2.push(rpChip('红盘率 / 晋级率', Math.round(Number(pm.red_rate) || 0) + '% / ' + Math.round(Number(pm.advance_rate) || 0) + '%'));
  } else {
    if (s.zt != null) sc2.push(rpChip('涨停 / 炸板 / 跌停', s.zt + ' / ' + s.zb + ' / ' + s.dt));
    if (s.zt_max_board != null) sc2.push(rpChip('最高连板', s.zt_max_board + ' 板'));
    if (s.seal_rate != null) sc2.push(rpChip('封板率', Math.round(Number(s.seal_rate) * 100) + '%'));
  }
  var secExtra = '';
  if (rv){
    var th = (rv.themes || []).map(function(x){
      return '<span class="it"><b>' + rpEsc(x.name) + '</b> ' + x.n + ' 家<i>最高 ' + x.maxlbc + ' 板</i></span>';
    }).join('');
    var top = (s.top || []).slice(0, 3).map(function(x){ return rpEsc(x.name) + ' ' + rpSgn(x.pct, 2); }).join('、');
    var bot = (s.bottom || []).slice(0, 3).map(function(x){ return rpEsc(x.name) + ' ' + rpSgn(x.pct, 2); }).join('、');
    if (th || top || bot){
      secExtra = '<div class="rp-attn">'
        + (th ? '<div class="rp-ab"><em>题材主线（涨停家数）</em><div>' + th + '</div></div>' : '')
        + ((top || bot) ? '<div class="rp-ab"><em>行业涨跌（新浪行业口径）</em><div>'
            + (top ? '<span class="it"><b>领涨</b> ' + top + '</span>' : '')
            + (bot ? '<span class="it"><b>领跌</b> ' + bot + '</span>' : '')
            + '</div></div>' : '')
        + '</div>';
    }
  }
  out.push('<div class="rp-sec"><h2>板块与情绪' + ph + '</h2>'
    + (secs.sectors ? '<p>' + rpEsc(secs.sectors) + '</p>' : '')
    + (sc2.length ? '<div class="rp-chips">' + sc2.join('') + '</div>' : '')
    + secExtra + '</div>');

  /* ---- ETF 与基金 ---- */
  var b = e.breadth || {}, pool = e.pool || {}, ev = e.events || {}, v = e.valuation || {};
  var g = e.groups || {}, flow = e.flow || {};
  var ec = [];
  if (e.n != null) ec.push(rpChip('权益 ETF', rpFmt(e.n, 0) + ' 只'));
  if (b.up != null) ec.push(rpChip('涨 / 跌', b.up + ' / ' + b.down));
  if (b.median != null) ec.push(rpChip('中位涨跌', rpSgn(b.median, 2)));
  if (e.equity_amount != null) ec.push(rpChip('权益成交', rpFmt(e.equity_amount / 1e8, 0) + ' 亿'));
  if (pool.n){
    ec.push(rpChip('位置中位', pool.median + '（0=新低）'));
    ec.push(rpChip('低位 <20 / 高位 >80', pool.low + ' / ' + pool.high));
    ec.push(rpChip('一年新高 / 新低', pool.hi250 + ' / ' + pool.lo250));
    ec.push(rpChip('放量 ≥1.3x', pool.vr13 + ' 只'));
  }
  var blocks = [];
  if (pool.n){
    blocks.push('<div class="rp-ab"><em>位置诊断 · 代表池 ' + pool.n + ' 只（基线 ' + rpEsc(pool.date) + '）</em><div>'
      + '<span class="it">中位位置 <b>' + pool.median + '</b>（0=新低）· 低位&lt;20 ' + pool.low + ' / 高位&gt;80 ' + pool.high + '</span>'
      + '<span class="it">一年新高 ' + pool.hi250 + ' / 新低 ' + pool.lo250 + ' ｜ 20日新高 ' + pool.hi20 + ' / 新低 ' + pool.lo20 + '</span>'
      + '<span class="it">站上MA20 ' + pool.ma20_above + '（刚上 ' + pool.ma20_up + ' / 刚破 ' + pool.ma20_dn + '）· 连阳3+ ' + pool.streak_up + ' / 连阴3+ ' + pool.streak_dn + '</span>'
      + '</div></div>');
  }
  if (ev.volume && ev.volume.length){
    blocks.push('<div class="rp-ab"><em>今日异动 · 放量（成交 ÷ 20 日均额，≥1.3x，成交≥1亿）</em><div>'
      + ev.volume.map(function(x){
          return '<span class="it"><b>' + rpEsc(x.name) + '</b> ' + rpSgn(x.chg, 2) + '<i>' + rpNum(x.vr, 2) + 'x · ' + rpNum(x.amount / 1e8, 1) + '亿</i></span>';
        }).join('')
      + '</div></div>');
  }
  if ((ev.hi20 && ev.hi20.length) || (ev.lo250 && ev.lo250.length) || (ev.ma20_dn && ev.ma20_dn.length)){
    var hh = (ev.hi20 || []).slice(0, 4).map(function(x){
      return '<b>' + rpEsc(x.name) + '</b> ' + rpSgn(x.chg, 2) + '<i>' + (x.pos == null ? '' : Math.round(x.pos)) + '</i>';
    }).join('、');
    var ll = (ev.lo250 || []).slice(0, 3).map(function(x){ return '<b>' + rpEsc(x.name) + '</b> ' + rpSgn(x.chg, 2); }).join('、');
    var md = (ev.ma20_dn || []).slice(0, 3).map(function(x){
      return '<b>' + rpEsc(x.name) + '</b> ' + rpSgn(x.chg, 2) + '<i>' + Math.round(Number(x.amount) / 1e8) + '亿</i>';
    }).join('、');
    blocks.push('<div class="rp-ab"><em>今日异动 · 突破 / 破位（括号内为位置）</em><div>'
      + (hh ? '<span class="it"><b>20日新高</b> ' + hh + '</span>' : '')
      + (ll ? '<span class="it"><b>一年新低</b> ' + ll + '</span>' : '')
      + (md ? '<span class="it"><b>刚跌破MA20</b> ' + md + '</span>' : '')
      + '</div></div>');
  }
  if (v.low || v.high){
    var vlo = (v.low || []).slice(0, 4).map(function(x){ return '<b>' + rpEsc(x.name) + '</b><i>' + rpNum(x.p5, 1) + '%</i>'; }).join('、');
    var vhi = (v.high || []).slice(0, 4).map(function(x){ return '<b>' + rpEsc(x.name) + '</b><i>' + rpNum(x.p5, 0) + '%</i>'; }).join('、');
    blocks.push('<div class="rp-ab"><em>估值分位（关联指数 5 年 PE 分位，' + rpEsc(v.date || '') + '）</em><div>'
      + (vlo ? '<span class="it"><b>低分位 ' + v.low_n + ' 只</b> ' + vlo + '</span>' : '')
      + (vhi ? '<span class="it"><b>高分位 ' + v.high_n + ' 只</b> ' + vhi + '</span>' : '')
      + '</div></div>');
  }
  var eAtt = blocks.length ? '<div class="rp-attn">' + blocks.join('') + '</div>' : '';

  var gHtml = '';
  if ((g.top && g.top.length) || (g.bottom && g.bottom.length)){
    var trs = '';
    (g.top || []).slice(0, 5).forEach(function(x){
      trs += '<tr><td>' + rpEsc(x.name) + '</td><td class="r">' + rpSgn(x.chg, 2) + '</td><td class="r">' + rpNum(x.amt, 1) + '</td><td class="r">' + x.n + '</td></tr>';
    });
    (g.bottom || []).slice(0, 5).forEach(function(x){
      trs += '<tr><td>' + rpEsc(x.name) + '</td><td class="r">' + rpSgn(x.chg, 2) + '</td><td class="r">' + rpNum(x.amt, 1) + '</td><td class="r">' + x.n + '</td></tr>';
    });
    gHtml = '<table class="rp-tbl"><tr><th>赛道（板块地图口径，同指数去重）</th><th class="r">成交额加权涨跌</th><th class="r">成交(亿)</th><th class="r">只数</th></tr>' + trs + '</table>';
  }

  var fHtml = '';
  function rpFlow(arr){
    return (arr || []).map(function(x){
      var net = Number(x.net) || 0;
      var s5 = x.net5 == null ? '' : '<i>5日 ' + rpSigned(x.net5, 1) + '</i>';
      return '<span class="it"><b>' + rpEsc(x.name) + '</b> <span class="' + (net > 0 ? 'up' : 'down') + ' num">' + rpSigned(net, 1) + '亿</span>' + s5 + '</span>';
    }).join('');
  }
  if (flow.in || flow.out){
    fHtml = '<div class="rp-attn">'
      + '<div class="rp-ab"><em>份额净申购 · ' + rpEsc(flow.date || 'T-1') + '（T-1）</em><div>' + rpFlow(flow.in) + '</div></div>'
      + '<div class="rp-ab"><em>份额净赎回 · ' + rpEsc(flow.date || 'T-1') + '（T-1）</em><div>' + rpFlow(flow.out) + '</div></div>'
      + '</div>';
  }
  out.push('<div class="rp-sec"><h2>ETF 与基金</h2>'
    + (secs.etf ? '<p>' + rpEsc(secs.etf) + '</p>' : '')
    + (ec.length ? '<div class="rp-chips">' + ec.join('') + '</div>' : '')
    + eAtt + gHtml + fHtml + '</div>');

  /* ---- 微盘择时 ---- */
  var hf = h.conditions || {}, ov = hf.oversold || {}, fd = hf.funds || {}, cf = hf.confirm || {}, cr = hf.crisis || {};
  var stc = h.status_code === 'long' ? 'ok' : (h.status_code === 'locked_top' ? 'wait' : 'no');
  var stPill = '<span class="rp-pill ' + stc + '">' + rpEsc(h.status || '—') + '</span>';
  var condRows = '';
  function rpCrow(layer, cur, th, ok){
    return '<tr><td><b>' + layer + '</b></td><td>' + cur + '</td><td>' + th + '</td><td>'
      + '<span class="rp-pill ' + (ok ? 'ok' : 'no') + '">' + (ok ? '满足' : '未满足') + '</span></td></tr>';
  }
  var trendRow = '';
  if (h.ma15 != null){
    var dist = Number(h.dist_ma15) * 100;
    trendRow = '<tr><td><b>趋势锚</b>（MA15）</td><td>收 ' + rpFmt(h.index && h.index.close, 0) + '，MA15 ' + rpFmt(h.ma15, 0)
      + '，' + (dist < 0 ? '低 ' : '高 ') + Math.abs(dist).toFixed(1) + '%</td><td>收盘 &gt; MA15 才持有</td><td>'
      + '<span class="rp-pill ' + (h.status_code === 'long' ? 'ok' : 'no') + '">' + (h.status_code === 'long' ? '站上' : '未站上') + '</span></td></tr>';
  }
  if (h.conditions){
    condRows += rpCrow('普通底部·超跌',
      'dd60 ' + rpNum(Number(ov.dd60) * 100, 1) + '% · MA20 偏离 ' + rpNum(Number(ov.dev20) * 100, 1) + '% · RSI7 ' + rpNum(ov.rsi7, 1),
      'dd60&lt;-10%、偏离&lt;-3%、RSI7≤45（10日记忆）', !!ov.ok);
    condRows += rpCrow('普通底部·资金',
      '广度两日均 ' + rpNum(Number(fd.fb_2d) * 100, 1) + '% · 改善 ' + rpNum(Number(fd.fb_imp) * 100, 1) + '% · 净流入率两日均 ' + rpNum(Number(fd.mnr_2d) * 100, 1) + '%',
      '≥55% · ≥+5% · &gt;0', !!fd.ok);
    condRows += rpCrow('普通底部·价格确认',
      '收盘 ' + rpFmt(h.index && h.index.close, 0) + '，前 ' + h.confirm_n + ' 日高 ' + rpFmt(cf.level, 0) + '（差 ' + rpSigned(Number(cf.need) * 100, 1) + '%）',
      '收盘 &gt; 前 ' + h.confirm_n + ' 日最高（' + (h.confirm_n === 3 ? '小盘占优' : '大盘占优') + '）', !!cf.ok);
    condRows += rpCrow('危机型底部',
      'dd60 ' + rpNum(Number(ov.dd60) * 100, 1) + '% · 偏离 ' + rpNum(Number(ov.dev20) * 100, 1) + '% · 当日 ' + rpSigned(Number(cr.ret) * 100, 2) + '%',
      'dd60≤-35%（约 ' + rpNum(Number(cr.dd_level) / 1e4, 1) + ' 万）· 偏离≤-20%（约 ' + rpNum(Number(cr.dev_level) / 1e4, 1) + ' 万）· 当日≥+5%', !!cr.ok);
  }
  var lv = '';
  if (h.ma15 != null){
    lv = '<div class="rp-lv">'
      + '<div class="lv"><em>MA15 趋势线</em><b>' + rpFmt(h.ma15, 0) + '</b><i>现价下方 ' + Math.abs(Number(h.dist_ma15) * 100).toFixed(1) + '%</i></div>'
      + '<div class="lv"><em>底部确认位（前' + h.confirm_n + '日高）</em><b>' + rpFmt(cf.level, 0) + '</b><i>还需 ' + rpSigned(Number(cf.need) * 100, 1) + '%</i></div>'
      + '<div class="lv"><em>危机型参考位</em><b>' + rpNum(Number(cr.dd_level) / 1e4, 1) + ' 万</b><i>dd60/偏离双门槛约 42 万</i></div>'
      + '<div class="lv"><em>顶部锁定</em><b>' + rpEsc((h.lock || {}).until || '—') + '</b><i>锁定期满 ' + rpEsc((h.lock || {}).reeval || '—') + ' 再评估（剩 ' + ((h.lock || {}).left == null ? '—' : h.lock.left) + ' 日）</i></div>'
      + '</div>';
  }
  out.push('<div class="rp-sec"><h2>微盘择时 ' + stPill + '</h2>'
    + '<div class="rp-status"><span class="big">' + rpFmt(h.index && h.index.close, 0) + '</span>'
    + '<span>' + rpSgn(Number(h.index && h.index.ret) * 100, 2) + '</span>'
    + '<span style="font-size:var(--fs-xs);color:var(--txt3)">万得微盘股指数 8841431.WI · 自编 400 ' + rpSgn(Number(h.eq_ret) * 100, 2) + '</span></div>'
    + (secs.microcap ? '<p>' + rpEsc(secs.microcap) + '</p>' : '')
    + (condRows ? '<table class="rp-tbl"><tr><th style="width:20%">层级</th><th style="width:32%">当前</th><th style="width:32%">阈值</th><th>判定</th></tr>' + trendRow + condRows + '</table>' : '')
    + lv + '</div>');

  out.push('<div class="rp-note">' + rpEsc(t.disclaimer || '复现口径见 factor_lab/wp_timing/METHODOLOGY.md。') + '</div>');
  out.push('<div class="rp-foot">ETF 看板 · 市场日报 · 仅作复盘记录，不构成投资建议</div>');

  var body = document.getElementById('rpBody');
  if (body) body.innerHTML = out.join('');
}

/* /research 走独立页面：同一个 HTML，只是把因子面板提到文档流里。
   URL 直接可分享，也不占一个弹窗的注意力。 */
var _pn = location.pathname;
var RS_MODE = (_pn === '/research' || _pn === '/research/' || _pn === '/r' || _pn === '/r/');
/* /help 也共用这份 HTML，但与 /research 走同一套独立页形态：hsmode 把 .wrap
   整个收起，#hsMask 以静态流铺开。说明页不发任何行情请求，接口全挂也不会白屏。 */
var HELP_MODE = (_pn === '/help' || _pn === '/help/' || _pn === '/h' || _pn === '/h/');
var RP_MODE = (_pn === '/report' || _pn === '/report/' || _pn === '/rp' || _pn === '/rp/');

if (HELP_MODE){
  document.body.classList.add('hsmode');
  document.title = '使用说明 · ETF 全市场';
} else if (RS_MODE){
  document.body.classList.add('rsmode');
  document.title = '因子研究 · ETF 全市场';
  renderRs();
  document.getElementById('rsMask').classList.add('on');
  pullResearch();
} else if (RP_MODE){
  document.body.classList.add('rpmode');
  document.title = '市场日报 · ETF 全市场';
  rpInit();
} else {
  pullWatch();
  loadShares();          // 与全量行情并行：它是独立接口，别等 loadFull 回来
  // 全 A 快照和全量行情并行：它只要 0.5 秒。先把板块地图头部骨架搭上，
  // 内联基线最后一天的成交额立刻能画出来，接口回来再换成实时值。
  var _sh0 = document.getElementById('secHead');
  if (_sh0) _sh0.innerHTML = secHeadAmtHtml();
  paintAamt();                  // 先用内联基线的最后一天顶上，接口回来再换实时值
  loadMktSnap();
  loadSenti();                  // 与上面并行：两张卡片各走各的接口，互不等待
  loadFear();                   // 恐贪指数的 250 天历史（静态文件），与上面并行
  futInit();                    // 期指这块不依赖全市场行情，先发出去
  loadFull().then(function(){
    renderCounts();
    diagInit();
    loadTXQuotes();
    schedule();
    deepLink();
  });
}

/* 深链：?panel=rs 直接打开因子研究，?panel=hist&code=510300 直接看某只 K 线。
   方便把结论发给别人，不用让对方自己找。 */
/* 取 query 参数。故意不用正则：这段代码整体在模板字符串里，
   源码里的 \\ 会被 Node 求值和 build.mjs 文本替换分别处理一次，
   两条路径结果不同（本地预览正常、线上报错）。用字符串切分绕开这个坑。 */
function qs(name){
  var parts = location.search.slice(1).split('&');
  for (var i = 0; i < parts.length; i++){
    var eq = parts[i].indexOf('=');
    if (eq > 0 && parts[i].slice(0, eq) === name) return parts[i].slice(eq + 1);
  }
  return '';
}

/* 副图选择支持深链：?sub=macd 直接打开就是 MACD，分享给别人不用再点一次 */
function applySub(k){
  if (!k) return;
  if (k !== 'macd' && !SUB_DEF[k]) return;
  H.sub = k;
  var kids = document.getElementById('hSubs').getElementsByTagName('b');
  for (var i = 0; i < kids.length; i++){
    kids[i].classList.toggle('on', kids[i].getAttribute('data-s') === k);
  }
}

/* 叠加层同理：?ov=boll 只看布林，?ov=ma,boll 两个都开 */
function applyOv(v){
  if (!v) return;
  var ks = v.split(',');
  H.ov.ma = false; H.ov.boll = false;
  for (var i = 0; i < ks.length; i++){
    if (ks[i] === 'ma' || ks[i] === 'boll') H.ov[ks[i]] = true;
  }
  var kids = document.getElementById('hOv').getElementsByTagName('b');
  for (var j = 0; j < kids.length; j++){
    kids[j].classList.toggle('on', !!H.ov[kids[j].getAttribute('data-o')]);
  }
}

function deepLink(){
  applySub(qs('sub'));
  applyOv(qs('ov'));
  var p = qs('panel');
  if (!p) return;
  if (p === 'rs') { location.replace('/research'); return; }
  if (p === 'hist'){
    var c = qs('code');
    if (c) setTimeout(function(){ openHist(c, c); }, 900);
  }
}
</script>
</body>
</html>`;
