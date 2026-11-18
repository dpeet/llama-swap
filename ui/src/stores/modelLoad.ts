import { writable } from "svelte/store";
import { BringupError, loadModel, unloadSingleModel } from "./api";
import type { Model } from "../lib/types";

export const pendingLoads = writable<Record<string, boolean>>({});
// loadErrors holds the last failed load's message per model id, shown in the
// model's row until the next load attempt.
export const loadErrors = writable<Record<string, string>>({});
const loadControllers = new Map<string, AbortController>();

function setLoadError(id: string, message: string | null): void {
  loadErrors.update((errors) => {
    const next = { ...errors };
    if (message === null) delete next[id];
    else next[id] = message;
    return next;
  });
}

export async function handleLoadModel(id: string): Promise<void> {
  if (isPending(id)) return;

  const controller = new AbortController();
  loadControllers.set(id, controller);
  pendingLoads.update((p) => ({ ...p, [id]: true }));
  setLoadError(id, null);
  try {
    await loadModel(id, controller.signal);
  } catch (e) {
    console.error(e);
    const code = e instanceof BringupError && e.code ? `${e.code}: ` : "";
    setLoadError(id, `Load failed: ${code}${e instanceof Error ? e.message : String(e)}`);
  } finally {
    loadControllers.delete(id);
    pendingLoads.update((p) => {
      const next = { ...p };
      delete next[id];
      return next;
    });
  }
}

export function cancelLoad(id: string): void {
  loadControllers.get(id)?.abort();
}

export function isPending(id: string): boolean {
  let val = false;
  pendingLoads.subscribe((p) => (val = !!p[id]))();
  return val;
}

export function onToggleLoad(m: Model): void {
  const loading = m.state === "starting" || (m.state === "stopped" && isPending(m.id));
  if (loading) {
    // Cancel a load in progress. Aborting the client request alone does not stop
    // the swap — FIFO.OnCancel deliberately leaves a sole-waiter swap running —
    // so also call the unload API, which actually stops the (multi-minute)
    // starting process and releases the resident model it was evicting.
    cancelLoad(m.id);
    void unloadSingleModel(m.id);
  } else if (m.state === "stopped") {
    void handleLoadModel(m.id);
  } else if (m.state === "ready") {
    void unloadSingleModel(m.id);
  }
}

// loadingPercent is the reported loading progress as a whole percentage, or
// undefined when the model is not starting or its upstream reports none. It
// rounds down so a load that is not finished never shows 100%.
export function loadingPercent(m: Model | undefined): number | undefined {
  if (m?.state !== "starting" || m.loadingProgress === undefined) return undefined;
  return Math.floor(Math.min(Math.max(m.loadingProgress, 0), 1) * 100);
}

// loadingMessage is the upstream's reported loading step while starting.
export function loadingMessage(m: Model | undefined): string {
  return m?.state === "starting" ? (m.loadingMessage ?? "") : "";
}

export function statusDotColor(m: Model | undefined): string {
  if (!m) return "bg-muted-foreground/40";
  if (m.state === "ready") return "bg-success";
  if (m.state === "starting" || m.state === "stopping") return "bg-warning";
  return "bg-muted-foreground/40";
}
