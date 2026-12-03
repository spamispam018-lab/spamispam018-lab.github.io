/**
 * js/ui.js
 * Gemeinsame Bedien-Bausteine für das neue Navigationskonzept:
 * - 4 Hauptbereiche (Markt, Entdecken, Watchlist, Depot) mit Umschalter-Leiste
 * - Merkt sich pro Bereich die zuletzt besuchte Unterseite
 * - Aktions-Sheet (⋯-Menüs), App-Menü (Theme, Experten-Modus, Installation)
 * - Experten-Modus, "Zuletzt angesehen", Formular-Vorbelegung nach Navigation
 */
window.App = window.App || {};

window.App.UI = (function () {
  'use strict';

  var EXPERT_KEY = 'app_expert_mode';
  var RECENT_KEY = 'app_recent_tickers';
  var LAST_ROUTE_KEY = 'app_last_group_routes';

  var GROUPS = {
    markt: {
      label: 'Markt',
      items: [
        { id: 'market', label: 'Übersicht', route: '/market' },
        { id: 'macro', label: 'Makro', route: '/macro' },
        { id: 'catalysts', label: 'Treiber', route: '/catalysts' },
        { id: 'momentum', label: 'Steigt jetzt', route: '/momentum' },
        { id: 'rising', label: 'Letzte 5 Min.', route: '/rising' }
      ]
    },
    entdecken: {
      label: 'Entdecken',
      items: [
        { id: 'screener', label: 'Filter', route: '/screener' },
        { id: 'top', label: 'Top', route: '/top' },
        { id: 'ai', label: 'KI', route: '/ai' },
        { id: 'strategies', label: 'Strategien', route: '/strategies' },
        { id: 'backtest', label: 'Backtest', route: '/backtest' },
        { id: 'compare', label: 'Vergleich', route: '/compare' }
      ]
    },
    watchlist: {
      label: 'Watchlist',
      items: [] // Watchlist hat eigene Tabs (Werte, Alarme, Termine)
    },
    depot: {
      label: 'Depot',
      items: [
        { id: 'portfolio', label: 'Bestände', route: '/portfolio' },
        { id: 'dividends', label: 'Dividenden', route: '/dividends' },
        { id: 'journal', label: 'Journal', route: '/journal' }
      ]
    }
  };

  var SECTION_GROUP = {
    market: 'markt', macro: 'markt', catalysts: 'markt', momentum: 'markt', rising: 'markt',
    screener: 'entdecken', top: 'entdecken', ai: 'entdecken', strategies: 'entdecken', backtest: 'entdecken', compare: 'entdecken',
    watchlist: 'watchlist',
    portfolio: 'depot', dividends: 'depot', journal: 'depot'
  };

  var activeGroup = 'entdecken';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function loadJson(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }

  function saveJson(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
  }

  // ---------- Bereiche & Umschalter ----------

  function groupFor(section) {
    return SECTION_GROUP[section] || null;
  }

  /** Wird vom Router bei jedem Seitenwechsel aufgerufen. */
  function onRoute(section, path) {
    var group = groupFor(section);
    if (group) {
      activeGroup = group;
      var last = loadJson(LAST_ROUTE_KEY, {});
      last[group] = path;
      saveJson(LAST_ROUTE_KEY, last);
    }
    renderSegbar(section, group);
    syncNav();
  }

  function renderSegbar(section, group) {
    var el = document.getElementById('app-segbar');
    if (!el) return;
    var g = group ? GROUPS[group] : null;
    if (!g || !g.items.length) {
      el.innerHTML = '';
      el.style.display = 'none';
      return;
    }
    var html = '<div class="segbar" role="tablist" aria-label="' + esc(g.label) + '">';
    g.items.forEach(function (it) {
      var on = it.id === section;
      html += '<a href="#' + it.route + '" role="tab" aria-selected="' + on + '" class="segbar-btn' + (on ? ' active' : '') + '">' + esc(it.label) + '</a>';
    });
    html += '</div>';
    el.innerHTML = html;
    el.style.display = '';
    var act = el.querySelector('.segbar-btn.active');
    if (act && act.scrollIntoView) { try { act.scrollIntoView({ inline: 'nearest', block: 'nearest' }); } catch (e) {} }
  }

  /** Bottom-Nav: aktiven Bereich markieren und Ziel = zuletzt besuchte Unterseite. */
  function syncNav() {
    var last = loadJson(LAST_ROUTE_KEY, {});
    document.querySelectorAll('.bottom-nav .nav-item').forEach(function (item) {
      var g = item.getAttribute('data-group');
      if (!g) return;
      item.classList.toggle('active', g === activeGroup);
      var first = GROUPS[g].items.length ? GROUPS[g].items[0].route : '/' + g;
      if (g === 'watchlist') first = '/watchlist';
      var target = last[g] || first;
      // Tippen auf den bereits aktiven Bereich führt zu dessen Startseite
      if (g === activeGroup && !isStockRoute()) target = first;
      item.setAttribute('href', '#' + target);
    });
  }

  function isStockRoute() {
    return (window.location.hash || '').indexOf('#/stock') === 0;
  }

  // ---------- Experten-Modus ----------

  function isExpert() {
    try { return localStorage.getItem(EXPERT_KEY) === '1'; } catch (e) { return false; }
  }

  function setExpert(on) {
    try { localStorage.setItem(EXPERT_KEY, on ? '1' : '0'); } catch (e) {}
    window.dispatchEvent(new CustomEvent('app:expertchange', { detail: { on: !!on } }));
  }

  // ---------- Zuletzt angesehen ----------

  function addRecent(ticker) {
    if (!ticker) return;
    var list = loadJson(RECENT_KEY, []);
    if (!Array.isArray(list)) list = [];
    list = [ticker].concat(list.filter(function (t) { return t !== ticker; })).slice(0, 6);
    saveJson(RECENT_KEY, list);
  }

  function getRecent() {
    var list = loadJson(RECENT_KEY, []);
    return Array.isArray(list) ? list : [];
  }

  // ---------- Sheets ----------

  var sheetEls = null;

  function ensureSheet() {
    if (sheetEls) return sheetEls;
    var backdrop = document.createElement('div');
    backdrop.className = 'sheet-backdrop';
    backdrop.id = 'ui-sheet-backdrop';
    var sheet = document.createElement('div');
    sheet.className = 'bottom-sheet';
    sheet.id = 'ui-sheet';
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    document.body.appendChild(backdrop);
    document.body.appendChild(sheet);
    backdrop.onclick = closeSheet;
    enableSwipeClose(sheet);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && sheet.classList.contains('open')) closeSheet();
    });
    window.addEventListener('hashchange', closeSheet);
    sheetEls = { backdrop: backdrop, sheet: sheet };
    return sheetEls;
  }

  var sheetOnClose = null;

  /** Öffnet ein Sheet. onClose läuft bei jedem Schließen (Button, Hintergrund, Esc). */
  function openSheetHtml(html, bind, onClose) {
    var s = ensureSheet();
    sheetOnClose = onClose || null;
    s.sheet.innerHTML = '<div class="sheet-handle"></div>' + html;
    if (bind) bind(s.sheet);
    s.sheet.scrollTop = 0;
    s.sheet.style.transform = '';
    s.backdrop.classList.add('open');
    s.sheet.classList.add('open');
    document.body.classList.add('sheet-open');
  }

  /**
   * Nach unten wischen schließt den Dialog: am Griff jederzeit, im Inhalt nur, wenn er ganz oben steht.
   * Sonst scrollt der Inhalt ganz normal.
   */
  function enableSwipeClose(sheet) {
    var startY = 0, dy = 0, active = false, fromHandle = false, startScroll = 0;
    sheet.addEventListener('touchstart', function (e) {
      if (!sheet.classList.contains('open') || e.touches.length !== 1) return;
      var t = e.target;
      // Schieberegler und Eingabefelder nicht stören
      if (t.closest && t.closest('input, textarea, select, .horizontal-scroll-row')) return;
      fromHandle = !!(t.classList && t.classList.contains('sheet-handle'));
      startY = e.touches[0].clientY;
      startScroll = sheet.scrollTop;
      dy = 0;
      active = fromHandle || startScroll <= 0;
    }, { passive: true });
    sheet.addEventListener('touchmove', function (e) {
      if (!active) return;
      dy = e.touches[0].clientY - startY;
      if (dy <= 0 || (!fromHandle && sheet.scrollTop > 0)) {
        if (dy < 0 && !fromHandle) active = false;   // nach oben = normal scrollen
        sheet.classList.remove('dragging');
        sheet.style.transform = '';
        return;
      }
      e.preventDefault();
      sheet.classList.add('dragging');
      sheet.style.transform = 'translateY(' + dy + 'px)';
    }, { passive: false });
    function end() {
      if (!active) return;
      active = false;
      sheet.classList.remove('dragging');
      if (dy > Math.min(120, sheet.offsetHeight * 0.25)) {
        sheet.style.transform = '';
        closeSheet();
      } else {
        sheet.style.transform = '';
      }
      dy = 0;
    }
    sheet.addEventListener('touchend', end);
    sheet.addEventListener('touchcancel', end);
    sheet.addEventListener('click', function (e) {
      if (e.target.classList && e.target.classList.contains('sheet-handle')) closeSheet();
    });
  }

  function closeSheet() {
    if (!sheetEls) return;
    var wasOpen = sheetEls.sheet.classList.contains('open');
    sheetEls.backdrop.classList.remove('open');
    sheetEls.sheet.classList.remove('open');
    sheetEls.sheet.style.transform = '';
    document.body.classList.remove('sheet-open');
    var cb = sheetOnClose;
    sheetOnClose = null;
    if (wasOpen && cb) { try { cb(); } catch (e) { console.error(e); } }
  }

  /**
   * Aktions-Sheet. items: [{ label, desc?, onClick, danger? }]
   */
  function actionSheet(title, items) {
    var html = '<div class="sheet-header"><h3 style="font-size:1.05rem;font-weight:700;">' + esc(title) + '</h3></div>' +
      '<div class="ui-action-list">';
    items.forEach(function (it, i) {
      html += '<button class="ui-action-item" data-ui-act="' + i + '">' +
        '<span class="ui-action-label">' + esc(it.label) + '</span>' +
        (it.desc ? '<span class="ui-action-desc">' + esc(it.desc) + '</span>' : '') +
      '</button>';
    });
    html += '</div>';
    openSheetHtml(html, function (root) {
      root.querySelectorAll('[data-ui-act]').forEach(function (btn) {
        btn.onclick = function () {
          var it = items[parseInt(btn.getAttribute('data-ui-act'), 10)];
          closeSheet();
          if (it && it.onClick) setTimeout(it.onClick, 30);
        };
      });
    });
  }

  /** Ticker der gerade geöffneten Detailansicht oder '' */
  function stockTicker() {
    var m = /^#\/stock\/([^/]+)/.exec(window.location.hash || '');
    return m ? decodeURIComponent(m[1]).toUpperCase() : '';
  }

  /**
   * Aktie direkt an der richtigen Stelle öffnen: tab = Bereich/Karte (z. B. 'strategy'),
   * focus = id einer einklappbaren Karte (z. B. 'ov.reddit', 'catalysts'), die aufgeklappt und angesprungen wird.
   */
  function openStock(ticker, tab, focus) {
    try { if (focus) sessionStorage.setItem('fold_focus', focus); } catch (e) {}
    if (window.App.Data && window.App.Data.setLastTicker) window.App.Data.setLastTicker(ticker);
    window.App.Router.navigate('/stock/' + ticker + '/' + (tab || 'overview'));
  }

  /** Umschalter Einfach / Profi */
  function modeSwitchHtml(expert) {
    return '<div class="mode-switch" role="radiogroup" aria-label="Ansicht">' +
      '<button type="button" role="radio" data-mode="simple" aria-checked="' + !expert + '" class="' + (!expert ? 'on' : '') + '">Einfach</button>' +
      '<button type="button" role="radio" data-mode="pro" aria-checked="' + expert + '" class="' + (expert ? 'on' : '') + '">Profi</button></div>';
  }
  function bindModeSwitch(root) {
    root.querySelectorAll('.mode-switch [data-mode]').forEach(function (b) {
      b.onclick = function () {
        var pro = b.getAttribute('data-mode') === 'pro';
        setExpert(pro);
        b.parentNode.querySelectorAll('[data-mode]').forEach(function (x) {
          var on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', on);
        });
        toast(pro ? 'Profi-Ansicht: alle Analysen sichtbar' : 'Einfache Ansicht');
      };
    });
  }

  var ONBOARD_KEY = 'app_onboarded_v1';
  /** Einmalige Begrüßung: wie die App aufgebaut ist + Wahl Einfach/Profi. */
  function maybeOnboard() {
    try { if (localStorage.getItem(ONBOARD_KEY)) return; } catch (e) { return; }
    var html = '<div class="sheet-header"><h3 style="font-size:1.1rem;font-weight:700;">Willkommen</h3></div>' +
      '<div class="onb-list">' +
        '<div class="onb-row"><b>Markt</b><span>Was heute los ist: Lage, Sektoren, Makro, Treiber</span></div>' +
        '<div class="onb-row"><b>Entdecken</b><span>Aktien filtern, fertige Strategien, KI-Vorschläge</span></div>' +
        '<div class="onb-row"><b>Watchlist</b><span>Deine Favoriten mit Signalen, Alarmen und Terminen</span></div>' +
        '<div class="onb-row"><b>Depot</b><span>Bestände, Dividenden und Notizen</span></div>' +
        '<div class="onb-row"><b>🔍 oben</b><span>Jede Aktie direkt öffnen. Fachbegriffe erklärt das ⓘ.</span></div>' +
      '</div>' +
      '<div style="font-size:.82rem;font-weight:700;margin:14px 0 6px;">Wie viel möchtest du sehen?</div>' +
      modeSwitchHtml(isExpert()) +
      '<div style="font-size:.72rem;color:var(--text-dim);margin-top:6px;">Jederzeit änderbar im Menü ⋮ unter „Ansicht“.</div>' +
      '<button class="chip-btn active" id="onb-go" style="width:100%;justify-content:center;height:44px;margin-top:14px;">Los geht’s</button>';
    openSheetHtml(html, function (root) {
      bindModeSwitch(root);
      root.querySelector('#onb-go').onclick = closeSheet;
    }, function () { try { localStorage.setItem(ONBOARD_KEY, '1'); } catch (e) {} });
  }

  /** App-Menü (⋯ oben rechts) */
  function openMenu() {
    var isDark = document.documentElement.getAttribute('data-theme') !== 'light';
    var PWA = window.App.PWA;
    var canInstall = PWA && PWA.isStandalone ? !PWA.isStandalone() : false;
    var expert = isExpert();

    var html = '<div class="sheet-header"><h3 style="font-size:1.05rem;font-weight:700;">Einstellungen</h3></div>' +
      '<div class="ui-action-list">' +
        '<button class="ui-action-item ui-switch-row" id="ui-menu-theme">' +
          '<span><span class="ui-action-label">Helles Design</span><span class="ui-action-desc">Zwischen Dunkel und Hell wechseln</span></span>' +
          '<span class="ui-switch' + (!isDark ? ' on' : '') + '" aria-hidden="true"></span>' +
        '</button>' +
        '<div class="ui-action-item" style="cursor:default;">' +
          '<span class="ui-action-label">Ansicht</span>' +
          '<span class="ui-action-desc">Einfach: das Wichtigste, Details auf Tipp. Profi: alle Analysen (auch Optionen, Institutionen) und Einstellungen direkt offen.</span>' +
          modeSwitchHtml(expert) +
        '</div>' +
        '<button class="ui-action-item" id="ui-menu-glossary"><span class="ui-action-label">Begriffe erklärt</span><span class="ui-action-desc">Sharpe, KGV, Drawdown & Co. in einfachen Worten</span></button>' +
        '<button class="ui-action-item" id="ui-menu-search"><span class="ui-action-label">Suche öffnen</span><span class="ui-action-desc">Aktien und alle Bereiche (Strg/Cmd + K)</span></button>' +
        '<button class="ui-action-item" id="ui-menu-status"><span class="ui-action-label">Datenstatus</span><span class="ui-action-desc">Wie aktuell Kurse, News, Reddit, Makro und KI sind</span></button>' +
        '<button class="ui-action-item" id="ui-menu-sync"><span class="ui-action-label">Daten-Updates</span><span class="ui-action-desc">GitHub-Abrufe starten: Kurse, Nachrichten, KI' + (stockTicker() ? ' oder nur ' + esc(stockTicker()) : '') + '</span></button>' +
        (canInstall ? '<button class="ui-action-item" id="ui-menu-install"><span class="ui-action-label">App installieren</span><span class="ui-action-desc">Als App auf dem Startbildschirm</span></button>' : '') +
      '</div>';

    openSheetHtml(html, function (root) {
      root.querySelector('#ui-menu-theme').onclick = function () {
        if (window.App.Theme) window.App.Theme.toggle();
        var light = document.documentElement.getAttribute('data-theme') === 'light';
        this.querySelector('.ui-switch').classList.toggle('on', light);
      };
      bindModeSwitch(root);
      root.querySelector('#ui-menu-glossary').onclick = function () {
        closeSheet();
        if (window.App.Glossary) setTimeout(function () { window.App.Glossary.open(); }, 60);
      };
      root.querySelector('#ui-menu-status').onclick = function () {
        closeSheet();
        if (window.App.Router) window.App.Router.navigate('/status');
      };
      root.querySelector('#ui-menu-sync').onclick = function () {
        closeSheet();
        if (window.App.Sync) setTimeout(function () { window.App.Sync.open({ ticker: stockTicker() }); }, 60);
      };
      root.querySelector('#ui-menu-search').onclick = function () {
        closeSheet();
        if (window.App.CommandPalette) window.App.CommandPalette.open();
      };
      var inst = root.querySelector('#ui-menu-install');
      if (inst) inst.onclick = function () { closeSheet(); setTimeout(function () { PWA.install(); }, 60); };
    });
  }

  // ---------- ⓘ-Erklärungen direkt an der Kennzahl ----------

  /** Kleiner ⓘ-Knopf. key verweist auf einen Eintrag im Wörterbuch von bindInfo. */
  function info(key) {
    return '<button type="button" class="info-i" data-info="' + esc(key) + '" aria-label="Erklärung anzeigen" aria-expanded="false">i</button>';
  }

  /** Beschriftung mit ⓘ aus dem zentralen Glossar, z. B. term('Sharpe', 'sharpe'). */
  function term(label, key) { return label + info(key); }

  /**
   * Klick auf ⓘ klappt die Erklärung direkt darunter auf/zu:
   * in einer Kennzahl-Kachel innerhalb der Kachel, in einer Tabelle als eigene Zeile,
   * sonst unter der Kopfzeile der Karte.
   * dict: { key: { title, text } } (text darf einfaches HTML enthalten)
   */
  function bindInfo(container, dict) {
    if (!container) return;
    container.__infoDict = dict;
    if (container.__infoBound) return;
    container.__infoBound = true;
    container.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('.info-i') : null;
      if (!btn || !container.contains(btn)) return;
      ev.preventDefault();
      ev.stopPropagation();
      var key = btn.getAttribute('data-info');
      var entry = (container.__infoDict || {})[key];
      if (!entry && window.App.Glossary) entry = window.App.Glossary.entry(key);
      else if (entry && window.App.Glossary && window.App.Glossary.example) {
        // Eigene Erklärung des Moduls + Beispiel mit der geöffneten Aktie aus dem Glossar
        var gk = { cagr: 'cagr', maxdd: 'maxdd', sharpe: 'sharpe', vol: 'volatility', beta: 'beta', rsi: 'rsi' }[key] || key;
        var ex = window.App.Glossary.example(gk);
        if (ex) entry = { title: entry.title, text: entry.text + '<div class="gl-ex">Bei ' + esc(ex.ticker) + ': <b>' + esc(ex.text) + '</b></div>' };
      }
      if (!entry) return;

      var open = btn.__infoBox && btn.__infoBox.parentNode;
      if (open) {
        btn.__infoBox.parentNode.removeChild(btn.__infoBox);
        btn.__infoBox = null;
        btn.setAttribute('aria-expanded', 'false');
        btn.classList.remove('on');
        return;
      }

      var body = '<div class="info-box-title">' + esc(entry.title) + '</div><div class="info-box-text">' + entry.text + '</div>';
      var box;
      var row = btn.closest('tr');
      var cell = btn.closest('.metric-cell');
      if (row) {
        box = document.createElement('tr');
        box.className = 'info-row';
        box.innerHTML = '<td colspan="' + (row.children.length || 1) + '"><div class="info-box">' + body + '</div></td>';
        row.parentNode.insertBefore(box, row.nextSibling);
      } else if (cell) {
        box = document.createElement('div');
        box.className = 'info-box info-box-cell';
        box.innerHTML = body;
        cell.appendChild(box);
      } else {
        box = document.createElement('div');
        box.className = 'info-box';
        box.innerHTML = body;
        var head = btn.closest('.card-header-dotted');
        var anchor = head || btn.parentNode;
        anchor.parentNode.insertBefore(box, anchor.nextSibling);
      }
      btn.__infoBox = box;
      btn.setAttribute('aria-expanded', 'true');
      btn.classList.add('on');
    });
  }

  // ---------- Aktualisieren-Knopf mit Stand ----------

  function stampText(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var now = new Date();
    var time = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return time;
    return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }) + ' ' + time;
  }

  var REFRESH_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M21 12a9 9 0 11-3-6.7"/><path d="M21 4v5h-5"/></svg>';

  /**
   * Kleiner Knopf "↻ 14:32" für Kartenköpfe.
   * key: frei wählbarer Name (data-upd), iso: Zeitpunkt des angezeigten Stands, title: Beschriftung für Screenreader
   */
  function updateButton(key, iso, title) {
    var st = stampText(iso);
    return '<button type="button" class="upd-btn" data-upd="' + esc(key) + '" aria-label="' + esc(title || 'Aktualisieren') + (st ? ', Stand ' + esc(st) : '') + '" title="Neu laden">' +
      REFRESH_SVG + (st ? '<span>' + esc(st) + '</span>' : '<span>Laden</span>') + '</button>';
  }

  function setUpdating(btn, on) {
    if (!btn) return;
    btn.classList.toggle('loading', !!on);
    btn.disabled = !!on;
  }

  // ---------- Kurzmeldung ----------

  var toastTimer = null;
  /**
   * Kurzmeldung unten. opts.undo = Funktion -> Knopf „Rückgängig“ (Meldung bleibt 5 s stehen).
   */
  function toast(msg, opts) {
    opts = opts || {};
    var el = document.getElementById('ui-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'ui-toast';
      el.className = 'ui-toast';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.innerHTML = '<span class="ui-toast-msg"></span>' + (opts.undo ? '<button type="button" class="ui-toast-undo">Rückgängig</button>' : '');
    el.querySelector('.ui-toast-msg').textContent = msg;
    el.classList.toggle('has-action', !!opts.undo);
    if (opts.undo) {
      el.querySelector('.ui-toast-undo').onclick = function () {
        clearTimeout(toastTimer);
        el.classList.remove('show');
        try { opts.undo(); } catch (e) { console.error(e); }
      };
    }
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, opts.ms || (opts.undo ? 5000 : 2200));
  }

  /**
   * Löschen ohne Rückfrage, dafür mit „Rückgängig“: merkt sich alle localStorage-Einträge, die action() ändert,
   * und stellt sie bei Rückgängig wieder her. after() zeichnet die Ansicht neu (nach dem Löschen und nach Rückgängig).
   */
  function withUndo(msg, action, after) {
    var before = {}, k, i;
    try { for (i = 0; i < localStorage.length; i++) { k = localStorage.key(i); before[k] = localStorage.getItem(k); } } catch (e) {}
    action();
    var changed = {};
    try {
      for (k in before) if (localStorage.getItem(k) !== before[k]) changed[k] = before[k];
      for (i = 0; i < localStorage.length; i++) { k = localStorage.key(i); if (!(k in before)) changed[k] = null; }
    } catch (e) {}
    if (after) after();
    toast(msg, {
      undo: function () {
        for (var key in changed) {
          try { if (changed[key] === null) localStorage.removeItem(key); else localStorage.setItem(key, changed[key]); } catch (e) {}
        }
        window.dispatchEvent(new CustomEvent('app:undo'));
        if (after) after();
        toast('Wiederhergestellt');
      }
    });
  }

  // ---------- Ampel mit Wort ----------

  var AMPEL = {
    ok: { c: 'var(--bullish, #10b981)', w: 'unauffällig' }, good: { c: 'var(--bullish, #10b981)', w: 'gut' },
    warn: { c: 'var(--tag-yellow, #f59e0b)', w: 'erhöht' }, bad: { c: 'var(--bearish, #ef4444)', w: 'kritisch' },
    neutral: { c: 'var(--text-dim, #94a3b8)', w: 'neutral' }
  };
  /** Farbpunkt immer mit Wort, z. B. „● erhöht“. word überschreibt das Standardwort. */
  function ampel(level, word) {
    var a = AMPEL[level] || AMPEL.neutral;
    return '<span class="ampel" style="color:' + a.c + ';"><span class="ampel-dot" style="background:' + a.c + ';"></span>' + esc(word || a.w) + '</span>';
  }

  // ---------- Vorbelegung von Formularen ----------

  /**
   * Füllt nach einem Seitenwechsel Eingabefelder (per id) vor.
   * Wartet kurz, bis die Zielseite gerendert ist.
   */
  function prefill(map, focusId) {
    var tries = 0;
    function attempt() {
      var done = true;
      Object.keys(map).forEach(function (id) {
        var el = document.getElementById(id);
        if (!el) { done = false; return; }
        if (el.getAttribute('data-ui-prefilled') === '1') return;
        el.value = map[id];
        el.setAttribute('data-ui-prefilled', '1');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
      if (done) {
        var f = focusId && document.getElementById(focusId);
        if (f) {
          f.scrollIntoView({ block: 'center', behavior: 'smooth' });
          try { f.focus({ preventScroll: true }); } catch (e) { f.focus(); }
        }
        return;
      }
      if (++tries < 30) setTimeout(attempt, 100);
    }
    setTimeout(attempt, 50);
  }

  /**
   * Macht vorhandene Karten (.card mit .card-title) einklappbar – gleiche Optik wie die Klapp-Karten der
   * Detailansicht (z. B. "Optionen"). specs: [{ title, id, desc }]. Standard: eingeklappt; Zustand je id gemerkt.
   * Aufrufen, nachdem Charts gezeichnet sind: ein eingeklapptes Canvas behält sein Bild.
   */
  var FOLD_KEY = 'fold_cards_open_v1';
  function foldCards(root, specs) {
    if (!root) return;
    var open = {};
    try { open = JSON.parse(localStorage.getItem(FOLD_KEY) || '{}') || {}; } catch (_) {}
    var escH = function (t) { return String(t || '').replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    root.querySelectorAll('.card').forEach(function (card) {
      if (card.getAttribute('data-folded') || card.closest('.dt-card')) return;
      var t = card.querySelector('.card-title');
      if (!t) return;
      var txt = t.textContent.replace(/ⓘ/g, '').replace(/\s+/g, ' ').trim();
      var spec = specs.filter(function (s) { return txt.indexOf(s.title) === 0; })[0];
      if (!spec) return;
      card.setAttribute('data-folded', '1');
      var isOpen = open[spec.id] != null ? !!open[spec.id] : !!spec.defaultOpen;
      var focused = false;
      try { if (sessionStorage.getItem('fold_focus') === spec.id) { focused = true; isOpen = true; sessionStorage.removeItem('fold_focus'); } } catch (_) {}
      var desc0 = spec.desc || '';
      if (spec.summary) { try { desc0 = spec.summary(card) || desc0; } catch (_) {} }
      var wrap = document.createElement('div');
      wrap.className = 'dt-card' + (isOpen ? ' open' : '');
      wrap.innerHTML = '<button class="dt-card-head" aria-expanded="' + isOpen + '">' +
          '<span><span class="dt-card-title">' + escH(spec.label || spec.title) + '</span><span class="dt-card-desc">' + escH(desc0) + '</span></span>' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9l6 6 6-6"/></svg>' +
        '</button><div class="dt-card-body"></div>';
      card.parentNode.insertBefore(wrap, card);
      wrap.querySelector('.dt-card-body').appendChild(card);
      if (focused) setTimeout(function () { wrap.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 250);
      var head = wrap.querySelector('.dt-card-head');
      // Kernaussage aktuell halten, wenn die Karte ihren Inhalt nachlädt
      if (spec.summary && window.MutationObserver) {
        var dEl = wrap.querySelector('.dt-card-desc'), tmr = null;
        new MutationObserver(function () {
          clearTimeout(tmr);
          tmr = setTimeout(function () {
            try { var t = spec.summary(card); if (t && dEl.textContent !== t) dEl.textContent = t; } catch (_) {}
          }, 150);
        }).observe(card, { childList: true, subtree: true, characterData: true });
      }
      head.onclick = function () {
        var now = !wrap.classList.contains('open');
        wrap.classList.toggle('open', now);
        head.setAttribute('aria-expanded', now);
        var m = {};
        try { m = JSON.parse(localStorage.getItem(FOLD_KEY) || '{}') || {}; } catch (_) {}
        m[spec.id] = now;
        try { localStorage.setItem(FOLD_KEY, JSON.stringify(m)); } catch (_) {}
        if (now) {
          if (spec.onOpen) { try { spec.onOpen(card); } catch (_) {} }
          try { window.dispatchEvent(new Event('resize')); } catch (_) {}
        }
      };
    });
  }

  return {
    foldCards: foldCards,
    GROUPS: GROUPS,
    groupFor: groupFor,
    onRoute: onRoute,
    syncNav: syncNav,
    isExpert: isExpert,
    setExpert: setExpert,
    addRecent: addRecent,
    getRecent: getRecent,
    actionSheet: actionSheet,
    openSheet: openSheetHtml,
    info: info,
    bindInfo: bindInfo,
    updateButton: updateButton,
    setUpdating: setUpdating,
    stampText: stampText,
    toast: toast,
    withUndo: withUndo,
    openStock: openStock,
    ampel: ampel,
    term: term,
    maybeOnboard: maybeOnboard,
    openMenu: openMenu,
    closeSheet: closeSheet,
    prefill: prefill,
    esc: esc
  };
})();

// Globale ⓘ-Erklärungen: Knöpfe ohne eigenes Wörterbuch nutzen das zentrale Glossar
if (document.body) window.App.UI.bindInfo(document.body, {});
else document.addEventListener('DOMContentLoaded', function () { window.App.UI.bindInfo(document.body, {}); });

// ---------- Einheitliches ⋯-Menü für Nebenaktionen ----------
// <button class="more-menu-btn" data-more-title="…"> öffnet ein Aktions-Sheet aus den Knöpfen mit data-more-label
// im selben [data-more-host]; die Knöpfe selbst bleiben unsichtbar und behalten ihre Funktion.
window.App.UI.moreButton = function (title) {
  return '<button type="button" class="scr-more-btn more-menu-btn" data-more-title="' + window.App.UI.esc(title || 'Weitere Aktionen') + '" aria-label="' + window.App.UI.esc(title || 'Weitere Aktionen') + '">' +
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg></button>';
};
document.addEventListener('click', function (e) {
  var b = e.target.closest && e.target.closest('.more-menu-btn');
  if (!b) return;
  var host = b.closest('[data-more-host]');
  if (!host) return;
  e.preventDefault(); e.stopPropagation();
  var items = Array.prototype.map.call(host.querySelectorAll('[data-more-label]'), function (x) {
    return { label: x.getAttribute('data-more-label'), desc: x.getAttribute('data-more-desc') || '', onClick: function () { x.click(); } };
  });
  window.App.UI.actionSheet(b.getAttribute('data-more-title') || 'Weitere Aktionen', items);
});

// ---------- Leere Ansichten: Knöpfe zum nächsten Schritt ----------
// data-empty-go="/route" navigiert, data-empty-focus="id" springt zum Eingabefeld, data-empty-search öffnet die Suche.
document.addEventListener('click', function (e) {
  var b = e.target.closest && e.target.closest('[data-empty-go],[data-empty-focus],[data-empty-search]');
  if (!b) return;
  if (b.hasAttribute('data-empty-search')) { if (window.App.CommandPalette) window.App.CommandPalette.open(); return; }
  var go = b.getAttribute('data-empty-go');
  if (go) { window.App.Router.navigate(go); return; }
  var f = document.getElementById(b.getAttribute('data-empty-focus'));
  if (f) { f.scrollIntoView({ block: 'center', behavior: 'smooth' }); try { f.focus({ preventScroll: true }); } catch (_) { f.focus(); } }
});

// ---------- Nach unten ziehen zum Aktualisieren (Pull-to-Refresh) ----------
// Ganz oben auf der Seite nach unten ziehen: Markt lädt alle Kurse, Aktien-Detail den Live-Kurs,
// alle anderen Seiten werden neu aufgebaut.
(function () {
  if (!('ontouchstart' in window)) return;
  var ind = null, startY = 0, startX = 0, dy = 0, active = false, busy = false;
  var TH = 70;
  function el() {
    if (ind) return ind;
    ind = document.createElement('div');
    ind.className = 'ptr-ind';
    ind.innerHTML = '<span class="ptr-ico">↻</span><span class="ptr-txt">Zum Aktualisieren ziehen</span>';
    document.body.appendChild(ind);
    return ind;
  }
  function blocked(t) {
    if (document.body.classList.contains('sheet-open')) return true;
    if (document.querySelector('#cmdk-modal[style*="flex"]')) return true;
    return !!(t.closest && t.closest('input, textarea, select, canvas, .horizontal-scroll-row, .bottom-sheet, .no-ptr'));
  }
  function refresh() {
    var mk = document.getElementById('mk-refresh-all');
    if (mk && !/Abbrechen/.test(mk.textContent)) { mk.click(); return 'Kurse werden geladen'; }
    var st = document.getElementById('btn-refresh-stock');
    if (st) { st.click(); return 'Live-Kurs wird abgerufen'; }
    if (window.App.Router && window.App.Router.reload) window.App.Router.reload();
    return 'Aktualisiert';
  }
  document.addEventListener('touchstart', function (e) {
    if (busy || e.touches.length !== 1 || (window.scrollY || document.documentElement.scrollTop) > 0 || blocked(e.target)) { active = false; return; }
    startY = e.touches[0].clientY; startX = e.touches[0].clientX; dy = 0; active = true;
  }, { passive: true });
  document.addEventListener('touchmove', function (e) {
    if (!active) return;
    dy = e.touches[0].clientY - startY;
    var dx = Math.abs(e.touches[0].clientX - startX);
    if (dy <= 0 || dx > dy || (window.scrollY || 0) > 0) { if (ind) ind.classList.remove('show'); if (dy < 0 || dx > dy) active = false; return; }
    var i = el(), h = Math.min(dy * 0.5, 80);
    i.classList.add('show');
    i.style.transform = 'translate(-50%,' + (h - 40) + 'px)';
    i.classList.toggle('ready', dy > TH);
    i.querySelector('.ptr-txt').textContent = dy > TH ? 'Loslassen zum Aktualisieren' : 'Zum Aktualisieren ziehen';
    i.querySelector('.ptr-ico').style.transform = 'rotate(' + Math.min(dy * 2.5, 360) + 'deg)';
  }, { passive: true });
  document.addEventListener('touchend', function () {
    if (!active) return;
    active = false;
    var i = ind;
    if (!i) return;
    if (dy > TH) {
      busy = true;
      i.classList.add('loading');
      i.querySelector('.ptr-txt').textContent = refresh();
      setTimeout(function () { i.classList.remove('show', 'ready', 'loading'); i.style.transform = ''; busy = false; }, 1100);
    } else {
      i.classList.remove('show', 'ready'); i.style.transform = '';
    }
    dy = 0;
  });
})();

// ---------- Auswahllisten im App-Design ----------
// Statt der System-Auswahl (dunkler Android-Dialog) öffnet jedes <select> ein Auswahl-Sheet der App.
// Tastatur-Bedienung bleibt nativ; mit data-native="1" bleibt ein Select ganz beim System-Dialog.
(function () {
  function labelFor(sel) {
    if (sel.getAttribute('aria-label')) return sel.getAttribute('aria-label');
    if (sel.id) {
      var l = document.querySelector('label[for="' + sel.id + '"]');
      if (l && l.textContent.trim()) return l.textContent.trim();
    }
    var wrapL = sel.closest('label');
    if (wrapL && wrapL.textContent.trim()) return wrapL.textContent.trim().split('\n')[0];
    return 'Auswählen';
  }
  function openFor(sel) {
    var UI = window.App.UI, esc = UI.esc;
    var html = '<div class="sheet-header"><h3 style="font-size:1.05rem;font-weight:700;">' + esc(labelFor(sel)) + '</h3></div><div class="sel-list" role="listbox">';
    Array.prototype.forEach.call(sel.children, function (ch) {
      if (ch.tagName === 'OPTGROUP') {
        html += '<div class="sel-group">' + esc(ch.label) + '</div>';
        Array.prototype.forEach.call(ch.children, function (o) { html += optHtml(o); });
      } else if (ch.tagName === 'OPTION') html += optHtml(ch);
    });
    html += '</div>';
    function optHtml(o) {
      if (o.hidden) return '';
      var on = o.value === sel.value;
      return '<button type="button" class="sel-opt' + (on ? ' on' : '') + '" role="option" aria-selected="' + on + '" data-sel-v="' + esc(o.value) + '"' + (o.disabled ? ' disabled' : '') + '>' +
        '<span>' + esc(o.textContent) + '</span><span class="sel-check" aria-hidden="true">' + (on ? '✓' : '') + '</span></button>';
    }
    UI.openSheet(html, function (root) {
      root.querySelectorAll('[data-sel-v]').forEach(function (b) {
        b.onclick = function () {
          var v = b.getAttribute('data-sel-v');
          UI.closeSheet();
          if (sel.value !== v) {
            sel.value = v;
            sel.dispatchEvent(new Event('input', { bubbles: true }));
            sel.dispatchEvent(new Event('change', { bubbles: true }));
          }
        };
      });
      var cur = root.querySelector('.sel-opt.on');
      if (cur) setTimeout(function () { cur.scrollIntoView({ block: 'center' }); }, 60);
    });
  }
  function target(e) {
    var sel = e.target && e.target.closest ? e.target.closest('select') : null;
    if (!sel || sel.disabled || sel.multiple || sel.getAttribute('data-native') === '1') return null;
    if (sel.closest('.bottom-sheet, #ui-sheet')) return null;          // im Sheet selbst kein zweites Sheet
    return sel;
  }
  var last = 0;
  function handler(e) {
    var sel = target(e);
    if (!sel) return;
    e.preventDefault();
    if (Date.now() - last < 400) return;                                  // touchstart + mousedown nur einmal
    last = Date.now();
    try { sel.focus({ preventScroll: true }); } catch (_) {}
    openFor(sel);
  }
  document.addEventListener('touchstart', handler, { passive: false });
  document.addEventListener('mousedown', handler);
  document.addEventListener('click', function (e) { if (target(e)) e.preventDefault(); });
  window.App.UI.selectSheet = openFor;
})();
