import { readFileSync } from "node:fs";
import { installGenres } from "./support/genres.js";
import { fileURLToPath } from "node:url";
import { test as base, expect } from "@playwright/test";

// Browser-only fixtures: every API request is intercepted and no hosted service is contacted.
const snapshot = JSON.parse(readFileSync(fileURLToPath(new URL("../src/data/book-snapshot.json", import.meta.url)), "utf8"));
const WHITELIST = ["id", "title", "subtitle", "authors", "cover_image_url", "published_year", "page_count", "english_title"];

const snapshotTitles = snapshot.items.map(book => book.title);

const liveBooks = (label, count = 40) => Array.from({ length: count }, (_, index) => ({
  id: 9001 + index, title: `Live ${label} ${index + 1}`, subtitle: null, authors: [{ id: 5, name: "Live Author" }],
  cover_image_url: null, published_year: 2001, page_count: 200, english_title: null,
}));

const test = base.extend({
  app: async ({ page, baseURL }, provide) => {
    const state = { authenticated: false, label: "One", titleSize: 0, holdBooks: null, booksStatus: 200, requests: [] };
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length), method = route.request().method();
      state.requests.push({ path, method });
      const reply = (status, json) => route.fulfill({ status, json });
      if (path === "/auth/refresh") return reply(state.authenticated ? 200 : 401, {});
      if (path === "/auth/logout") { state.authenticated = false; return reply(200, {}); }
      if (path === "/me/reading-capabilities") return reply(200, { enabled: false, contract_version: 1 });
      if (path === "/me/books") return reply(200, [{ id: 1, book_id: 9001, status: "want", book: { id: 9001, title: "SECRET-SHELF-MARKER", authors: [] } }]);
      if (path === "/me/preferences") return reply(200, []);
      if (path.startsWith("/me/")) return reply(200, []);
      if (path === "/autocomplete/tags/batch") return reply(200, []);
      if (path === "/books") {
        if (state.holdBooks) await state.holdBooks;
        if (state.booksStatus !== 200) return reply(state.booksStatus, { detail: "Temporarily unavailable" });
        const size = Number(url.searchParams.get("size") || 20), page = Number(url.searchParams.get("page") || 1);
        const label = state.authenticated ? `Member ${state.label}` : state.label;
        const all = liveBooks(label).map(book => ({ ...book, title: book.title + "x".repeat(state.titleSize) }));
        return reply(200, { items: all.slice((page - 1) * size, page * size), total: all.length, page, size });
      }
      return reply(404, { detail: "Not found" });
    });
    await installGenres(page, state);
    await provide(state);
  },
});

const hold = app => { let release; app.holdBooks = new Promise(done => { release = () => { app.holdBooks = null; done(); }; }); return release; };
// Discover's loading state: one status region with cloth-jacket covers (blocks/Loading.jsx).
const loadingBooks = page => page.locator(".bvb-loading[role=status]").filter({ has: page.locator(".bvb-loading-covers") });
const cardTitle = (page, title) => page.getByRole("heading", { level: 3, name: title, exact: true });
const stored = page => page.evaluate(() => Object.fromEntries(Object.keys(localStorage).map(key => [key, localStorage.getItem(key)])));
const cacheKeys = async page => Object.keys(await stored(page)).filter(key => key.startsWith("bookvane:books:"));
// Every book title a card ever showed, in order, so a book that paints and is then swapped out can't go unnoticed.
// Card titles only (cards are articles): the Sort and filters sheet keeps its own h3 section headings in the page.
const watchTitles = page => page.addInitScript(() => {
  window.__seen = [];
  new MutationObserver(() => { for (const node of document.querySelectorAll("article h3")) if (node.textContent && !window.__seen.includes(node.textContent)) window.__seen.push(node.textContent); }).observe(document, { childList: true, subtree: true, characterData: true });
});
const seen = page => page.evaluate(() => window.__seen);

test("snapshot shape: 1 to 30 books with only the card fields", () => {
  expect(Object.keys(snapshot).sort()).toEqual(["generatedAt", "items", "source", "total"]);
  expect(snapshot.source).toBe("https://api.bookvane.me/books?sort=mix&size=30");
  expect(Number.isInteger(snapshot.total) && snapshot.total >= snapshot.items.length).toBe(true);
  expect(snapshot.items.length).toBeGreaterThanOrEqual(1);
  expect(snapshot.items.length).toBeLessThanOrEqual(30);
  const ids = new Set();
  for (const book of snapshot.items) {
    expect(Number.isSafeInteger(book.id) && book.id > 0).toBe(true);
    expect(ids.has(book.id)).toBe(false); ids.add(book.id);
    expect(Object.keys(book).every(key => WHITELIST.includes(key))).toBe(true);
    expect(typeof book.title).toBe("string");
    expect(Array.isArray(book.authors) && book.authors.every(author => Number.isSafeInteger(author.id) && typeof author.name === "string" && Object.keys(author).length === 2)).toBe(true);
  }
});

test("with /books held, Discover shows skeletons and no book; the live list then renders once, with nothing shown before it", async ({ page, app }) => {
  await watchTitles(page);
  const release = hold(app);
  await page.goto("/browse?view=all");
  await expect(loadingBooks(page)).toBeVisible();
  await expect(page.locator(".bvb-loading-covers .bvb-cover").first()).toBeVisible();
  await expect(page.getByRole("heading", { level: 3 })).toHaveCount(0);
  expect(await seen(page)).toEqual([]);
  release();
  await expect(cardTitle(page, "Live One 1")).toBeVisible();
  await expect(loadingBooks(page)).toHaveCount(0);
  const titles = await seen(page);
  expect(titles.length).toBeGreaterThan(0);
  expect(titles.every(title => /^Live One \d+$/.test(title))).toBe(true);
  expect(titles.some(title => snapshotTitles.includes(title))).toBe(false);
});

test("when the API fails, Discover shows its error state and never the snapshot books", async ({ page, app }) => {
  await watchTitles(page);
  app.booksStatus = 503;
  await page.goto("/browse?view=all");
  await expect(page.getByText("The books couldn’t load.")).toBeVisible();
  expect((await seen(page)).some(title => snapshotTitles.includes(title))).toBe(false);
});

test("a return visit shows skeletons too: no book list is stored or read from this browser", async ({ page, app }) => {
  await page.goto("/browse?view=all");
  await expect(cardTitle(page, "Live One 1")).toBeVisible();
  expect(await cacheKeys(page)).toEqual([]);
  app.label = "Two";
  const release = hold(app);
  await page.reload();
  await expect(loadingBooks(page)).toBeVisible();
  await expect(cardTitle(page, "Live One 1")).toHaveCount(0);
  release();
  await expect(cardTitle(page, "Live Two 1")).toBeVisible();
});

test("filtered, searched and later pages also show skeletons, never earlier books", async ({ page, app }) => {
  await page.goto("/browse?view=all");
  await expect(cardTitle(page, "Live One 1")).toBeVisible();
  app.label = "Two";
  for (const query of ["?tag=fantasy", "?book=anything", "?page=2"]) {
    const release = hold(app);
    await page.goto(`/browse${query}`);
    await expect(loadingBooks(page)).toBeVisible();
    await expect(cardTitle(page, "Live One 1")).toHaveCount(0);
    release();
    await expect(loadingBooks(page)).toHaveCount(0);
  }
});

test("the landing page asks for no book list and shows none", async ({ page, app }) => {
  const release = hold(app);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { level: 3 })).toHaveCount(0);
  release();
  expect(app.requests.filter(request => request.path === "/books")).toEqual([]);
});

test("the sign-in page keeps three fixed snapshot covers and asks for no books", async ({ page, app }) => {
  await page.goto("/login");
  await expect(page.locator(".bv-auth-shelf .bv-hero-cover")).toHaveCount(3);
  expect(app.requests.filter(request => request.path === "/books")).toEqual([]);
});

test("copies an older build left in storage are cleared on sign-out, and nothing is written", async ({ page, app }) => {
  await page.addInitScript(() => localStorage.setItem("bookvane:books:v1:old-build:member:browse", "{}"));
  app.authenticated = true;
  await page.goto("/browse?view=all");
  await expect(cardTitle(page, "Live Member One 1")).toBeVisible();
  await page.goto("/my-books");
  await expect(page.getByText("SECRET-SHELF-MARKER").first()).toBeVisible();
  const local = await stored(page);
  const session = await page.evaluate(() => Object.fromEntries(Object.keys(sessionStorage).map(key => [key, sessionStorage.getItem(key)])));
  for (const values of [local, session]) expect(JSON.stringify(values)).not.toContain("SECRET-SHELF-MARKER");
  hold(app);
  await page.getByRole("link", { name: "Your profile", exact: true }).click();
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect.poll(() => cacheKeys(page)).toEqual([]);
});

test("blocked storage never breaks the page", async ({ page, app }) => {
  expect(app.booksStatus).toBe(200);
  await page.addInitScript(() => {
    const blocked = key => String(key).startsWith("bookvane:books:");
    const getItem = Storage.prototype.getItem, setItem = Storage.prototype.setItem, removeItem = Storage.prototype.removeItem;
    Storage.prototype.getItem = function (key) { if (blocked(key)) throw new Error("blocked"); return getItem.call(this, key); };
    Storage.prototype.setItem = function (key, value) { if (blocked(key)) throw new Error("blocked"); return setItem.call(this, key, value); };
    Storage.prototype.removeItem = function (key) { if (blocked(key)) throw new Error("blocked"); return removeItem.call(this, key); };
    Object.defineProperty(Storage.prototype, "length", { get() { throw new Error("blocked"); } });
  });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/browse?view=all");
  await expect(cardTitle(page, "Live One 1")).toBeVisible();
  expect(errors).toEqual([]);
});

test("one genre shows once as the selected tab and once as the heading, with no repeated pill, and All stays to go back", async ({ page, app: _app }) => {
  await page.goto("/browse?tag=fantasy");
  await expect(page.getByRole("tab", { name: "Fantasy", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { level: 2, name: "Fantasy", exact: true })).toBeAttached();
  // The genre is the tab only: no active-filter pill repeats it.
  await expect(page.getByRole("group", { name: "Active filters" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Fantasy/ })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "All", exact: true })).toBeVisible();
});
