#!/usr/bin/env python3
"""
Rückblick-Test der Strategie „Erste Kerze“ (First Candle Range) mit echten 5-Minuten-Kursen der letzten 60 Handelstage.

Regel (exakt so auch im Alarm-Worker und in der App, siehe fcrSetup / fcrSim):
  1. Erste 5-Min.-Kerze nach Börsenstart: Hoch H und Tief L.
  2. Ausbruch: eine spätere grüne Kerze schließt über H.
  3. Lücke (FVG): Tief der Kerze danach liegt über dem Hoch der Kerze davor → Zone [Hoch(i-2), Tief(i)].
  4. Kauf-Limit am oberen Rand der Lücke, Stop knapp unter der Lücke (mind. 0,2 %), Ziel = Einstieg + RR × Risiko.
  5. Limit gilt 60 Min.; läuft der Kurs vorher bis zum Ziel, ist der Trade verpasst. Sonst Verkauf zum Börsenschluss.
  Nur das erste Setup je Aktie und Tag, nur innerhalb des Zeitfensters nach Börsenstart.

Ehrlich bleiben: Varianten (Filter) werden auf den ersten 2/3 der Tage ausgewählt und auf dem letzten 1/3 geprüft.
Ausgabe: data/fcr_stats.json (wird in der App unter „Strategie-Check“ angezeigt).
"""
import json
import math
import os
import random
import sys
from datetime import datetime, timezone

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# FCR_TF=1m: wie im Video – erste Kerze = 5 Minuten (5 × 1 Min.), Ausbruch und Lücke auf 1-Min.-Kerzen (Yahoo: 30 Tage)
TF = os.environ.get('FCR_TF', '5m')
BAR_MIN = 1 if TF == '1m' else 5
FC = 5 if TF == '1m' else 1          # Kerzen, die die erste 5-Min.-Kerze bilden
OUT = os.path.join(ROOT, 'data', 'fcr_stats.json' if TF == '5m' else 'fcr_stats_1m.json')
COST = 0.2            # Kosten je Trade in % (Spread + Gebühr; Einstieg per Limit ohne Slippage)
MIN_RISK = 0.2        # Stop mindestens 0,2 % unter dem Einstieg
MAX_RISK = 3.0        # größere Lücken: kein Trade
VALID_BARS = 60 // BAR_MIN   # Limit gilt 60 Min.
STOP_BUF = 0.0005     # Stop 0,05 % unter der Lücke


def first_setup(o, h, l, c, max_bar):
    """Erstes Setup bis Kerze max_bar (Index der Kerze, die die Lücke abschließt)."""
    H = max(h[:FC])
    for i in range(FC + 1, min(len(c), max_bar + 1)):
        m = i - 1
        if not (c[m] > o[m] and c[m] > H):
            continue
        if not (l[i] > h[i - 2]):
            continue
        entry = l[i]
        stop = min(h[i - 2] * (1 - STOP_BUF), entry * (1 - MIN_RISK / 100))
        risk = (entry - stop) / entry * 100
        if risk > MAX_RISK:
            return None                     # erste Lücke zu groß: Tag auslassen (wie im Worker)
        return {'i': i, 'entry': entry, 'stop': stop, 'risk': risk}
    return None


def simulate(o, h, l, c, s, rr):
    """Ergebnis eines Setups: ('win'|'loss'|'close'|'miss'|'nofill', Rendite % vor Kosten, R)."""
    entry, stop = s['entry'], s['stop']
    target = entry + rr * (entry - stop) if rr > 0 else None
    n = len(c)
    fill = None
    for j in range(s['i'] + 1, min(n, s['i'] + 1 + VALID_BARS)):
        if target is not None and h[j] >= target and l[j] > entry:
            return 'miss', 0.0, 0.0
        if l[j] <= entry:
            fill = j
            break
    if fill is None:
        return 'nofill', 0.0, 0.0
    risk = entry - stop
    for j in range(fill, n):
        px_open = o[j] if j > fill else entry
        if l[j] <= stop:                    # Stop zuerst (vorsichtig), Kurslücke darunter = schlechterer Kurs
            ex = min(stop, px_open)
            return 'loss', (ex / entry - 1) * 100, (ex - entry) / risk
        if target is not None and h[j] >= target and j > fill:
            return 'win', (target / entry - 1) * 100, rr
    ex = c[-1]
    return 'close', (ex / entry - 1) * 100, (ex - entry) / risk


def stats(rows, key='ret'):
    r = np.array([x[key] for x in rows], dtype=float)
    n = len(r)
    if not n:
        return {'n': 0}
    net = r - COST
    avg = float(net.mean())
    sd = float(net.std(ddof=1)) if n > 1 else 0.0
    ci = 1.645 * sd / math.sqrt(n) if n > 1 else 0.0
    gains, losses = net[net > 0].sum(), -net[net < 0].sum()
    eq = np.cumsum(net)
    dd = float((np.maximum.accumulate(np.concatenate([[0], eq]))[1:] - eq).max()) if n else 0.0
    out = {
        'n': n, 'hit': round(float((net > 0).mean() * 100), 1), 'avg': round(avg, 3), 'lo': round(avg - ci, 3), 'hi': round(avg + ci, 3),
        'gross': round(float(r.mean()), 3), 'avgR': round(float(np.mean([x['R'] for x in rows])), 3),
        'pf': round(float(gains / losses), 2) if losses > 0 else None, 'sum': round(float(net.sum()), 1), 'dd': round(dd, 1),
        'risk': round(float(np.mean([x['risk'] for x in rows])), 2),
    }
    for k in ('win', 'loss', 'close'):
        out[k] = sum(1 for x in rows if x['res'] == k)
    return out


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

    def day_split(df):
        out = []
        if df is None or df.empty:
            return out
        df = df.dropna(subset=['Open', 'High', 'Low', 'Close'])
        for day, g in df.groupby(df.index.date):
            out.append({'day': str(day), 'ts': [int(x.timestamp()) for x in g.index],
                        'o': g['Open'].astype(float).tolist(), 'h': g['High'].astype(float).tolist(),
                        'l': g['Low'].astype(float).tolist(), 'c': g['Close'].astype(float).tolist(),
                        'v': g['Volume'].fillna(0).astype(float).tolist()})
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
                days = day_split(df[t] if len(chunk) > 1 else df)
                if len(days) >= 10:
                    intraday[t] = days
            except Exception:
                pass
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
            index_days[reg] = {d['day']: d for d in day_split(df)}
        except Exception as e:
            print('Index', sym, e)
    today = datetime.now(timezone.utc).date().isoformat()
    for t in list(intraday):
        intraday[t] = [d for d in intraday[t] if d['day'] < today]
    if TF == '1m':
        intraday = load_1m(pick)
        for t in list(intraday):
            intraday[t] = [d for d in intraday[t] if d['day'] < today]
        for reg, sym in (('eu', '^GDAXI'), ('us', '^GSPC')):
            x = load_1m([sym]).get(sym, [])
            index_days[reg] = {d['day']: d for d in x}
    return intraday, daily, index_days


def load_1m(pick):
    """1-Min.-Kerzen der letzten ~29 Tage (Yahoo: höchstens 8 Tage je Abfrage)."""
    import pandas as pd
    import yfinance as yf
    from datetime import timedelta
    end = datetime.now(timezone.utc).date() + timedelta(days=1)
    spans = [(end - timedelta(days=7 * (k + 1)), end - timedelta(days=7 * k)) for k in range(4)]
    out = {}
    for i in range(0, len(pick), 50):
        chunk = pick[i:i + 50]
        print('1 Min.:', i, flush=True)
        parts = {t: [] for t in chunk}
        for a, b in spans:
            try:
                df = yf.download(chunk, start=str(a), end=str(b), interval='1m', group_by='ticker', auto_adjust=False, prepost=False, threads=True, progress=False)
            except Exception as e:
                print('Fehler', e)
                continue
            for t in chunk:
                try:
                    sub = df[t] if len(chunk) > 1 else df
                    if isinstance(sub.columns, pd.MultiIndex):
                        sub.columns = sub.columns.get_level_values(0)
                    sub = sub.dropna(subset=['Open', 'High', 'Low', 'Close'])
                    if not sub.empty:
                        parts[t].append(sub)
                except Exception:
                    pass
        for t, ps in parts.items():
            if not ps:
                continue
            df = pd.concat(ps).sort_index()
            df = df[~df.index.duplicated()]
            days = []
            for day, g in df.groupby(df.index.date):
                days.append({'day': str(day), 'ts': [int(x.timestamp()) for x in g.index],
                             'o': g['Open'].astype(float).tolist(), 'h': g['High'].astype(float).tolist(),
                             'l': g['Low'].astype(float).tolist(), 'c': g['Close'].astype(float).tolist(),
                             'v': g['Volume'].fillna(0).astype(float).tolist()})
            if len(days) >= 8:
                out[t] = days
    return out


def trend_up(closes):
    c = [v for v in closes if v and v > 0][-20:]
    if len(c) < 15:
        return None
    n = len(c)
    xs = np.arange(n, dtype=float)
    b, a = np.polyfit(xs, np.array(c, dtype=float), 1)
    return bool(b > 0 and c[-1] >= a + b * (n - 1))


def build(intraday, daily, index_days):
    """Ein Datensatz je Aktie und Tag mit Setup (Fenster 120 Min.); Filter-Merkmale und Ergebnisse für RR 2/3/0."""
    rows = []
    for t, days in intraday.items():
        reg = 'eu' if '.' in t else 'us'
        ix = index_days.get(reg, {})
        dc = daily.get(t, [])
        for d in range(1, len(days)):
            cur = days[d]
            o, h, l, c, v = cur['o'], cur['h'], cur['l'], cur['c'], cur['v']
            if len(c) < 200 // BAR_MIN:
                continue
            prev = days[d - 1]['c'][-1]
            s = first_setup(o, h, l, c, 120 // BAR_MIN)
            if not s:
                continue
            v0 = [sum(days[k]['v'][:FC]) for k in range(max(0, d - 5), d) if days[k]['v'] and sum(days[k]['v'][:FC]) > 0]
            rvol = sum(v[:FC]) / (sum(v0) / len(v0)) if v0 and sum(v[:FC]) > 0 else None
            mkt = None
            xd = ix.get(cur['day'])
            if xd:
                ts = cur['ts'][s['i']]
                last = None
                for tt, cc in zip(xd['ts'], xd['c']):
                    if tt <= ts:
                        last = cc
                    else:
                        break
                if last:
                    mkt = last >= xd['o'][0]
            tr = trend_up([cc for (dd, cc) in dc if dd < cur['day']])
            rec = {'day': cur['day'], 't': t, 'reg': reg, 'bar': s['i'], 'risk': s['risk'], 'rvol': rvol, 'mkt': mkt,
                   'gap': (o[0] / prev - 1) * 100 if prev else 0.0, 'tr': tr, 'res': {}}
            for rr in (2, 3, 0):
                res, ret, R = simulate(o, h, l, c, s, rr)
                rec['res'][rr] = (res, ret, R)
            rows.append(rec)
    return rows


def variants():
    out = []
    for rv in (0, 1.5, 2.5):
        for mkt in (0, 1):
            for gap in (0, 1):
                for tr in (0, 1):
                    for win in (30, 60, 90):
                        for rr in (3, 2, 0):
                            out.append({'rvol': rv, 'mkt': mkt, 'gap': gap, 'tr': tr, 'win': win, 'rr': rr})
    return out


def trades_for(rows, v):
    out = []
    for r in rows:
        if r['bar'] * BAR_MIN > v['win']:
            continue
        if v['rvol'] and not (r['rvol'] is not None and r['rvol'] >= v['rvol']):
            continue
        if v['mkt'] and r['mkt'] is not True:
            continue
        if v['gap'] and not (r['gap'] > 0):
            continue
        if v['tr'] and r['tr'] is not True:
            continue
        res, ret, R = r['res'][v['rr']]
        if res in ('miss', 'nofill'):
            continue
        out.append({'ret': ret, 'R': R, 'res': res, 'risk': r['risk'], 'day': r['day']})
    return out


def label(v):
    p = ['Ziel %d:1' % v['rr'] if v['rr'] else 'bis Schluss', 'Fenster %d Min.' % v['win']]
    if v['rvol']:
        p.append('Volumen ≥ %s×' % str(v['rvol']).replace('.', ','))
    if v['mkt']:
        p.append('Markt im Plus')
    if v['gap']:
        p.append('Eröffnung über Vortag')
    if v['tr']:
        p.append('Aufwärtstrend')
    return ' · '.join(p)


def main():
    intraday, daily, index_days = load_data(int(os.environ.get('MAX_TICKERS', '350')))
    rows = build(intraday, daily, index_days)
    days = sorted({r['day'] for r in rows})
    print('Aktien', len(intraday), 'Setups', len(rows), 'Tage', len(days), flush=True)
    if len(days) < 10 or len(rows) < 100:
        print('Zu wenige Daten')
        return 0
    cut = days[int(len(days) * 2 / 3)]
    train = [r for r in rows if r['day'] < cut]
    test = [r for r in rows if r['day'] >= cut]
    base = {'rvol': 0, 'mkt': 0, 'gap': 0, 'tr': 0, 'win': 90, 'rr': 3}
    vs = variants()
    scored = []
    for v in vs:
        tt = trades_for(train, v)
        if len(tt) < 40:
            continue
        s = stats(tt)
        scored.append((s['avg'], v, s))
    scored.sort(key=lambda x: -x[0])
    best_v = scored[0][1] if scored else base
    allv = []
    for v in vs:
        ta = trades_for(rows, v)
        if len(ta) >= 40:
            allv.append({'label': label(v), 'v': v, 'all': stats(ta)})
    allv.sort(key=lambda x: -x['all']['avg'])
    by_res = {k: sum(1 for r in rows if r['bar'] * BAR_MIN <= 90 and r['res'][3][0] == k) for k in ('win', 'loss', 'close', 'miss', 'nofill')}
    out = {
        'version': 1, 'tf': TF, 'at': datetime.now(timezone.utc).isoformat(timespec='seconds'), 'cost': COST,
        'tickers': len(intraday), 'days': len(days), 'setups': len(rows), 'cut': cut,
        'rule': {'minRisk': MIN_RISK, 'maxRisk': MAX_RISK, 'validMin': VALID_BARS * 5},
        'base': {'label': label(base), 'all': stats(trades_for(rows, base)), 'test': stats(trades_for(test, base)),
                 'eu': stats(trades_for([r for r in rows if r['reg'] == 'eu'], base)),
                 'us': stats(trades_for([r for r in rows if r['reg'] == 'us'], base)), 'outcomes': by_res},
        'chosen': {'label': label(best_v), 'v': best_v, 'train': stats(trades_for(train, best_v)), 'test': stats(trades_for(test, best_v))},
        'top': allv[:8], 'worst': allv[-3:],
        'variants': len(allv),
    }
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    print(json.dumps({k: out[k] for k in ('base', 'chosen')}, ensure_ascii=False, indent=1))
    return 0


if __name__ == '__main__':
    sys.exit(main())
