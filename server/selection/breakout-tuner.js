/**
 * Fits the Donchian breakout to one stock.
 *
 * Pure and deterministic: given daily bars, the breakout module and a history split
 * (strategy-pick.js splitWindow), it backtests a small grid of channel settings on the
 * older "selection" window, takes the best few, and re-runs them on the recent
 * "holdout" window none of them was fitted on. The first that still makes money there
 * wins. Nothing surviving means the stock holds passively, and the reason says so.
 *
 * The grid is deliberately small (BREAKOUT_GRID, 27 settings) and every setting is a
 * textbook one: fitting more knobs on two years of one stock would mostly fit noise.
 * A learned profile (wins per setting from earlier fits) only breaks ties, so it can
 * steer the choice between equally good settings but never override the evidence.
 */
import { runBacktest } from "../engine/backtest.js";
import { maxDrawdownPercent, sharpeRatio } from "../engine/metrics.js";

export const BREAKOUT_GRID = Object.freeze({
  entryPeriod: Object.freeze([10, 20, 55]),
  exitPeriod: Object.freeze([5, 10, 20]),
  atrStopMultiple: Object.freeze([1.5, 2, 3])
});
export const BREAKOUT_DEFAULTS = Object.freeze({ entryPeriod: 20, exitPeriod: 10, atrPeriod: 14, atrStopMultiple: 2 });
export const MIN_SELECTION_TRADES = 3;
export const TUNE_FINALISTS = 3;
/** A re-fit replaces running parameters only when its holdout Sharpe beats theirs by this much. */
export const RETUNE_MIN_SHARPE_GAIN = 0.25;

/** Every channel setting worth testing; an exit channel at least as long as the entry one is skipped. */
export function breakoutGrid(grid = BREAKOUT_GRID) {
  const settings = [];
  for (const entryPeriod of grid.entryPeriod) {
    for (const exitPeriod of grid.exitPeriod) {
      if (exitPeriod >= entryPeriod) continue;
      for (const atrStopMultiple of grid.atrStopMultiple) {
        settings.push(Object.freeze({ ...BREAKOUT_DEFAULTS, entryPeriod, exitPeriod, atrStopMultiple }));
      }
    }
  }
  return Object.freeze(settings);
}

export function paramsKey(params) {
  return `${params.entryPeriod}/${params.exitPeriod}/${params.atrStopMultiple}`;
}

const finite = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);

function barTime(bar) {
  return typeof bar.time === "number" ? bar.time : Date.parse(bar.time);
}

/** Buy-and-hold return over a window, in percent; null when the window has no prices. */
export function holdReturn(bars, window) {
  const inside = bars.filter((bar) => barTime(bar) >= window.start && barTime(bar) <= window.end);
  if (inside.length < 2 || !(inside[0].open > 0)) return null;
  return ((inside.at(-1).close / inside[0].open) - 1) * 100;
}

/**
 * One backtest of the breakout on a window. Indicators need warm-up bars, so the run
 * starts `warmup` bars before the window and only trades scored inside it count: the
 * equity curve is cut at the window start.
 */
export function testSetting({ bars, algorithm, params, window }) {
  const startIndex = bars.findIndex((bar) => barTime(bar) >= window.start);
  if (startIndex < 0) return null;
  const warmup = Math.max(params.entryPeriod, params.exitPeriod, params.atrPeriod) + 1;
  const from = Math.max(0, startIndex - warmup);
  const slice = bars.slice(from).filter((bar) => barTime(bar) <= window.end);
  let result;
  try {
    result = runBacktest({ bars: slice, algorithm, params, interval: "1day" });
  } catch {
    return null;
  }
  const metrics = result.metrics ?? {};
  const curve = (result.equityCurve ?? []).filter((point) => Number(point.time) >= window.start);
  const first = curve[0]?.equity;
  const last = curve.at(-1)?.equity;
  const exits = (result.trades ?? []).filter((trade) => trade.side === "sell" && Number(trade.time) >= window.start);
  return Object.freeze({
    params,
    key: paramsKey(params),
    returnPercent: first > 0 && Number.isFinite(last) ? ((last / first) - 1) * 100 : finite(metrics.returnPercent),
    sharpe: curve.length > 2 ? finite(sharpeRatio(curve, "1day")) : null,
    maxDrawdown: curve.length > 1 ? finite(maxDrawdownPercent(curve)) : null,
    closedTrades: exits.length
  });
}

function compare(profile) {
  return (a, b) => {
    const tier = (row) => (row.beatsHold ? 0 : 1);
    return tier(a) - tier(b) ||
      (b.sharpe ?? -Infinity) - (a.sharpe ?? -Infinity) ||
      (b.returnPercent ?? -Infinity) - (a.returnPercent ?? -Infinity) ||
      (profile?.[b.key] ?? 0) - (profile?.[a.key] ?? 0) ||
      a.key.localeCompare(b.key);
  };
}

function describe(row) {
  const sharpe = row.sharpe === null ? "no Sharpe" : `Sharpe ${row.sharpe.toFixed(2)}`;
  return `${row.returnPercent === null ? "—" : `${row.returnPercent >= 0 ? "+" : ""}${row.returnPercent.toFixed(1)}%`}, ${sharpe}, ${row.closedTrades} trades`;
}

/**
 * @param {object} input
 * @param {object[]} input.bars    daily bars, oldest first
 * @param {object}   input.algorithm the breakout module ({ signal })
 * @param {object}   input.window  { selection: {start,end,bars}, holdout: {start,end,bars} }
 * @param {object}  [input.profile] wins per paramsKey from earlier fits (tie-break only)
 * @returns {{ outcome: "selected"|"fallback", params, reason, ranked, holdout }}
 */
export function tuneBreakout({ bars, algorithm, window, profile = {}, grid = BREAKOUT_GRID }) {
  const holdSelection = holdReturn(bars, window.selection);
  const holdHoldout = holdReturn(bars, window.holdout);
  const tested = breakoutGrid(grid)
    .map((params) => testSetting({ bars, algorithm, params, window: window.selection }))
    .filter(Boolean)
    .map((row) => Object.freeze({ ...row, beatsHold: holdSelection === null || (row.returnPercent ?? -Infinity) > holdSelection }));
  const ranked = Object.freeze([...tested].sort(compare(profile)));
  const finalists = ranked.filter((row) => row.closedTrades >= MIN_SELECTION_TRADES && (row.returnPercent ?? 0) > 0).slice(0, TUNE_FINALISTS);
  const holdout = finalists.map((row) => testSetting({ bars, algorithm, params: row.params, window: window.holdout })).filter(Boolean);
  const evidence = { holdSelection, holdHoldout, tested: tested.length };

  for (const [index, confirmed] of holdout.entries()) {
    if (!((confirmed.returnPercent ?? 0) > 0)) continue;
    const fitted = finalists.find((row) => row.key === confirmed.key);
    const position = ranked.findIndex((row) => row.key === confirmed.key) + 1;
    const vsHold = holdHoldout === null ? "" : confirmed.returnPercent > holdHoldout ? ", ahead of buy-and-hold" : `, behind buy-and-hold (${holdHoldout.toFixed(1)}%)`;
    return Object.freeze({
      outcome: "selected",
      params: confirmed.params,
      fitted,
      confirmed,
      ranked,
      holdout: Object.freeze(holdout),
      evidence,
      reason:
        `Donchian breakout fitted to this stock: entry ${confirmed.params.entryPeriod}-day high, exit ${confirmed.params.exitPeriod}-day low, ` +
        `${confirmed.params.atrStopMultiple}× ATR stop. It ranked #${position} of ${ranked.length} settings on the older ${window.selection.bars} bars (${describe(fitted)})` +
        `${index > 0 ? ` after ${index} better-ranked setting${index > 1 ? "s" : ""} failed the holdout` : ""}, ` +
        `and made money on the recent ${window.holdout.bars}-bar holdout (${describe(confirmed)}${vsHold}).`
    });
  }

  return Object.freeze({
    outcome: "fallback",
    params: null,
    fitted: null,
    confirmed: null,
    ranked,
    holdout: Object.freeze(holdout),
    evidence,
    reason: finalists.length === 0
      ? `No breakout setting made money with at least ${MIN_SELECTION_TRADES} trades on the older ${window.selection.bars} bars, so this stock holds passively (buy-and-hold).`
      : `The best ${finalists.length} breakout settings lost money on the recent ${window.holdout.bars}-bar holdout, so this stock holds passively (buy-and-hold).`
  });
}

/**
 * Should a running session's parameters be replaced? Both sets are judged on the same
 * fresh holdout; the new one must make money and beat the old Sharpe by a clear margin,
 * so a re-fit never churns a session over noise.
 */
export function shouldRetune({ current, candidate }) {
  if (!candidate || candidate.key === current?.key) return false;
  if (!((candidate.returnPercent ?? 0) > 0)) return false;
  if (!current) return true;
  return (candidate.sharpe ?? -Infinity) >= (current.sharpe ?? -Infinity) + RETUNE_MIN_SHARPE_GAIN;
}

/** Adds one fit's winning setting to the learned profile (wins per setting). */
export function recordWin(profile, params) {
  const key = paramsKey(params);
  return Object.freeze({ ...(profile ?? {}), [key]: ((profile ?? {})[key] ?? 0) + 1 });
}
