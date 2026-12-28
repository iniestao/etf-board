#!/usr/bin/env python3
"""校验 reports/*.json 并生成 reports/index.json。

reports/ 是「市场日报」在仓库里的沉淀：交易日 15:10 由 WorkBuddy 的日报流程
（factor_lab/wp_timing/publish_report.py）把 dist/report/<date>.json 复制进来并 push，
看板 /report 页面（worker 的 /api/report）从 raw.githubusercontent.com 读这一份。

这里只做两件事（GitHub Actions 的 sync-report.yml 与本地发布脚本共用同一套格式）：
  1. 校验每份 JSON：文件名 = date 字段、data 四栏齐（market/sectors/etf/microcap）
  2. 写 index.json：dates 倒序、latest、missing_text（文字还没写的日期，页面标「文字待生成」）

内容没变化时不改 updated，避免 Actions 每次空提交。
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RD = ROOT / "reports"
SECTIONS = ("market", "sectors", "etf", "microcap")


def build_index(verbose: bool = True) -> dict:
    files = sorted(RD.glob("????-??-??.json"))
    dates, missing = [], []
    for f in files:
        d = f.stem
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", d):
            continue
        try:
            j = json.loads(f.read_text(encoding="utf-8"))
        except Exception as e:  # noqa: BLE001
            if verbose:
                print(f"[skip] {f.name}: JSON 解析失败 {e}")
            continue
        if j.get("date") != d:
            if verbose:
                print(f"[warn] {f.name}: date 字段 {j.get('date')} 与文件名不符，跳过")
            continue
        dd = j.get("data") or {}
        miss = [k for k in SECTIONS if k not in dd]
        if miss:
            if verbose:
                print(f"[warn] {f.name}: data 缺 {miss}，跳过")
            continue
        dates.append(d)
        t = j.get("text") or {}
        if not (t.get("headline") and t.get("sections")):
            missing.append(d)

    dates.sort(reverse=True)
    idx = {
        "latest": dates[0] if dates else None,
        "dates": dates,
        "missing_text": sorted(missing, reverse=True),
    }
    p = RD / "index.json"
    old = {}
    if p.is_file():
        try:
            old = json.loads(p.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            old = {}
    if old.get("dates") == idx["dates"] and old.get("missing_text") == idx["missing_text"] \
            and old.get("latest") == idx["latest"] and old.get("updated"):
        idx["updated"] = old["updated"]
    else:
        idx["updated"] = datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%dT%H:%M:%S+08:00")
    idx = {"updated": idx["updated"], **{k: idx[k] for k in ("latest", "dates", "missing_text")}}
    p.write_text(json.dumps(idx, ensure_ascii=False, indent=1), encoding="utf-8")
    if verbose:
        print(f"reports: {len(dates)} 份，latest={idx['latest']}，缺文字 {len(missing)} 份")
    return idx


if __name__ == "__main__":
    build_index()
