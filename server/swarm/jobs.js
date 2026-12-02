/**
 * The swarm's daily jobs, run by the scheduler's leader on each tick:
 *
 *   10:00 ET  Discovery run (opt-in: swarm.discovery_schedule)
 *   10:00–15:30 ET  once today's Discovery run has completed, its top picks go to
 *             automatic strategy selection and paper trading (opt-in: discovery.autotrade_enabled)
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
import { isTradingDate, nyDate, nyMinutes } from "./calendar.js";

export const AUTOMATION_SETTINGS = Object.freeze({
  discoverySchedule: "swarm.discovery_schedule",
  review: "swarm.review_enabled",
  discoveryPreset: "swarm.discovery_preset",
  autotrade: "discovery.autotrade_enabled",
  autotradeMix: "discovery.autotrade_mix",
  autotradeMaxOpen: "discovery.autotrade_max_open"
});
const BOOLEAN_SETTINGS = new Set(["discoverySchedule", "review", "autotrade"]);
export const AUTOTRADE_MAX_OPEN_LIMIT = 100;
export const DISCOVERY_AT = 10 * 60;
export const SNAPSHOT_AT = 16 * 60 + 10;
export const REVIEW_AT = 16 * 60 + 30;
const CLOSE = 16 * 60;
/** No new paper sessions are handed off after this; a late run waits for the next trading day. */
export const AUTOTRADE_UNTIL = 15 * 60 + 30;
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
      autotradeMaxOpen: validMaxOpen(await read(AUTOMATION_SETTINGS.autotradeMaxOpen)) ?? AUTOTRADE_DEFAULTS.maxOpen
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

  /**
   * Today's newest completed Discovery run (scheduled or manual), or null while
   * one is still running or none has completed today. A failed run is never
   * used and never claims the day, so a manual re-run can still be handed off.
   */
  async function todaysCompletedRun(date) {
    const today = (await repositories.discovery.listRuns(20)).filter((run) => nyDate(Number(run.createdAt)) === date);
    if (today.some((run) => run.status === "running")) return null;
    return today
      .filter((run) => run.status === "completed")
      .sort((a, b) => Number(b.completedAt) - Number(a.completedAt))[0] ?? null;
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
      ? await strategyPicks.request({ symbols, startNow: true, source: "discovery", discoveryRunId: run.id })
      : null;
    const detail = {
      runId: run.id,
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
    if (!isTradingDate(date)) return null;
    const minutes = nyMinutes(at);
    const settings = await automation();
    const done = [];

    if (settings.discoverySchedule && minutes >= DISCOVERY_AT && minutes < CLOSE) {
      const outcome = await once("discovery", date, async () => {
        const preset = PRESETS.find((entry) => entry.id === settings.discoveryPreset);
        const run = await discovery.startRun(preset.params);
        return { runId: run.id, preset: preset.id };
      });
      if (outcome) done.push(outcome);
    }

    if (settings.autotrade && strategyPicks?.enabled && minutes >= DISCOVERY_AT && minutes < AUTOTRADE_UNTIL) {
      const run = await todaysCompletedRun(date);
      if (run) {
        const outcome = await once("discovery_autotrade", date, () => handOff(run, settings));
        if (outcome) done.push(outcome);
      }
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
