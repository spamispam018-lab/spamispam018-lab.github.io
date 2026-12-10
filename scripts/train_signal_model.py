#!/usr/bin/env python3
"""
KI-Modell für die 5-Minuten-Signale („Meta-Labeling“).

Idee: Die Grundregel der App bleibt („Kurs steigt in 15 Min. um ≥ x %, Tagestrend steigt …“).
Das Modell schätzt zusätzlich, wie wahrscheinlich ein solches Signal bis Börsenschluss im Plus endet
(nach Kosten). Trainiert wird auf den 5-Minuten-Kursen der letzten 60 Handelstage.

Ehrlich bleiben:
  * Bewertet wird nur auf ungesehenen Tagen (Walk-forward: erste 2/3 der Tage trainieren, letztes 1/3 prüfen).
  * Bewusst einfaches Modell (logistische Regression, 16 Merkmale) – bei 60 Tagen lernt alles Komplexere vor allem Zufall.
  * Die App/der Worker nutzen das Modell nur, wenn es auf den ungesehenen Tagen besser ist als ohne Modell (usable = true).

Ausgabe: data/signal_model.json (Mittelwerte, Streuungen, Gewichte, Prüfergebnisse).
Die Merkmale müssen exakt so in der App (js/momentum.js) und im Alarm-Worker (workers/alarm-worker.js) berechnet werden.
"""
import json
import math
import os
import random
import sys
from datetime import datetime, timezone

import warnings
import numpy as np

warnings.filterwarnings("ignore", category=RuntimeWarning)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'data', 'signal_model.json')

FEATURES = ['r15', 'r30', 'r60', 'day', 'gap', 'z', 'slope', 'tfrac', 'rpos', 'lrvol', 'vwapd', 'idx', 'rs', 'tr', 'trs', 'us']
MIN_RISE = 0.5          # niedrigste Schwelle der App: so viele Beispiele wie möglich, Stärke steckt in r15/r30
COST = 0.3              # Kosten je Trade in % (Spread + Slippage + Gebühr), Label = Gewinn nach Kosten
MAX_PER_DAY = 3         # wie in der App: höchstens 3 Signale je Aktie und Tag …
GAP_BARS = 6            # … mit mind. 30 Min. Abstand


# ---------------------------------------------------------------------------------------------
# Merkmale – exakt so auch in JS (siehe mlFeatures in momentum.js / alarm-worker.js)
# ---------------------------------------------------------------------------------------------
def regression(pts):
    n = len(pts)
    xs = np.arange(n, dtype=float)
    sx, sy = xs.sum(), pts.sum()
    sxy, sxx = (xs * pts).sum(), (xs * xs).sum()
    den = n * sxx - sx * sx
    if den == 0:
        return 0.0, float(pts[-1]), 0.0
    b = (n * sxy - sx * sy) / den
    a = (sy - b * sx) / n
    res = pts - (a + b * xs)
    sd = math.sqrt((res * res).sum() / n)
    return b, a + b * (n - 1), sd


def features_at(pts, j, prev, vols=None, tps=None, prev_days_vol=None, idx_day=None, trend=None, us=False):
    """pts: Schlusskurse heute (5 Min.), j: Signal-Kerze, prev: Vortagesschluss.
    vols/tps: Volumen bzw. typischer Preis heute (für relatives Volumen und VWAP), prev_days_vol: Liste von Dicts
    {Minute: Volumen} der Vortage (gleiche Uhrzeit), trend: (d, s) Mehrtagestrend."""
    p = float(pts[j])
    seg = np.asarray(pts[:j + 1], dtype=float)
    slope, line, sd = regression(seg)
    lo, hi = seg.min(), seg.max()
    f = {
        'r15': (p / pts[j - 3] - 1) * 100,
        'r30': (p / pts[j - 6] - 1) * 100,
        'r60': (p / pts[max(0, j - 12)] - 1) * 100,
        'day': (p / prev - 1) * 100,
        'gap': (pts[0] / prev - 1) * 100,
        'z': (p - line) / sd if sd > 0 else 0.0,
        'slope': slope / p * 100 * 12,            # % je Stunde
        'tfrac': min(1.5, j * 5 / 390),
        'rpos': (p - lo) / (hi - lo) if hi > lo else 1.0,
        'lrvol': None, 'vwapd': None, 'idx': None, 'rs': None, 'tr': None, 'trs': None,
        'us': 1.0 if us else 0.0,
    }
    if vols is not None and prev_days_vol:
        v15 = float(sum(vols[max(0, j - 2):j + 1]))
        sums = [d.get(j, 0) + d.get(j - 1, 0) + d.get(j - 2, 0) for d in prev_days_vol]
        sums = [s for s in sums if s > 0]
        if sums and v15 > 0:
            f['lrvol'] = math.log(v15 / (sum(sums) / len(sums)))
    if vols is not None and tps is not None:
        vv = float(sum(vols[:j + 1]))
        if vv > 0:
            vwap = float(sum(v * t for v, t in zip(vols[:j + 1], tps[:j + 1]))) / vv
            f['vwapd'] = (p / vwap - 1) * 100
    if idx_day is not None:
        f['idx'] = idx_day
        f['rs'] = f['day'] - idx_day
    if trend is not None:
        f['tr'] = 1.0 if trend[0] == 'u' else -1.0 if trend[0] == 'd' else 0.0
        f['trs'] = trend[1]
    return f


def is_signal(pts, j, prev):
    """Grundregel der App (steigend) bei der niedrigsten Schwelle."""
    if j < 6:
        return False
    seg = np.asarray(pts[:j + 1], dtype=float)
    slope, line, _ = regression(seg)
    p = pts[j]
    if not (slope > 0 and p >= line and p > prev):
        return False
    r15 = (p / pts[j - 3] - 1) * 100
    r30 = (p / pts[j - 6] - 1) * 100
    return r15 >= MIN_RISE or r30 >= MIN_RISE * 1.5


def trend_of(closes):
    c = [v for v in closes if v and v > 0][-20:]
    if len(c) < 15:
        return None
    n = len(c)
    b, line, _ = regression(np.asarray(c, dtype=float))
    last = c[-1]
    s = round(b / (sum(c) / n) * 100, 2)
    return ('u' if b > 0 and last >= line else 'd' if b < 0 and last <= line else 's', s)


# ---------------------------------------------------------------------------------------------
# Beispiele aus 5-Minuten-Kursen erzeugen
# ---------------------------------------------------------------------------------------------
def build_samples(intraday, daily_closes, index_days, is_us):
    """intraday: {ticker: [ {day, ts:[...], c:[...], v:[...], tp:[...]} je Tag ]}
    daily_closes: {ticker: [(day, close), ...]}  index_days: {'eu'|'us': {day: [(ts, close), ...], 'prev': {day: close}}}"""
    rows = []
    for t, days in intraday.items():
        dc = daily_closes.get(t, [])
        reg = 'us' if is_us(t) else 'eu'
        ix = index_days.get(reg) or {}
        for d in range(1, len(days)):
            cur, pv = days[d], days[d - 1]
            pts = cur['c']
            if len(pts) < 20:
                continue
            prev = pv['c'][-1]
            if not prev or prev <= 0:
                continue
            close = pts[-1]
            prev_vol = []
            for k in range(max(0, d - 5), d):
                prev_vol.append({i: v for i, v in enumerate(days[k]['v'])})
            prior = [c for (dd, c) in dc if dd < cur['day']]
            trend = trend_of(prior)
            ixd = ix.get('days', {}).get(cur['day'])
            ixp = ix.get('prev', {}).get(cur['day'])
            n_sig, last_j = 0, -99
            for j in range(6, len(pts) - 1):
                if n_sig >= MAX_PER_DAY:
                    break
                if j - last_j < GAP_BARS:
                    continue
                if not is_signal(pts, j, prev):
                    continue
                idx_day = None
                if ixd and ixp:
                    ts = cur['ts'][j]
                    v = None
                    for (tt, cc) in ixd:
                        if tt <= ts:
                            v = cc
                        else:
                            break
                    if v:
                        idx_day = (v / ixp - 1) * 100
                f = features_at(pts, j, prev, cur['v'], cur['tp'], prev_vol, idx_day, trend, reg == 'us')
                ret = (close / pts[j] - 1) * 100
                rows.append({'day': cur['day'], 't': t, 'f': f, 'ret': ret, 'y': 1 if ret - COST > 0 else 0})
                n_sig += 1
                last_j = j
    return rows


# ---------------------------------------------------------------------------------------------
# Logistische Regression (L2) ohne zusätzliche Bibliotheken
# ---------------------------------------------------------------------------------------------
def to_matrix(rows, mean=None):
    X = np.array([[r['f'][k] if r['f'][k] is not None else np.nan for k in FEATURES] for r in rows], dtype=float)
    if mean is None:
        mean = np.nanmean(X, axis=0)
        mean = np.where(np.isnan(mean), 0.0, mean)
    X = np.where(np.isnan(X), mean, X)                 # fehlende Werte = Durchschnitt (wie in JS)
    return X, mean


def fit_logreg(X, y, lam=2.0, iters=3000, lr=0.2):
    n, k = X.shape
    w, b = np.zeros(k), math.log((y.mean() + 1e-6) / (1 - y.mean() + 1e-6))
    for _ in range(iters):
        z = np.clip(X @ w + b, -30, 30)
        p = 1 / (1 + np.exp(-z))
        g = p - y
        w -= lr * ((X.T @ g) / n + lam * w / n)
        b -= lr * g.mean()
    return w, b


def predict(X, w, b):
    return 1 / (1 + np.exp(-np.clip(X @ w + b, -30, 30)))


def auc(y, p):
    order = np.argsort(p)
    y = np.asarray(y)[order]
    n1 = y.sum()
    n0 = len(y) - n1
    if n1 == 0 or n0 == 0:
        return None
    ranks = np.arange(1, len(y) + 1)
    return float((ranks[y == 1].sum() - n1 * (n1 + 1) / 2) / (n1 * n0))


def group_stats(rets):
    rets = np.asarray(rets, dtype=float) - COST
    n = len(rets)
    if not n:
        return {'n': 0, 'hit': None, 'avg': None, 'lo': None, 'hi': None}
    avg = float(rets.mean())
    sd = float(rets.std(ddof=1)) if n > 1 else 0.0
    ci = 1.645 * sd / math.sqrt(n) if n > 1 else 0.0
    return {'n': n, 'hit': round(float((rets > 0).mean() * 100), 1), 'avg': round(avg, 3), 'lo': round(avg - ci, 3), 'hi': round(avg + ci, 3)}


def train(rows):
    days = sorted({r['day'] for r in rows})
    if len(days) < 15 or len(rows) < 300:
        return None, 'Zu wenige Beispiele (%d Signale an %d Tagen)' % (len(rows), len(days))
    cut = days[int(len(days) * 2 / 3)]
    tr = [r for r in rows if r['day'] < cut]
    te = [r for r in rows if r['day'] >= cut]
    Xtr, mean = to_matrix(tr)
    std = Xtr.std(axis=0)
    std = np.where(std < 1e-9, 1.0, std)
    ytr = np.array([r['y'] for r in tr], dtype=float)
    w, b = fit_logreg((Xtr - mean) / std, ytr)
    Xte, _ = to_matrix(te, mean)
    pte = predict((Xte - mean) / std, w, b)
    yte = np.array([r['y'] for r in te])
    rte = np.array([r['ret'] for r in te])
    # Prüfung auf ungesehenen Tagen: alle Signale vs. die mit hoher Modell-Wahrscheinlichkeit
    q = np.quantile(pte, [0.2, 0.4, 0.6, 0.8])
    buckets = []
    edges = [-1] + list(q) + [2]
    for i in range(5):
        m = (pte > edges[i]) & (pte <= edges[i + 1])
        s = group_stats(rte[m])
        s['p'] = round(float(pte[m].mean()), 3) if m.any() else None
        buckets.append(s)
    top = pte >= np.quantile(pte, 0.6)
    base, best = group_stats(rte), group_stats(rte[top])
    a = auc(yte, pte)
    usable = bool(a is not None and a >= 0.53 and best['avg'] is not None and base['avg'] is not None and best['avg'] > base['avg'] + 0.05 and best['n'] >= 40)
    # Endgültiges Modell auf allen Daten
    Xall, mean_all = to_matrix(rows)
    std_all = Xall.std(axis=0)
    std_all = np.where(std_all < 1e-9, 1.0, std_all)
    w2, b2 = fit_logreg((Xall - mean_all) / std_all, np.array([r['y'] for r in rows], dtype=float))
    # Schwelle „gut“: Wahrscheinlichkeit, ab der im Test die besten 40 % lagen
    p_all = predict((Xall - mean_all) / std_all, w2, b2)
    model = {
        'version': 1,
        'trainedAt': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'features': FEATURES,
        'mean': [round(float(x), 6) for x in mean_all],
        'std': [round(float(x), 6) for x in std_all],
        'coef': [round(float(x), 6) for x in w2],
        'intercept': round(float(b2), 6),
        'good': round(float(np.quantile(p_all, 0.6)), 4),
        'cost': COST, 'minRise': MIN_RISE,
        'samples': len(rows), 'days': len(days), 'tickers': len({r['t'] for r in rows}),
        'baseRate': round(float(np.mean([r['y'] for r in rows]) * 100), 1),
        'validation': {'cut': cut, 'trainDays': len([d for d in days if d < cut]), 'testDays': len([d for d in days if d >= cut]),
                       'auc': round(a, 3) if a is not None else None, 'base': base, 'top40': best, 'buckets': buckets},
        'usable': usable,
        # Wichtigste Merkmale (Betrag der standardisierten Gewichte)
        'importance': sorted([[FEATURES[i], round(float(w2[i]), 3)] for i in range(len(FEATURES))], key=lambda x: -abs(x[1]))[:8],
    }
    return model, None


# ---------------------------------------------------------------------------------------------
# Daten laden (yfinance) – nur im GitHub-Workflow
# ---------------------------------------------------------------------------------------------
def load_data(max_tickers=350):
    import pandas as pd
    import yfinance as yf
    uni = json.load(open(os.path.join(ROOT, 'data', 'universe.json')))
    stocks = [u for u in uni if u.get('ticker') and u.get('sector') != 'ETF']
    stocks.sort(key=lambda u: -(u.get('marketCap') or 0))
    random.seed(datetime.now().strftime('%Y-%W'))
    rest = stocks[200:]
    random.shuffle(rest)
    pick = [u['ticker'] for u in stocks[:200] + rest[:max_tickers - 200]]
    is_us = lambda t: '.' not in t and not t.startswith('^')

    def day_split(df, t):
        out = []
        if df is None or df.empty:
            return out
        df = df.dropna(subset=['Close'])
        for day, g in df.groupby(df.index.date):
            c = g['Close'].astype(float).tolist()
            v = g['Volume'].fillna(0).astype(float).tolist() if 'Volume' in g else [0] * len(c)
            tp = ((g['High'] + g['Low'] + g['Close']) / 3).astype(float).tolist()
            ts = [int(x.timestamp()) for x in g.index]
            out.append({'day': str(day), 'ts': ts, 'c': c, 'v': v, 'tp': tp})
        return out

    intraday, daily = {}, {}
    for i in range(0, len(pick), 50):
        chunk = pick[i:i + 50]
        print('5 Min.:', i, '…', i + len(chunk), flush=True)
        try:
            df = yf.download(chunk, period='60d', interval='5m', group_by='ticker', auto_adjust=False, prepost=False, threads=True, progress=False)
        except Exception as e:
            print('Fehler', e)
            continue
        for t in chunk:
            try:
                sub = df[t] if len(chunk) > 1 else df
                days = day_split(sub, t)
                if len(days) >= 10:
                    intraday[t] = days
            except Exception:
                pass
    print('Tageskurse …', flush=True)
    for i in range(0, len(pick), 100):
        chunk = pick[i:i + 100]
        try:
            df = yf.download(chunk, period='9mo', interval='1d', group_by='ticker', auto_adjust=False, threads=True, progress=False)
        except Exception:
            continue
        for t in chunk:
            try:
                sub = (df[t] if len(chunk) > 1 else df).dropna(subset=['Close'])
                daily[t] = [(str(ix.date()), float(c)) for ix, c in zip(sub.index, sub['Close'])]
            except Exception:
                pass
    index_days = {}
    for reg, sym in (('eu', '^GDAXI'), ('us', '^GSPC')):
        try:
            df = yf.download(sym, period='60d', interval='5m', auto_adjust=False, progress=False)
            if isinstance(df.columns, pd.MultiIndex):
                df.columns = df.columns.get_level_values(0)
            dd = day_split(df, sym)
            days = {d['day']: list(zip(d['ts'], d['c'])) for d in dd}
            prev = {dd[k]['day']: dd[k - 1]['c'][-1] for k in range(1, len(dd))}
            index_days[reg] = {'days': days, 'prev': prev}
        except Exception as e:
            print('Index', sym, e)
    # Heute (nicht abgeschlossener Tag) nicht verwenden
    today = datetime.now(timezone.utc).date().isoformat()
    for t in list(intraday):
        intraday[t] = [d for d in intraday[t] if d['day'] < today]
    return intraday, daily, index_days, is_us


def main():
    intraday, daily, index_days, is_us = load_data(int(os.environ.get('MAX_TICKERS', '350')))
    print('Aktien mit Daten:', len(intraday), flush=True)
    rows = build_samples(intraday, daily, index_days, is_us)
    print('Signale:', len(rows), flush=True)
    model, err = train(rows)
    if err:
        print(err)
        if os.path.exists(OUT):
            return 0               # altes Modell behalten
        model = {'version': 1, 'trainedAt': datetime.now(timezone.utc).isoformat(timespec='seconds'), 'usable': False, 'error': err, 'features': FEATURES}
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(model, f, ensure_ascii=False, separators=(',', ':'))
    v = model.get('validation') or {}
    print('Fertig. AUC', v.get('auc'), 'Basis', v.get('base'), 'Top 40 %', v.get('top40'), 'nutzbar', model.get('usable'))
    return 0


if __name__ == '__main__':
    sys.exit(main())
