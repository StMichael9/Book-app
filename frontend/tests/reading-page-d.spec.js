
import { test as base, expect } from "@playwright/test";
import { GENRES } from "./support/genres.js";

// The reading page and Home's Reading now cards, Direction D: one "Page or %" box, an inline finished prompt, a journal and one fold.
// Browser-only fixtures; every API call is mocked from the contract.
const book = { id: 1, title: "Piranesi", authors: [{ id: 1, name: "Susanna Clarke" }], tags: [], cover_image_url: null, page_count: 272, english_title: null };
const freshAttempt = () => ({ id: "a1", state: "reading", started_on: "2026-11-13", ended_on: null, progress_unit: null, progress_value: null, total_pages: 360, note: null, reaction: null, updated_at: "2026-11-13T10:00:00Z" });
const freshEntry = () => ({ id: 101, book_id: 1, book, is_owned: true, is_wanted: false, version: 1, reading_state: "reading", private_title: null, private_author: null, save_note: null, created_at: "2026-10-01T00:00:00Z", updated_at: "2026-11-13T10:00:00Z" });

const test = base.extend({
  app: async ({ page, baseURL }, provide) => {
    const state = { entry: freshEntry(), attempt: freshAttempt(), history: [], patches: [], requests: [], progressDays: undefined, readOnly: false, holdPatch: null, errors: [] };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length), method = request.method();
      const body = ["POST", "PUT", "PATCH"].includes(method) ? request.postDataJSON() : null;
      state.requests.push({ path, method, body });
      const reply = (status, json) => route.fulfill({ status, json });
      if (path === "/auth/refresh") return reply(200, {});
      if (path === "/events") return route.fulfill({ status: 204, body: "" });
      if (path === "/genres") return reply(200, GENRES);
      if (path === "/autocomplete/tags/batch") return reply(200, []);
      if (path === "/me/profile") return reply(200, { display_name: "Rae", bio: null, initials: "R", handle: null, profile_public: false, show_prompt: false, reading_since: 2026 });
      if (path === "/me/reading-capabilities") return reply(200, { enabled: true, writable: !state.readOnly, contract_version: 1, features: { reading_actions: true, private_context: true, privacy_controls: true, library_import: true } });
      if (path === "/me/home") return reply(200, { current_reads: state.attempt.state === "reading" ? [{ entry: state.entry, attempt: state.attempt }] : [], reading_count: state.attempt.state === "reading" ? 1 : 0, paused_count: 0 });
      if (path === "/me/library") return reply(200, { items: [state.entry], counts: { all: 1, owned: 1, want: 0, reading: 1, paused: 0, finished: 0, dnf: 0 }, total: 1, next_cursor: null, facets: {}, index: null });
      if (path === "/me/library/lookup") return reply(200, { items: body.book_ids.map(id => ({ book_id: id, entry_id: 101, version: state.entry.version, is_owned: state.entry.is_owned, is_wanted: state.entry.is_wanted, reading_state: state.entry.reading_state })) });
      if (path === "/me/stats" || path === "/me/up-next") return reply(path === "/me/stats" ? 200 : 200, path === "/me/stats" ? { year: 2026, books_finished: 0, pages_read: 0, by_month: Array(12).fill(0), top_genres: [], biggest_month: null } : []);
      if (path === "/me/lists") return reply(200, []);
      if (path === "/me/library/101/reading") return reply(200, { entry: state.entry, current_attempt: state.attempt, editions: [], ...(state.progressDays !== undefined ? { progress_days: state.progressDays } : {}) });
      if (path === "/me/library/101/attempts") return reply(200, { items: state.history, next_cursor: null });
      if (path === "/me/reading-attempts/a1" && method === "PATCH") {
        state.patches.push(body);
        if (state.holdPatch) await state.holdPatch;
        const { expected_version: _version, ...changes } = body;
        state.attempt = { ...state.attempt, ...changes, updated_at: "2026-11-13T12:00:00Z" };
        state.entry = { ...state.entry, version: state.entry.version + 1, reading_state: state.attempt.state };
        return reply(200, { entry: state.entry, attempt: state.attempt });
      }
      if (path === "/me/library/101" && method === "PATCH") {
        const { expected_version: _version, ...changes } = body;
        state.entry = { ...state.entry, ...changes, version: state.entry.version + 1 };
        return reply(200, state.entry);
      }
      if (/\/description$/.test(path)) return reply(404, { detail: "Not found" });
      if (path === "/books/1") return reply(200, { ...book, description: "A house of endless halls.", published_year: 2020, isbn13: null });
      if (path === "/me/loans" && route.request().method() === "GET") return route.fulfill({ status: 200, json: { items: [] } }); // My Books and Home ask for open loans; none here
      if (path === "/me/clubs") return route.fulfill({ status: 200, json: { items: [] } });
      state.errors.push(`Unhandled ${method} ${path}`);
      return reply(404, { detail: "Not found" });
    });
    await provide(state);
  },
});

const home = page => page.getByRole("textbox", { name: "Page or % for Piranesi" });
// On Home the progress box is in a sheet that "Update progress" opens.
const openHome = page => page.getByRole("button", { name: "Update progress for Piranesi" }).click();
const onPage = page => page.getByRole("textbox", { name: /^Page or %/ });
const lastPatch = app => app.patches.at(-1);

for (const where of ["Home"]) {
  const saveName = where === "Home" ? "Save" : "Save page";
  test(`the box saves a page from ${where}`, async ({ page, app }) => {
    await page.goto("/home");
    const box = where === "Home" ? home(page) : onPage(page);
    if (where === "Home") await openHome(page);
    await box.fill("52");
    await page.getByRole("button", { name: saveName, exact: true }).click();
    await expect.poll(() => lastPatch(app)).toEqual({ expected_version: 1, progress_unit: "pages", progress_value: 52, on: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    if (where === "Home") await expect(page.locator(".bv-now-card").first()).toContainText("Page 52 of 360");
    else await expect(page.getByRole("status").filter({ hasText: "Saved page 52" })).toHaveText("✓ Saved page 52");
    if (where !== "Home") await expect(box).toHaveValue("");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test(`the box saves a percent from ${where}`, async ({ page, app }) => {
    await page.goto("/home");
    const box = where === "Home" ? home(page) : onPage(page);
    if (where === "Home") await openHome(page);
    await box.fill("35 %");
    await expect(page.getByText("about page 126")).toBeVisible();
    await page.getByRole("button", { name: saveName, exact: true }).click();
    await expect.poll(() => lastPatch(app)).toEqual({ expected_version: 1, progress_unit: "percent", progress_value: 35, on: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    if (where === "Home") await expect(page.locator(".bv-now-card").first()).toContainText("35%");
    else await expect(page.getByRole("status").filter({ hasText: "Saved 35%" })).toHaveText("✓ Saved 35%");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test(`bad input and a page past the end show the field error on ${where}`, async ({ page, app }) => {
    await page.goto("/home");
    const box = where === "Home" ? home(page) : onPage(page);
    if (where === "Home") await openHome(page);
    await page.getByRole("button", { name: saveName, exact: true }).click();
    await expect(page.getByText("Type a page, like 52, or a percent, like 35%.")).toBeVisible();
    await expect(box).toHaveAttribute("aria-invalid", "true");
    await box.fill("page fifty");
    await page.getByRole("button", { name: saveName, exact: true }).click();
    await expect(page.getByText("Type a page, like 52, or a percent, like 35%.")).toBeVisible();
    await box.fill("400");
    await page.getByRole("button", { name: saveName, exact: true }).click();
    await expect(page.getByText("Your copy has 360 pages.")).toBeVisible();
    await expect(box).toHaveValue("400");
    expect(app.patches).toHaveLength(0);
  });
}

test("on Home the finished prompt finishes the reading too", async ({ page, app }) => {
  await page.goto("/home");
  await openHome(page); await home(page).fill("360");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Yes, finished" }).click();
  await expect.poll(() => lastPatch(app)).toMatchObject({ state: "finished" });
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

// ---- The tracking page: progress and notes are saved separately --------------------------------------------------------------------

// ---- T70 part B: "How was it?" at finish, and the reaction row on the book page ---------------------------------------------------------


test("on Home, finishing from the box asks How was it? in the same place; a pick saves, Skip removes the card", async ({ page, app }) => {
  await page.goto("/home");
  await openHome(page); await home(page).fill("100%");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Yes, finished", exact: true }).click();
  const card = page.locator(".bv-now-card.is-finished");
  await expect(card.getByRole("group", { name: "How was it?" })).toBeVisible();
  await expect(card).toContainText("Piranesi");
  await card.getByRole("button", { name: "Not for me", exact: true }).click();
  await expect.poll(() => lastPatch(app)).toMatchObject({ reaction: "not_for_me" });
  await expect(card.getByRole("button", { name: "Not for me", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(card.getByRole("button")).toHaveText(["Loved it", "Liked it", "Not for me"]);
  await expect(card.getByRole("button", { name: "Skip", exact: true })).toHaveCount(0);
});

test("on Home, Skip removes the finished card", async ({ page, app }) => {
  await page.goto("/home");
  await openHome(page); await home(page).fill("100%");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Yes, finished", exact: true }).click();
  const card = page.locator(".bv-now-card.is-finished");
  await card.getByRole("button", { name: "Skip", exact: true }).click();
  await expect(card).toHaveCount(0);
  expect(app.patches.filter(patch => "reaction" in patch)).toHaveLength(0);
});

// ---- "How was it?" polish: heart icon, no dead space after a pick, one spacing rhythm, Home's prompt under the cover on phones --------------

for (const theme of ["light", "dark"]) test(`on Home at 390 and 320 the finished card puts "How was it?" under the cover row at the card's width; nothing scrolls sideways, also at 200% text; ${theme}`, async ({ page, app }) => {
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript(value => localStorage.setItem("bookvane-theme", value), theme);
  for (const [width, zoom] of [[390, false], [320, false], [390, true]]) {
    app.attempt = freshAttempt(); app.entry = freshEntry();
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/home");
    await openHome(page); await home(page).fill("100%");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("button", { name: "Yes, finished", exact: true }).click();
    if (zoom) await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
    const card = page.locator(".bv-now-card.is-finished");
    await expect(card.getByRole("group", { name: "How was it?" })).toBeVisible();
    const box = async selector => card.locator(selector).first().boundingBox();
    const [cardBox, cover, body, progress] = [await card.boundingBox(), await box(".bv-cover"), await box(".bv-now-body"), await box(".bv-now-progress")];
    expect(progress.y).toBeGreaterThanOrEqual(Math.max(cover.y + cover.height, body.y + body.height) - 1);   // below the cover and title row
    expect(Math.abs(progress.x - (cardBox.x + 16))).toBeLessThanOrEqual(1);   // inside the card's 16px padding
    expect(Math.abs(progress.width - (cardBox.width - 32))).toBeLessThanOrEqual(2);                                  // the card's full width
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const before = (await card.boundingBox()).height;
    await card.getByRole("button", { name: "Liked it", exact: true }).click();
    await expect(card.getByRole("button", { name: "Liked it", exact: true })).toHaveAttribute("aria-pressed", "true");
    expect(before - (await card.boundingBox()).height).toBeLessThanOrEqual(60);                               // no hole: at most Skip's row
  }
});

for (const theme of ["light", "dark"]) for (const where of ["home"]) test(`after a pick the pressed pill is solid green at full opacity and no pill is disabled; ${where}, ${theme}`, async ({ page, app: _app }) => {
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript(value => localStorage.setItem("bookvane-theme", value), theme);
  let scope;
  if (where === "home") {
    await page.goto("/home");
    await openHome(page); await home(page).fill("100%");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("button", { name: "Yes, finished", exact: true }).click();
    scope = page.locator(".bv-now-card.is-finished");
  }
  await scope.getByRole("button", { name: "Loved it", exact: true }).click();
  const loved = scope.getByRole("button", { name: "Loved it", exact: true });
  await expect(loved).toHaveAttribute("aria-pressed", "true");
  const tokens = await page.evaluate(() => { const probe = document.createElement("span"), root = document.querySelector(".bv-root"); root.append(probe); const out = {}; for (const [key, token] of [["bg", "--bv-green"], ["fg", "--bv-on-green"]]) { probe.style.color = `var(${token})`; out[key] = getComputedStyle(probe).color; } probe.remove(); return out; });
  await expect.poll(() => loved.evaluate(node => { const style = getComputedStyle(node); return [style.backgroundColor, style.color, style.opacity]; })).toEqual([tokens.bg, tokens.fg, "1"]);
  for (const button of await scope.getByRole("button").all()) await expect(button).toBeEnabled();
});

// ---- Refresh B: the fore-edge bar and the page line (mock 4, approved 6 Dec 2026) ----
