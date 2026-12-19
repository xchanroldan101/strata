// Strata price relay for Cloudflare Workers (free plan).
// GET /?s=AAPL,GC=F,TEL.PS  ->  {"ok":true,"quotes":{"AAPL":{"price":340.28,"currency":"USD","t":"...","src":"Yahoo"}},"missing":["..."]}
// GET /search?q=apple&c=stock  ->  {"ok":true,"results":[{"s":"AAPL","n":"Apple Inc. · NASDAQ"}]}   (c is stock or fund)
// It only reads public prices and searches public tickers. It never sees amounts, names or portfolios.

const ALLOWED = ['https://xchanroldan101.github.io', 'null']; // the Strata app, and Strata saved as a file
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const CODE = /^[A-Z0-9^][A-Z0-9.=^-]{0,14}$/;
const STOOQ = { 'GC=F': 'xauusd', 'SI=F': 'xagusd', 'CL=F': 'cl.f', 'NG=F': 'ng.f' };
const CACHE = { cacheTtl: 45, cacheEverything: true, cacheTtlByStatus: { '200-299': 45, '400-599': 0 } };

async function yahoo(sym) {
  const path = encodeURIComponent(sym).replace(/%3D/g, '=');
  for (const host of ['query1', 'query2']) {
    try {
      const r = await fetch(`https://${host}.finance.yahoo.com/v8/finance/chart/${path}?range=1d&interval=1d`, {
        headers: { 'user-agent': UA, accept: 'application/json' }, cf: CACHE,
      });
      if (!r.ok) continue;
      const m = ((await r.json()).chart?.result || [])[0]?.meta;
      let price = Number(m?.regularMarketPrice), cur = String(m?.currency || '');
      if (!(price > 0) || !isFinite(price) || !cur) continue;
      if (cur === 'GBp' || cur === 'GBX') { price /= 100; cur = 'GBP'; }
      const t = Number(m.regularMarketTime);
      return { price, currency: cur.toUpperCase(), t: t > 0 ? new Date(t * 1000).toISOString() : null, src: 'Yahoo' };
    } catch (e) { /* try the next host */ }
  }
  return null;
}

const SYM = /^[A-Z0-9][A-Z0-9.-]{0,13}$/;
async function search(q, c) {
  const want = c === 'fund' ? ['ETF', 'MUTUALFUND'] : ['EQUITY'];
  for (const host of ['query2', 'query1']) {
    try {
      const r = await fetch(`https://${host}.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=12&newsCount=0&listsCount=0&enableFuzzyQuery=false`, {
        headers: { 'user-agent': UA, accept: 'application/json' }, cf: { cacheTtl: 300, cacheEverything: true, cacheTtlByStatus: { '200-299': 300, '400-599': 0 } },
      });
      if (!r.ok) continue;
      const quotes = (await r.json()).quotes;
      if (!Array.isArray(quotes)) continue;
      const results = [];
      for (const x of quotes) {
        const s = String(x?.symbol || '').toUpperCase();
        if (!want.includes(x?.quoteType) || !SYM.test(s) || results.some((y) => y.s === s)) continue;
        const name = String(x.longname || x.shortname || '').trim();
        results.push({ s, n: (name + (x.exchDisp ? ' · ' + x.exchDisp : '')).slice(0, 60) });
        if (results.length >= 8) break;
      }
      return results;
    } catch (e) { /* try the next host */ }
  }
  return null;
}

async function stooq(sym) {
  const code = STOOQ[sym] || (/^[A-Z]{1,5}$/.test(sym) ? sym.toLowerCase() + '.us' : null);
  if (!code) return null;
  try {
    const r = await fetch(`https://stooq.com/q/l/?s=${code}&f=sd2t2c&h&e=csv`, { headers: { 'user-agent': UA }, cf: CACHE });
    if (!r.ok) return null;
    const row = (await r.text()).trim().split(/\r?\n/)[1]?.split(',');
    const price = Number(row?.[3]);
    return price > 0 && isFinite(price) ? { price, currency: 'USD', t: null, src: 'Stooq' } : null;
  } catch (e) { return null; }
}

export default {
  async fetch(req) {
    const origin = req.headers.get('Origin');
    const h = {
      'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=30',
      'access-control-allow-origin': ALLOWED[0], vary: 'Origin',
    };
    const out = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: h });
    if (origin) {
      if (!ALLOWED.includes(origin)) return out({ ok: false, error: 'origin not allowed' }, 403);
      h['access-control-allow-origin'] = origin;
    }
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { ...h, 'access-control-allow-methods': 'GET', 'access-control-max-age': '86400' } });
    }
    if (req.method !== 'GET') return out({ ok: false, error: 'GET only' }, 405);

    const u = new URL(req.url);
    if (u.pathname.replace(/\/+/g, '/').replace(/\/$/, '') === '/search') {
      const q = (u.searchParams.get('q') || '').replace(/[^A-Za-z0-9 .&'-]/g, '').trim().slice(0, 30);
      if (q.length < 2) return out({ ok: false, error: 'query too short' }, 400);
      const results = await search(q, u.searchParams.get('c') === 'fund' ? 'fund' : 'stock');
      return results ? out({ ok: true, results }) : out({ ok: false, error: 'search unavailable' }, 502);
    }
    const raw = u.searchParams.get('s');
    if (!raw) return out({ ok: true, service: 'strata-price-relay', try: '/?s=AAPL,GC=F' });
    const list = [...new Set(raw.split(',').map((s) => s.trim().toUpperCase()))].filter((s) => CODE.test(s)).slice(0, 20);
    if (!list.length) return out({ ok: false, error: 'no valid symbols' }, 400);

    const found = await Promise.all(list.map(async (s) => (await yahoo(s)) || (await stooq(s))));
    const quotes = {}, missing = [];
    list.forEach((s, i) => { if (found[i]) quotes[s] = found[i]; else missing.push(s); });
    return out({ ok: true, at: new Date().toISOString(), quotes, missing });
  },
};
