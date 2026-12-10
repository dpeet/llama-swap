import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FIXED_HARNESS,
  METRICS,
  comparisonMeasurement,
  harnessLabel,
  isFixedHarness,
  metricInfo,
  normalizeResults,
  type Measurement,
} from "./results";
import {
  COMPARE_METRICS,
  comparePoints,
  emptyResultsFilters,
  measurementShown,
  normalizeResultsFilters,
  resultsFiltersFromQuery,
} from "./resultsFilters";
import { DEFAULT_VISIBLE_COLUMNS, buildRows, cellEntries, firstSortDir, metricColumn } from "./resultsTable";

function minimalCatalog(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    hosts: { h: { label: "DGX GB10", site: "dgx", gpu: "NVIDIA GB10" } },
    builds: {},
    checkpoints: { ck: { name: "Checkpoint" } },
    configs: {
      c: {
        label: "Config",
        model: "M",
        family: "flash-next",
        host: "h",
        build: null,
        engine: "vllm",
        checkpoint: "ck",
        spec: { method: "none", label: "none" },
      },
    },
    lanes: {},
    comparisons: { dgx: { label: "DGX", gpu: "NVIDIA GB10", configs: { "flash-next": "c" } } },
    comparison_conditions: { "flash-next": { thinking_measured: false } },
    caveats: {},
    campaigns: { camp: { label: "Campaign" } },
    views: {},
    refs: {},
    ...extra,
  };
}

function bkLine(record: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: "c/bk_decode_legacy_tps/run1-short",
    config: "c",
    metric: "bk_decode_legacy_tps",
    unit: "tok/s",
    runs: [32.1],
    thinking_measured: false,
    harness: "benchkit-1",
    date: "2026-12-07",
    ...record,
  });
}

describe("benchkit-1 harness switch", () => {
  it("uses benchkit-1 as FIXED_HARNESS and labels it benchkit while fixed-2026-09-27 is history-only", () => {
    expect(FIXED_HARNESS).toBe("benchkit-1");
    expect(harnessLabel("benchkit-1")).toBe("benchkit");
    expect(harnessLabel("fixed-2026-09-27")).toBe("fixed-2026-09-27");
    expect(harnessLabel(undefined)).toBe("harness unrecorded");

    const data = normalizeResults(
      minimalCatalog(),
      [
        bkLine(),
        JSON.stringify({
          id: "c/decode_short",
          config: "c",
          metric: "decode_short",
          unit: "tok/s",
          runs: [31.0],
          thinking_measured: false,
          harness: "fixed-2026-09-27",
          date: "2026-09-30",
        }),
      ].join("\n"),
    );

    expect(data.rejected).toEqual([]);
    expect(data.measurements).toHaveLength(2);
    const bk = data.measurements.find((m) => m.harness === "benchkit-1")!;
    const legacy = data.measurements.find((m) => m.harness === "fixed-2026-09-27")!;
    expect(isFixedHarness(bk)).toBe(true);
    expect(isFixedHarness(legacy)).toBe(false);

    // Default comparability shows benchkit-1 only; "all" keeps legacy-fixed viewable
    const defaults = emptyResultsFilters();
    expect(measurementShown(bk, defaults)).toBe(true);
    expect(measurementShown(legacy, defaults)).toBe(false);
    expect(measurementShown(legacy, { ...defaults, comparability: "all" })).toBe(true);

    // Legacy harness gets an outline badge in rows when all harnesses are shown
    const rows = buildRows(data, [data.configs.c], new Map([["c", data.measurements]]));
    expect(rows[0].harnesses).toEqual(["fixed-2026-09-27"]);
  });
});

describe("benchkit metrics, selectors and default columns", () => {
  it("registers all core and extended bk_* metrics with correct direction", () => {
    for (const metric of [
      "bk_ttft_s",
      "bk_tpot_s",
      "bk_decode_legacy_tps",
      "bk_agg_decode_tps",
      "bk_client_prompt_rate",
      "bk_warm_ttft_p50_s",
      "bk_session_wall_p50_s",
      "bk_spec_ms_per_verify_step",
      "bk_quality_censoring_rate",
      "bk_quality_token_efficiency_ratio",
    ]) {
      expect(Object.hasOwn(METRICS, metric), metric).toBe(true);
    }
    expect(metricInfo("bk_ttft_s").higherIsBetter).toBe(false);
    expect(metricInfo("bk_tpot_s").higherIsBetter).toBe(false);
    expect(metricInfo("bk_decode_legacy_tps").higherIsBetter).toBe(true);
    expect(metricInfo("bk_agg_decode_tps").higherIsBetter).toBe(true);
    expect(metricInfo("bk_client_prompt_rate").higherIsBetter).toBe(true);
    expect(firstSortDir(metricColumn("bk_ttft_s"))).toBe("asc");
    expect(firstSortDir(metricColumn("bk_tpot_s"))).toBe("asc");
    expect(firstSortDir(metricColumn("bk_decode_legacy_tps"))).toBe("desc");
  });

  it("registers the warm-turn, later-turn and turn-rate metrics for the table and the comparison, each best-first", () => {
    const higherIsBetter = {
      bk_warm_turn_decode_tps: true,
      bk_warm_turn_tpot_s: false,
      bk_later_turn_ttft_s: false,
      bk_later_turn_warm_share: true,
      bk_later_turn_miss_share: false,
      bk_session_turn_done_rate: true,
      bk_session_turn_wrong_rate: false,
      bk_session_turn_detour_rate: false,
      bk_session_turn_capped_rate: false,
    };
    for (const [metric, higher] of Object.entries(higherIsBetter)) {
      expect(Object.hasOwn(METRICS, metric), metric).toBe(true);
      expect(metricInfo(metric).higherIsBetter, metric).toBe(higher);
      expect(firstSortDir(metricColumn(metric)), metric).toBe(higher ? "desc" : "asc");
      expect(COMPARE_METRICS, metric).toContain(metric);
      expect(resultsFiltersFromQuery(`compare=${metric}`).compareMetric, metric).toBe(metric);
    }
  });

  it("prints per-token time in milliseconds in the table, header and cell alike", () => {
    const data = normalizeResults(minimalCatalog(), bkLine({ id: "c/bk_warm_turn_tpot_s/x", metric: "bk_warm_turn_tpot_s", unit: "s", runs: [0.02271, 0.003], precision: undefined }));
    const [row] = buildRows(data, [data.configs.c], new Map([["c", data.measurements]]));
    expect(metricColumn("bk_warm_turn_tpot_s").unit).toBe("ms/tok");
    expect(cellEntries(row, "bk_warm_turn_tpot_s")[0].text).toBe("22.7 / 3.0");
  });

  it("switches COMPARE_METRICS, default compareMetric and DEFAULT_VISIBLE_COLUMNS to bk_*", () => {
    expect(COMPARE_METRICS).toContain("bk_decode_legacy_tps");
    expect(COMPARE_METRICS).toContain("bk_tpot_s");
    expect(COMPARE_METRICS).toContain("bk_agg_decode_tps");
    expect(COMPARE_METRICS).toContain("bk_client_prompt_rate");
    expect(COMPARE_METRICS).toContain("bk_ttft_s");
    expect(COMPARE_METRICS as readonly string[]).not.toContain("decode_short");
    expect(emptyResultsFilters().compareMetric).toBe("bk_decode_legacy_tps");
    expect(normalizeResultsFilters({ compareMetric: "decode_short" }).compareMetric).toBe("bk_decode_legacy_tps");
    expect(DEFAULT_VISIBLE_COLUMNS).toEqual([
      "host",
      "bk_decode_legacy_tps",
      "bk_tpot_s",
      "bk_agg_decode_tps",
      "bk_client_prompt_rate",
      "bk_ttft_s",
    ]);
  });
});

describe("coerceConditions for benchkit and unknown keys", () => {
  it("preserves string, boolean, integer and string-array conditions including unknown keys", () => {
    const data = normalizeResults(
      minimalCatalog(),
      bkLine({
        conditions: {
          profile: "ab-quick",
          workload: "sessions/v1",
          cache_state: "cold",
          cold_verified: true,
          spec_status: "ok",
          capabilities_used: ["salt", "metrics"],
          concurrency: 4,
          max_tokens: 256,
          future_flag: false,
          future_tag: "alpha",
          future_list: ["a", "b"],
          bad_empty: "",
          bad_obj: { nested: 1 },
          bad_arr: ["ok", 3],
        },
      }),
    );
    expect(data.rejected).toEqual([]);
    expect(data.measurements[0].conditions).toEqual({
      profile: "ab-quick",
      workload: "sessions/v1",
      cache_state: "cold",
      cold_verified: true,
      spec_status: "ok",
      capabilities_used: ["salt", "metrics"],
      concurrency: 4,
      max_tokens: 256,
      future_flag: false,
      future_tag: "alpha",
      future_list: ["a", "b"],
    });
  });

  it("keeps empty string arrays such as capabilities_used: []", () => {
    const data = normalizeResults(
      minimalCatalog(),
      bkLine({ conditions: { cache_state: "warm", cold_verified: false, capabilities_used: [] } }),
    );
    expect(data.rejected).toEqual([]);
    expect(data.measurements[0].conditions).toEqual({
      cache_state: "warm",
      cold_verified: false,
      capabilities_used: [],
    });
  });
});

describe("comparison policy validation and array-valued condition matching", () => {
  it("validates benchkit policy conditions including boolean and array values", () => {
    const cat = minimalCatalog({
      comparison_conditions: {
        "flash-next": {
          thinking_measured: false,
          campaign: "camp",
          conditions: {
            profile: "ab-quick",
            cache_state: "cold",
            cold_verified: true,
            capabilities_used: ["salt", "metrics"],
          },
        },
      },
    });
    const jsonl = [
      bkLine({
        id: "c/bk_decode_legacy_tps/match",
        campaign: "camp",
        date: "2026-12-06",
        runs: [34.5],
        conditions: {
          profile: "ab-quick",
          cache_state: "cold",
          cold_verified: true,
          capabilities_used: ["salt", "metrics"],
          concurrency: 1,
        },
      }),
      bkLine({
        id: "c/bk_decode_legacy_tps/wrong-caps",
        campaign: "camp",
        date: "2026-12-07",
        runs: [99.9],
        conditions: {
          profile: "ab-quick",
          cache_state: "cold",
          cold_verified: true,
          capabilities_used: ["salt"],
        },
      }),
      bkLine({
        id: "c/bk_decode_legacy_tps/unverified",
        campaign: "camp",
        date: "2026-12-07",
        runs: [88.8],
        conditions: {
          profile: "ab-quick",
          cache_state: "cold",
          cold_verified: false,
          capabilities_used: ["salt", "metrics"],
        },
      }),
    ].join("\n");

    const data = normalizeResults(cat, jsonl);
    expect(data.rejected).toEqual([]);
    const picked = comparisonMeasurement(data, data.configs.c, "bk_decode_legacy_tps");
    expect(picked?.id).toBe("c/bk_decode_legacy_tps/match");
    expect(comparePoints(data, { ...emptyResultsFilters(), family: "flash-next" }).map((p) => p.measurement.id)).toEqual([
      "c/bk_decode_legacy_tps/match",
    ]);
  });

  it.each([
    { thinking_measured: false, conditions: { cache_state: "hot" } },
    { thinking_measured: false, conditions: { cold_verified: "true" } },
    { thinking_measured: false, conditions: { spec_status: "invalid" } },
    { thinking_measured: false, conditions: { profile: "" } },
    { thinking_measured: false, conditions: { capabilities_used: "salt" } },
    { thinking_measured: false, conditions: { capabilities_used: [1] } },
    { thinking_measured: false, conditions: { capabilities_used: [""] } },
  ])("rejects invalid benchkit comparison policy %j", (policy) => {
    const data = normalizeResults(
      minimalCatalog({ comparison_conditions: { "flash-next": policy } }),
      bkLine(),
    );
    expect(data.rejected.some((r) => r.id === "flash-next")).toBe(true);
    expect(comparisonMeasurement(data, data.configs.c, "bk_decode_legacy_tps")).toBeNull();
  });

  it("never drops legacy fixed-2026-09-27 rows from normalized data", () => {
    const legacy: Partial<Measurement> = {
      id: "c/decode_short",
      config: "c",
      metric: "decode_short",
      unit: "tok/s",
      runs: [32.16],
      thinking_measured: false,
      harness: "fixed-2026-09-27",
    };
    const data = normalizeResults(minimalCatalog(), JSON.stringify(legacy));
    expect(data.rejected).toEqual([]);
    expect(data.measurements).toHaveLength(1);
    expect(comparisonMeasurement(data, data.configs.c, "decode_short")).toBeNull();
  });
});

describe("Svelte component harness text", () => {
  const dir = fileURLToPath(new URL("../components/results/", import.meta.url));

  it("does not hardcode fixed-2026-09-27 in HostCompare or DetailDialog", () => {
    const hostCompare = readFileSync(dir + "HostCompare.svelte", "utf8");
    const detailDialog = readFileSync(dir + "DetailDialog.svelte", "utf8");
    expect(hostCompare).not.toContain("fixed 2026-09-27");
    expect(hostCompare).not.toContain("fixed-2026-09-27");
    expect(hostCompare).toContain("FIXED_HARNESS");
    expect(detailDialog).not.toContain("fixed-2026-09-27");
    expect(detailDialog).toContain("isFixedHarness");
  });
});
