/**
 * js/glossary.js – Zentrales Begriffs-Wörterbuch.
 * Jeder Fachbegriff wird überall gleich erklärt: ⓘ-Knöpfe ohne eigenes Wörterbuch greifen hierauf zurück,
 * und im App-Menü gibt es „Begriffe erklärt“ mit allen Einträgen und Suche.
 * Aufbau je Eintrag: title (verständlicher Name + Fachbegriff), text (1–2 Sätze), good/bad (Faustregel), group.
 */
window.App = window.App || {};

window.App.Glossary = (function () {
  'use strict';

  var G = {
    // Rendite & Risiko
    cagr: { group: 'Rendite & Risiko', title: 'Rendite pro Jahr (CAGR)', text: 'Die Gesamtrendite auf ein Jahr umgerechnet, mit Zinseszins. So lassen sich unterschiedlich lange Zeiträume vergleichen.', good: 'Über dem Vergleichsindex (S&P 500 langfristig etwa 7–10 % p. a.).' },
    maxdd: { group: 'Rendite & Risiko', title: 'Größter Rückgang (Max. Drawdown)', text: 'Der stärkste Verlust vom bisherigen Höchststand bis zum folgenden Tief. Zeigt, wie viel Durchhaltevermögen nötig war. −30 % braucht +43 %, um wieder auszugleichen.', good: 'Kleiner als bei Buy & Hold.', bad: 'Schlimmer als −40 % halten die meisten nicht durch.' },
    volatility: { group: 'Rendite & Risiko', title: 'Schwankung (Volatilität)', text: 'Wie stark der Kurs typischerweise auf ein Jahr gerechnet schwankt.', good: 'Unter 20 % p. a. ruhig (große Standardwerte).', bad: 'Über 40 % p. a. sehr unruhig.' },
    sharpe: { group: 'Rendite & Risiko', title: 'Rendite je Risiko (Sharpe)', text: 'Überrendite gegenüber 2 % Zins je Einheit Schwankung.', good: 'Ab 1 gut, um 0,5 mäßig.', bad: 'Unter 0: schlechter als Zinsen.' },
    sortino: { group: 'Rendite & Risiko', title: 'Rendite je Verlustrisiko (Sortino)', text: 'Wie Sharpe, zählt aber nur die Schwankung nach unten. Ausschläge nach oben werden nicht bestraft.', good: 'Ab 1,5 gut.' },
    calmar: { group: 'Rendite & Risiko', title: 'Rendite je Rückgang (Calmar)', text: 'Rendite pro Jahr geteilt durch den größten Rückgang. Je höher, desto mehr Ertrag pro ertragenem Verlust.', good: 'Ab 0,5 ordentlich, ab 1 sehr gut.' },
    beta: { group: 'Rendite & Risiko', title: 'Markt-Empfindlichkeit (Beta)', text: 'Beta 1 heißt: bewegt sich im Schnitt wie der Markt. Über 1 schwankt stärker, unter 1 ruhiger.', good: 'Unter 1 für defensive Depots.', bad: 'Über 1,5 verstärkt Marktabstürze deutlich.' },
    var: { group: 'Rendite & Risiko', title: 'Verlust an schlechten Tagen (VaR 95 %)', text: 'An 19 von 20 Tagen war der Verlust kleiner als dieser Wert. Der 20. Tag war schlechter.' },
    cvar: { group: 'Rendite & Risiko', title: 'Ø-Verlust an den schlimmsten Tagen (CVaR)', text: 'Durchschnittlicher Verlust an den 5 % schlechtesten Tagen. Zeigt, wie schlimm es wird, wenn es schlimm wird.' },
    crv: { group: 'Rendite & Risiko', title: 'Chance/Risiko (CRV)', text: 'Möglicher Gewinn bis zum Kursziel geteilt durch möglichen Verlust bis zum Stop.', good: 'Ab 2 (doppelt so viel Chance wie Risiko).', bad: 'Unter 1: mehr Risiko als Chance.' },
    exposure: { group: 'Rendite & Risiko', title: 'Investiert-Quote', text: 'Anteil der Zeit, in der die Strategie im Markt war. Der Rest lag als Cash.' },
    winrate: { group: 'Rendite & Risiko', title: 'Trefferquote', text: 'Anteil der Trades mit Gewinn. Allein wenig aussagekräftig: wenige große Gewinne können viele kleine Verluste ausgleichen.' },

    // Backtest
    buyhold: { group: 'Backtest', title: 'Kaufen und halten (Buy & Hold)', text: 'Einmal kaufen und nie verkaufen. Die Messlatte für jede Strategie.' },
    backtest: { group: 'Backtest', title: 'Rückrechnung (Backtest)', text: 'Die Strategie wird auf vergangenen Kursen durchgespielt: Signal am Schlusskurs, Kauf/Verkauf am nächsten Schlusskurs, inklusive Gebühren.' },
    walkforward: { group: 'Backtest', title: 'Realitätstest (Walk-Forward)', text: 'Die Einstellungen werden nur mit Daten bis zu einem Stichtag gesucht und danach auf dem folgenden Zeitraum gehandelt, Fenster für Fenster. So entsteht ein Ergebnis ohne Blick in die Zukunft.', good: 'Schlägt Buy & Hold in mehr als der Hälfte der Fenster.' },
    ensemble: { group: 'Backtest', title: 'Mehrheit der 3 besten (Ensemble)', text: 'Die drei besten Strategien eines Zeitraums stimmen ab: investiert, wenn mindestens zwei ein Kaufsignal haben. Ist oft stabiler als eine einzelne Strategie.' },
    bootstrap: { group: 'Backtest', title: 'Wie zufällig ist das Ergebnis? (Bandbreite)', text: 'Die Marktphasen werden 1.000-mal neu gemischt. Ergebnis: eine Spanne von schlecht bis gut und wie oft die Strategie vorn lag.', good: 'In über 60 % der Fälle vor Buy & Hold.' },
    robust: { group: 'Backtest', title: 'Robustheit', text: 'Funktionieren auch ähnliche Einstellungen? Eine Strategie, die nur mit genau einem Wert gut ist, war vermutlich Zufall (Überanpassung).' },
    overfit: { group: 'Backtest', title: 'Überanpassung (Overfitting)', text: 'Die Einstellungen passen perfekt zur Vergangenheit, aber nur zufällig. In der Zukunft funktionieren sie dann nicht mehr.' },
    objective: { group: 'Backtest', title: 'Optimierungsziel', text: 'Wonach „beste“ Einstellung entschieden wird: Rendite, Rendite je Risiko oder Rendite mit Rückgangsgrenze.' },
    stoploss: { group: 'Backtest', title: 'Stop-Loss', text: 'Verkauf, sobald der Kurs X % unter den Einstiegskurs fällt. Begrenzt Verluste, kann aber bei normalen Schwankungen auslösen.' },
    trailing: { group: 'Backtest', title: 'Nachziehender Stop (Trailing-Stop)', text: 'Der Stop wandert mit jedem neuen Hoch mit. Verkauft wird, wenn der Kurs X % vom Hoch seit dem Einstieg fällt.' },
    marketfilter: { group: 'Backtest', title: 'Markt-Filter', text: 'Investiert nur, wenn der Gesamtmarkt (S&P 500 oder MSCI World) über seiner 200-Tage-Linie liegt. Meidet große Abwärtsphasen.' },
    voltarget: { group: 'Backtest', title: 'Positionsgröße nach Schwankung (Vol-Targeting)', text: 'In unruhigen Phasen wird nur ein Teil investiert, damit die Schwankung ungefähr gleich bleibt.' },

    // Indikatoren
    sma: { group: 'Indikatoren', title: 'Gleitender Durchschnitt (SMA)', text: 'Durchschnitt der letzten N Schlusskurse. Die 200-Tage-Linie gilt als Trendlinie: darüber Aufwärts-, darunter Abwärtstrend.' },
    ema: { group: 'Indikatoren', title: 'Gewichteter Durchschnitt (EMA)', text: 'Wie der SMA, aber neuere Kurse zählen stärker. Reagiert schneller.' },
    rsi: { group: 'Indikatoren', title: 'Überkauft/Überverkauft (RSI)', text: 'Misst von 0 bis 100, wie stark die Kurse zuletzt gestiegen oder gefallen sind.', good: 'Unter 30: überverkauft, oft Erholung.', bad: 'Über 70: überkauft, Rücksetzer möglich.' },
    macd: { group: 'Indikatoren', title: 'Trendstärke (MACD)', text: 'Abstand zweier gewichteter Durchschnitte. Liegt er über seiner Signallinie, gewinnt der Aufwärtstrend an Kraft.' },
    bollinger: { group: 'Indikatoren', title: 'Schwankungsband (Bollinger)', text: 'Band um den Durchschnitt im Abstand der üblichen Schwankung. Kurse unter dem unteren Band sind ungewöhnlich tief.' },
    vwap: { group: 'Indikatoren', title: 'Volumengewichteter Durchschnittspreis (VWAP)', text: 'Durchschnittskurs, bei dem Tage mit viel Handel stärker zählen, also etwa der Einstandskurs der Marktteilnehmer.', good: 'Kurs über VWAP: Käufer im Vorteil.' },
    obv: { group: 'Indikatoren', title: 'Fließt Volumen rein oder raus? (OBV)', text: 'On-Balance-Volume: Volumen an Plus-Tagen wird addiert, an Minus-Tagen abgezogen. Steigt es, überwiegt der Kaufdruck.' },
    momentum: { group: 'Indikatoren', title: 'Momentum', text: 'Was zuletzt gestiegen ist, steigt oft noch eine Weile weiter. Gemessen als Rendite der letzten Monate.' },
    breakout: { group: 'Indikatoren', title: 'Ausbruch (Breakout)', text: 'Der Kurs schließt über dem höchsten Kurs der letzten N Tage. Signal für einen neuen Aufwärtstrend.' },
    high52: { group: 'Indikatoren', title: '52-Wochen-Hoch', text: 'Höchster Kurs des letzten Jahres. Aktien nahe dem Hoch laufen laut Studien oft weiter.' },

    // Bewertung
    pe: { group: 'Bewertung', title: 'Kurs-Gewinn-Verhältnis (KGV)', text: 'Wie viele Jahresgewinne der Börsenwert kostet.', good: 'Unter dem Branchenschnitt.', bad: 'Über 40: hohe Erwartungen eingepreist.' },
    forwardpe: { group: 'Bewertung', title: 'KGV auf erwartete Gewinne (Forward-KGV)', text: 'Wie das KGV, aber mit den von Analysten erwarteten Gewinnen der nächsten 12 Monate.' },
    peg: { group: 'Bewertung', title: 'KGV im Verhältnis zum Wachstum (PEG)', text: 'KGV geteilt durch das erwartete Gewinnwachstum.', good: 'Unter 1: günstig für das Wachstum.', bad: 'Über 2: teuer.' },
    ps: { group: 'Bewertung', title: 'Kurs-Umsatz-Verhältnis (KUV)', text: 'Börsenwert geteilt durch den Jahresumsatz. Nützlich bei Firmen ohne Gewinn.' },
    pb: { group: 'Bewertung', title: 'Kurs-Buchwert-Verhältnis (KBV)', text: 'Börsenwert im Verhältnis zum Eigenkapital laut Bilanz. Wichtig vor allem bei Banken und Versicherern.' },
    evebitda: { group: 'Bewertung', title: 'Unternehmenswert zu Betriebsgewinn (EV/EBITDA)', text: 'Gesamtwert inklusive Schulden geteilt durch den Gewinn vor Zinsen, Steuern und Abschreibungen. Vergleicht Firmen mit unterschiedlicher Verschuldung.', good: 'Unter 10 eher günstig.' },
    dcf: { group: 'Bewertung', title: 'Barwert-Methode (DCF)', text: 'Zukünftige freie Cashflows werden geschätzt und auf heute abgezinst. Das Ergebnis hängt stark von den Annahmen ab.' },
    fairvalue: { group: 'Bewertung', title: 'Fairer Wert', text: 'Geschätzter innerer Wert je Aktie aus DCF und Vergleichszahlen. Ein Richtwert, keine Garantie.' },
    target: { group: 'Bewertung', title: 'Kursziel-Potenzial', text: 'Abstand vom aktuellen Kurs zum durchschnittlichen Kursziel der Analysten.', good: 'Über +15 % bei vielen Analysten.' },
    divyield: { group: 'Bewertung', title: 'Dividendenrendite', text: 'Jährliche Dividende im Verhältnis zum Kurs.', bad: 'Sehr hohe Werte (über 8 %) sind oft ein Warnzeichen für Kürzungen.' },
    payout: { group: 'Bewertung', title: 'Ausschüttungsquote', text: 'Anteil des Gewinns, der als Dividende ausgezahlt wird.', good: 'Zwischen 30 und 60 %.', bad: 'Über 90 %: wenig Puffer.' },
    yoc: { group: 'Bewertung', title: 'Dividende auf den Kaufpreis (Yield on Cost)', text: 'Heutige Dividende im Verhältnis zu deinem Einstandskurs.' },
    fcf: { group: 'Bewertung', title: 'Freier Cashflow', text: 'Geld, das nach allen Investitionen übrig bleibt, für Dividenden, Rückkäufe oder Schuldenabbau.' },
    margin: { group: 'Bewertung', title: 'Marge', text: 'Anteil des Umsatzes, der als Gewinn bleibt (brutto, operativ oder netto).' },
    ttm: { group: 'Bewertung', title: 'Letzte 12 Monate (TTM)', text: 'Summe der letzten vier Quartale.' },
    score: { group: 'Bewertung', title: 'Score (0–100)', text: 'Gewichtete Gesamtnote der App aus Bewertung, Qualität, Wachstum, Trend und Stimmung.', good: 'Ab 65 starkes Profil.', bad: 'Unter 45 schwaches Profil.' },

    // Markt & Makro
    vix: { group: 'Markt & Makro', title: 'Angst-Barometer (VIX)', text: 'Die vom Optionsmarkt erwartete Schwankung des S&P 500.', good: 'Unter 20: ruhiger Markt.', bad: 'Über 30: Stress.' },
    curve: { group: 'Markt & Makro', title: 'Zinskurve (10 J minus 2 J)', text: 'Abstand zwischen langen und kurzen Zinsen. Negativ heißt „invertiert“, historisch ein Rezessions-Warnsignal.' },
    sahm: { group: 'Markt & Makro', title: 'Rezessions-Indikator (Sahm-Regel)', text: 'Anstieg der Arbeitslosenquote gegenüber dem Tief des Vorjahres.', bad: 'Ab 0,5 Prozentpunkten Rezessionssignal.' },
    hyspread: { group: 'Markt & Makro', title: 'Hochzins-Aufschlag', text: 'Zusatzzins riskanter Unternehmensanleihen. Steigt er schnell, wächst die Angst vor Pleiten.', bad: 'Über 5,5 Prozentpunkte: Kreditstress.' },
    breadth: { group: 'Markt & Makro', title: 'Marktbreite (Im Plus)', text: 'Anteil der Aktien mit Gewinn im Zeitraum. Steigen nur wenige große Werte, ist der Anstieg wackelig.' },
    capweighted: { group: 'Markt & Makro', title: 'Ø gewichtet', text: 'Durchschnitt, bei dem große Firmen nach Börsenwert stärker zählen, wie bei einem Index.' },
    putcall: { group: 'Markt & Makro', title: 'Put/Call-Verhältnis', text: 'Wie viele Absicherungen (Puts) auf eine Wette auf steigende Kurse (Calls) kommen.', good: 'Unter 0,7: eher optimistisch.', bad: 'Über 1: eher ängstlich.' },
    shortinterest: { group: 'Markt & Makro', title: 'Leerverkaufsquote', text: 'Anteil der Aktien, die auf fallende Kurse geliehen und verkauft wurden.', bad: 'Über 10 %: viele setzen auf Verluste.' },
    insider: { group: 'Markt & Makro', title: 'Insider-Handel', text: 'Käufe und Verkäufe von Vorstand und Aufsichtsrat. Käufe sind aussagekräftiger: verkauft wird aus vielen Gründen, gekauft meist aus Überzeugung.' },
    sentiment: { group: 'Markt & Makro', title: 'Stimmung (FinBERT)', text: 'Automatische Einschätzung von Schlagzeilen als positiv, neutral oder negativ. Keine Anlageberatung.' },
    catalyst: { group: 'Markt & Makro', title: 'Treiber (Rückenwind/Gegenwind)', text: 'Ereignisse und Themen, die eine Aktie voraussichtlich anschieben oder bremsen, etwa Zinsentscheide oder Branchentrends.' }
  };

  function get(key) { return G[key] || null; }

  /* ---------- Beispiel mit der gerade geöffneten Aktie ---------- */
  function num(v, d) { return window.App.Format ? window.App.Format.number(v, d) : String(v); }
  function pc(v, d) { return (v >= 0 ? '+' : '') + num(v, d == null ? 1 : d) + ' %'; }
  function closesOf(st, n) {
    var c = ((st && st.chartHistory) || []).map(function (p) { return Number(p.close); }).filter(function (v) { return v > 0; });
    return n ? c.slice(-n) : c;
  }
  function volStats(st) {
    var c = closesOf(st, 253);
    if (c.length < 60) return null;
    var r = [], i, peak = c[0], dd = 0;
    for (i = 1; i < c.length; i++) r.push(c[i] / c[i - 1] - 1);
    var m = r.reduce(function (a, b) { return a + b; }, 0) / r.length;
    var sd = Math.sqrt(r.reduce(function (a, b) { return a + (b - m) * (b - m); }, 0) / (r.length - 1));
    for (i = 0; i < c.length; i++) { if (c[i] > peak) peak = c[i]; dd = Math.min(dd, c[i] / peak - 1); }
    return { vol: sd * Math.sqrt(252) * 100, dd: dd * 100, sharpe: sd > 0 ? (m * 252 - 0.02) / (sd * Math.sqrt(252)) : null, ret: (c[c.length - 1] / c[0] - 1) * 100 };
  }
  var EX = {
    pe: function (s) { var v = (s.ratios || {}).peTrailing; return v > 0 ? 'KGV ' + num(v, 1) : null; },
    forwardpe: function (s) { var v = (s.ratios || {}).peForward; return v > 0 ? 'Forward-KGV ' + num(v, 1) : null; },
    peg: function (s) { var v = (s.ratios || {}).pegRatio; return v > 0 ? 'PEG ' + num(v, 2) : null; },
    divyield: function (s) { var v = (s.ratios || {}).dividendYield; return v != null ? 'Dividendenrendite ' + num(v, 2) + ' %' : null; },
    beta: function (s) { var v = (s.ratios || {}).beta; return v != null && isFinite(v) ? 'Beta ' + num(v, 2) + (v > 1.1 ? ' – schwankt stärker als der Markt' : v < 0.9 ? ' – ruhiger als der Markt' : ' – etwa wie der Markt') : null; },
    margin: function (s) { var v = (s.ratios || {}).profitMargins; if (v == null) return null; v = Math.abs(v) < 5 ? v * 100 : v; return 'Nettomarge ' + num(v, 1) + ' %'; },
    target: function (s) { var t = ((s.analysts || {}).targets || {}).mean, p = (s.quote || {}).price; return t > 0 && p > 0 ? 'Ø-Kursziel ' + num(t, 2) + ' → ' + pc((t / p - 1) * 100, 0) : null; },
    volatility: function (s) { var v = volStats(s); return v ? 'Schwankung ' + num(v.vol, 0) + ' % p. a. (letztes Jahr)' : null; },
    maxdd: function (s) { var v = volStats(s); return v ? 'Größter Rückgang im letzten Jahr ' + num(v.dd, 1) + ' %' : null; },
    sharpe: function (s) { var v = volStats(s); return v && v.sharpe != null ? 'Sharpe im letzten Jahr ' + num(v.sharpe, 2) + ' (Kaufen und halten)' : null; },
    cagr: function (s) { var v = volStats(s); return v ? 'Rendite im letzten Jahr ' + pc(v.ret) : null; },
    rsi: function (s) {
      var Q = window.App.Quant, c = closesOf(s, 300);
      if (!Q || c.length < 30) return null;
      var r = Q.rsi(c, 14), v = r[r.length - 1];
      return v != null ? 'RSI(14) ' + num(v, 0) + (v < 30 ? ' – überverkauft' : v > 70 ? ' – überkauft' : ' – neutral') : null;
    },
    sma: function (s) {
      var Q = window.App.Quant, c = closesOf(s);
      if (!Q || c.length < 200) return null;
      var m = Q.sma(c, 200), v = m[m.length - 1], px = c[c.length - 1];
      return v ? 'Kurs ' + pc((px / v - 1) * 100) + (px >= v ? ' über' : ' unter') + ' der 200-Tage-Linie' : null;
    },
    vwap: function (s) {
      var Q = window.App.Quant, h = (s.chartHistory || []).slice(-260);
      if (!Q || !Q.rollingVwap || h.length < 60) return null;
      var c = h.map(function (p) { return Number(p.close); }), v = h.map(function (p) { return Number(p.volume) || 0; });
      var w = Q.rollingVwap(c, v, 50), x = w[w.length - 1], px = c[c.length - 1];
      return x ? 'Kurs ' + pc((px / x - 1) * 100) + (px >= x ? ' über' : ' unter') + ' dem VWAP (50 Tage)' : null;
    },
    obv: function (s) {
      var Q = window.App.Quant, h = (s.chartHistory || []).slice(-260);
      if (!Q || !Q.obvSeries || h.length < 60) return null;
      var c = h.map(function (p) { return Number(p.close); }), v = h.map(function (p) { return Number(p.volume) || 0; });
      if (!v.some(function (x) { return x > 0; })) return null;
      var o = Q.obvSeries(c, v), m = Q.sma(o, 50), a = o[o.length - 1], b = m[m.length - 1];
      return b != null ? 'OBV ' + (a > b ? 'über' : 'unter') + ' seinem 50-Tage-Schnitt – ' + (a > b ? 'Kaufdruck überwiegt' : 'Verkaufsdruck überwiegt') : null;
    },
    high52: function (s) { var c = closesOf(s, 252); if (c.length < 60) return null; var hi = Math.max.apply(null, c); return 'Kurs ' + pc((c[c.length - 1] / hi - 1) * 100) + ' unter dem 52-Wochen-Hoch'; },
    momentum: function (s) { var c = closesOf(s, 127); return c.length > 100 ? '6 Monate: ' + pc((c[c.length - 1] / c[0] - 1) * 100) : null; },
    putcall: function (s) { var o = (s.options || {}).summary; return o && o.putCallRatio != null ? 'Put/Call ' + num(o.putCallRatio, 2) : null; },
    insider: function (s) {
      var tr = ((s.insider || {}).trades) || [];
      if (!tr.length) return null;
      var b = tr.filter(function (t) { return t.type === 'Buy'; }).length, x = tr.filter(function (t) { return t.type === 'Sell'; }).length;
      return b + ' Käufe, ' + x + ' Verkäufe in den gemeldeten Daten';
    }
  };
  /** Beispiel-Satz für die geöffnete Aktie oder null. */
  function example(key) {
    var cur = window.App.CurrentStock ? window.App.CurrentStock() : null;
    if (!cur || !EX[key]) return null;
    try {
      var t = EX[key](cur);
      return t ? { ticker: cur.ticker || (cur.quote && cur.quote.symbol) || '', text: t } : null;
    } catch (e) { return null; }
  }

  /** HTML-Text für eine Info-Box (Erklärung + Faustregeln). */
  function textHtml(e) {
    var esc = window.App.UI ? window.App.UI.esc : function (s) { return s; };
    return esc(e.text) +
      (e.good ? '<div class="gl-rule gl-good">✓ ' + esc(e.good) + '</div>' : '') +
      (e.bad ? '<div class="gl-rule gl-bad">! ' + esc(e.bad) + '</div>' : '');
  }

  /** Eintrag im Format von UI.bindInfo ({ title, text }). */
  function entry(key) {
    var e = G[key];
    if (!e) return null;
    var ex = example(key), esc = window.App.UI ? window.App.UI.esc : function (x) { return x; };
    return { title: e.title, text: textHtml(e) + (ex ? '<div class="gl-ex">Bei ' + esc(ex.ticker) + ': <b>' + esc(ex.text) + '</b></div>' : '') };
  }

  /** Sheet mit allen Begriffen, gruppiert, mit Suche. focusKey klappt einen Begriff direkt auf. */
  function open(focusKey) {
    var UI = window.App.UI, esc = UI.esc;
    var groups = {};
    Object.keys(G).forEach(function (k) { (groups[G[k].group] = groups[G[k].group] || []).push(k); });
    var html = '<div class="sheet-header"><h3 style="font-size:1.05rem;font-weight:700;">Begriffe erklärt</h3></div>' +
      '<input type="search" id="gl-search" class="form-input" placeholder="Sharpe, KGV, Drawdown" style="width:100%;margin-bottom:10px;" aria-label="Begriff suchen">' +
      '<div id="gl-list">';
    Object.keys(groups).forEach(function (g) {
      html += '<div class="gl-group" data-gl-group><div class="gl-group-title">' + esc(g) + '</div>';
      groups[g].forEach(function (k) {
        var e = G[k];
        html += '<details class="gl-item" data-gl="' + k + '"' + (k === focusKey ? ' open' : '') + '><summary>' + esc(e.title) + '</summary><div class="gl-text">' + entry(k).text + '</div></details>';
      });
      html += '</div>';
    });
    html += '</div>';
    UI.openSheet(html, function (root) {
      var inp = root.querySelector('#gl-search');
      inp.oninput = function () {
        var q = inp.value.trim().toLowerCase();
        root.querySelectorAll('.gl-item').forEach(function (d) {
          var e = G[d.getAttribute('data-gl')];
          var hit = !q || (e.title + ' ' + e.text).toLowerCase().indexOf(q) !== -1;
          d.style.display = hit ? '' : 'none';
          if (q && hit) d.open = true;
        });
        root.querySelectorAll('[data-gl-group]').forEach(function (g) {
          var any = Array.prototype.some.call(g.querySelectorAll('.gl-item'), function (d) { return d.style.display !== 'none'; });
          g.style.display = any ? '' : 'none';
        });
      };
      if (focusKey) {
        var el = root.querySelector('[data-gl="' + focusKey + '"]');
        if (el) setTimeout(function () { el.scrollIntoView({ block: 'center' }); }, 60);
      }
    });
  }

  return { get: get, entry: entry, open: open, example: example, all: G };
})();
