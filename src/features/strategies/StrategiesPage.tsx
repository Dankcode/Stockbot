import { ChevronRight, Download, FileUp, MoreHorizontal, ToggleLeft, ToggleRight } from "lucide-react";
import * as React from "react";
import { Link, useNavigate } from "react-router-dom";
import { EmptyState, ErrorState, LoadingState, StaleBadge } from "../../components/states/DataStates";
import { Popover } from "../../components/ui/Popover";
import { Section } from "../../components/ui/Section";
import { api } from "../../lib/api";
import { invalidateQuery, useQuery } from "../../lib/query";
import type { Algorithm } from "../../lib/types";
import { fetchAlgorithms } from "./algorithmData";
import { readStrategyFile } from "./algorithmFiles";

export function StrategiesPage() {
  const navigate = useNavigate();
  const algorithms = useQuery("algorithms:list", fetchAlgorithms, { staleAfterMs: 60_000 });
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [uploading, setUploading] = React.useState(false);
  const [overwrite, setOverwrite] = React.useState(false);
  const [showControls, setShowControls] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const inputRef = React.useRef<HTMLInputElement>(null);
  const families = React.useMemo(() => {
    const groups = new Map<string, Algorithm[]>();
    for (const algorithm of algorithms.data ?? []) {
      if (!showControls && algorithm.role === "control") continue;
      const needle = search.trim().toLowerCase();
      if (needle && ![algorithm.name, algorithm.id, algorithm.description ?? ""].some((text) => text.toLowerCase().includes(needle))) continue;
      const family = algorithm.plugin?.id ?? (algorithm.uploaded ? "Uploaded" : "Local");
      groups.set(family, [...(groups.get(family) ?? []), algorithm]);
    }
    return [...groups.entries()]
      .map(([name, methods]) => ({ name, methods: [...methods].sort((left, right) => left.name.localeCompare(right.name)) }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }, [algorithms.data, showControls, search]);

  const toggle = async (algorithm: Algorithm) => {
    setBusy(algorithm.id);
    setError(null);
    try {
      await api.patch(`/algorithms/${algorithm.id}`, { enabled: !algorithm.enabled });
      invalidateQuery("algorithms:list");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to update strategy.");
    } finally {
      setBusy(null);
    }
  };

  const upload = async (file?: File) => {
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      const payload = await readStrategyFile(file);
      const installed = await api.post<Algorithm>("/algorithms", { ...payload, overwrite });
      invalidateQuery("algorithms:list");
      navigate(`/strategies/${encodeURIComponent(installed.id)}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to upload strategy.");
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <div className="strategies-page page-stack">
      <header className="page-heading">
        <div><h1>Strategies</h1>{algorithms.isStale ? <StaleBadge updatedAt={algorithms.updatedAt} /> : null}</div>
        <div className="toolbar">
          <input className="strategy-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search" aria-label="Filter strategies" />
          <label className="check"><input type="checkbox" checked={showControls} onChange={(event) => setShowControls(event.target.checked)} /> Controls</label>
          <Popover align="end" label="Upload and starter file" triggerClassName="icon-button" trigger={<MoreHorizontal size={16} />}>
            <div className="strategy-upload">
              <button className="menu-item" type="button" disabled={uploading} onClick={() => inputRef.current?.click()}><FileUp size={14} /> {uploading ? "Uploading…" : "Upload .js"}</button>
              <a className="menu-item" download href="/stockbot-strategy-template.js"><Download size={14} /> Starter file</a>
              <div className="menu-sep" />
              <label className="check"><input type="checkbox" checked={overwrite} onChange={(event) => setOverwrite(event.target.checked)} /> Replace a file with the same name</label>
              <p className="muted">Uploads need the API token from <Link to="/settings">Settings</Link>. Strategies stay long-only and run through the paper/backtest engine.</p>
            </div>
          </Popover>
          <input ref={inputRef} className="sr-only" type="file" accept=".js,text/javascript,application/javascript" onChange={(event) => void upload(event.target.files?.[0])} />
        </div>
      </header>
      {error ? <p className="inline-error" role="alert">{error}</p> : null}
      {algorithms.isLoading ? <LoadingState title="Loading strategies" /> : null}
      {algorithms.error && !algorithms.data ? <ErrorState title="Strategies unavailable" detail={algorithms.error.message} onRetry={algorithms.refetch} /> : null}
      {algorithms.data && families.length === 0 ? <EmptyState title={search ? "No strategies match" : "No strategies installed"} /> : null}
      {families.map(({ name, methods }) => (
        <Section key={name} label={`${name} · ${methods.length}`}>
          <ul className="strategy-list">
            {methods.map((algorithm) => (
              <li key={algorithm.id} className={`strategy-row${algorithm.enabled ? "" : " disabled"}`}>
                <Link className="strategy-link" to={`/strategies/${encodeURIComponent(algorithm.id)}`}>
                  <span className="strategy-name">{algorithm.name}{algorithm.version ? <span className="tag">{algorithm.version.id.split(":").pop()?.slice(0, 8)}</span> : null}{algorithm.horizon ? <span className="tag">{algorithm.horizon}</span> : null}{algorithm.role === "control" ? <span className="tag">control</span> : null}</span>
                  <span className="strategy-desc" title={algorithm.description ?? undefined}>{algorithm.description ?? ""}</span>
                </Link>
                <button className="icon-button strategy-toggle" type="button" disabled={busy === algorithm.id} aria-label={`${algorithm.enabled ? "Disable" : "Enable"} ${algorithm.name}`} title={algorithm.enabled ? "Enabled" : "Disabled"} onClick={() => void toggle(algorithm)}>{algorithm.enabled ? <ToggleRight size={20} /> : <ToggleLeft size={20} />}</button>
                <ChevronRight className="strategy-chevron" size={14} aria-hidden="true" />
              </li>
            ))}
          </ul>
        </Section>
      ))}
    </div>
  );
}
