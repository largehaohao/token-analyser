import { preview, sha256 } from "./hash.ts";
import { nativeCost } from "./native-pricing.ts";
import { effectiveRateCard, priceUsage, tokenPricingForModel } from "./rate-card.ts";
import { formatArgv } from "./exec-command.ts";
import { requestPerformance } from "./performance.ts";
import type {
  RolloutLine,
  SessionMeta,
  TokenUsage,
  ToolCall,
  Turn,
} from "./types.ts";

type TurnContext = {
  model: string | null;
  effort: string | null;
  fastMode: boolean;
  collaborationMode: string | null;
};

type PendingTool = {
  name: string;
  input: string;
  callId: string;
};

type WindowState = {
  promptParts: string[];
  pendingTools: PendingTool[];
  tools: ToolCall[];
  hasPatchApply: boolean;
  startedAt: string | null;
};

type PendingOwner = {
  pending: PendingTool;
  turn: Turn;
};

function usageEqual(a: TokenUsage, b: TokenUsage): boolean {
  return (
    a.input_tokens === b.input_tokens &&
    a.cached_input_tokens === b.cached_input_tokens &&
    a.cache_write_input_tokens === b.cache_write_input_tokens &&
    a.output_tokens === b.output_tokens &&
    a.reasoning_output_tokens === b.reasoning_output_tokens &&
    a.total_tokens === b.total_tokens
  );
}

function extractSubagentMeta(source: unknown): {
  parentId: string | null;
  nickname: string | null;
} {
  const sourceRecord = asRecord(source);
  const subagent = sourceRecord ? asRecord(sourceRecord.subagent) : null;
  const threadSpawn = subagent ? asRecord(subagent.thread_spawn) : null;
  if (!threadSpawn) {
    return { parentId: null, nickname: null };
  }
  return {
    parentId:
      typeof threadSpawn.parent_thread_id === "string"
        ? threadSpawn.parent_thread_id || null
        : null,
    nickname:
      typeof threadSpawn.agent_nickname === "string"
        ? threadSpawn.agent_nickname || null
        : null,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function canonicalToolName(value: unknown): string {
  const name = asString(value).trim();
  const lower = name.toLowerCase();
  if (/(^|[._]|__)exec(?:_command)?$/.test(lower)) return "exec";
  if (/(^|[._]|__)wait(?:_agent|_threads)?$/.test(lower)) return "wait_agent";
  if (/(^|[._]|__)list(?:_agents|_threads)?$/.test(lower)) return "list_agents";
  if (/(^|[._]|__)write_stdin$/.test(lower)) return "write_stdin";
  if (/(^|[._]|__)send_message(?:_to_thread)?$/.test(lower)) {
    return "send_message";
  }
  if (/(^|[._]|__)(?:spawn_agent|create_thread|fork_thread)$/.test(lower)) {
    return "spawn_agent";
  }
  if (/(^|[._]|__)followup_task$/.test(lower)) return "send_message";
  return name;
}

function joinArgv(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.length > 0) {
    return formatArgv(value);
  }
  return null;
}

function normalizeToolInput(value: unknown, toolName: string): string {
  const text = asString(value);
  if (toolName !== "exec" || !text) return text;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (Array.isArray(parsed)) return joinArgv(parsed) ?? text;
    const record = asRecord(parsed);
    if (record) {
      const cmd = joinArgv(record.cmd) ?? joinArgv(record.command);
      if (cmd) return cmd;
    }
  } catch {
    // The input may already be a plain shell command.
  }
  const embedded = extractEmbeddedExecCommand(text);
  return embedded ?? text;
}

function decodeJavaScriptString(source: string): string {
  let decoded = "";
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i]!;
    if (char !== "\\" || i + 1 >= source.length) {
      decoded += char;
      continue;
    }
    const escaped = source[++i]!;
    decoded +=
      escaped === "n"
        ? "\n"
        : escaped === "r"
          ? "\r"
          : escaped === "t"
            ? "\t"
            : escaped;
  }
  return decoded;
}

/** Extract only literal commands from an exec_command wrapper; never evaluates JS. */
function extractEmbeddedExecCommand(source: string): string | null {
  const marker = /\b(?:[\w$]+\.)?exec_command\s*\(\s*\{\s*(?:cmd|command)\s*:/g;
  const match = marker.exec(source);
  if (!match) return null;
  let index = match.index + match[0].length;
  while (/\s/.test(source[index] ?? "")) index += 1;
  const quote = source[index];
  if (quote !== "'" && quote !== '"' && quote !== "`") return null;
  index += 1;
  let value = "";
  for (; index < source.length; index += 1) {
    const char = source[index]!;
    if (char === "\\" && index + 1 < source.length) {
      value += char + source[++index]!;
      continue;
    }
    if (char === quote) return decodeJavaScriptString(value);
    value += char;
  }
  return null;
}

function normalizeToolOutput(output: string): string {
  const trimmed = output.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const record = asRecord(parsed);
      const nested = record?.output ?? record?.stdout;
      if (typeof nested === "string") return nested;
    } catch {
      // The output may be ordinary command output beginning with `{`.
    }
  }

  const marker = /\r?\n(?:Final output|final output):\r?\n/g;
  let found: RegExpExecArray | null = null;
  for (let match = marker.exec(output); match; match = marker.exec(output)) {
    found = match;
  }
  if (found) {
    const prefix = output.slice(0, found.index);
    if (/Process exited with code\s+\d+|\bexit_code\b/i.test(prefix)) {
      return output.slice(found.index + found[0].length);
    }
  }
  return output;
}

function recordedFastMode(payload: Record<string, unknown>): boolean | null {
  const tier = asString(payload.service_tier).trim().toLowerCase();
  if (tier) return tier === "fast" || tier === "priority";
  if (typeof payload.fast_mode === "boolean") return payload.fast_mode;
  if (typeof payload.speed === "string") {
    return payload.speed.toLowerCase() === "fast";
  }
  return null;
}

function extractTurnContext(
  payload: Record<string, unknown>,
  settingsFastMode = false,
): TurnContext {
  const collaboration = asRecord(payload.collaboration_mode);
  const settings = collaboration ? asRecord(collaboration.settings) : null;
  const effort =
    (typeof settings?.reasoning_effort === "string"
      ? settings.reasoning_effort
      : undefined) ??
    (typeof payload.effort === "string" ? payload.effort : undefined) ??
    null;
  const fastMode =
    recordedFastMode(payload) ??
    (settings ? recordedFastMode(settings) : null) ??
    settingsFastMode;
  const model =
    (typeof payload.model === "string" ? payload.model : undefined) ??
    (typeof settings?.model === "string" ? settings.model : undefined) ??
    null;
  return {
    model,
    effort,
    fastMode,
    collaborationMode: asString(collaboration?.mode) || null,
  };
}

type MeasuredUsage = {
  usage: TokenUsage;
  reasoningRecorded: boolean;
};

function extractUsage(value: unknown): MeasuredUsage | null {
  const record = asRecord(value);
  if (!record) return null;
  for (const key of [
    "input_tokens",
    "cached_input_tokens",
    "output_tokens",
    "total_tokens",
  ]) {
    if (typeof record[key] !== "number" || !Number.isFinite(record[key])) {
      return null;
    }
  }
  const usage: TokenUsage = {
    input_tokens: Number(record.input_tokens ?? 0),
    cached_input_tokens: Number(record.cached_input_tokens ?? 0),
    cache_write_input_tokens: Number(record.cache_write_input_tokens ?? 0),
    output_tokens: Number(record.output_tokens ?? 0),
    reasoning_output_tokens: Number(record.reasoning_output_tokens ?? 0),
    total_tokens: Number(record.total_tokens ?? 0),
  };
  const reasoningRecorded = typeof record.reasoning_output_tokens === "number" &&
    Number.isFinite(record.reasoning_output_tokens) && record.reasoning_output_tokens >= 0;
  return Object.values(usage).every(
    (item) => Number.isFinite(item) && item >= 0,
  ) && usage.cached_input_tokens <= usage.input_tokens
    ? { usage, reasoningRecorded }
    : null;
}

function extractUserText(payload: Record<string, unknown>): string {
  const content = payload.content;
  if (!Array.isArray(content)) return "";
  return content
    .map((item) => {
      const part = asRecord(item);
      return part?.type === "input_text" ? asString(part.text) : "";
    })
    .filter(Boolean)
    .join("\n");
}

function newWindow(): WindowState {
  return {
    promptParts: [],
    pendingTools: [],
    tools: [],
    hasPatchApply: false,
    startedAt: null,
  };
}

function finalizeTool(pending: PendingTool, output: string): ToolCall {
  const normalizedOutput = normalizeToolOutput(output);
  return {
    name: pending.name,
    input: pending.input,
    outputSha256: sha256(normalizedOutput),
    outputBytes: Buffer.byteLength(normalizedOutput, "utf8"),
    outputPreview: preview(normalizedOutput),
  };
}

function pairToolOutput(
  window: WindowState,
  outstanding: PendingOwner[],
  callId: string,
  output: string,
): void {
  let index = callId
    ? window.pendingTools.findIndex((tool) => tool.callId === callId)
    : window.pendingTools.length === 1
      ? 0
      : -1;
  if (index !== -1) {
    const [pending] = window.pendingTools.splice(index, 1);
    window.tools.push(finalizeTool(pending!, output));
    return;
  }

  index = callId
    ? outstanding.findIndex((owner) => owner.pending.callId === callId)
    : outstanding.length === 1
      ? 0
      : -1;
  if (index !== -1) {
    const [owner] = outstanding.splice(index, 1);
    owner!.turn.tools.push(finalizeTool(owner!.pending, output));
  }
}

function movePendingTools(window: WindowState, turn: Turn, outstanding: PendingOwner[]): void {
  for (const pending of window.pendingTools) {
    outstanding.push({ pending, turn });
  }
  window.pendingTools = [];
}

function withinSlack(actual: number, expected: number): boolean {
  return Math.abs(actual - expected) <= 1;
}

function accumulateEvent(
  event: RolloutLine,
  window: WindowState,
  armed: boolean,
  outstanding: PendingOwner[],
) {
  if (!armed) return;

  const payload = asRecord(event.payload) ?? {};

  if (event.type === "turn_context") {
    return;
  }

  if (event.type === "event_msg") {
    const type = payload.type;
    if (type === "task_started") {
      window.startedAt =
        asString(payload.started_at) || event.timestamp;
      return;
    }
    if (type === "user_message") {
      const text = asString(payload.message ?? payload.text ?? payload.content);
      if (text) window.promptParts.push(text);
      return;
    }
    if (type === "patch_apply_end") {
      window.hasPatchApply = true;
    }
    return;
  }

  if (event.type !== "response_item") return;

  const itemType = payload.type;
  if (itemType === "message" && payload.role === "user") {
    const text = extractUserText(payload);
    if (text) window.promptParts.push(text);
    return;
  }

  if (itemType === "custom_tool_call" || itemType === "function_call") {
    const fn = asRecord(payload.function);
    const name = canonicalToolName(payload.name ?? fn?.name);
    window.pendingTools.push({
      name,
      input: normalizeToolInput(
        payload.input ?? payload.arguments ?? fn?.arguments,
        name,
      ),
      callId: asString(payload.call_id),
    });
    return;
  }

  if (
    itemType === "custom_tool_call_output" ||
    itemType === "function_call_output"
  ) {
    pairToolOutput(
      window,
      outstanding,
      asString(payload.call_id),
      asString(payload.output),
    );
  }
}

export class LedgerBuilder {
  private sessionId: string;
  private readonly isSubagent: boolean;
  private readonly card = effectiveRateCard();
  private meta: SessionMeta;
  private turnContext: TurnContext = {
    model: null,
    effort: null,
    fastMode: false,
    collaborationMode: null,
  };
  private armed: boolean;
  private settingsFastMode = false;
  private window = newWindow();
  private outstanding: PendingOwner[] = [];
  private lastPrompt = "";
  private keptTurnCount = 0;
  private ledger_warning = false;
  private prevLastUsage: TokenUsage | null = null;
  private prevTotalUsage: TokenUsage | null = null;
  private runningInput = 0;
  private runningOutput = 0;
  private runningCached = 0;
  private turns: Turn[] = [];

  constructor(sessionId: string, opts: { isSubagent: boolean }) {
    this.sessionId = sessionId;
    this.isSubagent = opts.isSubagent;
    this.armed = !opts.isSubagent;
    this.meta = {
      id: sessionId,
      parentId: null,
      nickname: null,
      cwd: null,
      startedAt: null,
    };
  }

  identity(): { id: string; isSubagent: boolean } {
    return { id: this.sessionId, isSubagent: this.isSubagent };
  }

  consume(events: RolloutLine[]): void {
    for (const event of events) {
      const payload = asRecord(event.payload) ?? {};

      if (event.type === "session_meta") {
        const subagentMeta = extractSubagentMeta(payload.source);
        this.meta = {
          id: asString(payload.id ?? payload.session_id) || this.sessionId,
          parentId: subagentMeta.parentId,
          nickname: subagentMeta.nickname,
          cwd: (payload.cwd as string | null | undefined) ?? null,
          startedAt:
            (payload.started_at as string | null | undefined) ??
            event.timestamp,
        };
        this.sessionId = this.meta.id;
        continue;
      }

      if (event.type === "turn_context") {
        this.turnContext = extractTurnContext(payload, this.settingsFastMode);
        continue;
      }

      if (
        event.type === "event_msg" &&
        payload.type === "thread_settings_applied"
      ) {
        // Desktop logs record the tier here; turn_context often omits it.
        const threadId = asString(payload.thread_id);
        const settings = asRecord(payload.thread_settings);
        if (settings && (!threadId || threadId === this.sessionId)) {
          const mode = recordedFastMode(settings);
          if (mode != null) {
            this.settingsFastMode = mode;
            this.turnContext.fastMode = mode;
          }
          if (typeof settings.model === "string") {
            this.turnContext.model = settings.model;
          }
          if (typeof settings.reasoning_effort === "string") {
            this.turnContext.effort = settings.reasoning_effort;
          }
        }
        continue;
      }

      if (event.type === "event_msg" && payload.type === "task_started") {
        if (this.isSubagent) this.armed = true;
        accumulateEvent(event, this.window, this.armed, this.outstanding);
        continue;
      }

      if (
        event.type === "event_msg" &&
        payload.type === "token_count" &&
        this.armed
      ) {
        const info = asRecord(payload.info);
        const lastMeasurement = extractUsage(info?.last_token_usage);
        const totalMeasurement = extractUsage(info?.total_token_usage);
        if (!lastMeasurement || !totalMeasurement) {
          if (
            info &&
            (info.last_token_usage !== undefined ||
              info.total_token_usage !== undefined)
          ) {
            this.ledger_warning = true;
          }
          continue;
        }
        const lastUsage = lastMeasurement.usage;
        const totalUsage = totalMeasurement.usage;

        if (
          this.prevLastUsage &&
          this.prevTotalUsage &&
          usageEqual(lastUsage, this.prevLastUsage) &&
          usageEqual(totalUsage, this.prevTotalUsage)
        ) {
          continue;
        }

        this.keptTurnCount += 1;
        const turnId = `${this.sessionId}:${event.ordinal ?? this.keptTurnCount}`;
        const prompt = this.window.promptParts.join("\n") || this.lastPrompt;
        if (this.window.promptParts.length > 0) this.lastPrompt = prompt;

        const cardPricing = tokenPricingForModel(
          this.turnContext.model,
          this.card,
          this.turnContext.fastMode,
        );
        const cardCost = priceUsage(
          lastUsage,
          this.turnContext.model,
          this.card,
          this.turnContext.fastMode,
        );
        // Codex credits stay on the rate card. A routed model the card does
        // not list, such as Grok, falls back to the declared API catalog.
        const api = cardPricing ? null : nativeCost(lastUsage, this.turnContext.model);
        const turn: Turn = {
          id: turnId,
          sessionId: this.sessionId,
          startedAt: this.window.startedAt ?? event.timestamp,
          endedAt: event.timestamp,
          model: this.turnContext.model,
          effort: this.turnContext.effort,
          fastMode: this.turnContext.fastMode,
          pricing: api?.pricing ?? cardPricing,
          prompt,
          tools: this.window.tools,
          usage: lastUsage,
          usageRecorded: true,
          reasoning_recorded: lastMeasurement.reasoningRecorded,
          requestPerformance: requestPerformance(lastUsage.output_tokens, payload, info?.last_token_usage),
          cost: api?.pricing ? api.cost : cardCost,
          bucket: "other",
          labels: [],
          hasPatchApply: this.window.hasPatchApply,
          collaborationMode: this.turnContext.collaborationMode,
        };
        this.turns.push(turn);
        movePendingTools(this.window, turn, this.outstanding);

        this.prevLastUsage = lastUsage;
        this.prevTotalUsage = totalUsage;

        this.runningInput += lastUsage.input_tokens;
        this.runningOutput += lastUsage.output_tokens;
        this.runningCached += lastUsage.cached_input_tokens;

        if (
          !withinSlack(this.runningInput, totalUsage.input_tokens) ||
          !withinSlack(this.runningOutput, totalUsage.output_tokens) ||
          !withinSlack(this.runningCached, totalUsage.cached_input_tokens)
        ) {
          this.ledger_warning = true;
        }

        this.window = newWindow();
        continue;
      }

      accumulateEvent(event, this.window, this.armed, this.outstanding);
    }
  }

  snapshot(): {
    turns: Turn[];
    ledger_warning: boolean;
    fastMode: boolean;
    meta: SessionMeta;
  } {
    const turns = this.turns.map((turn) => ({
      ...turn,
      tools: [...turn.tools],
      labels: [...turn.labels],
    }));
    const turnById = new Map(turns.map((turn) => [turn.id, turn]));
    for (const owner of this.outstanding) {
      turnById.get(owner.turn.id)?.tools.push(finalizeTool(owner.pending, ""));
    }
    return {
      turns,
      ledger_warning: this.ledger_warning,
      fastMode: this.turnContext.fastMode,
      meta: this.meta,
    };
  }
}

export function buildLedger(
  events: RolloutLine[],
  sessionId: string,
  opts: { isSubagent: boolean },
): {
  turns: Turn[];
  ledger_warning: boolean;
  fastMode: boolean;
  meta: SessionMeta;
} {
  const builder = new LedgerBuilder(sessionId, opts);
  builder.consume(events);
  return builder.snapshot();
}
