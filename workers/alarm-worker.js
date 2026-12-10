/**
 * workers/alarm-worker.js – eigener Cloudflare-Worker NUR für die 5-Minuten-Alarme.
 * Der Kurs-Proxy (yahoo-proxy) bleibt dadurch unverändert.
 *
 * Was er tut: Während der Handelszeiten prüft er alle 5 Minuten alle Aktien mit derselben Regel wie
 * die App-Seite „Markt › Letzte 5 Min.“ (steigend und fallend) und schickt eine Push-Nachricht an die
 * installierte App – auch wenn sie geschlossen ist.
 *
 * ── Einrichtung (einmalig, ca. 5 Minuten) ─────────────────────────────────────────────────────────────
 *  1. Cloudflare › Workers & Pages › Create › Worker, Name z. B. „aktien-alarme“ › Deploy.
 *     Dann „Edit code“, diesen Dateiinhalt komplett einfügen › Deploy.
 *  2. Storage & Databases › KV › Create namespace „aktien-alarme“.
 *     Im Worker › Settings › Bindings › Add › KV namespace: Variablenname ALARM, Namespace „aktien-alarme“.
 *  3. Im Worker › Settings › Triggers › Cron Triggers › Add: den Ausdruck aus CRON (unten) eintragen.
 *  4. Optional, empfohlen: Settings › Variables and Secrets › APP_PASSWORD (gleiches Passwort wie in der App).
 *  5. In der App: Markt › Letzte 5 Min. › Einstellungen › „Push bei geschlossener App“ einschalten.
 * Die Push-Schlüssel erzeugt der Worker selbst beim ersten Aufruf (liegen im KV, nie im Repo).
 *
 * ── Endpunkte ─────────────────────────────────────────────────────────────────────────────────────────
 *   GET  /latest      letzte Prüfung (steigend + fallend), heute gemeldet, Einstellungen, Geräte
 *   GET  /msg         Text der letzten Push-Nachricht (holt die App beim Empfang)
 *   GET  /key         öffentlicher Push-Schlüssel
 *   POST /subscribe   { subscription, tickers?, cfg? }   – Gerät anmelden (+ Tickerliste/Einstellungen)
 *   POST /unsubscribe { endpoint }
 *   POST /tickers     { tickers: [{t,n,e}] }             – Tickerliste aus der App
 *   POST /cfg         { enabled, minRise, notifyDown }
 *   POST /watch       { list: [tickers] }                – Watchlist (Kerzenmuster-Push)
 *   POST /alerts      { list: [{id, t, target, dir}] }   – Kursalarme der App (Zielkurs in EUR), Push beim Erreichen
 *   POST /positions   { list: [{t, entry, stop, sold}] }  – heute gekaufte Aktien (Stop-Alarm, Schluss-Erinnerung)
 *   POST /test        Test-Nachricht an alle Geräte
 *   POST /run         sofort prüfen (außerhalb der Handelszeit nur anzeigen, keine Meldung)
 *   POST-Endpunkte verlangen den Header X-App-Key, wenn APP_PASSWORD gesetzt ist.
 *
 * Grenzen im Gratis-Tarif: 50 Abfragen je Lauf (genutzt: ~35, Sammelabfragen à 20 Aktien) und
 * 10 ms Rechenzeit. Bricht ein Lauf wegen Rechenzeit ab, steht das unter Worker › Logs.
 */

// Zeitplan für Cloudflare (Settings › Triggers › Cron Triggers): alle 5 Minuten
const CRON = '*/5 * * * *';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-App-Key'
};
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const DEFAULT_CFG = { enabled: true, minRise: 1.0, notifyDown: true, maxPerDay: 5, gapMin: 30, usPre: true, fMarket: 'mark', fVol: 'mark', fTrend: 'mark', hourMin: 5, hourPush: true, patIntra: true, patDaily: true, fRS: 'mark', fEarn: 'mark', minQ: 0, minMl: 0 };
const MODEL_URL = 'https://spamispam018-lab.github.io/data/signal_model.json';
const FMODES = ['off', 'mark', 'filter'];
let REQ = 0;                       // Abfragen in diesem Lauf (Gratis-Tarif: höchstens 50)
const BATCH = 20, PARALLEL = 6, MAX_DEVICES = 10;

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const path = new URL(request.url).pathname.replace(/\/+$/, '') || '/';
    try {
      return await route(path, request, env);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(run(env, false).catch((e) => console.log('Alarm-Lauf:', e && e.message)));
  }
};

// ---------------------------------------------------------------------------------------------------
// Hilfen
// ---------------------------------------------------------------------------------------------------
function json(obj, status, extra) {
  return new Response(JSON.stringify(obj), { status: status || 200, headers: Object.assign({}, CORS, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, extra || {}) });
}
async function kvGet(kv, key, fb) { try { const v = await kv.get(key, 'json'); return v == null ? fb : v; } catch (_) { return fb; } }
function safeEqual(a, b) {
  a = String(a || ''); b = String(b || '');
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}
function authed(request, env) { return !env.APP_PASSWORD || safeEqual(request.headers.get('X-App-Key'), env.APP_PASSWORD); }

async function fetchText(url, headers, timeoutMs) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs || 15000);
  REQ++;
  try {
    const res = await fetch(url, { headers: Object.assign({ 'User-Agent': UA }, headers || {}), signal: ctrl.signal });
    if (!res.ok) { const e = new Error('HTTP ' + res.status); e.status = res.status; throw e; }
    return await res.text();
  } finally { clearTimeout(t); }
}

/** Zeit-Teile in einer Zeitzone (nur wenige Aufrufe je Lauf – Intl ist teuer) */
function tzNow(tz, d) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short', hour12: false });
  const o = {};
  f.formatToParts(d).forEach((p) => { o[p.type] = p.value; });
  const h = Number(o.hour) % 24, m = Number(o.minute), s = Number(o.second);
  return { date: o.year + '-' + o.month + '-' + o.day, hm: h * 60 + m, wd: o.weekday, dayStart: Math.floor(d.getTime() / 1000) - (h * 3600 + m * 60 + s) };
}
function markets(d) {
  const be = tzNow('Europe/Berlin', d), ny = tzNow('America/New_York', d);
  const wk = (p) => p.wd !== 'Sat' && p.wd !== 'Sun';
  return {
    eu: wk(be) && be.hm >= 9 * 60 + 15 && be.hm <= 17 * 60 + 35,
    us: wk(ny) && ny.hm >= 9 * 60 + 45 && ny.hm <= 16 * 60,
    // US vorbörslich: 4:15–9:30 New York = 10:15–15:30 deutscher Zeit (Handel z. B. bei Trade Republic möglich)
    usPre: wk(ny) && ny.hm >= 4 * 60 + 15 && ny.hm < 9 * 60 + 30,
    day: be.date, euStart: be.dayStart, usStart: ny.dayStart, beHm: be.hm, beWk: wk(be), nyHm: ny.hm, nyWk: wk(ny)
  };
}
function region(t) {
  if (!/\./.test(t)) return 'us';
  if (/\.(DE|F|PA|AS|SW|L|MI|MC|CO|BR|ST|HE|OL|VI|LS|IR)$/.test(t)) return 'eu';
  return 'other';
}
function fmt(v) { return (v >= 0 ? '+' : '') + Number(v).toFixed(1).replace('.', ',') + ' %'; }

// ---------------------------------------------------------------------------------------------------
// Kurse: Yahoo „spark“ – 5-Minuten-Kurse von heute für 20 Aktien je Abfrage
// ---------------------------------------------------------------------------------------------------
async function yahooSession(kv) {
  const c = await kvGet(kv, 'yahoo:session', null);
  if (c && c.crumb && Date.now() - c.ts < 6 * 3600 * 1000) return c;
  const r = await fetch('https://fc.yahoo.com', { headers: { 'User-Agent': UA } });
  const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')];
  const cookies = sc.filter(Boolean).map((x) => x.split(';')[0]).join('; ');
  const crumb = await fetchText('https://query1.finance.yahoo.com/v1/test/getcrumb', { 'Cookie': cookies });
  if (!crumb || crumb.indexOf('<') !== -1 || crumb.length > 30) throw new Error('Yahoo-Crumb nicht verfügbar');
  const s = { cookies, crumb, ts: Date.now() };
  await kv.put('yahoo:session', JSON.stringify(s));
  return s;
}

/**
 * US vorbörslich: Yahoos Sammelabfrage (spark) kennt keinen vorbörslichen Handel (HTTP 400).
 * Daher alle 5 Min. den vorbörslichen Kurs per Kursabfrage (100 Aktien je Abfrage) holen und
 * daraus eine eigene 5-Minuten-Reihe im KV aufbauen. Ergebnis im selben Format wie spark.
 */
async function preMarketSeries(kv, tickers, mk, now) {
  const out = {};
  if (!tickers.length) return { data: out, errors: [] };
  const errors = [];
  let sess = await yahooSession(kv).catch((e) => { errors.push('Crumb: ' + e.message); return null; });
  if (!sess) return { data: out, errors };
  const quotes = {};
  for (let i = 0; i < tickers.length; i += 100) {
    const syms = tickers.slice(i, i + 100);
    const get = (se) => fetchText('https://query1.finance.yahoo.com/v7/finance/quote?symbols=' + syms.map(encodeURIComponent).join(',') +
      '&fields=preMarketPrice,regularMarketPrice,regularMarketPreviousClose,marketState&crumb=' + encodeURIComponent(se.crumb), { 'Accept': 'application/json', 'Cookie': se.cookies }, 12000);
    let txt = null;
    try { txt = await get(sess); }
    catch (e) {
      if (e.status === 401 || e.status === 403) {                        // Sitzung abgelaufen: neu holen
        await kv.delete('yahoo:session');
        sess = await yahooSession(kv).catch(() => null);
        if (sess) { try { txt = await get(sess); } catch (e2) { errors.push('Vorbörslich: ' + e2.message); } }
      } else errors.push('Vorbörslich: ' + e.message);
    }
    if (!txt) continue;
    try {
      ((JSON.parse(txt).quoteResponse || {}).result || []).forEach((q) => {
        if (q && q.symbol && q.preMarketPrice > 0 && q.regularMarketPrice > 0) quotes[q.symbol] = { px: q.preMarketPrice, prev: q.regularMarketPrice };
      });
    } catch (e) { errors.push('Vorbörslich: Antwort unlesbar'); }
  }
  // Eigene Reihe: je Lauf ein Punkt (auf 5 Min. gerundet), höchstens 16 Punkte (80 Min.)
  const key = 'pre:' + mk.usStart;
  const st = await kvGet(kv, key, { ts: [], px: {} });
  const t5 = Math.floor(now.getTime() / 300000) * 300;
  if (!st.ts.length || st.ts[st.ts.length - 1] !== t5) {
    st.ts.push(t5);
    Object.keys(st.px).forEach((t) => st.px[t].push(null));
  }
  const last = st.ts.length - 1;
  Object.keys(quotes).forEach((t) => {
    if (!st.px[t]) st.px[t] = st.ts.map(() => null);
    st.px[t][last] = quotes[t].px;
  });
  if (st.ts.length > 16) { const cut = st.ts.length - 16; st.ts = st.ts.slice(cut); Object.keys(st.px).forEach((t) => { st.px[t] = st.px[t].slice(cut); }); }
  st.prev = Object.assign(st.prev || {}, Object.fromEntries(Object.keys(quotes).map((t) => [t, quotes[t].prev])));
  await kv.put(key, JSON.stringify(st), { expirationTtl: 86400 });
  Object.keys(st.px).forEach((t) => {
    if (!st.prev[t]) return;
    // Lücken mit dem letzten Kurs füllen (wenig Handel vorbörslich)
    let lastPx = null;
    const c = st.px[t].map((v) => { if (v > 0) lastPx = v; return lastPx; });
    out[t] = { ts: st.ts.slice(), c, prev: st.prev[t] };
  });
  return { data: out, errors };
}

function parseSpark(j) {
  const out = {};
  if (j && j.spark && Array.isArray(j.spark.result)) {
    j.spark.result.forEach((r) => {
      const x = r.response && r.response[0];
      if (!x) return;
      out[r.symbol] = { ts: x.timestamp || [], c: (x.indicators && x.indicators.quote && x.indicators.quote[0].close) || [],
        prev: x.meta && (x.meta.chartPreviousClose != null ? x.meta.chartPreviousClose : x.meta.previousClose) };
    });
  } else if (j && typeof j === 'object') {
    Object.keys(j).forEach((k) => {
      const x = j[k];
      if (x && Array.isArray(x.close)) out[x.symbol || k] = { ts: x.timestamp || [], c: x.close, prev: x.chartPreviousClose != null ? x.chartPreviousClose : x.previousClose };
    });
  }
  return out;
}

async function sparkBatch(symbols, sess, prePost) {
  let url = 'https://query1.finance.yahoo.com/v8/finance/spark?symbols=' + symbols.map(encodeURIComponent).join(',') + '&range=1d&interval=5m' + (prePost ? '&includePrePost=true' : '');
  const h = { 'Accept': 'application/json' };
  if (sess) { url += '&crumb=' + encodeURIComponent(sess.crumb); h.Cookie = sess.cookies; }
  return parseSpark(JSON.parse(await fetchText(url, h, 15000)));
}

// ---------------------------------------------------------------------------------------------------
// Regel (gleich wie in der App, js/momentum.js)
// ---------------------------------------------------------------------------------------------------
/** Bewegung jeder Aktie heute: Kurs, Tag, letzte Stunde (12 × 5 Min.), letzte 15 Min. */
function moveOf(s, startSec) {
  if (!s || !s.c || !s.prev) return null;
  const pts = [];
  for (let i = 0; i < s.c.length; i++) if (s.c[i] > 0 && s.ts[i] >= startSec) pts.push(s.c[i]);
  const n = pts.length;
  if (n < 4) return null;
  const p = pts[n - 1];
  return { px: p, day: (p / s.prev - 1) * 100, r60: (p / pts[Math.max(0, n - 13)] - 1) * 100, r15: (p / pts[n - 4] - 1) * 100 };
}
const r2 = (v) => Math.round(v * 100) / 100;

function signal(t, s, cfg, startSec) {
  if (!s || !s.c || !s.prev) return null;
  const pts = [];
  for (let i = 0; i < s.c.length; i++) {
    const v = s.c[i];
    if (v != null && v > 0 && s.ts[i] >= startSec) pts.push(v);
  }
  if (pts.length < 7) return null;
  const n = pts.length, p = pts[n - 1];
  const r15 = (p / pts[n - 4] - 1) * 100, r30 = (p / pts[n - 7] - 1) * 100, day = (p / s.prev - 1) * 100;
  let sx = 0, sy = 0, sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) { sx += i; sy += pts[i]; sxy += i * pts[i]; sxx += i * i; }
  const den = n * sxx - sx * sx;
  if (!den) return null;
  const slope = (n * sxy - sx * sy) / den, icpt = (sy - slope * sx) / n, line = icpt + slope * (n - 1);
  let ss = 0;
  for (let i = 0; i < n; i++) { const e = pts[i] - (icpt + slope * i); ss += e * e; }
  const sd = Math.sqrt(ss / Math.max(1, n - 2)), slopeH = slope / (sy / n) * 100 * 12;
  const up = (r15 >= cfg.minRise || r30 >= cfg.minRise * 1.5) && slope > 0 && p >= line && day > 0;
  const down = (r15 <= -cfg.minRise || r30 <= -cfg.minRise * 1.5) && slope < 0 && p <= line && day < 0;
  if (!up && !down) return null;
  const r2 = (x) => Math.round(x * 1000) / 1000;
  if (up) {
    const bo = p > line + 1.5 * sd;
    // Stop-Vorschlag: knapp unter dem Tief der letzten 30 Minuten
    const stop = Math.min.apply(null, pts.slice(Math.max(0, n - 7), n - 1)) * 0.998;
    return { dir: 'up', t, px: r2(p), stop: r2(stop), stopPct: r2((stop / p - 1) * 100), r15: r2(r15), r30: r2(r30), day: r2(day), kind: bo ? 'Ausbruch über den Tageskanal' : 'Im steigenden Tageskanal',
      score: r2(Math.max(r15, r30 / 1.5) + slopeH + (bo ? 0.5 : 0)) };
  }
  const bd = p < line - 1.5 * sd;
  return { dir: 'down', t, px: r2(p), r15: r2(r15), r30: r2(r30), day: r2(day), kind: bd ? 'Durchbruch unter den Tageskanal' : 'Im fallenden Tageskanal',
    score: r2(Math.max(-r15, -r30 / 1.5) - slopeH + (bd ? 0.5 : 0)) };
}

function lastPrice(s) {
  if (!s || !s.c) return null;
  for (let i = s.c.length - 1; i >= 0; i--) if (s.c[i] != null && s.c[i] > 0) return s.c[i];
  return null;
}

// ---------------------------------------------------------------------------------------------------
// Filter: Gesamtmarkt, Volumen, Mehrtagestrend
// ---------------------------------------------------------------------------------------------------
const IDX = { eu: '^GDAXI', us: '^GSPC', pre: 'ES=F' };

/** Trendkanal der letzten 20 Handelstage: u = steigend und Kurs über der Linie, d = fallend und darunter, s = seitwärts */
function trendOf(closes) {
  const c = closes.filter((v) => v > 0).slice(-20);
  if (c.length < 15) return null;
  const n = c.length;
  let sx = 0, sy = 0, sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) { sx += i; sy += c[i]; sxy += i * c[i]; sxx += i * i; }
  const den = n * sxx - sx * sx;
  if (!den) return null;
  const slope = (n * sxy - sx * sy) / den, line = (sy - slope * sx) / n + slope * (n - 1), last = c[n - 1];
  const sp = Math.round(slope / (sy / n) * 10000) / 100;              // % je Tag
  return { d: slope > 0 && last >= line ? 'u' : slope < 0 && last <= line ? 'd' : 's', s: sp };
}

/** Tageskurse für den Mehrtagestrend: morgens vor Börsenstart in Etappen (je Lauf maxBatches Sammelabfragen) */
async function prepTrend(kv, list, mk, maxBatches) {
  const key = 'trend:' + mk.day;
  const st = await kvGet(kv, key, { i: 0, map: {} });
  const tickers = list.filter((x) => !x.e).map((x) => x.t);
  if (st.i >= tickers.length || maxBatches <= 0) return st;
  const todayEu = mk.euStart, todayUs = mk.usStart;
  for (let b = 0; b < maxBatches && st.i < tickers.length; b++) {
    const syms = tickers.slice(st.i, st.i + BATCH);
    st.i += syms.length;
    try {
      const url = 'https://query1.finance.yahoo.com/v8/finance/spark?symbols=' + syms.map(encodeURIComponent).join(',') + '&range=3mo&interval=1d';
      const d = parseSpark(JSON.parse(await fetchText(url, { 'Accept': 'application/json' }, 15000)));
      Object.keys(d).forEach((t) => {
        const x = d[t], start = region(t) === 'us' ? todayUs : todayEu;
        const c = x.c.slice();
        if (x.ts.length && x.ts[x.ts.length - 1] >= start) c.pop();     // laufenden Tag nicht mitzählen
        const tr = trendOf(c);
        if (tr) st.map[t] = tr;
      });
    } catch (e) { /* Lücke – Signal dann ohne Trend-Angabe */ }
  }
  await kv.put(key, JSON.stringify(st), { expirationTtl: 2 * 86400 });
  return st;
}

/** Volumen der letzten 15 Min. im Vergleich zur gleichen Uhrzeit der Vortage + VWAP des Tages */
async function volInfo(t, prePost) {
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(t) + '?range=5d&interval=5m' + (prePost ? '&includePrePost=true' : '');
  const j = JSON.parse(await fetchText(url, { 'Accept': 'application/json' }, 8000));
  const r = j && j.chart && j.chart.result && j.chart.result[0];
  if (!r || !r.timestamp) return null;
  const off = (r.meta && r.meta.gmtoffset) || 0, q = (r.indicators && r.indicators.quote && r.indicators.quote[0]) || {};
  const days = [];
  let key = null, cur = null;
  for (let i = 0; i < r.timestamp.length; i++) {
    const v = q.volume && q.volume[i], c = q.close && q.close[i];
    if (!(c > 0)) continue;
    const lt = r.timestamp[i] + off, k = Math.floor(lt / 86400), mi = Math.floor((lt % 86400) / 60);
    if (k !== key) { cur = { b: [] }; days.push(cur); key = k; }
    cur.b.push({ mi, v: v || 0, c, h: (q.high && q.high[i]) || c, l: (q.low && q.low[i]) || c });
  }
  if (days.length < 2) return null;
  const today = days[days.length - 1].b;
  if (today.length < 3) return null;
  const m = today[today.length - 1].mi;
  const now15 = today.slice(-3).reduce((a, x) => a + x.v, 0);
  const prev = days.slice(0, -1).map((d) => d.b.filter((x) => x.mi > m - 15 && x.mi <= m).reduce((a, x) => a + x.v, 0)).filter((x) => x > 0);
  const avg = prev.length ? prev.reduce((a, x) => a + x, 0) / prev.length : 0;
  let pv = 0, vv = 0;
  today.forEach((x) => { const tp = (x.h + x.l + x.c) / 3; pv += tp * x.v; vv += x.v; });
  return { rvol: avg > 0 ? Math.round(now15 / avg * 10) / 10 : null, vwap: vv > 0 ? pv / vv : null };
}

/** Markierungen am Signal; ok = true/false/null (unbekannt) je Filter */
function tagSignal(sg, idxDay, tr, earn) {
  const up = sg.dir === 'up';
  sg.mkt = idxDay == null ? null : up ? idxDay > 0 : idxDay < 0;
  sg.idx = idxDay == null ? null : Math.round(idxDay * 100) / 100;
  sg.trend = tr ? tr.d : null;
  sg.tOk = tr ? (up ? tr.d === 'u' : tr.d === 'd') : null;
  // Relative Stärke: Tagesveränderung der Aktie minus Index (steigend: muss stärker sein als der Markt)
  sg.rs = idxDay == null ? null : Math.round((sg.day - idxDay) * 100) / 100;
  sg.rsOk = sg.rs == null ? null : up ? sg.rs > 0 : sg.rs < 0;
  // Quartalszahlen heute oder am nächsten Handelstag: großes Sprungrisiko
  sg.earn = earn || null;
  sg.eOk = earn === undefined ? null : !earn;
}
// ---------------------------------------------------------------------------------------------------
// KI-Modell (logistische Regression, trainiert nachts per GitHub Action: scripts/train_signal_model.py)
// Merkmale exakt wie features_at() im Python-Skript
// ---------------------------------------------------------------------------------------------------
async function loadModel(kv) {
  const c = await kvGet(kv, 'ml:model', null);
  if (c && Date.now() - c.at < 6 * 3600000) return c.m;
  try {
    const m = JSON.parse(await fetchText(MODEL_URL + '?t=' + Math.floor(Date.now() / 3600000), { 'Accept': 'application/json' }, 6000));
    await kv.put('ml:model', JSON.stringify({ at: Date.now(), m }));
    return m;
  } catch (e) { return c ? c.m : null; }
}
function mlFeatures(s, start, sg, idxD, tr) {
  const pts = [];
  for (let i = 0; i < s.c.length; i++) if (s.c[i] > 0 && s.ts[i] >= start) pts.push(s.c[i]);
  const j = pts.length - 1;
  if (j < 6 || !s.prev) return null;
  const p = pts[j], n = j + 1;
  let sx = 0, sy = 0, sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) { sx += i; sy += pts[i]; sxy += i * pts[i]; sxx += i * i; }
  const den = n * sxx - sx * sx, b = den ? (n * sxy - sx * sy) / den : 0, a = (sy - b * sx) / n, line = a + b * (n - 1);
  let ss = 0;
  for (let i = 0; i < n; i++) { const r = pts[i] - (a + b * i); ss += r * r; }
  const sd = Math.sqrt(ss / n), lo = Math.min.apply(null, pts), hi = Math.max.apply(null, pts);
  const day = (p / s.prev - 1) * 100;
  return {
    r15: (p / pts[j - 3] - 1) * 100, r30: (p / pts[j - 6] - 1) * 100, r60: (p / pts[Math.max(0, j - 12)] - 1) * 100,
    day, gap: (pts[0] / s.prev - 1) * 100, z: sd > 0 ? (p - line) / sd : 0, slope: b / p * 100 * 12,
    tfrac: Math.min(1.5, j * 5 / 390), rpos: hi > lo ? (p - lo) / (hi - lo) : 1,
    lrvol: sg.rvol > 0 ? Math.log(sg.rvol) : null, vwapd: sg.vwap > 0 ? (p / sg.vwap - 1) * 100 : null,
    idx: idxD == null ? null : idxD, rs: idxD == null ? null : day - idxD,
    tr: tr ? (tr.d === 'u' ? 1 : tr.d === 'd' ? -1 : 0) : null, trs: tr ? tr.s : null,
    us: region(sg.t) === 'us' ? 1 : 0
  };
}
function mlScore(m, f) {
  if (!m || !m.coef || !f) return null;
  let z = m.intercept;
  m.features.forEach((k, i) => { const v = f[k]; const x = v == null || !isFinite(v) ? 0 : (v - m.mean[i]) / (m.std[i] || 1); z += m.coef[i] * x; });
  return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
}

/** Qualität: wie viele der bekannten Prüfungen bestanden sind (★ von max. 5) */
function quality(sg) {
  const ks = [sg.mkt, sg.tOk, sg.vOk, sg.rsOk, sg.eOk].filter((v) => v === true || v === false);
  sg.q = ks.filter((v) => v === true).length;
  sg.qMax = ks.length;
  return sg.q;
}
function filtered(sg, cfg) {
  return (cfg.fMarket === 'filter' && sg.mkt === false) || (cfg.fTrend === 'filter' && sg.tOk === false) || (cfg.fVol === 'filter' && sg.vOk === false) ||
    (cfg.fRS === 'filter' && sg.rsOk === false) || (cfg.fEarn === 'filter' && sg.eOk === false);
}
function warnText(sg, cfg) {
  const w = [];
  if (cfg.fMarket !== 'off' && sg.mkt === false) w.push('gegen den Markt');
  if (cfg.fTrend !== 'off' && sg.tOk === false) w.push('gegen den Trend');
  if (cfg.fVol !== 'off' && sg.vOk === false) w.push('wenig Volumen');
  if (cfg.fVol !== 'off' && sg.vOk === true) w.push('Volumen ' + String(sg.rvol).replace('.', ',') + '×');
  if (cfg.fRS !== 'off' && sg.rsOk === false) w.push('schwächer als der Markt');
  if (cfg.fEarn !== 'off' && sg.earn) w.push('Zahlen ' + sg.earn);
  if (sg.qMax) w.push('★' + sg.q + '/' + sg.qMax);
  if (sg.ml != null) w.push('KI ' + sg.ml + ' %');
  return w.length ? ' · ' + w.join(', ') : '';
}

// ---------------------------------------------------------------------------------------------------
// Kerzenmuster (gleiche Regeln wie js/candle-patterns.js in der App)
// ---------------------------------------------------------------------------------------------------
function detectPatterns(cd, from) {
  const n = cd.length, out = [];
  if (n < 8) return out;
  const o = cd.map((x) => x.o), h = cd.map((x) => x.h), l = cd.map((x) => x.l), c = cd.map((x) => x.c);
  const tr = cd.map((x, k) => k ? Math.max(x.h - x.l, Math.abs(x.h - cd[k - 1].c), Math.abs(x.l - cd[k - 1].c)) : x.h - x.l);
  const atr = (i) => { let s = 0, m = 0; for (let j = Math.max(0, i - 14); j < i; j++) { s += tr[j]; m++; } return m ? s / m : (h[i] - l[i]) || 1; };
  const body = (i) => Math.abs(c[i] - o[i]), rng = (i) => h[i] - l[i];
  const upSh = (i) => h[i] - Math.max(o[i], c[i]), loSh = (i) => Math.min(o[i], c[i]) - l[i];
  const green = (i) => c[i] > o[i], red = (i) => c[i] < o[i];
  const trend = (i, a) => { if (i < 6) return 0; const d = (c[i - 1] - c[i - 6]) / a; return d <= -1.5 ? -1 : d >= 1.5 ? 1 : 0; };
  const big = (j) => body(j) >= 0.6 * atr(j) && body(j) >= 0.5 * rng(j);
  for (let i = Math.max(6, from || 0); i < n; i++) {
    const a = atr(i), r = rng(i), b = body(i), t = trend(i, a);
    let name = null, bias = 'neutral', st = 1;
    if (!(r > 0) || !(a > 0)) continue;
    if (i >= 2 && red(i - 2) && big(i - 2) && body(i - 1) <= 0.35 * body(i - 2) && green(i) && c[i] > (o[i - 2] + c[i - 2]) / 2 && trend(i - 1, a) < 0) { name = 'Morning Star'; bias = 'bull'; st = 3; }
    else if (i >= 2 && green(i - 2) && big(i - 2) && body(i - 1) <= 0.35 * body(i - 2) && red(i) && c[i] < (o[i - 2] + c[i - 2]) / 2 && trend(i - 1, a) > 0) { name = 'Evening Star'; bias = 'bear'; st = 3; }
    else if (i >= 2 && green(i) && green(i - 1) && green(i - 2) && big(i) && big(i - 1) && big(i - 2) && c[i] > c[i - 1] && c[i - 1] > c[i - 2] &&
      o[i] > o[i - 1] && o[i] <= c[i - 1] && o[i - 1] > o[i - 2] && o[i - 1] <= c[i - 2] && upSh(i) <= 0.3 * b) { name = 'Drei weiße Soldaten'; bias = 'bull'; st = 2; }
    else if (i >= 2 && red(i) && red(i - 1) && red(i - 2) && big(i) && big(i - 1) && big(i - 2) && c[i] < c[i - 1] && c[i - 1] < c[i - 2] &&
      o[i] < o[i - 1] && o[i] >= c[i - 1] && o[i - 1] < o[i - 2] && o[i - 1] >= c[i - 2] && loSh(i) <= 0.3 * b) { name = 'Drei schwarze Krähen'; bias = 'bear'; st = 2; }
    else if (red(i - 1) && green(i) && o[i] <= c[i - 1] && c[i] >= o[i - 1] && b > body(i - 1) && b >= 0.5 * a && t < 0) { name = 'Bullisches Engulfing'; bias = 'bull'; st = 3; }
    else if (green(i - 1) && red(i) && o[i] >= c[i - 1] && c[i] <= o[i - 1] && b > body(i - 1) && b >= 0.5 * a && t > 0) { name = 'Bärisches Engulfing'; bias = 'bear'; st = 3; }
    else if (red(i - 1) && big(i - 1) && green(i) && o[i] <= c[i - 1] && c[i] > (o[i - 1] + c[i - 1]) / 2 && c[i] < o[i - 1] && t < 0) { name = 'Piercing Line'; bias = 'bull'; st = 2; }
    else if (green(i - 1) && big(i - 1) && red(i) && o[i] >= c[i - 1] && c[i] < (o[i - 1] + c[i - 1]) / 2 && c[i] > o[i - 1] && t > 0) { name = 'Dark Cloud Cover'; bias = 'bear'; st = 2; }
    else if (red(i - 1) && big(i - 1) && Math.max(o[i], c[i]) < o[i - 1] && Math.min(o[i], c[i]) > c[i - 1] && b <= 0.5 * body(i - 1) && t < 0) { name = 'Bullisches Harami'; bias = 'bull'; st = 1; }
    else if (green(i - 1) && big(i - 1) && Math.max(o[i], c[i]) < c[i - 1] && Math.min(o[i], c[i]) > o[i - 1] && b <= 0.5 * body(i - 1) && t > 0) { name = 'Bärisches Harami'; bias = 'bear'; st = 1; }
    else if (r >= 0.8 * a && loSh(i) >= 2 * b && loSh(i) >= 0.55 * r && upSh(i) <= 0.2 * r && t < 0) { name = 'Hammer'; bias = 'bull'; st = 2; }
    else if (r >= 0.8 * a && loSh(i) >= 2 * b && loSh(i) >= 0.55 * r && upSh(i) <= 0.2 * r && t > 0) { name = 'Hanging Man'; bias = 'bear'; st = 1; }
    else if (r >= 0.8 * a && upSh(i) >= 2 * b && upSh(i) >= 0.55 * r && loSh(i) <= 0.2 * r && t > 0) { name = 'Shooting Star'; bias = 'bear'; st = 2; }
    else if (r >= 0.8 * a && upSh(i) >= 2 * b && upSh(i) >= 0.55 * r && loSh(i) <= 0.2 * r && t < 0) { name = 'Umgekehrter Hammer'; bias = 'bull'; st = 1; }
    else if (r >= 0.7 * a && b <= 0.08 * r && t !== 0) { name = 'Doji'; bias = 'neutral'; st = 1; }
    if (!name) continue;
    const pv = out[out.length - 1];
    if (pv && pv.name === name && i - pv.i <= 2) continue;
    out.push({ i, name, bias, st });
  }
  return out;
}

// Formationen (Flaggen, Order Blocks, Fair Value Gaps) – gleiche Regeln wie js/candle-patterns.js (structures)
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


/** OHLC-Kerzen über die Einzelabfrage (spark liefert nur Schlusskurse) */
async function ohlc(t, range, interval, prePost) {
  const j = JSON.parse(await fetchText('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(t) + '?range=' + range + '&interval=' + interval + (prePost ? '&includePrePost=true' : ''), { 'Accept': 'application/json' }, 8000));
  const r = j && j.chart && j.chart.result && j.chart.result[0];
  if (!r || !r.timestamp) return [];
  const q = (r.indicators && r.indicators.quote && r.indicators.quote[0]) || {}, out = [];
  for (let i = 0; i < r.timestamp.length; i++) {
    const c = q.close && q.close[i];
    if (!(c > 0)) continue;
    const o = (q.open && q.open[i]) || c;
    out.push({ ts: r.timestamp[i], o, h: Math.max((q.high && q.high[i]) || c, o, c), l: Math.min((q.low && q.low[i]) || c, o, c), c });
  }
  return out;
}

/** Neue Formations-Ereignisse ab Kerze fromI: Flaggen-Ausbruch, Retest eines Order Blocks */
function structHits(cd, fromI) {
  const st = structures(cd), out = [];
  st.flags.forEach((f) => { if (f.breakout != null && f.breakout >= fromI) out.push({ i: f.breakout, name: f.name + '-Ausbruch', bias: f.bias }); });
  st.obs.forEach((o) => { if (o.end == null && o.retest != null && o.retest >= fromI) out.push({ i: o.retest, name: 'Retest ' + o.name + ' (' + o.bottom.toFixed(2) + '–' + o.top.toFixed(2) + ')', bias: o.bias }); });
  return out;
}

/**
 * Kerzenmuster für deine Watchlist, gekaufte Positionen und heute aufgefallene Aktien:
 * - 5-Min.-Kerzen während der Handelszeit (reihum, so viele wie das Abfrage-Limit erlaubt)
 * - Tageskerze einmal nach Börsenschluss (Xetra ab 17:40, USA ab 22:05 deutscher Zeit)
 */
async function patternRun(kv, cfg, mk, pre, now, extraT, budget) {
  const parts = [];
  if (budget <= 0 || (cfg.patIntra === false && cfg.patDaily === false)) return parts;
  const watch = await kvGet(kv, 'watch', { list: [] });
  const set = [...new Set((watch.list || []).concat(extraT || []))].slice(0, 60);
  if (!set.length) return parts;
  const key = 'pat:' + mk.day;
  const st = await kvGet(kv, key, { cur: 0, last: {}, daily: {} });
  const nowS = Math.floor(now.getTime() / 1000);
  const hits = [];
  // 1) Tageskerzen nach Börsenschluss
  const euDaily = mk.beWk && mk.beHm >= 17 * 60 + 40 && mk.beHm < 19 * 60;
  const usDaily = mk.nyWk && mk.nyHm >= 16 * 60 + 5 && mk.nyHm < 18 * 60;
  if (cfg.patDaily !== false && (euDaily || usDaily)) {
    const due = set.filter((t) => !st.daily[t] && ((euDaily && region(t) === 'eu') || (usDaily && region(t) === 'us'))).slice(0, budget);
    budget -= due.length;
    const res = await Promise.allSettled(due.map((t) => ohlc(t, '3mo', '1d')));
    res.forEach((r, k) => {
      const t = due[k];
      st.daily[t] = 1;
      if (r.status !== 'fulfilled' || r.value.length < 10) return;
      const cd = r.value;
      detectPatterns(cd, cd.length - 1).forEach((p) => { if (p.bias !== 'neutral') hits.push({ t, name: p.name, bias: p.bias, tf: 'Tag' }); });
      structHits(cd, cd.length - 1).forEach((x) => hits.push(Object.assign({ t, tf: 'Tag' }, x)));
    });
  }
  // 2) 5-Min.-Kerzen während der Handelszeit
  if (cfg.patIntra !== false && budget > 0) {
    const live = set.filter((t) => { const rg = region(t); return (rg === 'eu' && mk.eu) || (rg === 'us' && (mk.us || pre)); });
    if (live.length) {
      const take = Math.min(budget, live.length, 8), pick = [];
      for (let k = 0; k < take; k++) pick.push(live[(st.cur + k) % live.length]);
      st.cur = (st.cur + take) % live.length;
      const res = await Promise.allSettled(pick.map((t) => ohlc(t, '1d', '5m', region(t) === 'us' && pre && !mk.us)));
      res.forEach((r, k) => {
        const t = pick[k];
        if (r.status !== 'fulfilled') return;
        let cd = r.value;
        if (cd.length && cd[cd.length - 1].ts + 300 > nowS) cd = cd.slice(0, -1);   // laufende Kerze nicht werten
        if (cd.length < 8) return;
        const last = st.last[t] || 0;
        // Erster Blick heute: nur die letzten 2 fertigen Kerzen, danach alles seit der letzten Prüfung
        detectPatterns(cd, last ? Math.max(6, cd.length - 12) : cd.length - 2).forEach((p) => {
          if (cd[p.i].ts <= last || p.bias === 'neutral' || p.st < 2) return;      // schwache Muster auf 5 Min. sind Rauschen
          hits.push({ t, name: p.name, bias: p.bias, tf: '5 Min.', ts: cd[p.i].ts });
        });
        const fromI = last ? cd.findIndex((x) => x.ts > last) : cd.length - 2;
        if (fromI >= 0) structHits(cd, fromI).forEach((x) => hits.push(Object.assign({ t, tf: '5 Min.', ts: cd[x.i].ts }, x)));
        st.last[t] = cd[cd.length - 1].ts;
      });
    }
  }
  await kv.put(key, JSON.stringify(st), { expirationTtl: 2 * 86400 });
  if (hits.length) {
    const ico = (h) => h.bias === 'bull' ? '▲' : '▼';
    const one = hits.length === 1;
    parts.push({
      title: '🕯️ ' + (one ? hits[0].t + ' ' + hits[0].name + ' (' + hits[0].tf + ')' : hits.length + ' Kerzenmuster'),
      line: hits.slice(0, 5).map((h) => ico(h) + ' ' + h.t + ' ' + h.name + ' (' + h.tf + (h.ts ? ', ' + new Date(h.ts * 1000).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }) : '') + ')').join('\n'),
      url: one ? './#/stock/' + encodeURIComponent(hits[0].t) + '/chart' : null
    });
  }
  return parts;
}

/** Handelswährung je Aktie (für Kursalarme in EUR), im KV gemerkt; höchstens 6 neue Abfragen je Lauf */
async function alertCurrencies(kv, tickers) {
  const out = {};
  let fetched = 0;
  for (const t of tickers) {
    let c = await kv.get('cur:' + t);
    if (!c && fetched < 3) {
      fetched++;
      try {
        const j = JSON.parse(await fetchText('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(t) + '?range=1d&interval=1d', { 'Accept': 'application/json' }, 8000));
        c = j && j.chart && j.chart.result && j.chart.result[0] && j.chart.result[0].meta && j.chart.result[0].meta.currency;
        if (c) await kv.put('cur:' + t, c);
      } catch (e) { /* nächster Lauf */ }
    }
    if (!c && region(t) === 'eu' && /\.(DE|F|PA|AS|MI|MC|BR|HE|VI|LS|IR)$/.test(t)) c = 'EUR';
    if (!c && region(t) === 'us' && !/=/.test(t)) c = 'USD';
    out[t] = c || null;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Ein Lauf
// ---------------------------------------------------------------------------------------------------
async function run(env, manual) {
  const kv = env.ALARM;
  if (!kv) return { error: 'KV-Speicher ALARM fehlt (Einrichtung Schritt 2).' };
  const cfg = Object.assign({}, DEFAULT_CFG, await kvGet(kv, 'cfg', {}));
  const now = new Date(), mk = markets(now);
  const pre = mk.usPre && cfg.usPre !== false;                          // vorbörsliche US-Kurse holen
  REQ = 0;
  const all = await kvGet(kv, 'tickers', null);
  // Vor Börsenstart (6:30–9:15 Uhr): Tageskurse für den Mehrtagestrend holen
  if (!manual && cfg.fTrend !== 'off' && mk.beWk && mk.beHm >= 6 * 60 + 30 && mk.beHm < 9 * 60 + 15 && all && all.list) {
    await prepTrend(kv, all.list, mk, 30);
  }
  if (!manual && (!cfg.enabled || (!mk.eu && !mk.us && !pre))) {
    // Börsen zu: nur die Tageskerzen-Muster nach Börsenschluss prüfen
    if (cfg.enabled && cfg.patDaily !== false) {
      const pos0 = await kvGet(kv, 'pos:' + mk.day, { list: [] });
      const pp = await patternRun(kv, cfg, mk, false, now, (pos0.list || []).filter((p) => !p.sold).map((p) => p.t), 40 - REQ);
      if (pp.length) {
        const msg = { title: pp.map((x) => x.title).join(' · '), body: pp.map((x) => x.line).join('\n'), url: pp[0].url || './#/rising', tag: 'muster-' + now.getTime(), at: now.toISOString() };
        await kv.put('msg', JSON.stringify(msg), { expirationTtl: 86400 });
        await pushAll(kv);
      }
    }
    return { skipped: true };
  }

  if (!all || !all.list || !all.list.length) {
    const r = { at: now.toISOString(), error: 'Noch keine Tickerliste – einmal die App-Seite „Letzte 5 Min.“ öffnen.', signals: [], falls: [] };
    await kv.put('latest', JSON.stringify(r));
    return r;
  }
  const names = {};
  all.list.forEach((x) => { names[x.t] = x.n; });
  const posKey = 'pos:' + mk.day;
  const pos = await kvGet(kv, posKey, { list: [] });
  const posT = {};
  (pos.list || []).forEach((p) => { posT[p.t] = 1; });
  // Kursalarme aus der App (Zielkurs in EUR, über/unter)
  const alerts = await kvGet(kv, 'alerts', { list: [], fired: {} });
  const alertT = {};
  (alerts.list || []).forEach((a) => { if (!(alerts.fired || {})[a.id]) alertT[a.t] = 1; });
  const sigOK = {};
  all.list.forEach((x) => { if (!x.e) sigOK[x.t] = 1; });
  const isOpen = (t) => { const rg = region(t); return manual || (rg === 'eu' && mk.eu) || (rg === 'us' && (mk.us || pre)) || (rg === 'other' && (mk.eu || mk.us)); };
  const known = {};
  const pick = all.list.filter((x) => { known[x.t] = 1; return (!x.e || posT[x.t] || alertT[x.t]) && isOpen(x.t) && (region(x.t) !== 'other' || alertT[x.t] || posT[x.t] || manual); });
  Object.keys(alertT).concat(Object.keys(posT)).forEach((t) => { if (!known[t] && isOpen(t)) { known[t] = 1; pick.push({ t }); } });
  // Währungen der Alarm-Aktien (einmalig je Aktie ermittelt) und Wechselkurse EUR→Währung
  const curOf = await alertCurrencies(kv, Object.keys(alertT).filter((t) => pick.some((x) => x.t === t)));
  const fxSyms = [...new Set(Object.values(curOf).filter((c) => c && c !== 'EUR').map((c) => 'EUR' + (c === 'GBp' || c === 'GBX' ? 'GBP' : c) + '=X'))];
  // Getrennte Sammelabfragen: US-Werte vorbörslich mit includePrePost
  const batches = [];
  const usL = pick.filter((x) => region(x.t) === 'us'), restL = pick.filter((x) => region(x.t) !== 'us');
  const preMode = pre && !mk.us;                                       // US vorbörslich: eigene Reihe statt spark
  [[restL, false], [preMode ? [] : usL, false]].forEach(([l, pp]) => { for (let i = 0; i < l.length; i += BATCH) batches.push({ s: l.slice(i, i + BATCH).map((x) => x.t), pp }); });
  if (fxSyms.length) batches.push({ s: fxSyms, pp: false });
  // Gesamtmarkt: DAX (Europa), S&P 500 (USA), vorbörslich der S&P-Future
  const idxSyms = [];
  if (mk.eu || manual) idxSyms.push(IDX.eu);
  if (mk.us || manual) idxSyms.push(IDX.us);
  if (pre && !mk.us) idxSyms.push(IDX.pre);
  if (cfg.fMarket !== 'off' && idxSyms.length) batches.push({ s: idxSyms, pp: false });

  // Abfragen; bei 401/403 einmal mit Yahoo-Sitzung (Cookie + Crumb) wiederholen
  const data = {}, errors = [];
  let sess = await kvGet(kv, 'yahoo:useSession', false) ? await yahooSession(kv).catch(() => null) : null;
  for (let i = 0; i < batches.length; i += PARALLEL) {
    const part = batches.slice(i, i + PARALLEL);
    const res = await Promise.allSettled(part.map((b) => sparkBatch(b.s, sess, b.pp)));
    for (let k = 0; k < res.length; k++) {
      const r = res[k];
      if (r.status === 'fulfilled') { Object.assign(data, r.value); continue; }
      const st = r.reason && r.reason.status;
      if ((st === 401 || st === 403) && !sess) {
        sess = await yahooSession(kv).catch(() => null);
        if (sess) {
          await kv.put('yahoo:useSession', 'true');
          try { Object.assign(data, await sparkBatch(part[k].s, sess, part[k].pp)); continue; } catch (e2) { errors.push(String(e2.message)); continue; }
        }
      }
      errors.push(String(r.reason && r.reason.message || r.reason));
    }
  }
  if (preMode && usL.length) {
    const pm = await preMarketSeries(kv, usL.map((x) => x.t), mk, now);
    Object.assign(data, pm.data);
    pm.errors.forEach((e) => errors.push(e));
  }

  const found = [], moves = {};
  Object.keys(data).forEach((t) => {
    if (!sigOK[t]) return;                                              // ETFs, Wechselkurse, nur-Alarm-Aktien: keine Signale
    const rg = region(t);
    const start = manual && !mk.eu && !mk.us && !pre ? 0 : (rg === 'us' ? mk.usStart : mk.euStart);
    const mv = moveOf(data[t], start);
    if (mv) moves[t] = mv;
    const sg = signal(t, data[t], cfg, start);
    if (!sg) return;
    sg.n = names[t] || t;
    if (rg === 'us' && pre && !mk.us) { sg.pre = true; sg.kind = 'Vorbörslich · ' + sg.kind; }
    found.push(sg);
  });
  found.sort((a, b) => b.score - a.score);
  const trendSt = cfg.fTrend !== 'off' ? await kvGet(kv, 'trend:' + mk.day, { i: 0, map: {} }) : { map: {} };
  const idxDay = (sym) => { const x = data[sym], lp = lastPrice(x); return lp && x.prev ? (lp / x.prev - 1) * 100 : null; };
  // Quartalszahlen: Datum aus der App-Tickerliste (heute / nächster Handelstag)
  const edOf = {};
  all.list.forEach((x) => { if (x.ed) edOf[x.t] = x.ed; });
  const addDays = (iso, k) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10); };
  const nextTd = (iso) => { let d = addDays(iso, 1); while ([0, 6].indexOf(new Date(d + 'T12:00:00Z').getUTCDay()) !== -1) d = addDays(d, 1); return d; };
  const nyDay = new Date((mk.usStart + 12 * 3600) * 1000).toISOString().slice(0, 10);
  const nowSec = Math.floor(now.getTime() / 1000);
  found.forEach((sg) => {
    const rg = region(sg.t);
    const iSym = rg === 'us' ? (sg.pre ? IDX.pre : IDX.us) : IDX.eu;
    const dd = rg === 'us' ? nyDay : mk.day, ed = edOf[sg.t];
    const earn = cfg.fEarn === 'off' ? null : ed === undefined ? undefined : ed === dd ? 'heute' : ed === nextTd(dd) ? 'morgen' : '';
    tagSignal(sg, cfg.fMarket !== 'off' || cfg.fRS !== 'off' ? idxDay(iSym) : null, trendSt.map[sg.t], earn);
    if (cfg.fRS === 'off') { sg.rs = null; sg.rsOk = null; }
    if (cfg.fMarket === 'off') sg.mkt = null;
    // Alter des letzten Kurses (Yahoo ist teils verzögert)
    const ts = data[sg.t] && data[sg.t].ts;
    if (ts && ts.length) { sg.dataTs = ts[ts.length - 1]; sg.ageMin = Math.max(0, Math.round((nowSec - sg.dataTs) / 60)); }
    quality(sg);
  });

  // Tageszähler: höchstens maxPerDay je Aktie und Richtung, Abstand gapMin, nur bei neuem Hoch/Tief
  const dayKey = 'day:' + mk.day;
  const day = await kvGet(kv, dayKey, { counts: {}, log: [] });
  const fresh = [], cand = [];
  found.forEach((sg) => {
    const rg = region(sg.t);
    if (!((rg === 'eu' && mk.eu) || (rg === 'us' && (mk.us || pre)))) return;     // Börse zu: nur anzeigen
    if (sg.dir === 'down' && !cfg.notifyDown) return;
    const key = (sg.dir === 'down' ? 'v:' : '') + sg.t;
    const c = day.counts[key] || { n: 0, ts: 0, px: 0 };
    const newExt = sg.dir === 'down' ? sg.px <= c.px * 0.995 : sg.px >= c.px * 1.005;
    if (c.n >= cfg.maxPerDay || (c.ts && Date.now() - c.ts < cfg.gapMin * 60000) || (c.px && !newExt)) return;
    if (filtered(sg, cfg)) return;                                      // Markt/Trend schon bekannt
    cand.push({ sg, key, c });
  });
  // Volumen nur für Meldungs-Kandidaten prüfen (je eine Abfrage) – so viele, wie das Abfrage-Limit erlaubt
  if (cfg.fVol !== 'off') {
    const budget = Math.max(0, 44 - REQ - Math.min(MAX_DEVICES, 3));
    const chk = cand.slice(0, budget);
    const vi = await Promise.allSettled(chk.map((x) => volInfo(x.sg.t, x.sg.pre)));
    vi.forEach((r, i) => {
      const sg = chk[i].sg, v = r.status === 'fulfilled' ? r.value : null;
      if (!v) return;
      sg.rvol = v.rvol;
      sg.vOk = v.rvol == null ? null : v.rvol >= 1.5;
      if (v.vwap) { sg.vwap = v.vwap; sg.vwapOk = sg.dir === 'up' ? sg.px > v.vwap : sg.px < v.vwap; }
    });
  }
  // KI-Wahrscheinlichkeit für steigende Signale (Plus bis Börsenschluss nach Kosten)
  const model = await loadModel(kv).catch(() => null);
  if (model && model.coef) {
    const scoreIt = (sg) => {
      if (sg.dir !== 'up' || !data[sg.t]) return;
      const rg = region(sg.t), start = rg === 'us' ? mk.usStart : mk.euStart;
      const iSym = rg === 'us' ? (sg.pre ? IDX.pre : IDX.us) : IDX.eu;
      const f = mlFeatures(data[sg.t], start, sg, idxDay(iSym), trendSt.map[sg.t]);
      const pr = mlScore(model, f);
      if (pr != null) sg.ml = Math.round(pr * 100);
    };
    found.forEach(scoreIt);
  }
  cand.forEach(({ sg, key, c }) => {
    quality(sg);
    if (model && model.usable && cfg.minMl > 0 && sg.dir === 'up' && sg.ml != null && sg.ml < cfg.minMl) return;   // KI hält das Signal für schwach
    if (filtered(sg, cfg)) return;
    if (cfg.minQ > 0 && sg.qMax && sg.q < Math.min(cfg.minQ, sg.qMax)) return;      // zu wenige Prüfungen bestanden
    day.counts[key] = { n: c.n + 1, ts: Date.now(), px: sg.px };
    sg.nr = c.n + 1; sg.at = now.toISOString();
    fresh.push(sg);
  });
  // Starke Bewegung in der letzten Stunde (≥ hourMin %) – einmal je Aktie und Tag melden
  const hMin = Math.max(1, Number(cfg.hourMin) || 5), hour = [], hourDown = [], hourFresh = [], hourNew = [];
  const isLive = (t) => { const rg = region(t); return (rg === 'eu' && mk.eu) || (rg === 'us' && (mk.us || pre)); };
  Object.keys(moves).forEach((t) => {
    const m = moves[t];
    if (!(manual && !mk.eu && !mk.us && !pre) && !isLive(t)) return;
    const row = { t, n: names[t] || t, px: m.px, day: r2(m.day), r60: r2(m.r60), r15: r2(m.r15), pre: region(t) === 'us' && pre && !mk.us };
    if (m.r60 >= hMin && m.day > 0) hour.push(row);
    else if (m.r60 <= -hMin && m.day < 0) hourDown.push(row);
  });
  hour.sort((a, b) => b.r60 - a.r60); hourDown.sort((a, b) => a.r60 - b.r60);
  // Heute im Blick: jede gemeldete oder stark bewegte Aktie bleibt für den Rest des Tages in der Liste
  day.seen = day.seen || {};
  let seenCh = false;
  const addSeen = (x, why, dir) => {
    if (day.seen[x.t]) { const z = day.seen[x.t]; z.hits = (z.hits || 1) + 1; if (z.why.indexOf(why) === -1) z.why += ',' + why; seenCh = true; return false; }
    day.seen[x.t] = { t: x.t, n: x.n || names[x.t] || x.t, at: now.toISOString(), px: x.px, why, dir, hits: 1 };
    seenCh = true;
    return true;
  };
  fresh.forEach((sg) => addSeen(sg, '5m', sg.dir));
  hour.concat(hourDown).forEach((x) => {
    const key = 'h:' + (x.r60 < 0 ? 'v:' : '') + x.t;
    if (day.counts[key]) return;
    day.counts[key] = { n: 1, ts: Date.now(), px: x.px };
    seenCh = true;
    if (x.r60 > 0) hourNew.push(x);
    addSeen(x, '1h', x.r60 < 0 ? 'down' : 'up');
    if (cfg.hourPush !== false && (x.r60 > 0 || cfg.notifyDown)) hourFresh.push(x);
  });
  const seenT = Object.keys(day.seen).slice(0, 120);
  const track = {};
  seenT.forEach((t) => { const m = moves[t]; if (m) track[t] = { px: m.px, day: r2(m.day), r60: r2(m.r60) }; });
  if (fresh.length || seenCh) {
    day.log = fresh.concat(day.log || []).slice(0, 300);
    await kv.put(dayKey, JSON.stringify(day), { expirationTtl: 3 * 86400 });
  }
  // Signal-Journal (für die Signal-Bilanz der App, auch wenn die App tagelang nicht offen war):
  // erstes steigendes 5-Min.-Signal und erster 1-Std.-Anstieg je Aktie und Börsentag
  const jAdd = fresh.filter((x) => x.dir === 'up').map((x) => ({ x, src: '5m' }))
    .concat(hourNew.map((x) => ({ x, src: '1h' })));
  if (jAdd.length) {
    const jr = await kvGet(kv, 'journal', []);
    const have = {};
    jr.forEach((e) => { have[e.t + '|' + e.day + '|' + (e.src || '5m')] = 1; });
    const nyDate = new Date((mk.usStart + 12 * 3600) * 1000).toISOString().slice(0, 10);
    jAdd.forEach(({ x, src }) => {
      const d = region(x.t) === 'us' ? nyDate : mk.day;
      if (have[x.t + '|' + d + '|' + src]) return;
      have[x.t + '|' + d + '|' + src] = 1;
      jr.unshift({ t: x.t, n: x.n || names[x.t] || x.t, day: d, at: now.toISOString(), px: x.px, stop: x.stop || null, kind: x.kind || 'Anstieg in 1 Std.', src, pre: !!x.pre });
    });
    await kv.put('journal', JSON.stringify(jr.slice(0, 800)));
  }
  const latest = {
    at: now.toISOString(), markets: { eu: mk.eu, us: mk.us, usPre: pre }, requested: pick.length, ok: Object.keys(data).length,
    signals: found.filter((x) => x.dir === 'up').slice(0, 40), falls: found.filter((x) => x.dir === 'down').slice(0, 40),
    fresh: fresh.length, errors: errors.slice(0, 3), manual: !!manual, closed: !mk.eu && !mk.us && !pre,
    hour: hour.slice(0, 40), hourDown: hourDown.slice(0, 20), hourMin: hMin, track
  };
  await kv.put('latest', JSON.stringify(latest));
  // Mehrtagestrend fehlt noch (z. B. Worker erst nach 9:15 eingerichtet): in kleinen Etappen nachholen
  if (cfg.fTrend !== 'off' && (trendSt.i || 0) < all.list.length && REQ < 38) await prepTrend(kv, all.list, mk, Math.min(3, 42 - REQ));

  // Gekaufte Aktien: Stop unterschritten?
  const stopHits = [];
  if (!manual || mk.eu || mk.us || pre) {
    let changed = false;
    (pos.list || []).forEach((p) => {
      const lp = lastPrice(data[p.t]);
      if (lp && p.stop && lp <= p.stop && !p.stopHit) { p.stopHit = now.toISOString(); p.hitPx = lp; stopHits.push(p); changed = true; }
    });
    if (changed) await kv.put(posKey, JSON.stringify(pos), { expirationTtl: 3 * 86400 });
  }
  // Kursalarme prüfen (Kurs in EUR umgerechnet, wie in der App)
  const alertHits = [];
  if (alerts.list && alerts.list.length) {
    alerts.fired = alerts.fired || {};
    alerts.list.forEach((a) => {
      if (alerts.fired[a.id] || !data[a.t]) return;
      const lp = lastPrice(data[a.t]), cur = curOf[a.t];
      if (!cur) return;                                                  // Währung unbekannt: lieber nicht melden
      let eur = lp;
      if (lp && cur !== 'EUR') {
        const fx = lastPrice(data['EUR' + (cur === 'GBp' || cur === 'GBX' ? 'GBP' : cur) + '=X']);
        eur = fx ? lp / fx / (cur === 'GBp' || cur === 'GBX' ? 100 : 1) : null;
      }
      if (!eur) return;
      if (a.dir === 'above' ? eur >= a.target : eur <= a.target) {
        alerts.fired[a.id] = { at: now.toISOString(), px: Math.round(eur * 100) / 100 };
        alertHits.push({ a, px: eur });
      }
    });
    if (alertHits.length) await kv.put('alerts', JSON.stringify(alerts));
  }
  // Erinnerung 15 Min. vor Börsenschluss (Xetra 17:15, USA 21:45 deutscher Zeit), einmal je Börse und Tag
  const reminders = [];
  const be = tzNow('Europe/Berlin', now), ny = tzNow('America/New_York', now);
  const remind = async (reg, inWindow, label) => {
    if (!inWindow) return;
    const rk = 'remind:' + reg + ':' + mk.day;
    if (await kv.get(rk)) return;
    const mine = (pos.list || []).filter((p) => region(p.t) === reg && !p.sold).map((p) => p.t);
    const alerted = (day.log || []).filter((x) => x.dir === 'up' && region(x.t) === reg).map((x) => x.t);
    const list = mine.length ? mine : alerted.filter((t, i) => alerted.indexOf(t) === i);
    if (!list.length) return;
    await kv.put(rk, '1', { expirationTtl: 2 * 86400 });
    reminders.push({ label, mine: mine.length > 0, list });
  };
  if (!manual) {
    await remind('eu', mk.eu && be.hm >= 17 * 60 + 15 && be.hm < 17 * 60 + 25, 'Xetra');
    await remind('us', mk.us && ny.hm >= 15 * 60 + 45 && ny.hm < 15 * 60 + 55, 'US-Börse');
  }

  let pushed = 0;
  const parts = [];
  // Kerzenmuster: Watchlist + offene Positionen + heute aufgefallene steigende Aktien
  const patExtra = (pos.list || []).filter((p) => !p.sold).map((p) => p.t)
    .concat(Object.keys(day.seen || {}).filter((t) => day.seen[t].dir !== 'down').slice(0, 20));
  const patParts = await patternRun(kv, cfg, mk, pre, now, patExtra, Math.max(0, 44 - REQ - Math.min(MAX_DEVICES, 3))).catch(() => []);
  const eurS = (v) => Number(v).toFixed(2).replace('.', ',') + ' €';
  alertHits.forEach((h) => parts.push({ title: '🔔 ' + h.a.t + ' ' + (h.a.dir === 'above' ? 'über ' : 'unter ') + eurS(h.a.target), line: h.a.t + ' jetzt ' + eurS(h.px) + ' (Kursalarm)' }));
  stopHits.forEach((p) => parts.push({ title: '🛑 ' + p.t + ' unter deinem Stop', line: p.t + ' ' + String(p.hitPx).replace('.', ',') + ' – Stop war ' + String(p.stop).replace('.', ',') }));
  hourFresh.slice(0, 4).forEach((x) => parts.push({ title: (x.r60 > 0 ? '🚀 ' : '🔻 ') + x.t + ' ' + fmt(x.r60) + ' in 1 Std.', line: x.t + ' ' + fmt(x.r60) + ' in der letzten Stunde · Tag ' + fmt(x.day) + (x.pre ? ' (vorbörslich)' : '') }));
  if (hourFresh.length > 4) parts.push({ title: '+' + (hourFresh.length - 4) + ' weitere', line: hourFresh.slice(4, 10).map((x) => x.t).join(', ') + ' ebenfalls stark in 1 Std.' });
  reminders.forEach((r) => parts.push({ title: '⏰ ' + r.label + ' schließt in 15 Min.', line: (r.mine ? 'Deine Positionen: ' : 'Heute gemeldet: ') + r.list.slice(0, 6).join(', ') + ' – verkaufen?' }));
  patParts.forEach((x) => parts.push(x));
  if (parts.length && !fresh.length) {
    const msg = { title: parts.map((x) => x.title).join(' · '), body: parts.map((x) => x.line).join('\n'), url: parts.length === 1 && parts[0].url ? parts[0].url : './#/rising', tag: 'alarm-' + now.getTime(), at: now.toISOString() };
    await kv.put('msg', JSON.stringify(msg), { expirationTtl: 86400 });
    pushed = await pushAll(kv);
  }
  if (fresh.length) {
    const ups = fresh.filter((s) => s.dir === 'up'), downs = fresh.filter((s) => s.dir === 'down');
    const part = (list, ico, one, many) => !list.length ? null : {
      title: list.length === 1 ? ico + ' ' + list[0].t + ' ' + one : ico + ' ' + list.length + ' Aktien ' + many,
      lines: list.slice(0, 3).map((s) => s.t + (s.pre ? ' (vorbörslich)' : '') + ' ' + fmt(s.r15) + ' in 15 Min. · Tag ' + fmt(s.day) + (s.stopPct != null ? ' · Stop ' + fmt(s.stopPct) : '') + warnText(s, cfg))
    };
    const a = part(ups, '📈', 'steigt gerade', 'steigen gerade'), b = part(downs, '📉', 'fällt gerade', 'fallen gerade');
    const msg = {
      title: [].concat(parts.map((x) => x.title), a ? [a.title] : [], b ? [b.title] : []).join(' · '),
      body: [].concat(parts.map((x) => x.line), a ? a.lines : [], b ? b.lines : []).join('\n') + (fresh.length > 6 ? '\n… und weitere' : ''),
      url: './#/rising', tag: 'alarm-' + now.getTime(), at: now.toISOString()
    };
    await kv.put('msg', JSON.stringify(msg), { expirationTtl: 86400 });
    pushed = await pushAll(kv);
  }
  latest.pushed = pushed;
  return latest;
}

// ---------------------------------------------------------------------------------------------------
// Web-Push ohne Inhalt (das Gerät holt den Text über /msg) – VAPID-Schlüssel im KV
// ---------------------------------------------------------------------------------------------------
function b64url(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function vapid(kv) {
  let k = await kvGet(kv, 'vapid', null);
  if (k && k.pub && k.jwk) return k;
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  k = { pub: b64url(await crypto.subtle.exportKey('raw', pair.publicKey)), jwk: await crypto.subtle.exportKey('jwk', pair.privateKey) };
  await kv.put('vapid', JSON.stringify(k));
  return k;
}
async function vapidHeader(kv, endpoint) {
  const k = await vapid(kv);
  const enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://spamispam018-lab.github.io' });
  const key = await crypto.subtle.importKey('jwk', k.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(unsigned));
  return 'vapid t=' + unsigned + '.' + b64url(sig) + ', k=' + k.pub;
}
async function pushAll(kv) {
  const subs = await kvGet(kv, 'subs', []);
  if (!subs.length) return 0;
  let ok = 0;
  const keep = [];
  for (const s of subs.slice(0, MAX_DEVICES)) {
    try {
      const r = await fetch(s.endpoint, { method: 'POST', headers: { 'TTL': '1800', 'Urgency': 'high', 'Content-Length': '0', 'Authorization': await vapidHeader(kv, s.endpoint) } });
      if (r.status === 404 || r.status === 410) continue;      // Gerät abgemeldet
      keep.push(s);
      if (r.ok) ok++;
    } catch (_) { keep.push(s); }
  }
  if (keep.length !== subs.length) await kv.put('subs', JSON.stringify(keep));
  return ok;
}

// ---------------------------------------------------------------------------------------------------
// Endpunkte
// ---------------------------------------------------------------------------------------------------
function cleanTickers(list) {
  if (!Array.isArray(list)) return null;
  return list.filter((x) => x && /^[A-Z0-9.\-^=]{1,15}$/.test(String(x.t || '').toUpperCase()))
    .slice(0, 1500).map((x) => ({ t: String(x.t).toUpperCase(), n: String(x.n || x.t).slice(0, 40), e: x.e ? 1 : 0,
      ed: /^\d{4}-\d\d-\d\d$/.test(String(x.ed || '')) ? x.ed : undefined, s: x.s ? String(x.s).slice(0, 30) : undefined }));
}
async function saveCfg(kv, body) {
  const cur = Object.assign({}, DEFAULT_CFG, await kvGet(kv, 'cfg', {}));
  if (typeof body.enabled === 'boolean') cur.enabled = body.enabled;
  if (typeof body.notifyDown === 'boolean') cur.notifyDown = body.notifyDown;
  if (typeof body.usPre === 'boolean') cur.usPre = body.usPre;
  ['fMarket', 'fVol', 'fTrend', 'fRS', 'fEarn'].forEach((k) => { if (FMODES.indexOf(body[k]) !== -1) cur[k] = body[k]; });
  if (Number(body.minQ) >= 0 && Number(body.minQ) <= 5) cur.minQ = Number(body.minQ);
  if (Number(body.minMl) >= 0 && Number(body.minMl) <= 90) cur.minMl = Number(body.minMl);
  if (Number(body.hourMin) >= 1 && Number(body.hourMin) <= 30) cur.hourMin = Number(body.hourMin);
  if (typeof body.hourPush === 'boolean') cur.hourPush = body.hourPush;
  if (typeof body.patIntra === 'boolean') cur.patIntra = body.patIntra;
  if (typeof body.patDaily === 'boolean') cur.patDaily = body.patDaily;
  if (isFinite(body.minRise)) cur.minRise = Math.min(5, Math.max(0.3, Number(body.minRise)));
  await kv.put('cfg', JSON.stringify(cur));
  return cur;
}

async function route(path, request, env) {
  const kv = env.ALARM;
  if (path === '/' ) return json({ ok: true, name: 'aktien-alarme', kv: !!kv });
  if (!kv) return json({ error: 'KV-Speicher ALARM fehlt (Einrichtung Schritt 2).', setup: true }, 503);

  if (path === '/key') return json({ publicKey: (await vapid(kv)).pub });
  if (path === '/msg') return json(await kvGet(kv, 'msg', { title: '📈 5-Minuten-Alarm', body: 'Öffne die App für Details.', url: './#/rising' }));
  if (path === '/latest') {
    const mk = markets(new Date());
    const [latest, day, cfg, subs, tk, pos, al] = await Promise.all([kvGet(kv, 'latest', null), kvGet(kv, 'day:' + mk.day, { log: [] }),
      kvGet(kv, 'cfg', {}), kvGet(kv, 'subs', []), kvGet(kv, 'tickers', null), kvGet(kv, 'pos:' + mk.day, { list: [] }), kvGet(kv, 'alerts', { list: [], fired: {} })]);
    return json({ latest, today: (day.log || []).slice(0, 150), journal: (await kvGet(kv, 'journal', [])).slice(0, 400), seen: day.seen || {}, positions: pos.list || [], cfg: Object.assign({}, DEFAULT_CFG, cfg), devices: subs.length,
      tickers: tk && tk.list ? tk.list.length : 0, tickersAt: tk && tk.ts,
      alerts: (al.list || []).length, alertsFired: al.fired || {},
      trend: (await kvGet(kv, 'trend:' + mk.day, { i: 0, map: {} })).i || 0,
      watch: ((await kvGet(kv, 'watch', { list: [] })).list || []).length, open: { eu: mk.eu, us: mk.us, usPre: mk.usPre } });
  }

  if (request.method !== 'POST') return json({ error: 'Unbekannt' }, 404);
  if (!authed(request, env)) return json({ error: 'App-Passwort fehlt oder ist falsch.' }, 401);
  let body = {};
  try { body = await request.json(); } catch (_) {}

  if (path === '/subscribe') {
    const sub = body.subscription;
    if (!sub || !/^https:\/\//.test(String(sub.endpoint || ''))) return json({ error: 'Ungültige Anmeldung' }, 400);
    const subs = (await kvGet(kv, 'subs', [])).filter((s) => s.endpoint !== sub.endpoint);
    subs.unshift({ endpoint: sub.endpoint, at: new Date().toISOString() });
    await kv.put('subs', JSON.stringify(subs.slice(0, MAX_DEVICES)));
    const tl = cleanTickers(body.tickers);
    if (tl && tl.length) await kv.put('tickers', JSON.stringify({ ts: Date.now(), list: tl }));
    if (body.cfg) await saveCfg(kv, body.cfg);
    return json({ ok: true, devices: Math.min(subs.length, MAX_DEVICES) });
  }
  if (path === '/unsubscribe') {
    const subs = (await kvGet(kv, 'subs', [])).filter((s) => s.endpoint !== body.endpoint);
    await kv.put('subs', JSON.stringify(subs));
    return json({ ok: true, devices: subs.length });
  }
  if (path === '/tickers') {
    const tl = cleanTickers(body.tickers);
    if (!tl || !tl.length) return json({ error: 'Keine Ticker' }, 400);
    await kv.put('tickers', JSON.stringify({ ts: Date.now(), list: tl }));
    return json({ ok: true, count: tl.length });
  }
  if (path === '/cfg') return json({ ok: true, cfg: await saveCfg(kv, body) });
  if (path === '/watch') {
    // Watchlist der App (für Kerzenmuster-Push)
    const list = (Array.isArray(body.list) ? body.list : []).map((t) => String(t || '').toUpperCase()).filter((t) => /^[A-Z0-9.\-^=]{1,15}$/.test(t)).slice(0, 60);
    await kv.put('watch', JSON.stringify({ list, ts: Date.now() }));
    return json({ ok: true, watch: list.length });
  }
  if (path === '/alerts') {
    // Kursalarme der App: [{id, t, target (EUR), dir: above|below}] – ausgelöste merkt sich der Worker
    const list = (Array.isArray(body.list) ? body.list : []).filter((a) => a && a.id && /^[A-Z0-9.\-^=]{1,15}$/.test(String(a.t || '').toUpperCase()) && Number(a.target) > 0).slice(0, 100)
      .map((a) => ({ id: String(a.id).slice(0, 40), t: String(a.t).toUpperCase(), target: Number(a.target), dir: a.dir === 'below' ? 'below' : 'above' }));
    const cur = await kvGet(kv, 'alerts', { list: [], fired: {} });
    const fired = {};
    list.forEach((a) => { if (cur.fired && cur.fired[a.id]) fired[a.id] = cur.fired[a.id]; });
    await kv.put('alerts', JSON.stringify({ list, fired, ts: Date.now() }));
    return json({ ok: true, alerts: list.length });
  }
  if (path === '/positions') {
    // Gekaufte Aktien von heute (für Stop-Alarm und Schluss-Erinnerung): [{t, entry, stop, sold}]
    const mk = markets(new Date());
    const list = (Array.isArray(body.list) ? body.list : []).filter((p) => p && /^[A-Z0-9.\-^=]{1,15}$/.test(String(p.t || '').toUpperCase())).slice(0, 50)
      .map((p) => ({ t: String(p.t).toUpperCase(), entry: Number(p.entry) || null, stop: Number(p.stop) || null, sold: !!p.sold, at: p.at || null }));
    const cur = await kvGet(kv, 'pos:' + mk.day, { list: [] });
    list.forEach((p) => { const o = (cur.list || []).find((x) => x.t === p.t); if (o && o.stopHit && o.stop === p.stop) { p.stopHit = o.stopHit; p.hitPx = o.hitPx; } });
    await kv.put('pos:' + mk.day, JSON.stringify({ list }), { expirationTtl: 3 * 86400 });
    return json({ ok: true, count: list.length });
  }
  if (path === '/test') {
    await kv.put('msg', JSON.stringify({ title: '📈 Test: 5-Minuten-Alarme sind aktiv', body: 'So kommt eine Meldung, wenn eine Aktie gerade steigt oder fällt.', url: './#/rising', tag: 'alarm-test' }), { expirationTtl: 3600 });
    return json({ ok: true, sent: await pushAll(kv) });
  }
  if (path === '/run') return json(await run(env, true));
  return json({ error: 'Unbekannt' }, 404);
}
