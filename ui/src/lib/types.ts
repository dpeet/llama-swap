export type ConnectionState = "connected" | "connecting" | "disconnected";

export type ModelStatus = "ready" | "starting" | "stopping" | "stopped" | "shutdown" | "unknown";
export type PlaygroundModelType = "model" | "peer" | "selector" | "profile";

export interface ModelCapabilities {
  vision?: boolean;
  audio_transcriptions?: boolean;
  audio_speech?: boolean;
  image_generation?: boolean;
  image_to_image?: boolean;
  function_calling?: boolean;
  reranker?: boolean;
  embeddings?: boolean;
  decisions?: boolean;
}

// Input/output modalities a model reports through the /v1/models
// architecture block. Values are "text", "audio", "image" or "video"; an
// output can also be "decisions" for a model that only answers /v1/systemone.
export interface ModelModalities {
  in: string[];
  out: string[];
}

export interface Model {
  id: string;
  state: ModelStatus;
  name: string;
  description: string;
  unlisted: boolean;
  peerID: string;
  playgroundType?: PlaygroundModelType;
  aliases?: string[];
  capabilities?: ModelCapabilities;
  modalities?: ModelModalities;
  context_length?: number;
  // when the model last became ready (RFC 3339); only set while ready
  readySince?: string;
  // how long the model had been ready when the server sent this (ms)
  uptimeMs?: number;
  // client-only: when the model became ready by this browser's clock,
  // derived from uptimeMs on receipt so server clock skew doesn't matter
  readyAt?: number;
  // fraction loaded (0 to 1) the upstream last reported through its health
  // check; only set while starting and the upstream reports progress
  loadingProgress?: number;
  // the loading step the upstream last reported; only set while starting
  loadingMessage?: string;
  // selector-only fields from the v1/models llamaswap metadata
  strategy?: string;
  targets?: string[];
  spillover?: number;
  noEvict?: boolean;
}

export interface Profile {
  id: string;
  description: string;
  pins: Record<string, string>;
}

export interface ProfileState {
  active: string | null;
  profiles: Profile[];
}

export interface TokenMetrics {
  cache_tokens: number;
  draft_tokens: number;
  draft_acc_tokens: number;
  /** Speculative decoding rounds; only some servers report it (-1 unknown). */
  draft_rounds: number;
  input_tokens: number;
  output_tokens: number;
  prompt_per_second: number;
  tokens_per_second: number;
}

export interface ActivityLogEntry {
  id: number;
  timestamp: string;
  src: string;
  model: string;
  task?: string;
  req_path: string;
  resp_content_type: string;
  resp_status_code: number;
  tokens: TokenMetrics;
  duration_ms: number;
  capture_id?: string;
  has_capture: boolean;
  error_msg?: string;
  metadata?: Record<string, string>;
}

export interface TailcatStatus {
  enabled: boolean;
  address: string;
  models: string[];
}

/** Model discovery state for a peer with model rules, from /api/peers. */
export interface PeerCatalogStatus {
  peerID: string;
  source?: "cache" | "live";
  fetchedAt?: string;
  lastAttempt?: string;
  lastError?: string;
  available: number;
  models: number;
  truncated?: number;
  dropped?: string[];
}

export interface PeerStatus {
  id: string;
  models: number;
  /** Present only for peers with model rules, which discover models. */
  catalog?: PeerCatalogStatus;
}

export interface ActivityPage {
  data: ActivityLogEntry[];
  page: number;
  limit: number;
  total: number;
  total_pages: number;
}

export interface ReqRespCapture {
  id: number;
  req_path: string;
  req_headers: Record<string, string>;
  req_body: string; // base64 encoded bytes
  resp_headers: Record<string, string>;
  resp_body: string; // base64 encoded bytes
}

export type LogSource = "proxy" | "upstream" | "http";

export interface LogData {
  source: LogSource;
  data: string;
}

export interface InflightRequestEntry {
  id: string;
  timestamp: string;
  model: string;
  req_path: string;
  method: string;
  req_headers: Record<string, string>;
  remote_ip: string;
  resp_headers: Record<string, string>;
  resp_bytes: number;
  elapsed_ms: number;
  client_received_at_ms?: number;
  metadata?: Record<string, string>;
}

export interface InFlightStats {
  operation: "snapshot" | "upsert" | "remove";
  requests?: InflightRequestEntry[];
  request?: InflightRequestEntry;
  id?: string;
}

export interface UIConfig {
  activity: {
    session_id: string[];
  };
  /** helpagent.disable hides the Help page; the server then has no /api/mcp. */
  helpagent?: {
    disable: boolean;
  };
}

/** A device in the /api/performance payload. */
export interface PerfDevice {
  id: string;
  kind: "system" | "cpu" | "net" | "gpu" | string;
  index: number;
  name: string;
}

/** One metric of one device over time; t is unix ms. */
export interface PerfSeries {
  device: string;
  metric: string;
  unit: "" | "percent" | "bytes" | "celsius" | "watts" | string;
  source: string;
  t: number[];
  v: number[];
}

/** With enabled false (monitoring is off) the other fields are missing. */
export interface PerformanceResponse {
  enabled: boolean;
  /** server time, unix ms */
  now: number;
  devices: PerfDevice[];
  series: PerfSeries[];
  /** monitors paused until a model is loaded (unless disableIdlePause) */
  waitingForModel?: string[];
}

export interface APIEventEnvelope {
  type: "modelStatus" | "logData" | "activity" | "inflight" | "uiConfig" | "profileChanged" | "pauseChanged" | "perfsys" | "perfgpu";
  data: string;
}

export interface HistogramData {
  bins: number[];
  min: number;
  max: number;
  binSize: number;
  p99: number;
  p95: number;
  p50: number;
}

export interface ActivityStatsData {
  total_requests: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cache_tokens: number;
  prompt_histogram: HistogramData | null;
  gen_histogram: HistogramData | null;
}

export interface VersionInfo {
  build_date: string;
  commit: string;
  version: string;
}

export interface HardwareSnapshot {
  schema_version: number;
  captured_at: string;
  capture: HardwareCapture;
  architecture: HardwareArchitecture;
  operating_system: HardwareOperatingSystem;
  system: HardwareSystem;
  environment: HardwareEnvironment;
  cpu: HardwareCPU;
  memory: HardwareMemory;
  accelerators: HardwareAccelerator[];
}

export interface HardwareSystem {
  vendor: string | null;
  model: string | null;
  family: string | null;
}

export interface HardwareCapture {
  scope: "inference_host";
  method: "detected" | "detected_and_edited" | "manual";
  detector: { name: string; version: string } | null;
}

export interface HardwareArchitecture {
  name: string;
  raw_name?: string | null;
}

export interface HardwareOperatingSystem {
  family: string;
  name: string | null;
  version: string | null;
  kernel: string | null;
  raw_family?: string | null;
}

export interface HardwareEnvironment {
  kind: string;
  name: string | null;
  version: string | null;
  raw_kind?: string | null;
}

export interface HardwareCPU {
  vendor: string | null;
  model: string | null;
  socket_count: number | null;
  physical_core_count: number | null;
  logical_thread_count: number | null;
}

export interface HardwareMemory {
  capacity_bytes: number;
}

export interface HardwareAccelerator {
  index: number;
  kind: "gpu" | "npu" | "other";
  raw_kind?: string | null;
  vendor: string | null;
  model: string | null;
  architecture: string | null;
  memory: {
    kind: "dedicated" | "unified" | "shared_system" | "unknown";
    capacity_bytes: number | null;
  };
  driver: { name: string | null; version: string | null } | null;
  power_limit_watts: number | null;
  nominal_power_watts: number | null;
}

export type ScreenWidth = "xs" | "sm" | "md" | "lg" | "xl" | "2xl";

export type TextContentPart = {
  type: "text";
  text: string;
};

export type ImageContentPart = {
  type: "image_url";
  image_url: { url: string };
};

export type ContentPart = TextContentPart | ImageContentPart;

export type ChatRole = "user" | "assistant" | "system" | "tool";

/** A tool call requested by the model. `arguments` is a JSON *string*. */
export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

/** Token count and duration of one phase of a turn. */
export interface PhaseStats {
  /** Tokens in this phase. Absent when unknown. */
  tokens?: number;
  /** Time spent in this phase. */
  ms?: number;
  /**
   * Throughput. Usually tokens / ms, but for the prompt only the non-cached
   * tokens count: the cached ones took no time.
   */
  perSecond?: number;
  /**
   * True when `tokens` was not reported by the backend: it is a count of
   * streamed chunks, or the backend total split between thinking and answer
   * by chunk ratio.
   */
  approxTokens: boolean;
  /** True when `ms` is wall-clock time measured in the browser. */
  approxTimings: boolean;
}

/**
 * Per-turn generation stats shown with a chat message. Counts and durations
 * come from the backend when it reports usage/timings; until then they are
 * client-side measurements, flagged so the UI can mark them approximate.
 */
export interface GenerationStats {
  /** Prompt processing. Its token count is backend-reported only. */
  prompt: PhaseStats;
  /** Everything generated: thinking plus answer. */
  generation: PhaseStats;
  /**
   * Only when the turn streamed reasoning. The backend reports one total, so
   * the two are split by streamed chunks and the boundary is the first answer
   * token; `answer` is absent while the model is still thinking.
   */
  reasoning?: PhaseStats;
  answer?: PhaseStats;

  /** Prompt tokens served from the KV cache; backend-reported only. */
  cachedTokens?: number;
  /** Speculative decoding / MTP draft counts; backend-reported only. */
  draftTokens?: number;
  draftAccepted?: number;
  /** Request start to first streamed token, measured in the browser. */
  firstTokenMs?: number;
  /** Request start to last streamed token, measured in the browser. */
  wallMs?: number;
  /** The backend's finish_reason: "stop", "length", "tool_calls", ... */
  finishReason?: string;
  /**
   * Context window of the model that served the turn, captured when the turn
   * started so the number stays put when a different model is selected later.
   */
  contextLength?: number;
}

export interface ChatMessage {
  role: ChatRole;
  content: string | ContentPart[];
  reasoning_content?: string;
  reasoningTimeMs?: number;
  /** UI-only. Stats for the request that produced this assistant turn. */
  stats?: GenerationStats;
  /** UI-only. Set when this turn failed or the user cancelled it. */
  interrupted?: "error" | "cancelled";

  /** Wire fields. tool_calls is assistant-only; the rest are tool-only. */
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;

  /** UI-only. Stripped before a message is sent upstream. */
  toolOk?: boolean;
  toolDurationMs?: number;
}

export function getTextContent(content: string | ContentPart[]): string {
  if (typeof content === "string") {
    return content;
  }
  const textParts = content.filter((part): part is TextContentPart => part.type === "text");
  return textParts.map((part) => part.text).join("\n");
}

/**
 * True when an assistant turn carries nothing worth rendering as a message.
 *
 * A turn that only requested tools has no text: it is shown as its tool cards
 * instead of an empty bubble. A turn that *thought* before calling the tool is
 * not empty, though -- the reasoning is the only record of why the model chose
 * that call, and hiding it makes a reasoning model look like it thinks only on
 * its final answer.
 */
export function isToolCallOnlyTurn(message: ChatMessage): boolean {
  return (
    message.role === "assistant" &&
    Boolean(message.tool_calls?.length) &&
    getTextContent(message.content) === "" &&
    !message.reasoning_content
  );
}

export function getImageUrls(content: string | ContentPart[]): string[] {
  if (typeof content === "string") {
    return [];
  }
  return content
    .filter((part): part is ImageContentPart => part.type === "image_url")
    .map((part) => part.image_url.url);
}

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  stream: boolean;
  temperature?: number;
  max_tokens?: number;
}

export interface ImageGenerationRequest {
  model: string;
  prompt: string;
  n?: number;
  size?: string;
}

export interface ImageGenerationResponse {
  created: number;
  data: Array<{
    url?: string;
    b64_json?: string;
  }>;
}

// SDAPI types (stable-diffusion.cpp)
export type ImageApiMode = "openai" | "sdapi";

export interface SdApiLora {
  name: string;
  path: string;
}

export interface SdApiLoraRef {
  path: string;
  multiplier: number;
}

export interface SdApiTxt2ImgRequest {
  model?: string;
  prompt: string;
  negative_prompt?: string;
  width?: number;
  height?: number;
  steps?: number;
  cfg_scale?: number;
  seed?: number;
  batch_size?: number;
  sampler_name?: string;
  scheduler?: string;
  lora?: SdApiLoraRef[];
}

export interface SdApiResponse {
  images: string[];
  parameters: Record<string, unknown>;
  info: string;
}

export interface AudioTranscriptionRequest {
  file: File;
  model: string;
}

export interface AudioTranscriptionResponse {
  text: string;
}

export interface SpeechGenerationRequest {
  model: string;
  input: string;
  voice: string;
}

// Rogues Gallery GPUs (rg-api, proxied at /api/rg/*). The overview shape is
// documented in artisanal-inference docs/todo/rg-on-demand.md "rg-api endpoints".

export type RgFamily = "flash-next" | "27b" | "nemotron" | "k2-horizon" | "gemma-4";
export type RgAvailability = "free" | "busy" | "ours" | "unavailable" | "unknown";

export interface RgProfile {
  id: string;
  family: RgFamily;
  label: string;
  tok_s: number;
  speedup: number;
  ctx_limit: number;
  default: boolean;
}

export interface RgNode {
  name: string;
  gpu: string;
  memory_gb: number;
  arch: string;
  cpus: number;
  host_ram_gb: number;
  runtime: string;
  partition: string;
  max_time: string;
  availability: RgAvailability;
  slurm_state: string;
  running: { job: string; user: string; end: string } | null;
  queue: { job: string; user: string; start_by: string | null; end_by?: string | null }[];
  profiles: RgProfile[];
  free_by?: string | null;
  free_by_complete?: boolean;
  /** Other users' pending jobs that rg-hold.sh check-free says could land on a node Slurm reports idle; set only when that check made the node busy. */
  may_land?: string[];
}

export interface RgHoldServing {
  profile: string;
  state: string;
  port: number;
  error: string | null;
}

export interface RgHold {
  job: string;
  node: string;
  state: "PENDING" | "RUNNING" | string;
  /** Slurm's start estimate while PENDING, the actual start once RUNNING. */
  start: string | null;
  end: string | null;
  time_left_s: number | null;
  idle: boolean;
  comment: string;
  serving: RgHoldServing | null;
  /** Self-reported by the grabbing client: "page", "killfeed", …; null for a hold rg-api didn't place. */
  caller: string | null;
  /** rg-api's requester identity ("ts:<login>", "ip:<host>"); null before it was recorded. See holdOwner. */
  requested_by: string | null;
  /** PORT of sessions/<job>.env (18000 when unset in the file), or null when no session file exists. */
  session_port: number | null;
  session_profile: string | null;
  /** True when POST /api/rg/serve can attach to or adopt this hold. */
  serveable: boolean;
}

export interface RgOverview {
  generated_at: string;
  /** DGX short-decode tok/s per family, the denominator for the speed cars. */
  reference: Record<RgFamily, number>;
  nodes: RgNode[];
  /** Idle node with the highest measured tok/s per family, null when none is idle. */
  best: Record<RgFamily, string | null>;
  holds: RgHold[];
  /** One entry per source rg-api failed to read, e.g. "availability: ssh exit 255". */
  errors: string[];
}

export type RgFamilyChoice = RgFamily | "hold-only";

export interface RgGrabRequest {
  /** "best" or a catalog node name. */
  node: string;
  family: RgFamilyChoice;
  /** Text such as "2h", "90m" or "1h30m". */
  duration: string;
  min_ctx?: number;
  caller: string;
  mode: "page" | "warmup" | "bulk";
  /** Our live hold on `node` to queue behind (rg-hold.sh --follow); page mode and a named node only. */
  follow?: string;
}

export interface RgGrabResponse {
  status: "placed" | "unverified" | "existing" | "fallback" | "refused";
  job: string | null;
  node: string | null;
  profile: string | null;
  model: string | null;
  ctx_limit: number | null;
  hold_ends_at: string | null;
  state: string | null;
  reason: string | null;
  detail: string | null;
}

export interface RgServeRequest {
  job: string;
  /** Profile id to launch; omit to let rg-api pick the node default or adopt a running hand session's profile. */
  profile?: string;
  /** Optional caller label logged by rg-api; the attached entry always records caller "serve". */
  caller?: string;
}

export type RgServeRefusalReason =
  | "not_ours"
  | "placing"
  | "terminal_session"
  | "profile_mismatch"
  | "session_not_healthy"
  | "already_attached"
  | "releasing"
  | "no_free_port"
  | "hold_in_use"
  | "port_in_use"
  | "busy";

export interface RgServeResponse {
  status: "placed" | "refused";
  job: string | null;
  node: string | null;
  profile: string | null;
  model: string | null;
  ctx_limit: number | null;
  hold_ends_at: string | null;
  state: string | null;
  reason: RgServeRefusalReason | string | null;
  detail: string | null;
}

// PACE Phoenix GPUs (pace-api, proxied at /api/pace/*). The shapes are
// documented in artisanal-inference serve/pace/pace-web-ui-llama-swap-changes.md
// "pace-api endpoints", including its "As built" differences from the draft.

export type PaceQos = "embers" | "inferno";

export interface PaceGpuType {
  type: string;
  partition: string;
  memory_gb: number;
  rate_bananas_per_gpu_hour: number;
}

export interface PaceProfile {
  id: string;
  /** The PaceGpuType.type it runs on. */
  gpu: string;
  gpus: number;
  label: string;
  capability: string;
  ctx_limit: number;
}

export interface PaceCatalogBudget {
  cap_bananas: number;
  floor_bananas: number;
  embers_max_walltime: string;
  inferno_default_walltime: string;
  inferno_max_walltime: string;
  max_gpus_per_hold: number;
}

export interface PacePendingQos {
  /** GPU-waiting jobs (Priority, Resources, None reasons). */
  waiting: number;
  /** Held or dependent jobs, including compound reasons. */
  other: number;
  /** Earliest future start estimate among the waiting jobs; null when Slurm has none. */
  next_start: string | null;
  next_start_epoch: number | null;
}

export interface PaceGpuStatus {
  type: string;
  /** Null when sinfo failed. */
  idle_gpus: number | null;
  /** Null when squeue failed. */
  pending: Partial<Record<PaceQos, PacePendingQos>> | null;
}

export type PaceHoldState =
  | "submitted"
  | "pending"
  | "running"
  | "launching"
  | "serving"
  | "unhealthy"
  | "releasing"
  | "launch_failed"
  | "unverified"
  | "stopped";

export interface PaceHold {
  job: string;
  profile: string;
  gpu: string;
  qos: PaceQos | string;
  state: PaceHoldState | string;
  slurm_reason: string | null;
  /** Slurm's start estimate while pending, the actual start once running; null when unknown. */
  start: string | null;
  start_epoch?: number | null;
  node: string | null;
  /** Null for a pending or finished hold. */
  time_left_s: number | null;
  hold_ends_at: string | null;
  hold_end_epoch: number;
  model: string;
  caller: string | null;
  /** pace-api's requester identity ("ts:<login>", "ip:<host>", …); null when not recorded. */
  requested_by: string | null;
  error: string | null;
}

export interface PaceBudget {
  available_bananas: number | null;
  reserved_bananas: number | null;
  /** Null (with a ledger: error) until pace-api's first sacct reconcile. */
  month_spend_bananas: number | null;
  cap_headroom_bananas: number | null;
}

export interface PaceOverview {
  generated_at: string;
  generated_at_epoch?: number;
  /** Null for a header-less (loopback) call. */
  viewer: string | null;
  /** Missing counts as true. */
  can_hold?: boolean;
  /** One entry per failed source, prefixed slurm:, sinfo:, squeue:, sshare:, ledger: or holds:. */
  errors: string[];
  catalog: {
    gpus: PaceGpuType[];
    profiles: PaceProfile[];
    budget: PaceCatalogBudget;
    qos_allowed: string[];
  };
  gpus: PaceGpuStatus[];
  /** Newest first, including finished holds for 24 h. */
  holds: PaceHold[];
  budget: PaceBudget | null;
  /** Null when no snapshot has ever succeeded. */
  snapshot_age_s: number | null;
}

/** The budget gate's whole quote (pace_budget.py Quote); every field optional because the page only displays it. */
export interface PaceQuoteDetail {
  gpu?: string;
  requested_walltime?: string;
  walltime?: string;
  walltime_min?: number;
  /** The reservation (MAINT, …) that shortened the walltime, if any. */
  clamped_by?: string | null;
  projected_bananas?: number;
  month_spend_bananas?: number;
  cap_bananas?: number;
  cap_headroom_bananas?: number;
  available_bananas?: number;
  floor_bananas?: number;
  floor_headroom_bananas?: number;
}

/** The quote fields pace-api lifts to the top of a cost_confirm_required, quote_changed, refused:* or placed body. */
export interface PaceQuote {
  /** The number a confirm must echo as confirm_bananas. */
  projected_bananas: number;
  /** The walltime after any maintenance clamp; the hold is submitted with this. */
  walltime: string | null;
  cap_headroom_bananas: number | null;
  floor_headroom_bananas: number | null;
  quote: PaceQuoteDetail | null;
}

export interface PaceGrabRequest {
  profile: string;
  qos: PaceQos;
  /** Text such as "2h", "90m" or "1h30m". */
  duration: string;
  caller: string;
  /** Inferno only: the projected_bananas of a quote the page showed. */
  confirm_bananas?: number;
}

export interface PaceGrabResponse extends Partial<PaceQuote> {
  status: "placed" | "unverified" | "refused" | string;
  job: string | null;
  profile: string | null;
  state: string | null;
  reason: string | null;
  detail: string | null;
}
