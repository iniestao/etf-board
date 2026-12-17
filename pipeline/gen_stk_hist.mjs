/**
 * 抓个股日线 → dist/stk/raw/<sym>.json（喂给 alpha/compute_stk.py 算指标并落 bin）
 * ============================================================================
 * 为什么要有这条链路：ETF 弹窗的「成分」面板点开一只票，想看它的日 K，但
 * /api/hist 只认 ETF（1744 个 bin 全是 6 位 ETF 代码）。个股的日线从来没存过。
 *
 * 数据源：东财 push2his 为主（三地统一、带成交额），腾讯兜底（A/港/美都有，
 * 但 A 股那列没有成交额），A 股最后退新浪（只有 OHLCV）。
 * 选东财是因为它是**唯一一个 A 股日线带成交额**的接口，而 bin 的 amount 列
 * 页面要显示；腾讯的 A 股日线只有量。实测 6 并发 + 100ms 间隔跑 995 只
 * 零失败（见 README「个股日线」一节）。
 *
 * 量的单位必须跟 ETF 对齐：ETF bin 里 volume 是**股**（3028034560），
 * 东财 A 股给的是**手**（30280345），差 100 倍。港股/美股那边两家的量都是股，
 * 只有 A 股要乘 100。这件事搞错的话，量比、均量、副图柱子会整体差两个量级
 * 而价格完全正常——最难发现的那类错。
 *
 * 用法：
 *   node pipeline/gen_stk_hist.mjs --universe        # 重建 pipeline/stk_universe.json
 *   node pipeline/gen_stk_hist.mjs --universe --hk-us
 *   node pipeline/gen_stk_hist.mjs                   # 全量抓（约 3~5 分钟）
 *   node pipeline/gen_stk_hist.mjs --only sh600519,sz000001
 *   node pipeline/gen_stk_hist.mjs --limit 300
 */
import { writeFileSync, readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import https from 'node:https';

const ARGV = process.argv.slice(2);
const UNIVERSE = 'pipeline/stk_universe.json';
const OUT_DIR = 'dist/stk/raw';
const BARS = 520;              // 多抓 20 根给 MA60/RSI 预热，最终只留尾部 500 根
const CONC = 8;
const GAP = 60;                // 实测 0 间隔会有 4% 的 UND_ERR_SOCKET，60ms 后归零
const SINA_UA = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://finance.sina.com.cn/' };
const TX_UA = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://gu.qq.com/' };

/* 指数与期货不按市场号枚举（没有 105./106. 那一套规则），直接一张表。
   两类共 14 个，覆盖隔夜顶部四个美股指数、亚太那张卡上的六个、以及四个外盘期货。
   东财对这两类要 fqt=0——指数没有分红送股，期货是连续合约，谈复权没有意义，
   传 1 只会被忽略或返回空。 */
const IDX_SECID = {
  ix_ndx: '100.NDX100', ix_spx: '100.SPX', ix_dji: '100.DJIA', ix_sox: '251.SOX',
  ix_sh: '1.000001', ix_kc50: '1.000688', ix_cyb: '0.399006',
  ix_hstech: '124.HSTECH', ix_n225: '100.N225', ix_ks11: '100.KS11',
  ft_nq: '103.NQ00Y', ft_cn: '104.CN00Y', ft_gc: '101.GC00Y', ft_cl: '102.CL00Y',
};
const IDX_NAME = {
  ix_ndx: '纳斯达克100', ix_spx: '标普500', ix_dji: '道琼斯', ix_sox: '费城半导体',
  ix_sh: '上证指数', ix_kc50: '科创50', ix_cyb: '创业板指',
  ix_hstech: '恒生科技', ix_n225: '日经225', ix_ks11: '韩国KOSPI',
  ft_nq: '小型纳指连续', ft_cn: 'A50期指连续', ft_gc: 'COMEX黄金', ft_cl: 'NYMEX原油',
};

/* 指数的第二源映射。东财一挂，这 7 只没有第二条路——腾讯 fqkline 不认
   ix_ 前缀，新浪 A 股/美股接口的正则也把它们挡在外面，2026-12-07 那轮
   idx 只有 7/14，当天的指数日线整段缺。指数在各自接口里只是 symbol 不同：
   上证/创业板/科创50 走新浪 A 股日线，标普/纳指/道指/费半走新浪美股日线，
   恒生科技走腾讯港股日线。 */
const IDX_SINA = { ix_sh: 'sh000001', ix_cyb: 'sz399006', ix_kc50: 'sh000688' };
const IDX_SINA_US = { ix_spx: '.INX', ix_ndx: '.NDX', ix_dji: '.DJI', ix_sox: '.SOX' };
const IDX_TX_HK = { ix_hstech: 'hkHSTECH' };

/* 隔夜/亚太清单里出现、但跨境 ETF 成分里没有的美股。台积电、阿里这种，A 股
   投资者看的往往是港股本体，可隔夜面板摆的是 ADR；缺了这几只，点「台积电」
   就是「该股日线还没生成」。2026-11-29 比对 45 只隔夜美股与实际清单，差这 10 只。 */
const EXTRA_US = ['tsm', 'baba', 'bidu', 'jd', 'ntes', 'azn', 'nvo', 'fn', 'snow', 'tln'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------------------------------------------------------- 清单 */
async function sinaList(node) {
  const cnt = JSON.parse((await (await fetch(
    'https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/'
    + 'Market_Center.getHQNodeStockCount?node=' + node, { headers: SINA_UA })).text()).trim());
  const pages = Math.ceil(+cnt / 100);
  const out = [];
  for (let p = 1; p <= pages; p++) {
    const u = 'https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/'
      + 'Market_Center.getHQNodeData?page=' + p + '&num=100&sort=amount&asc=0'
      + '&node=' + node + '&symbol=&_s_r_a=page';
    let arr = null;
    for (let k = 0; k < 3 && !arr; k++) {
      try {
        const t = (await (await fetch(u, { headers: SINA_UA, signal: AbortSignal.timeout(15000) })).text()).trim();
        if (t && t !== 'null') arr = JSON.parse(t);
      } catch (e) { await sleep(400 * (k + 1)); }
    }
    if (!arr) { console.warn('  第 ' + p + ' 页取不到，跳过'); continue; }
    for (const x of arr) {
      const sym = String(x.symbol || '').trim();
      if (!/^(sh|sz|bj)\d{6}$/.test(sym)) continue;
      out.push({ s: sym, n: String(x.name || sym).trim() });
    }
  }
  return out;
}

/* 门禁的 Cookie 不是口令本身，是 HMAC(pass, salt) 的 b64url 前 43 位，
   所以只能走 /__auth 换一次。Cookie 是 HttpOnly + Secure，CI 里没有浏览器，
   自己拿 Set-Cookie 头用。 */
async function gateCookie(base, pass) {
  if (!pass) return '';
  try {
    const r = await fetch(base + '/__auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ p: pass, next: '/' }).toString(),
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    });
    const sc = r.headers.get('set-cookie') || '';
    const m = /etfb=[^;,\s]+/.exec(sc);
    if (m) return m[0];
    console.warn('   口令换不到 Cookie（HTTP ' + r.status + '），后续 /api/hold 会 401');
  } catch (e) {
    console.warn('   登录失败：' + e.message);
  }
  return '';
}

/* 跨境 ETF 的成分并集（港股/美股）。不在这边重写 PCF 解析：线上 /api/hold
   拿到的就是界面真实显示的那一份，重写一份必然漂移。 */
async function holdSyms(base) {
  const pass = process.env.ACCESS_PASS || '';
  /* 清单取自 manifest.json 的 items（code + name）；etf_base.json 是列式的
     行情基线，里面只有代码没有名字，2026-11-28 试跑时按名字筛出来 0 只。 */
  const man = JSON.parse(readFileSync('dist/manifest.json', 'utf8'));
  const items = man.items || [];
  const CROSS = /恒生|港股|中概|纳指|标普|日经|德国|法国|东南亚|亚太|海外|全球|美国|纳\s*指|道琼斯/;
  const codes = items.filter((x) => CROSS.test(x.name || x.n || '')).map((x) => x.code || x.c);
  const uniq = [...new Set(codes)].filter(Boolean);
  console.log('  跨境 ETF', uniq.length, '只，逐个取成分…');
  const cookie = await gateCookie(base, pass);
  const hk = new Map(), us = new Map();
  let got = 0;
  for (const c of uniq) {
    try {
      const r = await fetch(base + '/api/hold?code=' + c, {
        headers: cookie ? { Cookie: cookie } : {},
        signal: AbortSignal.timeout(15000),
      });
      const j = await r.json();
      if (j && j.ok) got++;
      for (const row of (j.rows || [])) {
        const s = row.sym;
        if (!s) continue;
        if (/^hk\d{5}$/.test(s)) hk.set(s, row.n || s);
        else if (/^gb_[a-z]/.test(s)) us.set(s, row.n || s.toUpperCase().slice(3));
      }
    } catch (e) { console.warn('   ', c, '成分取不到', e.message); }
    await sleep(GAP);
  }
  console.log('  拿到成分的跨境 ETF', got, '/', uniq.length,
    '→ 港股', hk.size, '只 / 美股', us.size, '只');
  if (!got) throw new Error('一只跨境 ETF 的成分都没取到，检查 STK_BASE / ACCESS_PASS');
  return {
    hk: [...hk].map(([s, n]) => ({ s, n })),
    us: [...us].map(([s, n]) => ({ s, n })),
  };
}

/* ---------------------------------------------------------------- 行情 */
function secids(sym) {
  if (IDX_SECID[sym]) return [IDX_SECID[sym]];
  if (sym.startsWith('sh')) return ['1.' + sym.slice(2)];
  if (sym.startsWith('sz')) return ['0.' + sym.slice(2)];
  if (sym.startsWith('bj')) return ['0.' + sym.slice(2)];
  if (sym.startsWith('hk')) return ['116.' + sym.slice(2)];
  const c = sym.slice(3).toUpperCase();
  /* 欧股：只探 186（巴黎）/ 185（法兰克福），105/106/107 一个都不碰。
     那三个市场号里全是同名美股——ACA 是 Arcosa、DTE 是 DTE Energy、
     AI 是 C3.ai——先探美股等于主动抓错。顺序巴黎优先（法国 25 只 > 德国 15 只），
     巴黎没这个代码再试法兰克福。 */
  if (isEU(sym)) return ['186.' + c, '185.' + c];
  /* 105 纳斯达克 / 106 纽交所 / 107 美交所，再往后是 185 德交所、186 欧交所：
     德国 ETF（513030）、法国 ETF 的成分是 BAS / DTE / ACA 这种欧洲挂牌代码，
     /api/hold 里同样被贴成 gb_ 前缀，只探前三个市场号会整只抓不到——德国 ETF
     里权重 50% 的德国电信就是这种情况。顺序是美股优先，因为同名代码大概率是
     美股本身；两边都有的少数（ACA 既是 Arcosa 又是法农）会落到美股那份上，
     这类权重都在 1% 以下，属于可以接受的代价。 */
  return ['105.' + c, '106.' + c, '107.' + c, '185.' + c, '186.' + c];
}

/* 欧股走 node:https，不走 fetch。2026-12-08 实测：同一个进程抓
   push2his 的 186.ACA，fetch(undici) 一律 "fetch failed"，换 https.get
   立刻 200 返回 10 根；同一套 fetch 抓 105.TECH 却正常。东财对欧股后端
   的 TLS/HTTP 指纹做了限制，undici 过不去，node:https 能过。 */
function httpsText(url, timeout = 12000) {
  return new Promise((resolve) => {
    const req = https.get(url, { headers: SINA_UA }, (r) => {
      if (r.statusCode !== 200) { r.resume(); resolve(null); return; }
      let b = '';
      r.setEncoding('utf8');
      r.on('data', (c) => { b += c; });
      r.on('end', () => resolve(b));
    });
    req.on('error', () => resolve(null));
    req.setTimeout(timeout, () => { req.destroy(); resolve(null); });
  });
}

/* 东财欧股日线单次最多给 10 根：lmt=10 正常返回 10 根，lmt=20 直接
   HTTP 000 超时（2026-12-08 实测 186.ACA / 185.BAS 都是这个边界）。
   要凑 80+ 根只能按 end 往前翻页，每页 10 根、end 取上一页最早日期的前一天。
   pages=1 是日常：历史在 bin 里，增量只要最近 10 天；pages=16 只在
   state 里没有这只票（新建仓/换标的）时用。 */
async function emEUPaged(sid, sym, maxPages = 16) {
  const out = [];
  let end = '20500101';
  /* 有 state 先按 1 页（10 根）抓；第一页到手后如果收盘价和 state 差 30%
     以上，说明这只票以前抓的是同名美股（gb_dte 存着 DTE Energy 的 138，
     真正的德国电信只有 27），必须翻满 16 页重建整段，否则 10 根增量
     和 base 的 500 根错历史混在一起。
     EU_REBUILD=1 强制全部翻满：价格接近但其实是两家公司的（万喜 vs
     Dollar General、道达尔 ADR vs 母股）靠价差判断不出来，只能人工触发一次。 */
  let pages = (process.env.EU_REBUILD === '1' || !STATE_S[sym]) ? maxPages : 1;
  for (let page = 0; page < pages && out.length < BARS; page++) {
    const u = 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=' + sid
      + '&klt=101&fqt=0&lmt=10&end=' + end
      + '&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57';
    const t = await httpsText(u);
    if (!t) break;
    let k;
    try { k = (JSON.parse(t).data || {}).klines; } catch (e) { break; }
    if (!Array.isArray(k) || !k.length) break;
    const seen = new Set(out.map((b) => b[0]));
    const add = [];
    for (const s of k) {
      const a = s.split(',');
      const b = [+a[0].replace(/-/g, ''), +a[1], +a[3], +a[4], +a[2], +a[5], +a[6]];
      if (b[1] > 0 && b[4] > 0 && !seen.has(b[0])) add.push(b);
    }
    out.unshift(...add);
    /* 第一页到手后做一次「有没有换标的」的判断 */
    if (page === 0 && pages === 1) {
      const v = STATE_S[sym];
      const last = out[out.length - 1];
      if (v && v[1] > 0 && last && Math.abs(last[4] / v[1] - 1) > 0.3) pages = maxPages;
    }
    /* 不足 10 根说明已经到头（欧股接口总共只给 93 根左右） */
    if (k.length < 10) break;
    const first = k[0].split(',')[0];
    const d = new Date(first + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - 1);
    end = d.toISOString().slice(0, 10).replace(/-/g, '');
    await sleep(150);
  }
  return out.length ? out : null;
}

/* CNBC 欧股日线（欧股主源，2026-12-11 起）。
   charts/1Y.json 一只一次请求返回约 505~510 根（不是 520，够画 500 根 K 线），
   字段 tradeTime 是 YYYYMMDD000000，日期取前 8 位即可——它按交易所本地日切，
   不像分钟接口那样带时区偏移。没有成交额列，用 收×量 估算（欧元计），
   与东财的 amount 同量级，只影响副图柱子高度，不影响价格。
   失败就返回 null，由调用方回落到东财 185/186。 */
async function fromCNBC(sym) {
  const c = EU_CNBC[sym];
  if (!c) return null;
  const u = 'https://ts-api.cnbc.com/harmony/app/charts/1Y.json?symbol=' + encodeURIComponent(c);
  let r;
  try {
    r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000) });
  } catch (e) { return null; }
  if (!r.ok) return null;
  let j;
  try { j = await r.json(); } catch (e) { return null; }
  const bars = (j && j.barData && j.barData.priceBars) || [];
  if (bars.length < 5) return null;
  const out = bars.map((b) => {
    const d = String(b.tradeTime || '').slice(0, 8);
    const o = +b.open, h = +b.high, l = +b.low, c2 = +b.close, v = +b.volume || 0;
    return [+d, o, h, l, c2, v, Math.round(c2 * v)];
  }).filter((b) => b[0] > 0 && b[1] > 0 && b[4] > 0);
  return out.length >= 5 ? out : null;
}

/* 东财：日期,开,收,高,低,量,额,振幅,涨跌幅,涨跌额,换手 */
async function fromEastmoney(sym) {
  /* 指数/期货 fqt=0：没有复权概念，传 1 会拿到空包。
     欧股同理：186/185 传 fqt=1 直接返回空 klines，fqt=0 才有
     （2026-12-08 实测 186.ACA 的 dktotal=93、preKPrice=15.8）。 */
  const fqt = (IDX_SECID[sym] || isEU(sym)) ? 0 : 1;
  for (const sid of secids(sym)) {
    if (isEU(sym)) {
      const bars = await emEUPaged(sid, sym);
      if (bars && bars.length) return bars;
      continue;
    }
    const u = 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=' + sid
      + '&klt=101&fqt=' + fqt + '&lmt=' + BARS + '&end=20500101'
      + '&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61';
    let r;
    try {
      r = await fetch(u, { headers: SINA_UA, signal: AbortSignal.timeout(10000) });
    } catch (e) {
      /* 连接层（DNS / TCP / TLS / 超时）跟 secid 无关，换市场号也是白等。
         美股要枚举 105/106/107/185/186 五个号，外层还有 3 次重试——最坏
         15 发 × 12 秒一只。2026-12-01 那轮 241 只美股失败就是这么把 40 分钟
         耗光的。直接返回，交给外层或补抓轮。 */
      return null;
    }
    if (!r.ok) continue;
    try {
      const j = JSON.parse(await r.text());
      const k = j && j.data && j.data.klines;
      if (!Array.isArray(k) || k.length < 5) continue;
      return k.map((s) => {
        const a = s.split(',');
        return [+a[0].replace(/-/g, ''), +a[1], +a[3], +a[4], +a[2], +a[5], +a[6]];
      }).filter((b) => b[1] > 0 && b[4] > 0);
    } catch (e) { continue; }
  }
  return null;
}

/* 腾讯日线兜底（无成交额）。列序：日期,开,收,高,低,量 → 与东财重排后一致。 */
async function fromTencent(sym) {
  let code = IDX_TX_HK[sym] || sym;
  let path = 'fqkline';
  if (sym.startsWith('hk') || IDX_TX_HK[sym]) path = 'hkfqkline';
  else if (sym.startsWith('gb_')) { path = 'usfqkline'; code = 'us' + sym.slice(3).toUpperCase(); }
  const u = 'https://ifzq.gtimg.cn/appstock/app/' + path + '/get?param='
    + code + ',day,,,' + BARS + ',qfq';
  const r = await fetch(u, { headers: TX_UA, signal: AbortSignal.timeout(12000) });
  if (!r.ok) return null;
  const j = JSON.parse(await r.text());
  const node = j && j.data && j.data[code];
  const rows = node && (node.qfqday || node.day);
  if (!Array.isArray(rows) || rows.length < 5) return null;
  return rows.map((a) => [+String(a[0]).replace(/-/g, ''), +a[1], +a[3], +a[4], +a[2], +a[5], NaN])
    .filter((b) => b[1] > 0 && b[4] > 0);
}

/* 腾讯美股「最后一天」：usfqkline 的 qfqday 对美股只给首尾两根（2011-06-02
   的基准 + 最新一天），拿不了整段历史，但正好能补东财缺的那一天。
   2026-12-04 实测：东财 PFE / MSFT 停在 12-02，腾讯已经是 12-03。 */
async function tencentLastUS(sym) {
  if (!sym.startsWith('gb_')) return null;
  const code = 'us' + sym.slice(3).toUpperCase();
  const u = 'https://ifzq.gtimg.cn/appstock/app/usfqkline/get?param=' + code + ',day,,,8,qfq';
  try {
    const r = await fetch(u, { headers: TX_UA, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    const j = JSON.parse(await r.text());
    const node = j && j.data && j.data[code];
    const rows = node && (node.qfqday || node.day);
    if (!Array.isArray(rows) || !rows.length) return null;
    const a = rows[rows.length - 1];
    const b = [+String(a[0]).replace(/-/g, ''), +a[1], +a[3], +a[4], +a[2], +a[5], NaN];
    return b[1] > 0 && b[4] > 0 ? b : null;
  } catch (e) { return null; }
}

/* 东财的美股日线偶尔比腾讯晚半天（2026-12-03 的 PFE / MSFT 到次日 09:00
   还是 12-02，腾讯收盘价已经出来）。fromTencent 因为「少于 5 根」拒绝
   usfqkline，所以它其实从来兜不住美股——这里只取最后一根接上去。
   成交额腾讯不给，留 NaN。当天的那根不补：可能是盘中快照。 */
async function patchLastFromTencent(sym, bars) {
  if (!bars.length) return bars;
  const t = await tencentLastUS(sym);
  if (!t) return bars;
  if (t[0] <= bars[bars.length - 1][0]) return bars;
  const bj = new Date(Date.now() + 8 * 3600 * 1000);
  const today = bj.getUTCFullYear() * 10000 + (bj.getUTCMonth() + 1) * 100 + bj.getUTCDate();
  if (t[0] >= today) return bars;
  /* 北京 05:00（冬令时收盘）之前，美东还在交易：t[0] == 北京昨天 = 美东今天
     那根，可能是盘中快照。dropUnclosed 已经把它剔掉，这里不能再补回来
     （2026-12-15 16:12 那轮就是这么把 T 日盘中价写进分片的）。 */
  const hhmm = bj.getUTCHours() * 100 + bj.getUTCMinutes();
  if (hhmm < 500) {
    const y = new Date(bj.getTime() - 24 * 3600 * 1000);
    const ymd = y.getUTCFullYear() * 10000 + (y.getUTCMonth() + 1) * 100 + y.getUTCDate();
    if (t[0] === ymd) return bars;
  }
  bars.push(t);
  return bars;
}

/* 新浪兜底：只有 A 股（含北交所），只有 OHLCV。
   北交所必须放行：腾讯的 bj 日线只给 1 根（实测 2026-12-01），东财一抖
   就没有第二条路，而新浪的 bj920xxx 是完整的——当初这条正则漏了 bj，
   12-01 那轮 357 只北交所就是这么整段死掉的。 */
async function fromSina(sym) {
  const code = IDX_SINA[sym] || (/^(sh|sz|bj)\d{6}$/.test(sym) ? sym : null);
  if (!code) return null;
  const u = 'https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData'
    + '?symbol=' + code + '&scale=240&ma=no&datalen=' + BARS;
  const r = await fetch(u, { headers: SINA_UA, signal: AbortSignal.timeout(12000) });
  if (!r.ok) return null;
  const arr = JSON.parse((await r.text()).trim());
  if (!Array.isArray(arr) || arr.length < 5) return null;
  return arr.map((x) => [+String(x.day).replace(/-/g, ''), +x.open, +x.high, +x.low, +x.close, +x.volume, NaN])
    .filter((b) => b[1] > 0 && b[4] > 0);
}

/* 新浪美股日线：US_MinKService.getDailyK 返回**上市至今的全量**（ABT 一万多根），
   字段 d/o/h/l/c/v/a 齐全，成交额也有。2026-12-02 实测 830 只全通、零失败，
   收盘价与东财前复权口径逐个吻合（718/830 分毫不差，其余是 1 美分舍入）。
   这是美股唯一能用的第二源：腾讯 usfqkline 只给首尾两根，东财一挂整批停更——
   12-01 那轮 370 只连停两天、260 只停了三天，就是没有兜底可走。 */
async function fromSinaUS(sym) {
  const code = IDX_SINA_US[sym] || (sym.startsWith('gb_') ? sym.slice(3).toUpperCase() : null);
  if (!code) return null;
  const u = 'https://stock.finance.sina.com.cn/usstock/api/json_v2.php/US_MinKService.getDailyK?symbol='
    + encodeURIComponent(code);
  const r = await fetch(u, { headers: SINA_UA, signal: AbortSignal.timeout(15000) });
  if (!r.ok) return null;
  const txt = (await r.text()).trim();
  /* 限流/出错时新浪回的是 HTML 或空串，JSON.parse 会抛，外层会当失败换源 */
  if (!txt.startsWith('[')) return null;
  const arr = JSON.parse(txt);
  if (!Array.isArray(arr) || arr.length < 5) return null;
  return arr.slice(-BARS).map((x) => [
    +String(x.d).replace(/-/g, ''), +x.o, +x.h, +x.l, +x.c, +x.v, +x.a,
  ]).filter((b) => b[1] > 0 && b[4] > 0);
}

/** A 股的量从「手」换成「股」，与 ETF bin 口径一致 */
function toShares(sym, bars) {
  /* 指数和期货的量本来就是原值（指数是股、期货是手），没有 ×100 这回事。
     顺手把「量恒为 0」的标的（东财对纳指期货、日经指数不给量）原样留着，
     副图会空一条，但价格和指标不受影响。 */
  if (IDX_SECID[sym]) return bars;
  if (!/^(sh|sz|bj)/.test(sym)) return bars;
  return bars.map((b) => [b[0], b[1], b[2], b[3], b[4], b[5] * 100, b[6]]);
}

/* 上一版收盘，用来给「跨源兜底」设一道同名校验。模块加载时读一次。 */
const STATE_S = (() => {
  try { return JSON.parse(readFileSync('dist/stk/state.json', 'utf8')).s || {}; }
  catch (e) { return {}; }
})();

/* 欧洲挂牌股票（德国/法国 ETF 成分）。它们混在 us 清单里、贴 gb_ 前缀，但
   代码是欧洲本地代码，必须走 186（巴黎）/ 185（法兰克福）——105/106/107
   里全是同名美股：DTE 会抓到 DTE Energy（137 美元）而不是德国电信（30 欧），
   AI 会抓到 C3.ai 而不是液化空气。清单见 pipeline/eu_syms.json。 */
const EU_SYMS = (() => {
  try {
    const j = JSON.parse(readFileSync('pipeline/eu_syms.json', 'utf8'));
    return new Set(j.syms || []);
  } catch (e) { return new Set(); }
})();
const isEU = (sym) => EU_SYMS.has(sym);

/* 欧股 → CNBC 符号（-FR 巴黎 / -DE 法兰克福 / -NL 阿姆斯特丹）。2026-12-11
   换源：东财 185/186 当天两轮覆盖率只有 17.5% 和 10%（40 只里成 7 只、4 只），
   而 CNBC charts/1Y.json 一只一次请求就给 500 根，12-10 的收盘逐个对得上
   （ACA 15.64、SAP 186.60、DG 118.25）。清单见 pipeline/eu_cnbc.json。 */
const EU_CNBC = (() => {
  try {
    const j = JSON.parse(readFileSync('pipeline/eu_cnbc.json', 'utf8'));
    return j.map || {};
  } catch (e) { return {}; }
})();

/* 美股 ticker 是全球唯一性最差的一批：ACA 在纽交所是 Arcosa（149 美元），
   在巴黎是法农信贷（15.59 欧元）；BAS 在美股是 Basic Energy，在法兰克福是
   巴斯夫。这些跨境 ETF 成分走的是东财 185/186（德交所/欧交所），一旦东财挂了
   换新浪，拿回来的就是同名美股——差一个量级，SHIFT_TOL 还会把它当「除权」
   整段替换，把欧股历史全换成美股。
   校验方式：拿新浪数据里 pdate 那天的收盘跟 state 里存的对一下，差 5% 以上
   就认定不是同一只票，宁可这轮不更新。 */
function sameInstrument(sym, bars) {
  const v = STATE_S[sym];
  if (!v || !v[1]) return true;
  const pdate = Number(v[0]);
  /* 欧股例外：历史里可能本来就存着错标的（gb_dte 之前是美股 DTE Energy），
     拿它做价格校验反而会把 186/185 的正确数据挡在门外。186/185 里没有
     同名美股，只校验日期不比 state 旧。 */
  if (isEU(sym)) return bars[bars.length - 1][0] >= pdate;
  const hit = bars.find((b) => b[0] === pdate);
  if (hit) return Math.abs(hit[4] / Number(v[1]) - 1) <= 0.05;
  /* 源里连 pdate 都没有，而且最后一根比它还旧：这只票在新浪是停更状态，
     拿回来只会把 state 往回拉。ACA 就是这种——state 里是巴黎法农 11-27 的
     15.59，新浪的 ACA 是美国 Arcosa，10-22 之后就没数据了。 */
  return bars[bars.length - 1][0] >= pdate;
}

/* 盘中抓到的当天 K 线是「还没收盘的快照」。增量只追加 dates > pdate，
   这根一旦写成收盘价就再也不会被修改——直到下周重打基线。2026-12-01
   上午手动补跑时实测：10:00 抓 bj920491，最后一根是 20261201，收 20.82。
   所以收盘前把当天那根剔掉，宁可少一天也不能错一天。 */
/* 各品种「当天那根 K 线成型」的时刻（北京时间 HHMM）。漏掉哪个，哪个就把
   盘中快照写成收盘价——12-01 那轮先漏 ix_sh（10:40 的 3658.74 被当成 12-01
   收盘），补上后又漏了四个期货：外盘期货 24 小时连续交易，北京白天 13:50
   抓 ft_gc 拿到的是 12-01 这一时段正在走的那根，同样不能算收盘。
   所以期货不用收盘时刻，而是永远剔掉「日期 == 今天」的那根：它们的完整
   日线要等次日凌晨结算后才有。 */
const IDX_CLOSE = {
  ix_sh: 1505, ix_kc50: 1505, ix_cyb: 1505,
  ix_hstech: 1615,
  ix_n225: 1435,   // 东京 15:00 = 北京 14:00
  ix_ks11: 1500,   // 首尔 15:30 = 北京 14:30
};
const FT_NEVER_CLOSED = /^ft_/;   // 24 小时连续交易，当天那根永远是半截的

function dropUnclosed(sym, bars) {
  let closeAt = IDX_CLOSE[sym];
  if (FT_NEVER_CLOSED.test(sym)) closeAt = 2400;
  else if (sym.startsWith('gb_')) {
    /* 美股 K 线的日期是**美东**日期，套不进「日期 == 北京今天」那套判断。
       北京 05:00（冬令时收盘）之前，美东还停在昨天，
       最后一根若是「北京昨天」就是盘中快照。18:00 的 cron 本来碰不到，
       但 GitHub 的 schedule 在这个仓库能晚十几个小时，凌晨那轮正好落在
       美股盘中——12-01 那根 10:40 的指数价就是这么写进去的，同一个坑。

       欧股混在 gb_ 里（德国 ETF 的 ADS/BAS、法国 ETF 的 ACA/SAF），
       交易时段是北京 16:00~次日 00:30，17:08 抓回来的「今天」就是盘中价：
       12-02 那轮 14 只欧股全被写成了 10:08 CET 的报价。日期 >= 北京今天的
       一律剔掉——正常收盘后抓，最后一根只会是昨天或更早。 */
    const bj = new Date(Date.now() + 8 * 3600 * 1000);
    const today = bj.getUTCFullYear() * 10000 + (bj.getUTCMonth() + 1) * 100 + bj.getUTCDate();
    let cut = 0;
    while (cut < bars.length && bars[bars.length - 1 - cut][0] >= today) cut++;
    if (cut) bars = bars.slice(0, bars.length - cut);
    if (!bars.length) return bars;
    const hhmm = bj.getUTCHours() * 100 + bj.getUTCMinutes();
    if (hhmm >= 500) return bars;
    const y = new Date(bj.getTime() - 24 * 3600 * 1000);
    const ymd = y.getUTCFullYear() * 10000 + (y.getUTCMonth() + 1) * 100 + y.getUTCDate();
    if (bars.length && bars[bars.length - 1][0] === ymd) {
      const t = bars.slice(0, -1);
      return t.length ? t : bars;
    }
    return bars;
  }
  else if (!closeAt) {
    if (/^(sh|sz|bj)/.test(sym)) closeAt = 1505;      // 15:00 收盘，留 5 分钟
    else if (sym.startsWith('hk')) closeAt = 1615;    // 16:00 收市竞价，留 15 分钟
    else return bars;
  }
  const bj = new Date(Date.now() + 8 * 3600 * 1000);
  const hhmm = bj.getUTCHours() * 100 + bj.getUTCMinutes();
  if (hhmm >= closeAt) return bars;
  const ymd = bj.getUTCFullYear() * 10000 + (bj.getUTCMonth() + 1) * 100 + bj.getUTCDate();
  if (bars.length && bars[bars.length - 1][0] === ymd) {
    const t = bars.slice(0, -1);
    return t.length ? t : bars;
  }
  return bars;
}

async function grab(sym) {
  /* 东财偶发空包（同一只票连打三次，第一次空、二三两次正常），不是个别标的
     的问题：2026-11-28 抽样 20 只美股，单次成功率 100%，但并发跑到 8 的时候
     空包率能到 5~10%。所以主源给 3 次机会、退避拉长；腾讯/新浪只是兜底，
     各 1 次就够，省得一只烂票拖住整个队列。

     指数/期货多给两次：这两类走的是东财另一组后端，连接级失败（ECONNRESET /
     空回）比股票密。实测 14 个里 0.399006 第 3 次才通、104.CN00Y 第 2 次才通，
     按 3 次给会每天随机掉一两个，掉了又不会报错——只是那只的日线悄悄停在昨天。 */
  const idx = !!IDX_SECID[sym];
  /* 美股只给 1 次：内部已经枚举 5 个市场号，等于自带 5 次机会；外层再乘 3
     就是 15 发。A 股给 2 次，剩下的交给补抓轮。
     欧股也是 1 次：内部按 end 翻页，一页失败就换市场号，不再叠外层重试。 */
  const emTries = idx ? 5 : (sym.startsWith('gb_') ? 1 : 2);
  /* STK_SKIP_EM=1：整个跳过东财。东财是 IP 级封禁（2026-12-02 沙箱实测：
     同一个 secid 前一刻还能返回，连打十来个之后 http=000 连接直接断，
     BABA 这种正常票也一起挂），封着的时候每只还要空等 5×10 秒。
     应急手动补数时关掉，直接走腾讯/新浪。 */
  const SKIP_EM = process.env.STK_SKIP_EM === '1';
  /* 欧股没有兜底源：腾讯的 usXXX、新浪的 gb_ 都是美股代码空间，拿回来的
     注定是同名美股（DTE Energy / C3.ai / 雅诗兰黛），写进去就是整段错。
     宁可贵这轮空着，等东财恢复。 */
  const euOnly = isEU(sym);
  /* 美股指数（标普/道指/纳指/费半）先走新浪，东财退到第二位。
     2026-12-10 补 12-09 那轮实测：同样的 secid 组合下 100.NDX100 / 251.SOX
     已经切到 12-09，100.SPX / 100.DJI 还停在 12-08；而东财只要"有返回"
     就算成功，外层不会换源，于是标普和道指的日线每天悄悄停在昨天——覆盖率
     报表还是 14/14 满分。新浪 US_MinKService 对这四个 .INX/.NDX/.DJI/.SOX
     收盘价与东财逐个吻合（12-08 SPX 7257.08 两家一模一样），直接当主源。 */
  const sinaIdx = !!IDX_SINA_US[sym];
  const tries = [
    ...(sinaIdx ? [{ f: () => fromSinaUS(sym), n: 2, gap: 300, check: false }] : []),
    /* 欧股先走 CNBC：东财 185/186 的限流按分钟计，40 只一轮就能打满，
       12-10 的数据因此两轮只补进 7 只和 4 只。CNBC 每只只发 1 个请求，
       两轮重试仍失败才回东财。 */
    ...(euOnly && EU_CNBC[sym] ? [{ f: () => fromCNBC(sym), n: 2, gap: 800, check: euOnly }] : []),
    ...(SKIP_EM ? [] : [{ f: () => fromEastmoney(sym), n: euOnly ? 1 : emTries, gap: 300, check: euOnly }]),
    ...(euOnly ? [] : [
      { f: () => fromTencent(sym), n: 1, gap: 0 },
      /* 美股走新浪专用接口，不是 A 股那个（域名、字段名、symbol 规则全不同）。
         只有这个源要做同名校验——它是唯一可能拿回「同名不同股」的。 */
      {
        f: () => (sym.startsWith('gb_') ? fromSinaUS(sym) : fromSina(sym)),
        n: 1,
        gap: 0,
        check: sym.startsWith('gb_'),
      },
    ]),
  ];
  for (const t of tries) {
    for (let k = 0; k < t.n; k++) {
      try {
        const bars = await t.f();
        if (bars && bars.length) {
          const out = dropUnclosed(sym, toShares(sym, bars));
          if (t.check && !sameInstrument(sym, out)) continue;
          /* 美股：东财 / 新浪都可能比腾讯慢一天，补最后一根（只补一根，
             历史仍用主源，避免两家的复权口径混在一段里）。欧股不能补——
             腾讯 usDTE 是 DTE Energy，不是德国电信。 */
          if (sym.startsWith('gb_') && !isEU(sym)) await patchLastFromTencent(sym, out);
          return out;
        }
      } catch (e) { /* 换下一次 / 下一个源 */ }
      if (k + 1 < t.n) await sleep(t.gap * (k + 1));
    }
  }
  return null;
}

/* ---------------------------------------------------------------- 主流程 */
async function main() {
  mkdirSync(OUT_DIR, { recursive: true });

  if (ARGV.includes('--universe')) {
    console.log('重建清单…');
    /* hs_a 本身已经含北交所（5580 里 357 只是 bj），再并 hs_bjs 会重复一遍，
       5937 里白白多重抓 357 只。按 symbol 去重，顺带兜住两边都收的极端情况。 */
    const seen = new Set();
    const a = [];
    for (const x of [...await sinaList('hs_a'), ...await sinaList('hs_bjs')]) {
      if (seen.has(x.s)) continue;
      seen.add(x.s);
      a.push(x);
    }
    const u = { a, gen: new Date().toISOString().slice(0, 10) };
    /* 指数/期货是写死的 14 个，不依赖任何外部接口，每次重建都照写一遍 */
    u.ix = Object.keys(IDX_SECID).filter((k) => !k.startsWith('ft_'))
      .map((s) => ({ s, n: IDX_NAME[s] }));
    u.ft = Object.keys(IDX_SECID).filter((k) => k.startsWith('ft_'))
      .map((s) => ({ s, n: IDX_NAME[s] }));
    if (ARGV.includes('--hk-us')) {
      const base = process.env.STK_BASE || 'https://etf-board.iniestao.workers.dev';
      const { hk, us } = await holdSyms(base);
      /* 补上隔夜清单里有、跨境 ETF 成分里没有的那几只 */
      const have = new Set(us.map((x) => x.s));
      let added = 0;
      for (const c of EXTRA_US) {
        const s = 'gb_' + c;
        if (have.has(s)) continue;
        us.push({ s, n: c.toUpperCase() });
        added++;
      }
      if (added) console.log('  补隔夜缺口美股', added, '只');
      /* 德国/法国 ETF 的成分是欧洲本地代码，混在 us 里会被当美股抓（DTE →
         DTE Energy、AI → C3.ai）。按 eu_syms.json 切出来单独一段。 */
      const eu = us.filter((x) => isEU(x.s));
      const usOnly = us.filter((x) => !isEU(x.s));
      u.hk = hk; u.us = usOnly;
      if (eu.length) u.eu = eu;
      console.log('  港股', hk.length, '只 / 美股', usOnly.length, '只 / 欧股', eu.length, '只');
    } else if (existsSync(UNIVERSE)) {
      /* 不带 --hk-us 重建时把上一版的港美原样带过来。否则清单里一消失，
         那些 bin 还在 stk-data 分支上、前端却永远点不到，成了死数据。 */
      const old = JSON.parse(readFileSync(UNIVERSE, 'utf8'));
      if (old.hk) u.hk = old.hk;
      if (old.us) u.us = old.us;
      if (old.eu) u.eu = old.eu;
      console.log('  沿用上一版港美：港股', (u.hk || []).length,
        '/ 美股', (u.us || []).length, '/ 欧股', (u.eu || []).length);
    }
    writeFileSync(UNIVERSE, JSON.stringify(u));
    console.log('写入', UNIVERSE, 'A股', a.length, '合计',
      ((u.a || []).length + (u.hk || []).length + (u.us || []).length
        + (u.eu || []).length + (u.ix || []).length + (u.ft || []).length), '只');
    return;
  }

  let list;
  if (ARGV.includes('--only')) {
    const i = ARGV.indexOf('--only');
    const raw = (ARGV[i + 1] && !ARGV[i + 1].startsWith('--')) ? ARGV[i + 1]
      : (process.env.STK_ONLY || '');
    list = raw.split(',').filter(Boolean).map((s) => ({ s: s.trim(), n: s.trim() }));
  } else if (ARGV.includes('--market')) {
    /* 只抓一个市场。存在的理由：美股收盘是北京 05:00（冬令时）/ 04:00（夏令时），
       白天 18:00 那轮永远抓不到当天，所以另开一条 05:00 的流水线只跑美股
       （见 .github/workflows/update-us.yml）。排序仍按 state 里的 pdate
       从旧到新：东财对美股有每轮约 460 只的配额，欠账最久的先抓。
       eu 单独一档：欧洲收盘是北京 00:30，也在 05:00 这批里跑，但走 186/185，
       不能和美股混在一个 secid 空间里抓。 */
    const m = (ARGV[ARGV.indexOf('--market') + 1] || '').toLowerCase();
    if (!['a', 'hk', 'us', 'eu'].includes(m)) throw new Error('--market 只支持 a / hk / us / eu');
    if (!existsSync(UNIVERSE)) throw new Error('缺 ' + UNIVERSE + '，先跑 --universe');
    const u = JSON.parse(readFileSync(UNIVERSE, 'utf8'));
    const st = (() => {
      try { return JSON.parse(readFileSync('dist/stk/state.json', 'utf8')).s || {}; }
      catch (e) { return {}; }
    })();
    /* eu 单独一段；老清单还没有 u.eu 时，按 eu_syms.json 从 us 里现切，
       保证 --market us 不会顺手把欧股当美股抓一遍。 */
    const euArr = (u.eu && u.eu.length) ? u.eu : (u.us || []).filter((x) => isEU(x.s));
    const euSet = new Set(euArr.map((x) => x.s));
    const usArr = (u.us || []).filter((x) => !euSet.has(x.s));
    const arr = (m === 'us' ? usArr : m === 'eu' ? euArr : m === 'hk' ? u.hk : u.a) || [];
    list = arr.slice().sort((x, y) => (st[x.s] ? st[x.s][0] : 0) - (st[y.s] ? st[y.s][0] : 0));
    console.log('只抓 ' + m + '：' + list.length + ' 只');
  } else {
    if (!existsSync(UNIVERSE)) throw new Error('缺 ' + UNIVERSE + '，先跑 --universe');
    const u = JSON.parse(readFileSync(UNIVERSE, 'utf8'));
    /* 顺序有讲究。东财跑到一定量之后会成片失败：2026-12-01 10:02 那轮，
       前 6252 个请求（A 股 + 港股）100% 成功，后面的美股直接掉到 9.4%。
       所以把「只有东财一个源」的放前面——指数 14 只、美股 830 只（腾讯的
       美股日线只给首尾两根，撑不起 520 根）；A 股放最后，它有三个源，
       东财挂了还有新浪兜底。 */
    /* 缺口优先：同一市场内，state 里 pdate 老的排前面。东财对美股日线的
       配额大约每轮 460 只（12-01 实测 460 成 / 370 挂），固定顺序下永远是
       同一批倒霉——370 只连停两天、其中 260 只停了三天。欠账最久的先抓，
       两三轮就能抹平，不会再越攒越多。指数/期货不进排序：只有东财一源，
       而且必须每轮都新，排在绝对最前。 */
    const st = (() => {
      try { return JSON.parse(readFileSync('dist/stk/state.json', 'utf8')).s || {}; }
      catch (e) { return {}; }
    })();
    const stale = (arr) => arr.slice().sort((x, y) => {
      const a = st[x.s] ? st[x.s][0] : 0;
      const b = st[y.s] ? st[y.s][0] : 0;
      return a - b;
    });
    list = [
      ...(u.ix || []), ...(u.ft || []),
      ...stale(u.us || []),
      ...stale(u.hk || []),
      ...stale(u.a || []),
    ];
  }
  /* 美股只归 05:00 的 update-us。这条线在北京 18:00 跑（美东 05:00 盘前），
     而 GitHub 的 schedule 经常延迟几个小时——2026-12-04 那轮延迟 8h27m，
     实际跑到美东 14:47 盘中，把辉瑞 28.77 的盘中价写进了当日分片；次日
     收盘价 28.86 对不上（差 0.31% > SHIFT_TOL），直接触发 516 只整段替换、
     分片从 1MB 涨到 18.5MB。--skip-us 把美股从这条线摘掉。 */
  if (ARGV.includes('--skip-us')) {
    const before = list.length;
    list = list.filter((x) => !x.s.startsWith('gb_'));
    console.log('  --skip-us：跳过美股 ' + (before - list.length) + ' 只');
  }
  const limAt = ARGV.indexOf('--limit');
  if (limAt >= 0) list = list.slice(0, +ARGV[limAt + 1] || 300);

  console.log('抓', list.length, '只的日线…');
  const t0 = Date.now();
  const NAME = new Map(list.map((x) => [x.s, x.n]));
  const marketOf = (s) => (/^(sh|sz|bj)\d{6}$/.test(s) ? 'a'
    : s.startsWith('hk') ? 'hk' : isEU(s) ? 'eu' : s.startsWith('gb_') ? 'us' : 'idx');
  const save = (s, bars) => writeFileSync(join(OUT_DIR, s + '.json'),
    JSON.stringify({ s, n: NAME.get(s) || s, r: bars }));

  let ok = 0, lastReport = 0;
  let fails = [];
  /* 欧股批次单独降并发：东财 186/185 的后端对并发很敏感，8 只同时翻页
     会成片超时（2026-12-08 22:03 那轮 40 只 0 成功，而 3 只 8 并发一次过）。
     每只本来就要翻 9 页，2 并发已经够快。 */
  const euList = list.length > 0 && list.every((x) => isEU(x.s));
  /* 60 秒停一次只针对东财翻页（EU_REBUILD 会翻满 16 页，40 只 × 16 页必被
     限流）。日常增量走 CNBC，每只 1 个请求，不需要停——2026-12-11 换源前
     这里写的是 euList，导致 40 只 CNBC 也要陪跑 8 分钟。 */
  const euHeavy = euList && process.env.EU_REBUILD === '1';
  const drain = async (queue, conc, deadline = Infinity) => {
    let j = 0, euDone = 0;
    const still = [];
    await Promise.all(Array.from({ length: conc }, async () => {
      while (j < queue.length) {
        if (Date.now() > deadline) {
          while (j < queue.length) still.push(queue[j++]);
          break;
        }
        const s = queue[j++];
        const bars = await grab(s);
        if (bars && bars.length) {
          save(s, bars);
          ok++;
          if (ok % 500 === 0 && ok !== lastReport) {
            lastReport = ok;
            console.log('  ' + ok + '/' + list.length + '  ' + ((Date.now() - t0) / 1000).toFixed(0) + 's');
          }
        } else { still.push(s); }
        /* 欧股：东财 185/186 有「每分钟请求数」硬限流。实测同一批里
           5 只 × 9 页 = 45 个请求全过，40 只 × 9 页 = 360 个请求全挂
           （2026-12-08 22:34 那轮 0/40，前 4 分钟就耗尽配额）。
           全量重建时每 5 只停 1 分钟等配额恢复；日常 1 页 × 40 只
           只有 40 个请求，不需要停。 */
        euDone++;
        if (euHeavy && euDone % 5 === 0 && j < queue.length) await sleep(60000);
        else await sleep(euList ? 600 : GAP);
      }
    }));
    return still;
  };

  fails = await drain(list.map((x) => x.s), euList ? 2 : CONC);

  /* 补抓：东财的失败绝大多数是连接层（fetch failed / ECONNRESET），
     连着三发全挂、隔几秒换条连接往往就通。2026-12-01 那轮 1160 只失败里，
     北交所之外还有 800 多只属于这一类，不补抓等于白扔。 */
  const retryUntil = Date.now() + 8 * 60 * 1000;
  for (let round = 1; round <= 2 && fails.length; round++) {
    console.log('  补抓第 ' + round + ' 轮：' + fails.length + ' 只，等 ' + round * 3 + 's');
    await sleep(3000 * round);
    const before = fails.length;
    // job 只有 45 分钟，第一轮最坏能吃掉 30 分钟，补抓给 8 分钟封顶，
    // 到点没轮到的算失败，留时间给 compute 和推送
    fails = await drain(fails, euList ? 1 : Math.max(4, Math.floor(CONC / 2)), retryUntil);
    console.log('    追回 ' + (before - fails.length) + ' 只，仍失败 ' + fails.length);
  }

  const failSet = new Set(fails);
  const byMarket = {};
  for (const x of list) {
    const m = marketOf(x.s);
    byMarket[m] ||= { ok: 0, bad: 0 };
    byMarket[m][failSet.has(x.s) ? 'bad' : 'ok']++;
  }
  const cover = (list.length - fails.length) / list.length;
  const rate = (m) => {
    const v = byMarket[m] || { ok: 0, bad: 0 };
    const n = v.ok + v.bad;
    return n ? v.ok / n : 1;
  };
  /* A 股和港股是核心：它们决定「点开一只票能不能看到 K 线」。
     美股/指数是附加（隔夜面板），挂了只影响那几张卡，不该拖整轮下水。
     美股没有第二个源——腾讯 usfqkline 只返回上市首日和最新一根，实测
     两行，够不上 520 根——所以东财那边的美股后端一抖就是几十个点。 */
  const coreRate = Math.min(rate('a'), rate('hk'));
  const lowAny = ['a', 'hk', 'us', 'eu', 'idx'].some((m) => rate(m) < 0.98);
  mkdirSync('dist/stk', { recursive: true });
  writeFileSync('dist/stk/coverage.json', JSON.stringify({
    total: list.length, ok: list.length - fails.length, bad: fails.length,
    cover: +cover.toFixed(4), core: +coreRate.toFixed(4), low: lowAny,
    byMarket, fails: fails.slice(0, 500),
  }));

  console.log('完成：成功', list.length - fails.length, '失败', fails.length,
    '覆盖率', (cover * 100).toFixed(1) + '%',
    '核心市场', (coreRate * 100).toFixed(1) + '%',
    '耗时', ((Date.now() - t0) / 1000).toFixed(0) + 's');
  for (const [m, v] of Object.entries(byMarket)) {
    const n = v.ok + v.bad;
    console.log('  ' + m + '：' + v.ok + '/' + n + ' (' + (v.ok / n * 100).toFixed(1) + '%)'
      + (v.bad ? '  失败样本 ' + fails.filter((s) => marketOf(s) === m).slice(0, 8).join(' ') : ''));
  }

  /* 判死只看 A 股 + 港股：低于 85% 才是上游整体挂了。美股/指数再烂也只
     发警告——2026-12-01 那两轮就是被美股拖到 89.3%、83.7%，把 A 股 100%
     的数据一起埋了。能不能重打基线由 workflow 读 coverage.json 的 low 决定。 */
  if (coreRate < 0.85) {
    console.error('::error::A股/港股覆盖率 ' + (coreRate * 100).toFixed(1) + '% < 85%，本轮不产出');
    process.exit(2);
  }
  if (lowAny) {
    console.log('::warning::有市场覆盖率 < 98%，本轮只发增量、不重打基线');
  }
}

await main();
