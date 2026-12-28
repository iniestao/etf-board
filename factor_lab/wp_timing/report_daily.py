#!/usr/bin/env python3
"""收盘快照 → 市场日报数字底稿

不依赖 GitHub Actions 的盘后流水线：收盘后直接抓公开行情快照，
当天 15:10 左右即可跑（WorkBuddy 定时任务的第一步）。
输出 dist/report/<date>.json 的数字部分；文字（3 条要点 + 各栏目结论）
由 WorkBuddy 读取底稿后写入同一份 JSON 的 text 字段。

"板块与情绪"一栏会优先并入 A 股短线复盘（a-share-warplan-review）当天的
rv_payload.json（--review 指定，或默认在仓库/上级目录的 daily-review/_data 下找）；
找不到就用自己的涨跌停池兜底，并在 review 字段留空。

用法：
  python3 report_daily.py                 # 用今天（交易日）
  python3 report_daily.py --date 2026-12-28
  python3 report_daily.py --review ../daily-review/_data/rv_payload.json
  python3 report_daily.py --no-write      # 只打印摘要
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date as Date, datetime
from pathlib import Path

import numpy as np
import pandas as pd
import requests

HERE = Path(__file__).resolve().parent
BOARD = HERE.parent.parent
OUT_DIR = BOARD / "dist" / "report"

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
IDX = {
    "上证指数": "sh000001",
    "深证成指": "sz399001",
    "创业板指": "sz399006",
    "科创50": "sh000688",
    "沪深300": "sh000300",
    "中证500": "sh000905",
    "中证1000": "sh000852",
    "中证2000": "932000.CSI",
    "北证50": "bj899050",
}


def session():
    s = requests.Session()
    s.headers.update({"User-Agent": UA, "Referer": "https://finance.sina.com.cn/"})
    return s


S = session()


def _get(url, timeout=15, retries=2, **kw):
    last = None
    for _ in range(retries + 1):
        try:
            r = S.get(url, timeout=timeout, **kw)
            if r.status_code == 200:
                return r
            last = RuntimeError(f"HTTP {r.status_code}")
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(0.4)
    raise last  # type: ignore[misc]


# ---------------------------------------------------------------- 行情快照
def fetch_all_a() -> pd.DataFrame:
    """新浪全 A 快照（约 53 页 × 100 只，2~3 秒）。"""
    rows, page = [], 1
    while page <= 80:
        u = ("https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/"
             f"Market_Center.getHQNodeData?page={page}&num=100&sort=symbol&asc=1&node=hs_a"
             "&symbol=&_s_r_a=page")
        arr = None
        for attempt in range(4):
            try:
                r = _get(u)
                arr = json.loads(r.text) if r.text.strip() else None
                if arr is not None:
                    break
            except Exception:  # noqa: BLE001
                pass
            time.sleep(0.5 * (attempt + 1))
        if not arr:
            if page == 1:
                raise RuntimeError("新浪全A快照为空（可能被限流）")
            break
        rows += arr
        if len(arr) < 100:
            break
        page += 1
        time.sleep(0.03)
    df = pd.DataFrame(rows)
    for c in ["trade", "changepercent", "volume", "amount", "mktcap", "nmc"]:
        df[c] = pd.to_numeric(df[c], errors="coerce")
    df = df[df["trade"] > 0].reset_index(drop=True)
    # 与看板 mkt_hist 同口径：剔除北交所（流动性与涨跌幅规则不同）
    df = df[~df["symbol"].astype(str).str.startswith("bj")].reset_index(drop=True)
    return df


def fetch_indices() -> pd.DataFrame:
    """宽基指数近 30 日收盘（新浪 kline；中证 2000 走韭圈儿）。"""
    out = {}
    for name, sym in IDX.items():
        if sym.endswith(".CSI"):
            u = f"https://ai2.jiucaishuo.com/api/index-valuation/history?code={sym}&metric=close&years2=2"
            j = _get(u).json()
            out[name] = pd.Series({x["date"]: x["close"] for x in j["series"]}, dtype=float)
            continue
        u = ("https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData"
             f"?symbol={sym}&scale=240&ma=no&datalen=40")
        j = json.loads(_get(u).text)
        out[name] = pd.Series({x["day"][:10]: float(x["close"]) for x in j}, dtype=float)
    return pd.DataFrame(out).sort_index()


def fetch_industry() -> pd.DataFrame:
    r = _get("https://vip.stock.finance.sina.com.cn/q/view/newSinaHy.php")
    body = r.text[r.text.index("{"): r.text.rindex("}") + 1]
    rows = []
    for v in json.loads(body).values():
        p = v.split(",")
        rows.append({"name": p[1], "n": int(p[2]), "pct": float(p[5]),
                     "amount": float(p[6]), "leader": p[9] if len(p) > 9 else ""})
    return pd.DataFrame(rows)


def fetch_etf() -> pd.DataFrame:
    rows, page = [], 1
    while page <= 20:
        u = ("https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/"
             f"Market_Center.getHQNodeData?page={page}&num=100&sort=amount&asc=0&node=etf_hq_fund")
        arr = None
        for attempt in range(4):
            try:
                t = _get(u).text.strip()
                arr = json.loads(t) if t else None
                if arr is not None:
                    break
            except Exception:  # noqa: BLE001
                pass
            time.sleep(0.6 * (attempt + 1))
        if not arr:
            if page == 1:
                raise RuntimeError("新浪 ETF 快照为空（可能被限流）")
            break
        rows += arr
        if len(arr) < 100:
            break
        page += 1
        time.sleep(0.05)
    df = pd.DataFrame(rows)
    df["amount"] = pd.to_numeric(df["amount"], errors="coerce")
    df["changepercent"] = pd.to_numeric(df["changepercent"], errors="coerce")
    df["trade"] = pd.to_numeric(df["trade"], errors="coerce")
    return df


# ------------------------------------------------ 板块地图口径（与看板 page.js 一致）
SEC_GROUPS = [
    ("A股", "a", [
        ("半导体", ["半导体", "芯片", "集成电路", "存储", "光刻", "晶圆", "封测"]),
        ("电子", ["消费电子", "面板", "PCB", "元件", "光学", "安防", "物联网", "电子"]),
        ("通信", ["通信", "5G", "光模块", "光通信", "CPO", "运营商", "电信"]),
        ("传媒", ["传媒", "游戏", "影视", "动漫", "出版", "广告", "院线", "文化"]),
        ("计算机", ["软件", "计算机", "信息技术", "信创", "云计算", "大数据", "网络安全",
                    "数字经济", "金融科技", "操作系统", "数据库", "工业互联网"]),
        ("人工智能", ["人工智能", "算力", "数据中心", "AI"]),
        ("医药", ["医药", "医疗", "生物", "创新药", "疫苗", "中药", "器械", "健康", "制药"]),
        ("汽车", ["汽车", "智能驾驶", "汽零"]),
        ("光伏", ["光伏", "太阳能"]),
        ("电池储能", ["电池", "储能", "锂"]),
        ("新能源", ["新能源", "风电", "核电", "氢", "碳中和", "低碳"]),
        ("军工", ["军工", "航天", "航空", "国防", "卫星", "兵器", "船舶"]),
        ("金融", ["证券", "银行", "保险", "金融", "非银", "券商"]),
        ("消费", ["食品", "饮料", "白酒", "消费", "家电", "家用电器", "旅游", "零售", "美容",
                  "纺织", "酒店", "免税", "轻工", "家居", "酒"]),
        ("农业", ["农业", "畜牧", "养殖", "粮食", "种植", "饲料", "农牧渔", "种业"]),
        ("资源", ["有色", "煤炭", "石油", "天然气", "石化", "稀土", "稀有金属", "矿业",
                  "能源", "黄金", "油气"]),
        ("材料", ["化工", "钢铁", "建材", "水泥", "玻璃", "新材料"]),
        ("机械", ["机械", "工程机械", "机床", "机器人", "工业", "制造", "装备", "电网",
                  "电力设备", "工业母机"]),
        ("地产基建", ["地产", "基建", "建筑"]),
        ("公用环保", ["电力", "公用", "水务", "环保", "燃气", "运输", "物流", "港口", "高速",
                      "交运", "航运"]),
    ]),
    ("港股", "hk", [
        ("港股互联网", ["互联网", "中国互联网", "电商"]),
        ("港股医药", ["医药", "医疗", "生物", "创新药", "疫苗", "中药", "器械", "健康"]),
        ("港股科技", ["科技", "信息技术", "半导体", "芯片", "软件", "云计算", "通信"]),
        ("港股金融", ["金融", "银行", "保险", "证券", "非银"]),
        ("港股消费", ["消费", "食品", "饮料", "家电", "旅游", "零售", "美容"]),
        ("港股汽车", ["汽车", "汽零"]),
        ("港股红利", ["红利", "高股息", "股息", "低波"]),
        ("港股地产", ["地产", "建筑", "基建"]),
    ]),
    ("跨境", "x", [
        ("中韩半导体", ["中韩"]),
        ("美国", ["纳斯达克", "纳指", "标普500", "标准普尔", "标普油气", "S&P", "MSCIUSA",
                  "美国", "美股", "道琼斯"]),
        ("日本", ["日经", "东京", "日本", "东证"]),
        ("德国", ["德国", "法兰克福", "DAX"]),
        ("欧洲", ["法国", "欧洲", "英国", "意大利", "西班牙", "荷兰"]),
        ("东南亚", ["东南亚", "越南", "泰国", "印尼", "马来西亚", "新加坡"]),
        ("印度", ["印度"]),
        ("沙特", ["沙特"]),
        ("巴西", ["巴西"]),
        ("韩国", ["韩国", "中韩"]),
        ("全球", ["全球", "海外", "亚太", "世界", "亚洲", "新兴市场"]),
    ]),
]
SEC_HK = ["恒生", "港股通", "港股", "中概", "中国互联网", "香港", "H股", "港币"]
SEC_COMMOD = ["黄金9999", "上海金", "白银", "原油", "豆粕", "商品"]
SEC_FIX = [("卫星", "军工"), ("商业航天", "军工")]


def sec_cell(ix: str):
    """跟踪指数名 → (分组, 格子)。复刻看板 secClass 的顺序与纠偏。"""
    if not ix:
        return None
    probe = ix.replace("恒生A股", "")
    if any(w in probe for w in SEC_COMMOD):
        return None
    is_hk = any(w in probe for w in SEC_HK)
    for code in (["hk"] if is_hk else ["x", "a"]):
        gname, _, defs = next(g for g in SEC_GROUPS if g[1] == code)
        for w, cell in SEC_FIX:
            if w in probe:
                for d in defs:
                    if d[0] == cell:
                        return (gname, cell)
        for cell, ws in defs:
            if any(w in probe for w in ws):
                return (gname, cell)
    return None


ETH_EX = r"债|日利|添益|货币|短融|理财|国开|政金|融资|融券|保证金"


def _equity(etf: pd.DataFrame) -> pd.DataFrame:
    eq = etf[~etf["name"].str.contains(ETH_EX, na=False)].copy()
    eq = eq[~(eq["name"].str.contains("现金") & ~eq["name"].str.contains("现金流"))]
    for c in ["amount", "changepercent", "trade"]:
        eq[c] = pd.to_numeric(eq[c], errors="coerce")
    return eq


def _fmt_pool_item(r, with_pos=True):
    r = r._asdict() if hasattr(r, "_asdict") else dict(r)
    d = {"code": r["code"], "name": r["name"], "chg": float(r["changepercent"]),
         "amount": float(r["amount"])}
    if with_pos and pd.notna(r.get("pos")):
        d["pos"] = round(float(r["pos"]), 1)
    return d


def etf_board(etf: pd.DataFrame) -> dict:
    """ETF 全景：涨跌结构 + 位置诊断 + 异动 + 赛道 + 估值分位 + 份额。

    位置/突破类全部拿「T-1 收盘基线（dist/etf_base.json，锚点不含今天）」对
    今天收盘价，与看板 盯市提醒 同一口径：181 只同指数去重代表，20 日均额≥5000 万。
    异动阈值也沿用看板：放量 ≥1.3x（显著 ≥1.5x）、成交额≥1 亿、涨跌≥1%。
    """
    eq = _equity(etf)
    out: dict = {"n": int(len(eq))}
    chg_ok = eq["changepercent"].notna()
    out["equity_amount"] = float(eq["amount"].sum())
    out["total_amount"] = float(etf["amount"].sum())
    out["breadth"] = {
        "up": int((eq["changepercent"] > 0).sum()),
        "down": int((eq["changepercent"] < 0).sum()),
        "flat": int((eq["changepercent"] == 0).sum()),
        "median": float(eq.loc[chg_ok, "changepercent"].median()),
    }

    pool = None
    base_d = None
    try:
        bj = json.loads((BOARD / "dist" / "etf_base.json").read_text())
        base_d = bj.get("d")
        base = pd.DataFrame(bj["data"], columns=bj["f"])
        for c in bj["f"]:
            base[c] = pd.to_numeric(base[c], errors="coerce")
        base["code"] = bj["c"]
        base["amt20"] = base["amt20"] * 1e4  # 万元 → 元
        p = eq.merge(base, on="code", how="inner")
        p["pos"] = (p["trade"] - p["lo250"]) / (p["hi250"] - p["lo250"]).replace(0, np.nan) * 100
        p["vr"] = p["amount"] / p["amt20"].replace(0, np.nan)
        p["above_ma20"] = p["trade"] > p["ma20"]
        p["pre_above"] = p["prev"] > p["ma20"]

        def _streak(r):
            s = r["streak"] if pd.notna(r["streak"]) else 0
            if r["changepercent"] > 0:
                return s + 1 if s > 0 else 1
            if r["changepercent"] < 0:
                return s - 1 if s < 0 else -1
            return 0

        p["st2"] = p.apply(_streak, axis=1)
        pool = p
        out["pool"] = {
            "date": base_d, "n": int(len(p)),
            "median": round(float(p["pos"].median()), 1),
            "high": int((p["pos"] > 80).sum()), "low": int((p["pos"] < 20).sum()),
            "hi250": int((p["trade"] > p["hi250"]).sum()),
            "lo250": int((p["trade"] < p["lo250"]).sum()),
            "hi20": int((p["trade"] > p["up20"]).sum()),
            "lo20": int((p["trade"] < p["dn20"]).sum()),
            "ma20_above": int(p["above_ma20"].sum()),
            "ma20_up": int((~p["pre_above"] & p["above_ma20"]).sum()),
            "ma20_dn": int((p["pre_above"] & ~p["above_ma20"]).sum()),
            "streak_up": int((p["st2"] >= 3).sum()),
            "streak_dn": int((p["st2"] <= -3).sum()),
            "vr13": int((p["vr"] >= 1.3).sum()),
            "vr15": int((p["vr"] >= 1.5).sum()),
        }
    except Exception:  # noqa: BLE001
        pool = None

    # 异动清单（与看板「今日异动」同口径的门槛）
    ev: dict = {}
    big = eq[eq["amount"] >= 1e8].dropna(subset=["changepercent"])
    ev["gainers"] = [_fmt_pool_item(r, False) for r in
                     big.sort_values("changepercent", ascending=False).head(5).itertuples()]
    ev["losers"] = [_fmt_pool_item(r, False) for r in
                    big.sort_values("changepercent").head(5).itertuples()]

    if pool is not None:
        vol = pool[(pool["vr"] >= 1.3) & (pool["amount"] >= 1e8)].sort_values(
            "vr", ascending=False)
        ev["volume"] = []
        for r in vol.head(6).itertuples():
            d = _fmt_pool_item(r._asdict())
            d["vr"] = round(float(r.vr), 2)
            d["pos"] = round(float(r.pos), 1)
            ev["volume"].append(d)
        ev["hi250"] = [_fmt_pool_item(r._asdict()) for r in pool[pool["trade"] > pool["hi250"]]
                       .sort_values("amount", ascending=False).head(5).itertuples()]
        ev["lo250"] = [_fmt_pool_item(r._asdict()) for r in pool[pool["trade"] < pool["lo250"]]
                       .sort_values("amount", ascending=False).head(5).itertuples()]
        ev["hi20"] = [_fmt_pool_item(r._asdict()) for r in pool[pool["trade"] > pool["up20"]]
                      .sort_values("amount", ascending=False).head(6).itertuples()]
        ev["ma20_dn"] = [_fmt_pool_item(r._asdict()) for r in pool[pool["pre_above"] & ~pool["above_ma20"]]
                         .sort_values("amount", ascending=False).head(5).itertuples()]
        ev["streak_dn"] = [_fmt_pool_item(r._asdict()) for r in pool[pool["st2"] <= -3]
                           .sort_values("amount", ascending=False).head(5).itertuples()]
    out["events"] = ev

    # 赛道（板块地图口径）：同指数去重 → 归类 → 成交额加权涨跌
    try:
        im = json.loads((BOARD / "pipeline" / "index_map.json").read_text())["map"]
        eq2 = eq.copy()
        eq2["ix"] = eq2["code"].map(lambda c: (im.get(c) or {}).get("idx") or "")
        eq2.loc[eq2["ix"] == "", "ix"] = eq2.loc[eq2["ix"] == "", "name"]
        d1 = eq2.sort_values("amount", ascending=False).drop_duplicates("ix")
        d1["cell"] = d1["ix"].map(sec_cell)
        d1 = d1.dropna(subset=["cell"])
        d1["cellk"] = d1["cell"].map(lambda x: x[1])
        g = d1.groupby("cellk").apply(
            lambda s: pd.Series({
                "chg": float(np.average(s["changepercent"], weights=s["amount"]))
                if s["amount"].sum() > 0 else float("nan"),
                "amt": float(s["amount"].sum()), "n": int(len(s)),
                "med": float(s["changepercent"].median()),
            }), include_groups=False).reset_index()
        g = g[g["n"] >= 2].sort_values("chg")
        rows = [{"name": r.cellk, "chg": round(r.chg, 2), "amt": round(r.amt / 1e8, 1),
                 "n": int(r.n), "med": round(r.med, 2)} for r in g.itertuples()]
        out["groups"] = {"bottom": rows[:5], "top": rows[::-1][:5]}
    except Exception:  # noqa: BLE001
        out["groups"] = None

    # 估值分位（关联指数 5 年 PE 分位，来自 dist/idx_pe.json）
    try:
        pe = json.loads((BOARD / "dist" / "idx_pe.json").read_text())
        items = {x["c"]: x for x in pe["items"]}
        mp = pe.get("map") or {}
        eq3 = eq.copy()
        eq3["ixc"] = eq3["code"].map(lambda c: mp.get(c)).astype("object")
        eq3["p5"] = eq3["ixc"].map(lambda c: items.get(c, {}).get("p5") if isinstance(c, str) else None)
        eq3["ixname"] = eq3["ixc"].map(lambda c: items.get(c, {}).get("n") if isinstance(c, str) else None)
        u = eq3.dropna(subset=["p5"]).sort_values("amount", ascending=False).drop_duplicates("ixc")
        u = u[u["amount"] >= 1e8]
        lo = u[u["p5"] <= 20].sort_values("p5").head(5)
        hi = u[u["p5"] >= 80].sort_values("p5", ascending=False).head(5)
        out["valuation"] = {
            "date": pe.get("d"), "low_n": int((u["p5"] <= 20).sum()),
            "high_n": int((u["p5"] >= 80).sum()), "n": int(len(u)),
            "low": [{"name": r.name, "ix": r.ixname, "p5": float(r.p5)} for r in lo.itertuples()],
            "high": [{"name": r.name, "ix": r.ixname, "p5": float(r.p5)} for r in hi.itertuples()],
        }
    except Exception:  # noqa: BLE001
        out["valuation"] = None

    # 份额申赎（T-1，交易所盘后披露；只作为其中一条线）
    flow = {"date": None, "in": [], "out": []}
    try:
        sj = json.loads((BOARD / "dist" / "shares" / "last.json").read_text())
        flow["date"] = sj.get("d")
        nm = dict(zip(eq["code"], eq["name"]))
        amt_map = dict(zip(eq["code"], eq["amount"]))
        rows = []
        for code, net in (sj.get("f") or {}).items():
            if code not in nm or net is None or (amt_map.get(code) or 0) < 5e7:
                continue
            rows.append((code, nm[code], float(net)))
        rows.sort(key=lambda z: z[2])

        def with5(r):
            code, name, net = r
            try:
                v = json.loads((BOARD / "dist" / "shares" / f"{code}.json").read_text()).get("v") or []
                net5 = float(sum(x for x in v[-5:] if x is not None))
            except Exception:  # noqa: BLE001
                net5 = None
            return {"code": code, "name": name, "net": round(net, 1),
                    "net5": round(net5, 1) if net5 is not None else None}

        ins = [with5(r) for r in rows[::-1] if r[2] > 0][:4]
        outs = [with5(r) for r in rows if r[2] < 0][:4]
        flow["in"], flow["out"] = ins, outs
    except Exception:  # noqa: BLE001
        pass
    out["flow"] = flow
    return out


def fetch_pools(d: str) -> dict:
    """东财涨停/炸板/跌停池（d=YYYYMMDD）。"""
    out = {}
    for key, api in [("zt", "getTopicZTPool"), ("zb", "getTopicZBPool"), ("dt", "getTopicDTPool")]:
        u = (f"https://push2ex.eastmoney.com/{api}?ut=7eea3edcaed734bea9cbfc24409ed989"
             f"&dpt=wz.ztzt&Pageindex=0&pagesize=400&sort=fbt:asc&date={d}"
             "&fields=f12,f14,f2,f3,f8,f10,lbc,hybk")
        j = _get(u).json()
        data = j.get("data") or {}
        out[key] = {"count": int(data.get("tc") or 0), "pool": data.get("pool") or []}
    return out


def load_review(d: Date, path: str | None = None) -> dict | None:
    """读当天 A 股短线复盘的 rv_payload.json（六步法结论）。没有就返回 None。"""
    cands: list[Path] = []
    if path:
        cands.append(Path(path))
    env = os.environ.get("REVIEW_PAYLOAD")
    if env:
        cands.append(Path(env))
    cands += [BOARD / "dist" / "daily-review" / "_data" / "rv_payload.json",
              BOARD / "daily-review" / "_data" / "rv_payload.json",
              BOARD.parent / "daily-review" / "_data" / "rv_payload.json"]
    want = d.strftime("%Y%m%d")
    for c in cands:
        p = c
        if p.is_dir():
            for sub in (p / "_data" / "rv_payload.json", p / "rv_payload.json",
                        p / "daily-review" / "_data" / "rv_payload.json"):
                if sub.exists():
                    p = sub
                    break
            else:
                continue
        if not p.exists():
            continue
        try:
            j = json.loads(p.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            continue
        if str(j.get("date")) != want:
            continue
        prem = j.get("prem_stat") or {}
        return {
            "date": j.get("date"), "prev": j.get("prev"),
            "phase": j.get("phase"), "phase_desc": j.get("phase_desc"), "score": j.get("score"),
            "n_zt": j.get("n_zt"), "n_zb": j.get("n_zb"), "n_dt": j.get("n_dt"),
            "zb_rate": j.get("zb_rate"), "weak_rate": j.get("weak_rate"),
            "max_lbc": j.get("max_lbc"), "max_lbc_prev": j.get("max_lbc_prev"),
            "ladder": j.get("ladder") or [],
            "avg_fcr": j.get("avg_fcr"), "med_fcr": j.get("med_fcr"),
            "prem": {k: prem.get(k) for k in
                     ("n", "mean", "median", "red_rate", "advance", "advance_rate")},
            "themes": [{"name": t.get("name"), "n": t.get("n"), "fund": t.get("fund"),
                        "maxlbc": t.get("maxlbc")} for t in (j.get("themes") or [])[:5]],
            "high": [{"name": x.get("name"), "lbc": x.get("lbc"), "zdp": x.get("zdp"),
                      "reason": x.get("reason")} for x in (j.get("high") or [])[:3]],
            "lhb_net": (j.get("lhb_tot") or {}).get("net"),
            "notes": (j.get("notes") or [])[:8],
            "src": str(p),
        }
    return None


# ---------------------------------------------------------------- 微盘择时
def fetch_microcap(snap: pd.DataFrame, d: Date) -> dict:
    """自编 400 成分：等权涨跌、20 日收益扩散、当日新浪个股资金流广度。"""
    m = np.load(HERE / "members_v2.npz", allow_pickle=False)
    mdates = pd.to_datetime(m["dates"].astype(str))
    mem, codes = m["member"], m["codes"].astype(str)
    pos = int(np.searchsorted(mdates.values, np.datetime64(d))) - 1
    pos = max(pos, 0)
    sel = codes[mem[pos]]

    s = snap.set_index("code").reindex(sel)
    chg = pd.to_numeric(s["changepercent"], errors="coerce").to_numpy() / 100.0
    valid = np.isfinite(chg) & (s["trade"].to_numpy() > 0)
    eq_ret = float(np.nanmean(chg[valid]))
    amt_sum = float(np.nansum(s["amount"].to_numpy()[valid]))

    # 成分 high/low 相对昨收的等权比：没有 Wind 真 OHLC 时合成 8841431 的高低价
    hi = pd.to_numeric(s["high"], errors="coerce").to_numpy()
    lo = pd.to_numeric(s["low"], errors="coerce").to_numpy()
    st = pd.to_numeric(s["settlement"], errors="coerce").to_numpy()
    okhl = valid & np.isfinite(hi) & np.isfinite(lo) & np.isfinite(st) & (st > 0)
    hi_ratio = float(np.nanmean(hi[okhl] / st[okhl])) if okhl.any() else float("nan")
    lo_ratio = float(np.nanmean(lo[okhl] / st[okhl])) if okhl.any() else float("nan")

    def sym(c):
        return ("sh" if c[0] in "65" or c.startswith("9") else "sz") + c

    def flow_one(c):
        u = ("https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/"
             f"MoneyFlow.ssl_qsfx_zjlrqs?daima={sym(c)}&num=3")
        try:
            arr = json.loads(_get(u, timeout=12, retries=1).text)
            for x in arr:
                if x.get("opendate") == d.isoformat():
                    return float(x["netamount"])
        except Exception:  # noqa: BLE001
            pass
        return np.nan

    with ThreadPoolExecutor(max_workers=12) as ex:
        net = np.array(list(ex.map(flow_one, sel)))
    ok = np.isfinite(net)
    amt_arr = s["amount"].to_numpy()
    ok2 = ok & np.isfinite(amt_arr) & (amt_arr > 0)
    fb = float((net[ok] > 0).mean()) if ok.any() else float("nan")
    mnr = float(np.nansum(net[ok2]) / np.nansum(amt_arr[ok2])) if ok2.any() and np.nansum(amt_arr[ok2]) > 0 else float("nan")
    net_ok = net[ok2] if ok2.any() else np.array([])

    con = sqlite3.connect(HERE.parent / "stocks.db")
    q = "select code,date,close_adj from daily where code in (%s)" % ",".join("?" * len(sel))
    hist = pd.read_sql(q, con, params=list(sel))
    con.close()
    hist["date"] = pd.to_datetime(hist["date"])
    piv = hist.pivot(index="date", columns="code", values="close_adj").reindex(columns=sel)
    last_close = piv.iloc[-1]
    today_close = last_close * (1 + pd.Series(chg, index=sel).fillna(0))
    piv2 = pd.concat([piv, pd.DataFrame([today_close], index=[pd.Timestamp(d)])])
    r20 = piv2.iloc[-1] / piv2.iloc[-21] - 1
    diffusion = float((r20 > 0).mean())

    return {"n_member": int(valid.sum()), "eq_ret": eq_ret, "amt_sum": amt_sum,
            "hi_ratio": hi_ratio, "lo_ratio": lo_ratio,
            "flow_breadth": fb, "main_net_ratio": mnr,
            "net_sum": float(net_ok.sum()) if len(net_ok) else 0.0,
            "diffusion": diffusion, "flow_valid": int(ok.sum())}


def huafu_status(d: Date, micro: dict) -> dict:
    """读 huafu_factors.csv 的最新一行 + 今日微盘快照 → 状态/条件/关键位。"""
    f = pd.read_csv(HERE / "huafu_factors.csv", parse_dates=["date"]).set_index("date")
    if f.index[-1].date() < d:
        raise SystemExit(f"huafu_factors.csv 最新只到 {f.index[-1].date()}，先更新 Wind 指数")
    row = f.iloc[-1]
    c = float(row["close"])
    # 资金流三项直接取因子表当日行（update_factors 已按 sprint 公式算好，
    # 含今日 fb/mnr 的 2 日均值与 5 日改善，口径一致）
    fb, mnr = micro["flow_breadth"], micro["main_net_ratio"]
    fb_2d = float(row["fb_2d"])
    mnr_2d = float(row["mnr_2d"])
    fb_imp = float(row["fb_imp"])

    idx = fetch_indices()
    r19 = idx / idx.shift(19) - 1
    spread = (r19["沪深300"] - r19["中证2000"]) * 100
    style_ma5 = float(spread.rolling(5).mean().iloc[-1])
    confirm_n = 3 if style_ma5 <= 0 else 5

    h = f["high"]
    confirm_level = float(h.iloc[-confirm_n - 1:-1].max())   # 前 N 日盘中最高（不含当日）
    max60 = float(f["close"].tail(60).max())
    crisis_dd_level = max60 * 0.65
    crisis_dev_level = float(row["ma20"]) * 0.80
    ma15 = float(row["ma15"])
    dd60 = float(row["dd60"])
    dev20 = float(row["dev20"])
    rsi7 = float(row["rsi7"])
    ret5 = float(row["ret5"])
    oversold_now = (dd60 < -0.10) and (dev20 < -0.03) and (rsi7 <= 45)
    oversold_mem = bool(f.iloc[-10:].apply(
        lambda r: (r["dd60"] < -0.10) and (r["dev20"] < -0.03) and (r["rsi7"] <= 45), axis=1).any())
    funds_ok = (fb_2d >= 0.55) and (fb_imp >= 0.05) and (mnr_2d > 0)
    confirm_ok = c > confirm_level
    ret = float(row["ret"])
    crisis_ok = (crisis_dd_level >= c) and (crisis_dev_level >= c) and (rsi7 <= 30) and (ret >= 0.05)

    sig = pd.read_csv(HERE / "huafu_signals.csv", parse_dates=["date"]).set_index("date")
    # 与回测一致：触发后锁 10 个交易日，锁定期内的连续触发不重置起点
    tt = sig["top_trigger"].fillna(False).to_numpy()
    trig = []
    i = 0
    while i < len(tt):
        if tt[i]:
            trig.append(sig.index[i])
            i += 10
        else:
            i += 1
    last_top = trig[-1] if trig else None
    lock_left, lock_until, re_eval = 0, None, None
    cal = list(f.index)
    cur = cal[-1]
    holidays = {"2027-01-01"}
    while len(cal) < len(f.index) + 30:
        cur = cur + pd.Timedelta(days=1)
        if cur.weekday() < 5 and cur.date().isoformat() not in holidays:
            cal.append(cur)
    trade_dates = pd.DatetimeIndex(cal)
    if last_top is not None and last_top in trade_dates:
        ti = int(trade_dates.get_loc(last_top))
        ti_now = int(trade_dates.get_loc(pd.Timestamp(d)))
        last_lock_i = ti + 10 - 1
        if ti <= ti_now <= last_lock_i:
            lock_left = last_lock_i - ti_now + 1
            lock_until = trade_dates[last_lock_i].date().isoformat()
            re_eval = trade_dates[last_lock_i + 1].date().isoformat()

    if lock_left > 0:
        status, status_code = "空仓（顶部锁定）", "locked_top"
    elif c > ma15:
        status, status_code = "持有", "long"
    else:
        status, status_code = "空仓", "flat"

    return {
        "status": status, "status_code": status_code,
        "date": d.isoformat(),
        "index": {"name": "万得微盘股指数(8841431.WI)", "close": c, "ret": ret},
        "ma15": ma15, "ma20": float(row["ma20"]),
        "dist_ma15": c / ma15 - 1, "dd60": dd60, "dev20": dev20, "rsi7": rsi7, "ret5": ret5,
        "diffusion": micro["diffusion"],
        "flow_breadth": fb, "fb_2d": fb_2d, "fb_imp": fb_imp, "main_net_ratio": mnr, "mnr_2d": mnr_2d,
        "net_sum": micro["net_sum"], "amt_sum": micro["amt_sum"], "eq_ret": micro["eq_ret"],
        "style_ma5": style_ma5, "style_spread": float(spread.iloc[-1]), "confirm_n": confirm_n,
        "conditions": {
            "oversold": {"ok": bool(oversold_mem), "now": bool(oversold_now),
                         "dd60": dd60, "dev20": dev20, "rsi7": rsi7},
            "funds": {"ok": bool(funds_ok), "fb_2d": fb_2d, "fb_imp": fb_imp, "mnr_2d": mnr_2d},
            "confirm": {"ok": bool(confirm_ok), "level": confirm_level,
                        "need": confirm_level / c - 1},
            "crisis": {"ok": bool(crisis_ok), "dd_level": crisis_dd_level,
                       "dev_level": crisis_dev_level, "ret": ret},
        },
        "lock": {"triggered": last_top.date().isoformat() if last_top is not None else None,
                 "left": int(lock_left), "until": lock_until, "reeval": re_eval},
    }


# ---------------------------------------------------------------- 组装数字底稿
def build(d: Date, review_path: str | None = None) -> dict:
    ds = d.isoformat()
    ds_compact = d.strftime("%Y%m%d")
    t0 = time.time()

    snap = fetch_all_a()
    up = int((snap["changepercent"] > 0).sum())
    down = int((snap["changepercent"] < 0).sum())
    flat = int((snap["changepercent"] == 0).sum())
    amt_all = float(snap["amount"].sum())

    prev_mkt = {}
    try:
        mh = json.loads((BOARD / "dist" / "mkt_hist.json").read_text())
        prev_mkt = {"date": mh["d"][-1], "up": mh["u"][-1], "down": mh["w"][-1], "amt": mh["a"][-1]}
    except Exception:  # noqa: BLE001
        pass

    idx = fetch_indices()
    idx_last = idx.iloc[-1]
    idx_chg = (idx.iloc[-1] / idx.iloc[-2] - 1) * 100
    r19 = idx / idx.shift(19) - 1
    spread = (r19["沪深300"] - r19["中证2000"]) * 100

    ind = fetch_industry()
    etf = fetch_etf()
    etf_top = [{"code": r.code, "name": r.name, "chg": float(r.changepercent),
                "amount": float(r.amount)} for r in _equity(etf).head(6).itertuples()]
    etf_stats = etf_board(etf)
    etf_stats["top"] = etf_top

    pools = fetch_pools(ds_compact)
    lbc = pd.Series([x.get("lbc", 1) for x in pools["zt"]["pool"]], dtype=float)
    zt_max = int(lbc.max()) if len(lbc) else 0
    zt_top = [[x.get("n"), x.get("lbc")] for x in pools["zt"]["pool"] if x.get("lbc", 1) >= 3][:5]

    review = load_review(d, review_path)
    if review:
        # 复盘的涨跌停池与日报同源（东财），以它为准，多出封单/溢价/梯队/题材
        zt_max = int(review.get("max_lbc") or zt_max)
        if review.get("high"):
            zt_top = [[x["name"], x["lbc"]] for x in review["high"]]

    micro = fetch_microcap(snap, d)
    import update_factors as uf
    fu = uf.update_daily(d, micro, idx)
    hf = huafu_status(d, micro)
    hf["factor_update"] = fu

    out = {
        "date": ds,
        "weekday": "一二三四五六日"[d.weekday()],
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "source": "收盘快照（新浪/东财/韭圈儿/Wind）",
        "text": None,
        "data": {
            "market": {
                "indices": [{"name": k, "close": float(idx_last[k]), "chg": float(idx_chg[k])}
                            for k in IDX if k in idx.columns],
                "up": up, "down": down, "flat": flat,
                "amount": amt_all, "amount_prev": prev_mkt.get("amt"),
                "amount_prev_date": prev_mkt.get("date"),
                "up_prev": prev_mkt.get("up"), "down_prev": prev_mkt.get("down"),
                "style_spread": float(spread.iloc[-1]),
                "style_ma5": float(spread.rolling(5).mean().iloc[-1]),
            },
            "sectors": {
                "top": ind.nlargest(5, "pct")[["name", "pct", "n"]].to_dict("records"),
                "bottom": ind.nsmallest(5, "pct")[["name", "pct", "n"]].to_dict("records"),
                "zt": pools["zt"]["count"], "zb": pools["zb"]["count"], "dt": pools["dt"]["count"],
                "zt_max_board": zt_max, "zt_high": zt_top,
                "seal_rate": pools["zt"]["count"] / max(pools["zt"]["count"] + pools["zb"]["count"], 1),
                "review": review,
            },
            "etf": etf_stats,
            "microcap": hf,
        },
    }
    out["_elapsed"] = round(time.time() - t0, 1)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date", default=Date.today().isoformat())
    ap.add_argument("--review", default=None, help="rv_payload.json 或其所在目录")
    ap.add_argument("--no-write", action="store_true")
    a = ap.parse_args()
    d = datetime.strptime(a.date, "%Y-%m-%d").date()
    out = build(d, a.review)
    if not a.no_write:
        OUT_DIR.mkdir(parents=True, exist_ok=True)
        p = OUT_DIR / f"{d.isoformat()}.json"
        if p.exists():
            old = json.loads(p.read_text())
            if old.get("text"):
                out["text"] = old["text"]
        p.write_text(json.dumps(out, ensure_ascii=False, indent=1))
        print("written", p, f"({out['_elapsed']}s)")
    m, s, h = out["data"]["market"], out["data"]["sectors"], out["data"]["microcap"]
    e = out["data"]["etf"]
    print("指数:", ", ".join(f"{x['name']} {x['chg']:+.2f}%" for x in m["indices"]))
    print(f"涨跌 {m['up']}/{m['down']}/{m['flat']}  成交 {m['amount']/1e8:.0f}亿 (前 {m['amount_prev']}亿)")
    print(f"涨停 {s['zt']} 炸板 {s['zb']} 跌停 {s['dt']} 最高 {s['zt_max_board']}板 封板率 {s['seal_rate']:.0%}")
    if s.get("review"):
        rv = s["review"]
        print(f"复盘: {rv['phase']}  score={rv['score']} 炸板率{rv['zb_rate']}% 虚封{rv['weak_rate']}% "
              f"封成比中位{rv['med_fcr']} 溢价{rv['prem']['mean']}% 晋级{rv['prem']['advance_rate']}%")
    print(f"ETF: {e['n']}只 涨{e['breadth']['up']}/跌{e['breadth']['down']} 中位{e['breadth']['median']:+.2f}% "
          f"成交{e['equity_amount']/1e8:.0f}亿", end="")
    if e.get("pool"):
        p = e["pool"]
        print(f" | 代表池{p['n']} 位置中位{p['median']} 低{p['low']}/高{p['high']} 新高{p['hi250']}/新低{p['lo250']} "
              f"放量1.3x {p['vr13']}")
    print("微盘:", h["status"], "close", round(h["index"]["close"], 1), f"{h['index']['ret']*100:+.2f}%",
          "diff", round(h["diffusion"] * 100, 1), "fb2d", round(h["fb_2d"] * 100, 1),
          "mnr2d", round(h["mnr_2d"] * 100, 1), "lock", h["lock"])


if __name__ == "__main__":
    main()
