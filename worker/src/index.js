import { HTML } from './page.js';
import { stkPatchRows } from './stk1.js';
import { IDX_GROUPS } from './idx_data.js';
import { MKT_HIST } from './mkt_hist.js';
import { MKT_IND_NAMES, MKT_IND_OF, MKT_IND_MEM, MKT_STK_NAME } from './mkt_ind.js';
import { SENTI_HIST } from './senti_hist.js';
import { SENTI_BASE } from './senti_base.js';

/**
 * ETF 全市场行情 API —— Cloudflare Worker
 * =========================================
 * 覆盖境内上市全部 ETF（1700+ 只，含跨境/债券/货币/商品）
 *
 * 【CPU 预算约束】
 * Cloudflare Workers 免费版只有 10ms CPU / 请求。实测在 Worker 里
 * JSON.parse 全量(0.6MB) 3.4ms + 分类1717次 10.3ms + 排序 1.2ms ≈ 15ms，
 * 必然触发 1102 错误。因此本 Worker 刻意「零解析」：
 *   - 只把上游 20 页文本拼成一个 JSON 数组字符串直接透传（实测 0.7ms）
 *   - 字段映射、分类、排序、筛选全部交给浏览器（浏览器没有 CPU 限制）
 *
 * 【多源竞速 + 自动降级】
 *   东财 push2delay（带 IOPV/溢价率） vs 新浪 etf_hq_fund（全量稳定）
 *   并发发起，先返回且条数有效的胜出，败者静默丢弃。
 *
 * 路由：
 *   GET  /                    前端页面（带 ETag，需口令）
 *   POST /__auth              口令登录，成功后种 Cookie（唯一免口令的入口）
 *   GET  /__out               退出登录，清 Cookie
 *   GET  /api/all             全市场原始数据（透传）
 *   GET  /api/quote?codes=    自选批量（东财 ulist，失败返回 ok:false）
 *   GET  /api/probe           多源自检
 *   GET  /api/hist?code=      单只历史二进制（R2 透传，需绑定 BUCKET）
 *   GET  /api/watch           读云端自选（需绑定 KV）
 *   POST /api/watch           写云端自选，body {"list":["510300",...]}
 *   GET  /api/status          部署自检：R2/KV 绑定状态、历史数据日期
 *
 * 【访问控制】除 /__auth 外全部需要口令（env.ACCESS_PASS），
 * 细节见下方「访问门禁」一节。没配 ACCESS_PASS 时整站拒绝服务，宁可不给也不裸奔。
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const TTL = 5;              // 边缘缓存秒数
const EM_TIMEOUT = 2800;    // 东财竞速超时
const SINA_PAGES = 20;      // 1717 只约需 18 页
const MIN_ROWS = 100;       // 认定某源有效的最少条数（防止半页空响应被当成成功）
const GOOD_ROWS = 1500;     // 超过这个数才算「完整快照」，先到可以直接采信
const WAIT_TOTAL = 6000;    // 先到者不完整时，等另一个源的上限

// ---- 全市场快照的三层缓存 ----
// 起因：东财对机房 IP 直接 502，全部压力落到新浪；而新浪 20 页从 Cloudflare
// 出口打过去实测要 43 秒（沙箱侧只要 2 秒），任何「一次请求内拉完」的写法都
// 必然撞超时，页面就整块空白。现在改成：只用缓存回答，刷新放后台。
const ALL_TTL = 60;                 // 边缘缓存有效期（秒）
/* 「多久算新鲜」只该用来判断**兜底快照**还能不能直接端出去，不能拿来当主数据源。
   曾经设成 12 分钟（想跟 10 分钟的写盘间隔对齐），结果 09:49 写过快照之后，
   直到 10:01 每次缓存 miss 都把这份 12 分钟前的数据当新鲜货返回——盘中看到的是
   十几分钟前的价格，这是致命的。
   现在 90 秒：只要快照超过一个边缘缓存周期（60 秒），就一定会去抢一次上游。 */
const ALL_FRESH_MS = 90 * 1000;
// 为什么是 3 分钟而不是 60 秒：16:00 那次线上自检，新浪 20 页 6 秒内就回来了；
// 17:50 再测要 43 秒。中间唯一的变量就是新加的 60 秒轮询把请求量放大了一个量级，
// 撞上游限流。既然自选已经走腾讯 5 秒实时，全市场 3 分钟够用，先把压力降下来。
const ALL_BUDGET = 22000;           // 冷启动时同步等上游的硬上限
const ALL_KV = 'all-last-v1';       // KV 里最近一次成功快照
const ALL_KV_GAP = 10 * 60 * 1000;  // KV 最少间隔 10 分钟写一次。
// 原来 2 分钟 → 一天 720 次写，单它一项就吃掉免费额度（1000 写/天）的七成。
// 这份快照只是「边缘缓存 miss 时的兜底」，常规访问走 60 秒的边缘缓存，10 分钟足够。
const SINA_ABORT = 9000;            // 新浪单页超时
const SINA_CONC = 6;                // 新浪并发页数（20 个并发会被对端限速）

// ---------------------------------------------------------------- 东财全量
async function emPage(pn) {
  const qs = new URLSearchParams({
    pn: String(pn), pz: '100', po: '1', np: '1',
    ut: 'bd1d9ddb04089700cf9c27f6f7426281',
    fltt: '2', invt: '2', wbp2u: '|0|0|0|web', fid: 'f12',
    fs: 'b:MK0021,b:MK0022,b:MK0023,b:MK0024,b:MK0827',
    fields: 'f2,f3,f6,f8,f10,f12,f14,f15,f16,f17,f18,f441',
  });
  const r = await fetch('https://push2delay.eastmoney.com/api/qt/clist/get?' + qs, {
    headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' },
  });
  if (!r.ok) throw new Error('EM HTTP ' + r.status);
  const j = await r.json();
  const d = j && j.data;
  if (!d || !d.diff) throw new Error('EM empty');
  return { total: d.total || 0, diff: Array.isArray(d.diff) ? d.diff : Object.values(d.diff) };
}

async function fetchEM() {
  const first = await emPage(1);
  if (!first.diff.length) throw new Error('EM no rows');
  const pages = Math.min(Math.ceil((first.total || 100) / 100), 24);
  let all = first.diff;
  if (pages > 1) {
    /* 单页失败以前是 .catch(()=>[]) 静默吞掉：那份快照少 100 只，但条数仍在
       GOOD_ROWS 之上，于是被当成「完整」端出去——用户看到的就是「同指数写着
       10 只，点开只有 5 只」。先给每页两次重试，还失败就整份丢弃：
       半份快照比旧快照更坑，旧快照至少是自洽的。 */
    const rest = await Promise.all(
      Array.from({ length: pages - 1 }, (_, i) =>
        emPageRetry(i + 2).then((x) => x.diff).catch(() => null))
    );
    const holes = rest.filter((r) => r === null).length;
    if (holes) throw new Error('EM ' + holes + '/' + pages + ' 页失败，整份丢弃');
    for (const rs of rest) all = all.concat(rs);
  }
  // 透传格式：{src, ts, n, raw}，raw 为东财原始 diff 数组
  return JSON.stringify({ src: 'eastmoney', n: all.length, raw: all });
}

/** 单页带退避重试。东财限流是「偶发 502/空响应」，原地重试一次多半就回来了 */
async function emPageRetry(pn) {
  let last;
  for (let k = 0; k < 3; k++) {
    try {
      return await emPage(pn);
    } catch (e) {
      last = e;
      if (k < 2) await new Promise((r) => setTimeout(r, 150 + k * 350));
    }
  }
  throw last;
}

// ---------------------------------------------------------------- 新浪全量
async function sinaPage(p) {
  const url = 'https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/'
    + 'Market_Center.getHQNodeData?page=' + p
    + '&num=100&sort=symbol&asc=1&node=etf_hq_fund&symbol=&_s_r_a=page';
  // 单页偶发失败会让总数少 100 只（1717 → 1617），而 1617 仍高于完整性阈值，
  // 于是残缺结果被当成完整快照、静默上线。重试一次的成本远低于此，所以在这里堵住。
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' },
        // 单页必须有超时：没有它，一页卡住会把整次刷新拖到 40 秒以上，
        // 而 Worker 的请求是有墙钟上限的，超了连兜底逻辑都跑不到。
        signal: AbortSignal.timeout(SINA_ABORT),
      });
      if (!r.ok) throw new Error('SINA HTTP ' + r.status);
      const t = (await r.text()).trim();
      // 空页是正常的（末页之后），不重试
      if (!t || t === 'null' || t === '[]') return '';
      return t.slice(1, -1);   // 去掉外层 []
    } catch (e) {
      if (attempt >= 2) throw e;   // 最多 3 次，退避 120/300ms
      await new Promise((res) => setTimeout(res, attempt === 0 ? 120 : 300));
    }
  }
}

/** 并发上限 worker pool：20 页一次性打出去会被对端当成攻击，反而更慢 */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const k = next++;
      if (k >= items.length) return;
      out[k] = await fn(items[k]).catch(() => '');
    }
  });
  await Promise.all(runners);
  return out;
}

async function fetchSina() {
  const pages = Array.from({ length: SINA_PAGES }, (_, i) => i + 1);
  const parts = await mapLimit(pages, SINA_CONC, sinaPage);
  /* 末尾的空页是正常的（页数给多了），**中间**的空页说明那 100 只没拿到。
     以前这种空洞被静默接受，快照条数只掉 100、仍过 GOOD_ROWS 闸门，
     页面就少了一百只而且看不出来。有洞就整份丢弃，让上层用旧快照。 */
  let last = -1;
  for (let i = 0; i < parts.length; i++) if (parts[i]) last = i;
  const holes = parts.slice(0, Math.max(last, 0)).filter((t) => !t).length;
  if (holes) throw new Error('SINA ' + holes + ' 页空洞，整份丢弃');
  const inner = parts.filter(Boolean).join(',');
  if (!inner) throw new Error('SINA empty');
  // 关键：不做 JSON.parse，直接拼成 {src,...,raw:[...]} 的文本
  return '{"src":"sina","n":' + countRows(inner) + ',"raw":[' + inner + ']}';
}

// 粗略数条数（不算 CPU 大头的 JSON.parse）：每条记录以 '{"symbol"' 开头
function countRows(s) {
  let n = 0, i = 0;
  while ((i = s.indexOf('{"symbol"', i)) !== -1) { n++; i += 9; }
  return n;
}

// ---------------------------------------------------------------- 缓存适配
/**
 * 跨运行时缓存层。
 *   Cloudflare Workers : caches.default（全局默认缓存）
 *   Deno Deploy        : caches.open(name)（只有命名缓存，没有 default）
 * 两者都是 Web Cache API，match/put 语义一致，所以适配一层即可。
 * 都不可用时返回 null，代码退化为「仅进程内 L1 缓存」。
 */
let _cacheP = null;
function getCache() {
  if (typeof caches === 'undefined') return Promise.resolve(null);
  if (!_cacheP) {
    _cacheP = (async () => {
      try {
        if (caches.default) return caches.default;                    // Cloudflare
        if (typeof caches.open === 'function') return await caches.open('etf-board-v1'); // Deno
      } catch (e) { /* 降级到无缓存 */ }
      return null;
    })();
  }
  return _cacheP;
}

// ---------------------------------------------------------------- 竞速
let L1 = { ts: 0, body: null };

async function loadAll() {
  const now = Date.now();
  if (L1.body && now - L1.ts < TTL * 1000) return L1.body;

  // 两个源同时打，不串行——串行会让首屏白等一个源的往返
  const emP = fetchEM().catch(() => null);
  const snP = fetchSina().catch(() => null);

  // 先到者只有在「看起来是完整快照」时才直接采信。
  //
  // 之前只要 >= MIN_ROWS 就先到先赢，结果东财被限流、只回了 600 条时
  // 也能秒杀新浪的 1717 条，页面直接少三分之二标的。机房 IP 下几乎必现。
  // 现在改成：不完整就继续等另一个源，最后取条数多的；都等不到才退而求其次。
  const early = await withTimeout(Promise.race([emP, snP]), EM_TIMEOUT);

  let body = null;
  if (early && rowsOf(early) >= GOOD_ROWS) {
    body = early;
  } else {
    const both = await withTimeout(Promise.all([emP, snP]), WAIT_TOTAL);
    body = pickBest(both) || (rowsOf(early) >= MIN_ROWS ? early : null);
  }

  if (!body) throw new Error('所有行情源均不可用');
  L1 = { ts: now, body };
  return body;
}

// ---------------------------------------------------------------- 全市场：缓存优先
// 快照外层加 ts（毫秒），前端据此显示「数据时间」并判断是不是旧数据。
// 用字符串拼接而不是 JSON.parse：600KB 解析在 Worker 里是实打实的 CPU 开销。
function withMeta(body, ts, stale) {
  return '{' + '"ts":' + ts + (stale ? ',"stale":1' : '') + ',' + body.slice(1);
}
function tsOf(body) {
  const m = /^\{"ts":(\d+)/.exec(body || '');
  return m ? +m[1] : 0;
}

const ALL_CACHE_KEY = 'https://etf.internal/all-v1';

async function kvGetAll(env) {
  try {
    if (!env || !env.WATCH) return null;
    return await env.WATCH.get(ALL_KV);
  } catch (e) { return null; }
}
async function kvPutAll(env, body) {
  try {
    if (env && env.WATCH && kvWriteAllowed('all-snap')) await env.WATCH.put(ALL_KV, body);
  } catch (e) { /* KV 写失败不影响本次响应 */ }
}

function allResp(body, stale) {
  return new Response(body, {
    headers: {
      ...CORS,
      'X-All-Stale': stale ? '1' : '0',
      'Cache-Control': 'public, max-age=' + (stale ? 5 : ALL_TTL),
    },
  });
}

/** 后台刷新：拉一次全量，写 KV（限频）和边缘缓存。失败时静默，旧的继续用 */
async function refreshAll(env, cache) {
  const body = await loadAll();
  const ts = Date.now();
  const out = withMeta(body, ts, false);
  const prev = await kvGetAll(env);
  if (!prev || ts - tsOf(prev) > ALL_KV_GAP) await kvPutAll(env, out);
  if (cache) {
    try {
      await cache.put(ALL_CACHE_KEY, new Response(out, {
        headers: { ...CORS, 'Cache-Control': 'public, max-age=' + ALL_TTL },
      }));
    } catch (e) { /* 缓存写入失败不影响主流程 */ }
  }
  return out;
}

async function serveAll(env, ctx) {
  const cache = await getCache();
  const now = Date.now();

  // 1. 边缘缓存：60 秒内的请求直接命中，不打上游
  if (cache) {
    try {
      const hit = await cache.match(ALL_CACHE_KEY);
      if (hit) return hit;
    } catch (e) { /* 缓存不可用时降级 */ }
  }

  // 2. KV 里最近一次成功快照（跨 isolate、跨实例，冷启动也有货）
  const last = await kvGetAll(env);
  const age = last ? now - tsOf(last) : Infinity;

  if (last && age < ALL_FRESH_MS) return allResp(last, false);

  // 3. 有旧数据但过期：先给后台刷新 5 秒的机会，抢到新的就直接给新的；
  //    抢不到（上游慢/挂）立刻回落旧的，绝不让用户为一个 43 秒的上游干等。
  if (last) {
    const job = refreshAll(env, cache).catch(() => null);
    const fresh = await Promise.race([
      job,
      new Promise((res) => setTimeout(() => res(null), 5000)),
    ]);
    if (fresh) return allResp(fresh, false);
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(job);
    else await job;
    return allResp(withMeta(last, tsOf(last), true), true);
  }

  // 4. 一份都没有（全新部署/首次访问）：只能同步等，但要设上限
  try {
    const body = await withTimeout(refreshAll(env, cache), ALL_BUDGET);
    if (!body) throw new Error('行情源响应超时');
    return allResp(body, false);
  } catch (e) {
    // retry:1 让前端知道「过一会儿重试」比「数据有问题」更准确
    return json({ ok: false, error: String(e.message || e), retry: 1 });
  }
}

// ---------------------------------------------------------------- 板块成交额日档
/* 为什么需要它：板块地图只显示「今天谁强」，回答不了「钱是在进还是在出」。
   要看后者必须跟昨天比，而盘中拿今天的累计额直接比昨天全天，是被时间进度污染的
   ——10:30 的 3 亿跟昨天的 8 亿不是一回事。

   为什么不用分钟线自己算昨日同期：新浪 minline 只有当天（kind=min 无日期参数），
   东财 trends2 在本项目里实测连不通（见 fetchMin 的注释）。没有历史分钟数据，
   「昨日同一时刻」这条路就堵死了。

   所以改用占比口径：板块成交额 ÷ 当日行业板块成交额合计。分子分母同时被时间进度
   放大，比值基本抵消掉。它衡量的不是「放了多大成交量」，而是「钱有多集中在这条线」。

   为什么让前端 POST 存档而不是服务端自己解析：全量快照是 600KB 的原始 JSON，
   在 Worker 里 parse 一次要吃掉不少 CPU；而且板块划分（SEC_DEF 关键词表）在
   page.js 里，服务端再复制一份就会两边漂移。前端算完只 POST 三十几个数字，成本可忽略。
   代价是「当天没人打开页面就缺一天」，5 日均值缺一两天不影响结论。

   2026-11-07 从 v1 升到 v2：板块成员变了（科创半导体/芯片/创新药 这类主题原先
   被 '科创' 前缀判成宽基，整块不进分子），半导体一天差 170 多亿。口径变了，
   旧记录不能混进均值，直接换 key 重新攒。

   同日再升到 v3：板块成交额改成「每个跟踪指数只算代表标的」，不再把同指数
   克隆的成交额相加（克隆倍数 1.1×~2.3×，半导体 39.8%→42.8%）。

   同日再升到 v4：板块从 12 格重划成 16 格（申万骨架 + 港股单列），键不一样了。

   同日再升到 v5：板块分成 A股/港股/跨境 三组，各组独立分母，键改成「组码/板块名」
   （A股和港股都有「医药」「消费」，只用板块名会互相覆盖）。 */

const SEC_DAILY_KEY = 'sec-daily-v6';
const SEC_DAILY_KEEP = 12;

/* /api/mkt 的 KV 快照从这一版起又回来了，但换了个用途：不再是「板块接口抽风」的
   兜底（那时上游是东财板块列表），而是「盘中逐只聚合断了」的兜底——给 5 分钟内
   算出来的那个数，比退回上一交易日收盘强。键叫 mkt-live-v1，见 serveMkt。 */

/**
 * 每日板块成交额日档。
 *
 * 曾经只有 KV 一份：前端收盘后打开页面才写一条，「今天没人开页面」就等于没记录。
 * 漏一天，资金箭头就跨两天比；漏几天，箭头直接消失。
 *
 * 现在主来源换成 data 分支的 sec_daily.json——GitHub Actions 每天 16:35 拉完全市场
 * 日线后顺手回算 90 天（pipeline/gen_sec_hist.mjs），不依赖任何人打开页面。
 * KV 退成兜底：Actions 挂了、文件还没发布时，至少还有前端现场记的那几条。
 */
async function loadSecDaily(env) {
  try {
    if (histSource(env)) {
      const a = await readAsset(env, 'sec_daily.json');
      if (a) {
        const j = JSON.parse(await a.text());
        if (j && Array.isArray(j.days) && j.days.length) {
          // 半小时边缘缓存：一天只变一次，没必要每次都穿透到 GitHub
          return json({ ok: true, days: j.days, src: 'data', last: j.last_trade_date }, 1800);
        }
      }
    }
  } catch (e) { /* 源文件读不到，往下走 KV */ }

  try {
    const raw = env && env.WATCH ? await env.WATCH.get(SEC_DAILY_KEY) : null;
    const days = raw ? JSON.parse(raw) : [];
    return json({ ok: true, days: Array.isArray(days) ? days : [], src: 'kv' }, 60);
  } catch (e) {
    return json({ ok: false, error: String(e.message || e) });
  }
}

async function saveSecDaily(request, env) {
  if (!env || !env.WATCH) return json({ ok: false, error: 'kv_not_bound' });
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ ok: false, error: 'bad_json' });
  }
  const d = String((body && body.d) || '');
  const s = body && body.s;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return json({ ok: false, error: 'bad_date' });
  if (!s || typeof s !== 'object' || Array.isArray(s)) return json({ ok: false, error: 'bad_sectors' });

  // 键名与成交额都做一次清洗：这个接口在前端跑，挡不住有人手搓。
  // 上限 64 个：分三组后是 18+8+约 6 格，键名形如「hk/港股互联网」（组码/板块名）。
  const clean = {};
  let n = 0;
  for (const k in s) {
    if (n++ > 64) break;
    const v = +s[k];
    if (!k || !isFinite(v) || v < 0) continue;
    clean[k.slice(0, 20)] = Math.round(v);
  }
  if (!Object.keys(clean).length) return json({ ok: false, error: 'empty' });

  try {
    const prev = await env.WATCH.get(SEC_DAILY_KEY);
    let days = prev ? JSON.parse(prev) : [];
    if (!Array.isArray(days)) days = [];
    // 同一天多次 POST 取最后一次：收盘后成交额只会增不会减，后到的更完整
    days = days.filter((x) => x && x.d !== d);
    const rec = { d, t: String((body && body.t) || '').slice(0, 5), s: clean };
    // 集中度/宽度（千分位）是可选的：老客户端不传，也就没有这两个字段，
    // 前端读到缺字段的日档会跳过——四象限的散点云少一个点，不影响别的。
    const cv = Math.round(+body.c), bv = Math.round(+body.b);
    if (isFinite(cv) && cv > 0 && cv <= 1000) rec.c = cv;
    if (isFinite(bv) && bv >= 0 && bv <= 1000) rec.b = bv;
    days.push(rec);
    days.sort((a, b) => (a.d < b.d ? -1 : 1));
    if (days.length > SEC_DAILY_KEEP) days = days.slice(-SEC_DAILY_KEEP);
    await env.WATCH.put(SEC_DAILY_KEY, JSON.stringify(days));
    return json({ ok: true, days: days.length });
  } catch (e) {
    return json({ ok: false, error: String(e.message || e) });
  }
}

// 只解析头部元信息，不解析 raw（避免 CPU 开销）
function safeParse(b) {
  if (typeof b !== 'string') return null;
  const m = b.match(/^\{"src":"(\w+)","n":(\d+),"raw":\[/);
  return m ? { src: m[1], n: parseInt(m[2], 10) } : null;
}

/** 给 promise 套一个上限；超时返回 fallback 而不是抛错（这里超时不算异常，只算「没等到」）*/
async function withTimeout(p, ms, fallback = null) {
  let t;
  try {
    return await Promise.race([
      p,
      new Promise((res) => { t = setTimeout(() => res(fallback), ms); }),
    ]);
  } finally {
    clearTimeout(t);
  }
}

/** 只看条数，不建对象 */
function rowsOf(b) {
  const j = b ? safeParse(b) : null;
  return j ? j.n : 0;
}

/** 多源候选里挑条数最多的；不足 MIN_ROWS 的一律丢弃 */
function pickBest(list) {
  let best = null, bestN = 0;
  for (const b of list || []) {
    const n = rowsOf(b);
    if (n >= MIN_ROWS && n > bestN) { best = b; bestN = n; }
  }
  return best;
}

// ---------------------------------------------------------------- 自选批量（东财 ulist）
async function fetchQuote(codes) {
  const secids = codes.map((c) => (c[0] === '5' || c[0] === '6' ? '1.' : '0.') + c).join(',');
  const qs = new URLSearchParams({
    secids, ut: 'bd1d9ddb04089700cf9c27f6f7426281', fltt: '2', invt: '2',
    fields: 'f2,f3,f6,f8,f12,f14,f15,f16,f17,f18,f441',
  });
  const r = await fetch('https://push2delay.eastmoney.com/api/qt/ulist.np/get?' + qs, {
    headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' },
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  const d = j && j.data;
  if (!d || !d.diff) throw new Error('empty');
  const diff = Array.isArray(d.diff) ? d.diff : Object.values(d.diff);
  return diff;
}

// ---------------------------------------------------------------- 历史数据源
/**
 * 历史数据有两个落脚点，优先级 R2 > GitHub 仓库：
 *
 *   R2     ：快，但开通要绑卡验身份（额度内不扣费，只是这道门槛）
 *   GitHub ：Actions 把 dist/hist 推到 data 分支，Worker 从 raw 读。
 *            完全免费、零配置，代价是回源慢一点，靠边缘缓存兜住
 *
 * 两者都没有时返回 null，页面把历史面板标成「未启用」，其余功能不受影响。
 */
function histSource(env) {
  if (env && env.BUCKET) return 'r2';
  if (env && env.HIST_BASE) return 'gh';
  return null;
}

/** 抹平 R2Object 与 fetch Response 的差异，只暴露 body / text / etag */
async function readAsset(env, key) {
  if (env && env.BUCKET) {
    const o = await env.BUCKET.get(key);
    if (!o) return null;
    return { body: o.body, text: () => o.text(), etag: o.httpEtag || null };
  }
  // 私有仓库：raw.githubusercontent.com 对匿名请求一律 404，必须走 API 取原始字节。
  // 配了令牌就走这条，没配说明仓库是公开的，走下面的 raw 直连。
  if (env.GITHUB_TOKEN) {
    try {
      const hit = await getViaApi(env, key);
      if (hit !== undefined) return hit;
    } catch (e) { /* 令牌失效或限流，降级到公开路径 */ }
  }

  const base = String(env.HIST_BASE).replace(/\/+$/, '');
  try {
    return await getFrom(base, key);
  } catch (e) {
    // raw.githubusercontent.com 在部分网络下会被阻断。jsDelivr 是同内容镜像，
    // 地址规则不同（gh/{owner}/{repo}@{branch}），能推导出来就自动切一次。
    const mirror = mirrorOf(base);
    if (!mirror) throw e;
    return await getFrom(mirror, key);
  }
}

/**
 * 用 GitHub Contents API 取原始字节。
 *
 * Accept: application/vnd.github.raw 让接口直接返回文件内容，
 * Worker 只做字节透传，不做 base64 解码——否则 36KB 的文件解一遍
 * 就要吃掉几十毫秒 CPU，免费版（10ms）直接超限。
 *
 * 返回 null 表示文件不存在，undefined 表示这条路径不适用（地址推不出 owner/repo）。
 */
async function getViaApi(env, key) {
  const base = String(env.HIST_BASE).replace(/\/+$/, '');
  const m = base.match(/^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (!m) return undefined;
  const url = 'https://api.github.com/repos/' + m[1] + '/' + m[2]
    + '/contents/' + key + '?ref=' + m[3];
  const r = await fetch(url, {
    headers: {
      Authorization: 'Bearer ' + env.GITHUB_TOKEN,
      Accept: 'application/vnd.github.raw',
      'User-Agent': 'etf-board-worker',
    },
    signal: AbortSignal.timeout(6000),
    cf: { cacheTtl: 1800, cacheEverything: true },
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('GitHub API ' + r.status);
  return { body: r.body, text: () => r.text(), etag: r.headers.get('etag') };
}

async function getFrom(base, key) {
  const r = await fetch(base + '/' + key, {
    // 3 秒还没下来就别等了，交给镜像
    signal: AbortSignal.timeout(3000),
    // 让 Cloudflare 边缘再兜一层，减少对上游的依赖
    cf: { cacheTtl: 1800, cacheEverything: true },
  });
  if (r.status === 404) return null;   // 确实没有这个文件，不用再试镜像
  if (!r.ok) throw new Error('上游 HTTP ' + r.status);
  return { body: r.body, text: () => r.text(), etag: r.headers.get('etag') };
}

/**
 * raw → jsDelivr 的地址换算：
 *   https://raw.githubusercontent.com/owner/repo/data
 *   → https://cdn.jsdelivr.net/gh/owner/repo@data
 * 不是 raw 地址就返回 null（比如用户直接填了 jsDelivr，就不需要再切）。
 */
function mirrorOf(base) {
  const m = base.match(/^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (!m) return null;
  return 'https://cdn.jsdelivr.net/gh/' + m[1] + '/' + m[2] + '@' + m[3];
}

// ---------------------------------------------------------------- 历史数据
/**
 * 取单只 ETF 的精简历史二进制。
 *
 * 为什么不在 Worker 里解 Parquet：单只 2.27MB / 165 列，zstd 解压这一步
 * 就会吃掉几百毫秒，而免费版只有 10ms CPU。所以 Actions 侧另导了一份
 * 定长二进制（近 500 天 × 17 字段，约 36KB），Worker 只做原样透传，
 * 解析交给浏览器——那边没有 CPU 配额。
 *
 * 缓存 6 小时：历史数据一天只变一次，没必要每次回源。
 */
async function serveHist(code, env, ctx) {
  if (!histSource(env)) {
    return json({ ok: false, code: 'NO_HIST', error: '未配置历史数据源' });
  }

  const KEY = 'hist-v1/' + code;
  const cache = await getCache();
  if (cache) {
    try {
      const hit = await cache.match(KEY);
      if (hit) return hit;
    } catch (e) { /* 无缓存继续回源 */ }
  }

  let obj;
  try {
    obj = await readAsset(env, 'hist/' + code + '.bin');
  } catch (e) {
    return json({ ok: false, code: 'HIST_ERR', error: '读取历史数据失败: ' + (e.message || e) });
  }
  if (!obj) return json({ ok: false, code: 'NOT_FOUND', error: '无此标的的历史数据' });

  const h = new Headers();
  if (obj.etag) h.set('ETag', obj.etag);
  h.set('Content-Type', 'application/octet-stream');
  h.set('Cache-Control', 'public, max-age=21600');
  h.set('Access-Control-Allow-Origin', '*');

  const resp = new Response(obj.body, { headers: h });
  if (cache) {
    try {
      const p = cache.put(KEY, resp.clone());
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p);
      else await p;
    } catch (e) { /* 写缓存失败不影响本次响应 */ }
  }
  return resp;
}

// ---------------------------------------------------------------- 个股日线（成分穿透）
/*
 * 成分面板里点一只票 → 看它的日 K。数据是提前算好的 ETH1 bin（与 ETF 同格式），
 * 这里只做两件事：把 bin 原样透传（/api/stkhist）、把基座之后新增的那几根补上
 * （/api/stkpatch）。合并放在前端——500×17 的数组在 Worker 里没有任何好处，
 * 而免费版只有 10ms CPU。
 *
 * 分发是「历史包 + 每日增量」：全量 5900 只约 210MB，每天整包推 data 分支
 * 会把仓库和网络都拖死；所以每周六重打一次 Release 基线包（沙箱首启下一次），
 * 平时每天只产一份几百 KB 的增量。
 */
const STK_SYM_RE = /^(?:sh|sz|bj)\d{6}$|^hk\d{5}$|^gb_[a-z][a-z0-9_]{0,7}$|^ix_[a-z0-9]{2,10}$|^ft_[a-z0-9]{2,10}$/;

/** 与 alpha/compute_stk.py 的 shard_of 必须完全一致：同一套 FNV-1a + 16 分片 */
function stkShard(sym) {
  let h = 2166136261;
  for (let i = 0; i < sym.length; i++) {
    h ^= sym.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 16;
}

async function serveStkHist(code, env, ctx) {
  const sym = String(code || '').toLowerCase();
  if (!STK_SYM_RE.test(sym)) return json({ ok: false, code: 'BAD_SYM', error: '代码格式不对' });
  if (!histSource(env)) {
    return json({ ok: false, code: 'NO_HIST', error: '未配置历史数据源' });
  }
  const KEY = 'stk-hist-v1/' + sym;
  const cache = await getCache();
  if (cache) {
    try {
      const hit = await cache.match(KEY);
      if (hit) return hit;
    } catch (e) { /* 无缓存继续回源 */ }
  }

  let obj;
  try {
    obj = await readStkAsset(env, 'stk/' + sym + '.bin', sym + '.bin');
  } catch (e) {
    return json({ ok: false, code: 'HIST_ERR', error: '读取个股日线失败: ' + (e.message || e) });
  }
  if (!obj) {
    return json({
      ok: false, code: 'NOT_FOUND',
      error: '该股日线还没生成（新上市或未收录），次周随基线包补齐；分时不受影响',
    });
  }

  const h = new Headers();
  if (obj.etag) h.set('ETag', obj.etag);
  h.set('Content-Type', 'application/octet-stream');
  h.set('Cache-Control', 'public, max-age=21600');
  h.set('Access-Control-Allow-Origin', '*');

  const resp = new Response(obj.body, { headers: h });
  if (cache) {
    try {
      const p = cache.put(KEY, resp.clone());
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p);
      else await p;
    } catch (e) { /* 写缓存失败不影响本次响应 */ }
  }
  return resp;
}

/**
 * 个股日线的文件单独放一个分支（stk-data）。
 *
 * 不能塞进 data 分支：那份是每天 force push 重建的，5571 个 bin 共 187MB，
 * 天天整包上传会把 Actions 和仓库都拖死。所以 bin 每周推到 stk-data 一次，
 * 每天的增量（457KB）仍走 data 分支——小文件不心疼。
 * 绑了 R2 时照旧优先 R2（dist 目录结构一致，路径都是 stk/...）。
 *
 * key 和 remote 是两套写法，不能合并：R2/本地按 dist 的目录结构存（stk/hk00700.bin），
 * 而 stk-data 分支是拿 mktemp 目录直接 git init 推上去的，bin 全在**分支根目录**
 * （hk00700.bin）。混用的后果是线上永远 NOT_FOUND、本地一切正常——2026-11-28
 * 就是带着这个 bug 部署的，接口返回 200 + 「该股日线还没生成」，看着像数据没跑。
 */
async function readStkAsset(env, key, remote) {
  if (env && env.BUCKET) return readAsset(env, key);
  if (!env || !env.STK_BASE) return null;
  const base = String(env.STK_BASE).replace(/\/+$/, '');
  const rk = remote || key;
  try {
    return await getFrom(base, rk);
  } catch (e) {
    const mirror = mirrorOf(base);
    if (!mirror) throw e;
    return await getFrom(mirror, rk);
  }
}

/* STK1 的解析搬去 stk1.js 了：那段布局约定出过一次线上事故（见文件头注释），
   放在这里没法单测——测试要起一个 Worker 才能跑到它。 */
async function serveStkPatch(code, from, env, ctx) {
  const sym = String(code || '').toLowerCase();
  if (!STK_SYM_RE.test(sym)) return json({ ok: false, code: 'BAD_SYM', error: '代码格式不对' });
  if (!histSource(env)) return json({ ok: false, code: 'NO_HIST', error: '未配置历史数据源' });

  /* v3：数据一天至少更新两次（19:20 全市场、06:40 只补美股），v2 的 1 小时
     缓存会让早上补进来的美股收盘最多晚一小时才被看到。有效期降到 10 分钟；
     同时换 key，让已经在缓存里的 12-01 旧响应立刻失效。 */
  /* v4：v3 的响应把「整段替换前的零散行」也拼在前面，日期倒流。
     2026-12-05 有 516 只美股进了整段替换，缓存里全是这种坏序列。 */
  const KEY = 'stk-patch-v4/' + sym + '/' + (from || '0');
  const cache = await getCache();
  if (cache) {
    try {
      const hit = await cache.match(KEY);
      if (hit) return hit;
    } catch (e) { /* 忽略 */ }
  }

  let idx = null;
  try {
    const o = await readAsset(env, 'stk/inc/index.json');
    if (o) idx = JSON.parse(await o.text());
  } catch (e) { /* 没有增量就返回空 */ }
  if (!idx || !Array.isArray(idx.days) || !idx.days.length) {
    return json({ ok: true, code: sym, rows: [], full: false, n: 0 });
  }

  // 基线包最多一周重打一次，所以补丁最多 7~8 天；多取几个只是保险
  const days = idx.days.filter((d) => !from || d > from).slice(-10);
  const k = stkShard(sym);
  const rows = [];
  let full = false;
  for (const d of days) {
    let buf;
    try {
      const o = await readAsset(env, 'stk/inc/' + d + '-' + k + '.bin');
      if (!o) continue;
      buf = await new Response(o.body).arrayBuffer();
    } catch (e) { continue; }
    const got = stkPatchRows(buf, sym);
    if (!got) continue;
    /* 阈值 60 而不是 400：欧洲票（德国/法国 ETF 成分）的源只给 82 根历史，
       换标的时一次性整段替换也只有 82 根，按 400 判会当成普通增量，和 base
       里旧标的的 500 根按日期混在一起。正常日增量最多十几根，60 根已经只可能
       是整段。 */
    if (got.n >= 60) {
      /* 整段替换（复权基座变了）：这一天的 500 根从 2024 年一路排到最新，
         前面几天拼进来的零散行是旧复权口径的残片，接在后面日期会倒流
         （2026-12-03 → 2024-12-06），前端定标和横轴全乱。整段接管前先清空。
         也不能 break：后面还有 days 的单根增量（2026-12-05 起的每个交易日），
         一 break 就永远读不到，美股会卡在整段替换那天。
         2026-12-05 那次 516 只美股集体复权，18.5MB 的分片就是这么来的。 */
      rows.length = 0;
      full = true;
    }
    for (const r of got.rows) rows.push(r);
  }

  const res = json({ ok: true, code: sym, rows, full, n: rows.length, days: days.length }, 600);
  if (cache) {
    try {
      const p = cache.put(KEY, res.clone());
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p);
      else await p;
    } catch (e) { /* 忽略 */ }
  }
  return res;
}

// ---------------------------------------------------------------- 自选同步（KV）
/**
 * 云端自选：一个 key，几 KB。
 *
 * 故意用 PUT 覆盖而不是合并：合并需要知道「删除」意图，只靠并集会
 * 让删掉的自选复活。由前端保证提交的是完整列表。
 */
const WATCH_KEY = 'watch:list';
const WATCH_MAX = 80;

/**
 * 每份自选按 uid 分桶。
 *
 * 一个 key 存所有人意味着：陌生人打开这个网址，看到的是你的自选，
 * 他一按「+」就把你的覆盖掉。uid 由前端生成存在 localStorage，
 * 想把自选带到另一台设备，就把链接加上 ?u=<同步码> 打开。
 */
function watchKey(url) {
  const raw = (url.searchParams.get('u') || 'default');
  const uid = raw.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
  if (!uid || uid === 'default') return WATCH_KEY;   // 老链接/无 uid 沿用原有那份
  return WATCH_KEY + ':' + uid;
}

async function serveWatch(request, env) {
  if (!env || !env.WATCH) {
    return json({ ok: false, code: 'NO_KV', error: '未绑定 KV，自选仅存本地' });
  }
  const KEY = watchKey(new URL(request.url));
  if (request.method === 'GET') {
    try {
      // 必须区分「没写过」和「写了空数组」：前者要用本地列表初始化云端，
      // 后者代表用户主动清空了自选，其他设备必须跟着清空。
      // 只返回 list 的话两者都是 []，清空操作会在另一台设备上被"复活"。
      const raw = await env.WATCH.get(KEY);
      let list = [];
      if (raw) {
        try { list = JSON.parse(raw); } catch (e) { list = []; }
      }
      return json({ ok: true, exists: raw != null, list: Array.isArray(list) ? list : [] });
    } catch (e) {
      return json({ ok: false, error: String(e.message || e) });
    }
  }
  // POST
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return json({ ok: false, error: 'body 不是合法 JSON' });
  }
  const list = (Array.isArray(body && body.list) ? body.list : [])
    .filter((c) => typeof c === 'string' && /^\d{6}$/.test(c))
    .slice(0, WATCH_MAX);
  try {
    await env.WATCH.put(KEY, JSON.stringify(list));
    return json({ ok: true, n: list.length });
  } catch (e) {
    return json({ ok: false, error: String(e.message || e) });
  }
}

/**
 * 当天的因子研究数据（IC 检验 + 样本外回测）。
 *
 * 页面里内嵌的是「部署那一刻的快照」，data 分支上的是每天 Actions 重算的。
 * 这里只负责把远端那份吐出去；拿不到就返回 ok:false，让前端继续用内嵌的——
 * 不把「没数据」包装成错误，页面才不会因为一次请求失败而空掉。
 */
/**
 * 全市场异动快照。
 *
 * 数据由 alpha/events.py 在收盘后算好，跟着 hist 目录发布到 data 分支——
 * 之所以放在 hist/ 下面，是因为发布流水线只整目录复制 dist/hist，
 * 单独复制一个顶层文件要改 workflow，而当前 token 没有 workflow 权限。
 *
 * 26KB，边缘缓存 30 分钟。它一天只变一次，缓存成本可以忽略。
 */
/* ---------------------------------------------------------------- 隔夜行情
   盘前 8:30 打开页面，第一个问题是「隔夜发生了什么、对哪些 A 股 ETF 有影响」。
   这条接口只管行情本身：美股收盘 + 外盘期货，赛道到 ETF 的映射在前端做——
   页面上本来就有 1717 只的名单和 IDX_GROUPS 映射，服务端再解析一份 600KB
   快照纯浪费 CPU，而且映射表跟界面同源，永远不会两边漂移。

   数据源分工（都实测过）：
   - 美股/美股指数：腾讯 qt.gtimg.cn，v_usXXX 一批全量返回。a[3] 现价、
     a[4] 昨收、a[30] 时间、a[32] 涨跌幅%——和 A 股同一套下标，解析函数共用。
     美股此时已收盘，a[1] 就是最近一个完整交易日的收盘价。
   - 外盘期货：东财 push2delay 批量（103.NQ00Y 纳指 / 104.CN00Y A50 /
     101.GC00Y 黄金 / 102.CL00Y 原油），f3 直接就是涨跌幅%，与全量快照同一条
     链路——新浪 hq.sinajs.cn 对部分数据中心出口 IP 直接 403（workbuddy 发布
     平台实测中招），腾讯对 hf_ 返回 200 空体，所以东财当主源，新浪降级备源，
     两边都挂才空，前端隐藏期货行不挡美股主数据。
   - 汇率/夜期恒指这类字段不稳定（fx_ 偶发 403），v1 不接，宁缺毋滥。

   美股收盘时间：美东 16:00 = 北京 04:00（冬令时 05:00）。盘前看这个数，
   看到的就是「昨晚美股收盘」。edge 缓存 10 分钟：期货整夜在动，美股不动。 */
const ON_US_SYMS = ['usNVDA','usAMD','usAVGO','usTSM','usMRVL','usAMAT','usLRCX',
  'usKLAC','usASML','usANET','usCOHR','usCIEN','usLITE','usFN','usMSFT','usGOOG',
  'usAMZN','usMETA','usORCL','usSNOW','usADBE','usCRM','usNOW','usPLTR','usAPP',
  'usVST','usCEG','usTLN','usNRG','usGEV','usAAPL','usDELL','usSMCI','usTSLA',
  'usUBER','usBABA','usJD','usPDD','usBIDU','usNTES','usLLY','usMRK','usAZN',
  'usNVO','usPFE','usCRWD','usPANW','usFTNT','usOKTA','usGEN','usAKAM',
  'usNDX','usINX','usDJI'];
/* 亚太行：和美股/期货同一批 ulist 拉回来。A股三大指数 + 恒生科技是「今天正在
   交易」的市场，日经/KOSPI 开盘更早——A股开盘前，它们已经是「今天」的了，
   和隔夜（还没开盘的美股）正好互补。代码来自东财搜索接口：
   MktNum 100 = 全球指数、124 = 港股指数、1/0 = 沪/深 A 股指数。 */
const ON_ASIA_SECIDS = [
  ['1.000001', '上证指数'], ['1.000688', '科创50'], ['0.399006', '创业板指'],
  ['124.HSTECH', '恒生科技'], ['100.N225', '日经225'], ['100.KS11', '韩国KOSPI'],
];

/* ---- 自建微盘 400：亚太行末尾那一格 ----
   万得微盘股指数（8841431.WI）只有盘后日线，东财微盘板块的 push2 接口又被
   数据中心出口挡掉，于是用「全 A 最小 400 只等权」自己合成。成分表由
   pipeline/gen_wp400.mjs 每天收盘后生成到 dist/wp400.json（随 data 分支发布），
   盘中直接拿 /api/mkt 同一份全 A 快照（aAllMemo，30 秒共享 memo）对名单内
   个股的涨跌幅求等权平均——不新增任何上游请求。
   这一格没有分时也没有日线，前端按「映射不出 sym」渲染成纯文本（hover 有一句说明）。 */
let _wpCodes = null, _wpCodesAt = 0;
let _wpChip = null, _wpChipAt = 0;

async function wp400Set(env) {
  if (_wpCodes && Date.now() - _wpCodesAt < 3600e3) return _wpCodes;
  if (!histSource(env)) return _wpCodes;
  try {
    const a = await readAsset(env, 'wp400.json');
    if (!a) return _wpCodes;
    const j = JSON.parse(await a.text());
    const set = new Set();
    for (const x of (j && j.c) || []) {
      const s = Array.isArray(x) ? x[0] : x;
      // 'sh600xxx' → 6 位代码，与全 A 快照的 f12 对齐
      if (typeof s === 'string' && /^(sh|sz)\d{6}$/.test(s)) set.add(s.slice(2));
    }
    if (set.size >= 300) { _wpCodes = set; _wpCodesAt = Date.now(); }
  } catch (e) { /* 资产暂时读不到：沿用上一份，下一轮再试 */ }
  return _wpCodes;
}

/* rowsIn：/api/mkt 刚拿到的全 A 快照可以直接喂进来，省掉再等一轮；
   /api/overnight 走这里时没有现成的，自己等 aAllMemo（最多 4 秒）。 */
async function microcapChip(env, rowsIn) {
  const clock = mktClock();
  /* 盘中 25 秒（跟着 aAllMemo 的 30 秒 memo 走）；收盘后与夜里数据不变，
     半小时一次就够——不然页面 60 秒一轮，整夜都在打 8 批新浪快照。 */
  const ttl = clock.phase === 'live' ? 25000 : 1800e3;
  if (_wpChip && Date.now() - _wpChipAt < ttl) return _wpChip;
  const set = await wp400Set(env);
  if (!set) return _wpChip;
  let rows = Array.isArray(rowsIn) ? rowsIn : null;
  if (!rows) {
    /* 最多等 4 秒：新浪偶尔拦掉一批要重试，不能把整张隔夜卡拖到十几秒。
       超时后 aAllMemo 的 promise 仍在跑，下一轮（页面 60 秒一刷）就命中它的 memo。 */
    let got = null;
    try {
      got = await Promise.race([
        aAllMemo(),
        new Promise((res) => setTimeout(() => res(null), 4000)),
      ]);
    } catch (e) { got = null; }
    rows = got && got.rows;
  }
  if (!Array.isArray(rows)) return _wpChip;
  let sum = 0, cnt = 0;
  for (const r of rows) {
    if (!r || !set.has(r.f12) || !(r.f6 > 0)) continue;   // 停牌/无成交不进分母
    const p = +r.f3;
    if (p !== p) continue;
    sum += p; cnt++;
  }
  if (cnt < 300) return _wpChip;   // 名单与快照对不上（清单滞后）就别硬出数
  _wpChip = { sid: 'wp400', n: '微盘400', chg: Math.round(sum / cnt * 100) / 100 };
  _wpChipAt = Date.now();
  return _wpChip;
}

const ON_FUT_SECIDS = [
  ['103.NQ00Y', 'hf_NQ', '纳指期货'],
  ['104.CN00Y', 'hf_CHA50CFD', '富时A50期货'],
  ['101.GC00Y', 'hf_GC', 'COMEX黄金'],
  ['102.CL00Y', 'hf_CL', 'NYMEX原油'],
];

/** 期货主源：东财 push2delay（和全量快照同链路，数据中心出口不被 403） */
/* 东财 ulist 偶发空返回/短超时（实测沙箱与 Worker 都遇到过，一次重试基本必中）。
   这两个函数都是纯读取，重试无害。 */
function emRetry(fn, wait) {
  return fn().catch((e1) => new Promise((res, rej) => setTimeout(() => {
    fn().then(res, (e2) => rej(e2 instanceof Error ? e2 : e1));
  }, wait || 400)));
}

async function fetchFutEm() {
  const qs = ON_FUT_SECIDS.map((x) => x[0]).join(',');
  const r = await fetch('https://push2delay.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2'
    + '&secids=' + qs + '&fields=f2,f3,f12,f14', {
    headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' },
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) throw new Error('FUT(EM) HTTP ' + r.status);
  const j = await r.json();
  const rows = j && j.data && j.data.diff;
  if (!rows || !rows.length) throw new Error('FUT(EM) empty');
  const out = {};
  for (const row of (Array.isArray(rows) ? rows : Object.values(rows))) {
    const hit = ON_FUT_SECIDS.find((x) => x[0].split('.')[1] === row.f12);
    if (!hit || !isFinite(+row.f3)) continue;
    out[hit[1]] = { n: hit[2], p: +row.f2, chg: +row.f3 };
  }
  if (!Object.keys(out).length) throw new Error('FUT(EM) unparseable');
  return out;
}

/** 亚太指数：和期货同一个 ulist 批量接口，一组 secid 一次拿完
 *  ms 由调用方按剩余预算给：这条链路最坏要走主源+备源+兜底，各自 8 秒加起来
 *  能把隔夜卡拖到十几秒，卡着不动比少几只更难受。 */
async function fetchAsia(ms) {
  const qs = ON_ASIA_SECIDS.map((x) => x[0]).join(',');
  const r = await fetch('https://push2delay.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2'
    + '&secids=' + qs + '&fields=f2,f3,f12,f14', {
    headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' },
    signal: AbortSignal.timeout(ms || 9000),
  });
  if (!r.ok) throw new Error('ASIA HTTP ' + r.status);
  const j = await r.json();
  const rows = j && j.data && j.data.diff;
  if (!rows) throw new Error('ASIA empty');
  const out = [];
  for (const row of (Array.isArray(rows) ? rows : Object.values(rows))) {
    const hit = ON_ASIA_SECIDS.find((x) => x[0].split('.')[1] === row.f12);
    // 名称固定用配置里的写法：东财对同一个指数会给出「恒生科技指数」「恒生科技」
    // 两种叫法，换源时名字一跳，看着像换了标的
    if (hit && isFinite(+row.f3)) out.push({ sid: hit[0], n: hit[1], p: +row.f2, chg: +row.f3 });
  }
  // 按配置顺序输出，不给上游排序自由
  out.sort((a, b) => ON_ASIA_SECIDS.findIndex((x) => x[0] === a.sid) - ON_ASIA_SECIDS.findIndex((x) => x[0] === b.sid));
  return out;
}

/* 亚太备源。
   主源是东财 ulist，一次请求拿 6 个 secid，好处是一致性好，坏处是**全有或全无**：
   同出口短时间连打会被直接断连（实测同一 IP 连打 20 次只成功 1 次），一次失败
   整批为空，前端那张卡就整块消失——这就是「亚太偶尔丢掉」的表现。
   备源刻意换厂商，避免跟主源同生共死：
     上证/科创50/创业板/恒生科技 → 腾讯 qt.gtimg（和美股那条链路同一个源）
     日经225                      → 新浪 int_nikkei（int_ 系列里唯一稳定给值的）
     韩国KOSPI                    → 东财单只 stock/get（ulist 挂了它通常还活着）
   涨跌幅一律用「现价 ÷ 昨收」自算，不赌上游的字段下标——腾讯 A 股 88 项、
   港股 78 项，靠下标取涨幅会搞错。 */
async function fetchAsiaBackup(sids, ms) {
  const want = new Set(sids);
  const to = Math.max(500, ms || 8000);
  const out = [];

  /* KOSPI/日经的第三档：CNBC 报价。KOSPI 前面只有东财单只一条路，
     东财一抽就整只消失（亚太行少一个格子），而 CNBC 的 .KS11 一直活着。
     这个接口实测 2 秒才回（比前面几档慢一个数量级），所以**在函数开头就发出**，
     末尾再收——挂在后面串行等的话，前面四只已经好了还要再多等两秒。 */
  const cnbcP = fetchCnbcAsia(want, 4500).catch(() => []);

  const TX = [
    ['sh000001', '1.000001'], ['sh000688', '1.000688'],
    ['sz399006', '0.399006'], ['hkHSTECH', '124.HSTECH'],
  ];
  const txq = TX.filter((x) => want.has(x[1])).map((x) => x[0]);
  if (txq.length) {
    try {
      const r = await fetch('https://qt.gtimg.cn/q=' + txq.join(','), {
        headers: { 'User-Agent': UA, Referer: 'https://gu.qq.com/' },
        signal: AbortSignal.timeout(to),
      });
      if (r.ok) {
        const t = new TextDecoder('gbk').decode(await r.arrayBuffer());
        const re = /v_(\S+?)="([^"]*)"/g;
        let m;
        while ((m = re.exec(t))) {
          const f = m[2].split('~');
          const hit = TX.find((x) => x[0].toLowerCase() === m[1].toLowerCase());
          if (!hit || f.length < 6) continue;
          const p = +f[3], prev = +f[4];
          if (!(p > 0) || !(prev > 0)) continue;
          // 名字取配置里的写法，不用上游的：腾讯叫「恒生科技指数」、东财叫「恒生科技」，
          // 源一换名字就跳，看着像换了标的
          const nm = (ON_ASIA_SECIDS.find((x) => x[0] === hit[1]) || [])[1] || f[1] || hit[1];
          out.push({ sid: hit[1], n: nm, p, chg: (p / prev - 1) * 100 });
        }
      }
    } catch (e) { /* 腾讯也挂了就走下面两个 */ }
  }

  /* 开头那笔 CNBC 请求到这里收。日经/KOSPI 优先用 CNBC：分时图也是它给的，
     报价和图的基准同源，卡片写 -0.70%、图上也是 -0.70%，不会出现「图上写着
     -0.70%、卡片写着 -0.90%」这种让人怀疑数据坏了的画面。
     （新浪 int_nikkei 与 CNBC 在这两只上差 0.2 个百分点，价格差 35%——
     哪个对先不论，同一张卡上不能同时出现两套数。） */
  for (const x of await cnbcP) {
    if (!out.some((o) => o.sid === x.sid)) out.push(x);
  }

  if (want.has('100.N225') && !out.some((x) => x.sid === '100.N225')) {
    try {
      const r = await fetch('https://hq.sinajs.cn/list=int_nikkei', {
        headers: { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' },
        signal: AbortSignal.timeout(to),
      });
      if (r.ok) {
        const t = new TextDecoder('gbk').decode(await r.arrayBuffer());
        const m = /"([^"]*)"/.exec(t);
        const f = m ? m[1].split(',') : [];
        const p = +f[1], chg = +f[3];
        // 名字用配置里的固定写法：新浪叫「日经指数」、东财叫「日经225」，
        // 不统一的话源一换名字就跳，看着像换了标的
        if (p > 0 && isFinite(chg)) out.push({ sid: '100.N225', n: '日经225', p, chg });
      }
    } catch (e) { /* 日经缺了就先不显示这一只 */ }
  }

  if (want.has('100.KS11')) {
    /* KOSPI 没有腾讯/新浪的可用代码（腾讯 pv_none_match、新浪 int_kospi 空壳），
       只能留在东财。但 ulist 挂的时候单只 stock/get 往往还活着——两个域名都试，
       单只接口比批量接口轻得多，限流阈值不在一个档上。
       紧跟主源失败之后再打同一域名容易被连坐，所以给一轮 350ms 的退避重试。 */
    for (let round = 0; round < 2 && !out.some((x) => x.sid === '100.KS11'); round++) {
      if (round) await new Promise((r) => setTimeout(r, 350));
      for (const host of ['push2delay', 'push2']) {
        if (out.some((x) => x.sid === '100.KS11')) break;
        try {
          const r = await fetch('https://' + host + '.eastmoney.com/api/qt/stock/get?secid=100.KS11'
            + '&fields=f43,f58,f169,f170', {
            headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' },
            signal: AbortSignal.timeout(Math.max(400, Math.round(to / 2))),
          });
          if (!r.ok) continue;
          const j = await r.json();
          const d = j && j.data;
          // 单只接口不传 fltt 时给的是放大 100 倍的整数
          const p = d ? +d.f43 / 100 : 0;
          const chg = d ? +d.f170 / 100 : NaN;
          if (p > 0 && isFinite(chg)) out.push({ sid: '100.KS11', n: '韩国KOSPI', p, chg });
        } catch (e) { /* 换下一个域名 */ }
      }
    }
  }

  /* 开头那笔 CNBC 请求到这里收：前面几档没补上的才用它。
     逐个 symbol 请求——多 symbol 拼在一个 URL 里返回的是嵌套结构，
     解析要按两种形状分支，不如多打一次省掉这层判断。 */

  return out;
}

/* CNBC 亚太报价：.N225 / .KS11。last/prev 都带千分位逗号（"44,946.64"），
   parseFloat 直接吃会得到 44——这一条差点把日经报价写成两位数。 */
async function fetchCnbcAsia(want, ms) {
  const LIST = [['.KS11', '100.KS11', '韩国KOSPI'], ['.N225', '100.N225', '日经225']]
    .filter((x) => want.has(x[1]));
  const rows = await Promise.all(LIST.map(async ([sym, sid, nm]) => {
    try {
      const r = await fetch('https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol'
        + '?symbols=' + encodeURIComponent(sym) + '&requestMethod=itv&noform=1&partnerId=2'
        + '&fund=1&exthrs=1&output=json&events=1', {
        headers: { 'User-Agent': UA, Referer: 'https://www.cnbc.com/' },
        signal: AbortSignal.timeout(ms || 4500),
      });
      if (!r.ok) return null;
      const j = await r.json();
      const q0 = j && j.FormattedQuoteResult && j.FormattedQuoteResult.FormattedQuote;
      const row = Array.isArray(q0) ? q0[0] : (q0 && q0.FormattedQuote);
      const num = (v) => parseFloat(String(v == null ? '' : v).replace(/[,%]/g, ''));
      const p = num(row && row.last);
      const prev = num(row && row.previous_day_closing);
      const chg = num(row && row.change_pct);
      if (!(p > 0)) return null;
      return { sid, n: nm, p, chg: isFinite(chg) ? chg : (prev > 0 ? (p / prev - 1) * 100 : NaN) };
    } catch (e) { return null; }
  }));
  return rows.filter(Boolean);
}

/* 把主源已有的和备源补上的拼一起，按 ON_ASIA_SECIDS 的顺序输出，主源优先。 */
function mergeAsia(primary, backup) {
  const map = new Map();
  for (const x of backup || []) map.set(x.sid, x);
  for (const x of primary || []) map.set(x.sid, x);
  const out = [];
  for (const [sid] of ON_ASIA_SECIDS) if (map.has(sid)) out.push(map.get(sid));
  return out;
}

/** 期货备源：新浪 hf_（f0 现价、f7 昨结算，涨跌基准是昨结算——期货的规矩） */async function fetchFutSina() {
  const UA2 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
    + '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
  const r = await fetch('https://hq.sinajs.cn/list=' + ON_FUT_SECIDS.map((x) => x[1]).join(','), {
    headers: { 'User-Agent': UA2, Referer: 'https://finance.sina.com.cn/' },
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) throw new Error('FUT HTTP ' + r.status);
  const text = new TextDecoder('gbk').decode(await r.arrayBuffer());
  const out = {};
  const re = /var hq_str_(\S+?)="([^"]*)"/g;
  let m;
  while ((m = re.exec(text))) {
    const f = m[2].split(',');
    const p = +f[0], base = +f[7];
    if (!(p > 0) || !(base > 0)) continue;
    const hit = ON_FUT_SECIDS.find((x) => x[1] === m[1]);
    out[m[1]] = { n: hit ? hit[2] : (f[13] || m[1]), p, chg: (p / base - 1) * 100 };
  }
  return out;
}

/* 期货第三档：用外盘期货分钟线的最后一点当现价。
   `hq.sinajs.cn/list=hf_*` 挂了的时候，`stock2` 这条（同一家的另一套接口）
   往往还活着——分时的最后一根就是此刻的价，配日线昨收算涨跌幅。
   四个品种各两次请求（分时 + 日线），只在前两档全空时才走到这里。 */
async function fetchFutSinaMinQuote() {
  const out = {};
  await Promise.all(ON_FUT_SECIDS.map(async ([sid, key, nm]) => {
    try {
      const m = await fetchSinaFutMin(sid);
      if (!m || !m.pts.length || !(m.pre > 0)) return;
      const p = m.pts[m.pts.length - 1][1];
      if (!(p > 0)) return;
      out[key] = { n: nm, p, chg: (p / m.pre - 1) * 100 };
    } catch (e) { /* 这一只缺就先不显示 */ }
  }));
  return out;
}

/* 亚太最近一次成功的快照，主备源都挂时拿出来顶着。
   和板块地图那份一个思路：宁给几分钟前的数，也不让整块内容凭空消失。
   KV 键只存 6 个指数的数，几百字节，写也要节流（写额度是共享的）。 */
const ASIA_KV = 'on-asia-v1';
const ASIA_SNAP_GAP = 5 * 60 * 1000;   // 至少 5 分钟写一次
let asiaSnapAt = 0;
let asiaSnapSig = '';

async function asiaSnapFromKV(env) {
  if (!env || !env.WATCH) return null;
  try {
    const raw = await env.WATCH.get(ASIA_KV);
    if (!raw) return null;
    const j = JSON.parse(raw);
    if (!j || !Array.isArray(j.a) || !j.a.length) return null;
    return j;
  } catch (e) { return null; }
}

/* 费城半导体（.SOX）走东财，不进上面那批腾讯代码——腾讯这一档没有它：
   usSOX / usPHLX 都回 pv_none_match，只有 usSOXX（iShares 半导体 ETF）和
   usSMH（VanEck 半导体 ETF）。不拿 ETF 顶替是指数口径问题：ETF 有跟踪误差和
   折溢价，昨夜 SOX −2.41%、SOXX −2.75%，差 0.34 个百分点，摆在道指旁边会被
   读成「半导体比大盘惨得多」，而这个差值本身只是产品溢价。同一时刻新浪
   gb_sox 也是 9419.72 / −2.41%，两家对得上。
   市场号 251 = 纳斯达克国际指数，费半、SOXQ 这类都挂在这一档。 */
const SOX_SECID = '251.SOX';

/* 东财那一档（原来唯一的一档）。2026-11-20 沙箱实测：push2delay / push2his /
   push2 三个域对 251.SOX 同时空回，而 searchapi 还能查到代码——说明是 IP 限流，
   不是代码失效。限流期间整个费半那格消失，所以往下再挂两档。 */
async function fetchSoxEm() {
  const r = await fetch('https://push2delay.eastmoney.com/api/qt/stock/get?fltt=2&invt=2'
    + '&secid=' + SOX_SECID + '&fields=f43,f58,f60,f170,f86', {
    headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' },
    signal: AbortSignal.timeout(3000),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  const d = j && j.data;
  if (!d || !(+d.f43 > 0) || !isFinite(+d.f170)) throw new Error('空壳');
  /* d 只留日期：前端从 a[30]（腾讯的 "2026-11-19 16:59:13"）里 slice(5,10)
     取「美东哪天收盘」，给 "2026-11-19" 取出来一样是 "11-19"。
     f86 是 UTC 秒，而美东 16:00 收盘对应 UTC 20:00~21:00，仍在同一日期，
     所以直接用 UTC 日期不会跨天。 */
  const t = d.f86 ? new Date(d.f86 * 1000) : null;
  const day = t && !isNaN(t) ? t.toISOString().slice(0, 10) : '';
  return { s: 'SOX', n: '费城半导体', p: +d.f43, chg: +d.f170, d: day };
}

/* 新浪：gb_sox 是这一档里唯一有费半的实时接口，数值和东财逐位一致
   （9419.7224 / −2.41% / 昨收 9652.7966）。它的问题在出口——hq.sinajs.cn
   对数据中心 IP 常常直接 403，所以不能当主源，只能排在后面。
   字段位：[1] 最新价 [2] 涨跌幅% [3] 北京时间更新时刻 … [26] 昨收。 */
async function fetchSoxSina() {
  const r = await fetch('https://hq.sinajs.cn/list=gb_sox', {
    headers: { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' },
    signal: AbortSignal.timeout(6000),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const text = new TextDecoder('gbk').decode(await r.arrayBuffer());
  const m = /hq_str_gb_sox="([^"]*)"/.exec(text);
  const a = m && m[1] ? m[1].split(',') : null;
  if (!a || !(a.length > 5)) throw new Error('空壳');
  const p = +a[1], chg = +a[2];
  if (!(p > 0) || !isFinite(chg)) throw new Error('数值非法');
  return { s: 'SOX', n: '费城半导体', p, chg, d: usDateOfBjStamp(a[3]) };
}

/* Nasdaq 官方报价。指数页的 primaryData 里 lastSalePrice / percentageChange /
   lastTradeTimestamp 一次给全，字段名是死的，不会随页面改版变。
   它和另外两家同一个上游（费城交易所），9919.72 这种数不会出现口径差。 */
async function fetchSoxNasdaqOnce() {
  const r = await fetch('https://api.nasdaq.com/api/quote/SOX/info?assetclass=index', {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(7000),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  const d = j && j.data && j.data.primaryData;
  if (!d) throw new Error('空壳');
  const p = parseFloat(String(d.lastSalePrice || '').replace(/,/g, ''));
  const chg = parseFloat(String(d.percentageChange || '').replace('%', ''));
  if (!(p > 0) || !isFinite(chg)) throw new Error('数值非法');
  return { s: 'SOX', n: '费城半导体', p, chg, d: usDateOfText(d.lastTradeTimestamp) };
}

/* 一次抖动就重试一次。这一档是数据中心出口唯一稳定的源（东财对 251.SOX 基本
   必空、新浪对机房 IP 常年 403），而一次失败会让卡片上的费半格消失整整 55 秒
   ——响应是带 Cache-Control 缓存的。多打一个请求换「不再整格消失」很划算。 */
async function fetchSoxNasdaq(tries = 2) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fetchSoxNasdaqOnce(); } catch (e) {
      last = e;
      if (i + 1 < tries) await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw last;
}

/* 东财和 Nasdaq 同时发，谁先给出有效值用谁；两家都挂才试新浪。
   原来的串行版本看起来更省请求，其实一点没省：东财对数据中心出口几乎每次都
   立刻断（实测 0.09 秒空回复），所以每轮本来也会打到 Nasdaq。串行唯一的后果是
   Nasdaq 那一档的耗时被东财白白垫高，遇到它自己抖一下就整格消失。 */
async function fetchSox() {
  const errs = [];
  const race = (name, p) => p.then((v) => {
    if (!(v && v.p > 0)) throw new Error('空值');
    return { ...v, src: name };
  }).catch((e) => {
    errs.push(name + ':' + String((e && e.message) || e).slice(0, 24));
    throw e;
  });

  try {
    return await Promise.any([race('em', fetchSoxEm()), race('nasdaq', fetchSoxNasdaq())]);
  } catch (e) { /* 两家都失败，往下走新浪 */ }
  try {
    const v = await fetchSoxSina();
    if (v && v.p > 0) return { ...v, src: 'sina' };
  } catch (e) {
    errs.push('sina:' + String((e && e.message) || e).slice(0, 24));
  }
  throw new Error('费半三源均不可用（' + errs.join(' / ') + '）');
}

/* 北京时刻串 → 美东日期。新浪的 [3] 是「标的最末更新的北京时间」，
   转成绝对时刻再减美东偏移，得到「这颗数属于美东哪一天」。
   例：北京 11-20 09:16 → UTC 01:16 → 美东 11-19 20:16 → 2026-11-19。 */
function usDateOfBjStamp(s) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{1,2})/.exec(String(s || ''));
  if (!m) return '';
  const y = +m[1], mo = +m[2], da = +m[3];
  const utc = Date.UTC(y, mo - 1, da, +m[4] - 8, +m[5]);
  const t = new Date(utc - (usDst(y, mo, da) ? 4 : 5) * 3600e3);
  return isNaN(t) ? '' : t.toISOString().slice(0, 10);
}

/* "Nov 19, 2026" → "2026-11-19"。Nasdaq 只给这种人类可读格式。 */
const US_MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6,
  Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
function usDateOfText(s) {
  const m = /([A-Z][a-z]{2})[a-z]*\s+(\d{1,2}),?\s*(\d{4})/.exec(String(s || ''));
  if (!m || !US_MONTHS[m[1]]) return '';
  const p2 = (n) => (n < 10 ? '0' + n : '' + n);
  return m[3] + '-' + p2(US_MONTHS[m[1]]) + '-' + p2(+m[2]);
}

async function serveOvernight(env, ctx) {
  const UA2 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
    + '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

  const usP = fetch('https://qt.gtimg.cn/q=' + ON_US_SYMS.join(','), {
    headers: { 'User-Agent': UA2, Referer: 'https://gu.qq.com/' },
    signal: AbortSignal.timeout(9000),
  }).then(async (r) => {
    if (!r.ok) throw new Error('US HTTP ' + r.status);
    const text = new TextDecoder('gbk').decode(await r.arrayBuffer());
    const out = {};
    const re = /v_([A-Za-z0-9_]+)="([^"]*)"/g;
    let m;
    while ((m = re.exec(text))) {
      const a = m[2].split('~');
      if (a.length < 35 || m[1].slice(0, 2).toLowerCase() !== 'us') continue;
      const p = +a[3], prev = +a[4], chg = +a[32];
      if (!(p > 0) || !isFinite(chg)) continue;    // 上游对不认识的代码返回 200 空壳
      out[m[1].toLowerCase()] = { s: m[1].slice(2).toUpperCase(), n: a[1], p, chg, d: a[30] || '' };
    }
    if (!Object.keys(out).length) throw new Error('US empty');
    return out;
  });

  /* 和上面那批腾讯代码并行发，但走另一个域：东财挂了只丢这一格，
     不连累三大指数；反过来腾讯整批空壳时它照样出数。 */
  const soxP = fetchSox().catch(() => null);

  const futP = emRetry(fetchFutEm)
    .catch(() => fetchFutSina())
    /* 第三档：新浪的两个接口是分开挂的。`hq.sinajs.cn/list=hf_*` 对数据中心出口
       常常直接 403，而同一家的 `stock2.finance.sina.com.cn` 外盘期货接口一直活着
       ——它给的是分钟线，最后一个点就是现价，配上日线昨收就能算出涨跌幅。
       多花 8 个子请求，换的是「东财一抽，隔夜卡上四个期货全消失」不再发生。 */
    .then((r) => (r && Object.keys(r).length ? r : fetchFutSinaMinQuote()))
    .catch(() => ({}));   // 期货整体失败允许：返回空对象，前端隐藏该行

  /* 亚太三档：主源 → 备源（换厂商）→ 上次成功的那份（KV）。
     主源一次失败就是整批空，而这张卡只有「有数组」和「整块隐藏」两种状态，
     空着等于凭空少一块信息，所以不能像期货那样允许它空。 */
  const asiaP = (async () => {
    const t0 = Date.now();
    /* 整条链路给 3.6 秒总预算：最坏情况主源超时 + 备源三个源再各超时，能把隔夜卡
       拖到十几秒，卡着不动比少几只难受得多。超预算就用手上的 + KV 补。 */
    const left = (cap) => Math.max(400, Math.min(cap, 3600 - (Date.now() - t0)));
    let rows = [];
    /* 主源只给 1.8 秒且不重试：同一个接口连打两次的命中率提升有限，却会把预算吃光，
       让「换厂商的备源」根本轮不上——而备源才是真正能救命的那档。 */
    try { rows = await fetchAsia(left(1800)); } catch (e) { rows = []; }
    // 预算判断必须用「纯剩余量」。之前写成 left(0) > 600，而 left 有个 400 的保底，
    // 结果恒等 400，备源一次都没跑过——主源一挂就直接掉到 KV。
    if (rows.length < ON_ASIA_SECIDS.length && 3600 - (Date.now() - t0) > 600) {
      const have = new Set(rows.map((x) => x.sid));
      const miss = ON_ASIA_SECIDS.map((x) => x[0]).filter((sid) => !have.has(sid));
      try {
        const more = await fetchAsiaBackup(miss, left(1600));
        if (more.length) rows = mergeAsia(rows, more);
      } catch (e) { /* 备源也挂，往下看 KV */ }
    }
    /* 还缺个别项（KOSPI 只有一个源，它挂了就缺这一只）时，用 KV 里这一只最近的
       值补上，标 old——整行标红说「源端无响应」太重，5 只新的陪 1 只旧的，
       只要把那只标出来就够了。超过 30 分钟的不补：那时候它已经不是「刚才的价」。 */
    if (rows.length && rows.length < ON_ASIA_SECIDS.length) {
      const snap0 = await asiaSnapFromKV(env);
      const fresh = Date.now() - 30 * 60 * 1000;
      if (snap0) {
        const have0 = new Set(rows.map((x) => x.sid));
        const fill = snap0.a
          .filter((x) => !have0.has(x.sid) && (x.t || snap0.t || 0) >= fresh)
          .map((x) => ({ sid: x.sid, n: x.n, p: x.p, chg: x.chg, old: true, t: x.t || snap0.t }));
        if (fill.length) rows = mergeAsia(rows, fill);
      }
    }
    if (rows.length >= 4) {
      const sig = rows.map((x) => x.sid + ':' + x.p.toFixed(2)).join('|');
      const nowMs = Date.now();
      if (env && env.WATCH && sig !== asiaSnapSig && nowMs - asiaSnapAt >= ASIA_SNAP_GAP
          && kvWriteAllowed('on-asia')) {
        asiaSnapAt = nowMs;
        asiaSnapSig = sig;
        // 每条带上自己的时间：补进来的旧值保留原时间，否则下一次会被当成刚抓的
        const keep = { a: rows.map((x) => ({ sid: x.sid, n: x.n, p: x.p, chg: x.chg,
          t: x.old ? (x.t || nowMs) : nowMs })), t: nowMs };
        const put = env.WATCH.put(ASIA_KV, JSON.stringify(keep), { expirationTtl: 259200 });
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(Promise.resolve(put).catch(() => {}));
        else await Promise.resolve(put).catch(() => {});
      }
      return { a: rows, stale: false, ts: nowMs };
    }
    const snap = await asiaSnapFromKV(env);
    if (snap) return { a: snap.a, stale: true, ts: snap.t };
    return { a: rows, stale: false, ts: Date.now() };
  })();

  /* 自建微盘 400 和上面几路并发算；它自己带 2.5 秒上限，慢了只是这一格缺席 */
  const wpP = microcapChip(env).catch(() => null);

  const [us, fut, asiaR, sox, wp] = await Promise.all([usP, futP, asiaP, soxP, wpP]);
  /* 费半只塞进 us 这一层，key 写成 'ussox'：前端是按 'us' + 大写代码的小写
     去取的（ON.us['us' + 'SOX'.toLowerCase()]），这样它和三大指数走同一套
     渲染与点击分时，不用给前端加特例。取不到就不塞，卡片少一格而已。 */
  if (sox) us.ussox = sox;
  /* 自建微盘 400 接在亚太行末尾：只在其余六只有数时才接（整行全挂时不拿它
     单独撑一张卡）。它在 asiaP 之外合成，不进 KV 快照、不占缺项补位。 */
  const asiaOut = (asiaR.a || []).slice();
  if (wp && asiaOut.length) asiaOut.push(wp);
  /* 55 秒，不是 600。原先按「美股收盘后一整天都不动」设的 10 分钟，可亚太那张卡
     和它共用这份响应：日经、KOSPI、恒生在盘中每分钟都在动，10 分钟才换一次，
     跟旁边 60 秒一刷的板块地图差着两个数量级，看着就像卡死了。
     55 秒和全站其余接口同一档（比前端的 60 秒轮询短 5 秒，保证每轮都命中新的）。 */
  return json({
    ok: true, us, fut,
    asia: asiaOut, asiaStale: asiaR.stale, asiaTs: asiaR.ts,
    ts: Date.now(),
  }, 55);
}

/* ------------------------------------------------------------ 十年美债收益率
   隔夜卡的最后一块拼图：美股为什么涨、成长股为什么杀估值，那个早上最直接的
   解释变量就是它。两个口径上的讲究：
     - 数值用收益率本身（4.99%），不是债券价格——价格涨=收益率跌，混着看必错；
     - 变动用 bp（1bp = 0.01 个百分点）。「从 4.99 涨到 5.02」说「涨 0.6%」
       在债券里没人这么讲，说「+3bp」才是行话。
   源：CNBC 的 US10Y（Tradeweb 行情，带前收和变动两个字段，不用自己减）。
   东财也有这只（100.UST10Y），但 100 号段最近连分时都不给，先只挂验证过的源；
   300 秒缓存：收益率日内动得慢，没必要跟着 55 秒的隔夜卡一起刷。 */
async function serveBond() {
  const cache = await getCache();
  const key = new Request('https://etf.internal/bond/v1', { method: 'GET' });
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return hit;
    } catch (e) { /* 降级直连 */ }
  }
  let out = null;
  try {
    const r = await fetch('https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol'
      + '?symbols=US10Y&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json&events=1', {
      headers: { 'User-Agent': UA, Referer: 'https://www.cnbc.com/' },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error('美债 HTTP ' + r.status);
    const j = await r.json();
    const q0 = j && j.FormattedQuoteResult && j.FormattedQuoteResult.FormattedQuote;
    const q = Array.isArray(q0) ? q0[0] : (q0 && q0.FormattedQuote);
    const p = parseFloat(String((q && q.last) || '').replace('%', ''));
    const prev = parseFloat(String((q && q.previous_day_closing) || '').replace('%', ''));
    const d = parseFloat(q && q.change);
    if (p > 0.2 && p < 20) {
      out = {
        p, prev: isFinite(prev) ? prev : 0,
        // change 是百分点（+0.003），乘 100 换成 bp，前端只负责加单位
        bp: isFinite(d) ? d * 100 : (isFinite(prev) ? (p - prev) * 100 : 0),
        t: String((q && q.last_time) || ''),
        src: 'cnbc',
      };
    }
  } catch (e) {
    return json({ ok: false, error: '美债上游取不到：' + String((e && e.message) || e) });
  }
  if (!out) return json({ ok: false, error: '美债解析为空' });
  const res = json({ ok: true, ...out, ts: Date.now() }, 300);
  if (cache) {
    try { await cache.put(key, res.clone()); } catch (e) { /* 忽略 */ }
  }
  return res;
}

/* 分时代理：隔夜/亚太条目点开画的线。东财 trends2，ndays=1 取最近一个
   完整交易时段——美股指数/期货拿到的是昨晚那场，亚太拿到的是今天（或最近
   半场）。secid 白名单限定全球/港股指数 + A 股指数 + 外盘期货市场号，
   不给任意转发。 */
/* A 股指数精确白名单：只放行亚太行用到的几个（直接对齐 ON_ASIA_SECIDS，
   防止 6 位数字规则把个股也放进来——个股走 K 线面板，不给任意转发）。
   105/106/107 是美股三个市场号：105=NASDAQ、106=NYSE、107=AMEX。隔夜卡的
   赛道成分股（英伟达、台积电这些）点开看分时/日线走的是这一档，前缀本身就是
   白名单粒度——和上面 100~104 放行「任一代码」是同一个口径，域固定为东财
   行情接口，不存在任意转发。市场号不能靠规则猜：45 只实测 25 只在 105、
   20 只在 106，同名代码换个前缀就查不到，所以前端带的是逐只探测过的全码。 */
/* 251 单列：东财的「纳斯达克国际指数」市场号，费城半导体 251.SOX 挂在这里。
   它和 100 号段（全球指数）不是一套服务，但同样是「不止一个代码」的一档，
   按前缀放行任一代码，和 100~104 的口径一致。 */
const OV_SID_RE = /^(100|101|102|103|104|105|106|107|124|251)\.[A-Za-z0-9]{1,12}$/;
function isOvSid(sid) {
  return OV_SID_RE.test(sid) || ON_ASIA_SECIDS.some((x) => x[0] === sid);
}

/** 东财 secid → 腾讯代码。腾讯这套分钟接口对 A 股（sh/sz）、港股（hk）、
 *  美股（us，不带 .OQ 后缀也认）都通；日经、韩国和中金所期货没有对应代码，
 *  那几类只能留在东财。市场号 105/106/107 都是美股，实测统一用 us 即可。 */
function txCodeOf(sid) {
  const m = /^(\d+)\.([A-Za-z0-9.]+)$/.exec(String(sid || ''));
  if (!m) return null;
  const mkt = m[1], code = m[2];
  /* 100 号段（东财全球指数）在腾讯是另一套代码，一只只对出来的：
     NDX100=纳指100（28374，和卡片同值）、SPX=标普500、DJIA=道指、
     NDX=纳斯达克综合。别拿「NDX」去顶「纳斯达克100」——那是综合指，
     价格差 10%，图上涨跌幅和旁边卡片对不上，这种错最难发现。 */
  if (mkt === '100') return OV_TX_ALIAS[code] || null;
  if (mkt === '1') return 'sh' + code;
  if (mkt === '0') return 'sz' + code;
  if (mkt === '124') return 'hk' + code;
  if (mkt === '105' || mkt === '106' || mkt === '107') return 'us' + code;
  return null;
}
/* 东财全球指数代码 → 腾讯代码。日经、韩国、A50、外盘期货不在表里：
   腾讯对它们要么 pv_none_match，要么返回空体，写了也是白写。 */
const OV_TX_ALIAS = { NDX100: 'usNDX', SPX: 'usINX', DJIA: 'usDJI', NDX: 'usIXIC' };

/* ------------------------------------------------------------ 东财域名分流
   东财把行情拆在几个域上，同一个路径换个域就是另一套服务：
     push2his   实时历史（A 股、港股、美股、大部分指数）——K 线、分时的正主
     push2delay 延迟行情（全球指数、外盘期货、外汇、债券收益率）15 分钟延迟
     push2      实时快照（ulist 那类批量接口）
   2026-11-12 实测：secid 用错域不会回空 JSON，而是 TLS 握手后被直接断连，
   Worker 侧只看到 `fetch failed`——和「整个东财挂了」长得一模一样，
   于是隔夜卡上的纳指/标普/道指/四个期货点开全是「分时上游取不到」，
   而同一时刻 105.NDX、1.000001、124.HSTECH 都正常出图。
   前缀就是域的路由依据：100~104 是延迟行情（全球指数 100、黄金 101、
   原油 102、期货 103、外汇/CFD 104），其余走实时域。两边都留作兜底：
   延迟版好过空白，但只能排在首选之后。 */
const EM_DELAY_RE = /^(100|101|102|103|104)\./;
function emHostOrder(sid) {
  return EM_DELAY_RE.test(sid)
    ? ['push2delay', 'push2his', 'push2']
    : ['push2his', 'push2delay', 'push2'];
}

/** 按 emHostOrder 逐个域尝试，第一个「有内容」的就返回。
 *  pick(j) 返回 falsy 表示这个域回了 200 但没数据（空壳），继续试下一个——
 *  对 100.* 这类 secid，空壳和断连都出现过，不能只按 HTTP 状态判断。
 *  budget：整条链的总墙钟上限。三个域各等 7 秒最坏 21 秒，点开弹窗等到
 *  用户关页面都出不来，所以按剩余时间递减，见底就收手报错。 */
async function emTryHosts(sid, path, pick, budget) {
  const t0 = Date.now();
  const tried = [];
  for (const h of emHostOrder(sid)) {
    const left = (budget || 9000) - (Date.now() - t0);
    if (left < 800) { tried.push(h + ':预算耗尽'); break; }
    try {
      const r = await fetch('https://' + h + '.eastmoney.com' + path, {
        headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' },
        signal: AbortSignal.timeout(Math.min(left, 7000)),
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const v = pick(await r.json());
      if (v) return { v, host: h, tried };
      tried.push(h + ':空');
    } catch (e) {
      tried.push(h + ':' + String((e && e.message) || e).slice(0, 40));
    }
  }
  const err = new Error(tried.join(' / ') || '东财不可达');
  err.tried = tried;
  throw err;
}

/* 新浪外盘期货分时：（东财对 101/102/103/104 号段不提供 trends2，
   push2his/push2delay/push2 三个域全是握手后被断连，实测 2026-11-12 多次复现。）
   新浪这套 symbol 和东财的 secid 是两套命名，一只只对出来的：
     NQ   纳指期货     GC   COMEX 黄金
     CL   NYMEX 原油   CHA50CFD  富时 A50（新加坡）
   返回的 minLine_1d 有两种行长：首条带日期/交易所/开盘（10 字段），
   之后是 6 字段的 [时间, 价格, 量, 量, 均价, '完整日期时间']。
   统一只认**最后一个字段的完整日期时间**和**第二个字段的价格**——
   按位置数下标会在首条和后续两种行长之间错位，画出来就是首点乱飞。 */
const SINA_FUT = {
  '103.NQ00Y': 'NQ', '101.GC00Y': 'GC', '102.CL00Y': 'CL', '104.CN00Y': 'CHA50CFD',
};

async function fetchSinaFutMin(sid) {
  const sym = SINA_FUT[sid];
  if (!sym) return null;
  const r = await fetch('https://stock2.finance.sina.com.cn/futures/api/openapi.php/'
    + 'GlobalFuturesService.getGlobalFuturesMinLine?symbol=' + sym, {
    headers: { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' },
    signal: AbortSignal.timeout(7000),
  });
  if (!r.ok) throw new Error('新浪期货分时 HTTP ' + r.status);
  const j = await r.json();
  const rows = j && j.result && j.result.data && j.result.data.minLine_1d;
  if (!Array.isArray(rows) || !rows.length) throw new Error('新浪期货分时为空');

  const pts = [];
  const seen = new Set();
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(String(row[row.length - 1] || ''));
    const px = +row[1];
    if (!m || !(px > 0)) continue;
    const t = m[2] + '-' + m[3] + ' ' + m[4] + ':' + m[5];
    if (seen.has(t)) continue;      // 首条和后续可能给同一个分钟
    seen.add(t);
    pts.push([t, px]);
  }
  if (pts.length < 2) throw new Error('新浪期货分时解析为空');

  /* 昨收：分时首点是「电子盘开盘价」，不等于昨收（隔夜跳空全在这一点上），
     拿它当 0 轴画出来，涨跌幅永远从 0 开始，和卡片上的 -0.91% 对不上。
     日线接口的收盘价才是昨收；只读尾部 800 字节，不为两个数解析 340KB。 */
  let pre = 0;
  try {
    const rd = await fetch('https://stock2.finance.sina.com.cn/futures/api/openapi.php/'
      + 'GlobalFuturesService.getGlobalFuturesDailyKLine?symbol=' + sym, {
      headers: { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' },
      signal: AbortSignal.timeout(7000),
    });
    if (rd.ok) {
      const tail = (await rd.text()).slice(-1200);
      const all = tail.match(/"date":"[^"]+","open":"[^"]+","high":"[^"]+","low":"[^"]+","close":"[^"]+"/g) || [];
      // 倒数第二根就是「上一个完整交易日」，最后一根是今天（可能还没收）
      for (let i = all.length - 1; i >= 0 && !pre; i--) {
        const mm = /"date":"(\d{4}-\d{2}-\d{2})".*?"close":"([\d.]+)"/.exec(all[i]);
        if (!mm) continue;
        const today = pts[0][0].slice(0, 5);
        if (mm[1].slice(5) === today && i === all.length - 1) continue;
        if (+mm[2] > 0) pre = +mm[2];
      }
    }
  } catch (e) { /* 拿不到就交给前端退回「较本时段开盘」的口径 */ }
  return { pre, pts };
}

/* 分时快照兜底：所有源都挂时，回放这只标的最近一次成功的那份，标明时间。
   断网五分钟和断网五小时，对读图的人来说是两件事，所以超过 3 天的直接不用。 */
const OV_SNAP_KV = 'ovmin-snap/v1/';
const ovSnapDay = {};      // sid → 已写入的交易日，省掉每 35 秒一次的重复写

async function ovSnapPut(env, sid, pre, pts) {
  if (!env || !env.WATCH || !pts.length) return;
  const day = String(pts[0][0] || '').slice(0, 5);
  if (ovSnapDay[sid] === day) return;
  ovSnapDay[sid] = day;
  try {
    await env.WATCH.put(OV_SNAP_KV + sid, JSON.stringify({ pre, pts, ts: Date.now() }));
  } catch (e) { ovSnapDay[sid] = ''; }
}

async function ovSnapGet(env, sid) {
  if (!env || !env.WATCH) return null;
  try {
    const raw = await env.WATCH.get(OV_SNAP_KV + sid);
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (!o || !Array.isArray(o.pts) || !o.pts.length) return null;
    if (Date.now() - (o.ts || 0) > 3 * 86400e3) return null;
    return o;
  } catch (e) { return null; }
}

/* 日经 225 / 韩国 KOSPI 的分时：CNBC 的图表接口。
   这两只是整张隔夜卡上最难的——东财对 100 号段（全球指数）连 trends2 都不给，
   腾讯 pv_none_match，新浪的全球指数分时接口（GlobalService.getMinLine）
   已经下线（线上实测返回 Service not found），Yahoo 在这个出口上稳定 429。
   CNBC 的 ts-api 一次给 1 个交易日窗口的分钟 bar，实测覆盖 .N225 / .KS11，
   顺带也覆盖 .NDX / .SPX / .DJI / @GC.1 / @CL.1 / US10Y。
   两个坑：
     1) tradeTime 是「美东时区表达的绝对时刻」——日经 09:00（东京）标成 19:00，
        所以必须按美东→北京换算（+13h 冬令时），直接当时钟用会把横轴错 14 小时；
     2) 1D 窗口是最近 24 小时，日经/韩股这种带午休的市场会带回前一个交易日的尾巴，
        所以从最后一根往前回溯，遇到大于 3 小时的间隔就停，切出「当前这一场」。 */
const CNBC_MIN = { '100.N225': '.N225', '100.KS11': '.KS11', '251.SOX': '.SOX' };
/* CNBC 的 tradeTime 是「美东时区表达的绝对时刻」，前端横轴却按**市场当地钟点**
   铺格（jp/kr 540–930、us 570–960）。必须换算到各自市场，否则日经会落进
   540 之前的格子里被压到左边界、SOX 的北京时间 22:30 会全部堆到右边界。 */
const CNBC_TZ = { '100.N225': 'Asia/Tokyo', '100.KS11': 'Asia/Seoul', '251.SOX': 'America/New_York' };

/* 美股指数的 1D 会带盘前盘后：11-19 实测 bar 一直拖到 17:15，而指数在 16:00
   收盘后价格不再变，尾巴是一长串同一个价。图上看着像「尾盘横盘一小时」，
   容易被读成「最后没有波动」。按常规时段截断。
   日经/韩国不进这张表：它们的 1D 只有本国时段，靠「间隔 > 3 小时」切段就够，
   而它们的「常规时段」换算成美东是个跨午夜的区间，用同一套截断反而会切错。 */
const CNBC_REGULAR = { '.SOX': [930, 1600] };

/* 日经/KOSPI 的分钟线里混着盘后与期货夜盘的 bar：KS11 实测一天拖到 20:25
   （首尔），周末还有 1~7 根零散报价（12-12 18:35、12-13 00:30~01:45 之类）。
   这些点落在 09:00–15:30 的格子外，被前端压到右边界，看着像「尾盘突然
   一堆横线」。按现货时段筛掉，周末查就自然落到最近一个交易日。
   两个市场收盘竞价都到 15:45 前后，留 15 分钟容错。 */
const CNBC_CASH = {
  '100.N225': { tz: 'Asia/Tokyo', open: '09:00', close: '15:45' },
  '100.KS11': { tz: 'Asia/Seoul', open: '09:00', close: '15:45' },
};

/* tradeTime 是**美东钟点**，不是 UTC：SOX 的 09:30 就写 093000，
   日经 09:00（东京）写成前一日 19:00。先按美东折成真正的 UTC 毫秒，
   再格式化到目标市场时区——直接当 UTC 用会整体偏 4~5 小时。 */
function cnbcClock(ts, tz) {
  const utc = cnbcUtc(ts);
  return utc ? hhmmTz(utc, tz) : '';
}

/* 美东钟点 → 真正的 UTC 毫秒（冬令时 +5、夏令时 +4）。 */
function cnbcUtc(ts) {
  const s = String(ts || '');
  if (!/^\d{14}$/.test(s)) return 0;
  const y = +s.slice(0, 4), mo = +s.slice(4, 6), da = +s.slice(6, 8);
  return Date.UTC(y, mo - 1, da, +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14))
    + (usDst(y, mo, da) ? 4 : 5) * 3600e3;
}

/* UTC 毫秒 → 指定时区的 'HH:MM'。分时横轴只认钟点，日期由前端按市场决定。
   一只指数一屏要格式化三四百根，Intl 实例按 tz 缓存，别每根都新建。 */
const _tzFmt = {};
function hhmmTz(ms, tz) {
  let f = _tzFmt[tz];
  if (!f) {
    f = _tzFmt[tz] = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false,
    });
  }
  let hh = '', mm = '';
  for (const p of f.formatToParts(new Date(ms))) {
    if (p.type === 'hour') hh = p.value;
    else if (p.type === 'minute') mm = p.value;
  }
  if (hh === '24') hh = '00';
  return (hh && mm) ? hh + ':' + mm : '';
}

/* UTC 毫秒 → 指定时区的 'YYYY-MM-DD'。分时最后一根落在哪个交易日用它标。 */
const _tzDay = {};
function ymdTz(ms, tz) {
  let f = _tzDay[tz];
  if (!f) {
    f = _tzDay[tz] = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    });
  }
  return f.format(new Date(ms));
}

function cnbcMs(ts) {
  const s = String(ts || '');
  if (!/^\d{14}$/.test(s)) return 0;
  return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8),
    +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14));
}

async function fetchCnbcMin(sid) {
  const sym = CNBC_MIN[sid];
  if (!sym) return null;
  const grab = async (win) => {
    const r = await fetch('https://ts-api.cnbc.com/harmony/app/charts/' + win + '.json?symbol='
      + encodeURIComponent(sym), {
      headers: { 'User-Agent': UA, Referer: 'https://www.cnbc.com/' },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error('CNBC 分时 HTTP ' + r.status);
    const j = await r.json();
    const b = j && j.barData && j.barData.priceBars;
    return Array.isArray(b) ? b : [];
  };
  /* 1D 是「最近 24 小时」窗口，周末整段是空的：SOX 周五 16:00 收完，
     周六再来查，窗口从周五 20:20 起算，一根都没有（.N225/.KS11 是期货
     连续交易，周末仍有 bar，所以以前只有费半暴露这个坑）。
     1D 空就回落 5D——它含最近 5 个交易日，切最后一场即可。 */
  const reg = CNBC_REGULAR[sym];
  const cash = CNBC_CASH[sid];
  /* 先按常规时段筛，再切「当前这一场」——顺序反了的话盘后那段平线会被当成
     连续行情的一部分，回溯停在盘前，横轴上就多出一截收盘后几小时的空走。 */
  const build = (bars) => {
    const rows = [];
    for (const b of bars) {
      const s = String((b && b.tradeTime) || '');
      const px = +b.close;
      if (!/^\d{14}$/.test(s) || !(px > 0)) continue;
      if (reg) {
        const hm = +s.slice(8, 10) * 100 + +s.slice(10, 12);
        if (hm < reg[0] || hm > reg[1]) continue;
      }
      if (cash) {
        const hm = cnbcClock(s, cash.tz);
        if (!hm || hm < cash.open || hm > cash.close) continue;
      }
      rows.push({ s, px, ms: cnbcMs(s) });
    }
    return rows;
  };

  /* 1D 是滚动窗口（实测约 48 小时），周末整段是空的：SOX 周五 16:00 收完，
     周六再来查一根都没有；日经/KOSPI 只剩夜盘的零星报价，筛完现货时段也
     凑不够十根。两种都回落 5D——它含最近 5 个交易日，切最后一场就是最近
     一个现货交易日。 */
  let rows = build(await grab('1D'));
  if (rows.length < 10) rows = build(await grab('5D'));
  if (rows.length < 10) throw new Error('CNBC 分时为空（筛常规时段后）');

  let i = rows.length - 1;
  while (i > 0 && rows[i].ms - rows[i - 1].ms <= 180 * 60000) i--;
  const pts = [];
  const tz = CNBC_TZ[sid] || 'Asia/Shanghai';
  for (let k = i; k < rows.length; k++) {
    pts.push([cnbcClock(rows[k].s, tz), rows[k].px, 0, 0]);
  }
  if (pts.length < 10) throw new Error('CNBC 分时解析为空');
  /* 最后一根落在市场当地的哪个交易日：周末/假期查，前端据此提示「显示的是
     最近一个交易时段」，不然会被当成今天的分时读。 */
  const day = ymdTz(cnbcUtc(rows[rows.length - 1].s), tz);

  // 昨收：CNBC 报价接口里的 previous_day_closing，和分时同一套数据源
  let pre = 0;
  try {
    const rq = await fetch('https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol'
      + '?symbols=' + encodeURIComponent(sym) + '&requestMethod=itv&noform=1&partnerId=2'
      + '&fund=1&exthrs=1&output=json&events=1', {
      headers: { 'User-Agent': UA, Referer: 'https://www.cnbc.com/' },
      signal: AbortSignal.timeout(6000),
    });
    if (rq.ok) {
      const q = await rq.json();
      const q0 = q && q.FormattedQuoteResult && q.FormattedQuoteResult.FormattedQuote;
      const row = Array.isArray(q0) ? q0[0] : (q0 && q0.FormattedQuote);
      const v = parseFloat(String((row && row.previous_day_closing) || '').replace(/,/g, ''));
      if (v > 0) pre = v;
    }
  } catch (e) { /* 拿不到就用本时段首点当基准，前端会标注 */ }

  /* CNBC 的 previous_day_closing 对 .SOX 是错的：返回 9419.722，和当日收盘
     一模一样。拿它当基准，整条分时线会贴在 0% 附近，而卡片写的是 −2.41%，
     两个数字互相打脸，看图的人会以为图表坏了。
     识别方式是「它等于最新价」。这时从 1D 序列里取上一交易日的最后一根收盘
     ——那段本来就在这次响应里，不用多发一次请求，也不会转去问别家。 */
  const lastPx = pts.length ? pts[pts.length - 1][1] : 0;
  if (pre > 0 && lastPx > 0 && Math.abs(pre / lastPx - 1) < 1e-4) pre = 0;
  if (!pre && i > 0) pre = rows[i - 1].px;

  return { pre, pts, day };
}

/* 北京日期（YYYY-MM-DD）。CNBC 的 tradeTime 一律是「美东时区表达的绝对时刻」，
   分钟 bar 的日期要按北京算才不会在 23:00 之后串到前一天。 */
function bjYmd(ts) {
  const s = String(ts || '');
  if (!/^\d{14}$/.test(s)) return '';
  const y = +s.slice(0, 4), mo = +s.slice(4, 6), da = +s.slice(6, 8);
  const t = new Date(Date.UTC(y, mo - 1, da, +s.slice(8, 10), +s.slice(10, 12))
    + (usDst(y, mo, da) ? 12 : 13) * 3600e3);
  return t.toISOString().slice(0, 10);
}

function bjToday() {
  return new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
}

/* 美东今天。
   美股的交易日必须按美东日期切：北京 11-20 凌晨 04:30 那一刻，美东还是
   11-19 15:30，用 bjToday() 会把 11-19 后半场算成「今天」，日线于是多出
   一根假蜡烛——开盘价是昨天中午的、最低价是昨天的最低，收盘却是昨天的收盘，
   OHLC 四个数来自两个不同交易日，肉眼完全看不出错。 */
function usToday() {
  const now = new Date();
  const off = usDst(now.getUTCFullYear(), now.getUTCMonth() + 1, now.getUTCDate()) ? 4 : 5;
  return new Date(now.getTime() - off * 3600e3).toISOString().slice(0, 10);
}

/** CNBC 日线：日经 225 与韩国 KOSPI 用。
 *
 *  这两只在腾讯那边没有代码（`pv_none_match`），新浪的外盘日线也不认它们，
 *  分时补了 CNBC，日线就同源同家地补——两处数字必须一套，否则图上收在
 *  A、卡片写着 B。
 *
 *  range 用 `3M`：名字和实际窗口不一致（实测 485 根、约两年），但 1M 只有
 *  240 根，而 /api/ovk 最多要 300 根，不够。按根数取尾部，不信 range 名字。
 *
 *  tradeTime 在日粒度上是 `YYYYMMDD000000`，日期部分就是本地交易日，不做时区
 *  换算——换算（+13h）虽然也落在同一天，但没必要绕。
 *
 *  当天这根日线要等收盘后几小时才进序列，盘中打开日线会缺今天、和分时末点
 *  对不上。所以末根不是今天就再拉一次 5D 分钟 bar，把今天聚成一根接上。 */
async function fetchCnbcDaily(sid, lim) {
  const sym = CNBC_MIN[sid];
  if (!sym) return null;
  const r = await fetch('https://ts-api.cnbc.com/harmony/app/charts/3M.json?symbol='
    + encodeURIComponent(sym), {
    headers: { 'User-Agent': UA, Referer: 'https://www.cnbc.com/' },
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) throw new Error('CNBC 日线 HTTP ' + r.status);
  const j = await r.json();
  const rows = j && j.barData && j.barData.priceBars;
  if (!Array.isArray(rows) || rows.length < 20) throw new Error('CNBC 日线为空');

  const bars = [];
  for (const b of rows) {
    const s = String((b && b.tradeTime) || '');
    if (!/^\d{8}000000$/.test(s)) continue;      // 只要日粒度；5D 那档是分钟 bar
    const o = +b.open, h = +b.high, l = +b.low, c = +b.close;
    if (!(o > 0 && h > 0 && l > 0 && c > 0)) continue;
    bars.push([s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8),
      o, h, l, c, +(b.volume || 0)]);
  }
  if (bars.length < 20) throw new Error('CNBC 日线解析为空');

  /* 交易日的切法按符号分两套：美股用 tradeTime 自带的日期（它本来就是美东
     表达，日期部分就是交易日）；日经/韩国要先转北京——东京 11-20 09:00 在
     CNBC 里标成 11-19 19:00，直接取日期会整体错一天。 */
  const reg = CNBC_REGULAR[sym];
  const today = reg ? usToday() : bjToday();
  const dayOf = (s) => (reg
    ? String(s).slice(0, 4) + '-' + String(s).slice(4, 6) + '-' + String(s).slice(6, 8)
    : bjYmd(s));

  if (bars[bars.length - 1][0] !== today) {
    /* 先试报价接口：open/high/low/last/volume 一次给全，比把分钟 bar 聚成
       一根省一次 RTT。只用 last_time 就是今天的——休市日（周末、当地假期）
       报价里是上一个交易日的数，照补就会多出一根假蜡烛。
       美股跳过这一档：盘前时段它给的 open/high/low 还是昨天的，配今天的
       last 会拼出一根自相矛盾的蜡烛（实测 11-20 盘前补出 O 9772.855 /
       L 9412.19 / C 9419.722，四个数来自两个交易日）。 */
    let added = false;
    if (!reg) {
      try {
        const rq = await fetch('https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol'
          + '?symbols=' + encodeURIComponent(sym) + '&requestMethod=itv&noform=1&partnerId=2'
          + '&fund=1&exthrs=1&output=json&events=1', {
          headers: { 'User-Agent': UA, Referer: 'https://www.cnbc.com/' },
          signal: AbortSignal.timeout(6000),
        });
        if (rq.ok) {
          const jq = await rq.json();
          const q0 = jq && jq.FormattedQuoteResult && jq.FormattedQuoteResult.FormattedQuote;
          const row = Array.isArray(q0) ? q0[0] : (q0 && q0.FormattedQuote);
          const num = (v) => parseFloat(String(v == null ? '' : v).replace(/[,%]/g, ''));
          const qt = String((row && row.last_time) || '').slice(0, 10);   // '2026-11-12'
          const o = num(row && row.open), h = num(row && row.high);
          const l = num(row && row.low), c = num(row && row.last);
          if (qt === today && o > 0 && c > 0) {
            /* volume 要 ×1000：报价接口给的是「千股」（KOSPI 实测 233,733，
               同一交易日的日线是 233,733,000，正好差一千倍），直接写进去
               图上今天那根量柱会矮到看不见，像当天没成交。 */
            bars.push([today, o, h > 0 ? h : Math.max(o, c), l > 0 ? l : Math.min(o, c),
              c, (num(row && row.volume) || 0) * 1000]);
            added = true;
          }
        }
      } catch (e) { /* 退到分钟聚合 */ }
    }

    if (!added) {
      try {
        const rd = await fetch('https://ts-api.cnbc.com/harmony/app/charts/5D.json?symbol='
          + encodeURIComponent(sym), {
          headers: { 'User-Agent': UA, Referer: 'https://www.cnbc.com/' },
          signal: AbortSignal.timeout(7000),
        });
        if (rd.ok) {
          const jd = await rd.json();
          const mins = (jd && jd.barData && jd.barData.priceBars) || [];
          let o = 0, h = 0, l = 0, c = 0, v = 0;
          for (const b of mins) {
            const s = String((b && b.tradeTime) || '');
            if (/^\d{8}000000$/.test(s) || dayOf(s) !== today) continue;
            /* 只收常规时段：盘前盘后的 bar 会把「开盘价」拉到盘前第一笔，
               而那天其实还没开盘。收盘后再补一根也一样是假的。 */
            if (reg) {
              const hm = +s.slice(8, 10) * 100 + +s.slice(10, 12);
              if (hm < reg[0] || hm > reg[1]) continue;
            }
            const px = +b.close;
            if (!(px > 0)) continue;
            if (!o) o = +b.open > 0 ? +b.open : px;
            h = Math.max(h, +b.high > 0 ? +b.high : px);
            l = l ? Math.min(l, +b.low > 0 ? +b.low : px) : (+b.low > 0 ? +b.low : px);
            c = px;
            v += +(b.volume || 0);
          }
          if (o > 0 && c > 0) bars.push([today, o, h, l, c, v]);
        }
      } catch (e) { /* 补不上今天就先只到昨天，不至于整条链失败 */ }
    }
  }

  if (bars.length > lim) bars.splice(0, bars.length - lim);
  return bars;
}

/** 腾讯分时兜底：东财几个域都不可达时用。 *
 *  A 股/港股走 minute/query，美股走 usMinute/query，返回都是
 *  "0930 4.145 42868 …" 这种以空格分隔的行——第三列是累计成交量，不是
 *  分钟量，所以只取前两列（价格），别照东财 trends2 的列序去理解。
 *
 *  域名必须是 proxy.finance.qq.com：同一套路径放在 web.ifzq.gtimg.cn 上
 *  会被腾讯 WAF 拦成 501 拦截页（实测冷却后仍然拦），换域名就正常。
 *
 *  这个接口只在东财失败后才走，且外层有 120 秒缓存，打不到腾讯限流的频率。 */
async function fetchTxMin(sid) {
  const code = txCodeOf(sid);
  if (!code) return null;
  const us = code.slice(0, 2) === 'us';
  const url = 'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/'
    + (us ? 'usMinute' : 'minute') + '/query?code=' + code;
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://gu.qq.com/' },
    signal: AbortSignal.timeout(7000),
  });
  if (!r.ok) throw new Error('腾讯分时 HTTP ' + r.status);
  const j = await r.json();
  const node = j && j.data && j.data[code];
  const rows = node && node.data && node.data.data;
  if (!Array.isArray(rows) || !rows.length) throw new Error('腾讯分时为空');

  // 日期用响应里带的（美股是美东日期，和本地日期不是一回事）
  const dd = String((node.data && node.data.date) || '');
  const md = dd.length === 8 ? dd.slice(4, 6) + '-' + dd.slice(6, 8) : '';
  const pts = [];
  for (const s of rows) {
    const a = String(s).split(' ');
    const hm = a[0];
    const p = +a[1];
    if (!/^\d{4}$/.test(hm) || !(p > 0)) continue;
    let t = (md ? md + ' ' : '') + hm.slice(0, 2) + ':' + hm.slice(2);
    /* 腾讯给美股打的是**美东**钟点（09:31~16:00），东财给同一只打的是北京时间
       （22:31~05:00）。两个源共用一个弹窗、一根横轴，不换算的话切一次源
       整张图的时间就平移 13 小时——形状全对、时间全错，比空图更容易误读。 */
    if (us && /^\d{8}$/.test(dd)) t = etClockToBj(dd, +hm.slice(0, 2), +hm.slice(2));
    pts.push([t, p]);
  }
  if (!pts.length) throw new Error('腾讯分时解析为空');

  // 昨收：qt 节点里是「~」分隔的快照，第 5 个字段是昨收。拿不到就交给前端
  // 退回「较本时段开盘」的口径，不硬编一个假的 0 轴。
  let pre = 0;
  const qt = node && node.qt && node.qt[code];
  if (Array.isArray(qt) && +qt[4] > 0) pre = +qt[4];
  return { pre, pts };
}

/* 美东钟点 → 北京「MM-DD HH:MM」。
   美东 09:30 = 北京 22:30（冬令时）/ 21:30（夏令时），美股一个交易日的分时
   在横轴上正好跨过零点，所以日期必须跟着一起进位，不能只加小时。 */
function etClockToBj(dd, hh, mm) {
  const y = +dd.slice(0, 4), mo = +dd.slice(4, 6), da = +dd.slice(6, 8);
  // 当作纯钟表时刻算（Date.UTC），再加时差；夏令时 +12h、冬令时 +13h
  const t = new Date(Date.UTC(y, mo - 1, da, hh, mm) + (usDst(y, mo, da) ? 12 : 13) * 3600e3);
  const p2 = (n) => (n < 10 ? '0' + n : '' + n);
  return p2(t.getUTCMonth() + 1) + '-' + p2(t.getUTCDate()) + ' '
    + p2(t.getUTCHours()) + ':' + p2(t.getUTCMinutes());
}

/* 美东是否在夏令时：3 月第二个周日 02:00 起，11 月第一个周日 02:00 止。
   只按日期算，不精确到小时——分时横轴上差一小时只在换时令那两天出现，
   而那两天本来就没有分时数据。 */
function usDst(y, mo, da) {
  if (mo < 3 || mo > 11) return false;
  if (mo > 3 && mo < 11) return true;
  const nthSun = (m, n) => {
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    return 1 + ((7 - first) % 7) + (n - 1) * 7;
  };
  return mo === 3 ? da >= nthSun(3, 2) : da < nthSun(11, 1);
}

/* 美股代码的交易所后缀（AAPL.OQ 这种）。腾讯的日线接口不认裸代码：
   给 usAAPL 只会回「上市首日 + 最新」两条，加后缀才是完整序列。
   后缀从 qt 快照的第 3 个字段取，一只只查过一次就记下来。 */
const TX_US_SUFFIX = {};
async function txUsSuffix(code) {
  if (TX_US_SUFFIX[code]) return TX_US_SUFFIX[code];
  try {
    const r = await fetch('https://qt.gtimg.cn/q=us' + code, {
      headers: { 'User-Agent': UA, Referer: 'https://gu.qq.com/' },
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) return null;
    const t = new TextDecoder('gbk').decode(await r.arrayBuffer());
    const m = /="([^"]*)"/.exec(t);
    const f = m ? m[1].split('~') : [];
    const full = f[2] || '';
    if (full.indexOf('.') > 0) { TX_US_SUFFIX[code] = full; return full; }
  } catch (e) { /* 下一轮再试 */ }
  return null;
}

/** 腾讯日线兜底。A 股/港股走 newfqkline 的 qfqday，美股走 day（无复权）。
 *  两边列序一致：日期,开,收,高,低,量 —— 和东财那边重排后的 o/h/l/c 正好对得上。 */
async function fetchTxKline(sid, lim) {
  let sym = txCodeOf(sid);
  if (!sym) return null;
  const isUs = sym.slice(0, 2) === 'us';
  if (isUs) {
    /* 个股必须带交易所后缀（AAPL.OQ），裸代码只回「上市首日 + 最新」两条；
       指数反过来——usNDX/usINX/usDJI 裸代码就是完整序列，而快照里给的后缀是
       「.NDX」这种点开头的串，拼成 us.NDX 多一层不确定性，不要。 */
    const suf = await txUsSuffix(sym.slice(2));
    if (suf) sym = 'us' + suf;
  }
  const url = 'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get'
    + '?param=' + sym + ',day,,,' + lim + ',qfq';
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://gu.qq.com/' },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error('腾讯 K 线 HTTP ' + r.status);
  const j = await r.json();
  const node = j && j.data && (j.data[sym] || j.data[Object.keys(j.data)[0]]);
  const rows = node && (node.qfqday || node.day);
  if (!Array.isArray(rows) || !rows.length) throw new Error('腾讯 K 线为空');
  const bars = rows.map((a) => [a[0], +a[1], +a[3], +a[4], +a[2], +a[5]])
    .filter((b) => b[1] > 0 && b[4] > 0);
  // 裸代码的历史接口只给两条（首日 + 最新），那不是 K 线，别拿它充数
  if (!bars.length || (isUs && bars.length < 10)) throw new Error('腾讯 K 线解析为空');
  return bars;
}

/* 新浪外盘期货日线：四个期货标的的 K 线兜底。接口一次吐全历史（340KB），
   只要最后 lim 根，所以按尾部字符串切，不做整份 JSON.parse——
   Worker 免费版 10ms 的 CPU 预算，解析 340KB 会把它吃光。 */
async function fetchSinaFutKline(sid, lim) {
  const sym = SINA_FUT[sid];
  if (!sym) return null;
  const r = await fetch('https://stock2.finance.sina.com.cn/futures/api/openapi.php/'
    + 'GlobalFuturesService.getGlobalFuturesDailyKLine?symbol=' + sym, {
    headers: { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error('新浪期货日线 HTTP ' + r.status);
  const txt = await r.text();
  const rows = txt.match(/"date":"\d{4}-\d{2}-\d{2}","open":"[\d.]+","high":"[\d.]+","low":"[\d.]+","close":"[\d.]+"/g) || [];
  const bars = [];
  for (const s of rows.slice(-lim)) {
    const m = /"date":"([\d-]+)","open":"([\d.]+)","high":"([\d.]+)","low":"([\d.]+)","close":"([\d.]+)"/.exec(s);
    if (!m) continue;
    bars.push([m[1], +m[2], +m[3], +m[4], +m[5], 0]);
  }
  if (!bars.length) throw new Error('新浪期货日线解析为空');
  return bars;
}

async function serveOvProbe(url) {
  /* ?trial=1：日经/KOSPI 的分时源试打。这两只没有腾讯/新浪期货的对应代码，
     唯一可能是新浪的全球指数接口——但它在当前出口上到底通不通、返回什么结构，
     在部署环境里打一发比猜快。只放白名单 URL，不做通用转发。 */
  if (url.searchParams.get('trial') === '1') {
    const LIST = [
      ['sina_json_v2', 'https://quotes.sina.cn/global/api/json_v2.php/GlobalService.getMinLine?symbol=int_nikkei'],
      ['sina_openapi', 'https://quotes.sina.cn/global/api/openapi.php/GlobalService.getMinLine?symbol=int_nikkei'],
      ['sina_jsonp', 'https://quotes.sina.cn/global/api/jsonp_v2.php/var%20t=/GlobalService.getMinLine?symbol=int_nikkei'],
      ['sina_kline', 'https://quotes.sina.cn/global/api/openapi.php/GlobalService.getKLine?symbol=int_nikkei&day=1'],
      ['sina_hq', 'https://hq.sinajs.cn/list=int_nikkei'],
      ['sina_kospi', 'https://hq.sinajs.cn/list=int_kospi'],
      /* Yahoo 是唯一一个同时覆盖日经、KOSPI、外盘期货、美债的免费源。
         沙箱出口实测 429（Edge: Too Many Requests），线上出口未必同样待遇，
         所以放到部署环境里打一发——通了就能一次性替掉四五个单点。 */
      ['yahoo_n225', 'https://query1.finance.yahoo.com/v8/finance/chart/%5EN225?interval=1m&range=1d'],
      ['yahoo_ks11', 'https://query1.finance.yahoo.com/v8/finance/chart/%5EKS11?interval=1m&range=1d'],
      ['yahoo_nq', 'https://query2.finance.yahoo.com/v8/finance/chart/NQ%3DF?interval=1m&range=1d'],
      ['yahoo_tnx', 'https://query1.finance.yahoo.com/v8/finance/chart/%5ETNX?interval=1m&range=1d'],
    ];
    const rows = await Promise.all(LIST.map(async ([k, u]) => {
      const t0 = Date.now();
      try {
        const r = await fetch(u, {
          headers: { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' },
          signal: AbortSignal.timeout(7000),
        });
        const t = await r.text();
        return { k, s: r.status, ms: Date.now() - t0, bytes: t.length, head: t.slice(0, 260) };
      } catch (e) {
        return { k, s: 0, ms: Date.now() - t0, err: String((e && e.message) || e).slice(0, 60) };
      }
    }));
    return json({ ok: true, mode: 'trial', rows });
  }
  const snap = String(url.searchParams.get('snap') || '').trim();
  if (snap) {
    const sids = snap.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20);
    if (!sids.length) return json({ ok: false, error: 'snap 为空' });
    const out = [];
    for (const host of ['push2delay', 'push2']) {
      const t0 = Date.now();
      try {
        const r = await fetch('https://' + host + '.eastmoney.com/api/qt/ulist.np/get'
          + '?fltt=2&invt=2&secids=' + sids.join(',')
          + '&fields=f2,f3,f4,f12,f13,f14', {
          headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' },
          signal: AbortSignal.timeout(7000),
        });
        const j = await r.json().catch(() => null);
        const diff = (j && j.data && j.data.diff) || [];
        out.push({
          host, s: r.status, ms: Date.now() - t0,
          rows: (Array.isArray(diff) ? diff : Object.values(diff))
            .map((x) => ({ secid: (x.f13 != null ? x.f13 + '.' : '') + x.f12, n: x.f14, p: x.f2, chg: x.f3, d: x.f4 })),
        });
      } catch (e) {
        out.push({ host, s: 0, ms: Date.now() - t0, err: String((e && e.message) || e).slice(0, 80) });
      }
    }
    return json({ ok: true, mode: 'snap', out });
  }

  const sids = String(url.searchParams.get('sids') || '').split(',')
    .map((s) => s.trim()).filter((s) => isOvSid(s)).slice(0, 6);
  if (!sids.length) return json({ ok: false, error: 'sids 需为逗号分隔的 secid（最多 6 个）' });
  const hosts = String(url.searchParams.get('hosts') || 'push2his,push2delay,push2')
    .split(',').map((s) => s.trim()).filter((h) => /^push2[a-z]*$/.test(h)).slice(0, 3);
  const vs = String(url.searchParams.get('v') || '1,3')
    .split(',').map((s) => +s).filter((n) => n >= 1 && n <= 4).slice(0, 4);

  /* 变体：
     1 trends2 原样（A 股/美股这条一直通）
     2 trends2 + ut（缺 token 被拒时会回 200 空体，不报错，所以要和大写一起看）
     3 kline klt=1 分钟线——分时拿不到时的替代路径，前端按点画折线即可
     4 kline klt=101 日线（K 线弹窗同源） */
  const PATHS = {
    1: (s) => '/api/qt/stock/trends2/get?secid=' + s
      + '&fields1=f1,f2,f3,f4,f5,f6,f7,f8&fields2=f51,f53&iscr=0&ndays=1',
    2: (s) => '/api/qt/stock/trends2/get?secid=' + s
      + '&ut=fa5fd1943c7b386f172d6893dbfba10b&fields1=f1,f2,f3,f4,f5,f6,f7,f8'
      + '&fields2=f51,f53&iscr=0&iscca=0&ndays=1',
    3: (s) => '/api/qt/stock/kline/get?secid=' + s + '&klt=1&fqt=1&lmt=400'
      + '&end=20500101&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57',
    4: (s) => '/api/qt/stock/kline/get?secid=' + s + '&klt=101&fqt=1&lmt=60'
      + '&end=20500101&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57',
  };

  const jobs = [];
  for (const sid of sids) {
    for (const host of hosts) {
      for (const v of vs) {
        jobs.push((async () => {
          const t0 = Date.now();
          try {
            const r = await fetch('https://' + host + '.eastmoney.com' + PATHS[v](sid), {
              headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' },
              signal: AbortSignal.timeout(6000),
            });
            const j = await r.json().catch(() => null);
            const arr = (j && j.data && (j.data.trends || j.data.klines)) || null;
            const ref = v === 3 ? j && j.data && j.data.preClose : null;
            return {
              sid, host, v, s: r.status, ms: Date.now() - t0,
              n: Array.isArray(arr) ? arr.length : 0,
              pre: ref || (j && j.data && (j.data.preClose || j.data.preSettlement)) || 0,
              head: Array.isArray(arr) && arr.length ? String(arr[arr.length - 1]).slice(0, 24) : '',
            };
          } catch (e) {
            return { sid, host, v, s: 0, ms: Date.now() - t0, err: String((e && e.message) || e).slice(0, 50) };
          }
        })());
      }
    }
  }
  const rows = await Promise.all(jobs);
  // 汇总成「每只一行、域×变体一列」的矩阵，比按请求顺序滚一遍好读
  const bySid = {};
  for (const r of rows) {
    const k = r.host.replace('push2', 'p') + '/v' + r.v;
    (bySid[r.sid] = bySid[r.sid] || []).push(
      r.n ? k + '=' + r.n : (r.err ? k + '=✗' : k + '=[s' + r.s + ']'));
  }
  return json({ ok: true, mode: 'trends', rows, summary: bySid });
}

/* 隔夜/亚太条目的 K 线：同一个 secid，换成东财的日线接口。
   分时回答「今天怎么走」，K 线回答「现在这个位置算高还是低」——
   隔夜卡上那几个指数（纳指、金价、A50）价格在什么区间里，光看一根分时看不出来。
   前复权（fqt=1）：指数无所谓，但期货连续合约换月会跳空，不复权就是一根假缺口。
   缓存 5 分钟：日线一天只变一次，点开时才请求，不值得为它做秒级。 */
async function serveShares(url, env, ctx) {
  const code = String(url.searchParams.get('code') || '').trim();
  const isIx = url.searchParams.get('ix') === '1';
  if (code && !/^\d{6}$/.test(code)) return json({ ok: false, error: 'code 非法' }, 60);
  const key = code ? 'shares/' + code + '.json' : (isIx ? 'shares/ix.json' : 'shares/last.json');
  const ttl = code || isIx ? 1800 : 300;

  const cache = await getCache();
  const ck = new Request('https://etf-board.internal/' + key, { method: 'GET' });
  if (cache) {
    try {
      const hit = await cache.match(ck);
      if (hit) return hit;
    } catch (e) { /* 缓存读失败继续回源 */ }
  }

  let obj;
  try {
    obj = await readAsset(env, key);
  } catch (e) {
    // 失败只缓存 60 秒：pipeline 一旦补上数据，页面不用再等半小时
    return json({ ok: false, code: 'SHARES_ERR', error: '读取份额数据失败: ' + (e.message || e) }, 60);
  }
  if (!obj) return json({ ok: false, code: 'NO_SHARES', error: '份额数据还没生成' }, 60);

  const h = new Headers();
  if (obj.etag) h.set('ETag', obj.etag);
  h.set('Content-Type', 'application/json; charset=utf-8');
  h.set('Cache-Control', 'public, max-age=' + ttl);
  h.set('Access-Control-Allow-Origin', '*');
  const resp = new Response(obj.body, { headers: h });
  if (cache) {
    try {
      const p = cache.put(ck, resp.clone());
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p);
      else await p;
    } catch (e) { /* 忽略 */ }
  }
  return resp;
}

/* ================================================================
 * 全 A 市场结构：集中度 × 宽度
 * ================================================================
 * 口径：TOP3 三级行业成交额 ÷ 全 A 个股成交额，行业取 EM2016（244 个三级）。
 * 一只股票只归一个三级行业，互不重叠；没有三级归属的（极少数）只进分母。
 *
 * 两条取数路，同一个口径：
 *   盘中 —— 拉一次全 A 列表（f12/f3/f6），按 MKT_IND_OF 归行业现算
 *   其余 —— 读 mkt_hist.json（管线每天 16:35 回算的 250 天）
 *
 * 为什么不用东财板块接口现算了：那张表是申万口径（名字带 Ⅱ/Ⅲ），和 EM2016
 * 的 244 个三级名只重合 89 个，筛不全就抛错，整块卡片跟着挂。
 */
const MKT_CVER = 'em2016-l3';
const MKT_LIVE_KEY = 'mkt-live-v1';    // 最近一次成功的盘中快照
const MKT_LIVE_GAP = 5 * 60 * 1000;    // 5 分钟写一次：一天 60 来次，够“最近”，也不吃 KV 额度

/* 沪深主板 + 创业板 + 科创板。北交所在历史回算里就剔了，这里保持一致，
   否则盘中 c 的分母比历史大 1% 左右，点会整体往下飘。
   分四段是为了 pz 被限流时能逐段重试——比按页翻 53 次省得多。 */
const MKT_FS = ['m:1+t:2', 'm:1+t:23', 'm:0+t:6', 'm:0+t:80'];
const MKT_FS_ALL = MKT_FS.join(',');

/* 北京时间的「现在是哪一段」。
 *   live   09:15–15:05  每 30 秒重算
 *   settle 15:05–20:00  收盘值已成定局，但静态文件要等管线 16:35 才更新，
 *                       这段仍然现算，缓存放宽到 120 秒
 *   closed 其余         直接读静态
 * 不判节假日：休市日 clist 回来的是上一交易日的数据，由 f124 验日拦掉，
 * 自然落到静态。集合竞价（09:15–09:25）成交额还没起来，也会被 n>=1500 拦掉。 */
function mktClock() {
  const bj = new Date(Date.now() + 8 * 3600e3);
  const wd = bj.getUTCDay();
  const mins = bj.getUTCHours() * 60 + bj.getUTCMinutes();
  const day = bj.toISOString().slice(0, 10);
  const hhmm = String(bj.getUTCHours()).padStart(2, '0') + ':'
    + String(bj.getUTCMinutes()).padStart(2, '0');
  const workday = wd >= 1 && wd <= 5;
  const phase = !workday ? 'closed'
    : (mins >= 555 && mins < 905) ? 'live'
      : (mins >= 905 && mins < 1200) ? 'settle'
        : 'closed';
  return { phase, day, mins, hhmm, workday };
}

/* 250 天历史。isolate 内缓存 60 秒：盘中的 live 路径每次都要借它当 hist，
   不缓存就变成每分钟读一遍 30KB 的 JSON。 */
let _mktBase = { at: 0, h: null };
async function mktBase(env) {
  if (_mktBase.h && Date.now() - _mktBase.at < 60000) return _mktBase.h;
  let h = null;
  try {
    if (histSource(env)) {
      const a = await readAsset(env, 'mkt_hist.json');
      if (a) {
        const j = JSON.parse(await a.text());
        /* 只认自家口径。data 分支上那份是上一次发布留下的，换口径的当天它还是旧的，
           不校验就会拿旧口径的 c 配新口径的点云，当天的点直接被甩到云最顶上。 */
        if (j && Array.isArray(j.d) && j.d.length >= 60 && j.cVer === MKT_CVER) h = j;
      }
    }
  } catch (e) { /* 读不到就走内联那份，卡片不能因此空掉 */ }
  // 内联那份是部署时固化的，只作兜底：它的「最新一天」会随着不重新部署越来越旧
  if (!h && MKT_HIST && Array.isArray(MKT_HIST.d) && MKT_HIST.d.length >= 60) h = MKT_HIST;
  if (h) _mktBase = { at: Date.now(), h };
  return h;
}

/** 把一份 250 天的历史压成「最新一天 + 全量历史」。c/b 存的是千分位整数，
 *  出口统一换成百分数，页面直接显示。 */
function mktPack(h, src) {
  const i = h.d.length - 1;
  const u = h.u[i] || 0, w = h.w[i] || 0;
  return {
    ok: true, mode: 'close', d: h.d[i], asOf: h.d[i], snapAt: '',
    cVer: h.cVer || MKT_CVER,
    c: h.c[i] / 10, b: h.b[i] / 10,
    // 页面历史上用 stockUp/stockDn/stockN 这三个名字，保持兼容
    stockUp: u, stockDn: w, stockN: (u + w) || h.n[i] || 0,
    n: h.n[i] || 0, p5: (h.p5 && h.p5[i] / 10) || 0,
    amt: (h.a && h.a[i]) || 0,
    top3: h.t3 || [], inds: h.inds || (h.ind || []).length,
    /* TOP3 是成交额前三，不是涨幅前三，所以名字后面必须跟当天的涨幅：
       只给名字的「额前三」在普跌的日子会被读成「这三个在涨」。
       存的是「百分数 ×100」的整数（−292 = −2.92%），出口还原成小数。 */
    t3p: (h.t3p && h.t3p[i]) ? h.t3p[i].map((v) => v / 100) : [],
    t3a: (h.t3a && h.t3a[i]) || [],
    src,
    // 点散点时要用 t/ind 回答「那天钱压在哪条线」，光两个数字不够
    hist: { d: h.d, c: h.c, b: h.b, n: h.n, u: h.u, w: h.w, a: h.a,
      t3: h.t3 || [], t: h.t, ind: h.ind, p5: h.p5, cVer: h.cVer || '',
      t3p: h.t3p || [] },
  };
}

async function serveMktStatic(env, ctx, note) {
  const cache = await getCache();
  const key = new Request('https://etf-board.internal/mkt/static/v3', { method: 'GET' });
  // 带 note 的是诊断请求：不吃缓存，否则永远看不到这次失败的原因
  if (!note && cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return hit;
    } catch (e) { /* 缓存读失败不影响主流程 */ }
  }
  const h = await mktBase(env);
  if (!h) return json({ ok: false, code: 'NO_MKT', error: '市场结构数据还没有生成' }, 60);
  const out = mktPack(h, h === MKT_HIST ? 'inline' : 'file');
  // note 只在盘中现算失败时出现，页面不显示，留给 /api/mktprobe?t=kv 和排查用
  if (note) out.note = String(note).slice(0, 200);
  const res = json(out, 120);
  if (cache && ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(cache.put(key, res.clone()).catch(() => {}));
  }
  return res;
}

/** 一次 clist：pn=1 + 大 pz。字段只要代码/涨跌幅/成交额/时间戳，别的一律不带——
 *  5200 只 × 4 个字段约 250KB，多带 f14（名字）这份就要 600KB，白烧 CPU。 */
async function mktClist(host, fs, pz) {
  const qs = new URLSearchParams({
    pn: '1', pz: String(pz), po: '0', np: '1', fltt: '2', invt: '2',
    ut: 'bd1d9ddb04089700cf9c27f6f7426281', fid: 'f12',
    fs, fields: 'f12,f3,f6,f124',
  });
  const r = await fetch('https://' + host + '.eastmoney.com/api/qt/clist/get?' + qs, {
    headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' },
    signal: AbortSignal.timeout(6000),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  const d = j && j.data;
  if (!d || !d.diff) throw new Error('空壳');
  return { rows: Array.isArray(d.diff) ? d.diff : Object.values(d.diff), total: d.total || 0 };
}

/* 一批 700 只。线上探针实测（?t=sina）：700 只 169KB / 1.4 秒正常，
   900 只 URL 顶到 8.1KB 直接被新浪回 431，所以 700 是稳的上界。
   8 批 3 并发，约 4~5 秒。 */
const MKT_BATCH = 700;
/* 并发必须为 1：2026-12-14 09:45 实测，并发 3 时新浪对整批回 403（耗时 5 秒），
   8 批里 4 批失败，fetchAAll 整份丢弃 → /api/senti 退回昨天的历史日档，页面上
   是「截至 12-11 收盘」。串行 8 批每批 30~140ms，合计不到 1 秒，没有并发的理由。 */
const MKT_CONC = 1;

/** 一次批量报价。返回 {rows, day}，rows 的形状与东财 clist 对齐（f12/f3/f6/f124），
 *  下游 aggLive 不用区分来源。
 *
 *  为什么用新浪 hq：东财 ulist 连打 11 批会被限流（第 1 组就 502，快速失败不是超时）；
 *  新浪这个是老接口，全网行情软件在用，限流宽得多，而且一次能带 700 只。
 *  返回 GBK，按 utf-8 解出来中文是乱码——不管它：只需要 昨收/现价/成交额/日期
 *  四个位置，GBK 双字节不会落在 0x2C（逗号）和 0x22（引号）上，分隔符安全。 */
async function mktSinaBatch(codes) {
  const q = codes.map((c) => (c[0] === '6' ? 'sh' : 'sz') + c).join(',');
  const r = await fetch('https://hq.sinajs.cn/list=' + q, {
    headers: { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn' },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const txt = new TextDecoder('utf-8').decode(await r.arrayBuffer());
  const re = /hq_str_(?:sh|sz)(\d{6})="([^"]*)"/g;
  const rows = [];
  let day = '', m;
  while ((m = re.exec(txt))) {
    const f = m[2].split(',');
    if (f.length < 32) continue;
    if (!day && /^\d{4}-\d{2}-\d{2}$/.test(f[30])) day = f[30];
    const prev = +f[2], last = +f[3];
    rows.push({
      f12: m[1],
      // 停牌时现价为 0：算成平盘，成交额也是 0，aggLive 会把它排除在 n 之外
      f3: (prev > 0 && last > 0) ? (last - prev) / prev * 100 : 0,
      f2: last,     // 现价。全 A 聚合用不上，行业成分股那张表要显示，顺手带着
      f6: +f[9] || 0,
      f124: 0,      // 下面按批统一填，见 dsec
      /* ---- 涨跌停判定要的四列（只有 /api/senti 用，aggLive 不读）----
         东财 clist 有对应列的沿用真编号，盘口这两列东财没有，用显式名。
         注意 f20/f21 在东财是市值，绝不能借来当买一价/卖一价。 */
      f15: +f[4] || 0,   // 最高（东财 clist f15 = 最高）
      f16: +f[5] || 0,   // 最低（东财 clist f16 = 最低）：判一字板要用
      f17: +f[1] || 0,   // 今开（东财 clist f17 = 今开）：判 T 字板要用
      f18: prev,         // 昨收（东财 clist f18 = 昨收）
      b1: +f[6] || 0,    // 买一价
      b1v: +f[10] || 0,  // 买一量（股）
      a1: +f[7] || 0,    // 卖一价（封死为 0）
      // GBK 中文解成 utf-8 之后是乱码，但 ST 是 ASCII 字节，能完好保留
      st: /^\*?ST/.test(f[0]) ? 1 : 0,
    });
  }
  const dsec = day ? Date.parse(day + 'T00:00:00+08:00') / 1000 : 0;
  for (const x of rows) x.f124 = dsec;
  return { rows, day };
}

/** 拿全 A 的当日快照。
 *
 * 为什么不是 clist：它的 pz 被硬卡在 100（要 6000 只也只回 100 条，而且直接 502），
 * 5564 只按 100 翻页要 56 个子请求，免费版 50 就爆了。
 * 新浪批量 700 只一次，5223 只分 8 批。
 *
 * 已知偏差：表是每周刷新的，当期新上市的几只不在里面，不进分母（占比影响 <0.1pt）。
 * 北交所本来就不在表里，历史回算也剔了它，口径一致。
 *
 * 任一批失败就整份丢弃——半份列表会让集中度凭空偏低，比拿不到更糟。 */
async function fetchAAll() {
  const codes = Object.keys(MKT_IND_OF);
  const batches = [];
  for (let i = 0; i < codes.length; i += MKT_BATCH) batches.push(codes.slice(i, i + MKT_BATCH));

  const rows = [];
  const t0 = Date.now();
  /* 新浪 WAF 会随机拦掉某一批：整批回 403，还要拖 5 秒才响应，但紧挨着的下一批
     正常，隔几百毫秒重试同一批也正常（2026-12-14 实测 16 批里 1 批被拦，重试即过）。
     原来只重试一次、没有间隔，又要求「任一批失败整份丢弃」，于是一次随机拦截
     就把 /api/senti 打回昨天的历史日档，页面写「截至 12-11 收盘」。
     这里给每批 3 次机会、退避 400/800ms：最坏多花 1.2 秒，换来几乎不会整份丢。 */
  const fetchOne = async (b) => {
    for (let k = 0; ; k++) {
      try {
        return await mktSinaBatch(b);
      } catch (e) {
        if (k >= 2) throw e;
        await new Promise((res) => setTimeout(res, 400 * (k + 1)));
      }
    }
  };
  for (let i = 0; i < batches.length; i += MKT_CONC) {
    const part = await Promise.all(batches.slice(i, i + MKT_CONC).map((b) =>
      fetchOne(b).catch(() => null)));
    const bad = part.findIndex((x) => !x || !x.rows.length);
    if (bad >= 0) {
      const err = new Error('批量报价缺第 ' + (i + bad + 1) + '/' + batches.length + ' 组'
        + '（已取 ' + rows.length + ' 只）');
      err.tried = ['sina ' + batches.length + ' 批'];
      throw err;
    }
    for (const x of part) rows.push(...x.rows);
  }
  return { rows, tried: ['sina ' + batches.length + ' 批 / ' + rows.length + ' 只 / ' + (Date.now() - t0) + 'ms'] };
}

/** 纯聚合：一次遍历出 c / b / n / amt，再排一次出 p5。
 *  不建中间对象、不 split、不写正则——5200 只要压在几毫秒里。
 *  返回 day 是这批数据归属的交易日（按 f124 取众数），调用方拿它跟今天比对。 */
function aggLive(rows) {
  const NI = MKT_IND_NAMES.length;
  const indAmt = new Float64Array(NI);
  /* 行业的「今天涨了多少」，按成交额加权（一只票成交越大，说的话越算数）。
     之前 top3 只有名字，卡片上顺手写成「领涨 集成电路、电子元件、通信传输设备」，
     但那三个是成交额前三，跌的时候也是它们三个——名字后面不带数字，
     读者只能自己去猜，普跌的日子里就变成了明显的错话。 */
  const indPv = new Float64Array(NI);
  const amts = new Float64Array(rows.length);
  // f124 只会落在少数几天里（活跃股今天、停牌股停牌前），用 8 格线性表数众数
  const dayKey = [], dayCnt = [];
  let n = 0, up = 0, dn = 0, amt = 0, k = 0;

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r) continue;
    const t = r.f124;
    if (t > 0) {
      const dk = Math.floor((t + 8 * 3600) / 86400);
      const at = dayKey.indexOf(dk);
      if (at >= 0) dayCnt[at]++;
      else if (dayKey.length < 8) { dayKey.push(dk); dayCnt.push(1); }
    }
    const a = +r.f6;
    // 停牌、未上市、当日无成交：不进 n、不进成交额、不进 p5 分母
    if (!(a > 0)) continue;
    n++; amt += a; amts[k++] = a;
    const p = +r.f3;                       // fltt=2 时停牌给 '-'，转成 NaN，两边都不计
    if (p > 0) up++; else if (p < 0) dn++;
    const ix = MKT_IND_OF[r.f12];          // 没有三级归属的只进分母，与历史口径一致
    if (ix != null) {
      indAmt[ix] += a;
      if (p === p) indPv[ix] += a * p;     // 停牌那条 f3 是 '-'，NaN 不进分子
    }
  }
  if (!n) return null;

  // 众数日：取计数最大的那格
  let best = -1, bc = 0;
  for (let i = 0; i < dayKey.length; i++) if (dayCnt[i] > bc) { bc = dayCnt[i]; best = dayKey[i]; }
  const day = best < 0 ? '' : new Date(best * 86400e3).toISOString().slice(0, 10);

  // TOP3 一次遍历：不排序 244 个数，只维护三个槽
  let i0 = -1, i1 = -1, i2 = -1, v0 = 0, v1 = 0, v2 = 0;
  for (let i = 0; i < NI; i++) {
    const v = indAmt[i];
    if (v <= 0) continue;
    if (v > v0) { v2 = v1; i2 = i1; v1 = v0; i1 = i0; v0 = v; i0 = i; }
    else if (v > v1) { v2 = v1; i2 = i1; v1 = v; i1 = i; }
    else if (v > v2) { v2 = v; i2 = i; }
  }
  const t3i = [i0, i1, i2].filter((x) => x >= 0);
  const top3 = t3i.map((x) => MKT_IND_NAMES[x]);
  /* 名字后面必须跟数字。只给名字的「成交额前三」，在普跌的日子里会被读成
     「这三个在涨」——加涨幅（加权）和成交额，是涨是跌一眼就看出来。 */
  const top3p = t3i.map((x) => (indAmt[x] > 0 ? +(indPv[x] / indAmt[x]).toFixed(2) : 0));
  const top3a = t3i.map((x) => +(indAmt[x] / 1e8).toFixed(1));

  // 前 5% 个股成交额占比。typed array 的 sort 是纯数值排序，比普通数组快一个量级
  const sub = amts.subarray(0, k).sort();
  let cut = Math.max(1, Math.round(k * 0.05)), tail = 0;
  for (let i = k - cut; i < k; i++) tail += sub[i];

  return {
    day,
    c: amt > 0 ? (v0 + v1 + v2) / amt * 100 : 0,
    b: (up + dn) > 0 ? up / (up + dn) * 100 : 0,
    u: up, w: dn, n,
    amt: Math.round(amt / 1e8),
    p5: amt > 0 ? tail / amt * 100 : 0,
    top3, top3p, top3a,
  };
}

/* ---------------------------------------------------------------- 情绪取数
   5223 行的全 A 快照 /api/mkt 和 /api/senti 都要。不共用就是 16 个子请求，
   免费版子请求上限 50，一次抖动就可能超。所以这里做 isolate 级单飞 memo：
   30 秒 TTL、并发时共用同一个 promise、失败不入 memo（否则一次抖动会被
   钉死 30 秒，而那正好是盘中要看的 30 秒）。

   内存：5223 × 12 属性 ≈ 1 MB/isolate，远低于 128 MB 上限。
   ?t=raw / ?t=sentiraw 刻意不走 memo——诊断要看到真实的上游耗时。 */
let _aAllAt = 0, _aAllVal = null, _aAllWait = null;
async function aAllMemo(force) {
  if (!force && _aAllVal && Date.now() - _aAllAt < 30000) return _aAllVal;
  if (_aAllWait) return _aAllWait;
  const p = fetchAAll()
    .then((v) => { _aAllVal = v; _aAllAt = Date.now(); return v; })
    .catch((e) => { _aAllVal = null; throw e; })
    .finally(() => { if (_aAllWait === p) _aAllWait = null; });
  _aAllWait = p;
  return p;
}

/* 涨跌幅限制。20cm 是 688/300/301/302 —— 科创、创业板的 ST 仍是 20%；
   只有「主板 + ST/*ST」才是 5%。
   与 pipeline/gen_mkt_hist.mjs 里那份必须一致，否则盘中的「今天」和历史
   「那一刻」不是同一把尺子。（管线那边刻意忽略 isSt，因为历史 ST 状态不可回溯，
   而这里用的是当天简称，是准的——两边差异只影响几只 ST 票，且方向一致。） */
function sentiRate(code, isSt) {
  const s3 = code.slice(0, 3);
  if (s3 === '688' || s3 === '300' || s3 === '301' || s3 === '302') return 0.20;
  return isSt ? 0.05 : 0.10;
}

/** 中位数。入参就地排序，调用方别复用原数组。空样本返回 null 而不是 0——
 *  「样本没有」和「中位数恰好是 0」在盘面上是两件完全不同的事。 */
function medOf(a) {
  if (!a || !a.length) return null;
  a.sort((x, y) => x - y);
  const n = a.length;
  return +((n % 2) ? a[(n - 1) >> 1] : (a[n / 2 - 1] + a[n / 2]) / 2).toFixed(2);
}

/** 情绪聚合：单遍扫 5223 行，三类指标一次出。
 *
 *  A 类（昨日涨停池今日表现）：样本 N 在盘中固定不变，这是它 09:35 就能定调的
 *    根本原因——红盘率偏差 ≤10pt、大面率二元性极强（0% vs 16~30%）。
 *  B 类（封板率）：分子分母同为「到此刻」的累积量，比值抗时间，可直接看绝对值。
 *  C 类（涨停 / 炸板 / 跌停家数）：单向累积，盘中绝对值没有意义，只能同刻对标。
 *
 *  yzt / ydt 是「昨日」的两个池（来自 senti_hist.js）。传空就是样本不足，
 *  此时 A 类整块为 null —— 绝不填 0，0 会被读成「冰点」，是完全相反的信息。
 *
 *  wantList 时才拼三份名单：默认不拼，免费版 CPU 只有 10ms。
 */
function aggSenti(rows, yzt, ydt, wantList, useSt) {
  const ymap = yzt instanceof Map ? yzt : new Map(yzt || []);
  const yset = ydt instanceof Set ? ydt : new Set(ydt || []);
  const ps = [];                    // 昨涨停池成员的今日涨跌幅，用于中位数
  let n = 0, halt = 0, zt = 0, touch = 0, dtN = 0, diag = 0;
  let pn = 0, pRed = 0, pBig = 0, pPromo = 0, pTouch = 0;
  let dn = 0, dRed = 0, dStill = 0;
  let mx = 0;
  const tiers = [0, 0, 0, 0, 0, 0, 0, 0];   // 1..7 板，index 7 = 8 板及以上
  /* 涨停的三种形态：一字（开盘即封，买不到）/ T 字（开过口又回封）/ 换手（盘中
     才封上）。同一批涨停里一字多还是换手多，决定「这波你能不能参与」——
     一字板再多也和你没关系。判定要用最低价和开盘价，所以 sina 那批多带 f16/f17。 */
  let ztYz = 0, ztTz = 0, ztHs = 0;
  let zbHold = 0;                            // 炸板后现价仍 ≥ +7%：炸而未崩
  /* 昨日涨停池按板数分层。整体红盘率会被「池子大小」加权：一波首板普涨日里
     首板占九成，龙头那几只的表现被稀释。分开看才知道是「接力资金撤了」
     还是「高位票自己在走」。 */
  let pnLo = 0, pRedLo = 0, pnHi = 0, pRedHi = 0;
  const psLo = [], psHi = [];
  const indCnt = Object.create(null);        // 涨停按行业分布：普涨还是单赛道
  const ztL = wantList ? [] : null, zbL = wantList ? [] : null, dtL = wantList ? [] : null;
  const dayKey = [], dayCnt = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r) continue;
    const t = r.f124;
    if (t > 0) {                    // 众数日，与 aggLive 同一套 8 格线性表
      const dk = Math.floor((t + 8 * 3600) / 86400);
      const at = dayKey.indexOf(dk);
      if (at >= 0) dayCnt[at]++;
      else if (dayKey.length < 8) { dayKey.push(dk); dayCnt.push(1); }
    }
    const amt = +r.f6, last = +r.f2, prev = +r.f18;
    /* 停牌必须显式排除，且必须在判涨跌停之前。last=0 时 lastC=0 恒 <= 跌停价，
       不挡的话全部停牌股都会被算成跌停——实测这条会让跌停家数直接翻倍，
       连带污染封板率和「昨日跌停池仍跌停」。 */
    if (!(amt > 0) || !(last > 0) || !(prev > 0)) { halt++; continue; }
    n++;

    const pct = +r.f3;              // 百分比，10.0 = +10%
    /* useSt 为 false 时不看简称的 ST。收盘后回看历史那天，「今天的简称」和
       「那天的简称」可能不是一回事（11-13 之后才戴帽的票，简称里已经带了 ST，
       按 5% 判会把 -6% 的下跌算成跌停）。此时必须和 250 天日线口径一致——
       那边也是忽略 ST 的，否则名单条数会和卡片上的家数对不上（实测 44 vs 39）。
       盘中则相反：当天的 ST 就写在当天简称里，必须判 5%。 */
    const rate = sentiRate(r.f12, useSt ? r.st : 0);
    const prevC = Math.round(prev * 100), lastC = Math.round(last * 100);
    const limUp = Math.round(prevC * (1 + rate));
    const limDn = Math.round(prevC * (1 - rate));
    // 新股首日 / 复牌跳空没有涨跌幅限制，幅度能到 ±40%，超出 1.6 倍一律不计
    const band = pct <= rate * 160 && pct >= -rate * 160;

    /* 判定走整数分：round(昨收×1.05, 2) 在 x.xx5 边界会因二进制误差低一分
       （2.90×1.05=3.045 → 304 而不是 305），浮点容差必然错几只。
       再加一条强信号：卖一为空 + 买一有量 + 距涨停价 0.6pt 以内，无条件判封死。
       这条是兜底，用来绕开 rate 判断错（ST 摘帽当天）与 round 的全部风险。 */
    const isZt = (band && lastC >= limUp)
      || (band && r.a1 === 0 && r.b1 > 0 && pct >= rate * 100 - 0.6);
    const isDt = (band && lastC <= limDn)
      || (band && r.b1 === 0 && r.a1 > 0 && pct <= -rate * 100 + 0.6);
    // 涨停必然触板，但脏数据里偶有最高价 < 现价，所以两个条件取或
    const isTouch = isZt || (band && Math.round((+r.f15 || last) * 100) >= limUp);
    /* 诊断：涨幅与「涨停价换算出的涨幅」差在 0.02pt 以内却没判成涨停。
       这是 round 到分或 rate 判错的信号，正常必须为 0。只在 ?t=senti 里看。 */
    if (!isZt && Math.abs(pct - (limUp / prevC - 1) * 100) < 0.02) diag++;

    const lbY = ymap.get(r.f12);    // 昨日连板数，undefined = 昨日没涨停
    if (isZt) {
      zt++;
      const lb = lbY ? lbY + 1 : 1;
      if (lb > mx) mx = lb;
      tiers[lb >= 8 ? 7 : lb - 1]++;
      /* 一字 / T 字 / 换手。f16 缺失（0）时按换手算——宁可低估买不到的，
         也不要把一只换手板报成「一字，你买不到」。 */
      const openC = Math.round((+r.f17 || 0) * 100);
      const lowC = Math.round((+r.f16 || 0) * 100);
      if (lowC > 0 && lowC >= limUp) ztYz++;
      else if (openC > 0 && openC >= limUp) ztTz++;
      else ztHs++;
      const ix = MKT_IND_OF[r.f12];
      if (ix != null) indCnt[ix] = (indCnt[ix] || 0) + 1;
      if (ztL) ztL.push({ c: r.f12, n: MKT_STK_NAME[r.f12] || '', p: +pct.toFixed(2),
        px: last, a: amt, lb, seal: +(r.b1 * r.b1v).toFixed(0) });
    } else if (isTouch && zbL) {
      zbL.push({ c: r.f12, n: MKT_STK_NAME[r.f12] || '', p: +pct.toFixed(2), px: last, a: amt,
        lb: lbY || 0, seal: +(r.b1 * r.b1v).toFixed(0) });
    }
    if (isTouch) {
      touch++;
      /* 炸了之后还有多少价：只看「炸板家数」分不清是主动分歧还是被动错杀。
         阈值取 +7%（与「大面 ≤-7%」对称），炸完还在 7% 以上说明有人接。 */
      if (!isZt && pct >= 7) zbHold++;
    }
    if (isDt) {
      dtN++;
      if (dtL) dtL.push({ c: r.f12, n: MKT_STK_NAME[r.f12] || '', p: +pct.toFixed(2), px: last, a: amt });
    }

    if (lbY) {
      pn++;
      ps.push(pct);
      if (pct > 0) pRed++;
      if (pct <= -7) pBig++;
      if (isZt) pPromo++;
      if (isTouch) pTouch++;
      if (lbY >= 2) { pnHi++; psHi.push(pct); if (pct > 0) pRedHi++; }
      else { pnLo++; psLo.push(pct); if (pct > 0) pRedLo++; }
    }
    if (yset.has(r.f12)) {
      dn++;
      if (pct > 0) dRed++;
      if (isDt) dStill++;
    }
  }
  if (!n) return null;

  let best = -1, bc = 0;
  for (let i = 0; i < dayKey.length; i++) if (dayCnt[i] > bc) { bc = dayCnt[i]; best = dayKey[i]; }
  const day = best < 0 ? '' : new Date(best * 86400e3).toISOString().slice(0, 10);

  const mid = medOf(ps);

  /* 涨停的行业集中度：38 家涨停散在 30 个行业里是普涨，挤在 3 个行业里是
     单赛道行情——这两种「涨停 38 家」对第二天的意义完全相反，但只看家数
     一模一样。分母用 zt，没有三级行业归属的票留在分母里，所以占比只会偏低。 */
  let indTop = null, indTop3 = 0;
  const ixs = Object.keys(indCnt);
  if (ixs.length) {
    ixs.sort((a, b) => indCnt[b] - indCnt[a]);
    indTop = ixs.slice(0, 3).map((k) => ({ k: MKT_IND_NAMES[k] || k, c: indCnt[k] }));
    for (let i = 0; i < indTop.length; i++) indTop3 += indTop[i].c;
  }

  const out = {
    day, n, halt,
    zt, touch, zb: Math.max(0, touch - zt), dt: dtN, diag,
    seal: touch > 0 ? zt / touch : null,
    ladder: { t: tiers, mx },
    form: { yz: ztYz, tz: ztTz, hs: ztHs },
    zbHold,
    ind: indTop, indTop3,
    prem: pn ? {
      n: pn,
      red: pRed / pn,
      big: pBig / pn,
      mid,
      promo: pPromo,
      touchN: pTouch,
      lb: (pnLo || pnHi) ? {
        n1: pnLo, red1: pnLo ? pRedLo / pnLo : null, mid1: medOf(psLo),
        n2: pnHi, red2: pnHi ? pRedHi / pnHi : null, mid2: medOf(psHi),
      } : null,
    } : null,
    /* 昨日跌停池：样本 0 是常态（普涨日全市场 0 家跌停），此时整块 null，
       前端写「昨日无跌停」而不是 0%——那会被读成「一只都没翻身」。 */
    yprem: dn ? { n: dn, red: dRed / dn, still: dStill / dn } : null,
  };
  if (wantList) out.list = { zt: ztL, zb: zbL, dt: dtL };
  return out;
}

/* 昨日成交额分时累计（mkt_intra.json，管线每天 16:35 生成，读不到不报错）。
   盘中卡片要回答「较昨日同刻放量还是缩量」：10:30 的 6,000 亿和昨日全天
   1.35 万亿算出来的 -55% 是时间没走完，不是缩量。读不到时前端退回「只显示
   昨全天、不算环比」，绝不退回旧的全天环比。 */
let _mktIntra = { at: 0, h: null };
async function mktIntra(env) {
  if (_mktIntra.h && Date.now() - _mktIntra.at < 60000) return _mktIntra.h;
  let h = null;
  try {
    if (histSource(env)) {
      const a = await readAsset(env, 'mkt_intra.json');
      if (a) {
        const j = JSON.parse(await a.text());
        if (j && Array.isArray(j.days) && j.days.length) h = j;
      }
    }
  } catch (e) { /* 没有同刻基准不影响主数字 */ }
  if (h) _mktIntra = { at: Date.now(), h };
  return h;
}

/** live 值 + 历史序列。历史里若已经有今天（管线提前跑过），切掉尾巴，
 *  否则散点会在同一个位置叠两层点。 */
function mktLiveOut(live, base) {
  let hist = null;
  if (base && Array.isArray(base.d) && base.d.length >= 60) {
    hist = { d: base.d, c: base.c, b: base.b, n: base.n, u: base.u, w: base.w, a: base.a,
      t3: base.t3 || [], t: base.t, ind: base.ind, p5: base.p5, cVer: base.cVer || '',
      t3p: base.t3p || [] };
    if (hist.d.length && hist.d[hist.d.length - 1] === live.day) {
      for (const k of ['d', 'c', 'b', 'n', 'u', 'w', 'a', 'p5', 't', 't3p']) {
        if (Array.isArray(hist[k])) hist[k] = hist[k].slice(0, -1);
      }
      hist.t3 = live.top3;
    }
  }
  return {
    ok: true, mode: 'live', d: live.day, asOf: live.day, snapAt: live.hhmm,
    // 保留两位：JSON 里挂一串 21.212649572002377 既难看又白占字节
    cVer: MKT_CVER, c: +live.c.toFixed(2), b: +live.b.toFixed(2),
    stockUp: live.u, stockDn: live.w, stockN: live.u + live.w,
    n: live.n, p5: +live.p5.toFixed(2), amt: live.amt, top3: live.top3,
    // 名字 + 涨幅 + 成交额：前端要和名字并排显示，缺一个就得回头再查
    t3p: live.top3p || [], t3a: live.top3a || [],
    inds: MKT_IND_NAMES.length, src: 'em', hist,
  };
}

/* ---------------------------------------------------------------- 行业成分股
   卡片上「钱压在集成电路、电子元件、通信传输设备上」只是三个名字，回答不了
   「这 21% 是哪几只票堆出来的」。点开就要看到名单，而且要带当日涨跌和成交额——
   只给代码和简称，等于让人自己去一只只查。

   一个行业最多 224 只（汽车零部件），中位只有 11 只，一次新浪批量就拉完
   （实测 700 只 1.4 秒），不必走全 A 那条 8 批的路。所以这里是「按需现拉」，
   而不是从 /api/mkt 的快照里切：好处是点哪个行业都只要一次子请求，
   不受「刚才有没有人刷过全 A」的时序影响。

   30 秒桶缓存，与 /api/mkt 同频：两张界面上的数字是同一时刻的。
*/
async function serveInd(q, ctx) {
  const NI = MKT_IND_NAMES.length;
  // 行业名里带「其他」「Ⅱ」这类字符，前端必须 encodeURIComponent 后再传
  let i = -1;
  if (/^[0-9]+$/.test(q)) i = +q;
  else i = MKT_IND_NAMES.indexOf(q);
  if (!(i >= 0 && i < NI)) return json({ ok: false, code: 'NO_IND', error: '没有这个行业：' + q });

  const codes = MKT_IND_MEM[i] || [];
  if (!codes.length) return json({ ok: false, code: 'EMPTY_IND', error: '这个行业没有成分股' });

  const bucket = Math.floor(Date.now() / 30000);
  const key = new Request('https://etf-board.internal/ind/v1/' + i + '/' + bucket, { method: 'GET' });
  const cache = await getCache();
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return hit;
    } catch (e) { /* 缓存读失败不影响主流程 */ }
  }

  // 一次批量就够了，但仍重试一次：新浪偶发空回，重试比让用户再点一次便宜
  let got = null;
  for (let k = 0; k < 2 && !got; k++) {
    got = await mktSinaBatch(codes).catch(() => null);
    if (got && !got.rows.length) got = null;
  }
  if (!got) return json({ ok: false, code: 'UPSTREAM', error: '上游没返回，稍后再点一次' });

  let amt = 0, wsum = 0, up = 0, dn = 0, flat = 0, halt = 0;
  const mem = [];
  for (const r of got.rows) {
    const a = +r.f6 || 0;                 // 元
    const p = +r.f3;
    // 停牌 / 当日没成交：不给涨跌幅（0.00% 会被读成「平盘」，那是另一件事）
    if (!(a > 0) || !isFinite(p)) {
      halt++;
      mem.push({ c: r.f12, n: MKT_STK_NAME[r.f12] || '', p: null, px: 0, a: 0 });
      continue;
    }
    amt += a;
    if (p > 0) up++; else if (p < 0) dn++; else flat++;
    wsum += p * a;                        // 成交额加权：小票拉不动指数，也不该拉动这个数
    mem.push({ c: r.f12, n: MKT_STK_NAME[r.f12] || '', p: +p.toFixed(2), px: +r.f2 || 0, a });
  }
  // 成交额降序：看「这个行业的钱集中在谁身上」时，第一屏就该是答案
  mem.sort((x, y) => y.a - x.a);
  for (const m of mem) m.a = +(m.a / 1e8).toFixed(2);

  const out = {
    ok: true,
    ind: MKT_IND_NAMES[i], i, n: codes.length, day: got.day,
    amt: +(amt / 1e8).toFixed(1),
    pct: amt > 0 ? +(wsum / amt).toFixed(2) : null,
    up, dn, flat, halt,
    mem,
  };
  const res = json(out, 30);
  if (cache && ctx && typeof ctx.waitUntil === 'function') {
    try { ctx.waitUntil(cache.put(key, res.clone())); } catch (e) { /* 写缓存失败不影响响应 */ }
  }
  return res;
}

let _mktLiveAt = 0;
let _mktLiveSig = '';

async function serveMkt(env, ctx, url) {
  const clock = mktClock();
  const base = await mktBase(env);
  /* fresh=1：绕过内部 Cache API 与 30 秒 isolate memo，强制打一次上游。
     只给页面「重算」用——手动点击频率低，点完立刻能看到最新成交额。 */
  const fresh = !!(url && url.searchParams.get('fresh'));

  // 静态已经是最新（管线跑完之后），不必再打上游
  const baseDay = base && base.d.length ? base.d[base.d.length - 1] : '';
  if (!base || baseDay === clock.day) return serveMktStatic(env, ctx);
  if (clock.phase === 'closed') return serveMktStatic(env, ctx);

  const ttl = clock.phase === 'live' ? 30 : 120;
  const cache = await getCache();
  // 日期进键：跨日不会读到昨天那份
  const key = new Request('https://etf-board.internal/mkt/live/v3/' + clock.day, { method: 'GET' });
  const failKey = new Request('https://etf-board.internal/mkt/fail/v3/' + clock.day, { method: 'GET' });
  if (cache && !fresh) {
    try {
      const hit = await cache.match(key);
      if (hit) return hit;
    } catch (e) { /* 缓存读失败不影响主流程 */ }
    /* 刚断过就 20 秒内别再打。两个域名各等 6 秒，一轮 12 秒——不记这一笔，
       盘中页面每个请求都要白等 12 秒才拿到昨天的数，比不实时更难受。 */
    try {
      if (await cache.match(failKey)) return serveMktStatic(env, ctx, '刚刚失败过');
    } catch (e) { /* 忽略 */ }
  }
  const noteFail = () => {
    if (cache && ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(cache.put(failKey,
        new Response('1', { headers: { 'Cache-Control': 'max-age=20' } })).catch(() => {}));
    }
  };

  let live = null, err = '';
  try {
    // 走 isolate 级 memo：/api/senti 与它共用这 5223 行，不共用就是 16 个子请求
    const got = await aAllMemo(fresh);
    const agg = aggLive(got.rows);
    if (!agg) err = '无有效成交';
    else if (agg.day !== clock.day) err = '数据归属 ' + agg.day + '，不是今天（休市？）';
    else if (agg.n < 1500) err = '有效成交只有 ' + agg.n + ' 只（集合竞价？）';
    else {
      agg.hhmm = clock.hhmm; live = agg;
      /* 顺手把微盘 400 也算了：/api/overnight 那一格直接读这份 25 秒内的缓存，
         省得它在隔离环境里冷启动时再等一轮全 A 快照（等不到就缺一格）。 */
      try { await microcapChip(env, got.rows); } catch (e2) { /* 不影响主流程 */ }
    }
  } catch (e) {
    err = String((e && e.message) || e);
  }

  if (live) {
    const out = mktLiveOut(live, base);
    /* 昨日同刻：days 里取严格早于今天（live.day）的最后一个交易日。
       不能用自然日昨天——周一盘中要的是上周五，节假日同理。 */
    try {
      const intr = await mktIntra(env);
      if (intr) {
        let prev = null;
        for (const x of intr.days) if (x && x.d && x.d < live.day) prev = x;
        if (prev && Array.isArray(prev.at) && Array.isArray(prev.a)) out.intra = prev;
      }
    } catch (e) { /* 降级：不附 intra，前端不显示盘中环比 */ }
    const res = json(out, ttl);
    if (cache && ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(cache.put(key, res.clone()).catch(() => {}));
    }
    /* 留一份盘中快照。断连时给「几分钟前的盘中值」，比退回昨天收盘强——
       但写入要节制：5 分钟一次、值真变了才写。 */
    const sig = [live.day, live.c, live.b, live.amt].join('|');
    if (env && env.WATCH && sig !== _mktLiveSig
      && Date.now() - _mktLiveAt >= MKT_LIVE_GAP && kvWriteAllowed('mkt-live')) {
      _mktLiveAt = Date.now();
      _mktLiveSig = sig;
      const keep = { ...out };
      delete keep.hist;                    // 快照只要数字，30KB 的历史没必要跟着写
      const put = env.WATCH.put(MKT_LIVE_KEY, JSON.stringify(keep), { expirationTtl: 259200 });
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(Promise.resolve(put).catch(() => {}));
      else await put.catch(() => {});
    }
    return res;
  }

  // 上游不给：先给最近一次盘中快照，再给静态
  noteFail();
  try {
    if (env && env.WATCH) {
      const raw = await env.WATCH.get(MKT_LIVE_KEY);
      if (raw) {
        const s = JSON.parse(raw);
        if (s && s.d === clock.day && s.c > 0) {
          return json({ ...s, ok: true, mode: 'snap', src: 'kv', note: err }, 20);
        }
      }
    }
  } catch (e) { /* KV 也读不到，往下走静态 */ }
  return serveMktStatic(env, ctx, err);
}

/* ---------------------------------------------------------------- 情绪端点
   /api/senti 回答一个问题：**现在这个时刻，情绪是强还是弱。**

   三类指标混在一张卡上，但用法完全不同（详细口径见 aggSenti 的注释）：
     A 类 昨日涨停池今日表现 —— 样本盘中固定，09:35 就能定调，直接看绝对值
     B 类 封板率             —— 分子分母同为累积量，抗时间，直接看绝对值
     C 类 涨停/炸板/跌停家数  —— 单向累积，必须与「历史同一时刻」并列才有意义

   历史基准有两个来源，各管一段：
     senti_hist.js  250 天日线回算 → A 类分布 + 昨日两池（主力）
     senti_base.js  东财 15 天同刻曲线 → 只有「曾触板」一条（C 类的对照物）

   为什么跌停没有同刻对照：跌停池只有 lbt（最后封板时间），没有 fbt。
   lbt<=t 等价于「t 时刻跌停且此后再没开过板」，是严格下界——11-13 收盘 33 家
   里 26 家开过板，10:00 重建值只有 2。拿下界当基准，会让盘中真实的 5 家显示成
   「比历史多 150%」，方向恰好是最坏的假恐慌。所以跌停只报绝对值，恶化程度交给
   「昨日跌停池今日表现」（A 类，样本固定）。 */

let _sentiH = { at: 0, h: null };
async function sentiHist(env) {
  if (_sentiH.h && Date.now() - _sentiH.at < 60000) return _sentiH.h;
  let h = null;
  try {
    if (histSource(env)) {
      const a = await readAsset(env, 'senti_hist.json');
      if (a) {
        const j = JSON.parse(await a.text());
        // 只认自家口径（与 mktBase 同样的理由：换口径当天 data 分支上还是旧的）
        if (j && Array.isArray(j.d) && j.d.length >= 60 && j.cVer === 'senti-v1') h = j;
      }
    }
  } catch (e) { /* 读不到就用内联那份，卡片不能因此空掉 */ }
  if (!h && SENTI_HIST && Array.isArray(SENTI_HIST.d) && SENTI_HIST.d.length >= 60) h = SENTI_HIST;
  if (h) _sentiH = { at: Date.now(), h };
  return h;
}

/** 历史表新鲜度：昨日两个池的收盘价 vs 今日行情的「昨收」。
 *
 *  为什么不用日历日差：春节/国庆连休 9 天，日历差必然误杀；而「池内票今天的
 *  昨收等于它们上一交易日的收盘」这一条在任何休市长度下都成立。
 *  阈值取 75% 而不是 100%：当日除权的票，行情给的昨收是除权后的价，与探针
 *  存的除权前收盘对不上，这类票在池里通常有个位数。 */
function sentiProbe(rows, H) {
  const zpx = (H && H.zpx) || {};
  const codes = Object.keys(zpx);
  if (!codes.length) return { ok: false, hit: 0, n: 0 };
  let hit = 0, n = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const want = zpx[r.f12];
    if (want === undefined) continue;
    const prev = +r.f18;
    if (!(prev > 0)) continue;
    n++;
    if (Math.abs(prev - want) < 0.015) hit++;
  }
  return { ok: n >= 5 && hit / n >= 0.75, hit, n };
}

/** 同刻基准：取 at 里 <= 当前时刻的最后一档，横跨所有历史日取中位与极值。
 *  n=15 天时 min/max 是最不稳的两个次序统计量，但它们真实发生过——用户看到
 *  「41（27–51）」会自然理解成「波动大」，比一个孤零零的中位数更难被误读。 */
function sentiRef(mins) {
  const B = SENTI_BASE;
  if (!B || !Array.isArray(B.days) || !B.days.length) return null;
  const hh = Math.floor(mins / 60), mm = mins % 60;
  const t = hh * 10000 + mm * 100;
  let j = -1;
  for (let i = 0; i < B.at.length; i++) if (B.at[i] <= t) j = i;
  if (j < 0) return null;
  const v = B.touch.map((row) => row[j]).sort((a, b) => a - b);
  const n = v.length;
  return { at: B.at[j], n, med: v[(n - 1) >> 1], lo: v[0], hi: v[n - 1] };
}

/* ---- 当日情绪曲线：从今天两个池的首次封板时间回算 ----
 *
 * 面板上所有指标都只回答「现在多冷」，没有一个回答「还在往下掉还是已经横住」。
 * 而这个维度恰好能精确重建：东财涨停池与炸板池的 fbt 都是首次封板时间，所以
 * 「到 t 时刻曾触板几家」对**今天**同样成立——一次请求就能把 09:30 到现在整条
 * 曲线画出来，包括页面根本没打开的那些时段。这比前端采样强的地方就在这儿：
 * 采样只能记录「我打开着的时候」，曲线从这里开始才是完整的一天。
 *
 * 只画曾触板，不画涨停家数：炸板池没有炸板时间（只有炸板次数 zbc），
 * 「t 时刻是否封住」重建不出来。涨停家数的当日轨迹交给前端采样（page.js 的
 * SENTI_SAMPLES），两者量纲都是「家」，所以能同轴叠在一张图上。
 *
 * 两条线必须共用一组横坐标。今日曲线用基准那份 AT（49 档 5 分钟）+ 末尾一个
 * 「此刻」，历史那条只在这些档上有值——插值出来的「今天在历史之上」是画出来的
 * 错觉，不是数据。
 */

const SENTI_POOL_QS = 'ut=7eea3edcaed734bea9cbfc24409ed989&dpt=wz.ztzt'
  + '&Pageindex=0&pagesize=600';
const SENTI_POOL_HEAD = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
    + '(KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  Referer: 'https://data.eastmoney.com/',
};

/* 日期在这条链上有两种写法：senti_hist.d 是 2026-11-13（带横线，跟 clock.day
   一致），senti_base.days 是 20261113（东财池接口要的格式）。差一个横线，
   indexOf 就永远找不到，曲线会静默变成 null。统一在入口压平。 */
const flatDay = (d) => String(d || '').replace(/-/g, '');

async function sentiPool(kind, day) {
  const u = 'https://push2ex.eastmoney.com/getTopic' + kind + 'Pool?' + SENTI_POOL_QS
    + '&sort=fbt:asc&date=' + flatDay(day);
  /* 超时给 8 秒：本地沙箱 0.1 秒，但 CF 出口到 push2ex 实测 3.5 秒（探针 §pool），
     5 秒余量会随机截断，表现为「曲线时有时无」。 */
  const r = await fetch(u, { headers: SENTI_POOL_HEAD, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('pool ' + kind + ' HTTP ' + r.status);
  const j = await r.json();
  /* data 为 null 表示这天超出上游回溯窗口（约 14 个交易日），不是「零家涨停」。
     两者混为一谈会让曲线画成一条贴地的直线，看起来像「今天没人封板」。 */
  if (!j || !j.data || !Array.isArray(j.data.pool)) throw new Error('pool ' + kind + ' 无数据');
  return j.data.pool;
}

/** 历史同刻基准（中位 / 25 分位 / 75 分位），排除 day 本身。 */
function curveBase(at, day) {
  const B = SENTI_BASE;
  if (!B || !Array.isArray(B.at) || !Array.isArray(B.days)) return null;
  const hist = [];
  const k0 = flatDay(day);
  for (let i = 0; i < B.days.length; i++) {
    if (flatDay(B.days[i]) === k0) continue;   // 不能让今天给自己当基准
    if (Array.isArray(B.touch[i])) hist.push(B.touch[i]);
  }
  if (hist.length < 5) return null;
  const pick = (t) => { let j = -1; for (let k = 0; k < B.at.length; k++) if (B.at[k] <= t) j = k; return j; };
  const med = [], lo = [], hi = [];
  for (const t of at) {
    const j = pick(t);
    if (j < 0) { med.push(null); lo.push(null); hi.push(null); continue; }
    const v = hist.map((r) => r[j]).sort((a, b) => a - b);
    const n = v.length;
    med.push(v[(n - 1) >> 1]);
    lo.push(v[Math.floor((n - 1) * 0.25)]);
    hi.push(v[Math.ceil((n - 1) * 0.75)]);
  }
  return { med, lo, hi, n: hist.length };
}

const hhmmssOf = (mins) => Math.floor(mins / 60) * 10000 + (mins % 60) * 100;

/** 盘中实时曲线。失败一律返回 null，卡片不受影响。 */
async function sentiCurve(day, touchNow, mins, isLive) {
  const B = SENTI_BASE;
  if (!B || !Array.isArray(B.at) || !B.at.length) return null;
  const [zt, zb] = await Promise.all([sentiPool('ZT', day), sentiPool('ZB', day)]);
  /* 合并去重：一只票不可能同时在两个池里，但上游偶发重复投递（11-04 实测
     两池各重 4 个），不去重会把收盘值抬高。缺任何一池都不算：只有涨停池是
     「收盘仍封住」，会漏掉当天冲高炸板的票，低估 35%（11-13 10:00 实测）。 */
  const seen = new Set();
  const seq = [];
  for (const it of zt.concat(zb)) {
    const c = it && it.c;
    if (!c || seen.has(c) || !it.fbt) continue;
    seen.add(c);
    seq.push(+it.fbt);
  }
  seq.sort((a, b) => a - b);
  if (seq.length < 3) return null;   // 开盘头几分钟确实可能只有一两家，那时候不画

  const cumAt = (t) => {
    let lo = 0, hi = seq.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (seq[m] <= t) lo = m + 1; else hi = m; }
    return lo;
  };

  /* 午休（11:31–12:59）没有成交，此刻的档就是上午收盘那一档。拿 11:35 当档位，
     at 里就多出一个午休时间戳——横轴上那是一段空白，画出来是一根戳在 11:30 和
     13:00 中间的竖线，看着像数据错位。 */
  const nowT = isLive ? hhmmssOf(mins > 690 && mins < 780 ? 690 : mins) : 150000;
  /* 收盘态用 <=：15:00 那一档本身就是终点，用 < 会把它自己排掉，曲线少了尾巴。
     盘中用 < 则是为了不出现「此刻之后还有一个值」——那个值必然是 0 增长。 */
  const at = [];
  for (const t of B.at) if (isLive ? t < nowT : t <= nowT) at.push(t);
  if (isLive && (!at.length || at[at.length - 1] < nowT)) at.push(nowT);
  /* 两个点就画。原来要求 3 个，配合 15 分钟档位的后果是：09:30 到 10:00 之间
     最多只有「09:35 + 此刻」两点，曲线每天开盘半小时都是空白，而那正是短线
     最需要看的一段。档位已改 5 分钟（见 gen_senti_base.mjs），09:31 就有两点，
     一条从开盘拉到此刻的斜线，至少能读出「已经堆了几家」。 */
  if (at.length < 2) return null;

  const today = at.map((t) => cumAt(t));
  /* 末点用现算的曾触板覆盖：行情快照是秒级的，池子接口有几十秒的刷新延迟。
     两者差得多说明池子慢或判定口径不同（比如北交所），差多少照实带出去。 */
  const gap = touchNow != null ? touchNow - today[today.length - 1] : 0;
  if (touchNow != null) today[today.length - 1] = touchNow;

  const base = curveBase(at, day);
  if (!base) return null;

  /* 近 15 分钟新增：历史同一档的前后差，与今日同一个窗口对比。
     「此刻 31 家」说不出是刚加速完还是已经停下，加速度要说这件事。
     档位是 5 分钟一格，所以「15 分钟前」必须按时间找档，不能用 j-1——
     那样算出来的是 5 分钟增量，和历史对比时会把今天高估三倍。 */
  const t15 = Math.max(93000, hhmmssOf(Math.max(570, mins - 15)));
  const v15 = cumAt(nowT) - cumAt(t15);
  let v15med = null;
  {
    const pk = (t) => { let j = -1; for (let k = 0; k < B.at.length; k++) if (B.at[k] <= t) j = k; return j; };
    const j = pk(nowT);
    const j15 = pk(t15);
    if (j > 0 && j15 >= 0 && j > j15) {
      const ds = [];
      const k1 = flatDay(day);
      for (let i = 0; i < B.days.length; i++) {
        if (flatDay(B.days[i]) === k1 || !Array.isArray(B.touch[i])) continue;
        ds.push(B.touch[i][j] - B.touch[i][j15]);
      }
      ds.sort((a, b) => a - b);
      if (ds.length >= 5) v15med = ds[(ds.length - 1) >> 1];
    }
  }

  return {
    at, today, med: base.med, lo: base.lo, hi: base.hi, n: base.n,
    now: today[today.length - 1], v15, v15med, gap, src: 'pool',
  };
}

/** 收盘/降级态：同一条曲线，直接取基准表里那一天的行，不碰上游。
 *
 *  touchNow 是主接口用快照算出来的曾触板家数。不传它就会出现「卡片写 62、
 *  图上写 58」——两个口径都是对的（池子收的是东财认定的涨停，快照是我们自己
 *  按整数分判的，11-13 差 4 家），但并排出现在同一张卡上就是 bug。
 *  末点一律对齐快照，其余照池子，并在 gap 里记下差多少。 */
function sentiCurveStatic(day, touchNow) {
  const B = SENTI_BASE;
  if (!B || !Array.isArray(B.days)) return null;
  const k = flatDay(day);
  const i = B.days.findIndex((x) => flatDay(x) === k);
  if (i < 0 || !Array.isArray(B.touch[i])) return null;
  const row = B.touch[i];
  const at = B.at.slice();
  const base = curveBase(at, day);
  if (!base) return null;
  const today = row.slice();
  const now = touchNow != null ? touchNow : today[today.length - 1];
  const gap = now - today[today.length - 1];
  today[today.length - 1] = now;
  /* v15 用池值算，不用对齐后的末点：那 4 家是口径差，不是尾盘真的又封了 4 家，
     拿它算增量会造出一个不存在的「尾盘偷袭」。
     收盘那一档是 15:00，「15 分钟前」按时间回溯到 14:45，不能直接用 n-2：
     档位改成 5 分钟一格之后 n-2 是 14:55，只差 5 分钟，v15 会被砍到三分之一。 */
  const n = row.length;
  const minsOf = (t) => Math.floor(t / 10000) * 60 + Math.floor((t % 10000) / 100);
  const lastT = B.at[B.at.length - 1];
  const t15 = hhmmssOf(minsOf(lastT) - 15);
  let j15 = n - 1;
  while (j15 > 0 && B.at[j15] > t15) j15--;
  const v15 = (j15 < n - 1) ? row[n - 1] - row[j15] : null;
  let v15med = null;
  {
    const ds = [];
    for (let j = 0; j < B.days.length; j++) {
      if (flatDay(B.days[j]) === k || !Array.isArray(B.touch[j])) continue;
      ds.push(B.touch[j][n - 1] - B.touch[j][j15]);
    }
    ds.sort((a2, b2) => a2 - b2);
    if (ds.length >= 5) v15med = ds[(ds.length - 1) >> 1];
  }
  return {
    at, today, med: base.med, lo: base.lo, hi: base.hi, n: base.n,
    now, v15, v15med, gap, src: 'hist',
  };
}

/** 规则式状态判定。不用 0-100 加权分：各项的时间偏方向不一致（封板率 3 天
 *  偏高 1 天偏低），一组固定权重不可能同时标定盘中与收盘。
 *  按顺序匹配，第一条命中即生效，并把触发依据原样带出去——状态灯点开就能看到
 *  「为什么是退潮」，而不是一个说不清来源的分数。
 *  入参全是 0..1 比例；任何一项缺失就让判定降级，绝不拿 0 冒充。 */
/** 近 20 个交易日的红盘率轨迹，给卡片底部那条迷你折线用。
 *  单个数字只能回答「今天有多冷」，回答不了「冷到哪一步了」——连续 15 天
 *  30% 和刚从 70% 掉到 30% 是完全不同的处境。序列只有 20 个数，忽略不计成本。
 *  今天的点：历史表里已经有今天就不再补，否则（收盘后管线还没跑）追加一个。 */
function sentiTrail(H, agg) {
  if (!H || !H.d || !H.d.length) return null;
  const n = Math.min(20, H.d.length);
  const i0 = H.d.length - n;
  const out = {
    d: H.d.slice(i0),
    red: H.red.slice(i0).map((x) => +(x / 10).toFixed(1)),
    last: H.d[H.d.length - 1],
  };
  if (agg && agg.prem && agg.day && agg.day !== out.last) {
    out.d = out.d.concat([agg.day]);
    out.red = out.red.concat([+(agg.prem.red * 100).toFixed(1)]);
  }
  return out;
}

/** 历史分位：v 在近 250 天同类序列里的位置（0–100，越低越冷）。
 *  绝对阈值（红盘 45%、大面 15%）是拍出来的，换一年中枢漂移就不一定合适；
 *  分位回答的是「今天在历史上排第几冷」，这个不随中枢漂移。样本不足 60 天
 *  或 v 缺失一律返回 null——宁可不显示，也不给一个假分位。 */
function histPct(arr, v) {
  if (!Array.isArray(arr) || arr.length < 60 || v == null || !(v === v)) return null;
  let c = 0;
  for (let i = 0; i < arr.length; i++) if (arr[i] <= v) c++;
  return Math.round(c / arr.length * 100);
}

/** 三个 A/B 类指标的 250 天分位。prem 用 aggSenti 的口径（红盘/大面是 0–1 小数）。 */
function histPcts(H, prem) {
  if (!H || !H.d || !prem || !(prem.n > 0)) return null;
  const reds = H.red.map((x) => x / 1000);
  const bigs = H.big.map((x) => x / 1000);
  /* 晋级率的分母是「昨日涨停池大小」。普涨日之后池子可能只剩两三只，
     1/3 = 33% 这种数字会把分位分布整个拽歪，所以按样本 ≥10 只过滤。 */
  const proms = [];
  for (let i = 0; i < H.pn.length; i++) if (H.pn[i] >= 10) proms.push(H.promo[i] / H.pn[i]);
  return {
    red: histPct(reds, prem.red),
    big: histPct(bigs, prem.big),
    promo: histPct(proms, prem.promo / prem.n),
    n: proms.length,
  };
}

function sentiState(o) {
  const why = [];
  if (!o.prem) return { state: null, why: ['昨日涨停池样本不足，无法判定'] };
  const red = o.prem.red, big = o.prem.big;
  /* 昨日跌停池样本小于 10 只时不用它判档：5 只里 1 只继续跌停就是 20%，
     噪声大到能左右状态灯。样本不足就当没有这个条件。 */
  const still = (o.yprem && o.yprem.n >= 10) ? o.yprem.still : null;
  const pc = (x) => Math.round(x * 100) + '%';

  /* 跌停家数**不**作为独立触发条件。它是盘中系统性偏低的量（11-13 到 09:35
     才 2 家、收盘 39 家），拿它一票否决会让收盘的常态（近 15 天有 4 天 > 20 家）
     天天变成「冰点」。它只作为 why 里的一条补充证据，状态仍由 A 类定。 */
  if (red < 0.30 && (big >= 0.30 || (still != null && still >= 0.60))) {
    if (red < 0.30) why.push('昨涨停今日红盘 ' + pc(red) + ' < 30%');
    if (big >= 0.30) why.push('大面 ' + pc(big) + ' ≥ 30%');
    if (still != null && still >= 0.60) why.push('昨跌停仍跌停 ' + pc(still) + ' ≥ 60%');
    if (o.dt >= 20) why.push('跌停 ' + o.dt + ' 家');
    return { state: '冰点', why };
  }
  const mxBreak = o.yMx > 0 && o.ladder && o.ladder.mx < o.yMx;
  if (red < 0.45 && (big >= 0.15 || mxBreak)) {
    why.push('昨涨停今日红盘 ' + pc(red) + ' < 45%');
    if (big >= 0.15) why.push('大面 ' + pc(big) + ' ≥ 15%');
    if (mxBreak) why.push('最高板 ' + o.yMx + ' → ' + o.ladder.mx + '，断板');
    if (o.dt >= 20) why.push('跌停 ' + o.dt + ' 家（偏多）');
    return { state: '退潮', why };
  }
  if (red >= 0.65 && big < 0.05 && o.prem.promo >= o.yPromo) {
    why.push('昨涨停今日红盘 ' + pc(red) + ' ≥ 65%');
    why.push('大面 ' + pc(big) + ' < 5%');
    why.push('晋级 ' + o.prem.promo + ' 家 ≥ 昨日 ' + o.yPromo + ' 家');
    return { state: '发酵', why };
  }
  if (red >= 0.55 && big < 0.10) {
    why.push('昨涨停今日红盘 ' + pc(red) + ' ≥ 55%');
    why.push('大面 ' + pc(big) + ' < 10%');
    return { state: '修复', why };
  }
  why.push('红盘 ' + pc(red) + '、大面 ' + pc(big) + '，不满足任何档位的阈值');
  if (o.dt >= 20) why.push('跌停 ' + o.dt + ' 家（偏多，但涨跌停家数盘中不可比，不单独定档）');
  return { state: '分歧', why };
}

/** 收盘态：全部读 250 天回算的最后一天，不碰上游。
 *  梯队用 zpool 里的连板数重建——senti_hist 没单独存梯队，但它存了逐只 lbc。 */
function sentiPackClose(H, note) {
  const i = H.d.length - 1;
  const zt = H.zt[i], touch = H.touch[i], dt = H.dt[i];
  const pool = H.zpool[H.d[i]] || [];
  /* 「昨日」必须取 d[i-1] 的池，不能拿 zpool[lastDay]——收盘态时 lastDay 就是
     今天，用它当昨日会把今天的最高板拿去和今天的最高板比，断板永远不成立。 */
  const yPool = H.zpool[H.d[i - 1]] || [];
  let yMx = 0, yPromo = 0;
  for (const it of yPool) {
    const lb = it[1] || 1;
    if (lb > yMx) yMx = lb;
    if (lb >= 2) yPromo++;
  }
  const tiers = [0, 0, 0, 0, 0, 0, 0, 0];
  let mx = 0;
  for (const it of pool) {
    const lb = it[1] || 1;
    if (lb > mx) mx = lb;
    tiers[lb >= 8 ? 7 : lb - 1]++;
  }
  const pn = H.pn[i] || 0, ydn = H.ydtN[i] || 0;
  const out = {
    ok: true, mode: 'close', d: H.d[i], histDay: H.lastDay, snapAt: '',
    zt, touch, zb: Math.max(0, touch - zt), dt,
    seal: touch > 0 ? +(zt / touch).toFixed(3) : null,
    ladder: { t: tiers, mx },
    /* form（一字/T字/换手）、zbHold（炸而未崩）、ind（涨停行业分布）只存在于
       现算路径：senti_hist 是为 250 天回算写的紧凑格式，没存最低价和开盘价，
       重建不出来。这里明确给 null 而不是给 0，前端据此隐藏那几格。 */
    form: null, zbHold: null, ind: null, indTop3: null,
    prem: pn ? {
      n: pn,
      red: +(H.red[i] / 10).toFixed(1),
      big: +(H.big[i] / 10).toFixed(1),
      mid: +(H.mid[i] / 100).toFixed(2),
      promo: H.promo[i], touchN: H.touchN[i],
      promoRate: pn ? +(H.promo[i] / pn * 100).toFixed(1) : null,
      lb: null,
    } : null,
    yprem: ydn ? {
      n: ydn,
      red: +(H.ydtRed[i] / 10).toFixed(1),
      still: +(H.ydtStill[i] / 10).toFixed(1),
    } : null,
    yMx, yPromo,
    pct: pn ? histPcts(H, {
      n: pn, red: H.red[i] / 1000, big: H.big[i] / 1000, promo: H.promo[i],
    }) : null,
    trail: sentiTrail(H, null),
    /* 降级路径也尽量给曲线：基准表里就有那一天整条曾触板序列，不查上游。
       缺了它卡片会少一半信息，而这份数据是静态的、不会失败。 */
    curve: sentiCurveStatic(H.d[i], touch),
    ref: null, src: 'hist',
  };
  // 收盘态没有同刻可对标的东西（它自己就是收盘），ref 一律 null
  const st = sentiState({
    prem: pn ? { red: H.red[i] / 1000, big: H.big[i] / 1000, promo: H.promo[i] } : null,
    yprem: ydn ? { still: H.ydtStill[i] / 1000 } : null,
    dt, ladder: out.ladder, yMx, yPromo,
  });
  out.state = st.state; out.why = st.why;
  if (note) out.note = String(note).slice(0, 200);
  return out;
}

/* ---------------------------------------------------------------- 情绪清单的板块
   三张名单（涨停/炸板/跌停）在 worker 里是拿全 A 快照按涨幅判出来的，新浪那份
   报价只有价格和成交，没有板块归属。所以：
     行业 —— 走本地的 EM2016 三级映射（MKT_IND_OF），零请求、比东财池子自带的
              hybk 更细（「专用计算机设备」而不是截断的「计算机设」）；
     概念 —— 东财概念接口只能一只一只问，盘中 124 只必然超出子请求上限，所以
              收盘后由 pipeline/gen_concept_map.mjs 批量算好落成 stk_concept.json
              （最近 5 个交易日上过榜的票，约 300 只 / 10KB），这里只做 join。
   表里没有的票（当天新上榜）现场补查，最多 30 只：全市场报价占 8 个子请求
   （MKT_BATCH=700，5223 只分 8 批），免费版上限 50，剩 42 够用。实测冷启动
   1 秒内补齐，命中边缘缓存后 6ms；58 只清单里首板票约 25 只，不补的话
   「概念」一半是空的，一张表看着像坏了。
   查失败一律留空数组，前端显示「—」，绝不猜。 */
let _cmAt = 0, _cmVal = null;
async function conceptMap(env) {
  if (_cmVal && Date.now() - _cmAt < 600000) return _cmVal;
  let v = { m: {}, d: '' };
  try {
    const a = await readAsset(env, 'stk_concept.json');
    if (a) {
      const j = JSON.parse(await a.text());
      v = { m: (j && j.m) || {}, d: (j && j.d) || '' };
    }
  } catch (e) {
    /* 取不到就退回上次的内存副本；一次都没成功过就返回空表，清单照出，只是没有概念 */
    v = _cmVal || { m: {}, d: '' };
  }
  _cmVal = v;
  _cmAt = Date.now();
  return v;
}

const _cnMemo = new Map();          // code -> [概念]，isolate 内存，进程内有效
async function fetchConceptLive(code) {
  if (_cnMemo.has(code)) return _cnMemo.get(code);
  const url = 'https://datacenter.eastmoney.com/securities/api/data/v1/get'
    + '?reportName=RPT_F10_CORETHEME_BOARDTYPE'
    + '&columns=SECURITY_CODE,BOARD_NAME,IS_PRECISE'
    + '&filter=' + encodeURIComponent('(SECURITY_CODE="' + code + '")')
    + '&pageNumber=1&pageSize=60&source=HSF10&client=PC';
  /* 东财这个接口单只 40~200ms，12 个并发 280ms；偶尔会挑一两个返回非 200。
     重试一次就够——连续两次都失败，说明是限流而不是抖动，留空下次再说。 */
  for (let tryN = 0; tryN < 2; tryN++) {
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://emweb.securities.eastmoney.com/' },
        signal: AbortSignal.timeout(3000),
      });
      if (!r.ok) continue;
      const j = await r.json();
      const out = [];
      /* IS_PRECISE=1 才留：东财每只票挂 18~25 个板块，一半是「融资融券 / 沪股通 /
         浙江板块 / 2026中报预增」，不剔就把真题材淹了。剔完按接口顺序取前 3。 */
      for (const x of (j && j.result && j.result.data) || []) {
        if (String(x.IS_PRECISE) !== '1') continue;
        const nm = String(x.BOARD_NAME || '').trim();
        if (nm && !out.includes(nm)) out.push(nm);
        if (out.length >= 3) break;
      }
      /* 只有真拿到 200 才进缓存：把超时/限流的结果写进去，这只票在 isolate
         生命周期内就永远是空的了，而 isolate 可能活很久。 */
      _cnMemo.set(code, out);
      return out;
    } catch (e) { /* 下一轮 */ }
  }
  return [];
}

/** 给清单每行补 hy（行业）与 cn（概念）。只处理已经切片过的行，别对 5000 只跑。 */
async function attachSectors(env, arr, limit) {
  if (!arr || !arr.length) return arr;
  const cm = await conceptMap(env);
  const miss = [];
  for (const x of arr) {
    const ix = MKT_IND_OF[x.c];
    x.hy = ix == null ? '' : (MKT_IND_NAMES[ix] || '');
    const cn = cm.m[x.c];
    if (cn && cn.length) x.cn = cn;
    else if (miss.length < limit) miss.push(x);
  }
  /* 分批并发，每批 8 个：一次性打 20 个并发，东财会挑几个返回非 200，
     实测 58 只清单里 6 只因此落空。三批串起来总耗时仍在 1 秒上下。 */
  const want = miss.slice(0, limit);
  for (let i = 0; i < want.length; i += 12) {
    await Promise.all(want.slice(i, i + 12).map(async (x) => {
      x.cn = (await fetchConceptLive(x.c)) || [];
    }));
  }
  return arr;
}

async function serveSenti(env, ctx, url) {
  const clock = mktClock();
  const H = await sentiHist(env);
  if (!H) return json({ ok: false, code: 'NO_SENTI', error: '情绪历史还没有生成' }, 60);

  const listKind = (url && url.searchParams.get('list') || '').trim();
  const histIdx = H.d.length - 1;

  /* 「昨日」是哪一天，得分两种情形取，差一天就全错：
       live（交易时段）   H.lastDay 就是上一交易日，直接用它
       收盘 / 休市        今天的数据就是 H.d[histIdx]，昨日要往前挪一天
     判据用 phase 与 lastDay 两个条件而不是只看 phase：15:05–20:00 这段
     phase 还是 settle，但历史表可能已经跑到今天了。 */
  const dataIsHist = clock.phase === 'closed' || H.lastDay === clock.day;
  const yDay = dataIsHist ? H.d[histIdx - 1] : H.lastDay;
  const yPool = H.zpool[yDay] || [];
  let yMx = 0, yPromo = 0;
  for (const it of yPool) {
    const lb = it[1] || 1;
    if (lb > yMx) yMx = lb;
    if (lb >= 2) yPromo++;
  }
  const ydtPool = H.dpool[yDay] || [];

  /* 收盘态也现算一次，不再直接读静态日档。
     静态日档（sentiPackClose）只有家数、承接、梯队——一字板要最低价、开盘价，
     行业分布和板数分层要逐只行业归属，senti_hist 那份 250 天的紧凑格式存不下
     这些，于是收盘后和盘中看到的是两张信息量不同的卡片，同一块面板两套读法。
     现算失败会自己掉回 sentiPackClose（下面 !agg 那条），所以「上游挂了也能
     出数」这条没丢；120 秒边缘缓存兜住周末反复打开的成本。 */

  const cache = await getCache();
  // 收盘态的名单按「哪一天的名单」缓存，否则周末两天会互相覆盖
  const cacheDay = dataIsHist ? H.lastDay : clock.day;
  const key = new Request('https://etf-board.internal/senti/v1/'
    + cacheDay + (listKind ? '/' + listKind : ''), { method: 'GET' });
  /* fresh=1：绕过内部 Cache API 直连上游。缓存 key 是固定的内部 URL，跟请求的
     query 无关，所以界面上「重算」加个时间戳是骗自己的——必须显式让开。 */
  const fresh = !!(url && url.searchParams.get('fresh'));
  if (cache && !fresh) {
    try { const hit = await cache.match(key); if (hit) return hit; } catch (e) { /* 忽略 */ }
  }

  let agg = null, err = '';
  try {
    const got = await aAllMemo();
    const pr = sentiProbe(got.rows, H);
    /* 收盘态不做探针：探针比的是「池内票今天的昨收 vs 历史表最后一天的收盘」，
       这个等式只在盘中成立。周六打开页面时，行情本身就是 11-13 收盘价、
       昨收是 11-12，自然 0 命中——那不是历史过期，是问错了问题。
       收盘态的「昨日池」已经按 d[N-2] 取好了，直接信它。 */
    if (dataIsHist || pr.ok) {
      agg = aggSenti(got.rows, new Map(yPool), new Set(ydtPool), !!listKind, !dataIsHist);
    } else {
      /* 历史表不是上一交易日 → 承接/梯队/晋级整块降级，但家数和封板率照出。
         这一条宁可显示「—」也不能猜：拿两周前的池算今日承接，得到的是一个
         看起来很正常的假数字。 */
      agg = aggSenti(got.rows, null, null, !!listKind, !dataIsHist);
      err = '历史表停在 ' + H.lastDay + '（探针命中 ' + pr.hit + '/' + pr.n
        + '），承接指标已降级';
    }
    /* 数据归属允许两种：今天的实时行情，或历史表最后一天（收盘后再点名单）。
       其余一律作废——否则周六点名单会拿周五的行情冒充今天。 */
    if (agg && agg.day !== clock.day && agg.day !== H.lastDay) {
      err = '数据归属 ' + agg.day + '，既不是今天也不是历史表最后一天';
      agg = null;
    } else if (agg && agg.n < 1500) {
      err = '有效成交只有 ' + agg.n + ' 只（集合竞价？）';
      agg = null;
    }
  } catch (e) {
    err = String((e && e.message) || e);
  }

  if (!agg) {
    // 上游不给：退回静态日档，note 说明原因。绝不返回 0。
    return json(sentiPackClose(H, err), 20);
  }

  const isLive = agg.day === clock.day;
  // 同刻基准只对「盘中此刻」有意义；收盘态它自己就是终点，没有可比的那一刻
  const ref = isLive ? sentiRef(clock.mins) : null;
  /* 曲线不在这里拉池。收盘态从基准表直接读（那一天的整条序列，零上游）；
     盘中留给 /api/senti/curve 单独取——CF 出口到 push2ex 实测 3.5 秒，
     内联会把卡片本身也拖慢 3.5 秒，而卡片先出、曲线后补是更好的顺序。 */
  const curve = isLive ? null : sentiCurveStatic(agg.day, agg.touch);
  const out = {
    ok: true, mode: isLive ? 'live' : 'close', d: agg.day,
    snapAt: isLive ? clock.hhmm : '', histDay: H.lastDay,
    n: agg.n, halt: agg.halt,
    zt: agg.zt, touch: agg.touch, zb: agg.zb, dt: agg.dt,
    seal: agg.seal == null ? null : +agg.seal.toFixed(3),
    ladder: agg.ladder,
    form: agg.form, zbHold: agg.zbHold,
    ind: agg.ind, indTop3: agg.indTop3,
    prem: agg.prem && {
      n: agg.prem.n,
      red: +(agg.prem.red * 100).toFixed(1),
      big: +(agg.prem.big * 100).toFixed(1),
      mid: agg.prem.mid,
      promo: agg.prem.promo, touchN: agg.prem.touchN,
      promoRate: +(agg.prem.promo / agg.prem.n * 100).toFixed(1),
      lb: agg.prem.lb && {
        n1: agg.prem.lb.n1, mid1: agg.prem.lb.mid1,
        red1: agg.prem.lb.red1 == null ? null : +(agg.prem.lb.red1 * 100).toFixed(1),
        n2: agg.prem.lb.n2, mid2: agg.prem.lb.mid2,
        red2: agg.prem.lb.red2 == null ? null : +(agg.prem.lb.red2 * 100).toFixed(1),
      },
    },
    yprem: agg.yprem && {
      n: agg.yprem.n,
      red: +(agg.yprem.red * 100).toFixed(1),
      still: +(agg.yprem.still * 100).toFixed(1),
    },
    yMx, yPromo, ref, src: 'sina',
    /* 三个 A/B 类指标在 250 天里的分位。注意它用的是「今天」对比「过去 250 天
       收盘」，盘中拿收盘分布比盘中值本身有偏（盘中红盘率天然偏高，因为没走完），
       所以前端只把它当参照，不当档位判据——档位仍由 sentiState 的绝对阈值定。 */
    pct: histPcts(H, agg.prem),
    trail: sentiTrail(H, agg),
    curve,
  };
  if (err) out.note = err;

  const st = sentiState({
    prem: agg.prem,
    yprem: agg.yprem,
    dt: agg.dt, ladder: agg.ladder, yMx, yPromo,
  });
  out.state = st.state; out.why = st.why;

  if (listKind && agg.list) {
    const arr = (agg.list[listKind] || []).slice();
    /* 涨停先按连板高度降序，同高度再按封单额降序：梯队是主线，封单只决定同梯队
       里谁更硬。上一版只按封单排，一字板（封单大）会把 5 板的换手龙压到下面去。 */
    if (listKind === 'zt') arr.sort((p, q) => (q.lb || 0) - (p.lb || 0) || q.seal - p.seal);
    else arr.sort((p, q) => q.a - p.a);
    /* 先切片再补板块：只会渲染前 200 行，没必要给后面的票查概念 */
    const items = arr.slice(0, 200);
    await attachSectors(env, items, 30);
    out.list = { kind: listKind, items };
    out.cd = (await conceptMap(env)).d || '';
  }

  const res = json(out, clock.phase === 'live' ? 30 : 120);
  if (cache && !fresh && ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(cache.put(key, res.clone()).catch(() => {}));
  }
  return res;
}

/** 当日曲线单独一条链。跟 /api/senti 分开的理由只有一个：它要打两次 push2ex，
 *  而 CF 出口到那里的实测延迟是 3.5 秒。内联进主接口就等于让卡片本身也等 3.5 秒，
 *  而卡片上那些数字（涨停家数、封板率、承接）根本不需要池子。
 *
 *  缓存按 2 分钟分档：档位是 5 分钟一格，2 分钟缓存的曲线最多比页面慢半格，
 *  而且唯一会变的是末尾那个「此刻」点和 v15。2 分钟足够新鲜，又能挡住同一个
 *  人反复点重算。
 *  touch= 由主接口带过来：池子回算的收盘值与快照判定的曾触板可能差几家
 *  （11-13 实测 58 vs 62，北交所和 ST 的口径差），末点必须与卡片对齐，
 *  否则图上一个 58、上面写 62，看起来像两个数据源打架。 */
async function serveSentiCurve(env, ctx, url) {
  const clock = mktClock();
  const H = await sentiHist(env);
  if (!H) return json({ ok: false, code: 'NO_SENTI', error: '情绪历史还没有生成' }, 60);

  const dataIsHist = clock.phase === 'closed' || H.lastDay === clock.day;
  const day = dataIsHist ? H.lastDay : clock.day;
  const touchQ = +url.searchParams.get('touch');
  const touch = touchQ > 0 ? touchQ : null;

  const cache = await getCache();
  const slot = Math.floor(clock.mins / 2) * 2;
  const key = new Request('https://etf-board.internal/senti/curve/v2/'
    + flatDay(day) + '/' + slot + '/' + (touch || 0), { method: 'GET' });
  if (cache) { try { const hit = await cache.match(key); if (hit) return hit; } catch (e) { /* 忽略 */ } }

  let curve = null, err = '';
  try {
    curve = await sentiCurve(day, touch, clock.mins, !dataIsHist);
  } catch (e) {
    err = String((e && e.message) || e);
    curve = sentiCurveStatic(day, touch);
  }
  if (!curve) return json({ ok: false, d: day, error: err || '曲线拿不到' }, 30);

  const res = json({ ok: true, d: day, curve }, clock.phase === 'live' ? 120 : 600);
  if (cache && ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(cache.put(key, res.clone()).catch(() => {}));
  }
  return res;
}

/** 盘中这条链唯一的诊断口。上线后先打 ?t=raw：它会顺带跑一遍聚合并计时， *  一次就能回答三个问题——CF 出口能不能连 push2delay、pz=6000 是否被接受、
 *  5200 只的聚合吃多少 CPU。 */
async function serveMktProbe(url, env) {
  const t = url.searchParams.get('t') || 'raw';
  const clock = mktClock();

  if (t === 'kv') {
    let snap = null;
    try {
      if (env && env.WATCH) snap = JSON.parse((await env.WATCH.get(MKT_LIVE_KEY)) || 'null');
    } catch (e) { /* 忽略 */ }
    return json({ ok: true, t, clock, snap });
  }

  /* 摸清 clist 到底能一次要多少：线上两个域都回 502，得知道是 pz 太大还是
     这个 fs（全市场四段）本身被拒。单板块 + 递增 pz 是最小成本的切分。 */
  if (t === 'matrix') {
    const one = async (host, fs, pz) => {
      const t0 = Date.now();
      try {
        const a = await mktClist(host, fs, pz);
        return { host, fs: fs.length > 20 ? 'ALL' : fs, pz, rows: a.rows.length,
          total: a.total, ms: Date.now() - t0 };
      } catch (e) {
        return { host, fs: fs.length > 20 ? 'ALL' : fs, pz, error: String((e && e.message) || e).slice(0, 60),
          ms: Date.now() - t0 };
      }
    };
    const out = [];
    for (const pz of [100, 500, 1000, 3000, 6000]) out.push(await one('push2delay', 'm:1+t:2', pz));
    out.push(await one('push2delay', MKT_FS_ALL, 100));
    out.push(await one('push2', 'm:1+t:2', 1000));
    return json({ ok: true, t, clock, list: out });
  }

  /* clist 的 pz 被硬卡在 100（matrix 实测 pz=6000 也只回 100，而且直接 502）。
     5564 只按 100 翻页要 56 个子请求，免费版 50 就爆了。ulist 一次能带一批
     secid，代码表本来就在 MKT_IND_OF 里——看一批能塞多少只。 */
  if (t === 'ulist') {
    const n = +(url.searchParams.get('n') || 500);
    const codes = Object.keys(MKT_IND_OF).slice(0, n);
    const secids = codes.map((c) => (c[0] === '6' ? '1.' : '0.') + c);
    const t0 = Date.now();
    try {
      const rows = await emUlist(secids, 'f12,f3,f6,f124', 9000);
      const t1 = Date.now();
      const agg = aggLive(rows);
      return json({ ok: true, t, n, got: rows.length, ms: t1 - t0,
        urlLen: secids.join(',').length, dayMatch: !!(agg && agg.day === clock.day),
        agg: agg && { day: agg.day, c: +agg.c.toFixed(2), b: +agg.b.toFixed(2),
          n: agg.n, amt: agg.amt, top3: agg.top3 } });
    } catch (e) {
      return json({ ok: false, t, n, error: String((e && e.message) || e).slice(0, 120),
        ms: Date.now() - t0 });
    }
  }

  /* 只打 push2delay、不重试、单次计时：上面那次 500 只要 11.6 秒，
     得知道是上游本身慢，还是 emUlist 先试 push2 白等了两轮 8 秒超时。 */
  if (t === 'ulist2') {
    const out = [];
    for (const n of [300, 500, 600, 800]) {
      const codes = Object.keys(MKT_IND_OF).slice(0, n);
      const q = codes.map((c) => (c[0] === '6' ? '1.' : '0.') + c).join(',');
      const t0 = Date.now();
      try {
        const r = await fetch('https://push2delay.eastmoney.com/api/qt/ulist.np/get'
          + '?fltt=2&invt=2&fields=f12,f3,f6,f124&secids=' + q, {
          headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' },
          signal: AbortSignal.timeout(9000),
        });
        const j = await r.json();
        const d = (j && j.data && j.data.diff) || [];
        const arr = Array.isArray(d) ? d : Object.values(d);
        out.push({ n, urlLen: q.length, status: r.status, got: arr.length, ms: Date.now() - t0 });
      } catch (e) {
        out.push({ n, urlLen: q.length, error: String((e && e.message) || e).slice(0, 60), ms: Date.now() - t0 });
      }
    }
    return json({ ok: true, t, clock, list: out });
  }

  /* 把 serveMkt 的前半段拆开逐步计时：线上 /api/mkt 一直落 close，
     而 raw 探针同样的 fetchAAll 是通的，差别只在前面多读了一次 mktBase。 */
  if (t === 'live') {
    const out = {};
    const t0 = Date.now();
    const base = await mktBase(env);
    out.baseMs = Date.now() - t0;
    out.baseDay = base && base.d.length ? base.d[base.d.length - 1] : '';
    const t1 = Date.now();
    try {
      const got = await fetchAAll();
      out.fetchMs = Date.now() - t1;
      out.rows = got.rows.length;
      const agg = aggLive(got.rows);
      out.agg = agg && { day: agg.day, c: +agg.c.toFixed(2), b: +agg.b.toFixed(2),
        n: agg.n, amt: agg.amt };
      out.dayMatch = !!(agg && agg.day === clock.day);
      out.live = !!(agg && agg.day === clock.day && agg.n >= 1500);
    } catch (e) {
      out.fetchMs = Date.now() - t1;
      out.error = String((e && e.message) || e);
      out.tried = e.tried || null;
    }
    return json({ ok: true, t, clock, ...out });
  }

  /* 东财 ulist 连打会被限流（第 1 组三次全 502）。新浪 hq 批量是老接口，
     一次能带七八百只、返回纯文本，全网行情软件都在用，限流宽得多。
     只需 昨收/现价/成交额/日期 四个位置，中文名乱码无所谓（GBK 双字节
     不会落在 0x2C 逗号和 0x22 引号上，分隔符安全）。 */
  if (t === 'sina') {
    const n = +(url.searchParams.get('n') || 700);
    const codes = Object.keys(MKT_IND_OF).slice(0, n);
    const q = codes.map((c) => (c[0] === '6' ? 'sh' : 'sz') + c).join(',');
    const t0 = Date.now();
    try {
      const r = await fetch('https://hq.sinajs.cn/list=' + q, {
        headers: { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn' },
        signal: AbortSignal.timeout(8000),
      });
      const buf = await r.arrayBuffer();
      const t1 = Date.now();
      const txt = new TextDecoder('utf-8').decode(buf);
      let cnt = 0, amt = 0, first = '';
      const re = /hq_str_(?:sh|sz)(\d{6})="([^"]*)"/g;
      let m;
      while ((m = re.exec(txt))) {
        const f = m[2].split(',');
        if (f.length < 32) continue;
        if (!first && /^\d{4}-\d{2}-\d{2}$/.test(f[30])) first = f[30];
        cnt++;
        amt += +f[9] || 0;
      }
      return json({ ok: true, t, n, urlLen: ('https://hq.sinajs.cn/list=' + q).length,
        status: r.status, bytes: buf.byteLength, lines: cnt, day: first,
        amt: Math.round(amt / 1e8), fetchMs: t1 - t0, parseMs: Date.now() - t1 });
    } catch (e) {
      return json({ ok: false, t, n, error: String((e && e.message) || e).slice(0, 100),
        ms: Date.now() - t0 });
    }
  }

  if (t === 'clist') {
    const fs = url.searchParams.get('fs') || MKT_FS_ALL;
    const pz = +(url.searchParams.get('pz') || 6000);
    const host = url.searchParams.get('host') || 'push2delay';
    const t0 = Date.now();
    try {
      const a = await mktClist(host, fs, pz);
      const t1 = Date.now();
      const agg = aggLive(a.rows);
      return json({ ok: true, t, host, fs, pz, rows: a.rows.length, total: a.total,
        fetchMs: t1 - t0, aggMs: Date.now() - t1,
        dayMatch: !!(agg && agg.day === clock.day),
        agg: agg && { day: agg.day, c: +agg.c.toFixed(2), b: +agg.b.toFixed(2),
          n: agg.n, amt: agg.amt, top3: agg.top3 } });
    } catch (e) {
      return json({ ok: false, t, host, fs, pz, error: String((e && e.message) || e).slice(0, 120),
        ms: Date.now() - t0 });
    }
  }

  if (t === 'agg') {
    const now = Math.floor(Date.now() / 1000);
    const fixture = [
      { f12: '600519', f3: 1.2, f6: 8.0e9, f124: now },
      { f12: '300750', f3: -2.5, f6: 4.0e9, f124: now },
      { f12: '000001', f3: 0, f6: 1.0e9, f124: now },
      { f12: '601318', f3: '-', f6: 0, f124: now - 86400 * 30 },   // 停牌样本
      { f12: '999999', f3: 3.0, f6: 2.0e9, f124: now },            // 映射里没有的代码
    ];
    const agg = aggLive(fixture);
    return json({ ok: true, t, clock, fixture: fixture.length, agg });
  }

  /* 情绪判定的离线单测：7 只固定样本，把「哪种情形该判涨停」钉死。
     这几条是最容易错的地方——主板 ST 是 5% 而创业板 ST 仍是 20%、5% 涨幅的
     普通票不是涨停、停牌股不能算跌停、炸板不算涨停但要算曾触板。
     改 sentiRate 或判定顺序时先看这里有没有变红。 */
  if (t === 'senti') {
    const now = Math.floor(Date.now() / 1000);
    const mk = (code, prev, last, high, pct, st, extra) => ({
      f12: code, f2: last, f18: prev, f15: high, f3: pct, f6: 1e8,
      f124: now, b1: last, b1v: 1e6, a1: 0, st: st ? 1 : 0, ...extra,
    });
    const fixture = [
      mk('600000', 10.00, 11.00, 11.00, 10.0, 0),                       // 10cm 涨停
      mk('300001', 10.00, 12.00, 12.00, 20.0, 0),                       // 20cm 涨停
      mk('600001', 10.00, 10.50, 10.50, 5.0, 1),                        // 主板 ST 5% 涨停
      mk('600002', 10.00, 10.50, 10.60, 5.0, 0, { a1: 10.51, b1: 10.49 }), // 5% 坑股：不该判涨停
      mk('600003', 10.00, 10.30, 11.00, 3.0, 0, { a1: 10.29, b1: 10.28 }), // 炸板：触板未封
      mk('600004', 10.00, 0, 0, 0, 0, { f6: 0, f2: 0, a1: 0, b1: 0 }),   // 停牌：不能算跌停
      mk('300002', 10.00, 10.50, 10.60, 5.0, 1, { a1: 10.51, b1: 10.49 }), // 创业 ST 仍 20%，+5% 不涨停
    ];
    const yzt = new Map([['600000', 1], ['600002', 2]]);
    const agg = aggSenti(fixture, yzt, new Set(), true, true);
    const want = { zt: 3, zb: 1, dt: 0, n: 6, halt: 1, diag: 0 };
    const bad = Object.keys(want).filter((k) => agg[k] !== want[k])
      .map((k) => k + ': ' + agg[k] + ' ≠ ' + want[k]);
    if (agg.prem && agg.prem.n !== 2) bad.push('prem.n: ' + agg.prem.n + ' ≠ 2');
    return json({ ok: !bad.length, t, clock, want, got: {
      zt: agg.zt, zb: agg.zb, dt: agg.dt, n: agg.n, halt: agg.halt, diag: agg.diag,
      seal: agg.seal, ladder: agg.ladder, prem: agg.prem,
    }, bad });
  }

  /* 真实数据的情绪聚合：与 /api/senti 同一路径，但不吃缓存、不走 memo，
     用来量 aggSenti 到底吃多少 CPU（免费版 10ms，超过 3ms 就要拆请求）。 */
  if (t === 'sentiraw') {
    const H = await sentiHist(env);
    if (!H) return json({ ok: false, t, error: '情绪历史还没有生成' });
    const yPool = H.zpool[H.lastDay] || [];
    const ydtPool = H.dpool[H.lastDay] || [];
    const t1 = Date.now();
    try {
      const got = await aAllMemo();
      const t2 = Date.now();
      const pr = sentiProbe(got.rows, H);
      const agg = aggSenti(got.rows, pr.ok ? new Map(yPool) : null,
        pr.ok ? new Set(ydtPool) : null, true,
        !(clock.phase === 'closed' || clock.day === H.lastDay));
      return json({ ok: true, t, clock, histDay: H.lastDay,
        probe: pr, rows: got.rows.length, fetchMs: t2 - t1,
        aggMs: Date.now() - t2, ref: sentiRef(clock.mins),
        agg: agg && { day: agg.day, n: agg.n, halt: agg.halt, zt: agg.zt,
          touch: agg.touch, zb: agg.zb, dt: agg.dt, diag: agg.diag,
          seal: agg.seal, ladder: agg.ladder, prem: agg.prem, yprem: agg.yprem },
      });
    } catch (e) {
      return json({ ok: false, t, clock, error: String((e && e.message) || e),
        tried: e.tried || null, ms: Date.now() - t1 });
    }
  }

  /* 东财两个池从 CF 出口是否可达、盘中是否实时，只有真打一次才知道：
     push2ex 与 push2 是两个域名，前者在 worker 里一直没被调用过。 */
  if (t === 'pool') {
    const day = url.searchParams.get('day') || '';
    const H = await sentiHist(env);
    const d = day || (H && H.lastDay) || '';
    const t0 = Date.now();
    try {
      const [zt, zb] = await Promise.all([sentiPool('ZT', d), sentiPool('ZB', d)]);
      const t1 = Date.now();
      const fbts = zt.concat(zb).map((x) => +x.fbt).filter((x) => x > 0).sort((a, b) => a - b);
      const cum = (x) => { let c = 0; while (c < fbts.length && fbts[c] <= x) c++; return c; };
      /* mins= 用来在非交易时段演练盘中分支：at 会被截断到那个时刻并追加
         「此刻」点，这是收盘状态下唯一能验到 live 路径的办法。 */
      const mq = +url.searchParams.get('mins') || 0;
      const isLive = mq > 0 || (clock.phase === 'live' && d === clock.day);
      let cv = null;
      try { cv = await sentiCurve(d, null, mq || clock.mins, isLive); } catch (e) {
        cv = { error: String((e && e.message) || e) };
      }
      return json({ ok: true, t, clock, day: d, fetchMs: t1 - t0,
        ztN: zt.length, zbN: zb.length, sample: zt[0] || null, sampleZb: zb[0] || null,
        cum: { a935: cum(93500), b1000: cum(100000), c1130: cum(113000), d1500: cum(150000) },
        curve: cv && (cv.error ? cv : { at: cv.at, today: cv.today, med: cv.med,
          n: cv.n, now: cv.now, v15: cv.v15, v15med: cv.v15med, src: cv.src }),
      });
    } catch (e) {
      return json({ ok: false, t, day: d, error: String((e && e.message) || e),
        ms: Date.now() - t0 });
    }
  }

  const t0 = Date.now();
  try {
    const got = await fetchAAll();
    const t1 = Date.now();
    const agg = aggLive(got.rows);
    return json({ ok: true, t, clock, ver: MKT_CVER, rows: got.rows.length, tried: got.tried,
      fetchMs: t1 - t0, aggMs: Date.now() - t1,
      dayMatch: !!(agg && agg.day === clock.day),
      agg: agg && { day: agg.day, c: +agg.c.toFixed(2), b: +agg.b.toFixed(2),
        n: agg.n, amt: agg.amt, top3: agg.top3 } });
  } catch (e) {
    return json({ ok: false, t, clock, ver: MKT_CVER, error: String((e && e.message) || e),
      tried: e.tried || null, ms: Date.now() - t0 });
  }
}

async function serveEvents(env, ctx) {
  if (!histSource(env)) {
    return json({ ok: false, code: 'NO_SOURCE', error: '未配置历史数据源' });
  }
  // 走 getCache() 而不是直接取 caches.default：Node/容器里根本没有 caches 这个全局，
  // 硬引用会让整个接口 500（沙箱版实测踩过）。没有缓存层时退化为每次读源文件。
  const cache = await getCache();
  const key = new Request('https://etf-board.internal/events/v1', { method: 'GET' });
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return hit;
    } catch (e) { /* 缓存读失败不影响主流程 */ }
  }

  try {
    const a = await readAsset(env, 'hist/events.json');
    if (!a) return json({ ok: false, code: 'NOT_FOUND', error: '还没有异动快照' });
    const txt = await a.text();
    const res = new Response(txt, {
      headers: {
        ...CORS,
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=1800',
      },
    });
    if (cache && ctx && typeof ctx.waitUntil === 'function') {
      try { ctx.waitUntil(cache.put(key, res.clone())); } catch (e) { /* 忽略 */ }
    }
    return res;
  } catch (e) {
    return json({ ok: false, code: 'FETCH_ERR', error: String(e.message || e) });
  }
}

// ---------------------------------------------------------------- 日内分时
/**
 * 分时走新浪 minline：一次一天，含价格 / 均价 / 分钟量，约 14KB。
 *
 * 为什么不用东财 trends2（更「正宗」的行情接口）：实测裸域名
 * push2his.eastmoney.com、push2.eastmoney.com 都在 TLS 握手完成后直接空回复，
 * 沙箱和 Worker 两侧表现一致；分片域名 1./60.push2his 时好时坏，几十秒内
 * 打几次就整体失灵。新浪这条与全量快照同源（probe 里 1718 只稳定返回），
 * 链路风险最低——分时是高频调用的接口，不能压在一个会抽的源上。
 *
 * 返回紧凑数组：[时刻, 价, 均价, 分钟量]。240 个点用数组比对象数组省一半字节。
 */
/* 指数与期货：一张表同时管日线的 secid、分时的时区、以及前端用哪套交易时段。
   mkt 决定前端横轴按几个格、几条休息带：'a' 240 格、'hk' 330、'us' 390、'ft' 不等距。
   时区必须逐个写：东财 trends2 一律用北京时间打标签（美股 22:30 起、日经 08:00 起），
   而三张图统一按**市场本地时间**画，所以每类标的需要知道自己该换算到哪个时区。 */
const IDX_META = {
  ix_ndx: { sid: '100.NDX100', tz: 'America/New_York', mkt: 'us' },
  ix_spx: { sid: '100.SPX', tz: 'America/New_York', mkt: 'us' },
  ix_dji: { sid: '100.DJIA', tz: 'America/New_York', mkt: 'us' },
  ix_sox: { sid: '251.SOX', tz: 'America/New_York', mkt: 'us' },
  ix_sh: { sid: '1.000001', tz: 'Asia/Shanghai', mkt: 'a' },
  ix_kc50: { sid: '1.000688', tz: 'Asia/Shanghai', mkt: 'a' },
  ix_cyb: { sid: '0.399006', tz: 'Asia/Shanghai', mkt: 'a' },
  ix_hstech: { sid: '124.HSTECH', tz: 'Asia/Hong_Kong', mkt: 'hk' },
  ix_n225: { sid: '100.N225', tz: 'Asia/Tokyo', mkt: 'jp' },
  ix_ks11: { sid: '100.KS11', tz: 'Asia/Seoul', mkt: 'kr' },
  ft_nq: { sid: '103.NQ00Y', tz: 'America/New_York', mkt: 'ft' },
  ft_cn: { sid: '104.CN00Y', tz: 'Asia/Singapore', mkt: 'ft' },
  ft_gc: { sid: '101.GC00Y', tz: 'America/New_York', mkt: 'ft' },
  ft_cl: { sid: '102.CL00Y', tz: 'America/New_York', mkt: 'ft' },
};

/* 北京时间的 'YYYY-MM-DD HH:MM' → 目标时区的 'HH:MM'。
   走 Intl 而不是固定偏移：美东夏令时那几个月差一小时，写死 -13 会整整错一小时，
   而且错得很隐蔽——图上形状全对，只是每个刻度都偏一小时。 */
const tzFmtCache = new Map();
function bjToLocal(s, tz) {
  const iso = String(s).replace(' ', 'T') + ':00+08:00';
  const d = new Date(iso);
  if (!(d instanceof Date) || !isFinite(d.getTime())) return '';
  let f = tzFmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false,
    });
    tzFmtCache.set(tz, f);
  }
  const parts = f.formatToParts(d);
  let hh = '', mm = '';
  for (const p of parts) {
    if (p.type === 'hour') hh = p.value;
    else if (p.type === 'minute') mm = p.value;
  }
  if (hh === '24') hh = '00';
  return (hh && mm) ? hh + ':' + mm : '';
}

/* 指数/期货分时：2026-12-09 起完全不碰东财。
   那天东财 trends2 对 Cloudflare 出口一律 90~170ms 内断连——push2his /
   push2delay / push2 三个域全挂，换一个出口打同一个 URL 又能拿到完整 240 根，
   所以不是东财服务坏了，是它拒绝 Worker 的出口 IP（和欧股 185/186 同一个模式）。
   改走三家：A 股/港股/美股 NDX-SPX-DJI 用腾讯 minute（和港美个股同一条路），
   SOX/N225/KS11 用 CNBC（fetchCnbcMin 早就写好，一直没接线），期货用新浪。 */
const IDX_TX = {
  ix_sh: 'sh000001', ix_kc50: 'sh000688', ix_cyb: 'sz399006',
  ix_hstech: 'hkHSTECH',
  ix_ndx: 'usNDX', ix_spx: 'usINX', ix_dji: 'usDJI',
};

/* 40 只欧股（德国/法国 ETF 成分）。它们的 ticker 大量与美国公司重名，
   腾讯 usMinute 只认美股代码——gb_dte 会画出 DTE Energy、gb_alv 会画出
   Autoliv、gb_ai 会画出 C3.ai，全是另一家公司，比空图更容易误导。 */
const EU_SYMS = new Set([
  'gb_ads', 'gb_alv', 'gb_bas', 'gb_bnr', 'gb_cbk', 'gb_con', 'gb_dte', 'gb_dtg',
  'gb_enr', 'gb_hei', 'gb_hot', 'gb_mbg', 'gb_mrk', 'gb_mtx', 'gb_sap',
  'gb_ac', 'gb_aca', 'gb_ai', 'gb_air', 'gb_bn', 'gb_ca', 'gb_cap', 'gb_cs',
  'gb_dg', 'gb_dsy', 'gb_el', 'gb_enx', 'gb_erf', 'gb_gle', 'gb_mc', 'gb_ml',
  'gb_mt', 'gb_or', 'gb_ora', 'gb_pub', 'gb_saf', 'gb_san', 'gb_su', 'gb_tte',
  'gb_vie',
]);

/* 腾讯分钟线，和 fetchMinOversea 同一套响应结构。指数这一档有的带累计成交额
   （A 股/港股）、有的只有累计量（美股），解析按列数自适应。 */
async function fetchTxIdxMin(tc) {
  const us = tc.slice(0, 2) === 'us';
  /* 域名必须是 proxy.finance.qq.com：同一套路径放在 ifzq.gtimg.cn 上会被
     腾讯 WAF 拦成 501（和 fetchTxMin 里记的是同一个坑）。 */
  const url = 'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/'
    + (us ? 'usMinute' : 'minute') + '/query?code=' + tc;
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://gu.qq.com/' },
    signal: AbortSignal.timeout(7000),
  });
  if (!r.ok) throw new Error('TX HTTP ' + r.status);
  const j = await r.json();
  const node = j && j.data && j.data[tc];
  const arr = node && node.data && node.data.data;
  if (!Array.isArray(arr) || !arr.length) throw new Error('TX MIN empty');
  /* qt 第 4 位是昨收：指数没有 /api/sq 快照，涨跌幅基准只能从这里拿 */
  const ql = node && node.qt && node.qt[tc];
  const pre = Array.isArray(ql) && +ql[4] > 0 ? +ql[4] : 0;

  const pts = [];
  let cumV = 0, cumA = 0;
  for (const s of arr) {
    const a = String(s).trim().split(/\s+/);
    if (a.length < 3) continue;
    const hh = a[0];
    if (!/^\d{4}$/.test(hh)) continue;
    const p = +a[1];
    if (!isFinite(p) || p <= 0) continue;
    const t = hh.slice(0, 2) + ':' + hh.slice(2);
    const v = +a[2], amt = +a[3];
    const dv = isFinite(v) && v > cumV ? v - cumV : 0;
    if (isFinite(v) && v > cumV) cumV = v;
    if (isFinite(amt) && amt > cumA) cumA = amt;
    /* 指数不画均价线：腾讯这两列对指数不是「股数/金额」口径，算出来不是
       点位均价，画上去只会多一条谁也解释不了的线。 */
    pts.push([t, p, 0, dv]);
  }
  if (!pts.length) throw new Error('TX MIN empty');
  /* 半日市/收盘后上游会把收盘价一路铺满剩余时段，尾部零量同价砍掉 */
  while (pts.length > 1) {
    const last = pts[pts.length - 1], prev = pts[pts.length - 2];
    if (last[3] > 0 || last[1] !== prev[1]) break;
    pts.pop();
  }
  return { pts, pre };
}

async function fetchMinIdx(code) {
  const meta = IDX_META[code];
  /* 期货：新浪 GlobalFutures（东财 101~104 号段本来就不给 trends2） */
  if (meta.mkt === 'ft') {
    const f = await fetchSinaFutMin(meta.sid);
    if (f) return f;
    throw new Error('期货分时取不到');
  }
  const tc = IDX_TX[code];
  if (tc) {
    try {
      return await fetchTxIdxMin(tc);
    } catch (e) { /* 腾讯空包就落 CNBC：SOX 在腾讯是空壳，N225/KS11 没有代码 */ }
  }
  const c = await fetchCnbcMin(meta.sid);
  if (c) return c;
  throw new Error('指数分时上游都取不到（腾讯/CNBC）');
}

async function fetchMin(code) {
  if (IDX_META[code]) return fetchMinIdx(code);
  /* 港股/美股走腾讯 minute：新浪那两条 minline 只认 A 股（hk/us 前缀直接
     "Service not found"）。港股的 minute/query 与美股的 usMinute/query 是两个
     路径，返回都是「时刻 价 累计量 [累计额]」，量要自己做差分。 */
  if (/^(?:hk\d{5}|gb_)/.test(code)) return fetchMinOversea(code);
  /* 北交所必须带 bj 前缀：不加会被下面这条规则当成深市，拼出 sz920045，
     新浪对这个代码回的是空数组（实测 bj920045 有数据、sz920045 为空）。 */
  const sym = /^(sh|sz|bj)\d{6}$/.test(code) ? code
    : (code[0] === '5' || code[0] === '6' ? 'sh' : 'sz') + code;
  const url = 'https://quotes.sina.cn/cn/api/openapi.php/CN_MinlineService.getMinlineData'
    + '?symbol=' + sym + '&kind=min';
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' },
    signal: AbortSignal.timeout(7000),
  });
  if (!r.ok) throw new Error('SINA HTTP ' + r.status);
  const j = await r.json();
  const arr = j && j.result && Array.isArray(j.result.data) ? j.result.data : null;
  if (!arr || !arr.length) throw new Error('MIN empty');
  const pts = [];
  for (const x of arr) {
    const t = String(x.m || '').slice(0, 5);
    const p = +x.p;
    if (t.length !== 5 || !isFinite(p) || p <= 0) continue;
    // 09:25 是集合竞价撮合价，横轴上没有它的位置（09:30 那根已经含开盘）
    if (t < '09:30') continue;
    const avg = +x.avg_p;
    const v = +x.v;
    pts.push([t, p, isFinite(avg) && avg > 0 ? avg : 0, isFinite(v) && v > 0 ? v : 0]);
  }
  if (!pts.length) throw new Error('MIN empty');
  return pts;
}

/**
 * 港股/美股分时。腾讯 `minute/query`（港）与 `usMinute/query`（美）返回
 * 「HHMM 价 累计量 [累计额]」，时间是**当地交易时段**（港股 09:30–16:00，
 * 美股 09:30–16:00 美东），所以前端横轴要按市场换一套槽位（A 股 240 格，
 * 港股 330 格、美股 390 格）。
 *
 * 累计量必须差分：直接拿累计值画柱状图会画出一条单调上升的斜坡，而且每根
 * 柱子都比前一根高——看起来像"量能放大"，其实是口径错了。
 */
async function fetchMinOversea(code) {
  const isHk = code.startsWith('hk');
  const tc = isHk ? code : 'us' + code.slice(3).toUpperCase();
  const url = 'https://ifzq.gtimg.cn/appstock/app/' + (isHk ? 'minute' : 'usMinute')
    + '/query?code=' + tc;
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://gu.qq.com/' },
    signal: AbortSignal.timeout(7000),
  });
  if (!r.ok) throw new Error('TX HTTP ' + r.status);
  const j = await r.json();
  const node = j && j.data && j.data[tc];
  const arr = node && node.data && node.data.data;
  if (!Array.isArray(arr) || !arr.length) throw new Error('MIN empty');
  /* 这条响应里还夹着一行行情（qt），第 4 位就是昨收。带上它，前端不必再为
     「涨跌幅基准」单独打一次 /api/sq——指数那份也是随分时一起给的，两边口径一致。 */
  const ql = node && node.qt && node.qt[tc];
  const preTx = Array.isArray(ql) && +ql[4] > 0 ? +ql[4] : 0;

  const pts = [];
  let cumV = 0, cumA = 0;
  for (const s of arr) {
    const a = String(s).trim().split(/\s+/);
    if (a.length < 3) continue;
    const hh = a[0];
    if (!/^\d{4}$/.test(hh)) continue;
    const t = hh.slice(0, 2) + ':' + hh.slice(2);
    const p = +a[1];
    if (!isFinite(p) || p <= 0) continue;
    const v = +a[2], amt = +a[3];
    const dv = isFinite(v) && v > cumV ? v - cumV : 0;
    if (isFinite(v) && v > cumV) cumV = v;
    if (isFinite(amt) && amt > cumA) cumA = amt;
    /* 均价线：港股那份带累计成交额，直接算 VWAP；美股没有这一列，
       置 0 让前端跳过（前端对 avg<=0 的点是不画线的，不会掉到 0 轴）。 */
    const avg = (cumA > 0 && cumV > 0) ? cumA / cumV : 0;
    pts.push([t, p, avg, dv]);
  }
  if (!pts.length) throw new Error('MIN empty');
  /* 半日市（美股感恩节后、圣诞前夜都是 13:00 收）上游会把收盘价一路铺到
     16:00，那些点成交量是 0。留着会画出一条横到收盘的平线，看着像"下午
     三小时横盘不动"，其实是根本没有交易。只砍尾部，盘中的零量分钟照留。 */
  while (pts.length > 1) {
    const last = pts[pts.length - 1], prev = pts[pts.length - 2];
    if (last[3] > 0 || last[1] !== prev[1]) break;
    pts.pop();
  }
  return { pts, pre: preTx };
}

/** sym → 东财 secid。美股要挨个试三个市场号（纳斯达克/纽交所/美交所）。 */
function secidOf(sym, mk) {
  if (mk) return mk + '.' + (sym.startsWith('gb_') ? sym.slice(3).toUpperCase() : sym.slice(2));
  if (/^sh\d{6}$/.test(sym)) return '1.' + sym.slice(2);
  if (/^(sz|bj)\d{6}$/.test(sym)) return '0.' + sym.slice(2);
  if (/^hk\d{5}$/.test(sym)) return '116.' + sym.slice(2);
  if (/^gb_/.test(sym)) return '105.' + sym.slice(3).toUpperCase();
  return '';
}

/**
 * 单只行情（港股/美股）。A 股走 /api/quote 的批量快照就够，港美那边 fetchQuote
 * 只会拼 0./1. 前缀，硬塞进去会查成不存在的代码——所以单独开一个入口。
 *
 * 用 ulist.np/get 而不是 stock/get：后者从本机 curl 和 Worker 两侧都回空包
 * （HTTP 200 + 空 body，不是 4xx，最难查的那种），而 ulist 这条与全量快照
 * 同源，港美都稳定。
 *
 * 字段：f2 现价、f18 昨收、f6 成交额、f3 涨跌幅（%）、f14 名称。美股要挨个
 * 试三个市场号（105 纳斯达克 / 106 纽交所 / 107 美交所），空包一次就退避重试。
 */
async function fetchQuoteOne(sym) {
  const mks = sym.startsWith('gb_') ? ['105', '106', '107'] : [''];
  for (let round = 0; round < 2; round++) {
    for (const mk of mks) {
      const qs = new URLSearchParams({
        secids: secidOf(sym, mk),
        ut: 'bd1d9ddb04089700cf9c27f6f7426281',
        fltt: '2', invt: '2',
        fields: 'f2,f3,f6,f12,f14,f15,f16,f17,f18',
      });
      let d = null;
      try {
        const r = await fetch('https://push2delay.eastmoney.com/api/qt/ulist.np/get?' + qs, {
          headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' },
          signal: AbortSignal.timeout(7000),
        });
        if (r.ok) {
          const j = await r.json();
          const diff = j && j.data && j.data.diff;
          d = Array.isArray(diff) ? diff[0] : (diff && Object.values(diff)[0]);
        }
      } catch (e) { /* 下一轮 */ }
      if (d && d.f2 > 0) {
        return {
          px: +d.f2, pre: +d.f18, amt: +d.f6, chg: +d.f3, name: d.f14 || '',
          hi: +d.f15 || 0, lo: +d.f16 || 0, op: +d.f17 || 0,
        };
      }
      await new Promise((res) => setTimeout(res, 200));
    }
  }
  /* 东财那条今晚连着空包过几次（并发一高就抽），腾讯兜底至少把现价/涨跌/昨收
     拿回来——成交额和今日高低这四项腾讯这条串没有，置 0，前端会退化成
     「不接今日那根、成交额显示 -」，比整块头部空着好。 */
  try {
    const hq = await fetchHqRetry([sym]);
    const x = parseHq(sym, hq[sym]);
    if (x) return { px: x.p, pre: x.prev, amt: 0, chg: x.chg, name: '', hi: 0, lo: 0, op: 0 };
  } catch (e) { /* 两条都不行才算失败 */ }
  throw new Error('quote empty');
}

async function serveMin(ctx, code) {
  // 30 秒一桶：盘中够用，且同一桶内多人访问只打一次上游
  const bucket = Math.floor(Date.now() / 30000);
  const key = new Request('https://etf-board.internal/min/v2/' + code + '/' + bucket, { method: 'GET' });
  const cache = await getCache();
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return hit;
    } catch (e) { /* 缓存读失败不影响主流程 */ }
  }
  try {
    const out = await fetchMin(code);
    const pts = Array.isArray(out) ? out : out.pts;
    const pre = Array.isArray(out) ? 0 : (out.pre || 0);
    /* day：分时最后一根落在市场当地的哪个交易日。周末/假期查日经、KOSPI、
       费半时，前端靠它提示「这是最近一个交易时段」，而不是今天的分时。 */
    const day = Array.isArray(out) ? '' : (out.day || '');
    const res = json({ ok: true, code, n: pts.length, pts, pre, src: 'sina', day }, 30);
    if (cache && ctx && typeof ctx.waitUntil === 'function') {
      try { ctx.waitUntil(cache.put(key, res.clone())); } catch (e) { /* 忽略 */ }
    }
    return res;
  } catch (e) {
    return json({ ok: false, code, error: String(e.message || e) });
  }
}

/* ---------------------------------------------------------------- ETF 成分股穿透
   「ETF 涨了 1%，是哪几只权重股拉的？」——只看 ETF 自己的涨跌幅回答不了。

   数据分两段，来源不同、更新频率也差很远，必须分开缓存：

   1) 成分与权重：天天基金「基金档案 → 股票投资明细」，季报口径。宽基通常给到
      前 40 大、行业 ETF 前 20 上下、跨境前 10。**不是全部持仓**——季报只强制
      披露前十大，更全的要等半年报/年报或交易所每日 PCF 清单（PCF 是 XML，
      按日更新，解析成本高，暂时没接）。所以界面上必须写清「前 N 大 · 合计 x%」，
      否则用户会以为剩下的仓位不存在，把「前十大贡献 0.3%，ETF 涨 1%」当成算错。
      季报三个月才变一次，KV 存 3 天没有意义损失。

   2) 实时涨跌幅：hq.sinajs.cn 一次批量，A 股 / 港股 / 美股同一套接口。返回是
      GBK，要靠 TextDecoder('gbk') 解（Cloudflare 和 Node 都支持完整编码表）。
      一次请求带几十只标的，所以这批不吃 Cloudflare 的「每请求 50 个子请求」
      配额——那条限制是**子请求数**，不是标的数。

   权重合计与「其余部分」的贡献是这一栏的重点：前 N 大能解释多少、剩下多少是
   别的原因（其他持仓、折现溢价、现金），一眼分开看，比一个笼统的涨跌幅有用。
*/
const HOLD_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const HOLD_MAX = 60;          // 单次最多拉多少只成分股行情（一只一个代码，不是子请求）
const HOLD_KV_TTL = 3 * 86400;

async function fetchHoldHtml(code) {
  const url = 'https://fundf10.eastmoney.com/FundArchivesDatas.aspx?type=jjcc&code='
    + code + '&topline=' + HOLD_MAX;
  const r = await fetch(url, {
    headers: { 'User-Agent': HOLD_UA, Referer: 'https://fundf10.eastmoney.com/' },
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) throw new Error('HOLD HTTP ' + r.status);
  return r.text();
}

/**
 * 解析持仓表。页面里是多期表格纵向排列（本期 + 前几期），只取第一张——
 * 混着取会把同一只票算三四遍，权重瞬间超过 100%。
 *
 * 每行的 secid 藏在行情链接里（/unify/r/0.300308、/unify/r/116.09999），
 * 直接拿来当行情参数，省得自己判断沪/深/港/美。
 */
function parseHoldHtml(html) {
  const i = html.indexOf('<tbody>');
  if (i < 0) return null;
  const j = html.indexOf('</tbody>', i);
  const seg = html.slice(i + 7, j < 0 ? html.length : j);

  const nm = (/<h4[^>]*>[\s\S]*?title='([^']*)'/.exec(html) || [])[1] || '';
  const asof = (/截止至：[^>]*>([\d-]+)</.exec(html) || [])[1] || '';

  const items = [], seen = {};
  const re = /<tr>([\s\S]*?)<\/tr>/g;
  let m;
  while ((m = re.exec(seg))) {
    const tr = m[1];
    const sec = /\/unify\/r\/(\d+)\.([A-Za-z0-9.]+)/.exec(tr);
    const wm = />\s*([\d.]+)%\s*</.exec(tr);
    if (!sec || !wm) continue;
    // 占比四舍五入到 0.00% 的条目直接丢：它们贡献恒为 0，只会占行高，
    // 还会把「权重合计」的口径和行数搞乱
    if (!(+wm[1] > 0)) continue;
    const c = sec[2].toUpperCase();
    if (seen[c]) continue;
    seen[c] = 1;
    // 第一个 <a> 是代码、第二个是名称，后面还有「股吧 / 行情」两个链接
    const as = [];
    const ar = /<a[^>]*>([^<]*)<\/a>/g;
    let a;
    while ((a = ar.exec(tr))) as.push(a[1].replace(/&nbsp;/g, ' ').trim());
    const name = as.filter((x) => x && x.toUpperCase() !== c && !/^(股吧|行情|资讯)$/.test(x))[0] || '';
    items.push({ s: sec[1] + '.' + sec[2], c, n: name, w: +wm[1] });
  }
  if (!items.length) return null;
  return { name: nm, asof, items };
}

/** 东财 secid → 新浪代码。前缀：0 深、1 沪、116 港股、105/106/107 美股 */
function sinaSymOf(secid) {
  const k = String(secid).split('.');
  if (k.length !== 2) return null;
  const mk = k[0], c = k[1];
  if (mk === '0') return 'sz' + c;
  if (mk === '1') return 'sh' + c;
  if (mk === '116') return 'hk' + c;
  if (mk === '105' || mk === '106' || mk === '107') return 'gb_' + c.toLowerCase();
  return null;                 // 90/128 是 B 股，203 是回购，这类不画
}

/**
 * 单只行情字段是按市场分的，不能用一套下标套三个市场：
 *   A 股  sh600519  → 0 名称 1 今开 2 昨收 3 现价 …
 *   港股  hk00700   → 0 英文名 1 中文名 2 今开 3 昨收 4 高 5 低 6 现价 7 涨跌额 8 涨跌幅%
 *   美股  gb_aapl   → 0 名称 1 现价 2 涨跌幅%
 * 涨跌幅口径也不统一：A 股自己用现价/昨收算，港股美股直接取字段。
 *
 * prev（昨收）是给 PCF 算权重用的：权重 = 股数 × 昨收，和净值同口径。
 * 用现价算也行，但那样权重会跟着当日涨跌漂，同一只票上午和收盘的权重不一样。
 */
function parseHq(sym, raw) {
  if (!raw) return null;
  /* 腾讯用 ~ 分隔、新浪用 , 分隔。同一份代码里两个源都留着（腾讯主、新浪备），
     解析按分隔符自动分派，调用方不用关心这条行情是谁给的。 */
  if (raw.indexOf('~') >= 0) return parseHqTx(raw);
  const f = raw.split(',');
  if (!f.length) return null;
  if (sym.slice(0, 3) === 'gb_') {
    const p = +f[1], chg = +f[2];
    if (!(p > 0) || !isFinite(chg)) return null;
    // 新浪美股不给昨收，从涨跌幅倒推：p / (1 + chg/100)。chg=-100 时无解，交给下面判
    const prev = p / (1 + chg / 100);
    return { p, chg, prev: prev > 0 ? prev : 0 };
  }
  if (sym.slice(0, 2) === 'hk') {
    const p = +f[6], chg = +f[8], prev = +f[3];
    if (!(p > 0) || !isFinite(chg)) return null;
    return { p, chg, prev: prev > 0 ? prev : 0 };
  }
  const p = +f[3], prev = +f[2];
  if (!(p > 0) || !(prev > 0)) return null;
  return { p, chg: (p / prev - 1) * 100, prev };
}

/**
 * 腾讯行情串 → 和 parseHq 同一套结构。
 *
 * 字段（v_sz000001="51~平安银行~000001~11.60~11.64~11.62~…~-0.04~-0.34~…"）：
 *   1 名称  3 现价  4 昨收  32 涨跌幅%
 * A 股 / 港股 / 美股**下标完全一致**——这比新浪省事得多（新浪是三套下标：
 * A 股现价在 3、港股在 6、美股在 1，还各有一套涨跌幅口径）。所以腾讯这条
 * 只按一套下标取，不再分市场。
 */
function parseHqTx(raw) {
  const f = raw.split('~');
  const p = +f[3], prev = +f[4];
  if (!(p > 0) || !(prev > 0)) return null;
  const c = +f[32];
  const chg = isFinite(c) ? c : (p / prev - 1) * 100;
  return { p, chg, prev };
}

/** 内部代码（sh/sz/hk/gb_）→ 腾讯代码（美股是 us 前缀 + 纯大写） */
function toTxSym(sym) {
  return sym.slice(0, 3) === 'gb_' ? 'us' + sym.slice(3).toUpperCase() : sym;
}

/** 内部代码（sh/sz/hk/gb_）→ 新浪代码 */
function toSinaSym(sym) {
  return sym.slice(0, 2) === 'us' ? 'gb_' + sym.slice(2).toLowerCase() : sym;
}

/**
 * 腾讯批量行情。返回 { 内部代码: 原始串 }。
 *
 * 为什么拿它当主源：hq.sinajs.cn 对云端出口 IP 有随机风控，实测同一批代码
 * 连测 6 次，403 出现 2~3 次，且**与批量大小无关**（30 只和 279 只一样会 403）。
 * 也就是说失败不是「请求太大」，重试一次只有 4 成概率撞回来；一只 300 成分的
 * 宽基 ETF 只要这一批失手，整张成分表就变成「有持仓、零行情」。
 * qt.gtimg.cn 同样的代码连测 24 次（60/120/200/279 只各 6 次）零失败。
 */
async function fetchHqTx(syms) {
  if (!syms.length) return {};
  const r = await fetch('https://qt.gtimg.cn/q=' + syms.map(toTxSym).join(','), {
    headers: { 'User-Agent': HOLD_UA, Referer: 'https://gu.qq.com/' },
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) throw new Error('HQ(tx) HTTP ' + r.status);
  const text = new TextDecoder('gbk').decode(await r.arrayBuffer());
  const out = {};
  const re = /v_([A-Za-z0-9_]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(text))) {
    // 键换回内部代码，下游一律按 sym 取值，不关心上游是谁
    const sym = toSinaSym(m[1]);
    if (m[2]) out[sym] = m[2];
  }
  if (!Object.keys(out).length) throw new Error('HQ(tx) empty');
  return out;
}

/** 新浪批量行情（备用源）。腾讯那条挂了才走这里。 */
async function fetchHqSina(syms) {
  if (!syms.length) return {};
  const r = await fetch('https://hq.sinajs.cn/list=' + syms.join(','), {
    headers: { 'User-Agent': HOLD_UA, Referer: 'https://finance.sina.com.cn/' },
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) throw new Error('HQ HTTP ' + r.status);
  const text = new TextDecoder('gbk').decode(await r.arrayBuffer());
  const out = {};
  const re = /var hq_str_(\S+?)="([^"]*)"/g;
  let m;
  while ((m = re.exec(text))) out[m[1]] = m[2];
  /* 新浪这条链路会偶发「HTTP 200 但正文是 Forbidden / 空」——只解出 0 条却
     不报错，前端就拿不到任何涨跌幅。这里当失败抛出，交给上层重试。 */
  if (!Object.keys(out).length) throw new Error('HQ empty');
  return out;
}

/**
 * 一次批量行情：腾讯 3 次（退避）→ 新浪 2 次兜底。
 *
 * 重试次数为什么从 1 提到 3：新浪 403 是随机风控，不是请求有问题，多打两次
 * 就回来了；而这一批失手的代价是整张成分表没有涨跌幅，比多一次子请求贵得多。
 */
async function fetchHqRetry(syms) {
  let last = null;
  for (let a = 0; a < 3; a++) {
    try { return await fetchHqTx(syms); } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 180 + a * 320 + Math.random() * 160));
    }
  }
  for (let a = 0; a < 2; a++) {
    try { return await fetchHqSina(syms); } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 250 + a * 350));
    }
  }
  throw last || new Error('HQ 失败');
}

/* ---------------------------------------------------- 交易所每日 PCF（申购赎回清单）

   季报口径的前 N 大有个硬伤：只强制披露前十大，宽基 ETF 只能解释 26% 的仓位，
   剩下 74% 全塞进「其余」。交易所 PCF 不一样——它是**当日**申购赎回用的完整
   组合：沪深300ETF 给到 301 只、中证500ETF 给到 500 只，每只都带真实股数，
   每天开盘前换一次。用它算出来的权重是持仓权重，不是前十大。

   两家格式完全不兼容，只能分开写：

   上交所 query.sse.com.cn 返回 JSON：
     INSTRUMENT_ID 代码、INSTRUMENT_NAME 名称、QUANTITY 股数、
     UNDERLYION_SECURITY_ID 市场（101 沪 / 102 深 / 103 港 / 9999 其他）

   深交所是一个固定宽度的 GBK 文本（ETF{code}{yyyymmdd}.txt），列靠空格对齐，
   中文占双字节——不能按字符位置切，只能用「代码 + 名称 + 股数 + 现金替代标志」
   这种语义正则抓，再用行尾的「深圳市场/上海市场」判沪深。

   权重不取交易所给的百分比（PCF 里没有），而是 **股数 × 昨收 归一化到 100%**。
   两个好处：省掉一次取净值的请求；汇率自动约掉（跨境 ETF 的分子分母同乘外币
   汇率），纳指 ETF 的美股成分也能算对。停牌股拿不到昨收就从分母剔掉，不会把
   剩下的权重算歪。

   已知偏差：PCF 组合 + 现金差额才等于申赎单位净值，所以股票部分归一化到 100%
   会把权重整体放大约百分之零点几。相比季报「只覆盖 26%」，这点偏差无所谓。
*/

const PCF_KV = 'pcf-v3/';
const PCF_TTL = 43200;            // 12 小时：PCF 每天开盘前换一次，盘中不会变
const PCF_MAX_Q = 520;            // 中证500 有 500 只，留点余量

/** 北京时间第 off 天前的 YYYYMMDD（Worker 跑在 UTC，必须自己加 8 小时） */
function cstDay(off) {
  const t = new Date(Date.now() + 8 * 3600e3 - (off || 0) * 86400e3);
  return t.toISOString().slice(0, 10).replace(/-/g, '');
}

/* ---------------- KV 写保险丝 ----------------
   免费额度 1000 写/天，而且是**账户级**的：超了不是某次 put 返回 429，而是接下来
   24 小时所有 KV 操作一起挂——自选存不上、预热停摆、/api/all 读不到兜底快照，
   页面退回现场拉上游，慢到看起来像「清单空了」。2026-11-09 凌晨就是这么被 block 的。

   病根是 cron 每分钟一轮预热、每轮写 1 次进度 + 3~4 个分片，一天一千多次。
   频率已经按 5 分钟一轮重算过（约 540 次/天），这里再压一道闸：常量哪天被改错，
   宁可少写几次缓存，也别让整个账户被 block。只挡缓存类写入，自选那种用户数据不挡。 */
const KV_WRITE_CAP = 700;
let kvw = { day: '', n: 0 };
function kvWriteAllowed(tag) {
  const d = cstDay();
  if (kvw.day !== d) kvw = { day: d, n: 0 };
  if (kvw.n >= KV_WRITE_CAP) {
    if (kvw.n === KV_WRITE_CAP) console.log('[kvcap] 今日写次数到顶，跳过 ' + tag);
    return false;
  }
  kvw.n++;
  return true;
}

/**
 * 上交所市场码 → 新浪代码。
 *
 * 港股要补前导零：交易所给的 INSTRUMENT_ID 是**去掉前导零**的（石药集团给
 * 「1093」，不是「01093」），直接拼成 hk1093 新浪认不出来，整只 ETF 的成分
 * 就全变成「无行情」。实测 513120 港股创新药 41 只全是四位码。
 */
function symOfSse(mkt, c) {
  if (mkt === '101') return 'sh' + c;
  if (mkt === '102') return 'sz' + c;
  if (mkt === '103') return 'hk' + c.padStart(5, '0');
  /* 9999 是「其他」：美股用纯字母代码，但货币 ETF 的现金替代码 SSXJ 也长这样，
     不排掉的话它会被当成一只美股 gb_ssxj 去查行情，查不到，整只 ETF 就变成
     「有持仓、零行情」的空表。 */
  if (mkt === '9999') {
    if (c === 'SSXJ' || c === 'CASH') return null;
    return /^[A-Z]{1,6}$/.test(c) ? 'gb_' + c.toLowerCase() : null;
  }
  return null;                    // 90/128 B 股、203 回购，不画
}

async function fetchPcfSse(code) {
  const u = 'https://query.sse.com.cn/commonQuery.do?isPagination=false&FUNDID2=' + code
    + '&sqlId=COMMON_SSE_CP_JJLB_ETFJJGK_GGSGSHQD_COMPONENT_C';
  const r = await fetch(u, {
    headers: {
      'User-Agent': HOLD_UA, Accept: '*/*',
      Referer: 'https://www.sse.com.cn/disclosure/fund/etflist/detail.shtml?fundid=' + code,
    },
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) throw new Error('PCF HTTP ' + r.status);
  const j = await r.json();
  const list = (j && j.result) || [];
  if (!list.length) throw new Error('PCF 空表');
  const items = [];
  for (const x of list) {
    const c = String(x.INSTRUMENT_ID || '').trim().toUpperCase();
    const q = +String(x.QUANTITY || '0').replace(/,/g, '');
    if (!c || !(q > 0)) continue;
    const sym = symOfSse(String(x.UNDERLYION_SECURITY_ID || '').trim(), c);
    if (!sym) continue;
    items.push({ c, n: (x.INSTRUMENT_NAME || c).trim(), q, sym });
  }
  if (!items.length) throw new Error('PCF 无可交易成分');
  return { ex: 'sse', day: cstDay(), items };
}

/** 解析深交所固定宽度文本里的组合信息段 */
function parsePcfSzseTxt(txt) {
  const items = [];
  // 一行长这样（列间是多空格）：
  // 000001   平安银行   1,600   允许   34.00%   0.00%   0.0000   0.0000   深圳市场
  /* 代码位数按市场分：沪深 6 位、港股 4~6 位、美股是纯字母。
     港股这一列**位数不固定**：同一个交易所的文件，有的写 00700、有的写 100、
     1211、1698（去掉前导零）。之前只写了 (\d{6}|[A-Z]{1,6})，于是 159792 互联网、
     159740 恒生科技、159303 HS医疗这一整类深市港股通 ETF 一行都匹配不上——
     文件明明下下来了（9~23KB），解析出来却是 0 只，界面报「清单里没有可取成分」，
     看起来像交易所没发布。 */
  const re = /^[ \t]*(\d{4,6}|[A-Z]{1,6})[ \t]+(.+?)[ \t]+([\d,]+)[ \t]+(?:允许|必须|禁止)/gm;
  let m;
  while ((m = re.exec(txt))) {
    const c = m[1];
    const q = +m[3].replace(/,/g, '');
    // 159900 是跨市场 ETF 的虚拟券，代表「所有沪市成分的现金替代合计」，不是持仓
    if (!(q > 0) || c === '159900') continue;
    const eol = txt.indexOf('\n', m.index);
    const line = txt.slice(m.index, eol < 0 ? txt.length : eol);
    let sym = null;
    // 用行尾的挂牌市场判沪深：看代码首位靠不住（688/605 是沪、300/301 是深）
    if (line.indexOf('上海市场') >= 0) sym = 'sh' + c;
    else if (line.indexOf('深圳市场') >= 0) sym = 'sz' + c;
    // 港股同样要补前导零（清单里是 00700 这种 5 位，补到 5 位不变）
    else if (line.indexOf('香港市场') >= 0) sym = 'hk' + c.padStart(5, '0');
    else if (/^[A-Z]/.test(c)) sym = 'gb_' + c.toLowerCase();
    if (!sym) continue;
    items.push({ c, n: m[2].trim(), q, sym });
  }
  return items.length ? items : null;
}

/** 深交所清单文件头里的「目标指数代码：399006」——这是唯一一处能白拿到的
 *  跟踪指数（上交所的清单里没有，只能靠基金全称推）。 */
function pcfSzseIndex(txt) {
  const m = String(txt || '').match(/目标指数代码[：:]\s*([0-9A-Za-z]{4,10})/);
  return m ? m[1] : '';
}

async function fetchPcfSzse(code, days) {
  /* 文件按日命名，取不到就往回找 8 天：盘前文件还没生成、周末、长假都取不到。
     每一次尝试是一个子请求，所以上限压到 8——真遇到长假，回退季报也不算错。

     预热时传 days=2：那时候只可能用到「今天」这一份，找不到就说明还没发布，
     回头再试就行，没必要为了长尾的一只把子请求烧掉 8 次。 */
  const maxOff = days > 0 ? days : 8;
  for (let off = 0; off < maxOff; off++) {
    const day = cstDay(off);
    const u = 'https://reportdocs.static.szse.cn/files/text/etf/ETF' + code + day + '.txt';
    let txt = null;
    /* 403 要和 404 分开看：404 是「这一天没有这份文件」，403 是「现在不给」。
       实测同一天同一只，单发 200、五路并发 403（静态文件服务器的并发保护），
       隔一会儿再请求就正常。所以 403/429 在同一天内重试一次，别急着翻页——
       翻到前一天等于把一份昨天的清单当成今天的用。

       重试只在「现场拉」时做（days 省略）：预热一轮 20 只，每只多两次尝试就是
       四十个子请求，直接顶穿 Cloudflare 的五十上限，整轮报废。预热的容错交给
       后面轮次和盘中现场拉。 */
    for (let a = 0; a < 2; a++) {
      let st = 0;
      try {
        const r = await fetch(u, {
          headers: { 'User-Agent': HOLD_UA, Referer: 'https://www.szse.cn/', Accept: '*/*' },
          signal: AbortSignal.timeout(8000),
        });
        if (r.ok) { txt = new TextDecoder('gbk').decode(await r.arrayBuffer()); break; }
        st = r.status;
      } catch (e) { /* 网络抖动，也算一次 */ }
      if ((st !== 403 && st !== 429) || days > 0) break;
      await new Promise((r2) => setTimeout(r2, 400));
    }
    if (!txt) continue;
    const items = parsePcfSzseTxt(txt);
    if (items) return { ex: 'szse', day, items, idx: pcfSzseIndex(txt) };
  }
  throw new Error('深交所 PCF 取不到（今天可能还没发布）');
}

/**
 * 取一只 ETF 的当日 PCF。三级：单片 KV → 分片 KV（每日预热）→ 现场抓。
 * key 里带日期，跨天第一次访问自然失效，不依赖 TTL 的边界。
 */
async function getPcf(code, env) {
  const day = cstDay();
  const KVK = PCF_KV + code + '/' + day;
  try {
    if (env && env.WATCH) {
      const hit = await env.WATCH.get(KVK, 'json');
      if (hit && hit.items && hit.items.length) return hit;
    }
  } catch (e) { /* KV 读失败就走下一级 */ }

  // 每日预热写的是分片（见下面「PCF 预热」），命中就省掉一次现场拉
  try {
    if (env && env.WATCH) {
      const txt = await env.WATCH.get(shardKey(day, code));
      if (txt) {
        const p = pickFromShard(txt, code);
        if (p && p.items && p.items.length) return p;
      }
    }
  } catch (e) { /* 分片读失败当没预热过 */ }

  /* 5 开头是上交所、1 开头（159/158）是深交所。

     上交所这条要重试：并发抓六七只时实测会有一两只「TLS 完成后空回复」，
     单发从来没有过。一次失败就让那只退回季报不值得，重试两次就够了
     （PCF 是幂等 GET，重试没有副作用）。深交所本身就是按日期回溯，自带重试。 */
  let pcf = null;
  if (code.charAt(0) === '5') {
    let lastErr = null;
    for (let a = 0; a < 3; a++) {
      try { pcf = await fetchPcfSse(code); break; } catch (e) {
        lastErr = e;
        await new Promise((r) => setTimeout(r, 200 + a * 250));
      }
    }
    if (!pcf) throw lastErr || new Error('PCF 失败');
  } else {
    pcf = await fetchPcfSzse(code);
  }
  try {
    if (env && env.WATCH) {
      await env.WATCH.put(KVK, JSON.stringify(pcf), { expirationTtl: PCF_TTL });
    }
  } catch (e) { /* 写不进 KV 不影响本次响应 */ }
  return pcf;
}

/**
 * 一次批量取行情，返回 { sym: {p, prev, chg} }。
 *
 * 分块 + **补抓缺失**：一次 150 只，某块整块失手（上游风控）时只丢这 150 只，
 * 第二轮把这批「没回来的」单独再打一次。这一层很关键——原来的写法是
 * Promise.all 里 catch(() => ({})) 静默吞掉，失败那一块的成分股直接不进
 * rowsFromPcf 的分母，界面照样显示「权重合计 100%」，但其实是把 300 只的
 * 盘子缩成了 150 只、权重全体放大一倍。宁可补抓，也不要这种看起来正常的错表。
 *
 * 剩下的零星缺失（退市、停牌无昨收、美股换代码）属于真没有，不算失败。
 */
async function priceMap(syms) {
  const seen = {}, uniq = [];
  for (const s of syms) if (s && !seen[s]) { seen[s] = 1; uniq.push(s); }

  const slice = (arr, n) => {
    const r = [];
    for (let k = 0; k < arr.length; k += n) r.push(arr.slice(k, k + n));
    return r;
  };

  const q = {};
  const got = await Promise.all(slice(uniq, 150).map((c) => fetchHqRetry(c).catch(() => ({}))));
  for (const g of got) Object.assign(q, g);

  const miss = uniq.filter((s) => !q[s]);
  if (miss.length) {
    for (const c of slice(miss, 100)) {
      try { Object.assign(q, await fetchHqRetry(c)); } catch (e) { /* 认了，下面按命中率兜 */ }
    }
  }

  const res = {};
  for (const s of uniq) {
    const o = parseHq(s, q[s]);
    if (o) res[s] = o;
  }

  /* 命中率低于四成：不是「个别没有」，是行情源这一轮整体不可用。此时返回
     那点残渣会让界面把权重归一化到极少数股票上，涨跌幅看着合理其实全错。
     抛出去让上层明说「行情源暂时不可用」，比给一张假表强。 */
  const n = Object.keys(res).length;
  if (n && n < uniq.length * 0.4) throw new Error('行情源命中率过低 ' + n + '/' + uniq.length);
  return res;
}

/** PCF 成分 + 行情 → 带权重和贡献的明细行 */
function rowsFromPcf(pcf, q) {
  const base = [];
  let sumMv = 0, hit = 0;
  for (const it of pcf.items) {
    const o = q[it.sym];
    // 没有昨收就没法算市值，直接不进分母：宁可少算一只，也不能把权重摊歪
    if (!o || !(o.prev > 0)) continue;
    const mv = it.q * o.prev;
    sumMv += mv;
    base.push([it, o, mv]);
    hit++;
  }
  if (!sumMv) return { rows: [], wsum: 0, hit: 0, ctr: 0 };
  let ctr = 0;
  const rows = base.map(([it, o, mv]) => {
    const w = (mv / sumMv) * 100;
    const c = (w / 100) * o.chg;
    ctr += c;
    return {
      c: it.c, n: it.n, w: +w.toFixed(2),
      p: +o.p.toFixed(3), chg: +o.chg.toFixed(2), ctr: +c.toFixed(3),
      // 行情键原样带出去，前端点这一行要靠它去取分时/日K（sh600519/hk00700/gb_aapl）
      sym: it.sym || null,
    };
  });
  return { rows, wsum: 100, hit, ctr: +ctr.toFixed(3) };
}

/**
 * 成分穿透入口。**PCF 优先，季报兜底**：
 *
 *   PCF  = 当日交易所公布的完整组合，权重是真实持仓比例，合计 100%，
 *          「前 N 大能解释多少」这个问题不再成立（全都解释了）；
 *   季报 = 交易所取不到时的退路（新上市、长假期间文件未生成、跨境品种等），
 *          只有前十大，权重合计二十几个点，界面必须标明口径，否则用户会
 *          把「前十大贡献 0.3%，ETF 涨 1%」当成算错。
 *
 * 两条路的响应都带 src / day 两个字段，前端据此决定表头和脚注怎么写。
 */
async function serveHold(ctx, code, env) {
  let pcf = null, pcfErr = '';
  try {
    pcf = await getPcf(code, env);
  } catch (e) {
    pcfErr = String(e.message || e);
  }
  if (pcf && pcf.items && pcf.items.length) {
    return serveHoldPcf(ctx, code, pcf);
  }
  return serveHoldReport(ctx, code, env, pcfErr);
}

async function serveHoldPcf(ctx, code, pcf) {
  // 行情按 30 秒分桶：和涨速榜同口径，同一桶内多人打开只打一次上游
  const stamp = fpOf(code + '|pcf|' + pcf.ex + pcf.day + '|' + pcf.items.length);
  const bucket = Math.floor(Date.now() / 30000);
  const ck = new Request('https://etf-board.internal/hold2/' + code + '/' + stamp + '/' + bucket, { method: 'GET' });
  const cache = await getCache();
  if (cache) {
    try {
      const hit = await cache.match(ck);
      if (hit) return hit;
    } catch (e) { /* 忽略 */ }
  }

  let q = {};
  try {
    q = await priceMap(pcf.items.map((x) => x.sym));
  } catch (e) {
    /* 清单拿到了、行情没拿到——这两件事必须分开说。原来一律报「清单里没有
       可取成分」，于是华泰柏瑞 510300 这种 300 只全 A 股的宽基也会显示
       「黄金/债券/货币类常见，穿透不适用」，把人往错误方向带。 */
    return json({
      ok: false, code, src: 'pcf', day: pcf.day, total: pcf.items.length,
      error: '成分清单已取到（' + pcf.items.length + ' 只），但这一轮成分行情没响应：'
        + String(e.message || e) + '。稍等几秒再点一次。',
    }, 0);
  }
  const r = rowsFromPcf(pcf, q);

  /* 清单有成分、却一条行情都对不上：多半是商品/货币类（清单里只有黄金合约或
     现金替代，代码不在股票行情范围），也可能是上游全挂。别回一张空表让人以为
     是加载中。 */
  if (!r.rows.length) {
    return json({
      ok: false, code, src: 'pcf', day: pcf.day, total: pcf.items.length,
      error: '这只 ETF 的申购赎回清单里没有可取的股票成分（商品 / 境外指数 / 债券类常见），穿透不适用',
    });
  }

  const body = json({
    ok: true, code, src: 'pcf', ex: pcf.ex, day: pcf.day,
    name: '', asof: pcf.day,
    n: r.rows.length, total: pcf.items.length,
    miss: Math.max(0, pcf.items.length - r.rows.length),
    wsum: +r.wsum.toFixed(2), hit: r.hit,
    rows: r.rows, ms: 0,
  }, r.hit > 0 ? 30 : 0);
  if (r.hit > 0 && cache && ctx && typeof ctx.waitUntil === 'function') {
    try { ctx.waitUntil(cache.put(ck, body.clone())); } catch (e) { /* 忽略 */ }
  }
  return body;
}

async function serveHoldReport(ctx, code, env, pcfErr) {
  const KVK = 'hold-v2/' + code;
  let hold = null;
  try {
    if (env && env.WATCH) hold = await env.WATCH.get(KVK, 'json');
  } catch (e) { /* KV 读失败就走现场抓 */ }

  if (!hold || !hold.items || !hold.items.length) {
    try {
      hold = parseHoldHtml(await fetchHoldHtml(code));
    } catch (e) {
      return json({ ok: false, code, error: '持仓读取失败：' + String(e.message || e) });
    }
    if (!hold) {
      return json({ ok: false, code, error: '这只没有股票持仓明细（指数/债券/商品 ETF 常见）' });
    }
    try {
      if (env && env.WATCH) {
        await env.WATCH.put(KVK, JSON.stringify(hold), { expirationTtl: HOLD_KV_TTL });
      }
    } catch (e) { /* 写不进 KV 不影响本次响应 */ }
  }

  const stamp = fpOf(code + '|' + hold.items.length + '|' + hold.asof);
  const bucket = Math.floor(Date.now() / 30000);
  const ck = new Request('https://etf-board.internal/hold/' + code + '/' + stamp + '/' + bucket, { method: 'GET' });
  const cache = await getCache();
  if (cache) {
    try {
      const hit = await cache.match(ck);
      if (hit) return hit;
    } catch (e) { /* 忽略 */ }
  }

  const list = hold.items.slice(0, HOLD_MAX);
  const syms = [], pair = [];
  for (const it of list) {
    const sym = sinaSymOf(it.s);
    if (!sym) continue;
    syms.push(sym);
    pair.push([it, sym]);
  }

  /* 走和 PCF 同一条行情链路：腾讯主源 + 新浪兜底 + 缺失补抓。原来这里自己
     分 50 只一批、失败静默吞掉，季报这条路会「有前十大、没有涨跌幅」。 */
  let q = {}, qErr = '';
  try { q = await priceMap(syms); } catch (e) { qErr = String(e.message || e); }

  let wsum = 0, ctr = 0, hit = 0;
  const rows = pair.map(([it, sym]) => {
    const o = q[sym] || null;
    const w = it.w;
    wsum += w;
    // 贡献：权重 × 涨跌幅（百分点）。ETF 涨跌幅 ≈ 各成分贡献之和 + 折溢价
    const c = o ? (w / 100) * o.chg : null;
    if (c != null) { ctr += c; hit++; }
    return { c: it.c, n: it.n || it.c, w: +w.toFixed(2),
      p: o ? +o.p.toFixed(3) : null, chg: o ? +o.chg.toFixed(2) : null,
      ctr: c == null ? null : +c.toFixed(3), sym };
  });

  /* 行情一只都没拿到时不给缓存：新浪这条链路偶发一次空响应（实测港股那一批
     第一次全空），如果照样缓存 30 秒，用户接下来半分钟看到的都是「权重有、
     涨跌幅没有」，刷新也没用。宁可不缓存，下一次请求重新打上游。 */
  const res = json({
    ok: true, code, src: 'report', name: hold.name || '', asof: hold.asof || '',
    n: rows.length, wsum: +wsum.toFixed(2), hit,
    rows, ms: 0,
    pcfErr: pcfErr ? pcfErr.slice(0, 120) : undefined,
    qErr: qErr ? qErr.slice(0, 160) : undefined,
  }, hit > 0 ? 30 : 0);
  if (hit > 0 && cache && ctx && typeof ctx.waitUntil === 'function') {
    try { ctx.waitUntil(cache.put(ck, res.clone())); } catch (e) { /* 忽略 */ }
  }
  return res;
}

/* ---------------------------------------------------------------- 自选「主要贡献」

   自选表一行一只 ETF，看得到「涨了 0.8%」，看不到「是谁拉的」。这一栏补上：
   每只 ETF 给贡献最大的 3 只成分股。

   为什么按 |贡献| 排而不是按正贡献排：跌的时候想知道的是「谁在砸」，把三只
   涨的票列出来对下跌的 ETF 毫无用处。取绝对值，涨跌两种行情都有信息。

   成本控制：一次最多 10 只 ETF。每只的 PCF 走 KV（当日只抓一次），成分行情
   合并去重后统一批量拉。10 只宽基全量约 5000 条成分，去重后 1000 出头，
   分 4 批就能拉完；PCF 冷启动时 10 只各 1~3 个子请求，加上行情批次仍远低于
   Cloudflare 免费版的 50 上限。
*/
const TOP3_MAX = 10;
const TOP3_K = 3;

async function serveTop3(ctx, codes, env) {
  const pcfs = await Promise.all(codes.map(async (c) => {
    try {
      return [c, await getPcf(c, env)];
    } catch (e) {
      return [c, null];
    }
  }));

  // 先把所有成分代码收齐再统一拉行情：宽基之间重叠极高，分开拉等于打十遍
  const syms = [];
  for (const [, p] of pcfs) {
    if (p) for (const it of p.items) syms.push(it.sym);
  }

  const stamp = fpOf(codes.join(',') + '|' + syms.length);
  const bucket = Math.floor(Date.now() / 60000);   // 1 分钟一桶：这一栏不需要 30 秒精度
  const ck = new Request('https://etf-board.internal/top3/' + stamp + '/' + bucket, { method: 'GET' });
  const cache = await getCache();
  if (cache) {
    try {
      const hit = await cache.match(ck);
      if (hit) return hit;
    } catch (e) { /* 忽略 */ }
  }

  const q = await priceMap(syms);
  const rows = {};
  let any = false;
  for (const [c, p] of pcfs) {
    if (!p) { rows[c] = { ok: false }; continue; }
    const r = rowsFromPcf(p, q);
    if (!r.rows.length) { rows[c] = { ok: false }; continue; }
    const items = r.rows.slice()
      .sort((a, b) => Math.abs(b.ctr) - Math.abs(a.ctr))
      .slice(0, TOP3_K)
      .map((x) => ({ n: x.n, c: x.c, w: x.w, chg: x.chg, ctr: x.ctr }));
    rows[c] = { ok: true, day: p.day, n: r.rows.length, ctr: r.ctr, items };
    any = true;
  }

  const body = json({ ok: any, rows }, any ? 60 : 0);
  if (any && cache && ctx && typeof ctx.waitUntil === 'function') {
    try { ctx.waitUntil(cache.put(ck, body.clone())); } catch (e) { /* 忽略 */ }
  }
  return body;
}

/* ---------------------------------------------------------------- PCF 预热

   PCF 每天开盘前换一次、盘中不变——所以盘中每打开一只 ETF 都去交易所现场
   拉一遍是纯浪费：慢（300~900ms）、会失败（上交所并发时偶发空回复），还占
   掉单次请求的子请求预算。改成每天早上按成交额从大到小把当天的清单全量抓一遍
   存进 KV，盘中只读 KV。

   **为什么不是「一只一个 key」**：全市场一千七百多只，而 KV 免费版每天只有
   1000 次写。一只一键 = 1718 次写，第一天就超额，之后就再也写不进去（读没
   问题，但每只都要现场拉，等于白做）。改成「分片」——同族的几十只打进一个
   value，写次数从 1718 降到 247：

       沪市 5xxxxx → 取前 4 位   510300 / 510310 → "5103"
       深市 159xxx → 取前 5 位   159915 / 159919 → "15991"

   深市要更细一位：159xxx 一共 771 只，按 4 位切只有 10 片、每片七八十只，
   一次 cron 要发七八十个子请求，必然撞 50 的上限。

   分片键里带日期，跨天自然失效；读的时候先按单片查（1 次 KV 读），命中就
   在文本里把这一只的 JSON 抠出来——不 JSON.parse 整个分片，免得为一只是 7 只
   的分片付几十毫秒 CPU。

   节奏：Cron 每分钟一轮，每轮处理「尽可能多的完整分片」（约 20~25 只）。
   按跟踪指数归并后约一千只，四十来轮；07:00 开跑，08:00 前铺满一遍，09:30
   开盘时全市场都在 KV 里（归并规则见 groupKeyOf 上面那段，被并掉的非龙头
   走 getPcf 的现场拉）。

   08:35 开跑，跟着交易所的公布时间走：上交所「ETF公告申购赎回清单」栏目交易日
   08:30 统一更新，深交所的静态文件实测每天 08:11–08:12 生成（HTTP Last-Modified）。
   这时候抓到的就是今天的清单，一遍就够。

   万一到点还没换（探 510300 的 TRADING_DAY 还是上一交易日）就先等着不抓——抓了
   也要归零重抓一遍，白烧一倍请求。09:05 还没等到就按昨天的来：交易所 08:30 就该
   换好，超过半小时属于异常，宁可先用旧的也别让盯市空手。
*/
const PCFS_KV = 'pcfsh-v1/';
const PCFW_KV = 'pcfwarm-v1/';
const PCFP_KV = 'pcfpool-v4/';
const PCFS_TTL = 3 * 86400;       // 分片留 3 天：周末回来还能给周五的清单兜个底
const WARM_PER_RUN = 24;          // 每轮至少这么多只（按整片取，允许超出）
const WARM_PROBE = '510300';      // 沪深300ETF：盘前清单发布的风向标

/** 分片键：沪市看前 4 位，深市看前 5 位（见上面为什么） */
function shardOf(code) {
  return code.charAt(0) === '5' ? code.slice(0, 4) : code.slice(0, 5);
}
function shardKey(day, code) {
  return PCFS_KV + day + '/' + shardOf(code);
}

/** 从分片文本里抠出一只的 JSON：定位 → 括号配对（字符串里的括号要跳过） */
function pickFromShard(txt, code) {
  const tag = '"' + code + '":';
  const at = txt.indexOf(tag);
  if (at < 0) return null;
  /* 值必须紧跟着一个对象。中间只要隔了别的东西（null、字符串、数字），说明这
     个 key 不是我们想的那条，返回 null 让调用方去现场拉。
     以前直接 indexOf('{') 往右找：碰上 `"510300":null` 这种，会一路滑到
     **下一只**的对象开头，把它的括号配对成正主返回——于是 510300（沪深300ETF）
     拿到了 159915（创业板ETF）的成分权重，贡献列画出 中际旭创+0.33 这种
     沪深300 里不可能存在的数（9% 权重），而且看起来完全正常。 */
  let s = at + tag.length;
  while (s < txt.length) {
    const ch = txt[s];
    if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t') { s++; continue; }
    break;
  }
  if (txt[s] !== '{') return null;
  let depth = 0, inStr = false;
  for (let j = s; j < txt.length; j++) {
    const c = txt.charCodeAt(j);
    if (inStr) {
      if (c === 92) j++;                    // 转义
      else if (c === 34) inStr = false;
      continue;
    }
    if (c === 34) inStr = true;
    else if (c === 123) depth++;
    else if (c === 125) {
      depth--;
      if (!depth) {
        try { return JSON.parse(txt.slice(s, j + 1)); } catch (e) { return null; }
      }
    }
  }
  return null;
}

/** 上交所某只 ETF 今日的清单交易日；没发布时返回上一个交易日 */
async function pcfTradingDay(code) {
  const u = 'https://query.sse.com.cn/commonQuery.do?isPagination=false&FUNDID2=' + code
    + '&sqlId=COMMON_SSE_CP_JJLB_ETFJJGK_GGSGSHQD_JBXX_C';
  const r = await fetch(u, {
    headers: {
      'User-Agent': HOLD_UA, Accept: '*/*',
      Referer: 'https://www.sse.com.cn/disclosure/fund/etflist/detail.shtml?fundid=' + code,
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error('JBXX HTTP ' + r.status);
  const j = await r.json();
  const x = (j && j.result && j.result[0]) || null;
  return (x && String(x.TRADING_DAY || '').trim()) || '';
}

/* 一只指数常有一打 ETF 跟踪：沪深300 有 29 只、中证A500 有 40 只、中证500 有 29 只。
   它们穿透出来的成分几乎一样，全抓一遍等于把同一个答案抄二十遍，一天白烧一千多
   个子请求。所以预热只取每个指数里成交额最大的那只，其余等真被点开时再现场拉
   （getPcf 的三级读取里，「现场拉」那一级本来就是给这种长尾准备的）。

   分组用的是**界面「同指数去重」那份映射**（idx_data.js，天天基金基金档案的
   「跟踪标的」字段，247 组 / 1449 只），不另建一套。理由很直接：预热的目的就是
   让「界面上看得到的那些」点开就有成分，所以「哪个代码属于哪个指数」必须和界面
   是同一个答案。之前去上交所扒 ETF_FULLNAME、去深交所 PCF 文件头攒指数代码，
   等于把同一件事再做一遍，两份映射一旦不一致就会出现「界面显示 A、预热的却是 B」，
   A 点开照样等五秒——这比不预热更糟，因为它看起来像缓存失效。 */
const IX_OF = (() => {
  const m = Object.create(null);
  for (const k in IDX_GROUPS) for (const c of IDX_GROUPS[k]) m[c] = k;
  return m;
})();

/* 映射指纹：计划表当天只建一次，可映射自己会更新（新基金上市、改名、并组）。
   不带指纹的话，早八点建的 plan 会一直用到收盘，中途补进来的映射等于没生效——
   表现就是「界面已经并到一组、预热却还按老分组各留一只」，或者反过来。
   指纹只算一次，1686 条拼起来的 FNV，开销可以忽略。 */
const IX_SIG = (() => {
  const s = Object.keys(IDX_GROUPS).sort()
    .map((k) => k + ':' + IDX_GROUPS[k].join(',')).join('|');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = ((h ^ s.charCodeAt(i)) * 16777619) >>> 0;
  return h.toString(36);
})();

/* 计划表的配方版本：除了映射，过滤/分组规则改了也得重建。映射指纹盯不到代码
   变更——今天改成按价格剔货币基金，指纹没动，旧表就会带着那 5 只跑一整天。
   改这些规则时手动 +1。 */
const PLAN_REV = 2;

/** 预热分组键：映射里有就按指数分，没有的（新上市、货币/债券漏网）各算一组。
 *  不退回简称猜——猜错了会把不同指数并成一个，代价是其中一只永远不预热。 */
function groupKeyOf(code) {
  const ix = IX_OF[code];
  return ix ? 'i:' + ix : '#' + code;
}

/** 当天的预热顺序：每指数一只 → 成交额降序 → 按分片聚拢（片间按片内最大成交额排） */
async function buildWarmPlan(day, env) {
  const got = [];
  const pages = Array.from({ length: 20 }, (_, i) => i + 1);
  const parts = await mapLimit(pages, 4, async (pg) => {
    const u = 'https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/'
      + 'Market_Center.getHQNodeData?page=' + pg + '&num=100&sort=amount&asc=0'
      + '&node=etf_hq_fund&symbol=&_s_r_a=page';
    const r = await fetch(u, {
      headers: { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' },
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error('SINA HTTP ' + r.status);
    const t = (await r.text()).trim();
    if (!t || t === 'null' || t === '[]') return [];
    return JSON.parse(t);
  });
  for (const arr of parts) {
    for (const x of arr || []) {
      const c = String(x.code || '').trim();
      if (!/^\d{6}$/.test(c)) continue;
      /* 债券 / 货币 ETF 的申购赎回清单里没有股票成分（只有现金替代和债券），
         抓了也是白抓——实测成交额前十里有一半是这类，一轮二十只就废掉七八个
         子请求。名字里带这些字的一律跳过；真要看它们的成分也没意义，
         穿透算的是「哪只票在拉」，债券基金没有这个答案。

         「自由现金流」「自由现金」是因子策略，名字里的「现金」不是现金管理，
         被误伤过一次——界面上它们明明在，点开却要等五秒现场拉。 */
      const nm = String(x.name || '');
      if (/债|货币|短融|添益|日利|保证金|理财/.test(nm)) continue;
      if (nm.indexOf('现金') >= 0 && !/自由现金|现金流/.test(nm)) continue;
      /* 商品和境外指数也没有股票成分：黄金（518880 那批）、日经 / 东证 / 巴西、
         豆粕、能源化工。实测 400 只成交额榜里这类有 21 只，每只预热要烧 1~3 个
         子请求还必然失败，一轮二十只的预算直接被吃掉一小半。
         注意别按「有色」筛：159980 有色ETF 是商品期货，但 159881 有色50 是股票
         指数，同一个词两种品种，宁可留一只漏网的也不误伤。 */
      if (/黄金|金ETF|上海金|日经|东证|巴西|豆粕|能源化工/.test(nm)) continue;
      /* 场内货币 / 理财 ETF 兜底：价格恒在 100 元（面值 100，收益按日摊进净值），
         而股票 ETF 最贵的也就十几块。名字过滤漏了 5 只——招商财富宝、鹏华添利、
         华安日日鑫、招商快线、快钱汇添富，全都不带「货币」「理财」二字。它们的
         PCF 只有现金替代和债券，抓一次必然白烧一两个子请求。补关键词是补不完的
         （新货币基金起名几乎不用「货币」，用的是「快线」「添利」「财富宝」），
         按价格一刀切反而稳。 */
      if (+x.trade > 50) continue;
      got.push({ c, a: +x.amount || 0, m: String(x.name || '') });
    }
  }
  if (!got.length) throw new Error('取不到 ETF 列表');

  /* 同指数只留成交额最大的一只。用 Map 边遍历边比，天然保留最大者，
     顺便记下被并掉的只数，好在 /api/pcfwarm 里对账。 */
  const byCore = new Map();
  let exact = 0;      // 走指数映射分到组的只数（剩下的是映射里没有、各算一组的）
  for (const x of got) {
    const k = groupKeyOf(x.c);
    if (k.charCodeAt(0) === 105) exact++;   // 'i:' 有指数映射、'#' 独立成组
    const cur = byCore.get(k);
    if (!cur || x.a > cur.a) byCore.set(k, x);
  }
  const leaders = [...byCore.values()];
  const dropped = got.length - leaders.length;

  /* 自选无条件进清单：用户天天看的那几十只，不该因为是「同指数里的非龙头」
     而在盘中第一次点开时等一次现场拉。自选取不到不影响主流程。

     撞指数时**自选顶掉代表**，不是代表顶掉自选：159919 和 510300 都跟沪深300，
     穿透出来的成分是同一批股票，一份就够；留谁取决于谁更可能被点开。自选是用户
     自己钉在那里的（每天第一眼看的就是它），代表只是当天成交额排第一的那只，
     明天就可能换人。所以让自选占位，被顶掉的那只点开时走三级现场拉——它本来就是
     「明天不一定在名单里」的角色。
     一个组只让给第一个自选：同一指数自选了两只时，第二个计进 selfDup 并掉，
     否则两只互相顶，最终留下谁取决于遍历顺序，那种不确定性最难查。 */
  const amt = new Map(got.map((x) => [x.c, x.a]));
  const keep = new Map(leaders.map((x) => [x.c, x]));
  const grpTaken = new Map();          // 指数组 -> 占位的 code
  const grpSelf = new Set();           // 该组的占位是否来自自选（自选之间不再互顶）
  for (const x of leaders) grpTaken.set(groupKeyOf(x.c), x.c);
  let selfAdd = 0;                     // 自选开了个新组（映射里没有它的指数）
  let selfSwap = 0;                    // 自选顶掉了同组的代表
  let selfDup = 0;                     // 同组已有自选，这只并掉
  try {
    if (env && env.WATCH) {
      const raw = await env.WATCH.get(WATCH_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      if (Array.isArray(arr)) {
        for (const c of arr) {
          const code = String(c);
          if (!/^\d{6}$/.test(code) || keep.has(code)) continue;
          const gk = groupKeyOf(code);
          if (grpTaken.has(gk)) {
            if (grpSelf.has(gk)) { selfDup++; continue; }
            keep.delete(grpTaken.get(gk));
            grpSelf.add(gk);
            selfSwap++;
          } else {
            grpSelf.add(gk);
            selfAdd++;
          }
          grpTaken.set(gk, code);
          keep.set(code, { c: code, a: amt.get(code) || 0, m: '' });
        }
      }
    }
  } catch (e) { /* 自选读失败：这轮就只预热龙头 */ }

  const picked = [...keep.values()];
  const byShard = new Map();
  for (const x of picked) {
    const k = shardOf(x.c);
    if (!byShard.has(k)) byShard.set(k, []);
    byShard.get(k).push(x);
  }
  const groups = [...byShard.values()];
  for (const g of groups) g.sort((a, b) => b.a - a.a);
  groups.sort((a, b) => b[0].a - a[0].a);
  const codes = [];
  for (const g of groups) for (const x of g) codes.push(x.c);
  /* 不变量：codes 里每个指数组最多出现一次（grpTaken 保证），所以
     n === grp + selfAdd，自选被并掉的只数单独记在 selfDup 里。
     之前是 n 比 grp 多 1、又查不出多的那只是谁——就是 159919 与 510300 撞组。 */
  return { day, n: codes.length, codes, grp: byCore.size, dropped,
           selfAdd, selfSwap, selfDup, all: got.length, exact, sig: IX_SIG + '.' + PLAN_REV };
}

/** 预热阶段抓一只：上交所重试 2 次，深交所只认今天的文件 */
async function pcfForWarm(code) {
  if (code.charAt(0) !== '5') return fetchPcfSzse(code, 2);
  let last = null;
  for (let a = 0; a < 3; a++) {
    try { return await fetchPcfSse(code); } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 150 + a * 200));
    }
  }
  throw last || new Error('PCF 失败');
}

/**
 * 跑一轮预热。返回进度：{ day, i, n, got, wrote, done, wait }
 * 设计成「一轮 = 若干完整分片」，所以每片只写一次，不做 read-modify-write。
 */
async function warmRound(env) {
  if (!env || !env.WATCH) return { ok: false, error: '没有 KV 绑定，预热无从谈起' };
  const day = cstDay();
  // 今日写额度见顶就整轮别跑：跑了也写不进去，只会重复抓同一批、白烧上游请求
  if (kvw.day === day && kvw.n >= KV_WRITE_CAP) return { ok: true, budget: true, day };

  let plan = null;
  try { plan = await env.WATCH.get(PCFP_KV + day, 'json'); } catch (e) { /* 重建 */ }
  let built = false;
  /* 映射当天有更新就重建：计划表是「哪个指数留哪只」的快照，快照比映射旧，
     会出现同一指数里两只都被预热（新并入的那只还在按旧分组独立成组），
     或者该留的没留。重建一次 = 20 页列表，一天至多几次。 */
  if (!plan || !plan.codes || !plan.codes.length || plan.sig !== IX_SIG + '.' + PLAN_REV) {
    plan = await buildWarmPlan(day, env);
    built = true;
    try {
      await env.WATCH.put(PCFP_KV + day, JSON.stringify(plan), { expirationTtl: PCFS_TTL });
    } catch (e) { /* 写不进就下一轮重建，代价是又拉一次列表 */ }
  }

  let st = null;
  try { st = await env.WATCH.get(PCFW_KV + day, 'json'); } catch (e) { /* 从头开始 */ }
  if (!st || typeof st.i !== 'number' || st.n !== plan.n) {
    st = { i: 0, n: plan.n, ok: 0, fail: 0, t: 0, pday: '', probeAt: 0, refresh: 0 };
  }

  // 建计划这一轮不抓清单：20 页列表已经吃掉不少子请求，再抓二十几只容易撞上限
  if (built) {
    /* 重建了计划就得把游标归零：codes 内容换了，接着旧 i 往下抓会漏掉新进来的
       那几只，而它们恰恰是这次重建的原因。 */
    try {
      await env.WATCH.put(PCFW_KV + day,
        JSON.stringify({ i: 0, n: plan.n, ok: 0, fail: 0, t: 0, pday: '', probeAt: 0, refresh: 0 }),
        { expirationTtl: PCFS_TTL });
    } catch (e) { /* 写不进就等下一轮 st 的 n 判断兜住 */ }
    return { ok: true, built: true, day, i: 0, n: plan.n, grp: plan.grp, dropped: plan.dropped, selfAdd: plan.selfAdd, selfSwap: plan.selfSwap, selfDup: plan.selfDup, all: plan.all, exact: plan.exact };
  }

  /* 清单日期探测：两个用途——还没开抓时判断要不要等，抓过之后判断要不要归零重抓。

     上交所的成分接口不带日期、深交所的文件按日命名，所以"这份是不是今天的"只能
     问 510300 的基本信息（TRADING_DAY）。8:35 开跑时它应该已经是今天；如果还是
     昨天，说明交易所没换，先等（抓手一轮就白抓一轮）。抓过之后再探到日期变了，
     说明遇上了延迟发布，把游标按回 0 重抓一遍，成交额大的先换成新组合；重抓是
     原地覆盖分片，不会出现半张空表。

     这个诊断接口自己会抽风（实测一半请求回 System Error），所以 5 分钟内只探一次，
     结果连同 probeAt 一起存在状态里跨轮复用。 */
  if (!st.probeAt || Date.now() - st.probeAt > 5 * 60e3) {
    let tday = '';
    for (let a = 0; a < 3; a++) {
      try { tday = await pcfTradingDay(WARM_PROBE); } catch (e) { tday = ''; }
      if (tday === day) break;
      await new Promise((r) => setTimeout(r, 150 + a * 250));
    }
    st.probeAt = Date.now();
    if (tday) {
      if (!st.pday) st.pday = tday;
      else if (tday !== st.pday) {
        st.pday = tday;
        if (st.i > 0) { st.i = 0; st.refresh = (st.refresh || 0) + 1; }
      }
    }

    /* 一只都还没抓、又明确看到交易所还挂着上一交易日的清单：等，别抓。
       8:30 是上交所公布的固定时点，9:05 还没等到就按昨天的来（交易所延迟属于
       异常，这时候让盯市空手比用旧清单更糟）。 */
    const cst = new Date(Date.now() + 8 * 3600e3);
    const hm = cst.getUTCHours() * 100 + cst.getUTCMinutes();
    if (st.i === 0 && st.pday && st.pday !== day && hm < 905) {
      try { await env.WATCH.put(PCFW_KV + day, JSON.stringify(st), { expirationTtl: PCFS_TTL }); } catch (e) { /* 忽略 */ }
      return { ok: true, wait: true, day, sse: st.pday, i: 0, n: plan.n, grp: plan.grp, dropped: plan.dropped, selfAdd: plan.selfAdd, selfSwap: plan.selfSwap, selfDup: plan.selfDup, exact: plan.exact };
    }
  }

  if (st.i >= plan.n) {
    /* 收工之后再每个 cron 都写一次进度，纯粹是白烧额度：一天 96 次写，只为记一句
       「还是做完了」。只在第一次完成时落一个标记，之后读到的 st 自己就带 done。 */
    if (!st.done) {
      st.done = 1;
      try { await env.WATCH.put(PCFW_KV + day, JSON.stringify(st), { expirationTtl: PCFS_TTL }); } catch (e) { /* 忽略 */ }
    }
    return { ok: true, done: true, day, i: st.i, n: st.n, pday: st.pday, refresh: st.refresh, grp: plan.grp, dropped: plan.dropped, selfAdd: plan.selfAdd, selfSwap: plan.selfSwap, selfDup: plan.selfDup, exact: plan.exact };
  }

  // 从游标开始，按整片累加到 WARM_PER_RUN 只以上（片不切，保证每片只写一次）
  const from = st.i;
  let to = from;
  while (to < plan.n) {
    const sh = shardOf(plan.codes[to]);
    let end = to;
    while (end + 1 < plan.n && shardOf(plan.codes[end + 1]) === sh) end++;
    to = end + 1;
    if (to - from >= WARM_PER_RUN) break;
  }
  const batch = plan.codes.slice(from, to);

  const res = {};
  let ok = 0, fail = 0;
  await mapLimit(batch, 3, async (code) => {
    try {
      const p = await pcfForWarm(code);
      if (p && p.items && p.items.length) { res[code] = p; ok++; } else fail++;
    } catch (e) { fail++; }
  });

  const shards = {};
  for (const code of Object.keys(res)) {
    const k = shardOf(code);
    (shards[k] = shards[k] || {})[code] = res[code];
  }
  let wrote = 0;
  for (const k of Object.keys(shards)) {
    if (!kvWriteAllowed('pcf-shard')) break;   // 额度见顶就停手，剩下的走现场拉
    try {
      await env.WATCH.put(PCFS_KV + day + '/' + k, JSON.stringify(shards[k]), { expirationTtl: PCFS_TTL });
      wrote++;
    } catch (e) { /* 单片写失败，下一轮不会补（游标已过），盘中退回现场拉 */ }
  }

  st = { ...st, i: to, n: plan.n, ok: st.ok + ok, fail: st.fail + fail, t: Date.now() };
  try { await env.WATCH.put(PCFW_KV + day, JSON.stringify(st), { expirationTtl: PCFS_TTL }); } catch (e) { /* 忽略 */ }
  return {
    ok: true, day, i: st.i, n: st.n, got: ok, fail, wrote, done: st.i >= st.n,
    pday: st.pday, refresh: st.refresh, grp: plan.grp, dropped: plan.dropped, selfAdd: plan.selfAdd, selfSwap: plan.selfSwap, selfDup: plan.selfDup, all: plan.all, exact: plan.exact,
  };
}

/* ---------------------------------------------------------------- 涨速榜
   一分钟点只有「价格 + 这一分钟的量」，没有涨速字段（东财的 f22 在这台机器
   上 TLS 层就不通，见 README）。所以 3/5 分钟涨速只能自己从分时里回溯算。

   两个口径上的坑，都是收盘数据一眼能看出来的：

   1) 横轴不是等距的。11:30 之后直接跳 13:00，午后第一分钟回溯 3 格会落到
      上午 11:28——那不是「3 分钟涨速」，是把午休的跳空算进来了。所以用
      slot（9:30 起算的交易分钟序号，午休折叠）而不是数组下标来回溯。

   2) 15:00 那一根不是一分钟。14:57–14:59 没有连续竞价数据，收盘集合竞价
      的成交全部记在 15:00 名下，量常是平时一根的 4~10 倍。按 1 分钟算量比
      会凭空多出 10 倍放量，所以它的权重记 4 分钟。 */
function slotOf(t) {
  const h = +t.slice(0, 2), m = +t.slice(3, 5);
  const x = h * 60 + m;
  return x <= 690 ? x - 570 : x - 780 + 120;
}
function weightOf(t) { return t === '15:00' ? 4 : 1; }

/**
 * 当日 09:30 至今的走势，降采样到最多 48 点，**每个点是以今开为基准的涨跌幅（%）**。
 *
 * 给前端画迷你线用——「+0.31%」这个数字看不出是一路缓涨还是最后两笔拉起来，
 * 形状才看得出。原先只取最近 20 分钟，只能看到「刚才这一下」，上午冲高、午后
 * 回落这种全天节奏全被截掉了；改成全天之后，「现在这个位置是从哪儿走过来的」
 * 直接能从线的形状读出来。
 *
 * 为什么传百分比而不是价格：ETF 的价格最小变动单位是 0.001，512000 那种 0.48
 * 元的低价品种，一整天在 0.483–0.486 之间走，只有三个台阶——画在 24 像素高的
 * 框里就是一段阶梯，看不出形状。换成相对今开的百分比，同样的行情能落到 0.01%
 * 的刻度上，而 0.62% 的振幅也就能画出六十多级。顺带还统一了纵向语义：中线永远
 * 是今开，不用每行自己去猜基准价。
 *
 * 采样按点数均分，正好等于按交易分钟均分：分时数据本身就是一分钟一个点、
 * 午休没有点，所以 11:30 到 13:00 之间不会凭空多出一段平线。
 *
 * 只传百分比不传量，40 只 × 48 点约 9KB（gzip 后三成）。
 */
function trailOf(pts) {
  if (!pts.length) return [];
  const base = pts[0][1];
  if (!(base > 0)) return [];
  const pct = (v) => +(((v / base) - 1) * 100).toFixed(2);
  if (pts.length <= 48) return pts.map((x) => pct(x[1]));
  const out = [];
  for (let k = 0; k < 48; k++) out.push(pct(pts[Math.round((k * (pts.length - 1)) / 47)][1]));
  return out;
}

/**
 * @param {Array} pts [[时刻, 价, 均价, 量], ...]（已按时间升序）
 * @param {number} wmin 回看窗口（分钟）
 * @returns {{r:number, q:number, p:number, t:string, sp:number}|null}
 *   r = 区间涨幅%，q = 量比（最近窗口的每分钟量 ÷ 此前 30 分钟的每分钟量），
 *   sp = 实际跨度（分钟）。sp 明显大于 wmin 说明基准点被数据缺口推远了。
 */
function calcSpeed(pts, wmin) {
  const n = pts.length;
  if (n < 4) return null;
  const last = pts[n - 1];
  const sl = slotOf(last[0]);
  let j = -1;
  for (let k = n - 1; k >= 0; k--) {
    if (slotOf(pts[k][0]) <= sl - wmin) { j = k; break; }
  }
  if (j < 0) return null;
  /* 基准点落在上午、终点落在下午 = 这个窗口跨了午休。数值上算得出来（
     11:27 → 13:00 的价差是真实的），但它不是「盘中 3 分钟拉起来」，而是
     把 93 分钟的跳空塞进 3 分钟，还会顺带把午休后的第一波量算成十几倍
     放量（实测 512880 在 13:00 那个点 q=14.9）。比少几行数据糟得多。

     判据必须用原始时刻字符串、不能用 slot：11:30 和 13:00 的 slot 都是
     120（午休折叠），只看 slot 的话 11:27 到 11:30 这段正常窗口会被一起误杀。

     但也不能整段返回 null：那样 13:00 一过整个榜单会空掉三四分钟。折中办
     法是退到午后第一根做基准（等于「午后开盘以来」的涨速），此时 sp 会
     小于窗口，前端按 sp 标 ~ 说明窗口不足。13:00 这个点本身没有可比基准
     （前一根是 11:30），只能空着。 */
  const tj = pts[j][0], tl = last[0];
  if (tj <= '11:30' && tl >= '13:00') {
    j = n - 2;
    if (j < 0 || pts[j][0] <= '11:30') return null;
  }
  const base = pts[j][1];
  if (!(base > 0)) return null;
  const r = (last[1] / base - 1) * 100;

  let num = 0, numW = 0;
  for (let k = j + 1; k < n; k++) { num += pts[k][3]; numW += weightOf(pts[k][0]); }
  const floor = slotOf(pts[j][0]) - 30;
  let den = 0, denW = 0;
  for (let k = j; k >= 0; k--) {
    if (slotOf(pts[k][0]) < floor) break;
    den += pts[k][3]; denW += weightOf(pts[k][0]);
  }
  const q = (numW > 0 && denW > 0 && den > 0) ? (num / numW) / (den / denW) : 0;

  return { r, q, p: last[1], t: last[0], sp: sl - slotOf(pts[j][0]) };
}

/** 稳定的字符串指纹：进缓存 key 用，避免把 40 个代码原样拼进 URL */
function fpOf(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  return h.toString(36) + '_' + s.length;
}

/**
 * 一次算一批标的的 3/5 分钟涨速。
 *
 * 池子由前端挑好再传进来，不在服务端自己筛：服务端要筛就得先把全市场快照
 * 解析一遍，629KB JSON 在免费版 10ms CPU 里根本放不下（现有 /api/all 用
 * 字符串拼接绕开 JSON.parse 就是同一个原因）。前端手里本来就有这份快照。
 *
 * 代码数量硬上限 48：Cloudflare 免费计划每个请求最多 50 个子请求，
 * 留 2 个余量给缓存读写和兜底。沙箱版不受这个限制，但不放宽——
 * 一处代码两个运行时，口径必须一样。
 */
const SPEED_MAX = 48;
async function serveSpeed(ctx, codes) {
  const list = codes.slice(0, SPEED_MAX);
  const stamp = fpOf(list.join(','));
  const bucket = Math.floor(Date.now() / 30000);
  /* v2：pv 从「价格数组」改成了「相对今开的百分比数组」，键里必须带上版本，
     否则部署后最先点开的几个人会撞上 30 秒内的旧缓存，前端按百分比画价格，
     整条线会飞出框外。 */
  const key = new Request('https://etf-board.internal/speed/v2/' + stamp + '/' + bucket, { method: 'GET' });
  const cache = await getCache();
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return hit;
    } catch (e) { /* 缓存读失败不影响主流程 */ }
  }

  const t0 = Date.now();
  // 并发 16：实测 40 只并发 40 也就 64ms，但新浪对突发连接敏感（全量快照
  // 20 页并发 20 会被限速），这里保守一档，换来的是不会抖。
  const parts = await mapLimit(list, 16, async (c) => {
    try {
      const pts = await fetchMin(c);
      const a = calcSpeed(pts, 3);
      const b = calcSpeed(pts, 5);
      if (!a) return null;
      return { c, p: a.p, r3: +a.r.toFixed(3), r5: b ? +b.r.toFixed(3) : null,
        q3: +a.q.toFixed(2), q5: b ? +b.q.toFixed(2) : null,
        t: a.t, sp: a.sp, pv: trailOf(pts) };
    } catch (e) { return null; }
  });
  const rows = parts.filter(Boolean);
  const res = json({
    ok: true, n: rows.length, ask: list.length,
    ms: Date.now() - t0, rows,
  }, 30);
  if (cache && ctx && typeof ctx.waitUntil === 'function') {
    try { ctx.waitUntil(cache.put(key, res.clone())); } catch (e) { /* 忽略 */ }
  }
  return res;
}

/* 盯市提醒的日线基线：250 日高低、MA20、布林、20 日均额，一只一组数字。
   为什么不在页面里逐只拉 /api/hist：池子里 200 多只，一只是 28KB 二进制，
   全拉一遍 6MB、200 多次请求——提醒是后台持续跑的，这个成本不能接受。
   这里一份 15KB、一次请求，盘中 10 分钟缓存够用（基线一天只变一次）。 */
async function serveEtfBase(env) {
  if (!histSource(env)) {
    return json({ ok: false, code: 'NO_SOURCE', error: '未配置历史数据源' });
  }
  try {
    const a = await readAsset(env, 'etf_base.json');
    if (!a) return json({ ok: false, code: 'NOT_FOUND', error: 'data 分支还没有 etf_base.json' });
    const txt = await a.text();
    return new Response(txt, {
      headers: {
        ...CORS,
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=600',
      },
    });
  } catch (e) {
    return json({ ok: false, code: 'FETCH_ERR', error: String(e.message || e) });
  }
}

/**
 * 指数估值分位：汇总表 + 单指数 PE 曲线
 * =====================================
 * 不带 code 时发汇总表（483 个指数，含「无 PE 口径」的那 159 个，约 110KB，
 * 里面还带一张 ETF→指数的反查表，前端在弹窗里只有 ETF 代码）。
 * 带 code 时发该指数的 PE 曲线，纯文本「交易日\tPE」一行一条，原样透传——
 * 324 条曲线合起来 5MB，而用户一次只看一条，按需取才对。
 *
 * 曲线用 Cache-Control 6 小时：PE 一天只变一次，没必要每次回源。
 * 汇总表给 30 分钟：它跟着每日流水线变，但也只在打开估值 tab 时请求一次。
 */
async function serveIdxPe(env, url) {
  if (!histSource(env)) {
    return json({ ok: false, code: 'NO_SOURCE', error: '未配置历史数据源' });
  }
  const code = (url.searchParams.get('code') || '').trim();
  try {
    if (code) {
      if (!/^[0-9A-Za-z]{4,10}$/.test(code)) return json({ ok: false, error: 'code 格式不对' });
      const a = await readAsset(env, 'idxpe/' + code + '.txt');
      if (!a) return json({ ok: false, code: 'NOT_FOUND', error: '该指数没有 PE 曲线' });
      return new Response(a.body, {
        headers: {
          ...CORS,
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'public, max-age=21600',
        },
      });
    }
    const a = await readAsset(env, 'idx_pe.json');
    if (!a) return json({ ok: false, code: 'NOT_FOUND', error: 'data 分支还没有 idx_pe.json' });
    const txt = await a.text();
    return new Response(txt, {
      headers: {
        ...CORS,
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=1800',
      },
    });
  } catch (e) {
    return json({ ok: false, code: 'FETCH_ERR', error: String(e.message || e) });
  }
}

async function serveResearch(env) {
  if (!histSource(env)) {
    return json({ ok: false, code: 'NO_SOURCE', error: '未配置历史数据源' });
  }
  try {
    const a = await readAsset(env, 'research.json');
    if (!a) return json({ ok: false, code: 'NOT_FOUND', error: 'data 分支还没有 research.json' });
    const txt = await a.text();
    return new Response(txt, {
      headers: {
        ...CORS,
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=1800',
      },
    });
  } catch (e) {
    return json({ ok: false, code: 'FETCH_ERR', error: String(e.message || e) });
  }
}

// ---------------------------------------------------------------- 部署自检
/**
 * 部署完第一件事就是访问 /api/status：它把「R2 绑没绑、KV 绑没绑、
 * 历史数据是哪天的」一次说清，省得去翻日志猜。
 */
/* 构建指纹：部署流水线拿它证明线上跑的就是这次构建。
 *
 * 两条来源，因为线上那份代码不是 dist/worker.js：
 *   INLINE_BUILD  部署前由 CI 直接 sed 进源码（也由 build.mjs 换成「时间 + sha」
 *                 给粘贴部署用）。写进代码里的东西，Dashboard 上的旧变量盖不住。
 *   env.BUILD     部署命令 `--var BUILD:<sha>` 注进来，给不经过 CI 的部署兜底。
 *
 * 为什么改成代码优先：2026-11-20 那次 `--var BUILD:a75a339` 命令行确认收到了
 * （wrangler 打印 `- BUILD: "(hidden)"`），版本也挂到 100% 了，但 /api/status
 * 返回的还是上一版的 sha。同名的 var 在 Cloudflare 上被更早设置过之后就再也
 * 覆盖不动——这类「配置层的静默失败」没法在代码里补救，只能绕开它：
 * 把 sha 写进源码，让它是「代码」而不是「配置」。
 */
const INLINE_BUILD = '__BUILD_V__';
function buildOf(env) {
  if (INLINE_BUILD && INLINE_BUILD !== '__BUILD_V__') return INLINE_BUILD;
  const v = env && env.BUILD;
  return (v && String(v)) || INLINE_BUILD;
}

async function serveStatus(env) {
  const src = histSource(env);
  const out = {
    ok: true,
    build: buildOf(env),
    bindings: { r2: src === 'r2', kv: !!(env && env.WATCH), gh: src === 'gh' },
    hist: null,
    watch_n: null,
    quote: null,
  };
  if (src) {
    try {
      const m = await readAsset(env, 'manifest.json');
      if (m) {
        const j = JSON.parse(await m.text());
        out.hist = {
          source: src,
          last_trade_date: j.last_trade_date,
          codes: j.codes,
          format: j.hist && j.hist.format,
          cols: j.hist && j.hist.cols ? j.hist.cols.length : null,
          bytes: j.hist && j.hist.bytes,
        };
      } else {
        out.hist = {
          error: src === 'r2'
            ? 'R2 里没有 manifest.json，Actions 还没跑过？'
            : 'data 分支里没有 manifest.json，Actions 还没跑过？',
        };
      }
    } catch (e) {
      out.hist = { error: String(e.message || e) };
    }
  }
  if (env && env.WATCH) {
    try {
      const v = await env.WATCH.get(WATCH_KEY, 'json');
      out.watch_n = Array.isArray(v) ? v.length : 0;
    } catch (e) { out.watch_n = -1; }
  }
  return json(out);
}

// ---------------------------------------------------------------- 访问门禁
// 为什么做在 Worker 里而不是 Cloudflare Access：
// Access 只能挂在「自定义域名 / 路由」上，对 *.workers.dev 这个默认域名
// 一律不生效——也就是说开了 Access 也照样谁都能打开 workers.dev 地址。
// 想用 Access 就得先有域名并绑上去。没有域名时，唯一可靠的做法是自己守住门口。
//
// 机制：口令存 env.ACCESS_PASS（wrangler secret / Dashboard 变量），
// 绝不写进代码——仓库是 public 的，写进去等于没锁。
// 校验通过后种一个 HttpOnly Cookie，值是 HMAC(口令)，无法伪造；
// 服务端不存会话，所以不需要 KV，也不必担心重启丢失。
// 没登录的人拿不到 HTML，也拿不到任何 /api/* 数据。

const CK = 'etfb';
const CK_SALT = 'etf-board::gate::v1';
const CK_AGE = 60 * 60 * 24 * 365;

const TEE = new TextEncoder();

function b64url(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Cookie 值由口令单向推导：口令换了，所有人的旧 Cookie 立刻失效。
async function gateToken(pass) {
  const key = await crypto.subtle.importKey(
    'raw', TEE.encode(pass), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, TEE.encode(CK_SALT));
  return b64url(sig).slice(0, 43);
}

// 定长比较，避免按字符提前返回造成的时序侧信道
function safeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function readCookie(header, name) {
  if (!header) return '';
  for (const raw of header.split(';')) {
    const s = raw.trim();
    const i = s.indexOf('=');
    if (i > 0 && s.slice(0, i) === name) return s.slice(i + 1);
  }
  return '';
}

// 只接受站内相对路径，挡住 /__auth?next=https://evil.com 这类开放重定向
function safeNext(n) {
  if (!n || typeof n !== 'string' || n[0] !== '/' || n[1] === '/') return '/';
  if (n.startsWith('/__')) return '/';
  return n.slice(0, 200);
}

// 单 isolate 内的失败计数：挡脚本爆破，够用且零成本。
// isolate 之间不共享，但爆破请求会落到多个 isolate 上，同样会被各拦一道。
const _fail = new Map();
const FAIL_MAX = 6;
const FAIL_WIN = 10 * 60 * 1000;
const FAIL_LOCK = 10 * 60 * 1000;

function ipOf(request) {
  // Cloudflare 一定带 CF-Connecting-IP；沙箱/容器版走反向代理，只有 X-Forwarded-For。
  // 少了这个兜底，Node 下所有请求都会算成同一个 'anon'，失败锁定会互相牵连。
  return request.headers.get('CF-Connecting-IP')
    || (request.headers.get('X-Forwarded-For') || '').split(',')[0].trim()
    || 'anon';
}

function gateLocked(ip) {
  const rec = _fail.get(ip);
  if (!rec) return 0;
  const now = Date.now();
  if (rec.until && rec.until > now) return Math.ceil((rec.until - now) / 1000);
  if (now - rec.t > FAIL_WIN) { _fail.delete(ip); return 0; }
  return 0;
}

function gateFail(ip) {
  if (_fail.size > 5000) _fail.clear();
  const now = Date.now();
  const rec = _fail.get(ip) || { n: 0, t: now, until: 0 };
  if (now - rec.t > FAIL_WIN) { rec.n = 0; rec.t = now; }
  rec.n++;
  if (rec.n >= FAIL_MAX) { rec.until = now + FAIL_LOCK; rec.n = 0; }
  _fail.set(ip, rec);
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function gatePage(next, err) {
  const e = err === 'bad' ? '口令不对，再试一次' : err === 'lock' ? '尝试次数过多，请 10 分钟后再来' : '';
  return `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive">
<meta name="color-scheme" content="dark">
<title>需要口令</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2064%2064%22%3E%3Cdefs%3E%3ClinearGradient%20id%3D%22g%22%20gradientUnits%3D%22userSpaceOnUse%22%20x1%3D%2210%22%20y1%3D%220%22%20x2%3D%2254%22%20y2%3D%220%22%3E%3Cstop%20offset%3D%220%22%20stop-color%3D%22%23ff8a7a%22%2F%3E%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23c62f34%22%2F%3E%3C%2FlinearGradient%3E%3C%2Fdefs%3E%3Crect%20x%3D%2210%22%20y%3D%2238%22%20width%3D%2212%22%20height%3D%2216%22%20rx%3D%223%22%20fill%3D%22url%28%23g%29%22%2F%3E%3Crect%20x%3D%2226%22%20y%3D%2226%22%20width%3D%2212%22%20height%3D%2228%22%20rx%3D%223%22%20fill%3D%22url%28%23g%29%22%2F%3E%3Crect%20x%3D%2242%22%20y%3D%2212%22%20width%3D%2212%22%20height%3D%2242%22%20rx%3D%223%22%20fill%3D%22url%28%23g%29%22%2F%3E%3C%2Fsvg%3E">
<style>
:root{--bg:#0f1115;--bg2:#161a21;--line:#262c37;--txt:#e6e9ef;--txt2:#9aa4b2;--txt3:#5f6b7d;--acc:#3b82f6}
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%}
body{background:radial-gradient(1000px 600px at 50% -10%,#182030 0%,var(--bg) 55%);
color:var(--txt);display:flex;align-items:center;justify-content:center;padding:20px;
font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
-webkit-font-smoothing:antialiased}
.box{width:100%;max-width:340px;background:var(--bg2);border:1px solid var(--line);
border-radius:14px;padding:28px 24px 22px;box-shadow:0 20px 50px -20px #000}
.brand{font-size:15px;font-weight:600;letter-spacing:.5px;margin-bottom:6px}
.brand i{font-style:normal;color:var(--acc)}
.sub{color:var(--txt2);font-size:12.5px;margin-bottom:20px}
input{width:100%;background:var(--bg);border:1px solid var(--line);border-radius:8px;
padding:11px 13px;color:var(--txt);font-size:14px;outline:none;transition:.15s}
input:focus{border-color:var(--acc);box-shadow:0 0 0 3px rgb(59 130 246 / 15%)}
button{width:100%;margin-top:12px;background:var(--acc);border:0;border-radius:8px;
padding:11px;color:#fff;font-size:13.5px;font-weight:500;cursor:pointer;transition:.15s}
button:hover{background:#2f74e0}
button:active{transform:translateY(1px)}
.err{color:#f87171;font-size:12px;margin-top:10px;min-height:16px}
.tip{color:var(--txt3);font-size:11px;margin-top:14px;line-height:1.5}
</style></head><body>
<form class="box" method="POST" action="/__auth">
  <div class="brand">ETF<i> · BOARD</i></div>
  <div class="sub">私有面板，请输入访问口令</div>
  <input name="p" type="password" autocomplete="current-password" placeholder="访问口令"
         autofocus required ${err === 'lock' ? 'disabled' : ''}>
  <input type="hidden" name="next" value="${esc(next)}">
  <button type="submit" ${err === 'lock' ? 'disabled' : ''}>进入</button>
  <div class="err">${esc(e)}</div>
  <div class="tip">通过后这台浏览器会记住一年，不必每次输入。</div>
</form></body></html>`;
}

// 口令没配置时既不能放行（等于没锁），也不能只丢一个 500（用户不知道该干嘛）。
// 给一张说明页：不泄露任何行情数据，只告诉你下一步怎么做。
const NO_PASS_PAGE = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>未配置口令</title>
<style>body{background:#0f1115;color:#e6e9ef;font:14px/1.8 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
display:flex;align-items:center;justify-content:center;height:100vh;margin:0;padding:24px}
.b{max-width:460px;background:#161a21;border:1px solid #262c37;border-radius:12px;padding:26px 26px 20px}
h1{font-size:15px;margin:0 0 10px}p{color:#9aa4b2;font-size:13px;margin:0 0 10px}
code{background:#0f1115;border:1px solid #262c37;border-radius:5px;padding:2px 6px;color:#7dd3fc;font-size:12.5px}
</style></head><body><div class="b">
<h1>站点已上锁，但还没设口令</h1>
<p>为防止公开访问，Worker 在没有 <code>ACCESS_PASS</code> 时会拒绝一切请求——包括你自己。</p>
<p>去 Cloudflare Dashboard → Workers → <b>etf-board</b> → Settings → Variables，
新增变量 <code>ACCESS_PASS</code>，值填一串只有你知道的口令，保存后再刷新本页。</p>
<p>命令行等价操作：<code>npx wrangler secret put ACCESS_PASS</code></p>
</div></body></html>`;

const FAVICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
  + '<defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="10" y1="0" x2="54" y2="0">'
  + '<stop offset="0" stop-color="#ff8a7a"/><stop offset="1" stop-color="#c62f34"/>'
  + '</linearGradient></defs>'
  + '<rect x="10" y="38" width="12" height="16" rx="3" fill="url(#g)"/>'
  + '<rect x="26" y="26" width="12" height="28" rx="3" fill="url(#g)"/>'
  + '<rect x="42" y="12" width="12" height="42" rx="3" fill="url(#g)"/>'
  + '</svg>';

const htmlNoStore = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store, must-revalidate',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
};

async function gateCheck(request, env, url) {
  const p = url.pathname;

  // 静态噪音直接吞掉，不必过门禁
  if (p === '/favicon.ico' || p === '/favicon.svg') {
    /* 页面里已用 data URI 内联同一张图，这里是给直接请求 /favicon.ico 的
       客户端兜底。三根红柱背景透明，从左到右走高；横向渐变（左浅右深，userSpaceOnUse 跨三柱）。 */
    return new Response(FAVICON_SVG, {
      headers: {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=86400',
        'X-Robots-Tag': 'noindex',
      },
    });
  }
  if (p === '/robots.txt') {
    return new Response(null, { status: 204, headers: { 'X-Robots-Tag': 'noindex' } });
  }

  const pass = (env && env.ACCESS_PASS) || '';

  // 退出登录：清 Cookie 回门口
  if (p === '/__out') {
    return new Response(null, {
      status: 302,
      headers: {
        Location: '/',
        'Set-Cookie': `${CK}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
      },
    });
  }

  if (p === '/__auth') {
    if (!pass) return new Response(NO_PASS_PAGE, { status: 503, headers: htmlNoStore });
    const ip = ipOf(request);
    const left = gateLocked(ip);
    if (left) return new Response(gatePage('/', 'lock'), { status: 429, headers: htmlNoStore });

    let form;
    try {
      form = new URLSearchParams(await request.text());
    } catch (e) {
      form = new URLSearchParams();
    }
    const next = safeNext(form.get('next') || '/');

    if (safeEq(form.get('p') || '', pass)) {
      _fail.delete(ip);
      const tok = await gateToken(pass);
      return new Response(null, {
        status: 302,
        headers: {
          Location: next,
          'Set-Cookie': `${CK}=${tok}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${CK_AGE}`,
        },
      });
    }
    gateFail(ip);
    // 失败故意慢半拍，把撞库速度压下来（sleep 只耗墙钟，不耗 10ms CPU 预算）
    await new Promise((r) => setTimeout(r, 600));
    return new Response(gatePage(next, 'bad'), { status: 401, headers: htmlNoStore });
  }

  if (!pass) {
    const h = { ...CORS, 'Cache-Control': 'no-store' };
    return p.startsWith('/api/')
      ? new Response(JSON.stringify({ ok: false, error: 'access_pass_not_configured' }), { status: 503, headers: h })
      : new Response(NO_PASS_PAGE, { status: 503, headers: htmlNoStore });
  }

  const ck = readCookie(request.headers.get('Cookie') || '', CK);
  if (ck && safeEq(ck, await gateToken(pass))) return null;   // 放行

  // 未登录：接口给 JSON，页面给登录框
  if (p.startsWith('/api/')) {
    const h = { ...CORS, 'Cache-Control': 'no-store' };
    // 状态探针留一个不含数据的存活回执，方便外部监控判断「服务活着但在锁着」。
    // 顺带带上 build：部署流水线没口令，只能走这条路确认线上是不是刚推的那版；
    // 它只是「构建时间 + commit」，不含任何行情或用户数据。
    if (p === '/api/status') {
      return new Response(JSON.stringify({ ok: true, locked: true, build: buildOf(env) }), { status: 200, headers: h });
    }
    return new Response(JSON.stringify({ ok: false, error: 'unauthorized', locked: true }),
      { status: 401, headers: h });
  }
  return new Response(gatePage(url.pathname + url.search, ''), { status: 401, headers: htmlNoStore });
}

// ---------------------------------------------------------------- 期指探针
/**
 * 中金所只吃 http 明文（https 实测无响应），而 Worker 跑在 Cloudflare 出口上。
 * 沙箱里 curl 得通，不代表线上 Worker 也得通——这两件事之间隔着一层出口策略。
 * 所以先只上这一个端点：逐个打一遍，把状态码 / 耗时 / 字节数 / 首行原样吐出来。
 * 它通了，后面的解析和计算才值得写；它不通，整个实时链路降级成「收盘日档」。
 *
 * 只给人工排障用，不做缓存（每次都是真打上游），也不进前端。
 */
const CFFEX_QUOTE = ['IF', 'IC', 'IH', 'IM', 'IO', 'MO', 'HO'];

function shDate(offsetDay = 0) {
  // 北京时间；cffex 的日行情目录用 YYYYMM/DD 两级
  const t = new Date(Date.now() + 8 * 3600e3 + offsetDay * 86400e3);
  return t.toISOString().slice(0, 10).replace(/-/g, '');
}

async function probeOne(name, u) {
  const t0 = Date.now();
  try {
    const r = await fetch(u, {
      headers: { 'User-Agent': UA, Referer: 'http://www.cffex.com.cn/' },
      signal: AbortSignal.timeout(6000),
    });
    // 只解前 400 字节：日行情 index.xml 有 500 多 KB，为了看一行字把整份
    // 文本 decode 一遍不值，先量字节数再切一小片解码
    const ab = await r.arrayBuffer();
    const head = new TextDecoder('utf-8').decode(ab.slice(0, 400)).replace(/\s+/g, ' ').trim();
    return { n: name, u, s: r.status, ms: Date.now() - t0, bytes: ab.byteLength, head };
  } catch (e) {
    const msg = String((e && e.message) || e);
    return { n: name, u, s: 0, ms: Date.now() - t0, bytes: 0, err: msg.slice(0, 120) };
  }
}

async function serveFutProbe(url) {
  // ?d=20261109 指定日行情日期；缺省用今天（非交易日会 404，属正常，看 quote_*.txt 就行）
  const d = (url.searchParams.get('d') || shDate()).replace(/\D/g, '');
  if (!/^\d{8}$/.test(d)) return json({ ok: false, error: 'd 需为 YYYYMMDD' });
  const ymd = d.slice(0, 6) + '/' + d.slice(6, 8);

  const jobs = CFFEX_QUOTE.map((p) => [p, 'http://www.cffex.com.cn/quote_' + p + '.txt']);
  jobs.push(['daily', 'http://www.cffex.com.cn/sj/hqsj/rtj/' + ymd + '/index.xml']);
  jobs.push(['ccpm_IF', 'http://www.cffex.com.cn/sj/ccpm/' + ymd + '/IF.xml']);
  jobs.push(['https_IF', 'https://www.cffex.com.cn/quote_IF.txt']);           // 顺带确认 https 是否真的不通
  jobs.push(['spot', 'https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2'
    + '&secids=1.000300,1.000905,1.000016,1.000852&fields=f2,f3,f12,f14']);  // 对照组：已知能通的源

  const list = await Promise.all(jobs.map(([n, u]) => probeOne(n, u)));
  const ok = list.filter((x) => x.s === 200 && x.bytes > 0).length;
  return json({
    ok: true, d, at: Date.now(), pass: ok, total: list.length,
    // 首行是不是 CSV 表头，肉眼一看就知道有没有被运营商的拦截页替换掉
    hint: ok >= 9 ? 'cffex 可达，实时链路成立' : 'cffex 有源不可达，实时链路需降级',
    list,
  });
}

// ---------------------------------------------------------------- 股指期货 / 期权
/**
 * 口径（写死在这里，前端只负责显示，不重算）：
 *   basis = F − S            点数，负数=贴水
 *   bp    = basis / S × 100   %
 *   ann   = bp × 365 / dte    自然日；dte < 3 不给，不然只剩一天时年化能到几千 %
 * F 用实时 lastprice，S 用东财现货指数。两个源不同、报价时点也差几十毫秒，
 * 所以基差天然带 ±0.02% 的噪音——判断贴水深浅时别把这个当信号。
 *
 * 期权合成期货 syn = K + C − P（忽略利率，一个月内误差 <0.1%）：
 * 取 ATM 附近 |K/S−1| ≤ 3% 的最多 5 档、至少 3 档，取中位数。
 * 用中位数不是均值：某一条腿挂单稀薄时报个离谱价，均值会被它拽跑。
 */
const FUT_PRODS = ['IF', 'IC', 'IH', 'IM'];
const OPT_PRODS = ['IO', 'MO', 'HO'];
const FUT_SPOT_ID = '1.000300,1.000905,1.000016,1.000852';
const FUT_SPOT_NAME = { '000300': '沪深300', '000905': '中证500', '000016': '上证50', '000852': '中证1000' };
const FUT_MAP = { IF: '000300', IH: '000016', IC: '000905', IM: '000852' };
const OPT_MAP = { IO: 'IF', HO: 'IH', MO: 'IM' };     // 期权品种 → 同标的期货品种
const FUT_TTL = 55;
let FUT_L1 = { ts: 0, body: null };

/** 中金所股指期货/期权都在「到期月第三个周五」交割。遇到法定假日交易所会顺延，
 *  这里不查节假日表——它只用来算剩余天数和年化，差一天对 bp 的影响在 1/11 以内，
 *  真要紧的是别把「剩 1 天」当成「剩 30 天」，那一步差不了。 */
function thirdFriday(ym) {
  const y = 2000 + parseInt(ym.slice(0, 2), 10);
  const m = parseInt(ym.slice(2, 4), 10);
  const wd = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();   // 0=周日
  const day = 1 + ((5 - wd + 7) % 7) + 14;
  return Date.UTC(y, m - 1, day);
}

function shTodayStr() {
  const s = shDate();
  return s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);
}

/** 实时 quote 文件里那份数据到底是哪个交易日的。
 *
 *  CFFEX 的 quote_*.txt 不带时间戳，收盘后就一直停着：09:15 开盘前、整个周末，
 *  文件里还是上一交易日的收盘值。这时候如果把 td 当成今天，卡片会写
 *  「收盘 11-10」而数字其实是 11-09 的——每天早八点和周末都会错一天。
 *  既然能确定「此刻不可能有新数据」，就直接用日档的交易日当 td；
 *  没有日档就退回今天（宁可不显示日期，也不要假装知道）。
 */
function futDataDate(last) {
  const today = shTodayStr();
  if (!last || !last.td || last.td >= today) return today;
  const d = new Date(Date.now() + 8 * 3600e3);
  const wd = d.getUTCDay();
  const preOpen = d.getUTCHours() * 60 + d.getUTCMinutes() < 9 * 60 + 15;
  if (preOpen || wd === 0 || wd === 6) return last.td;
  return today;
}

function dteOf(ym) {
  const t = shDate();
  const today = Date.UTC(+t.slice(0, 4), +t.slice(4, 6) - 1, +t.slice(6, 8));
  return Math.round((thirdFriday(ym) - today) / 86400e3);
}

function expOf(ym) {
  const d = new Date(thirdFriday(ym));
  return d.toISOString().slice(0, 10);
}

/** 中金所实时文件：http 明文、没有 key、每 3 秒刷一次。单文件 400B~16KB。
 *  不重试：它偶尔会限流，重试反而把一个 700ms 的失败拖成 1.5 秒。 */
/** 中金所只有 http 明文源。超时给到 8 秒、失败重试一次：从 Cloudflare 出口
 *  打国内 http 站点时快时慢，4.5 秒卡掉一个 quote 文件就是整个品种消失
 *  （2026-11-10 线上就出现 16 个合约只剩 12 个，缺的正是某一个品种）。 */
async function fetchCffex(path) {
  const u = 'http://www.cffex.com.cn/' + path;
  let lastErr = null;
  for (let k = 0; k < 2; k++) {
    try {
      const r = await fetch(u, {
        headers: { 'User-Agent': UA, Referer: 'http://www.cffex.com.cn/' },
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.text();
    } catch (e) {
      lastErr = e;
      if (k === 0) await new Promise((res) => setTimeout(res, 700));
    }
  }
  throw lastErr;
}

/* 中金所那七个 quote_*.txt 有个脾气：**并发打就挂**。
   2026-11-12 实测，futprobe 串行跑 IO/MO/HO 全 200（各 55~62ms），
   而 serveFut 里 4 个期货 + 3 个期权一起 Promise.all 发出去，三个期权全超时，
   页面就只剩「期权链没读到」。所以在这里排一条队：一次只发一个，间隔 90ms。
   七个文件串起来约 1 秒，相对 55 秒的缓存不算什么。 */
let _cffexChain = Promise.resolve();
function fetchCffexQueued(path) {
  const run = () => fetchCffex(path);
  const p = _cffexChain.then(run, run);
  _cffexChain = p.catch(() => {}).then(() => new Promise((r) => setTimeout(r, 90)));
  return p;
}

/** 新浪股指期货报价：秒级快照，一次请求拿全部合约。
 *
 *  为什么要它当地主源：中金所的 quote_*.txt 是分钟级才刷一次的。
 *  2026-11-10 盘中实测 —— 14:35:40 之后四个品种的 Last-Modified 一起停住，
 *  到 14:39 都没再动；而同一时刻新浪的 IF2611 已经走到 4055.60、成交量比
 *  中金所文件里的多 1000 多手。期货价停着、现货价（东财）一直在动，两者相减
 *  出来的基差率就会「自己漂」——看着像贴水在修复，其实只是沪深 300 在走，
 *  期货那半截根本没跟上。Δ基差率要能读，这一头必须是秒级的。
 *
 *  字段（nf_ 前缀，GBK 编码，但我们只用 ASCII 数字）按 0 基取：
 *    3 最新价 · 4 成交量 · 6 持仓量 · 13 昨收盘 · 14 昨结算
 *  涨跌基准取昨结算，和中金所 CSV 里 updown 的口径一致，换源前后「涨跌」
 *  这一列可直接对比。校验办法：涨停价 ÷ 1.1 = 昨结算
 *  （IF2612 4432.6 / 1.1 = 4029.8，正好是 a[14]；a[13] 的 4023.6 是昨收盘）。
 *
 *  持仓量同为中金所原值（双边合计），所以四象限的阈值不用改。
 */
async function fetchSinaFut(codes) {
  if (!codes || !codes.length) return {};
  const r = await fetch('https://hq.sinajs.cn/list=' + codes.map((x) => 'nf_' + x).join(','), {
    headers: { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' },
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) throw new Error('sina HTTP ' + r.status);
  const text = new TextDecoder('gbk').decode(await r.arrayBuffer());
  const out = {};
  const re = /var hq_str_nf_([A-Z]{2}\d{4})="([^"]*)"/g;
  let m;
  while ((m = re.exec(text))) {
    const a = m[2].split(',');
    if (a.length < 16) continue;                      // 空串 = 该合约没在交易
    const px = +a[3];
    if (!(px > 0)) continue;
    const pc = +a[14];                                // 昨结算
    out[m[1]] = {
      px,
      chg: pc > 0 ? +((px - pc) / pc * 100).toFixed(2) : 0,
      vol: +a[4] || 0,
      oi: +a[6] || 0,
      t: a[37] || '',                                 // 报价时间 HH:MM:SS
    };
  }
  return out;
}

/** 东财 ulist.np 批量报价。主域偶发 502（2026-11-10 线上撞了两次，一次把指数
 *  现货整批打空、期指四张表的基差全成 null），所以主域/延迟子域各试两次再放弃。 */
async function emUlist(secids, fields, toMs) {
  const qs = secids.join(',');
  const ms = toMs || 8000;
  const hosts = ['push2.eastmoney.com', 'push2delay.eastmoney.com'];
  let lastErr = null;
  for (const h of hosts) {
    const u = 'https://' + h + '/api/qt/ulist.np/get?fltt=2&invt=2&secids=' + qs
      + '&fields=' + fields;
    for (let k = 0; k < 2; k++) {
      try {
        const r = await fetch(u, {
          headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' },
          signal: AbortSignal.timeout(ms),
        });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        const diff = (j && j.data && j.data.diff) || [];
        const arr = Array.isArray(diff) ? diff : Object.values(diff);
        if (arr.length) return arr;
        throw new Error('空数据');
      } catch (e) {
        lastErr = e;
        if (k === 0) await new Promise((res) => setTimeout(res, 350));
      }
    }
  }
  throw new Error(String((lastErr && lastErr.message) || lastErr) + '（两个域名都试过）');
}

/** 四个现货指数（沪深300/中证500/上证50/中证1000）。
 *
 *  东财 ulist 作主源，但它对同一出口的短时连打会整批断连（实测两个域名都
 *  fetch failed，重试无效）。基差是「期货 − 现货」，现货整批缺失就等于四张
 *  期指表的基差、基差率、年化同时变 null，而期货价照常显示——看着像算不出来。
 *  所以换厂商兜两级：腾讯 qt.gtimg 与新浪 s_ 简版，两者都不依赖东财。
 *  涨跌幅一律「现价 ÷ 昨收」自算，不赌上游字段下标。 */
async function fetchSpotIdx() {
  const out = {};
  const take = (code, p, chg) => {
    if (code && p > 0 && !out[code]) out[code] = { p, chg: +(+chg || 0).toFixed(2) };
  };

  /* 东财这一档只给 2.8 秒总预算：它内部是「两域名 × 两次重试」，遇 502 挂起时
     全跑完要十几秒，而备源才是能出数的那一档。超时就走腾讯，不等它。 */
  try {
    const emP = emUlist(FUT_SPOT_ID.split(','), 'f2,f3,f12,f14', 2200).catch(() => null);
    const arr = await Promise.race([
      emP,
      new Promise((res) => setTimeout(() => res(null), 2800)),
    ]);
    if (arr) for (const x of arr) take(String(x.f12 || ''), +x.f2, +x.f3);
  } catch (e) { /* 换厂商 */ }
  if (Object.keys(out).length >= 4) return out;

  const codes = FUT_SPOT_ID.split(',').map((s) => s.split('.')[1]).filter(Boolean);

  // 腾讯：88 字段版本，f[3] 现价、f[4] 昨收
  try {
    const r = await fetch('https://qt.gtimg.cn/q=' + codes.map((c) => 'sh' + c).join(','), {
      headers: { 'User-Agent': UA, Referer: 'https://gu.qq.com/' },
      signal: AbortSignal.timeout(6000),
    });
    if (r.ok) {
      const txt = new TextDecoder('gbk').decode(await r.arrayBuffer());
      for (const line of txt.split('\n')) {
        const m = /v_sh(\d{6})="([^"]*)"/.exec(line.trim());
        if (!m) continue;
        const f = m[2].split('~');
        const p = +f[3], pc = +f[4];
        if (p > 0 && pc > 0) take(m[1], p, (p / pc - 1) * 100);
      }
    }
  } catch (e) { /* 再换新浪 */ }
  if (Object.keys(out).length >= 4) return out;

  // 新浪简版：名称,现价,涨跌额,涨跌幅,成交量,成交额
  try {
    const r = await fetch('https://hq.sinajs.cn/list=' + codes.map((c) => 's_sh' + c).join(','), {
      headers: { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' },
      signal: AbortSignal.timeout(6000),
    });
    if (r.ok) {
      const txt = new TextDecoder('gbk').decode(await r.arrayBuffer());
      for (const line of txt.split('\n')) {
        const m = /hq_str_s_sh(\d{6})="([^"]*)"/.exec(line.trim());
        if (!m) continue;
        const a = m[2].split(',');
        if (a.length < 4) continue;
        take(m[1], +a[1], +a[3]);
      }
    }
  } catch (e) { /* 三档都挂，交给调用方退日档 */ }

  return out;
}

function parseFutCsv(txt, prod) {
  const out = [];
  const lines = String(txt).split('\n');
  for (let i = 1; i < lines.length; i++) {
    const s = lines[i].trim();
    if (!s || s.slice(0, 2) !== prod) continue;
    const a = s.split(',');
    if (a[0].slice(0, 2) !== prod) continue;
    const px = +a[4];
    if (!(px > 0)) continue;
    const ud = +a[5] || 0;
    const pc = px - ud;
    out.push({
      c: a[0], ym: a[0].slice(2, 6), px,
      chg: pc > 0 ? +(ud / pc * 100).toFixed(2) : 0,
      vol: +a[10] || 0, oi: +a[11] || 0,
    });
  }
  return out;
}

function parseOptCsv(txt, prod) {
  const out = [];
  const lines = String(txt).split('\n');
  for (let i = 1; i < lines.length; i++) {
    const s = lines[i].trim();
    if (!s || s.slice(0, 2) !== prod) continue;
    const a = s.split(',');
    const m = a[0].match(/^[A-Z]+(\d{4})-([CP])-(\d+(?:\.\d+)?)$/);
    if (!m) continue;
    let px = +a[3];
    // 深度虚值那几条尾巴常年没成交，lastprice 是 0；用买卖中间价补，
    // 不然整档被丢掉，ATM 窗口就少一档
    if (!(px > 0)) {
      const b = +a[5], sp = +a[7];
      if (b > 0 && sp > 0) px = (b + sp) / 2;
    }
    if (!(px > 0)) continue;
    out.push({ ym: m[1], cp: m[2], k: +m[3], px, vol: +a[2] || 0, oi: +a[1] || 0 });
  }
  return out;
}

function median(arr) {
  const s = arr.slice().sort((a, b) => a - b);
  const n = s.length;
  if (!n) return null;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

/** ATM 附近的配对标的一撮。行权价间距各品种不同：IF 系 50 点一档、
 *  科创 50ETF 是 0.05 一档（占价格 3.8%），固定 ±3% 会只剩一档。
 *  所以窗口逐级放宽，够 3 档就停；实在凑不到就取最近的 2~3 档。
 *
 *  最后那一步要设天花板（2026-11-25 补）：上游把平值那几档判掉之后，这里会
 *  老实取「离现价最近的幸存档」——八只 ETF 里有七只因此退到比现价高
 *  27%~74% 的深度实值档，510500 更只剩一档（K=10.31，现货 5.92）。
 *  那已经不叫平值窗口了，算出来的「合成基差」是编的。超过 20% 就当这月没有。 */
function atmWindow(pairs, S) {
  const byDist = pairs.slice().sort((a, b) => Math.abs(a.k - S) - Math.abs(b.k - S));
  for (const w of [0.03, 0.05, 0.08, 0.12]) {
    const near = byDist.filter((x) => Math.abs(x.k / S - 1) <= w).slice(0, 5);
    if (near.length >= 3) return near;
  }
  const sane = byDist.filter((x) => Math.abs(x.k / S - 1) <= 0.20);
  if (!sane.length) return [];
  return sane.slice(0, Math.min(3, sane.length));
}

/** 一个期权品种 → 每个月一条合成期货基差 */
function calcOptMonths(rows, S, futPx, prod) {
  const byYm = new Map();
  for (const r of rows) {
    let g = byYm.get(r.ym);
    if (!g) { g = { c: [], p: [] }; byYm.set(r.ym, g); }
    (r.cp === 'C' ? g.c : g.p).push(r);
  }
  const res = [];
  for (const [ym, g] of byYm) {
    const pm = new Map();
    for (const x of g.p) pm.set(x.k, x);
    const pairs = [];
    for (const x of g.c) {
      const p = pm.get(x.k);
      if (p) pairs.push({ k: x.k, c: x.px, p: p.px });
    }
    if (!pairs.length) continue;
    const near = atmWindow(pairs, S);
    if (!near.length) continue;

    const syn = median(near.map((x) => x.k + x.c - x.p));
    const volC = g.c.reduce((s, x) => s + x.vol, 0);
    const volP = g.p.reduce((s, x) => s + x.vol, 0);
    const dte = dteOf(ym);
    const basis = syn - S;
    const bp = basis / S * 100;
    const f = futPx[ym];
    res.push({
      m: ym, dte, exp: expOf(ym),
      syn: +syn.toFixed(2), basis: +basis.toFixed(2), bp: +bp.toFixed(3),
      ann: dte >= 3 ? +(bp * 365 / dte).toFixed(2) : null,
      atm: near[0].k, n: near.length,
      pcr: volC > 0 ? +(volP / volC).toFixed(2) : null,
      futC: f != null ? prod + ym : null,
      fb: f != null ? +(syn - f).toFixed(2) : null,
    });
  }
  res.sort((a, b) => (a.m < b.m ? -1 : 1));
  return res;
}

/** 30 天恒定到期基差率：在两个相邻合约之间线性插值。
 *  历史分位必须用它——主力合约每月换月，换月那天 bp 会跳 0.3%，直接拿主力
 *  序列算分位，每个月都会凭空造出一个极值。 */
function cmValue(list) {
  const a = list.filter((x) => x.ann != null).sort((x, y) => x.dte - y.dte);
  if (a.length < 2) return null;
  if (a[0].dte > 30) return +a[0].bp.toFixed(3);
  for (let i = 0; i < a.length - 1; i++) {
    const x = a[i], y = a[i + 1];
    if (x.dte <= 30 && y.dte >= 30) {
      const w = (30 - x.dte) / (y.dte - x.dte);
      return +(x.bp + (y.bp - x.bp) * w).toFixed(3);
    }
  }
  return +a[a.length - 1].bp.toFixed(3);
}

async function loadFutLast(env) {
  try {
    const a = await readAsset(env, 'fut_last.json');
    if (!a) return null;
    const j = JSON.parse(await a.text());
    return j && j.ok !== false ? j : null;
  } catch (e) { return null; }
}

/** 期权 Δ 的基准表：上一交易日的合成基差率。
 *
 *  两种取法，取决于日档停在哪天：
 *   - 日档停在昨天（盘中）→ last.opt 就是那份，直接按「品种|月份」建索引；
 *   - 日档已追平今天（16:35 之后）→ last.opt 是今天自己，减出来恒等于 0，
 *     改读 pipeline 存下的 optPrev（前一交易日映射）。
 *  两样都没有就返回空表，调用方据此撤掉 Δ 那一列——空着好过摆一排 0。
 *
 *  byCode 是给 ETF 期权用的「第几档」序列：它的档位按剩余天数排，今天 8 天、
 *  昨天 9 天，键对不上但合约没变，只能按顺序对。 */
function optBaseFromLast(last, td) {
  const byKey = {};
  const byCode = {};
  let baseTd = null;
  if (!last) return { byKey, byCode, baseTd };

  if (last.td !== td && Array.isArray(last.opt)) {
    baseTd = last.td;
    for (const o of last.opt) {
      if (o.bp == null) continue;
      byKey[o.p + '|' + o.m] = o.bp;
      (byCode[o.p] = byCode[o.p] || []).push({ d: o.dte, bp: o.bp });
    }
    // day.opt 是排好序写的（同品种按 dte 升序）。ETF 那几档的 m 是 D<剩余天数>，
    // 所以 byCode 要连 dte 一起存，Δ 才能按到期月就近匹配而不是按序号对
  } else if (last.optPrev && typeof last.optPrev === 'object') {
    baseTd = last.optPrevTd || null;
    for (const p of Object.keys(last.optPrev)) {
      const g = last.optPrev[p];
      if (!g || typeof g !== 'object') continue;
      byCode[p] = [];
      for (const m of Object.keys(g)) {
        if (g[m] == null) continue;
        byKey[p + '|' + m] = g[m];
        // 键形如 D2/D30，数字就是那天的剩余自然日
        const dv = +String(m).replace(/^D/, '');
        byCode[p].push({ d: dv > 0 ? dv : null, bp: g[m] });
      }
    }
  }
  /* bpcMute：口径变更日的一次性开关。2026-11-25 把平价校验从「锚 0」改成「锚链内
     中位数」，昨日快照里的 bp 是旧口径算的（普遍低估 0.2~1.0 个百分点），拿它当 Δ
     基准会把这次口径切换记成一天的假跳变。文件里写一张名单，这天这些品种的 Δ 就
     空着；次日 pipeline 重生成快照，字段自己消失，不需要谁记得回来删。 */
  if (Array.isArray(last.bpcMute)) for (const p of last.bpcMute) delete byCode[String(p)];
  return { byKey, byCode, baseTd };
}

/** 盘中实时：期货 + 现货 + 股指期权，55 秒边缘缓存。
 *  期货全挂时才退到 fut_last.json（收盘日档），并把 stale 标出来——宁可显示
 *  「昨天收盘 + 日期」，也不要让整块卡片消失。 */
async function serveFut(env, ctx) {
  const now = Date.now();
  if (FUT_L1.body && now - FUT_L1.ts < FUT_TTL * 1000) return json(FUT_L1.body, 45);

  const cache = await getCache();
  // v3：期货价从中金所换到新浪，旧缓存里的 px 是中金所那份分钟级的，别让它再活一次
  const key = new Request('https://etf.internal/fut/v3/live', { method: 'GET' });
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        const b = await hit.json();
        FUT_L1 = { ts: now, body: b };
        return json(b, 45);
      }
    } catch (e) { /* 缓存读失败就当没有 */ }
  }

  const partial = [];
  // 三路并发：现货是东财，期货是中金所清单 + 新浪价，期权仍是中金所。
  // 串起来等会多一个 RTT，而这三者互不依赖。
  const spotP = fetchSpotIdx().catch(() => null);
  const futP = Promise.all(FUT_PRODS.map((p) => fetchCffexQueued('quote_' + p + '.txt')
    .then((t) => ({ p, rows: parseFutCsv(t, p) }))
    .catch(() => ({ p, rows: null }))));
  const optP = Promise.all(OPT_PRODS.map((p) => fetchCffexQueued('quote_' + p + '.txt')
    .then((t) => ({ p, rows: parseOptCsv(t, p) }))
    .catch(() => ({ p, rows: null }))));

  const [spot, futRes, optRes] = await Promise.all([spotP, futP, optP]);
  const spotOk = spot && Object.keys(spot).length >= 3;

  /* 中金所的四个 quote 文件降级成「合约清单 + 兜底价」，价格一律改用新浪。
     理由见 fetchSinaFut 上面那段：中金所那份 txt 分钟级才刷一次，拿它配实时的
     现货指数，基差率会自己漂。中金所四个文件全挂时也不慌——用收盘日档里的
     合约清单去问新浪，照样出得了秒级价。 */
  const last = await loadFutLast(env);
  const slim = [];
  for (const { p, rows } of futRes) {
    if (rows) for (const r of rows) slim.push({ p, ...r });
  }
  // 单个品种挂掉（中金所偶尔只丢一个文件）时，用日档里该品种的合约清单补上，
  // 价格等会儿由新浪给。只有清单也补不出来才整块退回日档。
  const miss = FUT_PRODS.filter((p) => !slim.some((r) => r.p === p));
  if (miss.length && last && Array.isArray(last.fut)) {
    for (const f of last.fut) {
      if (miss.indexOf(f.p) < 0 || !f.c) continue;
      slim.push({ p: f.p, c: f.c, ym: String(f.c).slice(2, 6),
        px: f.px, chg: f.chg, vol: f.vol, oi: f.oi, fromDaily: 1 });
    }
  }
  if (!slim.length) {
    // 连清单都没有 → 整块退回收盘日档，标 stale 和日期，别装作是实时的
    if (last) {
      const out = { ...last, ok: true, src: 'daily', stale: 1, ts: now, asof: last.ts || now,
        age: Math.round((now - (last.ts || now)) / 1000), partial: ['fut'] };
      FUT_L1 = { ts: now, body: out };
      return json(out, 15);
    }
    return json({ ok: false, error: 'cffex_unreachable', ts: now, partial: ['fut'] }, 15);
  }

  let sina = {};
  try { sina = await fetchSinaFut(slim.map((r) => r.c)); } catch (e) { sina = {}; }
  let nSina = 0;
  const fresh = {};
  for (const r of slim) {
    const s = sina[r.c];
    if (!s) continue;
    r.px = s.px; r.chg = s.chg; r.vol = s.vol; r.oi = s.oi;
    fresh[r.c] = 1;
    nSina++;
  }
  const src = nSina ? 'sina' : 'cffex';

  /* 昨收基准：持仓量变化要它、基差率变化也要它。
     原先只在 last.td !== td 时用 last.fut，于是日档一追平今天（16:35 之后）
     就整表没有增减仓——恰恰是收盘后最该看完整一天变化的时候。
     现在快照里多带一份 prev（上一交易日的 code→{oi,bp}），两种情况都能接上。 */
  const td = futDataDate(last);
  const prev = {};
  let prevTd = null;
  if (last && last.td) {
    if (last.td !== td && Array.isArray(last.fut)) {
      for (const f of last.fut) prev[f.c] = { oi: f.oi, bp: f.bp };
      prevTd = last.td;
    } else if (last.prev && typeof last.prev === 'object') {
      Object.assign(prev, last.prev);
      // 老快照没这个字段，拿不到就不显示——总比瞎猜一个日期强
      prevTd = last.prevTd || null;
    }
  }
  // 昨收持仓只对「昨天那份」有意义；但会员多空是收盘结算值，当天那份就是最新的，
  // 不该因为「td 相同」而丢掉——否则收盘后整张多空表永远是空的
  const posPrev = last && last.pos ? last.pos : null;

  /* 期权合成基差的 Δ 基准：同品种同月份、上一交易日的合成基差率。
     盘中日档停在昨天，last.opt 正好是那份；收盘后（16:35 之后）日档追平今天，
     last.opt 就变成今天自己，减出来恒等于 0——这时改读 pipeline 存下的 optPrev。
     两样都没有就不给，宁可这一列撤掉，也不摆一排 0。 */
  const optB = optBaseFromLast(last, td);
  const optBase = optB.byKey;
  const optBaseTd = optB.baseTd;

  const futOut = [];
  const futPxByProd = {};
  for (const p of FUT_PRODS) {
    const rows = slim.filter((r) => r.p === p);
    if (!rows.length) { partial.push(p); continue; }
    const S = FUT_MAP[p];
    const sp = spotOk ? spot[S] : null;
    futPxByProd[p] = {};
    const tmp = [];
    for (const r of rows) {
      // 从日档补进来的合约，如果新浪也没报价，宁可这一行不显示——把昨天的价
      // 当今天的盘中价摆上去，比缺一行难查得多
      if (r.fromDaily && !fresh[r.c]) continue;
      futPxByProd[p][r.ym] = r.px;
      const basis = sp ? r.px - sp.p : null;
      const bp = sp ? basis / sp.p * 100 : null;
      const dte = dteOf(r.ym);
      const pv = prev[r.c] || {};
      const oiD = pv.oi != null ? r.oi - pv.oi : null;
      // 基差率变化：单位是百分点，和 bp 同量纲。盘中每分钟刷一次，
      // 盯着这列能看出贴水是在扩大还是修复，比看绝对值直接。
      const bpc = (pv.bp != null && bp != null) ? +(bp - pv.bp).toFixed(3) : null;
      tmp.push({
        c: r.c, p, u: S, px: r.px, chg: r.chg, vol: r.vol, oi: r.oi, oiD, bpc,
        dte, exp: expOf(r.ym),
        basis: sp ? +basis.toFixed(2) : null,
        bp: sp ? +bp.toFixed(3) : null,
        ann: sp && dte >= 3 ? +(bp * 365 / dte).toFixed(2) : null,
        q: quadOf(oiD, r.chg, r.oi),
      });
    }
    if (!tmp.length) { partial.push(p); continue; }
    for (const x of tmp) futOut.push(x);
  }

  const optOut = [];
  for (const { p, rows } of optRes) {
    if (!rows) { partial.push(p); continue; }
    const fp = OPT_MAP[p];
    const S = FUT_MAP[fp];
    const sp = spotOk ? spot[S] : null;
    if (!sp) { partial.push(p); continue; }
    for (const o of calcOptMonths(rows, sp.p, futPxByProd[fp] || {}, fp)) {
      const base = optBase[p + '|' + o.m];
      optOut.push({ p, u: S, ...o,
        bpc: (base != null && o.bp != null) ? +(o.bp - base).toFixed(3) : null });
    }
  }

  /* 盘前 / 收盘后期权快照成交量归零，pcr = 沽量 ÷ 购量 分母为 0 → null，恐贪卡
     的 PCR 分项就只剩「等待期权链」（6/7）。此刻展示的若就是收盘日档那一天
     （td === last.td），拿日档里同品种同月份的 pcr 补上——那本来就是这天的值。 */
  if (last && last.td === td && Array.isArray(last.opt) && last.opt.length) {
    const pm = {};
    for (const o of last.opt) if (o.pcr != null) pm[o.p + '|' + o.m] = o.pcr;
    for (const o of optOut) {
      if (o.pcr == null && pm[o.p + '|' + o.m] != null) o.pcr = pm[o.p + '|' + o.m];
    }
  }

  const cm = {};
  for (const p of FUT_PRODS) {
    const l = futOut.filter((x) => x.p === p && x.bp != null);
    const v = cmValue(l);
    if (v != null) cm[p] = { v, dte: 30 };
  }
  if (!spotOk) partial.push('spot');
  if (spotOk) for (const k of Object.keys(spot)) spot[k].n = FUT_SPOT_NAME[k] || k;

  /* 中金所那三份 quote_*.txt 在盘前和盘中偶发整段超时（8 秒 ×2 次重试也会挂），
     期权一空，前端就只剩「期权链没读到」四个字。期货有新浪做秒级兜底，期权链没有
     第二源（东财对云 IP 只回昨收，见 gen_etfopt 那段），所以退到日档里上一交易日
     收盘算好的合成基差——旧的比空白强，optDaily 带上日期，前端会标出来。 */
  let optFinal = optOut;
  let optDaily = 0;
  if (!optOut.length && last && Array.isArray(last.opt) && last.opt.length) {
    optFinal = last.opt;
    optDaily = optFinal.length;
    if (partial.indexOf('opt') < 0) partial.push('opt');
  }

  const out = {
    ok: true, ts: now, td, src, stale: 0,
    asof: now, age: 0, partial,
    // 昨收基准到底是哪天的。td 是「当前交易日」，prevTd 是「拿来做 Δ 的那天的收盘」。
    // 两者之间隔了几个交易日，就等于 Δ基差率跨了几天——任务被排到次日凌晨、
    // 日档慢一天时，这里会自己显示成两天，不用等用户觉得数字不对再回头查。
    prevTd,
    // 期权那条 Δ 用哪天的收盘当基准。和 prevTd 通常同一天，但日档只到昨天、
    // 期货那边可能已经用上 prev 里的存值，两个日期不一定同步，各标各的。
    optBaseTd,
    lastTd: (last && last.td) || null,
    spot: spotOk ? spot : {},
    fut: futOut,
    opt: optFinal,
    optDaily,
    cm,
    pos: posPrev || null,
  };
  FUT_L1 = { ts: now, body: out };
  const res = json(out, 45);
  if (cache && ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(cache.put(key, res.clone()).catch(() => {}));
  }
  return res;
}

/** 盘中四象限：持仓量增减 × 价格方向。
 *  这是**推断**，不是交易所口径——中金所的持仓量是双边合计，看不出谁在开谁在平。
 *  真正的多空只在收盘后的前 20 会员排名里（pos），前端两处标签分得很清楚。 */
function quadOf(oiD, chg, oi) {
  if (oiD == null) return null;
  const eps = Math.max(50, (oi || 0) * 0.002);
  if (oiD > eps) return chg > 0 ? 'up-open' : 'dn-open';     // 增仓上涨 / 增仓下跌
  if (oiD < -eps) return chg > 0 ? 'up-close' : 'dn-close';  // 减仓上涨 / 减仓下跌
  return 'flat';
}

// ---------------------------------------------------------------- ETF 期权
/**
 * 沪深 ETF 期权走东财的期权链接口（spt=9 认购 / spt=10 认沽），比中金所那边
 * 多一层好处：直接带 f161 行权价和 f162 剩余自然日，不用自己推到期日。
 *
 * 合成期货同样是 K + C − P。标的现价必须另取——期权链里没有 underlying 报价，
 * 少了它就只剩一堆绝对价，算不出基差。
 *
 * 分两批：第一批 4 个主标的（成交占比九成以上），第二批 4 个冷门的。
 * 一批 9 个上游子请求，两批分开是为了首屏那一批能先回来。
 */
const ETF_OPT = {
  main: [
    ['1.510050', '510050', '50ETF'],
    ['1.510300', '510300', '300ETF'],
    ['0.159919', '159919', '300ETF深'],
    ['1.588000', '588000', '科创50ETF'],
  ],
  rest: [
    ['0.159915', '159915', '创业板ETF'],
    ['1.510500', '510500', '500ETF'],
    ['0.159922', '159922', '500ETF深'],
    ['1.588080', '588080', '科创板50ETF'],
    // 深交所 2022-09-19 那批三个（创业板 / 中证500 / 深100）里漏了一个，补上
    ['0.159901', '159901', '深100ETF'],
  ],
};

async function emJson(u, ms) {
  return emRetry(() => fetch(u, {
    headers: { 'User-Agent': UA, Referer: 'https://quote.eastmoney.com/' },
    signal: AbortSignal.timeout(ms || 3500),
  }).then((r) => {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }));
}

/** 新浪批量期权快照。返回 Map<code, 行>。
 *  新浪这一条是 GBK，而 Workers 的 TextDecoder 只有 utf-8——中文字节会解成替换字符，
 *  但价格/行权价/到期日全是 ASCII，按逗号切分的下标不受影响，名称本来也不用（用东财的）。
 *  字段位：1 最新价 5 成交量 7 行权价 10 IV 41 持仓量 45 购沽 46 到期日 47 剩余自然日
 *
 *  批大小和节奏是实测调出来的，不是拍的。2026-11-18 盘中复现：
 *  hq.sinajs.cn 对「短时间内的连续批量请求」回 403，判据既不是 URL 长度也不是
 *  合约个数——同样 20 个，连发三次都 200，第四次开始 403，隔一会儿又恢复。
 *  原来 BATCH=100、五批 Promise.all 并发，几乎每次都撞上；而只要有一批 403，
 *  Promise.all 整组 reject，quotes 变成空 Map，整个接口退回东财老链路
 *  （surce 变成 'em'、td 为空、只有昨收）。页面上一切正常，只是数据源悄悄换了。
 *  所以：批降到 25、串行、批间让 120ms、403 退避重试两次；
 *  单批最终失败只丢那一批合约，不连累其它批——一只 ETF 的链 40~60 个合约，
 *  丢一批通常还配得出 ATM 窗口，比整组降级强得多。 */
async function fetchSinaOpts(codes) {
  const out = new Map();
  if (!codes.length) return out;
  const nap = (ms) => new Promise((s) => setTimeout(s, ms));
  const BATCH = 25;
  for (let i = 0; i < codes.length; i += BATCH) {
    const seg = codes.slice(i, i + BATCH);
    const u = 'https://hq.sinajs.cn/list=' + seg.map((c) => 'CON_OP_' + c).join(',');
    let txt = null;
    for (let t = 0; t < 3; t++) {
      try {
        const r = await fetch(u, {
          headers: { 'User-Agent': UA, Referer: 'https://stock.finance.sina.com.cn/' },
          signal: AbortSignal.timeout(9000),
        });
        // 403/456 是限流不是坏请求，退一步再试；其它非 2xx 直接当这批失败
        if (r.status === 403 || r.status === 456) { await nap(400 * (t + 1)); continue; }
        if (!r.ok) throw new Error('HTTP ' + r.status);
        txt = await r.text();
        break;
      } catch (e) {
        if (t === 2) { txt = null; break; }
        await nap(250 * (t + 1));
      }
    }
    if (txt) {
      for (const line of txt.split('\n')) {
        const m = line.match(/hq_str_CON_OP_(\d+)="([^"]*)"/);
        if (!m || !m[2]) continue;
        const f = m[2].split(',');
        const px = +f[1];
        const k = +f[7];
        const dte = +f[47];
        if (!(px > 0) || !(k > 0) || !(dte >= 0)) continue;
        out.set(m[1], {
          px, k, dte,
          side: f[45] === 'P' ? 'P' : 'C',
          exp: f[46] || '',
          vol: +f[5] || 0,
          oi: +f[41] || 0,
          iv: +f[10] || 0,
        });
      }
    }
    if (i + BATCH < codes.length) await nap(120);
  }
  return out;
}

/** 新浪现货快照。完整版格式：名称,今开,昨收,最新,最高,最低,…,日期,时间
 *  不用 s_ 简版：简版只有最新价和涨跌幅，没有行情日期，判不出这份价是哪天的 */
async function fetchSinaSpot(secids) {
  const syms = secids.map((s) => (s.slice(0, 1) === '1' ? 'sh' : 'sz') + s.slice(2));
  const r = await fetch('https://hq.sinajs.cn/list=' + syms.join(','), {
    headers: { 'User-Agent': UA, Referer: 'https://stock.finance.sina.com.cn/' },
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const txt = await r.text();
  const out = {};
  for (let i = 0; i < syms.length; i++) {
    const m = txt.match(new RegExp('hq_str_' + syms[i] + '="([^"]*)"'));
    if (!m || !m[1]) continue;
    const f = m[1].split(',');
    const p = +f[3];
    const p0 = +f[2];
    if (!(p > 0)) continue;
    out[secids[i].slice(2)] = {
      p, p0: p0 > 0 ? p0 : p,
      chg: p0 > 0 ? +(((p / p0) - 1) * 100).toFixed(2) : 0,
      d: f[30] || '',
    };
  }
  return out;
}

/** 腾讯 A 股/ETF 快照，字段位置是「1~名称~代码~现价~昨收~今开…」那一套。
 *  f[30] 是 YYYYMMDDHHMMSS，这里截成 YYYY-MM-DD，和下面新浪的 d 对齐——
 *  前端用它标「行情日期」，两种格式混着会显示成一串数字。 */
async function fetchTxSpot(secids) {
  const syms = secids.map((s) => (s.slice(0, 1) === '1' ? 'sh' : 'sz') + s.slice(2));
  const r = await fetch('https://qt.gtimg.cn/q=' + syms.join(','), {
    headers: { 'User-Agent': UA, Referer: 'https://gu.qq.com/' },
    signal: AbortSignal.timeout(7000),
  });
  if (!r.ok) throw new Error('腾讯现货 HTTP ' + r.status);
  const txt = new TextDecoder('gbk').decode(await r.arrayBuffer());
  const out = {};
  for (const line of txt.split('\n')) {
    const m = /v_(?:sh|sz)(\d{6})="([^"]*)"/.exec(line.trim());
    if (!m) continue;
    const f = m[2].split('~');
    const p = +f[3], p0 = +f[4];
    if (!(p > 0)) continue;
    const d = String(f[30] || '');
    out[m[1]] = {
      p, p0: p0 > 0 ? p0 : p,
      chg: p0 > 0 ? +(((p / p0) - 1) * 100).toFixed(2) : 0,
      d: d.length >= 8 ? d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8) : '',
    };
  }
  return out;
}

/** ETF 期权标的的现价：新浪优先，缺的用腾讯补。
 *
 *  这张表以前只认新浪。新浪对数据中心出口会整段 403（本机实测全站 Forbidden），
 *  一挂就是「现货缺失」→ 九个标的全部跳过，整张表变「期权链取不到」。
 *  腾讯这条和美股同一个域名，稳定性好得多，缺多少补多少。 */
async function fetchEtfSpot(secids) {
  let out = {};
  try { out = await fetchSinaSpot(secids); } catch (e) { out = {}; }
  const miss = secids.filter((s) => !out[s.slice(2)]);
  if (miss.length) {
    try {
      const more = await fetchTxSpot(miss);
      for (const k of Object.keys(more)) if (!out[k]) out[k] = more[k];
    } catch (e) { /* 两家都挂，上层按「现货缺」处理 */ }
  }
  return Object.keys(out).length ? out : null;
}

/** 合约清单（代码/行权价/剩余日）。只有东财给这份东西，但它的价不用。
 *  合约一天只变一次（新挂/摘牌/换月），缓存 6 小时——稳态下每次请求就只剩新浪那几批。 */
async function fetchOptList(secid) {
  const ck = new Request('https://etf.internal/optlist/v1/' + secid, { method: 'GET' });
  const cache = await getCache();
  if (cache) {
    try {
      const hit = await cache.match(ck);
      if (hit) {
        const a = await hit.json();
        if (Array.isArray(a) && a.length) return a;
      }
    } catch (e) { /* 缓存读失败就回源 */ }
  }
  const out = [];
  for (const spt of [9, 10]) {
    const u = 'https://push2.eastmoney.com/api/qt/slist/get?spt=' + spt
      + '&fltt=2&invt=2&fields=f12,f161,f162'
      + '&secid=' + secid + '&pn=1&pz=200&np=1&fid=f3';
    const j = await emJson(u, 8000);
    const d = (j && j.data && j.data.diff) || [];
    for (const x of (Array.isArray(d) ? d : Object.values(d))) {
      const code = String(x.f12 || '');
      const k = +x.f161;
      const dte = +x.f162;
      if (!code || !(k > 0) || !(dte >= 0)) continue;
      out.push({ code, k, dte });
    }
  }
  if (cache && out.length) {
    try {
      await cache.put(ck, new Response(JSON.stringify(out), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=21600' },
      }));
    } catch (e) { /* 写缓存失败不影响本次 */ }
  }
  return out;
}

/** 一条期权链（单边）。spt 9=购 10=沽，字段：f2 最新价 f5 成交量
 *  f12 代码 f14 名称 f108 持仓量 f152 购沽标记 f161 行权价 f162 剩余自然日
 *
 *  超时给到 8 秒：/api/optprobe 实测，同样这几个 URL 从 Cloudflare 出口要
 *  1.5~5.6 秒才回（延迟子域最快 1.5s，push2 主域 2.7~3.0s，82 子域 5.6s）。
 *  原先 3.5 秒，赶上慢的那次就整批 abort，八条链全 null，卡片一片空白——
 *  而接口本身是 200、diff 有 49 条，看起来像「东财不给数据」，其实是自己掐断的。 */
async function fetchOptChain(secid, spt) {
  const u = 'https://push2.eastmoney.com/api/qt/slist/get?spt=' + spt
    + '&fltt=2&invt=2&fields=f2,f5,f12,f14,f18,f108,f152,f161,f162'
    + '&secid=' + secid + '&pn=1&pz=200&np=1&fid=f3';
  const j = await emJson(u, 8000);
  const diff = (j && j.data && j.data.diff) || [];
  const arr = Array.isArray(diff) ? diff : Object.values(diff);
  const out = [];
  // f2 是最新价、f18 是昨收。2026-11-10 实测：从 Cloudflare 出口拉这条链，
  // 49 条里最新价一条都不是数字（全是 '-'），昨收却有值——东财对海外出口只给昨收。
  // 两个价都留着，由调用方决定整只用哪一套：混着用会把合成期货算出 1.5% 的假贴水。
  for (const x of arr) {
    const k = +x.f161;
    const dte = +x.f162;
    if (!(k > 0) || !(dte >= 0)) continue;
    const p2 = +x.f2;
    const p18 = +x.f18;
    if (!(p2 > 0) && !(p18 > 0)) continue;
    out.push({ k, dte, p2: p2 > 0 ? p2 : 0, p18: p18 > 0 ? p18 : 0,
      vol: +x.f5 || 0, oi: +x.f108 || 0 });
  }
  return out;
}

/** 东财版的标的现价（ulist 一次批量）。只在 serveFutOptEm 那条老链路里用——
 *  那条链路本身就是「新浪一个价都没拿到」时的退路，拿东财的滞后价兜底。 */
async function fetchEtfSpotEm(secids) {
  const arr = await emUlist(secids, 'f2,f3,f12,f14,f18');
  const out = {};
  for (const x of arr) {
    const p = +x.f2;
    const p0 = +x.f18;
    if (p > 0 || p0 > 0) out[String(x.f12)] = { p, p0, chg: +(+x.f3 || 0).toFixed(2) };
  }
  return out;
}

/** 东财 + 腾讯混着取：东财能给就东财（带昨收），缺的补腾讯。
 *  serveFutOptEm 那条链路在新浪整站 403 时被调用，若东财也挂，上一版会「现货缺失」
 *  → 九个标的全跳过 → 整张表变「期权链取不到」，其实期权价那半截还好好的。 */
async function fetchEtfSpotAny(secids) {
  let out = {};
  try { out = await fetchEtfSpotEm(secids); } catch (e) { out = {}; }
  const miss = secids.filter((s) => !out[s.slice(2)]);
  if (miss.length) {
    try {
      const more = await fetchTxSpot(miss);
      for (const k of Object.keys(more)) if (!out[k]) out[k] = more[k];
    } catch (e) { /* 两家都挂，上层按「现货缺」处理 */ }
  }
  return Object.keys(out).length ? out : null;
}

/** ETF 期权按「到期月」对齐 Δ 基准。
 *
 *  不能按第几档对：到期日当天，有的标的还能取到当月合约（dte=0）、有的已经只剩
 *  下个月，档位序号就整体错开一格，减出来是「12 月 − 11 月」这种跨月差。
 *  改成按剩余天数就近匹配——同一个合约隔一个交易日 dte 只差 1~3 天（周末），
 *  超过 4 天必然是另一个到期月，等距两档也判不了，这两种情况都空着。 */
function applyEtfBpc(months, code, optB) {
  const base = optB && optB.byCode && optB.byCode[code];
  if (!base || !base.length) return;
  for (const m of months) {
    let best = null, bestD = Infinity, tie = false;
    for (const b of base) {
      if (!b || b.bp == null || !(b.d >= 1)) continue;
      const dd = Math.abs(b.d - m.dte);
      if (dd < bestD) { bestD = dd; best = b; tie = false; }
      else if (dd === bestD) tie = true;
    }
    m.bpc = (best && !tie && bestD <= 4 && m.bp != null)
      ? +(m.bp - best.bp).toFixed(3) : null;
  }
}

function calcEtfMonths(rows, S) {
  const byDte = new Map();
  for (const r of rows) {
    /* dte=0 是「今天到期」那一档，收盘后它已经摘牌，盘中时间价值也归零——基差必然
       贴着 0，年化按定义不给（dte<3），摆成「近月」只会让这张表的近月一栏有的标
       的是 11 月、有的是 12 月。直接不进候选，全表统一从下一个到期月开始看。 */
    if (!(r.dte >= 1)) continue;
    let g = byDte.get(r.dte);
    if (!g) { g = { c: [], p: [] }; byDte.set(r.dte, g); }
    (r.side === 'C' ? g.c : g.p).push(r);
  }
  const res = [];
  for (const [dte, g] of byDte) {
    const pm = new Map();
    for (const x of g.p) pm.set(x.k, x);
    /* 平价校验要看的是「同一行权价上 C 和 P 是不是同一时刻、同一口径的价」，
       而这个判据本身有量纲问题：C − P − (S − K) 在同一条链上必然同值，它等于
       「合成远期 − 现货」，也就是这张表要报的基差。拿 0 当锚就是用基差去检验
       基差，容差还得比基差小，永远自相矛盾。
       2026-11-25 收盘实测：近月 dev 依次是 510050 −0.9%、510300 −1.4%、
       510500 −1.6%、588000 −1.2%、588080 −0.9%——全是真实基差，按 0 锚
       的容差（近月 ≈1%）把它们连同平值那三档一起判掉，atmWindow 只能退到
       深度实值档：七只 ETF 的「近月」因此落在比现价高 27%~74% 的行权价上，
       510500 只剩一档 K=10.31（现货 5.92）。数是有，全是编的。
       这也正是 11-20 链 A 报 +0.104、链 B 报 −0.135 的原因：链 B 没有这道
       校验，用的是真平值档。
       所以锚改成链内中位数——错配一档会让该档 dev 整整跳出一个档距，偏离
       中位数「半个档距以上」才判掉；真基差是整条链共有的，被中位数吸收。 */
    const cand = [];
    for (const x of g.c) {
      const p = pm.get(x.k);
      if (!p) continue;
      cand.push({ k: x.k, c: x.px, p: p.px, d: (x.px - p.px) - (S - x.k) });
    }
    if (!cand.length) continue;
    const anchor = median(cand.map((r) => r.d));
    const ks = [...new Set(cand.map((r) => r.k))].sort((a, b) => a - b);
    const gaps = [];
    for (let i = 1; i < ks.length; i++) gaps.push(ks[i] - ks[i - 1]);
    /* 容差用「平值附近的档距」而不是整条链的中位档距。远月的行权价阶梯往往比近月粗
       （159901 近月 0.05 一档、链上多数是 0.10），拿整条链的中位数当尺子会让容差
       正好等于一个平值档距，错配一档的偏差恰好落在边界上被判为"通过"——校验看着有，
       实际漏了。取两者较小值，保证容差 ≤ 半个平值档距。 */
    const atmK = ks.slice().sort((a, b) => Math.abs(a - S) - Math.abs(b - S)).slice(0, 2);
    const atmStep = atmK.length === 2 ? Math.abs(atmK[0] - atmK[1]) : 0;
    const chainStep = gaps.length ? median(gaps) : 0;
    const step = atmStep > 0 ? Math.min(chainStep || atmStep, atmStep) : chainStep;
    // 一条链只有一个行权价时两种档距都拿不到，退回现货的 2%
    const band = step > 0 ? step / 2 : S * 0.02;
    const pairs = [];
    for (const r of cand) {
      if (Math.abs(r.d - anchor) > band) continue;
      pairs.push({ k: r.k, c: r.c, p: r.p });
    }
    if (!pairs.length) continue;
    const near = atmWindow(pairs, S);
    if (!near.length) continue;
    const syn = median(near.map((x) => x.k + x.c - x.p));
    const volC = g.c.reduce((s, x) => s + x.vol, 0);
    const volP = g.p.reduce((s, x) => s + x.vol, 0);
    const basis = syn - S;
    const bp = basis / S * 100;
    const exp = new Date(Date.now() + 8 * 3600e3 + dte * 86400e3).toISOString().slice(0, 10);
    // 远月的成交量常年个位数，量比会算出 0.07 这种没意义的数；没量就退回持仓量比
    const oiC = g.c.reduce((s, x) => s + x.oi, 0);
    const oiP = g.p.reduce((s, x) => s + x.oi, 0);
    res.push({
      dte, exp,
      syn: +syn.toFixed(4), basis: +basis.toFixed(4), bp: +bp.toFixed(3),
      ann: dte >= 3 ? +(bp * 365 / dte).toFixed(2) : null,
      atm: near[0].k, n: near.length,
      pcr: volC > 0 ? +(volP / volC).toFixed(2) : (oiC > 0 ? +(oiP / oiC).toFixed(2) : null),
    });
  }
  res.sort((a, b) => a.dte - b.dte);
  return res;
}

/** ETF 期权合成基差：清单走东财（缓存 6 小时），价格走新浪。
 *
 *  为什么换源（2026-11-10）：东财对 Cloudflare 出口的期权链只回 f18（昨收），
 *  f2（最新价）49 条全是 '-'，现货接口的 f2 却正常——于是整张卡只能按昨收算，
 *  凌晨拿到的 f18 还会比最新交易日早一天。新浪 CON_OP 快照同一出口实测 200、
 *  有最新价、一批能带 100 个合约，还直接给到期日和剩余自然日（省得自己推第三个周五）。
 *  新浪整批不通时退回老链路（serveFutOptEm），那边只有昨收但至少自洽。 */
async function serveFutOpt(url, env, ctx) {
  const g = url.searchParams.get('g') === 'rest' ? 'rest' : 'main';
  const ttl = g === 'rest' ? 300 : 120;
  const DBG = url.searchParams.get('dbg') === '1';
  const cache = DBG ? null : await getCache();
  const key = new Request('https://etf.internal/futopt/v2/' + g, { method: 'GET' });
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return hit;
    } catch (e) { /* 缓存读失败回源 */ }
  }

  const list = ETF_OPT[g];
  const diag = {};
  const partial = [];

  const spotP = fetchEtfSpot(list.map((x) => x[0])).catch((e) => {
    diag.spot = String((e && e.message) || e);
    return null;
  });
  const listP = Promise.all(list.map(([sid, code]) => fetchOptList(sid).catch((e) => {
    (diag[code] = diag[code] || []).push('清单 ' + String((e && e.message) || e));
    return null;
  })));
  const lastP = loadFutLast(env).catch(() => null);
  const [spot, lists, lastSnap] = await Promise.all([spotP, listP, lastP]);
  // Δ 基准（上一交易日各标的的合成基差率），三处共用同一份取法
  const optB = optBaseFromLast(lastSnap, futDataDate(lastSnap));

  const codes = [];
  for (const l of lists) if (l) for (const x of l) codes.push(x.code);
  let quotes = new Map();
  if (codes.length) {
    try {
      quotes = await fetchSinaOpts(codes);
    } catch (e) {
      diag.quotes = String((e && e.message) || e);
    }
  }

  // 新浪那边一个价都没拿到（整批 4xx/超时），退老链路；东财好歹给昨收
  if (!quotes.size) {
    const r2 = await serveFutOptEm(url, env, ctx);
    /* 降级原因必须能被看见。原来 diag 跟着函数 return 一起丢了，页面只显示
       src=em，既不知道是新浪 403、超时，还是合约清单本身没拿到——排查时全靠猜。
       ?dbg=1 时把新浪这一侧的原始诊断并进去。 */
    if (DBG) {
      try {
        const j = await r2.clone().json();
        j.fallback = 'sina-quotes-empty';
        j.diagSina = diag;
        return json(j, ttl);
      } catch (e) { /* 不是 json 就原样返回 */ }
    }
    return r2;
  }

  if (!spot) partial.push('spot');
  const items = [];
  let td = '';
  for (let i = 0; i < list.length; i++) {
    const [, code, name] = list[i];
    const l = lists[i];
    const s = spot && spot[code];
    if (!l || !l.length || !s) {
      partial.push(code);
      if (!diag[code]) diag[code] = [l ? l.length + ' 个合约' : '清单失败', s ? '现货 ok' : '现货缺'];
      continue;
    }
    const rows = [];
    for (const x of l) {
      const q = quotes.get(x.code);
      if (!q || !(q.px > 0)) continue;
      rows.push({ k: q.k, px: q.px, dte: q.dte, vol: q.vol, oi: q.oi, side: q.side });
    }
    const months = calcEtfMonths(rows, s.p);
    if (!months.length) {
      partial.push(code);
      diag[code] = ['报价 ' + rows.length + '/' + l.length + '，配不出月份'];
      continue;
    }
    /* Δ基差率：拿「第 i 档」对「上一交易日第 i 档」。 */
    applyEtfBpc(months, code, optB);
    if (!td && s.d) td = s.d;
    items.push({ c: code, n: name, S: s.p, chg: s.chg, months, on: 'live' });
  }

  const out = { ok: true, g, ts: Date.now(), items, partial, td, src: 'sina' };
  out.optBaseTd = optB.baseTd;
  out.mode = !items.length ? 'none' : 'live';
  if (DBG || partial.length) out.diag = diag;
  const res = json(out, ttl);
  if (cache && ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(cache.put(key, res.clone()).catch(() => {}));
  }
  return res;
}

async function serveFutOptEm(url, env, ctx) {
  const g = url.searchParams.get('g') === 'rest' ? 'rest' : 'main';
  const ttl = g === 'rest' ? 300 : 120;
  // ?dbg=1：把每条期权链的失败原因带回来。东财对 Cloudflare 出口和家宽出口
  // 的态度可能不一样，沙箱里复现不了线上，只能让接口自己说哪里断了
  const DBG = url.searchParams.get('dbg') === '1';
  const cache = DBG ? null : await getCache();
  const key = new Request('https://etf.internal/futopt/v1/' + g, { method: 'GET' });
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return hit;
    } catch (e) { /* 缓存读失败回源 */ }
  }

  const list = ETF_OPT[g];
  const diag = {};
  const grab = (sid, code, spt) => fetchOptChain(sid, spt).catch((e) => {
    (diag[code] = diag[code] || []).push('spt' + spt + ' ' + String((e && e.message) || e));
    return null;
  });
  // 分两批发：4 个标的的购 + 现货 = 5 个并发，回完再发 4 个沽。
  // 9 个一起发会撞 Cloudflare 对同 host 的连接数上限，后面的排队，
  // 单个请求的墙钟时间被顶到 5 秒以上（探针里 8 个并发最快那条也要 2.7s）
  const spotP = fetchEtfSpotAny(list.map((x) => x[0])).catch((e) => {
    diag.spot = String((e && e.message) || e);
    return null;
  });
  const [spot, calls, emLastSnap] = await Promise.all([
    spotP,
    Promise.all(list.map(([sid, code]) => grab(sid, code, 9))),
    loadFutLast(env).catch(() => null),
  ]);
  const puts = await Promise.all(list.map(([sid, code]) => grab(sid, code, 10)));
  const optBEm = optBaseFromLast(emLastSnap, futDataDate(emLastSnap));
  const chains = list.map(([, code], i) => ({ code, c: calls[i], p: puts[i] }));

  const partial = [];
  if (!spot) partial.push('spot');

  const items = [];
  for (const { code, c, p } of chains) {
    const s = spot && spot[code];
    if (!c || !p || !s) {
      partial.push(code);
      if (!diag[code]) diag[code] = [c ? 'call ' + c.length + ' 行' : 'call 失败',
        p ? 'put ' + p.length + ' 行' : 'put 失败', s ? 'spot ok' : 'spot missing'];
      continue;
    }
    // 整只用哪一套价：购和沽都过半有最新价才用最新价，否则（典型情况是东财对
    // 境外出口只给昨收）两册一起退到昨收。一边实时一边昨收，合成期货会凭空
    // 低/高出一个当日涨跌幅，看着像深度贴水，其实是数据错位。
    const n2c = c.filter((x) => x.p2 > 0).length;
    const n2p = p.filter((x) => x.p2 > 0).length;
    const useLive = n2c >= c.length * 0.5 && n2p >= p.length * 0.5;
    const S = useLive ? s.p : s.p0;
    if (!(S > 0)) { partial.push(code); diag[code] = ['现价与昨收都缺']; continue; }
    const rows = [];
    for (const x of c) {
      const px = useLive ? (x.p2 || x.p18) : x.p18;
      if (px > 0) rows.push({ k: x.k, px, dte: x.dte, vol: x.vol, oi: x.oi, side: 'C' });
    }
    for (const x of p) {
      const px = useLive ? (x.p2 || x.p18) : x.p18;
      if (px > 0) rows.push({ k: x.k, px, dte: x.dte, vol: x.vol, oi: x.oi, side: 'P' });
    }
    const months = calcEtfMonths(rows, S);
    if (!months.length) {
      partial.push(code);
      diag[code] = ['rows ' + rows.length + ' 配不出月份'];
      continue;
    }
    applyEtfBpc(months, code, optBEm);
    const name = (list.find((x) => x[1] === code) || [])[2] || code;
    items.push({ c: code, n: name, S, chg: useLive ? s.chg : 0, months, on: useLive ? 'live' : 'prev' });
  }

  const out = { ok: true, g, ts: Date.now(), items, partial, src: 'em' };
  out.optBaseTd = optBEm.baseTd;
  // live = 期权用当日最新价；prev = 只能拿到昨收，整块按昨收算；
  // none = 连昨收都不自洽（平价校验全挂），这时候不显示比显示错数好
  out.mode = !items.length ? 'none' : (items.some((x) => x.on === 'live') ? 'live' : 'prev');
  // 有标的没配对出来时把原因一并带上：这种时候最需要知道是「东财不通」还是
  // 「配不出月份」，而线上又没法 attach 调试器
  if (DBG || partial.length) out.diag = diag;
  const res = json(out, ttl);
  if (cache && ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(cache.put(key, res.clone()).catch(() => {}));
  }
  return res;
}

/** 东财期权链探针：一次性把几种地址/参数都试一遍，回状态码、耗时、字节数、
 *  以及 data.diff 的长度。2026-11-10 线上 g=main/g=rest 全空、现货接口却正常，
 *  沙箱里又复现不了（本地同样的 URL 能拿到 200 多档），只能让 Worker 自己逐个试。
 *  /api/optprobe?secid=1.510050 */
const EM_UT = 'bd1d9ddb04089700cf9c27f6f7426281';
const EM_FIELDS = 'f2,f5,f12,f14,f18,f108,f152,f161,f162';

async function serveOptProbe(url) {
  const secid = (url.searchParams.get('secid') || '1.510050').replace(/[^\d.]/g, '');
  const q = (host, extra) => 'https://' + host + '/api/qt/slist/get?spt=9&fltt=2&invt=2'
    + '&fields=' + EM_FIELDS + '&secid=' + secid + '&pn=1&pz=200&np=1&fid=f3' + (extra || '');
  const cases = [
    ['slist', q('push2.eastmoney.com')],
    ['slist+ts', q('push2.eastmoney.com', '&_=' + Date.now())],
    ['no-np', q('push2.eastmoney.com').replace('&np=1', '')],
    ['delay', q('push2delay.eastmoney.com', '&ut=' + EM_UT)],
    ['ut', q('push2.eastmoney.com', '&ut=' + EM_UT)],
    ['ulist-spot', 'https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&secids=' + secid + '&fields=f2,f3,f12,f14'],
    // 备选源：新浪的期权快照。东财对境外出口只给昨收，新浪如果给最新价就直接换
    ['sina-batch', 'https://hq.sinajs.cn/list=CON_OP_10012442,CON_OP_10012444,CON_OP_10011430', 'sina'],
    ['sina-etf', 'https://hq.sinajs.cn/list=s_sh510050', 'sina'],
  ];
  const one = async ([n, u, kind]) => {
    const t0 = Date.now();
    try {
      const r = await fetch(u, {
        headers: {
          'User-Agent': UA,
          Referer: kind === 'sina' ? 'https://stock.finance.sina.com.cn/' : 'https://quote.eastmoney.com/',
        },
        signal: AbortSignal.timeout(9000),
      });
      // 新浪是 GBK，Workers 的 TextDecoder 只有 utf-8。中文字节会变成替换字符，
      // 但我们只取价格/行权价/到期日这些 ASCII 字段，按逗号切分的下标不变
      const txt = await r.text();
      if (kind === 'sina') {
        const lines = txt.split('\n').filter((x) => x.indexOf('hq_str_') >= 0);
        const nonEmpty = lines.filter((x) => !/=""\s*;?\s*$/.test(x.trim()));
        const f = nonEmpty.length ? nonEmpty[0].split('"')[1].split(',') : [];
        return {
          n, s: r.status, ms: Date.now() - t0, bytes: txt.length,
          lines: lines.length, nonEmpty: nonEmpty.length,
          sample: f.length ? { px: f[1], k: f[7], side: f[45], exp: f[46], dte: f[47], oi: f[41], flds: f.length } : null,
        };
      }
      let diff = null, rc = null, sample = null, numF2 = 0, numF18 = 0;
      try {
        const j = JSON.parse(txt);
        rc = j && j.rc;
        const d = j && j.data;
        const arr = d && (Array.isArray(d.diff) ? d.diff
          : (d.diff && typeof d.diff === 'object' ? Object.values(d.diff) : []));
        if (arr.length) {
          diff = arr.length;
          // 关键统计：最新价有几个能当数字用、昨收有几个能当数字用。
          // 全是 '-' 的话就是「接口给了结构但不给价」，得换字段兜底
          for (const x of arr) {
            if (+x.f2 > 0) numF2++;
            if (+x.f18 > 0) numF18++;
          }
          const f = arr[0] || {};
          sample = { f12: f.f12, f2: f.f2, f18: f.f18, f161: f.f161, f162: f.f162 };
        }
      } catch (e) { /* 不是 JSON */ }
      return { n, s: r.status, ms: Date.now() - t0, bytes: txt.length, rc, diff, numF2, numF18, sample };
    } catch (e) {
      return { n, s: 0, ms: Date.now() - t0, err: String((e && e.message) || e) };
    }
  };
  const list = await Promise.all(cases.map(one));
  const best = list.reduce((a, x) => Math.max(a, x.numF2 || 0, x.numF18 || 0, x.nonEmpty || 0), 0);
  return json({
    ok: true, secid, best, total: list.length,
    hint: best ? '有 ' + best + ' 条能拿到价' : '所有变体都只有结构没有价，得换数据源',
    list,
  }, 15);
}

/** 250 天基线：原样透传 Actions 生成的 fut_daily.json。
 *  Worker 这边一个字段都不重算——历史序列一旦两边各算一遍，迟早会不一致。
 *
 *  eh 是 ETF 期权那段单独的历史（etfopt_hist.json），一起捎回去：前端只有在
 *  切到 ETF 组时才用它，多 1KB 换掉一次额外往返。它是「用今天仍在市的合约
 *  倒推」出来的，和中金所那份 XML 不是一回事，所以单独放一个字段，不混进 opt。
 *  口径从「隔季」改成「真近月」时（v:2）缓存键必须跟着升，否则 30 分钟内
 *  还会把旧口径那份发给新前端——旧文件里的 near 装的是远月。 */
async function serveFutHist(env) {
  const cache = await getCache();
  const key = new Request('https://etf.internal/futhist/v3', { method: 'GET' });
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return hit;
    } catch (e) { /* 缓存读失败回源 */ }
  }
  let out;
  try {
    const [a, b] = await Promise.all([
      readAsset(env, 'fut_daily.json'),
      readAsset(env, 'etfopt_hist.json').catch(() => null),
    ]);
    if (!a) out = { ok: false, error: 'hist_not_ready', ts: Date.now() };
    else {
      const j = JSON.parse(await a.text());
      let eh = null;
      if (b) { try { eh = JSON.parse(await b.text()); } catch (e) { eh = null; } }
      out = { ...j, ok: true, eh, ts: Date.now() };
    }
  } catch (e) {
    out = { ok: false, error: 'hist_read_failed', msg: String((e && e.message) || e), ts: Date.now() };
  }
  const res = json(out, out.ok ? 1800 : 60);
  if (cache && out.ok) {
    try { await cache.put(key, res.clone()); } catch (e) { /* 写缓存失败不影响返回 */ }
  }
  return res;
}

/* ---------------------------------------------------------------- 恐贪指数
 * 7 个分项各取「近 250 个交易日滚动分位」后等权平均，越高越贪婪：
 *   涨跌宽度 / 封板率 / 昨涨停池承接 / 昨跌停池承接 / 量能比 / 基差 / 期权 PCR
 *
 * 基差分项为什么是「变化」不是「水平」：基差水平被分红除权季（5–8 月贴水
 * 系统性加深）、交割周年化锯齿、中性策略规模这些慢周期主导。原型用水平
 * 分位时 156 个有效日里 37% 落在 <20、只有 4% 在 >80，5–6 月月均只有 14–16
 * 分——那是季节，不是恐慌。改成 30 天恒定到期年化的 1 日变化分位后，五档
 * 占比 20/23/19/19/19%，极值仍在。水平值只在前端卡片展示，不进分。
 *
 * 为什么是 1 日不是 5 日：其余 6 项都是当日快照，5 日窗口在拐点日会明显滞后
 * （12-23 单日贴水走阔 0.58pct、1 日分位 40，但 5 日分位 71——5 日前 12-16
 * 的深贴水顶着的）。日变化均值回复强（lag-1 自相关 −0.39），分位摆动更大，
 * 换来的是「今天的数就说今天的事」。
 *
 * 本接口只回「静态历史」：每日分项分位、合成分、算分位用的原始序列。
 * 盘中今天的原始值由前端从 /api/mkt、/api/senti、/api/fut 已有的响应里取
 * （这三个接口页面本来就在轮询，不再多打一次上游），用同一套 rank 规则算。
 * 原始值序列和当日值必须同口径，混了就出系统偏差——2026-12-23 试算过。
 */
function fearAvg(a) {
  let s = 0, c = 0;
  for (let i = 0; i < a.length; i++) { const x = a[i]; if (x != null && isFinite(x)) { s += x; c++; } }
  return c ? s / c : null;
}
/** arr[i] 在 arr[0..i] 最近 250 个有效值里的分位（0–100）。样本 <60 不出分。 */
function fearRankAt(arr, i) {
  const v = arr[i];
  if (v == null || !isFinite(v)) return null;
  let c = 0, m = 0;
  for (let j = i; j >= 0 && m < 250; j--) {
    const x = arr[j];
    if (x == null || !isFinite(x)) continue;
    m++;
    if (x <= v) c++;
  }
  if (m < 60) return null;
  return +(c / m * 100).toFixed(1);
}
/** 成交额分时进度：把 09:30–15:00 每个交易分钟的累计占比按日平均。
 *  用 /api/mkt 的分钟累计回溯（mkt_intra.json，4 天）算，而不是线性 240 分钟：
 *  早盘和尾盘量集中，11:30 实际已走完全天的 ~63%，线性只有 50%——用线性折算
 *  量能比分位会系统性偏高。午休时段停在 11:30 的值。 */
function fearProg(intra) {
  if (!intra || !Array.isArray(intra.days) || !intra.days.length) return null;
  const acc = new Map();
  let days = 0;
  for (const g of intra.days) {
    if (!g || !Array.isArray(g.at) || !Array.isArray(g.a) || !g.a.length) continue;
    const fin = g.a[g.a.length - 1];
    if (!(fin > 0)) continue;
    days++;
    for (let k = 0; k < g.at.length; k++) {
      const x = g.a[k];
      if (x == null) continue;
      const at = g.at[k], mm = Math.floor(at / 100) * 60 + (at % 100);
      if (mm < 570 || mm > 900) continue;
      let e = acc.get(mm);
      if (!e) { e = [0, 0]; acc.set(mm, e); }
      e[0] += x / fin; e[1]++;
    }
  }
  if (!days) return null;
  const out = [];
  let last = 0;
  for (let mm = 570; mm <= 900; mm++) {
    const e = acc.get(mm);
    let v = e ? e[0] / e[1] : last;
    if (v < last) v = last;        // 多日平均后偶尔有 0.1% 的回退，单调化
    if (v > 1) v = 1;
    if (mm === 570) v = 0;
    last = v;
    out.push(+v.toFixed(4));
  }
  out[out.length - 1] = 1;
  return out;
}

async function serveFear(env) {
  const cache = await getCache();
  const key = new Request('https://etf.internal/fear/v2', { method: 'GET' });
  if (cache) {
    try { const hit = await cache.match(key); if (hit) return hit; } catch (e) { /* 缓存读失败回源 */ }
  }
  let out;
  try {
    const [am, as, af, ai] = await Promise.all([
      readAsset(env, 'mkt_hist.json'),
      readAsset(env, 'senti_hist.json'),
      readAsset(env, 'fut_daily.json'),
      readAsset(env, 'mkt_intra.json').catch(() => null),
    ]);
    if (!am || !as || !af) throw new Error('hist_not_ready');
    const mkt = JSON.parse(await am.text());
    const sn = JSON.parse(await as.text());
    const fut = JSON.parse(await af.text());
    let intra = null;
    if (ai) { try { intra = JSON.parse(await ai.text()); } catch (e) { intra = null; } }
    const d = mkt.d || [];
    const n = d.length;
    if (n < 60 || !(mkt.a && mkt.a.length === n)) throw new Error('mkt_hist 结构不完整');
    if (!Array.isArray(sn.d) || sn.d.length !== n || sn.d[n - 1] !== d[n - 1]) {
      throw new Error('senti_hist 与 mkt_hist 日期不对齐（' + (sn.d && sn.d[sn.d.length - 1]) + ' / ' + d[n - 1] + '）');
    }
    if (!Array.isArray(fut.d) || fut.d.length !== n || fut.d[n - 1] !== d[n - 1]) {
      throw new Error('fut_daily 与 mkt_hist 日期不对齐（' + (fut.d && fut.d[fut.d.length - 1]) + ' / ' + d[n - 1] + '）');
    }
    const br = new Array(n).fill(null), sl = new Array(n).fill(null);
    const rRed = new Array(n).fill(null), rBig = new Array(n).fill(null);
    const stStill = new Array(n).fill(null), amtR = new Array(n).fill(null);
    const pcrR = new Array(n).fill(null), c30 = new Array(n).fill(null), b1 = new Array(n).fill(null);
    for (let i = 0; i < n; i++) {
      const u = mkt.u[i], w = mkt.w[i];
      if (u != null && w != null && u + w > 0) br[i] = u / (u + w);
      if (sn.zt[i] != null && sn.touch[i] > 0) sl[i] = sn.zt[i] / sn.touch[i];
      if (sn.red[i] != null) rRed[i] = sn.red[i] / 1000;
      if (sn.big[i] != null) rBig[i] = sn.big[i] / 1000;
      /* 昨日跌停池样本 <10 只时，一只继续跌停就是 10%+，噪声能左右分位——与
         /api/senti 的状态判定同一门槛，不足就不入序列。 */
      if (sn.ydtN[i] != null && sn.ydtN[i] >= 10 && sn.ydtStill[i] != null) stStill[i] = sn.ydtStill[i] / 1000;
      if (i >= 20) {
        let s = 0, c = 0;
        for (let j = i - 20; j < i; j++) {
          const x = mkt.a[j];
          if (x != null && x > 0) { s += x; c++; }
        }
        if (c === 20 && mkt.a[i] > 0) amtR[i] = mkt.a[i] / (s / 20);
      }
      const pc = [];
      /* 期指 4 个与期权 3 个先各自取均值、再 1:1 平均——两侧样本数不同
         （4 vs 3），直接混在一起等权会让每个期权品种多占 1/21 的权重，
         和原型试算的口径对不上（12-22 能差出 0.1 个百分点）。 */
      let fsum = 0, fcnt = 0, osum = 0, ocnt = 0;
      for (const p of ['IO', 'MO', 'HO']) {
        const o = fut.opt && fut.opt[p];
        if (o && o.pcr && o.pcr[i] != null) pc.push(o.pcr[i]);
        if (o && o.cmp && o.cmp[i] != null) { osum += o.cmp[i]; ocnt++; }
      }
      for (const p of ['IF', 'IC', 'IH', 'IM']) {
        const f = fut.fut && fut.fut[p];
        if (f && f.cmp && f.cmp[i] != null) { fsum += f.cmp[i]; fcnt++; }
      }
      if (pc.length >= 2) pcrR[i] = fearAvg(pc);
      /* 30 天恒定到期年化：4 个期指 + 3 个股指期权，两侧各取均值后 1:1，
         cmp 是 30 天插值后的基差率（%），×365/30 即年化。 */
      if (fcnt >= 3 && ocnt >= 2) c30[i] = ((fsum / fcnt) + (osum / ocnt)) * 365 / 60;
    }
    for (let i = 1; i < n; i++) {
      if (c30[i] != null && c30[i - 1] != null) b1[i] = c30[i] - c30[i - 1];
    }
    const comp = { br: [], seal: [], prem: [], still: [], amt: [], pcr: [], basis: [] };
    const tot = new Array(n).fill(null);
    const KEYS = ['br', 'seal', 'prem', 'still', 'amt', 'pcr', 'basis'];
    for (let i = 0; i < n; i++) {
      comp.br[i] = fearRankAt(br, i);
      comp.seal[i] = fearRankAt(sl, i);
      const pr = fearRankAt(rRed, i), pb = fearRankAt(rBig, i);
      comp.prem[i] = (pr == null || pb == null) ? null : +((pr + 100 - pb) / 2).toFixed(1);
      const ps = fearRankAt(stStill, i);
      comp.still[i] = ps == null ? null : +(100 - ps).toFixed(1);
      comp.amt[i] = fearRankAt(amtR, i);
      const pp = fearRankAt(pcrR, i);
      comp.pcr[i] = pp == null ? null : +(100 - pp).toFixed(1);
      comp.basis[i] = fearRankAt(b1, i);
      const vs = [];
      for (const k of KEYS) if (comp[k][i] != null) vs.push(comp[k][i]);
      tot[i] = vs.length ? +(vs.reduce((s, x) => s + x, 0) / vs.length).toFixed(1) : null;
    }
    const valid = tot.filter((x) => x != null).length;
    let first = '';
    for (let i = 0; i < n; i++) if (tot[i] != null) { first = d[i]; break; }
    out = {
      ok: true,
      d,
      comp, tot,
      raw: {
        br: br.map((x) => x == null ? null : +x.toFixed(4)),
        seal: sl.map((x) => x == null ? null : +x.toFixed(4)),
        rRed: rRed.map((x) => x == null ? null : +x.toFixed(4)),
        rBig: rBig.map((x) => x == null ? null : +x.toFixed(4)),
        still: stStill.map((x) => x == null ? null : +x.toFixed(4)),
        amt: amtR.map((x) => x == null ? null : +x.toFixed(4)),
        pcr: pcrR.map((x) => x == null ? null : +x.toFixed(4)),
        c30: c30.map((x) => x == null ? null : +x.toFixed(3)),
        b1: b1.map((x) => x == null ? null : +x.toFixed(3)),
        a: mkt.a,
      },
      prog: fearProg(intra),
      meta: { n, last: d[n - 1], valid, first, ts: Date.now() },
    };
  } catch (e) {
    out = { ok: false, error: 'fear_hist_failed', msg: String((e && e.message) || e), ts: Date.now() };
  }
  const res = json(out, out.ok ? 1800 : 60);
  if (cache && out.ok) {
    try { await cache.put(key, res.clone()); } catch (e) { /* 写缓存失败不影响返回 */ }
  }
  return res;
}

// ---------------------------------------------------------------- 市场日报
// 日报 JSON 沉淀在仓库 reports/（WorkBuddy 15:10 写完文字后由 publish_report.py
// 推回 main）。Worker 只做透传：无 date 返回 index.json，带 date 返回当日 JSON。
// 不内嵌：一年 250 份 × 20KB 会把 worker.js 撑大 5MB，而 raw 一次 + 边缘缓存
// 和 HIST_BASE 读 data 分支是同一套路。
const REPORT_BASE_DEFAULT = 'https://raw.githubusercontent.com/iniestao/etf-board/main/reports';

async function reportText(env, key) {
  const base = String((env && env.REPORT_BASE) || REPORT_BASE_DEFAULT).replace(/\/+$/, '');
  const r = await fetch(base + '/' + key, {
    headers: { 'User-Agent': 'etf-board-worker' },
    signal: AbortSignal.timeout(5000),
    cf: { cacheTtl: 300, cacheEverything: true },
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('上游 HTTP ' + r.status);
  return await r.text();
}

async function serveReport(url, env) {
  const d = (url.searchParams.get('date') || url.searchParams.get('d') || '').trim();
  try {
    if (!d) {
      const t = await reportText(env, 'index.json');
      if (t === null) return json({ ok: false, error: '还没有日报' });
      const j = JSON.parse(t);
      return json({ ok: true, updated: j.updated, latest: j.latest,
        dates: j.dates || [], missing_text: j.missing_text || [] });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return json({ ok: false, error: 'date 需为 YYYY-MM-DD' });
    const t = await reportText(env, d + '.json');
    if (t === null) return json({ ok: false, error: '没有这一天的日报：' + d });
    const j = JSON.parse(t);
    return json({ ok: true, ...j });
  } catch (e) {
    return json({ ok: false, error: '日报读取失败：' + String((e && e.message) || e) });
  }
}

// ---------------------------------------------------------------- 路由
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json; charset=utf-8',
};

function json(o, maxAge = 0) {
  const h = { ...CORS };
  if (maxAge) h['Cache-Control'] = 'public, max-age=' + maxAge;
  return new Response(JSON.stringify(o), { headers: h });
}

// 页面 HTML 是模块级常量，部署时内容就固定了。
// 用内容哈希当 ETag：改版后哈希变、浏览器自然拿到新页面；
// 没改就是 304，省掉每次 60KB 的重复下载。
// 惰性求值：build.mjs 打包后 index.js 排在 page.js 前面，
// 顶层直接引用 HTML 会撞上 TDZ（Cannot access 'HTML' before initialization）。
function djb2(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
let _etag = null;
function htmlEtag() {
  if (_etag === null) _etag = '"' + djb2(HTML) + '"';
  return _etag;
}

// 沙箱版（server/app.mjs）用它做「没有 Cron 时的等价物」，和 Worker 的
// scheduled 走的是同一个函数，不各写一份
export { warmRound };

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname;
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });

    // 门禁先行：没通过口令的人，下面所有分支都到不了
    const gate = await gateCheck(request, env, url);
    if (gate) return gate;

    // /research、/help、/report 与首页共用同一个 HTML：前端按 pathname 决定是整页因子面板
    // 还是盯盘首页。一份模板，样式和渲染代码不会两边走偏。
    if (p === '/' || p === '/index.html'
        || p === '/research' || p === '/research/' || p === '/r' || p === '/r/'
        || p === '/help' || p === '/help/' || p === '/h' || p === '/h/'
        || p === '/report' || p === '/report/' || p === '/rp' || p === '/rp/') {
      const etag = htmlEtag();
      if (request.headers.get('If-None-Match') === etag) {
        return new Response(null, { status: 304, headers: { ETag: etag, Vary: 'Cookie', 'Cache-Control': 'private, no-cache' } });
      }
      return new Response(HTML, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          // private + Vary:Cookie —— 防止任何中间缓存把「已登录才有的页面」
          // 回放给没登录的人，把门禁绕过去
          'Cache-Control': 'private, no-cache, must-revalidate',
          Vary: 'Cookie',
          ETag: etag,
          'X-Robots-Tag': 'noindex, nofollow, noarchive',
        },
      });
    }

    if (p === '/api/hist') {
      const code = (url.searchParams.get('code') || '').trim();
      if (!/^\d{6}$/.test(code)) return json({ ok: false, error: 'code 需为 6 位数字' });
      return serveHist(code, env, ctx);
    }

    /* 个股日线。和 /api/hist 分成两个接口不是洁癖：那边校验 6 位数字、
       缓存键 hist-v1/<code>，个股带 sh/hk/gb_ 前缀会既过不了校验、又和 ETF
       撞同一个键——撞了之后 600519 的图会画出 ETF 的走势，还查不出原因。 */
    if (p === '/api/stkhist') {
      return serveStkHist((url.searchParams.get('code') || '').trim(), env, ctx);
    }

    if (p === '/api/stkpatch') {
      return serveStkPatch(
        (url.searchParams.get('code') || '').trim(),
        (url.searchParams.get('from') || '').replace(/\D/g, '').slice(0, 8),
        env, ctx,
      );
    }

    if (p === '/api/watch') {
      if (request.method !== 'GET' && request.method !== 'POST') {
        return json({ ok: false, error: '只支持 GET/POST' });
      }
      return serveWatch(request, env);
    }

    if (p === '/api/research') {
      return serveResearch(env);
    }

    if (p === '/api/etfbase') {
      return serveEtfBase(env);
    }

    if (p === '/api/idxpe') {
      // 指数 PE 分位：不带 code 是汇总表，带 code 是单指数曲线
      return serveIdxPe(env, url);
    }

    if (p === '/api/events') {
      return serveEvents(env, ctx);
    }

    if (p === '/api/report') {
      return serveReport(url, env);
    }

    if (p === '/api/status') {
      return serveStatus(env);
    }

    if (p === '/api/futprobe') {
      // 第 1 步：确认 Cloudflare 出口能不能连中金所（只有 http 明文源）
      return serveFutProbe(url);
    }

    if (p === '/api/optprobe') {
      // 东财期权链逐个变体试探：线上拿不到 diff 时的定位工具
      return serveOptProbe(url);
    }

    if (p === '/api/fut') {
      // 期指基差 + 期权合成期货基差 + 前 20 会员多空（后者来自收盘日档）
      return serveFut(env, ctx);
    }

    if (p === '/api/futopt') {
      // 沪深 ETF 期权合成期货基差：g=main 4 个主标的 / g=rest 4 个冷门的
      return serveFutOpt(url, env, ctx);
    }

    if (p === '/api/futhist') {
      // 250 天基差基线（Actions 每天收盘后生成，data 分支静态文件）
      return serveFutHist(env);
    }

    if (p === '/api/fear') {
      // 恐贪指数：只回 250 天静态分项分位与原始序列，盘中值由前端用已有接口拼
      return serveFear(env);
    }

    if (p === '/api/all') {
      // 三层：边缘缓存 → KV 最近一次成功 → 现场拉（只在前两者都没有时才等上游）
      return serveAll(env, ctx);
    }

    if (p === '/api/overnight') {
      // 盘前卡：美股收盘 + 外盘期货 + 亚太指数。赛道→ETF 映射在前端用 IDX_GROUPS 做
      return serveOvernight(env, ctx);
    }

    if (p === '/api/bond') {
      // 十年美债收益率（隔夜卡用；单位 %，变动 bp）
      return serveBond(env, ctx);
    }

    if (p === '/api/ovprobe') {
      // 分时/K 线源排障：哪个域能出图、哪只真没分时、代码到底叫什么
      return serveOvProbe(url);
    }

    if (p === '/api/shares') {
      // 份额变化：last / ix / 单只三档，纯透传
      return serveShares(url, env, ctx);
    }

    if (p === '/api/mkt') {
      // 全 A 个股口径的集中度 / 宽度：盘中现算，收盘后读回算好的日档
      return serveMkt(env, ctx, url);
    }

    if (p === '/api/senti') {
      // 短线情绪：A 类直接看、B 类看绝对值、C 类强制与历史同刻对标
      return serveSenti(env, ctx, url);
    }

    if (p === '/api/senti/curve') {
      // 当日曾触板曲线：慢（两次 push2ex），所以独立于 /api/senti
      return serveSentiCurve(env, ctx, url);
    }

    if (p === '/api/ind') {
      // 某个三级行业的成分股 + 当日涨跌成交额（卡片上点行业名时用）
      const q = (url.searchParams.get('n') || url.searchParams.get('i') || '').trim();
      if (!q) return json({ ok: false, code: 'NO_ARG', error: '缺少 n（行业名）或 i（下标）' });
      return serveInd(q, ctx);
    }

    if (p === '/api/mktprobe') {
      // 盘中那条链的诊断口：?t=raw 打上游并计时，?t=agg 用内置样本验算，?t=kv 看快照
      return serveMktProbe(url, env);
    }

    if (p === '/api/secdaily') {
      return request.method === 'POST'
        ? saveSecDaily(request, env)
        : loadSecDaily(env);
    }

    if (p === '/api/quote') {
      const codes = (url.searchParams.get('codes') || '')
        .split(',').map((s) => s.trim()).filter((s) => /^\d{5,6}$/.test(s)).slice(0, 60);
      if (!codes.length) return json({ ok: false, error: 'codes 为空' });
      try {
        const diff = await fetchQuote(codes);
        return json({ ok: true, src: 'eastmoney', raw: diff });
      } catch (e) {
        return json({ ok: false, error: String(e.message || e), raw: [] });
      }
    }

    /* 港股/美股个股的单只快照。A 股不用它（/api/quote 批量更省），
       这里只补「点开港美成分股」缺的现价/昨收/成交额三样。 */
    if (p === '/api/sq') {
      const sym = (url.searchParams.get('code') || '').trim().toLowerCase();
      if (!/^(?:hk\d{5}|gb_[a-z][a-z0-9_]{0,7})$/.test(sym)) {
        return json({ ok: false, error: 'code 非法' });
      }
      const bucket = Math.floor(Date.now() / 15000);   // 15 秒一桶，盘中够用
      const ck = new Request('https://etf-board.internal/sq/v1/' + sym + '/' + bucket);
      const cache = await getCache();
      if (cache) {
        try {
          const hit = await cache.match(ck);
          if (hit) return hit;
        } catch (e) { /* 缓存读失败不影响主流程 */ }
      }
      try {
        const q = await fetchQuoteOne(sym);
        const res = json({ ok: true, sym, ...q }, 15);
        if (cache && ctx && typeof ctx.waitUntil === 'function') {
          try { ctx.waitUntil(cache.put(ck, res.clone())); } catch (e) { /* 忽略 */ }
        }
        return res;
      } catch (e) {
        return json({ ok: false, sym, error: String(e.message || e) });
      }
    }

    if (p === '/api/min') {
      // 允许带市场前缀（bj920045 这类北交所代码不加前缀会被当深市，新浪返回空）
      // 港美同理：hk00700 是港股，gb_aapl 是美股，新浪那条接口一个都不认
      // 指数/期货走 ix_ / ft_ 前缀，由 IDX_META 决定 secid 与时区
      const rawc = (url.searchParams.get('code') || '').trim().toLowerCase();
      if (/^(?:hk\d{5}|gb_[a-z][a-z0-9_]{0,7}|ix_[a-z0-9]{2,10}|ft_[a-z0-9]{2,10})$/.test(rawc)) {
        if ((rawc.startsWith('ix_') || rawc.startsWith('ft_')) && !IDX_META[rawc]) {
          return json({ ok: false, code: 'BAD_SYM', error: '没有这个指数或期货' });
        }
        /* 欧股没有分时可用：腾讯 usMinute 只认美股代码，gb_dte 会画出 DTE Energy，
           是另一家公司。宁可空着也不画错线。 */
        if (EU_SYMS.has(rawc)) {
          return json({ ok: false, code: 'NO_MIN', error: '欧股没有分时（上游只覆盖 A 股/港股/美股）' });
        }
        return serveMin(ctx, rawc);
      }
      const mm = /^(sh|sz|bj)?(\d{5,6})$/.exec(rawc);
      if (!mm) return json({ ok: false, error: 'code 非法' });
      return serveMin(ctx, (mm[1] || '') + mm[2]);
    }

    if (p === '/api/top3') {
      const raw = (url.searchParams.get('codes') || '').trim();
      const list = raw.split(',').map((x) => x.trim().replace(/^(sh|sz)/i, ''))
        .filter((x) => /^\d{5,6}$/.test(x));
      const uniq = [];
      const seen = {};
      for (const c of list) { if (!seen[c]) { seen[c] = 1; uniq.push(c); } }
      if (!uniq.length) return json({ ok: false, error: 'codes 非法' });
      if (uniq.length > TOP3_MAX) return json({ ok: false, error: '一次最多 ' + TOP3_MAX + ' 只' });
      return serveTop3(ctx, uniq, env);
    }

    if (p === '/api/hold') {
      const code = (url.searchParams.get('code') || '').trim().replace(/^(sh|sz)/i, '');
      if (!/^\d{5,6}$/.test(code)) return json({ ok: false, error: 'code 非法' });
      return serveHold(ctx, code, env);
    }

    // 手动跑一轮预热（Cron 之外的补刀）：换设备/改配置时用来确认链路通不通
    if (p === '/api/pcfwarm') {
      try {
        return json({ ok: true, ...(await warmRound(env)) });
      } catch (e) {
        return json({ ok: false, error: String(e.message || e) });
      }
    }

    if (p === '/api/speed') {
      const raw = (url.searchParams.get('codes') || '').trim();
      const list = raw.split(',').map((s) => s.trim().replace(/^(sh|sz)/i, ''))
        .filter((s) => /^\d{5,6}$/.test(s));
      // 去重但不改顺序：前端按成交额排好了，顺序本身是「流动性优先级」，
      // 服务端返回时保持它，前端就不用再排一次
      const seen = new Set();
      const codes = list.filter((c) => (seen.has(c) ? false : (seen.add(c), true)));
      if (!codes.length) return json({ ok: false, error: 'codes 为空' });
      return serveSpeed(ctx, codes);
    }

    if (p === '/api/probe') {
      const t0 = Date.now();
      const emP = fetchEM().then((b) => {
        const j = safeParse(b);
        return { ok: j ? j.n : 0, ms: Date.now() - t0, src: 'eastmoney', hasIopv: true };
      }).catch((e) => ({ ok: 0, ms: Date.now() - t0, src: 'eastmoney', err: e.message }));
      const t1 = Date.now();
      const snP = fetchSina().then((b) => {
        const j = safeParse(b);
        return { ok: j ? j.n : 0, ms: Date.now() - t1, src: 'sina', hasIopv: false };
      }).catch((e) => ({ ok: 0, ms: Date.now() - t1, src: 'sina', err: e.message }));
      const [em, sn] = await Promise.all([emP, snP]);
      return json({
        eastmoney: em, sina: sn,
        note: 'ok>0 表示该源在当前离线环境可用。东财额外提供 IOPV/溢价率。',
      });
    }

    // 注意 json() 的第二个参数是缓存秒数，不是状态码——想给 404 得自己构造
    return new Response(JSON.stringify({ ok: false, error: 'not found' }), {
      status: 404,
      headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' },
    });
  },

  /**
   * Cloudflare Cron Trigger（见 wrangler.toml 的 [triggers]）：
   * 每分钟一轮 PCF 预热，从 09:00 跑到 16:00（北京时间）。预热完 1718 只大约
   * 86 轮，之后每轮只读一次进度就返回。沙箱版没有 Cron，由 server/app.mjs
   * 用同一个 warmRound 定时调用，两边逻辑不重复。
   */
  async scheduled(event, env, ctx) {
    const job = warmRound(env).catch((e) => {
      console.log('[pcfwarm] ' + String(e && e.message || e));
      return null;
    });
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(job);
    else await job;
  },
};
