<script lang="ts">
  import Tag from "../Tag.svelte";

  interface Props {
    status: string;
    title?: string;
  }

  let { status, title }: Props = $props();

  // Lifecycle metadata describes support, not current residency or benchmark selection.
  const tones: Record<string, string> = {
    default: "bg-success/15 text-teal-800 dark:text-emerald-300",
    available: "dark:text-foreground/75",
    historical: "dark:text-foreground/75",
  };
</script>

<span {title}><Tag class="whitespace-nowrap {tones[status] ?? ''}">{status}</Tag></span>
