#!/usr/bin/env python3
"""
scripts/ml/train_ranking.py

Walk-forward Training eines LightGBM-Regressors auf Excess Return.
Evaluiert Information Coefficient + Top/Bottom-Decile Performance.
Speichert Modell + Feature Importance.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import lightgbm as lgb
from scipy.stats import spearmanr

sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import (
    DATASET_FILE, MODEL_DIR, MODEL_FILE, FEATURE_IMPORTANCE_FILE, ML_DIR,
    LGBM_PARAMS, N_ESTIMATORS, EARLY_STOPPING_ROUNDS,
    TECH_FEATURE_NAMES, STATIC_FEATURES,
)

FEATURE_COLS = TECH_FEATURE_NAMES + STATIC_FEATURES


def information_coefficient(y_true, y_pred) -> float:
    if len(y_true) < 10:
        return np.nan
    corr, _ = spearmanr(y_true, y_pred)
    return float(corr) if not np.isnan(corr) else np.nan


def decile_spread(df: pd.DataFrame, pred_col: str = "pred", label_col: str = "excess_ret") -> dict:
    """Durchschnittlicher Excess Return Top-Decile minus Bottom-Decile."""
    df = df.dropna(subset=[pred_col, label_col]).copy()
    if len(df) < 50:
        return {"top": np.nan, "bottom": np.nan, "spread": np.nan}
    df["decile"] = pd.qcut(df[pred_col], 10, labels=False, duplicates="drop")
    top = df.loc[df["decile"] == df["decile"].max(), label_col].mean()
    bottom = df.loc[df["decile"] == df["decile"].min(), label_col].mean()
    return {"top": float(top), "bottom": float(bottom), "spread": float(top - bottom)}


def main():
    print("=== ML Ranking Trainer (Walk-Forward) ===")
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    ML_DIR.mkdir(parents=True, exist_ok=True)

    if not DATASET_FILE.exists():
        print(f"Dataset fehlt: {DATASET_FILE}")
        print("Bitte zuerst: python scripts/ml/build_dataset.py")
        sys.exit(1)

    df = pd.read_parquet(DATASET_FILE)
    print(f"Dataset geladen: {len(df):,} Zeilen")

    # Feature-Matrix vorbereiten
    for col in FEATURE_COLS:
        if col not in df.columns:
            df[col] = np.nan

    df = df.dropna(subset=["excess_ret"]).copy()
    df["date"] = pd.to_datetime(df["date"])
    dates = sorted(df["date"].unique())
    print(f"Zeitraum: {dates[0].date()} → {dates[-1].date()} ({len(dates)} Snapshot-Tage)")

    # Walk-forward: trainiere auf Vergangenheit, teste auf nächsten Block
    # Einfache Variante: 70% Train, dann rollierend
    n_dates = len(dates)
    train_end_idx = int(n_dates * 0.70)

    results = []
    all_preds = []

    # Mehrere Folds für robustere Schätzung
    fold_size = max(5, (n_dates - train_end_idx) // 4)

    for fold, start in enumerate(range(train_end_idx, n_dates, fold_size)):
        end = min(start + fold_size, n_dates)
        train_dates = dates[:start]
        test_dates = dates[start:end]

        if len(test_dates) == 0:
            break

        train = df[df["date"].isin(train_dates)]
        test = df[df["date"].isin(test_dates)]

        X_train = train[FEATURE_COLS]
        y_train = train["excess_ret"]
        X_test = test[FEATURE_COLS]
        y_test = test["excess_ret"]

        dtrain = lgb.Dataset(X_train, label=y_train)
        dval = lgb.Dataset(X_test, label=y_test, reference=dtrain)

        model = lgb.train(
            LGBM_PARAMS,
            dtrain,
            num_boost_round=N_ESTIMATORS,
            valid_sets=[dval],
            callbacks=[
                lgb.early_stopping(EARLY_STOPPING_ROUNDS, verbose=False),
                lgb.log_evaluation(0),
            ],
        )

        pred = model.predict(X_test)
        test = test.copy()
        test["pred"] = pred

        ic = information_coefficient(y_test, pred)
        dec = decile_spread(test)

        print(f"Fold {fold+1}: Test {test_dates[0].date()} → {test_dates[-1].date()} | "
              f"IC={ic:.4f} | Top-Decile={dec['top']*100:.2f}% | Spread={dec['spread']*100:.2f}%")

        results.append({"fold": fold+1, "ic": ic, **dec})
        all_preds.append(test[["date", "ticker", "excess_ret", "pred"]])

    if not results:
        print("Keine Folds möglich – zu wenig Daten.")
        sys.exit(1)

    # Zusammenfassung
    res_df = pd.DataFrame(results)
    print("\n=== Zusammenfassung Walk-Forward ===")
    print(f"Durchschnittlicher IC:     {res_df['ic'].mean():.4f}")
    print(f"Durchschnittlicher Spread: {res_df['spread'].mean()*100:.2f}% (Top - Bottom Decile)")

    # Finales Modell auf (fast) allen Daten trainieren
    print("\nTrainiere finales Modell auf allen Daten (mit kleinem Holdout)...")
    split = int(n_dates * 0.85)
    train_final = df[df["date"].isin(dates[:split])]
    val_final = df[df["date"].isin(dates[split:])]

    dtrain = lgb.Dataset(train_final[FEATURE_COLS], label=train_final["excess_ret"])
    dval = lgb.Dataset(val_final[FEATURE_COLS], label=val_final["excess_ret"], reference=dtrain)

    final_model = lgb.train(
        LGBM_PARAMS,
        dtrain,
        num_boost_round=N_ESTIMATORS,
        valid_sets=[dval],
        callbacks=[
            lgb.early_stopping(EARLY_STOPPING_ROUNDS, verbose=False),
            lgb.log_evaluation(0),
        ],
    )

    final_model.save_model(str(MODEL_FILE))
    print(f"Modell gespeichert: {MODEL_FILE}")

    # Feature Importance
    imp = final_model.feature_importance(importance_type="gain")
    imp_df = pd.DataFrame({"feature": FEATURE_COLS, "importance": imp}).sort_values("importance", ascending=False)
    imp_dict = imp_df.set_index("feature")["importance"].to_dict()

    with open(FEATURE_IMPORTANCE_FILE, "w", encoding="utf-8") as f:
        json.dump(imp_dict, f, indent=2)
    print(f"Feature Importance: {FEATURE_IMPORTANCE_FILE}")
    print("\nTop 10 Features:")
    print(imp_df.head(10).to_string(index=False))

    # Kurze OOS-Zusammenfassung speichern
    summary = {
        "mean_ic": float(res_df["ic"].mean()),
        "mean_spread": float(res_df["spread"].mean()),
        "n_folds": len(results),
        "n_samples": len(df),
        "n_tickers": int(df["ticker"].nunique()),
        "horizon_days": 21,
        "trained_at": pd.Timestamp.utcnow().isoformat(),
    }
    with open(ML_DIR / "train_summary.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    print("\nFertig.")


if __name__ == "__main__":
    main()
