"""把第二轮 74 篇（23 no_data + 51 method）的处置结果写回 arxiv_factor_map.csv。
每个 idx 明确：最终状态（proxy / method / no_data）、新增信号、结论备注。
"""
import numpy as np
import pandas as pd

HERE = '/workspace/etf_board/factor_lab'
M = pd.read_csv(f'{HERE}/arxiv_factor_map.csv')
S2 = pd.read_csv(f'{HERE}/out_sprint_arxiv2.csv').set_index('id')

# idx -> (status, signals, note)
R2 = {
    # ---------------- no_data 23 篇 ----------------
    2: ('proxy', 'ARX2_TICK_TREND',
        '微结构代理（价格水平≈相对tick）：5日动量×log价格交互 in/out 符号相反（翻向后 out t −3.92），趋势未在“小相对tick”端稳定，未通过'),
    6: ('proxy', 'ARX2_LEADLAG_NET',
        '新闻有向网络→用 120 日 lag-1 收益相关网络代理：领先 10 只 ETF 的 5 日动量，月度 out t 0.88，未通过'),
    11: ('proxy', 'ARX2_IDIO_TSMOM',
         '全球 TSMOM 的特质市场效应→A 股 ETF 剔除等权市场后的 120 日残差时序动量，out t −0.57 且 maxcorr 0.97（MOM120 马甲），未通过'),
    12: ('no_data', '',
         '信任度调节 MAX 需要州级/地区信任数据（缺）；彩票腿 MAX5/MAX20/SKEW60 在既有因子库中已测试且全部 rejected'),
    13: ('no_data', '', '需要公司披露文本/cyber 语料（缺）；文本类数据不在面板内，无法检验'),
    18: ('no_data', '', '六因子中的人力资本（劳动收入）需要宏观劳动收入数据（缺）；因子模型本身非新信号'),
    20: ('proxy', 'ARX2_CHART_KNN',
         '视觉检索→数值代理：20 日收益形态历史近邻(k=20)的后续 20 日收益，月度 out t −0.68、净 −7.4%/年，未通过'),
    25: ('proxy', 'ARX2_PCA_RESMOM',
         '债券+股票共定价需公司债因子（缺）；用股票端 PCA 潜因子代理：前 3 主成分残差 20 日动量，月度 out t 0.94、净 1.7%/年，未过'),
    26: ('proxy', 'ARX2_PCA_RESMOM',
         'KAN 合成因子未复现；用线性 PCA 潜因子代理（同 ARX2_PCA_RESMOM），out t 0.94，未过'),
    36: ('proxy', 'ARX2_LIQADJ',
         '极端流动性→流动性×动量交互：out t −1.74、净 −2.5%/年，未过'),
    37: ('proxy', 'ARX2_IVOL_BETA',
         '高频 IVOL 截面依赖需分钟数据；用日频 IVOL 对市场平均 IVOL 的 120 日 beta 代理：in t 3.26 但 out t −1.58，方向不稳'),
    38: ('proxy', 'ARX2_QTAIL_BETA',
         '下尾共同分位因子→用横截面 10% 分位收益作为下尾因子，120 日 beta 代理：out t −0.90 且 maxcorr 0.90（CVAR5），未过'),
    44: ('proxy', 'ARX2_XB_ONREV',
         '亚洲 ADR 异步→跨境 ETF 5 日隔夜收益反转代理：out t −1.49、换手 70×，未过'),
    47: ('no_data', '',
         '16 国 150 年 payout-price（股息/租金/票息）数据缺；指数 PE 估值已在 sprint_val 测过（月频净 9.8%、t 2.55，未过 deflated t），不构成新信号'),
    49: ('proxy', 'ARX2_EQCOMB',
         '同行评审预测力→已发表异象等权组合（动量+反转+低波+非流动+低MAX）：out t −0.75、maxcorr 0.86，未过'),
    51: ('proxy', 'ARX2_LEADLAG_NET',
         '分析师共同覆盖网络缺；用收益领先-滞后网络代理（同 ARX2_LEADLAG_NET），out t 0.88，未过'),
    52: ('no_data', '', '质量因子需要 ROE/毛利率/负债等财务基本面（缺），ETF 面板无基本面数据，无法检验'),
    64: ('no_data', '', '全库 1737 只 ETF 含杠杆/2倍/3倍/反向/做空字样 = 0，无杠杆 ETF 截面；合成检验：沪深300 2022-2023 指数 −27.9%，2x 每日再平衡合成 −50.9%（回撤 −54.1%），复利+波动拖累机制成立'),
    65: ('no_data', '', '同 64：无杠杆 ETF 产品；3x 每日再平衡合成 −68.4%（回撤 −71.4%），复利效应依赖路径而非单纯波动拖累，与论文一致'),
    81: ('proxy', 'ARX2_VOL_SURPRISE',
         'SV 波动预测→log(20日波动/滞后60日波动) surprise 代理：out t −1.18，未过'),
    84: ('no_data', '',
         '5 分钟高频数据仅 2026-10-19~11-30（31 天），无法覆盖 2020-2026 建全样本；日频 SKEW60 已测试 rejected'),
    90: ('proxy', 'ARX2_MF_WIDTH',
         '高频多重分形谱宽→日频 q=±1 的 5→20 日标度指数差代理：out t −0.82、maxcorr 0.52，未过'),
    98: ('no_data', '', 'lookahead factor 需要未来财报基本面序列（缺），无法检验'),

    # ---------------- method 51 篇 ----------------
    8: ('proxy', 'ARX2_STMOM',
        '时空动量→截面 60 日动量 rank 与 TSMOM rank 等权（单层网络线性化）：out t 0.09、maxcorr 0.93（MA_ALIGN），是动量马甲，未过'),
    9: ('method', '',
        '可迁移深度多因子：DL 架构未单独复现；第十一轮 199 因子 Ridge/HGB 与第二轮 PCF-Ridge 均未过，与 P79 结论一致'),
    15: ('proxy', 'ARX2_DECAY_RESID',
         '收益衰减残差→5日收益−20日收益/4 代理：out t −0.21、换手 53×；尾部因子 CVAR5/TAIL_ASYM/CRASHP/RSJ 既有测试全部 rejected，与论文“无稳健优势”一致'),
    17: ('proxy', 'ARX2_HOLD_LOGIT',
         'Learning-to-Rank→PCF 特征月度 Logistic 分类 top30% 代理：out t 0.16，未过'),
    21: ('method', '', '深度多任务 TSMOM：TSMOM/VMOM 方向已在既有因子库测试 rejected；DL 架构未复现'),
    23: ('method', '', 'Technical Indicator Networks：技术指标族（均线、MACD 类、OBV、RSI 等）在 184 因子中已大量测试，无增量'),
    27: ('proxy', 'ARX2_MEDMOM20',
         '异常观测稳健推断→20 日中位数日收益动量代理：out t 0.06、maxcorr 0.87，未过'),
    28: ('method', '',
         't 门槛是否该提高：已用 deflated t（N=61/100/211/500 对应 2.35/2.53/2.78/3.05）与 BH-FDR 双门槛，当前无 admitted'),
    30: ('proxy', 'ARX2_AR1MOM',
         '非平稳-复杂度权衡→动量×60日AR(1)交互：out t −0.70、maxcorr 0.35，未过'),
    31: ('method', '', '逐预测不确定性非 regime 检测器：已有 4 状态×7 门控与 540 格扫描，门控无普适增益，与论文结论一致'),
    32: ('method', '', '两级不确定性门控：同上，540 格门控扫描仅 vol_low 一族弱增益，无新信号'),
    33: ('method', '', '各向同性相关模型：风险模型/协方差结构，不产生横截面 alpha；组合构建诊断见 P54'),
    35: ('method', '', '二次交易成本下的流动性溢价均衡：理论模型，无独立可交易信号'),
    39: ('proxy', 'ARX2_REGIME_MOMREV',
         '中国动量/反转随市场状态枯荣→市场 20 日涨用动量、跌用 5 日反转：out t −0.24、换手 57×，未过'),
    42: ('proxy', 'ARX2_L1MOM',
         'L1 趋势滤波动量→21 日中值滤波价格 20 日动量代理：out t −1.01、maxcorr 0.78，未过'),
    48: ('method', '',
         'FDR 上界（多数发现为真）：我们用 BH-FDR 与 deflated t 双重控制；当前 211 个 rejected、2 个 watch、0 admitted'),
    53: ('method', '', '均衡中特征驱动收益：理论推导，不产生可检验信号'),
    54: ('method', '',
         '组合构建很重要：动量 top20 月度多头诊断——行业等权 Sharpe out 0.30→0.58、in 0.30→0.49；逆波动无改善（未扣成本，见 out_arxiv2_portfolio.csv）'),
    55: ('method', '',
         '4000 alpha 的绩效-换手关系：台账因子 to_out 与 net_out 相关 −0.13，高换手未带来更高净收益（见 out_arxiv2_turnover_ir.csv）'),
    56: ('method', '',
         '换手调整 IR：按 t_out/√to_out 排序，ARX_VR20_60_W120 居首（1.37），与换手惩罚后的排序一致'),
    57: ('method', '',
         '换手能否趋零：6 个信号 rank 等权后年换手 21.5→35.4 后平台，未复现下降，仅支持“非零极限”'),
    58: ('method', '', 'Alpha 过量：同上换手平台结论；alpha 叠加不降低换手，边际收益递减'),
    59: ('proxy', 'ARX2_BOUNDCOMB',
         '有界回归组合→NNLS(权重≥0, 和=1) in 期拟合 5 个经典信号：退化为等权 0.2×5，out t −0.74，与 EQCOMB 相同，未过'),
    60: ('proxy', 'ARX2_EQCOMB',
         '十亿 alpha 线性组合→5 个经典信号等权 rank 组合：out t −0.75、maxcorr 0.86，未过'),
    61: ('method', '',
         'Dead alphas 风险因子：184 个失效因子前 3 主成分解释候选超额方差 45.4%；VR 残差 t 5.27→1.23（out R²<0），关系不稳定（见 out_arxiv2_deadalpha.csv）'),
    62: ('method', '', 'Prospect 随机占优张成检验：理论/检验方法，无新增信号'),
    63: ('method', '',
         '多空 vs 纯多头：VR20_60_W120 out 纯多头 t 4.82 vs 多空 t 2.54（两腿换手成本更高）；MOM20 两腿均未过（见 out_arxiv2_longshort.csv）'),
    67: ('proxy', 'ARX2_HOLD_RIDGE',
         '用成分股历史收益预测 ETF 方向→PCF 持仓特征月度 Ridge 回归代理：out t −0.20，未过'),
    68: ('method', '', 'LSTM 预测行业 ETF 方向：DL 架构未复现；ML 代理（Ridge/Logit/PLS）全部未过'),
    69: ('method', '', 'StockGPT 自回归收益模型：需大规模预训练，本面板不可复现；ML 代理未过'),
    70: ('proxy', 'ARX2_HOLD_PLS',
         'Deep PLS→PCF 特征 2 成分 PLS 月度预测：out t −0.12，未过'),
    71: ('method', '', 'PRISM-VQ 向量量化潜因子：DL 架构未复现；潜因子代理 PCA_RESMOM out t 0.94 未过'),
    72: ('method', '', 'FToken 因子注意力：Transformer 架构未复现；无增量证据'),
    74: ('method', '', 'NeuralFactors 生成式因子模型：DL 未复现；PCA 潜因子代理未过'),
    75: ('method', '', 'RVRAE 变分循环自编码器：DL 未复现；PCA 潜因子代理未过'),
    76: ('method', '', 'FactorGCL 超图因子模型：DL 未复现；PCA 潜因子代理未过'),
    77: ('method', '', 'Deep Factor Model：DL 未复现；PCA 潜因子代理未过'),
    78: ('method', '', 'ML 资产定价综述：方法论参考，无独立信号'),
    79: ('method', '',
         '良性过拟合在股票收益不成立：与我们的结果一致——199 因子 Ridge/HGB 与 PCF ML 全部负超额（第十一轮 −3.95%/−4.85%/年，t −0.66/−0.73）'),
    82: ('method', '', 'AlphaRLM LLM 符号因子挖掘：需要 LLM 策略学习基础设施，未在本轮复现'),
    83: ('method', '', 'FactorBench 组合感知基准：我们的 21 方向 + 两轮 arXiv（61 个信号）即为组合感知基准，结论一致：可复现增量极少'),
    87: ('proxy', 'ARX2_PCA_RESMOM',
         '充分代理潜因子模型→PCA 前 3 主成分残差 20 日动量：月度 out t 0.94、净 1.7%/年、maxcorr 0.46，未过'),
    88: ('proxy', 'ARX2_PCA_RESMOM',
         '半参数条件因子模型→PCA 残差动量代理（同 ARX2_PCA_RESMOM），out t 0.94，未过'),
    89: ('proxy', 'ARX2_AR1MOM',
         '中国市场收益可预测性时变→动量×AR(1) 交互：out t −0.70、maxcorr 0.35，未过'),
    91: ('proxy', 'ARX2_REGIME_MOMREV',
         '因子层面 regime-switching→市场涨跌切换动量/反转：out t −0.24、换手 57×，未过'),
    93: ('method', '', '截面深度学习日频预测：DL 未复现；ML 代理未过'),
    94: ('method', '', '迁移排序（数据稀缺）：单市场 ETF 面板无跨市场迁移场景，未检验'),
    95: ('proxy', 'ARX2_LEADLAG_NET',
         'L2GMOM 学习金融网络→收益领先-滞后网络代理：out t 0.88、净 4.4%/年，未过'),
    96: ('method', '', 'MPTE 混合频率注意力因子模型：Transformer 未复现'),
    97: ('method', '', '深度组合优化（残差因子分布预测）：DL 未复现；PCA 潜因子代理未过'),
    99: ('method', '', '时变神经网络+在线早停：DL 未复现；滚动 IC/AR1 状态代理（ARX2_AR1MOM）未过'),
}


def best_of(idx):
    sigs = []
    st = R2[idx][1]
    if st:
        sigs = st.split(';')
    sub = S2.reindex(sigs).dropna(how='all')
    if len(sub) == 0:
        return None, np.nan, np.nan
    sub['abs'] = sub['t_out'].abs()
    b = sub.sort_values('abs', ascending=False).iloc[0]
    return b.name, float(b['t_out']), float(b['net_out'])


changed = []
for idx, (st, sig, note) in R2.items():
    i = M.index[M.idx == idx]
    assert len(i) == 1, idx
    i = i[0]
    old_status = M.at[i, 'status']
    M.at[i, 'status'] = st
    if sig:
        old_sig = str(M.at[i, 'signals']) if pd.notna(M.at[i, 'signals']) else ''
        parts = [] if old_sig in ('', 'nan') else old_sig.split(';')
        for s in sig.split(';'):
            if s not in parts:
                parts.append(s)
        M.at[i, 'signals'] = ';'.join(parts)
        bs, bt, bn = best_of(idx)
        if bs:
            M.at[i, 'best_signal'] = bs
            M.at[i, 'best_t_out'] = round(bt, 2)
            M.at[i, 'best_net_out'] = round(bn, 4)
    M.at[i, 'note'] = note
    changed.append((idx, old_status, st))

print('updated', len(changed), 'rows; total', len(M))
print(M.status.value_counts().to_string())
print(M[M.idx.isin(list(R2))][['idx', 'status', 'signals', 'best_signal', 'best_t_out']].to_string(index=False))
M.to_csv(f'{HERE}/arxiv_factor_map.csv', index=False)
print('saved arxiv_factor_map.csv')
