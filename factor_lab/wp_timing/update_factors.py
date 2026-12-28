#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""微盘择时因子日更：每日 15:10 用收盘快照补当日一行

huafu_factors.csv 原来是研究时一次性算的（sprint_huafu.build_factors）：
  - close 来自 wp_index.csv（韭圈儿 8841431）+ wind_8841431_1y.csv（近 1 年真 OHLC）
  - diffusion 来自 stocks.db 全历史
  - 资金流来自 sina_flow.npz（十年一次性抓的新浪 netamount）
这三样都是静态快照，日更没接。现在改成每天用 report_daily 抓的收盘快照增量补
（不需要再手工跑任何外部数据源）：

  8841431 close        wind_1y 真值 > 韭圈儿真值 > 自编 400 等权当日涨跌递推
  8841431 high/low     wind_1y 真值 > 成分 high/settlement、low/settlement 等权比 × 昨收
  扩散（20 日收益>0 占比）  fetch_microcap：stocks.db 历史 + 今日全 A 快照收盘
  资金流（广度/净流入率）    fetch_microcap：新浪 400 只 netamount（当日）
  大小盘 19 日收益差         fetch_indices：沪深300 − 中证2000（今日）
  其余（MA/RSI/DD/ATR 汇总） 当日行补齐后在整表上重算（与 sprint_huafu 同一公式）

之前用等权递推补的 close，等韭圈儿拿到真值后会自动校准（只改 close 与 close 派生列）。
产出（幂等，重跑覆盖当日行）：huafu_factors.csv、huafu_signals.csv、flow_proxy.csv、
wp_index.csv。
"""
from __future__ import annotations

from datetime import date as Date
from pathlib import Path

import numpy as np
import pandas as pd
import requests

import sprint_huafu as sp

HERE = Path(__file__).parent
FACT = HERE / "huafu_factors.csv"
SIG = HERE / "huafu_signals.csv"
FLOW = HERE / "flow_proxy.csv"
WPI = HERE / "wp_index.csv"
WIND1Y = HERE / "wind_8841431_1y.csv"

WP_CLOSE_URL = ("https://ai2.jiucaishuo.com/api/index-valuation/history"
                "?code=8841431.WI&metric=close&years2=10")


def fetch_wp_close(timeout: int = 15) -> pd.Series | None:
    """韭圈儿 8841431 收盘（可能只到 T-1，也可能已到当日）。失败返回 None。"""
    try:
        r = requests.get(WP_CLOSE_URL, timeout=timeout)
        r.raise_for_status()
        j = r.json()
        s = pd.Series({x["date"]: float(x["close"]) for x in j["series"]}, dtype=float)
        s.index = pd.to_datetime(s.index)
        return s.sort_index()
    except Exception:  # noqa: BLE001
        return None


def _merge_wp_index(cs: pd.Series) -> None:
    """把韭圈儿最新收盘并回 wp_index.csv（与 update_wp_index.py 同一格式）。"""
    if WPI.exists():
        old = pd.read_csv(WPI, parse_dates=["date"]).set_index("date")
        out = pd.concat([old[~old.index.isin(cs.index)], cs.to_frame("close")]).sort_index()
    else:
        out = cs.to_frame("close")
    out.index.name = "date"
    out.to_csv(WPI)


def _recompute_close_cols(f: pd.DataFrame) -> None:
    """按 close 全表重算 close 派生列（与 sprint_huafu.build_factors 同公式）。"""
    c = f["close"]
    f["ret"] = c.pct_change()
    f["ma15"] = c.rolling(15).mean()
    f["ma20"] = c.rolling(20).mean()
    f["dd60"] = c / c.rolling(60).max() - 1
    f["dev20"] = c / f["ma20"] - 1
    f["dev15"] = c / f["ma15"] - 1
    f["rsi7"] = sp.rsi_wilder(c, 7)
    f["ret5"] = c / c.shift(5) - 1


def update_daily(d: Date, micro: dict, idx: pd.DataFrame,
                 refresh_index: bool = True) -> dict:
    """补当日因子行 / 信号行 / 资金流行。micro 来自 report_daily.fetch_microcap，
    idx 来自 report_daily.fetch_indices（末行须为当日）。"""
    ts = pd.Timestamp(d)
    f = pd.read_csv(FACT, parse_dates=["date"]).set_index("date")
    f = f[f.index < ts]                       # 幂等：先删当日（及之后）的桩行

    # ---- 1) 8841431 收盘：Wind 1y 真值 / 韭圈儿真值 / 等权递推 ----
    cs = fetch_wp_close() if refresh_index else None
    if cs is not None:
        _merge_wp_index(cs)
    w = (pd.read_csv(WIND1Y, parse_dates=["date"]).set_index("date")
         if WIND1Y.exists() else None)

    calibrated: list[str] = []
    if cs is not None:
        # 校准只针对 Wind 1y 覆盖范围之后的日子（之前用 Wind 真值，韭圈儿偶有缺日
        # 顺延填充，如 2026-06-18，不能拿它覆盖真值）；等权递推补的日子拿到真值就改回
        cutoff = w.index.max() if (w is not None and len(w)) else f.index.min() - pd.Timedelta(days=1)
        common = f.index[f.index > cutoff].intersection(cs.index)
        if len(common):
            rel = (f.loc[common, "close"] - cs.reindex(common)).abs() / cs.reindex(common)
            fix = rel[rel > 1e-4].index
            if len(fix):
                f.loc[fix, "close"] = cs.reindex(fix).to_numpy()
                _recompute_close_cols(f)
                calibrated = [str(x.date()) for x in fix]

    prev_c = float(f["close"].iloc[-1])
    if w is not None and ts in w.index and pd.notna(w.at[ts, "close"]):
        close_t, close_src = float(w.at[ts, "close"]), "wind_1y"
    elif cs is not None and ts in cs.index:
        close_t, close_src = float(cs.loc[ts]), "jiuquan"
    else:
        close_t, close_src = prev_c * (1 + float(micro["eq_ret"])), "eq400"

    # ---- 2) high / low：Wind 1y 真值 / 成分振幅比 × 昨收 ----
    if w is not None and ts in w.index and pd.notna(w.at[ts, "high"]):
        high_t, low_t, hsrc = float(w.at[ts, "high"]), float(w.at[ts, "low"]), "wind_1y"
    else:
        high_t = prev_c * float(micro.get("hi_ratio", np.nan))
        low_t = prev_c * float(micro.get("lo_ratio", np.nan))
        hsrc = "snap_ratio"
    if not np.isfinite(high_t):
        high_t = close_t
    if not np.isfinite(low_t):
        low_t = close_t
    high_t = max(high_t, close_t)
    low_t = min(low_t, close_t)

    # ---- 3) 大小盘 19 日收益差（沪深300 − 中证2000）----
    if idx is None or pd.Timestamp(str(idx.index[-1])) != ts:
        raise ValueError(f"update_daily: idx 末行不是 {d}，传 fetch_indices() 的结果")
    idx = idx.copy()
    idx.index = pd.to_datetime(idx.index)
    c3, c2 = idx["沪深300"], idx["中证2000"]
    r19 = (c3 / c3.shift(19) - 1) - (c2 / c2.shift(19) - 1)
    style_spread = float(r19.iloc[-1])
    style_ma5 = float(r19.rolling(5).mean().iloc[-1])

    # ---- 4) 拼当日行 ----
    row = {k: np.nan for k in f.columns}
    row.update({
        "close": close_t, "high": high_t, "low": low_t,
        "diffusion": float(micro["diffusion"]), "amt_sum": float(micro["amt_sum"]),
        "flow_breadth": float(micro["flow_breadth"]),
        "main_net_ratio": float(micro["main_net_ratio"]),
        "style_spread": style_spread, "style_ma5": style_ma5,
    })
    f = pd.concat([f, pd.DataFrame([row], index=pd.DatetimeIndex([ts], name="date"))])

    # ---- 5) 整表重算（与 sprint_huafu 同公式；当日行由此补齐）----
    _recompute_close_cols(f)
    prev = f["close"].shift(1)
    tr = pd.concat([f["high"] - f["low"], (f["high"] - prev).abs(),
                    (f["low"] - prev).abs()], axis=1).max(axis=1)
    f["atr20"] = tr.rolling(20).mean()

    f["diff_max20"] = f["diffusion"].rolling(20).max()
    f["diff_chg5"] = f["diffusion"] - f["diffusion"].shift(5)
    # diffusion_ma15 是 panel_v2_full 的口径（正文备选，不参与信号），保持为空

    fb, mnr = f["flow_breadth"], f["main_net_ratio"]
    f["fb_2d"] = fb.rolling(2).mean()
    f["fb_imp"] = fb - fb.rolling(5).mean().shift(1)
    f["mnr_2d"] = mnr.rolling(2).mean()
    f["fb_chg5"] = fb.rolling(5).mean() - fb.rolling(5).mean().shift(5)
    f["mnr_chg5"] = mnr.rolling(5).mean() - mnr.rolling(5).mean().shift(5)

    f.to_csv(FACT)

    # ---- 6) 信号行（sprint_huafu.add_signals 原样重算整表）----
    sg = sp.add_signals(f)
    sg.to_csv(SIG)

    # ---- 7) flow_proxy 当日行（report_daily 读它当"昨日"锚点）----
    fp = pd.read_csv(FLOW, index_col=0, parse_dates=True)
    fp = fp[fp.index < ts]
    fr = {
        "fb": float(fb.iloc[-1]), "fb_2d": float(f["fb_2d"].iloc[-1]),
        "fb_ma5_prev": float(fb.iloc[-6:-1].mean()), "fb_imp": float(f["fb_imp"].iloc[-1]),
        "mnr": float(mnr.iloc[-1]), "mnr_2d": float(f["mnr_2d"].iloc[-1]),
        "fb_chg5": float(f["fb_chg5"].iloc[-1]), "mnr_chg5": float(f["mnr_chg5"].iloc[-1]),
    }
    fp = pd.concat([fp, pd.DataFrame([fr], index=pd.DatetimeIndex([ts]))])
    fp.index.name = None
    fp.to_csv(FLOW)

    last = sg.iloc[-1]
    return {
        "close": close_t, "close_src": close_src, "high": high_t, "low": low_t, "hl_src": hsrc,
        "diffusion": float(f["diffusion"].iloc[-1]), "diff_max20": float(f["diff_max20"].iloc[-1]),
        "fb_2d": float(f["fb_2d"].iloc[-1]), "fb_imp": float(f["fb_imp"].iloc[-1]),
        "mnr_2d": float(f["mnr_2d"].iloc[-1]),
        "top_trigger": bool(last["top_trigger"]), "bottom_trigger": bool(last["bottom_trigger"]),
        "crisis_trigger": bool(last["crisis_trigger"]),
        "calibrated": calibrated,
    }


if __name__ == "__main__":
    # 单独调试：只补因子行（复用 report_daily 的抓取）
    import sys
    sys.path.insert(0, str(HERE))
    import report_daily as rd

    d = (rd.datetime.strptime(sys.argv[1], "%Y-%m-%d").date()
         if len(sys.argv) > 1 else Date.today())
    snap = rd.fetch_all_a()
    micro = rd.fetch_microcap(snap, d)
    idx = rd.fetch_indices()
    print(update_daily(d, micro, idx))
