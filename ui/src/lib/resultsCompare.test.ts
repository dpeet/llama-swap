import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { normalizeResults, type ResultsData } from "./results";
import { LEGACY_HARNESS, withBenchkitTwins } from "./__fixtures__/results/benchkitTwins";
import { compareDomainMax, compareLanes, familyRatio, hostRows, niceMax, rowRatio, shortConfigName } from "./resultsCompare";
import { comparePoints, emptyResultsFilters, shownMeasurements } from "./resultsFilters";

function load(dir: string): ResultsData {
  const fixtureDir = fileURLToPath(new URL(dir, import.meta.url));
  return normalizeResults(JSON.parse(readFileSync(fixtureDir + "catalog.json", "utf8")), readFileSync(fixtureDir + "measurements.jsonl", "utf8"));
}
// The trial fixture as recorded is history-only (no benchkit-1 rows); `trial` adds benchkit-1 twins beside the legacy rows.
const history = load("./__fixtures__/results/trial/");
const trial = withBenchkitTwins(history);
const clone = () => structuredClone(trial);
const summary = (rows: ReturnType<typeof hostRows>) => rows.map((r) => [r.label, r.config?.id ?? null, r.value ? Number(r.value.value.toFixed(3)) : null]);

describe("selected hardware comparisons", () => {
  it("uses explicit measured references, independent of lane presence, status and order", () => {
    const data = clone();
    const before = summary(hostRows(data, "flash-next", "bk_decode_legacy_tps"));
    data.lanes = {};
    expect(summary(hostRows(data, "flash-next", "bk_decode_legacy_tps"))).toEqual(before);
    expect(before).toEqual([["DGX", "dgx-vllm-fn@v030-arma", 32.16], ["H100", "V1-09b", 95.235]]);
  });

  it("never switches to a faster config or to a lane's current config", () => {
    const data = clone();
    const slower = data.measurements.find((m) => m.config === "dgx-vllm-fn@8a72" && m.metric === "bk_decode_legacy_tps")!;
    data.measurements.push({ ...slower, id: "dgx-vllm-fn@8a72/faster", date: "2099-01-01", runs: [999] });
    const [row] = hostRows(data, "flash-next", "bk_decode_legacy_tps");
    expect(row.config?.id).toBe("dgx-vllm-fn@v030-arma");
    expect(row.value?.value).toBeCloseTo(32.16);
    expect(row).not.toHaveProperty("best");
    expect(row).not.toHaveProperty("lane");
  });

  it("preserves hardware rows when a family or a selected metric is missing", () => {
    expect(summary(hostRows(trial, "unknown", "bk_decode_legacy_tps"))).toEqual([["DGX", null, null], ["H100", null, null]]);
    const [row] = hostRows(trial, "27b", "decode_prose");
    expect(row.config?.id).toBe("dgx-sglang-27b@0928");
    expect(row.value).toBeNull();
    expect(row.status).toBe("no-value");
  });

  it("shares strict policy, fixed-harness and supersession checks with expanded points", () => {
    const data = clone();
    const source = data.measurements.find((m) => m.config === "V1-09b" && m.metric === "bk_decode_legacy_tps")!;
    data.measurements.push(
      { ...source, id: "V1-09b/future-nonfixed", date: "2099-01-01", harness: "other", runs: [999] },
      { ...source, id: "V1-09b/future-legacy", date: "2099-01-01", harness: LEGACY_HARNESS, runs: [996] },
      { ...source, id: "V1-09b/future-superseded", date: "2099-01-01", superseded_by: source.id, runs: [998] },
      { ...source, id: "V1-09b/future-thinking", date: "2099-01-01", thinking_measured: true, runs: [997] },
    );
    const row = hostRows(data, "flash-next", "bk_decode_legacy_tps")[1];
    const point = comparePoints(data, { ...emptyResultsFilters(), family: "flash-next" }).find((p) => p.config.id === "V1-09b");
    expect(source.id).toBe("V1-09b/bk_decode_legacy_tps");
    expect(row.value?.measurement.id).toBe(source.id);
    expect(point?.measurement.id).toBe(source.id);
  });

  it("uses newest date then codepoint id, consistently in both comparisons", () => {
    const data = clone();
    const source = data.measurements.find((m) => m.config === "V1-09b" && m.metric === "bk_decode_legacy_tps")!;
    data.measurements.push(
      { ...source, id: "V1-09b/z", date: "2099-01-01", runs: [105] },
      { ...source, id: "V1-09b/a", date: "2099-01-01", runs: [104] },
      { ...source, id: "V1-09b/zz", date: "2098-01-01", runs: [106] },
    );
    expect(hostRows(data, "flash-next", "bk_decode_legacy_tps")[1].value?.value).toBe(105);
    expect(comparePoints(data, { ...emptyResultsFilters(), family: "flash-next" }).find((p) => p.config.id === "V1-09b")?.value).toBe(105);
  });

  it("fails closed for a missing family policy", () => {
    const data = clone();
    delete data.comparison_conditions["flash-next"];
    expect(hostRows(data, "flash-next", "bk_decode_legacy_tps").every((r) => r.value === null)).toBe(true);
    expect(comparePoints(data, { ...emptyResultsFilters(), family: "flash-next" })).toEqual([]);
  });

  it("matches nested reasoning conditions as a subset and pins the campaign", () => {
    const data = clone();
    data.comparison_conditions["flash-next"] = { thinking_measured: true, campaign: "original", conditions: { reasoning_effort: "low" } };
    const source = data.measurements.find((m) => m.config === "V1-09b" && m.metric === "bk_decode_legacy_tps")!;
    data.measurements.push(
      { ...source, id: "original", campaign: "original", thinking_measured: true, conditions: { reasoning_effort: "low", output_tokens: 100 }, runs: [47.47] },
      { ...source, id: "repeat", date: "2099-01-01", campaign: "repeat", thinking_measured: true, conditions: { reasoning_effort: "low" }, runs: [47.46] },
      { ...source, id: "high", date: "2099-01-01", campaign: "original", thinking_measured: true, conditions: { reasoning_effort: "high" }, runs: [999] },
    );
    expect(hostRows(data, "flash-next", "bk_decode_legacy_tps")[1].value?.value).toBe(47.47);
    expect(comparePoints(data, { ...emptyResultsFilters(), family: "flash-next" }).find((p) => p.config.id === "V1-09b")?.value).toBe(47.47);
  });

  it("computes lower-is-better ratios as yours divided by selected measured time", () => {
    const [row] = hostRows(trial, "flash-next", "bk_ttft_s");
    expect(rowRatio(row, 0.5)).toBeCloseTo(0.5 / 1.751);
    expect(rowRatio(row, null)).toBeNull();
    expect(shortConfigName(trial.configs["V1-09b"])).toBe("V1-09b vllm");
  });
});

describe("family ratio", () => {
  it("divides the primary value by the compared family's, null when either is missing", () => {
    const [primary] = hostRows(trial, "flash-next", "bk_decode_legacy_tps");
    const [other, otherUnmeasured] = hostRows(trial, "27b", "bk_decode_legacy_tps");
    expect(other.value).not.toBeNull();
    expect(familyRatio(primary, other)).toBeCloseTo(primary.value!.value / other.value!.value);
    expect(familyRatio(primary, { ...otherUnmeasured, value: null })).toBeNull();
    expect(familyRatio({ ...primary, value: null }, other)).toBeNull();
  });
});

describe("comparison scale", () => {
  it("rounds the shared axis to a useful zero-based maximum", () => {
    expect(niceMax(0)).toBe(1);
    expect(niceMax(221.25 * 1.04)).toBe(250);
    const rows = hostRows(trial, "flash-next", "bk_decode_legacy_tps");
    expect(compareDomainMax(rows, [], null)).toBe(100);
    expect(compareDomainMax(rows, [130], null)).toBe(150);
    expect(compareDomainMax(rows, [], 150)).toBe(200);
    // a compare family's larger value widens the scale so its bar can't overflow
    const other = rows.map((r) => ({ ...r, value: r.value && { ...r.value, value: 130 } }));
    expect(compareDomainMax(rows, [], null, [other])).toBe(150);
  });
});

describe("recorded comparison matrix", () => {
  // The live fixture holds no benchkit-1 rows yet, so the recorded values are checked on benchkit-1 twins of its legacy rows.
  const liveHistory = load("./__fixtures__/results/");
  const live = withBenchkitTwins(liveHistory);
  it("is history-only as recorded: hardware rows keep their configs but no value, and the legacy rows stay in the data", () => {
    for (const family of ["flash-next", "27b", "nemotron", "k2-horizon"]) {
      const rows = hostRows(liveHistory, family, "bk_decode_legacy_tps");
      expect(rows.map((r) => r.key)).toEqual(["dgx", "gh200", "h100", "a100"]);
      expect(rows.map((r) => r.config?.id ?? null)).toEqual(hostRows(live, family, "bk_decode_legacy_tps").map((r) => r.config?.id ?? null));
      expect(rows.every((r) => r.value === null)).toBe(true);
    }
    expect(liveHistory.measurements.some((m) => m.id === "dgx-vllm-fn@v030-arma/decode_short" && m.harness === LEGACY_HARNESS)).toBe(true);
  });
  it.each([
    ["flash-next", [32.16, 258.405, 98.135, null]],
    ["27b", [22.94, 137.63, 154.18, 123.46]],
    ["nemotron", [31.07, 242.18, null, 35.23]],
    ["k2-horizon", [null, 47.47, null, 85.5]],
  ] as const)("shows one row per hardware class for %s", (family, values) => {
    const rows = hostRows(live, family, "bk_decode_legacy_tps");
    expect(rows.map((r) => r.key)).toEqual(["dgx", "gh200", "h100", "a100"]);
    rows.forEach((r, i) => values[i] === null ? expect(r.value).toBeNull() : expect(r.value?.value).toBeCloseTo(values[i]!, 5));
    expect(rows.filter((r) => r.label === "GH200")).toHaveLength(1);
  });
  it("keeps failed or unsupported hardware empty and never fills missing metrics", () => {
    expect(hostRows(live, "k2-horizon", "bk_decode_legacy_tps")[0].config).toBeNull();
    expect(hostRows(live, "flash-next", "bk_decode_legacy_tps")[3].config).toBeNull();
    expect(hostRows(live, "flash-next", "bk_client_prompt_rate")[2].value).toBeNull();
    expect(hostRows(live, "nemotron", "bk_agg_decode_tps").every((r) => r.value === null)).toBe(true);
    expect(hostRows(live, "other", "bk_decode_legacy_tps").every((r) => r.value === null)).toBe(true);
  });
});

describe("comparison metadata normalization", () => {
  const fixturePath = fileURLToPath(new URL("./__fixtures__/results/trial/catalog.json", import.meta.url));
  const jsonl = readFileSync(fileURLToPath(new URL("./__fixtures__/results/trial/measurements.jsonl", import.meta.url)), "utf8");
  const catalog = () => JSON.parse(readFileSync(fixturePath, "utf8"));

  it.each([
    null, [], {}, { thinking_measured: "false" }, { thinking_measured: false, extra: true },
    { thinking_measured: false, campaign: "missing-campaign" },
    { thinking_measured: false, conditions: null },
    { thinking_measured: false, conditions: {} },
    { thinking_measured: false, conditions: { frames: 5 } },
    { thinking_measured: true, conditions: { reasoning_effort: 3 } },
    { thinking_measured: true, conditions: { reasoning_effort: "unknown" } },
  ])("surfaces and fails closed for invalid policy %j", (policy) => {
    const raw = catalog();
    raw.comparison_conditions["flash-next"] = policy;
    const data = withBenchkitTwins(normalizeResults(raw, jsonl));
    expect(data.rejected.some((r) => r.id === "flash-next")).toBe(true);
    expect(hostRows(data, "flash-next", "bk_decode_legacy_tps").every((r) => r.value === null)).toBe(true);
    expect(comparePoints(data, { ...emptyResultsFilters(), family: "flash-next" })).toEqual([]);
  });

  it("selects a value under the recorded valid policy, so the fail-closed cases above are not vacuous", () => {
    const data = withBenchkitTwins(normalizeResults(catalog(), jsonl));
    expect(data.rejected.some((r) => r.id === "flash-next")).toBe(false);
    expect(hostRows(data, "flash-next", "bk_decode_legacy_tps").every((r) => r.value !== null)).toBe(true);
  });

  it("reports a missing policy for mapped families but not unselected families", () => {
    const raw = catalog();
    delete raw.comparison_conditions["flash-next"];
    const data = normalizeResults(raw, jsonl);
    expect(data.rejected).toContainEqual({ id: "flash-next", reason: "comparison conditions: missing policy for selected family" });
    expect(hostRows(data, "other", "bk_decode_legacy_tps").every((r) => r.value === null)).toBe(true);
    expect(data.rejected.some((r) => r.id === "other")).toBe(false);
  });

  it("rejects missing or malformed comparison sections", () => {
    const raw = catalog();
    delete raw.comparisons;
    expect(normalizeResults(raw, jsonl).rejected.some((r) => r.id === "comparisons")).toBe(true);
    raw.comparisons = {};
    expect(normalizeResults(raw, jsonl).rejected.some((r) => r.id === "comparisons")).toBe(true);
    raw.comparisons = [];
    expect(normalizeResults(raw, jsonl).rejected.some((r) => r.id === "comparisons")).toBe(true);
  });

  it("rejects invalid config/family/GPU mappings and duplicate hardware", () => {
    const raw = catalog();
    raw.comparisons.dgx.configs.missing = "absent";
    raw.comparisons.dgx.configs["flash-next"] = "V1-09b";
    raw.comparisons.h100.configs["27b"] = "V1-09b";
    raw.comparisons.duplicate = structuredClone(raw.comparisons.h100);
    const data = normalizeResults(raw, jsonl);
    expect(data.rejected.map((r) => r.id)).toEqual(expect.arrayContaining(["dgx/missing", "dgx/flash-next", "h100/27b", "duplicate"]));
    expect(hostRows(data, "flash-next", "bk_decode_legacy_tps")[0].config).toBeNull();
    expect(hostRows(data, "flash-next", "bk_decode_legacy_tps")).toHaveLength(2);
  });

  it("handles prototype-name IDs safely and never follows inherited config references", () => {
    const raw = catalog();
    const config = raw.configs["dgx-vllm-fn@v030-arma"];
    raw.configs = JSON.parse(JSON.stringify({ ...raw.configs, constructor: config }));
    raw.comparisons = JSON.parse('{"__proto__":{"label":"Safe","gpu":"NVIDIA GB10","configs":{"flash-next":"constructor","27b":"toString"}}}');
    const data = normalizeResults(raw, jsonl);
    expect(Object.keys(data.comparisons)).toEqual(["__proto__"]);
    expect(data.comparisons["__proto__"].configs["flash-next"]).toBe("constructor");
    expect(data.comparisons["__proto__"].configs["27b"]).toBeUndefined();
    expect(data.rejected.some((r) => r.id === "__proto__/27b")).toBe(true);
  });
});

describe("strip lanes", () => {
  it("makes one lane per family, primary first, each from that family's comparable points", () => {
    const filters = { ...emptyResultsFilters(), family: "flash-next" };
    const lanes = compareLanes(trial, filters, ["27b"]);
    expect(lanes.map((l) => l.family)).toEqual(["flash-next", "27b"]);
    expect(lanes[0].points).toEqual(comparePoints(trial, filters));
    expect(lanes[1].points).toEqual(comparePoints(trial, { ...filters, family: "27b" }));
    expect(lanes[1].points.length).toBeGreaterThan(0);
  });

  it("is a single lane with no compare families", () => {
    expect(compareLanes(trial, { ...emptyResultsFilters(), family: "27b" }, []).map((l) => l.family)).toEqual(["27b"]);
  });
});

describe("history-only data (zero benchkit-1 rows)", () => {
  it("leaves the comparable view empty and keeps every legacy row visible as history", () => {
    expect(history.measurements.some((m) => m.harness === "benchkit-1")).toBe(false);
    const defaults = emptyResultsFilters();
    for (const family of ["flash-next", "27b"]) {
      const rows = hostRows(history, family, defaults.compareMetric);
      expect(rows.map((r) => r.config?.id ?? null)).toEqual(hostRows(trial, family, defaults.compareMetric).map((r) => r.config?.id ?? null));
      expect(rows.every((r) => r.value === null)).toBe(true);
      expect(comparePoints(history, { ...defaults, family })).toEqual([]);
      expect(compareLanes(history, { ...defaults, family }, [])[0].points).toEqual([]);
    }
    expect([...shownMeasurements(history, defaults).values()].flat()).toEqual([]);

    const all = [...shownMeasurements(history, { ...defaults, comparability: "all" }).values()].flat();
    const legacy = history.measurements.filter((m) => m.harness === LEGACY_HARNESS && m.superseded_by === undefined);
    expect(legacy).toHaveLength(30);
    expect(all).toEqual(expect.arrayContaining(legacy));
    expect(all.find((m) => m.id === "V1-09b/decode_short")?.runs).toEqual([95.24, 95.23]);
  });
});
