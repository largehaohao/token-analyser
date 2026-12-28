import { overviewQuery, type SessionRangeId } from "./session-range";
import type { SessionEnvironmentId } from "./session-environment";
import type { SessionSourceFilter } from "./session-source";

let sessionEnvironment: SessionEnvironmentId = "local";

/** The dashboard reads this when it builds session requests. */
export function bindSessionEnvironment(id: SessionEnvironmentId): void {
  sessionEnvironment = id;
}

function environmentQuery(params: URLSearchParams, refresh = false): URLSearchParams {
  if (sessionEnvironment !== "local") params.set("env", sessionEnvironment);
  if (refresh) params.set("refresh", "1");
  return params;
}

function environmentTimeout(localMs: number): number {
  return sessionEnvironment === "local" ? localMs : 180_000;
}

function rethrowEnvironment(error: unknown): never {
  if (error instanceof Error && error.message.includes("environment_unavailable")) {
    throw new Error(
      "无法连接 192.168.1.102。请确认这台机器在线，并且本机可以用 SSH 登录 john@192.168.1.102。",
    );
  }
  throw error;
}

export type Cost = {
  raw: number;
  uncached_input: number;
  cached_input: number;
  output: number;
  credits: number | null;
  usd: number | null;
  unmeasured?: number;
};

export type SessionSource = "codex" | "claude" | "cursor" | "pi" | "dsh" | "opencode" | "antigravity" | "vibe";

export type PerformanceBasis = "task" | "request";

export type PerformanceSummary = {
  taskCount: number;
  ttftSampleCount: number;
  speedSampleCount: number;
  avgTtftMs: number | null;
  outputTokensPerSecond: number | null;
  /** Sum of the same generation windows tok/s uses; null when none were recorded. */
  totalDurationMs: number | null;
  /** Sum of each model request's full durationMs, not the tok/s decode window. */
  requestDurationMs: number | null;
  /** How many requests contributed to requestDurationMs. */
  requestDurationCount: number;
  /** Sum of completed agent-task windows, or request-only session span. */
  taskDurationMs: number | null;
  /** How many task windows or session spans contributed to taskDurationMs. */
  taskDurationCount: number;
  /** "task": whole agent tasks; "request": single model requests; null: no samples. */
  basis: PerformanceBasis | null;
};

export type RequestPerformance = {
  ttftMs: number | null;
  durationMs: number | null;
  outputTokensPerSecond: number | null;
  speedSource: "recorded" | "decode" | "duration" | null;
};

/** One recorded agent task window (Codex task_complete), in milliseconds. */
export type TaskTiming = {
  id: string;
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
  ttftMs: number | null;
  outputTokens: number | null;
};

export type WasteToggleId =
  | "poll"
  | "reread"
  | "compaction_loop"
  | "idle_subagents"
  | "coord"
  | "healthy_subagents"
  | "planning"
  | "code";

export type TreeNode = {
  id: string;
  kind: "root" | "bucket" | "waiting" | "subagents" | "child";
  label: string;
  bucket?: string;
  sessionId?: string;
  cost: Cost;
  percentOfParent: number;
  children: TreeNode[];
  turnIds: string[];
};

export type Turn = {
  id: string;
  sessionId: string;
  startedAt: string;
  endedAt: string;
  model: string | null;
  effort: string | null;
  fastMode?: boolean;
  pricing?: {
    mode: "standard" | "fast";
    multiplier: number;
    input: number;
    cached: number;
    output: number;
    unit?: "credits" | "usd";
    cacheWrite?: number;
  } | null;
  usageRecorded?: boolean;
  reasoning_recorded?: boolean;
  response?: string;
  requestPerformance?: RequestPerformance;
  prompt: string;
  tools: {
    name: string;
    input: string;
    outputSha256: string;
    outputBytes: number;
    outputPreview: string;
  }[];
  usage: {
    input_tokens: number;
    cached_input_tokens: number;
    cache_write_input_tokens: number;
    output_tokens: number;
    reasoning_output_tokens: number;
    total_tokens: number;
  };
  cost: Cost;
  bucket?: string;
  labels?: string[];
};

export type Suggestion = {
  id: string;
  kind: string;
  title: string;
  body: string;
  turnIds: string[];
};

export type ContextItem = {
  name: string;
  chars: number;
  source?: string;
  description?: string;
};

export type ContextBucket = {
  chars: number;
  items: ContextItem[];
};

export type ContextProfile = {
  tools: ContextBucket;
  skills: ContextBucket;
};

/** Token counts the source itself measured, such as Cursor's context meter. */
export type ContextMeasurement = {
  usedTokens: number | null;
  limitTokens: number | null;
  usagePercent: number | null;
  source: string;
  categories: { id: string; label: string; tokens: number }[];
};

export type SessionSnapshot = {
  id: string;
  source?: SessionSource;
  sourceId?: string;
  messageCount?: number;
  forkedFrom?: string;
  parentId: string | null;
  nickname: string | null;
  cwd: string | null;
  live: boolean;
  path: string;
  startedAt: string | null;
  lastEventAt: string | null;
  model: string | null;
  effort: string | null;
  ledger_warning: boolean;
  parse_errors: { offset: number; message: string }[];
  rate_limits: unknown | null;
  rateLimitSnapshots?: { capturedAt: string; raw: unknown }[];
  rateCardAsOf: string;
  fastMode: boolean;
  cost: Cost;
  waste: Cost;
  toggles: Record<WasteToggleId, boolean>;
  tree: TreeNode;
  turns: Turn[];
  children: SessionSnapshot[];
  suggestions: Suggestion[];
  context?: ContextProfile;
  contextMeasurement?: ContextMeasurement | null;
  performance?: PerformanceSummary;
  /** Agent-task windows this session (and its subagents) recorded. */
  taskTimings?: TaskTiming[];
};

export type OverviewSlice = {
  key:
    | "planning"
    | "reading"
    | "verification"
    | "code"
    | "reread"
    | "tooling"
    | "communication"
    | "subagents"
    | "waiting"
    | "other";
  raw: number;
  credits: number | null;
  usd: number | null;
};

export type OverviewDay = {
  date: string;
  cost: Cost;
  flaggedCost: Cost;
  unpricedRaw: number;
};

export type PerformanceDistribution = {
  /** Sample counts: ≤1s, (1,2]s, (2,3]s, (3,5]s, >5s. */
  ttft: number[];
  /** Sample counts: ≤40, then every 10 tok/s through 300, then >300. */
  tps: number[];
  sampleCount: number;
};

/** The newest source-recorded usage-limit snapshot in the overview window. */
export type OverviewRateLimits = {
  sessionId: string;
  source: SessionSource;
  capturedAt: string | null;
  raw: unknown;
};

export type IndexProgress = { completed: number; total: number };

export type Overview = {
  indexing?: IndexProgress;
  sessionCount: number;
  turnCount: number;
  live: boolean;
  collecting: boolean;
  watchPath: string;
  cost: Cost;
  waste: Cost;
  unpricedRaw: number;
  rateCardAsOf: string;
  apiPricesAsOf?: string;
  fastMultiplier?: number;
  quality?: {
    pricedRaw: number;
    unpricedRaw: number;
    ledgerWarningSessions: number;
    parseErrors: number;
  };
  days: OverviewDay[];
  slices: OverviewSlice[];
  models?: OverviewModel[];
  topSessions?: Record<"tokens" | "credits" | "usd", RankedSession[]>;
  performance?: PerformanceSummary;
  performanceDistribution?: PerformanceDistribution;
  rateLimits?: OverviewRateLimits | null;
};

export type RankedSession = { id: string; nickname: string | null; cost: Cost };

export type OverviewModel = {
  model: string;
  turnCount: number;
  cost: Cost;
  unpricedRaw: number;
};

export type SessionListItem = {
  id: string;
  source?: SessionSource;
  sourceId?: string;
  messageCount?: number;
  parentId: string | null;
  nickname: string | null;
  cwd: string | null;
  live: boolean;
  model: string | null;
  effort: string | null;
  startedAt: string | null;
  lastEventAt: string | null;
  cost: Cost;
  waste: Cost;
  parse_error: boolean;
  parse_error_offset?: number;
  parse_error_message?: string;
  ledger_warning: boolean;
  toolsChars: number;
  toolsCount: number;
  skillsChars: number;
  skillsCount: number;
  unpricedRaw?: number;
};

async function parseJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = "";
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) detail = `: ${body.error}`;
    } catch {
      // ignore non-JSON error bodies
    }
    const err = new Error(`HTTP ${res.status}${detail}`) as Error & {
      status?: number;
    };
    err.status = res.status;
    throw err;
  }
  return (await res.json()) as T;
}

async function requestJson<T>(
  url: string,
  init?: RequestInit,
  timeoutMs = 20_000,
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const external = init?.signal ?? null;
  const onExternalAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener("abort", onExternalAbort);
  }
  try {
    return await parseJson<T>(
      await fetch(url, { ...init, signal: controller.signal }),
    );
  } catch (error) {
    // 外部主动取消（切范围/卸载）原样抛出 AbortError，由调用方静默忽略；
    // 只有内部计时器触发的取消才是“请求超时”。
    if (controller.signal.aborted && !(external && external.aborted))
      throw new Error("请求超时，请确认本地引擎正在运行后重试。");
    throw error;
  } finally {
    clearTimeout(timeout);
    if (external) external.removeEventListener("abort", onExternalAbort);
  }
}

export type PowerSampleDto = {
  t: number;
  cpu: number | null;
  gpu: number | null;
  machine: number | null;
};

export type PowerFeed = {
  source: "prometheus";
  connected: boolean;
  url?: string;
  error?: string;
  startMs: number;
  endMs: number;
  stepMs: number;
  samples: PowerSampleDto[];
};

export type TempSensorReading = {
  value: number | null;
  limit?: number;
};

export type TempGpuDto = {
  id: number;
  card: string;
  name: string;
  status: "normal" | "warm" | "over" | "missing";
  temperatures: {
    edge: TempSensorReading;
    junction: TempSensorReading;
    memory: TempSensorReading;
  };
  fan_rpm: number | null;
  power_w: number | null;
  power_cap_w: number | null;
  utilization: number | null;
  vram_used_gib: number | null;
  vram_total_gib: number | null;
};

export type TempCpuDto = {
  name: string;
  status: "available" | "partial" | "missing";
  temperatures: {
    tctl: { value: number | null };
    tccd1: { value: number | null };
  };
};

export type TempSampleDto = {
  timestamp: number;
  cpu: TempCpuDto;
  gpus: TempGpuDto[];
};

export type TempsFeed = {
  source: "prometheus";
  connected: boolean;
  url?: string;
  error?: string;
} & TempSampleDto;

export type TempsHistoryFeed = {
  source: "prometheus";
  connected: boolean;
  url?: string;
  error?: string;
  seconds: number;
  step: number;
  samples: TempSampleDto[];
};

export async function getTemps(signal?: AbortSignal, refresh = false): Promise<TempsFeed> {
  return requestJson<TempsFeed>(refresh ? "/temps?refresh=1" : "/temps", { signal }, 12000);
}

export async function getTempsHistory(
  seconds: number,
  signal?: AbortSignal,
  refresh = false,
): Promise<TempsHistoryFeed> {
  const params = new URLSearchParams({ seconds: String(Math.round(seconds)) });
  if (refresh) params.set("refresh", "1");
  return requestJson<TempsHistoryFeed>(
    `/temps/history?${params}`,
    { signal },
    20000,
  );
}

export type RuntimeConfig = {
  powerPreview: boolean;
};

/** Engine feature flags. `powerPreview` follows ENABLE_POWER_PREVIEW at runtime. */
export async function getRuntimeConfig(): Promise<RuntimeConfig> {
  try {
    const body = await requestJson<Partial<RuntimeConfig>>("/config", undefined, 5_000);
    return { powerPreview: body.powerPreview === true };
  } catch {
    return { powerPreview: false };
  }
}

/** 硬件用电：读取所选范围的功率采样；采集源不可达时 connected=false。 */
export async function getPowerFeed(
  startMs: number,
  endMs: number,
  stepMs: number,
  signal?: AbortSignal,
  refresh = false,
): Promise<PowerFeed> {
  const params = new URLSearchParams({
    start: String(Math.round(startMs)),
    end: String(Math.round(endMs)),
    step: String(Math.round(stepMs)),
  });
  if (refresh) params.set("refresh", "1");
  return requestJson<PowerFeed>(
    `/power?${params.toString()}`,
    { signal },
    20000,
  );
}

export type EnvironmentSync = { syncedAt: number | null; failed: boolean; refreshing?: boolean };

export async function listSessions(opts?: {
  refresh?: boolean;
  signal?: AbortSignal;
}): Promise<{ sessions: SessionListItem[]; sync?: EnvironmentSync; indexing?: IndexProgress }> {
  const params = environmentQuery(new URLSearchParams(), opts?.refresh === true);
  const query = params.toString();
  try {
    return await requestJson(
      query ? `/sessions?${query}` : "/sessions",
      { signal: opts?.signal },
      environmentTimeout(45_000),
    );
  } catch (error) {
    rethrowEnvironment(error);
  }
}

export async function getBehaviorSessions(
  behavior: OverviewSlice["key"],
  range: SessionRangeId,
  asOf: number,
  source: SessionSourceFilter,
  signal: AbortSignal,
): Promise<string[]> {
  const window = overviewQuery(range, asOf);
  const params = environmentQuery(new URLSearchParams({ behavior, source, as_of: new Date(asOf).toISOString() }));
  if (window.since) params.set("since", window.since);
  try {
    const response = await requestJson<{ sessionIds: string[] }>(
      `/sessions?${params}`, { signal }, environmentTimeout(20_000),
    );
    return response.sessionIds;
  } catch (error) {
    rethrowEnvironment(error);
  }
}

export async function getOverview(
  range: SessionRangeId = "7d",
  nowMs = Date.now(),
  source: SessionSourceFilter = "all",
  window?: { sinceMs: number; untilMs: number; days: number },
  model?: string,
  refresh = false,
): Promise<Overview> {
  const bucketedMs = Math.ceil(nowMs / 15_000) * 15_000;
  const query = window
    ? {
        since: new Date(window.sinceMs).toISOString(),
        days: window.days,
        until: new Date(window.untilMs).toISOString(),
      }
    : overviewQuery(range, bucketedMs);
  const params = new URLSearchParams({ as_of: new Date(bucketedMs).toISOString() });
  if (source !== "all") params.set("source", source);
  if (query.since) params.set("since", query.since);
  if ("until" in query && query.until) params.set("until", query.until);
  params.set("days", String(query.days));
  params.set(
    "timezone_offset_minutes",
    String(-new Date(nowMs).getTimezoneOffset()),
  );
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (timezone) params.set("timezone", timezone);
  if (model) params.set("model", model);
  environmentQuery(params, refresh);
  try {
    return await requestJson<Overview>(
      `/overview?${params.toString()}`,
      undefined,
      environmentTimeout(20_000),
    );
  } catch (error) {
    rethrowEnvironment(error);
  }
}

export type PricingSourceResult = {
  /** `ok`, or the engine error code for that price source. */
  status: string;
  asOf?: string;
  modelCount?: number;
};

export type ModelPricingUpdate = {
  asOf: string;
  modelCount: number;
  codex?: PricingSourceResult;
  qwen?: PricingSourceResult;
  sources?: Array<PricingSourceResult & { id: string; label: string }>;
};

export type PriceSheetRow = {
  id: string;
  input: number;
  cached: number;
  output: number;
  note: string;
  aliasOf?: string;
};

export type PriceSheetGroup = {
  id: string;
  label: string;
  asOf: string;
  unit: "credits" | "usd";
  unitLabel: string;
  note: string;
  rows: PriceSheetRow[];
};

export type IgnoredPriceEntry = {
  group: string;
  label: string;
  model: string;
};

export type PriceSheet = {
  groups: PriceSheetGroup[];
  ignored?: IgnoredPriceEntry[];
};

export function getPriceSheet(): Promise<PriceSheet> {
  return requestJson<PriceSheet>("/prices");
}

export function ignorePriceModel(group: string, model: string): Promise<{ ignored: boolean }> {
  return requestJson<{ ignored: boolean }>("/prices/ignore", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ group, model }),
  });
}

export function restorePriceModel(group: string, model: string): Promise<{ restored: boolean }> {
  return requestJson<{ restored: boolean }>("/prices/restore", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ group, model }),
  });
}

export async function updateModelPrices(): Promise<ModelPricingUpdate> {
  try {
    return await requestJson<ModelPricingUpdate>(
      "/pricing/update",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      },
      30_000,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("official_pricing_unavailable")) {
      throw new Error("无法连接 OpenAI Codex 官网价格页，请检查网络后重试。");
    }
    if (message.includes("qwen_pricing_unavailable")) {
      throw new Error("无法连接千问官方价格页，请检查网络后重试。");
    }
    if (message.includes("official_pricing_format_changed")) {
      throw new Error("官网价格表格式发生变化，未修改本地价格配置。");
    }
    if (message.includes("qwen_pricing_format_changed")) {
      throw new Error("千问官方价格表格式发生变化，未修改本地价格配置。");
    }
    if (message.includes("_pricing_unavailable")) {
      throw new Error("无法连接官方价格页，请检查网络后重试。");
    }
    if (message.includes("_pricing_format_changed")) {
      throw new Error("官方价格表格式发生变化，未修改本地价格配置。");
    }
    if (
      message.includes("rate_card_read_failed") ||
      message.includes("api_prices_read_failed")
    ) {
      throw new Error("无法读取本地模型价格配置文件。");
    }
    if (
      message.includes("rate_card_write_failed") ||
      message.includes("api_prices_write_failed")
    ) {
      throw new Error("本地价格配置写入失败，请检查文件权限。");
    }
    if (message.includes("pricing_recalculation_failed")) {
      throw new Error("重新计算本地成本失败，价格配置已恢复原样。");
    }
    if (message.includes("pricing_recalculation_rollback_failed")) {
      throw new Error("重新计价失败且配置回滚未完成，请检查本地价格配置。");
    }
    throw error;
  }
}

export async function getSession(id: string, signal?: AbortSignal): Promise<SessionSnapshot> {
  const query = environmentQuery(new URLSearchParams()).toString();
  try {
    return await requestJson<SessionSnapshot>(
      `/sessions/${encodeURIComponent(id)}${query ? `?${query}` : ""}`,
      { signal },
      environmentTimeout(20_000),
    );
  } catch (error) {
    rethrowEnvironment(error);
  }
}

export async function patchToggles(
  id: string,
  toggles: Partial<Record<WasteToggleId, boolean>>,
): Promise<SessionSnapshot> {
  const query = environmentQuery(new URLSearchParams()).toString();
  try {
    return await requestJson<SessionSnapshot>(
      `/sessions/${encodeURIComponent(id)}/waste-toggles${query ? `?${query}` : ""}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(toggles),
      },
      environmentTimeout(20_000),
    );
  } catch (error) {
    rethrowEnvironment(error);
  }
}

export async function deleteSession(id: string): Promise<void> {
  const query = environmentQuery(new URLSearchParams()).toString();
  try {
    await requestJson<{ deleted: boolean; id: string }>(
      `/sessions/${encodeURIComponent(id)}${query ? `?${query}` : ""}`,
      { method: "DELETE" },
      environmentTimeout(20_000),
    );
  } catch (error) {
    rethrowEnvironment(error);
  }
}

export async function importNdjson(
  filename: string,
  text: string,
): Promise<SessionSnapshot> {
  try {
    return await requestJson<SessionSnapshot>(
      "/import",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-ndjson",
          "X-Filename": encodeURIComponent(filename),
        },
        body: text,
      },
      120_000,
    );
  } catch (error) {
    const status = (error as { status?: number })?.status;
    if (status === 413)
      throw new Error("文件超过引擎的导入上限，请选择较小的记录。");
    if (status && status < 500)
      throw new Error(
        "无法识别会话记录，请确认文件来自 Codex、Claude Code、Cursor、pi、DeepSeek Harness、OpenCode、Antigravity 或 Mistral Vibe，且包含有效的 JSONL 内容。",
      );
    throw new Error(
      "导入结果尚未确认。请先检查会话列表，确认未导入后再重新选择文件。",
    );
  }
}

// Import returns a confirmed snapshot before a follow-up list refresh. Keep the
// new session visible even if that independent read temporarily fails.
export function sessionSummary(snapshot: SessionSnapshot): SessionListItem {
  const firstError = snapshot.parse_errors?.[0];
  return {
    id: snapshot.id,
    source: snapshot.source,
    sourceId: snapshot.sourceId,
    messageCount: snapshot.messageCount,
    parentId: snapshot.parentId,
    nickname: snapshot.nickname,
    cwd: snapshot.cwd,
    live: snapshot.live,
    model: snapshot.model,
    effort: snapshot.effort,
    startedAt: snapshot.startedAt,
    lastEventAt: snapshot.lastEventAt,
    cost: snapshot.cost,
    waste: snapshot.waste,
    parse_error: !!firstError,
    parse_error_offset: firstError?.offset,
    parse_error_message: firstError?.message,
    ledger_warning: snapshot.ledger_warning,
    toolsChars: snapshot.context?.tools.chars ?? 0,
    toolsCount: snapshot.context?.tools.items.length ?? 0,
    skillsChars: snapshot.context?.skills.chars ?? 0,
    skillsCount: snapshot.context?.skills.items.length ?? 0,
  };
}

export type StreamStatus = "connecting" | "open" | "error";

export type StreamEvent = {
  type: string;
  id: string;
  reason?: string;
};

export function openStream(
  onEvent: (e: StreamEvent) => void,
  onStatus?: (status: StreamStatus) => void,
): () => void {
  let stopped = false;
  let es: EventSource | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const attach = (source: EventSource): void => {
    const handler =
      (type: string) =>
      (ev: MessageEvent): void => {
        try {
          const data = JSON.parse(ev.data as string) as {
            id: string;
            reason?: string;
          };
          onEvent({ type, id: data.id, reason: data.reason });
        } catch {
          // ignore malformed events
        }
      };
    source.addEventListener("session_added", handler("session_added"));
    source.addEventListener("session_updated", handler("session_updated"));
    source.addEventListener("session_error", handler("session_error"));
  };

  const connect = (): void => {
    if (stopped) return;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
    // Capture the socket that owns these handlers: a late error from the
    // previous socket must not close or retry the replacement.
    const source = new EventSource("/stream");
    es = source;
    onStatus?.("connecting");
    source.onopen = () => {
      if (stopped || es !== source) return;
      onStatus?.("open");
      onEvent({ type: "resync", id: "*" });
    };
    source.onerror = () => {
      if (stopped || es !== source) return;
      const closed = source.readyState === EventSource.CLOSED;
      onStatus?.(closed ? "error" : "connecting");
      // Vite returns 500 when the engine is down; that closes EventSource for
      // good. Recreate so the UI recovers without a full page reload. Only one
      // retry may be pending — repeated error events must not spawn a second
      // socket that stop() would leave connected.
      if (!closed || retryTimer) return;
      source.close();
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        connect();
      }, 2_000);
    };
    attach(source);
  };

  connect();
  return () => {
    stopped = true;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
    es?.close();
  };
}
