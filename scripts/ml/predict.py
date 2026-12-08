#!/usr/bin/env python3
"""
scripts/ml/predict.py

Erzeugt tägliche ML-Scores für das aktuelle Universe (Version 2).
- Stichtag = letzter Tag des gemeinsamen Kalenders (>= CALENDAR_MIN_STOCKS Aktien mit Kurs)
- Features exakt wie im Training (build_dataset.feature_frame, nur Kurse <= Stichtag)
- Aktien, deren letzter Kurs > MAX_STALE_DAYS vor dem Stichtag liegt, werden ausgelassen
- Rank-Transform pro Querschnitt wie im Training

Schreibt data/ml/ml_scores.json
"""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import lightgbm as lgb
import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import (  # noqa: E402
    ML_DIR, MODEL_FILE, SCORES_FILE, HORIZON_DAYS, MIN_HISTORY_DAYS, MAX_STALE_DAYS,
    RANK_TRANSFORM, USE_STATIC_FEATURES, STATIC_FEATURES, TRAIN_SUMMARY_FILE, model_features,
)
from build_dataset import (  # noqa: E402
    _clean_history, asof_rows, build_calendar, extract_static, feature_frame,
    load_stock, load_universe, rank_by_date,
)

FEATURES = model_features()


def main():
    print("=== ML Daily Predict v2 ===")
    ML_DIR.mkdir(parents=True, exist_ok=True)
    if not MODEL_FILE.exists():
        print(f"Modell fehlt: {MODEL_FILE}\nBitte zuerst trainieren: python scripts/ml/train_ranking.py")
        sys.exit(1)
    model = lgb.Booster(model_file=str(MODEL_FILE))
    if list(model.feature_name()) != FEATURES:
        print(f"FEHLER: Modell-Features {model.feature_name()} != Konfiguration {FEATURES}. Bitte neu trainieren.")
        sys.exit(1)
    print(f"Modell geladen: {MODEL_FILE} ({model.num_trees()} Bäume)")

    uni_map = load_universe()
    if not uni_map:
        print("Universe fehlt oder leer")
        sys.exit(1)

    histories, stocks = {}, {}
    for ticker in uni_map:
        stock = load_stock(ticker)
        if not stock:
            continue
        h = _clean_history(stock.get("chartHistory") or [])
        if len(h) >= MIN_HISTORY_DAYS:
            histories[ticker] = h
            stocks[ticker] = stock

    cal = build_calendar(histories)
    as_of = cal[-1]
    print(f"Stichtag (gemeinsamer Kalender): {as_of.date()}")

    rows, stale = [], []
    for ticker, h in histories.items():
        x = asof_rows(feature_frame(h), pd.DatetimeIndex([as_of])).iloc[0]
        if not (x["stale_days"] <= MAX_STALE_DAYS):
            stale.append(ticker)
            continue
        feat = {k: x.get(k, np.nan) for k in FEATURES}
        if USE_STATIC_FEATURES:
            st = extract_static(stocks[ticker], uni_map.get(ticker))
            feat.update({k: st.get(k, np.nan) for k in STATIC_FEATURES})
        rows.append({"ticker": ticker, "date": as_of, **feat})

    if not rows:
        print("Keine gültigen Titel gefunden")
        sys.exit(1)
    df = pd.DataFrame(rows)
    X = rank_by_date(df, FEATURES) if RANK_TRANSFORM else df
    df["ml_score"] = model.predict(X[FEATURES].astype(float))
    df["ml_rank"] = df["ml_score"].rank(ascending=False, method="min").astype(int)
    df["ml_pct"] = df["ml_score"].rank(pct=True)

    oos = None
    if TRAIN_SUMMARY_FILE.exists():
        try:
            oos = json.load(open(TRAIN_SUMMARY_FILE, encoding="utf-8")).get("oos")
        except Exception:
            oos = None

    out = {
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "asOf": as_of.strftime("%Y-%m-%d"),
        "modelVersion": 2,
        "horizonDays": HORIZON_DAYS,
        "n": int(len(df)),
        "excludedStale": sorted(stale),
        "oos": oos,
        "scores": {},
    }
    for _, row in df.sort_values("ml_rank").iterrows():
        out["scores"][row["ticker"]] = {
            "score": round(float(row["ml_score"]), 6),
            "rank": int(row["ml_rank"]),
            "percentile": round(float(row["ml_pct"]), 4),
        }
    with open(SCORES_FILE, "w", encoding="utf-8") as f:
        json.dump(out, f, indent=2)

    print(f"Scores geschrieben: {SCORES_FILE} ({len(df)} Titel, {len(stale)} wegen alter Kurse ausgelassen)")
    print(f"Verschiedene Score-Werte: {df['ml_score'].round(6).nunique()}")
    print("\nTop 10 nach ML-Score:")
    print(df.nlargest(10, "ml_score")[["ticker", "ml_score", "ml_rank"]].to_string(index=False))


if __name__ == "__main__":
    main()
