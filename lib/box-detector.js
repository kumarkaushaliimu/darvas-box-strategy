/**
 * Darvas Box Detector v1.1 — chronological, no look-ahead.
 *
 * V1.0 behaviour is preserved as the default. All review-suggested improvements
 * are OPTIONAL, configurable filters/metrics so they can be backtested
 * independently (as the review recommends) rather than hard-coded.
 *
 * Improvements implemented (all opt-in via opts):
 *  - ATR(14) computed chronologically; ATR-based stop buffer option
 *  - Box-quality metrics: decline top->bottom, volatility contraction,
 *    box width % (top-bottom)/bottom, box/ATR ratio
 *  - Entry quality: breakout margin %, projected reward/risk, minimum traded value
 *  - Risk bands (maxRiskPct, default 12; test 8-10)
 *  - Edge-case state transitions: breakout before bottom confirmation,
 *    new high during bottom confirmation
 *  - Trailing models: 'pure' | 'atr' | 'ma' (default 'pure')
 *  - Trailing stop only raises when new box fully confirmed and bottom > current SL
 */

const CONFIRM_BARS = 3;

/** Chronological ATR(14) series (Wilder). out[i] = ATR at i, null before warmup. */
function atrSeries(candles, p = 14) {
  const n = candles.length;
  const out = new Array(n).fill(null);
  if (n <= p) return out;
  let atr = 0;
  for (let i = 1; i <= p; i++) {
    const c = candles[i], prev = candles[i - 1];
    atr += Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close));
  }
  atr /= p;
  out[p] = atr;
  for (let i = p + 1; i < n; i++) {
    const c = candles[i], prev = candles[i - 1];
    const tr = Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close));
    atr = (atr * (p - 1) + tr) / p;
    out[i] = atr;
  }
  return out;
}

/** SMA series (for optional MA-assisted exit). */
function smaSeries(vals, p) {
  const out = new Array(vals.length).fill(null);
  for (let i = p - 1; i < vals.length; i++) {
    let s = 0; for (let j = i - p + 1; j <= i; j++) s += vals[j];
    out[i] = s / p;
  }
  return out;
}

const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;

/**
 * Detect Darvas boxes and generate trade signals.
 * @param {Array<{date,high,low,close,volume}>} candles chronological daily OHLCV
 * @param {object} opts
 * @returns {{boxes, signals, activeBox, trailingSL, position, metrics}}
 */
function detectBoxes(candles, opts = {}) {
  const confirm = opts.confirmBars ?? CONFIRM_BARS;
  const volMult = opts.volMult ?? 1.5;
  const maxBoxHeightPct = opts.maxBoxHeightPct ?? 15;
  const maxRiskPct = opts.maxRiskPct ?? 12;
  const slBufferMode = opts.slBufferMode ?? 'fixed';       // 'fixed' | 'atr'
  const bufferPct = opts.bufferPct ?? 0.4;                  // fixed buffer %
  const atrBufferMult = opts.atrBufferMult ?? 0.2;          // ATR buffer multiple
  const minBreakoutMarginPct = opts.minBreakoutMarginPct ?? 0;   // test 0.5 / 1
  const minProjectedRR = opts.minProjectedRR ?? 0;          // test 1 / 1.5 / 2
  const minTradedValue = opts.minTradedValue ?? 0;          // e.g. 1e7 (₹1 Cr)
  const maxDeclinePct = opts.maxDeclinePct ?? null;         // box-quality: rejection filter
  const requireVolContraction = opts.requireVolContraction ?? false;
  const trailingModel = opts.trailingModel ?? 'pure';       // 'pure' | 'atr' | 'ma'
  const maPeriod = opts.maPeriod ?? 50;
  const atrTrailMult = opts.atrTrailMult ?? 2;
  // Bug fix (default ON): a close back below the breakout box top invalidates the
  // trade even when the box-bottom stop has not been hit. Set false only when
  // reproducing the old V1.0 behaviour in a backtest.
  const exitOnFailedBreakout = opts.exitOnFailedBreakout ?? true;

  const n = candles.length;
  const ATR = atrSeries(candles, 14);
  const MA = smaSeries(candles.map(c => c.close), maPeriod);

  const boxes = [];
  const signals = [];
  const metrics = { config: { confirm, volMult, maxBoxHeightPct, maxRiskPct, slBufferMode, bufferPct, atrBufferMult, minBreakoutMarginPct, minProjectedRR, minTradedValue, maxDeclinePct, requireVolContraction, trailingModel, exitOnFailedBreakout } };
  let activeBox = null;
  let pendingTop = null;
  let pendingBottom = null;
  let trailingSL = null;
  let position = null;

  const bufferFor = (bottom, i) => slBufferMode === 'atr' && ATR[i] != null
    ? bottom - atrBufferMult * ATR[i]
    : bottom * (1 - bufferPct / 100);

  for (let i = 0; i < n; i++) {
    const c = candles[i];

    // ---- TOP: new high starts a candidate box ----
    // Edge case: a new high during bottom confirmation resets the box (restart from new high).
    const refTop = pendingTop?.value ?? activeBox?.top ?? -Infinity;
    if (c.high > refTop) {
      pendingTop = { value: c.high, idx: i };
      pendingBottom = null;
      // Only discard an unconfirmed forming box; keep confirmed boxes for entry/trailing.
      if (activeBox && activeBox.status !== 'CONFIRMED') activeBox = null;
    }

    // Edge case: breakout BEFORE bottom confirmation.
    // Rule: candidate box is invalidated and the breakout is treated as missed (no BUY).
    if (pendingTop && activeBox && activeBox.status === 'FORMING' &&
        c.close > activeBox.top && pendingTop == null) {
      signals.push({ type: 'MISSED_BREAKOUT', date: c.date, price: c.close,
        reason: 'Close above candidate top before bottom confirmation' });
      activeBox = null;
      pendingBottom = null;
      // restart candidate top from this high
      pendingTop = { value: c.high, idx: i };
    }

    // Confirm pending top after `confirm` completed candles with no higher high
    if (pendingTop && i >= pendingTop.idx + confirm) {
      let violated = false;
      for (let j = pendingTop.idx + 1; j <= i; j++) {
        if (candles[j].high > pendingTop.value) { violated = true; break; }
      }
      if (!violated) {
        activeBox = {
          top: pendingTop.value,
          topDate: candles[pendingTop.idx].date,
          topIdx: pendingTop.idx,
          topAtr: ATR[pendingTop.idx] ?? null,
          bottom: null, bottomDate: null, status: 'FORMING',
        };
        pendingTop = null;
      } else {
        pendingTop = null;
      }
    }

    // ---- BOTTOM detection ----
    if (activeBox && activeBox.bottom == null) {
      let candLow = Infinity, candIdx = -1;
      for (let j = activeBox.topIdx; j <= i; j++) {
        if (candles[j].low < candLow) { candLow = candles[j].low; candIdx = j; }
      }
      if (candLow < Infinity) {
        if (!pendingBottom || candLow < pendingBottom.value) pendingBottom = { value: candLow, idx: candIdx };
        if (i >= pendingBottom.idx + confirm) {
          let violated = false;
          for (let j = pendingBottom.idx + 1; j <= i; j++) {
            if (candles[j].low <= pendingBottom.value) { violated = true; break; }
          }
          if (!violated) {
            const height = activeBox.top - pendingBottom.value;
            const heightPct = height / activeBox.top * 100;
            const widthPct = height / pendingBottom.value * 100; // review: (top-bottom)/bottom
            const atrAtBottom = ATR[i] ?? null;
            const boxAtrRatio = (atrAtBottom && atrAtBottom > 0) ? height / atrAtBottom : null;
            const declinePct = (activeBox.top - pendingBottom.value) / activeBox.top * 100;
            const volContracting = (activeBox.topAtr != null && atrAtBottom != null)
              ? atrAtBottom < activeBox.topAtr : null;

            const qualityOk =
              heightPct <= maxBoxHeightPct &&
              (maxDeclinePct == null || declinePct <= maxDeclinePct) &&
              (!requireVolContraction || volContracting === true);

            if (qualityOk) {
              activeBox.bottom = pendingBottom.value;
              activeBox.bottomDate = candles[pendingBottom.idx].date;
              activeBox.height = height;
              activeBox.heightPct = heightPct;
              activeBox.widthPct = widthPct;
              activeBox.boxAtrRatio = boxAtrRatio;
              activeBox.declinePct = declinePct;
              activeBox.volContracting = volContracting;
              activeBox.atrAtBottom = atrAtBottom;
              activeBox.status = 'CONFIRMED';
              activeBox.confirmDate = c.date;
              boxes.push({ ...activeBox });
            } else {
              activeBox = null; // too wide / poor quality — wait for a new candidate high
            }
            pendingBottom = null;
          } else {
            pendingBottom = null;
          }
        }
      }
    }

    // ---- ENTRY signal ----
    if (activeBox && activeBox.status === 'CONFIRMED' && !position) {
      const avgVol = avg(candles.slice(Math.max(0, i - 20), i).map(x => x.volume)); // previous 20, excludes today
      const volRatio = avgVol > 0 ? c.volume / avgVol : null;
      const volOk = volRatio != null && volRatio >= volMult;
      const marginPct = (c.close - activeBox.top) / activeBox.top * 100;
      const marginOk = marginPct >= minBreakoutMarginPct;
      const tradedValue = c.close * c.volume;
      const liqOk = minTradedValue <= 0 || tradedValue >= minTradedValue;
      const closeAbove = c.close > activeBox.top;

      if (closeAbove && volOk && marginOk && liqOk) {
        const initialSL = bufferFor(activeBox.bottom, i);
        const riskPct = (c.close - initialSL) / c.close * 100;
        const target = activeBox.top + activeBox.height;
        const projectedRR = (c.close - initialSL) > 0 ? (target - c.close) / (c.close - initialSL) : null;
        const rrOk = minProjectedRR <= 0 || (projectedRR != null && projectedRR >= minProjectedRR);

        if (riskPct <= maxRiskPct && rrOk) {
          position = { entry: c.close, date: c.date, initialSL, box: { ...activeBox } };
          trailingSL = initialSL;
          signals.push({
            type: 'BUY', date: c.date, price: c.close,
            boxTop: activeBox.top, boxBottom: activeBox.bottom,
            volumeRatio: volRatio, breakoutMarginPct: marginPct,
            initialSL, riskPct, target, projectedRR,
            atr: ATR[i] ?? null, bufferMode: slBufferMode,
          });
        } else {
          metrics.rejectedEntries = (metrics.rejectedEntries || 0) + 1;
        }
      }
    }

    // ---- TRAILING stop ----
    if (position && activeBox && activeBox.status === 'CONFIRMED') {
      // Only a HIGHER confirmed box whose bottom is above current SL can raise the stop,
      // provided the existing stop has not already been breached.
      const notBreached = trailingSL == null || c.low > trailingSL;
      if (notBreached && activeBox.top > position.box.top && activeBox.bottom != null) {
        let newSL = bufferFor(activeBox.bottom, i);
        if (trailingModel === 'atr' && ATR[i] != null) newSL = Math.max(newSL, c.close - atrTrailMult * ATR[i]);
        if (newSL > trailingSL) {
          trailingSL = newSL;
          signals.push({
            type: 'RAISE_SL', date: c.date, newSL,
            protectedProfit: newSL - position.entry,
            box: { ...activeBox },
          });
        }
      }
      // Optional MA-assisted exit (model C) — only if MA is above existing stop
      if (trailingModel === 'ma' && MA[i] != null && c.close < MA[i] && MA[i] > (trailingSL ?? -Infinity)) {
        signals.push({ type: 'EXIT', date: c.date, price: c.close,
          entry: position.entry, pnlPerShare: c.close - position.entry,
          reason: 'MA exit (' + maPeriod + ' DMA)' });
        position = null;
      }
    }

    // ---- EXIT: stop triggered (intraday low) ----
    if (position && trailingSL != null && c.low <= trailingSL) {
      signals.push({
        type: 'EXIT', date: c.date, price: trailingSL,
        entry: position.entry, pnlPerShare: trailingSL - position.entry,
        reason: 'Stop triggered',
      });
      position = null;
    }

    // ---- EXIT: failed breakout (close back below the ENTRY box top) ----
    // The breakout is the trade's premise. Once the daily close falls back below
    // that resistance level, the premise is invalid even if the (lower) box-bottom
    // stop has not been touched. Use the close, not an intraday wick, and use the
    // box we actually bought — not a later, un-bought box whose top is still
    // overhead while its bottom is being confirmed.
    if (position && exitOnFailedBreakout && c.close < position.box.top) {
      signals.push({
        type: 'EXIT', date: c.date, price: c.close,
        entry: position.entry, pnlPerShare: c.close - position.entry,
        reason: 'Failed breakout (close below box top)',
        breakoutTop: position.box.top,
      });
      position = null;
    }
  }

  return { boxes, signals, activeBox, trailingSL, position, metrics };
}

module.exports = { detectBoxes, atrSeries, smaSeries, CONFIRM_BARS };
