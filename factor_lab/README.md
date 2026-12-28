# 因子实验室（factor_lab）

ETF 指数 + A 股个股的因子研究，2026-11 ~ 2026-12 共 21 轮。
**统一总览见 `/workspace/因子研究总览.html`（精简版）**；逐轮详细报告在 `../*.html`。
2026-12-15 做过一次清理：一次性探索脚本与中间缓存已删，保留主线代码与最终结果（见文末）。

## 一句话结论

- **ETF 横截面没有可交易 alpha**（468 条指数有效独立标的 ENB 仅 3.4；257 个因子样本外夏普 −0.7）。
  唯一活下来的是路径效率 `PE` 与 Alpha101 的 `a028`（watch，均未过 deflated t 3.05）。
- **A 股个股有真实 alpha**：`AMT20`（成交额）、`ILLIQ20`（非流动性）、`LIMIT20`（涨停）、`MAX20`、`IVOL60`，
  IC 0.07~0.10、t_IC 4~6，逐年同号；但组合端受换手成本约束。
- **特征工程 / 各类模型 / 异构融合全部没有增量**：ETF 指数上 7 个模型全负；4,348 只 A 股上
  最好的模型（ExtraTrees，仅 74 个基础 rank）净 +3.5~4.2%，仍输给单因子 `+ILLIQ20`（8.6%）。
- **持有期与换手约束比模型重要**：月频 20 日 + top10% 把 `+ILLIQ20` 做到净 **11.70%/年**
  （t 1.88，换手 8.9×，盈亏平衡 81bp）。瓶颈已从成本转为**样本外衰减**（out t 1.3~1.9 vs in 4.5~5.5）。
- **第 17 轮（文献调研 R17）中性化检验**：ILLIQ20 与 log 市值 Spearman −0.755；行业+市值中性化后
  out 净 **7.31%/t 2.29**（仅行业 11.71%、仅市值 6.76%），但**五分位不单调**（仅 q5 +7.4% 显著），
  且对口径敏感（对 log(ILLIQ) 中性化仅 0.98%/t 0.97）→ 未过事前门槛，**否决**。
- **第 18 轮（华福 #4 微盘择时复现）**：自建 400 成分代理（与万得微盘指数日收益相关 0.9916）上，
  MA15 趋势锚 19.4%/夏普 1.11/回撤 −17.6%（买入持有 18.3%/−46.7%），**MA15+底部拐点 23.9%/1.31/−16.4%**；
  底部信号 14 次、15 日胜率 92.9%（研报 16 次/93.75%）。**顶部模块复现失败**（10 种口径全部负贡献，
  高位样本内触发 vs 非触发 10 日收益 2.06% vs 2.18%）→ 缺盘口主力资金。当 `+ILLIQ20` 月频组合的 gate：
  月频执行是灾难（超额 11.6%→−3.2%），日频 overlay 在 2024-26 夏普 0.88→1.90，但 2020-23 年化 33.7%→16.6%；
  全段 2020-26 30.9%→25.4%/−38.5%→−16.2% → **是风险开关，不是 alpha**。
- **第 18 轮补充 · 微盘 400 指数 v2（2026-12-28 重建）**：v1 的样本只有 4,348 只（缺 991 只沪深股，其中 437 只小票）、不剔 ST、市值用 2026-12 快照回推——三项口径缺口。补齐 5,338 只全 A + 每日剔 ST（深市简称变更表 / 沪市公告还原）+ point-in-time 总股本重算后：与万得 8841431.WI 日收益相关 **0.9993**（v1 0.9922）、跟踪误差 **1.05%/年**（3.94%）、累计 **+411.5%** vs 万得 +383.6%（v1 479.2%）、最大回撤 −46.6% vs −46.7%（v1 −44.4%）。残差只剩 2020（+6.3pp）/2021（+3.9pp）。`panel.csv` / `wp_kline.csv` 仍是 v1，第 18 轮择时回测尚未用 v2 重跑。
- **第 19 轮（#32 DFQ~TimesNet 零件）**：60 日 rfft 造 18 个周期特征（谱占比/熵/相位/主频振幅/FFT 外推/周期残差/R²），
  in 段最高 |t_IC| 2.1、无一过门槛，分域（高/低周期强度）无差异；
  `amt_surp`（当日成交额 − 周期拟合）IC −0.048/−0.063（t −2.9/−3.4），但与简单 z
  `(ln 成交额−60日均)/60日std` 相关 0.758 且弱于 z（out −0.080/t −3.83），对 z 正交后 t −0.56
  → **周期拟合无增量，信号是成交额 z 值**；z 换手 21×、净 −15~−21%，插进 +ILLIQ20 后净 12.18%→11.05%（不采纳）。
- **第 20 轮（#33 GFlowNet 低相关挖掘）**：DSL 1,962 个表达式（6 base × 6 op × 4 win 单层 144 + 嵌套 1,728 + 二元 90），
  reward = |t_IC| − 6·max(0, maxcorr−0.35)；无惩罚 top15 全是 `max(la,*)` 族（maxcorr 0.93~1.0），惩罚后 top15 降到 0.38；
  GFlowNet(TB) 7 步 token 生成、2,000 步收敛（loss 51.3→0.17、logZ 8.49、Spearman(logP_F,logR) 0.825）；
  采样 top15 中 8 个 out |t_IC|≥2（`std(std(lv,60),5)` −5.06、`std(delta(la,60),5)` −4.34、`corr(ar1,r20,60)` −2.86）；
  组合：50/50 等权被稀释（净 10.7%→10.2%），**α=0.2 插值 out 净 10.69%→13.06%**（`corr(ar1,r5,60)`，t_IC 2.10→2.35，换手 8.8→9.7×），
  筛子法 out 超额 14.1%/t 2.27（基准 13.35%/1.96）→ **「相关惩罚 + 小权重插值」流水线可用**。
- **第 21 轮（#23 东方证券《高维环境下的最优因子择时》→ 4 因子池检验）**：4 个同族因子腿（+ILLIQ20 / −AMT20 / −MAX20 / −VOL20，实际 2 簇：0.87、0.93）、
  7 个信号（因子 3m/12m 收益、6m 波动 + 市场 3m 收益、60d 波动、diffusion、flow_breadth），4×7+4=32 个择时组合、51 个月训练 / 34 个月 OOS；
  回归 t：in 段 4/28 |t|>2（全是 flow_breadth，2.3~3.0），**out 段 0/28**（max 1.40）；
  三层收缩（LW + ridge λ验证 + 总敞口归一）OOS：+ILLIQ20 单因子 **12.55%/1.19**、4 因子等权 5.86%、静态 MVO 9.37%、
  择时多空 4.77%/0.52（扣费 2.95%）、纯多 12.28%/0.98（扣费 10.86%）→ 无一打过单因子；λ=0 时换手 9.45×、扣费 4.26%；
  → **无择时信号，框架自动退化为静态；不采纳**；可拿走的只有「timing portfolio + λ 验证」合成写法。
- **arXiv 100 篇**：61 个可测试信号里只有 `ARX_VR20_60_W120`（方差比多尺度差）过全部门槛
  （out 净 10.24%/年，t 4.82，maxcorr 0.317）；但因 2026 贡献约一半超额，仍按候选/watch 跟踪。
- **当前准入：admitted 0，watch 2（PE、a028）**；另加 watch 候选 `ARX_VR20_60_W120`。

## 统一口径

| 项 | 设置 |
|---|---|
| 样本 | ETF 指数：1,617 只 ETF → 468 条指数（2019-01 起）；个股：4,348 只 A 股（2017-01 起） |
| 切分 | in = 2020-01..2023-12 定方向；out = 2024-01..2026-11 只检验；方向只用 in 决定 |
| 信号处理 | 截面组内 rank、min_n=4；EMA10 平滑；top20% 等权多头相对全池等权 |
| 成本 | ETF 单边 5bp；个股单边 15bp（原组合脚本另用双边口径）；按换手扣，算盈亏平衡 bp |
| 门槛 | t_out≥1.5 且净>0；maxcorr<0.5（对 184 旧因子）；五分位单调；deflated t（N=500 → 3.05）；BH-FDR |
| 个股可交易 | raw≥2 元、20 日均额≥1e7、剔除涨跌停（创业/科创 19.5%，其余 9.5%） |

踩过的口径坑已写进各轮报告：PCF 的净值/持仓是 T−1、净值日期按原文而非固定滞后、权重用原始价收益用后复权价、
期初权重算成分收益、`shift(1)` 后布尔掩码要 `fillna(False)`、ETF 聚合不是稀释而是改变信号性质。

## 轮次索引

| 轮次 | 主题 | 关键结果 | 去留 |
|---|---|---|---|
| 1-2 | 257 因子（101 Alpha101 + 56 技术 + 100 量价）在 ETF 指数面板 | 样本外夏普 −0.7；IC 符号一致率 53% | 无因子可实盘 |
| 3 | 换信息维度：份额、状态择时、短持有期、分池 | 份额 IC −0.043/t −2.0（正交但弱）；波动率状态 WF 超额 +2.74%/t 3.19；1 日信号毛 6~14% 但成本 16~19%；宽基池 IC 强 2.2× | 宽基池 5 日 a060 毛 5.4% 为唯一落地组合；其余否决 |
| 4 | PCF 持仓/折溢价/股指期货基差 + 沉到个股 | 12 个 PCF 因子全否决（TRACK 是报价噪声，同指数价差 6bp 不累积）；折溢价 5 日 IC −0.066/t −4.64；个股 AMT20 IC −0.101/t −32.7，组合年化 17.7%；ETF 把个股 alpha 过滤掉 90% | 折溢价/份额留作观察；个股 alpha 成立 |
| 5 | 涨停是虚火：`LIMIT20` | Rank IC −0.0946/t −48.6，11 年全负；剔除涨停年化 7.49→9.82%；聚合到 ETF 方向反了 | 可落地排除规则 |
| 6-8 | β、状态与择时（旁支，报告 `beta_regime/sensitivity/timing_*/intraday`） | 状态事前判不出；六簇 SMA200 闸门年化 8.01→7.88%、最大回撤 −17.6→−12.6%、夏普 0.79→1.065；日内追涨只是方向放大器 | 提高信息比，不提高总收益；仅作超配/减配开关 |
| 9（含后续） | AlphaPROBE 四步：因子图 / 贝叶斯检索器 / 准入 / 状态门控 | 251 节点图；检索器不提高通过率（top15 out t 中位 −0.83 vs 全池 −1.74）；准入 0 admitted / watch 2（PE、a028）；门控 `MOM20×vol_low` out t 3.30、安慰剂 p 0.06；PE 同父变异 0 升级；12 个正交叶子全 rejected | 图与准入是当前主档案 |
| 11 | 连续挖因子：19 方向 62 候选 | 0 通过；次新 ETF 上市首月 −0.36%/t −2.59（排除规则）；PE 月频净 9.8%/盈亏平衡 35.7bp | 仍只有 PE 可看 |
| 12 | arXiv 100 篇（第一轮）：39 信号 | 唯一全门槛候选 `ARX_VR20_60_W120`：out 净 10.24%/t 4.82、IC 0.0209、换手 12.3×、BE 46.5bp、maxcorr 0.317 | watch 候选（2026 贡献约一半） |
| 13 | arXiv 剩余 74 篇：22 新信号 | 最高 t_out 0.94，全部未过；100 篇最终 tested 16 / proxy 40 / method 35 / no_data 9 | 准入不变 |
| 14 | 灵均 Kaggle 复盘落地（一）：ETF 指数 | 199 因子×7 变换=1369 特征；消融只有 +z 略好（t 0.36→0.86）；7 模型 out t −1.4~+0.2；融合 t −0.43 | 特征/模型/融合均无增量 |
| 15 | 灵均复盘（二）：4,348 只 A 股 | 77 因子×7 变换=525 特征；ET 仅 rk：IC 0.0952（t_IC 5.94）、净 3.49%（平滑 4.19%）；单因子 ILLIQ20 净 8.55%、AMT20 7.69%；特征加得越多越差 | 模型打不过单因子 |
| 16 | 持有期 × 换手约束（组合层） | 20 日持有 IC +30~50%、换手 −30~50%；+ILLIQ20 月频 top10% 净 **11.70%/t 1.88**、AMT20 8.87%、comp4 6.27%、ET 5.64% | 当前最优可执行配置（R17 后降级） |
| 17 | 文献调研 R17：ILLIQ20 行业+市值中性化（`sprint_r17_neutral.py`） | 中性化后 out 净 7.31%/t 2.29、IC 0.035，但五分位 −0.6/−0.2/−3.5/−3.0/+7.4 不单调；仅行业 11.71%、仅市值 6.76%、log 口径 0.98%；与 size 相关 −0.755 | 未过门槛，否决（非纯 size beta） |
| 18 | 华福 #4 微盘择时复现（`wp_timing/`）：MA15 趋势锚 + 底部拐点 + 顶部拐点 + 当 `+ILLIQ20` 的 gate | 至研报止点：买入持有 18.3%/0.66/−46.7%；MA15 19.4%/1.11/−17.6%；**MA15+底部 23.9%/1.31/−16.4%**；+顶部 14.3%/0.96。底部 14 次信号/胜率 92.9%（研报 16/93.75%）。顶部 10 口径全负（高位样本内触发 2.06% vs 非触发 2.18%）。gate：月频超额 −3.2%；日频 overlay 2024-26 夏普 0.88→1.90，2020-23 33.7%→16.6%，全段 30.9%→25.4%/回撤 −38.5%→−16.2% | 趋势锚+底部可用（需日频执行）；顶部否决；gate 只是风险开关 || 18 | 华福 #4 微盘择时复现（`wp_timing/`）：MA15 趋势锚 + 底部拐点 + 顶部拐点 + 当 `+ILLIQ20` 的 gate | 至研报止点：买入持有 18.3%/0.66/−46.7%；MA15 19.4%/1.11/−17.6%；**MA15+底部 23.9%/1.31/−16.4%**；+顶部 14.3%/0.96。底部 14 次信号/胜率 92.9%（研报 16/93.75%）。顶部 10 口径全负（高位样本内触发 2.06% vs 非触发 2.18%）。gate：月频超额 −3.2%；日频 overlay 2024-26 夏普 0.88→1.90，2020-23 33.7%→16.6%，全段 30.9%→25.4%/回撤 −38.5%→−16.2% | 趋势锚+底部可用（需日频执行）；顶部否决；gate 只是风险开关 |
| 19 | #32 DFQ~TimesNet 零件：FFT 周期特征（`cycle/sprint_cycle.py`） | 18 个特征（谱/外推/残差/R²）：in 最高 |t_IC| 2.1，无过门槛；分域无差异；`amt_surp` −0.048/−0.063 但 = 简单 z（相关 0.758，z 更强 −0.080）；z 换手 21×、插进 ILLIQ20 净 12.18%→11.05% | 周期无增量，不采纳 |
| 20 | #33 GFlowNet 低相关挖掘（`gflownet/sprint_gfn.py`）：1,962 表达式 + 相关惩罚 + TB | 无惩罚 top15 maxcorr 0.93 → 惩罚后 0.38；GFN 保真度 0.825；采样 top15 中 8 个 out |t_IC|≥2，最强 `std(std(lv,60),5)` −5.06、`std(delta(la,60),5)` −4.34；α=0.2 插值 out 净 10.69%→13.06%（`corr(ar1,r5,60)`）、筛子法 14.1%/2.27 | 流水线可用（小权重插值，非替代） |
| 21 | #23 高维因子择时（`timing/sprint_timing.py`）：4 因子 × 7 信号 timing portfolio + 三层收缩 | 4 腿 2 簇（0.87/0.93）；28 个回归 in 4/28 \|t\|>2（flow_breadth 2.3~3.0）、**out 0/28**；OOS：+ILLIQ20 12.55%/1.19、4 因子等权 5.86%、静态 MVO 9.37%、择时多空 4.77%/0.52（扣费 2.95%）、纯多 12.28%/0.98；λ=0 换手 9.45× 净 4.26% | 无择时信号，不采纳；方法留作合成护栏 |

## 当前保留的"活着"的东西

| 对象 | 数字 | 状态 |
|---|---|---|
| `PE`（净涨幅 ÷ 路径长度） | out t 1.98、净 4.62%/年、BE 13.4bp、maxcorr 0.403、单调 pass | watch（未过 deflated t） |
| `a028`（Alpha101） | out t 2.81、净 4.71%/年、BE 10.9bp、maxcorr 0.465 | watch（未过 deflated t） |
| `ARX_VR20_60_W120` | out 净 10.24%/年、t 4.82、IC 0.0209、换手 12.3×、BE 46.5bp、maxcorr 0.317、单调 0.90 | watch 候选（未入 graph） |
| `+ILLIQ20` 月频 20 日 top10% | 净 11.70%/年、t 1.88、换手 8.9×、BE 81bp；R17 中性化后 7.31%/t 2.29 但五分位不单调 | 第 17 轮未过门槛 → 否决 |
| `MOM20 × 1[vol20 滚动分位≤0.3]` | on 期 out t 3.30；21% 时间在场，全期净 1.84%/t 3.21 | 权重开关，不是独立策略 |
| 排除规则 | 次新 ETF 首月跑输 −0.36%（t −2.59）；个股近 20 日涨停过不碰 | 可直接用 |

## 代码地图（清理后 75 个跟踪文件）

| 模块 | 文件 |
|---|---|
| 数据/面板 | `panel.py`（ETF→指数面板）、`fetch_stocks.mjs` `import_stocks.py`（个股）、`fetch_pcf.py` `fetch_pcf_sse.py` `pcf_daily.py` `pcf_ic.py`（PCF）、`fetch_shares.py`、`fetch_basis.py`、`export_increment.py` `merge_increments.py`（备份增量）、`update_stocks.sh`（把 factor-data 日线增量合进本地 stocks.db）、`universe*.txt`、`idx_groups.json` |
| 评估底座 | `factors.py`（100 因子）、`evaluate.py`、`sprint_lib.py`（统一 Ctx 口径）、`wf.py`、`portfolio.py`、`alpha_on_index.py` `alpha_stats.py`、`build_state.py`、`export_lab.py` |
| AlphaPROBE | `graph.py` → `graph/factor_graph.jsonl`（251 节点）、`retriever.py`、`admission.py`、`gate.py` `gate_robust.py` `gate_scan.py` `pe_siblings.py`、`pilot.py`、`orthogonal.py`、`fix_wf_dir.py` |
| 第 11 轮挖掘 | `sprint_{size,pcf,mom,calendar,dividend,ml,val,vol,crowd}.py`、`sprint_ledger.csv` |
| arXiv | `arxiv_fetch.py` `arxiv_map.py` `arxiv_map2.py` `arxiv_try.py` `arxiv_try2.py` `arxiv_diag2.py` `arxiv_vr_check.py`、`arxiv_factor_map.csv` / `arxiv_selected100.csv` / `arxiv_papers.csv` |
| 第 18 轮 | `wp_timing/build_panel.py`（万得微盘指数 + 自建 400 成分面板 → `panel.csv`）、`wp_timing/sprint_wp.py`（三段式/底部事件/顶部 10 口径/MA 遍历）、`wp_timing/sprint_wp_gate.py`（+ILLIQ20 重建 + 月频/日频 gate）、`build_wp_report.py`；`wp_timing/wp_index.csv`、`wp_timing/panel.csv`；日 K 线：`update_stocks.sh`（合增量）→ `wp_timing/build_panel.py` → `wp_timing/build_members.py`（400 成分掩码）→ `wp_timing/fetch_ohlc.mjs`（1,731 只成分 OHLC 新浪 klc）→ `wp_timing/build_kline.py`（复权 + 合成 OHLC → `wp_timing/wp_kline.csv`）→ `wp_timing/build_kline_report.py` + `kline_report_tpl.html`（+ `echarts.min.js`）→ `/workspace/自编微盘指数_日K线.html`；对比详情 `build_compare_report.py` + `compare_report_tpl.html` → `/workspace/自编微盘400_vs_万得微盘_对比细节.html`；每天 19:40 由 `.github/workflows/update-wp.yml` 自动重跑（`update_stocks.sh` → `update_wp_index.py` → build_panel → build_members → fetch_ohlc → build_kline），只把 4 个 csv/清单提交回 main |
| 第 18 轮 v2 | `wp_timing/fetch_equity_hist.py`（5,338 只总股本变动史 → `equity_hist.csv.gz`）、`wp_timing/fetch_st_hist.py`（ST 区间 → `st_spells_sz.csv` / `st_spells_sh.csv`）、`wp_timing/build_panel_v2.py`（全 A + PIT 总市值 + 剔 ST → `panel_v2.csv` / `members_v2.npz`）、`wp_timing/build_kline_v2.py`（→ `wp_kline_v2.csv` / `ohlc_cache_v2.npz`）、`build_kline_report_v2.py` + `kline_report_v2_tpl.html`、`build_compare_report_v2.py` + `compare_report_v2_tpl.html`；报告：`/workspace/自编微盘指数_日K线.html`、`/workspace/自编微盘400_vs_万得微盘_对比细节.html`。重跑：`fetch_st_hist.py`（3 min）→ `build_panel_v2.py`（18s）→ `build_kline_v2.py`（15s）→ 两个 report。**自动更新已切到 v2**：`.github/workflows/update-wp.yml` 每交易日 19:40 跑 update_stocks.sh → merge_extra_daily.py（合上 daily_extra.parquet：补齐的 990 只日线，Release 基线只有 4,348 只 ETF 池）→ update_wp_index.py → build_panel_v2.py → fetch_ohlc.mjs（member_codes_v2.txt）→ build_kline_v2.py，提交 panel_v2 / panel_v2_full / members_v2.npz / member_codes_v2.txt / wp_kline_v2.csv；每月 1 日顺带跑 fetch_equity_hist.py + fetch_st_hist.py 刷新静态表（失败沿用旧表）。v1 的 build_panel/build_members/build_kline 留在仓库但不再自动跑 |
| 第 21 轮 | `timing/sprint_timing.py`（4 因子月超额 + 7 信号 + 28 回归 t + timing portfolio 三层收缩 OOS + λ 选择）、`build_timing_report.py`；输出 `out_timing_*.csv` |
| 第 19-20 轮 | `cycle/sprint_cycle.py`（FFT 18 特征 + 分域 + 对照 + 组合）、`gflownet/sprint_gfn.py`（DSL 枚举 + reward + GFlowNet TB + 全样本验证 + 组合）、`gflownet/sprint_gfn_combo.py`（α 插值 / 筛子）、`build_cycle_gfn_report.py` |
| 第 14-17 轮 | `sprint_fe.py` `sprint_fe_models.py` `sprint_fe_seq.py`；`sprint_fe_stk.py` `sprint_fe_stk_models.py` `sprint_fe_stk_extra.py`；`sprint_hold_stk.py` `sprint_hold_stk_extra.py`；`build_fe_report.py` `build_fe_stk_report.py` `build_hold_report.py`；`fetch_stk_meta.py`（申万行业+总市值快照 → `stock_meta.csv`）、`sprint_r17_neutral.py`（R17 中性化检验） |
| 文献调研 | `lit_review/lit.py`（三态台账 + arXiv/S2/Crossref 检索）、`lit_review/ledger.csv`、`lit_review/rounds/<id>/`（brief + candidates） |
| 数据 | `stocks.db`（1.1GB，4,348 只日线）、`pcf.db`、`shares.db`、`futures.db`、`wf_ex.parquet`、`state.parquet`、`orth_ex.parquet`、`alpha101_index.parquet` |

## 复跑

```bash
# 1) 旧因子面板 & 因子图（恢复 AlphaPROBE 档案）
python3 panel.py && python3 factors.py && python3 wf.py
python3 graph.py && python3 retriever.py && python3 admission.py && python3 gate.py
python3 gate_robust.py && python3 gate_scan.py && python3 pe_siblings.py && python3 orthogonal.py

# 2) 第 14 轮（ETF 指数特征×模型，需先有 alpha101_index.parquet）
python3 sprint_fe.py && python3 sprint_fe_models.py && python3 sprint_fe_seq.py
# 3) 第 15 轮（个股特征×模型，重建 stk_fe_* 缓存，约 4.5 分钟）
python3 sprint_fe_stk.py && python3 sprint_fe_stk_models.py && python3 sprint_fe_stk_extra.py
# 4) 第 16 轮（持有期×换手，依赖第 15 轮产物）
python3 sprint_hold_stk.py && python3 sprint_hold_stk_extra.py
# 5) 第 17 轮（R17 中性化检验，独立于 15/16 的缓存，约 25s）
python3 fetch_stk_meta.py && python3 sprint_r17_neutral.py
# 6) 第 18 轮（微盘择时复现，panel 14s + 回测 0.6s + gate 11s）
python3 wp_timing/build_panel.py && python3 wp_timing/sprint_wp.py && python3 wp_timing/sprint_wp_gate.py && python3 build_wp_report.py
# 7) 第 19-20 轮（周期特征 45s；GFlowNet 357s 含枚举 240s；组合 33s）
python3 cycle/sprint_cycle.py && python3 gflownet/sprint_gfn.py && python3 gflownet/sprint_gfn_combo.py && python3 build_cycle_gfn_report.py
# 8) 第 21 轮（因子择时检验，13s）
python3 timing/sprint_timing.py && python3 build_timing_report.py
```

第 14-16 轮的大型 npz/bin 缓存（`fe_cache.npz`、`stk_fe_X.bin` 等）已删，按上面顺序重跑即可再生（14 轮 57s / 15 轮约 11 分钟 / 16 轮约 1 分钟）。

## 文献调研模板（lit_review/）

照 Auto-Quant 的 quant-literature 固化：每轮一个单一假设 → 多源检索（arXiv / Semantic Scholar / Crossref；中文研报手工 `add`）→ 三态台账（`题录→摘要→全文`）→ `adopt` 必须全文且每轮 ≤1 条。
```bash
PY="python3 factor_lab/lit_review/lit.py"
$PY new --id R17 --hypothesis "..." --diagnosis "..." --query "amihud illiquidity"
$PY search --round R17          # 检索词缺省读 brief.md
$PY add --round R17 --source 研报 --title "..." --venue 国金金工 --year 2026 --url "..."
$PY status <ref_id> --status 全文 --decision adopt --finding "..."
$PY check --round R17 && $PY show --round R17
```
详细字段与调用方式见 `lit_review/README.md`；`rounds/R17_illiq_neutral/` 已按下一轮议题预建。

## 2026-12-15 清理说明

- 删除 **194 个跟踪文件**：前两轮诊断脚本、第 3-5 轮一次性验证、第 6-8 轮 β/择时全部脚本与 `out_tl/`（报告仍在 `../*.html`）、旧报告生成器、`arxiv_100_report*.md` 副本。
- 删除 **58 个未跟踪旧产物/缓存**：`out_*` 旧中间表、`fe_cache.npz`、`stk_fe_X.bin`（3.5GB）等。
- 保留：数据源文件、主线研究脚本、`graph/` 档案、第 11-16 轮结果 CSV 与最后三份报告生成器。
- 所有删除都在 git 历史里：需要旧脚本时 `git checkout <commit> -- factor_lab/<file>` 即可找回。
- 同日第二轮「产物清理」：删除 79 个运行产物（73 个 `out_*.csv`、4 个 parquet：`alpha101_index` / `wf_ex` / `orth_ex` / `state`、`lab_data.json`），共约 211MB；`out_pcf_daily.csv`（53MB）也删。这些文件本就在 `.gitignore` 里、不在 git 历史，结果已固化为 `../*报告.html`，需要时按上面「复跑」重跑即可再生。保留 4 个数据库（`stocks.db` / `pcf.db` / `shares.db` / `futures.db`）、全部脚本、`graph/` 档案与 `sprint_ledger.csv`。
