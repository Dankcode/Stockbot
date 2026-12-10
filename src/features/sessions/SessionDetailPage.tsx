import { ArrowLeft, MoreHorizontal, Octagon, Pause, Play } from "lucide-react";
import * as React from "react";
import { Link, useParams } from "react-router-dom";
import { formatMoney, formatPercent, formatQty } from "../../../packages/shared/format.js";
import { Metric } from "../../components/data/Metric";
import { StatusPill } from "../../components/data/StatusPill";
import { Timeline } from "../../components/data/Timeline";
import { EmptyState, ErrorState, LoadingState, StaleBadge } from "../../components/states/DataStates";
import { InfoTip } from "../../components/ui/InfoTip";
import { Menu } from "../../components/ui/Menu";
import { api } from "../../lib/api";
import { describeReason } from "../../lib/orderReasons";
import { invalidateQueries, useQuery } from "../../lib/query";
import { fetchPickForSession } from "../../lib/strategyPicks";
import { SessionActivity } from "./SessionActivity";
import { SessionChartPanel } from "./SessionChartPanel";
import {
  equitySeriesFrom,
  fetchSession,
  fetchSessionEquity,
  fetchSessionEvents,
  fetchSessionOrders,
  risksForChart,
  tradesForChart
} from "./sessionData";

type DetailTab = "trades" | "events" | "config";

function timestamp(value?: number | null) {
  return value ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(value) : "—";
}

export function SessionDetailPage() {
  const { sessionId = "" } = useParams();
  const [tab, setTab] = React.useState<DetailTab>("trades");
  const [halting, setHalting] = React.useState(false);
  const [starting, setStarting] = React.useState(false);
  const [haltError, setHaltError] = React.useState<string | null>(null);
  // A running session changes underneath the page; poll so new trades appear without a reload.
  const live = { enabled: Boolean(sessionId), staleAfterMs: 15_000, refreshMs: 30_000 };
  const detail = useQuery(`session:${sessionId}`, () => fetchSession(sessionId), live);
  const equity = useQuery(`session:${sessionId}:equity`, () => fetchSessionEquity(sessionId), live);
  const orders = useQuery(`session:${sessionId}:orders`, () => fetchSessionOrders(sessionId), live);
  const events = useQuery(`session:${sessionId}:events`, () => fetchSessionEvents(sessionId), live);
  const autoPick = useQuery(`session:${sessionId}:auto-pick`, () => fetchPickForSession(sessionId), { staleAfterMs: 300_000 });

  const series = React.useMemo(() => detail.data && equity.data ? equitySeriesFrom(equity.data, detail.data) : [], [detail.data, equity.data]);
  // Final metrics are only written when a paper session ends; until then derive
  // the live figures from the equity curve and the order ledger.
  const liveMetrics = React.useMemo(() => {
    const points = series[0]?.points ?? [];
    const values = points.map((point) => Number(point.equity)).filter((value) => Number.isFinite(value) && value > 0);
    let peak = values[0] ?? 0;
    let drawdown = 0;
    for (const value of values) {
      peak = Math.max(peak, value);
      if (peak > 0) drawdown = Math.max(drawdown, ((peak - value) / peak) * 100);
    }
    return {
      returnPercent: values.length > 1 ? ((values[values.length - 1] / values[0]) - 1) * 100 : null,
      maxDrawdown: values.length > 1 ? drawdown : null,
      tradeCount: orders.data ? orders.data.filter((order) => order.status === "filled").length : null
    };
  }, [orders.data, series]);

  const refresh = () => { invalidateQueries(`session:${sessionId}`); invalidateQueries("sessions"); invalidateQueries("overview"); };
  const start = async () => {
    setStarting(true);
    setHaltError(null);
    try { await api.post(`/sessions/${sessionId}/start`); refresh(); } catch (error) { setHaltError(error instanceof Error ? error.message : "Unable to start session."); } finally { setStarting(false); }
  };
  const setPaused = async (paused: boolean) => {
    setStarting(true);
    setHaltError(null);
    try { await api.post(`/sessions/${sessionId}/${paused ? "pause" : "resume"}`); refresh(); } catch (error) { setHaltError(error instanceof Error ? error.message : `Unable to ${paused ? "pause" : "resume"} session.`); } finally { setStarting(false); }
  };
  const halt = async () => {
    if (!detail.data || !window.confirm(`Halt ${detail.data.name}? Open positions will be held.`)) return;
    setHalting(true);
    setHaltError(null);
    try { await api.post(`/sessions/${sessionId}/halt`, { liquidate: false }); refresh(); } catch (error) { setHaltError(error instanceof Error ? error.message : "Unable to halt session."); } finally { setHalting(false); }
  };

  if (detail.isLoading) return <LoadingState title="Loading session" />;
  if (detail.error || !detail.data) return <ErrorState title="Session unavailable" detail={detail.error?.message} onRetry={detail.refetch} />;
  const session = detail.data;
  const haltReason = session.stopReason ?? session.errorDetail;
  const pick = autoPick.data;
  return (
    <div className="session-detail page-stack">
      <header className="detail-heading">
        <div>
          <Link className="back-link" to="/sessions"><ArrowLeft size={13} /> Sessions</Link>
          <div className="title-row">
            <h1>{session.name}</h1>
            <StatusPill status={session.status} />
            {pick ? (
              <InfoTip label="Why this strategy">
                <h4>Chosen automatically{pick.outcome === "fallback" ? " (fallback)" : ""}</h4>
                <p>{pick.reason}</p>
                {pick.selectionExperimentId ? <p>Evidence: experiments {pick.selectionExperimentId}{pick.holdoutExperimentId ? ` and ${pick.holdoutExperimentId}` : ""}.</p> : null}
              </InfoTip>
            ) : null}
          </div>
        </div>
        <div className="page-actions">
          {session.status === "draft" ? <button className="button primary" type="button" onClick={() => void start()} disabled={starting}><Play size={14} />{starting ? "Starting" : "Start"}</button> : null}
          {session.status === "running" ? <button className="button secondary" type="button" onClick={() => void setPaused(true)} disabled={starting}><Pause size={14} /> Pause</button> : null}
          {session.status === "paused" ? <button className="button primary" type="button" onClick={() => void setPaused(false)} disabled={starting}><Play size={14} /> Resume</button> : null}
          {session.status === "running" || session.status === "paused" ? <button className="button destructive" type="button" onClick={halt} disabled={halting}><Octagon size={14} />{halting ? "Halting" : "Halt"}</button> : null}
          <Menu align="end" label="More actions" triggerClassName="icon-button" trigger={<MoreHorizontal size={16} />} items={[
            { label: tab === "config" ? "Hide config" : "View config", onSelect: () => setTab(tab === "config" ? "trades" : "config") }
          ]} />
        </div>
      </header>
      <p className="session-meta">{session.symbols.join(", ")} · {session.mode} · {session.barInterval} · {timestamp(session.startedAt ?? session.windowStart)} – {timestamp(session.endedAt ?? session.windowEnd)} · {session.algorithmVersionId ?? "—"}</p>
      {haltError ? <p className="inline-error" role="alert">{haltError}</p> : null}
      {session.status === "halted" ? <p className="inline-error" role="alert"><strong>Halted.</strong> {haltReason ?? "No halt reason returned."}</p> : null}
      {session.status === "errored" && session.errorDetail ? <p className="inline-error" role="alert"><strong>Errored.</strong> {session.errorDetail}{/server restarted/i.test(session.errorDetail) ? " Running sessions stop on restart unless the server runs with RESTART_RUNNING_SESSIONS=true." : ""}</p> : null}

      <section className="figures" aria-label="Session metrics">
        <Metric compact metric="returnPercent" label="Return" value={session.metrics?.returnPercent ?? liveMetrics.returnPercent} />
        <Metric compact metric="maxDrawdown" label="Max drawdown" value={session.metrics?.maxDrawdown ?? liveMetrics.maxDrawdown} />
        <Metric compact metric="sharpe" label="Sharpe" value={session.metrics?.sharpe} />
        <Metric compact metric="winRate" label="Win rate" value={session.metrics?.winRate} />
        <Metric compact metric="tradeCount" label={session.metrics?.tradeCount != null ? "Trades" : "Fills"} value={session.metrics?.tradeCount ?? liveMetrics.tradeCount} />
        <div className="metric compact"><span className="metric-label">vs SPY</span><strong className={`metric-value ${(session.metrics?.vsSpy ?? 0) >= 0 ? "positive" : "negative"}`}>{formatPercent(session.metrics?.vsSpy, { signed: true, precision: 2 })}</strong></div>
      </section>

      {session.status !== "draft" ? <SessionActivity session={session} orders={orders.data ?? []} equity={equity.data} /> : null}

      <section className="session-chart" aria-label="Normalized equity">
        {equity.isStale ? <StaleBadge updatedAt={equity.updatedAt} /> : null}
        {equity.isLoading ? <LoadingState title="Loading equity" /> : null}
        {equity.error && !equity.data ? <ErrorState detail={equity.error.message} onRetry={equity.refetch} /> : null}
        {series.length ? <SessionChartPanel series={series} trades={tradesForChart(orders.data ?? [])} riskEvents={risksForChart(events.data ?? [])} interval={session.barInterval} /> : equity.data ? <EmptyState title="No equity yet" detail={session.mode === "paper" ? "The curve starts at the session's first check." : "This session has no recorded equity."} /> : null}
      </section>

      <section className="session-ledger" aria-label="Ledger">
        {tab !== "config" ? (
          <div className="segmented" role="tablist">
            {(["trades", "events"] as DetailTab[]).map((item) => <button key={item} className={tab === item ? "active" : ""} role="tab" aria-selected={tab === item} type="button" onClick={() => setTab(item)}>{item === "trades" ? "Trades" : "Events"}</button>)}
          </div>
        ) : null}
        <div className="ledger-body">
          {tab === "trades" ? (
            orders.isLoading ? <LoadingState title="Loading trades" /> : orders.error && !orders.data ? <ErrorState detail={orders.error.message} onRetry={orders.refetch} /> : orders.data?.length ? (
              <div className="table-scroll"><table className="data-table"><thead><tr><th>Time</th><th>Order</th><th>Status</th><th className="numeric">Qty</th><th className="numeric">Fill</th><th>Reason</th></tr></thead><tbody>{orders.data.map((order) => <tr key={order.id}><td className="muted">{timestamp(order.filledAt ?? order.submittedAt)}</td><td><span className={order.side === "buy" ? "positive" : "negative"}>{order.side.toUpperCase()}</span> {order.symbol}</td><td className="muted">{order.status}</td><td className="numeric">{formatQty(order.qty)}</td><td className="numeric">{formatMoney(order.filledAvgPrice)}</td><td className="muted">{order.rejectReason ? <span className="negative" title={order.rejectReason}>{describeReason(order.rejectReason)}</span> : order.signalReason ?? "—"}</td></tr>)}</tbody></table></div>
            ) : <EmptyState title="No orders yet" />
          ) : null}
          {tab === "events" ? events.isLoading ? <LoadingState title="Loading events" /> : events.error && !events.data ? <ErrorState detail={events.error.message} onRetry={events.refetch} /> : events.data?.length ? <Timeline items={events.data} /> : <EmptyState title="No events" /> : null}
          {tab === "config" ? <pre className="config-view">{JSON.stringify({ algorithmVersionId: session.algorithmVersionId, symbols: session.symbols, params: session.params, fillModel: session.fillModel, riskProfile: session.riskProfile, schedule: session.schedule }, null, 2)}</pre> : null}
        </div>
      </section>
    </div>
  );
}
