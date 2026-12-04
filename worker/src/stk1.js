/**
 * STK1 增量分片的读取
 * =====================
 * 单独拆一个文件出来只为一件事：能被测试直接 import 跑（见 tools/test_stk1.mjs）。
 * 这段代码 2026-12-03 出过一次线上事故——按错的布局取字节，前端把
 * 「日期 1068-98-15、纵轴 -0.200~32.21」的图画了出来，查了两轮才定位到
 * 这里，所以格式约定必须写死在一个地方，并且有一份不需要起 Worker
 * 就能跑的用例盯着它。
 *
 * 一条记录的布局（由 alpha/compute_stk.py 的 read_shard 定义）：
 *
 *     sym(8 字节, \0 补齐) | n(4 字节 LE) | dates(n × int32 LE) | values(n × 17 float32 LE)
 *
 * 注意 values 是**行主序**：先一整根（17 列），再下一根；而 dates 是独立
 * 的一段，整段排在 values 前面。所以第 i 根的日期在 off+4i，第 c 列在
 * off+4n+4(17i+c)。
 *
 * 为什么容易写错：一条记录的总长是 12 + n×72，而「每根 72 字节 = 4 字节
 * 日期 + 17×4 字节数值」的错位理解算出来也是 12 + n×72。偏移算术完全
 * 一致，只有真去取数才会错——错法是第 0 根的日期碰巧还对，数值整行
 * 错位一格（close 拿到 low、ma20 拿到 adj_ratio=1.0），第 2 根起日期
 * 干脆是某个 float 的位模式（1068981565 → 图例显示 1068-98-15）。
 */

/** 在 STK1 分片里找某只：一遍扫出各条的偏移（几百条），再二分 sym */
export function stkEntries(buf, sym) {
  /* 分片的 sym 字段只有 8 字节，而 ix_hstech（恒生科技）有 9 个字符，
     落盘时被 ljust(8)[:8] 截成 ix_hstec。前端一直拿 9 字符的名字来查，
     这只指数就永远读不到增量——2026-12-03 补指数时才发现。
     落盘名是唯一的，这里做一次映射；基线文件名不截断，不受影响。 */
  if (sym === 'ix_hstech') sym = 'ix_hstec';
  const dv = new DataView(buf);
  if (buf.byteLength < 8 || dv.getUint32(0, false) !== 0x53544b31) return null;   // 'STK1'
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

/** 某只的全部增量行，每行 [日期, 17 列]；找不到返回 null */
export function stkPatchRows(buf, sym) {
  const hit = stkEntries(buf, sym);
  if (!hit) return null;
  const n = hit.n, dbase = hit.off, vbase = hit.off + n * 4;
  if (n < 0 || vbase + n * 17 * 4 > buf.byteLength) return null;   // 截断的分片直接不认
  const rows = [];
  for (let i = 0; i < n; i++) {
    const row = [hit.dv.getInt32(dbase + i * 4, true)];
    for (let c = 0; c < 17; c++) row.push(hit.dv.getFloat32(vbase + (i * 17 + c) * 4, true));
    rows.push(row);
  }
  return { n, rows };
}
