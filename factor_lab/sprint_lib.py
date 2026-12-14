"""
Sprint 公共评估库（第十一轮：连续挖因子）
==========================================
统一一把尺子：与 wf.py 完全相同的口径
  - 5 日开盘到开盘远期收益（forward_return）
  - EMA10 平滑 → mask_valid（成交额>5e6 且 tradable）→ 组内 rank（min_n=4）
  - 多头 top20% 超额 /5 得日频等效超额
  - block_stats 计算 in(2020-2023) / out(2024-2026) 的净超额、t、换手、盈亏平衡
  - 方向只在 in 期选（t_gross 符号），out 期用同一方向检验
  - maxcorr 对 184 个量价因子 + 正交叶子的 in 期日超额序列算最大 |corr|

输出统一 append 到 sprint_ledger.csv，便于最后排序、写图、写 README。
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

import graph as G
from evaluate import (forward_return, smooth, group_rank, mask_valid, ic_series,
                      ic_stats, turnover)

HERE = Path('/workspace/etf_board/factor_lab')
HL = 10
TOPPCT = 0.20


class Ctx:
    def __init__(self):
        from panel import load_universe
        self.P = load_universe()
        self.fwd = forward_return(self.P)
        self.exist = pd.read_parquet(HERE / 'wf_ex.parquet')
        op = HERE / 'orth_ex.parquet'
        if op.exists():
            o = pd.read_parquet(op)
            cols = [c for c in o.columns if c not in self.exist.columns]
            self.exist = pd.concat([self.exist, o[cols]], axis=1)
        self.is_mask = (self.exist.index >= G.IS_WIN[0]) & (self.exist.index <= G.IS_WIN[1])
        self._exist_is = self.exist.loc[self.is_mask]
        self.ledger_path = HERE / 'sprint_ledger.csv'

    # ------------------------------------------------------------------
    def series(self, f: pd.DataFrame) -> pd.DataFrame:
        """+方向 的 top20 超额日序列 与 rank 矩阵。"""
        P = self.P
        fr = group_rank(mask_valid(smooth(f, HL), P), P.group, min_n=4)
        sel = fr >= (1 - TOPPCT)
        long_r = self.fwd.where(sel).mean(axis=1)
        all_r = self.fwd.where(fr.notna()).mean(axis=1)
        ex = (long_r - all_r) / 5.0
        return ex, fr

    def eval(self, name: str, f: pd.DataFrame, family: str, desc: str,
             note: str = '', extra: dict | None = None) -> dict:
        P = self.P
        if isinstance(f, np.ndarray):
            f = pd.DataFrame(f, index=P.close.index, columns=P.close.columns)
        f = f.reindex(index=P.close.index, columns=P.close.columns).astype(np.float32)
        ex, fr = self.series(f)
        # 方向：只用 in 期决定；翻向必须重算 top20% 组合（多头超额不对称，不能直接取负）
        m_in = (ex.index >= G.IS_WIN[0]) & (ex.index <= G.IS_WIN[1])
        m_out = (ex.index >= G.OOS_WIN[0]) & (ex.index <= G.OOS_WIN[1])
        sgn = 1.0 if ex[m_in].mean() >= 0 else -1.0
        if sgn < 0:
            ex, fr = self.series(-f)
        ic = ic_series(fr, self.fwd)
        st_in = ic_stats(ic[m_in])
        st_out = ic_stats(ic[m_out])
        to_in = turnover(fr[m_in])
        to_out = turnover(fr[m_out])
        b_in = G.block_stats(ex[m_in], to_in)
        b_out = G.block_stats(ex[m_out], to_out)
        # maxcorr vs 已有因子（in 期）
        x = ex[m_in]
        e = self._exist_is
        common = x.index.intersection(e.index)
        if len(common) >= 100:
            xa = x.reindex(common).to_numpy()
            ea = e.reindex(common).to_numpy()
            ok = np.isfinite(xa)
            if ok.sum() >= 100:
                cor = []
                for j in range(ea.shape[1]):
                    y = ea[:, j]
                    good = ok & np.isfinite(y)
                    if good.sum() >= 100 and xa[good].std() > 0 and y[good].std() > 0:
                        cor.append((abs(np.corrcoef(xa[good], y[good])[0, 1]), e.columns[j]))
                if cor:
                    cor.sort(reverse=True)
                    maxcorr, topname = round(float(cor[0][0]), 3), cor[0][1]
                else:
                    maxcorr, topname = np.nan, ''
            else:
                maxcorr, topname = np.nan, ''
        else:
            maxcorr, topname = np.nan, ''
        cov = float(f.notna().mean().mean())
        rec = dict(
            id=name, family=family, desc=desc, note=note, sgn=int(sgn),
            cov=round(cov, 3),
            ic_in=round(st_in['ic'], 4), t_ic_in=round(st_in['t'], 2),
            t_in=round(b_in.get('t_net', np.nan), 2),
            net_in=round(b_in.get('net_ann', np.nan), 4),
            to_in=round(float(to_in), 1), be_in=b_in.get('be_bp'),
            ic_out=round(st_out['ic'], 4), t_ic_out=round(st_out['t'], 2),
            t_out=round(b_out.get('t_net', np.nan), 2),
            net_out=round(b_out.get('net_ann', np.nan), 4),
            to_out=round(float(to_out), 1), be_out=b_out.get('be_bp'),
            maxcorr=maxcorr, top_corr=topname,
            n_in=b_in.get('n'), n_out=b_out.get('n'),
        )
        if extra:
            rec.update(extra)
        return rec

    def commit(self, rows: list[dict], tag: str) -> pd.DataFrame:
        D = pd.DataFrame(rows)
        out = HERE / f'out_sprint_{tag}.csv'
        D.to_csv(out, index=False)
        if self.ledger_path.exists():
            old = pd.read_csv(self.ledger_path)
            old = old[~old.id.isin(D.id)]
            D2 = pd.concat([old, D], ignore_index=True)
        else:
            D2 = D
        D2.to_csv(self.ledger_path, index=False)
        return D



    # ------------------------------------------------------------------ 已排序因子（组合）评估
    def eval_rank(self, name: str, R: pd.DataFrame, family: str, desc: str,
                  note: str = '') -> dict:
        """R 已是组内 0..1 的 rank（越大越好），直接按 top20% 评估。"""
        P = self.P
        R = R.reindex(index=P.close.index, columns=P.close.columns).astype(np.float32)
        sel = R >= (1 - TOPPCT)
        ex = (self.fwd.where(sel).mean(axis=1) - self.fwd.where(R.notna()).mean(axis=1)) / 5.0
        m_in = (ex.index >= G.IS_WIN[0]) & (ex.index <= G.IS_WIN[1])
        m_out = (ex.index >= G.OOS_WIN[0]) & (ex.index <= G.OOS_WIN[1])
        to_in, to_out = turnover(R[m_in]), turnover(R[m_out])
        b_in, b_out = G.block_stats(ex[m_in], to_in), G.block_stats(ex[m_out], to_out)
        from evaluate import ic_series, ic_stats
        ic = ic_series(R, self.fwd)
        s_in, s_out = ic_stats(ic[m_in]), ic_stats(ic[m_out])
        x = ex[m_in]; e = self._exist_is
        common = x.index.intersection(e.index)
        mc, tn = np.nan, ''
        if len(common) >= 100:
            xa = x.reindex(common).to_numpy(); ea = e.reindex(common).to_numpy(); ok = np.isfinite(xa)
            cor = []
            for j in range(ea.shape[1]):
                y = ea[:, j]; good = ok & np.isfinite(y)
                if good.sum() >= 100 and xa[good].std() > 0 and y[good].std() > 0:
                    cor.append((abs(np.corrcoef(xa[good], y[good])[0, 1]), e.columns[j]))
            if cor:
                cor.sort(reverse=True); mc, tn = round(float(cor[0][0]), 3), cor[0][1]
        return dict(id=name, family=family, desc=desc, note=note, sgn=1, cov=float(R.notna().mean().mean()),
                    ic_in=round(s_in['ic'], 4), t_ic_in=round(s_in['t'], 2),
                    t_in=round(b_in.get('t_net', np.nan), 2), net_in=round(b_in.get('net_ann', np.nan), 4),
                    to_in=round(float(to_in), 1), be_in=b_in.get('be_bp'),
                    ic_out=round(s_out['ic'], 4), t_ic_out=round(s_out['t'], 2),
                    t_out=round(b_out.get('t_net', np.nan), 2), net_out=round(b_out.get('net_ann', np.nan), 4),
                    to_out=round(float(to_out), 1), be_out=b_out.get('be_bp'),
                    maxcorr=mc, top_corr=tn, n_in=b_in.get('n'), n_out=b_out.get('n'))

    # ------------------------------------------------------------------ 低频（月/季）周期评估
    def eval_periodic(self, name: str, V: pd.DataFrame, grid, family: str, desc: str,
                      note: str = '', min_n: int = 30, group: pd.Series | None = None,
                      ppy: float = 12.0, cost: float = 0.0005) -> dict:
        """按 grid 日期换仓的周期评估：每期 top20% 相对全池的超额，成本按换手扣。
        V 的索引必须包含 grid 日期（未包含则跳过该期）。"""
        P = self.P
        grid = [pd.Timestamp(d) for d in grid]
        price = P.close
        rows, prev = [], set()
        for d0, d1 in zip(grid[:-1], grid[1:]):
            if d0 not in price.index or d1 not in price.index or d0 not in V.index:
                continue
            r = price.loc[d1] / price.loc[d0] - 1
            s = V.loc[d0].reindex(price.columns)
            df = pd.DataFrame({'s': s, 'r': r}).dropna()
            if len(df) < min_n:
                continue
            if group is not None:
                g = group.reindex(df.index)
                rk = df.groupby(g)['s'].rank(pct=True)
                cnt = df.groupby(g)['s'].transform('count')
                rk = rk.where(cnt >= 4)
            else:
                rk = df['s'].rank(pct=True)
            sel = set(df.index[(rk >= 0.8).fillna(False)])
            if len(sel) < 2:
                continue
            ex = float(df.loc[list(sel), 'r'].mean() - df['r'].mean())
            ch = 1.0 if not prev else len(sel ^ prev) / max(len(sel), 1)
            rows.append((d0, ex, ch))
            prev = sel
        if len(rows) < 8:
            return None
        R = pd.DataFrame(rows, columns=['date', 'ex', 'turn']).set_index('date')
        m_in = (R.index >= G.IS_WIN[0]) & (R.index <= G.IS_WIN[1])
        m_out = (R.index >= G.OOS_WIN[0]) & (R.index <= G.OOS_WIN[1])
        # 方向只用 in 期决定
        sgn = 1.0 if R.loc[m_in, 'ex'].mean() >= 0 else -1.0
        R['ex'] = R['ex'] * sgn

        def st(x):
            if len(x) < 5:
                return dict(t=np.nan, ann=np.nan, net=np.nan, to=np.nan, be=np.nan, n=len(x))
            e = x['ex']
            ann = e.mean() * ppy
            to = x['turn'].mean() * ppy
            net = ann - to * 2 * cost
            t = e.mean() / e.std() * np.sqrt(len(e)) if e.std() > 0 else np.nan
            return dict(t=round(float(t), 2), ann=round(float(ann), 4), net=round(float(net), 4),
                        to=round(float(to), 1), be=round(float(ann / (2 * to) * 1e4), 1) if to > 0 else np.nan,
                        n=int(len(e)))
        a_in, a_out = st(R[m_in]), st(R[m_out])
        # 与已有日频因子的相关（在 grid 日期上抽样）
        x = R.loc[m_in, 'ex']
        e = self._exist_is.reindex(x.index)
        mc, tn = np.nan, ''
        if e.notna().any().any():
            xa = x.to_numpy()
            best = []
            for c in e.columns:
                y = e[c].to_numpy()
                ok = np.isfinite(xa) & np.isfinite(y)
                if ok.sum() >= 12 and xa[ok].std() > 0 and y[ok].std() > 0:
                    best.append((abs(np.corrcoef(xa[ok], y[ok])[0, 1]), c))
            if best:
                best.sort(reverse=True)
                mc, tn = round(float(best[0][0]), 3), best[0][1]
        rec = dict(id=name, family=family, desc=desc, note=note, sgn=int(sgn), cov=np.nan,
                   ic_in=np.nan, t_ic_in=np.nan, t_in=a_in['t'], net_in=a_in['ann'],
                   to_in=a_in['to'], be_in=a_in['be'],
                   ic_out=np.nan, t_ic_out=np.nan, t_out=a_out['t'], net_out=a_out['net'],
                   to_out=a_out['to'], be_out=a_out['be'],
                   maxcorr=mc, top_corr=tn, n_in=a_in['n'], n_out=a_out['n'], freq='m')
        return rec


def show(D: pd.DataFrame):
    cols = ['id', 't_in', 't_out', 'net_out', 'to_out', 'be_out', 'maxcorr', 'top_corr']
    print(D[cols].sort_values('t_out', ascending=False).to_string(index=False, float_format=lambda v: f'{v:.2f}'))
