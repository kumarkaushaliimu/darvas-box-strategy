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

console.log('\nAll detector tests passed.');
