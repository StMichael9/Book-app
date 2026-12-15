import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test as base, expect } from "@playwright/test";
import { installGenres } from "../support/genres.js";
import { VARIANTS } from "./support.js";

// The Profile page, "Your bookcase" (13 Dec 2026), at 390 and 1440, light and dark: own and shared, own and private, a new reader, the Add / Menu sheets,
// Add books, Share your profile?, a visitor, signed out and the private card. The API is fully mocked with fixed data and a fixed clock. Baselines are made
// only in CI on Linux (see support.js). PROFILE_SHOTS=<folder> with VISUAL_ALLOW_LOCAL=1 saves full-page pictures there for review instead of comparing.
const shotDir = process.env.PROFILE_SHOTS;
const TITLES = ["Piranesi", "Circe", "The Left Hand of Darkness", "The Fifth Season", "Klara and the Sun", "A Gentleman in Moscow", "Middlemarch", "Persuasion", "Rebecca", "The Secret History", "Normal People", "Small Things Like These"];
const book = id => ({ id, title: TITLES[id - 1], authors: [{ id: 1, name: "Fixture Author" }], tags: [], cover_image_url: null, cover_color: null, page_count: 220, pinned: id <= 2 });
const BOOKS = Array.from({ length: 12 }, (_, index) => book(index + 1));
const previews = ids => ids.map(id => ({ id, cover_image_url: null }));
const LISTS = [{ id: 7, name: "Christie, in order", is_public: true, book_count: 3, previews: previews([1, 2, 3]) }, { id: 8, name: "Holiday reads", is_public: false, book_count: 2, previews: previews([4, 5]) }, { id: 9, name: "Books I keep giving away", is_public: true, book_count: 1, previews: previews([6]) }];
const OWN = { display_name: "Ada Reader", bio: "Mysteries, classics, and the odd business book on the train.", initials: "AR", avatar_icon: null, avatar_color: "plum", handle: "ada", profile_public: true, show_prompt: false, show_reading_now: true, reading_since: 2025, bookcase_total: 12, list_count: 3, books_finished_year: 18 };

const test = base.extend({
  scene: [{}, { option: true }],
  app: [async ({ page, baseURL, scene }, provide) => {
    const state = { errors: [] };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.clock.setFixedTime(new Date("2026-12-13T09:00:00Z"));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length), reply = (status, json) => route.fulfill({ status, json });
      const own = { ...OWN, ...(scene.profile || {}) }, bookcase = scene.empty ? [] : BOOKS, lists = scene.empty ? [] : LISTS;
      if (path === "/events") return route.fulfill({ status: 204, body: "" });
      if (path === "/auth/refresh") return scene.guest ? reply(401, {}) : reply(200, {});
      if (path === "/me/reading-capabilities") return reply(200, { enabled: true, writable: true, contract_version: 1, features: { reading_actions: true } });
      if (path === "/me/home") return reply(200, { current_reads: [], reading_count: 0, paused_count: 0 });
      if (path === "/me/up-next") return reply(200, []);
      if (path === "/me/library") return reply(200, { items: [], counts: { all: 0, owned: 0, want: 0, reading: 0, paused: 0, finished: 0, dnf: 0 }, total: 0, next_cursor: null });
      if (path === "/me/library/lookup") return reply(200, { items: [] });
      if (path === "/me/clubs") return reply(200, { items: [] });
      if (path === "/genres") return reply(200, []);
      if (path === "/books") return reply(200, { items: [], total: 0, page: 1, size: 20 });
      if (path === "/me/profile") return reply(200, { ...own, bookcase_total: bookcase.length, list_count: lists.length, reading_now: scene.reading ? [{ entry_id: 4, book_id: 4, title: TITLES[3], authors: [{ id: 1, name: "Fixture Author" }], cover_image_url: null }] : [] });
      if (path === "/me/profile/handle-suggestion") return reply(200, { handle: "ada" });
      if (path === "/me/lists") return reply(200, lists);
      if (path === "/me/bookcase") return reply(200, { total: bookcase.length, books: bookcase });
      if (path === "/me/bookcase/candidates") return reply(200, { total: 8, books: BOOKS.slice(4).map(item => ({ ...item, pinned: false })) });
      if (/^\/u\/[^/]+$/.test(path)) {
        if (scene.private) return reply(200, { private: true, display_name: "Quiet Person", handle: "quiet", initials: "QP", avatar_color: "rust", avatar_icon: null });
        return reply(200, { display_name: "Ada Reader", initials: "AR", avatar_icon: null, avatar_color: "plum", bio: OWN.bio, handle: "ada", counts: { books: 12, lists: 2, books_finished: 18, year: 2026 }, reading_now: scene.reading ? [{ id: 4, title: TITLES[3], authors: [{ id: 1, name: "Fixture Author" }], cover_image_url: null }] : [], lists: LISTS.filter(item => item.is_public), bookcase: { total: 12, books: BOOKS } });
      }
      state.errors.push(`Unhandled request ${path}`); return reply(500, {});
    });
    await installGenres(page, state);
    await provide(state);
    expect(state.errors).toEqual([]);
  }, { auto: true }],
});

async function shoot(page, name, width, theme, target) {
  await page.evaluate(() => document.fonts.ready);
  if (shotDir) { mkdirSync(shotDir, { recursive: true }); await page.screenshot({ path: join(shotDir, `${name}-${width}-${theme}.png`), fullPage: !target }); return; }
  await expect(target || page.locator("main")).toHaveScreenshot(`${name}-${width}-${theme}.png`);
}

for (const [theme, width, height] of VARIANTS) {
  const suffix = `at ${width} (${theme})`;
  const open = async (page, path, heading) => {
    test.skip(process.platform !== "linux" && !process.env.VISUAL_ALLOW_LOCAL, "Visual baselines are made in CI on Linux only.");
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(value => localStorage.setItem("bookvane-theme", value), theme);
    await page.setViewportSize({ width, height });
    await page.goto(path);
    await expect(page.getByRole("heading", { name: heading, level: 1 })).toBeVisible();
    await page.addStyleTag({ content: ".bv-skip, .bv-mobile-nav { display: none !important; } .bv-root header { position: static !important; }" });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const settle = async (page, sheet) => {
    await expect(sheet).toBeVisible();
    await sheet.evaluate(node => Promise.all(node.getAnimations({ subtree: true }).map(animation => animation.finished)));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };

  test.describe(() => {
    test.use({ scene: { reading: true } });
    test(`profile, own and shared ${suffix}`, async ({ page }) => { await open(page, "/profile", "Ada Reader"); await shoot(page, "own-shared", width, theme); });
  });
  test.describe(() => {
    test.use({ scene: { profile: { profile_public: false } } });
    test(`profile, own and private ${suffix}`, async ({ page }) => { await open(page, "/profile", "Ada Reader"); await shoot(page, "own-private", width, theme); });
    test(`profile, the Add sheet ${suffix}`, async ({ page }) => { await open(page, "/profile", "Ada Reader"); await page.getByRole("button", { name: "Add", exact: true }).click(); const sheet = page.getByRole("dialog", { name: "Add" }); await settle(page, sheet); await shoot(page, "sheet-add", width, theme, sheet); });
    test(`profile, the Menu sheet ${suffix}`, async ({ page }) => { await open(page, "/profile", "Ada Reader"); await page.getByRole("button", { name: "Menu" }).click(); const sheet = page.getByRole("dialog", { name: "Menu" }); await settle(page, sheet); await shoot(page, "sheet-menu", width, theme, sheet); });
    test(`profile, Share your profile? ${suffix}`, async ({ page }) => { await open(page, "/profile", "Ada Reader"); await page.getByRole("button", { name: "Share profile" }).click(); const sheet = page.getByRole("dialog", { name: "Share your profile?" }); await settle(page, sheet); await shoot(page, "sheet-share", width, theme, sheet); });
  });
  test.describe(() => {
    test.use({ scene: { profile: { handle: "ada-reads", profile_public: true } } });
    test(`profile, Your link ${suffix}`, async ({ page }) => { await open(page, "/profile", "Ada Reader"); await page.getByRole("button", { name: "Menu" }).click(); await page.getByRole("dialog", { name: "Menu" }).getByRole("button", { name: /Your link/ }).click(); const sheet = page.getByRole("dialog", { name: "Your link" }); await settle(page, sheet); await shoot(page, "sheet-link", width, theme, sheet); });
  });
  test(`profile, Add books ${suffix}`, async ({ page }) => { await open(page, "/profile", "Ada Reader"); await page.getByRole("button", { name: "Add", exact: true }).click(); await page.getByRole("dialog", { name: "Add" }).getByRole("button", { name: "Add books" }).click(); const sheet = page.getByRole("dialog", { name: "Add books" }); await settle(page, sheet); await sheet.getByRole("button", { name: "Rebecca" }).click(); await shoot(page, "sheet-add-books", width, theme, sheet); });
  test.describe(() => {
    test.use({ scene: { empty: true } });
    test(`profile, a new reader ${suffix}`, async ({ page }) => { await open(page, "/profile", "Ada Reader"); await shoot(page, "new-reader", width, theme); });
  });
  test.describe(() => {
    test.use({ scene: { reading: true } });
    test(`profile, a visitor ${suffix}`, async ({ page }) => { await open(page, "/u/ada", "Ada Reader"); await shoot(page, "visitor", width, theme); });
  });
  test.describe(() => {
    test.use({ scene: { reading: true } });
    test(`profile, tap the ring: Reading now ${suffix}`, async ({ page }) => { await open(page, "/profile", "Ada Reader"); await page.getByRole("button", { name: "Reading now" }).click(); const sheet = page.getByRole("dialog", { name: "Reading now" }); await settle(page, sheet); await shoot(page, "sheet-reading-now", width, theme, sheet); });
  });
  test.describe(() => {
    test.use({ scene: { guest: true } });
    test(`profile, signed out ${suffix}`, async ({ page }) => { await open(page, "/u/ada", "Ada Reader"); await shoot(page, "signed-out", width, theme); });
  });
  test.describe(() => {
    test.use({ scene: { guest: true, private: true } });
    test(`profile, the private card ${suffix}`, async ({ page }) => { await open(page, "/u/quiet", "Quiet Person"); await shoot(page, "private-card", width, theme); });
  });
}
