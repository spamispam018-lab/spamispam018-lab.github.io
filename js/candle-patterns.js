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

  /* ----------------------------------------------------------------------------------------
   * Formationen über mehrere Kerzen: Flaggen, Order Blocks, Fair Value Gaps
   * (gleiche Regeln im Alarm-Worker: detectStructures)
   * ---------------------------------------------------------------------------------------- */
  var SINFO = {
    'Bull-Flagge': 'Starker Anstieg (Fahnenstange), danach leicht fallender oder seitlicher Kanal mit wenig Rücksetzer. Ausbruch über die obere Kanallinie = Fortsetzung nach oben.',
    'Bear-Flagge': 'Starker Rückgang, danach leicht steigender Kanal. Bruch der unteren Kanallinie = Fortsetzung nach unten.',
    'Bullischer Order Block': 'Letzte rote Kerze vor einem kräftigen Anstieg, der ein altes Hoch bricht. Dort lagen offenbar große Kauforders – kehrt der Kurs in diese Zone zurück (Retest), wird oft wieder gekauft.',
    'Bärischer Order Block': 'Letzte grüne Kerze vor einem kräftigen Rückgang, der ein altes Tief bricht. Rückkehr in die Zone wird oft wieder verkauft.',
    'Bullisches Fair Value Gap': 'Lücke zwischen dem Hoch von Kerze 1 und dem Tief von Kerze 3 nach einem schnellen Anstieg. Wird oft später „gefüllt“ und dient dann als Unterstützung.',
    'Bärisches Fair Value Gap': 'Lücke nach einem schnellen Rückgang. Wird oft später gefüllt und dient dann als Widerstand.'
  };
  function linfit(xs, ys) {
    var n = xs.length, sx = 0, sy = 0, sxy = 0, sxx = 0;
    for (var i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; sxy += xs[i] * ys[i]; sxx += xs[i] * xs[i]; }
    var den = n * sxx - sx * sx, b = den ? (n * sxy - sx * sy) / den : 0;
    return { b: b, a: (sy - b * sx) / n };
  }
  /**
   * Liefert { flags: [...], obs: [...], fvgs: [...] }
   *  flag: { name, bias, pole: [p, q], from, to, breakout (Index oder null), upper: {a,b}, lower: {a,b} }   Linien: y = a + b·i
   *  ob:   { name, bias, i, top, bottom, end (Index der Entwertung oder null), retest (Index oder null) }
   *  fvg:  { name, bias, i, top, bottom, end (gefüllt bei Index oder null) }
   */
  function structures(cd) {
    var n = cd.length, res = { flags: [], obs: [], fvgs: [] };
    if (n < 12) return res;
    var o = [], h = [], l = [], c = [], tr = [], atr = [];
    for (var k = 0; k < n; k++) {
      o.push(cd[k].o); h.push(cd[k].h); l.push(cd[k].l); c.push(cd[k].c);
      tr.push(k ? Math.max(h[k] - l[k], Math.abs(h[k] - c[k - 1]), Math.abs(l[k] - c[k - 1])) : h[k] - l[k]);
    }
    for (k = 0; k < n; k++) { var s0 = 0, m0 = 0; for (var j0 = Math.max(0, k - 14); j0 < k; j0++) { s0 += tr[j0]; m0++; } atr.push(m0 ? s0 / m0 : tr[k] || 1); }

    // --- Flaggen: Fahnenstange (≥ 3 ATR in ≤ 8 Kerzen), danach 4–20 Kerzen Kanal mit ≤ 50 % Rücksetzer
    var used = -1;
    for (var q = 8; q < n - 4; q++) {
      if (q <= used) continue;
      [1, -1].forEach(function (dir) {
        if (q <= used) return;
        var a = atr[q], p = -1, ext = dir > 0 ? h[q] : l[q];
        // Stange: von einem Tief (bzw. Hoch) bis q
        for (var p0 = q - 1; p0 >= Math.max(0, q - 8); p0--) {
          var mv = dir > 0 ? ext - l[p0] : h[p0] - ext;
          if (mv >= 3 * a) { p = p0; }
        }
        if (p < 0) return;
        // q muss das Extrem der Stange sein und vom nächsten Bar nicht übertroffen werden
        if (dir > 0 ? h[q + 1] > h[q] : l[q + 1] < l[q]) return;
        var pole = dir > 0 ? h[q] - l[p] : h[p] - l[q];
        var end = -1, brk = null;
        for (var z = q + 1; z < Math.min(n, q + 21); z++) {
          var retr = dir > 0 ? (h[q] - l[z]) / pole : (h[z] - l[q]) / pole;
          if (retr > 0.5) break;                                        // zu tiefer Rücksetzer: keine Flagge
          var len = z - q;
          if (len >= 4) {
            var xs = [], hs = [], ls = [];
            for (var y = q + 1; y < z; y++) { xs.push(y); hs.push(h[y]); ls.push(l[y]); }
            if (xs.length >= 3) {
              var up = linfit(xs, hs), lo = linfit(xs, ls);
              var slopeOk = dir > 0 ? up.b <= 0.15 * a : lo.b >= -0.15 * a;   // gegen die Stange oder seitwärts
              var lineV = dir > 0 ? up.a + up.b * z : lo.a + lo.b * z;
              if (slopeOk && (dir > 0 ? c[z] > lineV && c[z] > Math.max.apply(null, hs.slice(-3)) : c[z] < lineV && c[z] < Math.min.apply(null, ls.slice(-3)))) {
                end = z - 1; brk = z;
                res.flags.push({ name: dir > 0 ? 'Bull-Flagge' : 'Bear-Flagge', bias: dir > 0 ? 'bull' : 'bear', pole: [p, q], from: q + 1, to: end, breakout: brk, upper: up, lower: lo, info: SINFO[dir > 0 ? 'Bull-Flagge' : 'Bear-Flagge'] });
                used = z;
                return;
              }
            }
          }
          end = z;
        }
        // Noch laufende Flagge am Ende (ohne Ausbruch)
        if (end === n - 1 && end - q >= 4) {
          var xs2 = [], hs2 = [], ls2 = [];
          for (var y2 = q + 1; y2 <= end; y2++) { xs2.push(y2); hs2.push(h[y2]); ls2.push(l[y2]); }
          var up2 = linfit(xs2, hs2), lo2 = linfit(xs2, ls2);
          if (dir > 0 ? up2.b <= 0.15 * a : lo2.b >= -0.15 * a) {
            res.flags.push({ name: dir > 0 ? 'Bull-Flagge' : 'Bear-Flagge', bias: dir > 0 ? 'bull' : 'bear', pole: [p, q], from: q + 1, to: end, breakout: null, upper: up2, lower: lo2, info: SINFO[dir > 0 ? 'Bull-Flagge' : 'Bear-Flagge'] });
            used = n;
          }
        }
      });
    }

    // --- Order Blocks: kräftige Bewegung (≥ 1,5 ATR in ≤ 3 Kerzen), die das Hoch/Tief der letzten 10 Kerzen bricht
    for (var i = 10; i < n - 1; i++) {
      var a2 = atr[i];
      var hiPrev = Math.max.apply(null, h.slice(i - 10, i)), loPrev = Math.min.apply(null, l.slice(i - 10, i));
      var m3 = Math.min(n - 1, i + 2);
      var maxC = Math.max.apply(null, c.slice(i, m3 + 1)), minC = Math.min.apply(null, c.slice(i, m3 + 1));
      // bullisch: Anstieg ab Kerze i bricht altes Hoch; OB = letzte rote Kerze bis i
      if (maxC - o[i] >= 1.5 * a2 && maxC > hiPrev) {
        for (var b1 = i; b1 >= Math.max(0, i - 3); b1--) {
          if (c[b1] < o[b1]) {
            if (!res.obs.some(function (x) { return x.i === b1; })) res.obs.push({ name: 'Bullischer Order Block', bias: 'bull', i: b1, top: h[b1], bottom: l[b1], end: null, retest: null, info: SINFO['Bullischer Order Block'] });
            break;
          }
        }
      }
      if (o[i] - minC >= 1.5 * a2 && minC < loPrev) {
        for (var b2 = i; b2 >= Math.max(0, i - 3); b2--) {
          if (c[b2] > o[b2]) {
            if (!res.obs.some(function (x) { return x.i === b2; })) res.obs.push({ name: 'Bärischer Order Block', bias: 'bear', i: b2, top: h[b2], bottom: l[b2], end: null, retest: null, info: SINFO['Bärischer Order Block'] });
            break;
          }
        }
      }
    }
    res.obs.forEach(function (ob) {
      var left = false;                                                   // Kurs hat die Zone erst verlassen
      for (var t = ob.i + 1; t < n; t++) {
        if (ob.bias === 'bull') {
          if (c[t] < ob.bottom) { ob.end = t; break; }                    // Schluss unter der Zone: entwertet
          if (!left && l[t] > ob.top) left = true;
          else if (left && ob.retest == null && l[t] <= ob.top) ob.retest = t;
        } else {
          if (c[t] > ob.top) { ob.end = t; break; }
          if (!left && h[t] < ob.bottom) left = true;
          else if (left && ob.retest == null && h[t] >= ob.bottom) ob.retest = t;
        }
      }
    });

    // --- Fair Value Gaps: Lücke zwischen Kerze i-2 und i (≥ 0,3 ATR)
    for (var g = 2; g < n; g++) {
      var a3 = atr[g];
      if (l[g] > h[g - 2] && l[g] - h[g - 2] >= 0.3 * a3 && c[g - 1] > o[g - 1]) res.fvgs.push({ name: 'Bullisches Fair Value Gap', bias: 'bull', i: g - 1, top: l[g], bottom: h[g - 2], end: null, info: SINFO['Bullisches Fair Value Gap'] });
      if (h[g] < l[g - 2] && l[g - 2] - h[g] >= 0.3 * a3 && c[g - 1] < o[g - 1]) res.fvgs.push({ name: 'Bärisches Fair Value Gap', bias: 'bear', i: g - 1, top: l[g - 2], bottom: h[g], end: null, info: SINFO['Bärisches Fair Value Gap'] });
    }
    res.fvgs.forEach(function (f) {
      for (var t = f.i + 2; t < n; t++) {
        if (f.bias === 'bull' ? l[t] <= f.bottom : h[t] >= f.top) { f.end = t; break; }   // komplett gefüllt
      }
    });
    return res;
  }

  /* ----------------------------------------------------------------------------------------
   * Wendepunkte (Pivots), Doppelhoch/-tief, Schulter-Kopf-Schulter, Unterstützungen/Widerstände
   * ---------------------------------------------------------------------------------------- */
  var PINFO = {
    'Doppeltop': 'Zwei Hochs auf ähnlichem Niveau mit einem Tief dazwischen. Erst wenn der Kurs unter dieses Tief (Nackenlinie) fällt, ist das Muster bestätigt – dann oft Wende nach unten.',
    'Doppelboden': 'Zwei Tiefs auf ähnlichem Niveau mit einem Hoch dazwischen. Bestätigt, wenn der Kurs über dieses Hoch (Nackenlinie) steigt – dann oft Wende nach oben.',
    'Schulter-Kopf-Schulter': 'Drei Hochs, das mittlere am höchsten, die Schultern ähnlich hoch. Bestätigt beim Schluss unter der Nackenlinie (Verbindung der beiden Tiefs) – klassisches Wendemuster nach unten.',
    'Inverse Schulter-Kopf-Schulter': 'Drei Tiefs, das mittlere am tiefsten. Bestätigt beim Schluss über der Nackenlinie – klassisches Wendemuster nach oben.'
  };
  function atrArr(cd) {
    var tr = [], out = [];
    for (var k = 0; k < cd.length; k++) tr.push(k ? Math.max(cd[k].h - cd[k].l, Math.abs(cd[k].h - cd[k - 1].c), Math.abs(cd[k].l - cd[k - 1].c)) : cd[k].h - cd[k].l);
    for (k = 0; k < cd.length; k++) { var s0 = 0, m0 = 0; for (var j = Math.max(0, k - 14); j < k; j++) { s0 += tr[j]; m0++; } out.push(m0 ? s0 / m0 : tr[k] || 1e-9); }
    return out;
  }
  /** Wendepunkte: Hoch/Tief, das links und rechts je w Kerzen nicht übertroffen wird */
  function pivots(cd, w) {
    w = w || 3;
    var out = [];
    for (var i = w; i < cd.length - w; i++) {
      var hi = true, lo = true;
      for (var j = 1; j <= w; j++) {
        if (cd[i - j].h >= cd[i].h || cd[i + j].h > cd[i].h) hi = false;
        if (cd[i - j].l <= cd[i].l || cd[i + j].l < cd[i].l) lo = false;
      }
      if (hi) out.push({ i: i, type: 'high', p: cd[i].h });
      if (lo) out.push({ i: i, type: 'low', p: cd[i].l });
    }
    return out;
  }
  function minBetween(cd, a, b, key) { var v = Infinity, at = a; for (var k = a + 1; k < b; k++) if (cd[k][key] < v) { v = cd[k][key]; at = k; } return { v: v, i: at }; }
  function maxBetween(cd, a, b, key) { var v = -Infinity, at = a; for (var k = a + 1; k < b; k++) if (cd[k][key] > v) { v = cd[k][key]; at = k; } return { v: v, i: at }; }
  /** Bestätigung: erster Schluss jenseits der Linie (y = f(k)) innerhalb von maxWait Kerzen nach start */
  function confirmAt(cd, start, f, below, maxWait) {
    for (var k = start + 1; k < Math.min(cd.length, start + 1 + maxWait); k++) if (below ? cd[k].c < f(k) : cd[k].c > f(k)) return k;
    return null;
  }

  /**
   * Doppeltop/-boden und (inverse) Schulter-Kopf-Schulter.
   * Liefert [{ name, bias, i (Bestätigung bzw. letzter Punkt), confirmed, points: [[i, preis], …], neck: {x1,y1,x2,y2}, info }]
   */
  function pivotPatterns(cd) {
    var out = [];
    if (cd.length < 20) return out;
    var at = atrArr(cd), pv = pivots(cd, 3);
    var highs = pv.filter(function (p) { return p.type === 'high'; }), lows = pv.filter(function (p) { return p.type === 'low'; });
    var WAIT = 20;
    // Doppeltop / Doppelboden: zwei aufeinanderfolgende Wendepunkte gleicher Art
    [[highs, 'Doppeltop', 'bear'], [lows, 'Doppelboden', 'bull']].forEach(function (cfg) {
      var list = cfg[0], top = cfg[2] === 'bear';
      for (var k = 1; k < list.length; k++) {
        var a = list[k - 1], b = list[k];
        if (b.i - a.i < 5) continue;
        var tol = Math.max(0.015 * b.p, 0.6 * at[b.i]);
        if (Math.abs(a.p - b.p) > tol) continue;
        var mid = top ? minBetween(cd, a.i, b.i, 'l') : maxBetween(cd, a.i, b.i, 'h');
        var depth = top ? Math.min(a.p, b.p) - mid.v : mid.v - Math.max(a.p, b.p);
        if (depth < 1.5 * at[b.i]) continue;                              // Zwischentief/-hoch muss deutlich sein
        var neckV = mid.v;
        var conf = confirmAt(cd, b.i, function () { return neckV; }, top, WAIT);
        // Zwischen zweitem Punkt und Bestätigung darf der Kurs nicht deutlich über/unter das Muster laufen
        var broken = false;
        for (var z = b.i + 1; z < (conf == null ? Math.min(cd.length, b.i + WAIT) : conf); z++) if (top ? cd[z].h > Math.max(a.p, b.p) + 0.3 * at[z] : cd[z].l < Math.min(a.p, b.p) - 0.3 * at[z]) { broken = true; break; }
        if (broken) continue;
        out.push({ name: cfg[1], bias: cfg[2], i: conf != null ? conf : b.i, confirmed: conf != null, info: PINFO[cfg[1]],
          points: [[a.i, a.p], [mid.i, mid.v], [b.i, b.p]], neck: { x1: mid.i, y1: neckV, x2: conf != null ? conf : cd.length - 1, y2: neckV } });
      }
    });
    // Schulter-Kopf-Schulter (Hochs) bzw. invers (Tiefs): drei aufeinanderfolgende Wendepunkte
    [[highs, 'Schulter-Kopf-Schulter', 'bear'], [lows, 'Inverse Schulter-Kopf-Schulter', 'bull']].forEach(function (cfg) {
      var list = cfg[0], top = cfg[2] === 'bear';
      for (var k = 2; k < list.length; k++) {
        var A = list[k - 2], C = list[k - 1], E = list[k], a2 = at[C.i];
        var headOk = top ? C.p - Math.max(A.p, E.p) >= a2 : Math.min(A.p, E.p) - C.p >= a2;
        if (!headOk) continue;
        if (Math.abs(A.p - E.p) > Math.max(0.04 * C.p, 1.5 * a2)) continue;   // Schultern ähnlich hoch
        var B = top ? minBetween(cd, A.i, C.i, 'l') : maxBetween(cd, A.i, C.i, 'h');
        var D = top ? minBetween(cd, C.i, E.i, 'l') : maxBetween(cd, C.i, E.i, 'h');
        if (top ? (A.p <= B.v || E.p <= D.v) : (A.p >= B.v || E.p >= D.v)) continue;
        var slope = (D.v - B.v) / Math.max(1, D.i - B.i);
        var neckF = function (x) { return B.v + slope * (x - B.i); };
        var conf = confirmAt(cd, E.i, neckF, top, WAIT);
        out.push({ name: cfg[1], bias: cfg[2], i: conf != null ? conf : E.i, confirmed: conf != null, info: PINFO[cfg[1]],
          points: [[A.i, A.p], [B.i, B.v], [C.i, C.p], [D.i, D.v], [E.i, E.p]],
          neck: { x1: B.i, y1: B.v, x2: conf != null ? conf : cd.length - 1, y2: neckF(conf != null ? conf : cd.length - 1) } });
      }
    });
    return out.sort(function (x, y) { return x.i - y.i; });
  }

  /**
   * Unterstützungen/Widerstände: Wendepunkte, die auf ähnlichem Niveau mehrfach berührt wurden.
   * Liefert { support: [{price, touches, first}], resistance: [...] } – je die zwei nächsten zum aktuellen Kurs.
   */
  function levels(cd) {
    var res = { support: [], resistance: [] };
    if (cd.length < 20) return res;
    var at = atrArr(cd), pv = pivots(cd, 3), last = cd[cd.length - 1].c;
    var tol = 0.5 * at[cd.length - 1];
    var clusters = [];
    pv.slice().sort(function (a, b) { return a.p - b.p; }).forEach(function (p) {
      var c = clusters[clusters.length - 1];
      if (c && p.p - c.max <= tol) { c.ps.push(p); c.max = p.p; }
      else clusters.push({ ps: [p], max: p.p });
    });
    clusters.forEach(function (c) {
      if (c.ps.length < 2) return;
      var price = c.ps.reduce(function (a, p) { return a + p.p; }, 0) / c.ps.length;
      var lv = { price: price, touches: c.ps.length, first: Math.min.apply(null, c.ps.map(function (p) { return p.i; })), lastTouch: Math.max.apply(null, c.ps.map(function (p) { return p.i; })) };
      (price < last ? res.support : res.resistance).push(lv);
    });
    res.support.sort(function (a, b) { return b.price - a.price; });
    res.resistance.sort(function (a, b) { return a.price - b.price; });
    res.support = res.support.slice(0, 2); res.resistance = res.resistance.slice(0, 2);
    return res;
  }

  /**
   * Trefferquote je Muster: Wie oft ging der Kurs nach dem Muster innerhalb von h Kerzen in die erwartete Richtung?
   * occ: [{ name, bias, i }]. Liefert { name: { n, hits, hit (%), avg (% Bewegung in Musterrichtung) } }
   */
  function hitRates(cd, occ, h) {
    var st = {};
    occ.forEach(function (o) {
      if (o.bias !== 'bull' && o.bias !== 'bear') return;
      var j = o.i + h;
      if (j >= cd.length) return;                                        // zu jung: Ausgang noch offen
      var mv = (cd[j].c / cd[o.i].c - 1) * 100 * (o.bias === 'bull' ? 1 : -1);
      var s = st[o.name] = st[o.name] || { n: 0, hits: 0, sum: 0 };
      s.n++; s.sum += mv; if (mv > 0) s.hits++;
    });
    Object.keys(st).forEach(function (k) { var s = st[k]; s.hit = s.hits / s.n * 100; s.avg = s.sum / s.n; });
    return st;
  }

  return { detect: detect, structures: structures, pivots: pivots, pivotPatterns: pivotPatterns, levels: levels, hitRates: hitRates, INFO: INFO, SINFO: SINFO, PINFO: PINFO };
})();
