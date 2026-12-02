import assert from "node:assert/strict";
import test from "node:test";

import { AUTOTRADE_MIXES, chooseAutotradeSymbols } from "../../server/discovery/autotrade.js";

const rows = (symbols, lens) => symbols.map((symbol, index) => ({ symbol, [`${lens}Score`]: 100 - index }));
const pick = (result) => result.symbols.map((entry) => entry.symbol);

test("growth5_hold5 takes the top 5 of each list and back-fills overlaps to 10 unique symbols", () => {
  const growth = rows(["A", "B", "C", "D", "E", "F", "G", "H"], "growth");
  const hold = rows(["C", "D", "X", "Y", "Z", "W", "V"], "hold");
  const result = chooseAutotradeSymbols({ growth, hold, mix: "growth5_hold5", total: 10, maxOpen: 30, openSymbols: [] });
  assert.deepEqual(pick(result).slice(0, 5), ["A", "B", "C", "D", "E"]);
  assert.deepEqual(pick(result).slice(5, 10), ["X", "Y", "Z", "W", "V"], "C and D already taken, so hold continues down its list");
  assert.equal(new Set(pick(result)).size, 10);
  assert.equal(result.symbols[0].lens, "growth");
  assert.equal(result.symbols[5].lens, "hold");
  assert.equal(result.symbols[5].rank, 3, "X is 3rd on the hold list");
});

test("lists too short to fill: back-fill from the other list, then give what exists", () => {
  const growth = rows(["A", "B", "C", "D", "E", "F", "G"], "growth");
  const hold = rows(["A", "B"], "hold");
  const result = chooseAutotradeSymbols({ growth, hold, mix: "growth5_hold5", total: 10, maxOpen: 30, openSymbols: [] });
  assert.deepEqual(pick(result), ["A", "B", "C", "D", "E", "F", "G"]);
  assert.deepEqual(chooseAutotradeSymbols({ growth: [], hold: [], mix: "growth5_hold5", total: 10, maxOpen: 30, openSymbols: [] }).symbols, []);
});

test("symbols already paper-trading are skipped and replaced from further down the list", () => {
  const growth = rows(["A", "B", "C", "D", "E", "F"], "growth");
  const result = chooseAutotradeSymbols({ growth, hold: [], mix: "growth10", total: 3, maxOpen: 30, openSymbols: ["A", "c"] });
  assert.deepEqual(pick(result), ["B", "D", "E"]);
  assert.deepEqual(result.skipped, [{ symbol: "A", reason: "already_open" }, { symbol: "C", reason: "already_open" }]);
});

test("the open-session cap leaves exactly maxOpen − open handed off and records the rest", () => {
  const growth = rows(["A", "B", "C", "D", "E"], "growth");
  const open = Array.from({ length: 28 }, (_, index) => `OPEN${index}`);
  const result = chooseAutotradeSymbols({ growth, hold: [], mix: "growth10", total: 10, maxOpen: 30, openSymbols: open });
  assert.deepEqual(pick(result), ["A", "B"]);
  assert.deepEqual(result.skipped.map((entry) => `${entry.symbol}:${entry.reason}`), ["C:cap", "D:cap", "E:cap"]);
  const full = chooseAutotradeSymbols({ growth, hold: [], mix: "growth10", total: 10, maxOpen: 28, openSymbols: open });
  assert.deepEqual(full.symbols, []);
});

test("candidates without a score for the lens are never picked; hold10 uses only the hold list", () => {
  const growth = [{ symbol: "A", growthScore: null }, { symbol: "B", growthScore: 50 }];
  assert.deepEqual(pick(chooseAutotradeSymbols({ growth, hold: [], mix: "growth10", total: 10, maxOpen: 30, openSymbols: [] })), ["B"]);
  const hold = rows(["H1", "H2"], "hold");
  assert.deepEqual(pick(chooseAutotradeSymbols({ growth: rows(["G"], "growth"), hold, mix: "hold10", total: 10, maxOpen: 30, openSymbols: [] })), ["H1", "H2"]);
  assert.deepEqual(AUTOTRADE_MIXES, ["growth5_hold5", "growth10", "hold10"]);
  assert.throws(() => chooseAutotradeSymbols({ growth, hold: [], mix: "bogus", total: 10, maxOpen: 30, openSymbols: [] }), /mix/);
});
