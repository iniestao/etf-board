/**
 * 自编微盘 400 指数 —— 成分股 OHLC 抓取
 * =====================================
 * stocks.db 只有 close / close_adj / volume，画不出 K 线（缺 open/high/low）。
 * 这里复用 fetch_stocks.mjs 的新浪解码器，把成分并集（1,702 只）的完整 OHLC 抓下来。
 * 复权不在这里做：下游用 stocks.db 的 close_adj/close 因子逐日对齐。
 *
 * 输出 /tmp/wp_ohlc.ndjson，每行一只：
 *   {code, bars:[[date, open, high, low, close, volume], ...]}
 */
import fs from 'node:fs';
import decode from '../../data/sina_klc_decode.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
         + '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const HDR = { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn' };
const CONC = 8;
const LIST = process.argv[2] || new URL('./member_codes.txt', import.meta.url).pathname;
const OUT_FILE = process.argv[3] || '/tmp/wp_ohlc.ndjson';
const RETRY = 2;

const d2s = (d) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};

async function get(url, tries = RETRY + 1) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: HDR, signal: AbortSignal.timeout(20000) });
      if (r.ok) return await r.text();
      if (r.status === 404) return null;
    } catch (e) { /* 重试 */ }
    await new Promise((res) => setTimeout(res, 300 * (i + 1)));
  }
  return null;
}

const symOf = (c) => (c.startsWith('6') || c.startsWith('9') ? 'sh' : 'sz') + c;

async function one(code) {
  const t = await get(`https://finance.sina.com.cn/realstock/company/${symOf(code)}/hisdata_klc2/klc_kl.js`);
  if (!t || !t.includes('=')) return null;
  const b64 = t.split('=').slice(1).join('=').split(';')[0].replace(/"/g, '').trim();
  let arr;
  try { arr = decode(b64); } catch (e) { return null; }
  if (!Array.isArray(arr) || !arr.length) return null;
  const bars = arr
    .map((x) => [d2s(x.date), +x.open.toFixed(3), +x.high.toFixed(3), +x.low.toFixed(3),
                 +x.close.toFixed(3), Math.round(+(x.volume || 0))])
    .filter((b) => b[0] && b[4] > 0);
  return { code, bars };
}

async function main() {
  const list = fs.readFileSync(LIST, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
  console.log(`待抓 ${list.length} 只，并发 ${CONC}`);
  const out = fs.createWriteStream(OUT_FILE);
  let done = 0, ok = 0, fail = 0;
  const t0 = Date.now();
  const queue = [...list];
  async function worker() {
    while (queue.length) {
      const code = queue.shift();
      const r = await one(code);
      if (r && r.bars.length > 30) { out.write(JSON.stringify(r) + '\n'); ok++; }
      else { fail++; }
      done++;
      if (done % 200 === 0) {
        const el = (Date.now() - t0) / 1000;
        console.log(`  [${done}/${list.length}] ok=${ok} fail=${fail} ${el.toFixed(0)}s (${(done / el).toFixed(1)}/s)`);
      }
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  out.end();
  console.log(`完成：成功 ${ok}，失败 ${fail}，耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}
main();
