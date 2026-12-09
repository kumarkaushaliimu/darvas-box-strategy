# Darvas Box Strategy

A rule-based NIFTY universe scanner implementing the classical **Darvas Box** breakout method, with chronological (no look-ahead) box detection, volume-confirmed entries, trailing stops, position sizing, and a self-contained web dashboard.

**Universe:** Full **NIFTY 500** (default). The scanner uses the official NSE constituent list, copied into the repo as `ind_nifty500list.csv` (identical to the file at niftyindices.com / NSE archives). 501 symbols; 499 scanned (2 recent listings lack 60 days of history). Includes SBI, 360ONE, ECLERX, etc. To use another universe: `--index=200` or `--index=250`.

## Live dashboard
After deployment: `https://kumarkaushaliimu.github.io/darvas-box-strategy/`

## Core rules (from the reference guide)
1. **Box top:** a candidate high is confirmed only after 3 completed sessions with no higher high.
2. **Box bottom:** found *after* top confirmation; confirmed after 3 sessions with no lower low. Top and bottom are confirmed at different times — no look-ahead bias.
3. **Entry:** daily close above the confirmed box top **and** volume ≥ 1.5× the 20-day average. Prefer above 50 & 200 DMA and near 52-week highs.
4. **Initial stop:** box bottom − 0.4% buffer. Skip if box height > 15% or risk > 12%.
5. **Trailing stop:** only after a new **higher** box confirms its bottom. Never lower the stop.
6. **Exit:** when the stop is hit, **or when the daily close falls back below the entry box top (failed breakout)** — the breakout premise is invalid even if the lower box-bottom stop was never touched. No averaging down, no widening stops. `exitOnFailedBreakout:false` restores the old behaviour for backtest comparison only.
7. **Position sizing:** Quantity = (capital × risk%) / (entry − stop). Default 1% of capital.

## Files
| File | Purpose |
|---|---|
| `lib/box-detector.js` | Chronological box detection + signal engine (core logic) |
| `fetch-darvas.js` | Fetches NIFTY universe OHLCV from Yahoo Finance, runs detector, applies filters → `darvas.json` |
| `template.html` | Dashboard template |
| `build.js` | Injects `darvas.json` into template → `index.html` |
| `index.html` | Generated self-contained dashboard |
| `test.js` | Unit test against the reference guide's worked example |

## Run locally
```bash
npm install           # no runtime deps for the engine; uses Node 18+ global fetch
node test.js                               # verify detector on worked example
node fetch-darvas.js --index=500           # full NIFTY 500 scan → darvas.json
node build.js                              # → index.html
```

## Dashboard features
- KPIs: universe, active breakouts, confirmed boxes, trailing stops raised, trend-aligned stocks
- Position-sizing calculator (capital, risk%, entry, stop → qty, investment, risk)
- Sortable, searchable, sector-filterable table with box top/bottom, stop, target, risk%, upside, RS
- Filters: active breakouts, box ready, trend aligned, recent signals
- Expandable rows showing the full signal timeline (BUY → RAISE_SL → EXIT) and trade parameters
- CSV export

**All Stocks filters:** `Recent (14d)` shows only **ACTIVE** stocks that had a **BUY or RAISE_SL signal within the last 14 days** (27 of 499 in the latest scan). This is a subset of `Active breakout` — it isolates stocks with a fresh entry or a freshly raised stop. A "Recent 14d" column marks qualifying stocks. Note: 4 stocks had a recent signal but are no longer ACTIVE (they hit their stop afterwards) and are correctly excluded.

### Recommended Buys tab
A second tab showing only stocks that pass **all 8 hard filters**: active BUY signal, signal age ≤14 days, risk ≤12%, upside ≥1.5× risk, breakout volume ≥1.5×, 50 DMA slope positive, price above 200 DMA, and RS positive vs Nifty. Each is ranked by a **Buy Score /100** with seven components: Relative strength vs NIFTY (25), 52-week high proximity (15), Breakout volume strength (15), Trend alignment 50/200 DMA (15), Projected reward/risk (15), Breakout freshness (10), Risk efficiency (5). Expandable rows show which filters passed and the exact points earned in each component (`scoreParts`). Includes CSV export and a methodology panel.

## Parameters (starting values, to be backtested)
Confirm 3 sessions · volume 1.5× · buffer 0.4% · max box height 15% · max risk 12% · 1% capital risk · no profit target · pyramiding disabled.

## Backtest roadmap (independent tests)
A pure Darvas · B +volume · C +50/200 DMA · D +relative strength · E +ATR buffer · F +ghost-box trailing · G +controlled pyramiding. Compare net P&L, max drawdown, profit factor, win rate, expectancy, MFE/MAE, trade count and regime performance using survivorship-bias-free data and realistic costs/slippage/gaps.

## v1.1 improvements (from strategy review — all opt-in, V1.0 is default)

The detector (`lib/box-detector.js`) now computes these review-suggested metrics. They are **informational by default** — pass options to `detectBoxes()` to enforce them in a backtest:

| Option | Default | Purpose |
|---|---|---|
| `minBreakoutMarginPct` | 0 | Require close ≥0.5–1% above box top (avoid weak breakouts) |
| `minProjectedRR` | 0 | Require (target−entry)/(entry−stop) ≥1–2 (reject consumed moves) |
| `slBufferMode:'atr'`, `atrBufferMult` | fixed 0.4% | ATR-based stop buffer (test 0.2/0.3/0.5 ATR) |
| `minTradedValue` | 0 | Minimum daily traded value (liquidity filter) |
| `maxDeclinePct` | null | Reject boxes with excessive decline top→bottom (distribution) |
| `requireVolContraction` | false | Require ATR to contract as box develops |
| `trailingModel:'atr'\|'ma'` | 'pure' | Compare ATR trailing / MA-assisted exits vs pure Darvas |
| `maxRiskPct` | 12 | Tighten to 8–10 for initial experiments |

Additional computed per stock: `boxQuality` (width %, box/ATR ratio, decline %, volatility contraction), `entryMetrics` (breakout margin, projected R:R, target, buffer mode), `atr14`, `missedBreakouts`. Edge cases handled: breakout before bottom confirmation → box invalidated (MISSED_BREAKOUT signal); new high during bottom confirmation → box resets; volume ratio uses previous 20 sessions (excludes breakout day).

**Recommended validation sequence** (run experiments independently, out-of-sample): 1 baseline → 2 entry quality (margin+liquidity) → 3 box quality (vol contraction, width thresholds) → 4 stop-loss (fixed vs ATR buffers) → 5 exits (pure vs ATR vs MA) → 6 market regime. Track total return, win rate, profit factor, max drawdown, expectancy, MFE/MAE and R-multiple. See full review in `STRATEGY_REVIEW.md`.

## v1.1.1 fixes (2026-12-09)
- **Failed breakout now closes the trade.** After a BUY, a daily **close below the entry box top** emits `EXIT` with reason `Failed breakout (close below box top)`, even when the box-bottom stop was untouched. Previously a stock could show `ACTIVE` with a target far above it after the breakout had already failed (e.g. buy ₹434 above a ₹428 box top, then close ₹403). Opt out with `exitOnFailedBreakout:false` only when reproducing the old V1.0 behaviour.
- **Stop scoped to the current trade.** A `RAISE_SL` from an already-exited trade is no longer carried into the next BUY; `currentSL` starts from the new trade's `initialSL`. The dashboard shows a red `FAILED` tag, the invalidation close/level, and hides the stop once the position is closed.

**Disclaimer:** Research and education only — not investment advice. Signals are derived from delayed daily data and are not guaranteed.
