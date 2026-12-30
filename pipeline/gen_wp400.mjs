/**
 * 自建「微盘 400」成分名单 → dist/wp400.json
 * ==========================================
 * 干什么：给盯盘页「亚太」行末尾那一格「微盘400」提供成分表。盘中涨跌由 Worker
 * 拿 /api/mkt 同一份全 A 快照，对名单内个股的涨跌幅等权平均现场合成——不新增
 * 任何上游请求。名单每天收盘后重算一次（市值排名会漂，名单边缘一天换几只）。
 *
 * 为什么自建：
 *   - 万得微盘股指数（8841431.WI）只有盘后日线（韭圈儿），没有盘中；
 *   - 东财微盘股概念（BK1158）的 push2 接口 2026-11-11 起对数据中心出口一律断连；
 *   - 新浪 hs_a 清单本身带每只票的总市值（mktcap，单位万元），取最小的 400 只即可。
 *
 * 口径：沪深 A 股（剔北交所）、剔 ST/*ST/退市整理、当日有成交（amount>0）、
 * 总市值最小的 400 只，等权。2026-12-23 实测候选 5024 只，前 400 只总市值
 * 8.2 亿 ~ 20.2 亿，等权当日 -3.78%（万得微盘同日 -3.6x%，差 0.1~0.2pct）。
 *
 * 产物（约 20 KB）：
 *   { v:1, d:'2026-12-23', n:400, c:[['sh688356','键凯科技',81931], ...] }
 *   c 每项 [代码, 简称, 总市值(万元)]，按市值升序。
 *
 * 用法：node pipeline/gen_wp400.mjs [--out dist/wp400.json] [--n 400]
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const argv = process.argv.slice(2);
const argOf = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const OUT = argOf('--out', 'dist/wp400.json');
const N = +argOf('--n', 400);

const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/124.0 Safari/537.36' };
const SINA_LIST = 'https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php'
  + '/Market_Center.getHQNodeData';
const sleep = (ms) => new Promise((s) => setTimeout(s, ms));

async function fetchPage(p) {
  const url = SINA_LIST + '?page=' + p + '&num=100&sort=symbol&asc=1&node=hs_a';
  let last;
  for (let k = 0; k < 3; k++) {
    try {
      const r = await fetch(url, {
        headers: { ...UA, Referer: 'https://finance.sina.com.cn/' },
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = JSON.parse(await r.text());
      if (!Array.isArray(j)) throw new Error('not array');
      return j;
    } catch (e) {
      last = e;
      await sleep(400 * (k + 1));
    }
  }
  throw last;
}

async function main() {
  /* 全 A 清单：和 gen_mkt_hist.mjs 同一个源。只取带市值的列，按页翻到空为止。 */
  const rows = [];
  const seen = new Set();
  for (let p = 1; p <= 70; p += 4) {
    const batch = [];
    for (let q = 0; q < 4 && p + q <= 70; q++) batch.push(fetchPage(p + q).catch(() => null));
    const pages = await Promise.all(batch);
    let empty = false;
    for (const arr of pages) {
      if (!Array.isArray(arr) || !arr.length) { empty = true; continue; }
      if (arr.length < 100) empty = true;
      for (const x of arr) {
        const s = String(x.symbol || '');
        if (!/^(sh|sz)\d{6}$/.test(s) || seen.has(s)) continue;
        seen.add(s);
        rows.push(x);
      }
    }
    if (empty) break;
  }
  // 正常 hs_a ≈ 5200+ 只；2026-12-30 凌晨新浪翻页被截断只给 4640 只，4000 的旧下限
  // 会放进残缺名单（挑出来的「最小 400 只」就漏掉丢页里的票）。5100 才拒，沿用旧版。
  if (rows.length < 5100) throw new Error('新浪清单只拿到 ' + rows.length + ' 只，不足 5100，拒绝生成');

  const cand = [];
  for (const x of rows) {
    const nm = String(x.name || '');
    if (/ST|退/.test(nm)) continue;          // ST / *ST / 退市整理
    const cap = +x.mktcap, amt = +x.amount;
    if (!(cap > 0) || !(amt > 0)) continue;   // 停牌或未上市：当日没成交
    cand.push([String(x.symbol), nm, cap]);
  }
  if (cand.length < N + 500) throw new Error('可用候选只有 ' + cand.length + ' 只，太少，拒绝生成');
  cand.sort((a, b) => a[2] - b[2]);
  const pick = cand.slice(0, N);

  const bj = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const out = { v: 1, d: bj, n: pick.length, c: pick.map(([s, n2, m]) => [s, n2, Math.round(m)]) };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(out));

  const caps = pick.map((x) => x[2]);
  console.log('微盘 ' + pick.length + ' 只  ' + pick[0][0] + ' ' + pick[0][1] + '（'
    + (pick[0][2] / 10000).toFixed(1) + ' 亿）~ ' + pick[pick.length - 1][0] + ' '
    + pick[pick.length - 1][1] + '（' + (pick[pick.length - 1][2] / 10000).toFixed(1) + ' 亿），中位 '
    + (caps[Math.floor(caps.length / 2)] / 10000).toFixed(1) + ' 亿 → ' + OUT);
}

main().catch((e) => {
  console.error('gen_wp400 失败：' + (e && e.stack || e));
  process.exit(1);
});
