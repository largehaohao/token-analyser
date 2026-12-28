import type { ContextProfile } from "./context-profile.ts";

export type {
  ContextBucket,
  ContextItem,
  ContextProfile,
} from "./context-profile.ts";

export type TokenUsage = {
  input_tokens: number;
  cached_input_tokens: number;
  cache_write_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
};

export type SessionSource = "codex" | "claude" | "cursor" | "pi" | "dsh" | "opencode" | "antigravity" | "vibe";

export type Cost = {
  raw: number;
  uncached_input: number;
  cached_input: number;
  output: number;
  credits: number | null;
  usd: number | null;
  /** Calls whose log contains no measured token usage. */
  unmeasured?: number;
};

/** Effective purchased-credit rates per million tokens for one call. */
export type TokenPricing = {
  mode: "standard" | "fast";
  multiplier: number;
  input: number;
  cached: number;
  output: number;
  unit?: "credits" | "usd";
  cacheWrite?: number;
};

export type TaskTiming = {
  id: string;
  startedAt: string | null;
  endedAt: string;
  durationMs: number | null;
  ttftMs: number | null;
  outputTokens: number | null;
};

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

/** How a request's output speed was obtained: logged by the source, derived
 * from the decode window (duration − TTFT), or from the whole request window. */
export type SpeedSource = "recorded" | "decode" | "duration";

/** Timing recorded for one model request, independent of task-level timing. */
export type RequestPerformance = {
  ttftMs: number | null;
  durationMs: number | null;
  outputTokensPerSecond: number | null;
  speedSource: SpeedSource | null;
};

export type Bucket =
  | "planning"
  | "reading"
  | "verification"
  | "code"
  | "reread"
  | "tooling"
  | "communication"
  | "waiting.poll"
  | "waiting.coord"
  | "other";

export type DetectorLabel = "poll_spin" | "reread_repeat" | "compaction_loop";

export type ToolCall = {
  name: string;
  input: string;
  outputSha256: string;
  outputBytes: number;
  outputPreview: string;
};

export type Turn = {
  id: string;
  sessionId: string;
  startedAt: string;
  endedAt: string;
  model: string | null;
  effort: string | null;
  /** Fast service tier recorded for this turn. */
  fastMode: boolean;
  pricing?: TokenPricing | null;
  usageRecorded?: boolean;
  /** False when the source did not record a numeric reasoning count. */
  reasoning_recorded?: boolean;
  response?: string;
  requestPerformance?: RequestPerformance;
  prompt: string;
  tools: ToolCall[];
  usage: TokenUsage;
  cost: Cost;
  bucket: Bucket;
  labels: DetectorLabel[];
  hasPatchApply: boolean;
  collaborationMode: string | null;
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

export const DEFAULT_WASTE_TOGGLES: Record<WasteToggleId, boolean> = {
  poll: true,
  reread: true,
  compaction_loop: true,
  idle_subagents: true,
  coord: false,
  healthy_subagents: false,
  planning: false,
  code: false,
};

export type TreeNode = {
  id: string;
  kind: "root" | "bucket" | "waiting" | "subagents" | "child";
  label: string;
  bucket?: Bucket;
  sessionId?: string;
  cost: Cost;
  percentOfParent: number;
  children: TreeNode[];
  turnIds: string[];
};

export type Suggestion = {
  id: string;
  kind: DetectorLabel | "compaction_loop_heavy";
  title: string;
  body: string;
  turnIds: string[];
};

export type ParseError = { offset: number; message: string };

export type RateCard = {
  as_of: string;
  source: string;
  usd_per_credit: number;
  usd_per_credit_source: string;
  /** Purchased-credit multiplier, separate from included subscription usage. */
  fast_multiplier: number;
  models: Record<
    string,
    {
      input: number;
      cached: number;
      output: number;
      fast_multiplier?: number;
    }
  >;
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
  /** Uploaded copies have a fixed end even when their mtime is recent. */
  finalized?: true;
  path: string;
  startedAt: string | null;
  lastEventAt: string | null;
  model: string | null;
  effort: string | null;
  ledger_warning: boolean;
  parse_errors: ParseError[];
  rate_limits: unknown | null;
  /** Quota measurements with their own event timestamps, independent of activity. */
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
  taskTimings?: TaskTiming[];
  performance?: PerformanceSummary;
};

/** Inputs to accounting, classification totals and timing. Snapshots also carry per-request evidence. */
export type AnalysisTurn = Pick<Turn,
  "id" | "startedAt" | "endedAt" | "model" | "bucket" | "labels" | "cost" | "usageRecorded" | "requestPerformance"
> & { usage: Pick<TokenUsage, "output_tokens"> };

export type AnalysisSession = Pick<SessionSnapshot,
  "id" | "nickname" | "source" | "startedAt" | "lastEventAt" | "live" | "ledger_warning" |
  "parse_errors" | "rateLimitSnapshots" | "taskTimings" | "toggles" | "cost" | "waste"
> & { turns: AnalysisTurn[]; children: AnalysisSession[] };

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
  unpricedRaw: number;
};

export type SessionMeta = {
  id: string;
  parentId: string | null;
  nickname: string | null;
  cwd: string | null;
  startedAt: string | null;
  /** Token counts the source itself measured, such as Cursor's context meter. */
  contextMeasurement?: ContextMeasurement | null;
};

/**
 * Token counts recorded by the source as a context measurement. Not billable
 * ledger tokens: they measure what the source had in context at its last update.
 */
export type ContextMeasurement = {
  usedTokens: number | null;
  limitTokens: number | null;
  usagePercent: number | null;
  source: string;
  categories: { id: string; label: string; tokens: number }[];
};

export type RolloutLine = {
  [key: string]: unknown;
  timestamp: string;
  type: string;
  ordinal?: number;
  payload?: Record<string, unknown>;
};

export function emptyCost(): Cost {
  return {
    raw: 0,
    uncached_input: 0,
    cached_input: 0,
    output: 0,
    credits: 0,
    usd: 0,
  };
}

export function addCost(a: Cost, b: Cost): Cost {
  const credits =
    a.credits == null || b.credits == null ? null : a.credits + b.credits;
  const usd = a.usd == null || b.usd == null ? null : a.usd + b.usd;
  return {
    raw: a.raw + b.raw,
    uncached_input: a.uncached_input + b.uncached_input,
    cached_input: a.cached_input + b.cached_input,
    output: a.output + b.output,
    credits,
    usd,
    ...((a.unmeasured ?? 0) + (b.unmeasured ?? 0) > 0
      ? { unmeasured: (a.unmeasured ?? 0) + (b.unmeasured ?? 0) } : {}),
  };
}

/** Sum tokens always; keep known money and skip unpriced children. */
export function addKnownCost(a: Cost, b: Cost): Cost {
  const aMoney = moneyFields(a);
  const bMoney = moneyFields(b);
  const credits =
    aMoney.credits == null
      ? bMoney.credits
      : bMoney.credits == null
        ? aMoney.credits
        : aMoney.credits + bMoney.credits;
  const usd =
    aMoney.usd == null
      ? bMoney.usd
      : bMoney.usd == null
        ? aMoney.usd
        : aMoney.usd + bMoney.usd;
  return {
    raw: a.raw + b.raw,
    uncached_input: a.uncached_input + b.uncached_input,
    cached_input: a.cached_input + b.cached_input,
    output: a.output + b.output,
    credits,
    usd,
    ...((a.unmeasured ?? 0) + (b.unmeasured ?? 0) > 0
      ? { unmeasured: (a.unmeasured ?? 0) + (b.unmeasured ?? 0) } : {}),
  };
}

function moneyFields(cost: Cost): { credits: number | null; usd: number | null } {
  if (cost.raw === 0 && cost.credits === 0 && cost.usd === 0) {
    return { credits: null, usd: null };
  }
  return { credits: cost.credits, usd: cost.usd };
}

export function emptyMaybeCost(): Cost {
  return {
    raw: 0,
    uncached_input: 0,
    cached_input: 0,
    output: 0,
    credits: null,
    usd: null,
  };
}
