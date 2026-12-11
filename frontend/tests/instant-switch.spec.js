import { test as base, expect } from "@playwright/test";
import { GENRES } from "./support/genres.js";

// Instant page switch (fixture copied from parallel-start.spec.js). Before: S1, a returning reader's page data starts together with the account check, not after it. Every API call is mocked; no hosted service
// is contacted. `log` holds each call with its start and end (ms); the account check is held for REFRESH_MS so "started before it
// answered" is a plain comparison of timestamps.
const REFRESH_MS = 700, ME_MS = 120;
const sleep = ms => new Promise(done => setTimeout(done, ms));

const book = (id, title) => ({ id, title, subtitle: null, authors: [{ id, name: `Author ${id}` }], tags: [], cover_image_url: null, page_count: 300, published_year: 2001, english_title: null });
const entry = (id, title, extra = {}) => ({ id: 100 + id, book_id: id, book: book(id, title), is_owned: true, is_wanted: false, version: 1, reading_state: null, private_title: null, private_author: null, save_note: null, snippet: null,
  created_at: "2026-09-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z", ...extra });
// Each account owns different books, so a result shown under the wrong account is visible.
const OWN = { a: { name: "Alpha", title: "Alpha Reader Book", id: 4 }, b: { name: "Beta", title: "Beta Reader Book", id: 5 } };
const reading = who => ({ entry: entry(OWN[who].id, OWN[who].title, { reading_state: "reading", version: 3 }), attempt: { id: `attempt-${who}`, state: "reading", started_on: "2026-11-03", progress_unit: "pages", progress_value: 100, total_pages: 300 } });

const test = base.extend({
  app: async ({ page, baseURL }, provide) => {
    const state = {
      log: [], errors: [], account: "a", authenticated: true, refresh: "ok", refreshDelay: REFRESH_MS, accessExpired: false, refreshed: false, meDown: false, caps: "v3", expiredEvents: 0, hold: {}, wanted: false,
      calls: (path, method = "GET") => state.log.filter(call => call.path === path && call.method === method),
    };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length), method = request.method();
      const body = ["POST", "PUT", "PATCH"].includes(method) ? request.postDataJSON() : null;
      const start = Date.now(), call = { path, method, search: url.search, start, end: 0, status: 0 };
      state.log.push(call);
      const reply = (status, json) => { call.end = Date.now(); call.status = status; return route.fulfill({ status, json }); };
      const me = path.startsWith("/me/");
      await sleep(state.hold[path] ?? (path === "/auth/refresh" ? state.refreshDelay : me ? ME_MS : 40));
      if (path === "/auth/refresh") {
        if (state.refresh === "down") { call.end = Date.now(); call.status = -1; return route.abort(); }
        if (state.refresh === "expired" || !state.authenticated) return reply(401, { detail: "Session expired" });
        state.refreshed = true;
        return reply(200, {});
      }
      if (path === "/auth/login") { state.account = body.email.startsWith("b") ? "b" : "a"; state.authenticated = true; state.refreshed = true; return reply(200, {}); }
      if (path === "/auth/logout") { state.authenticated = false; state.refreshed = false; return reply(200, {}); }
      if (path === "/events") return route.fulfill({ status: 204, body: "" });
      if (path === "/health") return reply(200, { status: "ok" });
      if (path === "/genres") return reply(200, GENRES);
      if (path === "/autocomplete/tags/batch") return reply(200, []);
      if (me) {
        if (state.meDown) { call.end = Date.now(); call.status = -1; return route.abort(); }
        // A real session is needed: either a valid access cookie, or one that the refresh has just renewed.
        if (!state.authenticated || (state.accessExpired && !state.refreshed)) return reply(401, { detail: "Not authenticated" });
      }
      const who = state.account;
      if (path === "/me/profile") return reply(200, { display_name: OWN[who].name, bio: null, initials: OWN[who].name[0], handle: null, profile_public: false, show_prompt: false, reading_since: 2026 });
      if (path === "/me/reading-capabilities") {
        if (state.caps === "legacy") return reply(404, { detail: "Not found" });
        return reply(200, { enabled: true, writable: true, contract_version: 1, features: { reading_actions: true } });
      }
      if (path === "/me/books") return reply(200, []);
      if (state.caps === "legacy" && me) return reply(404, { detail: "Not found" });
      if (path === "/me/home") return reply(200, { current_reads: [reading(who)], reading_count: 1, paused_count: 0 });
      if (path === "/me/stats") return reply(200, { year: 2026, books_finished: 3, pages_read: 900, by_month: Array(12).fill(0), top_genres: [], biggest_month: null, shelf: { owned_unfinished: 2, want: 1, oldest_waiting: null } });
      if (path === "/me/up-next") return reply(200, []);
      if (path === "/me/lists" || path === "/me/preferences") return reply(200, []);
      if (/^\/me\/library\/books\/\d+$/.test(path) && method === "PUT") { state.wanted = true; return reply(200, entry(9001, "Newly Wanted Book", { is_owned: false, is_wanted: true })); }
      if (path === "/me/library") {
        const items = [entry(OWN[who].id, OWN[who].title, { reading_state: "reading" }), entry(1, `${OWN[who].name} Shelf Book`), ...(state.wanted ? [entry(9001, "Newly Wanted Book", { is_owned: false, is_wanted: true })] : [])];
        return reply(200, { items, counts: { all: items.length, owned: items.length, want: 0, reading: 1, paused: 0, finished: 0, dnf: 0 }, total: items.length, next_cursor: null, facets: {}, index: null });
      }
      if (path === "/me/library/lookup") return reply(200, { items: body.book_ids.map(id => ({ book_id: id, entry_id: null, version: null, is_owned: false, is_wanted: false, reading_state: null })) });
      const workspace = path.match(/^\/me\/library\/(\d+)\/reading$/);
      if (workspace) return reply(200, { entry: entry(OWN[who].id, OWN[who].title, { id: Number(workspace[1]), reading_state: "reading", version: 3 }), current_attempt: reading(who).attempt, editions: [] });
      if (/^\/me\/library\/\d+\/attempts$/.test(path)) return reply(200, { items: [], next_cursor: null });
      if (/\/description$/.test(path)) return reply(404, { detail: "Not found" });
      // Discover's first view is its shelves (GET /discover); a grid (?view=all, a search, a genre) is GET /books.
      if (path === "/discover") return reply(200, { personal: true, shelves: [{ key: "for_you", items: Array.from({ length: 8 }, (_, index) => book(9001 + index, `Live Browse ${index + 1}`)), query: { for_me: 1 } }] });
      if (path === "/books") {
        const items = Array.from({ length: 20 }, (_, index) => book(9001 + index, `Live Browse ${index + 1}`));
        return reply(200, { items, total: items.length, page: 1, size: 20 });
      }
      if (/^\/books\/\d+$/.test(path)) return reply(200, { ...book(Number(path.split("/")[2]), "Live Book 1"), description: "A synthetic description.", tags: [] });
      // A book page asks for the author's other books (More by); these fixtures have none.
      if (/^\/authors\/\d+\/books$/.test(path)) return route.fulfill({ status: 200, json: { items: [], total: 0, page: 1, size: 24, pages: 1 } });
      if (path === "/me/loans" && route.request().method() === "GET") return route.fulfill({ status: 200, json: { items: [] } }); // My Books and Home ask for open loans; none here
      if (path === "/me/clubs") return route.fulfill({ status: 200, json: { items: [] } });
      if (path === "/me/for-you") return route.fulfill({ status: 200, json: { items: [], has_preferences: false } });
      state.errors.push(`Unhandled ${method} ${path}`);
      return reply(404, { detail: "Not found" });
    });
    await page.addInitScript(() => { window.__expired = 0; window.addEventListener("bookvane:session-expired", () => { window.__expired += 1; }); });
    await provide(state);
  },
});

const withHint = page => page.addInitScript(() => { try { if (!sessionStorage.getItem("hint-seeded")) { sessionStorage.setItem("hint-seeded", "1"); localStorage.clear(); localStorage.setItem("bookvane:session-hint:v1", "1"); } } catch { /* none */ } });
const mine = state => state.log.filter(call => call.path.startsWith("/me/"));
// Can't decide? preselects its first pill, so Home also fetches filtered picks from /me/library. The shelf is the unfiltered call.
const isShelf = call => { const q = new URLSearchParams(call.search); return (q.get("facet") ?? "all") === "all" && !q.get("owned") && !q.get("length") && !q.get("subject"); };

// ---- Requests start with the account check -----------------------------------------------------------------------------------
const myBooksDefault = state => state.calls("/me/library").filter(call => new URLSearchParams(call.search).get("limit") !== "100" && isShelf(call));
// Discover's first view is its shelves, so that is what is asked for ahead (pagePreload.js).
const discoverFirst = state => state.calls("/discover");

// ---- Instant page switch: memory cache, idle preload, account safety -------------------------------------------------------

test("going back to Home paints its last data at once, then refreshes", async ({ page, app }) => {
  await withHint(page);
  await page.goto("/home");
  await expect(page.getByText(OWN.a.title).filter({ visible: true }).first()).toBeVisible();
  await page.goto("/browse?view=all"); // a full load would clear memory, so move inside the app instead
  await page.goBack();
  await expect(page.getByText(OWN.a.title).filter({ visible: true }).first()).toBeVisible();
  await page.getByRole("link", { name: "My Books" }).first().click();
  await expect(page.getByText(`${OWN.a.name} Shelf Book`).first()).toBeVisible();
  const before = app.calls("/me/home").length;
  app.hold["/me/home"] = 3000;
  await page.getByRole("link", { name: "Home" }).first().click();
  // Painted from memory well before the held refresh can answer; the refresh is still asked for.
  await expect(page.getByText(OWN.a.title).filter({ visible: true }).first()).toBeVisible({ timeout: 1000 });
  await expect.poll(() => app.calls("/me/home").length).toBeGreaterThan(before);
  expect(app.errors).toEqual([]);
});

test("once Home settles, My Books and Discover's shelves are asked for ahead, once each, with no search", async ({ page, app }) => {
  await withHint(page);
  await page.goto("/home");
  await expect(page.getByText(OWN.a.title).filter({ visible: true }).first()).toBeVisible();
  await expect.poll(() => myBooksDefault(app).length, { timeout: 8000 }).toBe(1);
  await expect.poll(() => discoverFirst(app).length, { timeout: 8000 }).toBe(1);
  expect(app.calls("/books").filter(call => new URLSearchParams(call.search).get("q"))).toHaveLength(0);
  // The tab then paints from what was fetched ahead, even with the network slow.
  app.hold["/me/library"] = 3000;
  await page.getByRole("link", { name: "My Books" }).first().click();
  await expect(page.getByText(`${OWN.a.name} Shelf Book`).first()).toBeVisible({ timeout: 1000 });
  expect(app.errors).toEqual([]);
});

test("with Save-Data on, nothing is asked for ahead", async ({ page, app }) => {
  await page.addInitScript(() => { Object.defineProperty(navigator, "connection", { value: { saveData: true }, configurable: true }); });
  await withHint(page);
  await page.goto("/home");
  await expect(page.getByText(OWN.a.title).filter({ visible: true }).first()).toBeVisible();
  await page.waitForTimeout(4000);
  expect(myBooksDefault(app)).toHaveLength(0);
  expect(app.calls("/books")).toHaveLength(0);
  expect(app.calls("/discover")).toHaveLength(0);
});

test("a guest asks for nothing ahead", async ({ page, app }) => {
  app.authenticated = false;
  await page.goto("/browse?view=all");
  await expect(page.getByText("Live Browse 1").first()).toBeVisible();
  await page.waitForTimeout(4000);
  expect(mine(app).filter(call => call.path !== "/me/reading-capabilities")).toHaveLength(0);
});

test("after a shelf change, going back to My Books never paints the old shelf", async ({ page, app }) => {
  await withHint(page);
  await page.goto("/my-books");
  await expect(page.getByText(`${OWN.a.name} Shelf Book`).first()).toBeVisible();
  await page.goto("/browse?view=all");
  await page.getByRole("link", { name: /Live Browse 1\b/ }).first().click();
  await page.getByRole("button", { name: "Want to read" }).first().click();
  await expect.poll(() => app.calls("/me/library/books/9001", "PUT").length).toBe(1);
  app.hold["/me/library"] = 1500;
  await page.getByRole("link", { name: "My Books" }).first().click();
  // Either still loading or the new shelf; never the shelf from before the change.
  await expect(page.getByText("Newly Wanted Book").first()).toBeVisible({ timeout: 6000 });
});

test("a 401 on a page's request forgets every kept page", async ({ page, app }) => {
  await withHint(page);
  await page.goto("/home");
  await expect(page.getByText(OWN.a.title).filter({ visible: true }).first()).toBeVisible();
  await page.getByRole("link", { name: "My Books" }).first().click();
  await expect(page.getByText(`${OWN.a.name} Shelf Book`).first()).toBeVisible();
  // The session ends server-side; the next request meets a 401 and the refresh fails.
  app.authenticated = false;
  await page.getByRole("link", { name: "Home" }).first().click();
  await expect(page.getByText(OWN.a.title)).toHaveCount(0, { timeout: 6000 });
});

test("sign out, then another account: Back and the tabs never show the first account's pages", async ({ page, app }) => {
  await withHint(page);
  await page.goto("/home");
  await expect(page.getByText(OWN.a.title).filter({ visible: true }).first()).toBeVisible();
  await expect.poll(() => myBooksDefault(app).length, { timeout: 8000 }).toBe(1); // the preload has kept account A's My Books
  await page.goto("/settings");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole("link", { name: "Sign in" }).first().click();
  await page.getByLabel("Email address").fill("b@example.test");
  await page.getByLabel(/^password$/i).fill("correct horse battery");
  app.hold["/me/library"] = 2000;
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText(OWN.b.title).filter({ visible: true }).first()).toBeVisible({ timeout: 8000 });
  await page.getByRole("link", { name: "My Books" }).first().click();
  await expect(page.getByText(`${OWN.b.name} Shelf Book`).first()).toBeVisible({ timeout: 8000 });
  await expect(page.getByText(`${OWN.a.name} Shelf Book`)).toHaveCount(0);
  await expect(page.getByText(OWN.a.title)).toHaveCount(0);
});
