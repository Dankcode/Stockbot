import { SlidersHorizontal, X } from "lucide-react";
import { Popover } from "../../components/ui/Popover";

export type SessionFilterState = {
  status: string;
  mode: string;
  algorithm: string;
  days: string;
};

const LABELS: Record<keyof SessionFilterState, (value: string) => string> = {
  status: (value) => value[0].toUpperCase() + value.slice(1),
  mode: (value) => value[0].toUpperCase() + value.slice(1),
  algorithm: (value) => value,
  days: (value) => `Last ${value} days`
};

/** One Filters button; active filters show as removable chips beside it. */
export function SessionFilters({ value, algorithms, onChange }: { value: SessionFilterState; algorithms: string[]; onChange: (next: SessionFilterState) => void }) {
  const update = (key: keyof SessionFilterState, next: string) => onChange({ ...value, [key]: next });
  const active = (Object.keys(value) as (keyof SessionFilterState)[]).filter((key) => value[key]);
  return (
    <div className="toolbar" aria-label="Session filters">
      <Popover triggerClassName="button secondary small" trigger={<><SlidersHorizontal size={13} /> Filters{active.length ? <span className="count">{active.length}</span> : null}</>}>
        <div className="field-grid filter-grid">
          <label className="field"><span>Status</span><select value={value.status} onChange={(event) => update("status", event.target.value)}><option value="">All</option><option value="running">Running</option><option value="paused">Paused</option><option value="halted">Halted</option><option value="stopped">Stopped</option><option value="errored">Errored</option></select></label>
          <label className="field"><span>Mode</span><select value={value.mode} onChange={(event) => update("mode", event.target.value)}><option value="">All</option><option value="paper">Paper</option><option value="backtest">Backtest</option></select></label>
          <label className="field"><span>Algorithm</span><select value={value.algorithm} onChange={(event) => update("algorithm", event.target.value)}><option value="">All</option>{algorithms.map((algorithm) => <option key={algorithm} value={algorithm}>{algorithm}</option>)}</select></label>
          <label className="field"><span>Started</span><select value={value.days} onChange={(event) => update("days", event.target.value)}><option value="">Any time</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option></select></label>
        </div>
      </Popover>
      {active.map((key) => (
        <span className="chip" key={key}>{LABELS[key](value[key])}<button type="button" aria-label={`Clear ${key} filter`} onClick={() => update(key, "")}><X size={11} /></button></span>
      ))}
    </div>
  );
}
