#!/usr/bin/env python3
"""
scripts/ml/train_ranking.py

Walk-forward Training eines LightGBM-Modells (Version 2).

- Nur point-in-time Features (siehe config.model_features())
- Purge-Gap (PURGE_DAYS Handelstage) zwischen Train-Ende und Validierungs-Start
  sowie zwischen Validierungs-/Train-Ende und Test-Start (Label-Horizont überlappt nie)
- Early Stopping NUR auf einem eigenen Validierungsfenster am Ende des Trainingszeitraums
  (Metrik: mittlerer Spearman-IC pro Snapshot-Datum), nie auf dem Test-Fold
- Evaluation pro Snapshot-Datum: IC, IC-Std, IR, % positive Tage, Top-minus-Bottom-Decile-Spread
- Baselines (ret_21d, ret_63d, mom_12_1) auf exakt denselben Test-Daten
- Finales Modell auf allen Daten, Anzahl Runden aus dem Validierungsfenster

Ausgaben: scripts/ml/models/lgbm_ranker.txt, data/ml/feature_importance.json, data/ml/train_summary.json
"""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import lightgbm as lgb
from scipy.stats import spearmanr

sys.path.insert(0, str(Path(__file__).resolve().parent))
from config import (  # noqa: E402
    DATASET_FILE, MODEL_DIR, MODEL_FILE, FEATURE_IMPORTANCE_FILE, ML_DIR, TRAIN_SUMMARY_FILE,
    LGBM_PARAMS, N_ESTIMATORS, EARLY_STOPPING_ROUNDS, MIN_ROUNDS,
    HORIZON_DAYS, PURGE_DAYS, N_TEST_FOLDS, INITIAL_TRAIN_FRAC, VAL_SNAPSHOTS,
    RANK_TRANSFORM, TARGET, BASELINES, USE_STATIC_FEATURES, SNAPSHOT_EVERY_N_DAYS,
    model_features,
)
from build_dataset import rank_by_date  # noqa: E402

FEATURES = model_features()
MIN_ROWS_PER_DATE_EVAL = 50


# ---------------------------------------------------------------------------
# Metriken pro Datum
# ---------------------------------------------------------------------------

def per_date_metrics(df: pd.DataFrame, score_col: str, label_col: str = "excess_ret") -> pd.DataFrame:
    rows = []
    for date, g in df.groupby("date"):
        g = g[[score_col, label_col]].dropna()
        if len(g) < MIN_ROWS_PER_DATE_EVAL:
            continue
        ic = spearmanr(g[score_col], g[label_col])[0]
        q = g[score_col].rank(pct=True, method="first")
        top = g.loc[q > 0.9, label_col].mean()
        bot = g.loc[q <= 0.1, label_col].mean()
        rows.append({"date": date, "ic": float(ic), "spread": float(top - bot),
                     "top": float(top), "bottom": float(bot), "n": int(len(g))})
    return pd.DataFrame(rows)


def summarize(m: pd.DataFrame) -> dict:
    if m.empty:
        return {"n_dates": 0}
    ic = m["ic"]
    std = float(ic.std(ddof=1)) if len(ic) > 1 else float("nan")
    return {
        "n_dates": int(len(m)),
        "mean_ic": float(ic.mean()),
        "ic_std": std,
        "ir": float(ic.mean() / std) if std and std > 0 else float("nan"),
        "pct_pos": float((ic > 0).mean()),
        "mean_spread": float(m["spread"].mean()),
        "mean_top": float(m["top"].mean()),
        "mean_bottom": float(m["bottom"].mean()),
        "avg_n": float(m["n"].mean()),
    }


def make_ic_feval(dates: np.ndarray, labels: np.ndarray):
    """LightGBM-Eval: mittlerer Spearman-IC pro Datum (höher = besser)."""
    groups = [np.where(dates == d)[0] for d in np.unique(dates)]

    def feval(preds, _data):
        ics = []
        for idx in groups:
            if len(idx) >= MIN_ROWS_PER_DATE_EVAL:
                p = preds[idx]
                if np.all(p == p[0]):
                    ics.append(0.0)
                    continue
                ics.append(spearmanr(p, labels[idx])[0])
        return "mean_date_ic", float(np.nanmean(ics)) if ics else 0.0, True

    return feval


def fit_with_validation(train: pd.DataFrame, val: pd.DataFrame):
    params = dict(LGBM_PARAMS)
    params["metric"] = "None"
    dtrain = lgb.Dataset(train[FEATURES], label=train[TARGET], free_raw_data=False)
    dval = lgb.Dataset(val[FEATURES], label=val[TARGET], reference=dtrain, free_raw_data=False)
    feval = make_ic_feval(val["date"].values, val["excess_ret"].values)
    model = lgb.train(
        params, dtrain, num_boost_round=N_ESTIMATORS, valid_sets=[dval], valid_names=["val"],
        feval=feval,
        callbacks=[lgb.early_stopping(EARLY_STOPPING_ROUNDS, verbose=False), lgb.log_evaluation(0)],
    )
    best = int(model.best_iteration or model.current_iteration())
    val_ic = float(model.best_score["val"]["mean_date_ic"]) if model.best_score else float("nan")
    rounds = max(best, MIN_ROUNDS)
    if rounds != best:
        # Early Stopping hat sehr früh gestoppt -> Untergrenze MIN_ROUNDS (im Summary sichtbar)
        model = lgb.train(params, dtrain, num_boost_round=rounds)
    return model, best, rounds, val_ic


def split_dates(snap: pd.DataFrame, end_pos_exclusive: int):
    """Train/Val-Daten so wählen, dass Label-Fenster nicht in [end_pos_exclusive, ...) reichen."""
    pool = snap[snap["cal_pos"] + PURGE_DAYS < end_pos_exclusive]
    val = pool.tail(VAL_SNAPSHOTS)
    val_start = int(val["cal_pos"].iloc[0])
    train = pool[pool["cal_pos"] + PURGE_DAYS < val_start]
    return train["date"].tolist(), val["date"].tolist()


def fmt(x, pct=False):
    if x is None or (isinstance(x, float) and np.isnan(x)):
        return "   n/a"
    return f"{x*100:6.2f}%" if pct else f"{x:7.4f}"


def main():
    print("=== ML Ranking Trainer v2 (purged walk-forward) ===")
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    ML_DIR.mkdir(parents=True, exist_ok=True)
    if PURGE_DAYS < HORIZON_DAYS:
        print("FEHLER: PURGE_DAYS muss >= HORIZON_DAYS sein")
        sys.exit(1)
    if not DATASET_FILE.exists():
        print(f"Dataset fehlt: {DATASET_FILE}\nBitte zuerst: python scripts/ml/build_dataset.py")
        sys.exit(1)

    raw = pd.read_parquet(DATASET_FILE)
    raw = raw.dropna(subset=["excess_ret", TARGET]).copy()
    for col in FEATURES:
        if col not in raw.columns:
            raw[col] = np.nan
    df = rank_by_date(raw, FEATURES) if RANK_TRANSFORM else raw.copy()
    # Baselines immer auf Rohwerten (Rang ist für Spearman ohnehin egal)
    for b in BASELINES:
        df[f"base_{b}"] = raw[b] if b in raw.columns else np.nan

    snap = df[["date", "cal_pos"]].drop_duplicates().sort_values("cal_pos").reset_index(drop=True)
    n_dates = len(snap)
    print(f"Dataset: {len(df):,} Zeilen, {df['ticker'].nunique()} Ticker, {n_dates} Snapshots "
          f"({snap['date'].iloc[0]} → {snap['date'].iloc[-1]})")
    print(f"Features ({len(FEATURES)}), Rank-Transform={RANK_TRANSFORM}, Target={TARGET}, "
          f"statische Features={'AN' if USE_STATIC_FEATURES else 'AUS'}")
    print(f"Purge {PURGE_DAYS} Handelstage, Validierung {VAL_SNAPSHOTS} Snapshots, "
          f"Horizont {HORIZON_DAYS}")

    first_test = int(n_dates * INITIAL_TRAIN_FRAC)
    test_idx = np.array_split(np.arange(first_test, n_dates), N_TEST_FOLDS)

    fold_info, test_parts = [], []
    for k, idx in enumerate(test_idx, start=1):
        if len(idx) == 0:
            continue
        test_dates = snap.loc[idx, "date"].tolist()
        test_start_pos = int(snap.loc[idx[0], "cal_pos"])
        train_dates, val_dates = split_dates(snap, test_start_pos)
        train = df[df["date"].isin(train_dates)]
        val = df[df["date"].isin(val_dates)]
        test = df[df["date"].isin(test_dates)].copy()

        model, best, rounds, val_ic = fit_with_validation(train, val)
        test["model"] = model.predict(test[FEATURES])
        test["fold"] = k
        test_parts.append(test)

        m = summarize(per_date_metrics(test, "model"))
        fi = {
            "fold": k,
            "train": [train_dates[0], train_dates[-1], len(train_dates), int(len(train))],
            "val": [val_dates[0], val_dates[-1], len(val_dates)],
            "test": [test_dates[0], test_dates[-1], len(test_dates)],
            "best_iteration": best, "rounds_used": rounds, "val_ic": val_ic,
            "model": m,
            "baselines": {b: summarize(per_date_metrics(test, f"base_{b}")) for b in BASELINES},
        }
        fold_info.append(fi)
        print(f"Fold {k}: Train {train_dates[0]}→{train_dates[-1]} ({len(train_dates)} Snap) | "
              f"Val {val_dates[0]}→{val_dates[-1]} | Test {test_dates[0]}→{test_dates[-1]} "
              f"({len(test_dates)} Snap) | Bäume best={best} genutzt={rounds} | Val-IC={val_ic:.4f} | "
              f"Test-IC={fmt(m.get('mean_ic'))} Spread={fmt(m.get('mean_spread'), True)} | "
              + " ".join(f"{b}:{fmt(fi['baselines'][b].get('mean_ic'))}" for b in BASELINES))

    oos = pd.concat(test_parts, ignore_index=True)
    overall = {"model": summarize(per_date_metrics(oos, "model"))}
    for b in BASELINES:
        overall[b] = summarize(per_date_metrics(oos, f"base_{b}"))

    print("\n=== Out-of-Sample (alle Test-Daten, Kennzahlen pro Datum gemittelt) ===")
    print(f"{'Signal':<10} {'Tage':>5} {'Mean IC':>8} {'IC Std':>8} {'IR':>8} {'%pos':>8} {'Spread':>8}")
    for name, s in overall.items():
        if s.get("n_dates", 0) == 0:
            print(f"{name:<10} keine Daten")
            continue
        print(f"{name:<10} {s['n_dates']:>5} {fmt(s['mean_ic']):>8} {fmt(s['ic_std']):>8} "
              f"{fmt(s['ir']):>8} {fmt(s['pct_pos'], True):>8} {fmt(s['mean_spread'], True):>8}")

    # ---------------- Finales Modell ----------------
    print("\nFinales Modell: Runden aus Validierungsfenster am Ende, dann Training auf allen Daten...")
    end_pos = int(snap["cal_pos"].iloc[-1]) + PURGE_DAYS + 1
    train_dates, val_dates = split_dates(snap, end_pos)
    tr = df[df["date"].isin(train_dates)]
    va = df[df["date"].isin(val_dates)]
    _, best_final, _, val_ic_final = fit_with_validation(tr, va)
    scale = len(df) / max(len(tr), 1)
    final_rounds = max(MIN_ROUNDS, int(round(best_final * scale)))
    params = dict(LGBM_PARAMS)
    params["metric"] = "None"
    final_model = lgb.train(params, lgb.Dataset(df[FEATURES], label=df[TARGET]),
                            num_boost_round=final_rounds)
    final_model.save_model(str(MODEL_FILE))
    print(f"Val {val_dates[0]}→{val_dates[-1]}: best_iteration={best_final}, Val-IC={val_ic_final:.4f}; "
          f"finale Runden={final_rounds} (skaliert x{scale:.2f}); Bäume={final_model.num_trees()}")
    print(f"Modell gespeichert: {MODEL_FILE}")

    imp = final_model.feature_importance(importance_type="gain")
    imp_dict = {f: float(v) for f, v in sorted(zip(FEATURES, imp), key=lambda x: -x[1])}
    with open(FEATURE_IMPORTANCE_FILE, "w", encoding="utf-8") as f:
        json.dump(imp_dict, f, indent=2)
    total = sum(imp_dict.values()) or 1.0
    print("\nFeature Importance (Gain):")
    for f_, v in imp_dict.items():
        print(f"  {f_:<18} {v:12.4f}  ({v/total*100:5.1f}%)")

    summary = {
        "version": 2,
        "trained_at": datetime.now(timezone.utc).isoformat(),
        "horizon_days": HORIZON_DAYS,
        "purge_days": PURGE_DAYS,
        "snapshot_every_n_days": SNAPSHOT_EVERY_N_DAYS,
        "target": TARGET,
        "rank_transform": RANK_TRANSFORM,
        "static_features": USE_STATIC_FEATURES,
        "features": FEATURES,
        "n_samples": int(len(df)),
        "n_tickers": int(df["ticker"].nunique()),
        "n_snapshots": int(n_dates),
        "date_range": [snap["date"].iloc[0], snap["date"].iloc[-1]],
        "oos": overall,
        "folds": fold_info,
        "final_model": {"best_iteration_val": best_final, "val_ic": val_ic_final,
                        "val_window": [val_dates[0], val_dates[-1]],
                        "rounds": final_rounds, "num_trees": int(final_model.num_trees())},
        # Kompatibilität mit v1-Feldern
        "mean_ic": overall["model"].get("mean_ic"),
        "mean_spread": overall["model"].get("mean_spread"),
        "n_folds": len(fold_info),
        "note": "IC-Reihen überlappen (21-Tage-Label, Snapshot alle 5 Tage) -> IR/%pos nicht unabhängig.",
    }
    with open(TRAIN_SUMMARY_FILE, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2, default=lambda o: None if isinstance(o, float) and np.isnan(o) else o)
    print(f"\nSummary: {TRAIN_SUMMARY_FILE}\nFertig.")


if __name__ == "__main__":
    main()
