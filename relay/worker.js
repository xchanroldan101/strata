// Strata price relay for Cloudflare Workers (free plan).
// GET /?s=AAPL,GC=F,TEL.PS  ->  {"ok":true,"quotes":{"AAPL":{"price":340.28,"currency":"USD","t":"...","src":"Yahoo"}},"missing":["..."]}
// GET /search?q=apple&c=stock  ->  {"ok":true,"results":[{"s":"AAPL","n":"Apple Inc. · NASDAQ"}]}   (c is stock or fund)
// Philippine stocks (TEL.PS, SM.PS ...) are read from the Philippine Stock Exchange's own site (edge.pse.com.ph).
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
      const prev = Number(m.chartPreviousClose ?? m.previousClose);
      const chg = prev > 0 && isFinite(prev) ? Math.round(((price - prev) / prev) * 10000) / 100 : null;
      if (cur === 'GBp' || cur === 'GBX') { price /= 100; cur = 'GBP'; }
      const t = Number(m.regularMarketTime);
      return { price, currency: cur.toUpperCase(), t: t > 0 ? new Date(t * 1000).toISOString() : null, src: 'Yahoo', chg };
    } catch (e) { /* try the next host */ }
  }
  return null;
}

const SYM = /^[A-Z0-9][A-Z0-9.-]{0,13}$/;
const PSE = 'https://edge.pse.com.ph';
const PSECACHE = { cacheTtl: 45, cacheEverything: true, cacheTtlByStatus: { '200-299': 45, '400-599': 0 } };

// companies on the Philippine Stock Exchange matching a name or ticker: [{id, sym, name}]
async function pseFind(term) {
  try {
    const r = await fetch(`${PSE}/autoComplete/searchCompanyNameSymbol.ax?term=${encodeURIComponent(term)}`, {
      headers: { 'user-agent': UA, accept: 'application/json, text/javascript, */*' },
      cf: { cacheTtl: 3600, cacheEverything: true, cacheTtlByStatus: { '200-299': 3600, '400-599': 0 } },
    });
    if (!r.ok) return [];
    let j = JSON.parse(await r.text());
    if (!Array.isArray(j)) j = Array.isArray(j?.data) ? j.data : [];
    const out = [];
    for (const o of j) {
      if (!o || typeof o !== 'object') continue;
      const ent = Object.entries(o);
      const id = ent.find(([k, v]) => /id$/i.test(k) && /^\d{1,6}$/.test(String(v)));
      const sym = ent.find(([k, v]) => /symbol|code|ticker/i.test(k) && /^[A-Za-z0-9]{1,8}$/.test(String(v)));
      const nm = ent.find(([k, v]) => /nm$|name|label/i.test(k) && typeof v === 'string' && v.length > 2);
      if (id && sym) out.push({ id: String(id[1]), sym: String(sym[1]).toUpperCase(), name: nm ? String(nm[1]).trim() : '' });
    }
    return out;
  } catch (e) { return []; }
}

// last traded price from the company page, in pesos
async function pse(sym) {
  const t = sym.replace(/\.PS$/, '');
  if (!/^[A-Z0-9]{1,8}$/.test(t)) return null;
  const hit = (await pseFind(t)).find((c) => c.sym === t);
  if (!hit) return null;
  try {
    const r = await fetch(`${PSE}/companyPage/stockData.do?cmpy_id=${hit.id}`, { headers: { 'user-agent': UA, accept: 'text/html' }, cf: PSECACHE });
    if (!r.ok) return null;
    const text = (await r.text()).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/\s+/g, ' ');
    const m = /Last Traded Price\s*([\d,]+(?:\.\d+)?)/i.exec(text);
    const price = m ? Number(m[1].replace(/,/g, '')) : NaN;
    if (!(price > 0) || !isFinite(price)) return null;
    const d = /([A-Z][a-z]{2}) (\d{1,2}), (\d{4}),? (\d{1,2}):(\d{2}) ([AP]M)/.exec(text);
    let iso = null;
    if (d) {
      const mon = 'JanFebMarAprMayJunJulAugSepOctNovDec'.indexOf(d[1]) / 3;
      let hr = Number(d[4]) % 12; if (d[6] === 'PM') hr += 12;
      const ms = Date.UTC(Number(d[3]), mon, Number(d[2]), hr - 8, Number(d[5])); // Manila time is UTC+8
      if (mon >= 0 && isFinite(ms)) iso = new Date(ms).toISOString();
    }
    return { price, currency: 'PHP', t: iso, src: 'PSE' };
  } catch (e) { return null; }
}
async function search(q, c) {
  const want = c === 'fund' ? ['ETF', 'MUTUALFUND'] : ['EQUITY'];
  const local = c === 'fund' ? [] : (await pseFind(q)).slice(0, 4).map((x) => ({ s: x.sym + '.PS', n: ((x.name || x.sym) + ' · PSE').slice(0, 60) }));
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
      return local.concat(results.filter((y) => !local.some((z) => z.s === y.s))).slice(0, 10);
    } catch (e) { /* try the next host */ }
  }
  return local.length ? local : null;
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

    const found = await Promise.all(list.map(async (s) => (/\.PS$/.test(s) && (await pse(s))) || (await yahoo(s)) || (await stooq(s))));
    const quotes = {}, missing = [];
    list.forEach((s, i) => { if (found[i]) quotes[s] = found[i]; else missing.push(s); });
    return out({ ok: true, at: new Date().toISOString(), quotes, missing });
  },
};
