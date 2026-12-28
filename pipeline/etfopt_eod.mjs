/* ETF 期权「当日收盘快照」：每天收盘后从交易所行情抓一份，落盘存着。
 *
 * 为什么要有这个文件
 * ------------------
 * 上交所、深交所都**不发**逐合约的历史日行情——这一点 2026-11-24 逐个验过：
 *   · 上交所 yunhq.sse.com.cn 只给实时（date 参数被忽略，永远回当前时刻）；
 *   · 上交所 query.sse.com.cn 的 commonQuery 只有「按标的汇总」的每日统计
 *     （COMMON_SSE_ZQPZ_YSP_QQ_SJTJ_MRTJ_CX，有历史日期），试过的 8 个逐合约
 *     sqlId 全部 total=0；
 *   · 深交所报表系统只有 option_jycchztj（交易持仓汇总，无价格），
 *     ysplbrb 是合约清单，8 个疑似 catalogs 全空，行情 API 不响应。
 * 也就是说，已到期合约的收盘价在所有免费源上都「即焚」，事后无从补。
 *
 * 结论：不要指望「历史接口」，改成**每天收盘时自己存一份**。从今天起，
 * 每一天都是永久可查的；缺口只可能出现在本脚本上线之前的日期。
 *
 * 取价路径（都不碰东财 push2his，那个按出口 IP 限流）
 * --------------------------------------------------
 *   沪市 5 只：yunhq（交易所直连）——合约清单、收盘价、标的收盘价全在里面
 *   深市 4 只：深交所 ysplbrb（官方合约清单，含行权价与到期日）
 *             + 新浪 CON_OP 快照（转发的交易所行情，一条请求拿一档）
 *
 * 口径与 etfopt_backfill.mjs 的 one() 逐字一致：只取当月合约、ATM 附近 ≤5 档、
 * median(K + C − P)。dte 用「到期日 − 数据日期 + 1」，注意基准是**这条数据的
 * 日期**而不是脚本运行时刻：本脚本常在次日凌晨执行，抓到的其实是上一交易日的
 * 收盘价，用运行日期会让 dte 少一天。
 *
 * 用法：
 *   node pipeline/etfopt_eod.mjs           # 收盘后跑，写 dist/etfopt_eod.json
 *   node pipeline/etfopt_eod.mjs --dry     # 只打印，不写
 *   node pipeline/etfopt_eod.mjs --force   # 盘中强制跑（标 src 时带 intraday，仅供调试）
 */
import fs from 'fs';
import path from 'path';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36';
const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = process.env.ETFOPT_EOD_OUT || path.join(ROOT, 'dist', 'etfopt_eod.json');
const DRY = process.argv.includes('--dry');
const FORCE = process.argv.includes('--force');

const SSE = [
  ['510050', '50ETF'],
  ['510300', '300ETF'],
  ['510500', '500ETF'],
  ['588000', '科创50'],
  ['588080', '科创板50'],
];
const SZ = ['159901', '159915', '159919', '159922'];
const NAME = {
  510050: '50ETF', 510300: '300ETF', 510500: '500ETF', 588000: '科创50', 588080: '科创板50',
  159901: '深证100', 159915: '创业板', 159919: '深证300', 159922: '中证500',
};

/* 标的指数：同一指数的多个期权品种只留成交量最大的那一个
   （588000/588080 都跟科创50，510300/159919 都跟沪深300，510500/159922 都跟中证500）。 */
const UNDERLYING = {
  510050: '上证50', 510300: '沪深300', 510500: '中证500', 588000: '科创50', 588080: '科创50',
  159901: '深证100', 159915: '创业板', 159919: '沪深300', 159922: '中证500',
};

/* ---- ETF 期权 PCR 的入分口径（2026-12-24 定，12-25 补同指数去重） ----
 * 9 只的成交量与 pcr 每天都存，但将来做恐贪的「期权 PCR」分项时**只取流动性好的**：
 *   1) 同一标的指数的多个品种先去重，只留近 20 日「当月全档认购+认沽成交量」日均最大的
 *      （科创50 留 588000 弃 588080；沪深300 留 510300 弃 159919；中证500 留 510500 弃 159922）；
 *   2) 去重后按 20 日均量排序，取前 PCR_LIQ_TOP 只入分，其余只存不计分。
 * 理由是流动性差的品种量只有几万张（深证100 认沽一天 4 千多张，pcr 0.16 这种数
 * 没有参考价值），同指数的两个品种更不能重复计权。
 * 具体名单等历史攒够（60 天起做分位、250 天满样本入分）时按本函数算，不写死。 */
const PCR_LIQ_TOP = 5;
function pcrLiqRank(days, asof) {
  const ds = Object.keys(days).filter((d) => d <= asof).sort().slice(-20);
  const acc = new Map();
  for (const d of ds) {
    for (const [code, r] of Object.entries(days[d] || {})) {
      const v = (r.volC || 0) + (r.volP || 0);
      if (!v) continue;
      const a = acc.get(code) || { sum: 0, n: 0, last: 0 };
      a.sum += v; a.n++; a.last = d === asof ? v : a.last; acc.set(code, a);
    }
  }
  const all = [...acc.entries()].map(([code, a]) => ({
    code, name: NAME[code] || code, und: UNDERLYING[code] || code,
    avg: a.sum / a.n, today: a.last, days: a.n,
  })).sort((x, y) => y.avg - x.avg);
  /* 同指数只留量最大的：all 已按均量降序，第一个见到该指数的就是本组最佳 */
  const seen = new Set(), keep = [], dup = [];
  for (const x of all) {
    if (seen.has(x.und)) { dup.push({ ...x, by: keep.find((k) => k.und === x.und) }); continue; }
    seen.add(x.und); keep.push(x);
  }
  return { keep, dup };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bjNow = () => new Date(Date.now() + 8 * 3600e3);
const TODAY = bjNow().toISOString().slice(0, 10);

/* ---- 与 backfill 同一套小工具 ---- */
function median(a) {
  const s = a.slice().sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function atmWindow(pairs, S) {
  const byDist = pairs.slice().sort((a, b) => Math.abs(a.k - S) - Math.abs(b.k - S));
  for (const w of [0.03, 0.05, 0.08, 0.12]) {
    const near = byDist.filter((x) => S > 0 && Math.abs(x.k / S - 1) <= w).slice(0, 5);
    if (near.length >= 3) return near;
  }
  return byDist.slice(0, Math.min(3, byDist.length));
}
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
function fourthWed(y, m) {
  const dow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const firstWed = 1 + ((3 - dow + 7) % 7);
  return Date.UTC(y, m - 1, firstWed + 21);
}
function frontMonth(dstr) {
  const t = Date.parse(dstr + 'T00:00:00Z');
  const dt = new Date(t);
  const y = dt.getUTCFullYear(), m = dt.getUTCMonth() + 1;
  /* 到期日当天就归下月（严格小于）：那天合约已摘牌，快照该记下一个月的合约，
     否则与页面实时那条（worker 从当天起就切月）对不上。 */
  if (t < fourthWed(y, m)) return m;
  return m === 12 ? 1 : m + 1;
}

async function jget(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': UA, Referer: 'http://www.sse.com.cn/' },
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) {
      if (i === tries - 1) throw e;
      await sleep(600 * (i + 1));
    }
  }
  return null;
}

/* ---------------- 沪市：上交所 yunhq ---------------- */
const HQ = 'http://yunhq.sse.com.cn:32041';

async function sseOne(code, tag, wantMth, wantYm) {
  /* 合约清单按「标的_月份」拉，一条给全该月所有档位（含 C/P）。
     返回 [合约代码, 最新价, 前结价, 行权价, 成交量]。
     volume 是后加的（2026-12-24）：为了攒 ETF 期权的 pcr，盘前它是 null。 */
  const key = code + '_' + String(wantMth).padStart(2, '0');
  const j = await jget(HQ + '/v1/sho/list/tstyle/' + key
    + '?select=contractid,last,presetpx,exepx,volume&order=contractid%2Case', 3).catch(() => null);
  const rows = (j && j.list) || [];
  if (!rows.length) return { err: '该月无合约（可能已到期或月份不对）' };

  /* 只认当月：yunhq 按「月」索引，跨年时 01 月会被 12 月的键混进来，
     用合约 ID 里嵌的年月再筛一道。
     成交量按「当月全部行权价」合计（不是只要 ATM 那 5 档）——和股指期权的
     pcr 同口径（fut_daily 的 pcr 也是整月认沽量 ÷ 整月认购量）。 */
  const byK = new Map();
  let volC = 0, volP = 0, vOk = false;
  for (const [id, last, , exepx, vol] of rows) {
    /* 成交量要把 A 字头的「调整合约」也算进去（510050 因分红有 22 条 A 型，
       行权价是 2.603 这种非整档，仍在正常交易）；byK 只认 M 字头的标准合约，
       那是合成隐含分红用的，两套口径互不影响。 */
    const vm = /^(\d{6})([CP])(\d{4})[A-Z]/.exec(id);
    if (vm && +vm[3] === wantYm && vol != null && isFinite(+vol)) {
      vOk = true;
      if (vm[2] === 'C') volC += +vol; else volP += +vol;
    }
    const m = /^(\d{6})([CP])(\d{4})M/.exec(id);
    if (!m || +m[3] !== wantYm) continue;
    const k = +exepx, side = m[2];
    if (!(k > 0)) continue;
    if (!byK.has(k)) byK.set(k, {});
    byK.get(k)[side] = last;
  }

  const pj = await jget(HQ + '/v1/sh1/list/self/' + code
    + '?select=code,last,prev_close', 3).catch(() => null);
  const S = pj && pj.list && pj.list[0] ? +pj.list[0][1] : 0;
  if (!(S > 0)) return { err: '标的价取不到' };

  return { S, byK, rows, date: j.date, volC, volP, vOk };
}

/* ---------------- 深市：深交所清单 + 新浪快照 ---------------- */
async function szList() {
  /* ysplbrb：深交所股票期权合约清单。20 条/页（PAGESIZE 参数被忽略），
     36 页。这是官方清单，含行权价与到期日，不依赖任何第三方。 */
  const out = [];
  let pages = 1;
  for (let p = 1; p <= 40; p++) {
    const u = 'https://www.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON'
      + '&CATALOGID=ysplbrb&TABKEY=tab1&PAGENO=' + p + '&random=' + Math.random();
    let j = null;
    try {
      const r = await fetch(u, {
        headers: { 'User-Agent': UA, Referer: 'https://www.szse.cn/' },
        signal: AbortSignal.timeout(20000),
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      j = await r.json();
    } catch (e) {
      if (p === 1) throw e;
      console.log('    深交所清单第 ' + p + ' 页失败：' + e.message);
      break;
    }
    const blk = j && j[0];
    if (!blk || !blk.data) break;
    pages = blk.metadata.pagecount || 1;
    out.push(...blk.data);
    if (p >= pages) break;
    await sleep(80);
  }
  return out;
}

/* 深交所连不通时的候补清单。只借它拿「有哪些合约、行权价多少」，
   价格一律走新浪——东财的 kline 才是那个按 IP 限流的，slist 不是。
   2026-11-24 在 GitHub runner 上实测：szse.cn fetch failed（Azure 出口连不上），
   而本沙箱能连——所以两条路都要有，不能只留一条。
   2026-12-24 起顺带取 f5（成交量）/ f108（持仓量）：深市快照要攒 pcr，
   而深交所清单和新浪 CON_OP 都不带量。同一 secid 一次运行内可能被清单与
   成交量两处调用，缓存住结果，别发两遍。 */
const _emCache = new Map();
async function emChain(secid) {
  if (_emCache.has(secid)) return _emCache.get(secid);
  const out = [];
  for (const spt of [9, 10]) {
    const u = 'https://push2.eastmoney.com/api/qt/slist/get?spt=' + spt
      + '&fltt=2&invt=2&fields=f12,f13,f14,f161,f162,f5,f108&secid=' + secid + '&pn=1&pz=200&np=1&fid=f3';
    try {
      const r = await fetch(u, {
        headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' },
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) continue;
      const j = await r.json();
      const d = (j && j.data && j.data.diff) || {};
      const items = Array.isArray(d) ? d : Object.values(d);
      for (const x of items) {
        const m = /([购沽])(\d+)月(\d+)/.exec(x.f14 || '');
        if (!m) continue;
        out.push({ code: String(x.f12), side: m[1] === '购' ? 'C' : 'P', mth: +m[2], k: +m[3] / 1000,
          vol: +x.f5 || 0, oi: +x.f108 || 0 });
      }
    } catch (e) { /* 这一档不通就算了，两档合并 */ }
    await sleep(120);
  }
  _emCache.set(secid, out);
  return out;
}

async function sinaCodes(codes) {
  /* 一条请求最多带 50 个，太多会被截断。返回 code -> {last, k, ts, ul} */
  const out = new Map();
  for (let i = 0; i < codes.length; i += 50) {
    const seg = codes.slice(i, i + 50);
    const url = 'https://hq.sinajs.cn/list=' + seg.map((c) => 'CON_OP_' + c).join(',');
    for (let t = 0; t < 3; t++) {
      try {
        const r = await fetch(url, {
          headers: { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' },
          signal: AbortSignal.timeout(12000),
        });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const buf = await r.arrayBuffer();
        let txt;
        try { txt = new TextDecoder('gbk').decode(buf); }
        catch (e) { txt = new TextDecoder('utf-8').decode(buf); }
        for (const m of txt.matchAll(/CON_OP_(\d+)="([^"]*)"/g)) {
          const f = m[2].split(',');
          if (f.length < 37) continue;
          /* f[41] 是合约当日成交量（张，单边）。2026-12-29 起深市用它当主口径：
             东财 f5 在盘前/凌晨清算时会被清成 0，主批次被 GitHub 拖到次日 03~07 点
             时就整批丢掉当月成交量；新浪这份快照的量和价格是同一时刻的（盘前仍
             保留上一交易日收盘快照），逐合约汇总与深交所「交易持仓汇总」逐位一致。 */
          const volRaw = f.length > 41 ? f[41] : '';
          const vol = volRaw !== '' && isFinite(+volRaw) ? +volRaw : null;
          out.set(m[1], { last: +f[2], k: +f[7], ts: (f[32] || '').trim(), ul: (f[36] || '').trim(), vol });
        }
        break;
      } catch (e) {
        if (t === 2) console.log('    新浪报价失败：' + e.message);
        await sleep(1200 * (t + 1));
      }
    }
    await sleep(200);
  }
  return out;
}

async function sinaSpot(code) {
  const url = 'https://hq.sinajs.cn/list=' + (code[0] === '1' ? 'sz' : 'sh') + code;
  for (let t = 0; t < 3; t++) {
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' },
        signal: AbortSignal.timeout(12000),
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const buf = await r.arrayBuffer();
      let txt;
      try { txt = new TextDecoder('gbk').decode(buf); }
      catch (e) { txt = new TextDecoder('utf-8').decode(buf); }
      const m = /="([^"]*)"/.exec(txt);
      if (!m) return 0;
      const f = m[1].split(',');
      /* 沪市 sh 前缀：字段 3=当前价；深市 sz 前缀：字段 3=当前价、2=昨收 */
      return +f[3] > 0 ? +f[3] : +f[2];
    } catch (e) {
      if (t === 2) return 0;
      await sleep(1000 * (t + 1));
    }
  }
  return 0;
}

/* ---------------- 合成一条 ---------------- */
function synth(byK, S) {
  const pairs = [];
  for (const [k, v] of byK) {
    if (v.C > 0 && v.P > 0) pairs.push({ k, C: v.C, P: v.P });
  }
  if (!pairs.length) return { err: '当月没有可配的 C/P 档' };
  const w = atmWindow(pairs, S);
  const syn = median(w.map((x) => x.k + x.C - x.P));
  return { n: w.length, syn, bp: (syn - S) / S * 100 };
}

async function main() {
  const t = bjNow();
  const hm = t.getUTCHours() * 100 + t.getUTCMinutes();
  const dow = t.getUTCDay();
  const closed = dow !== 0 && dow !== 6 && hm >= 1505;
  console.log('ETF 期权当日快照  ' + TODAY + ' ' + String(t.getUTCHours()).padStart(2, '0')
    + ':' + String(t.getUTCMinutes()).padStart(2, '0') + (closed ? '  已收盘' : '  未收盘'));

  /* 不收盘就不写「今天」，但**不退出**。
   *
   * 那个 16:35 的批次经常被 GitHub 拖到次日凌晨（11-23 是拖到 04:28 的），那时
   * 「当前时刻」明明已收盘、日历却翻页了。反过来，07:00 那批跑在开盘前，此刻
   * yunhq 给的还是昨天的收盘价——那也是可以收的，而且正好补上昨天。
   * 所以判据不是「现在几点」，而是「这条数据的日期是不是已经收盘了」：
   * 非收盘时段只接受日期早于今天的快照，当天的盘中价一律不收。 */
  const days = {};
  /* 成交量防呆（2026-12-26）：ETF 期权当月认购、认沽每天都有成交，合计任一边为 0
     只可能是取数失败（东财 f5 盘前/异常时给 0 或 '-'，+x.f5 || 0 会兜成 0）。
     0 不是真值：不写 0、不算 pcr，三字段一律写 null，下一轮重跑时按「补缺」补上。
     注意判的是「整月合计」，单个虚值合约零成交是正常的。 */
  const volBad = [];

  const mth = frontMonth(TODAY);
  const y = +TODAY.slice(0, 4);
  /* 合约年月：1 月的当月合约属于明年，其余都属于今年 */
  const wantYm = ((mth === 1 ? y + 1 : y) % 100) * 100 + mth;
  /* 到期日的年份跟合约走，不是跟今天走：1 月看的是明年 1 月的第四个周三 */
  const exp = fourthWed(mth === 1 ? y + 1 : y, mth);
  const EXP = new Date(exp).toISOString().slice(0, 10);
  /* dte 按「这条数据的日期」算，不按「此刻」算。
     本脚本常在次日凌晨执行（16:35 那批被 GitHub 拖到 04:xx），抓到的其实是上一
     交易日的收盘价，日历已经翻页。用 TODAY 会让 dte 永远少一天：2026-11-24 沪市
     5 只被记成 dte=1（真值 2），同一天与深市出现两个答案。 */
  const dteOf = (d) => daysBetween(d, EXP) + 1;
  console.log('  当月 ' + mth + ' 月  到期日 ' + EXP + '  dte(今天) ' + dteOf(TODAY));

  /* 非收盘时段（早盘、盘中、午休）只接受「日期早于今天」的快照：
     那是上一交易日的收盘价，可以收；当天的盘中价一律不收。 */
  const okToPut = (d) => closed || FORCE || d < TODAY;
  const put = (d, code, rec) => {
    if (!days[d]) days[d] = {};
    days[d][code] = rec;
  };

  /* ---- 沪市 ---- */
  for (const [code, tag] of SSE) {
    try {
      const r = await sseOne(code, tag, mth, wantYm);
      if (r.err) { console.log('  ' + tag + ' ' + r.err); continue; }
      const s = synth(r.byK, r.S);
      if (s.err) { console.log('  ' + tag + ' ' + s.err); continue; }
      const d = (function (n) {
        const x = String(n);
        return x.slice(0, 4) + '-' + x.slice(4, 6) + '-' + x.slice(6, 8);
      })(r.date);
      const dteD = dteOf(d);
      const ann = dteD >= 3 ? +(s.bp * 365 / dteD).toFixed(2) : null;
      const ok = okToPut(d);
      const volOk = r.vOk && r.volC > 0 && r.volP > 0;
      if (!volOk && ok) volBad.push(code + (r.vOk ? '（有一边为 0）' : '（未取到）'));
      const pcr = volOk ? +(r.volP / r.volC).toFixed(2) : null;
      if (ok) {
        put(d, code, {
          S: +r.S.toFixed(4), mth, dte: dteD, n: s.n,
          bp: +s.bp.toFixed(3), ann, src: FORCE ? 'sse-intraday' : (closed ? 'sse' : 'sse-prev'),
          volC: volOk ? r.volC : null, volP: volOk ? r.volP : null, pcr,
        });
      }
      console.log('  ' + tag.padEnd(7) + ' S=' + r.S.toFixed(3) + '  ' + s.n + ' 档  bp='
        + s.bp.toFixed(3) + '%  pcr=' + (pcr == null ? '-' : pcr.toFixed(2))
        + (volOk ? '' : (r.vOk ? '  ⚠成交量有一边为0，按缺失' : '  成交量未取到'))
        + '  ' + d + (ok ? '' : '  （盘中，不落盘）'));
    } catch (e) {
      console.log('  ' + tag + ' 失败：' + e.message);
    }
    await sleep(300);
  }

  /* ---- 深市 ---- */
  let szItems = [];       // [{code, side, k}]
  let szSrc = 'szse';
  try {
    if (process.env.SZSE_DOWN === '1') throw new Error('模拟深交所不可达');
    const list = await szList();
    console.log('  深交所合约清单 ' + list.length + ' 条');
    /* 只留当月到期的（xqrq 的年月等于当月）。
       注意这里要比的是「合约年月」，不是「今年」：12 月底跑的时候当月还是
       12 月，可到了 1 月，当月合约的到期日在**明年**，拿 y 比会一条都筛不出来。
       也不能拿 wantYm（YYMM，如 2611）去拆年——拆出来是 26，与 xqrq 的 2026
       永远不等，深市会一条都筛不到（2026-11-24 前一直如此，深市快照从没落过盘）。 */
    const wantY = mth === 1 ? y + 1 : y, wantM = mth;
    szItems = list.filter((x) => {
      const d = String(x.xqrq || '');
      return +d.slice(0, 4) === wantY && +d.slice(5, 7) === wantM;
    }).map((x) => ({
      code: String(x.hydm),
      side: String(x.hylx).includes('购') ? 'C' : 'P',
      k: +x.xqj,
    }));
  } catch (e) {
    /* 深交所在 GitHub runner 上连不通（2026-11-24 实测 fetch failed），
       改从东财拿清单。这条路只取「有哪些合约」，价格还是新浪。 */
    console.log('  深交所清单取不到：' + e.message + '，改用东财合约链取清单');
    szSrc = 'szse-em';
    for (const code of SZ) {
      const ch = await emChain('0.' + code);
      szItems.push(...ch.filter((x) => x.mth === mth));
      await sleep(150);
    }
    console.log('  东财清单深市当月合约 ' + szItems.length + ' 条');
  }

  if (szItems.length) {
    const codes = szItems.map((x) => x.code);
    console.log('  深市当月合约 ' + codes.length + ' 条');
    const q = await sinaCodes(codes);
    /* 深市当月各合约的成交量。
       主口径是新浪快照自带的 f[41]（与价格同一条快照、同一个时间戳，盘前补昨日也
       拿得到昨天全天的量）；东财 f5 只在新浪该合约没给量时兜底——它盘前会被清成 0，
       2026-12-28 主批次被拖到次日凌晨，4 只深市就这样全写成 「有一边为 0」、
       pcr 永久缺失（f5 只给当天，次日收盘后想补也补不了）。 */
    const volOf = new Map();
    for (const code of SZ) {
      try {
        for (const u of await emChain('0.' + code)) if (u.mth === mth) volOf.set(u.code, u.vol);
      } catch (e) { /* 单只失败不影响其他 */ }
      await sleep(120);
    }
    const grp = new Map();      // 标的 -> Map(k -> {C,P})
    const vols = new Map();     // 标的 -> {C,P} 当月认沽/认购成交量合计
    /* 快照里的时间戳就是这条数据的时刻，日期部分拿来当「数据日期」。
       深市原来用 TODAY 落盘：凌晨那批 closed=false、TODAY 又已是新的一天，
       okToPut(TODAY) 恒假 —— 所以深市快照一次都没写进去过，11-24 只有沪市 5 只。 */
    let szDate = '';
    for (const x of szItems) {
      const z = q.get(x.code);
      if (!z || !(z.last >= 0)) continue;
      if (!szDate && /^\d{4}-\d{2}-\d{2}/.test(z.ts || '')) szDate = z.ts.slice(0, 10);
      const ul = z.ul || '';
      if (!SZ.includes(ul)) continue;
      const k = x.k;
      if (!(k > 0)) continue;
      if (!grp.has(ul)) grp.set(ul, new Map());
      const m = grp.get(ul);
      if (!m.has(k)) m.set(k, {});
      m.get(k)[x.side] = z.last;
      const v = z.vol != null ? z.vol : volOf.get(x.code);
      if (v != null) {
        if (!vols.has(ul)) vols.set(ul, { C: 0, P: 0 });
        const t = vols.get(ul);
        if (x.side === 'C') t.C += v; else t.P += v;
      }
    }
    for (const [ul, byK] of grp) {
      try {
        const S = await sinaSpot(ul);
        if (!(S > 0)) { console.log('  ' + ul + ' 标的价取不到'); continue; }
        const s = synth(byK, S);
        if (s.err) { console.log('  ' + ul + ' ' + s.err); continue; }
        const d = /^\d{4}-\d{2}-\d{2}$/.test(szDate) ? szDate : TODAY;
        const dteD = dteOf(d);
        const ann = dteD >= 3 ? +(s.bp * 365 / dteD).toFixed(2) : null;
        const ok = okToPut(d);
        const vv0 = vols.get(ul) || null;
        const volOk = !!(vv0 && vv0.C > 0 && vv0.P > 0);
        if (!volOk && ok) volBad.push(ul + (vv0 ? '（有一边为 0）' : '（未取到）'));
        const pcr = volOk ? +(vv0.P / vv0.C).toFixed(2) : null;
        if (ok) {
          put(d, ul, {
            S: +S.toFixed(4), mth, dte: dteD, n: s.n,
            bp: +s.bp.toFixed(3), ann, src: (FORCE ? szSrc + '-intraday' : (closed ? szSrc : szSrc + '-prev')),
            volC: volOk ? vv0.C : null, volP: volOk ? vv0.P : null, pcr,
          });
        }
        console.log('  ' + ul + '     S=' + S.toFixed(3) + '  ' + s.n + ' 档  bp='
          + s.bp.toFixed(3) + '%  pcr=' + (pcr == null ? '-' : pcr.toFixed(2))
          + (volOk ? '' : (vv0 ? '  ⚠成交量有一边为0，按缺失' : '  成交量未取到'))
          + '  ' + d + (ok ? '' : '  （盘中，不落盘）'));
      } catch (e) {
        console.log('  ' + ul + ' 失败：' + e.message);
      }
      await sleep(250);
    }
  }

  /* ---- 合并落盘：只加不改 ---- */
  const raw = (() => {
    try { return JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch (e) { return null; }
  })();
  const prev = raw && raw.v === 1 && raw.days ? raw.days : {};
  const merged = { ...prev };
  for (const [d, m] of Object.entries(days)) {
    merged[d] = merged[d] || {};
    for (const [code, rec] of Object.entries(m)) {
      if (!merged[d][code]) { merged[d][code] = rec; continue; }
      /* 已有的不动——同一天同一只跑第二遍，第一遍更接近「刚收盘」那一刻。
         只补一个例外：pcr/volC/volP 是 2026-12-24 才加的字段，当天若已被旧脚本
         写过（16:35 批次），晚上新脚本再跑一遍时把这一格补上，旧值仍不动。 */
      const old = merged[d][code];
      /* 2026-12-26 起：旧格 volC/volP 任一边为 0 也视作缺格（取数失败被兜成 0 的
         历史坏值），允许被新一轮的好值覆盖；正常旧值一律不动。 */
      const oldBad = old.volC === 0 || old.volP === 0;
      if ((old.pcr == null || oldBad) && rec.pcr != null) {
        old.volC = rec.volC; old.volP = rec.volP; old.pcr = rec.pcr;
      }
    }
  }
  const out = {
    v: 1,
    gen: new Date().toISOString(),
    note: '每交易日收盘后从交易所行情落盘，只加不改。沪市走上交所 yunhq，深市走深交所合约清单 + 新浪快照。'
      + '口径同 etfopt_backfill：只用当月合约、ATM ≤5 档、median(K+C−P)。'
      + '2026-12-24 起多存当月全档成交量 volC/volP 与 pcr=volP/volC（沪市 yunhq volume、深市东财 f5），'
      + '为将来 ETF 期权 PCR 分项攒历史（历史逐合约行情不可得，只能从当天开始存）。'
      + '9 只全存；将来入恐贪 PCR 分项：同指数先去重（只留量最大的），再取 20 日均量前 5，其余只存不计分。',
    days: merged,
  };

  const dn = Object.keys(merged).sort();
  if (volBad.length) {
    console.log('\n  ! 成交量异常（按缺失写 null，不写 0、不算 pcr，重跑可补）：' + volBad.join('、'));
  }
  console.log('\n日期 ' + (dn[0] || '-') + ' ~ ' + (dn[dn.length - 1] || '-') + '  共 ' + dn.length + ' 天');
  for (const d of dn.slice(-3)) {
    console.log('  ' + d + '  ' + Object.keys(merged[d]).length + ' 只  '
      + Object.entries(merged[d]).map(([c, v]) => c + ':' + v.bp).join(' '));
  }


  const { keep, dup } = pcrLiqRank(merged, TODAY);
  const rk = keep.filter((x) => x.today);
  if (rk.length) {
    console.log('  PCR 流动性（同指数去重后 20 日均量，前 ' + PCR_LIQ_TOP + ' 将来入分）：'
      + rk.slice(0, PCR_LIQ_TOP).map((x) => x.name + ' ' + Math.round(x.avg)).join(' · '));
    const out = rk.slice(PCR_LIQ_TOP);
    if (out.length) {
      console.log('  只存不计分（流动性不足）：' + out.map((x) => x.name + ' ' + Math.round(x.avg)).join(' · '));
    }
    if (dup.length) {
      console.log('  同指数只留量最大的，弃：'
        + dup.map((x) => x.name + '（同指数 ' + x.by.name + ' ' + Math.round(x.by.avg) + ' 更大）').join(' · '));
    }
  }

  if (!Object.keys(days).length) {
    console.log('\n本轮没有可落盘的数据，文件保持原样');
    return;
  }
  if (DRY) { console.log('\n--dry：不写文件'); return; }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log('\n写入 ' + OUT + '  ' + (fs.statSync(OUT).size / 1024).toFixed(1) + ' KB');

  const miss = [...SSE.map((x) => x[0]), ...SZ].filter((c) => !(merged[TODAY] && merged[TODAY][c]));
  console.log(miss.length ? '  ! 今天缺 ' + miss.length + ' 只：' + miss.join(' ')
    : '  ✓ 九只齐');
}

main().catch((e) => { console.error(e); process.exit(1); });
