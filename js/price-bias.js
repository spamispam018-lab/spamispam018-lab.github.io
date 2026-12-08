/**
 * js/price-bias.js
 * Kurzfristiges technisches Bias + einfache Prognose-Projektion.
 */
window.App = window.App || {};
window.App.PriceBias = (function () {
  'use strict';
  function rsi(closes, period) {
    period = period || 14;
    if (closes.length < period + 1) return null;
    var gains = 0, losses = 0;
    for (var i = closes.length - period; i < closes.length; i++) {
      var d = closes[i] - closes[i - 1];
      if (d >= 0) gains += d; else losses -= d;
    }
    if (losses === 0) return 100;
    return 100 - 100 / (1 + (gains / period) / (losses / period));
  }
  function ret(closes, days) {
    if (closes.length <= days) return null;
    return closes[closes.length - 1] / closes[closes.length - 1 - days] - 1;
  }
  function compute(stock) {
    var hist = (stock && stock.chartHistory) || [];
    var closes = hist.map(function (p) { return Number(p.close); }).filter(function (v) { return v > 0; });
    if (closes.length < 30) return { bias: 'neutral', strength: 0, reason: 'Zu wenig Historie', details: {} };
    var last = closes[closes.length - 1], r5 = ret(closes, 5), r21 = ret(closes, 21), rsi14 = rsi(closes, 14);
    var score = 0, reasons = [];
    if (r5 > 0.02) { score += 1; reasons.push('5T +' + (r5*100).toFixed(1) + '%'); }
    else if (r5 < -0.02) { score -= 1; reasons.push('5T ' + (r5*100).toFixed(1) + '%'); }
    if (r21 > 0.04) { score += 1; reasons.push('21T +' + (r21*100).toFixed(1) + '%'); }
    else if (r21 < -0.04) { score -= 1; reasons.push('21T ' + (r21*100).toFixed(1) + '%'); }
    if (rsi14 < 35) { score += 1; reasons.push('RSI ' + rsi14.toFixed(0)); }
    else if (rsi14 > 70) { score -= 1; reasons.push('RSI ' + rsi14.toFixed(0)); }
    var bias = score >= 1.5 ? 'bull' : score <= -1.5 ? 'bear' : (Math.abs(score) >= 0.7 ? (score > 0 ? 'bull' : 'bear') : 'neutral');
    var strength = Math.min(3, Math.abs(Math.round(score)));
    return { bias: bias, strength: strength, reason: reasons.slice(0, 3).join(' · ') || 'Kein klares Signal', details: { r5: r5, r21: r21, rsi: rsi14 } };
  }
  function badgeHtml(b) {
    if (!b || !b.strength) return '';
    var c = b.bias === 'bull' ? '#22c55e' : b.bias === 'bear' ? '#ef4444' : '#94a3b8';
    return '<span class="bias-badge" style="display:inline-flex;align-items:center;gap:4px;font-size:0.65rem;font-weight:700;padding:2px 6px;border-radius:10px;background:' + c + '22;color:' + c + ';margin-left:6px;" title="' + b.reason + '">' + (b.bias === 'bull' ? 'Bull' : b.bias === 'bear' ? 'Bear' : 'Neutral') + ' ' + '★'.repeat(b.strength) + '</span>';
  }
  function project(closes, days, biasObj) {
    days = days || 10;
    if (!closes || closes.length < 21) return null;
    var recent = closes.slice(-21), n = recent.length, last = recent[n-1];
    var mx = (n-1)/2, my = recent.reduce(function(a,b){return a+b;},0)/n, sxy=0, sxx=0;
    for (var i=0;i<n;i++) { sxy += (i-mx)*(recent[i]-my); sxx += (i-mx)*(i-mx); }
    var slope = sxx ? sxy/sxx : 0;
    var tilt = biasObj && biasObj.bias === 'bull' ? Math.abs(slope)*0.4*(biasObj.strength||1) : biasObj && biasObj.bias === 'bear' ? -Math.abs(slope)*0.4*(biasObj.strength||1) : 0;
    var path = [last];
    for (var d=1; d<=days; d++) {
      var adj = last + slope * d * 0.5 + tilt * d;
      path.push(Math.max(0.01, adj * 0.8 + last * 0.2));
    }
    return path;
  }
  var KEY = 'app_forecasts_v1';
  function loadAll() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch(e) { return {}; } }
  function saveAll(o) { try { localStorage.setItem(KEY, JSON.stringify(o)); } catch(e) {} }
  function saveForecast(ticker, path, bias) {
    if (!ticker || !path || path.length < 2) return;
    var all = loadAll(), day = new Date().toISOString().slice(0,10);
    all[ticker] = all[ticker] || [];
    if (all[ticker].some(function(f){return f.day===day;})) return;
    all[ticker].push({ day: day, path: path, bias: bias ? bias.bias : 'neutral', ts: Date.now() });
    if (all[ticker].length > 30) all[ticker] = all[ticker].slice(-30);
    saveAll(all);
  }
  function getForecasts(ticker) { return (loadAll()[ticker] || []).slice(); }
  function evaluate(ticker, closes, dates) {
    var fs = getForecasts(ticker);
    if (!fs.length || !closes || closes.length < 10) return null;
    var items = [], abs=0, hits=0, n=0;
    fs.forEach(function(f) {
      var idx = -1;
      if (dates) for (var i=0;i<dates.length;i++) if (String(dates[i]).slice(0,10)===f.day) { idx=i; break; }
      if (idx<0) return;
      var h = Math.min(5, f.path.length-1), fi = idx+h;
      if (fi >= closes.length) return;
      var pred = f.path[h], act = closes[fi];
      if (!(pred>0) || !(act>0)) return;
      var err = (act/pred-1)*100;
      var dp = f.path[h] > f.path[0] ? 1 : -1, da = act > closes[idx] ? 1 : -1;
      abs += Math.abs(err); if (dp===da) hits++; n++;
      items.push({ day: f.day, predicted: pred, actual: act, errorPct: err, hit: dp===da });
    });
    return n ? { n: n, maePct: abs/n, hitRate: hits/n, items: items.slice(-10) } : null;
  }
  return { compute: compute, badgeHtml: badgeHtml, project: project, saveForecast: saveForecast, getForecasts: getForecasts, evaluate: evaluate };
})();
