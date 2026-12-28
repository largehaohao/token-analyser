import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { preview, sha256 } from "./hash.ts";
import { nativeCost } from "./native-pricing.ts";
import { requestPerformance } from "./performance.ts";
import type {
  ContextMeasurement,
  ParseError,
  RolloutLine,
  TokenUsage,
  ToolCall,
  Turn,
} from "./types.ts";
import type { NativeSession } from "./session-adapters.ts";

const VIBE_STORE_PREFIX = "mistral.vibe.unified-session-store/";
const MAGPIE_END_WINDOW_MS = 10_000;
export const VIBE_PARSE_REVISION = 2;

type MagpieTiming = {
  startMs: number;
  ms: number;
  ttftMs: number | null;
  model: string;
};

type MagpieIndex = Map<string, MagpieTiming[]>;

let cachedMagpie: {
  filePath: string;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  index: MagpieIndex;
} | null = null;

function record(value: unknown): Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function number(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function iso(value: unknown): string {
  const ms = typeof value === "number" ? value : Date.parse(text(value));
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : "";
}

function quoted(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function readJsonObject(filePath: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    return parsed != null && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function fileStat(filePath: string): { size: number; mtimeMs: number } | null {
  try {
    const st = statSync(filePath);
    return st.isFile() ? { size: st.size, mtimeMs: st.mtimeMs } : null;
  } catch {
    return null;
  }
}

function fallbackMtime(filePath: string): string {
  const st = fileStat(filePath);
  return st ? new Date(st.mtimeMs).toISOString() : "";
}

export function isVibeCurrentPath(filePath: string): boolean {
  if (path.basename(filePath) !== "CURRENT") return false;
  const sessionDir = path.dirname(filePath);
  const unifiedDir = path.dirname(sessionDir);
  return path.basename(unifiedDir) === "unified";
}

export function isVibeJournalPath(filePath: string): boolean {
  if (!filePath.toLowerCase().endsWith(".jsonl")) return false;
  const journalDir = path.dirname(filePath);
  if (path.basename(journalDir) !== "journal") return false;
  const sessionDir = path.dirname(journalDir);
  const unifiedDir = path.dirname(sessionDir);
  return path.basename(unifiedDir) === "unified";
}

export function isVibeCurrentStore(filePath: string): boolean {
  if (!isVibeCurrentPath(filePath)) return false;
  const data = readJsonObject(filePath);
  return typeof data?.store_format === "string" && data.store_format.startsWith(VIBE_STORE_PREFIX);
}

export function isVibeDuplicateLog(filePath: string): boolean {
  if (!isVibeJournalPath(filePath)) return false;
  const sessionDir = path.dirname(path.dirname(filePath));
  return existsSync(path.join(sessionDir, "CURRENT"));
}

export function isVibeEvent(events: RolloutLine[], filePath = ""): boolean {
  if (events.some((event) =>
    event.type === "vibe_session" ||
    typeof event.recovery_journal_record_version === "number"
  )) {
    return true;
  }
  return isVibeCurrentPath(filePath) || isVibeJournalPath(filePath);
}

export function magpieUsagePath(): string {
  return process.env.MAGPIE_USAGE_PATH?.trim() ||
    path.join(process.env.XDG_CONFIG_HOME ?? path.join(homedir(), ".config"), "magpie", "usage.jsonl");
}

export function vibeTimingSidecarStat(): { size: number; mtimeMs: number } {
  return fileStat(magpieUsagePath()) ?? { size: 0, mtimeMs: 0 };
}

function loadMagpieIndex(): MagpieIndex {
  const filePath = magpieUsagePath();
  let st;
  try {
    st = statSync(filePath);
    if (!st.isFile()) return new Map();
  } catch {
    return new Map();
  }
  if (
    cachedMagpie &&
    cachedMagpie.filePath === filePath &&
    cachedMagpie.ino === st.ino &&
    cachedMagpie.size === st.size &&
    cachedMagpie.mtimeMs === st.mtimeMs &&
    cachedMagpie.ctimeMs === st.ctimeMs
  ) {
    return cachedMagpie.index;
  }
  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch {
    return new Map();
  }
  const index: MagpieIndex = new Map();
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!line || !line.includes('"vibe"')) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const entry = record(parsed);
    if (entry.agent !== "vibe") continue;
    if (entry.status != null && entry.status !== 200) continue;
    const startMs = Date.parse(text(entry.t));
    const ms = number(entry.ms);
    const inTokens = number(entry.in);
    const cacheRead = entry.cache_read == null ? 0 : number(entry.cache_read);
    const outTokens = number(entry.out);
    if (!Number.isFinite(startMs) || ms == null || ms <= 0) continue;
    if (inTokens == null || cacheRead == null || outTokens == null) continue;
    const ttftMs = entry.ttft_ms == null ? null : number(entry.ttft_ms);
    const key = `${inTokens}:${cacheRead}:${outTokens}`;
    const timing: MagpieTiming = {
      startMs,
      ms,
      ttftMs,
      model: text(entry.model),
    };
    const bucket = index.get(key);
    if (bucket) bucket.push(timing);
    else index.set(key, [timing]);
  }
  cachedMagpie = {
    filePath,
    ino: st.ino,
    size: st.size,
    mtimeMs: st.mtimeMs,
    ctimeMs: st.ctimeMs,
    index,
  };
  return index;
}

function modelMatchesSuffix(turnModel: string | null, magpieModel: string): boolean {
  if (!turnModel || !magpieModel) return false;
  return turnModel === magpieModel || turnModel.endsWith(`/${magpieModel}`);
}

function matchMagpieTiming(
  usage: TokenUsage | null,
  endedAt: string,
  model: string | null,
  index: MagpieIndex,
  used: Set<MagpieTiming>,
): MagpieTiming | null {
  if (!usage || !endedAt) return null;
  const endedMs = Date.parse(endedAt);
  if (!Number.isFinite(endedMs)) return null;
  const key = `${usage.input_tokens - usage.cached_input_tokens}:${usage.cached_input_tokens}:${usage.output_tokens}`;
  const candidates = index.get(key);
  if (!candidates || candidates.length === 0) return null;
  let best: MagpieTiming | null = null;
  let bestDiff = Infinity;
  let bestModelMatch = false;
  for (const candidate of candidates) {
    if (used.has(candidate)) continue;
    const diff = Math.abs((candidate.startMs + candidate.ms) - endedMs);
    if (diff > MAGPIE_END_WINDOW_MS) continue;
    const modelMatch = modelMatchesSuffix(model, candidate.model);
    if (diff < bestDiff || (diff === bestDiff && modelMatch && !bestModelMatch)) {
      best = candidate;
      bestDiff = diff;
      bestModelMatch = modelMatch;
    }
  }
  if (best) used.add(best);
  return best;
}

export function vibeSidecarStat(filePath: string): { size: number; mtimeMs: number } {
  if (!isVibeCurrentPath(filePath)) return { size: 0, mtimeMs: 0 };
  const sessionDir = path.dirname(filePath);
  let size = 0;
  let mtimeMs = 0;
  const summary = fileStat(path.join(sessionDir, "listing-summary.json"));
  if (summary) {
    size += summary.size;
    mtimeMs = Math.max(mtimeMs, summary.mtimeMs);
  }
  const journalDir = path.join(sessionDir, "journal");
  try {
    for (const name of readdirSync(journalDir)) {
      if (!name.toLowerCase().endsWith(".jsonl")) continue;
      const st = fileStat(path.join(journalDir, name));
      if (!st) continue;
      size += st.size;
      mtimeMs = Math.max(mtimeMs, st.mtimeMs);
    }
  } catch {
    // Journal directory may not exist yet or may be inaccessible.
  }
  return { size, mtimeMs };
}

export function vibeCanonicalPath(filePath: string): string {
  let sessionDir: string | null = null;
  if (isVibeJournalPath(filePath)) {
    sessionDir = path.dirname(path.dirname(filePath));
  } else if (
    path.basename(filePath) === "listing-summary.json" &&
    path.basename(path.dirname(path.dirname(filePath))) === "unified"
  ) {
    sessionDir = path.dirname(filePath);
  }
  if (!sessionDir) return filePath;
  const current = path.join(sessionDir, "CURRENT");
  return existsSync(current) ? current : filePath;
}

function safeGenerationDir(sessionDir: string, generation: unknown): string | null {
  const gen = text(generation).trim();
  if (!gen || gen === "." || gen === ".." || gen.includes("/") || gen.includes("\\")) return null;
  return path.join(sessionDir, "generations", gen);
}

function readVibeMetadata(
  sessionDir: string,
  current?: Record<string, unknown> | null,
): Record<string, unknown> {
  const listing = readJsonObject(path.join(sessionDir, "listing-summary.json"));
  const meta = readJsonObject(path.join(sessionDir, "meta.json"));
  const genDir = current ? safeGenerationDir(sessionDir, current.generation) : null;
  const checkpoint = genDir ? readJsonObject(path.join(genDir, "checkpoint.json")) : null;
  const projection = genDir ? readJsonObject(path.join(genDir, "projection-state.json")) : null;
  const runtime = genDir ? readJsonObject(path.join(genDir, "runtime-state.json")) : null;

  const listingEntry = record(listing?.entry);
  const listingSession = record(listingEntry.session);
  const listingMeta = record(listingEntry.metadata);
  const projectionSession = record(record(projection?.snapshot).session);
  const runtimeMeta = record(runtime?.session_metadata);
  const runtimeIdentity = record(runtime?.identity);
  const metaEnv = record(meta?.environment);
  const metaConfig = record(meta?.config);

  const sessionId =
    text(current?.session_id) ||
    text(projectionSession.id) ||
    text(listingSession.id) ||
    text(meta?.session_id) ||
    path.basename(sessionDir);
  const parentSessionId =
    text(runtimeMeta.parent_session_id) ||
    text(runtimeIdentity.parent_session_id) ||
    text(projectionSession.parentSessionId) ||
    text(listingSession.parentSessionId) ||
    text(listingMeta.parent_session_id) ||
    text(meta?.parent_session_id) ||
    null;
  const title =
    text(projectionSession.title) ||
    text(listingSession.title) ||
    text(meta?.title) ||
    null;
  const previewText =
    text(projectionSession.preview) ||
    text(listingSession.preview) ||
    "";
  const cwd =
    text(runtimeMeta.cwd) ||
    text(listingMeta.cwd) ||
    text(metaEnv.working_directory) ||
    text(meta?.origin_directory) ||
    null;
  const model =
    text(runtimeMeta.active_model) ||
    text(listingMeta.active_model) ||
    text(metaConfig.active_model) ||
    text(metaConfig.model_name) ||
    null;
  const effort =
    text(runtimeMeta.reasoning_effort) ||
    text(listingMeta.reasoning_effort) ||
    null;
  const startedAt =
    iso(projectionSession.createdAt) ||
    iso(listingSession.createdAt) ||
    iso(meta?.start_time) ||
    null;
  const updatedAt =
    iso(projectionSession.updatedAt) ||
    iso(listingSession.updatedAt) ||
    iso(meta?.end_time) ||
    null;

  const checkpointUsage = checkpoint?.committed_token_usage ?? null;
  // Never fall back to meta.json.token_usage because it can be stale.
  const tokenUsage = projectionSession.tokenUsage ?? listingSession.tokenUsage ?? null;
  const contextUsage = projectionSession.contextUsage ?? listingSession.contextUsage ?? null;
  const snapshotSequence = current ? number(current.snapshot_sequence) : null;

  return {
    type: "vibe_session",
    timestamp: startedAt ?? "",
    session_id: sessionId,
    parent_session_id: parentSessionId,
    title,
    preview: previewText,
    cwd,
    model,
    effort,
    started_at: startedAt,
    updated_at: updatedAt,
    snapshot_sequence: snapshotSequence,
    checkpoint_token_usage: checkpointUsage,
    token_usage: tokenUsage,
    context_usage: contextUsage,
  };
}

export function readVibeSession(filePath: string): { events: RolloutLine[]; parse_errors: ParseError[] } {
  const current = readJsonObject(filePath);
  if (!current || typeof current.store_format !== "string" || !current.store_format.startsWith(VIBE_STORE_PREFIX)) {
    return { events: [], parse_errors: [{ offset: 0, message: "not_vibe_store" }] };
  }
  const sessionDir = path.dirname(filePath);
  const header = readVibeMetadata(sessionDir, current) as RolloutLine;
  const events: RolloutLine[] = [header];
  const parse_errors: ParseError[] = [];

  const journalDir = path.join(sessionDir, "journal");
  let segments: string[] = [];
  try {
    segments = readdirSync(journalDir)
      .filter((name) => name.toLowerCase().endsWith(".jsonl"))
      .sort();
  } catch {
    return { events, parse_errors };
  }

  let baseOffset = 0;
  for (const name of segments) {
    const segPath = path.join(journalDir, name);
    let raw: Buffer;
    try {
      raw = readFileSync(segPath);
    } catch (error) {
      parse_errors.push({
        offset: baseOffset,
        message: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    if (raw.length === 0) continue;
    const textContent = raw.toString("utf8");
    let offset = baseOffset;
    for (const rawLine of textContent.split("\n")) {
      const line = rawLine.replace(/\r$/, "");
      const lineBytes = Buffer.byteLength(rawLine, "utf8") + 1;
      if (!line.trim()) {
        offset += lineBytes;
        continue;
      }
      try {
        const parsed = JSON.parse(line) as unknown;
        if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Vibe journal record must be a JSON object");
        }
        const obj = parsed as Record<string, unknown>;
        const payload = record(obj.payload);
        const detTime = record(record(payload.input).determinism).time_unix_ms;
        events.push({
          ...obj,
          timestamp: iso(detTime) || text(obj.timestamp),
          type: text(obj.type) || "vibe_record",
        });
      } catch (error) {
        parse_errors.push({
          offset,
          message: error instanceof Error ? error.message : String(error),
        });
      }
      offset += lineBytes;
    }
    baseOffset += raw.length;
  }

  return { events, parse_errors };
}

function emptyUsage(): TokenUsage {
  return {
    input_tokens: 0,
    cached_input_tokens: 0,
    cache_write_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 0,
  };
}

type VibeUsage = {
  usage: TokenUsage;
  reasoningRecorded: boolean;
};

function vibeUsage(value: unknown): VibeUsage | null {
  const usage = record(value);
  const input = number(usage.input_tokens ?? usage.inputTokens);
  const output = number(usage.output_tokens ?? usage.outputTokens);
  if (input == null || output == null) return null;
  const cached = number(usage.cached_input_tokens ?? usage.cachedInputTokens) ?? 0;
  if (cached > input) return null;
  const write = number(usage.cache_write_tokens ?? usage.cacheWriteTokens) ?? 0;
  const reasoning = number(usage.reasoning_tokens ?? usage.reasoningTokens);
  return {
    usage: {
      input_tokens: input,
      cached_input_tokens: cached,
      cache_write_input_tokens: write,
      output_tokens: output,
      reasoning_output_tokens: reasoning ?? 0,
      total_tokens: input + output,
    },
    reasoningRecorded: reasoning != null,
  };
}

function vibeContextMeasurement(value: unknown): ContextMeasurement | null {
  const cu = record(value);
  const input = number(cu.inputTokens ?? cu.input_tokens) ?? 0;
  const cached = number(cu.cachedInputTokens ?? cu.cached_input_tokens) ?? 0;
  const output = number(cu.outputTokens ?? cu.output_tokens) ?? 0;
  const total = number(cu.totalTokens ?? cu.total_tokens) ?? (input + output);
  if ((total === 0 && input === 0 && output === 0) || cached > input) return null;
  return {
    usedTokens: total,
    limitTokens: null,
    usagePercent: null,
    source: "vibe",
    categories: [
      { id: "input", label: "未缓存输入", tokens: input - cached },
      { id: "cache_read", label: "缓存读取", tokens: cached },
      { id: "output", label: "输出", tokens: output },
    ].filter((item) => item.tokens > 0),
  };
}

function vibeTextContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.map((item) => text(record(item).text)).filter(Boolean).join("\n");
}

function vibeResponseText(parts: unknown[]): string {
  const texts: string[] = [];
  const reasonings: string[] = [];
  for (const part of parts) {
    const item = record(part);
    const kind = text(item.type);
    if (kind === "text") {
      const value = text(item.text);
      if (value) texts.push(value);
    } else if (kind === "reasoning") {
      const value = vibeTextContent(item.content);
      if (value) reasonings.push(value);
    }
  }
  if (texts.length > 0) return texts.join("\n");
  return reasonings.join("\n");
}

function mapVibeTool(name: string, args: unknown): { name: string; input: string; write: boolean } {
  const data = record(args);
  const lower = name.toLowerCase();
  if (["bash", "shell"].includes(lower)) {
    return {
      name: "exec",
      input: text(data.command ?? data.cmd) || text(args) || JSON.stringify(args ?? {}),
      write: false,
    };
  }
  if (["read_file", "read"].includes(lower)) {
    return {
      name: "exec",
      input: `cat ${quoted(text(data.file_path ?? data.path ?? data.target_file))}`,
      write: false,
    };
  }
  if (["grep", "search", "glob"].includes(lower)) {
    return {
      name: "exec",
      input: `rg ${quoted(text(data.pattern ?? data.query))} ${quoted(text(data.path))}`,
      write: false,
    };
  }
  if (["write_file", "edit", "edit_file", "apply_patch", "str_replace"].includes(lower)) {
    return {
      name: "apply_patch",
      input: typeof args === "string" ? args : JSON.stringify(args ?? {}),
      write: true,
    };
  }
  if (["task", "subagent", "agent"].includes(lower)) {
    return {
      name: "spawn_agent",
      input: typeof args === "string" ? args : JSON.stringify(args ?? {}),
      write: false,
    };
  }
  return {
    name: name || "tool",
    input: typeof args === "string" ? args : JSON.stringify(args ?? {}),
    write: false,
  };
}

export function parseVibeSession(events: RolloutLine[], filePath: string): NativeSession {
  const existingHeader = events.find((event) => event.type === "vibe_session");
  const sessionDir = isVibeCurrentPath(filePath)
    ? path.dirname(filePath)
    : isVibeJournalPath(filePath)
      ? path.dirname(path.dirname(filePath))
      : null;
  const header = existingHeader ?? (sessionDir ? readVibeMetadata(sessionDir) as RolloutLine : undefined);

  const sourceId =
    text(header?.session_id) ||
    (sessionDir ? path.basename(sessionDir) : "") ||
    path.basename(filePath).replace(/\.(jsonl|ndjson)$/i, "");
  const id = `vibe:${sourceId}`;
  const parentRaw = text(header?.parent_session_id).trim();
  const parentId = parentRaw && parentRaw !== sourceId ? `vibe:${parentRaw}` : null;
  const title = text(header?.title).trim() || null;
  const previewText = text(header?.preview);
  const cwd = text(header?.cwd).trim() || null;
  const model = text(header?.model).trim() || null;
  const effort = text(header?.effort).trim() || null;
  const headerStartedAt = iso(header?.started_at) || null;
  const headerUpdatedAt = iso(header?.updated_at) || null;

  // Deduplicate append-only journal records by numeric sequence.
  const bySeq = new Map<number, RolloutLine>();
  for (const event of events) {
    if (event.type === "vibe_session") continue;
    const seq = event.sequence;
    if (typeof seq !== "number" || !Number.isFinite(seq)) continue;
    if (!bySeq.has(seq)) bySeq.set(seq, event);
  }
  const ordered = [...bySeq.entries()].sort((a, b) => a[0] - b[0]);

  // Pass 1: collect tool outputs keyed by call_id.
  const outputs = new Map<string, string>();
  for (const [, event] of ordered) {
    if (event.type !== "core_input") continue;
    const command = record(record(record(event.payload).input).command);
    const cmdType = text(command.type);
    const callId = text(command.call_id);
    if (!callId) continue;
    if (cmdType === "tool_succeeded") {
      outputs.set(callId, vibeTextContent(record(command.result).content));
    } else if (cmdType === "tool_failed") {
      const err = record(record(command.result).error);
      outputs.set(callId, [text(err.code), text(err.message)].filter(Boolean).join(": "));
    }
  }

  // Pass 2: walk core_input events in sequence order.
  const magpieIndex = loadMagpieIndex();
  const usedMagpie = new Set<MagpieTiming>();
  let prompt = "";
  let promptAt = "";
  let firstEventAt = "";
  let lastJournalAt = "";
  let messageCount = 0;
  const turnEntries: Array<{ seq: number; turn: Turn }> = [];

  for (const [seq, event] of ordered) {
    if (event.type !== "core_input") continue;
    const input = record(record(event.payload).input);
    const at = iso(record(input.determinism).time_unix_ms) || iso(event.timestamp);
    if (at) {
      if (!firstEventAt) firstEventAt = at;
      lastJournalAt = at;
    }
    const command = record(input.command);
    const cmdType = text(command.type);
    if (cmdType === "user_message") {
      messageCount += 1;
      const next = vibeTextContent(command.content);
      if (next) {
        prompt = next;
        promptAt = at || promptAt;
      }
      continue;
    }
    if (cmdType !== "completion_succeeded") continue;
    messageCount += 1;
    const result = record(command.result);
    const parts = Array.isArray(result.parts) ? result.parts : [];
    const measured = vibeUsage(result.usage);
    const usage = measured?.usage ?? null;
    let write = false;
    const tools: ToolCall[] = [];
    for (const part of parts) {
      const item = record(part);
      if (text(item.type) !== "tool_call") continue;
      let args: unknown = item.arguments_json;
      if (typeof args === "string") {
        try { args = JSON.parse(args); } catch { /* keep raw string */ }
      }
      const mapped = mapVibeTool(text(item.name), args);
      write ||= mapped.write;
      const output = outputs.get(text(item.id)) ?? "";
      tools.push({
        name: mapped.name,
        input: mapped.input,
        outputSha256: sha256(output),
        outputBytes: Buffer.byteLength(output, "utf8"),
        outputPreview: preview(output),
      });
    }
    const native = nativeCost(usage, model);
    const actionId = text(command.action_id);
    const endedAt = at || headerUpdatedAt || "";
    const magpieMatch = matchMagpieTiming(usage, endedAt, model, magpieIndex, usedMagpie);
    turnEntries.push({
      seq,
      turn: {
        id: `${id}:${actionId || seq}`,
        sessionId: id,
        startedAt: promptAt || endedAt,
        endedAt,
        model,
        effort,
        fastMode: false,
        pricing: native.pricing,
        usageRecorded: usage != null,
        reasoning_recorded: measured?.reasoningRecorded ?? false,
        requestPerformance: magpieMatch
          ? requestPerformance(usage?.output_tokens ?? null, {
            duration_ms: magpieMatch.ms,
            ...(magpieMatch.ttftMs != null ? { ttft_ms: magpieMatch.ttftMs } : {}),
          })
          : requestPerformance(usage?.output_tokens ?? null),
        prompt,
        response: vibeResponseText(parts),
        tools,
        usage: usage ?? emptyUsage(),
        cost: native.cost,
        bucket: "other",
        labels: [],
        hasPatchApply: write,
        collaborationMode: null,
      },
    });
  }

  const startedAt = headerStartedAt || firstEventAt || null;
  const lastEventAt = lastJournalAt || headerUpdatedAt || fallbackMtime(filePath) || null;
  const turns = turnEntries.map((entry) => entry.turn);

  // Reconcile compacted journals against checkpoint committed_token_usage at snapshot_sequence.
  const checkpointUsage = vibeUsage(header?.checkpoint_token_usage)?.usage ?? null;
  const snapshotSequence = number(header?.snapshot_sequence);
  const summaryAt = startedAt || firstEventAt || lastEventAt || "";
  if (checkpointUsage != null && snapshotSequence != null) {
    let sumInput = 0;
    let sumCached = 0;
    let sumOutput = 0;
    for (const entry of turnEntries) {
      if (entry.seq > snapshotSequence || !entry.turn.usageRecorded) continue;
      sumInput += entry.turn.usage.input_tokens;
      sumCached += entry.turn.usage.cached_input_tokens;
      sumOutput += entry.turn.usage.output_tokens;
    }
    const deltaInput = Math.max(0, checkpointUsage.input_tokens - sumInput);
    const deltaOutput = Math.max(0, checkpointUsage.output_tokens - sumOutput);
    const deltaCached = Math.min(deltaInput, Math.max(0, checkpointUsage.cached_input_tokens - sumCached));
    if (deltaInput > 0 || deltaOutput > 0) {
      const deltaUsage: TokenUsage = {
        input_tokens: deltaInput,
        cached_input_tokens: deltaCached,
        cache_write_input_tokens: 0,
        output_tokens: deltaOutput,
        reasoning_output_tokens: 0,
        total_tokens: deltaInput + deltaOutput,
      };
      const native = nativeCost(deltaUsage, model);
      turns.unshift({
        id: `${id}:checkpoint`,
        sessionId: id,
        startedAt: summaryAt,
        endedAt: summaryAt,
        model,
        effort,
        fastMode: false,
        pricing: native.pricing,
        usageRecorded: true,
        reasoning_recorded: false,
        requestPerformance: requestPerformance(deltaOutput || null),
        prompt: previewText,
        response: "",
        tools: [],
        usage: deltaUsage,
        cost: native.cost,
        bucket: "other",
        labels: [],
        hasPatchApply: false,
        collaborationMode: null,
      });
    }
  } else if (turns.length === 0) {
    const summaryMeasurement = vibeUsage(header?.token_usage);
    const summaryUsage = summaryMeasurement?.usage ?? null;
    if (summaryUsage != null && (summaryUsage.input_tokens > 0 || summaryUsage.output_tokens > 0)) {
      const native = nativeCost(summaryUsage, model);
      turns.push({
        id: `${id}:checkpoint`,
        sessionId: id,
        startedAt: summaryAt,
        endedAt: summaryAt,
        model,
        effort,
        fastMode: false,
        pricing: native.pricing,
        usageRecorded: true,
        reasoning_recorded: summaryMeasurement?.reasoningRecorded ?? false,
        requestPerformance: requestPerformance(summaryUsage.output_tokens || null),
        prompt: previewText,
        response: "",
        tools: [],
        usage: summaryUsage,
        cost: native.cost,
        bucket: "other",
        labels: [],
        hasPatchApply: false,
        collaborationMode: null,
      });
    }
  }

  return {
    source: "vibe",
    sourceId,
    meta: {
      id,
      parentId,
      nickname: title,
      cwd,
      startedAt,
      contextMeasurement: vibeContextMeasurement(header?.context_usage),
    },
    turns,
    messageCount,
    lastEventAt,
    taskTimings: [],
    model,
  };
}
