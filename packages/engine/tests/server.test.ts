import { describe, expect, it, afterEach } from "vitest";
import {
  existsSync,
  readFileSync,
  readdirSync,
  mkdirSync,
  utimesSync,
  writeFileSync,
  mkdtempSync,
} from "node:fs";
import { tmpdir } from "node:os";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SessionStore } from "../src/store.ts";
import {
  gracefulShutdown,
  loadImportedSessions,
  startServer,
} from "../src/server.ts";
import { loadRateCard } from "../src/rate-card.ts";

const fixtures = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../fixtures/redacted",
);

function waitPollAsS1(): string {
  return readFileSync(path.join(fixtures, "wait-poll.jsonl"), "utf8").replaceAll(
    '"s-poll"',
    '"s1"',
  );
}

function seedStore(store: SessionStore, dir: string): string {
  const rolloutPath = path.join(dir, "rollout-s1.jsonl");
  writeFileSync(rolloutPath, waitPollAsS1());
  store.refresh([rolloutPath]);
  return rolloutPath;
}

describe("startServer", () => {
  const homes: string[] = [];

  afterEach(() => {
    delete process.env.TOKEN_ANALYSER_HOME;
  });

  it("serves the shell config while a local ledger is restoring and exposes reconciliation progress", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-restore-"));
    process.env.TOKEN_ANALYSER_HOME = dir;
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    let ready!: () => void;
    const localReady = new Promise<void>((resolve) => { ready = resolve; });
    let progress: { completed: number; total: number } | undefined = { completed: 1, total: 2 };
    const server = await startServer({ port: 0, store, localReady, indexing: () => progress });
    try {
      let answered = false;
      const list = fetch(`${server.url}/sessions`).then((response) => {
        answered = true;
        return response.json();
      });
      expect((await fetch(`${server.url}/config`)).ok).toBe(true);
      expect(answered).toBe(false);
      seedStore(store, dir);
      ready();
      expect(await list).toMatchObject({ sessions: [{ id: "s1" }], indexing: progress });
      expect(await (await fetch(`${server.url}/overview`)).json()).toMatchObject({ sessionCount: 1, indexing: progress });
      progress = undefined;
      expect(await (await fetch(`${server.url}/overview`)).json()).not.toHaveProperty("indexing");
    } finally {
      ready();
      await server.close();
    }
  });

  it("shares same-window temperature queries and refreshes when requested", async () => {
    let calls = 0;
    const dir = mkdtempSync(path.join(tmpdir(), "server-temperature-"));
    process.env.TOKEN_ANALYSER_HOME = dir;
    const server = await startServer({
      port: 0,
      hardwareFetch: async () => {
        calls += 1;
        return { ok: true, status: 200, json: async () => ({
          status: "success", data: { resultType: "matrix", result: [] },
        }) };
      },
    });
    try {
      const endpoint = `${server.url}/temps/history?seconds=3600`;
      const replies = await Promise.all([fetch(endpoint), fetch(endpoint)]);
      expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
      expect(calls).toBe(8);
      await (await fetch(endpoint + "&refresh=1")).json();
      expect(calls).toBe(16);
    } finally {
      await server.close();
    }
  });

  it("lists sessions, returns snapshot, patches toggles, imports ndjson, and streams SSE", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-"));
    process.env.TOKEN_ANALYSER_HOME = dir;
    homes.push(dir);

    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    seedStore(store, dir);

    const server = await startServer({ port: 0, store });

    try {
      const listRes = await fetch(`${server.url}/sessions`);
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as { sessions: { id: string }[] };
      expect(listBody.sessions).toHaveLength(1);
      expect(listBody.sessions[0]!.id).toBe("s1");

      const snapRes = await fetch(`${server.url}/sessions/s1`);
      expect(snapRes.status).toBe(200);
      const snap = (await snapRes.json()) as { waste: { raw: number }; cost: { raw: number } };
      expect(snap.waste.raw).toBe(snap.cost.raw);

      const patchRes = await fetch(`${server.url}/sessions/s1/waste-toggles`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ poll: false }),
      });
      expect(patchRes.status).toBe(200);
      const patched = (await patchRes.json()) as { waste: { raw: number } };
      expect(patched.waste.raw).toBe(0);

      const spawnCoord = readFileSync(
        path.join(fixtures, "spawn-coord.jsonl"),
        "utf8",
      );
      const importRes = await fetch(`${server.url}/import`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-ndjson",
          "X-Filename": "spawn-coord.jsonl",
        },
        body: spawnCoord,
      });
      expect(importRes.status).toBe(200);
      const imported = (await importRes.json()) as { id: string; live: boolean };
      expect(imported).toMatchObject({ id: "s-coord", live: false });

      const listAfterImport = await fetch(`${server.url}/sessions`);
      const listAfterBody = (await listAfterImport.json()) as {
        sessions: { id: string; live: boolean }[];
      };
      expect(listAfterBody.sessions.find((session) => session.id === "s-coord")?.live).toBe(false);

      const events: string[] = [];
      const controller = new AbortController();
      const streamRes = await fetch(`${server.url}/stream`, {
        signal: controller.signal,
      });
      expect(streamRes.headers.get("content-type")).toContain("text/event-stream");

      const reader = streamRes.body!.getReader();
      const decoder = new TextDecoder();
      void (async () => {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            events.push(decoder.decode(value));
          }
        } catch {
          // aborted
        }
      })();

      const extraPath = path.join(dir, "rollout-extra.jsonl");
      writeFileSync(
        extraPath,
        '{"timestamp":"2026-08-27T00:00:00.000Z","type":"session_meta","payload":{"id":"sse-1","session_id":"sse-1"}}\n',
      );
      store.ingestPath(extraPath);

      const deadline = Date.now() + 1000;
      while (Date.now() < deadline) {
        const joined = events.join("");
        if (joined.includes("session_added") || joined.includes("session_updated")) {
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }

      controller.abort();

      expect(events.join("")).toMatch(/session_(added|updated)/);
    } finally {
      await server.close();
    }
  });

  it("restores imports after restart and never overwrites a same-name file", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-import-restore-"));
    process.env.TOKEN_ANALYSER_HOME = dir;
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    const server = await startServer({ port: 0, store });

    try {
      const first = await fetch(`${server.url}/import`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-ndjson",
          "X-Filename": "session.ndjson",
        },
        body: readFileSync(path.join(fixtures, "spawn-coord.jsonl"), "utf8"),
      });
      expect(first.status).toBe(200);

      const second = await fetch(`${server.url}/import`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-ndjson",
          "X-Filename": "session.ndjson",
        },
        body: waitPollAsS1(),
      });
      expect(second.status).toBe(200);
    } finally {
      await server.close();
    }

    const importsDir = path.join(dir, "imports");
    expect(readdirSync(importsDir).sort()).toEqual([
      "session-2.ndjson",
      "session.ndjson",
    ]);

    const restarted = new SessionStore({ cacheDir: path.join(dir, "cache-2") });
    expect(loadImportedSessions(restarted, importsDir).sort()).toEqual([
      "s-coord",
      "s1",
    ]);
    expect(restarted.list().map((item) => item.id).sort()).toEqual([
      "s-coord",
      "s1",
    ]);
  });

  it("reserves a unique name when same-name uploads arrive concurrently", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-import-race-"));
    process.env.TOKEN_ANALYSER_HOME = dir;
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    const server = await startServer({ port: 0, store });
    const firstBody = waitPollAsS1().replaceAll('"s1"', '"race-one"');
    const secondBody = waitPollAsS1().replaceAll('"s1"', '"race-two"');

    let finishFirst!: () => void;
    let firstFinished = false;
    const firstResponse = new Promise<number>((resolve, reject) => {
      const url = new URL(`${server.url}/import`);
      const request = http.request(
        {
          hostname: url.hostname,
          port: Number(url.port),
          path: url.pathname,
          method: "POST",
          headers: {
            "Content-Type": "application/x-ndjson",
            "X-Filename": "race.ndjson",
            "Content-Length": Buffer.byteLength(firstBody),
          },
        },
        (response) => {
          response.resume();
          response.on("end", () => resolve(response.statusCode ?? 0));
        },
      );
      request.on("error", reject);
      request.write(firstBody.slice(0, 1));
      finishFirst = () => {
        if (firstFinished) return;
        firstFinished = true;
        request.end(firstBody.slice(1));
      };
    });

    try {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const secondResponse = await fetch(`${server.url}/import`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-ndjson",
          "X-Filename": "race.ndjson",
        },
        body: secondBody,
      });
      await secondResponse.text();
      finishFirst();
      expect(await firstResponse).toBe(200);
      expect(secondResponse.status).toBe(200);

      const files = readdirSync(path.join(dir, "imports"))
        .filter((name) => name.startsWith("race"))
        .sort();
      expect(files).toEqual(["race-2.ndjson", "race.ndjson"]);
      expect(readFileSync(path.join(dir, "imports", files[0]!), "utf8")).toContain(
        '"race-one"',
      );
      expect(readFileSync(path.join(dir, "imports", files[1]!), "utf8")).toContain(
        '"race-two"',
      );
    } finally {
      finishFirst();
      await server.close();
    }
  });

  it("keeps a loaded canonical session when importing the same id over HTTP", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-import-canonical-http-"));
    process.env.TOKEN_ANALYSER_HOME = dir;
    const watchedPath = path.join(dir, "rollout-s1.jsonl");
    writeFileSync(watchedPath, waitPollAsS1());
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    store.refresh([watchedPath]);
    const before = store.get("s1")!;
    const server = await startServer({ port: 0, store });

    try {
      const response = await fetch(`${server.url}/import`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-ndjson",
          "X-Filename": "stale.ndjson",
        },
        body: waitPollAsS1().replace('"input_tokens":90', '"input_tokens":900'),
      });
      const imported = (await response.json()) as { id: string; path: string; cost: { raw: number } };
      expect(response.status).toBe(200);
      expect(imported.id).toBe("s1");
      expect(imported.path).toBe(watchedPath);
      expect(imported.cost.raw).toBe(before.cost.raw);
    } finally {
      await server.close();
    }
  });

  it("keeps a watched session canonical when an import has the same id", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-import-duplicate-id-"));
    const importsDir = path.join(dir, "imports");
    mkdirSync(importsDir);
    const watchedPath = path.join(dir, "rollout-s1.jsonl");
    writeFileSync(watchedPath, waitPollAsS1());
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    store.refresh([watchedPath]);
    const importedPath = path.join(importsDir, "same-id.ndjson");
    writeFileSync(importedPath, waitPollAsS1().replace("100", "999"), {
      flag: "w",
    });

    loadImportedSessions(store, importsDir);

    expect(store.get("s1")?.path).toBe(watchedPath);
  });

  it("restores the newest copy when durable imports share a session id", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-import-newest-"));
    const importsDir = path.join(dir, "imports");
    mkdirSync(importsDir);
    const older = path.join(importsDir, "older.ndjson");
    const newer = path.join(importsDir, "newer.ndjson");
    writeFileSync(older, waitPollAsS1());
    writeFileSync(
      newer,
      waitPollAsS1().replaceAll('"input_tokens":90', '"input_tokens":900'),
    );
    utimesSync(older, new Date(1_000), new Date(1_000));
    utimesSync(newer, new Date(2_000), new Date(2_000));

    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    loadImportedSessions(store, importsDir);

    expect(store.get("s1")?.path).toBe(newer);
    expect(store.get("s1")?.cost.raw).toBe(910);
  });

  it("rejects imported payloads whose filename is not JSONL or NDJSON", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-import-name-"));
    process.env.TOKEN_ANALYSER_HOME = dir;
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    const server = await startServer({ port: 0, store });
    try {
      const res = await fetch(`${server.url}/import`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-ndjson",
          "X-Filename": "session.txt",
        },
        body: waitPollAsS1(),
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_filename" });
    } finally {
      await server.close();
    }
  });

  it("accepts percent-encoded UTF-8 import filenames", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-import-unicode-name-"));
    process.env.TOKEN_ANALYSER_HOME = dir;
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    const server = await startServer({ port: 0, store });

    try {
      const response = await fetch(`${server.url}/import`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-ndjson",
          "X-Filename": encodeURIComponent("会话.ndjson"),
        },
        body: waitPollAsS1(),
      });
      expect(response.status).toBe(200);
      expect(readdirSync(path.join(dir, "imports"))).toContain("会话.ndjson");
    } finally {
      await server.close();
    }
  });

  it("returns an overview of root sessions", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-overview-"));
    process.env.TOKEN_ANALYSER_HOME = dir;
    homes.push(dir);

    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    seedStore(store, dir);

    const server = await startServer({ port: 0, store });

    try {
      const res = await fetch(`${server.url}/overview`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        sessionCount: number;
        turnCount: number;
        slices: { key: string; raw: number }[];
        rateCardAsOf: string;
      };
      expect(body.sessionCount).toBe(1);
      expect(body.turnCount).toBeGreaterThan(0);
      expect(body.slices.some((s) => s.key === "waiting" && s.raw > 0)).toBe(true);

      const emptyRes = await fetch(
        `${server.url}/overview?since=2099-01-01T00:00:00.000Z`,
      );
      expect(emptyRes.status).toBe(200);
      const emptyBody = (await emptyRes.json()) as { sessionCount: number };
      expect(emptyBody.sessionCount).toBe(0);
      expect(body.rateCardAsOf).toBe(loadRateCard().as_of);
    } finally {
      await server.close();
    }
  });

  it("answers CORS preflight with allowed headers", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-cors-"));
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    const server = await startServer({ port: 0, store });
    try {
      const res = await fetch(`${server.url}/import`, {
        method: "OPTIONS",
      });
      expect(res.status).toBe(204);
      const allow = res.headers.get("access-control-allow-headers") ?? "";
      expect(allow.toLowerCase()).toContain("content-type");
      expect(allow.toLowerCase()).toContain("x-filename");
    } finally {
      await server.close();
    }
  });

  it("returns 404 for unknown session", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-404-"));
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    const server = await startServer({ port: 0, store });

    try {
      const res = await fetch(`${server.url}/sessions/missing`);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    } finally {
      await server.close();
    }
  });

  it("rejects invalid import paths", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-import-"));
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    const server = await startServer({ port: 0, store });

    try {
      const res = await fetch(`${server.url}/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: "relative.jsonl" }),
      });
      expect(res.status).toBe(400);
    } finally {
      await server.close();
    }
  });

  it("rejects malformed JSON bodies without taking down the server", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-invalid-body-"));
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    const server = await startServer({ port: 0, store });

    try {
      const importRes = await fetch(`${server.url}/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "null",
      });
      expect(importRes.status).toBe(400);

      const toggleRes = await fetch(`${server.url}/sessions/missing/waste-toggles`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: "null",
      });
      expect(toggleRes.status).toBe(404);

      const alive = await fetch(`${server.url}/sessions`);
      expect(alive.status).toBe(200);
    } finally {
      await server.close();
    }
  });

  it("streams session_error when import ingest fails", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-import-err-"));
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    const server = await startServer({ port: 0, store });

    try {
      const events: string[] = [];
      const controller = new AbortController();
      const streamRes = await fetch(`${server.url}/stream`, {
        signal: controller.signal,
      });
      const reader = streamRes.body!.getReader();
      const decoder = new TextDecoder();
      void (async () => {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            events.push(decoder.decode(value));
          }
        } catch {
          // aborted
        }
      })();

      const missingPath = path.join(dir, "missing-rollout.jsonl");
      const importRes = await fetch(`${server.url}/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: missingPath }),
      });
      expect(importRes.status).toBe(500);
      expect(await importRes.json()).toEqual({ error: "ingest_failed" });

      const deadline = Date.now() + 1000;
      while (Date.now() < deadline) {
        if (events.join("").includes("session_error")) break;
        await new Promise((r) => setTimeout(r, 25));
      }

      controller.abort();

      expect(events.join("")).toContain("event: session_error");
      expect(events.join("")).toMatch(/"reason":/);
    } finally {
      await server.close();
    }
  });

  it("emits session_updated for the parent when a child is ingested", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-child-sse-"));
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    const parentPath = path.join(dir, "rollout-parent.jsonl");
    const childPath = path.join(dir, "rollout-child.jsonl");
    writeFileSync(
      parentPath,
      waitPollAsS1().replaceAll('"s1"', '"parent-1"'),
    );
    writeFileSync(
      childPath,
      readFileSync(path.join(fixtures, "child-prefix.jsonl"), "utf8"),
    );
    store.refresh([parentPath]);

    const server = await startServer({ port: 0, store });

    try {
      const events: string[] = [];
      const controller = new AbortController();
      const streamRes = await fetch(`${server.url}/stream`, {
        signal: controller.signal,
      });
      const reader = streamRes.body!.getReader();
      const decoder = new TextDecoder();
      void (async () => {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            events.push(decoder.decode(value));
          }
        } catch {
          // aborted
        }
      })();

      store.ingestPath(childPath);

      const deadline = Date.now() + 1000;
      while (Date.now() < deadline) {
        const joined = events.join("");
        if (joined.includes("parent-1")) break;
        await new Promise((r) => setTimeout(r, 25));
      }

      controller.abort();

      const joined = events.join("");
      expect(joined).toContain("event: session_updated");
      expect(joined).toContain('"id":"parent-1"');
      expect(joined).not.toMatch(/event: session_added[\s\S]*"id":"child-1"/);
    } finally {
      await server.close();
    }
  });

  it("rejects oversized import bodies with 413", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-413-"));
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    const server = await startServer({
      port: 0,
      store,
      maxImportBytes: 16,
    });
    try {
      const res = await fetch(`${server.url}/import`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-ndjson",
          "X-Filename": "rollout-big.jsonl",
        },
        body: "x".repeat(64),
      });
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual({ error: "payload_too_large" });
    } finally {
      await server.close();
    }
  });

  it("rejects oversized JSON import bodies with 413", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-413-json-"));
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    const server = await startServer({
      port: 0,
      store,
      maxImportBytes: 16,
    });
    try {
      const res = await fetch(`${server.url}/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "x".repeat(64),
      });
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual({ error: "payload_too_large" });
    } finally {
      await server.close();
    }
  });

  it("retries EADDRINUSE long enough for a previous engine to finish dumping", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-retry-bind-"));
    process.env.TOKEN_ANALYSER_HOME = dir;
    const blocker = http.createServer((_req, res) => res.end());
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    const port = (blocker.address() as { port: number }).port;

    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    const starting = startServer({
      port,
      store,
      listenRetry: { retries: 20, retryMs: 50 },
    });

    await new Promise((resolve) => setTimeout(resolve, 80));
    await new Promise<void>((resolve, reject) =>
      blocker.close((err) => (err ? reject(err) : resolve())),
    );

    const server = await starting;
    try {
      expect(server.url).toBe(`http://127.0.0.1:${port}`);
      const res = await fetch(`${server.url}/sessions`);
      expect(res.status).toBe(200);
    } finally {
      await server.close();
    }
  });

  it("releases the listen port before dump so a restart can bind immediately", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-shutdown-"));
    process.env.TOKEN_ANALYSER_HOME = dir;
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    const first = await startServer({ port: 0, store });
    const port = Number(new URL(first.url).port);

    let dumpGate!: () => void;
    const dumpStarted = new Promise<void>((resolve) => {
      dumpGate = resolve;
    });
    let dumpFinished = false;
    let exitCode: number | undefined;
    const order: string[] = [];

    const shuttingDown = gracefulShutdown({
      close: async () => {
        order.push("close");
        await first.close();
      },
      dump: async () => {
        order.push("dump-start");
        dumpGate();
        // Simulate a slow store.dump() without blocking the event loop, so we
        // can prove another process can bind the same port mid-dump.
        await new Promise((resolve) => setTimeout(resolve, 400));
        dumpFinished = true;
        order.push("dump-end");
      },
      exit: (code) => {
        exitCode = code;
        order.push("exit");
      },
    });

    await dumpStarted;
    expect(dumpFinished).toBe(false);

    const second = await startServer({ port, store });
    expect(second.url).toBe(`http://127.0.0.1:${port}`);
    await second.close();

    await shuttingDown;
    expect(dumpFinished).toBe(true);
    expect(exitCode).toBe(0);
    expect(order[0]).toBe("close");
    expect(order.indexOf("dump-start")).toBeGreaterThan(order.indexOf("close"));
    expect(order.at(-1)).toBe("exit");
  });

  it("rejects non-loopback Host headers and cross-origin state changes", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-guard-"));
    process.env.TOKEN_ANALYSER_HOME = dir;
    homes.push(dir);
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    seedStore(store, dir);
    const server = await startServer({ port: 0, store });
    try {
      const target = new URL(`${server.url}/sessions`);
      const rebinding = await new Promise<number>((resolve, reject) => {
        const request = http.request(
          {
            hostname: target.hostname,
            port: target.port,
            path: target.pathname,
            method: "GET",
            headers: { Host: "attacker.example" },
          },
          (response) => {
            response.resume();
            response.on("end", () => resolve(response.statusCode ?? 0));
          },
        );
        request.on("error", reject);
        request.end();
      });
      expect(rebinding).toBe(403);

      const crossOrigin = await fetch(`${server.url}/import`, {
        method: "POST",
        headers: {
          "Content-Type": "multipart/form-data; boundary=x",
          Origin: "https://evil.example",
        },
        body: "--x--",
      });
      expect(crossOrigin.status).toBe(403);

      const loopbackOrigin = await fetch(`${server.url}/sessions`, {
        headers: { Origin: "http://127.0.0.1:7788" },
      });
      expect(loopbackOrigin.status).toBe(200);
    } finally {
      await server.close();
    }
  });

  it("serves the power preview flag and rejects cross-site imports without Origin", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-config-"));
    process.env.TOKEN_ANALYSER_HOME = dir;
    homes.push(dir);
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    const server = await startServer({ port: 0, store });
    const previousPreview = process.env.ENABLE_POWER_PREVIEW;
    const target = new URL(server.url);
    const status = (
      headers: Record<string, string>,
      method = "GET",
      requestPath = "/sessions",
    ) => new Promise<number>((resolve, reject) => {
      const request = http.request(
        {
          hostname: target.hostname,
          port: target.port,
          path: requestPath,
          method,
          headers,
        },
        (response) => {
          response.resume();
          response.on("end", () => resolve(response.statusCode ?? 0));
        },
      );
      request.on("error", reject);
      request.end();
    });

    try {
      delete process.env.ENABLE_POWER_PREVIEW;
      const off = await fetch(`${server.url}/config`);
      expect(off.status).toBe(200);
      expect(await off.json()).toEqual({ powerPreview: false });

      process.env.ENABLE_POWER_PREVIEW = "1";
      const on = await fetch(`${server.url}/config`);
      expect(await on.json()).toEqual({ powerPreview: true });

      expect(await status({ Host: "127.0.0.1:7789" })).toBe(200);
      expect(await status({ Host: "localhost:7788" })).toBe(200);
      expect(await status({ Host: "localhost.evil.com" })).toBe(403);
      expect(await status({ Host: "localhost.evil.com:7789" })).toBe(403);

      expect(await status(
        { Host: target.host, "Sec-Fetch-Site": "cross-site", "Content-Type": "application/json" },
        "POST",
        "/import",
      )).toBe(403);
    } finally {
      if (previousPreview === undefined) delete process.env.ENABLE_POWER_PREVIEW;
      else process.env.ENABLE_POWER_PREVIEW = previousPreview;
      await server.close();
    }
  });

  it("deletes sessions via DELETE /sessions/:id, persists exclusion across restart, and preserves external logs", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-delete-"));
    process.env.TOKEN_ANALYSER_HOME = dir;
    homes.push(dir);
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    const logPath = seedStore(store, dir);
    const server = await startServer({ port: 0, store });
    try {
      const missing = await fetch(`${server.url}/sessions/does-not-exist`, {
        method: "DELETE",
      });
      expect(missing.status).toBe(404);

      const del = await fetch(`${server.url}/sessions/s1`, {
        method: "DELETE",
      });
      expect(del.status).toBe(200);
      expect(await del.json()).toEqual({ deleted: true, id: "s1" });
      expect(store.list()).toEqual([]);
      expect(existsSync(logPath)).toBe(true);

      store.refresh([logPath]);
      expect(store.list()).toEqual([]);

      const reopened = new SessionStore({ cacheDir: path.join(dir, "cache") });
      reopened.loadDump();
      reopened.refresh([logPath]);
      expect(reopened.list()).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("reports a missing bundle as 404 and serves the page for other paths", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-static-"));
    process.env.TOKEN_ANALYSER_HOME = dir;
    homes.push(dir);
    const staticDir = path.join(dir, "dist");
    mkdirSync(path.join(staticDir, "assets"), { recursive: true });
    writeFileSync(path.join(staticDir, "index.html"), "<!doctype html>");
    writeFileSync(path.join(staticDir, "assets", "index-abcdefgh.js"), "1");
    const server = await startServer({
      port: 0, staticDir, store: new SessionStore({ cacheDir: path.join(dir, "cache") }),
    });
    try {
      const bundle = await fetch(`${server.url}/assets/index-abcdefgh.js`);
      expect(bundle.status).toBe(200);
      expect(bundle.headers.get("content-type")).toContain("text/javascript");
      expect((await fetch(`${server.url}/assets/index-gone0000.js`)).status).toBe(404);
      const page = await fetch(`${server.url}/anything`);
      expect(page.status).toBe(200);
      expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    } finally {
      await server.close();
    }
  });

  it("rejects an oversized toggle patch with 413", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "server-toggle-size-"));
    process.env.TOKEN_ANALYSER_HOME = dir;
    homes.push(dir);
    const store = new SessionStore({ cacheDir: path.join(dir, "cache") });
    seedStore(store, dir);
    const server = await startServer({ port: 0, store });
    try {
      const response = await fetch(`${server.url}/sessions/s1/waste-toggles`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pad: "x".repeat(20_000) }),
      });
      expect(response.status).toBe(413);
    } finally {
      await server.close();
    }
  });
});
