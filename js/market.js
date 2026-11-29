/**
 * js/market.js
 * Marktübersicht (#/market):
 * - Heatmap der Sektoren (Fläche = Marktkapitalisierung, Farbe = kapitalgewichtete Performance)
 * - Drilldown in einen Sektor: Heatmap der Einzelwerte + Branchen-Ranking + Passende Sektor-ETFs
 * - Drilldown in eine Branche (NEU): Klick auf eine Branche zeigt nur die Aktien dieser Branche.
 * - Top-/Flop-Listen für den gewählten Zeitraum
 * - Reddit-Trends & Badges (NEU), inkl. "Mehr anzeigen"-Funktion
 * Datenquelle: data/universe.json (changePercent, perf1w, perf1m, perf3m, perfYtd, perf52w, marketCap).
 */

window.App = window.App || {};

window.App.Market = (function () {
  'use strict';

  var PERIODS = [
    { key: 'changePercent', label: '1T',  scale: 3 },
    { key: 'perf1w',        label: '1W',  scale: 5 },
    { key: 'perf1m',        label: '1M',  scale: 10 },
    { key: 'perf3m',        label: '3M',  scale: 15 },
    { key: 'perfYtd',       label: 'YTD', scale: 30 },
    { key: 'perf52w',       label: '1J',  scale: 40 }
  ];

  var LARGE_CAP_MIN = 10e9;   // 10 Mrd. €
  var MAX_STOCK_TILES = 40;
  
  // Mapping: Sektorname -> Ticker der passenden ETFs
  var SECTOR_ETFS = {
    'Technology': ['QDVE.DE', 'XDWT.DE', 'QQQ'],
    'Healthcare': ['WHEA.DE'],
    'Consumer Defensive': ['WSCA.DE'],
    'Financial Services': ['XDWF.DE'],
    'Real Estate': ['IUSP.DE'],
    'Energy': ['WNRG.DE', 'QDVF.DE', 'XDW0.DE'],
    'Communication Services': ['IU5C.DE', 'XWTS.DE']
  };
  // Hinweis für ETFs, die keine reinen Sektor-ETFs sind
  var ETF_NOTE = {
    'QQQ': 'Nasdaq-100 · tech-lastig, kein reiner Sektor-ETF'
  };

  var state = { period: 'perf1m', sector: null, industry: null, largeOnly: true };
  var universe = [];
  var redditData = {}; 
  // Reddit-Trends eingeklappt (nur Top 3) oder ausgeklappt (alle); Zustand wird gemerkt
  var REDDIT_SHORT = 3;
  var showAllReddit = false;
  try { showAllReddit = localStorage.getItem('app_reddit_expanded_v1') === '1'; } catch (_) {}
  var styleInjected = false;

  function injectStyles() {
    if (styleInjected) return;
    styleInjected = true;
    var css = '' +
      '.hm-wrap{position:relative;width:100%;border-radius:var(--radius-md);overflow:hidden;background:var(--bg-tertiary);}' +
      '.hm-tile{position:absolute;box-sizing:border-box;border:1.5px solid var(--bg-primary);border-radius:6px;' +
        'display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;' +
        'overflow:hidden;cursor:pointer;color:#fff;padding:2px;line-height:1.15;}' +
      '.hm-tile .hm-name{font-weight:700;max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.hm-tile .hm-val{font-weight:600;opacity:.92;font-variant-numeric:tabular-nums;}' +
      '.hm-legend{display:flex;align-items:center;gap:8px;font-size:.66rem;color:var(--text-dim);margin-top:8px;}' +
      '.hm-legend-bar{flex:1;height:6px;border-radius:3px;background:linear-gradient(90deg,rgba(239,68,68,.9),rgba(100,116,139,.3),rgba(16,185,129,.9));}' +
      '.mk-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 2px;' +
        'border-bottom:1px solid var(--border-subtle);cursor:pointer;}' +
      '.mk-row:last-child{border-bottom:0;}' +
      '.mk-left{display:flex;align-items:center;gap:8px;min-width:0;}' +
      '.mk-name{font-size:.8rem;font-weight:600;color:var(--text-main);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.mk-val{font-size:.82rem;font-weight:700;font-variant-numeric:tabular-nums;flex-shrink:0;}' +
      '.mk-val.up{color:var(--bullish);}.mk-val.down{color:var(--bearish);}.mk-val.na{color:var(--text-dim);}' +
      '.mk-track{position:relative;height:5px;background:var(--bg-tertiary);border-radius:3px;margin-top:6px;}' +
      '.mk-track::after{content:"";position:absolute;left:50%;top:-2px;bottom:-2px;width:1px;background:var(--border-color);}' +
      '.mk-bar{position:absolute;top:0;bottom:0;border-radius:3px;}' +
      '.mk-bar.up{left:50%;background:var(--bullish);}.mk-bar.down{right:50%;background:var(--bearish);}' +
      '.mk-stats{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;}' +
      '.mk-stat{background:var(--bg-tertiary);border-radius:var(--radius-sm);padding:10px 8px;text-align:center;}' +
      '.mk-stat-label{font-size:.62rem;color:var(--text-dim);text-transform:uppercase;font-weight:600;letter-spacing:.03em;}' +
      '.mk-stat-value{font-size:.98rem;font-weight:800;margin-top:4px;font-variant-numeric:tabular-nums;}' +
      '.etf-card{display:flex;justify-content:space-between;align-items:center;padding:12px;background:var(--bg-tertiary);border-radius:var(--radius-md);margin-bottom:8px;cursor:pointer;}';
    var el = document.createElement('style');
    el.setAttribute('data-market', '1');
    el.textContent = css;
    document.head.appendChild(el);
  }

  // ---------------------------------------------------------------------------
  // Helfer
  // ---------------------------------------------------------------------------
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function isNum(v) { return v !== null && v !== undefined && v !== '' && !isNaN(Number(v)); }

  function periodInfo() {
    return PERIODS.filter(function (p) { return p.key === state.period; })[0] || PERIODS[2];
  }

  function fmtPct(v, d) {
    if (!isNum(v)) return '—';
    var n = Number(v);
    return (n > 0 ? '+' : '') + window.App.Format.number(n, d === undefined ? 1 : d) + ' %';
  }

  function cls(v) { return !isNum(v) ? 'na' : (Number(v) >= 0 ? 'up' : 'down'); }

  function colorFor(v) {
    if (!isNum(v)) return 'rgba(100,116,139,0.28)';
    var scale = periodInfo().scale;
    var t = Math.min(1, Math.abs(Number(v)) / scale);
    var alpha = 0.28 + t * 0.62;
    return Number(v) >= 0
      ? 'rgba(16,185,129,' + alpha.toFixed(2) + ')'
      : 'rgba(239,68,68,' + alpha.toFixed(2) + ')';
  }

  function capWeightedAvg(list, key) {
    var sum = 0, wsum = 0;
    list.forEach(function (s) {
      var v = s[key], w = Number(s.marketCap);
      if (!isNum(v) || !isFinite(w) || w <= 0) return;
      var capped = Math.max(-100, Math.min(300, Number(v)));
      sum += capped * w; wsum += w;
    });
    return wsum > 0 ? sum / wsum : null;
  }

  function sumCap(list) {
    return list.reduce(function (a, s) { return a + (Number(s.marketCap) > 0 ? Number(s.marketCap) : 0); }, 0);
  }

  function groupBy(list, fn) {
    var g = {};
    list.forEach(function (s) {
      var k = fn(s);
      if (!k) return;
      (g[k] = g[k] || []).push(s);
    });
    return g;
  }

  // ---------------------------------------------------------------------------
  // Treemap
  // ---------------------------------------------------------------------------
  function worstRatio(row, side) {
    var s = 0, mx = 0, mn = Infinity;
    row.forEach(function (it) { s += it.area; if (it.area > mx) mx = it.area; if (it.area < mn) mn = it.area; });
    if (s === 0 || mn === 0) return Infinity;
    return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn));
  }

  function squarify(items, W, H) {
    var total = items.reduce(function (a, it) { return a + it.value; }, 0);
    if (!total) return [];
    var nodes = items.map(function (it) { return { it: it, area: (it.value / total) * W * H }; });
    var rects = [];
    var x = 0, y = 0, w = W, h = H;

    while (nodes.length) {
      var side = Math.min(w, h);
      var row = [nodes[0]];
      var i = 1;
      while (i < nodes.length && worstRatio(row.concat([nodes[i]]), side) <= worstRatio(row, side)) {
        row.push(nodes[i]); i++;
      }
      var rowArea = row.reduce(function (a, n) { return a + n.area; }, 0);
      if (w >= h) {
        var cw = rowArea / h, cy = y;
        row.forEach(function (n) {
          var ch = n.area / cw;
          rects.push({ item: n.it, x: x, y: cy, w: cw, h: ch });
          cy += ch;
        });
        x += cw; w -= cw;
      } else {
        var rh = rowArea / w, cx = x;
        row.forEach(function (n) {
          var cw2 = n.area / rh;
          rects.push({ item: n.it, x: cx, y: y, w: cw2, h: rh });
          cx += cw2;
        });
        y += rh; h -= rh;
      }
      nodes = nodes.slice(row.length);
    }
    return rects;
  }

  function treemapHtml(items, W, H, attr) {
    var rects = squarify(items, W, H);
    var html = '';
    rects.forEach(function (r) {
      var it = r.item;
      var minSide = Math.min(r.w, r.h);
      var nameSize = Math.max(8, Math.min(15, minSide / 4.2));
      var showName = r.w >= 34 && r.h >= 24;
      var showVal = r.w >= 40 && r.h >= 38;
      html += '<div class="hm-tile" ' + attr + '="' + esc(it.id) + '" style="left:' + r.x.toFixed(1) + 'px;top:' + r.y.toFixed(1) +
        'px;width:' + r.w.toFixed(1) + 'px;height:' + r.h.toFixed(1) + 'px;background:' + colorFor(it.perf) + ';">' +
        (showName ? '<div class="hm-name" style="font-size:' + nameSize.toFixed(1) + 'px;">' + esc(it.label) + '</div>' : '') +
        (showVal ? '<div class="hm-val" style="font-size:' + Math.max(8, nameSize - 1).toFixed(1) + 'px;">' + fmtPct(it.perf, 1) + '</div>' : '') +
        '</div>';
    });
    return html;
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------
  function initView() {
    var container = document.getElementById('app-view-content');
    if (!container) return;
    injectStyles();

    var headerFilterBtn = document.getElementById('btn-header-filter');
    if (headerFilterBtn) headerFilterBtn.style.display = 'none';

    container.innerHTML = '<div class="state-box"><div class="spinner"></div><p>Lade Marktdaten...</p></div>';

    // Universe und Reddit-Daten parallel laden
    Promise.all([
      window.App.Data.getUniverse(),
      window.App.News ? window.App.News.loadRedditIndex() : Promise.resolve({})
    ]).then(function (results) {
      universe = results[0] || [];
      redditData = results[1] || {};
      draw(container);
    });
  }

  function liveStatusText() {
    var L = window.App.Live;
    if (!L) return 'Modul js/live-prices.js nicht geladen.';
    var pr = L.getProgress();
    if (pr.running) {
      return 'Aktualisiere… ' + pr.done + ' / ' + pr.total + (pr.fail ? ' · ' + pr.fail + ' Fehler' : '');
    }
    var m = L.getMeta();
    if (!m) return 'Noch nicht aktualisiert – es gelten die Kurse aus den GitHub-Daten.';
    var d = new Date(m.ts);
    return 'Stand: ' + d.toLocaleDateString('de-DE') + ', ' +
      d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) + ' Uhr · ' +
      m.ok + ' von ' + m.total + ' Kursen aktualisiert' + (m.fail ? ' (' + m.fail + ' Fehler)' : '');
  }

  function liveCardHtml() {
    var L = window.App.Live;
    var running = L && L.getProgress().running;
    return '' +
      '<div class="card" id="mk-live-card">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">' +
          '<div style="min-width:0;">' +
            '<div class="card-title">Kurse</div>' +
            '<div id="mk-live-status" style="font-size:.72rem;color:var(--text-dim);margin-top:3px;line-height:1.4;">' + esc(liveStatusText()) + '</div>' +
          '</div>' +
          '<button class="chip-btn active" id="mk-refresh-all" style="flex-shrink:0;height:38px;">' +
            (running ? '✕ Abbrechen' : '🔄 Alle Kurse aktualisieren') + '</button>' +
        '</div>' +
        '<div id="mk-live-bar" style="height:4px;background:var(--bg-tertiary);border-radius:2px;margin-top:10px;overflow:hidden;' + (running ? '' : 'display:none;') + '">' +
          '<div id="mk-live-bar-fill" style="height:100%;width:0%;background:var(--accent-purple-light, #818cf8);transition:width .2s;"></div>' +
        '</div>' +
      '</div>';
  }

  function updateLiveUi(pr) {
    var st = document.getElementById('mk-live-status');
    var bar = document.getElementById('mk-live-bar');
    var fill = document.getElementById('mk-live-bar-fill');
    var btn = document.getElementById('mk-refresh-all');
    if (!st) return;   // Ansicht wurde verlassen
    st.textContent = liveStatusText();
    if (bar) bar.style.display = pr.running ? 'block' : 'none';
    if (fill) fill.style.width = (pr.total ? Math.round(pr.done / pr.total * 100) : 0) + '%';
    if (btn) btn.innerHTML = pr.running ? '✕ Abbrechen' : (btn.closest('.today-card') ? '⟳ Kurse neu laden' : '🔄 Alle Kurse aktualisieren');
  }

  /* ---------- Karte „Heute“: das Wichtigste auf einen Blick ---------- */
  function marketSentence(avg, breadth) {
    if (!isNum(avg) || breadth == null) return 'Noch keine Kursdaten';
    if (avg >= 0 && breadth >= 55) return 'Breiter Aufwärtstrend';
    if (avg < 0 && breadth >= 55) return 'Die meisten Aktien steigen, die großen Werte bremsen';
    if (avg >= 0 && breadth < 45) return 'Wenige große Werte tragen den Markt';
    if (avg < 0 && breadth < 45) return 'Breite Schwäche';
    return 'Gemischtes Bild';
  }

  function todayCardHtml(avg, breadth, p, scope) {
    var L = window.App.Live, running = L && L.getProgress().running;
    var recent = (window.App.UI && window.App.UI.getRecent) ? window.App.UI.getRecent().slice(0, 5) : [];
    var row = function (id, ico, txt, small, go) {
      return '<div class="today-row" id="' + id + '"' + (go ? ' data-today-go="' + esc(go) + '" role="button" tabindex="0"' : '') + '>' +
        '<span class="today-ico" aria-hidden="true">' + ico + '</span>' +
        '<span class="today-txt">' + txt + (small ? '<small>' + small + '</small>' : '') + '</span>' +
        (go ? '<span class="today-go" aria-hidden="true">›</span>' : '') + '</div>';
    };
    return '<div class="card today-card" id="mk-live-card">' +
      '<div class="card-header-dotted"><span class="card-title">' + (scope ? 'Heute in ' + esc(scope) : 'Heute') + '</span><span class="sector-label">' + (scope ? esc(p.label) : 'Das Wichtigste auf einen Blick') + '</span></div>' +
      row('td-market', '📊', '<b>' + esc(marketSentence(avg, breadth)) + '</b>',
        'Ø gewichtet ' + fmtPct(avg, 1) + ' · ' + (breadth == null ? '–' : window.App.Format.number(breadth, 0) + ' % der Aktien im Plus') + ' · ' + esc(p.label), null) +
      (scope ? '' : row('td-macro', '🌐', 'Makro-Lage wird geladen…', 'Zinsen, Inflation, Energie, Angst', '/macro') +
      row('td-watch', '⭐', 'Deine Watchlist', 'Signale und Alarme werden geprüft…', '/watchlist') +
      row('td-dates', '📅', 'Termine', 'Quartalszahlen deiner Watchlist', '/watchlist/earnings')) +
      (!scope && recent.length ? '<div class="today-row" style="cursor:default;"><span class="today-ico" aria-hidden="true">🕘</span><span class="today-txt" style="display:flex;flex-wrap:wrap;gap:6px;">' +
        recent.map(function (t) { return '<button class="dt-chip" data-today-stock="' + esc(t) + '">' + esc(t) + '</button>'; }).join('') + '</span></div>' : '') +
      '<div class="today-foot"><span id="mk-live-status">' + esc(liveStatusText()) + '</span>' +
        '<button class="chip-btn" id="mk-refresh-all" aria-label="Alle Kurse neu laden">' + (running ? '✕ Abbrechen' : '⟳ Kurse neu laden') + '</button></div>' +
      '<div id="mk-live-bar" style="height:4px;background:var(--bg-tertiary);border-radius:2px;margin-top:8px;overflow:hidden;' + (running ? '' : 'display:none;') + '">' +
        '<div id="mk-live-bar-fill" style="height:100%;width:0%;background:var(--accent-purple-light, #818cf8);transition:width .2s;"></div></div>' +
    '</div>';
  }

  function fillToday(container) {
    var card = container.querySelector('.today-card');
    if (!card || !card.querySelector('#td-watch')) {
      if (card) card.querySelectorAll('[data-today-go]').forEach(function (r) { r.onclick = function () { window.App.Router.navigate(r.getAttribute('data-today-go')); }; });
      return;
    }
    var set = function (id, txt, small) {
      var el = card.querySelector('#' + id + ' .today-txt');
      if (el) el.innerHTML = txt + (small ? '<small>' + small + '</small>' : '');
    };
    card.querySelectorAll('[data-today-go]').forEach(function (r) {
      r.onclick = function () { window.App.Router.navigate(r.getAttribute('data-today-go')); };
      r.onkeydown = function (e) { if (e.key === 'Enter') r.onclick(); };
    });
    card.querySelectorAll('[data-today-stock]').forEach(function (b) {
      b.onclick = function (e) { e.stopPropagation(); window.App.UI.openStock(b.getAttribute('data-today-stock'), 'overview'); };
    });
    // Makro
    if (window.App.Macro && window.App.Macro.tone) {
      window.App.Macro.tone().then(function (t) {
        if (!t) { set('td-macro', 'Makro-Lage', 'Noch keine Daten'); return; }
        set('td-macro', '<span class="ampel-dot" style="display:inline-block;margin-right:6px;background:' + ({ ok: 'var(--bullish)', warn: 'var(--tag-yellow)', bad: 'var(--bearish)' })[t.tone] + ';"></span><b>' + esc(t.text) + '</b>',
          (t.bad ? t.bad + ' kritisch' : '') + (t.bad && t.warn ? ', ' : '') + (t.warn ? t.warn + ' erhöht' : '') + (t.bad || t.warn ? ' · ' : '') + 'Zinsen, Inflation, Energie, Angst');
      }).catch(function () { set('td-macro', 'Makro-Lage', 'Gerade nicht erreichbar'); });
    }
    // Watchlist: Signale gespeicherter Strategien + ausgelöste Alarme
    var D = window.App.Data, wl = D.getWatchlist ? D.getWatchlist() : [];
    var al = (window.App.Alerts && window.App.Alerts.getAlerts) ? window.App.Alerts.getAlerts() : [];
    var weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
    var fired = al.filter(function (a) { return a.triggeredAt && a.triggeredAt >= weekAgo; }).length;
    var active = al.filter(function (a) { return !a.triggeredAt; }).length;
    var S = window.App.SavedStrategy;
    var withStrat = S ? wl.filter(function (t) { return S.get(t); }) : [];
    var alarmTxt = (fired ? fired + (fired === 1 ? ' Alarm ausgelöst' : ' Alarme ausgelöst') : (active ? active + (active === 1 ? ' Alarm aktiv' : ' Alarme aktiv') : 'keine Alarme'));
    if (!withStrat.length) {
      set('td-watch', '<b>' + wl.length + (wl.length === 1 ? ' Wert' : ' Werte') + ' in deiner Watchlist</b>', alarmTxt + ' · Tipp: In einer Aktie unter „Strategie“ ein Signal speichern');
    } else {
      Promise.all(withStrat.map(function (t) { return S.signal(t).catch(function () { return null; }); })).then(function (res) {
        var buy = [], sell = [];
        res.forEach(function (r, i) { if (!r || r.error) return; if (r.action === 'buy') buy.push(withStrat[i]); else if (r.action === 'sell') sell.push(withStrat[i]); });
        var parts = [];
        if (buy.length) parts.push(buy.length + (buy.length === 1 ? ' Kaufsignal' : ' Kaufsignale') + ' (' + buy.slice(0, 3).join(', ') + ')');
        if (sell.length) parts.push(sell.length + (sell.length === 1 ? ' Verkaufssignal' : ' Verkaufssignale') + ' (' + sell.slice(0, 3).join(', ') + ')');
        set('td-watch', '<b>' + (parts.length ? esc(parts.join(' · ')) : 'Keine neuen Signale') + '</b>', alarmTxt + ' · ' + withStrat.length + ' von ' + wl.length + ' Werten mit Strategie');
      });
    }
    // Termine: nächste Quartalszahlen der Watchlist (14 Tage)
    var today = new Date().toISOString().slice(0, 10), lim = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
    var ev = universe.filter(function (u) { return wl.indexOf(u.ticker) !== -1 && u.nextEarningsDate && String(u.nextEarningsDate).slice(0, 10) >= today && String(u.nextEarningsDate).slice(0, 10) <= lim; })
      .sort(function (a, b) { return String(a.nextEarningsDate) < String(b.nextEarningsDate) ? -1 : 1; });
    if (ev.length) {
      var d0 = new Date(String(ev[0].nextEarningsDate).slice(0, 10) + 'T00:00:00');
      set('td-dates', '<b>' + esc(ev[0].ticker) + ' meldet am ' + d0.toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' }) + '</b>',
        ev.length > 1 ? 'und ' + (ev.length - 1) + ' weitere in den nächsten 14 Tagen: ' + ev.slice(1, 4).map(function (e) { return e.ticker; }).join(', ') : 'Quartalszahlen in den nächsten 14 Tagen');
    } else {
      set('td-dates', 'Termine', 'Keine Quartalszahlen deiner Watchlist in den nächsten 14 Tagen');
    }
  }

  function bindLive(container) {
    var L = window.App.Live;
    var btn = container.querySelector('#mk-refresh-all');
    if (!L || !btn) return;

    var pr0 = L.getProgress();
    if (pr0.running) {
      L.onProgress(function (pr) { onLiveProgress(container, pr); });
      updateLiveUi(pr0);
    }

    btn.onclick = function () {
      if (L.getProgress().running) { L.cancel(); return; }
      var tickers = universe.map(function (s) { return s.ticker; });
      if (!tickers.length) return;
      L.onProgress(function (pr) { onLiveProgress(container, pr); });
      L.refreshAll(tickers, { concurrency: 6 });
    };
  }

  function onLiveProgress(container, pr) {
    updateLiveUi(pr);
    if (pr.running) return;
    window.App.Data.getUniverse().then(function (u) {
      universe = u || [];
      if (document.getElementById('mk-live-card')) draw(container);
    });
  }

  function barRow(label, sub, value, maxAbs, attr, id) {
    var width = isNum(value) ? Math.max(1, Math.round(Math.abs(Number(value)) / maxAbs * 50)) : 0;
    return '' +
      '<div class="mk-row" style="display:block;" ' + (attr ? attr + '="' + esc(id) + '"' : '') + '>' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">' +
          '<div class="mk-left"><span class="mk-name">' + label + '</span>' +
            (sub ? '<span style="font-size:.68rem;color:var(--text-dim);flex-shrink:0;">' + sub + '</span>' : '') + '</div>' +
          '<span class="mk-val ' + cls(value) + '">' + fmtPct(value, 2) + '</span>' +
        '</div>' +
        '<div class="mk-track">' +
          (isNum(value) ? '<div class="mk-bar ' + (Number(value) >= 0 ? 'up' : 'down') + '" style="width:' + width + '%;"></div>' : '') +
        '</div>' +
      '</div>';
  }

  function stockRow(s, key) {
    // Badge für Reddit-Aktivität
    var r = redditData[s.ticker];
    var redditBadge = '';
    if (r && r.mentions > 0) {
        var sentimentIcon = r.sentiment === 'Bullish' ? '🟢' : (r.sentiment === 'Bearish' ? '🔴' : '⚪');
        redditBadge = '<span style="font-size:.65rem;background:var(--bg-tertiary);padding:2px 6px;border-radius:4px;margin-left:6px;" title="Reddit Mentions: ' + r.mentions + (r.sentiment ? ' | Sentiment: ' + r.sentiment : '') + '">' + 
                      '🦍 ' + r.mentions + ' ' + sentimentIcon + '</span>';
    }

    return '' +
      '<div class="mk-row" data-mk-ticker="' + esc(s.ticker) + '">' +
        '<div class="mk-left"><span class="ticker-badge">' + esc(s.ticker) + '</span>' +
          redditBadge +
          '<span class="mk-name">' + esc(s.name || '') + '</span></div>' +
        '<span class="mk-val ' + cls(s[key]) + '">' + fmtPct(s[key], 2) + '</span>' +
      '</div>';
  }

  // Reddit-Trends Karte mit "Mehr anzeigen"-Button
  function redditTrendsCardHtml() {
    var allValidReddit = Object.keys(redditData)
        .map(function(t) { return Object.assign({ ticker: t }, redditData[t]); })
        .filter(function(r) { return r.mentions > 0; })
        .sort(function(a, b) { return b.mentions - a.mentions; });

    if (allValidReddit.length === 0) return '';

    // Eingeklappt nur die Top 3, ausgeklappt alle
    var displayList = showAllReddit ? allValidReddit : allValidReddit.slice(0, REDDIT_SHORT);

    var meta = (window.App.News && window.App.News.redditMeta) ? window.App.News.redditMeta() : {};
    var html = '<div class="card"><div class="card-header-dotted" style="align-items:center;gap:8px;"><span class="card-title">Reddit-Trends</span>' +
               '<span class="sector-label" style="flex:1;">ApeWisdom & WSB</span>' +
               (window.App.UI && window.App.UI.updateButton ? window.App.UI.updateButton('mk-reddit', meta.fetchedAt, 'Reddit-Trends aktualisieren') : '') +
               '</div>';

    displayList.forEach(function(r) {
        var isBull = r.sentiment === 'Bullish';
        var isBear = r.sentiment === 'Bearish';
        var sColor = isBull ? 'var(--bullish)' : (isBear ? 'var(--bearish)' : 'var(--text-dim)');
        var sText = r.sentiment ? (isBull ? 'Bullish' : (isBear ? 'Bearish' : 'Neutral')) : 'N/A';
        
        var scoreStr = (r.sentiment_score !== undefined && r.sentiment_score !== null) 
                       ? (r.sentiment_score > 0 ? '+' : '') + r.sentiment_score 
                       : '';

        var pctColor = r.change_pct > 0 ? 'var(--bullish)' : (r.change_pct < 0 ? 'var(--bearish)' : 'var(--text-dim)');
        var pctStr = (r.change_pct > 0 ? '+' : '') + r.change_pct + '%';
        
        // Suchlinks generieren
        var redditSearchUrl = 'https://www.reddit.com/search/?q=' + encodeURIComponent(r.ticker) + '&sort=new';
        var wsbSearchUrl = 'https://www.reddit.com/r/wallstreetbets/search/?q=' + encodeURIComponent(r.ticker) + '&restrict_sr=1&sort=new';

        html += '' +
          '<div class="mk-row" data-mk-ticker="' + esc(r.ticker) + '" data-mk-from="reddit" style="align-items: center; padding: 10px 2px; flex-wrap: wrap; gap: 8px;">' +
            '<div class="mk-left" style="flex-direction:column;align-items:flex-start;gap:4px; flex: 1;">' +
              '<div style="display:flex;align-items:center;gap:6px;">' +
                '<span class="ticker-badge">' + esc(r.ticker) + '</span>' +
                // Mentions klickbar machen (Link zur allgemeinen Suche)
                '<a href="' + redditSearchUrl + '" target="_blank" rel="noopener" style="font-size:.65rem;color:var(--text-dim);text-decoration:none;">' + 
                  r.mentions + ' Mentions · <span style="color:' + pctColor + '">' + pctStr + ' ↗</span></a>' +
              '</div>' +
              '<div style="font-size:.72rem;display:flex;gap:10px;flex-wrap:wrap;align-items:center;">' +
                '<span style="color:' + sColor + ';font-weight:600;">WSB-Sentiment: ' + sText + '</span>' +
                (scoreStr ? '<span style="color:var(--text-dim);">Score: ' + scoreStr + '</span>' : '') +
                // Kommentare klickbar machen (Link zum r/wallstreetbets)
                (r.wsb_comments ? '<a href="' + wsbSearchUrl + '" target="_blank" rel="noopener" style="color:var(--text-dim);text-decoration:none;">' + 
                  r.wsb_comments + ' Kommentare ↗</a>' : '') +
              '</div>' +
            '</div>' +
            '<div style="text-align:right; flex-shrink: 0;">' +
              '<div style="font-size:.8rem;font-weight:700;">Rang #' + (r.rank || '-') + '</div>' +
              '<div style="font-size:.65rem;color:var(--text-dim);">' + (r.upvotes || 0) + ' Upvotes</div>' +
            '</div>' +
          '</div>';
    });

    // Button zum Auf-/Zuklappen anzeigen, wenn es mehr als 8 Einträge gibt
    if (allValidReddit.length > REDDIT_SHORT) {
        html += '<div style="text-align:center; margin-top:12px; padding-top:12px; border-top:1px dashed var(--border-subtle);">' +
                  '<button class="chip-btn" id="mk-reddit-toggle" style="font-size:.72rem; padding:4px 14px;">' +
                  (showAllReddit ? '▲ Weniger anzeigen' : '▼ Alle ' + allValidReddit.length + ' anzeigen') +
                  '</button>' +
                '</div>';
    }

    html += '</div>';
    return html;
  }

  function draw(container, toTop) {
    var p = periodInfo();
    var key = p.key;
    
    var pool = state.industry
      ? universe.filter(function (s) { return s.industry === state.industry; })
      : (state.sector ? universe.filter(function (s) { return s.sector === state.sector; }) : universe);

    var valid = pool.filter(function (s) { return isNum(s[key]); });
    var up = valid.filter(function (s) { return Number(s[key]) > 0; }).length;
    var breadth = valid.length ? (up / valid.length) * 100 : null;
    var avg = capWeightedAvg(valid, key);
    var sorted = valid.map(function (s) { return Number(s[key]); }).sort(function (a, b) { return a - b; });
    var med = sorted.length ? (sorted.length % 2 ? sorted[(sorted.length - 1) / 2]
      : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2) : null;

    var viewTitle = state.industry ? state.industry : (state.sector ? state.sector : 'Gesamtmarkt');

    var html = '';

    html += todayCardHtml(avg, breadth, p, (state.sector || state.industry) ? viewTitle : null);
    // Makro hat jetzt eine eigene Unterseite (Markt › Makro)

    // Zeitraum
    html += '<div class="horizontal-scroll-row" style="margin-bottom:12px;">';
    PERIODS.forEach(function (pp) {
      html += '<button class="sub-tab-btn ' + (pp.key === key ? 'active' : '') + '" data-mk-period="' + pp.key + '">' + pp.label + '</button>';
    });
    html += '</div>';

    // Kennzahlen
    html += '<div class="card"><div class="card-header-dotted"><span class="card-title">' +
      esc(viewTitle) + ' · ' + p.label + '</span>' +
      '<span class="sector-label">' + valid.length + ' Aktien</span></div>' +
      '<div class="mk-stats">' +
        '<div class="mk-stat"><div class="mk-stat-label">Ø gewichtet</div><div class="mk-stat-value mk-val ' + cls(avg) + '">' + fmtPct(avg, 2) + '</div></div>' +
        '<div class="mk-stat"><div class="mk-stat-label">Median</div><div class="mk-stat-value mk-val ' + cls(med) + '">' + fmtPct(med, 2) + '</div></div>' +
        '<div class="mk-stat"><div class="mk-stat-label">Im Plus</div><div class="mk-stat-value">' +
          (breadth === null ? '—' : window.App.Format.number(breadth, 0) + ' %') + '</div></div>' +
      '</div></div>';

    // Reddit-Trends nur auf Gesamtmarkt-Ebene anzeigen
    if (!state.sector && !state.industry) {
        html += redditTrendsCardHtml();
    }

    // Heatmap
    var ratio = state.sector ? 1.05 : 0.95;
    var pendingMap = null;
    html += '<div class="card"><div class="card-header-dotted"><span class="card-title">' +
      (state.sector ? 'Heatmap ' + esc(viewTitle) : 'Sektor-Heatmap') + '</span>';
      
    if (state.industry) {
      html += '<button class="chip-btn" id="mk-back-industry" style="padding:3px 10px;font-size:.72rem;">← Zurück zu ' + esc(state.sector) + '</button>';
    } else if (state.sector) {
      html += '<button class="chip-btn" id="mk-back" style="padding:3px 10px;font-size:.72rem;">← Alle Sektoren</button>';
    } else {
      html += '<span class="sector-label">Fläche = Marktkap.</span>';
    }
    html += '</div>';

    if (!state.sector) {
      var groups = groupBy(universe, function (s) { return s.sector; });
      var items = Object.keys(groups).map(function (sec) {
        var g = groups[sec];
        return { id: sec, label: sec, value: Math.sqrt(sumCap(g)), perf: capWeightedAvg(g.filter(function (s) { return isNum(s[key]); }), key) };
      }).filter(function (it) { return it.value > 0; })
        .sort(function (a, b) { return b.value - a.value; });
      pendingMap = { items: items, attr: 'data-mk-sector' };
      html += '<div class="hm-wrap" id="mk-map"></div>';
    } else {
      var stocks = pool.filter(function (s) { return Number(s.marketCap) > 0; })
        .sort(function (a, b) { return Number(b.marketCap) - Number(a.marketCap); })
        .slice(0, MAX_STOCK_TILES);
      var sItems = stocks.map(function (s) {
        return { id: s.ticker, label: s.ticker, value: Math.sqrt(Number(s.marketCap)), perf: isNum(s[key]) ? Number(s[key]) : null };
      });
      pendingMap = { items: sItems, attr: 'data-mk-ticker' };
      html += '<div class="hm-wrap" id="mk-map"></div>';
      if (pool.length > MAX_STOCK_TILES) {
        html += '<div style="font-size:.68rem;color:var(--text-dim);margin-top:6px;">Die ' + MAX_STOCK_TILES + ' größten von ' + pool.length + ' Aktien.</div>';
      }
    }
    html += '<div class="hm-legend"><span>−' + p.scale + ' %</span><div class="hm-legend-bar"></div><span>+' + p.scale + ' %</span></div>';
    html += '<div style="font-size:.68rem;color:var(--text-dim);margin-top:6px;">Tipp: Kachel antippen, um ' +
      (state.sector ? 'die Aktie zu öffnen.' : 'in den Sektor zu wechseln.') + '</div></div>';

    if (state.sector && !state.industry && window.App.News) html += window.App.News.sectorCardHtml(state.sector);

    // Passende Sektor-ETFs anzeigen (nur auf Sektor-Ebene)
    if (state.sector && !state.industry && SECTOR_ETFS[state.sector]) {
      var matchingTickers = SECTOR_ETFS[state.sector];
      var etfList = universe.filter(function(s) { return matchingTickers.indexOf(s.ticker) !== -1; });
      
      if (etfList.length > 0) {
        html += '<div class="card"><div class="card-header-dotted"><span class="card-title">Passende ETFs (' + esc(state.sector) + ')</span></div>';
        etfList.forEach(function(etf) {
          html += '' +
            '<div class="etf-card" data-mk-ticker="' + esc(etf.ticker) + '">' +
              '<div>' +
                '<div style="font-weight:700;font-size:0.85rem;color:var(--text-main);">' + esc(etf.name) + '</div>' +
                '<div style="font-size:0.7rem;color:var(--text-dim);margin-top:2px;">Ticker: ' + esc(etf.ticker) + (ETF_NOTE[etf.ticker] ? ' · ' + esc(ETF_NOTE[etf.ticker]) : '') + '</div>' +
              '</div>' +
              '<div style="text-align:right;">' +
                '<div style="font-weight:700;font-variant-numeric:tabular-nums;font-size:0.85rem;">' + window.App.Format.currency(etf.price) + '</div>' +
                '<div class="badge-pill ' + window.App.Format.changeClass(etf[key]) + '" style="font-size:0.65rem;margin-top:4px;">' + fmtPct(etf[key], 2) + '</div>' +
              '</div>' +
            '</div>';
        });
        html += '</div>';
      }
    }

    // Ranking der Sektoren, Branchen oder Einzelaktien
    var rankGroups;
    if (state.industry) {
      rankGroups = groupBy(pool, function (s) { return s.ticker; });
    } else if (state.sector) {
      rankGroups = groupBy(pool, function (s) { return s.industry; });
    } else {
      rankGroups = groupBy(universe, function (s) { return s.sector; });
    }

    var rank = Object.keys(rankGroups).map(function (k) {
      var g = rankGroups[k].filter(function (s) { return isNum(s[key]); });
      return { name: k, n: rankGroups[k].length, perf: capWeightedAvg(g, key) };
    }).filter(function (r) { return r.perf !== null; })
      .sort(function (a, b) { return b.perf - a.perf; });

    if (rank.length > 1) {
      var maxAbs = 0.0001;
      rank.forEach(function (r) { maxAbs = Math.max(maxAbs, Math.abs(r.perf)); });
      var title = state.industry ? 'Aktien im Vergleich' : (state.sector ? 'Branchen im Vergleich' : 'Sektoren im Vergleich');
      html += '<div class="card"><div class="card-header-dotted"><span class="card-title">' + title + '</span></div>';
      
      var clickAttr = '';
      if (!state.sector) clickAttr = 'data-mk-sector'; 
      else if (!state.industry) clickAttr = 'data-mk-industry'; 
      
      rank.forEach(function (r) {
        if (state.industry) {
           html += stockRow(rankGroups[r.name][0], key); 
        } else {
           html += barRow(esc(r.name), r.n + ' Aktien', r.perf, maxAbs, clickAttr, r.name);
        }
      });
      html += '</div>';
    }

    // Top / Flop
    var movers = valid.filter(function (s) { return !state.largeOnly || Number(s.marketCap) >= LARGE_CAP_MIN; })
      .slice().sort(function (a, b) { return Number(b[key]) - Number(a[key]); });
    var top = movers.slice(0, 5);
    var flop = movers.slice(-5).reverse();

    html += '<div class="card"><div class="card-header-dotted"><span class="card-title">Top & Flop · ' + p.label + '</span>' +
      '<button class="chip-btn ' + (state.largeOnly ? 'active' : '') + '" id="mk-large" style="padding:3px 10px;font-size:.72rem;">' +
      'Nur &gt; 10 Mrd. €</button></div>';
    if (movers.length < 2) {
      html += '<div style="font-size:.8rem;color:var(--text-dim);">Keine Daten für diesen Zeitraum.</div>';
    } else {
      html += '<div style="font-size:.68rem;color:var(--text-dim);font-weight:700;text-transform:uppercase;margin:2px 0;">Gewinner</div>';
      top.forEach(function (s) { html += stockRow(s, key); });
      html += '<div style="font-size:.68rem;color:var(--text-dim);font-weight:700;text-transform:uppercase;margin:12px 0 2px;">Verlierer</div>';
      flop.forEach(function (s) { html += stockRow(s, key); });
    }
    html += '</div>';

    if (key !== 'changePercent' && valid.length === 0) {
      html += '<p style="font-size:.72rem;color:var(--text-dim);padding:0 4px;">Für diesen Zeitraum liegen noch keine Daten vor – sie erscheinen nach dem nächsten Daten-Update.</p>';
    }

    var keepY = toTop ? 0 : (window.pageYOffset || document.documentElement.scrollTop || 0);
    container.innerHTML = '<div class="view-container">' + html + '</div>';

    var holder = container.querySelector('#mk-map');
    if (holder && pendingMap) {
      var W = Math.floor(holder.getBoundingClientRect().width) || 300;
      var H = Math.round(W * ratio);
      holder.style.height = H + 'px';
      holder.innerHTML = treemapHtml(pendingMap.items, W, H, pendingMap.attr);
    }
    bind(container);
    // Karten einklappbar (außer Kurse, Gesamtmarkt-Kennzahlen und Heatmap)
    if (window.App.UI && window.App.UI.foldCards) {
      // Kernaussage im zugeklappten Kopf: das Ergebnis, nicht nur der Titel
      var redTop = Object.keys(redditData).map(function (t) { return Object.assign({ ticker: t }, redditData[t]); })
        .filter(function (r) { return r.mentions > 0; }).sort(function (a, b) { return b.mentions - a.mentions; })[0];
      var sumReddit = redTop ? 'Meistgenannt: ' + redTop.ticker + ' (' + redTop.mentions + ' Erwähnungen' + (redTop.sentiment ? ', ' + (redTop.sentiment === 'Bullish' ? 'optimistisch' : redTop.sentiment === 'Bearish' ? 'pessimistisch' : 'neutral') : '') + ')' : 'ApeWisdom & WSB';
      var sumRank = (typeof rank !== 'undefined' && rank && rank.length > 1)
        ? 'Vorn: ' + rank[0].name + ' ' + fmtPct(rank[0].perf, 1) + ' · Hinten: ' + rank[rank.length - 1].name + ' ' + fmtPct(rank[rank.length - 1].perf, 1)
        : '';
      var sumTop = (typeof top !== 'undefined' && top && top.length && flop && flop.length)
        ? 'Bester: ' + top[0].ticker + ' ' + fmtPct(top[0][key], 1) + ' · Schwächster: ' + flop[0].ticker + ' ' + fmtPct(flop[0][key], 1)
        : 'Größte Gewinner & Verlierer';
      var sumEtf = (typeof etfList !== 'undefined' && etfList && etfList.length) ? etfList.length + (etfList.length === 1 ? ' ETF' : ' ETFs') + ' · ' + etfList.map(function (e) { return e.ticker; }).join(', ') : 'ETFs zum Sektor';
      window.App.UI.foldCards(container, [
        { id: 'mk-reddit', title: 'Reddit-Trends', desc: 'ApeWisdom & WSB', summary: function () { return sumReddit; } },
        { id: 'mk-cmp-sector', title: 'Sektoren im Vergleich', desc: 'Performance je Sektor', summary: function () { return sumRank; } },
        { id: 'mk-cmp-industry', title: 'Branchen im Vergleich', desc: 'Performance je Branche', summary: function () { return sumRank; } },
        { id: 'mk-cmp-stock', title: 'Aktien im Vergleich', desc: 'Performance je Aktie', summary: function () { return sumRank; } },
        { id: 'mk-etfs', title: 'Passende ETFs', desc: 'ETFs zum Sektor', summary: function () { return sumEtf; } },
        { id: 'mk-topflop', title: 'Top & Flop', desc: 'Größte Gewinner & Verlierer', summary: function () { return sumTop; } }
      ]);
    }
    // Scrollposition behalten (neu zeichnen ließ die Seite sonst nach oben springen); Drill-down setzt danach selbst nach oben
    if (toTop) window.scrollTo(0, 0);
    else if (keepY > 0) { window.scrollTo(0, keepY); requestAnimationFrame(function () { window.scrollTo(0, keepY); }); }
  }

  function bind(container) {
    bindLive(container);
    try { fillToday(container); } catch (e) { console.error('Heute-Karte:', e); }
    container.querySelectorAll('[data-mk-period]').forEach(function (b) {
      b.onclick = function () { state.period = b.getAttribute('data-mk-period'); draw(container); };
    });
    container.querySelectorAll('[data-mk-sector]').forEach(function (b) {
      b.onclick = function () { 
        state.sector = b.getAttribute('data-mk-sector'); 
        state.industry = null; 
        draw(container, true); 
      };
    });
    
    container.querySelectorAll('[data-mk-industry]').forEach(function (b) {
      b.onclick = function () { 
        state.industry = b.getAttribute('data-mk-industry'); 
        draw(container, true); 
      };
    });

    container.querySelectorAll('[data-mk-ticker]').forEach(function (b) {
      b.onclick = function () {
        var t = b.getAttribute('data-mk-ticker');
        // Aus den Reddit-Trends: direkt die Reddit-Analyse der Aktie aufklappen
        window.App.UI.openStock(t, 'overview', b.getAttribute('data-mk-from') === 'reddit' ? 'ov.reddit' : null);
      };
    });

    var backInd = container.querySelector('#mk-back-industry');
    if (backInd) backInd.onclick = function () { state.industry = null; draw(container, true); };

    var back = container.querySelector('#mk-back');
    if (back) back.onclick = function () { state.sector = null; state.industry = null; draw(container, true); };
    
    var large = container.querySelector('#mk-large');
    if (large) large.onclick = function () { state.largeOnly = !state.largeOnly; draw(container); };

    // NEU: Toggle-Button für die Reddit-Trends
    var redditUpd = container.querySelector('[data-upd="mk-reddit"]');
    if (redditUpd) {
        redditUpd.onclick = function () {
            window.App.UI.setUpdating(redditUpd, true);
            window.App.News.loadRedditIndex(true).then(function (d) {
                redditData = d || {};
                draw(container);
            });
        };
    }

    var redditToggle = container.querySelector('#mk-reddit-toggle');
    if (redditToggle) {
        redditToggle.onclick = function () {
            showAllReddit = !showAllReddit;
            try { localStorage.setItem('app_reddit_expanded_v1', showAllReddit ? '1' : '0'); } catch (_) {}
            draw(container);
        };
    }
  }

  return { initView: initView };
})();