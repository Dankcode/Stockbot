import { Fragment } from "react";
import { formatPercent, formatVolume } from "../../../packages/shared/format.js";
import type { Quote, UnavailableQuote } from "../../../packages/shared/schemas.js";
import { StaleBadge } from "../../components/states/DataStates";
import { InfoTip } from "../../components/ui/InfoTip";
import type { MarketBars, ProviderHealth } from "../../lib/types";

function marketPrice(value: number | null | undefined) {
  return value == null || !Number.isFinite(value)
    ? "—"
    : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(value);
}

function timestamp(value: number | null | undefined) {
  return value ? new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "medium" }).format(value) : "—";
}

/** The quote on one line above the chart; everything else sits behind ⓘ. */
export function QuoteLine({ symbol, quote, loading, error, stale, updatedAt, marketBars, providers, onRetry }: {
  symbol: string;
  quote?: Quote | UnavailableQuote;
  loading: boolean;
  error?: Error;
  stale: boolean;
  updatedAt: number;
  marketBars?: MarketBars;
  providers?: ProviderHealth[];
  onRetry: () => void;
}) {
  const live = quote && quote.status !== "unavailable" ? quote : null;
  const diagnostics = marketBars ? [
    ["RSI (14)", marketBars.diagnostics.rsi == null ? "—" : marketBars.diagnostics.rsi.toFixed(2)],
    ["EMA (9)", marketPrice(marketBars.diagnostics.emaFast)],
    ["EMA (21)", marketPrice(marketBars.diagnostics.emaSlow)],
    ["ATR (14)", marketPrice(marketBars.diagnostics.atr)],
    ["VWAP", marketPrice(marketBars.diagnostics.vwap)]
  ] : [];
  return (
    <div className="quote-line">
      <h2 className="quote-symbol">{symbol}</h2>
      {live ? <>
        <span className="quote-price">{marketPrice(live.price)}</span>
        <span className={live.change >= 0 ? "positive" : "negative"}>{formatPercent(live.changePercent, { signed: true })}</span>
        <span className="muted">Vol {formatVolume(live.volume)}</span>
      </> : null}
      {loading ? <span className="muted">Loading quote…</span> : null}
      {error || quote?.status === "unavailable" ? <span className="negative">Quote unavailable <button className="button ghost small" type="button" onClick={onRetry}>Retry</button></span> : null}
      {stale || quote?.status === "stale" ? <StaleBadge updatedAt={updatedAt} /> : null}
      <InfoTip label="Quote details">
        <dl className="kv">
          <dt>Previous close</dt><dd>{marketPrice(live?.previousClose)}</dd>
          <dt>Change</dt><dd>{marketPrice(live?.change)}</dd>
          <dt>Observed</dt><dd>{timestamp(live?.at)}</dd>
          <dt>Quote source</dt><dd>{live?.source ?? "—"}</dd>
          {diagnostics.map(([label, value]) => <Fragment key={label}><dt>{label}</dt><dd>{value}</dd></Fragment>)}
        </dl>
        {providers?.length ? <><h4>Providers</h4><dl className="kv">{providers.map((provider) => <Fragment key={provider.id}><dt><span className={`health-dot health-${provider.status}`} /> {provider.name ?? provider.id}</dt><dd>{provider.latencyMs == null ? provider.status : `${provider.latencyMs} ms`}</dd></Fragment>)}</dl></> : null}
      </InfoTip>
    </div>
  );
}
