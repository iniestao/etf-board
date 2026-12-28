#!/usr/bin/env python3
"""市场日报一键流程：短线复盘 → 日报底稿 → 静态 HTML

原来单独的「A 股短线复盘」定时任务已并入这里，15:10 只跑这一条：
  ① 调用 a-share-warplan-review 的 run.py（默认 --mode both：复盘 + 次日盘前作战计划），
     产物落 <workdir>/daily-review/（短线博弈复盘_YYYYMMDD.html、盘前作战计划_YYYYMMDD.html）
  ② report_daily.py 读 rv_payload.json 填「板块与情绪」，写 dist/report/<date>.json
  ③ build_report_html.py 生成 dist/report/<date>.html（--no-html 可关）

WorkBuddy 写完文字（dist/report/<date>.json 的 text）之后，再跑
`python3 publish_report.py` 复制到 reports/ 并 push main —— 看板 /report 页
（Worker 的 /api/report 读 raw 的 reports/）就能看到，Actions 的 sync-report.yml 维护索引。

复盘失败不阻塞日报：找不到 skill / 抓取失败 / 非交易日 → 跳过复盘，
日报自动退回自己抓的涨跌停池数字（review 字段留空）。

用法：
  python3 run_daily.py                    # 今天（复盘 both + 日报）
  python3 run_daily.py --date 2026-12-28  # 指定日
  python3 run_daily.py --mode review      # 复盘只出复盘报告，不出盘前计划
  python3 run_daily.py --skip-review      # 只跑日报（复盘已跑过）
  python3 run_daily.py --no-html          # 不生成静态 HTML
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from datetime import date as Date
from pathlib import Path

HERE = Path(__file__).resolve().parent
BOARD = HERE.parent.parent
DIST = BOARD / "dist"
REPORT_DIR = DIST / "report"

if hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass


def _run(cmd: list[str], cwd: Path | None = None, timeout: int = 1200):
    """跑子进程，返回 (rc, 合并输出的尾部)。"""
    try:
        r = subprocess.run(cmd, cwd=str(cwd) if cwd else None, timeout=timeout,
                           capture_output=True, text=True,
                           encoding="utf-8", errors="replace")
        out = (r.stdout or "") + (("\n" + r.stderr) if r.stderr else "")
        return r.returncode, out.strip()
    except subprocess.TimeoutExpired:
        return 124, f"timeout after {timeout}s"
    except OSError as e:
        return 127, str(e)


def find_review_script(explicit: str | None = None) -> Path | None:
    """定位 a-share-warplan-review 的 scripts/run.py。"""
    cands: list[Path] = []
    if explicit:
        p = Path(explicit).expanduser()
        cands += [p, p / "scripts" / "run.py"]
    env = os.environ.get("REVIEW_RUN")
    if env:
        cands.append(Path(env).expanduser())
    for root in (Path.home() / ".workbuddy" / "skills",
                 Path.home() / ".codebuddy" / "skills"):
        if root.is_dir():
            cands += sorted(root.glob("*/scripts/run.py"))
            cands += sorted(root.glob("*/a-share-warplan-review/scripts/run.py"))
    for c in cands:
        if c.is_file() and (c.parent / "analyze_review.py").is_file():
            return c
    return None


def prev_trading_day(ymd: str) -> str | None:
    """本地交易日历算上一交易日（复盘 run.py 依赖的东财 K 线接口常被断连）。"""
    f = HERE / "huafu_factors.csv"
    if not f.is_file():
        return None
    try:
        import pandas as pd
        dates = pd.read_csv(f, usecols=["date"])["date"].astype(str).str.replace("-", "", regex=False)
        prev = dates[dates < ymd]
        return str(prev.max()) if len(prev) else None
    except Exception:  # noqa: BLE001
        return None


def run_review(script: Path, ymd: str, workdir: Path, mode: str = "both") -> tuple[bool, str]:
    """跑短线复盘（review / both），返回 (成功?, 摘要)。"""
    cmd = [sys.executable, str(script), "--mode", mode,
           "--date", ymd, "--workdir", str(workdir)]
    prev = prev_trading_day(ymd)
    if prev:
        cmd += ["--prev", prev]
    print(f"[复盘] {' '.join(cmd)}")
    rc, out = _run(cmd, cwd=script.parent)
    tail = "\n".join(out.splitlines()[-8:])
    if rc != 0:
        print(f"[复盘] 失败 rc={rc}\n{tail}")
        return False, tail
    print("[复盘] 完成")
    return True, ""


def payload_path(workdir: Path, ymd: str) -> Path | None:
    """确认当天 rv_payload.json 存在且日期对得上。"""
    p = workdir / "daily-review" / "_data" / "rv_payload.json"
    if not p.is_file():
        return None
    try:
        j = json.loads(p.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return None
    if str(j.get("date")) != ymd:
        return None
    return p


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date", default=Date.today().isoformat())
    ap.add_argument("--workdir", default=str(DIST), help="复盘工作区（产物落 <wd>/daily-review/）")
    ap.add_argument("--review-run", default=None, help="复盘 scripts/run.py（默认自动找）")
    ap.add_argument("--mode", choices=["both", "review"], default="both",
                    help="复盘模式：both=复盘+盘前作战计划（默认），review=只复盘")
    ap.add_argument("--skip-review", action="store_true", help="跳过复盘，只跑日报")
    ap.add_argument("--no-html", action="store_true", help="不生成静态 HTML")
    ap.add_argument("--html", default=None, help="静态 HTML 输出路径")
    a = ap.parse_args()

    d = Date.fromisoformat(a.date)
    ymd = d.strftime("%Y%m%d")
    workdir = Path(a.workdir).expanduser().resolve()
    workdir.mkdir(parents=True, exist_ok=True)

    # ① 复盘（失败不挡日报）
    rv_ok = False
    if not a.skip_review:
        script = find_review_script(a.review_run)
        if script is None:
            print("[复盘] 未找到 a-share-warplan-review skill，跳过")
        else:
            rv_ok, _ = run_review(script, ymd, workdir, a.mode)
    else:
        print("[复盘] --skip-review，跳过")

    rv = payload_path(workdir, ymd)
    if rv:
        try:
            rj = json.loads(rv.read_text(encoding="utf-8"))
            print(f"[复盘] 采用 {rv}（{rj.get('phase')} {rj.get('score')}分）")
        except Exception:  # noqa: BLE001
            pass
    else:
        print("[复盘] 无当天 rv_payload.json，日报「板块与情绪」将退回涨跌停池数字")

    # ② 日报底稿
    cmd = [sys.executable, str(HERE / "report_daily.py"), "--date", d.isoformat()]
    if rv:
        cmd += ["--review", str(rv)]
    print(f"[日报] {' '.join(cmd)}")
    rc, out = _run(cmd, cwd=HERE)
    print("\n".join(out.splitlines()[-16:]))
    if rc != 0:
        print(f"[日报] 失败 rc={rc}")
        sys.exit(rc)

    # ③ 静态 HTML
    if not a.no_html:
        src = REPORT_DIR / f"{d.isoformat()}.json"
        html = Path(a.html) if a.html else src.with_suffix(".html")
        rc2, out2 = _run([sys.executable, str(HERE / "build_report_html.py"),
                          str(src), str(html)], cwd=HERE)
        if rc2 != 0:
            print(f"[HTML] 失败 rc={rc2}\n{out2[-500:]}")
        else:
            print(f"[HTML] {html}")

    print("完成：日报 JSON", REPORT_DIR / f"{d.isoformat()}.json",
          "｜复盘", "已并入" if rv else "未并入")


if __name__ == "__main__":
    main()
