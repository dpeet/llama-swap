import { describe, expect, it } from "vitest";
import { aggregateNumber, formatMeasurement, normalizeResults, type ResultsData } from "./results";
import { hostRows } from "./resultsCompare";
import { COMPARE_METRIC_LABELS } from "./resultsFilters";
import { speedCard, unitPrecision } from "./speedCard";

// A two-family catalog: flash-next has a card policy, qwen4 does not. DGX measures every slot, GH200 only
// some (and has a tie), H100 has a build but no matching row, A100 has no flash-next config at all, Mac has
// unverified cold rows.
const PIN = { profile: "ab-quick", reasoning_effort: "low" };
const slot = (label: string, metric: string, cell: string, better: string, details?: string[]) => ({
  label,
  metric,
  better,
  ...(details ? { details } : {}),
  thinking_measured: true,
  conditions: { ...PIN, cell },
});
const host = (label: string, gpu: string) => ({ label, site: "x", gpu, memory_gb: 1, arch: "x86_64" });
const config = (id: string, family: string, hostId: string, extra: object = {}) => ({
  label: `${id} build`,
  model: "m",
  family,
  host: hostId,
  build: null,
  engine: "vllm",
  checkpoint: "c",
  spec: { method: "none", label: "no spec" },
  flags: [],
  env: {},
  ...extra,
});
const catalog = {
  hosts: { dgx: host("DGX GB10", "NVIDIA GB10"), gh: host("GH200 box", "GH200"), h1: host("H100 box", "H100 PCIe"), a1: host("A100 box", "A100 PCIe"), mac: host("Mac box", "M5") },
  configs: {
    "dgx-fn": config("dgx-fn", "flash-next", "dgx"),
    "gh-fn": config("gh-fn", "flash-next", "gh"),
    "h1-fn": config("h1-fn", "flash-next", "h1", { caveats: ["apc-off"] }),
    "mac-fn": config("mac-fn", "flash-next", "mac"),
    "a1-other": config("a1-other", "qwen4", "a1"),
    "dgx-q4": config("dgx-q4", "qwen4", "dgx"),
  },
  caveats: { "apc-off": { mark: "†", text_md: "Prefix caching off on this build." } },
  comparisons: {
    // catalog order puts DGX second on purpose: the card must still list it first
    gh200: { label: "GH200", gpu: "GH200", configs: { "flash-next": "gh-fn" } },
    dgx: { label: "DGX", gpu: "NVIDIA GB10", configs: { "flash-next": "dgx-fn", qwen4: "dgx-q4" } },
    h100: { label: "H100", gpu: "H100 PCIe", configs: { "flash-next": "h1-fn" } },
    a100: { label: "A100", gpu: "A100 PCIe", configs: { qwen4: "a1-other" } },
    mac: { label: "Mac", gpu: "M5", configs: { "flash-next": "mac-fn" } },
  },
  comparison_conditions: {
    "flash-next": {
      harness: "benchkit-1",
      thinking_measured: true,
      conditions: { reasoning_effort: "low" },
      card: {
        prefill: slot("Prefill", "bk_client_prompt_rate", "length-32000", "higher"),
        ttft: slot("TTFT", "bk_ttft_s", "length-4000", "lower"),
        decode: slot("Decode", "bk_decode_legacy_tps", "v1-low-c1", "higher", ["bk_tpot_s"]),
        replay_time: slot("Replay", "bk_session_wall_p50_s", "v1-low-c1", "lower", ["bk_session_output_tokens"]),
      },
    },
    qwen4: { thinking_measured: false },
  },
};

let n = 0;
const row = (config: string, metric: string, cell: string, runs: number[], extra: object = {}) => ({
  id: `${config}/${metric}/${cell}/${n++}`,
  config,
  metric,
  runs,
  unit: metric.endsWith("_s") ? "s" : metric === "bk_session_output_tokens" ? "tokens" : "tok/s",
  thinking_measured: true,
  harness: "benchkit-1",
  date: "2026-12-01",
  conditions: { ...PIN, cell },
  ...extra,
});
const measurements = [
  // DGX: every slot; decode has an odd n (median is the middle run, not the mean), replay an even n
  row("dgx-fn", "bk_client_prompt_rate", "length-32000", [1000.4]),
  row("dgx-fn", "bk_ttft_s", "length-4000", [0.5, 0.52, 0.5]),
  row("dgx-fn", "bk_decode_legacy_tps", "v1-low-c1", [40, 44.09, 100]),
  row("dgx-fn", "bk_tpot_s", "v1-low-c1", [0.0227]),
  row("dgx-fn", "bk_session_wall_p50_s", "v1-low-c1", [160, 162.345]),
  row("dgx-fn", "bk_session_output_tokens", "v1-low-c1", [9866]),
  // distractors that must never be picked: other cell, other effort, non-benchkit harness, superseded, thinking off
  row("dgx-fn", "bk_ttft_s", "length-1000", [0.01], { date: "2099-01-01" }),
  row("dgx-fn", "bk_ttft_s", "length-4000", [0.01], { date: "2099-01-01", conditions: { profile: "ab-quick", cell: "length-4000", reasoning_effort: "xhigh" } }),
  row("dgx-fn", "bk_ttft_s", "length-4000", [0.01], { date: "2099-01-01", harness: "fixed-2026-09-27" }),
  row("dgx-fn", "bk_ttft_s", "length-4000", [0.01], { date: "2099-01-01", thinking_measured: false }),
  row("dgx-fn", "bk_ttft_s", "length-4000", [0.01], { date: "2099-01-01", superseded_by: "dgx-fn/other" }),
  // GH200: a tie on prefill (same date, ids differ: the larger id wins) and a newer date beating an older one on ttft
  row("gh-fn", "bk_client_prompt_rate", "length-32000", [2000], { id: "gh-fn/prefill/a" }),
  row("gh-fn", "bk_client_prompt_rate", "length-32000", [2500], { id: "gh-fn/prefill/b" }),
  row("gh-fn", "bk_ttft_s", "length-4000", [0.9], { id: "gh-fn/ttft/new", date: "2026-12-05" }),
  row("gh-fn", "bk_ttft_s", "length-4000", [0.1], { id: "gh-fn/ttft/zzz-old", date: "2026-11-01" }),
  row("gh-fn", "bk_decode_legacy_tps", "v1-low-c1", [88.5, 91.5]),
  // H100: only a legacy-cell row, so no card slot matches; its newest row of any kind is still reported
  row("h1-fn", "bk_ttft_s", "length-1000", [0.3], { date: "2026-10-24" }),
  // Mac: cold rows the harness could not verify
  row("mac-fn", "bk_client_prompt_rate", "length-32000", [333.33], { conditions: { ...PIN, cell: "length-32000", cache_state: "cold", cold_verified: false } }),
  // an older row for a box with no flash-next config, to prove the date comes from any of its configs
  row("a1-other", "bk_ttft_s", "length-4000", [1], { date: "2026-09-01", thinking_measured: false }),
];

const data: ResultsData = normalizeResults(catalog, measurements.map((m) => JSON.stringify(m)).join("\n"));
const card = speedCard(data, "flash-next")!;
const cellOf = (box: string, slotId: string) => card.rows.find((r) => r.key === box)!.cells.find((c) => c.slot === slotId)!;

describe("speed card", () => {
  it("accepts the catalog's card policy", () => {
    expect(data.rejected).toEqual([]);
    expect(card.slots.map((s) => s.slot)).toEqual(["prefill", "ttft", "decode", "replay_time"]);
  });

  it("lists DGX first, then the fixed box order, whatever the catalog order", () => {
    expect(card.rows.map((r) => r.key)).toEqual(["dgx", "gh200", "h100", "a100", "mac"]);
  });

  it("selects a pinned hit and ignores other cells, efforts, harnesses, thinking modes and superseded rows", () => {
    const ttft = cellOf("dgx", "ttft");
    expect(ttft.value).toBeCloseTo(0.5);
    expect(ttft.measurement?.conditions.cell).toBe("length-4000");
    expect(ttft.n).toBe(3);
  });

  it("breaks ties by newest date, then by the larger id", () => {
    expect(cellOf("gh200", "prefill").value).toBe(2500);
    expect(cellOf("gh200", "ttft").value).toBe(0.9);
  });

  it("shows the median of the runs with n, not the mean", () => {
    const decode = cellOf("dgx", "decode");
    expect(aggregateNumber(decode.measurement!, "mean")).toBeCloseTo(61.363, 2);
    expect(decode.value).toBe(44.09);
    expect(decode.n).toBe(3);
    expect(cellOf("dgx", "replay_time").value).toBeCloseTo(161.1725);
    expect(cellOf("dgx", "replay_time").n).toBe(2);
  });

  it("rounds per unit: whole tok/s and tokens, hundredths of a second, milliseconds for TPOT", () => {
    expect(unitPrecision("tok/s")).toBe(0);
    expect(cellOf("dgx", "prefill").text).toBe("1,000");
    expect(cellOf("dgx", "decode").text).toBe("44");
    expect(cellOf("dgx", "replay_time").text).toBe("161.17");
    expect(cellOf("dgx", "ttft").text).toBe("0.50");
    expect(cellOf("dgx", "decode").details).toEqual([{ metric: "bk_tpot_s", label: "TPOT", text: "22.7 ms/tok" }]);
    expect(cellOf("dgx", "replay_time").details[0].text).toBe("9,866 tokens");
  });

  it("reads speed against DGX whichever way the metric points", () => {
    expect(cellOf("gh200", "prefill").speedVsLead).toBeCloseTo(2500 / 1000.4);
    expect(cellOf("gh200", "ttft").speedVsLead).toBeCloseTo(0.5 / 0.9); // slower than DGX, so below 1
    expect(cellOf("dgx", "ttft").speedVsLead).toBe(1);
    expect(cellOf("gh200", "prefill").bar).toBe(1);
    expect(cellOf("dgx", "prefill").bar).toBeCloseTo(1000.4 / 2500);
  });

  it("marks a box with a build but no matching row as not measured, with its newest row of any kind", () => {
    const h100 = card.rows.find((r) => r.key === "h100")!;
    expect(h100.cells.every((c) => c.value === null && c.text === "—")).toBe(true);
    expect(h100.newestDate).toBe("2026-10-24");
    expect(h100.caveats.map((c) => c.mark)).toEqual(["†"]);
    expect(cellOf("h100", "prefill").speedVsLead).toBeNull();
  });

  it("marks a box with no flash-next config as not measured and dates it from its other configs", () => {
    const a100 = card.rows.find((r) => r.key === "a100")!;
    expect(a100.config).toBeNull();
    expect(a100.cells.every((c) => c.value === null)).toBe(true);
    expect(a100.newestDate).toBe("2026-09-01");
  });

  it("flags unverified cold rows", () => {
    expect(cellOf("mac", "prefill").coldUnverified).toBe(true);
    expect(cellOf("mac", "prefill").text).toBe("333");
    expect(cellOf("dgx", "prefill").coldUnverified).toBe(false);
  });

  it("gives a family without a card policy no card and keeps today's mean-based rows", () => {
    expect(speedCard(data, "qwen4")).toBeNull();
    expect(speedCard(data, "unknown")).toBeNull();
    const rows = hostRows(data, "qwen4", "bk_ttft_s");
    expect(rows.find((r) => r.key === "a100")?.value?.value).toBe(1); // the policy pick, mean of its one run
    expect(rows.find((r) => r.key === "dgx")?.value).toBeNull();
  });
});

describe("compare rows on a card family", () => {
  it("hostRows reads the slot's pinned cell and its median, so it matches the card", () => {
    const rows = hostRows(data, "flash-next", "bk_decode_legacy_tps");
    expect(rows.find((r) => r.key === "dgx")?.value?.value).toBe(44.09);
    expect(rows.find((r) => r.key === "gh200")?.value?.value).toBe(90);
    expect(rows.find((r) => r.key === "h100")?.status).toBe("no-value");
  });

  it("falls back to the policy pick and mean for a metric with no slot", () => {
    const rows = hostRows(data, "flash-next", "bk_tpot_s");
    expect(rows.find((r) => r.key === "dgx")?.value?.value).toBeCloseTo(0.0227);
  });

  it("offers plain labels for every card metric", () => {
    expect(COMPARE_METRIC_LABELS.bk_session_wall_p50_s).toBe("Agent replay time");
    expect(COMPARE_METRIC_LABELS.bk_client_prompt_rate).toBe("Prefill speed");
  });
});

describe("formatMeasurement median", () => {
  it("prints the median at the requested precision", () => {
    const m = data.measurements.find((x) => x.config === "dgx-fn" && x.metric === "bk_decode_legacy_tps")!;
    expect(formatMeasurement(m, { aggregate: "median", precision: 0 })).toBe("44");
    const even = data.measurements.find((x) => x.config === "dgx-fn" && x.metric === "bk_session_wall_p50_s")!;
    expect(formatMeasurement(even, { aggregate: "median", precision: 2 })).toBe("161.17");
  });
});
