import assert from "node:assert/strict";
import test from "node:test";

import { nyInstant } from "../../server/swarm/calendar.js";
import { experimentHarness } from "./experiment-fixture.js";

const FRI = "2026-11-27";
const MON = "2026-11-30";

/** A strategy-pick service stand-in that records hand-offs and reports configurable open symbols. */
function fakePicks({ open = [], enabled = true } = {}) {
  const calls = [];
  return {
    enabled,
    calls,
    open,
    async openSymbols() { return this.open; },
    async request(input) { calls.push(input); return { jobId: `job-${calls.length}`, status: "running", picks: [] }; }
  };
}

const candidate = (symbol, growth, hold) => ({
  symbol, metrics: { price: 20 }, fundamentals: null,
  scores: { growth: { score: growth }, hold: { score: hold } }
});

/** 12 growth-ranked names G01..G12 and 12 hold-ranked names H01..H12; growth and hold never overlap. */
const CANDIDATES = [
  ...Array.from({ length: 12 }, (_, i) => candidate(`G${String(i + 1).padStart(2, "0")}`, 99 - i, 10)),
  ...Array.from({ length: 12 }, (_, i) => candidate(`H${String(i + 1).padStart(2, "0")}`, 5, 99 - i))
];

async function seedRun(h, { id, date, status = "completed", hour = 10, minute = 5 }) {
  await h.repositories.discovery.createRun({ id, params: {}, createdAt: nyInstant(date, hour, minute - 5) });
  if (status === "running") return;
  if (status === "completed") await h.repositories.discovery.insertCandidates(id, CANDIDATES);
  await h.repositories.discovery.finishRun(id, { status, stats: {}, error: status === "failed" ? "boom" : null, completedAt: nyInstant(date, hour, minute) });
}

const handoffs = (ran) => (ran ?? []).filter((entry) => entry.job === "discovery_autotrade");

test("off by default; once switched on it hands today's top 5 growth + top 5 hold to strategy picking, once a day", async (t) => {
  const picks = fakePicks();
  const h = await experimentHarness(t, { now: nyInstant(FRI, 10, 30), strategyPicks: picks });
  await seedRun(h, { id: "run-fri", date: FRI });
  await h.jobs.tick(h.state.now);
  assert.equal(picks.calls.length, 0, "off by default");

  const settings = await h.jobs.setAutomation({ autotrade: true });
  assert.equal(settings.autotrade, true);
  assert.equal(settings.discoverySchedule, true, "autotrade needs the daily run, so it switches that on too");
  assert.equal(settings.autotradeMix, "growth5_hold5");
  assert.equal(settings.autotradeMaxOpen, 30);

  const ran = await h.jobs.tick(h.state.now);
  assert.equal(picks.calls.length, 1);
  assert.deepEqual(picks.calls[0].symbols, ["G01", "G02", "G03", "G04", "G05", "H01", "H02", "H03", "H04", "H05"]);
  assert.equal(picks.calls[0].source, "discovery");
  assert.equal(picks.calls[0].discoveryRunId, "run-fri");
  assert.equal(picks.calls[0].startNow, true);
  assert.equal(handoffs(ran)[0].status, "completed");

  h.state.now = nyInstant(FRI, 11, 0);
  await h.jobs.tick(h.state.now);
  assert.equal(picks.calls.length, 1, "a second tick the same day does nothing");

  const [job] = (await h.repositories.swarmExperiments.listJobRuns(10)).filter((row) => row.job === "discovery_autotrade");
  assert.deepEqual([job.slot, job.status, job.detailJson.runId, job.detailJson.jobId, job.detailJson.symbols.length], [FRI, "completed", "run-fri", "job-1", 10]);
  const audit = await h.client.query("SELECT action FROM audit_log WHERE action = 'discovery_autotrade'");
  assert.equal(audit.length, 1);
});

test("waits for the due day's run to finish; never uses an older day's run or a failed run; hands off after the close too", async (t) => {
  const picks = fakePicks();
  const h = await experimentHarness(t, { now: nyInstant(MON, 10, 30), strategyPicks: picks });
  await h.jobs.setAutomation({ autotrade: true });
  await seedRun(h, { id: "run-fri", date: FRI });

  await h.jobs.tick(h.state.now);
  assert.equal(picks.calls.length, 0, "Friday's run is not Monday's");


  await seedRun(h, { id: "run-mon-failed", date: MON, status: "failed", minute: 8 });
  h.state.now = nyInstant(MON, 10, 40);
  await h.jobs.tick(h.state.now);
  assert.equal(picks.calls.length, 0, "a failed run hands nothing off");

  await seedRun(h, { id: "run-mon", date: MON, status: "running", hour: 11, minute: 5 });
  h.state.now = nyInstant(MON, 11, 10);
  await h.jobs.tick(h.state.now);
  assert.equal(picks.calls.length, 0, "a run still in progress is waited for");

  await h.repositories.discovery.insertCandidates("run-mon", CANDIDATES);
  await h.repositories.discovery.finishRun("run-mon", { status: "completed", stats: {}, completedAt: nyInstant(MON, 15, 35) });
  h.state.now = nyInstant(MON, 15, 40);
  await h.jobs.tick(h.state.now);
  assert.equal(picks.calls.length, 1, "a late run still hands off; the sessions wait for the next open");
  assert.equal(picks.calls[0].discoveryRunId, "run-mon");
  assert.equal(picks.calls[0].strategy, "breakout", "breakout is the default strategy");

  const late = fakePicks();
  const h2 = await experimentHarness(t, { now: nyInstant("2026-12-01", 10, 20), strategyPicks: late });
  await h2.jobs.setAutomation({ autotrade: true });
  await seedRun(h2, { id: "run-tue-failed", date: "2026-12-01", minute: 10 });
  await h2.client.execute("UPDATE discovery_runs SET status = 'failed' WHERE id = 'run-tue-failed'");
  await h2.jobs.tick(h2.state.now);
  assert.equal(late.calls.length, 0);
  // A failure never claims the day, so a manual re-run later still triggers the hand-off.
  await seedRun(h2, { id: "run-tue", date: "2026-12-01", minute: 50 });
  h2.state.now = nyInstant("2026-12-01", 11, 0);
  await h2.jobs.tick(h2.state.now);
  assert.equal(late.calls.length, 1);
  assert.equal(late.calls[0].discoveryRunId, "run-tue");
});

test("already-open symbols are skipped and the open-session cap is respected; a full cap claims the day with nothing handed off", async (t) => {
  const open = ["G01", "H02", ...Array.from({ length: 25 }, (_, i) => `OLD${i}`)];
  const picks = fakePicks({ open });
  const h = await experimentHarness(t, { now: nyInstant(FRI, 10, 30), strategyPicks: picks });
  await h.jobs.setAutomation({ autotrade: true });
  await seedRun(h, { id: "run-fri", date: FRI });
  await h.jobs.tick(h.state.now);
  assert.deepEqual(picks.calls[0].symbols, ["G02", "G03", "G04"], "27 open of 30 leaves 3 places");
  const [job] = (await h.repositories.swarmExperiments.listJobRuns(10)).filter((row) => row.job === "discovery_autotrade");
  const reasons = Object.groupBy(job.detailJson.skipped, (entry) => entry.reason);
  assert.deepEqual(reasons.already_open.map((entry) => entry.symbol), ["G01", "H02"]);
  assert.equal(reasons.cap.length, 7);

  const full = fakePicks({ open: Array.from({ length: 30 }, (_, i) => `OLD${i}`) });
  const h2 = await experimentHarness(t, { now: nyInstant(FRI, 10, 30), strategyPicks: full });
  await h2.jobs.setAutomation({ autotrade: true, autotradeMix: "hold10", autotradeMaxOpen: 30 });
  await seedRun(h2, { id: "run-fri", date: FRI });
  const ran = await h2.jobs.tick(h2.state.now);
  assert.equal(full.calls.length, 0);
  assert.equal(handoffs(ran)[0].detail.jobId, null);
  assert.equal(handoffs(ran)[0].detail.skipped.length, 10);
});

test("mix and cap settings are validated; a disabled strategy-pick service never claims the day", async (t) => {
  const picks = fakePicks({ enabled: false });
  const h = await experimentHarness(t, { now: nyInstant(FRI, 10, 30), strategyPicks: picks });
  const kept = await h.jobs.setAutomation({ autotrade: true, autotradeMix: "bogus", autotradeMaxOpen: 0 });
  assert.equal(kept.autotradeMix, "growth5_hold5");
  assert.equal(kept.autotradeMaxOpen, 30);
  assert.equal((await h.jobs.setAutomation({ autotradeMix: "hold10", autotradeMaxOpen: 12 })).autotradeMaxOpen, 12);
  await seedRun(h, { id: "run-fri", date: FRI });
  await h.jobs.tick(h.state.now);
  assert.equal(picks.calls.length, 0);
  assert.equal((await h.repositories.swarmExperiments.listJobRuns(10)).filter((row) => row.job === "discovery_autotrade").length, 0);
});

test("a missed day is caught up before the next open, and the strategy setting is passed through", async (t) => {
  const picks = fakePicks();
  const h = await experimentHarness(t, { now: nyInstant("2026-11-28", 9, 0), strategyPicks: picks });
  await h.jobs.setAutomation({ autotrade: true, autotradeStrategy: "tournament" });
  await seedRun(h, { id: "run-fri", date: FRI });
  await h.jobs.tick(h.state.now);
  assert.equal(picks.calls.length, 1, "Saturday hands off Friday's run, which the server was down for");
  assert.equal(picks.calls[0].strategy, "tournament");
  assert.equal((await h.jobs.setAutomation({ autotradeStrategy: "bogus" })).autotradeStrategy, "tournament", "an unknown strategy is ignored");
  h.state.now = nyInstant(MON, 9, 30);
  await h.jobs.tick(h.state.now);
  assert.equal(picks.calls.length, 1, "Friday is not handed off twice");
});

test("a failed Discovery run is retried after 20 minutes, at most three times a day", async (t) => {
  const h = await experimentHarness(t, { now: nyInstant(FRI, 10, 1) });
  await h.jobs.setAutomation({ discoverySchedule: true });
  await h.jobs.tick(h.state.now);
  assert.equal(h.discoveryCalls.length, 1);
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const runId = `run-${attempt}`;
    await h.repositories.discovery.createRun({ id: runId, params: {}, createdAt: h.discoveryCalls[attempt - 1].at });
    await h.repositories.discovery.finishRun(runId, { status: "failed", stats: {}, error: "provider down", completedAt: h.state.now });
    h.state.now += 10 * 60_000;
    await h.jobs.tick(h.state.now);
    const waited = h.discoveryCalls.length;
    h.state.now += 11 * 60_000;
    await h.jobs.tick(h.state.now);
    assert.equal(waited, attempt, "not before 20 minutes");
    assert.equal(h.discoveryCalls.length, Math.min(attempt + 1, 4), attempt < 4 ? `retry ${attempt}` : "no fourth retry");
  }
  const slots = (await h.repositories.swarmExperiments.listJobRuns(10)).filter((row) => row.job === "discovery").map((row) => row.slot).sort();
  assert.deepEqual(slots, [FRI, `${FRI}#retry1`, `${FRI}#retry2`, `${FRI}#retry3`]);
});

test("the weekly breakout re-fit runs once a week after 10:30 ET, only in breakout mode", async (t) => {
  const picks = fakePicks();
  let retunes = 0;
  picks.retuneBreakout = async () => { retunes += 1; return { checked: 2, retuned: 1, kept: 1 }; };
  const h = await experimentHarness(t, { now: nyInstant(MON, 10, 20), strategyPicks: picks });
  await h.jobs.setAutomation({ autotrade: true });
  await h.jobs.tick(h.state.now);
  assert.equal(retunes, 0, "not before 10:30");
  for (const [date, hour] of [[MON, 11], [MON, 15], ["2026-12-01", 11], ["2026-12-04", 11]]) {
    h.state.now = nyInstant(date, hour, 0);
    await h.jobs.tick(h.state.now);
  }
  assert.equal(retunes, 1, "once for the week");
  h.state.now = nyInstant("2026-12-07", 11, 0);
  await h.jobs.tick(h.state.now);
  assert.equal(retunes, 2, "again the next week");
  await h.jobs.setAutomation({ autotradeStrategy: "tournament" });
  h.state.now = nyInstant("2026-12-14", 11, 0);
  await h.jobs.tick(h.state.now);
  assert.equal(retunes, 2, "the tournament mode has nothing to re-fit");
});
