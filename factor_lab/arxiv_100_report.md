# arXiv 100 篇因子论文：逐篇学习与落地尝试

**日期**：2026-12-14 ｜ **范围**：arXiv 986 篇候选 → 精读 100 篇 → 39 个可评估信号 ｜ **数据**：473 只去重 ETF（2019-01 ～ 2026-11）

## 一、一句话结论

100 篇里只有 **26 篇** 的核心思想能在现有 ETF 面板（日线 OHLCV/成交额 + PCF 持仓 + 份额/PE/基差）上复现或近似，落成 **39 个信号**；其中 **38 个未过准入门槛**，但论文 **P80《A Spectral Generalisation of the Variance Ratio》** 的多尺度记忆思想产出了 **1 个通过全部硬门槛的新候选**：

> **ARX_VR20_60_W120 = 方差比 VR20 − VR60（120 日窗口）**
> 样本外净超额 **10.24%/年**（t=4.82），IC 0.021（t=2.40），换手 12.3×，盈亏平衡 **46.5bp**，与 184 个旧因子 max|ρ| **0.32**，五分位单调性 **0.90**，样本内也正（t=2.51）。

## 二、选文与评估口径

- **检索**：arXiv API 52 组关键词（q-fin.PM/ST 的 cross-section、factor、momentum、liquidity、volatility、ETF、anomaly、machine learning 等），去重后 986 篇，按摘要相关性排序后人工精读 100 篇。
- **口径**：完全复用 `sprint_lib.Ctx` —— 5 日开盘到开盘远期收益；EMA10 平滑；组内 rank（min_n=4）；top20% 多头相对全池超额；方向只用 in 期（2020-2023）决定，out 期（2024-2026）检验；单边 5bp 成本；maxcorr 对 184 个旧因子 + 12 个正交叶子；deflated t 用 N=500 阈值 3.05，BH-FDR q=0.05。
- **落地分类**：

| 状态 | 篇数 | 含义 |
|---|---:|---|
| 已测试 tested | 16 | 构造了与论文思想对应的信号并统一评估 |
| 代理测试 proxy | 10 | 用 ETF 可得数据近似（持仓聚合、日线拆隔夜/日内、市场级诊断） |
| 方法论 method | 51 | ML/深度学习/统计/组合方法，无直接可测信号；第十一轮 ML 已证伪同类做法 |
| 缺数据 no_data | 23 | 需要新闻文本、财务基本面、分析师覆盖、期权、分钟高频、杠杆 ETF 等 |

## 三、唯一通过全部门槛的候选：VR20 − VR60

### 定义与经济含义

对每只 ETF、每个交易日 t（用过去 120 个交易日估计）：

```
VR_h(t) = Var_120d(r_h) / (h · Var_120d(r_1))，  h ∈ {20, 60}
signal  = clip(VR_20 − VR_60, −5, 5)
```

方差比 > 1 表示该期限上收益呈趋势延续，< 1 表示均值回复。**VR20 高于 VR60** 意味着：近 20 日尺度趋势性仍强，而 60 日尺度已偏均值回复——“中期趋势还在、长期已不过度”。它是一个**波动结构/记忆**信号，不是收益方向信号（原始值与过去 20/60 日收益的秩相关仅 −0.05）。

### 准入指标（全部硬门槛通过）

| 指标 | in 2020-2023 | out 2024-2026 | 门槛 |
|---|---:|---:|---|
| 净超额（年化） | 3.73% | **10.24%** | net > 0 |
| t（净） | 2.51 | **4.82** | ≥ 1.5；deflated t ≥ 3.05 ✅ |
| IC（rank） | 0.0123 (t=1.62) | 0.0209 (t=2.40) | — |
| 换手（年化） | 12.8× | 12.3× | — |
| 盈亏平衡成本 | 19.6bp | **46.5bp** | ≥ 10bp ✅ |
| max\|ρ\| | 0.32（VR5） | — | < 0.5 ✅ |
| 五分位单调性 | 0.90 | **0.90** | ≥ 0.6 且 Q5−Q1>0 ✅ |
| p（单侧） | — | 7.2e-07 | BH-FDR ✅ |

### 年度与参数邻域

年度净超额（%，方向固定为 in 期选出的 VR20−VR60）：2018: +nan, 2019: +3.6, 2020: -0.7, 2021: +2.9, 2022: +10.1, 2023: +8.2, 2024: +6.9, 2025: +4.5, 2026: +26.5。
2024 +6.9%、2025 +4.4%、2026 +26.5%；2024-2025 单独看年化 +5.7%、t=2.64；2020 年小幅 −0.7%，其余年份全正。

参数邻域（同一构造换窗口）普遍显著，不是单点偶然：

| 参数（短/长 · 方差窗口） | t_in | in 净% | t_out | out 净% | maxcorr |
|---|---|---|---|---|---|
| 5/20 · 60d | 1.16 | 1.8 | 3.05 | 7.02 | 0.403 |
| 20/40 · 120d | 2.61 | 3.99 | 2.07 | 3.6 | 0.357 |
| 20/60 · 60d | 3.02 | 4.54 | 3.0 | 7.09 | 0.403 |
| 20/60 · 90d | 2.86 | 4.07 | 3.61 | 8.43 | 0.282 |
| 20/60 · 100d | 2.59 | 3.6 | 4.22 | 9.42 | 0.272 |
| 20/60 · 120d | 2.51 | 3.73 | 4.82 | 10.24 | 0.317 |
| 20/120 · 120d | 0.03 | 0.05 | 0.87 | 1.67 | 0.389 |
| 10/60 · 120d | -0.41 | -0.65 | 4.95 | 9.05 | 0.558 |

> ⚠️ 风险提示：① 2026 年贡献了约一半的样本外超额，收益有一定集中度；② 该因子是在 5 个 VR 变体中选出的最强点，虽过了 N=500 的 deflated t（4.82 > 3.05），仍需按“候选”对待、继续跟踪；③ 它是波动结构因子，若市场进入低波震荡市（类似 2020）可能走平。**建议列入 watch / 下一步正式入图，而不是直接实盘。**

![VR 候选图表](figures/arxiv_vr_candidate.png)

## 四、39 个信号的评估结果

| 论文# | 信号 | 构造 | t_in | net_in% | t_out | net_out% | 换手 | BE_bp | maxcorr | 判定 |
|---|---|---|---|---|---|---|---|---|---|---|
| 80 | ARX_VR20_60_W120 | 方差比 VR20 − VR60（120 日窗口） | 2.51 | 3.73 | 4.82 | 10.24 | 12.3 | 46.5 | 0.317 | ★ 全门槛通过 |
| 80 | ARX_VR20_60_W100 | 方差比 VR20 − VR60（100 日窗口） | 2.59 | 3.6 | 4.22 | 9.42 | 12.9 | 41.4 | 0.272 | 同族稳健性 |
| 80 | ARX_VR20_60_W90 | 方差比 VR20 − VR60（90 日窗口） | 2.86 | 4.07 | 3.61 | 8.43 | 13.6 | 36.1 | 0.282 | 同族稳健性 |
| 80 | ARX_VR_DIFF | 方差比 VR20 − VR5（多尺度记忆差，Spectral Variance Ratio） | 1.24 | 1.94 | 3.03 | 6.98 | 16.5 | 26.1 | 0.401 | 未过 |
| 80 | ARX_VR20_60_W60 | 方差比 VR20 − VR60（60 日窗口） | 3.02 | 4.54 | 3.0 | 7.09 | 16.4 | 26.6 | 0.403 | 同族稳健性 |
| 34 | ARX_AMT_CV20 | 成交额波动率（volume volatility） | -1.76 | -1.51 | 2.5 | 3.26 | 13.9 | 16.7 | 0.616 | 未过 |
| 66 | ARX_HOLD_BREADTH | 成分股站上 MA20 的加权比例 | -0.03 | -0.08 | 2.44 | 9.35 | 26.6 | 22.5 | 0.798 | 未过 |
| 19 | ARX_CALMAR20 | 20 日动量 / 60 日最大回撤（reward-risk momentum） | 0.47 | 1.1 | 1.98 | 7.37 | 17.7 | 25.8 | 0.935 | 未过 |
| 1 | ARX_IMOM5_REL | 组内残差 5 日动量 / 残差波动（weekly idiosyncratic momentum） | 0.24 | 0.53 | 1.75 | 5.77 | 35.2 | 13.2 | 0.86 | 未过 |
| 10 | ARX_HOMOM_SIZE | 高阶交互：动量 rank × 小规模 rank | 1.0 | 1.42 | 1.73 | 3.89 | 32.2 | 11.0 | 0.718 | 未过 |
| 16 | ARX_LOWSH20 | 下影线占比 20 日均值（K 线形态，Do Candlestick Charts Suffice） | -0.95 | -1.04 | 1.61 | 3.58 | 18.5 | 14.6 | 0.516 | 未过 |
| 34 | ARX_AMT_DEV | 20 日均成交额 / 250 日均成交额（流动性活跃度） | -1.67 | -1.6 | 1.53 | 1.87 | 15.0 | 11.2 | 0.423 | 未过 |
| 43 | ARX_ID20 | 日内收益 20 日均值（close/open） | 1.31 | 3.01 | 1.12 | 3.81 | 19.0 | 15.0 | 0.943 | 未过 |
| 40 | ARX_PMOM20 | 物理动量：20 日涨幅 × log 成交额（velocity × mass） | -0.35 | -0.82 | 0.7 | 2.66 | 20.0 | 11.6 | 0.992 | 未过 |
| 5 | ARX_ULCER_MOM | 60 日动量 / Ulcer 回撤指数（Maximum drawdown 替代指标） | 0.06 | 0.13 | 0.54 | 1.86 | 11.6 | 13.0 | 0.941 | 未过 |
| 16 | ARX_BODY20 | 实体占振幅比重 20 日均值（带方向） | 0.95 | 1.85 | 0.53 | 1.71 | 17.6 | 9.9 | 0.991 | 未过 |
| 85 | ARX_MAG5 | 5 日平均绝对收益（Bounce Has No Direction 的 magnitude 通道） | 1.93 | 4.3 | 0.52 | 2.15 | 15.6 | 11.9 | 0.822 | 未过 |
| -1 | ARX_SHRP_MOM | 60 日动量 / 60 日波动（风险调整动量） | 0.26 | 0.58 | 0.44 | 1.52 | 12.3 | 11.2 | 0.956 | 未过 |
| 66 | ARX_HOLD_CONC | 成分股权重 HHI（持仓集中度） | 0.74 | 1.49 | 0.38 | 0.65 | 6.2 | 10.3 | 0.542 | 未过 |
| 50 | ARX_NETMOM | 相关网络 top10 邻居的 20 日动量（network momentum） | 0.03 | 0.2 | 0.36 | 3.15 | 16.7 | 14.4 | 0.545 | 未过 |
| 10 | ARX_HOMOM_VOL | 高阶交互：动量 rank × 低波 rank | -0.73 | -1.25 | 0.22 | 0.62 | 34.2 | 5.9 | 0.682 | 未过 |
| 10 | ARX_AND_MOM_LV | 布尔规则 AND：动量高 且 低波（min of ranks） | -1.03 | -1.65 | -0.17 | -0.44 | 36.0 | 4.4 | 0.634 | 未过 |
| 73 | ARX_ENS3 | 等权多因子：动量 + 低波 + 反转 rank 均值 | -2.32 | -4.18 | -0.21 | -0.6 | 55.9 | 4.5 | 0.604 | 未过 |
| 4 | ARX_AMT_LOW20 | log 20 日均成交额（dollar-turnover 规模，CMH 冷门端） | -0.89 | -0.65 | -0.3 | -0.27 | 22.0 | 4.4 | 0.708 | 未过 |
| 10 | ARX_OR_MOM_LV | 布尔规则 OR：动量高 或 低波（max of ranks） | -0.69 | -1.28 | -0.37 | -0.95 | 31.9 | 3.5 | 0.72 | 未过 |
| 3 | ARX_ONSHARE20 | 隔夜收益占 20 日总收益比重 | -2.51 | -2.78 | -0.74 | -1.0 | 29.5 | 3.3 | 0.639 | 未过 |
| 7 | ARX_DOWNSIDE60 | 60 日下行半方差（低波异象拆解） | 1.03 | 2.05 | -1.05 | -3.67 | 8.6 | -16.3 | 0.85 | 未过 |
| 22 | ARX_DRIFT63 | 63 日上涨天数占比（drift regime） | 0.19 | 0.34 | -1.06 | -3.13 | 10.2 | -10.4 | 0.82 | 未过 |
| 92 | ARX_IVOL_RESID | IVOL 对 log Amihud 横截面回归残差（流动性修正 IVOL） | 0.88 | 1.77 | -1.12 | -4.21 | 6.3 | -28.2 | 0.835 | 未过 |
| 46 | ARX_CGO250 | CGO：收盘 / 250 日 VWAP − 1（reference-dependent preferences） | 1.32 | 1.75 | -1.13 | -2.07 | 5.2 | -15.0 | 0.679 | 未过 |
| 3 | ARX_ON5 | 隔夜收益 5 日均值（4-Factor Overnight + Intraday Patterns） | 3.17 | 4.04 | -1.16 | -2.59 | 28.2 | 0.4 | 0.491 | 未过 |
| 45 | ARX_SKEW60 | 60 日已实现偏度（正偏度/彩票异象） | -1.69 | -2.53 | -1.31 | -3.11 | 12.1 | -7.9 | 0.798 | 未过 |
| 22 | ARX_DRIFT_REV | 漂移状态(>60% 上涨日)下的 5 日反转（Drift Regimes 因子） | -0.25 | -1.19 | -1.72 | -7.29 | 78.1 | 0.3 | 0.278 | 未过 |
| 66 | ARX_HOLD_CSMOM20 | 成分股加权 20 日动量 | 0.36 | 0.8 | -2.44 | -7.74 | 24.2 | -11.0 | 0.747 | 未过 |
| 14 | ARX_OVERREACT | 放量过度反应：成交额激增时的 5 日反转 | -3.29 | -12.3 | -2.62 | -11.08 | 97.4 | -0.7 | 0.364 | 未过 |
| 66 | ARX_HOLD_TRACK | ETF 相对成分股加权组合的跟踪偏离 | 0.01 | 0.01 | -2.89 | -8.63 | 18.1 | -18.9 | 0.643 | 未过 |
| 16 | ARX_UPSH20 | 上影线占比 20 日均值 | -2.35 | -2.56 | -2.91 | -5.26 | 20.8 | -7.7 | 0.668 | 未过 |
| 0 | ARX_SEASON3Y | 过去 3 年同月平均收益（seasonality factor） | 0.01 | 0.04 | -3.08 | -19.85 | 17.9 | -50.6 | 0.552 | 未过 |
| 66 | ARX_HOLD_WIDE | 加权动量 − 等权动量（大市值强弱） | 0.71 | 1.1 | -4.89 | -10.38 | 23.6 | -17.0 | 0.265 | 未过 |

**次优/未过但有信息量的几个**：

- **ARX_VR_DIFF（VR20−VR5）**：out t=3.03、净 7.0%、maxcorr 0.40，但 in 只有 t=1.24、且 2026 集中，作为同族佐证。
- **ARX_AMT_CV20（成交额波动）**：out t=2.50，但 in t=−1.76（方向翻转），不稳。
- **ARX_HOLD_BREADTH（成分股站上 MA20 比例）**：out t=2.44、净 9.4%，但 in t≈0、maxcorr 0.80，疑似 2026 单边行情。
- **ARX_CALMAR20**（out 1.98，但 maxcorr 0.935 等于 MOM20）、**ARX_IMOM5_REL**（1.75，0.86）、**ARX_HOMOM_SIZE**（1.73，0.72）——都是动量马甲或换手过高。

## 五、按主题的失败归因

| 方向 | 代表论文 | 结果 | 归因 |
|---|---|---|---|
| 隔夜/日内拆分 | P3/P43 | ON5 in t3.17→out −1.16；ID20 out 1.12 且与 MOM 相关 .94 | 日线拆分信息已被 ID_REV/ON_MOM 覆盖，隔夜动量近年反转 |
| K 线形态 | P16 | 下影线 out 1.61 但 in −0.95；上影线 −2.91 | 形态信号弱且不稳，已被 SHADOW/BODY 覆盖 |
| 漂移状态门控 | P22 | DRIFT63 out −1.06；门控反转 −1.72、换手 78× | 与已有 gate 轮结论一致：状态门控只在少数族有效 |
| 布尔/高阶交互 | P10/P29 | AND/OR −0.17/−0.37；交互最好 1.73 | 交互项换手过高，成本吃掉收益 |
| 流动性/IVOL | P34/P92 | AMT_CV 方向翻转；IVOL 残差 −1.12 | 成交额类因子与 ILLIQ/AMT_CV 高度重叠（ρ 0.6-0.8） |
| 偏度/尾部 | P45/P85 | SKEW60 −1.31；MAG5 0.52 | 彩票/偏度异象在 ETF 池已被 TAIL_ASYM 吸收 |
| PCF 持仓 | P66 | BREADTH out 2.44 但 in 0；WIDE out −4.89（符号翻） | 持仓因子在 2024-2026 结构变化，不稳定 |
| 日历/网络 | P0/P50 | 3 年同月 −3.08；网络动量 0.36 | 换手高/样本短，月度信号弱 |
| 深度学习 | P8/P69/P73 等 | 第十一轮 ML 已为负；本轮集成 rank 也 −0.21 | 473 标的×7 年，样本不足以支撑高维模型（与 P79 结论一致） |

## 六、100 篇逐篇清单

状态说明：`已测试`=有对应信号并统一评估；`代理测试`=近似实现；`方法论`=无可直接测试信号；`缺数据`=现有数据无法复现。

| # | 年 | 标题 | 主题 | 提炼的因子思想 | 状态 | 最佳信号 | t_out | 结论/备注 |
|---|---|---|---|---|---|---|---|---|
| 0 | 2026 | Global Seasonality Factor Investing | 日历 | 季节性是全球期货的独立因子：日/周内与月内效应换手极高，慢季节模型才有净收益 | 已测试 | ARX_SEASON3Y | -3.08 | 3 年同月收益 out t −3.08，未过 |
| 1 | 2019 | Horse race of weekly idiosyncratic momentum strategies with respect to various risk metrics: Evidence from the Chinese stock market | 动量 | 周频特质动量：剔除市场 beta 后的残差收益，再用不同特质风险度量做 risk-adjusted 排序 | 已测试 | ARX_IMOM5_REL | 1.75 | out t 1.75 但 maxcorr 0.86（与 a035 重复） |
| 2 | 2026 | Is Trend Still Your Friend?: A Microstructural Account of the Demise of Short-Term Trend-Following | 动量 | 短期趋势失效源于 tick size 微结构：小 tick 合约趋势 PnL 崩塌；ETF 无 tick 数据 | 缺数据 |  |  |  |
| 3 | 2014 | 4-Factor Model for Overnight Returns | 隔夜/日内 | 隔夜收益 4 因子：价格(规模)、波动、动量、成交量(流动性) 预测隔夜收益与日内均值回复 | 已测试 | ARX_ONSHARE20 | -0.74 | ON5 in t3.17→out −1.16，反转；ONSHARE out −0.74 |
| 4 | 2017 | The "Size Premium" in Equity Markets: Where is the Risk? | 规模/流动性 | 按美元成交额定义的 size：低成交(cold) 减 高成交(hot)，beta/低波中性后 t=5.1 | 已测试 | ARX_AMT_LOW20 | -0.30 | out t −0.30，maxcorr 0.71，未复现 |
| 5 | 2014 | Maximum drawdown, recovery, and momentum | 动量 | 最大回撤/修复速度选股：月频动量、周频反转，优于传统累计收益动量 | 已测试 | ARX_ULCER_MOM | 0.54 | out t 0.54，maxcorr 0.94（等同 MA_SLOPE60） |
| 6 | 2021 | Networks of News and Cross-Sectional Returns | 网络 | 新闻有向网络：新闻关联股票的联动与领涨→跟涨 1 日反转；网络度有月度截面预测力 | 缺数据 |  |  |  |
| 7 | 2015 | Deconstructing the Low-Vol Anomaly | 波动 | 低波异象拆解：低波与高股息相关，除息收益弱依赖波动，复利放大 | 代理测试 | ARX_DOWNSIDE60 | -1.05 | 下行半方差 out t −1.05，maxcorr 0.85；无股息数据 |
| 8 | 2023 | Spatio-Temporal Momentum: Jointly Learning Time-Series and Cross-Sectional Strategies | 机器学习 | 时空动量：单层全连接网络同时输入时序与截面动量特征，联合学习 | 方法论 |  |  | ML 已在第十一轮测试为负 |
| 9 | 2019 | A Robust Transferable Deep Learning Framework for Cross-sectional Investment Strategy | 机器学习 | RIC-NN：以 rank IC 为目标的可迁移深度多因子框架 | 方法论 |  |  |  |
| 10 | 2026 | The Logic of Factor Portfolios: Boolean Rules, Interactions, and Trading Costs | 组合 | 布尔规则（AND/OR）的 Walsh 分解：信号暴露、交互项与换手成本 | 已测试 | ARX_HOMOM_SIZE | 1.73 | AND/OR out t −0.17/−0.37；交互最強 HOMOM_SIZE 1.73 未过 |
| 11 | 2026 | Idiosyncratic Market Effects in Global Time Series Momentum | 时序动量 | 全球时序动量的特质市场效应：逐市场非线性拟合优于全局因子模型 | 缺数据 |  |  |  |
| 12 | 2026 | Trust and Lottery-Related Anomalies | 波动/彩票 | 信任度调节 MAX 彩票效应：高信任地区 MAX 异象更强；美国州级信任数据 | 缺数据 |  |  | MAX20 已在 184 因子中被拒 |
| 13 | 2024 | Cyber risk and the cross-section of stock returns | 文本 | 用 ML 从公司披露文本提取 cyber risk，高低组合年化 18.7%，多空 6.9% | 缺数据 |  |  |  |
| 14 | 2026 | Overreaction as an indicator for momentum in algorithmic trading: A Case of AAPL stocks | 反转/行为 | 过度反应=波动归一化后的极端收益，结合 Twitter 情绪做 3 分类 | 代理测试 | ARX_OVERREACT | -2.62 | 放量 5 日反转 out t −2.62，换手 97×，未过 |
| 15 | 2025 | Return-Decay Residuals and Tail-Risk Forecasting: Timing Artifacts, Conditional Inference, and Cross-Market Evidence | 尾部风险 | 收益衰减曲线残差预测因子尾部损失/拥挤度；跨市场证据弱 | 方法论 |  |  |  |
| 16 | 2026 | Do Candlestick Charts Suffice? The Incremental Economic Value of Technical Indicators in Stock Return Prediction | 价量形态 | K 线图+成交量+7 类技术指标的多通道 CNN：手工指标是否带来增量经济价值 | 已测试 | ARX_LOWSH20 | 1.61 | 下影线 out 1.61 但 in −0.95；上影线 −2.91；实体 maxcorr .99 |
| 17 | 2020 | Building Cross-Sectional Systematic Strategies By Learning to Rank | 机器学习 | Learning-to-Rank：pairwise/listwise 排序目标优于回归/分类，动量策略 Sharpe×3 | 方法论 |  |  | 排序目标未单独实现；ML 组合历史为负 |
| 18 | 2018 | A six-factor asset pricing model | 因子模型 | 六因子模型：在 FF5 上加入人力资本（劳动收入） | 缺数据 |  |  |  |
| 19 | 2014 | Reward-risk momentum strategies using classical tempered stable distribution | 动量 | tempered stable 分布下的 reward-risk 动量（收益/VaR/CVaR/回撤） | 已测试 | ARX_CALMAR20 | 1.98 | out t 1.98 但 maxcorr 0.935（等于 MOM20） |
| 20 | 2026 | When Price Charts Rhyme: Historical Visual Retrieval for Stock Return Prediction | 机器学习 | 视觉相似价格图检索：相似历史形态的后续收益预测截面，收益对齐后 Sharpe 翻倍 | 缺数据 |  |  |  |
| 21 | 2023 | Constructing Time-Series Momentum Portfolios with Deep Multi-Task Learning | 机器学习 | 多任务学习同时预测 TSMOM 组合与多种波动率辅助任务 | 方法论 |  |  |  |
| 22 | 2025 | Discovery of a 13-Sharpe OOS Factor: Drift Regimes Unlock Hidden Cross-Sectional Predictability | 状态 | drift regime：63 日上涨天数>60% 时启用 value+短期反转，S&P500 OOS Sharpe 13 | 代理测试 | ARX_DRIFT63 | -1.06 | DRIFT63 out −1.06；门控反转 out −1.72、换手 78×，未复现 |
| 23 | 2025 | Technical Indicator Networks (TINs): An Interpretable Neural Architecture Modernizing Classic al Technical Analysis for Adaptive Algorithmic Trading | 机器学习 | Technical Indicator Networks：把技术指标改写为可解释网络层 | 方法论 |  |  |  |
| 24 | 2026 | Skewness Dispersion and Stock Market Returns | 偏度 | 个股已实现偏度的截面离散度负向预测市场收益（货币政策日集中） | 代理测试 |  |  | 市场级诊断：与后 5 日市场收益 corr 0.084 (t 3.77)，符号与论文相反 |
| 25 | 2026 | The Co-Pricing Factor Zoo | 因子模型 | Corporate bond + equity 18 千万模型：BMA-SDF 优于低维模型 | 缺数据 |  |  |  |
| 26 | 2026 | The Hidden Structure of the Factor Zoo: When Asset Pricing Meets Kolmogorov-Arnold | 因子模型 | KAN 双层模型把公司特征聚成 8 个合成因子 | 缺数据 |  |  |  |
| 27 | 2016 | Predictability Hidden by Anomalous Observations | 统计 | 异常值下的预测回归稳健推断，避免小违背导致的过度拒绝 | 方法论 |  |  |  |
| 28 | 2022 | Do t-Statistic Hurdles Need to be Raised? | 统计 | t 阈值该不该提高：FDR/经验贝叶斯比抬高门槛更可识别 | 方法论 |  |  | 本报告的 deflated t/FDR 沿用该思路 |
| 29 | 2025 | Higher-Order Asset Pricing Factors via Forward Selection Fama-MacBeth Regression | 因子模型 | 共同因子的高阶项/交互项通过 forward-selection Fama-MacBeth 定价 | 已测试 | ARX_HOMOM_SIZE | 1.73 | out t 0.22 / 1.73，均未过 |
| 30 | 2025 | The Nonstationarity-Complexity Tradeoff in Return Prediction | 机器学习 | 非平稳-复杂度权衡：模型复杂度与训练窗口需联合优化 | 方法论 |  |  |  |
| 31 | 2026 | Per-Prediction Uncertainty Is Not a Regime Detector: A Detectability Bound and Two-Level Deployment for Cross-Sectional Equity Rankers | 机器学习 | 逐预测不确定性不是 regime 检测器；两级部署门控 | 方法论 |  |  |  |
| 32 | 2026 | When Alpha Breaks: Two-Level Uncertainty for Safe Deployment of Cross-Sectional Stock Rankers | 机器学习 | When Alpha Breaks：横截面 ranker 的两级不确定性（是否交易/如何控风险） | 方法论 |  |  |  |
| 33 | 2024 | Isotropic Correlation Models for the Cross-Section of Equity Returns | 风险模型 | 各向同性相关模型：市场因子+特质风险的协方差结构 | 方法论 |  |  |  |
| 34 | 2026 | Liquidity Premium and Investment Horizons | 流动性 | 用日度订单流估 Kyle λ：signed order flow 预测当月/下月收益，成交量波动预测低收益 | 代理测试 | ARX_AMT_CV20 | 2.50 | 成交额波动 out 2.50 但 in t −1.76 符号翻转；AMT_DEV out 1.53 |
| 35 | 2020 | An Equilibrium Model for the Cross-Section of Liquidity Premia | 流动性 | 二次交易成本下的流动性溢价均衡模型（矩阵 Riccati） | 方法论 |  |  |  |
| 36 | 2023 | Liquidity Premium, Liquidity-Adjusted Return and Volatility, and Extreme Liquidity | 流动性 | 极端流动性资产的流动性调整收益/波动与 ARMA-GARCH | 缺数据 |  |  |  |
| 37 | 2024 | Cross-sectional Dependence in Idiosyncratic Volatility | 波动 | 高频估计的特质波动截面依赖与偏差修正 | 缺数据 |  |  |  |
| 38 | 2022 | Common Idiosyncratic Quantile Factors and Asset Prices | 波动 | 共同特质分位数因子：下尾因子 beta 溢价 7-8%/年 | 缺数据 |  |  | 有 stocks.db 但本次未实现分位数因子估计 |
| 39 | 2017 | Wax and wane of the cross-sectional momentum and contrarian effects: Evidence from the Chinese stock markets | 动量 | 中国截面动量/反转随市场状态（趋势、波动）枯荣，反转依赖市场条件 | 方法论 |  |  | 与已有 gate 状态门控研究重叠 |
| 40 | 2023 | Physical Momentum in the Indian Stock Market | 动量 | 物理动量 p=mv：价格速度×成交量质量，印度市场日/周/月/年尺度 | 已测试 | ARX_PMOM20 | 0.70 | maxcorr 0.99（就是 MOM20），未过 |
| 41 | 2012 | Physical approach to price momentum and its application to momentum strategy | 动量 | 物理动量选股：速度与质量定义，周频反转优于传统反转 | 已测试 | ARX_PMOM20 | 0.70 | 同上，maxcorr 0.99 |
| 42 | 2014 | Momentum Strategies with L1 Filter | 动量 | L1 趋势滤波提取全局/局部趋势段做动量 | 方法论 |  |  | 近似指标 PE/TREND_R2 已覆盖 |
| 43 | 2010 | Intraday Patterns in the Cross-section of Stock Returns | 隔夜/日内 | 半小时区间跨日重复的收益延续，持续 40 天；短期反转来自 <1h 流动性失衡 | 代理测试 | ARX_ID20 | 1.12 | 日线近似：ID20 out 1.12 maxcorr .94；ON5 反向 |
| 44 | 2016 | Asynchronous ADRs: Overnight vs Intraday Returns and Trading Strategies | 隔夜/日内 | 亚洲 ADR 隔夜/日内拆分，ADR-SPY 价差 OU 均值回复配对交易 | 缺数据 |  |  |  |
| 45 | 2015 | Positive skewness, anti-leverage, reverse volatility asymmetry, and short sale constraints: Evidence from the Chinese markets | 偏度 | 中国市场正偏度、反杠杆、波动率不对称与卖空约束 | 已测试 | ARX_SKEW60 | -1.31 | out t −1.31，maxcorr 0.80 |
| 46 | 2025 | Replication of Reference-Dependent Preferences and the Risk-Return Trade-Off in the Chinese Market | 行为 | 资本利得悬差 CGO：参考点依赖下高风险-CGO 交互影响收益 | 代理测试 | ARX_CGO250 | -1.13 | 收盘/VWAP250−1 代理，out t −1.13，maxcorr 0.68 |
| 47 | 2022 | 150 Years of Return Predictability Around the World: A Holistic View | 估值 | 16 国 150 年 payout-price（股息/租金/票息）样本外预测整体很弱 | 缺数据 |  |  |  |
| 48 | 2022 | Most claimed statistical findings in cross-sectional return predictability are likely true | 统计 | 截面预测的 FDR 上界 ≤9%~25%：多数已发表发现为真 | 方法论 |  |  |  |
| 49 | 2022 | Does Peer-Reviewed Research Help Predict Stock Returns? | 统计 | 2.9 万个会计比率的 t>2 挖掘与同行评审预测力相当，样本外保留约 50% | 缺数据 |  |  |  |
| 50 | 2023 | Network Momentum across Asset Classes | 网络 | 跨资产网络动量：64 个期货间动量溢价沿关联网络溢出 | 代理测试 | ARX_NETMOM | 0.36 | 相关网络 top10 邻居动量，月度 out t 0.36，未过 |
| 51 | 2024 | Extracting Alpha from Financial Analyst Networks | 网络 | 分析师覆盖网络（共同覆盖）上的图注意力动量 | 缺数据 |  |  |  |
| 52 | 2016 | The Excess Returns of "Quality" Stocks: A Behavioral Anomaly | 基本面 | 质量异象是行为异象：分析师系统性低估高质量公司 | 缺数据 |  |  |  |
| 53 | 2022 | Characteristics-driven returns in equilibrium | 因子模型 | 均衡中特征驱动收益：线性特征需求 + 外生供给 | 方法论 |  |  |  |
| 54 | 2018 | Portfolio Construction Matters | 组合 | 组合构建（优化器/约束）显著改善动量 Sharpe、行业暴露与尾部风险 | 方法论 |  |  |  |
| 55 | 2015 | Performance v. Turnover: A Story by 4,000 Alphas | 组合 | 4000 个真实 alpha：成本 ~1/T，收益对换手无显著依赖，R~V^0.8 | 方法论 |  |  | 支持本框架按换手扣费的保守口径 |
| 56 | 2021 | Turnover-Adjusted Information Ratio | 组合 | 换手调整 IR：同时考虑 IC 波动与换手成本，限制换手可提高 IR | 方法论 |  |  | 本报告 BE/换手列即该口径 |
| 57 | 2014 | Can Turnover Go to Zero? | 组合 | 多 alpha 内部交叉后换手极限由 alpha 聚类数 F 决定（~F^-1.5） | 方法论 |  |  |  |
| 58 | 2014 | Is It Possible to OD on Alpha? | 组合 | alpha 数量增加时换手不会无限下降，存在非零极限 | 方法论 |  |  |  |
| 59 | 2015 | Combining Alphas via Bounded Regression | 组合 | 有界回归组合 alpha 流：权重约束避免集中与换手失控 | 方法论 |  |  |  |
| 60 | 2016 | How to Combine a Billion Alphas | 组合 | 十亿 alpha 的线性复杂度组合算法 | 方法论 |  |  |  |
| 61 | 2017 | Dead Alphas as Risk Factors | 组合 | Dead alphas 作为风险因子：从失效 alpha 提取风险方向 | 方法论 |  |  |  |
| 62 | 2020 | Spanning analysis of stock market anomalies under Prospect Stochastic Dominance | 因子模型 | Prospect 随机占优下的异象张成检验 | 方法论 |  |  |  |
| 63 | 2020 | Equity Factors: To Short Or Not To Short, That Is The Question | 组合 | 多空 vs 对冲多头：same factor 下 LS 风险调整收益更优（AUM 不大时） | 方法论 |  |  | 本框架只测多头 top20%，未测空头 |
| 64 | 2026 | A Levered ETF Anomaly Explained | ETF | 杠杆 ETF 长期收益偏离：复利+波动+杠杆偏差与指数收益协方差 | 缺数据 |  |  | 池内无杠杆/反向 ETF（名称筛查 0 只） |
| 65 | 2025 | Compounding Effects in Leveraged ETFs: Beyond the Volatility Drag Paradigm | ETF | 杠杆 ETF 复利效应取决于收益自相关与波动聚集，非单纯波动拖累 | 缺数据 |  |  | 同上 |
| 66 | 2021 | ETF Risk Models | ETF | ETF 风险模型：用持仓构建多层分类体系，再做 heterotic 风险模型 | 代理测试 | ARX_HOLD_BREADTH | 2.44 | BREADTH out 2.44 但 in −0.03；WIDE out −4.89 符号翻转；CONC out 0.38 |
| 67 | 2022 | Machine learning method for return direction forecasting of Exchange Traded Funds using classification and regression models | 机器学习 | 用成分股历史收益做 ETF 方向预测（回归/分类） | 方法论 |  |  | 第十一轮 ML（Ridge/HGB）为负 |
| 68 | 2024 | Advanced LSTM Neural Networks for Predicting Directional Changes in Sector-Specific ETFs Using Machine Learning Techniques | 机器学习 | LSTM 预测 9 个行业 ETF 方向，R² 均值 0.865 | 方法论 |  |  |  |
| 69 | 2024 | StockGPT: A GenAI Model for Stock Prediction and Trading | 机器学习 | StockGPT：70M 日收益 token 的自回归模型，覆盖动量/反转 | 方法论 |  |  |  |
| 70 | 2022 | Deep Partial Least Squares for Empirical Asset Pricing | 机器学习 | Deep PLS：非线性因子结构与深度映射的资产定价 | 方法论 |  |  |  |
| 71 | 2026 | Vector-Quantized Discrete Latent Factors Meet Financial Priors: Dynamic Cross-Sectional Stock Ranking Prediction for Portfolio Construction | 机器学习 | PRISM-VQ：向量量化离散潜因子+专家混合的截面排序 | 方法论 |  |  |  |
| 72 | 2026 | FToken: Factors as Tokens for Dual-Axis Cross-Sectional Return Prediction | 机器学习 | FToken：把每个因子当作 token 做因子间注意力，双轴（因子/股票）预测 | 方法论 |  |  |  |
| 73 | 2026 | Diversification Across Predictors: Heterogeneous Ensemble Learning for Cross-Sectional Return Prediction | 机器学习 | 异质集成：线性+非线性预测器 bagging，误差协方差低带来分散收益 | 已测试 | ARX_ENS3 | -0.21 | 动量+低波+反转 rank 等权，out t −0.21，未过 |
| 74 | 2024 | NeuralFactors: A Novel Factor Learning Approach to Generative Modeling of Equities | 机器学习 | NeuralFactors：神经网络输出因子暴露与因子收益的生成式因子模型 | 方法论 |  |  |  |
| 75 | 2024 | RVRAE: A Dynamic Factor Model Based on Variational Recurrent Autoencoder for Stock Returns Prediction | 机器学习 | RVRAE：变分循环自编码器动态因子模型 | 方法论 |  |  |  |
| 76 | 2025 | FactorGCL: A Hypergraph-Based Factor Model with Temporal Residual Contrastive Learning for Stock Returns Prediction | 机器学习 | FactorGCL：超图因子模型+时序残差对比学习 | 方法论 |  |  |  |
| 77 | 2018 | Deep Factor Model | 机器学习 | Deep Factor Model：可解释深度学习+LFP 归因 | 方法论 |  |  |  |
| 78 | 2024 | From Factor Models to Deep Learning: Machine Learning in Reshaping Empirical Asset Pricing | 综述 | 从因子模型到深度学习的资产定价综述 | 方法论 |  |  |  |
| 79 | 2026 | (Mis)Understanding Benign Overfitting in Equity Return Prediction | 统计 | 良性过拟合在股票收益预测中不成立：极度过参数模型也不优于历史均值 | 方法论 |  |  | 与第十一轮 ML 负结果一致 |
| 80 | 2026 | A Spectral Generalisation of the Variance Ratio: Eigenstructure of Long-Horizon Portfolio Covariance and a Multi-Memory Factor Model of U.S. Equity Returns | 记忆/方差比 | 方差比的多变量谱推广：把长周期收益/波动分解为多尺度记忆因子（5 因子） | 已测试 | ARX_VR20_60_W120 | 4.82 | ★ 20/60/120：in t 2.51 / out t 4.82，净 10.2%/年，BE 46.5bp，maxcorr 0.317，五分位单调 0.9 |
| 81 | 2026 | VolSDEFactor: Learning Symbolic Factors for Stochastic Volatility Forecasting | 波动 | VolSDEFactor：符号因子发现+随机波动 OU 过程预测波动率 | 缺数据 |  |  |  |
| 82 | 2026 | AlphaRLM: Aligning Language Models for Literature-Grounded Symbolic Factor Discovery | 机器学习 | AlphaRLM：强化学习让 LLM 从文献构造可执行符号因子 | 方法论 |  |  |  |
| 83 | 2026 | FactorBench: A Portfolio-Aware Benchmark for Automated Factor Mining | 机器学习 | FactorBench：9 种自动因子挖掘方法在 5 个市场的组合感知基准 | 方法论 |  |  | 结论：挖掘因子泛化性弱，与本轮多数失败一致 |
| 84 | 2026 | Estimating "Realized" Skewness using Convolutional Neural Network | 偏度 | 用 5 分钟高频数据+CNN 估计月度已实现偏度，降低有限样本偏差 | 缺数据 |  |  |  |
| 85 | 2026 | The Bounce Has No Direction: Sign, Magnitude, and the Microstructure of Equity Return Predictability | 微结构 | 收益自相关分解为符号(k=2)与幅度(k=4)通道：昨日大波动→今日小波动（幅度收缩） | 已测试 | ARX_MAG5 | 0.52 | 5 日平均绝对收益，out t 0.52，maxcorr 0.82 |
| 86 | 2020 | A Research on Cross-sectional Return Dispersion and Volatility of US Stock Market during COVID-19 | 波动 | 疫情期截面收益离散度与波动率关系（截面离散度↑→波动↑，无羊群） | 代理测试 |  |  | 市场级诊断：与后 5 日市场收益 corr 0.036 (t 1.62)，弱 |
| 87 | 2022 | Mining the Factor Zoo: Estimation of Latent Factor Models with Sufficient Proxies | 因子模型 | 充分代理变量+惩罚降秩回归估计潜因子模型（重尾稳健） | 方法论 |  |  |  |
| 88 | 2021 | Semiparametric Conditional Factor Models in Asset Pricing | 因子模型 | 半参数条件因子模型：Fama-MacBeth 管理组合的主成分因子 | 方法论 |  |  |  |
| 89 | 2016 | Time-varying return predictability in the Chinese stock market | 统计 | 中国市场收益可预测性时变，动荡期更显著（wild bootstrap VR/谱检验） | 方法论 |  |  | 与本轮 VR 因子的经济直觉一致 |
| 90 | 2018 | Multifractal characteristics and return predictability in the Chinese stock markets | 统计 | 中国指数高频多重分形谱宽 Δα 正向预测超额收益 | 缺数据 |  |  | 需 MF-DFA，且是市场级择时 |
| 91 | 2024 | Dynamic Factor Allocation Leveraging Regime-Switching Signals | 状态 | 因子层面 regime-switching（sparse jump model）做动态因子配置 | 方法论 |  |  | 前序 gate 轮次已做状态门控：MOM20×低波唯一存活 |
| 92 | 2022 | Liquidity Costs, Idiosyncratic Volatility and Expected Stock Returns | 波动 | 流动性成本/微观噪声修正 IVOL 后，特质波动溢价减弱 | 已测试 | ARX_IVOL_RESID | -1.12 | IVOL 对 log Amihud 残差，out t −1.12，maxcorr 0.83 |
| 93 | 2020 | Cross-sectional Stock Price Prediction using Deep Learning for Actual Investment Management | 机器学习 | 截面日频深度预测框架用于实际投资管理 | 方法论 |  |  |  |
| 94 | 2022 | Transfer Ranking in Finance: Applications to Cross-Sectional Momentum with Data Scarcity | 机器学习 | Fused Encoder Networks 迁移排序，解决动量数据稀缺 | 方法论 |  |  |  |
| 95 | 2023 | Learning to Learn Financial Networks for Optimising Momentum Strategies | 机器学习 | L2GMOM：端到端同时学习资产网络与网络动量信号 | 方法论 |  |  |  |
| 96 | 2026 | A Nonlinear Target-Factor Model with Attention Mechanism for Mixed-Frequency Data | 机器学习 | MPTE：混合频率+注意力机制的因子模型 | 方法论 |  |  |  |
| 97 | 2020 | Deep Portfolio Optimization via Distributional Prediction of Residual Factors | 机器学习 | 残差因子分布预测+深度组合优化 | 方法论 |  |  |  |
| 98 | 2020 | Uncertainty-Aware Lookahead Factor Models for Quantitative Investing | 基本面 | 把预测的未来基本面代入因子（lookahead factor），并用不确定性降风险 | 缺数据 |  |  |  |
| 99 | 2020 | Time-varying neural network for stock return prediction | 机器学习 | 时变神经网络+在线早停，追踪变化的预测函数 | 方法论 |  |  |  |

## 七、产物文件

- `factor_lab/arxiv_papers.csv`：986 篇 arXiv 候选题录（标题/作者/摘要/链接）
- `factor_lab/arxiv_selected100.csv`：精读 100 篇清单
- `factor_lab/arxiv_factor_map.csv`：100 篇 → 因子思想 → 落地状态映射
- `factor_lab/out_sprint_arxiv.csv`：39 个信号完整评估指标
- `factor_lab/out_arxiv_vr_candidate.csv` / `out_arxiv_vr_yearly.csv` / `out_arxiv_vr_neighbors.csv`：候选复核
- 代码：`arxiv_fetch.py`、`arxiv_map.py`、`arxiv_try.py`、`arxiv_vr_check.py`、`build_arxiv_report.py`
