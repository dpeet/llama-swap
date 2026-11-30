<!-- This page mirrors RgGpus.svelte (patch #11); port fixes both ways. -->
<script lang="ts">
  import { onMount } from "svelte";
  import { link } from "svelte-spa-router";
  import { RefreshCw } from "@lucide/svelte";
  import { getPaceOverview, getRgOverview, grabPace, releasePace, PaceApiError } from "../stores/api";
  import type { PaceGrabRequest, PaceHold, PaceOverview, PaceQos, PaceQuote, RgOverview } from "../lib/types";
  import {
    actionErrorText,
    canonicalDuration,
    capBar,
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
    holdsUnavailable,
    idleText,
    maxHoldMinutes,
    paceErrorText,
    parseDuration,
    pendingSummary,
    pendingText,
    refreshDue,
    requestedPhrase,
    rgStripCounts,
    timeLeftText,
    confirmedRequest,
    REFRESH_INTERVAL_MS,
    type GrabOutcome,
  } from "../lib/pace";
  import { Button } from "$lib/components/ui/button/index.js";
  import { Badge } from "$lib/components/ui/badge/index.js";
  import { Input } from "$lib/components/ui/input/index.js";
  import * as Card from "$lib/components/ui/card/index.js";
  import * as Dialog from "$lib/components/ui/dialog/index.js";
  import * as Select from "$lib/components/ui/select/index.js";

  // Fetch machinery copied from RgGpus.svelte (D35): the overview is fetched on
  // navigation, on the refresh button, once after a grab or release, and every
  // 2 min while the tab is visible. Between fetches a 30 s tick only re-renders
  // the time-left labels (no request).
  let overview = $state<PaceOverview | null>(null);
  let loading = $state(true);
  let error = $state<PaceApiError | Error | null>(null);

  const COUNTDOWN_TICK_MS = 30_000;
  let fetchedAt = $state<number | null>(null);
  let now = $state(Date.now());
  let elapsedS = $derived(fetchedAt === null ? 0 : elapsedSeconds(fetchedAt, now));

  // Plain flags, not $state: they gate fetches and drive no rendering.
  let inFlight = false;
  let reloadQueued = false;
  let lastAttemptAt: number | null = null;

  // The RG strip has its own state, so an RG failure never blanks the PACE
  // page and a PACE failure never hides the strip.
  let rgOverview = $state<RgOverview | null>(null);
  let rgError = $state<Error | null>(null);
  let rgInFlight = false;

  async function loadRg(): Promise<void> {
    if (rgInFlight) return;
    rgInFlight = true;
    try {
      rgOverview = await getRgOverview();
      rgError = null;
    } catch (cause) {
      rgError = cause instanceof Error ? cause : new Error(String(cause));
    } finally {
      rgInFlight = false;
    }
  }

  // Never overlaps two fetches: a request made while one is in flight (a grab's
  // refresh, a manual refresh) is queued and runs once when it lands, so the
  // page never keeps a response that predates the action.
  async function load(): Promise<void> {
    void loadRg();
    if (inFlight) {
      reloadQueued = true;
      return;
    }
    inFlight = true;
    loading = true;
    lastAttemptAt = Date.now();
    try {
      overview = await getPaceOverview();
      fetchedAt = Date.now();
      now = fetchedAt;
      error = null;
      syncProfile();
    } catch (cause) {
      error = cause instanceof Error ? cause : new Error(String(cause));
    } finally {
      inFlight = false;
      loading = false;
      if (reloadQueued) {
        reloadQueued = false;
        void load();
      }
    }
  }

  // lastAttemptAt, not fetchedAt, so a failing pace-api is retried every 2 min
  // rather than on every visibility flip.
  function refreshIfDue(): void {
    now = Date.now();
    if (refreshDue({ visible: document.visibilityState === "visible", inFlight, lastFetchAt: lastAttemptAt, now })) {
      void load();
    }
  }

  onMount(() => {
    void load();
    const countdown = setInterval(() => (now = Date.now()), COUNTDOWN_TICK_MS);
    const refresh = setInterval(refreshIfDue, REFRESH_INTERVAL_MS);
    // Timers are throttled in hidden tabs, so catch up on return.
    document.addEventListener("visibilitychange", refreshIfDue);
    return () => {
      clearInterval(countdown);
      clearInterval(refresh);
      document.removeEventListener("visibilitychange", refreshIfDue);
    };
  });

  let errorText = $derived(paceErrorText(error));

  let rgCounts = $derived(rgOverview ? rgStripCounts(rgOverview) : null);

  // ---- Budget and GPU types ------------------------------------------------

  let catalogBudget = $derived(overview?.catalog.budget ?? null);
  let bar = $derived(capBar(overview?.budget, catalogBudget?.cap_bananas));
  const barColor: Record<string, string> = {
    ok: "bg-primary",
    half: "bg-yellow-500",
    warn: "bg-orange-500",
    over: "bg-destructive",
  };

  let gpuRows = $derived(overview ? gpuTypeRows(overview) : []);
  const QUEUES = ["embers", "inferno"] as const;

  // ---- Grab form ----------------------------------------------------------

  const PRESETS = ["1h", "2h", "4h", "8h"];
  let profileId = $state("");
  let qos = $state<PaceQos>("embers");
  let duration = $state("2h");
  let grabbing = $state(false);
  let grabResult = $state<GrabOutcome | null>(null);
  // The inferno quote awaiting confirmation, and the request it answered (never carrying confirm_bananas).
  let confirmTarget = $state<{ req: PaceGrabRequest; quote: PaceQuote; changed: boolean } | null>(null);

  let disabledReason = $derived(formDisabledReason(overview));
  let infernoAllowed = $derived(overview?.catalog.qos_allowed.includes("inferno") ?? false);
  let selectedProfile = $derived(overview?.catalog.profiles.find((p) => p.id === profileId) ?? null);
  let selectedGpu = $derived(overview?.catalog.gpus.find((g) => g.type === selectedProfile?.gpu) ?? null);
  let maxMinutes = $derived(maxHoldMinutes(qos, overview));
  let minutes = $derived(parseDuration(duration, maxMinutes));
  let durationError = $derived(minutes === null ? `Use 2h, 90m or 1h30m, from 30m to ${maxMinutes / 60}h.` : "");
  let costLine = $derived(holdCost(selectedGpu, qos, minutes, selectedProfile?.gpus ?? 1));

  function syncProfile(): void {
    const profiles = overview?.catalog.profiles ?? [];
    if (!profiles.some((p) => p.id === profileId)) profileId = profiles[0]?.id ?? "";
    if (qos === "inferno" && !infernoAllowed) qos = "embers";
  }

  function profileLabel(id: string): string {
    const profile = overview?.catalog.profiles.find((p) => p.id === id);
    return profile ? `${gpuLabel(profile.gpu)} · ${profile.label}` : "Choose a profile";
  }

  // One POST at a time (grabbing gates the form and the confirm button). `shown`
  // is the quote the dialog displayed; only then does the body carry confirm_bananas.
  async function sendGrab(base: PaceGrabRequest, shown?: PaceQuote): Promise<void> {
    if (grabbing) return;
    grabbing = true;
    grabResult = null;
    let outcome: GrabOutcome;
    try {
      outcome = grabSuccessOutcome(await grabPace(shown ? confirmedRequest(base, shown) : base));
    } catch (cause) {
      outcome = grabErrorOutcome(cause);
    } finally {
      grabbing = false;
    }
    if (outcome.kind === "confirm") {
      confirmTarget = { req: base, quote: outcome.quote, changed: outcome.changed };
    } else {
      confirmTarget = null;
      grabResult = outcome;
    }
    // Refetch after every outcome, because a failed or timed-out grab may still have placed a hold.
    await load();
  }

  function submitGrab(event: SubmitEvent): void {
    event.preventDefault();
    if (durationError || grabbing || disabledReason || !profileId) return;
    void sendGrab({ profile: profileId, qos, duration: canonicalDuration(duration), caller: "page" });
  }

  function confirmGrab(): void {
    if (!confirmTarget || grabbing) return;
    void sendGrab(confirmTarget.req, confirmTarget.quote);
  }

  // ---- Holds --------------------------------------------------------------

  let releaseTarget = $state<PaceHold | null>(null);
  let releasing = $state(false);
  let releaseError = $state("");

  function stateVariant(state: string): "default" | "secondary" | "destructive" | "outline" {
    if (state === "serving") return "default";
    if (state === "unhealthy" || state === "launch_failed" || state === "unverified") return "destructive";
    if (holdFinished({ state })) return "outline";
    return "secondary";
  }

  function holdLine(hold: PaceHold): string {
    if (hold.state === "pending" || hold.state === "submitted") return pendingText(hold);
    const left = timeLeftText(hold.time_left_s, elapsedS);
    if (left) return left;
    return hold.hold_ends_at ? `ended ${formatClock(hold.hold_ends_at)}` : "";
  }

  function askRelease(hold: PaceHold): void {
    releaseError = "";
    releaseTarget = hold;
  }

  async function confirmRelease(): Promise<void> {
    if (!releaseTarget || releasing) return;
    releasing = true;
    releaseError = "";
    try {
      await releasePace(releaseTarget.job);
      releaseTarget = null;
    } catch (cause) {
      const { title } = paceErrorText(cause, "Release failed");
      releaseError = `${title}: ${actionErrorText(cause, "Release failed")}`;
    } finally {
      releasing = false;
      // Refetch on failure too, because a timed-out release may still have completed.
      await load();
    }
  }
</script>

<div class="p-2">
  <div class="mt-4 mb-4 flex items-start justify-between gap-3">
    <div>
      <h3 class="text-lg font-semibold">PACE GPUs</h3>
      <p class="text-sm text-muted-foreground">
        {#if overview}Updated {formatClock(overview.generated_at)}{overview.viewer ? ` · viewing as ${overview.viewer}` : ""}.{:else}PACE Phoenix GPUs on demand.{/if}
      </p>
    </div>
    <Button variant="outline" size="sm" onclick={() => void load()} disabled={loading} aria-label="Refresh">
      <RefreshCw class={loading ? "animate-spin" : ""} />
      Refresh
    </Button>
  </div>

  <div class="mb-4 rounded-lg border px-3 py-2 text-sm">
    <a href="/rg" use:link class="hover:underline">
      {#if rgCounts}
        RG: {rgCounts.free} free · {rgCounts.busy} busy · {rgCounts.ours} ours{rgCounts.unavailable > 0 ? ` · ${rgCounts.unavailable} unavailable` : ""}
      {:else if rgError}
        RG: unavailable <span class="text-muted-foreground">({rgError.message})</span>
      {:else}
        RG: loading…
      {/if}
    </a>
  </div>

  {#if error && !overview}
    <div class="rounded-lg border border-destructive/50 p-6">
      <h4 class="font-semibold">{errorText.title}</h4>
      {#if errorText.hint}<p class="mt-1 text-sm text-muted-foreground">{errorText.hint}</p>{/if}
      {#if error.message}<p class="mt-1 font-mono text-xs text-muted-foreground">{error.message}</p>{/if}
    </div>
  {:else if !overview}
    <div class="rounded-lg border p-6 text-sm text-muted-foreground">Loading PACE GPUs…</div>
  {:else}
    {#if error}
      <div class="mb-4 rounded-lg border border-destructive/50 p-3 text-sm">
        <span class="font-semibold">{errorText.title}.</span> Showing the last data. <span class="font-mono text-xs">{error.message}</span>
      </div>
    {/if}
    {#if overview.errors.length > 0}
      <div class="mb-4 rounded-lg border border-amber-500/50 p-3 text-sm">
        <span class="font-semibold">Some sources failed:</span>
        {overview.errors.join("; ")}
      </div>
    {/if}

    <Card.Root size="sm" class="mb-4 max-w-2xl">
      <Card.Content>
        <div class="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div><div class="text-xs text-muted-foreground">Available</div><div class="font-semibold">{formatBananas(overview.budget?.available_bananas)}</div></div>
          <div><div class="text-xs text-muted-foreground">Reserved</div><div class="font-semibold">{formatBananas(overview.budget?.reserved_bananas)}</div></div>
          <div><div class="text-xs text-muted-foreground">Monthly cap</div><div class="font-semibold">{formatBananas(catalogBudget?.cap_bananas)}</div></div>
          <div><div class="text-xs text-muted-foreground">Floor</div><div class="font-semibold">{formatBananas(catalogBudget?.floor_bananas)}</div></div>
        </div>
        <div class="mt-3 text-sm">
          <div class="flex justify-between text-xs text-muted-foreground">
            <span>Inferno spend this month</span>
            <span>{formatBananas(overview.budget?.month_spend_bananas)} of {formatBananas(catalogBudget?.cap_bananas)}{bar ? ` · ${Math.round(bar.percent)}%` : ""}</span>
          </div>
          <div class="mt-1 h-2 w-full overflow-hidden rounded bg-muted" role="progressbar" aria-label="Spend against the cap" aria-valuemin={0} aria-valuemax={100} aria-valuenow={bar ? Math.round(bar.percent) : undefined}>
            {#if bar}<div class="h-full {barColor[bar.level]}" style="width: {bar.fraction * 100}%"></div>{/if}
          </div>
        </div>
      </Card.Content>
    </Card.Root>

    <h4 class="mt-6 mb-2 text-sm font-semibold text-muted-foreground">GPU types</h4>
    {#if overview.snapshot_age_s === null}
      <p class="mb-2 text-xs text-muted-foreground">No Slurm snapshot yet; idle and pending counts are unknown.</p>
    {:else if overview.snapshot_age_s > 300}
      <p class="mb-2 text-xs text-muted-foreground">Slurm data from {Math.round(overview.snapshot_age_s / 60)} min ago.</p>
    {/if}
    <!-- Cards below lg, the table from lg up: lg, not md, because from 768 px the
         sidebar is docked and leaves the table about 500 px, too narrow for 7 columns. -->
    <div class="grid gap-3 sm:grid-cols-2 lg:hidden">
      {#each gpuRows as row (row.gpu.type)}
        {@const idle = row.status?.idle_gpus ?? null}
        <Card.Root size="sm">
          <Card.Content class="space-y-2">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="truncate font-semibold">{row.gpu.type}</div>
                <div class="truncate font-mono text-xs text-muted-foreground">{row.gpu.partition}</div>
              </div>
              <Badge variant={idle ? "default" : idle === 0 ? "outline" : "secondary"} class="shrink-0">{idleText(idle)}</Badge>
            </div>
            <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span class="text-lg font-semibold">{row.gpu.memory_gb} GB</span>
              <span class="text-sm">{formatBananas(row.gpu.rate_bananas_per_gpu_hour)}/GPU-h <span class="text-xs text-muted-foreground">inferno · embers free</span></span>
            </div>
            <dl class="grid grid-cols-[auto_1fr_1fr] gap-x-3 gap-y-1 text-xs">
              <dt class="opacity-70">Queue</dt>
              {#each QUEUES as q (q)}<dd class="font-semibold">{q}</dd>{/each}
              <dt class="opacity-70">Waiting</dt>
              {#each QUEUES as q (q)}<dd>{row.status?.pending?.[q]?.waiting ?? "—"}</dd>{/each}
              <dt class="opacity-70">Next start</dt>
              {#each QUEUES as q (q)}
                {@const next = row.status?.pending?.[q]?.next_start}
                <dd>{next ? formatClock(next) : "—"}</dd>
              {/each}
              <dt class="opacity-70">Held/dep.</dt>
              {#each QUEUES as q (q)}<dd class="text-muted-foreground">{row.status?.pending?.[q]?.other ?? "—"}</dd>{/each}
            </dl>
            <dl class="grid grid-cols-[auto_1fr] gap-x-3 text-xs">
              <dt class="opacity-70">Profiles</dt>
              <dd class="min-w-0 break-words">
                {#if row.profiles.length === 0}
                  <span class="text-muted-foreground">none, so no hold from this page</span>
                {:else}
                  {#each row.profiles as profile (profile.id)}<div>{profile.label}</div>{/each}
                {/if}
              </dd>
            </dl>
          </Card.Content>
        </Card.Root>
      {/each}
    </div>

    <div class="hidden overflow-x-auto rounded-lg border lg:block">
      <table class="w-full text-sm">
        <thead class="text-left text-xs text-muted-foreground">
          <tr class="border-b">
            <th class="p-2">Type</th>
            <th class="p-2">Memory</th>
            <th class="p-2">🍌/GPU-h</th>
            <th class="p-2">Idle GPUs</th>
            <th class="p-2">Pending embers</th>
            <th class="p-2">Pending inferno</th>
            <th class="p-2">Profiles</th>
          </tr>
        </thead>
        <tbody>
          {#each gpuRows as row (row.gpu.type)}
            <tr class="border-b last:border-0">
              <td class="p-2 font-semibold">{row.gpu.type}</td>
              <td class="p-2">{row.gpu.memory_gb} GB</td>
              <td class="p-2">{formatBananas(row.gpu.rate_bananas_per_gpu_hour)}</td>
              <td class="p-2">{row.status?.idle_gpus ?? "—"}</td>
              {#each QUEUES as q (q)}
                {@const pending = row.status?.pending?.[q] ?? null}
                <td class="p-2">
                  {pendingSummary(pending)}
                  {#if pending?.next_start}<div class="text-xs text-muted-foreground">next start {formatClock(pending.next_start)}</div>{/if}
                </td>
              {/each}
              <td class="p-2 text-xs">{row.profiles.length > 0 ? row.profiles.map((p) => p.id).join(", ") : "—"}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>

    <h4 class="mt-6 mb-2 text-sm font-semibold text-muted-foreground">Your holds</h4>
    {#if overview.holds.length === 0}
      <div class="rounded-lg border p-4 text-sm text-muted-foreground">
        {#if holdsUnavailable(overview.errors)}
          Hold status unavailable (the launcher's status poll is failing); holds may exist that are not listed.
        {:else}
          No holds. Place one below.
        {/if}
      </div>
    {:else}
      {#if holdsUnavailable(overview.errors)}
        <p class="mb-2 text-xs text-muted-foreground">The launcher's status poll is failing, so these states may be stale.</p>
      {/if}
      <div class="space-y-2">
        {#each overview.holds as hold (hold.job)}
          <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 {holdFinished(hold) ? 'opacity-70' : ''}">
            <div class="min-w-0 text-sm">
              <div class="flex flex-wrap items-center gap-2">
                <Badge variant={stateVariant(hold.state)}>{hold.state}</Badge>
                <Badge variant="outline">{hold.qos}</Badge>
                <span class="font-semibold">{hold.node ? `${hold.node} · ${gpuLabel(hold.gpu)}` : gpuLabel(hold.gpu)}</span>
                {#if hold.profile}<span class="font-mono text-xs text-muted-foreground">{hold.profile}</span>{/if}
                <span class="font-mono text-xs text-muted-foreground">job {hold.job}</span>
              </div>
              {#if holdByline(hold)}<div class="text-xs text-muted-foreground">{holdByline(hold)}</div>{/if}
              {#if holdLine(hold)}<div class="text-muted-foreground">{holdLine(hold)}</div>{/if}
              <div class="text-muted-foreground">Model <span class="font-mono text-xs">{hold.model}</span></div>
              {#if hold.error}<div class="text-xs text-destructive">{hold.error}</div>{/if}
            </div>
            {#if !holdFinished(hold)}
              <Button variant="destructive" size="sm" onclick={() => askRelease(hold)} disabled={releasing || disabledReason !== null} title={disabledReason ?? undefined}>Release</Button>
            {/if}
          </div>
        {/each}
      </div>
    {/if}

    <h4 class="mt-6 mb-2 text-sm font-semibold text-muted-foreground">Place a hold</h4>
    <Card.Root size="sm" class="max-w-md">
      <Card.Content>
        <form class="space-y-3" onsubmit={submitGrab}>
          {#if disabledReason}
            <p class="text-sm text-muted-foreground first-letter:uppercase">{disabledReason}.</p>
          {/if}
          <fieldset class="min-w-0 space-y-3" disabled={disabledReason !== null}>
            <div class="space-y-1">
              <label class="text-xs text-muted-foreground" for="pace-profile">Profile</label>
              <Select.Root type="single" value={profileId} onValueChange={(v) => v && (profileId = v)} disabled={disabledReason !== null}>
                <Select.Trigger id="pace-profile" class="w-full"><span class="truncate">{profileLabel(profileId)}</span></Select.Trigger>
                <!-- capped at the viewport and wrapping (the shared item span is nowrap and shrink-0), because the longest labels ran off a 390 px screen -->
                <Select.Content class="max-w-[calc(100vw-2rem)]">
                  {#each overview.catalog.profiles as profile (profile.id)}
                    <Select.Item value={profile.id} class="*:[span]:shrink *:[span]:whitespace-normal">{profileLabel(profile.id)}</Select.Item>
                  {/each}
                </Select.Content>
              </Select.Root>
            </div>

            <div class="space-y-1">
              <span class="text-xs text-muted-foreground">QoS</span>
              <div class="flex gap-1" role="group" aria-label="QoS">
                <Button type="button" size="sm" variant={qos === "embers" ? "default" : "outline"} aria-pressed={qos === "embers"} onclick={() => (qos = "embers")}>embers</Button>
                <Button type="button" size="sm" variant={qos === "inferno" ? "default" : "outline"} aria-pressed={qos === "inferno"} disabled={!infernoAllowed} onclick={() => (qos = "inferno")}>inferno</Button>
              </div>
              {#if !infernoAllowed}<p class="text-xs text-muted-foreground">inferno needs the budget gate.</p>{/if}
            </div>

            <div class="space-y-1">
              <label class="text-xs text-muted-foreground" for="pace-duration">Walltime</label>
              <div class="flex gap-1">
                {#each PRESETS as preset (preset)}
                  <Button type="button" size="sm" variant={canonicalDuration(duration) === preset ? "default" : "outline"} onclick={() => (duration = preset)}>{preset}</Button>
                {/each}
              </div>
              <Input id="pace-duration" bind:value={duration} autocomplete="off" aria-invalid={durationError !== ""} />
              <p class="text-xs {durationError ? 'text-destructive' : 'text-muted-foreground'}">{durationError || "2h, 90m or 1h30m."}</p>
            </div>

            <p class="text-xs text-muted-foreground">{costLine}</p>

            <Button type="submit" class="w-full" disabled={grabbing || durationError !== "" || !profileId || disabledReason !== null}>
              {grabbing ? "Placing…" : "Place hold"}
            </Button>
          </fieldset>

          {#if grabResult}
            {#if grabResult.kind === "placed"}
              <p class="text-sm">{grabResult.text}{grabResult.quote ? ` Quoted ${formatBananas(grabResult.quote.projected_bananas)} for ${grabResult.quote.walltime ?? "the walltime"}.` : ""}</p>
            {:else if grabResult.kind === "unverified"}
              <p class="text-sm text-amber-600 dark:text-amber-400">{grabResult.text}</p>
            {:else if grabResult.kind === "refused"}
              <p class="text-sm text-destructive">
                {grabResult.text}
                {#if grabResult.quote}
                  <span class="block text-xs text-muted-foreground">
                    Quote: {formatBananas(grabResult.quote.projected_bananas)} for {grabResult.quote.walltime ?? "?"} · cap headroom {formatBananas(grabResult.quote.cap_headroom_bananas)} · floor headroom {formatBananas(grabResult.quote.floor_headroom_bananas)}
                  </span>
                {/if}
              </p>
            {:else if grabResult.kind === "error"}
              <p class="text-sm text-destructive"><span class="font-semibold">{grabResult.title}.</span> {grabResult.text}</p>
            {/if}
          {/if}
        </form>
      </Card.Content>
    </Card.Root>
  {/if}
</div>

<!-- Function bindings, as in RgGpus.svelte, so a dismiss during the POST cannot hide its outcome. -->
<Dialog.Root
  bind:open={
    () => confirmTarget !== null,
    (open) => {
      if (!open && !grabbing) confirmTarget = null;
    }
  }
>
  <Dialog.Content
    escapeKeydownBehavior={grabbing ? "ignore" : "close"}
    interactOutsideBehavior={grabbing ? "ignore" : "close"}
    showCloseButton={!grabbing}
  >
    {#if confirmTarget}
      {@const quote = confirmTarget.quote}
      <Dialog.Header>
        <Dialog.Title>Spend {formatBananas(quote.projected_bananas)} on an inferno hold?</Dialog.Title>
        <Dialog.Description>
          {confirmTarget.changed ? "The quote changed since you confirmed; check the new numbers. " : ""}{confirmTarget.req.profile} for {quote.walltime ?? confirmTarget.req.duration}.
        </Dialog.Description>
      </Dialog.Header>
      <div class="space-y-1 text-sm">
        {#if quote.quote?.clamped_by}
          <p>Walltime shortened from {quote.quote.requested_walltime ?? confirmTarget.req.duration} to {quote.walltime} by reservation {quote.quote.clamped_by}.</p>
        {/if}
        <p>Cap headroom after this hold: {formatBananas(quote.cap_headroom_bananas)}</p>
        <p>Floor headroom after this hold: {formatBananas(quote.floor_headroom_bananas)}</p>
      </div>
      <Dialog.Footer>
        <Button variant="outline" onclick={() => (confirmTarget = null)} disabled={grabbing}>Cancel</Button>
        <Button onclick={confirmGrab} disabled={grabbing}>
          {grabbing ? "Placing…" : `Place hold for ${formatBananas(quote.projected_bananas)}`}
        </Button>
      </Dialog.Footer>
    {/if}
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root
  bind:open={
    () => releaseTarget !== null,
    (open) => {
      if (!open && !releasing) releaseTarget = null;
    }
  }
>
  <Dialog.Content
    escapeKeydownBehavior={releasing ? "ignore" : "close"}
    interactOutsideBehavior={releasing ? "ignore" : "close"}
    showCloseButton={!releasing}
  >
    {#if releaseTarget}
      <Dialog.Header>
        <Dialog.Title>Release {gpuLabel(releaseTarget.gpu)} hold {releaseTarget.job}?</Dialog.Title>
        <Dialog.Description>
          This stops {releaseTarget.model} ({releaseTarget.profile}) and cancels the Slurm job{releaseTarget.node ? ` on ${releaseTarget.node}` : ""} ({gpuLabel(releaseTarget.gpu)}){timeLeftText(releaseTarget.time_left_s, elapsedS)
            ? ` (${timeLeftText(releaseTarget.time_left_s, elapsedS)})`
            : ""}.{requestedPhrase(releaseTarget) ? ` It was ${requestedPhrase(releaseTarget)}.` : ""}
        </Dialog.Description>
      </Dialog.Header>
      {#if releaseError}<p class="text-sm text-destructive">{releaseError}</p>{/if}
      <Dialog.Footer>
        <Button variant="outline" onclick={() => (releaseTarget = null)} disabled={releasing}>Keep</Button>
        <Button variant="destructive" onclick={() => void confirmRelease()} disabled={releasing || disabledReason !== null}>
          {releasing ? "Releasing…" : "Release"}
        </Button>
      </Dialog.Footer>
    {/if}
  </Dialog.Content>
</Dialog.Root>
