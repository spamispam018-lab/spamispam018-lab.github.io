/**
 * js/alerts.js
 * Preisalarme: Zielkurs über/unter aktuellem Kurs, gespeichert in localStorage.
 * Beim App-Start (checkAndNotify) werden ausgelöste Alarme erkannt und als
 * Banner eingeblendet. Verwaltung über Watchlist-Reiter "Alarme".
 *
 * Solange die App offen ist, werden die Kurse aller aktiven Alarme alle 5 Minuten
 * live über den Cloudflare-Proxy geholt (App.Live.refreshTicker) und geprüft.
 * Ist die App im Hintergrund, wird beim Zurückkehren sofort nachgeholt.
 */
window.App = window.App || {};

window.App.Alerts = (function () {
  'use strict';

  var STORAGE_KEY = 'app_alerts_v1';
  var POLL_KEY = 'app_alerts_last_poll';
  var POLL_MS = 5 * 60 * 1000;
  var pollTimer = null;
  var polling = false;
  var viewHost = null;      // offene Alarm-Ansicht, wird nach jedem Abruf neu gezeichnet

  function getAlerts() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }

  function saveAlerts(list) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); } catch (e) {}
    syncSoon();
  }

  /* ---------- Alarm-Worker (Cloudflare): prüft die Alarme alle 5 Min. auch bei geschlossener App und schickt Push ---------- */
  var WORKER_DEFAULT = 'https://aktien-alarme.spamispam018.workers.dev';
  var SYNC_KEY = 'app_alerts_synced_v1';
  var syncTimer = null;
  function workerUrl() { try { return (localStorage.getItem('alarm_worker_url_v1') || WORKER_DEFAULT).replace(/\/+$/, ''); } catch (e) { return WORKER_DEFAULT; } }
  function workerApi(path, body) {
    var key = '';
    try { key = localStorage.getItem('app_gh_key') || ''; } catch (e) {}
    return fetch(workerUrl() + path, {
      method: body ? 'POST' : 'GET', cache: 'no-store',
      headers: Object.assign({ 'X-App-Key': key }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  }
  /** Aktive Alarme an den Worker schicken (kurz gesammelt, damit mehrere Änderungen ein Aufruf sind) */
  function syncSoon() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncToWorker, 800);
  }
  function syncToWorker() {
    var list = getAlerts().filter(function (a) { return !a.triggeredAt; })
      .map(function (a) { return { id: a.id, t: a.ticker, target: a.target, dir: a.direction }; });
    var sig = JSON.stringify(list);
    try { if (localStorage.getItem(SYNC_KEY) === sig) return Promise.resolve(); } catch (e) {}
    return workerApi('/alerts', { list: list })
      .then(function () { try { localStorage.setItem(SYNC_KEY, sig); } catch (e) {} })
      .catch(function () {});           // Worker nicht eingerichtet: Alarme laufen weiter in der App
  }
  /** Vom Worker ausgelöste Alarme übernehmen (Push kam schon – hier nur Banner, keine zweite Systemmeldung) */
  function pullFired() {
    if (!getAlerts().some(function (a) { return !a.triggeredAt; })) return Promise.resolve([]);
    return workerApi('/latest').then(function (d) {
      var fired = (d && d.alertsFired) || {}, all = getAlerts(), got = [];
      all.forEach(function (a) {
        var f = fired[a.id];
        if (!a.triggeredAt && f) { a.triggeredAt = f.at; a.triggerPrice = f.px; a.byWorker = true; got.push(a); }
      });
      if (got.length) {
        saveAlerts(all);
        got.forEach(showBanner);
        if (viewHost && document.body.contains(viewHost)) initView(viewHost, true);
      }
      return got;
    }).catch(function () { return []; });
  }

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /** Prüft, ob ein Alarm mit dem gegebenen Kurs ausgelöst ist. */
  function isTriggered(alert, price) {
    if (price === null || price === undefined || isNaN(Number(price))) return false;
    return alert.direction === 'above' ? price >= alert.target : price <= alert.target;
  }

  function activeTickers() {
    var seen = {};
    return getAlerts().filter(function (a) { return !a.triggeredAt; })
      .map(function (a) { return a.ticker; })
      .filter(function (t) { if (seen[t]) return false; seen[t] = true; return true; });
  }

  function lastPoll() {
    try { return parseInt(localStorage.getItem(POLL_KEY), 10) || 0; } catch (e) { return 0; }
  }

  /** Markiert ausgelöste Alarme anhand einer Kurs-Map und meldet neue. */
  function evaluate(map) {
    var all = getAlerts();
    var newly = [];
    all.forEach(function (a) {
      if (!a.triggeredAt && isTriggered(a, map[a.ticker])) {
        a.triggeredAt = new Date().toISOString();
        a.triggerPrice = map[a.ticker];
        newly.push(a);
      }
    });
    if (newly.length) saveAlerts(all);
    newly.forEach(function (a) { showBanner(a); systemNotify(a); });
    return newly;
  }

  /**
   * Holt für alle aktiven Alarm-Ticker den Live-Kurs und prüft die Alarme.
   * Fällt ein Live-Abruf aus, wird der letzte bekannte Kurs (Universum/Datei) genommen.
   * Gibt die Liste der NEU ausgelösten Alarme zurück.
   */
  function checkAndNotify() {
    var tickers = activeTickers();
    if (!tickers.length || polling) { schedule(); return Promise.resolve([]); }
    polling = true;
    var Live = window.App.Live;
    var map = {};

    return Promise.all(tickers.map(function (t) {
      if (!Live || !Live.refreshTicker) return Promise.resolve();
      return Live.refreshTicker(t)
        .then(function (e) { if (e && e.price > 0) map[t] = e.price; })
        .catch(function () {});
    })).then(function () {
      var missing = tickers.filter(function (t) { return !(map[t] > 0); });
      if (!missing.length) return;
      return window.App.Data.getUniverse().then(function (universe) {
        var u = {};
        universe.forEach(function (x) { u[x.ticker] = x.price; });
        return Promise.all(missing.map(function (t) {
          if (u[t] > 0) { map[t] = u[t]; return; }
          return window.App.Data.getStock(t)
            .then(function (st) { map[t] = st.quote && st.quote.price; })
            .catch(function () {});
        }));
      }).catch(function () {});
    }).then(function () {
      try { localStorage.setItem(POLL_KEY, String(Date.now())); } catch (e) {}
      var newly = evaluate(map);
      if (viewHost && document.body.contains(viewHost)) initView(viewHost, true);
      return newly;
    }).catch(function () { return []; }).then(function (res) {
      polling = false;
      schedule();
      return res;
    });
  }

  /** Nächsten Abruf planen (nur solange aktive Alarme existieren). */
  function schedule() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    if (!activeTickers().length) return;
    var wait = Math.max(5000, POLL_MS - (Date.now() - lastPoll()));
    pollTimer = setTimeout(function () {
      pollTimer = null;
      if (document.visibilityState === 'hidden') return;   // beim Zurückkehren nachholen
      checkAndNotify();
    }, wait);
  }

  function startPolling() {
    if (startPolling.done) return;
    startPolling.done = true;
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible') return;
      pullFired();
      if (Date.now() - lastPoll() >= POLL_MS) checkAndNotify();
      else schedule();
    });
    pullFired().then(syncToWorker);
    if (Date.now() - lastPoll() >= POLL_MS) checkAndNotify();
    else schedule();
  }

  /** Systembenachrichtigung (wenn erlaubt) – erscheint auch, wenn die App gerade nicht im Vordergrund ist. */
  function systemNotify(alert) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    var F = window.App.Format;
    var title = '🔔 ' + alert.ticker + ' ' + (alert.direction === 'above' ? 'über ' : 'unter ') + F.currency(alert.target);
    var opts = {
      body: 'Aktueller Kurs: ' + F.currency(alert.triggerPrice),
      tag: 'alert-' + alert.id,
      data: { url: './#/stock/' + alert.ticker + '/overview' }
    };
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.controller) {
        navigator.serviceWorker.ready.then(function (reg) { reg.showNotification(title, opts); });
      } else {
        new Notification(title, opts);
      }
    } catch (e) {}
  }

  /** Zeigt ein festes Banner oben für einen ausgelösten Alarm. */
  function showBanner(alert) {
    var F = window.App.Format;
    var div = document.createElement('div');
    div.style.cssText = 'position: fixed; top: 10px; left: 10px; right: 10px; z-index: 9999;' +
      'background: #1e293b; border: 1px solid var(--accent-purple-light, #818cf8); border-radius: 10px;' +
      'padding: 12px 14px; display: flex; justify-content: space-between; align-items: center; gap: 10px;' +
      'box-shadow: 0 8px 24px rgba(0,0,0,0.5); font-size: 0.82rem;';
    div.innerHTML = '<div>🔔 <strong>' + esc(alert.ticker) + '</strong> hat ' +
      (alert.direction === 'above' ? 'über' : 'unter') + ' ' + F.currency(alert.target) +
      ' gehandelt (jetzt ' + F.currency(alert.triggerPrice) + ')</div>' +
      '<button style="background: none; border: none; color: #fff; font-size: 1.1rem; cursor: pointer;">&#10005;</button>';
    div.querySelector('button').onclick = function (e) { e.stopPropagation(); div.remove(); };
    div.onclick = function () {
      div.remove();
      window.App.Router.navigate('/stock/' + alert.ticker + '/overview');
    };
    document.body.appendChild(div);
    setTimeout(function () { if (div.parentNode) div.remove(); }, 15000);
  }

  function initView(host, silent) {
    var container = host || document.getElementById('app-view-content');
    if (!container) return;
    viewHost = container;
    var F = window.App.Format;

    if (!silent) container.innerHTML = '<div class="state-box"><div style="font-size: 0.85rem;">Alarme werden geladen…</div></div>';

    window.App.Data.getUniverse().then(function (universe) {
      if (viewHost !== container || !document.body.contains(container)) return;
      var map = {};
      universe.forEach(function (u) { map[u.ticker] = u; });
      var Live = window.App.Live;

      var alerts = getAlerts().slice().sort(function (a, b) {
        return (a.triggeredAt ? 1 : 0) - (b.triggeredAt ? 1 : 0);
      });

      var active = alerts.filter(function (a) { return !a.triggeredAt; });
      var done = alerts.filter(function (a) { return a.triggeredAt; });

      var html = '' +
        '<div class="card" style="padding: 14px 16px; margin-bottom: 14px;">' +
          '<div class="card-header-dotted"><span class="card-title">Neuer Preisalarm</span></div>' +
          '<div style="display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px;">' +
            '<div style="min-width: 0; position: relative;"><label style="display: block; font-size: 0.7rem; color: var(--text-dim); margin-bottom: 4px;">Ticker</label>' +
              '<input id="al-in-ticker" class="search-input" style="width: 100%; box-sizing: border-box; height: 40px; padding: 0 12px; background-image: none; text-align: left; text-transform: uppercase;" placeholder="TSLA" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false">' +
              '<div id="al-suggest" style="display: none; position: absolute; top: 100%; left: 0; width: calc(200% + 10px); margin-top: 4px; z-index: 30; max-height: 252px; overflow-y: auto; background: var(--bg-card); color: var(--text-main); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 8px 24px rgba(0,0,0,0.25);"></div></div>' +
            '<div style="min-width: 0;"><label style="display: block; font-size: 0.7rem; color: var(--text-dim); margin-bottom: 4px;">Zielkurs (€)</label>' +
              '<input id="al-in-target" class="search-input" style="width: 100%; box-sizing: border-box; height: 40px; padding: 0 12px; background-image: none; text-align: left;" type="number" inputmode="decimal" min="0" step="any" placeholder="200"></div>' +
            '<div style="min-width: 0;"><label style="display: block; font-size: 0.7rem; color: var(--text-dim); margin-bottom: 4px;">Richtung</label>' +
              '<select id="al-in-dir" class="search-input" style="width: 100%; box-sizing: border-box; height: 40px; padding: 0 10px; text-align: left;">' +
                '<option value="above">Steigt über ⬆</option>' +
                '<option value="below">Fällt unter ⬇</option>' +
              '</select></div>' +
            '<div style="min-width: 0; display: flex; align-items: flex-end;">' +
              '<button class="chip-btn active" id="al-add-btn" style="width: 100%; height: 40px; justify-content: center; white-space: nowrap;">+ Alarm</button></div>' +
          '</div>' +
          '<div style="font-size: 0.68rem; color: var(--text-dim); margin-top: 8px;">' +
            'Solange die App offen ist, werden die Kurse alle 5 Minuten live geprüft.</div>' +
        '</div>';

      var lp = lastPoll();
      var nextIn = lp ? Math.max(0, Math.ceil((POLL_MS - (Date.now() - lp)) / 60000)) : 0;
      var canAsk = ('Notification' in window) && Notification.permission === 'default';
      var denied = ('Notification' in window) && Notification.permission === 'denied';
      if (active.length) {
        html += '<div class="card" style="padding: 10px 14px; margin-bottom: 14px; display: flex; align-items: center; justify-content: space-between; gap: 10px;">' +
          '<div style="font-size: 0.74rem; color: var(--text-muted); line-height: 1.4; min-width: 0;">' +
            (polling ? 'Kurse werden abgerufen…' :
              (lp ? 'Geprüft um ' + new Date(lp).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) +
                ' · nächste Prüfung in ' + (nextIn <= 1 ? '≈1 Min.' : nextIn + ' Min.') : 'Noch nicht live geprüft')) +
            (denied ? '<br>Benachrichtigungen sind im Browser blockiert.' : '') +
            '<br>Bei geschlossener App: Push über den Alarm-Worker (Markt › Letzte 5 Min. › Einstellungen).' +
          '</div>' +
          '<div style="display: flex; gap: 6px; flex-shrink: 0;">' +
            (canAsk ? '<button class="chip-btn" id="al-notify-btn" style="height: 34px; white-space: nowrap;">🔔 Erlauben</button>' : '') +
            '<button class="chip-btn" id="al-poll-btn" aria-label="Jetzt prüfen" style="height: 34px; white-space: nowrap;"' + (polling ? ' disabled' : '') + '>↻ Jetzt</button>' +
          '</div></div>';
      }

      html += '<div style="font-size: 0.78rem; color: var(--text-dim); margin-bottom: 8px;">Aktive Alarme (' + active.length + ')</div>';
      if (!active.length) {
        html += '<div class="state-box" style="margin-bottom: 14px;"><div style="font-size: 0.8rem;">Keine aktiven Alarme. Lass dich benachrichtigen, wenn eine Aktie deinen Zielkurs erreicht.</div>' +
          '<div class="empty-actions">' + '<button type="button" class="chip-btn active empty-btn" data-empty-focus="al-in-ticker">🔔 Ersten Alarm anlegen</button>' + '</div></div>';
      }
      active.forEach(function (a) {
        var u = map[a.ticker] || {};
        var le = Live && Live.getEntry ? Live.getEntry(a.ticker) : null;
        var px = (le && le.price > 0) ? le.price : u.price;
        var dist = (px !== undefined && px !== null) ? ((a.target / px) - 1) * 100 : null;
        html += '' +
          '<div class="card" style="padding: 10px 14px; margin-bottom: 8px;">' +
            '<div style="display: flex; justify-content: space-between; align-items: center; gap: 10px;">' +
              '<div style="cursor: pointer; min-width: 0; flex: 1;" class="al-goto" data-ticker="' + esc(a.ticker) + '"><strong>' + esc(a.ticker) + '</strong> ' +
                '<span style="font-size: 0.72rem; color: var(--text-dim);">' + esc(u.name || '') + '</span>' +
                '<div style="font-size: 0.72rem; color: var(--text-dim);">' +
                  (a.direction === 'above' ? '⬆ über' : '⬇ unter') + ' ' + F.currency(a.target) +
                  (px !== undefined && px !== null ? ' · aktuell ' + F.currency(px) : '') +
                  (dist !== null ? ' · <span style="color:' + (dist >= 0 ? 'var(--bullish, #34d399)' : 'var(--bearish, #f87171)') + ';">' + F.percent(dist, true, 1) + '</span>' : '') +
                '</div></div>' +
              '<button class="chip-btn al-del-btn" aria-label="Alarm löschen" style="flex-shrink: 0; width: 38px; height: 38px; padding: 0; display: inline-flex; align-items: center; justify-content: center; font-size: 1rem;" data-id="' + esc(a.id) + '">🗑</button>' +
            '</div>' +
          '</div>';
      });

      if (done.length) {
        html += '<div style="font-size: 0.78rem; color: var(--text-dim); margin: 14px 0 8px;">Ausgelöst (' + done.length + ')</div>';
        done.slice(-10).reverse().forEach(function (a) {
          html += '' +
            '<div class="card" style="padding: 10px 14px; margin-bottom: 8px; opacity: 0.65;">' +
              '<div style="display: flex; justify-content: space-between; align-items: center;">' +
                '<div>✅ <strong>' + esc(a.ticker) + '</strong> ' +
                  '<span style="font-size: 0.72rem;">' + (a.direction === 'above' ? 'über' : 'unter') + ' ' +
                  F.currency(a.target) + ' (Kurs: ' + F.currency(a.triggerPrice) + ')</span></div>' +
                '<div style="font-size: 0.68rem; color: var(--text-dim);">' + F.date(a.triggeredAt) + '</div>' +
              '</div>' +
            '</div>';
        });
      }

      container.innerHTML = html;

      var tIn = document.getElementById('al-in-ticker');
      var sug = document.getElementById('al-suggest');
      function hideSug() { sug.style.display = 'none'; sug.innerHTML = ''; }
      function renderSug() {
        var q = (tIn.value || '').trim().toUpperCase();
        // Nur zeigen, solange das Ticker-Feld den Fokus hat (Android-Tastaturen melden "input" teils erst nach dem Verlassen)
        if (!q || document.activeElement !== tIn) { hideSug(); return; }
        var hits = universe.filter(function (u) {
          return u.ticker.toUpperCase().indexOf(q) === 0 || String(u.name || '').toUpperCase().indexOf(q) !== -1;
        }).sort(function (x, y) {
          var xs = x.ticker.toUpperCase().indexOf(q) === 0 ? 0 : 1;
          var ys = y.ticker.toUpperCase().indexOf(q) === 0 ? 0 : 1;
          return xs - ys || x.ticker.localeCompare(y.ticker);
        }).slice(0, 6);
        if (!hits.length || (hits.length === 1 && hits[0].ticker.toUpperCase() === q)) { hideSug(); return; }
        sug.innerHTML = hits.map(function (u) {
          return '<div class="al-sug" data-t="' + esc(u.ticker) + '" style="padding: 10px 12px; border-bottom: 1px solid var(--border); cursor: pointer; display: flex; justify-content: space-between; gap: 10px; align-items: baseline;">' +
            '<strong style="flex-shrink: 0; color: var(--text-main);">' + esc(u.ticker) + '</strong>' +
            '<span style="font-size: 0.72rem; color: var(--text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">' + esc(u.name || '') + '</span></div>';
        }).join('');
        sug.style.display = 'block';
        sug.querySelectorAll('.al-sug').forEach(function (el) {
          // pointerdown statt click: kommt vor dem "blur" des Eingabefelds, Auswahl geht so nicht verloren
          el.onpointerdown = function (e) {
            e.preventDefault();
            tIn.value = el.getAttribute('data-t');
            hideSug();
            var tg = document.getElementById('al-in-target');
            if (tg) tg.focus();
          };
        });
      }
      tIn.addEventListener('input', renderSug);
      tIn.addEventListener('focus', renderSug);
      tIn.addEventListener('blur', function () { setTimeout(hideSug, 150); });
      tIn.addEventListener('keydown', function (e) { if (e.key === 'Enter') { hideSug(); var tg = document.getElementById('al-in-target'); if (tg) tg.focus(); } });
      // Tipp irgendwo anders hin schließt die Liste
      container.addEventListener('pointerdown', function (e) { if (!e.target.closest('#al-suggest') && e.target !== tIn) hideSug(); });

      document.getElementById('al-add-btn').onclick = function () {
        var t = (document.getElementById('al-in-ticker').value || '').trim().toUpperCase();
        var target = parseFloat(document.getElementById('al-in-target').value);
        var dir = document.getElementById('al-in-dir').value;
        if (!t || !(target > 0)) { alert('Bitte Ticker und Zielkurs ausfüllen.'); return; }
        var list = getAlerts();
        list.push({
          id: Date.now() + '_' + Math.random().toString(36).slice(2, 7),
          ticker: t, target: target, direction: dir,
          createdAt: new Date().toISOString(), triggeredAt: null
        });
        saveAlerts(list);
        initView(host);
        checkAndNotify();   // neuen Alarm sofort live prüfen
      };

      var pollBtn = document.getElementById('al-poll-btn');
      if (pollBtn) pollBtn.onclick = function () {
        pollBtn.disabled = true; pollBtn.textContent = '…';
        try { localStorage.removeItem(POLL_KEY); } catch (e) {}
        checkAndNotify();
      };
      var notBtn = document.getElementById('al-notify-btn');
      if (notBtn) notBtn.onclick = function () {
        Notification.requestPermission().then(function () { initView(host, true); });
      };

      container.querySelectorAll('.al-del-btn').forEach(function (btn) {
        btn.onclick = function () {
          var id = btn.getAttribute('data-id');
          window.App.UI.withUndo('Alarm gelöscht', function () {
            saveAlerts(getAlerts().filter(function (a) { return a.id !== id; }));
          }, function () { initView(host); });
        };
      });

      container.querySelectorAll('.al-goto').forEach(function (el) {
        el.onclick = function () {
          window.App.Router.navigate('/stock/' + el.getAttribute('data-ticker') + '/overview');
        };
      });
    });
  }

  return { initView: initView, checkAndNotify: checkAndNotify, startPolling: startPolling, getAlerts: getAlerts, syncToWorker: syncToWorker, pullFired: pullFired };
})();
