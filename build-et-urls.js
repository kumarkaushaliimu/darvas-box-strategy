/**
 * Build Economic Times stock URL map: NSE symbol -> ET company page URL.
 * Strategy: scrape ET's stock-quotes listing pages (multiple pages), extract
 * (company name, companyid), then fuzzy-match against our NIFTY 500 names.
 * Output: et-urls.json  { "SBIN": "https://economictimes.indiatimes.com/state-bank-of-india/stocks/companyid-11984.cms", ... }
 */
const fs = require('fs');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const sleep = ms => new Promise(r => setTimeout(r, ms));

function slugify(name) {
  return name.toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
function decode(s) { return s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"'); }

(async () => {
  const csv = fs.existsSync('ind_nifty500list.csv')
    ? fs.readFileSync('ind_nifty500list.csv', 'utf8')
    : await (await fetch('https://archives.nseindia.com/content/indices/ind_nifty500list.csv', { headers: { 'User-Agent': UA } })).text();
  const stocks = csv.trim().split(/\r?\n/).slice(1).map(l => {
    const p = l.split(',');
    return { name: p[0].trim(), symbol: p[2].trim() };
  }).filter(s => s.symbol);
  console.log('NSE stocks:', stocks.length);

  // Crawl several ET pages that list many stocks with their companyid URLs
  const sources = [
    'https://economictimes.indiatimes.com/markets/stocks/stock-quotes',
    'https://economictimes.indiatimes.com/markets/indices/nifty-50',
    'https://economictimes.indiatimes.com/markets/indices/nifty-100',
    'https://economictimes.indiatimes.com/markets/indices/nifty-200',
    ...[1,2,3,4,5].map(p => `https://economictimes.indiatimes.com/marketstats/pageno-${p},pid-64,sortby-currentYearRank,sortorder-asc,year-2023.cms`),
  ];
  const entries = [];
  const seen = new Set();
  for (const url of sources) {
    let html;
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA } });
      if (r.status !== 200) continue;
      html = await r.text();
    } catch { continue; }
    const re = /https?:\/\/economictimes\.indiatimes\.com\/([\w-]+)\/stocks\/companyid-\d+\.cms/g;
    let m, added = 0;
    while ((m = re.exec(html))) {
      const full = m[0], slug = m[1];
      if (seen.has(full)) continue;
      seen.add(full);
      const name = slug.replace(/-ltd$|-limited$/i, '').replace(/-/g, ' ');
      entries.push({ name, url: full.replace('http://','https://') });
      added++;
    }
    console.log('  source', url.slice(45, 90), 'links', added, 'total', entries.length);
    await sleep(150);
  }

  // Build lookup by normalized slug
  const bySlug = {};
  for (const e of entries) {
    const s = slugify(e.name.replace(/\s+Ltd\.?$/i, '').replace(/\s+Ltd$/i, ''));
    if (s && !bySlug[s]) bySlug[s] = e.url;
  }

  const map = {};
  let matched = 0;
  for (const st of stocks) {
    const base = st.name.replace(/\s+Ltd\.?$/i, '').replace(/\s+Limited$/i, '');
    const s = slugify(base);
    if (bySlug[s]) { map[st.symbol] = bySlug[s]; matched++; }
    else {
      // fallback: try /topic/<symbol> (ET redirects many symbols to the right page)
      map[st.symbol] = 'https://economictimes.indiatimes.com/topic/' + encodeURIComponent(st.symbol);
    }
  }
  fs.writeFileSync('et-urls.json', JSON.stringify(map, null, 2));
  console.log('Wrote et-urls.json:', matched, 'direct matches,', stocks.length - matched, 'topic fallbacks, total', Object.keys(map).length);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
