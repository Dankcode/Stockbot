import { formatMetric } from "../../../packages/shared/format.js";
import { StatusPill } from "../../components/data/StatusPill";
import type { SessionSummary } from "../../lib/types";

function dateLabel(value?: number | null) {
  return value ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(value) : "—";
}

export function SessionTable({ sessions, selected, onSelect, onOpen }: {
  sessions: SessionSummary[];
  selected: Set<string>;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
}) {
  return (
    <div className="table-scroll">
      <table className="data-table session-table" aria-label="Sessions">
        <thead><tr><th className="select-cell"><span className="sr-only">Select</span></th><th>Session</th><th>Status</th><th>Symbols</th><th className="numeric">Return</th><th className="numeric">Max DD</th><th className="numeric">Trades</th><th className="numeric">Started</th></tr></thead>
        <tbody>
          {sessions.map((session) => {
            const reason = session.status === "halted" || session.status === "errored" ? session.stopReason ?? session.errorDetail : null;
            return (
              <tr key={session.id} className={`clickable${selected.has(session.id) ? " selected" : ""}`} onClick={(event) => { if (!(event.target as HTMLElement).closest("input,button")) onOpen(session.id); }}>
                <td className="select-cell"><input type="checkbox" checked={selected.has(session.id)} onChange={() => onSelect(session.id)} aria-label={`Select ${session.name}`} /></td>
                <td><button className="table-link" type="button" onClick={() => onOpen(session.id)}>{session.name}</button>{session.mode === "backtest" ? <span className="tag">backtest</span> : null}</td>
                <td title={reason ?? undefined}><StatusPill status={session.status} /></td>
                <td className="muted">{session.symbols.join(", ") || "—"}</td>
                <td className="numeric"><span className={(session.metrics?.returnPercent ?? 0) >= 0 ? "positive" : "negative"}>{formatMetric("returnPercent", session.metrics?.returnPercent)}</span></td>
                <td className="numeric muted">{formatMetric("maxDrawdown", session.metrics?.maxDrawdown)}</td>
                <td className="numeric muted">{formatMetric("tradeCount", session.metrics?.tradeCount)}</td>
                <td className="numeric muted">{dateLabel(session.startedAt ?? session.windowStart)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
