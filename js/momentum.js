/**
 * js/momentum.js – Markt › „Erste Kerze“ (Route #/rising).
 *
 * Strategie „Erste Kerze“ (First Candle Range), geprüft vom Alarm-Worker alle 5 Minuten – auch bei geschlossener App:
 *   1. Erste 5-Min.-Kerze nach Börsenstart (Xetra 9:00, USA 15:30 Uhr): ihr Hoch.
 *   2. Ausbruch: eine grüne Kerze schließt über diesem Hoch.
 *   3. Lücke (FVG): Tief der nächsten Kerze liegt über dem Hoch der Kerze vor dem Ausbruch.
 *   4. Kauf-Limit am oberen Rand der Lücke, Stop knapp darunter, Ziel 3 × Risiko; Limit gilt 60 Min., sonst Verkauf zum Schluss.
 * Dazu: starke Bewegung in der letzten Stunde, Heute im Blick, Positionen mit Stop, Trades, Risiko, Bilanz, Strategie-Check.
 * Gleiche Regel: workers/alarm-worker.js (fcrSetup/fcrState) und scripts/fcr_backtest.py. Keine Anlageberatung.
 */
window.App = window.App || {};

window.App.Momentum = (function () {
  'use strict';

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pct(v) { return (v >= 0 ? '+' : '') + window.App.Format.number(v, 1) + ' %'; }
  function time(iso) { var d = new Date(iso); return isNaN(d) ? '' : d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); }

  var CFG_KEY = 'mom_cfg_cache_v1', remTick = null;
  function localCfg() {
    var d = { notifyDown: true, usPre: true, win: 90, rr: 3, fMarket: 'mark', fVol: 'mark', fTrend: 'mark', hourMin: 5, hourPush: true, patIntra: true, patDaily: true, fRS: 'mark', fEarn: 'mark', minQ: 0 };
    try { return Object.assign(d, JSON.parse(localStorage.getItem(CFG_KEY) || '{}')); } catch (e) { return d; }
  }
  function saveCfg(c) {
    try { localStorage.setItem(CFG_KEY, JSON.stringify({ notifyDown: c.notifyDown !== false, usPre: c.usPre !== false, win: c.win, rr: c.rr, fMarket: c.fMarket, fVol: c.fVol, fTrend: c.fTrend, hourMin: c.hourMin, hourPush: c.hourPush !== false, patIntra: c.patIntra !== false, patDaily: c.patDaily !== false, fRS: c.fRS, fEarn: c.fEarn, minQ: c.minQ || 0 })); } catch (e) {}
  }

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
    return { eu: wk(be) && be.hm >= 9 * 60 + 5 && be.hm <= 17 * 60 + 35, us: wk(ny) && ny.hm >= 9 * 60 + 35 && ny.hm <= 16 * 60,
      usPre: wk(ny) && ny.hm >= 4 * 60 + 15 && ny.hm < 9 * 60 + 30, day: be.date, nyDay: ny.date,
      euStart: be.dayStart, usStart: ny.dayStart, beHm: be.hm, nyHm: ny.hm, euWk: wk(be), usWk: wk(ny) };
  }

  /* ---------- Erste Kerze: gleiche Regel wie im Alarm-Worker (für die Signal-Bilanz mit echten Kerzen) ---------- */
  var FCR = { minRisk: 0.2, maxRisk: 3, buf: 0.0005, validBars: 12 };
  function fcrState(cd, s, rr, final) {
    var entry = s.entry, stop = s.stop, target = rr > 0 ? entry + rr * (entry - stop) : null, fill = -1, j;
    for (j = s.i + 1; j < cd.length && j <= s.i + FCR.validBars; j++) {
      if (target != null && cd[j].h >= target && cd[j].l > entry) return { st: 'miss' };
      if (cd[j].l <= entry) { fill = j; break; }
    }
    if (fill < 0) return { st: final || cd.length - 1 >= s.i + FCR.validBars ? 'exp' : 'set' };
    for (j = fill; j < cd.length; j++) {
      var po = j > fill ? cd[j].o : entry;
      if (cd[j].l <= stop) return { st: 'loss', exit: Math.min(stop, po) };
      if (target != null && j > fill && cd[j].h >= target) return { st: 'win', exit: target };
    }
    return { st: final ? 'close' : 'fill', exit: cd[cd.length - 1].c };
  }
  var ST = { set: ['Limit wartet', ''], fill: ['gekauft (Limit erreicht)', 'ok'], win: ['Ziel erreicht', 'ok'], loss: ['Stop erreicht', 'bad'],
    miss: ['verpasst – Ziel vor dem Rücklauf', ''], exp: ['nicht ausgeführt', ''], close: ['zum Schluss verkauft', ''] };

  /** Watchlist an den Alarm-Worker (für Kerzenmuster-Push), nur wenn geändert */
  function syncWatch() {
    var wl = [];
    try { wl = (window.App.Data.getWatchlist() || []).slice(0, 60); } catch (e) { return; }
    var sig = wl.join(',');
    try { if (localStorage.getItem('alarm_watch_sync_v1') === sig) return; } catch (e) {}
    api('/watch', { list: wl }).then(function () { try { localStorage.setItem('alarm_watch_sync_v1', sig); } catch (e) {} }).catch(function () {});
  }
  /** Beim App-Start: Watchlist abgleichen, Erinnerung vor Börsenschluss (solange die App offen ist) */
  function startAuto() {
    setTimeout(syncWatch, 4000);
    clearInterval(remTick);
    remTick = setInterval(checkReminder, 60000);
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

  /** Erinnerung 15 Min. vor Börsenschluss (App offen; bei geschlossener App schickt der Alarm-Worker sie) */
  function checkReminder() {
    var mk = marketsOpen(), done = {};
    try { done = JSON.parse(localStorage.getItem(REM_KEY) || '{}'); } catch (e) {}
    var fire = function (reg, label, inWin) {
      var k = reg + ':' + mk.day;
      if (!inWin || done[k]) return;
      var mine = positions().filter(function (p) { return !p.sold && region(p.t) === reg; }).map(function (p) { return p.t; });
      var log = ((srv.data && srv.data.today) || []).filter(function (x) { return x.dir !== 'down' && region(x.t) === reg; }).map(function (x) { return x.t; });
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
  /** Setups „Erste Kerze“ und Stunden-Anstiege vom Worker einmal je Aktie und Tag festhalten */
  function recordSignals(list) {
    if (!list || !list.length) return;
    var j = journal(), have = {};
    j.forEach(function (e) { have[e.t + '|' + e.day + '|' + (e.src || '5m')] = 1; });
    var added = false;
    list.forEach(function (s) {
      var src = s.src || '5m';
      if (s.dir === 'down' || !s.px || !s.at || (src !== 'fcr' && src !== '1h')) return;
      var day = s.day && /^\d{4}-\d\d-\d\d$/.test(s.day) ? s.day : region(s.t) === 'us' ? tzParts('America/New_York', new Date(s.at)).date : tzParts('Europe/Berlin', new Date(s.at)).date;
      if (have[s.t + '|' + day + '|' + src]) return;
      have[s.t + '|' + day + '|' + src] = 1;
      var e = { t: s.t, n: s.n, day: day, at: s.at, px: s.px, stop: s.stop || null, kind: s.kind, src: src };
      if (src === 'fcr') { e.px = s.entry || s.px; e.entry = s.entry || s.px; e.target = s.target; e.rr = s.rr; e.sb = s.sb; e.flt = !!s.flt; e.q = s.q; e.qMax = s.qMax; }
      j.push(e);
      added = true;
    });
    if (added) { j.sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); }); saveJournal(j); }
  }
  function dayDone(e) {
    var mk = marketsOpen(), reg = region(e.t), today = reg === 'us' ? mk.nyDay : mk.day;
    return e.day < today || (e.day === today && (reg === 'us' ? mk.nyHm >= 16 * 60 + 5 : mk.beHm >= 17 * 60 + 40));
  }
  function proxyChart(t, interval, range) {
    return fetch(PROXY + '/?ticker=' + encodeURIComponent(t) + '&interval=' + interval + '&range=' + range + '&t=' + Date.now()).then(function (r) { return r.json(); })
      .then(function (d) { return d && d.chart && d.chart.result && d.chart.result[0]; });
  }
  /** Ergebnisse nachtragen: Erste Kerze mit echten 5-Min.-Kerzen (Limit, Stop, Ziel), Stunden-Anstieg mit dem Schlusskurs */
  function settleJournal() {
    var j = journal();
    var open = j.filter(function (e) { return !e.exit && !e.res && (e.src === 'fcr' || e.src === '1h') && dayDone(e); });
    if (!open.length) return Promise.resolve(false);
    var jobs = {};
    open.forEach(function (e) { var k = e.t + '|' + (e.src === 'fcr' ? 'i' : 'd'); (jobs[k] = jobs[k] || []).push(e); });
    var keys = Object.keys(jobs).slice(0, 24), age = function (d) { return (Date.now() - new Date(d + 'T12:00:00Z').getTime()) / 86400000; };
    return Promise.all(keys.map(function (k) {
      var es = jobs[k], t = es[0].t, intra = k.slice(-1) === 'i';
      var oldest = Math.max.apply(null, es.map(function (e) { return age(e.day); }));
      if (intra && oldest > 58) { es.forEach(function (e) { e.res = 'alt'; }); return null; }
      return proxyChart(t, intra ? '5m' : '1d', intra ? (oldest < 4 ? '5d' : '60d') : '1mo').then(function (res) {
        if (!res) return;
        var ts = res.timestamp || [], q = (res.indicators.quote[0] || {}), i;
        if (!intra) {
          var off = (res.meta && res.meta.gmtoffset) || 0, byDay = {};
          for (i = 0; i < ts.length; i++) if (q.close[i] > 0) byDay[new Date((ts[i] + off) * 1000).toISOString().slice(0, 10)] = q.close[i];
          // Yahoo lässt den Schlusskurs des letzten Tages im Tagesbalken oft leer (null) – dann steht er in meta
          var m = res.meta || {};
          if (m.regularMarketPrice > 0 && m.regularMarketTime) { var md = new Date((m.regularMarketTime + off) * 1000).toISOString().slice(0, 10); if (!byDay[md]) byDay[md] = m.regularMarketPrice; }
          es.forEach(function (e) { if (byDay[e.day]) { e.exit = byDay[e.day]; e.ret = (e.exit / e.px - 1) * 100; } });
          return;
        }
        var bars = [];
        for (i = 0; i < ts.length; i++) if (q.close[i] > 0) bars.push({ ts: ts[i], o: q.open[i] || q.close[i], h: Math.max(q.high[i] || 0, q.close[i]), l: Math.min(q.low[i] || q.close[i], q.close[i]), c: q.close[i] });
        es.forEach(function (e) {
          if (!e.sb || !e.entry || !e.stop) { e.res = 'alt'; return; }
          var si = -1;
          for (var k2 = 0; k2 < bars.length; k2++) if (bars[k2].ts === e.sb) { si = k2; break; }
          if (si < 0) return;
          var end = si;                                           // Kerzen bis Börsenschluss desselben Tages
          while (end + 1 < bars.length && bars[end + 1].ts - bars[end].ts < 4 * 3600) end++;
          var rr = e.rr != null ? e.rr : 3, r = fcrState(bars.slice(0, end + 1), { i: si, entry: e.entry, stop: e.stop }, rr, true);
          e.res = r.st;
          if (r.exit) { e.exit = r.exit; e.ret = (r.exit / e.entry - 1) * 100; e.R = (r.exit - e.entry) / (e.entry - e.stop); }
        });
      }).catch(function () {});
    })).then(function () { saveJournal(j); return true; });
  }
  var jSrc = 'fcr', jAll = false;
  function posValue() { var rk = risk(); return rk.depot * rk.maxPosPct / 100; }
  function journalStats() {
    var all = journal().filter(function (e) { return (e.src || '5m') === jSrc && (jAll || !e.flt); });
    var rk = risk(), pv = posValue();
    // Kosten: Spread/Gebühr je Seite + feste Gebühr je Order bezogen auf die übliche Positionsgröße
    var f = 2 * fee() + (pv > 0 ? 2 * rk.feeEur / pv * 100 : 0), done = all.filter(function (e) { return e.exit; });
    var n = done.length, wins = 0, sum = 0, sq = 0, gw = 0, gl = 0;
    done.forEach(function (e) { var r = e.ret - f; sum += r; sq += r * r; if (r > 0) { wins++; gw += r; } else gl -= r; });
    var avg = n ? sum / n : null, sd = n > 1 ? Math.sqrt(Math.max(0, (sq - n * avg * avg) / (n - 1))) : null, ci = sd != null ? 1.645 * sd / Math.sqrt(n) : null;
    var cnt = function (k) { return all.filter(function (e) { return e.res === k; }).length; };
    return { n: n, open: all.filter(function (e) { return !e.exit && !e.res; }).length, hit: n ? wins / n * 100 : null, avg: avg, sum: sum, list: all.slice(0, 40), cost: f,
      lo: ci != null ? avg - ci : null, hi: ci != null ? avg + ci : null, pf: gl > 0 ? gw / gl : null,
      win: cnt('win'), loss: cnt('loss'), close: cnt('close'), miss: cnt('miss'), exp: cnt('exp') };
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
  function serverCfg() { var c = localCfg(); return { win: c.win, rr: c.rr, notifyDown: c.notifyDown !== false, usPre: c.usPre !== false, fMarket: c.fMarket, fVol: c.fVol, fTrend: c.fTrend, hourMin: c.hourMin, hourPush: c.hourPush !== false, patIntra: c.patIntra !== false, patDaily: c.patDaily !== false, fRS: c.fRS, fEarn: c.fEarn, minQ: c.minQ || 0, enabled: true }; }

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

  /* ---------- Seite „Erste Kerze“ ---------- */
  var risingEl = null, risingTimer = null;
  function refreshPage() { if (risingEl && document.body.contains(risingEl) && location.hash.indexOf('#/rising') === 0) renderRising(risingEl); }


  function money(v) { return v == null ? '–' : pct(v); }
  function positionsHtml(sigByT) {
    var list = positions(), st = dayState(), r = risk(), F = window.App.Format;
    var openRisk = 0, openPl = 0;
    var rows = list.map(function (p) {
      var lp = p.sold ? p.exit : sigByT[p.t] && (sigByT[p.t].curPx || sigByT[p.t].px), now = lp ? (lp / p.entry - 1) * 100 : null;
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
      (rows || '<div style="font-size:.78rem;color:var(--text-dim);padding:8px 0;line-height:1.5;">Noch nichts gekauft. Tippe bei einem Setup auf <b>Gekauft</b>: Die App schlägt die Stückzahl nach deinem Risiko vor, wacht (mit Push auch der Alarm-Worker) über den Stop und erinnert dich 15 Min. vor Börsenschluss ans Verkaufen.</div>') +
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

  /* ---------- Strategie-Check: Rückblick-Test auf GitHub (scripts/fcr_backtest.py -> data/fcr_stats*.json) ---------- */
  var chk = { d: null, d1: null, at: 0 };
  function loadCheck() {
    if (chk.at && Date.now() - chk.at < 3600000) return Promise.resolve();
    var get = function (f) { return fetch('data/' + f + '?t=' + Math.floor(Date.now() / 3600000)).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }); };
    return Promise.all([get('fcr_stats.json'), get('fcr_stats_1m.json')]).then(function (r) { chk.d = r[0]; chk.d1 = r[1]; chk.at = Date.now(); });
  }
  function pct2(v) { return (v >= 0 ? '+' : '−') + window.App.Format.number(Math.abs(v), 2) + ' %'; }
  function statLine(x, label) {
    if (!x || !x.n) return '';
    var F = window.App.Format;
    return '<div class="mom-wf" style="margin-top:8px;"><b>' + esc(label) + '</b><br>' + x.n + ' Trades · ' + Math.round(x.hit) + ' % im Plus · Ø <b class="' + (x.avg >= 0 ? 'up' : 'dn') + '">' + pct2(x.avg) + '</b> je Trade nach Kosten' +
      (x.lo != null ? ' (Spanne ' + F.number(x.lo, 2) + ' … ' + F.number(x.hi, 2) + ' %)' : '') + '<br>' +
      'vor Kosten Ø ' + pct2(x.gross) + ' · Ø ' + F.number(x.avgR, 2) + ' R · Profit-Faktor ' + (x.pf == null ? '–' : F.number(x.pf, 2)) + ' · Ø Stop ' + F.number(x.risk, 2) + ' %' +
      (x.win != null ? '<br>Ziel ' + x.win + ' · Stop ' + x.loss + ' · Schluss ' + x.close : '') + '</div>';
  }
  function checkHtml() {
    var d = chk.d, d1 = chk.d1, F = window.App.Format;
    var head = '<div class="card" id="rising-check"><div class="card-header-dotted"><span class="card-title">Strategie-Check</span></div>';
    if (!d || !d.base) return head + '<div class="cp-info" style="padding:6px 0;">Noch kein Ergebnis. Der Test läuft jeden Abend per GitHub Action („Strategie-Check Erste Kerze“, auch manuell startbar).</div></div>';
    var b = d.base, ok = b.test && b.test.lo > 0, c = d.chosen || {};
    var verdict = ok ? '✅ Auf den ungesehenen Tagen liegt die ganze Spanne über null.' :
      '❌ Nach Kosten verliert die Regel im Schnitt Geld – auch auf den ungesehenen Tagen. Vor Kosten liegt sie bei ' + pct2(b.all.gross) + ' je Trade, also etwa bei null: Die Kosten entscheiden.';
    return head +
      '<div class="cp-info" style="margin-bottom:6px;">Die Regel auf echten 5-Min.-Kursen der letzten ' + d.days + ' Handelstage durchgespielt (' + d.tickers + ' Aktien, ' + d.setups + ' Setups). Kosten ' + F.number(d.cost, 2) + ' % je Trade. Stand ' + esc(new Date(d.at).toLocaleDateString('de-DE')) + '.</div>' +
      '<div class="mom-warn" style="background:var(--bg-tertiary);color:var(--text-primary);">' + esc(verdict) + '</div>' +
      statLine(b.all, 'Regel wie im Video (' + b.label + '), alle Tage') +
      statLine(b.test, 'Dieselbe Regel nur auf den letzten ' + Math.round(d.days / 3) + ' Tagen') +
      (b.outcomes ? '<div class="cp-info" style="margin-top:6px;">Von allen Setups lief der Kurs bei ' + b.outcomes.miss + ' direkt zum Ziel, ohne das Limit zu erreichen (verpasst), ' + b.outcomes.nofill + ' Limits wurden nicht ausgeführt.</div>' : '') +
      (c.test ? statLine(c.test, 'Beste Filter-Kombination (ausgewählt auf den ersten 2/3 der Tage): ' + c.label + ' – geprüft auf dem letzten 1/3') : '') +
      (d1 && d1.base ? statLine(d1.base.all, 'Genau wie im Video: Lücke auf 1-Min.-Kerzen (' + d1.days + ' Tage, ' + d1.tickers + ' Aktien)') + statLine(d1.base.test, '1-Min.-Variante, letzte ' + Math.round(d1.days / 3) + ' Tage') : '') +
      '<details style="margin-top:8px;"><summary style="font-size:.72rem;color:var(--text-dim);cursor:pointer;">Alle Filter im Vergleich (beste 8 von ' + d.variants + ', alle Tage)</summary>' +
        (d.top || []).map(function (x) { return '<div class="mom-sub" style="margin:6px 0;">' + esc(x.label) + ': ' + x.all.n + ' Trades, Ø <b>' + pct2(x.all.avg) + '</b> nach Kosten, ' + Math.round(x.all.hit) + ' % im Plus</div>'; }).join('') +
        '<div class="cp-info">Achtung: Die beste von vielen Varianten sieht im Rückblick immer gut aus. Zählt nur, was auf den ungesehenen Tagen hält.</div></details>' +
      '<div class="cp-info" style="margin-top:8px;">Einschränkungen: Kurse von Yahoo (Europa teils 15 Min. verzögert), 60 bzw. 30 Tage sind wenig, Spread und Gebühr können bei dir anders sein. Deine echte Bilanz steht in „Signal-Bilanz“ und „Meine Trades“.</div></div>';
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
    var st = journalStats(), f = st.cost, F = window.App.Format;
    var rows = st.list.map(function (e) {
      var net = e.exit ? e.ret - f : null, lab = e.src === 'fcr' ? (ST[e.res] || ['', ''])[0] : '';
      return '<div class="mom-jr"><span class="ticker-badge">' + esc(e.t) + '</span><span class="mom-jd">' + esc(e.day.slice(8, 10) + '.' + e.day.slice(5, 7) + '. ' + time(e.at)) + (lab ? ' · ' + esc(lab) : '') + (e.flt ? ' · gefiltert' : '') + '</span>' +
        '<span class="mom-jp">' + F.number(e.px, 2) + ' → ' + (e.exit ? F.number(e.exit, 2) : e.res ? '–' : 'offen') + '</span>' +
        '<span class="mom-jn ' + (net == null ? '' : net >= 0 ? 'up' : 'dn') + '">' + (net == null ? '' : pct(net)) + '</span></div>';
    }).join('');
    return '<div class="card" id="rising-bilanz"><div class="card-header-dotted"><span class="card-title">Signal-Bilanz</span><span class="sector-label">' + st.n + '</span></div>' +
      '<div style="font-size:.74rem;color:var(--text-dim);line-height:1.5;margin-bottom:8px;">' + (jSrc === 'fcr' ? 'Jedes Setup „Erste Kerze“ seit der Umstellung, nachgerechnet mit den echten 5-Min.-Kerzen: Kauf nur, wenn das Limit erreicht wurde, dann Stop, Ziel oder Verkauf zum Schluss.' : 'Kauf beim ersten Stunden-Anstieg des Tages, Verkauf zum Schlusskurs.') +
        ' Kosten ' + F.number(f, 2) + ' % je Trade (Gebühr aus „Risiko & Depot“ auf ' + F.number(posValue(), 0) + ' € Position).</div>' +
      '<div class="mom-chips" style="margin-bottom:8px;">' + [['fcr', 'Erste Kerze'], ['1h', '1-Std.-Anstieg']].map(function (x) {
        return '<button type="button" class="chip-btn' + (jSrc === x[0] ? ' active' : '') + '" data-mom-jsrc="' + x[0] + '">' + x[1] + '</button>'; }).join('') +
        (jSrc === 'fcr' ? '<button type="button" class="chip-btn' + (jAll ? ' active' : '') + '" id="mom-jall">auch gefilterte</button>' : '') + '</div>' +
      '<div class="mom-stats">' +
        '<div><b>' + st.n + '</b><small>Trades</small></div>' +
        '<div><b>' + (st.hit == null ? '–' : Math.round(st.hit) + ' %') + '</b><small>im Plus</small></div>' +
        '<div><b class="' + (st.avg == null ? '' : st.avg >= 0 ? 'up' : 'dn') + '">' + money(st.avg) + '</b><small>Ø je Trade</small></div>' +
        '<div><b class="' + (st.sum >= 0 ? 'up' : 'dn') + '">' + (st.n ? pct(st.sum) : '–') + '</b><small>Summe</small></div></div>' +
      (jSrc === 'fcr' && (st.n || st.miss || st.exp) ? '<div class="mom-sub" style="margin:6px 0;">Ziel ' + st.win + ' · Stop ' + st.loss + ' · Schluss ' + st.close + ' · verpasst ' + st.miss + ' · nicht ausgeführt ' + st.exp + '</div>' : '') +
      (st.n > 1 ? '<div class="mom-sub" style="margin:6px 0;">Profit-Faktor ' + (st.pf == null ? '–' : F.number(st.pf, 2)) + (st.lo != null ? ' · 90-%-Spanne ' + F.number(st.lo, 2) + ' … ' + F.number(st.hi, 2) + ' %' : '') + '</div>' : '') +
      (st.n < 30 ? '<div style="font-size:.7rem;color:var(--tag-yellow);margin:6px 0;">Noch zu wenige Trades für eine Aussage (ab etwa 30) – der Strategie-Check liefert sofort mehr.</div>' : '') +
      (rows || '<div style="font-size:.78rem;color:var(--text-dim);padding:6px 0;">Noch nichts festgehalten.</div>') +
      (st.open ? '<div style="font-size:.68rem;color:var(--text-dim);margin-top:6px;">' + st.open + ' noch offen – das Ergebnis wird nach Börsenschluss nachgetragen.</div>' : '') +
      '<div class="mom-fee"><b>Spread und Gebühr je Kauf bzw. Verkauf</b><small>Neobroker ca. 0,05–0,1 %, Filialbank eher 0,25 % oder mehr.</small>' +
        '<div class="mom-chips">' + [0, 0.05, 0.1, 0.25].map(function (v) { return '<button type="button" class="chip-btn' + (Math.abs(fee() - v) < 0.001 ? ' active' : '') + '" data-mom-fee="' + v + '">' + String(v).replace('.', ',') + ' %</button>'; }).join('') + '</div></div>' +
    '</div>';
  }

  var FILTERS = [
    ['fMarket', 'Gesamtmarkt', 'Nur, wenn DAX bzw. S&P 500 heute im Plus ist.'],
    ['fVol', 'Volumen', 'Umsatz der ersten 5-Min.-Kerze mindestens 1,5-mal so hoch wie an den Vortagen („Aktie im Spiel“).'],
    ['fTrend', 'Mehrtagestrend', 'Trendkanal der letzten 20 Tage zeigt nach oben. Holt der Alarm-Worker morgens vor Börsenstart.'],
    ['fRS', 'Relative Stärke', 'Nur, wenn die Aktie heute stärker ist als ihr Index (DAX bzw. S&P 500).'],
    ['fEarn', 'Quartalszahlen', 'Warnung bzw. keine Meldung, wenn die Firma heute oder am nächsten Handelstag Zahlen vorlegt – dann drohen große Kurssprünge.']
  ];
  function filterRows(cfg) {
    var modes = [['off', 'Aus'], ['mark', 'Markieren'], ['filter', 'Filtern']];
    return '<div style="font-size:.78rem;font-weight:700;margin:14px 0 2px;">Signale prüfen</div>' +
      '<div style="font-size:.68rem;color:var(--text-dim);line-height:1.5;margin-bottom:4px;">Markieren = Meldung kommt mit Hinweis („gegen den Markt“). Filtern = keine Meldung. Welche Filter wirklich helfen, zeigt der Strategie-Check.</div>' +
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
    var why = function (w) { return String(w || '').split(',').map(function (x) { return x === 'fcr' ? 'Erste Kerze' : x === '5m' ? '5-Min.-Signal' : x === '1h' ? '1-Std.-Anstieg' : x; }).join(' + '); };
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
      '<div style="font-size:.72rem;color:var(--text-dim);margin-bottom:6px;line-height:1.45;">Jede Aktie mit Setup „Erste Kerze“ oder starkem Anstieg in einer Stunde bleibt hier bis Börsenschluss – mit Kurs bei der ersten Meldung und jetzt.</div>' +
      (rows || '<div style="font-size:.78rem;color:var(--text-dim);padding:8px 0;">Heute ist noch nichts aufgefallen.</div>') +
    '</div>';
  }
  var held = {};
  function hm(ts) { return new Date(ts * 1000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); }
  function setupRow(s) {
    var F = window.App.Format, cu = s.cur ? ' ' + s.cur : '', stt = ST[s.st] || ['', ''], live = s.st === 'set' || s.st === 'fill';
    var since = s.px && s.entry ? (s.px / s.entry - 1) * 100 : null;
    return '<div class="mom-row" data-mom-t="' + esc(s.t) + '" role="button" tabindex="0">' +
      '<div class="mom-l"><div class="mom-top"><span class="ticker-badge">' + esc(s.t) + '</span><span class="mom-name">' + esc(s.n || '') + '</span></div>' +
        '<div class="mom-sub">' + esc(hm(s.sb + 300)) + ' Uhr · <span class="mom-kind' + (live ? ' bo' : '') + '">' + esc(stt[0]) + '</span>' + (s.flt ? ' · gefiltert, ohne Meldung' : '') + '</div>' +
        '<div class="mom-sub">Limit <b>' + F.number(s.entry, 2) + cu + '</b> · Stop ' + F.number(s.stop, 2) + ' (−' + F.number(s.risk, 2) + ' %)' + (s.target ? ' · Ziel ' + F.number(s.target, 2) + ' (' + String(s.rr).replace('.', ',') + ':1)' : ' · bis Schluss') +
          (s.st === 'set' ? ' · gilt bis ' + esc(hm(s.validTo)) + ' Uhr' : '') + '</div>' +
        '<div class="mom-sub">Erste Kerze ' + F.number(s.L, 2) + ' – ' + F.number(s.H, 2) + (s.vwap ? ' · VWAP ' + F.number(s.vwap, 2) : '') + '</div>' + sigTags(s) +
        (live ? '<div class="mom-stop">' + (held[s.t] ? '<b>gekauft</b>' : '<button type="button" class="mom-buy" data-mom-buy="' + esc(s.t) + '">Gekauft</button>') + '</div>' : '') +
      '</div>' +
      '<div class="mom-r"><div class="mom-r15' + (since != null && since < 0 ? ' dn' : '') + '">' + (since == null ? '–' : pct(since)) + '<small>zum Limit</small></div><div class="mom-day">Tag ' + pct(s.day || 0) + '</div></div></div>';
  }

  function initRising() {
    var c = document.getElementById('app-view-content');
    if (!c) return;
    risingEl = c;
    clearInterval(risingTimer);
    renderRising(c);
    Promise.all([loadServer(), loadCheck()]).then(function () { renderRising(c); });
    risingTimer = setInterval(function () {
      if (!document.body.contains(c) || location.hash.indexOf('#/rising') !== 0) { clearInterval(risingTimer); return; }
      if (document.hidden) return;
      if (Date.now() - srv.loadedAt > 55000) loadServer().then(function () { renderRising(c); });
      else renderRising(c);
    }, 30000);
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
    var mk = marketsOpen(), cfg = localCfg(), F = window.App.Format;
    var sl = srv.data && srv.data.latest;
    var setups = (sl && sl.setups) || [], fc = (sl && sl.fcr) || null;
    var todayEu = mk.day, todayUs = mk.nyDay;
    // nur Setups vom aktuellen bzw. letzten Handelstag der jeweiligen Börse zeigen
    setups = setups.filter(function (s) { return s && s.entry; });
    var liveS = setups.filter(function (s) { return s.st === 'set' || s.st === 'fill'; }), doneS = setups.filter(function (s) { return !(s.st === 'set' || s.st === 'fill'); });
    var age = sl && sl.at ? Math.round((Date.now() - new Date(sl.at).getTime()) / 60000) : null;
    var sub = sl && sl.at ? 'Alarm-Worker · Stand ' + time(sl.at) + ' Uhr' + (age != null ? ' (vor ' + (age < 1 ? 'unter 1' : age) + ' Min.)' : '') + ' · ' + (sl.ok || 0) + ' Kurse' +
      (fc ? ' · ' + fc.watching + ' über der ersten Kerze im Blick' : '') : 'Noch keine Prüfung vom Alarm-Worker';
    var log = ((srv.data && srv.data.today) || []).filter(function (x) { return x.src === 'fcr' || x.kind === 'Erste Kerze'; });
    var hour = (sl && sl.hour) || [], hourDown = (sl && sl.hourDown) || [], hMin = (sl && sl.hourMin) || cfg.hourMin || 5;
    // Heute im Blick: vom Worker, aktueller Kurs aus seiner jüngsten Prüfung
    var seenAll = (srv.data && srv.data.seen) || {}, trW = (sl && sl.track) || {};
    var watch = Object.keys(seenAll).map(function (t) {
      var x = Object.assign({}, seenAll[t]), c2 = trW[t] || null;
      x.cur = c2; x.since = c2 && x.px ? (c2.px / x.px - 1) * 100 : null;
      return x;
    }).sort(function (a, b) { return (b.since == null ? -999 : b.since) - (a.since == null ? -999 : a.since); });
    held = {};
    positions().forEach(function (p) { held[p.t] = 1; });
    // Kaufvorschlag je Aktie: Setup (Limit + Stop) oder sonst aktueller Kurs mit −2 % Stop
    var sigByT = {};
    watch.concat(hour).forEach(function (x) {
      if (x.dir === 'down') return;
      var px = x.cur ? x.cur.px : x.px;
      if (px) sigByT[x.t] = { t: x.t, n: x.n, px: px, stop: px * 0.98, dir: 'up' };
    });
    setups.forEach(function (s) { sigByT[s.t] = { t: s.t, n: s.n, px: s.entry, stop: s.stop, dir: 'up', q: s.q, qMax: s.qMax, earn: s.earn, ageMin: s.ageMin, curPx: s.px }; });
    var winTxt = (cfg.win || 90) + ' Min.', rrTxt = cfg.rr ? String(cfg.rr).replace('.', ',') + ':1' : 'bis Schluss';
    var closedTxt = !mk.eu && !mk.us ? 'Börsen zu. Setups entstehen nach dem Start: Xetra ab 9:05, USA ab 15:35 Uhr, jeweils bis ' + winTxt + ' danach.' : '';

    var html = '<div class="view-container">' +
      '<div class="page-head"><div><h2 style="font-size:1.25rem;font-weight:700;margin-bottom:4px;">Erste Kerze</h2>' +
      '<div style="font-size:.78rem;color:var(--text-dim);line-height:1.45;">Ausbruch über das Hoch der ersten 5-Min.-Kerze mit Lücke: Kauf-Limit am oberen Rand der Lücke, Stop darunter, Ziel ' + rrTxt + '. Prüft der Alarm-Worker alle 5 Min., auch bei geschlossener App.</div></div></div>' +

      '<div class="card" id="rising-card"><div class="card-header-dotted"><span class="card-title">Setups heute</span><span class="sector-label">' + liveS.length + '</span></div>' +
        '<div style="font-size:.72rem;color:var(--text-dim);margin-bottom:6px;">' + esc(sub) + '</div>' +
        (liveS.length ? liveS.map(setupRow).join('') :
          '<div class="state-box" style="padding:14px 6px;"><p style="font-size:.8rem;">' + esc(closedTxt || (sl ? 'Gerade kein offenes Setup.' : 'Noch keine Prüfung – Push unten einschalten oder „Worker jetzt prüfen lassen“.')) + '</p></div>') +
        (doneS.length ? '<div class="mom-lbl" style="margin-top:12px;">Erledigt oder verpasst</div>' + doneS.map(setupRow).join('') : '') +
        (sl && sl.errors && sl.errors.length ? '<div style="font-size:.68rem;color:var(--bearish);margin-top:6px;">Worker-Hinweis: ' + esc(sl.errors[0]) + '</div>' : '') +
        '<div class="mom-actions"><button type="button" class="chip-btn active" id="rising-run">⟳ Worker jetzt prüfen lassen</button></div>' +
      '</div>' +

      checkHtml() +
      hourHtml(hour, hourDown, hMin, sl) +
      watchHtml(watch) +
      positionsHtml(sigByT) +
      tradesHtml() +
      bilanzHtml() +
      riskHtml() +

      '<div class="card" id="rising-set"><div class="card-header-dotted"><span class="card-title">Einstellungen</span></div>' +
        '<div style="font-size:.78rem;font-weight:700;margin:4px 0 2px;">Zeitfenster nach Börsenstart</div>' +
        '<div style="font-size:.68rem;color:var(--text-dim);line-height:1.5;margin-bottom:4px;">Bis wann ein Setup entstehen darf. Das Limit gilt danach noch 60 Min.</div>' +
        '<div class="mom-chips">' + [30, 60, 90, 120].map(function (v) { return '<button type="button" class="chip-btn' + ((cfg.win || 90) === v ? ' active' : '') + '" data-mom-win="' + v + '">' + v + ' Min.</button>'; }).join('') + '</div>' +
        '<div style="font-size:.78rem;font-weight:700;margin:14px 0 2px;">Ziel</div>' +
        '<div style="font-size:.68rem;color:var(--text-dim);line-height:1.5;margin-bottom:4px;">Vielfaches des Risikos (Einstieg bis Stop). „Bis Schluss“ = kein Ziel, Verkauf zum Börsenschluss.</div>' +
        '<div class="mom-chips">' + [[3, '3:1'], [2, '2:1'], [1.5, '1,5:1'], [0, 'bis Schluss']].map(function (v) { return '<button type="button" class="chip-btn' + (Number(cfg.rr) === v[0] ? ' active' : '') + '" data-mom-rr="' + v[0] + '">' + v[1] + '</button>'; }).join('') + '</div>' +
        filterRows(cfg) +
        '<div style="font-size:.78rem;font-weight:700;margin:14px 0 6px;">Starke Bewegung in 1 Stunde</div>' +
        '<div class="mom-chips">' + [3, 5, 7, 10].map(function (r) {
          return '<button type="button" class="chip-btn' + ((cfg.hourMin || 5) === r ? ' active' : '') + '" data-mom-hour="' + r + '">' + r + ' %</button>';
        }).join('') + '</div>' +
        '<div class="mom-set" style="margin-top:6px;"><div><b>Stunden-Anstieg melden</b><small>Einmal je Aktie und Tag (🚀).</small></div>' +
          '<button type="button" class="ui-switch' + (cfg.hourPush !== false ? ' on' : '') + '" id="mom-hpush" role="switch" aria-checked="' + (cfg.hourPush !== false) + '" aria-label="Stunden-Anstieg melden an/aus"></button></div>' +
        '<div class="mom-set"><div><b>Stunden-Rückgang melden</b><small>Auch 🔻, wenn eine Aktie in einer Stunde stark fällt.</small></div>' +
          '<button type="button" class="ui-switch' + (cfg.notifyDown ? ' on' : '') + '" id="mom-down" role="switch" aria-checked="' + !!cfg.notifyDown + '" aria-label="Stunden-Rückgang melden an/aus"></button></div>' +
        '<div class="mom-set"><div><b>US-Aktien vorbörslich</b><small>Stunden-Bewegung schon ab 10:15 Uhr (4:15 New York). Die Erste-Kerze-Regel gilt erst ab Börsenstart.</small></div>' +
          '<button type="button" class="ui-switch' + (cfg.usPre !== false ? ' on' : '') + '" id="mom-pre" role="switch" aria-checked="' + (cfg.usPre !== false) + '" aria-label="US vorbörslich an/aus"></button></div>' +
        '<div style="font-size:.78rem;font-weight:700;margin:14px 0 2px;">Kerzenmuster melden</div>' +
        '<div style="font-size:.68rem;color:var(--text-dim);line-height:1.5;">Für deine Watchlist, gekaufte Positionen und heute aufgefallene Aktien. Nur bullische ▲ und bärische ▼ Muster.</div>' +
        '<div class="mom-set"><div><b>5-Min.-Kerzen</b><small>Während der Handelszeit, reihum bis zu 8 Aktien je Lauf.</small></div>' +
          '<button type="button" class="ui-switch' + (cfg.patIntra !== false ? ' on' : '') + '" id="mom-pati" role="switch" aria-checked="' + (cfg.patIntra !== false) + '" aria-label="5-Min.-Kerzenmuster an/aus"></button></div>' +
        '<div class="mom-set"><div><b>Tageskerze nach Börsenschluss</b><small>Xetra ab 17:40, USA ab 22:05 Uhr.</small></div>' +
          '<button type="button" class="ui-switch' + (cfg.patDaily !== false ? ' on' : '') + '" id="mom-patd" role="switch" aria-checked="' + (cfg.patDaily !== false) + '" aria-label="Tageskerzen-Muster an/aus"></button></div>' +
        pushHtml() +
      '</div>' +

      '<div class="card" id="rising-today"><div class="card-header-dotted"><span class="card-title">Heute gemeldet</span><span class="sector-label">' + log.length + '</span></div>' +
        (log.length ? log.map(setupRow).join('') : '<div style="font-size:.78rem;color:var(--text-dim);padding:8px 0;">Heute noch keine Meldungen.</div>') +
      '</div>' +

      '<div style="font-size:.66rem;color:var(--text-dim);line-height:1.5;margin:4px 2px 0;">So wird erkannt: Hoch der ersten 5-Min.-Kerze (Xetra 9:00–9:05, USA 15:30–15:35 Uhr). Eine grüne Kerze schließt darüber, und das Tief der nächsten Kerze liegt über dem Hoch der Kerze vor dem Ausbruch – das ist die Lücke (FVG). Kauf-Limit am oberen Rand der Lücke, Stop knapp unter ihr (mind. 0,2 %), Ziel = Einstieg + ' + rrTxt.replace(':1', ' × Risiko') + '. Läuft der Kurs vorher bis zum Ziel, ist das Setup verpasst; das Limit gilt 60 Min. Kurse von Yahoo, Europa teils bis 15 Min. verzögert – prüfe vor dem Kauf den Kurs bei deinem Broker. Keine Anlageberatung.</div>' +
    '</div>';
    c.innerHTML = html;

    var UI = window.App.UI;
    if (UI.foldCards) UI.foldCards(c, [
      { id: 'mk-rising', title: 'Setups heute', defaultOpen: true, desc: 'Ausbruch über die erste Kerze mit Lücke',
        summary: function () { return liveS.length ? liveS.length + ' offen: ' + liveS.slice(0, 4).map(function (s) { return s.t + ' ' + (ST[s.st] || [''])[0]; }).join(', ') : (doneS.length ? doneS.length + ' erledigt · gerade keins offen' : 'Gerade kein Setup'); } },
      { id: 'mk-rising-check', title: 'Strategie-Check', defaultOpen: true, desc: 'Rückblick-Test mit echten Kursen',
        summary: function () { var d = chk.d; return d && d.base ? 'Ø ' + pct2(d.base.all.avg) + ' je Trade nach Kosten · ' + Math.round(d.base.all.hit) + ' % im Plus · ' + d.base.all.n + ' Trades' : 'Noch kein Ergebnis'; } },
      { id: 'mk-rising-hour', title: 'In der letzten Stunde', defaultOpen: true, desc: 'Starke Bewegung in 60 Minuten',
        summary: function () { return hour.length ? hour.length + ' ≥ +' + hMin + ' %: ' + hour.slice(0, 4).map(function (x) { return x.t + ' ' + pct(x.r60); }).join(', ') : 'Keine Aktie ≥ +' + hMin + ' % in 1 Std.'; } },
      { id: 'mk-rising-watch', title: 'Heute im Blick', defaultOpen: true, desc: 'Alles, was heute auffiel – mit aktuellem Stand',
        summary: function () { return watch.length ? watch.length + (watch.length === 1 ? ' Aktie' : ' Aktien') + ' · ' + watch.slice(0, 3).map(function (x) { return x.t + (x.since != null ? ' ' + pct(x.since) : ''); }).join(', ') : 'Heute noch nichts aufgefallen'; } },
      { id: 'mk-rising-pos', title: 'Meine Positionen heute', defaultOpen: true, desc: 'Gekaufte Aktien mit Stop',
        summary: function () { var l = positions().filter(function (p) { return !p.sold; }); return l.length ? l.length + ' offen: ' + l.map(function (p) { return p.t + (p.stopHit ? ' 🛑' : ''); }).join(', ') : 'Keine offene Position'; } },
      { id: 'mk-rising-trades', title: 'Meine Trades', desc: 'Echte Käufe und Verkäufe mit Kennzahlen',
        summary: function () { var l = trades().filter(function (t) { return t.qty; }), st2 = tradeStats(l); return st2.n ? st2.n + ' Trades · ' + eur(st2.sum) + ' · ' + Math.round(st2.hit) + ' % im Plus' : 'Noch keine Trades'; } },
      { id: 'mk-rising-bilanz', title: 'Signal-Bilanz', desc: 'Jedes Setup mit echten Kerzen nachgerechnet',
        summary: function () { var st = journalStats(); return st.n ? st.n + ' Trades · ' + Math.round(st.hit) + ' % im Plus · Ø ' + pct(st.avg) + ' netto' : 'Noch keine abgeschlossenen Setups'; },
        onOpen: function () { settleJournal().then(function (ch) { if (ch) refreshPage(); }); } },
      { id: 'mk-rising-risk', title: 'Risiko & Depot', desc: 'Positionsgröße, Tageslimits, Gebühren',
        summary: function () { var r = risk(); return F.number(r.depot, 0) + ' € · ' + String(r.riskPct).replace('.', ',') + ' % Risiko je Trade · max. ' + (r.maxTrades || '∞') + ' Käufe/Tag'; } },
      { id: 'mk-rising-set', title: 'Einstellungen', desc: 'Zeitfenster, Ziel, Filter, Push',
        summary: function () { return (srv.sub ? 'Push an · ' : 'Push aus · ') + 'Fenster ' + winTxt + ' · Ziel ' + rrTxt + (cfg.minQ ? ' · ab ★' + cfg.minQ : ''); } },
      { id: 'mk-rising-today', title: 'Heute gemeldet', desc: 'Alle Meldungen von heute',
        summary: function () { return log.length ? log.length + (log.length === 1 ? ' Meldung' : ' Meldungen') + ' · zuletzt ' + log[0].t + ' um ' + time(log[0].at) + ' Uhr' : 'Heute noch keine Meldungen'; } }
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
        var cur = (sigByT[t] && (sigByT[t].curPx || sigByT[t].px)) || null;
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
      b.onclick = function () { try { localStorage.setItem(FEE_KEY, b.getAttribute('data-mom-fee')); } catch (e) {} renderRising(c); };
    });
    var ja = c.querySelector('#mom-jall');
    if (ja) ja.onclick = function () { jAll = !jAll; renderRising(c); };
    c.querySelectorAll('[data-mom-win]').forEach(function (b) {
      b.onclick = function () { var lc = localCfg(); lc.win = Number(b.getAttribute('data-mom-win')); saveCfg(lc); pushCfg(); renderRising(c); };
    });
    c.querySelectorAll('[data-mom-rr]').forEach(function (b) {
      b.onclick = function () { var lc = localCfg(); lc.rr = Number(b.getAttribute('data-mom-rr')); saveCfg(lc); pushCfg(); renderRising(c); };
    });
    c.querySelectorAll('[data-mom-t]').forEach(function (el) {
      el.onclick = function () { UI.openStock(el.getAttribute('data-mom-t'), 'chart'); };
      el.onkeydown = function (e) { if (e.key === 'Enter') el.onclick(); };
    });
    var dn = c.querySelector('#mom-down');
    if (dn) dn.onclick = function () {
      var lc = localCfg(); lc.notifyDown = !lc.notifyDown; saveCfg(lc); pushCfg();
      UI.toast(lc.notifyDown ? 'Starke Rückgänge werden gemeldet' : 'Starke Rückgänge nur anzeigen');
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
    c.querySelectorAll('[data-mom-minq]').forEach(function (b) {
      b.onclick = function () { var lc = localCfg(); lc.minQ = Number(b.getAttribute('data-mom-minq')); saveCfg(lc); pushCfg(); renderRising(c); };
    });
    var pre = c.querySelector('#mom-pre');
    if (pre) pre.onclick = function () {
      var lc = localCfg(); lc.usPre = lc.usPre === false; saveCfg(lc); pushCfg();
      UI.toast(lc.usPre ? 'US-Aktien auch vorbörslich' : 'US-Aktien erst ab Börsenstart');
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
        UI.toast(r.error ? r.error : (r.ok || 0) + ' Kurse geprüft · ' + ((r.setups || []).filter(function (x) { return x.st === 'set' || x.st === 'fill'; }).length) + ' offene Setups');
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
      r.disabled = true; r.textContent = 'Worker prüft…';
      api('/run', {}).then(function (x) {
        UI.toast(x.error ? x.error : (x.ok || 0) + ' Kurse geprüft');
        return loadServer();
      }).catch(err).then(function () { renderRising(c); });
    };
  }

  return { initRising: initRising, initView: initRising, startAuto: startAuto, _fcrState: fcrState };
})();
