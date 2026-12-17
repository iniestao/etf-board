"""因子图可视化：factor_graph.jsonl → factor_graph.html（离线单文件，可交互）
用法：python3 factor_lab/graph/build_graph_html.py
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np

HERE = Path(__file__).parent
SRC = HERE / 'factor_graph.jsonl'
OUT = HERE / 'factor_graph.html'


def layout(rows):
    """networkx 力导向（k=0.8 控制排斥半径），再把坐标铺满 1500x900 画布。"""
    import networkx as nx

    ids = [r['id'] for r in rows]
    idx = {k: i for i, k in enumerate(ids)}
    G = nx.Graph()
    G.add_nodes_from(ids)
    for r in rows:
        for p in r.get('parents', []):
            G.add_edge(p, r['id'])
    pos = nx.spring_layout(G, k=0.8, iterations=400, seed=7)
    xy = np.array([pos[i] for i in ids], dtype=float)
    xy = (xy - xy.min(0)) / (xy.max(0) - xy.min(0)) * np.array([1500., 900.]) + np.array([50., 50.])
    edges = []
    for r in rows:
        for p in r.get('parents', []):
            edges.append((idx[p], idx[r['id']], r.get('edge_type', 'family')))
    return xy, edges


DATA_ROOT = {'ROOT_DATA_PCF': '数据·PCF 持仓', 'ROOT_DATA_SHARES': '数据·份额',
             'ROOT_DATA_PREM': '数据·折溢价', 'ROOT_DATA_LIMIT': '数据·涨跌停',
             'ROOT_DATA_PAIR': '数据·同指数价差', 'ROOT_STATE': '状态·市场时序',
             'ROOT_ALPHA101': 'Alpha101 假设', 'ROOT_INTRADAY': '数据·日内时点'}


def short_label(r):
    if r['kind'] != 'root':
        return r['id']
    if r['id'] in DATA_ROOT:
        return DATA_ROOT[r['id']]
    if r['id'].startswith('ROOT_FAM_'):
        nm = (r.get('notes') or r['id']).replace(' 家族根', '')
        return nm
    return r['id']


def main():
    rows = [json.loads(l) for l in open(SRC, encoding='utf-8')]
    pos, edges = layout(rows)
    slim = []
    for i, r in enumerate(rows):
        m = r.get('metrics', {}) or {}
        a = r.get('admission', {}) or {}
        slim.append({
            'id': r['id'], 'kind': r['kind'], 'family': r.get('family', ''),
            'desc': r.get('desc', ''), 'parents': r.get('parents', []),
            'edge': r.get('edge_type', ''), 'status': r['status'],
            'notes': r.get('notes', ''),
            'label': short_label(r),
            'out': m.get('out'), 'in': m.get('in'),
            'ic_in': m.get('ic_in'), 't_ic_in': m.get('t_ic_in'),
            'ic_out': m.get('ic_out'), 't_ic_out': m.get('t_ic_out'),
            'reasons': a.get('reasons', ''), 't_out': a.get('t_out'),
            'net_out': a.get('net_out'), 'be_bp': a.get('be_bp'),
            'maxcorr': a.get('maxcorr'), 'mono': a.get('mono'),
            'x': round(float(pos[i, 0]), 1), 'y': round(float(pos[i, 1]), 1),
        })
    data = json.dumps(slim, ensure_ascii=False)
    ejson = json.dumps([list(e) for e in edges])
    html = TEMPLATE.replace('__DATA__', data).replace('__EDGES__', ejson)
    OUT.write_text(html, encoding='utf-8')
    print('wrote', OUT, len(html) // 1024, 'KB')


TEMPLATE = r'''<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>因子图 · AlphaPROBE（251 节点）</title>
<style>
  :root{--ink:#16232e;--muted:#5b6b78;--line:#dfe6ec;--bg:#f4f7fa;--paper:#fff;
        --navy:#16283c;--blue:#245b8f;--amber:#b9770e;--purple:#6c3483;--teal:#1f7a8c;--gray:#9fb0bd;}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.6 -apple-system,"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif}
  header{background:linear-gradient(135deg,#15263a 0%,#1f4260 60%,#2a5d7c 100%);color:#fff;padding:22px 26px 18px}
  header h1{margin:0 0 4px;font-size:22px;letter-spacing:.02em}
  header .sub{font-size:13px;opacity:.82}
  .kpis{display:flex;gap:14px;flex-wrap:wrap;margin-top:12px}
  .kpi{background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.16);border-radius:8px;padding:8px 14px;font-size:12px}
  .kpi b{font-size:17px;margin-right:4px}
  .bar{display:flex;gap:14px;align-items:center;flex-wrap:wrap;padding:10px 26px;background:#fff;border-bottom:1px solid var(--line)}
  .bar input[type=text]{padding:6px 10px;border:1px solid var(--line);border-radius:6px;width:240px;font-size:13px}
  .bar label{font-size:13px;color:#33495a;display:flex;align-items:center;gap:5px;cursor:pointer}
  .hint{margin-left:auto;font-size:12px;color:var(--muted)}
  .main{display:flex;height:calc(100vh - 178px);min-height:560px}
  .stage{flex:1;position:relative;background:radial-gradient(circle at 50% 45%,#fbfdff 0%,#eef4f8 100%);overflow:hidden}
  svg{width:100%;height:100%;display:block;cursor:grab}
  svg.dragging{cursor:grabbing}
  .legend{position:absolute;left:16px;top:14px;background:rgba(255,255,255,.93);border:1px solid var(--line);border-radius:10px;padding:10px 14px;font-size:12px;line-height:1.9;box-shadow:0 2px 8px rgba(16,38,56,.06)}
  .dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px;vertical-align:1px}
  .line{display:inline-block;width:22px;height:0;border-top:1px solid #9fb0bd;margin-right:6px;vertical-align:4px}
  aside{width:330px;background:#fff;border-left:1px solid var(--line);padding:16px 18px;overflow:auto}
  aside h3{margin:0 0 8px;font-size:15px;color:var(--navy)}
  .tag{display:inline-block;padding:1px 8px;border-radius:999px;font-size:11.5px;font-weight:600;margin-right:6px}
  .swatch-watch{background:#fdf3df;color:var(--amber)} .swatch-probation{background:#e8f1fa;color:var(--blue)}
  .swatch-pool{background:#f3eaf7;color:var(--purple)} .swatch-rejected{background:#edf1f4;color:#52616d}
  .swatch-root{background:#16283c;color:#fff}
  .kv{display:grid;grid-template-columns:auto 1fr;gap:3px 10px;font-size:12.5px;margin:6px 0}
  .kv span:nth-child(odd){color:var(--muted)}
  .note{font-size:12px;color:var(--muted);margin-top:10px}
  .plist{list-style:none;margin:0;padding:0}
  .plist li{padding:6px 8px;border:1px solid var(--line);border-radius:8px;margin:6px 0;cursor:pointer;font-size:12.5px}
  .plist li:hover{background:#f2f7fb}
  .plist b{font-size:13px}
  .mini{font-size:12px;color:var(--muted)}
  .hidden{display:none}
  @media(max-width:900px){.main{flex-direction:column;height:auto}.stage{height:70vh}aside{width:auto;border-left:none;border-top:1px solid var(--line)}}
</style>
</head>
<body>
<header>
  <h1>因子图 · AlphaPROBE</h1>
  <div class="sub">ETF 指数面板（468 条指数，5 日持有）· 建图 2026-12-14 · 来源 <code>factor_lab/graph/factor_graph.jsonl</code></div>
  <div class="kpis">
    <div class="kpi"><b>251</b>节点</div>
    <div class="kpi"><b>213</b>因子</div>
    <div class="kpi"><b>19</b>根（数据/家族）</div>
    <div class="kpi"><b>225</b>rejected</div>
    <div class="kpi"><b>2</b>watch</div>
    <div class="kpi"><b>3</b>probation</div>
    <div class="kpi"><b>2</b>pool</div>
  </div>
</header>
<div class="bar">
  <input type="text" id="q" placeholder="搜索：因子名 / 描述 / 家族（如 ILLIQ、动量）">
  <label><input type="checkbox" id="onlyKey"> 只看非 rejected</label>
  <label><input type="checkbox" id="allLabels"> 显示全部标签</label>
  <span class="hint">滚轮缩放 · 拖动平移 · 点击节点看明细</span>
</div>
<div class="main">
  <div class="stage">
    <svg id="svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid meet">
      <g id="vp">
        <g id="edges"></g>
        <g id="nodes"></g>
        <g id="labels"></g>
      </g>
    </svg>
    <div class="legend">
      <div><span class="dot" style="background:#b9770e"></span>watch（2）</div>
      <div><span class="dot" style="background:#245b8f"></span>probation（3）</div>
      <div><span class="dot" style="background:#6c3483"></span>pool（2）</div>
      <div><span class="dot" style="background:#9fb0bd"></span>rejected（225）</div>
      <div><span class="dot" style="background:#16283c;width:13px;height:13px"></span>root（19）</div>
      <div style="margin-top:4px"><span class="line"></span>family</div>
      <div><span class="line" style="border-top-style:dashed"></span>window / evidence</div>
    </div>
  </div>
  <aside id="side">
    <h3>重点节点</h3>
    <ul class="plist" id="plist"></ul>
    <div class="note">数据来自 <code>factor_graph.jsonl</code>（251 节点 / 232 边）。点节点看：状态、入样/样本外指标、准入原因。</div>
    <div id="detail"></div>
  </aside>
</div>
<script>
const DATA = __DATA__;
const EDGES = __EDGES__;
const byId = Object.fromEntries(DATA.map(d => [d.id, d]));
const ST = {watch:'#b9770e', probation:'#245b8f', pool:'#6c3483', rejected:'#9fb0bd', root:'#16283c'};
const svg = document.getElementById('svg'), vp = document.getElementById('vp');
const gE = document.getElementById('edges'), gN = document.getElementById('nodes'), gL = document.getElementById('labels');
const NS = 'http://www.w3.org/2000/svg';
const isKey = d => d.status !== 'rejected';
const labelOf = d => { const t = d.label || d.id; return t.length > 16 ? t.slice(0, 15) + '…' : t; };

EDGES.forEach(([i, j, t]) => {
  const a = DATA[i], b = DATA[j];
  const l = document.createElementNS(NS, 'line');
  l.setAttribute('x1', a.x); l.setAttribute('y1', a.y);
  l.setAttribute('x2', b.x); l.setAttribute('y2', b.y);
  l.setAttribute('stroke', t === 'family' ? '#c5d0da' : '#b9c4cd');
  l.setAttribute('stroke-width', t === 'family' ? 1 : 1.1);
  if (t !== 'family') l.setAttribute('stroke-dasharray', '3 3');
  l.setAttribute('opacity', .55);
  l.dataset.p = a.id; l.dataset.c = b.id;
  gE.appendChild(l);
});

const nodes = {}, labels = {};
DATA.forEach(d => {
  const g = document.createElementNS(NS, 'g');
  g.dataset.id = d.id; g.style.cursor = 'pointer';
  let el;
  if (d.kind === 'hypothesis') {
    el = document.createElementNS(NS, 'rect');
    const s = d.status === 'rejected' ? 7 : 10;
    el.setAttribute('x', d.x - s); el.setAttribute('y', d.y - s);
    el.setAttribute('width', 2 * s); el.setAttribute('height', 2 * s);
    el.setAttribute('transform', `rotate(45 ${d.x} ${d.y})`);
  } else {
    el = document.createElementNS(NS, 'circle');
    el.setAttribute('cx', d.x); el.setAttribute('cy', d.y);
    el.setAttribute('r', d.kind === 'root' ? 13 : (d.status === 'rejected' ? 5 : 8));
  }
  el.setAttribute('fill', ST[d.status] || '#999');
  el.setAttribute('fill-opacity', d.status === 'rejected' ? .55 : 1);
  el.setAttribute('stroke', d.status === 'rejected' ? 'none' : '#fff');
  el.setAttribute('stroke-width', 1.5);
  g.appendChild(el);
  const t = document.createElementNS(NS, 'title');
  t.textContent = `${d.id} · ${d.status}`;
  g.appendChild(t);
  g.addEventListener('click', ev => { ev.stopPropagation(); select(d.id); });
  gN.appendChild(g);
  nodes[d.id] = g;
  if (d.kind !== 'hypothesis') {
    const tx = document.createElementNS(NS, 'text');
    if (d.kind === 'root') {
      tx.setAttribute('x', d.x); tx.setAttribute('y', d.y + 25);
      tx.setAttribute('text-anchor', 'middle');
    } else {
      tx.setAttribute('x', d.x + 9); tx.setAttribute('y', d.y + 3.5);
    }
    tx.setAttribute('style', 'paint-order:stroke;stroke:#f7fafc;stroke-width:3px;stroke-linejoin:round');
    tx.setAttribute('font-size', d.kind === 'root' ? 11.5 : (isKey(d) ? 11 : 8.5));
    tx.setAttribute('fill', d.kind === 'root' ? '#0f2233' : (isKey(d) ? '#1c3345' : '#71808d'));
    tx.setAttribute('font-weight', (d.kind === 'root' || isKey(d)) ? 600 : 400);
    tx.setAttribute('pointer-events', 'none');
    tx.textContent = labelOf(d);
    gL.appendChild(tx);
    labels[d.id] = tx;
  }
});

function refreshLabels() {
  const keyOnly = document.getElementById('onlyKey').checked;
  const all = document.getElementById('allLabels').checked;
  DATA.forEach(d => {
    const tx = labels[d.id]; if (!tx) return;
    const vis = all || d.kind === 'root' || isKey(d);
    tx.style.display = vis ? '' : 'none';
    tx.style.opacity = (keyOnly && d.status === 'rejected') ? 0 : 1;
  });
}

function applyFilter() {
  const q = document.getElementById('q').value.trim().toLowerCase();
  const keyOnly = document.getElementById('onlyKey').checked;
  DATA.forEach(d => {
    const hit = !q || d.id.toLowerCase().includes(q) || (d.desc || '').toLowerCase().includes(q)
      || (d.family || '').toLowerCase().includes(q);
    const show = hit && (!keyOnly || d.status !== 'rejected');
    nodes[d.id].style.display = show ? '' : 'none';
    nodes[d.id].style.opacity = hit ? 1 : .15;
  });
  document.querySelectorAll('#edges line').forEach(l => {
    const a = byId[l.dataset.p], b = byId[l.dataset.c];
    const qok = !q || a.id.toLowerCase().includes(q) || b.id.toLowerCase().includes(q)
      || (a.desc || '').toLowerCase().includes(q) || (b.desc || '').toLowerCase().includes(q);
    const kk = !keyOnly || (a.status !== 'rejected' && b.status !== 'rejected');
    l.style.display = (qok && kk) ? '' : 'none';
  });
  refreshLabels();
}

function pct(x){ return (x == null || isNaN(x)) ? '—' : (x * 100).toFixed(2) + '%'; }
function num(x){ return (x == null || isNaN(x)) ? '—' : (+x).toFixed(2); }

function select(id) {
  const d = byId[id];
  const rows = [];
  rows.push(`<div style="margin-top:14px;padding-top:12px;border-top:1px solid #dfe6ec">`);
  rows.push(`<h3>${d.id}</h3>`);
  rows.push(`<div><span class="tag swatch-${d.status}">${d.status}</span><span class="mini">${d.kind}${d.family ? ' · ' + d.family : ''}</span></div>`);
  if (d.desc) rows.push(`<p style="font-size:13px;margin:8px 0">${d.desc}</p>`);
  if (d.notes) rows.push(`<div class="note" style="color:#33495a">${d.notes}</div>`);
  if (d.out || d.in) {
    rows.push(`<div class="kv" style="margin-top:8px">
      <span>out 净 / t</span><span>${d.out ? pct(d.out.net_ann) + ' / ' + num(d.out.t_net) : '—'}</span>
      <span>out 毛 / 换手</span><span>${d.out ? pct(d.out.gross_ann) + ' / ' + num(d.out.to) + '×' : '—'}</span>
      <span>out BE / MDD</span><span>${d.out ? num(d.out.be_bp) + 'bp / ' + pct(d.out.mdd) : '—'}</span>
      <span>in 净 / t</span><span>${d.in ? pct(d.in.net_ann) + ' / ' + num(d.in.t_net) : '—'}</span>
      <span>IC in / out</span><span>${num(d.ic_in)} / ${num(d.ic_out)}（t ${num(d.t_ic_in)} / ${num(d.t_ic_out)}）</span>
    </div>`);
  }
  if (d.reasons) rows.push(`<div class="note">准入原因：${d.reasons}</div>`);
  if (d.parents.length) rows.push(`<div class="note">父节点：${d.parents.join('、')}</div>`);
  rows.push(`</div>`);
  document.getElementById('detail').innerHTML = rows.join('');
  DATA.forEach(x => {
    const g = nodes[x.id]; if (!g) return;
    const el = g.firstChild;
    el.setAttribute('stroke', x.id === id ? '#e74c3c' : (x.status === 'rejected' ? 'none' : '#fff'));
    el.setAttribute('stroke-width', x.id === id ? 2.5 : 1.5);
  });
}

// 重点节点列表
const plist = document.getElementById('plist');
DATA.filter(d => d.status !== 'rejected' && d.status !== 'root').sort((a,b) => a.status.localeCompare(b.status)).forEach(d => {
  const li = document.createElement('li');
  li.innerHTML = `<b>${d.id}</b> <span class="tag swatch-${d.status}">${d.status}</span><div class="mini">${(d.desc || d.notes || '').slice(0, 60)}</div>`;
  li.onclick = () => { select(d.id); if (d.kind === 'hypothesis') zoomTo(d.x, d.y); };
  plist.appendChild(li);
});

// 缩放 / 平移
let vb = {x:0, y:0, w:1600, h:1000}, drag = null;
function setVB(){ svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`); }
svg.addEventListener('wheel', e => {
  e.preventDefault();
  const rect = svg.getBoundingClientRect();
  const mx = vb.x + (e.clientX - rect.left) / rect.width * vb.w;
  const my = vb.y + (e.clientY - rect.top) / rect.height * vb.h;
  const s = e.deltaY > 0 ? 1.12 : 1/1.12;
  const nw = Math.min(4000, Math.max(200, vb.w * s)), nh = nw * (rect.height / rect.width);
  vb.x = mx - (mx - vb.x) * (nw / vb.w); vb.y = my - (my - vb.y) * (nh / vb.h);
  vb.w = nw; vb.h = nh; setVB();
}, {passive:false});
svg.addEventListener('mousedown', e => { drag = {x:e.clientX, y:e.clientY, vb:{...vb}}; svg.classList.add('dragging'); });
window.addEventListener('mousemove', e => {
  if (!drag) return;
  const rect = svg.getBoundingClientRect();
  const dx = (e.clientX - drag.x) / rect.width * drag.vb.w;
  const dy = (e.clientY - drag.y) / rect.height * drag.vb.h;
  vb.x = drag.vb.x - dx; vb.y = drag.vb.y - dy; setVB();
});
window.addEventListener('mouseup', () => { drag = null; svg.classList.remove('dragging'); });
function zoomTo(x, y) { vb = {x:x - 400, y:y - 250, w:800, h:500}; setVB(); }

document.getElementById('q').addEventListener('input', applyFilter);
document.getElementById('onlyKey').addEventListener('change', applyFilter);
document.getElementById('allLabels').addEventListener('change', refreshLabels);
refreshLabels();
</script>
</body>
</html>
'''


if __name__ == '__main__':
    main()
