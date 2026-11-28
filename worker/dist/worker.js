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
const STK_SYM_RE = /^(?:sh|sz|bj)\d{6}$|^hk\d{5}$|^gb_[a-z][a-z0-9_]{0,7}$/;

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

/** 在 STK1 分片里找某只：一遍扫出各条的偏移（几百条），再二分 sym */
function stkEntries(buf, sym) {
  const dv = new DataView(buf);
  if (buf.byteLength < 8 || dv.getUint32(0, false) !== 0x53544B31) return null;   // 'STK1'
  const n = dv.getUint32(4, true);
  const offs = [];
  let off = 8;
  for (let i = 0; i < n && off + 12 <= buf.byteLength; i++) {
    const k = dv.getInt32(off + 8, true);
    let s = '';
    for (let j = 0; j < 8; j++) {
      const b = dv.getUint8(off + j);
      if (!b) break;
      s += String.fromCharCode(b);
    }
    offs.push(s);
    off += 12 + k * 72;
  }
  let lo = 0, hi = offs.length - 1, at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (offs[mid] === sym) { at = mid; break; }
    if (offs[mid] < sym) lo = mid + 1; else hi = mid - 1;
  }
  if (at < 0) return null;
  let p = 8;
  for (let i = 0; i < at; i++) p += 12 + dv.getInt32(p + 8, true) * 72;
  return { n: dv.getInt32(p + 8, true), off: p + 12, dv };
}

async function serveStkPatch(code, from, env, ctx) {
  const sym = String(code || '').toLowerCase();
  if (!STK_SYM_RE.test(sym)) return json({ ok: false, code: 'BAD_SYM', error: '代码格式不对' });
  if (!histSource(env)) return json({ ok: false, code: 'NO_HIST', error: '未配置历史数据源' });

  const KEY = 'stk-patch-v1/' + sym + '/' + (from || '0');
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
    const hit = stkEntries(buf, sym);
    if (!hit) continue;
    if (hit.n >= 400) full = true;         // 整段替换（复权基座变了）
    for (let i = 0; i < hit.n; i++) {
      const p = hit.off + i * 72;
      const row = [hit.dv.getInt32(p, true)];
      for (let c = 0; c < 17; c++) row.push(hit.dv.getFloat32(p + 4 + c * 4, true));
      rows.push(row);
    }
    if (full) break;
  }

  const res = json({ ok: true, code: sym, rows, full, n: rows.length, days: days.length }, 3600);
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
  'usNVO','usPFE','usNDX','usINX','usDJI'];
/* 亚太行：和美股/期货同一批 ulist 拉回来。A股三大指数 + 恒生科技是「今天正在
   交易」的市场，日经/KOSPI 开盘更早——A股开盘前，它们已经是「今天」的了，
   和隔夜（还没开盘的美股）正好互补。代码来自东财搜索接口：
   MktNum 100 = 全球指数、124 = 港股指数、1/0 = 沪/深 A 股指数。 */
const ON_ASIA_SECIDS = [
  ['1.000001', '上证指数'], ['1.000688', '科创50'], ['0.399006', '创业板指'],
  ['124.HSTECH', '恒生科技'], ['100.N225', '日经225'], ['100.KS11', '韩国KOSPI'],
];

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

  const [us, fut, asiaR, sox] = await Promise.all([usP, futP, asiaP, soxP]);
  /* 费半只塞进 us 这一层，key 写成 'ussox'：前端是按 'us' + 大写代码的小写
     去取的（ON.us['us' + 'SOX'.toLowerCase()]），这样它和三大指数走同一套
     渲染与点击分时，不用给前端加特例。取不到就不塞，卡片少一格而已。 */
  if (sox) us.ussox = sox;
  /* 55 秒，不是 600。原先按「美股收盘后一整天都不动」设的 10 分钟，可亚太那张卡
     和它共用这份响应：日经、KOSPI、恒生在盘中每分钟都在动，10 分钟才换一次，
     跟旁边 60 秒一刷的板块地图差着两个数量级，看着就像卡死了。
     55 秒和全站其余接口同一档（比前端的 60 秒轮询短 5 秒，保证每轮都命中新的）。 */
  return json({
    ok: true, us, fut,
    asia: asiaR.a, asiaStale: asiaR.stale, asiaTs: asiaR.ts,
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

/* 美股指数的 1D 会带盘前盘后：11-19 实测 bar 一直拖到 17:15，而指数在 16:00
   收盘后价格不再变，尾巴是一长串同一个价。图上看着像「尾盘横盘一小时」，
   容易被读成「最后没有波动」。按常规时段截断。
   日经/韩国不进这张表：它们的 1D 只有本国时段，靠「间隔 > 3 小时」切段就够，
   而它们的「常规时段」换算成美东是个跨午夜的区间，用同一套截断反而会切错。 */
const CNBC_REGULAR = { '.SOX': [930, 1600] };

function cnbcMs(ts) {
  const s = String(ts || '');
  if (!/^\d{14}$/.test(s)) return 0;
  return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8),
    +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14));
}

async function fetchCnbcMin(sid) {
  const sym = CNBC_MIN[sid];
  if (!sym) return null;
  const r = await fetch('https://ts-api.cnbc.com/harmony/app/charts/1D.json?symbol='
    + encodeURIComponent(sym), {
    headers: { 'User-Agent': UA, Referer: 'https://www.cnbc.com/' },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error('CNBC 分时 HTTP ' + r.status);
  const j = await r.json();
  const bars = j && j.barData && j.barData.priceBars;
  if (!Array.isArray(bars) || bars.length < 10) throw new Error('CNBC 分时为空');

  /* 先按常规时段筛，再切「当前这一场」——顺序反了的话盘后那段平线会被当成
     连续行情的一部分，回溯停在盘前，横轴上就多出一截收盘后几小时的空走。 */
  const reg = CNBC_REGULAR[sym];
  const rows = [];
  for (const b of bars) {
    const s = String((b && b.tradeTime) || '');
    const px = +b.close;
    if (!/^\d{14}$/.test(s) || !(px > 0)) continue;
    if (reg) {
      const hm = +s.slice(8, 10) * 100 + +s.slice(10, 12);
      if (hm < reg[0] || hm > reg[1]) continue;
    }
    rows.push({ s, px, ms: cnbcMs(s) });
  }
  if (rows.length < 10) throw new Error('CNBC 分时为空（筛常规时段后）');

  let i = rows.length - 1;
  while (i > 0 && rows[i].ms - rows[i - 1].ms <= 180 * 60000) i--;
  const pts = [];
  for (let k = i; k < rows.length; k++) {
    const s = rows[k].s;
    pts.push([etClockToBj(s.slice(0, 8), +s.slice(8, 10), +s.slice(10, 12)), rows[k].px]);
  }
  if (pts.length < 10) throw new Error('CNBC 分时解析为空');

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

  return { pre, pts };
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

async function serveOvMin(sid, env, ctx) {
  const cache = await getCache();
  // v2：响应多了 pre（昨收），旧缓存里没有，换个 key 免得前端拿到老格式
  const key = new Request('https://etf.internal/ovmin/v2/' + sid, { method: 'GET' });
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return hit;
    } catch (e) { /* 降级直连 */ }
  }
  /* 上游偶发直接 RST（沙箱实测一分钟内可能连着失败两次，隔几秒又正常）。
     一次就放弃的话，点开弹窗看到的是「读取失败」，比慢 400ms 差得多。
     失败也返回 JSON：抛出去会被外层兜成 500 纯文本，前端 JSON.parse 报
     「Unexpected token 'I'」，真正的原因（上游 HTTP 502 / 超时）全丢了。
     域按 secid 前缀选，见 emHostOrder。 */
  let out = null;
  let emErr = null;
  try {
    out = await emTryHosts(sid, '/api/qt/stock/trends2/get?secid=' + sid
      + '&fields1=f1,f2,f3,f4,f5,f6,f7,f8&fields2=f51,f53&iscr=0&ndays=1', (j) => {
      const tr = j && j.data && j.data.trends;
      if (!tr || !tr.length) return null;
      /* 昨收一起带回去：前端左轴要画涨跌幅刻度，基准必须是昨收，
         不能拿本时段第一个点凑——那画出来的「+0.00%」不是涨跌，
         和卡片上的 +2.10% 对不上，看图的人反而更糊涂。
         期货只有 preSettlement（昨结），指数/个股才有 preClose，依次退。 */
      const d = j.data || {};
      const pre = +d.preClose > 0 ? +d.preClose : (+d.preSettlement > 0 ? +d.preSettlement : 0);
      return { trends: tr, pre };
    }, 9000);
  } catch (e) {
    emErr = e;
  }
  const trends = out && out.v.trends;
  if (!trends || !trends.length) {
    /* 东财对 100~104 号段不给分时（三个域全断连），换厂商，按覆盖范围排：
       腾讯 → A 股/港股/美股个股 + 美股三大指数（100.NDX100/SPX/DJIA）
       新浪 → 四个外盘期货（NQ/GC/CL/CHA50CFD）
       日经、韩国两边都没有可用代码，只能靠 KV 里上一次成功的那份。 */
    const errs = ['东财 ' + String((emErr && emErr.message) || '无数据').slice(0, 60)];
    try {
      const tb = await fetchTxMin(sid);
      if (tb) {
        await ovSnapPut(env, sid, tb.pre, tb.pts);
        const res2 = json({ ok: true, sid, pre: tb.pre, pts: tb.pts, ts: Date.now(), src: 'tencent' }, 120);
        if (cache) {
          try { await cache.put(key, res2.clone()); } catch (e) { /* 忽略 */ }
        }
        return res2;
      }
      errs.push('腾讯无此代码');
    } catch (e) {
      errs.push('腾讯 ' + String((e && e.message) || e).slice(0, 40));
    }
    try {
      const sb = await fetchSinaFutMin(sid);
      if (sb) {
        await ovSnapPut(env, sid, sb.pre, sb.pts);
        const res2 = json({ ok: true, sid, pre: sb.pre, pts: sb.pts, ts: Date.now(), src: 'sina-fut' }, 120);
        if (cache) {
          try { await cache.put(key, res2.clone()); } catch (e) { /* 忽略 */ }
        }
        return res2;
      }
      errs.push('新浪无此代码');
    } catch (e) {
      errs.push('新浪 ' + String((e && e.message) || e).slice(0, 40));
    }
    try {
      const cb = await fetchCnbcMin(sid);
      if (cb) {
        await ovSnapPut(env, sid, cb.pre, cb.pts);
        const res2 = json({ ok: true, sid, pre: cb.pre, pts: cb.pts, ts: Date.now(), src: 'cnbc' }, 120);
        if (cache) {
          try { await cache.put(key, res2.clone()); } catch (e) { /* 忽略 */ }
        }
        return res2;
      }
      errs.push('CNBC 无此代码');
    } catch (e) {
      errs.push('CNBC ' + String((e && e.message) || e).slice(0, 40));
    }
    const snap = await ovSnapGet(env, sid);
    if (snap) {
      /* stale 一定要标出来：图是能看的，但横轴上的时间可能已经是几小时前，
         不标的话这段走势会被当成「今天怎么走的」。前端只压一行灰字，不弹窗。 */
      return json({ ok: true, sid, pre: snap.pre, pts: snap.pts, ts: snap.ts,
        stale: true, src: 'snapshot' }, 30);
    }
    // 三档各记一行：只报「取不到」等于把排障成本推给人，哪一档挂了一目了然
    return json({ ok: false, error: '分时上游取不到：' + errs.join(' / ') });
  }
  const pts = trends.map((s) => {
    const a = s.split(',');
    return [a[0].slice(5, 16), +a[1]];      // '11-06 22:30', 24602.48
  });
  await ovSnapPut(env, sid, out.v.pre, pts);
  const res = json({ ok: true, sid, pre: out.v.pre, pts, ts: Date.now(),
    src: 'em:' + out.host }, 120);
  if (cache) {
    try { await cache.put(key, res.clone()); } catch (e) { /* 忽略 */ }
  }
  return res;
}

/* 行情源探针——只给排障用，不做缓存、不进前端。
   GET /api/ovprobe?sids=100.NDX100,100.N225,103.NQ00Y
       把每个 secid 在东财三个域上的 trends2 全打一遍：HTTP 码、点数、耗时。
       「取不到分时」到底是域用错了、还是这只真没分时，一屏看完。
   GET /api/ovprobe?snap=100.UST10Y,100.US10Y
       用 ulist 批量打现价/涨跌，专门用来「找代码」：全球指数、外盘期货、
       债券收益率这些 secid 是逐只试出来的，没有可推导的规则
       （100.NDX 是纳斯达克综合、100.NDX100 才是纳指 100）。 */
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
async function serveOvK(sid, n, env, ctx) {
  const cache = await getCache();
  const lim = Math.max(30, Math.min(300, n | 0));
  /* v2：日经/韩国改走 CNBC 后，v1 里存的是「失败」和「今天量柱为 0」的旧结果，
     边缘缓存 600 秒，不换键的话这段时间点开还是旧的。 */
  const key = new Request('https://etf.internal/ovk/v2/' + sid + '/' + lim, { method: 'GET' });
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return hit;
    } catch (e) { /* 降级直连 */ }
  }
  let out = null;
  let emErrK = null;
  try {
    out = await emTryHosts(sid, '/api/qt/stock/kline/get'
      + '?secid=' + sid + '&klt=101&fqt=1&lmt=' + lim
      + '&end=20500101&fields1=f1,f2,f3,f4,f5,f6'
      + '&fields2=f51,f52,f53,f54,f55,f56,f57', (j) => {
      const k = j && j.data && j.data.klines;
      return k && k.length ? k : null;
    }, 9000);
  } catch (e) {
    emErrK = e;
  }
  const ks = out && out.v;
  if (!ks || !ks.length) {
    /* 和分时同一条链路，一起挂。换腾讯：A 股/港股/美股都能取到日线，
       中金所期货和日经/韩国没有对应代码，仍然只能报错。 */
    try {
      const tb = await fetchTxKline(sid, lim);
      if (tb) {
        const res2 = json({ ok: true, sid, bars: tb, ts: Date.now(), src: 'tencent' }, 300);
        if (cache) {
          try { await cache.put(key, res2.clone()); } catch (e) { /* 忽略 */ }
        }
        return res2;
      }
    } catch (e) { /* 下一档 */ }
    try {
      const sb = await fetchSinaFutKline(sid, lim);
      if (sb) {
        const res2 = json({ ok: true, sid, bars: sb, ts: Date.now(), src: 'sina-fut' }, 1800);
        if (cache) {
          try { await cache.put(key, res2.clone()); } catch (e) { /* 忽略 */ }
        }
        return res2;
      }
    } catch (e) { /* 下一档 */ }
    /* 日经/韩国：腾讯没有代码、新浪外盘日线不认，只有 CNBC 这一条。
       放在最后是因为它只对这两个 secid 生效，前面几档能覆盖的不必多打一次。 */
    try {
      const cb = await fetchCnbcDaily(sid, lim);
      if (cb) {
        const res2 = json({ ok: true, sid, bars: cb, ts: Date.now(), src: 'cnbc' }, 600);
        if (cache) {
          try { await cache.put(key, res2.clone()); } catch (e) { /* 忽略 */ }
        }
        return res2;
      }
    } catch (e) { /* 四家都挂 */ }
    return json({ ok: false, error: 'K 线上游取不到：'
      + String((emErrK && emErrK.message) || '无数据') });
  }
  /* 字段顺序：日期,开,收,高,低,量,额。这里重排成 o/h/l/c 的顺序，
     前端画蜡烛不用再记一遍源头的列序（记错了就是高低画反，肉眼极难发现）。 */
  const bars = ks.map((s) => {
    const a = s.split(',');
    return [a[0], +a[1], +a[3], +a[4], +a[2], +a[5]];
  }).filter((b) => b[1] > 0 && b[4] > 0);
  if (!bars.length) return json({ ok: false, error: 'K 线解析为空' });
  const res = json({ ok: true, sid, bars, ts: Date.now(), src: 'em:' + out.host }, 300);
  if (cache) {
    try { await cache.put(key, res.clone()); } catch (e) { /* 忽略 */ }
  }
  return res;
}

/* 全 A 市场结构的说明见 serveMkt（下面）。这里原本还有一段「板块地图用 ETF
   成交额算四象限是错的」的注释，结论仍然成立，只是算法已经换成个股口径，
   注释里的 496 板块 / f100 / 128 行业那套已经作废了。 */
// ---------------------------------------------------------------- 份额日档
/**
 * 份额变化（清单里那一列 + 点开后的每日柱状图）。
 *
 *   GET /api/shares              → shares/last.json     整表：份额、当日净流入、指数归属
 *   GET /api/shares?ix=1         → shares/ix.json       同指数汇总的每日序列
 *   GET /api/shares?code=510300  → shares/510300.json   单只 250 天净流入 + 折算标记
 *
 * 为什么不并进 /api/all：那个响应 600KB，再 JSON.parse 一遍份额会吃掉免费版
 * 10ms 的 CPU 预算。这里只做字节透传，一个字段都不解。
 *
 * 也不写 KV：份额每天只变一次，边缘缓存 5 分钟足够，没必要占 KV 的写额度。
 */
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
const MKT_CONC = 3;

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
  for (let i = 0; i < batches.length; i += MKT_CONC) {
    const part = await Promise.all(batches.slice(i, i + MKT_CONC).map((b) =>
      mktSinaBatch(b).catch(() => mktSinaBatch(b).catch(() => null))));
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
async function aAllMemo() {
  if (_aAllVal && Date.now() - _aAllAt < 30000) return _aAllVal;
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

async function serveMkt(env, ctx) {
  const clock = mktClock();
  const base = await mktBase(env);

  // 静态已经是最新（管线跑完之后），不必再打上游
  const baseDay = base && base.d.length ? base.d[base.d.length - 1] : '';
  if (!base || baseDay === clock.day) return serveMktStatic(env, ctx);
  if (clock.phase === 'closed') return serveMktStatic(env, ctx);

  const ttl = clock.phase === 'live' ? 30 : 120;
  const cache = await getCache();
  // 日期进键：跨日不会读到昨天那份
  const key = new Request('https://etf-board.internal/mkt/live/v3/' + clock.day, { method: 'GET' });
  const failKey = new Request('https://etf-board.internal/mkt/fail/v3/' + clock.day, { method: 'GET' });
  if (cache) {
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
    const got = await aAllMemo();
    const agg = aggLive(got.rows);
    if (!agg) err = '无有效成交';
    else if (agg.day !== clock.day) err = '数据归属 ' + agg.day + '，不是今天（休市？）';
    else if (agg.n < 1500) err = '有效成交只有 ' + agg.n + ' 只（集合竞价？）';
    else { agg.hhmm = clock.hhmm; live = agg; }
  } catch (e) {
    err = String((e && e.message) || e);
  }

  if (live) {
    const out = mktLiveOut(live, base);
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
 * 两条线必须共用一组横坐标。今日曲线用基准那份 AT（17 档 15 分钟）+ 末尾一个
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
  if (at.length < 3) return null;

  const today = at.map((t) => cumAt(t));
  /* 末点用现算的曾触板覆盖：行情快照是秒级的，池子接口有几十秒的刷新延迟。
     两者差得多说明池子慢或判定口径不同（比如北交所），差多少照实带出去。 */
  const gap = touchNow != null ? touchNow - today[today.length - 1] : 0;
  if (touchNow != null) today[today.length - 1] = touchNow;

  const base = curveBase(at, day);
  if (!base) return null;

  /* 近 15 分钟新增：历史同一档的前后差，与今日同一个窗口对比。
     「此刻 31 家」说不出是刚加速完还是已经停下，加速度要说这件事。 */
  const t15 = Math.max(93000, hhmmssOf(Math.max(570, mins - 15)));
  const v15 = cumAt(nowT) - cumAt(t15);
  let v15med = null;
  {
    const pk = (t) => { let j = -1; for (let k = 0; k < B.at.length; k++) if (B.at[k] <= t) j = k; return j; };
    const j = pk(nowT);
    if (j > 0) {
      const ds = [];
      const k1 = flatDay(day);
      for (let i = 0; i < B.days.length; i++) {
        if (flatDay(B.days[i]) === k1 || !Array.isArray(B.touch[i])) continue;
        ds.push(B.touch[i][j] - B.touch[i][j - 1]);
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
     拿它算增量会造出一个不存在的「尾盘偷袭」。 */
  const n = row.length;
  const v15 = n >= 2 ? row[n - 1] - row[n - 2] : null;
  let v15med = null;
  {
    const ds = [];
    for (let j = 0; j < B.days.length; j++) {
      if (flatDay(B.days[j]) === k || !Array.isArray(B.touch[j])) continue;
      ds.push(B.touch[j][n - 1] - B.touch[j][n - 2]);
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
 *  缓存按 2 分钟分档：曲线每 15 分钟才多一档（AT 是 15 分钟粒度），唯一会变的是
 *  末尾那个「此刻」点和 v15。2 分钟足够新鲜，又能挡住同一个人反复点重算。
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
async function fetchMin(code) {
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
  return pts;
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
    const pts = await fetchMin(code);
    const res = json({ ok: true, code, n: pts.length, pts, src: 'sina' }, 30);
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
const INLINE_BUILD = '2026-11-28T18:11:34Z 74fde274-dirty';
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

const htmlNoStore = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store, must-revalidate',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
};

async function gateCheck(request, env, url) {
  const p = url.pathname;

  // 静态噪音直接吞掉，不必过门禁
  if (p === '/favicon.ico' || p === '/robots.txt') {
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

    // /research 与首页共用同一个 HTML：前端按 pathname 决定是整页因子面板
    // 还是盯盘首页。一份模板，样式和渲染代码不会两边走偏。
    if (p === '/' || p === '/index.html'
        || p === '/research' || p === '/research/' || p === '/r' || p === '/r/'
        || p === '/help' || p === '/help/' || p === '/h' || p === '/h/') {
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

    if (p === '/api/all') {
      // 三层：边缘缓存 → KV 最近一次成功 → 现场拉（只在前两者都没有时才等上游）
      return serveAll(env, ctx);
    }

    if (p === '/api/overnight') {
      // 盘前卡：美股收盘 + 外盘期货 + 亚太指数。赛道→ETF 映射在前端用 IDX_GROUPS 做
      return serveOvernight(env, ctx);
    }

    if (p === '/api/ovmin') {
      // 隔夜/亚太条目的日内分时（东财 trends2 代理，secid 白名单）
      const sid = (url.searchParams.get('sid') || '').trim().toUpperCase();
      if (!isOvSid(sid)) return json({ ok: false, error: 'sid 非法' });
      return serveOvMin(sid, env, ctx);
    }

    if (p === '/api/bond') {
      // 十年美债收益率（隔夜卡用；单位 %，变动 bp）
      return serveBond(env, ctx);
    }

    if (p === '/api/ovprobe') {
      // 分时/K 线源排障：哪个域能出图、哪只真没分时、代码到底叫什么
      return serveOvProbe(url);
    }

    if (p === '/api/ovk') {
      // 同一个条目切到日线看位置（东财 kline 代理，同一份 secid 白名单）
      const sid = (url.searchParams.get('sid') || '').trim().toUpperCase();
      if (!isOvSid(sid)) return json({ ok: false, error: 'sid 非法' });
      return serveOvK(sid, +url.searchParams.get('n') || 120, env, ctx);
    }

    if (p === '/api/shares') {
      // 份额变化：last / ix / 单只三档，纯透传
      return serveShares(url, env, ctx);
    }

    if (p === '/api/mkt') {
      // 全 A 个股口径的集中度 / 宽度：盘中现算，收盘后读回算好的日档
      return serveMkt(env, ctx);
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
      const rawc = (url.searchParams.get('code') || '').trim().toLowerCase();
      if (/^(?:hk\d{5}|gb_[a-z][a-z0-9_]{0,7})$/.test(rawc)) return serveMin(ctx, rawc);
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

// ---- 内联的前端页面（由 build.mjs 生成，勿手改）----
const HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ETF 全市场盯盘</title>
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
/* 四张卡原来写死 186px、flex 排,在 1280 容器里只占 780px,右边空出
   五百多像素——像四张小纸片贴在左边。改成栅格铺满,并且把卡内改成
   「标签在左、数字在右」的横向排布：铺满后宽度变大，竖排会让数字孤零零
   坐在左上角，横排则让每个格子左右都有依着。 */
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(178px,1fr));
  gap:11px;margin-bottom:14px}
.cards .card{width:auto;display:grid;align-items:center;
  grid-template-columns:1fr auto;grid-template-areas:"k v" "s v";padding:11px 15px}
.cards .card .k{grid-area:k;margin-bottom:3px;white-space:nowrap}
.cards .card .v{grid-area:v;text-align:right;letter-spacing:-.6px}
.cards .card .s{grid-area:s;margin-top:0;text-align:left}
@media(max-width:560px){
  .cards{grid-template-columns:1fr 1fr;gap:8px}
  .cards .card{padding:9px 11px}
  .cards .card .v{font-size:var(--fs-lg)}
}
/* 隔夜映射卡：美股收盘 + 外盘期货按「赛道」折算到 A 股 ETF。
   盘前打开页面第一眼要看的东西，所以放在统计卡上面。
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
   这样十二个区块的槽都停在同一条竖线上。没有按钮的卡（今日概况、今日变化、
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
footer{margin-top:10px;display:flex;gap:16px;flex-wrap:wrap;font-size:var(--fs-xs);color:var(--txt3)}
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
/* 窄屏上「日 K 为前复权」这句会把头部撑成三行，先让位给权重和贡献 */
@media(max-width:560px){#histMask.stk #hStkCtx .note{display:none}}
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
.secmeta .mtdet .note{color:var(--txt3)}
.secmeta .mtdet .warnmsg{color:#a03030}
@media(max-width:560px){.secmeta .opt{display:none}}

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
/* 赛道展开里的成分股同样是可点条目，但它外面是 .ous（一行挤 5~6 只），
   不给边框、只用虚下划线提示可点——加了边框会把这行撑成两行。 */
.ondet .ous span.ovclk{cursor:pointer;border-bottom:1px dotted transparent}
.ondet .ous span.ovclk:hover{border-bottom-color:var(--txt3)}
#ovMask,#shMask{position:fixed;inset:0;background:rgba(23,28,38,.42);z-index:80;display:none;
align-items:center;justify-content:center;padding:18px}
#ovMask.on,#shMask.on{display:flex}
/* 弹窗里的两张图（分时/日线）都能悬停读数，光标给 crosshair 提示「这里能指」。
   touch-action:pan-y 让手机竖着滑还是滚页面，横着拖才落到图上——不设的话
   手指一碰图就被图表吃掉，弹窗再也滚不动。 */
#ovBody svg{display:block;width:100%;height:auto;cursor:crosshair;touch-action:pan-y}
.ovmeta{display:flex;gap:8px 16px;flex-wrap:wrap;font-size:var(--fs-xs);color:var(--txt2);
margin-top:6px;padding-top:6px;border-top:1px dashed var(--line)}
#ovBody .ovretry{margin-top:2px;font-size:var(--fs-xs);padding:3px 11px;border:1px solid var(--line);
border-radius:6px;background:var(--bg2);color:var(--txt2);cursor:pointer;font-family:inherit}
#ovBody .ovretry:hover{border-color:var(--txt3);color:var(--txt)}
/* 「↑↓ 缩放」跟在统计行末尾，颜色再淡一档——它是提示，不是数据。
   不设 margin-left:auto：那个会把整行撑到溢出（iobox 是 overflow:hidden，
   最后一个字会被直接切掉），宁可让它自然换行。 */
.ovmeta .ovzoom{color:var(--txt3);white-space:nowrap}
.ovma i{display:inline-block;width:8px;height:2px;border-radius:1px;margin-right:4px;
vertical-align:middle;position:relative;top:-1px}
/* 分时 / K 线 切换。和别处的 .mtabs 同一套手感，但这里塞在标题栏右边，
   所以不占一整行、也不带下边框 */
.ovtabs{display:inline-flex;gap:2px;margin-left:auto;padding:1px;border:1px solid var(--line);border-radius:6px}
.ovtab{font-size:var(--fs-xs);line-height:16px;padding:2px 9px;border-radius:5px;cursor:pointer;color:var(--txt3);user-select:none}
.ovtab.on{background:var(--line);color:var(--txt)}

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
  <div id="sentiBody"><div class="empty">正在读取情绪数据…</div></div>
</div>

<div class="sec" id="secSec">
  <div class="sechd"><b>板块地图</b><span class="n" id="secN">-</span>
    <span class="sync" id="btnSec" title="丢掉缓存，按最新快照重算">重算</span></div>
  <div class="smhead" id="secHead"><span>读取中…</span></div>
  <div class="secmeta" id="secMeta"></div>
  <div id="secBody"><div class="empty">正在读取行情…</div></div>
</div>

<div class="sechd"><b>今日概况</b><span class="n" id="cardsN"></span></div>
<div class="cards">
  <div class="card"><div class="k">全市场 ETF</div><div class="v" id="cTotal">-</div><div class="s" id="cUni">-</div></div>
  <div class="card"><div class="k">涨 / 跌</div><div class="v" id="cUD">-</div><div class="s" id="cUDs">-</div></div>
  <div class="card"><div class="k">全市场成交额</div><div class="v" id="cAmt">-</div><div class="s">合计</div></div>
  <div class="card"><div class="k">今日诊断信号</div><div class="v" id="cSig">-</div><div class="s" id="cSigs">按位置 × 量能给标签</div></div>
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
    <span class="tag on" id="dedupTag" title="同一跟踪指数的多只 ETF 只保留成交额最大的一只。点击切换">同指数去重<b id="n-dedup"></b></span>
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


<footer>
  <span id="fTs">-</span><span id="fSrc">-</span><span id="fErr" class="err"></span>
</footer>
</div>
<div id="toast"></div>
<div id="alertBox"></div>
<!-- 今日异动：浮标只说条数，点开是右侧抽屉。
     列表默认是空的、浮标上是 0，这是对的——它要表达的就是「今天没什么事」。 -->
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

<div id="ovMask">
  <div class="iobox" style="max-width:760px">
    <div class="iohd"><b id="ovTitle">分时</b><span class="n" id="ovSub" style="font-size:11.5px;color:var(--txt3)"></span>
      <span class="ovtabs" id="ovTabs"><span class="ovtab on" data-ovt="min">分时</span><span class="ovtab" data-ovt="k">K 线</span></span>
      <button class="hx" id="ovClose" title="关闭 (Esc)">×</button></div>
    <div class="iobody" id="ovBody"><div class="iotip">读取中…</div></div>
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
        <p>四个 A 股与港股指数为当日实时，日经 225 与韩国 KOSPI 为当日已收盘或正在交易的最新价。点条目查看最近一个交易时段的分时与日线。</p></div>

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
          <li><b>曲线下方那排竖条</b>：<b>每 15 分钟新封了几家</b>，也就是「封板速度」。上面的曲线是「累积进度」——只说明今天到此刻一共走了多远，说明不了现在还有没有人往里冲。同样是 62 家，一路匀速堆上去和开盘半小时堆完再躺平，第二天的应对完全相反，区别只在这排柱子上。<br>三件事：<b>柱高＝这 15 分钟新增的家数</b>（右侧标了满格是几家，线性刻度，可以直接读）；<b>灰横＝历史同一时段的中位新增</b>；<b>深红柱表示比历史同期快、浅红表示慢</b>，不用比高度也能一眼看出后半场是熄火还是加速。柱子按速率换算，末档不满 15 分钟会折算，所以盘中最后一根不会因为窗口没走完就显得矮；末档与前一档相隔不足 8 分钟时干脆不画（会和前一根叠住），当前速度由下方「最近 15 分 +N 家」那行文字给。鼠标停在柱子上能看到具体数字。<br>涨停家数的当日轨迹只能靠本机采样画点（炸板池没有炸板时间，重建不出「此刻是否封住」），换台机器或清了缓存就没有这批点，曲线本身不受影响——它由服务端按两个池的首次封板时间回算，页面没打开的那些时段也在。</li>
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
          <li><b>同指数去重</b>：同一指数默认只保留成交额最大的一只。名称后的 ×N 为当前有行情的同指数只数，点击展开对应行。</li>
          <li><b>申赎</b>：当日净申购金额 = 份额变化 × 收盘价。红色为净申购，绿色为净赎回，份额折算日已做修正。去重行显示同指数合计并标注「合」字，点击查看近 250 个交易日柱状图，折算日柱顶标黄点。</li>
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

<script>
'use strict';
var IDX_GROUPS = {"中证港股通内地金融港元":["158000","159091","513190","526090"],"国证价值100":["158001","158043","159037","159042","159079","159085","159096","159098","159263"],"中证港股通医疗主题":["158003","159137","159167","159366","513620","520510","520850","526010"],"中证工程机械主题":["158005","159065","159070","159138","159161","159177","159542","512420","515970","516250","516440","560280","560920","561030","561070"],"细分化工":["158006","158017","158032","159082","159087","159093","159129","159133","159870","516020","516120","516220","516690","561620"],"国证储能电池":["158008","159052","159071","159193","159305","159566"],"国证航天航空行业":["158009","158013","158030","159208","159227","159241","159267"],"中证医疗":["158010","159828","159847","512170","560260"],"创业板软件":["158011","158072","159107","159256"],"中证云计算50":["158012","159095","159099","560660","562110"],"中证电池主题":["158019","159077","159147","159155","159160","159175","159796","512460","560410","560910","561160","561910","562880"],"创业板综合":["158022","159287","159288","159289","159290","159291","159292","159293","159295","159541","159563"],"中证800红利低波动":["158023","159355","563980"],"创业板成长":["158025","159597"],"国证大盘成长":["158026","159203"],"中证工业互联网主题":["158027","159013","159075","159778"],"中证稀有金属主题":["158028","159045","159053","159055","159062","159608","159671","561050","561250","561390","561800","561970","562800"],"创业板人工智能":["158031","159242","159243","159246","159279","159363","159381","159382","159388"],"中证卫星产业":["158036","158046","159218","512630","562420","563230","563530","563790"],"中证机器人":["158037","159213","159258","159526","159551","159770","560630","560770","562360","562500"],"国证粮食产业":["158038","158047","158065","159030","159031","159033","159038","159060","159063","159072","159073","159587","159698"],"标普港股通低波红利":["158039","159117","159118","159220","513630","520610"],"中证科创创业人工智能":["158040","159022","159139","159140","159141","159142","588410","588420","588430","588470","588480","588510","588530","588560"],"创业板算力基础设施":["158041","158049","158050","158053","158055","158056","158057","158059","158061","158063"],"恒生科技":["158042","159740","159741","159742","513010","513130","513180","513260","513380","513580","513890","520570","520590","520920"],"中证金融科技主题":["158051","159086","159103","159299","159851","515720","516100","516860","562400","563570","563670"],"创业板金融科技":["158052","158058","158062","158067"],"中证大数据产业":["158066","515400","516000","516700"],"中证红利低波动":["158076","159525","159547","512890","560150","560730","563020","563690"],"创业板电池":["158078","158079","158081","158082","158088"],"中证畜牧养殖":["159007","159011","159020","159023","159027","159165","159172","159865","159867","512450","516670","516760","561400","561470"],"中证全指证券公司":["159008","159058","159260","159841","159842","159848","512000","512570","512880","512900","515010","515560","515850","516200","560090","560400","562870"],"创业板新能源":["159009","159069","159076","159122","159149","159187","159190","159261","159368","159387"],"恒生港股通科技主题":["159010","159015","159120","159135","159152","159262","520670","520840"],"中证科创创业50":["159012","159603","159780","159781","159782","159783","588300","588310","588320","588330","588350","588360","588380","588390","588400","588660"],"中证证券公司30":["159016","159692","516730"],"国证石油天然气":["159017","159018","159019","159026","159148","159181","159189","159195","159197","159199","159588","159697"],"国证大盘价值":["159021","159391"],"中证家电龙头":["159025","159192","159328"],"恒生港股通汽车主题":["159028","159121","159186","159239","520730"],"中证有色金属矿业主题":["159029","159049","159163","159690","512940","560290","561330","561830","562450"],"中证工业有色金属主题":["159032","159157","159162","159168","159171","512470","515040","515540","560490","560860","560870","560970"],"中证软件服务":["159035","159852","560360","560790","562930"],"中证全指软件开发":["159036","561010"],"国证机器人产业":["159039","159048","159050","159272","159278","159530","159559"],"中证港股通互联网":["159040","159179","159568","159792","513040","513720","513770","520630","520650","520740","520790","520910"],"中证农业主题":["159041","159825","159827","512620","516810"],"中证全指食品":["159043","159151","515840","560130","560160","560320","560420","561020","563850"],"国证绿色电力":["159046","159061","159067","159625","159669"],"中证港股通信息技术综合港元":["159047","159131","159185","159196","159198","513240","520710","520750","526000","526030","526050","526060"],"中证全指医疗器械":["159051","159056","159057","159797","159883","159898","561810","562600"],"中证全指电力公用事业":["159059","159146","159158","159611","512140","516370","560270","560450","560460","560480","560580","560830","560930","561560","561700","562350"],"中证A股":["159066","159078","515440","561730","561890","563330"],"中证全指软件":["159068","159590","159899","515230"],"中证红利低波动100":["159083","159228","159307","159549","515100","515480","560520","560720"],"国证港股通互联网":["159089","159170","159280"],"巴西BOVESPA":["159100","520870"],"国证港股通科技":["159101","159125","159128","159191","159251","159636"],"恒生生物科技":["159102","159105","159130","159132","159169","159615","159892","513280","513930","520760","520930","526080"],"中证民企300":["159106"],"国证工业软件主题":["159108","159145","159180"],"恒生港股通50":["159109","520950"],"深证AAA科技创新公司债":["159110","159400"],"中证AAA科技创新公司债":["159111","159112","159113","159115","159116","159200","159600","159700","551500","551510","551520","551550","551560","551580","551800","551900"],"中证800自由现金流":["159119","159229","516460","563580","563680","563990"],"中证光伏产业":["159123","159609","159618","159857","159863","159864","515370","515790","516180","516230","516290","516880","560230","560310","561410","562970"],"中证港股通50港元":["159126","159711","159712","513550"],"中证港股通高股息投资港元":["159127","159277","159302","159331","513530","513820","513830","520810"],"中证A50":["159136","159390","159591","159592","159593","159595","159596","512030","512240","512250","560350","560820","561230","561750","562890","563080","563350"],"恒生港股通中国央企红利":["159143","513920"],"深证50":["159150","159350"],"国证消费电子主题":["159153","159178","159732"],"国证新能源车电池":["159156","159755","159757","159767","159775","159840"],"中证全指公用事业":["159159","159301","560190","560620"],"国证自由现金流":["159166","159201","159221","159222","159223","159225","159276"],"中证全指农牧渔":["159173","159275","560210"],"中证全指家用电器":["159176","159182","159996","515640","560880","561120"],"中证新能源汽车":["159183","159637","159806","159824","515030","516660"],"标普中国A股红利100":["159188"],"恒生互联网科技业":["159202","159688","513330"],"创业板指":["159205","159247","159675","159676","159808","159810","159821","159908","159915","159948","159952","159956","159957","159958","159964","159971","159977"],"国证商用卫星通信产业":["159206"],"中证智选高股息策略":["159207"],"中证全指红利质量":["159209","515460","560250","560370","561430","561490","561630","561650","562150","562200"],"中证港股通汽车产业主题":["159210","159237","159323","520600","520680","520720","520780"],"深证100":["159211","159212","159216","159219","159576","159706","159716","159721","159901","159961","159970","159975"],"中证A500":["159215","159226","159240","159249","159338","159339","159351","159352","159353","159356","159357","159358","159359","159360","159361","159362","159376","159379","159380","159386","512020","512050","512080","512370","560510","560530","560610","560750","561090","563220","563360","563500","563550","563600","563630","563650","563660","563800","563860","563880"],"国证港股通创新药":["159217","159286","159297","159567","159570"],"国证通用航空产业":["159230","159231","159255","159257","159378","159392"],"中证全指自由现金流":["159232","159233","159235","159236","512130","561080","561870","563390","563620","563760","563770","563780","563830"],"沪深300":["159238","159300","159330","159393","159673","159919","159925","510300","510310","510320","510330","510350","510360","510370","510380","510390","515130","515310","515330","515350","515360","515380","515390","515660","561000","561300","561930","561990","562070","563520"],"国证港股通消费主题":["159245","159265","159268","159285"],"中证人工智能主题":["159248","159819","512930","515070","515470","561460"],"中证银行":["159253","512410","512700","512730","512800","512820","515020","515280","515290","516210","516310","560670","561530"],"国证成长100":["159259"],"中证港股通央企红利":["159266","159281","159333","513910"],"中证港股通科技":["159269","159751","513020","513150","513560","513860","513980","520530","520860"],"创业板200":["159270","159571","159572","159573","159575"],"恒生指数":["159271","159920","513210","513600","513660"],"中证沪港深云计算产业":["159273","159738","517130","517230","517390"],"中证通用航空主题":["159283","561660","563320","563870"],"中证A500红利低波动":["159296","560570","561680","562180","563510","563590"],"创业板50":["159298","159367","159369","159370","159371","159372","159373","159375","159383","159681","159682","159949"],"恒生医疗保健":["159303","159557","513060"],"中证汽车零部件主题":["159306","159565","512740","562700"],"中证油气资源":["159309","561760","563150"],"中证芯片产业":["159310","159560","159599","516350","516640","516920"],"中证数字经济主题":["159311","159658","560800"],"恒指港股通":["159312","159318","159365","520770","520820","520940","520960","526070"],"中证沪深港黄金产业股票":["159315","159321","159322","159562","517400","517520"],"恒生港股通创新药":["159316"],"恒生A股电网设备":["159320","515940","560390","561380"],"中证半导体行业精选":["159325"],"中证电网设备主题":["159326","562720"],"中证半导体材料设备主题":["159327","159516","159558","560780","562590"],"富时沙特阿拉伯":["159329","520830"],"中证中央企业红利":["159332","561580"],"中证诚通央企科技创新":["159335"],"中证诚通央企红利":["159336"],"中证500":["159337","159500","159610","159678","159820","159922","159935","159968","159982","510500","510510","510530","510550","510560","510570","510580","510590","512500","512510","515190","515530","515550","560100","560950","561350","561550","561950","563030","563750"],"创业板医药卫生":["159377"],"中证诚通国企数字经济":["159385","159389","561220"],"深证基准做市信用债":["159395","159396","159397","159398"],"富时中国A股自由现金流聚焦":["159399"],"纳斯达克100":["159501","159513","159632","159659","159660","159696","159941","513100","513110","513300","513390","513870"],"标普生物科技精选行业":["159502"],"国证2000":["159505","159521","159543","159628","159907"],"恒生港股通创新药及医疗保健":["159506"],"国证通信":["159507","159695"],"国证生物医药":["159508","159839","159859"],"纳斯达克科技市值加权":["159509"],"中证智选300价值稳健策略":["159510"],"中证通信服务":["159511"],"中证全指汽车":["159512","516840"],"中证国有企业红利":["159515","561060","563890"],"中证800":["159517","159800","515800","515810"],"S&POil&GasExploration&ProductionSelectIndustry":["159518","513350"],"中证香港内地国有企业港元":["159519","513810"],"中证消费龙头":["159520","516130"],"中证智选300成长创新策略":["159523"],"中证云计算与大数据主题":["159527","159739","159890","516510","516630"],"中证国有企业改革":["159528"],"标普500消费精选":["159529"],"中证2000":["159531","159532","159533","159535","159536","159552","159553","159555","159556","560220","561370","562660","563200","563300"],"国证信息技术创新主题":["159537","159538","159539","159540"],"恒生港股通红利低波动":["159545","513950","520550","520890"],"中证全指集成电路":["159546","562820"],"中证沪港深互联网":["159550","159729","159856","517050","517200"],"法兰克福DAX":["159561","513030"],"国证港股通红利低波动率":["159569"],"MSCIUSA50Index":["159577","513850"],"深证主板50":["159578"],"中证红利":["159581","159589","515080","515180","515890","560020"],"中证半导体产业":["159582","561980"],"中证通信设备主题":["159583"],"中证全指计算机":["159586"],"MSCI中国A50互联互通":["159601","159602","560050","563000","563280"],"中证海外中国互联网30":["159605","159607"],"中证500质量成长":["159606","560500","562340"],"标准普尔500":["159612","159655","513500","513650"],"中证信息安全主题":["159613","562920"],"中证农牧主题":["159616"],"中证智选500价值稳健策略":["159617"],"中证基建工程":["159619","159635","516950","516970"],"中证智选500成长创新策略":["159620"],"MSCICHINAARMBESGUNIVERSALINDEX":["159621"],"中证沪港深创新药产业":["159622","159748","517110","517120"],"中证成渝地区双城经济圈":["159623"],"中证A100":["159627","159630","159631","159661","159686","159923","512060","512910","515670","560380","561180","561200","561770","561880","562000"],"中证1000":["159629","159633","159677","159679","159680","159685","159845","512100","516300","560010","560110","560590","561280","561590","561780"],"中证智选航空航天科技":["159638"],"中证上海环交所碳中和":["159639","159640","159641","159642","560060","560550","561190","562990"],"国证疫苗与生物科技":["159643","159645","159657"],"中证中药":["159647","560080","561510","562390"],"中债-1-5年国开行债券全价":["159649"],"中债-0-3年国开行债券全价":["159650","159651"],"细分有色":["159652","516650","560470"],"国证ESG300":["159653","159717"],"沪深300成长":["159656","562310"],"国证交通运输行业":["159662"],"中证机床":["159663","159667"],"国证半导体芯片":["159665","159801","159813","159995"],"中证全指运输":["159666"],"中证消费50":["159670","159798","515650"],"中证主要消费":["159672","159689","159928","512600","560680"],"富时亚太低碳精选":["159687"],"中证港股通高股息精选港元":["159691"],"恒生消费":["159699","513970","520520","520620"],"中证物联网主题":["159701","159895","159896","516260","516330"],"中证新材料主题":["159703","159761","159763","516360","516480","516710","516890"],"中证800地产":["159707"],"深证红利":["159708","159905"],"深圳物联网50":["159709"],"中证稀土产业":["159713","159715","516150","516780"],"中证港股通医药卫生综合港元":["159718","159776","513200","513700"],"富时中国国企开放共赢":["159719","517090","517180"],"中证智能电动汽车":["159720","516380","516590","560000"],"中证沪港深科技龙头":["159723","517270","517350"],"中证线上消费主题":["159725"],"恒生港股通中国内地企业红利":["159726"],"国证在线消费":["159728"],"国证龙头家电":["159730"],"中证石化产业":["159731","516570"],"中证港股通消费主题港元":["159735","513070","513230","513590"],"中证食品饮料":["159736"],"中证湖北新旧动能转换":["159743"],"中证全指建筑材料":["159745","159787","516750"],"中证香港科技":["159747","159750"],"中证内地新能源主题":["159752","516270"],"中证红利质量":["159758"],"国证公共卫生与医疗健康":["159760"],"中证旅游主题":["159766","562510"],"中证内地地产主题":["159768"],"创业板科技":["159773","159777"],"中证消费电子主题":["159779","561100","561310","561600","562950"],"中证虚拟现实主题":["159786"],"中证港股通中国100港元":["159788"],"中证内地低碳经济主题":["159790","159885","516070","560560","562300"],"沪深300ESG基准":["159791","516830","560180","561900"],"中证沪港深线上消费主题":["159793","517280"],"中证智能汽车主题":["159795","159888","159889","515250","516520"],"国证创业板中盘精选88":["159804"],"中证传媒":["159805","512980"],"中证科技50":["159807"],"中证5G产业50":["159811"],"黄金9999":["159812","159934","159937","518660","518800","518850","518880"],"创业板大盘":["159814","159991"],"中证0-4年期地方政府债":["159816"],"标普中国新经济行业":["159822"],"上海金":["159830","159831","159834","518600","518680","518860","518890"],"中证创新药产业":["159835","159858","159992","515120","516060","516080","560900"],"创业板300":["159836"],"中证生物科技主题":["159837","159849","516500","516930"],"中证医药50":["159838","515950"],"国证食品饮料行业":["159843"],"恒生中国企业":["159850","159954","159960","510900"],"中证影视主题":["159855","516620"],"中证环保产业50":["159861"],"细分食品":["159862","515170","515710"],"东京日经225":["159866","513000","513520","513880"],"中证动漫游戏":["159869","516010","516770"],"中证有色金属":["159871","159876","159881"],"中证车联网主题":["159872"],"中证全指医疗保健设备与服务":["159873","159877","159891","516610","516790"],"中证新能源":["159875","516090","516160","516580","516850"],"国证有色金属行业":["159880"],"细分机械":["159886","516960"],"中证800银行":["159887"],"中小企业100":["159902"],"深证":["159903","159943"],"深证成长40":["159906"],"深证电子信息传媒产业50":["159909"],"深证基本面120":["159910"],"深证300":["159912"],"深证300价值":["159913"],"深证基本面60":["159916"],"中小创业企业400":["159918"],"中证医药卫生":["159929"],"中证能源":["159930"],"中证金融地产":["159931","512640"],"沪深300金融地产":["159933"],"中证全指可选消费":["159936","562580"],"中证全指医药卫生":["159938"],"中证全指信息技术":["159939","562560"],"中证全指金融地产":["159940"],"中证全指原材料":["159944"],"中证全指能源":["159945"],"中证央企结构调整":["159959","512950","512960"],"央视财经50":["159965"],"创业板低波价值":["159966"],"创业板动量成长":["159967"],"中证5年期地方政府债":["159972"],"国证民企领先100":["159973"],"中证央企创新驱动":["159974","515600","515680","515900"],"粤港澳大湾区创新100":["159976"],"上期有色金属":["159980"],"易盛郑商所能源化工指数A":["159981"],"大商所豆粕期货":["159985"],"国证证券龙头":["159993"],"中证5G通信主题":["159994","515050"],"中证电子":["159997"],"中证计算机主题":["159998","512720"],"上证180公司治理":["510010"],"上证超级大盘":["510020"],"上证180价值":["510030"],"上证180":["510040","510180","510670","530080","530180","530280","530300","530580","530680","530800"],"上证50":["510050","510100","510190","510600","510680","510710","510800","510850","510950","530000","530050","563090"],"上证中央企业50":["510060"],"责任":["510090"],"上证中盘":["510130"],"上证综合":["510140","510210","510760","510910","510980","530060","562710","562810","563930"],"消费80":["510150"],"中证南方小康产业":["510160"],"上证商品":["510170"],"上证证券行业":["510200"],"上证180金融股":["510230"],"上证国企":["510270"],"上证380":["510290","530380"],"上证资源":["510410"],"上证主要消费行业":["510630"],"上证金融地产行业":["510650"],"上证医药卫生行业":["510660"],"上证国有企业红利":["510720","530880"],"上证G60战略新兴产业":["510770"],"中证上海国企":["510810"],"上证红利":["510880"],"中证180ESG":["510990"],"上证5年期国债":["511010"],"中证5-10年期国债活跃券":["511020"],"中债-中高等级公司债利差因子财富":["511030"],"上证5年期地方政府债":["511060"],"上证基准做市公司债":["511070","511110","511190","511200"],"中债-30年期国债财富":["511090"],"上证基准做市国债":["511100"],"上证AAA科技创新公司债":["511120","511150","551000","551030","551060","551300"],"上证30年期国债":["511130"],"中证1-3年国债":["511160"],"上证投资级可转债及可交换债券":["511180"],"上证城投债":["511220"],"上证10年期国债":["511260"],"上证10年期地方政府债":["511270"],"中证短融":["511360"],"中证可转债及可交换债券":["511380"],"中债-7-10年政策性金融债全价":["511520"],"中证国债及政策性金融债0-3年":["511580"],"沪深300医药卫生":["512010"],"中证国信价值":["512040"],"沪深300非银行金融":["512070"],"MSCI中国A股国际通":["512090","512160","512180","512280","512520","512990","515160"],"细分医药":["512120"],"富时中国A50":["512150","512550"],"中证浙江凤凰行动50":["512190"],"中证全指房地产":["512200","515060"],"中证科技传媒通信150":["512220"],"中证500行业中性低波动":["512260"],"中证生物医药":["512290"],"MSCI中国A股":["512320","512380","515770","515780"],"中证500信息技术":["512330"],"MSCI中国A股国际":["512360"],"MSCI中国A股低波":["512390"],"有色金属":["512400"],"中证家居家电":["512430","515730"],"中证全指半导体产品与设备":["512480"],"沪深300红利":["512530"],"中证军工":["512560","512660","512680","512810"],"中证环保产业":["512580"],"中证长三角一体化发展主题":["512650"],"中证国防":["512670"],"中证酒":["512690"],"中证军工龙头":["512710"],"中证锐联基本面50":["512750"],"中华交易服务半导体芯片行业":["512760"],"中国战略新兴产业":["512770"],"中证杭州湾区":["512870"],"中证粤港澳大湾区发展主题":["512970"],"中证海外中国互联网50":["513050"],"法国CAC40":["513080"],"中证香港证券投资主题港元":["513090"],"中证香港创新药":["513120"],"中证港股通金融服务":["513140"],"恒生港股通中国科技":["513160","520980"],"恒生中国央企":["513170"],"中证全球中国互联网":["513220"],"纳斯达克生物科技":["513290"],"中证韩交所中韩半导体":["513310"],"恒生港股通新经济":["513320"],"中证全球中国教育主题":["513360"],"道琼斯工业平均":["513400"],"恒生港股通红利":["513690"],"新交所泛东南亚科技":["513730"],"中证港股通非银行金融主题":["513750"],"中证港股通创新药":["513780","520700","520970"],"东证":["513800"],"中华港股通精选100港元":["513900"],"中证港股通消费主题":["513960"],"上证港股通":["513990"],"中证科技龙头":["515000","516050"],"中证可持续发展100":["515090"],"中证国企一带一路":["515110","515150","515990"],"中证研发创新100":["515200"],"中证钢铁":["515210"],"中证煤炭":["515220"],"中证电子50":["515260","515320"],"沪深300红利低波动":["515300"],"标普中国A股大盘红利低波50":["515450","561450"],"中证科技100":["515580"],"中证500等权重":["515590"],"中证800证券保险":["515630"],"中证新能源汽车产业":["515700","516390"],"中证科技50策略":["515750"],"中证浙江国资创新发展":["515760"],"中证新兴科技100策略":["515860"],"中证全指通信设备":["515880"],"MSCI中国A股国际质量":["515910"],"中证智能消费主题":["515920"],"中证医药健康100策略":["515960"],"中证人工智能产业":["515980"],"沪深300自由现金流":["516040","561420","562080","562170","563900"],"中证800汽车与零部件":["516110"],"中证文娱传媒":["516190"],"中证装备产业":["516320","562910"],"中证现代物流":["516530","516910"],"中证大农业":["516550"],"中证养老产业":["516560"],"消费服务":["516600"],"中证ESG120策略":["516720"],"中证智能制造主题":["516800"],"中证医药及医疗器械创新":["516820"],"食品饮料":["516900"],"中证证券公司先锋策略":["516980"],"中证沪港深500":["517000","517010","517080","517100","517170"],"中证沪港深300":["517030","517300"],"中证长江保护主题":["517160","517330"],"中证沪港深科技100":["517360","517960"],"恒生沪深港创新药精选50":["517380"],"中证沪港深消费龙头":["517550","517760"],"中证沪港深物联网主题":["517660"],"中证沪港深游戏及文化传媒":["517770"],"中证沪港深人工智能50":["517800"],"中证沪港深张江自主创新50":["517850"],"中证沪港深品牌消费50":["517880"],"中证银行AH价格优选":["517900"],"中证智选沪深港科技50":["517950"],"中证沪港深500医药卫生":["517990"],"恒生创新药":["520500"],"恒生中国30":["520560"],"iEdgeEmergingAsiaSelect50Index":["520580"],"中证国新港股通央企红利":["520660","520900","520990"],"恒生港股通创新药精选":["520690","520880"],"上证580":["530100","530530"],"中证800价值":["560030"],"中证国新央企股东回报":["560070","560700","561960"],"中证500自由现金流":["560120"],"中证国新央企科技引领":["560170","562380","563050"],"中证电信主题":["560300","560690","563010"],"沪深300价值":["560330","562320"],"中证企业核心竞争力50":["560650","561500"],"中证智选船舶产业":["560710"],"中证诚通央企ESG":["560810"],"中证信息技术应用创新产业":["560850","562030","562570"],"中证碳中和60":["560960"],"中证光伏龙头30":["560980"],"中证科技先锋":["560990"],"中证新华社民族品牌工程":["561130"],"中证绿色电力":["561170","561610","562550","562960"],"中证国新央企现代能源":["561260","561790","562850"],"中证内地运输主题":["561320"],"中证油气产业":["561360","561570"],"沪深300质量":["561690","563960"],"中证疫苗与生物技术":["561710","561920","562860"],"中证绿色能源":["562010"],"中证制药":["562050"],"标普中国A股红利机会":["562060"],"中证500价值":["562330"],"中证智选1000成长创新策略":["562520"],"中证智选1000价值稳健策略":["562530"],"中证现代农业主题":["562900"],"中证国资央企50":["563060"],"中证高股息策略":["563180"],"恒生A股专精特新企业":["563210"],"中证全指航空航天":["563380"],"中证科技优势成长50策略":["563560"],"中证红利价值":["563700"],"上证科创板50":["588000","588040","588050","588060","588080","588090","588150","588180","588280","588370","588450","588460","588720","588840","588870","588940","588950","589150","589360","589850"],"上证科创板新材料":["588010","588160","589180","589510"],"上证科创板成长":["588020","588070","588110","589490","589700"],"上证科创板100":["588030","588120","588190","588210","588220","588500","588680","588800","588880","588900","588980","589270","589950","589980"],"上证科创板新一代信息技术":["588100","588260","588770"],"上证科创板生物医药":["588130","588250","588700","588860"],"上证科创板200":["588140","588230","588240","588270","588820","589200","589220","589320","589330","589460","589780","589820"],"上证科创板半导体材料设备主题":["588170","588710","589020"],"上证科创板芯片":["588200","588290","588750","588810","588890","588920","588990","589100","589130","589160","589190"],"上证科创板综合":["588520","588550","588670","588690","589000","589050","589060","589080","589280","589300","589500","589580","589600","589630","589660","589680","589770","589800","589860","589880","589890","589900","589990"],"上证科创板人工智能":["588730","588760","588790","588930","589010","589090","589110","589230","589310","589380","589410","589450","589520","589560"],"上证科创板芯片设计主题":["588780","589030","589070","589170","589210","589250","589260","589290","589350","589390","589400","589420","589430","589480"],"上证科创板新能源主题":["588830","588960","589960"],"上证科创板工业机械":["588850"],"上证智选科创板创新价值":["588910"],"上证科创板创新药":["589120","589720"],"上证智选科创板价值50策略":["589550"]};
var RESEARCH = {"generated_at":"2026-11-04T13:35:17","window":["2023-11-03","2026-11-03"],"train":["2023-11-03","2025-08-18"],"test":["2025-08-19","2026-11-03"],"train_days":435,"test_days":291,"horizon":5,"clusters":73,"cluster_thresh":0.5,"corr":{"mean":0.1013,"median":0.0556,"p95":0.3556,"gt06":0.0104},"picks":[["a040",0.03095,0.187,3.87,0.5814,17],["a054",0.02327,0.104,2.17,0.5163,63],["a024",0.02121,0.104,2.16,0.5186,46],["a095",0.01726,0.149,3.1,0.5721,7],["a036",0.01595,0.121,2.52,0.5628,40],["a076",0.01541,0.115,2.38,0.5326,5],["a063",0.01525,0.096,1.99,0.5442,42],["a059",0.01517,0.144,2.98,0.5651,9]],"ic":{"n":101,"neg":36,"rows":[["a018",-0.02611,-0.101,-5.24,0.5361,2671],["a032",0.02498,0.076,3.74,0.5207,2397],["a060",0.02298,0.079,4.08,0.5223,2673],["a044",0.02202,0.144,7.46,0.5499,2677],["a085",0.02059,0.114,5.8,0.531,2595],["a006",0.01877,0.096,4.96,0.5477,2673],["a039",-0.01865,-0.06,-2.94,0.5276,2369],["a040",0.01823,0.084,4.33,0.5481,2671],["a054",0.01811,0.063,3.29,0.5171,2696],["a014",0.01753,0.091,4.71,0.5357,2673],["a073",-0.017,-0.055,-2.83,0.519,2684],["a093",-0.01642,-0.092,-4.6,0.5361,2524],["a075",0.01607,0.119,6.16,0.5356,2696],["a098",0.01521,0.087,4.43,0.5379,2584],["a065",-0.01474,-0.071,-3.71,0.5256,2696],["a072",0.01443,0.083,4.21,0.5457,2562],["a052",-0.01399,-0.051,-2.49,0.5245,2387],["a043",0.01322,0.053,2.73,0.5326,2657],["a063",-0.01304,-0.056,-2.76,0.5165,2389],["a083",0.01289,0.055,2.84,0.5153,2680],["a019",-0.01278,-0.038,-1.84,0.512,2369],["a062",0.0122,0.069,3.58,0.5159,2696],["a079",0.01106,0.069,3.6,0.523,2696],["a087",-0.01098,-0.058,-3.02,0.5142,2684],["a070",-0.01078,-0.048,-2.42,0.5224,2588],["a026",0.01072,0.064,3.22,0.5319,2570],["a008",0.01056,0.032,1.65,0.5006,2663],["a016",0.01044,0.081,4.19,0.5432,2684],["a071",0.01003,0.065,3.36,0.5107,2663],["a036",0.00998,0.05,2.45,0.5297,2445],["a022",0.00987,0.055,2.84,0.5232,2655],["a057",0.00977,0.042,2.16,0.5032,2645],["a094",-0.0085,-0.05,-2.46,0.5151,2378],["a009",0.00846,0.026,1.36,0.5084,2693],["a064",-0.00826,-0.036,-1.89,0.5111,2696],["a030",0.00821,0.031,1.61,0.5021,2657],["a100",0.00792,0.03,1.52,0.5039,2584],["a055",0.00769,0.056,2.86,0.5177,2652],["a077",-0.00744,-0.043,-2.19,0.5243,2657],["a041",-0.00737,-0.04,-2.07,0.5219,2696],["a081",-0.00728,-0.048,-2.47,0.5082,2696],["a047",-0.00719,-0.023,-1.17,0.5175,2657],["a013",0.00715,0.054,2.79,0.5268,2684],["a046",0.00714,0.024,1.22,0.5072,2693],["a029",-0.00711,-0.023,-1.19,0.5024,2681],["a015",0.00675,0.054,2.68,0.5298,2482],["a049",0.00674,0.02,1.04,0.5009,2693],["a095",0.00668,0.042,2.18,0.507,2696],["a002",-0.00663,-0.042,-2.19,0.5172,2680],["a051",0.00642,0.019,1,0.5009,2693],["a012",0.00625,0.035,1.79,0.5113,2693],["a058",0.00609,0.041,2.12,0.5247,2668],["a003",0.00609,0.043,2.21,0.5318,2640],["a059",0.00607,0.04,2.06,0.5317,2654],["a033",0.00573,0.015,0.8,0.4937,2696],["a091",0.00558,0.038,1.94,0.5187,2626],["a086",-0.00529,-0.037,-1.86,0.5283,2548],["a061",0.00512,0.027,1.4,0.4874,2696],["a037",0.00509,0.018,0.9,0.4914,2444],["a067",0.00509,0.022,1.12,0.5096,2651],["a020",0.00506,0.019,0.99,0.5032,2693],["a053",0.00464,0.015,0.79,0.4964,2613],["a089",0.00462,0.02,1.02,0.5064,2654],["a034",0.00461,0.016,0.81,0.4987,2671],["a031",0.0046,0.022,1.14,0.5013,2645],["a088",0.00459,0.029,1.49,0.5194,2680],["a096",0.00455,0.036,1.83,0.5238,2518],["a010",0.00453,0.015,0.76,0.5058,2693],["a076",-0.0039,-0.025,-1.26,0.4979,2667],["a068",-0.00371,-0.032,-1.68,0.5006,2685],["a078",-0.00359,-0.021,-1.04,0.5025,2565],["a048",0.00355,0.018,0.85,0.5131,2368],["a025",0.00352,0.012,0.63,0.4994,2657],["a080",-0.00351,-0.02,-1.03,0.5103,2665],["a092",-0.00346,-0.021,-1.11,0.5056,2696],["a101",-0.00337,-0.011,-0.55,0.49,2696],["a004",0.00318,0.013,0.69,0.5119,2696],["a023",0.00311,0.011,0.58,0.507,2696],["a005",0.003,0.013,0.67,0.4961,2673],["a028",0.00297,0.015,0.78,0.5096,2653],["a038",-0.00284,-0.008,-0.43,0.5122,2696],["a084",-0.00275,-0.009,-0.44,0.4968,2522],["a027",0.00261,0.02,1.02,0.5148,2696],["a024",0.0026,0.01,0.51,0.4944,2686],["a017",-0.00246,-0.009,-0.45,0.5073,2657],["a082",-0.0022,-0.01,-0.5,0.4983,2663],["a050",0.00218,0.016,0.82,0.5155,2543],["a099",-0.0021,-0.013,-0.66,0.4933,2696],["a001",0.00193,0.007,0.35,0.5089,2653],["a035",0.00193,0.007,0.35,0.5087,2693],["a056",-0.00185,-0.007,-0.34,0.5081,2649],["a042",-0.00175,-0.007,-0.36,0.5122,2696],["a007",-0.00145,-0.006,-0.34,0.5101,2666],["a011",-0.00127,-0.007,-0.39,0.5045,2686],["a069",0.00116,0.006,0.3,0.5019,2654],["a021",0.00107,0.004,0.23,0.4844,2665],["a097",0.00105,0.006,0.23,0.4966,1325],["a066",-0.00101,-0.007,-0.35,0.5096,2345],["a090",0.00078,0.004,0.23,0.4958,2612],["a045",-0.00058,-0.004,-0.21,0.4957,2544],["a074",0.00039,0.003,0.13,0.5052,2696]]},"bt":[["8因子组合 多头",290,-0.1249,0.2096,-0.596,-0.2819,0.5,-0.00679,-0.0355],["8因子组合 多空",290,-0.0953,0.1421,-0.67,-0.1738,0.4724,null,null],["101因子等权 多头",290,-0.1243,0.2144,-0.58,-0.2653,0.5034,-0.01122,-0.0527],["101因子等权 多空",290,-0.1001,0.1404,-0.713,-0.1226,0.4931,null,null],["单因子a040 多头",290,-0.1392,0.2273,-0.612,-0.3144,0.5069,-0.02091,-0.123],["单因子a040 多空",290,-0.1622,0.1255,-1.293,-0.1927,0.4828,null,null],["全市场等权 多头",291,0.0162,0.1959,0.083,-0.1917,0.512,null,null]]};
var ALPHA_META = {"a001":{"nm":"恐慌位置","ds":"近 5 日里「恐慌度」最极端的是哪一天。下跌日用 20 日波动率、上涨日用收盘价，再平方放大差距，取期间位置——位置越靠后说明恐慌刚刚发生。","f":"inner = ((returns < 0) ? ts_stddev(returns, 20) : close)\\n→ rank(ts_argmax(signedpower(inner, 2), 5))"},"a002":{"nm":"量变背离","ds":"成交量两日变化与日内涨跌的负相关。放量却收阴、缩量却收阳时因子走高，赌的是量价不同步之后的回归。","f":"→ −1 × ts_corr(rank(delta(log(volume), 2)), rank((close − open) ÷ open), 6)"},"a003":{"nm":"开盘量与价","ds":"开盘价排名与成交量排名的 10 日负相关。开盘越贵成交越少的标的得分越高。","f":"→ −1 × ts_corr(rank(open), rank(volume), 10)"},"a004":{"nm":"低价时点","ds":"最低价排名在过去 9 日中的位置，取负。价格创近期新低时因子走高。","f":"→ −1 × ts_rank(rank(low), 9)"},"a005":{"nm":"开盘离均价","ds":"开盘价相对 10 日 VWAP 均值的偏离，乘以收盘价偏离 VWAP 的幅度。两个偏离同向时信号被放大。","f":"→ rank((open − (ts_sum(vwap, 10) ÷ 10))) × (−1 × abs(rank((close − vwap))))"},"a006":{"nm":"开盘量能","ds":"开盘价与成交量的 10 日相关性取负。开盘价推高但量跟不上时得分高。","f":"→ −1 × ts_corr(open, volume, 10)"},"a007":{"nm":"放量后的七天动量","ds":"仅当成交量高于 20 日均量时生效：7 日涨跌幅的绝对值在 60 日中的分位，再按涨跌方向定符号。放量上涨得分低、放量下跌得分高。","f":"adv20 = adv(amount, 20)\\nd7 = delta(close, 7)\\n→ ((adv20 < volume) ? ((−1 × ts_rank(abs(d7), 60)) × sign(d7)) : −1.0)"},"a008":{"nm":"五日量价合成","ds":"开盘价和与 5 日收益率和的乘积，与 10 日前的同值比较取负。衡量量价配合程度的边际变化。","f":"x = ts_sum(open, 5) × ts_sum(returns, 5)\\n→ −1 × rank((x − delay(x, 10)))"},"a009":{"nm":"价差连续性","ds":"单日价差连续 5 日在同向时顺势取值，方向反转时反号——本质是在判断短期趋势是否还在延续。","f":"d1 = delta(close, 1)\\n→ ((ts_min(d1, 5) > 0) ? d1 : ((ts_max(d1, 5) < 0) ? d1 : (−1 × d1)))"},"a010":{"nm":"价差连续性（4日）","ds":"同 a009，但只用 4 日窗口判断价差是否连续同向，节奏更快、换手更高。","f":"d1 = delta(close, 1)\\n→ rank(((ts_min(d1, 4) > 0) ? d1 : ((ts_max(d1, 4) < 0) ? d1 : (−1 × d1))))"},"a011":{"nm":"VWAP 偏离极值","ds":"近 3 日 VWAP 减收盘的最大值与最小值之和，再乘以成交量 3 日变化。偏离越大、放量越猛，信号越强。","f":"spread = vwap − close\\n→ (rank(ts_max(spread, 3)) + rank(ts_min(spread, 3))) × rank(delta(volume, 3))"},"a012":{"nm":"量价反向","ds":"成交量变化的方向乘以收盘价变化的反号。放量下跌得正分，放量上涨得负分。","f":"→ sign(delta(volume, 1)) × (−1 × delta(close, 1))"},"a013":{"nm":"收盘量协方差","ds":"收盘价排名与成交量排名的 5 日协方差取负。量价同向变动时因子走低。","f":"→ −1 × rank(ts_cov(rank(close), rank(volume), 5))"},"a014":{"nm":"收益变化 × 开盘量能","ds":"3 日收益率变化的排名，乘以开盘价与成交量的 10 日相关性。前半看动能拐点，后半看量价配合。","f":"→ (−1 × rank(delta(returns, 3))) × ts_corr(open, volume, 10)"},"a015":{"nm":"高价量相关累积","ds":"最高价与成交量排名的 3 日相关性，做排名后累加 3 日，取负。","f":"→ −1 × ts_sum(rank(ts_corr(rank(high), rank(volume), 3)), 3)"},"a016":{"nm":"高价量协方差","ds":"最高价排名与成交量排名的 5 日协方差取负。高位放量被视为负面信号。","f":"→ −1 × rank(ts_cov(rank(high), rank(volume), 5))"},"a017":{"nm":"三重压制","ds":"收盘价时序分位、二阶价格变化、相对成交量分位三项连乘取负。任一项弱则整体弱，是典型的多条件共振因子。","f":"adv20 = adv(amount, 20)\\n→ ((−1 × rank(ts_rank(close, 10))) × rank(delta(delta(close, 1), 1))) × rank(ts_rank(volume ÷ adv20, 5))"},"a018":{"nm":"日内振幅背离","ds":"5 日振幅的均值加上当日涨跌，再加收盘与开盘的 10 日相关性，整体取负排名。振幅大且量价背离时得分低。","f":"→ −1 × rank(((ts_stddev(abs(close − open), 5) + (close − open)) + ts_corr(close, open, 10)))"},"a019":{"nm":"长期收益斜率","ds":"7 日价格变化的方向，乘以 250 日收益率累积的排名。短期方向与长期强度同时为正才给出强信号。","f":"→ (−1 × sign(((close − delay(close, 7)) + delta(close, 7)))) × (1 + rank((1 + ts_sum(returns, 250))))"},"a020":{"nm":"开盘跳空三重","ds":"开盘价相对昨日高、收、低三个价位的缺口连乘取负。三个缺口同向时信号最强。","f":"→ ((−1 × rank((open − delay(high, 1)))) × rank((open − delay(close, 1)))) × rank((open − delay(low, 1)))"},"a021":{"nm":"多条件判定","ds":"由若干个价格、成交量、均价条件组合成 +1/−1 的离散信号，条件都不满足时默认 −1。","f":"adv20 = adv(amount, 20)\\nvr = volume ÷ adv20\\ncond1 = (((ts_sum(close, 8) ÷ 8) + ts_stddev(close, 8)) < (ts_sum(close, 2) ÷ 2))\\ncond2 = ((ts_sum(close, 2) ÷ 2) < ((ts_sum(close, 8) ÷ 8) − ts_stddev(close, 8)))\\ncond3 = (vr ≥ 1)\\n→ (cond1 ? −1.0 : (cond2 ? 1.0 : (cond3 ? 1.0 : −1.0)))"},"a022":{"nm":"量价相关变化 × 波动","ds":"高价与成交量 5 日相关性的 5 日变化，乘以 20 日收盘波动率的排名，取负。","f":"→ −1 × (delta(ts_corr(high, volume, 5), 5) × rank(ts_stddev(close, 20)))"},"a023":{"nm":"高价突破","ds":"收盘价站上 20 日均高价时，取 2 日高价变化的反向；否则记 0。只在高位突破时给信号。","f":"→ (((ts_sum(high, 20) ÷ 20) < high) ? (−1 × delta(high, 2)) : 0.0)"},"a024":{"nm":"长期弱势判定","ds":"100 日均价相对 100 日前的涨幅不超过 5% 时，看当前价离 100 日最低有多远；否则看 3 日价格变化。区分「长期横盘」与「仍在下跌」。","f":"x = delta((ts_sum(close, 100) ÷ 100), 100) ÷ delay(close, 100)\\n→ ((x ≤ 0.05) ? (−1 × (close − ts_min(close, 100))) : (−1 × delta(close, 3)))"},"a025":{"nm":"量价负向加权","ds":"收益率、20 日均成交额、VWAP、日内回落幅度四者连乘取负排名。成交量越大、日内回落越深，得分越低。","f":"→ rank(((((−1 × returns) × adv(amount, 20)) × vwap) × (high − close)))"},"a026":{"nm":"量价分位相关极值","ds":"成交量 5 日分位与高价 5 日分位的相关性，取 3 日最大值再取负。","f":"→ −1 × ts_max(ts_corr(ts_rank(volume, 5), ts_rank(high, 5), 5), 3)"},"a027":{"nm":"缩量判定","ds":"5 日成交量之和的 1/20 高于当日量时记 −1，否则 +1。极简的放量/缩量二值信号。","f":"cond = (rank((ts_sum(ts_corr(rank(volume), rank(vwap), 6), 2) ÷ 2.0)) > 0.5)\\n→ (cond ? −1.0 : 1.0)"},"a028":{"nm":"均价低位","ds":"20 日均成交额与最低价的 5 日相关性，加上日内中价与收盘的差，整体缩放。均价托底时得分高。","f":"→ scale(((ts_corr(adv(amount, 20), low, 5) + ((high + low) ÷ 2)) − close))"},"a029":{"nm":"分层动量叠加","ds":"把多层排名、对数、连乘嵌套后取 5 日最小值，再叠加 6 日前收益的反向分位。论文里结构最绕的因子之一，结果仍是动量类信号。","f":"x = rank(rank((−1 × rank(delta((close − 1), 5)))))\\npart = ts_product(rank(rank(scale(log(ts_sum(ts_min(x, 2), 1))))), 1)\\n→ min_(part, 5) + ts_rank(delay((−1 × returns), 6), 5)"},"a030":{"nm":"量能转移","ds":"(1 − 5日与20日价格变化方向的排名) 乘以 5 日量占 20 日量的比重。资金正在集中而非分散时得分高。","f":"sgn = (sign((close − delay(close, 1))) + sign((delay(close, 1) − delay(close, 2)))) + sign((delay(close, 2) − delay(close, 3)))\\n→ ((1.0 − rank(sgn)) × ts_sum(volume, 5)) ÷ ts_sum(volume, 20)"},"a031":{"nm":"加权量价合成","ds":"三段加权：量价衰减相关的排名、价格衰减变化、低量惩罚，线性合成后取反向。","f":"part1 = rank(rank(rank(decay_linear((−1 × rank(rank(delta(close, 10)))), 10))))\\npart2 = rank((−1 × delta(close, 3)))\\npart3 = sign(scale(ts_corr(adv(amount, 20), low, 12)))\\n→ (part1 + part2) + part3"},"a032":{"nm":"均线偏离 + 长周期量价","ds":"7 日均价与收盘的偏离，加上 20 倍 VWAP 与 5 日前收盘的 230 日相关性。后者捕捉「超长期」量价关系，是全集里窗口最长的因子。","f":"→ scale(((ts_sum(close, 7) ÷ 7) − close)) + (20 × scale(ts_corr(vwap, delay(close, 5), 230)))"},"a033":{"nm":"开盘折价","ds":"开盘价相对收盘价的比例取负排名。开盘低于收盘（低开高走）时得分高。","f":"→ rank((−1 × (1 − open ÷ close)))"},"a034":{"nm":"波动比与价格变化","ds":"2 日与 5 日波动率之比，加上价格日变化的排名，合成后排名。短期波动突然收缩时得分高。","f":"→ rank(((1 − rank(ts_stddev(returns, 2) ÷ ts_stddev(returns, 5))) + (1 − rank(delta(close, 1)))))"},"a035":{"nm":"量价分位三重","ds":"成交量 32 日分位 × (1 − 日内振幅 16 日分位) × (1 − 收益率 32 日分位)。三者都低时得分高，是「平静」信号。","f":"→ (ts_rank(volume, 32) × (1 − ts_rank(((close + high) − low), 16))) × (1 − ts_rank(returns, 32))"},"a036":{"nm":"四段加权动量","ds":"2.21×量价相关排名 + 0.7×日内回落排名 + 0.73×短期动量排名 + 成交量加权。论文给出的权重，偏向量价配合。","f":"adv20 = adv(amount, 20)\\n→ ((((2.21 × rank(ts_corr((close − open), delay(volume, 1), 15))) + (0.7 × rank((open − close)))) + (0.73 × rank(ts_rank(delay((−1 × returns), 6), 5)))) + rank(abs(ts_corr(vwap, adv20, 6)))) + (0.6 × rank((((ts_sum(close, 200) ÷ 200) − open) × (close − open))))"},"a037":{"nm":"日内回落与长期相关","ds":"前一日 (开盘−收盘) 与收盘价的 200 日相关性排名，加上当日日内回落排名。","f":"→ rank(ts_corr(delay((open − close), 1), close, 200)) + rank((open − close))"},"a038":{"nm":"收盘分位 × 开收比","ds":"收盘价 10 日分位的排名，乘以收盘/开盘比值的排名，取负。","f":"→ (−1 × rank(ts_rank(close, 10))) × rank(close ÷ open)"},"a039":{"nm":"长期趋势 × 量能衰减","ds":"7 日价格变化 × (1 − 相对成交量的衰减排名)，再乘以 250 日累计收益。长周期动量与资金流入同时成立才有强信号。","f":"adv20 = adv(amount, 20)\\n→ (−1 × rank((delta(close, 7) × (1 − rank(decay_linear(volume ÷ adv20, 9)))))) × (1 + rank(ts_sum(returns, 250)))"},"a040":{"nm":"高价波动 × 量价背离","ds":"最高价 10 日波动率的排名，乘以高低价与成交量的 10 日相关性，取负。","f":"→ (−1 × rank(ts_stddev(high, 10))) × ts_corr(high, volume, 10)"},"a041":{"nm":"几何均价偏离","ds":"最高价与最低价的几何平均减去 VWAP。价格中枢高于成交均价时为正。","f":"→ np.sqrt((high × low)) − vwap"},"a042":{"nm":"VWAP 相对位置","ds":"VWAP 减收盘与 VWAP 加收盘两个排名之比。收盘远低于 VWAP 时得分高。","f":"→ rank((vwap − close)) ÷ rank((vwap + close))"},"a043":{"nm":"量能分位 × 跌幅分位","ds":"相对成交量 20 日分位，乘以 7 日跌幅的 8 日分位。放量下跌时信号最强。","f":"→ ts_rank(volume ÷ adv(amount, 20), 20) × ts_rank((−1 × delta(close, 7)), 8)"},"a044":{"nm":"高价量相关","ds":"最高价与成交量排名的 5 日相关性取负。","f":"→ −1 × ts_corr(high, rank(volume), 5)"},"a045":{"nm":"三重量价结构","ds":"5 日前收盘的 20 日均价排名 × 收盘与成交量的 2 日相关 × 短期与长期均价的相关排名，取负。","f":"→ −1 × ((rank((ts_sum(delay(close, 5), 20) ÷ 20)) × ts_corr(close, volume, 2)) × rank(ts_corr(ts_sum(close, 5), ts_sum(close, 20), 2)))"},"a046":{"nm":"日内位置分档","ds":"用收盘价在日内区间的位置分三档：高位给负、低位给正、中间用当日价格变化取反。区间用 2 日数据算。","f":"x = ((delay(close, 20) − delay(close, 10)) ÷ 10) − ((delay(close, 10) − close) ÷ 10)\\n→ ((x > 0.25) ? −1.0 : ((x < 0) ? 1.0 : (−1 × (close − delay(close, 1)))))"},"a047":{"nm":"量能加权反转","ds":"收盘倒数 × 相对量 × 高价相对回落，再减去 VWAP 的 5 日变化。","f":"adv20 = adv(amount, 20)\\ninner = ((rank((1 ÷ close)) × volume) ÷ adv20) ÷ (ts_sum(high, 5) ÷ 5) × (high × rank((high − close)))\\n→ inner − rank((vwap − delay(vwap, 5)))"},"a048":{"nm":"行业中性量价","ds":"价格二阶变化与 250 日相关的乘积，先做行业中性化（这里用资产类别代理）再除以波动率。全集里唯一显式做中性化的因子。","f":"num = ts_corr(delta(close, 1), delta(delay(close, 1), 1), 250) × delta(close, 1)\\nnum = indneutralize(num ÷ close, asset_class)\\nden = ts_sum(((delta(close, 1) ÷ delay(close, 1)) ^ 2), 250)\\n→ num ÷ den"},"a049":{"nm":"跌破均线","ds":"5 日均价相对 5 日前跌破 10% 时记 +1，否则取当日价格变化的反向。赌超跌反弹。","f":"x = ((delay(close, 20) − delay(close, 10)) ÷ 10) − ((delay(close, 10) − close) ÷ 10)\\n→ ((x < −0.1) ? 1.0 : (−1 × (close − delay(close, 1))))"},"a050":{"nm":"量价相关峰值","ds":"成交量排名与 VWAP 排名 5 日相关性的排名，取 5 日最大值再取负。","f":"→ −1 × ts_max(rank(ts_corr(rank(volume), rank(vwap), 5)), 5)"},"a051":{"nm":"跌破均线（5%）","ds":"同 a049，但阈值放宽到 −5%，触发更频繁。","f":"x = ((delay(close, 20) − delay(close, 10)) ÷ 10) − ((delay(close, 10) − close) ÷ 10)\\n→ ((x < −0.05) ? 1.0 : (−1 × (close − delay(close, 1))))"},"a052":{"nm":"低位反抽 × 长期收益","ds":"5 日最低价的变化，乘以 220 日累计收益的排名，再乘成交量分位。低位放量反抽时得分高。","f":"→ (((−1 × ts_min(low, 5)) + delay(ts_min(low, 5), 5)) × rank(((ts_sum(returns, 240) − ts_sum(returns, 20)) ÷ 220))) × ts_rank(volume, 5)"},"a053":{"nm":"日内位置变化","ds":"收盘价在日内区间中的相对位置，取 9 日变化的反向。位置快速上移时得分低。","f":"→ −1 × delta(((close − low) − (high − close)) ÷ (close − low), 9)"},"a054":{"nm":"价格幂次比","ds":"(低−收)×开盘^5 ÷ ((低−高)×收盘^5)。用五次幂放大开收盘差异，是全集里唯一带高次幂的因子。","f":"→ ((−1 × (low − close)) × (open ^ 5)) ÷ ((low − high) × (close ^ 5))"},"a055":{"nm":"区间位置与量","ds":"收盘在 12 日高低区间中的位置排名，与成交量排名做 6 日相关取负。","f":"rng = ts_max(high, 12) − ts_min(low, 12)\\n→ −1 × ts_corr(rank((close − ts_min(low, 12)) ÷ rng), rank(volume), 6)"},"a056":{"nm":"短长收益比 × 量价","ds":"10 日收益与 6 日收益之比排名，乘以收益率×成交额的排名，取负。","f":"→ −1 × (rank(ts_sum(returns, 10) ÷ ts_sum(ts_sum(returns, 2), 3)) × rank((returns × amount)))"},"a057":{"nm":"收盘离 VWAP","ds":"收盘价减 VWAP，除以收盘 30 日极值位置的衰减排名，取负。","f":"→ −1 × (close − vwap) ÷ decay_linear(rank(ts_argmax(close, 30)), 2)"},"a058":{"nm":"中性化 VWAP 量能","ds":"VWAP 做行业中性化后与成交量的 4 日相关，衰减加权后取 6 日分位，再取负。","f":"→ −1 × ts_rank(decay_linear(ts_corr(indneutralize(vwap, asset_class), volume, 4), 8), 6)"},"a059":{"nm":"中性化 VWAP 量能（加权）","ds":"同 a058，但 VWAP 先按 0.728 的权重与自身混合一次，衰减窗口从 8 拉长到 16。","f":"k = 0.728317\\n→ −1 × ts_rank(decay_linear(ts_corr(indneutralize(((vwap × k) + (vwap × (1 − k))), asset_class), volume, 4), 16), 8)"},"a060":{"nm":"日内位置量能","ds":"日内位置乘成交量后的排名缩放，减去收盘 10 日极值位置的排名缩放，取负。","f":"inner = ((close − low) − (high − close)) ÷ (high − low) × volume\\n→ −1 × ((2 × scale(rank(inner))) − scale(rank(ts_argmax(close, 10))))"},"a061":{"nm":"VWAP 低位","ds":"VWAP 离 16 日最低的距离排名，低于 VWAP 与 180 日均额的相关排名时记 1。","f":"→ (rank((vwap − ts_min(vwap, 16))) < rank(ts_corr(vwap, adv(amount, 180), 18)))"},"a062":{"nm":"多重排名比较","ds":"把 VWAP、均价、成交量、开盘价的多组排名做大小比较，输出 0/1 信号取负。","f":"cond = (rank(ts_corr(vwap, ts_sum(adv(amount, 20), 22), 10)) < rank(((rank(open) + rank(open)) < (rank(((high + low) ÷ 2)) + rank(high)))))\\n→ −1.0 × cond"},"a063":{"nm":"中性化价格变化差","ds":"收盘做行业中性化后的 2 日变化衰减排名，减去开盘价中性化后的同项，取负。","f":"k = 0.318108\\np1 = rank(decay_linear(delta(indneutralize(close, asset_class), 2), 8))\\np2 = rank(decay_linear(ts_corr(((vwap × k) + (open × (1 − k))), ts_sum(adv(amount, 180), 37), 14), 12))\\n→ −1 × (p1 − p2)"},"a064":{"nm":"加权开低 vs 均额","ds":"开盘与最低价加权后与 120 日均额的相关排名，低于日内中价与 15 日均额的相关排名时记 1，取负。","f":"k = 0.178404\\np1 = rank(ts_corr(ts_sum(((open × k) + (low × (1 − k))), 13), ts_sum(adv(amount, 120), 13), 17))\\np2 = rank(delta(((((high + low) ÷ 2) × k) + (vwap × (1 − k))), 4))\\n→ −1.0 × (p1 < p2)"},"a065":{"nm":"开盘 VWAP 加权","ds":"开盘与 VWAP 加权后与 60 日均额求相关，与最低价 VWAP 加权版本比较，输出 0/1。","f":"k = 0.00817205\\np1 = rank(ts_corr(((open × k) + (vwap × (1 − k))), ts_sum(adv(amount, 60), 9), 6))\\np2 = rank((open − ts_min(open, 14)))\\n→ −1.0 × (p1 < p2)"},"a066":{"nm":"VWAP 变化 + 位置","ds":"VWAP 4 日变化的衰减排名，加上日内位置相对 VWAP 的分位，取负。","f":"p1 = rank(decay_linear(delta(vwap, 4), 7))\\np2 = ts_rank(decay_linear((low − vwap) ÷ (open − ((high + low) ÷ 2)), 11), 7)\\n→ −1 × (p1 + p2)"},"a067":{"nm":"高价抬升 × 中性化量能","ds":"最高价相对 2 日最低的抬升排名，与中性化 VWAP 和均额相关的排名做幂运算，取负。","f":"p1 = rank((high − ts_min(high, 2)))\\np2 = rank(ts_corr(indneutralize(vwap, asset_class), indneutralize(adv(amount, 20), asset_class), 6))\\n→ −1 × (p1 ^ p2)"},"a068":{"nm":"高价量相关 vs 加权价","ds":"高价与 15 日均额相关的时序分位，低于收盘与最低价加权价的衰减变化排名时记 1，取负。","f":"p1 = ts_rank(ts_corr(rank(high), rank(adv(amount, 15)), 9), 14)\\np2 = rank(delta(((close × 0.518371) + (low × (1 − 0.518371))), 1))\\n→ −1.0 × (p1 < p2)"},"a069":{"nm":"中性化 VWAP 极值","ds":"中性化 VWAP 的 3 日变化 5 日最大值排名，与收盘和最低价加权后的相关性排名做幂运算，取负。","f":"p1 = rank(ts_max(delta(indneutralize(vwap, asset_class), 3), 5))\\np2 = ts_rank(ts_corr(((close × 0.490655) + (vwap × (1 − 0.490655))), adv(amount, 20), 5), 9)\\n→ −1 × (p1 ^ p2)"},"a070":{"nm":"VWAP 变化 × 中性化相关","ds":"VWAP 日变化排名，与中性化收盘和 50 日均额相关的分位做幂运算，取负。","f":"p1 = rank(delta(vwap, 1))\\np2 = ts_rank(ts_corr(indneutralize(close, asset_class), adv(amount, 50), 18), 18)\\n→ −1 × (p1 ^ p2)"},"a071":{"nm":"双分量取大","ds":"收盘与均额相关的衰减分位，与收盘分位和最低价相关的衰减分位，取较大者。","f":"p1 = ts_rank(decay_linear(ts_corr(ts_rank(close, 3), ts_rank(adv(amount, 180), 12), 18), 4), 16)\\np2 = ts_rank(decay_linear((rank(((low + open) − (2 × vwap))) ^ 2), 16), 4)\\n→ max_(p1, p2)"},"a072":{"nm":"日内中价 vs 最低价","ds":"日内中价与 40 日均额相关，除以最低价与均额相关，比值型因子。","f":"p1 = rank(decay_linear(ts_corr(((high + low) ÷ 2), adv(amount, 40), 9), 10))\\np2 = rank(decay_linear(ts_corr(ts_rank(vwap, 4), ts_rank(volume, 19), 7), 3))\\n→ p1 ÷ p2"},"a073":{"nm":"VWAP 变化最值","ds":"VWAP 5 日变化的衰减排名，与开盘最低加权价的分位，取较大者再取负。","f":"p1 = rank(decay_linear(delta(vwap, 5), 3))\\nk = 0.147155\\nx = (open × k) + (low × (1 − k))\\np2 = ts_rank(decay_linear((delta(x, 2) ÷ x × −1), 3), 17)\\n→ −1 × max_(p1, p2)"},"a074":{"nm":"收盘 vs 加权高价","ds":"收盘与 30 日均额的相关排名，低于高价与 VWAP 加权后的相关排名时记 1，取负。","f":"p1 = rank(ts_corr(close, ts_sum(adv(amount, 30), 37), 15))\\np2 = rank(ts_corr(rank(((high × 0.0261661) + (vwap × (1 − 0.0261661)))), rank(volume), 11))\\n→ −1.0 × (p1 < p2)"},"a075":{"nm":"VWAP 量比 vs 低价量比","ds":"VWAP 与成交量的 4 日相关排名，低于低价与 50 日均额相关排名时记 1。","f":"→ (rank(ts_corr(vwap, volume, 4)) < rank(ts_corr(rank(low), rank(adv(amount, 50)), 12)))"},"a076":{"nm":"VWAP 变化（双版本）","ds":"VWAP 日变化衰减排名，与中性化低价和均额相关的分位，取较大者取负。","f":"p1 = rank(decay_linear(delta(vwap, 1), 12))\\np2 = ts_rank(decay_linear(ts_rank(ts_corr(indneutralize(low, asset_class), adv(amount, 81), 8), 20), 17), 19)\\n→ −1 × max_(p1, p2)"},"a077":{"nm":"双衰减取小","ds":"日内中价相关组合与低价 VWAP 组合的衰减排名，取较小者。","f":"p1 = rank(decay_linear(((((high + low) ÷ 2) + high) − (vwap + high)), 20))\\np2 = rank(decay_linear(ts_corr(((high + low) ÷ 2), adv(amount, 40), 3), 6))\\n→ min_(p1, p2)"},"a078":{"nm":"低价 VWAP 加权幂","ds":"低价与 VWAP 加权后与 40 日均额相关，与日内中价相关做幂运算。","f":"k = 0.352233\\np1 = rank(ts_corr(ts_sum(((low × k) + (vwap × (1 − k))), 20), ts_sum(adv(amount, 40), 20), 7))\\np2 = rank(ts_corr(rank(vwap), rank(volume), 6))\\n→ p1 ^ p2"},"a079":{"nm":"中性化价格分位","ds":"中性化收盘低价加权价的日变化排名，低于 VWAP 分位与均额相关的分位时记 1。","f":"p1 = rank(delta(indneutralize(((close × 0.60733) + (open × (1 − 0.60733))), asset_class), 1))\\np2 = rank(ts_corr(ts_rank(vwap, 4), ts_rank(adv(amount, 150), 9), 15))\\n→ 1.0 × (p1 < p2)"},"a080":{"nm":"量价一致性的分位","ds":"收盘与成交量 5 日相关，做 18 日分位后再按成交量分位调整，取负。","f":"k = 0.868128\\np1 = rank(sign(delta(indneutralize(((open × k) + (high × (1 − k))), asset_class), 4)))\\np2 = ts_rank(ts_corr(high, adv(amount, 10), 5), 6)\\n→ −1 × (p1 ^ p2)"},"a081":{"nm":"VWAP 与均额（8日）","ds":"VWAP 与 10 日均额 8 日相关的四次幂排名，低于 VWAP 与成交量相关排名时记 1，取负。","f":"p1 = rank(log(ts_product(rank((rank(ts_corr(vwap, ts_sum(adv(amount, 10), 50), 8)) ^ 4)), 15)))\\np2 = rank(ts_corr(rank(vwap), rank(volume), 5))\\n→ −1.0 × (p1 < p2)"},"a082":{"nm":"开盘变化 vs 量价","ds":"开盘价日变化衰减排名，与收盘量价相关的衰减排名，取较小者取负。","f":"p1 = rank(decay_linear(delta(open, 1), 15))\\np2 = ts_rank(decay_linear(ts_corr(indneutralize(volume, asset_class), open, 17), 7), 13)\\n→ −1 × min_(p1, p2)"},"a083":{"nm":"振幅比 × 量","ds":"日内振幅占 5 日均价比例的 2 日滞后排名，乘以成交量排名，再除以振幅与 VWAP 偏离之比。","f":"x = (high − low) ÷ (ts_sum(close, 5) ÷ 5)\\n→ (rank(delay(x, 2)) × rank(rank(volume))) ÷ x ÷ (vwap − close)"},"a084":{"nm":"VWAP 极值分位幂","ds":"VWAP 距 15 日最高的分位，以价格 5 日变化为指数做幂运算。符号随价格变化翻转，是全集里最敏感的一个。","f":"p1 = signedpower(ts_rank((vwap − ts_max(vwap, 15)), 21), delta(close, 5))\\n→ p1"},"a085":{"nm":"高价权重相关","ds":"高价与收盘加权后与 30 日均额相关，再以高价分位与成交量分位相关的分位为指数。","f":"p1 = rank(ts_corr(((high × 0.876703) + (close × (1 − 0.876703))), adv(amount, 30), 10))\\np2 = rank(ts_corr(ts_rank(((high + low) ÷ 2), 4), ts_rank(volume, 10), 7))\\n→ p1 ^ p2"},"a086":{"nm":"收盘均额相关分位","ds":"收盘与 15 日均额 6 日相关的 20 日分位，低于开盘收盘和与 VWAP 和之差的排名时记 1，取负。","f":"p1 = ts_rank(ts_corr(close, ts_sum(adv(amount, 20), 15), 6), 20)\\np2 = rank(((open + close) − (vwap + open)))\\n→ −1.0 × (p1 < p2)"},"a087":{"nm":"加权价衰减差","ds":"收盘 VWAP 加权价的衰减变化排名，减去中性化 VWAP 与均额相关的衰减分位，取较大者再取负。","f":"p1 = rank(decay_linear(delta(((close × 0.369701) + (vwap × (1 − 0.369701))), 2), 3))\\np2 = ts_rank(decay_linear(abs(ts_corr(indneutralize(adv(amount, 81), asset_class), close, 13)), 5), 14)\\n→ −1 × max_(p1, p2)"},"a088":{"nm":"开低高收组合","ds":"开盘与最低价排名之和，减去高价与收盘排名之和，衰减后与收盘分位比较，取较小者。","f":"p1 = rank(decay_linear((((rank(open) + rank(low)) − rank(high)) − rank(close)), 8))\\np2 = ts_rank(decay_linear(ts_corr(ts_rank(close, 8), ts_rank(adv(amount, 60), 21), 8), 7), 3)\\n→ min_(p1, p2)"},"a089":{"nm":"低价均额 vs 中性化 VWAP","ds":"低价与 10 日均额相关的衰减排名，减去中性化 VWAP 变化的衰减分位，取负。","f":"p1 = ts_rank(decay_linear(ts_corr(low, adv(amount, 10), 7), 6), 4)\\np2 = ts_rank(decay_linear(delta(indneutralize(vwap, asset_class), 3), 10), 15)\\n→ p1 − p2"},"a090":{"nm":"收盘极值 vs 低价相关","ds":"收盘距 5 日最高的排名，低于低价与 40 日均额相关排名时记 1，取负。","f":"p1 = rank((close − ts_max(close, 5)))\\np2 = ts_rank(ts_corr(indneutralize(adv(amount, 40), asset_class), low, 5), 3)\\n→ −1 × (p1 ^ p2)"},"a091":{"nm":"双重衰减比较","ds":"收盘成交量相关的双层衰减分位，低于 VWAP 与 30 日均额相关的衰减排名时记 1，取负。","f":"p1 = ts_rank(decay_linear(decay_linear(ts_corr(indneutralize(close, asset_class), volume, 10), 16), 4), 5)\\np2 = rank(decay_linear(ts_corr(vwap, adv(amount, 30), 4), 3))\\n→ −1 × (p1 − p2)"},"a092":{"nm":"日内中价条件取值","ds":"日内中价低于开盘低价组合时取最低价，否则取中价，衰减后与低价相关分位取较小者。","f":"p1 = ts_rank(decay_linear(((((high + low) ÷ 2) + close) < (low + open)), 15), 19)\\np2 = ts_rank(decay_linear(ts_corr(rank(low), rank(adv(amount, 30)), 8), 7), 7)\\n→ min_(p1, p2)"},"a093":{"nm":"中性化 VWAP 长窗口","ds":"中性化 VWAP 与 81 日均额 17 日相关，衰减 20 日后再取 8 日分位，取负。","f":"p1 = ts_rank(decay_linear(ts_corr(indneutralize(vwap, asset_class), adv(amount, 81), 17), 20), 8)\\np2 = rank(decay_linear(delta(((close × 0.524434) + (vwap × (1 − 0.524434))), 3), 16))\\n→ p1 ÷ p2"},"a094":{"nm":"VWAP 极值幂","ds":"VWAP 距 12 日最低的排名，以 VWAP 分位与均额相关的分位为指数做幂运算，取负。","f":"p1 = rank((vwap − ts_min(vwap, 12)))\\np2 = ts_rank(ts_corr(ts_rank(vwap, 20), ts_rank(adv(amount, 60), 4), 18), 3)\\n→ −1 × (p1 ^ p2)"},"a095":{"nm":"振幅比 vs 低价相关","ds":"日内振幅占 5 日均价的衰减分位，低于低价与 40 日均额相关的衰减分位时记 1，取负。","f":"p1 = rank((open − ts_min(open, 12)))\\np2 = ts_rank((rank(ts_corr(ts_sum(((high + low) ÷ 2), 19), ts_sum(adv(amount, 40), 19), 13)) ^ 5), 12)\\n→ 1.0 × (p1 < p2)"},"a096":{"nm":"量价与极值取大","ds":"VWAP 成交量相关的衰减分位，与收盘分位和均额相关的极值分位，取较大者取负。","f":"p1 = ts_rank(decay_linear(ts_corr(rank(vwap), rank(volume), 4), 4), 8)\\np2 = ts_rank(decay_linear(ts_argmax(ts_corr(ts_rank(close, 7), ts_rank(adv(amount, 60), 4), 4), 13), 14), 13)\\n→ −1 × max_(p1, p2)"},"a097":{"nm":"中性化低价衰减差","ds":"中性化低价 VWAP 加权价的衰减变化排名，减去低价分位与均额相关的极值分位，取负。","f":"p1 = rank(decay_linear(delta(indneutralize(((low × 0.721001) + (vwap × (1 − 0.721001))), asset_class), 3), 20))\\np2 = ts_rank(decay_linear(ts_rank(ts_corr(ts_rank(low, 8), ts_rank(adv(amount, 60), 17), 5), 19), 16), 7)\\n→ −1 × (p1 − p2)"},"a098":{"nm":"VWAP 均额 + 开盘极值","ds":"VWAP 与 5 日均额相关的衰减分位取负，再减去开盘价与 15 日均额相关极值的分位。","f":"p1 = rank(decay_linear(ts_corr(vwap, ts_sum(adv(amount, 5), 26), 5), 7))\\np2 = rank(decay_linear(ts_rank(ts_argmin(ts_corr(rank(open), rank(adv(amount, 15)), 21), 9), 7), 8))\\n→ p1 − p2"},"a099":{"nm":"中价 vs 低价量","ds":"日内中价的 20 日均值与 60 日均额相关的排名，低于低价与成交量相关排名时记 1，取负。","f":"p1 = rank(ts_corr(ts_sum(((high + low) ÷ 2), 20), ts_sum(adv(amount, 60), 20), 9))\\np2 = rank(ts_corr(low, volume, 6))\\n→ −1.0 × (p1 < p2)"},"a100":{"nm":"日内位置量能（放大）","ds":"日内位置乘成交量的排名缩放 ×1.5 取负，减去 VWAP 与 5 日均额相关的缩放。","f":"inner = ((close − low) − (high − close)) ÷ (high − low) × volume\\np1 = scale(indneutralize(indneutralize(rank(inner), asset_class), asset_class))\\np2 = scale(indneutralize((ts_corr(close, rank(adv(amount, 20)), 5) − rank(ts_argmin(close, 30))), asset_class))\\n→ (−1 × ((1.5 × p1) − p2)) × volume ÷ adv(amount, 20)"},"a101":{"nm":"日内涨跌幅度","ds":"收盘减开盘，除以日内振幅。最朴素的一个：当天从开盘到收盘走了整个区间的百分之多少。","f":"→ (close − open) ÷ ((high − low) + 0.001)"}};
var LAB = {"generated_at":"2026-11-05T09:02:28","universe":{"n_idx":468,"n_etf":1617},"window":["2019-06-01","2026-11-03"],"param":{"hold":20,"top":0.2,"cost":0.0005},"pe":{"all":{"ann":0.12676575204425067,"vol":0.2049144430992687,"sharpe":0.685109446245538,"mdd":-0.2811909139939204,"win":0.52,"n":1800,"to":8.25147565348503,"holding":21.36277777777778,"b_ann":0.05443131923675537,"b_vol":0.18897031888529692,"b_sharpe":0.37512763173026653,"b_mdd":-0.3844228982925415,"b_win":0.5088888888888888,"b_n":1800},"yearly":[[2019,0.04817236707979977,0.12464368343353271,-0.07647131635373294],[2020,0.2572824373584115,0.3862694501876831,-0.1289870128292716],[2021,0.08013250689378482,0.01837158203125,0.061760924862534816],[2022,0.10674745788464146,-0.17774468660354614,0.2844921444881876],[2023,-0.093747831562348,-0.08523845672607422,-0.008509374836273786],[2024,0.16228046517025452,0.08235502243041992,0.0799254427398346],[2025,0.3158991118065151,0.29973936080932617,0.016159750997188915],[2026,0.10460138140698816,-0.11997127532958984,0.224572656736578]],"nav":[["2019-06-03",0.9964,0.9978],["2019-06-28",1.0278,1.0436],["2019-07-31",1.0356,1.0592],["2019-08-30",1.0324,1.0616],["2019-09-30",1.0188,1.0572],["2019-10-31",1.0182,1.0652],["2019-11-29",1.002,1.0518],["2019-12-31",1.0482,1.1246],["2020-01-23",1.0817,1.1614],["2020-02-28",1.0894,1.192],["2020-03-31",0.9851,1.0929],["2020-04-30",1.0641,1.1889],["2020-05-29",1.0803,1.1906],["2020-06-30",1.1772,1.3104],["2020-07-31",1.2997,1.4743],["2020-08-31",1.2999,1.49],["2020-09-30",1.2099,1.4027],["2020-10-30",1.2236,1.4247],["2020-11-30",1.2445,1.4773],["2020-12-31",1.3178,1.5591],["2021-01-29",1.321,1.5627],["2021-02-26",1.281,1.5231],["2021-03-31",1.217,1.4577],["2021-04-30",1.2721,1.5247],["2021-05-31",1.3077,1.5957],["2021-06-30",1.3768,1.6362],["2021-07-30",1.4761,1.5963],["2021-08-31",1.5233,1.605],["2021-09-30",1.4372,1.5746],["2021-10-29",1.3948,1.5883],["2021-11-30",1.4146,1.605],["2021-12-31",1.4235,1.5877],["2022-01-28",1.3299,1.4394],["2022-02-28",1.3759,1.457],["2022-03-31",1.3274,1.3688],["2022-04-29",1.2668,1.2781],["2022-05-31",1.3604,1.3273],["2022-06-30",1.5119,1.4576],["2022-07-29",1.4738,1.3821],["2022-08-31",1.4674,1.3537],["2022-09-30",1.3625,1.2396],["2022-10-31",1.3865,1.2061],["2022-11-30",1.5614,1.3074],["2022-12-30",1.5754,1.3055],["2023-01-31",1.653,1.3883],["2023-02-28",1.6279,1.3567],["2023-03-31",1.6812,1.3791],["2023-04-28",1.6435,1.361],["2023-05-31",1.5701,1.3061],["2023-06-30",1.5738,1.3212],["2023-07-31",1.588,1.3599],["2023-08-31",1.5303,1.2854],["2023-09-28",1.4883,1.2492],["2023-10-31",1.4487,1.228],["2023-11-30",1.4282,1.2246],["2023-12-29",1.4277,1.1942],["2024-01-31",1.2727,1.049],["2024-02-29",1.4212,1.1643],["2024-03-29",1.4263,1.1582],["2024-04-30",1.4394,1.172],["2024-05-31",1.4303,1.1661],["2024-06-28",1.3976,1.1316],["2024-07-31",1.3908,1.1333],["2024-08-30",1.3679,1.0964],["2024-09-30",1.6151,1.3219],["2024-10-31",1.6486,1.2982],["2024-11-29",1.693,1.3054],["2024-12-31",1.6594,1.2926],["2025-01-27",1.6752,1.2867],["2025-02-28",1.703,1.3581],["2025-03-31",1.7094,1.3549],["2025-04-30",1.6725,1.3176],["2025-05-30",1.6651,1.3487],["2025-06-30",1.7089,1.4126],["2025-07-31",1.8454,1.4923],["2025-08-29",2.0809,1.6407],["2025-09-30",2.2747,1.7149],["2025-10-31",2.251,1.6933],["2025-11-28",2.1984,1.6517],["2025-12-31",2.1836,1.68],["2026-01-30",2.284,1.785],["2026-02-27",2.3753,1.7898],["2026-03-31",2.1468,1.6492],["2026-04-30",2.2244,1.7726],["2026-05-29",2.3098,1.7652],["2026-06-30",2.6032,1.7826],["2026-07-31",2.5727,1.6688],["2026-08-31",2.6825,1.7215],["2026-09-30",2.604,1.6542],["2026-10-30",2.3853,1.4732],["2026-11-03",2.412,1.4785]]},"counts":{"n_new":100,"n_alpha":101,"sig_in":28,"alive":9,"only_out":25,"alive_list":["ITS","RANGE_POS","PE","a101","a039","a033","a038","a051","a099"],"fam_alive":{"Alpha101":6,"G 路径形态":2,"H 技术位置":1},"pos_out_new":44,"pos_out_alpha":21},"cross":[["AMT_SURGE","E 流动性",0.0223,4.5914,0.0035,-0.0023,-0.396,-0.0472,"成交额脉冲：5 日相对 60 日的放大倍数"],["MOM_12_1","B 动量反转",0.0487,4.3057,0.0496,0.0254,1.9178,-0.0411,"跳过最近 1 个月的 12 月动量：避开短期反转污染"],["MOM250","B 动量反转",0.0473,4.1457,0.0458,0.0269,2.0152,-0.0203,"12 个月动量"],["VMOM","B 动量反转",0.038,3.642,0.056,0.0188,1.7259,-0.0386,"波动率调整动量：单位风险的 120 日趋势"],["NH60","G 路径形态",0.0157,3.24,0.0256,0.016,2.3605,-0.0342,"创新高天数占比:信息缓慢扩散的标志"],["TURN_20_250","E 流动性",0.0166,3.2243,-0.0146,0.0305,7.2467,0.0204,"换手率（成交量/一年均值）：意见分歧与过度交易"],["ITS","G 路径形态",0.0275,3.0603,0.0184,0.027,2.4571,0.0233,"日内趋势强度：收盘在当日振幅中的位置"],["PATH_SKEW","G 路径形态",0.0203,3.0146,0.003,0.0192,2.4962,-0.0101,"路径偏度：日内收益分布的偏斜方向"],["MOM120","B 动量反转",0.031,2.6778,0.043,0.0226,1.732,-0.0105,"6 个月动量"],["NL60","G 路径形态",0.0158,2.6647,0.0264,0.0129,1.8163,-0.0211,"创新低天数占比"],["ILLIQ20","E 流动性",0.0084,2.6249,-0.0106,0.0172,6.0872,0.0083,"Amihud 非流动性：单位成交额的价格冲击"],["RESMOM120","B 动量反转",0.0276,2.5522,0.0432,0.0071,0.6186,-0.0205,"残差动量（120 日）"],["SKEW60","D 尾部风险",0.0199,2.5471,-0.0024,0.0244,3.1787,-0.0344,"收益偏度 60 日"],["W52","B 动量反转",0.0249,2.4275,0.0115,0.0291,2.6025,-0.014,"距 52 周高点的接近度：锚定效应下的动量"],["RANGE_POS","H 技术位置",0.0236,2.3367,0.017,0.0307,2.7213,0.0132,"区间位置：60 日高低区间中的相对位置"],["SHADOW","G 路径形态",0.013,2.0941,-0.0158,0.001,0.1342,-0.0491,"上下影线结构：上影线主导说明每次上攻遇抛压"],["PE","G 路径形态",0.0153,2.0766,0.0111,0.0245,2.8115,0.0484,"路径效率：净涨幅/路径总长度，越高越像信息驱动"],["TREND_R2","I 自相关",0.0166,2.0402,0.0257,-0.003,-0.3891,-0.0489,"趋势拟合优度：60 日对数价格线性回归 R²"],["CVAR5","D 尾部风险",0.0197,1.9577,-0.0028,0.0104,0.716,-0.0248,"5% 条件在险价值（左尾期望损失，取负号使大=安全）"],["VR20","I 自相关",0.0154,1.9454,0.0045,0.0164,1.573,0.0307,"方差比 20"],["RESMOM60","B 动量反转",0.0191,1.8337,0.009,0.0231,2.0513,0.0706,"残差动量（60 日）：剔除市场 beta 后的特质趋势"],["STREAK","G 路径形态",0.0147,1.8239,-0.0202,0.0195,2.2568,-0.0023,"连续涨跌强度：近 20 日最长连涨减最长连跌"],["IMPACT_ELAST","E 流动性",0.0081,1.6205,-0.029,0.0216,4.6086,0.0088,"冲击弹性：|收益| 对 ln(成交额) 的相关，越负越有深度"],["ILLIQ60","E 流动性",0.0054,1.6075,-0.0108,0.0165,5.6423,0.0045,"Amihud 非流动性 60 日"],["IVOL120","C 波动结构",0.01,1.5302,-0.0301,0.0415,4.7775,-0.0019,"特质波动率 120 日"],["SUPPORT","H 技术位置",0.0147,1.4192,0.0384,-0.0154,-1.4466,-0.0079,"支撑强度：近 60 日触及低点后反弹的幅度均值"],["PEERMOM","B 动量反转",0.0161,1.4118,-0.0045,0.0349,2.5915,0.0487,"同类相对动量：剥离板块 beta 后的组内强弱"],["TAIL_ASYM","D 尾部风险",0.0098,1.3358,-0.0054,0.0167,2.0593,-0.0246,"最大涨幅/最大跌幅：不对称的彩票属性"],["BREAKOUT","H 技术位置",0.0133,1.3335,-0.0108,0.0308,2.6051,-0.0138,"突破强度：收盘突破 60 日高点的幅度"],["DIST_L60","H 技术位置",0.0141,1.3313,0.0167,0,-0.0005,0.0326,"距 60 日低点高度"],["CRASHP","D 尾部风险",0.0069,1.3302,0.0179,-0.0137,-2.3179,-0.0531,"暴跌频率：超过 2 倍标准差的下跌日占比"],["UBETA","D 尾部风险",0.0149,1.2756,0.0275,-0.0089,-0.5401,-0.062,"上行 beta：跟涨能力弱说明弹性差"],["MOM60","B 动量反转",0.0145,1.2742,-0.0076,0.0318,2.4237,0.0455,"3 个月动量"],["MA_SLOPE60","H 技术位置",0.0141,1.2616,-0.0069,0.0285,2.2406,0.0401,"60 日均线斜率"],["RSVOL","C 波动结构",0.012,1.1952,-0.0149,0.0224,1.5221,-0.0109,"Rogers-Satchell 波动率：允许漂移的估计量"],["RSJ","C 波动结构",0.01,1.1732,-0.0234,-0.0165,-1.7268,-0.0999,"已实现偏度：右偏吸引彩票偏好"],["MAX5","D 尾部风险",0.0121,1.1593,-0.026,0.0169,1.1149,-0.0291,"前 5 大单日收益均值：彩票偏好"],["IVOL60","C 波动结构",0.0073,1.1475,-0.0238,0.0424,4.7588,-0.0047,"特质波动率：对市场回归残差的 60 日标准差"],["MAX20","D 尾部风险",0.0097,1.0148,-0.0348,0.0192,1.3449,-0.0238,"单日最大涨幅：最强彩票信号"],["TREND_SLOPE","I 自相关",0.0114,1.014,-0.0323,0.0192,1.5027,0.0192,"趋势斜率：60 日对数价格回归斜率（年化）"],["GKVOL","C 波动结构",0.0104,1.0077,-0.019,0.0232,1.5454,-0.0127,"Garman-Klass 波动率：用高低开收估计，比收盘价法高效"],["YZVOL","C 波动结构",0.01,1.0008,-0.0153,0.017,1.1427,-0.0214,"Yang-Zhang 波动率：同时处理隔夜跳空与日内漂移"],["RUV","C 波动结构",0.0074,0.984,-0.023,-0.0189,-4.1524,-0.0657,"下行方差占比：真实左尾风险暴露"],["AMT_CV","E 流动性",0.0034,0.8083,-0.0163,0.0089,1.9989,0.0106,"成交额变异系数：忽大忽小说明资金不稳定"],["MIN20","D 尾部风险",0.0077,0.7686,0.0324,-0.025,-1.7471,-0.0317,"单日最大跌幅（取绝对值前先保留符号）：超跌反弹"],["LIQ_BETA","E 流动性",0.0068,0.7565,-0.0184,0.0059,0.5122,0.0007,"流动性风险 beta：收益对市场流动性冲击的敏感度"],["OBV_SLOPE","F 量价关系",0.0051,0.7526,-0.0403,0.0085,1.2231,0.0177,"OBV 斜率：能量潮的 20 日趋势"],["GAPFILL","G 路径形态",0.0042,0.6556,-0.0323,0.0131,1.7273,0.0084,"跳空回补率：低开高走的日子占比（下方有承接）"],["AR1_60","I 自相关",0.004,0.5894,-0.0031,-0.0146,-1.8397,-0.0298,"一阶自相关 60 日"],["VWAPDEV5","F 量价关系",0.0024,0.5849,-0.0133,0.0072,2.6391,-0.0308,"VWAP 乖离 5 日：短期的尾盘拉抬"],["VWAPDEV20","F 量价关系",0.0024,0.5699,-0.015,0.0065,2.441,-0.0322,"收盘价相对当日均价（成交额/成交量）的乖离"],["VOV","C 波动结构",0.0032,0.3921,-0.0223,0.0283,3.9114,0.0604,"波动率的波动：风险本身的不确定性"],["MOM20","B 动量反转",0.003,0.2771,-0.0056,0.0137,1.0496,0.0373,"1 个月动量"],["RECOVERY","G 路径形态",0.0016,0.1501,0.0065,-0.0111,-0.8535,0.0289,"修复速度：从 20 日低点反弹的幅度"],["DIST_L20","H 技术位置",0.0012,0.1126,0.0114,-0.0095,-0.7092,0.0361,"距 20 日低点的高度"],["KURT60","D 尾部风险",0.0003,0.0356,-0.0339,0.0041,0.5413,0.0105,"收益峰度 60 日"],["MA_SLOPE20","H 技术位置",-0.0008,-0.0739,-0.0132,0.0126,0.9742,0.0285,"20 日均线斜率"],["ZERO_RET","E 流动性",-0.0005,-0.0894,-0.0356,-0.003,-0.3647,-0.0251,"零收益天数占比：交易稀疏的流动性折价"],["MA_ALIGN","H 技术位置",-0.0011,-0.097,-0.0286,0.0209,1.613,0.0627,"均线多头排列强度：5>20>60 的标准化差值"],["RKURT","C 波动结构",-0.0018,-0.248,-0.0446,0.0181,2.666,0.0271,"已实现峰度：跳跃频发"],["TURN_STAB","E 流动性",-0.0015,-0.3529,-0.0279,-0.0057,-1.3752,-0.0471,"换手稳定性：成交量变异系数的倒数，越不稳定越差"],["ON_VSHARE","A 隔夜日内",-0.0029,-0.5055,-0.0261,-0.0141,-1.8016,-0.0379,"隔夜波动占总波动的比例：定价发生在流动性最差的时点"],["ROLL_SPREAD","E 流动性",-0.0043,-0.5971,-0.0401,0.0072,0.746,0.0526,"Roll 隐含价差：收益负自相关的幅度"],["AR1_20","I 自相关",-0.0044,-0.6067,-0.019,-0.0249,-3.3648,-0.0788,"一阶自相关 20 日：正相关代表趋势延续"],["REV10","B 动量反转",-0.0067,-0.6296,-0.0458,-0.0202,-1.5677,-0.0852,"10 日反转"],["VOL_SKEW","C 波动结构",-0.005,-0.691,-0.0282,0.0073,1.0776,0.0308,"波动率序列本身的偏度：波动放大得越突兀越差"],["VELAST","F 量价关系",-0.0053,-0.8601,0.0419,-0.0131,-1.7808,0.0147,"量价弹性：收益对成交量变化的回归斜率"],["VR5","I 自相关",-0.0064,-0.8747,-0.0368,0.0067,0.8551,0.0005,"方差比 5：5 日收益方差/(5×日方差)，>1 趋势型"],["AMTRET","F 量价关系",-0.0083,-0.8956,-0.0153,0.0033,0.2979,0.0508,"成交额加权收益：大额成交日的方向更能代表知情资金"],["RV_RATIO","C 波动结构",-0.0075,-0.9331,-0.045,-0.0109,-1.314,-0.0571,"短期/长期波动比：波动率冲击后收益走弱"],["REV5","B 动量反转",-0.012,-1.1337,-0.0647,-0.021,-1.6613,-0.0897,"5 日反转"],["DBETA","D 尾部风险",-0.0128,-1.1652,-0.004,0.0117,0.7852,0.0707,"下行 beta：市场下跌时的放大系数"],["HURST","I 自相关",-0.0086,-1.2145,0.0001,0.0027,0.356,-0.0518,"Hurst 指数代理：log(σ5/σ1)/log(5)，>0.5 为持续"],["CORR_RV60","F 量价关系",-0.0072,-1.2315,0.0092,-0.011,-1.9113,0.0029,"收益与成交量变化的相关：放量伴随信息流入"],["ON_ID_CORR","A 隔夜日内",-0.0064,-1.2516,-0.0405,0.0094,1.8949,-0.0015,"隔夜与日内的 60 日相关：负相关说明隔夜是流动性冲击"],["MR_SPEED","I 自相关",-0.0099,-1.3479,-0.0246,-0.0105,-1.2649,-0.0361,"均值回复速度：偏离 20 日均线的回归强度"],["CS_SPREAD","E 流动性",-0.0134,-1.3971,-0.003,-0.0163,-1.1911,0.0235,"Corwin-Schultz 买卖价差：由高低价自协方差反推"],["DIST_H60","H 技术位置",-0.0137,-1.3991,-0.0208,-0.0279,-2.3821,-0.0617,"距 60 日高点距离"],["UPDN_VOL","G 路径形态",-0.0103,-1.4198,-0.0035,0.0018,0.5074,0.0041,"上行波动/下行波动：好波动多说明收益质量高"],["VPS","F 量价关系",-0.0085,-1.4208,-0.017,-0.0005,-0.0675,0.0478,"放量日平均收益：增量资金是否真的推动价格"],["MDD120","G 路径形态",-0.0155,-1.5316,-0.0007,-0.0247,-2.1787,-0.0338,"120 日最大回撤"],["MDD60","G 路径形态",-0.0155,-1.5443,-0.018,-0.0252,-2.1042,-0.0582,"60 日最大回撤：套牢盘出清后的修复空间"],["ID_REV20","A 隔夜日内",-0.0166,-1.6529,-0.0622,-0.0128,-1.121,-0.0456,"日内收益 20 日均值"],["W52LOW","B 动量反转",-0.0223,-1.9569,-0.0509,-0.0055,-0.4047,-0.0209,"距 52 周低点的距离：越远越弱"],["DIST_H20","H 技术位置",-0.0195,-2.0255,-0.042,-0.0348,-2.8536,-0.0672,"距 20 日高点的距离：越近越强（取负使方向为正）"],["ON_WIN","A 隔夜日内",-0.0087,-2.0615,-0.0461,0.0035,0.5518,-0.0108,"隔夜上涨天数占比"],["TUG20","A 隔夜日内",-0.0198,-2.3058,-0.0592,-0.0084,-0.916,-0.0273,"隔夜减日内（拉锯）：隔夜越强越像信息驱动"],["ID_REV5","A 隔夜日内",-0.0236,-2.4098,-0.0864,-0.0266,-2.3579,-0.0829,"日内收益 5 日均值：做市补偿，后续回吐"],["VOL_PERSIST","C 波动结构",-0.0198,-2.5679,-0.0482,0.0286,4.1031,0.0305,"波动率自相关：持续性越强说明风险越难消散"],["CORR_RV20","F 量价关系",-0.0152,-2.6837,-0.0195,-0.0017,-0.2835,0.0444,"收益与成交量变化的相关（20 日）"],["ID_WIN","A 隔夜日内",-0.0201,-2.9683,-0.064,-0.0212,-2.444,-0.0553,"日内上涨天数占比"],["VDS","F 量价关系",-0.0185,-3.103,-0.0187,-0.0208,-2.712,0.023,"缩量日平均收益：缩量阴跌代表买盘缺失"],["TUG60","A 隔夜日内",-0.0279,-3.2131,-0.0524,-0.0106,-1.224,-0.0287,"隔夜减日内 60 日"],["FROG","B 动量反转",-0.0287,-3.32,-0.0724,-0.0017,-0.281,-0.0484,"动量生命周期：涨得越平滑（阴线越少）惯性越强"],["CORR_RA60","F 量价关系",-0.0231,-3.5771,-0.0394,0.0008,0.1003,0.0425,"收益与成交额的相关：大资金推动的方向"],["ON_MOM60","A 隔夜日内",-0.0218,-3.9005,-0.0535,0.0026,0.4284,-0.0048,"隔夜收益 60 日均值（更慢的隔夜动量）"],["AMT_TREND","E 流动性",-0.0244,-4.7561,-0.0646,0.014,2.3025,0.05,"成交额趋势斜率：资金持续流入 vs 持续撤离"],["VOL_ASYM","F 量价关系",-0.0294,-4.9516,-0.0527,0.0017,0.3043,0.021,"涨跌量比：上涨日成交量/下跌日成交量"],["VPDIV","F 量价关系",-0.0238,-5.1816,-0.0387,-0.0079,-1.4576,0.0177,"量价背离：价格接近高点但成交额没有跟上"],["ON_MOM20","A 隔夜日内",-0.0308,-5.7706,-0.0647,0.0072,1.0679,0.0085,"隔夜收益 20 日均值：机构主导时段的信息持续性"],["a001","Alpha101",0.031,3.8782,0.0187,0.0199,2.3867,-0.0178,""],["a022","Alpha101",0.0185,3.8393,-0.0508,0.0066,1.1629,-0.05,""],["a018","Alpha101",0.0251,3.7947,0.0135,0.0171,2.1915,-0.0084,""],["a101","Alpha101",0.0327,3.6397,0.0224,0.0414,3.9361,0.0206,""],["a071","Alpha101",0.0112,3.5822,-0.0058,0.0071,2.0704,-0.0161,""],["a054","Alpha101",0.0277,3.4476,0.004,0.0274,2.5615,-0.0451,""],["a030","Alpha101",0.0233,3.3921,-0.0247,0.0181,2.3502,-0.0131,""],["a039","Alpha101",0.0349,3.3856,0.044,0.0271,2.4752,0.0313,""],["a066","Alpha101",0.011,3.3338,-0.0312,0.0029,0.9798,-0.0496,""],["a032","Alpha101",0.0271,3.2341,0.0369,0.0212,3.9528,-0.0093,""],["a033","Alpha101",0.03,3.1669,0.0086,0.035,3.1991,0.0343,""],["a095","Alpha101",0.0118,3.0246,-0.0045,0.0088,1.9552,-0.0145,""],["a047","Alpha101",0.0248,2.9785,0.0022,0.0295,2.8801,-0.0113,""],["a019","Alpha101",0.0298,2.9469,0.0452,0.0148,1.488,0.0388,""],["a045","Alpha101",0.0109,2.8027,-0.0343,0.0074,1.8209,-0.0423,""],["a038","Alpha101",0.0262,2.7917,0.0255,0.0284,2.6568,0.0528,""],["a055","Alpha101",0.0105,2.651,-0.0085,-0.0164,-4.3247,-0.0286,""],["a061","Alpha101",0.0105,2.6345,-0.0081,0.0095,1.5845,-0.0349,""],["a021","Alpha101",0.017,2.5719,-0.0246,0.0278,3.2672,-0.0253,""],["a059","Alpha101",0.0104,2.5421,-0.0198,0.0087,2.1051,-0.0446,""],["a042","Alpha101",0.0135,2.5012,0.0092,0.0171,2.557,-0.0253,""],["a056","Alpha101",0.0179,2.4625,-0.0241,0.0374,4.6076,0.0564,""],["a062","Alpha101",0.0104,2.375,-0.0473,0.0035,0.7337,-0.0344,""],["a010","Alpha101",0.0175,2.354,-0.0325,0.0005,0.0564,-0.0388,""],["a087","Alpha101",0.0098,2.3126,-0.019,0.0004,0.0901,-0.0607,""],["a015","Alpha101",0.0082,2.3081,-0.0378,0.0159,4.4981,-0.0388,""],["a093","Alpha101",0.0145,2.2056,-0.022,0.0176,2.624,-0.0016,""],["a086","Alpha101",0.0084,2.0833,0.0165,0.0024,0.5614,-0.0311,""],["a051","Alpha101",0.0211,2.0791,0.0147,0.0281,2.444,0.0245,""],["a099","Alpha101",0.0079,2.0269,0.0122,0.0094,2.0887,0.029,""],["a004","Alpha101",0.0167,1.9906,0.0044,0.0179,1.7679,0.0319,""],["a079","Alpha101",0.0067,1.9107,-0.0226,0.0056,1.2532,-0.0267,""],["a048","Alpha101",0.0131,1.8612,-0.0366,-0.0168,-1.7648,-0.0604,""],["a043","Alpha101",0.01,1.8338,-0.0579,0.0103,1.4707,-0.0487,""],["a070","Alpha101",0.009,1.8295,-0.022,0.0086,1.5096,-0.0303,""],["a027","Alpha101",0.007,1.8042,-0.0046,-0.0096,-2.7561,-0.026,""],["a031","Alpha101",0.0117,1.7812,-0.0436,0.0115,1.6621,-0.0692,""],["a012","Alpha101",0.0094,1.781,-0.0458,0.024,3.9361,-0.0568,""],["a044","Alpha101",0.0071,1.7453,-0.0488,0.017,3.9826,-0.0462,""],["a100","Alpha101",0.0091,1.6838,-0.0212,0.0106,1.6096,-0.0338,""],["a028","Alpha101",0.0085,1.6809,-0.0561,-0.0105,-1.7006,-0.1201,""],["a097","Alpha101",0.0063,1.652,-0.0111,0.0049,1.9269,-0.033,""],["a017","Alpha101",0.0134,1.6204,-0.0083,0.0103,1.1257,-0.0079,""],["a009","Alpha101",0.0138,1.6152,-0.0175,0.0109,1.104,-0.0099,""],["a049","Alpha101",0.0165,1.5881,0.015,0.0259,2.1469,0.0258,""],["a096","Alpha101",0.0057,1.5745,-0.0607,-0.0001,-0.0273,-0.062,""],["a025","Alpha101",0.0123,1.5631,-0.0152,0.0268,2.8833,0.013,""],["a075","Alpha101",0.0051,1.4986,-0.0255,0.0083,2.1159,-0.0302,""],["a029","Alpha101",0.012,1.4538,-0.0163,0.0129,1.3459,0.0286,""],["a040","Alpha101",0.0075,1.2997,-0.0494,0.0142,1.8347,-0.0592,""],["a085","Alpha101",0.0068,1.2994,-0.016,-0.0165,-3.1124,-0.0852,""],["a072","Alpha101",0.0051,1.1434,-0.0192,0.0079,2.0842,-0.0461,""],["a058","Alpha101",0.0044,1.1347,-0.0634,0.0114,2.8854,-0.0539,""],["a088","Alpha101",0.008,1.0789,-0.0563,0.0061,0.5492,-0.0628,""],["a023","Alpha101",0.0089,1.0646,0.003,-0.0016,-0.1657,0.0099,""],["a024","Alpha101",0.0077,1.0486,-0.0549,-0.0028,-0.3311,-0.123,""],["a046","Alpha101",0.0074,1.0323,-0.044,-0.0054,-0.5894,-0.1093,""],["a034","Alpha101",0.0091,1.0284,-0.0364,0.0351,3.737,0.0432,""],["a090","Alpha101",0.008,0.9716,-0.0218,0.014,1.5098,-0.0414,""],["a091","Alpha101",0.0045,0.9692,-0.0498,0.0041,0.8149,-0.0513,""],["a026","Alpha101",0.0044,0.9508,-0.05,0.0162,3.0299,-0.0544,""],["a053","Alpha101",0.005,0.8979,-0.056,0.0053,0.7429,-0.044,""],["a078","Alpha101",0.0047,0.8522,-0.0215,0.0059,1.1809,-0.0122,""],["a080","Alpha101",0.0059,0.835,-0.047,0.0109,1.3564,-0.0411,""],["a065","Alpha101",0.0049,0.8253,-0.0032,0.0069,0.8771,0.0276,""],["a036","Alpha101",0.0041,0.8188,-0.0235,-0.0017,-0.3509,-0.0715,""],["a092","Alpha101",0.0031,0.812,-0.0322,0.0101,2.3923,-0.0103,""],["a082","Alpha101",0.0068,0.7566,0,0.0242,2.3902,0.0611,""],["a052","Alpha101",0.0067,0.6747,-0.0016,-0.0232,-2.0916,-0.0964,""],["a005","Alpha101",0.0028,0.6687,-0.0261,0.0066,2.4627,-0.0236,""],["a014","Alpha101",0.0034,0.6685,-0.03,-0.0134,-2.2444,-0.0481,""],["a068","Alpha101",0.0022,0.6667,-0.0574,-0.0014,-0.4546,-0.0473,""],["a041","Alpha101",0.0027,0.6609,-0.0245,0.0071,2.6067,-0.0169,""],["a007","Alpha101",0.0044,0.6461,0.0016,0.0042,0.4928,0.0192,""],["a002","Alpha101",0.0026,0.6386,-0.0014,-0.0084,-2.2129,-0.0218,""],["a083","Alpha101",0.0026,0.6182,-0.0114,0.0069,2.603,-0.008,""],["a081","Alpha101",0.0021,0.5853,0.007,0.0027,0.6265,0.0045,""],["a013","Alpha101",0.0025,0.5739,-0.0179,-0.0063,-1.6129,-0.0162,""],["a069","Alpha101",0.0032,0.5163,-0.0119,-0.0078,-1.0795,-0.0213,""],["a089","Alpha101",0.0029,0.4949,-0.0521,0.0075,1.0429,-0.0762,""],["a077","Alpha101",0.002,0.4916,-0.0114,-0.0036,-1.0425,0.0129,""],["a050","Alpha101",0.0019,0.4729,-0.0209,-0.0088,-2.404,-0.0278,""],["a020","Alpha101",0.0025,0.4484,-0.0019,-0.0092,-1.3023,-0.0441,""],["a098","Alpha101",0.0019,0.4276,-0.022,0.0076,1.5039,0.0159,""],["a006","Alpha101",0.0021,0.4097,-0.0338,-0.0134,-2.2641,-0.0425,""],["a037","Alpha101",0.0027,0.3804,-0.0352,0.0121,1.6964,-0.0183,""],["a008","Alpha101",0.0033,0.3649,0.0035,0.0149,1.4056,-0.0078,""],["a064","Alpha101",0.0013,0.3595,0.0089,0.017,3.6211,0.0248,""],["a063","Alpha101",0.0024,0.3358,0.0088,0.0056,0.7699,-0.0191,""],["a003","Alpha101",0.0013,0.3344,-0.0558,-0.0165,-4.1118,-0.0305,""],["a035","Alpha101",0.0022,0.3109,-0.074,-0.012,-1.4001,-0.073,""],["a057","Alpha101",0.0013,0.3032,-0.0202,0.0091,3.48,-0.0325,""],["a073","Alpha101",0.0021,0.2774,-0.0287,0.0125,1.3308,-0.0087,""],["a076","Alpha101",0.0007,0.1637,-0.0483,-0.0014,-0.3216,-0.0595,""],["a060","Alpha101",0.001,0.1564,-0.0694,-0.0055,-0.7764,-0.0858,""],["a074","Alpha101",0.0004,0.1058,-0.0306,0.0052,1.2385,-0.0308,""],["a067","Alpha101",0.0007,0.092,-0.0369,0.0162,2.0987,-0.0175,""],["a094","Alpha101",0.0005,0.0857,-0.0396,-0.0088,-1.0832,-0.0608,""],["a084","Alpha101",-0.0003,-0.0376,-0.0405,0.0058,0.6719,-0.016,""],["a011","Alpha101",-0.0002,-0.0504,0.0119,-0.0059,-2.272,-0.022,""],["a016","Alpha101",-0.0002,-0.0508,-0.0183,-0.0078,-1.9203,-0.0256,""]],"sens":[[10,10,0.1,0.1344,0.0965],[10,10,0.2,0.1077,0.0948],[10,10,0.3,0.07,0.0808],[10,20,0.1,0.1157,0.0846],[10,20,0.2,0.0947,0.0845],[10,20,0.3,0.0646,0.0712],[10,30,0.1,0.1078,0.0455],[10,30,0.2,0.0891,0.0478],[10,30,0.3,0.0648,0.0353],[20,10,0.1,0.1467,0.1435],[20,10,0.2,0.1053,0.1322],[20,10,0.3,0.0712,0.0954],[20,20,0.1,0.1496,0.1591],[20,20,0.2,0.1128,0.1264],[20,20,0.3,0.0828,0.0808],[20,30,0.1,0.13,0.0839],[20,30,0.2,0.112,0.075],[20,30,0.3,0.0809,0.0434],[40,10,0.1,0.1203,0.0269],[40,10,0.2,0.0906,0.0593],[40,10,0.3,0.0682,0.0625],[40,20,0.1,0.0984,-0.0202],[40,20,0.2,0.0637,0.0388],[40,20,0.3,0.0467,0.0456],[40,30,0.1,0.0494,-0.0583],[40,30,0.2,0.0293,0.0062],[40,30,0.3,0.0246,0.0241],[60,10,0.1,-0.0035,-0.0598],[60,10,0.2,0.0113,0.0119],[60,10,0.3,0.0006,0.0339],[60,20,0.1,-0.0047,-0.0548],[60,20,0.2,0.0123,0.0207],[60,20,0.3,-0.0023,0.0396],[60,30,0.1,0.0012,-0.0693],[60,30,0.2,0.0093,-0.0001],[60,30,0.3,-0.0012,0.0239],[120,10,0.1,0.1186,-0.0267],[120,10,0.2,0.0652,0.007],[120,10,0.3,0.0444,0.0144],[120,20,0.1,0.1112,-0.0509],[120,20,0.2,0.0664,-0.0098],[120,20,0.3,0.0415,0.0071],[120,30,0.1,0.0841,-0.0698],[120,30,0.2,0.0574,-0.0306],[120,30,0.3,0.0321,-0.0113]]};
var SEC_HIST = {"d":["2025-11-18","2025-11-19","2025-11-20","2025-11-21","2025-11-24","2025-11-25","2025-11-26","2025-11-27","2025-11-28","2025-12-01","2025-12-02","2025-12-03","2025-12-04","2025-12-05","2025-12-08","2025-12-09","2025-12-10","2025-12-11","2025-12-12","2025-12-15","2025-12-16","2025-12-17","2025-12-18","2025-12-19","2025-12-22","2025-12-23","2025-12-24","2025-12-25","2025-12-26","2025-12-29","2025-12-30","2025-12-31","2026-01-05","2026-01-06","2026-01-07","2026-01-08","2026-01-09","2026-01-12","2026-01-13","2026-01-14","2026-01-15","2026-01-16","2026-01-19","2026-01-20","2026-01-21","2026-01-22","2026-01-23","2026-01-26","2026-01-27","2026-01-28","2026-01-29","2026-01-30","2026-02-02","2026-02-03","2026-02-04","2026-02-05","2026-02-06","2026-02-09","2026-02-10","2026-02-11","2026-02-12","2026-02-13","2026-02-24","2026-02-25","2026-02-26","2026-02-27","2026-03-02","2026-03-03","2026-03-04","2026-03-05","2026-03-06","2026-03-09","2026-03-10","2026-03-11","2026-03-12","2026-03-13","2026-03-16","2026-03-17","2026-03-18","2026-03-19","2026-03-20","2026-03-23","2026-03-24","2026-03-25","2026-03-26","2026-03-27","2026-03-30","2026-03-31","2026-04-01","2026-04-02","2026-04-03","2026-04-07","2026-04-08","2026-04-09","2026-04-10","2026-04-13","2026-04-14","2026-04-15","2026-04-16","2026-04-17","2026-04-20","2026-04-21","2026-04-22","2026-04-23","2026-04-24","2026-04-27","2026-04-28","2026-04-29","2026-04-30","2026-05-06","2026-05-07","2026-05-08","2026-05-11","2026-05-12","2026-05-13","2026-05-14","2026-05-15","2026-05-18","2026-05-19","2026-05-20","2026-05-21","2026-05-22","2026-05-25","2026-05-26","2026-05-27","2026-05-28","2026-05-29","2026-06-01","2026-06-02","2026-06-03","2026-06-04","2026-06-05","2026-06-08","2026-06-09","2026-06-10","2026-06-11","2026-06-12","2026-06-15","2026-06-16","2026-06-17","2026-06-18","2026-06-22","2026-06-23","2026-06-24","2026-06-25","2026-06-26","2026-06-29","2026-06-30","2026-07-01","2026-07-02","2026-07-03","2026-07-06","2026-07-07","2026-07-08","2026-07-09","2026-07-10","2026-07-13","2026-07-14","2026-07-15","2026-07-16","2026-07-17","2026-07-20","2026-07-21","2026-07-22","2026-07-23","2026-07-24","2026-07-27","2026-07-28","2026-07-29","2026-07-30","2026-07-31","2026-08-03","2026-08-04","2026-08-05","2026-08-06","2026-08-07","2026-08-10","2026-08-11","2026-08-12","2026-08-13","2026-08-14","2026-08-17","2026-08-18","2026-08-19","2026-08-20","2026-08-21","2026-08-24","2026-08-25","2026-08-26","2026-08-27","2026-08-28","2026-08-31","2026-09-01","2026-09-02","2026-09-03","2026-09-04","2026-09-07","2026-09-08","2026-09-09","2026-09-10","2026-09-11","2026-09-14","2026-09-15","2026-09-16","2026-09-17","2026-09-18","2026-09-21","2026-09-22","2026-09-23","2026-09-24","2026-09-28","2026-09-29","2026-09-30","2026-10-08","2026-10-09","2026-10-12","2026-10-13","2026-10-14","2026-10-15","2026-10-16","2026-10-19","2026-10-20","2026-10-21","2026-10-22","2026-10-23","2026-10-26","2026-10-27","2026-10-28","2026-10-29","2026-10-30","2026-11-02","2026-11-03","2026-11-04","2026-11-05","2026-11-06","2026-11-09","2026-11-10","2026-11-11","2026-11-12","2026-11-13","2026-11-16","2026-11-17","2026-11-18","2026-11-19","2026-11-20","2026-11-23","2026-11-24","2026-11-25","2026-11-26","2026-11-27"],"s":{"hk/港股金融":[243,239,269,185,183,198,167,228,230,200,193,236,192,405,396,229,257,180,307,358,277,395,345,307,327,328,384,433,479,303,278,331,273,429,271,286,323,309,234,311,234,282,255,274,240,283,226,326,296,244,316,275,247,210,245,246,194,237,144,196,131,225,162,257,186,188,181,218,176,162,193,168,147,161,159,177,155,266,163,191,168,216,216,162,187,150,150,181,149,100,154,150,206,159,391,250,215,117,220,188,209,178,273,183,127,198,259,287,250,225,178,211,260,225,204,151,168,152,188,169,235,160,199,188,197,154,191,152,157,182,148,164,183,173,198,188,283,324,299,239,191,410,287,205,319,217,154,201,329,154,186,133,122,115,139,132,131,125,169,102,156,158,170,143,180,133,142,138,138,132,131,103,113,149,112,107,135,101,127,119,87,119,95,130,65,124,115,91,226,203,195,161,224,155,219,210,214,162,156,197,171,122,118,169,127,144,128,105,107,137,139,99,83,86,129,144,132,111,156,108,148,136,112,113,145,126,115,111,150,138,213,182,141,94,90,94,105,81,81,91,91,96,97,96,108,91,96,88,124,158],"hk/港股医药":[303,305,277,255,269,305,433,306,325,273,260,266,324,201,243,328,240,317,253,232,241,185,240,283,245,274,249,193,124,208,232,200,304,204,352,342,331,263,327,268,264,273,319,248,276,233,297,265,253,228,185,260,175,194,222,198,250,234,430,281,232,202,214,198,206,241,198,178,211,269,278,237,281,286,308,270,285,281,292,249,268,241,285,226,309,410,410,368,477,554,499,521,315,413,253,338,376,521,324,448,290,349,290,376,423,274,357,250,320,252,289,240,342,350,244,222,276,250,301,335,296,244,181,233,276,265,360,329,220,303,326,349,283,333,355,328,339,261,232,277,400,212,337,376,310,337,456,369,479,444,439,522,384,350,363,499,418,468,505,486,418,405,384,439,419,457,420,341,336,362,285,312,352,365,426,569,508,548,447,553,492,530,463,489,665,495,469,593,524,520,422,454,380,471,482,393,345,483,421,400,374,564,408,462,511,501,574,447,545,504,470,587,650,522,484,457,452,375,469,564,537,540,488,401,440,424,535,529,484,470,414,393,473,405,450,447,421,477,493,406,454,426,434,333,375,395,393,398,387,396],"a/机械":[37,52,40,69,48,48,44,48,54,53,56,53,84,68,65,60,50,62,53,52,51,55,46,49,62,38,52,98,74,70,110,87,71,55,54,53,54,58,63,61,52,85,114,124,88,77,68,89,75,65,51,56,65,58,54,61,68,64,75,59,82,96,110,79,85,104,80,76,101,98,104,94,95,90,94,81,68,70,73,79,61,72,68,77,75,55,47,62,53,61,48,61,72,56,63,60,64,80,90,78,79,87,77,78,64,65,68,55,59,69,86,97,81,81,87,78,114,100,91,74,88,84,76,99,80,77,68,64,70,75,75,101,107,91,85,77,62,56,77,69,63,76,61,49,45,47,49,59,56,54,85,88,68,66,58,47,50,41,36,39,45,40,42,36,54,50,50,43,46,42,52,53,48,49,53,55,42,52,38,47,42,54,56,63,40,39,35,44,32,48,42,38,35,32,39,36,37,30,43,36,33,26,28,32,40,36,36,33,32,30,40,35,28,38,33,30,32,35,36,39,47,66,49,51,72,89,66,96,81,76,65,62,62,53,56,68,70,60,67,48,47,51,45,37,40,66,67,51,52,55],"a/材料":[42,32,19,19,27,24,19,22,18,26,28,24,15,20,17,17,13,11,14,15,13,27,22,19,22,14,20,16,21,29,22,19,21,24,24,21,22,23,18,17,20,19,36,36,32,41,34,40,34,40,33,34,47,32,26,34,56,34,29,43,32,39,36,72,36,38,46,36,33,25,39,42,32,40,35,39,57,46,40,43,46,32,24,31,30,31,25,26,37,23,19,30,40,34,24,31,20,22,21,27,22,25,15,23,28,21,19,29,19,25,36,18,25,19,16,25,23,29,15,20,13,14,17,14,11,15,18,13,13,12,24,13,16,14,14,15,28,25,18,18,24,20,17,18,15,13,13,13,15,16,16,20,17,16,16,9,11,11,7,9,12,12,9,11,15,13,10,11,11,12,8,10,8,12,13,11,12,16,16,17,10,10,12,9,10,10,13,16,16,15,22,13,15,15,14,14,12,13,17,14,14,15,19,10,12,9,14,10,16,13,16,13,15,16,12,16,13,14,15,12,9,8,11,12,9,8,10,9,9,9,8,10,8,10,8,10,8,9,8,9,9,9,10,9,14,8,8,10,12,9],"a/电池储能":[59,52,42,58,41,37,31,44,40,31,28,33,25,25,25,33,26,35,41,27,26,32,32,31,26,35,29,23,35,42,31,21,23,24,28,26,20,31,24,20,23,19,18,21,16,21,22,19,21,23,19,18,17,15,20,18,29,18,18,25,30,18,18,25,28,20,15,16,16,13,17,17,29,49,44,35,31,34,25,30,46,43,36,29,39,52,46,50,30,30,31,23,23,20,48,53,53,48,57,34,51,55,47,36,37,36,37,63,48,44,45,45,38,38,34,33,33,30,29,52,29,27,30,28,36,32,30,27,26,24,28,39,22,22,21,21,30,25,36,22,23,26,28,23,18,19,16,15,16,14,12,13,14,18,20,13,14,12,12,13,12,13,15,13,21,15,26,16,19,12,12,13,13,16,20,15,14,16,13,14,14,17,13,15,15,17,16,18,15,15,14,19,14,14,21,13,12,12,14,14,13,14,17,16,12,14,14,15,16,14,14,20,15,21,34,24,24,25,18,19,12,15,28,17,17,15,11,15,14,12,16,23,17,27,23,20,13,14,13,12,14,15,12,13,13,14,12,14,14,14],"a/军工":[42,72,36,48,87,57,61,45,50,53,57,61,54,64,74,51,50,69,65,86,64,71,104,82,69,76,97,129,106,87,102,122,101,76,92,106,181,153,183,156,124,96,111,108,81,121,154,133,88,83,59,70,61,88,88,63,76,77,80,95,69,80,90,93,98,80,130,97,69,68,81,67,70,62,73,68,45,51,76,53,44,49,51,53,57,47,65,81,53,54,55,43,70,54,58,54,83,99,81,72,132,110,84,94,79,80,70,56,81,73,70,96,81,91,76,96,70,73,57,45,52,56,54,58,52,52,77,45,48,55,35,61,53,45,44,42,57,44,44,47,43,41,33,32,28,38,32,53,44,46,57,60,44,42,36,105,100,69,40,36,40,36,33,29,30,29,38,26,28,27,29,31,28,27,31,33,37,41,32,26,27,28,27,56,34,32,30,24,24,28,32,35,30,47,35,36,28,31,54,45,32,31,27,27,28,29,34,28,28,27,28,27,23,31,33,28,45,40,35,53,44,38,40,33,31,33,34,35,61,46,36,35,37,29,26,60,36,29,29,34,47,33,36,23,26,23,27,24,33,31],"a/医药":[60,74,62,78,65,71,88,86,89,73,87,88,72,79,48,69,71,71,63,67,64,59,60,80,56,51,50,57,46,54,42,57,97,71,64,70,68,59,76,68,54,50,52,51,53,56,58,68,68,70,49,50,59,43,61,59,58,49,66,44,46,51,47,39,49,37,51,42,45,36,54,43,50,37,40,35,33,56,43,49,46,65,46,40,56,97,77,74,127,97,86,77,60,65,58,54,64,79,67,88,58,54,48,50,49,42,79,56,48,50,44,48,63,73,52,66,43,50,43,38,58,49,43,35,50,42,51,53,54,47,48,45,52,47,46,37,41,34,33,28,50,45,61,71,58,47,103,71,83,77,83,113,98,75,66,69,64,77,137,108,95,76,59,66,66,72,71,51,60,62,46,49,67,56,54,118,122,101,77,103,97,73,67,60,145,124,101,89,77,63,55,70,52,66,76,57,40,61,60,73,57,78,45,44,65,68,112,73,101,90,66,82,120,95,70,75,68,65,66,99,68,63,69,68,60,74,76,58,65,80,55,66,84,59,67,53,50,50,48,50,47,42,58,40,55,52,39,46,51,49],"a/计算机":[35,31,35,34,46,40,39,37,36,31,33,45,29,59,36,35,41,35,31,30,30,57,35,32,35,27,29,43,35,31,27,39,40,47,44,32,40,101,117,136,120,83,76,60,49,53,57,50,39,41,47,51,46,34,54,38,44,46,48,37,45,49,55,35,39,47,32,31,29,27,32,38,44,28,26,31,28,31,35,29,34,32,26,32,28,26,23,23,25,34,26,23,40,31,39,27,32,27,36,29,29,29,49,27,29,27,36,32,27,49,41,43,40,41,41,41,33,32,34,27,37,30,30,27,28,29,26,44,35,32,31,26,25,26,24,29,23,25,24,22,23,33,29,28,26,29,22,24,26,20,18,19,22,29,28,30,29,28,22,27,28,24,24,28,24,29,26,19,27,22,47,41,36,41,35,39,26,32,31,39,37,32,41,29,21,23,23,21,26,29,43,37,35,30,33,45,35,25,26,26,24,21,25,25,20,25,25,38,36,26,25,27,24,25,28,23,25,28,26,27,22,27,32,26,41,52,39,30,34,37,47,39,31,24,25,25,19,21,22,18,23,27,21,24,21,23,18,20,24,30],"a/资源":[84,88,88,106,78,68,56,69,74,110,104,91,96,99,94,97,81,92,89,82,84,82,87,105,108,84,116,101,131,197,186,139,106,111,143,137,118,110,99,98,154,139,119,123,130,121,117,168,194,230,279,272,193,286,187,171,166,132,129,177,175,161,161,175,155,193,296,347,349,290,238,256,270,281,260,282,269,214,219,277,246,260,369,229,250,235,218,186,198,230,228,263,204,190,145,164,159,146,146,120,125,123,118,159,120,105,131,150,136,120,144,118,106,110,110,90,106,105,100,89,74,93,105,103,84,90,73,89,101,107,125,92,125,96,95,107,111,161,135,108,101,112,117,105,87,74,64,58,49,65,81,78,64,66,62,43,47,95,55,51,63,58,63,75,103,104,73,62,57,62,52,59,59,85,125,105,102,127,109,95,85,80,72,65,94,107,113,114,145,103,101,145,132,156,124,101,90,113,129,118,132,114,111,109,134,93,100,95,105,111,116,113,82,105,130,109,84,112,92,97,80,101,75,115,91,105,93,88,93,112,121,91,91,90,89,102,109,71,63,82,78,69,68,84,85,65,64,73,113,68],"a/人工智能":[47,57,47,58,51,71,104,81,56,64,52,62,52,38,66,79,78,77,61,47,43,55,53,50,55,35,44,39,40,45,39,42,50,42,39,38,47,69,78,61,52,53,51,54,45,43,35,39,52,40,34,43,46,46,63,37,44,56,38,49,58,49,57,38,47,40,33,33,35,41,26,36,41,29,32,28,26,32,50,38,38,34,32,39,34,29,30,34,46,41,45,34,60,51,58,43,54,59,77,81,55,50,63,57,74,49,45,45,52,56,50,42,47,52,56,55,56,49,63,44,46,49,50,44,51,59,53,52,52,71,49,66,51,53,44,55,35,49,47,43,58,46,49,44,49,47,43,55,44,45,37,38,44,43,50,36,53,45,38,50,54,45,48,48,48,40,45,55,43,48,47,35,51,48,42,48,41,37,36,48,40,47,41,45,42,47,47,40,35,43,44,36,38,36,42,35,58,35,33,34,34,36,31,47,43,64,51,62,47,36,62,66,53,51,51,40,54,46,53,42,45,47,55,55,57,50,46,49,62,59,49,57,51,38,45,43,39,55,50,48,42,45,47,47,40,45,53,46,46,48],"a/农业":[5,10,8,9,7,5,6,9,9,6,14,14,8,4,6,5,5,7,4,8,6,6,6,8,10,4,14,5,7,12,6,5,8,9,6,4,5,5,4,3,4,4,6,5,9,4,3,8,4,6,6,10,9,4,8,6,6,5,4,5,5,11,4,6,5,6,6,5,11,11,20,19,13,13,19,14,12,17,14,12,14,13,9,9,9,9,12,10,7,13,12,11,8,9,9,16,14,12,13,12,9,8,10,9,9,10,11,16,11,8,10,9,15,9,7,8,6,10,8,6,5,6,6,5,6,5,4,5,6,5,6,8,5,5,6,5,5,7,6,5,4,5,4,4,6,6,5,5,7,6,6,8,8,7,5,4,5,4,6,8,6,6,5,4,6,6,5,4,5,5,3,5,4,4,5,5,8,7,5,6,6,7,14,10,11,9,7,10,8,10,13,11,19,16,12,20,14,19,17,17,10,12,13,12,16,9,12,9,13,9,10,8,8,8,7,9,7,8,9,10,6,7,16,10,8,7,6,6,6,6,7,9,5,6,8,7,5,5,4,6,5,5,6,7,6,4,4,7,6,5],"hk/港股红利":[59,71,52,49,48,46,56,60,68,74,119,82,54,42,49,67,75,74,50,55,65,43,54,57,71,67,58,85,74,84,57,65,55,58,42,41,40,29,40,34,51,47,69,50,49,78,74,59,61,69,66,85,77,54,62,53,62,76,50,63,73,59,77,84,65,67,78,110,99,91,53,85,79,78,95,97,58,55,71,85,59,65,70,60,68,61,47,50,42,39,49,60,34,47,31,44,35,35,29,34,40,61,48,48,31,57,40,56,61,43,52,66,42,53,49,38,50,71,58,53,48,57,90,42,63,77,39,48,34,42,46,42,64,39,42,44,36,55,58,68,70,53,46,38,43,51,27,39,30,43,44,27,36,35,26,23,32,33,28,24,37,42,44,32,41,55,29,64,53,54,62,52,46,58,70,39,41,31,51,29,38,38,36,37,28,44,50,51,50,44,38,44,64,54,40,35,51,42,69,56,56,39,82,45,46,33,33,54,55,47,50,33,31,43,34,60,66,55,66,35,36,42,44,51,45,42,36,33,48,48,51,71,41,33,39,44,54,54,51,47,48,45,38,49,62,37,52,51,50,34],"hk/港股科技":[189,179,210,256,227,197,161,203,183,205,188,213,216,167,150,170,213,190,178,178,218,171,191,173,177,162,157,119,140,173,195,196,164,157,158,171,146,163,169,185,200,188,173,215,214,207,193,177,174,213,218,179,252,253,219,219,240,202,174,219,248,268,236,194,251,220,255,247,249,225,218,266,232,235,230,225,252,215,238,230,233,234,215,238,207,174,195,192,169,158,138,110,224,187,154,185,187,151,202,162,216,193,168,201,213,252,167,197,194,259,255,267,188,189,240,261,275,273,229,246,204,320,304,315,282,256,214,248,281,237,303,255,272,251,235,247,155,184,209,232,185,170,181,207,165,220,178,215,81,175,185,173,220,220,231,176,213,200,124,160,171,183,202,193,182,176,206,208,221,203,233,211,183,182,178,130,148,125,162,150,184,157,180,152,110,148,168,132,98,130,140,175,143,164,136,158,200,171,164,181,198,129,182,167,136,175,118,139,112,154,164,140,113,158,156,156,164,189,160,134,118,140,177,216,176,230,166,182,145,145,160,168,167,172,172,179,193,183,155,198,184,215,219,256,214,240,207,210,200,190],"a/金融":[285,238,343,236,235,248,220,203,249,255,237,236,231,278,304,232,254,264,230,273,345,245,272,264,207,365,229,210,243,174,205,188,171,271,197,235,173,130,81,140,137,108,139,159,181,154,149,114,166,143,124,119,165,135,156,169,166,202,143,171,159,169,143,146,164,158,102,102,109,156,168,122,107,141,154,163,168,191,170,165,153,146,123,168,163,151,190,161,146,150,196,178,140,159,216,172,124,153,175,182,181,186,173,132,137,159,160,169,174,147,150,146,174,122,149,136,95,141,119,144,138,145,109,147,135,184,156,147,134,124,148,129,139,178,179,172,181,177,176,159,168,171,175,151,154,148,101,106,120,132,122,107,135,98,90,97,166,102,173,182,142,209,132,108,153,159,151,167,119,120,95,127,156,96,135,122,154,154,173,126,234,171,202,175,177,212,176,170,210,161,188,187,221,221,167,200,198,269,229,266,278,304,166,153,141,112,126,149,127,216,127,138,176,139,146,171,183,167,180,164,176,209,183,174,135,178,233,167,134,140,165,167,117,102,110,171,215,166,128,169,214,148,163,176,241,208,155,191,155,155],"a/新能源":[20,18,16,16,13,13,13,17,15,15,15,13,11,10,10,9,10,15,12,9,10,12,9,10,11,14,33,9,32,18,10,10,12,9,8,9,10,8,7,8,7,9,9,10,9,9,18,15,14,12,8,11,13,15,16,17,15,14,13,11,14,14,10,15,13,11,10,9,9,9,9,13,13,19,18,19,19,19,19,14,23,27,19,20,29,24,19,18,19,17,16,14,13,20,20,23,21,22,28,18,15,22,17,17,15,15,20,30,16,18,15,17,13,20,15,15,16,19,16,15,13,17,14,14,16,14,17,14,14,12,15,14,13,17,17,12,8,13,16,11,10,12,12,11,12,15,10,10,10,8,8,8,9,10,9,8,9,7,7,8,8,7,8,8,11,9,12,9,12,10,9,9,9,9,10,10,12,9,9,8,8,9,9,9,7,11,10,11,10,9,10,13,9,10,14,10,10,10,11,10,10,13,13,9,10,12,10,12,12,11,13,14,9,15,13,13,15,13,14,13,11,11,13,12,12,11,10,9,11,12,11,11,12,14,18,18,11,11,9,10,10,12,10,9,9,8,8,9,10,8],"a/消费":[48,50,45,51,54,57,49,56,57,55,68,84,68,38,45,71,55,44,62,64,46,49,54,64,64,48,55,56,46,50,35,48,57,48,44,33,31,40,40,35,29,37,36,45,55,30,30,44,36,39,93,65,57,47,70,92,65,57,62,45,55,42,53,35,34,25,33,28,35,31,47,27,25,23,29,36,36,45,32,31,29,35,25,25,33,35,33,49,35,33,29,29,38,35,43,41,55,39,31,53,33,37,26,50,32,32,26,38,34,36,33,33,29,34,31,41,28,28,25,23,21,26,28,22,53,30,48,28,30,32,28,28,27,24,30,22,23,20,24,24,27,26,23,22,26,18,27,21,19,17,18,22,22,19,18,19,17,16,36,31,26,32,30,29,25,24,23,29,34,42,30,26,31,28,27,29,35,27,33,28,25,31,20,17,16,20,24,22,20,20,22,26,34,24,26,43,30,23,32,36,23,23,22,19,20,15,25,20,30,24,23,19,30,23,20,27,23,27,27,29,41,23,28,25,41,30,23,28,28,53,63,54,40,33,32,31,30,37,25,27,30,33,24,22,28,19,17,27,24,18],"hk/港股汽车":[6,4,5,4,4,3,3,6,7,7,4,4,4,4,2,2,2,3,2,1,3,2,2,4,6,2,3,2,7,7,3,5,3,4,3,2,2,4,4,3,5,4,3,3,3,3,2,3,3,4,3,3,4,3,3,3,5,4,3,9,5,4,5,5,3,3,4,7,5,4,4,7,5,13,10,8,10,11,9,10,13,17,14,12,8,11,9,9,7,13,10,24,9,9,7,17,9,7,12,7,12,12,8,11,7,11,7,14,8,7,6,9,7,7,7,8,9,9,8,8,6,8,3,8,9,6,5,6,6,5,7,5,6,6,6,5,4,5,4,4,4,4,4,3,4,3,3,5,1,5,6,4,6,4,5,4,6,5,3,4,5,5,4,3,5,4,4,8,10,10,7,8,6,5,5,8,4,4,4,4,5,7,7,8,5,7,7,8,5,6,7,10,8,7,5,5,6,6,5,5,7,6,5,4,6,5,3,4,4,5,6,6,4,4,5,7,6,5,4,4,2,5,5,4,6,6,4,5,5,5,5,7,4,5,4,4,4,4,3,5,6,6,6,6,6,6,5,6,7,4],"hk/港股互联网":[192,194,181,244,263,246,175,185,181,234,228,192,205,177,153,197,205,227,201,168,189,197,163,171,168,150,139,158,170,214,226,197,195,143,167,151,152,226,222,195,241,201,176,190,207,180,200,166,203,231,205,188,236,276,239,253,225,227,182,193,293,232,293,244,276,272,274,230,252,241,247,232,249,219,191,214,232,160,220,230,253,218,189,289,203,189,182,194,151,132,146,130,207,180,155,157,173,165,208,158,224,198,208,175,192,203,164,190,160,208,213,201,157,170,250,316,219,237,212,183,204,203,210,209,167,229,183,210,297,226,166,179,186,194,158,183,177,166,192,176,143,146,139,167,156,168,177,165,76,173,135,137,227,271,234,162,195,164,167,217,207,202,190,183,166,172,194,236,233,230,275,309,293,237,203,142,157,186,203,142,191,146,215,179,122,174,186,122,92,92,193,153,177,146,115,195,182,134,179,159,191,138,202,144,171,140,140,248,174,150,167,132,117,183,187,170,175,260,141,149,153,131,169,209,184,168,140,136,165,181,148,163,163,286,232,224,212,194,209,245,197,197,192,249,228,226,240,236,226,212],"a/公用环保":[7,6,7,8,7,8,6,9,9,6,7,10,9,8,7,15,14,10,8,6,6,7,5,5,6,4,7,7,7,8,8,6,4,10,5,5,6,4,5,6,4,20,10,11,10,12,6,5,6,5,4,5,5,4,6,6,5,9,17,11,22,12,12,16,11,14,13,10,13,12,13,16,24,21,22,29,30,22,16,16,16,15,19,37,38,37,29,23,18,19,22,15,14,17,13,20,19,15,17,13,13,21,19,19,16,13,14,14,14,16,16,19,12,16,22,23,17,14,23,32,15,13,16,14,16,20,27,40,36,37,25,30,25,24,18,18,16,14,16,16,27,16,13,13,13,12,10,11,12,9,7,9,12,8,8,8,8,7,9,9,17,21,24,25,23,21,14,13,13,11,10,11,11,14,13,13,13,15,12,13,13,10,10,9,9,8,8,8,13,9,10,10,14,11,15,11,11,9,16,17,12,15,18,11,14,12,10,9,16,13,16,15,12,18,11,16,13,18,14,11,17,12,10,12,10,10,13,7,13,12,10,10,8,7,11,11,8,6,6,7,14,8,14,13,11,10,7,9,9,7],"x/巴西":[14,16,10,12,6,7,8,48,31,13,8,16,22,35,130,41,13,13,21,18,26,31,22,22,16,25,54,22,14,13,14,36,12,15,10,9,8,8,4,4,26,11,15,10,8,19,17,20,17,99,220,229,242,325,265,117,329,170,177,126,313,260,159,189,160,77,45,219,67,87,73,26,48,86,99,89,78,55,40,16,17,14,29,21,9,13,20,13,67,28,42,18,54,26,146,92,66,27,30,38,31,39,32,16,14,19,21,20,13,16,12,36,15,16,12,33,7,4,90,16,42,16,10,12,9,11,6,4,4,6,6,4,3,3,4,2,16,13,5,5,3,8,7,5,5,5,17,7,8,6,6,12,8,4,5,13,16,8,8,6,6,5,5,3,8,5,7,19,7,5,7,8,3,5,4,6,16,7,17,11,6,9,7,6,11,9,23,7,13,8,11,10,7,9,40,18,12,19,143,33,38,24,21,24,20,6,9,8,14,18,9,5,7,3,87,59,56,15,40,25,19,11,30,7,7,6,86,38,18,16,17,9,17,17,7,14,17,16,7,7,15,14,10,12,7,6,6,5,27,41],"a/光伏":[24,19,18,19,17,19,17,17,13,14,21,14,11,17,11,16,15,15,11,13,15,13,9,11,9,8,18,13,22,12,10,10,8,9,8,10,14,15,12,14,8,9,11,11,10,9,35,30,18,13,9,11,11,17,28,23,17,28,20,15,13,16,11,11,12,13,10,12,11,8,10,19,16,20,21,16,16,17,13,12,27,19,17,15,16,11,19,14,13,12,15,9,9,10,11,17,9,8,10,9,8,8,8,9,7,7,6,9,9,11,9,7,10,10,13,14,15,7,10,9,10,8,7,7,11,10,10,10,6,9,8,6,6,7,9,6,6,4,7,6,4,5,5,4,4,5,5,5,4,5,4,4,3,4,4,3,3,3,4,4,4,4,6,3,4,4,3,3,4,3,3,5,3,4,3,5,3,4,4,4,4,4,5,3,3,3,3,3,3,3,3,4,3,3,3,3,3,2,2,2,3,2,2,2,2,3,4,3,3,3,4,3,2,3,3,4,5,3,4,4,4,3,3,4,3,3,3,3,3,3,3,4,4,17,16,13,8,10,6,6,4,6,4,3,3,3,3,4,3,3],"a/电子":[5,5,4,6,5,7,9,9,8,13,19,9,12,11,7,8,8,6,7,7,8,10,7,5,6,5,9,8,9,6,5,12,9,7,6,5,4,5,5,5,5,6,8,6,5,4,4,4,4,4,3,5,3,3,4,4,4,5,3,4,5,4,5,5,8,5,6,4,4,4,4,6,6,6,4,3,5,4,4,4,4,4,3,7,5,4,3,4,4,3,4,4,5,10,8,8,6,6,6,6,11,6,10,9,7,10,8,7,7,9,6,5,6,7,8,9,21,13,11,17,14,17,26,17,17,14,15,16,16,17,16,18,16,16,13,13,13,16,17,19,21,21,17,22,21,23,23,18,15,15,19,16,15,16,16,13,12,14,13,12,14,11,13,11,12,11,15,9,12,11,9,8,9,11,11,11,13,11,10,10,9,13,14,12,12,11,14,15,11,14,13,13,16,15,16,11,14,14,11,13,12,10,15,13,14,15,12,13,16,12,15,16,9,11,13,11,14,15,12,11,11,11,12,11,12,11,9,9,10,11,10,11,8,7,7,9,9,11,9,9,10,8,8,8,6,7,8,8,8,6],"a/汽车":[8,9,9,12,9,8,8,9,12,10,9,10,10,9,7,8,9,9,11,12,10,11,13,16,14,12,11,12,17,13,12,11,10,10,10,12,9,6,9,9,8,9,8,8,9,9,11,9,8,8,5,6,6,6,8,8,8,7,7,8,8,10,8,9,8,6,6,6,6,6,5,7,7,9,7,7,9,7,7,7,8,14,9,8,10,13,13,11,8,11,10,10,10,9,13,12,18,11,13,11,11,14,10,16,12,14,12,14,13,11,11,11,13,11,12,10,12,9,8,8,8,10,12,11,10,9,9,9,7,8,22,8,7,8,7,7,5,6,8,6,7,6,5,6,6,5,5,6,5,5,6,7,5,6,6,4,4,5,4,5,5,6,4,4,5,4,7,5,6,5,5,5,4,6,4,4,5,6,5,6,5,5,5,5,5,5,5,5,5,5,4,5,5,6,5,5,4,4,5,5,4,6,6,9,7,5,6,6,6,6,5,8,5,6,8,6,6,7,6,7,4,5,6,6,5,7,5,6,7,6,5,6,5,5,5,5,4,5,5,5,5,5,4,4,4,5,4,4,5,4],"hk/港股消费":[8,7,7,7,5,4,5,12,7,8,8,7,5,4,7,6,8,9,10,7,6,6,6,5,6,17,9,9,5,10,8,6,5,5,7,7,4,5,5,4,6,5,5,21,11,16,7,5,10,11,8,11,9,10,10,27,24,20,17,40,19,10,12,18,12,8,10,10,7,7,7,6,6,7,8,9,7,12,7,6,5,8,10,13,17,5,7,6,5,4,4,5,4,5,8,9,5,3,4,4,8,9,4,6,6,5,5,6,7,5,7,7,5,7,5,4,3,8,4,6,7,8,14,6,7,13,8,7,5,5,5,6,6,4,7,5,5,6,5,5,7,6,6,3,4,4,5,6,4,6,4,3,5,5,4,4,6,6,3,7,7,6,5,5,7,4,4,5,8,8,7,7,7,5,5,5,5,5,6,4,3,3,4,6,4,6,5,4,4,5,4,4,3,3,2,3,4,2,6,3,3,2,3,8,3,3,3,4,3,3,4,4,3,4,5,5,5,5,5,7,7,6,4,5,4,4,3,5,4,12,9,16,11,6,13,6,11,8,7,7,20,15,14,11,7,5,7,11,7,5],"a/半导体":[181,168,147,164,167,173,204,227,197,171,141,130,203,155,163,172,183,163,226,183,155,171,148,138,199,155,171,139,127,152,139,162,194,159,206,187,183,142,130,129,159,215,191,157,216,216,176,158,176,173,149,150,180,154,140,163,158,163,155,126,162,175,139,179,177,174,108,136,120,141,111,149,135,114,110,101,141,114,146,132,138,130,117,158,121,129,130,158,160,147,124,151,177,195,158,170,189,175,145,154,151,147,199,149,221,280,229,202,245,249,194,204,219,235,247,222,282,265,319,324,341,317,333,323,314,281,275,287,274,273,246,218,212,245,262,246,250,236,229,301,301,269,258,326,340,319,351,380,381,377,345,321,336,405,416,420,373,370,325,330,334,332,395,430,350,370,388,409,430,409,461,452,377,386,358,315,301,300,313,346,270,348,335,355,310,270,313,333,305,353,314,273,261,238,294,292,310,241,210,205,227,201,364,385,334,393,325,355,307,264,319,315,317,309,321,310,320,291,329,300,336,304,299,307,334,255,269,317,297,274,278,270,342,401,394,290,308,331,424,386,339,426,419,452,366,378,420,403,381,439],"x/沙特":[14,32,13,15,11,19,18,18,23,15,18,10,37,30,50,52,28,23,17,13,12,17,22,16,15,17,53,21,19,18,18,16,18,23,71,34,28,22,37,63,34,24,14,20,13,24,32,40,53,142,109,152,29,29,22,22,19,15,14,14,17,7,19,17,10,19,38,149,58,33,24,71,38,28,13,24,14,21,14,12,6,6,6,6,4,8,8,10,23,5,3,10,23,11,7,5,19,7,15,11,16,9,12,8,4,4,8,9,10,11,5,6,11,9,4,4,3,2,2,4,4,4,10,5,4,2,2,1,5,5,3,2,2,2,3,2,5,5,2,2,2,5,5,2,3,5,4,4,9,4,4,3,3,7,4,6,3,2,6,3,3,2,2,2,7,5,5,6,8,7,3,9,7,5,8,2,2,4,3,7,4,4,2,6,5,3,8,5,7,14,9,8,5,7,6,6,4,6,3,5,4,8,6,9,4,5,8,6,7,8,5,4,6,4,3,2,5,3,4,3,3,2,6,3,5,6,25,27,9,8,4,3,4,6,3,3,6,7,5,4,4,5,11,6,7,4,2,2,6,10],"x/美国":[811,811,841,857,858,834,836,765,832,863,901,867,739,776,694,781,874,870,840,872,895,851,849,818,836,832,762,887,832,829,874,840,819,796,784,791,792,689,759,726,817,762,791,746,813,804,797,765,765,641,577,529,471,465,567,699,525,588,514,486,221,257,524,476,464,376,563,479,720,727,725,692,696,673,772,747,750,821,686,847,924,867,884,876,940,909,863,865,746,883,880,887,695,832,631,784,732,831,779,811,793,847,808,900,888,848,875,861,886,842,846,813,852,829,834,838,901,923,854,907,885,874,849,893,618,817,761,705,686,710,836,783,883,650,835,744,680,740,546,546,600,711,701,678,673,781,734,635,590,628,688,753,762,808,783,734,823,839,829,811,811,879,723,805,850,859,776,796,764,781,662,697,711,753,792,789,773,845,740,727,708,735,786,801,788,812,843,875,780,785,768,816,842,848,768,825,786,728,682,760,796,759,784,802,819,787,839,881,857,834,854,831,849,868,827,887,846,877,851,869,897,887,884,920,895,896,810,861,878,856,878,904,846,852,812,831,847,856,880,897,885,860,809,810,843,855,850,842,860,799],"a/通信":[47,64,53,54,51,63,96,70,53,57,57,66,48,44,67,83,78,76,63,50,51,75,65,54,73,47,56,55,48,40,44,49,47,40,37,31,35,34,28,24,29,41,24,32,27,34,24,17,29,27,17,34,37,28,40,38,28,55,28,37,28,26,49,26,42,39,29,26,23,38,28,45,51,38,39,28,32,57,63,39,61,42,35,53,47,48,39,46,52,45,72,50,60,76,72,59,58,59,58,85,63,65,90,115,131,80,74,66,54,60,75,68,58,76,74,84,85,72,86,75,83,87,86,75,79,91,97,104,124,131,122,160,148,137,134,162,130,138,137,132,100,109,140,112,136,180,158,142,133,126,107,102,113,107,134,98,78,131,98,114,135,104,131,111,87,72,80,118,107,133,111,73,119,143,92,94,90,70,106,90,94,96,91,100,81,94,105,91,71,108,103,75,81,82,84,75,125,105,108,90,109,109,101,118,126,140,112,108,101,118,153,113,75,119,95,100,108,100,96,83,93,86,113,103,107,90,86,104,119,98,72,96,108,95,80,83,74,140,111,95,85,76,81,64,53,88,118,87,87,81],"x/德国":[22,22,19,14,16,20,32,29,19,15,10,14,16,21,17,13,14,14,24,19,10,14,18,16,25,19,18,14,15,33,20,24,29,29,20,31,21,91,62,57,22,24,45,53,36,33,27,38,34,17,10,10,13,14,13,14,13,26,29,20,131,132,73,41,70,154,49,31,22,23,26,37,33,41,16,14,33,19,25,27,9,30,19,22,8,13,26,18,22,13,13,14,24,19,23,18,18,16,22,23,26,19,27,15,11,17,17,15,16,26,16,27,26,28,25,30,17,14,14,14,17,16,23,19,17,11,10,23,8,13,10,9,9,10,12,10,12,23,15,13,15,17,15,10,12,15,18,14,13,10,25,19,18,19,15,14,13,14,10,10,12,10,9,9,10,7,17,15,14,13,13,19,20,23,20,25,51,52,89,71,113,121,54,72,67,74,33,22,39,35,33,37,29,25,34,21,22,18,17,25,17,23,15,18,17,21,18,12,14,19,17,11,13,9,8,6,9,5,10,11,8,12,7,9,12,15,8,10,13,28,17,10,15,19,19,23,23,27,24,17,18,21,35,52,27,20,22,20,20,21],"a/地产基建":[9,10,27,12,24,12,13,15,10,11,12,9,8,10,9,12,23,14,8,10,8,9,8,11,8,6,7,11,8,8,4,8,9,6,7,8,7,5,5,6,7,5,6,10,9,13,15,10,9,10,20,15,10,12,18,16,12,14,12,11,9,8,10,22,19,10,11,9,9,7,11,11,9,11,10,10,10,11,11,11,10,9,8,13,8,6,16,9,8,19,8,10,7,6,5,16,15,7,11,11,6,9,7,7,6,8,6,7,8,10,13,8,12,11,8,8,6,9,9,7,4,7,7,5,5,5,8,6,6,5,5,5,5,5,5,5,6,4,5,9,6,7,5,6,6,5,4,3,4,3,4,4,4,4,3,4,4,3,5,5,5,4,4,4,5,5,4,7,5,5,4,5,3,3,5,5,7,5,9,7,6,5,4,4,7,5,5,6,8,5,6,13,8,7,9,11,7,9,7,7,5,7,9,4,5,10,19,14,24,11,10,34,45,21,14,12,8,10,10,12,8,6,9,7,5,10,7,5,6,6,6,6,6,5,5,9,4,4,4,6,6,5,7,6,7,4,5,5,6,6],"x/全球":[24,14,16,20,30,25,16,19,19,19,11,11,17,17,15,14,21,11,16,14,9,14,15,20,14,18,21,13,19,29,19,37,40,40,27,39,59,84,50,71,41,48,39,53,44,39,45,46,47,34,40,60,211,97,68,52,49,62,67,63,34,28,36,41,35,52,62,30,38,26,23,26,35,31,18,25,21,16,25,21,9,34,12,13,5,9,14,16,15,14,5,9,20,9,20,18,21,19,17,33,20,12,24,11,19,14,15,20,12,21,17,25,25,19,22,20,13,13,9,10,12,12,24,13,241,114,69,174,222,154,79,138,45,204,77,167,183,90,314,327,275,137,85,139,133,76,98,213,231,238,176,99,88,75,85,121,67,49,55,54,61,40,169,81,41,72,78,50,69,87,179,92,99,99,54,54,60,37,54,56,46,50,56,37,35,26,26,22,43,44,40,32,45,38,47,39,54,71,72,54,39,78,53,48,33,38,39,32,25,35,26,37,19,25,18,10,35,33,24,28,14,24,20,19,26,21,23,18,22,21,26,22,30,29,47,47,24,22,19,25,24,30,34,31,32,30,26,39,23,47],"a/传媒":[21,20,17,17,31,55,33,25,22,24,20,23,19,14,16,16,23,17,14,14,18,22,28,27,25,22,30,17,18,15,12,19,23,22,24,24,32,78,101,73,66,55,35,33,20,23,37,33,25,21,32,28,29,32,32,32,31,35,106,89,55,35,48,27,30,31,25,17,18,29,17,21,16,16,13,20,10,13,14,14,15,21,17,15,15,13,13,14,24,18,14,13,23,24,17,24,18,16,22,17,18,16,14,17,16,12,13,17,13,14,19,26,17,16,12,16,11,13,14,11,9,11,15,10,12,12,10,14,13,9,9,10,11,10,9,15,13,9,7,9,9,11,9,9,14,12,12,11,13,14,10,10,22,14,12,14,15,14,17,17,16,12,12,12,17,12,15,9,19,15,25,27,22,20,18,21,17,15,15,22,22,16,15,13,11,10,9,11,11,11,15,26,25,18,27,28,30,18,21,17,12,13,14,10,10,12,14,21,22,15,14,14,13,11,20,31,21,35,24,24,20,14,16,21,17,21,17,16,19,21,33,41,26,30,40,33,32,31,28,31,23,34,22,17,20,23,22,16,17,21],"x/日本":[94,91,78,55,61,73,63,88,51,56,38,66,149,94,69,80,35,56,64,48,36,59,57,92,74,67,61,34,90,53,36,33,63,74,59,55,62,73,69,64,46,114,65,68,51,52,43,62,57,50,24,14,25,58,54,75,48,117,177,271,145,173,109,147,109,113,163,62,71,81,112,115,113,113,66,84,80,51,166,65,28,37,31,39,23,35,57,66,100,49,32,49,161,86,151,64,123,83,118,69,92,61,74,40,46,87,48,56,48,68,86,75,51,80,83,61,52,35,25,44,32,69,66,44,52,33,61,72,57,92,54,53,49,117,59,68,91,102,98,73,91,106,170,148,163,107,114,117,130,100,85,99,102,73,96,97,68,71,81,106,99,58,86,92,72,40,101,100,116,95,121,156,138,98,105,107,81,45,64,104,109,65,81,66,78,65,57,58,96,99,112,80,56,66,89,76,94,142,71,92,92,95,102,85,92,118,70,50,67,73,73,104,98,78,48,30,44,59,65,48,50,57,46,36,48,49,41,41,53,61,48,39,78,60,101,71,67,60,50,40,43,62,80,70,70,70,78,79,53,66],"x/欧洲":[11,6,11,12,9,13,18,24,16,9,7,6,11,15,10,9,5,4,10,6,6,7,8,7,9,9,9,4,6,7,5,8,9,13,12,12,13,17,12,7,5,10,20,34,18,17,27,13,15,7,5,4,5,5,4,11,6,11,9,10,136,138,72,82,143,198,70,24,17,17,11,26,28,22,11,11,19,9,11,8,4,7,16,17,10,9,9,8,17,6,20,10,13,14,14,13,14,10,11,9,15,11,19,7,6,6,14,12,11,11,14,13,14,10,10,7,5,5,4,3,5,6,7,9,4,5,6,5,4,6,5,5,5,6,6,4,6,17,11,28,8,10,9,13,8,8,9,5,8,9,13,7,12,7,9,7,6,8,6,5,5,4,5,4,7,5,11,9,13,6,9,12,15,11,14,12,12,8,12,12,10,13,11,9,10,9,9,7,11,12,19,10,13,6,12,12,25,13,10,24,10,11,8,7,8,17,12,7,7,10,9,6,6,11,7,5,4,5,5,11,8,6,6,5,5,5,6,4,5,8,9,12,9,12,9,9,12,11,11,9,10,7,17,15,13,11,13,10,9,11],"x/中韩半导体":[521,377,345,641,604,621,714,947,975,408,277,305,518,538,1384,1322,556,455,691,390,325,668,534,562,840,943,992,628,810,1140,957,902,1163,2306,2447,1761,1233,830,439,633,1129,1189,856,945,1096,1030,885,513,2163,794,691,512,369,841,1440,1284,838,803,677,365,362,629,667,820,1479,2182,1134,613,773,686,1612,725,982,1032,572,1205,2217,1009,1676,897,326,483,553,468,191,589,529,506,599,308,338,584,740,1256,1116,746,1062,778,566,749,547,885,1856,757,1058,2245,2380,1324,1542,75,1754,2072,1426,5533,4581,1798,951,915,1988,710,1378,1557,855,1024,746,614,641,1139,1095,441,919,980,606,956,1193,549,1653,1442,1057,2066,1681,1599,1427,1937,2325,2059,2870,2177,2317,1878,2211,2537,2511,1851,2510,2612,1856,2745,1772,2006,1791,2519,2686,3192,4121,3094,3447,2378,5274,3923,2411,3631,4340,3906,5169,4149,2165,1747,2129,2014,1373,2232,2000,1551,1572,3331,1177,1805,2702,3067,1522,2745,2166,1283,2208,1867,3452,4386,1852,3115,1891,2227,3894,4674,2838,2765,1767,1722,1414,1027,1374,1721,1101,755,1265,607,1417,1109,1202,1420,1301,1363,1360,916,1730,1428,1185,2233,1970,2747,3469,2174,3575,2045,1352,1379,1756,3433,3687,2549,1555,4594,4754,4446,1978,4316,3317,2369,3041,5631],"x/东南亚":[11,7,12,15,9,8,9,9,8,8,7,11,11,11,15,11,10,9,8,9,6,8,8,9,13,13,22,6,4,17,13,6,10,10,17,29,15,16,8,7,8,7,11,14,17,11,13,15,12,10,15,2,4,7,7,10,11,13,14,10,4,4,7,7,8,11,10,7,7,6,7,7,9,7,6,7,5,8,33,5,3,5,3,6,2,3,5,4,9,2,4,4,10,3,9,4,7,6,7,6,6,3,4,4,11,4,3,8,5,6,5,5,7,9,9,6,2,4,2,2,3,3,11,5,55,7,85,15,14,13,8,6,3,8,3,2,7,10,9,6,6,7,8,5,5,4,6,4,10,4,4,7,7,7,4,7,4,9,4,5,4,4,2,3,4,6,5,4,10,5,5,7,6,6,3,4,4,2,21,13,5,3,3,1,5,2,3,2,11,4,7,6,3,2,3,4,4,3,2,7,4,3,10,7,6,7,4,4,8,5,6,3,3,1,1,1,2,2,2,4,2,1,2,1,1,2,2,2,2,2,3,2,2,4,2,2,3,2,3,1,2,2,4,4,3,4,3,3,3,6]}};
var MKT_HIST = {"d":["2025-11-18","2025-11-19","2025-11-20","2025-11-21","2025-11-24","2025-11-25","2025-11-26","2025-11-27","2025-11-28","2025-12-01","2025-12-02","2025-12-03","2025-12-04","2025-12-05","2025-12-08","2025-12-09","2025-12-10","2025-12-11","2025-12-12","2025-12-15","2025-12-16","2025-12-17","2025-12-18","2025-12-19","2025-12-22","2025-12-23","2025-12-24","2025-12-25","2025-12-26","2025-12-29","2025-12-30","2025-12-31","2026-01-05","2026-01-06","2026-01-07","2026-01-08","2026-01-09","2026-01-12","2026-01-13","2026-01-14","2026-01-15","2026-01-16","2026-01-19","2026-01-20","2026-01-21","2026-01-22","2026-01-23","2026-01-26","2026-01-27","2026-01-28","2026-01-29","2026-01-30","2026-02-02","2026-02-03","2026-02-04","2026-02-05","2026-02-06","2026-02-09","2026-02-10","2026-02-11","2026-02-12","2026-02-13","2026-02-24","2026-02-25","2026-02-26","2026-02-27","2026-03-02","2026-03-03","2026-03-04","2026-03-05","2026-03-06","2026-03-09","2026-03-10","2026-03-11","2026-03-12","2026-03-13","2026-03-16","2026-03-17","2026-03-18","2026-03-19","2026-03-20","2026-03-23","2026-03-24","2026-03-25","2026-03-26","2026-03-27","2026-03-30","2026-03-31","2026-04-01","2026-04-02","2026-04-03","2026-04-07","2026-04-08","2026-04-09","2026-04-10","2026-04-13","2026-04-14","2026-04-15","2026-04-16","2026-04-17","2026-04-20","2026-04-21","2026-04-22","2026-04-23","2026-04-24","2026-04-27","2026-04-28","2026-04-29","2026-04-30","2026-05-06","2026-05-07","2026-05-08","2026-05-11","2026-05-12","2026-05-13","2026-05-14","2026-05-15","2026-05-18","2026-05-19","2026-05-20","2026-05-21","2026-05-22","2026-05-25","2026-05-26","2026-05-27","2026-05-28","2026-05-29","2026-06-01","2026-06-02","2026-06-03","2026-06-04","2026-06-05","2026-06-08","2026-06-09","2026-06-10","2026-06-11","2026-06-12","2026-06-15","2026-06-16","2026-06-17","2026-06-18","2026-06-22","2026-06-23","2026-06-24","2026-06-25","2026-06-26","2026-06-29","2026-06-30","2026-07-01","2026-07-02","2026-07-03","2026-07-06","2026-07-07","2026-07-08","2026-07-09","2026-07-10","2026-07-13","2026-07-14","2026-07-15","2026-07-16","2026-07-17","2026-07-20","2026-07-21","2026-07-22","2026-07-23","2026-07-24","2026-07-27","2026-07-28","2026-07-29","2026-07-30","2026-07-31","2026-08-03","2026-08-04","2026-08-05","2026-08-06","2026-08-07","2026-08-10","2026-08-11","2026-08-12","2026-08-13","2026-08-14","2026-08-17","2026-08-18","2026-08-19","2026-08-20","2026-08-21","2026-08-24","2026-08-25","2026-08-26","2026-08-27","2026-08-28","2026-08-31","2026-09-01","2026-09-02","2026-09-03","2026-09-04","2026-09-07","2026-09-08","2026-09-09","2026-09-10","2026-09-11","2026-09-14","2026-09-15","2026-09-16","2026-09-17","2026-09-18","2026-09-21","2026-09-22","2026-09-23","2026-09-24","2026-09-28","2026-09-29","2026-09-30","2026-10-08","2026-10-09","2026-10-12","2026-10-13","2026-10-14","2026-10-15","2026-10-16","2026-10-19","2026-10-20","2026-10-21","2026-10-22","2026-10-23","2026-10-26","2026-10-27","2026-10-28","2026-10-29","2026-10-30","2026-11-02","2026-11-03","2026-11-04","2026-11-05","2026-11-06","2026-11-09","2026-11-10","2026-11-11","2026-11-12","2026-11-13","2026-11-16","2026-11-17","2026-11-18","2026-11-19","2026-11-20","2026-11-23","2026-11-24","2026-11-25","2026-11-26","2026-11-27"],"c":[106,105,107,107,121,128,154,163,137,145,144,140,132,130,151,164,160,159,165,143,131,146,148,143,153,142,154,143,125,130,141,140,136,130,137,131,128,122,119,126,123,146,139,135,156,156,136,121,133,143,115,131,146,147,129,123,118,137,124,118,132,127,134,128,147,138,121,125,119,142,118,115,128,128,120,112,127,129,144,126,147,120,128,138,130,124,120,131,135,126,146,154,157,164,168,164,165,163,151,167,157,158,170,173,192,187,170,157,177,188,178,166,191,190,186,187,195,200,206,218,218,226,242,242,251,239,230,223,220,239,230,235,216,233,216,216,206,208,219,244,234,218,219,230,243,241,247,244,231,219,211,217,222,234,251,251,246,259,230,228,232,220,236,248,218,214,218,245,233,242,236,202,219,235,218,231,221,199,210,209,207,240,221,219,192,199,202,191,176,207,208,190,176,168,162,165,207,197,189,182,212,212,216,228,223,238,215,229,201,186,198,185,179,190,178,161,177,168,186,176,188,190,183,190,193,182,173,189,180,178,164,179,188,185,175,172,176,201,216,198,180,190,193,203,184,194,206,182,188,204],"b":[243,225,277,64,793,812,326,551,790,629,302,278,280,814,639,252,469,146,508,439,171,699,552,833,570,290,799,726,358,388,344,475,782,761,410,701,746,769,300,508,429,445,673,423,591,665,736,302,364,321,338,466,144,902,616,314,513,861,427,395,392,281,738,698,474,627,216,106,320,760,795,271,845,380,287,284,544,161,675,95,119,55,942,900,172,813,558,177,834,174,135,747,945,218,732,460,700,334,802,413,639,378,527,256,393,627,328,737,531,719,644,668,599,249,602,197,332,456,662,311,129,736,416,256,182,542,282,684,268,321,251,588,128,637,297,263,724,723,515,310,384,531,501,269,233,146,470,568,784,417,690,357,124,302,471,686,151,764,624,465,78,333,564,282,778,103,948,470,772,322,864,752,672,682,522,527,756,307,761,211,461,803,362,81,765,478,271,772,544,637,552,592,608,244,355,448,605,637,339,181,117,585,204,774,494,780,822,451,343,213,169,643,464,320,586,216,552,179,77,603,435,674,389,86,826,411,111,767,147,166,851,399,850,883,139,404,788,673,162,144,216,238,250,123,57,847,360,110,333,965],"n":[5130,5134,5135,5137,5133,5130,5129,5128,5127,5127,5129,5134,5133,5130,5133,5133,5129,5133,5135,5134,5135,5136,5137,5136,5133,5135,5139,5142,5141,5143,5142,5145,5146,5147,5149,5148,5147,5148,5141,5142,5144,5147,5149,5154,5152,5153,5154,5151,5151,5150,5151,5151,5153,5153,5156,5155,5155,5155,5156,5156,5161,5159,5160,5157,5156,5156,5155,5157,5158,5159,5159,5163,5161,5164,5164,5163,5162,5160,5160,5160,5161,5163,5161,5160,5161,5156,5153,5155,5159,5160,5161,5160,5164,5166,5167,5168,5171,5169,5170,5171,5167,5170,5171,5169,5168,5167,5162,5138,5142,5175,5177,5175,5174,5174,5178,5178,5178,5181,5176,5180,5183,5183,5185,5185,5184,5185,5184,5182,5181,5185,5185,5187,5185,5185,5183,5181,5182,5177,5182,5178,5175,5178,5182,5180,5180,5180,5177,5177,5180,5184,5184,5185,5184,5184,5184,5184,5188,5190,5191,5190,5189,5191,5191,5192,5192,5191,5186,5188,5187,5190,5191,5191,5190,5193,5193,5195,5199,5197,5198,5199,5199,5197,5197,5197,5197,5199,5202,5202,5204,5204,5202,5201,5201,5203,5205,5204,5203,5204,5203,5202,5203,5204,5204,5204,5207,5208,5208,5207,5209,5209,5209,5209,5210,5207,5208,5210,5209,5212,5212,5214,5211,5215,5214,5215,5216,5214,5214,5215,5214,5215,5215,5213,5216,5215,5216,5216,5215,5217,5216,5215,5216,5216,5216,5216,5215,5212,5218,5215,5220,5218],"u":[1234,1141,1383,327,3992,4045,1626,2720,3965,3124,1502,1394,1408,4115,3177,1272,2332,744,2533,2185,869,3465,2733,4222,2820,1468,3970,3587,1779,1949,1725,2347,3943,3821,2071,3519,3703,3858,1513,2552,2160,2242,3396,2128,2946,3357,3692,1530,1847,1626,1709,2347,735,4576,3128,1579,2566,4362,2140,1968,1993,1423,3754,3519,2389,3154,1103,547,1624,3853,4055,1374,4285,1915,1455,1426,2733,818,3422,487,613,286,4849,4602,875,4139,2800,898,4219,888,691,3797,4865,1113,3697,2307,3503,1694,4050,2086,3194,1907,2649,1301,1988,3174,1658,3726,2667,3641,3246,3372,3022,1273,3034,1008,1690,2306,3353,1594,665,3732,2116,1309,934,2747,1444,3510,1369,1641,1292,2978,661,3211,1518,1345,3701,3660,2617,1592,1957,2686,2548,1380,1195,750,2386,2894,4037,2106,3520,1814,638,1529,2376,3507,777,3914,3194,2341,404,1705,2867,1430,3993,534,4878,2370,3963,1632,4391,3862,3401,3423,2637,2669,3874,1554,3858,1079,2319,4065,1839,418,3911,2401,1380,3963,2757,3187,2795,2997,3090,1246,1802,2247,3038,3257,1728,929,604,2938,1053,3886,2502,3936,4214,2282,1757,1084,862,3260,2344,1633,2988,1109,2790,916,398,3061,2200,3432,1941,447,4196,2082,575,3871,756,852,4381,2021,4331,4537,716,2043,4000,3380,837,744,1108,1215,1277,637,297,4306,1837,567,1683,5024],"w":[3841,3926,3618,4793,1042,939,3356,2215,1052,1840,3477,3623,3619,940,1795,3785,2641,4358,2455,2794,4218,1491,2221,849,2125,3586,996,1353,3190,3068,3286,2594,1102,1197,2983,1502,1260,1158,3529,2476,2879,2793,1652,2906,2037,1691,1325,3531,3223,3442,3349,2693,4380,499,1950,3448,2434,707,2872,3018,3090,3637,1335,1524,2653,1873,4007,4590,3448,1216,1043,3696,787,3118,3615,3598,2293,4274,1650,4654,4518,4871,296,511,4217,952,2214,4173,838,4221,4443,1287,284,4000,1352,2708,1499,3374,998,2970,1806,3144,2377,3782,3070,1889,3396,1329,2354,1421,1794,1678,2022,3843,2004,4112,3399,2756,1711,3529,4485,1336,2973,3810,4207,2317,3669,1622,3737,3476,3847,2086,4504,1831,3591,3767,1410,1401,2466,3544,3134,2370,2540,3759,3935,4389,2686,2200,1109,2950,1580,3272,4524,3527,2670,1607,4371,1212,1927,2691,4753,3413,2215,3645,1139,4626,268,2670,1172,3444,693,1277,1662,1596,2410,2394,1249,3504,1212,4040,2714,996,3236,4756,1201,2624,3703,1172,2307,1820,2265,2069,1994,3855,3274,2771,1985,1855,3366,4191,4564,2081,4100,1133,2558,1109,913,2780,3365,4000,4244,1809,2712,3464,2107,4035,2265,4213,4789,2019,2861,1660,3054,4737,885,2988,4599,1175,4398,4290,766,3044,763,603,4429,3008,1073,1646,4317,4414,4019,3882,3822,4530,4896,779,3266,4585,3374,181],"p5":[409,401,417,388,413,418,437,439,413,411,413,414,416,422,441,449,431,441,443,429,416,434,434,409,428,442,431,422,430,430,441,447,438,432,434,425,418,396,408,405,414,416,402,403,410,421,404,394,410,433,434,420,428,456,441,421,417,424,421,429,429,424,413,417,423,424,406,400,413,427,407,411,420,423,415,409,417,413,427,419,439,394,412,434,429,419,408,421,421,407,418,425,426,439,458,450,456,446,440,446,445,442,453,455,468,450,427,438,444,448,447,437,440,444,447,450,451,438,442,446,441,457,468,476,485,479,476,475,483,508,484,493,468,489,477,482,486,478,487,502,510,498,510,507,523,526,519,514,505,494,490,484,492,507,533,525,503,532,508,498,489,482,502,533,511,500,500,520,502,509,506,474,491,517,497,507,496,482,477,486,474,496,480,479,466,472,478,449,444,473,470,447,424,425,428,425,462,449,439,434,449,451,460,475,481,477,438,456,424,419,430,420,418,427,417,410,416,410,425,407,411,423,440,438,424,426,407,425,423,404,402,432,427,442,435,423,417,448,464,444,429,433,437,454,431,428,467,436,435,448],"a":[19166,17219,17055,19621,17251,18076,17815,17083,15839,18718,15918,16605,15472,17088,20349,19020,17750,18557,20908,17722,17209,17985,16513,17179,18578,18928,18759,19220,21570,21367,21318,20415,25438,28006,28510,27973,31198,35976,36474,39368,28998,30229,27039,27740,25981,26889,30820,32443,28918,29585,32229,28325,25821,25407,24778,21715,21430,22474,20958,19805,21396,19803,21996,24603,25361,24854,30184,31268,23635,23883,21969,26456,23963,25069,24405,23980,23234,22060,20446,21092,22849,24283,20807,21736,19419,18516,19138,19868,20090,18413,16549,16130,24288,21327,23174,21487,23819,24133,23329,24222,25773,23954,25580,28029,26287,25876,25348,25888,27365,32249,31423,30473,35315,32412,32388,33609,33384,28897,28843,29517,34794,28956,32043,32422,32291,29666,33173,28756,27915,31288,27562,30677,27912,26355,26180,25507,32133,30297,30636,30908,33088,37353,34390,32731,35922,35371,35161,32723,36579,34313,31811,30896,25800,25625,29125,33814,28166,27027,25689,24017,26531,27003,29539,26516,21939,19302,19344,20245,22950,23392,25402,19961,22053,26584,25264,26606,25219,23095,21513,25496,21417,23866,23925,24864,20771,18784,20065,18272,18072,21246,20995,21294,20282,17883,17575,20296,19434,19582,18525,16434,19648,16275,16123,18372,18207,20766,20311,21328,17646,16529,17025,14026,14292,16817,19001,15373,16683,14139,16293,15550,14369,14557,14289,15255,19555,16083,14601,16279,15559,16739,17829,16999,20370,21174,16574,14823,15028,16759,19316,16553,14841,14572,13694,13046,14218,15524,16547,13827,13171,19992],"t3":["集成电路","电子元件","通信传输设备"],"t":[[235,153,159],[235,213,40],[235,153,213],[235,213,155],[235,213,40],[213,235,40],[213,235,153],[213,235,153],[213,235,153],[235,213,153],[213,235,153],[213,235,153],[235,213,129],[213,235,155],[213,235,153],[153,213,235],[213,235,153],[213,235,153],[213,235,153],[213,235,153],[235,213,129],[213,235,153],[213,235,129],[213,235,129],[213,235,153],[213,235,153],[235,213,153],[235,213,129],[235,129,213],[235,129,153],[235,129,213],[129,235,213],[235,155,213],[235,213,155],[235,155,213],[235,213,129],[235,213,155],[235,155,213],[235,213,40],[213,235,198],[235,213,155],[235,155,213],[235,129,155],[235,155,129],[235,155,129],[235,155,213],[235,155,213],[235,155,129],[235,155,213],[235,213,155],[235,155,213],[235,213,155],[235,213,155],[235,213,155],[213,235,155],[235,213,82],[213,235,153],[213,235,82],[235,213,155],[213,235,92],[235,213,155],[235,213,155],[235,213,153],[235,153,155],[235,153,155],[235,213,153],[213,235,155],[235,213,155],[235,213,155],[213,155,235],[213,155,235],[235,155,213],[213,235,155],[213,235,155],[213,155,235],[235,155,213],[235,213,155],[153,235,213],[235,213,153],[235,213,155],[213,235,155],[235,213,155],[235,213,155],[213,235,155],[213,155,235],[213,235,155],[213,235,155],[213,235,155],[235,213,155],[213,235,155],[213,235,155],[213,235,155],[213,235,153],[213,235,153],[213,235,155],[213,235,153],[213,235,153],[235,213,153],[235,213,155],[213,235,153],[213,235,153],[213,153,235],[213,235,153],[213,235,153],[213,235,153],[235,213,155],[235,213,153],[235,153,155],[235,153,213],[235,155,153],[235,213,155],[235,213,153],[235,213,155],[235,213,153],[235,153,155],[235,155,153],[235,155,213],[235,155,153],[235,155,213],[235,155,213],[235,155,153],[235,153,155],[235,153,155],[235,153,155],[235,153,155],[235,153,155],[235,153,155],[235,153,155],[235,153,213],[235,153,213],[235,153,155],[213,235,153],[213,235,153],[213,153,235],[235,153,213],[213,235,153],[235,153,213],[235,153,213],[153,235,213],[235,153,155],[235,153,155],[235,153,155],[235,153,213],[235,153,155],[235,153,213],[235,153,213],[235,155,153],[235,155,153],[235,153,155],[235,153,155],[235,153,155],[235,153,155],[235,153,155],[235,153,155],[235,213,153],[235,213,155],[235,155,153],[235,213,153],[235,153,155],[235,155,153],[235,213,155],[235,213,155],[235,213,153],[235,213,155],[235,153,213],[235,155,153],[235,153,155],[235,213,153],[235,213,153],[235,213,153],[235,213,153],[235,153,213],[235,213,153],[235,213,153],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,213,153],[235,153,213],[235,153,213],[235,153,213],[235,213,153],[235,213,153],[235,213,153],[235,213,153],[235,153,213],[235,153,213],[235,153,155],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[153,235,213],[153,213,235],[153,235,213],[153,213,235],[153,235,213],[153,235,213],[235,153,213],[153,235,213],[235,153,213],[235,153,213],[235,153,213],[153,235,155],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,213,153],[235,153,213],[235,153,155],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,213,153],[235,213,153],[235,153,213],[235,153,213],[235,153,155],[235,153,155],[235,153,213],[235,153,155],[235,153,213],[235,153,213],[235,153,213],[235,153,213],[235,153,213]],"ind":["LED","PC、服务器及硬件","一般物业经营","专业工程","专业市场","专用计算机设备","丝绸","中药生产","乘用车","乳制品","云服务(含IDC、CDN)","仪器仪表","体育服务","保健护理产品","保险","信托","储能设备","光学元件","公交","其他专业服务","其他专用机械","其他专用车辆","其他互联网服务","其他互联网金融","其他交运设备","其他休闲服务","其他化学制品","其他化学原料","其他发电","其他基础建设","其他家电","其他建材","其他文娱用品","其他橡胶制品","其他电子器件","其他电气设备","其他电源设备","其他稀有小金属","其他纤维","其他纺织","其他软件服务","其他轻工","其他输变电设备","其他通用机械","其他酒类","其他金属新材料","其他铁路设备","其他非银行金融","养殖","内燃机","农产品加工","农用机械","农药","制冷空调设备","动漫","动物用药","包装印刷","化学制剂","化学原料药","化学新材料","化学辅料药","医疗器械","医疗服务","医药商业","半导体分立器件","半导体材料","卫星应用","印刷包装机械","印染","印染化学品","合成树脂","商用车","啤酒","园区开发","园林工程","国有银行","在线教育","地面装备","基础件","基础软件","塑料制品","复合肥","太阳能","娱乐用品","家具制造","家纺","小家电","工业机器人","工程机械","平面媒体","幼儿教育","建筑装饰设计","影视","成人教育","房地产开发","房地产服务","房屋建筑","摩托车","教育信息化服务","文化用品","新能源发电","旅游服务","无机盐","日用化学品","显示器件","普钢","景区","有线电视","服务机器人","服装","服饰辅料","木材加工","机场","机床设备","林业种植","棉纺","楼宇设备","毛纺","民爆用品","氟化工","氨纶","氮肥","氯碱","水利建设","水务","水泥","水电","汽车服务","汽车销售","汽车零部件","油田服务","海洋工程装备","海洋渔业","涂料涂漆","消费电子设备","涤纶","淡水渔业","港口","游戏娱乐","火电","热电","焦炭","煤炭开采洗选","照明设备","燃气","物流","特钢","环保","环保设备","玻璃","玻纤","珠宝首饰","生物医药","电子元件","电子商务B2B","电子设备制造","电机","电气仪表","电气自控设备","电池材料","电线电缆","白色家电","白酒","百货","石油加工","石油天然气开采","石油天然气贸易","矿山冶金机械","磁性材料","磷化工","磷肥","种子","种植业","稀土","空气","第三方支付","管材","粘胶纤维","纯碱","纺织服装机械","维纶","综合","综合互联网服务","综合电力设备商","网上购物","网络媒体","网络电视","耐火材料","聚氨酯","肉制品","股份制与城商行","航天装备","航空","航空装备","航运","船舶制造","营销服务","葡萄酒","行业应用软件","装修装饰","视听器材","证券","调味品","调查与咨询服务","贸易","赛事运营与传播","起重运输设备","超市","路桥建设","轨道交通设备","轮胎","软饮料","连锁","通信传输设备","通信终端设备","通信运营","通信配套服务","造纸","酒店","金属制品","钢结构","钨","钾肥","铁矿石","铁路专用设备及器材","铁路城轨建设","铁路车辆及动车组","铁路运输","铅锌","铜","铝","锂","锡","锦纶","陶瓷","集成电路","非金属新材料","风能","食品综合","餐饮","饲料","高速公路","黄酒","黄金"],"inds":244,"t3p":[[146,-78,-696],[-23,244,109],[-154,-51,50],[-419,-444,-424],[80,110,289],[723,234,327],[673,347,281],[109,215,18],[-37,169,211],[326,419,120],[37,64,-5],[-114,-303,-121],[215,3,95],[277,-18,85],[576,333,566],[513,256,57],[300,298,-91],[-396,225,-112],[259,172,46],[-169,-202,-213],[-187,-385,78],[632,150,451],[1,65,140],[135,-221,385],[577,260,392],[-138,67,162],[259,232,440],[188,47,452],[22,50,95],[34,337,128],[184,261,-42],[135,-220,63],[550,463,294],[302,-1,147],[235,194,257],[205,83,231],[209,235,250],[335,477,389],[-299,-166,-86],[367,237,542],[74,97,196],[426,496,-121],[12,216,-70],[-22,-41,-64],[497,162,148],[-16,319,331],[116,507,-15],[-303,-358,-419],[377,272,211],[256,154,15],[-392,-324,-81],[142,503,180],[-654,-175,-363],[95,327,547],[-239,-278,-322],[-108,-330,-434],[-24,-161,118],[652,439,466],[61,119,64],[-288,-98,-99],[386,300,266],[72,-403,5],[74,434,528],[129,472,193],[306,532,289],[40,-79,-150],[468,-159,113],[-622,-263,-518],[8,-54,365],[276,311,236],[-119,307,44],[-182,-8,-272],[639,360,414],[119,-131,184],[-47,-287,-100],[-36,-221,-133],[446,78,292],[-271,-274,-613],[390,610,467],[-345,-32,-97],[377,-104,-33],[-534,-356,-464],[334,362,237],[462,275,421],[-204,-356,-214],[75,113,29],[364,68,-23],[-111,-355,-359],[362,297,311],[28,-317,-207],[470,71,195],[159,378,92],[670,600,819],[395,105,151],[56,260,332],[-23,171,272],[149,338,393],[28,-171,-120],[199,404,83],[514,110,401],[249,172,205],[77,113,-172],[533,398,403],[-69,-224,-126],[-473,295,-81],[457,141,423],[-111,-221,-59],[13,225,211],[689,200,-7],[522,761,420],[257,629,333],[-194,333,188],[628,387,802],[45,315,160],[341,382,440],[-144,-122,-298],[82,-176,-439],[195,442,344],[402,113,59],[555,270,139],[-442,-265,-220],[388,862,465],[851,358,375],[132,136,-83],[-140,-79,4],[200,403,227],[-585,-80,-404],[-521,-326,-447],[159,416,765],[387,64,464],[254,422,294],[-142,-499,-313],[-215,-417,-346],[670,666,570],[-31,-295,-337],[-125,167,129],[-169,37,-127],[702,898,774],[412,231,554],[599,502,517],[493,251,302],[299,59,147],[-110,-520,-184],[645,412,376],[555,554,321],[-136,-332,-733],[385,266,-230],[418,381,427],[-197,-77,-276],[-686,-656,-832],[-71,21,146],[113,-395,-6],[63,-253,-179],[0,-319,-298],[893,613,583],[-555,-350,-322],[-421,-689,-872],[170,589,639],[-525,-306,-537],[-492,-563,-288],[-750,-1082,-1074],[-373,-72,-604],[1128,900,808],[24,-403,-280],[-540,-31,-60],[147,-97,-353],[-29,629,254],[-714,-1305,-769],[-60,171,-7],[-513,-817,-590],[317,434,420],[-570,-147,39],[483,1090,785],[573,-125,704],[219,385,228],[390,676,117],[-124,59,-394],[-98,28,113],[251,254,429],[-121,-158,-57],[156,255,466],[669,446,363],[-88,-101,-84],[-782,-864,-939],[-45,23,424],[105,324,241],[-379,-455,-393],[24,108,80],[104,5,5],[525,611,577],[-143,-12,-174],[285,313,325],[-199,-454,-127],[-189,-115,-226],[-33,106,-82],[-358,-218,-166],[263,698,806],[146,-110,26],[140,264,-54],[135,-68,-171],[251,264,-140],[216,-135,-295],[85,187,9],[429,293,558],[-228,60,111],[464,117,241],[91,270,224],[184,43,-86],[152,42,101],[-259,-456,-312],[-505,-674,-896],[122,341,-50],[-349,-296,-70],[-546,-148,-471],[-18,-431,-95],[-333,-393,-539],[-67,305,230],[-278,-31,-442],[-309,-166,-559],[-7,-266,45],[-191,-36,184],[197,154,56],[96,111,112],[-187,-747,-593],[529,91,204],[-331,-604,-383],[-412,-353,-350],[565,445,639],[-502,-709,-874],[-502,-446,-859],[176,-58,53],[-609,-703,-965],[1218,873,963],[199,-66,-350],[-352,-588,-700],[69,302,212],[313,231,361],[393,1184,625],[126,-380,-140],[-247,-734,-711],[-677,-796,-1003],[15,-193,-117],[182,451,298],[35,-39,119],[-535,-201,-569],[213,457,641],[223,30,-49],[-764,-411,-239],[5,338,341],[1542,1130,1645]],"t3a":[[811,618,608],[698,564,545],[639,610,576],[832,637,632],[736,678,667],[815,809,683],[1133,879,732],[1084,995,701],[772,770,620],[1079,930,713],[886,805,605],[1013,745,564],[793,714,537],[840,760,625],[1158,1057,858],[1091,1081,948],[989,986,866],[1206,939,808],[1290,1284,882],[927,917,686],[814,792,646],[1021,842,766],[970,844,626],[906,797,752],[1115,966,769],[989,929,778],[1042,924,922],[964,906,875],[930,915,848],[1008,894,882],[1083,1038,878],[1021,932,896],[1358,1065,1033],[1400,1144,1103],[1588,1178,1153],[1530,1102,1044],[1454,1308,1229],[1649,1433,1313],[1535,1466,1348],[1684,1684,1587],[1354,1121,1089],[1998,1247,1174],[1657,1084,1021],[1633,1078,1039],[2003,1062,992],[2046,1146,1010],[1794,1279,1119],[1657,1181,1102],[1766,1048,1045],[2098,1093,1037],[1744,1033,943],[1531,1151,1042],[1437,1382,947],[1425,1314,1000],[1231,1106,872],[1000,892,768],[969,875,685],[1184,1123,778],[989,913,695],[953,754,628],[1110,978,741],[1021,808,695],[1130,982,831],[1202,1062,896],[1413,1323,998],[1263,1121,1048],[1343,1216,1100],[1385,1376,1148],[995,928,883],[1217,1088,1087],[895,859,843],[1046,1023,977],[1073,1012,970],[1214,1029,968],[1031,1011,891],[913,893,869],[1162,905,882],[968,943,932],[1046,958,942],[934,875,839],[1296,1081,989],[1032,976,913],[944,896,828],[1105,978,922],[890,844,791],[812,761,715],[851,743,712],[998,868,731],[982,957,773],[874,796,654],[1119,682,623],[984,854,647],[1386,1386,1044],[1365,1142,997],[1521,1261,1113],[1275,1193,1049],[1333,1318,1283],[1420,1323,1183],[1271,1203,1056],[1483,1318,1249],[1477,1300,1268],[1302,1264,1230],[1606,1415,1321],[1806,1600,1439],[1854,1808,1392],[1947,1578,1322],[1714,1316,1279],[1622,1291,1142],[2362,1265,1213],[2831,1649,1577],[2366,1653,1574],[2113,1520,1433],[2827,2002,1923],[2421,1983,1753],[2480,1778,1765],[2518,1904,1859],[2918,1902,1695],[2481,1852,1460],[2659,1735,1547],[3228,1702,1507],[3528,2094,1949],[2753,2002,1780],[3538,2246,1982],[3585,2314,1950],[3752,2219,2139],[3190,2093,1815],[3235,2403,1988],[2672,2090,1637],[2301,2009,1824],[2910,2387,2192],[2366,2163,1818],[2654,2358,2212],[2088,1998,1944],[2155,2009,1985],[2101,1803,1738],[1889,1868,1742],[2554,2052,2006],[2306,2009,1999],[2446,2251,2017],[2781,2640,2130],[3178,2496,2080],[3223,2698,2234],[3124,2317,2088],[3479,2156,1907],[3669,2700,2364],[3678,2572,2280],[3840,2423,2421],[3603,2206,2173],[3853,2365,2215],[3374,2179,1960],[2980,1986,1761],[3065,1872,1768],[2826,1517,1392],[3103,1470,1430],[3631,1872,1793],[4292,2129,2062],[3703,1615,1605],[3499,1762,1749],[2875,1555,1471],[2648,1433,1401],[2925,1716,1518],[2836,1661,1444],[3317,1953,1689],[3281,1734,1555],[2351,1235,1191],[2206,980,936],[2153,1050,1023],[2489,1402,1067],[2815,1266,1256],[2771,1567,1328],[3012,1571,1419],[2131,977,929],[2175,1491,1159],[2669,2005,1566],[2414,1604,1502],[2555,1841,1762],[2261,1753,1560],[1864,1591,1132],[1851,1406,1266],[2211,1730,1393],[1827,1310,1289],[2573,1600,1554],[2435,1579,1269],[2529,1549,1366],[1790,1145,1050],[1471,1180,1095],[1766,1231,1051],[1420,1143,934],[1300,1003,877],[1756,1338,1308],[1561,1484,1319],[1691,1335,1022],[1431,1127,1014],[1189,923,890],[1065,1001,786],[1350,1126,880],[1471,1319,1226],[1414,1342,1102],[1227,1189,1081],[1167,984,836],[1511,1338,1309],[1445,1018,994],[1458,1153,868],[1517,1471,1208],[1388,1347,1323],[2073,1479,1396],[1673,1529,1172],[2045,1574,1268],[1337,1333,871],[1156,1137,789],[1284,1084,1000],[991,869,741],[1104,802,655],[1347,996,856],[1401,1099,886],[988,868,625],[1128,1009,809],[931,873,565],[1236,1034,757],[1157,925,651],[1160,869,670],[1222,848,693],[1020,864,733],[1196,873,834],[1738,1032,998],[1380,832,717],[1165,725,632],[1429,853,797],[1238,811,751],[1220,937,827],[1266,908,743],[1318,878,840],[1747,1057,1025],[1877,1043,1007],[1376,792,729],[1082,755,707],[1180,774,690],[1344,1078,954],[1920,1149,1111],[1506,925,845],[1257,714,707],[1412,697,661],[1275,737,629],[1463,617,566],[1320,715,576],[1349,902,757],[1488,1023,900],[1179,725,615],[1057,778,641],[1902,1121,1059]],"cVer":"em2016-l3","cStale":false};
var STATE_HOLD = {"asOf":"2025-12-31","src":"国家队 2025 年报持仓池","note":"2026 年中报起不再披露前十大持有人，之后只能看净申赎","list":[["510300","华泰柏瑞沪深300ETF",735.13],["510310","易方达沪深300ETF",558.94],["510050","华夏上证50ETF",487.59],["510330","华夏沪深300ETF",420.28],["159919","嘉实沪深300ETF",354.98],["512100","南方中证1000ETF",221.69],["588080","易方达上证科创板50ETF",216.07],["588000","华夏上证科创板50ETF",null],["159915","易方达创业板ETF",170.2],["510500","南方中证500ETF",142.17],["159845","华夏中证1000ETF",137.26],["560010","广发中证1000ETF",105.5],["510180","华安上证180ETF",52.32],["159629","富国中证1000ETF",36.34],["510230","国泰上证180金融ETF",25.64],["159922","嘉实中证500ETF",23.11],["512500","华夏中证500ETF",20.51],["515800","汇添富中证800ETF",13.08],["159952","广发创业板ETF",10.91],["588050","工银上证科创板50ETF",9.7],["159901","易方达深证100ETF",7.19],["159977","天弘创业板ETF",4.62],["560050","汇添富MSCI中国A50ETF",4.53],["510100","易方达上证50ETF",0.92]]};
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
var lastP = {}, timerSlow = null, timerFast = null, timerSpd = null, timerT3 = null, retryTimer = null;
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

var DEDUP = true;              // 默认开
var KEEP = {};                 // 指数名 -> 当前保留的 code
var IXF = null;                // 当前展开的指数（点 ×N 标签进入，看该指数全部成员）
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
}

/** 是不是这个跟踪指数的代表标的（成交额最大的那只）。
    没抓到跟踪标的的（ix 为空）判断不了重复，一律算代表——
    宁可多扫一只，也不要把一只没人跟的票静默藏掉。 */
function isRep(x){
  return !x.ix || !KEEP[x.ix] || KEEP[x.ix] === x.c;
}

function dedupCount(){
  // 参与去重、且不是代表标的的只数
  var n = 0;
  for (var i=0;i<DATA.length;i++) if (!isRep(DATA[i])) n++;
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
var MKT_REQ = false, MKT_RETRY = null;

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
}

function loadSenti(force){
  if (SENTI_REQ) return;
  if (force){ SENTI = null; SENTI_REQ = false; SENTI_CV_REQ = false; repaintSenti(); }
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
   收盘态不用发这个请求——后端已经把基准表里那一天的整条序列带回来了。 */
function loadSentiCurve(){
  if (SENTI_CV_REQ || !SENTI || !SENTI.ok || SENTI.curve) return;
  SENTI_CV_REQ = true;
  var q = (SENTI.touch > 0 ? '?touch=' + SENTI.touch : '');
  fetch('/api/senti/curve' + q, { cache: 'no-store' })
    .then(function(r){ return r.json(); })
    .then(function(j){
      SENTI_CV_REQ = false;
      // 失败就不画：空着比画一条错的强，反正下面的文字指标都还在
      if (j && j.ok && j.curve){ SENTI.curve = j.curve; repaintSenti(); }
    })
    .catch(function(){ SENTI_CV_REQ = false; });
}

/* 情绪卡。四行，读法从「已定局」到「还在动」：
   ① 昨日涨停池今日表现（样本固定，09:35 就定调）
   ② 昨日跌停池今日表现（样本固定，跌停侧唯一的干净指标）
   ③ 今日涨停 / 曾触 / 炸板 / 跌停（过程量，只报绝对数）+ 曾触板的同刻中位
   ④ 连板梯队 + 三份名单入口
   没有「当前涨停 N 家」与「历史此刻 N 家」并排：两者口径不同（前者是收盘仍
   封住的，后者是到此刻曾触板的），并排一定会被读成两个平行的事实。同刻对照
   只挂在曾触板上——那才是能精确重建的那个量。 */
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
  /* 曲线没到就整块留白：3 秒后自己会冒出来，占位写「读取中」反而闪两下。 */
  if (CV && CV.today && CV.today.length >= 3){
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
  if (!C || !C.today || C.today.length < 3) return '';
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
    var v1 = (i === 0) ? a[0] : (a[i] == null || a[i - 1] == null ? null : (a[i] - a[i - 1]) / span * 15);
    var v2 = (i === 0) ? med[0] : (med[i] == null || med[i - 1] == null ? null : (med[i] - med[i - 1]) / span * 15);
    inc.push(v1); incm.push(v2);
    /* 定标排除首档。09:30–09:35 那 5 分钟里封住的是集合竞价那一批，它不是一个
       「每 15 分钟」的流量——拿它顶格，后面 16 根柱全被压成贴地的条，这条副图
       就只剩「开盘很猛」一句话，而这句本来就是废话。首档超量程就顶到边，刻度
       与下方图例会把真实家数说清楚。 */
    if (i > 0){
      if (v1 != null && v1 > mxi) mxi = v1;
      if (v2 != null && v2 > mxi) mxi = v2;
    }
  }
  if (!(mxi > 0)) mxi = Math.max(a[0] || 1, 1);
  if (mxi > 0){
    /* 柱宽按「15 分钟的时间槽」算，不按档数算。盘中只有 4 档时按档数算，
       每根柱会宽到 200px，四根叠在一起糊成一片。 */
    var bw = Math.max(2, iw / 16 * 0.58);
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
         「现在多快」由下面那行「末档 +N」负责说。 */
      if (i === n - 1 && i > 0){
        var gapM = m2(C.at[i]) - m2(C.at[i - 1]);
        if (gapM > 0 && gapM < 8) continue;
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

function loadMktSnap(){
  if (MKT_REQ) return;
  MKT_REQ = true;
  return fetch('/api/mkt').then(function(r){ return r.json(); }).then(function(j){
    MKT_REQ = false;                    // 每轮都重新拉：盘中这个数是会动的
    if (!(j && j.ok && j.c > 0 && j.n >= 100)) throw new Error('empty');
    MKT_NOW = j;
    // 接口顺带带回 250 天历史（Actions 每天重写）。内联那份是部署时固化的，
    // 不覆盖的话，一个月不发布散点云就停在原地，而「今天」每天往里走。
    if (j.hist && j.hist.d && j.hist.d.length >= 60) MKT_HIST = j.hist;
    repaintQuad();
    return MKT_NOW;
  }).catch(function(){
    // 失败时卡片显示的是基线最后一天（日期标签会写明是哪天），不会有错数。
    // 但用户多半是刚打开页面，20 秒后再试一次比让他手动刷新强。
    MKT_REQ = false;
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
  var c = SEC_COV;
  var chk = secHealth();
  sm.innerHTML =
      '<span class="mt ' + chk.cls + '" role="button" tabindex="0"'
    + ' onclick="secMetaToggle()" title="点开看数据管道体检：两份历史停更、映射覆盖率"> '
    + '<i></i>数据体检' + (chk.cls !== 'ok' ? ' · 有异常' : '') + '</span>'
    + '<span>' + SECS.length + ' 格 · <b>' + c.nIx + '</b> 个指数有成交</span>'
    + '<span class="opt">每个指数只算成交额最大的一只</span>'
    + '<span>报价 <b>' + c.nQ + '</b>' + (c.nSt ? ' · 停牌 ' + c.nSt : '') + '</span>'
    + (c.nNoIx ? '<span title="这些 ETF 查不到跟踪标的（新发未收录、或数据源没给），进不了任何一格；'
        + '括号里是它们今天的成交额合计">无跟踪标的 <b>' + c.nNoIx + '</b> 只'
        + (c.noIxAmt > 0 ? '（' + fmtAmt(c.noIxAmt) + '）' : '') + '</span>' : '')
    + '<span class="opt" title="宽基、债券、货币、商品、风格（红利/价值）都不进板块地图——'
      + '它们不回答钱往哪条线走">宽基/债/货币/商品 不在表内</span>'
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
    + '<span class="note">两份历史由 Actions 每天收盘后回算并回写 Worker（构建时内联），'
      + '停更＝管道挂了，页面数字不会自己动</span>'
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
    hd.innerHTML = '<span>—</span>';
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

  // 顶部只放三组总量。不做跨组「最强/最弱」——港股和 A 股的涨跌幅不可比，
  // 混排出来的第一名没有交易含义。组内对比放在各自组头。
  var hh = '';
  for (var hi=0;hi<SEC_GROUPS_OUT.length;hi++){
    var GH = SEC_GROUPS_OUT[hi];
    var hu = GH.code === 'x' ? ' 个地区' : ' 个板块';
    var hn = GH.nth
      ? (GH.n - GH.nth) + (GH.code === 'x' ? ' 地区 · ' : ' 行业 · ') + GH.nth + ' 主题'
      : GH.n + hu;
    hh += '<span>' + GH.g + ' <b>' + fmtAmt(GH.amt) + '</b> · ' + hn + '</span>';
  }
  hd.innerHTML = hh;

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

   数据分两个请求：last.json（当日值，约 100KB）先到先画；ix.json（249 组
   250 天序列，约 310KB）跟上，去重行才有合计值。份额是 T 日盘后披露的，
   日期通常比行情晚一天，所以标题里必须写清楚是哪天，别让人以为是当天。
*/
var SH_D = '';                  // 份额数据截至日
var SH_F = {};                  // code -> 当日净申购（亿元）
var SH_S = {};                  // code -> 最新份额（亿份）
var SH_IXOF = {};               // code -> 跟踪指数名
var SH_IX = null;               // 指数名 -> {v:[250 天], n:成员数}
var SH_AX = [];                 // 250 天日期轴
var SH_IXD = '';                // 指数汇总那份 ix.json 的末日（可能比 last.json 早一天）
var SH_ST = 0;                  // 0 未请求 / 1 请求中 / 2 就绪 / -1 失败
var SH_VIEW = null;             // 弹窗当前在看的序列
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
   去重开着、没展开某个指数、且该指数下不止一只 —— 三个条件同时成立才算合计。
   展开（IXF 非空）后每一行都是具体一只，必须回到单只口径。 */
function shIsAgg(x){
  return (DEDUP && !IXF && x.ix && ixCount(x.ix) > 1) ? x.ix : null;
}

function shIxLast(ix){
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
  var tip = ix
    ? '「' + ix + '」' + ixCount(ix) + ' 只合计 · ' + (SH_D || '-') + ' · 点开看柱状图'
    : '本只净申赎（亿元）· ' + (SH_D || '-') + ' · 点开看柱状图';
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
}

/* ---------------- 弹窗：每日增减柱状图 ---------------- */
function shOpen(key, agg, nm, retry){
  var name = nm || key;
  SH_VIEW = { key: key, agg: !!agg, name: name, v: null, cv: null, s: null, n: agg ? (ixCount(key) || 1) : 1 };
  // 窄屏标题栏只有 200 多像素，把「同指数合计」钉在标题上会折成两行，
  // 位置让给名字，口径交给副标题
  document.getElementById('shTitle').textContent = name;
  document.getElementById('shSub').textContent = '';
  document.getElementById('shBody').innerHTML = '<div class="iotip">读取中…</div>';
  document.getElementById('shMask').classList.add('on');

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
  var lag = 0;
  if (d.dt && SH_D && ax.length){
    var i1 = ax.indexOf(d.dt), i2 = ax.indexOf(SH_D);
    if (i1 >= 0 && i2 > i1) lag = i2 - i1;
  }
  document.getElementById('shSub').textContent =
    (d.agg ? '同指数合计 · ' : '') + '截至 ' + (d.dt || SH_D || '-') + ' · ' + raw.length + ' 个交易日'
    + (lag ? ' · 落后 ' + lag + ' 天' : '')
    + (d.agg && d.n ? ' · ' + d.n + ' 只合计' : '')
    + (d.s ? ' · 最新份额 ' + d.s.toFixed(2) + ' 亿份' : '');
  document.getElementById('shBody').innerHTML = shSvg(vals, dates, cv) + shFoot(vals, d, lag);
  shBindHover();
}

function shFoot(v, d, lag){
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
  return '<div class="shfoot">'
    + '<span>' + (lag ? '最新一日（' + esc(String(d.dt || '').slice(5)) + '）' : '最新一日')
    + ' <b style="color:' + col(last) + '">' + shNum(last) + '</b> 亿</span>'
    + '<span>近 20 日 <b style="color:' + col(s20) + '">' + shNum(s20) + '</b> 亿</span>'
    + '<span>近 ' + nn + ' 日累计 <b style="color:' + col(sAll) + '">' + shNum(sAll) + '</b> 亿</span>'
    + '<span>申购 <b style="color:var(--up)">' + pos + '</b> 天 / 赎回 <b style="color:var(--down)">' + neg + '</b> 天</span>'
    + (nCv ? '<span>含 ' + nCv + ' 次份额折算（已换算，柱子上方有小圆点）</span>' : '')
    + '</div>'
    + '<div class="shnote">柱子 = 当日净申购金额（份额变化 × 收盘价），红申购绿赎回；折算日已按份额乘子对齐。'
    + (d.agg ? '合计按当前成员回溯，历史不重算。' : '')
    + (lag ? '这只的份额只到 ' + esc(String(d.dt || '')) + '，右边的空白是还没披露，不是零申赎。' : '')
    + '</div>';
}

function shSvg(vals, dates, cv){
  /* 宽度跟窗口走，理由同 ovChartSvg：svg 是 width:100% 缩放的，写死 880 在
     手机上 250 根柱子会糊成一片色块，写 1:1 出图反而能一根根数出来。 */
  var W = Math.max(320, Math.min(720, (window.innerWidth || 900) - 76));
  var H = 200, ml = 52, mr = 10, mt = 16, mb = 22;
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

  var g = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" height="' + H + '" xmlns="http://www.w3.org/2000/svg">';
  g += '<line x1="' + ml + '" y1="' + y0.toFixed(1) + '" x2="' + (W - mr) + '" y2="' + y0.toFixed(1)
    + '" stroke="var(--line)" stroke-width="1"/>';
  // 纵轴只标上下两端（中间那几档在 250 根柱子里没人读，反而把柱子压得看不见）
  var ax1 = Math.abs(hi) >= 100 ? String(Math.round(hi)) : hi.toFixed(1);
  var ax2 = Math.abs(lo) >= 100 ? String(Math.round(lo)) : lo.toFixed(1);
  g += '<text x="' + (ml - 6) + '" y="' + (yOf(hi) + 8).toFixed(1) + '" font-size="10" fill="var(--txt3)" text-anchor="end">' + ax1 + '</text>';
  g += '<text x="' + (ml - 6) + '" y="' + (yOf(lo) - 2).toFixed(1) + '" font-size="10" fill="var(--txt3)" text-anchor="end">' + ax2 + '</text>';
  g += '<text x="' + (ml - 6) + '" y="' + (y0 + 4).toFixed(1) + '" font-size="10" fill="var(--txt3)" text-anchor="end">0</text>';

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
  g += '<text x="' + ml + '" y="' + (H - 6) + '" font-size="10" fill="var(--txt3)">'
    + esc(String((dates && dates[0]) || '').slice(2)) + '</text>';
  g += '<text x="' + (W - mr) + '" y="' + (H - 6) + '" font-size="10" fill="var(--txt3)" text-anchor="end">'
    + esc(String((dates && dates[n - 1]) || '').slice(2)) + '</text>';

  /* 悬停层。和 futHistSvg 一样全部用 SVG 坐标：250 根柱子每根不到 3px，
     没有竖线和气泡的话，柱高只能看个大概，具体哪天多少读不出来。 */
  g += '<g class="sh-hov" style="display:none;pointer-events:none">'
    + '<line class="sh-ln" y1="' + mt + '" y2="' + (H - mb) + '" stroke="#9aa4b2" stroke-width="1" stroke-dasharray="3 3"/>'
    + '<g class="sh-tip"><rect class="sh-bg" rx="4" width="126" height="34" fill="#15181d" opacity="0.92"/>'
    + '<text class="sh-d" font-size="10" fill="#cbd5e1"></text>'
    + '<text class="sh-v" font-size="11" font-weight="600" fill="#fff"></text></g></g>';
  g += '</svg>';

  SH_GEO = { vals: vals, dates: dates, n: n, ml: ml, mr: mr, W: W, H: H, mt: mt, mb: mb,
    lo: lo, hi: hi, bw0: bw0 };
  return '<div class="shchart">' + g + '</div>';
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
  if (!ln || !layer) return;
  ln.setAttribute('x1', px.toFixed(1)); ln.setAttribute('x2', px.toFixed(1));
  td.textContent = String(geo.dates[at] || '').slice(5);
  tv.textContent = shNum(val) + ' 亿';
  var tw = 126, th = 34;
  var tx = px + 8, ty = (val >= 0 ? py : y0) - th - 8;
  if (tx + tw > geo.W - 2) tx = px - tw - 8;
  if (ty < 2) ty = y0 + 8;
  if (tx < 2) tx = 2;
  bg.setAttribute('x', tx.toFixed(1)); bg.setAttribute('y', ty.toFixed(1));
  td.setAttribute('x', (tx + 8).toFixed(1)); td.setAttribute('y', (ty + 13).toFixed(1));
  tv.setAttribute('x', (tx + 8).toFixed(1)); tv.setAttribute('y', (ty + 28).toFixed(1));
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
}

(function(){
  var m = document.getElementById('shMask');
  var c = document.getElementById('shClose');
  if (c) c.onclick = function(){ m.classList.remove('on'); };
  if (m) m.onclick = function(e){ if (e.target === m) m.classList.remove('on'); };
})();

/* ---------- 渲染 ---------- */
function ixBadge(x){
  if (!x.ix) return '';
  var n = ixCount(x.ix);
  if (!(n > 1)) return '';
  var mx = KEEP[x.ix] === x.c;
  return '<span class="ixb'+(mx?' mx':'')+'" data-ix="'+x.ix+'" title="跟踪 '+x.ix+' · '+n+' 只'
    + (mx ? ' · 代表' : '') + '">×'+n+'</span>';
}

function rowHtml(x, withDel){
  var lp = lastP[x.c], fl = '';
  if (lp!=null && x.p!==lp) fl = x.p>lp?'fu':'fd';
  lastP[x.c] = x.p;
  var amp = (x.hi>0 && x.lo>0 && x.pc>0) ? ((x.hi-x.lo)/x.pc*100) : null;
  var act = withDel
    ? '<span class="act del" data-del="'+x.c+'" title="移除">×</span>'
    : '<span class="act" data-add="'+x.c+'" title="加自选">+</span>';
  return '<td class="l code">'+x.c+'</td>'
    + '<td class="l nm"><span class="nmx">'+x.n+'</span>'+ixBadge(x)+'</td>'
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

function renderCards(){
  var gc = groupCounts();
  var dc = dedupCount();
  document.getElementById('cTotal').textContent = DATA.length || '-';
  /* 「合并 N 组重复」按**当前快照里真有两只以上**的指数算。
     以前用 Object.keys(IX_N).length，那是全部 480 个指数（含只有一只的），
     于是常驻显示「合并 480 组重复」，跟「去重后 412 只」放在一起根本对不上。 */
  var grp = 0;
  for (var gk in LIVE_N) if (LIVE_N[gk] > 1) grp++;
  document.getElementById('cUni').textContent = (DATA.length && DEDUP && dc < DATA.length)
    ? ('去重后 ' + dc + ' 只 · 合并 ' + grp + ' 组重复')
    : (DATA.length ? ('宽基'+gc.broad+' 跨境'+gc.cross+' 行业'+gc.industry) : '-');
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
  if (STATS){
    document.getElementById('cUD').innerHTML =
      '<span class="up">'+STATS.up+'</span> / <span class="down">'+STATS.down+'</span>';
    document.getElementById('cUDs').textContent = '平 ' + STATS.flat;
    document.getElementById('cAmt').textContent = famt(STATS.amt);
  }
  // 分类标签上的数量
  ['all','broad','cross','industry','bond','money','commodity'].forEach(function(k){
    var el = document.getElementById('n-'+k);
    if (el) el.textContent = gc[k] || '';
  });
  stampN('cardsN', DATA_TS, 'snap');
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
      + '\\u3000权重 ' + x.w.toFixed(2) + '%，今日 ' + (x.chg == null ? '-' : fpc(x.chg))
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
  var elSig = document.getElementById('cSig'), elSigs = document.getElementById('cSigs');
  if (elSig){
    elSig.innerHTML = ev.length + '<small>只</small>';
    var tags = {};
    for (var t = 0; t < ev.length; t++){
      for (var u = 0; u < ev[t].tags.length; u++) tags[ev[t].tags[u]] = 1;
    }
    var ks = [];
    for (var kk in tags) ks.push(kk);
    elSigs.textContent = ks.length ? ('今日：' + ks.slice(0, 3).join(' · ')) : '自选里没有值得动手的变化';
  }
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
  if (IXF){
    /* 展开单个指数：列出该指数在**当前快照**里的全部成员，标出哪只是代表。 */
    var all = arr.filter(function(x){ return x.ix === IXF; });
    arr = sortRows(all);
    var body0 = document.getElementById('listBody');
    body0.innerHTML = arr.length
      ? arr.map(function(x){
          return '<tr class="hr' + (KEEP[IXF] === x.c ? ' rep' : '') + '" data-c="'+x.c+'">'
            + rowHtml(x, false) + '</tr>';
        }).join('')
      : '<tr><td colspan="12" class="empty">该指数今天没有行情</td></tr>';
    document.getElementById('listN').textContent =
      '「' + IXF + '」' + arr.length + ' 只';
    stampN('listN', DATA_TS, 'snap');
    return;
  }
  /* 「国家队」是一个独立维度，不和宽基/跨境/行业主题叠加：名单里全是宽基，
     两个条件一叠只剩宽基那部分，反而看不出名单本身有没有漏。
     它也不参与同指数去重——汇金同时持有四只沪深300ETF，这四只是四个具体的
     基金产品（规模、费率、跟踪误差都不同），去重成一只就把「国家队买了什么」
     这件事抹掉了。 */
  var stateLive = 0;
  if (g === 'state'){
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
  // 搜索时不去重：用户搜"300"就是想看所有 300ETF，藏掉 28 只反而碍事
  if (DEDUP && !kw && g !== 'state'){
    arr = arr.filter(function(x){
      return !x.ix || !KEEP[x.ix] || KEEP[x.ix] === x.c;
    });
  }
  arr = sortRows(arr);
  var matched = arr.length;
  arr = arr.slice(0, limit);

  var body = document.getElementById('listBody');
  if (!arr.length){
    body.innerHTML = '<tr><td colspan="12" class="empty">没有匹配结果</td></tr>';
  } else {
    var buf = [];
    for (var i=0;i<arr.length;i++)
      buf.push('<tr class="hr" data-c="'+arr[i].c+'">'+rowHtml(arr[i], false)+'</tr>');
    body.innerHTML = buf.join('');
  }
  /* 名单是半年报的快照，而行情是今天的。两个数必须分开说：名单 17 只，今天
     有行情的可能只有 15 只（停牌、清盘、代码合并），混成一个「可用 15 只」
     会让人以为名单本身缺了两只。 */
  document.getElementById('listN').textContent = (g === 'state')
    ? ('名单 ' + STATE_HOLD.list.length + ' 只 · 有行情 ' + stateLive + ' 只'
       + (matched < stateLive ? ' · 筛出 ' + matched + ' 只' : ''))
    : ('显示 ' + arr.length + ' / 可用 ' + matched + ' 只');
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
    + '<span>' + (STATE_HOLD.note || '') + '</span>';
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
  code:'', name:'', d:null, range:250, hover:-1, ok:false,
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
  for (i = 0; i < n; i++){
    C[i] = d.col.close[i]; Hh[i] = d.col.high[i];
    Ll[i] = d.col.low[i];  V[i] = d.col.volume[i];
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

   数据只有 PE，没有 PB：免费日频 PB 历史实际上不存在（中证官网 index-perf
   只给 PE，其 indicator.xls 只有 20 个交易日且无 PB，国证接口改版 404，
   恒生只有当前值，蛋卷只覆盖 47 个指数）。要全量 PB 只能上终端，云端拿不到。
   所以这张表只有一列，不拿价格分位冒充——两者不是一回事。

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
      note.innerHTML = '该指数没有市盈率：债券、商品、货币类本来就没有盈利，'
        + '少数境外指数中证未收录。<b>这里不做替代指标</b>——价格分位和估值分位不是一回事，'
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
  /* 注意这里的 \\\\n 和 \\\\t：整份页面是模板字符串，写单反斜杠会被解析成
     真实的换行/制表符嵌进字符串字面量，整段 JS 直接语法错误（实测:白屏）。 */
  var out = [], lines = String(t || '').split('\\\\n');
  for (var i = 0; i < lines.length; i++){
    var s = lines[i].split('\\\\t');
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

  hd.innerHTML = '<b>' + esc(meta.n) + '</b> '
    + '<span style="font-family:var(--mono);font-size:var(--fs-xs)">' + esc(meta.c) + '</span>'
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

  note.innerHTML = '曲线是中证指数公布的 PE-TTM（总股本口径），绝对值较官方估值表低约 5%，看形态即可；'
    + '纵轴裁掉了最高和最低各 1% 的极值，否则一次由亏转盈会把整条线压平。';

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

  // 注意这里是模板字符串：正则里的反斜杠要写两个，写成 \\d 会被当成 d
  var dayTxt = (j.asof || '-').replace(/^(\\\\d{4})(\\\\d{2})(\\\\d{2})$/, '$2-$3');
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
var STK_PTR_RE = /^(sh|sz|bj)\\\\d{6}$|^hk\\\\d{5}$|^gb_[a-z][a-z0-9_]{0,7}$/;

/* STK1 增量行（[日期, 17 列]）→ 与 parseHist 同构的对象 */
function stkRowHist(code, rows){
  var n = rows.length, dates = new Int32Array(n), col = {}, k;
  for (k = 0; k < STK_FIELDS.length; k++) col[STK_FIELDS[k]] = new Float32Array(n);
  for (var i = 0; i < n; i++){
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
  if (j.full && rows.length >= 400) return stkRowHist(raw.code || (H.stk && H.stk.sym), rows);
  var last = raw.dates[raw.n - 1], add = [], i;
  for (i = 0; i < rows.length; i++) if (rows[i][0] > last) add.push(rows[i]);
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
    document.getElementById('hCode').textContent = o.code;
    document.getElementById('hPx').textContent = (o.px > 0) ? fnum(o.px, 3) : '-';
    var ch = document.getElementById('hChg');
    if (o.chg == null || !isFinite(o.chg)){ ch.textContent = ''; ch.className = 'ch'; }
    else { ch.textContent = fpc(o.chg); ch.className = 'ch ' + cc(o.chg); }
    var ctx = document.getElementById('hStkCtx');
    var mkt = /^hk/.test(o.sym || '') ? '港股'
      : (/^gb_/.test(o.sym || '') ? '美股（美东时间）' : '');
    if (o.etf){
      ctx.innerHTML = (mkt ? '<span class="mkt">' + mkt + '</span>' : '')
        + '<span>在 <b>' + esc(o.etf) + '</b> 里的权重 <b>'
        + (o.w == null ? '-' : o.w.toFixed(2) + '%') + '</b></span>'
        + '<span>今日贡献 <b>' + fpt(o.ctr) + '</b> 个百分点</span>'
        + '<span class="note" style="color:var(--txt3)">日 K 为前复权，最后一根等于真实成交价</span>';
    } else {
      ctx.innerHTML = (mkt ? '<span class="mkt">' + mkt + '</span>' : '')
        + '<span>' + esc(o.ctx || '') + '</span>';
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
    /* 从行业格子/情绪清单进来的：下面那层 #indMask 还开着，直接收掉弹窗就是「返回」 */
    if (b.from === 'ind'){ closeHist(); return; }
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
  if (!over && (!code || !/^\\\\d{6}$/.test(code))) return;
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
var MIN_MKT = 'a';                  // 'a' | 'hk' | 'us'，决定时段、格数和文案
var MIN_SEG = [[570, 690], [780, 900]];
var MIN_SLOTS = 240;
var MIN_TICKS = [[0, '09:30'], [60, '10:30'], [120, '11:30/13:00'], [180, '14:00'], [240, '15:00']];
var minTimer = null;

/* 换市场时切横轴。sym 为空即 A 股（ETF 分时也走这条） */
function minSetMarket(sym){
  MIN_MKT = /^hk\\\\d{5}$/.test(sym || '') ? 'hk' : (/^gb_/.test(sym || '') ? 'us' : 'a');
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
    var pre = (it && it.pc > 0) ? it.pc
      : ((H.view === 'stk' && H.stk && H.stk.pre > 0) ? H.stk.pre : 0);
    var guess = !pre;
    if (!pre) pre = j.pts[0][1];
    H.m = { code:code, pre:pre, pts:j.pts, guess:guess, src:j.src };
    H.hover = -1;
    // 面板顶部那个现价是打开时的快照，分时每 35 秒会重拉，顺手把它带上——
    // 否则盘中会出现「图走到 4.21 了，顶栏还写着 4.19」的错位
    if (it && it.p > 0){
      document.getElementById('hPx').textContent = fnum(it.p, 3);
      var chEl = document.getElementById('hChg');
      chEl.textContent = fpc(it.chg);
      chEl.className = 'ch ' + cc(it.chg);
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
  // 美股那份分钟数据不带累计成交额，算不出 VWAP，先说清楚，别让人等一条不会出现的线
  s += MIN_MKT === 'us' ? '该源不含成交额，不画均价线；' : '均价线是当日成交额加权（VWAP）；';
  if (m.guess) s += '昨收未取到，基准用当日首个价格代替，涨跌幅仅供参考；';
  s += '时段按' + (MIN_MKT === 'hk' ? '港股 09:30–12:00 / 13:00–16:00 '
    : MIN_MKT === 'us' ? '美股 09:30–16:00（美东）' : 'A 股 09:30–11:30 / 13:00–15:00 ')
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
  var padL = 46, padR = 58, padT = 10, padB = 16;
  var plotW = Math.max(40, W - padL - padR);
  var bodyH = Ht - padT - padB;
  var hV = Math.round(bodyH * 0.22);
  var hP = bodyH - hV - 10;
  var yP = padT, yV = padT + hP + 10;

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
  for (i = 0; i < n; i++){
    var v = pts[i][3];
    if (!(v > 0)) continue;
    var rise = i === 0 ? pts[i][1] >= pre : pts[i][1] >= pts[i - 1][1];
    ctx.fillStyle = rise ? MC.volUp : MC.volDn;
    var y0 = yVol(v), x0 = xOf(minSlot(pts[i][0])) - bw / 2;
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
    ctx.moveTo(xOf(minSlot(pts[0][0])), yb);
    for (var q = 0; q < n; q++) ctx.lineTo(xOf(minSlot(pts[q][0])), yOf(pts[q][1]));
    ctx.lineTo(xOf(minSlot(pts[n - 1][0])), yb);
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
    var ax = xOf(minSlot(pts[i][0])), ay = yOf(pts[i][2]);
    if (!started){ ctx.moveTo(ax, ay); started = true; } else ctx.lineTo(ax, ay);
  }
  ctx.stroke();

  /* --- 价格线 --- */
  ctx.strokeStyle = MC.line; ctx.lineWidth = 1.6; ctx.lineJoin = 'round';
  ctx.beginPath();
  for (i = 0; i < n; i++){
    var lx = xOf(minSlot(pts[i][0])), ly = yOf(pts[i][1]);
    if (i === 0) ctx.moveTo(lx, ly); else ctx.lineTo(lx, ly);
  }
  ctx.stroke();

  /* --- 最新点：收盘后也保留，方便看收在哪 --- */
  var lastP = pts[n - 1][1];
  var up = lastP >= pre;
  // 末端点往左收一格：15:00 那一点正好落在绘图区右边界，
  // 光晕会压到右侧的价格刻度上，看起来像刻度被涂花了
  var xe = Math.min(xOf(minSlot(pts[n - 1][0])), padL + plotW - 2), ye = yOf(lastP);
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

  H.mgeo = { padL:padL, plotW:plotW, yP:yP, hP:hP, yV:yV, hV:hV,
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
    var d = Math.abs(minSlot(pts[i][0]) - s);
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
  var slot = minSlot(pt[0]);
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
        return it && it.amt > 0 ? famt(it.amt) : '-';
      })(), H.view === 'stk'
        ? ('当日' + (MIN_MKT === 'hk' ? '（港元）' : MIN_MKT === 'us' ? '（美元）' : '累计'))
        : '全市场快照口径');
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

  var c = d.col;
  var o = c.open, hi = c.high, lo = c.low, cl = c.close, vol = c.volume;
  var m20 = c.ma20, m60 = c.ma60, bu = c.boll_up, bl = c.boll_low;

  var pmin = Infinity, pmax = -Infinity, vmax = 0, i, vv;
  for (i = i0; i < n; i++){
    if (isFinite(lo[i]) && lo[i] < pmin) pmin = lo[i];
    if (isFinite(hi[i]) && hi[i] > pmax) pmax = hi[i];
    if (isFinite(m20[i])){ if (m20[i] < pmin) pmin = m20[i]; if (m20[i] > pmax) pmax = m20[i]; }
    if (isFinite(m60[i])){ if (m60[i] < pmin) pmin = m60[i]; if (m60[i] > pmax) pmax = m60[i]; }
    if (H.ov.boll && isFinite(bu[i]) && isFinite(bl[i])){
      if (bu[i] < pmin) pmin = bu[i];
      if (bl[i] > pmax) pmax = bl[i];
    }
    if (isFinite(vol[i]) && vol[i] > vmax) vmax = vol[i];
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
    var ds = String(d.dates[idx]);
    var label = ds.slice(0, 4) + '-' + ds.slice(4, 6);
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
  var c = d.col;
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
  var c = d.col, n = d.n;

  if (idx < 0){
    // 区间概览
    var rng = H.range || n, i0 = Math.max(0, n - rng);
    var first = c.close[i0], last = c.close[n - 1];
    var hi = -Infinity, lo = Infinity;
    for (var i = i0; i < n; i++){
      if (c.high[i] > hi) hi = c.high[i];
      if (c.low[i] < lo) lo = c.low[i];
    }
    var ret = (isFinite(first) && first > 0) ? (last / first - 1) * 100 : NaN;
    /* 有分红/折算时，原始价的「累计涨跌」会把折算算成暴跌——159922 曾因此
       显示 -56%，实际复权后是正收益。所以这里同时给复权口径。 */
    var ar = c.adj_ratio, r0 = ar ? ar[i0] : 1, r1 = ar ? ar[n - 1] : 1;
    var retAdj = (isFinite(r0) && r0 > 0 && isFinite(r1) && isFinite(ret))
      ? ((1 + ret / 100) * r1 / r0 - 1) * 100 : NaN;
    var adjSpan = (isFinite(r0) && r0 > 0 && isFinite(r1)) ? Math.abs(r0 / r1 - 1) * 100 : 0;
    var retHtml = adjSpan >= 0.5
      ? '<span>累计 <b class="' + cc(retAdj) + '">' + fpc(retAdj) + '</b> 复权'
        + '<span style="color:var(--txt3)"> / ' + fpc(ret) + ' 原始</span></span>'
      : '<span>累计 <b class="' + cc(ret) + '">' + fpc(ret) + '</b></span>';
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

  var ds = String(d.dates[idx]);
  var dt = ds.slice(0,4) + '-' + ds.slice(4,6) + '-' + ds.slice(6,8);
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
  var c = d.col, n = d.n;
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
  return '本区间内有分红或份额折算，原始价存在跳空；按复权口径计算的累计调整约 '
    + (adj > 0 ? '+' : '') + adj.toFixed(2) + '%。';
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
    var s = '<table><thead><tr><th>窗口\\\\持有</th>';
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
  if (document.getElementById('ovMask').classList.contains('on')){
    if (ovKZoom(dir)) e.preventDefault();
    return;
  }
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
  if (document.getElementById('ovMask').classList.contains('on')) { ovClose(); return; }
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
function histKZoom(dir){
  if (!document.getElementById('histMask').classList.contains('on')) return false;
  if (H.mode !== 'k' || !H.d || !H.d.n) return false;
  var tot = H.d.n;
  var cur = (H.range > 0 && H.range < tot) ? H.range : 0;   // 0 = 全部
  var base = cur || tot;
  var next = dir === 'in' ? base / OV_ZOOM_STEP : base * OV_ZOOM_STEP;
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

    var nPre = 0;
    for (var z=0;z<items.length;z++) if (items[z].pre) nPre++;
    var preNote = nPre > items.length * 0.5 ? ' · 非交易时段，现价取昨收' : '';

    document.getElementById('fSrc').textContent = '数据源: '
      + (j.src === 'eastmoney' ? '东方财富（含 IOPV）' : '新浪财经')
      + ' · ' + items.length + ' 只' + preNote;
    document.getElementById('fTs').textContent = (j.stale ? '旧数据 ' : '更新 ')
      + new Date(DATA_TS).toLocaleTimeString('zh-CN');
    document.getElementById('fErr').textContent = '';
    // 横幅贴在卡片下面：表格很长，footer 里的提示根本看不见
    setStale(j.stale
      ? '行情源暂时不可用，正在显示 ' + Math.max(1, Math.round((Date.now() - DATA_TS) / 60000))
        + ' 分钟前的快照，后台自动重试中（自选行情不受影响，走腾讯直连）'
      : '', false);

    var hasPm = items.some(function(x){ return x.pm != null; });
    void hasPm;

    renderCards(); renderList(); renderWatch(); renderSectors();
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
    document.getElementById('fErr').textContent = '';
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
  var open = isOpen();
  // 全市场：交易时段 60 秒，非交易 300 秒（保护新浪上游，避免被风控）
  timerSlow = setInterval(loadFull, open ? 60000 : 300000);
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
  var codes = v.split(/[\\\\s,，]+/).map(function(s){ return s.trim().replace(/^(sh|sz|hk)/i,''); }).filter(Boolean);
  var n = 0;
  codes.forEach(function(c){
    if (!/^\\\\d{5,6}$/.test(c)){ toast('代码格式不对: '+c); return; }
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
  LLY:'106.LLY', MRK:'106.MRK', AZN:'106.AZN', NVO:'106.NVO', PFE:'106.PFE'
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
    ix:['中证香港创新药','国证港股通创新药','中证港股通创新药','中证创新药产业','恒生创新药'] }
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

/** 可点分时的条目：名字 + 涨跌 + data-ovsid
 *  old=true 表示这一只是上一轮抓到的值（服务端只在这一只的源断掉时才这么标），
 *  压淡 + 单独说明，别让它跟旁边几条实时值长得一样。 */
function ovChip(n, chg, sid, old){
  var tip = old ? '这一只是上次抓到的值，当前未刷新 · 点看分时 / 日线' : '点看分时 / 日线';
  var dir = onCls(chg);
  return '<span class="ovclk' + (old ? ' old' : '') + (dir ? ' ' + dir : '') + '" data-ovsid="' + sid
    + '" data-ovnm="' + esc(n) + '" title="' + tip + '">'
    + esc(n) + ' <b class="' + onCls(chg) + '">' + onTxt(chg) + '</b></span>';
}

/* 分时弹窗：东财 trends2 最近一个完整时段。美股/期货拿到的是昨晚那场，
   亚太是今天。图上有两套纵轴：左边涨跌幅（0 轴＝昨收，虚线），右边价格。
   只标价格的话，「涨了 2.1%」在图上占多少、是急拉还是缓抬，全得自己心算。 */
/* 弹窗状态：看的是谁、哪一档。切 tab 不重新 open，只换数据源，
   这样标题和滚动位置都稳。 */
var OV = null;

function ovOpen(sid, nm){
  // bars/win 一次打开内复用：切到分时再切回来，缩放过的窗口还在
  OV = { sid: sid, nm: nm, mode: 'min', bars: null, win: 0 };
  OVGEO = null;
  document.getElementById('ovMask').classList.add('on');
  ovHoverBind();
  ovLoad();
}

/* 分时和 K 线共用一个弹窗。切档时旧请求可能后到，用 sid + mode 双重比对丢弃，
   否则「先点 K 线再点分时」，晚到的 K 线会把分时图盖掉。 */
function ovLoad(){
  if (!OV) return;
  var sid = OV.sid, nm = OV.nm, mode = OV.mode;
  var body = document.getElementById('ovBody');
  document.getElementById('ovTitle').textContent = nm;
  /* 副标题只写两件事：这是谁、横轴是什么时间基准。东财给美股分时打的是
     北京时间标签（22:30~05:00，冬令时），不标会被读成「早上开盘」。 */
  var subBase = sid
    + (mode === 'k' ? ' · 日线' : (needsBjTag(sid) ? ' · 分时（北京时间）' : ''));
  document.getElementById('ovSub').textContent = subBase;
  var els = document.getElementById('ovTabs').getElementsByClassName('ovtab');
  for (var i=0;i<els.length;i++){
    els[i].className = 'ovtab' + (els[i].getAttribute('data-ovt') === mode ? ' on' : '');
  }
  /* 同一次打开内切来切去，K 线数据不重取：分时↔K 线是看同一只标的的两面，
     来回切一次就发一次 20KB 请求、还要等 200ms 空白，没必要。 */
  if (mode === 'k' && OV.bars && OV.bars.length){
    body.innerHTML = ovKlineHtml(OV.bars, OV.win);
    return;
  }
  body.innerHTML = '<div class="iotip">读取中…</div>';
  /* 一次要 300 根（服务端上限），但默认只显示 160——多要的这部分是留给
     ↓ 缩放的余量，不然每按一次就得再发一次请求，200ms 的空窗里图会闪一下。 */
  var url = mode === 'k'
    ? '/api/ovk?sid=' + encodeURIComponent(sid) + '&n=300'
    : '/api/ovmin?sid=' + encodeURIComponent(sid);
  fetch(url).then(function(r){ return r.json(); })
    .then(function(j){
      if (!OV || OV.sid !== sid || OV.mode !== mode) return;
      if (!j.ok) throw new Error(j.error || '无数据');
      /* 副标题不写源名。四档源是内部实现：用户看到「源 CNBC」既无法核对，
         也没法据此做任何动作，反而会把注意力从「这只标的现在什么位置」上
         挪开。数据是否陈旧由 body 里那行时间说明承担，不开源名。 */
      if (mode === 'k'){
        OV.bars = j.bars || [];
        if (!(OV.win > 0)) OV.win = Math.min(160, OV.bars.length);
        body.innerHTML = ovKlineHtml(OV.bars, OV.win);
      } else {
        /* 所有源都挂的时候服务端会回放「上一次成功的那份」，并把 stale 标出来。
           不标的话，横轴上的 22:30 看着就是昨晚，其实可能是两小时前抓的。
           时间带日期：隔夜条目在早八点看的是昨晚的图，只给 HH:MM 会让
           「8:05 抓的」和「昨晚 8:05 抓的」看起来完全一样。 */
        var tip = '';
        if (j.stale){
          var d0 = new Date(j.ts || Date.now());
          var pad = function(n){ return n < 10 ? '0' + n : '' + n; };
          tip = '<div class="iotip" style="color:var(--txt3)">这张图是 '
            + (d0.getMonth() + 1) + '-' + pad(d0.getDate())
            + ' ' + pad(d0.getHours()) + ':' + pad(d0.getMinutes())
            + ' 抓到的，之后没能刷新</div>';
        }
        body.innerHTML = tip + ovChartSvg(j.pts, j.pre);
      }
    })
    .catch(function(e){
      if (!OV || OV.sid !== sid || OV.mode !== mode) return;
      /* 上游偶发空回，给一个能点的重试（按钮带 data-ovsid，走的是同一个
         点击委托，等于把这次打开重做一遍） */
      body.innerHTML = '<div class="iotip">' + (mode === 'k' ? 'K 线' : '分时')
        + '读取失败：' + esc(e.message || e) + '</div>'
        + '<button class="ovretry" data-ovsid="' + esc(sid) + '" data-ovnm="' + esc(nm) + '">重试</button>';
    });
}
/* ↑↓ 缩放：改的是「显示最近多少根」，数据不重取。
   方向按常见约定：↑ 放大（根数变少、蜡烛变宽），↓ 缩小（根数变多）。
   返回 true 表示这个键归弹窗管，要拦掉页面滚动——弹窗开着时滚背景没有意义。 */
var OV_ZOOM_STEP = 1.35;
function ovKZoom(dir){
  if (!OV || OV.mode !== 'k' || !OV.bars || OV.bars.length < 6) return false;
  var total = OV.bars.length;
  var win = (OV.win > 0) ? OV.win : total;
  var next = dir === 'in' ? win / OV_ZOOM_STEP : win * OV_ZOOM_STEP;
  next = Math.max(20, Math.min(total, Math.round(next)));
  if (next === win) return true;          // 到头了也吃掉按键，别让背景滚
  OV.win = next;
  document.getElementById('ovBody').innerHTML = ovKlineHtml(OV.bars, next);
  return true;
}

function ovClose(){ document.getElementById('ovMask').classList.remove('on'); }

/* ---------- 行业成分股 ----------
   卡片上「钱压在集成电路、电子元件、通信传输设备上」是三个名字，回答不了
   「具体是哪几只票」。点进去看到名单 + 当日涨跌 + 成交额，才算落到能动手的层面。

   数据按行业现拉（/api/ind 一次新浪批量，最多 224 只），不是从 /api/mkt 的
   全 A 快照里切——后者要等「有人刚刷过全 A」，点哪个行业还得看时序。
   30 秒桶缓存，和卡片上的集中度同频。 */
var IND = null;          // 当前打开的那个行业（服务端原样返回）
/* 情绪名单复用同一个弹层：SENTI_OPEN 是 'zt'/'zb'/'dt'，SENTI_LIST 是那一份
   items。两者不会同时非空——indClose 会一起清掉，否则关掉行业再点涨停名单，
   委托会按 IND 去找票，找到一个不存在的代码，表现为「点了没反应」。 */
var SENTI_LIST = null, SENTI_OPEN = null;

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

/* 个股卡：同一层里换内容，不叠第二个弹窗。返回按钮回到列表——
   看行业时经常要连着点两三只，来回都关弹窗再重进太笨。

   行业名单和情绪名单共用这一段：两张表都只给「代码 + 涨跌 + 成交额」，
   点进去要看的东西完全一样（分时 + 现价）。所以抽出来，只把「返回什么」
   和第四格（行业名单是「占行业」，情绪名单是「连板」）参数化。
   第四格不能写死占行业：情绪名单里没有 IND，除出来是 NaN%。 */
function stkCardOpen(x, sub, back, extra){
  var body = document.getElementById('indBody');
  document.getElementById('indTitle').textContent = x.n || x.c;
  document.getElementById('indSub').textContent = x.c + ' · ' + sub;
  body.innerHTML = '<button class="ovretry" id="indBack">← 返回 ' + esc(sub) + '</button>'
    + '<div class="stkk">'
    + '<span>现价<b>' + (x.px > 0 ? x.px.toFixed(2) : '—') + '</b></span>'
    + '<span>涨跌<b class="' + (x.p == null ? '' : cc(x.p)) + '">'
    + (x.p == null ? '—' : fpc(x.p)) + '</b></span>'
    + '<span>成交<b>' + (x.a > 0 ? (x.a / 1e8).toFixed(2) + ' 亿' : '—') + '</b></span>'
    + (extra || '')
    + (/^\\\\d{6}$/.test(x.c) ? '<button class="ovretry" id="indK" style="margin-left:auto">日 K ›</button>' : '')
    + '</div>'
    + '<div id="indMin"><div class="iotip">读取中…</div></div>';
  body.scrollTop = 0;
  document.getElementById('indBack').onclick = back;
  var kb = document.getElementById('indK');
  if (kb) kb.onclick = function(){
    /* 6 开头是沪（含 688），0/3 是深，4/8/920 是北交所 */
    var c0 = x.c.charAt(0);
    var pre2 = (c0 === '6' || c0 === '9') ? 'sh' : ((c0 === '4' || c0 === '8') ? 'bj' : 'sz');
    StkView.open({ sym: pre2 + x.c, code: x.c, name: x.n, px: x.px, chg: x.p,
      ctx: sub, from: 'ind' });
  };

  fetch('/api/min?code=' + x.c).then(function(r){ return r.json(); })
    .then(function(j){
      var box = document.getElementById('indMin');
      if (!box) return;
      if (!j || !j.ok || !j.pts || !j.pts.length) throw new Error((j && j.error) || '没有分时');
      /* 昨收从「现价 ÷ (1 + 涨跌幅)」反推。两数同源，反推出来的基准线和列表里
         那个涨跌幅永远一致；拿分时首点（开盘价）当基准的话，图上「0%」和卡片上
         的 +1.2% 对不上，反而更让人怀疑哪个错了。 */
      var pre = (x.px > 0 && x.p != null) ? x.px / (1 + x.p / 100) : 0;
      box.innerHTML = ovChartSvg(j.pts, pre, 560);
    })
    .catch(function(e){
      var box = document.getElementById('indMin');
      if (box) box.innerHTML = '<div class="iotip">分时读取失败：' + esc(String(e.message || e)) + '</div>';
    });
}

function stkOpen(code){
  if (!IND) return;
  var x = null;
  for (var i = 0; i < IND.mem.length; i++) if (IND.mem[i].c === code){ x = IND.mem[i]; break; }
  if (!x) return;
  /* IND.mem 的 a 是「亿元」，情绪名单的 a 是「元」——stkCardOpen 统一按元处理，
     所以这里乘回去。不换算的话行业名单里每只票的成交额都会显示成 0.00 亿。 */
  stkCardOpen({ c: x.c, n: x.n, p: x.p, px: x.px, a: (x.a || 0) * 1e8 },
    IND.ind, indRender,
    '<span>占行业<b>' + (x.a > 0 ? x.a / (IND.amt || 1) * 100 : 0).toFixed(1) + '%</b></span>');
}

/* ---- 情绪名单（涨停 / 炸板 / 跌停）----
   涨停先按连板高度降序、同高度再按封单额降序：梯队（谁在带队）是主线，封单只
   决定同一梯队里谁封得更硬。只按封单排会让一字板把 5 板换手龙压到下面去。
   跌停只有一个数字有意义（跌了多少），所以那张表只有三列。 */
var SENTI_TITLE = { zt: '今日涨停', zb: '今日炸板', dt: '今日跌停' };

/* 清单里的板块。行业来自 worker 的 EM2016 三级映射（零请求，5223 只全覆盖），
   概念来自收盘后生成的 stk_concept.json；当天新上榜、表里还没有的票，后端会
   现场补查，查不到就是空——这里只显示「—」，不拿行业去冒充概念。
   行业单开一列而不是压在简称下面：压在下面时行高翻倍，一屏少看三只票。 */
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
  var km = { zt: '涨停', zb: '炸板', dt: '跌停' };
  stkCardOpen(x, km[SENTI_OPEN] || '情绪名单', sentiRender,
    x.lb ? '<span>连板<b>' + x.lb + ' 板</b></span>' : '');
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
document.getElementById('ovClose').onclick = ovClose;
document.getElementById('ovMask').onclick = function(e){ if (e.target === this) ovClose(); };

/* ---------------- 弹窗图表的悬停读数 ----------------
   隔夜 / 亚太条目点开的分时和日线，原来只能看形状：一根尖刺是几点打的、那根
   大阴线收在哪，全得靠估。ETF 详情那边（canvas）早就有十字线，这里补齐，
   手势也对齐：pointermove 跟随、pointerleave 收起。

   两个卡过人的点：
   - 监听挂在 #ovBody 上，不挂在 svg 上。body.innerHTML 每次切档、每次 ↑↓ 缩放
     都会换一个新 svg，绑在图里的监听跟着节点一起消失——第二次切换就没反应。
   - 坐标走 getScreenCTM 反算。viewBox 是固定宽、svg 是 width:100% 缩放，
     用 clientX 减 boundingRect 在窄屏上会整体偏移，越靠右偏得越多。 */
var OVGEO = null;

function ovHoverBind(){
  var body = document.getElementById('ovBody');
  if (!body || body.getAttribute('data-ovhov')) return;
  body.setAttribute('data-ovhov', '1');
  body.addEventListener('pointermove', ovHoverAt);
  body.addEventListener('pointerdown', ovHoverAt);
  body.addEventListener('pointerleave', ovHoverOff);
  body.addEventListener('pointercancel', ovHoverOff);
}

function ovHoverOff(e){
  /* 触摸没有「移出」这回事。手指抬起时浏览器会补发 pointerleave / pointercancel，
     照做的话点一下读数只闪一帧——手机用户根本来不及看。触摸场景改成「留着，
     下一次点按覆盖它」，关闭弹窗时 ovClose 会无参调一次，那时才收。 */
  if (e && e.pointerType === 'touch') return;
  var body = document.getElementById('ovBody');
  if (!body) return;
  var layer = body.querySelector('svg .ovh');
  if (layer) layer.style.display = 'none';
  /* 「最新价」牌要还回来。它在悬停时被藏起来是因为右轴只有一列，
     两个价格块叠在一起会互相盖住——藏一个比错位好读。 */
  var last = body.querySelectorAll('svg .ov-last');
  for (var i = 0; i < last.length; i++) last[i].style.display = '';
}

function ovHoverAt(e){
  var g = OVGEO;
  var body = document.getElementById('ovBody');
  var svg = body && body.querySelector('svg');
  if (!g || !svg) return;
  var ctm = svg.getScreenCTM();
  if (!ctm) return;
  var pt = svg.createSVGPoint();
  pt.x = e.clientX; pt.y = e.clientY;
  var vx = pt.matrixTransform(ctm.inverse()).x;
  if (g.kind === 'min') ovHoverMin(svg, g, vx);
  else ovHoverK(svg, g, vx);
}

/* 成交量：东财给的是手/股混着来，只求量级可比，不追单位。
   隔夜卡上这些品种一天几千万到几亿，用亿/万两档就够读。 */
function ovVol(v){
  if (!(v > 0)) return '-';
  if (v >= 1e8) return (v / 1e8).toFixed(2) + '亿';
  if (v >= 1e4) return (v / 1e4).toFixed(1) + '万';
  return String(Math.round(v));
}

function ovHoverMin(svg, g, vx){
  var n = g.n;
  if (n < 2) return;
  var idx = Math.round((vx - g.ml) / g.plotW * (n - 1));
  idx = Math.max(0, Math.min(n - 1, idx));
  var v = g.vals[idx];
  if (!isFinite(v)){ ovHoverOff(); return; }
  var x = g.ml + idx / (n - 1) * g.plotW;
  var y = g.yOf(v);
  var up = v >= g.base, col = up ? 'var(--up)' : 'var(--down)';
  var chg = (v / g.base - 1) * 100;

  var layer = svg.querySelector('.ovh');
  var ln = svg.querySelector('.ovh-x'), dot = svg.querySelector('.ovh-dot');
  var pb = svg.querySelector('.ovh-pb'), pv = svg.querySelector('.ovh-p');
  var bg = svg.querySelector('.ovh-bg');
  var t1 = svg.querySelector('.ovh-t'), t2 = svg.querySelector('.ovh-v');
  if (!layer || !ln || !dot || !pb || !pv || !bg || !t1 || !t2) return;

  ln.setAttribute('x1', x.toFixed(1)); ln.setAttribute('x2', x.toFixed(1));
  dot.setAttribute('cx', x.toFixed(1)); dot.setAttribute('cy', y.toFixed(1));
  dot.setAttribute('fill', col);

  /* 右轴价格块就压在原来的「最新价」牌上：两块 y 撞在一起时后画的在上，
     正好让悬停这块显出来，不必额外藏旧牌。宽度按字数算，费半 9419 和
     原油 58.12 的位数差一倍，写死 50 会顶出圆角。 */
  var ptxt = g.fmt(v), bwd = Math.max(44, ptxt.length * 6.4 + 10);
  pb.setAttribute('x', (g.ml + g.plotW + 2).toFixed(1));
  pb.setAttribute('y', (y - 7.5).toFixed(1));
  pb.setAttribute('width', bwd.toFixed(1));
  pb.setAttribute('fill', col);
  pv.setAttribute('x', (g.ml + g.plotW + 2 + bwd / 2).toFixed(1));
  pv.setAttribute('y', (y + 3.6).toFixed(1));
  pv.textContent = ptxt;

  t1.textContent = String(g.labels[idx] || '');
  t2.textContent = ptxt + '  ' + (chg > 0 ? '+' : '') + chg.toFixed(2) + '%';
  // 深色气泡上用浅一档的红绿，--up/--down 在白底够醒目，在 #15181d 上发黑
  t2.setAttribute('fill', chg > 0 ? '#fca5a5' : chg < 0 ? '#86efac' : '#fff');

  var tw = 126, th = 36;
  var bx = x + 12, by = y - th - 10;
  if (bx + tw > g.W - 2) bx = x - tw - 12;      // 贴右边翻到左侧
  if (by < 2) by = y + 12;                       // 贴顶翻到下方
  if (bx < 2) bx = 2;
  bg.setAttribute('x', bx.toFixed(1)); bg.setAttribute('y', by.toFixed(1));
  t1.setAttribute('x', (bx + 8).toFixed(1)); t1.setAttribute('y', (by + 14).toFixed(1));
  t2.setAttribute('x', (bx + 8).toFixed(1)); t2.setAttribute('y', (by + 29).toFixed(1));
  layer.style.display = '';
  // 右轴只留悬停这一块：两个价格牌叠在一起，谁也读不清
  var lastEls = svg.querySelectorAll('.ov-last');
  for (var i = 0; i < lastEls.length; i++) lastEls[i].style.display = 'none';
}

function ovHoverK(svg, g, vx){
  var k = g.i0 + Math.floor((vx - g.ml) / g.plotW * g.cnt);
  k = Math.max(g.i0, Math.min(g.n - 1, k));
  var b = g.bars[k];
  if (!b) { ovHoverOff(); return; }
  var x = g.xOf(k), y = g.yOf(b[4]);
  var prev = k > 0 ? g.bars[k - 1][4] : b[1];
  var chg = prev > 0 ? (b[4] / prev - 1) * 100 : 0;
  var col = b[4] >= b[1] ? 'var(--up)' : 'var(--down)';

  var layer = svg.querySelector('.ovh');
  var ln = svg.querySelector('.ovh-x');
  var pb = svg.querySelector('.ovh-pb'), pv = svg.querySelector('.ovh-p');
  var bg = svg.querySelector('.ovh-bg');
  var t1 = svg.querySelector('.ovh-t1'), t2 = svg.querySelector('.ovh-t2'), t3 = svg.querySelector('.ovh-t3');
  if (!layer || !ln || !pb || !pv || !bg || !t1 || !t2 || !t3) return;

  ln.setAttribute('x1', x.toFixed(1)); ln.setAttribute('x2', x.toFixed(1));
  var ptxt = ovPx(b[4]), bwd = Math.max(44, ptxt.length * 6.4 + 10);
  pb.setAttribute('x', (g.ml + g.plotW + 2).toFixed(1));
  pb.setAttribute('y', (y - 7.5).toFixed(1));
  pb.setAttribute('width', bwd.toFixed(1));
  pv.setAttribute('x', (g.ml + g.plotW + 2 + bwd / 2).toFixed(1));
  pv.setAttribute('y', (y + 3.6).toFixed(1));
  pv.textContent = ptxt;

  t1.textContent = String(b[0] || '') + '   收 ' + ovPx(b[4])
    + '   ' + (chg > 0 ? '+' : '') + chg.toFixed(2) + '%';
  t1.setAttribute('fill', chg > 0 ? '#fca5a5' : chg < 0 ? '#86efac' : '#fff');
  t2.textContent = '开 ' + ovPx(b[1]) + '   高 ' + ovPx(b[2]) + '   低 ' + ovPx(b[3]);
  var ma = [];
  if (g.maA[k] != null) ma.push('MA10 ' + ovPx(g.maA[k]));
  if (g.maB[k] != null) ma.push('MA30 ' + ovPx(g.maB[k]));
  /* 指数没有成交量：251.SOX 的 kline 第 6 列一律是 0，跟着印「量 -」等于
     在读数里塞一个永远没有的字段。有量才写。 */
  if (b[5] > 0) ma.push('量 ' + ovVol(b[5]));
  t3.textContent = ma.join('   ');

  var tw = 238, th = 48;
  var bx = x + 14, by = y - th - 10;
  if (bx + tw > g.W - 2) bx = x - tw - 14;
  if (by < 2) by = y + 12;
  if (bx < 2) bx = 2;
  bg.setAttribute('x', bx.toFixed(1)); bg.setAttribute('y', by.toFixed(1));
  t1.setAttribute('x', (bx + 8).toFixed(1)); t1.setAttribute('y', (by + 14).toFixed(1));
  t2.setAttribute('x', (bx + 8).toFixed(1)); t2.setAttribute('y', (by + 28).toFixed(1));
  t3.setAttribute('x', (bx + 8).toFixed(1)); t3.setAttribute('y', (by + 42).toFixed(1));
  layer.style.display = '';
}

function ovChartSvg(pts, pre, cap){
  /* viewBox 宽度跟着窗口走。svg 是 width:100% 缩放的，固定 680 在手机上
     按 0.48 缩，10px 的字到屏上只剩 5px，纵轴加了也读不出来。让「画布宽
     ≈ 容器宽」，屏幕上是 1:1，写多大就是多大。
     cap 是给窄容器用的上限：同一个函数被隔夜弹窗(760px)和个股卡(640px)共用，
     不传就按窗口算——在个股卡里会算出 720，塞进 600 的容器后被等比缩到 0.83，
     右轴那串价格刚好压到边框上。 */
  var vw = Math.max(320, Math.min(cap || 720, (window.innerWidth || 900) - 76));
  var W = vw, H = vw < 480 ? 200 : 236;
  var ml = vw < 480 ? 50 : 56, mr = vw < 480 ? 56 : 62, mt = 12, mb = 20;
  var plotW = W - ml - mr, plotH = H - mt - mb;
  var step = Math.max(1, Math.ceil(pts.length / 240));
  var s = [], i;
  for (i = 0; i < pts.length; i += step) s.push(pts[i]);
  if (s[s.length - 1] !== pts[pts.length - 1]) s.push(pts[pts.length - 1]);

  var mn = s[0][1], mx = s[0][1];
  for (i = 1; i < s.length; i++){ if (s[i][1] < mn) mn = s[i][1]; if (s[i][1] > mx) mx = s[i][1]; }

  /* 基准：优先用上游昨收，和卡片上那个涨跌幅同源；拿不到才退回本时段开盘
     并在 meta 里说明。基准用开盘价的话，左轴那个「0.00%」不是涨跌，
     和卡片上的 +2.10% 对不起来，加了刻度反而更容易看错。 */
  var usePre = pre > 0;
  var base = usePre ? pre : s[0][1];
  if (mn > base) mn = base;          // 全程在基准一侧时，把 0 轴留在图内
  if (mx < base) mx = base;

  /* 上下各自取整到整档（0.1/0.2/0.5/1/2/5%），左轴才是 +1.25% 这种能读的数。
     不做上下对称：黄金那种单边行情，对称会让下半张图全是空白，线被压在上沿。
     两侧共用一个档位宽，刻度仍是同一套整数百分比，只是档数上下各算各的。 */
  var upPct = Math.max(0, (mx / base - 1) * 100);
  var dnPct = Math.max(0, (1 - mn / base) * 100);
  var spanPct = Math.max(upPct, dnPct) * 1.15;
  if (!(spanPct > 0)) spanPct = 0.2;
  var sp = spanPct > 8 ? 5 : spanPct > 4 ? 2 : spanPct > 2 ? 1
         : spanPct > 1 ? 0.5 : spanPct > 0.4 ? 0.2 : 0.1;
  var kUp = Math.max(1, Math.min(4, Math.ceil(upPct * 1.15 / sp)));
  var kDn = Math.max(1, Math.min(4, Math.ceil(dnPct * 1.15 / sp)));
  var hi = base * (1 + kUp * sp / 100), lo = base * (1 - kDn * sp / 100);

  var xOf = function(k){ return ml + k / (s.length - 1) * plotW; };
  var yOf = function(v){ return mt + (1 - (v - lo) / (hi - lo)) * plotH; };
  var fmt = function(v){ return v >= 1000 ? v.toFixed(0) : (v >= 10 ? v.toFixed(2) : v.toFixed(4)); };
  var last = s[s.length - 1][1];
  var up = last >= base;
  var col = up ? 'var(--up)' : 'var(--down)';
  var chg = (last / base - 1) * 100;
  var yLast = Math.max(mt + 8, Math.min(mt + plotH - 8, yOf(last)));

  var d = '';
  for (i = 0; i < s.length; i++) d += (i ? 'L' : 'M') + xOf(i).toFixed(1) + ' ' + yOf(s[i][1]).toFixed(1);
  var area = d + 'L' + xOf(s.length - 1).toFixed(1) + ' ' + (mt + plotH) + 'L' + ml + ' ' + (mt + plotH) + 'Z';

  /* 网格 + 左轴涨跌幅 + 右轴价格。右侧先占住「最新价」牌的位置，
     刻度标签和它挨得太近就跳过——宁可少标一行，也别糊成一团。 */
  var g = '', usedY = [yLast], j, q, clash;
  for (j = -kDn; j <= kUp; j++){
    var pv = base * (1 + j * sp / 100), yy = yOf(pv);
    if (j !== 0){
      g += '<line x1="' + ml + '" y1="' + yy.toFixed(1) + '" x2="' + (ml + plotW)
         + '" y2="' + yy.toFixed(1) + '" stroke="var(--line)" stroke-width="0.8"/>';
    }
    g += '<text x="' + (ml - 5) + '" y="' + (yy + 3.5).toFixed(1) + '" font-size="10"'
       + ' text-anchor="end" fill="' + (j > 0 ? 'var(--up)' : j < 0 ? 'var(--down)' : 'var(--txt3)')
       + '" opacity="0.9">' + (j > 0 ? '+' : '') + (j * sp).toFixed(2) + '%</text>';
    clash = false;
    for (q = 0; q < usedY.length; q++) if (Math.abs(usedY[q] - yy) < 11) clash = true;
    if (!clash){
      usedY.push(yy);
      g += '<text x="' + (ml + plotW + 5) + '" y="' + (yy + 3.5).toFixed(1) + '" font-size="10"'
         + ' fill="var(--txt3)">' + fmt(pv) + '</text>';
    }
  }

  var badgeW = 50;
  /* 悬停层：折线只给形状，读不出「这个尖峰是几点、多少」。竖线 + 圆点 +
     两块标签全部预埋，pointermove 时只改属性——跟随鼠标时如果重建 DOM，
     线会一格一格地跳，比不显示更差。
     右轴价格块故意不写死宽度：有的品种六位数（费半 9419），有的四位小数
     （原油 58.12），按字数算宽度，否则数字会顶出圆角。 */
  var hoverG = '<g class="ovh" style="display:none;pointer-events:none">'
    + '<line class="ovh-x" y1="' + mt + '" y2="' + (mt + plotH) + '" stroke="var(--txt3)"'
    + ' stroke-width="1" stroke-dasharray="3 3"/>'
    + '<circle class="ovh-dot" r="3.4" fill="' + col + '" stroke="#fff" stroke-width="1.5"/>'
    + '<rect class="ovh-pb" rx="3" height="15" fill="' + col + '"/>'
    + '<text class="ovh-p" font-size="10" font-weight="bold" fill="#fff" text-anchor="middle"></text>'
    + '<g class="ovh-tip"><rect class="ovh-bg" rx="4" width="126" height="36" fill="#15181d" opacity="0.92"/>'
    + '<text class="ovh-t" font-size="10" fill="#cbd5e1"></text>'
    + '<text class="ovh-v" font-size="11" font-weight="600" fill="#fff"></text></g></g>';
  var h = '<svg viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">'
    + g
    + '<line x1="' + ml + '" y1="' + yOf(base).toFixed(1) + '" x2="' + (ml + plotW)
    + '" y2="' + yOf(base).toFixed(1) + '" stroke="var(--txt3)" stroke-dasharray="3 3" stroke-width="0.9"/>'
    + '<path d="' + area + '" fill="' + col + '" opacity="0.08"/>'
    + '<path d="' + d + '" fill="none" stroke="' + col + '" stroke-width="1.6"/>'
    + '<circle class="ov-last" cx="' + xOf(s.length - 1).toFixed(1) + '" cy="' + yLast.toFixed(1) + '" r="2.6" fill="' + col + '"/>'
    + '<rect class="ov-last" x="' + (ml + plotW + 2) + '" y="' + (yLast - 7.5).toFixed(1) + '" width="' + badgeW
    + '" height="15" rx="3" fill="' + col + '"/>'
    + '<text class="ov-last" x="' + (ml + plotW + 2 + badgeW / 2) + '" y="' + (yLast + 3.6).toFixed(1)
    + '" font-size="10" font-weight="bold" fill="#fff" text-anchor="middle">' + fmt(last) + '</text>'
    + '<text x="' + ml + '" y="' + (H - 6) + '" font-size="10" fill="var(--txt3)">' + esc(s[0][0]) + '</text>'
    + '<text x="' + (ml + plotW) + '" y="' + (H - 6) + '" font-size="10" fill="var(--txt3)" text-anchor="end">'
    + esc(s[s.length - 1][0]) + '</text>'
    + hoverG
    + '</svg>'
    + '<div class="ovmeta"><span>' + (usePre ? '较昨收 ' : '较本时段开盘 ')
    + '<b class="' + (up ? 'up' : 'down') + '">' + (chg > 0 ? '+' : '') + chg.toFixed(2) + '%</b></span>'
    + '<span>基准（0 轴）＝' + (usePre ? '昨收 ' : '开盘 ') + fmt(base) + '</span>'
    + '<span>' + s.length + ' 个点 · ' + (s.length >= pts.length ? '' : '按 ' + step + ' 抽 1 显示') + '</span></div>';
  /* 记下几何给 hover 用：画的是抽稀后的 s，指到哪个点就得读哪个点，
     拿原 pts 反算会差出好几格。yOf / fmt 是闭包，直接存引用。 */
  OVGEO = { kind: 'min', n: s.length, ml: ml, plotW: plotW, base: base,
            vals: s.map(function(p){ return p[1]; }),
            labels: s.map(function(p){ return p[0]; }),
            yOf: yOf, W: W, fmt: fmt };
  return h;
}

/* ---------------- 日线蜡烛 ----------------
   隔夜卡上的纳指、金价、A50 原来只能点开一根分时，看得见「今天怎么走」，
   看不见「现在这个位置算高还是低」。这里补一张日线：160 根，够覆盖大半年的形态。

   蜡烛有两个必须留神的坑：
   - 开盘=收盘时矩形高度是 0，屏幕上直接消失，得 Math.max(1, …) 保底；
   - 影线必须画在实体之前，否则半根影线被实体盖住，看着像缺口。 */
function ovMA(bars, k){
  var out = [], sum = 0, i;
  for (i=0;i<bars.length;i++){
    sum += bars[i][4];
    if (i >= k) sum -= bars[i-k][4];
    out.push(i >= k-1 ? sum / k : null);
  }
  return out;
}

function ovPx(v){
  if (!isFinite(v)) return '-';
  return v >= 1000 ? v.toFixed(0) : v >= 10 ? v.toFixed(2) : v >= 1 ? v.toFixed(3) : v.toFixed(4);
}

/* win = 显示最近多少根（↑↓ 缩放用）。传空/超界就是全部。
   统计（涨跌、区间最高最低）只看窗口内的，画图仍拿全量 bars + 起点索引，
   这样窗口左端那几根的 MA10/MA30 是「用窗口之前的数据算出来的」——
   否则每次放大，均线都要从左边缘重新长出来，看上去像断了。 */
function ovKlineHtml(bars, win){
  if (!bars || bars.length < 5) return '<div class="iotip">K 线太短，画不出来</div>';
  var total = bars.length;
  var w = (win > 0) ? Math.min(total, Math.max(5, Math.round(win))) : total;
  var i0 = total - w;
  var n = w, first = bars[i0][4], last = bars[total-1][4];
  var hi = -Infinity, lo = Infinity, i;
  for (i=i0;i<total;i++){ if (bars[i][2] > hi) hi = bars[i][2]; if (bars[i][3] < lo) lo = bars[i][3]; }
  var chg = (last / first - 1) * 100;
  return ovKlineSvg(bars, i0)
    + '<div class="ovmeta">'
    + '<span>' + n + ' / ' + total + ' 个交易日 <b class="' + (chg > 0 ? 'up' : chg < 0 ? 'down' : '') + '">'
    + (chg > 0 ? '+' : '') + chg.toFixed(2) + '%</b></span>'
    + '<span>区间 ' + ovPx(lo) + ' ~ ' + ovPx(hi) + '</span>'
    + '<span>最新 ' + ovPx(last) + '</span>'
    + '<span class="ovma"><i style="background:#e08b2e"></i>MA10'
    + '<i style="background:#4a86c8;margin-left:8px"></i>MA30</span>'
    + '<span class="ovzoom">↑↓ 缩放</span>'
    + '</div>';
}

function ovKlineSvg(bars, i0){
  i0 = i0 || 0;
  var vw = Math.max(320, Math.min(720, (window.innerWidth || 900) - 76));
  var W = vw, H = vw < 480 ? 238 : 276;
  // 只留右轴价格：蜡烛的高低本身就在表达涨跌，左边不必再给一列百分比
  var ml = 6, mr = vw < 480 ? 46 : 52, mt = 10, mb = 16;
  var plotW = W - ml - mr, plotH = H - mt - mb;
  var n = bars.length, cnt = Math.max(1, n - i0), i;

  var mn = Infinity, mx = -Infinity;
  for (i=i0;i<n;i++){
    if (bars[i][3] < mn) mn = bars[i][3];
    if (bars[i][2] > mx) mx = bars[i][2];
  }
  var maA = ovMA(bars, 10), maB = ovMA(bars, 30);
  for (i=i0;i<n;i++){
    if (maA[i] != null){ if (maA[i] < mn) mn = maA[i]; if (maA[i] > mx) mx = maA[i]; }
    if (maB[i] != null){ if (maB[i] < mn) mn = maB[i]; if (maB[i] > mx) mx = maB[i]; }
  }
  var pad = (mx - mn) * 0.06 || Math.abs(mx) * 0.01 || 1;
  mn -= pad; mx += pad;

  var vmax = 0;
  for (i=i0;i<n;i++) if (bars[i][5] > vmax) vmax = bars[i][5];
  /* 指数（费半、纳指这一档）的 kline 不带成交量，第 6 列全是 0。留出量区
     等于在图底铺一条空白带，蜡烛还得往上挤——没量就不占这块高度。 */
  var volH = vmax > 0 ? Math.round(plotH * 0.22) : 0;
  var gap = volH > 0 ? 6 : 0;
  var pH = plotH - volH - gap;

  // 横坐标按「窗口内第几根」定位，i0 之前的不画（数据还在，用来喂均线）
  var xOf = function(k){ return ml + (k - i0 + 0.5) / cnt * plotW; };
  var yOf = function(v){ return mt + (1 - (v - mn) / (mx - mn)) * pH; };
  var bw = Math.max(1, plotW / cnt * 0.62);

  var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" '
    + 'font-family="inherit" preserveAspectRatio="xMidYMid meet">';

  // 横向网格 + 右轴价格。4 档就够，5 档在 380px 宽的图里会挤成一片
  for (i=0;i<=4;i++){
    var gv = mn + (mx - mn) * i / 4, gy = yOf(gv);
    s += '<line x1="' + ml + '" y1="' + gy.toFixed(1) + '" x2="' + (ml + plotW)
      + '" y2="' + gy.toFixed(1) + '" stroke="var(--line)" stroke-width="1" stroke-dasharray="2 3"/>';
    s += '<text x="' + (ml + plotW + 5) + '" y="' + (gy + 3).toFixed(1)
      + '" font-size="10" fill="var(--txt3)">' + ovPx(gv) + '</text>';
  }

  // 成交量：压在价格区下面，颜色跟蜡烛一致但更淡，不抢注意力
  var vTop = mt + pH + gap;
  for (i=i0;i<n && volH > 0;i++){
    var vv = vmax > 0 ? bars[i][5] / vmax : 0;
    var vhh = Math.max(1, vv * volH);
    var vcol = bars[i][4] >= bars[i][1] ? 'var(--up)' : 'var(--down)';
    s += '<rect x="' + (xOf(i) - bw / 2).toFixed(1) + '" y="' + (vTop + volH - vhh).toFixed(1)
      + '" width="' + bw.toFixed(1) + '" height="' + vhh.toFixed(1) + '" fill="' + vcol + '" opacity=".45"/>';
  }

  // 蜡烛：影线在前、实体在后。实体高度 0 时给 1px，否则平盘那根会凭空消失
  for (i=i0;i<n;i++){
    var b = bars[i], o = b[1], h1 = b[2], l1 = b[3], c = b[4];
    var col = c >= o ? 'var(--up)' : 'var(--down)';
    var x = xOf(i);
    s += '<line x1="' + x.toFixed(1) + '" y1="' + yOf(h1).toFixed(1) + '" x2="' + x.toFixed(1)
      + '" y2="' + yOf(l1).toFixed(1) + '" stroke="' + col + '" stroke-width="1"/>';
    var yT = yOf(Math.max(o, c)), yB = yOf(Math.min(o, c));
    s += '<rect x="' + (x - bw / 2).toFixed(1) + '" y="' + yT.toFixed(1)
      + '" width="' + bw.toFixed(1) + '" height="' + Math.max(1, yB - yT).toFixed(1)
      + '" fill="' + col + '"/>';
  }

  /* 均线：MA10 跟得紧、MA30 看得远，两条足够判断「站上还是跌破」。
     不用 MA5——它贴收盘价太近，在 1px 宽的蜡烛堆里完全分辨不出来，
     画了等于没画（第一版就是这样，两条线看着只有一条）。 */
  var mkMa = function(arr, col2){
    var d = '', started = false;
    for (var j=i0;j<n;j++){
      if (arr[j] == null) continue;
      d += (started ? 'L' : 'M') + xOf(j).toFixed(1) + ' ' + yOf(arr[j]).toFixed(1);
      started = true;
    }
    return d ? '<path d="' + d + '" fill="none" stroke="' + col2 + '" stroke-width="1.5" opacity=".92"/>' : '';
  };
  // 颜色写死，不走 CSS 变量：SVG 的 presentation attribute 里 var() 一旦解析不出来
  // 就整条线退化成本色，在密集蜡烛上等于隐形，排查时极难看出是「没画」还是「看不见」
  s += mkMa(maA, '#e08b2e');
  s += mkMa(maB, '#4a86c8');

  // 日期：4 个刻度，按 (n-1)/3 等分，最后一个是真末尾而不是半截
  var step = Math.max(1, Math.round((cnt - 1) / 3));
  for (i=i0;i<n;i+=step){
    var ds = String(bars[i][0] || '').slice(5);
    var tx = Math.min(Math.max(xOf(i), ml + 12), ml + plotW - 12);
    s += '<text x="' + tx.toFixed(1) + '" y="' + (H - 4) + '" font-size="10" fill="var(--txt3)" '
      + 'text-anchor="middle">' + esc(ds) + '</text>';
  }
  /* 悬停：竖线从价格区一直拉到量区，右轴给收盘价块，气泡三行写全
     日期/涨跌、OHLC、均线与成交量。蜡烛比折线更需要读数——一根蜡烛的
     高低开收、离均线多远，光看形状只能猜。 */
  var hoverK = '<g class="ovh" style="display:none;pointer-events:none">'
    + '<line class="ovh-x" y1="' + mt + '" y2="' + (vTop + volH) + '" stroke="var(--txt3)"'
    + ' stroke-width="1" stroke-dasharray="3 3"/>'
    + '<rect class="ovh-pb" rx="3" height="15" fill="#15181d" opacity=".92"/>'
    + '<text class="ovh-p" font-size="10" font-weight="bold" fill="#fff" text-anchor="middle"></text>'
    + '<g class="ovh-tip"><rect class="ovh-bg" rx="4" width="238" height="48" fill="#15181d" opacity="0.92"/>'
    + '<text class="ovh-t1" font-size="10" font-weight="600" fill="#fff"></text>'
    + '<text class="ovh-t2" font-size="10" fill="#cbd5e1"></text>'
    + '<text class="ovh-t3" font-size="10" fill="#cbd5e1"></text></g></g>';
  s += hoverK;
  s += '</svg>';
  /* 几何留给 hover：xOf 用「窗口内第几根」定位，所以必须带上 i0 和 cnt，
     否则悬停到左端会整体偏到窗口之前去。 */
  OVGEO = { kind: 'k', i0: i0, n: n, cnt: cnt, ml: ml, plotW: plotW, bars: bars,
            maA: maA, maB: maB, xOf: xOf, yOf: yOf, W: W };
  return s;
}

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
        det += '<span' + (e2.mine ? ' class="mine" title="在你的自选里"' : '')
          + '>' + esc(e2.n) + ' ' + e2.c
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
  var ovt = e.target && e.target.closest ? e.target.closest('[data-ovt]') : null;
  if (ovt && OV){ OV.mode = ovt.getAttribute('data-ovt'); ovLoad(); return; }
  var ov = e.target && e.target.closest ? e.target.closest('[data-ovsid]') : null;
  if (ov){
    ovOpen(ov.getAttribute('data-ovsid'), ov.getAttribute('data-ovnm') || ov.getAttribute('data-ovsid'));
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
  var codes = raw.match(/\\\\d{6}|\\\\d{5}/g) || [];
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
  // 份额单元格：点数字看每日柱状图。必须排在 tr[data-c] 那条前面，
  // 否则会被「点整行看 K 线」吃掉（openHist 里没有份额这一档）
  var shc = e.target.closest('td[data-sh]');
  if (shc){
    var shKey = shc.getAttribute('data-sh');
    var shAgg = shc.getAttribute('data-agg') === '1';
    var shRow = shc.closest('tr[data-c]');
    var shNm = shAgg ? shKey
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

/* 去重开关的视觉同步。原本只有 dedupTag 自己 onclick 时改 class，选中国家队
   会临时把它关掉，chip 却还亮着——「亮着但没生效」比不亮更难解释。 */
function syncDedupTag(){
  var t = document.getElementById('dedupTag');
  if (!t) return;
  t.classList.toggle('on', DEDUP);
  t.title = DEDUP
    ? '同一跟踪指数的多只 ETF 只保留成交额最大的一只。点击切换'
    : '已显示全部 ETF。点击按同指数去重';
}

/* 进国家队模式时临时关掉去重：汇金同时持有四只沪深300ETF，这四只是四个具体
   产品，去重成一只就等于把「国家队买了什么」删掉了四分之三。退出时恢复用户
   原来的选择，不能把「我上次关了去重」这件事顺手改掉。 */
var DEDUP_BACKUP = null;

Array.prototype.forEach.call(document.querySelectorAll('.tag'), function(t){
  if (t.id === 'dedupTag') return;      // 去重开关有自己的处理
  t.onclick = function(){
    var wasState = (g === 'state');
    Array.prototype.forEach.call(document.querySelectorAll('.tag'), function(x){ x.classList.remove('on'); });
    t.classList.add('on');
    g = t.getAttribute('data-g');
    IXF = null;
    if (g === 'state' && !wasState){
      DEDUP_BACKUP = DEDUP;
      DEDUP = false;
    } else if (g !== 'state' && wasState){
      if (DEDUP_BACKUP != null) DEDUP = DEDUP_BACKUP;
      DEDUP_BACKUP = null;
    }
    syncDedupTag();
    renderList();
  };
});
(function(){
  var b = document.getElementById('btnSec');
  if (b) b.onclick = function(){ SEC_CACHE = {}; renderSectors(); toast('已按最新快照重算板块'); };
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
  try{ if (localStorage.getItem('etf_dedup') === '0') DEDUP = false; }catch(e){}
  syncDedupTag();
  t.onclick = function(){
    /* 国家队模式下这个开关是被强制关掉的（见上面 DEDUP_BACKUP 那段）。
       让它亮着但点了没反应，比点了给一句话更糟。 */
    if (g === 'state'){ toast('国家队名单按产品列出，不做同指数去重'); return; }
    DEDUP = !DEDUP;
    IXF = null;
    syncDedupTag();
    try{ localStorage.setItem('etf_dedup', DEDUP ? '1' : '0'); }catch(e){}
    renderCards(); renderList();
    toast(DEDUP ? '已按同指数去重，每组只留成交额最大的一只' : '已显示全部 ETF');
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
    alert('数据源实测（当前部署环境）\\\\n\\\\n'
      + '东财: ' + fmt(em) + '\\\\n' + '新浪: ' + fmt(sn)
      + '\\\\n\\\\n东财可用时才有 IOPV / 溢价率，且自选可 5 秒高频刷新。');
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
  if (i) i.textContent = dark ? '\\u2600' : '\\u263e';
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
var FUT_BUSY = false, FUT_OPT_BUSY = false;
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
    if (!j || !j.ok){ futFail((j && j.error) || '返回为空'); return; }
    FUT = j;
    renderFutAll();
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

/* 基差率曲线的纵轴是百分比、0 就是平水。这里没有复用 ovChartSvg：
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
  if (btn) btn.onclick = function(){ FUT = null; loadFut(); loadFutOpt('main'); if (FUTHIST) loadFutHist(); };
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
    || pn === '/research' || pn === '/research/' || pn === '/r' || pn === '/r/') return;   // 说明页/因子页没有这九个区块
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

renderTrigCount();
loadOvernight();
/* 60 秒，和板块地图、自选、衍生品同一档。原来这里是 10 分钟，本意是「美股收盘后
   一整天都不动」，可亚太那张卡跟它共用这份响应：日经、KOSPI、恒生在盘中每分钟
   都在跳，10 分钟才换一次，看着就是卡死了。后台标签页跳过，切回来立刻补一次。 */
setInterval(function(){ if (!document.hidden) loadOvernight(); }, 60000);
document.addEventListener('visibilitychange', function(){ if (!document.hidden) loadOvernight(); });

/* /research 走独立页面：同一个 HTML，只是把因子面板提到文档流里。
   URL 直接可分享，也不占一个弹窗的注意力。 */
var _pn = location.pathname;
var RS_MODE = (_pn === '/research' || _pn === '/research/' || _pn === '/r' || _pn === '/r/');
/* /help 也共用这份 HTML，但与 /research 走同一套独立页形态：hsmode 把 .wrap
   整个收起，#hsMask 以静态流铺开。说明页不发任何行情请求，接口全挂也不会白屏。 */
var HELP_MODE = (_pn === '/help' || _pn === '/help/' || _pn === '/h' || _pn === '/h/');

if (HELP_MODE){
  document.body.classList.add('hsmode');
  document.title = '使用说明 · ETF 全市场';
} else if (RS_MODE){
  document.body.classList.add('rsmode');
  document.title = '因子研究 · ETF 全市场';
  renderRs();
  document.getElementById('rsMask').classList.add('on');
  pullResearch();
} else {
  pullWatch();
  loadShares();          // 与全量行情并行：它是独立接口，别等 loadFull 回来
  // 全 A 快照和全量行情并行：它只要 0.5 秒，等 loadFull 的三四秒跑完再发，
  // 首屏那张卡片就已经用基线最后一天画完了（会显示「11-06」而不是「今天」）
  loadMktSnap();
  loadSenti();                  // 与上面并行：两张卡片各走各的接口，互不等待
  futInit();                    // 期指这块不依赖全市场行情，先发出去
  loadFull().then(function(){
    renderCards();
    diagInit();
    loadTXQuotes();
    schedule();
    deepLink();
  });
}

/* 深链：?panel=rs 直接打开因子研究，?panel=hist&code=510300 直接看某只 K 线。
   方便把结论发给别人，不用让对方自己找。 */
/* 取 query 参数。故意不用正则：这段代码整体在模板字符串里，
   源码里的 \\\\ 会被 Node 求值和 build.mjs 文本替换分别处理一次，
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
