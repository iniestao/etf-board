#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""自编微盘 400 指数 · 日 K 线报告 → /workspace/自编微盘指数_日K线.html

输入：wp_timing/wp_kline_v2.csv（build_kline_v2.py 产出）、panel_v2_full.csv（万得微盘 + v2 面板）
输出：单文件 HTML（内嵌 echarts 5.4.3）
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).parent
OUT = Path('/workspace/自编微盘指数_日K线.html')
ECHARTS = HERE / 'echarts.min.js'
K_UP, K_DN = 0.13, 0.22          # 影线校准（对齐国证 2000 的上下影中位）


def rnd(x, n=1):
    return [None if (v is None or not np.isfinite(v)) else round(float(v), n) for v in x]


def main():
    d = pd.read_csv(HERE / 'wp_kline_v2.csv', parse_dates=['date']).set_index('date')
    p = pd.read_csv(HERE / 'panel_v2_full.csv', parse_dates=['date']).set_index('date')
    d = d.dropna(subset=['open', 'high', 'low', 'close'])
    n = len(d)

    r = d.ret.dropna()
    cum = (1 + r).prod() - 1
    ann = (1 + r).prod() ** (244 / len(r)) - 1
    vol = r.std() * np.sqrt(244)
    sharpe = r.mean() / r.std() * np.sqrt(244)
    lvl = (1 + r).cumprod()
    ddp = lvl / lvl.cummax() - 1
    trough = ddp.idxmin()
    peak = lvl[:trough].idxmax()
    w = p['ret'].reindex(d.index).dropna()
    wcum = (1 + w).prod() - 1
    wann = (1 + w).prod() ** (244 / len(w)) - 1
    corr = r.corr(w)
    te = (r - w).std() * np.sqrt(244)

    # 校准影线
    mx = d[['open', 'close']].max(axis=1)
    mn = d[['open', 'close']].min(axis=1)
    hc = mx + K_UP * (d.high - mx)
    lc = mn - K_DN * (mn - d.low)
    d['amp_cal'] = (hc - lc) / d.close.shift(1)

    # ---------- 年度表 ----------
    def ydd(s):
        c = (1 + s.fillna(0)).cumprod()
        return (c / c.cummax() - 1).min()

    g = d.groupby(d.index.year).agg(ret=('ret', lambda s: (1 + s).prod() - 1),
                                    amp=('amp', 'median'), amp_cal=('amp_cal', 'median'),
                                    close=('close', 'last'))
    g['ydd'] = d.groupby(d.index.year).ret.apply(ydd)
    ww = p['ret'].reindex(d.index).dropna()      # 只取到 K 线止点，和自编对齐
    g['wind'] = ww.groupby(ww.index.year).apply(lambda s: (1 + s).prod() - 1)
    rows = []
    for y in g.index:
        if y == 2016:
            continue
        gg = g.loc[y]
        diff = (gg.ret - gg.wind) * 100
        cls = 'ok' if diff >= 0 else 'bad'
        rows.append(
            f'<tr><td><b>{y}</b></td><td>{gg.ret*100:.1f}%</td><td>{gg.wind*100:.1f}%</td>'
            f'<td class="{cls}">{diff:+.1f}pp</td><td>{gg.amp_cal*100:.1f}%</td>'
            f'<td>{gg.ydd*100:.1f}%</td><td>{gg.close:,.0f}</td></tr>')
    rows.append(
        f'<tr class="hl"><td><b>全期</b></td><td><b>{cum*100:.0f}%</b>（年化 {ann*100:.1f}%）</td>'
        f'<td>{wcum*100:.0f}%</td><td class="ok">+{(cum-wcum)*100:.0f}pp</td>'
        f'<td>{d.amp_cal.median()*100:.1f}%</td><td>{ddp.min()*100:.1f}%</td>'
        f'<td>{d.close.iloc[-1]:,.0f}</td></tr>')
    TABLE = '\n'.join(rows)

    # ---------- 极端日 ----------
    up5 = d.ret.nlargest(5)
    dn5 = d.ret.nsmallest(5)
    ext = []
    for i in range(5):
        ext.append(f'<tr><td>{up5.index[i].date()}</td><td class="ok">+{up5.iloc[i]*100:.1f}%</td>'
                   f'<td>{dn5.index[i].date()}</td><td class="bad">{dn5.iloc[i]*100:.1f}%</td></tr>')
    EXT = '\n'.join(ext)

    # ---------- 数据 ----------
    dates = d.index.strftime('%Y-%m-%d').tolist()
    prev = d.close.shift(1)
    pn = (d.close / d.close.iloc[0] * 100)
    wn = (p['close'].reindex(d.index) / p['close'].reindex(d.index).iloc[0] * 100)
    D = {
        'dates': dates,
        'o': rnd(d.open), 'c': rnd(d.close),
        'hc': rnd(hc), 'lc': rnd(lc), 'hr': rnd(d.high), 'lr': rnd(d.low),
        'ma5': rnd(d.ma5), 'ma15': rnd(d.ma15), 'ma60': rnd(d.ma60),
        'ret': rnd(d.ret, 5), 'amt': rnd(d.amount / 1e8),
        'pn': rnd(pn), 'wn': rnd(wn),
        'zoom': {'1': n - 243, '3': n - 728, '5': n - 1215, 'all': 0},
    }
    DATA = json.dumps(D, ensure_ascii=False, separators=(',', ':'))

    kpi = f'''
    <div class="kpi"><b>{cum*100:.0f}%</b><span>区间累计（2016-12-27 → 2026-12-25）</span><em>年化 {ann*100:.1f}% · 末值 {d.close.iloc[-1]:,.0f}</em></div>
    <div class="kpi"><b>{ddp.min()*100:.1f}%</b><span>最大回撤</span><em>{peak.date()} → {trough.date()}</em></div>
    <div class="kpi"><b>{sharpe:.2f}</b><span>夏普（rf=0）</span><em>波动 {vol*100:.1f}% / 年</em></div>
    <div class="kpi"><b>{corr:.4f}</b><span>与万得微盘日收益相关</span><em>跟踪误差 {te*100:.1f}%/年 · 万得 {wcum*100:.0f}%（年化 {wann*100:.1f}%）</em></div>
    <div class="kpi"><b>{d.amp.median()*100:.1f}% → {d.amp_cal.median()*100:.1f}%</b><span>日均振幅：原始 → 校准</span><em>影线上界问题，见下</em></div>
    <div class="kpi"><b>400 / {p.mcap_med.median():.0f}亿</b><span>成分数 / 中位总市值</span><em>每日收盘再平衡等权</em></div>'''

    ECH = ECHARTS.read_text(encoding='utf-8')
    tpl = (HERE / 'kline_report_v2_tpl.html').read_text(encoding='utf-8')
    html = (tpl.replace('__ECHARTS__', ECH).replace('__DATA__', DATA)
               .replace('__KPI__', kpi).replace('__TABLE__', TABLE).replace('__EXT__', EXT))
    OUT.write_text(html, encoding='utf-8')
    print('saved', OUT, f'{len(html)/1024:.0f}KB')
    print(f'cum {cum*100:.1f}% ann {ann*100:.1f}% dd {ddp.min()*100:.1f}% sharpe {sharpe:.2f} corr {corr:.4f} te {te*100:.1f}%')


if __name__ == '__main__':
    main()
