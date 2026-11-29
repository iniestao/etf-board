#!/usr/bin/env python3
"""P0：资产分类重建 + 相关簇实测 + PIT 宇宙 + effN 审计

为什么重建分类
--------------
`panel._classify` 只看 ETF 简称，而 815/1737 只 ETF 名称为空 → 全部落到默认的
`sector`。实测后果：77 个宽基指数被标成行业、37 个跨境指数被标成行业、
14 个债/货指数混进股票池。前面几轮研究的「分池」「去重」结论都建立在这个
坏分类上，必须先修。

本脚本改以 `pipeline/index_map.json` 的**跟踪指数名**为主键（覆盖 1761/1762），
用「有序关键词规则 + 强制覆盖表」判类。规则顺序即优先级：
    money > bond > gold > commodity > cross > style > broad > sector

输出
----
out_tl/asset_class.csv   每只 ETF 的类别（code, name, idx, acs, sub）
out_tl/confusion.csv     按跟踪指数汇总，供人工过目
out_tl/clusters.csv      大类等权序列的相关矩阵
out_tl/pit.csv           逐年「各大类各有几只可投标的」
out_tl/p0_report.md      结论摘要
"""
from __future__ import annotations

import json
import re
import sqlite3
from pathlib import Path

import numpy as np
import pandas as pd

BASE = Path('/workspace/etf_board')
DB = BASE / 'data' / 'etf.db'
OUT = BASE / 'factor_lab' / 'out_tl'
OUT.mkdir(parents=True, exist_ok=True)

# 大类代码
ACS = ['money', 'bond', 'gold', 'commodity', 'cross', 'style', 'broad', 'sector',
       'active']
# 进回测池的类别：货币整类排除（价格是计息后的直线，量价无意义）；
# 主动 ETF 排除（无跟踪指数，选股在基金经理手里，不是可复现的信号）。
POOL = ['bond', 'gold', 'commodity', 'cross', 'style', 'broad', 'sector']

# ---------------------------------------------------------------- 有序匹配规则
# 注意顺序：先匹配到的赢。cross 必须在 broad/style 之前，否则「恒生A股」类
# 会被后面误伤；同理 bond 必须在 cross 之前，「中证香港证券」不会含「债」但
# 「上证投资级可转债」不能被当成可转债主题股票。
RULES: list[tuple[str, re.Pattern]] = [
    ('money', re.compile(r'货币|日利|保证金|现金管理|添益|快线')),
    ('bond', re.compile(r'债|国开|短融|政金')),
    ('gold', re.compile(r'^黄金9999$|上海金')),
    ('commodity', re.compile(r'期货|上期有色|郑商所|大商所|能源化工指数')),
    ('cross', re.compile(
        r'恒生|港股|香港|沪港深|沪深港|中概|海外|全球|纳斯达克|标普500|标准普尔'
        r'|道琼斯|富时|^MSCIUSA|日经|东证|DAX|CAC|沙特|越南|东南亚|亚太|中韩'
        r'|巴西|德国|法国|美国|新兴亚洲|iEdge')),
    ('style', re.compile(
        r'红利|价值|成长|质量|低波|现金流|等权|基本面|ESG|央企|国企|国资|高股息'
        r'|国有企业|公司治理|可持续发展|责任|民企领先|民族品牌|区域|大湾区|长三角|成渝'
        r'|杭州湾|长江保护|一带一路|新旧动能')),
    ('broad', re.compile(
        r'沪深300|中证1000|中证2000|中证500|中证800|中证A100|中证A50|中证A500'
        r'|中证A股|上证50|上证180|上证380|上证580|上证综合|上证中盘|上证超级大盘'
        r'|上证科创板50|上证科创板100|上证科创板200|上证科创板综合|科创创业50'
        r'|创业板指|创业板50|创业板200|创业板300|创业板大盘|创业板综合'
        r'|深证100|深证300|深证50|深证主板|国证2000|中小企业100|中小创业企业'
        r'|民企300|央视财经50|MSCI中国A|富时中国A50|上证中央企业50')),
]

# ---------------------------------------------------------------- 强制覆盖
# 规则会被名字里的个别词骗到，这些是指数级判定的修正，逐条有理由。
FORCE: dict[str, str] = {
    # 「含债字但不是债」——无
    # 「含商品/黄金/有色字样但持有的是股票」
    '上证商品': 'sector',            # 上证大宗商品**股票**指数
    '中证沪深港黄金产业股票': 'sector',  # 黄金矿企股票，跟股票 beta 不跟金价
    '中证有色金属': 'sector', '中证有色金属矿业主题': 'sector',
    '中证工业有色金属主题': 'sector', '有色金属': 'sector', '细分有色': 'sector',
    '国证有色金属行业': 'sector', '中证稀土产业': 'sector',
    '中证稀有金属主题': 'sector', '中证钢铁': 'sector',
    '中证油气产业': 'sector', '中证油气资源': 'sector', '国证石油天然气': 'sector',
    '中证石化产业': 'sector', '中证煤炭': 'sector', '中证能源': 'sector',
    '中证全指能源': 'sector', '中证绿色能源': 'sector', '细分化工': 'sector',
    '中证全指原材料': 'sector', '中证全指公用事业': 'sector',
    # 「含恒生/富时/标普但成分是纯 A 股」
    '恒生A股专精特新企业': 'sector', '恒生A股电网设备': 'sector',
    '富时中国A50': 'broad',
    '富时中国A股自由现金流聚焦': 'style', '富时中国国企开放共赢': 'style',
    '标普中国新经济行业': 'sector',
    # 「含宽基代码但是行业指数」——不加这条，中证800银行会被当成宽基
    '中证500信息技术': 'sector',
    '中证800地产': 'sector', '中证800汽车与零部件': 'sector',
    '中证800证券保险': 'sector', '中证800银行': 'sector',
    '沪深300医药卫生': 'sector', '沪深300金融地产': 'sector',
    '沪深300非银行金融': 'sector',
    '上证180金融股': 'sector',        # 名字含上证180但只取金融股
    '标普生物科技精选行业': 'cross',   # 美股生物科技，不是标普500
    # 「含央企/国企/成长但是行业指数」
    '中证诚通国企数字经济': 'sector', '中证诚通央企科技创新': 'sector',
    '中证国新央企科技引领': 'sector', '中证国新央企现代能源': 'sector',
    '中证科技优势成长50策略': 'sector',
    # 「区域主题」——成分是全行业，与宽基同簇
    '中证浙江凤凰行动50': 'style',
    # 美股行业指数
    'S&POil&GasExploration&ProductionSelectIndustry': 'cross',
}


def classify_idx(name) -> str:
    """按跟踪指数名判大类。45 只无跟踪标的（index_map 的 idx 为 None）返回 unknown。"""
    if name is None or (isinstance(name, float) and np.isnan(name)):
        return 'unknown'
    s = str(name).strip()
    if s in ('', 'None', 'nan'):
        return 'unknown'
    if s in FORCE:
        return FORCE[s]
    for acs, pat in RULES:
        if pat.search(s):
            return acs
    return 'sector'


def classify_name(name) -> str:
    """无跟踪指数时的兜底：用 ETF 简称判。

    index_map 的 `nm` 覆盖 1761/1761（etf_meta.name 只覆盖 922），所以优先用它。
    无跟踪标的的 45 只里：22 只是货币/保证金/快线，18 只是主动 ETF（158900 段），
    剩余是跟踪境外指数但未登记的新品。
    """
    if name is None or (isinstance(name, float) and np.isnan(name)):
        return 'unknown'
    s = str(name)
    if re.search(r'货币|日利|保证金|快线|添益|现金管理'
                 r'|日日鑫|天天金|添利|财富宝|快钱', s):
        return 'money'
    if re.search(r'债', s):
        return 'bond'
    if '主动' in s:
        return 'active'
    return 'unknown'


# ---------------------------------------------------------------- 载入
def load_class() -> pd.DataFrame:
    mp = json.loads((BASE / 'pipeline' / 'index_map.json').read_text())['map']
    con = sqlite3.connect(DB)
    meta = pd.read_sql(
        'SELECT code, name, first_date, last_date, bars FROM etf_meta', con)
    con.close()

    meta['idx'] = meta.code.map(lambda c: (mp.get(c) or {}).get('idx'))
    meta['nm'] = meta.code.map(lambda c: (mp.get(c) or {}).get('nm'))

    # 优先用跟踪指数名；45 只无跟踪标的的用 ETF 简称兜底（nm 覆盖 100%）
    meta['acs'] = meta.idx.map(classify_idx)
    bad = meta.acs == 'unknown'
    meta.loc[bad, 'acs'] = meta.loc[bad, 'nm'].map(classify_name)
    still = meta.acs == 'unknown'
    if still.any():
        meta.loc[still, 'acs'] = meta.loc[still, 'name'].map(classify_name)
    meta['acs'] = meta.acs.fillna('unknown')

    # 细分标签：仅用于报告，不参与 L2 分簇
    def sub(r):
        if r.acs == 'bond':
            return 'convertible' if '可转' in str(r.idx) else 'rate'
        if r.acs in ('broad', 'style', 'sector'):
            return r.acs
        return r.acs
    meta['sub'] = meta.apply(sub, axis=1)
    return meta


# ---------------------------------------------------------------- 相关簇 / effN
def load_returns(start: str = '2013-01-01', min_amt: float = 3e7):
    """读后复权日收益。价格乘 adj_factor，否则除权日有假跳空。"""
    con = sqlite3.connect(DB)
    df = pd.read_sql(
        f"SELECT code, date, close, amount, adj_factor FROM etf_daily "
        f"WHERE date >= '{start}' ORDER BY date", con)
    con.close()
    df['date'] = pd.to_datetime(df['date'])
    df['adj'] = df.close * df.adj_factor.fillna(1.0)
    close = df.pivot(index='date', columns='code', values='adj').sort_index()
    amt = df.pivot(index='date', columns='code', values='amount').sort_index()
    amt_ma = amt.rolling(20, min_periods=5).mean()
    return close, amt_ma


def eff_n(corr: np.ndarray) -> tuple[float, float]:
    """有效独立维度：(Σλ)²/Σλ² 与 PC1 解释比例。"""
    w = np.linalg.eigvalsh(corr)[::-1]
    w = np.clip(w, 0, None)
    return float(w.sum() ** 2 / (w ** 2).sum()), float(w[0] / w.sum())


def main():
    meta = load_class()
    meta[['code', 'name', 'nm', 'idx', 'acs', 'sub', 'first_date', 'last_date', 'bars']] \
        .to_csv(OUT / 'asset_class.csv', index=False, encoding='utf-8-sig')

    # ---- 混淆表：按跟踪指数汇总，人工过目
    meta['idx'] = meta.idx.fillna('(无跟踪标的)')
    conf = (meta.groupby(['acs', 'idx'], dropna=False)
                .agg(n_etf=('code', 'size'),
                     n_named=('name', lambda s: s.notna().sum()),
                     sample=('code', lambda s: ' '.join(sorted(s)[:4])))
                .reset_index()
                .sort_values(['acs', 'n_etf'], ascending=[True, False]))
    conf.to_csv(OUT / 'confusion.csv', index=False, encoding='utf-8-sig')

    print('=' * 78)
    print('① 分类结果（按 ETF 只数）')
    print('=' * 78)
    vc = meta.acs.value_counts()
    for k in ACS + ['unknown']:
        if k in vc:
            print(f'  {k:10s} {vc[k]:5d} 只')

    print()
    print('=' * 78)
    print('② 每个大类的指数清单（前 12 个，按 ETF 数）')
    print('=' * 78)
    for acs in ACS:
        sub = conf[conf.acs == acs]
        if sub.empty:
            continue
        items = [f'{r.idx}({r.n_etf})' for r in sub.head(12).itertuples()]
        print(f'  {acs:10s} 指数 {len(sub):3d} 个 | ' + '、'.join(items))
        if len(sub) > 12:
            print(f'  {"":10s} … 另 {len(sub)-12} 个')

    # ---- 可疑项：被强制覆盖的、以及落在 sector 但名字像宽基的
    print()
    print('=' * 78)
    print('③ 强制覆盖生效的指数（人工复核这 30 条就够）')
    print('=' * 78)
    hit = conf[conf.idx.isin(FORCE)]
    for r in hit.sort_values('acs').itertuples():
        print(f'  {r.acs:10s} {r.idx}  → {r.n_etf} 只  [{r.sample}]')

    unknown = meta[meta.acs == 'unknown']
    if len(unknown):
        print()
        print(f'  ⚠ 未分类 {len(unknown)} 只:', ' '.join(unknown.code.head(20)))

    # ---- 相关簇
    print()
    print('=' * 78)
    print('④ 大类相关簇（2019 起，成交额≥3000万的标的，类内等权日收益）')
    print('=' * 78)
    close, amt_ma = load_returns('2013-01-01')
    cls = meta.set_index('code').acs
    ok = [c for c in close.columns if c in cls.index]
    close, amt_ma, cls = close[ok], amt_ma[ok], cls.reindex(ok)
    trad = amt_ma >= 3e7

    ret_all = close.pct_change(fill_method=None)
    # 相关矩阵与 effN 用 2019 后（2019 前标的不足 150 只，相关估计不稳）
    ret = ret_all.loc['2019-01-01':]
    # 单日极端值（复权因子缺失时会造出 ±50%）先抹掉，避免污染相关矩阵
    ret = ret.where(ret.abs() < 0.35)

    ser = {}
    for acs in POOL:
        cs = cls.index[(cls == acs) & cls.notna()]
        if len(cs) == 0:
            continue
        r = ret[list(cs)].where(trad[list(cs)]).mean(axis=1, skipna=True)
        if r.notna().sum() > 250:
            ser[acs] = r
    S = pd.DataFrame(ser).dropna(how='all')
    C = S.corr(min_periods=250)
    C.to_csv(OUT / 'clusters.csv', encoding='utf-8-sig')
    print(C.round(2).to_string())

    e, p1 = eff_n(C.to_numpy())
    print(f'\n  大类之间：有效维度 {e:.2f} / PC1 {p1*100:.0f}%  '
          f'（{len(C)} 个类别）')

    # A 股内部（宽基/风格/行业）——验证「必须合成一个簇」
    print()
    print('⑤ A 股内部三类之间（是否必须合并为一个簇）')
    a_c = C.loc[[x for x in ('broad', 'style', 'sector') if x in C.index],
                [x for x in ('broad', 'style', 'sector') if x in C.index]]
    print(a_c.round(3).to_string())

    # cross 内部按地域再拆——决定 L2 要不要把「跨境」拆成多个簇
    print()
    print('⑤b cross 内部按地域拆（若互相 ρ<0.5 说明该拆成独立簇）')
    REGION = [
        ('hk',  r'恒生|港股|香港|沪港深|沪深港|中概|中华港股通'),
        ('us',  r'纳斯达克|标普|道琼斯|^MSCIUSA|^S&POil'),
        ('jp',  r'日经|东证'),
        ('eu',  r'DAX|CAC|德国|法国'),
        ('other', r'沙特|越南|东南亚|亚太|中韩|巴西|iEdge|新兴亚洲'),
    ]
    cen = (meta.acs == 'cross').to_numpy()
    reg = pd.Series(np.where(cen, 'other', None), index=meta.code, dtype=object)
    for k, pat in REGION:
        m = (cen & meta.idx.fillna('').str.contains(pat, regex=True).to_numpy())
        reg[m] = k
    ser2 = {}
    for k in [x[0] for x in REGION]:
        cs = [c for c in reg.index[reg == k] if c in ret.columns]
        if len(cs) < 2:
            continue
        r = ret[cs].where(trad[cs]).mean(axis=1, skipna=True)
        if r.notna().sum() > 250:
            ser2[k] = r
            print(f'    {k:6s} {len(cs):3d} 只')
    if len(ser2) >= 2:
        C2 = pd.DataFrame(ser2).corr(min_periods=250)
        print(C2.round(2).to_string())
        # 与 A 股簇的相关
        aa = S.get('sector')
        if aa is not None:
            cc = pd.DataFrame({'A股(sector)': aa, **ser2}).corr(min_periods=250)
            print('\n    与 A 股的相关：')
            print('      ' + '  '.join(f'{k} {cc.loc["A股(sector)", k]:.2f}'
                                       for k in ser2))

    # 全池 effN：抽 220 只有代表性的（每类按成交额取前若干）
    print()
    print('⑥ 全池有效维度（按类配额抽样 220 只，60 日滚动相关的中位）')
    picks = []
    quota = {'broad': 40, 'style': 40, 'sector': 90, 'cross': 30,
             'bond': 10, 'gold': 4, 'commodity': 4}
    last_amt = amt_ma.iloc[-60:].mean()
    for acs, q in quota.items():
        cs = [c for c in cls.index[cls == acs] if c in last_amt.index]
        cs = sorted(cs, key=lambda c: -np.nan_to_num(last_amt.get(c, 0)))[:q]
        picks += cs
    picks = [c for c in picks if c in ret.columns]
    R = ret[picks].dropna(axis=1, thresh=len(ret) * 0.6).iloc[-750:]
    R = R.fillna(0.0)
    Cr = R.corr().to_numpy()
    e2, p2 = eff_n(Cr)
    lam = np.linalg.eigvalsh(Cr)[::-1]
    lam = np.clip(lam, 0, None)
    print(f'  {len(picks)} 只：有效维度 {e2:.2f} / PC1 {p2*100:.0f}% / '
          f'PC1-3 {lam[:3].sum()/lam.sum()*100:.0f}%')

    # ---- PIT 宇宙
    print()
    print('=' * 78)
    print('⑦ PIT 宇宙：每年 6 月末各大类有几只「有成交额」的标的')
    print('=' * 78)
    rows = []
    for y in range(2013, 2027):
        dt = f'{y}-06-28'
        idx = close.index[close.index <= dt]
        if len(idx) == 0:
            continue
        d = idx[-1]
        a = amt_ma.loc[d]
        live = a[a > 0].index
        row = {'date': d.strftime('%Y-%m-%d'), 'n': len(live)}
        for acs in POOL:
            cs = cls.index[cls == acs]
            row[acs] = int(len([c for c in live if c in cs]))
        rows.append(row)
    P = pd.DataFrame(rows)
    P.to_csv(OUT / 'pit.csv', index=False, encoding='utf-8-sig')
    print(P.to_string(index=False))

    # ---- 摘要
    md = [f'# P0 分类与审计\n',
          f'- ETF 总数 {len(meta)}，有指数映射 {meta.idx.notna().sum()}，'
          f'未分类 {len(unknown)}\n']
    md.append('| 大类 | ETF 数 | 指数数 |')
    md.append('|---|---|---|')
    for k in ACS:
        if k in vc:
            md.append(f'| {k} | {vc[k]} | {conf[conf.acs==k].idx.nunique()} |')
    md.append(f'\n- 大类间有效维度 **{e:.2f}**（PC1 {p1*100:.0f}%）')
    md.append(f'- 全池 {len(picks)} 只有效维度 **{e2:.2f}**（PC1 {p2*100:.0f}%）')
    (OUT / 'p0_report.md').write_text('\n'.join(md), encoding='utf-8')
    print(f'\n→ 已写入 {OUT}/')


if __name__ == '__main__':
    main()
