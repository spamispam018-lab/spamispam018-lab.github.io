/**
 * js/stock-chart.js
 * Chart-Analyse-Tab.
 * NEU: Automatischer Wechsel auf KUV (Kurs-Umsatz-Verhältnis), wenn das Unternehmen Verluste schreibt.
 * NEU: Rolling VWAP mit wählbarer Spanne (Aus, 20T, 50T, 200T).
 */
window.App = window.App || {};

window.App.StockChart = (function () {
  'use strict';

  var currentPeriod = '1Y';
  var candleWeeks = 52;                 // Zeitraum in Wochen (26 / 52 / 104), auch für Tageskerzen
  var candleMode = 'W';                 // 'D' = Tageskerzen, 'W' = Wochenkerzen
  try { var cm0 = localStorage.getItem('chart_candle_mode_v1'); candleMode = cm0 === 'D' || cm0 === 'I' ? cm0 : 'W'; } catch (e) {}
  var intraRange = '6h';
  var minConf = 0;                      // Mindest-Trefferquote für angezeigte Muster in % (0 = alle)
  try { var mc = localStorage.getItem('chart_min_hit_v1'); if (mc) minConf = parseInt(mc, 10) || 0; } catch (e) {}
  // intraRange: '30m', '1h', '3h', '6h', 'all' – nur für Heute
  try { var ir = localStorage.getItem('chart_intra_range_v1'); if (ir) intraRange = ir; } catch (e) {}
  var intraTimer = 0;
  var dailyCache = {};                  // Ticker -> { at, candles } (echte Tageskerzen vom Kurs-Proxy)
  var PROXY = 'https://yahoo-proxy.spamispam018.workers.dev';
  var vwapWindow = 20; // 0 = Aus, sonst Anzahl Handelstage (z. B. 20, 50, 200)
  var emaPair = '12-26'; // 'schnell-langsam' in Handelstagen

  var COLORS = {
    price: '#818cf8',
    sma50: '#f59e0b',
    sma200: '#ec4899',
    vwap: '#06b6d4',
    emaFast: '#34d399',
    emaSlow: '#60a5fa',
    rsi: '#818cf8',
    macd: '#818cf8',
    signal: '#f59e0b',
    bull: 'var(--bullish)',
    bear: 'var(--bearish)',
    neutral: '#f59e0b'
  };

  function sma(values, n) {
    var out = [], sum = 0;
    for (var i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= n) sum -= values[i - n];
      out.push(i >= n - 1 ? sum / n : null);
    }
    return out;
  }

  function rollingVwap(hist, n) {
    if (!n || n <= 0) return hist.map(function () { return null; });
    var out = [];
    var sumPV = 0;
    var sumV = 0;
    var pvArr = [];
    var vArr = [];

    for (var i = 0; i < hist.length; i++) {
      var p = hist[i];
      var typicalPrice = (p.high && p.low && p.close)
        ? (p.high + p.low + p.close) / 3
        : p.close;
      var vol = (p.volume && p.volume > 0) ? p.volume : 0;
      var pv = typicalPrice * vol;

      pvArr.push(pv);
      vArr.push(vol);
      sumPV += pv;
      sumV += vol;

      if (i >= n) {
        sumPV -= pvArr[i - n];
        sumV -= vArr[i - n];
      }

      if (i >= n - 1 && sumV > 0) {
        out.push(sumPV / sumV);
      } else {
        out.push(null);
      }
    }
    return out;
  }

  function ema(values, n) {
    var out = [], k = 2 / (n + 1), prev = null, buf = [];
    for (var i = 0; i < values.length; i++) {
      var v = values[i];
      if (v === null || v === undefined) { out.push(null); continue; }
      if (prev === null) {
        buf.push(v);
        if (buf.length === n) { prev = buf.reduce(function (a, b) { return a + b; }, 0) / n; out.push(prev); }
        else out.push(null);
      } else { prev = v * k + prev * (1 - k); out.push(prev); }
    }
    return out;
  }

  function rsi(values, n) {
    var out = [], avgGain = 0, avgLoss = 0;
    for (var i = 0; i < values.length; i++) {
      if (i === 0) { out.push(null); continue; }
      var diff = values[i] - values[i - 1];
      var gain = diff > 0 ? diff : 0, loss = diff < 0 ? -diff : 0;
      if (i <= n) {
        avgGain += gain / n; avgLoss += loss / n;
        if (i < n) { out.push(null); continue; }
      } else {
        avgGain = (avgGain * (n - 1) + gain) / n;
        avgLoss = (avgLoss * (n - 1) + loss) / n;
      }
      out.push(avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss));
    }
    return out;
  }

  function macd(values) {
    var e12 = ema(values, 12), e26 = ema(values, 26);
    var line = values.map(function (_, i) { return (e12[i] !== null && e26[i] !== null) ? e12[i] - e26[i] : null; });
    var signal = ema(line, 9);
    var hist = line.map(function (v, i) { return (v !== null && signal[i] !== null) ? v - signal[i] : null; });
    return { line: line, signal: signal, hist: hist };
  }

  function lastValid(arr) {
    for (var i = arr.length - 1; i >= 0; i--) {
      if (arr[i] !== null && arr[i] !== undefined && isFinite(arr[i])) return arr[i];
    }
    return null;
  }

  function stdev(arr) {
    if (arr.length < 2) return 0;
    var m = arr.reduce(function (a, b) { return a + b; }, 0) / arr.length;
    var v = arr.reduce(function (a, b) { return a + (b - m) * (b - m); }, 0) / (arr.length - 1);
    return Math.sqrt(v);
  }

  function findLastCross(s50, s200, dates) {
    var prevSign = 0, last = null;
    for (var i = 0; i < s50.length; i++) {
      if (s50[i] === null || s200[i] === null) continue;
      var sign = s50[i] > s200[i] ? 1 : -1;
      if (prevSign !== 0 && sign !== prevSign) last = { type: sign > 0 ? 'golden' : 'death', date: dates[i] };
      prevSign = sign;
    }
    return last;
  }

  function maxDrawdown(closes) {
    if (!closes || closes.length === 0) return 0;
    var peak = closes[0], mdd = 0;
    closes.forEach(function (c) {
      if (c > peak) peak = c;
      var dd = peak > 0 ? (c / peak - 1) * 100 : 0;
      if (dd < mdd) mdd = dd;
    });
    return mdd;
  }

  function fmt(v, d) { return window.App.Format.number(v, d === undefined ? 1 : d); }
  function pct(v, d) { return (v >= 0 ? '+' : '') + fmt(v, d) + ' %'; }

  function deDate(iso) {
    if (!iso || iso.length < 10) return '';
    return iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.' + iso.slice(0, 4);
  }

  function weekKey(iso) {
    var d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  }

  function weeklyCandles(hist) {
    var weeks = [], cur = null, prevClose = null;
    hist.forEach(function (p) {
      var k = weekKey(p.date);
      if (!cur || cur.key !== k) {
        if (cur) { weeks.push(cur); prevClose = cur.c; }
        var o = prevClose !== null ? prevClose : p.close;
        cur = { key: k, date: p.date, o: o, h: Math.max(o, p.close), l: Math.min(o, p.close), c: p.close };
      } else {
        cur.h = Math.max(cur.h, p.close);
        cur.l = Math.min(cur.l, p.close);
        cur.c = p.close;
        cur.date = p.date;
      }
    });
    if (cur) weeks.push(cur);
    return weeks;
  }

  function smaSeries(values, len) {
    var out = [];
    for (var i = 0; i < values.length; i++) {
      if (i + 1 < len) { out.push(null); continue; }
      var sum = 0;
      for (var j = i - len + 1; j <= i; j++) sum += values[j];
      out.push(sum / len);
    }
    return out;
  }

  /** Tageskerzen mit Eröffnung/Hoch/Tief vom Kurs-Proxy (2 Jahre), auf die App-Währung umgerechnet */
  function loadDaily(ticker, hist) {
    var c = dailyCache[ticker];
    if (c && Date.now() - c.at < 15 * 60000) return Promise.resolve(c.candles);
    return fetch(PROXY + '/?ticker=' + encodeURIComponent(ticker) + '&interval=1d&range=2y&t=' + Date.now())
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) {
        var res = d && d.chart && d.chart.result && d.chart.result[0];
        if (!res || !res.timestamp) throw new Error('leer');
        var off = (res.meta && res.meta.gmtoffset) || 0, q = (res.indicators.quote || [{}])[0] || {};
        var out = [];
        for (var i = 0; i < res.timestamp.length; i++) {
          var o = q.open && q.open[i], h = q.high && q.high[i], l = q.low && q.low[i], cl = q.close && q.close[i];
          if (!(cl > 0)) continue;
          if (!(o > 0)) o = cl;
          out.push({ date: new Date((res.timestamp[i] + off) * 1000).toISOString().slice(0, 10), o: o, h: Math.max(h || cl, o, cl), l: Math.min(l || cl, o, cl), c: cl });
        }
        // Letzter Tag: Schlusskurs fehlt bei Yahoo oft im Tagesbalken -> aus meta
        var m = res.meta || {};
        if (m.regularMarketPrice > 0 && m.regularMarketTime) {
          var md = new Date((m.regularMarketTime + off) * 1000).toISOString().slice(0, 10);
          var last = out[out.length - 1];
          if (last && last.date === md) { last.c = m.regularMarketPrice; last.h = Math.max(last.h, last.c); last.l = Math.min(last.l, last.c); }
        }
        // Umrechnen: Kurse der App (meist EUR) / Yahoo-Kurse (Handelswährung) an gleichen Tagen
        var byDate = {};
        hist.forEach(function (p) { byDate[p.date] = p.close; });
        var ratios = out.filter(function (x) { return byDate[x.date] > 0; }).slice(-60).map(function (x) { return byDate[x.date] / x.c; }).sort(function (a, b) { return a - b; });
        var f = ratios.length ? ratios[Math.floor(ratios.length / 2)] : 1;
        if (Math.abs(f - 1) > 0.002) out.forEach(function (x) { x.o *= f; x.h *= f; x.l *= f; x.c *= f; });
        dailyCache[ticker] = { at: Date.now(), candles: out };
        return out;
      });
  }
  /** 5-Minuten-Kerzen des aktuellen bzw. letzten Handelstags, in Euro umgerechnet */
  function loadIntraday(ticker) {
    return fetch(PROXY + '/?ticker=' + encodeURIComponent(ticker) + '&interval=5m&range=1d&t=' + Date.now())
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) {
        var res = d && d.chart && d.chart.result && d.chart.result[0];
        if (!res || !res.timestamp) throw new Error('leer');
        var m = res.meta || {}, q = (res.indicators.quote || [{}])[0] || {};
        var L = window.App.Live;
        var divP = L && L.getFxDivisor ? L.getFxDivisor(m.currency) : Promise.resolve(1);
        return divP.catch(function () { return 1; }).then(function (div) {
          var out = [];
          for (var i = 0; i < res.timestamp.length; i++) {
            var cl = q.close && q.close[i];
            if (!(cl > 0)) continue;
            var o = (q.open && q.open[i]) || cl, h = (q.high && q.high[i]) || cl, l = (q.low && q.low[i]) || cl;
            out.push({ ts: res.timestamp[i], o: o / div, h: Math.max(h, o, cl) / div, l: Math.min(l, o, cl) / div, c: cl / div, v: (q.volume && q.volume[i]) || 0 });
          }
          // Nur den letzten Handelstag behalten (Yahoo liefert bei range=1d oft mehrere Tage)
          if (out.length) {
            var lastDay = new Date(out[out.length - 1].ts * 1000).toDateString();
            out = out.filter(function (c) { return new Date(c.ts * 1000).toDateString() === lastDay; });
          }
          var tp = m.currentTradingPeriod && m.currentTradingPeriod.regular, nowS = Date.now() / 1000;
          return { candles: out, prev: (m.chartPreviousClose || m.previousClose || 0) / div, live: !!(tp && nowS < tp.end && nowS > tp.start) };
        });
      });
  }
  function hhmm(ts) { return new Date(ts * 1000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); }

  /** Ersatz ohne Proxy: Kerzen nur aus Schlusskursen (Eröffnung = Vortagesschluss) */
  function closeCandles(hist) {
    var out = [], prev = null;
    hist.forEach(function (p) {
      var o = prev != null ? prev : p.close;
      out.push({ date: p.date, o: o, h: Math.max(o, p.close), l: Math.min(o, p.close), c: p.close });
      prev = p.close;
    });
    return out;
  }

  function drawCandles(container, hist, currency, stock) {
    var canvas = container.querySelector('#chart-tab-candles');
    if (!canvas) return;
    var title = container.querySelector('#candle-title'), leg = container.querySelector('#candle-legend'), info = container.querySelector('#candle-info');
    var daily = candleMode === 'D';
    clearTimeout(intraTimer);
    var rp = container.querySelector('#candle-range-pills');
    var ip = container.querySelector('#candle-intra-pills');
    if (rp) rp.style.display = candleMode === 'I' ? 'none' : '';
    if (ip) ip.style.display = candleMode === 'I' ? '' : 'none';
    if (candleMode === 'I') { drawIntraday(container, canvas, currency, stock, title, leg, info); return; }
    if (title) title.textContent = daily ? 'Tageskerzen' : 'Wochenkerzen';
    if (leg) leg.innerHTML = legendItem('#10b981', daily ? 'Tag im Plus' : 'Woche im Plus') + legendItem('#ef4444', daily ? 'Tag im Minus' : 'Woche im Minus') +
      legendItem(COLORS.sma50, daily ? '20-Tage-Linie' : '10-Wochen-Linie') + '<span class="legend-item" style="color:var(--text-dim);">Zwei Finger = zoomen</span>';
    var paint = function (bars, note) {
      var sma = smaSeries(bars.map(function (w) { return w.c; }), daily ? 20 : 10);
      var take = Math.min(daily ? Math.round(candleWeeks * 5) : candleWeeks, bars.length);
      var shown = bars.slice(-take);
      var marks = candlePatterns(container, shown, function (b) { return daily ? deDate(b.date) : 'Woche ab ' + deDate(b.key || b.date); }, daily,
        function () { paint(bars, note); }, { statBars: bars, offset: bars.length - take, h: daily ? 5 : 4, hLabel: daily ? '5 Handelstagen' : '4 Wochen' });
      window.App.Charts.zoomable(canvas, 'renderCandleChart', {
        candles: shown,
        labels: shown.map(function (w) { return daily ? deDay(w.date) : shortLabel(w.date); }),
        lines: [{ values: sma.slice(-take), color: COLORS.sma50 }],
        markers: marks.markers, zones: marks.zones, segments: marks.segments,
        formatY: function (v) { return window.App.Format.currency(v, currency, 0); }
      }, { minSpan: 10 });
      if (info && shown.length) {
        var lastC = shown[shown.length - 1];
        var chg = daily ? (shown.length > 1 ? (lastC.c / shown[shown.length - 2].c - 1) * 100 : 0) : (lastC.o ? (lastC.c / lastC.o - 1) * 100 : 0);
        info.textContent = (daily ? 'Letzter Tag: ' : 'Laufende Woche: ') + (chg >= 0 ? '+' : '') + window.App.Format.number(chg, 1) + ' %' + (note || '');
      }
    };
    if (!daily) { paint(weeklyCandles(hist)); return; }
    var t = stock && stock.ticker;
    if (!t) { paint(closeCandles(hist), ' · nur Schlusskurse'); return; }
    if (!dailyCache[t]) { paint(closeCandles(hist), ' · lädt…'); }
    loadDaily(t, hist).then(function (c) {
      if (candleMode === 'D' && document.body.contains(canvas)) paint(c);
    }).catch(function () {
      if (candleMode === 'D' && document.body.contains(canvas)) paint(closeCandles(hist), ' · nur Schlusskurse');
    });
  }
  function drawIntraday(container, canvas, currency, stock, title, leg, info) {
    if (title) title.textContent = 'Heute (5-Min.-Kerzen)';
    if (leg) leg.innerHTML = legendItem('#10b981', '5 Min. im Plus') + legendItem('#ef4444', '5 Min. im Minus') + legendItem(COLORS.vwap, 'VWAP') +
      legendItem('rgba(148,163,184,.8)', 'Vortagesschluss') + '<span class="legend-item" style="color:var(--text-dim);">Zwei Finger = zoomen</span>';
    var t = stock && stock.ticker;
    if (!t) return;
    if (info) info.textContent = 'lädt…';
    loadIntraday(t).then(function (r) {
      if (candleMode !== 'I' || !document.body.contains(canvas)) return;
      var cs = r.candles;
      if (!cs.length) {
        if (info) info.textContent = 'keine Kurse';
        var ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = '#94a3b8';
          ctx.font = '14px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('Keine Daten für diesen Zeitraum', canvas.width / 2, canvas.height / 2);
        }
        return;
      }
      // Zeitraum filtern (nur letzte X Stunden)
      if (intraRange !== 'all' && cs.length) {
        var mins = { '30m': 30, '1h': 60, '3h': 180, '6h': 360 }[intraRange] || 360;
        var cut = cs[cs.length - 1].ts - mins * 60;
        cs = cs.filter(function (c) { return c.ts >= cut; });
        if (!cs.length) cs = r.candles.slice(-1); // Fallback
      }
      // VWAP ab Tagesbeginn (nicht erst ab dem gewählten Ausschnitt)
      var pv = 0, vv = 0, vwAll = r.candles.map(function (c) { var tp = (c.h + c.l + c.c) / 3; pv += tp * c.v; vv += c.v; return vv > 0 ? pv / vv : null; });
      var offI = r.candles.length - cs.length, vw = vwAll.slice(offI);
      var prevLine = cs.map(function () { return r.prev || null; });
      var marks = candlePatterns(container, cs, function (b) { return hhmm(b.ts) + ' Uhr'; }, true,
        function () { drawIntraday(container, canvas, currency, stock, title, leg, info); }, { statBars: r.candles, offset: offI, h: 6, hLabel: '30 Minuten' });
      window.App.Charts.zoomable(canvas, 'renderCandleChart', {
        candles: cs,
        markers: marks.markers, zones: marks.zones, segments: marks.segments,
        labels: cs.map(function (c) { return hhmm(c.ts); }),
        lines: [{ values: vw, color: COLORS.vwap }].concat(r.prev ? [{ values: prevLine, color: 'rgba(148,163,184,.6)' }] : []),
        formatY: function (v) { return window.App.Format.currency(v, currency, v < 20 ? 2 : 0); }
      }, { minSpan: 6 });
      var last = cs[cs.length - 1], chg = r.prev ? (last.c / r.prev - 1) * 100 : 0;
      var day = new Date(cs[0].ts * 1000).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' });
      if (info) info.textContent = (r.live ? 'Live' : day) + ' · ' + (chg >= 0 ? '+' : '') + window.App.Format.number(chg, 1) + ' % · ' + hhmm(last.ts) + ' Uhr';
      if (r.live) intraTimer = setTimeout(function () { if (candleMode === 'I' && document.body.contains(canvas)) drawIntraday(container, canvas, currency, stock, title, leg, info); }, 120000);
    }).catch(function () {
      if (info) info.textContent = 'Kurse nicht verfügbar';
      // Canvas leeren, damit kein alter Chart stehen bleibt
      var ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#94a3b8';
        ctx.font = '14px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Keine 5-Minuten-Daten verfügbar', canvas.width / 2, canvas.height / 2);
      }
    });
  }
  /** Anzeige-Auswahl für Muster (Kerzen, Order Blocks, Flaggen, Fair Value Gaps) */
  var SHOW_KEY = 'chart_struct_v1';
  function showOpts() {
    var d = { cdl: true, ob: true, flag: true, fvg: false, sup: true, pivot: true };
    try { Object.assign(d, JSON.parse(localStorage.getItem(SHOW_KEY) || '{}')); } catch (e) {}
    return d;
  }

  /**
   * Kerzenmuster + Formationen erkennen: Markierungen/Zonen/Linien für den Chart + Liste unter dem Chart.
   * bars = sichtbare Kerzen; opt.statBars = alle geladenen Kerzen (für die Trefferquote), opt.offset = Index der
   * ersten sichtbaren Kerze in statBars, opt.h = Kerzen bis zur Erfolgsmessung, opt.hLabel = Text dazu.
   */
  function candlePatterns(container, bars, whenFn, unit, redraw, opt) {
    opt = opt || {};
    var CP = window.App.CandlePatterns, box = container.querySelector('#candle-patterns'), sh = showOpts(), F = window.App.Format;
    var SB = opt.statBars || bars, off = opt.offset || 0, H = opt.h || 5, HL = opt.hLabel || (H + ' Kerzen');
    if (!CP || !SB.length) return { markers: [], zones: [], segments: [] };
    var inView = function (i) { return i >= off && i - off < bars.length; };
    var V = function (i) { return i - off; };
    var whenAt = function (i) { return whenFn(SB[i]); };

    // Alle Vorkommen im ganzen geladenen Zeitraum – Grundlage der Trefferquote
    var cdlAll = CP.detect(SB), st = CP.structures(SB), pivAll = CP.pivotPatterns ? CP.pivotPatterns(SB) : [];
    var occ = cdlAll.map(function (p) { return { name: p.name, bias: p.bias, i: p.i }; });
    st.flags.forEach(function (f) { if (f.breakout != null) occ.push({ name: f.name + ' – Ausbruch', bias: f.bias, i: f.breakout }); });
    st.obs.forEach(function (o) { if (o.retest != null) occ.push({ name: 'Retest ' + o.name, bias: o.bias, i: o.retest }); });
    pivAll.forEach(function (p) { if (p.confirmed) occ.push({ name: p.name, bias: p.bias, i: p.i }); });
    var stats = CP.hitRates ? CP.hitRates(SB, occ, H) : {};

    // Jede Fundstelle bringt ihre eigenen Zeichnungen mit – gezeichnet wird nur, was den Trefferquoten-Filter besteht
    var markers = [], zones = [], segments = [], items = [], D = null;
    var newD = function () { D = { m: [], z: [], s: [] }; return D; };
    var add = function (it) { it.stat = stats[it.key || it.name] || null; it.draw = D; items.push(it); };
    var last = bars.length - 1;

    if (sh.cdl) cdlAll.forEach(function (p) {
      if (!inView(p.i)) return;
      newD();
      D.m.push({ index: V(p.i), type: p.bias });
      add({ i: V(p.i), name: p.name, bias: p.bias, info: p.info, when: whenAt(p.i) });
    });
    if (sh.flag) st.flags.filter(function (f) { return (f.breakout != null ? f.breakout : f.to) >= off; }).slice(-3).forEach(function (f) {
      newD();
      var col = f.bias === 'bull' ? 'rgba(34,197,94,.9)' : 'rgba(244,63,94,.9)';
      var xEnd = f.breakout != null ? f.breakout : SB.length - 1;
      D.s.push({ x1: V(f.from), y1: f.upper.a + f.upper.b * f.from, x2: V(xEnd), y2: f.upper.a + f.upper.b * xEnd, color: col, width: 1.6 });
      D.s.push({ x1: V(f.from), y1: f.lower.a + f.lower.b * f.from, x2: V(xEnd), y2: f.lower.a + f.lower.b * xEnd, color: col, width: 1.6 });
      var pl = f.bias === 'bull' ? SB[f.pole[0]].l : SB[f.pole[0]].h, ph = f.bias === 'bull' ? SB[f.pole[1]].h : SB[f.pole[1]].l;
      D.s.push({ x1: V(f.pole[0]), y1: pl, x2: V(f.pole[1]), y2: ph, color: col, dash: true, width: 1.2 });
      if (f.breakout != null && inView(f.breakout)) D.m.push({ index: V(f.breakout), type: f.bias });
      add({ i: V(f.breakout != null ? f.breakout : SB.length - 1), key: f.name + ' – Ausbruch', name: f.name + (f.breakout != null ? ' – Ausbruch' : ' – läuft noch'), bias: f.bias, info: f.info,
        when: f.breakout != null ? whenAt(f.breakout) : 'seit ' + whenAt(f.from) });
    });
    if (sh.ob) {
      var live = st.obs.filter(function (o) { return o.end == null; });
      ['bull', 'bear'].forEach(function (bias) {
        live.filter(function (o) { return o.bias === bias; }).slice(-3).forEach(function (o) {
          newD();
          var bull = bias === 'bull';
          D.z.push({ from: Math.max(-0.5, V(o.i)), to: null, top: o.top, bottom: o.bottom, label: 'OB', fill: bull ? 'rgba(59,130,246,.18)' : 'rgba(244,63,94,.14)', stroke: bull ? 'rgba(59,130,246,.75)' : 'rgba(244,63,94,.7)' });
          add({ i: Math.max(0, V(o.retest != null ? o.retest : o.i)), key: 'Retest ' + o.name, name: o.name + (o.retest != null ? ' – Retest' : ''), bias: bias, info: o.info,
            when: whenAt(o.i) + (o.retest != null ? ', Retest ' + whenAt(o.retest) : '') + ' · Zone ' + F.number(o.bottom, 2) + '–' + F.number(o.top, 2) });
        });
      });
    }
    if (sh.fvg) st.fvgs.filter(function (f) { return f.end == null; }).slice(-4).forEach(function (f) {
      newD();
      var bull = f.bias === 'bull';
      D.z.push({ from: Math.max(-0.5, V(f.i)), to: null, top: f.top, bottom: f.bottom, label: 'FVG', fill: bull ? 'rgba(16,185,129,.12)' : 'rgba(245,158,11,.12)', stroke: bull ? 'rgba(16,185,129,.55)' : 'rgba(245,158,11,.6)' });
      add({ i: Math.max(0, V(f.i)), name: f.name, bias: f.bias, info: f.info, when: whenAt(f.i) + ' · ' + F.number(f.bottom, 2) + '–' + F.number(f.top, 2) });
    });
    // Doppeltop/-boden, Schulter-Kopf-Schulter: Umriss gestrichelt, Nackenlinie durchgezogen
    if (sh.pivot) pivAll.filter(function (p) { return p.points[p.points.length - 1][0] >= off; }).slice(-2).forEach(function (p) {
      newD();
      var col = p.bias === 'bull' ? 'rgba(34,197,94,.85)' : 'rgba(244,63,94,.85)';
      for (var k = 1; k < p.points.length; k++) D.s.push({ x1: V(p.points[k - 1][0]), y1: p.points[k - 1][1], x2: V(p.points[k][0]), y2: p.points[k][1], color: col, dash: true, width: 1.1 });
      D.s.push({ x1: V(p.neck.x1), y1: p.neck.y1, x2: V(p.neck.x2), y2: p.neck.y2, color: col, width: 1.8 });
      if (p.confirmed && inView(p.i)) D.m.push({ index: V(p.i), type: p.bias });
      add({ i: Math.max(0, V(p.i)), key: p.name, name: p.name + (p.confirmed ? ' – bestätigt' : ' – in Bildung'), bias: p.bias, info: p.info,
        when: (p.confirmed ? 'Bruch der Nackenlinie ' : 'letzter Punkt ') + whenAt(p.i) + ' · Nackenlinie ' + F.number(p.neck.y2, 2) });
    });
    // Unterstützungen / Widerstände: mehrfach berührte Wendepunkte
    if (sh.sup && CP.levels) {
      var lv = CP.levels(SB), px = SB[SB.length - 1].c;
      [['support', 'Unterstützung', 'rgba(16,185,129,.75)'], ['resistance', 'Widerstand', 'rgba(244,63,94,.75)']].forEach(function (x) {
        lv[x[0]].forEach(function (l) {
          newD();
          D.s.push({ x1: Math.max(0, V(l.first)), y1: l.price, x2: last, y2: l.price, color: x[2], dash: true, width: 1.3 });
          items.push({ i: last, name: x[1] + ' ' + F.number(l.price, 2), bias: 'neutral', level: true, draw: D,
            info: l.touches + '× als Wendepunkt berührt, zuletzt ' + whenAt(l.lastTouch) + '. Abstand zum Kurs ' + (l.price >= px ? '+' : '') + F.number((l.price / px - 1) * 100, 1) + ' %.',
            when: x[0] === 'support' ? 'unter dem Kurs' : 'über dem Kurs' });
        });
      });
    }

    // Filter nach echter Trefferquote (nur Muster mit mind. 5 abgeschlossenen Fällen)
    var shown = items.filter(function (p) {
      if (!minConf || p.level) return true;
      return p.stat && p.stat.n >= 5 && p.stat.hit >= minConf;
    });
    shown.forEach(function (p) {
      if (!p.draw) return;
      markers = markers.concat(p.draw.m); zones = zones.concat(p.draw.z); segments = segments.concat(p.draw.s);
    });

    if (box) {
      var recent = shown.filter(function (p) { return !p.level; }).sort(function (x, y) { return y.i - x.i; }).slice(0, 8)
        .concat(shown.filter(function (p) { return p.level; }));
      var chip = function (k, label) { return '<button type="button" class="chip-btn' + (sh[k] ? ' active' : '') + '" data-cshow="' + k + '">' + label + '</button>'; };
      var confChip = function (v, label) { return '<button type="button" class="chip-btn' + (minConf === v ? ' active' : '') + '" data-minconf="' + v + '">' + label + '</button>'; };
      var statHtml = function (p) {
        if (p.level || p.bias === 'neutral') return '';
        var s = p.stat;
        if (!s || s.n < 5) return '<div class="cp-stat">Trefferquote: zu selten für eine Aussage' + (s ? ' (' + s.n + '× im Zeitraum)' : '') + '</div>';
        var col = s.hit >= 60 ? 'var(--bullish)' : s.hit < 45 ? 'var(--bearish)' : '#f59e0b';
        return '<div class="cp-stat">Trefferquote bei dieser Aktie: <b style="color:' + col + ';">' + Math.round(s.hit) + ' %</b> (' + s.hits + ' von ' + s.n + ') · Ø ' + (s.avg >= 0 ? '+' : '') + F.number(s.avg, 1) + ' % in Musterrichtung nach ' + HL + '</div>';
      };
      box.innerHTML = '<div class="cp-head">Muster &amp; Formationen <span>(' + shown.length + ' im Zeitraum)</span></div>' +
        '<div class="mom-chips" style="margin-bottom:6px;">' + chip('cdl', 'Kerzen') + chip('ob', 'Order Blocks') + chip('flag', 'Flaggen') + chip('fvg', 'Fair Value Gaps') + chip('pivot', 'Doppel & SKS') + chip('sup', 'Unterst./Widerst.') + '</div>' +
        '<div class="mom-chips" style="margin-bottom:8px;font-size:.75rem;align-items:center;">Trefferquote: ' + confChip(0, 'alle') + confChip(55, '≥ 55 %') + confChip(65, '≥ 65 %') + '</div>' +
        (recent.length ? recent.map(function (p) {
          var col = p.bias === 'bull' ? 'var(--bullish)' : p.bias === 'bear' ? 'var(--bearish)' : '#f59e0b';
          return '<div class="cp-row"><span class="cp-dot" style="background:' + col + ';"></span><div><b>' + p.name + '</b>' +
            '<span class="cp-when"> · ' + p.when + (!p.level && p.i >= bars.length - 2 ? ' · <b style="color:' + col + ';">aktuell</b>' : '') + '</span>' +
            statHtml(p) + '<div class="cp-info">' + p.info + '</div></div></div>';
        }).join('') : '<div class="cp-info" style="padding:4px 0;">Keine Muster' + (minConf ? ' mit dieser Trefferquote' : '') + ' in diesem Zeitraum.</div>') +
        '<div class="cp-info" style="margin-top:6px;">Trefferquote = wie oft der Kurs bei <b>dieser Aktie</b> nach dem Muster ' + HL + ' später in die erwartete Richtung stand (im geladenen Zeitraum). ▲ grün = bullisch, ▼ rot = bärisch. Blaue Box = Order Block, Linien = Flaggen-Kanal bzw. Nackenlinie, gestrichelt waagrecht = Unterstützung/Widerstand. Vergangenheit ist keine Garantie.' +
        (unit ? ' Push bei neuen Mustern: Markt › Erste Kerze › Einstellungen.' : '') + '</div>';
      box.querySelectorAll('[data-cshow]').forEach(function (b) {
        b.onclick = function () {
          var o2 = showOpts(), k = b.getAttribute('data-cshow');
          o2[k] = !o2[k];
          try { localStorage.setItem(SHOW_KEY, JSON.stringify(o2)); } catch (e) {}
          if (redraw) redraw();
        };
      });
      box.querySelectorAll('[data-minconf]').forEach(function (b) {
        b.onclick = function () {
          minConf = parseInt(b.getAttribute('data-minconf'), 10) || 0;
          try { localStorage.setItem('chart_min_hit_v1', minConf); } catch (e) {}
          if (redraw) redraw();
        };
      });
    }
    return { markers: markers, zones: zones, segments: segments };
  }
  function deDay(iso) { return iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.'; }

  function shortLabel(iso) {
    var d = String(iso || '');
    return d.slice(5, 7) + '/' + d.slice(2, 4);
  }

  function bottomCheck(c) {
    var n = c.length;
    if (n < 120) return null;
    var px = c[n - 1], hi = Math.max.apply(null, c.slice(-252));
    var dd = px / hi - 1;
    if (dd > -0.20) return { state: null, dd: dd };
    function avg(a) { return a.reduce(function (x, y) { return x + y; }, 0) / a.length; }
    var w = c.slice(-60), mn = Math.min.apply(null, w), idx = 0;
    for (var i = 0; i < w.length; i++) { if (w[i] <= mn) idx = i; }
    var sinceLow = w.length - 1 - idx;
    var s20 = avg(c.slice(-20)), s20b = avg(c.slice(-25, -5));
    var m = macd(c), r = rsi(c, 14);
    var ml = m.line[n - 1], ms = m.signal[n - 1], r0 = r[n - 1], r5 = r[n - 6];
    var rOk = r0 !== null && r5 !== null && r0 >= 40 && r0 > r5;
    var sig = [
      { ok: sinceLow >= 15, text: 'Kein neues 60-Tage-Tief seit ' + sinceLow + ' Handelstagen (Ziel: ≥ 15)' },
      { ok: Math.min.apply(null, c.slice(-20)) > Math.min.apply(null, c.slice(-60, -20)), text: 'Höheres Tief (letzte 20 Tage über dem Tief davor)' },
      { ok: px > s20, text: 'Kurs ' + (px > s20 ? 'über' : 'unter') + ' der 20-Tage-Linie' },
      { ok: s20 >= s20b, text: '20-Tage-Linie ' + (s20 >= s20b ? 'steigt / flach' : 'fällt noch') },
      { ok: ml !== null && ms !== null && ml > ms, text: 'MACD ' + (ml > ms ? 'über' : 'unter') + ' Signallinie' },
      { ok: rOk, text: 'RSI ' + (r0 !== null ? Math.round(r0) : '–') + (rOk ? ' (≥ 40 und steigend)' : ' (noch schwach oder fallend)') }
    ];
    var score = sig.filter(function (s) { return s.ok; }).length;
    var perf1m = px / c[n - 22] - 1;
    var state = 'wait';
    if (score >= 4 && (sig[0].ok || sig[1].ok)) state = 'base';
    else if (score <= 2 && (sinceLow <= 10 || perf1m <= -0.10)) state = 'knife';
    return { state: state, score: score, dd: dd, signals: sig };
  }

  /** Boden-Check als Inhalt (ohne eigene Karte) für die Karte „Technisches Bild“ */
  function bottomPanelHtml(b) {
    var note = '<div class="chart-note">Feste Regeln auf Basis vergangener Kurse, keine Anlageberatung. Ein Boden ist erst im Nachhinein sicher erkennbar.</div>';
    if (!b) return '<p style="font-size:.78rem;color:var(--text-muted);">Zu wenige Kursdaten.</p>' + note;
    if (!b.state) return '<p style="font-size:.78rem;color:var(--text-muted);">Kurs liegt nur ' + Math.abs(b.dd * 100).toFixed(0) + ' % unter dem 52W-Hoch – kein nennenswerter Rückgang, der Check ist nicht relevant.</p>' + note;
    var V = { base: ['Bodenbildung möglich', 'badge-bullish'], knife: ['Fallendes Messer', 'badge-bearish'], wait: ['Unklar – abwarten', 'badge-neutral'] }[b.state];
    var rows = b.signals.map(function (s) {
      return '<div class="chart-signal-row"><span class="chart-dot" style="background:' + (s.ok ? 'var(--bullish)' : 'var(--text-dim)') + ';"></span>' +
        '<div class="chart-signal-text"><div class="chart-signal-value">' + (s.ok ? '✓ ' : '✗ ') + s.text + '</div></div></div>';
    }).join('');
    return '<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;"><span class="badge-pill ' + V[1] + '">' + V[0] + '</span>' +
      '<span style="font-size:.72rem;color:var(--text-dim);">' + b.score + ' von 6 Stabilisierungs-Signalen · ' + Math.abs(b.dd * 100).toFixed(0) + ' % unter dem 52W-Hoch</span></div>' +
      '<div class="chart-signal-list">' + rows + '</div>' + note;
  }

  function bottomCardHtml(b) {
    var head = '<div class="card"><div class="card-header-dotted"><span class="card-title">Boden-Check</span>';
    var note = '<div class="chart-note">Feste Regeln auf Basis vergangener Kurse, keine Anlageberatung. Ein Boden ist erst im Nachhinein sicher erkennbar.</div></div>';
    if (!b) return head + '</div><p style="font-size:.78rem;color:var(--text-muted);">Zu wenige Kursdaten.</p>' + note;
    if (!b.state) return head + '</div><p style="font-size:.78rem;color:var(--text-muted);">Kurs liegt nur ' + Math.abs(b.dd * 100).toFixed(0) + ' % unter dem 52W-Hoch – kein nennenswerter Rückgang, der Check ist nicht relevant.</p>' + note;
    var V = { base: ['Bodenbildung möglich', 'badge-bullish'], knife: ['Fallendes Messer', 'badge-bearish'], wait: ['Unklar – abwarten', 'badge-neutral'] }[b.state];
    var rows = b.signals.map(function (s) {
      return '<div class="chart-signal-row"><span class="chart-dot" style="background:' + (s.ok ? 'var(--bullish)' : 'var(--text-dim)') + ';"></span>' +
        '<div class="chart-signal-text"><div class="chart-signal-value">' + (s.ok ? '✓ ' : '✗ ') + s.text + '</div></div></div>';
    }).join('');
    return head + '<span class="badge-pill ' + V[1] + '">' + V[0] + '</span></div>' +
      '<div style="font-size:.72rem;color:var(--text-dim);margin-bottom:6px;">' + b.score + ' von 6 Stabilisierungs-Signalen · ' + Math.abs(b.dd * 100).toFixed(0) + ' % unter dem 52W-Hoch</div>' +
      '<div class="chart-signal-list">' + rows + '</div>' + note;
  }

  function render(container, stock) {
    if (!container || !stock) return;
    var hist = (stock.chartHistory || []).filter(function (p) { return p && p.close > 0; });
    if (hist.length < 60) {
      container.innerHTML = '<div class="card"><p style="color: var(--text-muted); font-size: 0.85rem;">Für die Chart-Analyse liegen noch zu wenige Kursdaten vor.</p></div>';
      return;
    }
    buildView(container, stock, hist);
  }

  function buildView(container, stock, hist) {
    var currency = (stock.quote && stock.quote.currency) || 'EUR';
    var closes = hist.map(function (p) { return p.close; });
    var dates = hist.map(function (p) { return p.date; });
    var vols = hist.map(function (p) { return p.volume || 0; });
    var n = closes.length, price = closes[n - 1];

    var s50 = sma(closes, 50), s200 = sma(closes, 200);
    var vwapArr = rollingVwap(hist, vwapWindow);
    if (emaPair !== '12-26' && emaPair !== '20-50' && emaPair !== '50-200') emaPair = '12-26';
    var emaPeriods = emaPair.split('-').map(Number);
    var emaF = ema(closes, emaPeriods[0]), emaS = ema(closes, emaPeriods[1]);
    var rsiArr = rsi(closes, 14), m = macd(closes);

    var tail = n;
    var spanDays = { '1W': 7, '1M': 30, '3M': 91, '6M': 182, '1Y': 365 }[currentPeriod];
    if (spanDays && n > 0) {
      var tEnd = new Date(dates[n - 1] + 'T00:00:00Z');
      tEnd.setUTCDate(tEnd.getUTCDate() - spanDays);
      var cutoffStr = tEnd.toISOString().slice(0, 10);
      var startIdx = 0;
      for (var di = 0; di < n; di++) { if (dates[di] <= cutoffStr) startIdx = di; else break; }
      tail = n - startIdx;
    }

    var slicedCloses = closes.slice(-tail), slicedDates = dates.slice(-tail);
    var s50Last = lastValid(s50), s200Last = lastValid(s200), vwapLast = lastValid(vwapArr);
    var rsiLast = lastValid(rsiArr), macdLast = lastValid(m.line), sigLast = lastValid(m.signal);
    var cross = findLastCross(s50, s200, dates);

    var momVal = null;
    if (slicedCloses.length > 0 && slicedCloses[0] > 0) momVal = (price / slicedCloses[0] - 1) * 100;

    var periodLabelMap = { '1W': '1 Woche', '1M': '1 Monat', '3M': '3 Monate', '6M': '6 Monate', '1Y': '1 Jahr' };
    var pLabel = periodLabelMap[currentPeriod];

    var auff = auffaelligkeiten(stock);

    var signals = [];
    if (s200Last !== null) {
      var d200 = (price / s200Last - 1) * 100;
      signals.push({ label: 'Kurs vs. 200-Tage-Linie', text: pct(d200) + (d200 >= 0 ? ' darüber' : ' darunter'), state: d200 >= 0 ? 'bull' : 'bear' });
    }
    if (s50Last !== null) {
      var d50 = (price / s50Last - 1) * 100;
      signals.push({ label: 'Kurs vs. 50-Tage-Linie', text: pct(d50) + (d50 >= 0 ? ' darüber' : ' darunter'), state: d50 >= 0 ? 'bull' : 'bear' });
    }
    if (vwapWindow > 0 && vwapLast !== null) {
      var dVwap = (price / vwapLast - 1) * 100;
      signals.push({
        label: 'Kurs vs. VWAP (' + vwapWindow + 'T)',
        text: pct(dVwap) + (dVwap >= 0 ? ' darüber' : ' darunter') + ' (' + window.App.Format.currency(vwapLast, currency, 2) + ')',
        state: dVwap >= 0 ? 'bull' : 'bear'
      });
    }
    if (s50Last !== null && s200Last !== null) {
      var golden = s50Last > s200Last;
      var crossTxt = cross ? ' (letztes Kreuz: ' + (cross.type === 'golden' ? 'Golden Cross' : 'Death Cross') + ' am ' + deDate(cross.date) + ')' : '';
      signals.push({ label: 'SMA 50 vs. SMA 200', text: (golden ? 'SMA 50 über SMA 200' : 'SMA 50 unter SMA 200') + crossTxt, state: golden ? 'bull' : 'bear' });
    }
    var emaFLast = lastValid(emaF), emaSLast = lastValid(emaS);
    if (emaFLast !== null) {
      var dEmaF = (price / emaFLast - 1) * 100;
      signals.push({ label: 'Kurs vs. EMA ' + emaPeriods[0], text: pct(dEmaF) + (dEmaF >= 0 ? ' darüber' : ' darunter'), state: dEmaF >= 0 ? 'bull' : 'bear' });
    }
    if (emaFLast !== null && emaSLast !== null) {
      var emaUp = emaFLast > emaSLast;
      var emaCross = findLastCross(emaF, emaS, dates);
      var emaCrossTxt = emaCross ? ' (letztes Kreuz: ' + (emaCross.type === 'golden' ? 'Aufwärtskreuz' : 'Abwärtskreuz') + ' am ' + deDate(emaCross.date) + ')' : '';
      signals.push({ label: 'EMA ' + emaPeriods[0] + ' vs. EMA ' + emaPeriods[1], text: (emaUp ? 'EMA ' + emaPeriods[0] + ' über EMA ' + emaPeriods[1] : 'EMA ' + emaPeriods[0] + ' unter EMA ' + emaPeriods[1]) + emaCrossTxt, state: emaUp ? 'bull' : 'bear' });
    }
    if (rsiLast !== null) {
      var rsiState = 'neutral', rsiTxt = fmt(rsiLast, 0);
      if (rsiLast >= 70) rsiTxt += ' – überkauft (Rücksetzer-Risiko)';
      else if (rsiLast <= 30) rsiTxt += ' – überverkauft (mögliche Erholung)';
      else if (rsiLast >= 50) { rsiTxt += ' – positives Momentum'; rsiState = 'bull'; }
      else { rsiTxt += ' – schwaches Momentum'; rsiState = 'bear'; }
      signals.push({ label: 'RSI (14)', text: rsiTxt, state: rsiState });
    }
    if (macdLast !== null && sigLast !== null) {
      var macdBull = macdLast > sigLast;
      signals.push({ label: 'MACD', text: macdBull ? 'MACD über Signallinie' : 'MACD unter Signallinie', state: macdBull ? 'bull' : 'bear' });
    }
    if (momVal !== null) {
      signals.push({ label: 'Momentum ' + pLabel, text: pct(momVal), state: momVal >= 0 ? 'bull' : 'bear' });
    }

    var bulls = signals.filter(function (s) { return s.state === 'bull'; }).length;
    var bears = signals.filter(function (s) { return s.state === 'bear'; }).length;
    var rated = bulls + bears, ratio = rated > 0 ? bulls / rated : 0.5;
    var overall = 'Seitwärts / gemischt', overallCls = 'badge-neutral';
    if (ratio >= 0.67) { overall = 'Aufwärtstrend'; overallCls = 'badge-bullish'; }
    else if (ratio <= 0.33) { overall = 'Abwärtstrend'; overallCls = 'badge-bearish'; }

    var signalRows = signals.map(function (s) {
      return '<div class="chart-signal-row"><span class="chart-dot" style="background:' + COLORS[s.state] + ';"></span>' +
        '<div class="chart-signal-text"><div class="chart-signal-label">' + termLink(s.label) + '</div>' +
        '<div class="chart-signal-value">' + s.text + '</div></div></div>';
    }).join('');

    signals.forEach(function (sg) {
      if (sg.state === 'bull') auff.plus.push({ t: sg.label, d: sg.text });
      else if (sg.state === 'bear') auff.minus.push({ t: sg.label, d: sg.text });
    });
    if (rsiLast !== null && rsiLast >= 70) auff.minus.push({ t: 'RSI überkauft', d: 'RSI bei ' + fmt(rsiLast, 0) + '.' });
    else if (rsiLast !== null && rsiLast <= 30) auff.minus.push({ t: 'RSI überverkauft', d: 'RSI bei ' + fmt(rsiLast, 0) + '.' });

    var rets = [];
    for (var i = 1; i < slicedCloses.length; i++) rets.push(slicedCloses[i] / slicedCloses[i - 1] - 1);
    var vol = stdev(rets) * Math.sqrt(252) * 100;
    var mdd = maxDrawdown(slicedCloses);

    var hi = Math.max.apply(null, slicedCloses), lo = Math.min.apply(null, slicedCloses);
    var fromHigh = hi > 0 ? (price / hi - 1) * 100 : 0;
    var fromLow = lo > 0 ? (price / lo - 1) * 100 : 0;
    var support = lo, resistance = hi;

    var volAvg20 = avg(vols.slice(-20)), volAvg60 = avg(vols.slice(-60));
    var volTrend = volAvg60 > 0 ? (volAvg20 / volAvg60 - 1) * 100 : null;

    var hasVolumeData = vols.some(function (v) { return v > 0; });

    var html = '' +
      '<div class="card" style="padding: 10px 16px; margin-bottom: 14px; display: flex; justify-content: space-between; align-items: center;">' +
        '<span style="font-size: 0.78rem; font-weight: 600; color: var(--text-dim); text-transform: uppercase; letter-spacing: 0.05em;">Analyse-Zeitraum</span>' +
        '<div class="pill-group" id="chart-period-pills">' +
          '<button class="pill-btn ' + (currentPeriod === '1W' ? 'active' : '') + '" data-period="1W">1W</button>' +
          '<button class="pill-btn ' + (currentPeriod === '1M' ? 'active' : '') + '" data-period="1M">1M</button>' +
          '<button class="pill-btn ' + (currentPeriod === '3M' ? 'active' : '') + '" data-period="3M">3M</button>' +
          '<button class="pill-btn ' + (currentPeriod === '6M' ? 'active' : '') + '" data-period="6M">6M</button>' +
          '<button class="pill-btn ' + (currentPeriod === '1Y' ? 'active' : '') + '" data-period="1Y">1J</button>' +
        '</div>' +
      '</div>' +

      // Technisches Bild, Auffälligkeiten und Boden-Check in einer Karte (weniger scrollen)
      (function () {
        var bc = bottomCheck(closes);
        var bcBadge = !bc || !bc.state ? '' : { base: 'Bodenbildung möglich', knife: 'Fallendes Messer', wait: 'Unklar' }[bc.state];
        return '<div class="card" id="tech-combined">' +
          '<div class="card-header-dotted"><span class="card-title">Technisches Bild</span>' +
            '<span class="badge-pill ' + overallCls + '">' + overall + '</span></div>' +
          '<div class="pill-group" id="tech-tabs" style="margin:6px 0 10px;">' +
            '<button class="pill-btn" data-tech="score" style="display:none;">Score</button>' +
            '<button class="pill-btn active" data-tech="sig">Signale</button>' +
            '<button class="pill-btn" data-tech="trend" style="display:none;">Trend &amp; Volumen</button>' +
            '<button class="pill-btn" data-tech="auff">Auffälligkeiten</button>' +
            '<button class="pill-btn" data-tech="bottom">Boden-Check' + (bcBadge ? ' · ' + bcBadge : '') + '</button>' +
          '</div>' +
          '<div class="tech-panel" data-tech-panel="score" style="display:none;"></div>' +
          '<div class="tech-panel" data-tech-panel="trend" style="display:none;"></div>' +
          '<div class="tech-panel" data-tech-panel="sig">' +
            '<div class="chart-signal-list">' + signalRows + '</div>' +
            '<div class="chart-note">' + bulls + ' von ' + rated + ' Signalen positiv. Reine Auswertung vergangener Kurse, keine Anlageberatung.</div>' +
          '</div>' +
          '<div class="tech-panel" data-tech-panel="auff" style="display:none;">' +
            '<div class="auff-grid" style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">' +
              '<div class="auff-col auff-col-plus"><div class="auff-col-head">Auffällig günstig / stark</div>' + auffColHtml(auff.plus, 'Keine Auffälligkeit nach diesen Kriterien.') + '</div>' +
              '<div class="auff-col auff-col-minus"><div class="auff-col-head">Auffällig teuer / schwach</div>' + auffColHtml(auff.minus, 'Keine Auffälligkeit nach diesen Kriterien.') + '</div>' +
            '</div>' +
            '<div class="chart-note">Feste Regeln, keine Bewertung und keine Anlageberatung.</div>' +
          '</div>' +
          '<div class="tech-panel" data-tech-panel="bottom" style="display:none;">' + bottomPanelHtml(bc) + '</div>' +
        '</div>';
      })() +

      '<div id="forecast-slot"></div>' +

      '<div class="card">' +
        '<div class="card-header-dotted"><span class="card-title">Kurs &amp; Trendlinien</span><span class="period-tag">' + pLabel + '</span></div>' +
        '<div style="display: flex; justify-content: space-between; align-items: center; margin-top: 6px; gap: 8px; flex-wrap: wrap;">' +
          '<span style="font-size: 0.72rem; color: var(--text-dim); font-weight: 600;">' + termLink('Rolling VWAP') + '</span>' +
          '<div class="pill-group" id="vwap-range-pills">' +
            '<button class="pill-btn ' + (vwapWindow === 0 ? 'active' : '') + '" data-vwap="0">Aus</button>' +
            '<button class="pill-btn ' + (vwapWindow === 20 ? 'active' : '') + '" data-vwap="20">20T</button>' +
            '<button class="pill-btn ' + (vwapWindow === 50 ? 'active' : '') + '" data-vwap="50">50T</button>' +
            '<button class="pill-btn ' + (vwapWindow === 200 ? 'active' : '') + '" data-vwap="200">200T</button>' +
          '</div>' +
        '</div>' +
        '<div style="height: 220px; width: 100%; position: relative; margin-top: 8px;">' +
          '<canvas id="chart-tab-price" style="width: 100%; height: 220px; display: block;"></canvas>' +
        '</div>' +
        '<div class="legend-row">' +
          legendItem(COLORS.price, 'Kurs') +
          legendItem(COLORS.sma50, 'SMA 50') +
          legendItem(COLORS.sma200, 'SMA 200') +
          (vwapWindow > 0 ? legendItem(COLORS.vwap, 'VWAP (' + vwapWindow + 'T)') : '') +
        '</div>' +
        (vwapWindow > 0 && !hasVolumeData ? '<div class="chart-note" style="color: var(--bearish);">Hinweis: Für diesen Titel liegen keine Volumendaten vor – VWAP kann nicht berechnet werden.</div>' : '') +
      '</div>' +

      '<div class="card">' +
        '<div class="card-header-dotted"><span class="card-title">' + termLink('EMA-Trend') + '</span><span class="period-tag">' + pLabel + '</span></div>' +
        '<div style="display: flex; justify-content: space-between; align-items: center; margin-top: 6px; gap: 8px; flex-wrap: wrap;">' +
          '<span style="font-size: 0.72rem; color: var(--text-dim); font-weight: 600;">EMA schnell / langsam</span>' +
          '<div class="pill-group" id="ema-pills">' +
            '<button class="pill-btn ' + (emaPair === '12-26' ? 'active' : '') + '" data-ema="12-26">12/26</button>' +
            '<button class="pill-btn ' + (emaPair === '20-50' ? 'active' : '') + '" data-ema="20-50">20/50</button>' +
            '<button class="pill-btn ' + (emaPair === '50-200' ? 'active' : '') + '" data-ema="50-200">50/200</button>' +
          '</div>' +
        '</div>' +
        '<div style="height: 220px; width: 100%; position: relative; margin-top: 8px;">' +
          '<canvas id="chart-tab-ema" style="width: 100%; height: 220px; display: block;"></canvas>' +
        '</div>' +
        '<div class="legend-row">' +
          legendItem(COLORS.price, 'Kurs') +
          legendItem(COLORS.emaFast, 'EMA ' + emaPeriods[0]) +
          legendItem(COLORS.emaSlow, 'EMA ' + emaPeriods[1]) +
        '</div>' +
        '<div class="chart-note">▲ EMA ' + emaPeriods[0] + ' kreuzt über EMA ' + emaPeriods[1] + ' (Aufwärtskreuz), ▼ darunter (Abwärtskreuz). Der EMA gewichtet aktuelle Kurse stärker als der SMA und reagiert schneller.</div>' +
      '</div>' +

      // KGV-Band-Chart (mit dynamischen IDs für den Wechsel auf KUV)
      '<div class="card">' +
        '<div class="card-header-dotted"><span class="card-title" id="pe-band-title">KGV-Historie (5 Jahre)</span>' +
          '<span class="period-tag" id="pe-current-label">—</span></div>' +
        '<div style="height: 200px; width: 100%; position: relative; margin-top: 8px;">' +
          '<canvas id="chart-tab-pe-band" style="width: 100%; height: 200px; display: block;"></canvas>' +
        '</div>' +
        '<div class="chart-note" id="pe-band-note">KGV aus Kurs × ausstehende Aktien ÷ TTM-Gewinn (rollierend über 4 Quartale). Bänder zeigen Perzentile der letzten 5 Jahre.</div>' +
      '</div>' +

      '<div id="chart-analyse-slot"></div>' +

      '<div class="card">' +
        '<div class="card-header-dotted"><span class="card-title" id="candle-title">' + (candleMode === 'D' ? 'Tageskerzen' : candleMode === 'I' ? 'Heute (5-Min.-Kerzen)' : 'Wochenkerzen') + '</span><span class="period-tag" id="candle-info">—</span></div>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;">' +
        '<div class="pill-group" id="candle-mode-pills">' +
          '<button class="pill-btn ' + (candleMode === 'I' ? 'active' : '') + '" data-cmode="I">Heute</button>' +
          '<button class="pill-btn ' + (candleMode === 'D' ? 'active' : '') + '" data-cmode="D">Tag</button>' +
          '<button class="pill-btn ' + (candleMode === 'W' ? 'active' : '') + '" data-cmode="W">Woche</button>' +
        '</div>' +
        '<div class="pill-group" id="candle-intra-pills" style="display:' + (candleMode === 'I' ? '' : 'none') + ';">' +
          '<button class="pill-btn ' + (intraRange === '30m' ? 'active' : '') + '" data-intra="30m">30 Min</button>' +
          '<button class="pill-btn ' + (intraRange === '1h' ? 'active' : '') + '" data-intra="1h">1h</button>' +
          '<button class="pill-btn ' + (intraRange === '3h' ? 'active' : '') + '" data-intra="3h">3h</button>' +
          '<button class="pill-btn ' + (intraRange === '6h' ? 'active' : '') + '" data-intra="6h">6h</button>' +
          '<button class="pill-btn ' + (intraRange === 'all' ? 'active' : '') + '" data-intra="all">Tag</button>' +
        '</div>' +
        '<div class="pill-group" id="candle-range-pills">' +
          '<button class="pill-btn ' + (candleWeeks === 13 ? 'active' : '') + '" data-weeks="13">3M</button>' +
          '<button class="pill-btn ' + (candleWeeks === 26 ? 'active' : '') + '" data-weeks="26">6M</button>' +
          '<button class="pill-btn ' + (candleWeeks === 52 ? 'active' : '') + '" data-weeks="52">1J</button>' +
          '<button class="pill-btn ' + (candleWeeks === 104 ? 'active' : '') + '" data-weeks="104">2J</button>' +
        '</div></div>' +
        '<div style="height: 240px; width: 100%; position: relative; margin-top: 8px;">' +
          '<canvas id="chart-tab-candles" style="width: 100%; height: 240px; display: block;"></canvas>' +
        '</div>' +
        '<div class="legend-row" id="candle-legend"></div>' +
        '<div id="candle-patterns"></div>' +
      '</div>' +

      '<div class="card">' +
        '<div class="card-header-dotted"><span class="card-title">RSI (14)</span>' +
          '<span class="period-tag">' + (rsiLast !== null ? fmt(rsiLast, 0) : '—') + '</span></div>' +
        '<div style="height: 220px; width: 100%; position: relative; margin-top: 8px;">' +
          '<canvas id="chart-tab-rsi" style="width: 100%; height: 220px; display: block;"></canvas>' +
        '</div>' +
        '<div class="chart-note">Über 70 = überkauft, unter 30 = überverkauft.</div>' +
      '</div>' +

      '<div class="card">' +
        '<div class="card-header-dotted"><span class="card-title">MACD (12/26/9)</span><span class="period-tag">' + pLabel + '</span></div>' +
        '<div style="height: 220px; width: 100%; position: relative; margin-top: 8px;">' +
          '<canvas id="chart-tab-macd" style="width: 100%; height: 220px; display: block;"></canvas>' +
        '</div>' +
        '<div class="legend-row">' + legendItem(COLORS.macd, 'MACD') + legendItem(COLORS.signal, 'Signal') + legendItem('rgba(16,185,129,0.7)', 'Histogramm') + '</div>' +
      '</div>';

    container.innerHTML = html;
    container.querySelectorAll('#tech-tabs .pill-btn').forEach(function (b) {
      b.onclick = function () {
        var k = b.getAttribute('data-tech');
        container.querySelectorAll('#tech-tabs .pill-btn').forEach(function (x) { x.classList.toggle('active', x === b); });
        container.querySelectorAll('[data-tech-panel]').forEach(function (p) { p.style.display = p.getAttribute('data-tech-panel') === k ? '' : 'none'; });
      };
    });

    // Indikatoren in eine Karte zusammenfassen (Kerzenkarte bleibt separat)
    (function combineIndicators() {
      var cards = container.querySelectorAll('.card');
      var priceCard = null, emaCard = null, rsiCard = null, macdCard = null;
      cards.forEach(function (c) {
        var title = c.querySelector('.card-title');
        if (!title) return;
        var t = title.textContent || '';
        if (t.indexOf('Kurs') !== -1 && t.indexOf('Trendlinien') !== -1) priceCard = c;
        else if (t.indexOf('EMA') !== -1) emaCard = c;
        else if (t.indexOf('RSI') !== -1) rsiCard = c;
        else if (t.indexOf('MACD') !== -1) macdCard = c;
      });
      if (!priceCard || !rsiCard || !macdCard) return;

      var wrapper = document.createElement('div');
      wrapper.className = 'card';
      wrapper.id = 'indicator-combined';
      wrapper.innerHTML = '<div class="card-header-dotted" id="ind-header"><span class="card-title">Indikatoren</span></div>' +
        '<div class="pill-group" id="ind-switch" style="margin:10px 0 6px;">' +
          '<button class="pill-btn active" data-ind="price">Kurs</button>' +
          '<button class="pill-btn" data-ind="ema">EMA</button>' +
          '<button class="pill-btn" data-ind="rsi">RSI</button>' +
          '<button class="pill-btn" data-ind="macd">MACD</button>' +
        '</div>' +
        '<div id="ind-panels"></div>';

      var panels = wrapper.querySelector('#ind-panels');
      function makePanel(id, card) {
        if (!card) return null;
        var panel = document.createElement('div');
        panel.id = 'ind-' + id;
        panel.className = 'ind-panel';
        panel.style.display = id === 'price' ? '' : 'none';
        // Move content except header
        var header = card.querySelector('.card-header-dotted');
        if (header) header.remove();
        while (card.firstChild) panel.appendChild(card.firstChild);
        return panel;
      }
      var p1 = makePanel('price', priceCard);
      var p2 = makePanel('ema', emaCard);
      var p3 = makePanel('rsi', rsiCard);
      var p4 = makePanel('macd', macdCard);
      if (p1) panels.appendChild(p1);
      if (p2) panels.appendChild(p2);
      if (p3) panels.appendChild(p3);
      if (p4) panels.appendChild(p4);

      // Insert before first indicator card and remove old ones
      priceCard.parentNode.insertBefore(wrapper, priceCard);
      [priceCard, emaCard, rsiCard, macdCard].forEach(function (c) { if (c && c.parentNode) c.parentNode.removeChild(c); });

      // Switcher
      wrapper.querySelectorAll('#ind-switch .pill-btn').forEach(function (btn) {
        btn.onclick = function () {
          var which = btn.getAttribute('data-ind');
          wrapper.querySelectorAll('#ind-switch .pill-btn').forEach(function (b) { b.classList.toggle('active', b === btn); });
          wrapper.querySelectorAll('.ind-panel').forEach(function (p) { p.style.display = 'none'; });
          var target = wrapper.querySelector('#ind-' + which);
          if (target) target.style.display = '';
          // Diagramme, die unsichtbar gezeichnet wurden, jetzt in richtiger Breite neu zeichnen
          setTimeout(function () { window.dispatchEvent(new Event('resize')); }, 0);
        };
      });
    })();


    if (window.App.ChartAnalyse) window.App.ChartAnalyse.mount(container.querySelector('#chart-analyse-slot'), stock, currentPeriod);
    if (window.App.Forecast) window.App.Forecast.mount(container.querySelector('#forecast-slot'), stock, closes, currentPeriod);

    bindTerms(container);
    bindPeriodPills(container, stock, hist);
    bindVwapPills(container, stock, hist);
    bindEmaPills(container, stock, hist);

    var labels = slicedDates.map(shortLabel);
    var Charts = window.App.Charts;
    var cur = currency;

    var priceSeries = [
      { name: 'Kurs', color: COLORS.price, values: slicedCloses, width: 2 },
      { name: 'SMA 50', color: COLORS.sma50, values: s50.slice(-tail), width: 1.5 },
      { name: 'SMA 200', color: COLORS.sma200, values: s200.slice(-tail), width: 1.5 }
    ];
    if (vwapWindow > 0) {
      priceSeries.push({
        name: 'VWAP (' + vwapWindow + 'T)',
        color: COLORS.vwap,
        values: vwapArr.slice(-tail),
        width: 1.7,
        dash: [5, 3]
      });
    }

    Charts.zoomable(document.getElementById('chart-tab-price'), 'renderMultiLineChart', {
      labels: labels,
      series: priceSeries,
      formatY: function (v) { return window.App.Format.currency(v, cur, 0); }
    }, { group: 'stock-daily' });

    var emaMarkers = [], prevSgn = 0;
    for (var ei = 0; ei < n; ei++) {
      if (emaF[ei] === null || emaS[ei] === null) continue;
      var sgn = emaF[ei] > emaS[ei] ? 1 : -1;
      if (prevSgn !== 0 && sgn !== prevSgn && ei >= n - tail) emaMarkers.push({ index: ei - (n - tail), type: sgn > 0 ? 'Buy' : 'Sell' });
      prevSgn = sgn;
    }
    Charts.zoomable(document.getElementById('chart-tab-ema'), 'renderMultiLineChart', {
      labels: labels,
      series: [
        { name: 'Kurs', color: COLORS.price, values: slicedCloses, width: 1.6 },
        { name: 'EMA ' + emaPeriods[0], color: COLORS.emaFast, values: emaF.slice(-tail), width: 1.5 },
        { name: 'EMA ' + emaPeriods[1], color: COLORS.emaSlow, values: emaS.slice(-tail), width: 1.5 }
      ],
      markers: emaMarkers,
      formatY: function (v) { return window.App.Format.currency(v, cur, 0); }
    }, { group: 'stock-daily' });

    drawCandles(container, hist, cur, stock);
    container.querySelectorAll('#candle-range-pills .pill-btn').forEach(function (pill) {
      pill.onclick = function () {
        candleWeeks = parseInt(pill.getAttribute('data-weeks'), 10) || 52;
        container.querySelectorAll('#candle-range-pills .pill-btn').forEach(function (b) { b.classList.remove('active'); });
        pill.classList.add('active');
        drawCandles(container, hist, cur, stock);
      };
    });
    container.querySelectorAll('#candle-mode-pills .pill-btn').forEach(function (pill) {
      pill.onclick = function () {
        var cm = pill.getAttribute('data-cmode');
        candleMode = cm === 'D' || cm === 'I' ? cm : 'W';
        try { localStorage.setItem('chart_candle_mode_v1', candleMode); } catch (e) {}
        container.querySelectorAll('#candle-mode-pills .pill-btn').forEach(function (b) { b.classList.toggle('active', b === pill); });
        drawCandles(container, hist, cur, stock);
      };
    });
    container.querySelectorAll('#candle-intra-pills .pill-btn').forEach(function (pill) {
      pill.onclick = function () {
        intraRange = pill.getAttribute('data-intra') || '6h';
        try { localStorage.setItem('chart_intra_range_v1', intraRange); } catch (e) {}
        container.querySelectorAll('#candle-intra-pills .pill-btn').forEach(function (b) { b.classList.toggle('active', b === pill); });
        drawCandles(container, hist, cur, stock);
      };
    });

    Charts.zoomable(document.getElementById('chart-tab-rsi'), 'renderIndicatorChart', {
      labels: labels,
      lines: [{ values: rsiArr.slice(-tail), color: COLORS.rsi }],
      refLines: [
        { value: 70, color: 'rgba(239, 68, 68, 0.6)' },
        { value: 30, color: 'rgba(16, 185, 129, 0.6)' }
      ],
      min: 0, max: 100,
      formatY: function (v) { return String(Math.round(v)); }
    }, { group: 'stock-daily' });

    Charts.zoomable(document.getElementById('chart-tab-macd'), 'renderIndicatorChart', {
      labels: labels,
      lines: [
        { values: m.line.slice(-tail), color: COLORS.macd },
        { values: m.signal.slice(-tail), color: COLORS.signal }
      ],
      bars: m.hist.slice(-tail),
      refLines: [{ value: 0, color: 'rgba(255, 255, 255, 0.25)' }],
      formatY: function (v) { return fmt(v, Math.abs(v) < 10 ? 1 : 0); }
    }, { group: 'stock-daily' });

    drawPEBand(container, stock, cur);
    fold(container, stock);
  }

  // NEU: Intelligenter Wechsel zwischen KGV und KUV (bei Verlusten)
  function drawPEBand(container, stock, cur) {
    var canvas = container.querySelector('#chart-tab-pe-band');
    if (!canvas) return;

    var titleEl = container.querySelector('#pe-band-title');
    var noteEl = container.querySelector('#pe-band-note');
    var labelEl = container.querySelector('#pe-current-label');

    var hist = (stock.chartHistory || []).filter(function (p) { return p && p.close > 0; });
    var incQ = (((stock.financials || {}).incomeStatement || {}).quarterly) || [];
    
    if (hist.length < 200 || incQ.length < 4) {
      canvas.parentElement.innerHTML = '<div class="state-box" style="padding:20px;"><p style="font-size:0.78rem;color:var(--text-dim);">Zu wenige Daten für Historie (mind. 200 Kurstage und 4 Quartalsberichte).</p></div>';
      return;
    }

    var quarters = incQ
      .filter(function (q) { return q && q.date; })
      .sort(function (a, b) { return a.date < b.date ? -1 : 1; });

    if (quarters.length < 4) return;

    var shares = (stock.quote.marketCap && stock.quote.price) ? stock.quote.marketCap / stock.quote.price : null;
    if (!shares) {
      canvas.parentElement.innerHTML = '<div class="state-box" style="padding:20px;"><p style="font-size:0.78rem;color:var(--text-dim);">Marktkapitalisierung fehlt zur Berechnung.</p></div>';
      return;
    }

    function getQ(q, keys) {
        for (var k of keys) {
            if (q[k] !== undefined && q[k] !== null) return Number(q[k]);
        }
        return null;
    }

    var earningsKeys = ['NetIncome', 'Net_Income'];
    var revenueKeys = ['TotalRevenue', 'Total_Revenue', 'OperatingRevenue', 'Operating_Revenue'];

    function ttmValueAt(dateStr, keys) {
      var cutoff = dateStr;
      var known = quarters.filter(function (q) {
        var qd = new Date(q.date + 'T00:00:00Z');
        qd.setUTCDate(qd.getUTCDate() + 45);
        return qd.toISOString().slice(0, 10) <= cutoff;
      });
      if (known.length < 4) return null;
      var last4 = known.slice(-4);
      var sum = 0;
      var hasValid = false;
      last4.forEach(function(q) {
          var v = getQ(q, keys);
          if (v !== null) {
              sum += v;
              hasValid = true;
          }
      });
      return hasValid ? sum : null;
    }

    var lastDate = hist[hist.length - 1].date;
    
    // Entscheiden, ob KGV oder KUV
    var currentTTMEarnings = ttmValueAt(lastDate, earningsKeys);
    var usePS = (currentTTMEarnings === null || currentTTMEarnings <= 0);

    var cutoff5y = (parseInt(lastDate.slice(0, 4), 10) - 5) + lastDate.slice(4);
    var relevant = hist.filter(function (p) { return p.date >= cutoff5y; });

    var points = [];
    var labels = [];
    var step = Math.max(1, Math.floor(relevant.length / 100));

    for (var i = 0; i < relevant.length; i += step) {
      var p = relevant[i];
      var mcap = p.close * shares;
      
      if (usePS) {
          var ttmRev = ttmValueAt(p.date, revenueKeys);
          if (ttmRev && ttmRev > 0) {
              var ps = mcap / ttmRev;
              if (ps > 0 && ps < 100) {
                  points.push(ps);
                  labels.push(p.date.slice(5, 7) + '/' + p.date.slice(0, 4));
              }
          }
      } else {
          var ttmEarn = ttmValueAt(p.date, earningsKeys);
          if (ttmEarn && ttmEarn > 0) {
              var pe = mcap / ttmEarn;
              if (pe > 0 && pe < 200) {
                  points.push(pe);
                  labels.push(p.date.slice(5, 7) + '/' + p.date.slice(0, 4));
              }
          }
      }
    }

    if (points.length < 5) {
      canvas.parentElement.innerHTML = '<div class="state-box" style="padding:20px; text-align:center;"><div style="font-size:1.5rem; margin-bottom:8px;">⚠️</div><p style="font-size:0.78rem;color:var(--text-dim); line-height:1.4;">Historie konnte nicht berechnet werden (zu wenige gültige Datenpunkte).</p></div>';
      return;
    }

    var sortedVals = points.slice().sort(function (a, b) { return a - b; });
    function percentile(arr, p) {
      var idx = (arr.length - 1) * p;
      var lo = Math.floor(idx), hi = Math.ceil(idx);
      if (lo === hi) return arr[lo];
      return arr[lo] + (arr[hi] - arr[lo]) * (idx - lo);
    }

    var p25 = percentile(sortedVals, 0.25);
    var p50 = percentile(sortedVals, 0.50);
    var p75 = percentile(sortedVals, 0.75);
    var currentVal = points[points.length - 1];

    var metricName = usePS ? 'KUV' : 'KGV';
    if (titleEl) titleEl.textContent = metricName + '-Historie (5 Jahre)';
    if (noteEl) {
        noteEl.innerHTML = usePS 
            ? '<b>Hinweis:</b> Da das Unternehmen aktuell Verluste schreibt, wird hier das Kurs-Umsatz-Verhältnis (KUV) angezeigt.<br>KUV aus Kurs × ausstehende Aktien ÷ TTM-Umsatz. Bänder zeigen Perzentile der letzten 5 Jahre.'
            : 'KGV aus Kurs × ausstehende Aktien ÷ TTM-Gewinn (rollierend über 4 Quartale). Bänder zeigen Perzentile der letzten 5 Jahre.';
    }

    if (labelEl) {
      var position = currentVal <= p25 ? 'unteres Quartil' : currentVal <= p50 ? 'unteres Mittelfeld' : currentVal <= p75 ? 'oberes Mittelfeld' : 'oberes Quartil';
      labelEl.textContent = 'Aktuell: ' + window.App.Format.number(currentVal, 1) + ' (' + position + ')';
    }

    window.App.Charts.zoomable(canvas, 'renderBandChart', {
      labels: labels,
      peValues: points, 
      bands: [
        { value: p25, color: 'rgba(16,185,129,0.6)', label: '25%: ' + window.App.Format.number(p25, 1) },
        { value: p50, color: 'rgba(245,158,11,0.6)', label: 'Median: ' + window.App.Format.number(p50, 1) },
        { value: p75, color: 'rgba(239,68,68,0.6)', label: '75%: ' + window.App.Format.number(p75, 1) }
      ],
      formatY: function (v) { return window.App.Format.number(v, 1); }
    });
  }

  function bindPeriodPills(container, stock, hist) {
    var pills = container.querySelectorAll('#chart-period-pills .pill-btn');
    pills.forEach(function (pill) {
      pill.onclick = function () {
        currentPeriod = pill.getAttribute('data-period');
        buildView(container, stock, hist);
      };
    });
  }

  function bindEmaPills(container, stock, hist) {
    container.querySelectorAll('#ema-pills .pill-btn').forEach(function (pill) {
      pill.onclick = function () {
        emaPair = pill.getAttribute('data-ema') || '12-26';
        buildView(container, stock, hist);
      };
    });
  }

  function bindVwapPills(container, stock, hist) {
    var pills = container.querySelectorAll('#vwap-range-pills .pill-btn');
    pills.forEach(function (pill) {
      pill.onclick = function () {
        vwapWindow = parseInt(pill.getAttribute('data-vwap'), 10) || 0;
        buildView(container, stock, hist);
      };
    });
  }

  function has(x) { return x !== null && x !== undefined && isFinite(x); }

  function auffaelligkeiten(stock) {
    var r = stock.ratios || {};
    var q = stock.quote || {};
    var plus = [], minus = [];
    var pe = r.peTrailing, peg = r.pegRatio, pm = r.profitMargins;
    var de = r.debtToEquity, g = r.revenueGrowth;
    var lo = q.fiftyTwoWeekLow, hi = q.fiftyTwoWeekHigh, px = q.price;
    var rangePos = (has(lo) && has(hi) && has(px) && hi > lo) ? (px - lo) / (hi - lo) * 100 : null;

    if (has(pe) && pe > 0 && pe < 12) plus.push({ t: 'KGV unter 12', d: 'Der Preis liegt beim ' + fmt(pe, 1) + '-fachen des letzten Jahresgewinns.' });
    if (has(peg) && peg > 0 && peg < 1) plus.push({ t: 'PEG unter 1', d: 'KGV im Verhältnis zum erwarteten Gewinnwachstum niedrig.' });
    if (has(pm) && pm > 0.2) plus.push({ t: 'Gewinnmarge über 20 %', d: 'Vom Umsatz bleiben mehr als 20 Cent je Euro als Gewinn.' });
    if (has(g) && g > 0.10) plus.push({ t: 'Umsatzwachstum über 10 %', d: 'Der Umsatz ist im letzten Jahr deutlich gewachsen.' });

    if (has(pm) && pm < 0) minus.push({ t: 'Verlust', d: 'Die Gewinnmarge ist negativ.' });
    if (has(de) && de > 150) minus.push({ t: 'Hohe Verschuldung', d: 'Schulden über 150 % des Eigenkapitals.' });
    if (has(g) && g < 0) minus.push({ t: 'Umsatz schrumpft', d: 'Der Umsatz ist im letzten Jahr gesunken.' });
    if (has(pe) && pe > 35) minus.push({ t: 'KGV über 35', d: 'Der Preis liegt beim ' + fmt(pe, 1) + '-fachen des letzten Jahresgewinns.' });
    if (has(peg) && peg > 2) minus.push({ t: 'PEG über 2', d: 'Preis im Verhältnis zum erwarteten Wachstum hoch.' });
    if (rangePos !== null && rangePos <= 10) minus.push({ t: 'Kurs nahe am Jahrestief', d: 'Unterstes Zehntel der 52-Wochen-Spanne.' });

    return { plus: plus, minus: minus };
  }

  var GLOSSARY = {
    KGV: { name: 'KGV', text: 'Kurs geteilt durch Gewinn je Aktie der letzten zwölf Monate.' },
    PEG: { name: 'PEG', text: 'KGV geteilt durch erwartetes Gewinnwachstum. Unter 1 = günstig, über 2 = hoch.' },
    Gewinnmarge: { name: 'Gewinnmarge', text: 'Anteil des Gewinns am Umsatz in Prozent.' },
    Verschuldung: { name: 'Verschuldung (D/E)', text: 'Fremdkapital im Verhältnis zum Eigenkapital.' },
    Umsatzwachstum: { name: 'Umsatzwachstum', text: 'Prozentuale Veränderung des Umsatzes gegenüber dem Vorjahr.' },
    Verlust: { name: 'Verlust', text: 'Das Unternehmen hat mehr ausgegeben als eingenommen.' },
    Spanne: { name: '52-Wochen-Spanne', text: 'Spanne zwischen 52W-Tief und 52W-Hoch.' },
    EMA: { name: 'EMA', text: 'Exponentieller gleitender Durchschnitt: gewichtet jüngere Kurse stärker als der SMA und reagiert schneller auf Trendwechsel. Kurs über dem EMA und schneller EMA über langsamem EMA gelten als bullisch, umgekehrt als bärisch.' },
    SMA: { name: 'SMA', text: 'Gleitender Durchschnitt der letzten 50 bzw. 200 Handelstage.' },
    VWAP: { name: 'Rolling VWAP', text: 'Volumengewichteter Durchschnittspreis über die gewählte Anzahl an Handelstagen. Zeigt den durchschnittlichen Einstandskurs gewichtet nach Handelsvolumen.' },
    Cross: { name: 'Golden/Death Cross', text: 'Golden Cross: SMA 50 kreuzt SMA 200 von unten. Death Cross: umgekehrt.' },
    RSI: { name: 'RSI (14)', text: 'Skala 0-100. Über 70 = überkauft, unter 30 = überverkauft.' },
    MACD: { name: 'MACD', text: 'Differenz zweier gleitender Durchschnitte.' },
    Momentum: { name: 'Momentum', text: 'Prozentuale Kursveränderung im gewählten Zeitraum.' },
    Volatilität: { name: 'Volatilität', text: 'Wie stark der Kurs schwankt, annualisiert.' },
    Drawdown: { name: 'Drawdown', text: 'Größter Rückgang vom Hoch zum Tief.' },
    Volumen: { name: 'Volumentrend', text: 'Vergleicht 20-Tage-Durchschnitt mit 60-Tage-Durchschnitt.' },
    Support: { name: 'Unterstützung/Widerstand', text: 'Tiefster bzw. höchster Kurs im Zeitraum.' }
  };

  var TERM_RULES = [
    [/^KGV/, 'KGV'], [/PEG/, 'PEG'], [/Gewinnmarge/, 'Gewinnmarge'], [/Verschuldung/, 'Verschuldung'],
    [/Umsatz/, 'Umsatzwachstum'], [/Verlust/, 'Verlust'], [/Jahrestief|Spanne/, 'Spanne'],
    [/EMA/, 'EMA'], [/RSI/, 'RSI'], [/MACD/, 'MACD'], [/Kreuz|Golden|Death|SMA 50 vs/, 'Cross'], [/VWAP/, 'VWAP'], [/SMA|Tage-Linie/, 'SMA'],
    [/Momentum/, 'Momentum'], [/Volatilität/, 'Volatilität'], [/Drawdown/, 'Drawdown'], [/Volumen/, 'Volumen'],
    [/Unterstützung|Widerstand/, 'Support']
  ];

  function termKeyFor(label) {
    for (var i = 0; i < TERM_RULES.length; i++) if (TERM_RULES[i][0].test(label)) return TERM_RULES[i][1];
    return null;
  }

  function termLink(label) {
    var key = termKeyFor(label);
    if (!key || !GLOSSARY[key]) return label;
    return '<span class="term-link" data-term="' + key + '" style="cursor: pointer; border-bottom: 1px dotted var(--text-dim);">' +
      label + ' <span style="font-size: 0.7em; opacity: 0.6;">ⓘ</span></span>';
  }

  function bindTerms(container) {
    if (container.__termBound) return;
    container.__termBound = true;
    container.addEventListener('click', function (ev) {
      var link = ev.target && ev.target.closest ? ev.target.closest('.term-link') : null;
      if (!link) return;
      var key = link.getAttribute('data-term');
      var card = link.closest('.card');
      if (!card || !GLOSSARY[key]) return;
      var box = container.querySelector('#term-info');
      if (box && box.getAttribute('data-term') === key && box.previousElementSibling === card) {
        box.parentNode.removeChild(box); return;
      }
      if (!box) { box = document.createElement('div'); box.id = 'term-info'; }
      box.setAttribute('data-term', key);
      box.setAttribute('style', 'margin: -6px 0 16px; padding: 12px 14px; border-radius: var(--radius-sm); background-color: var(--bg-secondary); border: 1px solid var(--border-subtle); font-size: 0.8rem; color: var(--text-main); line-height: 1.45;');
      box.innerHTML = '<div style="font-weight: 700; margin-bottom: 4px;">' + GLOSSARY[key].name + '</div>' + GLOSSARY[key].text;
      card.parentNode.insertBefore(box, card.nextSibling);
    });
  }

  function auffColHtml(items, emptyText) {
    if (!items.length) return '<div class="auff-empty">' + emptyText + '</div>';
    return items.map(function (it) {
      return '<div class="auff-item"><div class="auff-item-title">' + termLink(it.t) + '</div>' +
        '<div class="auff-item-text">' + it.d + '</div></div>';
    }).join('');
  }

  function avg(arr) {
    if (!arr.length) return 0;
    return arr.reduce(function (a, b) { return a + b; }, 0) / arr.length;
  }

  function legendItem(color, label) {
    return '<div class="legend-item"><span class="legend-dot" style="background:' + color + ';"></span><span>' + label + '</span></div>';
  }

  function metric(label, value) {
    return '<div class="metric-cell"><span class="metric-label">' + termLink(label) + '</span>' +
      '<span class="metric-value">' + value + '</span></div>';
  }

  /**
   * Karte "Risiko & Volumen" (Volatilität, Drawdown, Abstand Hoch/Tief, Volumentrend, Spanne) –
   * steht auf der Seite "Risk/Reward". period: '3M' | '6M' | '1Y' | …
   */
  function riskVolumeCard(stock, period) {
    var hist = (stock.chartHistory || []).filter(function (p) { return p && p.close > 0; });
    if (hist.length < 30) return '';
    var currency = (stock.quote && stock.quote.currency) || 'EUR';
    var closes = hist.map(function (p) { return p.close; }), dates = hist.map(function (p) { return p.date; });
    var vols = hist.map(function (p) { return p.volume || 0; });
    var n = closes.length, price = closes[n - 1], tail = n;
    var spanDays = { '1W': 7, '1M': 30, '3M': 91, '6M': 182, '1Y': 365 }[period];
    if (spanDays) {
      var tEnd = new Date(dates[n - 1] + 'T00:00:00Z');
      tEnd.setUTCDate(tEnd.getUTCDate() - spanDays);
      var cut = tEnd.toISOString().slice(0, 10), startIdx = 0;
      for (var di = 0; di < n; di++) { if (dates[di] <= cut) startIdx = di; else break; }
      tail = n - startIdx;
    }
    var sc = closes.slice(-tail), rets = [];
    for (var i = 1; i < sc.length; i++) rets.push(sc[i] / sc[i - 1] - 1);
    var vol = stdev(rets) * Math.sqrt(252) * 100, mdd = maxDrawdown(sc);
    var hi = Math.max.apply(null, sc), lo = Math.min.apply(null, sc);
    var volAvg20 = avg(vols.slice(-20)), volAvg60 = avg(vols.slice(-60));
    var volTrend = volAvg60 > 0 ? (volAvg20 / volAvg60 - 1) * 100 : null;
    var label = { '1W': '1 Woche', '1M': '1 Monat', '3M': '3 Monate', '6M': '6 Monate', '1Y': '1 Jahr' }[period] || period;
    return '<div class="card">' +
      '<div class="card-header-dotted"><span class="card-title">Risiko &amp; Volumen</span><span class="period-tag">' + label + '</span></div>' +
      '<div class="metrics-grid-2col" style="margin-bottom: 0;">' +
        metric('Volatilität p. a.', fmt(vol, 1) + ' %') +
        metric('Max. Drawdown', fmt(mdd, 1) + ' %') +
        metric('Abstand zum Hoch', pct(hi > 0 ? (price / hi - 1) * 100 : 0)) +
        metric('Abstand zum Tief', pct(lo > 0 ? (price / lo - 1) * 100 : 0)) +
        metric('Volumen 20T vs. 60T', volTrend === null ? '—' : pct(volTrend, 0)) +
        metric('Unterstützung', window.App.Format.currency(lo, currency, 2)) +
        metric('Widerstand', window.App.Format.currency(hi, currency, 2)) +
        metric('Schlusskurs', window.App.Format.currency(price, currency, 2)) +
      '</div>' +
      '<div class="chart-note">Unterstützung und Widerstand = Tief und Hoch im gewählten Zeitraum.</div>' +
    '</div>';
  }

  /** Diese Karten im Chart-Tab einklappbar machen (wie "Optionen"). */
  var FOLD_SPECS = [
      { title: 'Kurs & Trendlinien', id: 'chart.price', desc: 'Kursverlauf mit SMA 50/200 und VWAP' },
      { title: 'EMA-Trend', id: 'chart.ema', desc: 'Schnelle und langsame EMA mit Kreuzungen' },
      { title: 'KGV-Historie', id: 'chart.peband', label: 'Bewertungs-Historie', desc: 'KGV bzw. KUV der letzten 5 Jahre im Vergleich' },
      { title: 'KUV-Historie', id: 'chart.peband', label: 'Bewertungs-Historie', desc: 'KGV bzw. KUV der letzten 5 Jahre im Vergleich' },
      { title: 'Wochenkerzen', id: 'chart.candles', desc: 'Tages- oder Wochenkerzen, zoombar' },
      { title: 'Tageskerzen', id: 'chart.candles', desc: 'Tages- oder Wochenkerzen, zoombar' },
      { title: 'Heute (5-Min.-Kerzen)', id: 'chart.candles', desc: 'Kerzen von heute, Tages- oder Wochenkerzen, zoombar' },
      { title: 'Marktzyklus-Phase', id: 'chart.cycle', desc: 'In welcher Phase des Zyklus steht die Aktie?' },
      { title: 'Muster & Chart Tools', id: 'chart.patterns', desc: 'Chartmuster, Kerzenmuster und Zeichenwerkzeuge' },
      { title: 'Technisches Bild', id: 'chart.tech', desc: 'Score, Signale, Trend & Volumen, Auffälligkeiten, Boden-Check' },
      { title: 'Indikatoren', id: 'chart.ind', desc: 'Kurs & Trendlinien, EMA, RSI, MACD – zoombar' },
      { title: 'Szenario-Chart', id: 'chart.scenario', desc: 'Mögliche Kurswege bis zu den Analystenzielen' },
      { title: 'RSI (14)', id: 'chart.rsi', desc: 'Überkauft oder überverkauft?' },
      { title: 'MACD (12/26/9)', id: 'chart.macd', desc: 'Trendwechsel-Signal mit Histogramm' }
    ];
  /** Kernaussagen für die zugeklappten Chart-Karten, aus den Tageskursen berechnet. */
  var lastStock = null;
  function chartSummaries(stock) {
    var out = {};
    var hist = (stock && stock.chartHistory) || [];
    var c = hist.map(function (p) { return Number(p.close); }).filter(function (v) { return v > 0; });
    if (c.length < 30) return out;
    var px = c[c.length - 1];
    var pct = function (v) { return (v >= 0 ? '+' : '') + fmt(v, 1) + ' %'; };
    var s50 = lastValid(sma(c, 50)), s200 = lastValid(sma(c, 200));
    if (s200) out.price = 'Kurs ' + (px >= s200 ? 'über' : 'unter') + ' der 200-Tage-Linie (' + pct((px / s200 - 1) * 100) + ')' + (s50 ? ' · SMA 50 ' + (s50 >= s200 ? 'über' : 'unter') + ' SMA 200' : '');
    else if (s50) out.price = 'Kurs ' + (px >= s50 ? 'über' : 'unter') + ' der 50-Tage-Linie (' + pct((px / s50 - 1) * 100) + ')';
    var e20 = lastValid(ema(c, 20)), e50 = lastValid(ema(c, 50));
    if (e20 && e50) out.ema = 'EMA 20 ' + (e20 >= e50 ? 'über' : 'unter') + ' EMA 50 · ' + (e20 >= e50 ? 'Aufwärtstrend' : 'Abwärtstrend');
    var r = lastValid(rsi(c, 14));
    if (r != null) out.rsi = 'RSI ' + fmt(r, 0) + ' · ' + (r < 30 ? 'überverkauft (Erholung möglich)' : r > 70 ? 'überkauft (Rücksetzer möglich)' : 'neutral');
    var m = macd(c), ml = lastValid(m.line), msg = lastValid(m.signal);
    if (ml != null && msg != null) out.macd = 'MACD ' + (ml >= msg ? 'über' : 'unter') + ' der Signallinie · ' + (ml >= msg ? 'Aufwärtsimpuls' : 'Abwärtsimpuls');
    var hi = Math.max.apply(null, c.slice(-252)), lo = Math.min.apply(null, c.slice(-252));
    if (out.price || out.rsi) out.ind = [out.price, out.rsi ? out.rsi.split(' · ')[0] : null].filter(Boolean).join(' · ');
    out.candles = '52 Wochen: ' + pct((px / hi - 1) * 100) + ' unter Hoch, ' + pct((px / lo - 1) * 100) + ' über Tief';
    return out;
  }
  var SUM_KEY = { 'chart.price': 'price', 'chart.ema': 'ema', 'chart.rsi': 'rsi', 'chart.macd': 'macd', 'chart.candles': 'candles', 'chart.ind': 'ind' };
  function fold(root, stock) {
    if (!window.App.UI || !window.App.UI.foldCards) return;
    if (stock) lastStock = stock;
    var sums = {};
    try { sums = chartSummaries(stock || lastStock); } catch (e) { sums = {}; }
    var specs = FOLD_SPECS.map(function (sp) {
      var k = SUM_KEY[sp.id];
      if (!k || !sums[k]) return sp;
      var o = {}; for (var x in sp) o[x] = sp[x];
      o.summary = function () { return sums[k]; };
      return o;
    });
    window.App.UI.foldCards(root, specs);
  }

  return {
    fold: fold,
    render: render, riskVolumeCard: riskVolumeCard, bindTerms: bindTerms,
    _sma: sma, _ema: ema, _rsi: rsi, _macd: macd, _bottom: bottomCheck, _vwap: rollingVwap
  };
})();




