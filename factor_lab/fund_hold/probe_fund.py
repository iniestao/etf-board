# -*- coding: utf-8 -*-
"""探针：复现 #10 东吴《共识的力量：基于公募基金高频持仓的择时与行业轮动策略》的
第一公里 —— 能不能抓到数据、能不能用「季度模拟组合 + 时间加权 Lasso」还原出
日度的公募行业仓位。只取 3 只大基金做样本，验证数据与方法的可行性。

用法: python3 probe_fund.py
产物: probe_out/{navs,jjcc,hypz,lasso_beta_top,summary}.csv
"""
import os, re, json, time, sqlite3
from pathlib import Path
import numpy as np, pandas as pd, requests

HERE = Path(__file__).resolve().parent
LAB = HERE.parent
OUT = HERE / 'probe_out'; OUT.mkdir(exist_ok=True)
UA = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      'Referer': 'https://fundf10.eastmoney.com/'}
FUNDS = {'163406': '兴全合润混合A', '005827': '易方达蓝筹精选混合', '110022': '易方达消费行业股票'}


def get(url, **kw):
    for i in range(3):
        try:
            r = requests.get(url, headers=UA, timeout=20, **kw)
            r.raise_for_status()
            return r
        except Exception as e:
            if i == 2: raise
            time.sleep(1.5)


def fetch_nav(code):
    """全历史日净值 + 复权日收益（equityReturn，%）。一次请求拿全。"""
    js = get(f'https://fund.eastmoney.com/pingzhongdata/{code}.js').text
    m = re.search(r'Data_netWorthTrend\s*=\s*(\[.*?\])\s*;', js, re.S)
    arr = json.loads(m.group(1))
    df = pd.DataFrame({'ms': [a['x'] for a in arr], 'nav': [a['y'] for a in arr],
                       'ret_pct': [a.get('equityReturn') for a in arr]})
    df['date'] = (pd.to_datetime(df.ms, unit='ms', utc=True).dt.tz_convert('Asia/Shanghai')
                  .dt.strftime('%Y-%m-%d'))
    df['ret'] = pd.to_numeric(df.ret_pct, errors='coerce') / 100.0
    return df[['date', 'nav', 'ret']].drop_duplicates('date').sort_values('date')


def fetch_jjcc(code, years):
    """季报十大重仓：按年抓（接口一次返回该年 4 个季度），用块标题标注季度。"""
    rows = []
    for y in years:
        html = get(f'https://fundf10.eastmoney.com/FundArchivesDatas.aspx?type=jjcc&code={code}'
                   f'&topline=10&year={y}&month=3').text
        for blk in html.split('boxitem w790')[1:]:
            mt = re.search(r'(\d{4})年(\d)季度股票投资明细', blk)
            if not mt:
                continue
            q = f'{mt.group(1)}Q{mt.group(2)}'
            for tr in re.findall(r'<tr>(.*?)</tr>', blk, re.S):
                td = [re.sub(r'<.*?>', '', c).strip() for c in re.findall(r'<td.*?>(.*?)</td>', tr, re.S)]
                if len(td) >= 7 and re.match(r'^[0-9A-Za-z.]{5,6}$', td[1]):
                    # 2026Q3 起表格多两列（增减），占净值比不再是固定第 5 列
                    pc = next((x for x in td[3:] if x.endswith('%')), '0')
                    try:
                        pct = float(pc.replace('%', ''))
                    except ValueError:
                        pct = 0.0
                    rows.append({'quarter': q, 'code': td[1], 'name': td[2], 'pct': pct})
    return pd.DataFrame(rows)


def fetch_hypz(code, years):
    """季报按证监会门类的行业配置（占净值%），按年份逐次取。"""
    rows = []
    for y in years:
        d = get('https://api.fund.eastmoney.com/f10/HYPZ',
                params={'fundCode': code, 'year': str(y), 'callback': ''}).json()
        for qi in d['Data']['QuarterInfos']:
            for x in qi['HYPZInfo']:
                rows.append({'quarter': qi['JZRQ'], 'hy': x['HYMC'],
                             'pct': float(x['ZJZBL'] or 0)})
    return pd.DataFrame(rows).drop_duplicates(['quarter', 'hy'])


# ---------------- 自建申万一级行业指数 ----------------
def build_industry_ret(start='2019-06-01'):
    con = sqlite3.connect(LAB / 'stocks.db')
    px = pd.read_sql("select code,date,close_adj from daily where date>=?", con, params=[start])
    con.close()
    px['code'] = px.code.astype(str).str.zfill(6)
    meta = pd.read_csv(LAB / 'stock_meta.csv', dtype={'code': str})
    meta['code'] = meta.code.str.zfill(6)
    px = px.merge(meta[['code', 'industry', 'nmc_wan']], on='code', how='left')
    px = px.dropna(subset=['industry']).sort_values(['code', 'date'])
    px['ret'] = px.groupby('code')['close_adj'].pct_change()
    px.loc[px.ret.abs() > 0.5, 'ret'] = np.nan
    px['w'] = px.nmc_wan.where(px.nmc_wan > 0, np.nan)
    px['w'] = px.w.fillna(px.w.median())
    px['rw'] = px.ret * px.w
    g = px.groupby(['date', 'industry']).agg(rw=('rw', 'sum'), w=('w', 'sum')).reset_index()
    g['ind_ret'] = g.rw / g.w
    piv = g.pivot(index='date', columns='industry', values='ind_ret').sort_index()
    return piv


# ---------------- 时间加权 Lasso ----------------
def tw_lasso(X, y, w, alpha):
    """X: (T,K) 行业收益; y: (T,) 基金收益; w: (T,) 指数衰减权重。返回 beta(K,) 与 R²。"""
    sw = np.sqrt(w)
    Xs, ys = X * sw[:, None], y * sw
    mu, sd = Xs.mean(0), Xs.std(0) + 1e-12
    Xn = (Xs - mu) / sd
    from sklearn.linear_model import Lasso
    m = Lasso(alpha=alpha, max_iter=3000, tol=1e-4, fit_intercept=False).fit(Xn, ys)
    beta = m.coef_ / sd
    pred = X @ beta
    ss_res, ss_tot = ((y - pred) ** 2).sum(), ((y - y.mean()) ** 2).sum()
    return beta, 1 - ss_res / ss_tot


def main():
    t0 = time.time()
    # 1) 抓数据
    navs, jj, hy = {}, [], []
    qs = [2024, 2025, 2026]
    for c in FUNDS:
        navs[c] = fetch_nav(c)
        j = fetch_jjcc(c, qs); j['fund'] = c; jj.append(j)
        h = fetch_hypz(c, range(2022, 2027)); h['fund'] = c; hy.append(h)
        print(f'{c} {FUNDS[c]}: nav {len(navs[c])} 日, 重仓 {len(jj[-1])} 行, 行业配置 {len(hy[-1])} 行')
    nreq = len(FUNDS) * (1 + len(qs) + 5)
    print(f'请求数 {nreq}，耗时 {time.time()-t0:.1f}s')
    pd.concat([v.assign(fund=k) for k, v in navs.items()]).to_csv(OUT / 'navs.csv', index=False)
    pd.concat(jj).to_csv(OUT / 'jjcc.csv', index=False)
    pd.concat(hy).to_csv(OUT / 'hypz.csv', index=False)

    # 2) 行业收益
    t1 = time.time()
    ind = build_industry_ret()
    print('行业收益矩阵', ind.shape, f'{ind.index[0]}..{ind.index[-1]}', f'{time.time()-t1:.1f}s')

    # 3) 周频滚动估计
    dates = ind.index.tolist()
    W, HALF, ALPHA = 120, 60, 3e-5
    recs, diag = [], []
    for c in FUNDS:
        nav = navs[c].set_index('date')
        df = ind.join(nav[['ret']], how='inner').dropna(subset=['ret']).dropna(axis=1)
        cols = [x for x in ind.columns if x in df.columns]
        # 全区间拟合一次（最近窗口）
        for i in range(W + 20, len(df), 5):
            win = df.iloc[i - W:i]
            X = win[cols].to_numpy(); y = win['ret'].to_numpy()
            age = np.arange(W)[::-1]
            w = 0.5 ** (age / HALF)
            beta, r2 = tw_lasso(X, y, w, ALPHA)
            recs.append(pd.Series(beta, index=cols, name=df.index[i]).rename_axis('date').to_frame().T.assign(fund=c))
            diag.append({'fund': c, 'date': df.index[i], 'sum_beta': beta.sum(), 'n_pos': (beta > 1e-3).sum(), 'r2': r2})
    beta_df = pd.concat(recs).reset_index(drop=False).rename(columns={'index': 'date'})
    beta_df = beta_df.melt(id_vars=['date', 'fund'], var_name='industry', value_name='beta')
    beta_df.to_csv(OUT / 'lasso_beta_long.csv', index=False)
    diag = pd.DataFrame(diag); diag.to_csv(OUT / 'lasso_diag.csv', index=False)
    print('估计时点', diag.groupby('fund').size().to_dict())
    print('平均 R²', diag.groupby('fund').r2.mean().round(3).to_dict())
    print('sum_beta 最近', diag.groupby('fund').tail(1)[['fund', 'date', 'sum_beta', 'n_pos']].to_string(index=False))

    # 4) 与十大重仓行业对照（最近一个完整季度）
    jj = pd.concat(jj)
    lastq = jj.quarter.max()
    jl = jj[jj.quarter == lastq].merge(
        pd.read_csv(LAB / 'stock_meta.csv', dtype={'code': str}).assign(code=lambda x: x.code.str.zfill(6))[['code', 'industry']],
        on='code', how='left')
    print('\n最近季度', lastq, '十大重仓行业:', jl.groupby('industry').pct.sum().sort_values(ascending=False).head(6).round(1).to_dict())

    # 每个基金：最近时点 beta 的 top 行业 与 重仓 top 行业
    for c in FUNDS:
        b = beta_df[(beta_df.fund == c) & (beta_df.date == beta_df[beta_df.fund == c].date.max())]
        top = b.sort_values('beta', ascending=False).head(6)
        print(f'\n{c} 最近 beta top: ', top.set_index('industry').beta.round(3).to_dict())
        print(f'   {c} 重仓行业 pct: ', jl[jl.fund == c].groupby('industry').pct.sum().sort_values(ascending=False).head(6).round(1).to_dict())

    print(f'\n总计 {time.time()-t0:.1f}s')


if __name__ == '__main__':
    main()
