import { Bot, ChartNoAxesCombined, CircleGauge, Repeat, Settings, Sparkles, Telescope, TimerReset } from "lucide-react";

export type Destination = { path: string; label: string; icon: typeof CircleGauge; end?: boolean; detail: string };

/** The five places used every day. Number keys 1–5 jump to them. */
export const primaryDestinations: readonly Destination[] = Object.freeze([
  { path: "/", label: "Overview", icon: CircleGauge, end: true, detail: "Account and running sessions" },
  { path: "/markets", label: "Markets", icon: ChartNoAxesCombined, detail: "Quotes and charts" },
  { path: "/discover", label: "Discover", icon: Telescope, detail: "Find stocks; daily auto-trade" },
  { path: "/sessions", label: "Sessions", icon: TimerReset, detail: "Paper and backtest sessions" },
  { path: "/strategies", label: "Strategies", icon: Bot, detail: "Algorithm library" }
]);

/** Used less often; they sit under More. */
export const moreDestinations: readonly Destination[] = Object.freeze([
  { path: "/rotation", label: "Rotation", icon: Repeat, detail: "Momentum rotation and backtest" },
  { path: "/selection", label: "Selector", icon: Sparkles, detail: "Rank symbols for measurement" }
]);

export const settingsDestination: Destination = Object.freeze({ path: "/settings", label: "Settings", icon: Settings, detail: "Data, database, risk and alerts" });

export const allDestinations: readonly Destination[] = Object.freeze([...primaryDestinations, ...moreDestinations, settingsDestination]);
