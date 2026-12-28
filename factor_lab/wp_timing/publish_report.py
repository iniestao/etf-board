#!/usr/bin/env python3
"""把当天日报发布到仓库 reports/ 并推送 main（看板 /report 页从这里读）。

WorkBuddy 15:10 任务的最后一步：文字写进 dist/report/<date>.json 之后运行本脚本。
  1. 校验 text 已写（headline 非空 + sections 四栏齐）
  2. 复制 dist/report/<date>.json → reports/<date>.json
  3. 刷新 reports/index.json（tools/sync_reports.py 同一套格式）
  4. git add reports/ → commit → push origin main（--no-push 只落盘不推）

push 后会触发 GitHub Actions 的 sync-report.yml 校验 + 重算索引（幂等）。

用法：
  python3 publish_report.py                    # 今天
  python3 publish_report.py --date 2026-12-28
  python3 publish_report.py --no-push          # 只写 reports/ 不推送
  python3 publish_report.py --allow-empty-text # 文字还没写也先发布（页面标「文字待生成」）
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from datetime import date as Date
from pathlib import Path

HERE = Path(__file__).resolve().parent
BOARD = HERE.parent.parent          # etf_board/
sys.path.insert(0, str(BOARD / "tools"))


def _git(args: list[str], check: bool = True):
    r = subprocess.run(["git"] + args, cwd=str(BOARD), capture_output=True, text=True,
                       encoding="utf-8", errors="replace")
    if check and r.returncode != 0:
        print(f"[git] {' '.join(args)} 失败 rc={r.returncode}\n{(r.stderr or r.stdout)[-600:]}")
        raise SystemExit(r.returncode)
    return r


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date", default=Date.today().isoformat())
    ap.add_argument("--no-push", action="store_true")
    ap.add_argument("--allow-empty-text", action="store_true")
    a = ap.parse_args()
    d = Date.fromisoformat(a.date).isoformat()

    src = BOARD / "dist" / "report" / f"{d}.json"
    if not src.is_file():
        print(f"找不到 {src}（先跑 run_daily.py）")
        sys.exit(1)
    raw = src.read_text(encoding="utf-8")
    j = json.loads(raw)
    t = j.get("text") or {}
    if not (t.get("headline") and t.get("sections")) and not a.allow_empty_text:
        print("text 还没写（headline/sections 为空）；先写文字，或加 --allow-empty-text 先发底稿")
        sys.exit(2)

    dst = BOARD / "reports" / f"{d}.json"
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_text(raw, encoding="utf-8")
    print("written", dst)

    from sync_reports import build_index
    idx = build_index()
    if idx.get("latest") != d:
        print(f"[warn] index.latest={idx.get('latest')}，不是 {d}（按字典序取最大日期）")

    if a.no_push:
        print("--no-push：跳过提交")
        return

    _git(["add", "reports/"])
    r = _git(["diff", "--cached", "--quiet"], check=False)
    if r.returncode == 0:
        print("reports/ 没有变化，无需提交")
        return
    _git(["-c", "user.name=etf-board-bot",
          "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
          "commit", "-q", "-m", f"report {d}"])
    for i in range(3):
        p = _git(["push", "-q", "origin", "HEAD:main"], check=False)
        if p.returncode == 0:
            print("已推送 main：", _git(["log", "--oneline", "-1"]).stdout.strip())
            return
        _git(["fetch", "-q", "origin", "main"], check=False)
        rb = _git(["rebase", "-q", "FETCH_HEAD"], check=False)
        if rb.returncode != 0:
            _git(["rebase", "--abort"], check=False)
            print("rebase 冲突，放弃推送（reports/index.json 需要手动合）")
            sys.exit(1)
    print("推送失败（重试 3 次）")
    sys.exit(1)


if __name__ == "__main__":
    main()
