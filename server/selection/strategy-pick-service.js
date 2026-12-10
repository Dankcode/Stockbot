/**
 * Runs the strategy tournament for discovered tickers and starts paper sessions with
 * the winners, so the operator never has to pick a strategy by hand.
 *
 * Each symbol is processed in two backtest experiments built with the existing
 * experiment machinery (one session per arm, every arm bound to one version):
 *   selection — every eligible strategy + its plugin-declared controls, older window;
 *   holdout   — the top finalists only, recent window none of them was ranked on.
 * The decision rule itself lives in strategy-pick.js and is pure.
 *
 * Jobs run one at a time in this process. A restart marks unfinished picks failed
 * (recover()); the experiments they created stay readable.
 */
import crypto from "node:crypto";

import breakoutModule from "../../algorithms/donchian-breakout.js";
import { AppError } from "../http/errors.js";
import { paramsKey, recordWin, shouldRetune, testSetting, tuneBreakout } from "./breakout-tuner.js";
import { buildExperimentPlan, indexPairings } from "../experiments/plan.js";
import {
  FALLBACK_STRATEGY_IDS,
  choosePick,
  eligibleStrategies,
  finalistsOf,
  rankGroups,
  splitWindow
} from "./strategy-pick.js";

const SYMBOL = /^[A-Z0-9][A-Z0-9./-]{0,31}$/;
export const MAX_SYMBOLS_PER_JOB = 10;
/** About two years of daily bars: ~16 months to select on, ~8 months to confirm on. */
const DEFAULT_LOOKBACK_BARS = 504;
/** CONTROL_GROUP.md's minimum. 20 seeds made a pick ~165 sequential backtests per symbol. */
const DEFAULT_SEEDS = 10;
/** Backtests run in parallel per experiment; the experiment CLI already runs 4 at once. */
const DEFAULT_CONCURRENCY = 4;
/** Progress is written at most this often, so a fast run does not hammer the database. */
const PROGRESS_INTERVAL_MS = 1_000;
const EVIDENCE_TOP = 10;
export const PICK_SOURCES = Object.freeze(["manual", "discovery"]);
/** tournament: every eligible method competes. breakout: the Donchian breakout, fitted to the stock. */
export const PICK_STRATEGIES = Object.freeze(["tournament", "breakout"]);
const BREAKOUT_ID = /(^|\/)donchian-breakout$/;
/** Wins per breakout setting across every fit so far; it only breaks ties between equally good settings. */
export const BREAKOUT_PROFILE_KEY = "discovery.breakout_profile";
const LIVE_SESSION = new Set(["draft", "arming", "running", "paused"]);
const DISCOVERY_NOTE = " Found by the daily Discovery hand-off: the stock was chosen on its past year, so judge this session on its forward paper results, not on the backtest.";

function jobStatus(picks) {
  if (picks.some((pick) => ["queued", "selecting", "confirming"].includes(pick.status))) return "running";
  if (picks.every((pick) => pick.status === "failed")) return "failed";
  return picks.some((pick) => pick.status === "failed") ? "partial" : "completed";
}

export function createStrategyPickService({
  repositories,
  algorithms,
  experiments,
  supervisor,
  market,
  loadPlugins,
  accountId,
  enabled = true,
  seeds = DEFAULT_SEEDS,
  lookbackBars = DEFAULT_LOOKBACK_BARS,
  concurrency = DEFAULT_CONCURRENCY,
  idFactory = crypto.randomUUID,
  clock = Date.now,
  logger = console
}) {
  if (!repositories?.strategyPicks || !algorithms || !experiments || !supervisor || !market || typeof loadPlugins !== "function") {
    throw new TypeError("Strategy pick service requires repositories, algorithms, experiments, supervisor, market and loadPlugins.");
  }
  const picks = repositories.strategyPicks;
  let queue = Promise.resolve();

  function assertEnabled() {
    if (!enabled) throw new AppError("STRATEGY_AUTOPICK_DISABLED", "Automatic strategy selection is turned off (STRATEGY_AUTOPICK=0).", 404);
  }

  /** Starts every arm session with bounded parallelism, reporting progress as arms finish. */
  async function runArms(sessions, onProgress) {
    let next = 0;
    let done = 0;
    let failed = 0;
    const running = new Set();
    const worker = async () => {
      while (next < sessions.length) {
        const session = sessions[next++];
        running.add(session.experimentArmId ?? session.name);
        try {
          await supervisor.start(session.id);
        } catch {
          // One arm failing never aborts the rest; the report marks it incomplete.
          failed += 1;
        } finally {
          running.delete(session.experimentArmId ?? session.name);
          done += 1;
          await onProgress({ done, failed, total: sessions.length, current: [...running].slice(0, 4) });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, sessions.length)) }, worker));
  }

  async function runExperiment({ pickId, symbol, phase, methods, pairings, strategyIds, window, onProgress }) {
    const plan = buildExperimentPlan({
      methods,
      plugins: pairings,
      selection: { symbol, range: "AUTO", strategies: strategyIds, controls: "auto", seeds },
      now: clock()
    });
    const created = await experiments.create({
      name: `Auto-pick ${symbol} · ${phase} · ${pickId.slice(0, 8)}`,
      mode: "backtest",
      barInterval: "1day",
      plan,
      windowStart: window.start,
      windowEnd: window.end,
      selection: { autoPick: pickId, phase }
    });
    const experimentId = created.experiment.id;
    if (Array.isArray(created.sessions)) {
      await runArms(created.sessions, (progress) => onProgress?.({ phase, experimentId, ...progress }));
    } else {
      await experiments.start(experimentId);
    }
    const { report } = await experiments.report(experimentId);
    return { experimentId, groups: report.groups };
  }

  async function resolveFallback() {
    for (const id of FALLBACK_STRATEGY_IDS) {
      try {
        const algorithm = await algorithms.get(id);
        if (algorithm.enabled && algorithm.version?.id) return algorithm;
      } catch { /* try the next one */ }
    }
    throw new AppError("STRATEGY_FALLBACK_MISSING", "No buy-and-hold method is installed to fall back to.", 500);
  }

  async function breakoutAlgorithm(methods) {
    const method = (methods ?? []).find((entry) => BREAKOUT_ID.test(entry.id) && (entry.role ?? "strategy") === "strategy" && entry.enabled !== false);
    if (!method) throw new AppError("BREAKOUT_MISSING", "The Donchian breakout strategy is not installed or is disabled.", 404);
    return algorithms.get(method.id);
  }

  async function breakoutProfile() {
    try {
      const raw = (await repositories.settings?.get(BREAKOUT_PROFILE_KEY))?.value;
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  async function learnBreakout(params) {
    if (!repositories.settings?.set) return;
    const profile = recordWin(await breakoutProfile(), params);
    await repositories.settings.set({ key: BREAKOUT_PROFILE_KEY, value: JSON.stringify(profile), updatedAt: clock() });
  }

  /** Fits the breakout to one stock's history; returns a decision shaped like choosePick's. */
  async function breakoutDecision(history, window, evidence) {
    const fit = tuneBreakout({ bars: history.bars, algorithm: breakoutModule, window, profile: await breakoutProfile() });
    evidence.method = "breakout";
    evidence.breakout = {
      ranked: fit.ranked.slice(0, EVIDENCE_TOP),
      holdout: fit.holdout,
      holdSelection: fit.evidence.holdSelection,
      holdHoldout: fit.evidence.holdHoldout,
      tested: fit.evidence.tested,
      confirmed: fit.confirmed
    };
    if (fit.outcome === "selected") await learnBreakout(fit.params);
    return { outcome: fit.outcome, algorithmId: null, params: fit.params ?? {}, reason: fit.reason };
  }

  async function processPick(pick, { startNow, includeUploads, strategy = "tournament" }) {
    const symbol = pick.symbol;
    const update = (changes) => picks.update(pick.id, changes, clock());
    const startedAt = clock();
    const evidenceBase = { progress: { phase: "loading", done: 0, total: 0, failed: 0, current: [], startedAt } };
    await update({ status: "selecting", evidence: evidenceBase });

    const [{ algorithms: methods }, registry] = await Promise.all([algorithms.list(), loadPlugins()]);
    const pairings = indexPairings(registry?.plugins ?? []);
    const { eligible, excluded } = eligibleStrategies(methods, { symbol, pairings, includeUploads });

    const history = await market.getBars(symbol, "3M", { minBars: lookbackBars });
    const window = splitWindow(history?.source === "unavailable" ? [] : history?.bars);
    const evidence = {
      window,
      candidates: eligible.map((method) => method.id),
      excluded,
      ranked: [],
      finalists: [],
      holdout: [],
      historyBars: history?.bars?.length ?? 0,
      timings: {},
      progress: evidenceBase.progress
    };
    let lastWrite = 0;
    const reportProgress = async (progress, status) => {
      evidence.progress = { ...progress, startedAt, updatedAt: clock() };
      const finished = progress.done === progress.total;
      if (!finished && clock() - lastWrite < PROGRESS_INTERVAL_MS) return;
      lastWrite = clock();
      await update({ status, evidence });
    };

    let decision;
    let selectionExperimentId = null;
    let holdoutExperimentId = null;
    const breakout = strategy === "breakout" ? await breakoutAlgorithm(methods) : null;
    if (breakout && window) {
      decision = await breakoutDecision(history, window, evidence);
      if (decision.outcome === "selected") decision = { ...decision, algorithmId: breakout.id };
    } else if (!window) {
      decision = {
        outcome: "fallback",
        algorithmId: null,
        params: {},
        reason: `Only ${evidence.historyBars} daily bars of history — not enough to test strategies honestly, so this ticker holds passively (buy-and-hold).`
      };
    } else if (eligible.length === 0) {
      decision = choosePick({ ranked: [], finalists: [] });
    } else {
      const selectionStarted = clock();
      const selection = await runExperiment({
        pickId: pick.id, symbol, phase: "selection", methods, pairings,
        strategyIds: eligible.map((method) => method.id), window: window.selection,
        onProgress: (progress) => reportProgress(progress, "selecting")
      });
      evidence.timings.selectionMs = clock() - selectionStarted;
      selectionExperimentId = selection.experimentId;
      const ranked = rankGroups(selection.groups);
      const finalists = finalistsOf(ranked);
      evidence.ranked = ranked.slice(0, EVIDENCE_TOP);
      evidence.finalists = finalists.map((entry) => entry.id);
      await update({ status: "confirming", selectionExperimentId, evidence });

      let holdoutGroups = [];
      if (finalists.length > 0) {
        const holdoutStarted = clock();
        const holdout = await runExperiment({
          pickId: pick.id, symbol, phase: "holdout", methods, pairings,
          strategyIds: finalists.map((entry) => entry.id), window: window.holdout,
          onProgress: (progress) => reportProgress(progress, "confirming")
        });
        evidence.timings.holdoutMs = clock() - holdoutStarted;
        holdoutExperimentId = holdout.experimentId;
        holdoutGroups = holdout.groups;
        evidence.holdout = rankGroups(holdoutGroups);
      }
      decision = choosePick({ ranked, finalists, holdoutGroups, window });
    }

    if (pick.source === "discovery") decision = { ...decision, reason: `${decision.reason ?? ""}${DISCOVERY_NOTE}`.trim() };
    const chosen = decision.algorithmId ? await algorithms.get(decision.algorithmId) : await resolveFallback();
    if (!chosen.version?.id) throw new AppError("ALGORITHM_VERSION_NOT_FOUND", `No version is registered for ${chosen.id}.`, 404);
    const params = { ...(chosen.params ?? {}), ...(decision.params ?? {}) };

    let session = await supervisor.create({
      accountId,
      name: `Auto · ${decision.outcome === "fallback" ? "Buy-and-hold (no strategy beat it)" : chosen.name} — ${symbol}`,
      mode: "paper",
      algorithmVersionId: chosen.version.id,
      symbols: [symbol],
      barInterval: pick.barInterval,
      params
    });
    let startError = null;
    if (startNow) {
      try {
        session = await supervisor.start(session.id);
      } catch (cause) {
        startError = cause?.message ?? String(cause);
      }
    }
    evidence.startError = startError;
    evidence.timings.totalMs = clock() - startedAt;
    evidence.progress = { ...evidence.progress, phase: "done" };
    return update({
      status: "completed",
      outcome: decision.outcome,
      algorithmId: chosen.id,
      algorithmVersionId: chosen.version.id,
      params,
      reason: decision.reason,
      selectionExperimentId,
      holdoutExperimentId,
      evidence,
      sessionId: session.id,
      error: startError ? `Session created, but it could not start: ${startError}` : null,
      completedAt: clock()
    });
  }

  async function runJob(rows, options) {
    for (const pick of rows) {
      try {
        await processPick(pick, options);
      } catch (cause) {
        logger?.warn?.(`Strategy auto-pick failed for ${pick.symbol}: ${cause?.message ?? cause}`);
        await picks.update(pick.id, { status: "failed", error: cause?.message ?? String(cause), completedAt: clock() }, clock());
      }
    }
  }

  async function request(input = {}) {
    assertEnabled();
    const symbols = [...new Set((input.symbols ?? []).map((symbol) => String(symbol).trim().toUpperCase()).filter(Boolean))];
    if (symbols.length === 0 || symbols.length > MAX_SYMBOLS_PER_JOB || !symbols.every((symbol) => SYMBOL.test(symbol))) {
      throw new AppError("VALIDATION_ERROR", `Give 1–${MAX_SYMBOLS_PER_JOB} valid symbols.`, 400);
    }
    const source = input.source ?? "manual";
    if (!PICK_SOURCES.includes(source)) throw new AppError("VALIDATION_ERROR", `source must be one of ${PICK_SOURCES.join(", ")}.`, 400);
    const discoveryRunId = source === "discovery" ? input.discoveryRunId ?? null : null;
    const barInterval = input.barInterval ?? "1day";
    if (barInterval !== "1day") throw new AppError("VALIDATION_ERROR", "Automatic strategy selection tests on daily bars; barInterval must be 1day.", 400);
    const jobId = idFactory();
    const createdAt = clock();
    const rows = [];
    for (const symbol of symbols) rows.push(await picks.create({ id: idFactory(), jobId, symbol, barInterval, createdAt, source, discoveryRunId }));
    const strategy = input.strategy ?? "tournament";
    if (!PICK_STRATEGIES.includes(strategy)) throw new AppError("VALIDATION_ERROR", `strategy must be one of ${PICK_STRATEGIES.join(", ")}.`, 400);
    const options = { startNow: input.startNow !== false, includeUploads: input.includeUploads === true, strategy };
    queue = queue.then(() => runJob(rows, options)).catch(() => undefined);
    return getJob(jobId);
  }

  /** Net filled quantity a session holds, from its own order ledger. */
  async function heldQuantity(sessionId) {
    const orders = await supervisor.getOrders(sessionId);
    let qty = 0;
    for (const order of orders) {
      const filled = (order.fills ?? []).reduce((sum, fill) => sum + Number(fill.qty ?? 0), 0);
      qty += order.side === "sell" ? -filled : filled;
    }
    return Math.abs(qty) < 1e-9 ? 0 : qty;
  }

  /**
   * The weekly re-fit. Each live breakout session from the Discovery hand-off is fitted
   * again on its newest bars. When it holds no position and a new setting clearly tests
   * better than its current one on the same fresh holdout, it is stopped and replaced by
   * a session with the new setting; the pick row follows the new session. A session in
   * a trade is never touched; it is looked at again next week.
   */
  async function retuneOne(pick) {
    const row = { symbol: pick.symbol, pickId: pick.id, sessionId: pick.sessionId, from: paramsKey(pick.paramsJson ?? {}) };
    // supervisor.get returns { session, metrics }.
    const session = (await supervisor.get(pick.sessionId).catch(() => null))?.session ?? null;
    if (!session || !LIVE_SESSION.has(session.status)) return { ...row, action: "skipped", why: "session not live" };
    if ((await heldQuantity(pick.sessionId)) !== 0) return { ...row, action: "kept", why: "in a position" };
    const history = await market.getBars(pick.symbol, "3M", { minBars: lookbackBars });
    const window = splitWindow(history?.source === "unavailable" ? [] : history?.bars);
    if (!window) return { ...row, action: "kept", why: "not enough history" };
    const fit = tuneBreakout({ bars: history.bars, algorithm: breakoutModule, window, profile: await breakoutProfile() });
    const current = testSetting({ bars: history.bars, algorithm: breakoutModule, params: { ...pick.paramsJson }, window: window.holdout });
    if (fit.outcome !== "selected" || !shouldRetune({ current, candidate: fit.confirmed })) {
      return { ...row, action: "kept", why: fit.outcome === "selected" ? "no clearly better setting" : "no setting made money on the holdout", currentSharpe: current?.sharpe ?? null };
    }
    const algorithm = await algorithms.get(pick.algorithmId);
    const params = { ...(algorithm.params ?? {}), ...fit.params };
    await supervisor.stop(pick.sessionId);
    let next = await supervisor.create({
      accountId,
      name: `Auto · ${algorithm.name} — ${pick.symbol}`,
      mode: "paper",
      algorithmVersionId: algorithm.version.id,
      symbols: [pick.symbol],
      barInterval: pick.barInterval,
      params
    });
    next = await supervisor.start(next.id);
    await learnBreakout(fit.params);
    const evidence = pick.evidenceJson ?? {};
    const retunes = [...(evidence.retunes ?? []), { at: clock(), from: row.from, to: paramsKey(fit.params), oldSessionId: pick.sessionId, sessionId: next.id, currentSharpe: current?.sharpe ?? null, newSharpe: fit.confirmed.sharpe }];
    await picks.update(pick.id, { sessionId: next.id, params, algorithmVersionId: algorithm.version.id, reason: `Re-fitted ${new Date(clock()).toISOString().slice(0, 10)}. ${fit.reason}`, evidence: { ...evidence, retunes, breakout: { ...(evidence.breakout ?? {}), confirmed: fit.confirmed } } }, clock());
    return { ...row, action: "retuned", to: paramsKey(fit.params), sessionId: next.id };
  }

  async function retuneBreakout() {
    const rows = (await picks.list({ limit: 250 })).filter((pick) =>
      pick.source === "discovery" && pick.status === "completed" && pick.outcome === "selected" && pick.sessionId && BREAKOUT_ID.test(pick.algorithmId ?? "")
    );
    const work = async () => {
      const results = [];
      for (const pick of rows) {
        try {
          results.push(await retuneOne(pick));
        } catch (cause) {
          results.push({ symbol: pick.symbol, pickId: pick.id, action: "failed", why: cause?.message ?? String(cause) });
        }
      }
      return results;
    };
    const run = queue.then(work);
    queue = run.catch(() => undefined);
    const results = await run;
    const count = (action) => results.filter((entry) => entry.action === action).length;
    const summary = { checked: results.length, retuned: count("retuned"), kept: count("kept"), skipped: count("skipped"), failed: count("failed"), results };
    await repositories.audit?.append?.({ id: `breakout-retune-${clock()}`, at: clock(), actor: "scheduler", action: "breakout_retune", entity: "strategy_picks", entityId: null, detail: summary });
    return summary;
  }

  async function getJob(jobId) {
    const rows = await picks.listByJob(jobId);
    if (rows.length === 0) throw new AppError("STRATEGY_PICK_NOT_FOUND", `Unknown pick job: ${jobId}`, 404);
    return Object.freeze({ jobId, status: jobStatus(rows), picks: Object.freeze(rows) });
  }

  return Object.freeze({
    enabled,
    request,
    getJob,
    retuneBreakout,
    list: (options) => picks.list(options),
    /** Symbols with a pick in flight or a live paper session from an earlier pick. */
    openSymbols: () => picks.openSymbols(),
    /** Jobs with work still running, newest first, so a page reload can pick the display back up. */
    async active() {
      const recent = await picks.list({ limit: 100 });
      const jobIds = [...new Set(recent.filter((pick) => ["queued", "selecting", "confirming"].includes(pick.status)).map((pick) => pick.jobId))];
      return Promise.all(jobIds.map((jobId) => getJob(jobId)));
    },
    getBySession: async (sessionId) => {
      const pick = await picks.getBySession(sessionId);
      if (!pick) throw new AppError("STRATEGY_PICK_NOT_FOUND", `No automatic pick created session ${sessionId}.`, 404);
      return pick;
    },
    recover: () => picks.failUnfinished({ at: clock(), error: "Interrupted by a server restart before the pick finished." }),
    /** Resolves once every queued job has finished. For tests and graceful shutdown. */
    drain: () => queue
  });
}
