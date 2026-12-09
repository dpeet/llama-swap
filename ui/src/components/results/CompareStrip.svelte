<script lang="ts">
  import { formatMeasurement, formatNumber, formatRatio, metricInfo, type ResultsData } from "../../lib/results";
  import { metricDisplay, streamCount } from "../../lib/speedCard";
  import {
    COMPARE_METRIC_LABELS,
    COMPARE_METRICS,
    compareRatios,
    parseYours,
    siteMark,
    type CompareMetric,
    type ComparePoint,
    type CompareRatio,
    type ResultsFilters,
  } from "../../lib/resultsFilters";
  import { COMPARE_COLORS, niceMax, plainText, type CompareLane } from "../../lib/resultsCompare";
  import { Input } from "$lib/components/ui/input/index.js";
  import * as Select from "$lib/components/ui/select/index.js";

  interface Props {
    data: ResultsData;
    filters: ResultsFilters;
    points: ComparePoint[];
    /** One lane per family on one scale (HostCompare with compare families); `points` is the single lane otherwise. */
    lanes?: CompareLane[];
    families: string[];
    onchange: (patch: Partial<ResultsFilters>) => void;
    onselect: (configId: string) => void;
    /** Under HostCompare's "show all configs": no controls or ratio line of its own, because the rows above carry them. */
    embedded?: boolean;
    /** The points were read under a speed-card pin, so each value is a median, at its own stream count if the slot picks one. */
    pinned?: boolean;
    /** The x-scale end, when a parent shares one with its own marks (HostCompare's rows). */
    domainMax?: number;
    /** A grid wrapper and the cell the plot sits in, so the plot spans the same x range as the parent's bar track. */
    plotGrid?: string;
    plotCell?: string;
  }

  let {
    data,
    filters,
    points,
    lanes,
    families,
    onchange,
    onselect,
    embedded = false,
    pinned = false,
    domainMax: sharedDomainMax,
    plotGrid = "",
    plotCell = "",
  }: Props = $props();

  const ALL = "__all__";
  let info = $derived(metricInfo(filters.compareMetric));
  let display = $derived(metricDisplay(filters.compareMetric, info.unit));
  let yours = $derived(parseYours(filters.yours, info.unit));
  let ratios = $derived(compareRatios(points, yours));
  let allPoints = $derived(lanes ? lanes.flatMap((l) => l.points) : points);
  // The legend names only what is plotted, across every lane.
  let plotted = $derived({
    reference: allPoints.some((p) => p.referenceLabel !== undefined),
    otherDgx: allPoints.some((p) => siteMark(p.site) === "dgx" && !p.referenceLabel),
    rg: allPoints.some((p) => p.site === "rg"),
    pace: allPoints.some((p) => siteMark(p.site) === "pace"),
    other: allPoints.some((p) => siteMark(p.site) === "other"),
  });

  /** The diamond for a PACE or other-site point, centred on (cx, cy) with half-diagonal h. */
  function diamond(cx: number, cy: number, h: number): string {
    return `${cx},${cy - h} ${cx + h},${cy} ${cx},${cy + h} ${cx - h},${cy}`;
  }

  // RG marks use chart tokens, because amber equalled the primary reference fill under the Amber theme. chart-3 (navy)
  // light and chart-4 (purple) dark, because no theme's primary is either; the
  // nearest is violet-dark's, where square-vs-circle still tells them apart.
  const RG_FILL = "fill-chart-3 dark:fill-chart-4";
  const RG_SWATCH = "bg-chart-3 dark:bg-chart-4";

  function ratioName(r: CompareRatio): string {
    const config = r.point.config;
    if (r.kind === "reference") return r.point.referenceLabel ?? plainText(config.label);
    const gpu = data.hosts[config.host]?.gpu ?? config.host;
    return `${gpu} ${config.matrix_id ?? config.label}`;
  }

  // ---- Geometry: plain SVG in CSS pixels (bind:clientWidth), so labels stay
  // legible at 390 px instead of shrinking with a fixed viewBox.
  let width = $state(640);
  // Embedded, the plot spans the parent's bar track edge to edge, so x matches the bars.
  let PAD_X = $derived(embedded ? 0 : 14);
  const DOT_R = 5;
  const PROD_R = 7;
  const ROW_STEP = 12;
  const LABEL_LINE = 12;
  const AXIS_GAP = 10;
  const AXIS_H = 22;

  let domainMax = $derived(sharedDomainMax ?? niceMax(Math.max(...allPoints.map((p) => p.value), yours ?? 0) * 1.04));
  let plotW = $derived(Math.max(width - PAD_X * 2, 100));
  const x = (value: number) => PAD_X + (value / domainMax) * plotW;

  // A beeswarm-lite: each dot takes the lowest row where it doesn't overlap the
  // previous dot on that row, so near-equal configs stack instead of hiding.
  function placeDots(pts: ComparePoint[]) {
    const rowEnds: number[] = [];
    return pts.map((point) => {
      const px = x(point.value);
      const r = point.referenceLabel ? PROD_R : DOT_R;
      let row = rowEnds.findIndex((end) => px - end >= 2 * DOT_R + 2);
      if (row === -1) row = rowEnds.length;
      rowEnds[row] = px + (r - DOT_R);
      return { point, px, row, r };
    });
  }

  // Value labels for the highlighted dots sit above the tallest stack under the label's own width, so no dot
  // covers them; a label that would overlap an earlier one moves up a line at a time (its lane).
  // A range keeps both ends; anything else prints the plotted value.
  const labelText = (p: ComparePoint) =>
    p.measurement.range
      ? formatMeasurement(p.measurement, { precision: display.precision })
      : `${p.measurement.approx ? "~" : ""}${formatNumber(p.value * display.scale, display.precision)}`;
  const labelWidth = (text: string) => text.length * 6.5 + 4; // 11px tabular digits run ~6.3px each
  function placeLabels(placed: ReturnType<typeof placeDots>, nearestRg: ComparePoint | null) {
    const out: { point: ComparePoint; px: number; text: string; lane: number; rise: number; left: number; right: number }[] = [];
    for (const { point, px } of placed) {
      if (!(point.referenceLabel || point === nearestRg)) continue;
      const text = labelText(point);
      const w = labelWidth(text);
      const anchor = anchorFor(px);
      const left = anchor === "start" ? px : anchor === "end" ? px - w : px - w / 2;
      const right = left + w;
      const under = placed.filter((q) => q.px + q.r >= left && q.px - q.r <= right);
      // how far above the baseline the tallest mark under the label reaches
      const rise = Math.max(0, ...under.map((q) => q.row * ROW_STEP + DOT_R + q.r));
      let lane = 0;
      const lift = (o: { rise: number; lane: number }) => o.rise + o.lane * LABEL_LINE;
      while (out.some((o) => o.left < right && left < o.right && Math.abs(lift(o) - lift({ rise, lane })) < LABEL_LINE)) lane++;
      out.push({ point, px, text, lane, rise, left, right });
    }
    return out;
  }

  // One entry per lane (a single, unnamed one without compare families), stacked top to bottom on one scale. Each
  // lane has 34 px above its dots for one value label line over the tallest stack (the first lane's also holds the
  // "yours" label; the others' keeps a lane name below 30rem clear of the value labels).
  const LANE_GAP = 6;
  let laneLayouts = $derived.by(() => {
    const source = lanes ?? [{ family: "", points }];
    let top = 0;
    return source.map((lane, i) => {
      const placed = placeDots(lane.points);
      const nearestRg = compareRatios(lane.points, yours).find((r) => r.kind === "nearest-rg")?.point ?? null;
      const labels = placeLabels(placed, nearestRg);
      const rows = Math.max(1, ...placed.map((p) => p.row + 1));
      const head = 34 + Math.max(0, ...labels.map((l) => l.rise + l.lane * LABEL_LINE - rows * ROW_STEP));
      const baseY = top + head + rows * ROW_STEP;
      const layout = { family: lane.family, color: i === 0 ? "bg-primary" : COMPARE_COLORS[i - 1], placed, nearestRg, labels, top, baseY };
      top = baseY + LANE_GAP;
      return layout;
    });
  });
  let baseY = $derived(laneLayouts[laneLayouts.length - 1].baseY);
  let axisY = $derived(baseY + AXIS_GAP);
  let height = $derived(axisY + AXIS_H);
  let ticks = $derived([0, domainMax / 2, domainMax]);
  const tickPrecision = (tick: number) => (tick >= 10 || tick === 0 ? 0 : tick >= 1 ? 1 : 2);

  function dotY(row: number, laneBaseY: number): number {
    return laneBaseY - row * ROW_STEP - DOT_R;
  }

  function anchorFor(px: number): "start" | "middle" | "end" {
    if (px < 60) return "start";
    if (px > width - 60) return "end";
    return "middle";
  }

  function pointTitle(p: ComparePoint): string {
    const host = data.hosts[p.config.host]?.label ?? p.config.host;
    return `${plainText(p.config.label)} · ${host}\n${labelText(p)} ${display.unit}${p.streams === null ? "" : ` at ${streamCount(p.streams)}`} (${pinned ? "median" : "mean"} of ${formatMeasurement(p.measurement)}${display.scale === 1 ? "" : ` ${info.unit}`})`;
  }

  function onDotKey(event: KeyboardEvent, id: string): void {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onselect(id);
    }
  }
</script>

<section class={embedded ? "" : "rounded-lg border p-3 sm:p-4"} aria-label={embedded ? "Every config" : "Compare a number"}>
  {#if !embedded}
  <div class="flex flex-wrap items-end gap-3">
    <div class="space-y-1">
      <label class="text-muted-foreground text-xs" for="results-compare-metric">Metric</label>
      <Select.Root
        type="single"
        value={filters.compareMetric}
        onValueChange={(v) => v && onchange({ compareMetric: v as CompareMetric })}
      >
        <Select.Trigger id="results-compare-metric" class="w-44">{COMPARE_METRIC_LABELS[filters.compareMetric]}</Select.Trigger>
        <Select.Content>
          {#each COMPARE_METRICS as metric (metric)}
            <Select.Item value={metric}>{COMPARE_METRIC_LABELS[metric]}</Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
    </div>
    <div class="space-y-1">
      <label class="text-muted-foreground text-xs" for="results-compare-family">Model family</label>
      <Select.Root
        type="single"
        value={filters.family === "" ? ALL : filters.family}
        onValueChange={(v) => v && onchange({ family: v === ALL ? "" : v })}
      >
        <Select.Trigger id="results-compare-family" class="w-36">{filters.family === "" ? "All families" : filters.family}</Select.Trigger>
        <Select.Content>
          <Select.Item value={ALL}>All families</Select.Item>
          {#each families as family (family)}
            <Select.Item value={family}>{family}</Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
    </div>
    <div class="space-y-1">
      <label class="text-muted-foreground text-xs" for="results-yours">Your number</label>
      <div class="flex items-center gap-1.5">
        <Input
          id="results-yours"
          class="w-28"
          inputmode="decimal"
          autocomplete="off"
          placeholder="e.g. 150"
          value={filters.yours}
          oninput={(e) => onchange({ yours: e.currentTarget.value })}
          aria-invalid={filters.yours.trim() !== "" && yours === null}
        />
        <span class="text-muted-foreground text-xs">{info.unit}</span>
      </div>
    </div>
  </div>

  <div class="mt-3 min-h-6 text-sm" aria-live="polite">
    {#if filters.yours.trim() !== "" && yours === null}
      <span class="text-destructive">Type a positive number, like 150 or 1,200.</span>
    {:else if yours !== null && ratios.length > 0}
      <!-- Gap, not separator glyphs, because Svelte trims a span's edge spaces and long chips wrap. -->
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span class="text-muted-foreground">{formatNumber(yours)} {info.unit} is</span>
        {#each ratios as r (r.point.config.id + r.kind)}
          <button
            type="button"
            class="hover:bg-muted cursor-pointer rounded px-0.5 text-left font-semibold"
            onclick={() => onselect(r.point.config.id)}
            title="Open {r.point.config.label}"
          >
            {formatRatio(r.ratio)} {ratioName(r)}
          </button>
        {/each}
        {#if !info.higherIsBetter}<span class="text-muted-foreground">(lower is better)</span>{/if}
      </div>
    {:else if yours !== null}
      <span class="text-muted-foreground">No configuration has a comparable measurement for this family and metric.</span>
    {:else}
      <span class="text-muted-foreground">Type a quoted number to compare it with selected references.</span>
    {/if}
  </div>
  {/if}

  <div class="mt-2 {plotGrid}">
    {#if lanes && allPoints.length > 0}
      <!-- the lane names, centred on each lane's band, in the grid's left column -->
      <div class="relative col-start-1 hidden pr-3 @min-[30rem]:block" style:height="{height}px">
        {#each laneLayouts as lane (lane.family)}
          <div class="absolute inset-x-0 flex -translate-y-1/2 items-center gap-1.5 pr-3 text-sm" style:top="{(lane.top + lane.baseY) / 2}px">
            <span class="size-2 shrink-0 rounded-sm {lane.color}" aria-hidden="true"></span><span class="truncate" title={lane.family}>{lane.family}</span>
          </div>
        {/each}
      </div>
    {/if}
    <div class="w-full min-w-0 {lanes ? 'relative' : ''} {plotCell}" bind:clientWidth={width}>
    {#if allPoints.length === 0}
      <p class="text-muted-foreground py-6 text-center text-sm">
        No config has a {COMPARE_METRIC_LABELS[filters.compareMetric].toLowerCase()} measurement under these filters.
      </p>
    {:else}
      <svg {width} {height} viewBox="0 0 {width} {height}" class="block overflow-visible" role="img" aria-label="{info.label} by config">
        <!-- axis -->
        <line x1={PAD_X} y1={axisY} x2={PAD_X + plotW} y2={axisY} stroke="currentColor" opacity="0.25" />
        {#each ticks as tick, i (i)}
          <line x1={x(tick)} y1={axisY} x2={x(tick)} y2={axisY + 4} stroke="currentColor" opacity="0.4" />
          <text
            x={x(tick)}
            y={axisY + 16}
            font-size="11"
            fill="currentColor"
            opacity="0.7"
            text-anchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}
          >
            {formatNumber(tick * display.scale, tickPrecision(tick * display.scale))}{i === ticks.length - 1 ? ` ${display.unit}` : ""}
          </text>
        {/each}

        <!-- the typed number -->
        {#if yours !== null}
          <line x1={x(yours)} y1={14} x2={x(yours)} y2={axisY} stroke="currentColor" stroke-width="1.5" class="text-foreground" />
          <text x={x(yours)} y={11} font-size="11" font-weight="600" fill="currentColor" text-anchor={anchorFor(x(yours))}>
            yours {formatNumber(yours)}
          </text>
        {/if}

        {#each laneLayouts as lane (lane.family)}
        {#each lane.placed as { point, px, row, r } (point.config.id)}
          {@const cy = dotY(row, lane.baseY)}
          <g
            role="button"
            tabindex="0"
            aria-label="{plainText(point.config.label)}, {labelText(point)} {display.unit}{point.streams === null ? '' : ` at ${streamCount(point.streams)}`}"
            class="group cursor-pointer outline-none"
            onclick={() => onselect(point.config.id)}
            onkeydown={(e) => onDotKey(e, point.config.id)}
          >
            <title>{pointTitle(point)}</title>
            <!-- keyboard focus ring, 3 px outside the mark in its own shape -->
            {#if point.site === "rg"}
              <rect
                x={px - DOT_R - 3}
                y={cy - DOT_R - 3}
                width={(DOT_R + 3) * 2}
                height={(DOT_R + 3) * 2}
                fill="none"
                stroke="var(--ring)"
                stroke-width="2"
                class="opacity-0 group-focus-visible:opacity-100"
              />
            {:else if siteMark(point.site) !== "dgx"}
              <polygon points={diamond(px, cy, DOT_R * 1.4 + 4)} fill="none" stroke="var(--ring)" stroke-width="2" class="opacity-0 group-focus-visible:opacity-100" />
            {:else}
              <circle cx={px} {cy} r={r + 3} fill="none" stroke="var(--ring)" stroke-width="2" class="opacity-0 group-focus-visible:opacity-100" />
            {/if}
            {#if point.site === "rg"}
              <rect
                x={px - DOT_R}
                y={cy - DOT_R}
                width={DOT_R * 2}
                height={DOT_R * 2}
                class={point.referenceLabel ? "fill-primary" : RG_FILL}
                stroke={point === lane.nearestRg ? "currentColor" : "none"}
                stroke-width="1.5"
              />
            {:else if siteMark(point.site) !== "dgx"}
              <!-- PACE or another site: a diamond (half-diagonal 1.4x the dot radius for a similar area), filled when it is a selected reference -->
              <polygon
                points={diamond(px, cy, DOT_R * 1.4)}
                fill={point.referenceLabel ? "var(--primary)" : "none"}
                stroke={point.referenceLabel ? "var(--background)" : "currentColor"}
                stroke-width="1.5"
                class={point.referenceLabel ? "" : "text-foreground"}
              />
            {:else if point.referenceLabel}
              <circle cx={px} {cy} {r} fill="var(--primary)" stroke="var(--background)" stroke-width="1.5" />
            {:else}
              <circle cx={px} {cy} r={DOT_R} fill="none" stroke="currentColor" stroke-width="1.5" class="text-muted-foreground" />
            {/if}
            <!-- the hit area: one beeswarm cell (a dot's spacing by the row pitch), so neighbours' targets never overlap -->
            <rect x={px - DOT_R - 1} y={cy - ROW_STEP / 2} width={2 * DOT_R + 2} height={ROW_STEP} fill="transparent" />
          </g>
        {/each}
        {/each}

        <!-- value labels last, with a background halo, so no mark paints over them -->
        {#each laneLayouts as laneLayout (laneLayout.family)}
        {#each laneLayout.labels as { point, px, text, lane, rise } (point.config.id)}
          <text
            x={px}
            y={laneLayout.baseY - rise - 4 - lane * LABEL_LINE}
            font-size="11"
            font-weight={point.referenceLabel ? "600" : "400"}
            fill="currentColor"
            stroke="var(--background)"
            stroke-width="3"
            stroke-linejoin="round"
            paint-order="stroke"
            text-anchor={anchorFor(px)}
            class="pointer-events-none {point.referenceLabel ? 'text-foreground' : 'text-muted-foreground'}"
            aria-hidden="true"
          >
            {text}
          </text>
        {/each}
        {/each}
      </svg>
      {#if lanes}
        <!-- Lane names below 30rem sit over the plot's top-left, because the left column only exists from 30rem. -->
        {#each laneLayouts as lane (lane.family)}
          <div class="text-muted-foreground pointer-events-none absolute left-0 flex items-center gap-1.5 text-xs @min-[30rem]:hidden" style:top="{lane.top}px">
            <span class="size-2 rounded-sm {lane.color}" aria-hidden="true"></span>{lane.family}
          </div>
        {/each}
      {/if}
    {/if}
  </div></div>

  <div class="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
    {#if plotted.reference}
      <span class="inline-flex items-center gap-1.5"><span class="bg-primary inline-block size-2.5 rounded-full"></span>selected reference</span>
    {/if}
    {#if plotted.otherDgx}
      <span class="inline-flex items-center gap-1.5"><span class="inline-block size-2.5 rounded-full border-[1.5px] border-current"></span>other DGX</span>
    {/if}
    {#if plotted.rg}
      <span class="inline-flex items-center gap-1.5"><span class="inline-block size-2.5 {RG_SWATCH}"></span>RG GPU</span>
    {/if}
    {#if plotted.pace}
      <span class="inline-flex items-center gap-1.5"><span class="inline-block size-2 rotate-45 border-[1.5px] border-current"></span>PACE GPU</span>
    {/if}
    {#if plotted.other}
      <span class="inline-flex items-center gap-1.5"><span class="inline-block size-2 rotate-45 border-[1.5px] border-current"></span>other host</span>
    {/if}
    <span>{allPoints.length} comparable config{allPoints.length === 1 ? "" : "s"}. Tap a dot for details.</span>
  </div>
</section>
