#!/usr/bin/env python3
"""
scripts/ml/predict.py

Erzeugt tägliche ML-Scores für das aktuelle Universe.
Liest das trainierte Modell + aktuelle data/*.json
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
from config import (
    DATA_DIR,
    ML_DIR,
    MODEL_FILE,
    SCORES_FILE,
    TECH_FEATURE_NAMES,
    STATIC_FEATURES,
    HORIZON_DAYS,
)
from build_dataset import (
    _clean_history,
    compute_tech_features,
    extract_static,
    load_stock,
)

FEATURE_COLS = TECH_FEATURE_NAMES + STATIC_FEATURES
CAT_COLS = ["sector", "country"]


def main():
    print("=== ML Daily Predict ===")
    ML_DIR.mkdir(parents=True, exist_ok=True)

    if not MODEL_FILE.exists():
        print(f"Modell fehlt: {MODEL_FILE}")
        print("Bitte zuerst trainieren: python scripts/ml/train_ranking.py")
        sys.exit(1)

    model = lgb.Booster(model_file=str(MODEL_FILE))
    print(f"Modell geladen: {MODEL_FILE}")

    # Universe
    universe_path = DATA_DIR / "universe.json"
    if not universe_path.exists():
        print(f"Universe fehlt: {universe_path}")
        sys.exit(1)

    with open(universe_path, "r", encoding="utf-8") as f:
        universe = json.load(f)
    uni_map = {
        u["ticker"]: u
        for u in universe
        if isinstance(u, dict) and u.get("ticker")
    }

    rows = []
    for ticker, u in uni_map.items():
        stock = load_stock(ticker)
        if not stock:
            continue

        history = _clean_history(stock.get("chartHistory") or [])
        if len(history) < 30:
            continue

        closes = [h["close"] for h in history]
        volumes = [h["volume"] for h in history]

        tech = compute_tech_features(closes, volumes)
        static = extract_static(stock, u)

        feat = {**tech, **{k: static.get(k) for k in STATIC_FEATURES}}
        rows.append({"ticker": ticker, **feat})

    if not rows:
        print("Keine gültigen Titel gefunden")
        sys.exit(1)

    df = pd.DataFrame(rows)
    for col in FEATURE_COLS:
        if col not in df.columns:
            df[col] = np.nan

    for col in CAT_COLS:
        if col in df.columns and df[col].dtype == object:
            df[col] = df[col].fillna("Unknown").astype("category")

    X = df[FEATURE_COLS]
    preds = model.predict(X)

    df["ml_score"] = preds
    # Rank 1 = bestes Signal (höchster predicted excess return)
    df["ml_rank"] = df["ml_score"].rank(ascending=False, method="min").astype(int)
    df["ml_pct"] = df["ml_score"].rank(pct=True)

    # Ausgabe
    out = {
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "horizonDays": HORIZON_DAYS,
        "n": len(df),
        "scores": {},
    }

    for _, row in df.iterrows():
        out["scores"][row["ticker"]] = {
            "score": round(float(row["ml_score"]), 6),
            "rank": int(row["ml_rank"]),
            "percentile": round(float(row["ml_pct"]), 4),
        }

    with open(SCORES_FILE, "w", encoding="utf-8") as f:
        json.dump(out, f, indent=2)

    print(f"Scores geschrieben: {SCORES_FILE} ({len(df)} Titel)")
    print("\nTop 10 nach ML-Score:")
    top = df.nlargest(10, "ml_score")[["ticker", "ml_score", "ml_rank"]]
    print(top.to_string(index=False))


if __name__ == "__main__":
    main()
