/**
 * STK1 增量分片 + 前端合并的回归测试
 * ====================================
 *   node tools/test_stk1.mjs
 *
 * 起因：2026-12-03 线上辉瑞 PFE 的日 K 图例显示「1068-98-15」、纵轴
 * -0.200~32.21、右端一条竖线直插到底。根因是 serveStkPatch 把 STK1 当成
 * 「每根 72 字节交错」读（真实布局是「先整段日期、再整段数值」），第 0 根
 * 日期碰巧还对、数值整行错位一格，第 2 根起日期变成某个 float 的位模式。
 *
 * 这个用例只做两件事，都不需要起 Worker：
 *   一、把 dist/stk/inc 下每个分片逐条读出来，检查行宽/日期/OHLC 的自洽性
 *       （错位读法立刻会在「日期不是 yyyymmdd」「close < 0」上炸）；
 *   二、把 page.js 里真实的 stkMerge / stkRowOk 抽出来跑一遍：
 *       正常行要能合进去，错位行必须被整行丢掉。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stkPatchRows } from '../worker/src/stk1.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INC = path.join(ROOT, 'dist/stk/inc');
const PAGE = path.join(ROOT, 'worker/src/page.js');

let pass = 0, fail = 0;
const bad = [];
function ok(cond, msg) {
  if (cond) { pass++; return true; }
  fail++; bad.push(msg); return false;
}
function isYmd(v) {
  if (!(v >= 19900101 && v <= 21001231)) return false;
  const m = Math.floor(v / 100) % 100, d = v % 100;
  return m >= 1 && m <= 12 && d >= 1 && d <= 31;
}

// ---------------------------------------------------------------- 一、分片
/** 顺序走完整个文件，返回 [{sym, n, off}]；末尾必须正好落在文件长度上 */
function walk(buf) {
  const dv = new DataView(buf);
  if (buf.byteLength < 8 || dv.getUint32(0, false) !== 0x53544b31) throw new Error('不是 STK1');
  const n = dv.getUint32(4, true);
  const out = [];
  let off = 8;
  for (let i = 0; i < n; i++) {
    const sym = Buffer.from(buf, off, 8).toString('ascii').replace(/\0+$/, '');
    const m = dv.getInt32(off + 8, true);
    out.push({ sym, n: m, off: off + 12 });
    off += 12 + m * 72;
  }
  return { entries: out, end: off };
}

/** fs.readFileSync 的 Buffer 可能是共享池里的一段，取 ArrayBuffer 得切准 */
function ab(buf) {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

if (fs.existsSync(INC)) {
  const files = fs.readdirSync(INC).filter((f) => f.endsWith('.bin')).sort();
  ok(files.length > 0, 'dist/stk/inc 里没有分片（先跑 python alpha/compute_stk.py --inc）');
  let nSym = 0, nRow = 0;
  for (const f of files) {
    const day = +f.slice(0, 8);
    const buf = ab(fs.readFileSync(path.join(INC, f)));
    const { entries, end } = walk(buf);
    ok(end === buf.byteLength, `${f}: 记录走完 ${end} != 文件长度 ${buf.byteLength}`);
    for (const e of entries) {
      const got = stkPatchRows(buf, e.sym);
      if (!ok(got && got.n === e.n, `${f}/${e.sym}: 读出行数不对`)) continue;
      nSym++;
      let prev = 0;
      for (const r of got.rows) {
        nRow++;
        ok(r.length === 18, `${f}/${e.sym}: 行宽 ${r.length} != 18`);
        ok(isYmd(r[0]), `${f}/${e.sym}: 日期不是 yyyymmdd（${r[0]}）`);
        ok(r[0] > prev, `${f}/${e.sym}: 日期不递增（${prev} → ${r[0]}）`);
        /* 期货夜盘归入下一交易日：A50（ft_cn）在新加坡 17:00 就切到次日，
           周五夜盘那根甚至落在下周一。只有 ft_ 允许晚于分片名。 */
        if (!e.sym.startsWith('ft_')) {
          ok(r[0] <= day, `${f}/${e.sym}: 日期 ${r[0]} 晚于分片名 ${day}`);
        }
        prev = r[0];
        const [o, h, l, c, v] = [r[1], r[2], r[3], r[4], r[5]];
        ok(o > 0 && h > 0 && l > 0 && c > 0, `${f}/${e.sym}/${r[0]}: OHLC 非正 (${o},${h},${l},${c})`);
        ok(h >= l, `${f}/${e.sym}/${r[0]}: 高 ${h} < 低 ${l}`);
        /* 源数据本身偶尔出现 high < open（港股前复权、跨源拼接各有一套舍入），
           甚至 gb_bnr 2026-08-24 那种收盘比最低还低 5% 的坏根。这是数据质量
           问题、不是布局问题，所以只留一条 10% 的宽带——但 1e-38、1.0 这种
           错位读出来的值一定过不了。 */
        const tol = Math.max(o, c) * 0.1;
        ok(h >= Math.max(o, c) - tol && l <= Math.min(o, c) + tol,
          `${f}/${e.sym}/${r[0]}: OHLC 不含开收 (${o},${h},${l},${c})`);
        ok(isFinite(v) && v >= 0, `${f}/${e.sym}/${r[0]}: 成交量异常 ${v}`);
      }
    }
  }
  console.log(`分片：${files.length} 个文件 / ${nSym} 条记录 / ${nRow} 行`);
} else {
  console.log('跳过：没有 dist/stk/inc');
}

// ------------------------------------------------- 二、page.js 的真函数跑一遍
/** 从 page.js 里按大括号配对抽出函数源码（跳过字符串与注释） */
function extractFn(src, name) {
  const at = src.indexOf('function ' + name + '(');
  if (at < 0) throw new Error('page.js 里找不到 ' + name);
  let depth = 0;
  for (let i = src.indexOf('{', at); i < src.length; i++) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const q = ch;
      for (i++; i < src.length; i++) {
        if (src[i] === '\\') { i++; continue; }
        if (src[i] === q) break;
      }
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); continue; }
    if (ch === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 1; continue; }
    if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  throw new Error('括号不配对：' + name);
}
const pageSrc = fs.readFileSync(PAGE, 'utf8');
const fieldSrc = /var STK_FIELDS = \[[\s\S]*?\];/.exec(pageSrc);
if (!ok(!!fieldSrc, 'page.js 里找不到 STK_FIELDS')) process.exit(1);
const code = [fieldSrc[0]]
  .concat(['stkOkYmd', 'stkRowOk', 'stkRowHist', 'stkMerge', 'hView', 'parseHist'].map((n) => extractFn(pageSrc, n)))
  .join('\n');
const build = new Function(code + '\nreturn {STK_FIELDS, stkRowOk, stkRowHist, stkMerge, parseHist};');
const FE = build({});   // H 由调用方注入到作用域外，这里用不到

// 基线 bin
const binPath = path.join(ROOT, 'dist/stk/gb_pfe.bin');
if (!fs.existsSync(binPath)) {
  console.log('跳过：没有 dist/stk/gb_pfe.bin');
} else {
  const raw = FE.parseHist(ab(fs.readFileSync(binPath)));
  ok(raw.n >= 400, `基线只有 ${raw.n} 根`);
  const baseLast = raw.dates[raw.n - 1];

  /* 按 Worker 的路子把基线之后的分片全走一遍——注意 20261202 那份里没有
     gb_pfe（美股当天还没抓），只挑「最后一个 -6 分片」会选空。 */
  const incFiles = fs.existsSync(INC)
    ? fs.readdirSync(INC).filter((f) => f.endsWith('.bin') && +f.slice(0, 8) > baseLast).sort()
    : [];
  const goodRows = [], bugRows = [];
  for (const f of incFiles) {
    const buf = ab(fs.readFileSync(path.join(INC, f)));
    const got = stkPatchRows(buf, 'gb_pfe');
    if (got) goodRows.push(...got.rows);
    // 老 Worker 的读法：每根 72 字节交错（错位的那个版本）
    const dv = new DataView(buf);
    const at = Buffer.from(buf).indexOf('gb_pfe');
    if (at < 0) continue;
    const m = dv.getInt32(at + 8, true);
    if (at + 12 + m * 72 > buf.byteLength) continue;
    /* 只有一根时分片布局和错位读法完全等价（日期 4B 后紧跟 17 列），
       构造不出错位样本，跳过。 */
    if (m < 2) continue;
    for (let i = 0; i < m; i++) {
      const p = at + 12 + i * 72;
      const row = [dv.getInt32(p, true)];
      for (let c = 0; c < 17; c++) row.push(dv.getFloat32(p + 4 + c * 4, true));
      bugRows.push(row);
    }
  }
  ok(goodRows.length > 0, '分片里没有 gb_pfe 的正常行');

  /* 增量里出现 500 根整段替换时（美股复权基座变了，2026-12-05 有 516 只），
     Worker 会清掉之前几天的零散行、只留整段，前端也必须按 full 走。 */
  const isFull = goodRows.length >= 400;
  const m1 = FE.stkMerge(raw, { rows: goodRows, full: isFull });
  if (isFull) {
    ok(m1.n >= 400 && m1.n <= goodRows.length, `整段替换行数异常 ${m1.n}（源 ${goodRows.length}）`);
    for (let i = 1; i < m1.n; i++) {
      ok(m1.dates[i] > m1.dates[i - 1],
        `整段替换后日期倒流 ${m1.dates[i - 1]} → ${m1.dates[i]}`);
    }
  } else {
    ok(m1.n === raw.n + goodRows.length, `正常行没合上（${raw.n} + ${goodRows.length} → ${m1.n}）`);
  }
  /* 期望值跟着分片走，不写死某一天的收盘：增量每天在长，写死 12-01 的
     28.27 到 12-04 就必然红一次（已经发生过）。 */
  const lastRow = goodRows[goodRows.length - 1];
  const prevClose = goodRows.length > 1
    ? goodRows[goodRows.length - 2][4] : raw.col.close[raw.n - 1];
  ok(m1.dates[m1.n - 1] === lastRow[0], `末根日期 ${m1.dates[m1.n - 1]} != ${lastRow[0]}`);
  ok(Math.abs(m1.col.close[m1.n - 1] - lastRow[4]) < 0.01,
    `末根收盘 ${m1.col.close[m1.n - 1]} != ${lastRow[4]}`);
  ok(Math.abs(m1.col.open[m1.n - 1] - lastRow[1]) < 0.01,
    `末根开盘 ${m1.col.open[m1.n - 1]} != ${lastRow[1]}`);
  ok(Math.abs(m1.col.close[m1.n - 2] - prevClose) < 0.01,
    `前一根收盘 ${m1.col.close[m1.n - 2]} != ${prevClose}`);
  const chg = (m1.col.close[m1.n - 1] / m1.col.close[m1.n - 2] - 1) * 100;
  const want = (lastRow[4] / prevClose - 1) * 100;
  ok(Math.abs(chg - want) < 0.02, `末根涨跌 ${chg.toFixed(2)}% != ${want.toFixed(2)}%`);
  // 均线不能被任何一列污染（事故里 ma20 读到 adj_ratio = 1.0）
  let maMin = Infinity, pxMin = Infinity, pxMax = 0;
  for (let i = 0; i < m1.n; i++) {
    if (isFinite(m1.col.ma20[i])) maMin = Math.min(maMin, m1.col.ma20[i]);
    if (m1.col.low[i] > 0) pxMin = Math.min(pxMin, m1.col.low[i]);
    pxMax = Math.max(pxMax, m1.col.high[i]);
  }
  ok(maMin > pxMin * 0.5 && maMin < pxMax * 1.5, `ma20 最小值 ${maMin} 跑出价格区间`);

  // 错位行（老 Worker 的读法）必须被整行丢掉
  ok(bugRows.length > 0 && bugRows.some((r) => !isYmd(r[0])), '错位行没构造出来（用例本身有问题）');
  const m2 = FE.stkMerge(raw, { rows: bugRows, full: false });
  ok(m2.n === raw.n, `错位行被合进去了：n=${m2.n}（应为基线 ${raw.n}）`);
  ok(m2.dates[m2.n - 1] === baseLast, `错位行污染了末根日期：${m2.dates[m2.n - 1]}`);
  // full 替换（复权基座变了）同样不能把错位行当 500 根整段用
  const m3 = FE.stkMerge(raw, { rows: bugRows, full: true });
  ok(m3.n === raw.n, `错位行以 full 方式替换了整段：n=${m3.n}`);
}

// ------------------- 三、前端守门人不能误伤真数据（逐行过一遍全量分片）
if (fs.existsSync(INC)) {
  const files = fs.readdirSync(INC).filter((f) => f.endsWith('.bin')).sort();
  let rows = 0, drop = 0, sample = '';
  for (const f of files) {
    const buf = ab(fs.readFileSync(path.join(INC, f)));
    for (const e of walk(buf).entries) {
      const got = stkPatchRows(buf, e.sym);
      if (!got) continue;
      let cur = 0;
      for (const r of got.rows) {
        rows++;
        if (FE.stkRowOk(r, cur)) { cur = r[0]; continue; }
        drop++;
        if (!sample) sample = `${f}/${e.sym}/${r[0]}`;
      }
    }
  }
  ok(drop === 0, `page.js 的 stkRowOk 误伤 ${drop} 行正常数据（首例 ${sample}）`);
  console.log(`守门人：${rows} 行里丢弃 ${drop} 行`);
}

// ---------------------------------------------------------------- 收尾
if (fail) {
  console.error(`\nFAIL  ${fail} 项不过：`);
  for (const m of bad.slice(0, 20)) console.error('  - ' + m);
  process.exit(1);
}
console.log(`PASS  ${pass} 项断言全部通过`);
