#!/usr/bin/env python3
"""
scripts/ml/build_dataset.py

Baut ein Panel-Dataset für das Ranking-Modell (Version 2).

- Gemeinsamer Handelskalender: alle Tage, an denen >= CALENDAR_MIN_STOCKS Aktien einen Kurs haben
- Snapshot alle SNAPSHOT_EVERY_N_DAYS Kalendertage
- Technische Features point-in-time aus der eigenen chartHistory (nur Kurse <= Snapshot-Tag)
- Label = Return über HORIZON_DAYS Kalendertage, minus Median aller Aktien am selben Snapshot
- Nur Snapshots mit >= MIN_STOCKS_PER_DATE gültigen Zeilen (Features + Label)
- Statische Fundamental-/Analystenwerte nur, wenn USE_STATIC_FEATURES=True (Lookahead!)

Ausgabe: data/ml/dataset.parquet
"""

from __future__ import annotations

import json
import sys
from collections import Counter
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import (  # noqa: E402
    DATA_DIR,
    ML_DIR,
    DATASET_FILE,
    HORIZON_DAYS,
    MIN_HISTORY_DAYS,
    CALENDAR_MIN_STOCKS,
    SNAPSHOT_EVERY_N_DAYS,
    MIN_STOCKS_PER_DATE,
    MAX_STALE_DAYS,
    USE_STATIC_FEATURES,
    STATIC_FEATURES,
    TECH_FEATURE_NAMES,
    BASELINE_EXTRA,
)


# ---------------------------------------------------------------------------
# Laden / Bereinigen
# ---------------------------------------------------------------------------

def _to_clean_float(val, allow_zero: bool = False) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    if not np.isfinite(num):
        return None
    if not allow_zero and num <= 0:
        return None
    return num


def _clean_history(raw_history: list) -> list[dict]:
    """Filtert Einträge ohne gültiges Datum oder Close. Fehlendes Volumen bleibt NaN (nicht 0)."""
    by_date = {}
    for h in raw_history or []:
        if not isinstance(h, dict):
            continue
        dt = h.get("date")
        close_val = _to_clean_float(h.get("close"), allow_zero=False)
        if not dt or close_val is None:
            continue
        vol_val = _to_clean_float(h.get("volume"), allow_zero=True)
        by_date[str(dt)[:10]] = {
            "date": str(dt)[:10],
            "close": close_val,
            "volume": vol_val if vol_val is not None else np.nan,
        }
    return [by_date[d] for d in sorted(by_date)]


def load_stock(ticker: str) -> dict | None:
    path = DATA_DIR / f"{ticker}.json"
    if not path.exists():
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def load_universe() -> dict:
    universe_path = DATA_DIR / "universe.json"
    if not universe_path.exists():
        return {}
    with open(universe_path, "r", encoding="utf-8") as f:
        universe = json.load(f)
    return {u["ticker"]: u for u in universe if isinstance(u, dict) and u.get("ticker")}


# ---------------------------------------------------------------------------
# Features (vektorisiert; Zeile t nutzt nur Daten <= t)
# ---------------------------------------------------------------------------

def feature_frame(history: list[dict]) -> pd.DataFrame:
    """Technische Features für jeden Tag der eigenen Historie. Rolling-Fenster schauen nur zurück."""
    df = pd.DataFrame(history)
    df["date"] = pd.to_datetime(df["date"])
    df = df.set_index("date").sort_index()
    c = df["close"].astype(float)
    v = df["volume"].astype(float)
    r = c.pct_change()

    out = pd.DataFrame(index=df.index)
    out["close"] = c
    for w in (5, 10, 21, 63):
        out[f"ret_{w}d"] = c / c.shift(w) - 1.0
    out["ret_63d_skip21"] = c.shift(21) / c.shift(63) - 1.0
    out["vol_21d"] = r.rolling(21, min_periods=21).std()
    out["vol_63d"] = r.rolling(63, min_periods=63).std()

    delta = c.diff()
    gain = delta.clip(lower=0).rolling(14, min_periods=14).mean()
    loss = (-delta.clip(upper=0)).rolling(14, min_periods=14).mean()
    rs = gain / loss.replace(0, np.nan)
    out["rsi_14"] = 100 - (100 / (1 + rs))

    hi = c.rolling(63, min_periods=63).max()
    lo = c.rolling(63, min_periods=63).min()
    rng = (hi - lo).replace(0, np.nan)
    out["range_pos_63"] = (c - lo) / rng
    out["dist_high_63"] = (hi - c) / c
    out["dist_low_63"] = (c - lo) / c
    out["sma50_dist"] = c / c.rolling(50, min_periods=50).mean() - 1.0
    out["max_ret_21"] = r.rolling(21, min_periods=21).max()

    v5 = v.rolling(5, min_periods=3).mean()
    v21 = v.rolling(21, min_periods=15).mean()
    out["volume_ratio_5_21"] = v5 / v21.replace(0, np.nan)

    out["mom_quality"] = out["ret_21d"] / out["vol_21d"].replace(0, np.nan)
    # Nur Baseline: 12-1 Momentum (t-252 -> t-21)
    out["mom_12_1"] = c.shift(21) / c.shift(252) - 1.0
    out["n_hist"] = np.arange(1, len(c) + 1)
    return out.replace([np.inf, -np.inf], np.nan)


def extract_static(stock: dict, universe_item: dict | None) -> dict:
    """Quasi-statische Werte (HEUTIGER Stand!). Nur verwenden, wenn USE_STATIC_FEATURES=True."""
    src = universe_item or {}
    ratios = stock.get("ratios") if isinstance(stock.get("ratios"), dict) else {}
    quote = stock.get("quote") if isinstance(stock.get("quote"), dict) else {}

    def g(*keys, default=np.nan):
        for k in keys:
            for d in (src, ratios, quote):
                if k in d and d[k] is not None:
                    return d[k]
        return default

    return {
        "pe": g("pe", "peTrailing"), "forwardPe": g("forwardPe", "peForward"),
        "peg": g("peg", "pegRatio"), "profitMargins": g("profitMargins"),
        "returnOnEquity": g("returnOnEquity"), "roa": g("roa", "returnOnAssets"),
        "debtToEquity": g("debtToEquity"), "debtToEbitda": g("debtToEbitda"),
        "revGrowth": g("revGrowth", "revenueGrowth"), "dividendYield": g("dividendYield"),
        "marketCap": g("marketCap"), "analystCount": g("analystCount"), "buyPct": g("buyPct"),
        "upside": g("upside"), "upsideLow": g("upsideLow"), "upsideHigh": g("upsideHigh"),
    }


def asof_rows(ff: pd.DataFrame, dates: pd.DatetimeIndex) -> pd.DataFrame:
    """Für jedes Kalenderdatum die letzte eigene Zeile <= Datum, mit Alter in Kalendertagen."""
    idx = ff.index.searchsorted(dates, side="right") - 1
    valid = idx >= 0
    rows = ff.iloc[np.where(valid, idx, 0)].copy()
    own = rows.index.values
    rows.index = dates
    rows["stale_days"] = (dates.values - own) / np.timedelta64(1, "D")
    rows.loc[~valid, :] = np.nan
    return rows


def rank_by_date(df: pd.DataFrame, cols: list[str], date_col: str = "date") -> pd.DataFrame:
    """Perzentil-Rang (0..1) je Datum; NaN bleibt NaN."""
    out = df.copy()
    out[cols] = df.groupby(date_col)[cols].rank(pct=True)
    return out


def build_calendar(histories: dict[str, list[dict]]) -> pd.DatetimeIndex:
    cnt = Counter()
    for h in histories.values():
        cnt.update(x["date"] for x in h)
    days = sorted(d for d, n in cnt.items() if n >= CALENDAR_MIN_STOCKS)
    return pd.DatetimeIndex(pd.to_datetime(days))


# ---------------------------------------------------------------------------

def main():
    print("=== ML Dataset Builder v2 (point-in-time, gemeinsamer Kalender) ===")
    ML_DIR.mkdir(parents=True, exist_ok=True)
    uni_map = load_universe()
    print(f"Universe: {len(uni_map)} Titel")
    print(f"Statische Features: {'AN (Achtung Lookahead)' if USE_STATIC_FEATURES else 'AUS'}")

    histories, statics = {}, {}
    for ticker in sorted(uni_map):
        stock = load_stock(ticker)
        if not stock:
            continue
        h = _clean_history(stock.get("chartHistory") or [])
        if len(h) >= MIN_HISTORY_DAYS + HORIZON_DAYS:
            histories[ticker] = h
            if USE_STATIC_FEATURES:
                statics[ticker] = extract_static(stock, uni_map.get(ticker))
    print(f"Ticker mit ausreichender Historie: {len(histories)}")

    cal = build_calendar(histories)
    print(f"Gemeinsamer Kalender: {len(cal)} Tage ({cal[0].date()} → {cal[-1].date()}), "
          f">= {CALENDAR_MIN_STOCKS} Aktien/Tag")

    snap_pos = np.arange(MIN_HISTORY_DAYS, len(cal) - HORIZON_DAYS, SNAPSHOT_EVERY_N_DAYS)
    snap_dates = cal[snap_pos]
    label_dates = cal[snap_pos + HORIZON_DAYS]
    print(f"Kandidaten-Snapshots: {len(snap_pos)}")

    feat_cols = TECH_FEATURE_NAMES + BASELINE_EXTRA
    parts = []
    for ticker, h in histories.items():
        ff = feature_frame(h)
        x = asof_rows(ff, snap_dates)
        y = asof_rows(ff[["close"]], label_dates)
        ok = (
            (x["stale_days"] <= MAX_STALE_DAYS)
            & (x["n_hist"] >= MIN_HISTORY_DAYS)
            & (y["stale_days"].values <= MAX_STALE_DAYS)
        )
        part = x.loc[ok, feat_cols].copy()
        part["close"] = x.loc[ok, "close"].values
        part["forward_ret"] = y["close"].values[ok.values] / x.loc[ok, "close"].values - 1.0
        part["date"] = part.index
        part["cal_pos"] = snap_pos[ok.values]
        part["ticker"] = ticker
        if USE_STATIC_FEATURES:
            for k in STATIC_FEATURES:
                part[k] = statics[ticker].get(k, np.nan)
        parts.append(part.reset_index(drop=True))

    df = pd.concat(parts, ignore_index=True)
    # Zeilen ohne Kern-Features verwerfen
    core = ["ret_21d", "ret_63d", "vol_63d", "forward_ret"]
    df = df.dropna(subset=core)

    counts = df.groupby("date").size()
    keep = counts[counts >= MIN_STOCKS_PER_DATE].index
    dropped = len(counts) - len(keep)
    df = df[df["date"].isin(keep)].copy()
    if df.empty:
        print("FEHLER: Dataset ist leer")
        sys.exit(1)

    med = df.groupby("date")["forward_ret"].transform("median")
    df["market_ret"] = med
    df["excess_ret"] = df["forward_ret"] - med
    df["target_rank"] = df.groupby("date")["excess_ret"].rank(pct=True) - 0.5

    df["date"] = df["date"].dt.strftime("%Y-%m-%d")
    df = df.sort_values(["date", "ticker"]).reset_index(drop=True)
    df.to_parquet(DATASET_FILE, index=False)

    per = df.groupby("date").size()
    print(f"Snapshots verworfen (< {MIN_STOCKS_PER_DATE} Aktien): {dropped}")
    print(f"Finales Dataset: {len(df):,} Zeilen, {df['ticker'].nunique()} Ticker, "
          f"{df['date'].nunique()} Snapshot-Daten ({df['date'].min()} → {df['date'].max()})")
    print(f"Aktien pro Snapshot: min {per.min()}, median {int(per.median())}, max {per.max()}")
    print(f"Modell-Features ({len(TECH_FEATURE_NAMES)}): {', '.join(TECH_FEATURE_NAMES)}")
    print(f"mom_12_1 verfügbar in {df['mom_12_1'].notna().mean()*100:.1f}% der Zeilen")
    print(f"Gespeichert: {DATASET_FILE}")
    print("\nLabel-Statistik (excess_ret):")
    print(df["excess_ret"].describe().to_string())


if __name__ == "__main__":
    main()
