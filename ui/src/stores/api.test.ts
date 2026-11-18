import { get } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  activeProfile,
  activityRevision,
  fetchPlaygroundModels,
  fetchProfiles,
  fetchTailcatStatus,
  getActivity,
  getHardware,
  getRgOverview,
  grabRg,
  releaseRg,
  RgApiError,
  checkPaceEnabled,
  getPaceOverview,
  grabPace,
  paceEnabled,
  PaceApiError,
  releasePace,
  handleAPIEventMessage,
  hasListedModels,
  inFlightRequests,
  inferencePaused,
  inflightRequestEntries,
  models,
  pauseInference,
  playgroundModels,
  profileModels,
  profiles,
  resumeInference,
  selectorModels,
  setActiveProfile,
  pendingProfileSwitch,
  tailcatStatus,
  uiConfig,
  helpAgentEnabled,
  loadModel,
  BringupError,
} from "./api";
import { confirmedRequest, grabErrorOutcome } from "../lib/pace";

afterEach(() => {
  vi.unstubAllGlobals();
  models.set([]);
  playgroundModels.set([]);
  profiles.set([]);
  activeProfile.set(null);
  tailcatStatus.set({ enabled: false, address: "", models: [] });
});

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe("loadModel via router-next", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("posts the bring-up, then polls the returned resource until serving", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(202, { status: "starting", poll: "/v1/bringup/llama-swap/m" }))
      .mockResolvedValueOnce(jsonResponse(202, { status: "starting", poll: "/v1/bringup/llama-swap/m" }))
      .mockResolvedValueOnce(jsonResponse(200, { status: "serving" }));
    vi.stubGlobal("fetch", fetchMock);

    const done = loadModel("m");
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(done).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/router/bringup");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ target: "m" });
    expect(fetchMock.mock.calls[1][0]).toBe("/api/router/bringup/llama-swap/m");
  });

  it("surfaces router-next's error code and message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(503, { error: { code: "memory_admission", message: "llama-swap refused: memory_admission", type: "router_error" } }),
      ),
    );
    const error = await loadModel("m").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BringupError);
    expect(error).toMatchObject({ code: "memory_admission", status: 503, message: "llama-swap refused: memory_admission" });
  });

  it("surfaces the proxy's flat error shape", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(502, { error: "router_unreachable", detail: "dial tcp: refused" })));
    await expect(loadModel("m")).rejects.toMatchObject({ code: "router_unreachable", message: "dial tcp: refused" });
  });

  it("stops polling quietly when aborted", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(202, { status: "starting", poll: "/v1/bringup/llama-swap/m" }));
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();

    const done = loadModel("m", controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await expect(done).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("tailcat api", () => {
  it("fetches status and publishes it for conditional navigation", async () => {
    const status = { enabled: true, address: "tcCaseSensitiveToken", models: ["chat"] };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => status }));

    await expect(fetchTailcatStatus()).resolves.toEqual(status);
    expect(fetch).toHaveBeenCalledWith("/api/tailcat");
    expect(get(tailcatStatus)).toEqual(status);
  });

  it("requests literal Tailcat source-prefix pagination", async () => {
    const page = { data: [], page: 2, limit: 10, total: 0, total_pages: 0 };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => page }));

    await getActivity({ srcPrefix: "tc:", page: 2, limit: 10, sort: "src", order: "asc" });
    expect(fetch).toHaveBeenCalledWith(
      "/api/metrics/activity?page=2&limit=10&sort=src&order=asc&src_prefix=tc%3A"
    );
  });
});

describe("hardware api", () => {
  it("fetches the hardware snapshot", async () => {
    const snapshot = {
      schema_version: 1,
      captured_at: "2026-08-03T12:00:00Z",
      capture: { scope: "inference_host", method: "detected", detector: { name: "llama-swap", version: "246" } },
      architecture: { name: "x86_64" },
      operating_system: { family: "linux", name: "Ubuntu", version: "24.04", kernel: "6.8" },
      environment: { kind: "native", name: null, version: null },
      cpu: { vendor: "AMD", model: "Ryzen", socket_count: 1, physical_core_count: 16, logical_thread_count: 32 },
      memory: { capacity_bytes: 1024 },
      accelerators: [],
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => snapshot }));
    await expect(getHardware()).resolves.toEqual(snapshot);
    expect(fetch).toHaveBeenCalledWith("/api/hardware");
  });

  it("rejects unavailable hardware", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    await expect(getHardware()).rejects.toThrow("Failed to fetch hardware: 503");
  });
});

describe("rg api", () => {
  const jsonResponse = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

  it("fetches the overview", async () => {
    const overview = { nodes: [], holds: [], errors: [] };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(200, overview)));
    await expect(getRgOverview()).resolves.toEqual(overview);
    expect(fetch).toHaveBeenCalledWith("/api/rg/overview", undefined);
  });

  it("posts a grab as JSON", async () => {
    const placed = { status: "placed", job: "1" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(202, placed)));
    const req = { node: "best", family: "flash-next", duration: "2h", caller: "page", mode: "page" } as const;
    await expect(grabRg(req)).resolves.toEqual(placed);
    expect(fetch).toHaveBeenCalledWith("/api/rg/grab", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    });
  });

  it("posts a release with confirm", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(200, { ok: true })));
    await releaseRg("165537");
    expect(fetch).toHaveBeenCalledWith("/api/rg/release", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ job: "165537", confirm: true }),
    });
  });

  it("posts a forced release with force: true, and only when asked", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(200, { ok: true })));
    await releaseRg("165537", true);
    expect(fetch).toHaveBeenCalledWith("/api/rg/release", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ job: "165537", confirm: true, force: true }),
    });
  });

  it("throws the body's detail, keeping the code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse(502, { error: "rg_api_unreachable", detail: "connection refused" })),
    );
    const error = await getRgOverview().catch((e) => e);
    expect(error).toBeInstanceOf(RgApiError);
    expect(error.message).toBe("connection refused");
    expect(error.code).toBe("rg_api_unreachable");
    expect(error.status).toBe(502);
  });

  it("rejects a 200 whose body is not JSON, rather than resolving to null", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected token <"); } }));
    const error = await getRgOverview().catch((e) => e);
    expect(error).toBeInstanceOf(RgApiError);
    expect(error.code).toBe("bad_response");
  });

  it("falls back to the reason, then the error code, then the status", async () => {
    const req = { node: "best", family: "27b", duration: "1h", caller: "page", mode: "page" } as const;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(409, { status: "refused", reason: "refused:NODE_NOT_FREE" })));
    await expect(grabRg(req)).rejects.toThrow("refused:NODE_NOT_FREE");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(404, { error: "rg_api_not_configured" })));
    await expect(getRgOverview()).rejects.toThrow("rg_api_not_configured");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => { throw new Error("not json"); } }));
    await expect(getRgOverview()).rejects.toThrow("RG request failed: 500");
  });
});

describe("pace api", () => {
  const jsonResponse = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
  const post = (body: unknown) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  it("fetches the overview", async () => {
    const overview = { holds: [], errors: [] };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(200, overview)));
    await expect(getPaceOverview()).resolves.toEqual(overview);
    expect(fetch).toHaveBeenCalledWith("/api/pace/overview", undefined);
  });

  it("posts a grab as JSON", async () => {
    const placed = { status: "placed", job: "15001502" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(202, placed)));
    const req = { profile: "nemotron-super-vl-rtxpro", qos: "embers", duration: "2h", caller: "page" } as const;
    await expect(grabPace(req)).resolves.toEqual(placed);
    expect(fetch).toHaveBeenCalledWith("/api/pace/grab", post(req));
  });

  it("posts a release with confirm and no force", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(200, { status: "released" })));
    await releasePace("15001502");
    expect(fetch).toHaveBeenCalledWith("/api/pace/release", post({ job: "15001502", confirm: true }));
  });

  it("surfaces the proxy's 502 and 404 as PaceApiError codes", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(502, { error: "pace_api_unreachable", detail: "connection refused" })));
    const unreachable = await getPaceOverview().catch((e) => e);
    expect(unreachable).toBeInstanceOf(PaceApiError);
    expect(unreachable).toMatchObject({ message: "connection refused", code: "pace_api_unreachable", status: 502 });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(404, { error: "pace_api_not_configured", detail: "LLAMA_SWAP_PACE_API_URL is not set" })));
    const unconfigured = await getPaceOverview().catch((e) => e);
    expect(unconfigured).toMatchObject({ code: "pace_api_not_configured", status: 404 });
  });

  it("falls back to the reason, then the status, and rejects a non-JSON 200", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(409, { status: "refused", reason: "refused:MAINT_ACTIVE" })));
    await expect(grabPace({ profile: "p", qos: "embers", duration: "2h", caller: "page" })).rejects.toThrow("refused:MAINT_ACTIVE");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => { throw new Error("not json"); } }));
    await expect(getPaceOverview()).rejects.toThrow("PACE request failed: 500");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => { throw new SyntaxError("<"); } }));
    await expect(getPaceOverview()).rejects.toMatchObject({ code: "bad_response" });
  });

  it("turns a 409 cost_confirm_required into a quote, and the confirmed resend carries confirm_bananas", async () => {
    const quoteBody = {
      status: "refused",
      reason: "cost_confirm_required",
      detail: "inferno costs 344🍌 for 2h",
      projected_bananas: 344,
      walltime: "2h",
      cap_headroom_bananas: 29514.7,
      floor_headroom_bananas: 34513.9,
      quote: { requested_walltime: "2h", clamped_by: null },
    };
    const req = { profile: "nemotron-super-vl-h200", qos: "inferno", duration: "2h", caller: "page" } as const;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(jsonResponse(409, quoteBody)).mockResolvedValueOnce(jsonResponse(202, { status: "placed", job: "15001530" })));

    const cause = await grabPace(req).catch((e) => e);
    expect(cause).toBeInstanceOf(PaceApiError);
    expect(cause.body).toEqual(quoteBody);
    const outcome = grabErrorOutcome(cause);
    expect(outcome.kind).toBe("confirm");
    if (outcome.kind !== "confirm") return;
    expect(fetch).toHaveBeenNthCalledWith(1, "/api/pace/grab", post(req));

    await grabPace(confirmedRequest(req, outcome.quote));
    expect(fetch).toHaveBeenNthCalledWith(2, "/api/pace/grab", post({ ...req, confirm_bananas: 344 }));
  });
});

describe("pace nav probe", () => {
  afterEach(() => paceEnabled.set(false));

  it("probes /api/pace/health and hides the item only on 404", async () => {
    for (const [status, shown] of [[200, true], [502, true], [503, true], [404, false]] as const) {
      paceEnabled.set(!shown);
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: status < 400, status, json: async () => ({}) }));
      await checkPaceEnabled();
      expect(fetch).toHaveBeenCalledWith("/api/pace/health");
      expect(get(paceEnabled)).toBe(shown);
    }
  });

  it("hides the item when llama-swap itself is unreachable", async () => {
    paceEnabled.set(true);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await checkPaceEnabled();
    expect(get(paceEnabled)).toBe(false);
  });
});

describe("api store event handling", () => {
  it("anchors model uptime to the browser clock on receipt", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-26T12:00:00Z"));
    try {
      handleAPIEventMessage(
        JSON.stringify({
          type: "modelStatus",
          data: JSON.stringify([
            // readySince is an hour in the future, as a server clock that runs
            // ahead would report it; uptimeMs is what the UI counts from.
            { id: "ready", state: "ready", readySince: "2026-09-26T13:00:00Z", uptimeMs: 90_000 },
            { id: "stopped", state: "stopped" },
          ]),
        })
      );
      const byId = Object.fromEntries(get(models).map((m) => [m.id, m]));
      expect(byId.ready.readyAt).toBe(Date.parse("2026-09-26T12:00:00Z") - 90_000);
      expect(byId.stopped.readyAt).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("parses inflight request entries", () => {
    inFlightRequests.set(0);
    inflightRequestEntries.set([]);

    handleAPIEventMessage(
      JSON.stringify({
        type: "inflight",
        data: JSON.stringify({
          operation: "snapshot",
          requests: [
            {
              id: "7",
              timestamp: "2026-07-03T00:00:00Z",
              model: "m1",
              req_path: "/v1/chat/completions",
              method: "POST",
              req_headers: { "User-Agent": "test-agent" },
              remote_ip: "203.0.113.9",
              resp_headers: {},
              resp_bytes: 0,
              elapsed_ms: 125,
              metadata: { source: "test" },
            },
          ],
        }),
      })
    );

    expect(get(inFlightRequests)).toBe(1);
    expect(get(inflightRequestEntries)).toEqual([
      {
        id: "7",
        timestamp: "2026-07-03T00:00:00Z",
        model: "m1",
        req_path: "/v1/chat/completions",
        method: "POST",
        req_headers: { "User-Agent": "test-agent" },
        remote_ip: "203.0.113.9",
        resp_headers: {},
        resp_bytes: 0,
        elapsed_ms: 125,
        client_received_at_ms: expect.any(Number),
        metadata: { source: "test" },
      },
    ]);
  });

  it("upserts and removes inflight entries by id", () => {
    handleAPIEventMessage(JSON.stringify({
      type: "inflight",
      data: JSON.stringify({
        operation: "upsert",
        request: {
          id: "7",
          timestamp: "2026-07-03T00:00:00Z",
          model: "m1",
          req_path: "/v1/chat/completions",
          method: "POST",
          req_headers: {},
          remote_ip: "203.0.113.9",
          resp_headers: { "Content-Type": "text/event-stream" },
          resp_bytes: 42,
          elapsed_ms: 250,
        },
      }),
    }));

    expect(get(inflightRequestEntries)).toHaveLength(1);
    expect(get(inflightRequestEntries)[0].resp_bytes).toBe(42);

    handleAPIEventMessage(JSON.stringify({
      type: "inflight",
      data: JSON.stringify({ operation: "remove", id: "7" }),
    }));
    expect(get(inflightRequestEntries)).toEqual([]);
    expect(get(inFlightRequests)).toBe(0);
  });

  it("parses UI activity configuration", () => {
    handleAPIEventMessage(JSON.stringify({
      type: "uiConfig",
      data: JSON.stringify({ activity: { session_id: ["X-Trace-ID"] } }),
    }));
    expect(get(uiConfig).activity.session_id).toEqual(["X-Trace-ID"]);
    expect(get(helpAgentEnabled)).toBe(true);
  });

  it("hides Help when the config sets helpagent.disable", () => {
    handleAPIEventMessage(JSON.stringify({
      type: "uiConfig",
      data: JSON.stringify({ activity: { session_id: [] }, helpagent: { disable: true } }),
    }));
    expect(get(helpAgentEnabled)).toBe(false);
  });

  it("increments activity revision for activity events", () => {
    activityRevision.set(0);

    handleAPIEventMessage(
      JSON.stringify({
        type: "activity",
        data: JSON.stringify({ id: 42 }),
      })
    );

    expect(get(activityRevision)).toBe(1);
  });

  it("applies profile change events", () => {
    activeProfile.set(null);
    handleAPIEventMessage(JSON.stringify({
      type: "profileChanged",
      data: JSON.stringify({ active: "coding" }),
    }));
    expect(get(activeProfile)).toBe("coding");
  });

  it("applies pause change events", () => {
    inferencePaused.set(false);
    handleAPIEventMessage(JSON.stringify({
      type: "pauseChanged",
      data: JSON.stringify({ paused: true }),
    }));
    expect(get(inferencePaused)).toBe(true);
    handleAPIEventMessage(JSON.stringify({
      type: "pauseChanged",
      data: JSON.stringify({ paused: false }),
    }));
    expect(get(inferencePaused)).toBe(false);
  });

  it("ignores a pause response that arrives after a newer resume", async () => {
    let finishPause: (value: unknown) => void = () => {};
    const mockFetch = vi.fn()
      .mockReturnValueOnce(new Promise((resolve) => { finishPause = resolve; }))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ paused: false }) });
    vi.stubGlobal("fetch", mockFetch);
    inferencePaused.set(false);

    const pausing = pauseInference();
    // The pause event arrives while the pause request waits for models to stop.
    handleAPIEventMessage(JSON.stringify({ type: "pauseChanged", data: JSON.stringify({ paused: true }) }));
    await resumeInference();
    expect(get(inferencePaused)).toBe(false);

    finishPause({ ok: true, json: async () => ({ paused: true }) });
    await pausing;
    expect(get(inferencePaused)).toBe(false);
  });

  it("loads and switches profiles", async () => {
    const mockFetch = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          active: null,
          profiles: [{ id: "coding", description: "Coding", pins: { llm: "real" } }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ active: "coding" }),
      });
    vi.stubGlobal("fetch", mockFetch);

    await fetchProfiles();
    expect(get(profiles)).toHaveLength(1);
    expect(get(activeProfile)).toBeNull();

    await setActiveProfile("coding");
    expect(get(activeProfile)).toBe("coding");
    expect(mockFetch).toHaveBeenLastCalledWith("/api/profiles/active", expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ name: "coding" }),
    }));
  });

  it("rejects a profile switch while another is in flight", async () => {
    let finish!: (value: unknown) => void;
    const mockFetch = vi.fn().mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    vi.stubGlobal("fetch", mockFetch);

    const first = setActiveProfile("coding");
    expect(get(pendingProfileSwitch)).toBe("coding");
    await expect(setActiveProfile(null)).rejects.toThrow("already in progress");
    expect(mockFetch).toHaveBeenCalledTimes(1);

    finish({ ok: true, json: async () => ({ active: "coding" }) });
    await first;
    expect(get(pendingProfileSwitch)).toBeUndefined();
  });

  it("clears the pending profile switch when it fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500 }));

    await expect(setActiveProfile("coding")).rejects.toThrow("Failed to switch profile: 500");
    expect(get(pendingProfileSwitch)).toBeUndefined();
  });

  it("loads Playground models and virtual model types from v1/models", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          {
            id: "real",
            name: "Real",
            capabilities: { vision: true },
            architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
            meta: { llamaswap: { type: "model", aliases: ["variant", "alternate"] } },
          },
          {
            id: "variant",
            meta: { llamaswap: { type: "alias", modelID: "real" } },
          },
          {
            id: "remote/remote-model",
            meta: { llamaswap: { type: "peer", peerID: "remote" } },
          },
          {
            id: "pool",
            meta: {
              llamaswap: {
                type: "selector",
                strategy: "spillover",
                targets: ["real", "remote/remote-model"],
                spillover: 4,
              },
            },
          },
          {
            id: "fitter",
            meta: {
              llamaswap: {
                type: "selector",
                strategy: "fit",
                targets: ["real"],
                no_evict: true,
              },
            },
          },
          {
            id: "public",
            meta: { llamaswap: { type: "profile" } },
          },
        ],
      }),
    });
    vi.stubGlobal("fetch", mockFetch);

    await fetchPlaygroundModels();

    expect(mockFetch).toHaveBeenCalledWith("/v1/models");
    expect(get(playgroundModels).map((model) => model.id)).not.toContain("variant");
    expect(get(playgroundModels).find((model) => model.id === "real")).toMatchObject({
      aliases: ["variant", "alternate"],
      capabilities: { vision: true },
      modalities: { in: ["text", "image"], out: ["text"] },
      playgroundType: "model",
    });
    // Models without an architecture block report no modalities at all.
    expect(get(playgroundModels).find((model) => model.id === "remote/remote-model")).toMatchObject({
      modalities: { in: [], out: [] },
    });
    expect(get(playgroundModels).find((model) => model.id === "remote/remote-model")).toMatchObject({
      peerID: "remote",
      playgroundType: "peer",
    });
    expect(get(selectorModels).map((model) => model.id)).toEqual(["fitter", "pool"]);
    expect(get(selectorModels)[0]).toMatchObject({
      strategy: "fit",
      targets: ["real"],
      noEvict: true,
    });
    expect(get(selectorModels)[1]).toMatchObject({
      strategy: "spillover",
      targets: ["real", "remote/remote-model"],
      spillover: 4,
    });
    expect(get(profileModels).map((model) => model.id)).toEqual(["public"]);
    expect(get(hasListedModels)).toBe(true);

    playgroundModels.set([]);
    expect(get(selectorModels)).toEqual([]);
    expect(get(profileModels)).toEqual([]);
    expect(get(hasListedModels)).toBe(false);
  });

  it("coalesces overlapping Playground model refreshes", async () => {
    type ModelResponse = {
      ok: boolean;
      json: () => Promise<{ data: [] }>;
    };
    let resolveFirst!: (response: ModelResponse) => void;
    const firstResponse = new Promise<ModelResponse>((resolve) => {
      resolveFirst = resolve;
    });
    const mockFetch = vi.fn()
      .mockReturnValueOnce(firstResponse)
      .mockResolvedValue({
        ok: true,
        json: async () => ({ data: [] }),
      });
    vi.stubGlobal("fetch", mockFetch);

    const first = fetchPlaygroundModels();
    const overlapping = fetchPlaygroundModels();

    expect(overlapping).toBe(first);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    resolveFirst({
      ok: true,
      json: async () => ({ data: [] }),
    });
    await first;

    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
  });
});
