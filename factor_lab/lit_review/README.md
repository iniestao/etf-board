# 文献调研模板（lit_review）

来源：国金证券 Auto-Quant 的 `quant-literature` 一节（《量化研究员Skills与策略自主迭代Agent》1.3 / 1.5）。
核心：**文献只提供「待检验的候选假设」，去留由训练期数据决定**；检验段不参与选模。

> 已装成 Skill：`~/.codebuddy/skills/lit-review/SKILL.md`（本目录 `SKILL.md` 是同一份，随仓库版本化）。
> 以后直接说「开一轮文献调研：假设=……，检索词=……」即可自动触发，不用记命令。

## 规则（写死在 `check` 里）

1. 每条记录只有三态：`题录` → `摘要` → `全文`（防止只看标题就臆断方法）。
2. 一轮只有**一个核心假设**，`adopt` 最多 1 条；`adopt` 必须 `全文`；`reject` 必须写 `reject_reason`。
3. 逐条记方法与口径：`method` / `metric_def` / `sample_period` / `market` / `finding` / `reproducible`。
4. 拿不到全文（或限流）也保留题录，不丢：arXiv + Semantic Scholar + Crossref 逐级兜底。

## 两种调用方式

### A. 直接对我说（推荐）

按下面任一说法，我会自动跑命令、填台账、给你候选表：

- 「**开一轮文献调研**：假设=……，训练期诊断=……，检索词=……」
- 「**把 R17 的候选读一遍**，该标摘要/全文/拒绝的填进台账」
- 「**R17 检查一下**」/「**R17 现在什么状态**」
- 「**补一条研报**：标题……，机构……，年份……」

### B. 自己敲命令

在 `/workspace/etf_board` 下（脚本按自身位置找数据目录，不依赖 cwd）：

```bash
PY="python3 factor_lab/lit_review/lit.py"

# 1) 开一轮：写 rounds/<id>/brief.md（假设、诊断、检索词、事前门槛）
$PY new --id R17 --hypothesis "ILLIQ20 的超额是否只是小市值/行业暴露" \
        --diagnosis "第16轮 月频top10% 净11.7%，未做中性化" \
        --query "amihud illiquidity" \
        --threshold "中性化后 out 净>0 且 t_out≥1.5"

# 2) 多源检索：arXiv / Semantic Scholar / Crossref（默认三源，各 8 条）
$PY search --round R17 --max 8            # 检索词缺省读 brief.md
$PY search --round R17 --sources arxiv    # 只跑一个源

# 3) 中文研报 / 内部文档没有公开 API：手工录入
$PY add --round R17 --source 研报 --title "……" --venue 国金金工 --year 2026 --url "https://……"

# 4) 读完摘要/全文后更新（ref_id 见 show 或 candidates.csv）
$PY status ax:2310.12345 --status 摘要 --relevance high
$PY status doi:10.2139/ssrn.4052995 --status 全文 --decision adopt \
     --method "Amihud 非流动性" --metric "|r|/amount" --sample "US 1970-2000" --market 美股 \
     --finding "……" --reproducible na
$PY status ax:2609.00943 --status 摘要 --decision reject --reason "样本是美股期权，不可比"

# 5) 校验 & 查看
$PY check --round R17
$PY show --round R17
$PY stats --round R17
```

说明：
- Semantic Scholar 无 key 常 429，脚本会自动重试并跳过（控制台提示），由 Crossref 兜底；有 key 时 `export S2_API_KEY=...`。
- 环境变量 `LIT_REVIEW_HOME` 可把台账指到别处（测试用，默认就是本目录）。
- 每轮 `search` 结果另存 `rounds/<id>/candidates.csv`（含摘要），台账在 `ledger.csv`（Excel 可开，`ref_id` 是主键）。

## 文件

| 文件 | 用途 |
|---|---|
| `lit.py` | 全部命令（纯标准库） |
| `ledger.csv` | 三态总台账（唯一事实来源） |
| `rounds/<id>/brief.md` | 该轮假设、诊断、检索词、事前门槛、结论回填 |
| `rounds/<id>/candidates.csv` | 该轮 search 的原始候选（含摘要） |
| `rounds/R17_illiq_neutral/` | 已按下一轮议题预建的示例（可直接用或改名） |

## ledger.csv 字段

`ref_id`（`ax:`/`doi:`/`s2:`/`man:` 前缀）· `round` · `added_date` · `source` · `title` · `year` · `venue` · `url` · `status`(题录/摘要/全文) · `method` · `metric_def` · `sample_period` · `market` · `finding` · `reproducible`(yes/no/na) · `relevance`(high/mid/low) · `decision`(adopt/watch/reject) · `reject_reason` · `note`
