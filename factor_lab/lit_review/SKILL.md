---
name: lit-review
description: 量化文献调研工作流（Auto-Quant quant-literature 固化）：锁定单一假设开轮次 → arXiv / Semantic Scholar / Crossref 多源检索 → 三态台账（题录→摘要→全文）→ 规则校验。触发词：文献调研、查论文、开一轮、lit_review、精读台账、R17、arXiv 检索、文献模板。
allowed-tools: Read, Write, Edit, Bash
---

# 文献调研（lit_review）

核心原则：**文献只提供待检验的候选假设，去留由训练期数据决定**；三态记录防止「只看标题便臆断方法」；一轮一个**单一假设**，`adopt` 最多 1 条。

## 工具位置

- CLI：`factor_lab/lit_review/lit.py`。先在 cwd 逐级向上找 `factor_lab/lit_review/lit.py`，找不到用 `/workspace/etf_board/factor_lab/lit_review/lit.py`。
- 数据在 CLI 同目录：`ledger.csv`（唯一台账）+ `rounds/<id>/brief.md`、`rounds/<id>/candidates.csv`。
- 环境变量 `LIT_REVIEW_HOME` 可把台账指到别处（测试用）。
- 字段说明：见同目录 `README.md`（不要凭记忆猜列名）。

## 工作流（用户说「开一轮 / 跑 Rxx / 文献调研」时照此执行）

1. **开轮**（没有 brief 时）：
   ```bash
   python3 <lit.py> new --id Rxx --hypothesis "<单一假设一句话>" --diagnosis "<训练期诊断/上一轮结果>" \
           --query "<2-4 个英文检索词>" --threshold "<事前门槛>"
   ```
   假设必须单一可检验；已有 brief 要改内容先 Read 再 Edit，不要重复 new。
2. **检索**：
   ```bash
   python3 <lit.py> search --round Rxx --max 8 [--sources arxiv,s2,crossref] [--year-from 2015]
   ```
   检索词缺省读 brief.md 的「- 检索词：」；结果写 `rounds/Rxx/candidates.csv`（带摘要）并把新条目记入台账（状态=题录）。重复条目按 ref_id / 规范化标题自动去重。
3. **读候选**：Read `candidates.csv` 的摘要；需全文再 `curl` PDF 或 WebFetch。逐条回填：
   ```bash
   python3 <lit.py> status <ref_id> --status 摘要|全文 --relevance high|mid|low \
       [--method "..." --metric "..." --sample "..." --market "A股" --finding "..." --reproducible yes|no|na]
   ```
   **没读内容不许标「全文」/ adopt**；摘要说不清就停在「摘要」。
4. **决定**：每轮最多 1 条 `--decision adopt`（必须 status=全文）；不用的 `--decision reject --reason "<为什么>"`，或 `watch` 留后续。
5. **校验**：`check --round Rxx`（不通过必须修正）→ `show --round Rxx`。
6. **汇报**：给候选表（ref_id / 年 / 来源 / 状态 / 决定 / 标题）+ 建议精读的 2-3 篇 + 下一步；不要只报“找到 N 篇”。
7. **中文研报无公开接口**：用户给标题/链接时
   `add --round Rxx --source 研报 --title "..." --venue "国金金工" --year 2026 --url "..."`。

## 命令速查

```
new --id R17 --hypothesis "..." --diagnosis "..." --query "amihud illiquidity" [--threshold "..."]
search --round R17 [--max 8] [--sources arxiv,s2,crossref] [--year-from 2015]
add --round R17 --source 研报 --title "..." --venue "..." --year 2026 --url "..." [--ref report:xxx]
status <ref_id> [--status 题录|摘要|全文] [--decision adopt|watch|reject] [--reason "..."] [字段...]
check --round R17      # adopt 必须全文、每轮 adopt<=1、reject 必须有原因
show --round R17
stats --round R17
```

## 三个学术接口状态（2026-12-17 实测）

| 源 | 状态 | 说明 |
|---|---|---|
| arXiv | ✅ 稳定 | https://export.arxiv.org/api/query；脚本内置 3s 间隔；ref_id 前缀 `ax:` |
| Crossref | ✅ 稳定 | 偶尔 429 已重试；abstract 多数为空，作题录兜底；前缀 `doi:` |
| Semantic Scholar | ⚠️ 匿名按 IP 限流 | 常 429，脚本重试后跳过并由 Crossref 兜底；设 `export S2_API_KEY=...` 后带 `x-api-key` 稳定；前缀 `s2:` |

## 禁止

- 不要直接改 `ledger.csv` 的列顺序或跳过 CLI 手写（用 `add/status/search` 命令）。
- 不要在没读全文时标「全文」；不要一轮 `adopt` 两条。
- 不要把检验段结果反过来参与本轮选模或改假设。
