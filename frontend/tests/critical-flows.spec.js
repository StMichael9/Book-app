import { test as base, expect } from "@playwright/test";
import { installGenres } from "./support/genres.js";
import { shootMatrix, shotsEnabled } from "./support/shots.js";

// Browser-only fixtures. Every API request is intercepted; no database or
// hosted API is contacted and these records are never imported anywhere.
const books = [
  { id: 1, title: "Test-only Fantasy", authors: [{ id: 1, name: "Test Author" }], tags: [{ id: 1, name: "fantasy" }] },
  { id: 2, title: "Test-only Science Fiction", authors: [{ id: 2, name: "Another Author" }], tags: [{ id: 2, name: "science_fiction" }] },
  { id: 3, title: "Test-only Mystery", authors: [{ id: 1, name: "Test Author" }], tags: [{ id: 3, name: "mystery_crime" }] },
];

const test = base.extend({
  app: async ({ page, baseURL }, runFixture) => {
    const state = {
      authenticated: true,
      saved: [{ id: 1, book_id: 1, status: "want", book: books[0] }],
      preferences: [{ tag_id: 1, tag: { id: 1, name: "fantasy", type: "genre" }, source_text: "Keep this note" }],
      preferencesFailures: 0,
      malformedPreferences: false,
      shelfFailures: 0,
      mutationFails: false,
      expireNext: false,
      refreshFails: false,
      requests: [],
      errors: [],
      resetTokens: new Set(),
      catalogue: books,
    };
    page.on("pageerror", (error) => state.errors.push(error.message));
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === "https://covers.openlibrary.org") return route.abort(); // cover art in the book snapshot; never a data request
      if (url.origin !== new URL(baseURL).origin) {
        state.errors.push(`Unexpected external request: ${url.origin}`);
        return route.abort();
      }
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length);
      const method = request.method();
      const body = method === "POST" ? request.postDataJSON() : null;
      state.requests.push({ path, method, body, query: url.searchParams });
      const reply = (status, json, headers) => route.fulfill({ status, json, headers });
      if (path === "/me/reading-capabilities") return reply(200, { enabled: false, contract_version: 1 });
      if (path === "/health") return route.fulfill({ status: 200, json: { status: "ok" } }); // a returning reader's page wakes the database
      if (path === "/events") return route.fulfill({ status: 204, body: "" });
      if (path === "/me/bookcase") return route.fulfill({ status: 200, json: { on: false, pinned: false, pins_left: 3 } });
      if (path === "/auth/refresh") {
        const denied = !state.authenticated || state.refreshFails;
        if (state.holdRefresh) await state.holdRefresh;
        return !denied
          ? reply(200, { message: "Access token refreshed" }, state.emitCookies ? {
            "set-cookie": "access_token=test-previous-session; Path=/; HttpOnly; SameSite=Lax",
          } : undefined)
          : reply(401, { detail: "Session expired" });
      }
      if (path === "/auth/register") return reply(201, { message: "User created" });
      if (path === "/auth/login") {
        if (state.loginFails) return reply(401, { detail: "Invalid email or password" });
        state.authenticated = true;
        return reply(200, { message: "Login successful" }, state.emitCookies ? {
          "set-cookie": "access_token=test-new-session; Path=/; HttpOnly; SameSite=Lax",
        } : undefined);
      }
      if (path === "/auth/logout") {
        state.authenticated = false;
        return reply(200, { message: "Logout successful" });
      }
      if (path === "/auth/forgot-password") return reply(202, { message: "If that account exists, a reset link will be sent." });
      if (path === "/auth/reset-password") {
        if (body.token === "invalid" || state.resetTokens.has(body.token)) return reply(400, { detail: "Invalid or expired reset link" });
        state.resetTokens.add(body.token);
        return reply(200, { message: "Password updated" });
      }
      if (path.startsWith("/me/") || path.endsWith("/status")) {
        if (!state.authenticated || state.expireNext) {
          state.expireNext = false;
          return reply(401, { detail: "Not authenticated" });
        }
      }
      if (path === "/me/preferences") {
        if (method === "GET") {
          if (state.preferencesFailures-- > 0) return reply(503, { detail: "Preferences temporarily unavailable" });
          if (state.malformedPreferences) return reply(200, { unexpected: true });
          return reply(200, state.preferences);
        }
        if (state.mutationFails) return reply(503, { detail: "Save unavailable" });
        if (state.holdPreferenceSave) await state.holdPreferenceSave;
        state.preferences = body.tag_ids.map((id) => ({
          tag_id: id, tag: { id, name: id === 1 ? "fantasy" : "mystery_crime", type: "genre" }, source_text: body.source_text,
        }));
        return reply(200, state.preferences);
      }
      if (path === "/me/books") {
        if (state.holdShelves) await state.holdShelves;
        if (state.shelfFailures-- > 0) return reply(503, { detail: "Shelf temporarily unavailable" });
        return reply(200, state.saved);
      }
      if (/^\/books\/\d+\/status$/.test(path)) {
        if (state.mutationFails) return reply(503, { detail: "Save unavailable" });
        const bookId = Number(path.split("/")[2]);
        state.saved = state.saved.filter((item) => item.book_id !== bookId);
        if (method === "DELETE") return route.fulfill({ status: 204 });
        const item = { id: bookId, book_id: bookId, status: body.status, book: books.find((book) => book.id === bookId) };
        state.saved.push(item);
        return reply(200, item);
      }
      if (path === "/books/more") return reply(200, []);
      // Discover's shelves (T88 contract): one shelf holding the catalogue in the order the reader's genres give it, so the flows that open Discover still see the same books.
      if (path === "/discover") {
        if (state.searchFails) return reply(503, { detail: "Search temporarily unavailable" });
        const items = [...state.catalogue];
        if (state.preferenceRanking && state.preferences.some(item => item.tag_id === 3)) items.sort((a, b) => Number(b.id === 3) - Number(a.id === 3));
        return reply(200, { personal: state.authenticated, shelves: [{ key: "for_you", items, query: { for_me: 1 } }] });
      }
      if (path === "/books") {
        if (state.searchFails) return reply(503, { detail: "Search temporarily unavailable" });
        let items = state.catalogue.filter((book) =>
          (!url.searchParams.get("book") || book.title.toLowerCase().includes(url.searchParams.get("book").toLowerCase()) || book.authors.some((author) => author.name.toLowerCase().includes(url.searchParams.get("book").toLowerCase()))) &&
          (!url.searchParams.get("author") || book.authors.some((author) => author.name.toLowerCase().includes(url.searchParams.get("author").toLowerCase()))) &&
          url.searchParams.getAll("tag").every((tag) => book.tags.some((item) => item.name === tag)));
        if (url.searchParams.get("exclude_owned") === "true") items = items.filter((book) => !state.saved.some((item) => item.book_id === book.id && item.status === "owned"));
        if (url.searchParams.get("shelf_status")) items = items.filter((book) => state.saved.some((item) => item.book_id === book.id && item.status === url.searchParams.get("shelf_status")));
        if (state.preferenceRanking && state.preferences.some(item => item.tag_id === 3)) items.sort((a, b) => Number(b.id === 3) - Number(a.id === 3));
        const size = Number(url.searchParams.get("size") || 20);
        const pageNumber = Number(url.searchParams.get("page") || 1);
        return reply(200, { items: items.slice((pageNumber - 1) * size, pageNumber * size), total: items.length, page: pageNumber, size });
      }
      if (/^\/books\/\d+$/.test(path)) {
        if (state.holdBook) await state.holdBook;
        if (state.bookFailure) return reply(state.bookFailure, { detail: "Synthetic delayed book failure" });
        const book = books.find((item) => item.id === Number(path.split("/")[2]));
        return book ? reply(200, book) : reply(404, { detail: "Book not found" });
      }
      if (path.startsWith("/autocomplete/")) {
        const values = path.endsWith("/authors") ? books.flatMap((book) => book.authors) : books.flatMap((book) => book.tags);
        if (path === "/autocomplete/tags/batch") return reply(200, [...new Map(values.map(item => [item.id, item])).values()].filter(item => url.searchParams.getAll("name").includes(item.name)));
        return reply(200, [...new Map(values.map((item) => [item.id, item])).values()].filter((item) => item.name.includes(url.searchParams.get("q"))));
      }
      if (/^\/(books|me\/library)\/\d+\/description$/.test(path) || /^\/me\/library-imports\/[^/]+\/enrichment$/.test(path)) return route.fulfill({ status: 404, json: { detail: "Not found" } });
      if (path === "/me/profile") return route.fulfill({ status: 200, json: { display_name: null, bio: null, initials: "R", handle: null, profile_public: false, show_prompt: false, reading_since: 2026 } });
      if (path === "/me/stats") return route.fulfill({ status: 200, json: { year: 2026, books_finished: 0, pages_read: 0, by_month: Array(12).fill(0), top_genres: [], biggest_month: null } });
      if (path === "/me/lists") return route.fulfill({ status: 200, json: [] });
      // An older service has no reading library: the requests a returning reader's page starts early (api/earlyStart.js) are simply refused.
      if (path === "/me/library" || path === "/me/library/lookup" || path === "/me/home" || /^\/me\/library\/\d+\/reading$/.test(path)) return route.fulfill({ status: 404, json: { detail: "Not found" } });
      // A book page asks for the author's other books (More by); these fixtures have none.
      if (/^\/authors\/\d+\/books$/.test(path)) return route.fulfill({ status: 200, json: { items: [], total: 0, page: 1, size: 24, pages: 1 } });
      if (path === "/me/loans" && route.request().method() === "GET") return route.fulfill({ status: 200, json: { items: [] } }); // My Books and Home ask for open loans; none here
      if (path === "/me/clubs") return route.fulfill({ status: 200, json: { items: [] } });
      state.errors.push(`Unhandled API request: ${method} ${path}`);
      return reply(500, { detail: "Unhandled test route" });
    });
    await installGenres(page, state, { batch: false });
    await runFixture(state);
    expect(state.errors).toEqual([]);
  },
});

for (const rejected of [false, true]) test(`M6 invalid reset can request a new link without reloading; rejected=${rejected}`, async ({ page, app }) => {
  app.authenticated = false;
  await page.goto(rejected ? "/reset-password#token=invalid" : "/reset-password");
  if (rejected) {
    await page.getByLabel("New password").fill("Synthetic-recovery-password");
    await page.getByRole("button", { name: "Reset password", exact: true }).click();
  }
  await expect(page.getByRole("heading", { name: "This link is no longer valid.", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Send a new link", exact: true }).click();
  await expect(page.getByLabel("Email address", { exact: true })).toBeVisible();
  await page.getByLabel("Email address", { exact: true }).fill("synthetic-recovery@example.com");
  await page.getByRole("button", { name: "Send reset link", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox.", exact: true })).toBeVisible();
});

test("M6 recovery preserves safe save/discovery intent but not token parameters", async ({ page, app }) => {
  app.authenticated = false; app.saved = [];
  const params = new URLSearchParams({ bookId: "1", save: "want", returnTo: `/book/1?from=${encodeURIComponent("/browse?tag=fantasy")}`, token: "never-copy-this" });
  await page.goto(`/login?${params}`);
  await page.getByRole("link", { name: "Forgot password?", exact: true }).click();
  expect(new URL(page.url()).searchParams.get("bookId")).toBe("1");
  expect(new URL(page.url()).searchParams.has("token")).toBe(false);
  await page.getByLabel("Email address", { exact: true }).fill("synthetic-recovery@example.com");
  await page.getByRole("button", { name: "Send reset link", exact: true }).click();
  await page.getByRole("link", { name: "Back to sign in", exact: true }).click();
  // The recovery page keeps its own Email field until the sign-in page replaces it: fill only once the sign-in page is the one showing.
  await expect(page.getByRole("heading", { name: "Welcome back.", level: 1 })).toBeVisible();
  await page.getByLabel("Email address", { exact: true }).fill("synthetic-recovery@example.com");
  await page.getByLabel("Password", { exact: true }).fill("Synthetic-login-password");
  await expect(page.getByLabel("Email address", { exact: true })).toHaveValue("synthetic-recovery@example.com");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove Test-only Fantasy from Want to read", exact: true })).toBeEnabled();
  await expect(page.getByRole("link", { name: "Back", exact: true })).toHaveAttribute("href", "/browse?tag=fantasy");
  expect(app.requests.filter(request => request.path === "/books/1/status" && request.method === "POST")).toHaveLength(1);
});

test("M6 late preference save cannot replace the page the reader navigated to", async ({ page, app }) => {
  let release;
  app.holdPreferenceSave = new Promise(resolve => { release = resolve; });
  await page.goto("/preferences");
  await page.getByLabel("Mystery & crime", { exact: true }).check();
  const completed = page.waitForResponse(response => new URL(response.url()).pathname.endsWith("/me/preferences") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Save genres", exact: true }).click();
  await expect.poll(() => app.requests.some(request => request.path === "/me/preferences" && request.method === "POST")).toBe(true);
  await page.getByRole("link", { name: "My Books", exact: true }).first().click();
  await expect(page).toHaveURL(/\/my-books$/);
  release();
  await (await completed).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page).toHaveURL(/\/my-books$/);
  expect(app.preferences.some(preference => preference.tag_id === 3)).toBe(true);
});

for (const changeAccount of [false, true]) test(`M6 departed preference save invalidates only its own session; account changed=${changeAccount}`, async ({ page, app }) => {
  let release;
  app.preferenceRanking = true;
  app.holdPreferenceSave = new Promise(resolve => { release = resolve; });
  try {
    await page.goto("/preferences");
    await page.getByLabel("Mystery & crime", { exact: true }).check();
    const completed = page.waitForResponse(response => response.url().endsWith("/me/preferences") && response.request().method() === "POST");
    await page.getByRole("button", { name: "Save genres", exact: true }).click();
    await expect.poll(() => app.requests.some(request => request.path === "/me/preferences" && request.method === "POST")).toBe(true);
    if (changeAccount) {
      app.authenticated = false;
      await page.evaluate(() => window.dispatchEvent(new Event("bookvane:session-expired")));
      await expect(page).toHaveURL(/\/login\?/);
      await page.getByLabel("Email address", { exact: true }).fill("different-reader@example.com");
      await page.getByLabel("Password", { exact: true }).fill("Synthetic-login-password");
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(page).toHaveURL(/\/preferences$/);
    }
    await page.getByRole("link", { name: "Discover", exact: true }).first().click();
    await expect(page.locator(".bvb-card--tile h3").first()).toHaveText("Test-only Fantasy");
    const before = app.requests.filter(request => request.path === "/books").length;
    release(); await (await completed).finished();
    await expect(page).toHaveURL(/\/browse$/);
    if (changeAccount) {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      expect(app.requests.filter(request => request.path === "/books")).toHaveLength(before);
      await expect(page.locator(".bvb-card--tile h3").first()).toHaveText("Test-only Fantasy");
    } else {
      await expect.poll(() => app.requests.filter(request => request.path === "/books").length).toBeGreaterThan(before);
      await expect(page.locator(".bvb-card--tile h3").first()).toHaveText("Test-only Mystery");
    }
    await expect(page.getByText("Your favourite genres are saved.", { exact: true })).toHaveCount(0);
  } finally { release(); }
});

for (const status of [404, 503]) for (const keyboard of [false, true]) for (const retryFailure of [false, true]) for (const moveFocus of [false, true]) test(`M6 book error and retry respect subsequent focus (opened from a card); status=${status}; keyboard=${keyboard}; retryFailure=${retryFailure}; moveFocus=${moveFocus}`, async ({ page, app }) => {
  let release;
  app.bookFailure = status;
  app.holdBook = new Promise(resolve => { release = resolve; });
  try {
    await page.goto("/browse?view=all");
    await page.getByRole("link", { name: "Test-only Fantasy", exact: true }).first().focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Test-only Fantasy", exact: true })).toBeFocused();
    release();
    await expect(page.getByRole("heading", { name: status === 404 ? "This book couldn’t be found." : "This book couldn’t load.", exact: true })).toBeFocused();
    app.bookFailure = retryFailure ? status : 0;
    app.holdBook = new Promise(resolve => { release = resolve; });
    const retry = page.getByRole("button", { name: "Try again", exact: true });
    if (keyboard) { await retry.focus(); await page.keyboard.press("Enter"); }
    else await retry.click();
    await expect(page.getByRole("heading", { name: "Test-only Fantasy", exact: true })).toBeFocused();
    const back = page.getByRole("link", { name: "Back", exact: true });
    if (moveFocus) await back.focus();
    release();
    const finalHeading = page.getByRole("heading", { name: retryFailure ? status === 404 ? "This book couldn’t be found." : "This book couldn’t load." : "Test-only Fantasy", exact: true });
    await expect(finalHeading).toBeVisible();
    if (moveFocus) await expect(back).toBeFocused();
    else await expect(finalHeading).toBeFocused();
  } finally { release(); }
});

for (const moveFocus of [false, true]) test(`M6 delayed book focus preserves keyboard intent; moved focus=${moveFocus}`, async ({ page, app }) => {
  let release;
  app.holdBook = new Promise(resolve => { release = resolve; });
  await page.goto("/browse?view=all");
  await page.getByRole("link", { name: "Test-only Fantasy", exact: true }).first().focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Test-only Fantasy", exact: true })).toBeFocused();
  if (moveFocus) await page.getByRole("link", { name: "Back", exact: true }).focus();
  release();
  await expect(page.getByRole("heading", { name: "Test-only Fantasy", exact: true })).toBeVisible();
  if (moveFocus) await expect(page.getByRole("link", { name: "Back", exact: true })).toBeFocused();
  else await expect(page.getByRole("heading", { name: "Test-only Fantasy", exact: true })).toBeFocused();
});

test("M6 discovery reflects committed shelf writes: the Want to read mark on a card", async ({ page, app }) => {
  // Discover cards carry only the Want to read mark (refresh F, mock 6, approved 6 Dec 2026); book 1 starts on Want to read.
  // (The Want-only and hide-owned filters were dropped in the Discover redesign, approved by Michael 10 Dec; the write itself is unchanged.)
  await page.goto("/browse?view=all");
  await page.getByRole("button", { name: "Want to read: Test-only Fantasy", exact: true }).click();
  await expect.poll(() => app.saved.find(entry => entry.book_id === 1)?.status ?? null).not.toBe("want");
  await expect(page.getByRole("button", { name: "Want to read: Test-only Fantasy", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("link", { name: "Test-only Fantasy", exact: true })).toHaveCount(1);
});

test("failed preference load cannot overwrite saved preferences; retry restores them", async ({ page, app }) => {
  app.preferencesFailures = 1;
  await page.goto("/preferences");
  await expect(page.getByRole("heading", { name: "Your preferences couldn’t load." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save genres" })).toHaveCount(0);
  expect(app.requests.filter((request) => request.path === "/me/preferences" && request.method === "POST")).toHaveLength(0);
  expect(app.preferences[0].source_text).toBe("Keep this note");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByLabel("Fantasy", { exact: true })).toBeChecked();
  await page.getByRole("button", { name: "Save genres" }).click();
  await expect(page).toHaveURL(/\/browse$/);
  expect(app.preferences[0].tag_id).toBe(1);
});

test("malformed preferences are not treated as an empty saved preference list", async ({ page, app }) => {
  app.malformedPreferences = true;
  await page.goto("/preferences");
  await expect(page.getByRole("heading", { name: "Your preferences couldn’t load." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save genres" })).toHaveCount(0);
});

test("failed preference save preserves edits and can be retried", async ({ page, app }) => {
  await page.goto("/preferences");
  await page.getByLabel("Mystery & crime", { exact: true }).check();
  app.mutationFails = true;
  await page.getByRole("button", { name: "Save genres" }).click();
  await expect(page.getByRole("alert")).toContainText("Your choices are still here");
  await expect(page.getByLabel("Mystery & crime", { exact: true })).toBeChecked();
  expect(app.preferences[0].source_text).toBe("Keep this note");
  app.mutationFails = false;
  await page.getByRole("button", { name: "Save genres" }).click();
  await expect(page).toHaveURL(/\/browse$/);
  expect(app.preferences[0].source_text).toBe("Keep this note");
  expect(app.preferences.map(item => item.tag_id)).toContain(3);
});

test("explicitly clearing loaded preferences still works", async ({ page, app }) => {
  await page.goto("/preferences");
  await page.getByLabel("Fantasy", { exact: true }).uncheck();
  await page.getByRole("button", { name: "Save genres" }).click();
  await expect(page).toHaveURL(/\/browse$/);
  expect(app.preferences).toEqual([]);
});

test("Want to Own to removed updates both shelves immediately and persists on reload", async ({ page, app }) => {
  await page.goto("/my-books");
  await expect(page.locator(".bv-book-card")).toHaveCount(1);
  await page.getByRole("button", { name: "Add Test-only Fantasy to Owned" }).click();
  await expect(page.locator(".bv-book-card")).toHaveCount(0);
  await page.getByRole("tab", { name: /^Own/ }).click();
  await expect(page.locator(".bv-book-card")).toHaveCount(1);
  await page.reload();
  await expect(page.locator(".bv-book-card")).toHaveCount(1);
  await page.getByRole("button", { name: "Remove Test-only Fantasy from Owned" }).click();
  await expect(page.locator(".bv-book-card")).toHaveCount(0);
  await page.getByRole("tab", { name: /^Want/ }).click();
  await expect(page.locator(".bv-book-card")).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".bv-book-card")).toHaveCount(0);
  expect(app.saved).toEqual([]);
});

test("a failed status write does not move or remove the saved book", async ({ page, app }) => {
  await page.goto("/my-books");
  await expect(page.locator(".bv-book-card")).toHaveCount(1);
  app.mutationFails = true;
  await page.getByRole("button", { name: "Add Test-only Fantasy to Owned" }).click();
  await expect(page.getByRole("alert")).toContainText("couldn’t be saved");
  await expect(page.locator(".bv-book-card")).toHaveCount(1);
  expect(app.saved[0].status).toBe("want");
});

test("failed shelf load offers retry instead of claiming the library is empty", async ({ page, app }) => {
  app.shelfFailures = 1;
  await page.goto("/my-books");
  await expect(page.getByRole("heading", { name: "Your library couldn’t load." })).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).first().click();
  await expect(page.locator(".bv-book-card")).toHaveCount(1);
  expect(app.requests.filter((request) => request.path === "/me/books")).toHaveLength(2);
});

test("status buttons wait for saved statuses and prevent overwriting an unknown shelf state", async ({ page, app }) => {
  let release;
  app.holdShelves = new Promise((resolve) => { release = resolve; });
  await page.goto("/book/1");
  await expect(page.getByRole("button", { name: "Add Test-only Fantasy to Owned" })).toBeDisabled();
  release();
  await expect(page.getByRole("button", { name: "Remove Test-only Fantasy from Want to read" })).toBeEnabled();
});

test("changing status in details is reflected when navigating to My Books", async ({ page, app }) => {
  await page.goto("/book/1");
  await page.getByRole("button", { name: "Add Test-only Fantasy to Owned" }).click();
  await expect(page.getByRole("button", { name: "Remove Test-only Fantasy from Owned" })).toBeEnabled();
  await page.getByRole("navigation", { name: "Main navigation", exact: true }).getByRole("link", { name: "My Books", exact: true }).click();
  await expect(page.locator(".bv-book-card")).toHaveCount(0);
  await page.getByRole("tab", { name: /^Own/ }).click();
  await expect(page.locator(".bv-book-card")).toHaveCount(1);
  expect(app.requests.filter((request) => request.path === "/me/books")).toHaveLength(1);
});

test("category search, tag removal, reset and browser back follow current controls", async ({ page, app }) => {
  await page.goto("/browse?tag=fantasy");
  await expect(page.locator(".bvb-card--tile")).toHaveCount(1);
  await page.getByRole("tab", { name: "All", exact: true }).click();
  const field = page.getByRole("combobox", { name: "Search books by title or author" });
  await field.fill("Mystery");
  await field.press("Enter");
  await expect(page).toHaveURL(/book=Mystery/);
  await expect(page.locator(".bvb-card--tile h3")).toHaveText(["Test-only Mystery"]);
  const request = app.requests.filter((item) => item.path === "/books").at(-1);
  expect(request.query.get("book")).toBe("Mystery");
  expect(request.query.getAll("tag")).toEqual([]);
  await field.fill("");
  await field.press("Enter");
  await expect(page).toHaveURL(/\/browse$/);
  await expect(page.getByRole("heading", { name: "Discover", level: 1 })).toBeVisible();
  await page.goBack();
  // Check the history step first, so a failure says whether Back landed on the wrong entry or the field didn't follow the URL.
  await expect(page).toHaveURL(/book=Mystery/);
  await expect(page.getByRole("combobox", { name: "Search books by title or author" })).toHaveValue("Mystery");
  await expect(page.locator(".bvb-card--tile h3")).toHaveText(["Test-only Mystery"]);
});

test("an author's name typed in the one search field updates a category URL", async ({ page, app }) => {
  await page.goto("/browse?tag=fantasy");
  await page.getByRole("tab", { name: "All", exact: true }).click();
  const field = page.getByRole("combobox", { name: "Search books by title or author" });
  await field.fill("Another Author");
  await field.press("Enter");
  await expect(page.locator(".bvb-card--tile h3")).toHaveText(["Test-only Science Fiction"]);
  expect(app.requests.filter((item) => item.path === "/books").at(-1).query.get("book")).toBe("Another Author");
});

test("science-fiction genre links and discovery requests use the actual catalogue tag", async ({ page, app }) => {
  await page.goto("/browse?view=all");   // the genre links moved from the landing to the Discover tabs
  await page.getByRole("tablist", { name: "Genres" }).getByRole("tab", { name: /^Science fiction/ }).click();
  await expect(page).toHaveURL(/tag=science_fiction/);
  await expect(page.locator(".bvb-card--tile h3")).toHaveText(["Test-only Science Fiction"]);
  await page.getByRole("navigation", { name: "Main navigation", exact: true }).getByRole("link", { name: "Discover", exact: true }).click();
  await expect(page.locator(".bvb-card--tile")).toHaveCount(3);
  expect(app.requests.some((request) => request.query.get("tag") === "science fiction")).toBe(false);
});

test("signed-out phone visitors can reach sign in and registration directly from the landing", async ({ page, app }) => {
  app.authenticated = false;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.getByRole("navigation", { name: "Mobile navigation" })).toHaveCount(0);
  await expect(page.getByRole("banner").getByRole("link", { name: "Sign in", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Bring your library over", exact: true }).click();
  await expect(page).toHaveURL(/\/switch$/);                                   // the library door opens the page about moving over
  await page.getByRole("link", { name: "Start your import" }).first().click();
  await expect(page).toHaveURL(/\/register[?]src=switch&returnTo=%2Fmy-books%2Fimport$/);
  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/login[?]src=switch&returnTo=%2Fmy-books%2Fimport$/);
});

test("registration, onboarding, logout and protected routes remain connected", async ({ page, app }) => {
  app.authenticated = false;
  await page.goto("/register");
  await page.getByLabel("Email address", { exact: true }).fill("browser-test@example.invalid");
  await page.getByLabel("Password", { exact: true }).fill("Test-password-123");
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page).toHaveURL(/\/welcome$/);
  await page.goto("/onboarding");
  await expect(page).toHaveURL(/\/preferences$/);
  await page.getByRole("link", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(/\/welcome$/);
  await page.getByRole("link", { name: "Your profile", exact: true }).click();
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/my-books");
  await expect(page).toHaveURL(/\/login\?returnTo=/);
});

test("failed login displays an error and remains signed out", async ({ page, app }) => {
  app.authenticated = false;
  app.loginFails = true;
  await page.goto("/login");
  await page.getByLabel("Email address", { exact: true }).fill("browser-test@example.invalid");
  await page.getByLabel("Password", { exact: true }).fill("Test-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("That email and password don’t match. Try again or reset your password.");
  await expect(page).toHaveURL(/\/login$/);
});

test("expired access retries once after refresh and permanent expiry returns to login", async ({ page, app }) => {
  await page.goto("/book/1");
  await expect(page.getByRole("button", { name: "Remove Test-only Fantasy from Want to read" })).toBeEnabled();
  app.expireNext = true;
  await page.getByRole("button", { name: "Add Test-only Fantasy to Owned" }).click();
  await expect(page.getByRole("button", { name: "Remove Test-only Fantasy from Owned" })).toBeEnabled();
  expect(app.requests.filter((request) => request.path === "/auth/refresh")).toHaveLength(2);
  app.expireNext = true;
  app.refreshFails = true;
  await page.getByRole("button", { name: "Remove Test-only Fantasy from Owned" }).click();
  await page.goto("/my-books");
  await expect(page).toHaveURL(/\/login\?returnTo=/);
});

test("password recovery screens handle generic response, invalid link and single use", async ({ page, app }) => {
  app.authenticated = false;
  await page.goto("/forgot-password");
  await page.getByLabel("Email address", { exact: true }).fill("browser-test@example.invalid");
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByText(/If an account exists/)).toBeVisible();
  await page.goto("/reset-password#token=invalid");
  await page.getByLabel("New password").fill("Test-password-123");
  await page.getByRole("button", { name: "Reset password", exact: true }).click();
  await expect(page.getByRole("heading", { name: "This link is no longer valid." })).toBeVisible();
  await page.goto("/reset-password#token=browser-test-token");
  await page.getByLabel("New password").fill("Test-password-123");
  await page.getByRole("button", { name: "Reset password", exact: true }).click();
  await expect(page.getByText("Your password is updated. You can sign in again.")).toBeVisible();
  await expect(page).toHaveURL(/\/reset-password$/);
  await page.goto("/reset-password#token=browser-test-token");
  await page.getByLabel("New password").fill("Test-password-123");
  await page.getByRole("button", { name: "Reset password", exact: true }).click();
  await expect(page.getByRole("heading", { name: "This link is no longer valid." })).toBeVisible();
});

test("a late startup refresh failure cannot undo a successful login", async ({ page, app }) => {
  app.authenticated = false;
  let release;
  app.holdRefresh = new Promise((resolve) => { release = resolve; });
  await page.goto("/login");
  await expect.poll(() => app.requests.some((request) => request.path === "/auth/refresh")).toBe(true);
  await page.getByLabel("Email address", { exact: true }).fill("browser-test@example.invalid");
  await page.getByLabel("Password", { exact: true }).fill("Test-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Signing in…", exact: true })).toBeVisible();
  expect(app.requests.filter((request) => request.path === "/auth/login")).toHaveLength(0);
  const response = page.waitForResponse((result) => result.url().endsWith("/auth/refresh"));
  release();
  await response;
  await expect(page).toHaveURL(/\/my-books$/);
  await expect(page.getByRole("heading", { name: "My Books", exact: true })).toBeVisible();
});

test("a delayed existing-session refresh cannot overwrite cookies from a newer login", async ({ page, context, app }) => {
  app.emitCookies = true;
  let release;
  app.holdRefresh = new Promise((resolve) => { release = resolve; });
  await page.goto("/login");
  await expect.poll(() => app.requests.some((request) => request.path === "/auth/refresh")).toBe(true);
  await page.getByLabel("Email address", { exact: true }).fill("different-browser-test@example.invalid");
  await page.getByLabel("Password", { exact: true }).fill("Test-password-123");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Signing in…", exact: true })).toBeVisible();
  expect(app.requests.filter((request) => request.path === "/auth/login")).toHaveLength(0);
  const response = page.waitForResponse((result) => result.url().endsWith("/auth/refresh"));
  release();
  await response;
  await expect(page).toHaveURL(/\/my-books$/);
  await expect.poll(async () => (await context.cookies()).find((cookie) => cookie.name === "access_token")?.value).toBe("test-new-session");
});

test("search and missing-book failures show errors instead of crashing", async ({ page, app }) => {
  app.searchFails = true;
  await page.goto("/browse?view=all");
  await expect(page.getByRole("heading", { name: "The books couldn’t load." })).toBeVisible();
  await page.goto("/book/999");
  await expect(page.getByRole("heading", { name: "This book couldn’t be found." })).toBeVisible();
});

test("pagination renders different records and a new search returns to page one", async ({ page, app }) => {
  app.catalogue = Array.from({ length: 42 }, (_, index) => ({
    ...books[0], id: 100 + index, title: `Pagination-only record ${index + 1}`,
  }));
  await page.goto("/browse?view=all");
  await expect(page.locator(".bvb-card--tile")).toHaveCount(20);
  const firstPage = await page.locator(".bvb-card--tile h3").allTextContents();
  await page.getByRole("button", { name: /^Next/ }).click();
  await expect(page.locator(".bvb-card--tile h3").first()).toHaveText("Pagination-only record 21");
  const secondPage = await page.locator(".bvb-card--tile h3").allTextContents();
  expect(firstPage.some((title) => secondPage.includes(title))).toBe(false);
  const field = page.getByRole("combobox", { name: "Search books by title or author" });
  await field.fill("record 4");
  await field.press("Enter");
  await expect(page.locator(".bvb-card--tile")).toHaveCount(4);
  expect(app.requests.filter((request) => request.path === "/books").at(-1).query.get("page")).toBe("1");
});

test("ordinary authenticated discovery has bounded request counts and one shared library read", async ({ page, app }) => {
  await page.goto("/browse?view=all");
  await expect(page.locator(".bvb-card--tile")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Want to read: Test-only Fantasy" })).toBeEnabled();
  expect(app.requests.filter((request) => request.path === "/books").length).toBeLessThanOrEqual(10);
  expect(app.requests.filter((request) => request.path === "/me/books")).toHaveLength(1);
  expect(app.requests.filter((request) => request.path === "/auth/refresh")).toHaveLength(1);
});

test("shelf read failure blocks detail-page writes until retry succeeds", async ({ page, app }) => {
  app.shelfFailures = 1;
  await page.goto("/book/1");
  await expect(page.getByRole("alert")).toContainText("Your saved books couldn’t load");
  await expect(page.getByRole("button", { name: "Add Test-only Fantasy to Owned" })).toBeDisabled();
  expect(app.requests.some((request) => request.path.endsWith("/status"))).toBe(false);
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove Test-only Fantasy from Want to read" })).toBeEnabled();
});

test("foundations screenshots: landing, browse, book page, login", async ({ page, app }) => {
  test.skip(!shotsEnabled(), "set FOUNDATIONS_SHOTS=before or after to export screenshots");
  app.authenticated = false;
  await shootMatrix(page, "landing", async () => { await page.goto("/"); await expect(page.locator("h1")).toBeVisible(); await expect(page.locator(".bv-hero-covers .bv-cover").first()).toBeVisible(); });
  await shootMatrix(page, "browse", async () => { await page.goto("/browse?view=all"); await expect(page.locator(".bvb-card--tile").first()).toBeVisible(); });
  await shootMatrix(page, "login", async () => { await page.goto("/login"); await expect(page.locator("h1")).toBeVisible(); });
  app.authenticated = true;
  await shootMatrix(page, "book", async () => { await page.goto("/book/1"); await expect(page.locator("#bv-book-title")).toBeVisible(); });
});

test("Discover cards carry one save mark: Want to read on the cover, pressed when saved; no I own it on the card", async ({ page, app }) => {
  await page.goto("/browse?view=all");
  const cards = page.locator(".bvb-card--tile");
  await expect(cards.first()).toBeVisible();
  await expect(cards.first().locator(".bvb-mark")).toHaveCount(1);
  await expect(page.locator('.bvb-card--tile [data-shelf="owned"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Want to read: Test-only Fantasy", exact: true })).toHaveAttribute("aria-pressed", "true");
  const other = cards.filter({ hasNot: page.getByRole("link", { name: "Test-only Fantasy", exact: true }) }).first().locator(".bvb-mark");
  await expect(other).toHaveAttribute("aria-pressed", "false");
  const before = app.saved.length;
  await other.click();
  await expect.poll(() => app.saved.length).toBeGreaterThan(before);
  await expect(other).toHaveAttribute("aria-pressed", "true");
});
