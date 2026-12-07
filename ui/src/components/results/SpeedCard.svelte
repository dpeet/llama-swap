<script lang="ts">
  // The speed card: boxes down, the catalog's card slots across, one median number per cell (lib/speedCard.ts).
  import { formatRatio } from "../../lib/results";
  import { plainText } from "../../lib/resultsCompare";
  import type { SpeedCard } from "../../lib/speedCard";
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
  let anyColdUnverified = $derived(card.rows.some((r) => r.cells.some((c) => c.coldUnverified)));

  // One grid for the header and every box: a name column, then one column per slot. Below 56rem each box
  // stacks and every cell names its own slot, so the header row disappears.
  const COLS = "@min-[56rem]:grid-cols-[minmax(10rem,13rem)_repeat(var(--slots),minmax(0,1fr))]";
</script>

<section class="@container mb-4 rounded-lg border p-3 sm:p-4" aria-label="Speed card, {card.family}" style:--slots={card.slots.length}>
  <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
    <h2 class="text-base font-semibold">Speed card <span class="text-muted-foreground font-normal">· {card.family}</span></h2>
    <p class="text-muted-foreground text-xs">Median of each box's recorded runs on one pinned benchkit cell. Bar and × show speed against {lead?.label}: longer and above 1× is faster.</p>
  </div>

  <div class="text-muted-foreground mt-3 hidden gap-x-3 border-b pb-1.5 text-xs @min-[56rem]:grid {COLS}" role="presentation">
    <span>Box and build</span>
    {#each card.slots as { slot, pin } (slot)}
      <span class="min-w-0">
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
              class="text-muted-foreground hover:text-foreground focus-visible:ring-ring block max-w-full cursor-pointer truncate rounded-sm text-left text-xs outline-none hover:underline focus-visible:ring-2"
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
          <div class="min-w-0" data-slot={cell.slot}>
            <div class="text-muted-foreground text-xs @min-[56rem]:hidden">{cell.pin.label}</div>
            {#if cell.value !== null}
              <div class="flex items-baseline gap-1 tabular-nums">
                <span class="text-lg leading-tight font-semibold" data-value-num>{cell.text}</span>
                <span class="text-muted-foreground text-xs">{cell.unit}</span>
                {#if cell.n !== null}<span class="text-muted-foreground ml-auto text-xs" title="runs the median rests on">n={cell.n}</span>{/if}
              </div>
              <div class="bg-muted mt-1 h-1.5 rounded-full" aria-hidden="true">
                <div class="bg-primary h-full rounded-full" style:width="{Math.max(2, (cell.bar ?? 0) * 100)}%"></div>
              </div>
              <div class="text-muted-foreground mt-1 flex flex-wrap items-baseline gap-x-2 text-xs tabular-nums">
                {#if row !== lead && cell.speedVsLead !== null}
                  <span class="text-foreground font-medium">{formatRatio(cell.speedVsLead)} {lead.label}</span>
                {/if}
                {#each cell.details as d (d.metric)}<span>{d.label} {d.text}</span>{/each}
                {#if cell.coldUnverified}<span title="This engine has no verified cold-cache method; each request carried a random nonce.">cold unverified</span>{/if}
              </div>
            {:else}
              <div class="text-muted-foreground text-sm">not measured</div>
              {#if row.newestDate}<div class="text-muted-foreground mt-0.5 text-xs">newest row {row.newestDate}</div>{/if}
            {/if}
          </div>
        {/each}
      </li>
    {/each}
  </ul>

  {#if footnotes.length > 0 || anyColdUnverified}
    <ul class="text-muted-foreground mt-2 space-y-0.5 text-xs">
      {#each footnotes as c (c.mark + c.text_md)}
        <li><sup>{c.mark}</sup> <Md inline text={c.text_md} /></li>
      {/each}
      {#if anyColdUnverified}<li>Cold unverified: the engine cannot prove a cold cache, so each cold request started with a random nonce.</li>{/if}
    </ul>
  {/if}
</section>
