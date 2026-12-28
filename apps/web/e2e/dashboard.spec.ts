import { test, expect, type Page } from "@playwright/test";

/** The row's own button; its ⋯ menu button carries the session name too. */
function sessionRow(page: Page, name: string | RegExp) {
  return page.locator(".session-main").filter({ hasText: name });
}

async function openSessionDetail(page: Page) {
  await page.getByRole("link", { name: "会话明细" }).click();
  const mobile = (page.viewportSize()?.width ?? 1280) <= 1023;
  await page.getByRole("button", { name: "全部", exact: true }).click();
  if (mobile) await page.locator(".session-main").first().click();
}

test("overview keeps secondary analysis collapsed and accessible by keyboard", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByTestId("overview-page")).toBeVisible({
    timeout: 10_000,
  });
  const viewNavigation = page.getByRole("navigation", { name: "视图" }).first();
  await expect(viewNavigation).toHaveClass(/sidebar-nav/);
  await expect(viewNavigation).toBeVisible();
  await expect(viewNavigation.getByRole("link")).toHaveCount(4);
  await expect(page.getByRole("group", { name: "时间范围" })).toBeVisible();
  await expect(
    page.getByTestId("ledger-hero").locator(".ledger-hero-label", { hasText: "总用量" }),
  ).toBeVisible();
  await expect(
    page.locator(".ledger-label", { hasText: "预估费用" }),
  ).toBeVisible();
  await expect(page.locator(".disclaimer")).toContainText(/不代表 OpenAI 账单/);
  const pricing = await (await page.request.get("/overview")).json();
  await expect(page.locator(".disclaimer")).toContainText(pricing.rateCardAsOf);
  await expect(page.locator(".disclaimer")).toContainText(pricing.apiPricesAsOf);
  await expect(page.getByTestId("trend-chart")).toBeVisible();
  await expect(page.getByTestId("composition-panel")).toBeVisible();
  await expect(page.getByTestId("behavior-rank")).toBeVisible();
  await expect(page.getByTestId("ledger-hero")).toBeVisible();
  await expect(page.getByRole("group", { name: "趋势叠加方式" }).getByRole("button")).toHaveCount(3);
  await expect(page.getByTestId("model-table")).toBeHidden();
  await expect(page.getByLabel("数据质量", { exact: true })).toBeHidden();
  await page.getByRole("button", { name: "Credits", exact: true }).click();
  await expect(page.getByTestId("trend-chart")).toBeVisible();
  await page.locator("summary").filter({ hasText: "模型用量" }).click();
  await expect(page.getByTestId("model-table")).toBeVisible();
  await page
    .locator("summary")
    .filter({ hasText: "数据质量与统计口径" })
    .click();
  await expect(page.getByLabel("数据质量", { exact: true })).toBeVisible();
});

test("unit switcher keeps tokens paired with credits instead of duplicating tokens", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByTestId("overview-page")).toBeVisible({
    timeout: 10_000,
  });
  const unitSwitch = page.getByRole("group", { name: "显示单位" });
  await expect(
    unitSwitch.getByRole("button", { name: "Tokens", exact: true }),
  ).toHaveClass(/active/);
  const total = page.getByTestId("ledger-hero");
  const value = total.locator(".ledger-hero-value");
  const moneyRow = page
    .locator(".ledger-item")
    .filter({ has: page.locator(".ledger-label", { hasText: "预估费用" }) });
  await expect(value).toContainText("tokens");
  await expect(moneyRow.locator(".ledger-value")).toContainText("credits");
  const tokenText = await value.innerText();
  const moneyText = await moneyRow.locator(".ledger-value").innerText();
  expect(tokenText).not.toEqual(moneyText);

  await unitSwitch.getByRole("button", { name: "Credits" }).click();
  await expect(
    total.locator(".ledger-hero-label", { hasText: "预估费用" }),
  ).toBeVisible();
  await expect(value).toContainText("credits");
  await expect(
    page.locator(".ledger-label", { hasText: "预估费用" }),
  ).toHaveCount(0);

  await unitSwitch.getByRole("button", { name: "USD" }).click();
  await expect(value).toContainText("USD");
  await unitSwitch.getByRole("button", { name: "Tokens" }).click();
});

test("tree percents sum to ~100 and waste moves when poll is unchecked", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByTestId("overview-page")).toBeVisible({
    timeout: 10_000,
  });
  await openSessionDetail(page);
  await expect(
    page.getByText("wait-poll").or(page.getByText("/repo")).first(),
  ).toBeVisible({ timeout: 10_000 });
  await sessionRow(page, /s-poll/).click();
  await expect(page.locator(".session-view .disclaimer")).toHaveCount(0);
  await page.getByRole("tab", { name: "成本树" }).click();
  const percents = page.locator("[data-percent]");
  await expect(percents.first()).toBeVisible();
  const values = await percents.allTextContents();
  const sum = values.map((v) => parseFloat(v)).reduce((a, b) => a + b, 0);
  expect(sum).toBeGreaterThan(99);
  expect(sum).toBeLessThan(101);
  const total = page.locator(".tree-row").first().locator(".tree-cost");
  const originalTotal = await total.getAttribute("title");
  await expect(page.locator(".tree-row.muted")).toHaveCount(0);
  await page.getByRole("button", { name: "显示零用量分类" }).click();
  await expect(page.locator(".tree-row.muted").first()).toBeVisible();
  await page.getByRole("button", { name: "隐藏零用量分类" }).click();
  await expect(page.locator(".tree-row.muted")).toHaveCount(0);
  await expect(total).toHaveAttribute("title", originalTotal!);
  await page
    .locator("summary")
    .filter({ hasText: "优化建议与浪费规则" })
    .click();
  const waste = page.getByTestId("waste-headline");
  const poll = page.getByLabel("轮询等待");
  if (!(await poll.isChecked())) {
    await poll.check();
  }
  await expect(waste).not.toHaveText("0");
  const before = await waste.textContent();
  await poll.uncheck();
  await expect(waste).not.toHaveText(before ?? "");
});

test("shows mix bars for headline, tree, sessions, and turns", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByTestId("overview-page")).toBeVisible({
    timeout: 10_000,
  });
  await openSessionDetail(page);
  await expect(page.getByRole("group", { name: "时间范围" })).toBeVisible();
  await expect(page.getByRole("button", { name: "7天" })).toBeVisible();
  await expect(page.locator(".session-list li button").first()).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.locator(".session-view .disclaimer")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: /轮次详情/ })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "性能" }).click();
  await expect(page.locator(".session-perf-panel .hist-card.is-ttft")).toBeVisible();
  await expect(page.locator(".session-perf-panel .hist-card.is-speed")).toBeVisible();
  await expect(page.getByTestId("headline-mix")).toBeVisible();
  await expect(page.getByTestId("context-card")).toBeHidden();
  await expect(page.locator(".session-list .waste-bar").first()).toBeVisible();
  await page.getByRole("tab", { name: "成本树" }).click();
  await expect(page.locator(".tree-row .tree-bar").first()).toBeVisible();
  await page.locator(".tree-row").first().click();
  await page.getByRole("tab", { name: /轮次详情/ }).click();
  await expect(page.locator(".turn-mix").first()).toBeVisible();
  await expect(page.locator(".turn-table th")).toHaveCount(11);
  await expect(page.getByRole("columnheader", { name: "TTFT (s)" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "tok/s", exact: true })).toBeVisible();
  const turnRow = page.locator(".turn-table tbody tr").first();
  await expect(page.getByRole("columnheader", { name: "Token 输入", exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Token 输出", exact: true })).toBeVisible();
  const tokenCounts = await turnRow.locator("td.turn-token").allTextContents();
  const exactTotal = tokenCounts.reduce((sum, value) => sum + Number(value.replaceAll(",", "")), 0).toLocaleString("en-US");
  await turnRow.getByRole("button").press("Enter");
  const breakdown = page.getByLabel("Token 与费用明细");
  await expect(breakdown).toBeVisible();
  await expect(breakdown.locator("span").filter({ hasText: "总量" }).locator("b")).toHaveText(exactTotal!);
  await expect(page.getByRole("tabpanel", { name: "Prompt" })).toContainText("用户提示");
  await page.getByRole("button", { name: "Credits", exact: true }).click();
  await expect(page.getByRole("columnheader", { name: "credits", exact: true })).toHaveCount(0);
  await expect(breakdown).toBeVisible();
  await expect(turnRow.locator("td.turn-token")).toHaveText(tokenCounts);
});

test("clicking skills lists the injected catalog", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("overview-page")).toBeVisible({
    timeout: 10_000,
  });
  await openSessionDetail(page);
  const skillBtn = page
    .locator(".session-context-meta button")
    .filter({ hasText: "技能" })
    .first();
  await expect(skillBtn).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("context-card")).toBeHidden();
  await skillBtn.click();
  await expect(page.getByTestId("context-card")).toBeVisible();
  await expect(
    page.locator(".context-items li, .context-empty").first(),
  ).toBeVisible();
  await page.locator("summary").filter({ hasText: "上下文与会话信息" }).click();
  await expect(page.getByTestId("context-card")).toBeHidden();
  await skillBtn.click();
  await expect(
    page.locator(".context-items li, .context-empty").first(),
  ).toBeVisible();
  await page.getByRole("link", { name: "成本总览", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "成本总览", exact: true }),
  ).toBeInViewport();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
});

test("renders rate limit gauges instead of raw JSON", async ({ page }) => {
  const listResponse = await page.request.get("/sessions");
  const { sessions } = (await listResponse.json()) as {
    sessions: { id: string }[];
  };
  let targetId: string | null = null;
  for (const session of sessions) {
    const snapResponse = await page.request.get(`/sessions/${session.id}`);
    if (!snapResponse.ok()) continue;
    const snap = (await snapResponse.json()) as { rate_limits: unknown };
    if (snap.rate_limits != null) {
      targetId = session.id;
      break;
    }
  }
  if (!targetId) {
    targetId = "s-poll";
    const snapshot = await (await page.request.get(`/sessions/${targetId}`)).json();
    await page.route(`**/sessions/${targetId}`, (route) => route.fulfill({ json: {
      ...snapshot, rate_limits: { primary: { used_percent: 27, window_minutes: 300 }, secondary: { used_percent: 4, window_minutes: 10080 } },
    } }));
  }
  await page.goto("/");
  await openSessionDetail(page);
  await sessionRow(page, new RegExp(targetId!)).click();
  await expect(page.locator(".session-view")).toBeVisible();
  await page.locator("summary").filter({ hasText: "上下文与会话信息" }).click();
  await expect(
    page.locator("[data-testid^='rate-gauge-']").first(),
  ).toBeVisible();
  await expect(page.locator(".rate-limits pre")).toHaveCount(0);
});

test("ignores a stale session response after selection changes", async ({
  page,
}) => {
  const sessionsResponse = await page.request.get("/sessions");
  const { sessions } = (await sessionsResponse.json()) as {
    sessions: { id: string; cost: { raw: number } }[];
  };
  const first = sessions.find((session) => session.id === "s-poll");
  const second = sessions.find((session) => session.id === "s-reread-same");
  test.skip(
    !first || !second || first.cost.raw === second.cost.raw,
    "fixture sessions unavailable",
  );
  const [firstSnapshotResponse, secondSnapshotResponse] = await Promise.all([
    page.request.get(`/sessions/${first!.id}`),
    page.request.get(`/sessions/${second!.id}`),
  ]);
  const firstSnapshot = await firstSnapshotResponse.json();
  const secondSnapshot = await secondSnapshotResponse.json();

  let releaseFirst!: () => void;
  let firstRequested!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const firstRequest = new Promise<void>((resolve) => {
    firstRequested = resolve;
  });

  await page.route("**/sessions", (route) =>
    route.fulfill({ json: { sessions: [first, second] } }),
  );
  await page.route("**/sessions/s-poll", async (route) => {
    firstRequested();
    await firstGate;
    await route.fulfill({ json: firstSnapshot });
  });
  await page.route("**/sessions/s-reread-same", (route) =>
    route.fulfill({ json: secondSnapshot }),
  );

  await page.goto("/");
  await openSessionDetail(page);
  await firstRequest;
  await sessionRow(page, /s-reread-same/).click();
  const total = page
    .locator(".headline-row")
    .first()
    .locator(".headline-value");
  await expect(total).toHaveAttribute(
    "title",
    `${second!.cost.raw.toLocaleString("en-US")} tokens`,
  );
  releaseFirst();
  await expect(total).toHaveAttribute(
    "title",
    `${second!.cost.raw.toLocaleString("en-US")} tokens`,
  );
});

test("starts a fresh session request after leaving and re-entering details", async ({
  page,
}) => {
  const response = await page.request.get("/sessions/s-poll");
  test.skip(!response.ok(), "fixture session unavailable");
  const snapshot = await response.json();
  let calls = 0;
  let releaseFirst!: () => void;
  let firstRequested!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const firstRequest = new Promise<void>((resolve) => {
    firstRequested = resolve;
  });

  await page.route("**/sessions/s-poll", async (route) => {
    calls += 1;
    if (calls === 1) {
      firstRequested();
      await firstGate;
    }
    await route.fulfill({ json: snapshot });
  });

  await page.goto("/");
  await openSessionDetail(page);
  await sessionRow(page, /s-poll/).click();
  await firstRequest;

  await page.getByRole("link", { name: "成本总览" }).click();
  await expect(page.getByTestId("overview-page")).toBeVisible({
    timeout: 10_000,
  });
  await openSessionDetail(page);
  await expect.poll(() => calls).toBe(2);
  await expect(page.locator(".session-view")).toBeVisible();
  releaseFirst();
});

test("keeps the current session detail when a refresh fails temporarily", async ({
  page,
}) => {
  let failedRefresh = false;
  await page.goto("/");
  await openSessionDetail(page);
  await sessionRow(page, /s-poll/).click();
  await expect(page.locator(".session-reference")).toContainText("s-poll", {
    timeout: 10_000,
  });

  await page.route("**/sessions/s-poll", async (route) => {
    if (!failedRefresh) {
      failedRefresh = true;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "temporary backend failure" }),
      });
      return;
    }
    await route.continue();
  });

  // Re-entering the detail view triggers the same refresh path as a live
  // update or the periodic refresh, while keeping the selected session.
  await page.getByRole("link", { name: "成本总览" }).click();
  await expect(page.getByTestId("overview-page")).toBeVisible({
    timeout: 10_000,
  });
  await openSessionDetail(page);
  await expect.poll(() => failedRefresh).toBe(true);
  await expect(page.locator(".session-reference")).toContainText("s-poll");
  await expect(page.getByText("选择一个会话查看费用。")).toHaveCount(0);
  await expect(page.getByRole("alert")).toContainText("会话更新失败");

  await page.getByRole("link", { name: "成本总览" }).click();
  await expect(page.getByTestId("overview-page")).toBeVisible({
    timeout: 10_000,
  });
  await openSessionDetail(page);
  await expect(page.locator(".session-view")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("restores the session detail after a document reload", async ({
  page,
}) => {
  await page.goto("/");
  await openSessionDetail(page);
  await sessionRow(page, /s-poll/).click();
  await expect(page.locator(".session-reference")).toContainText("s-poll", {
    timeout: 10_000,
  });

  await page.reload();

  await expect(page.getByTestId("overview-page")).toHaveCount(0);
  await expect(page.locator(".session-view")).toBeVisible({
    timeout: 10_000,
  });
  await expect(
    page.locator(".session-list li.selected .session-id"),
  ).toHaveText("s-poll");
});

function overviewPayload(sessionCount: number) {
  const emptyCost = {
    raw: sessionCount > 0 ? 100 : 0,
    uncached_input: 0,
    cached_input: 0,
    output: 0,
    credits: 0,
    usd: 0,
  };
  return {
    sessionCount,
    turnCount: sessionCount > 0 ? 4 : 0,
    live: false,
    collecting: true,
    watchPath: "/tmp",
    rateCardAsOf: "2026-08-27",
    cost: emptyCost,
    waste: { ...emptyCost, raw: 0 },
    unpricedRaw: 0,
    days: [],
    slices: [
      "planning",
      "reading",
      "verification",
      "code",
      "reread",
      "tooling",
      "communication",
      "subagents",
      "waiting",
      "other",
    ].map((key) => ({ key, raw: 0, credits: 0, usd: 0 })),
    models: [],
  };
}

test("modern data surfaces render a donut, heat calendar, trend overlay and rank focus", async ({
  page,
}) => {
  const cost = {
    raw: 200,
    uncached_input: 80,
    cached_input: 40,
    output: 80,
    credits: 2,
    usd: 0.2,
  };
  const flagged = { ...cost, raw: 20, credits: 0.2, usd: 0.02 };
  const day = (date: string, raw: number) => ({
    date,
    cost: { ...cost, raw, credits: raw / 100, usd: raw / 1000 },
    flaggedCost: { ...flagged, raw: raw / 10 },
    unpricedRaw: 0,
  });
  await page.route("**/overview?**", (route) =>
    route.fulfill({
      json: {
        ...overviewPayload(1),
        cost,
        days: [day("2026-11-10", 20), day("2026-11-11", 60), day("2026-11-12", 120)],
        slices: [{ key: "code", raw: 200, credits: 2, usd: 0.2 }],
      },
    }),
  );
  await page.goto("/#overview");
  await expect(page.getByTestId("overview-page")).toBeVisible();
  await expect(page.getByTestId("ledger-hero")).toBeVisible();
  await expect(page.locator(".donut-seg")).toHaveCount(3);
  await page.getByRole("button", { name: "日历", exact: true }).click();
  await expect(page.locator(".heat-cell[data-date]")).toHaveCount(3);
  await page.getByRole("button", { name: "柱状图", exact: true }).click();
  await expect(page.getByRole("group", { name: "趋势叠加方式" }).getByRole("button")).toHaveCount(3);
  await expect(page.locator(".trend-overlay")).toHaveCount(0);
  await page.getByRole("button", { name: "累计", exact: true }).click();
  await expect(page.locator(".trend-overlay")).toBeVisible();
  await page.getByRole("button", { name: "7 日均", exact: true }).click();
  await expect(page.locator(".trend-overlay")).toBeVisible();
  await page.locator(".rank-row").first().hover();
  await expect(page.getByTestId("overview-page")).toHaveAttribute("data-focused-slice", "code");
  await expect(page.locator(".focus-hint")).toBeVisible();
});

test("ignores a stale overview after the range changes", async ({ page }) => {
  let release7d!: () => void;
  let sevenRequested!: () => void;
  let sevenFulfilled = false;
  const gate = new Promise<void>((resolve) => {
    release7d = resolve;
  });
  const sevenReq = new Promise<void>((resolve) => {
    sevenRequested = resolve;
  });

  await page.route(
    (url) => url.pathname === "/overview",
    async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("days") === "8") {
        sevenRequested();
        await gate;
        await route.fulfill({ json: overviewPayload(99) });
        sevenFulfilled = true;
        return;
      }
      await route.fulfill({ json: overviewPayload(0) });
    },
  );

  await page.goto("/");
  await sevenReq;
  await page.getByRole("button", { name: "5小时" }).click();
  const sessionKpi = page.getByRole("button", { name: /已分析会话/ });
  await expect(sessionKpi).toContainText("0", { timeout: 10_000 });
  await expect(page.getByText("该时间范围内没有会话")).toBeVisible();
  release7d();
  await expect.poll(() => sevenFulfilled).toBe(true);
  await expect(sessionKpi).toContainText("0");
  await expect(sessionKpi).not.toContainText("99");
  await expect(page.getByTestId("overview-page")).toBeVisible();
});

test("clears session detail when the visible range is empty", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByTestId("overview-page")).toBeVisible({
    timeout: 10_000,
  });
  await openSessionDetail(page);
  await expect(page.getByTestId("headline-mix")).toBeVisible({
    timeout: 10_000,
  });
  await page.getByRole("button", { name: "5小时" }).click();
  await expect(page.getByText("该时间范围内没有会话")).toBeVisible();
  await expect(page.getByText("选择一个会话查看费用。")).toBeVisible();
  await expect(page.locator(".session-view .disclaimer")).toHaveCount(0);
});

test("session list pages instead of rendering thousands of rows", async ({
  page,
}) => {
  const now = new Date().toISOString();
  const emptyCost = {
    raw: 1,
    uncached_input: 0,
    cached_input: 0,
    output: 0,
    credits: 0,
    usd: 0,
  };
  const sessions = Array.from({ length: 3000 }, (_, i) => ({
    id: `bulk-${i}`,
    parentId: null,
    nickname: `bulk-${i}`,
    cwd: "/repo",
    live: false,
    model: "gpt-5.6",
    effort: "medium",
    startedAt: now,
    lastEventAt: now,
    cost: emptyCost,
    waste: { ...emptyCost, raw: 0 },
    parse_error: false,
    ledger_warning: false,
    toolsChars: 0,
    toolsCount: 0,
    skillsChars: 0,
    skillsCount: 0,
  }));

  await page.route("**/sessions", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname !== "/sessions") {
      await route.fallback();
      return;
    }
    await route.fulfill({ json: { sessions } });
  });

  await page.goto("/");
  await openSessionDetail(page);
  await expect(page.locator(".session-list li:has(.session-main)")).toHaveCount(100, {
    timeout: 10_000,
  });
  await page.getByTestId("session-load-more").click();
  await expect(page.locator(".session-list li:has(.session-main)")).toHaveCount(200);
  await page
    .locator(".session-id")
    .filter({ hasText: /^bulk-150$/ })
    .click();
  await expect(
    page.locator(".session-list li.selected .session-id"),
  ).toHaveText("bulk-150");
  await page.getByLabel("筛选会话").fill("no-such-session");
  await expect(page.getByText("没有匹配的会话")).toBeVisible();
  await page.getByLabel("筛选会话").fill("");
  await expect(
    page.locator(".session-list li.selected .session-id"),
  ).toHaveText("bulk-150");
  await expect(page.locator(".session-list li:has(.session-main)")).toHaveCount(200);
});

test("suggestion copy is Chinese and clicking it selects a tree node", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByTestId("overview-page")).toBeVisible({
    timeout: 10_000,
  });
  await openSessionDetail(page);
  await sessionRow(page, /s-reread-same/).click();
  await expect(page.locator(".session-view .disclaimer")).toHaveCount(0);
  await page
    .locator("summary")
    .filter({ hasText: "优化建议与浪费规则" })
    .click();
  const suggestion = page.getByRole("button", { name: /相同文件被重复读取/ });
  await expect(suggestion).toBeVisible();
  await suggestion.click();
  await expect(page.locator(".turn-table tr.highlighted")).toBeVisible();
  await page.getByRole("tab", { name: "成本树" }).click();
  await expect(page.locator(".tree-row.selected")).toContainText("重复读取");
});

test("trend columns expose a keyboard tooltip", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("trend-chart")).toBeVisible({
    timeout: 10_000,
  });
  const col = page.locator(".trend-col").first();
  await expect(col).toHaveAttribute("aria-label", /./);
  await col.focus();
  await expect(col.locator(".chart-tooltip")).toBeVisible();
});

test("overview keeps data warnings visible while quality details are collapsed", async ({
  page,
}) => {
  const payload = overviewPayload(1);
  await page.route("**/overview?**", (route) =>
    route.fulfill({
      json: {
        ...payload,
        cost: { ...payload.cost, uncached_input: 100 },
        quality: {
          pricedRaw: 100,
          unpricedRaw: 0,
          ledgerWarningSessions: 2,
          parseErrors: 0,
        },
      },
    }),
  );
  await page.goto("/");
  await expect(page.locator(".data-notice")).toBeVisible();
  await expect(page.locator(".data-notice")).toContainText(
    "2 项账本或解析异常",
  );
  await expect(page.getByLabel("数据质量", { exact: true })).toBeHidden();
});

for (const width of [1920, 1701, 1600, 1440, 390]) {
  test(`summary and drilldowns stay within the page at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const expectContained = async () => {
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
    };
    await page.goto("/");
    await expect(page.getByTestId("overview-page")).toBeVisible();
    await expectContained();
    await expect(page.getByTestId("composition-panel")).toBeVisible();
    await expect(page.getByTestId("model-table")).toBeHidden();
    await expectContained();
    await openSessionDetail(page);
    await expect(page.getByTestId("headline-mix")).toBeVisible();
    await expectContained();
    await page.getByRole("tab", { name: /轮次详情/ }).click();
    if (width >= 1440) {
      expect(
        await page
          .locator(".turn-table-scroll")
          .evaluate((element) => element.scrollWidth <= element.clientWidth),
      ).toBe(true);
    }
    await page.locator(".turn-expand").first().press("Enter");
    await expect(page.getByLabel("Token 与费用明细")).toBeVisible();
    await expectContained();
  });
}
