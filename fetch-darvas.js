/**
 * Darvas Box Scanner — NIFTY universe daily data fetch + screening.
 * Usage: node fetch-darvas.js [--limit=50] [--index=500]
 * Output: darvas.json
 */
const fs = require('fs');
const { detectBoxes, atrSeries } = require('./lib/box-detector');
const atrSeriesFromCandles = candles => atrSeries(candles, 14);

const args = process.argv.slice(2);
const LIMIT = parseInt((args.find(a => a.startsWith('--limit=')) || '').split('=')[1] || '0', 10);
const INDEX = (args.find(a => a.startsWith('--index=')) || '').split('=')[1] || '500';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const YH = { 'User-Agent': UA, 'Accept': 'application/json,text/plain,*/*' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

let session;
async function yahooSession() {
  const r1 = await fetch('https://fc.yahoo.com', { headers: YH });
  const cookie = r1.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  const cr = (await (await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', { headers: { ...YH, Cookie: cookie } })).text()).trim();
  session = { cookie, crumb: cr };
}
async function getJson(url, tries = 3) {
  for (let t = 1; t <= tries; t++) {
    try {
      const r = await fetch(url, { headers: { ...YH, Cookie: session.cookie } });
      if (r.status === 200) return await r.json();
      if (r.status === 404) return null;
      if (r.status === 401) { await yahooSession(); continue; }
      if (r.status === 429 || r.status >= 500) { await sleep(600 * t); continue; }
      return null;
    } catch { await sleep(400 * t); }
  }
  return null;
}
function ema(vals, p) {
  if (vals.length < p) return null;
  const k = 2 / (p + 1);
  let e = vals.slice(0, p).reduce((a, b) => a + b, 0) / p;
  for (let i = p; i < vals.length; i++) e = vals[i] * k + e * (1 - k);
  return e;
}
function emaSeries(vals, p) {
  if (vals.length < p) return [];
  const k = 2 / (p + 1);
  const out = new Array(vals.length).fill(null);
  let e = vals.slice(0, p).reduce((a, b) => a + b, 0) / p;
  out[p - 1] = e;
  for (let i = p; i < vals.length; i++) {
    e = vals[i] * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}

(async () => {
  console.log('Fetching NIFTY ' + INDEX + ' constituents...');
  const parseCsv = txt => txt.trim().split(/\r?\n/).slice(1).map(line => {
    const m = line.match(/^(.*),([^,]*),([^,]*),([^,]*),([^,]*)$/);
    return m ? { name: m[1].trim(), sector: m[2].trim(), symbol: m[3].trim() } : null;
  }).filter(Boolean);

  let csv500;
  const localCsv = 'ind_nifty500list.csv';
  if (fs.existsSync(localCsv)) {
    csv500 = fs.readFileSync(localCsv, 'utf8');
    console.log('Using local constituents file: ' + localCsv);
  } else {
    csv500 = await (await fetch('https://archives.nseindia.com/content/indices/ind_nifty500list.csv', { headers: { 'User-Agent': UA } })).text();
  }
  const all500 = parseCsv(csv500);
  let list;

  if (INDEX === '200') {
    const csv200 = await (await fetch('https://archives.nseindia.com/content/indices/ind_nifty200list.csv', { headers: { 'User-Agent': UA } })).text();
    list = parseCsv(csv200);
  } else if (INDEX === '250') {
    // Legacy: official NIFTY 200 + next 50 by market cap
    const csv200 = await (await fetch('https://archives.nseindia.com/content/indices/ind_nifty200list.csv', { headers: { 'User-Agent': UA } })).text();
    const n200 = parseCsv(csv200);
    const in200 = new Set(n200.map(c => c.symbol));
    const others = all500.filter(c => !in200.has(c.symbol));
    await yahooSession();
    const caps = {};
    for (let i = 0; i < others.length; i += 40) {
      const batch = others.slice(i, i + 40);
      const syms = batch.map(c => encodeURIComponent(c.symbol) + '.NS').join(',');
      const j = await getJson('https://query1.finance.yahoo.com/v7/finance/quote?symbols=' + syms + '&crumb=' + encodeURIComponent(session.crumb));
      for (const q of (j?.quoteResponse?.result || [])) caps[decodeURIComponent(q.symbol.replace(/\.NS$/, ''))] = q.marketCap || 0;
      await sleep(150);
    }
    others.sort((a, b) => (caps[b.symbol] || 0) - (caps[a.symbol] || 0));
    list = [...n200, ...others.slice(0, 50)];
    console.log('Universe: official NIFTY 200 + top 50 by market cap = ' + list.length);
  } else {
    // Full NIFTY 500 (default) — every constituent from the official NSE list
    list = all500;
    console.log('Universe: full NIFTY 500 = ' + list.length + ' stocks');
  }
  if (LIMIT) list = list.slice(0, LIMIT);

  if (!session) await yahooSession();

  // Benchmark (NIFTY 500 index) for relative strength
  const idx = await getJson('https://query1.finance.yahoo.com/v8/finance/chart/%5ECRSLDX?range=1y&interval=1d');
  const idxClose = (idx?.chart?.result?.[0]?.indicators?.quote?.[0]?.close || []).filter(v => v != null);
  const idx3m = idxClose.length > 63 ? (idxClose.at(-1) / idxClose[idxClose.length - 64] - 1) * 100 : null;

  console.log('Scanning ' + list.length + ' stocks...');
  const results = [];
  let done = 0;
  for (const c of list) {
    const j = await getJson('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(c.symbol) + '.NS?range=1y&interval=1d&includePrePost=false');
    const res = j?.chart?.result?.[0];
    const ts = res?.timestamp || [];
    const q = res?.indicators?.quote?.[0] || {};
    const candles = [];
    for (let i = 0; i < ts.length; i++) {
      if (q.close?.[i] != null && q.high?.[i] != null && q.low?.[i] != null) {
        candles.push({
          date: new Date(ts[i] * 1000).toISOString().slice(0, 10),
          open: q.open?.[i] ?? null, high: q.high[i], low: q.low[i], close: q.close[i], volume: q.volume?.[i] || 0,
        });
      }
    }
    if (candles.length < 60) { done++; continue; }
    const closes = candles.map(x => x.close);
    const price = closes.at(-1);
    const e50 = ema(closes, 50), e200 = ema(closes, 200);
    // 50 DMA slope: current EMA50 vs EMA50 from 10 sessions ago
    const e50s = emaSeries(closes, 50);
    const e50Prev = e50s.length > 10 ? e50s[e50s.length - 11] : null;
    const dma50SlopePct = (e50 != null && e50Prev != null && e50Prev !== 0) ? (e50 / e50Prev - 1) * 100 : null;
    const dma50SlopeUp = dma50SlopePct != null ? dma50SlopePct > 0 : null;
    const ret3m = closes.length > 63 ? (price / closes[closes.length - 64] - 1) * 100 : null;
    const high52 = Math.max(...candles.slice(-252).map(x => x.high));
    // V1.1 detector: V1.0 defaults (fixed 0.4% buffer, 1.5x volume, 15% box width).
    // New metrics (ATR, breakout margin, projected R:R, box quality) are computed
    // and exposed for optional filtering/backtesting — not enforced by default.
    const det = detectBoxes(candles, {
      bufferPct: 0.4, volMult: 1.5, maxBoxHeightPct: 15,
      // Optional (off by default): slBufferMode:'atr', minBreakoutMarginPct:0.5,
      // minProjectedRR:1.5, minTradedValue:1e7, maxDeclinePct:12, trailingModel:'atr'
    });

    // Scope SL / EXIT to the CURRENT trade only. Taking the latest RAISE_SL across
    // the whole history reused a stale stop from an already-exited trade.
    const buyIdx = det.signals.findLastIndex(s => s.type === 'BUY');
    const lastBuy = buyIdx >= 0 ? det.signals[buyIdx] : null;
    const tradeSignals = buyIdx >= 0 ? det.signals.slice(buyIdx + 1) : [];
    const lastSL = tradeSignals.filter(s => s.type === 'RAISE_SL').at(-1) || null;
    const lastExit = tradeSignals.find(s => s.type === 'EXIT') || null;
    const activePosition = !!lastBuy && !lastExit;

    // Filters
    const above200 = e200 != null && price > e200;
    const dma50above200 = e50 != null && e200 != null && e50 > e200;
    const rs3m = ret3m != null && idx3m != null ? ret3m - idx3m : null;
    const nearHigh = high52 ? (price / high52 - 1) * 100 : null;

    // Use the detector's current state, not the last historical confirmed box.
    // Otherwise an invalidated or still-forming newer box can display stale levels.
    const boxStatus = det.activeBox?.status === 'CONFIRMED'
      ? 'CONFIRMED'
      : (det.activeBox?.status === 'FORMING' ? 'FORMING' : 'NONE');
    const box = boxStatus === 'CONFIRMED' ? det.activeBox : null;
    const formingBox = boxStatus === 'FORMING' ? det.activeBox : null;

    // ---- Recommended-buy evaluation (hard filters + score) ----
    const isActive = activePosition;
    const currentSL = activePosition
      ? (lastSL ? lastSL.newSL : lastBuy.initialSL)
      : null;
    // Measured move of the CURRENT confirmed box. For an open trade this must
    // ratchet up with each new higher box (and with the trailing stop) — using
    // the entry box's target leaves a stale number below the current stop.
    const target = box ? box.top + (box.height || 0) : null;
    const entryTarget = lastBuy?.target ?? null; // informational: target projected at BUY
    const riskPct = (currentSL != null && price) ? (price - currentSL) / price * 100 : null;
    const upside = (target != null && price) ? (target / price - 1) * 100 : null;
    const buyAgeDays = lastBuy ? Math.floor((Date.now() - new Date(lastBuy.date).getTime()) / 86400000) : null;
    const volRatio = lastBuy?.volumeRatio ?? null;
    const closeAboveTop = (price != null && box?.top != null) ? price > box.top : null;
    // Hard filters
    const hard = {
      active: !!isActive,
      fresh: buyAgeDays != null && buyAgeDays <= 14,
      riskOk: riskPct != null && riskPct <= 12,
      rewardOk: upside != null && riskPct != null && upside >= riskPct * 1.5,
      volumeOk: volRatio != null && volRatio >= 1.5,
      slopeOk: dma50SlopeUp === true,
      above200: !!above200,
      rsOk: rs3m != null && rs3m > 0,
    };
    const passHard = Object.values(hard).every(Boolean);
    // ---- Proposed Buy Score (100 pts) ----
    const cap = (v, max) => Math.max(0, Math.min(max, v));
    const rr = (riskPct && riskPct > 0 && upside != null) ? upside / riskPct : null;
    let scoreParts = null, buyScore = null;
    if (passHard) {
      scoreParts = {
        relativeStrength: cap((rs3m || 0) * 2.5, 25),                        // vs NIFTY, 10% RS = full 25
        highProximity: cap(15 + (nearHigh ?? -15) * 1.5, 15),                // at 52W high = 15, -10% = 0
        volumeStrength: cap(5 + ((volRatio ?? 1.5) - 1.5) * 5, 15),          // 1.5x=5, 3.5x=15
        trendAlignment: (above200 ? 5 : 0) + (dma50above200 ? 5 : 0) + (dma50SlopeUp ? 5 : 0),
        projectedRR: cap((rr || 0) * 5, 15),                                 // RR 3 = full 15
        freshness: cap(10 - (buyAgeDays ?? 14) * (10 / 14), 10),              // 0d=10, 14d=0
        riskEfficiency: cap(5 - (riskPct ?? 12) * (5 / 12), 5),               // 0% risk=5, 12%=0
      };
      buyScore = Math.round(Object.values(scoreParts).reduce((a, b) => a + b, 0));
    }

    results.push({
      symbol: c.symbol, name: c.name.replace(/\s+Ltd\.?$/, '').trim(), sector: c.sector,
      price, e50, e200, ret3m, rs3m, nearHigh,
      above200, dma50above200, dma50SlopePct, dma50SlopeUp,
      boxCount: det.boxes.length,
      activeBox: box,
      formingBox,
      boxStatus,
      lastBuy, lastSL, lastExit,
      activePosition,
      currentSL,
      target,
      riskPct, upside, buyAgeDays, volRatio,
      closeAboveTop, closeAbove: closeAboveTop,
      hard, passHard, buyScore, scoreParts,
      // v1.1 review metrics (informational / optional filters)
      atr14: (() => { const a = atrSeriesFromCandles(candles); return a.length ? a[a.length - 1] : null; })(),
      boxQuality: box ? {
        widthPct: box.widthPct ?? null,
        boxAtrRatio: box.boxAtrRatio ?? null,
        declinePct: box.declinePct ?? null,
        volContracting: box.volContracting ?? null,
      } : null,
      entryMetrics: lastBuy ? {
        breakoutMarginPct: lastBuy.breakoutMarginPct ?? null,
        projectedRR: lastBuy.projectedRR ?? null,
        target: lastBuy.target ?? null,
        bufferMode: lastBuy.bufferMode ?? null,
        volumeRatio: lastBuy.volumeRatio ?? null,
      } : null,
      missedBreakouts: det.signals.filter(s => s.type === 'MISSED_BREAKOUT').length,
      detectorConfig: det.metrics?.config || null,
      signals: det.signals.slice(-12),
    });
    done++;
    if (done % 25 === 0) console.log(' ', done, '/', list.length);
    await sleep(50);
  }

  // Universe already reduced to the correct 250 (by market cap) at the top of the script.
  const outList = results;

  const out = {
    title: 'Darvas Box Scanner',
    index: INDEX,
    generatedAt: new Date().toISOString(),
    benchmark3m: idx3m,
    params: { confirmBars: 3, volumeMult: 1.5, bufferPct: 0.4, maxBoxHeightPct: 15 },
    stocks: outList,
  };
  fs.writeFileSync('darvas.json', JSON.stringify(out));
  const breakouts = outList.filter(s => s.activePosition).length;
  console.log('Wrote darvas.json:', outList.length, 'stocks |', breakouts, 'with active breakout signals');
})().catch(e => { console.error('FATAL', e); process.exit(1); });
