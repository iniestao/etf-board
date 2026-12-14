"""arXiv P80 候选因子（VR20−VR60, 120 日窗口）的准入级复核
- 统计全量 metrics（复用 sprint_lib.Ctx）
- 年度、五分位、参数邻域、相关性
- 输出 out_arxiv_vr_candidate.csv / out_arxiv_vr_yearly.csv / figures/arxiv_vr_candidate.png
"""
from __future__ import annotations
import sys
from pathlib import Path
import numpy as np, pandas as pd
from scipy.stats import spearmanr
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib import font_manager
font_manager.fontManager.addfont('/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc')

HERE = Path('/workspace/etf_board/factor_lab'); sys.path.insert(0, str(HERE))
import graph as G
from sprint_lib import Ctx
from evaluate import smooth, group_rank, mask_valid, layered
from admission import _deflated_t

plt.rcParams['font.sans-serif'] = ['Noto Sans CJK JP', 'DejaVu Sans']
plt.rcParams['axes.unicode_minus'] = False

ctx = Ctx(); P = ctx.P; C = P.close; R = C.pct_change(fill_method=None)

def vr(h1, h2, w):
    r1 = C / C.shift(h1) - 1; r2 = C / C.shift(h2) - 1
    v = R.rolling(w, min_periods=int(w * 0.7)).var()
    a = r1.rolling(w, min_periods=int(w * 0.7)).var() / (h1 * v)
    b = r2.rolling(w, min_periods=int(w * 0.7)).var() / (h2 * v)
    return (a - b).clip(-5, 5)

f = vr(20, 60, 120)
rec = ctx.eval('ARX_VR20_60_W120', f, 'arXiv-记忆', 'VR20 − VR60（120 日窗口）', 'P80')
fr = group_rank(mask_valid(smooth(f, 10), P), P.group, min_n=4)
ex, _ = ctx.series(f)
# 方向 = Ctx 的 sgn；用于可读的年度/分层
ex = ex * rec['sgn'] if rec['sgn'] < 0 else ex
m_in = (ex.index >= G.IS_WIN[0]) & (ex.index <= G.IS_WIN[1])
m_out = (ex.index >= G.OOS_WIN[0]) & (ex.index <= G.OOS_WIN[1])

# 单调性（正方向）
def mono(mask):
    lay = layered(fr[mask] * rec['sgn'] if rec['sgn'] < 0 else fr[mask], ctx.fwd[mask])
    lm = lay['layers'].mean()
    return lm, float(spearmanr(range(1, 6), lm.values).statistic), float(lm.iloc[-1] - lm.iloc[0])
lm_in, sp_in, d_in = mono(m_in); lm_out, sp_out, d_out = mono(m_out)

# 年度
yr = (ex.groupby(ex.index.year).mean() * 250 * 100).round(2)
Y = pd.DataFrame({'year': yr.index, 'net_ann_pct': yr.values})

# 邻域
nb = []
for h, w in [(5, 60), (20, 60), (20, 90), (20, 100), (20, 120), (20, 60), (10, 60), (20, 120)]:
    pass
for (h1, h2, w) in [(5, 20, 60), (20, 40, 120), (20, 60, 60), (20, 60, 90), (20, 60, 100),
                    (20, 60, 120), (20, 60, 60), (20, 120, 120), (10, 60, 120)]:
    r = ctx.eval(f'NB_{h1}_{h2}_{w}', vr(h1, h2, w), 'x', 'y')
    nb.append(dict(h1=h1, h2=h2, w=w, t_in=r['t_in'], t_out=r['t_out'],
                   net_in=r['net_in'], net_out=r['net_out'], maxcorr=r['maxcorr']))
NB = pd.DataFrame(nb).drop_duplicates(['h1', 'h2', 'w'])

row = dict(rec)
row.update(mono_spearman_in=round(sp_in, 2), mono_spearman_out=round(sp_out, 2),
           d5_d1_in=round(d_in, 5), d5_d1_out=round(d_out, 5),
           pval=float(1 - __import__('statistics').NormalDist().cdf(rec['t_out'])),
           deflated_threshold_39=round(_deflated_t(39), 2),
           deflated_threshold_500=round(_deflated_t(500), 2),
           pass_cost=bool(rec['be_out'] >= 10), pass_corr=bool(rec['maxcorr'] < 0.5),
           pass_mono=bool(sp_out >= 0.6 and d_out > 0))
pd.DataFrame([row]).to_csv(HERE / 'out_arxiv_vr_candidate.csv', index=False)
Y.to_csv(HERE / 'out_arxiv_vr_yearly.csv', index=False)
NB.to_csv(HERE / 'out_arxiv_vr_neighbors.csv', index=False)
print(pd.Series(row).to_string())

# ---- 图：累计净值（in/out 分开）+ 年度 + 五分位
fig, axes = plt.subplots(1, 3, figsize=(15, 4.2), dpi=140)
ax = axes[0]
for mask, lab, col in [(m_in, 'in 2020-2023', '#2b6cb0'), (m_out, 'out 2024-2026', '#c53030')]:
    x = ex[mask].fillna(0)
    ax.plot(x.index, (1 + x).cumprod(), label=lab, color=col)
ax.axhline(1, color='#999', lw=.8, ls='--'); ax.set_title('累计净值（日频等效超额）')
ax.legend(fontsize=8); ax.tick_params(labelsize=7)

ax = axes[1]
colors = ['#c53030' if y >= 2024 else '#2b6cb0' for y in Y.year]
ax.bar(Y.year.astype(str), Y.net_ann_pct, color=colors)
ax.axhline(0, color='#333', lw=.8); ax.set_title('年度净超额 %')
ax.tick_params(axis='x', rotation=60, labelsize=7); ax.tick_params(axis='y', labelsize=7)

ax = axes[2]
w = .38; xs = np.arange(1, 6)
ax.bar(xs - w / 2, lm_in.values * 100, w, label='in', color='#2b6cb0')
ax.bar(xs + w / 2, lm_out.values * 100, w, label='out', color='#c53030')
ax.set_xticks(xs); ax.set_xticklabels(['Q1', 'Q2', 'Q3', 'Q4', 'Q5'])
ax.set_title('五分位 5 日平均收益 %'); ax.legend(fontsize=8); ax.tick_params(labelsize=7)
plt.tight_layout()
fig.savefig(HERE / 'figures' / 'arxiv_vr_candidate.png', bbox_inches='tight')
print('saved figure')
