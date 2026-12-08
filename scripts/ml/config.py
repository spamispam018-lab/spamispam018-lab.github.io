"""
scripts/ml/config.py
Konfiguration für das ML-Ranking-Modell.
"""

from pathlib import Path

# Pfade
ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT / "data"
ML_DIR = ROOT / "data" / "ml"
MODEL_DIR = ROOT / "scripts" / "ml" / "models"

# Label
HORIZON_DAYS = 21          # ~1 Monat Handelstage
MIN_HISTORY_DAYS = 60      # Mindestlänge chartHistory für Snapshot

# Dataset-Bau
SNAPSHOT_EVERY_N_DAYS = 5  # alle 5 Handelstage ein Snapshot (überlappend)
MIN_STOCKS_PER_DATE = 80   # sonst Datum verwerfen

# Features die aus dem aktuellen Universe / Stock-JSON kommen (quasi-statisch)
STATIC_FEATURES = [
    "pe", "forwardPe", "peg", "profitMargins", "returnOnEquity", "roa",
    "debtToEquity", "debtToEbitda", "revGrowth", "dividendYield",
    "marketCap", "analystCount", "buyPct", "upside", "upsideLow", "upsideHigh",
]

# Technisch aus Preisreihe berechnete Features (point-in-time sauber)
TECH_FEATURE_NAMES = [
    "ret_5d", "ret_10d", "ret_21d", "ret_63d",
    "vol_21d", "vol_63d",
    "rsi_14",
    "range_pos_63",
    "dist_high_63",
    "dist_low_63",
    "volume_ratio_21",
    "mom_quality",
]

# LightGBM
LGBM_PARAMS = {
    "objective": "regression",
    "metric": "rmse",
    "boosting_type": "gbdt",
    "num_leaves": 48,
    "learning_rate": 0.05,
    "feature_fraction": 0.85,
    "bagging_fraction": 0.8,
    "bagging_freq": 5,
    "min_child_samples": 50,
    "verbosity": -1,
    "n_jobs": -1,
    "seed": 42,
}

N_ESTIMATORS = 400
EARLY_STOPPING_ROUNDS = 50

# Output
SCORES_FILE = ML_DIR / "ml_scores.json"
DATASET_FILE = ML_DIR / "dataset.parquet"
MODEL_FILE = MODEL_DIR / "lgbm_ranker.txt"
FEATURE_IMPORTANCE_FILE = ML_DIR / "feature_importance.json"
