/**
 * 回算「全 A 成交额分时累计」→ dist/mkt_intra.json
 * ==================================================
 * 干什么：给盯盘页的「A 股成交额」卡片提供**昨日同刻**的成交额累计，
 * 让盘中能说「较昨同刻 +x%」——拿 10:30 的 6,000 亿去比昨日全天 1.35 万亿
 * 算出来的 -55% 是时间没走完造成的，不是缩量。
 *
 * 数据源：新浪 1 分钟 K（CN_MarketDataService.getKLineData）
 *   sh000001 上证指数  每分钟 amount = 沪市全部成交额（元）
 *   sz399106 深证综指  每分钟 amount = 深市全部成交额（元）
 *   两者相加 ≈ 沪深全 A 个股成交额。2026-12-18 实测 13,466 亿，与 mkt_hist.a
 *   的 13,5xx 亿（新浪 hs_a 快照汇总，盘中卡片主数字同一口径）一致到 1% 内，
 *   且不含北交所——和卡片主数字口径一致。
 *
 * 为什么不用东财 trends2 / kline：Worker 与 Actions 出口都被东财拒过
 * （2026-12-09 起 trends2 对 Cloudflare 出口一律断连），新浪这条稳定，
 * 而且 1 分钟 K 一次返回 1023 根（覆盖约 4 个交易日），漏跑一天还能补回。
 *
 * 时间标签是「该分钟结束」：09:31 那根 = 09:30~09:31 的成交，15:00 那根 =
 * 14:57~15:00 的尾市（新浪这段没有 14:59 这根，实测 239 根/天）。
 * 只保留完整交易日（点数 ≥ 230 且最后一根是 1500），当天盘中那份不完整，
 * 等 16:35 主批次收盘后再算进去。
 *
 * 产物结构（单日约 2.5 KB，留最近 6 天约 15 KB）：
 *   { v:1, src, gen, days:[{ d:'2026-12-18', at:[931,…,1500], a:[累计亿元整数,…] }] }
 *
 * 用法：node pipeline/gen_mkt_intra.mjs [--out dist/mkt_intra.json] [--days 6]
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const argv = process.argv.slice(2);
const argOf = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const OUT = argOf('--out', 'dist/mkt_intra.json');
const KEEP = +argOf('--days', 6);

const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/124.0 Safari/537.36' };
const H = { ...UA, Referer: 'https://finance.sina.com.cn/' };
/* 沪深两市：沪市 = 上证指数（全部沪市股票），深市 = 深证综指（全部深市股票）。
   深证成指只含 500 只成分股，成交额会少一截，别拿它顶。 */
const SYMS = [['sh000001', 'sh'], ['sz399106', 'sz']];
const sleep = (ms) => new Promise((s) => setTimeout(s, ms));

async function fetchMin(sym) {
  const url = 'https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData'
    + '?symbol=' + sym + '&scale=1&ma=no&datalen=1023';
  let last = null;
  for (let k = 0; k < 3; k++) {
    try {
      const r = await fetch(url, { headers: H, signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (!Array.isArray(j) || !j.length) throw new Error('empty');
      return j;
    } catch (e) {
      last = e;
      await sleep(400 * (k + 1));
    }
  }
  throw last;
}

/* date → Map(hhmm → {sh, sz})，分钟金额单位元 */
const byDay = new Map();
for (const [sym, tag] of SYMS) {
  const arr = await fetchMin(sym);
  let n = 0;
  for (const x of arr) {
    const s = String(x.day || '');
    const d = s.slice(0, 10);
    const t = s.slice(11, 16).replace(':', '');
    const amt = +x.amount;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{4}$/.test(t) || !(amt >= 0)) continue;
    if (!byDay.has(d)) byDay.set(d, new Map());
    const m = byDay.get(d);
    let e = m.get(t);
    if (!e) { e = { sh: 0, sz: 0 }; m.set(t, e); }
    e[tag] += amt;
    n++;
  }
  console.log(`  ${sym}: ${arr.length} 根 → ${n} 条有效分钟 ${tag}`);
}

/* 逐日累计。至少 230 根且最后一根到 1500 才当成完整交易日——
   12-14 那种从 14:51 才开始的半天数据直接扔掉，否则「昨日同刻」会拿半天的量比。 */
const days = [];
for (const d of [...byDay.keys()].sort()) {
  const m = byDay.get(d);
  const ts = [...m.keys()].sort();
  if (ts.length < 230 || ts[ts.length - 1] !== '1500') continue;
  let csh = 0, csz = 0;
  const at = [], a = [];
  for (const t of ts) {
    const e = m.get(t);
    csh += e.sh; csz += e.sz;
    at.push(+t);
    a.push(Math.round((csh + csz) / 1e8));        // 累计亿元整数，与 mkt_hist.a 同单位
  }
  days.push({ d, at, a });
}

if (days.length < 2) {
  throw new Error('完整交易日不足 2 天（' + days.length + '），新浪分钟数据可能不完整');
}
const kept = days.slice(-KEEP);

/* 量级兜底：最近一个完整日全天成交额落在 5,000~30,000 亿（2026 年常态 1~2 万亿） */
const last = kept[kept.length - 1];
const full = last.a[last.a.length - 1];
if (!(full >= 5000 && full <= 30000)) {
  throw new Error(`全天成交额量级异常：${last.d} ${full} 亿`);
}

const payload = {
  v: 1,
  src: 'sina 1min: sh000001+sz399106',
  gen: new Date().toISOString(),
  days: kept,
};
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(payload));
console.log(`${OUT}  ${(JSON.stringify(payload).length / 1024).toFixed(1)} KB · `
  + `${kept.length} 天（${kept[0].d} → ${last.d}）· ${last.d} 全天 ${full} 亿`);
