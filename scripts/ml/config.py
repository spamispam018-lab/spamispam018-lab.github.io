"""
scripts/ml/config.py
Konfiguration für das ML-Ranking-Modell.

Version 2 (2026-12-08):
- Nur point-in-time technische Features (kein Lookahead durch heutige Fundamentaldaten)
- Gemeinsamer Snapshot-Kalender, Purge-Gap zwischen Train/Validierung/Test
- Evaluation pro Snapshot-Datum (IC, Decile-Spread) inkl. Momentum-Baselines
"""

from pathlib import Path

# Pfade
ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT / "data"
ML_DIR = ROOT / "data" / "ml"
MODEL_DIR = ROOT / "scripts" / "ml" / "models"

# Label
HORIZON_DAYS = 21          # Handelstage (auf dem gemeinsamen Kalender)
PURGE_DAYS = 21            # Lücke zwischen Train-Ende und Validierungs-/Test-Start (>= HORIZON_DAYS)
MIN_HISTORY_DAYS = 64      # Mindestanzahl eigener Kurse vor einem Snapshot (für 63-Tage-Features)

# Gemeinsamer Kalender / Snapshots
CALENDAR_MIN_STOCKS = 200  # Kalendertag nur, wenn >= so viele Aktien an dem Tag einen Kurs haben
SNAPSHOT_EVERY_N_DAYS = 5  # alle 5 Handelstage des gemeinsamen Kalenders ein Snapshot
MIN_STOCKS_PER_DATE = 200  # Snapshot nur behalten, wenn >= so viele Aktien gültige Features + Label haben
MAX_STALE_DAYS = 4         # Letzter Kurs einer Aktie darf max. so viele Kalendertage vor dem Snapshot liegen

# Lookahead-Schutz: Fundamental-/Analystenwerte liegen nur als HEUTIGER Stand vor.
# Auf historische Snapshots kopiert wären sie Lookahead -> standardmäßig AUS.
USE_STATIC_FEATURES = False
STATIC_FEATURES = [
    "pe", "forwardPe", "peg", "profitMargins", "returnOnEquity", "roa",
    "debtToEquity", "debtToEbitda", "revGrowth", "dividendYield",
    "marketCap", "analystCount", "buyPct", "upside", "upsideLow", "upsideHigh",
]

# Technisch aus der eigenen Preisreihe berechnete Features (nur Kurse bis zum Snapshot-Tag)
TECH_FEATURE_NAMES = [
    "ret_5d", "ret_10d", "ret_21d", "ret_63d",
    "ret_63d_skip21",      # Return von t-63 bis t-21
    "vol_21d", "vol_63d",
    "rsi_14",
    "range_pos_63",
    "dist_high_63",
    "dist_low_63",
    "sma50_dist",
    "max_ret_21",          # größter Tagesreturn der letzten 21 Tage
    "volume_ratio_5_21",   # Ø Volumen 5 Tage / Ø 21 Tage
    "mom_quality",
]

# Nur für Baselines (nicht im Modell, braucht ~1 Jahr Historie)
BASELINE_EXTRA = ["mom_12_1"]
BASELINES = ["ret_21d", "ret_63d", "mom_12_1"]


def model_features() -> list[str]:
    return TECH_FEATURE_NAMES + (STATIC_FEATURES if USE_STATIC_FEATURES else [])


# Features pro Snapshot-Datum in Perzentil-Ränge (0..1) umwandeln
RANK_TRANSFORM = True
# Trainingsziel: Perzentil-Rang des Excess Returns pro Datum (robust gegen Ausreißer)
TARGET = "target_rank"     # Alternative: "excess_ret"

# Walk-forward
N_TEST_FOLDS = 4
INITIAL_TRAIN_FRAC = 0.5   # Anteil der Snapshot-Daten vor dem ersten Test-Fold
VAL_SNAPSHOTS = 8          # Validierungsfenster (Snapshots) am Ende des Trainingszeitraums

# LightGBM
LGBM_PARAMS = {
    "objective": "regression",
    "metric": "l2",
    "boosting_type": "gbdt",
    "num_leaves": 15,
    "max_depth": 5,
    "learning_rate": 0.02,
    "min_data_in_leaf": 300,
    "feature_fraction": 0.7,
    "bagging_fraction": 0.7,
    "bagging_freq": 1,
    "lambda_l2": 10.0,
    "verbosity": -1,
    "n_jobs": -1,
    "seed": 42,
    "deterministic": True,
    "force_row_wise": True,
}

N_ESTIMATORS = 1500
EARLY_STOPPING_ROUNDS = 150
MIN_ROUNDS = 50            # Untergrenze, falls Early Stopping sehr früh stoppt (wird im Summary vermerkt)

# Output
SCORES_FILE = ML_DIR / "ml_scores.json"
DATASET_FILE = ML_DIR / "dataset.parquet"
MODEL_FILE = MODEL_DIR / "lgbm_ranker.txt"
FEATURE_IMPORTANCE_FILE = ML_DIR / "feature_importance.json"
TRAIN_SUMMARY_FILE = ML_DIR / "train_summary.json"
