"""第十四轮补充：序列模型 GRU / TCN（对齐灵均复盘里的「各种模型」）
==========================================================================
输入：每只指数过去 L=12 个周频时点的 K=24 个特征（训练期按 |corr| 选）
      特征 = fe_cache 的变换族（rk/z/d5/lag20/ma20/ewm/zh）
标签：未来 5 日组内 rank − 0.5
训练 2020-2023，检验 2024-2026；与 sprint_fe_models 同评估口径。
结果追加到 out_sprint_fe_seq.csv
"""
from __future__ import annotations

import time

import numpy as np
import pandas as pd
import torch
import torch.nn as nn

from sprint_fe_models import load_all, evaluate, COST
from panel import load_universe
from evaluate import forward_return

torch.set_num_threads(32)


class GRUNet(nn.Module):
    def __init__(self, k, hid=32):
        super().__init__()
        self.gru = nn.GRU(k, hid, batch_first=True)
        self.head = nn.Sequential(nn.LayerNorm(hid), nn.Linear(hid, 1))

    def forward(self, x):
        o, _ = self.gru(x)
        return self.head(o[:, -1]).squeeze(-1)


class TCNNet(nn.Module):
    def __init__(self, k, ch=32):
        super().__init__()
        self.net = nn.Sequential(
            nn.Conv1d(k, ch, 3, padding=1), nn.ReLU(),
            nn.Conv1d(ch, ch, 3, padding=2, dilation=2), nn.ReLU(),
            nn.Conv1d(ch, ch, 3, padding=4, dilation=4), nn.ReLU(),
        )
        self.head = nn.Linear(ch, 1)

    def forward(self, x):
        h = self.net(x.transpose(1, 2))
        return self.head(h[:, :, -1]).squeeze(-1)


def train_torch(model, Xtr, ytr, epochs=12, bs=4096, lr=1e-3, seed=0):
    torch.manual_seed(seed)
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    lossf = nn.MSELoss()
    X = torch.from_numpy(Xtr); Y = torch.from_numpy(ytr)
    n = len(X)
    for ep in range(epochs):
        perm = torch.randperm(n)
        tot = 0.0
        for i in range(0, n, bs):
            ix = perm[i:i + bs]
            opt.zero_grad()
            pred = model(X[ix])
            loss = lossf(pred, Y[ix])
            loss.backward()
            opt.step()
            tot += float(loss) * len(ix)
        print(f'    ep{ep+1} mse {tot/n:.5f}', flush=True)
    return model


@torch.no_grad()
def predict(model, X, bs=8192):
    model.eval()
    out = []
    Xt = torch.from_numpy(X)
    for i in range(0, len(Xt), bs):
        out.append(model(Xt[i:i + bs]).numpy())
    return np.concatenate(out)


def main():
    t0 = time.time()
    X, y, dates, cols, feats, cal, suf = load_all()
    P = load_universe()
    fwd = forward_return(P)
    tr = (dates >= '2020-01-01') & (dates <= '2023-12-31')
    te = dates >= '2024-01-01'

    # ---- 按训练期 |corr| 选 K 个特征 ----
    Xtr_f = X[tr].reshape(-1, X.shape[2])
    ytr_f = y[tr].reshape(-1)
    ok = np.isfinite(ytr_f)
    a = Xtr_f[ok]; b = ytr_f[ok]
    am = a - a.mean(0); bm = b - b.mean()
    corr = (am.T @ bm) / (np.sqrt((am ** 2).sum(0)) * np.sqrt((bm ** 2).sum()) + 1e-12)
    K = 24
    top = np.argsort(-np.abs(corr))[:K]
    print('选中特征', [feats[i] for i in top[:10]], '...', flush=True)

    L = 12
    Xs = X[:, :, top]                                    # (410,473,K)
    T = Xs.shape[0]
    seq = np.stack([Xs[i - L + 1:i + 1] for i in range(L - 1, T)], axis=0)  # (399,L,473,K)
    seq = seq.transpose(0, 2, 1, 3)                     # → (399,473,L,K)
    ds = dates[L - 1:]
    ys = y[L - 1:]
    y_ds = ys

    tr_s = (ds >= '2020-01-01') & (ds <= '2023-12-31')
    te_s = ds >= '2024-01-01'
    Xtr = seq[tr_s][np.isfinite(y_ds[tr_s])].astype(np.float32)
    Ytr = y_ds[tr_s][np.isfinite(y_ds[tr_s])].astype(np.float32)
    print('seq train', Xtr.shape, 'test dates', te_s.sum(), f'[{time.time()-t0:.0f}s]', flush=True)

    rows = []
    for name, net, epochs in [('gru', GRUNet(K), 12), ('tcn', TCNNet(K), 12)]:
        t1 = time.time()
        m = net
        train_torch(m, Xtr, Ytr, epochs=epochs, seed=0)
        np_te = te_s.sum()
        Xte = seq[te_s].reshape(-1, L, K)
        p = predict(m, Xte).reshape(np_te, -1)
        rec = evaluate(p, ds[te_s], P, fwd, name=name)
        rows.append(rec); print(' ', name, rec, f'fit {time.time()-t1:.0f}s', flush=True)
        # 平滑版
        dfe = pd.DataFrame(p).ewm(halflife=2, min_periods=2).mean().to_numpy()
        rec2 = evaluate(dfe, ds[te_s], P, fwd, name=name + '_ew2')
        rows.append(rec2); print(' ', name + '_ew2', rec2, flush=True)
        np.save(f'fe_pred_{name}.npy', p)

    pd.DataFrame(rows).to_csv('out_sprint_fe_seq.csv', index=False)
    print('done', f'{time.time()-t0:.0f}s')


if __name__ == '__main__':
    main()
