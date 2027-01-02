import { test as base, expect } from "@playwright/test";
import { installGenres } from "./support/genres.js";

// Browser fixtures only. No hosted API, real accounts or production catalogue.
const books = Array.from({ length: 30 }, (_, index) => ({ id: index + 1,
  title: `Library fixture ${String(index + 1).padStart(2, "0")}`,
  authors: [{ id: 1, name: "Isolated test author" }], tags: [] }));
const row = (id, owned = false, wanted = true) => ({ id, book_id: id, book: books[id - 1],
  is_owned: owned, is_wanted: wanted, version: 1, reading_state: null,
  private_title: null, private_author: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" });

const test = base.extend({
  app: async ({ page, baseURL }, provide) => {
    const state = { entries: new Map([[1, row(1)]]), requests: [], errors: [], authenticated: true };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === "https://covers.openlibrary.org") return route.abort(); // cover art in the book snapshot; never a data request
      if (url.origin !== new URL(baseURL).origin) { state.errors.push("Unexpected external request"); return route.abort(); }
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length), method = request.method();
      const body = ["POST", "PUT", "PATCH"].includes(method) ? request.postDataJSON() : null;
      state.requests.push({ path, method, body, query: url.searchParams, account: state.account });
      const reply = (status, json) => route.fulfill({ status, json });
      if (path === "/auth/refresh") return reply(state.authenticated ? 200 : 401, {});
      if (path === "/auth/logout") { state.authenticated = false; return reply(200, {}); }
      if (path === "/auth/login") { state.authenticated = true; state.account = "B"; return reply(200, {}); }
      if (path === "/me/reading-capabilities") {
        if (state.capabilityFails) return reply(503, {});
        return reply(200, { enabled: !state.legacy, writable: !state.readOnly, contract_version: 1,
          features: { reading_actions: Boolean(state.readingActions), library_import: Boolean(state.libraryImport) } });
      }
      if (path === "/me/books") return reply(200, []);
      if (path === "/discover") {
        // Discover's shelves (T88 contract): the same books and the same per-account answers as /books, as one shelf.
        if (state.holdBooks) await state.holdBooks;
        const account = state.authenticated ? state.account : null;
        const held = state.accountFixtures && account === "A" && state.holdCatalogue;
        const status = held ? (state.lateCatalogueStatus || 200) : 200;
        if (held) { state.heldStarted = true; await held; }
        const items = !state.accountFixtures ? books : account === "A" ? [books[0]] : account === "B" ? [books[1]] : [];
        await reply(status, status === 200 ? { personal: Boolean(account), shelves: items.length ? [{ key: "for_you", items, query: { for_me: 1 } }] : [] } : { detail: "Old request failed" });
        if (held) state.heldCompleted = true;
        return;
      }
      if (path === "/books") {
        if (state.holdBooks) await state.holdBooks;
        if (!state.accountFixtures) return reply(200, { items: books, total: 30, page: 1, size: 30 });
        const account = state.authenticated ? state.account : null;
        const filtered = ["exclude_saved", "min_pages", "year_from"].some(name => url.searchParams.has(name));
        const held = account === "A" && state.holdCatalogue;
        const status = held ? (state.lateCatalogueStatus || 200) : 200;
        if (held) {
          state.heldStarted = true;
          await held;
        }
        const items = account === "A" ? [books[0]] : account === "B" ? (filtered ? [] : [books[1]]) : [];
        await reply(status, status === 200 ? { items, total: items.length, page: 1, size: 20 } : { detail: "Old request failed" });
        if (held) state.heldCompleted = true;
        return;
      }
      if (/^\/books\/\d+$/.test(path)) return reply(200, books[Number(path.split("/")[2]) - 1]);
      if (path === "/me/library/lookup") {
        if (state.holdLookup) await state.holdLookup;
        if (state.lookupFails) return reply(503, {});
        if (state.malformedLookup) return reply(200, { items: [] });
        return reply(200, { items: body.book_ids.map(id => { const entry = state.entries.get(id);
          return { book_id: id, entry_id: entry?.id ?? null, version: entry?.version ?? null,
            is_owned: entry?.is_owned ?? false, is_wanted: entry?.is_wanted ?? false, reading_state: null }; }) });
      }
      if (/^\/me\/library\/books\/\d+$/.test(path) && method === "PUT") {
        if (state.holdFlag) await state.holdFlag;
        if (state.flagFails) return reply(503, { detail: "Temporary failure" });
        const id = Number(path.split("/").at(-1));
        let entry = state.entries.get(id);
        if (state.conflictNext) { state.conflictNext = false; entry = { ...entry, version: entry.version + 1, is_wanted: false }; state.entries.set(id, entry); }
        if (entry && body.expected_version !== entry.version) return reply(409, { detail: { code: "entry_changed", message: "Your library changed on another page. Review its current state and try again.", current: entry } });
        entry = { ...(entry || row(id, false, false)), ...body, version: entry ? entry.version + 1 : 1 };
        // As the API does: an unsave that leaves nothing on the shelf (and no reading) removes the entry and says so.
        if (!entry.is_owned && !entry.is_wanted && !entry.reading_state) {
          state.entries.delete(id);
          return reply(200, { id: null, entry_id: null, book_id: id, is_owned: false, is_wanted: false, version: null, reading_state: null, removed: true });
        }
        state.entries.set(id, entry); return reply(200, entry);
      }
      const workspace = path.match(/^\/me\/library\/(\d+)\/reading$/);
      if (workspace) return reply(200, { entry: state.entries.get(Number(workspace[1])), current_attempt: state.attempt || null, editions: [] });
      if (/^\/me\/library\/\d+\/attempts$/.test(path)) return reply(200, { items: state.attempt ? [state.attempt] : [], next_cursor: !url.searchParams.has("cursor") ? state.historyNextCursor || null : null });
      if (path.startsWith("/me/reading-attempts/") && method === "PUT") {
        if (state.startConflict) return reply(409, { detail: { message: "Your library changed on another page." } });
        const entry = state.entries.get(body.entry_id);
        if (body.expected_version !== entry.version) return reply(409, { detail: { message: "Your library changed on another page." } });
        entry.version += 1; entry.reading_state = "reading"; entry.is_wanted = false;
        state.attempt = { id: path.split("/").at(-1), state: "reading", created_at: "2026-10-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z" };
        return reply(200, { entry, attempt: state.attempt });
      }
      if (path === "/me/library") {
        if (state.pageFails) return reply(503, {});
        const query = (url.searchParams.get("q") || "").toLowerCase(), facet = url.searchParams.get("facet");
        const sort = url.searchParams.get("sort") || "added", owned = url.searchParams.get("owned") === "true", limit = Number(url.searchParams.get("limit") || 25);
        const titleOf = entry => entry.book?.title || entry.private_title;
        let entries = [...state.entries.values()].sort((a, b) => b.id - a.id).filter(entry => titleOf(entry).toLowerCase().includes(query));
        if (owned) entries = entries.filter(entry => entry.is_owned);
        const subjects = url.searchParams.getAll("subject").map(Number);
        if (subjects.length) entries = entries.filter(entry => entry.book?.tags?.some(tag => subjects.includes(tag.id)));
        if (sort === "title") entries.sort((a, b) => titleOf(a).localeCompare(titleOf(b)));
        // The server's own order for "Date finished": newest finished_on first, entries without a date last.
        if (sort === "finished") entries = state.finishedOrder ? state.finishedOrder.map(id => state.entries.get(id)) : entries.sort((a, b) => (b.finished_on || "").localeCompare(a.finished_on || "") || b.id - a.id);
        const counts = { all: entries.length, owned: entries.filter(entry => entry.is_owned).length, want: entries.filter(entry => entry.is_wanted).length, ...Object.fromEntries(["reading", "paused", "finished", "dnf"].map(state => [state, entries.filter(entry => entry.reading_state === state).length])) };
        if (facet === "owned") entries = entries.filter(entry => entry.is_owned);
        if (facet === "want") entries = entries.filter(entry => entry.is_wanted);
        if (["reading", "paused", "finished", "dnf"].includes(facet)) entries = entries.filter(entry => entry.reading_state === facet);
        const offset = Number(url.searchParams.get("cursor") || 0);
        if (state.badCursor && offset) { state.badCursor = false; return reply(422, { detail: { code: "invalid_cursor", message: "Invalid library cursor. Return to the first page." } }); }
        return reply(200, { items: entries.slice(offset, offset + limit), counts, total: counts[facet] ?? entries.length,
          next_cursor: entries.length > offset + limit ? String(offset + limit) : null, facets: state.facets || {},
          index: ["title", "author"].includes(sort) ? Object.fromEntries([..."ABCDEFGHIJKLMNOPQRSTUVWXYZ#"].map(letter => [letter, entries.filter(entry => (/^[a-z]/i.test(titleOf(entry)) ? titleOf(entry)[0].toUpperCase() : "#") === letter).length])) : null });
      }
      if (route.request().method() === "GET" && /^\/me\/(home|library|library\/\d+\/reading)$/.test(path)) return route.fulfill({ status: 404, json: { detail: "Not found" } }); // account pages prefetched in the background, not part of this fixture
      if (/^\/(books|me\/library)\/\d+\/description$/.test(path) || /^\/me\/library-imports\/[^/]+\/enrichment$/.test(path)) return route.fulfill({ status: 404, json: { detail: "Not found" } });
      if (path === "/me/profile") return route.fulfill({ status: 200, json: { display_name: null, bio: null, initials: "R", handle: null, profile_public: false, show_prompt: false, reading_since: 2026 } });
      if (path === "/me/stats") return route.fulfill({ status: 200, json: { year: 2026, books_finished: 0, pages_read: 0, by_month: Array(12).fill(0), top_genres: [], biggest_month: null } });
      if (path === "/me/lists") return route.fulfill({ status: 200, json: [] });
      if (path === "/me/for-you") return reply(200, { items: [], has_preferences: false }); // asked for ahead from My Books (#394)
      if (path === "/me/up-next" || path === "/me/stats") return reply(404, { detail: "Not found" }); // Home's optional blocks: pins and the year at a glance
      // A book page asks for the author's other books (More by); these fixtures have none.
      if (/^\/authors\/\d+\/books$/.test(path)) return route.fulfill({ status: 200, json: { items: [], total: 0, page: 1, size: 24, pages: 1 } });
      if (path === "/health") return route.fulfill({ status: 200, json: { status: "ok" } }); // a returning reader's page wakes the database
      if (path === "/events") return route.fulfill({ status: 204, body: "" }); // the once-per-session visit count, sent only to signed-out visitors
      if (path === "/me/bookcase") return route.fulfill({ status: 200, json: { on: false, pinned: false, pins_left: 3 } });
      if (path === "/me/loans" && route.request().method() === "GET") return route.fulfill({ status: 200, json: { items: [] } }); // My Books and Home ask for open loans; none here
      if (path === "/me/clubs") return route.fulfill({ status: 200, json: { items: [] } });
      state.errors.push(`Unhandled request ${method} ${path}`); return reply(500, {});
    });
    await installGenres(page, state);
    await provide(state);
    expect(state.errors).toEqual([]);
  },
});

for (const failedSave of [false, true]) test(`M6 Start waits for a same-book Want save; failed save=${failedSave}`, async ({ page, app }) => {
  app.readingActions = true;
  app.entries.set(1, row(1, true, false));
  let release;
  app.holdFlag = new Promise(resolve => { release = resolve; });
  await page.goto("/book/1");
  await page.getByRole("button", { name: "Add Library fixture 01 to Want to read", exact: true }).click();
  await expect.poll(() => app.requests.filter(request => request.path === "/me/library/books/1" && request.method === "PUT").length).toBe(1);
  await page.getByRole("link", { name: "Open or start your reading", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Opening your reading…" })).toBeAttached();
  expect(app.requests.filter(request => request.path.startsWith("/me/reading-attempts/"))).toHaveLength(0);
  app.flagFails = failedSave;
  release();
  if (failedSave) {
    await expect(page.getByRole("heading", { name: "We couldn’t confirm your reading started.", exact: true })).toBeVisible();
    expect(app.requests.filter(request => request.path.startsWith("/me/reading-attempts/"))).toHaveLength(0);
    app.flagFails = false;
    await page.getByRole("button", { name: "Try again", exact: true }).click();
  }
  await expect(page).toHaveURL(/\/my-books\/1$/);
  expect(app.requests.filter(request => request.path.startsWith("/me/reading-attempts/") && request.method === "PUT")).toHaveLength(1);
  expect(app.entries.get(1).is_owned).toBe(true);
  expect(app.entries.get(1).is_wanted).toBe(false);
});

test("M6 genuine Start conflict has truthful copy and explicit idempotent retry", async ({ page, app }) => {
  app.readingActions = true;
  app.startConflict = true;
  await page.goto("/my-books/start/1");
  await expect(page.getByRole("heading", { name: "We couldn’t confirm your reading started.", exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("while we were starting this reading");
  await expect(page.getByRole("alert")).not.toContainText("another page");
  const first = app.requests.find(request => request.path.startsWith("/me/reading-attempts/") && request.method === "PUT");
  expect(app.attempt).toBeUndefined();
  app.startConflict = false;
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page).toHaveURL(/\/my-books\/1$/);
  const attempts = app.requests.filter(request => request.path.startsWith("/me/reading-attempts/") && request.method === "PUT");
  expect(attempts).toHaveLength(2);
  expect(attempts[1].path).toBe(first.path);
});

test("a signed-in reader on Discover asks for For you (for_me=1), not the guests' order", async ({ page, app }) => {
  await page.goto("/browse?view=all");
  await expect.poll(() => app.requests.filter(request => request.path === "/books" && !request.query.get("book")).length).toBeGreaterThan(0);
  const asked = app.requests.filter(request => request.path === "/books" && !request.query.get("book"));
  expect(asked.every(request => request.query.get("for_me") === "1" && request.query.get("sort") === null)).toBe(true);
});

test("V3 discovery batches visible state and never loads the complete shelf", async ({ page, app }) => {
  await page.goto("/browse?view=all");
  await expect(page.getByRole("button", { name: "Want to read: Library fixture 01", exact: true })).toBeEnabled();
  // The button can turn on from the snapshot cards a moment before the live results' one lookup is recorded: wait for it, then check it stayed one.
  const lookupsOf = () => app.requests.filter(request => request.path === "/me/library/lookup");
  await expect.poll(() => lookupsOf().length).toBe(1);
  await page.evaluate(() => new Promise(done => setTimeout(done, 300)));
  expect(app.requests.filter(request => request.path === "/me/books")).toHaveLength(0);
  const lookups = lookupsOf();
  expect(lookups).toHaveLength(1);
  expect(lookups[0].body.book_ids).toHaveLength(30);
});

test("snapshot cards wait for the live results before the saved-status lookup, so there is exactly one lookup", async ({ page, app }) => {
  let release;
  app.holdBooks = new Promise((resolve) => { release = resolve; });
  await page.goto("/browse?view=all");
  await expect(page.getByRole("heading", { name: "Books to explore" })).toBeAttached();
  await expect.poll(() => app.requests.some(request => request.path === "/me/reading-capabilities")).toBe(true);
  await page.evaluate(() => new Promise(done => setTimeout(done, 400))); // capabilities are in; the snapshot is still showing
  expect(app.requests.filter(request => request.path === "/me/library/lookup")).toHaveLength(0);
  release();
  await expect(page.getByRole("button", { name: "Want to read: Library fixture 01", exact: true })).toBeEnabled();
  const lookups = app.requests.filter(request => request.path === "/me/library/lookup");
  expect(lookups).toHaveLength(1);
  expect(lookups[0].body.book_ids).toHaveLength(30);
});

test("Own and Want coexist, removing one preserves the other and survives reload", async ({ page, app }) => {
  await page.goto("/book/1");
  await page.getByRole("button", { name: "I own it: Add Library fixture 01 to Owned", exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove Library fixture 01 from Want to read", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Remove Library fixture 01 from Owned", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Remove Library fixture 01 from Want to read", exact: true }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Remove Library fixture 01 from Owned", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Add Library fixture 01 to Want to read", exact: true })).toHaveAttribute("aria-pressed", "false");
  expect(app.entries.get(1).is_owned).toBe(true);
  expect(app.entries.get(1).is_wanted).toBe(false);
  expect(app.requests.some(request => request.path.endsWith("/status"))).toBe(false);
});

test("a slow save shows on the clicked button only, says Still saving after 3 s, then stops with an error and re-checks", async ({ page, app }) => {
  await page.clock.install();
  app.holdFlag = new Promise(() => {});
  await page.goto("/book/1");
  await page.getByRole("button", { name: "I own it: Add Library fixture 01 to Owned", exact: true }).click();
  const owned = page.locator('[data-shelf="owned"]'), want = page.locator('[data-shelf="want"]');
  await expect(owned).toHaveText("Saving…");
  await expect(want).toHaveText("Want to read");
  await expect(want).toBeDisabled();
  await page.clock.fastForward(3100);
  await expect(owned).toHaveText("Still saving…");
  const lookupsBefore = app.requests.filter(request => request.path === "/me/library/lookup").length;
  app.holdFlag = null;
  await page.clock.fastForward(12_500);
  await expect(page.getByRole("alert")).toContainText("Saving took too long. Please try again.");
  await expect(owned).toHaveText("I own it");
  await expect(owned).toBeEnabled();
  await expect.poll(() => app.requests.filter(request => request.path === "/me/library/lookup").length).toBeGreaterThan(lookupsBefore);
  await owned.click();
  await expect(page.getByRole("button", { name: "Remove Library fixture 01 from Owned", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("failed and malformed lookups block writes and offer a real retry", async ({ page, app }) => {
  app.malformedLookup = true;
  await page.goto("/book/1");
  await expect(page.getByRole("button", { name: "I own it: Add Library fixture 01 to Owned", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Try saved status again" })).toBeVisible();
  app.malformedLookup = false;
  await page.getByRole("button", { name: "Try saved status again" }).click();
  await expect(page.getByRole("button", { name: "I own it: Add Library fixture 01 to Owned", exact: true })).toBeEnabled();
  expect(app.requests.filter(request => request.method === "PUT")).toHaveLength(0);
});

test("a stale update shows current state without overwriting it", async ({ page, app }) => {
  app.conflictNext = true;
  await page.goto("/book/1");
  await page.getByRole("button", { name: "I own it: Add Library fixture 01 to Owned", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("changed on another page");
  expect(app.entries.get(1).is_owned).toBe(false);
  await expect(page.getByRole("button", { name: "Add Library fixture 01 to Want to read", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "I own it: Add Library fixture 01 to Owned", exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove Library fixture 01 from Owned", exact: true })).toBeVisible();
});

test("large library: paging as you scroll, search and Owned use bounded server queries", async ({ page, app }) => {
  app.entries = new Map(books.map(book => [book.id, row(book.id, true, true)]));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/my-books");
  await expect(page.getByRole("heading", { name: "My Books", exact: true })).toBeVisible();
  await expect(page.locator(".bvb-card--tile")).toHaveCount(24);
  await expect(page.getByText("Showing 24 of 30", { exact: true })).toBeVisible();
  await page.locator(".bv-mybooks-end").scrollIntoViewIfNeeded();
  await expect(page.locator(".bvb-card--tile")).toHaveCount(30);
  await expect(page.getByText("Showing 30 of 30", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Show more", exact: true })).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Search your library" }).fill("fixture 01");
  await page.getByRole("searchbox", { name: "Search your library" }).press("Enter");
  await expect(page.locator(".bvb-card--tile")).toHaveCount(1);
  await page.getByRole("tab", { name: /^Owned/ }).click();
  await expect(page.locator(".bvb-card--tile")).toHaveCount(1);
  await expect(page).toHaveURL(/owned=1/);
  expect(app.requests.filter(r => r.path === "/me/library" && r.query.get("limit") !== "1").every(r => r.query.get("limit") === "24")).toBe(true);
  expect(app.requests.some(request => request.path === "/me/books")).toBe(false);
});

test("capability failure stays gated instead of falling back to unsafe legacy writes", async ({ page, app }) => {
  app.capabilityFails = true;
  await page.goto("/my-books");
  await expect(page.getByRole("heading", { name: "Your library couldn’t load." })).toBeVisible();
  expect(app.requests.filter(request => request.path === "/me/books")).toHaveLength(0);
  app.capabilityFails = false;
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page.getByRole("searchbox", { name: "Search your library" })).toBeVisible();
});

test("pilot library stays usable on a phone in both themes", async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/my-books");
  await expect(page.getByRole("searchbox", { name: "Search your library" })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "Search your library" })).toHaveCSS("border-top-width", "1px");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.locator(".bvb-card--tile")).toHaveCount(1);
  await page.screenshot({ path: "../backend/.v3-test-runtime/m1-library-phone-final.png", fullPage: true });
  await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "You", exact: true }).click();
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Dark" }).click({ force: true });
  await expect(page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Dark" })).toBeChecked();
  await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "My Books", exact: true }).click();
  await expect(page.getByRole("searchbox", { name: "Search your library" })).toBeVisible();
  await expect(page.locator(".bvb-card--tile")).toHaveCount(1);
  await page.screenshot({ path: "../backend/.v3-test-runtime/m1-library-phone-dark.png", fullPage: true });
  expect(app.requests.some(request => request.path === "/me/books")).toBe(false);
});

test("disabling writes preserves the richer library in read-only mode", async ({ page, app }) => {
  app.readOnly = true;
  app.entries.set(1, row(1, true, true));
  await page.goto("/my-books");
  await expect(page.getByRole("status").filter({ hasText: "Your library is available to read. Changes are temporarily paused." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove Library fixture 01 from Owned", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Remove Library fixture 01 from Want to read", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(app.requests.some(request => request.path.endsWith("/status") || request.method === "PUT")).toBe(false);
});

async function expireAndSignInAsB(page, app, returnTo, protectedPage = false) {
  app.authenticated = false;
  await page.evaluate(() => window.dispatchEvent(new Event("bookvane:session-expired")));
  if (!protectedPage) await page.getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "Welcome back.", exact: true })).toBeVisible();
  // Keep this entirely within the SPA: a full navigation would clear the
  // module-level request map and conceal the account-switching defect.
  if (returnTo) await page.evaluate(path => {
    window.history.replaceState(null, "", `/login?returnTo=${encodeURIComponent(path)}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, returnTo);
  if (returnTo) await expect(page.getByRole("link", { name: "Create an account", exact: true })).toHaveAttribute("href", `/register?${new URLSearchParams({ returnTo })}`);
  await page.getByLabel("Email address", { exact: true }).fill("b@example.com");
  await page.getByLabel("Password", { exact: true }).fill("synthetic-password");
  await expect(page.getByLabel("Email address", { exact: true })).toHaveValue("b@example.com");
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("synthetic-password");
  const signedIn = page.waitForResponse(response => response.url().endsWith("/auth/login") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await signedIn;
}

for (const legacy of [true, false]) {
  // (The Want/Owned-only and hide-owned filters were dropped in the Discover redesign, approved by Michael 10 Dec; the same isolation is checked with the new filters.)
  for (const filter of ["exclude_saved=true", "min_pages=60&max_pages=220", "year_from=2023"]) {
    for (const lateStatus of [200, 503, 401]) {
      test(`session isolation: ${legacy ? "V2" : "V3"}, ${filter}, late ${lateStatus}`, async ({ page, app }) => {
        Object.assign(app, { legacy, accountFixtures: true, account: "A", lateCatalogueStatus: lateStatus });
        let release;
        app.holdCatalogue = new Promise(resolve => { release = resolve; });
        try {
          await page.goto(`/browse?${filter}`);
          await expect.poll(() => app.heldStarted).toBe(true);
          await expireAndSignInAsB(page, app, `/browse?${filter}`);
          // B must finish its OWN request before A is allowed to complete.
          await expect.poll(() => app.requests.filter(r => r.path === "/books" && r.account === "B" && r.query.toString().includes(filter)).length).toBe(1);
          await expect(page.getByRole("heading", { name: "No books found.", exact: true })).toBeVisible();
          release();
          await expect.poll(() => app.heldCompleted).toBe(true);
          // Settle React callbacks from both a late success and a late failure.
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          await expect(page.getByRole("heading", { name: "No books found.", exact: true })).toBeVisible();
          await expect(page.getByRole("link", { name: "Your profile", exact: true })).toBeVisible();
          await expect(page.locator(".bvb-card--tile")).toHaveCount(0);
          // A departed session's 401 must not rotate B's cookies or replay its
          // operation using B's identity, even for an otherwise safe read.
          expect(app.requests.filter(r => r.path === "/auth/refresh")).toHaveLength(1);
          expect(app.requests.filter(r => r.path === "/books" && r.account === "B" && r.query.toString().includes(filter))).toHaveLength(1);
        } finally { release(); }
      });
    }
  }

  test(`Discover isolates pending personalized results across ${legacy ? "V2" : "V3"} sessions`, async ({ page, app }) => {
    Object.assign(app, { legacy, accountFixtures: true, account: "A" });
    let release;
    app.holdCatalogue = new Promise(resolve => { release = resolve; });
    try {
      await page.goto("/browse?view=all");   // the landing no longer loads books; Discover keeps the same per-session scope
      await expect.poll(() => app.heldStarted).toBe(true);
      await expireAndSignInAsB(page, app, "/browse");
      await expect.poll(() => app.requests.filter(r => r.path === "/discover" && r.account === "B").length).toBe(1);
      await expect(page.locator(".bvb-card--tile")).toHaveCount(1);
      release();
      await expect.poll(() => app.heldCompleted).toBe(true);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await expect(page.locator(".bvb-card--tile")).toContainText("Library fixture 02");
      await expect(page.locator(".bvb-card--tile")).not.toContainText("Library fixture 01");
    } finally { release(); }
  });
}

test("filter chips hand focus on, the badge reads aloud, and N of M shows on a fresh filtered load", async ({ page, app }) => {
  app.entries = new Map(books.slice(0, 6).map(book => [book.id, row(book.id, book.id % 2 === 0, true)]));
  await page.goto("/my-books?q=fixture%2001");
  await expect(page.getByText("1 of 6 books", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Sort and filters", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/my-books?length=short&label=Imported");
  await expect(page.getByRole("button", { name: "Sort and filters (2 active)" })).toBeVisible();
  await page.getByRole("button", { name: "Remove Short" }).click();
  await expect(page.getByRole("button", { name: "Remove Import: Imported" })).toBeFocused();
  await page.getByRole("button", { name: "Remove Import: Imported" }).click();
  await expect(page.getByRole("heading", { name: "Your books" })).toBeFocused();
});

test("on a phone the Sort and filters button says how many are active", async ({ page, app }) => {
  app.entries = new Map(books.slice(0, 3).map(book => [book.id, row(book.id)]));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/my-books?has=1&length=short");
  await expect(page.getByRole("button", { name: "Sort and filters (1 active)" })).toBeVisible();
});

test("coming back from a book restores how far paging had got", async ({ page, app }) => {
  app.entries = new Map(books.map(book => [book.id, row(book.id)]));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/my-books");
  await page.locator(".bv-mybooks-end").scrollIntoViewIfNeeded();
  await expect(page.locator(".bvb-card--tile")).toHaveCount(30);
  await page.locator(".bvb-card--tile h3 a").nth(27).click();
  await expect(page).not.toHaveURL(/\/my-books$/);
  // Back may restore from the cache with no request at all, or reload; either way the reader must still see all 30 once every request has
  // settled. A reload that asked for one page (24) would drop the list back to 24 here.
  await page.goBack();
  await expect(page.locator(".bvb-card--tile")).toHaveCount(30);
  await page.waitForLoadState("networkidle");
  await expect(page.locator(".bvb-card--tile")).toHaveCount(30);
});

test("the Covers / List choice is remembered on this device", async ({ page, app }) => {
  app.entries = new Map(books.slice(0, 5).map(book => [book.id, row(book.id)]));
  await page.goto("/my-books");
  await expect(page.locator(".bvb-card--tile")).toHaveCount(5);
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "List" }).click();
  await expect(page.locator(".bv-mybooks-list .bvb-row")).toHaveCount(5);
  await expect(page.locator(".bvb-card--tile")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("bookvane-library-view"))).toBe("list");
  await page.reload();
  await expect(page.locator(".bv-mybooks-list .bvb-row")).toHaveCount(5);
  await expect(page.getByRole("group", { name: "View" }).getByRole("button", { name: "List" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Covers" }).click();
  await expect(page.locator(".bvb-card--tile")).toHaveCount(5);
});

test("the list view works with storage blocked", async ({ page, app }) => {
  await page.addInitScript(() => { Storage.prototype.getItem = () => { throw new DOMException("Blocked", "SecurityError"); }; Storage.prototype.setItem = () => { throw new DOMException("Blocked", "SecurityError"); }; });
  app.entries = new Map(books.slice(0, 3).map(book => [book.id, row(book.id)]));
  await page.goto("/my-books");
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "List" }).click();
  await expect(page.locator(".bv-mybooks-list .bvb-row")).toHaveCount(3);
});

test("the A–Z index groups the list by letter and jumps, loading more pages when needed", async ({ page, app }) => {
  const letters = [..."ABCDEFGHIJKLMNOPRSTUVWY"], titles = [...letters.map(letter => `${letter} story`), "Aa extra", "Zebra tale", "Zen path", "Zoo day", "Zulu war", "Zinc age"];
  app.entries = new Map(titles.map((title, index) => { const id = index + 1; return [id, { ...row(id), book: { ...books[index], id, title } }]; }));
  await page.goto("/my-books?sort=title");
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "List" }).click();
  await expect(page.locator(".bv-mybooks-list .bvb-row")).toHaveCount(24);
  const az = page.getByRole("navigation", { name: "Jump to a letter" });
  await expect(az.getByRole("button", { name: "Q, no books" })).toBeDisabled();
  await expect(az.getByRole("button", { name: "Jump to B, 1 book" })).toBeEnabled();
  await expect(page.getByRole("heading", { name: "A", exact: true })).toBeVisible();
  await expect(page.locator("#bv-letter-Z")).toHaveCount(0);
  await az.getByRole("button", { name: /^Jump to Z,/ }).click();
  await expect(page.locator(".bv-mybooks-list .bvb-row")).toHaveCount(29);
  await expect(page.locator("#bv-letter-Z")).toBeFocused();
  await expect(page.locator(".bv-mybooks-list .bvb-row")).toHaveCount(29);
  await page.goto("/my-books");
  await expect(page.getByRole("navigation", { name: "Jump to a letter" })).toHaveCount(0);
});

test("on a phone the controls sit on one line and Paused is a shelf tab", async ({ page, app }) => {
  app.readingActions = true;
  app.entries = new Map(books.slice(0, 4).map(book => [book.id, { ...row(book.id), reading_state: book.id === 1 ? "paused" : null }]));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/my-books?sort=title");
  const filters = page.getByRole("button", { name: "Sort and filters", exact: true }), view = page.getByRole("group", { name: "View" });
  await expect(filters).toBeVisible();
  expect((await filters.boundingBox()).height).toBeGreaterThanOrEqual(40);
  const fb = await filters.boundingBox(), vb = await view.boundingBox(), count = await page.getByText("4 books", { exact: true }).boundingBox();
  expect(Math.abs(fb.y + fb.height / 2 - (vb.y + vb.height / 2))).toBeLessThan(4);
  expect(Math.abs(fb.y + fb.height / 2 - (count.y + count.height / 2))).toBeLessThan(4);
  await expect(page.getByText("More filters", { exact: true })).toHaveCount(0);
  await page.getByRole("tab", { name: /^Paused/ }).click();
  await expect(page).toHaveURL(/status=paused/);
});

test("a cursor the server rejects reloads the list from the start", async ({ page, app }) => {
  app.entries = new Map(books.map(book => [book.id, row(book.id)]));
  app.badCursor = true;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/my-books?status=want");
  await expect(page.locator(".bvb-card--tile")).toHaveCount(24);
  await page.locator(".bv-mybooks-end").scrollIntoViewIfNeeded();
  // The first page after the first is refused; the list starts again from page one, then pages on as before.
  await expect.poll(() => app.badCursor).toBe(false);
  // The end marker may already be in view when page one comes back, so no new intersection fires: scroll away and back until it pages on.
  await expect(async () => {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator(".bv-mybooks-end").scrollIntoViewIfNeeded();
    await expect(page.locator(".bvb-card--tile")).toHaveCount(30, { timeout: 2000 });
  }).toPass({ timeout: 15000 });
  await expect(page.getByRole("button", { name: "Show more", exact: true })).toHaveCount(0);
});

test("an empty shelf says what it is for and offers the way back", async ({ page, app }) => {
  app.entries.set(1, row(1, true, false));
  await page.goto("/my-books?status=want");
  await expect(page.getByRole("heading", { name: "Nothing on your Want to read shelf.", exact: true })).toBeVisible();
  await expect(page.getByText("No books match these filters", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Discover books", exact: true })).toHaveAttribute("href", "/browse");
  await page.goto("/my-books?status=finished");
  await expect(page.getByRole("heading", { name: "No finished books yet.", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Show all books", exact: true }).click();
  await expect(page.locator(".bvb-card--tile")).toHaveCount(1);
});

test("shelves, Owned and sort combine, and the URL holds the view", async ({ page, app }) => {
  app.readingActions = true;
  app.entries = new Map(books.slice(0, 6).map(book => [book.id, row(book.id, book.id % 2 === 0, true)]));
  await page.goto("/my-books");
  const shelf = page.getByRole("tablist", { name: "Shelf", exact: true });
  await expect(shelf.getByRole("tab", { name: /^All/ })).toContainText("6");
  await expect(shelf.getByRole("tab", { name: /^Owned/ })).toContainText("3");
  await shelf.getByRole("tab", { name: /^Owned/ }).click();
  await expect(page).toHaveURL(/owned=1/);
  await expect(page.locator(".bvb-card--tile")).toHaveCount(3);
  await expect(shelf.getByRole("tab", { name: /^Owned/ })).toHaveAttribute("aria-selected", "true");
  // An older link with Owned on top of another shelf still combines on the server; Owned is only ever a shelf tab, never a chip.
  await page.goto("/my-books?status=want&owned=1");
  await expect(page.locator(".bvb-card--tile")).toHaveCount(3);
  await expect(page.getByText("3 books", { exact: true })).toBeVisible();
  await expect(shelf.getByRole("tab", { name: /^Owned/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("group", { name: "Active filters" })).toHaveCount(0);
  expect(app.requests.some(r => r.path === "/me/library" && r.query.get("facet") === "want" && r.query.get("owned") === "true")).toBe(true);
  await page.getByRole("button", { name: "Sort and filters", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Sort and filters" });
  await expect(sheet.getByRole("radio", { name: "Recently added" })).toBeChecked();
  // Tap the visible chip (its label), as a reader does; a forced click on the hidden input can miss.
  await sheet.locator("label.bvb-chip", { has: page.getByRole("radio", { name: "Title" }) }).click();
  await expect(sheet.getByRole("radio", { name: "Title" })).toBeChecked();
  await expect(page).toHaveURL(/sort=title/);
  await expect.poll(() => app.requests.filter(r => r.path === "/me/library" && r.query.get("limit") !== "1").at(-1).query.get("sort")).toBe("title");
  await sheet.getByRole("button", { name: "Show 3 books", exact: true }).click();
  await page.goBack();
  await expect(page).not.toHaveURL(/sort=title/);
  await page.goto("/my-books?status=want&owned=1&sort=author");
  await page.getByRole("button", { name: "Sort and filters", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Sort and filters" }).getByRole("radio", { name: "Author (surname)" })).toBeChecked();
});

test("filters show live counts, narrow the list and come off as chips", async ({ page, app }) => {
  app.entries = new Map(books.slice(0, 6).map(book => [book.id, { ...row(book.id), book: { ...books[book.id - 1], tags: book.id <= 2 ? [{ id: 7, name: "Fantasy" }] : [] } }]));
  app.facets = { subject: [{ value: 7, label: "Fantasy", count: 2 }, { value: 8, label: "Poetry", count: 0 }], author: [], year_finished: [], length: [{ value: "short", label: "Short", count: 1 }, { value: "medium", label: "Medium", count: 0 }, { value: "long", label: "Long", count: 0 }], source_label: [] };
  await page.goto("/my-books");
  await page.getByRole("button", { name: "Sort and filters", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Sort and filters" });
  await expect(sheet.getByRole("button", { name: /Fantasy/ })).toBeVisible();
  await expect(sheet.getByRole("button", { name: /Poetry/ })).toBeDisabled();
  await sheet.getByRole("button", { name: /Fantasy/ }).click();
  await expect(sheet.getByRole("button", { name: /Fantasy/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/subject=7/);
  await expect(sheet.getByRole("button", { name: "Show 2 books", exact: true })).toBeVisible();
  await sheet.getByRole("button", { name: "Show 2 books", exact: true }).click();
  await expect(page.locator(".bvb-card--tile")).toHaveCount(2);
  await expect(page.getByText("2 of 6 books", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Remove Fantasy" }).click();
  await expect(page.locator(".bvb-card--tile")).toHaveCount(6);
  await expect(page).not.toHaveURL(/subject=/);
  await page.getByRole("button", { name: "Sort and filters", exact: true }).click();
  await sheet.getByRole("button", { name: /Fantasy/ }).click();
  await expect(sheet.getByRole("button", { name: /Fantasy/ })).toHaveAttribute("aria-pressed", "true");
  await sheet.getByRole("button", { name: "Clear all", exact: true }).click();
  await expect(page.getByRole("group", { name: "Active filters" })).toHaveCount(0);
});

test("a filter group with nothing to choose draws no heading", async ({ page, app }) => {
  app.entries = new Map(books.slice(0, 3).map(book => [book.id, row(book.id)]));
  app.facets = { subject: [{ value: 7, label: "Fantasy", count: 2 }], author: [], length: [] };
  await page.goto("/my-books");
  await page.getByRole("button", { name: "Sort and filters", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Sort and filters" });
  await expect(sheet.getByRole("group", { name: "Genre" })).toBeVisible();
  await expect(sheet.getByRole("group", { name: "Length" })).toHaveCount(0);
  await expect(sheet.getByRole("heading", { name: "Length", exact: true })).toHaveCount(0);
});

test("the Genre filter shows genre names and never a key", async ({ page, app }) => {
  app.entries = new Map(books.slice(0, 6).map(book => [book.id, { ...row(book.id), book: { ...books[book.id - 1], tags: book.id <= 2 ? [{ id: 7, name: "art_music" }] : [] } }]));
  app.facets = { subject: [{ value: 7, label: "art_music", count: 2 }, { value: 9, label: "cosy_vibes", count: 1 }], author: [], length: [] };
  await page.goto("/my-books");
  await page.getByRole("button", { name: "Sort and filters", exact: true }).click();
  const genre = page.getByRole("dialog", { name: "Sort and filters" }).getByRole("group", { name: "Genre" });
  await expect(genre.getByRole("button")).toHaveCount(1);
  await genre.getByRole("button", { name: /Art & music/ }).click();
  await expect(genre.getByRole("button", { name: /Art & music/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/subject=7/);
  await expect(page.getByRole("button", { name: "Remove Art & music" })).toBeVisible();
  await expect(page.getByText(/art_music|cosy_vibes/)).toHaveCount(0);
  // A fresh load of the filtered link names the chip from the genre list too.
  await page.reload();
  await expect(page.getByRole("button", { name: "Remove Art & music" })).toBeVisible();
  await expect(page.getByText(/art_music|cosy_vibes/)).toHaveCount(0);
});

test("the filter sheet holds Sort, Genre, Length and Author, and nothing else", async ({ page, app }) => {
  app.entries = new Map(books.slice(0, 6).map(book => [book.id, { ...row(book.id), book: { ...books[book.id - 1], tags: book.id <= 2 ? [{ id: 7, name: "fantasy" }] : [] } }]));
  app.facets = { subject: [{ value: 7, label: "fantasy", count: 2 }], author: [{ value: "author 1", label: "Author 1", count: 3 }], length: [{ value: "short", label: "Short", count: 1 }, { value: "medium", label: "Medium", count: 0 }, { value: "long", label: "Long", count: 0 }],
    year_finished: [{ value: 2026, label: "2026", count: 2 }], source_label: [{ value: "Goodreads", label: "Goodreads", count: 4 }] };
  await page.goto("/my-books");
  await page.getByRole("button", { name: "Sort and filters", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Sort and filters" });
  await expect(sheet.getByRole("heading", { level: 3 })).toHaveText(["Sort", "Genre", "Length", "Author"]);
  await expect(sheet.getByRole("radio")).toHaveCount(5);
  await expect(sheet.getByText(/Imported from|Just imported|Year finished|Has my note|Goodreads|2026/)).toHaveCount(0);
  // Genre and Length narrow the list from the sheet; the Author row opens the finder, where the field and the authors are.
  for (const [name, param, chip] of [[/Fantasy/, /subject=7/, "Fantasy"], [/Short/, /length=short/, "Short"]]) {
    await sheet.getByRole("button", { name }).click();
    await expect(sheet.getByRole("button", { name })).toHaveAttribute("aria-pressed", "true");
    await expect(page).toHaveURL(param);
    await sheet.getByRole("button", { name }).click();
    await expect(page).not.toHaveURL(param);
  }
  await sheet.getByRole("button", { name: "All authors" }).click();
  const finder = page.getByRole("dialog", { name: "Author" });
  await expect(finder.getByRole("searchbox", { name: "Find an author" })).toBeVisible();
  await finder.getByRole("button", { name: /Author 1/ }).click();
  await expect(finder.getByRole("button", { name: /Author 1/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/author=author\+1/);
  await finder.getByRole("button", { name: /^Show \d+ books?$/ }).click();
  await expect(sheet.getByRole("button", { name: "Author 1" })).toBeVisible();
  await sheet.getByRole("button", { name: /^Show \d+ books?$/ }).click();
  await page.getByRole("button", { name: "Remove Author 1" }).click();
  await expect(page.getByRole("group", { name: "Active filters" })).toHaveCount(0);
});

test("an old link with a removed filter shows every book, with no chips and no filter count", async ({ page, app }) => {
  app.entries = new Map(books.slice(0, 6).map(book => [book.id, row(book.id)]));
  await page.goto("/my-books?source=Goodreads&year=2026&note=1&imported=week");
  await expect(page.locator(".bvb-card--tile")).toHaveCount(6);
  await expect(page.getByText("6 books", { exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Active filters" })).toHaveCount(0);
  const sent = app.requests.filter(request => request.path === "/me/library");
  expect(sent.length).toBeGreaterThan(0);
  for (const request of sent) for (const name of ["source_label", "year_finished", "has_note", "imported_since"]) expect(request.query.has(name)).toBe(false);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Sort and filters", exact: true })).toBeVisible();
  await expect(page.locator(".bv-mybooks-badge")).toHaveCount(0);
  // Using any control drops the old keys from the address.
  await page.getByRole("tab", { name: /^Want to read/ }).click();
  await expect(page).toHaveURL(/\/my-books\?status=want$/);
});

test("on a phone the filters open in a sheet that shows the result count", async ({ page, app }) => {
  app.entries = new Map(books.slice(0, 6).map(book => [book.id, { ...row(book.id), book: { ...books[book.id - 1], tags: book.id <= 2 ? [{ id: 7, name: "Fantasy" }] : [] } }]));
  app.facets = { subject: [{ value: 7, label: "Fantasy", count: 2 }], author: [], year_finished: [], length: [], source_label: [] };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/my-books");
  await expect(page.getByRole("complementary", { name: "Filters" })).toHaveCount(0);
  await page.getByRole("button", { name: "Sort and filters", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Sort and filters" });
  await sheet.getByRole("button", { name: /Fantasy/ }).click();
  await expect(sheet.getByRole("button", { name: /Fantasy/ })).toHaveAttribute("aria-pressed", "true");
  await expect(sheet.getByRole("button", { name: "Show 2 books", exact: true })).toBeVisible();
  await sheet.getByRole("button", { name: "Show 2 books", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Sort and filters/ })).toContainText("1");
  await expect(page.locator(".bvb-card--tile")).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("independent review: mobile collection reaches books without a wall of controls", async ({ page, app }, testInfo) => {
  app.readingActions = true;
  app.libraryImport = true;
  app.entries = new Map(books.map(book => [book.id, row(book.id, true, true)]));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/my-books");
  await expect(page.locator(".bvb-card--tile")).toHaveCount(24);
  const top = await page.locator(".bvb-card--tile").first().evaluate(el => el.getBoundingClientRect().top + scrollY);
  console.log(`LIBRARY_GEOMETRY ${JSON.stringify({ width: 390, firstBookTop: top })}`);
  await testInfo.attach("library-first-book-position", { body: JSON.stringify({ width: 390, firstBookTop: top }), contentType: "application/json" });
  await page.screenshot({ path: testInfo.outputPath("review-library-390.png"), fullPage: false });
  expect(top).toBeLessThan(420);
});

test("independent review: workspace returns to the searched filtered library page", async ({ page, app }) => {
  app.readingActions = true;
  app.entries = new Map(books.map(book => [book.id, row(book.id, true, true)]));
  await page.goto("/my-books?q=Library&status=want&label=Imported");
  await expect(page.locator(".bvb-card--tile")).toHaveCount(24);
  const original = page.url();
  await page.locator(".bvb-card--tile h3 a").first().click();
  await expect(page.getByRole("link", { name: "Back to My Books", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Back to My Books", exact: true }).click();
  await expect(page).toHaveURL(original);
  await expect(page.getByRole("searchbox", { name: "Search your library" })).toHaveValue("Library");
  await expect(page.getByRole("button", { name: "Remove Import: Imported" })).toBeVisible();
});

for (const theme of ["light", "dark"]) for (const width of [320, 390, 768, 1440]) {
  test(`independent review: library controls and missing covers ${theme} ${width}`, async ({ page, app }, testInfo) => {
    app.readingActions = true;
    app.libraryImport = true;
    app.entries = new Map(books.slice(0, 6).map(book => [book.id, { ...row(book.id, true, true), reading_state: "reading" }]));
    app.entries.set(7, { ...row(7), book: null, private_title: "My private reading", private_author: "Private author" });
    app.entries.set(8, { ...row(8), book: { ...books[7], cover_image_url: "/invalid-fixture-cover.png" } });
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(value => localStorage.setItem("bookvane-theme", value), theme);
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/my-books");
    await expect(page.locator(".bvb-card--tile")).toHaveCount(8);
    await expect(page.locator(".bvb-card--tile .bv-cover-fallback")).toHaveCount(8);
    await expect(page.getByRole("heading", { name: "My private reading", exact: true })).toBeVisible();
    // Missing artwork renders a typographic jacket: the title is on the cover, with a stable palette tint.
    for (const fallback of await page.locator(".bvb-card--tile .bv-cover-fallback").all()) {
      await expect(fallback.locator("strong")).toBeVisible();
      await expect(fallback).toHaveClass(/bv-jacket--(sage|ivory|rust|forest|ink)/);
    }
    await expect(page.getByText("Cover unavailable", { exact: true })).toHaveCount(0);
    const controls = page.getByRole("tablist", { name: "Shelf", exact: true }).getByRole("tab");
    const normalControlWidth = (await controls.first().boundingBox()).width;
    const normalSearchWidth = (await page.getByRole("searchbox", { name: "Search your library" }).boundingBox()).width;
    for (const control of await controls.all()) {
      const box = await control.boundingBox();
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
    }
    if (width <= 390) {
      const tops = await controls.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
      expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(2);
      const firstTop = await page.locator(".bvb-card--tile").first().evaluate(el => el.getBoundingClientRect().top + scrollY);
      // The search field sits a space below the band (the approved mock), so the first cover starts a little lower.
      expect(firstTop).toBeLessThan(440);
      await testInfo.attach("geometry", { body: JSON.stringify({ theme, width, firstTop }), contentType: "application/json" });
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`library-review-${theme}-${width}.png`), fullPage: false });
    // Actual computed text sizes are doubled once; allow more vertical wrapping.
    await page.evaluate(() => {
      const nodes = [...document.querySelectorAll(".bv-root *")].map(el => [el, getComputedStyle(el).fontSize]);
      for (const [el, size] of nodes) el.style.fontSize = `${parseFloat(size) * 2}px`;
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.getByRole("searchbox", { name: "Search your library" })).toBeVisible();
    if (width <= 390) {
      expect((await controls.first().boundingBox()).width).toBeGreaterThan(normalControlWidth);
      expect((await page.getByRole("searchbox", { name: "Search your library" }).boundingBox()).width).toBeGreaterThanOrEqual(normalSearchWidth);
      const nav = page.getByRole("navigation", { name: "Mobile navigation", exact: true });
      const discover = nav.getByRole("link", { name: "Discover", exact: true });
      // A label never ellipsises or clips: at large text it may wrap to a second line and the nav grows.
      // Where whole words cannot fit at this text size the menu shows icons only (approved by Michael): the label is then visually hidden but
      // still names the link, so the checks are the name and the target, not clipping.
      const label = await discover.locator("span").last().evaluate(node => {
        const style = getComputedStyle(node);
        return { overflow: style.textOverflow, clipped: node.scrollWidth > node.clientWidth + 1, iconsOnly: style.position === "absolute" && node.getBoundingClientRect().width <= 1 };
      });
      expect(label.overflow).not.toBe("ellipsis");
      if (!label.iconsOnly) expect(label.clipped).toBe(false);
      const navTops = await nav.getByRole("link").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
      expect(Math.max(...navTops) - Math.min(...navTops)).toBeLessThan(2);
      const box = await discover.boundingBox();
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      await expect.poll(async () => {
        const clearance = await page.locator(".bv-root").evaluate(node => parseFloat(getComputedStyle(node).paddingBottom));
        return clearance >= (await nav.boundingBox()).height;
      }).toBe(true);
    }
    await page.screenshot({ path: testInfo.outputPath(`library-review-${theme}-${width}-enlarged.png`), fullPage: false });
    const options = page.getByRole("button", { name: "Options for My Books", exact: true });
    await options.focus();
    await expect(options).toBeFocused();
  });
}

test("independent review: another account cannot recover old library navigation metadata", async ({ page, app }) => {
  app.readingActions = true;
  app.entries = new Map(books.map(book => [book.id, row(book.id)]));
  await page.goto("/my-books?q=Library&status=want");
  await expect(page.locator(".bvb-card--tile")).toHaveCount(24);
  await page.locator(".bvb-card--tile h3 a").first().click();
  await expect(page.getByRole("link", { name: "Back to My Books", exact: true })).toHaveAttribute("href", "/my-books?q=Library&status=want");
  const oldState = await page.evaluate(() => ({ ...history.state, url: location.pathname }));
  await expireAndSignInAsB(page, app, oldState.url, true);
  await expect(page.getByRole("link", { name: "Back to My Books", exact: true })).toBeVisible();
  await page.evaluate(state => { const { url, ...entry } = state; history.replaceState(entry, "", url); dispatchEvent(new PopStateEvent("popstate", { state: entry })); }, oldState);
  await expect(page.getByRole("link", { name: "Back to My Books", exact: true })).toHaveAttribute("href", "/my-books");
  const stored = await page.evaluate(() => [JSON.stringify(localStorage), JSON.stringify(sessionStorage)].join(" "));
  expect(stored).not.toContain("libraryReturn");
  expect(stored).not.toContain("Library");
});

test("independent review: paging reveals the new books on a phone", async ({ page, app }) => {
  app.entries = new Map(books.map(book => [book.id, row(book.id)]));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/my-books");
  await expect(page.locator(".bvb-card--tile")).toHaveCount(24);
  await page.locator(".bv-mybooks-end").scrollIntoViewIfNeeded();
  await expect(page.locator(".bvb-card--tile")).toHaveCount(30);
  await expect(page.getByText("Showing 30 of 30", { exact: true })).toBeVisible();
});

test("independent review: workspace history pagination retains the collection return context", async ({ page, app }) => {
  app.readingActions = true;
  app.historyNextCursor = "older-reading";
  // Your reading shows only for a book with a reading on record; older pages are behind See all.
  app.attempt = { id: "past-1", state: "finished", started_on: "2026-01-02", ended_on: "2026-02-03", created_at: "2026-01-02T00:00:00Z", updated_at: "2026-02-03T00:00:00Z", version: 1 };
  await page.goto("/my-books?status=want&q=Library");
  await expect(page.locator(".bvb-card--tile")).toHaveCount(1);
  await page.locator(".bvb-card--tile h3 a").click();
  // Older readings are in the See all sheet of Your reading.
  await page.getByRole("region", { name: "Your reading" }).getByRole("button", { name: "See all", exact: true }).click();
  await page.getByRole("button", { name: "Older readings", exact: true }).click();
  await expect(page).toHaveURL(/history_cursor=older-reading/);
  await expect(page.getByRole("link", { name: "Back to My Books", exact: true })).toHaveAttribute("href", "/my-books?status=want&q=Library");
});


test("independent review: twenty-thousand saved books retain bounded pages and readable counts", async ({ page, app }) => {
  app.readingActions = true;
  app.libraryImport = true;
  app.entries = new Map(Array.from({ length: 20000 }, (_, index) => {
    const id = index + 1;
    return [id, { ...row(1, true, true), id, book_id: id, book: { ...books[0], id, title: `Saved library book ${id}` } }];
  }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/my-books");
  await expect(page.locator(".bvb-card--tile")).toHaveCount(24);
  await expect(page.getByRole("tablist", { name: "Shelf", exact: true }).getByRole("tab", { name: /^All/ })).toContainText("20000");
  await page.locator(".bv-mybooks-end").scrollIntoViewIfNeeded();
  await expect(page.locator(".bvb-card--tile")).toHaveCount(48);
  await page.getByRole("searchbox", { name: "Search your library" }).fill("Saved library book 20000");
  await page.getByRole("searchbox", { name: "Search your library" }).press("Enter");
  await expect(page.locator(".bvb-card--tile")).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(app.requests.filter(r => r.path === "/me/library" && r.query.get("limit") !== "1")).toHaveLength(3);
  expect(app.requests.filter(r => r.path === "/me/books")).toHaveLength(0);
});

test("an English title shows on the reading page; private books never show one", async ({ page, app }) => {
  app.readingActions = true;
  app.entries.set(1, { ...row(1), book: { ...books[0], title: "Ὀδύσσεια", english_title: "The Odyssey" } });
  app.entries.set(2, { ...row(2), book: { ...books[1], english_title: " LIBRARY fixture 02 " } });
  app.entries.set(3, { ...row(3), book: { ...books[2], english_title: "" } });
  app.entries.set(4, { ...row(4), book: { ...books[3], english_title: null } });
  app.entries.set(5, { ...row(5), book: null, book_id: null, private_title: "Private diary", private_author: "Me" });
  await page.goto("/my-books"); await expect(page.locator(".bvb-card--tile")).toHaveCount(5);
  books[0].published_year = -700; books[1].published_year = 1813;
  await page.goto("/my-books/1");
  await expect(page.locator(".bvr-name h1 + .bv-english-title")).toHaveText("The Odyssey");
  await page.getByRole("button", { name: "Details, editions, page count" }).click();
  await expect(page.getByText("Published 700 BCE")).toBeVisible();
  await expect(page.locator(".bv-english-title")).toHaveAttribute("lang", "en");
  for (const id of [2, 3, 4, 5]) {
    await page.goto(`/my-books/${id}`); await expect(page.locator("#bv-reading-book-title")).toBeVisible();
    await expect(page.locator(".bv-english-title")).toHaveCount(0);
    if (id === 2) { await page.getByRole("button", { name: "Details, editions, page count" }).click(); await expect(page.getByText("Published 1813")).toBeVisible(); }
  }
  delete books[0].published_year; delete books[1].published_year;
});

const finishedEntries = () => new Map([[1, { ...row(1), reading_state: "finished", finished_on: "2026-01-03" }], [2, { ...row(2), reading_state: "finished", finished_on: null }], [3, { ...row(3), reading_state: "finished", finished_on: "2025-12-20" }]]);

test("the list view shows the finished month in the row, and nothing when there is none", async ({ page, app }) => {
  app.readingActions = true; app.entries = finishedEntries();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/my-books");
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "List" }).click();
  const rows = page.locator(".bv-mybooks-list .bvb-row");
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: "Library fixture 01" }).locator(".bvb-row-detail")).toContainText("Finished Jan 2026");
  await expect(rows.filter({ hasText: "Library fixture 03" }).locator(".bvb-row-detail")).toContainText("Finished Dec 2025");
  await expect(rows.filter({ hasText: "Library fixture 02" }).locator(".bvb-row-detail")).not.toContainText("Finished");
});

test("Date finished is the server's order, newest first with undated last, and is not sorted again in the browser", async ({ page, app }) => {
  app.readingActions = true; app.entries = finishedEntries();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/my-books?sort=finished");
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "List" }).click();
  await expect(page.locator(".bv-mybooks-list .bvb-row .bvb-row-title")).toHaveText(["Library fixture 01", "Library fixture 03", "Library fixture 02"]);
  expect(app.requests.filter(request => request.path === "/me/library").at(-1).query.get("sort")).toBe("finished");
  // whatever order the server answers in is the order shown
  app.finishedOrder = [2, 3, 1];
  await page.reload();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "List" }).click();
  await expect(page.locator(".bv-mybooks-list .bvb-row .bvb-row-title")).toHaveText(["Library fixture 02", "Library fixture 03", "Library fixture 01"]);
});

test("on a phone the list rows carry the same detail as on a desktop", async ({ page, app }) => {
  app.readingActions = true; app.entries = finishedEntries();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/my-books");
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "List" }).click();
  await expect(page.locator(".bv-mybooks-list .bvb-row")).toHaveCount(3);
  await expect(page.locator(".bv-mybooks-list .bvb-row").first().locator(".bvb-row-detail")).toBeVisible();
  await expect(page.locator(".bv-mybooks-list .bvb-row .bvb-row-detail:visible")).toHaveCount(3);
});

test("unsaving the last shelf turns Want to read off, and saving again starts fresh (no stale version, no 409)", async ({ page, app }) => {
  app.entries.set(1, row(1, false, true));
  await page.goto("/book/1");
  const remove = page.getByRole("button", { name: "Remove Library fixture 01 from Want to read", exact: true });
  await expect(remove).toHaveAttribute("aria-pressed", "true");
  await remove.click();
  const add = page.getByRole("button", { name: "Add Library fixture 01 to Want to read", exact: true });
  await expect(add).toHaveAttribute("aria-pressed", "false");
  expect(app.entries.has(1)).toBe(false);
  await add.click();
  await expect(page.getByRole("button", { name: "Remove Library fixture 01 from Want to read", exact: true })).toHaveAttribute("aria-pressed", "true");
  const puts = app.requests.filter(request => request.path === "/me/library/books/1" && request.method === "PUT");
  expect(puts).toHaveLength(2);
  expect(puts[1].body.expected_version).toBeUndefined();
});
