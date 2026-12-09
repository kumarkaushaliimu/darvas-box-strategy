# Darvas Box Strategy Review — Summary (shared assessment, 2026-12)

## Verdict: 7/10 — well-designed but not production-ready
Box formation 9/10 · Look-ahead avoidance 9/10 · Entry confirmation 8/10 · Risk 7/10 · Exit 6/10 · Backtesting 5/10

## 1. Box formation — good, one issue
Sequential 3-session top/bottom confirmation is sound and avoids look-ahead. BUT 3-day confirmation ≠ meaningful consolidation: a box can form after a substantial decline (distribution, not consolidation).
- **Test as optional filter:** limit decline between top and bottom confirmation; require volatility contraction as box develops.

## 2. 15% box-width restriction — retain, add metrics
15% alone insufficient (₹90–100 = 10% vs ₹850–1000 = 15% — more movement to absorb).
- Also compute `Box Width % = (Top−Bottom)/Bottom × 100`
- And `Box/ATR Ratio = (Top−Bottom)/ATR(14)` — how many days of normal movement the box represents. Test ranges, don't hard-code.

## 3. Entry — strongest part, three refinements
- **A.** Volume ratio must use **previous 20 sessions**, exclude breakout day from the average. (Already correct.)
- **B.** Breakout margin `(Close−BoxTop)/BoxTop × 100`; test min 0.5% / 1%.
- **C.** Liquidity: minimum average traded value / volume.
- Preferred: close above top + ≥0.5% margin + ≥1.5× volume + min traded value + preferably above 50 DMA (test separately).

## 4. Initial stop — test ATR buffer
0.4% fixed buffer is a starting hypothesis. Test `BoxBottom − 0.2×ATR(14)`, and 0.3/0.5 ATR. Don't widen stops just to accept volatile stocks — skip if risk excessive.
Retain 12% max risk but test tighter bands: <4% preferred, 4–6% acceptable, 6–8% caution, 8–10% high risk, >10% skip.
Compute risk from **actual entry price**.

## 5. Target — correct concept, don't use as exit
Measured move `Target = Top + (Top−Bottom)`. Do NOT sell at target. BUT screen on `ProjectedRR = (Target−Entry)/(Entry−Stop)` — test min 1.0 / 1.5 / 2.0. The guide's example: entry 504, stop 472, target 526 → reward 22, risk 32 → **R:R 0.69** (unattractive despite positive target).

## 6. Moving boxes / trailing stop — primary exit is the trailing SL
New box raises stop only if: fully confirmed, bottom > current SL, existing stop not breached, info available at that time. Never lower.
If no new box forms during a fast rally → give-back risk. The **only** exit rule (aside from stop-hit) is that a close back below the entry box top invalidates the breakout premise — but the core V1.2 strategy keeps the trailing SL as the sole exit mechanism, avoiding conflicting exit signals.

## 7. Missing edge-case rules
Gap above box top → enter at executable price. Gap below stop → exit at market with slippage. Breakout before bottom confirmation → define invalidation. New high during bottom confirm → reset state. Intraday touch vs close-based stop → define. Two close boxes → only accept higher-box criteria. Extended breakout → avoid if R:R inadequate.

## 8. Is it original Darvas?
It's a **mechanical Darvas-inspired** strategy. 3-session confirmation, 0.4% buffer, 15% width, 12% risk, 1.5× volume, ATR/measured-move are engineering decisions, not universal rules — must be tested.

## 9. Recommended final config (test, don't hard-code)
Retain: 3/3 confirmation, 15% max width, close above top, 1.5× prev-20 volume, confirmed higher box trailing, never lower stop.
High-priority tests: volatility contraction, 0.5%/1% breakout margin, min traded value, fixed vs ATR buffer, 8–10% max risk.
Later: ghost-box stop, controlled pyramiding.

## 10. Validation sequence
1 Baseline (real costs/slippage) → 2 Entry quality → 3 Box quality → 4 Stop-loss → 5 Market regime.
Track: total return, win rate, avg profit/loss, profit factor, max drawdown, expectancy, holding period, MFE, MAE, R-multiple. Chronological out-of-sample, include delisted stocks, no parameter optimization on the reporting period.
Don't maximize profit alone — 20% return / 10% drawdown beats 25% / 25% drawdown.

## Implementation status (v1.2 — simplified exits)
Trailing SL is the primary and sole exit mechanism (default `trailingModel:'pure'`). The detector no longer emits MA-assisted exits or failed-breakout closes; those are opt-out features only. Edge-case state transitions (breakout before bottom confirmation, new high during bottom confirm) remain implemented. Dashboard reflects clean ACTIVE/BOX READY/FORMING statuses only.

Six experiments documented in README.
