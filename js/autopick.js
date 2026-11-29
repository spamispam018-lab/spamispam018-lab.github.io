/**
 * js/autopick.js – „Top-Treffer“: automatische Suche nach den besten Aktien (Route #/top).
 *
 * Bewertet jede Aktie des gewählten Segments in 11 Bereichen und gewichtet sie nach einem Profil:
 *   Bewertung, Qualität, Wachstum, Trend, Einstieg (Timing), Analysten, Nachrichten (FinBERT),
 *   Reddit-Stimmung, Treiber (Politik/Termine), Dividende, Risiko.
 * Jede Kennzahl wird innerhalb des Segments in einen Rang 0–100 umgerechnet (Perzentil), dadurch sind
 * Einheiten egal und Ausreißer zählen nicht übermäßig. Fehlende Daten: Bereich fällt weg, die übrigen
 * werden neu gewichtet; bei wenig Datenabdeckung gibt es einen Abschlag.
 * Rückblick-Check: Nur der Kursteil lässt sich ehrlich zurückrechnen (die letzten ~65 Schlusskurse liegen vor).
 * Fundamentaldaten, Nachrichten und Treiber haben keine Historie. Keine Anlageberatung.
 */
window.App = window.App || {};

window.App.AutoPick = (function () {
  'use strict';

  var STATE_KEY = 'autopick_state_v1';
  var state = { profile: 'balanced', segment: 'all', noEtf: true, custom: null, showN: 20 };
  try { Object.assign(state, JSON.parse(localStorage.getItem(STATE_KEY) || '{}')); } catch (e) {}
  function saveState() { try { localStorage.setItem(STATE_KEY, JSON.stringify(state)); } catch (e) {} }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function F() { return window.App.Format; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function frac(v) { return isNum(v) ? (Math.abs(v) <= 2 ? v * 100 : v) : null; }   // 0,25 oder 25 -> 25 (%)

  /* ---------- Bereiche ---------- */
  var CATS = [
    { id: 'value', label: 'Bewertung', icon: '💎', desc: 'KGV, Forward-KGV, PEG (je niedriger, desto besser)' },
    { id: 'quality', label: 'Qualität', icon: '🏆', desc: 'Marge, Eigenkapitalrendite, niedrige Verschuldung' },
    { id: 'growth', label: 'Wachstum', icon: '🚀', desc: 'Umsatzwachstum, steigende Gewinne' },
    { id: 'trend', label: 'Trend', icon: '📈', desc: '3 Monate, 1 Jahr, EMA-Trend, Golden Cross, Nähe zum Hoch' },
    { id: 'timing', label: 'Einstieg', icon: '🎯', desc: 'RSI nicht überkauft, gutes Chance/Risiko, enger Stop' },
    { id: 'analysts', label: 'Analysten', icon: '👥', desc: 'Kursziel-Potenzial und Kaufempfehlungen' },
    { id: 'news', label: 'Nachrichten', icon: '📰', desc: 'Stimmung der Schlagzeilen (FinBERT)' },
    { id: 'reddit', label: 'Reddit', icon: '🦍', desc: 'Stimmung und Aufmerksamkeit bei Reddit' },
    { id: 'drivers', label: 'Treiber', icon: '⚡', desc: 'Rückenwind/Gegenwind aus Politik, Regulierung, Terminen' },
    { id: 'dividend', label: 'Dividende', icon: '💰', desc: 'Dividendenrendite bei tragbarer Ausschüttung' },
    { id: 'risk', label: 'Geringes Risiko', icon: '🛡️', desc: 'Niedrige Schwankung, kein „fallendes Messer“' }
  ];

  var PROFILES = {
    balanced: { label: 'Ausgewogen', desc: 'Alles zählt etwas – solide Allrounder', w: { value: 14, quality: 14, growth: 11, trend: 14, timing: 8, analysts: 12, news: 10, reddit: 3, drivers: 6, dividend: 2, risk: 6 } },
    value: { label: 'Günstig & solide', desc: 'Value: niedrige Bewertung, gute Qualität', w: { value: 30, quality: 20, growth: 4, trend: 6, timing: 10, analysts: 14, news: 8, reddit: 0, drivers: 3, dividend: 0, risk: 5 } },
    growth: { label: 'Wachstum', desc: 'Schnell wachsende Firmen mit Rückenwind', w: { value: 5, quality: 10, growth: 30, trend: 18, timing: 5, analysts: 13, news: 9, reddit: 2, drivers: 8, dividend: 0, risk: 0 } },
    momentum: { label: 'Momentum', desc: 'Starke Kurse, gute Nachrichten, Aufmerksamkeit', w: { value: 0, quality: 4, growth: 6, trend: 34, timing: 8, analysts: 9, news: 15, reddit: 9, drivers: 12, dividend: 0, risk: 3 } },
    dividend: { label: 'Dividende', desc: 'Verlässliche Ausschüttung, ruhige Kurse', w: { value: 14, quality: 20, growth: 3, trend: 5, timing: 5, analysts: 9, news: 8, reddit: 0, drivers: 3, dividend: 25, risk: 8 } },
    defensive: { label: 'Defensiv', desc: 'Wenig Schwankung, starke Bilanz', w: { value: 13, quality: 24, growth: 3, trend: 7, timing: 5, analysts: 9, news: 9, reddit: 0, drivers: 3, dividend: 7, risk: 20 } },
    custom: { label: 'Eigene Gewichtung', desc: 'Selbst festlegen, was dir wichtig ist', w: null }
  };
  function weights() {
    if (state.profile === 'custom') {
      var w = state.custom || PROFILES.balanced.w, o = {};
      CATS.forEach(function (c) { o[c.id] = Number(w[c.id]) || 0; });
      return o;
    }
    return (PROFILES[state.profile] || PROFILES.balanced).w;
  }

  /* ---------- Segmente ---------- */
  function region(u) {
    var t = String(u.ticker || '');
    if (/\.DE$/.test(t)) return 'de';
    if (/\.(PA|AS|SW|L|MI|MC|CO|BR|ST|HE|OL|VI|LS|IR)$/.test(t)) return 'eu';
    if (!/\./.test(t)) return 'us';
    return 'other';
  }
  function isEtf(u) { return u.sector === 'ETF' || (u.indices || []).indexOf('ETF') !== -1 || /ETF|UCITS|iShares|Xtrackers|SPDR|Invesco/i.test(u.name || ''); }
  function inIndex(u, name) { return (u.indices || []).indexOf(name) !== -1; }

  function segmentDefs(uni) {
    var sectors = {};
    uni.forEach(function (u) { if (u.sector && !isEtf(u)) sectors[u.sector] = (sectors[u.sector] || 0) + 1; });
    var hasIdx = uni.some(function (u) { return Array.isArray(u.indices); });
    var wl = window.App.Data.getWatchlist ? window.App.Data.getWatchlist() : [];
    var pos = window.App.Transactions ? Object.keys(window.App.Transactions.computePositions()) : [];
    var g = [
      { group: 'Alles', items: [{ id: 'all', label: 'Alle Aktien', test: function () { return true; } }] },
      { group: 'Meine Listen', items: [
        { id: 'watchlist', label: 'Meine Watchlist (' + wl.length + ')', test: function (u) { return wl.indexOf(u.ticker) !== -1; } },
        { id: 'depot', label: 'Mein Depot (' + pos.length + ')', test: function (u) { return pos.indexOf(u.ticker) !== -1; } }
      ] },
      { group: 'Region', items: [
        { id: 'r-de', label: 'Deutschland', test: function (u) { return region(u) === 'de'; } },
        { id: 'r-eu', label: 'Europa (ohne Deutschland)', test: function (u) { return region(u) === 'eu'; } },
        { id: 'r-us', label: 'USA', test: function (u) { return region(u) === 'us'; } }
      ] }
    ];
    if (hasIdx) g.push({ group: 'Index', items: [
      { id: 'i-dax', label: 'DAX', test: function (u) { return inIndex(u, 'DAX'); } },
      { id: 'i-mdax', label: 'MDAX', test: function (u) { return inIndex(u, 'MDAX'); } },
      { id: 'i-sp', label: 'S&P 500', test: function (u) { return inIndex(u, 'S&P 500'); } }
    ] });
    g.push({ group: 'Größe (Börsenwert)', items: [
      { id: 'c-large', label: 'Große Werte (über 10 Mrd. €)', test: function (u) { return u.marketCap >= 1e10; } },
      { id: 'c-mid', label: 'Mittlere Werte (2–10 Mrd. €)', test: function (u) { return u.marketCap >= 2e9 && u.marketCap < 1e10; } },
      { id: 'c-small', label: 'Kleine Werte (unter 2 Mrd. €)', test: function (u) { return u.marketCap > 0 && u.marketCap < 2e9; } }
    ] });
    g.push({ group: 'Sektor', items: Object.keys(sectors).sort().map(function (s) {
      return { id: 's-' + s, label: s + ' (' + sectors[s] + ')', test: function (u) { return u.sector === s; } };
    }) });
    g.push({ group: 'Fonds', items: [{ id: 'etf', label: 'Nur ETFs', etf: true, test: function (u) { return isEtf(u); } }] });
    return g;
  }
  function findSeg(defs, id) {
    for (var i = 0; i < defs.length; i++) for (var j = 0; j < defs[i].items.length; j++) if (defs[i].items[j].id === id) return defs[i].items[j];
    return defs[0].items[0];
  }

  /* ---------- Rohwerte je Bereich (Kennzahlen mit Richtung) ---------- */
  function vol(u) {
    var S = window.App.Screener;
    return S && S.annualVol ? S.annualVol(u) : null;
  }
  function daysTo(d) {
    if (!d) return null;
    var x = new Date(String(d).slice(0, 10) + 'T00:00:00');
    return isNaN(x) ? null : Math.round((x - Date.now()) / 86400000);
  }

  /** Liefert je Bereich eine Liste von [Wert, Richtung(+1 = hoch gut, -1 = niedrig gut)]; null = fehlt. */
  function metrics(u, ctx) {
    var m = {};
    var pe = u.pe > 0 ? u.pe : null, fpe = u.forwardPe > 0 ? u.forwardPe : null, peg = u.peg > 0 ? u.peg : null;
    m.value = [[pe, -1], [fpe, -1], [peg, -1]];
    m.quality = [[frac(u.profitMargins), 1], [frac(u.returnOnEquity), 1], [frac(u.roa), 1], [isNum(u.debtToEquity) ? u.debtToEquity : null, -1], [isNum(u.debtToEbitda) && u.debtToEbitda > 0 ? u.debtToEbitda : null, -1]];
    m.growth = [[frac(u.revGrowth), 1], [pe && fpe ? (pe / fpe - 1) * 100 : null, 1]];
    var crossBonus = u.cross === 'golden' && u.crossDaysAgo <= 60 ? 1 : u.cross === 'death' && u.crossDaysAgo <= 60 ? -1 : 0;
    m.trend = [[u.perf3m, 1], [u.perf52w, 1], [isNum(u.rangePos) ? u.rangePos : null, 1], [u.emaTrend === true ? 1 : u.emaTrend === false ? 0 : null, 1], [crossBonus || null, 1]];
    // RSI: Abstand zur „Komfortzone“ 45 – je näher, desto besser (weder überkauft noch Absturz)
    m.timing = [[isNum(u.rsi) ? -Math.abs(u.rsi - 45) : null, 1], [u.rrCrv > 0 ? u.rrCrv : null, 1], [u.rrStopPct > 0 ? u.rrStopPct : null, -1]];
    var ac = u.analystCount || 0;
    m.analysts = ac >= 3 ? [[u.upside, 1], [u.buyPct, 1]] : [[null, 1]];
    var n = ctx.news[u.ticker];
    m.news = n && n.n >= 2 && isNum(n.score) ? [[n.score * Math.min(1, n.n / 5), 1], [(n.pos - n.neg) / n.n, 1]] : [[null, 1]];
    var r = ctx.reddit[u.ticker];
    m.reddit = r && r.mentions > 0 ? [[r.sentiment === 'Bullish' ? 1 : r.sentiment === 'Bearish' ? -1 : 0, 1], [isNum(r.sentiment_score) ? r.sentiment_score : null, 1]] : [[null, 1]];
    var dr = ctx.drivers[u.ticker];
    m.drivers = dr ? [[dr.score, 1]] : [[null, 1]];
    var pay = frac(u.payoutRatio);
    m.dividend = u.dividendYield > 0 ? [[u.dividendYield, 1], [pay != null ? -Math.abs(pay - 50) : null, 1]] : [[0, 1]];
    var v = vol(u);
    m.risk = [[v, -1], [u.bottom === 'knife' ? -1 : u.bottom === 'base' ? 0.5 : 0, 1]];
    return m;
  }

  /** Perzentil-Rang (0–100) eines Werts innerhalb einer sortierten Liste */
  function pctRank(sorted, v) {
    if (!sorted.length) return null;
    if (sorted.length === 1) return 50;
    var lo = 0, hi = sorted.length;
    while (lo < hi) { var mid = (lo + hi) >> 1; if (sorted[mid] < v) lo = mid + 1; else hi = mid; }
    var lo2 = lo, hi2 = sorted.length;
    while (lo2 < hi2) { var m2 = (lo2 + hi2) >> 1; if (sorted[m2] <= v) lo2 = m2 + 1; else hi2 = m2; }
    return ((lo + lo2) / 2) / (sorted.length - 1 || 1) * 100;
  }

  function score(list, ctx) {
    var W = weights(), raw = list.map(function (u) { return { u: u, m: metrics(u, ctx) }; });
    // Spalten je Bereich und Kennzahl sammeln und sortieren
    var cols = {};
    raw.forEach(function (r) {
      CATS.forEach(function (c) {
        (r.m[c.id] || []).forEach(function (pair, i) {
          if (pair[0] == null || !isFinite(pair[0])) return;
          var k = c.id + i;
          (cols[k] = cols[k] || []).push(pair[0] * pair[1]);
        });
      });
    });
    Object.keys(cols).forEach(function (k) { cols[k].sort(function (a, b) { return a - b; }); });
    var wsum = 0;
    CATS.forEach(function (c) { wsum += W[c.id] || 0; });

    return raw.map(function (r) {
      var cat = {}, tot = 0, used = 0;
      CATS.forEach(function (c) {
        var vals = [];
        (r.m[c.id] || []).forEach(function (pair, i) {
          if (pair[0] == null || !isFinite(pair[0])) return;
          var col = cols[c.id + i];
          if (col && col.length >= 3) vals.push(pctRank(col, pair[0] * pair[1]));
        });
        cat[c.id] = vals.length ? vals.reduce(function (a, b) { return a + b; }, 0) / vals.length : null;
        if (cat[c.id] != null && W[c.id]) { tot += cat[c.id] * W[c.id]; used += W[c.id]; }
      });
      var coverage = wsum ? used / wsum : 0;
      var s = used ? tot / used : 0;
      if (coverage < 0.5) s *= 0.8 + 0.4 * coverage;                // wenig Daten: Abschlag
      return { u: r.u, score: Math.round(s), cat: cat, coverage: coverage };
    }).sort(function (a, b) { return b.score - a.score; });
  }

  /* ---------- Gründe & Warnungen ---------- */
  function reasons(row) {
    var W = weights();
    var arr = CATS.filter(function (c) { return row.cat[c.id] != null && (W[c.id] || 0) > 0; })
      .map(function (c) { return { c: c, v: row.cat[c.id], imp: (row.cat[c.id] - 50) * (W[c.id] || 0) }; });
    var pos = arr.filter(function (x) { return x.v >= 65; }).sort(function (a, b) { return b.imp - a.imp; }).slice(0, 3);
    var neg = arr.filter(function (x) { return x.v <= 30 && (W[x.c.id] || 0) >= 5; }).sort(function (a, b) { return a.imp - b.imp; }).slice(0, 2);
    return { pos: pos, neg: neg };
  }
  function warnings(row, ctx) {
    var u = row.u, w = [];
    var d = daysTo(u.nextEarningsDate);
    if (d != null && d >= 0 && d <= 7) w.push('Zahlen in ' + (d === 0 ? 'heute' : d === 1 ? '1 Tag' : d + ' Tagen'));
    if (u.bottom === 'knife') w.push('Fallendes Messer');
    if (isNum(u.rsi) && u.rsi >= 75) w.push('Überkauft (RSI ' + Math.round(u.rsi) + ')');
    var n = ctx.news[u.ticker];
    if (n && n.n >= 3 && n.neg / n.n >= 0.5 && isNum(n.score) && n.score < 0) w.push('Viele negative Nachrichten');
    var dr = ctx.drivers[u.ticker];
    if (dr && dr.score <= -1) w.push('Gegenwind (Treiber)');
    if (row.coverage < 0.6) w.push('Wenig Daten (' + Math.round(row.coverage * 100) + ' %)');
    return w;
  }

  /* ---------- Rückblick-Check (nur Kursteil) ---------- */
  /**
   * Mini-Walk-Forward auf den letzten ~65 Schlusskursen: Woche für Woche die Aktien nur nach dem Kursteil
   * (20-Tage-Momentum + RSI-Komfortzone) ordnen und die folgende Woche messen: Top 10 gegen Segment-Schnitt.
   */
  function rsiLast(c, end, n) {
    if (end < n + 1) return null;
    var g = 0, l = 0;
    for (var i = end - n + 1; i <= end; i++) { var d = c[i] - c[i - 1]; if (d > 0) g += d; else l -= d; }
    return l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  function backcheck(list) {
    var L = list.filter(function (u) { return Array.isArray(u.closes) && u.closes.length >= 45; });
    if (L.length < 15) return null;
    var len = Math.min.apply(null, L.map(function (u) { return u.closes.length; }));
    var weeks = [], hit = 0;
    for (var t = 25; t + 5 < len; t += 5) {
      var rows = L.map(function (u) {
        var c = u.closes.slice(u.closes.length - len);
        var mom = c[t] / c[t - 20] - 1, r = rsiLast(c, t, 14);
        return { s: mom * 100 - (r == null ? 0 : Math.abs(r - 55) / 3), fwd: c[t + 5] / c[t] - 1 };
      }).sort(function (a, b) { return b.s - a.s; });
      var top = rows.slice(0, 10), avg = function (a) { return a.reduce(function (x, y) { return x + y.fwd; }, 0) / a.length; };
      var wk = { top: avg(top) * 100, all: avg(rows) * 100 };
      if (wk.top > wk.all) hit++;
      weeks.push(wk);
    }
    if (!weeks.length) return null;
    var mt = weeks.reduce(function (a, w) { return a + w.top; }, 0) / weeks.length, ma = weeks.reduce(function (a, w) { return a + w.all; }, 0) / weeks.length;
    return { weeks: weeks.length, hit: hit, top: mt, all: ma };
  }

  /* ---------- Daten laden ---------- */
  function loadCtx(uni) {
    var N = window.App.News, C = window.App.Catalysts;
    return Promise.all([
      N && N.loadIndex ? N.loadIndex().catch(function () { return null; }) : null,
      N && N.loadRedditIndex ? N.loadRedditIndex().catch(function () { return null; }) : null,
      C && C.load ? C.load().catch(function () { return null; }) : null
    ]).then(function (r) {
      var drivers = {};
      if (r[2] && C.rankStocks) C.rankStocks(r[2], uni).forEach(function (a) { drivers[a.ticker] = a; });
      return { news: r[0] || {}, reddit: r[1] || {}, drivers: drivers };
    });
  }

  /* ---------- Ansicht ---------- */
  var lastRun = null;

  function initView() {
    var c = document.getElementById('app-view-content');
    if (!c) return;
    c.innerHTML = '<div class="view-container"><div class="state-box"><div class="spinner"></div><p>Lade Aktien, Nachrichten und Treiber…</p></div></div>';
    window.App.Data.getUniverse().then(function (uni) {
      uni = (uni || []).filter(function (u) { return u && u.ticker; });
      return loadCtx(uni).then(function (ctx) { render(c, uni, ctx); });
    }).catch(function (e) {
      c.innerHTML = '<div class="view-container"><div class="state-box"><p>Daten konnten nicht geladen werden: ' + esc(e && e.message) + '</p></div></div>';
    });
  }

  function render(c, uni, ctx) {
    var defs = segmentDefs(uni);
    var seg = findSeg(defs, state.segment);
    var expert = window.App.UI && window.App.UI.isExpert && window.App.UI.isExpert();
    var segOpts = defs.map(function (g) {
      return '<optgroup label="' + esc(g.group) + '">' + g.items.map(function (it) {
        return '<option value="' + esc(it.id) + '"' + (it.id === seg.id ? ' selected' : '') + '>' + esc(it.label) + '</option>';
      }).join('') + '</optgroup>';
    }).join('');
    var prof = Object.keys(PROFILES).map(function (k) {
      var p = PROFILES[k];
      return '<button type="button" class="ap-prof' + (state.profile === k ? ' on' : '') + '" data-ap-prof="' + k + '"><b>' + esc(p.label) + '</b><span>' + esc(p.desc) + '</span></button>';
    }).join('');
    var W = weights();
    var sliders = CATS.map(function (ct) {
      return '<div class="ap-w"><label for="ap-w-' + ct.id + '">' + ct.icon + ' ' + esc(ct.label) + '</label>' +
        '<input type="range" id="ap-w-' + ct.id + '" data-ap-w="' + ct.id + '" min="0" max="30" step="1" value="' + (W[ct.id] || 0) + '">' +
        '<span id="ap-wv-' + ct.id + '">' + (W[ct.id] || 0) + '</span></div>';
    }).join('');

    c.innerHTML = '<div class="view-container">' +
      '<div class="page-head"><div><h2 style="font-size:1.25rem;font-weight:700;margin-bottom:4px;">✨ Top-Treffer</h2>' +
        '<div style="font-size:.78rem;color:var(--text-dim);line-height:1.45;">Die App bewertet jede Aktie in 11 Bereichen – von Bewertung über Trend bis Nachrichten – und sortiert die besten nach oben.</div></div></div>' +
      '<div class="card">' +
        '<div style="font-size:.72rem;font-weight:800;color:var(--text-dim);text-transform:uppercase;margin-bottom:6px;">1 · Wo suchen?</div>' +
        '<select id="ap-seg" class="sort-select" aria-label="Wo suchen?" style="width:100%;height:42px;">' + segOpts + '</select>' +
        '<label class="ap-check"><input type="checkbox" id="ap-noetf"' + (state.noEtf ? ' checked' : '') + '> ETFs ausblenden</label>' +
        '<div style="font-size:.72rem;font-weight:800;color:var(--text-dim);text-transform:uppercase;margin:14px 0 6px;">2 · Was ist dir wichtig?</div>' +
        '<div class="ap-profs">' + prof + '</div>' +
        '<details class="ap-wbox"' + (state.profile === 'custom' || expert ? ' open' : '') + '><summary>Gewichte ' + (state.profile === 'custom' ? 'anpassen' : 'ansehen') + ' (11 Bereiche)</summary>' +
          '<div style="font-size:.72rem;color:var(--text-dim);margin:6px 0 8px;line-height:1.45;">Ein Regler verändern schaltet auf „Eigene Gewichtung“. 0 = Bereich zählt nicht.</div>' + sliders + '</details>' +
        '<button type="button" class="btn-primary" id="ap-run" style="margin-top:14px;">Beste Treffer finden</button>' +
      '</div>' +
      '<div id="ap-out"></div>' +
      '<div style="font-size:.66rem;color:var(--text-dim);line-height:1.5;margin:10px 2px 0;">So wird gerechnet: Jede Kennzahl wird innerhalb des gewählten Segments in einen Rang von 0 bis 100 umgerechnet (100 = beste Aktie im Segment), je Bereich gemittelt und nach dem Profil gewichtet. Fehlt ein Bereich, zählen die übrigen; bei weniger als der Hälfte der Daten gibt es einen Abschlag. Nachrichten = FinBERT-Stimmung der Schlagzeilen, Treiber = Politik/Regulierung/Termine. Keine Anlageberatung.</div>' +
    '</div>';

    var run = function () {
      var list = uni.filter(seg.test);
      if (state.noEtf && !seg.etf) list = list.filter(function (u) { return !isEtf(u); });
      var out = c.querySelector('#ap-out');
      if (list.length < 3) {
        out.innerHTML = '<div class="card"><div class="state-box"><p>In diesem Segment sind zu wenige Aktien (' + list.length + ') für einen Vergleich.</p>' +
          '<div class="empty-actions"><button class="chip-btn active empty-btn" id="ap-all">Alle Aktien durchsuchen</button></div></div></div>';
        var b = out.querySelector('#ap-all');
        if (b) b.onclick = function () { state.segment = 'all'; saveState(); render(c, uni, ctx); setTimeout(function () { var r = c.querySelector('#ap-run'); if (r) r.click(); }, 30); };
        return;
      }
      var rows = score(list, ctx);
      lastRun = { rows: rows, seg: seg, n: list.length };
      out.innerHTML = resultsHtml(rows, seg, list, ctx);
      bindResults(c, rows, uni, ctx);
      out.scrollIntoView({ block: 'start', behavior: 'smooth' });
    };

    c.querySelector('#ap-seg').onchange = function () { state.segment = this.value; seg = findSeg(defs, state.segment); saveState(); };
    c.querySelector('#ap-noetf').onchange = function () { state.noEtf = this.checked; saveState(); };
    c.querySelectorAll('[data-ap-prof]').forEach(function (b) {
      b.onclick = function () {
        state.profile = b.getAttribute('data-ap-prof');
        if (state.profile === 'custom' && !state.custom) state.custom = Object.assign({}, PROFILES.balanced.w);
        saveState(); render(c, uni, ctx);
      };
    });
    c.querySelectorAll('[data-ap-w]').forEach(function (r) {
      r.oninput = function () {
        if (state.profile !== 'custom') {
          state.custom = Object.assign({}, weights());
          state.profile = 'custom';
          c.querySelectorAll('[data-ap-prof]').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-ap-prof') === 'custom'); });
        }
        state.custom[r.getAttribute('data-ap-w')] = Number(r.value);
        c.querySelector('#ap-wv-' + r.getAttribute('data-ap-w')).textContent = r.value;
        saveState();
      };
    });
    c.querySelector('#ap-run').onclick = run;
    if (lastRun && lastRun.seg.id === seg.id) run();
  }

  function bar(v) {
    var col = v >= 65 ? 'var(--bullish)' : v >= 40 ? 'var(--tag-yellow)' : 'var(--bearish)';
    return '<div class="ap-bar"><div style="width:' + Math.max(3, Math.round(v)) + '%;background:' + col + ';"></div></div>';
  }

  function resultsHtml(rows, seg, list, ctx) {
    var n = Math.min(state.showN || 20, rows.length);
    var newsCov = list.filter(function (u) { return ctx.news[u.ticker] && ctx.news[u.ticker].n; }).length;
    var drCov = list.filter(function (u) { return ctx.drivers[u.ticker]; }).length;
    var bc = backcheck(list);
    var F_ = F();
    var h = '<div class="card">' +
      '<div class="card-header-dotted"><span class="card-title">Ergebnis · ' + esc(seg.label.replace(/ \(\d+\)$/, '')) + '</span><span class="sector-label">' + list.length + ' geprüft</span></div>' +
      '<div style="font-size:.72rem;color:var(--text-dim);line-height:1.5;margin-bottom:8px;">Profil <b>' + esc(PROFILES[state.profile].label) + '</b> · Nachrichten für ' + newsCov + ', Treiber für ' + drCov + ' von ' + list.length + ' Aktien vorhanden.</div>';
    rows.slice(0, n).forEach(function (r, i) {
      var u = r.u, rs = reasons(r), w = warnings(r, ctx);
      var starred = window.App.Data.isWatchlisted(u.ticker);
      h += '<div class="ap-row" data-ap-t="' + esc(u.ticker) + '">' +
        '<div class="ap-rank">' + (i + 1) + '</div>' +
        '<div class="ap-main">' +
          '<div class="ap-top"><span class="ticker-badge">' + esc(u.ticker) + '</span><span class="ap-name">' + esc(u.name || '') + '</span></div>' +
          '<div class="ap-why">' + (rs.pos.length ? rs.pos.map(function (x) { return '<span class="ap-tag good">' + x.c.icon + ' ' + esc(x.c.label) + ' ' + Math.round(x.v) + '</span>'; }).join('') : '<span class="ap-tag">ohne klare Stärke</span>') +
            rs.neg.map(function (x) { return '<span class="ap-tag bad">' + esc(x.c.label) + ' ' + Math.round(x.v) + '</span>'; }).join('') + '</div>' +
          (w.length ? '<div class="ap-warn">⚠ ' + esc(w.join(' · ')) + '</div>' : '') +
          '<details class="ap-detail"><summary>Alle 11 Bereiche</summary>' +
            CATS.map(function (c) {
              var v = r.cat[c.id];
              return '<div class="ap-cat"><span>' + c.icon + ' ' + esc(c.label) + '</span>' + (v == null ? '<span class="ap-na">keine Daten</span>' : bar(v) + '<b>' + Math.round(v) + '</b>') + '</div>';
            }).join('') +
            '<div class="ap-facts">' +
              [u.pe > 0 ? 'KGV ' + F_.number(u.pe, 1) : null, isNum(u.upside) ? 'Kursziel ' + (u.upside >= 0 ? '+' : '') + F_.number(u.upside, 0) + ' %' : null,
               isNum(u.perf52w) ? '1 Jahr ' + (u.perf52w >= 0 ? '+' : '') + F_.number(u.perf52w, 0) + ' %' : null, isNum(u.rsi) ? 'RSI ' + Math.round(u.rsi) : null,
               u.dividendYield > 0 ? 'Div. ' + F_.number(u.dividendYield, 1) + ' %' : null].filter(Boolean).join(' · ') +
            '</div></details>' +
        '</div>' +
        '<div class="ap-side"><div class="ap-score" style="color:' + (r.score >= 65 ? 'var(--bullish)' : r.score >= 45 ? 'var(--tag-yellow)' : 'var(--bearish)') + ';">' + r.score + '</div>' +
          '<button type="button" class="cmdk-q' + (starred ? ' on' : '') + '" data-ap-star="' + esc(u.ticker) + '" aria-label="Watchlist">' + (starred ? '★' : '☆') + '</button></div>' +
      '</div>';
    });
    if (rows.length > n) h += '<button type="button" class="chip-btn" id="ap-more" style="width:100%;justify-content:center;margin-top:10px;">Weitere ' + Math.min(20, rows.length - n) + ' anzeigen</button>';
    h += '<div class="ap-actions"><button type="button" class="chip-btn" id="ap-star5">★ Top 5 merken</button><button type="button" class="chip-btn" id="ap-scan">Kaufsignale der Top 10 prüfen</button></div>';
    h += '</div><div id="ap-scan-slot"></div>';

    // Rückblick-Check
    h += '<details class="card" style="padding:12px 14px;"><summary style="font-size:.82rem;font-weight:700;cursor:pointer;">Rückblick-Check (nur Kursteil)' +
      (bc ? ' · ' + bc.hit + ' von ' + bc.weeks + ' Wochen vorn' : '') + '</summary><div style="font-size:.76rem;color:var(--text-muted);line-height:1.55;margin-top:8px;">' +
      (bc ? 'Woche für Woche wurden die Aktien dieses Segments nur nach dem Kursteil (Momentum + RSI) geordnet und die Folgewoche gemessen. Die Top 10 lagen in <b>' + bc.hit + ' von ' + bc.weeks + '</b> Wochen vor dem Segment-Schnitt (Ø ' +
        (bc.top >= 0 ? '+' : '') + F_.number(bc.top, 2) + ' % gegenüber ' + (bc.all >= 0 ? '+' : '') + F_.number(bc.all, 2) + ' % je Woche).' : 'Für dieses Segment liegen zu wenige Kurse vor.') +
      '<br><br>Wichtig: Bewertung, Qualität, Analysten, Nachrichten und Treiber haben in der App keine Historie und lassen sich deshalb nicht ehrlich zurückrechnen. Der Check sagt nur, ob der Kursteil zuletzt geholfen hat – wenige Wochen sind wenig aussagekräftig. Für einzelne Aktien prüfst du Kauf-Zeitpunkte am besten unter „Strategie“.</div></details>';
    return h;
  }

  function bindResults(c, rows, uni, ctx) {
    c.querySelectorAll('[data-ap-t]').forEach(function (el) {
      el.onclick = function (e) {
        if (e.target.closest('[data-ap-star], details')) return;
        window.App.UI.openStock(el.getAttribute('data-ap-t'), 'overview');
      };
    });
    c.querySelectorAll('[data-ap-star]').forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        var t = b.getAttribute('data-ap-star'), on = window.App.Data.toggleWatchlist(t);
        b.classList.toggle('on', on); b.textContent = on ? '★' : '☆';
        window.App.UI.toast(on ? t + ' zur Watchlist hinzugefügt' : t + ' aus der Watchlist entfernt');
      };
    });
    var more = c.querySelector('#ap-more');
    if (more) more.onclick = function () { state.showN = (state.showN || 20) + 20; saveState(); var out = c.querySelector('#ap-out'); out.innerHTML = resultsHtml(rows, lastRun.seg, rows.map(function (r) { return r.u; }), ctx); bindResults(c, rows, uni, ctx); };
    var s5 = c.querySelector('#ap-star5');
    if (s5) s5.onclick = function () {
      var top = rows.slice(0, 5).map(function (r) { return r.u.ticker; });
      window.App.UI.withUndo('Top 5 gemerkt: ' + top.join(', '), function () {
        top.forEach(function (t) { if (!window.App.Data.isWatchlisted(t)) window.App.Data.toggleWatchlist(t); });
      }, function () {
        c.querySelectorAll('[data-ap-star]').forEach(function (b) { var on = window.App.Data.isWatchlisted(b.getAttribute('data-ap-star')); b.classList.toggle('on', on); b.textContent = on ? '★' : '☆'; });
      });
    };
    var sc = c.querySelector('#ap-scan');
    if (sc) sc.onclick = function () {
      var top = rows.slice(0, 10).map(function (r) { return r.u.ticker; });
      var SS = window.App.StrategyScanner;
      var slot = c.querySelector('#ap-scan-slot');
      if (SS && SS.scanTickers && slot) { SS.scanTickers(slot, top); return; }
      window.App.UI.toast('Öffne die Aktien einzeln unter „Strategie“, um Kaufsignale zu prüfen');
    };
  }

  /** Für den Screener: Einstiegskarte */
  function entryCardHtml() {
    return '<button class="scr-start-hint ap-entry" id="screener-autopick" type="button"><span>✨ <b>Beste Treffer automatisch finden</b> – alle Kennzahlen inkl. Nachrichten, für jedes Marktsegment</span><span aria-hidden="true">›</span></button>';
  }

  return { initView: initView, entryCardHtml: entryCardHtml, _score: score, _backcheck: backcheck, PROFILES: PROFILES, CATS: CATS };
})();
