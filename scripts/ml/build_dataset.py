#!/usr/bin/env python3
"""
scripts/ml/build_dataset.py

Baut ein Panel-Dataset für das Ranking-Modell.

- Nutzt chartHistory (daily) jeder Aktie
- Erzeugt alle SNAPSHOT_EVERY_N_DAYS einen Snapshot
- Berechnet technische Features point-in-time sauber
- Hängt quasi-statische Features aus dem aktuellen Stock-JSON an
- Label = 21-Tage Excess Return vs. Median des Universums an diesem Tag

Ausgabe: data/ml/dataset.parquet
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path
from collections import defaultdict

import numpy as np
import pandas as pd

# Lokaler Import
sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import (
    DATA_DIR, ML_DIR, DATASET_FILE,
    HORIZON_DAYS, MIN_HISTORY_DAYS, SNAPSHOT_EVERY_N_DAYS,
    MIN_STOCKS_PER_DATE, STATIC_FEATURES, TECH_FEATURE_NAMES,
)


def rsi(series: pd.Series, period: int = 14) -> float:
    if len(series) < period + 1:
        return np.nan
    delta = series.diff()
    gain = delta.clip(lower=0).rolling(period).mean()
    loss = (-delta.clip(upper=0)).rolling(period).mean()
    rs = gain / loss.replace(0, np.nan)
    val = 100 - (100 / (1 + rs))
    last = val.iloc[-1]
    return float(last) if pd.notna(last) else np.nan


def compute_tech_features(closes: list[float], volumes: list[float] | None = None) -> dict:
    """Berechnet technische Features aus der Preisreihe bis zum aktuellen Zeitpunkt (inkl.)."""
    s = pd.Series(closes, dtype=float)
    n = len(s)
    out = {name: np.nan for name in TECH_FEATURE_NAMES}

    if n < 5:
        return out

    # Returns
    for w, name in [(5, "ret_5d"), (10, "ret_10d"), (21, "ret_21d"), (63, "ret_63d")]:
        if n > w:
            out[name] = float(s.iloc[-1] / s.iloc[-1 - w] - 1.0)

    # Volatilität (std der daily returns)
    rets = s.pct_change().dropna()
    if len(rets) >= 21:
        out["vol_21d"] = float(rets.iloc[-21:].std())
    if len(rets) >= 63:
        out["vol_63d"] = float(rets.iloc[-63:].std())

    # RSI
    out["rsi_14"] = rsi(s, 14)

    # Range Position & Distances (63 Tage)
    if n >= 63:
        window = s.iloc[-63:]
        hi, lo = float(window.max()), float(window.min())
        last = float(s.iloc[-1])
        if hi > lo:
            out["range_pos_63"] = (last - lo) / (hi - lo)
            out["dist_high_63"] = (hi - last) / last
            out["dist_low_63"] = (last - lo) / last

    # Volume Ratio
    if volumes and len(volumes) == n and n >= 21:
        v = pd.Series(volumes, dtype=float)
        avg = v.iloc[-21:].mean()
        if avg and avg > 0:
            out["volume_ratio_21"] = float(v.iloc[-1] / avg)

    # Momentum Quality
    if out.get("ret_21d") is not None and out.get("vol_21d") and out["vol_21d"] > 0:
        out["mom_quality"] = out["ret_21d"] / out["vol_21d"]

    return out


def load_stock(ticker: str) -> dict | None:
    path = DATA_DIR / f"{ticker}.json"
    if not path.exists():
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def extract_static(stock: dict, universe_item: dict | None) -> dict:
    """Nimmt quasi-statische Features aus Stock-JSON + Universe."""
    src = universe_item or {}
    ratios = stock.get("ratios") or {}
    quote = stock.get("quote") or {}

    def g(*keys, default=np.nan):
        for k in keys:
            if k in src and src[k] is not None:
                return src[k]
            if k in ratios and ratios[k] is not None:
                return ratios[k]
            if k in quote and quote[k] is not None:
                return quote[k]
        return default

    out = {}
    out["pe"] = g("pe", "peTrailing")
    out["forwardPe"] = g("forwardPe", "peForward")
    out["peg"] = g("peg", "pegRatio")
    out["profitMargins"] = g("profitMargins")
    out["returnOnEquity"] = g("returnOnEquity")
    out["roa"] = g("roa", "returnOnAssets")
    out["debtToEquity"] = g("debtToEquity")
    out["debtToEbitda"] = g("debtToEbitda")
    out["revGrowth"] = g("revGrowth", "revenueGrowth")
    out["dividendYield"] = g("dividendYield")
    out["marketCap"] = g("marketCap")
    out["analystCount"] = g("analystCount")
    out["buyPct"] = g("buyPct")
    out["upside"] = g("upside")
    out["upsideLow"] = g("upsideLow")
    out["upsideHigh"] = g("upsideHigh")

    out["sector"] = (src.get("sector") or stock.get("profile", {}).get("sector") or "Unknown")
    out["country"] = (src.get("country") or stock.get("profile", {}).get("country") or "Unknown")

    return out


def main():
    print("=== ML Dataset Builder ===")
    ML_DIR.mkdir(parents=True, exist_ok=True)

    # Universe laden
    universe_path = DATA_DIR / "universe.json"
    universe = []
    if universe_path.exists():
        with open(universe_path, "r", encoding="utf-8") as f:
            universe = json.load(f)
    uni_map = {u["ticker"]: u for u in universe if u.get("ticker")}

    print(f"Universe: {len(uni_map)} Titel")

    tickers = sorted(uni_map.keys())
    print(f"Verarbeite {len(tickers)} Ticker...")

    date_to_samples = defaultdict(list)

    for i, ticker in enumerate(tickers):
        if (i + 1) % 100 == 0:
            print(f"  {i+1}/{len(tickers)}")

        stock = load_stock(ticker)
        if not stock:
            continue

        history = stock.get("chartHistory") or []
        if len(history) < MIN_HISTORY_DAYS + HORIZON_DAYS:
            continue

        history = sorted(history, key=lambda x: x["date"])
        dates = [h["date"] for h in history]
        closes = [float(h["close"]) for h in history]
        volumes = [float(h.get("volume") or 0) for h in history]

        static = extract_static(stock, uni_map.get(ticker))

        max_idx = len(history) - HORIZON_DAYS - 1
        for idx in range(MIN_HISTORY_DAYS, max_idx, SNAPSHOT_EVERY_N_DAYS):
            t_date = dates[idx]
            tech = compute_tech_features(closes[: idx + 1], volumes[: idx + 1])

            ret = closes[idx + HORIZON_DAYS] / closes[idx] - 1.0

            sample = {
                "ticker": ticker,
                "date": t_date,
                "close": closes[idx],
                "forward_ret": ret,
                **tech,
                **{k: static[k] for k in STATIC_FEATURES if k in static},
                "sector": static.get("sector"),
                "country": static.get("country"),
            }
            date_to_samples[t_date].append(sample)

    print(f"Roh-Snapshots über {len(date_to_samples)} Datenpunkte verteilt")

    final_rows = []
    for date, samples in sorted(date_to_samples.items()):
        if len(samples) < MIN_STOCKS_PER_DATE:
            continue
        rets = [s["forward_ret"] for s in samples]
        median_ret = float(np.median(rets))
        for s in samples:
            s["excess_ret"] = s["forward_ret"] - median_ret
            s["market_ret"] = median_ret
            final_rows.append(s)

    df = pd.DataFrame(final_rows)
    print(f"Finales Dataset: {len(df):,} Zeilen, {df['ticker'].nunique()} Ticker, {df['date'].nunique()} Daten")

    if df.empty:
        print("FEHLER: Dataset ist leer")
        sys.exit(1)

    df = df.sort_values(["date", "ticker"]).reset_index(drop=True)

    df.to_parquet(DATASET_FILE, index=False)
    print(f"Gespeichert: {DATASET_FILE}")
    print(df[["date", "ticker", "excess_ret", "ret_21d", "rsi_14"]].head(10))
    print("\nLabel-Statistik (excess_ret):")
    print(df["excess_ret"].describe())


if __name__ == "__main__":
    main()
