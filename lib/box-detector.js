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

  const n = candles.length;
  const ATR = atrSeries(candles, 14);
  const MA = smaSeries(candles.map(c => c.close), maPeriod);

  const boxes = [];
  const signals = [];
  const metrics = { config: { confirm, volMult, maxBoxHeightPct, maxRiskPct, slBufferMode, bufferPct, atrBufferMult, minBreakoutMarginPct, minProjectedRR, minTradedValue, maxDeclinePct, requireVolContraction, trailingModel } };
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
    // A stop raised at today's close becomes active from the next session.
    const stopAtSessionStart = trailingSL;

    // A close above a top while its bottom is still forming is a missed breakout.
    // Evaluate this BEFORE the new-high transition, which would otherwise discard
    // the forming box and make the missed-breakout event unreachable.
    if (activeBox?.status === 'FORMING' && c.close > activeBox.top) {
      signals.push({
        type: 'MISSED_BREAKOUT', date: c.date, price: c.close,
        reason: 'Close above candidate top before bottom confirmation',
      });
      activeBox = null;
      pendingBottom = null;
      pendingTop = { value: c.high, idx: i };
      continue;
    }

    // ---- TOP: new high starts a candidate box ----
    // A new high during bottom confirmation resets the unconfirmed box.
    const refTop = pendingTop?.value ?? activeBox?.top ?? -Infinity;
    if (c.high > refTop) {
      pendingTop = { value: c.high, idx: i };
      pendingBottom = null;
      // Keep a confirmed box available for a valid breakout while a new top forms.
      if (activeBox && activeBox.status !== 'CONFIRMED') activeBox = null;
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
    // Bottom tracking starts only AFTER the top is confirmed. Each lower low
    // restarts the three-session confirmation clock; equal lows do not.
    if (activeBox && activeBox.status === 'FORMING' && activeBox.bottom == null) {
      if (!pendingBottom || c.low < pendingBottom.value) {
        pendingBottom = { value: c.low, idx: i };
      }
      if (pendingBottom && i >= pendingBottom.idx + confirm) {
          let violated = false;
          for (let j = pendingBottom.idx + 1; j <= i; j++) {
            if (candles[j].low < pendingBottom.value) { violated = true; break; }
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
          position = { entry: c.close, date: c.date, entryIdx: i, initialSL, box: { ...activeBox } };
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
      if (notBreached && activeBox.top > position.box.top &&
          activeBox.bottom != null && activeBox.bottom > trailingSL) {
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
      // Trailing model 'pure' (default) — stop only raises with higher confirmed boxes,
      // never lowers. Other models (atr/ma) are no longer supported in V1.2 core.
      if (trailingModel === 'pure') {
        // stop raises only via the higher-box logic above
      }
    }

    // ---- EXIT: stop triggered (intraday low) ----
    // A close-based BUY is only known after the breakout candle closes. Never
    // use that same candle's earlier low to stop the newly-created position.
    if (position && stopAtSessionStart != null && i > position.entryIdx && c.low <= stopAtSessionStart) {
      // If the session opens below the stop, model the exit at the open (before
      // slippage); otherwise the stop level is the assumed intraday fill.
      const gapThrough = c.open != null && c.open < stopAtSessionStart;
      const exitPrice = gapThrough ? c.open : stopAtSessionStart;
      signals.push({
        type: 'EXIT', date: c.date, price: exitPrice, stopPrice: stopAtSessionStart,
        gapThrough, entry: position.entry, pnlPerShare: exitPrice - position.entry,
        reason: gapThrough ? 'Gap through stop; exit at open' : 'Stop triggered',
      });
      position = null;
      trailingSL = null;
    }
  }

  return { boxes, signals, activeBox, trailingSL, position, metrics };
}

module.exports = { detectBoxes, atrSeries, smaSeries, CONFIRM_BARS };
