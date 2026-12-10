import * as React from "react";
import { Columns3, History, Play, RefreshCw, SlidersHorizontal } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { EmptyState, ErrorState, LoadingState } from "../../components/states/DataStates";
import { InfoTip } from "../../components/ui/InfoTip";
import { Popover } from "../../components/ui/Popover";
import { Disclosure } from "../../components/ui/Section";
import { useQuery } from "../../lib/query";
import {
  fetchRotation,
  fetchRotationBacktest,
  type RotationBacktest,
  type RotationInputs,
  type RotationRow,
  type RotationScreen
} from "../../lib/rotation";
import { LineChart, Sparkline } from "./RotationCharts";

const percent = (value: number | null | undefined, digits = 1) => (value === null || value === undefined || !Number.isFinite(value) ? "—" : `${(value * 100).toFixed(digits)}%`);
const signed = (value: number | null | undefined, digits = 1) => (value === null || value === undefined || !Number.isFinite(value) ? "—" : `${value >= 0 ? "+" : ""}${(value * 100).toFixed(digits)}%`);
const money = (value: number | null | undefined) => (value === null || value === undefined ? "—" : `$${Math.round(value).toLocaleString()}`);
const tone = (value: number | null | undefined) => (value === null || value === undefined || value === 0 ? "" : value > 0 ? "positive" : "negative");
const day = (time: number) => new Date(time).toISOString().slice(0, 10);
const GATES: [keyof RotationRow, string][] = [["bars", "history"], ["price", "price"], ["adv20", "liquidity"], ["trend", "trend"], ["rsi14", "rsi"]];
type Filter = "all" | "eligible" | "selected";
type Extra = "sector" | "mom3m" | "vol" | "rsi" | "high" | "spark";
const EXTRAS: { id: Extra; label: string }[] = [
  { id: "sector", label: "Sector" }, { id: "mom3m", label: "3m" }, { id: "vol", label: "Volatility" }, { id: "rsi", label: "RSI" }, { id: "high", label: "52w high" }, { id: "spark", label: "60d chart" }
];

function gateState(row: RotationRow, gate: string) {
  const text = row.blockers.join(" ");
  const failed = gate === "history" ? /daily bars/.test(text)
    : gate === "price" ? /price .* below/.test(text)
    : gate === "liquidity" ? /dollar volume|no volume/.test(text)
    : gate === "trend" ? /uptrend/.test(text)
    : /RSI/.test(text);
  return failed ? "no" : "ok";
}

export function RotationPage() {
  const navigate = useNavigate();
  const [inputs, setInputs] = React.useState<RotationInputs>({ top: 10, weighting: "inverse_vol", years: 3, rebalance: 5, stop: 0.15 });
  const [applied, setApplied] = React.useState(inputs);
  const [backtestInputs, setBacktestInputs] = React.useState<RotationInputs | null>(null);
  const [filter, setFilter] = React.useState<Filter>("all");
  const [search, setSearch] = React.useState("");
  const [picked, setPicked] = React.useState<Set<string>>(() => new Set());
  const [extras, setExtras] = React.useState<Set<Extra>>(() => new Set());

  const screen = useQuery<RotationScreen>(`rotation:${applied.top}:${applied.weighting}`, () => fetchRotation(applied), { staleAfterMs: 10 * 60_000 });
  const backtest = useQuery<RotationBacktest>(
    `rotation-backtest:${JSON.stringify(backtestInputs)}`,
    () => fetchRotationBacktest(backtestInputs ?? inputs),
    { enabled: backtestInputs !== null, staleAfterMs: 30 * 60_000 }
  );

  const data = screen.data?.available ? screen.data : null;
  React.useEffect(() => {
    if (data) setPicked(new Set(data.selected));
  }, [data]);

  const set = <K extends keyof RotationInputs>(key: K, value: RotationInputs[K]) => setInputs((current) => ({ ...current, [key]: value }));
  const rank = () => {
    if (JSON.stringify(inputs) === JSON.stringify(applied)) void screen.refetch();
    setApplied(inputs);
  };
  const runBacktest = () => {
    if (JSON.stringify(inputs) === JSON.stringify(backtestInputs)) void backtest.refetch();
    setBacktestInputs(inputs);
  };
  const toggle = (symbol: string) => setPicked((current) => {
    const next = new Set(current);
    if (next.has(symbol)) next.delete(symbol);
    else if (next.size < 20) next.add(symbol);
    return next;
  });
  const toggleExtra = (id: Extra) => setExtras((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const paperTrade = () => navigate(`/sessions?new=1&algorithm=rotation-momentum&symbols=${encodeURIComponent(Array.from(picked).join(", "))}`);

  const rows = React.useMemo(() => {
    if (!data) return [];
    const term = search.trim().toUpperCase();
    return data.rows
      .filter((row) => filter === "all" || (filter === "eligible" ? row.eligible : row.selected))
      .filter((row) => !term || row.symbol.includes(term) || row.sector.toUpperCase().includes(term));
  }, [data, filter, search]);
  const maxScore = data ? Math.max(0.01, ...data.rows.map((row) => Math.abs(row.score ?? 0))) : 1;
  const targets = data ? Object.entries(data.targets).sort((a, b) => b[1] - a[1]) : [];
  const maxWeight = Math.max(0.01, data?.cashWeight ?? 0, ...targets.map(([, weight]) => weight));
  const bt = backtest.data?.available ? backtest.data : null;

  return (
    <div className="rotation-page page-stack">
      <header className="page-heading">
        <div className="title-row">
          <h1>Rotation</h1>
          {data ? <span className={`tag ${data.regime.riskOn ? "positive" : data.regime.riskOn === false ? "negative" : ""}`}>{data.regime.riskOn ? "risk on" : data.regime.riskOn === false ? "risk off · cash" : "regime unmeasured"}</span> : null}
          {data ? (
            <InfoTip>
              <p>Ranks the universe on momentum and trend, owns the leaders and holds cash in a downtrend.</p>
              <p>{data.survivorshipWarning}{data.errors.length ? ` ${data.errors.length} of ${data.requested} symbols returned no bars and were left out.` : ""}</p>
              <p>As of {day(data.asOf)} · {data.sources.join(" · ") || "provider"}</p>
            </InfoTip>
          ) : null}
        </div>
        <div className="page-actions">
          <Popover align="end" triggerClassName="button secondary" trigger={<><SlidersHorizontal size={13} /> Parameters</>}>
            <div className="field-grid rotation-params">
              <label className="field"><span>Positions</span><input type="number" min={1} max={40} value={inputs.top} onChange={(event) => set("top", Number(event.target.value))} /></label>
              <label className="field"><span>Weighting</span><select value={inputs.weighting} onChange={(event) => set("weighting", event.target.value as RotationInputs["weighting"])}><option value="inverse_vol">Inverse volatility</option><option value="equal">Equal</option></select></label>
              <label className="field"><span>Backtest years</span><input type="number" min={1} max={7} step={0.5} value={inputs.years} onChange={(event) => set("years", Number(event.target.value))} /></label>
              <label className="field"><span>Rebalance days</span><input type="number" min={1} max={63} value={inputs.rebalance} onChange={(event) => set("rebalance", Number(event.target.value))} /></label>
              <label className="field"><span>Trailing stop</span><input type="number" min={0} max={0.9} step={0.01} value={inputs.stop} onChange={(event) => set("stop", Number(event.target.value))} /></label>
            </div>
          </Popover>
          <button className="button secondary" type="button" onClick={rank} disabled={screen.isFetching}><RefreshCw size={13} className={screen.isFetching ? "spin" : undefined} /> Rank</button>
          <button className="button secondary" type="button" onClick={runBacktest} disabled={backtest.isFetching}><History size={13} /> {backtest.isFetching ? "Testing" : "Backtest"}</button>
          <button className="button primary" type="button" onClick={paperTrade} disabled={picked.size === 0}><Play size={13} /> Paper trade{picked.size ? <span className="count">{picked.size}</span> : null}</button>
        </div>
      </header>

      {screen.isLoading && !screen.data ? <LoadingState title="Fetching daily bars" /> : null}
      {screen.error && !screen.data ? <ErrorState title="Rotation unavailable" detail={screen.error.message} onRetry={rank} /> : null}
      {screen.data && !screen.data.available ? <EmptyState title="No ranking without real bars" detail={`${screen.data.reason} Connect a data provider in Settings.`} /> : null}

      {data ? <>
        <section className="rotation-hero">
          <div className="figures">
            {bt ? <>
              <div className="metric"><span className="metric-label">Return {day(bt.start).slice(0, 4)}–{day(bt.end).slice(0, 4)}</span><strong className={`metric-value ${tone(bt.metrics.strategy.returnPercent)}`}>{bt.metrics.strategy.returnPercent >= 0 ? "+" : ""}{bt.metrics.strategy.returnPercent.toFixed(1)}%</strong></div>
              <div className="metric"><span className="metric-label">SPY</span><strong className="metric-value">{bt.metrics.SPY ? `${bt.metrics.SPY.returnPercent.toFixed(1)}%` : "—"}</strong></div>
              <div className="metric"><span className="metric-label">Sharpe</span><strong className="metric-value">{bt.metrics.strategy.sharpe?.toFixed(2) ?? "—"}</strong></div>
              <div className="metric"><span className="metric-label">Max DD</span><strong className="metric-value">{bt.metrics.strategy.maxDrawdown.toFixed(1)}%</strong></div>
            </> : <>
              <div className="metric"><span className="metric-label">Ranked</span><strong className="metric-value">{data.scored}</strong></div>
              <div className="metric"><span className="metric-label">Pass gates</span><strong className="metric-value">{data.eligibleCount}</strong></div>
              <div className="metric"><span className="metric-label">Selected</span><strong className="metric-value">{data.selected.length}</strong></div>
              <div className="metric"><span className="metric-label">Cash</span><strong className="metric-value">{percent(data.cashWeight, 0)}</strong></div>
            </>}
          </div>
          <div className="rotation-regime">
            <span className="section-label">{data.regime.benchmark} vs {data.regime.window}-day mean · {signed(data.regime.distance)}</span>
            <LineChart
              label={`${data.regime.benchmark} against its ${data.regime.window}-day mean`}
              height={150}
              times={data.regimeSeries.map((point) => point.time)}
              series={[{ values: data.regimeSeries.map((point) => point.sma), className: "sma" }, { values: data.regimeSeries.map((point) => point.close), className: "bench", dot: true }]}
              bands={data.regimeSeries.map((point) => (point.sma === null ? null : point.close > point.sma))}
              format={(value) => Math.round(value).toString()}
            />
          </div>
        </section>

        <Disclosure summary={`Target book · ${targets.length} ${targets.length === 1 ? "name" : "names"}`}>
          <div className="rotation-targets">
            {targets.map(([symbol, weight]) => <div key={symbol} className="rotation-target"><span>{symbol}</span><i><b style={{ width: `${(weight / maxWeight) * 100}%` }} /></i><span className="numeric">{percent(weight)}</span></div>)}
            <div className="rotation-target cash"><span>Cash</span><i><b style={{ width: `${(data.cashWeight / maxWeight) * 100}%` }} /></i><span className="numeric">{percent(data.cashWeight)}</span></div>
          </div>
        </Disclosure>

        <section aria-label="Ranked universe">
          <div className="toolbar results-toolbar">
            <div className="segmented">
              {(["all", "eligible", "selected"] as Filter[]).map((value) => <button key={value} type="button" className={filter === value ? "active" : undefined} onClick={() => setFilter(value)}>{value[0].toUpperCase() + value.slice(1)}</button>)}
            </div>
            <input type="search" placeholder="Symbol or sector" value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Filter symbols" />
            <span className="toolbar-spacer" />
            <span className="muted">{rows.length} of {data.rows.length}</span>
            <Popover align="end" triggerClassName="button ghost small" trigger={<><Columns3 size={13} /> Columns</>}>
              {EXTRAS.map((column) => <label key={column.id} className="check column-option"><input type="checkbox" checked={extras.has(column.id)} onChange={() => toggleExtra(column.id)} /> {column.label}</label>)}
            </Popover>
          </div>
          <div className="table-scroll rotation-table-wrap">
            <table className="data-table">
              <thead><tr>
                <th className="select-cell"><span className="sr-only">Select</span></th><th className="numeric">#</th><th>Symbol</th>
                {extras.has("sector") ? <th>Sector</th> : null}
                <th>Score</th><th className="numeric">12–1m</th><th className="numeric">6m</th>
                {extras.has("mom3m") ? <th className="numeric">3m</th> : null}
                {extras.has("vol") ? <th className="numeric">Vol</th> : null}
                {extras.has("rsi") ? <th className="numeric">RSI</th> : null}
                {extras.has("high") ? <th className="numeric">52w</th> : null}
                {extras.has("spark") ? <th>60d</th> : null}
                <th className="numeric">Weight</th><th>Gates</th>
              </tr></thead>
              <tbody>
                {rows.map((row) => {
                  const value = row.score ?? 0;
                  const width = (Math.abs(value) / maxScore) * 30;
                  return (
                    <tr key={row.symbol} className={row.selected ? "selected" : row.eligible ? undefined : "blocked"} title={row.blockers.join("; ") || row.note || undefined}>
                      <td className="select-cell"><input type="checkbox" aria-label={`Select ${row.symbol}`} checked={picked.has(row.symbol)} onChange={() => toggle(row.symbol)} /></td>
                      <td className="numeric muted">{row.rank}</td>
                      <td><strong>{row.symbol}</strong></td>
                      {extras.has("sector") ? <td className="muted">{row.sector}</td> : null}
                      <td><span className="score-bar"><span className="numeric">{row.score === null ? "—" : value.toFixed(2)}</span><i>{row.score === null ? null : <b className={value < 0 ? "neg" : undefined} style={value >= 0 ? { left: 30, width } : { left: 30 - width, width }} />}</i></span></td>
                      <td className={`numeric ${tone(row.mom12_1)}`}>{percent(row.mom12_1, 0)}</td>
                      <td className={`numeric ${tone(row.mom6m)}`}>{percent(row.mom6m, 0)}</td>
                      {extras.has("mom3m") ? <td className={`numeric ${tone(row.mom3m)}`}>{percent(row.mom3m, 0)}</td> : null}
                      {extras.has("vol") ? <td className="numeric">{percent(row.vol20, 0)}</td> : null}
                      {extras.has("rsi") ? <td className="numeric">{row.rsi14 === null ? "—" : row.rsi14.toFixed(0)}</td> : null}
                      {extras.has("high") ? <td className="numeric">{percent(row.fromHigh, 0)}</td> : null}
                      {extras.has("spark") ? <td><Sparkline values={row.spark} /></td> : null}
                      <td className="numeric">{row.weight ? percent(row.weight) : ""}</td>
                      <td><span className="gates">{GATES.map(([, gate]) => <i key={gate} className={gateState(row, gate)} title={gate} />)}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </> : null}

      {backtestInputs && backtest.isLoading && !backtest.data ? <LoadingState title="Walking forward through the universe" /> : null}
      {backtest.error && !backtest.data ? <ErrorState title="Backtest failed" detail={backtest.error.message} onRetry={runBacktest} /> : null}
      {backtest.data && !backtest.data.available ? <EmptyState title="Backtest unavailable" detail={backtest.data.reason} /> : null}
      {bt ? (
        <section aria-label="Backtest">
          <header className="section-head">
            <h2 className="section-label">Backtest {day(bt.start)} → {day(bt.end)}</h2>
            <InfoTip align="end"><p>{money(bt.settings.startingEquity)} start · rebalance every {bt.settings.rebalanceEvery} days · {percent(bt.settings.trailingStop, 0)} trailing stop · {bt.settings.fillModel.slippageBps} bps slippage · fills at the next open.</p>{bt.unfilledRebalance ? <p>The rebalance decided on {day(bt.unfilledRebalance.time)} is unfilled: there is no next open to fill it at.</p> : null}</InfoTip>
          </header>
          <LineChart label="Strategy equity against SPY" height={240} times={bt.equityCurve.map((point) => point.time)}
            series={[{ values: bt.benchmarkCurve.map((point) => point.equity), className: "bench" }, { values: bt.equityCurve.map((point) => point.equity), className: "strat", dot: true }]}
            format={(value) => `$${Math.round(value / 1000)}k`} />
          <LineChart label="Strategy drawdown" height={80} zero area times={bt.drawdown.map((point) => point.time)}
            series={[{ values: bt.drawdown.map((point) => point.value), className: "dd" }]} format={(value) => `${Math.round(value * 100)}%`} />
          <Disclosure summary="Metrics, trades and rebalances">
            <table className="data-table rotation-metrics">
              <thead><tr><th /><th className="numeric">Strategy</th><th className="numeric">SPY</th><th className="numeric">Cash</th></tr></thead>
              <tbody>
                {([["Return", "returnPercent", "%"], ["Max drawdown", "maxDrawdown", "%"], ["Sharpe", "sharpe", ""], ["Sortino", "sortino", ""], ["Exposure", "exposurePercent", "%"], ["Trades", "tradeCount", ""], ["Win rate", "winRate", "%"], ["Avg trade", "avgTradePercent", "%"]] as const).map(([label, key, unit]) => (
                  <tr key={key}><td className="muted">{label}</td>{(["strategy", "SPY", "cash"] as const).map((method) => {
                    const value = bt.metrics[method]?.[key];
                    return <td key={method} className={`numeric ${method === "strategy" && key === "returnPercent" ? tone(value) : ""}`}>{value === null || value === undefined ? "—" : `${Number(value).toFixed(unit === "%" || key === "sharpe" || key === "sortino" ? 2 : 0)}${unit}`}</td>;
                  })}</tr>
                ))}
              </tbody>
            </table>
            <div className="rotation-bt-tables">
              <div className="table-scroll short"><table className="data-table"><thead><tr><th>Date</th><th>Symbol</th><th>Side</th><th className="numeric">Qty</th><th className="numeric">Price</th><th>Reason</th><th className="numeric">P&amp;L</th></tr></thead>
                <tbody>{bt.trades.slice().reverse().slice(0, 60).map((trade, index) => <tr key={`${trade.time}-${trade.symbol}-${index}`}><td className="muted">{day(trade.time)}</td><td>{trade.symbol}</td><td className={trade.side === "buy" ? "positive" : "negative"}>{trade.side}</td><td className="numeric">{trade.quantity.toFixed(2)}</td><td className="numeric">{trade.price.toFixed(2)}</td><td className="muted">{trade.reason.replace(/_/g, " ")}</td><td className={`numeric ${tone(trade.pnlPercent)}`}>{trade.pnlPercent === null ? "" : `${trade.pnlPercent.toFixed(1)}%`}</td></tr>)}</tbody>
              </table></div>
              <div className="table-scroll short"><table className="data-table"><thead><tr><th>Date</th><th>Regime</th><th>Selection</th></tr></thead>
                <tbody>{bt.rebalances.slice().reverse().map((entry) => <tr key={entry.time}><td className="muted">{day(entry.time)}</td><td className={entry.riskOn ? "positive" : "negative"}>{entry.riskOn ? "on" : "off"}</td><td className="muted">{entry.selected.join(" ") || "cash"}</td></tr>)}</tbody>
              </table></div>
            </div>
          </Disclosure>
        </section>
      ) : null}
    </div>
  );
}
