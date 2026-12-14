"""
因子图（AlphaPROBE 落地方案 第 1 步）
=====================================
把 8 轮因子研究的结论固化成一张有向无环图（DAG）：

  节点 = 因子 / 假设（含被证伪的方向）
  边   = 父 -> 子（family | window | mutation | gate | data_swap）
  指标 = 严格两段口径的净超额 t、换手、盈亏平衡成本

口径
----
- 质量主指标 **不是 IC/ICIR**，而是「扣双边成本 5bp 后的多头净超额 t」。
  日超额序列来自 wf_ex.parquet（top20% 多头 − 全池，5 日持有折算到日）。
- 两段：in = 2020-01-01 ~ 2023-12-31，out = 2024-01-01 ~ 2026-11-03。
  选种只能看 in，out 只用于事后检验（试点也是这样做的）。
- 盈亏平衡单边成本 be_bp = 毛年化超额 / (2 × 年化单边换手) × 1e4。

输出
----
  graph/factor_graph.jsonl   每行一个节点
  graph/summary.md           图的结构与统计
"""
from __future__ import annotations

import json
import math
import re
from collections import Counter
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).parent
GRAPH_DIR = HERE / 'graph'
GRAPH_FILE = GRAPH_DIR / 'factor_graph.jsonl'

COST = 0.0005        # 单边，同 evaluate.py
ANN = 244
IS_WIN = ('2020-01-01', '2023-12-31')
OOS_WIN = ('2024-01-01', '2026-11-03')
DATE_TAG = '2026-12-14'
UNIVERSE = 'etf_index_468'
HORIZON = 5


# ------------------------------------------------------------------ 指标
def block_stats(ex: pd.Series, to: float | None) -> dict:
    """一段日超额序列的统计。ex 已经折算成「日频等效超额」。"""
    s = pd.Series(ex).dropna()
    if len(s) < 60:
        return {}
    m, sd = float(s.mean()), float(s.std())
    gross = m * ANN
    cost_d = (to * 2 * COST / ANN) if to and np.isfinite(to) else 0.0
    net_d = s - cost_d
    t_gross = m / sd * math.sqrt(len(s)) if sd > 0 else np.nan
    t_net = float(net_d.mean() / net_d.std() * math.sqrt(len(net_d))) if net_d.std() > 0 else np.nan
    nav = (1 + net_d).cumprod()
    mdd = float((nav / nav.cummax() - 1).min())
    be = (gross / (2 * to) * 1e4) if to and to > 0 else np.nan
    return dict(net_ann=round(gross - to * 2 * COST, 4) if to else round(gross, 4),
                gross_ann=round(gross, 4),
                t_net=round(t_net, 2), t_gross=round(t_gross, 2),
                to=round(float(to), 2) if to else None,
                be_bp=round(float(be), 1) if np.isfinite(be) else None,
                mdd=round(mdd, 3), n=int(len(s)))


def factor_metrics() -> dict:
    """从 wf_ex + out_cross/out_alpha_cross 拼出每个因子的两段指标。"""
    w = pd.read_parquet(HERE / 'wf_ex.parquet')
    new = pd.read_csv(HERE / 'out_cross.csv')
    a101 = pd.read_csv(HERE / 'out_alpha_cross.csv')
    cross = pd.concat([new, a101], ignore_index=True).set_index('factor')

    out = {}
    for f in cross.index:
        to_in, to_out = cross.at[f, 'to_in'], cross.at[f, 'to_out']
        rec = dict(source=cross.at[f, 'family'], wf=bool(f in w.columns))
        if f in w.columns:
            rec['in'] = block_stats(w.loc[IS_WIN[0]:IS_WIN[1], f], to_in)
            rec['out'] = block_stats(w.loc[OOS_WIN[0]:OOS_WIN[1], f], to_out)
        # 无 wf 序列的 17 个因子：只有 out_cross 的汇总数，标注来源
        rec['ic_in'] = round(float(cross.at[f, 'ic_in']), 4)
        rec['t_ic_in'] = round(float(cross.at[f, 't_in']), 2)
        rec['ic_out'] = round(float(cross.at[f, 'ic_out']), 4)
        rec['t_ic_out'] = round(float(cross.at[f, 't_out']), 2)
        rec['net_cross_out'] = round(float(cross.at[f, 'net_out']), 4)
        rec['to_cross_out'] = round(float(to_out), 2)
        out[f] = rec
    return out, cross, w


# ------------------------------------------------------------------ 历史假设（P3–P8 结论）
ROOTS = [
    dict(id='ROOT_DATA_PCF', kind='root', note='PCF 持仓/成分股数据（第四轮）'),
    dict(id='ROOT_DATA_SHARES', kind='root', note='ETF 份额数据（第三轮）'),
    dict(id='ROOT_DATA_PREM', kind='root', note='折溢价/官方净值（第四轮）'),
    dict(id='ROOT_DATA_LIMIT', kind='root', note='涨跌停制度（第五轮）'),
    dict(id='ROOT_DATA_PAIR', kind='root', note='同指数 ETF 价差（第四轮）'),
    dict(id='ROOT_STATE', kind='root', note='市场级时序状态（第三/六/七轮）'),
    dict(id='ROOT_ALPHA101', kind='root', note='Alpha101 家族（第二轮）'),
    dict(id='ROOT_INTRADAY', kind='root', note='日内时点（第八轮）'),
]

# 被证伪 / 留用观察的方向。数字均来自 README 与 docs/ 原文。
HYPOTHESES = [
    dict(id='FAIL_TRACK_PCF', parents=['ROOT_DATA_PCF'], status='rejected',
         claim='PCF 成分跟踪偏离 TRACK 能预测收益',
         notes='IC −0.083（t −13）看着惊人，但按成交额分层 >2 亿后 t 只剩 −1.44：'
               '0.001 元报价精度对 1–3 元净值的 3–10bp 噪声。判定报价噪声。'),
    dict(id='FAIL_PCF_TIMING', parents=['ROOT_DATA_PCF'], status='rejected',
         claim='PCF 广度/集中度/溢价中位数做时序择时',
         notes='平均 BREADTH / CS_UP / CS_DISP / 溢价中位数预测未来收益，全部 t<1.7，否决。'),
    dict(id='FAIL_BREADTH_MOMENTUM', parents=['ROOT_DATA_PCF'], status='rejected',
         claim='ETF 广度 BREADTH / 成分动量 CS_MOM20 是独立因子',
         notes='与自身动量相关 +0.73 / +0.97，是动量马甲；另 CS_MOM20 期初权重修正后从 1.57% 归零。'),
    dict(id='FAIL_PAIR_SPREAD', parents=['ROOT_DATA_PAIR'], status='rejected',
         claim='同指数 ETF 价差回归（247 组）',
         notes='组内 rank IC −0.191（t −44）且流动性分层击不穿，但 Q0 超额 1 日 +6bp、'
               '之后 59 天只多 4bp——不累积，等于一个买卖价差的宽度。判定不可交易。'),
    dict(id='FAIL_1D_SIGNALS', parents=['ROOT_ALPHA101'], status='rejected',
         claim='1 日持有期短信号（a033/a049/a051/a009/a025/a034/a037/a056）',
         notes='1 日 IC 均值 +0.0051，31 个显著；但日换手 65–78%，毛年化 6–14%，'
               '成本 16–19%，净 −3% 到 −11%。盈亏平衡单边 1.9–4.1bp < 实际 3–7bp。'
               '不要再往这个方向投入。'),
    dict(id='FAIL_VOL20_IC', parents=['ROOT_ALPHA101'], status='rejected',
         claim='低波 VOL20（IC 0.0927，t 24.3，全表最高）可做组合',
         notes='十分位倒 U：D1 −1.17%、D7 +0.33%、D10 −0.02%。回测年化 −11.2%、'
               '夏普 −0.36、回撤 −85.6%。IC 是秩相关，组合吃两端——背离时先画十分位。'),
    dict(id='FAIL_LOWVOL_ETF', parents=['ROOT_DATA_PCF'], status='rejected',
         claim='个股低波/反转 alpha 按持仓权重聚合到 ETF',
         notes='ETF 组间差只剩个股 D1-D10 的 10%（AMT20）/72%（VOL20）；成交额 alpha 残留 10%，'
               '残留最好的恰是做组合会亏的两个因子。原因是市值加权把权重堆到大票（成交额分位 0.898）。'),
    dict(id='FAIL_ETF_CROSS_SECTION', parents=['ROOT_ALPHA101'], status='rejected',
         claim='ETF 横截面选股（257 个因子）',
         notes='131 只老 ETF 日收益相关中位 0.508、PC1 解释 53.3%，有效独立标的 ENB=3.4，'
               't 值被放大 √(131/3.4)≈6 倍。ETF 没有横截面自由度，必须去重到指数/分池。'),
    dict(id='FAIL_CROWDING', parents=['ROOT_STATE'], status='rejected',
         claim='小盘成交额占比做拥挤度预警',
         notes='2024-01 是 1.77% 全样本最高位，但条件收益反了：低拥挤 +0.71%、高拥挤 +1.05%（t 2.57）、'
               '相关 −0.065。8 年只有一例崩盘，撑不起规则。'),
    dict(id='FAIL_LIMIT20_ETF', parents=['ROOT_DATA_LIMIT'], status='rejected',
         claim='成分股涨停占比聚合到 ETF',
         notes='5 组未来 20 日超额不显著（t 0.37）且方向反了。个体涨停是反转、一批涨停是动量——'
               '聚合不是稀释，是改变信号性质。个股上 LIMIT20 单独有效（剔除涨停年化 +2.3pp）但跟低成交额冗余。'),
    dict(id='FAIL_VOL_TIMING', parents=['ROOT_STATE'], status='rejected',
         claim='波动率择时',
         notes='横截面选股与波动率择时都不成立；逐只 ETF 择时是假信号。'
               '只有「按资产簇看 200 日均线」成立（见 GATE_MA200）。'),
    dict(id='FAIL_VOL_GATE_GRID', parents=['ROOT_STATE'], status='rejected',
         claim='波动率状态门控横向选因子（27 组参数网格）',
         notes='波动率版 19/27 为正、8 组 t>2，但不看状态版 0/27 t>2；且只有中位切分稳定，'
               'q=0.3/0.7 在长窗口接近 0——是「极端 vs 常态」的差异，只能当权重微调项。'),
    dict(id='FAIL_INTRADAY_CHASE', parents=['ROOT_INTRADAY'], status='rejected',
         claim='日内冲高追涨（1% / 2% 门槛）',
         notes='冲高只是一天方向的放大器，成本门槛比想象高；相对强度最强的那个会反转。'
               '能落地的只有回避规则（P8）。'),
    dict(id='FAIL_PREM_1D', parents=['ROOT_DATA_PREM'], status='rejected',
         claim='折溢价 1 日回归',
         notes='5 日 IC −0.066（t −4.64）/ 94 期，但 1 日只有 t −2.41，回归要几天。'
               '慢信号，不能做 1 日。'),
    # 活着的/观察中的
    dict(id='SIGNAL_SH_CHG_YOY', parents=['ROOT_DATA_SHARES'], status='probation',
         claim='份额同比变动 SH_CHG_YOY',
         notes='IC −0.043、t −2.00、胜率 65%；与 184 个量价因子 IC 相关中位仅 0.047（唯一正交新信息）；'
               '但只有 29 个季度截面、中间组不单调，不能单独用。'
               '（第十轮同口径复核：季度独立 out t −0.25、净 −0.8%/年；见因子节点 SH_CHG_YOY，已 rejected）'),
    dict(id='SIGNAL_PREM_NAV', parents=['ROOT_DATA_PREM'], status='probation',
         claim='折溢价（官方净值口径）PREM_NAV',
         notes='5 日 IC −0.066 / t −4.64 / 94 期；1 日只有 t −2.41。口径关键：值用净值日价格、'
               '落点改到 PCF 发布日；按 T−1 一刀切会把当日涨跌算进溢价。'
               '（第十轮同口径复核：月频独立 out t 0.53、换手 16.7×/年、盈亏平衡 8.3bp<10bp；见 PREM_NAV，已 rejected）'),
    dict(id='SIGNAL_XB_PREM', parents=['ROOT_DATA_PREM'], status='probation',
         claim='跨境溢价持续性',
         notes='自相关 0.557（本市场 0.152）；P90 +2.60% vs 本市场 +0.23%，是 QDII 额度约束的制度性差异。'),
    dict(id='GATE_MA200', parents=['ROOT_STATE'], status='pool',
         claim='按资产簇看 200 日均线闸门（L2p）',
         notes='六簇代表 ETF 月末看净值 vs MA200：年化 7.40%、最大回撤 −8.74%、夏普 1.083、'
               'Calmar 0.85（B1 不择时 7.81% / −13.65% / 0.834 / 0.57）。横截面 257 因子和波动率择时都不成立，'
               '只有这一条活着。'),
    dict(id='SIGNAL_A060_WIDE5', parents=['ROOT_ALPHA101'], status='pool',
         claim='宽基池 + 5 日持有 + a060 / a032',
         notes='唯一同时满足 IC 稳定、换手可控、分池有效：a060 毛超额 5.4%，换手只有 1 日策略的 1/5；'
               '宽基池 IC 强度是全池 2.2 倍（67 只）。'),
]


# ------------------------------------------------------------------ 构图
def _family_root(code: str) -> str:
    return 'ROOT_FAM_' + re.sub(r'[^0-9A-Za-z]+', '_', code.split()[0])


def _stem(name: str) -> str:
    return re.sub(r'\d+', '#', name)


def build() -> pd.DataFrame:
    met, cross, w = factor_metrics()
    fams = cross.family.unique()

    nodes: list[dict] = []

    def add(**kw):
        base = dict(kind='factor', source='', family='', desc='', parents=[], edge_type='',
                    depth=1, created_at=DATE_TAG, universe=UNIVERSE, horizon=HORIZON,
                    status='rejected', uses=0, metrics={}, notes='')
        base.update(kw)
        nodes.append(base)

    # 1) 根节点
    for r in ROOTS:
        add(id=r['id'], kind='root', status='root', depth=0, edge_type='root',
            source=r['id'], notes=r['note'])
    for code in fams:
        add(id=_family_root(code), kind='root', source='family', family=code,
            status='root', depth=0, edge_type='root', notes=f'{code} 家族根')
    add(id='ROOT_FAM_ALPHA101', kind='root', source='family', family='Alpha101',
        status='root', depth=0, edge_type='root', notes='Alpha101 家族根')

    # 2) 因子节点（100 新因子 + 101 Alpha101）
    from factors import FACTORS
    for f in cross.index:
        fam = cross.at[f, 'family']
        m = met[f]
        wf = m['wf']
        src = 'new' if f in FACTORS else 'alpha101'
        family = fam if src == 'new' else 'Alpha101'
        desc = FACTORS[f]['desc'] if f in FACTORS else f'Alpha101 公式 {f}'
        root_id = _family_root(fam) if src == 'new' else 'ROOT_FAM_ALPHA101'
        rec_out = m.get('out') or {}
        rec_in = m.get('in') or {}
        # 初判（第 3 步 admission.py 会按 A/B 通道与硬条件重写）
        tn = rec_out.get('t_net', np.nan)
        nn = rec_out.get('net_ann', m['net_cross_out'])
        if wf and tn >= 1.5 and nn > 0:
            st = 'pool'
        elif (wf and tn >= 0.5 and nn > 0) or (not wf and m['net_cross_out'] > 0):
            st = 'probation'
        else:
            st = 'rejected'
        add(id=f, kind='factor', source=src, family=family, desc=desc,
            parents=[root_id], edge_type='family', depth=1, status=st,
            metrics=dict(**{k: v for k, v in m.items() if k not in ('source', 'wf')},
                         wf=wf),
            notes='' if wf else '无 wf 日序列（覆盖率过滤），指标来自 out_cross')

    # 3) 同模板窗口族：窗口短的 -> 窗口长的（window 边，仅 100 新因子）
    sub = cross.copy()
    sub['src'] = ['new' if f in FACTORS else 'a101' for f in sub.index]
    sub = sub[sub.src == 'new']
    sub['stem'] = sub.index.map(_stem)
    for stem, grp in sub.groupby('stem'):
        if len(grp) < 2:
            continue
        items = []
        for f in grp.index:
            d = int(re.search(r'(\d+)', f).group(1)) if re.search(r'(\d+)', f) else 0
            items.append((d, f))
        items.sort()
        for (d0, f0), (d1, f1) in zip(items, items[1:]):
            for n in nodes:
                if n['id'] == f1:
                    n['parents'] = [f0]
                    n['edge_type'] = 'window'
                    n['notes'] = (n['notes'] + f' 窗口变体：{f0} → {f1}').strip()

    # 4) 假设 / 结论节点
    for h in HYPOTHESES:
        add(id=h['id'], kind='hypothesis', source='README', status=h['status'],
            parents=h['parents'], edge_type='evidence', depth=1, uses=1,
            desc=h['claim'], notes=h['notes'], metrics={'reported': True})

    # 5) 正交数据叶子节点（orthogonal.py 产出：份额 / 折溢价）
    orth_file = GRAPH_DIR / 'orthogonal_nodes.json'
    if orth_file.exists():
        have = {n['id'] for n in nodes}
        for rec in json.loads(orth_file.read_text(encoding='utf-8')):
            if rec['id'] not in have:
                nodes.append(rec)

    G = pd.DataFrame(nodes)
    # depth 一致性：按 parents 迭代松弛（窗口链最长 4 层）
    for _ in range(6):
        dmap = dict(zip(G.id, G.depth))
        for i, row in G.iterrows():
            p = row.parents[0] if row.parents else None
            if p and p in dmap and row.kind != 'hypothesis':
                G.at[i, 'depth'] = int(dmap[p]) + 1
    return G


def save(G: pd.DataFrame):
    GRAPH_DIR.mkdir(exist_ok=True)
    with open(GRAPH_FILE, 'w', encoding='utf-8') as fo:
        for rec in G.to_dict(orient='records'):
            fo.write(json.dumps(rec, ensure_ascii=False, default=lambda x: None) + '\n')
    write_summary()
    return len(G)


def write_summary():
    """从当前 jsonl 重新生成 graph/summary.md（admission / gate 写回后也保持最新）。"""
    G = load()
    lines = ['# 因子图摘要', '',
             f'节点 {len(G)} 个；类型 {dict(Counter(G.kind))}；状态 {dict(Counter(G.status))}', '',
             '| 类型 | 数量 |', '|---|---|']
    for k, v in Counter(G.kind).items():
        lines.append(f'| {k} | {v} |')
    lines += ['', '| 状态 | 数量 |', '|---|---|']
    for k, v in Counter(G.status).items():
        lines.append(f'| {k} | {v} |')
    fac = G[G.kind == 'factor']
    watch = fac[fac.status.isin(['admitted', 'watch'])].sort_values('id')
    lines += ['', f'## watch / admitted 因子（{len(watch)}）', '',
              '| 因子 | 家族 | t_net_out | net_ann_out | be_bp | max|ρ| | 单调性 | 原因 |', '|---|---|---|---|---|---|---|---|']
    for _, r in watch.iterrows():
        o = r.metrics.get('out') or {}
        ad = r.get('admission') or {}
        lines.append(f"| {r.id} | {r.family} | {o.get('t_net', '—')} | {o.get('net_ann', '—')} | {o.get('be_bp', '—')} | {ad.get('maxcorr', '—')} | {ad.get('mono', '—')} | {ad.get('reasons', '')} |")
    gates = G[G.kind == 'gate']
    if len(gates):
        lines += ['', '## 状态门控（第 4 步）', '', '| gate | 规则 | out t(all/on/off) | in t(all/on/off) | 状态 |', '|---|---|---|---|---|']
        for _, r in gates.iterrows():
            m = r.metrics
            lines.append(f"| {r.id} | {r.desc.split('×')[-1].strip()} | {m.get('out_t_all')}/{m.get('out_t_on')}/{m.get('out_t_off')} | {m.get('in_t_all')}/{m.get('in_t_on')}/{m.get('in_t_off')} | {r.status} |")
    muts = G[G.kind == 'mutation']
    if len(muts):
        lines += ['', '## PE 同父变异（pe_siblings.py）', '', '| 节点 | in t | out t | Δout t | max|ρ| | 单调 | 判定 |', '|---|---|---|---|---|---|---|']
        for _, r in muts.iterrows():
            m = r.metrics
            lines.append(f"| {r.id} | {m.get('in_t', '—')} | {m.get('out_t', '—')} | {m.get('delta_t_out', '—')} | {m.get('maxcorr', '—')} | {m.get('mono_out', '—')} | {m.get('verdict', '—')} |")
    orth = fac[fac.source == 'orth']
    if len(orth):
        lines += ['', '## 正交数据叶子（份额 / 折溢价，orthogonal.py）', '',
                  '| 因子 | 家族 | 频率 | in t | out t | out 净超额 | 换手 | 盈亏平衡 bp | max|ρ| | 单调 | 状态 |',
                  '|---|---|---|---|---|---|---|---|---|---|---|']
        for _, r in orth.iterrows():
            i_ = r.metrics.get('in') or {}
            o_ = r.metrics.get('out') or {}
            ad = r.get('admission') or {}
            lines.append(
                f"| {r.id} | {r.family} | {r.metrics.get('freq', '—')} | {i_.get('t_net', '—')} | "
                f"{o_.get('t_net', '—')} | {o_.get('net_ann', '—')} | {o_.get('to', '—')} | "
                f"{o_.get('be_bp', '—')} | {ad.get('maxcorr', '—')} | {ad.get('mono', '—')} | {r.status} |")
    lines += ['', '## 历史假设 / 失败方向', '', '| 节点 | 状态 | 说明 |', '|---|---|---|']
    for _, r in G[G.kind == 'hypothesis'].iterrows():
        lines.append(f"| {r.id} | {r.status} | {str(r.desc)[:60]} |")
    (GRAPH_DIR / 'summary.md').write_text('\n'.join(lines), encoding='utf-8')
    return len(G)


def load() -> pd.DataFrame:
    recs = [json.loads(l) for l in open(GRAPH_FILE, encoding='utf-8') if l.strip()]
    return pd.DataFrame(recs)


if __name__ == '__main__':
    G = build()
    n = save(G)
    print(f'写出 {n} 个节点 → {GRAPH_FILE}')
    print(G.kind.value_counts().to_string())
    print(G[G.kind == 'factor'].status.value_counts().to_string())
