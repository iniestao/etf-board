#!/usr/bin/env python3
"""tl_core：数据簿、PIT 宇宙、成本引擎、绩效、归因

设计要点
--------
1. **后复权**：close*adj_factor。ETF 分红/折算在除权日是一根假阴线，不复权会
   系统性惩罚低换手组合（上一轮就是栽在这里，A 的回撤被从 −20.7% 放大到 −33.1%）。
2. **T+1 开盘执行**：信号在 T 日收盘算出，T+1 开盘成交。引擎用份额法维护持仓，
   不是"每天按收盘价重设权重"，所以权重会随价格自然漂移，调仓日才重置。
3. **现金计息**：空仓部分按年化 cy 计息，否则空仓策略在牛市里被系统性低估。
4. **换手成本按金额**：|目标市值 − 当前市值| × cost，从现金扣，不缩放权重。

L2 的簇
-------
不是按名字切，是按实测相关切（P0 实测）：
    cn     A股权益（broad+style+sector 内部 ρ 0.81~0.96，必须合并）
    hk     港股+新兴（与 A 股 ρ 0.63，与美股 0.42）
    dm     发达市场（美/日/欧，内部 ρ 0.64~0.72，与 A 股 ρ 0.31~0.35）
    gold   黄金（与一切 ρ 0.10~0.15）
    bond   债（与一切 ρ 0.09~0.29）
    cmdty  商品（仅 3 只，2020 起）
"""
from __future__ import annotations

import json
import sqlite3
import sys
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
BASE = HERE.parent
DB = BASE / 'data' / 'etf.db'
OUT = HERE / 'out_tl'
OUT.mkdir(parents=True, exist_ok=True)
sys.path.insert(0, str(HERE))

TRADING_DAYS = 244.0        # A 股年均交易日
CASH_YIELD = 0.015          # 空仓/现金年化

# L2 簇 → 资产大类
CLUSTER_OF_ACS = {
    'broad': 'cn', 'style': 'cn', 'sector': 'cn',
    'gold': 'gold', 'bond': 'bond', 'commodity': 'cmdty',
}
# cross 内部按地域再分（P0 实测：hk 与 dm 只有 0.36~0.42）
CROSS_REGION = [
    ('hk', r'恒生|港股|香港|沪港深|沪深港|中概|中华港股通|沙特|越南|东南亚|亚太'
           r'|中韩|巴西|iEdge|新兴亚洲'),
    ('dm', r'纳斯达克|标普|道琼斯|^MSCIUSA|^S&POil|日经|东证|DAX|CAC|德国|法国'),
]

# L2 单代表（事前指定经典代表，不看回测挑）
L2_PROXY = {
    'cn':    ('510300', '沪深300'),
    'hk':    ('159920', '恒生指数'),
    'dm':    ('513100', '纳斯达克100'),
    'gold':  ('518880', '黄金9999'),
    'bond':  ('511010', '国债'),
    'cmdty': ('159985', '豆粕'),
}
CLUSTER_ORDER = ['cn', 'hk', 'dm', 'gold', 'bond', 'cmdty']


# ------------------------------------------------------------------ 数据簿
@dataclass
class Book:
    close: pd.DataFrame        # 后复权收盘
    open: pd.DataFrame         # 后复权开盘
    amount: pd.DataFrame       # 原始成交额（元）
    amt_ma: pd.DataFrame       # 20 日均成交额
    cls: pd.Series             # code -> 资产大类
    cluster: pd.Series         # code -> L2 簇
    idx: pd.Series             # code -> 跟踪指数名
    first: pd.Series           # code -> 上市日
    name: pd.Series
    meta: pd.DataFrame = field(default=None)
    tradable: pd.DataFrame = field(default=None)   # 当日是否可投（PIT）

    @property
    def dates(self) -> pd.DatetimeIndex:
        return self.close.index

    @property
    def codes(self) -> pd.Index:
        return self.close.columns

    def ret(self, n: int = 1) -> pd.DataFrame:
        return self.close.pct_change(n, fill_method=None)


def load_book(start: str = '2013-01-01', min_amt: float = 1e7,
              min_age: int = 120) -> Book:
    """读库 → Book。价格后复权，open/close 用同一个 adj（同日比值才正确）。"""
    mp = json.loads((BASE / 'pipeline' / 'index_map.json').read_text())['map']
    con = sqlite3.connect(DB)
    meta = pd.read_sql(
        'SELECT code, name, first_date, last_date, bars FROM etf_meta', con)
    df = pd.read_sql(
        f"SELECT code, date, open, high, low, close, amount, adj_factor "
        f"FROM etf_daily WHERE date >= '{start}' ORDER BY date", con)
    con.close()

    df['date'] = pd.to_datetime(df['date'])
    df['adj_factor'] = df['adj_factor'].fillna(1.0).replace(0, 1.0)
    for c in ('open', 'close'):
        df[c] = df[c] * df['adj_factor']

    def wide(col):
        return df.pivot(index='date', columns='code', values=col).sort_index()

    close, op = wide('close'), wide('open')
    amount = wide('amount')
    amt_ma = amount.rolling(20, min_periods=5).mean()

    # 尾部数据不完整日：采集时最后一天常有部分标的缺失（债券尤其），
    # 若把它当调仓日，开盘价全 NaN → 持仓被清零 → 净值假跌 80%。
    # 只从尾部回看，NaN 数超过前 20 日中位 1.5 倍就剔除。
    na = close.isna().sum(axis=1).to_numpy()
    drop = []
    for i in range(len(na) - 1, max(len(na) - 6, 0), -1):
        med = np.median(na[max(0, i - 20):i]) if i > 0 else 0
        if na[i] > med * 1.5 + 5:
            drop.append(close.index[i])
        else:
            break
    if drop:
        print(f'  [数据] 剔除尾部不完整日 {len(drop)} 天: '
              f'{[str(d.date()) for d in drop]}')
        close = close.drop(index=drop)
        op = op.drop(index=drop)
        amount = amount.drop(index=drop)
        amt_ma = amt_ma.drop(index=drop)

    # ---- 分类（复用 P0 的规则）
    from tl_classify import classify_idx, classify_name
    meta = meta.set_index('code')
    m_nm = pd.Series({k: (v.get('nm') or '') for k, v in mp.items()})
    meta['nm'] = m_nm.reindex(meta.index).fillna('')
    meta['idx'] = pd.Series({k: (v.get('idx') or '') for k, v in mp.items()}) \
        .reindex(meta.index).fillna('')
    acs = meta.idx.map(classify_idx)
    bad = acs == 'unknown'
    acs[bad] = meta.loc[bad, 'nm'].map(classify_name)
    bad2 = acs == 'unknown'
    acs[bad2] = meta.loc[bad2, 'name'].map(classify_name)
    meta['acs'] = acs.fillna('unknown')

    # cross 内部按地域
    cl = meta.acs.copy()
    for reg, pat in CROSS_REGION:
        m = (meta.acs == 'cross') & meta.idx.str.contains(pat, regex=True)
        cl[m] = 'cross_' + reg
    cl[(meta.acs == 'cross') & ~cl.str.startswith('cross_')] = 'cross_hk'
    ACS2CL = {'broad': 'cn', 'style': 'cn', 'sector': 'cn',
              'gold': 'gold', 'bond': 'bond', 'commodity': 'cmdty',
              'cross_hk': 'hk', 'cross_dm': 'dm'}
    meta['cluster'] = cl.map(lambda x: ACS2CL.get(x, 'other'))

    # 上市天数（PIT）
    first = pd.to_datetime(meta.first_date, errors='coerce')

    b = Book(close=close, open=op, amount=amount, amt_ma=amt_ma,
             cls=meta.acs, cluster=meta.cluster, idx=meta.idx,
             first=first, name=meta.name, meta=meta)

    # 可投：池内类别 & 有成交额 & 20日均额达标 & 上市满 min_age 天
    inpool = meta.cluster.isin(CLUSTER_ORDER)
    ok_cls = pd.Series(inpool.reindex(close.columns).fillna(False).to_numpy(),
                       index=close.columns)
    age = pd.DataFrame(
        (close.index.to_numpy()[:, None]
         - first.reindex(close.columns).to_numpy()[None, :]) / np.timedelta64(1, 'D'),
        index=close.index, columns=close.columns)
    b.tradable = (amt_ma >= min_amt) & (age >= min_age) & ok_cls.to_numpy() \
        & close.notna() & (amount > 0)
    return b


# ------------------------------------------------------------------ 绩效
def perf(r: pd.Series, nav: pd.Series | None = None) -> dict:
    """日收益序列 → 绩效。r 必须已扣成本。"""
    r = r.dropna()
    if len(r) < 30:
        return {}
    n = len(r)
    nav = (1 + r).cumprod() if nav is None else nav
    yrs = n / TRADING_DAYS
    ann = float(nav.iloc[-1] ** (1 / yrs) - 1)
    vol = float(r.std() * np.sqrt(TRADING_DAYS))
    dd = nav / nav.cummax() - 1
    mdd = float(dd.min())
    sharpe = float(r.mean() / r.std() * np.sqrt(TRADING_DAYS)) if r.std() > 0 else 0.0
    m = (1 + r).groupby([r.index.year, r.index.month]).prod() - 1
    return dict(年化=ann, 波动=vol, 最大回撤=mdd, 夏普=sharpe,
                Calmar=float(ann / abs(mdd)) if mdd < 0 else np.nan,
                月胜率=float((m > 0).mean()), n=n,
                t值=float(r.mean() / r.std() * np.sqrt(n)) if r.std() > 0 else 0.0)


def half_tab(r: pd.Series) -> pd.Series:
    """按半年聚合的收益。"""
    g = (1 + r.dropna()).groupby([r.dropna().index.year,
                                  (r.dropna().index.month > 6).astype(int)]).prod() - 1
    return g


# ------------------------------------------------------------------ 回测引擎
def run_bt(target: pd.DataFrame, book: Book, cost: float = 5e-4,
           cash_yield: float = CASH_YIELD, lag: int = 1) -> pd.Series:
    """目标权重 → 日净值。

    target: index = 信号日（收盘后决定），columns = code，值 = 目标权重（和≤1，
            余下为现金）。lag=1 表示次日开盘执行。
    返回：日净值序列（起点 1.0）。
    """
    dates = book.dates
    cols = book.codes
    tg = target.reindex(columns=cols).fillna(0.0)
    pos = {d: i for i, d in enumerate(dates)}
    # 执行日要求：该日开盘价有效的标的占比足够（否则是数据缺失日，顺延）
    op_ok = (book.open.fillna(0) > 0).sum(axis=1) / max(len(cols), 1)
    exe = {}
    for d in tg.index:
        i = pos.get(d)
        if i is None:
            continue
        j = i + lag
        guard = 0
        while j < len(dates) and guard < 5 and op_ok.iloc[j] < 0.6:
            j += 1
            guard += 1
        if j < len(dates):
            exe[dates[j]] = d

    shares = np.zeros(len(cols))
    cash = 1.0
    out = np.empty(len(dates))
    day_rate = (1 + cash_yield) ** (1 / TRADING_DAYS) - 1

    op_v = book.open.to_numpy()
    cl_v = book.close.to_numpy()
    tg_v = tg.to_numpy()
    tg_idx = {d: k for k, d in enumerate(tg.index)}
    # 用上一个有效价补 NaN（停牌日按最后收盘价估值）
    cl_f = pd.DataFrame(cl_v).ffill().to_numpy()

    for t in range(len(dates)):
        cash *= (1 + day_rate)
        d = dates[t]
        if d in exe:
            k = tg_idx[exe[d]]
            w = tg_v[k]
            px = np.nan_to_num(op_v[t], nan=0.0)
            mkt = float((shares * px).sum())
            val = mkt + cash
            keep = (w > 0) & (px > 0)
            tgt = np.where(keep, w * val, 0.0)
            turn = float(np.abs(tgt - shares * px).sum())
            fee = turn * cost
            val2 = max(val - fee, 1e-9)
            with np.errstate(divide='ignore', invalid='ignore'):
                shares = np.where(keep, tgt / np.where(px > 0, px, 1.0), 0.0) * (val2 / val)
            cash = val2 - float((shares * px).sum())
        out[t] = float((shares * np.nan_to_num(cl_f[t], nan=0.0)).sum()) + cash
    return pd.Series(out, index=dates)


def to_rets(nav: pd.Series) -> pd.Series:
    return nav.pct_change().dropna()


# ------------------------------------------------------------------ 组合构造
def dedup_index(book: Book, t, pool: pd.Index | None = None,
                min_amt: float = 3e7) -> pd.Series:
    """去重①：同一跟踪指数只留当日 20 日均成交额最大的一只。

    返回 code 列表（索引代表）。
    """
    ok = book.tradable.loc[t]
    codes = ok[ok].index if pool is None else ok[ok].index.intersection(pool)
    if len(codes) == 0:
        return pd.Index([])
    a = book.amt_ma.loc[t, codes]
    g = book.idx.reindex(codes).fillna(pd.Series(codes, index=codes))
    order = pd.DataFrame({'c': codes, 'a': a.to_numpy(), 'g': g.to_numpy()}) \
        .sort_values('a', ascending=False)
    keep = order.drop_duplicates('g')
    return pd.Index(keep.c)


def cluster_universe(book: Book, t, min_amt: float = 3e7) -> dict[str, pd.Index]:
    """当日各簇的去重后可投标的。"""
    ok = book.tradable.loc[t]
    out = {}
    for c in CLUSTER_ORDER:
        cs = book.cluster.index[book.cluster == c]
        sub = [x for x in cs if x in ok.index and ok[x]]
        out[c] = dedup_index(book, t, pd.Index(sub), min_amt)
    return out


def ew_weights(codes) -> pd.Series:
    if len(codes) == 0:
        return pd.Series(dtype=float)
    return pd.Series(1.0 / len(codes), index=list(codes))


def ivol_weights(book: Book, t, codes, win: int = 60) -> pd.Series:
    """逆波动加权（零信号对照 B2）。"""
    if len(codes) == 0:
        return pd.Series(dtype=float)
    i = book.dates.get_loc(t)
    s = max(0, i - win)
    r = book.close.iloc[s:i].pct_change(fill_method=None)[list(codes)]
    v = r.std()
    v = v.replace(0, np.nan)
    w = (1 / v).dropna()
    if w.sum() <= 0:
        return ew_weights(codes)
    return w / w.sum()
