#!/usr/bin/env python3
"""日报 JSON → 单文件 HTML（/report 页面的离线预览版）

用法：python3 build_report_html.py dist/report/2026-12-28.json [out.html]
"""
from __future__ import annotations

import html
import json
import sys
from pathlib import Path

CSS = """
:root{--bg:#f6f5f1;--card:#fff;--txt:#1b1f1c;--muted:#6c7069;--line:#e3e0d6;
--up:#c0392b;--down:#15735a;--accent:#1e3d2f;--gold:#b08d3f;}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--txt);
font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
font-size:15px;line-height:1.75;-webkit-font-smoothing:antialiased}
.page{max-width:880px;margin:0 auto;padding:36px 26px 60px}
header{border-bottom:2px solid var(--txt);padding-bottom:16px;margin-bottom:24px}
.eyebrow{font-size:12px;letter-spacing:.18em;color:var(--muted);text-transform:uppercase}
h1{font-size:38px;margin:6px 0 4px;letter-spacing:.04em;font-weight:800}
.meta{color:var(--muted);font-size:13px}
.meta b{color:var(--txt)}
.brief{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--accent);
padding:18px 22px;margin-bottom:26px;border-radius:4px}
.brief .t{font-size:12px;letter-spacing:.16em;color:var(--accent);font-weight:700;margin-bottom:8px}
.brief ol{list-style:none;margin:0;padding:0;counter-reset:h}
.brief li{counter-increment:h;position:relative;padding:7px 0 7px 40px;font-size:16px;
border-bottom:1px dashed var(--line)}
.brief li:last-child{border-bottom:none}
.brief li::before{content:"0" counter(h);position:absolute;left:0;top:7px;font-size:12px;
font-weight:800;color:var(--gold);letter-spacing:.05em}
section{background:var(--card);border:1px solid var(--line);border-radius:4px;
padding:20px 24px;margin-bottom:16px;break-inside:avoid}
section h2{font-size:16px;margin:0 0 10px;letter-spacing:.06em;display:flex;align-items:center;gap:10px}
section h2::before{content:"";width:6px;height:6px;background:var(--gold);display:inline-block;
transform:rotate(45deg)}
section p{margin:0}
.num{font-variant-numeric:tabular-nums}
.up{color:var(--up)} .down{color:var(--down)} .flat{color:var(--muted)}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.chip{border:1px solid var(--line);border-radius:3px;padding:5px 10px;font-size:12.5px;
background:#fbfaf7;line-height:1.4}
.chip b{font-weight:600;margin-right:5px}
.chip span{font-variant-numeric:tabular-nums}
table{width:100%;border-collapse:collapse;font-size:13.5px;margin-top:12px}
th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600;font-size:12px;letter-spacing:.04em}
td.r,th.r{text-align:right;font-variant-numeric:tabular-nums}
.pill{display:inline-block;font-size:11.5px;padding:1px 8px;border-radius:10px;font-weight:600}
.ok{background:#e8f3ed;color:var(--down)} .no{background:#f6e9e7;color:var(--up)}
.wait{background:#f4efe2;color:#8a6d2f}
.statusbar{display:flex;align-items:baseline;gap:14px;flex-wrap:wrap;margin-bottom:4px}
.status{font-size:22px;font-weight:800;letter-spacing:.03em}
.big{font-size:30px;font-weight:800;letter-spacing:.02em}
.levels{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-top:14px}
.lv{border:1px solid var(--line);border-radius:3px;padding:9px 11px;background:#fbfaf7}
.lv em{display:block;font-style:normal;font-size:11.5px;color:var(--muted);letter-spacing:.04em}
.lv b{display:block;font-size:17px;margin-top:2px;font-variant-numeric:tabular-nums}
.lv i{display:block;font-style:normal;font-size:11.5px;color:var(--muted)}
.attn{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin-top:14px}
.ab{border:1px solid var(--line);border-radius:3px;background:#fbfaf7;padding:9px 12px}
.ab em{display:block;font-style:normal;font-size:11.5px;color:var(--muted);letter-spacing:.04em;margin-bottom:4px}
.ab>span{display:block;font-size:12.5px;line-height:1.75}
.ab b{font-weight:600}
.ab i{font-style:normal;color:var(--muted);font-size:11.5px;margin-left:3px}
.note{font-size:12px;color:var(--muted);line-height:1.6;margin-top:22px;border-top:1px solid var(--line);padding-top:12px}
.foot{text-align:center;color:var(--muted);font-size:11.5px;margin-top:26px}
@media print{
  body{background:#fff;font-size:13px}
  .page{max-width:none;padding:0 4mm}
  section,.brief{box-shadow:none;border-color:#ccc}
  h1{font-size:30px}
  .note{margin-top:12px}
}
@media (max-width:640px){.levels{grid-template-columns:repeat(2,1fr)}.attn{grid-template-columns:1fr}h1{font-size:30px}.page{padding:20px 14px 40px}}
"""


def esc(s):
    return html.escape(str(s))


def cls(v):
    return "up" if v > 0 else ("down" if v < 0 else "flat")


def sgn(v, nd=2, pct=True):
    s = f"{v:+.{nd}f}" + ("%" if pct else "")
    return f'<span class="{cls(v)} num">{esc(s)}</span>'


def render(j: dict) -> str:
    d = j["data"]
    m, s, e, h = d["market"], d["sectors"], d["etf"], d["microcap"]
    t = j.get("text") or {}
    date_s = j["date"]
    wd = j["weekday"]

    parts = []
    for x in m["indices"]:
        parts.append('<span class="chip"><b>%s</b>%s %s</span>' % (
            esc(x["name"]), f'{x["close"]:,.2f}', sgn(x["chg"], 2)))
    idx_chips = "".join(parts)

    secs = t.get("sections", {})

    # ---------------- 板块与情绪（并入短线复盘） ----------------
    rv = s.get("review")
    ph = ""
    if rv:
        pcls = "no" if (rv.get("score") or 0) < -1 else ("wait" if (rv.get("score") or 0) <= 2 else "ok")
        ph = f' <span class="pill {pcls}">{esc(rv["phase"])}</span>'
    senti_chips = []
    if rv:
        prem = rv.get("prem") or {}
        senti_chips += [
            ("情绪分", f'{rv["score"]:+d}'),
            ("涨停 / 炸板 / 跌停", f'{rv["n_zt"]} / {rv["n_zb"]} / {rv["n_dt"]}'),
            ("炸板率", f'{rv["zb_rate"]:.1f}%'),
            ("最高连板", f'{rv["max_lbc"]} 板'),
            ("封成比中位", f'{rv["med_fcr"]:.2f}（虚封 {rv["weak_rate"]:.0f}%）'),
            ("昨涨停溢价", f'{prem.get("mean", 0):+.2f}%'),
            ("红盘率 / 晋级率", f'{prem.get("red_rate", 0):.0f}% / {prem.get("advance_rate", 0):.0f}%'),
        ]
    senti_chip_html = "".join(
        f'<span class="chip"><b>{esc(a)}</b><span>{esc(b)}</span></span>' for a, b in senti_chips)

    extra_html = ""
    if rv:
        themes = rv.get("themes") or []
        th_html = "".join(
            f'<span><b>{esc(x["name"])}</b> {x["n"]} 家<i>最高 {x["maxlbc"]} 板</i></span>' for x in themes)
        top = s.get("top") or []
        bot = s.get("bottom") or []
        ind_html = (
            '<span><b>领涨</b> ' + "、".join(
                f'{esc(x["name"])} {sgn(x["pct"], 2)}' for x in top[:3]) + '</span>'
            + '<span><b>领跌</b> ' + "、".join(
                f'{esc(x["name"])} {sgn(x["pct"], 2)}' for x in bot[:3]) + '</span>')
        extra_html = (
            '<div class="attn">'
            f'<div class="ab"><em>题材主线（涨停家数）</em>{th_html}</div>'
            f'<div class="ab"><em>行业涨跌（新浪行业口径）</em>{ind_html}</div>'
            '</div>')

    # ---------------- ETF 与基金 ----------------
    b, pool, ev, v = e.get("breadth") or {}, e.get("pool") or {}, e.get("events") or {}, e.get("valuation") or {}
    chips = [
        ("权益 ETF", f'{e.get("n", 0)} 只'),
        ("涨 / 跌", f'{b.get("up", 0)} / {b.get("down", 0)}'),
        ("中位涨跌", f'{b.get("median", 0):+.2f}%'),
        ("权益成交", f'{e.get("equity_amount", 0)/1e8:.0f} 亿'),
    ]
    if pool:
        chips += [
            ("位置中位", f'{pool["median"]}'),
            ("低位 <20 / 高位 >80", f'{pool["low"]} / {pool["high"]}'),
            ("一年新高 / 新低", f'{pool["hi250"]} / {pool["lo250"]}'),
            ("放量 ≥1.3x", f'{pool["vr13"]} 只'),
        ]
    etf_chips = "".join(f'<span class="chip"><b>{esc(a)}</b><span>{esc(b_)}</span></span>' for a, b_ in chips)

    def rows_vol(items):
        out = []
        for x in items:
            out.append(f'<span><b>{esc(x["name"])}</b> {sgn(x["chg"], 2)} '
                       f'<i>{x["vr"]:.2f}x · {x["amount"]/1e8:.1f}亿</i></span>')
        return "".join(out)

    etf_blocks = []
    if pool:
        etf_blocks.append((
            f'位置诊断 · 代表池 {pool["n"]} 只（基线 {esc(pool["date"])}）',
            f'<span>中位位置 <b>{pool["median"]}</b>（0=新低）· 低位&lt;20 {pool["low"]} / 高位&gt;80 {pool["high"]}</span>'
            f'<span>一年新高 {pool["hi250"]} / 新低 {pool["lo250"]} ｜ 20日新高 {pool["hi20"]} / 新低 {pool["lo20"]}</span>'
            f'<span>站上MA20 {pool["ma20_above"]}（刚上 {pool["ma20_up"]} / 刚破 {pool["ma20_dn"]}）'
            f' · 连阳3+ {pool["streak_up"]} / 连阴3+ {pool["streak_dn"]}</span>'))
    if ev.get("volume"):
        etf_blocks.append(("今日异动 · 放量（成交 ÷ 20 日均额，≥1.3x，成交≥1亿）", rows_vol(ev["volume"])))
    if ev.get("hi20") or ev.get("lo250") or ev.get("ma20_dn"):
        hh = "、".join(f'<b>{esc(x["name"])}</b> {sgn(x["chg"], 2)}<i>{x.get("pos", 0):.0f}</i>'
                      for x in (ev.get("hi20") or [])[:4])
        ll = "、".join(f'<b>{esc(x["name"])}</b> {sgn(x["chg"], 2)}'
                      for x in (ev.get("lo250") or [])[:3])
        md = "、".join(f'<b>{esc(x["name"])}</b> {sgn(x["chg"], 2)}<i>{x["amount"]/1e8:.0f}亿</i>'
                      for x in (ev.get("ma20_dn") or [])[:3])
        etf_blocks.append(("今日异动 · 突破 / 破位（括号内为位置）",
                           f'<span><em style="display:inline;color:var(--muted);font-size:11px">20日新高</em> {hh}</span>'
                           f'<span><em style="display:inline;color:var(--muted);font-size:11px">一年新低</em> {ll}</span>'
                           f'<span><em style="display:inline;color:var(--muted);font-size:11px">刚跌破MA20</em> {md}</span>'))
    if v:
        lo = "、".join(f'<b>{esc(x["name"])}</b><i>{x["p5"]:.1f}%</i>' for x in (v.get("low") or [])[:4])
        hi = "、".join(f'<b>{esc(x["name"])}</b><i>{x["p5"]:.0f}%</i>' for x in (v.get("high") or [])[:4])
        etf_blocks.append((f'估值分位（关联指数 5 年 PE 分位，{esc(v.get("date", ""))}）',
                           f'<span><em style="display:inline;color:var(--muted);font-size:11px">低分位 {v.get("low_n", 0)} 只</em> {lo}</span>'
                           f'<span><em style="display:inline;color:var(--muted);font-size:11px">高分位 {v.get("high_n", 0)} 只</em> {hi}</span>'))
    etf_att_html = ""
    if etf_blocks:
        etf_att_html += '<div class="attn">' + "".join(
            f'<div class="ab"><em>{esc(t_)}</em>{b_}</div>' for t_, b_ in etf_blocks) + "</div>"

    g = e.get("groups") or {}
    group_html = ""
    if g.get("top") or g.get("bottom"):
        trs = []
        for x in (g.get("top") or [])[:5]:
            trs.append(f'<tr><td>{esc(x["name"])}</td><td class="r">{sgn(x["chg"], 2)}</td>'
                       f'<td class="r">{x["amt"]:.1f}</td><td class="r">{x["n"]}</td></tr>')
        for x in (g.get("bottom") or [])[:5]:
            trs.append(f'<tr><td>{esc(x["name"])}</td><td class="r">{sgn(x["chg"], 2)}</td>'
                       f'<td class="r">{x["amt"]:.1f}</td><td class="r">{x["n"]}</td></tr>')
        group_html = (
            '<table><tr><th>赛道（板块地图口径，同指数去重）</th><th class="r">成交额加权涨跌</th>'
            '<th class="r">成交(亿)</th><th class="r">只数</th></tr>' + "".join(trs) + '</table>')

    flow = e.get("flow") or {}

    def rows_flow(items):
        out = []
        for x in items:
            net = x.get("net") or 0
            n5 = x.get("net5")
            s5 = f'<i>5日 {n5:+.1f}</i>' if n5 is not None else ""
            out.append(f'<span><b>{esc(x["name"])}</b> <span class="{cls(net)} num">{net:+.1f}亿</span>{s5}</span>')
        return "".join(out)

    flow_html = ""
    if flow.get("in") or flow.get("out"):
        flow_html = (
            '<div class="attn">'
            f'<div class="ab"><em>份额净申购 · {esc(flow.get("date") or "T-1")}（T-1）</em>{rows_flow(flow.get("in") or [])}</div>'
            f'<div class="ab"><em>份额净赎回 · {esc(flow.get("date") or "T-1")}（T-1）</em>{rows_flow(flow.get("out") or [])}</div>'
            '</div>')

    # ---------------- 微盘择时 ----------------
    hf = h["conditions"]
    st = h["status"]
    st_cls = "up" if h["status_code"] == "long" else ("wait" if h["status_code"] == "locked_top" else "no")
    ov, fd, cf, cr = hf["oversold"], hf["funds"], hf["confirm"], hf["crisis"]
    rows = f"""
<tr><td><b>趋势锚</b>（MA15）</td>
<td>收 {h['index']['close']:,.0f}，MA15 {h['ma15']:,.0f}，低 {abs(h['dist_ma15']*100):.1f}%</td>
<td>收盘 &gt; MA15 才持有</td><td><span class="pill no">未站上</span></td></tr>
<tr><td><b>普通底部·超跌</b></td>
<td>dd60 {ov['dd60']*100:.1f}% · MA20 偏离 {ov['dev20']*100:.1f}% · RSI7 {ov['rsi7']:.1f}</td>
<td>dd60&lt;-10%、偏离&lt;-3%、RSI7≤45（10日记忆）</td>
<td><span class="pill {'ok' if ov['ok'] else 'no'}">{'满足' if ov['ok'] else '未满足'}</span></td></tr>
<tr><td><b>普通底部·资金</b></td>
<td>广度两日均 {fd['fb_2d']*100:.1f}% · 改善 {fd['fb_imp']*100:+.1f}% · 净流入率两日均 {fd['mnr_2d']*100:.1f}%</td>
<td>≥55% · ≥+5% · &gt;0</td>
<td><span class="pill {'ok' if fd['ok'] else 'no'}">{'满足' if fd['ok'] else '未满足'}</span></td></tr>
<tr><td><b>普通底部·价格确认</b></td>
<td>收盘 {h['index']['close']:,.0f}，前 {h['confirm_n']} 日高 {cf['level']:,.0f}（差 {cf['need']*100:+.1f}%）</td>
<td>收盘 &gt; 前 {h['confirm_n']} 日最高（{'小盘占优' if h['confirm_n']==3 else '大盘占优'}）</td>
<td><span class="pill {'ok' if cf['ok'] else 'no'}">{'满足' if cf['ok'] else '未满足'}</span></td></tr>
<tr><td><b>危机型底部</b></td>
<td>dd60 {ov['dd60']*100:.1f}% · 偏离 {ov['dev20']*100:.1f}% · 当日 {cr['ret']*100:+.2f}%</td>
<td>dd60≤-35%（约 {cr['dd_level']/1e4:.1f} 万）· 偏离≤-20%（约 {cr['dev_level']/1e4:.1f} 万）· 当日≥+5%</td>
<td><span class="pill {'ok' if cr['ok'] else 'no'}">{'满足' if cr['ok'] else '未满足'}</span></td></tr>
"""
    levels = f"""
<div class="levels">
  <div class="lv"><em>MA15 趋势线</em><b>{h['ma15']:,.0f}</b><i>现价下方 {abs(h['dist_ma15'])*100:.1f}%</i></div>
  <div class="lv"><em>底部确认位（前{h['confirm_n']}日高）</em><b>{cf['level']:,.0f}</b><i>还需 {cf['need']*100:+.1f}%</i></div>
  <div class="lv"><em>危机型参考位</em><b>{cr['dd_level']/1e4:.1f} 万</b><i>dd60/偏离双门槛约 42 万</i></div>
  <div class="lv"><em>顶部锁定</em><b>{esc(h['lock']['until'] or '—')}</b><i>锁定期满 {esc(h['lock']['reeval'] or '—')} 再评估（剩 {h['lock']['left']} 日）</i></div>
</div>"""

    return f"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>市场日报 · {esc(date_s)}</title><style>{CSS}</style></head>
<body><div class="page">
<header>
  <div class="eyebrow">ETF 看板 · 每日收盘</div>
  <h1>市场日报</h1>
  <div class="meta"><b>{esc(date_s)} 周{esc(wd)}</b> · 收盘后生成 {esc(j['generated_at'][11:16])} · 数据来自收盘快照</div>
</header>

<div class="brief">
  <div class="t">今日要点</div>
  <ol>{''.join(f'<li>{esc(x)}</li>' for x in t.get('headline', []))}</ol>
</div>

<section>
  <h2>大盘与风格</h2>
  <p>{esc(secs.get('market',''))}</p>
  <div class="chips">{idx_chips}</div>
</section>

<section>
  <h2>板块与情绪{ph}</h2>
  <p>{esc(secs.get('sectors',''))}</p>
  <div class="chips">{senti_chip_html}</div>
  {extra_html}
</section>

<section>
  <h2>ETF 与基金</h2>
  <p>{esc(secs.get('etf',''))}</p>
  <div class="chips">{etf_chips}</div>
  {etf_att_html}
  {group_html}
  {flow_html}
</section>

<section>
  <h2>微盘择时 <span class="pill {st_cls}">{esc(st)}</span></h2>
  <div class="statusbar">
    <span class="big num">{h['index']['close']:,.0f}</span>
    <span>{sgn(h['index']['ret']*100,2)}</span>
    <span class="meta">万得微盘股指数 8841431.WI · 自编 400 {sgn(h['eq_ret']*100,2)}</span>
  </div>
  <p>{esc(secs.get('microcap',''))}</p>
  <table>
    <tr><th style="width:21%">层级</th><th style="width:32%">当前</th><th style="width:33%">阈值</th><th>判定</th></tr>
    {rows}
  </table>
  {levels}
</section>

<div class="note">{esc(t.get('disclaimer',''))}</div>
<div class="foot">ETF 看板 · 市场日报 · 仅作复盘记录，不构成投资建议</div>
</div></body></html>
"""


def main():
    src = Path(sys.argv[1])
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else src.with_suffix(".html")
    j = json.loads(src.read_text())
    out.write_text(render(j))
    print("written", out)


if __name__ == "__main__":
    main()
