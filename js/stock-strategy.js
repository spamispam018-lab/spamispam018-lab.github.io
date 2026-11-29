/**
 * js/stock-strategy.js
 * Backtest-Tab der Aktiendetailseite: Handelsstrategien auf der Kurshistorie der einzelnen Aktie simulieren
 * (SMA-Crossover, Kurs über SMA, RSI, Breakout, Momentum) und mit Buy & Hold vergleichen.
 * Berechnung in js/quant.js. Der Screener-Backtest (js/backtest.js) bleibt unverändert.
 */

window.App = window.App || {};

window.App.StockStrategy = (function () {
  'use strict';

  var Q = function () { return window.App.Quant; };
  var F = function () { return window.App.Format; };

  var PERIODS = [
    { key: '1Y', label: '1 Jahr', years: 1 },
    { key: '2Y', label: '2 Jahre', years: 2 },
    { key: '5Y', label: '5 Jahre', years: 5 },
    { key: '10Y', label: '10 Jahre', years: 10 },
    { key: 'MAX', label: 'Max.', years: null }
  ];

  // Ansicht der Charts (nur Ausschnitt, die Simulation läuft über den gewählten Zeitraum)
  var VIEWS = [
    { key: 'ALL', label: 'Alles', days: null },
    { key: '5Y', label: '5 J.', days: 1826 },
    { key: '2Y', label: '2 J.', days: 730 },
    { key: '1Y', label: '1 J.', days: 365 },
    { key: '6M', label: '6 M.', days: 182 },
    { key: '3M', label: '3 M.', days: 91 }
  ];

  /** Einstellungen offen? Profi-Ansicht: standardmäßig offen, sonst zu; danach gilt die Wahl des Nutzers. */
  function setOpenNow() {
    if (state.setOpen != null) return state.setOpen;
    return !!(window.App.UI && window.App.UI.isExpert && window.App.UI.isExpert());
  }
  var state = { type: 'sma_cross', params: {}, period: 'MAX', view: 'ALL', fee: 0.1, helpOpen: false, bestWin: '30p', collapsed: { search: false, best: false, wf: false },
    risk: { stop: 0, trail: 0, target: 0, market: 'none', volTarget: 0 }, heat: 'excess',
    objective: 'sharpe', ddCap: 20, wfMode: 'single', tab: 'auto', wfTrain: 'auto', wfTest: 'auto' };

  // Markt-Filter: Index-ETFs aus den App-Daten
  var MARKETS = [
    { key: 'none', label: 'Kein Markt-Filter' },
    { key: 'SXR8.DE', label: 'S&P 500 über 200-Tage-Linie' },
    { key: 'EXS1.DE', label: 'DAX über 200-Tage-Linie' },
    { key: 'EUNL.DE', label: 'MSCI World über 200-Tage-Linie' }
  ];
  var marketCache = {};

  /** Risikoregeln als Optionen für Q.backtest (Prozent -> Anteil), Markt-Filter passend zu den Daten der Aktie. */
  function optsFor(hist) {
    var r = state.risk, o = { stop: r.stop / 100, trail: r.trail / 100, target: r.target / 100, volTarget: (r.volTarget || 0) / 100,
      objective: { key: state.objective, maxDD: state.ddCap } };
    if (r.market === 'none') return Promise.resolve(o);
    var ck = r.market + (Q().preferDaily() ? ':d' : '');
    if (!marketCache[ck]) marketCache[ck] = Q().loadHistoryFor(r.market);
    return marketCache[ck].then(function (mh) {
      var reg = Q().regimeSeries(mh, hist.map(function (h) { return h.date; }), 200);
      if (reg) o.regime = reg; else o.marketMissing = true;
      return o;
    }).catch(function () { o.marketMissing = true; return o; });
  }

  function riskText(o) {
    var r = state.risk, parts = [];
    if (r.stop > 0) parts.push('Stop-Loss −' + F().number(r.stop, 1) + ' %');
    if (r.trail > 0) parts.push('Trailing-Stop −' + F().number(r.trail, 1) + ' %');
    if (r.target > 0) parts.push('Gewinnziel +' + F().number(r.target, 1) + ' %');
    if (r.volTarget > 0) parts.push('Ziel-Schwankung ' + F().number(r.volTarget, 0) + ' % p. a.');
    if (r.market !== 'none') {
      var m = MARKETS.filter(function (x) { return x.key === r.market; })[0];
      parts.push((o && o.marketMissing ? 'Markt-Filter nicht verfügbar (keine Kurse für ' : 'nur wenn ') + esc(m ? m.label : r.market) + (o && o.marketMissing ? ')' : ''));
    }
    return parts.join(' · ');
  }
  var BEST_WINS = [['30p', 'Letzte 30 %'], ['YTD', 'Seit 1. Januar'], ['1Y', '1 Jahr'], ['6M', '6 Monate'], ['3M', '3 Monate'], ['1M', '1 Monat'], ['1W', '1 Woche'], ['1D', '1 Tag']];
  var BEST_DAYS = { '1Y': 365, '6M': 182, '3M': 91, '1M': 30, '1W': 7, '1D': 1 };
  /** Tage im Bewertungsfenster; "YTD" = seit dem 1. Januar des laufenden Jahres. */
  function bestDays(key) {
    if (key !== 'YTD') return BEST_DAYS[key];
    var now = new Date(), jan1 = new Date(now.getFullYear(), 0, 1);
    return Math.max(2, Math.round((now - jan1) / 86400000) + 1);
  }

  // Erklärungen für die ⓘ-Knöpfe
  var BT_INFO = {
    total: { title: 'Gesamtrendite', text: 'Der Gewinn oder Verlust über den ganzen gewählten Zeitraum, nach Kosten.' },
    cagr: { title: 'Rendite p. a. (CAGR)', text: 'Die Gesamtrendite auf ein Jahr umgerechnet (mit Zinseszins), damit sich verschieden lange Zeiträume vergleichen lassen.' },
    vol: { title: 'Volatilität p. a.', text: 'Wie stark der Wert der Strategie schwankt (Standardabweichung der Tagesrenditen, aufs Jahr hochgerechnet). Zeiten in Cash dämpfen sie.' },
    maxdd: { title: 'Größter Rückgang (Max. Drawdown)', text: 'Der größte Rückgang vom bisherigen Höchststand bis zum folgenden Tief. Er zeigt, wie viel Durchhaltevermögen die Strategie verlangt hätte. Ein Minus von 30 % braucht +43 %, um wieder auszugleichen.' },
    sharpe: { title: 'Rendite je Risiko (Sharpe)', text: 'Überrendite gegenüber 2 % Zins je Einheit Schwankung. Unter 0: schlechter als Zinsen; um 0,5: mäßig; ab 1: gut. Nur historisch und bei kurzen Zeiträumen wenig belastbar.' },
    calmar: { title: 'Rendite je Rückgang (Calmar)', text: 'Rendite p. a. geteilt durch den größten Rückgang. Je höher, desto mehr Ertrag pro ertragenem Verlust.' },
    exposure: { title: 'Zeit investiert', text: 'Anteil der Handelstage mit Position. Eine Strategie, die nur halb so lange investiert war und ähnlich viel verdient hat, hat das mit weniger Marktrisiko geschafft.' },
    trades: { title: 'Anzahl Trades', text: 'Wie oft gekauft und wieder verkauft wurde. Bei unter etwa 10 Trades ist das Ergebnis eher Zufall als Beleg.' },
    winrate: { title: 'Trefferquote', text: 'Anteil der Trades mit Gewinn. Allein wenig aussagekräftig: Trendfolger gewinnen oft nur in 35–45 % der Trades, dafür mit großen Gewinnen; Gegenstrategien gewinnen oft häufig, aber klein.' },
    avg: { title: 'Ø Trade', text: 'Durchschnittliche Rendite pro Trade, nach Kosten. Zusammen mit der Trefferquote zeigt sie, ob die Strategie von vielen kleinen oder wenigen großen Gewinnen lebt.' },
    extremes: { title: 'Bester / schlechtester Trade', text: 'Die Spanne der einzelnen Trade-Ergebnisse. Ein einzelner sehr großer Gewinn kann das Gesamtergebnis stark prägen.' },
    signal: { title: 'Signal heute', text: 'Was die Regel am letzten Schlusskurs sagt. Ausgeführt würde sie – wie im Backtest – erst am nächsten Handelstag.' },
    rules: { title: 'Regeln der Simulation', text: 'Signal am Schlusskurs, Ausführung am nächsten Schlusskurs (kein Blick in die Zukunft). Nur Long, voll investiert oder Cash ohne Zinsen. Kosten fallen bei jedem Kauf und Verkauf an.' },
    pitfalls: { title: 'Typische Fallstricke', text: '<strong>Überanpassung:</strong> Wer Parameter so lange dreht, bis die Kurve schön aussieht, optimiert auf die Vergangenheit. Robust ist eine Einstellung, die auch bei Nachbarwerten (z. B. 40/180 statt 50/200) ähnlich funktioniert. <strong>Auswahlverzerrung:</strong> Du testest eine Aktie, die es heute noch gibt und die du kennst; gescheiterte Titel fehlen. <strong>Wenige Trades:</strong> Bei unter etwa 10 Trades ist das Ergebnis Zufall, nicht Beleg. <strong>Währung:</strong> Kurse sind in Euro umgerechnet, Wechselkurse fließen ins Ergebnis ein.' }
  };

  function info(key) { return window.App.UI && window.App.UI.info ? window.App.UI.info(key) : ''; }
  function bindInfo(root) { if (window.App.UI && window.App.UI.bindInfo) window.App.UI.bindInfo(root, BT_INFO); }

  var histCache = {};

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function pct(v, d, signed) {
    if (v == null || !isFinite(v)) return '—';
    return (signed && v > 0 ? '+' : '') + F().number(v, d == null ? 1 : d) + ' %';
  }
  function shortDate(d) { return d ? d.slice(8, 10) + '.' + d.slice(5, 7) + '.' + d.slice(2, 4) : ''; }

  function num(v, d) { return (v == null || !isFinite(v)) ? '—' : F().number(v, d == null ? 2 : d); }
  function tone(v) { return v == null || !isFinite(v) ? '' : v >= 0 ? 'var(--bullish)' : 'var(--bearish)'; }


  function riskInput(key, label) {
    var v = state.risk[key];
    return '<div><label for="bt-r-' + key + '" style="font-size:0.72rem;color:var(--text-dim);">' + label + '</label>' +
      '<input id="bt-r-' + key + '" data-bt-risk="' + key + '" class="search-input" type="number" min="0" max="95" step="1" inputmode="decimal" value="' + (v || 0) + '" style="width:100%;margin-top:4px;padding-left:12px;"></div>';
  }

  function currentParams() {
    var defs = Q().STRATEGIES[state.type].params;
    var out = {};
    defs.forEach(function (d) {
      var v = Number(state.params[state.type + '.' + d.key]);
      if (!isFinite(v) || v <= 0) { out[d.key] = d.def; return; }
      v = d.float ? Math.round(v * 100) / 100 : Math.round(v);
      out[d.key] = Math.min(d.max, Math.max(d.min, v));       // in den erlaubten Bereich zwingen
    });
    return out;
  }

  function render(container, stock) {
    bindInfo(container); // ⓘ-Klicks im ganzen Modul (auch Parameter-Suche)
    var ticker = (stock.ticker || (stock.profile && stock.profile.ticker) || '').toUpperCase();
    state.__stock = stock;
    container.innerHTML = '<div class="state-box"><div class="spinner"></div><p>Lade Kurshistorie…</p></div>';

    var ck = ticker + (Q().preferDaily() ? ':d' : '');
    if (!histCache[ck]) histCache[ck] = Q().loadHistory(ticker, stock.chartHistory);
    histCache[ck].then(function (full) {
      if (full.length < 60) {
        container.innerHTML = '<div class="state-box"><p>Zu wenig Kursdaten für einen Backtest (mindestens 60 Handelstage).</p></div>';
        return;
      }
      drawForm(container, stock, ticker, full);
    }).catch(function (err) {
      container.innerHTML = '<div class="state-box"><p>Backtest nicht verfügbar: ' + esc(err && err.message) + '</p></div>';
    });
  }

  function drawForm(container, stock, ticker, full) {
    var q = Q();
    var span = q.spanYears(full);
    var avail = PERIODS.filter(function (p) { return p.years == null || p.years <= span + 0.05; });
    if (!avail.some(function (p) { return p.key === state.period; })) state.period = avail[avail.length - 1].key;

    var stratOpts = Object.keys(q.STRATEGIES).map(function (k) {
      return '<option value="' + k + '"' + (k === state.type ? ' selected' : '') + '>' + esc(q.STRATEGIES[k].label) + '</option>';
    }).join('');

    var chips = avail.map(function (p) {
      return '<button class="chip-btn ' + (p.key === state.period ? 'active' : '') + '" data-bt-period="' + p.key + '">' + p.label + '</button>';
    }).join('');

    var tab = function (k, l) { return '<button class="chip-btn ' + (state.tab === k ? 'active' : '') + '" data-bt-tab="' + k + '" style="flex:1;justify-content:center;">' + l + '</button>'; };
    var pane = function (k) { return ' data-bt-pane="' + k + '"' + (state.tab === k ? '' : ' style="display:none;"'); };
    var prof = profileOf();
    var html = '' +
      '<div id="bt-saved"></div>' +
      '<div style="display:flex;gap:6px;margin:4px 0 12px;">' + tab('auto', 'Beste finden') + tab('manual', 'Selbst testen') + tab('pro', 'Profi-Werkzeuge') + '</div>' +

      // ---------- Einstellungen (eine Zeile, aufklappbar) ----------
      '<div class="card" style="padding:10px 14px;">' +
        '<div id="bt-set-toggle" style="display:flex;align-items:center;gap:8px;cursor:pointer;">' +
          '<span id="bt-set-sum" style="flex:1;min-width:0;font-size:0.76rem;color:var(--text-muted);line-height:1.4;"></span>' +
          '<span style="font-size:0.74rem;font-weight:700;white-space:nowrap;">⚙ Einstellungen <span id="bt-set-arrow">' + (setOpenNow() ? '▴' : '▾') + '</span></span></div>' +
        '<div id="bt-settings" style="display:' + (setOpenNow() ? 'flex' : 'none') + ';margin-top:12px;flex-direction:column;gap:10px;">' +
          '<div><div style="font-size:0.72rem;color:var(--text-dim);margin-bottom:4px;">Zeitraum</div>' +
            '<div class="horizontal-scroll-row" style="margin-bottom:0;padding-bottom:0;">' + chips + '</div></div>' +
          '<div><div style="font-size:0.72rem;color:var(--text-dim);margin-bottom:4px;">Kursdaten</div>' +
            '<div class="horizontal-scroll-row" style="margin-bottom:0;padding-bottom:0;">' +
              '<button class="chip-btn ' + (q.preferDaily() ? '' : 'active') + '" data-bt-data="weekly">Wochenkurse (lange Historie)</button>' +
              '<button class="chip-btn ' + (q.preferDaily() ? 'active' : '') + '" data-bt-data="daily">Tageskurse</button></div>' +
            '<div style="font-size:0.7rem;color:var(--text-dim);margin-top:4px;line-height:1.4;">' +
              (full.dailyFailed ? '<span style="color:var(--bearish);">Tageskurse konnten nicht geladen werden – es werden Wochenkurse verwendet.</span> ' : '') +
              'Aktuell: ' + (q.periodsPerYear(full) >= 200 ? 'Tageskurse' : (q.periodsPerYear(full) >= 40 ? 'Wochenkurse' : 'Monatskurse')) + ', ' + full.length + ' Datenpunkte, ' + F().date(full[0].date) + ' – ' + F().date(full[full.length - 1].date) + '.</div></div>' +
          '<div><label for="bt-fee" style="font-size:0.72rem;color:var(--text-dim);">Kosten je Kauf/Verkauf (%)</label>' +
            '<input id="bt-fee" class="search-input" type="number" min="0" max="5" step="0.05" inputmode="decimal" value="' + state.fee + '" style="width:100%;margin-top:4px;padding-left:12px;"></div>' +
          '<div><label for="bt-obj" style="font-size:0.72rem;color:var(--text-dim);">„Beste“ Strategie auswählen nach</label>' +
            '<div style="display:flex;gap:8px;margin-top:4px;">' +
              '<select id="bt-obj" class="sort-select" style="flex:1;">' +
                [['sharpe', 'Rendite je Risiko (Sharpe)'], ['sortino', 'Rendite je Verlustrisiko (Sortino)'], ['calmar', 'Rendite je Rückgang (Calmar)'], ['total', 'Höchste Rendite'], ['ddcap', 'Höchste Rendite mit Rückgangs-Grenze']]
                  .map(function (o) { return '<option value="' + o[0] + '"' + (state.objective === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>' +
              '<input id="bt-ddcap" class="search-input" type="number" min="5" max="80" step="1" inputmode="decimal" value="' + state.ddCap + '" title="Größter erlaubter Drawdown in %" style="width:80px;padding-left:10px;' + (state.objective === 'ddcap' ? '' : 'display:none;') + '"></div>' +
            '<div id="bt-ddcap-note" style="font-size:0.7rem;color:var(--text-dim);margin-top:4px;' + (state.objective === 'ddcap' ? '' : 'display:none;') + '">Feld rechts: größter erlaubter Rückgang in %.</div></div>' +
          '<div><div style="font-size:0.72rem;color:var(--text-dim);margin-bottom:4px;">Walk-Forward: Training</div>' +
            '<div class="horizontal-scroll-row" style="margin-bottom:0;padding-bottom:0;">' +
              [['auto', 'Auto'], [0.5, '6 Mon.'], [1, '1 J.'], [2, '2 J.'], [3, '3 J.'], [5, '5 J.']].map(function (o) {
                return '<button class="chip-btn ' + (String(state.wfTrain) === String(o[0]) ? 'active' : '') + '" data-bt-wftrain="' + o[0] + '" style="flex-shrink:0;">' + o[1] + '</button>'; }).join('') + '</div>' +
            '<div style="font-size:0.72rem;color:var(--text-dim);margin:6px 0 4px;">Walk-Forward: Testfenster</div>' +
            '<div class="horizontal-scroll-row" style="margin-bottom:0;padding-bottom:0;">' +
              [['auto', 'Auto'], [0.25, 'Quartal'], [0.5, 'Halbjahr'], [1, 'Jahr']].map(function (o) {
                return '<button class="chip-btn ' + (String(state.wfTest) === String(o[0]) ? 'active' : '') + '" data-bt-wftest="' + o[0] + '" style="flex-shrink:0;">' + o[1] + '</button>'; }).join('') + '</div>' +
            '<div style="font-size:0.7rem;color:var(--text-dim);line-height:1.4;margin-top:4px;">Auto passt sich der Datenlänge an: Bei kurzen Zeiträumen (z. B. 2 Jahre) wird kürzer trainiert und quartalsweise getestet, damit mindestens 4 Testfenster entstehen.</div></div>' +
          '<div style="border:1px solid var(--border);border-radius:var(--radius-sm);padding:8px 10px;">' +
            '<div style="font-size:0.78rem;font-weight:700;">Risikoregeln &amp; Markt-Filter <span id="bt-risk-sum" style="font-weight:400;color:var(--text-dim);"></span></div>' +
            '<div style="font-size:0.7rem;color:var(--text-dim);line-height:1.4;margin:4px 0 8px;">Gelten für alle Strategien. 0 = aus. Ausgeführt am nächsten Schlusskurs; nach einem Stopp erst bei neuem Kaufsignal wieder einsteigen.</div>' +
            '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;">' +
              riskInput('stop', 'Stop-Loss (%)') + riskInput('trail', 'Trailing-Stop (%)') + riskInput('target', 'Gewinnziel (%)') + riskInput('volTarget', 'Ziel-Schwankung (% p. a.)') + '</div>' +
            '<div style="font-size:0.7rem;color:var(--text-dim);line-height:1.4;margin-top:4px;">Ziel-Schwankung: Ist die Aktie unruhiger als das Ziel, wird nur ein Teil investiert (bei doppelter Schwankung die Hälfte).</div>' +
            '<label for="bt-market" style="display:block;font-size:0.72rem;color:var(--text-dim);margin-top:8px;">Markt-Filter</label>' +
            '<select id="bt-market" class="sort-select" style="width:100%;margin-top:4px;">' +
              MARKETS.map(function (m) { return '<option value="' + m.key + '"' + (m.key === state.risk.market ? ' selected' : '') + '>' + esc(m.label) + '</option>'; }).join('') + '</select></div>' +
        '</div></div>' +

      // ---------- Reiter: Automatisch ----------
      '<div' + pane('auto') + '>' +
        '<div class="card">' +
          '<div style="font-size:0.86rem;font-weight:700;">Was ist dir wichtig?</div>' +
          '<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin-top:6px;">' +
            [['sharpe', 'Ausgewogen', 'Rendite & Risiko'], ['calmar', 'Sicherheit', 'kleine Verluste'], ['total', 'Max. Rendite', 'egal wie wild']].map(function (o) {
              return '<button class="chip-btn ' + (prof === o[0] ? 'active' : '') + '" data-bt-prof="' + o[0] + '" style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;height:auto;min-height:52px;min-width:0;padding:8px 4px;border-radius:14px;white-space:normal;text-align:center;line-height:1.2;">' +
                '<span style="font-weight:700;font-size:0.8rem;">' + o[1] + '</span><span style="font-size:0.64rem;opacity:0.8;">' + o[2] + '</span></button>';
            }).join('') + '</div>' +
          '<div style="font-size:0.86rem;font-weight:700;margin-top:12px;">Schutz durch Stopps?</div>' +
          '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin-top:6px;">' +
            '<button class="chip-btn" data-bt-stopchip="none" style="justify-content:center;min-width:0;border-radius:14px;white-space:normal;">Nein</button>' +
            '<button class="chip-btn" data-bt-stopchip="trail" style="justify-content:center;min-width:0;border-radius:14px;white-space:normal;text-align:center;">Ja, Stopp bei −15 %</button></div>' +
          '<button class="chip-btn active" id="bt-auto-btn" style="width:100%;height:46px;justify-content:center;font-weight:800;margin-top:14px;">🔎 Beste Strategie finden</button>' +
          '<div style="font-size:0.7rem;color:var(--text-dim);line-height:1.4;margin-top:6px;text-align:center;">Testet 13 Strategien und das Ensemble rollierend, nur mit Zeiträumen, die die Suche nie gesehen hat. Dauert auf dem Handy etwa 30–90 Sekunden.</div>' +
        '</div>' +
        '<div id="bt-auto"></div>' +
      '</div>' +

      // ---------- Reiter: Selbst testen ----------
      '<div' + pane('manual') + '>' +
        '<div class="card"><div style="display:flex;flex-direction:column;gap:10px;">' +
          '<div><label for="bt-type" style="font-size:0.72rem;color:var(--text-dim);">Strategie</label>' +
            '<select id="bt-type" class="sort-select" style="width:100%;margin-top:4px;">' + stratOpts + '</select>' +
            '<div id="bt-desc" style="font-size:0.74rem;color:var(--text-muted);margin-top:6px;line-height:1.4;"></div>' +
            '<details id="bt-explain-wrap" style="margin-top:6px;"><summary style="font-size:0.75rem;color:var(--accent-purple-light);cursor:pointer;">Wie funktioniert diese Strategie?</summary>' +
              '<div id="bt-explain" style="font-size:0.78rem;color:var(--text-dim);line-height:1.55;margin-top:8px;"></div></details></div>' +
          '<div id="bt-params" style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;"></div>' +
          '<button class="chip-btn active" id="bt-run" style="height:44px;justify-content:center;font-weight:800;">Testen</button>' +
        '</div></div>' +
        '<div id="bt-single-results"></div>' +
      '</div>' +

      // ---------- Reiter: Profi ----------
      '<div' + pane('pro') + '>' +
        '<div class="card"><div style="display:flex;flex-direction:column;gap:8px;">' +
          '<div style="font-size:0.74rem;color:var(--text-muted);line-height:1.45;">Werkzeuge für die gerade im Reiter „Selbst testen“ gewählte Strategie: <b id="bt-pro-strat"></b></div>' +
          proBtn('bt-search-btn', 'Robustheit', 'Parameter-Suche mit Farbkarte') +
          proBtn('bt-wf-btn', 'Realitätstest (Walk-Forward)', 'Rollierend ohne Blick in die Zukunft, auch als Mehrheit der 3 besten') +
          proBtn('bt-best-btn', 'Strategien vergleichen', 'Alle Strategien mit Testzeitraum, z. B. seit 1. Januar') +
          proBtn('bt-live-btn', 'Intraday-Signale', 'Signal mit heutigem Kursverlauf') +
        '</div></div>' +
        '<div id="bt-wf"></div><div id="bt-best"></div><div id="bt-search"></div>' +
      '</div>';

    container.innerHTML = html;


    function drawParams() {
      var def = q.STRATEGIES[state.type];
      container.querySelector('#bt-desc').textContent = def.desc;
      container.querySelector('#bt-explain').innerHTML = def.explain || '';
      var cur = currentParams();
      container.querySelector('#bt-params').innerHTML = def.params.map(function (p) {
        return '<div><label for="bt-p-' + p.key + '" style="font-size:0.72rem;color:var(--text-dim);">' + esc(p.label) + '</label>' +
          '<input id="bt-p-' + p.key + '" data-pkey="' + p.key + '" class="search-input" type="number" min="' + p.min + '" max="' + p.max + '" step="' + (p.step || 1) + '" inputmode="decimal" value="' + cur[p.key] + '" style="width:100%;margin-top:4px;padding-left:12px;"></div>';
      }).join('');
      container.querySelectorAll('#bt-params input').forEach(function (inp) {
        inp.oninput = function () { state.params[state.type + '.' + inp.getAttribute('data-pkey')] = inp.value; };
      });
    }
    drawParams();
    container.__drawParams = drawParams;

    container.querySelector('#bt-type').onchange = function (e) {
      state.type = e.target.value;
      drawParams();
    };
    container.querySelectorAll('[data-bt-period]').forEach(function (btn) {
      btn.onclick = function () {
        state.period = btn.getAttribute('data-bt-period');
        container.querySelectorAll('[data-bt-period]').forEach(function (b) { b.classList.toggle('active', b === btn); });
      };
    });
    container.querySelector('#bt-fee').oninput = function (e) {
      var v = Number(e.target.value);
      state.fee = isFinite(v) && v >= 0 ? v : 0.1;
    };
    container.querySelectorAll('[data-bt-data]').forEach(function (btn) {
      btn.onclick = function () {
        var wantDaily = btn.getAttribute('data-bt-data') === 'daily';
        if (wantDaily === q.preferDaily()) return;
        q.setPreferDaily(wantDaily);
        render(container, stock);
      };
    });
    var updSettings = function () {
      var per = PERIODS.filter(function (p) { return p.key === state.period; })[0];
      var t = riskText();
      var objL = (q.OBJECTIVES[state.objective] || {}).label + (state.objective === 'ddcap' ? ' ≤ ' + state.ddCap + ' %' : '');
      var wwin = q.wfWindows(q.sliceYears(full, per ? per.years : null), state.wfTrain, state.wfTest);
      container.querySelector('#bt-set-sum').textContent = (q.periodsPerYear(full) >= 200 ? 'Tageskurse' : 'Wochenkurse') + ' · ' + (per ? per.label : '') +
        ' · Kosten ' + F().number(state.fee, 2) + ' % · ' + (t || 'ohne Stopps') + ' · Ziel: ' + objL + ' · Walk-Forward: ' + wwin.label;
      container.querySelectorAll('[data-bt-wftrain]').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-bt-wftrain') === String(state.wfTrain)); });
      container.querySelectorAll('[data-bt-wftest]').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-bt-wftest') === String(state.wfTest)); });
      container.querySelector('#bt-risk-sum').textContent = t ? '· ' + t : '(aus)';
      var pf = profileOf();
      container.querySelectorAll('[data-bt-prof]').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-bt-prof') === pf); });
      var sc = stopChoice();
      container.querySelectorAll('[data-bt-stopchip]').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-bt-stopchip') === sc); });
      container.querySelector('#bt-obj').value = state.objective;
      var on = state.objective === 'ddcap';
      container.querySelector('#bt-ddcap').style.display = on ? '' : 'none';
      container.querySelector('#bt-ddcap-note').style.display = on ? '' : 'none';
      var ps = container.querySelector('#bt-pro-strat');
      if (ps) ps.textContent = q.STRATEGIES[state.type].label;
    };
    container.__updSettings = updSettings;
    container.querySelector('#bt-set-toggle').onclick = function () {
      var box = container.querySelector('#bt-settings'), open = box.style.display === 'none';
      state.setOpen = open;
      box.style.display = open ? 'flex' : 'none';
      container.querySelector('#bt-set-arrow').textContent = open ? '▴' : '▾';
    };
    var oldTypeChange = container.querySelector('#bt-type').onchange;
    container.querySelector('#bt-type').onchange = function (e) { oldTypeChange(e); updSettings(); };
    container.querySelectorAll('[data-bt-period]').forEach(function (btn) {
      var prev = btn.onclick;
      btn.onclick = function () { prev(); updSettings(); };
    });
    container.querySelector('#bt-fee').oninput = function (e) {
      var v = Number(String(e.target.value).replace(',', '.'));
      state.fee = isFinite(v) && v >= 0 ? v : 0.1;
      updSettings();
    };
    container.querySelectorAll('[data-bt-data]').forEach(function (btn) {
      btn.onclick = function () {
        var wantDaily = btn.getAttribute('data-bt-data') === 'daily';
        if (wantDaily === q.preferDaily()) return;
        q.setPreferDaily(wantDaily);
        render(container, stock || state.__stock);
      };
    });

    // Reiter
    container.querySelectorAll('[data-bt-tab]').forEach(function (b) {
      b.onclick = function () { showTab(container, b.getAttribute('data-bt-tab'), ticker, full); };
    });

    // Automatisch: Profil und Stopps
    container.querySelectorAll('[data-bt-prof]').forEach(function (b) {
      b.onclick = function () { state.objective = b.getAttribute('data-bt-prof'); updSettings(); };
    });
    container.querySelectorAll('[data-bt-stopchip]').forEach(function (b) {
      b.onclick = function () {
        var v = b.getAttribute('data-bt-stopchip');
        state.risk.stop = 0; state.risk.target = 0;
        state.risk.trail = v === 'trail' ? 15 : 0;
        var inp = container.querySelector('#bt-r-trail'); if (inp) inp.value = state.risk.trail;
        ['stop', 'target'].forEach(function (k) { var i2 = container.querySelector('#bt-r-' + k); if (i2) i2.value = 0; });
        updSettings();
      };
    });
    container.querySelector('#bt-auto-btn').onclick = function () { autoSearch(container, ticker, full); };

    // Selbst testen
    container.querySelector('#bt-run').onclick = function () { run(container, ticker, full); };

    // Profi: immer nur ein Ergebnis sichtbar
    var only = function (id) { ['#bt-wf', '#bt-best', '#bt-search'].forEach(function (x) { if (x !== id) container.querySelector(x).innerHTML = ''; }); };
    container.querySelector('#bt-live-btn').onclick = function () { window.App.Router.navigate('/stock/' + ticker + '/live'); };
    container.querySelector('#bt-search-btn').onclick = function () { only('#bt-search'); search(container, ticker, full); };
    container.querySelector('#bt-best-btn').onclick = function () { only('#bt-best'); findBest(container, ticker, full); };
    container.querySelector('#bt-wf-btn').onclick = function () { only('#bt-wf'); walkForward(container, ticker, full); };

    container.querySelectorAll('[data-bt-risk]').forEach(function (inp) {
      inp.oninput = function () {
        var v = Number(String(inp.value).replace(',', '.'));
        state.risk[inp.getAttribute('data-bt-risk')] = isFinite(v) && v > 0 ? Math.min(v, 95) : 0;
        updSettings();
      };
    });
    container.querySelector('#bt-market').onchange = function (e) { state.risk.market = e.target.value; updSettings(); };
    container.querySelector('#bt-obj').onchange = function (e) { state.objective = e.target.value; updSettings(); };
    container.querySelectorAll('[data-bt-wftrain]').forEach(function (b) {
      b.onclick = function () { var v = b.getAttribute('data-bt-wftrain'); state.wfTrain = v === 'auto' ? 'auto' : Number(v); updSettings(); };
    });
    container.querySelectorAll('[data-bt-wftest]').forEach(function (b) {
      b.onclick = function () { var v = b.getAttribute('data-bt-wftest'); state.wfTest = v === 'auto' ? 'auto' : Number(v); updSettings(); };
    });
    container.querySelector('#bt-ddcap').oninput = function (e) {
      var v = Number(String(e.target.value).replace(',', '.'));
      state.ddCap = isFinite(v) && v > 0 ? Math.min(v, 95) : 20;
      updSettings();
    };

    updSettings();
    renderSaved(container, ticker, full);
    if (state.tab === 'manual') run(container, ticker, full);
  }

  /** Reiter wechseln; "Selbst testen" rechnet beim ersten Öffnen direkt einmal. */
  function showTab(container, k, ticker, full) {
    state.tab = k;
    container.querySelectorAll('[data-bt-tab]').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-bt-tab') === k); });
    container.querySelectorAll('[data-bt-pane]').forEach(function (p) { p.style.display = p.getAttribute('data-bt-pane') === k ? '' : 'none'; });
    if (k === 'manual' && !container.querySelector('#bt-single-results').innerHTML) run(container, ticker, full);
  }

  function profileOf() { return ['sharpe', 'calmar', 'total'].indexOf(state.objective) !== -1 ? state.objective : ''; }
  function stopChoice() {
    var r = state.risk;
    if (!r.stop && !r.target && !r.trail) return 'none';
    if (!r.stop && !r.target && r.trail === 15) return 'trail';
    return '';
  }
  function proBtn(id, title, sub) {
    return '<button class="chip-btn" id="' + id + '" style="display:flex;width:100%;height:auto;min-height:52px;padding:10px 14px;gap:10px;align-items:center;justify-content:space-between;text-align:left;border-radius:14px;white-space:normal;">' +
      '<span style="flex:1;min-width:0;display:flex;flex-direction:column;gap:2px;"><span style="font-weight:700;">' + title + '</span>' +
      '<span style="font-size:0.68rem;opacity:0.75;font-weight:400;line-height:1.3;">' + sub + '</span></span>' +
      '<span style="flex-shrink:0;font-size:1.1rem;opacity:0.6;">›</span></button>';
  }


  /* ---------- Parameter-Suche: Kombinationen, die Buy & Hold schlagen ---------- */
  function paramLabel(def, p) {
    return Q().paramText(def, p);
  }

  function search(container, ticker, full) {
    var q = Q(), f = F();
    var box = container.querySelector('#bt-search');
    var def = q.STRATEGIES[state.type];
    if (state.type === 'buyhold') {
      box.innerHTML = '<div class="state-box"><p>Buy &amp; Hold ist die Vergleichsbasis und hat keine Parameter. Wähle eine andere Strategie.</p></div>';
      return;
    }
    state.collapsed.search = false;
    box.innerHTML = '<div class="state-box"><div class="spinner"></div><p>Teste Parameter-Kombinationen…</p></div>';

    var per0 = PERIODS.filter(function (p) { return p.key === state.period; })[0];
    optsFor(q.sliceYears(full, per0.years)).then(function (opts) {
      var per = per0;
      var hist = q.sliceYears(full, per.years);
      var res = q.searchParams(hist, state.type, state.fee / 100, opts);
      if (!res.rows.length) {
        box.innerHTML = '<div class="state-box"><p>Für diesen Zeitraum erzeugt keine Parameter-Kombination ein Signal. Wähle einen längeren Zeitraum.</p></div>';
        return;
      }
      var winners = res.rows.filter(function (r) { return r.beats; });
      var robust = winners.filter(function (r) { return r.half1 && r.half2; });
      var sortKey = 'total';
      var shown = winners.length ? winners : res.rows;

      function draw() {
        var list = shown.slice().sort(function (a, b) {
          if (sortKey === 'sharpe') return (b.sharpe == null ? -99 : b.sharpe) - (a.sharpe == null ? -99 : a.sharpe);
          if (sortKey === 'dd') return b.maxDD - a.maxDD;           // weniger negativ zuerst
          if (sortKey === 'robust') return (Number(b.half1 && b.half2) - Number(a.half1 && a.half2)) || (b.total - a.total);
          return b.total - a.total;
        }).slice(0, 15);

        var chip = function (k, label) { return '<button class="chip-btn ' + (sortKey === k ? 'active' : '') + '" data-bt-sort="' + k + '">' + label + '</button>'; };
        var mark = function (ok) { return '<span style="color:' + (ok ? 'var(--bullish)' : 'var(--bearish)') + ';font-weight:700;">' + (ok ? '✓' : '✗') + '</span>'; };

        var html = '' +
          '<div class="card">' +
            '<div class="card-header-dotted"><span class="card-title" style="display:flex;align-items:center;">Parameter-Suche' + info('pitfalls') + '</span><span class="period-tag">' + esc(def.label) + ' · ' + esc(per.label) + '</span></div>' +
            '<div style="padding:10px 12px;background:var(--bg-tertiary);border-radius:var(--radius-sm);font-size:0.8rem;line-height:1.5;margin-bottom:12px;">' +
              (winners.length
                ? '<strong>' + winners.length + ' von ' + res.rows.length + '</strong> getesteten Kombinationen (' + f.number(winners.length / res.rows.length * 100, 0) + ' %) haben eine höhere Gesamtrendite als Buy &amp; Hold (' + pct(res.bh.totalReturn, 1, true) + '). ' +
                  'In <strong>beiden Zeitraum-Hälften</strong> besser waren ' + robust.length + '.'
                : '<strong>Keine</strong> der ' + res.rows.length + ' getesteten Kombinationen schlägt Buy &amp; Hold (' + pct(res.bh.totalReturn, 1, true) + ') in diesem Zeitraum. Unten stehen die besten Kombinationen zum Vergleich.') +
              (res.skipped ? ' <span style="color:var(--text-dim);">' + res.skipped + ' Kombinationen ohne Trade wurden ausgelassen.</span>' : '') +
            '</div>' +
            '<div class="horizontal-scroll-row" style="margin-bottom:10px;"><span style="font-size:0.72rem;color:var(--text-dim);align-self:center;white-space:nowrap;">Sortieren:</span>' +
              chip('total', 'Rendite') + chip('sharpe', 'Sharpe') + chip('dd', 'Kleinster Rückgang') + chip('robust', 'Robustheit') + '</div>' +
            '<div style="font-size:0.7rem;color:var(--text-dim);margin-bottom:6px;">Parameter: ' + def.params.map(function (d) { return esc(d.label); }).join(' / ') + ' · Zeile antippen, um sie zu übernehmen</div>' +
            '<div class="table-responsive-wrapper"><table class="data-table compact"><thead><tr><th>Parameter</th><th style="text-align:right;">Rendite</th><th style="text-align:right;">Max. Rückgang</th><th style="text-align:center;" title="Schlägt Buy &amp; Hold in der 1. / 2. Zeitraum-Hälfte">Hälften</th></tr></thead><tbody>' +
            list.map(function (r, i) {
              return '<tr data-bt-pick="' + i + '" style="cursor:pointer;">' +
                '<td><strong>' + esc(paramLabel(def, r.params)) + '</strong><div style="font-size:0.68rem;color:var(--text-dim);">' + r.trades + ' Trades · ' + pct(r.exposure, 0) + ' investiert</div></td>' +
                '<td style="text-align:right;font-weight:700;color:' + tone(r.total) + ';">' + pct(r.total, 1, true) +
                  '<div style="font-size:0.68rem;font-weight:400;color:' + tone(r.excess) + ';">' + pct(r.excess, 1, true) + '-Pkt. vs. B&amp;H</div></td>' +
                '<td style="text-align:right;">' + pct(r.maxDD, 1) + '<div style="font-size:0.68rem;color:var(--text-dim);">Sharpe ' + num(r.sharpe, 2) + '</div></td>' +
                '<td style="text-align:center;white-space:nowrap;">' + mark(r.half1) + ' ' + mark(r.half2) + '</td></tr>';
            }).join('') + '</tbody></table></div>' +
            '<div style="font-size:0.72rem;color:var(--text-dim);line-height:1.5;margin-top:12px;">' +
              '<strong style="color:var(--text-main);">Vorsicht bei Treffern:</strong> Wenn viele Varianten getestet werden, schlägt allein durch Zufall immer ein Teil Buy &amp; Hold – das ist <em>Überanpassung</em> an die Vergangenheit. ' +
              'Glaubwürdiger sind Kombinationen, die in <strong>beiden Hälften</strong> (✓ ✓) gewinnen, deren Nachbarwerte ähnlich gut abschneiden und die nicht auf sehr wenigen Trades beruhen. ' +
              'Ein Treffer ist kein Versprechen für die Zukunft.</div>' +
            heatmapHtml(def, res) +
            (riskText(opts) ? '<div style="font-size:0.7rem;color:var(--text-dim);margin-top:8px;">Mit Risikoregeln: ' + riskText(opts) + '</div>' : '') +
          '</div>';
        box.innerHTML = html;
        makeCollapsible(box, 'search');
        box.querySelectorAll('[data-bt-heat]').forEach(function (b) {
          b.onclick = function () { state.heat = b.getAttribute('data-bt-heat'); draw(); };
        });
        box.querySelectorAll('[data-bt-cell]').forEach(function (td) {
          td.onclick = function () {
            var pr = JSON.parse(td.getAttribute('data-bt-cell'));
            Object.keys(pr).forEach(function (k) {
              state.params[state.type + '.' + k] = pr[k];
              var inp = container.querySelector('#bt-p-' + k);
              if (inp) inp.value = pr[k];
            });
            run(container, ticker, full);
            var target = container.querySelector('#bt-single-results');
            if (target && target.scrollIntoView) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          };
        });

        box.querySelectorAll('[data-bt-sort]').forEach(function (b) {
          b.onclick = function () { sortKey = b.getAttribute('data-bt-sort'); draw(); };
        });
        box.querySelectorAll('[data-bt-pick]').forEach(function (tr) {
          tr.onclick = function () {
            var r = list[Number(tr.getAttribute('data-bt-pick'))];
            Object.keys(r.params).forEach(function (k) {
              state.params[state.type + '.' + k] = r.params[k];
              var inp = container.querySelector('#bt-p-' + k);
              if (inp) inp.value = r.params[k];
            });
            run(container, ticker, full);
            var target = container.querySelector('#bt-single-results');
            if (target && target.scrollIntoView) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          };
        });
      }
      draw();
    });
  }

  /* ---------- Robustheits-Karte ---------- */
  /**
   * Farbkarte über die zwei wichtigsten Parameter: jede Zelle eine Kombination.
   * Weitere Parameter bleiben beim Wert der gerade eingestellten Strategie (bzw. dem nächsten Rasterwert).
   * Eine zusammenhängende grüne Fläche spricht für eine robuste Regel, ein einzelner grüner Punkt eher für Zufall.
   */
  function heatmapHtml(def, res) {
    var q = Q(), grid = q.PARAM_GRIDS[state.type];
    if (!grid || def.params.length < 2) return '';
    var kx = def.params[0].key, ky = def.params[1].key;
    var xs = grid[kx], ys = grid[ky];
    if (!xs || !ys) return '';
    var cur = currentParams(), fixed = {};
    def.params.slice(2).forEach(function (d) {
      var g = grid[d.key] || [cur[d.key]];
      fixed[d.key] = g.reduce(function (best, v) { return Math.abs(v - cur[d.key]) < Math.abs(best - cur[d.key]) ? v : best; }, g[0]);
    });
    var cell = {};
    res.rows.forEach(function (r) {
      if (Object.keys(fixed).some(function (k) { return r.params[k] !== fixed[k]; })) return;
      cell[r.params[kx] + '|' + r.params[ky]] = r;
    });
    var metric = state.heat;
    var val = function (r) { return metric === 'sharpe' ? r.sharpe : r.excess; };
    var vals = Object.keys(cell).map(function (k) { return val(cell[k]); }).filter(function (v) { return v != null && isFinite(v); });
    if (vals.length < 4) return '';
    var maxAbs = Math.max.apply(null, vals.map(function (v) { return Math.abs(metric === 'sharpe' ? v - (res.bh.sharpe || 0) : v); })) || 1;
    var good = vals.filter(function (v) { return metric === 'sharpe' ? v > (res.bh.sharpe || 0) : v > 0; }).length;
    var color = function (v) {
      if (v == null || !isFinite(v)) return 'transparent';
      var d = metric === 'sharpe' ? v - (res.bh.sharpe || 0) : v;
      var a = Math.min(1, Math.abs(d) / maxAbs) * 0.75 + 0.1;
      return d >= 0 ? 'rgba(16,185,129,' + a.toFixed(2) + ')' : 'rgba(239,68,68,' + a.toFixed(2) + ')';
    };
    var chip = function (k, l) { return '<button class="chip-btn ' + (metric === k ? 'active' : '') + '" data-bt-heat="' + k + '" style="flex-shrink:0;">' + l + '</button>'; };
    var fmt = function (v) { return v == null || !isFinite(v) ? '' : metric === 'sharpe' ? F().number(v, 2) : (v > 0 ? '+' : '') + F().number(v, 0); };
    var html = '<div style="margin-top:16px;border-top:1px dashed var(--border);padding-top:12px;">' +
      '<div style="font-size:0.78rem;font-weight:700;margin-bottom:4px;">Robustheits-Karte</div>' +
      '<div style="font-size:0.72rem;color:var(--text-dim);line-height:1.45;margin-bottom:8px;">Grün = besser als Buy &amp; Hold, Rot = schlechter. ' +
        '<strong style="color:var(--text-main);">Eine große grüne Fläche</strong> spricht für eine robuste Regel; ein einzelnes grünes Feld zwischen roten ist meist Zufall. ' +
        good + ' von ' + vals.length + ' Feldern sind grün.' +
        (Object.keys(fixed).length ? ' Weitere Parameter fest: ' + def.params.slice(2).map(function (d) { return esc(d.label) + ' ' + fixed[d.key]; }).join(', ') + '.' : '') + '</div>' +
      '<div class="horizontal-scroll-row" style="margin-bottom:8px;gap:6px;">' + chip('excess', 'Rendite vs. B&amp;H (Pkt.)') + chip('sharpe', 'Sharpe') + '</div>' +
      '<div style="font-size:0.7rem;color:var(--text-dim);margin-bottom:4px;">Spalten → ' + esc(def.params[0].label) + ' · Zeilen ↓ ' + esc(def.params[1].label) + '</div>' +
      '<div class="table-responsive-wrapper"><table style="width:100%;border-collapse:separate;border-spacing:2px;font-size:0.66rem;table-layout:fixed;">' +
      '<thead><tr><th style="width:38px;"></th>' +
        xs.map(function (x) { return '<th style="padding:2px 4px;color:var(--text-dim);">' + x + '</th>'; }).join('') + '</tr></thead><tbody>' +
      ys.map(function (y) {
        return '<tr><th style="text-align:right;padding:2px 4px;color:var(--text-dim);width:38px;">' + y + '</th>' + xs.map(function (x) {
          var r = cell[x + '|' + y];
          var isCur = cur[kx] === x && cur[ky] === y;
          if (!r) return '<td style="min-width:34px;height:26px;background:var(--bg-tertiary);opacity:0.4;"></td>';
          var pr = {}; pr[kx] = x; pr[ky] = y; Object.keys(fixed).forEach(function (k) { pr[k] = fixed[k]; });
          return '<td data-bt-cell=\'' + JSON.stringify(pr) + '\' title="' + esc(def.params[0].label + ' ' + x + ', ' + def.params[1].label + ' ' + y + ': ' + fmt(val(r)) + (metric === 'sharpe' ? '' : ' Pkt.') + ', ' + r.trades + ' Trades') + '" ' +
            'style="min-width:34px;height:26px;text-align:center;cursor:pointer;border-radius:4px;background:' + color(val(r)) + ';' + (isCur ? 'outline:2px solid var(--text-main);' : '') + '">' + fmt(val(r)) + '</td>';
        }).join('') + '</tr>';
      }).join('') + '</tbody></table></div>' +
      '<div style="font-size:0.68rem;color:var(--text-dim);margin-top:4px;">' + (metric === 'sharpe' ? 'Vergleich mit Sharpe Buy &amp; Hold ' + F().number(res.bh.sharpe, 2) + '. ' : '') + 'Feld antippen übernimmt die Werte. Umrandet: aktuelle Einstellung.</div></div>';
    return html;
  }

  /* ---------- Walk-Forward-Test ---------- */
  function walkForward(container, ticker, full) {
    var q = Q(), f = F();
    var box = container.querySelector('#bt-wf');
    var def = q.STRATEGIES[state.type];
    var ens = state.wfMode === 'ensemble';
    if (state.type === 'buyhold' && !ens) state.wfMode = 'ensemble', ens = true;   // Buy & Hold hat keine Parameter
    state.collapsed.wf = false;
    state.wfTrain = state.wfTrain || 'auto';
    box.innerHTML = '<div class="state-box"><div class="spinner"></div><p id="bt-wf-prog">' + (ens ? 'Ensemble: teste alle Strategien je Fenster… (kann 10–30 Sekunden dauern)' : 'Rollierender Test läuft…') + '</p></div>';
    var per = PERIODS.filter(function (p) { return p.key === state.period; })[0];
    var hist = q.sliceYears(full, per.years);
    optsFor(hist).then(function (opts) {
      var prog = function (i, n) { var el = box.querySelector('#bt-wf-prog'); if (el) el.textContent = 'Ensemble: Fenster ' + i + ' von ' + n + ' berechnet…'; };
      var win = q.wfWindows(hist, state.wfTrain, state.wfTest);
      var job = ens ? q.walkForwardEnsemble(hist, state.fee / 100, opts, win.train, win.test, prog)
        : new Promise(function (resolve) { setTimeout(function () { resolve(q.walkForward(hist, state.type, state.fee / 100, opts, win.train, win.test)); }, 30); });
      job.then(function (res) {
        if (!document.body.contains(box)) return;
        var shortLabel = function (m) { return (q.STRATEGIES[m.type] || {}).label || m.type; };
        var seg = 'justify-content:center;min-width:0;border-radius:14px;white-space:normal;text-align:center;height:auto;min-height:40px;padding:6px 8px;';
        var modeChips = '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin-bottom:8px;">' +
          '<button class="chip-btn ' + (!ens ? 'active' : '') + '" data-bt-wfm="single" style="' + seg + '">Einzelne Strategie</button>' +
          '<button class="chip-btn ' + (ens ? 'active' : '') + '" data-bt-wfm="ensemble" style="' + seg + '">Mehrheit der 3 besten</button></div>';
        var trainChips = modeChips + '<div class="horizontal-scroll-row" style="margin-bottom:10px;gap:6px;"><span style="font-size:0.72rem;color:var(--text-dim);align-self:center;white-space:nowrap;">Training:</span>' +
          [['auto', 'Auto'], [0.5, '6 Mon.'], [1, '1 J.'], [2, '2 J.'], [3, '3 J.'], [5, '5 J.']].map(function (o) { return '<button class="chip-btn ' + (String(state.wfTrain) === String(o[0]) ? 'active' : '') + '" data-bt-wft="' + o[0] + '" style="flex-shrink:0;">' + o[1] + '</button>'; }).join('') + '</div>' +
          '<div style="font-size:0.7rem;color:var(--text-dim);margin:-4px 0 10px;">Fenster: ' + esc(win.label) + '</div>';
        var objLabel = (q.OBJECTIVES[state.objective] || {}).label + (state.objective === 'ddcap' ? ' (max. −' + state.ddCap + ' %)' : '');
        var head = '<div class="card"><div class="card-header-dotted"><span class="card-title">Realitätstest (Walk-Forward)</span><span class="period-tag">' + esc(ens ? 'Mehrheit der 3 besten' : def.label) + ' · ' + esc(per.label) + '</span></div>' + trainChips;
        if (res.error) {
          box.innerHTML = head + '<div style="font-size:0.82rem;color:var(--text-dim);line-height:1.5;">' + esc(res.error) + ' Wähle einen längeren Zeitraum oder kürzeres Training.</div></div>';
        } else {
          var s = res.stats, b = res.bhStats, diff = s.totalReturn - b.totalReturn;
          var html = head +
            '<div style="padding:10px 12px;background:var(--bg-tertiary);border-radius:var(--radius-sm);font-size:0.8rem;line-height:1.5;margin-bottom:12px;">' +
              (ens
                ? 'In jedem Testfenster (' + esc(win.testLabel) + ') wurden für <strong>alle Strategien</strong> die besten Parameter <strong>im Zeitraum davor (' + esc(win.trainLabel) + ')</strong> gesucht (nach ' + esc(objLabel) + '). Die 3 besten haben im Fenster gemeinsam gehandelt: investiert, wenn mindestens 2 von 3 ein Kaufsignal haben. '
                : 'In jedem Testfenster (' + esc(win.testLabel) + ') wurden die Parameter nur <strong>im Zeitraum davor (' + esc(win.trainLabel) + ')</strong> gesucht (nach ' + esc(objLabel) + ') und dann im Fenster gehandelt. ') +
              'So entsteht ein Ergebnis ohne Blick in die Zukunft. ' +
              'Über alle ' + res.windows.length + ' Testfenster: Strategie <strong style="color:' + tone(s.totalReturn) + ';">' + pct(s.totalReturn, 1, true) + '</strong> (' + pct(s.cagr, 1, true) + ' p. a., max. Rückgang ' + pct(s.maxDD, 1) + ', Sharpe ' + num(s.sharpe, 2) + '), ' +
              'Buy &amp; Hold <strong style="color:' + tone(b.totalReturn) + ';">' + pct(b.totalReturn, 1, true) + '</strong> (' + pct(b.cagr, 1, true) + ' p. a., max. Rückgang ' + pct(b.maxDD, 1) + ', Sharpe ' + num(b.sharpe, 2) + '). ' +
              'Besser als Buy &amp; Hold in <strong>' + res.beatWindows + ' von ' + res.windows.length + '</strong> Fenstern.' +
              '<div style="margin-top:6px;font-weight:700;color:' + (diff >= 0 ? 'var(--bullish)' : (s.sharpe > b.sharpe ? '#f59e0b' : 'var(--bearish)')) + ';">' +
                (diff >= 0 ? 'Die Regel hat sich auch ohne Rückschau-Optimierung behauptet.'
                  : (s.sharpe > b.sharpe && s.maxDD > b.maxDD
                    ? 'Weniger Rendite als Buy & Hold, aber ruhiger (höhere Sharpe, kleinerer Drawdown) – ein Tausch von Rendite gegen Sicherheit.'
                    : 'Ohne Rückschau-Optimierung liegt die Regel hinter Buy & Hold – gute Werte im normalen Backtest sind hier wohl Überanpassung.')) + '</div>' +
            '</div>' +
            '<div style="height:200px;position:relative;"><canvas id="bt-wf-chart" class="chart-canvas" style="height:100%;"></canvas></div>' +
            '<div class="legend-row"><div class="legend-item"><span class="legend-dot" style="background:#818cf8;"></span><span>Walk-Forward</span></div><div class="legend-item"><span class="legend-dot" style="background:#94a3b8;"></span><span>Buy &amp; Hold</span></div></div>' +
            '<div class="table-responsive-wrapper" style="margin-top:10px;"><table class="data-table compact"><thead><tr><th>Testfenster</th><th>Parameter</th><th style="text-align:right;">Strategie</th><th style="text-align:right;">B&amp;H</th></tr></thead><tbody>' +
            res.windows.map(function (w) {
              var my = function (d) { return d.slice(5, 7) + '/' + d.slice(2, 4); };
              return '<tr><td style="white-space:nowrap;">' + my(w.testFrom) + '–' + my(w.testTo) +
                '<div style="font-size:0.66rem;color:var(--text-dim);">' + w.trades + ' Trades · ' + pct(w.inv, 0) + ' inv.</div></td>' +
                '<td>' + (ens ? w.members.map(function (m) { return '<div style="line-height:1.3;margin-bottom:2px;">' + esc(shortLabel(m)) + ' <span style="color:var(--text-dim);font-size:0.66rem;">' + esc(paramLabel(q.STRATEGIES[m.type], m.params)) + '</span></div>'; }).join('') : esc(paramLabel(def, w.params))) + '</td>' +
                '<td style="text-align:right;font-weight:700;color:' + tone(w.ret) + ';">' + pct(w.ret, 1, true) + (w.ret > w.bhRet ? ' ✓' : '') + '</td>' +
                '<td style="text-align:right;color:' + tone(w.bhRet) + ';">' + pct(w.bhRet, 1, true) + '</td></tr>';
            }).join('') + '</tbody></table></div>' +
            (ens ? '<div style="margin-top:10px;padding:8px 12px;border:1px solid var(--border);border-radius:var(--radius-sm);font-size:0.8rem;">Signal heute (Ensemble des letzten Fensters): <strong style="color:' + (res.signalNow === 'long' ? 'var(--bullish)' : 'var(--text-muted)') + ';">' + (res.signalNow === 'long' ? 'investiert' : 'Cash') + '</strong>' +
              '<div style="font-size:0.72rem;color:var(--text-dim);margin-top:4px;">' + res.windows[res.windows.length - 1].members.map(function (m) { return esc(shortLabel(m)) + ': ' + (m.now ? '<span style="color:var(--bullish);">Kauf</span>' : 'Cash'); }).join(' · ') + '</div></div>' : '') +
            '<div style="font-size:0.72rem;color:var(--text-dim);line-height:1.5;margin-top:10px;">' + (ens ? 'Wechselt die Auswahl der Top 3 jedes Jahr komplett, ist keine Regel dauerhaft überlegen. ' : 'Wechseln die besten Parameter von Jahr zu Jahr stark, ist die Regel instabil. ') +
              (riskText(opts) ? 'Mit Risikoregeln: ' + riskText(opts) + '. ' : '') + 'Keine Anlageberatung.</div></div>';
          box.innerHTML = html;
          var smp = sampleIdx(0, res.equity.length);
          window.App.Charts.renderMultiLineChart(box.querySelector('#bt-wf-chart'), {
            labels: smp.idxs.map(function (k) { return shortDate(res.dates[k]); }),
            series: [
              { values: smp.idxs.map(function (k) { return res.buyHold[k]; }), color: '#94a3b8', width: 1.5, dash: [4, 3] },
              { values: smp.idxs.map(function (k) { return res.equity[k]; }), color: '#818cf8', width: 2.5 }
            ],
            formatY: function (v) { return f.number(v, 0); }
          });
        }
        makeCollapsible(box, 'wf');
        box.querySelectorAll('[data-bt-wft]').forEach(function (b) {
          b.onclick = function () { var v = b.getAttribute('data-bt-wft'); state.wfTrain = v === 'auto' ? 'auto' : Number(v); if (container.__updSettings) container.__updSettings(); walkForward(container, ticker, full); };
        });
        box.querySelectorAll('[data-bt-wfm]').forEach(function (b) {
          b.onclick = function () { state.wfMode = b.getAttribute('data-bt-wfm'); walkForward(container, ticker, full); };
        });
      });
    });
  }

  /** Macht die Karte in `box` ein-/ausklappbar (Knopf in der Kopfzeile); der Zustand bleibt beim Neuzeichnen erhalten. */
  function makeCollapsible(box, key) {
    var card = box.querySelector('.card');
    var head = card && card.querySelector('.card-header-dotted');
    if (!head) return;
    var body = document.createElement('div');
    body.className = 'bt-collapse-body';
    while (head.nextSibling) body.appendChild(head.nextSibling);
    card.appendChild(body);
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip-btn';
    btn.style.cssText = 'height:28px;padding:0 10px;font-size:0.72rem;margin-left:8px;';
    function apply() {
      var c = !!state.collapsed[key];
      body.style.display = c ? 'none' : '';
      btn.textContent = c ? 'Aufklappen ▾' : 'Einklappen ▴';
      btn.setAttribute('aria-expanded', c ? 'false' : 'true');
    }
    btn.onclick = function () { state.collapsed[key] = !state.collapsed[key]; apply(); };
    head.appendChild(btn);
    apply();
  }

  /* ---------- Beste Strategie finden: Training / Testzeitraum ---------- */
  function findBest(container, ticker, full) {
    var q = Q(), f = F();
    var box = container.querySelector('#bt-best');
    state.collapsed.best = false;
    box.innerHTML = '<div class="state-box"><div class="spinner"></div><p>Teste alle Strategien…</p></div>';
    var perB = PERIODS.filter(function (p) { return p.key === state.period; })[0];
    optsFor(q.sliceYears(full, perB.years)).then(function (o) { state.__opts = o; setTimeout(function () {
      var per = PERIODS.filter(function (p) { return p.key === state.period; })[0];
      var recent = state.bestWin !== '30p';
      var winLabel = BEST_WINS.filter(function (w) { return w[0] === state.bestWin; })[0][1];
      var winChips = function () {
        return '<div class="horizontal-scroll-row" style="margin-bottom:10px;"><span style="font-size:0.72rem;color:var(--text-dim);align-self:center;white-space:nowrap;">Bewertungszeitraum:</span>' +
          BEST_WINS.map(function (w) { return '<button class="chip-btn ' + (state.bestWin === w[0] ? 'active' : '') + '" data-bt-win="' + w[0] + '">' + w[1] + '</button>'; }).join('') + '</div>';
      };
      var bindWins = function () {
        box.querySelectorAll('[data-bt-win]').forEach(function (b) {
          b.onclick = function () { state.bestWin = b.getAttribute('data-bt-win'); findBest(container, ticker, full); };
        });
      };
      var res = recent ? q.findBestRecent(full, state.fee / 100, bestDays(state.bestWin), state.__opts) : q.findBest(q.sliceYears(full, per.years), state.fee / 100, 0.3, state.__opts);
      if (res.error) {
        box.innerHTML = '<div class="card"><div class="card-header-dotted"><span class="card-title">Beste Strategie</span></div>' + winChips() +
          '<div style="font-size:0.82rem;color:var(--text-dim);line-height:1.5;">' + esc(res.error) + '</div></div>';
        makeCollapsible(box, 'best');
        bindWins();
        return;
      }

      var sortKey = (state.bestWin === '1D' || state.bestWin === '1W' || state.bestWin === '1M') ? 'total' : 'sharpe';
      var bt = res.bhTest;
      var beatRet = res.rows.filter(function (r) { return r.test.totalReturn > bt.totalReturn; }).length;
      var beatSh = res.rows.filter(function (r) { return r.test.sharpe != null && bt.sharpe != null && r.test.sharpe > bt.sharpe; }).length;
      var beatDD = res.rows.filter(function (r) { return r.test.maxDD > bt.maxDD; }).length;

      function draw() {
        var list = res.rows.slice().sort(function (a, b) {
          if (sortKey === 'total') return b.test.totalReturn - a.test.totalReturn;
          if (sortKey === 'dd') return b.test.maxDD - a.test.maxDD;
          return (b.test.sharpe == null ? -99 : b.test.sharpe) - (a.test.sharpe == null ? -99 : a.test.sharpe);
        });
        var chip = function (k, label) { return '<button class="chip-btn ' + (sortKey === k ? 'active' : '') + '" data-bt-bsort="' + k + '">' + label + '</button>'; };
        var top = list[0];
        var topDef = q.STRATEGIES[top.type];
        var metricName = sortKey === 'total' ? 'der Rendite' : (sortKey === 'dd' ? 'beim Drawdown' : 'beim Sharpe-Ratio');
        var headline;
        if (sortKey === 'total' ? top.test.totalReturn > bt.totalReturn : (sortKey === 'dd' ? top.test.maxDD > bt.maxDD : (top.test.sharpe != null && bt.sharpe != null && top.test.sharpe > bt.sharpe))) {
          headline = 'Vorn liegt <strong>' + esc(topDef.label) + '</strong> (' + esc(paramLabel(topDef, top.params)) + ') – im Testzeitraum ' + metricName + ' besser als Buy &amp; Hold. ' +
            'Das ist die beste von ' + res.rows.length + ' Strategien <em>im Nachhinein</em>; ob sie es künftig bleibt, ist offen. Prüfe auch die anderen Kennzahlen.';
        } else {
          headline = 'Im Testzeitraum schlägt <strong>keine</strong> Strategie Buy &amp; Hold ' + metricName + '. Die beste ist ' + esc(topDef.label) + ' (' + esc(paramLabel(topDef, top.params)) + '). Buy &amp; Hold bleibt hier die stärkste Wahl.';
        }

        var html = '' +
          '<div class="card">' +
            '<div class="card-header-dotted"><span class="card-title">Beste Strategie</span><span class="period-tag">' + esc(recent ? winLabel : per.label) + '</span></div>' +
            winChips() +
            '<div style="padding:10px 12px;background:var(--bg-tertiary);border-radius:var(--radius-sm);font-size:0.8rem;line-height:1.5;margin-bottom:12px;">' +
              '<div style="margin-bottom:8px;">' + headline + '</div>' +
              '<div style="color:var(--text-dim);">Die Parameter wurden nur auf den Daten bis ' + f.date(res.trainEnd) + ' gesucht. Bewertet wird <strong style="color:var(--text-main);">ausschließlich der Testzeitraum ' + f.date(res.testStart) + ' – ' + f.date(res.testEnd) + '</strong> (' + (recent ? 'Zeitfenster: ' + winLabel : 'letzte 30 %') + '), den die Suche nie gesehen hat. ' +
              'Gegenüber Buy &amp; Hold (' + pct(bt.totalReturn, 1, true) + ', max. Rückgang ' + pct(bt.maxDD, 1) + ', Sharpe ' + num(bt.sharpe, 2) + ') waren im Test besser: Rendite ' + beatRet + ', Sharpe ' + beatSh + ', Drawdown ' + beatDD + ' von ' + res.rows.length + ' Strategien.</div>' +
            '</div>' +
            (recent && bestDays(state.bestWin) <= 31 ? '<div style="padding:8px 12px;border:1px solid #f59e0b;border-radius:var(--radius-sm);font-size:0.76rem;line-height:1.45;margin-bottom:10px;"><strong>Sehr kurzer Zeitraum:</strong> In ' + res.days + (res.ppy >= 200 ? ' Handelstagen' : ' Wochen') + ' haben die meisten Strategien keinen oder nur einen Trade. Die Rangfolge ist dann überwiegend Zufall und sagt wenig über die Zukunft. Aussagekräftiger sind 6 Monate oder mehr.</div>' : '') +
            '<div class="horizontal-scroll-row" style="margin-bottom:10px;"><span style="font-size:0.72rem;color:var(--text-dim);align-self:center;white-space:nowrap;">Sortieren nach (Test):</span>' +
              chip('sharpe', 'Sharpe') + chip('total', 'Rendite') + chip('dd', 'Kleinster Rückgang') + '</div>' +
            '<div style="font-size:0.7rem;color:var(--text-dim);margin-bottom:6px;">Zeile antippen, um Strategie und Parameter zu übernehmen</div>' +
            '<div class="table-responsive-wrapper"><table class="data-table compact"><thead><tr><th>Strategie</th><th style="text-align:right;">Test-Rendite</th><th style="text-align:right;">Test-DD</th><th style="text-align:right;" title="Sharpe im Training → im Test">Sharpe</th></tr></thead><tbody>' +
            '<tr style="opacity:0.8;"><td><strong>Buy &amp; Hold</strong><div style="font-size:0.68rem;color:var(--text-dim);">Vergleichsbasis</div></td>' +
              '<td style="text-align:right;font-weight:700;color:' + tone(bt.totalReturn) + ';">' + pct(bt.totalReturn, 1, true) + '</td>' +
              '<td style="text-align:right;white-space:nowrap;">' + pct(bt.maxDD, 1) + '</td><td style="text-align:right;">' + num(bt.sharpe, 2) + '</td></tr>' +
            list.map(function (r, i) {
              var d = q.STRATEGIES[r.type];
              return '<tr data-bt-bpick="' + i + '" style="cursor:pointer;">' +
                '<td><strong>' + esc(d.label) + '</strong><div style="font-size:0.68rem;color:var(--text-dim);">' + esc(paramLabel(d, r.params)) + ' · ' + (recent ? r.tradesInTest + ' Trades im Fenster' : r.trades + ' Trades') + ' · <span style="color:' + (r.signalNow === 'long' ? 'var(--bullish)' : 'var(--text-dim)') + ';">Signal heute: ' + (r.signalNow === 'long' ? 'investiert' : 'Cash') + '</span></div></td>' +
                '<td style="text-align:right;font-weight:700;color:' + tone(r.test.totalReturn) + ';">' + pct(r.test.totalReturn, 1, true) +
                  '<div style="font-size:0.68rem;font-weight:400;color:' + tone(r.test.totalReturn - bt.totalReturn) + ';">' + pct(r.test.totalReturn - bt.totalReturn, 1, true) + '-Pkt.</div></td>' +
                '<td style="text-align:right;white-space:nowrap;">' + pct(r.test.maxDD, 1) + '</td>' +
                '<td style="text-align:right;">' + num(r.test.sharpe, 2) + '<div style="font-size:0.68rem;color:var(--text-dim);">Training ' + num(r.trainSharpe, 2) + '</div></td></tr>';
            }).join('') + '</tbody></table></div>' +
            '<div style="font-size:0.72rem;color:var(--text-dim);line-height:1.5;margin-top:12px;">' +
              '<strong style="color:var(--text-main);">So liest du das:</strong> Ein großer Abstand zwischen „Training“ und Test-Sharpe ist das typische Zeichen von Überanpassung. ' +
              'Der Testzeitraum ist nur ein Ausschnitt (hier ' + res.days + (res.ppy >= 200 ? ' Handelstage' : (res.ppy >= 40 ? ' Wochen' : ' Monate')) + ') und wurde nun mit ' + res.rows.length + ' Strategien verglichen – auch die Wahl des Siegers ist wieder eine Auswahl aus vielen. ' +
              'Länger gültig sind Ergebnisse bei langen Zeiträumen (10 Jahre oder Max.) und vielen Trades. Keine Anlageberatung.</div>' +
          '</div>';
        box.innerHTML = html;
        makeCollapsible(box, 'best');

        bindWins();
        box.querySelectorAll('[data-bt-bsort]').forEach(function (b) {
          b.onclick = function () { sortKey = b.getAttribute('data-bt-bsort'); draw(); };
        });
        box.querySelectorAll('[data-bt-bpick]').forEach(function (tr) {
          tr.onclick = function () {
            var r = list[Number(tr.getAttribute('data-bt-bpick'))];
            state.type = r.type;
            Object.keys(r.params).forEach(function (k) { state.params[r.type + '.' + k] = r.params[k]; });
            var sel = container.querySelector('#bt-type'); if (sel) sel.value = r.type;
            if (typeof container.__drawParams === 'function') container.__drawParams();
            run(container, ticker, full);
            var target = container.querySelector('#bt-single-results');
            if (target && target.scrollIntoView) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          };
        });
      }
      draw();
    }, 30); });
  }

  /* ---------- Chart-Ausschnitt ---------- */
  function daysBetween(a, b) { return (new Date(b) - new Date(a)) / 86400000; }

  /** Ansichten, die kürzer als die simulierte Spanne sind (plus "Alles"). */
  function viewsFor(dates) {
    var span = dates.length > 1 ? daysBetween(dates[0], dates[dates.length - 1]) : 0;
    return VIEWS.filter(function (v) { return v.days === null || v.days < span * 0.9; });
  }

  /** Erster Index im Ausschnitt (mind. 8 Punkte, damit eine Linie entsteht). */
  function viewStart(dates) {
    var v = viewsFor(dates).filter(function (x) { return x.key === state.view; })[0];
    if (!v || v.days === null) return 0;
    var cut = new Date(new Date(dates[dates.length - 1]) - v.days * 86400000).toISOString().slice(0, 10);
    var from = 0;
    while (from < dates.length - 1 && dates[from] < cut) from++;
    return Math.max(0, Math.min(from, dates.length - 8));
  }

  /** Index-Auswahl ab "from", höchstens ~400 Punkte. */
  function sampleIdx(from, n) {
    var step = Math.max(1, Math.floor((n - from) / 400));
    var idxs = [];
    for (var i = from; i < n; i += step) idxs.push(i);
    if (idxs[idxs.length - 1] !== n - 1) idxs.push(n - 1);
    return { idxs: idxs, step: step };
  }

  function viewChips(dates, id) {
    var vs = viewsFor(dates);
    if (vs.length < 2) return '';
    return '<div class="horizontal-scroll-row" style="margin:0 -4px 10px;padding:0 4px;gap:6px;" id="' + id + '">' +
      vs.map(function (v) {
        return '<button class="chip-btn ' + (v.key === state.view ? 'active' : '') + '" style="flex-shrink:0;" data-bt-view="' + v.key + '">' + v.label + '</button>';
      }).join('') + '</div>';
  }

  function bindViewChips(out, redraw) {
    out.querySelectorAll('[data-bt-view]').forEach(function (b) {
      b.onclick = function () { state.view = b.getAttribute('data-bt-view'); redraw(); };
    });
  }

  /* ---------- Kurs, Indikatoren und Kauf-/Verkaufspunkte der gewählten Strategie ---------- */
  function drawIndicators(out, hist, res, params, ind) {
    var card = out.querySelector('#bt-ind-card');
    if (!card) return;
    var q = Q(), f = F();
    var def = q.STRATEGIES[state.type];

    var from = viewStart(res.dates);
    var smp = sampleIdx(from, hist.length);
    var idxs = smp.idxs, step = smp.step;
    var pick = function (arr) { return idxs.map(function (k) { return arr[k]; }); };
    var toPicked = function (k) { return Math.min(idxs.length - 1, Math.round((k - from) / step)); };
    var labels = pick(res.dates).map(shortDate);
    var shade = pick(res.pos).map(function (v) { return v === 1; });

    var dateIdx = {};
    res.dates.forEach(function (d, k) { dateIdx[d] = k; });
    var markers = [];
    res.trades.forEach(function (t) {
      var a = dateIdx[t.entryDate], z = dateIdx[t.exitDate];
      if (a != null && a >= from) markers.push({ index: toPicked(a), type: 'Buy' });
      if (!t.open && z != null && z >= from) markers.push({ index: toPicked(z), type: 'Sell' });
    });

    var series = [{ values: pick(hist.map(function (h) { return h.close; })), color: '#818cf8', width: 2 }];
    ind.overlays.forEach(function (o) { series.push({ values: pick(o.values), color: o.color, width: o.width || 1.5, dash: o.dash || undefined }); });

    var dot = function (color, label) { return '<div class="legend-item"><span class="legend-dot" style="background:' + color + ';"></span><span>' + label + '</span></div>'; };
    var legend = dot('#818cf8', 'Kurs') + ind.overlays.map(function (o) { return dot(o.color, esc(o.name)); }).join('') +
      '<div class="legend-item"><span style="color:#10b981;font-size:0.8rem;">▲</span><span>Kauf</span></div>' +
      '<div class="legend-item"><span style="color:#ef4444;font-size:0.8rem;">▼</span><span>Verkauf</span></div>' +
      '<div class="legend-item"><span class="legend-dot" style="background:rgba(16,185,129,0.35);"></span><span>investiert</span></div>';

    var html = '<div class="card-header-dotted"><span class="card-title">Kurs &amp; Indikatoren</span><span class="period-tag">' + esc(def.label) + '</span></div>' +
      viewChips(res.dates, 'bt-view-ind') +
      '<div style="height:240px;position:relative;"><canvas id="bt-ind-price" class="chart-canvas" style="height:100%;"></canvas></div>' +
      '<div class="legend-row">' + legend + '</div>' +
      (ind.note ? '<div style="font-size:0.72rem;color:var(--text-dim);line-height:1.45;margin-top:6px;">' + esc(ind.note) + '</div>' : '');
    ind.panels.forEach(function (pn, k) {
      html += '<div style="font-size:0.74rem;color:var(--text-dim);font-weight:600;margin:14px 0 4px;">' + esc(pn.title) + '</div>' +
        '<div style="height:130px;position:relative;"><canvas id="bt-ind-p' + k + '" class="chart-canvas" style="height:100%;"></canvas></div>' +
        '<div class="legend-row">' + pn.lines.map(function (l) { return dot(l.color, esc(l.name)); }).join('') + '</div>';
    });
    html += '<div style="font-size:0.7rem;color:var(--text-dim);line-height:1.45;margin-top:10px;">' +
      'Dreiecke zeigen, wo die Simulation kauft bzw. verkauft: am Schlusskurs des Tages <em>nach</em> dem Signal. ' +
      (ind.ppy < 200 ? 'Bei Wochenkursen sind die Tage-Parameter in Wochen umgerechnet, die Linien entsprechen der Berechnung der Strategie.' : '') + '</div>';
    card.innerHTML = html;
    bindViewChips(card, function () { redrawViews(out, hist, res, params, ind); });

    var C = window.App.Charts;
    C.renderMultiLineChart(card.querySelector('#bt-ind-price'), {
      labels: labels, series: series, markers: markers, shade: shade,
      formatY: function (v) { return f.number(v, v >= 100 ? 0 : 1); }
    });
    ind.panels.forEach(function (pn, k) {
      C.renderIndicatorChart(card.querySelector('#bt-ind-p' + k), {
        labels: labels,
        lines: pn.lines.map(function (l) { return { values: pick(l.values), color: l.color }; }),
        bars: pn.bars ? pick(pn.bars) : null,
        refLines: pn.refLines || [], shade: shade,
        min: pn.min, max: pn.max,
        formatY: function (v) { return Math.abs(v) < 10 ? f.number(v, 1) : f.number(v, 0); }
      });
    });
  }

  function run(container, ticker, full) {
    var per = PERIODS.filter(function (p) { return p.key === state.period; })[0];
    optsFor(Q().sliceYears(full, per.years)).then(function (opts) { runWith(container, ticker, full, opts); });
  }

  function runWith(container, ticker, full, opts) {
    var q = Q();
    var out = container.querySelector('#bt-single-results');
    var def = q.STRATEGIES[state.type];
    var params = currentParams();

    var problem = q.validateParams(state.type, params);
    if (problem) {
      out.innerHTML = '<div class="state-box"><p>' + esc(problem) + '</p></div>';
      return;
    }
    var per = PERIODS.filter(function (p) { return p.key === state.period; })[0];
    var hist = q.sliceYears(full, per.years);
    var res = q.backtest(hist, state.type, params, state.fee / 100, opts);
    if (res.error) { out.innerHTML = '<div class="state-box"><p>' + esc(res.error) + '</p></div>'; return; }
    var rules = riskText(opts);
    var boot = q.bootstrap(res, 1000, null, { key: state.objective, maxDD: state.ddCap });
    var manualChecks = state.type === 'buyhold' ? null : makeChecks({
      wf: null, robust: robustShare(hist, state.type, opts), zufall: boot ? boot.beatProb : null, trades: res.stats.trades
    });
    var oScore = function (st, tr) { return q.objScore({ total: st.totalReturn, sharpe: st.sharpe, sortino: st.sortino, calmar: st.calmar, maxDD: st.maxDD, trades: tr }, { key: state.objective, maxDD: state.ddCap }); };
    var manualMetrics = { cagr: res.stats.cagr, maxDD: res.stats.maxDD, total: res.stats.totalReturn, bh: res.bhStats.totalReturn,
      better: oScore(res.stats, res.stats.trades) > oScore(res.bhStats, 1) };

    var s = res.stats, b = res.bhStats, f = F();
    var diff = s.totalReturn - b.totalReturn;
    var insights = [];
    if (state.type !== 'buyhold') {
      insights.push('Die Strategie war ' + pct(s.exposure, 0) + ' der Zeit investiert.');
      insights.push('Der größte Rückgang betrug ' + pct(s.maxDD, 1) + ' – bei Buy &amp; Hold waren es ' + pct(b.maxDD, 1) + (s.maxDD > b.maxDD ? ' (die Strategie war hier ruhiger).' : ' (die Strategie war hier nicht ruhiger).'));
      if (s.trades < 10) insights.push('Mit nur ' + s.trades + ' Trades ist das Ergebnis statistisch dünn und kein Beleg für die Regel.');
    }
    if (rules && s.exitReasons) {
      var er = Object.keys(s.exitReasons).map(function (k) { return s.exitReasons[k] + '× ' + k; }).join(', ');
      if (er) insights.push('Ausstiege: ' + er + '.');
    }
    var freqNote = res.ppy < 200
      ? 'Datenbasis: ' + (res.ppy >= 40 ? 'Wochenkurse' : 'Monatskurse') + '. Zeit-Parameter in Tagen werden umgerechnet (5 Handelstage ≈ 1 Woche); kurzfristige Indikatoren wie RSI, MACD oder Bollinger sind mit Tageskursen (Zeitraum 1–2 Jahre) aussagekräftiger.'
      : '';
    var paramTxt = def.params.map(function (p) { return esc(p.label) + ' ' + String(params[p.key]).replace('.', ','); }).join(' · ');

    function row(label, sv, bv, sc, bc) {
      return '<tr><td>' + label + '</td>' +
        '<td style="text-align:right;font-weight:700;' + (sc ? 'color:' + sc + ';' : '') + '">' + sv + '</td>' +
        '<td style="text-align:right;' + (bc ? 'color:' + bc + ';' : '') + '">' + bv + '</td></tr>';
    }

    var html = '' +
      '<div class="card">' +
        '<div class="card-header-dotted"><span class="card-title" style="display:flex;align-items:center;">' + esc(def.label) + info('pitfalls') + '</span><span class="period-tag">' + esc(per.label) + '</span></div>' +
        (paramTxt || rules ? '<div style="font-size:0.72rem;color:var(--text-dim);margin-bottom:10px;">' + (paramTxt ? paramTxt + ' · ' : '') + 'Kosten ' + f.number(state.fee, 2) + ' %' + (rules ? '<br>' + rules : '') + '</div>' : '') +
        (freqNote ? '<div style="font-size:0.7rem;color:var(--text-dim);line-height:1.4;margin:-4px 0 10px;">' + freqNote + '</div>' : '') +
        '<div style="padding:10px 12px;background:var(--bg-tertiary);border-radius:var(--radius-sm);font-size:0.82rem;margin-bottom:14px;line-height:1.4;">' +
          (state.type === 'buyhold'
            ? 'Buy &amp; Hold ist die Vergleichsbasis (Einstieg am zweiten Handelstag, inkl. Kosten).'
            : 'Die Strategie lag im Zeitraum <strong style="color:' + tone(diff) + ';">' + pct(Math.abs(diff), 1) + '-Punkte ' + (diff >= 0 ? 'vor' : 'hinter') + '</strong> Buy &amp; Hold' +
              ' (' + pct(s.totalReturn, 1, true) + ' vs. ' + pct(b.totalReturn, 1, true) + ').') +
        '</div>' +
        (state.type !== 'buyhold' ? metricsRow(manualMetrics) + checksHtml(manualChecks) +
          '<div style="font-size:0.7rem;color:var(--text-dim);margin-top:4px;">Den Realitätstest (Walk-Forward) findest du unter „Profi-Werkzeuge“ – oder lass unter „Beste finden“ alles auf einmal prüfen.</div>' +
          '<div style="display:flex;gap:8px;align-items:center;margin-top:10px;flex-wrap:wrap;">' +
            '<span class="period-tag" style="display:inline-flex;align-items:center;">Signal heute: ' + (res.pendingSignal === 'long' ? 'investiert' : 'Cash') + info('signal') + '</span>' +
            '<button class="chip-btn active" id="bt-save-single" style="flex:1;justify-content:center;height:38px;font-weight:700;">💾 Für ' + esc(ticker) + ' speichern</button></div>' : '') +
        '<details style="margin-top:12px;"><summary style="font-size:0.8rem;font-weight:700;cursor:pointer;">Alle Kennzahlen</summary>' +
        (insights.length ? '<ul style="margin:8px 0 10px 18px;padding:0;font-size:0.76rem;color:var(--text-dim);line-height:1.5;">' + insights.map(function (t) { return '<li>' + t + '</li>'; }).join('') + '</ul>' : '') +
        '<div class="table-responsive-wrapper"><table class="data-table compact"><thead><tr><th>Kennzahl</th><th style="text-align:right;">Strategie</th><th style="text-align:right;">Buy &amp; Hold</th></tr></thead><tbody>' +
          row('Gesamtrendite' + info('total'), pct(s.totalReturn, 1, true), pct(b.totalReturn, 1, true), tone(s.totalReturn), tone(b.totalReturn)) +
          row('Rendite pro Jahr' + info('cagr'), pct(s.cagr, 1, true), pct(b.cagr, 1, true), tone(s.cagr), tone(b.cagr)) +
          row('Volatilität p. a.' + info('vol'), pct(s.vol, 1), pct(b.vol, 1)) +
          row('Größter Rückgang' + info('maxdd'), pct(s.maxDD, 1), pct(b.maxDD, 1), 'var(--bearish)', 'var(--bearish)') +
          row('Rendite je Risiko (Sharpe)' + info('sharpe'), num(s.sharpe, 2), num(b.sharpe, 2)) +
          row('Rendite je Rückgang (Calmar)' + info('calmar'), num(s.calmar, 2), num(b.calmar, 2)) +
          row('Zeit investiert' + info('exposure'), pct(s.exposure, 0), '100 %') +
          (opts && opts.volTarget ? row('Ø Positionsgröße', pct(s.avgSize, 0), '100 %') : '') +
          row('Anzahl Trades' + info('trades'), String(s.trades), '1') +
          row('Trefferquote' + info('winrate'), pct(s.winRate, 0), '—') +
          row('Ø Trade' + info('avg'), pct(s.avgTrade, 1, true), '—', tone(s.avgTrade)) +
          row('Bester / schlechtester' + info('extremes'), pct(s.bestTrade, 1, true) + ' / ' + pct(s.worstTrade, 1, true), '—') +
        '</tbody></table></div></details>' +
      '</div>' +

      (state.type !== 'buyhold' ? '<div class="card" id="bt-ind-card"></div>' : '') +

      '<div class="card"><div class="card-header-dotted"><span class="card-title" style="display:flex;align-items:center;">Kapitalverlauf (Start = 100)' + info('rules') + '</span>' +
        '<span class="period-tag"><span style="color:#818cf8;">●</span> Strategie &nbsp;<span style="color:#94a3b8;">●</span> Buy &amp; Hold</span></div>' +
        '<div style="height:220px;position:relative;"><canvas id="bt-single-chart" class="chart-canvas" style="height:100%;"></canvas></div>' +
        '<div id="bt-eq-note" style="display:none;font-size:0.72rem;color:var(--text-dim);line-height:1.45;margin-top:8px;"></div></div>' +
      bootHtml(boot, s, b) +
      '<details class="card" style="padding:12px 14px;"><summary style="font-size:0.82rem;font-weight:700;cursor:pointer;">Trades (' + res.trades.length + ')</summary><div style="margin-top:8px;">';

    if (!res.trades.length) {
      html += '<div style="font-size:0.82rem;color:var(--text-dim);">Die Strategie hat im Zeitraum kein Signal erzeugt.</div>';
    } else {
      html += '<div class="table-responsive-wrapper"><table class="data-table compact"><thead><tr><th>Kauf</th><th>Verkauf</th><th style="text-align:right;">Tage</th><th style="text-align:right;">Rendite</th></tr></thead><tbody>';
      res.trades.slice().reverse().slice(0, 30).forEach(function (t) {
        html += '<tr><td>' + f.date(t.entryDate) + '</td>' +
          '<td>' + (t.open ? '<em style="color:var(--text-dim);">offen</em>' : f.date(t.exitDate) +
            (rules && t.reason && t.reason !== 'Signal' ? '<div style="font-size:0.66rem;color:' + (t.reason === 'Gewinnziel' ? 'var(--bullish)' : '#f59e0b') + ';">' + esc(t.reason) + '</div>' : '')) + '</td>' +
          '<td style="text-align:right;">' + t.days + '</td>' +
          '<td style="text-align:right;font-weight:700;color:' + tone(t.ret) + ';">' + pct(t.ret, 1, true) + '</td></tr>';
      });
      html += '</tbody></table></div>';
      if (res.trades.length > 30) html += '<div style="font-size:0.7rem;color:var(--text-dim);margin-top:6px;">Die letzten 30 von ' + res.trades.length + ' Trades.</div>';
    }
    html += '</div></details>' +
      '<div style="font-size:0.7rem;color:var(--text-dim);line-height:1.45;padding:2px 4px 12px;">' +
        'Simulation auf Schlusskursen: Signal (und Stopps) am Schlusskurs, Ausführung am nächsten Schlusskurs, nur Long, voll investiert oder Cash (ohne Zinsen). ' +
        'Keine Steuern, Spreads oder Teilausführungen. Wer Parameter so lange verändert, bis das Ergebnis gut aussieht, passt sie an die Vergangenheit an – das sagt nichts über die Zukunft.' +
      '</div>';

    out.innerHTML = html;
    bindInfo(out);
    var sv = out.querySelector('#bt-save-single');
    if (sv) sv.onclick = function () {
      S().save(ticker, {
        kind: 'single', type: state.type, params: params, risk: Object.assign({}, state.risk), fee: state.fee,
        objective: state.objective, source: 'manuell', checks: manualChecks, metrics: manualMetrics,
        test: { total: s.totalReturn, bh: b.totalReturn, maxDD: s.maxDD, sharpe: s.sharpe, note: 'normaler Backtest (' + per.label + ')' }
      });
      renderSaved(container, ticker, full);
      UIx().toast('Strategie für ' + ticker + ' gespeichert');
      var box = container.querySelector('#bt-saved');
      if (box && box.scrollIntoView) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    if (!viewsFor(res.dates).some(function (v) { return v.key === state.view; })) state.view = 'ALL';
    var ind = state.type !== 'buyhold' ? q.indicatorSeries(hist, state.type, params) : null;
    redrawViews(out, hist, res, params, ind);
  }

  var S = function () { return window.App.SavedStrategy; };
  var UIx = function () { return window.App.UI || { toast: function () {} }; };

  /* ---------- Prüf-Ampel ---------- */
  var LV = {
    ok: { c: 'var(--bullish)', t: 'grün' }, warn: { c: '#f59e0b', t: 'gelb' }, bad: { c: 'var(--bearish)', t: 'rot' }, na: { c: 'var(--text-dim)', t: 'grau' }
  };
  /**
   * Vier Prüfungen für eine Strategie:
   * wf      Walk-Forward: schlägt Buy & Hold ohne Rückschau (nach Optimierungsziel)
   * robust  Einzelstrategie: Anteil der Parameter-Kombinationen besser als Buy & Hold (nach Optimierungsziel);
   *         Ensemble: Anteil der Testjahre vor Buy & Hold
   * zufall  Bootstrap: Anteil der Zufallsdurchläufe vor Buy & Hold
   * trades  Anzahl Trades (statistische Aussagekraft)
   */
  function makeChecks(o) {
    var c = {};
    if (o.wf == null) c.wf = { lv: 'na', text: 'Realitätstest nicht geprüft' };
    else c.wf = o.wf === 'ok' ? { lv: 'ok', text: 'Realitätstest bestanden' } : o.wf === 'warn' ? { lv: 'warn', text: 'Realitätstest: ruhiger, aber weniger Rendite' } : { lv: 'bad', text: 'Realitätstest nicht bestanden' };
    if (o.robust == null) c.robust = { lv: 'na', text: 'Robustheit nicht geprüft' };
    else c.robust = { lv: o.robust >= 50 ? 'ok' : o.robust >= 25 ? 'warn' : 'bad', text: (o.robustLabel || 'Robust') + ' ' + F().number(o.robust, 0) + ' %' };
    if (o.zufall == null) c.zufall = { lv: 'na', text: 'Zufallstest nicht geprüft' };
    else c.zufall = { lv: o.zufall >= 55 ? 'ok' : o.zufall >= 45 ? 'warn' : 'bad', text: 'Zufallstest ' + F().number(o.zufall, 0) + ' % vorn' };
    c.trades = { lv: o.trades >= 10 ? 'ok' : o.trades >= 5 ? 'warn' : 'bad', text: o.trades + ' Trades' };
    var lv = ['wf', 'robust', 'zufall', 'trades'].map(function (k) { return c[k].lv; });
    var bad = lv.filter(function (x) { return x === 'bad'; }).length, warn = lv.filter(function (x) { return x === 'warn' || x === 'na'; }).length;
    c.verdict = c.wf.lv === 'bad' ? { lv: 'bad', text: 'Buy & Hold ist besser' }
      : bad ? { lv: 'warn', text: 'Mit Vorsicht nutzbar' }
      : warn <= 1 ? { lv: 'ok', text: 'Belastbar' } : { lv: 'warn', text: 'Mit Vorsicht nutzbar' };
    return c;
  }
  function checksHtml(c) {
    if (!c) return '';
    var dot = function (x) { return '<span style="display:flex;align-items:center;gap:5px;"><span style="color:' + LV[x.lv].c + ';">●</span>' + esc(x.text) + '</span>'; };
    return '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px 10px;font-size:0.74rem;margin-top:10px;">' +
        dot(c.wf) + dot(c.robust) + dot(c.zufall) + dot(c.trades) + '</div>' +
      '<div style="font-size:0.82rem;margin-top:8px;">Urteil: <b style="color:' + LV[c.verdict.lv].c + ';">' + esc(c.verdict.text) + '</b></div>';
  }
  function metricBox(label, val, color) {
    return '<div style="background:var(--bg-tertiary);border-radius:var(--radius-sm);padding:7px 8px;min-width:0;">' +
      '<div style="font-size:0.64rem;color:var(--text-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + label + '</div>' +
      '<div style="font-size:0.95rem;font-weight:800;' + (color ? 'color:' + color + ';' : '') + '">' + val + '</div></div>';
  }
  function metricsRow(m) {
    if (!m) return '';
    return '<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin-top:10px;">' +
      metricBox('Rendite p. a.', pct(m.cagr, 1, true), tone(m.cagr)) +
      metricBox('Max. Rückgang', pct(m.maxDD, 0), 'var(--bearish)') +
      metricBox('vs. Buy &amp; Hold', m.better ? 'besser' : 'schlechter', m.better ? 'var(--bullish)' : 'var(--bearish)') + '</div>';
  }

  /** Robustheit einer Einzelstrategie: Anteil der Raster-Kombinationen, die Buy & Hold nach dem Optimierungsziel schlagen. */
  function robustShare(hist, type, opts) {
    if (type === 'buyhold' || type === 'ensemble') return null;
    var r = Q().searchParams(hist, type, state.fee / 100, opts);
    if (!r.rows.length) return null;
    var q = Q(), obj = { key: state.objective, maxDD: state.ddCap }, b = r.bh;
    var bhScore = q.objScore({ total: b.totalReturn, sharpe: b.sharpe, sortino: b.sortino, calmar: b.calmar, maxDD: b.maxDD, trades: 1 }, obj);
    return r.rows.filter(function (x) { return q.objScore(x, obj) > bhScore; }).length / r.rows.length * 100;
  }

  /* ---------- Statuskarte: gespeicherte Strategie dieser Aktie ---------- */
  function renderSaved(container, ticker, full) {
    var box = container.querySelector('#bt-saved');
    if (!box || !S()) return;
    var cfg = S().get(ticker);
    var help = '<button class="chip-btn" data-bt-help style="padding:2px 9px;font-size:0.74rem;">?</button>';
    if (!cfg) {
      box.innerHTML = '<div class="card" style="border:1px dashed var(--border);">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;"><span style="font-size:0.74rem;color:var(--text-dim);">Meine Strategie für ' + esc(ticker) + '</span>' + help + '</div>' +
        '<div style="font-size:0.9rem;font-weight:700;margin-top:6px;">Noch keine Strategie gespeichert</div>' +
        '<div style="font-size:0.76rem;color:var(--text-muted);line-height:1.45;margin-top:4px;">Lass die App die beste Regel suchen und prüfen. Danach siehst du hier und in der Watchlist, ob du kaufen, halten oder verkaufen solltest.</div>' +
        '<div style="display:flex;gap:8px;margin-top:10px;">' +
          '<button class="chip-btn active" data-bt-go="auto" style="flex:1;justify-content:center;height:40px;font-weight:700;">🔎 Beste Strategie finden</button>' +
          '<button class="chip-btn" data-bt-go="manual" style="flex:1;justify-content:center;height:40px;">Selbst testen</button></div></div>';
    } else {
      box.innerHTML = '<div class="card" style="border-left:3px solid var(--accent-purple,#6366f1);border-radius:0 var(--radius) var(--radius) 0;">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;"><span style="font-size:0.74rem;color:var(--text-dim);">Meine Strategie für ' + esc(ticker) + ' · ' + esc(cfg.source || '') + ' ' + F().date(cfg.savedAt.slice(0, 10)) + '</span>' + help + '</div>' +
        '<div id="bt-saved-sig" style="margin-top:6px;"><div style="font-size:0.78rem;color:var(--text-dim);">Berechne Signal…</div></div>' +
        '<div style="font-weight:700;font-size:0.86rem;margin-top:8px;">' + esc(S().label(cfg)) + '</div>' +
        '<div style="font-size:0.7rem;color:var(--text-dim);margin-top:2px;">' + savedRiskText(cfg) + '</div>' +
        metricsRow(cfg.metrics) + checksHtml(cfg.checks) +
        '<div style="display:flex;gap:6px;margin-top:12px;">' +
          '<button class="chip-btn" data-bt-go="details" style="flex:1;justify-content:center;">Details</button>' +
          '<button class="chip-btn" data-bt-go="auto" style="flex:1;justify-content:center;">Neu suchen</button>' +
          '<button class="chip-btn" data-bt-go="live" style="flex:1;justify-content:center;">Intraday</button>' +
          '<button class="chip-btn" data-bt-go="del" style="justify-content:center;" aria-label="Gespeicherte Strategie entfernen">✕</button></div></div>';
      S().signal(ticker, null).then(function (sg) {
        var el = box.querySelector('#bt-saved-sig');
        if (!el) return;
        el.innerHTML = sg && !sg.error ? S().detailHtml(sg, F()) : '<div style="font-size:0.78rem;color:var(--text-dim);">Signal nicht berechenbar: ' + esc(sg && sg.error) + '</div>';
      });
    }
    box.querySelector('[data-bt-help]').onclick = function () {
      UIx().openSheet('<h3 class="ui-sheet-title">So findest du eine belastbare Strategie</h3><div id="bt-guide-host"></div>', function (root) { renderGuide(root.querySelector('#bt-guide-host')); });
    };
    box.querySelectorAll('[data-bt-go]').forEach(function (b) {
      b.onclick = function () {
        var g = b.getAttribute('data-bt-go');
        if (g === 'live') { window.App.Router.navigate('/stock/' + ticker + '/live'); return; }
        if (g === 'del') {
          UIx().withUndo('Gespeicherte Strategie entfernt', function () { S().remove(ticker); }, function () { renderSaved(container, ticker, full); }); return;
        }
        if (g === 'details' && cfg) {
          if (cfg.risk) state.risk = Object.assign({ stop: 0, trail: 0, target: 0, market: 'none', volTarget: 0 }, cfg.risk);
          if (cfg.fee != null) state.fee = cfg.fee;
          if (cfg.kind === 'single') {
            state.type = cfg.type;
            Object.keys(cfg.params).forEach(function (k) { state.params[cfg.type + '.' + k] = cfg.params[k]; });
            state.tab = 'manual';
            drawForm(container, state.__stock, ticker, full);
          } else {
            state.tab = 'pro'; state.wfMode = 'ensemble';
            drawForm(container, state.__stock, ticker, full);
            walkForward(container, ticker, full);
          }
          return;
        }
        showTab(container, g, ticker, full);
        var pane = container.querySelector('[data-bt-pane="' + g + '"]');
        if (pane && pane.scrollIntoView) pane.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
    });
  }

  function savedRiskText(cfg) {
    var r = cfg.risk || {}, parts = [];
    if (r.stop > 0) parts.push('Stop-Loss −' + r.stop + ' %');
    if (r.trail > 0) parts.push('Trailing-Stop −' + r.trail + ' %');
    if (r.target > 0) parts.push('Gewinnziel +' + r.target + ' %');
    if (r.volTarget > 0) parts.push('Ziel-Schwankung ' + r.volTarget + ' %');
    if (r.market && r.market !== 'none') { var m = MARKETS.filter(function (x) { return x.key === r.market; })[0]; parts.push(m ? m.label : r.market); }
    return esc(parts.length ? parts.join(' · ') : 'ohne Risikoregeln') + ' · Kosten ' + F().number(cfg.fee != null ? cfg.fee : 0.1, 2) + ' %';
  }

  /* ---------- Automatische Suche ---------- */
  function autoSearch(container, ticker, full) {
    var q = Q(), f = F();
    var box = container.querySelector('#bt-auto');
    var per = PERIODS.filter(function (p) { return p.key === state.period; })[0];
    var hist = q.sliceYears(full, per.years);
    var win = q.wfWindows(hist, state.wfTrain, state.wfTest);
    box.innerHTML = '<div class="card"><div class="state-box"><div class="spinner"></div><p id="bt-auto-prog">Starte… (' + esc(win.label) + ')</p></div></div>';
    if (box.scrollIntoView) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    optsFor(hist).then(function (opts) {
      var prog = function (i, n, lbl) { var el = box.querySelector('#bt-auto-prog'); if (el) el.textContent = 'Teste ' + lbl + ' (' + i + ' von ' + n + ')…'; };
      return S().autoFind(hist, state.fee / 100, opts, win.train, prog, win.test).then(function (res) { return { res: res, opts: opts }; });
    }).then(function (o) {
      if (!document.body.contains(box)) return;
      var res = o.res, opts = o.opts;
      if (res.error) { box.innerHTML = '<div class="card"><div class="state-box"><p>' + esc(res.error) + ' Wähle unter ⚙ Einstellungen einen längeren Zeitraum (z. B. Max.).</p></div></div>'; return; }
      var objLabel = (q.OBJECTIVES[state.objective] || {}).label + (state.objective === 'ddcap' ? ' (max. −' + state.ddCap + ' %)' : '');

      var checksOf = function (r) {
        var bs = q.bootstrap({ equity: r.wf.equity, buyHold: r.wf.buyHold, ppy: r.wf.ppy }, 600, null, { key: state.objective, maxDD: state.ddCap });
        var rob = r.type === 'ensemble' ? (r.windows ? r.beat / r.windows * 100 : null) : robustShare(hist, r.type, opts);
        return makeChecks({
          wf: r.beatsBH ? 'ok' : (r.sharpe > res.bh.sharpe && r.maxDD > res.bh.maxDD ? 'warn' : 'bad'),
          robust: rob, robustLabel: r.type === 'ensemble' ? 'Fenster vorn' : 'Robust',
          zufall: bs ? bs.beatProb : null, trades: r.trades
        });
      };
      var metricsOf = function (r) { return { cagr: r.cagr, maxDD: r.maxDD, total: r.total, bh: res.bh.total, better: !!r.beatsBH }; };

      var best = res.rows[0];
      var bestChecks = checksOf(best);
      var bestPick = S().currentPick(hist, best.type, state.fee / 100, opts, res.trainYears);
      var pickText = function (pk) {
        if (pk.kind === 'ensemble') return pk.members.map(function (m) {
          var d = q.STRATEGIES[m.type];
          return '<div>• ' + esc(d.label) + ' <span style="color:var(--text-dim);">(' + esc(d.params.map(function (x) { return x.label + ' ' + String(m.params[x.key]).replace('.', ','); }).join(', ')) + ')</span></div>';
        }).join('');
        var d2 = q.STRATEGIES[pk.type];
        return esc(d2.params.map(function (x) { return x.label + ' ' + String(pk.params[x.key]).replace('.', ','); }).join(' · ') || 'keine Parameter');
      };
      var saveRow = function (r, checks, given) {
        var pick = given || S().currentPick(hist, r.type, state.fee / 100, opts, res.trainYears);
        S().save(ticker, Object.assign(pick, {
          risk: Object.assign({}, state.risk), fee: state.fee, objective: state.objective, source: 'automatisch',
          metrics: metricsOf(r), checks: checks || checksOf(r),
          test: { total: r.total, bh: res.bh.total, maxDD: r.maxDD, sharpe: r.sharpe, note: 'Walk-Forward ' + res.windows + ' Fenster à ' + win.testLabel }
        }));
        renderSaved(container, ticker, full);
        UIx().toast('Strategie für ' + ticker + ' gespeichert');
        var sb = container.querySelector('#bt-saved');
        if (sb && sb.scrollIntoView) sb.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };

      var row = function (r, i) {
        var isBh = r.type === 'buyhold';
        return '<tr' + (isBh ? ' style="background:var(--bg-tertiary);"' : '') + '><td>' + (isBh ? '' : (i + 1) + '. ') + '<b>' + esc(r.label) + '</b>' +
          (isBh ? '' : '<div style="font-size:0.66rem;color:var(--text-dim);">' + (r.beatsBH ? '<span style="color:var(--bullish);">✓ WF</span> · ' : '') + r.beat + '/' + r.windows + ' Fenster vorn · ' + r.trades + ' Trades</div>') + '</td>' +
          '<td style="text-align:right;color:' + tone(r.cagr) + ';font-weight:700;">' + pct(r.cagr, 1, true) + '</td>' +
          '<td style="text-align:right;">' + pct(r.maxDD, 0) + '</td>' +
          '<td style="text-align:right;">' + num(r.sharpe, 2) + '</td>' +
          '<td style="text-align:right;">' + (isBh ? '' : '<button class="chip-btn" data-auto-save="' + r.type + '" style="padding:3px 9px;font-size:0.7rem;">💾</button>') + '</td></tr>';
      };
      var html = '<div class="card" style="border:2px solid ' + LV[bestChecks.verdict.lv].c + ';">' +
          '<div style="font-size:0.72rem;color:var(--text-dim);">Ergebnis · ' + res.windows + ' Testfenster à ' + esc(win.testLabel) + ' ohne Rückschau · Ziel: ' + esc(objLabel) + '</div>' +
          '<div style="font-size:1rem;font-weight:800;margin-top:4px;">' + (best.beatsBH ? '🏆 ' : '') + esc(best.label) + '</div>' +
          '<div style="font-size:0.78rem;color:var(--text-muted);line-height:1.45;margin-top:4px;">' +
            (best.beatsBH ? 'Beste Strategie, die den Realitätstest (Walk-Forward) besteht – sie schlägt Buy &amp; Hold auch ohne Rückschau.' + (res.rows.filter(function (x) { return x.beatsBH; }).length > 1 ? ' ' + res.rows.filter(function (x) { return x.beatsBH; }).length + ' Strategien haben bestanden.' : '') : 'Beste Strategie, aber keine schlägt Buy &amp; Hold – für ' + esc(ticker) + ' ist Buy &amp; Hold hier die bessere Wahl.') + '</div>' +
          '<div style="margin-top:10px;padding:8px 10px;border:1px dashed var(--border);border-radius:var(--radius-sm);font-size:0.76rem;line-height:1.5;">' +
            '<div style="font-weight:700;">Einstellung ab heute</div>' + pickText(bestPick) +
            '<div style="font-size:0.68rem;color:var(--text-dim);margin-top:2px;">Robust gewählt: Mitte der besten Fläche im jüngsten Trainingszeitraum (' + esc(win.trainLabel) + ') – genau so wurde auch im Walk-Forward in jedem Fenster ausgewählt.' +
            (best.stability ? ' Im Test wurde ' + (best.type === 'ensemble' ? 'dieselbe Kombination' : 'dieselbe Einstellung') + ' in ' + best.stability.count + ' von ' + best.stability.of + ' Fenstern gewählt' + (best.stability.share >= 40 ? ' (stabil).' : ' (wechselt oft – mit Vorsicht).') : '') + '</div></div>' +
          metricsRow(metricsOf(best)) + checksHtml(bestChecks) +
          '<div style="display:flex;gap:8px;margin-top:12px;">' +
            '<button class="chip-btn active" id="bt-auto-save-best" style="flex:1;justify-content:center;height:40px;font-weight:700;">💾 Speichern</button>' +
            (best.type !== 'ensemble' ? '<button class="chip-btn" id="bt-auto-view" style="flex:1;justify-content:center;height:40px;">Im Backtest ansehen</button>' : '') + '</div>' +
          '<div style="font-size:0.7rem;color:var(--text-dim);line-height:1.45;margin-top:8px;">Beim Speichern werden die Parameter mit dem jüngsten Trainingszeitraum (' + esc(win.trainLabel) + ') neu bestimmt – so, wie die Regel ab heute handeln würde. Keine Anlageberatung.</div>' +
        '</div>' +
        '<details class="card" style="padding:12px 14px;"><summary style="font-size:0.82rem;font-weight:700;cursor:pointer;">Alle Ergebnisse (' + (res.rows.length + 1) + ')</summary>' +
          '<div class="table-responsive-wrapper" style="margin-top:8px;"><table class="data-table compact"><thead><tr><th>Strategie</th><th style="text-align:right;">p. a.</th><th style="text-align:right;">Max. Rückgang</th><th style="text-align:right;">Sharpe</th><th></th></tr></thead><tbody>' +
            row(res.bh) + res.rows.map(row).join('') + '</tbody></table></div>' +
          '<div style="font-size:0.7rem;color:var(--text-dim);margin-top:6px;">Zeitraum ' + f.date(res.from) + ' – ' + f.date(res.to) + (riskText(opts) ? ' · ' + riskText(opts) : '') + '</div></details>';
      box.innerHTML = html;
      box.querySelector('#bt-auto-save-best').onclick = function (e) { e.target.textContent = '…'; setTimeout(function () { saveRow(best, bestChecks, bestPick); }, 20); };
      var view = box.querySelector('#bt-auto-view');
      if (view) view.onclick = function () {
        var pick = bestPick;
        state.type = best.type;
        Object.keys(pick.params).forEach(function (k) { state.params[best.type + '.' + k] = pick.params[k]; });
        state.tab = 'manual';
        drawForm(container, state.__stock, ticker, full);    // rechnet im Reiter "Selbst testen" direkt
      };
      box.querySelectorAll('[data-auto-save]').forEach(function (b) {
        b.onclick = function () {
          var r = res.rows.filter(function (x) { return x.type === b.getAttribute('data-auto-save'); })[0];
          b.textContent = '…';
          setTimeout(function () { saveRow(r); }, 20);
        };
      });
    });
  }

  /** Bandbreite aus dem Bootstrap: Was wäre bei anderer Reihenfolge der Marktphasen herausgekommen? */
  function bootHtml(bs, s, b) {
    if (!bs || state.type === 'buyhold') return '';
    var row = function (label, x, fmtSign) {
      var c = function (v) { return fmtSign ? 'color:' + tone(v) + ';' : ''; };
      return '<tr><td>' + label + '</td><td style="text-align:right;' + c(x.p5) + '">' + pct(x.p5, 0, fmtSign) + '</td>' +
        '<td style="text-align:right;font-weight:700;' + c(x.p50) + '">' + pct(x.p50, 0, fmtSign) + '</td><td style="text-align:right;' + c(x.p95) + '">' + pct(x.p95, 0, fmtSign) + '</td></tr>';
    };
    return '<details class="card" style="padding:12px 14px;"><summary style="font-size:0.82rem;font-weight:700;cursor:pointer;">Wie zufällig ist das Ergebnis? · ' + F().number(bs.beatProb, 0) + ' % vor Buy &amp; Hold</summary><div style="margin-top:8px;">' +
      '<div style="font-size:0.76rem;color:var(--text-dim);line-height:1.5;margin-bottom:10px;">Die tatsächliche Kursgeschichte ist nur eine von vielen möglichen. Dafür wurden die Tagesrenditen in Blöcken von etwa einem Monat ' + bs.iters + '-mal neu gemischt, für Strategie und Buy &amp; Hold gleich. So sieht man, wie viel vom Ergebnis Glück mit der Reihenfolge war. „Schlecht“ und „gut“: nur 5 % der Durchläufe lagen darunter bzw. darüber.</div>' +
      '<div class="table-responsive-wrapper"><table class="data-table compact"><thead><tr><th></th><th style="text-align:right;">schlecht</th><th style="text-align:right;">typisch</th><th style="text-align:right;">gut</th></tr></thead><tbody>' +
        row('Rendite Strategie', bs.total, true) + row('Rendite Buy &amp; Hold', bs.bh, true) + row('Max. Drawdown Strategie', bs.maxDD, false) +
      '</tbody></table></div>' +
      '<div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:10px;font-size:0.8rem;">' +
        '<div>Strategie vor Buy &amp; Hold: <strong style="color:' + (bs.beatProb >= 50 ? 'var(--bullish)' : 'var(--bearish)') + ';">' + F().number(bs.beatProb, 0) + ' %</strong> der Durchläufe (nach ' + esc((Q().OBJECTIVES[state.objective] || {}).label || 'Rendite') + ')</div>' +
        '<div>Verlust am Ende: <strong>' + F().number(bs.lossProb, 0) + ' %</strong></div></div>' +
      '<div style="font-size:0.7rem;color:var(--text-dim);line-height:1.45;margin-top:8px;">Unter 50 % „vor Buy &amp; Hold“ heißt: Der Vorsprung im Backtest hing eher an der zufälligen Abfolge der Marktphasen als an der Regel.</div></div></details>';
  }

  /** Zeichnet Indikator- und Kapitalchart im gewählten Ausschnitt (ohne neue Simulation). */
  function redrawViews(out, hist, res, params, ind) {
    if (ind) drawIndicators(out, hist, res, params, ind);
    drawEquity(out, hist, res, params, ind);
  }

  function drawEquity(out, hist, res, params, ind) {
    var canvas = out.querySelector('#bt-single-chart');
    if (!canvas) return;
    var f = F();
    var from = viewStart(res.dates);
    // Ausschnitt neu auf 100 normiert, damit Strategie und Buy & Hold ab Ausschnittbeginn vergleichbar sind
    var chips = out.querySelector('#bt-view-eq');
    var host = canvas.parentNode;
    if (!ind) {
      if (chips) chips.remove();
      host.insertAdjacentHTML('beforebegin', viewChips(res.dates, 'bt-view-eq'));
      bindViewChips(out, function () { redrawViews(out, hist, res, params, ind); });
    }
    var note = out.querySelector('#bt-eq-note');
    var e0 = res.equity[from] || 100, b0 = res.buyHold[from] || 100;
    if (note) {
      if (from > 0) {
        var se = (res.equity[res.equity.length - 1] / e0 - 1) * 100, sb = (res.buyHold[res.buyHold.length - 1] / b0 - 1) * 100;
        note.innerHTML = 'Ausschnitt ab ' + f.date(res.dates[from]) + ', neu auf 100 gesetzt: Strategie <strong style="color:' + tone(se) + ';">' + pct(se, 1, true) +
          '</strong>, Buy &amp; Hold <strong style="color:' + tone(sb) + ';">' + pct(sb, 1, true) + '</strong>.';
        note.style.display = '';
      } else {
        note.style.display = 'none';
      }
    }
    var smp = sampleIdx(from, res.equity.length);
    var pick = function (arr, base) { return smp.idxs.map(function (k) { return arr[k] / base * 100; }); };
    window.App.Charts.renderMultiLineChart(canvas, {
      labels: smp.idxs.map(function (k) { return shortDate(res.dates[k]); }),
      series: [
        { values: pick(res.buyHold, b0), color: '#94a3b8', width: 1.5, dash: [4, 3] },
        { values: pick(res.equity, e0), color: '#818cf8', width: 2.5 }
      ],
      formatY: function (v) { return f.number(v, 0); }
    });
  }

  /** Vorauswahl von außen (z. B. Strategie-Scanner): Strategie, Parameter und Zeitraum setzen, bevor der Tab geöffnet wird. */
  function prefill(type, params, period) {
    var q = Q();
    if (!q.STRATEGIES[type]) return;
    state.type = type;
    Object.keys(params || {}).forEach(function (k) { state.params[type + '.' + k] = params[k]; });
    var ok = PERIODS.some(function (p) { return p.key === period; });
    state.period = ok ? period : 'MAX';
  }

  function getConfig() { return { type: state.type, params: currentParams() }; }

  /** Anleitung: In welcher Reihenfolge man mit den Werkzeugen eine belastbare Strategie findet. */
  function renderGuide(el) {
    var steps = [
      ['Grundeinstellungen', 'Im Backtest: <b>Tageskurse</b> wählen (bis 10 Jahre; bei Bedarf Wochenkurse für längere Historie), Zeitraum <b>10 Jahre</b> oder <b>Max.</b>, Kosten auf deine echte Ordergebühr setzen (z. B. 0,1 %).'],
      ['Kandidaten suchen', '<b>„Beste Strategie finden“</b> mit Bewertungszeitraum <b>„Letzte 30 %“</b>, sortiert nach <b>Sharpe</b>. Gute Kandidaten: Test-Sharpe über Buy &amp; Hold, mindestens ~10 Trades, Training- und Test-Sharpe liegen nah beieinander. Zeile antippen übernimmt die Strategie.'],
      ['Aktuelle Phase prüfen', 'Dasselbe mit <b>„Seit 1. Januar“</b> oder <b>„1 Jahr“</b>: Funktioniert der Kandidat auch zuletzt? Wenige Trades hier sind normal – nur ein grober Abgleich.'],
      ['Robustheit prüfen', '<b>„Parameter suchen, die Buy &amp; Hold schlagen“</b> und unten die <b>Robustheits-Karte</b> ansehen. Liegt die Einstellung (umrandet) in einer <b>grünen Fläche</b>? Besser ein Feld in der Mitte der Fläche nehmen als den einzelnen Spitzenwert.'],
      ['Walk-Forward-Test', '<b>„Walk-Forward-Test (rollierend)“</b> mit 3 Jahren Training. Bestanden, wenn die Kurve mit Buy &amp; Hold mithält (oder bei ähnlicher Rendite deutlich ruhiger ist), sie in mehr als der Hälfte der Jahre vorn liegt und die gewählten Parameter nicht jedes Jahr springen. Gegenprobe mit 2 und 5 Jahren Training.'],
      ['Risikoregeln ausprobieren', 'Unter <b>„Risikoregeln &amp; Markt-Filter“</b> z. B. Trailing-Stop 10–20 % oder Markt-Filter S&amp;P 500 bzw. DAX einstellen, Backtest und Walk-Forward wiederholen. Nur übernehmen, wenn der Drawdown deutlich sinkt, ohne viel Rendite zu kosten.'],
      ['Bandbreite ansehen', 'Im Ergebnis die Karte <b>„Bandbreite (Zufallstest)“</b>: „Strategie vor Buy &amp; Hold“ sollte bei mindestens 50–60 % liegen, und das <b>„schlecht“-Szenario</b> beim Drawdown muss für dich aushaltbar sein.'],
      ['Forward-Test in Echtzeit', '<b>„Mit diesen Werten Live-Signal ansehen“</b> zeigt das heutige Signal. Strategie, Parameter und Datum als <b>Notiz</b> festhalten und 3–6 Monate nur beobachten (oder mit kleinem Betrag). Erst wenn sie sich auch in dieser echten Zukunft bewährt, ernsthaft einsetzen.']
    ];
    el.innerHTML = '<div style="font-size:0.8rem;color:var(--text-muted);line-height:1.5;margin-bottom:10px;">Ziel ist nicht die Strategie mit der höchsten Rendite im Nachhinein, sondern eine, die mehrere unabhängige Prüfungen besteht.</div>' +
      steps.map(function (st, i) {
        return '<div style="display:flex;gap:10px;padding:9px 0;border-top:1px solid var(--border);">' +
          '<div style="flex:0 0 24px;height:24px;border-radius:50%;background:var(--accent-purple,#6366f1);color:#fff;font-size:0.75rem;font-weight:800;display:flex;align-items:center;justify-content:center;">' + (i + 1) + '</div>' +
          '<div style="min-width:0;"><div style="font-weight:700;font-size:0.86rem;">' + st[0] + '</div>' +
          '<div style="font-size:0.78rem;color:var(--text-muted);line-height:1.5;margin-top:2px;">' + st[1] + '</div></div></div>';
      }).join('') +
      '<div style="margin-top:8px;padding:10px 12px;background:var(--bg-tertiary);border-radius:var(--radius-sm);font-size:0.76rem;line-height:1.5;">' +
        '<b>Kurz-Checkliste – eine Strategie taugt, wenn:</b><br>✓ sie im Testzeitraum (Schritt 2) Buy &amp; Hold beim Sharpe schlägt<br>✓ ihre Einstellung in einer grünen Fläche liegt (Schritt 4)<br>' +
        '✓ sie den Walk-Forward-Test besteht (Schritt 5)<br>✓ sie im Zufallstest in mehr als der Hälfte der Fälle vorn liegt (Schritt 7)<br>✓ sie sich im Forward-Test bewährt (Schritt 8)<br>' +
        '<span style="color:var(--text-dim);">Scheitert sie an einem Punkt, ist Buy &amp; Hold meist die bessere Wahl. Keine Anlageberatung.</span></div>';
  }

  return { render: render, prefill: prefill, getConfig: getConfig, renderGuide: renderGuide };
})();
