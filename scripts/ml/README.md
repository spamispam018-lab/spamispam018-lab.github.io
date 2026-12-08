# ML Ranking Pipeline

Tägliches Cross-Sectional Ranking-Modell (LightGBM) auf 21-Tage Excess Return.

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

## Label

- **Horizon**: 21 Handelstage
- **Target**: Excess Return = Aktien-Return − Median-Return des Universums am gleichen Tag

## Nächste Schritte

- GitHub Action für tägliches `predict.py` (nach dem Marktdaten-Update)
- Integration der Scores in den Screener (Sortierung / Filter "ML-Score")
- Mehr Features (Sektor-relativ, News-Sentiment, etc.)
- Hyperparameter-Tuning
