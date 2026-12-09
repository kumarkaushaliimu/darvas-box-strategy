const assert = require('assert');
const { detectBoxes } = require('./lib/box-detector');

function add(candles, high, low, close, volume = 1000, open = close) {
  const d = candles.length + 1;
  candles.push({
    date: '2026-01-' + String(d).padStart(2, '0'),
    open, high, low, close, volume,
  });
}

function workedExample(breakoutLow = 498) {
  const candles = [];
  add(candles, 480, 465, 470);
  add(candles, 490, 472, 485);
  add(candles, 495, 480, 490);
  add(candles, 500, 485, 497);
  add(candles, 498, 482, 490);
  add(candles, 497, 480, 488);
  add(candles, 496, 478, 485);
  add(candles, 495, 475, 480);
  add(candles, 493, 474, 478);
  add(candles, 494, 476, 480);
  add(candles, 496, 478, 490);
  add(candles, 498, 480, 492);
  add(candles, 499, 482, 497);
  add(candles, 506, breakoutLow, 504, 2000);
  return candles;
}

// 1. Worked example: sequential top/bottom confirmation and close breakout.
{
  const r = detectBoxes(workedExample(), { bufferPct: 0.4 });
  assert.strictEqual(r.boxes.length, 1, 'one confirmed box');
  assert.strictEqual(r.boxes[0].top, 500);
  assert.strictEqual(r.boxes[0].bottom, 474);
  assert.strictEqual(r.signals.filter(s => s.type === 'BUY').length, 1);
  assert.strictEqual(r.signals.find(s => s.type === 'BUY').price, 504);
  assert.strictEqual(r.signals.filter(s => s.type === 'EXIT').length, 0);
  assert.ok(r.position, 'position remains open');
}

// 2. Equal lows do not restart bottom confirmation; no lower low is required.
{
  const candles = [];
  add(candles, 100, 95, 99);
  add(candles, 99, 94, 98);
  add(candles, 98, 93, 97);
  add(candles, 97, 92, 96); // top confirmation
  add(candles, 96, 90, 93); // bottom candidate
  add(candles, 96, 90, 94); // equal low
  add(candles, 96, 91, 95);
  add(candles, 96, 90, 95); // equal low, third completed session
  const r = detectBoxes(candles);
  assert.strictEqual(r.boxes.length, 1, 'equal lows must be allowed');
  assert.strictEqual(r.boxes[0].bottom, 90);
}

// 3. A close breakout before bottom confirmation is logged as missed, never BUY.
{
  const candles = [];
  add(candles, 100, 95, 99);
  add(candles, 99, 94, 98);
  add(candles, 98, 93, 97);
  add(candles, 97, 92, 96); // top confirms
  add(candles, 102, 96, 101, 3000); // breakout before bottom confirms
  add(candles, 101, 97, 100);
  add(candles, 100, 96, 99);
  add(candles, 99, 95, 98);
  const r = detectBoxes(candles);
  assert.strictEqual(r.signals.filter(s => s.type === 'MISSED_BREAKOUT').length, 1);
  assert.strictEqual(r.signals.filter(s => s.type === 'BUY').length, 0);
}

// 4. The breakout candle's earlier low cannot stop a close-based entry.
{
  const r = detectBoxes(workedExample(460), { bufferPct: 0.4 });
  assert.strictEqual(r.signals.filter(s => s.type === 'BUY').length, 1);
  assert.strictEqual(r.signals.filter(s => s.type === 'EXIT').length, 0);
  assert.ok(r.position, 'position remains open despite breakout-day low below initial stop');
}

// 5. A gap below the stop exits at the open, not the stop price.
{
  const candles = workedExample();
  add(candles, 460, 440, 450, 1500, 450);
  const r = detectBoxes(candles, { bufferPct: 0.4 });
  const exit = r.signals.find(s => s.type === 'EXIT');
  assert.ok(exit, 'stop should trigger on the next session');
  assert.strictEqual(exit.stopPrice, 472.104);
  assert.strictEqual(exit.price, 450);
  assert.strictEqual(exit.gapThrough, true);
  assert.strictEqual(r.position, null);
  assert.strictEqual(r.trailingSL, null);
}

console.log('All detector tests passed.');
