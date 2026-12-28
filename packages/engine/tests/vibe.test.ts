import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, mkdtempSync, mkdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ingestFile, readJsonlFile } from "../src/ingest.ts";
import { resolveImportTarget } from "../src/import-path.ts";
import { collectSessionFiles, isDiscoveredSessionFile } from "../src/session-files.ts";
import { detectSource } from "../src/session-adapters.ts";
import { fileFingerprint, fingerprintsMatch } from "../src/store-dump.ts";
import {
  VIBE_PARSE_REVISION,
  isVibeCurrentStore,
  readVibeSession,
  vibeCanonicalPath,
  vibeSidecarStat,
} from "../src/vibe.ts";

const dirs: string[] = [];
beforeEach(() => {
  vi.stubEnv("MAGPIE_USAGE_PATH", path.join(tmpdir(), "ta-vibe-no-magpie-usage.jsonl"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function journalRecord(sequence: number, timeUnixMs: number, command: Record<string, unknown>): string {
  return JSON.stringify({
    recovery_journal_record_version: 1,
    sequence,
    type: "core_input",
    payload: {
      input: {
        determinism: { time_unix_ms: timeUnixMs },
        command,
      },
    },
    record_sha256: `sha-${sequence}`,
    previous_record_sha256: sequence > 1 ? `sha-${sequence - 1}` : null,
  });
}

function makeUnifiedSession(root: string, id: string): string {
  const dir = path.join(root, "logs", "session", "unified", id);
  mkdirSync(path.join(dir, "journal"), { recursive: true });
  return dir;
}

describe("mistral vibe sessions", () => {
  it("parses a full uncompacted journal with exact tokens, tool pairing, context meter, and null timing", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ta-vibe-full-"));
    dirs.push(root);
    const id = "11111111-1111-1111-1111-111111111111";
    const parentId = "00000000-0000-0000-0000-000000000000";
    const dir = makeUnifiedSession(root, id);
    const gen = "0000000000000004";
    const genDir = path.join(dir, "generations", gen);
    mkdirSync(genDir, { recursive: true });

    const current = path.join(dir, "CURRENT");
    writeFileSync(current, JSON.stringify({
      generation: gen,
      manifest_sha256: "manifest-abc",
      session_id: id,
      snapshot_sequence: 4,
      store_format: "mistral.vibe.unified-session-store/v1",
      store_format_minor: 10,
    }));

    const t0 = Date.parse("2026-11-20T10:00:00Z");
    const journalLines = [
      journalRecord(1, t0, {
        type: "user_message",
        turn_id: "turn-1",
        content: [{ type: "text", text: "Inspect the package" }],
      }),
      journalRecord(2, t0 + 2_000, {
        type: "completion_succeeded",
        action_id: "act-1",
        result: {
          finish_reason: "tool_calls",
          parts: [
            { type: "reasoning", content: [{ text: "Checking files" }] },
            { type: "text", text: "Running checks." },
            { type: "tool_call", id: "call_1", name: "bash", arguments_json: JSON.stringify({ command: "ls -la" }) },
            { type: "tool_call", id: "call_2", name: "read_file", arguments_json: JSON.stringify({ path: "README.md" }) },
            { type: "tool_call", id: "call_3", name: "grep", arguments_json: JSON.stringify({ pattern: "vibe", path: "src" }) },
            { type: "tool_call", id: "call_4", name: "write_file", arguments_json: JSON.stringify({ path: "a.ts" }) },
            { type: "tool_call", id: "call_5", name: "task", arguments_json: JSON.stringify({ prompt: "help" }) },
          ],
          usage: {
            input_tokens: 1000,
            cached_input_tokens: 400,
            cache_write_tokens: 50,
            output_tokens: 120,
            reasoning_tokens: 20,
            total_tokens: 1120,
          },
        },
      }),
      journalRecord(3, t0 + 2_500, {
        type: "tool_succeeded",
        call_id: "call_1",
        result: { content: [{ type: "text", text: "package.json\nsrc" }] },
      }),
      journalRecord(4, t0 + 2_600, {
        type: "tool_failed",
        call_id: "call_2",
        result: { error: { code: "ENOENT", message: "missing file" } },
      }),
      // Duplicate sequence should be ignored.
      journalRecord(2, t0 + 9_000, {
        type: "completion_succeeded",
        action_id: "act-dup",
        result: {
          finish_reason: "stop",
          parts: [{ type: "text", text: "Duplicate" }],
          usage: { input_tokens: 9999, cached_input_tokens: 0, output_tokens: 9999, total_tokens: 19998 },
        },
      }),
    ];
    writeFileSync(path.join(dir, "journal", "0000000000000001.jsonl"), `${journalLines.join("\n")}\n`);
    writeFileSync(path.join(dir, "journal", "0000000000000005.jsonl"), "");

    writeFileSync(path.join(genDir, "checkpoint.json"), JSON.stringify({
      checkpoint_version: 1,
      committed_token_usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 120 },
      last_reported_context_tokens: 1000,
    }));
    writeFileSync(path.join(genDir, "runtime-state.json"), JSON.stringify({
      session_metadata: {
        cwd: "/tmp/vibe-repo",
        active_model: "devstral-2",
        reasoning_effort: "high",
        parent_session_id: parentId,
        root_session_id: parentId,
      },
    }));
    writeFileSync(path.join(dir, "listing-summary.json"), JSON.stringify({
      summary_version: 1,
      entry: {
        session: {
          id,
          parentSessionId: parentId,
          title: "Vibe full demo",
          preview: "Inspect the package",
          createdAt: "2026-11-20T10:00:00Z",
          updatedAt: "2026-11-20T10:00:03Z",
          tokenUsage: { inputTokens: 1000, cachedInputTokens: 400, outputTokens: 120, totalTokens: 1120 },
          contextUsage: { inputTokens: 1000, cachedInputTokens: 400, outputTokens: 120, totalTokens: 1120 },
        },
        metadata: {
          cwd: "/tmp/vibe-repo",
          active_model: "devstral-2",
          reasoning_effort: "high",
        },
      },
    }));
    // Stale meta.json usage must be ignored.
    writeFileSync(path.join(dir, "meta.json"), JSON.stringify({
      session_id: id,
      title: "stale title",
      token_usage: { input_tokens: 999999, cached_input_tokens: 0, output_tokens: 999999 },
    }));
    // Character counts, never tokens: must NOT become contextMeasurement.
    writeFileSync(path.join(dir, "context-breakdown.json"), JSON.stringify({
      system_prompt_chars: 123456,
      total_chars: 999999,
    }));

    expect(collectSessionFiles([root])).toEqual([current]);
    expect(resolveImportTarget(current)).toEqual({ ok: true, path: realpathSync(current) });

    const snap = ingestFile(current, { cacheHome: root });
    expect(snap.source).toBe("vibe");
    expect(snap.id).toBe(`vibe:${id}`);
    expect(snap.sourceId).toBe(id);
    expect(snap.parentId).toBe(`vibe:${parentId}`);
    expect(snap.nickname).toBe("Vibe full demo");
    expect(snap.cwd).toBe("/tmp/vibe-repo");
    expect(snap.model).toBe("devstral-2");
    expect(snap.effort).toBe("high");
    expect(snap.messageCount).toBe(2);
    expect(snap.parse_errors).toEqual([]);

    // No synthetic checkpoint turn when journal matches committed usage.
    expect(snap.turns).toHaveLength(1);
    const turn = snap.turns[0]!;
    expect(turn.id).toBe(`vibe:${id}:act-1`);
    expect(turn.prompt).toBe("Inspect the package");
    expect(turn.response).toBe("Running checks.");
    expect(turn.usage).toEqual({
      input_tokens: 1000,
      cached_input_tokens: 400,
      cache_write_input_tokens: 50,
      output_tokens: 120,
      reasoning_output_tokens: 20,
      total_tokens: 1120,
    });
    expect(turn.reasoning_recorded).toBe(true);
    expect(snap.cost.raw).toBe(1120);
    expect(snap.cost.uncached_input).toBe(600);
    expect(snap.cost.cached_input).toBe(400);
    expect(snap.cost.output).toBe(120);
    expect(snap.cost.credits).toBeNull();

    // Tool mapping and output pairing.
    expect(turn.tools.map((tool) => tool.name)).toEqual([
      "exec",
      "exec",
      "exec",
      "apply_patch",
      "spawn_agent",
    ]);
    expect(turn.tools[0]).toMatchObject({ input: "ls -la", outputPreview: "package.json\nsrc" });
    expect(turn.tools[1]).toMatchObject({ input: "cat 'README.md'", outputPreview: "ENOENT: missing file" });
    expect(turn.tools[2]).toMatchObject({ input: "rg 'vibe' 'src'" });
    expect(turn.hasPatchApply).toBe(true);

    // Timing is never derived from log timestamp gaps.
    expect(turn.requestPerformance).toEqual({
      ttftMs: null,
      durationMs: null,
      outputTokensPerSecond: null,
      speedSource: null,
    });
    expect(snap.performance?.avgTtftMs).toBeNull();
    expect(snap.performance?.outputTokensPerSecond).toBeNull();

    // Context measurement uses contextUsage, not context-breakdown.json.
    expect(snap.contextMeasurement).toEqual({
      usedTokens: 1120,
      limitTokens: null,
      usagePercent: null,
      source: "vibe",
      categories: [
        { id: "input", label: "未缓存输入", tokens: 600 },
        { id: "cache_read", label: "缓存读取", tokens: 400 },
        { id: "output", label: "输出", tokens: 120 },
      ],
    });
  });

  it("reconciles compacted journals at snapshot_sequence and adds live tail turns without double-counting", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ta-vibe-compact-"));
    dirs.push(root);
    const id = "22222222-2222-2222-2222-222222222222";
    const dir = makeUnifiedSession(root, id);
    const gen = "0000000000000188";
    const genDir = path.join(dir, "generations", gen);
    mkdirSync(genDir, { recursive: true });

    const current = path.join(dir, "CURRENT");
    writeFileSync(current, JSON.stringify({
      generation: gen,
      manifest_sha256: "manifest-compact",
      session_id: id,
      snapshot_sequence: 188,
      store_format: "mistral.vibe.unified-session-store/v1",
      store_format_minor: 10,
    }));

    const t0 = Date.parse("2026-11-20T11:00:00Z");
    // Older segments before seq 153 were garbage-collected.
    writeFileSync(
      path.join(dir, "journal", "0000000000000153.jsonl"),
      `${[
        journalRecord(160, t0, {
          type: "completion_succeeded",
          action_id: "act-160",
          result: {
            parts: [{ type: "text", text: "In snapshot" }],
            usage: { input_tokens: 300, cached_input_tokens: 100, output_tokens: 40, total_tokens: 340 },
          },
        }),
        journalRecord(190, t0 + 10_000, {
          type: "completion_succeeded",
          action_id: "act-190",
          result: {
            parts: [{ type: "text", text: "After snapshot" }],
            usage: { input_tokens: 200, cached_input_tokens: 50, output_tokens: 25, total_tokens: 225 },
          },
        }),
      ].join("\n")}\n`,
    );
    // 0-byte rotated tail segment.
    writeFileSync(path.join(dir, "journal", "0000000000000191.jsonl"), "");

    writeFileSync(path.join(genDir, "checkpoint.json"), JSON.stringify({
      checkpoint_version: 1,
      committed_token_usage: { input_tokens: 1000, cached_input_tokens: 450, output_tokens: 140 },
      last_reported_context_tokens: 900,
    }));
    writeFileSync(path.join(dir, "listing-summary.json"), JSON.stringify({
      summary_version: 1,
      entry: {
        session: {
          id,
          preview: "Earlier work",
          createdAt: "2026-11-20T10:30:00Z",
          updatedAt: "2026-11-20T11:00:10Z",
        },
        metadata: { active_model: "devstral-2" },
      },
    }));

    const snap = ingestFile(current, { cacheHome: root });
    expect(snap.turns).toHaveLength(3);
    // Delta = committed (1000/450/140) - turn@160 (300/100/40) = (700/350/100)
    expect(snap.turns[0]).toMatchObject({
      id: `vibe:${id}:checkpoint`,
      prompt: "Earlier work",
      response: "",
      tools: [],
      usageRecorded: true,
      usage: { input_tokens: 700, cached_input_tokens: 350, output_tokens: 100, total_tokens: 800 },
    });
    expect(snap.turns[1]?.id).toBe(`vibe:${id}:act-160`);
    expect(snap.turns[2]?.id).toBe(`vibe:${id}:act-190`);

    // Total = committed (1000/450/140) + live tail@190 (200/50/25) = (1200/500/165)
    expect(snap.cost.uncached_input).toBe(700);
    expect(snap.cost.cached_input).toBe(500);
    expect(snap.cost.output).toBe(165);
    expect(snap.cost.raw).toBe(1365);
  });

  it("falls back to listing-summary tokenUsage when no journal turns or checkpoint exist", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ta-vibe-summary-only-"));
    dirs.push(root);
    const id = "33333333-3333-3333-3333-333333333333";
    const dir = makeUnifiedSession(root, id);
    const current = path.join(dir, "CURRENT");
    writeFileSync(current, JSON.stringify({
      generation: "0000000000000010",
      session_id: id,
      snapshot_sequence: 10,
      store_format: "mistral.vibe.unified-session-store/v1",
    }));
    writeFileSync(path.join(dir, "listing-summary.json"), JSON.stringify({
      summary_version: 1,
      entry: {
        session: {
          id,
          preview: "Summary only",
          tokenUsage: { inputTokens: 500, cachedInputTokens: 100, outputTokens: 60, totalTokens: 560 },
        },
      },
    }));
    writeFileSync(path.join(dir, "meta.json"), JSON.stringify({
      token_usage: { input_tokens: 99999, cached_input_tokens: 0, output_tokens: 99999 },
    }));

    const snap = ingestFile(current, { cacheHome: root });
    expect(snap.turns).toHaveLength(1);
    expect(snap.turns[0]?.id).toBe(`vibe:${id}:checkpoint`);
    expect(snap.cost.raw).toBe(560);
    expect(snap.cost.cached_input).toBe(100);
  });

  it("detects and parses standalone journal/*.jsonl imports", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ta-vibe-standalone-"));
    dirs.push(root);
    const id = "44444444-4444-4444-4444-444444444444";
    const dir = makeUnifiedSession(root, id);
    const journalPath = path.join(dir, "journal", "0000000000000001.jsonl");
    writeFileSync(
      journalPath,
      `${journalRecord(1, Date.parse("2026-11-20T12:00:00Z"), {
        type: "completion_succeeded",
        action_id: "solo-1",
        result: {
          parts: [{ type: "text", text: "Standalone" }],
          usage: { input_tokens: 250, cached_input_tokens: 50, output_tokens: 30, total_tokens: 280 },
        },
      })}\n`,
    );
    writeFileSync(path.join(dir, "listing-summary.json"), JSON.stringify({
      summary_version: 1,
      entry: {
        session: { id, title: "Standalone session" },
        metadata: { active_model: "devstral-2", cwd: "/tmp/solo" },
      },
    }));

    const read = readJsonlFile(journalPath);
    expect(detectSource(read.events, journalPath)).toBe("vibe");
    const snap = ingestFile(journalPath, { cacheHome: root });
    expect(snap.source).toBe("vibe");
    expect(snap.id).toBe(`vibe:${id}`);
    expect(snap.nickname).toBe("Standalone session");
    expect(snap.cwd).toBe("/tmp/solo");
    expect(snap.cost.raw).toBe(280);
    expect(snap.turns[0]?.requestPerformance?.ttftMs).toBeNull();
  });

  it("rejects unrelated LevelDB CURRENT files", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ta-vibe-reject-"));
    dirs.push(root);
    const leveldbDir = path.join(root, "leveldb");
    mkdirSync(leveldbDir, { recursive: true });
    const current = path.join(leveldbDir, "CURRENT");
    writeFileSync(current, "MANIFEST-000001\n");

    expect(isVibeCurrentStore(current)).toBe(false);
    expect(isDiscoveredSessionFile(current)).toBe(false);
    expect(readVibeSession(current)).toEqual({
      events: [],
      parse_errors: [{ offset: 0, message: "not_vibe_store" }],
    });
  });

  it("tracks journal sidecar updates and canonicalizes sibling paths to CURRENT", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ta-vibe-sidecar-"));
    dirs.push(root);
    const id = "55555555-5555-5555-5555-555555555555";
    const dir = makeUnifiedSession(root, id);
    const current = path.join(dir, "CURRENT");
    const journalPath = path.join(dir, "journal", "0000000000000001.jsonl");
    const summaryPath = path.join(dir, "listing-summary.json");
    writeFileSync(current, JSON.stringify({
      generation: "0000000000000001",
      session_id: id,
      snapshot_sequence: 1,
      store_format: "mistral.vibe.unified-session-store/v1",
    }));
    const oldTime = new Date("2020-01-01T00:00:00Z");
    writeFileSync(
      journalPath,
      `${journalRecord(1, Date.parse("2020-01-01T00:00:00Z"), {
        type: "completion_succeeded",
        action_id: "a1",
        result: {
          parts: [{ type: "text", text: "first" }],
          usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 10, total_tokens: 110 },
        },
      })}\n`,
    );
    writeFileSync(summaryPath, JSON.stringify({ summary_version: 1, entry: { session: { id } } }));
    utimesSync(current, oldTime, oldTime);
    utimesSync(journalPath, oldTime, oldTime);
    utimesSync(summaryPath, oldTime, oldTime);

    expect(vibeCanonicalPath(journalPath)).toBe(current);
    expect(vibeCanonicalPath(summaryPath)).toBe(current);

    const before = vibeSidecarStat(current);
    const first = ingestFile(current, { cacheHome: root });
    expect(first.cost.raw).toBe(110);

    appendFileSync(
      journalPath,
      `${journalRecord(2, Date.parse("2020-01-01T00:01:00Z"), {
        type: "completion_succeeded",
        action_id: "a2",
        result: {
          parts: [{ type: "text", text: "second" }],
          usage: { input_tokens: 50, cached_input_tokens: 0, output_tokens: 5, total_tokens: 55 },
        },
      })}\n`,
    );
    const after = vibeSidecarStat(current);
    expect(after.size).toBeGreaterThan(before.size);
    const second = ingestFile(current, { cacheHome: root });
    expect(second.cost.raw).toBe(165);
  });

  it("enriches turns and session summary from matching magpie usage entries", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ta-vibe-magpie-"));
    dirs.push(root);
    const id = "66666666-6666-6666-6666-666666666666";
    const dir = makeUnifiedSession(root, id);
    const current = path.join(dir, "CURRENT");
    const magpieFile = path.join(root, "usage.jsonl");
    vi.stubEnv("MAGPIE_USAGE_PATH", magpieFile);

    const end1 = Date.parse("2026-11-20T10:00:05.015Z");
    const start1 = end1 - 5015;
    const end2 = Date.parse("2026-11-20T10:00:15.000Z");
    const start2 = end2 - 2000;
    const oldTime = new Date("2020-01-01T00:00:00Z");

    writeFileSync(current, JSON.stringify({
      generation: "0000000000000001",
      session_id: id,
      snapshot_sequence: 2,
      store_format: "mistral.vibe.unified-session-store/v1",
    }));
    const journalPath = path.join(dir, "journal", "0000000000000001.jsonl");
    writeFileSync(
      journalPath,
      `${[
        journalRecord(1, end1, {
          type: "completion_succeeded",
          action_id: "m1",
          result: {
            parts: [{ type: "text", text: "with ttft" }],
            usage: { input_tokens: 72669, cached_input_tokens: 71936, output_tokens: 655, total_tokens: 73324 },
          },
        }),
        journalRecord(2, end2, {
          type: "completion_succeeded",
          action_id: "m2",
          result: {
            parts: [{ type: "text", text: "duration only" }],
            usage: { input_tokens: 500, cached_input_tokens: 100, output_tokens: 200, total_tokens: 700 },
          },
        }),
      ].join("\n")}\n`,
    );
    writeFileSync(path.join(dir, "listing-summary.json"), JSON.stringify({
      summary_version: 1,
      entry: {
        session: { id, createdAt: "2026-11-20T10:00:00Z" },
        metadata: { active_model: "magpie/strata/nemochonk-nano" },
      },
    }));
    utimesSync(current, oldTime, oldTime);
    utimesSync(journalPath, oldTime, oldTime);
    utimesSync(path.join(dir, "listing-summary.json"), oldTime, oldTime);

    writeFileSync(
      magpieFile,
      `${[
        // Exact tie on endDiff; model suffix match should win.
        JSON.stringify({
          t: new Date(start1).toISOString(),
          agent: "vibe",
          model: "other-model",
          in: 733,
          out: 655,
          cache_read: 71936,
          ms: 5000,
          ttft_ms: 999,
          status: 200,
        }),
        JSON.stringify({
          t: new Date(start1).toISOString(),
          agent: "vibe",
          model: "nemochonk-nano",
          in: 733,
          out: 655,
          cache_read: 71936,
          ms: 5000,
          ttft_ms: 500,
          status: 200,
        }),
        // Missing ttft_ms -> duration speedSource.
        JSON.stringify({
          t: new Date(start2).toISOString(),
          agent: "vibe",
          model: "nemochonk-nano",
          in: 400,
          out: 200,
          cache_read: 100,
          ms: 2000,
          status: 200,
        }),
      ].join("\n")}\n`,
    );

    const snap = ingestFile(current, { cacheHome: root });
    expect(snap.turns).toHaveLength(2);
    expect(snap.turns[0]?.requestPerformance).toEqual({
      ttftMs: 500,
      durationMs: 5000,
      outputTokensPerSecond: (655 * 1000) / 4500,
      speedSource: "decode",
    });
    expect(snap.turns[1]?.requestPerformance).toEqual({
      ttftMs: null,
      durationMs: 2000,
      outputTokensPerSecond: 100,
      speedSource: "duration",
    });
    expect(snap.performance?.avgTtftMs).toBe(500);
    expect(snap.performance?.requestDurationMs).toBe(7000);
    expect(snap.performance?.outputTokensPerSecond).toBeCloseTo((855 * 1000) / 6500);
  });

  it("ignores non-200, out-of-window, and non-vibe entries and prevents double consumption", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ta-vibe-magpie-filter-"));
    dirs.push(root);
    const id = "77777777-7777-7777-7777-777777777777";
    const dir = makeUnifiedSession(root, id);
    const current = path.join(dir, "CURRENT");
    const magpieFile = path.join(root, "usage.jsonl");
    vi.stubEnv("MAGPIE_USAGE_PATH", magpieFile);

    const t1 = Date.parse("2026-11-20T12:00:05.000Z");
    const t2 = Date.parse("2026-11-20T12:00:06.000Z");
    const t3 = Date.parse("2026-11-20T12:01:00.000Z");
    const oldTime = new Date("2020-01-01T00:00:00Z");

    writeFileSync(current, JSON.stringify({
      generation: "0000000000000001",
      session_id: id,
      snapshot_sequence: 3,
      store_format: "mistral.vibe.unified-session-store/v1",
    }));
    const journalPath = path.join(dir, "journal", "0000000000000001.jsonl");
    writeFileSync(
      journalPath,
      `${[
        journalRecord(1, t1, {
          type: "completion_succeeded",
          action_id: "d1",
          result: {
            parts: [{ type: "text", text: "first identical" }],
            usage: { input_tokens: 300, cached_input_tokens: 0, output_tokens: 50, total_tokens: 350 },
          },
        }),
        journalRecord(2, t2, {
          type: "completion_succeeded",
          action_id: "d2",
          result: {
            parts: [{ type: "text", text: "second identical" }],
            usage: { input_tokens: 300, cached_input_tokens: 0, output_tokens: 50, total_tokens: 350 },
          },
        }),
        journalRecord(3, t3, {
          type: "completion_succeeded",
          action_id: "d3",
          result: {
            parts: [{ type: "text", text: "unmatched" }],
            usage: { input_tokens: 400, cached_input_tokens: 0, output_tokens: 60, total_tokens: 460 },
          },
        }),
      ].join("\n")}\n`,
    );
    utimesSync(current, oldTime, oldTime);
    utimesSync(journalPath, oldTime, oldTime);

    const fpBefore = fileFingerprint(current);
    expect(fpBefore.walSize).toBe(vibeSidecarStat(current).size + VIBE_PARSE_REVISION);
    const before = ingestFile(current, { cacheHome: root });
    expect(before.live).toBe(false);
    expect(before.turns.every((t) => t.requestPerformance?.durationMs == null)).toBe(true);

    writeFileSync(
      magpieFile,
      `${[
        // Single valid entry for the duplicate pair.
        JSON.stringify({
          t: new Date(t1 - 1000).toISOString(),
          agent: "vibe",
          model: "devstral-2",
          in: 300,
          out: 50,
          ms: 1000,
          ttft_ms: 200,
          status: 200,
        }),
        // Non-200 status for d3.
        JSON.stringify({
          t: new Date(t3 - 1000).toISOString(),
          agent: "vibe",
          model: "devstral-2",
          in: 400,
          out: 60,
          ms: 1000,
          ttft_ms: 100,
          status: 500,
        }),
        // Out of 10s window for d3.
        JSON.stringify({
          t: new Date(t3 - 15_000).toISOString(),
          agent: "vibe",
          model: "devstral-2",
          in: 400,
          out: 60,
          ms: 1000,
          ttft_ms: 100,
          status: 200,
        }),
        // Non-vibe agent for d3.
        JSON.stringify({
          t: new Date(t3 - 1000).toISOString(),
          agent: "codex",
          model: "devstral-2",
          in: 400,
          out: 60,
          ms: 1000,
          ttft_ms: 100,
          status: 200,
        }),
      ].join("\n")}\n`,
    );

    const fpAfter = fileFingerprint(current);
    expect(fingerprintsMatch(fpBefore, fpAfter)).toBe(false);

    // Adding a fresh magpie file invalidates cache without marking an old Vibe session live.
    const after = ingestFile(current, { cacheHome: root });
    expect(after.live).toBe(false);
    expect(after.turns[0]?.requestPerformance?.durationMs).toBe(1000);
    expect(after.turns[1]?.requestPerformance).toEqual({
      ttftMs: null,
      durationMs: null,
      outputTokensPerSecond: null,
      speedSource: null,
    });
    expect(after.turns[2]?.requestPerformance).toEqual({
      ttftMs: null,
      durationMs: null,
      outputTokensPerSecond: null,
      speedSource: null,
    });
  });

  it("never applies magpie timing to synthetic checkpoint turns", () => {
    const root = mkdtempSync(path.join(tmpdir(), "ta-vibe-magpie-checkpoint-"));
    dirs.push(root);
    const id = "88888888-8888-8888-8888-888888888888";
    const dir = makeUnifiedSession(root, id);
    const gen = "0000000000000010";
    const genDir = path.join(dir, "generations", gen);
    mkdirSync(genDir, { recursive: true });
    const current = path.join(dir, "CURRENT");
    const magpieFile = path.join(root, "usage.jsonl");
    vi.stubEnv("MAGPIE_USAGE_PATH", magpieFile);

    const summaryAt = "2026-11-20T13:00:00.000Z";
    writeFileSync(current, JSON.stringify({
      generation: gen,
      session_id: id,
      snapshot_sequence: 10,
      store_format: "mistral.vibe.unified-session-store/v1",
    }));
    writeFileSync(path.join(genDir, "checkpoint.json"), JSON.stringify({
      checkpoint_version: 1,
      committed_token_usage: { input_tokens: 500, cached_input_tokens: 100, output_tokens: 60 },
    }));
    writeFileSync(path.join(dir, "listing-summary.json"), JSON.stringify({
      summary_version: 1,
      entry: {
        session: { id, createdAt: summaryAt, preview: "Compacted" },
      },
    }));
    writeFileSync(
      magpieFile,
      `${JSON.stringify({
        t: new Date(Date.parse(summaryAt) - 2000).toISOString(),
        agent: "vibe",
        model: "devstral-2",
        in: 400,
        out: 60,
        cache_read: 100,
        ms: 2000,
        ttft_ms: 300,
        status: 200,
      })}\n`,
    );

    const snap = ingestFile(current, { cacheHome: root });
    expect(snap.turns).toHaveLength(1);
    expect(snap.turns[0]?.id).toBe(`vibe:${id}:checkpoint`);
    expect(snap.turns[0]?.requestPerformance).toEqual({
      ttftMs: null,
      durationMs: null,
      outputTokensPerSecond: null,
      speedSource: null,
    });
  });
});
