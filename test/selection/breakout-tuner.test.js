import assert from "node:assert/strict";
import test from "node:test";

import breakout from "../../algorithms/donchian-breakout.js";
import { breakoutGrid, paramsKey, recordWin, shouldRetune, tuneBreakout } from "../../server/selection/breakout-tuner.js";
import { splitWindow } from "../../server/selection/strategy-pick.js";

const DAY = 86_400_000;

/** Seeded daily bars: `drift` per bar plus a sawtooth so channels break regularly. */
function bars({ count = 504, drift = 0.002, seed = 7, start = 50 } = {}) {
  let state = seed;
  const rand = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296; };
  const rows = [];
  let close = start;
  for (let index = 0; index < count; index += 1) {
    const open = close;
    close = Math.max(1, open * (1 + drift + (rand() - 0.5) * 0.03 + Math.sin(index / 9) * 0.004));
    rows.push({ time: Date.UTC(2024, 0, 2) + index * DAY, open, high: Math.max(open, close) * 1.004, low: Math.min(open, close) * 0.996, close, volume: 1_000_000 });
  }
  return rows;
}

test("the grid skips exit channels at least as long as the entry channel", () => {
  const grid = breakoutGrid();
  assert.ok(grid.length >= 15);
  assert.ok(grid.every((params) => params.exitPeriod < params.entryPeriod));
  assert.equal(new Set(grid.map(paramsKey)).size, grid.length);
});

test("a steady uptrend gets fitted breakout parameters confirmed on the holdout", () => {
  const history = bars({ drift: 0.003 });
  const result = tuneBreakout({ bars: history, algorithm: breakout, window: splitWindow(history) });
  assert.equal(result.outcome, "selected");
  assert.ok(result.confirmed.returnPercent > 0, "confirmed on the holdout");
  assert.ok(result.fitted.closedTrades >= 3);
  assert.match(result.reason, /fitted to this stock/);
  assert.equal(result.ranked.length, breakoutGrid().length);
});

test("a falling stock falls back to buy-and-hold and says why", () => {
  const history = bars({ drift: -0.004, seed: 3 });
  const result = tuneBreakout({ bars: history, algorithm: breakout, window: splitWindow(history) });
  assert.equal(result.outcome, "fallback");
  assert.equal(result.params, null);
  assert.match(result.reason, /buy-and-hold/);
});

test("it is deterministic, and the learned profile only breaks ties", () => {
  const history = bars({ drift: 0.003 });
  const window = splitWindow(history);
  const a = tuneBreakout({ bars: history, algorithm: breakout, window });
  const b = tuneBreakout({ bars: history, algorithm: breakout, window, profile: { "55/5/3": 99 } });
  assert.deepEqual(a.params, tuneBreakout({ bars: history, algorithm: breakout, window }).params);
  assert.equal(b.ranked[0].sharpe, a.ranked[0].sharpe, "a profile cannot lift a worse setting above a better one");
  assert.deepEqual(b.params, a.params);
});

test("a re-fit replaces running parameters only for a clearly better, profitable setting", () => {
  const current = { key: "20/10/2", sharpe: 0.8, returnPercent: 5 };
  assert.equal(shouldRetune({ current, candidate: { key: "20/10/2", sharpe: 3, returnPercent: 9 } }), false, "same setting");
  assert.equal(shouldRetune({ current, candidate: { key: "10/5/2", sharpe: 0.9, returnPercent: 6 } }), false, "inside the margin");
  assert.equal(shouldRetune({ current, candidate: { key: "10/5/2", sharpe: 1.2, returnPercent: -1 } }), false, "loses money");
  assert.equal(shouldRetune({ current, candidate: { key: "10/5/2", sharpe: 1.1, returnPercent: 4 } }), true);
  assert.deepEqual(recordWin(recordWin({}, { entryPeriod: 20, exitPeriod: 10, atrStopMultiple: 2 }), { entryPeriod: 20, exitPeriod: 10, atrStopMultiple: 2 }), { "20/10/2": 2 });
});
