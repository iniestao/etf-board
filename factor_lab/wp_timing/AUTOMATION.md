# 市场日报 · WorkBuddy 定时任务配置

15:10 的日报靠 WorkBuddy 的「自动化 → 定时任务」触发（仓库的 GitHub Actions 不负责这一步，
读的是本地 `dist/` 与 `factor_lab/stocks.db`，云端 runner 没有这些文件）。

## 任务参数

| 项 | 值 |
|---|---|
| 名称 | 市场日报（交易日 15:10） |
| 执行频率 | 每周，勾选周一至周五，时间 15:10 |
| 工作空间 | etf_board 项目目录 |
| 权限 | 完全访问（要跑 python、git commit + push） |
| 模型 / 技能 | 默认；不需要额外技能（`run_daily.py` 会自动找 `a-share-warplan-review`，找不到就退回涨跌停池） |

非交易日由脚本自己拦（退出码 2），所以也可以选「每天 15:10」，不用手动避开节假日。

## 提示词（整段复制）

```
每个交易日 15:10，在 etf_board 项目目录里自动出当天的市场日报：

1. 运行 `python3 factor_lab/wp_timing/run_automation.py`
   - 退出码 2：今天不是交易日（或行情还没更新到当天），直接结束，不写文字、不发布
   - 退出码 1：报错，把最后 20 行输出贴出来并结束
   - 退出码 0：底稿已生成 dist/report/<今天>.json
2. 读 dist/report/<今天>.json 的 data，把点评写进同一文件的 text 字段（结构照 reports/2026-12-28.json 的 text）：
   - headline：3 条字符串，每条一句话结论 + 关键数字（大盘与成交、ETF 全景与位置、微盘择时或板块情绪）
   - sections：{"market": "...", "sectors": "...", "etf": "...", "microcap": "..."}，每栏 1–3 句
   - disclaimer 沿用 12-28 那段口径说明，by 写 "WorkBuddy"
   - 所有数字必须来自 data，逐字核对，不得编造或改口径
3. 运行 `python3 factor_lab/wp_timing/publish_report.py`
   - 校验 text → 复制到 reports/<date>.json → 刷新 index → commit + push main
   - 若提示 push 失败，重试一次；仍失败就停在本地并报告错误
4. 用 3 行汇报：日期 / headline 三条 / 发布结果（commit）
```

## 手动补跑某天

```
python3 factor_lab/wp_timing/run_daily.py --date 2026-12-31
# 写完 text 后
python3 factor_lab/wp_timing/publish_report.py --date 2026-12-31
```

## 文件职责

- `run_automation.py`：交易日闸门（新浪日线 sh000001 最新日期 == 今天）→ 调 `run_daily.py` → 打印底稿提示。非交易日退出 2。
- `run_daily.py`：复盘（`a-share-warplan-review`）→ `report_daily.py` 出 `dist/report/<date>.json` 的 data → `build_report_html.py` 静态页。
- `publish_report.py`：校验 text 后复制到 `reports/` 并 push；`sync-report.yml` 接住 push 重算索引。
