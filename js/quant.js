/**
 * js/quant.js
 * Gemeinsame Kennzahlen-Mathematik für Risiko-Tab und Strategie-Backtest:
 * Renditen, Volatilität, Drawdown, VaR/CVaR, Sharpe/Sortino, Beta,
 * Indikatoren (SMA, RSI) und die Backtest-Engine für Einzelaktien-Strategien.
 *
 * Alles läuft lokal im Browser auf den vorhandenen Kursdaten (chartHistory / long/*.json).
 */

window.App = window.App || {};

window.App.Quant = (function () {
  'use strict';

  var TD = 252;       // Handelstage pro Jahr
  var RF = 0.02;      // Risikofreier Zins für Sharpe/Sortino (wie im Screener-Backtest)

  /* ---------- Datenfrequenz (Tages- oder Wochenkurse) ---------- */
  // Zeit-Parameter der Strategien werden immer in Handelstagen angegeben und bei Wochen-/Monatskursen umgerechnet.
  var DAY_KEYS = {
    sma_cross: ['fast', 'slow'], price_sma: ['n'], rsi_revert: ['n'], breakout: ['up', 'down'], momentum: ['n'],
    ema_cross: ['fast', 'slow'], macd: ['fast', 'slow', 'signal'], bollinger: ['n'], dip_trend: ['trend', 'n', 'exit'],
    sma_band: ['n'], high52: ['look'], trailing: ['n'],
    vwap_trend: ['n'], vwap_dip: ['trend', 'n'], obv_trend: ['n']
  };
  DAY_KEYS.breakout.push('obv');
  DAY_KEYS.momentum.push('obv');

  /** Perioden pro Jahr aus dem Datumsabstand: 252 (täglich), 52 (wöchentlich), 12 (monatlich). */
  function periodsPerYear(hist) {
    if (!hist || hist.length < 3) return TD;
    var gaps = [];
    for (var i = 1; i < hist.length; i++) {
      gaps.push((new Date(hist[i].date + 'T00:00:00') - new Date(hist[i - 1].date + 'T00:00:00')) / 86400000);
    }
    gaps.sort(function (a, b) { return a - b; });
    var med = gaps[Math.floor(gaps.length / 2)];
    return med <= 4 ? TD : (med <= 10 ? 52 : 12);
  }

  /** Rechnet Tage-Parameter in Balken der vorhandenen Frequenz um (Tageskurse: unverändert). */
  function scaleParams(type, p, ppy) {
    if (!ppy || ppy >= TD) return p;
    var o = {}, k;
    for (k in p) o[k] = p[k];
    (DAY_KEYS[type] || []).forEach(function (key) {
      if (o[key] != null && o[key] > 0) o[key] = Math.max(2, Math.round(o[key] * ppy / TD));   // 0 = Schalter aus
    });
    if (o.fast != null && o.slow != null && o.fast >= o.slow) o.slow = o.fast + 1;
    return o;
  }

  /* ---------- Grundlagen ---------- */
  function mean(a) {
    if (!a.length) return 0;
    var s = 0;
    for (var i = 0; i < a.length; i++) s += a[i];
    return s / a.length;
  }

  function std(a) {                                  // Stichproben-Standardabweichung
    if (a.length < 2) return 0;
    var m = mean(a), s = 0;
    for (var i = 0; i < a.length; i++) s += (a[i] - m) * (a[i] - m);
    return Math.sqrt(s / (a.length - 1));
  }

  function quantile(sortedAsc, q) {
    if (!sortedAsc.length) return 0;
    var pos = (sortedAsc.length - 1) * q;
    var lo = Math.floor(pos), hi = Math.ceil(pos);
    return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (pos - lo);
  }

  /** Bereinigt eine Kurshistorie: gültige Punkte, aufsteigend nach Datum, ohne Duplikate. */
  function cleanHistory(hist) {
    var seen = {}, out = [];
    (hist || []).forEach(function (p) {
      if (!p || !p.date || !(Number(p.close) > 0) || seen[p.date]) return;
      seen[p.date] = true;
      var o = { date: p.date, close: Number(p.close) };
      if (Number(p.volume) > 0) o.volume = Number(p.volume);
      out.push(o);
    });
    out.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    return out;
  }

  /** Schneidet die letzten `years` Jahre aus einer (bereinigten) Historie. null = alles. */
  function sliceYears(hist, years) {
    if (!years || !hist.length) return hist;
    // Liegen zusätzlich Tageskurse vor, die den Zeitraum abdecken, sind sie genauer als die Wochenkurse der Langhistorie.
    if (hist.daily && hist.daily.length > 1 && spanYears(hist.daily) >= years - 0.05) hist = hist.daily;
    var last = new Date(hist[hist.length - 1].date + 'T00:00:00');
    last.setDate(last.getDate() - Math.round(years * 365.25));
    var cut = last.toISOString().slice(0, 10);
    var out = hist.filter(function (p) { return p.date >= cut; });
    return out.length > 1 ? out : hist;
  }

  /** Spannweite der Historie in Jahren. */
  function spanYears(hist) {
    if (hist.length < 2) return 0;
    var a = new Date(hist[0].date + 'T00:00:00'), b = new Date(hist[hist.length - 1].date + 'T00:00:00');
    return (b - a) / (365.25 * 86400000);
  }

  function returns(closes) {
    var out = [];
    for (var i = 1; i < closes.length; i++) out.push(closes[i] / closes[i - 1] - 1);
    return out;
  }

  function cagr(startVal, endVal, years) {
    if (!(startVal > 0) || !(endVal > 0) || !(years > 0.05)) return null;
    return Math.pow(endVal / startVal, 1 / years) - 1;
  }

  /* ---------- Risiko-Kennzahlen ---------- */
  function annualVol(rets, ppy) { return std(rets) * Math.sqrt(ppy || TD); }

  function sharpe(rets, ppy) {
    ppy = ppy || TD;
    var s = std(rets);
    return s > 0 ? (mean(rets) * ppy - RF) / (s * Math.sqrt(ppy)) : null;
  }

  function sortino(rets, ppy) {
    if (!rets.length) return null;
    ppy = ppy || TD;
    var dailyRf = RF / ppy, ss = 0;
    for (var i = 0; i < rets.length; i++) {
      var d = Math.min(0, rets[i] - dailyRf);
      ss += d * d;
    }
    var dd = Math.sqrt(ss / rets.length) * Math.sqrt(ppy);
    return dd > 0 ? (mean(rets) * ppy - RF) / dd : null;
  }

  /** Historischer Value at Risk: Verlust (positiv, als Anteil), der an (1-conf) der Tage überschritten wurde. */
  function varHist(rets, conf) {
    if (rets.length < 20) return null;
    var sorted = rets.slice().sort(function (a, b) { return a - b; });
    return Math.max(0, -quantile(sorted, 1 - conf));
  }

  /** Expected Shortfall (CVaR): Ø-Verlust an den Tagen, die schlechter als der VaR waren. */
  function cvarHist(rets, conf) {
    if (rets.length < 20) return null;
    var sorted = rets.slice().sort(function (a, b) { return a - b; });
    var q = quantile(sorted, 1 - conf);
    var tail = sorted.filter(function (r) { return r <= q; });
    return tail.length ? Math.max(0, -mean(tail)) : null;
  }

  /** Drawdown-Reihe in Prozent (≤ 0) plus Kennzahlen zum maximalen Drawdown. */
  function drawdown(closes, dates) {
    var peak = closes[0], peakIdx = 0, series = [], mdd = 0, mddPeak = 0, mddTrough = 0;
    for (var i = 0; i < closes.length; i++) {
      if (closes[i] > peak) { peak = closes[i]; peakIdx = i; }
      var dd = (closes[i] / peak - 1) * 100;
      series.push(dd);
      if (dd < mdd) { mdd = dd; mddPeak = peakIdx; mddTrough = i; }
    }
    var recovery = null;
    for (var j = mddTrough + 1; j < closes.length; j++) {
      if (closes[j] >= closes[mddPeak]) { recovery = dates[j]; break; }
    }
    return {
      series: series,
      maxDD: mdd,
      peakDate: dates[mddPeak],
      troughDate: dates[mddTrough],
      recoveryDate: recovery,
      current: series[series.length - 1] || 0
    };
  }

  /** Richtet zwei Historien nach gemeinsamen Datumsangaben aus und liefert deren Tagesrenditen. */
  function alignedReturns(histA, histB) {
    var mapB = {};
    histB.forEach(function (p) { mapB[p.date] = p.close; });
    var a = [], b = [];
    histA.forEach(function (p) {
      if (mapB[p.date] > 0) { a.push(p.close); b.push(mapB[p.date]); }
    });
    return { a: returns(a), b: returns(b), n: a.length };
  }

  /** Beta und Korrelation von Renditereihe a gegenüber b. */
  function betaCorr(ra, rb) {
    var n = Math.min(ra.length, rb.length);
    if (n < 30) return { beta: null, corr: null };
    ra = ra.slice(-n); rb = rb.slice(-n);
    var ma = mean(ra), mb = mean(rb), cov = 0, vb = 0, va = 0;
    for (var i = 0; i < n; i++) {
      cov += (ra[i] - ma) * (rb[i] - mb);
      vb += (rb[i] - mb) * (rb[i] - mb);
      va += (ra[i] - ma) * (ra[i] - ma);
    }
    if (vb === 0 || va === 0) return { beta: null, corr: null };
    return { beta: cov / vb, corr: cov / Math.sqrt(va * vb) };
  }

  /** Histogramm der Tagesrenditen (in %), Klassen symmetrisch um 0, Randklassen sammeln Ausreißer. */
  function histogram(rets, binWidth, halfBins) {
    var bins = [], counts = [];
    for (var k = -halfBins; k <= halfBins; k++) { bins.push(k * binWidth); counts.push(0); }
    rets.forEach(function (r) {
      var idx = Math.round((r * 100) / binWidth) + halfBins;
      idx = Math.max(0, Math.min(bins.length - 1, idx));
      counts[idx]++;
    });
    return { bins: bins, counts: counts };
  }

  /* ---------- Volumen ---------- */
  function volumesOf(hist) { return hist.map(function (h) { return h.volume > 0 ? h.volume : 0; }); }

  /** Volumendaten brauchbar? Mindestens 80 % der letzten 250 Kurse und 60 % aller Kurse mit Volumen. */
  function hasVolume(hist) {
    if (!hist || hist.length < 30) return false;
    var seg = hist.slice(-Math.min(hist.length, 250)), k = 0, all = 0;
    seg.forEach(function (h) { if (h.volume > 0) k++; });
    hist.forEach(function (h) { if (h.volume > 0) all++; });
    return k >= seg.length * 0.8 && all >= hist.length * 0.6;
  }

  /** On-Balance-Volume: Volumen an Plus-Tagen addiert, an Minus-Tagen abgezogen. */
  function obvSeries(closes, vols) {
    var out = new Array(closes.length);
    if (!closes.length) return out;
    out[0] = 0;
    for (var i = 1; i < closes.length; i++) {
      var v = vols && vols[i] > 0 ? vols[i] : 0;
      out[i] = out[i - 1] + (closes[i] > closes[i - 1] ? v : closes[i] < closes[i - 1] ? -v : 0);
    }
    return out;
  }

  /** Rollierender VWAP über n Kurse (Schlusskurs × Volumen; Tageshoch/-tief liegen nicht vor). */
  function rollingVwap(closes, vols, n) {
    var out = new Array(closes.length), spv = 0, sv = 0;
    for (var i = 0; i < closes.length; i++) {
      var v = vols && vols[i] > 0 ? vols[i] : 0;
      spv += closes[i] * v; sv += v;
      if (i >= n) {
        var vo = vols && vols[i - n] > 0 ? vols[i - n] : 0;
        spv -= closes[i - n] * vo; sv -= vo;
      }
      out[i] = (i >= n - 1 && sv > 0) ? spv / sv : null;
    }
    return out;
  }

  /** OBV über seinem Durchschnitt (n Kurse)? Je Index true/false; n = 0 -> immer true. */
  function obvConfirm(closes, vols, n) {
    var out = new Array(closes.length), i;
    if (!(n > 0)) { for (i = 0; i < closes.length; i++) out[i] = true; return out; }
    var ob = obvSeries(closes, vols), m = sma(ob, n);
    for (i = 0; i < closes.length; i++) out[i] = m[i] != null && ob[i] > m[i];
    return out;
  }

  /* ---------- Indikatoren ---------- */
  function sma(vals, n) {
    var out = new Array(vals.length), sum = 0;
    for (var i = 0; i < vals.length; i++) {
      sum += vals[i];
      if (i >= n) sum -= vals[i - n];
      out[i] = i >= n - 1 ? sum / n : null;
    }
    return out;
  }

  function rsi(vals, n) {                            // Wilder-Glättung
    var out = new Array(vals.length), gain = 0, loss = 0, i;
    for (i = 0; i < vals.length; i++) out[i] = null;
    if (vals.length <= n) return out;
    for (i = 1; i <= n; i++) {
      var d = vals[i] - vals[i - 1];
      if (d >= 0) gain += d; else loss -= d;
    }
    gain /= n; loss /= n;
    out[n] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    for (i = n + 1; i < vals.length; i++) {
      var dd = vals[i] - vals[i - 1];
      gain = (gain * (n - 1) + (dd > 0 ? dd : 0)) / n;
      loss = (loss * (n - 1) + (dd < 0 ? -dd : 0)) / n;
      out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    }
    return out;
  }

  /* ---------- Strategien ---------- */
  var STRATEGIES = {
    buyhold: {
      explain: "Du kaufst am Anfang und verkaufst nie. Das ist die Messlatte: Eine aktive Strategie ist nur dann interessant, wenn sie nach Kosten mehr Rendite bringt – oder bei ähnlicher Rendite deutlich kleinere Rückgänge (Drawdowns) hat.",
      label: 'Buy & Hold',
      desc: 'Einmal kaufen und halten – die Vergleichsbasis.',
      params: []
    },
    sma_cross: {
      explain: "SMA = einfacher gleitender Durchschnitt der letzten N Schlusskurse. <strong>Kauf</strong>, wenn der schnelle Durchschnitt (z. B. 50 Tage) den langsamen (z. B. 200 Tage) von unten kreuzt („Golden Cross“); <strong>Verkauf</strong>, wenn er ihn von oben kreuzt („Death Cross“). Stärke: folgt langen Trends und hält Phasen mit starken Kursverlusten oft teilweise fern. Schwäche: reagiert spät und erzeugt in Seitwärtsphasen viele Fehlsignale.",
      label: 'SMA-Crossover',
      desc: 'Long, solange der schnelle Durchschnitt über dem langsamen liegt (Golden/Death Cross).',
      params: [
        { key: 'fast', label: 'Schnell (Tage)', def: 50, min: 2, max: 400 },
        { key: 'slow', label: 'Langsam (Tage)', def: 200, min: 3, max: 600 }
      ]
    },
    price_sma: {
      explain: "<strong>Kauf</strong>, sobald der Schlusskurs über seinem gleitenden Durchschnitt liegt, <strong>Verkauf</strong>, sobald er darunter fällt. Der 200-Tage-Durchschnitt ist die verbreitete Trendlinie. Reagiert schneller als der Crossover (nur eine Linie), wechselt dafür öfter – das kostet Gebühren und bringt mehr Fehlsignale.",
      label: 'Kurs über SMA',
      desc: 'Long, solange der Schlusskurs über seinem gleitenden Durchschnitt liegt.',
      params: [{ key: 'n', label: 'SMA (Tage)', def: 200, min: 5, max: 600 }]
    },
    rsi_revert: {
      explain: "Der RSI (0–100) misst, wie stark die Kurse zuletzt gestiegen oder gefallen sind; unter 30 gilt eine Aktie als „überverkauft“. <strong>Kauf</strong>, wenn der RSI unter die Kauf-Schwelle fällt, <strong>Verkauf</strong>, wenn er über die Verkaufs-Schwelle steigt. Das ist eine Gegenstrategie: Sie setzt auf die Rückkehr zum Mittelwert. Stärke: passt zu Seitwärtsmärkten. Schwäche: In anhaltenden Abwärtstrends kauft sie zu früh („fallendes Messer“), und oft ist sie lange gar nicht investiert.",
      label: 'RSI Mean-Reversion',
      desc: 'Kauft überverkaufte Phasen (RSI unter Kauf-Schwelle), verkauft bei Erholung (RSI über Verkaufs-Schwelle).',
      params: [
        { key: 'n', label: 'RSI-Periode', def: 14, min: 2, max: 60 },
        { key: 'lo', label: 'Kaufen unter', def: 30, min: 5, max: 50 },
        { key: 'hi', label: 'Verkaufen über', def: 55, min: 40, max: 95 }
      ]
    },
    breakout: {
      explain: "Donchian-Kanal: <strong>Kauf</strong> bei einem neuen Schlusshoch der letzten N Tage (Ausbruch), <strong>Verkauf</strong> bei einem neuen Schlusstief der letzten M Tage. Klassische Trendfolge (nach diesem Muster handelten auch die „Turtle Traders“). Stärke: erwischt große Trends. Schwäche: viele kleine Verluste bei falschen Ausbrüchen, und der Einstieg erfolgt erst nach einem deutlichen Anstieg. <strong>Volumen-Bestätigung</strong> (optional): Gekauft wird nur, wenn auch das On-Balance-Volume (OBV) über seinem Durchschnitt liegt, also echter Kaufdruck hinter dem Ausbruch steht. Das filtert Fehlausbrüche ohne Volumen heraus.",
      label: 'Breakout (Donchian)',
      desc: 'Kauft bei neuem N-Tage-Schlusshoch, verkauft bei neuem M-Tage-Schlusstief.',
      params: [
        { key: 'up', label: 'Einstieg: Hoch (Tage)', def: 55, min: 5, max: 300 },
        { key: 'down', label: 'Ausstieg: Tief (Tage)', def: 20, min: 3, max: 200 },
        { key: 'obv', label: 'Volumen-Bestätigung: OBV-Fenster (Tage, 0 = aus)', def: 0, min: 0, max: 200, volume: true }
      ]
    },
    momentum: {
      explain: "Idee: Was zuletzt gestiegen ist, steigt tendenziell noch eine Weile weiter. Die Strategie ist <strong>investiert</strong>, solange die Rendite der letzten N Tage (126 Tage ≈ 6 Monate) positiv ist, sonst in Cash. Stärke: einfach und meidet längere Abwärtsphasen. Schwäche: reagiert mit Verzögerung auf Trendwenden und kann bei schnellen Umschwüngen zweimal verlieren. <strong>Volumen-Bestätigung</strong> (optional): investiert nur, wenn zusätzlich das On-Balance-Volume (OBV) über seinem Durchschnitt liegt.",
      label: 'Momentum',
      desc: 'Long, solange die Rendite der letzten N Tage positiv ist.',
      params: [
        { key: 'n', label: 'Rückblick (Tage)', def: 126, min: 10, max: 400 },
        { key: 'obv', label: 'Volumen-Bestätigung: OBV-Fenster (Tage, 0 = aus)', def: 0, min: 0, max: 200, volume: true }
      ]
    },
    ema_cross: {
      explain: "Der EMA (exponentieller gleitender Durchschnitt) gewichtet neuere Kurse stärker als ältere und reagiert dadurch schneller als der SMA. <strong>Kauf</strong>, wenn der schnelle EMA über den langsamen steigt, <strong>Verkauf</strong>, wenn er darunter fällt. Stärke: früherer Einstieg bei Trendwenden. Schwäche: Mehr Fehlsignale und mehr Trades als beim SMA, vor allem in Seitwärtsphasen.",
      label: "EMA-Crossover",
      desc: "Wie der SMA-Crossover, aber mit exponentiellen Durchschnitten, die neuere Kurse stärker gewichten.",
      params: [
        { key: "fast", label: "Schnell (Tage)", def: 12, min: 2, max: 300 },
        { key: "slow", label: "Langsam (Tage)", def: 26, min: 3, max: 500 }
      ]
    },
    macd: {
      explain: "MACD = EMA(schnell) minus EMA(langsam), meist 12 und 26 Tage; die Signallinie ist ein EMA des MACD (meist 9 Tage). <strong>Long</strong>, solange der MACD über der Signallinie liegt, sonst Cash. Er misst Richtung und Stärke des Trends. Stärke: erkennt Trendwechsel relativ früh. Schwäche: viele Wechsel in Seitwärtsmärkten, Signale kommen oft nach dem Großteil der Bewegung.",
      label: "MACD-Signal",
      desc: "Long, solange die MACD-Linie über ihrer Signallinie liegt.",
      params: [
        { key: "fast", label: "Schnell (Tage)", def: 12, min: 2, max: 100 },
        { key: "slow", label: "Langsam (Tage)", def: 26, min: 3, max: 200 },
        { key: "signal", label: "Signal (Tage)", def: 9, min: 2, max: 50 }
      ]
    },
    bollinger: {
      explain: "Die Bollinger-Bänder liegen k Standardabweichungen über und unter dem N-Tage-Durchschnitt. <strong>Kauf</strong>, wenn der Schlusskurs unter das untere Band fällt (ungewöhnlich tief), <strong>Verkauf</strong>, sobald er den Durchschnitt (die Mitte) wieder erreicht. Gegenstrategie auf kurzfristige Übertreibungen. Stärke: passt zu Seitwärtsmärkten und schwankenden Titeln. Schwäche: In starken Abwärtstrends kauft sie zu früh und hält lange Verlierer.",
      label: "Bollinger Mean-Reversion",
      desc: "Kauft Kurse weit unter ihrem Durchschnitt, verkauft bei Rückkehr zur Mitte.",
      params: [
        { key: "n", label: "Fenster (Tage)", def: 20, min: 5, max: 100 },
        { key: "k", label: "Abstand (Std.-Abw.)", def: 2, min: 0.5, max: 4, float: true, step: 0.5 }
      ]
    },
    dip_trend: {
      explain: "Kombination aus Trend und Gegenbewegung (angelehnt an die „RSI(2)“-Strategie von Larry Connors): Nur wenn der Kurs über seinem langen Durchschnitt liegt (Aufwärtstrend), wird bei einem sehr niedrigen kurzfristigen RSI gekauft. <strong>Verkauf</strong>, sobald der Kurs über einen kurzen Durchschnitt (z. B. 5 Tage) steigt oder der Trend bricht. Stärke: kurze Haltedauer, kaufen in den Trend hinein. Schwäche: viele kleine Gewinne, einzelne große Verluste, wenn der Rücksetzer der Beginn einer Abwärtsphase ist.",
      label: "RSI-Rücksetzer im Aufwärtstrend",
      desc: "Kauft kurze, tiefe Rücksetzer – aber nur, solange der langfristige Trend noch intakt ist.",
      params: [
        { key: "trend", label: "Trend-SMA (Tage)", def: 200, min: 20, max: 400 },
        { key: "n", label: "RSI-Periode", def: 2, min: 2, max: 14 },
        { key: "lo", label: "Kaufen unter RSI", def: 10, min: 2, max: 40 },
        { key: "exit", label: "Verkauf über SMA (Tage)", def: 5, min: 2, max: 30 }
      ]
    },
    sma_band: {
      explain: "Wie „Kurs über SMA“, nur mit einem Band um den Durchschnitt: <strong>Kauf</strong>, wenn der Kurs mindestens X % <em>über</em> dem SMA schließt, <strong>Verkauf</strong>, wenn er mindestens X % <em>darunter</em> schließt; dazwischen bleibt die Position unverändert. Das verringert Fehlsignale und Handelskosten. Stärke: ruhiger, weniger Trades. Schwäche: Ein- und Ausstieg kommen später, ein Teil der Bewegung geht verloren.",
      label: "Kurs über SMA mit Band",
      desc: "Wie „Kurs über SMA“, aber mit Puffer, damit kleine Ausschläge nicht sofort umschalten.",
      params: [
        { key: "n", label: "SMA (Tage)", def: 200, min: 5, max: 500 },
        { key: "band", label: "Band (%)", def: 2, min: 0.5, max: 15, float: true, step: 0.5 }
      ]
    },
    high52: {
      explain: "Aktien nahe ihrem 52-Wochen-Hoch (252 Handelstage) laufen laut Studien tendenziell weiter. <strong>Long</strong>, solange der Schlusskurs höchstens X % unter dem höchsten Schlusskurs der letzten N Tage liegt, sonst Cash. Stärke: bleibt in starken Trends investiert und steigt bei größeren Rückgängen aus. Schwäche: Ausstieg erst nach einem merklichen Rückgang; in Seitwärtsphasen wechselt die Position oft.",
      label: "Nähe zum Hoch",
      desc: "Long, solange der Kurs nahe seinem Hoch der letzten N Tage liegt.",
      params: [
        { key: "look", label: "Rückblick (Tage)", def: 252, min: 20, max: 500 },
        { key: "within", label: "Maximal unter Hoch (%)", def: 10, min: 1, max: 40, float: true }
      ]
    },
    trailing: {
      explain: "Start investiert. Der <strong>Stop</strong> zieht mit jedem neuen Hoch mit: Fällt der Kurs um X % vom höchsten Schlusskurs seit dem Einstieg, wird verkauft. <strong>Wiedereinstieg</strong>, sobald der Kurs über seinem SMA schließt. Begrenzt große Verluste. Stärke: Schutz vor Crashs, einfach zu verstehen. Schwäche: Ein enger Stop wird bei normalen Schwankungen „ausgestoppt“; nach dem Verkauf wird oft ein Teil der Erholung verpasst.",
      label: "Trailing-Stop",
      desc: "Investiert, bis der Kurs X % vom Hoch fällt; Wiedereinstieg über einem SMA.",
      params: [
        { key: "stop", label: "Stop (% unter Hoch)", def: 15, min: 2, max: 50, float: true },
        { key: "n", label: "Wiedereinstieg: SMA (Tage)", def: 50, min: 5, max: 300 }
      ]
    },
    season: {
      explain: "Die „Halloween-Regel“: Aktien sollen von November bis April besser laufen als von Mai bis Oktober. <strong>Long</strong> ab dem Einstiegsmonat bis einschließlich Monat vor dem Ausstiegsmonat (Standard: Nov = 11 bis Mai = 5, also Nov–Apr), sonst Cash. Kein Kurssignal, nur Kalender. Stärke: wenig Trades, sehr einfach. Schwäche: Der Effekt ist in einzelnen Aktien und Jahren unzuverlässig und kann zufällig sein.",
      label: "Saison (Halloween)",
      desc: "Nur in bestimmten Monaten investiert – klassisch November bis April („Sell in May“).",
      params: [
        { key: "start", label: "Einstiegsmonat (1–12)", def: 11, min: 1, max: 12 },
        { key: "end", label: "Ausstiegsmonat (1–12)", def: 5, min: 1, max: 12 }
      ]
    },
    vwap_trend: {
      explain: "Der VWAP (volumengewichteter Durchschnittspreis) ist wie ein gleitender Durchschnitt, nur zählen Tage mit hohem Handelsvolumen stärker. Er zeigt den durchschnittlichen Einstandskurs der Marktteilnehmer der letzten N Tage. <strong>Long</strong>, solange der Schlusskurs über dem rollierenden VWAP liegt, sonst Cash. Stärke: Kursbewegungen mit viel Volumen bestimmen die Linie, ruhige Tage weniger. Schwäche: wie jede Trendlinie viele Wechsel in Seitwärtsphasen. Hinweis: berechnet aus Schlusskurs und Volumen (Tageshoch/-tief liegen nicht vor); bei deutschen Aktien zählt Yahoo nur das Xetra-Volumen.",
      label: "VWAP-Trend",
      desc: "Long, solange der Kurs über dem rollierenden VWAP liegt.",
      needsVolume: true,
      params: [{ key: "n", label: "VWAP (Tage)", def: 50, min: 5, max: 400 }]
    },
    vwap_dip: {
      explain: "Kaufen im Aufwärtstrend, wenn der Kurs auf den VWAP zurückfällt – dort liegt der durchschnittliche Einstand der letzten N Tage, oft eine Unterstützung. <strong>Kauf</strong>, wenn der Kurs über dem langen Trend-Durchschnitt liegt und auf oder unter den VWAP fällt. <strong>Verkauf</strong>, wenn der Kurs X % über den VWAP steigt (Gewinnmitnahme) oder unter den Trend-Durchschnitt fällt. Stärke: Einstieg zu günstigen Kursen im Trend. Schwäche: verpasst Trends ohne Rücksetzer; ein Rücksetzer kann der Beginn einer Abwärtsphase sein.",
      label: "VWAP-Rücksetzer im Aufwärtstrend",
      desc: "Kauft Rücksetzer auf den VWAP, solange der langfristige Trend steigt.",
      needsVolume: true,
      params: [
        { key: "trend", label: "Trend-SMA (Tage)", def: 200, min: 20, max: 400 },
        { key: "n", label: "VWAP (Tage)", def: 20, min: 5, max: 200 },
        { key: "take", label: "Verkauf über VWAP (%)", def: 5, min: 1, max: 30, float: true }
      ]
    },
    obv_trend: {
      explain: "On-Balance-Volume (OBV): An Tagen mit steigendem Kurs wird das Volumen addiert, an Tagen mit fallendem Kurs abgezogen. Steigt das OBV, fließt mehr Volumen in Plus- als in Minus-Tage – ein Zeichen für Kaufdruck. <strong>Long</strong>, solange das OBV über seinem gleitenden Durchschnitt (N Tage) liegt, sonst Cash. Stärke: Das Volumen läuft dem Kurs manchmal voraus. Schwäche: einzelne Tage mit sehr hohem Volumen (z. B. Indexanpassungen) verzerren die Linie.",
      label: "OBV-Trend",
      desc: "Long, solange das On-Balance-Volume über seinem Durchschnitt liegt.",
      needsVolume: true,
      params: [{ key: "n", label: "OBV-Durchschnitt (Tage)", def: 50, min: 5, max: 300 }]
    }
  };

  /** Lässt sich die Strategie mit dieser Historie rechnen (Volumen vorhanden, falls nötig)? */
  function usable(type, hist, hv) {
    var d = STRATEGIES[type];
    if (!d) return false;
    if (!d.needsVolume) return true;
    return hv != null ? hv : hasVolume(hist);
  }


  /** Exponentieller Durchschnitt; Eingabe darf führende null-Werte haben. Start mit dem SMA der ersten n gültigen Werte. */
  function ema(vals, n) {
    var out = new Array(vals.length), i, s = -1;
    for (i = 0; i < vals.length; i++) out[i] = null;
    for (i = 0; i < vals.length; i++) { if (vals[i] != null) { s = i; break; } }
    if (s < 0 || vals.length - s < n) return out;
    var sum = 0, k = 2 / (n + 1);
    for (i = s; i < s + n; i++) sum += vals[i];
    out[s + n - 1] = sum / n;
    for (i = s + n; i < vals.length; i++) out[i] = vals[i] * k + out[i - 1] * (1 - k);
    return out;
  }

  /** Rollender Durchschnitt und Standardabweichung (Stichprobe) über n Werte. */
  function rollingMeanStd(vals, n) {
    var mean_ = new Array(vals.length), sd = new Array(vals.length);
    for (var i = 0; i < vals.length; i++) {
      if (i < n - 1) { mean_[i] = null; sd[i] = null; continue; }
      var m = 0, a, v = 0;
      for (a = i - n + 1; a <= i; a++) m += vals[a];
      m /= n;
      for (a = i - n + 1; a <= i; a++) v += (vals[a] - m) * (vals[a] - m);
      mean_[i] = m; sd[i] = Math.sqrt(v / (n - 1));
    }
    return { mean: mean_, sd: sd };
  }

  /** Prüft Parameter auf unsinnige Kombinationen; liefert eine Meldung oder null. */
  function validateParams(type, p) {
    if ((type === 'sma_cross' || type === 'ema_cross' || type === 'macd') && p.fast >= p.slow) return 'Der schnelle Durchschnitt muss kürzer sein als der langsame.';
    if (type === 'breakout' && p.down >= p.up) return 'Das Ausstiegs-Fenster muss kürzer sein als das Einstiegs-Fenster.';
    if (type === 'rsi_revert' && p.lo >= p.hi) return 'Die Kauf-Schwelle muss unter der Verkaufs-Schwelle liegen.';
    if (type === 'season' && p.start === p.end) return 'Einstiegs- und Ausstiegsmonat dürfen nicht gleich sein.';
    return null;
  }

  function defaultParams(type) {
    var o = {};
    ((STRATEGIES[type] || {}).params || []).forEach(function (p) { o[p.key] = p.def; });
    return o;
  }

  /** Liefert je Handelstag das Zielsignal (1 = investiert, 0 = Cash) nach Schlusskurs des Tages. */
  function computeSignals(closes, type, p, dates, vols) {
    var n = closes.length, sig = new Array(n), i;
    for (i = 0; i < n; i++) sig[i] = 0;
    var oc = (type === 'breakout' || type === 'momentum') ? obvConfirm(closes, vols, p.obv) : null;

    if (type === 'buyhold') {
      for (i = 0; i < n; i++) sig[i] = 1;
    } else if (type === 'sma_cross') {
      var f = sma(closes, p.fast), s = sma(closes, p.slow);
      for (i = 0; i < n; i++) sig[i] = (f[i] != null && s[i] != null && f[i] > s[i]) ? 1 : 0;
    } else if (type === 'price_sma') {
      var m = sma(closes, p.n);
      for (i = 0; i < n; i++) sig[i] = (m[i] != null && closes[i] > m[i]) ? 1 : 0;
    } else if (type === 'rsi_revert') {
      var r = rsi(closes, p.n), pos = 0;
      for (i = 0; i < n; i++) {
        if (r[i] == null) { sig[i] = 0; continue; }
        if (pos === 0 && r[i] < p.lo) pos = 1;
        else if (pos === 1 && r[i] > p.hi) pos = 0;
        sig[i] = pos;
      }
    } else if (type === 'breakout') {
      var pos2 = 0;
      for (i = 0; i < n; i++) {
        if (pos2 === 0 && i >= p.up) {
          var hi = -Infinity;
          for (var a = i - p.up; a < i; a++) if (closes[a] > hi) hi = closes[a];
          if (closes[i] > hi && oc[i]) pos2 = 1;
        } else if (pos2 === 1 && i >= p.down) {
          var lo = Infinity;
          for (var b = i - p.down; b < i; b++) if (closes[b] < lo) lo = closes[b];
          if (closes[i] < lo) pos2 = 0;
        }
        sig[i] = pos2;
      }
    } else if (type === 'momentum') {
      for (i = 0; i < n; i++) sig[i] = (i >= p.n && closes[i] / closes[i - p.n] - 1 > 0 && oc[i]) ? 1 : 0;
    } else if (type === 'ema_cross') {
      var ef = ema(closes, p.fast), es = ema(closes, p.slow);
      for (i = 0; i < n; i++) sig[i] = (ef[i] != null && es[i] != null && ef[i] > es[i]) ? 1 : 0;
    } else if (type === 'macd') {
      var mf = ema(closes, p.fast), ms = ema(closes, p.slow), line = new Array(n);
      for (i = 0; i < n; i++) line[i] = (mf[i] != null && ms[i] != null) ? mf[i] - ms[i] : null;
      var sg = ema(line, p.signal);
      for (i = 0; i < n; i++) sig[i] = (line[i] != null && sg[i] != null && line[i] > sg[i]) ? 1 : 0;
    } else if (type === 'bollinger') {
      var bb = rollingMeanStd(closes, p.n), pb = 0;
      for (i = 0; i < n; i++) {
        if (bb.mean[i] == null) { sig[i] = 0; continue; }
        if (pb === 0 && closes[i] < bb.mean[i] - p.k * bb.sd[i]) pb = 1;
        else if (pb === 1 && closes[i] >= bb.mean[i]) pb = 0;
        sig[i] = pb;
      }
    } else if (type === 'dip_trend') {
      var tr = sma(closes, p.trend), rs = rsi(closes, p.n), ex = sma(closes, p.exit), pd = 0;
      for (i = 0; i < n; i++) {
        if (tr[i] == null || rs[i] == null) { sig[i] = 0; continue; }
        if (pd === 0 && closes[i] > tr[i] && rs[i] < p.lo) pd = 1;
        else if (pd === 1 && ((ex[i] != null && closes[i] > ex[i]) || closes[i] < tr[i])) pd = 0;
        sig[i] = pd;
      }
    } else if (type === 'sma_band') {
      var sb = sma(closes, p.n), pbd = 0;
      for (i = 0; i < n; i++) {
        if (sb[i] == null) { sig[i] = 0; continue; }
        if (closes[i] > sb[i] * (1 + p.band / 100)) pbd = 1;
        else if (closes[i] < sb[i] * (1 - p.band / 100)) pbd = 0;
        sig[i] = pbd;
      }
    } else if (type === 'high52') {
      for (i = p.look - 1; i < n; i++) {
        var hi52 = -Infinity;
        for (var w = i - p.look + 1; w <= i; w++) if (closes[w] > hi52) hi52 = closes[w];
        sig[i] = closes[i] >= hi52 * (1 - p.within / 100) ? 1 : 0;
      }
    } else if (type === 'trailing') {
      var st = sma(closes, p.n), pt = 1, peak = closes[0];
      for (i = 0; i < n; i++) {
        if (pt === 1) {
          if (closes[i] > peak) peak = closes[i];
          if (closes[i] < peak * (1 - p.stop / 100)) pt = 0;
        } else if (st[i] != null && closes[i] > st[i]) { pt = 1; peak = closes[i]; }
        sig[i] = pt;
      }
    } else if (type === 'season') {
      for (i = 0; i < n; i++) {
        var mo = dates ? Number(String(dates[i]).slice(5, 7)) : 0;
        sig[i] = (p.start <= p.end ? (mo >= p.start && mo < p.end) : (mo >= p.start || mo < p.end)) ? 1 : 0;
      }
    } else if (type === 'vwap_trend') {
      var vw = rollingVwap(closes, vols, p.n);
      for (i = 0; i < n; i++) sig[i] = (vw[i] != null && closes[i] > vw[i]) ? 1 : 0;
    } else if (type === 'vwap_dip') {
      var vt = sma(closes, p.trend), vd = rollingVwap(closes, vols, p.n), pv = 0;
      for (i = 0; i < n; i++) {
        if (vt[i] == null || vd[i] == null) { sig[i] = 0; pv = 0; continue; }
        if (pv === 0 && closes[i] > vt[i] && closes[i] <= vd[i]) pv = 1;
        else if (pv === 1 && (closes[i] < vt[i] || closes[i] >= vd[i] * (1 + p.take / 100))) pv = 0;
        sig[i] = pv;
      }
    } else if (type === 'obv_trend') {
      var ob = obvSeries(closes, vols), om = sma(ob, p.n);
      for (i = 0; i < n; i++) sig[i] = (om[i] != null && ob[i] > om[i]) ? 1 : 0;
    }
    return sig;
  }

  function perfStats(eq, dates, rets, ppy) {
    var yrs = (new Date(dates[dates.length - 1] + 'T00:00:00') - new Date(dates[0] + 'T00:00:00')) / (365.25 * 86400000);
    var dd = drawdown(eq, dates);
    var c = cagr(eq[0], eq[eq.length - 1], yrs);
    return {
      totalReturn: (eq[eq.length - 1] / eq[0] - 1) * 100,
      cagr: c == null ? null : c * 100,
      vol: annualVol(rets, ppy) * 100,
      maxDD: dd.maxDD,
      sharpe: sharpe(rets, ppy),
      sortino: sortino(rets, ppy),
      calmar: (c != null && dd.maxDD < 0) ? (c * 100) / Math.abs(dd.maxDD) : null
    };
  }

  /**
   * Führt eine Long-only-Strategie auf täglichen Schlusskursen aus.
   * Ausführung: Signal am Schlusskurs von Tag t, Fill am Schlusskurs von Tag t+1 (kein Look-ahead).
   * @param {Array} hist  bereinigte Historie [{date, close}]
   * @param {string} type Strategie-Schlüssel
   * @param {Object} p    Parameter
   * @param {number} fee  Kosten je Kauf/Verkauf als Anteil (0.001 = 0,1 %)
   * @param {Object} [opts] Risikoregeln für jede Strategie (Anteile, 0 = aus):
   *   stop   Stop-Loss vom Einstiegskurs (0.08 = −8 %)
   *   trail  Trailing-Stop vom höchsten Schlusskurs seit dem Einstieg
   *   target Gewinnziel vom Einstiegskurs
   *   regime Array (gleich lang wie hist) mit true/false: Markt-Filter, investiert nur bei true
   *   volTarget Ziel-Schwankung p. a. (0.15 = 15 %): Positionsgröße = Ziel / Schwankung der letzten ~3 Monate,
   *          höchstens 100 %; umgeschichtet wird erst ab 10 Prozentpunkten Abweichung (spart Kosten)
   * type 'custom': fertiges Signal in p.sig (z. B. Mehrheitsentscheid mehrerer Strategien)
   * Auch Stopps werden am Schlusskurs erkannt und am nächsten Schlusskurs ausgeführt. Nach einem Stopp
   * wird erst wieder gekauft, wenn das Strategie-Signal zwischendurch auf "Cash" war.
   */
  function backtest(hist, type, p, fee, opts) {
    var n = hist.length;
    if (n < 30) return { error: 'Zu wenig Kursdaten (mindestens 30 Handelstage).' };
    var closes = hist.map(function (h) { return h.close; });
    var dates = hist.map(function (h) { return h.date; });

    var ppy = periodsPerYear(hist);
    if (type !== 'custom' && STRATEGIES[type] && STRATEGIES[type].needsVolume && !hasVolume(hist)) {
      return { error: 'Für diese Strategie fehlen Volumendaten (Yahoo liefert für diesen Titel bzw. diese Kursreihe kein Handelsvolumen).' };
    }
    var sig = type === 'custom' ? p.sig : computeSignals(closes, type, scaleParams(type, p, ppy), dates, volumesOf(hist));
    var pos = new Array(n), i;
    var o = opts || {};
    var stop = o.stop > 0 ? o.stop : 0, trail = o.trail > 0 ? o.trail : 0, target = o.target > 0 ? o.target : 0;
    var regime = o.regime && o.regime.length === n ? o.regime : null;
    var exitWhy = {};                                              // Index des ersten Cash-Tages -> Grund
    if (!stop && !trail && !target && !regime) {
      for (i = 0; i < n; i++) pos[i] = i >= 2 ? sig[i - 2] : 0;   // 1 Tag Verzögerung bis zum Fill
    } else {
      var blocked = false, entryPx = 0, entryIdx = -1, peak = 0, why = null;
      for (i = 0; i < n; i++) {
        var t = i - 2, prev = i > 0 ? pos[i - 1] : 0;
        if (t < 0) { pos[i] = 0; continue; }
        if (sig[t] !== 1) blocked = false;                          // Signal war auf Cash -> Sperre nach Stopp aufheben
        why = null;
        if (prev === 1 && t >= entryIdx) {
          peak = Math.max(peak, closes[t]);
          if (stop && closes[t] <= entryPx * (1 - stop)) why = 'Stop-Loss';
          else if (trail && closes[t] <= peak * (1 - trail)) why = 'Trailing-Stop';
          else if (target && closes[t] >= entryPx * (1 + target)) why = 'Gewinnziel';
          if (why) blocked = true;
        }
        var marketOk = !regime || regime[t] !== false;
        var want = sig[t] === 1 && !blocked && marketOk;
        pos[i] = want ? 1 : 0;
        if (prev === 1 && !want) exitWhy[i] = why || (sig[t] !== 1 ? 'Signal' : 'Markt-Filter');
        if (pos[i] === 1 && prev === 0) { entryIdx = i - 1; entryPx = closes[i - 1]; peak = entryPx; }
      }
    }

    // Positionsgröße: 1 = voll investiert; mit Volatilitätssteuerung kleiner, wenn die Aktie unruhig ist
    var size = pos.slice();
    var vt = o.volTarget > 0 ? o.volTarget : 0;
    if (vt) {
      var L = Math.max(6, Math.round(63 * ppy / TD)), lr = [0];
      for (i = 1; i < n; i++) lr.push(Math.log(closes[i] / closes[i - 1]));
      var cur = 0;
      for (i = 0; i < n; i++) {
        if (!pos[i]) { size[i] = 0; cur = 0; continue; }
        var t2 = i - 2, w = 1;
        if (t2 >= L) {
          var m = 0, q2 = 0, k2;
          for (k2 = t2 - L + 1; k2 <= t2; k2++) m += lr[k2];
          m /= L;
          for (k2 = t2 - L + 1; k2 <= t2; k2++) q2 += (lr[k2] - m) * (lr[k2] - m);
          var vol = Math.sqrt(q2 / (L - 1) * ppy);
          w = vol > 0 ? Math.min(1, vt / vol) : 1;
        }
        if (!cur || Math.abs(w - cur) >= 0.1) cur = w;              // nur bei deutlicher Abweichung umschichten
        size[i] = cur;
      }
    }

    var eq = [100], rets = [0], bh = [100, 100 * (1 - fee)];   // B&H steigt wie die Strategien frühestens am 2. Handelstag ein
    for (i = 1; i < n; i++) {
      if (size[i] !== size[i - 1]) eq[i - 1] *= (1 - fee * Math.abs(size[i] - size[i - 1]));   // Kosten auf den umgeschichteten Anteil
      var r = closes[i] / closes[i - 1] - 1;
      eq.push(eq[i - 1] * (1 + size[i] * r));
      rets.push(eq[i] / eq[i - 1] - 1);
      if (i >= 2) bh.push(bh[1] * closes[i] / closes[1]);
    }

    // Trades aus den Positionswechseln
    var trades = [], entry = null;
    for (i = 1; i < n; i++) {
      if (pos[i] === 1 && pos[i - 1] === 0) entry = i - 1;
      if (pos[i] === 0 && pos[i - 1] === 1 && entry != null) {
        var tr = makeTrade(entry, i - 1, false);
        tr.reason = exitWhy[i] || 'Signal';
        trades.push(tr);
        entry = null;
      }
    }
    if (entry != null) trades.push(makeTrade(entry, n - 1, true));

    function makeTrade(e, x, open) {
      var gross = closes[x] / closes[e];
      var net = gross * (1 - fee) * (open ? 1 : (1 - fee)) - 1;
      return { entryDate: dates[e], exitDate: dates[x], entry: closes[e], exit: closes[x], ret: net * 100, days: Math.round((x - e) * TD / ppy), open: open };
    }

    var stats = perfStats(eq, dates, rets.slice(1), ppy);
    var held = 0, inv = 0, sz = 0;
    for (i = 0; i < n; i++) { held += size[i]; if (pos[i]) { inv++; sz += size[i]; } }
    stats.exposure = held / n * 100;
    stats.avgSize = inv ? sz / inv * 100 : null;      // Ø Positionsgröße, solange investiert
    stats.trades = trades.length;
    var wins = trades.filter(function (t) { return t.ret > 0; }).length;
    stats.winRate = trades.length ? wins / trades.length * 100 : null;
    stats.avgTrade = trades.length ? mean(trades.map(function (t) { return t.ret; })) : null;
    stats.bestTrade = trades.length ? Math.max.apply(null, trades.map(function (t) { return t.ret; })) : null;
    stats.worstTrade = trades.length ? Math.min.apply(null, trades.map(function (t) { return t.ret; })) : null;
    stats.exitReasons = {};
    trades.forEach(function (t) { if (t.reason) stats.exitReasons[t.reason] = (stats.exitReasons[t.reason] || 0) + 1; });

    var bhStats = perfStats(bh, dates, returns(bh), ppy);
    bhStats.exposure = 100;

    return {
      dates: dates, equity: eq, buyHold: bh, trades: trades,
      stats: stats, bhStats: bhStats, ppy: ppy, pos: pos, size: size, rets: rets, sig: sig,
      pendingSignal: sig[n - 1] === 1 ? 'long' : 'cash'
    };
  }


  /* ---------- Optimierungsziel ---------- */
  /**
   * Wonach "beste" Parameter ausgewählt werden. obj = { key: 'sharpe'|'sortino'|'calmar'|'total'|'ddcap', maxDD: 20 }
   * ddcap = höchste Rendite, deren größter Rückgang höchstens maxDD % beträgt.
   */
  var OBJECTIVES = {
    sharpe: { label: 'Sharpe' }, sortino: { label: 'Sortino' }, calmar: { label: 'Calmar' },
    total: { label: 'Rendite' }, ddcap: { label: 'Rendite mit Drawdown-Grenze' }
  };
  function objScore(row, obj) {
    var k = (obj && obj.key) || 'sharpe', v;
    if (k === 'ddcap') {
      var cap = -Math.abs((obj && obj.maxDD) || 20);
      return row.maxDD >= cap ? row.total : -1e6 + row.maxDD;     // über der Grenze: nach Drawdown einordnen
    }
    v = k === 'total' ? row.total : row[k];
    return v == null || !isFinite(v) ? -1e9 : v;
  }
  function pickBest(rows, obj) {
    var cands = rows.filter(function (r) { return r.trades >= 3; });
    if (!cands.length) cands = rows;
    if (!cands.length) return null;
    return cands.slice().sort(function (a, b) { return objScore(b, obj) - objScore(a, obj); })[0];
  }

  /**
   * Robuste Auswahl: Statt des einzelnen Spitzenwerts die Kombination, deren Nachbarschaft im
   * Parameter-Raster (jeder Parameter höchstens eine Rasterstufe entfernt) im Schnitt am besten ist –
   * also die Mitte einer "grünen Fläche". Das wählt seltener Zufallstreffer.
   */
  function pickRobust(rows, type, obj) {
    var grid = PARAM_GRIDS[type];
    if (!grid || rows.length < 4) return pickBest(rows, obj);
    var keys = Object.keys(grid);
    var idx = function (r) { return keys.map(function (k) { return grid[k].indexOf(r.params[k]); }); };
    var withIdx = rows.map(function (r) { return { r: r, i: idx(r), sc: objScore(r, obj) }; });
    var cands = withIdx.filter(function (x) { return x.r.trades >= 3; });
    if (!cands.length) cands = withIdx;
    var best = null, bestS = -Infinity;
    cands.forEach(function (c) {
      var sum = 0, cnt = 0;
      withIdx.forEach(function (o) {
        for (var k = 0; k < keys.length; k++) if (c.i[k] < 0 || o.i[k] < 0 || Math.abs(c.i[k] - o.i[k]) > 1) return;
        sum += o.sc; cnt++;
      });
      var sm = cnt ? sum / cnt : c.sc;
      if (sm > bestS || (sm === bestS && best && c.sc > best.sc)) { bestS = sm; best = c; }
    });
    return best ? best.r : pickBest(rows, obj);
  }

  /* ---------- Parameter-Suche ---------- */
  var PARAM_GRIDS = {
    sma_cross: { fast: [10, 20, 30, 40, 50, 60, 80, 100], slow: [50, 80, 100, 120, 150, 200, 250, 300] },
    price_sma: { n: [20, 30, 50, 75, 100, 125, 150, 200, 250, 300] },
    rsi_revert: { n: [7, 14, 21], lo: [20, 25, 30, 35, 40], hi: [50, 55, 60, 65, 70, 75] },
    breakout: { up: [20, 30, 40, 55, 80, 100, 150, 200], down: [10, 15, 20, 30, 40, 50, 75, 100], obv: [0, 20, 50] },
    momentum: { n: [20, 40, 60, 90, 126, 180, 250], obv: [0, 20, 50] },
    ema_cross: { fast: [5, 8, 10, 12, 15, 20, 30, 50], slow: [20, 26, 40, 50, 80, 100, 150, 200] },
    macd: { fast: [8, 10, 12, 16], slow: [20, 24, 26, 35], signal: [5, 7, 9, 12] },
    bollinger: { n: [10, 15, 20, 30, 50], k: [1, 1.5, 2, 2.5, 3] },
    dip_trend: { trend: [100, 150, 200], n: [2, 3, 5], lo: [5, 10, 15, 20], exit: [3, 5, 7, 10] },
    sma_band: { n: [50, 100, 150, 200, 250], band: [0.5, 1, 2, 3, 5] },
    high52: { look: [60, 120, 180, 252], within: [3, 5, 10, 15, 20] },
    trailing: { stop: [5, 8, 10, 15, 20, 25, 30], n: [20, 50, 100, 150, 200] },
    season: { start: [8, 9, 10, 11, 12], end: [3, 4, 5, 6] },
    vwap_trend: { n: [10, 20, 50, 100, 150, 200] },
    vwap_dip: { trend: [100, 150, 200], n: [10, 20, 50], take: [3, 5, 8, 12] },
    obv_trend: { n: [10, 20, 50, 100, 150, 200] }
  };

  function gridCombos(type) {
    var grid = PARAM_GRIDS[type];
    if (!grid) return [];
    var keys = Object.keys(grid), combos = [{}];
    keys.forEach(function (k) {
      var next = [];
      combos.forEach(function (c) {
        grid[k].forEach(function (v) { var o = {}; for (var kk in c) o[kk] = c[kk]; o[k] = v; next.push(o); });
      });
      combos = next;
    });
    return combos.filter(function (c) { return validateParams(type, c) === null; });
  }

  /**
   * Testet alle Parameter-Kombinationen einer Strategie und vergleicht sie mit Buy & Hold.
   * Zusätzlich je Kombination: Schlägt sie Buy & Hold auch in BEIDEN Zeitraum-Hälften (Plausibilitätscheck gegen Überanpassung)?
   * Kombinationen ohne einen einzigen Trade werden ausgelassen (sie wären bei fallendem Kurs „Cash schlägt Verlust“).
   */
  function searchParams(hist, type, fee, opts) {
    var combos = gridCombos(type), rows = [], skipped = 0, bhStats = null, n = hist.length, mid = Math.floor(n / 2);
    var ppy = periodsPerYear(hist), seen = {}, hv = hasVolume(hist);
    if (!usable(type, hist, hv)) combos = [];
    combos = combos.filter(function (p) {
      if (!hv && p.obv > 0) return false;                 // Volumen-Bestätigung nur mit Volumendaten   // bei Wochenkursen können verschiedene Tage-Werte dieselbe Wochenzahl ergeben
      var key = JSON.stringify(scaleParams(type, p, ppy));
      if (seen[key]) return false;
      seen[key] = true;
      return true;
    });
    combos.forEach(function (p) {
      var res = backtest(hist, type, p, fee, opts);
      if (res.error) return;
      if (!bhStats) bhStats = res.bhStats;
      if (res.stats.trades === 0) { skipped++; return; }
      var eq = res.equity, bh = res.buyHold;
      var s1 = eq[mid] / eq[0] - 1, s2 = eq[n - 1] / eq[mid] - 1;
      var b1 = bh[mid] / bh[0] - 1, b2 = bh[n - 1] / bh[mid] - 1;
      rows.push({
        params: p,
        total: res.stats.totalReturn, cagr: res.stats.cagr, maxDD: res.stats.maxDD, sharpe: res.stats.sharpe,
        sortino: res.stats.sortino, calmar: res.stats.calmar,
        trades: res.stats.trades, exposure: res.stats.exposure,
        excess: res.stats.totalReturn - res.bhStats.totalReturn,
        beats: res.stats.totalReturn > res.bhStats.totalReturn,
        half1: s1 > b1, half2: s2 > b2
      });
    });
    return { rows: rows, tested: combos.length, skipped: skipped, bh: bhStats };
  }


  /**
   * Findet die „beste“ Strategie mit Out-of-Sample-Test:
   * Je Strategie werden die Parameter nur auf den ersten (1-testFrac) der Daten gesucht (beste Sharpe, mind. 3 Trades),
   * danach wird genau diese Einstellung auf dem restlichen Testzeitraum bewertet, den die Suche nie gesehen hat.
   * Verglichen wird mit Buy & Hold im selben Testzeitraum.
   */
  function findBest(hist, fee, testFrac, opts) {
    var n = hist.length;
    if (spanYears(hist) < 4 || n < 150) return { error: 'Zu wenig Daten: Für einen aussagekräftigen Test werden mindestens etwa 4 Jahre Kurse benötigt. Wähle einen längeren Zeitraum (5 Jahre, 10 Jahre oder Max.).' };
    var ppy = periodsPerYear(hist);
    var split = Math.floor(n * (1 - (testFrac || 0.3)));
    var train = hist.slice(0, split + 1);
    var dates = hist.map(function (h) { return h.date; });
    var testDates = dates.slice(split);
    function segStats(curve) {
      var seg = curve.slice(split);
      var st = perfStats(seg, testDates, returns(seg), ppy);
      return st;
    }
    var rows = [], bhRes = backtest(hist, 'buyhold', {}, fee);
    if (bhRes.error) return { error: bhRes.error };
    var bhTest = segStats(bhRes.buyHold);
    Object.keys(STRATEGIES).forEach(function (type) {
      if (type === 'buyhold' || !usable(type, train)) return;
      var sr = searchParams(train, type, fee, opts && opts.regime ? Object.assign({}, opts, { regime: opts.regime.slice(0, split + 1) }) : opts);
      var best = pickBest(sr.rows, opts && opts.objective);
      if (!best) return;
      var full = backtest(hist, type, best.params, fee, opts);
      if (full.error) return;
      var t = segStats(full.equity);
      rows.push({
        type: type, params: best.params, trainSharpe: best.sharpe, trainScore: objScore(best, opts && opts.objective),
        test: t, full: full.stats, trades: full.stats.trades, signalNow: full.pendingSignal,
        tradesInTest: full.trades.filter(function (x) { return x.entryDate >= testDates[0] || (!x.open && x.exitDate >= testDates[0]); }).length,
        beatsTest: t.totalReturn > bhTest.totalReturn
      });
    });
    return {
      rows: rows, bhTest: bhTest, bhFull: bhRes.bhStats,
      split: split, ppy: ppy, trainEnd: dates[split], testStart: dates[split], testEnd: dates[n - 1], days: n - split
    };
  }


  /* ---------- Markt-Filter ---------- */
  /**
   * Markt-Regime je Datum der Aktie: true, wenn der Markt (z. B. S&P-500-ETF) am letzten bekannten
   * Schlusskurs bis zu diesem Datum über seinem gleitenden Durchschnitt (Standard 200 Tage) lag
   * (Wechsel erst bei 1 % Abstand zur Linie).
   * null, solange der Durchschnitt noch nicht berechnet werden kann (dann wird nicht gefiltert).
   */
  function regimeSeries(marketHist, dates, smaDays) {
    var m = cleanHistory(marketHist);
    if (m.length < 30) return null;
    var mppy = periodsPerYear(m);
    var len = Math.max(2, Math.round((smaDays || 200) * mppy / TD));
    var mc = m.map(function (x) { return x.close; });
    var ms = sma(mc, len);
    // Mit 1 % Puffer (Hysterese), damit ein Markt, der um seinen Durchschnitt pendelt, nicht täglich hin und her schaltet
    var band = 0.01, mstate = [], cur = null, k;
    for (k = 0; k < m.length; k++) {
      if (ms[k] == null) { mstate.push(null); continue; }
      if (cur === null) cur = mc[k] > ms[k];
      else if (cur && mc[k] < ms[k] * (1 - band)) cur = false;
      else if (!cur && mc[k] > ms[k] * (1 + band)) cur = true;
      mstate.push(cur);
    }
    var out = new Array(dates.length), j = -1;
    for (var i = 0; i < dates.length; i++) {
      while (j + 1 < m.length && m[j + 1].date <= dates[i]) j++;
      out[i] = j < 0 ? null : mstate[j];
    }
    return out;
  }

  /* ---------- Walk-Forward-Test ---------- */
  /** Datum + Jahre; Bruchteile als ganze Monate (0,25 = 3 Monate). */
  function addYearsFrac(d, y) {
    var x = new Date(d + 'T00:00:00Z');
    x.setUTCMonth(x.getUTCMonth() + Math.round(y * 12));
    return x.toISOString().slice(0, 10);
  }
  function spanLabel(y) {
    var m = Math.round(y * 12);
    return m % 12 === 0 ? (m / 12) + (m === 12 ? ' Jahr' : ' Jahre') : m + ' Monate';
  }
  function wfNeedText(t, x) {
    return 'Zu wenig Daten: Für ' + spanLabel(t) + ' Training plus ' + spanLabel(x) + ' Test werden mindestens ' + spanLabel(t + x) + ' Kurse gebraucht.';
  }
  /**
   * Fenster für den Walk-Forward passend zur Datenlänge: train/test = 'auto' oder Jahre (Bruchteile erlaubt).
   * Auto: genug Daten -> 3 Jahre Training, 1 Jahr Test; sonst kürzer (bis 6 Monate Training, Quartale als Test),
   * sodass mindestens 4 Testfenster entstehen.
   */
  function wfWindows(hist, train, test) {
    var S = spanYears(hist);
    var t = train === 'auto' || !train ? 3 : Number(train);
    var x = test === 'auto' || !test ? null : Number(test);
    if (x == null) x = S >= t + 4 ? 1 : S >= t + 2 ? 0.5 : 0.25;
    if (train === 'auto' || !train) {
      while (t > 0.5 && (S - t) / x < 4) t = t > 1 ? t - 1 : 0.5;
    }
    return { train: t, test: x, label: spanLabel(t) + ' Training · ' + spanLabel(x) + ' Test', trainLabel: spanLabel(t), testLabel: spanLabel(x) };
  }

  /** Anteil investierter Zeit (inkl. Positionsgröße) ab Index off, in Prozent. */
  function invShare(size, off) {
    var seg = (size || []).slice(off + 1);
    return seg.length ? seg.reduce(function (a, v) { return a + v; }, 0) / seg.length * 100 : null;
  }

  /**
   * Rollierender Test: Parameter auf trainYears Jahren suchen (beste Sharpe, mind. 3 Trades),
   * dann die folgenden testYears Jahre damit handeln; danach das Fenster weiterschieben.
   * Die Testabschnitte zusammen ergeben eine Kurve, die nie mit "Wissen aus der Zukunft" entstanden ist.
   */
  function walkForward(hist, type, fee, opts, trainYears, testYears) {
    trainYears = trainYears || 3; testYears = testYears || 1;
    var n = hist.length;
    if (spanYears(hist) + 0.02 < trainYears + testYears) return { error: wfNeedText(trainYears, testYears) };
    if (!usable(type, hist)) return { error: 'Für diese Strategie fehlen Volumendaten.' };
    var dates = hist.map(function (h) { return h.date; });
    var ppy = periodsPerYear(hist);
    var addYears = addYearsFrac;
    var idxOf = function (d) { var k = 0; while (k < n && dates[k] < d) k++; return k; };
    var windows = [], stratR = [], bhR = [], segDates = [];
    var start = dates[0];
    var sub = function (arr, a, b) { return arr ? arr.slice(a, b) : null; };
    while (true) {
      var trainEnd = addYears(start, trainYears), testEnd = addYears(trainEnd, testYears);
      var a = idxOf(start), b = idxOf(trainEnd), c = Math.min(n, idxOf(testEnd));
      if (b >= n - 5 || c - b < 5) break;
      var train = hist.slice(a, b + 1);
      var o1 = opts && opts.regime ? Object.assign({}, opts, { regime: sub(opts.regime, a, b + 1) }) : opts;
      var sr = searchParams(train, type, fee, o1);
      var best = pickRobust(sr.rows, type, opts && opts.objective);
      var params = best ? best.params : defaultParams(type);
      // Mit Vorlauf (Trainingsdaten) rechnen, damit Indikatoren zu Testbeginn schon gültig sind
      var o2 = opts && opts.regime ? Object.assign({}, opts, { regime: sub(opts.regime, a, c) }) : opts;
      var res = backtest(hist.slice(a, c), type, params, fee, o2);
      if (res.error) break;
      var off = b - a;                                     // Index des Testbeginns in res
      var segEq = res.equity.slice(off), segBh = res.buyHold.slice(off);
      for (var k = 1; k < segEq.length; k++) {
        stratR.push(segEq[k] / segEq[k - 1] - 1);
        bhR.push(segBh[k] / segBh[k - 1] - 1);
        segDates.push(res.dates[off + k]);
      }
      var tradesIn = res.trades.filter(function (t) { return t.entryDate >= dates[b] || (!t.open && t.exitDate >= dates[b]); }).length;
      windows.push({
        trainFrom: dates[a], trainTo: dates[b], testFrom: dates[b], testTo: dates[c - 1], params: params,
        trainSharpe: best ? best.sharpe : null, trades: tradesIn, inv: invShare(res.size, off),
        ret: (segEq[segEq.length - 1] / segEq[0] - 1) * 100,
        bhRet: (segBh[segBh.length - 1] / segBh[0] - 1) * 100
      });
      start = addYears(start, testYears);
      if (c >= n) break;
    }
    if (!windows.length) return { error: 'Kein vollständiges Testfenster möglich.' };
    var eq = [100], bh = [100];
    stratR.forEach(function (r, k) { eq.push(eq[k] * (1 + r)); bh.push(bh[k] * (1 + bhR[k])); });
    var d0 = [windows[0].testFrom].concat(segDates);
    return {
      windows: windows, dates: d0, equity: eq, buyHold: bh,
      stats: perfStats(eq, d0, stratR, ppy), bhStats: perfStats(bh, d0, bhR, ppy),
      beatWindows: windows.filter(function (w) { return w.ret > w.bhRet; }).length,
      trainYears: trainYears, testYears: testYears, ppy: ppy
    };
  }

  /**
   * Ensemble im Walk-Forward: In jedem Fenster werden für alle Strategien die besten Parameter auf den
   * Trainingsjahren gesucht; die 3 besten Strategien (nach Optimierungsziel) handeln das folgende Jahr
   * gemeinsam – investiert, wenn mindestens 2 von 3 ein Kaufsignal haben.
   * Läuft fensterweise mit Pausen, damit die App bedienbar bleibt. onProgress(fertig, gesamt).
   */
  function walkForwardEnsemble(hist, fee, opts, trainYears, testYears, onProgress) {
    trainYears = trainYears || 3; testYears = testYears || 1;
    var n = hist.length;
    if (spanYears(hist) + 0.02 < trainYears + testYears) return Promise.resolve({ error: wfNeedText(trainYears, testYears) });
    var dates = hist.map(function (h) { return h.date; });
    var ppy = periodsPerYear(hist);
    var addYears = addYearsFrac;
    var idxOf = function (d) { var k = 0; while (k < n && dates[k] < d) k++; return k; };
    var sub = function (arr, a, b) { return arr ? arr.slice(a, b) : null; };
    // Fenster vorab bestimmen
    var plan = [], start = dates[0];
    while (true) {
      var te = addYears(start, trainYears), xe = addYears(te, testYears);
      var a = idxOf(start), b = idxOf(te), c = Math.min(n, idxOf(xe));
      if (b >= n - 5 || c - b < 5) break;
      plan.push([a, b, c]);
      start = addYears(start, testYears);
      if (c >= n) break;
    }
    if (!plan.length) return Promise.resolve({ error: 'Kein vollständiges Testfenster möglich.' });
    var hvE = hasVolume(hist);
    var types = Object.keys(STRATEGIES).filter(function (t) { return t !== 'buyhold' && usable(t, hist, hvE); });
    var obj = opts && opts.objective;
    var windows = [], stratR = [], bhR = [], segDates = [], lastVote = null;

    function doWindow(w) {
      var a = w[0], b = w[1], c = w[2];
      var train = hist.slice(a, b + 1);
      var o1 = opts && opts.regime ? Object.assign({}, opts, { regime: sub(opts.regime, a, b + 1) }) : opts;
      var ranked = [];
      types.forEach(function (type) {
        var best = pickRobust(searchParams(train, type, fee, o1).rows, type, obj);
        if (best) ranked.push({ type: type, params: best.params, score: objScore(best, obj) });
      });
      ranked.sort(function (x, y) { return y.score - x.score; });
      var top = ranked.slice(0, 3);
      var slice = hist.slice(a, c), closes = slice.map(function (h) { return h.close; }), sd = slice.map(function (h) { return h.date; });
      var sv = volumesOf(slice);
      var sigs = top.map(function (m) { return computeSignals(closes, m.type, scaleParams(m.type, m.params, ppy), sd, sv); });
      var need = Math.min(2, sigs.length);
      var vote = closes.map(function (_, k) { var s = 0; sigs.forEach(function (sg) { s += sg[k] === 1 ? 1 : 0; }); return s >= need && need > 0 ? 1 : 0; });
      var o2 = opts && opts.regime ? Object.assign({}, opts, { regime: sub(opts.regime, a, c) }) : opts;
      var res = backtest(slice, 'custom', { sig: vote }, fee, o2);
      if (res.error) return;
      var off = b - a, segEq = res.equity.slice(off), segBh = res.buyHold.slice(off);
      for (var k = 1; k < segEq.length; k++) {
        stratR.push(segEq[k] / segEq[k - 1] - 1); bhR.push(segBh[k] / segBh[k - 1] - 1); segDates.push(res.dates[off + k]);
      }
      windows.push({
        trainFrom: dates[a], testFrom: dates[b], testTo: dates[c - 1],
        members: top.map(function (m, i) { return { type: m.type, params: m.params, now: sigs[i][sigs[i].length - 1] === 1 }; }),
        trades: res.trades.filter(function (t) { return t.entryDate >= dates[b] || (!t.open && t.exitDate >= dates[b]); }).length,
        inv: invShare(res.size, off),
        ret: (segEq[segEq.length - 1] / segEq[0] - 1) * 100, bhRet: (segBh[segBh.length - 1] / segBh[0] - 1) * 100
      });
      lastVote = vote[vote.length - 1];
    }

    return new Promise(function (resolve) {
      var i = 0;
      (function step() {
        if (i >= plan.length) {
          if (!windows.length) { resolve({ error: 'Kein vollständiges Testfenster möglich.' }); return; }
          var eq = [100], bh = [100];
          stratR.forEach(function (r, k) { eq.push(eq[k] * (1 + r)); bh.push(bh[k] * (1 + bhR[k])); });
          var d0 = [windows[0].testFrom].concat(segDates);
          resolve({
            ensemble: true, windows: windows, dates: d0, equity: eq, buyHold: bh,
            stats: perfStats(eq, d0, stratR, ppy), bhStats: perfStats(bh, d0, bhR, ppy),
            beatWindows: windows.filter(function (w) { return w.ret > w.bhRet; }).length,
            trainYears: trainYears, testYears: testYears, ppy: ppy, signalNow: lastVote === 1 ? 'long' : 'cash'
          });
          return;
        }
        doWindow(plan[i]); i++;
        if (onProgress) onProgress(i, plan.length);
        setTimeout(step, 0);
      })();
    });
  }

  /* ---------- Bandbreite (Bootstrap) ---------- */
  /**
   * Zieht die Tagesrenditen von Strategie und Buy & Hold blockweise neu (Blöcke ca. 1 Monat, gleiche Blöcke
   * für beide), damit Trends innerhalb eines Blocks erhalten bleiben. Ergebnis: Bandbreite von Gesamtrendite
   * und größtem Rückgang sowie wie oft die Strategie vorn lag (nach obj, sonst nach Rendite).
   */
  function bootstrap(res, iters, seed, obj) {
    var sr = res.rets ? res.rets.slice(1) : returns(res.equity), br = returns(res.buyHold);
    var n = Math.min(sr.length, br.length);
    if (n < 40) return null;
    var block = res.ppy >= 200 ? 21 : res.ppy >= 40 ? 4 : 1;
    iters = iters || 1000;
    var st = (seed || 12345) >>> 0;
    var rnd = function () { st = (st * 1664525 + 1013904223) >>> 0; return st / 4294967296; };   // reproduzierbar
    var key = (obj && obj.key) || 'total';
    var tot = [], dds = [], btot = [], wins = 0;
    for (var it = 0; it < iters; it++) {
      var e = 1, b = 1, peak = 1, dd = 0, bpeak = 1, bdd = 0, k = 0;
      var ms = 0, qs = 0, ds = 0, mb = 0, qb = 0, db = 0;
      while (k < n) {
        var s0 = Math.floor(rnd() * (n - block + 1));
        for (var j = 0; j < block && k < n; j++, k++) {
          var x = sr[s0 + j], y = br[s0 + j];
          e *= 1 + x; b *= 1 + y;
          if (e > peak) peak = e;
          if (e / peak - 1 < dd) dd = e / peak - 1;
          if (b > bpeak) bpeak = b;
          if (b / bpeak - 1 < bdd) bdd = b / bpeak - 1;
          ms += x; qs += x * x; mb += y; qb += y * y;
          if (x < 0) ds += x * x;
          if (y < 0) db += y * y;
        }
      }
      tot.push((e - 1) * 100); btot.push((b - 1) * 100); dds.push(dd * 100);
      // Vergleich nach dem gewählten Optimierungsziel (Näherung je Durchlauf)
      var win;
      if (key === 'sharpe') win = ms / Math.sqrt(Math.max(qs * n - ms * ms, 1e-18)) > mb / Math.sqrt(Math.max(qb * n - mb * mb, 1e-18));
      else if (key === 'sortino') win = ms / Math.sqrt(Math.max(ds, 1e-18)) > mb / Math.sqrt(Math.max(db, 1e-18));
      else if (key === 'calmar') win = (e - 1) / Math.max(-dd, 1e-6) > (b - 1) / Math.max(-bdd, 1e-6);
      else if (key === 'ddcap') { var cap = -Math.abs(obj.maxDD || 20) / 100; win = (dd >= cap && (bdd < cap || e > b)) || (dd < cap && bdd < cap && dd > bdd); }
      else win = e > b;
      if (win) wins++;
    }
    var srt = function (a) { return a.slice().sort(function (x, y) { return x - y; }); };
    var T = srt(tot), D = srt(dds), B = srt(btot);
    return {
      iters: iters, block: block,
      total: { p5: quantile(T, 0.05), p50: quantile(T, 0.5), p95: quantile(T, 0.95) },
      maxDD: { p5: quantile(D, 0.05), p50: quantile(D, 0.5), p95: quantile(D, 0.95) },
      bh: { p5: quantile(B, 0.05), p50: quantile(B, 0.5), p95: quantile(B, 0.95) },
      lossProb: T.filter(function (v) { return v < 0; }).length / iters * 100,
      beatProb: wins / iters * 100
    };
  }

  /**
   * Indikator-Reihen zur gewählten Strategie (für die Darstellung im Kurschart).
   * Verwendet dieselben (bei Wochenkursen umgerechneten) Parameter wie computeSignals.
   * overlays: Linien im Kurschart; panels: eigene Indikator-Charts darunter.
   */
  function indicatorSeries(hist, type, p) {
    var closes = hist.map(function (h) { return h.close; }), n = closes.length, i, a;
    var vols = volumesOf(hist);
    var ppy = periodsPerYear(hist), sp = scaleParams(type, p, ppy);
    var out = { overlays: [], panels: [], note: '', ppy: ppy };
    var C1 = '#f59e0b', C2 = '#ec4899', C3 = '#06b6d4', GRN = 'rgba(16, 185, 129, 0.7)', RED = 'rgba(239, 68, 68, 0.7)';
    function ov(name, color, values, dash) { out.overlays.push({ name: name, color: color, values: values, dash: dash || null, width: 1.5 }); }
    function winExt(len, pick, skipCurrent) {
      var arr = new Array(n);
      for (var k = 0; k < n; k++) {
        var from = skipCurrent ? k - len : k - len + 1, to = skipCurrent ? k - 1 : k;
        if (from < 0) { arr[k] = null; continue; }
        var ext = pick === 'max' ? -Infinity : Infinity;
        for (var w = from; w <= to; w++) ext = pick === 'max' ? Math.max(ext, closes[w]) : Math.min(ext, closes[w]);
        arr[k] = ext;
      }
      return arr;
    }

    if (type === 'sma_cross') {
      ov('SMA ' + p.fast, C1, sma(closes, sp.fast)); ov('SMA ' + p.slow, C2, sma(closes, sp.slow));
    } else if (type === 'price_sma') {
      ov('SMA ' + p.n, C1, sma(closes, sp.n));
    } else if (type === 'ema_cross') {
      ov('EMA ' + p.fast, C1, ema(closes, sp.fast)); ov('EMA ' + p.slow, C2, ema(closes, sp.slow));
    } else if (type === 'breakout') {
      ov('Hoch ' + p.up + 'T (Einstieg)', GRN, winExt(sp.up, 'max', true), [4, 3]);
      ov('Tief ' + p.down + 'T (Ausstieg)', RED, winExt(sp.down, 'min', true), [4, 3]);
    } else if (type === 'bollinger') {
      var bb = rollingMeanStd(closes, sp.n), up = [], lo = [];
      for (i = 0; i < n; i++) { up.push(bb.mean[i] == null ? null : bb.mean[i] + p.k * bb.sd[i]); lo.push(bb.mean[i] == null ? null : bb.mean[i] - p.k * bb.sd[i]); }
      ov('Oberes Band', C2, up, [4, 3]); ov('Mittellinie (SMA ' + p.n + ')', C1, bb.mean); ov('Unteres Band (Kauf)', C3, lo, [4, 3]);
    } else if (type === 'sma_band') {
      var sb = sma(closes, sp.n);
      ov('SMA ' + p.n, C1, sb);
      ov('Oberes Band (Kauf)', GRN, sb.map(function (v) { return v == null ? null : v * (1 + p.band / 100); }), [4, 3]);
      ov('Unteres Band (Verkauf)', RED, sb.map(function (v) { return v == null ? null : v * (1 - p.band / 100); }), [4, 3]);
    } else if (type === 'high52') {
      var hi = winExt(sp.look, 'max', false);
      ov('Hoch ' + p.look + 'T', C1, hi);
      ov('Schwelle (−' + String(p.within).replace('.', ',') + ' %)', C3, hi.map(function (v) { return v == null ? null : v * (1 - p.within / 100); }), [4, 3]);
    } else if (type === 'trailing') {
      var st = sma(closes, sp.n), pt = 1, peak = closes[0], stop = new Array(n);
      for (i = 0; i < n; i++) {
        if (pt === 1) { if (closes[i] > peak) peak = closes[i]; if (closes[i] < peak * (1 - p.stop / 100)) pt = 0; }
        else if (st[i] != null && closes[i] > st[i]) { pt = 1; peak = closes[i]; }
        stop[i] = pt === 1 ? peak * (1 - p.stop / 100) : null;
      }
      ov('Stop-Linie (−' + String(p.stop).replace('.', ',') + ' % vom Hoch)', RED, stop); ov('SMA ' + p.n + ' (Wiedereinstieg)', C1, st, [4, 3]);
    } else if (type === 'dip_trend') {
      ov('Trend-SMA ' + p.trend, C2, sma(closes, sp.trend)); ov('Ausstiegs-SMA ' + p.exit, C1, sma(closes, sp.exit));
      out.panels.push({ title: 'RSI (' + p.n + ') – Kauf unter ' + p.lo, lines: [{ name: 'RSI', color: C1, values: rsi(closes, sp.n) }], refLines: [{ value: p.lo, color: GRN }], min: 0, max: 100 });
    } else if (type === 'rsi_revert') {
      out.panels.push({ title: 'RSI (' + p.n + ') – Kauf unter ' + p.lo + ', Verkauf über ' + p.hi, lines: [{ name: 'RSI', color: C1, values: rsi(closes, sp.n) }], refLines: [{ value: p.lo, color: GRN }, { value: p.hi, color: RED }], min: 0, max: 100 });
    } else if (type === 'momentum') {
      var mom = closes.map(function (c, k) { return k >= sp.n ? (c / closes[k - sp.n] - 1) * 100 : null; });
      out.panels.push({ title: 'Momentum (' + p.n + ' Tage, in %) – investiert über 0', lines: [{ name: 'Momentum', color: C1, values: mom }], refLines: [{ value: 0, color: 'rgba(148, 163, 184, 0.7)' }] });
    } else if (type === 'macd') {
      var mf = ema(closes, sp.fast), ms = ema(closes, sp.slow), line = [];
      for (i = 0; i < n; i++) line.push(mf[i] != null && ms[i] != null ? mf[i] - ms[i] : null);
      var sg = ema(line, sp.signal), hs = [];
      for (i = 0; i < n; i++) hs.push(line[i] != null && sg[i] != null ? line[i] - sg[i] : null);
      out.panels.push({ title: 'MACD (' + p.fast + '/' + p.slow + '/' + p.signal + ') – investiert, wenn MACD über Signal', lines: [{ name: 'MACD', color: C1, values: line }, { name: 'Signal', color: C2, values: sg }], bars: hs, refLines: [{ value: 0, color: 'rgba(148, 163, 184, 0.7)' }] });
    } else if (type === 'vwap_trend') {
      ov('VWAP ' + p.n, C1, rollingVwap(closes, vols, sp.n));
    } else if (type === 'vwap_dip') {
      var vdl = rollingVwap(closes, vols, sp.n);
      ov('Trend-SMA ' + p.trend, C2, sma(closes, sp.trend)); ov('VWAP ' + p.n + ' (Kauf)', C1, vdl);
      ov('Verkauf (+' + String(p.take).replace('.', ',') + ' % über VWAP)', GRN, vdl.map(function (v) { return v == null ? null : v * (1 + p.take / 100); }), [4, 3]);
    } else if (type === 'obv_trend') {
      var obt = obvSeries(closes, vols);
      out.panels.push({ title: 'OBV und Durchschnitt (' + p.n + ' Tage) – investiert, wenn OBV darüber', lines: [{ name: 'OBV', color: C1, values: obt }, { name: 'Ø ' + p.n, color: C2, values: sma(obt, sp.n) }] });
    } else if (type === 'season') {
      out.note = 'Saison-Strategie: Sie hängt nur vom Kalender ab (Einstiegsmonat ' + p.start + ', Ausstiegsmonat ' + p.end + '). Die grün hinterlegten Phasen sind die Monate, in denen investiert war.';
    }
    if ((type === 'breakout' || type === 'momentum') && sp.obv > 0) {
      var obl = obvSeries(closes, vols);
      out.panels.push({ title: 'Volumen-Bestätigung: OBV über Ø ' + p.obv + ' Tage', lines: [{ name: 'OBV', color: C1, values: obl }, { name: 'Ø ' + p.obv, color: C2, values: sma(obl, sp.obv) }] });
    }
    return out;
  }


  /**
   * Beste Strategie für ein kurzes, aktuelles Zeitfenster (z. B. letzter Tag, Woche, Monat, 3/6 Monate, Jahr):
   * Parameter und Strategie werden nur mit Daten VOR dem Fenster gewählt (Trainingsdaten = längste Serie bis zum Fensterstart),
   * bewertet wird ausschließlich im Fenster. Bis 6 Monate wird auf Tageskursen bewertet (falls vorhanden), sonst auf der Hauptserie.
   * `full` ist die Hauptserie aus loadHistory (ggf. mit full.daily).
   */
  function findBestRecent(full, fee, testDays, opts) {
    var daily = (full.daily && full.daily.length > 30) ? full.daily : null;
    var evalH = (daily && testDays <= 183) ? daily : full;
    var m = evalH.length, i;
    if (m < 30) return { error: 'Zu wenig Kursdaten.' };
    var evalPpy = periodsPerYear(evalH);
    if (evalPpy < 200 && testDays < 7) return { error: 'Für einen Tag werden Tageskurse benötigt – für diesen Titel liegen nur Wochenkurse vor.' };
    var lastDate = evalH[m - 1].date;
    var cd = new Date(lastDate + 'T00:00:00Z'); cd.setUTCDate(cd.getUTCDate() - testDays);
    var cut = cd.toISOString().slice(0, 10);
    var split = -1;
    for (i = 0; i < m; i++) { if (evalH[i].date <= cut) split = i; else break; }
    if (split < 1 || m - split < 2) return { error: 'Zu wenig Kursdaten vor dem gewählten Zeitfenster.' };
    var train = full.filter(function (p) { return p.date <= cut; });
    if (spanYears(train) < 3 || train.length < 120) return { error: 'Zu wenig Trainingsdaten vor dem Zeitfenster: Für die Auswahl werden mindestens etwa 3 Jahre Kurse davor benötigt (die Langhistorie der Aktie fehlt oder ist zu kurz).' };

    var dates = evalH.map(function (h) { return h.date; }), testDates = dates.slice(split);
    function segStats(curve) { var seg = curve.slice(split); return perfStats(seg, testDates, returns(seg), evalPpy); }
    var bhRes = backtest(evalH, 'buyhold', {}, fee);
    if (bhRes.error) return { error: bhRes.error };
    var bhTest = segStats(bhRes.buyHold);
    var rows = [];
    Object.keys(STRATEGIES).forEach(function (type) {
      if (type === 'buyhold' || !usable(type, train)) return;
      var sr = searchParams(train, type, fee, opts && opts.volTarget ? { volTarget: opts.volTarget } : null);
      var best = pickBest(sr.rows, opts && opts.objective);
      if (!best) return;
      var res = backtest(evalH, type, best.params, fee, opts && opts.volTarget ? { volTarget: opts.volTarget } : null);
      if (res.error) return;
      var t = segStats(res.equity);
      rows.push({
        type: type, params: best.params, trainSharpe: best.sharpe, test: t, full: res.stats, trades: res.stats.trades,
        signalNow: res.pendingSignal,
        tradesInTest: res.trades.filter(function (x) { return x.entryDate >= testDates[0] || (!x.open && x.exitDate >= testDates[0]); }).length,
        beatsTest: t.totalReturn > bhTest.totalReturn
      });
    });
    return {
      rows: rows, bhTest: bhTest, split: split, ppy: evalPpy, window: testDays, usedDaily: evalH === daily,
      trainEnd: train[train.length - 1].date, testStart: evalH[split].date, testEnd: lastDate, days: m - 1 - split
    };
  }

  /* ---------- Historie laden ---------- */
  /**
   * Lädt die längste verfügbare Historie: long/<TICKER>.json oder – falls kürzer – die chartHistory aus der Aktie.
   * @returns {Promise<Array>} bereinigte Historie [{date, close}]
   */
  /* ---------- Tageskurse statt Wochenkurse (optional, über den Yahoo-Proxy) ---------- */
  var PREF_KEY = 'prefer_daily_history_v1';
  var DAILY_PROXY = 'https://yahoo-proxy.spamispam018.workers.dev';
  var dailyLongCache = {};
  var DAILY_MAX_YEARS = 10;

  function preferDaily() {
    try { return localStorage.getItem(PREF_KEY) === '1'; } catch (e) { return false; }
  }
  function setPreferDaily(on) {
    try { localStorage.setItem(PREF_KEY, on ? '1' : '0'); } catch (e) { /* ohne Speicher: nur für diese Sitzung */ }
    prefMemory = !!on;
  }
  var prefMemory = null;
  function wantsDaily() { return prefMemory !== null ? prefMemory : preferDaily(); }

  /**
   * Tägliche Schlusskurse (bis zu 10 Jahre) vom Proxy. Datum = Börsendatum.
   * range=max liefert bei Yahoo nur noch Monatskurse, deshalb range=10y.
   */
  function fetchDailyLong(ticker) {
    var key = String(ticker).toUpperCase();
    if (dailyLongCache[key]) return dailyLongCache[key];
    var url = DAILY_PROXY + '/?ticker=' + encodeURIComponent(key) + '&interval=1d&range=10y&t=' + Date.now();
    dailyLongCache[key] = fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (d) {
      var res = d.chart.result[0], ts = res.timestamp || [], cl = res.indicators.quote[0].close || [];
      var vo = res.indicators.quote[0].volume || [];
      var off = (res.meta && res.meta.gmtoffset) || 0, out = [];
      for (var i = 0; i < ts.length; i++) {
        if (cl[i] != null && cl[i] > 0) {
          var pt = { date: new Date((ts[i] + off) * 1000).toISOString().slice(0, 10), close: cl[i] };
          if (vo[i] > 0) pt.volume = vo[i];
          out.push(pt);
        }
      }
      if (out.length < 250) throw new Error('zu wenige Tageskurse');
      var cutoff = new Date(); cutoff.setUTCFullYear(cutoff.getUTCFullYear() - DAILY_MAX_YEARS);
      var cs = cutoff.toISOString().slice(0, 10);
      return out.filter(function (p) { return p.date >= cs; });
    });
    dailyLongCache[key].catch(function () { delete dailyLongCache[key]; });   // Fehler nicht zwischenspeichern
    return dailyLongCache[key];
  }

  function loadHistoryWeekly(ticker, fallbackHistory) {
    var fallback = cleanHistory(fallbackHistory);
    var D = window.App.Data;
    if (!D || !D.getLongHistory) return Promise.resolve(fallback);
    return D.getLongHistory(ticker).then(function (long) {
      var l = cleanHistory(long);
      if (spanYears(l) > spanYears(fallback) + 0.25) {
        l.daily = fallback;                 // genauere Tageskurse für kurze Zeiträume
        return l;
      }
      return fallback;
    }).catch(function () { return fallback; });
  }

  function loadHistory(ticker, fallbackHistory) {
    if (!wantsDaily()) return loadHistoryWeekly(ticker, fallbackHistory);
    var fallback = cleanHistory(fallbackHistory);
    return fetchDailyLong(ticker).then(function (d) {
      var c = cleanHistory(d);
      if (c.length >= 250 && spanYears(c) + 0.05 >= spanYears(fallback)) return c;
      throw new Error('Tageskurse unvollständig');
    }).catch(function () {
      return loadHistoryWeekly(ticker, fallbackHistory).then(function (h) { h.dailyFailed = true; return h; });
    });
  }

  /** Lädt die Historie eines beliebigen Tickers (z. B. Benchmark-ETF). */
  function loadHistoryFor(ticker) {
    var D = window.App.Data;
    return D.getStock(ticker).then(function (s) {
      return loadHistory(ticker, s.chartHistory);
    }).catch(function () { return []; });
  }

  /** Parameter kurz als Text, z. B. "55 / 20 / OBV 20" (0 beim Volumen-Schalter = "ohne OBV"). */
  function paramText(def, p) {
    return ((def && def.params) || []).map(function (d) {
      var v = p ? p[d.key] : null;
      if (d.key === 'obv') return v > 0 ? 'OBV ' + v : 'ohne OBV';
      return v;
    }).join(' / ');
  }

  return {
    TD: TD, RF: RF, periodsPerYear: periodsPerYear, scaleParams: scaleParams,
    mean: mean, std: std, quantile: quantile,
    cleanHistory: cleanHistory, sliceYears: sliceYears, spanYears: spanYears,
    returns: returns, cagr: cagr,
    annualVol: annualVol, sharpe: sharpe, sortino: sortino,
    varHist: varHist, cvarHist: cvarHist, drawdown: drawdown,
    alignedReturns: alignedReturns, betaCorr: betaCorr, histogram: histogram,
    sma: sma, ema: ema, rsi: rsi, validateParams: validateParams,
    STRATEGIES: STRATEGIES, defaultParams: defaultParams, computeSignals: computeSignals, backtest: backtest,
    volumesOf: volumesOf, hasVolume: hasVolume, usable: usable, obvSeries: obvSeries, rollingVwap: rollingVwap, paramText: paramText,
    regimeSeries: regimeSeries, walkForward: walkForward, walkForwardEnsemble: walkForwardEnsemble, bootstrap: bootstrap,
    OBJECTIVES: OBJECTIVES, objScore: objScore, pickBest: pickBest, pickRobust: pickRobust, wfWindows: wfWindows, spanLabel: spanLabel,
    PARAM_GRIDS: PARAM_GRIDS, gridCombos: gridCombos, searchParams: searchParams, findBest: findBest, findBestRecent: findBestRecent, indicatorSeries: indicatorSeries,
    loadHistory: loadHistory, loadHistoryFor: loadHistoryFor, preferDaily: wantsDaily, setPreferDaily: setPreferDaily
  };
})();
