#!/usr/bin/env node
/**
 * End-to-end check of the daily automation — SYNTHETIC DATA, NOT MARKET DATA.
 *
 * Boots the real API (migrations, routes, auth, scheduler jobs, discovery service,
 * strategy-pick service, supervisor, paper broker) against a scratch database, with
 * only the network edges replaced: the market provider and the Discovery listing
 * sources. Then walks the automation the way production does:
 *
 *   1. switch daily auto-trade on through the HTTP API (needs the token)
 *   2. one scheduler pass: the due day's Discovery run starts
 *   3. wait for it to finish
 *   4. one scheduler pass: its top picks are handed to strategy selection
 *   5. breakout fitting runs per stock and paper sessions start
 *   6. the weekly re-fit pass runs
 *
 * It exits non-zero if any step does not happen.
 *
 *   node scripts/dev/autotrade-e2e.js
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const directory = await mkdtemp(join(tmpdir(), "stockbot-e2e-"));
process.env.DATABASE_URL = pathToFileURL(join(directory, "stockbot.db")).href;
process.env.STOCKBOT_API_TOKEN = "e2e-operator-token-that-is-at-least-32-characters";
process.env.SWARM_SCHEDULER = "0"; // passes are driven by hand below, not by the timer
process.env.PORT = "4999"; // unused: the script listens on a random port

const { createStockbot } = await import("../../server/bootstrap.js");
const { createSyntheticMarket } = await import("./integration-server.js");
const { fakeSources } = await import("../../test/discovery/fixtures.js");

const sources = fakeSources();
const synthetic = createSyntheticMarket();
const listings = new Map((await sources.stockAssets()).map((asset) => [asset.symbol, asset]));
const DRIFT = { GROW: 0.003, STDY: 0.0012, SLOW: -0.003 };
/** Two years of seeded daily bars ending today: a drift, noise and a slow swing, so channels break. */
function dailyBars(symbol) {
  let state = [...symbol].reduce((sum, char) => sum * 31 + char.charCodeAt(0), 7) >>> 0;
  const rand = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296; };
  const day = 86_400_000;
  const end = Math.floor(Date.now() / day) * day;
  let close = 40;
  return Array.from({ length: 520 }, (_, index) => {
    const open = close;
    close = Math.max(1, open * (1 + (DRIFT[symbol] ?? 0.001) + (rand() - 0.5) * 0.03 + Math.sin(index / 9) * 0.004));
    return { time: end - (519 - index) * day, open, high: Math.max(open, close) * 1.004, low: Math.min(open, close) * 0.996, close, volume: 2_000_000 };
  });
}
// Discovery's stocks are not in the synthetic market's universe; serve them their own daily bars.
const market = {
  ...synthetic,
  async getBars(symbol, range, options) {
    if (!listings.has(symbol)) return synthetic.getBars(symbol, range, options);
    return { symbol, range, interval: "1day", source: "synthetic", bars: dailyBars(symbol) };
  }
};

const fail = (message) => { console.error(`FAIL: ${message}`); process.exitCode = 1; };
const runtime = await createStockbot({ market, discoverySources: sources });
const server = await new Promise((resolve) => { const listening = runtime.app.listen(0, "127.0.0.1", () => resolve(listening)); });
const base = `http://127.0.0.1:${server.address().port}/api/v1`;
const call = async (method, route, body, token = process.env.STOCKBOT_API_TOKEN) => {
  const response = await fetch(`${base}${route}`, { method, headers: { "content-type": "application/json", ...(token ? { "x-stockbot-token": token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, ...(await response.json().catch(() => ({}))) };
};

try {
  const refused = await call("PUT", "/discovery/autotrade", { autotrade: true }, null);
  if (refused.status !== 401) fail(`switching on without the token returned ${refused.status}`);
  const on = await call("PUT", "/discovery/autotrade", { autotrade: true, autotradeMix: "growth5_hold5" });
  console.log(`1. auto-trade on: ${on.data?.autotrade}, strategy ${on.data?.autotradeStrategy}, discovery scheduled ${on.data?.discoverySchedule}`);
  if (on.data?.autotradeStrategy !== "breakout") fail("breakout is not the default strategy");

  const first = await runtime.scheduler.tickOnce();
  if (!first.leader) fail(`not the scheduler leader: ${JSON.stringify(first)}`);
  const started = (first.jobs ?? []).find((entry) => entry.job === "discovery");
  console.log(`2. scheduler pass: ${JSON.stringify(first.jobs?.map((entry) => `${entry.job}:${entry.slot}:${entry.status}`))}`);
  if (!started) fail("no Discovery run started");

  let run = null;
  for (let wait = 0; wait < 120; wait += 1) {
    run = (await runtime.repositories.discovery.listRuns(5))[0];
    if (run?.status !== "running") break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  console.log(`3. discovery run ${run?.status}: ${run?.statsJson?.candidates ?? 0} scored`);
  if (run?.status !== "completed") fail(`discovery run ${run?.status}: ${run?.error}`);

  const second = await runtime.scheduler.tickOnce();
  const handoff = (second.jobs ?? []).find((entry) => entry.job === "discovery_autotrade");
  console.log(`4. hand-off: ${handoff?.status}, ${handoff?.detail?.symbols?.map((entry) => entry.symbol).join(", ")} (strategy ${handoff?.detail?.strategy})`);
  if (!handoff?.detail?.jobId) fail("nothing was handed to strategy selection");

  await runtime.strategyPicks.drain();
  const job = await runtime.strategyPicks.getJob(handoff.detail.jobId);
  for (const pick of job.picks) {
    const found = pick.sessionId ? await runtime.supervisor.get(pick.sessionId).catch(() => null) : null;
    const session = found?.session ?? found;
    console.log(`5. ${pick.symbol.padEnd(5)} ${pick.status} ${pick.outcome ?? ""} ${pick.algorithmId ?? ""} ${pick.evidenceJson?.method === "breakout" ? JSON.stringify({ entry: pick.paramsJson.entryPeriod, exit: pick.paramsJson.exitPeriod, atr: pick.paramsJson.atrStopMultiple }) : ""} session ${session?.status ?? "none"}${pick.error ? ` — ${pick.error}` : ""}`);
  }
  if (!job.picks.some((pick) => pick.evidenceJson?.method === "breakout")) fail("no pick went through breakout fitting");
  if (!job.picks.every((pick) => pick.sessionId)) fail("a pick has no paper session");

  const third = await runtime.scheduler.tickOnce();
  console.log(`   next pass is a no-op: ${JSON.stringify(third.jobs ?? null)}`);
  if ((third.jobs ?? []).some((entry) => entry.job === "discovery_autotrade")) fail("the hand-off ran twice");

  const retune = await runtime.strategyPicks.retuneBreakout();
  console.log(`6. weekly re-fit: checked ${retune.checked}, re-fitted ${retune.retuned}, kept ${retune.kept}, failed ${retune.failed}`);
  for (const row of retune.results) console.log(`   ${row.symbol} ${row.action}${row.why ? ` (${row.why})` : ""}`);
  if (retune.skipped) fail("a live session was skipped by the re-fit");
  if (retune.failed) fail(JSON.stringify(retune.results.filter((row) => row.action === "failed")));

  const status = await call("GET", "/discovery/autotrade");
  console.log(`   status: last hand-off ${status.data?.recent?.[0]?.date} ${status.data?.recent?.[0]?.status}; scheduler running ${status.data?.schedulerRunning}`);
} finally {
  await new Promise((resolve) => server.close(resolve));
  await runtime.close();
  await rm(directory, { recursive: true, force: true });
}
console.log(process.exitCode ? "E2E FAILED" : "E2E PASSED — every step above ran against synthetic data");
