/**
 * js/charts.js
 * Canvas-Diagramm-Engine.
 * Unterstützt horizontale Referenzlinien in renderLineChart (opts.horizontalLines).
 */
window.App = window.App || {};

window.App.Charts = (function () {
  'use strict';

  var THEME = {
    textColor: '#9ca3af',
    gridColor: 'rgba(255, 255, 255, 0.07)',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    purple: '#6366f1',
    purpleLight: '#818cf8',
    green: '#10b981',
    red: '#ef4444',
    yellow: '#f59e0b',
    blue: '#3b82f6',
    gray: '#4b5563'
  };

  function setupCanvas(canvas) {
    if (!canvas) return null;
    var dpr = window.devicePixelRatio || 1;
    var rect = canvas.getBoundingClientRect();
    var width = rect.width || canvas.parentElement.clientWidth || 320;
    var height = rect.height || 220;

    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';

    var ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    return { ctx: ctx, width: width, height: height };
  }

  function niceStep(raw) {
    if (!isFinite(raw) || raw <= 0) return 1;
    var exp = Math.pow(10, Math.floor(Math.log10(raw)));
    var f = raw / exp;
    var n = f <= 1 ? 1 : (f <= 2 ? 2 : (f <= 5 ? 5 : 10));
    return n * exp;
  }

  function drawGridAndYAxis(ctx, width, height, minVal, maxVal, padding, formatFn) {
    var chartTop = padding.top;
    var chartBottom = height - padding.bottom;
    var chartHeight = chartBottom - chartTop;
    var range = maxVal - minVal;
    if (!isFinite(range) || range <= 0) { range = 1; maxVal = minVal + 1; }

    var step = niceStep(range / 4);
    var ticks = [];
    var first = Math.ceil(minVal / step - 1e-9) * step;
    for (var v = first; v <= maxVal + step * 1e-9 && ticks.length < 12; v += step) {
      ticks.push(Math.abs(v) < step * 1e-9 ? 0 : v);
    }

    ctx.save();
    ctx.font = '10px ' + THEME.fontFamily;
    ctx.fillStyle = THEME.textColor;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    var labels = ticks.map(function (t) { return formatFn ? formatFn(t) : t.toFixed(1); });
    var maxLabelW = 0;
    labels.forEach(function (l) {
      var wl = ctx.measureText(String(l)).width;
      if (wl > maxLabelW) maxLabelW = wl;
    });
    padding.left = Math.max(padding.left, Math.ceil(maxLabelW) + 14);

    ctx.strokeStyle = THEME.gridColor;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);

    ticks.forEach(function (t, i) {
      var y = chartTop + chartHeight - ((t - minVal) / range) * chartHeight;
      ctx.beginPath();
      if (t === 0 && minVal < 0) {
        ctx.setLineDash([]);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      } else {
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = THEME.gridColor;
      }
      ctx.moveTo(padding.left, y);
      ctx.lineTo(width - padding.right, y);
      ctx.stroke();
      ctx.fillText(labels[i], 4, y);
    });
    ctx.restore();
  }

  function renderLineChart(canvas, opts) {
    var setup = setupCanvas(canvas);
    if (!setup) return;
    var ctx = setup.ctx, w = setup.width, h = setup.height;
    var vals = opts.values || [], labels = opts.labels || [], markers = opts.markers || [];
    if (vals.length === 0) return;

    var padding = { top: 20, right: 15, bottom: 25, left: 45 };
    var minVal = Math.min.apply(null, vals), maxVal = Math.max.apply(null, vals);
    var buffer = (maxVal - minVal) * 0.1 || (maxVal * 0.05) || 1;
    minVal -= buffer; maxVal += buffer;

    // NEU: Overlay-Linien (z. B. Trendkanal) in die Y-Skalierung einbeziehen
    if (opts.overlays && opts.overlays.length) {
      opts.overlays.forEach(function (ov) {
        (ov.values || []).forEach(function (v) {
          if (v == null || !isFinite(v)) return;
          if (v < minVal) minVal = v - buffer * 0.25;
          if (v > maxVal) maxVal = v + buffer * 0.25;
        });
      });
    }

    // NEU: horizontale Linien in die Y-Skalierung einbeziehen
    if (opts.horizontalLines && opts.horizontalLines.length) {
      opts.horizontalLines.forEach(function (hl) {
        if (hl.value == null || !isFinite(hl.value)) return;
        if (hl.value < minVal) minVal = hl.value - buffer * 0.25;
        if (hl.value > maxVal) maxVal = hl.value + buffer * 0.25;
      });
    }

    drawGridAndYAxis(ctx, w, h, minVal, maxVal, padding, opts.formatY);

    var chartW = w - padding.left - padding.right;
    var chartH = h - padding.top - padding.bottom;
    var stepX = vals.length > 1 ? chartW / (vals.length - 1) : chartW;

    var points = [];
    for (var i = 0; i < vals.length; i++) {
      var x = padding.left + i * stepX;
      var y = padding.top + chartH - ((vals[i] - minVal) / (maxVal - minVal)) * chartH;
      points.push({ x: x, y: y, val: vals[i], label: labels[i] });
    }

    var grad = ctx.createLinearGradient(0, padding.top, 0, h - padding.bottom);
    grad.addColorStop(0, 'rgba(99, 102, 241, 0.35)');
    grad.addColorStop(1, 'rgba(99, 102, 241, 0.0)');
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (var j = 1; j < points.length; j++) ctx.lineTo(points[j].x, points[j].y);
    ctx.lineTo(points[points.length - 1].x, h - padding.bottom);
    ctx.lineTo(points[0].x, h - padding.bottom);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (var k = 1; k < points.length; k++) ctx.lineTo(points[k].x, points[k].y);
    ctx.strokeStyle = THEME.purpleLight;
    ctx.lineWidth = 2.5;
    ctx.setLineDash([]);
    ctx.stroke();

    // NEU: Overlay-Linien (Trendkanal): values[i] gehört zu Punkt i
    if (opts.overlays && opts.overlays.length) {
      opts.overlays.forEach(function (ov) {
        var vs = ov.values || [];
        ctx.save();
        ctx.strokeStyle = ov.color || THEME.yellow;
        ctx.lineWidth = ov.width || 1.2;
        ctx.setLineDash(ov.dashed ? [5, 4] : []);
        ctx.beginPath();
        var started = false;
        for (var q = 0; q < vs.length && q < points.length; q++) {
          if (vs[q] == null || !isFinite(vs[q])) continue;
          var oy = padding.top + chartH - ((vs[q] - minVal) / (maxVal - minVal)) * chartH;
          oy = Math.max(padding.top, Math.min(h - padding.bottom, oy));
          if (!started) { ctx.moveTo(points[q].x, oy); started = true; } else ctx.lineTo(points[q].x, oy);
        }
        ctx.stroke();
        ctx.restore();
      });
    }

    // NEU: horizontale Referenzlinien (z. B. Xetra-Kurs)
    if (opts.horizontalLines && opts.horizontalLines.length) {
      opts.horizontalLines.forEach(function (hl) {
        if (hl.value == null || !isFinite(hl.value)) return;
        var hy = padding.top + chartH - ((hl.value - minVal) / (maxVal - minVal)) * chartH;
        if (hy < padding.top || hy > h - padding.bottom) return;

        ctx.save();
        ctx.strokeStyle = hl.color || THEME.yellow;
        ctx.lineWidth = hl.width || 1.5;
        ctx.setLineDash(hl.dashed === false ? [] : [6, 4]);
        ctx.beginPath();
        ctx.moveTo(padding.left, hy);
        ctx.lineTo(w - padding.right, hy);
        ctx.stroke();
        ctx.setLineDash([]);

        if (hl.label) {
          ctx.font = 'bold 9px ' + THEME.fontFamily;
          ctx.fillStyle = hl.color || THEME.yellow;
          ctx.textAlign = 'right';
          ctx.textBaseline = 'bottom';
          ctx.fillText(hl.label, w - padding.right - 2, hy - 3);
        }
        ctx.restore();
      });
    }

    ctx.font = '10px ' + THEME.fontFamily;
    ctx.fillStyle = THEME.textColor;
    ctx.textAlign = 'center';
    var labelIndices = [0, Math.floor(labels.length / 2), labels.length - 1];
    labelIndices.forEach(function (idx) {
      if (points[idx] && labels[idx]) ctx.fillText(labels[idx], points[idx].x, h - 6);
    });

    markers.forEach(function (m) {
      if (m.index >= 0 && m.index < points.length) {
        var pt = points[m.index];
        var isBuy = m.type === 'Buy';
        var color = isBuy ? THEME.green : THEME.red;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(pt.x, padding.top);
        ctx.lineTo(pt.x, h - padding.bottom);
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    });
  }

  /** Hinterlegt Zeitabschnitte (shade[i] = true) dezent grün. Punkt i liegt bei padding.left + i * stepX. */
  function drawShade(ctx, shade, n, padding, chartW, chartH) {
    if (!shade || n < 2) return;
    var stepX = chartW / (n - 1);
    ctx.save();
    ctx.fillStyle = 'rgba(16, 185, 129, 0.10)';
    var start = null;
    for (var i = 0; i <= n; i++) {
      var on = i < n && !!shade[i];
      if (on && start === null) start = i;
      if (!on && start !== null) {
        var x0 = padding.left + Math.max(0, start - 0.5) * stepX, x1 = padding.left + Math.min(n - 1, i - 0.5) * stepX;
        ctx.fillRect(x0, padding.top, Math.max(1, x1 - x0), chartH);
        start = null;
      }
    }
    ctx.restore();
  }

  function renderMultiLineChart(canvas, opts) {
    var setup = setupCanvas(canvas);
    if (!setup) return;
    var ctx = setup.ctx, w = setup.width, h = setup.height;
    var series = (opts.series || []).filter(function (sr) { return sr.values && sr.values.length > 0; });
    var labels = opts.labels || [];
    if (series.length === 0) return;

    var padding = { top: 20, right: 15, bottom: 25, left: 45 };
    var allVals = [];
    series.forEach(function (sr) {
      sr.values.forEach(function (v) { if (v !== null && v !== undefined && isFinite(v)) allVals.push(v); });
    });
    if (allVals.length === 0) return;
    var minVal = Math.min.apply(null, allVals), maxVal = Math.max.apply(null, allVals);
    var buffer = (maxVal - minVal) * 0.1 || (maxVal * 0.05) || 1;
    minVal -= buffer; maxVal += buffer;

    drawGridAndYAxis(ctx, w, h, minVal, maxVal, padding, opts.formatY);

    var chartW = w - padding.left - padding.right;
    var chartH = h - padding.top - padding.bottom;
    var n0 = Math.max.apply(null, series.map(function (sr) { return sr.values.length; }));
    var stepX0 = n0 > 1 ? chartW / (n0 - 1) : chartW;
    drawShade(ctx, opts.shade, n0, padding, chartW, chartH);

    series.forEach(function (sr) {
      var n = sr.values.length;
      var offset = n0 - n;
      var started = false;
      ctx.beginPath();
      for (var i = 0; i < n; i++) {
        var v = sr.values[i];
        if (v === null || v === undefined || !isFinite(v)) { started = false; continue; }
        var x = padding.left + (i + offset) * stepX0;
        var y = padding.top + chartH - ((v - minVal) / (maxVal - minVal)) * chartH;
        if (!started) { ctx.moveTo(x, y); started = true; } else { ctx.lineTo(x, y); }
      }
      ctx.strokeStyle = sr.color || THEME.purpleLight;
      ctx.lineWidth = sr.width || 2;
      ctx.setLineDash(sr.dash || []);
      ctx.stroke();
      ctx.setLineDash([]);
    });

    // Kauf-/Verkaufsmarken (Dreiecke) auf der ersten Reihe: opts.markers = [{ index, type: 'Buy' | 'Sell' }]
    (opts.markers || []).forEach(function (m) {
      var base = series[0], v = base.values[m.index - (n0 - base.values.length)];
      if (v === null || v === undefined || !isFinite(v) || m.index < 0 || m.index >= n0) return;
      var mx = padding.left + m.index * stepX0;
      var my = padding.top + chartH - ((v - minVal) / (maxVal - minVal)) * chartH;
      var buy = m.type === 'Buy';
      ctx.save();
      ctx.fillStyle = buy ? '#10b981' : '#ef4444';
      ctx.strokeStyle = 'rgba(0,0,0,0.35)';
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      var sz = (opts.markers || []).length > 60 ? 3 : 4.5;   // bei vielen Trades kleiner zeichnen
      if (buy) { ctx.moveTo(mx, my + 2); ctx.lineTo(mx - sz, my + 2 + sz * 1.7); ctx.lineTo(mx + sz, my + 2 + sz * 1.7); }
      else { ctx.moveTo(mx, my - 2); ctx.lineTo(mx - sz, my - 2 - sz * 1.7); ctx.lineTo(mx + sz, my - 2 - sz * 1.7); }
      ctx.closePath();
      ctx.fill(); ctx.stroke();
      ctx.restore();
    });

    ctx.font = '10px ' + THEME.fontFamily;
    ctx.fillStyle = THEME.textColor;
    ctx.textAlign = 'center';
    [0, Math.floor(n0 / 2), n0 - 1].forEach(function (idx) {
      if (labels[idx]) ctx.fillText(labels[idx], padding.left + idx * stepX0, h - 6);
    });
  }

  function renderIndicatorChart(canvas, opts) {
    var setup = setupCanvas(canvas);
    if (!setup) return;
    var ctx = setup.ctx, w = setup.width, h = setup.height;
    var labels = opts.labels || [], lines = opts.lines || [], bars = opts.bars || null;
    var n = labels.length;
    if (n < 2) return;

    var padding = { top: 14, right: 15, bottom: 22, left: 45 };
    var vals = [];
    lines.forEach(function (ln) { ln.values.forEach(function (v) { if (v !== null && isFinite(v)) vals.push(v); }); });
    if (bars) bars.forEach(function (v) { if (v !== null && isFinite(v)) vals.push(v); });
    if (vals.length === 0) return;
    var minVal = (opts.min !== undefined) ? opts.min : Math.min.apply(null, vals);
    var maxVal = (opts.max !== undefined) ? opts.max : Math.max.apply(null, vals);
    if (opts.min === undefined || opts.max === undefined) {
      var buf = (maxVal - minVal) * 0.1 || 1;
      if (opts.min === undefined) minVal -= buf;
      if (opts.max === undefined) maxVal += buf;
    }

    drawGridAndYAxis(ctx, w, h, minVal, maxVal, padding, opts.formatY);

    var chartW = w - padding.left - padding.right;
    var chartH = h - padding.top - padding.bottom;
    var stepX = chartW / (n - 1);
    function yOf(v) { return padding.top + chartH - ((v - minVal) / (maxVal - minVal)) * chartH; }
    drawShade(ctx, opts.shade, n, padding, chartW, chartH);

    (opts.refLines || []).forEach(function (rl) {
      ctx.save();
      ctx.strokeStyle = rl.color || THEME.gray;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(padding.left, yOf(rl.value));
      ctx.lineTo(w - padding.right, yOf(rl.value));
      ctx.stroke();
      ctx.restore();
    });

    if (bars) {
      var zeroY = yOf(0);
      var bw = Math.max(1, stepX * 0.7);
      for (var b = 0; b < bars.length; b++) {
        var bv = bars[b];
        if (bv === null || !isFinite(bv)) continue;
        ctx.fillStyle = bv >= 0 ? 'rgba(16, 185, 129, 0.55)' : 'rgba(239, 68, 68, 0.55)';
        var by = yOf(bv);
        ctx.fillRect(padding.left + b * stepX - bw / 2, Math.min(by, zeroY), bw, Math.abs(by - zeroY) || 1);
      }
    }

    lines.forEach(function (ln) {
      var started = false;
      ctx.beginPath();
      for (var i = 0; i < ln.values.length; i++) {
        var v = ln.values[i];
        if (v === null || v === undefined || !isFinite(v)) { started = false; continue; }
        var x = padding.left + i * stepX;
        if (!started) { ctx.moveTo(x, yOf(v)); started = true; } else { ctx.lineTo(x, yOf(v)); }
      }
      ctx.strokeStyle = ln.color || THEME.purpleLight;
      ctx.lineWidth = ln.width || 1.8;
      ctx.setLineDash([]);
      ctx.stroke();
    });

    ctx.font = '10px ' + THEME.fontFamily;
    ctx.fillStyle = THEME.textColor;
    ctx.textAlign = 'center';
    [0, Math.floor(n / 2), n - 1].forEach(function (idx) {
      if (labels[idx]) ctx.fillText(labels[idx], padding.left + idx * stepX, h - 6);
    });
  }

  function renderGroupedBarChart(canvas, opts) {
    var setup = setupCanvas(canvas);
    if (!setup) return;
    var ctx = setup.ctx, w = setup.width, h = setup.height;
    var labels = opts.labels || [], series = opts.series || [];
    if (labels.length === 0 || series.length === 0) return;

    var padding = { top: 20, right: 15, bottom: 25, left: 45 };
    var allVals = [];
    series.forEach(function (s) { allVals = allVals.concat(s.data); });
    var dataMin = Math.min.apply(null, allVals), dataMax = Math.max.apply(null, allVals);
    var minVal = Math.min(0, dataMin), maxVal = Math.max(0, dataMax);
    if (minVal < 0) minVal = minVal * 1.1;
    if (maxVal > 0) maxVal = maxVal * 1.15;
    if (maxVal === minVal) maxVal = minVal + 1;

    drawGridAndYAxis(ctx, w, h, minVal, maxVal, padding, opts.formatY);

    var chartW = w - padding.left - padding.right;
    var chartH = h - padding.top - padding.bottom;
    var groupW = chartW / labels.length;
    var barPadding = 4;
    var barW = (groupW - 16) / series.length;

    labels.forEach(function (label, gIdx) {
      var groupX = padding.left + gIdx * groupW + 8;
      series.forEach(function (s, sIdx) {
        var val = s.data[gIdx] || 0;
        var yZero = padding.top + chartH - ((0 - minVal) / (maxVal - minVal)) * chartH;
        var yVal = padding.top + chartH - ((val - minVal) / (maxVal - minVal)) * chartH;
        var barX = groupX + sIdx * barW;
        var barY = Math.min(yZero, yVal);
        var barH = Math.abs(yZero - yVal);
        if (barH < 0.5) return;

        var negColor = s.negColor || (sIdx === 0 ? '#ef4444' : '#b91c1c');
        var barColor = (s.colors && s.colors[gIdx]) || s.color || THEME.purple;
        ctx.fillStyle = val < 0 ? negColor : barColor;
        ctx.beginPath();
        var radii = val >= 0 ? [3, 3, 0, 0] : [0, 0, 3, 3];
        ctx.roundRect ? ctx.roundRect(barX, barY, barW - barPadding, barH, radii) : ctx.rect(barX, barY, barW - barPadding, barH);
        ctx.fill();
      });

      ctx.font = '10px ' + THEME.fontFamily;
      ctx.fillStyle = THEME.textColor;
      ctx.textAlign = 'center';
      ctx.fillText(label, groupX + (groupW - 16) / 2, h - 8);
    });
  }

  function renderDonutChart(canvas, opts) {
    var setup = setupCanvas(canvas);
    if (!setup) return;
    var ctx = setup.ctx, w = setup.width, h = setup.height;
    var items = opts.data || [];
    var total = 0;
    items.forEach(function (it) { total += it.value; });
    if (total === 0) return;

    var centerX = w / 2, centerY = h / 2;
    var radius = Math.min(centerX, centerY) - 15;
    var innerRadius = radius * 0.65;
    var currentAngle = -Math.PI / 2;

    items.forEach(function (item) {
      var sliceAngle = (item.value / total) * (Math.PI * 2);
      ctx.beginPath();
      ctx.arc(centerX, centerY, radius, currentAngle, currentAngle + sliceAngle);
      ctx.arc(centerX, centerY, innerRadius, currentAngle + sliceAngle, currentAngle, true);
      ctx.closePath();
      ctx.fillStyle = item.color;
      ctx.fill();
      currentAngle += sliceAngle;
    });

    if (opts.totalText) {
      var css = getComputedStyle(canvas);
      var textColor = css.getPropertyValue('--text-main').trim() || '#ffffff';
      var dimColor = css.getPropertyValue('--text-muted').trim() || THEME.textColor;
      ctx.font = 'bold 20px ' + THEME.fontFamily;
      ctx.fillStyle = textColor;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(opts.totalText, centerX, centerY - 6);
      ctx.font = '10px ' + THEME.fontFamily;
      ctx.fillStyle = dimColor;
      ctx.fillText(opts.subText || 'Konsens', centerX, centerY + 14);
    }
  }

  function renderStackedBarChart(canvas, opts) {
    var setup = setupCanvas(canvas);
    if (!setup) return;
    var ctx = setup.ctx, w = setup.width, h = setup.height;
    var labels = opts.labels || [], stacks = opts.stacks || [];
    if (labels.length === 0 || stacks.length === 0) return;

    var padding = { top: 15, right: 10, bottom: 25, left: 10 };
    var chartW = w - padding.left - padding.right;
    var chartH = h - padding.top - padding.bottom;
    var barW = chartW / labels.length * 0.55;

    var keys = [
      { key: 'strongBuy', color: '#059669' },
      { key: 'buy', color: '#10b981' },
      { key: 'hold', color: '#f59e0b' },
      { key: 'sell', color: '#ef4444' },
      { key: 'strongSell', color: '#b91c1c' }
    ];

    labels.forEach(function (label, idx) {
      var stack = stacks[idx] || {};
      var sum = 0;
      keys.forEach(function (k) { sum += (stack[k.key] || 0); });
      if (sum === 0) return;

      var x = padding.left + idx * (chartW / labels.length) + ((chartW / labels.length - barW) / 2);
      var currentY = padding.top + chartH;

      keys.forEach(function (k) {
        var count = stack[k.key] || 0;
        var segH = (count / sum) * chartH;
        currentY -= segH;
        ctx.fillStyle = k.color;
        ctx.fillRect(x, currentY, barW, segH);
      });

      ctx.font = '10px ' + THEME.fontFamily;
      ctx.fillStyle = THEME.textColor;
      ctx.textAlign = 'center';
      ctx.fillText(label, x + barW / 2, h - 8);
    });
  }

  function renderCandleChart(canvas, opts) {
    var setup = setupCanvas(canvas);
    if (!setup) return;
    var ctx = setup.ctx, w = setup.width, h = setup.height;
    var candles = opts.candles || [], labels = opts.labels || [];
    if (candles.length === 0) return;

    var padding = { top: 16, right: 12, bottom: 25, left: 45 };
    var lo = Infinity, hi = -Infinity;
    candles.forEach(function (c) { lo = Math.min(lo, c.l); hi = Math.max(hi, c.h); });
    (opts.lines || []).forEach(function (ln) {
      ln.values.forEach(function (v) {
        if (v !== null && v !== undefined && isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
      });
    });
    var pad = (hi - lo) * 0.06 || 1;
    var minVal = lo - pad, maxVal = hi + pad;

    drawGridAndYAxis(ctx, w, h, minVal, maxVal, padding, opts.formatY);

    var chartW = w - padding.left - padding.right;
    var chartH = h - padding.top - padding.bottom;
    var step = chartW / candles.length;
    var bodyW = Math.max(2, Math.min(14, step * 0.68));
    function xOf(i) { return padding.left + (i + 0.5) * step; }
    function yOf(v) { return padding.top + chartH - ((v - minVal) / (maxVal - minVal)) * chartH; }

    // Zonen (Order Blocks, Fair Value Gaps) und Linien (Flaggen-Kanal) hinter den Kerzen
    if ((opts.zones && opts.zones.length) || (opts.segments && opts.segments.length)) {
      ctx.save();
      ctx.beginPath(); ctx.rect(padding.left, padding.top, chartW, chartH); ctx.clip();
      (opts.zones || []).forEach(function (z) {
        var x1 = xOf(z.from) - step / 2, x2 = xOf(z.to == null ? candles.length - 1 : z.to) + step / 2;
        var y1 = yOf(z.top), y2 = yOf(z.bottom);
        ctx.fillStyle = z.fill || 'rgba(59,130,246,.18)';
        ctx.fillRect(x1, y1, Math.max(2, x2 - x1), Math.max(1.5, y2 - y1));
        ctx.strokeStyle = z.stroke || 'rgba(59,130,246,.6)'; ctx.lineWidth = 1;
        ctx.strokeRect(x1, y1, Math.max(2, x2 - x1), Math.max(1.5, y2 - y1));
        if (z.label) {
          ctx.font = '700 9px ' + THEME.fontFamily; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
          ctx.fillStyle = z.stroke || '#3b82f6';
          ctx.fillText(z.label, Math.max(padding.left + 2, x1 + 2), y1 - 1);
        }
      });
      (opts.segments || []).forEach(function (g) {
        ctx.strokeStyle = g.color || 'rgba(255,255,255,.7)'; ctx.lineWidth = g.width || 1.4;
        ctx.setLineDash(g.dash ? [4, 3] : []);
        ctx.beginPath(); ctx.moveTo(xOf(g.x1), yOf(g.y1)); ctx.lineTo(xOf(g.x2), yOf(g.y2)); ctx.stroke();
      });
      ctx.setLineDash([]);
      ctx.restore();
    }

    candles.forEach(function (c, i) {
      var up = c.c >= c.o;
      var color = up ? THEME.green : THEME.red;
      var x = xOf(i);
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x, yOf(c.h));
      ctx.lineTo(x, yOf(c.l));
      ctx.stroke();
      var yTop = yOf(Math.max(c.o, c.c));
      var yBot = yOf(Math.min(c.o, c.c));
      ctx.fillRect(x - bodyW / 2, yTop, bodyW, Math.max(1, yBot - yTop));
    });

    (opts.lines || []).forEach(function (ln) {
      ctx.strokeStyle = ln.color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      var started = false;
      ln.values.forEach(function (v, i) {
        if (v === null || v === undefined || !isFinite(v)) return;
        if (!started) { ctx.moveTo(xOf(i), yOf(v)); started = true; } else { ctx.lineTo(xOf(i), yOf(v)); }
      });
      ctx.stroke();
    });

    // Kerzenmuster: Dreieck unter (bullisch) bzw. über (bärisch) der Kerze, Punkt bei neutral
    (opts.markers || []).forEach(function (m) {
      var cc = candles[m.index];
      if (!cc) return;
      var x = xOf(m.index), sz = Math.max(3, Math.min(5, step * 0.4));
      ctx.save();
      ctx.fillStyle = m.type === 'bull' ? '#22c55e' : m.type === 'bear' ? '#f43f5e' : '#f59e0b';
      ctx.strokeStyle = 'rgba(0,0,0,.4)';
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      if (m.type === 'bull') { var yb = yOf(cc.l) + 4; ctx.moveTo(x, yb); ctx.lineTo(x - sz, yb + sz * 1.6); ctx.lineTo(x + sz, yb + sz * 1.6); }
      else if (m.type === 'bear') { var yt = yOf(cc.h) - 4; ctx.moveTo(x, yt); ctx.lineTo(x - sz, yt - sz * 1.6); ctx.lineTo(x + sz, yt - sz * 1.6); }
      else { ctx.arc(x, yOf(cc.h) - 6, sz * 0.7, 0, Math.PI * 2); }
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.restore();
    });

    ctx.font = '10px ' + THEME.fontFamily;
    ctx.fillStyle = THEME.textColor;
    ctx.textAlign = 'center';
    var n = candles.length;
    [0, Math.floor(n / 3), Math.floor(2 * n / 3), n - 1].forEach(function (idx, k, arr) {
      if (arr.indexOf(idx) !== k) return;
      var lx = Math.max(padding.left + 14, Math.min(w - padding.right - 14, xOf(idx)));
      if (labels[idx]) ctx.fillText(labels[idx], lx, h - 6);
    });
  }

  function renderRadarChart(canvas, opts) {
    var setup = setupCanvas(canvas);
    if (!setup) return;
    var ctx = setup.ctx, w = setup.width, h = setup.height;
    var axes = opts.axes || [];
    var series = opts.series || [];
    if (axes.length < 3 || series.length === 0) return;

    var cx = w / 2, cy = h / 2;
    var radius = Math.min(w, h) / 2 - 34;
    var n = axes.length;
    var angleStep = (Math.PI * 2) / n;
    var startAngle = -Math.PI / 2;
    var maxVal = 5;

    var css = getComputedStyle(canvas);
    var dim = css.getPropertyValue('--text-dim').trim() || '#94a3b8';

    for (var ring = 1; ring <= 5; ring++) {
      ctx.beginPath();
      for (var i = 0; i <= n; i++) {
        var ang = startAngle + i * angleStep;
        var r = (ring / maxVal) * radius;
        var x = cx + Math.cos(ang) * r;
        var y = cy + Math.sin(ang) * r;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = 'rgba(148,163,184,.18)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    for (var a = 0; a < n; a++) {
      var angA = startAngle + a * angleStep;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(angA) * radius, cy + Math.sin(angA) * radius);
      ctx.strokeStyle = 'rgba(148,163,184,.22)';
      ctx.stroke();
    }

    ctx.font = '10px ' + THEME.fontFamily;
    ctx.fillStyle = dim;
    for (var la = 0; la < n; la++) {
      var angL = startAngle + la * angleStep;
      var lx = cx + Math.cos(angL) * (radius + 18);
      var ly = cy + Math.sin(angL) * (radius + 18);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(axes[la], lx, ly);
    }

    series.forEach(function (sr) {
      var vals = sr.values || [];
      ctx.beginPath();
      for (var i = 0; i <= n; i++) {
        var v = vals[i % n] || 0;
        var angS = startAngle + i * angleStep;
        var rS = (Math.max(0, Math.min(maxVal, v)) / maxVal) * radius;
        var xs = cx + Math.cos(angS) * rS;
        var ys = cy + Math.sin(angS) * rS;
        if (i === 0) ctx.moveTo(xs, ys); else ctx.lineTo(xs, ys);
      }
      ctx.closePath();
      ctx.strokeStyle = sr.color || THEME.purple;
      ctx.fillStyle = (sr.color || THEME.purple) + '22';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fill();
    });
  }

  function renderBandChart(canvas, opts) {
    var setup = setupCanvas(canvas);
    if (!setup) return;
    var ctx = setup.ctx, w = setup.width, h = setup.height;
    var labels = opts.labels || [];
    var peValues = opts.peValues || [];
    if (labels.length === 0 || peValues.length === 0) return;

    var padding = { top: 16, right: 15, bottom: 25, left: 45 };
    var validVals = peValues.filter(function (v) { return v !== null && isFinite(v) && v > 0; });
    if (validVals.length === 0) return;
    var minVal = Math.min.apply(null, validVals);
    var maxVal = Math.max.apply(null, validVals);
    (opts.bands || []).forEach(function (b) {
      if (b.value && isFinite(b.value)) {
        if (b.value < minVal) minVal = b.value;
        if (b.value > maxVal) maxVal = b.value;
      }
    });
    var buffer = (maxVal - minVal) * 0.1 || 1;
    minVal -= buffer; maxVal += buffer;

    drawGridAndYAxis(ctx, w, h, minVal, maxVal, padding, opts.formatY);

    var chartW = w - padding.left - padding.right;
    var chartH = h - padding.top - padding.bottom;
    var stepX = peValues.length > 1 ? chartW / (peValues.length - 1) : chartW;
    function yOf(v) { return padding.top + chartH - ((v - minVal) / (maxVal - minVal)) * chartH; }

    (opts.bands || []).forEach(function (b) {
      if (b.value == null || !isFinite(b.value)) return;
      var y = yOf(b.value);
      ctx.save();
      ctx.strokeStyle = b.color || 'rgba(148,163,184,.4)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(padding.left, y);
      ctx.lineTo(w - padding.right, y);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = b.color || dimColor(canvas);
      ctx.font = '9px ' + THEME.fontFamily;
      ctx.textAlign = 'right';
      ctx.fillText(b.label || '', w - padding.right - 2, y - 3);
    });

    var started = false;
    ctx.beginPath();
    peValues.forEach(function (v, i) {
      if (v === null || !isFinite(v) || v <= 0) { started = false; return; }
      var x = padding.left + i * stepX;
      if (!started) { ctx.moveTo(x, yOf(v)); started = true; } else ctx.lineTo(x, yOf(v));
    });
    ctx.strokeStyle = THEME.purpleLight;
    ctx.lineWidth = 2;
    ctx.setLineDash([]);
    ctx.stroke();

    ctx.font = '10px ' + THEME.fontFamily;
    ctx.fillStyle = THEME.textColor;
    ctx.textAlign = 'center';
    [0, Math.floor(labels.length / 2), labels.length - 1].forEach(function (idx) {
      if (labels[idx]) ctx.fillText(labels[idx], padding.left + idx * stepX, h - 6);
    });
  }

  /* ======================================================================================
   * Zoom für alle Index-basierten Diagramme: zwei Finger = zoomen, ein Finger seitwärts = verschieben,
   * Doppeltippen = zurück. Desktop: Strg/⌘ + Mausrad bzw. Trackpad-Pinch, Doppelklick = zurück.
   * ====================================================================================== */
  function padLeft(arr, n) {
    if (!Array.isArray(arr) || arr.length >= n) return arr;
    var out = new Array(n - arr.length);
    for (var i = 0; i < out.length; i++) out[i] = null;
    return out.concat(arr);
  }
  function seriesLen(fn, o) {
    if (fn === 'renderCandleChart') return (o.candles || []).length;
    if (fn === 'renderMultiLineChart') return Math.max.apply(null, [0].concat((o.series || []).map(function (s) { return (s.values || []).length; })));
    if (fn === 'renderLineChart') return (o.values || []).length;
    if (fn === 'renderBandChart') return (o.peValues || []).length;
    return (o.labels || []).length;
  }
  function sliceOpts(o, n, a, b) {
    var r = Object.assign({}, o);
    ['labels', 'candles', 'values', 'bars', 'peValues', 'shade'].forEach(function (k) {
      if (Array.isArray(r[k])) r[k] = padLeft(r[k], n).slice(a, b);
    });
    ['series', 'lines', 'overlays'].forEach(function (k) {
      if (Array.isArray(r[k])) r[k] = r[k].map(function (s) { return Object.assign({}, s, { values: padLeft(s.values || [], n).slice(a, b) }); });
    });
    if (Array.isArray(r.markers)) r.markers = r.markers.filter(function (m) { return m.index >= a && m.index < b; }).map(function (m) { return Object.assign({}, m, { index: m.index - a }); });
    if (Array.isArray(r.zones)) r.zones = r.zones.filter(function (z) { return (z.to == null || z.to >= a) && z.from < b; })
      .map(function (z) { return Object.assign({}, z, { from: Math.max(-0.5, z.from - a), to: z.to == null ? null : Math.min(b - a - 1, z.to - a) }); });
    if (Array.isArray(r.segments)) r.segments = r.segments.filter(function (g) { return Math.max(g.x1, g.x2) >= a && Math.min(g.x1, g.x2) < b; })
      .map(function (g) { return Object.assign({}, g, { x1: g.x1 - a, x2: g.x2 - a }); });
    return r;
  }
  function zDraw(canvas) {
    var z = canvas._z;
    if (!z) return;
    var full = z.a <= 0 && z.b >= z.n;
    api[z.fn](canvas, full ? z.opts : sliceOpts(z.opts, z.n, z.a, z.b));
    if (!full) {
      var ctx = canvas.getContext('2d'), w = canvas.width / (window.devicePixelRatio || 1);
      ctx.save();
      ctx.font = '600 10px ' + THEME.fontFamily;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      var txt = '🔍 ' + (z.b - z.a) + ' von ' + z.n + ' · Doppeltippen = alles';
      var tw = ctx.measureText(txt).width;
      ctx.fillStyle = 'rgba(15,17,26,0.75)';
      ctx.fillRect(w - tw - 14, 2, tw + 10, 15);
      ctx.fillStyle = THEME.purpleLight;
      ctx.fillText(txt, w - 9, 4);
      ctx.restore();
    }
    if (typeof z.onView === 'function') z.onView(z.a, z.b, z.n);
  }
  function zSet(canvas, a, b) {
    var z = canvas._z, minSpan = Math.min(z.n, Math.max(8, z.minSpan || 8));
    var span = Math.max(minSpan, Math.min(z.n, Math.round(b - a)));
    a = Math.round(a);
    if (a < 0) a = 0;
    if (a + span > z.n) a = z.n - span;
    if (a === z.a && a + span === z.b) return;
    z.a = a; z.b = a + span;
    if (!z.raf) z.raf = requestAnimationFrame(function () { z.raf = 0; zDraw(canvas); });
    zSync(canvas);
  }
  // Diagramme einer Gruppe (z. B. Kurs, EMA, RSI, MACD derselben Aktie) zoomen gemeinsam
  var zGroups = {};
  function zSync(canvas) {
    var z = canvas._z;
    if (!z || !z.group) return;
    zGroups[z.group] = (zGroups[z.group] || []).filter(function (c) { return document.body.contains(c); });
    zGroups[z.group].forEach(function (c) {
      var p = c._z;
      if (c === canvas || !p || p.n !== z.n || (p.a === z.a && p.b === z.b)) return;
      p.a = z.a; p.b = z.b;
      if (!p.raf) p.raf = requestAnimationFrame(function () { p.raf = 0; zDraw(c); });
    });
  }
  function zBind(canvas) {
    if (canvas._zBound) return;
    canvas._zBound = true;
    canvas.style.touchAction = 'pan-y';
    var pts = {}, pinch = null, drag = null, lastTap = 0, lastTapX = 0;
    var areaFrac = function (clientX) {
      var r = canvas.getBoundingClientRect(), left = 45, right = 14;
      return Math.max(0, Math.min(1, (clientX - r.left - left) / Math.max(1, r.width - left - right)));
    };
    canvas.addEventListener('pointerdown', function (e) {
      pts[e.pointerId] = { x: e.clientX, y: e.clientY };
      var ids = Object.keys(pts), z = canvas._z;
      if (!z) return;
      if (ids.length === 2) {
        var p1 = pts[ids[0]], p2 = pts[ids[1]];
        pinch = { d0: Math.abs(p1.x - p2.x) || 1, a0: z.a, b0: z.b, fc: areaFrac((p1.x + p2.x) / 2) };
        drag = null;
      } else if (ids.length === 1) {
        drag = { x0: e.clientX, y0: e.clientY, a0: z.a, b0: z.b, moved: false };
      }
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!pts[e.pointerId]) return;
      pts[e.pointerId] = { x: e.clientX, y: e.clientY };
      var z = canvas._z, ids = Object.keys(pts);
      if (!z) return;
      if (pinch && ids.length >= 2) {
        var p1 = pts[ids[0]], p2 = pts[ids[1]], d = Math.abs(p1.x - p2.x) || 1;
        var span0 = pinch.b0 - pinch.a0, span = span0 * pinch.d0 / d, center = pinch.a0 + pinch.fc * span0;
        zSet(canvas, center - pinch.fc * span, center - pinch.fc * span + span);
        e.preventDefault();
      } else if (drag && (z.a > 0 || z.b < z.n)) {
        var dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
        if (!drag.moved && Math.abs(dx) < 6) return;
        if (!drag.moved && Math.abs(dy) > Math.abs(dx)) { drag = null; return; }
        drag.moved = true;
        var r = canvas.getBoundingClientRect(), spanD = drag.b0 - drag.a0;
        var shift = -dx / Math.max(1, r.width - 59) * spanD;
        zSet(canvas, drag.a0 + shift, drag.b0 + shift);
        e.preventDefault();
      }
    });
    var up = function (e) {
      var was = pts[e.pointerId];
      delete pts[e.pointerId];
      if (Object.keys(pts).length < 2) pinch = null;
      if (e.type === 'pointerup' && was && !pinch && (!drag || !drag.moved)) {
        var now = Date.now();
        if (now - lastTap < 320 && Math.abs(e.clientX - lastTapX) < 30) {
          var z = canvas._z;
          if (z && (z.a > 0 || z.b < z.n)) { z.a = 0; z.b = z.n; zDraw(canvas); zSync(canvas); }
          lastTap = 0;
        } else { lastTap = now; lastTapX = e.clientX; }
      }
      if (!Object.keys(pts).length) drag = null;
    };
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('pointerleave', function (e) { if (e.pointerType === 'mouse') up(e); });
    canvas.addEventListener('wheel', function (e) {
      if (!(e.ctrlKey || e.metaKey)) return;
      var z = canvas._z;
      if (!z) return;
      e.preventDefault();
      var f = areaFrac(e.clientX), span = z.b - z.a, ns = span * Math.exp(e.deltaY * 0.01), c = z.a + f * span;
      zSet(canvas, c - f * ns, c - f * ns + ns);
    }, { passive: false });
    canvas.addEventListener('dblclick', function () { var z = canvas._z; if (z) { z.a = 0; z.b = z.n; zDraw(canvas); zSync(canvas); } });
  }
  // Nach Größenänderung (auch beim Aufklappen einer Karte) zoombare Diagramme neu zeichnen
  var zAll = [], zResizeT = 0;
  window.addEventListener('resize', function () {
    clearTimeout(zResizeT);
    zResizeT = setTimeout(function () {
      zAll = zAll.filter(function (c) { return document.body.contains(c); });
      zAll.forEach(function (c) { if (c.getBoundingClientRect().width > 0) zDraw(c); });
    }, 60);
  });
  /** Diagramm zeichnen und zoombar machen. Bei neuen Daten mit anderer Länge wird der Zoom zurückgesetzt. */
  function zoomable(canvas, fn, opts, extra) {
    if (!canvas || !api[fn]) return;
    var n = seriesLen(fn, opts || {});
    var z = canvas._z || (canvas._z = { a: 0, b: n });
    z.fn = fn; z.opts = opts; z.onView = extra && extra.onView; z.minSpan = extra && extra.minSpan;
    if (z.n !== n || (extra && extra.reset)) { z.n = n; z.a = 0; z.b = n; }
    z.group = extra && extra.group;
    if (z.group) {
      var g = zGroups[z.group] = (zGroups[z.group] || []).filter(function (c) { return document.body.contains(c) && c !== canvas; });
      g.push(canvas);
      var peer = g.filter(function (c) { return c !== canvas && c._z && c._z.n === n; })[0];   // neues Diagramm übernimmt den Zoom der Gruppe
      if (peer && !(extra && extra.reset)) { z.a = peer._z.a; z.b = peer._z.b; }
    }
    zBind(canvas);
    if (zAll.indexOf(canvas) === -1) zAll.push(canvas);
    zDraw(canvas);
  }

  function dimColor(canvas) {
    var css = getComputedStyle(canvas);
    return css.getPropertyValue('--text-dim').trim() || '#94a3b8';
  }

  var api = {
    renderLineChart: renderLineChart,
    renderMultiLineChart: renderMultiLineChart,
    renderIndicatorChart: renderIndicatorChart,
    renderGroupedBarChart: renderGroupedBarChart,
    renderCandleChart: renderCandleChart,
    renderDonutChart: renderDonutChart,
    renderStackedBarChart: renderStackedBarChart,
    renderRadarChart: renderRadarChart,
    renderBandChart: renderBandChart,
    zoomable: zoomable
  };
  return api;
})();