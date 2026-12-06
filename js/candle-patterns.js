/**
 * js/candle-patterns.js
 * Kerzenmuster-Erkennung für beliebige Zeiteinheiten (5-Min.-, Tages-, Wochenkerzen).
 * Trend und Kerzengrößen werden an der durchschnittlichen Schwankung (ATR) gemessen,
 * damit dieselben Regeln für 5-Minuten- wie für Wochenkerzen passen.
 * Gleiche Logik steckt im Alarm-Worker (workers/alarm-worker.js, detectPatterns).
 */
window.App = window.App || {};

window.App.CandlePatterns = (function () {
  'use strict';

  var INFO = {
    'Hammer': 'Langer unterer Docht nach Abwärtsbewegung: Verkäufer drückten den Kurs, Käufer holten ihn zurück. Mögliche Wende nach oben.',
    'Umgekehrter Hammer': 'Langer oberer Docht nach Abwärtsbewegung: erster Kaufversuch. Bestätigung durch die nächste Kerze abwarten.',
    'Hanging Man': 'Hammer-Form nach Anstieg: Verkäufer werden aktiv. Warnsignal für eine Wende nach unten.',
    'Shooting Star': 'Langer oberer Docht nach Anstieg: Hoch wurde abverkauft. Mögliche Wende nach unten.',
    'Bullisches Engulfing': 'Grüne Kerze umschließt die rote davor komplett: Käufer übernehmen. Starkes Umkehrsignal nach oben.',
    'Bärisches Engulfing': 'Rote Kerze umschließt die grüne davor komplett: Verkäufer übernehmen. Starkes Umkehrsignal nach unten.',
    'Piercing Line': 'Nach roter Kerze schließt die grüne über der Mitte der roten: Gegenbewegung nach oben.',
    'Dark Cloud Cover': 'Nach grüner Kerze schließt die rote unter der Mitte der grünen: Gegenbewegung nach unten.',
    'Bullisches Harami': 'Kleine Kerze innerhalb einer großen roten: Abwärtsdruck lässt nach.',
    'Bärisches Harami': 'Kleine Kerze innerhalb einer großen grünen: Aufwärtsdruck lässt nach.',
    'Morning Star': 'Rote Kerze, kleine Kerze, starke grüne Kerze: klassisches Wendemuster nach oben.',
    'Evening Star': 'Grüne Kerze, kleine Kerze, starke rote Kerze: klassisches Wendemuster nach unten.',
    'Drei weiße Soldaten': 'Drei kräftige grüne Kerzen mit jeweils höherem Schluss: starker Kaufdruck.',
    'Drei schwarze Krähen': 'Drei kräftige rote Kerzen mit jeweils tieferem Schluss: starker Verkaufsdruck.',
    'Doji': 'Eröffnung ≈ Schluss: Unentschlossenheit. Nach starkem Trend oft ein Zeichen, dass er an Kraft verliert.'
  };

  /**
   * candles: [{o,h,l,c}] (älteste zuerst). Liefert [{i, name, bias: 'bull'|'bear'|'neutral', strength: 1–3, info}].
   * opts.from: erst ab diesem Index suchen (Standard 0).
   */
  function detect(candles, opts) {
    opts = opts || {};
    var n = candles.length, out = [];
    if (n < 8) return out;
    var o = [], h = [], l = [], c = [], tr = [];
    for (var k = 0; k < n; k++) {
      var x = candles[k];
      o.push(x.o); h.push(x.h); l.push(x.l); c.push(x.c);
      tr.push(k ? Math.max(x.h - x.l, Math.abs(x.h - candles[k - 1].c), Math.abs(x.l - candles[k - 1].c)) : x.h - x.l);
    }
    function atr(i) { var s = 0, m = 0; for (var j = Math.max(0, i - 14); j < i; j++) { s += tr[j]; m++; } return m ? s / m : (h[i] - l[i]) || 1; }
    function body(i) { return Math.abs(c[i] - o[i]); }
    function rng(i) { return h[i] - l[i]; }
    function upSh(i) { return h[i] - Math.max(o[i], c[i]); }
    function loSh(i) { return Math.min(o[i], c[i]) - l[i]; }
    function green(i) { return c[i] > o[i]; }
    function red(i) { return c[i] < o[i]; }
    // Trend vor Kerze i: Bewegung der letzten 5 Kerzen in ATR-Einheiten
    function trend(i, a) { if (i < 6) return 0; var d = (c[i - 1] - c[i - 6]) / a; return d <= -1.5 ? -1 : d >= 1.5 ? 1 : 0; }

    for (var i = Math.max(6, opts.from || 0); i < n; i++) {
      var a = atr(i), r = rng(i), b = body(i), t = trend(i, a), name = null, bias = 'neutral', st = 1;
      if (!(r > 0) || !(a > 0)) continue;
      var big = function (j) { return body(j) >= 0.6 * atr(j) && body(j) >= 0.5 * rng(j); };
      // Drei-Kerzen-Muster
      if (i >= 2 && red(i - 2) && big(i - 2) && body(i - 1) <= 0.35 * body(i - 2) && green(i) && c[i] > (o[i - 2] + c[i - 2]) / 2 && trend(i - 1, a) < 0) { name = 'Morning Star'; bias = 'bull'; st = 3; }
      else if (i >= 2 && green(i - 2) && big(i - 2) && body(i - 1) <= 0.35 * body(i - 2) && red(i) && c[i] < (o[i - 2] + c[i - 2]) / 2 && trend(i - 1, a) > 0) { name = 'Evening Star'; bias = 'bear'; st = 3; }
      else if (i >= 2 && green(i) && green(i - 1) && green(i - 2) && big(i) && big(i - 1) && big(i - 2) && c[i] > c[i - 1] && c[i - 1] > c[i - 2] &&
        o[i] > o[i - 1] && o[i] <= c[i - 1] && o[i - 1] > o[i - 2] && o[i - 1] <= c[i - 2] && upSh(i) <= 0.3 * b) { name = 'Drei weiße Soldaten'; bias = 'bull'; st = 2; }
      else if (i >= 2 && red(i) && red(i - 1) && red(i - 2) && big(i) && big(i - 1) && big(i - 2) && c[i] < c[i - 1] && c[i - 1] < c[i - 2] &&
        o[i] < o[i - 1] && o[i] >= c[i - 1] && o[i - 1] < o[i - 2] && o[i - 1] >= c[i - 2] && loSh(i) <= 0.3 * b) { name = 'Drei schwarze Krähen'; bias = 'bear'; st = 2; }
      // Zwei-Kerzen-Muster
      else if (red(i - 1) && green(i) && o[i] <= c[i - 1] && c[i] >= o[i - 1] && b > body(i - 1) && b >= 0.5 * a && t < 0) { name = 'Bullisches Engulfing'; bias = 'bull'; st = 3; }
      else if (green(i - 1) && red(i) && o[i] >= c[i - 1] && c[i] <= o[i - 1] && b > body(i - 1) && b >= 0.5 * a && t > 0) { name = 'Bärisches Engulfing'; bias = 'bear'; st = 3; }
      else if (red(i - 1) && big(i - 1) && green(i) && o[i] <= c[i - 1] && c[i] > (o[i - 1] + c[i - 1]) / 2 && c[i] < o[i - 1] && t < 0) { name = 'Piercing Line'; bias = 'bull'; st = 2; }
      else if (green(i - 1) && big(i - 1) && red(i) && o[i] >= c[i - 1] && c[i] < (o[i - 1] + c[i - 1]) / 2 && c[i] > o[i - 1] && t > 0) { name = 'Dark Cloud Cover'; bias = 'bear'; st = 2; }
      else if (red(i - 1) && big(i - 1) && Math.max(o[i], c[i]) < o[i - 1] && Math.min(o[i], c[i]) > c[i - 1] && b <= 0.5 * body(i - 1) && t < 0) { name = 'Bullisches Harami'; bias = 'bull'; st = 1; }
      else if (green(i - 1) && big(i - 1) && Math.max(o[i], c[i]) < c[i - 1] && Math.min(o[i], c[i]) > o[i - 1] && b <= 0.5 * body(i - 1) && t > 0) { name = 'Bärisches Harami'; bias = 'bear'; st = 1; }
      // Ein-Kerzen-Muster (nur bei ausreichender Kerzengröße)
      else if (r >= 0.8 * a && loSh(i) >= 2 * b && loSh(i) >= 0.55 * r && upSh(i) <= 0.2 * r && t < 0) { name = 'Hammer'; bias = 'bull'; st = 2; }
      else if (r >= 0.8 * a && loSh(i) >= 2 * b && loSh(i) >= 0.55 * r && upSh(i) <= 0.2 * r && t > 0) { name = 'Hanging Man'; bias = 'bear'; st = 1; }
      else if (r >= 0.8 * a && upSh(i) >= 2 * b && upSh(i) >= 0.55 * r && loSh(i) <= 0.2 * r && t > 0) { name = 'Shooting Star'; bias = 'bear'; st = 2; }
      else if (r >= 0.8 * a && upSh(i) >= 2 * b && upSh(i) >= 0.55 * r && loSh(i) <= 0.2 * r && t < 0) { name = 'Umgekehrter Hammer'; bias = 'bull'; st = 1; }
      else if (r >= 0.7 * a && b <= 0.08 * r && t !== 0) { name = 'Doji'; bias = 'neutral'; st = 1; }
      if (!name) continue;
      var prev = out[out.length - 1];
      if (prev && prev.name === name && i - prev.i <= 2) continue;          // dieselbe Serie nicht mehrfach melden
      out.push({ i: i, name: name, bias: bias, strength: st, info: INFO[name] || '' });
    }
    return out;
  }

  return { detect: detect, INFO: INFO };
})();
