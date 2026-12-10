/**
 * js/momentum.js – Markt › „Letzte 5 Min.“ (Route #/rising).
 *
 * Die App lädt (auf Wunsch alle 5 Minuten, solange sie offen ist) alle Kurse genauso wie der Knopf
 * „Kurse neu laden“ im Markt – jede Aktie einzeln über den Kurs-Proxy, Preise in Euro – und holt dabei
 * die 5-Minuten-Kurse von heute. Gezeigt werden genau die Aktien, die bei der jüngsten Prüfung
 * nach unseren Regeln gestiegen sind:
 *   - schneller Anstieg: in ~15 Min. mindestens der Mindestanstieg (oder in ~30 Min. das 1,5-Fache)
 *   - steigender Tageskanal: Trendlinie der 5-Minuten-Kurse seit Börsenstart zeigt nach oben,
 *     Kurs auf oder über ihr; deutlich darüber = „Ausbruch“
 *   - Tag im Plus; höchstens 5 Meldungen je Aktie und Tag
 * Keine Anlageberatung.
 */
window.App = window.App || {};

window.App.Momentum = (function () {
  'use strict';

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pct(v) { return (v >= 0 ? '+' : '') + window.App.Format.number(v, 1) + ' %'; }
  function time(iso) { var d = new Date(iso); return isNaN(d) ? '' : d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); }

  var AUTO_KEY = 'mom_auto_v1', LDAY_KEY = 'mom_local_day_v1', CFG_KEY = 'mom_cfg_cache_v1';
  var INTERVAL = 5 * 60 * 1000;
  var SCAN_KEY = 'mom_last_scan_v1';
  var auto = { lastRun: 0, running: false, lastScan: null, tick: null };
  try { auto.lastScan = JSON.parse(localStorage.getItem(SCAN_KEY) || 'null'); } catch (e) {}

  function autoOn() { try { return localStorage.getItem(AUTO_KEY) === '1'; } catch (e) { return false; } }
  function setAuto(on) { try { localStorage.setItem(AUTO_KEY, on ? '1' : '0'); } catch (e) {} }
  function localCfg() {
    var d = { minRise: 1, maxPerDay: 5, gapMin: 30, notifyDown: true, usPre: true, fMarket: 'mark', fVol: 'mark', fTrend: 'mark', hourMin: 5, hourPush: true, patIntra: true, patDaily: true, fRS: 'mark', fEarn: 'mark', minQ: 0, minMl: 0 };
    try { return Object.assign(d, JSON.parse(localStorage.getItem(CFG_KEY) || '{}')); } catch (e) { return d; }
  }
  function saveCfg(c) { try { localStorage.setItem(CFG_KEY, JSON.stringify({ minRise: c.minRise, maxPerDay: c.maxPerDay, gapMin: c.gapMin, notifyDown: c.notifyDown !== false, usPre: c.usPre !== false, fMarket: c.fMarket, fVol: c.fVol, fTrend: c.fTrend, hourMin: c.hourMin, hourPush: c.hourPush !== false, patIntra: c.patIntra !== false, patDaily: c.patDaily !== false, fRS: c.fRS, fEarn: c.fEarn, minQ: c.minQ || 0, minMl: c.minMl || 0 })); } catch (e) {} }

  function tzParts(tz, d) {
    d = d || new Date();
    var f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short', hour12: false });
    var o = {};
    f.formatToParts(d).forEach(function (p) { o[p.type] = p.value; });
    var hh = Number(o.hour) % 24, mm = Number(o.minute), sec = Number(o.second) || 0;
    o.dayStart = Math.floor(d.getTime() / 1000) - (hh * 3600 + mm * 60 + sec);
    return { date: o.year + '-' + o.month + '-' + o.day, hm: hh * 60 + mm, wd: o.weekday, dayStart: o.dayStart };
  }
  function region(t) {
    if (!/\./.test(t)) return 'us';
    if (/\.(DE|F|PA|AS|SW|L|MI|MC|CO|BR|ST|HE|OL|VI|LS|IR)$/.test(t)) return 'eu';
    return 'other';
  }
  function marketsOpen() {
    var be = tzParts('Europe/Berlin'), ny = tzParts('America/New_York');
    var wk = function (p) { return p.wd !== 'Sat' && p.wd !== 'Sun'; };
    return { eu: wk(be) && be.hm >= 9 * 60 + 15 && be.hm <= 17 * 60 + 35, us: wk(ny) && ny.hm >= 9 * 60 + 45 && ny.hm <= 16 * 60,
      usPre: wk(ny) && ny.hm >= 4 * 60 + 15 && ny.hm < 9 * 60 + 30, day: be.date, nyDay: ny.date,
      euStart: be.dayStart, usStart: ny.dayStart, beHm: be.hm, nyHm: ny.hm, euWk: wk(be), usWk: wk(ny) };
  }

  /** Gleiche Regel wie im Worker, für 5-Minuten-Kurse */
  /* ---------- KI-Modell (nachts trainiert: scripts/train_signal_model.py -> data/signal_model.json) ---------- */
  var ml = { m: null, at: 0, loading: null };
  function loadModel() {
    if (ml.m && Date.now() - ml.at < 3600000) return Promise.resolve(ml.m);
    if (ml.loading) return ml.loading;
    ml.loading = fetch('data/signal_model.json?t=' + Math.floor(Date.now() / 3600000)).then(function (r) { return r.ok ? r.json() : null; })
      .then(function (m) { ml.m = m; ml.at = Date.now(); ml.loading = null; return m; })
      .catch(function () { ml.loading = null; return ml.m; });
    return ml.loading;
  }
  /** Merkmale wie features_at() im Python-Skript (ohne Volumen/VWAP, die kennt nur der Worker) */
  function mlFeatures(t, s, mk, idxD) {
    if (!s || !s.c || !s.prev) return null;
    var start = region(t) === 'us' ? mk.usStart : mk.euStart, pts = [], i, lastTs = 0;
    for (i = s.ts.length - 1; i >= 0; i--) if (s.ts[i]) { lastTs = s.ts[i]; break; }
    if (lastTs < start) start = 0;
    for (i = 0; i < s.c.length; i++) if (s.c[i] > 0 && s.ts[i] >= start) pts.push(s.c[i]);
    var j = pts.length - 1;
    if (j < 6) return null;
    var p = pts[j], n = j + 1, sx = 0, sy = 0, sxy = 0, sxx = 0;
    for (i = 0; i < n; i++) { sx += i; sy += pts[i]; sxy += i * pts[i]; sxx += i * i; }
    var den = n * sxx - sx * sx, b = den ? (n * sxy - sx * sy) / den : 0, a = (sy - b * sx) / n, line = a + b * (n - 1), ss = 0;
    for (i = 0; i < n; i++) { var rr = pts[i] - (a + b * i); ss += rr * rr; }
    var sd = Math.sqrt(ss / n), lo = Math.min.apply(null, pts), hi = Math.max.apply(null, pts), day = (p / s.prev - 1) * 100;
    return { r15: (p / pts[j - 3] - 1) * 100, r30: (p / pts[j - 6] - 1) * 100, r60: (p / pts[Math.max(0, j - 12)] - 1) * 100, day: day,
      gap: (pts[0] / s.prev - 1) * 100, z: sd > 0 ? (p - line) / sd : 0, slope: b / p * 100 * 12, tfrac: Math.min(1.5, j * 5 / 390),
      rpos: hi > lo ? (p - lo) / (hi - lo) : 1, lrvol: null, vwapd: null, idx: idxD == null ? null : idxD, rs: idxD == null ? null : day - idxD,
      tr: null, trs: null, us: region(t) === 'us' ? 1 : 0 };
  }
  function mlScore(m, f) {
    if (!m || !m.coef || !f) return null;
    var z = m.intercept;
    m.features.forEach(function (k, i) { var v = f[k], x = v == null || !isFinite(v) ? 0 : (v - m.mean[i]) / (m.std[i] || 1); z += m.coef[i] * x; });
    return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
  }

  /** Bewegung heute: Kurs, Tag, letzte Stunde (12 × 5 Min.), letzte 15 Min. – für alle Aktien */
  function moveOf(t, s, mk) {
    if (!s || !s.c || !s.prev) return null;
    var start = region(t) === 'us' ? mk.usStart : mk.euStart, pts = [], i, lastTs = 0;
    for (i = s.ts.length - 1; i >= 0; i--) if (s.ts[i]) { lastTs = s.ts[i]; break; }
    if (lastTs < start) start = 0;
    for (i = 0; i < s.c.length; i++) if (s.c[i] > 0 && s.ts[i] >= start) pts.push(s.c[i]);
    var n = pts.length;
    if (n < 4) return null;
    var p = pts[n - 1];
    return { px: p, day: (p / s.prev - 1) * 100, r60: (p / pts[Math.max(0, n - 13)] - 1) * 100, r15: (p / pts[n - 4] - 1) * 100 };
  }

  function signalOf(t, s, cfg, mk) {
    if (!s || !s.c || !s.prev) return null;
    // Nur Kurse von heute (Tagesbeginn der jeweiligen Börse); außerhalb der Handelszeit: letzter Handelstag
    var start = region(t) === 'us' ? mk.usStart : mk.euStart;
    var pts = [], i;
    var lastTs = 0;
    for (i = s.ts.length - 1; i >= 0; i--) if (s.ts[i]) { lastTs = s.ts[i]; break; }
    if (lastTs < start) start = 0;      // range=1d liefert nur die letzte Sitzung: ist sie von gestern, alle Kurse nehmen
    for (i = 0; i < s.c.length; i++) {
      var v = s.c[i];
      if (v != null && v > 0 && s.ts[i] >= start) pts.push(v);
    }
    if (pts.length < 7) return null;
    var n = pts.length, p = pts[n - 1];
    var r15 = (p / pts[n - 4] - 1) * 100, r30 = (p / pts[n - 7] - 1) * 100, dayChg = (p / s.prev - 1) * 100;
    var sx = 0, sy = 0, sxy = 0, sxx = 0;
    for (i = 0; i < n; i++) { sx += i; sy += pts[i]; sxy += i * pts[i]; sxx += i * i; }
    var den = n * sxx - sx * sx;
    if (!den) return null;
    var slope = (n * sxy - sx * sy) / den, icpt = (sy - slope * sx) / n, line = icpt + slope * (n - 1), ss = 0;
    for (i = 0; i < n; i++) { var e = pts[i] - (icpt + slope * i); ss += e * e; }
    var sd = Math.sqrt(ss / Math.max(1, n - 2)), slopeH = slope / (sy / n) * 100 * 12;
    var up = (r15 >= cfg.minRise || r30 >= cfg.minRise * 1.5) && slope > 0 && p >= line && dayChg > 0;
    // Spiegelbild für fallende Kurse: schneller Rückgang, fallender Tageskanal, Kurs auf/unter der Linie, Tag im Minus
    var down = (r15 <= -cfg.minRise || r30 <= -cfg.minRise * 1.5) && slope < 0 && p <= line && dayChg < 0;
    if (!up && !down) return null;
    if (up) {
      var bo = p > line + 1.5 * sd;
      var stop = Math.min.apply(null, pts.slice(Math.max(0, n - 7), n - 1)) * 0.998;   // knapp unter dem 30-Min.-Tief
      return { dir: 'up', t: t, px: p, stop: stop, stopPct: (stop / p - 1) * 100, r15: r15, r30: r30, day: dayChg, slopeH: slopeH, kind: bo ? 'Ausbruch über den Tageskanal' : 'Im steigenden Tageskanal',
        score: Math.max(r15, r30 / 1.5) + slopeH + (bo ? 0.5 : 0) };
    }
    var bd = p < line - 1.5 * sd;
    return { dir: 'down', t: t, px: p, r15: r15, r30: r30, day: dayChg, slopeH: slopeH, kind: bd ? 'Durchbruch unter den Tageskanal' : 'Im fallenden Tageskanal',
      score: Math.max(-r15, -r30 / 1.5) - slopeH + (bd ? 0.5 : 0) };
  }

  function localDay(day) {
    var d = null;
    try { d = JSON.parse(localStorage.getItem(LDAY_KEY) || 'null'); } catch (e) {}
    return d && d.day === day ? d : { day: day, counts: {}, log: [] };
  }

  /** Ein Durchlauf: alle Kurse wie „Kurse neu laden“ holen und Aufwärts-Aktien melden. */
  function runLocal(manual) {
    var L = window.App.Live;
    if (!L || auto.running || L.getProgress().running) return Promise.resolve(null);
    var mk = marketsOpen();
    if (!manual && !mk.eu && !mk.us) return Promise.resolve(null);
    auto.running = true; auto.lastRun = Date.now();
    var cfg = localCfg(), series = {};
    return window.App.Data.getUniverse().then(function (uni) {
      var names = {}, etf = {}, edOf = {};
      (uni || []).forEach(function (u) { names[u.ticker] = u.name; etf[u.ticker] = u.sector === 'ETF'; if (u.nextEarningsDate) edOf[u.ticker] = u.nextEarningsDate; });
      var tickers = (uni || []).map(function (u) { return u.ticker; }).filter(Boolean);
      var idx = {};
      var ixP = cfg.fMarket === 'off' ? Promise.resolve() : Promise.all(['^GDAXI', '^GSPC'].map(function (sym) {
        return fetch(PROXY + '/?ticker=' + encodeURIComponent(sym) + '&interval=5m&range=1d&t=' + Date.now()).then(function (r) { return r.json(); }).then(function (d) {
          var m = d.chart.result[0].meta, pc = m.chartPreviousClose || m.previousClose;
          if (m.regularMarketPrice > 0 && pc > 0) idx[sym] = (m.regularMarketPrice / pc - 1) * 100;
        }).catch(function () {});
      }));
      return Promise.all([ixP, loadModel()]).then(function () { return L.refreshAll(tickers, { concurrency: 6, intraday: true, onSeries: function (t, s) { series[t] = s; } }); }).then(function (pr) {
        var found = [], moves = {};
        Object.keys(series).forEach(function (t) {
          if (etf[t]) return;
          var rg = region(t);
          if ((mk.eu || mk.us || mk.usPre) && !((rg === 'eu' && mk.eu) || (rg === 'us' && mk.us))) return;   // Kurse von gestern nicht zeigen
          var mv = moveOf(t, series[t], mk);
          if (mv) { mv.t = t; mv.n = names[t] || t; moves[t] = mv; }
          var sg = signalOf(t, series[t], cfg, mk);
          if (sg) {
            sg.n = names[t] || t;
            var ic = idx[rg === 'us' ? '^GSPC' : '^GDAXI'];
            var upS = sg.dir === 'up';
            if (ic != null) {
              sg.idx = Math.round(ic * 100) / 100;
              if (cfg.fMarket !== 'off') sg.mkt = upS ? ic > 0 : ic < 0;
              if (cfg.fRS !== 'off') { sg.rs = Math.round((sg.day - ic) * 100) / 100; sg.rsOk = upS ? sg.rs > 0 : sg.rs < 0; }
            }
            if (cfg.fEarn !== 'off' && edOf[t]) {
              var dd = rg === 'us' ? mk.nyDay : mk.day, nx = new Date(dd + 'T12:00:00Z');
              do { nx.setUTCDate(nx.getUTCDate() + 1); } while (nx.getUTCDay() === 0 || nx.getUTCDay() === 6);
              sg.earn = edOf[t] === dd ? 'heute' : edOf[t] === nx.toISOString().slice(0, 10) ? 'morgen' : null;
              sg.eOk = !sg.earn;
            }
            if (upS && ml.m) { var pr = mlScore(ml.m, mlFeatures(t, series[t], mk, ic)); if (pr != null) sg.ml = Math.round(pr * 100); }
            var ks = [sg.mkt, sg.rsOk, sg.eOk].filter(function (v) { return v === true || v === false; });
            sg.q = ks.filter(function (v) { return v; }).length; sg.qMax = ks.length;
            found.push(sg);
          }
        });
        found.sort(function (a, b) { return b.score - a.score; });
        var day = localDay(mk.day), fresh = [];
        found.forEach(function (sg) {
          var r = region(sg.t);
          if (!((r === 'eu' && mk.eu) || (r === 'us' && mk.us))) return;     // Börse zu: nur anzeigen
          if (sg.dir === 'down' && !cfg.notifyDown) return;                   // fallende nur anzeigen, wenn nicht gewünscht
          if (cfg.fMarket === 'filter' && sg.mkt === false) return;            // gegen den Gesamtmarkt: keine Meldung
          if (cfg.fRS === 'filter' && sg.rsOk === false) return;
          if (cfg.fEarn === 'filter' && sg.eOk === false) return;
          if (cfg.minQ > 0 && sg.qMax && sg.q < Math.min(cfg.minQ, sg.qMax)) return;
          if (cfg.minMl > 0 && ml.m && ml.m.usable && sg.dir === 'up' && sg.ml != null && sg.ml < cfg.minMl) return;
          var key = sg.dir === 'down' ? 'v:' + sg.t : sg.t;                  // getrennte Zähler für steigend/fallend
          var c = day.counts[key] || { n: 0, ts: 0, px: 0 };
          var newExtreme = sg.dir === 'down' ? sg.px <= c.px * 0.995 : sg.px >= c.px * 1.005;
          if (c.n >= cfg.maxPerDay || (c.ts && Date.now() - c.ts < cfg.gapMin * 60000) || (c.px && !newExtreme)) return;
          day.counts[key] = { n: c.n + 1, ts: Date.now(), px: sg.px };
          sg.nr = c.n + 1; sg.at = new Date().toISOString();
          fresh.push(sg);
        });
        // Starke Bewegung in der letzten Stunde + „Heute im Blick“ (bleibt den ganzen Tag stehen)
        var hMin = cfg.hourMin || 5, hour = [], hourDown = [], hourFresh = [];
        Object.keys(moves).forEach(function (t) {
          var m = moves[t];
          if (m.r60 >= hMin && m.day > 0) hour.push(m);
          else if (m.r60 <= -hMin && m.day < 0) hourDown.push(m);
        });
        hour.sort(function (a, b) { return b.r60 - a.r60; }); hourDown.sort(function (a, b) { return a.r60 - b.r60; });
        day.seen = day.seen || {};
        var addSeen = function (x, why, dir) {
          var z = day.seen[x.t];
          if (z) { z.hits = (z.hits || 1) + 1; if (z.why.indexOf(why) === -1) z.why += ',' + why; return; }
          day.seen[x.t] = { t: x.t, n: x.n || names[x.t] || x.t, at: new Date().toISOString(), px: x.px, why: why, dir: dir, hits: 1 };
        };
        var live = mk.eu || mk.us;
        if (live) {
          fresh.forEach(function (sg) { addSeen(sg, '5m', sg.dir); });
          hour.concat(hourDown).forEach(function (x) {
            var key = 'h:' + (x.r60 < 0 ? 'v:' : '') + x.t;
            if (day.counts[key]) return;
            day.counts[key] = { n: 1, ts: Date.now(), px: x.px };
            addSeen(x, '1h', x.r60 < 0 ? 'down' : 'up');
            if (cfg.hourPush !== false && (x.r60 > 0 || cfg.notifyDown)) hourFresh.push(x);
          });
        }
        var track = {};
        Object.keys(day.seen).concat(positions().map(function (p) { return p.t; })).forEach(function (t) {
          var m = moves[t]; if (m) track[t] = { px: m.px, day: m.day, r60: m.r60 };
        });
        day.log = fresh.concat(day.log).slice(0, 150);
        try { localStorage.setItem(LDAY_KEY, JSON.stringify(day)); } catch (e) {}
        auto.lastScan = { at: new Date().toISOString(), scanned: Object.keys(series).length, total: pr.total, ok: pr.ok, fail: pr.fail || 0, cancelled: !!pr.cancelled,
          signals: found.filter(function (x) { return x.dir === 'up'; }).slice(0, 40),
          falls: found.filter(function (x) { return x.dir === 'down'; }).slice(0, 40),
          closed: !mk.eu && !mk.us,
          hour: hour.slice(0, 40), hourDown: hourDown.slice(0, 20), hourMin: hMin, track: track };
        try { localStorage.setItem(SCAN_KEY, JSON.stringify(auto.lastScan)); } catch (e) {}
        if (fresh.length) notifyLocal(fresh);
        if (hourFresh.length && !srv.sub) sysNotify((hourFresh[0].r60 > 0 ? '🚀 ' : '🔻 ') + (hourFresh.length === 1 ? hourFresh[0].t + ' ' + pct(hourFresh[0].r60) + ' in 1 Std.' : hourFresh.length + ' Aktien stark in 1 Std.'),
          hourFresh.slice(0, 5).map(function (x) { return x.t + ' ' + pct(x.r60) + ' in 1 Std. · Tag ' + pct(x.day); }).join('\n'));
        recordSignals(fresh);
        checkStops(series);
        refreshPage();
        return auto.lastScan;
      });
    }).catch(function (e) { console.warn('Aufwärts-Prüfung:', e); return null; })
      .then(function (r) { auto.running = false; return r; });
  }

  /** Meldung auf diesem Gerät (solange die App offen ist) */
  function notifyLocal(all) {
    if (srv.sub) return;                         // Push vom Alarm-Worker aktiv – sonst käme alles doppelt
    var ups = all.filter(function (s) { return s.dir !== 'down'; }), downs = all.filter(function (s) { return s.dir === 'down'; });
    if (ups.length) notifyOne(ups, '📈', 'steigt gerade', 'steigen gerade', 'Ausbruch');
    if (downs.length) notifyOne(downs, '📉', 'fällt gerade', 'fallen gerade', 'Durchbruch');
  }
  function notifyOne(fresh, ico, one, many, strong) {
    var top = fresh.slice(0, 4);
    var title = fresh.length === 1 ? ico + ' ' + top[0].t + ' ' + one : ico + ' ' + fresh.length + ' Aktien ' + many;
    var body = top.map(function (s) { return s.t + ' ' + pct(s.r15) + ' in 15 Min. · Tag ' + pct(s.day) + (s.kind.indexOf(strong) === 0 ? ' · ' + strong : '') + (s.mkt === false ? ' · gegen den Markt' : ''); }).join('\n');
    if (window.App.UI) window.App.UI.toast(title.replace(ico + ' ', '') + ' – siehe „Letzte 5 Min.“');
    if (!('Notification' in window) || Notification.permission !== 'granted' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.ready.then(function (reg) {
      reg.showNotification(title, { body: body, tag: 'mom-local-' + Date.now(), icon: './icons/icon-192.png', badge: './icons/icon-192.png', data: { url: './#/rising' } });
    }).catch(function () {});
  }

  /** Watchlist an den Alarm-Worker (für Kerzenmuster-Push), nur wenn geändert */
  function syncWatch() {
    var wl = [];
    try { wl = (window.App.Data.getWatchlist() || []).slice(0, 60); } catch (e) { return; }
    var sig = wl.join(',');
    try { if (localStorage.getItem('alarm_watch_sync_v1') === sig) return; } catch (e) {}
    api('/watch', { list: wl }).then(function () { try { localStorage.setItem('alarm_watch_sync_v1', sig); } catch (e) {} }).catch(function () {});
  }
  function startAuto() {
    setTimeout(syncWatch, 4000);
    clearInterval(auto.tick);
    if (!autoOn()) return;
    var due = function () {
      if (Date.now() - auto.lastRun < INTERVAL) return;
      // Läuft der Alarm-Worker (Push an, letzte Prüfung < 12 Min.), lädt die App nicht selbst alle Kurse –
      // sie holt nur sein Ergebnis. Sonst wie bisher selbst prüfen.
      var check = Date.now() - srv.loadedAt > 60000 ? loadServer() : Promise.resolve();
      check.then(function () {
        if (workerActive()) { auto.lastRun = Date.now(); refreshPage(); return; }
        runLocal(false);
      });
    };
    auto.tick = setInterval(function () {
      if (!autoOn()) { clearInterval(auto.tick); return; }
      checkReminder();
      if (document.hidden) return;
      due();
    }, 30000);
    setTimeout(due, 3000);
  }
  function workerActive() {
    var sl = srv.data && srv.data.latest;
    return !!(srv.sub && sl && sl.at && Date.now() - new Date(sl.at).getTime() < 12 * 60000 && (sl.ok || 0) > 0);
  }


  /* =====================================================================================================
   * Handeln: Positionen (gekauft), Stop-Alarm, Erinnerung vor Börsenschluss
   * ===================================================================================================== */
  var POS_KEY = 'mom_pos_v1', REM_KEY = 'mom_remind_v1', JOUR_KEY = 'mom_journal_v1', FEE_KEY = 'mom_fee_v1', BT_KEY = 'mom_bt_v1';
  var PROXY = 'https://yahoo-proxy.spamispam018.workers.dev';

  function todayKey() { return marketsOpen().day; }
  function positions() {
    var d = null;
    try { d = JSON.parse(localStorage.getItem(POS_KEY) || 'null'); } catch (e) {}
    return d && d.day === todayKey() ? d.list : [];
  }
  function savePositions(list) {
    try { localStorage.setItem(POS_KEY, JSON.stringify({ day: todayKey(), list: list })); } catch (e) {}
    if (srv.data) api('/positions', { list: list }).catch(function () {});        // Worker prüft den Stop auch bei geschlossener App
  }
  function buy(sg) {
    var list = positions().filter(function (p) { return p.t !== sg.t; });
    list.push({ t: sg.t, n: sg.n, entry: sg.px, stop: sg.stop || sg.px * 0.98, at: new Date().toISOString(), sold: false,
      qty: sg.qty || 0, sigPx: sg.sigPx || sg.px, sector: sg.sector || null });
    savePositions(list);
  }
  function sell(t, exitPx) {
    var rk = risk(), done = null;
    var list = positions().map(function (p) {
      if (p.t === t && !p.sold) {
        p.sold = true; p.soldAt = new Date().toISOString(); p.exit = exitPx || p.entry;
        done = { t: p.t, n: p.n, day: todayKey(), at: p.at, soldAt: p.soldAt, entry: p.entry, exit: p.exit, qty: p.qty || 0, sigPx: p.sigPx || p.entry,
          fee: rk.feeEur * 2, stop: p.stop, stopHit: !!p.stopHit };
        done.pl = (done.exit - done.entry) * done.qty - (done.qty ? done.fee : 0);
        done.ret = (done.exit / done.entry - 1) * 100;
      }
      return p;
    });
    savePositions(list);
    if (done) { var tr = trades(); tr.unshift(done); saveTrades(tr); }
  }

  /* ---------- Risiko & Depot: Positionsgröße nach Risiko, Tageslimits ---------- */
  var RISK_KEY = 'mom_risk_v1', TRADES_KEY = 'mom_trades_v1';
  function risk() {
    var d = { depot: 10000, riskPct: 0.5, maxPosPct: 20, maxTrades: 3, dayLossPct: 1, feeEur: 1 };
    try { Object.assign(d, JSON.parse(localStorage.getItem(RISK_KEY) || '{}')); } catch (e) {}
    return d;
  }
  function saveRisk(r) { try { localStorage.setItem(RISK_KEY, JSON.stringify(r)); } catch (e) {} }
  function trades() { try { return JSON.parse(localStorage.getItem(TRADES_KEY) || '[]'); } catch (e) { return []; } }
  function saveTrades(t) { try { localStorage.setItem(TRADES_KEY, JSON.stringify(t.slice(0, 1000))); } catch (e) {} }
  /** Stückzahl so, dass ein Stop-Treffer höchstens riskPct % des Depots kostet (und die Position max. maxPosPct % groß ist) */
  function sizeFor(entry, stop) {
    var r = risk(), per = entry - stop;
    if (!(entry > 0) || !(per > 0)) return { qty: 0, riskEur: 0, value: 0 };
    var byRisk = Math.floor(r.depot * r.riskPct / 100 / per), byCap = Math.floor(r.depot * r.maxPosPct / 100 / entry);
    var qty = Math.max(0, Math.min(byRisk, byCap));
    return { qty: qty, riskEur: qty * per + r.feeEur * 2, value: qty * entry, capped: byCap < byRisk };
  }
  /** Heute: Anzahl Käufe, realisierter Gewinn/Verlust, Limit erreicht? */
  function dayState() {
    var r = risk(), day = todayKey(), pos = positions();
    var realized = trades().filter(function (t) { return t.day === day; }).reduce(function (a, t) { return a + (t.pl || 0); }, 0);
    var n = pos.length, open = pos.filter(function (p) { return !p.sold; });
    var reasons = [];
    if (r.maxTrades && n >= r.maxTrades) reasons.push('schon ' + n + ' Käufe heute (Limit ' + r.maxTrades + ')');
    if (r.dayLossPct && realized <= -r.depot * r.dayLossPct / 100) reasons.push('Tagesverlust ' + eur(realized) + ' (Limit −' + String(r.dayLossPct).replace('.', ',') + ' %)');
    var sectors = {};
    open.forEach(function (p) { if (p.sector) sectors[p.sector] = (sectors[p.sector] || 0) + 1; });
    return { buys: n, open: open, realized: realized, blocked: reasons.length > 0, reasons: reasons, sectors: sectors };
  }
  function num(v) { var raw = String(v == null ? '' : v).trim(); return Number(raw.indexOf(',') !== -1 ? raw.replace(/\./g, '').replace(',', '.') : raw); }
  /** Kaufen: Stückzahl nach Risiko vorschlagen, echten Kaufkurs und Stop eintragen */
  function buySheet(sg, done) {
    var UI = window.App.UI, st = dayState(), r = risk();
    window.App.Data.getUniverse().then(function (uni) {
      var u = (uni || []).filter(function (x) { return x.ticker === sg.t; })[0] || {};
      var sector = u.sector || null, sameSec = sector ? (st.sectors[sector] || 0) : 0;
      var stop0 = sg.stop || sg.px * 0.98, sz = sizeFor(sg.px, stop0);
      var warn = [];
      if (st.blocked) warn.push('⛔ Tageslimit: ' + st.reasons.join(', ') + '. Heute besser nichts mehr kaufen.');
      if (sameSec) warn.push('⚠️ Du hast schon ' + sameSec + ' offene Position' + (sameSec > 1 ? 'en' : '') + ' aus „' + sector + '“ – das ist eine gebündelte Wette.');
      if (sg.earn) warn.push('⚠️ Zahlen ' + sg.earn + ': großes Sprungrisiko über Nacht bzw. am Termin.');
      if (sg.ageMin >= 8) warn.push('⚠️ Der Signal-Kurs ist ' + sg.ageMin + ' Min. alt – prüfe den aktuellen Kurs bei deinem Broker.');
      var html = '<div style="padding:4px 16px 18px;"><div style="font-weight:700;font-size:1rem;">' + esc(sg.t) + ' kaufen</div>' +
        '<div style="font-size:.74rem;color:var(--text-dim);margin:2px 0 10px;">Signal-Kurs ' + window.App.Format.number(sg.px, 2) + (sg.q != null && sg.qMax ? ' · ★' + sg.q + ' von ' + sg.qMax : '') + '</div>' +
        warn.map(function (w) { return '<div class="mom-warn">' + esc(w) + '</div>'; }).join('') +
        '<div class="mom-form"><label>Kaufkurs (dein echter Kurs)<input id="bs-px" inputmode="decimal" class="search-input" value="' + String(Math.round(sg.px * 100) / 100).replace('.', ',') + '"></label>' +
        '<label>Stop<input id="bs-stop" inputmode="decimal" class="search-input" value="' + String(Math.round(stop0 * 100) / 100).replace('.', ',') + '"></label>' +
        '<label>Stück<input id="bs-qty" inputmode="numeric" class="search-input" value="' + sz.qty + '"></label></div>' +
        '<div class="mom-calc" id="bs-calc"></div>' +
        '<div style="font-size:.68rem;color:var(--text-dim);line-height:1.5;margin-top:6px;">Vorschlag: höchstens ' + String(r.riskPct).replace('.', ',') + ' % deines Depots (' + eur(r.depot * r.riskPct / 100).replace('+', '') + ') verlieren, wenn der Stop greift; Position max. ' + r.maxPosPct + ' % des Depots. Ändern unter „Risiko & Depot“.</div>' +
        '<div class="mom-actions" style="margin-top:12px;"><button type="button" class="chip-btn active" id="bs-ok">Kauf speichern</button> <button type="button" class="chip-btn" id="bs-x">Abbrechen</button></div></div>';
      UI.openSheet(html, function (root) {
        var calc = function () {
          var px = num(root.querySelector('#bs-px').value), stp = num(root.querySelector('#bs-stop').value), q = Math.max(0, Math.floor(num(root.querySelector('#bs-qty').value) || 0));
          var riskE = q * Math.max(0, px - stp) + (q ? r.feeEur * 2 : 0);
          root.querySelector('#bs-calc').innerHTML = q && px > 0 ? 'Einsatz <b>' + window.App.Format.number(q * px, 0) + ' €</b> (' + window.App.Format.number(q * px / r.depot * 100, 1) + ' % des Depots) · Risiko bis Stop <b>' + window.App.Format.number(riskE, 0) + ' €</b> (' + window.App.Format.number(riskE / r.depot * 100, 2) + ' %)' +
            (stp >= px ? ' · <span style="color:var(--bearish)">Stop liegt nicht unter dem Kaufkurs</span>' : '') : 'Ohne Stückzahl wird nur der Kurs verfolgt.';
        };
        ['#bs-px', '#bs-stop', '#bs-qty'].forEach(function (id) { root.querySelector(id).oninput = calc; });
        root.querySelector('#bs-stop').onchange = function () {
          var px = num(root.querySelector('#bs-px').value), stp = num(root.querySelector('#bs-stop').value);
          root.querySelector('#bs-qty').value = sizeFor(px, stp).qty; calc();
        };
        calc();
        root.querySelector('#bs-x').onclick = function () { UI.closeSheet(); };
        root.querySelector('#bs-ok').onclick = function () {
          var px = num(root.querySelector('#bs-px').value), stp = num(root.querySelector('#bs-stop').value), q = Math.max(0, Math.floor(num(root.querySelector('#bs-qty').value) || 0));
          if (!(px > 0)) { UI.toast('Kaufkurs fehlt'); return; }
          buy({ t: sg.t, n: sg.n, px: px, stop: stp > 0 && stp < px ? stp : px * 0.98, qty: q, sigPx: sg.px, sector: sector });
          UI.closeSheet();
          UI.toast(sg.t + ' gespeichert' + (q ? ': ' + q + ' Stk. zu ' + window.App.Format.number(px, 2) : ''));
          if (done) done();
        };
      });
    });
  }
  /** Verkaufen: echten Verkaufskurs eintragen -> Trade ins Tagebuch */
  function sellSheet(p, curPx, done) {
    var UI = window.App.UI;
    UI.openSheet('<div style="padding:4px 16px 18px;"><div style="font-weight:700;font-size:1rem;">' + esc(p.t) + ' verkauft</div>' +
      '<div style="font-size:.74rem;color:var(--text-dim);margin:2px 0 10px;">Kauf ' + window.App.Format.number(p.entry, 2) + (p.qty ? ' · ' + p.qty + ' Stk.' : '') + '</div>' +
      '<div class="mom-form"><label>Verkaufskurs (dein echter Kurs)<input id="ss-px" inputmode="decimal" class="search-input" value="' + String(Math.round((curPx || p.entry) * 100) / 100).replace('.', ',') + '"></label></div>' +
      '<div class="mom-calc" id="ss-calc"></div>' +
      '<div class="mom-actions" style="margin-top:12px;"><button type="button" class="chip-btn active" id="ss-ok">Verkauf speichern</button> <button type="button" class="chip-btn" id="ss-x">Abbrechen</button></div></div>',
      function (root) {
        var fee = risk().feeEur * 2;
        var calc = function () {
          var x = num(root.querySelector('#ss-px').value);
          var pl = p.qty ? (x - p.entry) * p.qty - fee : null;
          root.querySelector('#ss-calc').innerHTML = x > 0 ? 'Ergebnis <b style="color:' + ((x >= p.entry) ? 'var(--bullish)' : 'var(--bearish)') + '">' + pct((x / p.entry - 1) * 100) + '</b>' + (pl != null ? ' · <b>' + eur(pl) + '</b> nach ' + window.App.Format.number(fee, 0) + ' € Gebühren' : '') : '';
        };
        root.querySelector('#ss-px').oninput = calc; calc();
        root.querySelector('#ss-x').onclick = function () { UI.closeSheet(); };
        root.querySelector('#ss-ok').onclick = function () {
          var x = num(root.querySelector('#ss-px').value);
          if (!(x > 0)) { UI.toast('Verkaufskurs fehlt'); return; }
          sell(p.t, x); UI.closeSheet(); if (done) done();
        };
      });
  }
  function eur(v) { return (v >= 0 ? '+' : '−') + window.App.Format.number(Math.abs(v), 0) + ' €'; }
  function removePos(t) { savePositions(positions().filter(function (p) { return p.t !== t; })); }

  /** Stop-Prüfung mit den frisch geladenen Kursen (App offen) */
  function checkStops(series) {
    var list = positions(), hits = [], changed = false;
    list.forEach(function (p) {
      if (p.sold || p.stopHit || !series[p.t]) return;
      var c = series[p.t].c || [], lp = null;
      for (var i = c.length - 1; i >= 0; i--) if (c[i] > 0) { lp = c[i]; break; }
      if (lp && lp <= p.stop) { p.stopHit = new Date().toISOString(); p.hitPx = lp; hits.push(p); changed = true; }
    });
    if (changed) { try { localStorage.setItem(POS_KEY, JSON.stringify({ day: todayKey(), list: list })); } catch (e) {} }
    if (hits.length) sysNotify('🛑 ' + hits.map(function (p) { return p.t; }).join(', ') + ' unter deinem Stop',
      hits.map(function (p) { return p.t + ' ' + window.App.Format.number(p.hitPx, 2) + ' – Stop war ' + window.App.Format.number(p.stop, 2); }).join('\n'));
  }

  /** Erinnerung 15 Min. vor Börsenschluss (App offen; bei geschlossener App schickt der Alarm-Worker sie) */
  function checkReminder() {
    var mk = marketsOpen(), done = {};
    try { done = JSON.parse(localStorage.getItem(REM_KEY) || '{}'); } catch (e) {}
    var fire = function (reg, label, inWin) {
      var k = reg + ':' + mk.day;
      if (!inWin || done[k]) return;
      var mine = positions().filter(function (p) { return !p.sold && region(p.t) === reg; }).map(function (p) { return p.t; });
      var log = localDay(mk.day).log.filter(function (x) { return x.dir !== 'down' && region(x.t) === reg; }).map(function (x) { return x.t; });
      var list = mine.length ? mine : log.filter(function (t, i) { return log.indexOf(t) === i; });
      if (!list.length) return;
      done[k] = 1;
      try { localStorage.setItem(REM_KEY, JSON.stringify(done)); } catch (e) {}
      if (srv.sub) return;                           // Push vom Worker kommt sowieso
      sysNotify('⏰ ' + label + ' schließt in 15 Min.', (mine.length ? 'Deine Positionen: ' : 'Heute gemeldet: ') + list.slice(0, 6).join(', ') + ' – verkaufen?');
    };
    fire('eu', 'Xetra', mk.euWk && mk.beHm >= 17 * 60 + 15 && mk.beHm < 17 * 60 + 30);
    fire('us', 'US-Börse', mk.usWk && mk.nyHm >= 15 * 60 + 45 && mk.nyHm < 16 * 60);
  }

  function sysNotify(title, body) {
    if (window.App.UI) window.App.UI.toast(title);
    if (srv.sub || !('Notification' in window) || Notification.permission !== 'granted' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.ready.then(function (reg) {
      reg.showNotification(title, { body: body, tag: 'mom-' + Date.now(), icon: './icons/icon-192.png', badge: './icons/icon-192.png', data: { url: './#/rising' } });
    }).catch(function () {});
  }

  /* =====================================================================================================
   * Signal-Bilanz: Kurs beim Alarm -> Schlusskurs desselben Tages (wie „kaufen beim Alarm, abends verkaufen“)
   * ===================================================================================================== */
  function fee() { var v = 0.1; try { v = Number(localStorage.getItem(FEE_KEY) || '0.1'); } catch (e) {} return isFinite(v) ? v : 0.1; }
  function journal() { try { return JSON.parse(localStorage.getItem(JOUR_KEY) || '[]'); } catch (e) { return []; } }
  function saveJournal(j) { try { localStorage.setItem(JOUR_KEY, JSON.stringify(j.slice(0, 600))); } catch (e) {} }
  /** Steigende Alarme (App und Worker) einmal je Aktie und Tag festhalten – der erste Alarm zählt */
  function recordSignals(list) {
    if (!list || !list.length) return;
    var j = journal(), have = {};
    j.forEach(function (e) { have[e.t + '|' + e.day + '|' + (e.src || '5m')] = 1; });
    var added = false;
    list.forEach(function (s) {
      if (s.dir === 'down' || !s.px || !s.at) return;
      var src = s.src || '5m';
      var day = s.day && /^\d{4}-\d\d-\d\d$/.test(s.day) ? s.day : region(s.t) === 'us' ? tzParts('America/New_York', new Date(s.at)).date : tzParts('Europe/Berlin', new Date(s.at)).date;
      if (have[s.t + '|' + day + '|' + src]) return;
      have[s.t + '|' + day + '|' + src] = 1;
      j.push({ t: s.t, n: s.n, day: day, at: s.at, px: s.px, stop: s.stop || null, kind: s.kind, src: src });
      added = true;
    });
    if (added) { j.sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); }); saveJournal(j); }
  }
  /** Schlusskurse für abgeschlossene Tage nachtragen */
  function settleJournal() {
    var j = journal(), mk = marketsOpen();
    var open = j.filter(function (e) {
      if (e.exit) return false;
      var reg = region(e.t), today = reg === 'us' ? mk.nyDay : mk.day;
      if (e.day < today) return true;
      return e.day === today && (reg === 'us' ? mk.nyHm >= 16 * 60 + 5 : mk.beHm >= 17 * 60 + 40);   // Börse heute schon zu
    });
    if (!open.length) return Promise.resolve(false);
    var tickers = {};
    open.forEach(function (e) { tickers[e.t] = 1; });
    return Promise.all(Object.keys(tickers).slice(0, 40).map(function (t) {
      return fetch(PROXY + '/?ticker=' + encodeURIComponent(t) + '&interval=1d&range=1mo&t=' + Date.now()).then(function (r) { return r.json(); })
        .then(function (d) {
          var res = d && d.chart && d.chart.result && d.chart.result[0];
          if (!res) return;
          var off = (res.meta && res.meta.gmtoffset) || 0, ts = res.timestamp || [], c = (res.indicators.quote[0] || {}).close || [];
          var byDay = {};
          for (var i = 0; i < ts.length; i++) if (c[i] > 0) byDay[new Date((ts[i] + off) * 1000).toISOString().slice(0, 10)] = c[i];
          // Yahoo lässt den Schlusskurs des letzten Tages im Tagesbalken oft leer (null) – dann steht er in meta
          var m = res.meta || {};
          if (m.regularMarketPrice > 0 && m.regularMarketTime) {
            var md = new Date((m.regularMarketTime + off) * 1000).toISOString().slice(0, 10);
            if (!byDay[md]) byDay[md] = m.regularMarketPrice;
          }
          j.forEach(function (e) { if (e.t === t && !e.exit && byDay[e.day]) { e.exit = byDay[e.day]; e.ret = (e.exit / e.px - 1) * 100; } });
        }).catch(function () {});
    })).then(function () { saveJournal(j); return true; });
  }
  var jSrc = 'all';
  function journalStats() {
    var all = journal().filter(function (e) { return jSrc === 'all' || (e.src || '5m') === jSrc; });
    var bo = btOptions(), rk = risk();
    // gleiche Kosten wie im Rückblick-Test: Spread + Slippage je Seite + feste Gebühr je Order
    var f = 2 * (fee() + (bo.slip || 0)) + (bo.size > 0 ? 2 * rk.feeEur / bo.size * 100 : 0), done = all.filter(function (e) { return e.exit; });
    var n = done.length, wins = 0, sum = 0, sq = 0, gw = 0, gl = 0;
    done.forEach(function (e) { var r = e.ret - f; sum += r; sq += r * r; if (r > 0) { wins++; gw += r; } else gl -= r; });
    var avg = n ? sum / n : null, sd = n > 1 ? Math.sqrt(Math.max(0, (sq - n * avg * avg) / (n - 1))) : null, ci = sd != null ? 1.645 * sd / Math.sqrt(n) : null;
    return { n: n, open: all.length - n, hit: n ? wins / n * 100 : null, avg: avg, sum: sum, list: all.slice(0, 40), cost: f,
      lo: ci != null ? avg - ci : null, hi: ci != null ? avg + ci : null, pf: gl > 0 ? gw / gl : null };
  }

  /* =====================================================================================================
   * Rückblick-Test: Regel auf 5-Minuten-Kursen der letzten 60 Tage durchspielen
   * Kauf beim ersten steigenden Signal des Tages (+ Verzögerung), Verkauf zum Schlusskurs oder am Stop.
   * ===================================================================================================== */
  var THRESH = [0.5, 0.75, 1, 1.5, 2];
  var bt = { running: false, cancel: false, done: 0, total: 0 };
  function btState() { try { return JSON.parse(localStorage.getItem(BT_KEY) || 'null'); } catch (e) { return null; } }

  /** Ein Ticker: Trades je Schwelle */
  /** Trendkanal der letzten 20 Tagesschlusskurse (gleich wie im Alarm-Worker) */
  function trendOf(closes) {
    var c = closes.filter(function (v) { return v > 0; }).slice(-20);
    if (c.length < 15) return null;
    var n = c.length, sx = 0, sy = 0, sxy = 0, sxx = 0;
    for (var i = 0; i < n; i++) { sx += i; sy += c[i]; sxy += i * c[i]; sxx += i * i; }
    var den = n * sxx - sx * sx;
    if (!den) return null;
    var slope = (n * sxy - sx * sy) / den, line = (sy - slope * sx) / n + slope * (n - 1), last = c[n - 1];
    return slope > 0 && last >= line ? 'u' : slope < 0 && last <= line ? 'd' : 's';
  }
  /** Index-Kurse (DAX / S&P 500 / S&P-Future) je Tag: Zeitpunkte, Kurse, Vortagesschluss */
  function indexDays(res) {
    if (!res) return null;
    var off = (res.meta && res.meta.gmtoffset) || 0, ts = res.timestamp || [], cl = ((res.indicators || {}).quote || [{}])[0].close || [];
    var map = {}, order = [];
    for (var i = 0; i < ts.length; i++) {
      if (!(cl[i] > 0)) continue;
      var k = new Date((ts[i] + off) * 1000).toISOString().slice(0, 10);
      if (!map[k]) { map[k] = { ts: [], c: [] }; order.push(k); }
      map[k].ts.push(ts[i]); map[k].c.push(cl[i]);
    }
    for (var d = 1; d < order.length; d++) { var pc = map[order[d - 1]].c; map[order[d]].prev = pc[pc.length - 1]; }
    return map;
  }
  function indexChg(ix, day, t) {
    var x = ix && ix[day];
    if (!x || !x.prev) return null;
    var v = null;
    for (var i = 0; i < x.ts.length && x.ts[i] <= t; i++) v = x.c[i];
    return v ? (v / x.prev - 1) * 100 : null;
  }

  /** Ein Ticker: Trades je Schwelle, jeweils mit Filter-Merkmalen (Markt, Volumen, Trend) */
  function simulate(res, opt, ix) {
    var off = (res.meta && res.meta.gmtoffset) || 0, ts = res.timestamp || [], qt = ((res.indicators || {}).quote || [{}])[0] || {};
    var cl = qt.close || [], vo = qt.volume || [], hi = qt.high || [], lo = qt.low || [];
    var pre = opt.sess === 'pre';
    // Tage in Börsen-Ortszeit; regulär = ab Börsenstart (USA 9:30–16:00), vorbörslich = 4:15–9:30 New York
    var days = [], cur = null, key = null;
    for (var i = 0; i < ts.length; i++) {
      if (!(cl[i] > 0)) continue;
      var lt = ts[i] + off, k = new Date(lt * 1000).toISOString().slice(0, 10), mi = Math.floor((lt % 86400) / 60);
      var isPre = pre && mi >= 255 && mi < 570, isReg = !pre || (mi >= 570 && mi < 960);
      if (!isPre && !isReg) continue;
      if (k !== key) { cur = { day: k, p: [], c: [], last: ts[i], bars: { p: [], c: [] } }; days.push(cur); key = k; }
      var bar = { t: ts[i], mi: mi, v: vo[i] || 0, tp: ((hi[i] || cl[i]) + (lo[i] || cl[i]) + cl[i]) / 3 };
      (isPre ? cur.p : cur.c).push(cl[i]); (isPre ? cur.bars.p : cur.bars.c).push(bar); cur.last = ts[i];
    }
    var nowS = Date.now() / 1000;
    if (days.length && nowS - days[days.length - 1].last < 3600) days.pop();   // heute noch nicht fertig
    var out = THRESH.map(function () { return []; }), base = [];
    var us = region(opt.ticker || '') === 'us';
    for (var d = 1; d < days.length; d++) {
      var reg = days[d].c, pc = days[d - 1].c, prev = pc[pc.length - 1];
      if (reg.length < 20 || !(prev > 0) || (pre && days[d].p.length < 10)) continue;
      var pts = pre ? days[d].p.concat(reg) : reg, n = pts.length, scanEnd = pre ? days[d].p.length : n;
      var bars = pre ? days[d].bars.p.concat(days[d].bars.c) : days[d].bars.c;
      var close = pts[n - 1];
      // Mehrtagestrend aus den Schlusskursen der Vortage
      var dc = [];
      for (var y = Math.max(0, d - 20); y < d; y++) dc.push(days[y].c[days[y].c.length - 1]);
      var tr = trendOf(dc);
      // Volumen der Vortage je Uhrzeit (für den Vergleich „gleiche Uhrzeit“)
      var prevBars = [];
      for (var y2 = Math.max(0, d - 5); y2 < d; y2++) prevBars.push(pre ? days[y2].bars.p.concat(days[y2].bars.c) : days[y2].bars.c);
      // Vergleich: jeden Tag 30 Min. nach Börsenstart kaufen
      base.push((close / reg[6] - 1) * 100);
      var sx = 0, sy = 0, sxy = 0, sxx = 0, pv = 0, vv = 0, entered = THRESH.map(function () { return false; });
      for (var j = 0; j < scanEnd; j++) {
        sx += j; sy += pts[j]; sxy += j * pts[j]; sxx += j * j;
        pv += bars[j].tp * bars[j].v; vv += bars[j].v;
        if (j < 6) continue;
        var m = j + 1, den = m * sxx - sx * sx;
        if (!den) continue;
        var slope = (m * sxy - sx * sy) / den, icpt = (sy - slope * sx) / m, line = icpt + slope * j, p = pts[j];
        if (!(slope > 0 && p >= line && p > prev)) continue;
        var r15 = (p / pts[j - 3] - 1) * 100, r30 = (p / pts[j - 6] - 1) * 100;
        for (var q = 0; q < THRESH.length; q++) {
          if (entered[q] || !(r15 >= THRESH[q] || r30 >= THRESH[q] * 1.5)) continue;
          entered[q] = true;
          var e = j + opt.delay;
          if (e >= n - 1) continue;
          var entry = pts[e], stopPx = null;
          if (opt.stop === 'signal') stopPx = Math.min.apply(null, pts.slice(Math.max(0, j - 6), j)) * 0.998;
          else if (opt.stop > 0) stopPx = entry * (1 - opt.stop / 100);
          if (stopPx && entry <= stopPx) continue;            // bei Einstieg schon unter dem Stop: kein Trade
          var exit = close;
          if (stopPx) for (var z = e + 1; z < n; z++) if (pts[z] <= stopPx) { exit = pts[z]; break; }
          // Filter-Merkmale zum Signalzeitpunkt
          var ic = indexChg(ix, days[d].day, bars[j].t);
          var mNow = bars[j].mi, v15 = bars[j].v + bars[j - 1].v + bars[j - 2].v, pvs = [];
          prevBars.forEach(function (pb) {
            var sum = 0;
            for (var w = 0; w < pb.length; w++) if (pb[w].mi > mNow - 15 && pb[w].mi <= mNow) sum += pb[w].v;
            if (sum > 0) pvs.push(sum);
          });
          var avg = pvs.length ? pvs.reduce(function (a2, b2) { return a2 + b2; }, 0) / pvs.length : 0;
          out[q].push({ r: (exit / entry - 1) * 100, day: days[d].day, ts: bars[Math.min(e, bars.length - 1)].t,
            rs: ic == null ? null : (p / prev - 1) * 100 - ic > 0,
            m: ic == null ? null : ic > 0,
            v: avg > 0 && v15 > 0 ? v15 / avg >= 1.5 : null,
            w: vv > 0 ? p > pv / vv : null,
            t: tr ? tr === 'u' : null });
        }
      }
    }
    return { trades: out, base: base, days: Math.max(0, days.length - 1), us: us };
  }

  function runBacktest(opt, onProgress) {
    if (bt.running) return Promise.resolve(null);
    bt.running = true; bt.cancel = false; bt.done = 0; bt.range = null;
    return window.App.Data.getUniverse().then(function (uni) {
      uni = (uni || []).filter(function (u) { return u && u.ticker && u.sector !== 'ETF'; });
      var list;
      if (opt.seg === 'watchlist') { var wl = window.App.Data.getWatchlist(); list = uni.filter(function (u) { return wl.indexOf(u.ticker) !== -1; }); }
      else if (opt.seg === 'dax') list = uni.filter(function (u) { return (u.indices || []).indexOf('DAX') !== -1; });
      else if (opt.seg === 'rand') {
        // Zufällige 100 aus allen Aktien – auch Verlierer, nicht nur die heute Großen (weniger „Überlebenden-Effekt“)
        list = uni.slice();
        for (var ri = list.length - 1; ri > 0; ri--) { var rj = Math.floor(Math.random() * (ri + 1)), tmp = list[ri]; list[ri] = list[rj]; list[rj] = tmp; }
        list = list.slice(0, 100);
      }
      else if (opt.seg === 'sp100') list = uni.filter(function (u) { return region(u.ticker) === 'us'; }).sort(function (a, b) { return (b.marketCap || 0) - (a.marketCap || 0); }).slice(0, 100);
      else { var nTop = opt.seg === 'top100' ? 100 : 50; list = uni.slice().sort(function (a, b) { return (b.marketCap || 0) - (a.marketCap || 0); }).slice(0, nTop); }
      if (opt.sess === 'pre') list = list.filter(function (u) { return region(u.ticker) === 'us'; });
      bt.total = list.length;
      var agg = THRESH.map(function () { return []; }), base = [], ok = 0, fail = 0, days = 0, idx = 0, ixs = {};
      var getIx = function (sym, pp) {
        var one = function (rng) {
          return fetch(PROXY + '/?ticker=' + encodeURIComponent(sym) + '&interval=5m&range=' + rng + (pp ? '&includePrePost=true' : '') + '&t=' + Date.now())
            .then(function (r) { return r.json(); }).then(function (d) { return d && d.chart && d.chart.result && d.chart.result[0]; });
        };
        return one(bt.range || '60d').then(function (res) {
          if (!bt.range && res && res.meta && res.meta.range && res.meta.range !== '60d') { bt.range = '1mo'; return one('1mo'); }   // älterer Proxy
          if (!bt.range && res) bt.range = '60d';
          return res;
        }).then(indexDays).catch(function () { return null; });
      };
      function worker() {
        if (bt.cancel || idx >= list.length) return Promise.resolve();
        var u = list[idx++];
        var get5m = function (rng) {
          return fetch(PROXY + '/?ticker=' + encodeURIComponent(u.ticker) + '&interval=5m&range=' + rng + (opt.sess === 'pre' ? '&includePrePost=true' : '') + '&t=' + Date.now())
            .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
        };
        // Älterer Proxy kennt „60d“ nicht und liefert nur 1 Tag – dann 1 Monat nehmen
        return get5m(bt.range || '60d')
          .then(function (d) {
            var m = d && d.chart && d.chart.result && d.chart.result[0] && d.chart.result[0].meta;
            if (!bt.range && m && m.range && m.range !== '60d') { bt.range = '1mo'; return get5m('1mo'); }
            if (!bt.range) bt.range = '60d';
            return d;
          })
          .then(function (d) {
            var res = d && d.chart && d.chart.result && d.chart.result[0];
            if (!res) throw new Error('leer');
            var o2 = Object.assign({}, opt, { ticker: u.ticker });
            var sim = simulate(res, o2, region(u.ticker) === 'us' ? (opt.sess === 'pre' ? ixs.pre : ixs.us) : ixs.eu);
            sim.trades.forEach(function (arr, q) { arr.forEach(function (x) { agg[q].push(x); }); });
            sim.base.forEach(function (x) { base.push(x); });
            days = Math.max(days, sim.days); ok++;
          }).catch(function () { fail++; })
          .then(function () { bt.done++; if (onProgress) onProgress(bt.done, bt.total); return worker(); });
      }
      return getIx('^GDAXI').then(function (ixEu) { return Promise.all([ixEu, getIx('^GSPC'), opt.sess === 'pre' ? getIx('ES=F', true) : null]); }).then(function (r) {
        ixs = { eu: r[0], us: r[1], pre: r[2] };
        return Promise.all([worker(), worker(), worker(), worker()]);
      }).then(function () {
        // Kosten je Trade in %: Spread/Gebühr % + Slippage je Seite, dazu feste Gebühr je Order bezogen auf die Ordergröße
        var f = 2 * ((opt.fee || 0) + (opt.slip || 0)) + (opt.size > 0 ? 2 * (opt.feeEur || 0) / opt.size * 100 : 0);
        var size = opt.size || 1000;
        var stat = function (arr) {
          var n = arr.length, w = 0, sum = 0, sq = 0, gw = 0, gl = 0, streak = 0, maxStreak = 0;
          var seq = arr.slice().sort(function (a, b) { return (a.ts || 0) - (b.ts || 0); });
          var eq = 0, peak = 0, dd = 0;
          seq.forEach(function (x) {
            var r = (typeof x === 'number' ? x : x.r) - f;
            sum += r; sq += r * r;
            if (r > 0) { w++; gw += r; streak = 0; } else { gl -= r; streak++; maxStreak = Math.max(maxStreak, streak); }
            eq += r * size / 100; peak = Math.max(peak, eq); dd = Math.min(dd, eq - peak);
          });
          var avg = n ? sum / n : null, sd = n > 1 ? Math.sqrt(Math.max(0, (sq - n * avg * avg) / (n - 1))) : null;
          var ci = sd != null ? 1.645 * sd / Math.sqrt(n) : null;          // 90-%-Spanne für den Durchschnitt
          return { n: n, hit: n ? w / n * 100 : null, avg: avg, sum: sum, sd: sd, lo: ci != null ? avg - ci : null, hi: ci != null ? avg + ci : null,
            pf: gl > 0 ? gw / gl : (gw > 0 ? 99 : null), exp: avg != null ? avg * size / 100 : null, maxStreak: maxStreak, dd: dd };
        };
        // Höchstens X Käufe pro Tag (die ersten des Tages) – so wie du real handeln würdest
        var limitDay = function (arr, k) {
          if (!k) return arr;
          var byDay = {};
          arr.slice().sort(function (a, b) { return (a.ts || 0) - (b.ts || 0); }).forEach(function (x) { (byDay[x.day] = byDay[x.day] || []).push(x); });
          var out = [];
          Object.keys(byDay).forEach(function (d) { out = out.concat(byDay[d].slice(0, k)); });
          return out;
        };
        var result = { at: new Date().toISOString(), opt: opt, range: bt.range, ok: ok, fail: fail, stocks: list.length, days: days, cancelled: bt.cancel, cost: f,
          rows: THRESH.map(function (t, q) { var st = stat(agg[q]); st.th = t; return st; }), base: stat(base) };
        // Beste Schwelle: höchster Ø-Gewinn je Trade bei mindestens 20 Trades
        var cand = result.rows.filter(function (r) { return r.n >= 20; }).sort(function (a, b) { return b.avg - a.avg; });
        result.best = cand.length ? cand[0].th : null;
        // Walk-forward: Schwelle auf den ersten 2/3 der Tage wählen, auf dem letzten Drittel (ungesehen) prüfen
        var allDays = {};
        agg.forEach(function (arr) { arr.forEach(function (x) { allDays[x.day] = 1; }); });
        var dl = Object.keys(allDays).sort();
        if (dl.length >= 9) {
          var cut = dl[Math.floor(dl.length * 2 / 3)];
          var isRows = THRESH.map(function (t, q) { var st2 = stat(agg[q].filter(function (x) { return x.day < cut; })); st2.th = t; st2.q = q; return st2; });
          var pick = isRows.filter(function (r) { return r.n >= 15; }).sort(function (a, b) { return b.avg - a.avg; })[0];
          if (pick) {
            var oos = stat(agg[pick.q].filter(function (x) { return x.day >= cut; }));
            result.wf = { th: pick.th, cut: cut, isDays: dl.filter(function (d) { return d < cut; }).length, oosDays: dl.filter(function (d) { return d >= cut; }).length, is: pick, oos: oos };
          }
        }
        // Filter-Vergleich bei deiner Schwelle: gleiche Trades, nur mit den Signalen, die der Filter durchlässt
        var qi = THRESH.indexOf(opt.minRise);
        if (qi === -1) qi = 2;
        var tr = agg[qi], pass = function (fn) { return stat(tr.filter(fn)); };
        result.fth = THRESH[qi];
        result.filters = [
          { k: 'Ohne Filter', s: stat(tr) },
          { k: 'Markt im Plus', s: pass(function (x) { return x.m !== false; }) },
          { k: 'Stärker als der Markt', s: pass(function (x) { return x.rs !== false; }) },
          { k: 'Volumen ≥ 1,5×', s: pass(function (x) { return x.v !== false; }) },
          { k: 'Über VWAP', s: pass(function (x) { return x.w !== false; }) },
          { k: 'Trend steigend', s: pass(function (x) { return x.t !== false; }) },
          { k: 'Markt + Stärke + Trend', s: pass(function (x) { return x.m !== false && x.rs !== false && x.t !== false; }) }
        ];
        // Realistisch: deine Schwelle, höchstens X Käufe pro Tag
        result.maxTrades = opt.maxTrades || 0;
        result.limited = stat(limitDay(tr, opt.maxTrades));
        try { localStorage.setItem(BT_KEY, JSON.stringify(result)); } catch (e) {}
        return result;
      });
    }).then(function (r) { bt.running = false; return r; }, function (e) { bt.running = false; throw e; });
  }

  /* ---------- Push bei geschlossener App: eigener Cloudflare-Worker (workers/alarm-worker.js) ---------- */
  var URL_KEY = 'alarm_worker_url_v1', TSYNC_KEY = 'alarm_tickers_sync_v2';
  var DEFAULT_URL = 'https://aktien-alarme.spamispam018.workers.dev';
  var srv = { data: null, err: null, sub: null, loadedAt: 0 };

  function workerUrl() { try { return (localStorage.getItem(URL_KEY) || DEFAULT_URL).replace(/\/+$/, ''); } catch (e) { return DEFAULT_URL; } }
  function appKey() { try { return localStorage.getItem('app_gh_key') || ''; } catch (e) { return ''; } }
  /** Adresse auch für den Service Worker ablegen (der kann localStorage nicht lesen) */
  function shareUrlWithSw() {
    if (!('caches' in window)) return;
    caches.open('alarm-cfg').then(function (c) { return c.put('./__alarm_url', new Response(workerUrl())); }).catch(function () {});
  }
  function api(path, body) {
    return fetch(workerUrl() + path, {
      method: body ? 'POST' : 'GET', cache: 'no-store',
      headers: Object.assign({ 'X-App-Key': appKey() }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var e = new Error(j.error || ('HTTP ' + r.status)); e.status = r.status; e.setup = j.setup; throw e; }
        return j;
      });
    });
  }
  function pushSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
  function currentSub() {
    if (!pushSupported()) return Promise.resolve(null);
    return navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); }).catch(function () { return null; });
  }
  function urlB64(x) {
    var pad = '='.repeat((4 - x.length % 4) % 4), b = atob((x + pad).replace(/-/g, '+').replace(/_/g, '/')), a = new Uint8Array(b.length);
    for (var i = 0; i < b.length; i++) a[i] = b.charCodeAt(i);
    return a;
  }
  function tickerList() {
    return window.App.Data.getUniverse().then(function (uni) {
      return (uni || []).filter(function (u) { return u && u.ticker; }).map(function (u) { return { t: u.ticker, n: String(u.name || u.ticker).slice(0, 40), e: u.sector === 'ETF' ? 1 : 0, ed: u.nextEarningsDate || undefined, s: u.sector || undefined }; });
    });
  }
  function serverCfg() { var c = localCfg(); return { minRise: c.minRise, notifyDown: c.notifyDown !== false, usPre: c.usPre !== false, fMarket: c.fMarket, fVol: c.fVol, fTrend: c.fTrend, hourMin: c.hourMin, hourPush: c.hourPush !== false, patIntra: c.patIntra !== false, patDaily: c.patDaily !== false, fRS: c.fRS, fEarn: c.fEarn, minQ: c.minQ || 0, minMl: c.minMl || 0, enabled: true }; }

  function enablePush() {
    if (!pushSupported()) return Promise.reject(new Error('Dieses Gerät kann keine Push-Nachrichten empfangen. Tipp: App über „Zum Startbildschirm hinzufügen“ installieren.'));
    shareUrlWithSw();
    return Notification.requestPermission().then(function (perm) {
      if (perm !== 'granted') throw new Error('Benachrichtigungen sind für die App nicht erlaubt (Android › Einstellungen › Apps › Benachrichtigungen).');
      return api('/key');
    }).then(function (k) {
      return navigator.serviceWorker.ready.then(function (reg) {
        return reg.pushManager.getSubscription().then(function (old) {
          // Gehört eine alte Anmeldung zu einem anderen Schlüssel, neu anmelden
          if (old) return old.unsubscribe().then(function () { return null; });
          return null;
        }).then(function () {
          return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64(k.publicKey) });
        });
      });
    }).then(function (sub) {
      return tickerList().then(function (tl) {
        return api('/subscribe', { subscription: sub.toJSON(), tickers: tl, cfg: serverCfg() });
      });
    }).then(function (r) { try { localStorage.setItem(TSYNC_KEY, String(Date.now())); } catch (e) {} return r; });
  }
  function disablePush() {
    return currentSub().then(function (sub) {
      if (!sub) return null;
      var ep = sub.endpoint;
      return sub.unsubscribe().then(function () { return api('/unsubscribe', { endpoint: ep }).catch(function () {}); });
    });
  }
  /** Stand vom Worker holen; einmal am Tag die Tickerliste schicken */
  function loadServer() {
    return Promise.all([api('/latest').then(function (d) { srv.err = null; return d; }).catch(function (e) { srv.err = e; return null; }), currentSub()])
      .then(function (r) {
        srv.data = r[0]; srv.sub = r[1]; srv.loadedAt = Date.now();
        syncWatch();
        if (srv.data && srv.data.today) recordSignals(srv.data.today);
        if (srv.data && srv.data.journal) recordSignals(srv.data.journal);     // auch Tage, an denen die App zu war
        // Stop-Treffer, die der Worker bei geschlossener App festgestellt hat, übernehmen
        if (srv.data && Array.isArray(srv.data.positions)) {
          var mine = positions(), ch = false;
          srv.data.positions.forEach(function (sp) { mine.forEach(function (p) { if (p.t === sp.t && sp.stopHit && !p.stopHit) { p.stopHit = sp.stopHit; p.hitPx = sp.hitPx; ch = true; } }); });
          if (ch) { try { localStorage.setItem(POS_KEY, JSON.stringify({ day: todayKey(), list: mine })); } catch (e) {} }
        }
        var last = 0;
        try { last = Number(localStorage.getItem(TSYNC_KEY) || 0); } catch (e) {}
        if (srv.sub && srv.data && (Date.now() - last > 86400000 || !srv.data.tickers)) {
          tickerList().then(function (tl) { return api('/tickers', { tickers: tl }); })
            .then(function () { try { localStorage.setItem(TSYNC_KEY, String(Date.now())); } catch (e) {} }).catch(function () {});
        }
        if (srv.sub) shareUrlWithSw();
      });
  }
  function pushCfg() { if (srv.sub) api('/cfg', serverCfg()).catch(function () {}); }

  /* ---------- Seite „Letzte 5 Min.“ ---------- */
  var risingEl = null, risingTimer = null, progTimer = null, wasBusy = false;
  function refreshPage() { if (risingEl && document.body.contains(risingEl) && location.hash.indexOf('#/rising') === 0) renderRising(risingEl); }


  function money(v) { return v == null ? '–' : pct(v); }
  function positionsHtml(sigByT) {
    var list = positions(), st = dayState(), r = risk(), F = window.App.Format;
    var openRisk = 0, openPl = 0;
    var rows = list.map(function (p) {
      var lp = p.sold ? p.exit : sigByT[p.t] && sigByT[p.t].px, now = lp ? (lp / p.entry - 1) * 100 : null;
      var plE = p.qty && lp ? (lp - p.entry) * p.qty - r.feeEur * (p.sold ? 2 : 1) : null;
      if (!p.sold && p.qty) { openRisk += Math.max(0, p.entry - p.stop) * p.qty; if (plE != null) openPl += plE; }
      var state = p.sold ? 'verkauft zu ' + F.number(p.exit || 0, 2) : p.stopHit ? '🛑 Stop erreicht (' + F.number(p.hitPx, 2) + ')' : 'offen';
      return '<div class="mom-row mom-pos' + (p.sold ? ' sold' : '') + '" data-mom-t="' + esc(p.t) + '" role="button" tabindex="0">' +
        '<div class="mom-l"><div class="mom-top"><span class="ticker-badge">' + esc(p.t) + '</span><span class="mom-name">' + esc(p.n || '') + '</span></div>' +
        '<div class="mom-sub">' + (p.qty ? p.qty + ' Stk. · ' : '') + 'Kauf ' + F.number(p.entry, 2) + ' um ' + esc(time(p.at)) + ' Uhr · Stop ' + F.number(p.stop, 2) + ' · ' + state + '</div>' +
        (p.qty && !p.sold ? '<div class="mom-sub">Risiko bis Stop ' + F.number(Math.max(0, p.entry - p.stop) * p.qty, 0) + ' €' + (p.sigPx && p.sigPx !== p.entry ? ' · Einstieg ' + pct((p.entry / p.sigPx - 1) * 100) + ' vs. Signal' : '') + '</div>' : '') +
        '<div class="mom-stop">' + (p.sold ? '<button type="button" class="mom-buy" data-mom-del="' + esc(p.t) + '">Entfernen</button>' :
          '<button type="button" class="mom-buy" data-mom-sell="' + esc(p.t) + '">Verkauft</button> <button type="button" class="mom-buy ghost" data-mom-stop="' + esc(p.t) + '">Stop ändern</button>') + '</div></div>' +
        '<div class="mom-r">' + (now != null ? '<div class="mom-r15' + (now < 0 ? ' dn' : '') + '">' + pct(now) + '<small>' + (plE != null ? eur(plE) : 'seit Kauf') + '</small></div>' : '') + '</div></div>';
    }).join('');
    var secWarn = Object.keys(st.sectors).filter(function (k) { return st.sectors[k] >= 2; });
    return '<div class="card" id="rising-pos"><div class="card-header-dotted"><span class="card-title">Meine Positionen heute</span><span class="sector-label">' + st.open.length + '</span></div>' +
      (st.blocked ? '<div class="mom-warn">⛔ Tageslimit erreicht: ' + esc(st.reasons.join(', ')) + '. Heute keine neuen Käufe – so schützt du dich vor Frust-Trades.</div>' : '') +
      (secWarn.length ? '<div class="mom-warn">⚠️ Mehrere offene Positionen aus ' + esc(secWarn.join(', ')) + ' – die bewegen sich meist gemeinsam.</div>' : '') +
      (list.length ? '<div class="mom-stats" style="margin-bottom:6px;"><div><b>' + st.buys + (r.maxTrades ? '/' + r.maxTrades : '') + '</b><small>Käufe heute</small></div>' +
        '<div><b>' + F.number(openRisk, 0) + ' €</b><small>offenes Risiko</small></div>' +
        '<div><b class="' + (openPl >= 0 ? 'up' : 'dn') + '">' + eur(openPl) + '</b><small>offen</small></div>' +
        '<div><b class="' + (st.realized >= 0 ? 'up' : 'dn') + '">' + eur(st.realized) + '</b><small>realisiert</small></div></div>' : '') +
      (rows || '<div style="font-size:.78rem;color:var(--text-dim);padding:8px 0;line-height:1.5;">Noch nichts gekauft. Tippe bei einem steigenden Alarm auf <b>Gekauft</b>: Die App schlägt die Stückzahl nach deinem Risiko vor, wacht (mit Push auch der Alarm-Worker) über den Stop und erinnert dich 15 Min. vor Börsenschluss ans Verkaufen.</div>') +
      '<div style="font-size:.68rem;color:var(--text-dim);margin-top:6px;line-height:1.5;">Erinnerung: Xetra um 17:15 Uhr, USA um 21:45 Uhr (15:45 New York). Positionen gelten nur heute; verkaufte landen in „Meine Trades“.</div></div>';
  }

  /** Meine Trades: echte Käufe/Verkäufe mit Kennzahlen */
  function tradeStats(list) {
    var n = list.length, wins = list.filter(function (t) { return t.pl > 0; }), losses = list.filter(function (t) { return t.pl <= 0; });
    var sum = list.reduce(function (a, t) { return a + t.pl; }, 0);
    var gw = wins.reduce(function (a, t) { return a + t.pl; }, 0), gl = -losses.reduce(function (a, t) { return a + t.pl; }, 0);
    var streak = 0, maxStreak = 0, eq = 0, peak = 0, dd = 0;
    list.slice().reverse().forEach(function (t) { streak = t.pl <= 0 ? streak + 1 : 0; maxStreak = Math.max(maxStreak, streak); eq += t.pl; peak = Math.max(peak, eq); dd = Math.min(dd, eq - peak); });
    var slip = list.filter(function (t) { return t.sigPx > 0; }).map(function (t) { return (t.entry / t.sigPx - 1) * 100; });
    return { n: n, hit: n ? wins.length / n * 100 : null, sum: sum, exp: n ? sum / n : null, pf: gl > 0 ? gw / gl : (gw > 0 ? Infinity : null),
      avgW: wins.length ? gw / wins.length : null, avgL: losses.length ? -gl / losses.length : null, maxStreak: maxStreak, dd: dd,
      slip: slip.length ? slip.reduce(function (a, b) { return a + b; }, 0) / slip.length : null };
  }
  function tradesHtml() {
    var list = trades().filter(function (t) { return t.qty; }), st = tradeStats(list), F = window.App.Format;
    var fmtE = function (v) { return v == null ? '–' : eur(v); };
    var rows = list.slice(0, 20).map(function (t, i) {
      return '<div class="mom-jr"><span class="ticker-badge">' + esc(t.t) + '</span><span class="mom-jd">' + esc(t.day.slice(8, 10) + '.' + t.day.slice(5, 7) + '. · ' + t.qty + ' Stk.' + (t.stopHit ? ' · Stop' : '')) + '</span>' +
        '<span class="mom-jp">' + F.number(t.entry, 2) + ' → ' + F.number(t.exit, 2) + '</span><span class="mom-jn ' + (t.pl >= 0 ? 'up' : 'dn') + '">' + eur(t.pl) + '</span>' +
        '<button type="button" class="mom-x" data-mom-tdel="' + i + '" aria-label="Trade löschen">×</button></div>';
    }).join('');
    return '<div class="card" id="rising-trades"><div class="card-header-dotted"><span class="card-title">Meine Trades</span><span class="sector-label">' + st.n + '</span></div>' +
      '<div style="font-size:.74rem;color:var(--text-dim);line-height:1.5;margin-bottom:8px;">Deine echten Käufe und Verkäufe (inkl. ' + F.number(risk().feeEur, 0) + ' € Gebühr je Order). Hier zeigt sich, ob du mit den Signalen wirklich Geld verdienst.</div>' +
      '<div class="mom-stats"><div><b class="' + (st.sum >= 0 ? 'up' : 'dn') + '">' + (st.n ? eur(st.sum) : '–') + '</b><small>gesamt</small></div>' +
        '<div><b>' + (st.hit == null ? '–' : Math.round(st.hit) + ' %') + '</b><small>im Plus</small></div>' +
        '<div><b class="' + (st.exp >= 0 ? 'up' : 'dn') + '">' + fmtE(st.exp) + '</b><small>je Trade</small></div>' +
        '<div><b>' + (st.pf == null ? '–' : st.pf === Infinity ? '∞' : F.number(st.pf, 2)) + '</b><small>Profit-Faktor</small></div></div>' +
      (st.n ? '<div class="mom-sub" style="margin:6px 0;">Ø Gewinn ' + fmtE(st.avgW) + ' · Ø Verlust ' + fmtE(st.avgL) + ' · max. ' + st.maxStreak + ' Verluste in Folge · größter Rückgang ' + eur(st.dd) +
        (st.slip != null ? ' · Einstieg Ø ' + pct(st.slip) + ' über Signal-Kurs' : '') + '</div>' : '') +
      (st.n && st.n < 30 ? '<div style="font-size:.7rem;color:var(--tag-yellow);margin:4px 0;">Erst ab etwa 30 Trades aussagekräftig.</div>' : '') +
      (rows || '<div style="font-size:.78rem;color:var(--text-dim);padding:6px 0;">Noch keine abgeschlossenen Trades. Beim Verkaufen trägst du den echten Kurs ein.</div>') + '</div>';
  }

  function mlHtml(cfg) {
    var m = ml.m, F = window.App.Format;
    if (!m) return '<div class="card" id="rising-ml"><div class="card-header-dotted"><span class="card-title">KI-Modell</span></div><div class="cp-info" style="padding:6px 0;">Noch kein Modell. Es wird jede Nacht per GitHub Action trainiert (Actions › „KI-Modell für Signale trainieren“ – auch manuell startbar).</div></div>';
    if (m.error) return '<div class="card" id="rising-ml"><div class="card-header-dotted"><span class="card-title">KI-Modell</span></div><div class="cp-info" style="padding:6px 0;">Letztes Training: ' + esc(m.error) + '</div></div>';
    var v = m.validation || {}, b = v.base || {}, t4 = v.top40 || {};
    var de = function (x, d) { return x == null ? '–' : F.number(x, d == null ? 2 : d); };
    var NAMES = { r15: 'Anstieg 15 Min.', r30: 'Anstieg 30 Min.', r60: 'Anstieg 1 Std.', day: 'Tagesplus', gap: 'Eröffnungslücke', z: 'Abstand zur Trendlinie', slope: 'Steigung Tagestrend',
      tfrac: 'Uhrzeit (später am Tag)', rpos: 'Lage in der Tagesspanne', lrvol: 'relatives Volumen', vwapd: 'Abstand zum VWAP', idx: 'Index heute', rs: 'Stärke ggü. Index', tr: 'Mehrtagestrend', trs: 'Steigung 20 Tage', us: 'US-Aktie' };
    var bars = (v.buckets || []).map(function (x, i) {
      var w = Math.max(4, Math.min(100, 50 + (x.avg || 0) * 40));
      return '<div class="ml-b"><span>' + ['Schwächste 20 %', '20–40 %', '40–60 %', '60–80 %', 'Beste 20 %'][i] + '</span><div class="ml-bar"><i class="' + ((x.avg || 0) >= 0 ? 'up' : 'dn') + '" style="width:' + w + '%"></i></div><b class="' + ((x.avg || 0) >= 0 ? 'up' : 'dn') + '">' + pct(x.avg || 0) + '</b><small>' + (x.hit == null ? '' : Math.round(x.hit) + ' %') + '</small></div>';
    }).join('');
    return '<div class="card" id="rising-ml"><div class="card-header-dotted"><span class="card-title">KI-Modell</span></div>' +
      '<div class="cp-info" style="margin-bottom:8px;">Schätzt für jedes steigende Signal die Chance, dass es bis Börsenschluss nach ' + de(m.cost) + ' % Kosten im Plus endet. Trainiert am ' + esc(new Date(m.trainedAt).toLocaleDateString('de-DE')) + ' auf ' + m.samples + ' Signalen aus ' + m.days + ' Handelstagen (' + m.tickers + ' Aktien). Ohne Modell enden ' + de(m.baseRate, 0) + ' % im Plus.</div>' +
      '<div class="mom-wf"><b>Prüfung auf ungesehenen Tagen</b> (' + (v.testDays || 0) + ' Tage ab ' + esc(String(v.cut || '').slice(8, 10) + '.' + String(v.cut || '').slice(5, 7) + '.') + ', Treffsicherheit AUC ' + de(v.auc) + ')<br>' +
        'Alle Signale: Ø <b class="' + ((b.avg || 0) >= 0 ? 'up' : 'dn') + '">' + pct(b.avg || 0) + '</b>, ' + de(b.hit, 0) + ' % im Plus (' + (b.n || 0) + ')<br>' +
        'Beste 40 % laut KI: Ø <b class="' + ((t4.avg || 0) >= 0 ? 'up' : 'dn') + '">' + pct(t4.avg || 0) + '</b>, ' + de(t4.hit, 0) + ' % im Plus (' + (t4.n || 0) + ')' + (t4.lo != null ? ', Spanne ' + de(t4.lo) + ' … ' + de(t4.hi) + ' %' : '') + '<br>' +
        (m.usable ? '✅ Die KI trennt auf ungesehenen Tagen gute von schlechten Signalen – sie darf filtern.' : '❌ Auf ungesehenen Tagen kein klarer Vorteil – die KI wird nur angezeigt („unbestätigt“), nicht zum Filtern genutzt.') + '</div>' +
      '<div class="mom-lbl">Ergebnis nach KI-Wahrscheinlichkeit (ungesehene Tage)</div>' + bars +
      '<div class="mom-lbl">Worauf die KI am meisten achtet</div><div class="cp-info">' + (m.importance || []).map(function (x) { return (x[1] >= 0 ? '▲ ' : '▼ ') + esc(NAMES[x[0]] || x[0]); }).join(' · ') + '</div>' +
      '<div class="mom-filter"><b>Mindest-Wahrscheinlichkeit für Meldungen</b><small>Gilt nur, wenn die KI die Prüfung bestanden hat (✅). Sonst kommen alle Signale wie bisher.</small><div class="mom-chips">' +
        [[0, 'Aus'], [50, '50 %'], [55, '55 %'], [60, '60 %'], [65, '65 %']].map(function (q) { return '<button type="button" class="chip-btn' + ((cfg.minMl || 0) === q[0] ? ' active' : '') + '" data-mom-minml="' + q[0] + '">' + q[1] + '</button>'; }).join('') + '</div></div>' +
      '<div class="cp-info">Einfaches Modell (logistische Regression) mit 16 Merkmalen, jede Nacht neu trainiert. Vergangenheit ist keine Garantie; bei nur 60 Tagen Daten kann sich das Bild schnell ändern.</div></div>';
  }

  function riskHtml() {
    var r = risk();
    var row = function (key, label, desc, opts, fmtF) {
      return '<div class="mom-filter"><b>' + label + '</b><small>' + desc + '</small><div class="mom-chips">' + opts.map(function (v) {
        return '<button type="button" class="chip-btn' + (Number(r[key]) === v ? ' active' : '') + '" data-mom-risk="' + key + '" data-mom-rv="' + v + '">' + fmtF(v) + '</button>';
      }).join('') + '</div></div>';
    };
    var de = function (v) { return String(v).replace('.', ','); };
    return '<div class="card" id="rising-risk"><div class="card-header-dotted"><span class="card-title">Risiko & Depot</span></div>' +
      '<div class="mom-form"><label>Depotgröße für Trades (€)<input id="rk-depot" inputmode="numeric" class="search-input" value="' + r.depot + '"></label></div>' +
      row('riskPct', 'Risiko je Trade', 'So viel % des Depots verlierst du höchstens, wenn der Stop greift. Profis: 0,25–1 %.', [0.25, 0.5, 1, 2], function (v) { return de(v) + ' %'; }) +
      row('maxPosPct', 'Max. Positionsgröße', 'Obergrenze je Aktie, auch wenn der Stop sehr eng ist.', [10, 20, 33, 50], function (v) { return v + ' %'; }) +
      row('maxTrades', 'Max. Käufe pro Tag', 'Schützt vor Überhandeln an hektischen Tagen.', [2, 3, 5, 0], function (v) { return v ? String(v) : 'ohne'; }) +
      row('dayLossPct', 'Tagesverlust-Limit', 'Danach heute keine neuen Käufe mehr.', [0.5, 1, 2, 0], function (v) { return v ? '−' + de(v) + ' %' : 'ohne'; }) +
      row('feeEur', 'Gebühr je Order', 'Trade Republic: 1 €. Fließt in Trades und Rückblick-Test ein.', [0, 1, 4.9, 9.9], function (v) { return de(v) + ' €'; }) +
    '</div>';
  }

  function bilanzHtml() {
    var st = journalStats(), f = fee();
    var rows = st.list.map(function (e) {
      var net = e.exit ? e.ret - 2 * f : null;
      return '<div class="mom-jr"><span class="ticker-badge">' + esc(e.t) + '</span><span class="mom-jd">' + esc(e.day.slice(8, 10) + '.' + e.day.slice(5, 7) + '. ' + time(e.at)) + (e.src === '1h' ? ' · 1 Std.' : '') + '</span>' +
        '<span class="mom-jp">' + window.App.Format.number(e.px, 2) + ' → ' + (e.exit ? window.App.Format.number(e.exit, 2) : 'offen') + '</span>' +
        '<span class="mom-jn ' + (net == null ? '' : net >= 0 ? 'up' : 'dn') + '">' + (net == null ? '' : pct(net)) + '</span></div>';
    }).join('');
    return '<div class="card" id="rising-bilanz"><div class="card-header-dotted"><span class="card-title">Signal-Bilanz</span><span class="sector-label">' + st.n + '</span></div>' +
      '<div style="font-size:.74rem;color:var(--text-dim);line-height:1.5;margin-bottom:8px;">Was wäre passiert, wenn du bei jedem ersten steigenden Alarm des Tages (5-Min.-Signal bzw. 1-Std.-Anstieg) gekauft und zum Schlusskurs verkauft hättest? Abzüglich ' + String(f).replace('.', ',') + ' % Gebühren je Kauf und Verkauf.</div>' +
      '<div class="mom-chips" style="margin-bottom:8px;">' + [['all', 'Alle'], ['5m', '5-Min.-Signal'], ['1h', '1-Std.-Anstieg']].map(function (x) {
        return '<button type="button" class="chip-btn' + (jSrc === x[0] ? ' active' : '') + '" data-mom-jsrc="' + x[0] + '">' + x[1] + '</button>'; }).join('') + '</div>' +
      '<div class="mom-stats">' +
        '<div><b>' + st.n + '</b><small>abgeschlossen</small></div>' +
        '<div><b>' + (st.hit == null ? '–' : Math.round(st.hit) + ' %') + '</b><small>im Plus</small></div>' +
        '<div><b class="' + (st.avg == null ? '' : st.avg >= 0 ? 'up' : 'dn') + '">' + money(st.avg) + '</b><small>Ø je Trade</small></div>' +
        '<div><b class="' + (st.sum >= 0 ? 'up' : 'dn') + '">' + (st.n ? pct(st.sum) : '–') + '</b><small>Summe</small></div></div>' +
      (st.n > 1 ? '<div class="mom-sub" style="margin:6px 0;">Kosten je Trade ' + window.App.Format.number(st.cost, 2) + ' % (wie im Rückblick-Test) · Profit-Faktor ' + (st.pf == null ? '–' : window.App.Format.number(st.pf, 2)) +
        (st.lo != null ? ' · 90-%-Spanne ' + window.App.Format.number(st.lo, 2) + ' … ' + window.App.Format.number(st.hi, 2) + ' %' : '') + '</div>' : '') +
      (st.n < 30 ? '<div style="font-size:.7rem;color:var(--tag-yellow);margin:6px 0;">Noch zu wenige Trades für eine Aussage (ab etwa 30) – der Rückblick-Test unten liefert sofort mehr.</div>' : '') +
      (rows || '<div style="font-size:.78rem;color:var(--text-dim);padding:6px 0;">Noch keine Alarme festgehalten.</div>') +
      (st.open ? '<div style="font-size:.68rem;color:var(--text-dim);margin-top:6px;">' + st.open + ' noch offen – der Schlusskurs wird nach Börsenschluss nachgetragen.</div>' : '') +
      '<div class="mom-fee"><b>Gebühr je Kauf bzw. Verkauf</b><small>Inkl. Spread. Neobroker ca. 0,05–0,1 %, Filialbank eher 0,25 % oder mehr. Gilt auch für den Rückblick-Test.</small>' +
        '<div class="mom-chips">' + [0, 0.05, 0.1, 0.25].map(function (v) { return '<button type="button" class="chip-btn' + (Math.abs(f - v) < 0.001 ? ' active' : '') + '" data-mom-fee="' + v + '">' + String(v).replace('.', ',') + ' %</button>'; }).join('') + '</div></div>' +
    '</div>';
  }

  var btOpt = null;
  function btOptions() {
    if (btOpt) return btOpt;
    var last = btState();
    btOpt = (last && last.opt) || { seg: 'top50', delay: 0, stop: 0, fee: fee() };
    if (!btOpt.sess) btOpt.sess = 'reg';
    if (btOpt.slip == null) btOpt.slip = 0.05;
    if (!btOpt.size) btOpt.size = 1000;
    return btOpt;
  }
  function backtestHtml(cfg) {
    var o = btOptions(), r = btState();
    var seg = [['watchlist', 'Watchlist'], ['top50', 'Top 50'], ['top100', 'Top 100'], ['dax', 'DAX'], ['sp100', 'USA Top 100'], ['rand', 'Zufällige 100']];
    var slp = [[0, '0 %'], [0.05, '0,05 %'], [0.1, '0,1 %'], [0.2, '0,2 %']];
    var szs = [[500, '500 €'], [1000, '1.000 €'], [2500, '2.500 €'], [5000, '5.000 €']];
    var de2 = function (v, d) { return v == null ? '–' : window.App.Format.number(v, d == null ? 2 : d); };
    var dl = [[0, 'sofort'], [3, '15 Min. später']];
    var ss = [['reg', 'regulär'], ['pre', 'USA vorbörslich']];
    var sp = [[0, 'ohne'], [1, '−1 %'], [2, '−2 %'], [3, '−3 %'], ['signal', 'Signal-Stop']];
    var chips = function (key, arr) {
      return '<div class="mom-chips">' + arr.map(function (a) { return '<button type="button" class="chip-btn' + (String(o[key]) === String(a[0]) ? ' active' : '') + '" data-bt-' + key + '="' + a[0] + '">' + a[1] + '</button>'; }).join('') + '</div>';
    };
    var table = '';
    if (r && r.rows) {
      table = '<div style="font-size:.7rem;color:var(--text-dim);margin:10px 0 6px;">Stand ' + esc(new Date(r.at).toLocaleDateString('de-DE')) + ' · ' + r.ok + ' von ' + r.stocks + ' Aktien · ' + r.days + ' Handelstage' + (r.range === '1mo' ? ' (nur 1 Monat – Proxy neu bereitstellen für 60 Tage)' : '') + (r.cancelled ? ' · abgebrochen' : '') +
        ' · ' + esc((seg.filter(function (x) { return x[0] === r.opt.seg; })[0] || [0, ''])[1]) + (r.opt.sess === 'pre' ? ', vorbörslich' : '') + ', Einstieg ' + (r.opt.delay ? '15 Min. später' : 'sofort') + ', Stop ' + (r.opt.stop === 'signal' ? 'Signal' : r.opt.stop ? '−' + r.opt.stop + ' %' : 'ohne') + ', Gebühr ' + String(r.opt.fee).replace('.', ',') + ' %</div>' +
        (r.cost != null ? '<div style="font-size:.68rem;color:var(--text-dim);margin-bottom:6px;">Kosten je Trade (Kauf + Verkauf): ' + de2(r.cost) + ' % = Spread/Gebühr ' + de2(r.opt.fee) + ' % + Slippage ' + de2(r.opt.slip) + ' % je Seite + ' + de2(r.opt.feeEur, 0) + ' € je Order bei ' + de2(r.opt.size, 0) + ' € Ordergröße</div>' : '') +
        '<table class="mom-bt"><thead><tr><th>Schwelle</th><th>Trades</th><th>im Plus</th><th>Ø netto</th><th>90-%-Spanne</th></tr></thead><tbody>' +
        r.rows.map(function (x) {
          var cur = Math.abs(x.th - cfg.minRise) < 0.01, best = r.best != null && Math.abs(x.th - r.best) < 0.01;
          var span = x.lo != null ? '<span class="' + (x.lo > 0 ? 'up' : x.hi < 0 ? 'dn' : '') + '">' + de2(x.lo) + ' … ' + de2(x.hi) + '</span>' : '–';
          return '<tr class="' + (best ? 'best' : '') + '"><td>' + String(x.th).replace('.', ',') + ' %' + (cur ? ' •' : '') + (best ? ' ★' : '') + '</td><td>' + x.n + '</td><td>' + (x.hit == null ? '–' : Math.round(x.hit) + ' %') + '</td>' +
            '<td class="' + (x.avg == null ? '' : x.avg >= 0 ? 'up' : 'dn') + '">' + money(x.avg) + '</td><td>' + span + '</td></tr>';
        }).join('') +
        '<tr class="base"><td>Vergleich*</td><td>' + r.base.n + '</td><td>' + (r.base.hit == null ? '–' : Math.round(r.base.hit) + ' %') + '</td><td class="' + (r.base.avg >= 0 ? 'up' : 'dn') + '">' + money(r.base.avg) + '</td><td></td></tr>' +
        '</tbody></table>' +
        (function () {
          var me = r.rows.filter(function (x) { return Math.abs(x.th - cfg.minRise) < 0.01; })[0];
          if (!me || !me.n || me.pf === undefined) return '';
          return '<div class="mom-sub" style="margin-top:8px;line-height:1.6;">Bei deiner Schwelle ' + String(me.th).replace('.', ',') + ' %: <b>' + eur(me.exp) + '</b> je Trade bei ' + de2(r.opt.size, 0) + ' € · Profit-Faktor <b>' + de2(me.pf) + '</b> · max. ' + me.maxStreak + ' Verluste in Folge · größter Rückgang ' + eur(me.dd) +
            (r.limited && r.maxTrades ? '<br>Mit höchstens ' + r.maxTrades + ' Käufen pro Tag: ' + r.limited.n + ' Trades, Ø ' + money(r.limited.avg) + ', zusammen ' + eur(r.limited.sum * r.opt.size / 100) : '') + '</div>';
        })() +
        (r.wf ? '<div class="mom-wf"><b>Test auf ungesehenen Tagen</b><br>Schwelle auf den ersten ' + r.wf.isDays + ' Tagen gewählt: <b>' + String(r.wf.th).replace('.', ',') + ' %</b> (dort Ø ' + money(r.wf.is.avg) + ').<br>Auf den letzten ' + r.wf.oosDays + ' Tagen (ab ' + esc(r.wf.cut.slice(8, 10) + '.' + r.wf.cut.slice(5, 7) + '.') + '): <b class="' + (r.wf.oos.avg >= 0 ? 'up' : 'dn') + '">Ø ' + money(r.wf.oos.avg) + '</b> bei ' + r.wf.oos.n + ' Trades, ' + (r.wf.oos.hit == null ? '–' : Math.round(r.wf.oos.hit) + ' %') + ' im Plus' +
          (r.wf.oos.lo != null ? ', Spanne ' + de2(r.wf.oos.lo) + ' … ' + de2(r.wf.oos.hi) + ' %' : '') + '.<br>' +
          (r.wf.oos.n < 20 ? 'Zu wenige Trades für ein Urteil.' : r.wf.oos.lo > 0 ? '✅ Hält auch auf ungesehenen Tagen – ein gutes Zeichen.' : r.wf.oos.avg > 0 ? '🟡 Im Plus, aber die Spanne schließt einen Verlust nicht aus.' : '❌ Auf ungesehenen Tagen im Minus – das gute Ergebnis oben ist vermutlich Zufall.') + '</div>' : '') +
        '<div style="font-size:.66rem;color:var(--text-dim);line-height:1.5;margin-top:6px;">• = deine Einstellung · ★ = bester Ø-Gewinn je Trade (mind. 20 Trades) · 90-%-Spanne: so weit kann der echte Durchschnitt wegen Zufall daneben liegen – nur wenn auch die Untergrenze über 0 liegt (grün), ist der Vorteil belastbar. *Vergleich: jeden Tag 30 Min. nach Börsenstart kaufen, egal ob Signal.</div>' +
        (r.filters ? '<div class="mom-lbl" style="margin-top:14px;">Filter-Vergleich bei Schwelle ' + String(r.fth).replace('.', ',') + ' %</div>' +
          '<table class="mom-bt"><thead><tr><th>Nur Signale mit …</th><th>Trades</th><th>im Plus</th><th>Ø netto</th></tr></thead><tbody>' +
          r.filters.map(function (x, i) {
            var better = i > 0 && x.s.n >= 20 && r.filters[0].s.avg != null && x.s.avg > r.filters[0].s.avg + 0.05;
            return '<tr class="' + (i === 0 ? 'base' : better ? 'best' : '') + '"><td>' + esc(x.k) + (better ? ' ★' : '') + '</td><td>' + x.s.n + '</td><td>' + (x.s.hit == null ? '–' : Math.round(x.s.hit) + ' %') + '</td>' +
              '<td class="' + (x.s.avg == null ? '' : x.s.avg >= 0 ? 'up' : 'dn') + '">' + money(x.s.avg) + '</td></tr>';
          }).join('') + '</tbody></table>' +
          '<div style="font-size:.66rem;color:var(--text-dim);line-height:1.5;margin-top:6px;">★ = besserer Ø-Gewinn als ohne Filter (mind. 20 Trades). Lohnt sich ein Filter, stelle ihn unter Einstellungen auf „Filtern“. VWAP zeigt die App nur an.</div>' : '') +
        (r.best != null && Math.abs(r.best - cfg.minRise) > 0.01 ? '<div class="mom-actions"><button type="button" class="chip-btn active" id="bt-apply">Schwelle ' + String(r.best).replace('.', ',') + ' % übernehmen</button></div>' : '') +
        (r.best != null && r.rows.filter(function (x) { return x.th === r.best; })[0].avg <= 0 ? '<div style="font-size:.72rem;color:var(--tag-yellow);margin-top:6px;">Auch die beste Schwelle war nach Gebühren im Minus – mit diesen Einstellungen hätte die Regel kein Geld verdient.</div>' : '');
    }
    return '<div class="card" id="rising-bt"><div class="card-header-dotted"><span class="card-title">Rückblick-Test (60 Tage)</span></div>' +
      '<div style="font-size:.74rem;color:var(--text-dim);line-height:1.5;margin-bottom:8px;">Spielt unsere Regel auf den 5-Minuten-Kursen der letzten 60 Handelstage durch: Kauf beim ersten steigenden Signal des Tages, Verkauf zum Schlusskurs (oder am Stop). Für jede Mindestbewegung getrennt.</div>' +
      '<div class="mom-lbl">Aktien</div>' + chips('seg', seg) +
      '<div class="mom-lbl">Handelszeit</div>' + chips('sess', ss) +
      (o.sess === 'pre' ? '<div style="font-size:.68rem;color:var(--text-dim);margin-top:4px;">Nur US-Aktien der Auswahl: Signal zwischen 10:15 und 15:30 Uhr, Verkauf zum US-Schlusskurs (22 Uhr). Vergleiche mit „regulär“ und Auswahl „USA Top 100“.</div>' : '') +
      '<div class="mom-lbl">Einstieg</div>' + chips('delay', dl) +
      '<div class="mom-lbl">Stop</div>' + chips('stop', sp) +
      '<div class="mom-lbl">Slippage je Kauf/Verkauf</div>' + chips('slip', slp) +
      '<div class="mom-lbl">Ordergröße (für feste Gebühr und €-Werte)</div>' + chips('size', szs) +
      '<div class="mom-actions"><button type="button" class="chip-btn active" id="bt-run">' + (bt.running ? 'Läuft… ' + bt.done + ' / ' + bt.total + ' (tippen = abbrechen)' : '▶ Test starten') + '</button></div>' +
      '<div style="height:4px;background:var(--bg-tertiary);border-radius:2px;margin-top:10px;overflow:hidden;' + (bt.running ? '' : 'display:none;') + '"><div id="bt-fill" style="height:100%;width:' + (bt.total ? Math.round(bt.done / bt.total * 100) : 0) + '%;background:var(--accent-purple-light, #818cf8);"></div></div>' +
      table +
      '<div style="font-size:.66rem;color:var(--text-dim);line-height:1.5;margin-top:8px;">Spread-Gebühr wie in der Signal-Bilanz, feste Gebühr und Käufe pro Tag aus „Risiko & Depot“. „Zufällige 100“ testet auch Aktien, die schlecht gelaufen sind – die Top-Listen enthalten nur die heute Großen und schmeicheln. Quartalszahlen-Tage kann der Test nicht herausfiltern. Yahoo liefert 5-Min.-Kurse nur für 60 Tage; Vergangenheit ist keine Garantie.</div></div>';
  }
  var FILTERS = [
    ['fMarket', 'Gesamtmarkt', 'Steigend nur, wenn DAX bzw. S&P 500 (vorbörslich der S&P-Future) heute im Plus ist; fallend gespiegelt.'],
    ['fVol', 'Volumen', 'Umsatz der letzten 15 Min. mindestens 1,5-mal so hoch wie sonst um diese Uhrzeit. Prüft nur der Alarm-Worker.'],
    ['fTrend', 'Mehrtagestrend', 'Trendkanal der letzten 20 Tage zeigt in dieselbe Richtung. Holt der Alarm-Worker morgens vor Börsenstart.'],
    ['fRS', 'Relative Stärke', 'Steigend nur, wenn die Aktie heute stärker ist als ihr Index (DAX bzw. S&P 500). Einer der stabilsten Filter für Tagesbewegungen.'],
    ['fEarn', 'Quartalszahlen', 'Warnung bzw. keine Meldung, wenn die Firma heute oder am nächsten Handelstag Zahlen vorlegt – dann drohen große Kurssprünge.']
  ];
  function filterRows(cfg) {
    var modes = [['off', 'Aus'], ['mark', 'Markieren'], ['filter', 'Filtern']];
    return '<div style="font-size:.78rem;font-weight:700;margin:14px 0 2px;">Signale prüfen</div>' +
      '<div style="font-size:.68rem;color:var(--text-dim);line-height:1.5;margin-bottom:4px;">Markieren = Meldung kommt mit Hinweis („gegen den Markt“). Filtern = keine Meldung. Am besten erst im Rückblick-Test vergleichen.</div>' +
      '<div class="mom-filter"><b>Mindestqualität für Meldungen</b><small>★ = Anzahl bestandener Prüfungen (Markt, Trend, Volumen, relative Stärke, keine Zahlen). Höher = weniger, aber bessere Meldungen.</small><div class="mom-chips">' +
        [[0, 'Alle'], [2, '★★'], [3, '★★★'], [4, '★★★★']].map(function (q) {
          return '<button type="button" class="chip-btn' + ((cfg.minQ || 0) === q[0] ? ' active' : '') + '" data-mom-minq="' + q[0] + '">' + q[1] + '</button>';
        }).join('') + '</div></div>' +
      FILTERS.map(function (f) {
        return '<div class="mom-filter"><b>' + f[1] + '</b><small>' + f[2] + '</small><div class="mom-chips">' + modes.map(function (m) {
          return '<button type="button" class="chip-btn' + ((cfg[f[0]] || 'mark') === m[0] ? ' active' : '') + '" data-mom-f="' + f[0] + '" data-mom-fv="' + m[0] + '">' + m[1] + '</button>';
        }).join('') + '</div></div>';
      }).join('');
  }
  /** Kleine Merkmale am Signal: Markt, Trend, Volumen, VWAP */
  function sigTags(s) {
    var t = [], up = s.dir !== 'down';
    if (s.mkt === true) t.push(['ok', 'Markt ' + (s.idx != null ? pct(s.idx) : (up ? '↑' : '↓'))]);
    if (s.mkt === false) t.push(['bad', 'gegen den Markt' + (s.idx != null ? ' (' + pct(s.idx) + ')' : '')]);
    if (s.tOk === true) t.push(['ok', 'Trend ' + (up ? '↑' : '↓')]);
    if (s.tOk === false) t.push(['bad', 'gegen den Trend']);
    if (s.vOk === true) t.push(['ok', 'Volumen ' + String(s.rvol).replace('.', ',') + '×']);
    if (s.vOk === false) t.push(['bad', 'wenig Volumen' + (s.rvol != null ? ' (' + String(s.rvol).replace('.', ',') + '×)' : '')]);
    if (s.vwapOk === true) t.push(['ok', up ? 'über VWAP' : 'unter VWAP']);
    if (s.vwapOk === false) t.push(['bad', up ? 'unter VWAP' : 'über VWAP']);
    if (s.rsOk === true) t.push(['ok', (up ? 'stärker' : 'schwächer') + ' als Markt ' + pct(s.rs)]);
    if (s.rsOk === false) t.push(['bad', (up ? 'schwächer' : 'stärker') + ' als Markt ' + pct(s.rs)]);
    if (s.earn) t.push(['bad', 'Zahlen ' + s.earn]);
    if (s.qMax) t.unshift([s.q >= Math.min(4, s.qMax) ? 'ok' : s.q <= 1 ? 'bad' : '', '★' + s.q + ' von ' + s.qMax]);
    if (s.ml != null && up) {
      var good = ml.m && ml.m.good ? ml.m.good * 100 : 55, usable = ml.m && ml.m.usable;
      t.unshift([usable ? (s.ml >= good ? 'ok' : s.ml < 45 ? 'bad' : '') : '', 'KI ' + s.ml + ' %' + (usable ? '' : ' (unbestätigt)')]);
    }
    if (s.ageMin != null && s.ageMin >= 8) t.push(['bad', 'Kurs ' + s.ageMin + ' Min. alt']);
    return t.length ? '<div class="mom-tags">' + t.map(function (x) { return '<span class="mom-tag ' + x[0] + '">' + esc(x[1]) + '</span>'; }).join('') + '</div>' : '';
  }
  function hourRow(x) {
    var dn = x.r60 < 0;
    return '<div class="mom-row" data-mom-t="' + esc(x.t) + '" role="button" tabindex="0">' +
      '<div class="mom-l"><div class="mom-top"><span class="ticker-badge">' + esc(x.t) + '</span><span class="mom-name">' + esc(x.n || '') + '</span></div>' +
        '<div class="mom-sub">' + window.App.Format.number(x.px, 2) + ' · 15 Min. ' + pct(x.r15) + (x.pre ? ' · vorbörslich' : '') + '</div>' +
        (!dn ? '<div class="mom-stop">' + (held[x.t] ? '<b>gekauft</b>' : '<button type="button" class="mom-buy" data-mom-buy="' + esc(x.t) + '">Gekauft</button>') + '</div>' : '') +
      '</div>' +
      '<div class="mom-r"><div class="mom-r15' + (dn ? ' dn' : '') + '">' + pct(x.r60) + '<small>1 Std.</small></div><div class="mom-day">Tag ' + pct(x.day) + '</div></div></div>';
  }
  function hourHtml(hour, hourDown, hMin, ls) {
    return '<div class="card" id="rising-hour"><div class="card-header-dotted"><span class="card-title">In der letzten Stunde</span><span class="sector-label">' + hour.length + '</span></div>' +
      '<div style="font-size:.72rem;color:var(--text-dim);margin-bottom:6px;">Mindestens ' + hMin + ' % in 60 Minuten' + (ls ? ' · Stand ' + time(ls.at) + ' Uhr' : '') + '</div>' +
      (hour.length ? hour.map(hourRow).join('') : '<div style="font-size:.78rem;color:var(--text-dim);padding:8px 0;">' + (ls && ls.hour ? 'Gerade keine Aktie, die in der letzten Stunde um ' + hMin + ' % oder mehr gestiegen ist.' : 'Erscheint ab der nächsten Prüfung.') + '</div>') +
      (hourDown.length ? '<div class="mom-lbl" style="margin-top:12px;">Gefallen (−' + hMin + ' % oder mehr)</div>' + hourDown.map(hourRow).join('') : '') +
    '</div>';
  }
  function watchHtml(watch) {
    var why = function (w) { return String(w || '').split(',').map(function (x) { return x === '5m' ? '5-Min.-Signal' : x === '1h' ? '1-Std.-Anstieg' : x; }).join(' + '); };
    var rows = watch.map(function (x) {
      var dn = x.dir === 'down', c2 = x.cur, s2 = x.since;
      var good = s2 == null ? '' : (dn ? s2 <= 0 : s2 >= 0) ? '' : ' dn';
      return '<div class="mom-row" data-mom-t="' + esc(x.t) + '" role="button" tabindex="0">' +
        '<div class="mom-l"><div class="mom-top"><span class="ticker-badge">' + esc(x.t) + '</span><span class="mom-name">' + esc(x.n || '') + '</span></div>' +
          '<div class="mom-sub">' + (dn ? '📉 ' : '📈 ') + 'seit ' + esc(time(x.at)) + ' Uhr · ' + esc(why(x.why)) + (x.hits > 1 ? ' · ' + x.hits + '× aufgefallen' : '') + '</div>' +
          '<div class="mom-sub">' + window.App.Format.number(x.px, 2) + ' → ' + (c2 ? window.App.Format.number(c2.px, 2) : '–') + '</div>' +
          (c2 ? '<div class="mom-tags"><span class="mom-tag">Tag ' + pct(c2.day) + '</span><span class="mom-tag">1 Std. ' + pct(c2.r60) + '</span></div>' : '') +
          (!dn ? '<div class="mom-stop">' + (held[x.t] ? '<b>gekauft</b>' : '<button type="button" class="mom-buy" data-mom-buy="' + esc(x.t) + '">Gekauft</button>') + '</div>' : '') +
        '</div>' +
        '<div class="mom-r"><div class="mom-r15' + (s2 != null && s2 < 0 ? ' dn' : '') + good.replace(' dn', '') + '">' + (s2 == null ? '–' : pct(s2)) + '<small>seit Meldung</small></div></div></div>';
    }).join('');
    return '<div class="card" id="rising-watch"><div class="card-header-dotted"><span class="card-title">Heute im Blick</span><span class="sector-label">' + watch.length + '</span></div>' +
      '<div style="font-size:.72rem;color:var(--text-dim);margin-bottom:6px;line-height:1.45;">Jede Aktie, die heute ein 5-Min.-Signal hatte oder in einer Stunde stark gestiegen ist, bleibt hier bis Börsenschluss – mit Kurs bei der ersten Meldung und jetzt.</div>' +
      (rows || '<div style="font-size:.78rem;color:var(--text-dim);padding:8px 0;">Heute ist noch nichts aufgefallen.</div>') +
    '</div>';
  }
  var held = {};
  function sigRow(s, showTime) {
    var dn = s.dir === 'down';
    var bo = /^(Vorbörslich · )?(Ausbruch|Durchbruch)/.test(String(s.kind || ''));
    return '<div class="mom-row" data-mom-t="' + esc(s.t) + '" role="button" tabindex="0">' +
      '<div class="mom-l"><div class="mom-top"><span class="ticker-badge">' + esc(s.t) + '</span><span class="mom-name">' + esc(s.n || '') + '</span></div>' +
        '<div class="mom-sub">' + (showTime && s.at ? esc(time(s.at)) + ' Uhr · ' : '') + '<span class="mom-kind' + (bo ? (dn ? ' bd' : ' bo') : '') + '">' + (showTime ? (dn ? '📉 ' : '📈 ') : '') + esc(s.kind || '') + '</span>' +
        (s.nr ? ' · ' + s.nr + '. Meldung heute' : '') + '</div>' + sigTags(s) +
        (!dn && s.stop ? '<div class="mom-stop">Stop-Vorschlag ' + window.App.Format.number(s.stop, 2) + ' (' + pct(s.stopPct != null ? s.stopPct : (s.stop / s.px - 1) * 100) + ')' +
          (held[s.t] ? ' · <b>gekauft</b>' : ' · <button type="button" class="mom-buy" data-mom-buy="' + esc(s.t) + '" data-mom-at="' + esc(s.at || '') + '">Gekauft</button>') + '</div>' : '') +
      '</div>' +
      '<div class="mom-r"><div class="mom-r15' + (dn ? ' dn' : '') + '">' + pct(s.r15) + '<small>15 Min.</small></div><div class="mom-day">Tag ' + pct(s.day) + '</div></div></div>';
  }

  function initRising() {
    var c = document.getElementById('app-view-content');
    if (!c) return;
    risingEl = c;
    clearInterval(risingTimer);
    renderRising(c);
    loadServer().then(function () { if (!isBusy()) renderRising(c); });
    risingTimer = setInterval(function () {
      if (!document.body.contains(c) || location.hash.indexOf('#/rising') !== 0) { clearInterval(risingTimer); return; }
      if (document.hidden || isBusy() || bt.running) return;   // während des Ladens nicht neu aufbauen
      if (Date.now() - srv.loadedAt > 55000) loadServer().then(function () { if (!isBusy()) renderRising(c); });
      else renderRising(c);
    }, 30000);
    // Fortschritt live anzeigen – Elemente jedes Mal neu suchen, damit ein Neuaufbau nichts einfriert
    clearInterval(progTimer);
    wasBusy = isBusy();
    progTimer = setInterval(function () {
      if (!document.body.contains(c) || location.hash.indexOf('#/rising') !== 0) { clearInterval(progTimer); return; }
      var busy = isBusy(), pr = window.App.Live ? window.App.Live.getProgress() : {};
      if (busy) {
        var btn = c.querySelector('#rising-run'), bar = c.querySelector('#rising-bar'), fill = c.querySelector('#rising-bar-fill');
        if (btn) btn.textContent = 'Lädt… ' + (pr.done || 0) + ' / ' + (pr.total || 0) + (pr.fail ? ' · ' + pr.fail + ' Fehler' : '');
        if (bar) bar.style.display = '';
        if (fill && pr.total) fill.style.width = Math.round(pr.done / pr.total * 100) + '%';
      } else if (wasBusy) {
        renderRising(c);                                         // fertig: Ergebnis zeigen
      }
      if (bt.running) {
        var bb = c.querySelector('#bt-run'), bf = c.querySelector('#bt-fill');
        if (bb) bb.textContent = 'Läuft… ' + bt.done + ' / ' + bt.total + ' (tippen = abbrechen)';
        if (bf && bt.total) bf.style.width = Math.round(bt.done / bt.total * 100) + '%';
      }
      wasBusy = busy;
    }, 400);
  }

  function isBusy() {
    var L = window.App.Live;
    return auto.running || !!(L && L.getProgress().running);
  }

  function pushHtml() {
    var on = !!srv.sub, d = srv.data, e = srv.err, sl = d && d.latest;
    var st;
    if (e) st = e.setup ? 'Alarm-Worker ist da, aber der KV-Speicher ALARM fehlt (Schritt 2 der Anleitung).' :
      e.status === 401 ? 'App-Passwort fehlt oder ist falsch (Menü ⋮ › Sync & Passwort).' :
      'Alarm-Worker nicht erreichbar – eingerichtet? Anleitung oben in workers/alarm-worker.js.';
    else if (d) st = (on ? 'An' : 'Aus') + ' · ' + d.devices + (d.devices === 1 ? ' Gerät' : ' Geräte') + ' · ' + (d.tickers || 0) + ' Aktien bekannt' +
      (sl && sl.at ? ' · zuletzt geprüft ' + time(sl.at) + ' Uhr' + (sl.ok != null ? ' (' + sl.ok + ' Kurse)' : '') : ' · noch keine Prüfung');
    else st = 'Wird geladen…';
    return '<div class="mom-set" style="margin-top:8px;border-top:1px dashed var(--border-color);"><div><b>Push bei geschlossener App</b><small>' + esc(st) + '</small></div>' +
        '<button type="button" class="ui-switch' + (on ? ' on' : '') + '" id="mom-push" role="switch" aria-checked="' + on + '" aria-label="Push an/aus"></button></div>' +
      (sl && sl.errors && sl.errors.length ? '<div style="font-size:.68rem;color:var(--bearish);margin-top:4px;">Worker-Hinweis: ' + esc(sl.errors[0]) + '</div>' : '') +
      '<div class="mom-actions"><button type="button" class="chip-btn" id="mom-test">Test-Nachricht</button><button type="button" class="chip-btn" id="mom-srv-run">Worker jetzt prüfen lassen</button></div>' +
      '<details style="margin-top:8px;"><summary style="font-size:.72rem;color:var(--text-dim);cursor:pointer;">Adresse des Alarm-Workers</summary>' +
        '<div style="display:flex;gap:6px;margin-top:6px;"><input id="mom-url" class="form-input" style="flex:1;min-width:0;font-size:.78rem;" value="' + esc(workerUrl()) + '" inputmode="url" autocomplete="off" spellcheck="false">' +
        '<button type="button" class="chip-btn" id="mom-url-save">Speichern</button></div></details>';
  }

  function renderRising(c) {
    var mk = marketsOpen(), on = autoOn(), cfg = localCfg();
    var ls = auto.lastScan, sl = srv.data && srv.data.latest;
    // Jüngste Prüfung zeigen: App selbst oder Alarm-Worker (läuft auch bei geschlossener App)
    if (sl && sl.at && Array.isArray(sl.signals) && (!ls || sl.at > ls.at)) ls = { at: sl.at, ok: sl.ok, total: sl.requested, fail: sl.requested && sl.ok < sl.requested ? sl.requested - sl.ok : 0, signals: sl.signals, falls: sl.falls || [], closed: sl.closed, from: 'Worker', hour: sl.hour, hourDown: sl.hourDown, hourMin: sl.hourMin, track: sl.track };
    var L = window.App.Live, pr = L ? L.getProgress() : {};
    var age = ls ? Math.round((Date.now() - new Date(ls.at).getTime()) / 60000) : null;
    var list = ls ? (ls.signals || []) : [];
    var falls = ls ? (ls.falls || []) : [];
    // US vorbörslich kann nur der Alarm-Worker (die App lädt reguläre Kurse): seine Treffer dazunehmen
    if (!ls || !ls.from) {
      var preAge = sl && sl.at ? Date.now() - new Date(sl.at).getTime() : Infinity;
      if (preAge < 12 * 60000) {
        var have = {};
        list.concat(falls).forEach(function (x) { have[x.t] = 1; });
        list = list.concat((sl.signals || []).filter(function (x) { return x.pre && !have[x.t]; }));
        falls = falls.concat((sl.falls || []).filter(function (x) { return x.pre && !have[x.t]; }));
      }
    }
    var busy = auto.running || pr.running;
    var next = on && auto.lastRun ? Math.max(0, Math.round((auto.lastRun + INTERVAL - Date.now()) / 60000)) : null;
    var status = workerActive() && !busy ? 'Der Alarm-Worker prüft alle 5 Min. im Hintergrund – die App zeigt nur sein Ergebnis und lädt nicht selbst' : busy ? 'Lädt gerade… ' + (pr.done || 0) + ' / ' + (pr.total || 0) :
      !on ? 'Aus – nur auf Knopfdruck' :
      (!mk.eu && !mk.us ? 'Wartet auf die Handelszeit (Europa ab 9:15, USA ab 15:45 Uhr' + (cfg.usPre !== false ? ', vorbörslich per Alarm-Worker ab 10:15 Uhr' : '') + ')' : 'An' + (next != null ? ' · nächste Prüfung in ' + (next || 'unter 1') + ' Min.' : ''));
    var sub = ls ? (ls.from ? 'Alarm-Worker · ' : '') + 'Stand ' + time(ls.at) + ' Uhr' + (age != null ? ' (vor ' + (age < 1 ? 'unter 1' : age) + ' Min.)' : '') + ' · ' + (ls.ok || 0) + (ls.total ? ' von ' + ls.total : '') + ' Kurse geladen' + (ls.fail ? ' · ' + ls.fail + ' Fehler' : '') + (ls.cancelled ? ' · abgebrochen' : '') : 'Noch keine Prüfung';
    var day = localDay(mk.day);
    // Heute gemeldet: App + Worker zusammen, doppelte (gleiche Aktie, Richtung, Minute) nur einmal
    var seen = {}, merged = [];
    day.log.concat((srv.data && srv.data.today) || []).forEach(function (x) {
      var k = x.t + '|' + (x.dir || 'up') + '|' + String(x.at || '').slice(0, 16);
      if (!seen[k]) { seen[k] = 1; merged.push(x); }
    });
    merged.sort(function (a, b) { return String(b.at || '') < String(a.at || '') ? -1 : 1; });
    day = { day: day.day, counts: day.counts, log: merged };
    var rises = [0.5, 0.75, 1, 1.5, 2];
    // Letzte Stunde: aus der jüngsten Prüfung (App oder Worker)
    var hour = (ls && ls.hour) || [], hourDown = (ls && ls.hourDown) || [], hMin = (ls && ls.hourMin) || cfg.hourMin || 5;
    // Heute im Blick: App + Worker zusammen (frühester Eintrag zählt), aktueller Kurs aus der jüngsten Prüfung
    var seenAll = {};
    [localDay(mk.day).seen || {}, (srv.data && srv.data.seen) || {}].forEach(function (src) {
      Object.keys(src).forEach(function (t) {
        var x = src[t], y = seenAll[t];
        if (!y) { seenAll[t] = Object.assign({}, x); return; }
        if (String(x.at) < String(y.at)) { y.at = x.at; y.px = x.px; }
        String(x.why || '').split(',').forEach(function (w) { if (w && y.why.indexOf(w) === -1) y.why += ',' + w; });
        y.hits = Math.max(y.hits || 1, x.hits || 1);
      });
    });
    var trA = (auto.lastScan && auto.lastScan.track) || {}, trW = (sl && sl.track) || {};
    var newerW = sl && sl.at && (!auto.lastScan || sl.at > auto.lastScan.at);
    var curOf = function (t) { return (newerW ? trW[t] || trA[t] : trA[t] || trW[t]) || null; };
    var watch = Object.keys(seenAll).map(function (t) {
      var x = seenAll[t], c2 = curOf(t);
      x.cur = c2; x.since = c2 && x.px ? (c2.px / x.px - 1) * 100 : null;
      return x;
    }).sort(function (a, b) { return (b.since == null ? -999 : b.since) - (a.since == null ? -999 : a.since); });
    held = {};
    positions().forEach(function (p) { held[p.t] = 1; });
    var sigByT = {};
    day.log.slice().reverse().concat(list).forEach(function (x) { if (x.dir !== 'down') sigByT[x.t] = x; });
    watch.concat(hour).forEach(function (x) {
      if (sigByT[x.t] || x.dir === 'down') return;
      var px = x.cur ? x.cur.px : x.px;
      if (px) sigByT[x.t] = { t: x.t, n: x.n, px: px, stop: px * 0.98, dir: 'up' };
    });

    var html = '<div class="view-container">' +
      '<div class="page-head"><div><h2 style="font-size:1.25rem;font-weight:700;margin-bottom:4px;">Letzte 5 Minuten</h2>' +
      '<div style="font-size:.78rem;color:var(--text-dim);line-height:1.45;">Genau die Aktien, die bei der jüngsten Prüfung nach unseren Regeln gestiegen oder gefallen sind. Die Kurse werden wie bei „Kurse neu laden“ geholt.</div></div></div>' +

      '<div class="card" id="rising-card"><div class="card-header-dotted"><span class="card-title">Gestiegen in den letzten 5 Minuten</span><span class="sector-label">' + list.length + '</span></div>' +
        '<div style="font-size:.72rem;color:var(--text-dim);margin-bottom:6px;">' + esc(sub) + '</div>' +
        (list.length ? list.map(function (s) { return sigRow(s, false); }).join('') :
          '<div class="state-box" style="padding:14px 6px;"><p style="font-size:.8rem;">' + (ls ? 'Bei der letzten Prüfung ist keine Aktie nach unseren Regeln gestiegen.' : 'Noch keine Prüfung – tippe unten auf „Jetzt alle Kurse laden und prüfen“.') + '</p></div>') +
        (ls && ls.closed ? '<div style="font-size:.7rem;color:var(--text-dim);margin-top:6px;">Börsen geschlossen – Werte vom letzten Handelstag, ohne Meldung.</div>' : '') +
        (ls && age > 10 && on && (mk.eu || mk.us) ? '<div style="font-size:.72rem;color:var(--tag-yellow);margin-top:8px;">Die letzte Prüfung ist älter als 10 Minuten – die nächste läuft gleich.</div>' : '') +
        '<div class="mom-actions"><button type="button" class="chip-btn active" id="rising-run">' + (busy ? 'Lädt… ' + (pr.done || 0) + ' / ' + (pr.total || 0) : '⟳ Jetzt alle Kurse laden und prüfen') + '</button></div>' +
        '<div id="rising-bar" style="height:4px;background:var(--bg-tertiary);border-radius:2px;margin-top:10px;overflow:hidden;' + (busy ? '' : 'display:none;') + '">' +
          '<div id="rising-bar-fill" style="height:100%;width:' + (busy && pr.total ? Math.round(pr.done / pr.total * 100) : 0) + '%;background:var(--accent-purple-light, #818cf8);transition:width .2s;"></div></div>' +
      '</div>' +

      '<div class="card" id="falling-card"><div class="card-header-dotted"><span class="card-title">Gefallen in den letzten 5 Minuten</span><span class="sector-label">' + falls.length + '</span></div>' +
        '<div style="font-size:.72rem;color:var(--text-dim);margin-bottom:6px;">' + esc(sub) + '</div>' +
        (falls.length ? falls.map(function (s) { return sigRow(s, false); }).join('') :
          '<div class="state-box" style="padding:14px 6px;"><p style="font-size:.8rem;">' + (ls ? (ls.falls ? 'Bei der letzten Prüfung ist keine Aktie nach unseren Regeln gefallen.' : 'Fallende Kurse werden ab der nächsten Prüfung erkannt.') : 'Noch keine Prüfung.') + '</p></div>') +
      '</div>' +

      hourHtml(hour, hourDown, hMin, ls) +
      watchHtml(watch) +
      positionsHtml(sigByT) +
      tradesHtml() +
      mlHtml(cfg) +
      riskHtml() +

      '<div class="card" id="rising-set"><div class="card-header-dotted"><span class="card-title">Einstellungen</span></div>' +
        '<div class="mom-set"><div><b>Alle 5 Min. automatisch</b><small>Wie „Kurse neu laden“, solange die App offen ist. ' + esc(status) + '</small></div>' +
          '<button type="button" class="ui-switch' + (on ? ' on' : '') + '" id="mom-auto" role="switch" aria-checked="' + on + '" aria-label="Automatisch laden an/aus"></button></div>' +
        '<div class="mom-set"><div><b>Fallende Kurse melden</b><small>Auch eine Meldung (📉), wenn eine Aktie schnell im fallenden Tageskanal sinkt. Angezeigt werden sie immer.</small></div>' +
          '<button type="button" class="ui-switch' + (cfg.notifyDown ? ' on' : '') + '" id="mom-down" role="switch" aria-checked="' + !!cfg.notifyDown + '" aria-label="Fallende Kurse melden an/aus"></button></div>' +
        '<div class="mom-set"><div><b>US-Aktien vorbörslich melden</b><small>10:15–15:30 Uhr (4:15–9:30 New York), z. B. für Trade Republic. Weniger Umsatz, mehr Fehlsignale, breitere Spreads. Prüft nur der Alarm-Worker.</small></div>' +
          '<button type="button" class="ui-switch' + (cfg.usPre !== false ? ' on' : '') + '" id="mom-pre" role="switch" aria-checked="' + (cfg.usPre !== false) + '" aria-label="US vorbörslich an/aus"></button></div>' +
        filterRows(cfg) +
        '<div style="font-size:.78rem;font-weight:700;margin:12px 0 6px;">Mindestbewegung in 15 Minuten (steigend und fallend)</div>' +
        '<div class="mom-chips">' + rises.map(function (r) {
          return '<button type="button" class="chip-btn' + (Math.abs(cfg.minRise - r) < 0.01 ? ' active' : '') + '" data-mom-rise="' + r + '">' + String(r).replace('.', ',') + ' %</button>';
        }).join('') + '</div>' +
        '<div style="font-size:.78rem;font-weight:700;margin:14px 0 6px;">Starke Bewegung in 1 Stunde</div>' +
        '<div class="mom-chips">' + [3, 5, 7, 10].map(function (r) {
          return '<button type="button" class="chip-btn' + ((cfg.hourMin || 5) === r ? ' active' : '') + '" data-mom-hour="' + r + '">' + r + ' %</button>';
        }).join('') + '</div>' +
        '<div class="mom-set" style="margin-top:6px;"><div><b>Stunden-Anstieg melden</b><small>Einmal je Aktie und Tag (🚀), fallend nur wenn „Fallende Kurse melden“ an ist.</small></div>' +
          '<button type="button" class="ui-switch' + (cfg.hourPush !== false ? ' on' : '') + '" id="mom-hpush" role="switch" aria-checked="' + (cfg.hourPush !== false) + '" aria-label="Stunden-Anstieg melden an/aus"></button></div>' +
        '<div style="font-size:.78rem;font-weight:700;margin:14px 0 2px;">Kerzenmuster melden</div>' +
        '<div style="font-size:.68rem;color:var(--text-dim);line-height:1.5;">Für deine Watchlist, gekaufte Positionen und heute aufgefallene Aktien – prüft der Alarm-Worker auch bei geschlossener App. Nur bullische ▲ und bärische ▼ Muster.</div>' +
        '<div class="mom-set"><div><b>5-Min.-Kerzen</b><small>Während der Handelszeit, reihum bis zu 8 Aktien je Lauf.</small></div>' +
          '<button type="button" class="ui-switch' + (cfg.patIntra !== false ? ' on' : '') + '" id="mom-pati" role="switch" aria-checked="' + (cfg.patIntra !== false) + '" aria-label="5-Min.-Kerzenmuster an/aus"></button></div>' +
        '<div class="mom-set"><div><b>Tageskerze nach Börsenschluss</b><small>Xetra ab 17:40, USA ab 22:05 Uhr.</small></div>' +
          '<button type="button" class="ui-switch' + (cfg.patDaily !== false ? ' on' : '') + '" id="mom-patd" role="switch" aria-checked="' + (cfg.patDaily !== false) + '" aria-label="Tageskerzen-Muster an/aus"></button></div>' +
        '<div style="font-size:.7rem;color:var(--text-dim);line-height:1.5;margin-top:6px;">Kleiner = früher, aber mehr Fehlsignale. Höchstens ' + cfg.maxPerDay + ' Meldungen je Aktie, Richtung und Tag, frühestens ' + cfg.gapMin + ' Min. nach der letzten und nur bei neuem Hoch bzw. Tief.</div>' +
        pushHtml() +
      '</div>' +

      '<div class="card" id="rising-today"><div class="card-header-dotted"><span class="card-title">Heute gemeldet</span><span class="sector-label">' + day.log.length + '</span></div>' +
        (day.log.length ? day.log.map(function (s) { return sigRow(s, true); }).join('') :
          '<div style="font-size:.78rem;color:var(--text-dim);padding:8px 0;">Heute noch keine Meldungen.</div>') +
      '</div>' +
      bilanzHtml() +
      backtestHtml(cfg) +

      '<div style="font-size:.66rem;color:var(--text-dim);line-height:1.5;margin:4px 2px 0;">So wird erkannt: Kurs steigt in ~15 Min. um die Mindestbewegung (oder in ~30 Min. um das 1,5-Fache), die Trendlinie des Tages (5-Min.-Kurse seit Börsenstart) zeigt nach oben, der Kurs liegt auf oder über ihr und der Tag ist im Plus. Deutlich über dem Kanal = „Ausbruch“. Fallend genau gespiegelt: schneller Rückgang, Trendlinie nach unten, Kurs auf oder unter ihr, Tag im Minus; deutlich darunter = „Durchbruch“. US-Aktien vorbörslich (10:15–15:30 Uhr, „Vorbörslich“ im Text) erkennt nur der Alarm-Worker. Ein Lauf lädt alle Aktien einzeln und dauert 1–2 Minuten. Kurse von Yahoo, teils bis 15 Min. verzögert. Wer steigenden Kursen hinterherkauft, erwischt oft das Hoch – setze dir vor dem Einstieg einen Stop. Keine Anlageberatung.</div>' +
    '</div>';
    c.innerHTML = html;

    var UI = window.App.UI;
    if (UI.foldCards) UI.foldCards(c, [
      { id: 'mk-rising', title: 'Gestiegen in den letzten 5 Minuten', defaultOpen: true, desc: 'Aktien der jüngsten Prüfung',
        summary: function () { return list.length ? list.length + (list.length === 1 ? ' Aktie' : ' Aktien') + ': ' + list.slice(0, 5).map(function (s) { return s.t; }).join(', ') + ' · ' + time(ls.at) + ' Uhr' : (ls ? 'Keine Aktie gestiegen · ' + time(ls.at) + ' Uhr' : 'Noch keine Prüfung'); } },
      { id: 'mk-falling', title: 'Gefallen in den letzten 5 Minuten', defaultOpen: true, desc: 'Aktien der jüngsten Prüfung',
        summary: function () { return falls.length ? falls.length + (falls.length === 1 ? ' Aktie' : ' Aktien') + ': ' + falls.slice(0, 5).map(function (s) { return s.t; }).join(', ') + ' · ' + time(ls.at) + ' Uhr' : (ls ? 'Keine Aktie gefallen · ' + time(ls.at) + ' Uhr' : 'Noch keine Prüfung'); } },
      { id: 'mk-rising-hour', title: 'In der letzten Stunde', defaultOpen: true, desc: 'Starke Bewegung in 60 Minuten',
        summary: function () { return hour.length ? hour.length + ' ≥ +' + hMin + ' %: ' + hour.slice(0, 4).map(function (x) { return x.t + ' ' + pct(x.r60); }).join(', ') : 'Keine Aktie ≥ +' + hMin + ' % in 1 Std.'; } },
      { id: 'mk-rising-watch', title: 'Heute im Blick', defaultOpen: true, desc: 'Alles, was heute auffiel – mit aktuellem Stand',
        summary: function () { return watch.length ? watch.length + (watch.length === 1 ? ' Aktie' : ' Aktien') + ' · ' + watch.slice(0, 3).map(function (x) { return x.t + (x.since != null ? ' ' + pct(x.since) : ''); }).join(', ') : 'Heute noch nichts aufgefallen'; } },
      { id: 'mk-rising-pos', title: 'Meine Positionen heute', defaultOpen: true, desc: 'Gekaufte Aktien mit Stop',
        summary: function () { var l = positions().filter(function (p) { return !p.sold; }); return l.length ? l.length + ' offen: ' + l.map(function (p) { return p.t + (p.stopHit ? ' 🛑' : ''); }).join(', ') : 'Keine offene Position'; } },
      { id: 'mk-rising-trades', title: 'Meine Trades', desc: 'Echte Käufe und Verkäufe mit Kennzahlen',
        summary: function () { var l = trades().filter(function (t) { return t.qty; }), st2 = tradeStats(l); return st2.n ? st2.n + ' Trades · ' + eur(st2.sum) + ' · ' + Math.round(st2.hit) + ' % im Plus' : 'Noch keine Trades'; } },
      { id: 'mk-rising-ml', title: 'KI-Modell', desc: 'Chance je Signal, nachts trainiert',
        summary: function () { var m = ml.m; if (!m || !m.validation) return m && m.error ? 'Kein Modell: ' + m.error : 'Noch kein Modell'; return (m.usable ? '✅ ' : '❌ ') + 'AUC ' + window.App.Format.number(m.validation.auc || 0, 2) + ' · Beste 40 %: Ø ' + pct(m.validation.top40.avg || 0) + ' vs. alle ' + pct(m.validation.base.avg || 0); } },
      { id: 'mk-rising-risk', title: 'Risiko & Depot', desc: 'Positionsgröße, Tageslimits, Gebühren',
        summary: function () { var r = risk(); return window.App.Format.number(r.depot, 0) + ' € · ' + String(r.riskPct).replace('.', ',') + ' % Risiko je Trade · max. ' + (r.maxTrades || '∞') + ' Käufe/Tag'; } },
      { id: 'mk-rising-set', title: 'Einstellungen', desc: 'Automatik und Mindestbewegung',
        summary: function () { return (srv.sub ? 'Push an · ' : '') + (on ? 'Alle 5 Min. an' : 'Automatik aus') + ' · Mindestbewegung ' + String(cfg.minRise).replace('.', ',') + ' %' + (cfg.notifyDown ? '' : ' · fallende ohne Meldung') + (cfg.usPre !== false ? ' · USA vorbörslich' : ''); } },
      { id: 'mk-rising-today', title: 'Heute gemeldet', desc: 'Alle Meldungen von heute',
        summary: function () { return day.log.length ? day.log.length + (day.log.length === 1 ? ' Meldung' : ' Meldungen') + ' · zuletzt ' + day.log[0].t + ' um ' + time(day.log[0].at) + ' Uhr' : 'Heute noch keine Meldungen'; } },
      { id: 'mk-rising-bilanz', title: 'Signal-Bilanz', desc: 'Alarm-Kurs gegen Schlusskurs',
        summary: function () { var st = journalStats(); return st.n ? st.n + ' Trades · ' + Math.round(st.hit) + ' % im Plus · Ø ' + pct(st.avg) + ' netto' : 'Noch keine abgeschlossenen Alarme'; },
        onOpen: function () { settleJournal().then(function (ch) { if (ch) refreshPage(); }); } },
      { id: 'mk-rising-bt', title: 'Rückblick-Test', desc: 'Regel auf 60 Tagen durchspielen',
        summary: function () { var r = btState(); if (!r || !r.rows) return 'Noch nicht getestet'; var b = r.rows.filter(function (x) { return x.th === r.best; })[0]; return b ? 'Beste Schwelle ' + String(b.th).replace('.', ',') + ' %: Ø ' + pct(b.avg) + ' je Trade, ' + Math.round(b.hit) + ' % im Plus' : 'Zu wenige Trades'; } }
    ]);
    // Schlusskurse für die Bilanz still nachtragen (max. alle 10 Min.)
    if (Date.now() - (renderRising.settled || 0) > 600000) { renderRising.settled = Date.now(); settleJournal().then(function (ch) { if (ch) refreshPage(); }); }

    var stopEv = function (b, fn) { b.onclick = function (e) { e.stopPropagation(); fn(); }; b.onkeydown = function (e) { e.stopPropagation(); }; };
    c.querySelectorAll('[data-mom-buy]').forEach(function (b) {
      stopEv(b, function () {
        var t = b.getAttribute('data-mom-buy'), sg = sigByT[t];
        if (!sg) return;
        buySheet(sg, function () { renderRising(c); });
      });
    });
    c.querySelectorAll('[data-mom-sell]').forEach(function (b) {
      stopEv(b, function () {
        var t = b.getAttribute('data-mom-sell'), p = positions().filter(function (x) { return x.t === t; })[0];
        if (!p) return;
        var cur = (sigByT[t] && sigByT[t].px) || null;
        sellSheet(p, cur, function () { renderRising(c); });
      });
    });
    c.querySelectorAll('[data-mom-tdel]').forEach(function (b) {
      stopEv(b, function () {
        var i = Number(b.getAttribute('data-mom-tdel'));
        UI.withUndo('Trade gelöscht', function () { var l = trades().filter(function (t) { return t.qty; }), all = trades(); var x = l[i]; saveTrades(all.filter(function (t) { return t !== x && JSON.stringify(t) !== JSON.stringify(x); })); }, function () { renderRising(c); });
      });
    });
    c.querySelectorAll('[data-mom-risk]').forEach(function (b) {
      b.onclick = function () { var r = risk(); r[b.getAttribute('data-mom-risk')] = Number(b.getAttribute('data-mom-rv')); saveRisk(r); renderRising(c); };
    });
    var dep = c.querySelector('#rk-depot');
    if (dep) dep.onchange = function () { var v = Math.round(num(dep.value)); if (v > 0) { var r = risk(); r.depot = v; saveRisk(r); renderRising(c); } };
    c.querySelectorAll('[data-mom-del]').forEach(function (b) { stopEv(b, function () { removePos(b.getAttribute('data-mom-del')); renderRising(c); }); });
    c.querySelectorAll('[data-mom-stop]').forEach(function (b) {
      stopEv(b, function () {
        var t = b.getAttribute('data-mom-stop'), list = positions(), p = list.filter(function (x) { return x.t === t; })[0];
        if (!p) return;
        var opts = [1, 2, 3, 5].map(function (q) { return { label: '−' + q + ' % vom Kauf', v: p.entry * (1 - q / 100) }; });
        opts.unshift({ label: 'Auf Einstand (Kaufkurs)', v: p.entry });
        UI.openSheet('<div style="padding:4px 16px 18px;"><div style="font-weight:700;font-size:1rem;margin-bottom:4px;">Stop für ' + esc(t) + '</div>' +
          '<div style="font-size:.76rem;color:var(--text-dim);margin-bottom:10px;">Kauf ' + window.App.Format.number(p.entry, 2) + ' · aktuell ' + window.App.Format.number(p.stop, 2) + '</div>' +
          opts.map(function (o, i) { return '<button type="button" class="ui-action-item" data-sv="' + i + '"><span class="ui-action-label">' + o.label + '</span><span class="ui-action-desc">' + window.App.Format.number(o.v, 2) + '</span></button>'; }).join('') +
          '<div style="display:flex;gap:8px;margin-top:10px;"><input id="sv-in" inputmode="decimal" class="search-input" style="flex:1;" placeholder="Eigener Kurs, z. B. ' + window.App.Format.number(p.stop, 2) + '"><button type="button" class="chip-btn active" id="sv-ok">Setzen</button></div></div>',
          function (root) {
            var set = function (n) { if (!(n > 0)) return; p.stop = n; p.stopHit = null; savePositions(list); UI.closeSheet(); renderRising(c); };
            root.querySelectorAll('[data-sv]').forEach(function (x) { x.onclick = function () { set(opts[Number(x.getAttribute('data-sv'))].v); }; });
            root.querySelector('#sv-ok').onclick = function () { var raw = String(root.querySelector('#sv-in').value).trim(); set(Number(raw.indexOf(',') !== -1 ? raw.replace(/\./g, '').replace(',', '.') : raw)); };
          });
      });
    });
    c.querySelectorAll('[data-mom-jsrc]').forEach(function (b) { b.onclick = function () { jSrc = b.getAttribute('data-mom-jsrc'); renderRising(c); }; });
    c.querySelectorAll('[data-mom-fee]').forEach(function (b) {
      b.onclick = function () { try { localStorage.setItem(FEE_KEY, b.getAttribute('data-mom-fee')); } catch (e) {} btOptions().fee = Number(b.getAttribute('data-mom-fee')); renderRising(c); };
    });
    ['seg', 'sess', 'delay', 'stop', 'slip', 'size'].forEach(function (k) {
      c.querySelectorAll('[data-bt-' + k + ']').forEach(function (b) {
        b.onclick = function () {
          if (bt.running) return;
          var v = b.getAttribute('data-bt-' + k);
          btOptions()[k] = k === 'seg' || k === 'sess' || v === 'signal' ? v : Number(v);
          renderRising(c);
        };
      });
    });
    var btb = c.querySelector('#bt-run');
    if (btb) btb.onclick = function () {
      if (bt.running) { bt.cancel = true; UI.toast('Test wird abgebrochen…'); return; }
      var o = btOptions(); o.fee = fee(); o.minRise = localCfg().minRise; o.feeEur = risk().feeEur; o.maxTrades = risk().maxTrades;
      if (o.seg === 'watchlist' && !(window.App.Data.getWatchlist() || []).length) { UI.toast('Watchlist ist leer'); return; }
      if (o.sess === 'pre' && o.seg === 'dax') { UI.toast('Vorbörslich gilt nur für US-Aktien – wähle z. B. „USA Top 100“'); return; }
      runBacktest(o).then(function (r) {
        if (r) UI.toast(r.ok ? 'Test fertig: ' + r.ok + ' Aktien, ' + r.days + ' Tage' : 'Keine Kurse bekommen – später erneut versuchen');
        renderRising(c);
      }).catch(function (e) { UI.toast('Test fehlgeschlagen: ' + (e.message || e)); renderRising(c); });
      renderRising(c);
    };
    var bta = c.querySelector('#bt-apply');
    if (bta) bta.onclick = function () {
      var r = btState(), cf = localCfg();
      cf.minRise = r.best; saveCfg(cf); pushCfg();
      UI.toast('Mindestbewegung jetzt ' + String(r.best).replace('.', ',') + ' %');
      renderRising(c);
    };

    c.querySelectorAll('[data-mom-t]').forEach(function (el) {
      el.onclick = function () { UI.openStock(el.getAttribute('data-mom-t'), 'chart'); };
      el.onkeydown = function (e) { if (e.key === 'Enter') el.onclick(); };
    });
    var a = c.querySelector('#mom-auto');
    if (a) a.onclick = function () {
      var now = !autoOn();
      setAuto(now);
      if (now) {
        if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
        startAuto();
        UI.toast('An: alle 5 Min. Kurse laden und prüfen');
      } else { clearInterval(auto.tick); UI.toast('Automatik aus'); }
      renderRising(c);
    };
    c.querySelectorAll('[data-mom-rise]').forEach(function (b) {
      b.onclick = function () {
        var v = Number(b.getAttribute('data-mom-rise')), lc = localCfg();
        lc.minRise = v; saveCfg(lc); pushCfg();
        UI.toast('Mindestbewegung: ' + String(v).replace('.', ',') + ' %');
        renderRising(c);
      };
    });
    var dn = c.querySelector('#mom-down');
    if (dn) dn.onclick = function () {
      var lc = localCfg(); lc.notifyDown = !lc.notifyDown; saveCfg(lc); pushCfg();
      UI.toast(lc.notifyDown ? 'Fallende Kurse werden gemeldet' : 'Fallende Kurse nur anzeigen');
      renderRising(c);
    };
    c.querySelectorAll('[data-mom-f]').forEach(function (b) {
      b.onclick = function () {
        var lc = localCfg(); lc[b.getAttribute('data-mom-f')] = b.getAttribute('data-mom-fv'); saveCfg(lc); pushCfg();
        renderRising(c);
      };
    });
    c.querySelectorAll('[data-mom-hour]').forEach(function (b) {
      b.onclick = function () { var lc = localCfg(); lc.hourMin = Number(b.getAttribute('data-mom-hour')); saveCfg(lc); pushCfg(); renderRising(c); };
    });
    [['#mom-pati', 'patIntra'], ['#mom-patd', 'patDaily']].forEach(function (x) {
      var b = c.querySelector(x[0]);
      if (b) b.onclick = function () { var lc = localCfg(); lc[x[1]] = lc[x[1]] === false; saveCfg(lc); pushCfg(); syncWatch(); renderRising(c); };
    });
    var hp = c.querySelector('#mom-hpush');
    if (hp) hp.onclick = function () { var lc = localCfg(); lc.hourPush = lc.hourPush === false; saveCfg(lc); pushCfg(); renderRising(c); };
    c.querySelectorAll('[data-mom-minml]').forEach(function (b) {
      b.onclick = function () { var lc = localCfg(); lc.minMl = Number(b.getAttribute('data-mom-minml')); saveCfg(lc); pushCfg(); renderRising(c); };
    });
    c.querySelectorAll('[data-mom-minq]').forEach(function (b) {
      b.onclick = function () { var lc = localCfg(); lc.minQ = Number(b.getAttribute('data-mom-minq')); saveCfg(lc); pushCfg(); renderRising(c); };
    });
    var pre = c.querySelector('#mom-pre');
    if (pre) pre.onclick = function () {
      var lc = localCfg(); lc.usPre = lc.usPre === false; saveCfg(lc); pushCfg();
      UI.toast(lc.usPre ? 'US-Aktien auch vorbörslich' : 'US-Aktien erst ab 15:45 Uhr');
      renderRising(c);
    };
    var err = function (e) { UI.toast(e.status === 401 ? 'App-Passwort fehlt: Menü ⋮ › Sync & Passwort' : (e.message || 'Fehler')); };
    var pb = c.querySelector('#mom-push');
    if (pb) pb.onclick = function () {
      var was = !!srv.sub;
      pb.disabled = true;
      (was ? disablePush() : enablePush()).then(function () {
        UI.toast(was ? 'Push aus' : 'Push an – Meldungen kommen auch bei geschlossener App');
        return loadServer();
      }).catch(err).then(function () { renderRising(c); });
    };
    var tb = c.querySelector('#mom-test');
    if (tb) tb.onclick = function () {
      api('/test', {}).then(function (r) { UI.toast(r.sent ? 'Test an ' + r.sent + (r.sent === 1 ? ' Gerät' : ' Geräte') + ' gesendet' : 'Kein Gerät angemeldet – erst „Push bei geschlossener App“ einschalten'); }).catch(err);
    };
    var sr = c.querySelector('#mom-srv-run');
    if (sr) sr.onclick = function () {
      sr.disabled = true; sr.textContent = 'Worker prüft…';
      api('/run', {}).then(function (r) {
        UI.toast(r.error ? r.error : (r.ok || 0) + ' Kurse geprüft · ' + (r.signals || []).length + ' steigend, ' + (r.falls || []).length + ' fallend');
        return loadServer();
      }).catch(err).then(function () { renderRising(c); });
    };
    var us = c.querySelector('#mom-url-save');
    if (us) us.onclick = function () {
      var v = String(c.querySelector('#mom-url').value || '').trim().replace(/\/+$/, '');
      if (!/^https:\/\/[^\s]+$/.test(v)) { UI.toast('Bitte eine https-Adresse eingeben'); return; }
      try { localStorage.setItem(URL_KEY, v); } catch (e) {}
      shareUrlWithSw();
      UI.toast('Adresse gespeichert');
      loadServer().then(function () { renderRising(c); });
    };
    var r = c.querySelector('#rising-run');
    if (r) r.onclick = function () {
      if (isBusy()) { if (L) L.cancel(); UI.toast('Laden wird abgebrochen…'); return; }   // nochmal tippen = abbrechen
      r.textContent = 'Lädt alle Kurse…';
      runLocal(true).then(function () { renderRising(c); });
    };
  }

  return { initRising: initRising, initView: initRising, startAuto: startAuto, runLocal: runLocal, _signalOf: signalOf };
})();
