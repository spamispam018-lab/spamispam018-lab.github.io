/**
 * js/command-palette.js
 * Globale Suche (Cmd+K / Strg+K) über Aktien, Views und Aktionen.
 */
window.App = window.App || {};
window.App.CommandPalette = (function () {
  'use strict';

  var modal = null;
  var input = null;
  var resultsEl = null;
  var universe = [];
  var WORKER = 'https://yahoo-proxy.spamispam018.workers.dev';
  var lookupCache = {};   // ISIN/WKN -> { loading, quotes }

  // ISIN (z. B. LU1681045370) oder WKN (z. B. A2H58J)
  function isIdCode(q) {
    return /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(q) || /^[A-Z0-9]{6}$/.test(q) && /[0-9]/.test(q) && /[A-Z]/.test(q);
  }

  function lookupCode(code) {
    if (lookupCache[code]) return;
    lookupCache[code] = { loading: true, quotes: [] };
    fetch(WORKER + '/lookup?q=' + encodeURIComponent(code))
      .then(function (r) { return r.ok ? r.json() : { quotes: [] }; })
      .catch(function () { return { quotes: [], failed: true }; })
      .then(function (d) {
        lookupCache[code] = { loading: false, quotes: d.quotes || [], failed: !!d.failed };
        if (input && (input.value || '').trim().toUpperCase() === code) renderResults();
      });
  }
  var selectedIdx = 0;
  var items = [];

  function getActions() {
    var nav = function (path) { return function () { window.App.Router.navigate(path); }; };
    return [
      { id: 'nav:screener', label: 'Filter', desc: 'Entdecken › Aktien filtern und durchsuchen', icon: '🔍', action: nav('/screener') },
      { id: 'nav:ai', label: 'KI-Vorschläge', desc: 'Entdecken › Top 10 und Kandidaten je Sektor', icon: '✨', action: nav('/ai') },
      { id: 'nav:strategies', label: 'Strategien', desc: 'Entdecken › Value, Momentum, Dividende …', icon: '🎯', action: nav('/strategies') },
      { id: 'nav:backtest', label: 'Backtest', desc: 'Entdecken › Filter-Performance simulieren', icon: '🧪', action: nav('/backtest') },
      { id: 'nav:compare', label: 'Vergleich', desc: 'Entdecken › Aktien vergleichen', icon: '⚖️', action: nav('/compare') },
      { id: 'nav:market', label: 'Markt-Übersicht', desc: 'Markt › Sektoren-Heatmap & Trends', icon: '📊', action: nav('/market') },
      { id: 'nav:macro', label: 'Makro', desc: 'Markt › Zinsen, Inflation, Konjunktur', icon: '🌍', action: nav('/macro') },
      { id: 'nav:watchlist', label: 'Watchlist', desc: 'Favoriten & Gruppen', icon: '⭐', action: nav('/watchlist') },
      { id: 'nav:alerts', label: 'Alarme', desc: 'Watchlist › Preisalarme', icon: '🔔', action: nav('/watchlist/alerts') },
      { id: 'nav:earnings', label: 'Termine', desc: 'Watchlist › Quartalszahlen', icon: '📅', action: nav('/watchlist/earnings') },
      { id: 'nav:portfolio', label: 'Depot', desc: 'Bestände & Performance', icon: '💼', action: nav('/portfolio') },
      { id: 'nav:dividends', label: 'Dividenden', desc: 'Depot › Kalender & Yield on Cost', icon: '💰', action: nav('/dividends') },
      { id: 'nav:journal', label: 'Journal', desc: 'Depot › Thesen & Notizen', icon: '📝', action: nav('/journal') },
      { id: 'theme:toggle', label: 'Theme wechseln', desc: 'Dark/Light umschalten', icon: '🌓', action: function () { window.App.Theme.toggle(); } }
    ];
  }

  function ensureModal() {
    if (modal) return;
    modal = document.createElement('div');
    modal.id = 'cmdk-modal';
    modal.style.cssText = 'position:fixed;inset:0;z-index:9000;display:none;background:rgba(0,0,0,0.6);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);align-items:flex-start;justify-content:center;padding-top:12vh;';
    modal.innerHTML =
      '<div style="width:min(620px,92vw);background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:var(--radius-lg);box-shadow:0 20px 60px rgba(0,0,0,0.5);overflow:hidden;">' +
        '<div style="display:flex;align-items:center;padding:12px 16px;border-bottom:1px solid var(--border-subtle);gap:10px;">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--text-dim)" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>' +
          '<input id="cmdk-input" type="text" placeholder="Aktie, Ansicht oder Aktion suchen..." autocomplete="off" style="flex:1;background:transparent;border:none;outline:none;color:var(--text-main);font-size:0.95rem;padding:4px 0;font-family:inherit;">' +
          '<kbd style="font-size:0.68rem;padding:2px 6px;background:var(--bg-tertiary);border-radius:4px;color:var(--text-dim);font-family:inherit;">ESC</kbd>' +
        '</div>' +
        '<div id="cmdk-results" style="max-height:60vh;overflow-y:auto;"></div>' +
      '</div>';
    document.body.appendChild(modal);
    input = modal.querySelector('#cmdk-input');
    resultsEl = modal.querySelector('#cmdk-results');

    modal.addEventListener('click', function (e) { if (e.target === modal) close(); });
    input.addEventListener('input', renderResults);
    input.addEventListener('keydown', handleKey);
  }

  function open() {
    ensureModal();
    modal.style.display = 'flex';
    input.value = '';
    selectedIdx = 0;
    renderResults();
    setTimeout(function () { input.focus(); }, 10);
    if (!universe.length && window.App.Data) {
      window.App.Data.getUniverse().then(function (u) {
        universe = u || [];
        renderResults();
      });
    }
  }

  function close() {
    if (modal) modal.style.display = 'none';
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function renderResults() {
    if (!resultsEl) return;
    var q = (input.value || '').trim().toLowerCase();
    var out = [];

    // Ohne Eingabe: zuletzt angesehene Aktien zuerst
    if (!q && window.App.UI) {
      window.App.UI.getRecent().slice(0, 5).forEach(function (t) {
        var u = universe.filter(function (x) { return x.ticker === t; })[0];
        out.push({ type: 'stock', recent: true, data: u || { ticker: t, name: t, sector: 'Zuletzt angesehen' } });
      });
    }

    getActions().forEach(function (a) {
      if (!q || a.label.toLowerCase().indexOf(q) !== -1 || a.desc.toLowerCase().indexOf(q) !== -1) {
        out.push({ type: 'action', data: a });
      }
    });

    if (universe.length && q) {
      var matches = universe.filter(function (u) {
        return (u.ticker || '').toLowerCase().indexOf(q) !== -1 ||
               (u.name || '').toLowerCase().indexOf(q) !== -1;
      }).sort(function (a, b) {
        var at = (a.ticker || '').toLowerCase().indexOf(q);
        var bt = (b.ticker || '').toLowerCase().indexOf(q);
        return at - bt || (a.ticker || '').localeCompare(b.ticker || '');
      }).slice(0, 15);

      matches.forEach(function (u) { out.push({ type: 'stock', data: u }); });
    }

    // ISIN/WKN: über den Worker in Börsenkürzel übersetzen und mit den eigenen Daten abgleichen
    var code = q.toUpperCase();
    if (q && isIdCode(code)) {
      var lk = lookupCache[code];
      if (!lk) { lookupCode(code); lk = lookupCache[code]; }
      if (lk.loading) {
        out.unshift({ type: 'note', data: { text: 'Suche ' + code + ' …' } });
      } else {
        var known = {};
        universe.forEach(function (u) { known[String(u.ticker).toUpperCase()] = u; });
        var inData = [], outside = [];
        lk.quotes.forEach(function (x) {
          if (known[x.symbol]) { if (!inData.some(function (y) { return y.ticker === x.symbol; })) inData.push(known[x.symbol]); }
          else outside.push(x);
        });
        inData.reverse().forEach(function (u) { out.unshift({ type: 'stock', data: u }); });
        if (!inData.length) {
          out.unshift({ type: 'note', data: { text: lk.failed ? 'ISIN-Suche gerade nicht erreichbar.' :
            (outside.length ? code + ' = ' + outside.slice(0, 3).map(function (x) { return x.symbol + ' (' + x.exchange + ')'; }).join(', ') + ' – nicht in deinen Daten.' : 'Zu ' + code + ' nichts gefunden.') } });
        }
      }
    }

    items = out;
    if (selectedIdx >= items.length) selectedIdx = 0;

    if (!items.length) {
      resultsEl.innerHTML = '<div style="padding:24px;text-align:center;color:var(--text-dim);font-size:0.85rem;">Keine Treffer – Enter öffnet <b>' + esc(q.toUpperCase()) + '</b> als Ticker</div>';
      return;
    }

    var html = '';
    items.forEach(function (item, i) {
      if (item.recent && i === 0) html += '<div style="padding:10px 16px 4px;font-size:0.68rem;font-weight:700;letter-spacing:0.06em;color:var(--text-dim);">ZULETZT ANGESEHEN</div>';
      if (!item.recent && i > 0 && items[i - 1].recent) html += '<div style="padding:10px 16px 4px;font-size:0.68rem;font-weight:700;letter-spacing:0.06em;color:var(--text-dim);">BEREICHE</div>';
      var sel = i === selectedIdx ? 'background:var(--accent-purple-glow);' : '';
      if (item.type === 'note') {
        html += '<div style="padding:10px 16px;font-size:0.78rem;color:var(--text-muted);line-height:1.4;">' + esc(item.data.text) + '</div>';
        return;
      }
      if (item.type === 'action') {
        html += '<div class="cmdk-item" data-idx="' + i + '" style="display:flex;align-items:center;gap:12px;padding:10px 16px;cursor:pointer;' + sel + '">' +
          '<span style="font-size:1.1rem;">' + item.data.icon + '</span>' +
          '<div><div style="font-weight:600;color:var(--text-main);font-size:0.88rem;">' + esc(item.data.label) + '</div>' +
          '<div style="font-size:0.72rem;color:var(--text-dim);">' + esc(item.data.desc) + '</div></div></div>';
      } else {
        var price = item.data.price ? window.App.Format.currency(item.data.price) : '';
        html += '<div class="cmdk-item" data-idx="' + i + '" style="display:flex;align-items:center;gap:12px;padding:10px 16px;cursor:pointer;' + sel + '">' +
          '<span class="ticker-badge">' + esc(item.data.ticker || '') + '</span>' +
          '<div style="flex:1;min-width:0;"><div style="font-weight:600;color:var(--text-main);font-size:0.85rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(item.data.name || '') + '</div>' +
          '<div style="font-size:0.7rem;color:var(--text-dim);">' + esc(item.data.sector || '') + '</div></div>' +
          '<div style="font-weight:700;font-size:0.82rem;color:var(--text-muted);font-variant-numeric:tabular-nums;">' + price + '</div>' +
          (item.data.ticker ? cmdkQuick(item.data.ticker) : '') + '</div>';
      }
    });
    resultsEl.innerHTML = html;

    resultsEl.querySelectorAll('.cmdk-item').forEach(function (el) {
      el.onclick = function (e) {
        var q = e.target.closest && e.target.closest('[data-cmdk-q]');
        if (q) { e.stopPropagation(); quickAction(q.getAttribute('data-cmdk-q'), q.getAttribute('data-t'), q); return; }
        execute(parseInt(el.getAttribute('data-idx'), 10));
      };
    });
  }

  /** ★ und 🔔 direkt im Treffer – ohne die Aktie erst zu öffnen. */
  function cmdkQuick(t) {
    var on = window.App.Data.isWatchlisted(t);
    return '<button type="button" class="cmdk-q' + (on ? ' on' : '') + '" data-cmdk-q="star" data-t="' + esc(t) + '" aria-label="' + (on ? 'Aus Watchlist entfernen' : 'Zur Watchlist') + '" title="Watchlist">' + (on ? '★' : '☆') + '</button>' +
      '<button type="button" class="cmdk-q" data-cmdk-q="alarm" data-t="' + esc(t) + '" aria-label="Alarm anlegen" title="Alarm">🔔</button>';
  }
  function quickAction(kind, t, btn) {
    var UI = window.App.UI;
    if (kind === 'star') {
      var on = window.App.Data.toggleWatchlist(t);
      btn.classList.toggle('on', on);
      btn.textContent = on ? '★' : '☆';
      btn.setAttribute('aria-label', on ? 'Aus Watchlist entfernen' : 'Zur Watchlist');
      if (UI) UI.toast(on ? t + ' zur Watchlist hinzugefügt' : t + ' aus der Watchlist entfernt');
    } else if (kind === 'alarm') {
      close();
      window.App.Router.navigate('/watchlist/alerts');
      if (UI) UI.prefill({ 'al-in-ticker': t }, 'al-in-target');
    }
  }

  function handleKey(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); selectedIdx = Math.min(items.length - 1, selectedIdx + 1); renderResults(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); selectedIdx = Math.max(0, selectedIdx - 1); renderResults(); }
    else if (e.key === 'Enter') { e.preventDefault(); execute(selectedIdx); }
    else if (e.key === 'Escape') { close(); }
  }

  function execute(idx) {
    var item = items[idx];
    if (!item) {
      var q = (input && input.value || '').trim().toUpperCase();
      if (q && /^[A-Z0-9.\-^=]{1,12}$/.test(q)) { close(); window.App.Router.navigate('/stock/' + q + '/overview'); }
      return;
    }
    if (item.type === 'note') return;
    close();
    if (item.type === 'action') item.data.action();
    else if (item.type === 'stock') window.App.Router.navigate('/stock/' + item.data.ticker + '/overview');
  }

  function init() {
    document.addEventListener('keydown', function (e) {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        if (modal && modal.style.display === 'flex') close(); else open();
      }
    });
  }

  return { open: open, close: close, init: init };
})();