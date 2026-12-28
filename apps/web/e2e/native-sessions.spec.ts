import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const fixtureDir = fileURLToPath(new URL("../../../fixtures/native/", import.meta.url));

const sourceRail = (page: Page) => page.getByRole("group", { name: "代理来源筛选", exact: true });
const sourceChip = (page: Page, id: string) => page.locator(`.source-chip[data-source="${id}"]`);
async function seedNative(page: Page) {
  for (const source of ["claude", "cursor", "pi", "dsh"]) {
    const response = await page.request.post("/import", {
      headers: { "Content-Type": "application/x-ndjson", "X-Filename": `${source}.jsonl` },
      data: readFileSync(path.join(fixtureDir, `${source}.jsonl`), "utf8"),
    });
    expect(response.ok()).toBe(true);
  }
}

test("source selection is visible for all providers", async ({ page }) => {
  await page.goto("/#sessions");
  const rail = sourceRail(page);
  await expect(rail).toBeVisible();
  for (const label of ["所有来源", "Codex", "Claude Code", "Cursor", "pi", "DeepSeek Harness", "OpenCode"]) {
    await expect(rail.locator(".source-chip", { hasText: label })).toHaveCount(1);
  }
});

test("Claude, pi and Cursor imports show source, response, pricing basis and missing usage", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "会话明细" }).click();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  for (const [source, label] of [["claude", "Claude Code"], ["pi", "pi"], ["cursor", "Cursor"]]) {
    await page.getByLabel("选择会话 JSONL 文件").setInputFiles({
      name: `${source}.jsonl`, mimeType: "application/x-ndjson",
      buffer: Buffer.from(readFileSync(path.join(fixtureDir, `${source}.jsonl`), "utf8")),
    });
    await expect(page.locator("#import-feedback")).toContainText(`已导入 ${source}.jsonl`);
    await expect(page.locator(".sess-title .badge", { hasText: label })).toBeVisible();
    if (source === "cursor") {
      await expect(page.locator(".session-view .banner")).toContainText("token 用量未记录");
      await expect(page.locator(".headline-main .headline-value").first()).toHaveText("—");
      await expect(page.getByTestId("input-headline")).toContainText("—");
      await expect(page.getByTestId("output-headline")).toContainText("—");
      await expect(page.getByTestId("usage-breakdown")).toContainText("无用量记录");
    } else {
      await expect(page.locator(".headline-main .headline-value").first()).toHaveText("360");
    }
    await page.getByRole("tab", { name: /轮次详情/ }).click();
    await page.locator(".turn-expand").first().click();
    await page.locator(".turn-detail").getByRole("tab", { name: "回复" }).click();
    await expect(page.locator(".turn-detail")).toContainText("README reviewed.");
    if (source === "claude") await expect(page.getByLabel("Token 单价")).toContainText("USD");
    if (source === "pi") await expect(page.locator(".turn-detail")).toContainText("日志费用");
    if (source === "cursor") await expect(page.locator(".turn-detail")).toContainText("用量未记录");
  }
  await sourceChip(page, "all").click();
  await page.locator("#session-search").fill("Claude Code");
  await expect(page.locator(".session-main")).toHaveCount(1);
  await sourceChip(page, "cursor").click();
  await page.reload();
  await expect(page.locator(".sess-title .badge", { hasText: "Cursor" })).toBeVisible();
});

test("session summary shows reasoning tokens without adding them to output", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "会话明细" }).click();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  const events = readFileSync(path.join(fixtureDir, "pi.jsonl"), "utf8")
    .trim().split("\n").map((line) => JSON.parse(line));
  events[0].id = "native-pi-reasoning";
  events[3].message.usage.reasoning = 4;
  await page.getByLabel("选择会话 JSONL 文件").setInputFiles({
    name: "pi-reasoning.jsonl", mimeType: "application/x-ndjson",
    buffer: Buffer.from(events.map((event) => JSON.stringify(event)).join("\n")),
  });
  await expect(page.locator("#import-feedback")).toContainText("已导入 pi-reasoning.jsonl");
  await expect(page.getByTestId("reasoning-headline")).toContainText("4");
  await expect(page.getByTestId("reasoning-headline")).toHaveAttribute(
    "title", /^思考 4 tokens · 已包含在输出中/,
  );
  await expect(page.getByTestId("output-headline")).toContainText("10");
  await expect(page.locator(".headline-main .headline-value").first()).toHaveText("360");
});

test("session summary distinguishes missing, partial, and zero reasoning", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "会话明细" }).click();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  const dsh = readFileSync(path.join(fixtureDir, "dsh.jsonl"), "utf8")
    .trim().split("\n").map((line) => JSON.parse(line));
  dsh[0].id = "native-dsh-unknown-reasoning";
  await page.getByLabel("选择会话 JSONL 文件").setInputFiles({
    name: "dsh-unknown-reasoning.jsonl", mimeType: "application/x-ndjson",
    buffer: Buffer.from(dsh.map((event) => JSON.stringify(event)).join("\n")),
  });
  await expect(page.locator("#import-feedback")).toContainText("已导入 dsh-unknown-reasoning.jsonl");
  await expect(page.getByTestId("reasoning-headline")).toHaveText(/思考\s+—/);
  await expect(page.getByTestId("output-headline")).toContainText("20");

  const pi = readFileSync(path.join(fixtureDir, "pi.jsonl"), "utf8")
    .trim().split("\n").map((line) => JSON.parse(line));
  pi[0].id = "native-pi-zero-reasoning";
  pi[3].message.usage.reasoning = 0;
  await page.getByLabel("选择会话 JSONL 文件").setInputFiles({
    name: "pi-zero-reasoning.jsonl", mimeType: "application/x-ndjson",
    buffer: Buffer.from(pi.map((event) => JSON.stringify(event)).join("\n")),
  });
  await expect(page.locator("#import-feedback")).toContainText("已导入 pi-zero-reasoning.jsonl");
  await expect(page.getByTestId("reasoning-headline")).toHaveText(/思考\s+0/);
  await expect(page.getByTestId("reasoning-headline")).not.toContainText("—");

  const mixed = readFileSync(path.join(fixtureDir, "pi.jsonl"), "utf8")
    .trim().split("\n").map((line) => JSON.parse(line));
  mixed[0].id = "native-pi-mixed-reasoning";
  mixed[3].message.usage.reasoning = 4;
  const missing = JSON.parse(JSON.stringify(mixed[3]));
  missing.id = "a2-missing-reasoning";
  missing.message.id = "a2-missing-reasoning";
  missing.timestamp = "2026-10-08T00:00:04.000Z";
  missing.message.usage = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3 };
  mixed.push(missing);
  await page.getByLabel("选择会话 JSONL 文件").setInputFiles({
    name: "pi-mixed-reasoning.jsonl", mimeType: "application/x-ndjson",
    buffer: Buffer.from(mixed.map((event) => JSON.stringify(event)).join("\n")),
  });
  await expect(page.locator("#import-feedback")).toContainText("已导入 pi-mixed-reasoning.jsonl");
  await expect(page.getByTestId("reasoning-headline")).toHaveText(/思考\s+≥\s+4/);
  await expect(page.getByTestId("reasoning-headline")).toHaveAttribute(
    "title", /部分轮次未记录/,
  );
});

test("a relay model ID prices as its canonical Qwen model", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "会话明细" }).click();
  await page.getByRole("button", { name: "全部", exact: true }).click();
  const body = readFileSync(path.join(fixtureDir, "qwen-relay.jsonl"), "utf8");
  await page.getByLabel("选择会话 JSONL 文件").setInputFiles({
    name: "qwen-relay.jsonl",
    mimeType: "application/x-ndjson",
    buffer: Buffer.from(body),
  });
  await expect(page.locator("#import-feedback")).toContainText("已导入 qwen-relay.jsonl");
  await expect(page.locator(".session-main").first()).toContainText("swift-1.5-iq3_xxs");
  await page.getByRole("tab", { name: /轮次详情/ }).click();
  await page.locator(".turn-expand").first().click();
  await expect(page.locator(".turn-detail").first()).toContainText("swift-1.5-iq3_xxs");
  await expect(page.getByLabel("Token 单价").first()).toContainText("USD");
  await expect(page.getByLabel("Token 单价").first()).toContainText("0.4034");
  const headline = await page.locator(".headline-main .headline-value").first().innerText();
  expect(headline.trim()).not.toBe("—");
});

test("pi times model requests and Cursor shows the context meter it records", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "会话明细" }).click();
  await page.getByRole("button", { name: "全部", exact: true }).click();

  await page.getByLabel("选择会话 JSONL 文件").setInputFiles({
    name: "pi.jsonl", mimeType: "application/x-ndjson",
    buffer: Buffer.from(readFileSync(path.join(fixtureDir, "pi.jsonl"), "utf8")),
  });
  await expect(page.locator("#import-feedback")).toContainText("已导入 pi.jsonl");
  await page.getByRole("tab", { name: "性能" }).click();
  await expect(page.getByTestId("token-speed-value")).toHaveText("5.00 tok/s");
  await expect(page.getByTestId("ttft-value")).toHaveText("— s");
  await expect(page.getByTestId("request-duration-value")).toHaveText("2.00 s");
  await expect(page.getByTestId("task-duration-value")).toHaveText("2.00 s");
  await expect(page.getByTestId("performance-basis")).toContainText("统计口径：单次模型请求");
  await expect(page.locator(".performance-card").first()).toContainText("request-timing");

  // The request-timing extension measures the first token inside the provider
  // request, so it enters the same request-basis figures and turns tok/s into
  // a decode rate: output ÷ (duration − TTFT).
  await page.getByLabel("选择会话 JSONL 文件").setInputFiles({
    name: "pi-request-timing.jsonl", mimeType: "application/x-ndjson",
    buffer: Buffer.from(readFileSync(path.join(fixtureDir, "pi-request-timing.jsonl"), "utf8")),
  });
  await expect(page.locator("#import-feedback")).toContainText("已导入 pi-request-timing.jsonl");
  await expect(page.getByTestId("ttft-value")).toHaveText("1.83 s");
  await expect(page.getByTestId("token-speed-value")).toHaveText("22.24 tok/s");
  await expect(page.getByTestId("request-duration-value")).toHaveText("13.46 s");
  await expect(page.getByTestId("task-duration-value")).not.toHaveText("— s");
  await expect(page.getByTestId("performance-basis")).toContainText("解码速率");
  await page.getByRole("tab", { name: /轮次详情/ }).click();
  const piRows = page.locator(".turn-table tbody tr");
  // The request recorded while the extension was off is the latest turn and keeps the full window.
  await expect(piRows.first().locator("td.turn-performance")).toHaveText(["—", "5.00"]);
  await expect(piRows.first().locator("td.turn-performance").first())
    .toHaveAttribute("title", /request-timing/);
  // The earliest joined request shows the extension's measurement and its decode basis.
  await expect(piRows.last().locator("td.turn-performance")).toHaveText(["4.72", "101.29"]);

  await page.getByLabel("选择会话 JSONL 文件").setInputFiles({
    name: "cursor.jsonl", mimeType: "application/x-ndjson",
    buffer: Buffer.from(readFileSync(path.join(fixtureDir, "cursor.jsonl"), "utf8")),
  });
  await expect(page.locator("#import-feedback")).toContainText("已导入 cursor.jsonl");
  await page.locator("summary").filter({ hasText: "上下文与会话信息" }).click();
  await expect(page.getByTestId("context-meter-value")).toContainText("24,556 / 200,000");
  await page.getByRole("tab", { name: "性能" }).click();
  await expect(page.getByTestId("token-speed-value")).toHaveText("— tok/s");
  await expect(page.getByTestId("request-duration-value")).toHaveText("— s");
  const overview = await (await page.request.get("/overview?range=all")).json();
  expect(overview.performance.basis).not.toBe("task");
});

test("every source filters the list and overview, and survives reload and browser back", async ({ page }) => {
  await seedNative(page);
  await page.goto("/#sessions");
  await page.getByRole("button", { name: "全部", exact: true }).click();
  for (const [id, label] of [["codex", "Codex"], ["claude", "Claude Code"], ["cursor", "Cursor"], ["pi", "pi"], ["dsh", "DeepSeek Harness"]]) {
    await sourceChip(page, id).click();
    await expect(page.locator(".session-main").first()).toBeVisible();
    const badges = page.locator(".session-main .session-card-top .source-pill").filter({ hasText: new RegExp(`^${label}$`) });
    await expect.poll(async () => await badges.count() === await page.locator(".session-main").count()).toBe(true);
    await expect(page.locator(".sess-title .badge", { hasText: new RegExp(`^${label}$`) })).toBeVisible();
    await page.getByRole("link", { name: "成本总览", exact: true }).click();
    const overview = await (await page.request.get(`/overview?source=${id}`)).json();
    await expect(page.getByRole("button", { name: /已分析会话/ })).toContainText(String(overview.sessionCount));
    await page.getByRole("link", { name: "会话明细", exact: true }).click();
  }
  await page.getByRole("searchbox", { name: "筛选会话" }).fill("unmatched query");
  await sourceChip(page, "claude").click();
  await expect(page.getByRole("searchbox", { name: "筛选会话" })).toHaveValue("");
  await page.reload();
  await expect(sourceChip(page, "claude")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".sess-title .badge", { hasText: "Claude Code" })).toBeVisible();
  await sourceChip(page, "cursor").click();
  await expect(page.locator(".sess-title .badge", { hasText: "Cursor" })).toBeVisible();
  await page.goBack();
  await expect(sourceChip(page, "claude")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".sess-title .badge", { hasText: "Claude Code" })).toBeVisible();
});

test("historical sessions stay discoverable and missing sources explain how to import", async ({ page }) => {
  await seedNative(page);
  const { sessions } = await (await page.request.get("/sessions")).json();
  const historical = sessions.filter((s: { source: string }) => s.source !== "claude")
    .map((s: object) => ({ ...s, startedAt: "2020-01-01T00:00:00Z", lastEventAt: "2020-01-01T00:00:00Z" }));
  await page.route("**/sessions", (route) => route.fulfill({ json: { sessions: historical } }));
  await page.goto("/#sessions");
  await sourceChip(page, "pi").click();
  await expect(page.locator(".source-range-notice")).toContainText("pi 已发现");
  await expect(page.locator(".session-main")).toHaveCount(0);
  await page.getByRole("button", { name: "查看全部时间", exact: true }).click();
  await expect(page.locator(".session-main").first()).toBeVisible();
  await sourceChip(page, "claude").click();
  await expect(page.locator(".session-list")).toContainText("未发现 Claude Code 会话记录");
  await expect(page.getByRole("button", { name: "导入会话文件", exact: true })).toBeEnabled();
});

test("changing sources rejects late overview data for the previous source", async ({ page }) => {
  const overview = await (await page.request.get("/overview")).json();
  let release!: () => void;
  let requested!: () => void;
  let fulfilled = false;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const request = new Promise<void>((resolve) => { requested = resolve; });
  await page.route("**/overview?**", async (route) => {
    if (!new URL(route.request().url()).searchParams.has("source")) {
      requested(); await gate;
      await route.fulfill({ json: { ...overview, sessionCount: 999 } });
      fulfilled = true;
    } else await route.fulfill({ json: { ...overview, sessionCount: 1 } });
  });
  await page.goto("/");
  await request;
  await sourceChip(page, "pi").click();
  await expect(page.getByRole("button", { name: /已分析会话/ })).toContainText("1");
  release();
  await expect.poll(() => fulfilled).toBe(true);
  await expect(page.getByRole("button", { name: /已分析会话/ })).not.toContainText("999");
});

test("source controls expand and remain accessible on mobile", async ({ page }, testInfo) => {
  await seedNative(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/#sessions");
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await expect(sourceRail(page)).toBeInViewport();
  for (const label of ["所有来源", "Codex", "Claude Code", "Cursor", "pi", "DeepSeek Harness", "OpenCode"]) {
    await expect(sourceRail(page).locator(".source-chip", { hasText: label })).toHaveCount(1);
  }
  await sourceChip(page, "cursor").click();
  await page.locator(".session-main").first().click();
  await expect(page.locator(".session-view")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(result.violations).toEqual([]);
  await page.getByRole("region", { name: "会话来源筛选" }).screenshot({ path: testInfo.outputPath("source-selector-mobile.png") });
});
