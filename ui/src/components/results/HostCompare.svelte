<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { ChevronDown } from "@lucide/svelte";
  import { FIXED_HARNESS, formatNumber, formatRatio, isFixedHarness, metricInfo, type ResultsData } from "../../lib/results";
  import {
    COMPARE_METRIC_LABELS,
    COMPARE_METRICS,
    MAX_COMPARE_FAMILIES,
    canonicalYours,
    comparePoints,
    emptyResultsFilters,
    parseYours,
    type CompareMetric,
    type ResultsFilters,
  } from "../../lib/resultsFilters";
  import {
    COMPARE_COLORS,
    compareDomainMax,
    compareLanes,
    familyRatio,
    hostRows,
    plainText,
    rowRatio,
    type HostRow,
    type HostValue,
  } from "../../lib/resultsCompare";
  import { POOL_RULE, cardPins, compareTarget, metricDisplay, passList, passSummary, speedCard, streamCount } from "../../lib/speedCard";
  import SpeedCard from "./SpeedCard.svelte";
  import { IsMobile } from "$lib/hooks/is-mobile.svelte.js";
  import { Button } from "$lib/components/ui/button/index.js";
  import { Input } from "$lib/components/ui/input/index.js";
  import * as Select from "$lib/components/ui/select/index.js";
  import CompareStrip from "./CompareStrip.svelte";
  import Md from "./Md.svelte";

  interface Props {
    data: ResultsData;
    /** Only compareMetric, compareSlot, compareFamily, compareWith and yours are read: the comparison doesn't follow the table's filters. */
    filters: ResultsFilters;
    families: string[];
    onchange: (patch: Partial<ResultsFilters>) => void;
    onselect: (configId: string) => void;
  }

  let { data, filters, families, onchange, onselect }: Props = $props();

  let family = $derived(filters.compareFamily);
  let target = $derived(compareTarget(data, family, filters.compareMetric, filters.compareSlot));
  let metric = $derived(target.metric as CompareMetric);
  let info = $derived(metricInfo(metric));
  let display = $derived(metricDisplay(metric, info.unit));
  let yours = $derived(parseYours(filters.yours, info.unit));
  let invalid = $derived(filters.yours.trim() !== "" && yours === null);
  let compareWith = $derived(filters.compareWith);
  let comparing = $derived(compareWith.length > 0);
  let rows = $derived(hostRows(data, family, metric, target.pin ?? undefined));
  let otherRows = $derived(compareWith.map((f) => hostRows(data, f, metric, target.pin ?? undefined)));
  let unusedFamilies = $derived(families.filter((f) => f !== family && !compareWith.includes(f)));
  // Keep every hardware row visible even when the family has no selected references.
  let allUnmeasured = $derived(rows.every((r) => r.status === "not-selected"));
  let isTime = $derived(info.unit === "s");
  let policy = $derived(data.comparison_conditions[family]);
  let card = $derived(speedCard(data, family));
  let slotPin = $derived(target.pin);
  // The slot's own name, unless a link asked for one of its detail metrics.
  let metricLabel = $derived(slotPin?.metric === metric ? slotPin.label : (COMPARE_METRIC_LABELS[metric] ?? info.label));
  // A card family offers its slots under their own names, keyed by slot because two may share a metric; any other
  // family offers the full metric list.
  let metricOptions = $derived(
    target.slot !== null
      ? cardPins(data, family).map(([slot, pin]) => ({ id: slot, slot, metric: pin.metric as CompareMetric, label: pin.label }))
      : COMPARE_METRICS.map((m) => ({ id: m as string, slot: "", metric: m, label: COMPARE_METRIC_LABELS[m] })),
  );
  let hasBenchkit = $derived(data.measurements.some(isFixedHarness));

  // The input keeps what was typed ("150ms"); the URL gets it in the metric's unit ("0.15"). A URL change
  // that doesn't match the typed text (back/forward, a shared link) replaces it.
  let yoursText = $state(untrack(() => filters.yours));
  $effect(() => {
    const fromUrl = filters.yours;
    untrack(() => {
      if (canonicalYours(yoursText, info.unit) !== fromUrl) yoursText = fromUrl;
    });
  });
  function setYours(text: string) {
    yoursText = text;
    onchange({ yours: canonicalYours(text, info.unit) });
  }
  function setMetric(id: string) {
    const next = metricOptions.find((o) => o.id === id);
    if (next) onchange({ compareMetric: next.metric, compareSlot: next.slot, yours: canonicalYours(yoursText, metricInfo(next.metric).unit) });
  }

  // The expanded view is today's dot strip, on the comparison's family and metric only.
  let stripFilters = $derived({ ...emptyResultsFilters(), family, compareMetric: metric, yours: filters.yours });
  let points = $derived(comparePoints(data, stripFilters, undefined, slotPin));
  // With compare families the strip draws one lane per family on one scale; without, it is today's single strip.
  let lanes = $derived(comparing ? compareLanes(data, stripFilters, compareWith, slotPin) : undefined);
  let totalPoints = $derived(lanes ? lanes.reduce((n, l) => n + l.points.length, 0) : points.length);
  let showAll = $state(false);

  // Bars run from zero on the scale the "show all" dot strip also uses, so yours sits at one x in both.
  let domainMax = $derived(compareDomainMax(rows, (lanes ? lanes.flatMap((l) => l.points) : points).map((p) => p.value), yours, otherRows));
  const pct = (value: number) => `${Math.min(100, (value / domainMax) * 100)}%`;

  // The row's number (mean, or the slot's median) rounded per unit, because the unrounded mean ran to 13 digits.
  // A range-only record's value is its midpoint; the bar is one value, so one number is printed, not the range.
  const show = (v: HostValue) => formatNumber(v.value * display.scale, display.precision);
  const showWithUnit = (v: HostValue) => `${show(v)} ${display.unit}${v.streams === null ? "" : ` at ${streamCount(v.streams)}`}`;

  const NO_COMPARE = "__none__";

  function setCompareFamily(next: string) {
    onchange({ compareFamily: next, compareWith: compareWith.filter((f) => f !== next) });
  }
  function setCompareAt(index: number, next: string) {
    onchange({ compareWith: next === NO_COMPARE ? compareWith.filter((_, i) => i !== index) : compareWith.map((f, i) => (i === index ? next : f)) });
  }
  function addCompare() {
    if (unusedFamilies.length > 0) onchange({ compareWith: [...compareWith, unusedFamilies[0]] });
  }
  // A compare family's row for the same hardware class, matched by key because hostRows keeps every class.
  const pairedRows = (row: HostRow) => otherRows.map((rowsOfFamily) => rowsOfFamily.find((o) => o.key === row.key));
  function barLabel(name: string, v: HostValue): string {
    return `${name}, ${plainText(v.config.label)}, ${showWithUnit(v)}`;
  }

  // Ratio wording: for a time (TTFT) the ratio is yours ÷ theirs in time, so under 1× is faster.
  function answerItem(row: HostRow, r: number): string {
    return `${formatRatio(r)} ${row.label}`;
  }
  let answers = $derived(
    yours === null
      ? []
      : rows.flatMap((row) => {
          const r = rowRatio(row, yours);
          return r === null ? [] : [{ row, text: answerItem(row, r) }];
        }),
  );

  function accessibleName(row: HostRow): string {
    const parts = [row.label + (row.host ? ` (${row.host.label})` : "")];
    if (row.value) parts.push(showWithUnit(row.value), ...(row.value.pooled ? [passSummary(row.value.pooled, info.unit, metric)] : []));
    else if (row.status === "no-value") parts.push("no value");
    else if (row.status === "not-selected") parts.push("no selected measurement");
    if (row.config) parts.push(plainText(row.config.label));
    const r = rowRatio(row, yours);
    if (r !== null) parts.push(`yours is ${formatRatio(r)}`);
    if (row.value?.measurement.date) parts.push(row.value.measurement.date);
    return parts.join(", ");
  }

  // The row grid, sized by the card (the section is the container), not the viewport: below 30rem the host and
  // config take a line of their own so the track keeps its width.
  // The dot strip under "show all" reuses it to put its plot exactly over the bar track.
  const ROW_GRID =
    "grid grid-cols-[minmax(0,1fr)_6rem] @min-[30rem]:grid-cols-[minmax(8rem,16rem)_minmax(8rem,1fr)_7.5rem] @min-[48rem]:grid-cols-[minmax(10rem,16rem)_minmax(8rem,1fr)_12rem]";
  const TRACK_CELL = "col-start-1 @min-[30rem]:col-start-2";

  // "Your number" gets focus on a desktop, not on a phone, where focus would pop the keyboard over the rows.
  const isMobile = new IsMobile();
  let yoursInput = $state<HTMLInputElement | null>(null);
  onMount(() => {
    if (!isMobile.current) yoursInput?.focus({ preventScroll: true });
  });
</script>

{#snippet rowBody(row: HostRow)}
  {@const r = rowRatio(row, yours)}
  {@const others = pairedRows(row)}
  {@const muted = row.status === "not-selected"}
  <!-- host and config: one line above the track in a narrow card, a column beside it from 30rem -->
  <div class="col-span-2 flex min-w-0 items-baseline gap-2 pt-1.5 text-left @min-[30rem]:col-span-1 @min-[30rem]:block @min-[30rem]:py-1.5 @min-[30rem]:pr-3">
    <div class="shrink-0 truncate text-sm font-medium {muted ? 'text-muted-foreground' : ''}" title={row.host?.label}>{row.label}</div>
    <div class="text-muted-foreground min-w-0 truncate text-xs" title={row.config ? plainText(row.config.label) : undefined}>
      {#if row.config}<Md inline text={row.config.label} />{:else}no selected measurement{/if}
    </div>
    {#if row.config}<div class="text-muted-foreground dark:text-foreground/75 mt-0.5 hidden truncate text-[11px] @min-[30rem]:block" title={row.host?.label}>{[row.value?.measurement.date, row.host?.label].filter(Boolean).join(" · ")}</div>{/if}
  </div>
  <!-- bar and yours line: no text in the track, so the yours line never crosses a label -->
  <div class="relative min-h-6 self-stretch {TRACK_CELL}">
    <div class="absolute inset-x-0 top-1/2 -translate-y-1/2">
      {#if comparing}
        <!-- stacked bars, each its own button: the row is a group, so a bar opens its own family's config -->
        <div class="flex flex-col gap-0.5">
          {#each [{ name: family, value: row.value, color: "bg-primary" }, ...others.map((o, i) => ({ name: compareWith[i], value: o?.value ?? null, color: COMPARE_COLORS[i] }))] as bar (bar.name)}
            {@const v = bar.value}
            <div class="relative h-2.5">
              {#if v}
                <button
                  type="button"
                  class="{bar.color} focus-visible:ring-ring absolute inset-y-0 left-0 cursor-pointer rounded-r-sm outline-none hover:opacity-80 focus-visible:ring-2"
                  style:width={pct(v.value)}
                  aria-label={barLabel(bar.name, v)}
                  onclick={() => onselect(v.config.id)}
                ></button>
              {:else}
                <div class="border-muted-foreground/40 absolute inset-y-0 left-0 w-full border-b border-dashed" aria-hidden="true"></div>
              {/if}
            </div>
          {/each}
        </div>
      {:else}
        <div class="relative h-3.5">
          {#if row.value}
            <div class="absolute inset-y-0 left-0 rounded-r-sm bg-primary" style:width={pct(row.value.value)}></div>
          {:else}
            <div class="border-muted-foreground/40 absolute inset-y-0 left-0 w-full border-b border-dashed" aria-hidden="true"></div>
          {/if}
        </div>
      {/if}
    </div>
    {#if yours !== null}
      <div class="bg-foreground pointer-events-none absolute inset-y-0 w-[1.5px] -translate-x-1/2" style:left={pct(yours)}></div>
    {/if}
  </div>
  <!-- selected measured value and ratio -->
  <div class="min-w-0 py-1.5 pl-2 text-right @min-[30rem]:pl-3">
    <!-- Every line ends in the same fixed-width cell (the unit on the primary line, the ratio on a compare line), so
         the numbers all end at one x. 2.75rem fits "tok/s" and "10.5×" at text-xs (about 2.1rem) plus the gap. -->
    <div class="flex items-baseline justify-end text-sm font-semibold tabular-nums {muted ? 'text-muted-foreground font-normal' : ''}">
      <span data-value-num>{#if row.value}{show(row.value)}{:else if row.config}—{/if}</span>
      <span class="text-muted-foreground w-11 shrink-0 pl-1 text-right text-xs font-normal"><span class="hidden @min-[30rem]:inline">{row.value ? display.unit : ""}</span></span>
    </div>
    {#if row.value?.pooled}
      <div class="text-muted-foreground text-xs whitespace-nowrap tabular-nums @min-[30rem]:pr-11" title={passList(row.value.pooled, display.scale)}>{passSummary(row.value.pooled, info.unit, metric)}</div>
    {/if}
    {#if row.value && row.value.streams !== null}
      <!-- the box's own stream count, always beside the number, because each box is read at a different one -->
      <div class="text-muted-foreground text-xs whitespace-nowrap tabular-nums @min-[30rem]:pr-11">at {streamCount(row.value.streams)}</div>
    {/if}
    {#each others as other, i (compareWith[i])}
      {@const fr = other ? familyRatio(row, other) : null}
      <div class="text-muted-foreground flex items-center justify-end text-xs whitespace-nowrap tabular-nums">
        <span class="mr-1.5 size-2 shrink-0 rounded-sm {COMPARE_COLORS[i]}" aria-hidden="true"></span>
        <span data-value-num>{#if other?.value}{show(other.value)}{:else}—{/if}</span>
        <span class="w-11 shrink-0 pl-1 text-right">{other?.value ? (fr === null ? "—" : formatRatio(fr)) : ""}</span>
      </div>
      {#if other?.value && other.value.streams !== null}
        <div class="text-muted-foreground @min-[30rem]:pr-11 text-right text-xs whitespace-nowrap tabular-nums">at {streamCount(other.value.streams)}</div>
      {/if}
    {/each}
    {#if r !== null}
      <div class="text-muted-foreground text-xs whitespace-nowrap tabular-nums">yours <span class="text-foreground font-semibold">{formatRatio(r)}</span></div>
    {/if}
  </div>
{/snippet}

{#if card}
  <SpeedCard {card} {onselect} />
{/if}

<section class="@container rounded-lg border p-3 sm:p-4" aria-label="Compare a number with each hardware class">
  <div class="flex flex-wrap items-end gap-3">
    <div class="space-y-1">
      <label class="text-muted-foreground text-xs" for="results-yours">Your number</label>
      <div class="flex items-center gap-1.5">
        <Input
          id="results-yours"
          bind:ref={yoursInput}
          class="w-36"
          inputmode="decimal"
          autocomplete="off"
          placeholder={!isTime ? "e.g. 150" : display.scale === 1 ? "e.g. 0.4 or 400ms" : "e.g. 0.02 or 20ms"}
          value={yoursText}
          oninput={(e) => setYours(e.currentTarget.value)}
          aria-invalid={invalid}
        />
        <span class="text-muted-foreground text-sm">{info.unit}</span>
      </div>
    </div>
    <div class="space-y-1">
      <label class="text-muted-foreground text-xs" for="results-compare-metric">Metric</label>
      <Select.Root type="single" value={target.slot ?? metric} onValueChange={(v) => v && setMetric(v)}>
        <Select.Trigger id="results-compare-metric" class="w-64 max-w-full"><span class="truncate">{metricLabel}</span></Select.Trigger>
        <Select.Content>
          {#each metricOptions as m (m.id)}
            <Select.Item value={m.id}>{m.label}</Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
    </div>
    <div class="space-y-1">
      <label class="text-muted-foreground text-xs" for="results-compare-family">Model family</label>
      <Select.Root type="single" value={family} onValueChange={(v) => v && setCompareFamily(v)}>
        <Select.Trigger id="results-compare-family" class="w-32">{family}</Select.Trigger>
        <Select.Content>
          {#each families as f (f)}
            <Select.Item value={f}>{f}</Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
    </div>
    {#each compareWith as entry, i (entry)}
      <div class="space-y-1">
        <label class="text-muted-foreground text-xs" for="results-compare-with-{i}">Compare with</label>
        <Select.Root type="single" value={entry} onValueChange={(v) => v && setCompareAt(i, v)}>
          <Select.Trigger id="results-compare-with-{i}" class="w-32">{entry}</Select.Trigger>
          <Select.Content>
            <Select.Item value={NO_COMPARE}>- (none)</Select.Item>
            {#each families.filter((f) => f !== family && !compareWith.some((o, j) => j !== i && o === f)) as f (f)}
              <Select.Item value={f}>{f}</Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
      </div>
    {/each}
    {#if compareWith.length < MAX_COMPARE_FAMILIES && unusedFamilies.length > 0}
      <Button variant="outline" onclick={addCompare}>+ compare</Button>
    {/if}
  </div>

  <div class="mt-3 min-h-6 text-sm" aria-live="polite">
    {#if invalid}
      <span class="text-destructive">{isTime ? "Type a time in seconds or ms, like 0.4 or 400ms." : "Type a positive number, like 150 or 1,200."}</span>
    {:else if yours !== null && answers.length > 0}
      <!-- Gap, not separator glyphs, because Svelte trims a span's edge spaces and long items wrap. -->
      <p class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span class="font-semibold">{formatNumber(yours)} {info.unit}{info.higherIsBetter ? "" : ` ${metricLabel}`}:</span>
        {#each answers as a, i (a.row.key)}
          <span>{a.text}{info.higherIsBetter ? "" : "'s time"}{i < answers.length - 1 ? " ·" : ""}</span>
        {/each}
        {#if !info.higherIsBetter}<span class="text-muted-foreground">(lower is better: under 1× is faster)</span>{/if}
      </p>
    {:else if !hasBenchkit}
      <span class="text-muted-foreground">No {FIXED_HARNESS} measurements yet. Select All harnesses to browse history.</span>
    {:else if allUnmeasured}
      <!-- the empty-rows line below says it once -->
    {:else if yours !== null}
      <span class="text-muted-foreground">No selected configuration has a value for “{metricLabel}” in {family}.</span>
    {:else}
      <span class="text-muted-foreground">Type a quoted number to compare it.</span>
    {/if}
  </div>

  {#if hasBenchkit && allUnmeasured}
    <p class="text-muted-foreground mt-2 text-sm">No selected measurements for {family}.</p>
  {/if}
  {#if comparing}
    <p class="text-muted-foreground mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
      {#each [family, ...compareWith] as name, i (name)}
        <span class="inline-flex items-center gap-1.5"><span class="size-2 rounded-sm {i === 0 ? 'bg-primary' : COMPARE_COLORS[i - 1]}" aria-hidden="true"></span>{name}</span>
      {/each}
      <span>× = {family} ÷ that family</span>
    </p>
  {/if}
  <ul class="mt-2" aria-label="{metricLabel} by hardware class, {family}">
    {#each rows as row (row.key)}
      {@const target = row.config}
      <li class="border-border/60 border-b last:border-b-0">
        {#if target && !comparing}
          <button
            type="button"
            class="hover:bg-muted/50 focus-visible:ring-ring min-h-11 w-full cursor-pointer items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-background {ROW_GRID}"
            aria-label={accessibleName(row)}
            onclick={() => onselect(target.id)}
          >
            {@render rowBody(row)}
          </button>
        {:else}
          <div
            class="min-h-11 w-full items-center {ROW_GRID}"
            aria-label={accessibleName(row)}
            role="group"
          >
            {@render rowBody(row)}
          </div>
        {/if}
      </li>
    {/each}
  </ul>

  <div class="text-muted-foreground mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
    <span>{slotPin ? `${POOL_RULE}, as on the card` : `Mean of the newest recorded ${FIXED_HARNESS} run`}{#if slotPin?.best_with_cells.length}, at each box's best stream count over {[slotPin.conditions.cell, ...slotPin.best_with_cells].join(" and ")}; each stream count replays its own number of sessions{:else if slotPin}, pinned to {slotPin.conditions.cell ?? "one cell"}{/if}{#if policy && !slotPin}, {policy.thinking_measured ? "thinking on" : "thinking off"}{#if policy.conditions?.reasoning_effort}, {policy.conditions.reasoning_effort} reasoning{/if}{/if}. Open a configuration for measurement details.</span>
    {#if !info.higherIsBetter}<span>Lower is better.</span>{/if}
    <Button
      variant="ghost"
      size="sm"
      class="text-foreground ml-auto"
      aria-expanded={showAll}
      aria-controls="results-all-configs"
      onclick={() => (showAll = !showAll)}
    >
      {showAll ? "Hide" : "Show"} all {totalPoints} configs
      <ChevronDown data-icon="inline-end" class="transition-transform group-aria-expanded/button:rotate-180" />
    </Button>
  </div>

  {#if showAll}
    <div id="results-all-configs" class="mt-3 border-t pt-3">
      <CompareStrip {data} filters={stripFilters} {points} {lanes} {families} {onchange} {onselect} embedded {domainMax} plotGrid={ROW_GRID} plotCell={TRACK_CELL} />
    </div>
  {/if}
</section>
