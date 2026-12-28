import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseJsonlChunk } from "../src/parse-jsonl.ts";
import { LedgerBuilder, buildLedger } from "../src/ledger.ts";
import type { RolloutLine } from "../src/types.ts";

const fixtures = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../fixtures/redacted",
);

function eventsFrom(name: string) {
  const text = readFileSync(path.join(fixtures, name), "utf8");
  return parseJsonlChunk(text.endsWith("\n") ? text : text + "\n", 0).events;
}

describe("buildLedger", () => {
  it("keeps genuine last_token_usage deltas and drops duplicate snapshots", () => {
    const { turns, ledger_warning } = buildLedger(
      eventsFrom("duplicate-token-count.jsonl"),
      "s1",
      { isSubagent: false },
    );
    expect(turns).toHaveLength(2);
    expect(turns[0].usage.input_tokens).toBe(1000);
    expect(turns[0].cost.raw).toBe(1050);
    expect(turns[1].usage.cached_input_tokens).toBe(800);
    expect(turns[1].cost.uncached_input).toBe(1200);
    expect(turns[1].tools[0].name).toBe("wait_agent");
    expect(turns[0].prompt).toContain("hello");
    expect(turns.map((turn) => turn.reasoning_recorded)).toEqual([true, true]);
    expect(ledger_warning).toBe(false);
    const rawSum = turns[0].cost.raw + turns[1].cost.raw;
    expect(rawSum).toBe(1050 + 2020);
  });

  it("drops copied prefix token_counts before child task_started", () => {
    const { turns, meta } = buildLedger(
      eventsFrom("child-prefix.jsonl"),
      "child-1",
      { isSubagent: true },
    );
    expect(turns).toHaveLength(1);
    expect(turns[0].cost.raw).toBe(540);
    expect(turns[0].usage.input_tokens).toBe(500);
    expect(meta.parentId).toBe("parent-1");
    expect(meta.nickname).toBe("Plato");
  });

  it("would inflate totals if prefix were kept (guard)", () => {
    const { turns } = buildLedger(
      eventsFrom("child-prefix.jsonl"),
      "child-1",
      { isSubagent: false },
    );
    expect(turns.length).toBeGreaterThanOrEqual(2);
    expect(turns[0].cost.raw).toBe(1_000_000);
  });

  it("keeps tool output that arrives after the usage event attached to its turn", () => {
    const source = eventsFrom("reread-different-hash.jsonl");
    const firstOutputIndex = source.findIndex(
      (event) => event.type === "response_item" && event.payload?.type === "custom_tool_call_output",
    );
    const reordered = [...source];
    const [output] = reordered.splice(firstOutputIndex, 1);
    const tokenIndex = reordered.findIndex(
      (event) => event.type === "event_msg" && event.payload?.type === "token_count",
    );
    reordered.splice(tokenIndex + 1, 0, output!);
    const { turns } = buildLedger(reordered, "late-output", { isSubagent: false });
    expect(turns[0]!.tools[0]!.outputBytes).toBeGreaterThan(0);
  });

  it("carries the last user prompt into continuation turns", () => {
    const events = eventsFrom("duplicate-token-count.jsonl");
    const { turns } = buildLedger(events, "prompt-continuation", { isSubagent: false });
    expect(turns[1]!.prompt).toContain("hello");
  });

  it("accepts function-call command envelopes and canonicalizes tool aliases", () => {
    const source = eventsFrom("wait-poll.jsonl");
    const call = source.find((event) => event.type === "response_item" && event.payload?.type === "custom_tool_call");
    const output = source.find((event) => event.type === "response_item" && event.payload?.type === "custom_tool_call_output");
    expect(call).toBeDefined();
    expect(output).toBeDefined();
    call!.payload = { type: "function_call", name: "functions.exec_command", arguments: JSON.stringify({ cmd: "cat README.md" }), call_id: "envelope" };
    output!.payload = { type: "function_call_output", call_id: "envelope", output: "readme" };
    const { turns } = buildLedger(source, "function-envelope", { isSubagent: false });
    expect(turns[0]!.tools[0]!.name).toBe("exec");
    expect(turns[0]!.tools[0]!.input).toBe("cat README.md");
  });

  it("joins argv cmd envelopes into a shell command", () => {
    const source = eventsFrom("wait-poll.jsonl");
    const call = source.find((event) => event.type === "response_item" && event.payload?.type === "custom_tool_call");
    const output = source.find((event) => event.type === "response_item" && event.payload?.type === "custom_tool_call_output");
    call!.payload = {
      type: "function_call",
      name: "exec",
      arguments: JSON.stringify({ cmd: ["cat", "README.md"] }),
      call_id: "argv",
    };
    output!.payload = { type: "function_call_output", call_id: "argv", output: "readme" };
    const { turns } = buildLedger(source, "argv-cmd", { isSubagent: false });
    expect(turns[0]!.tools[0]!.input).toBe("cat README.md");
  });

  it("keeps bash -lc argv scripts as one command", () => {
    const source = eventsFrom("wait-poll.jsonl");
    const call = source.find((event) => event.type === "response_item" && event.payload?.type === "custom_tool_call");
    const output = source.find((event) => event.type === "response_item" && event.payload?.type === "custom_tool_call_output");
    call!.payload = {
      type: "function_call",
      name: "exec",
      arguments: JSON.stringify({ cmd: ["bash", "-lc", "cat README.md"] }),
      call_id: "argv-bash",
    };
    output!.payload = { type: "function_call_output", call_id: "argv-bash", output: "readme" };
    const { turns } = buildLedger(source, "argv-bash", { isSubagent: false });
    expect(turns[0]!.tools[0]!.input).toMatch(/cat README.md/);
    expect(turns[0]!.tools[0]!.input).not.toBe("bash -lc cat README.md");
  });

  it("prices Fast per turn and allows it to be turned off mid-session", () => {
    const usage = (input: number, totalInput: number) => ({
      last_token_usage: {
        input_tokens: input,
        cached_input_tokens: 0,
        cache_write_input_tokens: 0,
        output_tokens: 0,
        reasoning_output_tokens: 0,
        total_tokens: input,
      },
      total_token_usage: {
        input_tokens: totalInput,
        cached_input_tokens: 0,
        cache_write_input_tokens: 0,
        output_tokens: 0,
        reasoning_output_tokens: 0,
        total_tokens: totalInput,
      },
    });
    const events: RolloutLine[] = [
      { timestamp: "t0", type: "session_meta", payload: { id: "fast-s" } },
      {
        timestamp: "t1",
        type: "turn_context",
        payload: { model: "gpt-5.6-sol", fast_mode: true },
      },
      {
        timestamp: "t2",
        type: "event_msg",
        payload: { type: "token_count", info: usage(1_000_000, 1_000_000) },
      },
      {
        timestamp: "t3",
        type: "turn_context",
        payload: { model: "gpt-5.6-sol" },
      },
      {
        timestamp: "t4",
        type: "event_msg",
        payload: { type: "token_count", info: usage(1_000_000, 2_000_000) },
      },
    ];
    const { turns, fastMode } = buildLedger(events, "fast-s", { isSubagent: false });
    expect(fastMode).toBe(false);
    expect(turns.map((turn) => turn.fastMode)).toEqual([true, false]);
    expect(turns[0]!.cost.credits).toBeCloseTo(200, 5);
    expect(turns[1]!.cost.credits).toBeCloseTo(100, 5);
  });

  it.each(["fast", "priority"])("treats service_tier=%s as Fast mode", (serviceTier) => {
    const events: RolloutLine[] = [
      { timestamp: "t0", type: "session_meta", payload: { id: "tier" } },
      {
        timestamp: "t1",
        type: "turn_context",
        payload: { model: "gpt-5.6-sol", service_tier: serviceTier },
      },
      {
        timestamp: "t2",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: {
              input_tokens: 1_000_000,
              cached_input_tokens: 0,
              cache_write_input_tokens: 0,
              output_tokens: 0,
              reasoning_output_tokens: 0,
              total_tokens: 1_000_000,
            },
            total_token_usage: {
              input_tokens: 1_000_000,
              cached_input_tokens: 0,
              cache_write_input_tokens: 0,
              output_tokens: 0,
              reasoning_output_tokens: 0,
              total_tokens: 1_000_000,
            },
          },
        },
      },
    ];
    const { turns, fastMode } = buildLedger(events, "tier", { isSubagent: false });
    expect(fastMode).toBe(true);
    expect(turns[0]!.fastMode).toBe(true);
    expect(turns[0]!.cost.credits).toBeCloseTo(200, 5);
  });

  it("uses desktop thread settings across turn contexts and incremental updates", () => {
    const builder = new LedgerBuilder("desktop", { isSubagent: false });
    const tokenCount = (ordinal: number): RolloutLine => {
      const usage = (total: number) => ({
        input_tokens: total, cached_input_tokens: 0, output_tokens: 0,
        total_tokens: total,
      });
      return { timestamp: `t${ordinal}`, ordinal, type: "event_msg", payload: {
        type: "token_count", info: {
          last_token_usage: usage(1_000_000), total_token_usage: usage(ordinal * 1_000_000),
        },
      } };
    };
    const settings = (serviceTier: string, threadId = "desktop"): RolloutLine => ({
      timestamp: "t0", type: "event_msg", payload: {
        type: "thread_settings_applied", thread_id: threadId,
        thread_settings: { model: "gpt-6.1-sol", service_tier: serviceTier },
      },
    });
    const context: RolloutLine = {
      timestamp: "t0", type: "turn_context", payload: { model: "gpt-6.1-sol" },
    };
    builder.consume([context, tokenCount(1), settings("priority"), context, tokenCount(2)]);
    builder.consume([settings("default", "another-thread"), tokenCount(3)]);
    builder.consume([settings("default"), context, tokenCount(4)]);
    const result = builder.snapshot();
    expect(result.fastMode).toBe(false);
    expect(result.turns.every((turn) => turn.reasoning_recorded === false)).toBe(true);
    expect(result.turns.map((turn) => turn.fastMode)).toEqual([false, true, true, false]);
    expect(result.turns.map((turn) => turn.cost.credits)).toEqual([50, 100, 100, 50]);
    expect(result.turns[1]!.pricing).toEqual({
      mode: "fast", multiplier: 2, input: 100, cached: 5, output: 500,
    });
  });

  it("sets ledger_warning when last_token_usage sums diverge from total", () => {
    const events: RolloutLine[] = [
      { timestamp: "t0", type: "session_meta", payload: { id: "warn" } },
      {
        timestamp: "t1",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: {
              input_tokens: 100,
              cached_input_tokens: 0,
              cache_write_input_tokens: 0,
              output_tokens: 10,
              reasoning_output_tokens: 0,
              total_tokens: 110,
            },
            total_token_usage: {
              input_tokens: 100,
              cached_input_tokens: 0,
              cache_write_input_tokens: 0,
              output_tokens: 10,
              reasoning_output_tokens: 0,
              total_tokens: 110,
            },
          },
        },
      },
      {
        timestamp: "t2",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: {
              input_tokens: 50,
              cached_input_tokens: 0,
              cache_write_input_tokens: 0,
              output_tokens: 5,
              reasoning_output_tokens: 0,
              total_tokens: 55,
            },
            total_token_usage: {
              input_tokens: 9999,
              cached_input_tokens: 0,
              cache_write_input_tokens: 0,
              output_tokens: 15,
              reasoning_output_tokens: 0,
              total_tokens: 10014,
            },
          },
        },
      },
    ];
    const { turns, ledger_warning } = buildLedger(events, "warn", {
      isSubagent: false,
    });
    expect(turns).toHaveLength(2);
    expect(ledger_warning).toBe(true);
  });

  it("does not warn when only reasoning counters drift", () => {
    const events: RolloutLine[] = [
      { timestamp: "t0", type: "session_meta", payload: { id: "slack" } },
      {
        timestamp: "t1",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: {
              input_tokens: 100,
              cached_input_tokens: 0,
              cache_write_input_tokens: 0,
              output_tokens: 10,
              reasoning_output_tokens: 3,
              total_tokens: 110,
            },
            total_token_usage: {
              input_tokens: 100,
              cached_input_tokens: 0,
              cache_write_input_tokens: 0,
              output_tokens: 10,
              reasoning_output_tokens: 99,
              total_tokens: 110,
            },
          },
        },
      },
    ];
    const { ledger_warning } = buildLedger(events, "slack", { isSubagent: false });
    expect(ledger_warning).toBe(false);
  });

  it("incremental consume matches a full rebuild", () => {
    const events = eventsFrom("duplicate-token-count.jsonl");
    const full = buildLedger(events, "s1", { isSubagent: false });
    const builder = new LedgerBuilder("s1", { isSubagent: false });
    builder.consume(events.slice(0, 4));
    builder.consume(events.slice(4));
    const split = builder.snapshot();
    expect(split.turns.map((turn) => turn.cost.raw)).toEqual(
      full.turns.map((turn) => turn.cost.raw),
    );
    expect(split.ledger_warning).toBe(full.ledger_warning);
  });

  it("prices a routed model from the API catalog when the Codex card has no rate", () => {
    const usage = {
      input_tokens: 1_000,
      cached_input_tokens: 0,
      cache_write_input_tokens: 0,
      output_tokens: 1_000,
      reasoning_output_tokens: 0,
      total_tokens: 2_000,
    };
    const { turns } = buildLedger([
      { timestamp: "t0", type: "turn_context", payload: { model: "grok/grok-4.7-build-fast" } },
      {
        timestamp: "t1",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: { last_token_usage: usage, total_token_usage: usage },
        },
      },
    ], "grok", { isSubagent: false });
    expect(turns[0]?.cost.credits).toBeNull();
    expect(turns[0]?.pricing).toMatchObject({ unit: "usd", input: 2, cached: 0.5, output: 6 });
    expect(turns[0]?.cost.usd).toBeCloseTo((1_000 * 2 + 1_000 * 6) / 1e6, 8);
  });
});
