// Recorded benchmark references, one explicitly selected config per hardware class and family.
// Serving status, lane defaults and physical node inventory never choose a benchmark reference.
import { aggregateNumber, comparisonMeasurement, ratio, type CardPin, type Config, type Host, type Measurement, type ResultsData } from "./results";
import { pinForMetric, readPin, type PooledValue } from "./speedCard";
import { comparePoints, type ComparePoint, type ResultsFilters } from "./resultsFilters";

// Each compare family after the primary gets the next color. chart-1 and chart-2 are skipped because chart-1 is
// the default theme's primary and chart-2 is a near-teal; 3-5 stay distinct from it in light and dark.
export const COMPARE_COLORS = ["bg-chart-3", "bg-chart-4", "bg-chart-5"];

export interface CompareLane {
  family: string;
  points: ComparePoint[];
}
/** The dot strip's lanes: `filters.family` first, then each compare family, each with its own comparable points. */
export function compareLanes(data: ResultsData, filters: ResultsFilters, compareWith: string[], pin: CardPin | null = null): CompareLane[] {
  return [filters.family, ...compareWith].map((family) => ({ family, points: comparePoints(data, { ...filters, family }, undefined, pin) }));
}

export interface HostValue {
  config: Config;
  measurement: Measurement;
  value: number;
  /** The stream count behind `value` when a pinned slot picked one per box, else null. */
  streams: number | null;
  /** The passes behind a pinned slot's value, pooled as the card pools them; null for the unpinned pick's one row. */
  pooled: PooledValue | null;
}
export interface HostRow {
  key: string;
  label: string;
  host: Host | null;
  config: Config | null;
  value: HostValue | null;
  status: "measured" | "no-value" | "not-selected";
}

/**
 * One row per hardware class for one metric. A family with a speed card and a slot for `metric` reads the slot's
 * pinned cell and pools its passes, the same number the card shows; any other family or metric keeps the policy pick and mean.
 * A caller that already chose a slot passes its `pin`, and passes the same one for a compared family, so every bar in
 * a row reads the same cell even when that family has no card.
 */
export function hostRows(data: ResultsData, family: string, metric: string, pin: CardPin | null = pinForMetric(data, family, metric)): HostRow[] {
  return Object.values(data.comparisons).map((row) => {
    const configId = row.configs[family];
    const config = configId ? (data.configs[configId] ?? null) : null;
    const read = config && pin ? readPin(data, config, pin, metric) : null;
    const measurement = config && !pin ? comparisonMeasurement(data, config, metric) : (read?.measurement ?? null);
    const number = pin ? (read?.value ?? null) : measurement ? aggregateNumber(measurement, "mean") : null;
    const value = config && measurement && number !== null ? { config, measurement, value: number, streams: read?.streams ?? null, pooled: read } : null;
    return {
      key: row.id,
      label: row.label,
      host: config ? (data.hosts[config.host] ?? null) : null,
      config,
      value,
      status: value ? "measured" : config ? "no-value" : "not-selected",
    };
  });
}

export function rowRatio(row: HostRow, yours: number | null): number | null {
  return ratio(yours, row.value?.value ?? null);
}
/** Primary ÷ compared family for one hardware row; null when either side has no value. */
export function familyRatio(primary: HostRow, other: HostRow): number | null {
  return ratio(primary.value?.value ?? null, other.value?.value ?? null);
}
export function shortConfigName(config: Config): string {
  return config.matrix_id ? `${config.matrix_id} ${config.engine}` : plainText(config.label);
}
export function plainText(md: string): string {
  return md.replace(/`/g, "");
}
export function niceMax(value: number): number {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * power >= value) return m * power;
  return 10 * power;
}
export function compareDomainMax(rows: HostRow[], pointValues: number[], yours: number | null, otherRows: HostRow[][] = []): number {
  const values = [...rows, ...otherRows.flat()].map((r) => r.value?.value ?? 0);
  return niceMax(Math.max(yours ?? 0, ...pointValues, ...values) * 1.04);
}
