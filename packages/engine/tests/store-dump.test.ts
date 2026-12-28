import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionStore } from "../src/store.ts";
import {
  fileFingerprint,
  fingerprintsMatch,
  shouldDeferSqliteWalReparse,
  SQLITE_WAL_REPARSE_COOLDOWN_MS,
  SQLITE_WAL_REPARSE_MIN_BYTES,
  readStoreDump,
  storeDbPath,
  storeDumpPath,
  writeStoreDump,
  STORE_DUMP_VERSION,
} from "../src/store-dump.ts";
import {
  closeStoreDb,
  readStoredToggles,
  clearDerivedStoreData,
  readRemoteSyncState,
  writeRemoteSyncState,
  writeStoredToggle,
  writeCacheRow,
} from "../src/store-db.ts";
import { DEFAULT_WASTE_TOGGLES } from "../src/types.ts";
import { pricingCacheContext } from "../src/ingest.ts";
import { cacheKey } from "../src/cache.ts";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

const fixtures = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../fixtures/redacted",
);

function ageFile(filePath: string): void {
  const aged = (Date.now() - 600_000) / 1000;
  utimesSync(filePath, aged, aged);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("SessionStore dump", () => {
  it("keeps sync status when derived data is cleared", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "store-clear-"));
    writeRemoteSyncState(dir, '{"ok":true}');
    clearDerivedStoreData(dir);
    expect(readRemoteSyncState(dir)).toBe('{"ok":true}');
    closeStoreDb(dir);
  });

  it("restores unchanged historical sessions without re-reading the jsonl", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "store-dump-"));
    const cacheDir = path.join(dir, "cache");
    const rollout = path.join(dir, "rollout.jsonl");
    writeFileSync(rollout, readFileSync(path.join(fixtures, "wait-poll.jsonl")));
    ageFile(rollout);

    const first = new SessionStore({ cacheDir });
    first.refresh([rollout]);
    expect(first.list()).toHaveLength(1);
    const before = first.get(first.list()[0]!.id)!;
    first.dump();
    expect(storeDumpPath(dir)).toBe(path.join(dir, "store-dump.json"));
    expect(existsSync(storeDbPath(dir))).toBe(true);

    // Make the source unreadable so a re-parse would fail; reuse must skip I/O.
    chmodSync(rollout, 0o000);
    try {
      const second = new SessionStore({ cacheDir });
      expect(second.loadDump()).toBe(1);
      second.refresh([rollout]);
      const after = second.get(before.id)!;
      expect(after.cost.raw).toBe(before.cost.raw);
      expect(after.turns.length).toBe(before.turns.length);
    } finally {
      chmodSync(rollout, 0o600);
    }
  });

  it("rebuilds stale persisted usage when the parser revision changes", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "store-reasoning-revision-"));
    const cacheDir = path.join(dir, "cache");
    const source = path.join(dir, "rollout.jsonl");
    writeFileSync(source, readFileSync(path.join(fixtures, "duplicate-token-count.jsonl")));
    ageFile(source);
    const first = new SessionStore({ cacheDir });
    try {
      first.refresh([source]);
      const id = first.list()[0]!.id;
      const current = first.get(id)!;
      expect(current.turns[0]?.usage.reasoning_output_tokens).toBe(10);
      first.dump();

      const stale = {
        ...current,
        turns: current.turns.map((turn) => ({
          ...turn,
          usage: { ...turn.usage, reasoning_output_tokens: 0 },
        })),
      };
      const prices = pricingCacheContext();
      // Cache row 20 and dump revision 5 predate this normalization fix.
      writeCacheRow(cacheKey(source, prices), stale, 20, dir);
      writeStoreDump({
        // Revision 5 predates native reasoning-token normalization.
        version: 5,
        pricingContext: prices,
        sources: [stale],
        toggles: { [id]: stale.toggles },
        fingerprints: { [source]: fileFingerprint(source) },
      }, dir);

      const restarted = new SessionStore({ cacheDir });
      restarted.loadDump();
      restarted.refresh([source]);
      expect(restarted.get(id)?.turns[0]?.usage).toMatchObject({
        output_tokens: 50,
        reasoning_output_tokens: 10,
      });
    } finally {
      closeStoreDb(dir);
    }
  });

  it("re-ingests when the session file changes after a dump", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "store-dump-change-"));
    const cacheDir = path.join(dir, "cache");
    const rollout = path.join(dir, "rollout.jsonl");
    const original = readFileSync(path.join(fixtures, "wait-poll.jsonl"), "utf8");
    writeFileSync(rollout, original);
    ageFile(rollout);

    const first = new SessionStore({ cacheDir });
    first.refresh([rollout]);
    first.dump();
    const id = first.list()[0]!.id;

    writeFileSync(
      rollout,
      original.replace('"s-poll"', '"s-poll-2"').replace('"s-poll"', '"s-poll-2"'),
    );
    const second = new SessionStore({ cacheDir });
    second.loadDump();
    second.refresh([rollout]);
    expect(second.list().map((item) => item.id)).toEqual(["s-poll-2"]);
    expect(second.get(id)).toBeUndefined();
  });

  it("keeps dump-restored imports when refresh only covers watch paths", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "store-dump-retain-"));
    const cacheDir = path.join(dir, "cache");
    const watched = path.join(dir, "watched.jsonl");
    const imported = path.join(dir, "imported.jsonl");
    const body = readFileSync(path.join(fixtures, "wait-poll.jsonl"), "utf8");
    writeFileSync(watched, body);
    writeFileSync(
      imported,
      body.replace(/"s-poll"/g, '"s-import"'),
    );
    ageFile(watched);
    ageFile(imported);

    const first = new SessionStore({ cacheDir });
    first.refresh([watched, imported]);
    first.dump();
    expect(first.list().map((item) => item.id).sort()).toEqual([
      "s-import",
      "s-poll",
    ]);

    const second = new SessionStore({ cacheDir });
    second.loadDump();
    second.refresh([watched]);
    expect(second.list().map((item) => item.id).sort()).toEqual([
      "s-import",
      "s-poll",
    ]);
  });

  it("keeps dump sessions when stat fails for a refreshed path", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "store-dump-stat-"));
    const cacheDir = path.join(dir, "cache");
    const rollout = path.join(dir, "rollout.jsonl");
    writeFileSync(rollout, readFileSync(path.join(fixtures, "wait-poll.jsonl")));
    ageFile(rollout);

    const first = new SessionStore({ cacheDir });
    first.refresh([rollout]);
    const id = first.list()[0]!.id;
    first.dump();

    const second = new SessionStore({ cacheDir });
    expect(second.loadDump()).toBe(1);
    unlinkSync(rollout);
    const errors: string[] = [];
    second.refresh([rollout], {
      onError: (filePath) => errors.push(filePath),
    });
    expect(errors).toEqual([rollout]);
    expect(second.get(id)).toBeDefined();
  });

  it("clears derived data but keeps the store and preferences when pricing context no longer matches", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "store-dump-price-"));
    writeStoreDump(
      {
        version: STORE_DUMP_VERSION,
        pricingContext: "stale-pricing",
        sources: [],
        toggles: {},
        fingerprints: {},
      },
      dir,
    );
    writeStoredToggle(dir, "s-kept", { ...DEFAULT_WASTE_TOGGLES, poll: false });
    expect(existsSync(storeDbPath(dir))).toBe(true);
    expect(readStoreDump(dir, pricingCacheContext())).toBeUndefined();
    closeStoreDb(dir);
    // Preferences are user data: a pricing refresh rebuilds derived snapshots
    // without destroying the database file or the saved toggles.
    expect(existsSync(storeDbPath(dir))).toBe(true);
    expect(readStoredToggles(dir)["s-kept"]).toMatchObject({ poll: false });
  });

  it("treats .vscdb WAL growth as a fingerprint change", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "store-dump-wal-"));
    const db = path.join(dir, "state.vscdb");
    writeFileSync(db, "main");
    ageFile(db);
    const before = fileFingerprint(db);
    writeFileSync(`${db}-wal`, "wal-bytes");
    const after = fileFingerprint(db);
    expect(fingerprintsMatch(before, after)).toBe(false);
    expect(after.walSize).toBeGreaterThan(0);
    expect(
      shouldDeferSqliteWalReparse({
        recorded: before,
        current: after,
        fileBytes: SQLITE_WAL_REPARSE_MIN_BYTES,
        lastIngestAt: Date.now(),
        hasSources: true,
      }),
    ).toBe(true);
    expect(
      shouldDeferSqliteWalReparse({
        recorded: before,
        current: after,
        fileBytes: 1024,
        lastIngestAt: Date.now(),
        hasSources: true,
      }),
    ).toBe(false);
    expect(
      shouldDeferSqliteWalReparse({
        recorded: before,
        current: after,
        fileBytes: SQLITE_WAL_REPARSE_MIN_BYTES,
        lastIngestAt: Date.now() - 60_000,
        hasSources: true,
      }),
    ).toBe(false);
  });

  it("keeps the last parsed fingerprint and expires a deferred WAL reparse", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "store-dump-wal-defer-"));
    const cacheDir = path.join(dir, "cache");
    const rollout = path.join(dir, "rollout.jsonl");
    const db = path.join(dir, "state.vscdb");
    const wal = `${db}-wal`;
    writeFileSync(rollout, readFileSync(path.join(fixtures, "wait-poll.jsonl")));
    ageFile(rollout);
    writeFileSync(db, Buffer.alloc(11 * 1024 * 1024));
    writeFileSync(wal, "wal-v1");
    ageFile(db);
    ageFile(wal);

    const first = new SessionStore({ cacheDir });
    first.refresh([rollout]);
    const parsed = fileFingerprint(db);
    // Cancel refresh's scheduled dump before writing the crafted one.
    first.dump();

    // A real parsed snapshot repointed at the big SQLite file, so loadDump()
    // has a source + fingerprint without parsing a fake 11MB database.
    const snapshot = first.get(first.list()[0]!.id)!;
    writeStoreDump(
      {
        version: STORE_DUMP_VERSION,
        pricingContext: pricingCacheContext(),
        sources: [{ ...snapshot, path: db, children: [] }],
        toggles: {},
        fingerprints: { [db]: parsed },
      },
      dir,
    );

    const second = new SessionStore({ cacheDir });
    expect(second.loadDump()).toBe(1);
    // A WAL-only commit written while the engine was stopped.
    writeFileSync(wal, "wal-v2-with-new-events");
    utimesSync(wal, new Date(), new Date());
    const current = fileFingerprint(db);
    expect(fingerprintsMatch(parsed, current)).toBe(false);
    expect(second.canSkipStartupIngest(db)).toBe(true);
    const delay = second.sqliteWalReparseDelayMs(db);
    expect(delay).toBeGreaterThan(0);
    expect(delay).toBeLessThanOrEqual(SQLITE_WAL_REPARSE_COOLDOWN_MS);

    // The deferral must not persist a fingerprint for WAL data we skipped.
    second.refresh([db]);
    second.dump({ force: true });
    const persisted = readStoreDump(dir, pricingCacheContext());
    expect(fingerprintsMatch(persisted?.fingerprints[db], parsed)).toBe(true);
    expect(fingerprintsMatch(persisted?.fingerprints[db], current)).toBe(false);

    // Once the cooldown expires the same WAL change is no longer skippable.
    const startedAt = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(startedAt + SQLITE_WAL_REPARSE_COOLDOWN_MS + 1_000);
      expect(second.canSkipStartupIngest(db)).toBe(false);
      expect(second.sqliteWalReparseDelayMs(db)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
    closeStoreDb(dir);
  });

  it("schedules a dump after ingestPath", () => {
    vi.useFakeTimers();
    const dir = mkdtempSync(path.join(tmpdir(), "store-dump-schedule-"));
    const cacheDir = path.join(dir, "cache");
    const rollout = path.join(dir, "rollout.jsonl");
    writeFileSync(rollout, readFileSync(path.join(fixtures, "wait-poll.jsonl")));
    ageFile(rollout);

    const store = new SessionStore({ cacheDir });
    store.ingestPath(rollout);
    // Per-file cache may create store.db immediately; the dump meta lands later.
    expect(readStoreDump(dir)?.sources.length ?? 0).toBe(0);
    vi.advanceTimersByTime(2_000);
    expect(readStoreDump(dir)?.sources.length).toBe(1);
  });

  it("skips re-ingest for fingerprint-matched paths that contribute no sources", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "store-dump-empty-fp-"));
    const cacheDir = path.join(dir, "cache");
    const canonical = path.join(dir, "canonical.jsonl");
    const duplicate = path.join(dir, "duplicate.jsonl");
    const body = readFileSync(path.join(fixtures, "wait-poll.jsonl"), "utf8");
    writeFileSync(canonical, body);
    writeFileSync(duplicate, body);
    ageFile(canonical);
    ageFile(duplicate);

    const first = new SessionStore({ cacheDir });
    first.refresh([canonical, duplicate]);
    expect(first.list()).toHaveLength(1);
    // Only canonical keeps a source; duplicate is fingerprint-only (same session id).
    first.dump({ force: true });

    chmodSync(duplicate, 0o000);
    try {
      const second = new SessionStore({ cacheDir });
      expect(second.loadDump()).toBe(1);
      second.refresh([canonical, duplicate]);
      expect(second.list()).toHaveLength(1);
      expect(second.list()[0]!.id).toBe("s-poll");
    } finally {
      chmodSync(duplicate, 0o600);
    }
  });

  it("does not let JSONL replace a dump-restored .vscdb session during light refresh", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "store-dump-vscdb-prefer-"));
    const cacheDir = path.join(dir, "cache");
    const rollout = path.join(dir, "agent.jsonl");
    const vscdb = path.join(dir, "state.vscdb");
    writeFileSync(rollout, readFileSync(path.join(fixtures, "wait-poll.jsonl")));
    writeFileSync(vscdb, "placeholder");
    ageFile(rollout);
    ageFile(vscdb);

    const seed = new SessionStore({ cacheDir });
    seed.refresh([rollout]);
    const fromJsonl = seed.get("s-poll")!;
    writeStoreDump(
      {
        version: STORE_DUMP_VERSION,
        pricingContext: pricingCacheContext(),
        sources: [
          {
            ...fromJsonl,
            path: vscdb,
            parentId: "cursor:parent",
            children: [],
          },
        ],
        toggles: {},
        fingerprints: {
          [path.resolve(vscdb)]: fileFingerprint(vscdb),
        },
      },
      dir,
    );

    const store = new SessionStore({ cacheDir });
    expect(store.loadDump()).toBe(1);
    // Light refresh: JSONL only (vscdb deferred). Must keep the dump row.
    store.refresh([rollout]);
    const kept = store.get("s-poll")!;
    expect(kept.path).toBe(vscdb);
    expect(kept.parentId).toBe("cursor:parent");
  });

  it("keeps fingerprint-only paths across a partial refresh", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "store-dump-fp-partial-"));
    const cacheDir = path.join(dir, "cache");
    const canonical = path.join(dir, "canonical.jsonl");
    const duplicate = path.join(dir, "duplicate.jsonl");
    const body = readFileSync(path.join(fixtures, "wait-poll.jsonl"), "utf8");
    writeFileSync(canonical, body);
    writeFileSync(duplicate, body);
    ageFile(canonical);
    ageFile(duplicate);

    const first = new SessionStore({ cacheDir });
    // Ingest duplicate first so canonical wins the source path; duplicate is
    // fingerprint-only and used to be dropped on a partial refresh.
    first.refresh([duplicate, canonical]);
    first.dump({ force: true });
    expect(first.get("s-poll")?.path).toBe(canonical);
    expect(
      readStoreDump(dir, pricingCacheContext())!.fingerprints[path.resolve(duplicate)],
    ).toBeDefined();

    const mid = new SessionStore({ cacheDir });
    mid.loadDump();
    mid.refresh([canonical]); // partial — must not drop duplicate fingerprint
    mid.dump({ force: true });
    expect(
      readStoreDump(dir, pricingCacheContext())!.fingerprints[path.resolve(duplicate)],
    ).toBeDefined();

    chmodSync(duplicate, 0o000);
    try {
      const cold = new SessionStore({ cacheDir });
      cold.loadDump();
      cold.refresh([canonical, duplicate]);
      expect(cold.list()).toHaveLength(1);
    } finally {
      chmodSync(duplicate, 0o600);
    }
  });

  it("persists new fingerprints when refresh membership is unchanged", () => {
    // Simulates a dump that already has the session but lacks a duplicate-path
    // fingerprint (e.g. Cursor JSONL covered by state.vscdb). After refresh the
    // fingerprint must land on disk even though no source id was added.
    const dir = mkdtempSync(path.join(tmpdir(), "store-dump-fp-persist-"));
    const cacheDir = path.join(dir, "cache");
    const canonical = path.join(dir, "canonical.jsonl");
    const duplicate = path.join(dir, "duplicate.jsonl");
    const body = readFileSync(path.join(fixtures, "wait-poll.jsonl"), "utf8");
    writeFileSync(canonical, body);
    writeFileSync(duplicate, body);
    ageFile(canonical);
    ageFile(duplicate);

    const seed = new SessionStore({ cacheDir });
    seed.refresh([canonical]);
    seed.dump({ force: true });
    expect(Object.keys(readStoreDump(dir, pricingCacheContext())!.fingerprints)).toEqual([
      path.resolve(canonical),
    ]);

    const mid = new SessionStore({ cacheDir });
    expect(mid.loadDump()).toBe(1);
    mid.refresh([canonical, duplicate]);
    mid.dump(); // must flush fingerprint-only dirty state
    const dumped = readStoreDump(dir, pricingCacheContext())!;
    expect(dumped.fingerprints[path.resolve(duplicate)]).toBeDefined();

    chmodSync(duplicate, 0o000);
    try {
      const cold = new SessionStore({ cacheDir });
      expect(cold.loadDump()).toBe(1);
      cold.refresh([canonical, duplicate]);
      expect(cold.list()).toHaveLength(1);
    } finally {
      chmodSync(duplicate, 0o600);
    }
  });

  it("does not rewrite the dump when refresh only reuses fingerprints", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "store-dump-clean-"));
    const cacheDir = path.join(dir, "cache");
    const rollout = path.join(dir, "rollout.jsonl");
    writeFileSync(rollout, readFileSync(path.join(fixtures, "wait-poll.jsonl")));
    ageFile(rollout);

    const first = new SessionStore({ cacheDir });
    first.refresh([rollout]);
    first.dump({ force: true });
    closeStoreDb(dir);
    const before = readFileSync(storeDbPath(dir));

    const second = new SessionStore({ cacheDir });
    second.loadDump();
    second.refresh([rollout]);
    second.dump();
    closeStoreDb(dir);
    expect(readFileSync(storeDbPath(dir)).equals(before)).toBe(true);
  });

  it("reuses fingerprint-matched files even inside the isLive window", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "store-dump-live-reuse-"));
    const cacheDir = path.join(dir, "cache");
    const rollout = path.join(dir, "rollout.jsonl");
    writeFileSync(rollout, readFileSync(path.join(fixtures, "wait-poll.jsonl")));
    // mtime=now → isLive, but fingerprint still matches the dump.
    utimesSync(rollout, Date.now() / 1000, Date.now() / 1000);

    const first = new SessionStore({ cacheDir });
    first.refresh([rollout]);
    first.dump({ force: true });
    // Touch mtime again without changing size so a naive live check would
    // re-ingest; keep size identical and update the dump fingerprint instead.
    const body = readFileSync(rollout);
    writeFileSync(rollout, body);
    const second = new SessionStore({ cacheDir });
    second.loadDump();
    // Refresh once to record the new mtime fingerprint, then dump.
    second.refresh([rollout]);
    second.dump({ force: true });

    chmodSync(rollout, 0o000);
    try {
      const third = new SessionStore({ cacheDir });
      third.loadDump();
      third.refresh([rollout]);
      expect(third.list()).toHaveLength(1);
    } finally {
      chmodSync(rollout, 0o600);
    }
  });
});

it("flushes changes under the same path and session ID before a restart", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "store-dump-content-"));
  const file = path.join(dir, "rollout.jsonl");
  const input = readFileSync(path.join(fixtures, "wait-poll.jsonl"), "utf8");
  const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
  writeFileSync(file, input);
  store.refresh([file]);
  store.dump();
  writeFileSync(file, input.split("\n").filter((line) => !line.includes('"token_count"')).join("\n"));
  store.refresh([file]);
  const last = store.get("s-poll")!.cost.raw;
  expect(last).toBe(0);
  store.dump();
  const restarted = new SessionStore({ cacheDir: path.join(dir, "cache") });
  restarted.loadDump();
  expect(restarted.get("s-poll")?.cost.raw).toBe(last);
});

it("rebuilds from an unchanged source after a corrupt snapshot and restores its preference", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "store-corrupt-row-"));
  const file = path.join(dir, "rollout.jsonl");
  const cacheDir = path.join(dir, "cache");
  writeFileSync(file, readFileSync(path.join(fixtures, "wait-poll.jsonl")));
  const first = new SessionStore({ cacheDir });
  first.refresh([file]);
  first.setToggles("s-poll", { poll: false });
  first.dump();
  const db = new DatabaseSync(storeDbPath(dir));
  try {
    db.prepare("UPDATE sources SET snapshot_json = ? WHERE id = 's-poll'").run("{");
  } finally {
    db.close();
  }
  const second = new SessionStore({ cacheDir });
  second.loadDump();
  second.refresh([file]);
  expect(second.get("s-poll")?.toggles.poll).toBe(false);
});

it("drops a removed watch root but retains deferred databases and imported files", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "store-scope-"));
  const file = (name: string) => path.join(dir, name + ".jsonl");
  const fixture = readFileSync(path.join(fixtures, "wait-poll.jsonl"), "utf8");
  for (const name of ["current", "previous", "deferred", "imported"]) {
    writeFileSync(file(name), fixture.replaceAll("s-poll", name));
  }
  const cacheDir = path.join(dir, "cache");
  const first = new SessionStore({ cacheDir });
  first.refresh(["current", "previous", "deferred", "imported"].map(file));
  first.dump();
  const restarted = new SessionStore({ cacheDir });
  restarted.loadDump();
  restarted.refresh([file("current")], { retainPaths: [file("deferred"), file("imported")] });
  expect(restarted.list().map(({ id }) => id).sort()).toEqual(["current", "deferred", "imported"]);
});

it("serves a warm overview and list without reading evidence, then hydrates the selected session", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "store-lazy-evidence-"));
  const cacheDir = path.join(dir, "cache");
  const file = path.join(dir, "pi.jsonl");
  const marker = "detail-only-evidence";
  const fixture = readFileSync(path.join(fixtures, "../native/pi.jsonl"), "utf8").replace("Read the README", marker);
  writeFileSync(file, fixture);
  ageFile(file);
  const first = new SessionStore({ cacheDir });
  first.refresh([file]);
  const expectedList = first.list();
  const opts = { watchPath: "", timezone: "Asia/Singapore", now: "2026-10-08T12:00:00Z", dayCount: 2 };
  const expectedOverview = first.overview(opts);
  const expectedDetail = first.get("pi:native-pi");
  expect(expectedDetail?.turns[0]?.prompt).toContain(marker);
  first.dump();
  const parse = vi.spyOn(JSON, "parse");
  try {
    const second = new SessionStore({ cacheDir });
    second.loadDump();
    expect(second.list()).toEqual(expectedList);
    expect(second.overview(opts)).toEqual(expectedOverview);
    expect(parse.mock.calls.some(([input]) => String(input).includes(marker))).toBe(false);
    expect(second.get("pi:native-pi")).toEqual(expectedDetail);
    expect(parse.mock.calls.some(([input]) => String(input).includes(marker))).toBe(true);
  } finally {
    parse.mockRestore();
    closeStoreDb(dir);
  }
});

it("upgrades a legacy dump without the original log and only rewrites changed evidence afterward", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "store-index-upgrade-"));
  const cacheDir = path.join(dir, "cache");
  const input = readFileSync(path.join(fixtures, "wait-poll.jsonl"), "utf8");
  const files = ["one", "two"].map((id) => {
    const file = path.join(dir, id + ".jsonl");
    writeFileSync(file, input.replaceAll("s-poll", id));
    ageFile(file);
    return file;
  });
  const first = new SessionStore({ cacheDir });
  first.refresh(files);
  first.dump();
  const db = new DatabaseSync(storeDbPath(dir));
  try {
    // Older engines have complete source rows but no companion analysis table.
    db.exec("DELETE FROM source_index");
    unlinkSync(files[1]!);
    const restarted = new SessionStore({ cacheDir });
    expect(await restarted.restoreForStartup()).toBe(2);
    expect(restarted.get("two")?.turns).toEqual(first.get("two")?.turns);
    expect(db.prepare("SELECT count(*) AS n FROM source_index").get()?.n).toBe(2);
    db.exec(`CREATE TABLE source_writes(id TEXT);
      CREATE TRIGGER changed AFTER UPDATE ON sources BEGIN INSERT INTO source_writes VALUES(NEW.id); END;`);
    writeFileSync(files[0]!, input.replaceAll("s-poll", "one").split("\n").filter((line) => !line.includes('"token_count"')).join("\n"));
    restarted.ingestPath(files[0]!);
    restarted.dump();
    expect(db.prepare("SELECT id FROM source_writes").all()).toEqual([{ id: "one" }]);
    const final = new SessionStore({ cacheDir });
    final.loadDump();
    expect(final.get("one")?.cost.raw).toBe(0);
    expect(final.get("two")?.cost.raw).toBe(first.get("two")?.cost.raw);
  } finally {
    db.close();
    closeStoreDb(dir);
  }
});

it("publishes background repricing atomically and persists it for a warm restart", async () => {
  const prev = process.env.TOKEN_ANALYSER_HOME;
  const dir = mkdtempSync(path.join(tmpdir(), "store-price-worker-"));
  process.env.TOKEN_ANALYSER_HOME = dir;
  const config = path.join(dir, "config.json");
  const firstPath = path.join(dir, "one.jsonl");
  const secondPath = path.join(dir, "two.jsonl");
  const fixture = readFileSync(path.join(fixtures, "wait-poll.jsonl"), "utf8");
  try {
    writeFileSync(config, JSON.stringify({ usd_per_credit: 0.01 }));
    writeFileSync(firstPath, fixture.replaceAll("s-poll", "one"));
    writeFileSync(secondPath, fixture.replaceAll("s-poll", "two"));
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    store.refresh([firstPath, secondPath]);
    store.dump();
    const before = store.get("one")!.cost.usd!;
    expect(before).toBeGreaterThan(0);
    writeFileSync(config, JSON.stringify({ usd_per_credit: 0.02 }));
    unlinkSync(secondPath);
    await expect(store.repriceInBackground()).rejects.toThrow();
    expect(store.get("one")?.cost.usd).toBe(before);
    writeFileSync(secondPath, fixture.replaceAll("s-poll", "two"));
    await store.repriceInBackground();
    expect(store.get("one")?.cost.usd).toBeCloseTo(before * 2, 10);
    store.dump();
    const restarted = new SessionStore({ cacheDir: path.join(dir, "cache") });
    expect(restarted.loadDump()).toBe(2);
    expect(restarted.get("two")?.cost.usd).toBeCloseTo(before * 2, 10);
  } finally {
    closeStoreDb(dir);
    if (prev === undefined) delete process.env.TOKEN_ANALYSER_HOME;
    else process.env.TOKEN_ANALYSER_HOME = prev;
  }
});
