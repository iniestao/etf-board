/**
 * 指数 PE 补缺：韭圈儿（第三方）→ 并入 dist/idx_pe.json + dist/idxpe/{code}.txt
 * =====================================================================
 * 中证 indexCsiDsPe 只收录中证系指数，476 个跟踪指数里有 153 只没有 PE
 * （创业板指、深证100、国证2000、恒生科技、恒生医疗、纳指100 等）。
 * 韭圈儿的公开接口能补上一批，但它是**第三方自算口径**，与中证官方不同：
 *
 *   中证  ：indexCsiDsPe，PE-TTM 总股本口径（值系统性低约 5%，只用于分位）
 *   韭圈儿：PE-TTM = ∑成分股市值 / ∑净利润(TTM)（整体法，亏损股计入分母）
 *
 * 141 只重合指数里 44 只两边差 >20%（周期/亏损行业最夸张：中证农业 16.5 vs
 * 韭圈儿 240.6）——所以**不对已有中证条目做任何覆盖**，只补缺失的；每条标
 * `src:'jq'`，弹窗按来源显示对应口径说明。每只指数只用一个源的完整历史，
 * 不把两个源的点拼进同一条曲线。
 *
 * 覆盖（2026-12-23）：
 *   中证 323 只 → 补 34 只后 357 只，ETF 覆盖 1196/1686 (70.9%) → 1347 (79.9%)
 *   另有 10 只候选（MSCI 中国A50、国证芯片、日经、DAX 等）在韭圈儿的历史序列
 *   停在 2026-05，列表字段却标 update_time=12-21 —— 只按序列末端日期过滤，
 *   超过 max-lag 的一律不收，宁缺毋滥。
 *
 * 匹配只认代码：指数 6 位/字母代码与韭圈儿大部份同号（后缀 .SH/.SZ/.CSI/.CNI
 * 去掉后比对）。三个代码不同的走显式别名表；再不行才用「去掉『指数/价格/主题』
 * 等后缀后全名完全相等」兜底，避免 README 里写过的按名字模糊匹配事故。
 *
 * 用法：
 *   node pipeline/gen_idx_pe_jq.mjs            # 增量：补缺 + 刷新已接入的 jq 条目
 *   node pipeline/gen_idx_pe_jq.mjs --only 399006,HSTECH
 *   node pipeline/gen_idx_pe_jq.mjs --cache    # 本地调试：复用 /tmp/jqpe_raw 缓存
 *   node pipeline/gen_idx_pe_jq.mjs --dry      # 只打印匹配与统计，不写文件
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const argOf = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const has = k => argv.includes(k);

const OUT = argOf('--out', 'dist/idx_pe.json');
const CURVE = argOf('--curve', 'dist/idxpe');
const RAW = argOf('--raw', '/tmp/jqpe_raw');
const MAX_LAG = Number(argOf('--max-lag', '10')); // 序列末端距参考日最多落后多少自然日
const ONLY = (argOf('--only', '') || '').split(',').filter(Boolean);
const USE_CACHE = has('--cache');
const DRY = has('--dry');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const CATS = ['jx', 'gm', 'hy', 'cl', 'zt', 'jw', 'qt'];
const LIST = c => `https://ai2.jiucaishuo.com/api/index-valuation?category=${c}`;
const HIST = c => `https://ai2.jiucaishuo.com/api/index-valuation/history?code=${encodeURIComponent(c)}&metric=pe&years2=10`;

/* 代码对不上、但确定是同一只指数的三个：我们 → 韭圈儿 */
const ALIAS = { NDX100: 'NDX.GI', XIN9: '830009.XI', DJIA: 'DJI.GI' };

const WINDOWS = [
  { k: 'p3', days: 730 },
  { k: 'p5', days: 1215 },
  { k: 'p10', days: 2430 },
];
const sleep = ms => new Promise(r => setTimeout(r, ms));

function ymd(iso) { return String(iso || '').replace(/-/g, ''); }
function lagDays(a, b) {
  const pa = Date.UTC(+a.slice(0, 4), +a.slice(4, 6) - 1, +a.slice(6, 8));
  const pb = Date.UTC(+b.slice(0, 4), +b.slice(4, 6) - 1, +b.slice(6, 8));
  return Math.round((pb - pa) / 86400000);
}

/* ------------------------------------------------------------------ 名称归一 */
function normName(s) {
  let x = String(s || '').replace(/[()（）]/g, '');
  for (const w of ['指数', '价格', '全收益', '净收益', '人民币', '港元', '美元', '主题']) x = x.replaceAll(w, '');
  return x.trim();
}

/* ------------------------------------------------------------------ 抓取 */
async function fetchJson(url, attempt = 0) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } catch (e) {
    if (attempt >= 2) throw e;
    await sleep(1500 + attempt * 2000);
    return fetchJson(url, attempt + 1);
  }
}

/** 七个分类的列表 → 按完整代码去重；单类失败用本地缓存兜底 */
async function loadList() {
  const rows = new Map();
  for (const cat of CATS) {
    const cacheFile = join(RAW, `_list_${cat}.json`);
    let j = null;
    try {
      j = await fetchJson(LIST(cat));
      if (!existsSync(RAW)) mkdirSync(RAW, { recursive: true });
      writeFileSync(cacheFile, JSON.stringify(j));
    } catch (e) {
      if (existsSync(cacheFile)) j = JSON.parse(readFileSync(cacheFile, 'utf8'));
      else throw new Error(`列表 ${cat} 拉取失败：${e.message}`);
      console.error(`列表 ${cat} 用缓存兜底`);
    }
    for (const r of (j && j.rows) || []) rows.set(r.code, r);
    await sleep(120);
  }
  return [...rows.values()];
}

/** 单只历史，带缓存（--cache 才读，避免每日误用旧数据） */
async function loadHist(jqCode, forceFresh = false) {
  const f = join(RAW, jqCode + '.json');
  if (!forceFresh && USE_CACHE && existsSync(f)) {
    try { return JSON.parse(readFileSync(f, 'utf8')); } catch { /* 坏了重抓 */ }
  }
  const j = await fetchJson(HIST(jqCode));
  if (!existsSync(RAW)) mkdirSync(RAW, { recursive: true });
  writeFileSync(f, JSON.stringify(j));
  await sleep(150);
  return j;
}

/* ---------------------------------------------------------------- 分位计算 */
/** 与 gen_idx_pe.mjs 完全相同：只收 PE > 0，分位 = count(PE ≤ 当前) / 样本数 */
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

function parseSeries(j) {
  const out = [];
  for (const p of (j && j.series) || []) {
    const d = ymd(p.date);
    const v = Number(p.value);
    if (/^\d{8}$/.test(d) && Number.isFinite(v) && v > 0) out.push({ d, pe: v });
  }
  out.sort((a, b) => (a.d < b.d ? -1 : 1));
  return out;
}

/* ------------------------------------------------------------------ 主流程 */
async function main() {
  const old = JSON.parse(readFileSync(OUT, 'utf8'));
  const oldItems = old.items || [];
  const oldBy = new Map(oldItems.map(x => [x.c, x]));
  const refDate = String(old.d || oldItems.map(x => x.l).filter(Boolean).sort().pop() || '');
  if (!/^\d{8}$/.test(refDate)) throw new Error('现有 idx_pe.json 缺少参考日期 d');

  const list = await loadList();
  const byCode = new Map(list.map(r => [r.code, r]));
  const byBase = new Map();
  for (const r of list) {
    const base = r.code.split('.')[0];
    if (!byBase.has(base)) byBase.set(base, []);
    byBase.get(base).push(r);
  }

  /* 目标：没有正 PE 的、已经由韭圈儿补缺的、以及曲线末端落后参考日的（中证官网对
     创业板指、深证100、国证2000、恒生系、纳指/道指等非中证指数已停更，数据停在
     2026-12-22）。落后的整条换成韭圈儿完整历史，不把两个源的点拼进同一条曲线。 */
  let targets = oldItems.filter(x => !((x.pe || 0) > 0) || x.src === 'jq'
    || (x.l && x.l < refDate));
  if (ONLY.length) targets = targets.filter(x => ONLY.includes(x.c));
  // 先按 ETF 只数降序，重要指数优先
  targets.sort((a, b) => (b.e || 0) - (a.e || 0));

  // 第一轮：代码同名 + 显式别名。先到先得，避免一只 jq 指数被两个我们代码认领
  const claimed = new Map(); // jqCode -> our code
  const picked = new Map();  // our code -> { row, how }
  const validPe = r => (r.pe || 0) > 0;
  for (const it of targets) {
    const cands = (byBase.get(it.c) || []).filter(validPe);
    let row = null;
    if (cands.length) {
      cands.sort((a, b) => Number(a.stale) - Number(b.stale) || a.code.localeCompare(b.code));
      row = cands[0];
    } else if (ALIAS[it.c] && byCode.has(ALIAS[it.c]) && validPe(byCode.get(ALIAS[it.c]))) {
      row = byCode.get(ALIAS[it.c]);
    }
    if (row && !claimed.has(row.code)) {
      claimed.set(row.code, it.c);
      picked.set(it.c, { row, how: row.code.split('.')[0] === it.c ? 'code' : 'alias' });
    }
  }
  // 第二轮：归一化全名完全相等（仅当唯一候选且未被认领）
  for (const it of targets) {
    if (picked.has(it.c)) continue;
    const nm = normName(it.n);
    if (!nm) continue;
    const cands = list.filter(r => validPe(r) && r.code !== ALIAS[it.c] && normName(r.name) === nm && !claimed.has(r.code));
    if (cands.length === 1) {
      const row = cands[0];
      claimed.set(row.code, it.c);
      picked.set(it.c, { row, how: 'name' });
    }
  }

  console.error(`参考日 ${refDate}，目标 ${targets.length} 个，匹配到 ${picked.size} 个`);
  const refreshed = [];  // { item, jqCode, res, how }
  const skipped = [];    // { item, jqCode, why }
  const failed = [];

  for (const [c, { row, how }] of picked) {
    const it = oldBy.get(c);
    let j;
    try {
      j = await loadHist(row.code);
    } catch (e) {
      failed.push([c, row.code, e.message]);
      continue;
    }
    const pts = parseSeries(j);
    if (!pts.length) { skipped.push([c, row.code, '空序列']); continue; }
    const last = pts[pts.length - 1].d;
    const lag = lagDays(last, refDate);
    if (lag > MAX_LAG) {
      skipped.push([c, row.code, `末端 ${last} 落后 ${lag} 天`]);
      continue;
    }
    const res = calc(pts);
    refreshed.push({ item: it, jqCode: row.code, res, how });
  }

  for (const f of failed) console.error(`  ✗ ${f[0]} (${f[1]}) ${f[2]}`);
  for (const s of skipped) console.error(`  - ${s[0]} (${s[1]}) 跳过：${s[2]}`);

  // 合并：只改 jq 条目，中证条目原样保留并补 src:'csi'
  const items = oldItems.map(x => {
    const hit = refreshed.find(r => r.item.c === x.c);
    if (!hit) {
      if (x.src) return x;
      return x.pe != null ? { ...x, src: 'csi' } : x;
    }
    const { res, jqCode } = hit;
    const base = { ...x };
    delete base.why;
    return {
      ...base,
      pe: Math.round(res.pe * 1000) / 1000,
      p3: res.p3, p5: res.p5, p10: res.p10,
      n3: res.p3n, n5: res.p5n, n10: res.p10n,
      f: res.f, l: res.l,
      src: 'jq',
      jq: jqCode,
    };
  }).sort((a, b) => (b.e || 0) - (a.e || 0) || a.c.localeCompare(b.c));

  const withPe = items.filter(x => (x.pe || 0) > 0);
  const nCsi = withPe.filter(x => x.src !== 'jq').length;
  const nJq = withPe.filter(x => x.src === 'jq').length;
  const covered = new Set(withPe.map(x => x.c));
  let etfTot = 0, etfCov = 0;
  for (const idx of Object.values(old.map || {})) {
    etfTot++;
    if (covered.has(idx)) etfCov++;
  }
  const d = items.map(x => x.l).filter(Boolean).sort().pop() || refDate;

  console.error(`\n完成：有 PE ${withPe.length}/${items.length}（中证 ${nCsi} + 韭圈儿 ${nJq}）`);
  console.error(`ETF 覆盖 ${etfCov}/${etfTot}（${(etfCov / etfTot * 100).toFixed(1)}%），数据到 ${d}`);
  if (DRY) return;

  const payload = {
    ...old,
    d,
    gen: new Date().toISOString().slice(0, 19) + 'Z',
    src: 'csindex indexCsiDsPe (主) + jiucaishuo 补缺（items[].src 区分口径）',
    note: '分位 = count(PE ≤ 当前)/样本数，含当日；窗口按交易日 730/1215/2430 截取，不足则按成立以来。'
      + 'src:csi 为中证 PE-TTM 总股本口径；src:jq 为韭圈儿第三方整体法口径，每只指数单源、不混拼',
    n: items.length,
    items,
    map: old.map,
  };
  mkdirSync(join(OUT, '..'), { recursive: true });
  writeFileSync(OUT, JSON.stringify(payload));

  mkdirSync(CURVE, { recursive: true });
  let wrote = 0;
  for (const { item, res } of refreshed) {
    const txt = res.pts.map(p => p.d + '\t' + Math.round(p.pe * 1000) / 1000).join('\n') + '\n';
    writeFileSync(join(CURVE, item.c + '.txt'), txt);
    wrote++;
  }
  console.error(`写回 ${OUT}，曲线 ${wrote} 条 → ${CURVE}`);
}

main().catch(e => { console.error(e); process.exit(1); });
