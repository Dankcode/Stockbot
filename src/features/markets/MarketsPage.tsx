import * as React from "react";
import { Play, RefreshCw } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { CHART_RANGES, getRangeConfig, isRangeKey } from "../../../packages/shared/ranges.js";
import { MarketChart } from "../../charts";
import { EmptyState, ErrorState, LoadingState } from "../../components/states/DataStates";
import { fetchMarketBars, fetchMarketQuote, fetchMarketSearch, fetchProviderHealth } from "../../lib/market";
import { invalidateQueries, useQuery } from "../../lib/query";
import type { MarketAsset } from "../../lib/types";
import { CreateSessionDialog } from "../sessions/CreateSessionDialog";
import { QuoteLine } from "./MarketInspector";
import { MarketSearch } from "./MarketSearch";

const SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9./-]{0,31}$/;
const QUOTE_STALE_MS = 15_000;

function selectedFrom(value: string | null) {
  const symbol = value?.trim().toUpperCase() ?? "";
  return SYMBOL_PATTERN.test(symbol) ? symbol : "";
}

export function MarketsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedSymbol = selectedFrom(searchParams.get("symbol"));
  const range = isRangeKey(searchParams.get("range")) ? searchParams.get("range")! : "1D";
  const [query, setQuery] = React.useState(selectedSymbol);
  const [createOpen, setCreateOpen] = React.useState(false);
  const deferredQuery = React.useDeferredValue(query.trim());
  const search = useQuery(`market:search:${deferredQuery}`, () => fetchMarketSearch(deferredQuery), { enabled: deferredQuery.length > 0, staleAfterMs: 30_000 });
  const quote = useQuery(`market:quote:${selectedSymbol}`, () => fetchMarketQuote(selectedSymbol), { enabled: Boolean(selectedSymbol), refreshMs: 10_000, staleAfterMs: 15_000 });
  const bars = useQuery(`market:bars:${selectedSymbol}:${range}`, () => fetchMarketBars(selectedSymbol, range), { enabled: Boolean(selectedSymbol), refreshMs: range === "1H" || range === "1D" ? 30_000 : 0, staleAfterMs: 60_000 });
  const providers = useQuery("market:health", fetchProviderHealth, { refreshMs: 30_000, staleAfterMs: 45_000 });

  React.useEffect(() => setQuery(selectedSymbol), [selectedSymbol]);
  React.useEffect(() => {
    if (bars.data) {
      void providers.refetch();
      invalidateQueries("overview");
    }
  }, [bars.data, providers.refetch]);

  const selectSymbol = (asset: MarketAsset) => {
    setQuery(asset.symbol);
    setSearchParams({ symbol: asset.symbol, range });
  };
  const selectRange = (next: string) => {
    if (!isRangeKey(next)) return;
    setSearchParams(selectedSymbol ? { symbol: selectedSymbol, range: next } : { range: next });
  };
  const interval = bars.data?.interval ?? getRangeConfig(range).interval;
  const selectedProvider = bars.data?.source;
  const providerStatus = providers.data?.find((provider) => provider.id === selectedProvider);
  const quoteObservedAt = quote.data && quote.data.status !== "unavailable" ? quote.data.at : 0;
  const quoteAgeStale = quoteObservedAt > 0 && Date.now() - quoteObservedAt > QUOTE_STALE_MS;
  const quoteStale = quote.isStale || Boolean(quoteAgeStale) || bars.isStale;

  return (
    <div className="markets-page page-stack">
      <header className="page-heading">
        <MarketSearch query={query} selectedSymbol={selectedSymbol} results={search.data} loading={search.isLoading && deferredQuery.length > 0} error={search.error} onQueryChange={setQuery} onSelect={selectSymbol} onRetry={search.refetch} />
        <div className="page-actions">
          <button className="icon-button" type="button" aria-label="Refresh" title="Refresh" onClick={() => void Promise.all([quote.refetch(), bars.refetch(), providers.refetch()])}><RefreshCw size={14} /></button>
          <button className="button primary" disabled={!selectedSymbol} type="button" onClick={() => setCreateOpen(true)}><Play size={13} /> Paper trade</button>
        </div>
      </header>

      {!selectedSymbol ? <EmptyState title="Search for a symbol to open its chart" /> : (
        <section className="market-chart-section" aria-label={`${selectedSymbol} chart`}>
          <div className="market-chart-head">
            <QuoteLine symbol={selectedSymbol} quote={quote.data} loading={quote.isLoading} error={quote.error} stale={quoteStale} updatedAt={quoteAgeStale ? quoteObservedAt : quote.updatedAt} marketBars={bars.data} providers={providers.data} onRetry={quote.refetch} />
            <div className="segmented range-controls" aria-label="Chart range">{CHART_RANGES.map((item) => <button className={range === item.key ? "active" : ""} aria-pressed={range === item.key} key={item.key} type="button" onClick={() => selectRange(item.key)}>{item.label}</button>)}</div>
          </div>
          {selectedProvider && providerStatus && providerStatus.status !== "healthy" ? <p className="inline-warning" role="status">{selectedProvider}: {providerStatus.message ?? providerStatus.status}</p> : null}
          {bars.isLoading ? <LoadingState title="Loading bars" /> : null}
          {bars.error && !bars.data ? <ErrorState title="Bars unavailable" detail={bars.error.message} onRetry={bars.refetch} /> : null}
          {bars.data?.bars.length ? <MarketChart bars={bars.data.bars} range={bars.data.range} interval={bars.data.interval} height={480} movingAverage={9} showVwap ariaLabel={`${selectedSymbol} ${range} chart, ${interval} bars from ${selectedProvider}`} /> : bars.data ? <EmptyState title="No bars for this range" /> : null}
        </section>
      )}
      <CreateSessionDialog open={createOpen} initialSymbol={selectedSymbol} initialRange={range} onClose={() => setCreateOpen(false)} onCreated={(session) => { setCreateOpen(false); invalidateQueries("sessions"); navigate(`/sessions/${session.id}`); }} />
    </div>
  );
}
