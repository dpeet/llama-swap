// The Results page's speed card: one row per hardware class, one number per card slot, each slot pinned by the
// catalog's `comparison_conditions.<family>.card` to a single benchkit cell so every box is read the same way.
// A family without `card` never reaches this file's selection; hostRows keeps its one-metric behavior.
import {
  aggregateNumber,
  formatNumber,
  matches,
  metricInfo,
  pickNewest,
  FIXED_HARNESS,
  type CardPin,
  type Comparison,
  type Config,
  type Host,
  type Measurement,
  type MatchSpec,
  type ResultsData,
} from "./results";

const TPOT = "bk_tpot_s";

/** DGX first because it is the box the card is read against; unknown boxes follow in catalog order. */
const BOX_ORDER = ["dgx", "gh200", "h100", "a100", "mac"];

/** Decimal places by unit: whole tok/s and tokens, hundredths of a second, because more digits only show run noise. */
export function unitPrecision(unit: string): number | undefined {
  if (unit === "tok/s" || unit === "tokens") return 0;
  if (unit === "s") return 2;
  if (unit === "ms") return 1;
  return undefined;
}

/** Precision for a metric on the page: per unit, except per-token seconds, which are hundredths of a second apart. */
export function metricPrecision(metric: string, unit: string): number | undefined {
  return metric === TPOT ? 3 : unitPrecision(unit);
}

export function cardPins(data: ResultsData, family: string): Array<[string, CardPin]> {
  return Object.entries(data.comparison_conditions[family]?.card ?? {});
}

/** The slot whose headline metric is `metric`, so the "your number" picker and its rows read the same pinned number. */
export function pinForMetric(data: ResultsData, family: string, metric: string): CardPin | null {
  return cardPins(data, family).find(([, pin]) => pin.metric === metric)?.[1] ?? null;
}

function pinSpec(data: ResultsData, family: string, pin: CardPin): MatchSpec {
  return { harness: data.comparison_conditions[family]?.harness ?? FIXED_HARNESS, thinking_measured: pin.thinking_measured, conditions: pin.conditions };
}

/** The newest row of `config` for `metric` under one pin, or null. */
export function pinnedMeasurement(data: ResultsData, config: Config, pin: CardPin, metric: string): Measurement | null {
  const spec = pinSpec(data, config.family, pin);
  return pickNewest(data.measurements.filter((m) => matches(m, config.id, metric, spec)));
}

/** The card's one number: the median of the selected row's runs, with how many runs it rests on. */
export function medianOf(m: Measurement): { value: number; n: number | null } | null {
  const value = aggregateNumber(m, "median");
  return value === null ? null : { value, n: m.runs ? m.runs.length : null };
}

export interface CardDetail {
  metric: string;
  label: string;
  /** Already rounded, with its unit: "22.7 ms/tok", "9,866 tokens". */
  text: string;
}
export interface CardCell {
  slot: string;
  pin: CardPin;
  measurement: Measurement | null;
  value: number | null;
  n: number | null;
  unit: string;
  /** Rounded headline number, "—" when not measured. */
  text: string;
  details: CardDetail[];
  /** Cold-cache rows the harness could not verify cold (e.g. Splash nonce rows). */
  coldUnverified: boolean;
  /** How many times faster than the first row (DGX) (above 1 is faster whichever way the metric reads). */
  speedVsLead: number | null;
  /** 0-1 bar length: this box's speed relative to the fastest box in the column. */
  bar: number | null;
}
export interface CardCaveat {
  id: string;
  mark: string;
  text_md: string;
}
export interface CardRow {
  key: string;
  label: string;
  host: Host | null;
  config: Config | null;
  caveats: CardCaveat[];
  cells: CardCell[];
  /** Date of the box's newest row of any metric or config, shown where a slot is "not measured". */
  newestDate: string | null;
}
export interface SpeedCard {
  family: string;
  slots: Array<{ slot: string; pin: CardPin }>;
  rows: CardRow[];
}

function detailFor(data: ResultsData, config: Config, pin: CardPin, metric: string): CardDetail | null {
  const m = pinnedMeasurement(data, config, pin, metric);
  const med = m ? medianOf(m) : null;
  if (!m || !med) return null;
  // Per-token time reads as milliseconds; the stored seconds round to 0.02, which hides every difference.
  if (metric === TPOT) return { metric, label: "TPOT", text: `${formatNumber(med.value * 1000, 1)} ms/tok` };
  const unit = m.unit || metricInfo(metric).unit;
  return { metric, label: metricInfo(metric).label.replace(/^Benchkit /, ""), text: `${formatNumber(med.value, unitPrecision(unit))} ${unit}` };
}

function newestDateOf(data: ResultsData, comparison: Comparison): string | null {
  const ids = new Set(Object.values(comparison.configs));
  let newest: string | null = null;
  for (const m of data.measurements) if (ids.has(m.config) && m.date && (newest === null || m.date > newest)) newest = m.date;
  return newest;
}

function orderIndex(id: string): number {
  const i = BOX_ORDER.indexOf(id);
  return i < 0 ? BOX_ORDER.length : i;
}

/** The speed card for `family`, or null when the family has no `card` policy. */
export function speedCard(data: ResultsData, family: string): SpeedCard | null {
  const pins = cardPins(data, family);
  if (pins.length === 0) return null;
  const comparisons = Object.values(data.comparisons)
    .map((c, i) => ({ c, i }))
    .sort((a, b) => orderIndex(a.c.id) - orderIndex(b.c.id) || a.i - b.i)
    .map(({ c }) => c);
  const rows: CardRow[] = comparisons.map((comparison) => {
    const configId = comparison.configs[family];
    const config = configId ? (data.configs[configId] ?? null) : null;
    const cells: CardCell[] = pins.map(([slot, pin]) => {
      const measurement = config ? pinnedMeasurement(data, config, pin, pin.metric) : null;
      const med = measurement ? medianOf(measurement) : null;
      const unit = measurement?.unit || metricInfo(pin.metric).unit;
      return {
        slot,
        pin,
        measurement: med ? measurement : null,
        value: med?.value ?? null,
        n: med?.n ?? null,
        unit,
        text: med ? formatNumber(med.value, unitPrecision(unit)) : "—",
        details: med && config ? pin.details.flatMap((d) => detailFor(data, config, pin, d) ?? []) : [],
        coldUnverified: !!med && measurement?.conditions.cache_state === "cold" && measurement.conditions.cold_verified === false,
        speedVsLead: null,
        bar: null,
      };
    });
    const seen = new Set<string>();
    const caveats: CardCaveat[] = [];
    const ids = [...(config?.caveats ?? []), ...cells.flatMap((c) => c.measurement?.caveats ?? [])];
    for (const id of ids) {
      const caveat = data.caveats[id];
      if (caveat && !seen.has(id)) {
        seen.add(id);
        caveats.push(caveat);
      }
    }
    return { key: comparison.id, label: comparison.label, host: config ? (data.hosts[config.host] ?? null) : null, config, caveats, cells, newestDate: newestDateOf(data, comparison) };
  });
  // Speed is "higher number" or "lower number" per the pin; speedVsLead > 1 and bar closer to 1 always mean faster.
  pins.forEach(([, pin], col) => {
    const speed = (cell: CardCell) => (cell.value === null || !(cell.value > 0) ? null : pin.better === "higher" ? cell.value : 1 / cell.value);
    const speeds = rows.map((r) => speed(r.cells[col]));
    const best = Math.max(0, ...speeds.map((s) => s ?? 0));
    const first = speeds[0] ?? null; // the lead row (DGX) is the reference; a column it didn't measure shows no ratios
    rows.forEach((r, i) => {
      const s = speeds[i];
      r.cells[col].speedVsLead = s !== null && first !== null ? s / first : null;
      r.cells[col].bar = s !== null && best > 0 ? s / best : null;
    });
  });
  return { family, slots: pins.map(([slot, pin]) => ({ slot, pin })), rows };
}
