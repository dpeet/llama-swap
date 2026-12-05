// Pure helpers for the RG GPUs page (routes/RgGpus.svelte).

import type { RgAvailability, RgFamilyChoice, RgHold, RgNode, RgProfile, RgServeRequest } from "./types";

/** The shortest hold rg-hold accepts; boot alone takes ~6 min. */
export const MIN_HOLD_MINUTES = 30;

/**
 * The duration text as the page sends it: trimmed and lower-cased, because
 * rg-api's pattern is case-sensitive and parseDuration accepts "2H".
 */
export function canonicalDuration(text: string): string {
  return text.trim().toLowerCase();
}

/**
 * Parse a hold duration such as "2h", "90m" or "1h30m" into minutes.
 * Returns null for anything else, and for less than MIN_HOLD_MINUTES.
 * The pattern matches rg-api's own check, so the page never sends what it
 * would reject.
 */
export function parseDuration(text: string): number | null {
  const match = /^(?:(\d+)h)?(?:(\d+)m)?$/.exec(canonicalDuration(text));
  if (!match || (match[1] === undefined && match[2] === undefined)) return null;
  const minutes = Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0);
  return minutes >= MIN_HOLD_MINUTES ? minutes : null;
}

/**
 * How many cars to show for a decode speed against the DGX reference:
 * clamp(round(tokS / refTokS), 1, 8). `ratio` is the unrounded multiple,
 * for the "≈N× DGX" label. A missing reference counts as 1 car, 0×.
 */
export function speedCars(tokS: number, refTokS: number): { count: number; ratio: number } {
  if (!(tokS > 0) || !(refTokS > 0)) return { count: 1, ratio: 0 };
  const ratio = tokS / refTokS;
  return { count: Math.min(8, Math.max(1, Math.round(ratio))), ratio };
}

/**
 * True when rg-api could not read the hold list. Its `holds` is then empty
 * although holds may exist, and fetch_holds always prefixes its error "holds:".
 */
export function holdsUnavailable(errors: string[]): boolean {
  return errors.some((error) => error.startsWith("holds:"));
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

/** What `busyForLabel` says for an incomplete estimate whose known part is under 30 min. */
export const END_UNKNOWN = "end unknown";

/**
 * "~3 h" / "~2.5 h" for how long a busy node stays busy, measured from the
 * overview's own snapshot time (`generated_at`) rather than the client clock,
 * so it matches the data. Rounds half-up to 0.5 h; under 0.5 h reads
 * "< 30 min". Null when either time is missing or unparsable.
 * If `incomplete` (some job's end is unknown, so `endIso` is only a lower
 * bound), prefixes with "≥" instead of "~", and under 30 min reads
 * "end unknown" because "≥ 0 min" says nothing.
 */
export function busyForLabel(endIso: string | null | undefined, nowIso: string | null | undefined, incomplete: boolean = false): string | null {
  const end = endIso ? Date.parse(endIso) : NaN;
  const now = nowIso ? Date.parse(nowIso) : NaN;
  if (Number.isNaN(end) || Number.isNaN(now)) return null;
  const hours = (end - now) / 3_600_000;
  if (hours < 0.5) return incomplete ? END_UNKNOWN : "< 30 min";
  return `${incomplete ? "≥" : "~"}${Math.floor(hours * 2 + 0.5) / 2} h`;
}

/** The busy badge text: "Busy ~3 h", "Busy ≥3 h", "Busy, end unknown", or plain "Busy" without a usable time. */
export function busyBadgeLabel(endIso: string | null | undefined, nowIso: string | null | undefined, incomplete: boolean = false): string {
  const label = busyForLabel(endIso, nowIso, incomplete);
  if (!label) return "Busy";
  return label === END_UNKNOWN ? `Busy, ${END_UNKNOWN}` : `Busy ${label}`;
}

/**
 * The badge text for a node Slurm reports idle that rg-api still calls busy because other users' pending jobs
 * could land on it first (its `may_land` list): "Idle · 3 may land". Null without such jobs, so the busy label stands.
 */
export function mayLandBadgeLabel(mayLand: readonly string[] | null | undefined): string | null {
  return mayLand?.length ? `Idle · ${mayLand.length} may land` : null;
}

export type BusyTone = "red" | "orange" | "yellow";

/**
 * How urgent a busy node's remaining time is, for the badge color: red at
 * 4 h or more (a long wait), orange from 1 h up to 4 h, yellow under 1 h
 * (including an end already past). Same hours math as `busyForLabel`; null when
 * either time is missing or unparsable, which keeps the neutral badge.
 */
export function busyTone(endIso: string | null | undefined, nowIso: string | null | undefined): BusyTone | null {
  const end = endIso ? Date.parse(endIso) : NaN;
  const now = nowIso ? Date.parse(nowIso) : NaN;
  if (Number.isNaN(end) || Number.isNaN(now)) return null;
  const hours = (end - now) / 3_600_000;
  if (hours >= 4) return "red";
  if (hours >= 1) return "orange";
  return "yellow";
}

export interface RgFamilyOption {
  value: RgFamilyChoice;
  label: string;
  /** True for the family of the node's default profile. */
  isDefault: boolean;
}

const familyLabels: Record<RgFamilyChoice, string> = {
  "flash-next": "Flash-Next",
  "27b": "Qwen 27B",
  nemotron: "Nemotron 3.5 Super VL",
  "k2-horizon": "K2 Horizon MoVA",
  "gemma-4": "Gemma 4 31B",
  "hold-only": "Hold only",
};

export function familyLabel(family: RgFamilyChoice): string {
  return familyLabels[family];
}

/**
 * The families a node can serve, the default profile's family first, then
 * "hold-only". A node with no profiles defaults to hold-only. Takes any object
 * with `profiles`, so the page can pass every node's profiles merged for
 * "best available".
 */
export function familyOptions(node: Pick<RgNode, "profiles">): RgFamilyOption[] {
  const defaultFamily = node.profiles.find((profile) => profile.default)?.family ?? null;
  const families = [...new Set(node.profiles.map((profile) => profile.family))];
  if (defaultFamily) families.sort((a, b) => Number(b === defaultFamily) - Number(a === defaultFamily));
  const options: RgFamilyOption[] = families.map((family) => ({
    value: family,
    label: familyLabels[family],
    isDefault: family === defaultFamily,
  }));
  options.push({ value: "hold-only", label: familyLabels["hold-only"], isDefault: defaultFamily === null });
  return options;
}

export interface RgProfileOption {
  value: string;
  label: string;
  /** True for the node's default profile. */
  isDefault: boolean;
}

/**
 * The profiles a node can serve, default first. Profile-level (unlike
 * `familyOptions`) and without "hold-only", because `/api/rg/serve` attaches a
 * specific profile to an existing hold.
 */
export function profileOptions(node: Pick<RgNode, "profiles"> | null | undefined): RgProfileOption[] {
  if (!node || node.profiles.length === 0) return [];
  const sorted = [...node.profiles].sort((a, b) => Number(b.default) - Number(a.default));
  return sorted.map((profile) => ({
    value: profile.id,
    label: profile.label || profile.id,
    isDefault: profile.default,
  }));
}

/**
 * Profiles offerable for a hold: the hold's node's profiles, or for a pending
 * `next-gh200` hold the profiles offered on both GH200s (matching rg-api's
 * `/api/rg/serve` rule), default first.
 */
export function holdProfileOptions(
  hold: Pick<RgHold, "node">,
  nodes: Pick<RgNode, "name" | "gpu" | "profiles">[],
): RgProfileOption[] {
  const matched = nodes.find((node) => node.name === hold.node);
  if (matched) return profileOptions(matched);
  if (hold.node === "next-gh200") {
    const first = nodes.find((node) => node.name === "rg-uwing-1" && node.gpu === "GH200");
    const second = nodes.find((node) => node.name === "rg-uwing-2" && node.gpu === "GH200");
    if (!first || !second) return [];
    const secondIds = new Set(second.profiles.map((profile) => profile.id));
    return profileOptions({ profiles: first.profiles.filter((profile) => secondIds.has(profile.id)) });
  }
  return [];
}

/**
 * Whether a hold has a running hand session that `/api/rg/serve` can adopt
 * rather than launching a new model.
 */
export function isAdoptableHold(hold: Pick<RgHold, "session_port" | "serveable">): boolean {
  return hold.serveable && hold.session_port !== null;
}

/**
 * The row's serving summary under a hold. An adoptable hand session shows its
 * profile and port so it stands out from an idle "Hold only" row.
 */
export function holdServingLine(
  hold: Pick<RgHold, "serving" | "serveable" | "session_port" | "session_profile">,
): string {
  if (isAdoptableHold(hold)) {
    const profile = hold.session_profile?.trim();
    return `Running ${profile || "session"} on :${hold.session_port}, not routed`;
  }
  if (!hold.serving) return "Hold only";
  return `Serving ${hold.serving.profile} · ${hold.serving.state}`;
}

/**
 * Build the `/api/rg/serve` payload for the Serve dialog, or null when the
 * dialog cannot safely submit. On adoption (`session_port !== null`), the
 * session's own `session_profile` is always sent regardless of `availableProfiles`
 * so a mismatch is refused as `profile_mismatch` and a vanished session cannot
 * launch a different model; a running session without a readable profile cannot
 * be adopted. On launch (`session_port === null`), `availableProfiles` must be
 * non-empty and `selectedProfile` must match one of them so the dialog never
 * posts without a profile when the hold's node has no known profiles.
 */
export function serveRequest(
  hold: Pick<RgHold, "job" | "session_port" | "session_profile">,
  selectedProfile: string,
  availableProfiles: readonly RgProfileOption[],
): RgServeRequest | null {
  if (hold.session_port !== null) {
    const profile = hold.session_profile?.trim();
    return profile ? { job: hold.job, profile } : null;
  }
  if (availableProfiles.length === 0) return null;
  const profile = selectedProfile.trim();
  if (!profile || !availableProfiles.some((option) => option.value === profile)) return null;
  return { job: hold.job, profile };
}

export interface RgServeDialogState {
  payload: RgServeRequest | null;
  /** Shown on launch when the hold's node offers no profiles; null on adoption or when profiles exist. */
  noProfilesMessage: string | null;
}

/**
 * Combine the Serve/Adopt dialog's submission payload with any launch-disabled
 * explanation. Adoption is unaffected by the node's offered profile list.
 */
export function serveDialogState(
  hold: Pick<RgHold, "job" | "node" | "session_port" | "session_profile">,
  selectedProfile: string,
  availableProfiles: readonly RgProfileOption[],
): RgServeDialogState {
  const payload = serveRequest(hold, selectedProfile, availableProfiles);
  const noProfilesMessage =
    hold.session_port === null && availableProfiles.length === 0
      ? `No profiles offered on ${hold.node}`
      : null;
  return { payload, noProfilesMessage };
}

/** Match rg-api: choose GH1's default within each family, else its fastest,
 * then require that same profile on GH2 before offering a queued GH200 grab. */
export function nextGh200FamilyOptions(nodes: Pick<RgNode, "name" | "gpu" | "profiles">[]): RgFamilyOption[] {
  const first = nodes.find((node) => node.name === "rg-uwing-1" && node.gpu === "GH200");
  const second = nodes.find((node) => node.name === "rg-uwing-2" && node.gpu === "GH200");
  if (!first || !second) return familyOptions({ profiles: [] });

  const preferred = new Map<RgProfile["family"], RgProfile>();
  for (const profile of first.profiles) {
    const current = preferred.get(profile.family);
    if (!current || (profile.default && !current.default) || (profile.default === current.default && profile.tok_s > current.tok_s)) {
      preferred.set(profile.family, profile);
    }
  }
  return familyOptions({
    profiles: [...preferred.values()].filter((profile) => second.profiles.some((peer) => peer.id === profile.id)),
  });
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
 * "≤ ~3 h" for how long until Slurm's start-by estimate, rounded like
 * `busyForLabel` ("≤ 30 min" under half an hour, or once the estimate has
 * passed). An upper bound, because start-by is Slurm's backfill worst case and
 * the hold usually starts sooner. Null when either time is missing or unparsable.
 */
export function startByBound(startIso: string | null | undefined, nowIso: string | null | undefined): string | null {
  const label = busyForLabel(startIso, nowIso);
  if (!label) return null;
  return label.startsWith("~") ? `≤ ${label}` : `≤ ${label.replace(/^< /, "")}`;
}

/**
 * The card's line for a pending hold, after "Hold <job> (<who asked>): ":
 * "queued · start by 14:30 (≤ ~3 h)". `nowIso` is the snapshot time advanced to now.
 */
export function queuedHoldLine(hold: Pick<RgHold, "start">, nowIso: string | null | undefined): string {
  if (!hold.start) return "queued · no start estimate";
  const bound = startByBound(hold.start, nowIso);
  return `queued · start by ${formatClock(hold.start)}${bound ? ` (${bound})` : ""}`;
}

/**
 * One line for a hold: "Pending, start by 14:30 (≤ ~3 h)" or "Running · 1h 30m left".
 * Shared by the holds list and the node cards so the wording cannot diverge.
 * `elapsedS` counts the time left down since the overview was fetched; `nowIso`
 * (the snapshot time advanced to now) adds the start-by upper bound to a pending hold.
 */
export function holdStatus(
  hold: Pick<RgHold, "state" | "start" | "time_left_s">,
  elapsedS = 0,
  nowIso?: string | null,
): string {
  if (hold.state === "PENDING") {
    const bound = startByBound(hold.start, nowIso);
    return `Pending, start by ${formatClock(hold.start)}${bound ? ` (${bound})` : ""}`;
  }
  const left = timeLeftText(hold.time_left_s, elapsedS);
  return `${hold.state[0]}${hold.state.slice(1).toLowerCase()}${left ? ` · ${left}` : ""}`;
}

export type NodeDisplayState = RgAvailability | "queued" | "yours";

/**
 * What a node card shows. rg-api reports "ours" when any of our jobs is on the
 * node, running or pending, but a pending hold does not own the node: someone
 * else is still running there, so that reads "queued". "ours" with no listed
 * hold stays "yours", because the hold list may have failed to load.
 */
export function nodeDisplayState(availability: RgAvailability, holds: Pick<RgHold, "state">[]): NodeDisplayState {
  if (availability !== "ours") return availability;
  const anyRunning = holds.some((hold) => hold.state === "RUNNING");
  return !anyRunning && holds.some((hold) => hold.state === "PENDING") ? "queued" : "yours";
}

/** Serving states of a launch still in progress, which naturally has no step yet. */
const LAUNCHING_STATES = new Set(["submitted", "pending", "running", "launching"]);

/**
 * Whether a hold shows the red "Idle" badge: idle holds only, except while its
 * serving launch is in progress. Hold-only, serving and unhealthy holds keep it.
 */
export function idleBadgeShown(hold: Pick<RgHold, "idle" | "serving">): boolean {
  if (!hold.idle) return false;
  return !(hold.serving && LAUNCHING_STATES.has(hold.serving.state.toLowerCase()));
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
 * Text for a failed grab or release. A proxy timeout or network error means
 * the action may still complete in rg-api, so the text says to check before a
 * retry (a retried "best" grab would place a second hold). Duck-types the
 * error code so lib/ does not import stores/.
 */
export function rgActionErrorText(cause: unknown, fallback: string): string {
  if (!(cause instanceof Error) && (typeof cause !== "object" || cause === null)) return fallback;
  const message = (cause as { message?: unknown }).message;
  const text = typeof message === "string" && message !== "" ? message : fallback;
  const code = (cause as { code?: unknown }).code;
  if (code === "rg_api_unreachable" || cause instanceof TypeError) {
    return `${text} — the action may still have gone through; check Holds (refreshed) before trying again.`;
  }
  return cause instanceof Error ? cause.message : fallback;
}

/**
 * Inline error text for a failed `/api/rg/serve`: includes rg-api's refusal
 * `reason` / `error` code alongside `detail` when they differ, while keeping
 * `rgActionErrorText`'s warning for unreachable / network failures.
 */
export function serveErrorText(cause: unknown, fallback = "Serve failed"): string {
  const text = rgActionErrorText(cause, fallback);
  const code = typeof cause === "object" && cause !== null ? (cause as { code?: unknown }).code : null;
  if (
    typeof code === "string" &&
    code !== "" &&
    code !== "rg_api_unreachable" &&
    text !== code &&
    !text.startsWith(`${code}:`)
  ) {
    return `${code}: ${text}`;
  }
  return text;
}

/**
 * Whether the release dialog offers "Force release" after a refused release:
 * only for the reasons rg-api's forced teardown (`rg.sh down --force`) resolves,
 * never for another refusal, and never as the first action.
 */
export function forceReleaseOffered(code: string | null | undefined): boolean {
  return code === "down_failed" || code === "launch_in_progress" || code === "terminal_session";
}

/**
 * Resolves the time to count down to for the busy label/tone.
 * When the node is "busy" (or "ours" but running other jobs), it uses `free_by` if
 * available, falling back to `running.end`. For a "queued" node, it always uses
 * `running.end` because our pending hold will start then.
 */
export function busyTarget(
  node: Pick<RgNode, "running" | "free_by" | "free_by_complete">,
  displayState: NodeDisplayState
): { iso: string | null | undefined; incomplete: boolean } {
  if (displayState === "busy" && node.free_by) {
    return { iso: node.free_by, incomplete: !node.free_by_complete };
  }
  return { iso: node.running?.end, incomplete: false };
}

/**
 * The person who asked for a hold: the Tailscale login from rg-api's
 * `requested_by` without its `@provider` (`ts:SterlingPeet@github` →
 * `SterlingPeet`). Null for `ip:`/`xff:` values (a loopback service such as
 * the router or a script, not a person) and for holds placed before rg-api
 * recorded it or outside it. rg-api takes the identity from llama-swap's
 * /api/rg proxy and trusts any loopback caller, so this is a label for the
 * people sharing the page, not an audit trail.
 */
export function holdOwner(hold: Pick<RgHold, "requested_by">): string | null {
  const value = hold.requested_by;
  if (!value?.startsWith("ts:")) return null;
  const login = value.slice("ts:".length);
  const at = login.lastIndexOf("@");
  return (at > 0 ? login.slice(0, at) : login) || null;
}

/** "SterlingPeet via page", or whichever half is known ("SterlingPeet", "via killfeed"); null when neither is. */
export function holdByline(hold: Pick<RgHold, "requested_by" | "caller">): string | null {
  const owner = holdOwner(hold);
  const via = hold.caller ? `via ${hold.caller}` : null;
  return [owner, via].filter((part): part is string => !!part).join(" ") || null;
}

/** "requested by SterlingPeet via page" or "requested via page", for a sentence; null when nothing is known. */
export function requestedPhrase(hold: Pick<RgHold, "requested_by" | "caller">): string | null {
  const byline = holdByline(hold);
  if (!byline) return null;
  return holdOwner(hold) ? `requested by ${byline}` : `requested ${byline}`;
}

/**
 * The hold a grab on this node must queue behind, as rg-hold.sh requires: our
 * pending hold if there is one (it refuses to follow the running one past
 * it), else our started one (RUNNING, or CONFIGURING/SUSPENDED, which rg-hold
 * also counts as live). Null when we hold nothing on the node.
 */
export function followTarget(holds: Pick<RgHold, "job" | "state">[]): string | null {
  const pending = holds.filter((hold) => hold.state === "PENDING");
  if (pending.length > 0) return pending[pending.length - 1].job;
  return holds[0]?.job ?? null;
}

/**
 * Details for the node's busy/queued/yours popover. Returns one formatted line
 * per job plus a summary of when the node is completely free. A job in
 * `ourJobs` reads "ours (hold N · <who asked>)" instead of the shared Slurm
 * user, so a queue behind our hold is told apart from our own follow-on and
 * the people sharing the account see whose hold it is.
 */
export function nodePopoverDetails(
  node: Pick<RgNode, "running" | "queue" | "free_by" | "free_by_complete" | "may_land">,
  busyNow: string | undefined,
  now: Date = new Date(),
  ourJobs: ReadonlyMap<string, string | null> = new Map(),
): string[] {
  const who = (job: { job: string; user: string }): string => {
    if (!ourJobs.has(job.job)) return job.user;
    const owner = ourJobs.get(job.job);
    return `ours (hold ${job.job}${owner ? ` · ${owner}` : ""})`;
  };
  const rows: string[] = [];
  if (node.running) {
    const endsIn = busyForLabel(node.running.end, busyNow);
    if (endsIn) {
      rows.push(`Running: ${who(node.running)} · ends in ${endsIn}`);
    } else {
      rows.push(`Running: ${who(node.running)}`);
    }
  }

  for (const q of node.queue ?? []) {
    let text = `Queued: ${who(q)}`;
    const start = q.start_by ? formatClock(q.start_by, now) : null;
    const end = q.end_by ? formatClock(q.end_by, now) : null;
    if (start && start !== "unknown") text += ` · starts by ${start}`;
    if (end && end !== "unknown") text += ` · ends by ${end}`;
    rows.push(text);
  }
  // On our own node, say plainly when no one else is waiting, because that is what the Ours badge is asked;
  // "by name" because rg-api files only jobs whose ReqNodeList is exactly this node, and a partition-wide
  // pending job can still land here (rg-hold.sh --if-free counts it).
  if (node.running && ourJobs.has(node.running.job) && !(node.queue ?? []).some((q) => !ourJobs.has(q.job))) {
    rows.push("Nobody else queued for this node by name (partition-wide jobs not shown)");
  }

  // An idle node that check-free still refuses has no running job, queue or end time to show, so name what blocks it.
  const mayLand = node.may_land ?? [];
  if (mayLand.length > 0) {
    const n = mayLand.length;
    const ids = mayLand.slice(0, 6).join(", ") + (n > 6 ? `, +${n - 6} more` : "");
    rows.push(`Idle in Slurm, but ${n} queued job${n === 1 ? " from another user" : "s from other users"} could land first: ${ids}`);
  }

  if (node.free_by) {
    const incomplete = !node.free_by_complete;
    const clock = formatClock(node.free_by, now);
    const endsIn = busyForLabel(node.free_by, busyNow, incomplete);
    if (endsIn === END_UNKNOWN) {
      rows.push("Free time unknown: some job ends are not known");
    } else if (clock !== "unknown" && endsIn) {
      // Incomplete: free_by covers only the jobs with a known end, so it is a floor, not a promise.
      const lead = incomplete ? "Free for a new hold no earlier than" : "Free for a new hold by";
      rows.push(`${lead} ${clock} (${endsIn}, if every job runs its full limit)`);
    }
  }

  return rows;
}
