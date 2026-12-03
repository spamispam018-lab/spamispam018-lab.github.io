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

  /** Meldung auf diesem Gerät (solange die App offen ist) */
  function notifyLocal(fresh) {
    var top = fresh.slice(0, 4);
    var title = fresh.length === 1 ? '📈 ' + top[0].t + ' steigt gerade' : '📈 ' + fresh.length + ' Aktien steigen gerade';
    var body = top.map(function (s) { return s.t + ' ' + pct(s.r15) + ' in 15 Min. · Tag ' + pct(s.day) + (s.kind.indexOf('Ausbruch') === 0 ? ' · Ausbruch' : ''); }).join('\n');
    if (window.App.UI) window.App.UI.toast(title.replace('📈 ', '') + ' – siehe „Letzte 5 Min.“');
    if (!('Notification' in window) || Notification.permission !== 'granted' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.ready.then(function (reg) {
      reg.showNotification(title, { body: body, tag: 'mom-local-' + Date.now(), icon: './icons/icon-192.png', badge: './icons/icon-192.png', data: { url: './#/rising' } });
    }).catch(function () {});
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


  /* ---------- Seite „Letzte 5 Min.“ ---------- */
  var risingEl = null, risingTimer = null, progTimer = null, wasBusy = false;
  function refreshPage() { if (risingEl && document.body.contains(risingEl) && location.hash.indexOf('#/rising') === 0) renderRising(risingEl); }

  function sigRow(s, showTime) {
    var bo = String(s.kind || '').indexOf('Ausbruch') === 0;
    return '<div class="mom-row" data-mom-t="' + esc(s.t) + '" role="button" tabindex="0">' +
      '<div class="mom-l"><div class="mom-top"><span class="ticker-badge">' + esc(s.t) + '</span><span class="mom-name">' + esc(s.n || '') + '</span></div>' +
        '<div class="mom-sub">' + (showTime && s.at ? esc(time(s.at)) + ' Uhr · ' : '') + '<span class="mom-kind' + (bo ? ' bo' : '') + '">' + esc(s.kind || '') + '</span>' +
        (s.nr ? ' · ' + s.nr + '. Meldung heute' : '') + '</div></div>' +
      '<div class="mom-r"><div class="mom-r15">' + pct(s.r15) + '<small>15 Min.</small></div><div class="mom-day">Tag ' + pct(s.day) + '</div></div></div>';
  }

  function initRising() {
    var c = document.getElementById('app-view-content');
    if (!c) return;
    risingEl = c;
    clearInterval(risingTimer);
    renderRising(c);
    risingTimer = setInterval(function () {
      if (!document.body.contains(c) || location.hash.indexOf('#/rising') !== 0) { clearInterval(risingTimer); return; }
      if (!document.hidden && !isBusy()) renderRising(c);      // während des Ladens nicht neu aufbauen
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
      wasBusy = busy;
    }, 400);
  }

  function isBusy() {
    var L = window.App.Live;
    return auto.running || !!(L && L.getProgress().running);
  }

  function renderRising(c) {
    var ls = auto.lastScan, mk = marketsOpen(), on = autoOn(), cfg = localCfg();
    var L = window.App.Live, pr = L ? L.getProgress() : {};
    var age = ls ? Math.round((Date.now() - new Date(ls.at).getTime()) / 60000) : null;
    var list = ls ? (ls.signals || []) : [];
    var busy = auto.running || pr.running;
    var next = on && auto.lastRun ? Math.max(0, Math.round((auto.lastRun + INTERVAL - Date.now()) / 60000)) : null;
    var status = busy ? 'Lädt gerade… ' + (pr.done || 0) + ' / ' + (pr.total || 0) :
      !on ? 'Aus – nur auf Knopfdruck' :
      (!mk.eu && !mk.us ? 'Wartet auf die Handelszeit (Europa ab 9:15, USA ab 15:45 Uhr)' : 'An' + (next != null ? ' · nächste Prüfung in ' + (next || 'unter 1') + ' Min.' : ''));
    var sub = ls ? 'Stand ' + time(ls.at) + ' Uhr' + (age != null ? ' (vor ' + (age < 1 ? 'unter 1' : age) + ' Min.)' : '') + ' · ' + (ls.ok || 0) + ' Kurse geladen' : 'Noch keine Prüfung';
    var day = localDay(mk.day);
    var rises = [0.5, 0.75, 1, 1.5, 2];

    var html = '<div class="view-container">' +
      '<div class="page-head"><div><h2 style="font-size:1.25rem;font-weight:700;margin-bottom:4px;">Letzte 5 Minuten</h2>' +
      '<div style="font-size:.78rem;color:var(--text-dim);line-height:1.45;">Genau die Aktien, die bei der jüngsten Prüfung nach unseren Regeln gestiegen sind. Die Kurse werden wie bei „Kurse neu laden“ geholt.</div></div></div>' +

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

      '<div class="card" id="rising-set"><div class="card-header-dotted"><span class="card-title">Einstellungen</span></div>' +
        '<div class="mom-set"><div><b>Alle 5 Min. automatisch</b><small>Wie „Kurse neu laden“, solange die App offen ist. ' + esc(status) + '</small></div>' +
          '<button type="button" class="ui-switch' + (on ? ' on' : '') + '" id="mom-auto" role="switch" aria-checked="' + on + '" aria-label="Automatisch laden an/aus"></button></div>' +
        '<div style="font-size:.78rem;font-weight:700;margin:12px 0 6px;">Mindestanstieg in 15 Minuten</div>' +
        '<div class="mom-chips">' + rises.map(function (r) {
          return '<button type="button" class="chip-btn' + (Math.abs(cfg.minRise - r) < 0.01 ? ' active' : '') + '" data-mom-rise="' + r + '">' + String(r).replace('.', ',') + ' %</button>';
        }).join('') + '</div>' +
        '<div style="font-size:.7rem;color:var(--text-dim);line-height:1.5;margin-top:6px;">Kleiner = früher, aber mehr Fehlsignale. Höchstens ' + cfg.maxPerDay + ' Meldungen je Aktie und Tag, frühestens ' + cfg.gapMin + ' Min. nach der letzten und nur bei neuem Hoch.</div>' +
      '</div>' +

      '<div class="card" id="rising-today"><div class="card-header-dotted"><span class="card-title">Heute gemeldet</span><span class="sector-label">' + day.log.length + '</span></div>' +
        (day.log.length ? day.log.map(function (s) { return sigRow(s, true); }).join('') :
          '<div style="font-size:.78rem;color:var(--text-dim);padding:8px 0;">Heute noch keine Meldungen.</div>') +
      '</div>' +

      '<div style="font-size:.66rem;color:var(--text-dim);line-height:1.5;margin:4px 2px 0;">So wird erkannt: Kurs steigt in ~15 Min. um den Mindestanstieg (oder in ~30 Min. um das 1,5-Fache), die Trendlinie des Tages (5-Min.-Kurse seit Börsenstart) zeigt nach oben, der Kurs liegt auf oder über ihr und der Tag ist im Plus. Deutlich über dem Kanal = „Ausbruch“. Ein Lauf lädt alle Aktien einzeln und dauert 1–2 Minuten. Kurse von Yahoo, teils bis 15 Min. verzögert. Wer steigenden Kursen hinterherkauft, erwischt oft das Hoch – setze dir vor dem Einstieg einen Stop. Keine Anlageberatung.</div>' +
    '</div>';
    c.innerHTML = html;

    var UI = window.App.UI;
    if (UI.foldCards) UI.foldCards(c, [
      { id: 'mk-rising', title: 'Gestiegen in den letzten 5 Minuten', defaultOpen: true, desc: 'Aktien der jüngsten Prüfung',
        summary: function () { return list.length ? list.length + (list.length === 1 ? ' Aktie' : ' Aktien') + ': ' + list.slice(0, 5).map(function (s) { return s.t; }).join(', ') + ' · ' + time(ls.at) + ' Uhr' : (ls ? 'Keine Aktie gestiegen · ' + time(ls.at) + ' Uhr' : 'Noch keine Prüfung'); } },
      { id: 'mk-rising-set', title: 'Einstellungen', desc: 'Automatik und Mindestanstieg',
        summary: function () { return (on ? 'Alle 5 Min. an' : 'Automatik aus') + ' · Mindestanstieg ' + String(cfg.minRise).replace('.', ',') + ' %'; } },
      { id: 'mk-rising-today', title: 'Heute gemeldet', desc: 'Alle Meldungen von heute',
        summary: function () { return day.log.length ? day.log.length + ' Meldungen · zuletzt ' + day.log[0].t + ' um ' + time(day.log[0].at) + ' Uhr' : 'Heute noch keine Meldungen'; } }
    ]);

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
        lc.minRise = v; saveCfg(lc);
        UI.toast('Mindestanstieg: ' + String(v).replace('.', ',') + ' %');
        renderRising(c);
      };
    });
    var r = c.querySelector('#rising-run');
    if (r) r.onclick = function () {
      if (isBusy()) { if (L) L.cancel(); UI.toast('Laden wird abgebrochen…'); return; }   // nochmal tippen = abbrechen
      r.textContent = 'Lädt alle Kurse…';
      runLocal(true).then(function () { renderRising(c); });
    };
  }

  return { initRising: initRising, initView: initRising, startAuto: startAuto, runLocal: runLocal, _signalOf: signalOf };
})();
