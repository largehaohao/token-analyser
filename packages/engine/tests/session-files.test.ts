import { afterEach, describe, expect, it, vi } from "vitest";
import { homedir } from "node:os";
import path from "node:path";
import { collectSessionFiles, defaultSessionPaths, isDiscoveredSessionFile, isSessionFile } from "../src/session-files.ts";
import { loadUserConfig } from "../src/config.ts";

afterEach(() => vi.unstubAllEnvs());
describe("default source discovery", () => {
  it("includes every provider in fresh configuration and supports custom source homes", () => {
    vi.stubEnv("TOKEN_ANALYSER_HOME", path.join(homedir(), "nonexistent-discovery-test-home"));
    vi.stubEnv("CODEX_HOME", "/custom/codex");
    vi.stubEnv("CLAUDE_CONFIG_DIR", "/custom/claude");
    vi.stubEnv("PI_CODING_AGENT_DIR", "/custom/pi");
    vi.stubEnv("DSH_HOME", "/custom/dsh");
    vi.stubEnv("VIBE_HOME", "/custom/vibe");
    vi.stubEnv("XDG_DATA_HOME", "/custom/xdg");
    const roots = defaultSessionPaths();
    expect(roots).toContain(path.join("/custom/codex", "sessions"));
    expect(roots).toContain(path.join("/custom/claude", "projects"));
    expect(roots).toContain(path.join("/custom/pi", "sessions"));
    expect(roots).toContain(path.join("/custom/dsh", "sessions"));
    expect(roots).toContain(path.join("/custom/vibe", "logs", "session", "unified"));
    expect(roots).toContain(path.join("/custom/xdg", "opencode", "opencode.db"));
    expect(roots).toContain(path.join(homedir(), ".gemini", "antigravity", "brain"));
    expect(roots).toContain(path.join(homedir(), ".gemini", "antigravity-cli", "brain"));
    expect(roots).toContain(path.join(homedir(), ".gemini", "antigravity-ide", "brain"));
    expect(roots).toContain(path.join(homedir(), ".cursor/projects"));
    expect(roots).toContain(path.join(homedir(), ".cursor/chats"));
    expect(roots.some((root) => root.endsWith(path.join("Cursor/User/globalStorage", "state.vscdb")))).toBe(true);
    expect(roots.some((root) => root.endsWith(path.join("Cursor/User", "workspaceStorage")))).toBe(true);
    expect(loadUserConfig().watch_paths).toEqual(roots);
  });
  it("only selects supported session files", () => {
    for (const file of ["session.jsonl", "session.NDJSON", "session.v4.jsonl.zstd", "rollout.jsonl.zst", "rollout.ndjson.zst", "state.vscdb", "opencode.db", "CURRENT"]) {
      expect(isSessionFile(file)).toBe(true);
    }
    for (const file of ["memory.md", "state.vscdb-wal", "state.vscdb-shm", "settings.json", "session.lock"]) {
      expect(isSessionFile(file)).toBe(false);
    }
  });
  it("discovers only valid Vibe CURRENT stores and skips sibling journal duplicates", async () => {
    const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const root = mkdtempSync(path.join(tmpdir(), "ta-vibe-discover-"));
    try {
      const vibeSession = path.join(root, "logs", "session", "unified", "sess-1");
      mkdirSync(path.join(vibeSession, "journal"), { recursive: true });
      const current = path.join(vibeSession, "CURRENT");
      const journal = path.join(vibeSession, "journal", "0000000000000001.jsonl");
      writeFileSync(current, JSON.stringify({
        generation: "0000000000000001",
        session_id: "sess-1",
        snapshot_sequence: 1,
        store_format: "mistral.vibe.unified-session-store/v1",
      }));
      writeFileSync(journal, "");
      const leveldbDir = path.join(root, "leveldb");
      mkdirSync(leveldbDir, { recursive: true });
      const leveldbCurrent = path.join(leveldbDir, "CURRENT");
      writeFileSync(leveldbCurrent, "MANIFEST-000001\n");

      expect(isDiscoveredSessionFile(current)).toBe(true);
      expect(isDiscoveredSessionFile(journal)).toBe(false);
      expect(isDiscoveredSessionFile(leveldbCurrent)).toBe(false);
      expect(collectSessionFiles([root])).toEqual([current]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
