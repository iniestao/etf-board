# arXiv 100 篇因子论文 · 剩余 74 篇补齐实验报告

**日期**：2026-12-14 ｜ **范围**：第一轮未处理的 74 篇（23 篇缺数据 + 51 篇方法论）｜ **数据/口径**：与第一轮完全一致（`sprint_lib.Ctx`，in 2020-2023 定方向、out 2024-2026 检验、5bp 单边、maxcorr 对 184+12 因子、deflated t 3.05、BH-FDR）

## 一、结论

- 剩余 74 篇**全部处置完毕**：新增 **22 个可评估信号**（`out_sprint_arxiv2.csv`），并完成 **8 组方法论诊断**（多空 vs 纯多头、组合构建、多 alpha 换手、dead-alpha 风险因子、多重检验阈值、尾部/彩票因子汇总、换手-收益关系、合成杠杆 ETF）。
- **22 个新信号全部未通过硬门槛**：t_out 最高仅 **0.94**（`ARX2_PCA_RESMOM`，120 日 PCA 前 3 主成分残差的 20 日动量（潜因子模型代理）），6 个与既有因子 maxcorr > 0.8（动量/波动马甲）。
- 9 篇确认受数据约束无法检验（新闻文本、财务基本面、劳动收入、杠杆 ETF 产品、5 分钟高频、股息/租金等）；35 篇方法论论文均已做对应诊断或说明其为何不构成新信号。
- **全部 100 篇最终状态**：已测试 16、代理测试 40、方法论 35、缺数据 9。**准入结论不变：0 个 admitted，watch 仍为 PE、a028 两个；arXiv 唯一全门槛候选仍只有 `ARX_VR20_60_W120`（待跟踪）。**

## 二、22 个新信号（全部未过）

| 指标 | 数值 |
|---|---:|
| 新信号数 | 22 |
| t_out ≥ 1.5 | 0 |
| 净超额 > 0 | 5 |
| 最高 t_out | 0.94（ARX2_PCA_RESMOM） |
| maxcorr > 0.8 的“马甲” | 6 |

| 信号 | 构造 | t_in | in净% | t_out | out净% | 换手 | BE_bp | maxcorr | 最相关 |
|---|---|---|---|---|---|---|---|---|---|
| ARX2_PCA_RESMOM | 120 日 PCA 前 3 主成分残差的 20 日动量（潜因子模型代理） | 0.42 | 1.53 | 0.94 | 1.72 | 18.0 | 9.8 | 0.46 | MOM250 |
| ARX2_LEADLAG_NET | 领先-滞后网络：过去 120 日 lag-1 相关最强的 10 个领先 ETF 的 5 日动量 | 0.37 | 1.47 | 0.88 | 4.42 | 19.0 | 16.7 | 0.42 | a031 |
| ARX2_HOLD_LOGIT | PCF 持仓特征月度 LOGIT 预测下月截面收益（walk-forward） | 0.12 | 0.61 | 0.16 | 0.08 | 16.1 | 5.2 | 0.51 | ON_VSHARE |
| ARX2_STMOM | 时空动量：截面 60 日动量 rank 与时间序列动量 rank 等权（单层网络线性化） | 0.08 | 0.2 | 0.09 | 0.34 | 22.9 | 5.7 | 0.93 | MA_ALIGN |
| ARX2_MEDMOM20 | 20 日中位数日收益×20（异常值稳健动量） | 0.16 | 0.36 | 0.06 | 0.24 | 22.1 | 5.5 | 0.87 | MA_SLOPE20 |
| ARX2_HOLD_PLS | PCF 持仓特征月度 PLS 预测下月截面收益（walk-forward） | 0.97 | 4.76 | -0.12 | -3.15 | 18.2 | -3.6 | 0.53 | VWAPDEV20 |
| ARX2_HOLD_RIDGE | PCF 持仓特征月度 RIDGE 预测下月截面收益（walk-forward） | 0.49 | 2.64 | -0.2 | -3.88 | 18.0 | -5.8 | 0.57 | FROG |
| ARX2_DECAY_RESID | 收益衰减残差：5 日收益 − 20 日收益/4（衰减曲线偏离） | 0.37 | 0.67 | -0.21 | -0.64 | 52.8 | 4.4 | 0.68 | a073 |
| ARX2_REGIME_MOMREV | 市场 20 日涨跌切换：涨用 20 日动量，跌用 5 日反转 | -2.22 | -4.92 | -0.24 | -0.83 | 57.2 | 4.3 | 0.51 | DIST_L20 |
| ARX2_IDIO_TSMOM | 特质时序动量：120 日残差累计 / 残差波动（剔除市场后的 TSMOM） | 1.57 | 3.82 | -0.57 | -2.33 | 8.8 | -8.2 | 0.97 | MOM120 |
| ARX2_CHART_KNN | 20 日收益形态历史近邻(k=20)的后续 20 日收益（视觉检索的数值代理） | 0.31 | 1.33 | -0.68 | -7.44 | 13.5 | -22.5 | 0.53 | a042 |
| ARX2_AR1MOM | 20 日动量 × 60 日 AR(1)（正自相关时动量更强的交互） | 0.48 | 0.55 | -0.7 | -1.16 | 21.6 | 2.3 | 0.35 | PREM_IOPV |
| ARX2_BOUNDCOMB | 有界回归(NNLS, in期拟合)组合 5 个经典信号，权重=[0.2, 0.2, 0.2, 0.2, 0.2] | -2.03 | -3.57 | -0.74 | -2.27 | 29.0 | 1.1 | 0.86 | YZVOL |
| ARX2_EQCOMB | 经典异象等权组合：动量+反转+低波+非流动+低MAX（已发表异象/十亿alpha线性组合） | -2.01 | -3.54 | -0.75 | -2.31 | 29.0 | 1.0 | 0.86 | YZVOL |
| ARX2_MF_WIDTH | 多重分形尺度谱宽代理：q=±1 的 5→20 日标度指数差（MF-DFA 简化） | 0.18 | 0.24 | -0.82 | -0.8 | 10.7 | 1.3 | 0.52 | MOM_12_1 |
| ARX2_QTAIL_BETA | 对横截面 10% 分位收益（下尾共同因子）的 120 日 beta | 0.52 | 1.32 | -0.9 | -3.82 | 6.4 | -24.8 | 0.9 | CVAR5 |
| ARX2_L1MOM | 21 日中值滤波价格的 20 日动量（L1 滤波趋势的近似） | 1.42 | 2.83 | -1.01 | -2.9 | 20.6 | -2.1 | 0.78 | ID_REV20 |
| ARX2_VOL_SURPRISE | 波动 surprise：log(20日波动 / 滞后60日波动)（SV 模型预测误差代理） | -0.91 | -1.43 | -1.18 | -2.99 | 23.9 | -1.3 | 0.48 | RECOVERY |
| ARX2_XB_ONREV | 跨境 ETF 5 日隔夜收益反转（异步 ADR 代理） | -1.06 | -2.5 | -1.49 | -4.34 | 70.6 | 1.9 | 0.2 | MA_SLOPE60 |
| ARX2_IVOL_BETA | IVOL 对市场平均 IVOL 的 120 日 beta（IVOL 截面依赖） | 3.26 | 5.59 | -1.58 | -4.59 | 10.1 | -17.8 | 0.66 | CVAR5 |
| ARX2_LIQADJ | 流动性 × 动量交互（极端流动性下动量溢价的差异） | -1.15 | -1.19 | -1.74 | -2.54 | 21.4 | -0.9 | 0.52 | REV10 |
| ARX2_TICK_TREND | 5 日动量 × log 价格（相对 tick 代理）：检验趋势是否只在高价(小相对tick)ETF有效 | -1.33 | -1.17 | -3.92 | -4.67 | 33.3 | -2.0 | 0.39 | W52 |

**几点观察**：
- 唯一略高的是 `ARX2_PCA_RESMOM`（月度 PCA 前 3 主成分残差 20 日动量，out t 0.94、净 1.7%/年、maxcorr 0.46）和 `ARX2_LEADLAG_NET`（领先-滞后网络，out t 0.88、净 4.4%/年、BE 16.7bp、maxcorr 0.42）——**信号弱、换手高，不足以纳入准入**。
- 看似“独立”的交互/状态类信号（`ARX2_AR1MOM` corr 0.35、`ARX2_XB_ONREV` corr 0.20）虽然低相关，但 out t 为负，验证了前轮结论：**低相关 ≠ 有效**。
- 图表形态近邻检索（`ARX2_CHART_KNN`）、PCF 特征 ML（Ridge/Logit/PLS）、经典异象组合（EQCOMB/BOUNDCOMB）全部为负或接近 0，与 P79“良性过拟合不成立”一致。

## 三、方法论论文诊断

| 论文 | 诊断项 | 结果 | 说明 |
|---|---|---|---|
| P63 | out期多空vs纯多头最佳 | VR20_60_W120: LS t=2.54, long t=4.82 | 多空两腿合并换手后成本更高，纯多头更实用 |
| P54 | out期组合构建 Sharpe（EW/INV_VOL/SECTOR_EQ） | 0.3/0.29/0.58 | 月度动量 top20 多头：行业等权 Sharpe out 0.30→0.58、in 0.30→0.49；逆波动无改善；未扣成本 |
| P57/P58 | k个alpha等权组合年换手(1→6) | 21.5→35.4 | rank 等权组合年换手 21.5→35.4 后平台：未复现论文的换手下降，仅验证非零平台 |
| P61 | 失效因子前3主成分对候选超额方差解释 | 45.4% | 失效因子前3主成分解释候选超额方差 45.4%；VR 残差 t 5.27→1.23（out R²<0），关系不稳定 |
| P28/P48 | deflated t 阈值 N=61/100/211/500 | 2.35/2.53/2.78/3.05 | admission 211 个 rejected，watch 仅 2 个；提高/降低门槛不改变当前无 admitted 的结论 |
| P15/P12 | 尾部和彩票因子最佳 out t | 1.47 | 11 个尾部/偏度/MAX 因子全部 rejected，与论文“尾部残差无稳健优势”一致 |
| P55/P56 | 台账因子换手与净收益相关 | -0.13 | 净收益与换手无显著正相关（高换手并未带来更高净收益）；换手调整 IR 排序见 out_arxiv2_turnover_ir.csv |
| P64/P65 | 沪深300 2022-2023 2x 每日再平衡合成 | 指数 -27.9% / 2x 合成 -50.9% / 最大回撤 -54.1% | 无杠杆 ETF 产品；用指数收益构造每日再平衡合成，验证复利+波动拖累机制 |
| P64/P65 | 沪深300 2022-2023 3x 每日再平衡合成 | 指数 -27.9% / 3x 合成 -68.4% / 最大回撤 -71.4% | 无杠杆 ETF 产品；用指数收益构造每日再平衡合成，验证复利+波动拖累机制 |

补充明细：
- **多空 vs 纯多头（P63）**：`VR20_60_W120` out 纯多头 t=4.82，多空（两腿各半、合并换手）t=2.54；`MOM20` 两腿均在 0 附近；纯多头优于多空。
- **组合构建（P54）**：动量 top20 月度多头，等权 Sharpe out 0.30 / in 0.30；逆波动 0.29 / 0.49；**行业等权 0.58 / 0.49**（未扣成本）——组合构建（行业中性）比换权重方案更值钱。
- **多 alpha 换手（P57/P58）**：6 个信号 rank 等权，年换手 21.5→29.1→31.0→36.6→34.0→35.4，**未复现“换手随 alpha 数下降”**，仅支持存在非零平台。
- **Dead alphas（P61）**：184 个失效因子前 3 主成分解释候选超额方差 45.4%；`VR20_60_W120` 残差化后 out t 5.27→1.23（out R²<0），说明该关系不稳定，不宜作为风险模型使用。
- **合成杠杆 ETF（P64/P65）**：沪深300 2022-2023 指数 −27.9%，2x 每日再平衡合成 −50.9%（最大回撤 −54.1%），3x 合成 −68.4%（回撤 −71.4%），复利与波动拖累机制成立；全库无杠杆 ETF 产品，无法做截面检验。

## 四、剩余 74 篇逐篇结果

| # | 主题 | 标题 | 最终状态 | 信号 | t_out | 结论 |
|---|---|---|---|---|---|---|
| 2 | 动量 | Is Trend Still Your Friend?: A Microstructural Account of the Demise of Short-Term Trend-Following | 代理测试 | ARX2_TICK_TREND | -3.92 | 微结构代理（价格水平≈相对tick）：5日动量×log价格交互 in/out 符号相反（翻向后 out t −3.92），趋势未在“小相对tick”端稳定，未通过 |
| 6 | 网络 | Networks of News and Cross-Sectional Returns | 代理测试 | ARX2_LEADLAG_NET | 0.88 | 新闻有向网络→用 120 日 lag-1 收益相关网络代理：领先 10 只 ETF 的 5 日动量，月度 out t 0.88，未通过 |
| 8 | 机器学习 | Spatio-Temporal Momentum: Jointly Learning Time-Series and Cross-Sectional Strategies | 代理测试 | ARX2_STMOM | 0.09 | 时空动量→截面 60 日动量 rank 与 TSMOM rank 等权（单层网络线性化）：out t 0.09、maxcorr 0.93（MA_ALIGN），是动量马甲，未过 |
| 9 | 机器学习 | A Robust Transferable Deep Learning Framework for Cross-sectional Investment Strategy | 方法论 |  |  | 可迁移深度多因子：DL 架构未单独复现；第十一轮 199 因子 Ridge/HGB 与第二轮 PCF-Ridge 均未过，与 P79 结论一致 |
| 11 | 时序动量 | Idiosyncratic Market Effects in Global Time Series Momentum | 代理测试 | ARX2_IDIO_TSMOM | -0.57 | 全球 TSMOM 的特质市场效应→A 股 ETF 剔除等权市场后的 120 日残差时序动量，out t −0.57 且 maxcorr 0.97（MOM120 马甲），未通过 |
| 12 | 波动/彩票 | Trust and Lottery-Related Anomalies | 缺数据 |  |  | 信任度调节 MAX 需要州级/地区信任数据（缺）；彩票腿 MAX5/MAX20/SKEW60 在既有因子库中已测试且全部 rejected |
| 13 | 文本 | Cyber risk and the cross-section of stock returns | 缺数据 |  |  | 需要公司披露文本/cyber 语料（缺）；文本类数据不在面板内，无法检验 |
| 15 | 尾部风险 | Return-Decay Residuals and Tail-Risk Forecasting: Timing Artifacts, Conditional Inference, and Cross-Market Evidence | 代理测试 | ARX2_DECAY_RESID | -0.21 | 收益衰减残差→5日收益−20日收益/4 代理：out t −0.21、换手 53×；尾部因子 CVAR5/TAIL_ASYM/CRASHP/RSJ 既有测试全部 rejected，与论文“无稳健优势”一致 |
| 17 | 机器学习 | Building Cross-Sectional Systematic Strategies By Learning to Rank | 代理测试 | ARX2_HOLD_LOGIT | 0.16 | Learning-to-Rank→PCF 特征月度 Logistic 分类 top30% 代理：out t 0.16，未过 |
| 18 | 因子模型 | A six-factor asset pricing model | 缺数据 |  |  | 六因子中的人力资本（劳动收入）需要宏观劳动收入数据（缺）；因子模型本身非新信号 |
| 20 | 机器学习 | When Price Charts Rhyme: Historical Visual Retrieval for Stock Return Prediction | 代理测试 | ARX2_CHART_KNN | -0.68 | 视觉检索→数值代理：20 日收益形态历史近邻(k=20)的后续 20 日收益，月度 out t −0.68、净 −7.4%/年，未通过 |
| 21 | 机器学习 | Constructing Time-Series Momentum Portfolios with Deep Multi-Task Learning | 方法论 |  |  | 深度多任务 TSMOM：TSMOM/VMOM 方向已在既有因子库测试 rejected；DL 架构未复现 |
| 23 | 机器学习 | Technical Indicator Networks (TINs): An Interpretable Neural Architecture Modernizing Classic al Technical Analysis for Adaptive Algorithmic Trading | 方法论 |  |  | Technical Indicator Networks：技术指标族（均线、MACD 类、OBV、RSI 等）在 184 因子中已大量测试，无增量 |
| 25 | 因子模型 | The Co-Pricing Factor Zoo | 代理测试 | ARX2_PCA_RESMOM | 0.94 | 债券+股票共定价需公司债因子（缺）；用股票端 PCA 潜因子代理：前 3 主成分残差 20 日动量，月度 out t 0.94、净 1.7%/年，未过 |
| 26 | 因子模型 | The Hidden Structure of the Factor Zoo: When Asset Pricing Meets Kolmogorov-Arnold | 代理测试 | ARX2_PCA_RESMOM | 0.94 | KAN 合成因子未复现；用线性 PCA 潜因子代理（同 ARX2_PCA_RESMOM），out t 0.94，未过 |
| 27 | 统计 | Predictability Hidden by Anomalous Observations | 代理测试 | ARX2_MEDMOM20 | 0.06 | 异常观测稳健推断→20 日中位数日收益动量代理：out t 0.06、maxcorr 0.87，未过 |
| 28 | 统计 | Do t-Statistic Hurdles Need to be Raised? | 方法论 |  |  | t 门槛是否该提高：已用 deflated t（N=61/100/211/500 对应 2.35/2.53/2.78/3.05）与 BH-FDR 双门槛，当前无 admitted |
| 30 | 机器学习 | The Nonstationarity-Complexity Tradeoff in Return Prediction | 代理测试 | ARX2_AR1MOM | -0.70 | 非平稳-复杂度权衡→动量×60日AR(1)交互：out t −0.70、maxcorr 0.35，未过 |
| 31 | 机器学习 | Per-Prediction Uncertainty Is Not a Regime Detector: A Detectability Bound and Two-Level Deployment for Cross-Sectional Equity Rankers | 方法论 |  |  | 逐预测不确定性非 regime 检测器：已有 4 状态×7 门控与 540 格扫描，门控无普适增益，与论文结论一致 |
| 32 | 机器学习 | When Alpha Breaks: Two-Level Uncertainty for Safe Deployment of Cross-Sectional Stock Rankers | 方法论 |  |  | 两级不确定性门控：同上，540 格门控扫描仅 vol_low 一族弱增益，无新信号 |
| 33 | 风险模型 | Isotropic Correlation Models for the Cross-Section of Equity Returns | 方法论 |  |  | 各向同性相关模型：风险模型/协方差结构，不产生横截面 alpha；组合构建诊断见 P54 |
| 35 | 流动性 | An Equilibrium Model for the Cross-Section of Liquidity Premia | 方法论 |  |  | 二次交易成本下的流动性溢价均衡：理论模型，无独立可交易信号 |
| 36 | 流动性 | Liquidity Premium, Liquidity-Adjusted Return and Volatility, and Extreme Liquidity | 代理测试 | ARX2_LIQADJ | -1.74 | 极端流动性→流动性×动量交互：out t −1.74、净 −2.5%/年，未过 |
| 37 | 波动 | Cross-sectional Dependence in Idiosyncratic Volatility | 代理测试 | ARX2_IVOL_BETA | -1.58 | 高频 IVOL 截面依赖需分钟数据；用日频 IVOL 对市场平均 IVOL 的 120 日 beta 代理：in t 3.26 但 out t −1.58，方向不稳 |
| 38 | 波动 | Common Idiosyncratic Quantile Factors and Asset Prices | 代理测试 | ARX2_QTAIL_BETA | -0.90 | 下尾共同分位因子→用横截面 10% 分位收益作为下尾因子，120 日 beta 代理：out t −0.90 且 maxcorr 0.90（CVAR5），未过 |
| 39 | 动量 | Wax and wane of the cross-sectional momentum and contrarian effects: Evidence from the Chinese stock markets | 代理测试 | ARX2_REGIME_MOMREV | -0.24 | 中国动量/反转随市场状态枯荣→市场 20 日涨用动量、跌用 5 日反转：out t −0.24、换手 57×，未过 |
| 42 | 动量 | Momentum Strategies with L1 Filter | 代理测试 | ARX2_L1MOM | -1.01 | L1 趋势滤波动量→21 日中值滤波价格 20 日动量代理：out t −1.01、maxcorr 0.78，未过 |
| 44 | 隔夜/日内 | Asynchronous ADRs: Overnight vs Intraday Returns and Trading Strategies | 代理测试 | ARX2_XB_ONREV | -1.49 | 亚洲 ADR 异步→跨境 ETF 5 日隔夜收益反转代理：out t −1.49、换手 70×，未过 |
| 47 | 估值 | 150 Years of Return Predictability Around the World: A Holistic View | 缺数据 |  |  | 16 国 150 年 payout-price（股息/租金/票息）数据缺；指数 PE 估值已在 sprint_val 测过（月频净 9.8%、t 2.55，未过 deflated t），不构成新信号 |
| 48 | 统计 | Most claimed statistical findings in cross-sectional return predictability are likely true | 方法论 |  |  | FDR 上界（多数发现为真）：我们用 BH-FDR 与 deflated t 双重控制；当前 211 个 rejected、2 个 watch、0 admitted |
| 49 | 统计 | Does Peer-Reviewed Research Help Predict Stock Returns? | 代理测试 | ARX2_EQCOMB | -0.75 | 同行评审预测力→已发表异象等权组合（动量+反转+低波+非流动+低MAX）：out t −0.75、maxcorr 0.86，未过 |
| 51 | 网络 | Extracting Alpha from Financial Analyst Networks | 代理测试 | ARX2_LEADLAG_NET | 0.88 | 分析师共同覆盖网络缺；用收益领先-滞后网络代理（同 ARX2_LEADLAG_NET），out t 0.88，未过 |
| 52 | 基本面 | The Excess Returns of "Quality" Stocks: A Behavioral Anomaly | 缺数据 |  |  | 质量因子需要 ROE/毛利率/负债等财务基本面（缺），ETF 面板无基本面数据，无法检验 |
| 53 | 因子模型 | Characteristics-driven returns in equilibrium | 方法论 |  |  | 均衡中特征驱动收益：理论推导，不产生可检验信号 |
| 54 | 组合 | Portfolio Construction Matters | 方法论 |  |  | 组合构建很重要：动量 top20 月度多头诊断——行业等权 Sharpe out 0.30→0.58、in 0.30→0.49；逆波动无改善（未扣成本，见 out_arxiv2_portfolio.csv） |
| 55 | 组合 | Performance v. Turnover: A Story by 4,000 Alphas | 方法论 |  |  | 4000 alpha 的绩效-换手关系：台账因子 to_out 与 net_out 相关 −0.13，高换手未带来更高净收益（见 out_arxiv2_turnover_ir.csv） |
| 56 | 组合 | Turnover-Adjusted Information Ratio | 方法论 |  |  | 换手调整 IR：按 t_out/√to_out 排序，ARX_VR20_60_W120 居首（1.37），与换手惩罚后的排序一致 |
| 57 | 组合 | Can Turnover Go to Zero? | 方法论 |  |  | 换手能否趋零：6 个信号 rank 等权后年换手 21.5→35.4 后平台，未复现下降，仅支持“非零极限” |
| 58 | 组合 | Is It Possible to OD on Alpha? | 方法论 |  |  | Alpha 过量：同上换手平台结论；alpha 叠加不降低换手，边际收益递减 |
| 59 | 组合 | Combining Alphas via Bounded Regression | 代理测试 | ARX2_BOUNDCOMB | -0.74 | 有界回归组合→NNLS(权重≥0, 和=1) in 期拟合 5 个经典信号：退化为等权 0.2×5，out t −0.74，与 EQCOMB 相同，未过 |
| 60 | 组合 | How to Combine a Billion Alphas | 代理测试 | ARX2_EQCOMB | -0.75 | 十亿 alpha 线性组合→5 个经典信号等权 rank 组合：out t −0.75、maxcorr 0.86，未过 |
| 61 | 组合 | Dead Alphas as Risk Factors | 方法论 |  |  | Dead alphas 风险因子：184 个失效因子前 3 主成分解释候选超额方差 45.4%；VR 残差 t 5.27→1.23（out R²<0），关系不稳定（见 out_arxiv2_deadalpha.csv） |
| 62 | 因子模型 | Spanning analysis of stock market anomalies under Prospect Stochastic Dominance | 方法论 |  |  | Prospect 随机占优张成检验：理论/检验方法，无新增信号 |
| 63 | 组合 | Equity Factors: To Short Or Not To Short, That Is The Question | 方法论 |  |  | 多空 vs 纯多头：VR20_60_W120 out 纯多头 t 4.82 vs 多空 t 2.54（两腿换手成本更高）；MOM20 两腿均未过（见 out_arxiv2_longshort.csv） |
| 64 | ETF | A Levered ETF Anomaly Explained | 缺数据 |  |  | 全库 1737 只 ETF 含杠杆/2倍/3倍/反向/做空字样 = 0，无杠杆 ETF 截面；合成检验：沪深300 2022-2023 指数 −27.9%，2x 每日再平衡合成 −50.9%（回撤 −54.1%），复利+波动拖累机制成立 |
| 65 | ETF | Compounding Effects in Leveraged ETFs: Beyond the Volatility Drag Paradigm | 缺数据 |  |  | 同 64：无杠杆 ETF 产品；3x 每日再平衡合成 −68.4%（回撤 −71.4%），复利效应依赖路径而非单纯波动拖累，与论文一致 |
| 67 | 机器学习 | Machine learning method for return direction forecasting of Exchange Traded Funds using classification and regression models | 代理测试 | ARX2_HOLD_RIDGE | -0.20 | 用成分股历史收益预测 ETF 方向→PCF 持仓特征月度 Ridge 回归代理：out t −0.20，未过 |
| 68 | 机器学习 | Advanced LSTM Neural Networks for Predicting Directional Changes in Sector-Specific ETFs Using Machine Learning Techniques | 方法论 |  |  | LSTM 预测行业 ETF 方向：DL 架构未复现；ML 代理（Ridge/Logit/PLS）全部未过 |
| 69 | 机器学习 | StockGPT: A GenAI Model for Stock Prediction and Trading | 方法论 |  |  | StockGPT 自回归收益模型：需大规模预训练，本面板不可复现；ML 代理未过 |
| 70 | 机器学习 | Deep Partial Least Squares for Empirical Asset Pricing | 代理测试 | ARX2_HOLD_PLS | -0.12 | Deep PLS→PCF 特征 2 成分 PLS 月度预测：out t −0.12，未过 |
| 71 | 机器学习 | Vector-Quantized Discrete Latent Factors Meet Financial Priors: Dynamic Cross-Sectional Stock Ranking Prediction for Portfolio Construction | 方法论 |  |  | PRISM-VQ 向量量化潜因子：DL 架构未复现；潜因子代理 PCA_RESMOM out t 0.94 未过 |
| 72 | 机器学习 | FToken: Factors as Tokens for Dual-Axis Cross-Sectional Return Prediction | 方法论 |  |  | FToken 因子注意力：Transformer 架构未复现；无增量证据 |
| 74 | 机器学习 | NeuralFactors: A Novel Factor Learning Approach to Generative Modeling of Equities | 方法论 |  |  | NeuralFactors 生成式因子模型：DL 未复现；PCA 潜因子代理未过 |
| 75 | 机器学习 | RVRAE: A Dynamic Factor Model Based on Variational Recurrent Autoencoder for Stock Returns Prediction | 方法论 |  |  | RVRAE 变分循环自编码器：DL 未复现；PCA 潜因子代理未过 |
| 76 | 机器学习 | FactorGCL: A Hypergraph-Based Factor Model with Temporal Residual Contrastive Learning for Stock Returns Prediction | 方法论 |  |  | FactorGCL 超图因子模型：DL 未复现；PCA 潜因子代理未过 |
| 77 | 机器学习 | Deep Factor Model | 方法论 |  |  | Deep Factor Model：DL 未复现；PCA 潜因子代理未过 |
| 78 | 综述 | From Factor Models to Deep Learning: Machine Learning in Reshaping Empirical Asset Pricing | 方法论 |  |  | ML 资产定价综述：方法论参考，无独立信号 |
| 79 | 统计 | (Mis)Understanding Benign Overfitting in Equity Return Prediction | 方法论 |  |  | 良性过拟合在股票收益不成立：与我们的结果一致——199 因子 Ridge/HGB 与 PCF ML 全部负超额（第十一轮 −3.95%/−4.85%/年，t −0.66/−0.73） |
| 81 | 波动 | VolSDEFactor: Learning Symbolic Factors for Stochastic Volatility Forecasting | 代理测试 | ARX2_VOL_SURPRISE | -1.18 | SV 波动预测→log(20日波动/滞后60日波动) surprise 代理：out t −1.18，未过 |
| 82 | 机器学习 | AlphaRLM: Aligning Language Models for Literature-Grounded Symbolic Factor Discovery | 方法论 |  |  | AlphaRLM LLM 符号因子挖掘：需要 LLM 策略学习基础设施，未在本轮复现 |
| 83 | 机器学习 | FactorBench: A Portfolio-Aware Benchmark for Automated Factor Mining | 方法论 |  |  | FactorBench 组合感知基准：我们的 21 方向 + 两轮 arXiv（61 个信号）即为组合感知基准，结论一致：可复现增量极少 |
| 84 | 偏度 | Estimating "Realized" Skewness using Convolutional Neural Network | 缺数据 |  |  | 5 分钟高频数据仅 2026-10-19~11-30（31 天），无法覆盖 2020-2026 建全样本；日频 SKEW60 已测试 rejected |
| 87 | 因子模型 | Mining the Factor Zoo: Estimation of Latent Factor Models with Sufficient Proxies | 代理测试 | ARX2_PCA_RESMOM | 0.94 | 充分代理潜因子模型→PCA 前 3 主成分残差 20 日动量：月度 out t 0.94、净 1.7%/年、maxcorr 0.46，未过 |
| 88 | 因子模型 | Semiparametric Conditional Factor Models in Asset Pricing | 代理测试 | ARX2_PCA_RESMOM | 0.94 | 半参数条件因子模型→PCA 残差动量代理（同 ARX2_PCA_RESMOM），out t 0.94，未过 |
| 89 | 统计 | Time-varying return predictability in the Chinese stock market | 代理测试 | ARX2_AR1MOM | -0.70 | 中国市场收益可预测性时变→动量×AR(1) 交互：out t −0.70、maxcorr 0.35，未过 |
| 90 | 统计 | Multifractal characteristics and return predictability in the Chinese stock markets | 代理测试 | ARX2_MF_WIDTH | -0.82 | 高频多重分形谱宽→日频 q=±1 的 5→20 日标度指数差代理：out t −0.82、maxcorr 0.52，未过 |
| 91 | 状态 | Dynamic Factor Allocation Leveraging Regime-Switching Signals | 代理测试 | ARX2_REGIME_MOMREV | -0.24 | 因子层面 regime-switching→市场涨跌切换动量/反转：out t −0.24、换手 57×，未过 |
| 93 | 机器学习 | Cross-sectional Stock Price Prediction using Deep Learning for Actual Investment Management | 方法论 |  |  | 截面深度学习日频预测：DL 未复现；ML 代理未过 |
| 94 | 机器学习 | Transfer Ranking in Finance: Applications to Cross-Sectional Momentum with Data Scarcity | 方法论 |  |  | 迁移排序（数据稀缺）：单市场 ETF 面板无跨市场迁移场景，未检验 |
| 95 | 机器学习 | Learning to Learn Financial Networks for Optimising Momentum Strategies | 代理测试 | ARX2_LEADLAG_NET | 0.88 | L2GMOM 学习金融网络→收益领先-滞后网络代理：out t 0.88、净 4.4%/年，未过 |
| 96 | 机器学习 | A Nonlinear Target-Factor Model with Attention Mechanism for Mixed-Frequency Data | 方法论 |  |  | MPTE 混合频率注意力因子模型：Transformer 未复现 |
| 97 | 机器学习 | Deep Portfolio Optimization via Distributional Prediction of Residual Factors | 方法论 |  |  | 深度组合优化（残差因子分布预测）：DL 未复现；PCA 潜因子代理未过 |
| 98 | 基本面 | Uncertainty-Aware Lookahead Factor Models for Quantitative Investing | 缺数据 |  |  | lookahead factor 需要未来财报基本面序列（缺），无法检验 |
| 99 | 机器学习 | Time-varying neural network for stock return prediction | 方法论 |  |  | 时变神经网络+在线早停：DL 未复现；滚动 IC/AR1 状态代理（ARX2_AR1MOM）未过 |

## 五、确认缺数据的 9 篇

| # | 标题 | 缺数据原因 |
|---|---|---|
| 12 | Trust and Lottery-Related Anomalies | 信任度调节 MAX 需要州级/地区信任数据（缺）；彩票腿 MAX5/MAX20/SKEW60 在既有因子库中已测试且全部 rejected |
| 13 | Cyber risk and the cross-section of stock returns | 需要公司披露文本/cyber 语料（缺）；文本类数据不在面板内，无法检验 |
| 18 | A six-factor asset pricing model | 六因子中的人力资本（劳动收入）需要宏观劳动收入数据（缺）；因子模型本身非新信号 |
| 47 | 150 Years of Return Predictability Around the World: A Holistic View | 16 国 150 年 payout-price（股息/租金/票息）数据缺；指数 PE 估值已在 sprint_val 测过（月频净 9.8%、t 2.55，未过 deflated t），不构成新信号 |
| 52 | The Excess Returns of "Quality" Stocks: A Behavioral Anomaly | 质量因子需要 ROE/毛利率/负债等财务基本面（缺），ETF 面板无基本面数据，无法检验 |
| 64 | A Levered ETF Anomaly Explained | 全库 1737 只 ETF 含杠杆/2倍/3倍/反向/做空字样 = 0，无杠杆 ETF 截面；合成检验：沪深300 2022-2023 指数 −27.9%，2x 每日再平衡合成 −50.9%（回撤 −54.1%），复利+波动拖累机制成立 |
| 65 | Compounding Effects in Leveraged ETFs: Beyond the Volatility Drag Paradigm | 同 64：无杠杆 ETF 产品；3x 每日再平衡合成 −68.4%（回撤 −71.4%），复利效应依赖路径而非单纯波动拖累，与论文一致 |
| 84 | Estimating "Realized" Skewness using Convolutional Neural Network | 5 分钟高频数据仅 2026-10-19~11-30（31 天），无法覆盖 2020-2026 建全样本；日频 SKEW60 已测试 rejected |
| 98 | Uncertainty-Aware Lookahead Factor Models for Quantitative Investing | lookahead factor 需要未来财报基本面序列（缺），无法检验 |

## 六、下一步建议

1. **准入不变**：`ARX_VR20_60_W120` 作为 watch 候选继续跟踪，重点观察 2026 集中收益是否在 2027 延续；暂不实盘。
2. **保留唯一可落地规则**：次新 ETF 上市首月不追（前轮结论）。
3. **不再扩张新数据源/新论文挖掘**：两轮共 61 个 arXiv 信号 + 前 11 轮 200+ 因子，可复现增量仅 VR 一个；下一步应转向已有 watch 候选的**稳定性检验/组合叠加**，而非继续挖新因子。
4. 若要做 P54 的延伸：行业等权组合构建对动量 Sharpe 提升明显（0.30→0.58），值得在既有 watch 因子上复核（需扣成本与换手）。

## 七、产物

- `factor_lab/arxiv_factor_map.csv`：100 篇最终状态/信号/结论（本轮更新 74 行）
- `factor_lab/out_sprint_arxiv2.csv`：22 个新信号评估
- `factor_lab/out_arxiv2_diag.csv`、`out_arxiv2_longshort.csv`、`out_arxiv2_portfolio.csv`、`out_arxiv2_turnover_curve.csv`、`out_arxiv2_deadalpha.csv`、`out_arxiv2_thresholds.csv`、`out_arxiv2_tail.csv`、`out_arxiv2_turnover_ir.csv`
- 代码：`arxiv_try2.py`、`arxiv_diag2.py`、`arxiv_map2.py`、`build_arxiv_report2.py`
