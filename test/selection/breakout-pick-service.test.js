import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import { createClient } from "../../server/db/client.js";
import { migrate } from "../../server/db/migrate.js";
import { createRepositories } from "../../server/db/repositories/index.js";
import { BREAKOUT_PROFILE_KEY, createStrategyPickService } from "../../server/selection/strategy-pick-service.js";

const DAY = 86_400_000;
const METHODS = [
  { id: "base-methods/donchian-breakout", name: "Donchian Breakout (Turtle)", role: "strategy", horizon: "weekly", enabled: true, params: { entryPeriod: 20, exitPeriod: 10, atrPeriod: 14, atrStopMultiple: 2 }, version: { id: "donchian:v1" } },
  { id: "core-controls/buy-and-hold", name: "Buy and hold", role: "benchmark", enabled: true, params: {}, version: { id: "bh:v1" } }
];

/** Seeded daily bars with a drift and a sawtooth so channels break regularly. */
function series({ count = 504, drift, seed = 7 }) {
  let state = seed;
  const rand = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296; };
  let close = 50;
  return Array.from({ length: count }, (_, index) => {
    const open = close;
    close = Math.max(1, open * (1 + drift + (rand() - 0.5) * 0.03 + Math.sin(index / 9) * 0.004));
    return { time: Date.UTC(2024, 0, 2) + index * DAY, open, high: Math.max(open, close) * 1.004, low: Math.min(open, close) * 0.996, close, volume: 1e6 };
  });
}

async function harness(t, { bars }) {
  const directory = await mkdtemp(join(tmpdir(), "stockbot-breakout-"));
  const client = await createClient(pathToFileURL(join(directory, "stockbot.db")).href);
  t.after(async () => { await client.close(); await rm(directory, { recursive: true, force: true }); });
  await migrate(client);
  const repositories = createRepositories(client);
  const calls = { sessions: [], started: [], stopped: [], experiments: 0 };
  const sessions = new Map();
  const orders = new Map();
  let counter = 0;
  const service = createStrategyPickService({
    repositories,
    accountId: "default",
    idFactory: () => `id-${String(++counter).padStart(4, "0")}-xxxxxxxx`,
    clock: () => Date.UTC(2026, 11, 7, 16),
    logger: null,
    loadPlugins: async () => ({ plugins: [] }),
    algorithms: {
      list: async () => ({ algorithms: METHODS }),
      get: async (id) => { const found = METHODS.find((m) => m.id === id); if (!found) throw new Error("unknown"); return found; }
    },
    market: { getBars: async (symbol) => ({ source: "synthetic", bars: bars[symbol] }) },
    experiments: { async create() { calls.experiments += 1; throw new Error("the breakout path runs no experiments"); } },
    supervisor: {
      async create(input) { const id = `session-${calls.sessions.length + 1}`; calls.sessions.push(input); sessions.set(id, { id, status: "draft", ...input }); return sessions.get(id); },
      async start(id) { calls.started.push(id); sessions.get(id).status = "running"; return sessions.get(id); },
      async stop(id) { calls.stopped.push(id); sessions.get(id).status = "stopped"; return sessions.get(id); },
      async get(id) { return { session: sessions.get(id), metrics: null }; }, // the real shape
      async getOrders(id) { return orders.get(id) ?? []; }
    }
  });
  return { service, calls, sessions, orders, repositories };
}

test("breakout mode fits the channel to each stock, starts a paper session with those parameters and learns the winning setting", async (t) => {
  const { service, calls, repositories } = await harness(t, { bars: { UP: series({ drift: 0.003 }), DOWN: series({ drift: -0.004, seed: 3 }) } });
  const job = await service.request({ symbols: ["UP", "DOWN"], source: "discovery", discoveryRunId: "run-1", strategy: "breakout" });
  await service.drain();
  const done = await service.getJob(job.jobId);
  const bySymbol = Object.fromEntries(done.picks.map((pick) => [pick.symbol, pick]));
  assert.equal(calls.experiments, 0);

  const up = bySymbol.UP;
  assert.equal(up.outcome, "selected");
  assert.equal(up.algorithmId, "base-methods/donchian-breakout");
  assert.equal(up.evidenceJson.method, "breakout");
  assert.ok(up.evidenceJson.breakout.confirmed.returnPercent > 0);
  assert.match(up.reason, /fitted to this stock/);
  assert.match(up.reason, /forward paper results/, "discovery picks carry the forward-test note");
  const session = calls.sessions.find((entry) => entry.symbols[0] === "UP");
  assert.equal(session.algorithmVersionId, "donchian:v1");
  assert.equal(session.params.entryPeriod, up.paramsJson.entryPeriod);
  assert.equal(session.params.atrPeriod, 14);

  assert.equal(bySymbol.DOWN.outcome, "fallback");
  assert.equal(bySymbol.DOWN.algorithmId, "core-controls/buy-and-hold");

  const profile = JSON.parse((await repositories.settings.get(BREAKOUT_PROFILE_KEY)).value);
  assert.equal(Object.values(profile).reduce((a, b) => a + b, 0), 1, "one win recorded");
  await assert.rejects(service.request({ symbols: ["UP"], strategy: "magic" }), /strategy must be one of/);
});

test("the weekly re-fit swaps a flat session to a clearly better setting, and never touches one in a trade", async (t) => {
  const bars = { AAA: series({ drift: 0.003 }), BBB: series({ drift: 0.003, seed: 11 }) };
  const { service, calls, sessions, orders, repositories } = await harness(t, { bars });
  await service.request({ symbols: ["AAA", "BBB"], source: "discovery", strategy: "breakout" });
  await service.drain();
  const picks = await repositories.strategyPicks.list({ limit: 10 });
  const byId = Object.fromEntries(picks.map((pick) => [pick.symbol, pick]));
  assert.equal(byId.AAA.outcome, "selected");
  // Make both sessions run a deliberately poor setting, so a re-fit has something clearly better to find.
  for (const pick of picks) await repositories.strategyPicks.update(pick.id, { params: { entryPeriod: 55, exitPeriod: 5, atrPeriod: 14, atrStopMultiple: 1.5 } }, Date.now());
  orders.set(byId.BBB.sessionId, [{ side: "buy", fills: [{ qty: 10 }] }]);

  const summary = await service.retuneBreakout();
  const result = Object.fromEntries(summary.results.map((row) => [row.symbol, row]));
  assert.equal(result.BBB.action, "kept");
  assert.equal(result.BBB.why, "in a position");
  assert.equal(result.AAA.action, "retuned", JSON.stringify(result.AAA));
  {
    assert.deepEqual(calls.stopped, [byId.AAA.sessionId]);
    assert.equal(sessions.get(result.AAA.sessionId).status, "running");
    const moved = (await repositories.strategyPicks.list({ limit: 10 })).find((pick) => pick.symbol === "AAA");
    assert.equal(moved.sessionId, result.AAA.sessionId, "the pick follows the new session, so it still counts as open");
    assert.equal(moved.evidenceJson.retunes.length, 1);
    assert.notEqual(result.AAA.to, "55/5/1.5");
  }
  assert.equal(summary.checked, 2);
  const audit = await repositories.audit.list({ limit: 5 });
  assert.ok(audit.some((row) => row.action === "breakout_retune"));
});
