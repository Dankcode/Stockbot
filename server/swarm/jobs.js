/**
 * The swarm's daily jobs, run by the scheduler's leader on each tick:
 *
 *   10:00 ET  Discovery run (opt-in: swarm.discovery_schedule). A failed run is
 *             retried up to DISCOVERY_RETRIES times. A day the server was down for is
 *             caught up the next time it runs (before the next day's 10:00).
 *   after it  once that run has completed, its top picks go to automatic strategy
 *             selection and paper trading (opt-in: discovery.autotrade_enabled). A
 *             session started after the close waits for the next open.
 *   weekly    open breakout sessions with no position are re-fitted on the newest
 *             bars and restarted when the new parameters clearly test better
 *   session   control arms buy their missing legs once; retired arms are sold to cash
 *   16:10 ET  equity snapshot of every arm + SPY/QQQ closes
 *   16:30 ET  review (opt-in: swarm.review_enabled), once snapshots are in
 *
 * Trading days only (NYSE calendar). Each once-a-day job is claimed in
 * swarm_job_runs, so two processes or a restart never run it twice.
 */
import { AUTOTRADE_DEFAULTS, AUTOTRADE_MIXES, chooseAutotradeSymbols } from "../discovery/autotrade.js";
import { PRESETS } from "../discovery/screen.js";
import { marketSession } from "../risk/market-hours.js";
import { isTradingDate, nyDate, nyInstant, nyMinutes, nextTradingDate, previousTradingDate } from "./calendar.js";

export const AUTOMATION_SETTINGS = Object.freeze({
  discoverySchedule: "swarm.discovery_schedule",
  review: "swarm.review_enabled",
  discoveryPreset: "swarm.discovery_preset",
  autotrade: "discovery.autotrade_enabled",
  autotradeMix: "discovery.autotrade_mix",
  autotradeMaxOpen: "discovery.autotrade_max_open",
  autotradeStrategy: "discovery.autotrade_strategy"
});
/** breakout: every pick trades the Donchian breakout with parameters fitted to that stock. tournament: every installed method competes. */
export const AUTOTRADE_STRATEGIES = Object.freeze(["breakout", "tournament"]);
export const DEFAULT_AUTOTRADE_STRATEGY = "breakout";
export const DISCOVERY_RETRIES = 3;
const DISCOVERY_RETRY_AFTER_MS = 20 * 60_000;
/** Weekly re-fit of open breakout sessions, on the week's first trading day after this time. */
export const RETUNE_AT = 10 * 60 + 30;
const BOOLEAN_SETTINGS = new Set(["discoverySchedule", "review", "autotrade"]);
export const AUTOTRADE_MAX_OPEN_LIMIT = 100;
export const DISCOVERY_AT = 10 * 60;
export const SNAPSHOT_AT = 16 * 60 + 10;
export const REVIEW_AT = 16 * 60 + 30;

/**
 * The trading date whose Discovery run and hand-off are due at `at`: today once it is
 * a trading day past 10:00 ET, otherwise the trading day before. Keyed this way, a
 * server that was off at 10:00 ET catches the day up when it next runs.
 */
export function dueTradingDate(at) {
  const today = nyDate(at);
  return isTradingDate(today) && nyMinutes(at) >= DISCOVERY_AT ? today : previousTradingDate(today);
}

/** ISO-like week key of a New York date ("2026-W50"), for once-a-week jobs. */
export function weekKey(date) {
  const [year, month, day] = date.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  const weekday = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - weekday);
  const first = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  return `${utc.getUTCFullYear()}-W${String(Math.ceil(((utc - first) / 86_400_000 + 1) / 7)).padStart(2, "0")}`;
}
/** How deep into each ranked list the hand-off looks (enough to skip open symbols and still fill 10). */
const AUTOTRADE_DEPTH = 60;

function validMaxOpen(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= AUTOTRADE_MAX_OPEN_LIMIT ? number : null;
}
const SNAPSHOT_RETRY_MS = 15 * 60_000;

export function createSwarmJobs({ repositories, experiments, review, discovery, strategyPicks = null, clock = () => Date.now(), logger = console }) {
  const repo = repositories.swarmExperiments;
  const lastSnapshotAttempt = new Map();

  async function automation() {
    const read = async (key) => (await repositories.settings.get(key))?.value ?? null;
    const preset = await read(AUTOMATION_SETTINGS.discoveryPreset);
    return {
      discoverySchedule: (await read(AUTOMATION_SETTINGS.discoverySchedule)) === "true",
      review: (await read(AUTOMATION_SETTINGS.review)) === "true",
      discoveryPreset: PRESETS.some((entry) => entry.id === preset) ? preset : "balanced",
      autotrade: (await read(AUTOMATION_SETTINGS.autotrade)) === "true",
      autotradeMix: AUTOTRADE_MIXES.includes(await read(AUTOMATION_SETTINGS.autotradeMix)) ? await read(AUTOMATION_SETTINGS.autotradeMix) : AUTOTRADE_DEFAULTS.mix,
      autotradeMaxOpen: validMaxOpen(await read(AUTOMATION_SETTINGS.autotradeMaxOpen)) ?? AUTOTRADE_DEFAULTS.maxOpen,
      autotradeStrategy: AUTOTRADE_STRATEGIES.includes(await read(AUTOMATION_SETTINGS.autotradeStrategy)) ? await read(AUTOMATION_SETTINGS.autotradeStrategy) : DEFAULT_AUTOTRADE_STRATEGY
    };
  }

  async function setAutomation(changes, actor = "operator") {
    const at = clock();
    // Automatic paper trading needs the daily Discovery run, so switching it on switches that on too.
    const wanted = changes.autotrade === true ? { ...changes, discoverySchedule: true } : changes;
    for (const [field, key] of Object.entries(AUTOMATION_SETTINGS)) {
      if (wanted[field] === undefined) continue;
      if (field === "discoveryPreset" && !PRESETS.some((entry) => entry.id === wanted[field])) continue;
      if (field === "autotradeMix" && !AUTOTRADE_MIXES.includes(wanted[field])) continue;
      if (field === "autotradeMaxOpen" && validMaxOpen(wanted[field]) === null) continue;
      if (field === "autotradeStrategy" && !AUTOTRADE_STRATEGIES.includes(wanted[field])) continue;
      const value = BOOLEAN_SETTINGS.has(field) ? (wanted[field] ? "true" : "false") : String(wanted[field]);
      await repositories.settings.set({ key, value, updatedAt: at });
    }
    const current = await automation();
    await repositories.audit.append({ id: `automation-${at}`, at, actor, action: "swarm_automation_set", entity: "swarm", entityId: null, detail: current });
    return current;
  }

  /** Claims (job, slot) once; runs `work`; records completed/failed with its detail. Returns null when already claimed. */
  async function once(job, slot, work) {
    if (!(await repo.claimJob({ job, slot, at: clock() }))) return null;
    try {
      const detail = await work();
      await repo.finishJob({ job, slot, status: "completed", detail: detail ?? {}, at: clock() });
      return { job, slot, status: "completed", detail };
    } catch (error) {
      logger.error?.(`Swarm job ${job} ${slot} failed:`, error);
      await repo.finishJob({ job, slot, status: "failed", detail: { error: error.message, code: error.code ?? null }, at: clock() });
      return { job, slot, status: "failed", error: error.message };
    }
  }

  async function missingSnapshots(arms, date) {
    const missing = [];
    for (const arm of arms) {
      if (date < arm.startDate) continue;
      const snapshots = await repo.listSnapshots(arm.id);
      if (snapshots.at(-1)?.date !== date) missing.push(arm);
    }
    return missing;
  }

  /** Discovery runs (scheduled or manual) that belong to a due trading date: started from its 10:00 ET up to the next trading day's. */
  async function runsFor(date) {
    const from = nyInstant(date, 10, 0);
    const until = nyInstant(nextTradingDate(date), 10, 0);
    return (await repositories.discovery.listRuns(30)).filter((run) => Number(run.createdAt) >= from && Number(run.createdAt) < until);
  }

  /**
   * The due date's newest completed run, or null while one is still running or none
   * has completed. A failed run is never used and never claims the day, so a retry or
   * a manual re-run can still be handed off.
   */
  async function completedRunFor(date) {
    const runs = await runsFor(date);
    if (runs.some((run) => run.status === "running")) return null;
    return runs
      .filter((run) => run.status === "completed")
      .sort((a, b) => Number(b.completedAt) - Number(a.completedAt))[0] ?? null;
  }

  async function startDiscovery(settings, extra = {}) {
    const preset = PRESETS.find((entry) => entry.id === settings.discoveryPreset);
    const run = await discovery.startRun(preset.params);
    return { runId: run.id, preset: preset.id, ...extra };
  }

  /** A failed run is retried once DISCOVERY_RETRY_AFTER_MS has passed, at most DISCOVERY_RETRIES times a day. */
  async function retryDiscovery(date, settings, at) {
    const runs = await runsFor(date);
    if (runs.some((run) => run.status === "running" || run.status === "completed")) return null;
    const failed = runs.filter((run) => run.status === "failed").sort((a, b) => Number(b.completedAt ?? b.createdAt) - Number(a.completedAt ?? a.createdAt));
    if (!failed.length || failed.length > DISCOVERY_RETRIES) return null;
    if (at - Number(failed[0].completedAt ?? failed[0].createdAt) < DISCOVERY_RETRY_AFTER_MS) return null;
    return once("discovery", `${date}#retry${failed.length}`, () => startDiscovery(settings, { retryOf: failed[0].id, error: failed[0].error ?? null }));
  }

  /** Picks today's symbols and starts strategy selection + paper sessions for them. */
  async function handOff(run, settings) {
    const [openSymbols, growth, hold] = await Promise.all([
      strategyPicks.openSymbols(),
      repositories.discovery.listCandidates(run.id, { lens: "growth", limit: AUTOTRADE_DEPTH }),
      repositories.discovery.listCandidates(run.id, { lens: "hold", limit: AUTOTRADE_DEPTH })
    ]);
    const choice = chooseAutotradeSymbols({
      growth, hold, mix: settings.autotradeMix, total: AUTOTRADE_DEFAULTS.total, maxOpen: settings.autotradeMaxOpen, openSymbols
    });
    const symbols = choice.symbols.map((entry) => entry.symbol);
    const job = symbols.length
      ? await strategyPicks.request({ symbols, startNow: true, source: "discovery", discoveryRunId: run.id, strategy: settings.autotradeStrategy })
      : null;
    const detail = {
      runId: run.id,
      strategy: settings.autotradeStrategy,
      mix: settings.autotradeMix,
      maxOpen: settings.autotradeMaxOpen,
      openBefore: openSymbols.length,
      jobId: job?.jobId ?? null,
      symbols: choice.symbols,
      skipped: choice.skipped
    };
    await repositories.audit.append({
      id: `discovery-autotrade-${run.id}-${clock()}`, at: clock(), actor: "scheduler", action: "discovery_autotrade", entity: "discovery_run", entityId: run.id, detail
    });
    return detail;
  }

  async function tick(at = clock()) {
    const date = nyDate(at);
    const minutes = nyMinutes(at);
    const settings = await automation();
    const done = [];
    const due = dueTradingDate(at);

    if (settings.discoverySchedule) {
      const outcome = (await once("discovery", due, () => startDiscovery(settings, due === date ? {} : { catchUp: true }))) ?? await retryDiscovery(due, settings, at);
      if (outcome) done.push(outcome);
    }

    if (settings.autotrade && strategyPicks?.enabled) {
      const run = await completedRunFor(due);
      if (run) {
        const outcome = await once("discovery_autotrade", due, () => handOff(run, settings));
        if (outcome) done.push(outcome);
      }
    }

    if (!isTradingDate(date)) return done.length ? done : null;

    if (settings.autotrade && settings.autotradeStrategy === "breakout" && strategyPicks?.enabled && typeof strategyPicks.retuneBreakout === "function" && minutes >= RETUNE_AT) {
      const outcome = await once("breakout_retune", weekKey(date), () => strategyPicks.retuneBreakout());
      if (outcome) done.push(outcome);
    }

    const active = await repo.listExperiments({ status: "active" });
    for (const experiment of active) {
      const arms = await repo.listArms(experiment.id);
      if (marketSession("SPY", at).open) {
        for (const arm of arms) {
          if (arm.kind === "control" && arm.status === "active") {
            const legs = await experiments.ensureControl(arm, at);
            if (legs.length) done.push({ job: "control", arm: arm.label, legs });
          }
          if (arm.status === "retired") {
            const sold = await experiments.liquidateRetired(arm, at);
            if (sold) done.push({ job: "liquidate", arm: arm.label, closed: sold.closed.length, failed: sold.failed.length });
          }
        }
      }
      if (minutes >= SNAPSHOT_AT) {
        const missing = await missingSnapshots(arms, date);
        const key = `${experiment.id}:${date}`;
        if (missing.length && !(at - (lastSnapshotAttempt.get(key) ?? 0) < SNAPSHOT_RETRY_MS)) {
          lastSnapshotAttempt.set(key, at);
          const benchmarks = await experiments.recordBenchmarks(date, at).catch((error) => ({ error: error.message }));
          const results = [];
          for (const arm of missing) results.push({ arm: arm.label, ok: await experiments.snapshot(arm, date, at).catch(() => false) });
          done.push({ job: "snapshot", experiment: experiment.name, benchmarks, results });
        }
        if (settings.review && minutes >= REVIEW_AT && !(await missingSnapshots(arms, date)).length) {
          const outcome = await once(`review:${experiment.id}`, date, async () => {
            const result = await review.run(experiment.id, date);
            return { reviewed: result.reviewed ?? false, tradingDays: result.tradingDays, createdArm: result.createdArm?.label ?? null, retired: (result.verdicts ?? []).filter((row) => row.action?.startsWith("retired")).map((row) => row.label) };
          });
          if (outcome) done.push(outcome);
        }
      }
    }
    return done.length ? done : null;
  }

  return Object.freeze({ tick, automation, setAutomation });
}
