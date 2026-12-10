import { Bell, Database, KeyRound, RefreshCw, Server, ShieldCheck, SlidersHorizontal } from "lucide-react";
import * as React from "react";
import { useSearchParams } from "react-router-dom";
import { EmptyState, ErrorState, LoadingState, StaleBadge } from "../../components/states/DataStates";
import { api, listFrom } from "../../lib/api";
import { fetchProviderHealth } from "../../lib/market";
import { useQuery } from "../../lib/query";
import type { SystemSettings } from "../../lib/types";
import { DatabaseConnectionForm, fetchDatabaseSettings } from "./DatabaseConnectionForm";
import { OperatorTokenForm } from "./OperatorTokenForm";
import { SettingsGroupForm } from "./SettingsGroupForm";

type RiskProfile = { id: string; name: string; isDefault?: boolean; rules?: unknown };
type Alert = { id: string; name: string; triggerType?: string; channel?: string; enabled?: boolean };

function settingsFrom(payload: unknown): SystemSettings {
  const source = payload && typeof payload === "object" && "settings" in payload
    ? (payload as { settings: unknown }).settings
    : payload;
  if (!source || typeof source !== "object") throw new Error("Settings did not match the API contract.");
  const record = source as Record<string, unknown>;
  if (typeof record.encryptionReady !== "boolean" || !Array.isArray(record.groups)) {
    throw new Error("Settings did not match the API contract.");
  }
  return source as SystemSettings;
}

/** Settings keep their full explanations; only the layout changes: a section list and one section at a time. */
export function SettingsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const settings = useQuery("settings", async () => settingsFrom(await api.get<unknown>("/settings")), { staleAfterMs: 60_000 });
  const database = useQuery("settings:database", fetchDatabaseSettings, { staleAfterMs: 60_000 });
  const providers = useQuery("market:health", fetchProviderHealth, { refreshMs: 30_000, staleAfterMs: 45_000 });
  const risk = useQuery("risk:profiles", async () => listFrom<RiskProfile>(await api.get<unknown>("/risk/profiles"), ["profiles", "items"]), { staleAfterMs: 60_000 });
  const alerts = useQuery("alerts:list", async () => listFrom<Alert>(await api.get<unknown>("/alerts"), ["alerts", "items"]), { staleAfterMs: 60_000 });
  const refreshAll = () => Promise.all([settings.refetch(), database.refetch(), providers.refetch(), risk.refetch(), alerts.refetch()]);

  const sections = [
    { id: "database", label: "Database", icon: Database },
    { id: "token", label: "API token", icon: KeyRound },
    ...(settings.data?.groups ?? []).map((group) => ({ id: `group:${group.id}`, label: group.label, icon: SlidersHorizontal })),
    { id: "providers", label: "Provider health", icon: Server },
    { id: "risk", label: "Risk profiles", icon: ShieldCheck },
    { id: "alerts", label: "Alerts", icon: Bell }
  ];
  const active = sections.some((section) => section.id === searchParams.get("section")) ? searchParams.get("section")! : "database";
  const choose = (id: string) => setSearchParams({ section: id }, { replace: true });
  const group = settings.data?.groups.find((entry) => `group:${entry.id}` === active);

  return (
    <div className="settings-page page-stack">
      <header className="page-heading">
        <div><h1>Settings</h1>{settings.isStale ? <StaleBadge updatedAt={settings.updatedAt} /> : null}</div>
        <button className="button ghost" type="button" onClick={() => void refreshAll()}><RefreshCw size={13} /> Refresh</button>
      </header>
      {settings.isLoading ? <LoadingState title="Loading settings" /> : null}
      {settings.error && !settings.data ? <ErrorState title="Settings unavailable" detail={settings.error.message} onRetry={settings.refetch} /> : null}
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {sections.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" className={`nav-link${active === id ? " active" : ""}`} aria-current={active === id ? "page" : undefined} onClick={() => choose(id)}>
              <Icon size={15} aria-hidden="true" /><span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="settings-pane">
          {active === "database" ? <DatabaseConnectionForm settings={database.data} isLoading={database.isLoading} error={database.error} isStale={database.isStale} updatedAt={database.updatedAt} onRetry={database.refetch} /> : null}
          {active === "token" ? <OperatorTokenForm /> : null}
          {group ? <SettingsGroupForm group={group} encryptionReady={settings.data!.encryptionReady} onSaved={settings.refetch} /> : null}
          {active === "providers" ? (
            <section className="panel settings-section">
              <header className="section-head"><h2>Provider health</h2>{providers.isStale ? <StaleBadge updatedAt={providers.updatedAt} /> : null}</header>
              <p className="settings-intro">Which market-data providers are configured and answering, with their last round-trip time. Stockbot falls back through them in order; a provider that is not configured is skipped.</p>
              {providers.isLoading ? <LoadingState compact title="Loading providers" /> : providers.error ? <ErrorState compact detail={providers.error.message} onRetry={providers.refetch} /> : providers.data?.length ? <ul className="provider-list">{providers.data.map((provider) => <li key={provider.id}><span className={`health-dot health-${provider.status}`} /><div><strong>{provider.name ?? provider.id}</strong><small>{provider.message ?? provider.status}</small></div><span>{provider.latencyMs != null ? `${provider.latencyMs} ms` : "—"}</span></li>)}</ul> : <EmptyState compact title="No provider health reported" />}
            </section>
          ) : null}
          {active === "risk" ? (
            <section className="panel settings-section">
              <header className="section-head"><h2>Risk profiles</h2></header>
              <p className="settings-intro">Risk profiles cap what a session may do: daily loss, drawdown, exposure and order count. Every session runs under one; the default applies when a session names none.</p>
              {risk.isLoading ? <LoadingState compact title="Loading risk profiles" /> : risk.error ? <ErrorState compact detail={risk.error.message} onRetry={risk.refetch} /> : risk.data?.length ? <ul className="settings-list">{risk.data.map((profile) => <li key={profile.id}><div><strong>{profile.name}</strong><small>{profile.isDefault ? "Default profile" : profile.id}</small></div></li>)}</ul> : <EmptyState compact title="No risk profiles" />}
            </section>
          ) : null}
          {active === "alerts" ? (
            <section className="panel settings-section">
              <header className="section-head"><h2>Alerts</h2></header>
              <p className="settings-intro">Alerts fire on fills, risk blocks and state changes and are delivered on the channel each one names.</p>
              {alerts.isLoading ? <LoadingState compact title="Loading alerts" /> : alerts.error ? <ErrorState compact detail={alerts.error.message} onRetry={alerts.refetch} /> : alerts.data?.length ? <ul className="settings-list">{alerts.data.map((alert) => <li key={alert.id}><div><strong>{alert.name}</strong><small>{alert.triggerType ?? "Trigger unavailable"} · {alert.channel ?? "Channel unavailable"}</small></div><span className={alert.enabled ? "positive" : "muted"}>{alert.enabled ? "Enabled" : "Disabled"}</span></li>)}</ul> : <EmptyState compact title="No alerts configured" />}
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
