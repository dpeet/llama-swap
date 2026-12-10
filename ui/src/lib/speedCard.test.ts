import { describe, expect, it } from "vitest";
import { aggregateNumber, formatMeasurement, normalizeResults, type ResultsData } from "./results";
import { hostRows } from "./resultsCompare";
import { COMPARE_METRIC_LABELS, comparePoints, emptyResultsFilters } from "./resultsFilters";
import { compareTarget, metricDisplay, passSummary, speedCard, unitPrecision } from "./speedCard";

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
  // GH200: two same-day passes on prefill (neither id may win) and two passes five weeks apart on ttft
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
    expect(ttft.read?.passes.map((p) => p.measurement.conditions.cell)).toEqual(["length-4000"]);
    expect([ttft.read?.n, ttft.read?.range]).toEqual([1, null]); // three runs of one pass are one pass
  });

  it("pools every live pass instead of picking one, with the number of passes and their range", () => {
    const prefill = cellOf("gh200", "prefill").read!;
    expect([prefill.value, prefill.n, prefill.range, prefill.dates]).toEqual([2250, 2, [2000, 2500], null]);
    expect(cellOf("gh200", "prefill").text).toBe("2,250");
  });

  it("pools passes that are far apart in time, and says so", () => {
    const ttft = cellOf("gh200", "ttft").read!;
    expect([ttft.value, ttft.range, ttft.dates]).toEqual([0.5, [0.1, 0.9], ["2026-11-01", "2026-12-05"]]);
  });

  it("reads a pass as the median of its runs, not the mean", () => {
    const decode = cellOf("dgx", "decode");
    expect(aggregateNumber(decode.read!.measurement, "mean")).toBeCloseTo(61.363, 2);
    expect([decode.value, decode.read!.n]).toEqual([44.09, 1]);
    expect(cellOf("dgx", "replay_time").value).toBeCloseTo(161.1725);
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
    expect(cellOf("gh200", "prefill").speedVsLead).toBeCloseTo(2250 / 1000.4);
    expect(cellOf("mac", "prefill").speedVsLead).toBeCloseTo(333.33 / 1000.4); // slower than DGX, so below 1
    expect(cellOf("dgx", "ttft").speedVsLead).toBe(1);
    expect(cellOf("gh200", "prefill").bar).toBe(1);
    expect(cellOf("dgx", "prefill").bar).toBeCloseTo(1000.4 / 2250);
  });

  it("marks a box with a build but no matching row as not measured, with its newest row of any kind", () => {
    const h100 = card.rows.find((r) => r.key === "h100")!;
    expect(h100.cells.every((c) => c.value === null && c.text === "—" && c.blank === null)).toBe(true);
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
  it("gives every slot and box the card's number, passes and range in the comparison and the dot strip", () => {
    for (const { slot: id, pin } of card.slots) {
      const points = comparePoints(data, { ...emptyResultsFilters(), family: "flash-next", compareMetric: pin.metric as "bk_ttft_s" }, undefined, pin);
      for (const r of hostRows(data, "flash-next", pin.metric, pin)) {
        const shown = cellOf(r.key, id);
        expect([r.value?.value ?? null, r.value?.pooled?.n, r.value?.pooled?.range]).toEqual([shown.value, shown.read?.n, shown.read?.range]);
        if (r.value) expect(points.find((p) => p.config.id === r.config!.id)?.value).toBe(shown.value);
      }
    }
  });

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

// Throughput slots as the catalog pins them: one stream reads v1-low-c1 alone; best total reads it together with the
// max-stream cell, where every box ran its own stream count.
const THROUGHPUT = "bk_output_throughput_tps";
const throughputCatalog = {
  ...catalog,
  configs: { ...catalog.configs, "b27-dgx": config("b27-dgx", "27b", "dgx") },
  comparisons: { ...catalog.comparisons, dgx: { ...catalog.comparisons.dgx, configs: { ...catalog.comparisons.dgx.configs, "27b": "b27-dgx" } } },
  comparison_conditions: {
    qwen4: { thinking_measured: false },
    "27b": { thinking_measured: false },
    "flash-next": {
      ...catalog.comparison_conditions["flash-next"],
      card: {
        prefill: slot("Prefill", "bk_client_prompt_rate", "length-32000", "higher"),
        decode: slot("Decode (warm turn)", "bk_warm_turn_decode_tps", "v1-low-c1", "higher", ["bk_warm_turn_tpot_s"]),
        warm_ttft: slot("Later-turn TTFT", "bk_later_turn_ttft_s", "v1-low-c1", "lower", ["bk_later_turn_warm_share"]),
        one_stream: slot("One stream", THROUGHPUT, "v1-low-c1", "higher"),
        best_total: { ...slot("Best total", THROUGHPUT, "v1-low-c1", "higher"), best_with_cells: ["v1-low-cmax-n"] },
      },
    },
  },
};
const streams = (config: string, cell: string, concurrency: number, runs: number[], extra: object = {}, conditions: object = {}) =>
  row(config, THROUGHPUT, cell, runs, { conditions: { ...PIN, cell, concurrency, ...conditions }, ...extra });
const throughputRows = [
  // DGX: two passes at one stream, then two more stream counts in one cell, and the many-stream run wins
  streams("dgx-fn", "v1-low-c1", 1, [30], { date: "2026-12-09" }, { sessions: ["s0", "s1"] }),
  streams("dgx-fn", "v1-low-c1", 1, [29], { date: "2026-12-08" }),
  streams("dgx-fn", "v1-low-cmax-n", 2, [41, 45, 43], { date: "2026-12-09" }),
  streams("dgx-fn", "v1-low-cmax-n", 4, [53.1], { date: "2026-12-08" }, { sessions: ["s0", "s1", "s2", "s3"] }),
  // distractors: another profile's run of the same cell, the retired cell, another effort, a superseded row
  streams("dgx-fn", "v1-low-cmax-n", 4, [99], { date: "2099-01-01" }, { profile: "agentic" }),
  streams("dgx-fn", "v1-low-cmax", 4, [99], { date: "2099-01-01" }),
  streams("dgx-fn", "v1-low-cmax-n", 4, [99], { date: "2099-01-01" }, { reasoning_effort: "xhigh" }),
  streams("dgx-fn", "v1-low-cmax-n", 4, [99], { date: "2099-01-01", superseded_by: "x" }),
  // GH200: three streams
  streams("gh-fn", "v1-low-c1", 1, [264]),
  streams("gh-fn", "v1-low-cmax-n", 3, [475]),
  // Mac: one stream beats four
  streams("mac-fn", "v1-low-c1", 1, [60.2]),
  streams("mac-fn", "v1-low-cmax-n", 4, [50.7], { date: "2099-01-01" }),
  // H100: a one-stream box, so the max-stream cell ran at 1 too, on one session instead of two
  streams("h1-fn", "v1-low-c1", 1, [98.6], {}, { sessions: ["s0", "s1"] }),
  streams("h1-fn", "v1-low-cmax-n", 1, [100.4], { date: "2099-01-01" }, { sessions: ["s0"] }),
  // the decode slot: pinned cell, an unpinned metric and cell that are newer, and a per-token time
  row("dgx-fn", "bk_warm_turn_decode_tps", "v1-low-c1", [44]),
  row("gh-fn", "bk_warm_turn_decode_tps", "v1-low-c1", [374]),
  row("gh-fn", "bk_warm_turn_decode_tps", "v1-low-cmax-n", [226], { date: "2099-01-01" }),
  row("gh-fn", "bk_decode_legacy_tps", "v1-low-cmax-n", [226], { date: "2099-01-01" }),
  row("dgx-fn", "bk_warm_turn_tpot_s", "v1-low-c1", [0.02271]),
  row("gh-fn", "bk_warm_turn_tpot_s", "v1-low-c1", [0.00267]),
  row("gh-fn", "bk_warm_turn_tpot_s", "v1-low-cmax-n", [0.0044], { date: "2099-01-01" }),
  row("dgx-fn", "bk_later_turn_ttft_s", "v1-low-c1", [0.3]),
  row("dgx-fn", "bk_later_turn_warm_share", "v1-low-c1", [0.9545], { unit: "ratio" }),
  // a family with no card: same metric in two cells, the pinned one older
  row("b27-dgx", "bk_warm_turn_decode_tps", "v1-low-c1", [9.5]),
  row("b27-dgx", "bk_warm_turn_decode_tps", "v1-low-cmax-n", [3], { date: "2099-01-01" }),
];
const tData = normalizeResults(throughputCatalog, throughputRows.map((m) => JSON.stringify(m)).join("\n"));
const tCard = speedCard(tData, "flash-next")!;
const tCell = (box: string, slotId: string) => tCard.rows.find((r) => r.key === box)!.cells.find((c) => c.slot === slotId)!;

describe("throughput slots", () => {
  it("accepts a best-over-cells pin and rejects a malformed one", () => {
    expect(tData.rejected).toEqual([]);
    const bad = structuredClone(throughputCatalog) as typeof throughputCatalog;
    (bad.comparison_conditions["flash-next"].card.best_total as { best_with_cells: unknown }).best_with_cells = [];
    expect(normalizeResults(bad, "").rejected).toContainEqual({ id: "flash-next", reason: "comparison conditions: missing or invalid card.best_total.best_with_cells" });
  });

  it("reads one stream from the one-stream cell only, pooled over its passes, with no stream count to qualify it", () => {
    expect(["dgx", "gh200", "mac"].map((b) => tCell(b, "one_stream").value)).toEqual([29.5, 264, 60.2]);
    expect(tCell("dgx", "one_stream").read!.range).toEqual([29, 30]);
    expect(tCell("dgx", "one_stream").streams).toBeNull();
    expect(tCell("gh200", "one_stream").speedVsLead).toBeCloseTo(264 / 29.5);
  });

  it("takes the best stream count and says which it was", () => {
    expect([tCell("dgx", "best_total").value, tCell("dgx", "best_total").streams]).toEqual([53.1, 4]);
    expect([tCell("gh200", "best_total").value, tCell("gh200", "best_total").streams]).toEqual([475, 3]);
    expect(tCell("gh200", "best_total").speedVsLead).toBeCloseTo(475 / 53.1);
    expect(tCell("gh200", "best_total").leadStreams).toBe(4);
  });

  it("keeps one stream when one stream beats many", () => {
    expect([tCell("mac", "best_total").value, tCell("mac", "best_total").streams]).toEqual([60.2, 1]);
    expect(tCell("mac", "best_total").streamTotals.map((t) => [t.streams, t.value])).toEqual([[1, 60.2], [4, 50.7]]);
  });

  it("pools each stream count on its own, never one median across counts", () => {
    expect(tCell("dgx", "best_total").streamTotals.map((t) => [t.streams, t.value, t.n, t.sessions])).toEqual([
      [1, 29.5, 2, 2],
      [2, 43, 1, null],
      [4, 53.1, 1, 4],
    ]);
  });

  it("marks a count close to the best as a tie, and shows the cache misses of every count", () => {
    const tie = (value: number) =>
      speedCard(
        normalizeResults(
          throughputCatalog,
          [
            streams("dgx-fn", "v1-low-c1", 1, [43.6]),
            streams("dgx-fn", "v1-low-cmax-n", 3, [value]),
            ...[["v1-low-c1", 1, 0.91, 0.09], ["v1-low-cmax-n", 3, 0.27, 0.7]].flatMap(([cell, concurrency, warm, miss]) => [
              row("dgx-fn", "bk_later_turn_warm_share", cell as string, [warm as number], { unit: "ratio", conditions: { ...PIN, cell, concurrency } }),
              row("dgx-fn", "bk_later_turn_miss_share", cell as string, [miss as number], { unit: "ratio", conditions: { ...PIN, cell, concurrency } }),
            ]),
          ]
            .map((m) => JSON.stringify(m))
            .join("\n"),
        ),
        "flash-next",
      )!.rows[0].cells.find((c) => c.slot === "best_total")!;
    expect(tie(43.1).streamTotals.map((t) => [t.streams, t.tie, t.missShare])).toEqual([[1, false, 0.09], [3, true, 0.7]]);
    expect(tie(30).streamTotals.map((t) => t.tie)).toEqual([false, false]);
    expect(tie(80).streams).toBe(3);
  });

  it("reads one stream from the pin's own cell when the max-stream cell also ran at 1, so the two slots agree", () => {
    expect([tCell("h100", "best_total").value, tCell("h100", "best_total").streams]).toEqual([98.6, 1]);
    expect(tCell("h100", "best_total").value).toBe(tCell("h100", "one_stream").value);
  });
});

describe("comparison target", () => {
  const target = (metric: string, slotId = "", family = "flash-next") => {
    const t = compareTarget(tData, family, metric, slotId);
    return [t.slot, t.metric, t.pin?.conditions.cell ?? null];
  };
  const defaults = emptyResultsFilters();

  it("opens a card family on its decode slot, though the page's default metric has no slot", () => {
    expect(target(defaults.compareMetric, defaults.compareSlot)).toEqual(["decode", "bk_warm_turn_decode_tps", "v1-low-c1"]);
    const t = compareTarget(tData, "flash-next", defaults.compareMetric, "");
    const rows = hostRows(tData, "flash-next", t.metric, t.pin);
    expect(rows.find((r) => r.key === "gh200")?.value?.value).toBe(374); // not 226, the newest row of any cell
  });

  it("tells two slots on one metric apart, and opens the first from a link that names only the metric", () => {
    expect(target(THROUGHPUT, "best_total")[0]).toBe("best_total");
    expect(target(THROUGHPUT)[0]).toBe("one_stream");
    const t = compareTarget(tData, "flash-next", THROUGHPUT, "best_total");
    const rows = hostRows(tData, "flash-next", t.metric, t.pin);
    const byBox = Object.fromEntries(rows.map((r) => [r.key, [r.value?.value ?? null, r.value?.streams ?? null]]));
    expect(byBox).toEqual({ dgx: [53.1, 4], gh200: [475, 3], h100: [98.6, 1], a100: [null, null], mac: [60.2, 1] });
  });

  it("reads a linked detail metric under the slot that shows it", () => {
    expect(target("bk_warm_turn_tpot_s")).toEqual(["decode", "bk_warm_turn_tpot_s", "v1-low-c1"]);
    const t = compareTarget(tData, "flash-next", "bk_warm_turn_tpot_s", "");
    expect(hostRows(tData, "flash-next", t.metric, t.pin).find((r) => r.key === "gh200")?.value?.value).toBe(0.00267);
  });

  it("falls back to the decode slot for an unknown slot, and to the plain metric for a family with no card", () => {
    expect(target("bk_tpot_s", "gone")[0]).toBe("decode");
    expect(target("bk_tpot_s", "best_total", "27b")).toEqual([null, "bk_tpot_s", null]);
  });

  it("reads a compared family with no card from the same cell, and the dot strip with it", () => {
    const t = compareTarget(tData, "flash-next", defaults.compareMetric, "");
    expect(hostRows(tData, "27b", t.metric, t.pin).find((r) => r.key === "dgx")?.value?.value).toBe(9.5);
    const points = comparePoints(tData, { ...defaults, family: "flash-next", compareMetric: "bk_warm_turn_decode_tps" }, undefined, t.pin);
    expect(points.map((p) => [p.config.id, p.value])).toEqual([["dgx-fn", 44], ["gh-fn", 374]]);
  });
});

describe("per-token time and shares", () => {
  it("shows warm-turn TPOT in milliseconds and a cache share as a percentage", () => {
    expect(tCell("dgx", "decode").details).toEqual([{ metric: "bk_warm_turn_tpot_s", label: "TPOT", text: "22.7 ms/tok" }]);
    expect(tCell("gh200", "decode").details[0].text).toBe("2.7 ms/tok");
    expect(tCell("dgx", "warm_ttft").details).toEqual([{ metric: "bk_later_turn_warm_share", label: "cache hits", text: "95%" }]);
    expect(metricDisplay("bk_warm_turn_tpot_s", "s")).toEqual({ unit: "ms/tok", scale: 1000, precision: 1 });
    expect(metricDisplay("bk_ttft_s", "s")).toEqual({ unit: "s", scale: 1, precision: 2 });
  });

  it("writes the passes as n and their range, rounded like the number beside them", () => {
    expect(passSummary({ n: 1, range: null }, "s")).toBe("n=1");
    expect(passSummary({ n: 2, range: [122.3, 137.2] }, "tok/s")).toBe("n=2, 122–137");
    expect(passSummary({ n: 3, range: [0.1201, 0.1209] }, "s")).toBe("n=3, each 0.12");
    expect(passSummary({ n: 2, range: [0.0221, 0.0243] }, "s", "bk_warm_turn_tpot_s")).toBe("n=2, 22.1–24.3");
  });

  it("shows capped turns beside replay time only where a cell has any", () => {
    const build = (capped: number) => {
      const withCap = structuredClone(catalog) as typeof catalog;
      withCap.comparison_conditions["flash-next"].card.replay_time.details = ["bk_session_turn_wrong_rate", "bk_session_turn_capped_rate"];
      const rows = [
        row("dgx-fn", "bk_session_wall_p50_s", "v1-low-c1", [160]),
        row("dgx-fn", "bk_session_turn_wrong_rate", "v1-low-c1", [capped], { unit: "ratio" }),
        row("dgx-fn", "bk_session_turn_capped_rate", "v1-low-c1", [capped], { unit: "ratio" }),
      ];
      return speedCard(normalizeResults(withCap, rows.map((m) => JSON.stringify(m)).join("\n")), "flash-next")!.rows[0].cells.find((c) => c.slot === "replay_time")!.details.map((d) => `${d.label} ${d.text}`);
    };
    expect(build(0.0833)).toEqual(["wrong turns 8%", "capped turns 8%"]);
    expect(build(0)).toEqual(["wrong turns 0%"]);
  });

  // The GH200 27B runs with prefix caching off: no turn is warm, and a build that reports no cached tokens stores
  // both shares as 0.
  it("says why a build that never hits its cache has no decode, and never shows its unreported shares as 0%", () => {
    const build = (warm: number, miss: number) => {
      const rows = [
        row("dgx-fn", "bk_later_turn_ttft_s", "v1-low-c1", [3.2]),
        row("dgx-fn", "bk_later_turn_warm_share", "v1-low-c1", [warm], { unit: "ratio" }),
        row("dgx-fn", "bk_later_turn_miss_share", "v1-low-c1", [miss], { unit: "ratio" }),
      ];
      const built = speedCard(normalizeResults(throughputCatalog, rows.map((m) => JSON.stringify(m)).join("\n")), "flash-next")!;
      return (id: string) => built.rows[0].cells.find((c) => c.slot === id)!;
    };
    expect(build(0, 0)("decode")).toMatchObject({ value: null, blank: "no warm turns" });
    expect(build(0, 0)("one_stream").blank).toBe("no value recorded");
    expect(build(0, 0)("prefill").blank).toBeNull(); // that cell never ran
    expect(build(0, 0)("warm_ttft").details).toEqual([]);
    expect(build(0, 1)("warm_ttft").details.map((d) => d.text)).toEqual(["0%"]);
  });
});
