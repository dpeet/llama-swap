// The Results page's speed card: one row per hardware class, one number per card slot, each slot pinned by the
// catalog's `comparison_conditions.<family>.card` to a single benchkit cell so every box is read the same way. A slot
// with `best_with_cells` reads several cells and shows the box's best stream count (see readPin).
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

/** Per-token times, printed in milliseconds: stored seconds round to 0.02 or 0.00, which hides every difference. */
const TPOT_METRICS = new Set(["bk_tpot_s", "bk_warm_turn_tpot_s"]);
/** Shares of session turns; two decimals, because a cell has a few dozen turns. */
const SHARE_METRICS = new Set([
  "bk_later_turn_warm_share",
  "bk_later_turn_miss_share",
  "bk_session_turn_done_rate",
  "bk_session_turn_wrong_rate",
  "bk_session_turn_detour_rate",
]);
/** Names short enough for the line under a card number; any other detail uses its metric label. */
const DETAIL_LABELS: Record<string, string> = {
  bk_tpot_s: "TPOT",
  bk_warm_turn_tpot_s: "TPOT",
  bk_later_turn_warm_share: "cache hits",
  bk_later_turn_miss_share: "misses",
  bk_session_output_tokens: "output",
  bk_session_turn_wrong_rate: "wrong turns",
  bk_session_turn_detour_rate: "detours",
};

/** The slot the comparison below the card opens on. */
const DEFAULT_COMPARE_SLOT = "decode";

/** DGX first because it is the box the card is read against; unknown boxes follow in catalog order. */
const BOX_ORDER = ["dgx", "gh200", "h100", "a100", "mac"];

/** Decimal places by unit: whole tok/s and tokens, hundredths of a second, because more digits only show run noise. */
export function unitPrecision(unit: string): number | undefined {
  if (unit === "tok/s" || unit === "tokens") return 0;
  if (unit === "s") return 2;
  if (unit === "ms") return 1;
  return undefined;
}

/** How the page prints a metric: the unit shown, what a stored value is multiplied by to reach it, and the decimals. */
export function metricDisplay(metric: string, unit: string): { unit: string; scale: number; precision: number | undefined } {
  if (TPOT_METRICS.has(metric)) return { unit: "ms/tok", scale: 1000, precision: 1 };
  return { unit, scale: 1, precision: SHARE_METRICS.has(metric) ? 2 : unitPrecision(unit) };
}

export function cardPins(data: ResultsData, family: string): Array<[string, CardPin]> {
  return Object.entries(data.comparison_conditions[family]?.card ?? {});
}

/** The first slot whose headline metric is `metric`; two slots may share one (see compareTarget for telling them apart). */
export function pinForMetric(data: ResultsData, family: string, metric: string): CardPin | null {
  return cardPins(data, family).find(([, pin]) => pin.metric === metric)?.[1] ?? null;
}

function pinSpec(data: ResultsData, family: string, pin: CardPin): MatchSpec {
  return { harness: data.comparison_conditions[family]?.harness ?? FIXED_HARNESS, thinking_measured: pin.thinking_measured, conditions: pin.conditions };
}

/** The live rows of `config` for `metric` under one pin's own cell. */
function pinnedRows(data: ResultsData, config: Config, pin: CardPin, metric: string): Measurement[] {
  const spec = pinSpec(data, config.family, pin);
  return data.measurements.filter((m) => matches(m, config.id, metric, spec));
}

/** The card's one number: the median of the selected row's runs, with how many runs it rests on. */
export function medianOf(m: Measurement): { value: number; n: number | null } | null {
  const value = aggregateNumber(m, "median");
  return value === null ? null : { value, n: m.runs ? m.runs.length : null };
}

/** A box's total at one stream count. */
export interface StreamTotal {
  streams: number;
  value: number;
  n: number | null;
  measurement: Measurement;
  /** How many sessions the run replayed, or null when the row doesn't record it. */
  sessions: number | null;
}
export interface PinReading {
  measurement: Measurement;
  value: number;
  n: number | null;
  /** The stream count the value was measured at; null for a slot that reads one fixed cell. */
  streams: number | null;
  /** Every stream count the slot chose between, fewest first; empty for a slot that reads one fixed cell. */
  streamTotals: StreamTotal[];
}

/**
 * The pin's total at each stream count the box ran, fewest first. Each count keeps its own newest row and that row's
 * median, because pooling counts would average different workloads. When two of the pin's cells ran the same count,
 * the earlier cell wins, so "best total" at one stream is the same number as the one-stream slot: the max-stream cell
 * of a one-stream box replays a different session set, and the larger of the two would only be noise.
 */
function streamTotals(data: ResultsData, config: Config, pin: CardPin, metric: string): StreamTotal[] {
  const totals = new Map<number, StreamTotal>();
  for (const cell of [pin.conditions.cell, ...pin.best_with_cells]) {
    const rows = pinnedRows(data, config, { ...pin, conditions: { ...pin.conditions, cell } }, metric);
    for (const streams of new Set(rows.map((m) => m.conditions.concurrency))) {
      if (streams === undefined || totals.has(streams)) continue; // a row with no count can't be shown with one
      const measurement = pickNewest(rows.filter((m) => m.conditions.concurrency === streams));
      const med = measurement ? medianOf(measurement) : null;
      if (measurement && med) totals.set(streams, { streams, ...med, measurement, sessions: measurement.conditions.sessions?.length ?? null });
    }
  }
  return [...totals.values()].sort((a, b) => a.streams - b.streams);
}

/** What a slot shows for `config`: its cell's newest row, or the best stream count for a slot with `best_with_cells`. */
export function readPin(data: ResultsData, config: Config, pin: CardPin, metric: string): PinReading | null {
  if (pin.best_with_cells.length === 0) {
    const measurement = pickNewest(pinnedRows(data, config, pin, metric));
    const med = measurement ? medianOf(measurement) : null;
    return measurement && med ? { measurement, ...med, streams: null, streamTotals: [] } : null;
  }
  const totals = streamTotals(data, config, pin, metric);
  const beats = (a: StreamTotal, b: StreamTotal) => (pin.better === "higher" ? a.value > b.value : a.value < b.value);
  const best = totals.reduce<StreamTotal | null>((top, t) => (top === null || beats(t, top) ? t : top), null);
  return best && { measurement: best.measurement, value: best.value, n: best.n, streams: best.streams, streamTotals: totals };
}

/** What the comparison below the card compares. */
export interface CompareTarget {
  /** The card slot, or null for a family with no card. */
  slot: string | null;
  pin: CardPin | null;
  metric: string;
}

/**
 * The comparison's slot, pin and metric for `family`. On a family with a card it is always something the card pins,
 * because an unpinned metric would compare each box's newest row from whichever cell ran last: the named slot, else
 * the slot that shows `metric` as its headline or a detail, else the decode slot.
 */
export function compareTarget(data: ResultsData, family: string, metric: string, slot: string): CompareTarget {
  const pins = cardPins(data, family);
  if (pins.length === 0) return { slot: null, pin: null, metric };
  const named = pins.find(([id]) => id === slot);
  if (named) return { slot: named[0], pin: named[1], metric: named[1].metric };
  const shows = pins.find(([, pin]) => pin.metric === metric) ?? pins.find(([, pin]) => pin.details.includes(metric));
  if (shows) return { slot: shows[0], pin: shows[1], metric };
  const [id, pin] = pins.find(([s]) => s === DEFAULT_COMPARE_SLOT) ?? pins[0];
  return { slot: id, pin, metric: pin.metric };
}

/** "1 stream", "4 streams". */
export function streamCount(streams: number): string {
  return `${streams} stream${streams === 1 ? "" : "s"}`;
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
  /** The stream count behind `value` and every count it was chosen from; null and empty unless the slot picks one. */
  streams: number | null;
  streamTotals: StreamTotal[];
  /** Cold-cache rows the harness could not verify cold (e.g. Splash nonce rows). */
  coldUnverified: boolean;
  /** How many times faster than the first row (DGX) (above 1 is faster whichever way the metric reads). */
  speedVsLead: number | null;
  /** The first row's stream count in this column, shown beside the ratio when the slot picks a count per box. */
  leadStreams: number | null;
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
  const read = readPin(data, config, pin, metric);
  if (!read) return null;
  const label = DETAIL_LABELS[metric] ?? metricInfo(metric).label.replace(/^Benchkit /, "");
  const unit = read.measurement.unit || metricInfo(metric).unit;
  if (unit === "ratio") return { metric, label, text: `${formatNumber(read.value * 100, 0)}%` };
  const shown = metricDisplay(metric, unit);
  return { metric, label, text: `${formatNumber(read.value * shown.scale, shown.precision)} ${shown.unit}` };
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
      const read = config ? readPin(data, config, pin, pin.metric) : null;
      const unit = read?.measurement.unit || metricInfo(pin.metric).unit;
      // Details come from the row behind the headline, so a slot that picked a stream count stays on it.
      const shownPin = read?.streams == null ? pin : { ...pin, best_with_cells: [], conditions: { ...pin.conditions, cell: read.measurement.conditions.cell, concurrency: read.streams } };
      return {
        slot,
        pin,
        measurement: read?.measurement ?? null,
        value: read?.value ?? null,
        n: read?.n ?? null,
        unit,
        text: read ? formatNumber(read.value, unitPrecision(unit)) : "—",
        details: read && config ? pin.details.flatMap((d) => detailFor(data, config, shownPin, d) ?? []) : [],
        streams: read?.streams ?? null,
        streamTotals: read?.streamTotals ?? [],
        coldUnverified: read?.measurement.conditions.cache_state === "cold" && read.measurement.conditions.cold_verified === false,
        speedVsLead: null,
        leadStreams: null,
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
      r.cells[col].leadStreams = rows[0].cells[col].streams;
      r.cells[col].bar = s !== null && best > 0 ? s / best : null;
    });
  });
  return { family, slots: pins.map(([slot, pin]) => ({ slot, pin })), rows };
}
