import * as React from "react";
import { BookmarkPlus, Columns3, FlaskConical, Play, Plus, RefreshCw, Search, SlidersHorizontal, X } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { AutoPickResults } from "../sessions/AutoPickResults";
import { fetchActivePickJobs, isAutopickDisabled, MAX_AUTO_SYMBOLS, requestStrategyPicks, type PickJob } from "../../lib/strategyPicks";
import { EmptyState, ErrorState, LoadingState } from "../../components/states/DataStates";
import { InfoTip } from "../../components/ui/InfoTip";
import { Popover } from "../../components/ui/Popover";
import { Disclosure } from "../../components/ui/Section";
import {
  applyPreset, AUTOTRADE_MIX_LABEL, AUTOTRADE_STRATEGY_LABEL, cancelResearch, DEFAULT_PARAMS, fetchAutotrade, saveAutotrade, fetchDiscoveryRun, fetchLatestDiscovery, fetchResearchConfig, fetchScreeningOptions, fetchWatchlist, removeWatch,
  requestResearch, setWatch, startDiscoveryRun, WATCH_STATUSES,
  type AutotradeMix, type AutotradeRun, type AutotradeStrategy, type DiscoveryCandidate, type DiscoveryParams, type FilterCondition, type FilterRule, type Lens, type MetricInfo, type QualityGates, type WatchEntry, type WatchStatus
} from "../../lib/discovery";
import { useQuery } from "../../lib/query";

const pct = (value: number | null | undefined, digits = 0) => (value === null || value === undefined ? "—" : `${value >= 0 ? "+" : ""}${(value * 100).toFixed(digits)}%`);
const plainPct = (value: number | null | undefined) => (value === null || value === undefined ? "—" : `${value.toFixed(0)}%`);
const money = (value: number | null | undefined) => {
  if (value === null || value === undefined) return "—";
  if (value >= 1e9) return `$${(value / 1e9).toFixed(1)}B`;
  if (value >= 1e6) return `$${(value / 1e6).toFixed(0)}M`;
  return `$${value.toFixed(2)}`;
};
const cap = (millions: number | null | undefined) => (millions === null || millions === undefined ? "—" : money(millions * 1e6));
const fixed = (value: number | null | undefined, digits = 0) => (value === null || value === undefined ? "—" : value.toFixed(digits));
const score = (value: number | null) => (value === null ? "—" : String(value));

function CapCell({ fundamentals }: { fundamentals: DiscoveryCandidate["fundamentalsJson"] }) {
  if (fundamentals?.marketCapMillions === null && fundamentals.marketCapReportedMillions) {
    return <td className="numeric muted" title={fundamentals.marketCapNote ?? "Not in USD per US share; the market-cap limits were not applied"}>{fundamentals.reportedCurrency ?? "?"} {cap(fundamentals.marketCapReportedMillions).replace("$", "")}*</td>;
  }
  return <td className="numeric" title={fundamentals?.marketCapNote ?? undefined}>{cap(fundamentals?.marketCapMillions)}</td>;
}

function describeRun(run: AutotradeRun): string {
  if (run.status === "running") return `${run.date}: handing off…`;
  if (run.status === "failed") return `${run.date}: failed — ${run.error ?? "unknown error"}`;
  const sent = run.symbols?.map((entry) => entry.symbol) ?? [];
  const open = run.skipped?.filter((entry) => entry.reason === "already_open").length ?? 0;
  const capped = run.skipped?.filter((entry) => entry.reason === "cap").length ?? 0;
  const parts = [sent.length ? sent.join(", ") : "nothing new"];
  if (open) parts.push(`${open} already trading`);
  if (capped) parts.push(`${capped} over the limit`);
  return `${run.date}: ${parts.join("; ")}`;
}

/** Daily auto-trade: a chip that shows On/Off; its settings sit in the popover. Warnings stay on the page. */
function AutotradeControl() {
  const status = useQuery("discovery:autotrade", fetchAutotrade, { refreshMs: 60_000, staleAfterMs: 15_000 });
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const save = async (body: Parameters<typeof saveAutotrade>[0]) => {
    setSaving(true);
    setError(null);
    try { await saveAutotrade(body); await status.refetch(); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setSaving(false); }
  };
  const data = status.data;
  if (!data) return status.error ? <p className="inline-error">Auto-trade settings unavailable: {status.error.message}</p> : null;
  const last = data.recent[0];
  return (
    <>
      <Popover align="end" className="autotrade-pop" triggerClassName={`chip toggle${data.autotrade ? " on" : ""}`} trigger={<>Auto-trade: {data.autotrade ? "On" : "Off"}</>}>
        <section>
          <label className="check"><input type="checkbox" checked={data.autotrade} disabled={saving || !data.strategyAutopick} onChange={(event) => save({ autotrade: event.target.checked })} /> Run daily and paper-trade the top picks</label>
        </section>
        <section className="field-grid autotrade-fields">
          <label className="field"><span>Strategy</span>
            <select value={data.autotradeStrategy} disabled={saving} onChange={(event) => save({ autotradeStrategy: event.target.value as AutotradeStrategy })}>
              {(Object.keys(AUTOTRADE_STRATEGY_LABEL) as AutotradeStrategy[]).map((value) => <option key={value} value={value}>{AUTOTRADE_STRATEGY_LABEL[value]}</option>)}
            </select>
          </label>
          <label className="field"><span>Picks</span>
            <select value={data.autotradeMix} disabled={saving} onChange={(event) => save({ autotradeMix: event.target.value as AutotradeMix })}>
              {(Object.keys(AUTOTRADE_MIX_LABEL) as AutotradeMix[]).map((mix) => <option key={mix} value={mix}>{AUTOTRADE_MIX_LABEL[mix]}</option>)}
            </select>
          </label>
          <label className="field"><span>Most open</span>
            <input type="number" min={1} max={100} defaultValue={data.autotradeMaxOpen} key={data.autotradeMaxOpen} disabled={saving}
              onBlur={(event) => { const value = Number(event.target.value); if (Number.isInteger(value) && value >= 1 && value <= 100 && value !== data.autotradeMaxOpen) void save({ autotradeMaxOpen: value }); }} />
          </label>
        </section>
        <section>
          <h4>How it runs</h4>
          <p>Discover runs after 10:00 New York time each trading day ({data.discoveryPreset} preset); a day the server missed runs the next time it is up, and a failed run is retried. Its top picks each get a paper session. {data.autotradeStrategy === "breakout" ? "Each stock trades the Donchian breakout with channel settings fitted to its own history and confirmed on recent data; once a week, sessions not in a trade are re-fitted and restarted when a clearly better setting appears." : "Every installed strategy competes per stock; the winner of a holdout test trades it."}</p>
          {last ? <p>Last hand-off: {describeRun(last)}</p> : <p>No hand-off yet.</p>}
          {data.lastRetune ? <p>Last re-fit ({data.lastRetune.week}): {data.lastRetune.checked} checked, {data.lastRetune.retuned} re-fitted.</p> : null}
        </section>
      </Popover>
      {!data.strategyAutopick ? <p className="inline-warning">Automatic strategy selection is off on the server (STRATEGY_AUTOPICK=0); nothing can be handed off.</p> : null}
      {data.autotrade && !data.schedulerRunning ? <p className="inline-warning">The server's daily scheduler is off (SWARM_SCHEDULER=0), so the daily run won't happen.</p> : null}
      {error ? <p className="inline-error">{error}</p> : null}
    </>
  );
}

const CONDITIONS: { value: FilterCondition; label: string }[] = [
  { value: "greater_than", label: "above" },
  { value: "less_than", label: "below" },
  { value: "between", label: "between" }
];

function RuleEditor({ rules, metrics, onChange }: { rules: FilterRule[]; metrics: Record<string, MetricInfo>; onChange: (rules: FilterRule[]) => void }) {
  const keys = Object.keys(metrics);
  const update = (index: number, change: Partial<FilterRule>) => onChange(rules.map((rule, position) => {
    if (position !== index) return rule;
    const next = { ...rule, ...change };
    if (change.condition === "between" && !Array.isArray(next.value)) next.value = [next.value, next.value];
    if (change.condition && change.condition !== "between" && Array.isArray(next.value)) next.value = next.value[0];
    return next;
  }));
  return (
    <div className="discovery-rules">
      {rules.map((rule, index) => (
        <div className="discovery-rule" key={index}>
          <select aria-label="Metric" value={rule.metric} onChange={(event) => update(index, { metric: event.target.value })}>
            {keys.map((key) => <option key={key} value={key}>{metrics[key].label}{metrics[key].source === "fundamentals" ? " (fundamentals)" : ""}</option>)}
          </select>
          <select aria-label="Condition" value={rule.condition} onChange={(event) => update(index, { condition: event.target.value as FilterCondition })}>
            {CONDITIONS.map((condition) => <option key={condition.value} value={condition.value}>{condition.label}</option>)}
          </select>
          {Array.isArray(rule.value)
            ? <><input aria-label="Low" type="number" value={rule.value[0]} onChange={(event) => update(index, { value: [Number(event.target.value), (rule.value as [number, number])[1]] })} /><span>and</span><input aria-label="High" type="number" value={rule.value[1]} onChange={(event) => update(index, { value: [(rule.value as [number, number])[0], Number(event.target.value)] })} /></>
            : <input aria-label="Value" type="number" value={rule.value} onChange={(event) => update(index, { value: Number(event.target.value) })} />}
          <span className="muted">{metrics[rule.metric]?.unit ?? ""}</span>
          <button className="icon-button" type="button" aria-label="Remove rule" onClick={() => onChange(rules.filter((_, position) => position !== index))}><X size={13} /></button>
        </div>
      ))}
      <button className="button ghost small" type="button" disabled={rules.length >= 12 || !keys.length} onClick={() => onChange([...rules, { metric: keys.includes("adx14") ? "adx14" : keys[0], condition: "greater_than", value: 20 }])}><Plus size={13} /> Add rule</button>
    </div>
  );
}

function NumberField({ label, value, onChange, step = 1, hint }: { label: string; value: number; onChange: (value: number) => void; step?: number; hint?: string }) {
  return <label className="field" title={hint}><span>{label}</span><input type="number" value={value} step={step} min={0} onChange={(event) => onChange(Number(event.target.value))} /></label>;
}

function QualityGateFields({ gates, onChange }: { gates: QualityGates; onChange: (gates: QualityGates) => void }) {
  const set = (key: keyof QualityGates) => (value: number) => onChange({ ...gates, [key]: value });
  return (
    <>
      <label className="check" title="Drop erratic, spiky or pumped stocks (last 90 sessions)"><input type="checkbox" checked={gates.enabled} onChange={(event) => onChange({ ...gates, enabled: event.target.checked })} /> Quality gates</label>
      {gates.enabled ? (
        <div className="field-grid">
          <NumberField label="Max vol. consistency" value={gates.maxVolatilityConsistency} step={0.5} onChange={set("maxVolatilityConsistency")} hint="Std of daily ATR%" />
          <NumberField label="Max daily range %" value={gates.maxDailySpikePct} onChange={set("maxDailySpikePct")} hint="Largest high-to-low day" />
          <NumberField label="Max volume on 3 days %" value={gates.maxVolumeConcentrationPct} onChange={set("maxVolumeConcentrationPct")} hint="An even tape is about 3%" />
        </div>
      ) : null}
    </>
  );
}

function ScoreCell({ value, coverage }: { value: number | null; coverage: number | null }) {
  const tone = value === null ? "" : value >= 70 ? "positive" : value <= 30 ? "negative" : "";
  const partial = coverage !== null && coverage < 0.75;
  return <td className={`numeric discovery-score ${tone}`} title={partial ? `${Math.round((coverage ?? 0) * 100)}% of inputs measured` : undefined}>{score(value)}{partial ? "*" : ""}</td>;
}

type ColumnId = "mom6m" | "fromHigh" | "adx" | "revGrowth" | "why";
const OPTIONAL_COLUMNS: { id: ColumnId; label: string }[] = [
  { id: "mom6m", label: "6 mo" },
  { id: "fromHigh", label: "From high" },
  { id: "adx", label: "ADX" },
  { id: "revGrowth", label: "Rev growth" },
  { id: "why", label: "Why it scored" }
];
const COLUMNS_KEY = "stockbot.discover.columns";

function useColumns() {
  const [shown, setShown] = React.useState<Set<ColumnId>>(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(COLUMNS_KEY) ?? "[]");
      return new Set(Array.isArray(saved) ? saved.filter((id: string) => OPTIONAL_COLUMNS.some((column) => column.id === id)) : []);
    } catch {
      return new Set();
    }
  });
  const toggle = (id: ColumnId) => setShown((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    try { window.localStorage.setItem(COLUMNS_KEY, JSON.stringify([...next])); } catch { /* storage unavailable: the choice lasts for this visit */ }
    return next;
  });
  return { shown, toggle };
}

function FindTab() {
  const navigate = useNavigate();
  const [params, setParams] = React.useState<DiscoveryParams>(DEFAULT_PARAMS);
  const [lens, setLens] = React.useState<Lens>("growth");
  const [runId, setRunId] = React.useState<string | null>(null);
  const [startError, setStartError] = React.useState<string | null>(null);
  const [picked, setPicked] = React.useState<Set<string>>(() => new Set());
  const [busy, setBusy] = React.useState<string | null>(null);
  const [presetId, setPresetId] = React.useState("balanced");
  const [pickJob, setPickJob] = React.useState<PickJob | null>(null);
  const [pickError, setPickError] = React.useState<string | null>(null);
  const { shown, toggle: toggleColumn } = useColumns();
  // A pick job keeps running on the server after this page is left; show it again on return.
  React.useEffect(() => {
    let cancelled = false;
    fetchActivePickJobs().then((jobs) => { if (!cancelled && jobs.length) setPickJob((current) => current ?? jobs[0]); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  const options = useQuery("discovery:screening", fetchScreeningOptions, { staleAfterMs: 300_000 });
  const presets = options.data?.presets ?? [];
  const choosePreset = (id: string) => {
    setPresetId(id);
    const preset = presets.find((item) => item.id === id);
    if (preset) setParams(applyPreset(preset, options.data?.defaults ?? DEFAULT_PARAMS));
  };
  const query = useQuery(
    `discovery:${runId ?? "latest"}:${lens}`,
    () => (runId ? fetchDiscoveryRun(runId, lens) : fetchLatestDiscovery(lens)),
    { refreshMs: 0, staleAfterMs: 15_000 }
  );
  const running = query.data?.run.status === "running";
  React.useEffect(() => {
    if (!running) return undefined;
    const timer = window.setInterval(() => query.refetch(), 3_000);
    return () => window.clearInterval(timer);
  }, [running, query]);

  const set = <K extends keyof DiscoveryParams>(key: K) => (value: DiscoveryParams[K]) => { setPresetId("custom"); setParams((current) => ({ ...current, [key]: value })); };
  const start = async () => {
    setStartError(null);
    try {
      const run = await startDiscoveryRun(params);
      setPicked(new Set());
      setRunId(run.id);
    } catch (error) {
      setStartError(error instanceof Error ? error.message : String(error));
    }
  };
  const toggle = (symbol: string) => setPicked((current) => {
    const next = new Set(current);
    if (next.has(symbol)) next.delete(symbol); else if (next.size < 20) next.add(symbol);
    return next;
  });
  const watchSelected = async () => {
    setBusy("watch");
    try {
      for (const symbol of picked) await setWatch(symbol, { status: "watching", sourceRunId: query.data?.run.id });
      setPicked(new Set());
      query.refetch();
    } finally { setBusy(null); }
  };
  const manualTrade = () => navigate(`/sessions?new=1&algorithm=manual&symbols=${encodeURIComponent(Array.from(picked).join(", "))}`);
  // Stockbot chooses the strategy for each ticker itself; the manual dialog is the
  // fallback when automatic selection is turned off on the server.
  const autoTrade = async () => {
    setBusy("trade");
    setPickError(null);
    try {
      setPickJob(await requestStrategyPicks(Array.from(picked)));
      setPicked(new Set());
    } catch (error) {
      if (isAutopickDisabled(error)) manualTrade();
      else setPickError(error instanceof Error ? error.message : String(error));
    } finally { setBusy(null); }
  };
  const tooMany = picked.size > MAX_AUTO_SYMBOLS;

  const run = query.data?.run;
  const stats = run?.statsJson;
  const candidates = query.data?.candidates ?? [];
  const ruleCount = params.filters.length + (params.qualityGates.enabled ? 1 : 0);
  return (
    <>
      <div className="toolbar">
        <label className="sr-only" htmlFor="discover-preset">Preset</label>
        <select id="discover-preset" value={presetId} onChange={(event) => choosePreset(event.target.value)} title={presets.find((preset) => preset.id === presetId)?.description ?? "Your own settings"}>
          {presetId === "custom" ? <option value="custom">Custom</option> : null}
          {presets.map((preset) => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
        </select>
        <Popover triggerClassName="button secondary" className="discovery-filters" trigger={<><SlidersHorizontal size={13} /> Filters{ruleCount ? <span className="count">{ruleCount}</span> : null}</>}>
          <section>
            <h4>Universe</h4>
            <div className="field-grid">
              <NumberField label="Min price $" value={params.minPrice} onChange={set("minPrice")} />
              <NumberField label="Min $ volume (M)" value={params.minDollarVolume / 1e6} onChange={(value) => set("minDollarVolume")(value * 1e6)} hint="5-day average, consolidated" />
              <NumberField label="Min mkt cap $M" value={params.minMarketCapMillions} onChange={set("minMarketCapMillions")} />
              <label className="field"><span>Max mkt cap $M</span><input type="number" min={0} placeholder="No limit" value={params.maxMarketCapMillions ?? ""} onChange={(event) => set("maxMarketCapMillions")(event.target.value === "" ? null : Number(event.target.value))} /></label>
              <NumberField label="Stocks to analyse" value={params.maxAnalyzed} onChange={set("maxAnalyzed")} hint="Most liquid first, 20–800" />
              <NumberField label="Fundamentals for top" value={params.fundamentalsTop} onChange={set("fundamentalsTop")} hint="Finnhub, about 2 s each" />
            </div>
            <div className="check-row">
              <label className="check"><input type="checkbox" checked={params.excludeSp500} onChange={(event) => set("excludeSp500")(event.target.checked)} /> Exclude S&P 500</label>
              <label className="check"><input type="checkbox" checked={params.excludeBlankCheck} onChange={(event) => set("excludeBlankCheck")(event.target.checked)} /> Exclude SPACs</label>
            </div>
          </section>
          <section><h4>Quality</h4><QualityGateFields gates={params.qualityGates} onChange={set("qualityGates")} /></section>
          {options.data ? <section><h4>Rules (all must pass)</h4><RuleEditor rules={params.filters} metrics={options.data.metrics} onChange={set("filters")} /></section> : null}
        </Popover>
        <button className="button primary" type="button" onClick={start} disabled={running}>
          {running ? <RefreshCw size={13} className="spin" /> : <Search size={13} />} {running ? "Running" : "Find"}
        </button>
        <span className="toolbar-spacer" />
        <AutotradeControl />
      </div>
      {startError ? <p className="inline-error">{startError}</p> : null}

      {query.isLoading && !query.data ? <LoadingState title="Loading the latest run" /> : null}
      {query.error && !query.data ? <ErrorState title="Discovery unavailable" detail={query.error.message} onRetry={() => query.refetch()} /> : null}
      {query.data === null ? <EmptyState title="No run yet" detail="A run screens every listed US stock and takes 1–4 minutes." /> : null}

      {run ? (
        <div className="run-line">
          {run.status === "running" ? <span><RefreshCw size={12} className="spin" /> {run.progressJson.stage ?? "Starting"}</span> : null}
          {run.status === "failed" ? <span className="negative">Failed: {run.error}</span> : null}
          {stats?.universe ? <span>{stats.universe.eligible.toLocaleString()} → {stats.liquidity?.passed?.toLocaleString() ?? "—"} liquid → {stats.liquidity?.analyzed ?? "—"} analysed{stats.quality ? ` → ${stats.quality.passed} quality` : ""} → <strong>{stats.candidates ?? "—"} scored</strong></span> : null}
          <span className="muted">{new Date(run.createdAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
          {stats?.universe ? (
            <Disclosure summary="Why stocks were left out" className="run-excluded">
              <ul>
                {Object.entries(stats.universe.excluded).sort((a, b) => b[1] - a[1]).map(([reason, count]) => <li key={reason}>{reason}: {count.toLocaleString()}</li>)}
                {stats.liquidity ? <><li>below min price: {stats.liquidity.belowMinPrice}</li><li>below min dollar volume: {stats.liquidity.belowMinDollarVolume}</li><li>no trades in the last {stats.liquidity.dates.length} sessions: {stats.liquidity.noRecentTrades}</li></> : null}
                {stats.bars ? <li>less than 3 months of history: {stats.bars.tooShortHistory}</li> : null}
                {stats.quality?.enabled ? Object.entries(stats.quality.removed).map(([reason, count]) => <li key={reason}>quality gate, {reason}: {count}</li>) : null}
                {stats.filters?.map((applied) => <li key={applied.rule}>rule “{applied.rule}”: {applied.removed} failed{applied.missingData ? `, ${applied.missingData} without data` : ""}</li>)}
                {stats.fundamentals ? <li>outside the market-cap range: {stats.fundamentals.outsideMarketCap} · fundamentals fetched {stats.fundamentals.fetched}, failed {stats.fundamentals.failed}{stats.fundamentals.marketCapUnverified ? ` · ${stats.fundamentals.marketCapUnverified} with an unverified market cap (*)` : ""}</li> : null}
                {stats.sp500 ? <li>S&P 500 list: {stats.sp500.count} names, {stats.sp500.asOf ?? "undated"} · {stats.sp500.source}</li> : null}
              </ul>
            </Disclosure>
          ) : null}
        </div>
      ) : null}

      {pickJob ? <AutoPickResults job={pickJob} /> : null}
      {pickError ? <p className="inline-error" role="alert">{pickError}</p> : null}

      {run?.status === "completed" ? (
        <section aria-label="Results">
          <div className="toolbar results-toolbar">
            <div className="segmented" role="tablist">
              <button type="button" className={lens === "growth" ? "active" : ""} onClick={() => setLens("growth")}>Growth</button>
              <button type="button" className={lens === "hold" ? "active" : ""} onClick={() => setLens("hold")}>Hold</button>
            </div>
            <InfoTip><p>Scores rank this run's stocks against each other on measured price history and fundamentals. They are a starting list for research, not a forecast. * means under 75% of a score's inputs could be measured, or a market cap that could not be verified in USD.</p></InfoTip>
            <span className="toolbar-spacer" />
            <Popover align="end" triggerClassName="button ghost small" trigger={<><Columns3 size={13} /> Columns</>}>
              {OPTIONAL_COLUMNS.map((column) => <label key={column.id} className="check column-option"><input type="checkbox" checked={shown.has(column.id)} onChange={() => toggleColumn(column.id)} /> {column.label}</label>)}
            </Popover>
          </div>
          <div className="table-scroll"><table className="data-table discovery-table">
            <thead><tr>
              <th className="select-cell"><span className="sr-only">Select</span></th><th>Stock</th><th className="numeric">Growth</th><th className="numeric">Hold</th><th className="numeric">Price</th>
              {shown.has("mom6m") ? <th className="numeric">6 mo</th> : null}
              <th className="numeric">12 mo</th>
              {shown.has("fromHigh") ? <th className="numeric">From high</th> : null}
              {shown.has("adx") ? <th className="numeric" title="ADX(14): above 25 is a trending stock">ADX</th> : null}
              {shown.has("revGrowth") ? <th className="numeric">Rev growth</th> : null}
              <th className="numeric">Mkt cap</th>
              {shown.has("why") ? <th>Why</th> : null}
            </tr></thead>
            <tbody>{candidates.map((candidate: DiscoveryCandidate) => {
              const lensScore = candidate.scoresJson[lens];
              return <tr key={candidate.symbol} className={picked.has(candidate.symbol) ? "selected" : undefined} title={shown.has("why") ? undefined : [lensScore.strengths.join(" · "), lensScore.concerns.join(" · ")].filter(Boolean).join(" — ") || undefined}>
                <td className="select-cell"><input type="checkbox" aria-label={`Select ${candidate.symbol}`} checked={picked.has(candidate.symbol)} onChange={() => toggle(candidate.symbol)} /></td>
                <td><strong>{candidate.symbol}</strong>{candidate.watchStatus ? <span className="tag">{candidate.watchStatus}</span> : null}<small>{candidate.name}</small></td>
                <ScoreCell value={candidate.growthScore} coverage={candidate.scoresJson.growth.coverage} />
                <ScoreCell value={candidate.holdScore} coverage={candidate.scoresJson.hold.coverage} />
                <td className="numeric">{money(candidate.metricsJson.price)}</td>
                {shown.has("mom6m") ? <td className="numeric">{pct(candidate.metricsJson.mom6m)}</td> : null}
                <td className="numeric">{pct(candidate.metricsJson.mom12m)}</td>
                {shown.has("fromHigh") ? <td className="numeric">{pct(candidate.metricsJson.fromHigh)}</td> : null}
                {shown.has("adx") ? <td className="numeric">{fixed(candidate.metricsJson.adx14)}</td> : null}
                {shown.has("revGrowth") ? <td className="numeric">{plainPct(candidate.fundamentalsJson?.revenueGrowthTTM)}</td> : null}
                <CapCell fundamentals={candidate.fundamentalsJson} />
                {shown.has("why") ? <td className="discovery-why">{lensScore.strengths.join(" · ") || "—"}{lensScore.concerns.length ? <small className="negative">{lensScore.concerns.join(" · ")}</small> : null}</td> : null}
              </tr>;
            })}</tbody>
          </table></div>
          {candidates.length === 0 ? <EmptyState title="Nothing passed the filters" /> : null}
          {picked.size ? (
            <div className="selection-bar" role="region" aria-label="Selected stocks">
              <strong>{picked.size} selected</strong>
              <button className="button ghost small" type="button" disabled={busy !== null} onClick={watchSelected}><BookmarkPlus size={13} /> Watch</button>
              <button className="button ghost small" type="button" onClick={manualTrade}>Pick strategy</button>
              <button className="button primary small" type="button" disabled={tooMany || busy !== null} title={tooMany ? `Up to ${MAX_AUTO_SYMBOLS} at a time` : "Stockbot picks the strategy for each stock and starts paper trading it"} onClick={autoTrade}><Play size={13} /> {busy === "trade" ? "Starting" : "Paper trade"}</button>
              <button className="icon-button" type="button" aria-label="Clear selection" onClick={() => setPicked(new Set())}><X size={14} /></button>
            </div>
          ) : null}
          {tooMany ? <p className="inline-error">Select at most {MAX_AUTO_SYMBOLS} for automatic strategy selection.</p> : null}
        </section>
      ) : null}
    </>
  );
}

function WatchlistTab() {
  const list = useQuery("discovery:watchlist", fetchWatchlist, { staleAfterMs: 10_000 });
  const config = useQuery("discovery:research-config", fetchResearchConfig, { staleAfterMs: 60_000 });
  const [error, setError] = React.useState<string | null>(null);
  const [asking, setAsking] = React.useState<string | null>(null);
  const [question, setQuestion] = React.useState("");
  const act = async (action: () => Promise<unknown>) => {
    setError(null);
    try { await action(); list.refetch(); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const entries = list.data ?? [];
  return (
    <>
      <div className="toolbar">
        <span className="section-label">Research</span>
        <InfoTip>
          <p>{config.data?.note ?? (config.data?.researchers.length ? `Researchers: ${config.data.researchers.map((item) => item.label ?? item.id).join(", ")}` : "Loading research setup…")}</p>
          <p>Scrapers: {config.data?.scrapers.length ? config.data.scrapers.map((scraper) => scraper.id).join(", ") : "none registered yet (RESEARCH_WEB_SOURCES_JSON)"}</p>
        </InfoTip>
      </div>
      {error ? <p className="inline-error">{error}</p> : null}
      {list.isLoading && !list.data ? <LoadingState title="Loading watchlist" /> : null}
      {list.data && entries.length === 0 ? <EmptyState title="Watchlist is empty" detail="Tick stocks under Find and choose Watch." /> : null}
      {entries.length ? <div className="table-scroll"><table className="data-table discovery-table">
        <thead><tr><th>Stock</th><th>Stage</th><th className="numeric">Growth</th><th className="numeric">Hold</th><th className="numeric">12 mo</th><th className="numeric">Mkt cap</th><th>Research</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{entries.map((entry: WatchEntry) => <tr key={entry.symbol}>
          <td><strong>{entry.symbol}</strong>{entry.note ? <small>{entry.note}</small> : null}</td>
          <td><select value={entry.status} aria-label={`Stage for ${entry.symbol}`} onChange={(event) => act(() => setWatch(entry.symbol, { status: event.target.value as WatchStatus }))}>{WATCH_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}</select></td>
          <td className="numeric">{score(entry.latest?.growthScore ?? null)}</td>
          <td className="numeric">{score(entry.latest?.holdScore ?? null)}</td>
          <td className="numeric">{pct(entry.latest?.metrics.mom12m)}</td>
          <td className="numeric">{cap(entry.latest?.fundamentals?.marketCapMillions)}</td>
          <td className="discovery-why">{entry.research ? <>
            <span className="tag">{entry.research.status}</span>
            {entry.research.resultJson ? <small>{entry.research.resultJson.verdict ? `${entry.research.resultJson.verdict}: ` : ""}{entry.research.resultJson.summary}</small> : entry.research.researcher ? <small>by {entry.research.researcher}</small> : null}
          </> : "—"}</td>
          <td className="discovery-actions">
            {entry.research && ["pending", "claimed"].includes(entry.research.status)
              ? <button className="button ghost small" type="button" onClick={() => act(() => cancelResearch(entry.research!.id))}>Cancel</button>
              : asking === entry.symbol
                ? <span className="discovery-ask"><input autoFocus placeholder="Question (optional)" value={question} onChange={(event) => setQuestion(event.target.value)} /><button className="button primary small" type="button" onClick={() => act(async () => { await requestResearch({ symbol: entry.symbol, question: question || undefined }); setAsking(null); setQuestion(""); })}>Queue</button></span>
                : <button className="button ghost small" type="button" onClick={() => { setAsking(entry.symbol); setQuestion(""); }}><FlaskConical size={13} /> Research</button>}
            <button className="icon-button" type="button" aria-label={`Remove ${entry.symbol}`} onClick={() => act(() => removeWatch(entry.symbol))}><X size={13} /></button>
          </td>
        </tr>)}</tbody>
      </table></div> : null}
    </>
  );
}

export function DiscoveryPage() {
  const [tab, setTab] = React.useState<"find" | "watch">("find");
  return (
    <div className="discovery-page page-stack">
      <header className="page-heading">
        <h1>Discover</h1>
        <div className="segmented" role="tablist">
          <button type="button" className={tab === "find" ? "active" : ""} onClick={() => setTab("find")}>Find</button>
          <button type="button" className={tab === "watch" ? "active" : ""} onClick={() => setTab("watch")}>Watchlist</button>
        </div>
      </header>
      {tab === "find" ? <FindTab /> : <WatchlistTab />}
    </div>
  );
}
