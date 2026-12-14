# 因子图摘要

节点 262 个；类型 {'root': 19, 'factor': 213, 'hypothesis': 19, 'state': 4, 'gate': 7}；状态 {'root': 23, 'rejected': 229, 'watch': 4, 'probation': 3, 'pool': 2, 'candidate': 1}

| 类型 | 数量 |
|---|---|
| root | 19 |
| factor | 213 |
| hypothesis | 19 |
| state | 4 |
| gate | 7 |

| 状态 | 数量 |
|---|---|
| root | 23 |
| rejected | 229 |
| watch | 4 |
| probation | 3 |
| pool | 2 |
| candidate | 1 |

## watch / admitted 因子（4）

| 因子 | 家族 | t_net_out | net_ann_out | be_bp | max|ρ| | 单调性 | 原因 |
|---|---|---|---|---|---|---|---|
| PE | G 路径形态 | 1.98 | 0.0462 | 13.4 | 0.403 | pass | 未过 deflated t（3.05）；未过 BH-FDR |
| RV_RATIO | C 波动结构 | 2.53 | 0.0636 | 14.6 | 0.411 | fail | 单调性 -0.7 < 0.6；未过 deflated t（3.05）；未过 BH-FDR |
| SHADOW | G 路径形态 | 2.22 | 0.0464 | 16.5 | 0.477 | fail | 单调性 -0.9 < 0.6；未过 deflated t（3.05）；未过 BH-FDR |
| a028 | Alpha101 | 2.81 | 0.0471 | 10.9 | 0.465 | unchecked | 未过 deflated t（3.05）；未过 BH-FDR |

## 状态门控（第 4 步）

| gate | 规则 | out t(all/on/off) | in t(all/on/off) | 状态 |
|---|---|---|---|---|
| GATE_MOM20_VOLLOW | 1[STATE_VOL20 <= 0.3] | 1.34/3.3/0.21 | 0.72/2.8/-1.58 | candidate |
| GATE_MOM20_VOLHIGH | 1[STATE_VOL20 >= 0.7] | 1.34/-0.54/2.67 | 0.72/-0.64/1.2 | rejected |
| GATE_REV10_MOMHIGH | 1[STATE_MOM20 >= 0.7] | -1.72/-3.41/0.06 | -0.85/-0.63/-0.64 | rejected |
| GATE_PE_TRENDLOW | 1[STATE_TREND <= 0.5] | 3.68/1.38/3.72 | 2.86/4.98/-1.79 | rejected |
| GATE_PE_VOLHIGH | 1[STATE_VOL20 >= 0.7] | 3.68/3.94/1.5 | 2.86/3.7/1.33 | rejected |
| GATE_MOM20_BASISLOW | 1[STATE_BASIS <= 0.3] | 1.34/-1.06/2.94 | 0.72/1.91/-0.04 | rejected |
| GATE_MOM20_BASISHIGH | 1[STATE_BASIS >= 0.7] | 1.34/1.49/0.84 | 0.72/-1.02/1.36 | rejected |

## 正交数据叶子（份额 / 折溢价，orthogonal.py）

| 因子 | 家族 | 频率 | in t | out t | out 净超额 | 换手 | 盈亏平衡 bp | max|ρ| | 单调 | 状态 |
|---|---|---|---|---|---|---|---|---|---|---|
| SH_CHG | 份额 | quarterly | 0.33 | -2.19 | -0.0344 | 5.92 | -24.1 | 0.634 | fail | rejected |
| SH_CHG2 | 份额 | quarterly | 1.03 | -0.43 | -0.0104 | 4.24 | -7.3 | 0.634 | fail | rejected |
| SH_CHG_YOY | 份额 | quarterly | 1.19 | -0.25 | -0.008 | 3.03 | -8.2 | 0.457 | fail | rejected |
| SH_ACCEL | 份额 | quarterly | -0.29 | -0.59 | -0.0147 | 6.88 | -5.7 | 0.332 | fail | rejected |
| SH_DIVERG | 份额 | quarterly | 0.52 | -0.97 | -0.0427 | 6.03 | -30.4 | 0.573 | fail | rejected |
| PREM_NAV | 折溢价 | monthly | 0.31 | 0.53 | 0.011 | 16.73 | 8.3 | 0.605 | pass | rejected |
| PREM_NAV_MA2 | 折溢价 | monthly | -0.37 | 0.62 | 0.0174 | 11.71 | 12.4 | 0.605 | pass | rejected |
| PREM_NAV_CHG | 折溢价 | monthly | 0.85 | 0.49 | 0.0125 | 21.09 | 8.0 | 0.372 | fail | rejected |
| PREM_NAV_Z12 | 折溢价 | monthly | 0.27 | 2.01 | 0.0581 | 17.61 | 21.5 | 0.504 | fail | rejected |
| PREM_IOPV | 折溢价 | daily | -1.11 | 0.62 | 0.0094 | 34.56 | 6.4 | 0.879 | pass | rejected |
| PREM_IOPV_MA5 | 折溢价 | daily | -1.92 | 0.6 | 0.0091 | 31.59 | 6.4 | 0.879 | pass | rejected |
| PREM_IOPV_CHG5 | 折溢价 | daily | -0.69 | -3.32 | -0.054 | 86.12 | 1.9 | 0.327 | pass | rejected |

## 历史假设 / 失败方向

| 节点 | 状态 | 说明 |
|---|---|---|
| FAIL_TRACK_PCF | rejected | PCF 成分跟踪偏离 TRACK 能预测收益 |
| FAIL_PCF_TIMING | rejected | PCF 广度/集中度/溢价中位数做时序择时 |
| FAIL_BREADTH_MOMENTUM | rejected | ETF 广度 BREADTH / 成分动量 CS_MOM20 是独立因子 |
| FAIL_PAIR_SPREAD | rejected | 同指数 ETF 价差回归（247 组） |
| FAIL_1D_SIGNALS | rejected | 1 日持有期短信号（a033/a049/a051/a009/a025/a034/a037/a056） |
| FAIL_VOL20_IC | rejected | 低波 VOL20（IC 0.0927，t 24.3，全表最高）可做组合 |
| FAIL_LOWVOL_ETF | rejected | 个股低波/反转 alpha 按持仓权重聚合到 ETF |
| FAIL_ETF_CROSS_SECTION | rejected | ETF 横截面选股（257 个因子） |
| FAIL_CROWDING | rejected | 小盘成交额占比做拥挤度预警 |
| FAIL_LIMIT20_ETF | rejected | 成分股涨停占比聚合到 ETF |
| FAIL_VOL_TIMING | rejected | 波动率择时 |
| FAIL_VOL_GATE_GRID | rejected | 波动率状态门控横向选因子（27 组参数网格） |
| FAIL_INTRADAY_CHASE | rejected | 日内冲高追涨（1% / 2% 门槛） |
| FAIL_PREM_1D | rejected | 折溢价 1 日回归 |
| SIGNAL_SH_CHG_YOY | probation | 份额同比变动 SH_CHG_YOY |
| SIGNAL_PREM_NAV | probation | 折溢价（官方净值口径）PREM_NAV |
| SIGNAL_XB_PREM | probation | 跨境溢价持续性 |
| GATE_MA200 | pool | 按资产簇看 200 日均线闸门（L2p） |
| SIGNAL_A060_WIDE5 | pool | 宽基池 + 5 日持有 + a060 / a032 |