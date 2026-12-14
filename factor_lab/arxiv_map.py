"""100 篇 arXiv 因子论文 → 因子思想 → 可落地信号 映射表
============================================================
逐篇阅读摘要后手工提炼；status:
  tested    已在 ETF 面板上构造并通过/不通过统一评估
  proxy     用 ETF 可得数据做了近似（如持仓聚合、日线拆隔夜）
  no_data   需要当前没有的数据（文本/基本面/期权/高频/杠杆 ETF）
  method    方法论文，无可直接测试的新信号
产物: arxiv_factor_map.csv（与 arxiv_selected100.csv 对上，附评估结果）
"""
from __future__ import annotations

import pandas as pd
from pathlib import Path

HERE = Path('/workspace/etf_board/factor_lab')

# idx: (theme, idea, data_need, status, signals, note)
MAP = {
0: ('日历', '季节性是全球期货的独立因子：日/周内与月内效应换手极高，慢季节模型才有净收益', '日线/期货', 'tested', 'ARX_SEASON3Y', '3 年同月收益 out t −3.08，未过'),
1: ('动量', '周频特质动量：剔除市场 beta 后的残差收益，再用不同特质风险度量做 risk-adjusted 排序', '日线', 'tested', 'ARX_IMOM5_REL', 'out t 1.75 但 maxcorr 0.86（与 a035 重复）'),
2: ('动量', '短期趋势失效源于 tick size 微结构：小 tick 合约趋势 PnL 崩塌；ETF 无 tick 数据', '期货 tick/合约规格', 'no_data', '', ''),
3: ('隔夜/日内', '隔夜收益 4 因子：价格(规模)、波动、动量、成交量(流动性) 预测隔夜收益与日内均值回复', 'OHLC', 'tested', 'ARX_ON5;ARX_ONSHARE20', 'ON5 in t3.17→out −1.16，反转；ONSHARE out −0.74'),
4: ('规模/流动性', '按美元成交额定义的 size：低成交(cold) 减 高成交(hot)，beta/低波中性后 t=5.1', '成交额', 'tested', 'ARX_AMT_LOW20', 'out t −0.30，maxcorr 0.71，未复现'),
5: ('动量', '最大回撤/修复速度选股：月频动量、周频反转，优于传统累计收益动量', '日线', 'tested', 'ARX_ULCER_MOM', 'out t 0.54，maxcorr 0.94（等同 MA_SLOPE60）'),
6: ('网络', '新闻有向网络：新闻关联股票的联动与领涨→跟涨 1 日反转；网络度有月度截面预测力', '新闻文本/实体网络', 'no_data', '', ''),
7: ('波动', '低波异象拆解：低波与高股息相关，除息收益弱依赖波动，复利放大', '股息/分红', 'proxy', 'ARX_DOWNSIDE60', '下行半方差 out t −1.05，maxcorr 0.85；无股息数据'),
8: ('机器学习', '时空动量：单层全连接网络同时输入时序与截面动量特征，联合学习', '日线', 'method', '', 'ML 已在第十一轮测试为负'),
9: ('机器学习', 'RIC-NN：以 rank IC 为目标的可迁移深度多因子框架', '日线', 'method', '', ''),
10: ('组合', '布尔规则（AND/OR）的 Walsh 分解：信号暴露、交互项与换手成本', '日线', 'tested', 'ARX_AND_MOM_LV;ARX_OR_MOM_LV;ARX_HOMOM_VOL;ARX_HOMOM_SIZE', 'AND/OR out t −0.17/−0.37；交互最強 HOMOM_SIZE 1.73 未过'),
11: ('时序动量', '全球时序动量的特质市场效应：逐市场非线性拟合优于全局因子模型', '期货面板', 'no_data', '', ''),
12: ('波动/彩票', '信任度调节 MAX 彩票效应：高信任地区 MAX 异象更强；美国州级信任数据', '州级信任/地域', 'no_data', '', 'MAX20 已在 184 因子中被拒'),
13: ('文本', '用 ML 从公司披露文本提取 cyber risk，高低组合年化 18.7%，多空 6.9%', '10-K/公告文本', 'no_data', '', ''),
14: ('反转/行为', '过度反应=波动归一化后的极端收益，结合 Twitter 情绪做 3 分类', '高频+社媒', 'proxy', 'ARX_OVERREACT', '放量 5 日反转 out t −2.62，换手 97×，未过'),
15: ('尾部风险', '收益衰减曲线残差预测因子尾部损失/拥挤度；跨市场证据弱', '因子收益序列', 'method', '', ''),
16: ('价量形态', 'K 线图+成交量+7 类技术指标的多通道 CNN：手工指标是否带来增量经济价值', 'OHLC', 'tested', 'ARX_LOWSH20;ARX_UPSH20;ARX_BODY20', '下影线 out 1.61 但 in −0.95；上影线 −2.91；实体 maxcorr .99'),
17: ('机器学习', 'Learning-to-Rank：pairwise/listwise 排序目标优于回归/分类，动量策略 Sharpe×3', '日线', 'method', '', '排序目标未单独实现；ML 组合历史为负'),
18: ('因子模型', '六因子模型：在 FF5 上加入人力资本（劳动收入）', '宏观劳动收入', 'no_data', '', ''),
19: ('动量', 'tempered stable 分布下的 reward-risk 动量（收益/VaR/CVaR/回撤）', '日线', 'tested', 'ARX_CALMAR20', 'out t 1.98 但 maxcorr 0.935（等于 MOM20）'),
20: ('机器学习', '视觉相似价格图检索：相似历史形态的后续收益预测截面，收益对齐后 Sharpe 翻倍', '30 年图像/视觉模型', 'no_data', '', ''),
21: ('机器学习', '多任务学习同时预测 TSMOM 组合与多种波动率辅助任务', '期货/日线', 'method', '', ''),
22: ('状态', 'drift regime：63 日上涨天数>60% 时启用 value+短期反转，S&P500 OOS Sharpe 13', '日线/估值', 'proxy', 'ARX_DRIFT63;ARX_DRIFT_REV', 'DRIFT63 out −1.06；门控反转 out −1.72、换手 78×，未复现'),
23: ('机器学习', 'Technical Indicator Networks：把技术指标改写为可解释网络层', '日线', 'method', '', ''),
24: ('偏度', '个股已实现偏度的截面离散度负向预测市场收益（货币政策日集中）', '日线', 'proxy', 'MARKET_SKEW_DISP', '市场级诊断：与后 5 日市场收益 corr 0.084 (t 3.77)，符号与论文相反'),
25: ('因子模型', 'Corporate bond + equity 18 千万模型：BMA-SDF 优于低维模型', '债券因子/个股', 'no_data', '', ''),
26: ('因子模型', 'KAN 双层模型把公司特征聚成 8 个合成因子', '个股特征', 'no_data', '', ''),
27: ('统计', '异常值下的预测回归稳健推断，避免小违背导致的过度拒绝', '时间序列', 'method', '', ''),
28: ('统计', 't 阈值该不该提高：FDR/经验贝叶斯比抬高门槛更可识别', '方法论', 'method', '', '本报告的 deflated t/FDR 沿用该思路'),
29: ('因子模型', '共同因子的高阶项/交互项通过 forward-selection Fama-MacBeth 定价', '因子收益', 'tested', 'ARX_HOMOM_VOL;ARX_HOMOM_SIZE', 'out t 0.22 / 1.73，均未过'),
30: ('机器学习', '非平稳-复杂度权衡：模型复杂度与训练窗口需联合优化', '日线', 'method', '', ''),
31: ('机器学习', '逐预测不确定性不是 regime 检测器；两级部署门控', '日线', 'method', '', ''),
32: ('机器学习', 'When Alpha Breaks：横截面 ranker 的两级不确定性（是否交易/如何控风险）', '日线', 'method', '', ''),
33: ('风险模型', '各向同性相关模型：市场因子+特质风险的协方差结构', '收益矩阵', 'method', '', ''),
34: ('流动性', '用日度订单流估 Kyle λ：signed order flow 预测当月/下月收益，成交量波动预测低收益', '订单流/逐笔', 'proxy', 'ARX_AMT_CV20;ARX_AMT_DEV', '成交额波动 out 2.50 但 in t −1.76 符号翻转；AMT_DEV out 1.53'),
35: ('流动性', '二次交易成本下的流动性溢价均衡模型（矩阵 Riccati）', '理论', 'method', '', ''),
36: ('流动性', '极端流动性资产的流动性调整收益/波动与 ARMA-GARCH', '加密资产', 'no_data', '', ''),
37: ('波动', '高频估计的特质波动截面依赖与偏差修正', '高频', 'no_data', '', ''),
38: ('波动', '共同特质分位数因子：下尾因子 beta 溢价 7-8%/年', '个股日线+分位数因子', 'no_data', '', '有 stocks.db 但本次未实现分位数因子估计'),
39: ('动量', '中国截面动量/反转随市场状态（趋势、波动）枯荣，反转依赖市场条件', '日线', 'method', '', '与已有 gate 状态门控研究重叠'),
40: ('动量', '物理动量 p=mv：价格速度×成交量质量，印度市场日/周/月/年尺度', '日线', 'tested', 'ARX_PMOM20', 'maxcorr 0.99（就是 MOM20），未过'),
41: ('动量', '物理动量选股：速度与质量定义，周频反转优于传统反转', '日线', 'tested', 'ARX_PMOM20', '同上，maxcorr 0.99'),
42: ('动量', 'L1 趋势滤波提取全局/局部趋势段做动量', '日线', 'method', '', '近似指标 PE/TREND_R2 已覆盖'),
43: ('隔夜/日内', '半小时区间跨日重复的收益延续，持续 40 天；短期反转来自 <1h 流动性失衡', '分钟线', 'proxy', 'ARX_ON5;ARX_ID20;ARX_ONSHARE20', '日线近似：ID20 out 1.12 maxcorr .94；ON5 反向'),
44: ('隔夜/日内', '亚洲 ADR 隔夜/日内拆分，ADR-SPY 价差 OU 均值回复配对交易', 'ADR+SPY', 'no_data', '', ''),
45: ('偏度', '中国市场正偏度、反杠杆、波动率不对称与卖空约束', '日线', 'tested', 'ARX_SKEW60', 'out t −1.31，maxcorr 0.80'),
46: ('行为', '资本利得悬差 CGO：参考点依赖下高风险-CGO 交互影响收益', '成本分布/持仓', 'proxy', 'ARX_CGO250', '收盘/VWAP250−1 代理，out t −1.13，maxcorr 0.68'),
47: ('估值', '16 国 150 年 payout-price（股息/租金/票息）样本外预测整体很弱', '基本面/房价', 'no_data', '', ''),
48: ('统计', '截面预测的 FDR 上界 ≤9%~25%：多数已发表发现为真', '方法论', 'method', '', ''),
49: ('统计', '2.9 万个会计比率的 t>2 挖掘与同行评审预测力相当，样本外保留约 50%', '会计数据', 'no_data', '', ''),
50: ('网络', '跨资产网络动量：64 个期货间动量溢价沿关联网络溢出', '期货网络', 'proxy', 'ARX_NETMOM', '相关网络 top10 邻居动量，月度 out t 0.36，未过'),
51: ('网络', '分析师覆盖网络（共同覆盖）上的图注意力动量', '分析师覆盖', 'no_data', '', ''),
52: ('基本面', '质量异象是行为异象：分析师系统性低估高质量公司', '财务/分析师', 'no_data', '', ''),
53: ('因子模型', '均衡中特征驱动收益：线性特征需求 + 外生供给', '理论', 'method', '', ''),
54: ('组合', '组合构建（优化器/约束）显著改善动量 Sharpe、行业暴露与尾部风险', '日线', 'method', '', ''),
55: ('组合', '4000 个真实 alpha：成本 ~1/T，收益对换手无显著依赖，R~V^0.8', '实盘 alpha', 'method', '', '支持本框架按换手扣费的保守口径'),
56: ('组合', '换手调整 IR：同时考虑 IC 波动与换手成本，限制换手可提高 IR', '方法论', 'method', '', '本报告 BE/换手列即该口径'),
57: ('组合', '多 alpha 内部交叉后换手极限由 alpha 聚类数 F 决定（~F^-1.5）', '方法论', 'method', '', ''),
58: ('组合', 'alpha 数量增加时换手不会无限下降，存在非零极限', '方法论', 'method', '', ''),
59: ('组合', '有界回归组合 alpha 流：权重约束避免集中与换手失控', '方法论', 'method', '', ''),
60: ('组合', '十亿 alpha 的线性复杂度组合算法', '方法论', 'method', '', ''),
61: ('组合', 'Dead alphas 作为风险因子：从失效 alpha 提取风险方向', '方法论', 'method', '', ''),
62: ('因子模型', 'Prospect 随机占优下的异象张成检验', '方法论', 'method', '', ''),
63: ('组合', '多空 vs 对冲多头：same factor 下 LS 风险调整收益更优（AUM 不大时）', '方法论', 'method', '', '本框架只测多头 top20%，未测空头'),
64: ('ETF', '杠杆 ETF 长期收益偏离：复利+波动+杠杆偏差与指数收益协方差', '杠杆 ETF', 'no_data', '', '池内无杠杆/反向 ETF（名称筛查 0 只）'),
65: ('ETF', '杠杆 ETF 复利效应取决于收益自相关与波动聚集，非单纯波动拖累', '杠杆 ETF', 'no_data', '', '同上'),
66: ('ETF', 'ETF 风险模型：用持仓构建多层分类体系，再做 heterotic 风险模型', 'PCF 持仓', 'proxy', 'ARX_HOLD_BREADTH;ARX_HOLD_CSMOM20;ARX_HOLD_WIDE;ARX_HOLD_CONC;ARX_HOLD_TRACK', 'BREADTH out 2.44 但 in −0.03；WIDE out −4.89 符号翻转；CONC out 0.38'),
67: ('机器学习', '用成分股历史收益做 ETF 方向预测（回归/分类）', 'ETF+成分股', 'method', '', '第十一轮 ML（Ridge/HGB）为负'),
68: ('机器学习', 'LSTM 预测 9 个行业 ETF 方向，R² 均值 0.865', 'ETF 日线', 'method', '', ''),
69: ('机器学习', 'StockGPT：70M 日收益 token 的自回归模型，覆盖动量/反转', '美股长历史', 'method', '', ''),
70: ('机器学习', 'Deep PLS：非线性因子结构与深度映射的资产定价', '个股特征', 'method', '', ''),
71: ('机器学习', 'PRISM-VQ：向量量化离散潜因子+专家混合的截面排序', '个股特征', 'method', '', ''),
72: ('机器学习', 'FToken：把每个因子当作 token 做因子间注意力，双轴（因子/股票）预测', '多因子面板', 'method', '', ''),
73: ('机器学习', '异质集成：线性+非线性预测器 bagging，误差协方差低带来分散收益', '日线', 'tested', 'ARX_ENS3', '动量+低波+反转 rank 等权，out t −0.21，未过'),
74: ('机器学习', 'NeuralFactors：神经网络输出因子暴露与因子收益的生成式因子模型', '日线', 'method', '', ''),
75: ('机器学习', 'RVRAE：变分循环自编码器动态因子模型', '日线', 'method', '', ''),
76: ('机器学习', 'FactorGCL：超图因子模型+时序残差对比学习', '个股面板', 'method', '', ''),
77: ('机器学习', 'Deep Factor Model：可解释深度学习+LFP 归因', '个股特征', 'method', '', ''),
78: ('综述', '从因子模型到深度学习的资产定价综述', '—', 'method', '', ''),
79: ('统计', '良性过拟合在股票收益预测中不成立：极度过参数模型也不优于历史均值', '个股日线', 'method', '', '与第十一轮 ML 负结果一致'),
80: ('记忆/方差比', '方差比的多变量谱推广：把长周期收益/波动分解为多尺度记忆因子（5 因子）', '日线', 'tested', 'ARX_VR_DIFF;ARX_VR20_60_W60;ARX_VR20_60_W90;ARX_VR20_60_W100;ARX_VR20_60_W120', '★ 20/60/120：in t 2.51 / out t 4.82，净 10.2%/年，BE 46.5bp，maxcorr 0.317，五分位单调 0.9'),
81: ('波动', 'VolSDEFactor：符号因子发现+随机波动 OU 过程预测波动率', '高频/波动', 'no_data', '', ''),
82: ('机器学习', 'AlphaRLM：强化学习让 LLM 从文献构造可执行符号因子', 'LLM+文献', 'method', '', ''),
83: ('机器学习', 'FactorBench：9 种自动因子挖掘方法在 5 个市场的组合感知基准', '多市场因子', 'method', '', '结论：挖掘因子泛化性弱，与本轮多数失败一致'),
84: ('偏度', '用 5 分钟高频数据+CNN 估计月度已实现偏度，降低有限样本偏差', '5 分钟线', 'no_data', '', ''),
85: ('微结构', '收益自相关分解为符号(k=2)与幅度(k=4)通道：昨日大波动→今日小波动（幅度收缩）', '日线', 'tested', 'ARX_MAG5', '5 日平均绝对收益，out t 0.52，maxcorr 0.82'),
86: ('波动', '疫情期截面收益离散度与波动率关系（截面离散度↑→波动↑，无羊群）', '指数/Google', 'proxy', 'MARKET_XS_DISP', '市场级诊断：与后 5 日市场收益 corr 0.036 (t 1.62)，弱'),
87: ('因子模型', '充分代理变量+惩罚降秩回归估计潜因子模型（重尾稳健）', '方法论', 'method', '', ''),
88: ('因子模型', '半参数条件因子模型：Fama-MacBeth 管理组合的主成分因子', '个股面板', 'method', '', ''),
89: ('统计', '中国市场收益可预测性时变，动荡期更显著（wild bootstrap VR/谱检验）', '指数日线', 'method', '', '与本轮 VR 因子的经济直觉一致'),
90: ('统计', '中国指数高频多重分形谱宽 Δα 正向预测超额收益', '高频指数', 'no_data', '', '需 MF-DFA，且是市场级择时'),
91: ('状态', '因子层面 regime-switching（sparse jump model）做动态因子配置', '因子指数', 'method', '', '前序 gate 轮次已做状态门控：MOM20×低波唯一存活'),
92: ('波动', '流动性成本/微观噪声修正 IVOL 后，特质波动溢价减弱', '日线', 'tested', 'ARX_IVOL_RESID', 'IVOL 对 log Amihud 残差，out t −1.12，maxcorr 0.83'),
93: ('机器学习', '截面日频深度预测框架用于实际投资管理', '日线', 'method', '', ''),
94: ('机器学习', 'Fused Encoder Networks 迁移排序，解决动量数据稀缺', '日线', 'method', '', ''),
95: ('机器学习', 'L2GMOM：端到端同时学习资产网络与网络动量信号', '日线', 'method', '', ''),
96: ('机器学习', 'MPTE：混合频率+注意力机制的因子模型', '混合频率', 'method', '', ''),
97: ('机器学习', '残差因子分布预测+深度组合优化', '日线', 'method', '', ''),
98: ('基本面', '把预测的未来基本面代入因子（lookahead factor），并用不确定性降风险', '财务数据', 'no_data', '', ''),
99: ('机器学习', '时变神经网络+在线早停，追踪变化的预测函数', '日线', 'method', '', ''),
}

THEME_EN = {
    '日历': 'Seasonality', '动量': 'Momentum', '隔夜/日内': 'Overnight/Intraday',
    '规模/流动性': 'Size/Liquidity', '网络': 'Network', '波动': 'Volatility',
    '机器学习': 'ML/DL', '组合': 'Portfolio/Alpha Combo', '时序动量': 'TSMOM',
    '波动/彩票': 'Lottery', '文本': 'Text', '反转/行为': 'Reversal/Behavior',
    '尾部风险': 'Tail Risk', '价量形态': 'Candlestick', '因子模型': 'Factor Model',
    '状态': 'Regime', '偏度': 'Skewness', '统计': 'Statistics', '风险模型': 'Risk Model',
    '流动性': 'Liquidity', '行为': 'Behavior', '估值': 'Valuation', '基本面': 'Fundamental',
    '记忆/方差比': 'Memory/VR', '微结构': 'Microstructure', '综述': 'Review', 'ETF': 'ETF',
}


def main():
    S = pd.read_csv(HERE / 'arxiv_selected100.csv')
    R = pd.read_csv(HERE / 'out_sprint_arxiv.csv').set_index('id') if (HERE / 'out_sprint_arxiv.csv').exists() else None
    rows = []
    for i, r in S.iterrows():
        theme, idea, need, status, sigs, note = MAP[i]
        sig_list = [s for s in str(sigs).split(';') if s] if sigs else []
        best_t, best_net, best_id = None, None, ''
        if R is not None and sig_list:
            sub = R.reindex(sig_list).dropna(subset=['t_out'])
            if len(sub):
                j = sub['t_out'].idxmax()
                best_t = float(sub.at[j, 't_out'])
                best_net = float(sub.at[j, 'net_out'])
                best_id = j
        rows.append(dict(
            idx=i, id=r.id, year=int(str(r.published)[:4]), title=r.title,
            theme=theme, theme_en=THEME_EN.get(theme, theme),
            factor_idea=idea, data_need=need, status=status,
            signals=';'.join(sig_list), best_signal=best_id,
            best_t_out=best_t, best_net_out=best_net, note=note,
            url=r.url,
        ))
    D = pd.DataFrame(rows)
    D.to_csv(HERE / 'arxiv_factor_map.csv', index=False)
    print(D.status.value_counts().to_string())
    print('saved', len(D), '→ arxiv_factor_map.csv')


if __name__ == '__main__':
    main()
