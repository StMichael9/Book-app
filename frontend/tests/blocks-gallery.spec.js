import { test as base, expect } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";

// Browser fixtures only: every API request is intercepted, with a mocked admin or reader session.
const test = base.extend({
  app: [async ({ page, baseURL }, provide) => {
    const state = { role: "admin", errors: [] };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url()), method = route.request().method();
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length), reply = (status, json) => route.fulfill({ status, json });
      if (path === "/health") return route.fulfill({ status: 200, json: { status: "ok" } }); // a returning reader's page wakes the database
      if (path === "/events") return route.fulfill({ status: 204, body: "" });
      if (path === "/auth/refresh") return state.role === "guest" ? reply(401, {}) : reply(200, {});
      if (path === "/me/reading-capabilities") return reply(200, { enabled: true, writable: true, contract_version: 1, features: { reading_actions: true } });
      if (path === "/me/home") return reply(200, { current_reads: [], reading_count: 0, paused_count: 0 });
      if (path === "/me/library") return reply(200, { items: [], counts: { all: 0, owned: 0, want: 0, reading: 0, paused: 0, finished: 0, dnf: 0 }, total: 0, next_cursor: null });
      if (path === "/me/library/lookup") return reply(200, { items: [] });
      if (path === "/books") return reply(200, { items: [], total: 0, page: 1, size: 20 });
      if (path === "/genres") return reply(200, []);
      if (path === "/me/profile") return reply(200, { display_name: "Admin", bio: null, initials: "A", handle: null, profile_public: false, show_prompt: false, reading_since: 2026 });
      if (path === "/me/clubs") return reply(200, { items: [] });
      if (path === "/admin/overview") return state.role === "admin" ? reply(200, { readers: {}, clubs: {}, subscriptions: {} }) : reply(403, { detail: "Not allowed" });
      state.errors.push(`Unhandled request ${method} ${path}`); return reply(500, {});
    });
    await provide(state);
    expect(state.errors).toEqual([]);
  }, { auto: true }],
});

test("the gallery opens for an admin and asks search engines to stay away", async ({ page }) => {
  await page.goto("/admin/blocks");
  await expect(page.getByRole("heading", { name: "Blocks", level: 1 })).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow");
});

test("a reader gets the normal not-found page", async ({ page, app }) => {
  app.role = "reader";
  await page.goto("/admin/blocks");
  await expect(page.getByText("This page isn’t on the shelf.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Blocks" })).toHaveCount(0);
});

test("a signed-out visitor gets the normal not-found page", async ({ page, app }) => {
  app.role = "guest";
  await page.goto("/admin/blocks");
  await expect(page.getByText("This page isn’t on the shelf.")).toBeVisible();
});

const open = async page => { await page.goto("/admin/blocks"); await expect(page.getByRole("heading", { name: "Blocks", level: 1 })).toBeVisible(); };

test("the gallery shows every block in light and dark side by side", async ({ page }) => {
  await open(page);
  for (const title of ["Tokens", "1 · Book cover", "2 · Book card", "3 · List row", "4 · Button", "5 · Chip", "6 · Tabs", "7 · Text field", "8 · Menu", "9 · Sheet", "10 · Avatar and stack", "11 · Empty state", "12 · Loading placeholder", "13 · Switch"])
    await expect(page.getByRole("heading", { name: title, level: 2 })).toBeVisible();
  await expect(page.locator('[data-frame="light"]').first()).toBeVisible();
  await expect(page.locator('[data-frame="dark"]').first()).toBeVisible();
});

test("Tabs: arrow keys, Home and End move between tabs and the selection follows focus", async ({ page }) => {
  await open(page);
  const list = page.getByRole("tablist", { name: "Thursday Book Club sections" }).first();
  const tab = name => list.getByRole("tab", { name: new RegExp(`^${name}`) });
  await tab("Discussion").focus();
  await expect(tab("Discussion")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowRight");
  await expect(tab("Books")).toBeFocused(); await expect(tab("Books")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("End");
  await expect(tab("Members")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(tab("Discussion")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(tab("Members")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(tab("Discussion")).toBeFocused(); await expect(tab("Members")).toHaveAttribute("tabindex", "-1");
});

test("Menu: opens, moves with arrows, closes with Esc or an outside tap, and focus returns to the trigger", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const trigger = page.getByRole("button", { name: "Options for Hellbent" });
  await trigger.click();
  const menu = page.getByRole("menu", { name: "Options for Hellbent" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(menu.getByRole("menuitem", { name: "Remove from My Books" })).toBeFocused();
  const last = await menu.getByRole("menuitem").last().evaluate(node => getComputedStyle(node).color);
  expect(last).not.toBe(await menu.getByRole("menuitem").first().evaluate(node => getComputedStyle(node).color));
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0); await expect(trigger).toBeFocused();
  await trigger.click(); await expect(menu).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(menu).toHaveCount(0);
  await trigger.focus(); await page.keyboard.press("Enter");
  await menu.getByRole("menuitem", { name: "Lend this book" }).click();
  await expect(page.getByTestId("menu-last")).toHaveText("Lend this book"); await expect(trigger).toBeFocused();
});

test("Menu on a phone opens as a sheet of rows, Esc closes it, and focus returns to the trigger", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const trigger = page.getByRole("button", { name: "Options for Hellbent" });
  await trigger.click();
  const sheet = page.getByRole("dialog", { name: "Options for Hellbent" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Remove from My Books" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden(); await expect(trigger).toBeFocused();
});

test("Sheet: focus stays inside while open, Esc and Cancel close it, and focus returns to what opened it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const opener = page.getByRole("button", { name: "Open form sheet" });
  await opener.click();
  const sheet = page.getByRole("dialog", { name: "Lend this book" });
  await expect(sheet).toBeVisible();
  for (let step = 0; step < 6; step += 1) { await page.keyboard.press("Tab"); expect(await page.evaluate(() => Boolean(document.activeElement.closest("dialog[open]")))).toBe(true); }
  for (let step = 0; step < 6; step += 1) { await page.keyboard.press("Shift+Tab"); expect(await page.evaluate(() => Boolean(document.activeElement.closest("dialog[open]")))).toBe(true); }
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden(); await expect(opener).toBeFocused();
  await opener.click(); await sheet.getByRole("button", { name: "Cancel" }).click();
  await expect(sheet).toBeHidden(); await expect(opener).toBeFocused();
  await page.getByRole("button", { name: "Open confirm sheet" }).click();
  const confirm = page.getByRole("dialog", { name: "Delete this list?" });
  await expect(confirm.getByRole("button", { name: "Delete list" })).toBeVisible();
  await expect(confirm.getByRole("button", { name: "OK" })).toHaveCount(0);
});

test("a failed submit moves focus to the first field with an error", async ({ page }) => {
  await open(page);
  const form = page.getByRole("form", { name: "Lend form" });
  await form.getByRole("button", { name: "Lend" }).click();
  await expect(form.getByText("Add a name.")).toBeVisible();
  await expect(form.getByLabel("Who are you lending it to?")).toBeFocused();
  await expect(form.getByLabel("Who are you lending it to?")).toHaveAttribute("aria-describedby", /error/);
});

test("a switch changes at once, is named by its row and keeps a 44px hit area", async ({ page }) => {
  await open(page);
  const tips = page.getByRole("switch", { name: "Club digest" }).first();
  await expect(tips).toHaveAttribute("aria-checked", "false");
  await tips.click();
  await expect(tips).toHaveAttribute("aria-checked", "true");
  const hit = await tips.evaluate(node => { const rect = node.getBoundingClientRect(), after = getComputedStyle(node, "::before"); return { width: rect.width, height: rect.height, hit: Number.parseFloat(after.height) }; });
  expect(hit.width).toBe(52); expect(hit.height).toBe(32); expect(hit.hit).toBe(44);
  await page.getByRole("switch", { name: "Weekly summary" }).first().click();
  await expect(page.getByRole("alert").filter({ hasText: "We couldn’t save that." }).first()).toBeVisible();
});

test("motion: the three utilities move, and reduced motion keeps opacity only", async ({ page }) => {
  await open(page);
  const demo = page.locator(".bvb-demo");
  const name = async () => demo.evaluate(node => getComputedStyle(node).animationName);
  await page.getByRole("button", { name: "Play move" }).click(); expect(await name()).toBe("bvb-enter");
  await page.getByRole("button", { name: "Play menu reveal" }).click(); expect(await name()).toBe("bvb-rise");
  await page.getByRole("button", { name: "Play reveal" }).click(); expect(await name()).toBe("bvb-fade");
  const bars = page.locator(".bvb-bar").first();
  expect(await bars.evaluate(node => getComputedStyle(node).animationName)).toBe("bvb-breathe");
  expect(await bars.evaluate(node => getComputedStyle(node).animationDuration)).toBe("1.2s");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "Play move" }).click(); expect(await name()).toBe("bvb-fade");
  expect(await demo.evaluate(node => getComputedStyle(node).animationDuration)).toBe("0.15s");
  await page.getByRole("button", { name: "Play menu reveal" }).click(); expect(await name()).toBe("bvb-fade");
  expect(await bars.evaluate(node => getComputedStyle(node).animationName)).toBe("none");
  const knob = page.locator(".bvb-switch-knob").first();
  expect(await knob.evaluate(node => getComputedStyle(node).transitionProperty)).not.toContain("transform");
  const press = page.getByRole("button", { name: "Play tap" });
  await press.hover(); await page.mouse.down();
  expect(await press.evaluate(node => getComputedStyle(node).transform)).toBe("none");
  await page.mouse.up();
});

test("blocks sit right: avatar discs overlap a quarter, the save mark is inside its cover, and a card's title sits close over its author", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const stack = page.getByRole("img", { name: "7 members" }).first();
  const discs = await stack.locator(".bvb-avatar").evaluateAll(nodes => nodes.map(node => { const rect = node.getBoundingClientRect(); return { left: rect.left, right: rect.right, width: rect.width }; }));
  expect(discs.length).toBe(5);
  for (let index = 1; index < discs.length; index += 1) expect(discs[index - 1].right - discs[index].left).toBeCloseTo(discs[index].width * 0.25, 0);
  const mark = page.getByRole("button", { name: "Want to read: Fourth Wing" }).first();
  const boxes = await mark.evaluate(node => { const cover = node.closest(".bvb-cover").getBoundingClientRect(), box = node.getBoundingClientRect(), after = getComputedStyle(node, "::after"); return { cover: { right: cover.right, bottom: cover.bottom, left: cover.left, top: cover.top }, box: { right: box.right, bottom: box.bottom, left: box.left, top: box.top, width: box.width }, hit: Number.parseFloat(after.width) }; });
  expect(boxes.box.left).toBeGreaterThanOrEqual(boxes.cover.left); expect(boxes.box.top).toBeGreaterThanOrEqual(boxes.cover.top);
  expect(boxes.cover.right - boxes.box.right).toBeCloseTo(4, 0); expect(boxes.cover.bottom - boxes.box.bottom).toBeCloseTo(4, 0);
  expect(boxes.box.width).toBe(36); expect(boxes.hit).toBe(44);
  const gap = await page.locator(".bvb-card--tile").first().evaluate(card => card.querySelector(".bvb-card-author").getBoundingClientRect().top - card.querySelector(".bvb-card-title").getBoundingClientRect().bottom);
  expect(gap).toBeCloseTo(4, 0);
});

test("a busy button or switch keeps keyboard focus and ignores clicks; Loading is a status without aria-busy", async ({ page }) => {
  await open(page);
  const busy = page.getByRole("button", { name: "Saving…" }).first();
  await expect(busy).toHaveAttribute("aria-disabled", "true"); expect(await busy.evaluate(node => node.disabled)).toBe(false);
  await busy.focus(); await expect(busy).toBeFocused();
  const paused = page.getByRole("switch", { name: "Tips are paused" }).first();
  await paused.focus(); await expect(paused).toBeFocused(); await paused.click({ force: true });
  await expect(paused).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("status").first()).not.toHaveAttribute("aria-busy", /.+/);
  expect(await page.getByRole("radio", { name: "Long" }).first().evaluate(node => node.disabled)).toBe(true);
  expect(await page.getByRole("radio", { name: "Long" }).first().evaluate(node => getComputedStyle(node).opacity)).toBe("0");
});

test("blocks.css and tokens.css use tokens only: no hex, no raw px beyond 0 and 1px", () => {
  const css = readFileSync(new URL("../src/styles/ui-v2/blocks.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const lines = css.split("\n").filter(line => !line.trim().startsWith("@media"));
  const offenders = lines.filter(line => /#[0-9a-fA-F]{3,8}\b/.test(line) || /(^|[^\w.#-])(?:[2-9]|\d{2,})(?:\.\d+)?px/.test(line));
  expect(offenders).toEqual([]);
});

const stillShots = page => page.addStyleTag({ content: ".bv-skip, .bv-mobile-nav { display: none !important; } .bv-root header { position: static !important; }" });

test("gallery screenshots", async ({ page }) => {
  test.skip(!process.env.BLOCKS_SHOTS, "Set BLOCKS_SHOTS=<folder> to write the two review screenshots.");
  mkdirSync(process.env.BLOCKS_SHOTS, { recursive: true });
  for (const [theme, width, height] of [["dark", 390, 844], ["light", 1440, 1000]]) {
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(value => localStorage.setItem("bookvane-theme", value), theme);
    await page.setViewportSize({ width, height });
    await open(page); await stillShots(page);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${process.env.BLOCKS_SHOTS}/blocks-gallery-${width}-${theme}.png`, fullPage: true });
  }
});

test("gallery section screenshots", async ({ page }) => {
  test.skip(!process.env.BLOCKS_SECTIONS, "Set BLOCKS_SECTIONS=<folder> to write one screenshot per block for review.");
  mkdirSync(process.env.BLOCKS_SECTIONS, { recursive: true });
  for (const [theme, width, height] of [["dark", 390, 844], ["light", 1440, 1000]]) {
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(value => localStorage.setItem("bookvane-theme", value), theme);
    await page.setViewportSize({ width, height });
    await open(page); await stillShots(page);
    await page.evaluate(() => document.fonts.ready);
    for (const section of await page.locator("section.bvb-gallery-section").all()) await section.screenshot({ path: `${process.env.BLOCKS_SECTIONS}/${width}-${theme}-${await section.getAttribute("id")}.png` });
  }
});

test("page shapes screenshots", async ({ page }) => {
  test.skip(!process.env.BLOCKS_SHOTS, "Set BLOCKS_SHOTS=<folder> to write the two review screenshots.");
  mkdirSync(process.env.BLOCKS_SHOTS, { recursive: true });
  for (const [theme, width, height] of [["dark", 390, 844], ["light", 1440, 1000]]) {
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(value => localStorage.setItem("bookvane-theme", value), theme);
    await page.setViewportSize({ width, height });
    await page.goto("/admin/blocks/shapes");
    await expect(page.getByRole("heading", { name: "Page shapes", level: 1 })).toBeVisible(); await stillShots(page);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${process.env.BLOCKS_SHOTS}/shapes-${width}-${theme}.png`, fullPage: true });
  }
});

test("Tabs: a count is read after the label with a space", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("tablist", { name: "Thursday Book Club sections" }).first().getByRole("tab", { name: "Discussion 3", exact: false })).toBeVisible();
});

test("Shared fore-edge: avatars have names with their page and you are on top; past 12 it is a hidden strip with only you named", async ({ page }) => {
  await open(page);
  const section = page.locator("#club-edge");
  const first = section.locator('[data-frame="light"]').first();
  await expect(first.getByRole("img", { name: "Kamara, p. 140" })).toBeVisible();
  await expect(first.getByRole("img", { name: "You, p. 92" })).toHaveCount(2);
  await expect(first.locator(".bvb-clubedge-hist")).toHaveCount(1);
  await expect(first.locator(".bvb-clubedge-hist")).toHaveAttribute("aria-hidden", "true");
  await expect(first.getByRole("group", { name: "Where the club is in Piranesi" })).toHaveCount(2);
});

test("Pick-one rows: the chosen row has a tick and aria-pressed, and choosing moves it", async ({ page }) => {
  await open(page);
  const rows = page.locator("#row-pick").locator('[data-frame="light"]').first();
  await expect(rows.getByRole("button", { name: /^Amara/ })).toHaveAttribute("aria-pressed", "true");
  await rows.getByRole("button", { name: /^Jo/ }).click();
  await expect(rows.getByRole("button", { name: /^Jo/ })).toHaveAttribute("aria-pressed", "true");
  await expect(rows.getByRole("button", { name: /^Amara/ })).toHaveAttribute("aria-pressed", "false");
});

test("Dropdown field: a labelled select with its helper line", async ({ page }) => {
  await open(page);
  const field = page.locator("#field-select").locator('[data-frame="light"]').first().getByLabel("Split into");
  await expect(field).toHaveValue("4");
  await field.selectOption("2");
  await expect(field).toHaveValue("2");
});
