// Filter state for the Results page, kept out of the components so matching,
// search and the hash-querystring round trip are unit testable.

import {
  aggregateNumber,
  comparisonMeasurement,
  configStatuses,
  byCodepoint,
  isFixedHarness,
  lanesForConfig,
  LANE_STATUSES,
  nearestByRatio,
  ratio,
  type CardPin,
  type Config,
  type Measurement,
  type ResultsData,
} from "./results";
import { readPin, type PooledValue } from "./speedCard";

export const THINKING = ["any", "on", "off"] as const;
export type Thinking = (typeof THINKING)[number];
export const COMPARABILITY = ["fixed", "all"] as const;
export type Comparability = (typeof COMPARABILITY)[number];

/** The compare strip's metrics: the numbers people quote (owner's job, plan D8). */
export const COMPARE_METRICS = [
  "bk_decode_legacy_tps",
  "bk_tpot_s",
  "bk_agg_decode_tps",
  "bk_client_prompt_rate",
  "bk_ttft_s",
  "bk_warm_ttft_p50_s",
  "bk_session_wall_p50_s",
  "bk_session_wall_s",
  "bk_output_throughput_tps",
  "bk_warm_turn_decode_tps",
  "bk_warm_turn_tpot_s",
  "bk_later_turn_ttft_s",
  "bk_later_turn_warm_share",
  "bk_later_turn_miss_share",
  "bk_session_turn_done_rate",
  "bk_session_turn_wrong_rate",
  "bk_session_turn_detour_rate",
  "bk_session_turn_capped_rate",
] as const;
export type CompareMetric = (typeof COMPARE_METRICS)[number];
/** Plain labels for the picker; a family with a speed card shows its own slot labels instead (see speedCard.ts). */
export const COMPARE_METRIC_LABELS: Record<CompareMetric, string> = {
  bk_decode_legacy_tps: "Decode speed",
  bk_tpot_s: "Time per output token",
  bk_agg_decode_tps: "Aggregate decode (all streams)",
  bk_client_prompt_rate: "Prefill speed",
  bk_ttft_s: "Time to first token",
  bk_warm_ttft_p50_s: "Warm agent-turn TTFT",
  bk_session_wall_p50_s: "Agent replay time",
  bk_session_wall_s: "Agent replay time",
  bk_output_throughput_tps: "Output throughput (all streams)",
  bk_warm_turn_decode_tps: "Decode speed (warm agent turn)",
  bk_warm_turn_tpot_s: "Time per output token (warm agent turn)",
  bk_later_turn_ttft_s: "Later agent-turn TTFT (cache hit or miss)",
  bk_later_turn_warm_share: "Later turns that hit the cache",
  bk_later_turn_miss_share: "Later turns that missed the cache",
  bk_session_turn_done_rate: "Session turns done as scripted",
  bk_session_turn_wrong_rate: "Session turns graded wrong",
  bk_session_turn_detour_rate: "Session turns that took a detour",
  bk_session_turn_capped_rate: "Session turns that hit the output cap",
};

/** More bars per row stop being readable on a phone, so the comparison stops at this many extra families. */
export const MAX_COMPARE_FAMILIES = 3;

/** The family the hardware comparison opens on. */
export const DEFAULT_COMPARE_FAMILY = "flash-next";

export interface ResultsFilters {
  /** "" means any, for every string filter below. */
  family: string;
  host: string;
  engine: string;
  /** Only configs with a shown measurement of this metric. */
  metric: string;
  thinking: Thinking;
  /** A lifecycle status, or "". */
  status: string;
  /** "fixed" is the URL value for the default benchkit-only view. */
  comparability: Comparability;
  showSuperseded: boolean;
  search: string;
  compareMetric: CompareMetric;
  /** The speed-card slot being compared, or ""; it outranks compareMetric, because two slots can share one metric. */
  compareSlot: string;
  /** The host comparison's model family: its own state, not a table filter, so picking one never narrows the table. */
  compareFamily: string;
  /** Extra families drawn beside compareFamily in each hardware row: unique, never compareFamily, at most MAX_COMPARE_FAMILIES. */
  compareWith: string[];
  /** The typed "your number", kept as text so a cleared input stays empty. */
  yours: string;
}

export function emptyResultsFilters(): ResultsFilters {
  return {
    family: "",
    host: "",
    engine: "",
    metric: "",
    thinking: "any",
    status: "",
    comparability: "fixed",
    showSuperseded: false,
    search: "",
    // For a family with no speed card; a card family opens on a card slot instead (speedCard.ts compareTarget).
    compareMetric: "bk_decode_legacy_tps",
    compareSlot: "",
    compareFamily: DEFAULT_COMPARE_FAMILY,
    compareWith: [],
    yours: "",
  };
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

/**
 * normalizeResultsFilters coerces an unknown value (a restored object, possibly
 * from an older build) into valid ResultsFilters. Wrongly typed or unknown
 * values fall back to the defaults. Free-text filters (family, host, engine,
 * metric) are kept as given, because the data's lists grow.
 */
export function normalizeResultsFilters(raw: unknown): ResultsFilters {
  const filters = emptyResultsFilters();
  if (typeof raw !== "object" || raw === null) return filters;
  const source = raw as Record<string, unknown>;
  for (const key of ["family", "host", "engine", "metric", "search", "yours", "compareSlot", "compareFamily"] as const) {
    if (typeof source[key] === "string") filters[key] = source[key] as string;
  }
  filters.thinking = oneOf(source.thinking, THINKING, filters.thinking);
  filters.comparability = oneOf(source.comparability, COMPARABILITY, filters.comparability);
  filters.status = oneOf(source.status, [...LANE_STATUSES, ""], "");
  filters.compareMetric = oneOf(source.compareMetric, COMPARE_METRICS, filters.compareMetric);
  if (Array.isArray(source.compareWith)) {
    const kept = source.compareWith.filter((f): f is string => typeof f === "string" && f !== "" && f !== filters.compareFamily);
    filters.compareWith = [...new Set(kept)].slice(0, MAX_COMPARE_FAMILIES);
  }
  if (typeof source.showSuperseded === "boolean") filters.showSuperseded = source.showSuperseded;
  return filters;
}

// Querystring keys, spelled out so a shared link reads plainly.
const QUERY_KEYS = {
  family: "family",
  host: "host",
  engine: "engine",
  metric: "metric",
  thinking: "thinking",
  status: "status",
  comparability: "harness",
  showSuperseded: "superseded",
  search: "q",
  compareMetric: "compare",
  compareSlot: "compare-slot",
  compareFamily: "compare-family",
  compareWith: "compare-with",
  yours: "yours",
} as const satisfies Record<keyof ResultsFilters, string>;

/** The hash querystring for `filters` (without "?"), writing only values that differ from the defaults. */
export function resultsFiltersToQuery(filters: ResultsFilters): string {
  const defaults = emptyResultsFilters();
  const query = new URLSearchParams();
  for (const [field, key] of Object.entries(QUERY_KEYS) as [keyof ResultsFilters, string][]) {
    const value = filters[field];
    if (Array.isArray(value)) {
      if (value.length > 0) query.set(key, value.join(","));
      continue;
    }
    if (value === defaults[field]) continue;
    if (typeof value === "boolean") query.set(key, value ? "1" : "0");
    else if (value.trim() !== "") query.set(key, value);
  }
  return query.toString();
}

/** Filters from a hash querystring (svelte-spa-router's `querystring`, with or without "?"). */
export function resultsFiltersFromQuery(querystring: string | undefined): ResultsFilters {
  const query = new URLSearchParams(querystring ?? "");
  const raw: Record<string, unknown> = {};
  for (const [field, key] of Object.entries(QUERY_KEYS) as [keyof ResultsFilters, string][]) {
    const value = query.get(key);
    if (value === null) continue;
    raw[field] = field === "showSuperseded" ? value === "1" : field === "compareWith" ? value.split(",") : value;
  }
  return normalizeResultsFilters(raw);
}

/** How many table filters are set (the comparison's metric, family and number aren't filters). */
export function activeFilterCount(filters: ResultsFilters): number {
  const defaults = emptyResultsFilters();
  const keys = ["family", "host", "engine", "metric", "thinking", "status", "comparability", "showSuperseded", "search"] as const;
  return keys.filter((key) => (key === "search" ? filters.search.trim() !== "" : filters[key] !== defaults[key])).length;
}

// ---- Matching ------------------------------------------------------------------

/** Whether a measurement passes the measurement-level filters (harness, thinking, superseded). */
export function measurementShown(m: Measurement, filters: ResultsFilters): boolean {
  if (filters.comparability === "fixed" && !isFixedHarness(m)) return false;
  if (!filters.showSuperseded && m.superseded_by !== undefined) return false;
  if (filters.thinking !== "any" && m.thinking_measured !== (filters.thinking === "on")) return false;
  return true;
}

/** Lower-cased, de-duplicated whitespace tokens; every one must match (AND). */
export function searchTokens(text: string): string[] {
  return [...new Set(text.toLowerCase().split(/\s+/).filter((t) => t !== ""))];
}

/**
 * The text a config is searched by: its id, label, model, lanes, build key,
 * checkpoint, flags, env, matrix id, notes, and the caveat text and notes of
 * its measurements.
 */
export function configHaystack(data: ResultsData, config: Config): string {
  const parts: (string | undefined)[] = [
    config.id,
    config.label,
    config.model,
    config.engine,
    config.engine_label,
    config.build ?? "build unrecorded",
    config.image,
    config.checkpoint,
    data.checkpoints[config.checkpoint]?.name,
    data.hosts[config.host]?.label ?? config.host,
    config.matrix_id,
    config.compose,
    config.kv_dtype,
    config.spec.label,
    config.notes_md,
    ...config.flags,
    ...Object.entries(config.env).map(([k, v]) => `${k}=${v}`),
  ];
  for (const lane of lanesForConfig(data, config.id)) {
    parts.push(lane.id, lane.label, lane.llama_swap_id, lane.rg_profile, lane.notes_md);
  }
  const caveatIds = new Set(config.caveats);
  for (const m of data.measurements) {
    if (m.config !== config.id) continue;
    m.caveats.forEach((id) => caveatIds.add(id));
    parts.push(m.note, m.history_section);
  }
  for (const id of caveatIds) parts.push(id, data.caveats[id]?.text_md);
  return parts.filter((p): p is string => p !== undefined).join("\n").toLowerCase();
}

/** Whether a config passes the config-level filters and the search (not the metric filter; see configsShown). */
export function configMatches(data: ResultsData, config: Config, filters: ResultsFilters, haystack?: string): boolean {
  if (filters.family !== "" && config.family !== filters.family) return false;
  if (filters.host !== "" && config.host !== filters.host) return false;
  if (filters.engine !== "" && config.engine !== filters.engine) return false;
  if (filters.status !== "") {
    if (!configStatuses(data, config.id).includes(filters.status)) return false;
  }
  const tokens = searchTokens(filters.search);
  if (tokens.length > 0) {
    const text = haystack ?? configHaystack(data, config);
    if (!tokens.every((token) => text.includes(token))) return false;
  }
  return true;
}

/** Shown measurements per config id, sorted by date then id as render.py's select does. */
export function shownMeasurements(data: ResultsData, filters: ResultsFilters): Map<string, Measurement[]> {
  const out = new Map<string, Measurement[]>();
  for (const m of data.measurements) {
    if (!measurementShown(m, filters)) continue;
    const list = out.get(m.config) ?? [];
    list.push(m);
    out.set(m.config, list);
  }
  for (const list of out.values()) {
    list.sort((a, b) => byCodepoint(a.date ?? "", b.date ?? "") || byCodepoint(a.id, b.id));
  }
  return out;
}

/** The configs the table shows: config filters, search, and the metric filter (a shown measurement of it). */
export function configsShown(
  data: ResultsData,
  filters: ResultsFilters,
  shown: Map<string, Measurement[]> = shownMeasurements(data, filters),
): Config[] {
  return Object.values(data.configs).filter(
    (config) =>
      configMatches(data, config, filters) &&
      (filters.metric === "" || (shown.get(config.id) ?? []).some((m) => m.metric === filters.metric)),
  );
}

// ---- Compare strip ---------------------------------------------------------------

export interface ComparePoint {
  config: Config;
  measurement: Measurement;
  value: number;
  /** The stream count behind `value` when the pinned slot picked one per box, else null. */
  streams: number | null;
  /** The passes behind a pinned value, pooled as the card pools them; null for an unpinned point's one row. */
  pooled: PooledValue | null;
  site: string; // the host's site ("dgx", "rg", "pace"), or the host id when the host is unknown
  referenceLabel?: string;
}

/** The strip's mark for a site: circle for the DGX, square for RG, diamond for PACE and for any other site (an unknown
 * host's id included), so only a DGX host ever draws as a circle. */
export type SiteMark = "dgx" | "rg" | "pace" | "other";

export function siteMark(site: string): SiteMark {
  return site === "dgx" || site === "rg" || site === "pace" ? site : "other";
}

/** One point per shown config with a value for the compare metric, sorted by value; read under `pin` when given. */
export function comparePoints(data: ResultsData, filters: ResultsFilters, configs: Config[] = configsShown(data, filters), pin: CardPin | null = null): ComparePoint[] {
  const points: ComparePoint[] = [];
  for (const config of configs) {
    const read = pin ? readPin(data, config, pin, filters.compareMetric) : null;
    const m = pin ? (read?.measurement ?? null) : comparisonMeasurement(data, config, filters.compareMetric);
    const value = pin ? (read?.value ?? null) : m ? aggregateNumber(m, "mean") : null;
    if (!m || value === null) continue;
    const site = data.hosts[config.host]?.site ?? config.host;
    const referenceLabel = Object.values(data.comparisons).find((row) => row.configs[config.family] === config.id)?.label;
    points.push({ config, measurement: m, value, streams: read?.streams ?? null, pooled: read, site, referenceLabel });
  }
  return points.sort((a, b) => a.value - b.value);
}

export interface CompareRatio {
  point: ComparePoint;
  /** yours ÷ the point's value. */
  ratio: number;
  kind: "reference" | "nearest-rg";
}

/** The ratios the strip labels: yours against every selected reference point, then the nearest RG point. */
export function compareRatios(points: ComparePoint[], yours: number | null): CompareRatio[] {
  if (yours === null || !(yours > 0)) return [];
  const out: CompareRatio[] = [];
  for (const point of points.filter((p) => p.referenceLabel !== undefined)) {
    const r = ratio(yours, point.value);
    if (r !== null) out.push({ point, ratio: r, kind: "reference" });
  }
  const nearest = nearestByRatio(
    points.filter((p) => p.site === "rg"),
    (p) => p.value,
    yours,
  );
  const r = nearest ? ratio(yours, nearest.value) : null;
  if (nearest && r !== null) out.push({ point: nearest, ratio: r, kind: "nearest-rg" });
  return out;
}

/**
 * The typed number in the metric's unit, or null when blank or not a positive number. Accepts "1,234" and "~95".
 * For a metric in seconds it also takes an "ms" or "s" suffix, because quoted latencies often come in ms:
 * "150ms" and "150 ms" are 0.15.
 */
export function parseYours(text: string, unit = ""): number | null {
  let cleaned = text.replace(/[,\s~≈]/g, "");
  let scale = 1;
  if (unit === "s") {
    const suffix = /(ms|s)$/i.exec(cleaned);
    if (suffix) {
      cleaned = cleaned.slice(0, -suffix[1].length);
      if (suffix[1].toLowerCase() === "ms") scale = 1 / 1000;
    }
  }
  if (cleaned === "") return null;
  const value = Number(cleaned) * scale;
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * The typed text as the URL keeps it: a suffixed time ("150ms") becomes its plain value in seconds ("0.15"),
 * so a shared link is always in the metric's unit; anything else is kept as typed, so an invalid entry still shows.
 */
export function canonicalYours(text: string, unit = ""): string {
  if (unit !== "s" || !/s\s*$/i.test(text)) return text;
  const value = parseYours(text, unit);
  return value === null ? text : String(Number(value.toPrecision(12)));
}
