import { expect, test, type Page } from "@playwright/test";

async function openList(page: Page) {
  await page.goto("/#sessions");
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await expect(page.locator(".session-main").first()).toBeVisible();
}

test("the session menu owns its keys, stays on screen and returns focus", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 520 });
  await openList(page);
  const selected = page.locator('.session-main[aria-pressed="true"]');
  await expect(selected).toHaveCount(1);
  const before = await selected.innerText();
  const trigger = page.locator(".session-list li.selected .session-card-menu-btn");
  await trigger.click();
  const menu = page.getByRole("menu", { name: "会话操作" });
  await expect(menu).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");

  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "拷贝会话 ID" })).toBeFocused();
  await page.keyboard.press("j");
  expect(await selected.innerText()).toBe(before);

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();

  // Opened at the bottom edge, the whole menu still fits the viewport.
  await page.locator(".session-card").first().dispatchEvent("contextmenu", { clientX: 1270, clientY: 515 });
  const box = (await menu.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(520);
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
});

test("page shortcuts stay quiet behind a modal dialog", async ({ page }) => {
  await openList(page);
  const theme = await page.locator("html").getAttribute("data-theme");
  await page.locator(".session-main").first().focus();
  await page.keyboard.press("?");
  const dialog = page.getByRole("dialog", { name: "键盘快捷键" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("2");
  await page.keyboard.press("t");
  await expect(page).toHaveURL(/#sessions$/);
  expect(await page.locator("html").getAttribute("data-theme")).toBe(theme);
  await page.keyboard.press("?");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("2");
  await expect(page).toHaveURL(/#overview$/);
});

test("removing a session cannot be dismissed half way and names what is kept", async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/sessions/*", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    await pending;
    await route.fulfill({ status: 500, json: { error: "internal_error" } });
  });
  await openList(page);
  const trigger = page.locator(".session-list li.selected .session-card-menu-btn");
  await trigger.click();
  await page.getByRole("menuitem", { name: "删除会话" }).click();
  const dialog = page.getByRole("dialog", { name: "确认移除会话" });
  await expect(dialog).toContainText("不会删除 Agent 的原始日志");
  await dialog.getByRole("button", { name: "确认移除" }).click();
  await expect(dialog.getByRole("button", { name: "移除中…" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  release();
  await expect(dialog.getByRole("button", { name: "确认移除" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("copy buttons only claim success when the clipboard took the text", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: () => Promise.reject(new Error("denied")) },
    });
    document.execCommand = () => false;
  });
  await openList(page);
  await page.getByRole("button", { name: "复制摘要" }).click();
  await expect(page.getByText(/复制失败/)).toBeVisible();
  await expect(page.getByText("已复制摘要")).toHaveCount(0);
});

test("a rolling power window refreshes without blanking the page", async ({ page }) => {
  await page.clock.install();
  let requests = 0;
  let release: (() => void) | undefined;
  await page.route("**/power?**", async (route) => {
    const url = new URL(route.request().url());
    const start = Number(url.searchParams.get("start") ?? url.searchParams.get("startMs"));
    const end = Number(url.searchParams.get("end") ?? url.searchParams.get("endMs"));
    requests += 1;
    if (requests > 4) await new Promise<void>((resolve) => { release = resolve; });
    const samples = Array.from({ length: 20 }, (_, i) => ({
      t: start + ((end - start) * i) / 19, cpu: 10, gpu: 20, machine: 60,
    }));
    await route.fulfill({ json: { connected: true, url: "http://127.0.0.1:9090", samples } });
  });
  await page.goto("/#power");
  const pill = page.locator(".hardware-live-pill");
  await expect(pill).toContainText("Prometheus 已接入");
  await expect.poll(() => requests).toBeGreaterThanOrEqual(2);
  requests = 10;
  await page.clock.runFor(31_000);
  await expect.poll(() => requests).toBeGreaterThan(10);
  await expect(pill).toContainText("Prometheus 已接入");
  await expect(page.locator(".power-svg")).toBeVisible();
  release?.();
});

test("narrow power ranges wrap above the chart, not over it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#power");
  const ranges = page.getByRole("group", { name: "时间范围" });
  const last = (await ranges.getByRole("button", { name: "自定义" }).boundingBox())!;
  const chart = (await page.locator(".power-svg").boundingBox())!;
  expect(last.y + last.height).toBeLessThanOrEqual(chart.y);
  // The title stays on one line beside its meta text.
  expect((await page.locator(".page-title").boundingBox())!.height).toBeLessThan(32);
});
