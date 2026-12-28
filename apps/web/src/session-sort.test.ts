import { describe, expect, it } from "vitest";
import type { Cost } from "./api";
import { sortSessions } from "./session-sort";

function cost(raw: number, usd: number | null): Cost {
  return {
    raw, uncached_input: raw, cached_input: 0, cache_write_input: 0, output: 0,
    reasoning: 0, credits: usd, usd,
  } as unknown as Cost;
}
const session = (id: string, raw: number, usd: number | null) => ({
  id, cost: cost(raw, usd), waste: cost(raw, usd),
});

describe("sortSessions", () => {
  const sessions = [
    session("unpriced-small", 10, null),
    session("cheap", 5_000, 0.1),
    session("unpriced-large", 9_000_000, null),
    session("dear", 100, 4),
  ];

  it("never lets a raw token count outrank a price", () => {
    for (const mode of ["cost", "waste"] as const) {
      expect(sortSessions(sessions, mode, "usd").map((s) => s.id)).toEqual([
        "dear", "cheap", "unpriced-large", "unpriced-small",
      ]);
    }
  });

  it("orders by tokens when tokens are the unit and leaves recent order alone", () => {
    expect(sortSessions(sessions, "cost", "tokens")[0]!.id).toBe("unpriced-large");
    expect(sortSessions(sessions, "recent", "usd")).toEqual(sessions);
  });
});
