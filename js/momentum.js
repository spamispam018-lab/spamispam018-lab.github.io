/**
 * js/momentum.js – „Steigt jetzt“ (Route #/momentum): Aufwärts-Alarme.
 *
 * Der Cloudflare-Worker prüft während der Handelszeiten alle 5 Minuten alle Aktien und schickt eine
 * Push-Nachricht, wenn eine Aktie gerade schnell steigt UND im steigenden Tageskanal liegt.
 * Diese Seite zeigt den letzten Lauf und alle heute gemeldeten Aktien, schaltet Push auf diesem Gerät
 * an/aus und stellt die Schwelle ein. Keine Anlageberatung.
 */
window.App = window.App || {};

window.App.Momentum = (function () {
  'use strict';

  var WORKER = 'https://yahoo-proxy.spamispam018.workers.dev';
  var KEY_STORE = 'app_gh_key';
  var refreshTimer = null;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pct(v) { return (v >= 0 ? '+' : '') + window.App.Format.number(v, 1) + ' %'; }
  function appKey() { try { return localStorage.getItem(KEY_STORE) || ''; } catch (e) { return ''; } }
  function time(iso) { var d = new Date(iso); return isNaN(d) ? '' : d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); }

  function api(path, body) {
    return fetch(WORKER + path, {
      method: body ? 'POST' : 'GET',
      headers: Object.assign({ 'X-App-Key': appKey() }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store'
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var e = new Error(j.error || ('HTTP ' + r.status)); e.status = r.status; e.setup = j.setup; throw e; }
        return j;
      });
    });
  }

  /* ---------- Push auf diesem Gerät ---------- */
  function pushSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
  function urlB64(s) {
    var pad = '='.repeat((4 - s.length % 4) % 4), b = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
    var a = new Uint8Array(b.length);
    for (var i = 0; i < b.length; i++) a[i] = b.charCodeAt(i);
    return a;
  }
  function currentSub() {
    if (!pushSupported()) return Promise.resolve(null);
    return navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); }).catch(function () { return null; });
  }
  function enablePush() {
    if (!pushSupported()) return Promise.reject(new Error('Dieses Gerät/dieser Browser kann keine Push-Nachrichten empfangen. Tipp: App über „Zum Startbildschirm hinzufügen“ installieren.'));
    return Notification.requestPermission().then(function (perm) {
      if (perm !== 'granted') throw new Error('Benachrichtigungen sind für die App nicht erlaubt (Android-Einstellungen › Apps › Benachrichtigungen).');
      return api('/push/key');
    }).then(function (k) {
      return navigator.serviceWorker.ready.then(function (reg) {
        return reg.pushManager.getSubscription().then(function (old) {
          return old || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64(k.publicKey) });
        });
      });
    }).then(function (sub) {
      return api('/push/subscribe', { subscription: sub.toJSON() });
    });
  }
  function disablePush() {
    return currentSub().then(function (sub) {
      if (!sub) return null;
      var ep = sub.endpoint;
      return sub.unsubscribe().then(function () { return api('/push/unsubscribe', { endpoint: ep }).catch(function () {}); });
    });
  }

  /* ---------- Prüfung in der App: alle 5 Min. „Kurse neu laden“ + Aufwärts-Erkennung ---------- */
  // Dieselbe Abfrage wie der Knopf „Kurse neu laden“ (jede Aktie einzeln über den Worker, Preise in Euro,
  // US-Vor-/Nachbörse), nur zusätzlich mit 5-Minuten-Kursen von heute. Läuft, solange die App offen ist.
  var AUTO_KEY = 'mom_auto_v1', LDAY_KEY = 'mom_local_day_v1', CFG_KEY = 'mom_cfg_cache_v1';
  var INTERVAL = 5 * 60 * 1000;
  var SCAN_KEY = 'mom_last_scan_v1';
  var auto = { lastRun: 0, running: false, lastScan: null, tick: null };
  try { auto.lastScan = JSON.parse(localStorage.getItem(SCAN_KEY) || 'null'); } catch (e) {}

  function autoOn() { try { return localStorage.getItem(AUTO_KEY) === '1'; } catch (e) { return false; } }
  function setAuto(on) { try { localStorage.setItem(AUTO_KEY, on ? '1' : '0'); } catch (e) {} }
  function localCfg() {
    var d = { minRise: 1, maxPerDay: 5, gapMin: 30 };
    try { return Object.assign(d, JSON.parse(localStorage.getItem(CFG_KEY) || '{}')); } catch (e) { return d; }
  }
  function saveCfg(c) { try { localStorage.setItem(CFG_KEY, JSON.stringify({ minRise: c.minRise, maxPerDay: c.maxPerDay, gapMin: c.gapMin })); } catch (e) {} }

  function tzParts(tz, d) {
    var f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false });
    var o = {};
    f.formatToParts(d || new Date()).forEach(function (p) { o[p.type] = p.value; });
    return { date: o.year + '-' + o.month + '-' + o.day, hm: (Number(o.hour) % 24) * 60 + Number(o.minute), wd: o.weekday };
  }
  function region(t) {
    if (!/\./.test(t)) return 'us';
    if (/\.(DE|F|PA|AS|SW|L|MI|MC|CO|BR|ST|HE|OL|VI|LS|IR)$/.test(t)) return 'eu';
    return 'other';
  }
  function marketsOpen() {
    var be = tzParts('Europe/Berlin'), ny = tzParts('America/New_York');
    var wk = function (p) { return p.wd !== 'Sat' && p.wd !== 'Sun'; };
    return { eu: wk(be) && be.hm >= 9 * 60 + 15 && be.hm <= 17 * 60 + 35, us: wk(ny) && ny.hm >= 9 * 60 + 45 && ny.hm <= 16 * 60, day: be.date, nyDay: ny.date };
  }

  /** Gleiche Regel wie im Worker, für 5-Minuten-Kurse */
  function signalOf(t, s, cfg, mk) {
    if (!s || !s.c || !s.prev) return null;
    var tz = region(t) === 'us' ? 'America/New_York' : 'Europe/Berlin', day = tz === 'America/New_York' ? mk.nyDay : mk.day;
    var pts = [];
    for (var i = 0; i < s.c.length; i++) {
      var v = s.c[i];
      if (v != null && v > 0 && s.ts[i] && tzParts(tz, new Date(s.ts[i] * 1000)).date === day) pts.push(v);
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
    var fast = r15 >= cfg.minRise || r30 >= cfg.minRise * 1.5;
    if (!(fast && slope > 0 && p >= line && dayChg > 0)) return null;
    var bo = p > line + 1.5 * sd;
    return { t: t, px: p, r15: r15, r30: r30, day: dayChg, slopeH: slopeH, kind: bo ? 'Ausbruch über den Tageskanal' : 'Im steigenden Tageskanal',
      score: Math.max(r15, r30 / 1.5) + slopeH + (bo ? 0.5 : 0) };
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
      var names = {}, etf = {};
      (uni || []).forEach(function (u) { names[u.ticker] = u.name; etf[u.ticker] = u.sector === 'ETF'; });
      var tickers = (uni || []).map(function (u) { return u.ticker; }).filter(Boolean);
      return L.refreshAll(tickers, { concurrency: 6, intraday: true, onSeries: function (t, s) { series[t] = s; } }).then(function (pr) {
        var found = [];
        Object.keys(series).forEach(function (t) {
          if (etf[t]) return;
          var sg = signalOf(t, series[t], cfg, mk);
          if (sg) { sg.n = names[t] || t; found.push(sg); }
        });
        found.sort(function (a, b) { return b.score - a.score; });
        var day = localDay(mk.day), fresh = [];
        found.forEach(function (sg) {
          var r = region(sg.t);
          if (!((r === 'eu' && mk.eu) || (r === 'us' && mk.us))) return;     // Börse zu: nur anzeigen
          var c = day.counts[sg.t] || { n: 0, ts: 0, px: 0 };
          if (c.n >= cfg.maxPerDay || (c.ts && Date.now() - c.ts < cfg.gapMin * 60000) || (c.px && sg.px < c.px * 1.005)) return;
          day.counts[sg.t] = { n: c.n + 1, ts: Date.now(), px: sg.px };
          sg.nr = c.n + 1; sg.at = new Date().toISOString();
          fresh.push(sg);
        });
        day.log = fresh.concat(day.log).slice(0, 150);
        try { localStorage.setItem(LDAY_KEY, JSON.stringify(day)); } catch (e) {}
        auto.lastScan = { at: new Date().toISOString(), scanned: Object.keys(series).length, total: pr.total, ok: pr.ok, signals: found.slice(0, 40),
          closed: !mk.eu && !mk.us };
        try { localStorage.setItem(SCAN_KEY, JSON.stringify(auto.lastScan)); } catch (e) {}
        if (fresh.length) notifyLocal(fresh);
        refreshPage();
        return auto.lastScan;
      });
    }).catch(function (e) { console.warn('Aufwärts-Prüfung:', e); return null; })
      .then(function (r) { auto.running = false; return r; });
  }

  /** Meldung auf diesem Gerät – nur, wenn hier kein Push vom Worker angemeldet ist (sonst käme sie doppelt). */
  function notifyLocal(fresh) {
    currentSub().then(function (sub) {
      var top = fresh.slice(0, 4);
      var title = fresh.length === 1 ? '📈 ' + top[0].t + ' steigt gerade' : '📈 ' + fresh.length + ' Aktien steigen gerade';
      var body = top.map(function (s) { return s.t + ' ' + pct(s.r15) + ' in 15 Min. · Tag ' + pct(s.day) + (s.kind.indexOf('Ausbruch') === 0 ? ' · Ausbruch' : ''); }).join('\n');
      if (window.App.UI) window.App.UI.toast(title.replace('📈 ', '') + ' – tippe auf „Steigt jetzt“');
      if (sub || !('Notification' in window) || Notification.permission !== 'granted' || !('serviceWorker' in navigator)) return;
      navigator.serviceWorker.ready.then(function (reg) {
        reg.showNotification(title, { body: body, tag: 'mom-local-' + Date.now(), icon: './icons/icon-192.png', badge: './icons/icon-192.png', data: { url: './#/momentum' } });
      }).catch(function () {});
    });
  }

  function startAuto() {
    clearInterval(auto.tick);
    if (!autoOn()) return;
    auto.tick = setInterval(function () {
      if (!autoOn()) { clearInterval(auto.tick); return; }
      if (document.hidden) return;
      if (Date.now() - auto.lastRun >= INTERVAL) runLocal(false);
    }, 30000);
    if (Date.now() - auto.lastRun >= INTERVAL) setTimeout(function () { runLocal(false); }, 3000);
  }

  var pageEl = null;
  function refreshPage() {
    if (pageEl && document.body.contains(pageEl) && location.hash.indexOf('#/momentum') === 0) load(pageEl, true);
    if (risingEl && document.body.contains(risingEl) && location.hash.indexOf('#/rising') === 0) loadRising(risingEl);
  }

  /* ---------- Seite „Letzte 5 Min.“: genau die Aktien der jüngsten 5-Minuten-Prüfung ---------- */
  var risingEl = null, risingTimer = null;
  function initRising() {
    var c = document.getElementById('app-view-content');
    if (!c) return;
    risingEl = c;
    clearInterval(risingTimer);
    c.innerHTML = '<div class="view-container"><div class="state-box"><div class="spinner"></div><p>Lade die letzte Prüfung…</p></div></div>';
    loadRising(c);
    risingTimer = setInterval(function () {
      if (!document.body.contains(c) || location.hash.indexOf('#/rising') !== 0) { clearInterval(risingTimer); return; }
      if (!document.hidden) loadRising(c);
    }, 60000);
  }

  function loadRising(c) {
    api('/mom/latest').catch(function () { return null; }).then(function (w) {
      var wl = w && w.latest, ls = auto.lastScan;
      // Jüngste Prüfung nehmen: App (wie „Kurse neu laden“) oder Worker (Zeitplan)
      var src = null;
      if (ls && (!wl || !wl.at || ls.at >= wl.at)) src = { at: ls.at, signals: ls.signals || [], n: ls.ok, from: 'App', closed: ls.closed };
      else if (wl && wl.at) src = { at: wl.at, signals: wl.signals || [], n: wl.scanned, from: 'Worker', closed: !!wl.note };
      renderRising(c, src);
    });
  }

  function renderRising(c, src) {
    var age = src ? Math.round((Date.now() - new Date(src.at).getTime()) / 60000) : null;
    var stale = age == null || age > 10;
    var mk = marketsOpen();
    var list = src ? src.signals : [];
    var sub = src ? 'Stand ' + time(src.at) + ' Uhr' + (age != null ? ' (vor ' + (age < 1 ? 'unter 1' : age) + ' Min.)' : '') + ' · ' + (src.n || 0) + ' Aktien geprüft' : 'Noch keine Prüfung';
    var html = '<div class="view-container">' +
      '<div class="page-head"><div><h2 style="font-size:1.25rem;font-weight:700;margin-bottom:4px;">Letzte 5 Minuten</h2>' +
      '<div style="font-size:.78rem;color:var(--text-dim);line-height:1.45;">Genau die Aktien, die bei der jüngsten 5-Minuten-Prüfung nach unseren Regeln gestiegen sind: schneller Anstieg (Mindestanstieg ' + String(localCfg().minRise).replace('.', ',') + ' % in 15 Min.) und steigender Tageskanal.</div></div></div>' +
      '<div class="card" id="rising-card"><div class="card-header-dotted"><span class="card-title">Gestiegen in den letzten 5 Minuten</span><span class="sector-label">' + list.length + '</span></div>' +
        '<div style="font-size:.72rem;color:var(--text-dim);margin-bottom:6px;">' + esc(sub) + '</div>' +
        (list.length ? list.map(function (s) { return sigRow(s, false); }).join('') :
          '<div class="state-box" style="padding:14px 6px;"><p style="font-size:.8rem;">' + (src ? 'Bei der letzten Prüfung ist keine Aktie nach unseren Regeln gestiegen.' : 'Es gab noch keine Prüfung.') + '</p></div>') +
        (src && src.closed ? '<div style="font-size:.7rem;color:var(--text-dim);margin-top:6px;">Börsen geschlossen – Werte vom letzten Handelstag.</div>' : '') +
        (stale ? '<div style="font-size:.72rem;color:var(--tag-yellow);margin-top:8px;">' + (src ? 'Die letzte Prüfung ist älter als 10 Minuten. ' : '') +
          (autoOn() ? (mk.eu || mk.us ? 'Die nächste läuft gleich automatisch.' : 'Außerhalb der Handelszeit wird nicht automatisch geprüft.') : 'Schalte unter „Steigt jetzt“ das automatische Laden alle 5 Min. ein – oder prüfe jetzt.') + '</div>' : '') +
        '<div class="mom-actions"><button type="button" class="chip-btn" id="rising-run">' + (auto.running ? 'Lädt…' : 'Jetzt alle Kurse laden und prüfen') + '</button>' +
        '<button type="button" class="chip-btn" id="rising-settings">Einstellungen</button></div>' +
      '</div></div>';
    c.innerHTML = html;
    var UI = window.App.UI;
    if (UI.foldCards) UI.foldCards(c, [{ id: 'mk-rising', title: 'Gestiegen in den letzten 5 Minuten', defaultOpen: true,
      desc: 'Aktien der jüngsten 5-Minuten-Prüfung',
      summary: function () { return list.length ? list.length + (list.length === 1 ? ' Aktie' : ' Aktien') + ': ' + list.slice(0, 5).map(function (s) { return s.t; }).join(', ') + ' · ' + (src ? time(src.at) + ' Uhr' : '') : (src ? 'Keine Aktie gestiegen · ' + time(src.at) + ' Uhr' : 'Noch keine Prüfung'); } }]);
    c.querySelectorAll('[data-mom-t]').forEach(function (el) {
      el.onclick = function () { UI.openStock(el.getAttribute('data-mom-t'), 'chart'); };
    });
    var st = c.querySelector('#rising-settings');
    if (st) st.onclick = function () { window.App.Router.navigate('/momentum'); };
    var r = c.querySelector('#rising-run');
    if (r) r.onclick = function () {
      if (auto.running) return;
      var poll = setInterval(function () {
        var pr = window.App.Live.getProgress();
        if (pr.running && document.body.contains(r)) r.textContent = 'Lädt… ' + pr.done + ' / ' + pr.total;
      }, 500);
      r.textContent = 'Lädt alle Kurse…';
      runLocal(true).then(function () { clearInterval(poll); loadRising(c); });
    };
  }

  /* ---------- Ansicht ---------- */
  function initView() {
    var c = document.getElementById('app-view-content');
    if (!c) return;
    clearInterval(refreshTimer);
    c.innerHTML = '<div class="view-container"><div class="state-box"><div class="spinner"></div><p>Lade Aufwärts-Alarme…</p></div></div>';
    load(c);
    // Solange die Seite offen ist: jede Minute neu laden
    refreshTimer = setInterval(function () {
      if (!document.body.contains(c) || location.hash.indexOf('#/momentum') !== 0) { clearInterval(refreshTimer); return; }
      if (!document.hidden) load(c, true);
    }, 60000);
  }

  function load(c, quiet) {
    pageEl = c;
    var wk = api('/mom/latest').then(function (d) { if (d && d.cfg) saveCfg(d.cfg); return d; }).catch(function (e) { return { _err: e }; });
    Promise.all([wk, currentSub()]).then(function (r) { render(c, r[0], r[1]); });
  }

  function headHtml() {
    return '<div class="page-head"><div><h2 style="font-size:1.25rem;font-weight:700;margin-bottom:4px;">Steigt jetzt</h2>' +
      '<div style="font-size:.78rem;color:var(--text-dim);line-height:1.45;">Alle 5 Minuten werden während der Handelszeiten alle Aktien geprüft. Gemeldet wird, was gerade schnell steigt und im steigenden Tageskanal liegt.</div></div></div>';
  }

  function sigRow(s, showTime) {
    var bo = String(s.kind || '').indexOf('Ausbruch') === 0;
    return '<div class="mom-row" data-mom-t="' + esc(s.t) + '" role="button" tabindex="0">' +
      '<div class="mom-l"><div class="mom-top"><span class="ticker-badge">' + esc(s.t) + '</span><span class="mom-name">' + esc(s.n || '') + '</span></div>' +
        '<div class="mom-sub">' + (showTime && s.at ? esc(time(s.at)) + ' Uhr · ' : '') + '<span class="mom-kind' + (bo ? ' bo' : '') + '">' + esc(s.kind || '') + '</span>' +
        (s.nr ? ' · ' + s.nr + '. Alarm heute' : '') + '</div></div>' +
      '<div class="mom-r"><div class="mom-r15">' + pct(s.r15) + '<small>15 Min.</small></div><div class="mom-day">Tag ' + pct(s.day) + '</div></div></div>';
  }

  function chipsHtml() {
    var cfg = localCfg(), rises = [0.5, 0.75, 1, 1.5, 2];
    return '<div style="font-size:.78rem;font-weight:700;margin:12px 0 6px;">Mindestanstieg in 15 Minuten</div>' +
      '<div class="mom-chips">' + rises.map(function (r) {
        return '<button type="button" class="chip-btn' + (Math.abs(cfg.minRise - r) < 0.01 ? ' active' : '') + '" data-mom-rise="' + r + '">' + String(r).replace('.', ',') + ' %</button>';
      }).join('') + '</div>' +
      '<div style="font-size:.7rem;color:var(--text-dim);line-height:1.5;margin-top:6px;">Gilt für die App und für den Push. Kleiner = früher, aber mehr Fehlalarme. Höchstens ' + cfg.maxPerDay + ' Alarme je Aktie und Tag, frühestens ' + cfg.gapMin + ' Min. nach dem letzten und nur bei neuem Hoch.</div>';
  }

  function localCardHtml() {
    var on = autoOn(), L = window.App.Live, pr = L ? L.getProgress() : {}, mk = marketsOpen();
    var ls = auto.lastScan, day = localDay(mk.day);
    var next = on && auto.lastRun ? Math.max(0, Math.round((auto.lastRun + INTERVAL - Date.now()) / 60000)) : null;
    var status = !on ? 'Aus' : (auto.running || pr.running ? 'Lädt gerade… ' + (pr.done || 0) + ' / ' + (pr.total || 0) :
      (!mk.eu && !mk.us ? 'Wartet auf die Handelszeit (Europa ab 9:15, USA ab 15:45 Uhr)' : 'An' + (next != null ? ' · nächste Prüfung in ' + (next || '<1') + ' Min.' : '')));
    var h = '<div class="card">' +
      '<div class="mom-set"><div><b>Alle 5 Min. Kurse neu laden</b><small>Wie „Kurse neu laden“ im Markt – alle Aktien, Preise in Euro. Läuft, solange die App offen ist. ' + esc(status) + '</small></div>' +
        '<button type="button" class="ui-switch' + (on ? ' on' : '') + '" id="mom-auto" role="switch" aria-checked="' + on + '" aria-label="Automatisch laden an/aus"></button></div>' +
      (ls ? '<div class="card-header-dotted" style="margin-top:10px;"><span class="card-title">Prüfung in der App</span><span class="sector-label">' + esc(time(ls.at)) + ' Uhr · ' + ls.ok + ' Kurse</span></div>' +
        (ls.signals.length ? ls.signals.slice(0, 12).map(function (s) { return sigRow(s, false); }).join('') :
          '<div style="font-size:.78rem;color:var(--text-dim);padding:8px 0;">Gerade steigt keine Aktie schnell genug im steigenden Tageskanal.</div>') +
        (ls.closed ? '<div style="font-size:.7rem;color:var(--text-dim);">Börsen geschlossen – Werte vom letzten Handelstag, ohne Alarm.</div>' : '') : '') +
      chipsHtml() +
      '<div class="mom-actions"><button type="button" class="chip-btn" id="mom-run-local">' + (auto.running ? 'Lädt…' : 'Jetzt alle Kurse laden und prüfen') + '</button></div>' +
      (day.log.length ? '<details style="margin-top:8px;"><summary style="font-size:.78rem;font-weight:700;cursor:pointer;">Heute in der App gemeldet (' + day.log.length + ')</summary>' + day.log.map(function (s) { return sigRow(s, true); }).join('') + '</details>' : '') +
      '</div>';
    return h;
  }

  function render(c, d, sub) {
    var werr = d && d._err;
    if (werr) {
      c.innerHTML = '<div class="view-container">' + headHtml() + localCardHtml() +
        '<div class="card"><div class="card-header-dotted"><span class="card-title">Push bei geschlossener App</span></div><p style="font-size:.8rem;color:var(--text-muted);line-height:1.5;">' +
        (werr.setup || werr.status === 503 ? 'Noch nicht eingerichtet: Im Cloudflare-Worker fehlen der Speicher „MOM“ und der Zeitplan (Schritte oben im Abschnitt „Aufwärts-Alarme“ in <code>workers/yahoo-proxy.js</code>). Die Prüfung in der App funktioniert auch ohne.' :
          'Der Worker ist gerade nicht erreichbar: ' + esc(werr.message)) + '</p></div>' + footHtml() + '</div>';
      bindLocal(c);
      return;
    }
    var latest = d.latest || {}, cfg = d.cfg || {}, open = d.open || {};
    var mkTxt = (open.eu ? 'Europa offen' : 'Europa zu') + ' · ' + (open.us ? 'USA offen' : 'USA zu');
    var pushOn = !!sub;
    var html = '<div class="view-container">' + headHtml() + localCardHtml() +
      '<div class="section-label" style="font-size:.72rem;font-weight:800;text-transform:uppercase;color:var(--text-dim);margin:14px 2px 6px;">Push bei geschlossener App (Cloudflare-Worker)</div>' +
      // Einstellungen
      '<div class="card">' +
        '<div class="mom-set">' +
          '<div><b>Push auf diesem Handy</b><small>' + (pushOn ? 'An – auch wenn die App geschlossen ist' : 'Aus') + ' · ' + (d.devices || 0) + (d.devices === 1 ? ' Gerät' : ' Geräte') + ' angemeldet</small></div>' +
          '<button type="button" class="ui-switch' + (pushOn ? ' on' : '') + '" id="mom-push" role="switch" aria-checked="' + pushOn + '" aria-label="Push an/aus"></button>' +
        '</div>' +
        '<div class="mom-set">' +
          '<div><b>Alarme insgesamt</b><small>' + (cfg.enabled ? 'An' : 'Pausiert') + ' · ' + esc(mkTxt) + '</small></div>' +
          '<button type="button" class="ui-switch' + (cfg.enabled ? ' on' : '') + '" id="mom-enabled" role="switch" aria-checked="' + !!cfg.enabled + '" aria-label="Alarme an/aus"></button>' +
        '</div>' +
        '<div class="mom-actions"><button type="button" class="chip-btn" id="mom-test">Test-Nachricht senden</button><button type="button" class="chip-btn" id="mom-run">Jetzt prüfen</button></div>' +
      '</div>';

    // Letzter Lauf
    var sigs = latest.signals || [];
    html += '<div class="card"><div class="card-header-dotted"><span class="card-title">Letzte Prüfung</span><span class="sector-label">' +
      (latest.at ? esc(time(latest.at)) + ' Uhr · ' + (latest.scanned || 0) + ' Aktien' : 'noch keine') + '</span></div>' +
      (sigs.length ? sigs.slice(0, 15).map(function (s) { return sigRow(s, false); }).join('') :
        '<div class="state-box" style="padding:14px 6px;"><p style="font-size:.8rem;">' + (latest.at ? 'Bei der letzten Prüfung stieg keine Aktie schnell genug im steigenden Tageskanal.' : 'Die erste Prüfung läuft zur nächsten Handelszeit (Europa ab 9:15, USA ab 15:45 Uhr).') + '</p></div>') +
      (latest.note ? '<div style="font-size:.7rem;color:var(--text-dim);margin-top:6px;">' + esc(latest.note) + '</div>' : '') +
      (latest.errors && latest.errors.length ? '<div style="font-size:.68rem;color:var(--bearish);margin-top:6px;">Hinweis: ' + esc(latest.errors[0]) + '</div>' : '') +
      '</div>';

    // Heute gemeldet
    var today = d.today || [];
    html += '<div class="card"><div class="card-header-dotted"><span class="card-title">Heute gemeldet</span><span class="sector-label">' + today.length + (today.length === 1 ? ' Alarm' : ' Alarme') + '</span></div>' +
      (today.length ? today.map(function (s) { return sigRow(s, true); }).join('') :
        '<div class="state-box" style="padding:14px 6px;"><p style="font-size:.8rem;">Heute noch keine Aufwärts-Alarme.</p></div>') + '</div>';

    html += footHtml() + '</div>';
    c.innerHTML = html;
    bind(c, d);
  }

  function footHtml() {
    return '<div style="font-size:.66rem;color:var(--text-dim);line-height:1.5;margin:4px 2px 0;">So wird erkannt: Kurs steigt in ~15 Min. um den Mindestanstieg (oder in ~30 Min. um das 1,5-Fache), die Trendlinie des Tages (15-Min.-Kurse seit Börsenstart) zeigt nach oben, der Kurs liegt auf oder über ihr und der Tag ist im Plus. Liegt er deutlich über dem Kanal, heißt es „Ausbruch“. Kurse von Yahoo, teils bis 15 Min. verzögert. Wer steigenden Kursen hinterherkauft, erwischt oft das Hoch – setze dir vor dem Einstieg einen Stop. Keine Anlageberatung.</div>';
  }

  function bindLocal(c) {
    var UI = window.App.UI;
    c.querySelectorAll('[data-mom-t]').forEach(function (el) {
      el.onclick = function () { UI.openStock(el.getAttribute('data-mom-t'), 'chart'); };
    });
    var a = c.querySelector('#mom-auto');
    if (a) a.onclick = function () {
      var on = !autoOn();
      setAuto(on);
      if (on) {
        if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
        startAuto();
        UI.toast('An: alle 5 Min. Kurse laden und prüfen');
      } else { clearInterval(auto.tick); UI.toast('Automatisches Laden aus'); }
      load(c, true);
    };
    c.querySelectorAll('[data-mom-rise]').forEach(function (b) {
      b.onclick = function () {
        var v = Number(b.getAttribute('data-mom-rise'));
        var lc = localCfg(); lc.minRise = v; saveCfg(lc);
        UI.toast('Mindestanstieg: ' + String(v).replace('.', ',') + ' %');
        api('/mom/cfg', { minRise: v }).catch(function () {}).then(function () { load(c, true); });
      };
    });
    var r = c.querySelector('#mom-run-local');
    if (r) r.onclick = function () {
      if (auto.running) return;
      r.textContent = 'Lädt alle Kurse…';
      var poll = setInterval(function () {
        var pr = window.App.Live.getProgress();
        if (pr.running && document.body.contains(r)) r.textContent = 'Lädt… ' + pr.done + ' / ' + pr.total;
      }, 500);
      runLocal(true).then(function () { clearInterval(poll); load(c, true); });
    };
  }

  function bind(c, d) {
    var UI = window.App.UI;
    bindLocal(c);
    c.querySelectorAll('[data-mom-t]').forEach(function (el) {
      el.onclick = function () { UI.openStock(el.getAttribute('data-mom-t'), 'chart'); };
      el.onkeydown = function (e) { if (e.key === 'Enter') el.onclick(); };
    });
    var err = function (e) {
      UI.toast(e.status === 401 ? 'App-Passwort fehlt: Menü ⋮ › Sync & Passwort' : (e.message || 'Fehler'));
    };
    c.querySelector('#mom-push').onclick = function () {
      var b = this, on = b.classList.contains('on');
      b.disabled = true;
      (on ? disablePush() : enablePush()).then(function () {
        UI.toast(on ? 'Push auf diesem Handy aus' : 'Push an – du bekommst Aufwärts-Alarme');
        load(c);
      }).catch(function (e) { b.disabled = false; err(e); });
    };
    c.querySelector('#mom-enabled').onclick = function () {
      var on = !this.classList.contains('on');
      api('/mom/cfg', { enabled: on }).then(function () { UI.toast(on ? 'Aufwärts-Alarme an' : 'Aufwärts-Alarme pausiert'); load(c); }).catch(err);
    };
    c.querySelector('#mom-test').onclick = function () {
      api('/push/test', {}).then(function (r) {
        UI.toast(r.sent ? 'Test an ' + r.sent + (r.sent === 1 ? ' Gerät' : ' Geräte') + ' gesendet' : 'Kein Gerät angemeldet – erst „Push auf diesem Handy“ einschalten');
      }).catch(err);
    };
    c.querySelector('#mom-run').onclick = function () {
      var b = this;
      b.disabled = true; b.textContent = 'Prüfe alle Aktien…';
      api('/mom/run', {}).then(function (r) {
        UI.toast(r.error ? r.error : (r.scanned || 0) + ' Aktien geprüft · ' + (r.signals || []).length + ' steigen gerade');
        load(c);
      }).catch(function (e) { b.disabled = false; b.textContent = 'Jetzt prüfen'; err(e); });
    };
  }

  return { initView: initView, initRising: initRising, enablePush: enablePush, startAuto: startAuto, runLocal: runLocal, _signalOf: signalOf };
})();
