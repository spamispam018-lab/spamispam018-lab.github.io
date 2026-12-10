/**
 * js/app.js
 * Routen, Header und Aktien-Detailansicht.
 *
 * Bedienkonzept:
 * - 4 Bereiche unten (Markt, Entdecken, Watchlist, Depot), Unterseiten über die
 *   Umschalter-Leiste (js/ui.js).
 * - Die Aktien-Detailansicht ist kein eigener Tab mehr, sondern öffnet sich aus
 *   Suche, Listen und Heatmap. Statt 13 Tabs gibt es 5 Bereiche mit einklappbaren Karten.
 * - Alte Links wie #/stock/NVDA/insider funktionieren weiter: Sie öffnen den passenden
 *   Bereich und klappen die Karte auf.
 */
(function () {
  'use strict';

  var App = window.App;
  var headerTitle = document.getElementById('app-header-title');
  var headerSubtitle = document.getElementById('app-header-subtitle');
  var backBtn = document.getElementById('btn-header-back');

  /** Rechtsform-Zusätze entfernen: "Apple Inc." -> "Apple", "Merck & Company, Inc." -> "Merck & Company" */
  function shortName(name) {
    if (!name) return '';
    var orig = String(name).trim();
    var n = orig.replace(/\s*\(the\)\s*$/i, '');
    var re = /[,\s]+(inc\.?|incorporated|corp\.?|corporation|co\.?|company|ltd\.?|limited|plc|ag|se|sa|s\.a\.|n\.v\.|nv|a\/s|kgaa|gmbh|aktiengesellschaft|holdings?|group)$/i;
    for (var i = 0; i < 3; i++) {
      var next = n.replace(re, '').trim();
      // "Merck & Company" nicht zu "Merck &" kürzen
      if (!next || next === n || /(&|\band)$/i.test(next)) break;
      n = next;
    }
    return n || orig;
  }

  function setHeader(title, subtitle, showBack) {
    if (headerTitle) {
      headerTitle.textContent = title;
      headerTitle.title = (detail && detail.fullName && title === detail.title) ? detail.fullName : title;
    }
    if (headerSubtitle) headerSubtitle.textContent = subtitle || '';
    if (backBtn) backBtn.style.display = showBack ? 'inline-flex' : 'none';
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ---------------- Routen der Bereiche ----------------

  function page(path, title, subtitle, init) {
    App.Router.register(path, function (params) {
      setHeader(title, subtitle, false);
      init(params);
    });
  }

  // Entdecken
  page('/screener', 'Entdecken', 'Aktien filtern & finden', function () { App.Screener.initView(); });
  /** Modul bei Bedarf nachladen (falls index.html es noch nicht einbindet) – sonst bliebe die Seite leer. */
  function withModule(name, src, fn) {
    if (App[name]) { fn(App[name]); return; }
    var c = document.getElementById('app-view-content');
    if (c) c.innerHTML = '<div class="view-container"><div class="state-box"><div class="spinner"></div><p>Lade…</p></div></div>';
    var sc = document.createElement('script');
    sc.src = src + '?v=' + Date.now();
    sc.onload = function () {
      if (App[name]) {
        fn(App[name]);
        if (name === 'Momentum' && App.Momentum.startAuto) App.Momentum.startAuto();
      } else if (c) c.innerHTML = '<div class="view-container"><div class="state-box"><p>' + src + ' wurde geladen, enthält aber nicht die erwartete Funktion. Bitte die Datei im Repo erneuern.</p></div></div>';
    };
    sc.onerror = function () {
      if (c) c.innerHTML = '<div class="view-container"><div class="state-box"><p>Die Datei <b>' + src + '</b> fehlt im Repo. Bitte aus dem Zip ins Repo kopieren.</p></div></div>';
    };
    document.body.appendChild(sc);
  }
  page('/rising', 'Markt', 'Ausbruch über die erste Kerze', function () { withModule('Momentum', 'js/momentum.js', function (M) { M.initRising(); }); });
  App.Router.register('/momentum', function () { App.Router.navigate('/rising'); });   // alte Links
  page('/top', 'Entdecken', 'Beste Treffer automatisch finden', function () { withModule('AutoPick', 'js/autopick.js', function (M) { M.initView(); }); });
  page('/ai', 'Entdecken', 'KI-Vorschläge', function () {
    if (App.AIInsights) App.AIInsights.initView();
  });
  page('/strategies', 'Entdecken', 'Fertige Strategien', function () { App.Strategies.initView(); });
  page('/backtest', 'Entdecken', 'Aktien filtern & finden', function () { location.replace('#/screener'); });   // Reiter entfernt, alte Links führen zum Filter
  page('/compare', 'Entdecken', 'Aktien im Vergleich', function () { App.Compare.initView(); });
  page('/compare/:ticker', 'Entdecken', 'Aktien im Vergleich', function (p) { App.Compare.initView({ ticker: p.ticker }); });

  // Markt
  page('/market', 'Markt', 'Sektoren, Heatmap & Trends', function () { App.Market.initView(); });
  page('/catalysts', 'Markt', 'Treiber & Termine', function () { App.Catalysts.initView(); });
  page('/status', 'Markt', 'Datenstatus', function () { App.Status.initView(); });
  page('/macro', 'Markt', 'Makro-Umfeld', function () {
    var c = document.getElementById('app-view-content');
    if (!c) return;
    if (!App.Macro) { c.innerHTML = '<div class="view-container"><div class="state-box"><p>Modul js/macro.js nicht geladen.</p></div></div>'; return; }
    c.innerHTML = '<div class="view-container">' + App.Macro.html() + '</div>';
    App.Macro.bind();
  });

  // Watchlist
  page('/watchlist', 'Watchlist', 'Favoriten, Alarme & Termine', function () { App.Watchlist.initView(); });
  page('/watchlist/:tab', 'Watchlist', 'Favoriten, Alarme & Termine', function (p) { App.Watchlist.initView(p); });

  // Depot
  page('/portfolio', 'Depot', 'Bestände & Performance', function () { App.Portfolio.initView(); });
  page('/dividends', 'Depot', 'Kalender & Yield on Cost', function () { App.Dividends.initView(); });
  page('/journal', 'Depot', 'Thesen & Notizen', function () { App.Journal.initView(); });

  // ---------------- Aktien-Detailansicht ----------------

  var OPEN_KEY = 'detail_cards_open_v1';

  /**
   * Bereiche und Karten. `bare` = ohne Klapp-Rahmen (Hauptinhalt des Bereichs),
   * `expert` = nur im Experten-Modus sichtbar.
   */
  /* ---------- Kernaussagen für zugeklappte Karten (aus den Aktiendaten, ohne die Karte zu rendern) ---------- */
  function fmtN(v, d) { return App.Format.number(v, d); }
  var SUM = {
    options: function (s) {
      var o = s.options && s.options.summary;
      if (!o || o.putCallRatio == null) return '';
      var p = o.putCallRatio;
      return 'Put/Call ' + fmtN(p, 2) + ' · ' + (p < 0.7 ? 'eher optimistisch' : p > 1 ? 'eher ängstlich' : 'ausgeglichen');
    },
    analyst: function (s) {
      var a = s.analysts || {}, t = a.targets || {}, px = (s.quote || {}).price;
      var b = (a.recommendations && a.recommendations.breakdown) || null, n = 0, buy = 0;
      if (b) { n = (b.strongBuy || 0) + (b.buy || 0) + (b.hold || 0) + (b.sell || 0) + (b.strongSell || 0); buy = (b.strongBuy || 0) + (b.buy || 0); }
      var parts = [];
      if (t.mean > 0 && px > 0) { var up = (t.mean / px - 1) * 100; parts.push('Ø-Kursziel ' + (up >= 0 ? '+' : '') + fmtN(up, 0) + ' %'); }
      if (n) parts.push(buy + ' von ' + n + ' raten zum Kauf');
      return parts.join(' · ');
    },
    insider: function (s) {
      var tr = ((s.insider || {}).trades) || [];
      if (!tr.length) return '';
      var cut = new Date(); cut.setDate(cut.getDate() - 180);
      var c = cut.toISOString().slice(0, 10), buys = 0, sells = 0;
      tr.forEach(function (t) { if (String(t.date || '').slice(0, 10) >= c) { if (t.type === 'Buy') buys++; else if (t.type === 'Sell') sells++; } });
      if (!buys && !sells) return 'Keine Insider-Geschäfte in 6 Monaten';
      return buys + (buys === 1 ? ' Kauf' : ' Käufe') + ', ' + sells + (sells === 1 ? ' Verkauf' : ' Verkäufe') + ' in 6 Monaten';
    },
    institutional: function (s) {
      var sm = (s.institutional || {}).summary || {};
      return sm.institutionalPercent != null ? fmtN(sm.institutionalPercent > 1 ? sm.institutionalPercent : sm.institutionalPercent * 100, 0) + ' % bei Institutionen' : '';
    },
    financials: function (s) {
      var r = s.ratios || {}, parts = [];
      if (r.revenueGrowth != null && isFinite(r.revenueGrowth)) parts.push('Umsatz ' + (r.revenueGrowth >= 0 ? '+' : '') + fmtN(Math.abs(r.revenueGrowth) < 5 ? r.revenueGrowth * 100 : r.revenueGrowth, 0) + ' %');
      if (r.profitMargins != null && isFinite(r.profitMargins)) parts.push('Nettomarge ' + fmtN(Math.abs(r.profitMargins) < 5 ? r.profitMargins * 100 : r.profitMargins, 0) + ' %');
      return parts.join(' · ');
    },
    risk: function (s) {
      var h = s.chartHistory || [], c = h.map(function (p) { return Number(p.close); }).filter(function (v) { return v > 0; }).slice(-253);
      if (c.length < 60) return '';
      var r = [], i, peak = c[0], dd = 0;
      for (i = 1; i < c.length; i++) r.push(Math.log(c[i] / c[i - 1]));
      var m = r.reduce(function (a, b) { return a + b; }, 0) / r.length;
      var v = Math.sqrt(r.reduce(function (a, b) { return a + (b - m) * (b - m); }, 0) / (r.length - 1) * 252) * 100;
      for (i = 0; i < c.length; i++) { if (c[i] > peak) peak = c[i]; dd = Math.min(dd, c[i] / peak - 1); }
      return 'Schwankung ' + fmtN(v, 0) + ' % p. a. (' + (v < 20 ? 'ruhig' : v < 35 ? 'mittel' : 'hoch') + ') · größter Rückgang 1 J ' + fmtN(dd * 100, 0) + ' %';
    },
    strategy: function (s) {
      var S = App.SavedStrategy, cfg = S && S.get(s.ticker || detail.ticker);
      return cfg ? 'Gespeichert: ' + S.label(cfg) : 'Noch keine Strategie gespeichert – beste automatisch finden';
    }
  };

  /**
   * Bereiche und Karten. `bare` = ohne Klapp-Rahmen (Hauptinhalt des Bereichs),
   * `expert` = nur in der Profi-Ansicht sichtbar. Gruppiert nach den Fragen, die man sich stellt.
   */
  var SECTIONS = [
    { id: 'ueberblick', label: 'Überblick', cards: [
      { id: 'overview', bare: true, render: function (el, s) { App.StockOverview.render(el, s); } },
      { id: 'score', title: 'Score im Detail', desc: 'Alle Kategorien mit Gewichtung, Begründung und Einzelwerten', render: renderScoreView }
    ] },
    { id: 'chart', label: 'Chart', cards: [
      { id: 'chart', bare: true, render: function (el, s) { App.StockChart.render(el, s); } },
      { id: 'options', title: 'Optionen', desc: 'Optionskette und Put/Call-Verhältnis', expert: true, summary: SUM.options, render: function (el, s) { App.StockOptions.render(el, s); } }
    ] },
    { id: 'fundamental', label: 'Bewertung', cards: [
      { id: 'financials', title: 'Finanzzahlen', desc: 'Umsatz, Gewinn, Margen und Cashflow', summary: SUM.financials, render: function (el, s) { App.StockFinancials.render(el, s); } },
      { id: 'fairvalue', title: 'Fairer Wert', desc: 'Was ist die Aktie wert? DCF und Vergleichszahlen', render: function (el, s) { App.StockFairValue.render(el, s); } },
      { id: 'analyst', title: 'Analysten', desc: 'Kursziele und Empfehlungen', summary: SUM.analyst, render: function (el, s) { App.StockAnalyst.render(el, s); } },
      { id: 'peers', title: 'Wettbewerber', desc: 'Kennzahlen im Branchenvergleich', render: function (el, s) { App.StockPeers.render(el, s); } }
    ] },
    { id: 'eigentuemer', label: 'Wer kauft?', cards: [
      { id: 'insider', title: 'Insider', desc: 'Käufe und Verkäufe des Managements', summary: SUM.insider, render: function (el, s) { App.StockInsider.render(el, s); } },
      { id: 'institutional', title: 'Institutionen', desc: 'Größte institutionelle Anleger', expert: true, summary: SUM.institutional, render: function (el, s) { App.StockInstitutional.render(el, s); } }
    ] },
    { id: 'risiko', label: 'Risiko', cards: [
      { id: 'rr', title: 'Chance/Risiko (Risk/Reward)', desc: 'Kursziel, Stop und Volumen auf einen Blick', render: function (el, s) { App.ChartAnalyse.mountRR(el, s); } },
      { id: 'risk', title: 'Risiko-Kennzahlen', desc: 'Schwankung, größter Rückgang, Beta', summary: SUM.risk, render: function (el, s) { App.StockRisk.render(el, s); } }
    ] },
    { id: 'strategie', label: 'Strategie', cards: [
      { id: 'strategy', title: 'Kaufen oder warten?', desc: 'Signal, beste Strategie finden und Backtest', summary: SUM.strategy, render: function (el, s) { App.StockStrategy.render(el, s); } },
      { id: 'live', title: 'Intraday-Signale', desc: 'Strategie mit heutigem Kursverlauf (für Profis)', render: function (el, s) { App.StockLive.render(el, s); } }
    ] }
  ];

  /** Alte Bereichs-Links weiterhin gültig */
  var SECTION_ALIAS = { riskreward: 'rr', overview: 'ueberblick', bewertung: 'fundamental' };

  function findSection(tab) {
    var sec = null, card = null;
    if (SECTION_ALIAS[tab]) tab = SECTION_ALIAS[tab];
    SECTIONS.forEach(function (s) {
      if (s.id === tab) sec = s;
      s.cards.forEach(function (c) { if (c.id === tab) { sec = s; card = c; } });
    });
    return { section: sec || SECTIONS[0], card: card };
  }

  function loadOpen() {
    try { return JSON.parse(localStorage.getItem(OPEN_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveOpen(map) {
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(map)); } catch (e) {}
  }

  var detail = { ticker: null, stock: null, sectionId: null };
  /** Gerade geöffnete Aktie (für Beispiele in den Begriffs-Erklärungen) */
  App.CurrentStock = function () {
    if ((window.location.hash || '').indexOf('#/stock/') !== 0 || !detail.stock) return null;
    var st = detail.stock;
    if (!st.ticker) st.ticker = detail.ticker;
    return st;
  };

  App.Router.register('/stock', function () {
    App.Router.navigate('/stock/' + App.Data.getLastTicker() + '/overview');
  });

  App.Router.register('/stock/:ticker', function (p) {
    App.Router.navigate('/stock/' + String(p.ticker).toUpperCase() + '/overview');
  });

  App.Router.register('/stock/:ticker/:tab', function (params) {
    var ticker = (params.ticker || App.Data.getLastTicker()).toUpperCase();
    var target = findSection(params.tab || 'overview');
    App.Data.setLastTicker(ticker);
    if (App.UI) App.UI.addRecent(ticker);
    setHeader(ticker, 'Detailanalyse', true);

    // Gleiche Aktie, nur anderer Bereich: Kopf bleibt stehen, nur Inhalt wechselt
    if (detail.ticker === ticker && detail.stock && document.getElementById('dt-section-area')) {
      setHeader(detail.title || ticker, detail.subtitle || 'Detailanalyse', true);
      showSection(target.section, target.card);
      return;
    }
    renderStockDetailShell(ticker, target.section, target.card);
  });

  function iconStar() {
    return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>';
  }

  function renderStockDetailShell(ticker, section, focusCard) {
    var container = document.getElementById('app-view-content');
    if (!container) return;
    container.innerHTML = '<div class="view-container"><div class="state-box"><div class="spinner"></div><p>Lade ' + esc(ticker) + '...</p></div></div>';
    detail = { ticker: ticker, stock: null, sectionId: null };

    App.Data.getStock(ticker)
      .then(function (stock) {
        if (detail.ticker !== ticker) return; // inzwischen andere Aktie gewählt
        detail.stock = stock;
        var profile = stock.profile || {};
        var quote = stock.quote || {};
        var isStarred = App.Data.isWatchlisted(ticker);
        var chgCls = App.Format.changeClass(quote.changePercent);
        var sign = (quote.changePercent || 0) >= 0 ? '+' : '';

        detail.title = shortName(profile.name) || ticker;
        detail.fullName = profile.name || ticker;
        detail.subtitle = ticker + (profile.sector ? ' · ' + profile.sector : '') + (profile.exchange ? ' · ' + profile.exchange : '');
        setHeader(detail.title, detail.subtitle, true);

        var html = '' +
          '<div class="view-container">' +
            '<div style="display:flex;justify-content:space-between;align-items:flex-end;gap:12px;margin-bottom:14px;">' +
              '<div style="min-width:0;">' +
                '<div style="display:flex;align-items:center;gap:6px;font-size:0.75rem;margin-bottom:2px;">' +
                  '<span class="ticker-badge">' + esc(ticker) + '</span>' +
                  '<span class="sector-label">' + esc(profile.sector || 'Markt') + '</span>' +
                '</div>' +
                '<div id="stock-header-price" style="font-size:1.6rem;font-weight:800;font-variant-numeric:tabular-nums;line-height:1.2;">' + App.Format.currency(quote.price, quote.currency) + '</div>' +
              '</div>' +
              '<div id="stock-header-change" class="badge-pill ' + chgCls + '" title="Veränderung heute">' + sign + App.Format.number(quote.changePercent, 2) + ' % <span class="pill-ref">heute</span></div>' +
            '</div>' +
            '<div id="dt-perf-ref" class="dt-perf-ref"></div>' +
            '<div class="dt-glance" id="dt-glance" aria-label="Auf einen Blick"></div>' +

            '<div class="dt-actions" data-more-host>' +
              '<button class="dt-action' + (isStarred ? ' active' : '') + '" id="dt-act-star" aria-pressed="' + isStarred + '">' + iconStar() + '<span>Watchlist</span></button>' +
              '<button class="dt-action" id="dt-act-alarm"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 8a6 6 0 1112 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10 21h4"/></svg><span>Alarm</span></button>' +
              '<button class="dt-action" id="dt-act-ai"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l1.8 4.6L18 9.5l-4.2 1.9L12 16l-1.8-4.6L6 9.5l4.2-1.9z"/><path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/></svg><span>KI</span></button>' +
              '<button class="dt-action" id="dt-act-depot"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg><span>Depot</span></button>' +
              '<button class="dt-action more-menu-btn" data-more-title="Weitere Aktionen" aria-label="Weitere Aktionen"><svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg><span>Mehr</span></button>' +
              '<button id="dt-act-compare" hidden data-more-label="Vergleichen" data-more-desc="Mit anderen Aktien Kennzahl für Kennzahl vergleichen"></button>' +
              '<button id="dt-act-note" hidden data-more-label="Notiz / These schreiben" data-more-desc="Warum kaufen, wo ist der Stop, wo das Ziel?"></button>' +
              '<button id="dt-act-share" hidden data-more-label="Link teilen" data-more-desc="Diese Aktie in der App als Link weitergeben"></button>' +
            '</div>' +

            '<div class="dt-sections" id="dt-sections"><div class="horizontal-scroll-row" role="tablist" aria-label="Bereiche der Analyse">' +
              SECTIONS.map(function (s) {
                return '<button class="chip-btn" role="tab" data-dt-section="' + s.id + '">' + esc(s.label) + '</button>';
              }).join('') +
            '</div></div>' +

            '<div id="dt-section-area"></div>' +
          '</div>';

        container.innerHTML = html;
        bindActions(ticker);
        renderGlance(ticker, stock);
        renderPerfRef(ticker);

        container.querySelectorAll('[data-dt-section]').forEach(function (btn) {
          btn.onclick = function () {
            App.Router.navigate('/stock/' + ticker + '/' + btn.getAttribute('data-dt-section'));
          };
        });

        // In setTimeout, damit Fehler beim Rendern nicht als "Aktie nicht gefunden" landen
        setTimeout(function () { showSection(section, focusCard); }, 0);
      })
      .catch(function (err) {
        console.error('Detailansicht ' + ticker + ':', err);
        container.innerHTML = '<div class="view-container"><div class="state-box">' +
          '<p style="color: var(--bearish); font-weight: 700;">Aktie nicht gefunden</p>' +
          '<p style="font-size: 0.85rem;">Keine Daten für "' + esc(ticker) + '" verfügbar.</p>' +
          '<button class="chip-btn active" style="margin-top: 10px;" id="dt-open-search">Andere Aktie suchen</button>' +
          '</div></div>';
        var b = document.getElementById('dt-open-search');
        if (b) b.onclick = function () { App.CommandPalette.open(); };
      });
  }

  /**
   * „Auf einen Blick“: Score, Signal der gespeicherten Strategie, Kursziel-Potenzial, Risiko.
   * Jeder Chip springt direkt zur passenden Karte.
   */
  function renderGlance(ticker, stock) {
    var box = document.getElementById('dt-glance');
    if (!box) return;
    var chips = { score: null, sig: null, target: null, risk: null };
    function chip(cls, text, go, title) {
      return '<button type="button" class="dt-chip ' + cls + '" data-glance="' + go + '"' + (title ? ' title="' + esc(title) + '"' : '') + '>' + esc(text) + '</button>';
    }
    function paint() {
      if (detail.ticker !== ticker) return;
      box.innerHTML = [chips.score, chips.sig, chips.target, chips.risk].filter(Boolean).join('');
      box.querySelectorAll('[data-glance]').forEach(function (b) {
        b.onclick = function () { App.Router.navigate('/stock/' + ticker + '/' + b.getAttribute('data-glance')); };
      });
    }
    // Kursziel
    var t = ((stock.analysts || {}).targets || {}).mean, px = (stock.quote || {}).price;
    if (t > 0 && px > 0) {
      var up = (t / px - 1) * 100;
      chips.target = chip(up >= 15 ? 'good' : up >= 0 ? '' : 'bad', 'Kursziel ' + (up >= 0 ? '+' : '') + App.Format.number(up, 0) + ' %', 'analyst', 'Abstand zum Ø-Kursziel der Analysten');
    }
    // Risiko
    var rs = SUM.risk(stock), m = /Schwankung (\d+)/.exec(rs || '');
    if (m) {
      var v = Number(m[1]);
      chips.risk = chip(v < 20 ? 'good' : v < 35 ? 'warn' : 'bad', 'Risiko ' + (v < 20 ? 'niedrig' : v < 35 ? 'mittel' : 'hoch'), 'risk', rs);
    }
    // Strategie
    var S = App.SavedStrategy;
    if (S && S.get(ticker)) {
      chips.sig = chip('muted', 'Strategie: …', 'strategy');
      S.signal(ticker).then(function (sg) {
        if (!sg || sg.error) { chips.sig = chip('muted', 'Strategie: keine Daten', 'strategy'); paint(); return; }
        var txt = { buy: 'Kaufen', sell: 'Verkaufen', hold: 'Halten', out: 'Abwarten' }[sg.action] || '–';
        var cls = sg.action === 'buy' || sg.action === 'hold' ? 'good' : sg.action === 'sell' ? 'bad' : 'muted';
        chips.sig = chip(cls, 'Strategie: ' + txt + (sg.provisional ? '*' : ''), 'strategy', S.label(sg.cfg));
        paint();
      }).catch(function () {});
    } else {
      chips.sig = chip('muted', 'Kaufen oder warten? Strategie finden', 'strategy');
    }
    // Score
    if (App.Score && App.Score.calculateTotalScoreAsync) {
      App.Score.calculateTotalScoreAsync(stock).then(function (sd) {
        if (!sd || sd.score100 == null) return;
        var sc = sd.score100;
        chips.score = chip(sc >= 65 ? 'good' : sc >= 45 ? 'warn' : 'bad', 'Score ' + sc + ' · ' + (sc >= 65 ? 'stark' : sc >= 45 ? 'gemischt' : 'schwach'), 'score');
        paint();
      }).catch(function () {});
    }
    paint();
  }

  /** Zahlen mit Bezug: Entwicklung der Aktie über 1 Monat und 1 Jahr im Vergleich zum S&P 500. */
  function renderPerfRef(ticker) {
    var box = document.getElementById('dt-perf-ref');
    if (!box || !App.Data.getUniverse) return;
    App.Data.getUniverse().then(function (u) {
      if (detail.ticker !== ticker || !document.body.contains(box)) return;
      var me = null, mk = null;
      (u || []).forEach(function (x) { if (x.ticker === ticker) me = x; if (x.ticker === 'SPY' || x.ticker === 'SXR8.DE') mk = mk && mk.ticker === 'SPY' ? mk : x; });
      if (!me) return;
      var pc = function (v) { return (v >= 0 ? '+' : '') + App.Format.number(v, 1) + ' %'; };
      var col = function (v) { return v >= 0 ? 'var(--bullish)' : 'var(--bearish)'; };
      var part = function (lbl, k) {
        var v = Number(me[k]);
        if (!isFinite(v) || me[k] == null) return '';
        var m = mk && mk[k] != null && isFinite(Number(mk[k])) ? Number(mk[k]) : null;
        return '<span><span class="perf-lbl">' + lbl + '</span> <b style="color:' + col(v) + ';">' + pc(v) + '</b>' +
          (m != null ? ' <span class="perf-cmp">(S&amp;P 500 ' + pc(m) + ')</span>' : '') + '</span>';
      };
      box.innerHTML = [part('1 Monat', 'perf1m'), part('1 Jahr', 'perf52w')].filter(Boolean).join('');
    }).catch(function () {});
  }

  /** Langes Drücken auf den Kurs: Alarm bei genau diesem Kurs anlegen. */
  function bindPriceAlarm(ticker) {
    var el = document.getElementById('stock-header-price');
    if (!el) return;
    el.title = 'Lange drücken: Alarm bei diesem Kurs';
    el.style.cursor = 'pointer';
    var tmr = null;
    var go = function () {
      var q = (detail.stock && detail.stock.quote) || {};
      App.Router.navigate('/watchlist/alerts');
      App.UI.prefill({ 'al-in-ticker': ticker, 'al-in-target': q.price ? String(Math.round(q.price * 100) / 100) : '' }, 'al-in-target');
    };
    el.addEventListener('pointerdown', function () { clearTimeout(tmr); tmr = setTimeout(function () { tmr = null; if (navigator.vibrate) navigator.vibrate(20); go(); }, 550); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (ev) { el.addEventListener(ev, function () { clearTimeout(tmr); }); });
    el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  }

  function bindActions(ticker) {
    bindPriceAlarm(ticker);
    var star = document.getElementById('dt-act-star');
    if (star) star.onclick = function () {
      var sync = function () {
        var on = App.Data.isWatchlisted(ticker);
        star.classList.toggle('active', on);
        star.setAttribute('aria-pressed', on);
      };
      if (App.Data.isWatchlisted(ticker)) {
        App.UI.withUndo(ticker + ' aus der Watchlist entfernt', function () { App.Data.toggleWatchlist(ticker); }, sync);
      } else {
        App.Data.toggleWatchlist(ticker); sync();
        App.UI.toast(ticker + ' zur Watchlist hinzugefügt');
      }
    };
    var alarm = document.getElementById('dt-act-alarm');
    if (alarm) alarm.onclick = function () {
      App.Router.navigate('/watchlist/alerts');
      App.UI.prefill({ 'al-in-ticker': ticker }, 'al-in-target');
    };
    var cmp = document.getElementById('dt-act-compare');
    if (cmp) cmp.onclick = function () { App.Router.navigate('/compare/' + ticker); };
    var note = document.getElementById('dt-act-note');
    if (note) note.onclick = function () {
      App.Router.navigate('/journal');
      App.UI.prefill({ 'jn-ticker': ticker }, 'jn-thesis');
    };
    var share = document.getElementById('dt-act-share');
    if (share) share.onclick = function () {
      var url = window.location.href.split('#')[0] + '#/stock/' + ticker + '/overview';
      if (navigator.share) { navigator.share({ title: ticker, url: url }).catch(function () {}); return; }
      try { navigator.clipboard.writeText(url); App.UI.toast('Link kopiert'); } catch (e) { App.UI.toast(url); }
    };
    var aiBtn = document.getElementById('dt-act-ai');
    if (aiBtn) aiBtn.onclick = function () { if (App.AIAsk) App.AIAsk.stock(ticker); };
    var depot = document.getElementById('dt-act-depot');
    if (depot) depot.onclick = function () {
      App.Router.navigate('/portfolio');
      App.UI.prefill({ 'pf-in-ticker': ticker }, 'pf-in-shares');
    };
  }

  function showSection(section, focusCard) {
    var area = document.getElementById('dt-section-area');
    if (!area || !detail.stock) return;
    var stock = detail.stock;
    var changed = detail.sectionId !== section.id;

    // Gleicher Bereich: nichts neu aufbauen (Eingaben/Ergebnisse bleiben erhalten),
    // höchstens die gewünschte Karte aufklappen
    if (!changed && area.childNodes.length) {
      if (!focusCard) return;
      var existing = document.getElementById('dt-card-' + focusCard.id);
      if (existing) {
        if (!existing.classList.contains('open')) existing.querySelector('.dt-card-head').click();
        setTimeout(function () { existing.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 80);
        return;
      }
    }
    detail.sectionId = section.id;
    if (App.PreMarket && App.PreMarket.stopAutoRefresh) App.PreMarket.stopAutoRefresh();

    document.querySelectorAll('[data-dt-section]').forEach(function (b) {
      var on = b.getAttribute('data-dt-section') === section.id;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on);
      if (on && b.scrollIntoView && changed) b.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    });

    var expert = App.UI ? App.UI.isExpert() : true;
    var openMap = loadOpen();
    var hasBare = section.cards.some(function (c) { return c.bare; });
    var firstAccordion = null;
    var hidden = 0;
    area.innerHTML = '';

    section.cards.forEach(function (card) {
      var forced = focusCard && focusCard.id === card.id;
      if (card.expert && !expert && !forced) { hidden++; return; }

      if (card.bare) {
        var bare = document.createElement('div');
        bare.id = 'dt-bare-' + card.id;
        area.appendChild(bare);
        safeRender(card, bare, stock);
        return;
      }

      if (!firstAccordion) firstAccordion = card.id;
      var isOpen = forced || (openMap[card.id] !== undefined ? openMap[card.id] : (!hasBare && firstAccordion === card.id));

      var wrap = document.createElement('div');
      wrap.className = 'dt-card' + (isOpen ? ' open' : '');
      wrap.id = 'dt-card-' + card.id;
      wrap.innerHTML =
        '<button class="dt-card-head" aria-expanded="' + isOpen + '">' +
          '<span><span class="dt-card-title">' + esc(card.title) + '</span><span class="dt-card-desc">' + esc(cardDesc(card, stock)) + '</span></span>' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9l6 6 6-6"/></svg>' +
        '</button>' +
        '<div class="dt-card-body"></div>';
      area.appendChild(wrap);
      var body = wrap.querySelector('.dt-card-body');
      var head = wrap.querySelector('.dt-card-head');

      if (isOpen) safeRender(card, body, stock);
      head.onclick = function () {
        var nowOpen = !wrap.classList.contains('open');
        wrap.classList.toggle('open', nowOpen);
        head.setAttribute('aria-expanded', nowOpen);
        var m = loadOpen(); m[card.id] = nowOpen; saveOpen(m);
        if (nowOpen && !body.getAttribute('data-rendered')) safeRender(card, body, stock);
      };
    });

    if (hidden > 0) {
      var more = document.createElement('button');
      more.className = 'dt-more-btn';
      more.textContent = hidden === 1 ? '1 weitere Analyse einblenden (Profi-Ansicht)' : hidden + ' weitere Analysen einblenden (Profi-Ansicht)';
      more.onclick = function () { App.UI.setExpert(true); };
      area.appendChild(more);
    }

    if (focusCard && !focusCard.bare) {
      setTimeout(function () {
        var el = document.getElementById('dt-card-' + focusCard.id);
        if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }, 120);
    } else if (changed) {
      var bar = document.getElementById('dt-sections');
      if (bar && bar.getBoundingClientRect().top < 60) {
        window.scrollTo({ top: Math.max(0, window.scrollY + bar.getBoundingClientRect().top - 56), behavior: 'auto' });
      }
    }
  }

  function cardDesc(card, stock) {
    if (!card.summary) return card.desc || '';
    try { return card.summary(stock) || card.desc || ''; } catch (e) { return card.desc || ''; }
  }

  function safeRender(card, el, stock) {
    el.setAttribute('data-rendered', '1');
    try {
      card.render(el, stock);
    } catch (e) {
      console.error('Karte ' + card.id + ':', e);
      el.innerHTML = '<div class="state-box"><p>Dieser Bereich konnte nicht geladen werden: ' + esc(e.message) + '</p></div>';
    }
  }

  // Experten-Modus umgeschaltet: aktuellen Bereich neu aufbauen
  window.addEventListener('app:expertchange', function () {
    if ((window.location.hash || '').indexOf('#/stock/') !== 0 || !detail.stock) return;
    var sec = SECTIONS.filter(function (s) { return s.id === detail.sectionId; })[0] || SECTIONS[0];
    detail.sectionId = null;
    showSection(sec, null);
  });

  function renderScoreView(container, stock) {
    container.innerHTML = '<div class="state-box"><div class="spinner"></div><p>Berechne Score...</p></div>';

    try {
      App.Score.calculateTotalScoreAsync(stock).then(function (scoreData) {
        var html =
          (scoreData.isAggregated ? '<div style="font-size: 0.75rem; color: var(--text-dim); margin-bottom: 12px; padding: 8px 12px; background: var(--bg-tertiary); border-radius: var(--radius-sm); border: 1px solid var(--border-subtle);"><b>Hinweis (ETF):</b> Score ist gewichteter Durchschnitt der Top-5-Holdings.</div>' : '') +
          '<div class="card" style="display: flex; align-items: center; justify-content: space-between; padding: 14px 18px;">' +
            '<div><div style="font-size: 0.72rem; color: var(--text-dim); text-transform: uppercase; font-weight: 600;">Gesamt-Score (0-100)</div>' +
              '<div style="font-size: 1.05rem; font-weight: 800; color: var(--text-main);">' + (scoreData.score100 >= 65 ? 'Starkes Profil' : scoreData.score100 >= 45 ? 'Gemischtes Profil' : 'Schwaches Profil') + '</div></div>' +
            '<div class="score-badge-large">' + scoreData.score100 + '</div></div>';

        scoreData.categories.forEach(function (cat) {
          html += '<div class="card">' +
            '<div class="card-header-dotted">' +
              '<div style="display:flex; flex-direction:column;">' +
                '<span class="card-title">' + cat.category + '</span>' +
                '<span style="font-size:0.65rem; color:var(--text-dim);">Gewichtung: ' + cat.weight + '</span>' +
              '</div>' +
              '<span style="font-weight: 800; font-size: 0.95rem; color: var(--accent-purple-light);">' + cat.score.toFixed(1) + ' / 5.0</span>' +
            '</div>' +
            App.Score.renderSegmentBarHtml(cat.score) +
            '<div style="margin-top: 12px; padding: 10px; background: var(--bg-tertiary); border-radius: var(--radius-sm); font-size: 0.78rem; color: var(--text-muted); line-height: 1.4;">' +
              '<strong style="color: var(--text-main);">Begründung:</strong> ' + cat.reason +
            '</div>' +
            '<div style="display: flex; flex-direction: column; gap: 6px; margin-top: 12px; font-size: 0.8rem;">';
          cat.metrics.forEach(function (m) {
            html += '<div style="display: flex; justify-content: space-between; align-items: center; padding: 4px 0; border-bottom: 1px solid var(--border-subtle);">' +
              '<span style="color: var(--text-dim);">' + m.name + '</span>' +
              '<strong style="font-variant-numeric: tabular-nums; color: var(--text-main);">' + m.value + '</strong></div>';
          });
          html += '</div></div>';
        });

        container.innerHTML = html;
      }).catch(function (err) {
        container.innerHTML = '<div class="state-box"><p>Score fehlgeschlagen: ' + esc((err && err.message) || 'Unbekannt') + '</p></div>';
      });
    } catch (e) {
      console.error('Score Init Error:', e);
      container.innerHTML = '<div class="state-box"><p>Score konnte nicht gestartet werden: ' + esc(e.message) + '</p></div>';
    }
  }

  // ---------------- Start ----------------

  window.addEventListener('DOMContentLoaded', function () {
    App.Theme.init();
    App.PWA.init();
    App.CommandPalette.init();

    var cmdkBtn = document.getElementById('btn-cmdk-open');
    if (cmdkBtn) cmdkBtn.onclick = function () { App.CommandPalette.open(); };
    var menuBtn = document.getElementById('btn-app-menu');
    if (menuBtn) menuBtn.onclick = function () { App.UI.openMenu(); };
    var inAppNavs = 0;
    if (backBtn) backBtn.onclick = function () {
      // Nur innerhalb der App zurück; beim Direkteinstieg zur Startseite
      if (inAppNavs > 0) window.history.back();
      else App.Router.navigate('/screener');
    };

    // Beim Verlassen der Detailansicht Zustand zurücksetzen
    window.addEventListener('hashchange', function () {
      inAppNavs++;
      if ((window.location.hash || '').indexOf('#/stock/') !== 0) detail = { ticker: null, stock: null, sectionId: null };
    });

    App.Router.init();

    if (App.UI.maybeOnboard) setTimeout(App.UI.maybeOnboard, 600);
    if (App.Momentum && App.Momentum.startAuto) App.Momentum.startAuto();   // Erste Kerze: Watchlist abgleichen, Erinnerung vor Börsenschluss
    if (App.Alerts) App.Alerts.startPolling();
    if (App.Transactions) App.Transactions.migrateOldPortfolio();
    if (App.Screener && App.Screener.checkScreenerAlerts) App.Screener.checkScreenerAlerts();
  });
})();
