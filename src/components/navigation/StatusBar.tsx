import { Activity, Octagon } from "lucide-react";
import * as React from "react";
import { formatMoney, formatPercent } from "../../../packages/shared/format.js";
import { api, getAccountId } from "../../lib/api";
import { useOverviewQuery } from "../../lib/overview";
import { invalidateQueries } from "../../lib/query";
import type { StreamStatus } from "../../lib/useEventStream";
import { Popover } from "../ui/Popover";

/** The top bar: wordmark, Paper tag, equity, one status dot (details on click) and Halt. */
export function StatusBar({ streamStatus }: { streamStatus: StreamStatus }) {
  const accountId = getAccountId();
  const overview = useOverviewQuery();
  const [halting, setHalting] = React.useState(false);
  const [haltError, setHaltError] = React.useState<string | null>(null);
  const configured = overview.data?.dataHealth.filter((provider) => provider.configured !== false) ?? [];
  const dataHealthy = configured.some((provider) => provider.status === "healthy");
  const running = overview.data?.activeSessions.length ?? null;
  const risk = overview.data?.riskBudget?.usedPercent ?? overview.data?.portfolio?.riskUsedPercent ?? null;
  const tone = !overview.data ? "" : !dataHealthy ? "bad" : (risk ?? 0) >= 85 || streamStatus !== "open" ? "warn" : "ok";
  const summary = !overview.data ? "Status loading" : `${running} running, risk ${formatPercent(risk, { precision: 0 })} used, data ${dataHealthy ? "healthy" : "unavailable"}`;

  const haltAll = async () => {
    if (!window.confirm("Halt all running sessions? Open positions will be held.")) return;
    setHalting(true);
    setHaltError(null);
    try {
      await api.post(`/accounts/${accountId}/halt-all`, { liquidate: false });
      invalidateQueries("sessions");
    } catch (error) {
      setHaltError(error instanceof Error ? error.message : "Unable to halt sessions.");
    } finally {
      setHalting(false);
    }
  };

  return (
    <header className="top-bar">
      <a className="brand" href="/" aria-label="Stockbot overview"><Activity size={17} aria-hidden="true" /><span>Stockbot</span></a>
      <span className="mode-tag">Paper</span>
      <span className="top-bar-spacer" />
      <span className="top-equity" title="Account equity">{formatMoney(overview.data?.portfolio?.equity)}</span>
      <Popover align="end" label={summary} triggerClassName="status-trigger" trigger={<span className={`status-dot-lg ${tone}`} aria-hidden="true" />}>
        <dl className="status-details">
          <dt>Running</dt><dd>{running ?? "—"}</dd>
          <dt>Risk used</dt><dd>{formatPercent(risk, { precision: 1 })}</dd>
          <dt>Market data</dt><dd className={dataHealthy ? "positive" : "negative"}>{overview.data ? (dataHealthy ? "Healthy" : "Unavailable") : "—"}</dd>
          <dt>Updates</dt><dd>{streamStatus === "open" ? "Live" : "Polling"}</dd>
        </dl>
      </Popover>
      <button className="button destructive small" type="button" onClick={haltAll} disabled={halting} title={haltError ?? "Halt every running session"}>
        <Octagon size={13} aria-hidden="true" /> {halting ? "Halting" : "Halt"}
      </button>
      {haltError ? <span className="sr-only" role="alert">{haltError}</span> : null}
    </header>
  );
}
