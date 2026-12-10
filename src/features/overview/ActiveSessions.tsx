import { Pause, Play, Square } from "lucide-react";
import { Link } from "react-router-dom";
import * as React from "react";
import { formatMetric } from "../../../packages/shared/format.js";
import { StatusPill } from "../../components/data/StatusPill";
import { api } from "../../lib/api";
import { invalidateQueries } from "../../lib/query";
import type { SessionSummary } from "../../lib/types";

function duration(startedAt?: number | null) {
  if (!startedAt) return "—";
  const minutes = Math.max(0, Math.floor((Date.now() - startedAt) / 60_000));
  const days = Math.floor(minutes / 1_440);
  if (days >= 1) return `${days}d`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export function ActiveSessions({ sessions }: { sessions: SessionSummary[] }) {
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const act = async (session: SessionSummary, action: "pause" | "resume" | "stop") => {
    if (action === "stop" && !window.confirm(`Stop ${session.name}?`)) return;
    setBusyId(session.id);
    setError(null);
    try {
      await api.post(`/sessions/${session.id}/${action}`);
      invalidateQueries("sessions");
      invalidateQueries("overview");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : `Unable to ${action} session.`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="table-scroll">
      <table className="data-table" aria-label="Running sessions">
        <thead><tr><th>Session</th><th>Symbols</th><th className="numeric">Return</th><th className="numeric">Age</th><th><span className="sr-only">Controls</span></th></tr></thead>
        <tbody>
          {sessions.map((session) => (
            <tr key={session.id}>
              <td><span className="session-cell"><StatusPill status={session.status} /><Link className="table-link" to={`/sessions/${session.id}`}>{session.name}</Link></span></td>
              <td className="muted">{session.symbols.join(", ")}</td>
              <td className="numeric"><span className={(session.metrics?.returnPercent ?? 0) >= 0 ? "positive" : "negative"}>{formatMetric("returnPercent", session.metrics?.returnPercent)}</span></td>
              <td className="numeric muted">{duration(session.startedAt)}</td>
              <td className="row-actions">
                {session.status === "paused"
                  ? <button className="icon-button" type="button" aria-label={`Resume ${session.name}`} title="Resume" disabled={busyId === session.id} onClick={() => void act(session, "resume")}><Play size={14} /></button>
                  : <button className="icon-button" type="button" aria-label={`Pause ${session.name}`} title="Pause" disabled={busyId === session.id || session.status !== "running"} onClick={() => void act(session, "pause")}><Pause size={14} /></button>}
                <button className="icon-button destructive" type="button" aria-label={`Stop ${session.name}`} title="Stop" disabled={busyId === session.id} onClick={() => void act(session, "stop")}><Square size={12} /></button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {error ? <p className="inline-error" role="alert">{error}</p> : null}
    </div>
  );
}
