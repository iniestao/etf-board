#!/usr/bin/env python3
"""交易日 15:10 自动任务的第一道闸：确认当天是交易日，再跑 run_daily.py。

WorkBuddy 的定时任务（周一至周五 15:10）第一步调用本脚本：
  ① 抓新浪 sh000001 快照，看最新交易日是不是今天；不是（周末/节假日）直接退出
  ② 是的话调 run_daily.py（不带参数 = 今天）：复盘 → dist/report/<date>.json 的 data → HTML
  ③ 打印底稿关键摘要，供下一步写 text 用

退出码：
  0  当天是交易日，底稿已就绪
  2  非交易日（或行情还没更新到当天），什么都不用做
  1  运行失败
"""
from __future__ import annotations

import json
import subprocess
import sys
from datetime import date as Date
from pathlib import Path

import requests

HERE = Path(__file__).resolve().parent
BOARD = HERE.parent.parent
REPORT_DIR = BOARD / "dist" / "report"


def latest_trade_date() -> str | None:
    """新浪日线里的最新交易日（YYYY-MM-DD）。

    不用 hq.sinajs.cn 快照：它对 requests 直连回 403（要 curl 才行）。
    """
    try:
        r = requests.get(
            "https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData"
            "?symbol=sh000001&scale=240&datalen=1",
            headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
                     "Referer": "https://finance.sina.com.cn/"},
            timeout=15,
        )
        if r.status_code != 200:
            return None
        arr = r.json()
        if not isinstance(arr, list) or not arr:
            return None
        d = str(arr[-1].get("day") or "")[:10]
        return d if len(d) == 10 and d[4] == "-" else None
    except Exception:  # noqa: BLE001
        return None


def main() -> int:
    today = Date.today().isoformat()
    last = latest_trade_date()
    if last is None:
        print(f"[闸] 取不到最新交易日（新浪），今天 {today} 先不跑")
        return 2
    if last != today:
        print(f"[闸] 非交易日：今天 {today}，最新交易日 {last}，跳过")
        return 2
    print(f"[闸] 今天 {today} 是交易日，开始跑 run_daily.py")

    r = subprocess.run([sys.executable, str(HERE / "run_daily.py"), "--date", today],
                       cwd=str(BOARD))
    if r.returncode != 0:
        print(f"[日报] run_daily.py 失败 rc={r.returncode}")
        return 1

    p = REPORT_DIR / f"{today}.json"
    if not p.is_file():
        print(f"[日报] 没找到 {p}")
        return 1
    j = json.loads(p.read_text(encoding="utf-8"))
    data = j.get("data") or {}
    print(f"[日报] 底稿就绪：{p}")
    print(f"[日报] 栏目：{', '.join(data.keys())}")
    print("[日报] 下一步：读这份 JSON 的 data 写 text（headline + sections 四栏），再跑 publish_report.py")
    return 0


if __name__ == "__main__":
    sys.exit(main())
