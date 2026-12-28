import { existsSync, readdirSync, statSync } from "node:fs";
import { isAntigravityDuplicateLog } from "./antigravity.ts";
import { isVibeCurrentStore, isVibeDuplicateLog } from "./vibe.ts";
import { homedir } from "node:os";
import path from "node:path";

export function defaultSessionPaths(): string[] {
  const home = homedir();
  const cursorUser = process.platform === "darwin"
    ? path.join(home, "Library/Application Support/Cursor/User")
    : process.platform === "win32"
      ? path.join(process.env.APPDATA ?? path.join(home, "AppData/Roaming"), "Cursor/User")
      : path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, ".config"), "Cursor/User");
  return [
    path.join(process.env.CODEX_HOME ?? path.join(home, ".codex"), "sessions"),
    path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(home, ".claude"), "projects"),
    path.join(process.env.PI_CODING_AGENT_DIR ?? path.join(home, ".pi/agent"), "sessions"),
    path.join(process.env.DSH_HOME ?? path.join(home, ".dsh"), "sessions"),
    path.join(process.env.VIBE_HOME ?? path.join(home, ".vibe"), "logs", "session", "unified"),
    opencodeDatabasePath(home),
    path.join(home, ".gemini", "antigravity", "brain"),
    path.join(home, ".gemini", "antigravity-cli", "brain"),
    path.join(home, ".gemini", "antigravity-ide", "brain"),
    path.join(home, ".cursor/projects"), path.join(home, ".cursor/chats"),
    path.join(cursorUser, "globalStorage/state.vscdb"),
    path.join(cursorUser, "workspaceStorage"),
  ];
}

function opencodeDatabasePath(home: string): string {
  const base = process.env.XDG_DATA_HOME
    ?? (process.platform === "win32"
      ? (process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"))
      : path.join(home, ".local", "share"));
  return path.join(base, "opencode", "opencode.db");
}

export function isSessionFile(name: string): boolean {
  const base = path.basename(name);
  return /\.(jsonl|ndjson)(\.zstd?)?$/i.test(name) || base === "state.vscdb" || base === "opencode.db" || base === "CURRENT";
}

export function isDiscoveredSessionFile(filePath: string): boolean {
  if (!isSessionFile(filePath)) return false;
  if (isAntigravityDuplicateLog(filePath) || isVibeDuplicateLog(filePath)) return false;
  if (path.basename(filePath) === "CURRENT") return isVibeCurrentStore(filePath);
  return true;
}

export function collectSessionFiles(roots: string[]): string[] {
  const files = new Set<string>();
  const walk = (entry: string): void => {
    try {
      if (!existsSync(entry)) return;
      if (statSync(entry).isFile()) {
        if (isDiscoveredSessionFile(entry)) files.add(path.resolve(entry));
        return;
      }
      for (const child of readdirSync(entry, { withFileTypes: true })) {
        if (child.isDirectory() || (child.isFile() && isSessionFile(child.name))) walk(path.join(entry, child.name));
      }
    } catch { /* An unreadable source must not hide other sessions. */ }
  };
  for (const root of roots) walk(root);
  return [...files];
}
