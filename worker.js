// FenBuff Daten-Worker (Cloudflare Workers)
// Holt Kurse, Technik, Fundamentaldaten und News von Yahoo Finance und gibt sie
// kompakt an die App weiter. Speichert nichts, braucht keinen API-Key.
//
// Endpoint:  GET /stock?symbol=AAPL          → Kurs + Technik + Fundamentals + News
//            GET /stock?symbol=EURUSD=X&lite=1 → nur Kurs + Technik (für FX / Portfolio)

const ALLOWED_ORIGINS = [
  'https://benedikt444.github.io',
  'http://localhost:8765',
];
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const SYMBOL_RE = /^[A-Za-z0-9.\-=^]{1,20}$/;

let crumbCache = null; // { crumb, cookie, t } – bleibt pro Worker-Instanz erhalten

export default {
  async fetch(request) {
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Vary': 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    // Nur die eigene App darf den Worker nutzen (Browser senden immer Origin bei fetch)
    if (origin && !ALLOWED_ORIGINS.includes(origin)) return json({ error: 'Origin nicht erlaubt' }, 403, cors);

    const url = new URL(request.url);
    if (url.pathname === '/' || url.pathname === '/health') return json({ ok: true, service: 'fenbuff' }, 200, cors);
    if (url.pathname !== '/stock') return json({ error: 'Not found' }, 404, cors);

    const symbol = (url.searchParams.get('symbol') || '').trim();
    if (!SYMBOL_RE.test(symbol)) return json({ error: 'Ungültiger Ticker' }, 400, cors);
    const lite = url.searchParams.get('lite') === '1';

    try {
      const [chart, fundamentals, news] = await Promise.all([
        getChart(symbol),
        lite ? null : getFundamentals(symbol).catch(e => ({ _error: e.message })),
        lite ? [] : getNews(symbol).catch(() => []),
      ]);
      const fundErr = fundamentals && fundamentals._error;
      return json({
        symbol,
        quote: chart,
        fundamentals: fundErr ? null : fundamentals,
        fundamentalsError: fundErr || undefined,
        news,
      }, 200, { ...cors, 'Cache-Control': 'public, max-age=60' });
    } catch (e) {
      return json({ error: e.message }, e.status || 502, cors);
    }
  },
};

function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });
}

async function yahoo(url, headers = {}) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json', ...headers } });
  if (r.status === 404) { const e = new Error('Ticker bei Yahoo nicht gefunden'); e.status = 404; throw e; }
  if (r.status === 429) { const e = new Error('Yahoo drosselt gerade (429), später erneut'); e.status = 429; throw e; }
  if (!r.ok) { const e = new Error(`Yahoo Fehler ${r.status}`); e.status = 502; throw e; }
  return r.json();
}

// ── Kursverlauf → Kurs, MA50, MA200, RSI(14), 52W-Hoch/Tief ────────────────
async function getChart(symbol) {
  const d = await yahoo(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1y&interval=1d&includePrePost=false`);
  const res = d?.chart?.result?.[0];
  if (!res) { const e = new Error(d?.chart?.error?.description || 'Ticker bei Yahoo nicht gefunden'); e.status = 404; throw e; }
  const meta = res.meta || {};
  const closes = (res.indicators?.quote?.[0]?.close || []).filter(v => v != null && isFinite(v));
  const highs  = (res.indicators?.quote?.[0]?.high  || []).filter(v => v != null && isFinite(v));
  const lows   = (res.indicators?.quote?.[0]?.low   || []).filter(v => v != null && isFinite(v));
  const price = meta.regularMarketPrice ?? closes.at(-1) ?? null;
  // Vortag: bei range=1y ist chartPreviousClose der Kurs vor einem Jahr → vorletzten Schlusskurs nehmen
  const prev = closes.length >= 2 ? closes.at(-2) : (meta.previousClose ?? null);
  const sma = n => closes.length >= n ? closes.slice(-n).reduce((a, b) => a + b, 0) / n : null;
  return {
    symbol: meta.symbol || symbol,
    name: meta.longName || meta.shortName || null,
    currency: meta.currency || null,
    exchange: meta.fullExchangeName || meta.exchangeName || null,
    price,
    changesPercentage: (price != null && prev) ? (price - prev) / prev * 100 : null,
    priceAvg50: sma(50),
    priceAvg200: sma(200),
    yearHigh: meta.fiftyTwoWeekHigh ?? (highs.length ? Math.max(...highs) : null),
    yearLow:  meta.fiftyTwoWeekLow  ?? (lows.length  ? Math.min(...lows)  : null),
    rsi: rsi14(closes),
    marketTime: meta.regularMarketTime ?? null,
  };
}

// RSI nach Wilder (14 Perioden)
function rsi14(c, n = 14) {
  if (c.length <= n) return null;
  let g = 0, l = 0;
  for (let i = 1; i <= n; i++) { const d = c[i] - c[i - 1]; if (d > 0) g += d; else l -= d; }
  g /= n; l /= n;
  for (let i = n + 1; i < c.length; i++) {
    const d = c[i] - c[i - 1];
    g = (g * (n - 1) + Math.max(d, 0)) / n;
    l = (l * (n - 1) + Math.max(-d, 0)) / n;
  }
  if (l === 0) return 100;
  return 100 - 100 / (1 + g / l);
}

// ── Fundamentaldaten (quoteSummary braucht Cookie + Crumb) ─────────────────
async function getCrumb(force = false) {
  if (!force && crumbCache && Date.now() - crumbCache.t < 6 * 3600 * 1000) return crumbCache;
  const r = await fetch('https://fc.yahoo.com/', { headers: { 'User-Agent': UA }, redirect: 'manual' });
  const setCookie = r.headers.get('set-cookie') || '';
  const cookie = setCookie.split(/,(?=\s*[A-Za-z0-9_]+=)/).map(c => c.split(';')[0].trim()).filter(Boolean).join('; ');
  const cr = await fetch('https://query2.finance.yahoo.com/v1/test/getcrumb', { headers: { 'User-Agent': UA, 'Cookie': cookie } });
  const crumb = (await cr.text()).trim();
  if (!cr.ok || !crumb || crumb.length > 40 || crumb.includes('<')) throw new Error('Yahoo-Crumb nicht erhalten');
  crumbCache = { crumb, cookie, t: Date.now() };
  return crumbCache;
}

async function getFundamentals(symbol, retry = true) {
  const { crumb, cookie } = await getCrumb(!retry);
  const modules = 'financialData,defaultKeyStatistics,summaryDetail';
  let d;
  try {
    d = await yahoo(`https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=${modules}&crumb=${encodeURIComponent(crumb)}`, { 'Cookie': cookie });
  } catch (e) {
    if (retry && e.status !== 404) return getFundamentals(symbol, false); // Crumb abgelaufen → neu holen
    throw e;
  }
  const r = d?.quoteSummary?.result?.[0];
  if (!r) return null;
  const fd = r.financialData || {}, ks = r.defaultKeyStatistics || {}, sd = r.summaryDetail || {};
  const v = x => (x && typeof x === 'object') ? (x.raw ?? null) : (x ?? null);
  const de = v(fd.debtToEquity);
  return {
    returnOnEquity:    v(fd.returnOnEquity),
    grossProfitMargin: v(fd.grossMargins),
    revenueGrowth:     v(fd.revenueGrowth),           // Quartal ggü. Vorjahr
    debtEquityRatio:   de != null ? de / 100 : null,  // Yahoo liefert Prozent (150 = 1,5)
    freeCashFlow:      v(fd.freeCashflow),
    priceEarningsRatio: v(sd.trailingPE) ?? v(ks.trailingPE) ?? null,
    forwardPE:         v(sd.forwardPE) ?? v(ks.forwardPE) ?? null,
  };
}

// ── News ───────────────────────────────────────────────────────────────────
async function getNews(symbol) {
  const d = await yahoo(`https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(symbol)}&quotesCount=0&newsCount=3`);
  return (d?.news || []).slice(0, 3).map(n => ({
    title: n.title || '',
    url: n.link || '',
    publisher: n.publisher || '',
    publishedDate: n.providerPublishTime ? new Date(n.providerPublishTime * 1000).toISOString() : '',
  }));
}
