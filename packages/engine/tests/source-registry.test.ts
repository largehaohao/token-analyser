import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// The three source registries must not drift: docs/adding-a-source.md step 1
// and step 5 asked humans to keep them in sync by hand. This test enforces it.
const repoRoot = path.resolve(import.meta.dirname, "../../..");
const engineTypes = readFileSync(
  path.join(repoRoot, "packages/engine/src/types.ts"),
  "utf8",
);
const webApi = readFileSync(
  path.join(repoRoot, "apps/web/src/api.ts"),
  "utf8",
);
const sessionSources = readFileSync(
  path.join(repoRoot, "apps/web/src/session-source.ts"),
  "utf8",
);

function unionIds(source: string): string[] {
  const match = source.match(/SessionSource\s*=\s*([^;]+);/);
  expect(match, "SessionSource union not found").toBeTruthy();
  return [...match![1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

describe("session source registries", () => {
  it("engine and web SessionSource unions list the same ids", () => {
    expect(unionIds(webApi)).toEqual(unionIds(engineTypes));
  });

  it("every engine source has a UI entry with a label and color", () => {
    const uiIds = [
      ...sessionSources.matchAll(/\{\s*id:\s*"([^"]+)"/g),
    ].map((m) => m[1]);
    for (const id of unionIds(engineTypes)) {
      expect(uiIds, `SESSION_SOURCES missing "${id}"`).toContain(id);
    }
    for (const entry of sessionSources.matchAll(
      /\{\s*id:\s*"(?!all")([^"]+)"[^}]*\}/g,
    )) {
      expect(entry[0]).toMatch(/label:/);
      expect(entry[0]).toMatch(/color:/);
    }
    expect(uiIds.filter((id) => unionIds(engineTypes).includes(id))).toHaveLength(
      unionIds(engineTypes).length,
    );
  });
});