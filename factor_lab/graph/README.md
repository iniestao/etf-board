# 因子图与检索器：AlphaPROBE 四步落地

> 2026-12-14。来源：`/workspace/AlphaPROBE_论文研读与因子研究借鉴.md`（arXiv:2602.11917）。
> 全部离线、不接 LLM，可用现有 ETF 面板（`data/etf.db`）直接重跑。

## 跑的顺序

```bash
python3 graph.py       # 第 1 步：建图 → graph/factor_graph.jsonl
python3 retriever.py   # 第 2 步：贝叶斯检索 → out_retriever.csv
python3 admission.py   # 第 3 步：准入 → out_admission.csv（重算 100 因子单调性，约 25s）
python3 gate.py        # 第 4 步：状态门控 → out_gate.csv
python3 pilot.py       # 最小试点（不在四步内）→ out_pilot.csv / out_pilot_summary.csv
```

口径：`Q` = **out 期（2024-01 ~ 2026-11）扣双边 5bp 的多头净超额 t**，不是 IC/ICIR；
`in`（2020-2023）只用于选种（检索器/启发式），`out` 只用于事后检验。
日超额来自 `wf_ex.parquet`（5 日持有折算日、top20% 多头 − 全池）。

---

## 第 1 步：factor_graph（研究记忆）

**247 节点**：201 个因子（100 新 + 101 Alpha101）、19 个历史假设/失败方向、19 个根、5 个 gate、3 个 state。

| 边类型 | 数量 | 含义 |
|---|---|---|
| family | 182 | 因子 → 家族根 |
| window | 19 | 同模板换窗口（MOM20→MOM60→…→MOM250 等 17 族） |
| evidence | 19 | 历史结论/失败方向 → 数据根（PCF / 份额 / 折溢价 / 涨跌停…） |
| gate / state | 5 / 3 | 第 4 步生成 |

每个因子的 `metrics` 存两段 `{net_ann, t_net, t_gross, to, be_bp, mdd}` 与 IC 的 t。
失败方向不删：14 个 rejected（TRACK 噪声、1 日信号被成本否决、VOL20 IC 高但组合 −11.2%、
ETF 横截面 ENB 3.4、拥挤度、涨停聚合、波动率择时…），3 个 probation、2 个 pool。

`graph/summary.md` 是当前状态快照。

## 第 2 步：贝叶斯检索器

公式照论文，只改三处：`Q` 用净超额 t；新颖度用 `max|ρ|`（`out_corr` 因子值相关）而非平均相关；
语义 embedding 不做，结构相似用描述 bigram。`γ=0.05, ω=0.10`；`uses` 惩罚前两次不扣。

候选 184 个（有 wf 日序列）。Top 15（完整见 `out_retriever.csv`）：

| 排名 | 因子 | q_in | max\|ρ\| | score | 事后 t_out |
|---|---|---|---|---|---|
| 1 | ON_ID_CORR | 1.92 | 0.310 | 0.532 | −3.73 |
| 2 | CRASHP | 1.41 | 0.331 | 0.503 | −2.81 |
| 3 | LIQ_BETA | 0.29 | 0.261 | 0.500 | −2.13 |
| 4 | PE | 0.57 | 0.403 | 0.418 | 1.98 |
| 5 | IMPACT_ELAST | −0.54 | 0.373 | 0.385 | −3.67 |

**事后检验**：top15 的 out 净超额 t 中位 **−2.58**（全池 −1.64），均值 −1.61（全池 −1.57），
out t>1.5 的比例 13%（全池 8%）。
**按 in 期质量选种，在 out 期没有优势**——和第一轮「样本内筛不出样本外」是同一件事。
把 in 期 Q 放进先验不会凭空制造 alpha，它只解决「预算往哪投、别重复」。

## 第 3 步：准入（`out_admission.csv`）

- Q floor（t_net_out ≥ 1.5 且净 > 0）：15 个
- B 通道（max|ρ| < 0.5，去掉双胞胎）：只剩 **PE (0.403)、SHADOW (0.477)、RV_RATIO (0.411)、a028 (0.465)**
- 硬条件：
  - 盈亏平衡成本：15 个全部 > 10bp（2×5bp）
  - 五分位单调性：100 新因子 **42 过 / 58 挂**；PE 1.00 通过；SHADOW −0.9、RV_RATIO −0.7 挂
  - deflated t（N=500 次试验，阈值 3.05）：**0 通过**（最高 t 2.81）
  - BH-FDR（q=0.05，单侧）：**0 通过**
- 结果：**admitted 0 / watch 4 / rejected 197**。watch = PE、SHADOW、RV_RATIO、a028，
  均因 deflated t 不过留在观察；全部拒绝原因写进节点的 `admission.reasons`。

> 直说：以「试了几百个 + ETF 横截面 ENB≈3.4（t 本就要打折）」的标准，现在没有因子够格进实盘。

## 第 4 步：状态门控（`out_gate.csv`）

滚动 252 日分位、`shift(1)`，条件期 / 非条件期分开评估。

| gate | 规则 | in t (all/on/off) | out t (all/on/off) | 判定 |
|---|---|---|---|---|
| **GATE_MOM20_VOLLOW** | MOM20 × vol_q≤0.3 | 0.72 / **2.80** / −1.58 | 1.34 / **3.30** / **0.21** | **candidate** |
| GATE_MOM20_VOLHIGH | MOM20 × vol_q≥0.7 | 0.72 / −0.64 / 1.20 | 1.34 / −0.54 / 2.67 | rejected（对照成立） |
| GATE_REV10_MOMHIGH | REV10 × mom_q≥0.7 | −0.85 / −0.63 / −0.64 | −1.72 / −3.41 / 0.06 | rejected |
| GATE_PE_TRENDLOW | PE × trend_q≤0.5 | 2.86 / **4.98** / −1.79 | 3.68 / **1.38** / 3.72 | rejected（样本内外反转） |
| GATE_PE_VOLHIGH | PE × vol_q≥0.7 | 2.86 / 3.70 / 1.33 | 3.68 / 3.94 / 1.50 | rejected（差 0.26 未达 +0.5 门槛） |

唯一活着的是**低波动下的动量**：OOS t 从 1.34 提到 3.30，关闭状态只有 0.21；高波动对照 on=−0.54，
方向一致。PE × trend 在 in 期 4.98、out 只剩 1.38——**in 期好不代表 out 好**又出现一次。

## 最小试点：三策略同预算（`out_pilot.csv`）

固定生成器（4 种规则变异：`gate_vol_low` / `gate_vol_high` / `zscore60` / `smooth5`），
25 种子 × 4 = **100 候选/策略**；评估全在 OOS。

| 策略 | 通过 | 通过率 | t 中位 | maxcorr 中位 | 重复率(maxcorr>0.8) | 通过且 maxcorr<0.5 |
|---|---|---|---|---|---|---|
| bayes（检索器） | 14 | 14% | −0.36 | **0.674** | **29%** | 5 |
| heuristic（in t 排序） | 9 | 9% | −0.36 | 0.844 | 57% | 4 |
| random | 14 | 14% | −0.22 | 0.783 | 48% | 4 |

变异类型：gate_vol_low 14/75 通过，zscore60 13/75，smooth5 7/75，gate_vol_high 3/75
（低波动门控 18.7% 通过，与第 4 步互相印证）。

> 生成器说明：`factors.py` 的窗口都写死在函数里，换窗口需要先把 100 个因子参数化，
> 本轮没做——4 种变异都是不改原函数、用面板值直接算的（两种 gate、时序 z-score、5 日平滑）。

**结论（按备忘录事先定的成功标准）**：

1. 「同样预算产生更多 OOS 通过且 maxcorr<0.5」是 5 vs 4 vs 4——差 1 个，在噪声内，
   **不算通过**。按约定，检索器「提升通过率」的价值未证实，不接 LLM、不扩规模。
2. 检索器唯一可复现的作用是**省重复**：重复率 48–57% → 29%，maxcorr 中位 0.84 → 0.67。
3. 启发式（in 期 t 排序）反而最差（9%）——in→out 衰减才是这个池子的主要矛盾，
   检索器解决不了；先用它当「防挖到同一个东西」的记账本即可。
4. 下一步（若继续）：拿新数据（份额、折溢价、基差）做叶子节点补进图；图作为
   每轮研究前必查的门禁（新假设先看 maxcorr 与 FAIL_* 节点）。
