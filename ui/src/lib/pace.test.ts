import { describe, it, expect } from "vitest";
import {
  actionErrorText,
  advanceIso,
  canonicalDuration,
  capBar,
  confirmedRequest,
  EMBERS_MAX_MINUTES,
  elapsedSeconds,
  formatBananas,
  formatClock,
  formDisabledReason,
  grabErrorOutcome,
  grabSuccessOutcome,
  gpuLabel,
  gpuTypeRows,
  holdByline,
  holdCost,
  holdFinished,
  holdOwner,
  holdsUnavailable,
  idleText,
  maxHoldMinutes,
  MIN_REFRESH_AGE_MS,
  paceConfigured,
  paceErrorText,
  parseDuration,
  pendingSummary,
  pendingText,
  quoteFrom,
  refreshDue,
  requestedPhrase,
  rgStripCounts,
  timeLeftText,
} from "./pace";
import type { PaceGrabRequest, PaceOverview, RgNode } from "./types";
import fixture from "./__fixtures__/pace/overview.json";

// Assigned, not cast, so the fixture is type-checked against PaceOverview.
const overview: PaceOverview = fixture;

/** A PaceApiError look-alike (lib/pace duck-types it). */
function apiError(status: number, body: Record<string, unknown>) {
  const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);
  const code = text(body.error) ?? text(body.reason);
  return { message: text(body.detail) ?? code ?? "", code, status, body };
}

const quoteBody = (reason: string, projected = 345.6) => ({
  status: "refused",
  reason,
  detail: `inferno costs ${projected}🍌 for 2h`,
  job: null,
  profile: "nemotron-super-vl-h200",
  state: null,
  projected_bananas: projected,
  walltime: "1h45m",
  cap_headroom_bananas: 29512.4,
  floor_headroom_bananas: 34512.3,
  quote: { requested_walltime: "2h", walltime: "1h45m", clamped_by: "MAINT_2026_11", month_spend_bananas: 141.3 },
});

describe("formatBananas", () => {
  it("shows whole bananas with separators, one decimal below 10, and — for null", () => {
    expect(formatBananas(34863)).toBe("34,863🍌");
    expect(formatBananas(39857.9)).toBe("39,858🍌");
    expect(formatBananas(0.23)).toBe("0.2🍌");
    expect(formatBananas(0)).toBe("0🍌");
    expect(formatBananas(null)).toBe("—");
    expect(formatBananas(undefined)).toBe("—");
    expect(formatBananas(Number.NaN)).toBe("—");
  });
});

describe("parseDuration", () => {
  it("parses hours, minutes and both", () => {
    expect(parseDuration("2h")).toBe(120);
    expect(parseDuration("90m")).toBe(90);
    expect(parseDuration("1h30m")).toBe(90);
  });

  it("holds the 30 min to 8 h bounds", () => {
    expect(parseDuration("29m")).toBeNull();
    expect(parseDuration("30m")).toBe(30);
    expect(parseDuration("8h")).toBe(EMBERS_MAX_MINUTES);
    expect(parseDuration("8h1m")).toBeNull();
    expect(parseDuration("0h29m")).toBeNull();
  });

  it("takes a larger maximum when given one", () => {
    expect(parseDuration("9h", 600)).toBe(540);
  });

  it("ignores surrounding whitespace and case, and rejects malformed input", () => {
    expect(parseDuration("  2H ")).toBe(120);
    for (const text of ["", "   ", "2x", "2", "m30", "1m30h", "1.5h", "-2h"]) {
      expect(parseDuration(text)).toBeNull();
    }
  });
});

describe("maxHoldMinutes", () => {
  it("is 8 h for embers and the catalog's inferno_max_walltime for inferno", () => {
    expect(maxHoldMinutes("embers", overview)).toBe(480);
    const longer = { catalog: { ...overview.catalog, budget: { ...overview.catalog.budget, inferno_max_walltime: "12h" } } };
    expect(maxHoldMinutes("inferno", longer)).toBe(720);
    expect(maxHoldMinutes("inferno", null)).toBe(480);
  });
});

describe("canonicalDuration", () => {
  it("trims and lower-cases, so what the page sends matches pace-api's case-sensitive pattern", () => {
    const sent = canonicalDuration("  2H ");
    expect(sent).toBe("2h");
    expect(sent).toMatch(/^([0-9]+h)?([0-9]+m)?$/);
  });
});

describe("formatClock", () => {
  const now = new Date(2026, 8, 28, 12, 0, 0);

  it("reads unknown for missing or unparsable input", () => {
    for (const value of [null, undefined, "", "soon"]) expect(formatClock(value, now)).toBe("unknown");
  });

  it("shows only the time for today, and adds the date for another day", () => {
    const today = new Date(2026, 8, 28, 14, 30, 0).toISOString();
    expect(formatClock(today, now)).toBe(new Date(today).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
    const later = new Date(2026, 8, 29, 9, 5, 0).toISOString();
    expect(formatClock(later, now)).toContain(new Date(later).toLocaleDateString([], { month: "short", day: "numeric" }));
  });
});

describe("countdown helpers", () => {
  it("elapsedSeconds is whole seconds and never negative", () => {
    expect(elapsedSeconds(1_000, 31_000)).toBe(30);
    expect(elapsedSeconds(31_000, 1_000)).toBe(0);
  });

  it("advanceIso moves a time forward, passing bad input through as undefined", () => {
    expect(advanceIso("2026-09-29T12:00:00Z", 90)).toBe("2026-09-29T12:01:30.000Z");
    expect(advanceIso(undefined, 30)).toBeUndefined();
    expect(advanceIso("not a date", 30)).toBeUndefined();
  });

  it("timeLeftText counts down, floors at ending, and is null when unknown", () => {
    expect(timeLeftText(5400, 0)).toBe("1h 30m left");
    expect(timeLeftText(5400, 1800)).toBe("1h left");
    expect(timeLeftText(100, 45)).toBe("< 1 min left");
    expect(timeLeftText(100, 5000)).toBe("ending");
    expect(timeLeftText(null, 30)).toBeNull();
  });
});

describe("refreshDue", () => {
  const now = 1_000_000;
  const base = { visible: true, inFlight: false, lastFetchAt: now - MIN_REFRESH_AGE_MS, now };

  it("is due when visible, idle and old enough, and not otherwise", () => {
    expect(refreshDue(base)).toBe(true);
    expect(refreshDue({ ...base, lastFetchAt: null })).toBe(true);
    expect(refreshDue({ ...base, visible: false })).toBe(false);
    expect(refreshDue({ ...base, inFlight: true })).toBe(false);
    expect(refreshDue({ ...base, lastFetchAt: now - MIN_REFRESH_AGE_MS + 1 })).toBe(false);
  });
});

describe("holdOwner / holdByline / requestedPhrase", () => {
  it("names the Tailscale login without its provider, and shows other requesters as-is", () => {
    expect(holdOwner({ requested_by: "ts:SterlingPeet@github" })).toBe("SterlingPeet");
    expect(holdOwner({ requested_by: "ip:127.0.0.1" })).toBe("ip:127.0.0.1");
    expect(holdOwner({ requested_by: null })).toBeNull();
  });

  it("joins whichever of owner and caller are known", () => {
    expect(holdByline({ requested_by: "ts:SterlingPeet@github", caller: "page" })).toBe("SterlingPeet via page");
    const stopped = overview.holds.find((hold) => hold.state === "stopped")!;
    expect(holdByline(stopped)).toBe("ip:127.0.0.1 via live-test");
    expect(holdByline({ requested_by: null, caller: null })).toBeNull();
    expect(requestedPhrase({ requested_by: null, caller: "page" })).toBe("requested via page");
    expect(requestedPhrase({ requested_by: "ts:dpeet@github", caller: "page" })).toBe("requested by dpeet via page");
  });
});

describe("holdFinished", () => {
  it("marks stopped, launch_failed and unverified as finished, so they get no Release", () => {
    for (const state of ["stopped", "launch_failed", "unverified"]) expect(holdFinished({ state })).toBe(true);
    for (const state of ["submitted", "pending", "running", "launching", "serving", "unhealthy", "releasing"]) {
      expect(holdFinished({ state })).toBe(false);
    }
    expect(overview.holds.map(holdFinished)).toEqual([false, false, true]);
  });
});

describe("pendingText", () => {
  const now = new Date(2026, 10, 2, 12, 0, 0);

  it("puts each Slurm reason in words, and anything else verbatim", () => {
    expect(pendingText({ slurm_reason: "Priority", start: null }, now)).toBe("waiting for priority · no start estimate");
    expect(pendingText({ slurm_reason: "Resources", start: null }, now)).toBe("waiting for a free GPU · no start estimate");
    expect(pendingText({ slurm_reason: "AssocGrpBillingMinutes", start: null }, now)).toBe("out of funds · no start estimate");
    expect(pendingText({ slurm_reason: "QOSMaxJobsPerUserLimit", start: null }, now)).toBe("QOSMaxJobsPerUserLimit · no start estimate");
  });

  it("is never blank, and shows a start estimate when there is one", () => {
    expect(pendingText({ slurm_reason: null, start: null }, now)).toBe("pending · no start estimate");
    const start = new Date(2026, 10, 2, 14, 30, 0).toISOString();
    expect(pendingText({ slurm_reason: "Priority", start }, now)).toBe(`waiting for priority · start by ${formatClock(start, now)}`);
    const fromFixture = overview.holds.find((hold) => hold.state === "pending")!;
    expect(pendingText(fromFixture, now)).toBe("waiting for priority · no start estimate");
  });
});

describe("pendingSummary", () => {
  it("counts waiting and held/dependent jobs, and reads — when squeue failed", () => {
    expect(pendingSummary({ waiting: 12, other: 5 })).toBe("12 waiting (5 held/dependent)");
    expect(pendingSummary(null)).toBe("—");
    expect(pendingSummary(undefined)).toBe("—");
  });
});

describe("gpuTypeRows", () => {
  it("joins each catalog type with its status and profiles, in catalog order", () => {
    const rows = gpuTypeRows(overview);
    expect(rows.map((row) => row.gpu.type)).toEqual(overview.catalog.gpus.map((gpu) => gpu.type));
    const rtxpro = rows.find((row) => row.gpu.type === "rtxpro")!;
    expect(rtxpro.status?.pending?.embers?.waiting).toBe(51);
    expect(rtxpro.profiles.map((p) => p.id)).toEqual(["nemotron-super-vl-rtxpro"]);
    expect(rows.find((row) => row.gpu.type === "a100")!.profiles).toEqual([]);
  });

  it("leaves status null for a type the Slurm snapshot does not list", () => {
    const rows = gpuTypeRows({ catalog: overview.catalog, gpus: [] });
    expect(rows.every((row) => row.status === null)).toBe(true);
    expect(rows.find((row) => row.gpu.type === "h200")!.profiles).toHaveLength(1);
  });
});

describe("idleText", () => {
  it("counts idle GPUs and says unknown when sinfo failed", () => {
    expect(idleText(3)).toBe("3 idle");
    expect(idleText(0)).toBe("0 idle");
    expect(idleText(null)).toBe("idle unknown");
    expect(idleText(undefined)).toBe("idle unknown");
  });
});

describe("holdCost", () => {
  it("says embers is free but preemptible", () => {
    expect(holdCost({ rate_bananas_per_gpu_hour: 56 }, "embers", 120)).toBe("0🍌 · preemptible, can be cancelled within minutes");
  });

  it("estimates inferno as rate × gpus × hours, labelled an estimate", () => {
    const text = holdCost({ rate_bananas_per_gpu_hour: 56 }, "inferno", 120);
    expect(text).toContain("estimate 112🍌");
    expect(text).toContain("56🍌/GPU-h");
    expect(holdCost({ rate_bananas_per_gpu_hour: 172 }, "inferno", 90, 2)).toContain("estimate 516🍌");
    expect(holdCost({ rate_bananas_per_gpu_hour: 56 }, "inferno", null)).toContain("needs");
  });
});

describe("capBar", () => {
  const at = (spend: number) => capBar({ month_spend_bananas: spend }, 30000);

  it("crosses the 50/80/100 % thresholds", () => {
    expect(at(14_999)?.level).toBe("ok");
    expect(at(15_000)?.level).toBe("half");
    expect(at(24_000)?.level).toBe("warn");
    expect(at(30_000)?.level).toBe("over");
    expect(at(36_000)).toEqual({ fraction: 1, percent: 120, level: "over" });
  });

  it("is null when the spend or the cap is unknown", () => {
    expect(capBar(overview.budget, overview.catalog.budget.cap_bananas)).toBeNull();
    expect(capBar({ month_spend_bananas: 10 }, null)).toBeNull();
    expect(capBar(null, 30000)).toBeNull();
  });
});

describe("rgStripCounts", () => {
  it("counts RG nodes by availability, folding unknown into unavailable", () => {
    const node = (availability: RgNode["availability"]) => ({ availability }) as RgNode;
    const nodes = ["free", "busy", "busy", "ours", "unavailable", "unknown"].map((a) => node(a as RgNode["availability"]));
    expect(rgStripCounts({ nodes })).toEqual({ free: 1, busy: 2, ours: 1, unavailable: 2 });
  });
});

describe("holdsUnavailable", () => {
  it("keys on holds: only, not slurm:, because holds come from the registry", () => {
    expect(holdsUnavailable(["holds: status poll failed"])).toBe(true);
    expect(holdsUnavailable(overview.errors)).toBe(false);
    expect(holdsUnavailable(null)).toBe(false);
  });
});

describe("formDisabledReason", () => {
  it("disables the form only when can_hold is false; a missing can_hold counts as true", () => {
    expect(formDisabledReason({ can_hold: false, viewer: "ts:someone@github" })).toMatch(/^holds are limited to /);
    expect(formDisabledReason({ can_hold: true, viewer: null })).toBeNull();
    expect(formDisabledReason({ viewer: null })).toBeNull();
    expect(formDisabledReason(overview)).toBeNull();
  });
});

describe("paceConfigured", () => {
  it("hides the nav item only on 404", () => {
    expect(paceConfigured(404)).toBe(false);
    for (const status of [200, 502, 503]) expect(paceConfigured(status)).toBe(true);
  });
});

describe("the grab quote flow", () => {
  const req: PaceGrabRequest = { profile: "nemotron-super-vl-h200", qos: "inferno", duration: "2h", caller: "page" };

  it("opens the confirm dialog on cost_confirm_required, and the resend carries the shown quote's number", () => {
    const outcome = grabErrorOutcome(apiError(409, quoteBody("cost_confirm_required")));
    expect(outcome.kind).toBe("confirm");
    if (outcome.kind !== "confirm") return;
    expect(outcome.changed).toBe(false);
    expect(outcome.quote.walltime).toBe("1h45m");
    expect(outcome.quote.quote?.clamped_by).toBe("MAINT_2026_11");
    expect(confirmedRequest(req, outcome.quote)).toEqual({ ...req, confirm_bananas: 345.6 });
    expect(req).not.toHaveProperty("confirm_bananas");
  });

  it("reopens the dialog with the new quote on quote_changed", () => {
    const outcome = grabErrorOutcome(apiError(409, quoteBody("quote_changed", 351.2)));
    expect(outcome).toMatchObject({ kind: "confirm", changed: true, quote: { projected_bananas: 351.2 } });
  });

  it("never opens the dialog without a quote to show", () => {
    const body = { status: "refused", reason: "cost_confirm_required", detail: "no quote" };
    expect(grabErrorOutcome(apiError(409, body)).kind).toBe("refused");
  });

  it("shows a refused:* message with its quote when it costed, and without one for BUDGET_UNAVAILABLE", () => {
    const overCap = grabErrorOutcome(apiError(409, { ...quoteBody("refused:OVER_CAP"), detail: "over the 30000🍌 cap" }));
    expect(overCap).toMatchObject({ kind: "refused", text: "over the 30000🍌 cap", quote: { projected_bananas: 345.6 } });
    const unavailable = grabErrorOutcome(apiError(409, { status: "refused", reason: "refused:BUDGET_UNAVAILABLE", detail: "sshare failed" }));
    expect(unavailable).toEqual({ kind: "refused", text: "sshare failed", quote: null });
  });

  it("reads a 202 unverified as may-have-gone-through, not placed", () => {
    const outcome = grabSuccessOutcome({ status: "unverified", job: "15001520", profile: "p", state: "unverified", reason: "qos", detail: null });
    expect(outcome.kind).toBe("unverified");
    expect(outcome).toMatchObject({ text: expect.stringContaining("may have gone through — check Your holds") });
    expect(outcome).not.toMatchObject({ text: expect.stringContaining("placed") });
  });

  it("reads a 202 placed as placed, keeping an inferno quote", () => {
    const outcome = grabSuccessOutcome({ status: "placed", job: "15001521", profile: "p", state: "submitted", reason: null, detail: null, projected_bananas: 345.6 });
    expect(outcome).toMatchObject({ kind: "placed", quote: { projected_bananas: 345.6 } });
  });

  it("quoteFrom finds no quote in an embers or quote-less body", () => {
    expect(quoteFrom({ status: "placed", job: "1" })).toBeNull();
    expect(quoteFrom(null)).toBeNull();
  });
});

describe("error titles and hints", () => {
  it("names an unreachable pace-api (the proxy's 502) and warns the action may have gone through", () => {
    const cause = apiError(502, { error: "pace_api_unreachable", detail: "dial tcp 127.0.0.1:8121: connection refused" });
    expect(paceErrorText(cause)).toEqual({ title: "PACE API unreachable", hint: "Check the pace-api tmux session, run as speet3 on the DGX." });
    expect(actionErrorText(cause, "Release failed")).toContain("may still have gone through");
    expect(grabErrorOutcome(cause)).toMatchObject({ kind: "error", title: "PACE API unreachable" });
  });

  it("names pace-api's own endpoint_error 502 as a Phoenix/Slurm failure where the hold may exist", () => {
    const cause = apiError(502, { status: "refused", reason: "endpoint_error", detail: "ssh exit 255" });
    expect(paceErrorText(cause).title).toBe("Phoenix/Slurm call failed; the hold may exist");
    expect(grabErrorOutcome(cause)).toMatchObject({ kind: "error", text: expect.stringContaining("may still have gone through") });
  });

  it("explains a missing LLAMA_SWAP_PACE_API_URL", () => {
    const cause = apiError(404, { error: "pace_api_not_configured", detail: "LLAMA_SWAP_PACE_API_URL is not set" });
    expect(paceErrorText(cause)).toMatchObject({ title: "PACE API not configured", hint: expect.stringContaining("LLAMA_SWAP_PACE_API_URL") });
  });

  it("shows a 403's detail for not_allowed and forbidden", () => {
    const notAllowed = apiError(403, { status: "refused", error: "not_allowed", reason: "not_allowed", detail: "ts:x@github is not in [accounts]" });
    expect(paceErrorText(notAllowed)).toEqual({ title: "Not allowed", hint: "ts:x@github is not in [accounts]" });
    expect(grabErrorOutcome(notAllowed)).toMatchObject({ kind: "error", title: "Not allowed", text: "ts:x@github is not in [accounts]" });
    const forbidden = apiError(403, { error: "forbidden", detail: "Origin https://evil is not allowed" });
    expect(paceErrorText(forbidden)).toEqual({ title: "Forbidden", hint: "Origin https://evil is not allowed" });
    expect(actionErrorText(forbidden, "Release failed")).toBe("Origin https://evil is not allowed");
  });

  it("treats a network error as may-have-gone-through", () => {
    expect(actionErrorText(new TypeError("Failed to fetch"), "Grab failed")).toContain("may still have gone through");
  });
});

describe("gpuLabel", () => {
  it("names the card a hold runs on", () => {
    expect(gpuLabel("h100")).toBe("H100");
    expect(gpuLabel("h200")).toBe("H200");
    expect(gpuLabel("rtxpro")).toBe("RTX Pro 6000");
    expect(gpuLabel("rtx6000")).toBe("RTX 6000");
    expect(gpuLabel("l40s")).toBe("L40S");
  });
});
