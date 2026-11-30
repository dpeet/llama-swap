// Pure helpers for the PACE GPUs page (routes/PaceGpus.svelte).
// This file mirrors rg.ts (patch #11); port fixes both ways. The shared
// helpers are copied rather than imported, so a routine RG change cannot
// silently change /pace; pace.test.ts pins their behaviour.

import type { PaceBudget, PaceGpuStatus, PaceGpuType, PaceGrabRequest, PaceGrabResponse, PaceHold, PaceOverview, PacePendingQos, PaceProfile, PaceQos, PaceQuote, PaceQuoteDetail, RgAvailability, RgOverview } from "./types";

/** The shortest hold pace-hold.sh accepts: HOLD_FLOOR_MIN in pace_launcher.py (pace-hold.sh FLOOR_MIN). */
export const MIN_HOLD_MINUTES = 30;

/** The longest embers hold: EMBERS_MAX_MIN in pace_api.py (the embers QoS MaxWall, 8 h). */
export const EMBERS_MAX_MINUTES = 480;

/**
 * The duration text as the page sends it: trimmed and lower-cased, because
 * pace-api's pattern is case-sensitive and parseDuration accepts "2H".
 */
export function canonicalDuration(text: string): string {
  return text.trim().toLowerCase();
}

/** "2h", "90m" or "1h30m" in minutes with no bounds; null for anything else. */
export function durationMinutes(text: string): number | null {
  const match = /^(?:(\d+)h)?(?:(\d+)m)?$/.exec(canonicalDuration(text));
  if (!match || (match[1] === undefined && match[2] === undefined)) return null;
  return Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0);
}

/**
 * Parse a hold duration such as "2h", "90m" or "1h30m" into minutes. Null for
 * anything else, for less than MIN_HOLD_MINUTES, and for more than
 * `maxMinutes` (the embers 8 h by default; inferno passes the catalog's
 * inferno_max_walltime). The pattern and bounds match pace-api's parse_grab,
 * so the page never sends what it would reject.
 */
export function parseDuration(text: string, maxMinutes: number = EMBERS_MAX_MINUTES): number | null {
  const minutes = durationMinutes(text);
  if (minutes === null || minutes < MIN_HOLD_MINUTES || minutes > maxMinutes) return null;
  return minutes;
}

/** The longest hold for a QoS: the catalog's inferno_max_walltime for inferno, else EMBERS_MAX_MINUTES. */
export function maxHoldMinutes(qos: PaceQos, overview: Pick<PaceOverview, "catalog"> | null): number {
  if (qos !== "inferno") return EMBERS_MAX_MINUTES;
  const text = overview?.catalog.budget.inferno_max_walltime;
  return (text ? durationMinutes(text) : null) ?? EMBERS_MAX_MINUTES;
}

/**
 * Bananas as the page shows them: whole bananas with thousands separators and
 * the symbol after the number ("34,863🍌"), one decimal below 10 ("0.2🍌"), and
 * "—" for null, because a failed sshare is null, never 0.
 */
export function formatBananas(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  const digits = Math.abs(n) < 10 ? 1 : 0;
  return `${new Intl.NumberFormat("en-US", { maximumFractionDigits: digits }).format(n)}🍌`;
}

/**
 * Format an ISO timestamp as a local clock time, with the date when it is not
 * today ("14:30" or "Sep 29 14:30"). Null or unparsable input reads "unknown".
 */
export function formatClock(iso: string | null | undefined, now: Date = new Date()): string {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return "unknown";
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return time;
  return `${date.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`;
}

/**
 * Whole seconds since the overview was fetched, never negative. The page ticks
 * a "now" and advances every time-left by this, so labels count down between
 * fetches without a request.
 */
export function elapsedSeconds(fetchedAtMs: number, nowMs: number): number {
  return Math.max(0, Math.floor((nowMs - fetchedAtMs) / 1000));
}

/** An ISO time moved forward by `seconds`; undefined when missing or unparsable. */
export function advanceIso(iso: string | null | undefined, seconds: number): string | undefined {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(ms) ? undefined : new Date(ms + seconds * 1000).toISOString();
}

/** Format a remaining time as "1h 30m", "45m" or "<1m". */
export function formatTimeLeft(seconds: number): string {
  if (!(seconds >= 60)) return seconds > 0 ? "<1m" : "0m";
  const totalMinutes = Math.floor(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

/**
 * "1h 30m left", "< 1 min left" or "ending" for a hold's `time_left_s` as of
 * the fetch, advanced by the seconds elapsed since. Never negative. Null when
 * the time left is unknown.
 */
export function timeLeftText(timeLeftAtFetchS: number | null, elapsedS: number): string | null {
  if (timeLeftAtFetchS === null) return null;
  const left = timeLeftAtFetchS - elapsedS;
  if (!(left > 0)) return "ending";
  if (left < 60) return "< 1 min left";
  return `${formatTimeLeft(left)} left`;
}

/**
 * Background refresh runs every 2 min, and a page that turns visible refetches
 * at once when the last fetch is at least this old. One threshold for both
 * because a manual refresh just before a tick makes that tick redundant.
 */
export const REFRESH_INTERVAL_MS = 120_000;
export const MIN_REFRESH_AGE_MS = 60_000;

/**
 * Whether a background refetch should start now: the page is visible, no fetch
 * is in flight (fetches never overlap) and the last one is old enough.
 * `lastFetchAt` is null before the first fetch.
 */
export function refreshDue(
  state: { visible: boolean; inFlight: boolean; lastFetchAt: number | null; now: number },
  minAgeMs: number = MIN_REFRESH_AGE_MS,
): boolean {
  if (!state.visible || state.inFlight) return false;
  return state.lastFetchAt === null || state.now - state.lastFetchAt >= minAgeMs;
}

/**
 * Who asked for a hold: the Tailscale login from `requested_by` without its
 * `@provider` (`ts:SterlingPeet@github` → `SterlingPeet`), and any other
 * value as-is (`ip:127.0.0.1` for a loopback script or the router), because
 * unlike the RG page every PACE hold may cost credit, so an unnamed requester
 * is worth showing. Null when not recorded.
 */
export function holdOwner(hold: Pick<PaceHold, "requested_by">): string | null {
  const value = hold.requested_by;
  if (!value) return null;
  if (!value.startsWith("ts:")) return value;
  const login = value.slice("ts:".length);
  const at = login.lastIndexOf("@");
  return (at > 0 ? login.slice(0, at) : login) || null;
}

/** "SterlingPeet via page", or whichever half is known ("ip:127.0.0.1", "via live-test"); null when neither is. */
export function holdByline(hold: Pick<PaceHold, "requested_by" | "caller">): string | null {
  const owner = holdOwner(hold);
  const via = hold.caller ? `via ${hold.caller}` : null;
  return [owner, via].filter((part): part is string => !!part).join(" ") || null;
}

/** "requested by SterlingPeet via page" or "requested via page", for a sentence; null when nothing is known. */
export function requestedPhrase(hold: Pick<PaceHold, "requested_by" | "caller">): string | null {
  const byline = holdByline(hold);
  if (!byline) return null;
  return holdOwner(hold) ? `requested by ${byline}` : `requested ${byline}`;
}

/** Hold states after which the Slurm job is gone (or never verified); the overview keeps them for 24 h. */
const FINISHED_STATES = new Set(["stopped", "launch_failed", "unverified"]);

/** Whether a hold is finished, so it gets no Release button. */
export function holdFinished(hold: Pick<PaceHold, "state">): boolean {
  return FINISHED_STATES.has(hold.state);
}

const SLURM_REASONS: Record<string, string> = {
  Priority: "waiting for priority",
  Resources: "waiting for a free GPU",
  AssocGrpBillingMinutes: "out of funds",
};

/**
 * A pending hold's line: Slurm's reason in words (anything unknown verbatim)
 * and its start estimate, or "no start estimate" when `start` is null; never
 * blank.
 */
export function pendingText(hold: Pick<PaceHold, "slurm_reason" | "start">, now: Date = new Date()): string {
  const reason = hold.slurm_reason ? (SLURM_REASONS[hold.slurm_reason] ?? hold.slurm_reason) : "pending";
  const start = hold.start ? `start by ${formatClock(hold.start, now)}` : "no start estimate";
  return `${reason} · ${start}`;
}

/**
 * The cost line under the grab form. embers is free but preemptible. inferno
 * is a display-only `rate × gpus × hours` labelled an estimate, because the
 * binding number is always the server's quote.
 */
export function holdCost(gpu: Pick<PaceGpuType, "rate_bananas_per_gpu_hour"> | null | undefined, qos: PaceQos, minutes: number | null, gpus = 1): string {
  if (qos === "embers") return "0🍌 · preemptible, can be cancelled within minutes";
  if (!gpu || minutes === null) return "inferno · estimate needs a GPU type and a valid walltime";
  const estimate = gpu.rate_bananas_per_gpu_hour * gpus * (minutes / 60);
  return `inferno · estimate ${formatBananas(estimate)} (${formatBananas(gpu.rate_bananas_per_gpu_hour)}/GPU-h); you confirm the exact quote before it is placed`;
}

/** "12 waiting (5 held/dependent)" for one QoS's queue; "—" when squeue failed. */
export function pendingSummary(pending: Pick<PacePendingQos, "waiting" | "other"> | null | undefined): string {
  if (!pending) return "—";
  return `${pending.waiting} waiting (${pending.other} held/dependent)`;
}

export interface GpuTypeRow {
  gpu: PaceGpuType;
  /** The Slurm status for this type; null when the overview has no entry for it. */
  status: PaceGpuStatus | null;
  /** The catalog profiles that run on this type; empty means no hold can be placed on it from the page. */
  profiles: PaceProfile[];
}

/**
 * One row per catalog GPU type, in catalog order, joined with its Slurm status
 * and its profiles. The table and the narrow-screen cards both render from
 * this, so the two views can never disagree. Catalog order, not idle-first,
 * because a refresh every 2 min would otherwise reshuffle the cards under the
 * reader's thumb.
 */
export function gpuTypeRows(overview: Pick<PaceOverview, "catalog" | "gpus">): GpuTypeRow[] {
  return overview.catalog.gpus.map((gpu) => ({
    gpu,
    status: overview.gpus.find((g) => g.type === gpu.type) ?? null,
    profiles: overview.catalog.profiles.filter((p) => p.gpu === gpu.type),
  }));
}

const GPU_LABELS: Record<string, string> = { rtxpro: "RTX Pro 6000", rtx6000: "RTX 6000" };

/** A hold's GPU for people: "H100" for h100, "RTX Pro 6000" for rtxpro, else the catalog code upper-cased. */
export function gpuLabel(gpu: string): string {
  return GPU_LABELS[gpu] ?? gpu.toUpperCase();
}

/** The idle badge on a GPU-type card: "3 idle", "0 idle", or "idle unknown" when sinfo failed (null) or the type has no status. */
export function idleText(idle: number | null | undefined): string {
  return idle === null || idle === undefined ? "idle unknown" : `${idle} idle`;
}

export type CapLevel = "ok" | "half" | "warn" | "over";

/**
 * Month-to-date spend against the cap, with the 50/80/100 % thresholds the
 * Slack warnings use. `fraction` is clamped to 0..1 for the bar's width and
 * `percent` is not. Null when the spend (a missing ledger) or the cap is
 * unknown.
 */
export function capBar(
  budget: Pick<PaceBudget, "month_spend_bananas"> | null | undefined,
  cap: number | null | undefined,
): { fraction: number; percent: number; level: CapLevel } | null {
  const spend = budget?.month_spend_bananas;
  if (spend === null || spend === undefined || !cap || !(cap > 0)) return null;
  const percent = (spend / cap) * 100;
  const level: CapLevel = percent >= 100 ? "over" : percent >= 80 ? "warn" : percent >= 50 ? "half" : "ok";
  return { fraction: Math.min(1, Math.max(0, spend / cap)), percent, level };
}

export interface RgStripCounts {
  free: number;
  busy: number;
  ours: number;
  /** unavailable and unknown together. */
  unavailable: number;
}

/** Counts of RG nodes by availability, for the strip at the top of the PACE page. */
export function rgStripCounts(overview: Pick<RgOverview, "nodes">): RgStripCounts {
  const counts: RgStripCounts = { free: 0, busy: 0, ours: 0, unavailable: 0 };
  for (const node of overview.nodes) {
    const availability: RgAvailability = node.availability;
    if (availability === "free" || availability === "busy" || availability === "ours") counts[availability]++;
    else counts.unavailable++;
  }
  return counts;
}

/**
 * True when the launcher's status poll is failing, so the hold list is the
 * stale registry. Keyed on "holds:" only: holds come from the registry even
 * when the slurm: snapshot fails (pace-api's as-built overview).
 */
export function holdsUnavailable(errors: string[] | null | undefined): boolean {
  return (errors ?? []).some((error) => error.startsWith("holds:"));
}

/**
 * Why the grab form and Release buttons are disabled, or null when they are
 * not: pace-api says can_hold false when the viewer is not in its [accounts]
 * allowlist. A missing can_hold counts as true (an older pace-api).
 */
export function formDisabledReason(overview: Pick<PaceOverview, "can_hold" | "viewer"> | null | undefined): string | null {
  if (!overview || overview.can_hold !== false) return null;
  return `holds are limited to the people in pace-api's [accounts] list${overview.viewer ? `; you are ${overview.viewer}` : ""}`;
}

/**
 * Whether llama-swap fronts a pace-api, from the /api/pace/health status:
 * false only on 404 (pace_api_not_configured, or a llama-swap without the
 * route), because a 502 or 503 means configured but down, which the page
 * explains itself.
 */
export function paceConfigured(status: number): boolean {
  return status !== 404;
}

// ---- Grab and release outcomes ------------------------------------------
// Duck-typed on {code, status, body, message} so lib/ does not import stores/
// (PaceApiError lives there).

interface ErrorLike {
  message: string;
  code: string | null;
  status: number | null;
  body: Record<string, unknown> | null;
}

function errorLike(cause: unknown): ErrorLike | null {
  if (typeof cause !== "object" || cause === null) return null;
  const c = cause as { message?: unknown; code?: unknown; status?: unknown; body?: unknown };
  return {
    message: typeof c.message === "string" ? c.message : "",
    code: typeof c.code === "string" ? c.code : null,
    status: typeof c.status === "number" ? c.status : null,
    body: typeof c.body === "object" && c.body !== null ? (c.body as Record<string, unknown>) : null,
  };
}

/** The quote fields of a grab body, or null when it carries none (refused:BUDGET_UNAVAILABLE, an embers grab). */
export function quoteFrom(body: Record<string, unknown> | Partial<PaceQuote> | null | undefined): PaceQuote | null {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.projected_bananas !== "number" || !Number.isFinite(b.projected_bananas)) return null;
  const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
  return {
    projected_bananas: b.projected_bananas,
    walltime: typeof b.walltime === "string" ? b.walltime : null,
    cap_headroom_bananas: num(b.cap_headroom_bananas),
    floor_headroom_bananas: num(b.floor_headroom_bananas),
    quote: typeof b.quote === "object" && b.quote !== null ? (b.quote as PaceQuoteDetail) : null,
  };
}

/**
 * The resend after the confirm dialog: the same request plus the shown quote's
 * projected_bananas. The only place confirm_bananas is set, so no inferno POST
 * carries a number the person did not see.
 */
export function confirmedRequest(req: PaceGrabRequest, shown: PaceQuote): PaceGrabRequest {
  return { ...req, confirm_bananas: shown.projected_bananas };
}

export interface PaceErrorText {
  title: string;
  hint: string;
}

/**
 * Title and hint for a failed load or action, keyed on the error code.
 * pace_api_unreachable is llama-swap's proxy failing to reach pace-api;
 * endpoint_error is pace-api's own 502 when its Phoenix/Slurm call failed.
 */
export function paceErrorText(cause: unknown, fallbackTitle = "Could not load PACE GPUs"): PaceErrorText {
  const e = errorLike(cause);
  switch (e?.code) {
    case "pace_api_not_configured":
      return { title: "PACE API not configured", hint: "llama-swap has no LLAMA_SWAP_PACE_API_URL, so it has nowhere to send /api/pace requests." };
    case "pace_api_unreachable":
      return { title: "PACE API unreachable", hint: "Check the pace-api tmux session, run as speet3 on the DGX." };
    case "endpoint_error":
      return { title: "Phoenix/Slurm call failed; the hold may exist", hint: "Check Your holds (refreshed) before trying again." };
    case "not_allowed":
      return { title: "Not allowed", hint: e.message };
    case "forbidden":
      return { title: "Forbidden", hint: e.message };
    default:
      return { title: fallbackTitle, hint: "" };
  }
}

/** A grab, release or transport failure that may still have completed server-side. */
function mayHaveGoneThrough(cause: unknown): boolean {
  const code = errorLike(cause)?.code;
  return code === "pace_api_unreachable" || code === "endpoint_error" || cause instanceof TypeError;
}

/** Text for a failed release (or a grab error that is not a refusal), with the check-first warning when it may have completed. */
export function actionErrorText(cause: unknown, fallback: string): string {
  const e = errorLike(cause);
  const text = e && e.message !== "" ? e.message : fallback;
  return mayHaveGoneThrough(cause) ? `${text} — the action may still have gone through; check Your holds before trying again.` : text;
}

export type GrabOutcome =
  | { kind: "placed"; text: string; quote: PaceQuote | null }
  | { kind: "unverified"; text: string }
  | { kind: "confirm"; quote: PaceQuote; changed: boolean }
  | { kind: "refused"; text: string; quote: PaceQuote | null }
  | { kind: "error"; title: string; text: string };

/** What a 2xx grab means: placed, or unverified (a job exists but submit failed after it). */
export function grabSuccessOutcome(result: PaceGrabResponse): GrabOutcome {
  if (result.status === "unverified") {
    const which = result.job ? `Hold ${result.job}` : "The hold";
    return { kind: "unverified", text: `${which} may have gone through — check Your holds before trying again.` };
  }
  return { kind: "placed", text: `Hold ${result.job} placed${result.profile ? ` for ${result.profile}` : ""}. It starts when Slurm schedules it.`, quote: quoteFrom(result) };
}

/**
 * What a failed grab means. cost_confirm_required and quote_changed open the
 * confirm dialog with the (new) quote; refused:* and other 4xx refusals show
 * their message plus the quote when present; anything else is an error, with
 * the check-first warning when the hold may exist.
 */
export function grabErrorOutcome(cause: unknown): GrabOutcome {
  const e = errorLike(cause);
  const quote = quoteFrom(e?.body);
  if ((e?.code === "cost_confirm_required" || e?.code === "quote_changed") && quote) {
    return { kind: "confirm", quote, changed: e.code === "quote_changed" };
  }
  if (e && (e.code?.startsWith("refused:") || e.status === 400 || e.status === 409)) {
    return { kind: "refused", text: e.message || e.code || "Grab refused", quote };
  }
  return { kind: "error", title: paceErrorText(cause, "Grab failed").title, text: actionErrorText(cause, "Grab failed") };
}
