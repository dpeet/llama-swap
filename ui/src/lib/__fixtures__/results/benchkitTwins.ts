import { FIXED_HARNESS, type ResultsData } from "../../results";

/** The comparable harness before benchkit-1; its rows are history now. */
export const LEGACY_HARNESS = "fixed-2026-09-27";

/**
 * Each legacy metric's benchkit-1 analogue in the same unit. decode_balanced has none, because bk_tpot_s is
 * seconds per token, not tok/s.
 */
export const BENCHKIT_ANALOGUE: Record<string, string> = {
  decode_short: "bk_decode_legacy_tps",
  decode_4stream: "bk_agg_decode_tps",
  prefill_cold: "bk_client_prompt_rate",
  ttft_cold: "bk_ttft_s",
};

const twinId = (id: string, from: string, to: string) => id.replace(`/${from}`, `/${to}`);

/**
 * A copy of `data` with a benchkit-1 twin beside every legacy-harness row of a mapped metric (same values, id
 * `<config>/<bk metric>…`), because no real benchkit-1 rows exist yet and the comparison logic needs comparable
 * rows to select from. The legacy originals stay in place as history.
 */
export function withBenchkitTwins(data: ResultsData): ResultsData {
  const out = structuredClone(data);
  for (const m of data.measurements) {
    const metric = BENCHKIT_ANALOGUE[m.metric];
    if (m.harness !== LEGACY_HARNESS || metric === undefined) continue;
    const twin = { ...structuredClone(m), id: twinId(m.id, m.metric, metric), metric, harness: FIXED_HARNESS };
    if (m.superseded_by !== undefined) twin.superseded_by = twinId(m.superseded_by, m.metric, metric);
    out.measurements.push(twin);
  }
  return out;
}
