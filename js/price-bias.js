/**
 * js/price-bias.js
 * Kurzfristiges technisches Bias-Signal auf Basis der verfügbaren Chart-Historie
 * und Mustererkennung. Keine Prognose – nur ein Richtungshinweis aus technischen Signalen.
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
    var rs = (gains / period) / (losses / period);
    return 100 - 100 / (1 + rs);
  }

  function ret(closes, days) {
    if (closes.length <= days) return null;
    var a = closes[closes.length - 1];
    var b = closes[closes.length - 1 - days];
    return b > 0 ? a / b - 1 : null;
  }

  /**
   * Berechnet ein Bias aus der chartHistory (close-only reicht).
   * Optional: stock.chartHistory mit OHLC für Kerzenmuster.
   *
   * Rückgabe: { bias: 'bull'|'bear'|'neutral', strength: 0-3, reason: string, details: object }
   */
  function compute(stock) {
    var hist = (stock && stock.chartHistory) || [];
    var closes = hist.map(function (p) { return Number(p.close); }).filter(function (v) { return v > 0; });
    if (closes.length < 30) {
      return { bias: 'neutral', strength: 0, reason: 'Zu wenig Historie', details: {} };
    }

    var last = closes[closes.length - 1];
    var r5 = ret(closes, 5);
    var r21 = ret(closes, 21);
    var r63 = ret(closes, 63);
    var rsi14 = rsi(closes, 14);

    var score = 0;
    var reasons = [];

    // Momentum
    if (r5 !== null) {
      if (r5 > 0.02) { score += 1; reasons.push('5T +' + (r5 * 100).toFixed(1) + '%'); }
      else if (r5 < -0.02) { score -= 1; reasons.push('5T ' + (r5 * 100).toFixed(1) + '%'); }
    }
    if (r21 !== null) {
      if (r21 > 0.04) { score += 1; reasons.push('21T +' + (r21 * 100).toFixed(1) + '%'); }
      else if (r21 < -0.04) { score -= 1; reasons.push('21T ' + (r21 * 100).toFixed(1) + '%'); }
    }

    // RSI
    if (rsi14 !== null) {
      if (rsi14 < 35) { score += 1; reasons.push('RSI ' + rsi14.toFixed(0) + ' (oversold)'); }
      else if (rsi14 > 70) { score -= 1; reasons.push('RSI ' + rsi14.toFixed(0) + ' (overbought)'); }
    }

    // SMA50 Abstand
    if (closes.length >= 50) {
      var sma50 = closes.slice(-50).reduce(function (a, b) { return a + b; }, 0) / 50;
      var dist = last / sma50 - 1;
      if (dist > 0.03) { score += 0.5; reasons.push('>über SMA50'); }
      else if (dist < -0.03) { score -= 0.5; reasons.push('unter SMA50'); }
    }

    // Kerzenmuster (wenn OHLC vorhanden und Modul geladen)
    var patternBonus = 0;
    var patternName = null;
    if (window.App.CandlePatterns && hist.length >= 10 && hist[0].open !== undefined) {
      var candles = hist.slice(-20).map(function (p) {
        return { o: p.open || p.close, h: p.high || p.close, l: p.low || p.close, c: p.close };
      });
      var pats = window.App.CandlePatterns.detect(candles);
      if (pats.length) {
        var lastPat = pats[pats.length - 1];
        if (lastPat.i >= candles.length - 3) { // kürzlich
          patternName = lastPat.name;
          if (lastPat.bias === 'bull') patternBonus = lastPat.strength;
          else if (lastPat.bias === 'bear') patternBonus = -lastPat.strength;
          reasons.push(lastPat.name);
        }
      }
    }
    score += patternBonus * 0.7;

    var bias = 'neutral';
    var strength = 0;
    if (score >= 1.5) { bias = 'bull'; strength = Math.min(3, Math.round(score)); }
    else if (score <= -1.5) { bias = 'bear'; strength = Math.min(3, Math.round(-score)); }
    else if (Math.abs(score) >= 0.7) { bias = score > 0 ? 'bull' : 'bear'; strength = 1; }

    return {
      bias: bias,
      strength: strength,
      reason: reasons.slice(0, 3).join(' · ') || 'Kein klares Signal',
      details: { r5: r5, r21: r21, rsi: rsi14, score: score, pattern: patternName }
    };
  }

  /** HTML-Badge für die Anzeige neben dem Kurs */
  function badgeHtml(biasObj) {
    if (!biasObj || biasObj.strength === 0) return '';
    var color = biasObj.bias === 'bull' ? '#22c55e' : biasObj.bias === 'bear' ? '#ef4444' : '#94a3b8';
    var label = biasObj.bias === 'bull' ? 'Bull' : biasObj.bias === 'bear' ? 'Bear' : 'Neutral';
    var stars = '★'.repeat(biasObj.strength);
    return '<span class="bias-badge" style="display:inline-flex;align-items:center;gap:4px;font-size:0.65rem;font-weight:700;padding:2px 6px;border-radius:10px;background:' + color + '22;color:' + color + ';border:1px solid ' + color + '55;margin-left:6px;" title="Technisches Bias (keine Prognose): ' + biasObj.reason + '">' +
      label + ' ' + stars + '</span>';
  }

  return { compute: compute, badgeHtml: badgeHtml };
})();
