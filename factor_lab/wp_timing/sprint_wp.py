"""第十八轮：华福证券《微盘股择时》（#4）复现 —— 三段式择时在万得微盘股指数上
===============================================================================
研报：华福证券《微盘股择时——有效识别顶部风险&底部机遇的增强策略》2026-08-11
标的：万得微盘股指数 8841431.WI（2016-12-27 ~ 2026-12-24）
数据：wp_timing/panel.csv（build_panel.py 生成）
      - 指数收盘（韭圈儿公开接口）
      - 自建微盘 400 代理指标：diffusion / flow_breadth / flow_strength 等
      - 无盘口主力资金数据 → flow_breadth/flow_strength 为价量代理（见报告限制）
规则（研报公开参数表）：
  趋势锚  close > MA15 → 次日满仓（否则空仓）
  底部    超跌记忆(10日) × 资金确认 × 价格确认（突破 5 日前高），最高优先级
          + 危机型底部（回撤 > 35% + 涨幅 > 5% + 资金广度 > 40% 且改善 > 5%）
  顶部    扩散指数 5 日内曾 ≥ 0.85 → 回落 ≥ 0.05 → 资金恶化（fb 或 fs 落后 5 日均）
          → 触发后 10 日空仓（退出期）
成本：单边 0.1%（研报口径）；年化 244 个交易日
输出：out_wp_strat.csv / out_wp_year.csv / out_wp_top.csv / out_wp_bot.csv / out_wp_ma.csv
"""
from __future__ import annotations

import numpy as np
import pandas as pd
from pathlib import Path

HERE = Path(__file__).parent
COST = 0.001
ANN = 244.0
HOLD = 10          # 底部锁定期 / 顶部退出期（研报：10 日）
IDX_END = '2026-07-20'   # 研报回测止点（2026-07-20）


# ----------------------------------------------------------------------------
# 指标与信号
# ----------------------------------------------------------------------------
def add_signal(df: pd.DataFrame) -> pd.DataFrame:
    d = df.copy()
    d['fb_imp'] = d['flow_breadth'] - d['flow_breadth'].shift(1).rolling(5).mean()
    d['fs_imp'] = d['flow_strength'] - d['flow_strength'].shift(1).rolling(5).mean()
    d['fb_ma5'] = d['flow_breadth'].shift(1).rolling(5).mean()
    d['fs_ma5'] = d['flow_strength'].shift(1).rolling(5).mean()

    # 底部：超跌三因子（60 日回撤 > 10%、距 MA15 跌出 3 个点、RSI14 < 45）
    os_single = (d['dd60'] < -0.10) & (d['dev15'] < -0.03) & (d['rsi14'] < 45)
    d['os_mem'] = os_single.rolling(HOLD).max().fillna(0).astype(bool)
    flow_ok = (d['flow_breadth'] > 0.30) & (d['fb_imp'] > 0.05) & (d['flow_strength'] > 0)
    d['confirm'] = d['close'] > d['close'].shift(1).rolling(5).max()
    d['bot_std'] = d['os_mem'] & flow_ok & d['confirm']
    d['crisis'] = ((d['dd60'] < -0.35) & (d['ret'] > 0.05) & (d['flow_breadth'] > 0.40)
                   & (d['fb_imp'] > 0.05) & (d['flow_strength'] > 0))
    d['bot'] = d['bot_std'] | d['crisis']

    # 顶部：默认口径（A）
    mx5 = d['diffusion'].rolling(5).max()
    deter = (d['flow_breadth'] < d['fb_ma5']) | (d['flow_strength'] < d['fs_ma5'])
    d['top_A'] = (mx5 >= 0.85) & (d['diffusion'] <= mx5 - 0.05) & deter
    return d


def top_variants(d: pd.DataFrame) -> dict[str, pd.Series]:
    """顶部信号的多口径对照（都先有「高位」前提，再要求「回落」）。"""
    df = d
    dif = df['diffusion']
    deter = (df['flow_breadth'] < df['fb_ma5']) | (df['flow_strength'] < df['fs_ma5'])
    mx5 = dif.rolling(5).max()
    mx5p = dif.shift(1).rolling(5).max()          # 不含当日
    out = {}
    out['A_报告口径'] = df['top_A']
    out['B_前5日高'] = (mx5p >= 0.85) & (dif <= mx5p - 0.05)
    out['D_B+资金强度转负'] = out['B_前5日高'] & (df['flow_strength'] < 0)
    out['E_B+近60日高位'] = out['B_前5日高'] & (df['close'] >= 0.95 * df['close'].rolling(60).max())
    out['G_高位单日跌5点'] = (mx5p >= 0.85) & (dif <= dif.shift(1) - 0.05)
    s3, s5, s10 = dif.rolling(3).mean(), dif.rolling(5).mean(), dif.rolling(10).mean()
    for tag, s in [('平滑3日', s3), ('平滑5日', s5), ('平滑10日', s10)]:
        m = s.rolling(5).max()
        out[f'{tag}'] = (m >= 0.85) & (s <= m - 0.05) & deter
    out['A+资金强度<0'] = df['top_A'] & (df['flow_strength'] < 0)
    out['A+资金强度<-2%'] = df['top_A'] & (df['flow_strength'] < -0.02)
    return out


# ----------------------------------------------------------------------------
# 状态机
# ----------------------------------------------------------------------------
def state_machine(d: pd.DataFrame, bot=None, top=None, hold=HOLD) -> np.ndarray:
    """pos[t] = t 日收盘后的持仓状态（1 满仓 / 0 空仓），作用于 t+1 日收益。
    优先级：底部锁定 > 顶部退出期 > MA15 趋势锚。"""
    close = d['close'].to_numpy(float)
    ma15 = d['ma15'].to_numpy(float)
    T = len(d)
    bu = -1
    tu = -1
    pos = np.zeros(T)
    blow = bot.fillna(False).to_numpy() if bot is not None else None
    tflag = top.fillna(False).to_numpy() if top is not None else None
    for t in range(T - 1):
        if blow is not None and blow[t]:
            bu = t + 1 + hold          # 从 t+1 起锁定 hold 日满仓
        if tflag is not None and tflag[t]:
            tu = t + 1 + hold          # 从 t+1 起空仓 hold 日
        nxt = t + 1
        if nxt < bu:
            pos[nxt] = 1.0
        elif nxt < tu:
            pos[nxt] = 0.0
        else:
            pos[nxt] = 1.0 if (np.isfinite(ma15[t]) and close[t] > ma15[t]) else 0.0
    return pos


def perf(ret: np.ndarray, pos: np.ndarray, cost: float = COST, lo=None, hi=None) -> dict:
    r = np.where(np.isfinite(ret), ret, 0.0)
    p = np.asarray(pos, float)
    turn = np.abs(np.diff(p, prepend=0.0))
    strat = p * r - cost * turn
    if lo is not None or hi is not None:
        m = np.zeros(len(r), bool)
        m[lo:hi] = True
        strat = np.where(m, strat, 0.0)
    n = max((hi or len(r)) - (lo or 0), 1)
    nav = np.cumprod(1 + strat)
    ann = nav[-1] ** (ANN / n) - 1
    vol = np.std(strat, ddof=1) * np.sqrt(ANN)
    sharpe = ann / vol if vol > 0 else np.nan
    dd = nav / np.maximum.accumulate(nav) - 1
    mdd = dd.min()
    return dict(ann=ann, vol=vol, sharpe=sharpe, mdd=mdd,
                calmar=ann / abs(mdd) if mdd < 0 else np.nan,
                pos_share=float(p.mean()), switches=int(turn.sum()),
                nav=float(nav[-1]), n=int(n))


def stat_row(name: str, ret, pos, **kw) -> dict:
    s = perf(ret, pos, **kw)
    s['strategy'] = name
    return s


# ----------------------------------------------------------------------------
def main():
    d = pd.read_csv(HERE / 'panel.csv', parse_dates=['date'])
    d = add_signal(d).reset_index(drop=True)
    ret = d['ret'].to_numpy(float)
    i_end = int(np.where(d['date'] <= IDX_END)[0][-1]) + 1     # 研报止点（含）
    print(f'panel {len(d)} 行 {d.date.min().date()}~{d.date.max().date()}；'
          f'报告止点索引 {i_end} ({d.date.iloc[i_end-1].date()})', flush=True)

    # ---- 0. 自建 400 代理 vs 万得微盘指数 --------------------------------
    mm = d.dropna(subset=['ret', 'proxy_ret'])
    corr = mm['ret'].corr(mm['proxy_ret'])
    te = (mm['proxy_ret'] - mm['ret']).std() * np.sqrt(ANN)
    print(f'代理 vs 指数：日收益相关 {corr:.4f}，TE {te*100:.2f}%/年', flush=True)
    for y in (2018, 2020, 2024, 2025):
        a = mm[mm.date.dt.year == y]
        print(f'  {y}: 指数 {(1+a.ret).prod()*100-100:6.1f}%  代理 {(1+a.proxy_ret).prod()*100-100:6.1f}%'
              f'  corr {a.ret.corr(a.proxy_ret):.3f}', flush=True)

    # ---- 1. 底部信号事件研究（对照研报：16 次 / 15 日胜率 93.75%）---------
    bot = d['bot'].to_numpy()
    bidx = np.where(bot)[0]
    indep = []
    last = -999
    for i in bidx:
        if i - last >= 15:
            indep.append(i)
        last = i
    fwd15 = []
    for i in indep:
        if i + 15 < len(d):
            fwd15.append(d['close'].iloc[i + 15] / d['close'].iloc[i] - 1)
    fwd15 = np.array(fwd15)
    print(f'\n底部信号：触发日 {bot.sum()} 天，独立信号 {len(indep)} 次'
          f'（研报 16 次），15 日收益均值 {fwd15.mean()*100:+.1f}%，'
          f'胜率 {(fwd15 > 0).mean()*100:.1f}%（研报 93.75%）', flush=True)
    for tag in ('bot_std', 'crisis'):
        s = d[tag].to_numpy()
        ii = np.where(s)[0]
        print(f'  {tag}: {s.sum()} 天, 例: '
              + ', '.join(str(d.date.iloc[k].date()) for k in ii[:6]), flush=True)
    bot_rows = []
    for k, i in enumerate(indep):
        bot_rows.append(dict(date=d.date.iloc[i].date(), close=round(d.close.iloc[i], 1),
                             ret_day=round(d.ret.iloc[i] * 100, 2),
                             fb=round(d.flow_breadth.iloc[i], 3),
                             fs=round(d.flow_strength.iloc[i] * 100, 2),
                             fwd15=round(fwd15[k] * 100, 2) if k < len(fwd15) else np.nan,
                             crisis=bool(d.crisis.iloc[i])))
    pd.DataFrame(bot_rows).to_csv(HERE.parent / 'out_wp_bot.csv', index=False)

    # ---- 2. 策略对比（全窗 / 至 2026-07-20）-------------------------------
    ma_flag = (d['close'] > d['ma15']).fillna(False)
    pos_bh = np.ones(len(d)); pos_bh[0] = 0
    pos_ma = state_machine(d)
    pos_b = state_machine(d, bot=d['bot'])
    pos_tA = state_machine(d, top=d['top_A'])
    pos_ba = state_machine(d, bot=d['bot'], top=d['top_A'])

    rows = []
    for label, pos in [('买入持有', pos_bh), ('MA15 趋势锚', pos_ma),
                       ('MA15+底部', pos_b),
                       ('MA15+顶部(报告口径)', pos_tA),
                       ('MA15+底部+顶部(报告口径)', pos_ba)]:
        rows.append(stat_row(label, ret, pos))
    df_s = pd.DataFrame(rows)
    df_s.to_csv(HERE.parent / 'out_wp_strat.csv', index=False)
    print('\n=== 策略对比（全样本）===')
    print(df_s[['strategy', 'ann', 'vol', 'sharpe', 'mdd', 'calmar', 'pos_share', 'switches']]
          .to_string(index=False, float_format=lambda x: f'{x:.3f}'))
    # 至研报止点
    rows_e = [stat_row(r['strategy'], ret, pos, hi=i_end) for r, pos in
              zip(rows, [pos_bh, pos_ma, pos_b, pos_tA, pos_ba])]
    df_se = pd.DataFrame(rows_e)
    df_se.to_csv(HERE.parent / 'out_wp_strat_202607.csv', index=False)
    print('\n=== 策略对比（2016-12-27 ~ 2026-07-20，研报止点）===')
    print(df_se[['strategy', 'ann', 'vol', 'sharpe', 'mdd', 'calmar', 'pos_share', 'switches']]
          .to_string(index=False, float_format=lambda x: f'{x:.3f}'))

    # ---- 3. 年度收益 -------------------------------------------------------
    yr_rows = []
    yrs = sorted(d['date'].dt.year.unique())
    poses = {'买入持有': pos_bh, 'MA15': pos_ma, 'MA15+底部': pos_b,
             'MA15+顶部': pos_tA, 'MA15+底+顶': pos_ba}
    for y in yrs:
        i0 = int(np.where(d['date'].dt.year == y)[0][0])
        i1 = int(np.where(d['date'].dt.year == y)[0][-1]) + 1
        rec = {'year': y}
        for k, p in poses.items():
            rec[k] = perf(ret, p, lo=i0, hi=i1)['ann'] * 100
        rec['n_days'] = i1 - i0
        yr_rows.append(rec)
    df_y = pd.DataFrame(yr_rows)
    df_y.to_csv(HERE.parent / 'out_wp_year.csv', index=False)
    print('\n=== 分年度收益 % ===')
    print(df_y.to_string(index=False, float_format=lambda x: f'{x:.1f}'))

    # ---- 4. 顶部多口径对照 ------------------------------------------------
    tvs = top_variants(d)
    top_rows = []
    f10_all = d['close'].shift(-10) / d['close'] - 1
    seg_stats = {}
    for nm, s in tvs.items():
        s = s.fillna(False)
        arr = s.to_numpy()
        idx = np.where(arr)[0]
        # 触发段
        segs = []
        if len(idx):
            st = idx[0]; pr = idx[0]
            for i in idx[1:]:
                if i != pr + 1:
                    segs.append((st, pr)); st = i
                pr = i
            segs.append((st, pr))
        f10 = f10_all.to_numpy()[idx]
        f10 = f10[np.isfinite(f10)]
        pos_top = state_machine(d, top=s)
        pos_combo = state_machine(d, bot=d['bot'], top=s)
        s_top = perf(ret, pos_top)
        s_combo = perf(ret, pos_combo)
        top_rows.append(dict(top=nm, days=int(arr.sum()), segs=len(segs),
                             fwd10_mean=round(np.nanmean(f10) * 100, 2) if len(f10) else np.nan,
                             fwd10_win=round(np.nanmean(f10 > 0) * 100, 1) if len(f10) else np.nan,
                             only_top_ann=s_top['ann'] * 100, only_top_sh=s_top['sharpe'],
                             only_top_mdd=s_top['mdd'] * 100,
                             combo_ann=s_combo['ann'] * 100, combo_sh=s_combo['sharpe'],
                             combo_mdd=s_combo['mdd'] * 100, combo_cal=s_combo['calmar']))
        seg_stats[nm] = segs
    df_t = pd.DataFrame(top_rows)
    df_t.to_csv(HERE.parent / 'out_wp_top.csv', index=False)
    print('\n=== 顶部信号多口径（无条件 10 日均值 %+.2f%%，胜率 %.1f%%）==='
          % (np.nanmean(f10_all) * 100, np.nanmean(f10_all > 0) * 100))
    print(df_t.to_string(index=False, float_format=lambda x: f'{x:.2f}'))

    # 顶部信号的条件检验：高位样本内 触发 vs 非触发；MA15 满仓内 触发 vs 非触发
    mx5 = d['diffusion'].rolling(5).max()
    hi = mx5 >= 0.85
    ma_on = d['close'] > d['ma15']
    cond = []
    for nm, base in [('高位样本内(diff5日峰≥0.85)', hi),
                     ('MA15 满仓日', ma_on),
                     ('全样本', pd.Series(True, index=d.index))]:
        for lab, m in [('触发', base & d['top_A'].astype(bool)),
                       ('非触发', base & (~d['top_A'].astype(bool)))]:
            v = f10_all[m]
            cond.append(dict(sample=nm, group=lab, n=int(m.sum()),
                             fwd10_mean=round(float(np.nanmean(v)) * 100, 2),
                             fwd10_win=round(float(np.nanmean(v > 0)) * 100, 1)))
    df_c = pd.DataFrame(cond)
    df_c.to_csv(HERE.parent / 'out_wp_top_cond.csv', index=False)
    print('\n=== 顶部信号条件检验（触发日 10 日后收益 vs 同条件非触发）===')
    print(df_c.to_string(index=False))

    # 顶部口径 A 的触发段（供报告列举）
    segs = seg_stats['A_报告口径']
    print('\nA 口径触发段（前后各 1 日）:')
    for st, en in segs[-8:]:
        print('  ', d.date.iloc[st].date(), '~', d.date.iloc[en].date(),
              'diff', round(d.diffusion.iloc[st], 3), '->', round(d.diffusion.iloc[en], 3),
              'fwd10 %.1f%%' % (f10_all.iloc[en] * 100))
    # 2024-12-13 案例日
    k = d.index[d.date == '2024-12-13']
    if len(k):
        i = k[0]
        print(f'\n2024-12-13: diffusion {d.diffusion.iloc[i-1]:.3f}->{d.diffusion.iloc[i]:.3f}, '
              f'fb {d.flow_breadth.iloc[i]:.3f}, fs {d.flow_strength.iloc[i]*100:.2f}%, '
              f'top_A={bool(d.top_A.iloc[i])}')

    # ---- 5. MA 参数遍历 -----------------------------------------------------
    ma_rows = []
    for w in (5, 10, 15, 20, 30):
        ma = d['close'].rolling(w).mean()
        sig = (d['close'] > ma).fillna(False)
        p = np.r_[0.0, sig.to_numpy()[:-1].astype(float)]
        s = perf(ret, p)
        s['ma'] = w
        ma_rows.append(s)
    df_ma = pd.DataFrame(ma_rows)[['ma', 'ann', 'vol', 'sharpe', 'mdd', 'calmar', 'pos_share', 'switches']]
    df_ma.to_csv(HERE.parent / 'out_wp_ma.csv', index=False)
    print('\n=== MA 参数遍历 ===')
    print(df_ma.to_string(index=False, float_format=lambda x: f'{x:.3f}'))


if __name__ == '__main__':
    main()
