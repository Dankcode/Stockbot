import * as React from "react";
import { Play, RefreshCw, Sparkles } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { CHART_RANGES, isRangeKey } from "../../../packages/shared/ranges.js";
import { EmptyState, ErrorState, LoadingState } from "../../components/states/DataStates";
import { InfoTip } from "../../components/ui/InfoTip";
import { Disclosure } from "../../components/ui/Section";
import { fetchSymbolSelection } from "../../lib/market";
import { useQuery } from "../../lib/query";

type Source = "auto" | "local" | "active";

function score(candidate: { board: { score: number | null } }) {
  return candidate.board.score === null ? "—" : `${candidate.board.score.toFixed(1)}`;
}

export function SelectionPage() {
  const [range, setRange] = React.useState("1Y");
  const [source, setSource] = React.useState<Source>("auto");
  const [requested, setRequested] = React.useState(false);
  const [picked, setPicked] = React.useState<Set<string>>(() => new Set());
  const navigate = useNavigate();
  const query = useQuery(`selection:${range}:${source}`, () => fetchSymbolSelection(range, source), { enabled: requested, staleAfterMs: 5 * 60_000 });

  const load = () => {
    setPicked(new Set());
    if (requested) query.refetch();
    else setRequested(true);
  };
  const toggle = (symbol: string) => setPicked((current) => {
    const next = new Set(current);
    if (next.has(symbol)) next.delete(symbol);
    else if (next.size < 20) next.add(symbol);
    return next;
  });
  const tradeSelected = () => navigate(`/sessions?new=1&symbols=${encodeURIComponent(Array.from(picked).join(", "))}`);

  return (
    <div className="selection-page page-stack">
      <header className="page-heading">
        <div className="title-row">
          <h1>Selector</h1>
          <InfoTip><p>Ranks tradeability and measurement quality. It does not predict returns, never uses backtest performance, and nothing trades from this page.</p></InfoTip>
        </div>
        <div className="toolbar">
          <label className="sr-only" htmlFor="selection-universe">Universe</label>
          <select id="selection-universe" value={source} onChange={(event) => setSource(event.target.value as Source)}><option value="auto">Live screen (auto)</option><option value="active">Most active</option><option value="local">Local catalogue</option></select>
          <label className="sr-only" htmlFor="selection-window">Window</label>
          <select id="selection-window" value={range} onChange={(event) => { if (isRangeKey(event.target.value)) setRange(event.target.value); }}>{CHART_RANGES.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}</select>
          <button className="button primary" type="button" onClick={load} disabled={requested && query.isFetching}>
            {requested && query.isFetching ? <RefreshCw size={13} className="spin" /> : <Sparkles size={13} />} Rank
          </button>
        </div>
      </header>

      {!requested ? <EmptyState title="Choose a universe and window, then rank" /> : null}
      {requested && query.isLoading && !query.data ? <LoadingState title="Scoring tradeability" /> : null}
      {query.error && !query.data ? <ErrorState title="Selection unavailable" detail={query.error.message} onRetry={load} /> : null}
      {query.data ? <>
        <p className="run-line"><span>{query.data.universe.source}: {query.data.scored}/{query.data.requested} scored · {query.data.eligibleCount} passed gates</span><span className="muted" title={query.data.caption}>{query.data.caption.length > 90 ? `${query.data.caption.slice(0, 90)}…` : query.data.caption}</span></p>
        {query.data.universe.fallback ? <p className="inline-warning">Live screen unavailable; this ranks the local catalogue, a shortlist rather than a market-wide selection.</p> : null}
        {query.data.universe.forwardTestOnly ? <p className="inline-warning">Forward-test only. {query.data.universe.survivorshipWarning}</p> : null}
        <section aria-label="Recommended">
          <div className="table-scroll"><table className="data-table"><thead><tr><th className="select-cell"><span className="sr-only">Select</span></th><th>Symbol</th><th className="numeric">Score /10</th><th>Confidence</th><th>Reason</th></tr></thead><tbody>{query.data.recommended.map((candidate) => <tr key={candidate.symbol} className={picked.has(candidate.symbol) ? "selected" : undefined}><td className="select-cell"><input type="checkbox" aria-label={`Select ${candidate.symbol}`} checked={picked.has(candidate.symbol)} onChange={() => toggle(candidate.symbol)} /></td><td><strong>{candidate.symbol}</strong>{candidate.forwardTestOnly ? <span className="tag">forward-test</span> : null}</td><td className="numeric">{score(candidate)}</td><td className="muted">{candidate.board.confidence}</td><td className="muted">{candidate.board.reasons[0]}</td></tr>)}</tbody></table></div>
          {query.data.recommended.length === 0 ? <EmptyState title="No candidates passed the gates" /> : null}
          {picked.size ? <div className="selection-bar"><strong>{picked.size} selected</strong><button className="button primary small" type="button" onClick={tradeSelected}><Play size={13} /> Paper trade</button></div> : null}
        </section>
        {query.data.excluded.length ? (
          <Disclosure summary={`Excluded by gates · ${query.data.excluded.length}`}>
            <div className="table-scroll"><table className="data-table"><thead><tr><th>Symbol</th><th>Blockers</th></tr></thead><tbody>{query.data.excluded.map((candidate) => <tr key={candidate.symbol}><td>{candidate.symbol}</td><td className="muted">{candidate.blockers.join("; ")}</td></tr>)}</tbody></table></div>
          </Disclosure>
        ) : null}
      </> : null}
    </div>
  );
}
