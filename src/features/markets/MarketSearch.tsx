import { Search, X } from "lucide-react";
import * as React from "react";
import type { MarketAsset } from "../../lib/types";

/** A search field whose results drop down under it while you type. */
export function MarketSearch({
  query,
  selectedSymbol,
  results,
  loading,
  error,
  onQueryChange,
  onSelect,
  onRetry
}: {
  query: string;
  selectedSymbol: string;
  results?: MarketAsset[];
  loading: boolean;
  error?: Error;
  onQueryChange: (value: string) => void;
  onSelect: (asset: MarketAsset) => void;
  onRetry: () => void;
}) {
  const [focused, setFocused] = React.useState(false);
  const open = focused && query.trim().length > 0 && query.trim().toUpperCase() !== selectedSymbol;
  return (
    <div className="market-search" role="search" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setFocused(false); }}>
      <Search size={14} aria-hidden="true" />
      <input
        aria-controls="market-search-results"
        aria-label="Search market symbols"
        autoComplete="off"
        placeholder="Search symbol or company"
        spellCheck={false}
        value={query}
        onFocus={() => setFocused(true)}
        onChange={(event) => onQueryChange(event.target.value)}
      />
      {query ? <button className="icon-button" type="button" aria-label="Clear search" onClick={() => onQueryChange("")}><X size={13} /></button> : null}
      {open ? (
        <div className="popover menu market-search-results" id="market-search-results" role="listbox" aria-label="Search results">
          {loading ? <p className="muted search-note">Searching…</p> : null}
          {error ? <p className="search-note negative">Search unavailable. <button className="button ghost small" type="button" onClick={onRetry}>Retry</button></p> : null}
          {!loading && !error && results?.length === 0 ? <p className="muted search-note">No matches</p> : null}
          {!loading && !error && results?.map((asset) => (
            <button className="menu-item" key={asset.symbol} role="option" aria-selected={asset.symbol === selectedSymbol} type="button" onClick={() => { onSelect(asset); setFocused(false); }}>
              <strong>{asset.symbol}</strong><span className="muted">{asset.name}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
