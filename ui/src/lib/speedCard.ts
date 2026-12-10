// The Results page's speed card: one row per hardware class, one number per card slot, each slot pinned by the
// catalog's `comparison_conditions.<family>.card` to a single benchkit cell so every box is read the same way. The
// number is pooled over the box's passes of that cell (see poolPasses). A slot with `best_with_cells` reads several
// cells and shows the box's best stream count (see readPin).
// A family without `card` never reaches this file's selection; hostRows keeps its one-metric behavior.
import {
  aggregateNumber,
  byCodepoint,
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

/** The pooling rule as the page states it, under the card and under the comparison (see poolPasses). */
export const POOL_RULE = "Median across all live passes of one build, cell, metric and stream count; n is the number of passes, followed by their range";

/** Per-token times, printed in milliseconds: stored seconds round to 0.02 or 0.00, which hides every difference. */
const TPOT_METRICS = new Set(["bk_tpot_s", "bk_warm_turn_tpot_s"]);
/** Shares of session turns; two decimals, because a cell has a few dozen turns. */
const SHARE_METRICS = new Set([
  "bk_later_turn_warm_share",
  "bk_later_turn_miss_share",
  "bk_session_turn_done_rate",
  "bk_session_turn_wrong_rate",
  "bk_session_turn_detour_rate",
  "bk_session_turn_capped_rate",
]);
/** Names short enough for the line under a card number; any other detail uses its metric label. */
const DETAIL_LABELS: Record<string, string> = {
  bk_tpot_s: "TPOT",
  bk_warm_turn_tpot_s: "TPOT",
  bk_later_turn_warm_share: "cache hits",
  bk_later_turn_miss_share: "cache misses",
  bk_session_output_tokens: "output",
  bk_session_turn_wrong_rate: "wrong turns",
  bk_session_turn_detour_rate: "detours",
  bk_session_turn_capped_rate: "capped turns",
};

const WARM_SHARE = "bk_later_turn_warm_share";
const MISS_SHARE = "bk_later_turn_miss_share";
/** Share of turns that used the whole output limit; shown only where a cell has any. */
export const CAPPED_SHARE = "bk_session_turn_capped_rate";
/** Read from warm turns only, so a build that never hits its cache has no value however often it ran. */
const WARM_TURN_METRICS = new Set(["bk_warm_turn_decode_tps", "bk_warm_turn_tpot_s", "bk_warm_turn_ttft_s"]);

/** Passes further apart than this still pool, but the card names their dates; results.py lint warns at the same gap. */
const POOL_MAX_DAYS = 2;
/** A total this close to the best one is a tie, because two runs of one box differ by up to about 10% on sessions. */
const TIE_SHARE = 0.1;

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

/** One number read from every pass of one config, cell, metric and stream count. */
export interface PooledValue {
  /** The median across passes. */
  value: number;
  /** How many passes it rests on. */
  n: number;
  /** The lowest and highest pass; null for a single pass. */
  range: [number, number] | null;
  /** First and last pass date when they are more than POOL_MAX_DAYS apart, else null. */
  dates: [string, string] | null;
  /** Every pooled row, newest first. */
  passes: Array<{ measurement: Measurement; value: number }>;
  /** The newest pooled row, for what one row stands for: its unit, its date, its conditions. */
  measurement: Measurement;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The card's pooling rule: each live row is one pass, read as the median of its runs, and the number is the median
 * across passes. One row per pass, not all runs together, because a pass is one boot's run and a cell's runs within it
 * are not independent. The caller passes rows of one config, cell, metric and stream count.
 */
export function poolPasses(rows: Measurement[]): PooledValue | null {
  const passes = rows
    .flatMap((measurement) => {
      const value = aggregateNumber(measurement, "median");
      return value === null ? [] : [{ measurement, value }];
    })
    .sort((a, b) => byCodepoint(b.measurement.date ?? "", a.measurement.date ?? "") || byCodepoint(b.measurement.id, a.measurement.id));
  if (passes.length === 0) return null;
  const values = passes.map((p) => p.value);
  const dated = passes.flatMap((p) => p.measurement.date ?? []);
  const [last, first] = [dated[0], dated[dated.length - 1]];
  const days = dated.length > 1 ? (Date.parse(last) - Date.parse(first)) / 86_400_000 : 0;
  return {
    value: median(values),
    n: passes.length,
    range: passes.length > 1 ? [Math.min(...values), Math.max(...values)] : null,
    dates: days > POOL_MAX_DAYS ? [first, last] : null,
    passes,
    measurement: passes[0].measurement,
  };
}

/** A box's total at one stream count. */
export interface StreamTotal extends PooledValue {
  streams: number;
  /** How many sessions the run replayed, or null when the row doesn't record it. */
  sessions: number | null;
  /** Share of later turns that missed the cache at this count, or null when the build doesn't report cached tokens. */
  missShare: number | null;
  /** Too close to the best total to call, and not the best itself. */
  tie: boolean;
}
export interface PinReading extends PooledValue {
  /** The stream count the value was measured at; null for a slot that reads one fixed cell. */
  streams: number | null;
  /** Every stream count the slot chose between, fewest first; empty for a slot that reads one fixed cell. */
  streamTotals: StreamTotal[];
}

/** `pin` narrowed to one of its cells and, when given, one stream count. */
function pinAt(pin: CardPin, cell: string | undefined, streams?: number): CardPin {
  return { ...pin, best_with_cells: [], conditions: { ...pin.conditions, cell, ...(streams === undefined ? {} : { concurrency: streams }) } };
}

/**
 * The share of later turns that hit or missed the cache, or null when the build reports no cached tokens: both shares
 * are then stored as 0, and "misses 0%" would read as a cache that never misses.
 */
function cacheShare(data: ResultsData, config: Config, pin: CardPin, metric: string): PooledValue | null {
  const [warm, miss] = [WARM_SHARE, MISS_SHARE].map((m) => poolPasses(pinnedRows(data, config, pin, m)));
  if ((warm?.value ?? 0) === 0 && (miss?.value ?? 0) === 0) return null;
  return metric === WARM_SHARE ? warm : miss;
}

/**
 * The pin's total at each stream count the box ran, fewest first, each pooled over its own passes, because pooling
 * counts would average different workloads. When two of the pin's cells ran the same count, the earlier cell wins, so
 * "best total" at one stream is the same number as the one-stream slot: the max-stream cell of a one-stream box
 * replays a different session set, and the larger of the two would only be noise.
 */
function streamTotals(data: ResultsData, config: Config, pin: CardPin, metric: string): StreamTotal[] {
  const totals = new Map<number, StreamTotal>();
  for (const cell of [pin.conditions.cell, ...pin.best_with_cells]) {
    const rows = pinnedRows(data, config, pinAt(pin, cell), metric);
    for (const streams of new Set(rows.map((m) => m.conditions.concurrency))) {
      if (streams === undefined || totals.has(streams)) continue; // a row with no count can't be shown with one
      const pooled = poolPasses(rows.filter((m) => m.conditions.concurrency === streams));
      if (!pooled) continue;
      const missShare = cacheShare(data, config, pinAt(pin, cell, streams), MISS_SHARE)?.value ?? null;
      totals.set(streams, { ...pooled, streams, sessions: pooled.measurement.conditions.sessions?.length ?? null, missShare, tie: false });
    }
  }
  return [...totals.values()].sort((a, b) => a.streams - b.streams);
}

/** What a slot shows for `config`: its cell's passes pooled, or the best stream count for a slot with `best_with_cells`. */
export function readPin(data: ResultsData, config: Config, pin: CardPin, metric: string): PinReading | null {
  if (pin.best_with_cells.length === 0) {
    const rows = pinnedRows(data, config, pin, metric);
    // One fixed cell can still hold several stream counts (a max-stream cell run at two settings); those are different
    // workloads, so the slot reads the count that ran last.
    const streams = pickNewest(rows)?.conditions.concurrency;
    const at = pinAt(pin, pin.conditions.cell, streams);
    const pooled = metric === WARM_SHARE || metric === MISS_SHARE ? cacheShare(data, config, at, metric) : poolPasses(pinnedRows(data, config, at, metric));
    return pooled && { ...pooled, streams: null, streamTotals: [] };
  }
  const totals = streamTotals(data, config, pin, metric);
  const beats = (a: StreamTotal, b: StreamTotal) => (pin.better === "higher" ? a.value > b.value : a.value < b.value);
  const best = totals.reduce<StreamTotal | null>((top, t) => (top === null || beats(t, top) ? t : top), null);
  if (!best) return null;
  for (const t of totals) t.tie = t !== best && Math.abs(t.value - best.value) <= TIE_SHARE * best.value;
  const { value, n, range, dates, passes, measurement, streams } = best;
  return { value, n, range, dates, passes, measurement, streams, streamTotals: totals };
}

/** Every pass behind a number, newest first: "2 passes: 41.2 (2026-12-10), 43 (2026-12-09)". */
export function passList(pooled: PooledValue, scale = 1): string {
  const list = pooled.passes.map((p) => `${formatNumber(p.value * scale, 3).replace(/\.?0+$/, "")} (${p.measurement.date ?? "undated"})`);
  return `${pooled.n} pass${pooled.n === 1 ? "" : "es"}: ${list.join(", ")}`;
}

/** "n=1", or with the range of the passes from two up: "n=2, 41–43", "n=3, each 0.12". */
export function passSummary(pooled: Pick<PooledValue, "n" | "range">, unit: string, metric = ""): string {
  if (!pooled.range) return `n=${pooled.n}`;
  const { scale, precision } = metricDisplay(metric, unit);
  const [lo, hi] = pooled.range.map((v) => formatNumber(v * scale, precision));
  return `n=${pooled.n}, ${lo === hi ? `each ${lo}` : `${lo}–${hi}`}`;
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
  /** The pooled passes behind `value`; null when there is nothing to show. */
  read: PinReading | null;
  value: number | null;
  unit: string;
  /** Rounded headline number, "—" when there is none. */
  text: string;
  /** Why a box that ran the slot's cell still has no number; null when it has one or never ran the cell. */
  blank: string | null;
  details: CardDetail[];
  /** The stream count behind `value` and every count it was chosen from; null and empty unless the slot picks one. */
  streams: number | null;
  streamTotals: StreamTotal[];
  /** Any pass the harness could not verify cold (e.g. Splash nonce rows). */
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
  if (!read || (metric === CAPPED_SHARE && read.value === 0)) return null;
  const label = DETAIL_LABELS[metric] ?? metricInfo(metric).label.replace(/^Benchkit /, "");
  const unit = read.measurement.unit || metricInfo(metric).unit;
  if (unit === "ratio") return { metric, label, text: `${formatNumber(read.value * 100, 0)}%` };
  const shown = metricDisplay(metric, unit);
  return { metric, label, text: `${formatNumber(read.value * shown.scale, shown.precision)} ${shown.unit}` };
}

/** Why `config` has no value for a pin whose cell it did run, or null when it never ran the cell. */
function blankReason(data: ResultsData, config: Config, pin: CardPin): string | null {
  const spec = pinSpec(data, config.family, pin);
  if (!data.measurements.some((m) => matches(m, config.id, m.metric, spec))) return null;
  return WARM_TURN_METRICS.has(pin.metric) ? "no warm turns" : "no value recorded";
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
      const shownPin = read?.streams == null ? pin : pinAt(pin, read.measurement.conditions.cell, read.streams);
      return {
        slot,
        pin,
        read,
        value: read?.value ?? null,
        unit,
        text: read ? formatNumber(read.value, unitPrecision(unit)) : "—",
        blank: config && !read ? blankReason(data, config, pin) : null,
        details: read && config ? pin.details.flatMap((d) => detailFor(data, config, shownPin, d) ?? []) : [],
        streams: read?.streams ?? null,
        streamTotals: read?.streamTotals ?? [],
        coldUnverified: read?.passes.some(({ measurement: m }) => m.conditions.cache_state === "cold" && m.conditions.cold_verified === false) ?? false,
        speedVsLead: null,
        leadStreams: null,
        bar: null,
      };
    });
    const seen = new Set<string>();
    const caveats: CardCaveat[] = [];
    const ids = [...(config?.caveats ?? []), ...cells.flatMap((c) => c.read?.passes.flatMap((p) => p.measurement.caveats) ?? [])];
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
