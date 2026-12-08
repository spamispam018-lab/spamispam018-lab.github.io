/**
 * js/premarket.js
 * US-Vorbörsenhandel-Indikator für deutsche Anleger.
 * Features: Futures, Volumen-Check, VWAP, 15-Min-RSI, Momentum-Warnung, Timer, Info-Popups.
 * NEU: Zeitfenster-Buttons (1T, 6h, 3h, 2h, 1h, 30m) für den Chart.
 */
window.App = window.App || {};

window.App.PreMarket = (function () {
  'use strict';

  var PROXY_URL = 'https://yahoo-proxy.spamispam018.workers.dev';
  // NEU: chartRange speichert den aktuell gewählten Zeitraum
  var state = { ticker: null, chartRange: '1d', chartMode: 'line', lastPrePoints: [], lastHLines: [], channel: false };

  var INFO_TEXTS = {
    nq: { 
      title: 'NASDAQ 100 Future', 
      text: 'Der NASDAQ-Future ist ein Terminkontrakt auf die 100 größten Technologie-Unternehmen der USA. Er läuft fast 24 Stunden am Tag und zeigt dir, wohin der Tech-Markt (und damit oft auch Aktien wie Apple, Google oder Netflix) tendiert, noch bevor die US-Börse öffnet.' 
    },
    es: { 
      title: 'S&P 500 Future', 
      text: 'Der S&P 500 Future bildet den breiten US-Markt ab (die 500 größten Unternehmen). Wenn dieser Future stark fällt, ist die allgemeine Marktstimmung schlecht (Panik). Steigt er, herrscht Zuversicht im gesamten Markt.' 
    },
    vol: { 
      title: 'Handelsvolumen', 
      text: 'Die Anzahl der gehandelten Aktien. Ist das Volumen im Vorbörsenhandel sehr niedrig, können einzelne große Orders den Kurs stark verzerren (Fakeout). Hohes Volumen bestätigt, dass die aktuelle Bewegung von vielen Marktteilnehmern getragen wird.' 
    },
    vwap: { 
      title: 'VWAP (Volume Weighted Average Price)', 
      text: 'Der volumengewichtete Durchschnittspreis. Das ist der Preis, den institutionelle Anleger (die "Großen") im Durchschnitt bezahlt haben. Liegt der aktuelle Kurs über dem VWAP, haben die Käufer die Kontrolle. Liegt er darunter, dominieren die Verkäufer.' 
    },
    rsi: { 
      title: 'RSI (Relative Strength Index)', 
      text: 'Misst die Stärke der letzten Kursbewegungen (hier auf 15-Minuten-Basis). Über 70 bedeutet "überkauft" (eine Pause oder Korrektur ist wahrscheinlich). Unter 30 bedeutet "überverkauft" (eine Erholung ist wahrscheinlich).' 
    },
    momentum: { 
      title: 'Kurzfrist-Momentum (15 Min)', 
      text: 'Zeigt dir, wie stark sich der Kurs in den letzten 15 Minuten verändert hat. So erkennst du plötzliche Trendumkehrungen, z.B. wenn der Kurs kurz vor der US-Eröffnung anfängt, stark zu fallen, obwohl er davor noch im Plus war.' 
    }
  };

  function isUsTicker(t) {
    return t && !/\.(DE|PA|AS|L|SW|MI|MC|T|TO|AX|CO)$/i.test(t);
  }

  function etHour() {
    var now = new Date();
    var s = now.toLocaleString('en-US', { timeZone: 'America/New_York', hour12: false });
    var m = s.match(/(\d+):(\d+):(\d+)/);
    return m ? parseInt(m[1], 10) + parseInt(m[2], 10) / 60 : 0;
  }

  function cetHour() {
    var now = new Date();
    var s = now.toLocaleString('en-US', { timeZone: 'Europe/Berlin', hour12: false });
    var m = s.match(/(\d+):(\d+):(\d+)/);
    return m ? parseInt(m[1], 10) + parseInt(m[2], 10) / 60 : 0;
  }

  function isWeekend() {
    var day = new Date().toLocaleString('en-US', { timeZone: 'Europe/Berlin', weekday: 'short' });
    return day === 'Sat' || day === 'Sun';
  }

  function isXetraOpen() {
    if (isWeekend()) return false;
    var h = cetHour();
    return h >= 9 && h < 17.5;
  }

  function fetchChart(ticker, withPrePost, range) {
    var url = PROXY_URL + '/?ticker=' + encodeURIComponent(ticker) +
              '&interval=1m&range=' + (range || '1d') +
              (withPrePost ? '&includePrePost=true' : '') +
              '&t=' + Date.now();
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  function extractSeries(data, fxToEur) {
    try {
      var result = data.chart.result[0];
      var ts = result.timestamp || [];
      var quote = result.indicators.quote[0];
      var closes = quote.close || [];
      var volumes = quote.volume || [];
      var pts = [];
      for (var i = 0; i < ts.length; i++) {
        if (closes[i] != null) {
          pts.push({ t: ts[i] * 1000, price: closes[i] * fxToEur, volume: volumes[i] || 0 });
        }
      }
      return { points: pts, meta: result.meta };
    } catch (e) { return { points: [], meta: {} }; }
  }

  function extractFutures(data) {
    try {
      var meta = data.chart.result[0].meta;
      var current = meta.regularMarketPrice;
      var prev = meta.chartPreviousClose || meta.previousClose || current;
      return { price: current, pct: ((current - prev) / prev) * 100 };
    } catch (e) { return { price: null, pct: null }; }
  }

  // US-Handelstag (Datum in New York) eines Zeitstempels
  function etDate(ms) {
    return new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  }

  function classifySession(ms) {
    var d = new Date(ms);
    var s = d.toLocaleString('en-US', { timeZone: 'America/New_York', hour12: false });
    var m = s.match(/(\d+):(\d+)/);
    if (!m) return 'closed';
    var h = parseInt(m[1], 10) + parseInt(m[2], 10) / 60;
    if (h >= 4 && h < 9.5) return 'pre';
    if (h >= 9.5 && h < 16) return 'regular';
    if (h >= 16 && h < 20) return 'post';
    return 'closed';
  }

  function getTimeInfo(targetHour, currentHour) {
    var isTomorrow = targetHour < currentHour;
    var diff = isTomorrow ? (targetHour + 24) - currentHour : targetHour - currentHour;
    var hh = Math.floor(diff);
    var mm = Math.round((diff - hh) * 60);
    var timeStr = hh + 'h ' + (mm < 10 ? '0' : '') + mm + 'min';
    var dayStr = isTomorrow ? ' (morgen)' : ' (heute)';
    var day = new Date().toLocaleString('en-US', { timeZone: 'Europe/Berlin', weekday: 'short' });
    if (day === 'Fri' && isTomorrow) dayStr = ' (Montag)';
    if (day === 'Sat') dayStr = ' (Montag)';
    if (day === 'Sun' && isTomorrow) dayStr = ' (Montag)';
    return timeStr + dayStr;
  }

  function fmt(v, d) {
    if (v == null || isNaN(v)) return '—';
    return window.App.Format.number(v, d === undefined ? 2 : d);
  }

  function computeSignal(preEur, currentEur) {
    if (!preEur || !currentEur) return null;
    var delta = (preEur / currentEur - 1) * 100;
    var dir = delta > 0.3 ? 'up' : delta < -0.3 ? 'down' : 'flat';
    var strength = Math.abs(delta) < 1 ? 'leicht' : Math.abs(delta) < 2.5 ? 'deutlich' : 'stark';
    return { delta: delta, direction: dir, strength: strength };
  }

  function computeMomentum(points) {
    if (!points || points.length < 5) return null;
    var now = Date.now();
    var cutoff = now - (15 * 60 * 1000); 
    var recent = points.filter(function(p) { return p.t >= cutoff; });
    if (recent.length < 3) return null; 
    
    var first = recent[0].price;
    var last = recent[recent.length - 1].price;
    var delta = ((last / first) - 1) * 100;
    
    return { delta: delta, dir: delta > 0.1 ? 'up' : delta < -0.1 ? 'down' : 'flat' };
  }

  function computeVwap(points) {
    var pv = 0, vol = 0;
    points.forEach(function(p) {
      if (p.price > 0 && p.volume > 0) {
        pv += p.price * p.volume;
        vol += p.volume;
      }
    });
    return vol > 0 ? (pv / vol) : null;
  }

  function computeRsi15m(points) {
    if (!points || points.length < 30) return null;
    
    var bars15 = [];
    var currentBar = [];
    for (var i = 0; i < points.length; i++) {
      currentBar.push(points[i]);
      if (currentBar.length === 15) {
        bars15.push(currentBar[currentBar.length - 1].price);
        currentBar = [];
      }
    }
    if (currentBar.length > 0) bars15.push(currentBar[currentBar.length - 1].price);
    if (bars15.length < 15) return null; 

    var gains = 0, losses = 0;
    for (var i = 1; i <= 14; i++) {
      var diff = bars15[i] - bars15[i-1];
      if (diff >= 0) gains += diff;
      else losses -= diff;
    }
    var avgGain = gains / 14;
    var avgLoss = losses / 14;

    for (var i = 15; i < bars15.length; i++) {
      var diff = bars15[i] - bars15[i-1];
      var g = diff > 0 ? diff : 0;
      var l = diff < 0 ? -diff : 0;
      avgGain = (avgGain * 13 + g) / 14;
      avgLoss = (avgLoss * 13 + l) / 14;
    }
    
    if (avgLoss === 0) return 100;
    var rs = avgGain / avgLoss;
    return 100 - (100 / (1 + rs));
  }

  function render(container, stock) {
    if (!container || !stock) return;
    var ticker = (stock.ticker || '').toUpperCase();
    state.ticker = ticker;
    state.chartRange = '1d'; // Bei jedem neuen Aufruf auf 1T zurücksetzen

    if (!isUsTicker(ticker)) {
      container.innerHTML = '' +
        '<div class="card" style="padding: 16px; text-align: center; background: var(--bg-secondary);">' +
          '<div style="font-size: 1.1rem; margin-bottom: 6px;">🇪🇺</div>' +
          '<div style="font-size: 0.85rem; font-weight: 600; color: var(--text-dim); margin-bottom: 4px;">Europäische Aktie</div>' +
          '<div style="font-size: 0.75rem; color: var(--text-muted);">Für <b>' + ticker + '</b> gibt es keinen US-Vorbörsenhandel. Die Karte ist nur für US-Ticker (z.B. NVDA, AAPL) verfügbar.</div>' +
        '</div>';
      return;
    }

    container.innerHTML = buildShell(ticker);
    bindEvents(container, ticker, stock);
    bindPills(container);
    refresh(container, ticker, stock);
  }

  function buildShell(ticker) {
    return '' +
      '<div class="card" id="pm-card">' +
        '<div class="card-header-dotted">' +
          '<span class="card-title">🇺🇸 US-Vorbörse · ' + ticker + '</span>' +
          '<span id="pm-session-badge" class="period-tag">—</span>' +
        '</div>' +
        
        '<div id="pm-futures" style="display:flex; justify-content:space-between; font-size:0.75rem; font-weight:600; background:var(--bg-tertiary); padding:6px 10px; border-radius:var(--radius-sm); margin-bottom:10px;">' +
          '<span id="fut-nq" data-pm-info="nq" style="cursor:pointer;" title="Info anzeigen">NASDAQ: —</span>' +
          '<span id="fut-es" data-pm-info="es" style="cursor:pointer;" title="Info anzeigen">S&P 500: —</span>' +
        '</div>' +

        '<div id="pm-status" style="font-size:0.78rem;color:var(--text-dim);">Lade Daten…</div>' +
        '<div id="pm-signal" style="margin:10px 0;"></div>' +
        
        '<div id="pm-indicators" style="display:none; grid-template-columns: 1fr 1fr 1fr; gap: 8px; margin-bottom: 10px;"></div>' +

        '<div id="pm-momentum"></div>' +
        '<div style="height:140px;position:relative;margin-top:6px;">' +
          '<canvas id="pm-canvas" style="width:100%;height:100%;"></canvas>' +
        '</div>' +
        
        // NEU: Die Zeitfenster-Buttons unter dem Chart
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin:8px 0 4px;">' +
          '<span style="font-size:0.72rem;color:var(--text-dim);font-weight:600;">Ansicht</span>' +
          '<div class="pill-group" id="pm-chartmode">' +
            '<button class="pill-btn' + (state.chartMode === 'line' ? ' active' : '') + '" data-pm-mode="line">Kurs</button>' +
            '<button class="pill-btn' + (state.chartMode === 'candle' ? ' active' : '') + '" data-pm-mode="candle">Kerzen</button>' +
          '</div></div>' +
        '<div class="pill-group" id="pm-range-pills" style="margin-top: 10px; justify-content: center; display: flex;">' +
          '<button class="pill-btn active" data-pm-range="1d">1T</button>' +
          '<button class="pill-btn" data-pm-range="6h">6h</button>' +
          '<button class="pill-btn" data-pm-range="3h">3h</button>' +
          '<button class="pill-btn" data-pm-range="2h">2h</button>' +
          '<button class="pill-btn" data-pm-range="1h">1h</button>' +
          '<button class="pill-btn" data-pm-range="30m">30m</button>' +
        '</div>' +
        '<div style="display:flex;justify-content:center;margin-top:8px;">' +
          '<button class="pill-btn" id="pm-channel-btn">📐 Trendkanal</button>' +
        '</div>' +
        '<div id="pm-channel-info" style="display:none;font-size:0.72rem;color:var(--text-dim);margin-top:8px;line-height:1.5;text-align:center;"></div>' +

        '<div id="pm-times" style="margin-top:10px;font-size:0.72rem;color:var(--text-dim);line-height:1.6;"></div>' +
        '<div style="margin-top:12px;display:flex;gap:8px;">' +
          '<button class="chip-btn active" id="pm-refresh" style="flex:1;justify-content:center;height:38px;">🔄 Jetzt aktualisieren</button>' +
        '</div>' +
        '<div id="pm-info" style="font-size:0.68rem;color:var(--text-dim);margin-top:10px;line-height:1.5;"></div>' +
      '</div>' +
      
      '<div id="pm-info-modal-backdrop" style="display:none; position:fixed; inset:0; background:rgba(0,0,0,0.5); z-index:9998;" onclick="this.style.display=\'none\'; document.getElementById(\'pm-info-modal\').style.display=\'none\';"></div>' +
      '<div id="pm-info-modal" style="display:none; position:fixed; top:50%; left:50%; transform:translate(-50%, -50%); z-index:9999; background:var(--bg-card); border:1px solid var(--border-color); border-radius:var(--radius-lg); padding:20px; width:90%; max-width:400px; box-shadow:0 10px 30px rgba(0,0,0,0.5);">' +
        '<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">' +
          '<h3 id="pm-info-title" style="font-size:1.1rem; font-weight:700; color:var(--text-main); margin:0;">Titel</h3>' +
          '<button id="pm-info-close" style="background:none; border:none; color:var(--text-dim); font-size:1.5rem; cursor:pointer; padding:0 5px;">&times;</button>' +
        '</div>' +
        '<div id="pm-info-text" style="font-size:0.85rem; color:var(--text-muted); line-height:1.5;">Text</div>' +
      '</div>';
  }

  function bindEvents(container, ticker, stock) {
    var btn = container.querySelector('#pm-refresh');
    if (btn) btn.onclick = function () { 
      btn.innerHTML = '<div class="spinner" style="width: 14px; height: 14px; border-width: 2px; display: inline-block; vertical-align: middle; margin-right: 6px;"></div> Lädt...';
      btn.style.opacity = '0.7';
      btn.disabled = true;
      
      refresh(container, ticker, stock).then(function() {
        btn.innerHTML = '🔄 Jetzt aktualisieren';
        btn.style.opacity = '1';
        btn.disabled = false;
      });
    };

    function openModal(key) {
      var data = INFO_TEXTS[key];
      if (!data) return;
      document.getElementById('pm-info-title').textContent = data.title;
      document.getElementById('pm-info-text').textContent = data.text;
      document.getElementById('pm-info-modal-backdrop').style.display = 'block';
      document.getElementById('pm-info-modal').style.display = 'block';
    }

    container.addEventListener('click', function(e) {
      var target = e.target.closest('[data-pm-info]');
      if (target) {
        e.stopPropagation();
        openModal(target.getAttribute('data-pm-info'));
      }
    });

    var closeBtn = container.querySelector('#pm-info-close');
    if (closeBtn) {
      closeBtn.onclick = function() {
        container.querySelector('#pm-info-modal-backdrop').style.display = 'none';
        container.querySelector('#pm-info-modal').style.display = 'none';
      };
    }
  }

  function refresh(container, ticker, stock) {
    var statusEl = container.querySelector('#pm-status');
    if (statusEl) statusEl.textContent = 'Rufe Daten ab…';

    return Promise.all([
      fetchChart(ticker, true, '5d'),
      fetchChart('EURUSD=X', false),
      fetchChart('NQ=F', false),
      fetchChart('ES=F', false)
    ]).then(function (res) {
      // Deutscher Live-Kurs (Xetra/Frankfurt/Stuttgart/Berlin) als Vergleichsbasis
      var fx = 1.09;
      try { fx = res[1].chart.result[0].meta.regularMarketPrice; } catch (e) {}
      var us = extractSeries(res[0], fx > 0 ? 1 / fx : 0.92).points;
      var refEur = us.length ? us[us.length - 1].price : null;
      var dePromise = (window.App.Live && window.App.Live.fetchGermanQuote)
        ? Promise.race([
            window.App.Live.fetchGermanQuote(ticker, refEur).catch(function () { return null; }),
            new Promise(function (resolve) { setTimeout(function () { resolve(null); }, 4000); })
          ])
        : Promise.resolve(null);
      return dePromise.then(function (de) {
        renderData(container, ticker, stock, res[0], res[1], res[2], res[3], de);
      });
    }).catch(function (err) {
      if (statusEl) statusEl.innerHTML =
        '<span style="color:var(--bearish);">Fehler: ' + (err.message || err) + '</span>' +
        '<div style="font-size:0.7rem;margin-top:4px;">Prüfe den Proxy oder versuche es später erneut.</div>';
    });
  }

  function renderData(container, ticker, stock, preData, fxData, nqData, esData, deQuote) {
    var fx = 1.09;
    try { fx = fxData.chart.result[0].meta.regularMarketPrice; } catch(e){}
    var usdToEur = fx > 0 ? 1 / fx : 0.92;

    var preSeries = extractSeries(preData, usdToEur);
    var currentPriceEur = (stock.quote && stock.quote.price) || 0;

    var allPoints = preSeries.points || [];
    var lastDay = allPoints.length ? etDate(allPoints[allPoints.length - 1].t) : null;
    // Kennzahlen (Volumen, VWAP, RSI, Momentum) nur vom aktuellen Handelstag, der Chart zeigt mehrere Tage
    var prePoints = allPoints.filter(function (p) { return etDate(p.t) === lastDay; });
    var lastPre = prePoints.length ? prePoints[prePoints.length - 1] : null;

    // Vergleichsbasis: echter deutscher Kurs; Fallback = letzter Kurs der App
    var germanNow = (deQuote && deQuote.price > 0) ? deQuote.price : currentPriceEur;
    var deLabel = deQuote
      ? 'Deutscher Kurs (' + deQuote.venue + ', ' + new Date(deQuote.t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) + ')'
      : 'letzter Kurs in der App';
    var deStale = deQuote && (Date.now() - deQuote.t > 3 * 3600 * 1000);
    var xetraOpen = isXetraOpen();

    // Futures rendern
    var nq = extractFutures(nqData);
    var es = extractFutures(esData);
    var futNqEl = container.querySelector('#fut-nq');
    var futEsEl = container.querySelector('#fut-es');
    if (futNqEl) {
      futNqEl.innerHTML = 'NASDAQ: <span style="color:' + (nq.pct >= 0 ? 'var(--bullish)' : 'var(--bearish)') + ';">' + (nq.pct >= 0 ? '+' : '') + fmt(nq.pct) + '%</span>';
    }
    if (futEsEl) {
      futEsEl.innerHTML = 'S&P 500: <span style="color:' + (es.pct >= 0 ? 'var(--bullish)' : 'var(--bearish)') + ';">' + (es.pct >= 0 ? '+' : '') + fmt(es.pct) + '%</span>';
    }

    var session = lastPre ? classifySession(lastPre.t) : 'closed';
    var sessionBadge = container.querySelector('#pm-session-badge');
    if (sessionBadge) {
      sessionBadge.textContent = session === 'pre' ? 'Vorbörse läuft' :
                                 session === 'regular' ? 'US-Handel läuft' :
                                 session === 'post' ? 'Nachbörse' : 'geschlossen';
      sessionBadge.style.background = session === 'pre' ? 'var(--tag-yellow-bg)' :
                                       session === 'regular' ? 'var(--bullish-bg)' :
                                       session === 'post' ? 'var(--bg-tertiary)' : 'var(--bg-tertiary)';
      sessionBadge.style.color = session === 'pre' ? 'var(--tag-yellow)' :
                                  session === 'regular' ? 'var(--bullish)' : 'var(--text-dim)';
    }

    var statusEl = container.querySelector('#pm-status');
    if (statusEl) {
      if (lastPre) {
        var labelText = session === 'pre' ? 'Letzter Vorbörsenkurs' : (session === 'regular' ? 'Letzter US-Kurs' : 'Letzter Nachbörsenkurs');
        statusEl.innerHTML = labelText + ': <strong>' +
          window.App.Format.currency(lastPre.price, 'EUR') + '</strong>' +
          ' um ' + new Date(lastPre.t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
      } else {
        statusEl.textContent = 'Keine Daten – Börse geschlossen oder noch keine Trades.';
      }
    }

    var indEl = container.querySelector('#pm-indicators');
    // FIX: Anzeige erzwingen, wenn Daten vorhanden sind
    if (indEl && prePoints.length > 0) {
      var totalVol = prePoints.reduce(function(sum, p) { return sum + p.volume; }, 0);
      var vwap = computeVwap(prePoints);
      var rsi15 = computeRsi15m(prePoints);

      var isHighVol = totalVol > 500000; 
      var volStr = totalVol > 1000000 ? (totalVol/1000000).toFixed(2)+'M' : (totalVol/1000).toFixed(0)+'k';
      var volColor = isHighVol ? 'var(--tag-yellow)' : 'var(--text-main)';
      var rsiColor = rsi15 >= 70 ? 'var(--bearish)' : rsi15 <= 30 ? 'var(--bullish)' : 'var(--text-main)';
      
      indEl.style.display = 'grid';
      indEl.innerHTML = 
        '<div data-pm-info="vol" style="cursor:pointer; background:var(--bg-secondary); padding:6px; border-radius:4px; text-align:center;">' +
          '<div style="font-size:0.6rem; color:var(--text-dim);">Volumen</div>' +
          '<div style="font-weight:700; font-size:0.8rem; color:' + volColor + ';">' + volStr + '</div>' +
        '</div>' +
        '<div data-pm-info="vwap" style="cursor:pointer; background:var(--bg-secondary); padding:6px; border-radius:4px; text-align:center;">' +
          '<div style="font-size:0.6rem; color:var(--text-dim);">VWAP</div>' +
          '<div style="font-weight:700; font-size:0.8rem; color:#3b82f6;">' + (vwap ? window.App.Format.currency(vwap, 'EUR', 2) : '—') + '</div>' +
        '</div>' +
        '<div data-pm-info="rsi" style="cursor:pointer; background:var(--bg-secondary); padding:6px; border-radius:4px; text-align:center;">' +
          '<div style="font-size:0.6rem; color:var(--text-dim);">RSI (15m)</div>' +
          '<div style="font-weight:700; font-size:0.8rem; color:' + rsiColor + ';">' + (rsi15 ? fmt(rsi15, 0) : '—') + '</div>' +
        '</div>';
    } else if (indEl) {
      indEl.style.display = 'none';
    }

    var signalEl = container.querySelector('#pm-signal');
    if (signalEl) {
      var signal = computeSignal(lastPre ? lastPre.price : null, germanNow);
      if (!signal) {
        signalEl.innerHTML = '<div style="font-size:0.78rem;color:var(--text-dim);">Kein Signal berechenbar.</div>';
      } else {
        var isUp = signal.direction === 'up';
        var isFlat = signal.direction === 'flat';
        var color = isFlat ? 'var(--tag-yellow)' : (isUp ? 'var(--bullish)' : 'var(--bearish)');
        var arrow = isFlat ? '→' : (isUp ? '▲' : '▼');
        
        var sessionName = session === 'pre' ? 'Vorbörse' : 'US-Handel';
        var text = isFlat
          ? 'Seitwärts – kein klarer Vorsprung'
          : (isUp
              ? sessionName + ' ' + signal.strength + ' über deutschem Kurs – deutscher Kurs könnte steigen'
              : sessionName + ' ' + signal.strength + ' unter deutschem Kurs – deutscher Kurs könnte fallen');

        signalEl.innerHTML = '' +
          '<div style="display:flex;align-items:center;gap:10px;padding:10px 12px;background:var(--bg-secondary);border-radius:var(--radius-sm);border-left:3px solid ' + color + ';">' +
            '<div style="font-size:1.4rem;color:' + color + ';font-weight:800;">' + arrow + '</div>' +
            '<div style="flex:1;">' +
              '<div style="font-weight:700;color:' + color + ';font-size:0.92rem;">' +
                (signal.delta >= 0 ? '+' : '') + fmt(signal.delta) + ' %' +
              '</div>' +
              '<div style="font-size:0.72rem;color:var(--text-muted);line-height:1.4;">' + text + '</div>' +
            '</div>' +
          '</div>';
      }
    }

    var dirEl = container.querySelector('#pm-direction');
    if (!dirEl) {
      dirEl = document.createElement('div');
      dirEl.id = 'pm-direction';
      dirEl.style.cssText = 'margin:8px 0;font-size:0.78rem;';
      var momBox = container.querySelector('#pm-momentum');
      if (momBox && momBox.parentNode) momBox.parentNode.insertBefore(dirEl, momBox.nextSibling);
    }
    var momEl = container.querySelector('#pm-momentum');
    // FIX: Anzeige erzwingen, wenn Daten vorhanden sind
    if (momEl) {
      var mom = computeMomentum(prePoints);
      // Einfache Richtung aus den letzten Kerzen
      var dirHtml = '';
      if (prePoints.length >= 8) {
        var recent = prePoints.slice(-12);
        var ups = 0, downs = 0;
        for (var i = 1; i < recent.length; i++) {
          if (recent[i].price > recent[i-1].price) ups++;
          else if (recent[i].price < recent[i-1].price) downs++;
        }
        var last = recent[recent.length-1].price;
        var first = recent[0].price;
        var chg = (last / first - 1) * 100;
        var bias = 'neutral';
        if (ups > downs + 2 && chg > 0.1) bias = 'bull';
        else if (downs > ups + 2 && chg < -0.1) bias = 'bear';
        var col = bias === 'bull' ? '#22c55e' : bias === 'bear' ? '#ef4444' : '#94a3b8';
        var label = bias === 'bull' ? 'Aufwärts' : bias === 'bear' ? 'Abwärts' : 'Seitwärts';
        dirHtml = '<div style="display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:10px;background:' + col + '22;color:' + col + ';border:1px solid ' + col + '55;font-weight:700;">' +
          label + ' · ' + (chg >= 0 ? '+' : '') + chg.toFixed(2) + ' % (letzte Kerzen)</div>';
      }
      if (dirEl) dirEl.innerHTML = dirHtml;
      if (mom && prePoints.length > 0) {
        var isDangerZone = (cetHour() >= 15.0 && cetHour() <= 15.5); 
        
        if (mom.dir === 'down') {
          var alertColor = isDangerZone ? 'var(--bearish)' : 'var(--tag-yellow)';
          var alertBg = isDangerZone ? 'rgba(239, 68, 68, 0.1)' : 'rgba(245, 158, 11, 0.05)';
          var alertTitle = isDangerZone ? '⚠️ Achtung: Kurs dreht kurz vor US-Open!' : '📉 Kurs dreht nach unten';
          var alertText = isDangerZone 
            ? 'Der Preis fällt (' + fmt(mom.delta) + '% in 15 Min). Wenn du verkaufen willst, solltest du das jetzt tun.'
            : 'Der Kurs verliert an Momentum (' + fmt(mom.delta) + '% in 15 Min).';

          momEl.innerHTML = '<div data-pm-info="momentum" style="cursor:pointer; padding:10px; background:' + alertBg + '; border-left:3px solid ' + alertColor + '; border-radius:4px; margin-top:8px;">' +
            '<div style="font-weight:700; color:' + alertColor + '; font-size:0.8rem;">' + alertTitle + '</div>' +
            '<div style="font-size:0.72rem; color:var(--text-muted); margin-top:2px; line-height:1.4;">' + alertText + '</div></div>';
        } else if (mom.dir === 'up') {
          momEl.innerHTML = '<div data-pm-info="momentum" style="cursor:pointer; font-size:0.72rem; color:var(--bullish); text-align:center; margin-top:6px; font-weight:600;">📈 Momentum: +' + fmt(mom.delta) + '% (letzte 15 Min)</div>';
        } else {
          momEl.innerHTML = '<div data-pm-info="momentum" style="cursor:pointer; font-size:0.72rem; color:var(--text-muted); text-align:center; margin-top:6px;">➡️ Momentum: seitwärts (letzte 15 Min)</div>';
        }
      } else {
        momEl.innerHTML = '';
      }
    }

    var timesEl = container.querySelector('#pm-times');
    if (timesEl) {
      var xetraTimeStr = '';
      if (xetraOpen) {
        xetraTimeStr = '⏱️ Xetra schließt in <strong>' + getTimeInfo(17.5, cetHour()) + '</strong> (17:30 CET)<br>';
      } else {
        xetraTimeStr = '⏱️ Xetra öffnet in <strong>' + getTimeInfo(9, cetHour()) + '</strong> (09:00 CET)<br>';
      }

      timesEl.innerHTML =
        '⏱️ US-Open in <strong>' + getTimeInfo(9.5, etHour()) + '</strong> (15:30 CET)<br>' +
        '⏱️ US-Close in <strong>' + getTimeInfo(16, etHour()) + '</strong> (22:00 CET)<br>' +
        '⏱️ Trade Republic (23:00) in <strong>' + getTimeInfo(23, cetHour()) + '</strong><br>' +
        xetraTimeStr;
    }

    var infoEl = container.querySelector('#pm-info');
    if (infoEl) {
      var xetraLabel = xetraOpen 
        ? '<strong style="color:var(--bullish);">Xetra ist geöffnet</strong>' 
        : '<strong style="color:var(--text-dim);">Xetra ist geschlossen</strong>';

      infoEl.innerHTML = 'Vergleich: ' + (session === 'pre' ? 'US-Vorbörse' : 'US-Handel') + ' in EUR vs. ' + deLabel + ' (' +
        window.App.Format.currency(germanNow, 'EUR') + '). ' + xetraLabel + '. ' +
        (deQuote ? '' : 'Für diese Aktie wurde kein deutscher Handelsplatz gefunden' +
          (function () {
            if (!window.App.Live) return ' (js/live-prices.js ist nicht geladen)';
            if (!window.App.Live.fetchGermanQuote) return ' (live-prices.js ist veraltet)';
            var d = window.App.Live.debugDe && window.App.Live.debugDe[String(ticker).toUpperCase()];
            return d && d.length ? ' (' + d.slice(0, 5).join('; ') + ')' : ' (keine Abfrage erfolgt)';
          })() + '. ') +
        (deStale ? '<span style="color:var(--tag-yellow);">Der deutsche Kurs ist älter als 3 Stunden – dort wird gerade kaum gehandelt.</span> ' : '') +
        'Der Pfeil zeigt, in welche Richtung der deutsche Kurs tendiert.';
    }

    var hLines = [{
      value: germanNow,
      color: '#f59e0b',
      width: 2,
      label: (deQuote ? 'DE-Kurs ' : 'App-Kurs ') + window.App.Format.currency(germanNow, 'EUR', 2),
      dashed: true
    }];
    
    // FIX: VWAP-Linie immer zeichnen, wenn Datenpunkte da sind
    if (prePoints.length > 0) {
      var vwapVal = computeVwap(prePoints);
      if (vwapVal) {
        hLines.push({
          value: vwapVal,
          color: '#3b82f6', 
          width: 1.5,
          label: 'VWAP ' + window.App.Format.currency(vwapVal, 'EUR', 2),
          dashed: false 
        });
      }
    }

    // NEU: Daten und Linien im State speichern für den Intervall-Wechsel
    state.lastPrePoints = allPoints;
    state.lastHLines = hLines;

    bindPills(container);
    drawChart(container, state.lastPrePoints, state.lastHLines);
  }

  // Zeitfenster-Buttons (1T, 6h, 3h, 2h, 1h, 30m): auch vor dem Laden der Daten klickbar
  function bindPills(container) {
    var chBtn = container.querySelector('#pm-channel-btn');
    if (chBtn) {
      chBtn.classList.toggle('active', !!state.channel);
      chBtn.onclick = function () {
        state.channel = !state.channel;
        chBtn.classList.toggle('active', state.channel);
        if (state.lastPrePoints && state.lastPrePoints.length) {
          drawChart(container, state.lastPrePoints, state.lastHLines);
        }
      };
    }
    container.querySelectorAll('[data-pm-mode]').forEach(function (b) {
      b.onclick = function () {
        state.chartMode = b.getAttribute('data-pm-mode');
        container.querySelectorAll('[data-pm-mode]').forEach(function (x) { x.classList.toggle('active', x === b); });
        if (state.lastPrePoints) drawChart(container, state.lastPrePoints, state.lastHLines);
      };
    });
    var pills = container.querySelectorAll('[data-pm-range]');
    pills.forEach(function (pill) {
      pill.classList.toggle('active', pill.getAttribute('data-pm-range') === state.chartRange);
      pill.onclick = function () {
        state.chartRange = pill.getAttribute('data-pm-range');
        pills.forEach(function (p) { p.classList.remove('active'); });
        pill.classList.add('active');
        if (state.lastPrePoints && state.lastPrePoints.length) {
          drawChart(container, state.lastPrePoints, state.lastHLines);
        }
      };
    });
  }

  function drawCandles(cv, points, range) {
    if (!cv || !points.length) return;
    var dpr = window.devicePixelRatio || 1;
    var W = cv.clientWidth || 320, H = cv.clientHeight || 180;
    cv.width = W * dpr; cv.height = H * dpr;
    var g = cv.getContext('2d');
    g.scale(dpr, dpr);

    // Aggressivere Buckets für kurze Zeiträume
    var bucketMs = 60000;
    if (range === '30m') bucketMs = 5 * 60000;
    else if (range === '1h') bucketMs = 5 * 60000;
    else if (range === '2h') bucketMs = 10 * 60000;
    else if (range === '3h' || range === '6h') bucketMs = 15 * 60000;
    else if (range === '1d') bucketMs = 30 * 60000;

    var candles = [], bucket = null;
    points.forEach(function (p) {
      var b = Math.floor(p.t / bucketMs);
      if (!bucket || bucket.b !== b) {
        if (bucket) candles.push(bucket);
        bucket = { b: b, t: p.t, o: p.price, h: p.price, l: p.price, c: p.price };
      } else {
        bucket.h = Math.max(bucket.h, p.price);
        bucket.l = Math.min(bucket.l, p.price);
        bucket.c = p.price;
      }
    });
    if (bucket) candles.push(bucket);
    if (!candles.length) return;

    var prices = candles.flatMap(function (c) { return [c.h, c.l]; });
    var mn = Math.min.apply(null, prices), mx = Math.max.apply(null, prices);
    var pad = Math.max((mx - mn) * 0.08, 0.5);
    mn -= pad; mx += pad;
    function y(v) { return 10 + (1 - (v - mn) / (mx - mn)) * (H - 35); }
    var usable = W - 24;
    var candleW = Math.max(4, Math.min(14, usable / Math.max(1, candles.length) * 0.55));

    candles.forEach(function (cd, i) {
      var xx = 12 + (i + 0.5) / candles.length * usable;
      var up = cd.c >= cd.o;
      g.strokeStyle = up ? '#22c55e' : '#ef4444';
      g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(xx, y(cd.h)); g.lineTo(xx, y(cd.l)); g.stroke();
      g.fillStyle = up ? '#22c55e' : '#ef4444';
      var top = Math.min(y(cd.o), y(cd.c));
      var bodyH = Math.max(4, Math.abs(y(cd.o) - y(cd.c)));
      g.fillRect(xx - candleW / 2, top, candleW, bodyH);
    });
  }

  function drawChart(container, points, hLines) {
    var canvas = container.querySelector('#pm-canvas');
    if (!canvas) return;
    if (state.chartMode === 'candle') {
      var sess = points.filter(function (p) {
        var s0 = classifySession(p.t);
        return s0 === 'pre' || s0 === 'post' || s0 === 'regular';
      });
      var WIN = { '1d': 960, '6h': 360, '3h': 180, '2h': 120, '1h': 60, '30m': 30 };
      var nWin = WIN[state.chartRange] || 960;
      var filtered = sess.length > nWin ? sess.slice(sess.length - nWin) : sess;
      drawCandles(canvas, filtered, state.chartRange);
      return;
    }

    // Zeitfenster zählt Handelsminuten (nicht Uhrzeit): Nachts ist der US-Handel zu, sonst wären 2h/3h/6h am frühen
    // Morgen identisch. So reicht das Fenster bei Bedarf in den Vortag (Nachbörse/Handel) zurück.
    var sess = points.filter(function (p) {
      var s0 = classifySession(p.t);
      return s0 === 'pre' || s0 === 'post' || s0 === 'regular';
    });
    var WIN = { '1d': 960, '6h': 360, '3h': 180, '2h': 120, '1h': 60, '30m': 30 };
    var nWin = WIN[state.chartRange] || 960;
    var filtered = sess.length > nWin ? sess.slice(sess.length - nWin) : sess;
    var note = container.querySelector('#pm-range-note');
    if (!note) {
      note = document.createElement('div');
      note.id = 'pm-range-note';
      note.style.cssText = 'font-size:0.68rem;color:var(--text-dim);text-align:center;margin-top:6px;';
      var pg = container.querySelector('#pm-range-pills');
      if (pg && pg.parentNode) pg.parentNode.insertBefore(note, pg.nextSibling); else canvas.parentElement.appendChild(note);
    }
    var spansDays = filtered.length > 1 && etDate(filtered[0].t) !== etDate(filtered[filtered.length - 1].t);
    note.textContent = spansDays ? 'Das Fenster reicht in den Vortag zurück, weil heute noch nicht genug Handelsminuten vorliegen.' : '';

    if (filtered.length < 2) {
      var g = canvas.getContext('2d');
      var W = canvas.parentElement.clientWidth;
      canvas.width = W; canvas.height = 140;
      g.fillStyle = '#64748b';
      g.font = '12px sans-serif';
      g.textAlign = 'center';
      g.fillText('Zu wenige Daten für diesen Zeitraum.', W / 2, 70);
      return;
    }

    var multiDay = etDate(filtered[0].t) !== etDate(filtered[filtered.length - 1].t);
    var labels = filtered.map(function (p) {
      var d = new Date(p.t);
      var hm = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
      return multiDay ? d.toLocaleDateString('de-DE', { weekday: 'short' }) + ' ' + hm : hm;
    });
    var values = filtered.map(function (p) { return p.price; });

    // Trendkanal: lineare Regression über das sichtbare Fenster, Band = ±2 Standardabweichungen der Abweichungen
    var overlays = [];
    var chInfo = container.querySelector('#pm-channel-info');
    if (state.channel && values.length >= 10) {
      var nV = values.length, mxI = (nV - 1) / 2, myV = 0, i2;
      for (i2 = 0; i2 < nV; i2++) myV += values[i2];
      myV /= nV;
      var sxy = 0, sxx = 0;
      for (i2 = 0; i2 < nV; i2++) { sxy += (i2 - mxI) * (values[i2] - myV); sxx += (i2 - mxI) * (i2 - mxI); }
      var slope = sxy / sxx, icpt = myV - slope * mxI, sq = 0;
      for (i2 = 0; i2 < nV; i2++) sq += Math.pow(values[i2] - (icpt + slope * i2), 2);
      var sd = Math.sqrt(sq / Math.max(1, nV - 2));
      var mid = [], up = [], lo = [];
      for (i2 = 0; i2 < nV; i2++) { var base = icpt + slope * i2; mid.push(base); up.push(base + 2 * sd); lo.push(base - 2 * sd); }
      overlays = [
        { values: up,  color: 'rgba(250,204,21,.85)', dashed: false, width: 1.2 },
        { values: lo,  color: 'rgba(250,204,21,.85)', dashed: false, width: 1.2 },
        { values: mid, color: 'rgba(250,204,21,.6)',  dashed: true,  width: 1 }
      ];
      if (chInfo) {
        var lastV = values[nV - 1], width = up[nV - 1] - lo[nV - 1];
        var pos = width > 0 ? Math.max(0, Math.min(100, ((lastV - lo[nV - 1]) / width) * 100)) : 50;
        var minutes = Math.max(1, Math.round((filtered[nV - 1].t - filtered[0].t) / 60000));
        var perH = (slope * 60 / (nV > 1 ? (minutes / (nV - 1)) : 1)) / mid[0] * 100;
        var zone = pos >= 80 ? 'oberer Rand' : pos <= 20 ? 'unterer Rand' : 'Mitte';
        chInfo.style.display = 'block';
        chInfo.textContent = 'Trendkanal (Regression, ±2σ): Trend ' + (perH >= 0 ? '+' : '') + perH.toFixed(2).replace('.', ',') +
          ' % pro Stunde · Kurs im Kanal: ' + zone + ' (' + Math.round(pos) + ' %)';
      }
    } else if (chInfo) {
      chInfo.style.display = state.channel ? 'block' : 'none';
      chInfo.textContent = state.channel ? 'Zu wenig Datenpunkte für einen Trendkanal.' : '';
    }

    window.App.Charts.renderLineChart(canvas, {
      labels: labels,
      values: values,
      formatY: function (v) { return window.App.Format.currency(v, 'EUR', 2); },
      horizontalLines: hLines,
      overlays: overlays
    });
  }

  function stopAutoRefresh() { /* Kein Timer mehr vorhanden */ }

  return {
    render: render, stopAutoRefresh: stopAutoRefresh,
    // von der Live-Signale-Karte mitgenutzt
    fetchChart: fetchChart, extractSeries: extractSeries, classifySession: classifySession, etDate: etDate, isUsTicker: isUsTicker
  };
})();