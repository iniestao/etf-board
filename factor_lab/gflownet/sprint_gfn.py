"""第二十轮 · 借 GFlowNet 的「低相关因子挖掘」：相关性惩罚下的表达式搜索
==========================================================================
来源：Top44 #33 国金《Alpha 掘金之二十二：基于 GFlowNet 的低相关性量价因子挖掘》。
不做复现，直接借它的三个可迁移零件，落到我们自己的量价库里：

  1. 因子表达式空间（DSL，只用 close / volume / amount 日线）
     - 6 个基础序列：r1（日收益）、ar1（|r1|）、la（ln 成交额）、lv（ln 成交量）、
       r5（5 日收益）、r20（20 日收益）
     - 6 个时序算子：mean / std / max / min / rank / delta × 4 个窗口 {5,10,20,60}
     - 单层 144 + 嵌套 op2(op1(b,w1),w2) 1728 + 二元 corr/ratio 120 = 1992 个表达式
  2. 奖励 = |t_IC| − 6·max(0, 与因子池的最大 rank 相关 − 0.35)
     因子池 = 10 个已确认的量价因子（ILLIQ20 / logAMT20 / AMT_SURGE / MAX20 / STD20 /
     LIMIT20 / MOM20 / REV5 / SKEW60 / AMT_TREND）。「相关性惩罚」是 #33 的核心。
  3. 生成方式：GFlowNet（Trajectory Balance，树状 DAG 上退化为 P(x) ∝ R(x)）
     —— 按 reward 比例采样出「一批」低相关候选，而不是只取 argmax。

流程（搜索只在 in 段子样本上做，out 只做最终检验）：
  A. 子样本 500 只 × 2019-06..2023-12，枚举 1992 个表达式的 |t_IC| 与 maxcorr → reward
  B. 训练 GFlowNet（7 个 token 的自回归生成：lvl/op1/b1/w1/op2/b2/w2）→ 采样分布
  C. 全样本 in/out 验证 GFlowNet 采样 top 候选（对照：无惩罚 |t| top）
  D. 组合层面：候选加入 +ILLIQ20 月频 top10% 后的 IR / 净收益（#33 说的「用组合 IR 评价」）

输出：out_gfn_space.csv / out_gfn_sampled.csv / out_gfn_full.csv / out_gfn_combo.csv
"""
from __future__ import annotations

import os
import sqlite3
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
import torch
import torch.nn as nn

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.chdir(Path(__file__).resolve().parent.parent)
import sprint_hold_stk as H

COST, ANN, TOPQ, Hd = 0.0015, 244.0, 0.1, 20
BASES = ['r1', 'ar1', 'la', 'lv', 'r5', 'r20']
OPS1 = ['mean', 'std', 'max', 'min', 'rank', 'delta']
WINS = [5, 10, 20, 60]
W2_BIN = [10, 20, 60]
TOKS = [3, 6, 6, 4, 4, 7, 4]     # lvl, op1, b1, w1, op2, b2, w2
NEG = -1e9
t0 = time.time()


# ------------------------------------------------------------------ data
def load_all():
    con = sqlite3.connect('stocks.db')
    d = pd.read_sql(
        "select code,date,close,close_adj,volume from daily where date>='2019-06-01'", con)
    con.close()
    d['date'] = pd.to_datetime(d['date'])
    dates = pd.DatetimeIndex(sorted(d['date'].unique()))
    codes = pd.Index(sorted(d['code'].unique()))
    di = dates.get_indexer(d['date'])
    ci = codes.get_indexer(d['code'])

    def mat(col):
        m = np.full((len(dates), len(codes)), np.nan, dtype=np.float32)
        m[di, ci] = d[col].to_numpy(dtype=np.float32)
        return m

    raw = mat('close'); ca = mat('close_adj'); vol = mat('volume')
    del d
    amount = pd.DataFrame(raw * vol).ffill().fillna(0).to_numpy(np.float32)
    ret = np.full_like(ca, np.nan)
    ret[1:] = ca[1:] / ca[:-1] - 1
    ret = np.where(np.isfinite(ret) & (np.abs(ret) < 0.6), ret, 0.0).astype(np.float32)
    la = np.log(np.where(amount > 0, amount, np.nan)).astype(np.float32)
    la = pd.DataFrame(la).ffill().fillna(0).to_numpy(np.float32)
    lv = np.log(np.where(vol > 0, vol, np.nan)).astype(np.float32)
    lv = pd.DataFrame(lv).ffill().fillna(0).to_numpy(np.float32)
    print(f'load {ca.shape} {dates[0].date()}~{dates[-1].date()} [{time.time()-t0:.0f}s]', flush=True)
    return dates, codes, raw, ca, vol, amount, ret, la, lv


def build_bases(ca, ret, la, lv):
    r5 = np.full_like(ret, np.nan); r5[5:] = ca[5:] / ca[:-5] - 1
    r20 = np.full_like(ret, np.nan); r20[20:] = ca[20:] / ca[:-20] - 1
    return dict(r1=ret, ar1=np.abs(ret), la=la, lv=lv,
                r5=np.nan_to_num(r5), r20=np.nan_to_num(r20))


# ------------------------------------------------------------------ ops（NaN 安全）
def rmean(x, w):
    x = np.nan_to_num(x, nan=0.0)
    cs = np.vstack([np.zeros((1, x.shape[1]), np.float64), np.cumsum(x, 0, dtype=np.float64)])
    out = np.full(x.shape, np.nan, np.float32)
    out[w - 1:] = ((cs[w:] - cs[:-w]) / w).astype(np.float32)
    return out


def rstd(x, w):
    x = np.nan_to_num(x, nan=0.0)
    m = rmean(x, w).astype(np.float64)
    m2 = rmean(x.astype(np.float64) ** 2, w)
    return np.sqrt(np.maximum(m2 - m ** 2, 0)).astype(np.float32)


def rmax(x, w):
    x = np.nan_to_num(x, nan=0.0)
    sw = np.lib.stride_tricks.sliding_window_view(x, w, axis=0)
    out = np.full(x.shape, np.nan, np.float32)
    out[w - 1:] = sw.max(-1)
    return out


def rmin(x, w):
    x = np.nan_to_num(x, nan=0.0)
    sw = np.lib.stride_tricks.sliding_window_view(x, w, axis=0)
    out = np.full(x.shape, np.nan, np.float32)
    out[w - 1:] = sw.min(-1)
    return out


def rrank(x, w):
    x = np.nan_to_num(x, nan=0.0)
    sw = np.lib.stride_tricks.sliding_window_view(x, w, axis=0)
    out = np.full(x.shape, np.nan, np.float32)
    out[w - 1:] = (sw < sw[..., -1:]).sum(-1) / (w - 1)
    return out


def delta(x, w):
    out = np.full(x.shape, np.nan, np.float32)
    out[w:] = x[w:] - x[:-w]
    return out


OPS = dict(mean=rmean, std=rstd, max=rmax, min=rmin, rank=rrank, delta=delta)


def rcorr(x, y, w):
    mx, my = rmean(x, w), rmean(y, w)
    sx, sy = rstd(x, w), rstd(y, w)
    cov = rmean(np.nan_to_num(x) * np.nan_to_num(y), w) - mx * my
    return (cov / (sx * sy + 1e-12)).astype(np.float32)


def expr_from_key(key, B):
    lvl, oi, bi, wi, o2, b2, w2 = key
    if lvl == 0:
        return OPS[OPS1[oi]](B[BASES[bi]], WINS[wi])
    if lvl == 1:
        inner = OPS[OPS1[oi]](B[BASES[bi]], WINS[wi])
        return OPS[['mean', 'std', 'delta'][o2 - 1]](inner, WINS[w2])
    b1 = B[BASES[bi]]
    b2v = B[BASES[b2 - 1]]
    w = WINS[wi]
    if o2 == 0:
        return rcorr(b1, b2v, w)
    return (rmean(b1, w) - rmean(b2v, w)).astype(np.float32)


def enumerate_space():
    keys, names = [], []
    for oi in range(6):
        for bi in range(6):
            for wi in range(4):
                keys.append((0, oi, bi, wi, 0, 0, 0))
                names.append(f'{OPS1[oi]}({BASES[bi]},{WINS[wi]})')
    for oi in range(6):
        for bi in range(6):
            for wi in range(4):
                for o2 in (1, 2, 3):
                    for w2 in range(4):
                        keys.append((1, oi, bi, wi, o2, 0, w2))
                        names.append(f'{["mean","std","delta"][o2-1]}({OPS1[oi]}({BASES[bi]},{WINS[wi]}),{WINS[w2]})')
    for bi in range(6):
        for bj in range(bi + 1, 6):
            for wi in (1, 2, 3):
                keys.append((2, 0, bi, wi, 0, bj + 1, 0))
                names.append(f'corr({BASES[bi]},{BASES[bj]},{WINS[wi]})')
                keys.append((2, 0, bi, wi, 1, bj + 1, 0))
                names.append(f'ratio(mean({BASES[bi]},{WINS[wi]}),mean({BASES[bj]},{WINS[wi]}))')
    return keys, names


# ------------------------------------------------------------------ eval on subsample
def _ranks(a):
    mask = np.isfinite(a)
    x = np.where(mask, a, np.inf)
    order = np.argsort(x, axis=1)
    ranks = np.empty_like(order)
    np.put_along_axis(ranks, order, np.arange(a.shape[1])[None, :], axis=1)
    cnt = mask.sum(1, keepdims=True)
    r = (ranks + 0.5) / np.maximum(cnt, 1)
    return np.where(mask, r, np.nan)


def _z(r):
    mu = np.nanmean(r, 1, keepdims=True)
    sd = np.nanstd(r, 1, keepdims=True)
    return (r - mu) / (sd + 1e-12)


class Evaluator:
    def __init__(self, widx, gidx, F, pool_z):
        self.widx = widx
        self.gidx = gidx                  # Tw 级索引（widx 的子集）
        self.FZ = _z(_ranks(F))
        self.PZ = np.nan_to_num(pool_z)

    def __call__(self, x):
        r = _z(_ranks(x[self.widx][self.gidx]))
        ic_i = np.nanmean(r * self.FZ, axis=1)
        ic = float(np.nanmean(ic_i))
        t = float(ic / (np.nanstd(ic_i) + 1e-12) * np.sqrt(len(ic_i)))
        zz = np.nan_to_num(r)
        C = (self.PZ * zz[None]).mean(axis=(1, 2))
        return ic, t, float(np.max(np.abs(C)))


def main():
    dates, codes, raw, ca, vol, amount, ret, la, lv = load_all()
    B_full = build_bases(ca, ret, la, lv)

    # ---- 全样本的 valid / fwd / grid ----
    fwd = np.full_like(ca, np.nan)
    fwd[:-21] = ca[21:] / ca[1:-20] - 1
    thr = np.where(codes.str[:2].isin(['30', '68']), 0.195, 0.095).astype(np.float32)
    valid_d = (np.isfinite(ca) & (raw >= 2) & (amount >= 1e7) & (np.abs(ret) < thr[None, :])
               & (amount > 5e6))
    start_i = int(dates.searchsorted(pd.Timestamp('2019-06-01')))
    widx = np.arange(start_i, len(dates), 5)
    dates_w = dates[widx]
    Tw = len(widx)
    valid_w = valid_d[widx]
    fwd_w = fwd[widx]
    grid = np.arange(0, Tw, 4)
    seg = {'in': (np.asarray(dates_w >= np.datetime64('2020-01-01'))
                  & np.asarray(dates_w <= np.datetime64('2023-12-31'))),
           'out': np.asarray(dates_w >= np.datetime64('2024-01-01'))}

    # ---------- A. 全样本 in 段枚举（搜索只用 in：2020-01..2023-12） ----------
    ill_f = (np.abs(ret) / np.where(amount > 0, amount, np.nan) * 1e8).astype(np.float32)
    lam20 = np.log(pd.DataFrame(amount).rolling(20, min_periods=15).mean().to_numpy(np.float32) + 1)
    pool_full = {
        'ILLIQ20': rmean(ill_f, 20),
        'logAMT20': lam20,
        'AMT_SURGE': np.log((rmean(amount, 5) + 1) / (rmean(amount, 60) + 1)),
        'MAX20': rmax(ret, 20),
        'STD20': rstd(ret, 20),
        'MOM20': B_full['r20'],
        'REV5': -B_full['r5'],
        'AMT_TREND': delta(la, 20),
    }
    pool_names = list(pool_full)
    pool_z = np.stack([_z(_ranks(pool_full[k][widx])) for k in pool_names])
    G = grid[seg['in'][grid]]
    ev = Evaluator(widx, G, fwd_w[G], pool_z[:, G])
    print(f'pool+eval ready, in-grid {len(G)} pts [{time.time()-t0:.0f}s]', flush=True)

    keys, names = enumerate_space()
    print('space', len(keys), flush=True)
    rows = []

    def _add(k, nm, x):
        ic, t, mc = ev(x)
        if np.isfinite(t):
            rows.append(dict(key=k, name=nm, ic=round(ic, 4), t=round(t, 2), maxcorr=round(mc, 2)))

    for oi in range(6):
        for bi in range(6):
            for wi in range(4):
                x = OPS[OPS1[oi]](B_full[BASES[bi]], WINS[wi])
                _add((0, oi, bi, wi, 0, 0, 0), f'{OPS1[oi]}({BASES[bi]},{WINS[wi]})', x)
                for o2 in (1, 2, 3):
                    for w2 in range(4):
                        y = OPS[['mean', 'std', 'delta'][o2 - 1]](x, WINS[w2])
                        _add((1, oi, bi, wi, o2, 0, w2),
                             f'{["mean","std","delta"][o2-1]}({OPS1[oi]}({BASES[bi]},{WINS[wi]}),{WINS[w2]})', y)
                del x
            if oi in (1, 3, 5) and bi == 5:
                print(' eval', len(rows), round(time.time() - t0), flush=True)

    for bi in range(6):
        for bj in range(bi + 1, 6):
            for wi in (1, 2, 3):
                w = WINS[wi]
                _add((2, 0, bi, wi, 0, bj + 1, 0), f'corr({BASES[bi]},{BASES[bj]},{w})',
                     rcorr(B_full[BASES[bi]], B_full[BASES[bj]], w))
                _add((2, 0, bi, wi, 1, bj + 1, 0),
                     f'ratio(mean({BASES[bi]},{w}),mean({BASES[bj]},{w}))',
                     (rmean(B_full[BASES[bi]], w) - rmean(B_full[BASES[bj]], w)).astype(np.float32))

    df = pd.DataFrame(rows)
    df['pen'] = np.maximum(df['maxcorr'] - 0.35, 0)
    df['score'] = df['t'].abs() - 6 * df['pen']
    df.to_csv('out_gfn_space.csv', index=False)
    print(f'\n枚举完成 {len(df)} 个，用时 {time.time()-t0:.0f}s', flush=True)

    # ---------- B. reward + GFlowNet ----------
    r = np.maximum(df['score'].to_numpy(np.float64), 0.0)
    logR = np.log(r ** 2 + 0.01).astype(np.float32)      # R = (score+0.1)^2
    key2i = {k: i for i, k in enumerate(df['key'])}

    # prefix 允许集
    allowed = {}
    for k in df['key']:
        for t in range(7):
            allowed.setdefault(k[:t], set()).add(k[t])

    torch.manual_seed(0)
    np.random.seed(0)

    class GFN(nn.Module):
        def __init__(self, emb=8, hid=64):
            super().__init__()
            self.offs = np.cumsum([0] + TOKS[:-1]).tolist()
            self.emb = nn.Embedding(sum(TOKS), emb)
            self.heads = nn.ModuleList([
                nn.Sequential(nn.Linear(emb, hid), nn.ReLU(), nn.Linear(hid, s)) for s in TOKS])

        def logits(self, t, prefix):
            B = prefix.shape[0]
            if t == 0:
                h = self.emb(torch.zeros(B, dtype=torch.long))
            else:
                ids = prefix[:, :t] + torch.tensor(self.offs[:t])
                h = self.emb(ids).mean(1)
            return self.heads[t](h)

    net = GFN()
    logZ = nn.Parameter(torch.tensor(0.0))
    opt = torch.optim.Adam([{'params': list(net.parameters()), 'lr': 3e-3},
                            {'params': [logZ], 'lr': 5e-2}])
    BATCH, STEPS = 128, 2000
    losses = []
    hist = []
    for step in range(STEPS):
        B = BATCH
        prefix = torch.zeros((B, 0), dtype=torch.long)
        logp = torch.zeros(B)
        prefixes = [() for _ in range(B)]
        for t in range(7):
            lg = net.logits(t, prefix)
            mask = torch.full_like(lg, NEG)
            for i in range(B):
                al = allowed[prefixes[i]]
                mask[i, sorted(al)] = 0.0
            lp = torch.log_softmax(lg + mask, -1)
            act = torch.multinomial(lp.exp(), 1).squeeze(1)
            logp = logp + lp.gather(1, act[:, None]).squeeze(1)
            prefix = torch.cat([prefix, act[:, None]], 1)
            prefixes = [prefixes[i] + (int(act[i]),) for i in range(B)]
        idx = torch.tensor([key2i[p] for p in prefixes])
        lr_ = torch.from_numpy(logR[idx.numpy()])
        loss = ((logZ + logp - lr_) ** 2).mean()
        opt.zero_grad(); loss.backward(); opt.step()
        losses.append(float(loss))
        if step % 50 == 0:
            hist.append(dict(step=step, loss=float(loss), logZ=float(logZ)))
        if step % 300 == 0:
            print(f'  gfn step {step} loss {float(loss):.3f} logZ {float(logZ):.2f}', flush=True)

    # 训练后：全空间 logP_F 与 reward 的对照
    with torch.no_grad():
        lp_all = torch.zeros(len(df))
        prefix = torch.zeros((len(df), 0), dtype=torch.long)
        for t in range(7):
            lg = net.logits(t, prefix)
            mask = torch.full_like(lg, NEG)
            for i, k in enumerate(df['key']):
                mask[i, list(allowed[k[:t]])] = 0.0
            lp = torch.log_softmax(lg + mask, -1)
            act = torch.tensor([k[t] for k in df['key']])
            lp_all += lp.gather(1, act[:, None]).squeeze(1)
            prefix = torch.cat([prefix, act[:, None]], 1)
        pf = torch.softmax(lp_all, 0).numpy()

    pd.DataFrame(hist).to_csv('out_gfn_train.csv', index=False)
    df['logR'] = logR
    df['P_F'] = pf
    df = df.sort_values('P_F', ascending=False).reset_index(drop=True)
    df.to_csv('out_gfn_sampled.csv', index=False)
    from scipy.stats import spearmanr
    rho = spearmanr(np.log(df['P_F'] + 1e-12), df['logR']).correlation
    print(f'\nGFN 保真度：Corr(logP_F, logR) = {rho:.3f}  loss {losses[0]:.2f}→{np.mean(losses[-50:]):.3f}',
          flush=True)
    print('\n=== GFlowNet 采样 top 15 ===')
    print(df.head(15)[['name', 'ic', 't', 'maxcorr', 'score', 'P_F']].to_string(index=False))
    print('\n=== 对照：无惩罚 |t| top 15 ===')
    print(df.sort_values('t', key=lambda s: s.abs(), ascending=False).head(15)[
        ['name', 'ic', 't', 'maxcorr', 'score']].to_string(index=False))

    # ---------- C. 全样本 in/out 验证 ----------
    cand = df.head(15)['name'].tolist()
    # 补：无惩罚 top 里如果有不在候选中，加 2 个作对照
    alt = df.sort_values('t', key=lambda s: s.abs(), ascending=False).head(5)['name'].tolist()
    cand_all = list(dict.fromkeys(cand + alt))

    rows = []
    for nm in cand_all:
        i = df.index[df['name'] == nm][0]
        k = df.loc[i, 'key']
        x = expr_from_key(k, B_full)
        for s in ['in', 'out']:
            mm = seg[s][grid]
            rec = H.eval_grid(x[widx][grid][mm], dates_w[grid][mm], valid_w[grid][mm],
                              fwd_w[grid][mm], Hd, codes, name=nm, topq=TOPQ, cost=COST)
            rows.append(dict(name=nm, seg=s, gfn_top=nm in cand,
                             **{kk: rec[kk] for kk in ['n', 'ic', 't_ic', 'ann', 't', 'to', 'net']}))
    dfv = pd.DataFrame(rows)
    dfv.to_csv('out_gfn_full.csv', index=False)
    print('\n=== 全样本 in/out 验证 ===')
    print(dfv.pivot(index='name', columns='seg', values=['ic', 't_ic', 'ann', 't', 'net']).round(3).to_string())

    # ---------- D. 组合：GFlowNet 候选 加入 +ILLIQ20 ----------
    ill_w = pool_full['ILLIQ20'][widx]

    def rk(s, v):
        return pd.DataFrame(s).where(v).rank(axis=1, pct=True).to_numpy(np.float32)

    r_ill = rk(ill_w, valid_w)
    # 取 GFlowNet 采样概率 top3（搜索在 in 段完成，不看 out）
    top3 = df.head(3)['name'].tolist()
    cand_scores = {}
    for nm in top3:
        k = df.loc[df['name'] == nm, 'key'].iloc[0]
        x = expr_from_key(k, B_full)
        sgn = -1.0 if df.loc[df['name'] == nm, 'ic'].iloc[0] < 0 else 1.0
        cand_scores[nm] = sgn * rk(x[widx], valid_w)

    combos = [('ILLIQ20', r_ill)]
    for nm in top3:
        combos.append((f'ILLIQ20+{nm[:22]}',
                       np.nanmean(np.stack([r_ill, cand_scores[nm]]), axis=0)))
    if len(top3) >= 3:
        combos.append(('ILLIQ20+3个GFN等权',
                       np.nanmean(np.stack([r_ill] + [cand_scores[n] for n in top3]), axis=0)))

    rows = []
    for nm, sc in combos:
        for s in ['in', 'out']:
            mm = seg[s][grid]
            rec = H.eval_grid(sc[grid][mm], dates_w[grid][mm], valid_w[grid][mm],
                              fwd_w[grid][mm], Hd, codes, name=nm, topq=TOPQ, cost=COST)
            rows.append(dict(combo=nm, seg=s, **{kk: rec[kk] for kk in
                                                  ['n', 'ic', 't_ic', 'ann', 't', 'to', 'net']}))
    dfc = pd.DataFrame(rows)
    dfc.to_csv('out_gfn_combo.csv', index=False)
    print('\n=== 组合（ILLIQ20 + GFN 候选，等权）===')
    print(dfc.to_string(index=False))

    # ---------- E. 小权重插值（把新因子当插值而非主因子） ----------
    cands = ['corr(ar1,r5,60)', 'corr(ar1,r20,60)', 'delta(std(la,20),60)', 'delta(max(la,60),60)']
    rows = []
    for nm in cands:
        k = df.loc[df['name'] == nm, 'key'].iloc[0]
        x = expr_from_key(k, B_full)[widx]
        sgn = -1.0 if df.loc[df['name'] == nm, 'ic'].iloc[0] < 0 else 1.0
        rc = sgn * rk(x, valid_w)
        for a in (0.2, 0.3, 0.5):
            sc = (1 - a) * r_ill + a * rc
            for s in ['in', 'out']:
                mm = seg[s][grid]
                rec = H.eval_grid(sc[grid][mm], dates_w[grid][mm], valid_w[grid][mm],
                                  fwd_w[grid][mm], Hd, codes, name=nm, topq=TOPQ, cost=COST)
                rows.append(dict(combo=f'{nm}|a={a}', seg=s,
                                 **{kk: rec[kk] for kk in ['ic', 't_ic', 'ann', 't', 'to', 'net']}))
        # 筛选法：ILLIQ20 top20% 里选候选前一半
        for s in ['in', 'out']:
            mm = seg[s][grid]
            exs = []
            for gi in grid[mm]:
                ok = valid_w[gi] & np.isfinite(ill_w[gi]) & np.isfinite(x[gi])
                if ok.sum() < 200:
                    continue
                q20 = np.quantile(r_ill[gi][ok], 0.8)
                pool = ok & (r_ill[gi] >= q20)
                if pool.sum() < 50:
                    continue
                sel = pool & (rc[gi] >= np.median(rc[gi][pool]))
                exs.append((np.nanmean(fwd_w[gi][sel]) - np.nanmean(fwd_w[gi][ok])) / Hd)
            exs = np.array(exs)
            exs = exs[np.isfinite(exs)]
            rows.append(dict(combo=f'{nm}|filt50', seg=s, ic=np.nan, t_ic=np.nan,
                             ann=round(float(exs.mean() * ANN), 4),
                             t=round(float(exs.mean() / exs.std() * np.sqrt(len(exs))), 2),
                             to=np.nan, net=np.nan))
    dfe = pd.DataFrame(rows)
    dfe.to_csv('out_gfn_combo2.csv', index=False)
    print('\n=== 小权重插值 / 筛选法 ===')
    print(dfe[dfe.seg == 'out'].sort_values('net', ascending=False).to_string(index=False))
    print(f'\ndone {time.time()-t0:.0f}s')


if __name__ == '__main__':
    main()
