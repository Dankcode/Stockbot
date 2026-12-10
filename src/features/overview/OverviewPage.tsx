import { Plus } from "lucide-react";
import * as React from "react";
import { Link } from "react-router-dom";
import { formatMoney, formatPercent } from "../../../packages/shared/format.js";
import { BudgetMeter } from "../../components/data/BudgetMeter";
import { EquitySparkline } from "../../components/data/EquitySparkline";
import { Timeline } from "../../components/data/Timeline";
import { EmptyState, ErrorState, LoadingState, StaleBadge } from "../../components/states/DataStates";
import { Disclosure, Section } from "../../components/ui/Section";
import { ActiveSessions } from "./ActiveSessions";
import { PositionsTable } from "./PositionsTable";
import { useOverviewData } from "./useOverviewData";

function tone(value: number | null | undefined) {
  return value == null || value === 0 ? "muted" : value > 0 ? "positive" : "negative";
}

export function OverviewPage() {
  const { portfolio, sessions, risk, activity } = useOverviewData();
  const [riskOpen, setRiskOpen] = React.useState(false);
  const data = portfolio.data;
  const used = risk.data?.usedPercent ?? null;
  const level = used == null ? "good" : used >= 85 ? "high" : used >= 60 ? "caution" : "good";

  return (
    <div className="overview-page page-stack">
      <section className="overview-hero" aria-label="Account">
        {portfolio.isLoading ? <LoadingState title="Loading account" /> : null}
        {portfolio.error && !data ? <ErrorState detail={portfolio.error.message} onRetry={portfolio.refetch} /> : null}
        {!portfolio.isLoading && !portfolio.error && !data ? <EmptyState title="No account snapshot" /> : null}
        {data ? (
          <>
            <div className="hero-figure">
              <span className="hero-equity">{formatMoney(data.equity)}</span>
              <span className={`hero-change ${tone(data.dayChange)}`}>
                {formatMoney(data.dayChange, { signed: true })}{data.dayChangePercent != null ? ` · ${formatPercent(data.dayChangePercent, { signed: true, precision: 2 })}` : ""}
              </span>
              {portfolio.isStale ? <StaleBadge updatedAt={portfolio.updatedAt} /> : null}
            </div>
            <small className="hero-sub">Realized {formatMoney(data.realizedPnl, { signed: true })}</small>
            {data.equityHistory && data.equityHistory.length > 1 ? <EquitySparkline points={data.equityHistory} /> : null}
          </>
        ) : null}
      </section>

      <Section label="Running" actions={<Link className="button ghost small" to="/sessions">All sessions</Link>}>
        {sessions.isLoading ? <LoadingState /> : null}
        {sessions.error && !sessions.data ? <ErrorState detail={sessions.error.message} onRetry={sessions.refetch} /> : null}
        {sessions.data?.length
          ? <ActiveSessions sessions={sessions.data} />
          : sessions.data ? <EmptyState title="Nothing running" action={<Link className="button secondary small" to="/sessions?new=1"><Plus size={13} /> New session</Link>} /> : null}
      </Section>

      <Section label={`Positions${data?.positions?.length ? ` · ${data.positions.length}` : ""}`}>
        {data?.positions?.length ? <PositionsTable positions={data.positions} /> : data ? <EmptyState title="No open positions" /> : null}
      </Section>

      {risk.data?.budgets?.length ? (
        <section aria-label="Risk">
          <button className="risk-line" type="button" aria-expanded={riskOpen} onClick={() => setRiskOpen((open) => !open)}>
            <span>Risk</span>
            <span className="budget-track"><span className={`budget-fill ${level}`} style={{ width: `${Math.max(0, Math.min(100, used ?? 0))}%` }} /></span>
            <span className={`budget-percent ${level}`}>{formatPercent(used, { precision: 0 })} used</span>
          </button>
          {riskOpen ? <div className="budget-list">{risk.data.budgets.map((item) => <BudgetMeter key={item.id} item={item} />)}</div> : null}
        </section>
      ) : null}

      {activity.data?.length ? (
        <Disclosure summary={`Activity (${activity.data.length})`}>
          <Timeline items={activity.data} />
        </Disclosure>
      ) : null}
    </div>
  );
}
