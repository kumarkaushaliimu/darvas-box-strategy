const assert = require('assert');
const { detectBoxes } = require('./lib/box-detector');

function add(candles, high, low, close, vol = 1000) {
  const d = candles.length + 1;
  candles.push({ date: '2026-01-' + String(d).padStart(2, '0'), high, low, close, volume: vol });
}

// ---------------------------------------------------------------------------
// 1. Worked example from the guide: box top 500 confirmed, bottom 474, breakout at 504.
// ---------------------------------------------------------------------------
const candles = [];
add(candles, 480, 465, 470);
add(candles, 490, 472, 485);
add(candles, 495, 480, 490);
add(candles, 500, 485, 497);   // new high = 500
add(candles, 498, 482, 490);   // lower highs confirm top
add(candles, 497, 480, 488);
add(candles, 496, 478, 485);
add(candles, 495, 475, 480);
add(candles, 493, 474, 478);   // candidate bottom = 474
add(candles, 494, 476, 480);
add(candles, 496, 478, 490);
add(candles, 498, 480, 492);
add(candles, 499, 482, 497);
add(candles, 506, 498, 504, 2000); // breakout close 504

const r = detectBoxes(candles, { bufferPct: 0.4 });
assert.strictEqual(r.boxes.length, 1, 'one confirmed box');
assert.strictEqual(r.boxes[0].top, 500);
assert.strictEqual(r.boxes[0].bottom, 474);
assert.strictEqual(r.signals.filter(s => s.type === 'BUY').length, 1);
assert.strictEqual(r.signals.find(s => s.type === 'BUY').price, 504);
assert.strictEqual(r.signals.filter(s => s.type === 'EXIT').length, 0, 'no exit while price holds');
assert.ok(r.position, 'position still open');
console.log('PASS  worked example: box + breakout, position open');

// ---------------------------------------------------------------------------
// 2. Failed breakout (ACME-style): buy 434 above box top 428, then close 403
//    back below the top — with the stop (392 - 0.4%) NOT touched.
//    The trade must be closed even though the stop was never hit.
// ---------------------------------------------------------------------------
const f = [];
add(f, 400, 385, 390);
add(f, 410, 390, 405);
add(f, 415, 400, 410);
add(f, 428, 415, 425);   // new high = 428 (box top)
add(f, 426, 410, 418);
add(f, 425, 405, 412);
add(f, 424, 400, 405);   // top confirmed
add(f, 420, 396, 400);
add(f, 415, 392, 398);   // candidate bottom = 392
add(f, 418, 398, 405);
add(f, 420, 402, 410);
add(f, 422, 405, 415);   // bottom confirmed
add(f, 434, 425, 434, 2000); // BUY at 434 (1.4% above top, 2x volume)
add(f, 436, 428, 430);       // still above top — hold
add(f, 431, 400, 403);       // close 403 < 428 -> failed breakout, stop 390.4 untouched

const fr = detectBoxes(f, { bufferPct: 0.4 });
const buys = fr.signals.filter(s => s.type === 'BUY');
const exits = fr.signals.filter(s => s.type === 'EXIT');
assert.strictEqual(buys.length, 1, 'one BUY');
assert.strictEqual(buys[0].price, 434);
assert.strictEqual(buys[0].boxTop, 428);
assert.strictEqual(exits.length, 1, 'failed breakout emits an EXIT');
assert.strictEqual(exits[0].reason, 'Failed breakout (close below box top)');
assert.strictEqual(exits[0].price, 403);
assert.strictEqual(exits[0].breakoutTop, 428);
assert.ok(exits[0].price > fr.signals[0].initialSL, 'stop was NOT hit');
assert.strictEqual(fr.position, null, 'position closed on failed breakout');
console.log('PASS  failed breakout: EXIT at 403 below top 428, stop untouched');

// Opt-out keeps the old behaviour (useful for backtest comparison only).
const old = detectBoxes(f, { bufferPct: 0.4, exitOnFailedBreakout: false });
assert.strictEqual(old.signals.filter(s => s.type === 'EXIT').length, 0);
assert.ok(old.position, 'position stays open with opt-out');
console.log('PASS  exitOnFailedBreakout:false restores V1.0 behaviour');

console.log('\nAll detector tests passed.');
