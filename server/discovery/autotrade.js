/**
 * Which Discovery candidates get handed to automatic strategy selection each
 * trading day. Pure: the daily job supplies the ranked lists and the symbols
 * that are already paper-trading, and gets back the hand-off list plus every
 * symbol it passed over and why.
 *
 *   growth5_hold5  top 5 by growth + top 5 by hold, de-duplicated, back-filled
 *                  from further down both lists (tests both lenses side by side)
 *   growth10       top 10 by growth
 *   hold10         top 10 by hold
 */
export const AUTOTRADE_MIXES = Object.freeze(["growth5_hold5", "growth10", "hold10"]);
export const AUTOTRADE_DEFAULTS = Object.freeze({ mix: "growth5_hold5", total: 10, maxOpen: 30 });

const QUOTAS = Object.freeze({
  growth5_hold5: [["growth", 5], ["hold", 5]],
  growth10: [["growth", 10]],
  hold10: [["hold", 10]]
});

function ranked(rows, lens) {
  const key = `${lens}Score`;
  return (rows ?? [])
    .filter((row) => row?.symbol && row[key] !== null && row[key] !== undefined && Number.isFinite(Number(row[key])))
    .map((row, index) => ({ symbol: String(row.symbol).toUpperCase(), lens, rank: index + 1, score: Number(row[key]) }));
}

/**
 * @param {object} input
 * @param {object[]} input.growth  candidates ordered by growth score, best first ({symbol, growthScore})
 * @param {object[]} input.hold    candidates ordered by hold score, best first ({symbol, holdScore})
 * @param {string}   input.mix     one of AUTOTRADE_MIXES
 * @param {number}   input.total   most symbols to hand off this cycle
 * @param {number}   input.maxOpen most automatic paper sessions open at once
 * @param {string[]} input.openSymbols symbols already paper-trading (or being picked)
 */
export function chooseAutotradeSymbols({ growth, hold, mix, total = AUTOTRADE_DEFAULTS.total, maxOpen = AUTOTRADE_DEFAULTS.maxOpen, openSymbols = [] }) {
  const quotas = QUOTAS[mix];
  if (!quotas) throw new RangeError(`Unknown autotrade mix: ${mix}`);
  const open = new Set(openSymbols.map((symbol) => String(symbol).toUpperCase()));
  const lists = { growth: ranked(growth, "growth"), hold: ranked(hold, "hold") };
  const cursor = { growth: 0, hold: 0 };
  const chosen = [];
  const taken = new Set();
  const skipped = [];
  const skippedSeen = new Set();

  /** Next usable entry of a list, or null when it is exhausted. */
  const next = (lens) => {
    const list = lists[lens];
    while (cursor[lens] < list.length) {
      const entry = list[cursor[lens]++];
      if (taken.has(entry.symbol)) continue;
      if (open.has(entry.symbol)) {
        if (!skippedSeen.has(entry.symbol)) { skippedSeen.add(entry.symbol); skipped.push({ symbol: entry.symbol, reason: "already_open" }); }
        continue;
      }
      return entry;
    }
    return null;
  };
  const take = (entry) => { taken.add(entry.symbol); chosen.push(entry); };

  // Each lens fills its quota first, in order.
  for (const [lens, quota] of quotas) {
    for (let filled = 0; filled < quota && chosen.length < total; filled += 1) {
      const entry = next(lens);
      if (!entry) break;
      take(entry);
    }
  }
  // Back-fill to `total`, alternating between the mix's lenses, until both run dry.
  const lenses = quotas.map(([lens]) => lens);
  let dry = 0;
  for (let turn = 0; chosen.length < total && dry < lenses.length; turn += 1) {
    const entry = next(lenses[turn % lenses.length]);
    if (entry) { take(entry); dry = 0; } else dry += 1;
  }

  const slots = Math.max(0, maxOpen - open.size);
  const symbols = chosen.slice(0, slots);
  for (const entry of chosen.slice(slots)) skipped.push({ symbol: entry.symbol, reason: "cap" });
  return { symbols, skipped };
}
