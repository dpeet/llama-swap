// Recorded benchmark references, one explicitly selected config per hardware class and family.
// Serving status, lane defaults and physical node inventory never choose a benchmark reference.
import { aggregateNumber, comparisonMeasurement, ratio, type Config, type Host, type Measurement, type ResultsData } from "./results";

export interface HostValue {
  config: Config;
  measurement: Measurement;
  value: number;
}
export interface HostRow {
  key: string;
  label: string;
  host: Host | null;
  config: Config | null;
  value: HostValue | null;
  status: "measured" | "no-value" | "not-selected";
}

export function hostRows(data: ResultsData, family: string, metric: string): HostRow[] {
  return Object.values(data.comparisons).map((row) => {
    const configId = row.configs[family];
    const config = configId ? (data.configs[configId] ?? null) : null;
    const measurement = config ? comparisonMeasurement(data, config, metric) : null;
    const number = measurement ? aggregateNumber(measurement, "mean") : null;
    const value = config && measurement && number !== null ? { config, measurement, value: number } : null;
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
