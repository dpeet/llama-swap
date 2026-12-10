<script lang="ts">
  // The speed card: boxes down, the catalog's card slots across, one number pooled over passes per cell (lib/speedCard.ts).
  import { formatNumber, formatRatio, type CardPin } from "../../lib/results";
  import { plainText } from "../../lib/resultsCompare";
  import { CAPPED_SHARE, POOL_RULE, metricDisplay, passList, passSummary, streamCount, type CardCell, type SpeedCard, type StreamTotal } from "../../lib/speedCard";
  import Md from "./Md.svelte";

  interface Props {
    card: SpeedCard;
    onselect: (configId: string) => void;
  }
  let { card, onselect }: Props = $props();

  let lead = $derived(card.rows[0]);
  // Caveats are footnoted once under the card; a box carries only their marks.
  let footnotes = $derived.by(() => {
    const seen = new Map<string, { mark: string; text_md: string }>();
    for (const row of card.rows) for (const c of row.caveats) if (!seen.has(c.id)) seen.set(c.id, c);
    return [...seen.values()];
  });
  let anyCapped = $derived(card.rows.some((r) => r.cells.some((c) => c.details.some((d) => d.metric === CAPPED_SHARE))));
  let anyColdUnverified = $derived(card.rows.some((r) => r.cells.some((c) => c.coldUnverified)));

  // Slots that pick each box's best stream count need a word on what differs between the counts.
  let bestPin = $derived(card.slots.find((s) => s.pin.best_with_cells.length > 0)?.pin ?? null);
  const cellsOf = (pin: CardPin) => [pin.conditions.cell, ...pin.best_with_cells].join(" and ");
  const bestNote = (pin: CardPin) =>
    `${pin.label}: each box at the stream count with its highest total, over ${cellsOf(pin)}. Each stream count replays its own number of sessions, so this compares capacity, not the same work. A count within 10% of the best is marked a tie, because two runs of one box can differ by that much.`;
  /** What the number rests on, for the cell's hover: its passes, or every stream count it was picked from. */
  function cellTitle(cell: CardCell): string | undefined {
    if (!cell.read) return undefined;
    const { scale } = metricDisplay(cell.pin.metric, cell.unit);
    if (cell.streams === null) return passList(cell.read, scale);
    const lines = cell.streamTotals.map((t) => {
      const sessions = t.sessions === null ? "" : `, ${t.sessions} session${t.sessions === 1 ? "" : "s"}`;
      return `${streamCount(t.streams)}: ${formatNumber(t.value, 1)} ${cell.unit} (${t.measurement.conditions.cell}${sessions}), ${passList(t, scale)}`;
    });
    return [...lines, "Each stream count replays its own number of sessions."].join("\n");
  }
  /** The counts the best total beat, shown in the cell because a hover doesn't exist on a phone. */
  function otherCount(t: StreamTotal, unit: string): string {
    const miss = t.missShare ? `, ${formatNumber(t.missShare * 100, 0)}% cache misses` : "";
    return `${formatNumber(t.value, metricDisplay("", unit).precision)} at ${streamCount(t.streams)}${t.tie ? " (tie)" : ""}${miss}`;
  }

  // A long caveat collapses to its first sentence, so one build's history doesn't bury the other footnotes.
  const LONG_CAVEAT = 320;
  function splitCaveat(text: string): { head: string; rest: string } {
    const head = text.length > LONG_CAVEAT ? /^(\*\*.+?\*\*|.+?[.:](?=\s))/.exec(text)?.[0] : undefined;
    return head === undefined ? { head: text, rest: "" } : { head, rest: text.slice(head.length).trim() };
  }

  // One grid for the header and every box: a name column, then one column per slot. Below 56rem each box
  // stacks and every cell names its own slot, so the header row disappears.
  const COLS = "@min-[56rem]:grid-cols-[minmax(10rem,13rem)_repeat(var(--slots),minmax(0,1fr))]";
</script>

<section class="@container mb-4 rounded-lg border p-3 sm:p-4" aria-label="Speed card, {card.family}" style:--slots={card.slots.length}>
  <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
    <h2 class="text-base font-semibold">Speed card <span class="text-muted-foreground font-normal">· {card.family}</span></h2>
    <p class="text-muted-foreground max-w-prose text-xs">{POOL_RULE}. Bar and × show speed against {lead?.label}: longer and above 1× is faster.</p>
  </div>

  <div class="text-muted-foreground mt-3 hidden gap-x-3 border-b pb-1.5 text-xs @min-[56rem]:grid {COLS}" role="presentation">
    <span>Box and build</span>
    {#each card.slots as { slot, pin } (slot)}
      <span class="min-w-0" title={pin.best_with_cells.length > 0 ? bestNote(pin) : undefined}>
        <span class="text-foreground block font-medium">{pin.label}</span>
        {pin.better === "higher" ? "higher is better" : "lower is better"}
      </span>
    {/each}
  </div>

  <ul>
    {#each card.rows as row (row.key)}
      {@const config = row.config}
      <li class="border-border/60 grid gap-x-3 gap-y-3 border-b py-3 last:border-b-0 grid-cols-2 {COLS}">
        <div class="col-span-2 min-w-0 @min-[56rem]:col-span-1">
          <div class="flex items-baseline gap-1.5">
            <span class="text-sm font-semibold">{row.label}</span>
            {#each row.caveats as c (c.id)}<sup class="text-muted-foreground text-[11px]" title={plainText(c.text_md)}>{c.mark}</sup>{/each}
            {#if row.host}<span class="text-muted-foreground truncate text-xs">{row.host.label}</span>{/if}
          </div>
          {#if config}
            <button
              type="button"
              class="text-muted-foreground hover:text-foreground focus-visible:ring-ring line-clamp-2 max-w-full cursor-pointer rounded-sm text-left text-xs outline-none hover:underline focus-visible:ring-2"
              title="{plainText(config.label)}. Open its measurements."
              onclick={() => onselect(config.id)}
            >
              <Md inline text={config.label} />
            </button>
          {:else}
            <div class="text-muted-foreground text-xs">no build selected</div>
          {/if}
        </div>

        {#each row.cells as cell (cell.slot)}
          <div class="min-w-0" data-slot={cell.slot} title={cellTitle(cell)}>
            <div class="text-muted-foreground text-xs @min-[56rem]:hidden">{cell.pin.label}</div>
            {#if cell.read}
              <div class="flex flex-wrap items-baseline gap-x-1 tabular-nums">
                <span class="text-lg leading-tight font-semibold" data-value-num>{cell.text}</span>
                <span class="text-muted-foreground text-xs">{cell.unit}</span>
                {#if cell.streams !== null}<span class="text-xs whitespace-nowrap">at {streamCount(cell.streams)}</span>{/if}
              </div>
              <div class="bg-muted mt-1 h-1.5 rounded-full" aria-hidden="true">
                <div class="bg-primary h-full rounded-full" style:width="{Math.max(2, (cell.bar ?? 0) * 100)}%"></div>
              </div>
              <div class="text-muted-foreground mt-1 flex flex-wrap items-baseline gap-x-2 text-xs tabular-nums">
                <span class="whitespace-nowrap">{passSummary(cell.read, cell.unit, cell.pin.metric)}</span>
                {#if cell.read.dates}<span>passes from {cell.read.dates[0]} to {cell.read.dates[1]}</span>{/if}
                {#if row !== lead && cell.speedVsLead !== null}
                  <span class="text-foreground font-medium">{formatRatio(cell.speedVsLead)} {lead.label}{cell.leadStreams === null ? "" : ` at ${streamCount(cell.leadStreams)}`}</span>
                {/if}
                {#if cell.streamTotals.length === 1}<span title="This box has no run at another stream count yet, so this is not a best of several.">only count measured</span>{/if}
                {#each cell.details as d (d.metric)}<span>{d.label} {d.text}</span>{/each}
                {#each cell.streamTotals.filter((t) => t.streams !== cell.streams) as t (t.streams)}<span>{otherCount(t, cell.unit)}</span>{/each}
                {#if cell.coldUnverified}<span title="At least one pass ran without a check that the cache was cold.">cold unverified</span>{/if}
              </div>
            {:else if cell.blank}
              <div class="text-muted-foreground text-sm">{cell.blank}</div>
            {:else}
              <div class="text-muted-foreground text-sm">not measured</div>
              {#if row.newestDate}<div class="text-muted-foreground mt-0.5 text-xs">newest row <span class="whitespace-nowrap">{row.newestDate}</span></div>{/if}
            {/if}
          </div>
        {/each}
      </li>
    {/each}
  </ul>

  {#if footnotes.length > 0 || anyColdUnverified || anyCapped || bestPin}
    <ul class="text-muted-foreground mt-2 space-y-0.5 text-xs">
      {#if bestPin}<li>{bestNote(bestPin)}</li>{/if}
      {#each footnotes as c (c.mark + c.text_md)}
        {@const text = splitCaveat(c.text_md)}
        <li>
          {#if text.rest}
            <details>
              <summary class="hover:text-foreground cursor-pointer list-none"><sup>{c.mark}</sup> <Md inline text={text.head} /> <span class="underline">more</span></summary>
              <Md inline text={text.rest} />
            </details>
          {:else}
            <sup>{c.mark}</sup> <Md inline text={text.head} />
          {/if}
        </li>
      {/each}
      {#if anyCapped}<li>Capped turns: replies that used the whole output limit, still thinking or in the middle of a tool call. They are timed, so they lengthen replay time, and nearly all are also graded wrong.</li>{/if}
      {#if anyColdUnverified}<li>Cold unverified: at least one pass behind the number ran without a check that the cache was cold.</li>{/if}
    </ul>
  {/if}
</section>
