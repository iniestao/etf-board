/**
 * 指数 PE 历史与分位 → dist/idx_pe.json + dist/idxpe/{code}.txt
 * =================================================================
 * 需求：每个 ETF 点开能看到它跟踪指数的估值分位（3 / 5 / 10 年）。
 *
 * ---- 为什么只有 PE，没有 PB ----
 * 中证这条线只有 PE：
 *   中证官网 indexCsiDsPe  只有 peg（PE）、无 PB，20 年日频 ✔
 *   （2026-12-23 从 index-perf 切过来：两者同源同口径，逐日数值 100% 一致，
 *    但 index-perf 对 31 只指数停在 12-17 不再更新，indexCsiDsPe 还到 12-22，
 *    并且补回了 index-perf 缺的 141 个早期交易日）
 *   中证官网 indicator.xls PE1/PE2/股息率1/2，无 PB，且只回 20 个交易日 ✘
 *   国证官网接口          改版后 404 ✘
 *   恒生官网              只有当前值页面 ✘
 *   蛋卷 /\ 雪球          PE+PB 都有，但只覆盖 47 个指数（16% 的 ETF）✘
 * 2026-12-23 发现韭圈儿有 PB / 股息率 / ROE 日频 10 年序列，但只覆盖
 * 188/476 个指数（865/1686 只 ETF），页面暂未接入；中证这条线仍只有 PE。
 * 中证没收录的指数由 gen_idx_pe_jq.mjs 用韭圈儿补缺（src:'jq'），独立文件。
 *
 * ---- peg 这个字段名是错的 ----
 * 接口里字段叫 peg，值是 13.27 这种量级，不是 PEG 而是 PE-TTM。逐日对比官方
 * 估值表的 PE1（总股本口径）后发现，peg ≈ PE1 × 0.950，比值在 8 个交易日里
 * 稳定在 0.950~0.951 —— 形态完全一致，绝对值系统性低 5%。
 * 结论：**分位不受影响，绝对值不要直接展示**。页面只给分位，曲线纵轴标
 * 「中证 PE-TTM（总股本口径，绝对值较官方表低约 5%）」。
 *
 * ---- 为什么要限速 ----
 * 并发拉一千多次会被中证 WAF 拦成 403，之后连正常请求也拒。所以这里串行
 * 骨架 + 每请求间隔 + 失败退避重试，不整体重跑。
 * 单指数 11 年响应约 0.6~1.0MB（带 OHLC 等用不上的字段），483 个约 300MB。
 *
 * ---- 2026-12 复测：403 是短时限流，不是整段封禁 ----
 * 之前按「403 = IP 级封禁」处理：遇到就抛、20s/40s 不重试，还设了连续 30 个
 * 403 熔断整批。12-12 实测 2s 间隔单并发 20/20 全成功，偶发 403 隔 6~10s
 * 也能恢复——所谓「熔断」只是把自己的退路先断了，导致 12-02 起连续断更。
 * 现在改为：默认单并发 + 2.2s 间隔，403/网络错误统一退避 6~10s 重试 3 次，
 * 熔断阈值抬到连续 10 只指数「重试完仍 403」才触发（只防真封 IP 白跑）。
 *
 * ---- 为什么原始响应要缓存 ----
 * 抓一轮 8~15 分钟，改分位算法或改输出格式时不该重抓。缓存放
 * /tmp/idxpe_raw/{code}.json.gz，命中直接读；--fresh 才重抓。
 *
 * 用法：
 *   node pipeline/gen_idx_pe.mjs                  # 全量（带缓存）
 *   node pipeline/gen_idx_pe.mjs --only 000300,931787
 *   node pipeline/gen_idx_pe.mjs --fresh          # 忽略缓存
 *   node pipeline/gen_idx_pe.mjs --start 20150101 --conc 3 --gap 260
 */

import { writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const argOf = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const has = k => argv.includes(k);

const MAP = argOf('--map', 'pipeline/etf_idx_map.json');
const START = argOf('--start', '20150101');     // 11 年，够算 10 年窗口还有余量
const CONC = Number(argOf('--conc', '1'));
const GAP = Number(argOf('--gap', '2200'));     // ms，每个请求之间的最小间隔
const MAX_RETRY = Number(argOf('--retry', '3')); // 403/网络错误最多重试次数
const ABORT_AFTER = Number(argOf('--abort', '10')); // 连续多少只「重试完仍 403」才熔断
const RAW = argOf('--raw', '/tmp/idxpe_raw');
const OUT = argOf('--out', 'dist/idx_pe.json');
const CURVE = argOf('--curve', 'dist/idxpe');
const FRESH = has('--fresh');
// 增量：只抓最近 N 天的点，和本地已有曲线合并后重算分位。
// 每日 Actions 用它把 15 分钟压到 3~5 分钟——PE 一天只变一次，没必要每天
// 重下 300MB 的二十年历史。
const DAILY = has('--daily');
const DAYS = Number(argOf('--days', '20'));
const ONLY = (argOf('--only', '') || '').split(',').filter(Boolean);

const END = argOf('--end', new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10).replace(/-/g, ''));

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const URL = (c, start) => `https://www.csindex.com.cn/csindex-home/perf/indexCsiDsPe?indexCode=${c}&startDate=${start || START}&endDate=${END}`;

/** 窗口：按交易日数截，不按自然日。2500 天 ≈ 10 年 */
const WINDOWS = [
  { k: 'p3', days: 730 },
  { k: 'p5', days: 1215 },
  { k: 'p10', days: 2430 },
];

const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ------------------------------------------------------------------ 抓取 */
function rawPath(code) { return join(RAW, code + '.json.gz'); }

async function fetchOne(code, start = START, attempt = 0) {
  // 缓存只服务全量抓取（本地调试）。增量那几天不值得缓存，也不能缓存——
  // 同一个文件名会盖掉全量那份。
  const useCache = start === START;
  if (useCache && !FRESH && existsSync(rawPath(code))) {
    try { return JSON.parse(gunzipSync(readFileSync(rawPath(code))).toString('utf8')); } catch { /* 坏了就重抓 */ }
  }
  try {
    const r = await fetch(URL(code, start), {
      headers: { 'User-Agent': UA, Referer: 'https://www.csindex.com.cn/' },
      signal: AbortSignal.timeout(90000),
    });
    if (r.status === 403) throw Object.assign(new Error('HTTP 403 (WAF)'), { waf: true });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const txt = await r.text();
    if (!txt.trim().startsWith('{')) throw new Error('非 JSON 响应: ' + txt.slice(0, 60));
    const data = (JSON.parse(txt).data) || [];
    if (useCache) {
      if (!existsSync(RAW)) mkdirSync(RAW, { recursive: true });
      writeFileSync(rawPath(code), gzipSync(Buffer.from(JSON.stringify(data))));
    }
    return data;
  } catch (e) {
    /* 403 与网络错误一样退避重试：403 是短时限流，隔 6~10s 基本能过。
       之前「403 不重试」是把它当 IP 级封禁了，结果偶发 403 直接变永久失败。 */
    if (attempt >= MAX_RETRY) throw e;
    const wait = 6000 + attempt * 2000 + Math.floor(Math.random() * 2000);
    console.error(`  ${code} ${e.message}，${(wait / 1000).toFixed(1)}s 后重试（第 ${attempt + 1}/${MAX_RETRY} 次）`);
    await sleep(wait);
    return fetchOne(code, start, attempt + 1);
  }
}

/* ---------------------------------------------------------------- 分位计算 */
/**
 * 分位 = count(PE ≤ 当前) / N，含当日。
 * 用严格小于会普遍低 1~2 个百分点，且对「今天是区间最低」这种情形给 0%，
 * 语义上不如「≤」直观。
 *
 * 有效点只收 PE > 0 的日子：中证对亏损指数会给 0 或空，收进来会把分位拉低。
 * 当前 PE 若为 0/空，分位直接给 null（「当前无 PE 口径」），不拿历史值凑。
 */
function parseRows(rows) {
  return rows
    .map(x => ({ d: String(x.tradeDate || ''), pe: Number(x.peg) }))
    .filter(x => /^\d{8}$/.test(x.d) && Number.isFinite(x.pe) && x.pe > 0)
    .sort((a, b) => (a.d < b.d ? -1 : 1));
}

/** 读本地已有曲线，增量模式要拿它当底座 */
function readCurve(code) {
  const f = join(CURVE, code + '.txt');
  if (!existsSync(f)) return null;
  const out = [];
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    const s = line.split('\t');
    if (s.length < 2) continue;
    const v = Number(s[1]);
    if (/^\d{8}$/.test(s[0]) && Number.isFinite(v) && v > 0) out.push({ d: s[0], pe: v });
  }
  return out.length ? out : null;
}

/** 按日期合并：新点覆盖同日旧点（当日数据会随收盘修正） */
function mergeCurve(a, b) {
  const m = new Map();
  for (const p of a) m.set(p.d, p.pe);
  for (const p of b) m.set(p.d, p.pe);
  return [...m.entries()].sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([d, pe]) => ({ d, pe }));
}

function dayAgo(n) {
  const t = new Date(Date.now() + 8 * 3600e3 - n * 86400e3);
  return t.toISOString().slice(0, 10).replace(/-/g, '');
}

function calc(pts) {
  if (!pts.length) return null;
  const cur = pts[pts.length - 1].pe;
  const out = { pe: cur, n: pts.length, f: pts[0].d, l: pts[pts.length - 1].d, pts };
  for (const w of WINDOWS) {
    const seg = pts.length >= w.days ? pts.slice(-w.days) : pts;
    out[w.k] = Math.round((seg.filter(x => x.pe <= cur).length / seg.length) * 1000) / 10;
    out[w.k + 'n'] = seg.length;
  }
  return out;
}

/* ------------------------------------------------------------------ 主流程 */
async function main() {
  const doc = JSON.parse(readFileSync(MAP, 'utf8'));
  /* 映射文件两份表：idx 是指数 → {简称, 旗下 ETF 只数}，etf 是 ETF → 指数代码。
     后者给前端用（弹窗里只有 ETF 代码），前者决定抓谁、按谁排序。 */
  const mapAll = doc.idx || doc;
  const etf2idx = doc.etf || {};
  let codes = Object.keys(mapAll);
  if (ONLY.length) codes = codes.filter(c => ONLY.includes(c));
  // ETF 只数多的排前面：抓一半断掉时，覆盖的 ETF 数量也是最多的
  codes.sort((a, b) => (mapAll[b].e || 0) - (mapAll[a].e || 0));

  /* 缺口优先（仅增量模式）。
   *
   * 每轮都从 codes[0] 开始，中证 WAF 在 30 个 403 后熔断，实际只放行三十几个请求——
   * 于是永远只有最前面那批核心宽基能更新，后面 270 多只停在原地不动。
   * 2026-11-28 起就是这个状态：38 只到 12-01，273 只停在 11-27，连续三天没挪过一格。
   *
   * 按本地曲线的最后日期升序排，欠账最久的先抓。同样旧的两只再按 ETF 只数降序，
   * 保证被截断时覆盖的 ETF 数量仍然最多。全量模式（没带 --daily）保持原序。 */
  if (DAILY) {
    const tailOf = new Map();
    for (const c of codes) {
      const pts = readCurve(c);
      tailOf.set(c, pts && pts.length ? pts[pts.length - 1].d : '00000000');
    }
    codes.sort((a, b) => {
      const ta = tailOf.get(a), tb = tailOf.get(b);
      if (ta !== tb) return ta < tb ? -1 : 1;
      return (mapAll[b].e || 0) - (mapAll[a].e || 0);
    });
    console.error('缺口优先排序：最旧 ' + tailOf.get(codes[0]) + '，最新 '
      + tailOf.get(codes[codes.length - 1]));
  }

  console.error(`指数 ${codes.length} 个，窗口从 ${START} 起，并发 ${CONC}，间隔 ${GAP}ms`);

  // 旧结果先读进来：抓取失败的指数沿用上一版，不让一个 403 把整表打空
  const old = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : { items: [] };
  const oldBy = new Map((old.items || []).map(x => [x.c, x]));

  const items = [];
  const curves = new Map();
  let ok = 0, blank = 0, fail = 0, i = 0;
  /* 熔断：连续 ${ABORT_AFTER} 只指数「重试 3 次后仍 403」才认定中证把整个出口封了。
     阈值从 30 降到 10，是因为每只现在真的会退避重试 3 次（约 20s），连续 10 只
     扛完重试还被拒就是真封了，继续白跑只会吃光流水线时限；偶发 403 在重试层
     已经消化掉，不会走到这里。 */
  let wafStreak = 0, aborted = false;

  async function worker(slot) {
    while (i < codes.length && !aborted) {
      const code = codes[i++];
      const meta = mapAll[code] || {};
      let rows = null;
      // 增量判断按指数走，不按整体：新上市的指数本地那条本来就只有几百天，
      // 拿「最近 10 天」去合并等于把分位算在 10 天样本上，必须退回全量。
      const oldPts = DAILY ? readCurve(code) : null;
      const inc = !!(DAILY && oldPts && oldPts.length >= 800);
      try {
        rows = await fetchOne(code, inc ? dayAgo(DAYS) : START);
      } catch (e) {
        fail++;
        if (e.waf) {
          wafStreak++;
          if (wafStreak >= ABORT_AFTER && !aborted) {
            aborted = true;
            console.error(`  连续 ${wafStreak} 只指数重试后仍 403，判定中证 WAF 整段封禁，`
              + '本批中止（已抓到的照常出表，其余沿用上一版）');
          }
        } else {
          wafStreak = 0;
        }
        const prev = oldBy.get(code);
        if (prev) items.push(prev);          // 沿用上一版，标 stale
        console.error(`  ✗ ${code} ${meta.n || ''} — ${e.message}`);
        continue;
      }
      let pts = parseRows(rows || []);
      if (inc) pts = mergeCurve(oldPts, pts);
      const res = calc(pts);
      if (!res) {
        blank++;
        /* 抓回来的是一张空表，不等于这只指数没有 PE。WAF 封禁时经常返 200
           但 data 为空，12-02 那轮 105 只就这样把沪深300(13.3)、中证500(21.81)
           全写成了 null，整张估值表见底。旧版有 PE 的一律沿用，只对从没算出
           过 PE 的（债券指数）才写 no-pe。 */
        const prev = oldBy.get(code);
        if (prev && prev.pe != null) { items.push(prev); continue; }
        items.push({ c: code, n: meta.n || '', e: meta.e || 0, pe: null, why: 'no-pe' });
        continue;
      }
      ok++;
      wafStreak = 0;                       // 有一个通了就说明没被封，重新计数
      curves.set(code, res.pts);
      items.push({
        c: code, n: meta.n || '', e: meta.e || 0,
        pe: Math.round(res.pe * 1000) / 1000,
        p3: res.p3, p5: res.p5, p10: res.p10,
        n3: res.p3n, n5: res.p5n, n10: res.p10n,
        f: res.f, l: res.l, src: 'csi',
      });
      if (ok % 25 === 0) console.error(`  进度 ${ok}/${codes.length}（空 ${blank} 失败 ${fail}）`);
      await sleep(GAP);
    }
  }

  await Promise.all(Array.from({ length: CONC }, (_, s) => worker(s)));

  /* 本轮一条都没成功（典型：GitHub Actions 出口 IP 被中证整段 403，熔断中止）：
     这时候写出去的是一张缺了几百条的残表——12-15 那轮就把 data 分支的
     idx_pe.json 从 476 条打成了 37 条。宁可这轮不更新：dist 里仍是「取回上一版」
     的完整旧表，发布时原样发回去。 */
  if (aborted || ok === 0) {
    console.error(`本轮有效更新为 0（${aborted ? '熔断中止' : '全部失败或空表'}），不覆盖已有 idx_pe.json 与曲线`);
    process.exitCode = 1;
    return;
  }

  // 未抓到的（--only 模式 / 熔断提前结束）保留旧条目，保证汇总表始终是全量
  {
    const got = new Set(items.map(x => x.c));
    for (const x of old.items || []) if (!got.has(x.c)) items.push(x);
  }
  items.sort((a, b) => (b.e || 0) - (a.e || 0) || a.c.localeCompare(b.c));

  const d = items.map(x => x.l).filter(Boolean).sort().pop() || '';
  // ETF → 指数 的反查表也放进来：前端在弹窗里只知道 ETF 代码，要先换到指数
  // 代码才能取曲线。1744 条约 35KB，和汇总表一起发，不必再单独一个文件。
  const etfMap = etf2idx;

  const payload = {
    d, gen: new Date().toISOString().slice(0, 19) + 'Z',
    src: 'csindex indexCsiDsPe / peg (= PE-TTM 总股本口径)；items[].src 区分中证/韭圈儿补缺',
    note: '分位 = count(PE ≤ 当前)/样本数，含当日；窗口按交易日 730/1215/2430 截取，不足则按成立以来',
    n: items.length,
    items,
    map: etfMap,
  };
  mkdirSync(join(OUT, '..'), { recursive: true });
  writeFileSync(OUT, JSON.stringify(payload));

  // 曲线：一条指数一个文本文件，每行「交易日\tPE」。不塞进汇总表——324 条曲线
  // 一起下是 5MB，而用户一次只看一条，按需取更合适。
  mkdirSync(CURVE, { recursive: true });
  let bytes = 0;
  for (const [code, pts] of curves) {
    const txt = pts.map(p => p.d + '\t' + p.pe).join('\n') + '\n';
    writeFileSync(join(CURVE, code + '.txt'), txt);
    bytes += txt.length;
  }

  console.error(`\n完成：有 PE ${ok}，无 PE ${blank}，失败 ${fail}；汇总 ${items.length} 条到 ${d}`);
  console.error(`曲线 ${curves.size} 条，${(bytes / 1048576).toFixed(1)}MB → ${CURVE}`);
  console.error(`汇总表 ${(JSON.stringify(payload).length / 1024).toFixed(0)}KB → ${OUT}`);
}

main().catch(e => { console.error(e); process.exit(1); });
