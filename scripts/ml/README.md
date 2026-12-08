# ML Ranking Pipeline

Tägliches Cross-Sectional Ranking-Modell (LightGBM) auf 21-Tage Excess Return (v2: ohne Lookahead, purged walk-forward).

## Struktur

```
scripts/ml/
├── config.py           # Horizont, Features, Hyperparameter
├── build_dataset.py    # Baut Panel aus chartHistory + Universe
├── train_ranking.py    # Walk-forward Training + Evaluation
├── predict.py          # Tägliche Inference → data/ml/ml_scores.json
└── models/             # Gespeichertes LightGBM-Modell
```

## Schnellstart (lokal)

```bash
# Abhängigkeiten
pip install lightgbm pandas pyarrow numpy scipy scikit-learn

# 1. Dataset bauen (dauert je nach Anzahl Ticker 1–3 Min)
python scripts/ml/build_dataset.py

# 2. Modell trainieren + evaluieren
python scripts/ml/train_ranking.py

# 3. Aktuelle Scores erzeugen
python scripts/ml/predict.py
```

Danach liegt `data/ml/ml_scores.json` bereit.

## Label & Validierung (v2)

- **Horizon**: 21 Handelstage auf einem gemeinsamen Kalender (Tage mit >= 200 Aktien mit Kurs)
- **Target**: Perzentil-Rang des Excess Returns (Aktien-Return − Median des Universums am Snapshot)
- **Features**: nur technische, point-in-time aus `chartHistory` (Rang pro Datum).
  Fundamental-/Analystenwerte liegen nur als heutiger Stand vor -> `USE_STATIC_FEATURES = False` (Lookahead).
- **Walk-forward**: 4 Test-Folds, 21 Tage Purge vor Validierung und Test, Early Stopping nur auf dem
  Validierungsfenster (mittlerer IC pro Datum). Baselines ret_21d, ret_63d, mom_12_1 auf denselben Test-Daten.
- Kennzahlen stehen in `data/ml/train_summary.json` (Feld `oos`).

## Nächste Schritte

- Point-in-time Fundamentaldaten (historische Quartalswerte) statt heutiger Werte
- Längere Historie (z. B. Wochenkurse aus `data/long/`) für mehr Snapshots
- Integration der Scores in den Screener erst bei stabil positivem Out-of-Sample-IC
