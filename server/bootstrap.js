import crypto from "node:crypto";
import path from "node:path";
import { createAlertEvaluator } from "./alerts/evaluator.js";
import { createInAppChannel } from "./alerts/channels/in-app.js";
import { createAlgorithmService } from "./algorithms/service.js";
import { createLedger, DEFAULT_ACCOUNT_ID } from "./broker/ledger.js";
import { createPaperBroker } from "./broker/paper-broker.js";
import { loadConfig } from "./config/index.js";
import { createClient } from "./db/client.js";
import { migrate } from "./db/migrate.js";
import { createRepositories } from "./db/repositories/index.js";
import { createEnginePool } from "./engine/pool.js";
import { createExperimentService } from "./experiments/service.js";
import { createHttpApp } from "./http/app.js";
import { EventHub } from "./http/event-hub.js";
import { createMarketService } from "./market/chain.js";
import { createRiskEngine } from "./risk/engine.js";
import { DEFAULT_RISK_PROFILE } from "./risk/profile.js";
import { createAiCliAdapter } from "./research/adapters/ai-cli.js";
import { createResearchAdapterRegistry } from "./research/adapters/registry.js";
import { createWebPageAdapter } from "./research/adapters/web-page.js";
import { createResearchService } from "./research/service.js";
import { createSelectionService } from "./selection/service.js";
import { createRotationService } from "./selection/rotation-service.js";
import { createStrategyPickService } from "./selection/strategy-pick-service.js";
import { loadPluginRegistry } from "./plugins/registry.js";
import { SessionScheduler } from "./runtime/scheduler.js";
import { createSupervisor } from "./runtime/supervisor.js";
import { createDatabaseSettingsService } from "./settings/database-service.js";
import { createSettingsService } from "./settings/service.js";
import { createIntentService } from "./swarm/intents.js";
import { createSwarmScheduler } from "./swarm/scheduler.js";
import { createSwarmService } from "./swarm/service.js";
import { createExperimentService as createSwarmExperimentService } from "./swarm/experiments.js";
import { createSwarmJobs } from "./swarm/jobs.js";
import { createReviewService } from "./swarm/review.js";
import { createDiscoveryService } from "./discovery/service.js";
import { createDiscoverySources } from "./discovery/sources.js";

const STANDARD_FILL_MODEL = Object.freeze({
  slippageBps: 5,
  fixedCommission: 0,
  perShareCommission: 0,
  quantityPrecision: 6
});

function databaseHealth(client) {
  return {
    async health() {
      try {
        await client.query("SELECT 1 AS ok");
        return { ok: true, dialect: client.dialect };
      } catch (error) {
        return { ok: false, dialect: client.dialect, message: error.message };
      }
    }
  };
}

export async function createStockbot(options = {}) {
  const config = options.config ?? loadConfig();
  const client = options.client ?? await createClient(config.databaseUrl);
  await migrate(client);
  const repositories = createRepositories(client);
  await repositories.research.failInterruptedRuns({ at: Date.now() });
  const eventHub = options.eventHub ?? new EventHub();

  let market;
  const settings = createSettingsService(repositories.settings, config, () => market?.clearCaches());
  await settings.applyToRuntime();
  market = options.market ?? createMarketService(config);

  const enginePool = options.enginePool ?? createEnginePool({
    size: config.engineWorkers,
    timeoutMs: config.engineTimeoutMs
  });
  const algorithms = createAlgorithmService({
    config,
    enginePool,
    repository: repositories.algorithms,
    market
  });
  await algorithms.refresh(true);

  const researchAdapters = options.researchAdapters ?? createResearchAdapterRegistry([
    createWebPageAdapter({ sources: config.researchWebSources }),
    createAiCliAdapter(config.aiCli)
  ]);
  const research = options.research ?? createResearchService({
    repository: repositories.research,
    registry: researchAdapters
  });

  const ledger = createLedger({ client, repositories });
  const alertEvaluator = createAlertEvaluator(repositories.alerts, createInAppChannel(eventHub));
  const recordRiskEvent = async ({ failure, order, accountId, sessionId }) => {
    const event = await repositories.risk.addEvent({
      id: crypto.randomUUID(),
      sessionId: sessionId ?? null,
      accountId,
      at: Date.now(),
      ruleId: failure.ruleId,
      severity: failure.severity,
      actionTaken: "order_rejected",
      detail: failure,
      orderId: order?.id ?? null
    });
    eventHub.publish("risk.event", { event });
    await alertEvaluator({
      type: "risk_event",
      severity: event.severity,
      ruleId: event.ruleId,
      detail: event.detailJson,
      sessionId
    }, sessionId);
    return event;
  };
  const broker = createPaperBroker({
    ledger,
    market,
    riskEngine: createRiskEngine(DEFAULT_RISK_PROFILE),
    fillModel: STANDARD_FILL_MODEL,
    quoteFreshnessMs: config.quoteFreshnessMs,
    eventHub,
    riskEventRecorder: recordRiskEvent,
    quoteFutureSkewMs: config.quoteFutureSkewMs ?? 1_000
  });
  const supervisor = createSupervisor({
    client,
    repositories,
    market,
    enginePool,
    ledger,
    broker,
    scheduler: options.scheduler ?? new SessionScheduler({ settleDelayMs: config.settleDelayMs }),
    eventHub,
    alertEvaluator,
    restartRunningSessions: config.restartRunningSessions,
    settleDelayMs: config.settleDelayMs,
    metricsVersion: algorithms.metricsVersion,
    research
  });
  const startup = await supervisor.bootstrap();
  const accountId = startup.account?.id ?? DEFAULT_ACCOUNT_ID;
  const experiments = createExperimentService({ repositories, algorithms, supervisor, accountId });
  const selection = createSelectionService({ market });
  const rotation = createRotationService({ market });
  // STRATEGY_AUTOPICK=0 turns automatic strategy selection off; the UI then falls back
  // to the manual strategy dropdown.
  const strategyPicks = createStrategyPickService({
    repositories,
    algorithms,
    experiments,
    supervisor,
    market,
    accountId,
    enabled: options.strategyAutopick ?? process.env.STRATEGY_AUTOPICK !== "0",
    loadPlugins: () => loadPluginRegistry(path.join(config.workspaceRoot, "plugins"))
  });
  await strategyPicks.recover();
  const swarm = createSwarmService({ client, repositories, market, broker, ledger, researchAdapters });
  const intents = createIntentService({ client, repositories, market, broker, ledger, swarm });
  const discovery = options.discovery ?? createDiscoveryService({
    repositories,
    sources: options.discoverySources ?? createDiscoverySources(config),
    researchAdapters,
    webSources: config.researchWebSources ?? {}
  });
  await discovery.recover();
  const swarmExperiments = createSwarmExperimentService({ repositories, swarm, broker, ledger, market });
  const swarmReview = createReviewService({ repositories, experiments: swarmExperiments, swarm });
  const swarmJobs = options.swarmJobs ?? createSwarmJobs({ repositories, experiments: swarmExperiments, review: swarmReview, discovery, strategyPicks });
  const scheduler = options.swarmScheduler ?? createSwarmScheduler({ repositories, intents, jobs: swarmJobs });
  // Opt-in, so a second process (a CLI, a test, a disposable restore check) never
  // schedules work. The production supervisor sets SWARM_SCHEDULER=1, and the
  // database lease keeps even two such processes from both scheduling.
  if (config.swarmScheduler) scheduler.start();
  const database = databaseHealth(client);
  const databaseSettings = options.databaseSettings ?? createDatabaseSettingsService({ config, repositories });
  const context = {
    config,
    client,
    database,
    databaseSettings,
    repositories,
    eventHub,
    market,
    settings,
    enginePool,
    algorithms,
    experiments,
    selection,
    rotation,
    strategyPicks,
    research,
    researchAdapters,
    ledger,
    broker,
    supervisor,
    swarm,
    intents,
    swarmExperiments,
    swarmReview,
    swarmJobs,
    discovery,
    scheduler,
    accountId,
    startup
  };
  const app = createHttpApp(context);
  return {
    ...context,
    app,
    async close() {
      await scheduler.stop();
      await strategyPicks.drain();
      await supervisor.close();
      await enginePool.close();
      await client.close();
    }
  };
}

export { STANDARD_FILL_MODEL };
