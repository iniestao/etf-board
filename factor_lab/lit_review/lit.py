#!/usr/bin/env python3
"""文献调研模板 CLI（对应国金 Auto-Quant 的 quant-literature 一节）。

三态台账：题录 -> 摘要 -> 全文。只有「全文 + adopt」才能进下一轮，且每轮最多 1 条。
数据默认放在本文件所在目录（可用环境变量 LIT_REVIEW_HOME 覆盖，供测试）。

子命令：
  new     开一轮：写 rounds/<id>/brief.md
  search  多源检索（arXiv / Semantic Scholar / Crossref）→ candidates.csv + 台账（状态=题录）
  add     手工录入（中文研报 / 内部文档 / 其他）
  status  更新一条记录的状态、方法口径与决定
  show    看台账
  check   规则校验（adopt 必须全文、每轮 adopt<=1、reject 必须有原因）
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

BASE = os.environ.get("LIT_REVIEW_HOME") or os.path.dirname(os.path.abspath(__file__))
LEDGER = os.path.join(BASE, "ledger.csv")
ROUNDS = os.path.join(BASE, "rounds")

COLS = [
    "ref_id", "round", "added_date", "source", "title", "year", "venue", "url",
    "status", "method", "metric_def", "sample_period", "market", "finding",
    "reproducible", "relevance", "decision", "reject_reason", "note",
]
STATUS = ["题录", "摘要", "全文"]
DECISION = ["", "adopt", "reject", "watch"]
UA = {"User-Agent": "lit-review/1.0"}


# ---------------- 基础读写 ----------------
def ensure_base():
    os.makedirs(ROUNDS, exist_ok=True)
    if not os.path.exists(LEDGER):
        with open(LEDGER, "w", newline="", encoding="utf-8-sig") as f:
            csv.writer(f).writerow(COLS)


def read_ledger():
    ensure_base()
    with open(LEDGER, newline="", encoding="utf-8-sig") as f:
        return [dict(r) for r in csv.DictReader(f)]


def write_ledger(rows):
    ensure_base()
    with open(LEDGER, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=COLS, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow({k: r.get(k, "") for k in COLS})


def today():
    return dt.date.today().isoformat()


def http_get(url, timeout=25, tries=3, wait=2.5, headers=None):
    last = None
    hdr = dict(UA, **(headers or {}))
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers=hdr)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            last = e
            if e.code in (429, 503) and i + 1 < tries:
                time.sleep(wait * (2 ** i))  # 2.5s -> 5s -> 10s
                continue
            raise
        except Exception as e:  # 网络抖动
            last = e
            if i + 1 < tries:
                time.sleep(1.5)
                continue
            raise
    raise last


def clean(s, n=None):
    s = re.sub(r"<[^>]+>", " ", s or "")
    s = re.sub(r"\s+", " ", s).strip()
    return s[:n] if n else s


def brief_path(rid):
    return os.path.join(ROUNDS, rid, "brief.md")


def brief_query(rid):
    p = brief_path(rid)
    if not os.path.exists(p):
        return ""
    for line in open(p, encoding="utf-8"):
        m = re.match(r"-\s*检索词\s*[:：]\s*(.+)$", line.strip())
        if m:
            return m.group(1).strip().strip("`")
    return ""


# ---------------- 检索源 ----------------
def search_arxiv(q, maxn, year_from=None):
    terms = [t for t in re.split(r"[\s,，]+", q) if t]
    sq = " AND ".join(f'all:"{t}"' if re.search(r"[^A-Za-z0-9._-]", t) else f"all:{t}" for t in terms)
    url = "https://export.arxiv.org/api/query?" + urllib.parse.urlencode(
        {"search_query": sq, "start": 0, "max_results": maxn, "sortBy": "relevance"}
    )
    raw = http_get(url, tries=3, wait=3.0).decode("utf-8", "replace")
    ns = {"a": "http://www.w3.org/2005/Atom"}
    out = []
    for e in ET.fromstring(raw).findall("a:entry", ns):
        aid = (e.findtext("a:id", "", ns) or "").rsplit("/", 1)[-1]
        aid = re.sub(r"v\d+$", "", aid)
        title = clean(e.findtext("a:title", "", ns))
        pub = e.findtext("a:published", "", ns) or ""
        year = pub[:4]
        if year_from and year and int(year) < year_from:
            continue
        journal = clean(e.findtext("{http://arxiv.org/schemas/atom}journal_ref", "", ns))
        cats = [c.get("term") for c in e.findall("a:category", ns)]
        out.append({
            "ref_id": f"ax:{aid}", "source": "arxiv", "title": title, "year": year,
            "venue": journal or "arXiv", "url": f"https://arxiv.org/abs/{aid}",
            "abstract": clean(e.findtext("a:summary", "", ns), 400),
            "note": ",".join(cats[:3]),
        })
    return out[:maxn]


def search_s2(q, maxn, year_from=None):
    url = "https://api.semanticscholar.org/graph/v1/paper/search?" + urllib.parse.urlencode(
        {"query": q, "limit": maxn,
         "fields": "title,year,venue,abstract,externalIds,openAccessPdf,url,citationCount"}
    )
    key = os.environ.get("S2_API_KEY", "")
    try:
        d = json.loads(http_get(url, tries=3, wait=4.0,
                                headers={"x-api-key": key} if key else None).decode("utf-8", "replace"))
    except Exception as e:
        print(f"  [warn] Semantic Scholar 不可用（{getattr(e, 'code', e)}），已跳过，由 Crossref 兜底", file=sys.stderr)
        return []
    out = []
    for p in d.get("data", []):
        year = str(p.get("year") or "")
        if year_from and year and int(year) < year_from:
            continue
        pid = p.get("paperId") or ""
        out.append({
            "ref_id": f"s2:{pid}", "source": "s2", "title": clean(p.get("title")),
            "year": year, "venue": clean(p.get("venue") or "S2"),
            "url": p.get("url") or (f"https://www.semanticscholar.org/paper/{pid}" if pid else ""),
            "abstract": clean(p.get("abstract"), 400),
            "note": f"cit={p.get('citationCount', '')}",
        })
    return out[:maxn]


def search_crossref(q, maxn, year_from=None):
    params = {
        "query": q, "rows": maxn, "sort": "relevance",
        "select": "DOI,title,issued,container-title,URL,abstract",
    }
    if year_from:
        params["filter"] = f"from-pub-date:{year_from}-01-01"
    url = "https://api.crossref.org/works?" + urllib.parse.urlencode(params)
    try:
        d = json.loads(http_get(url, tries=3, wait=2.0).decode("utf-8", "replace"))
    except Exception as e:
        print(f"  [warn] Crossref 请求失败：{e}", file=sys.stderr)
        return []
    out = []
    for it in d.get("message", {}).get("items", []):
        doi = (it.get("DOI") or "").lower()
        if not doi:
            continue
        parts = (it.get("issued", {}).get("date-parts") or [[None]])[0]
        year = str(parts[0]) if parts and parts[0] else ""
        out.append({
            "ref_id": f"doi:{doi}", "source": "crossref",
            "title": clean((it.get("title") or [""])[0]),
            "year": year,
            "venue": clean((it.get("container-title") or [""])[0]),
            "url": it.get("URL") or f"https://doi.org/{doi}",
            "abstract": clean(it.get("abstract"), 400), "note": "",
        })
    return out[:maxn]


SEARCHERS = {"arxiv": search_arxiv, "s2": search_s2, "crossref": search_crossref}


# ---------------- 子命令 ----------------
def cmd_new(a):
    ensure_base()
    d = os.path.join(ROUNDS, a.id)
    os.makedirs(d, exist_ok=True)
    p = brief_path(a.id)
    if os.path.exists(p) and not a.force:
        sys.exit(f"已存在 {p}（加 --force 覆盖）")
    body = f"""# {a.id} — {a.hypothesis}

- 轮次：{a.id}
- 开启日期：{today()}
- 单一假设：{a.hypothesis}
- 训练期诊断（上一轮结果 / 为什么改）：{a.diagnosis or '（待填）'}
- 检索词：{a.query or '（待填）'}
- 事前门槛（达标线）：{a.threshold or '沿用统一口径：t_out≥1.5 且净>0（本轮可另写）'}
- 迭代预算：本轮最多 1 次改动

## 台账字段怎么填

- status：`题录` -> `摘要` -> `全文`（只有读完全文才允许标 adopt）
- method：一句话方法（如「截面 CCC 损失 + 5 日辅助头」）
- metric_def：指标口径；sample_period：样本区间；market：市场（A股/美股/港股/…）
- finding：原文结论（含关键数字）；reproducible：yes/no/na
- decision：`adopt`（本轮唯一改动）/ `watch`（留作后续）/ `reject`（须写 reject_reason）

## 结论（实验完成后回填）

- 改动（单一变量）：
- 训练期结果：
- 检验期结果（只此一次）：
- 未达标原因 / 与文献口径差：
"""
    with open(p, "w", encoding="utf-8") as f:
        f.write(body)
    print(f"已建 {p}")


def cmd_search(a):
    rows = read_ledger()
    have = {r["ref_id"] for r in rows}
    have_title = {re.sub(r"\W+", "", r["title"]).lower() for r in rows if r.get("title")}
    q = a.query or brief_query(a.round)
    if not q:
        sys.exit("缺少检索词：--query 或 brief.md 里的「- 检索词：」")
    rdir = os.path.join(ROUNDS, a.round)
    os.makedirs(rdir, exist_ok=True)
    sources = [s.strip() for s in a.sources.split(",") if s.strip()]
    found = []
    for s in sources:
        fn = SEARCHERS.get(s)
        if not fn:
            print(f"  [warn] 未知源 {s}，跳过", file=sys.stderr)
            continue
        try:
            res = fn(q, a.max, a.year_from)
        except Exception as e:
            print(f"  [warn] {s} 失败：{e}", file=sys.stderr)
            res = []
        print(f"  {s}: {len(res)} 条")
        found.extend(res)
        if s == "arxiv":
            time.sleep(3.0)  # arXiv 建议 3s 间隔
    # 去重（ref_id + 规范化标题）
    uniq, added, seen_title = [], 0, set(have_title)
    for it in found:
        t = re.sub(r"\W+", "", it["title"]).lower()
        if not it["title"] or it["ref_id"] in have or t in seen_title:
            continue
        seen_title.add(t)
        uniq.append(it)
    # candidates.csv
    cpath = os.path.join(rdir, "candidates.csv")
    with open(cpath, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(["ref_id", "source", "title", "year", "venue", "url", "abstract", "note"])
        for it in uniq:
            w.writerow([it["ref_id"], it["source"], it["title"], it["year"], it["venue"],
                        it["url"], it.get("abstract", ""), it.get("note", "")])
    # 写台账（状态=题录）
    for it in uniq:
        rows.append({
            **{k: "" for k in COLS},
            "ref_id": it["ref_id"], "round": a.round, "added_date": today(),
            "source": it["source"], "title": it["title"], "year": it["year"],
            "venue": it["venue"], "url": it["url"], "status": "题录", "note": it.get("note", ""),
        })
        added += 1
    write_ledger(rows)
    print(f"\n本轮新增 {added} 条（状态=题录）→ {cpath}")
    print(f"{'ref_id':<26} {'年':<5} {'来源':<8} 标题")
    for it in uniq[: a.show]:
        print(f"{it['ref_id']:<26} {it['year']:<5} {it['source']:<8} {it['title'][:60]}")
    if len(uniq) > a.show:
        print(f"... 其余 {len(uniq) - a.show} 条见 candidates.csv")


def cmd_add(a):
    rows = read_ledger()
    n = 0
    for r in rows:
        m = re.match(r"man:(\d+)", r["ref_id"])
        if m:
            n = max(n, int(m.group(1)))
    ref = a.ref or f"man:{n + 1:04d}"
    if any(r["ref_id"] == ref for r in rows):
        sys.exit(f"ref_id 已存在：{ref}")
    rows.append({
        **{k: "" for k in COLS},
        "ref_id": ref, "round": a.round, "added_date": today(),
        "source": a.source, "title": a.title, "year": str(a.year or ""),
        "venue": a.venue or "", "url": a.url or "", "status": a.status, "note": a.note or "",
    })
    write_ledger(rows)
    print(f"已加入 {ref}（{a.status}）")


def cmd_status(a):
    rows = read_ledger()
    hit = [r for r in rows if r["ref_id"] == a.ref_id]
    if not hit:
        sys.exit(f"台账里没有 {a.ref_id}（可先 show 查 ref_id）")
    r = hit[0]
    if a.status:
        if a.status not in STATUS:
            sys.exit(f"status 只能是 {STATUS}")
        r["status"] = a.status
    if a.decision is not None:
        if a.decision not in DECISION:
            sys.exit(f"decision 只能是 {DECISION}")
        r["decision"] = a.decision
    mapping = {
        "method": a.method, "metric_def": a.metric, "sample_period": a.sample,
        "market": a.market, "finding": a.finding, "reproducible": a.reproducible,
        "relevance": a.relevance, "reject_reason": a.reason, "note": a.note,
    }
    for k, v in mapping.items():
        if v is not None:
            r[k] = v
    write_ledger(rows)
    print(f"已更新 {a.ref_id}: status={r['status']} decision={r['decision'] or '-'} "
          f"relevance={r['relevance'] or '-'}")


def cmd_show(a):
    rows = read_ledger()
    if a.round:
        rows = [r for r in rows if r["round"] == a.round]
    if not rows:
        print("（空）")
        return
    print(f"{'ref_id':<26} {'轮次':<6} {'年':<5} {'状态':<4} {'相关':<5} {'决定':<7} 标题")
    for r in rows:
        print(f"{r['ref_id']:<26} {r['round']:<6} {r['year']:<5} {r['status']:<4} "
              f"{r['relevance'] or '-':<5} {r['decision'] or '-':<7} {r['title'][:52]}")


def cmd_check(a):
    rows = read_ledger()
    if a.round:
        rows = [r for r in rows if r["round"] == a.round]
    issues = []
    for r in rows:
        if r["decision"] == "adopt" and r["status"] != "全文":
            issues.append(f"{r['ref_id']}: adopt 但状态是「{r['status']}」，必须精读全文")
        if r["decision"] == "reject" and not r["reject_reason"]:
            issues.append(f"{r['ref_id']}: reject 但没写 reject_reason")
        if r["decision"] in ("adopt", "watch") and not r["finding"]:
            print(f"  [提示] {r['ref_id']}: {r['decision']} 但 finding 还是空")
    rounds = sorted({r["round"] for r in rows} | ({a.round} if a.round else set()))
    for rd in rounds:
        k = sum(1 for r in rows if r["round"] == rd and r["decision"] == "adopt")
        if k > 1:
            issues.append(f"{rd}: adopt {k} 条，每轮最多 1 条（单一核心假设）")
    if issues:
        print("未通过：")
        for x in issues:
            print("  -", x)
        sys.exit(1)
    print(f"通过（{len(rows)} 条记录）")


def cmd_stats(a):
    rows = read_ledger()
    if a.round:
        rows = [r for r in rows if r["round"] == a.round]
    from collections import Counter
    print("status :", dict(Counter(r["status"] for r in rows)))
    print("decision:", dict(Counter(r["decision"] or "-" for r in rows)))
    print("source :", dict(Counter(r["source"] for r in rows)))


def main():
    ap = argparse.ArgumentParser(description="文献调研模板（三态台账 + 多源检索）")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("new", help="开一轮，写 brief.md")
    p.add_argument("--id", required=True, help="轮次 id，如 R17")
    p.add_argument("--hypothesis", required=True, help="单一假设（一句话）")
    p.add_argument("--diagnosis", default="", help="训练期诊断 / 上一轮结果")
    p.add_argument("--query", default="", help="检索词")
    p.add_argument("--threshold", default="", help="事前门槛")
    p.add_argument("--force", action="store_true")
    p.set_defaults(fn=cmd_new)

    p = sub.add_parser("search", help="多源检索")
    p.add_argument("--round", required=True)
    p.add_argument("--query", default="", help="缺省读 brief.md 的检索词")
    p.add_argument("--sources", default="arxiv,s2,crossref")
    p.add_argument("--max", type=int, default=8, help="每个源最多几条")
    p.add_argument("--year-from", type=int, default=None)
    p.add_argument("--show", type=int, default=15)
    p.set_defaults(fn=cmd_search)

    p = sub.add_parser("add", help="手工录入（研报/内部）")
    p.add_argument("--round", required=True)
    p.add_argument("--source", default="研报")
    p.add_argument("--title", required=True)
    p.add_argument("--year", default="")
    p.add_argument("--venue", default="")
    p.add_argument("--url", default="")
    p.add_argument("--status", default="题录", choices=STATUS)
    p.add_argument("--note", default="")
    p.add_argument("--ref", default="", help="自定义 ref_id（默认 man:NNNN）")
    p.set_defaults(fn=cmd_add)

    p = sub.add_parser("status", help="更新状态/口径/决定")
    p.add_argument("ref_id")
    p.add_argument("--status", default=None, choices=STATUS)
    p.add_argument("--decision", default=None, choices=DECISION)
    p.add_argument("--method", default=None)
    p.add_argument("--metric", default=None)
    p.add_argument("--sample", default=None)
    p.add_argument("--market", default=None)
    p.add_argument("--finding", default=None)
    p.add_argument("--reproducible", default=None, choices=["yes", "no", "na"])
    p.add_argument("--relevance", default=None, choices=["high", "mid", "low"])
    p.add_argument("--reason", default=None)
    p.add_argument("--note", default=None)
    p.set_defaults(fn=cmd_status)

    p = sub.add_parser("show", help="看台账")
    p.add_argument("--round", default=None)
    p.set_defaults(fn=cmd_show)

    p = sub.add_parser("check", help="规则校验")
    p.add_argument("--round", default=None)
    p.set_defaults(fn=cmd_check)

    p = sub.add_parser("stats", help="统计")
    p.add_argument("--round", default=None)
    p.set_defaults(fn=cmd_stats)

    a = ap.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
