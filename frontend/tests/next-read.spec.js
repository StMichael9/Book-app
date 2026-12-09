import { test as base, expect } from "@playwright/test";
import { installGenres } from "./support/genres.js";

const stamp = "2026-10-01T00:00:00Z";
const book = id => ({ id, title: `M4 fixture ${id}`, authors: [], cover_image_url: null, page_count: 80 });
const entry = (id, privateBook = false) => ({ id, book_id: privateBook ? null : id, book: privateBook ? null : book(id),
  private_title: privateBook ? "Private queued reading" : null, private_author: null, is_owned: privateBook,
  is_wanted: id !== 1, version: 1, save_note: null, reading_state: id === 1 ? "reading" : null, created_at: stamp, updated_at: stamp });
const attempt = (id, state = "reading") => ({ id, state, started_on: null, ended_on: null, progress_unit: null,
  progress_value: null, total_pages: null, edition_id: null, edition_source_id: null, edition_format: null,
  note: null, reaction: null, created_at: stamp, updated_at: stamp });

const test = base.extend({
  app: async ({ page, baseURL }, provide) => {
    const state = { entries: new Map([[1, entry(1)], [2, entry(2)], [3, entry(3, true)]]),
      attempts: new Map([[1, attempt("11111111-1111-4111-8111-111111111111")]]), authenticated: true, requests: [], errors: [] };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === "https://covers.openlibrary.org") return route.abort(); // cover art in the book snapshot; never a data request
      if (url.origin !== new URL(baseURL).origin) { state.errors.push("Unexpected external request"); return route.abort(); }
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice(9), method = request.method();
      const body = ["POST", "PUT", "PATCH"].includes(method) ? request.postDataJSON() : null;
      state.requests.push({ path, method, body, params: Object.fromEntries(url.searchParams), excludes: url.searchParams.getAll("exclude") });
      const reply = (status, json) => route.fulfill({ status, json });
      if (path === "/auth/refresh") return reply(state.authenticated ? 200 : 401, {});
      if (path === "/auth/login") { state.authenticated = true; return reply(200, {}); }
      if (path === "/me/reading-capabilities") return reply(200, { enabled: true, writable: !state.readOnly,
        contract_version: 1, features: { reading_actions: true, next_read: !state.oldM3 } });
      if (/^\/books\/\d+$/.test(path)) return reply(200, { ...book(Number(path.split("/").at(-1))), description: "Existing catalogue details.", tags: [] });
      if (path === "/me/home") return reply(200, { current_reads: [...state.attempts].filter(([, item]) => item.state === "reading").map(([id, item]) => ({ entry: state.entries.get(id), attempt: item })), reading_count: state.attempts.size, paused_count: 0 });
      if (path === "/me/next-read") {
        if (state.choicesFail) return reply(503, {});
        if (state.malformed) return reply(200, { items: "not an array" });
        const source = url.searchParams.get("source");
        const eligible = source === "catalogue" ? Array.from({ length: state.catalogueCount || 1 }, (_, index) => ({ key: `book:${4 + index}`, entry_id: null, version: null, book: book(4 + index), is_owned: false, is_wanted: false, revisit: false, reasons: [{ code: "catalogue" }] })) : [...state.entries.values()].filter(item => item.is_wanted && !["reading", "paused"].includes(state.attempts.get(item.id)?.state)).map(item => ({
          key: `${item.book ? "book" : "entry"}:${item.id}`, entry_id: item.id, version: item.version, book: item.book,
          private_title: item.private_title, private_author: item.private_author, is_owned: item.is_owned, is_wanted: true,
          revisit: Boolean(state.attempts.get(item.id)), reasons: [{ code: "want" }] }));
        const filtered = eligible.filter(item => (!url.searchParams.has("max_pages") || item.book?.page_count <= Number(url.searchParams.get("max_pages"))) &&
          (url.searchParams.get("owned_only") !== "true" || item.is_owned));
        const remaining = filtered.filter(item => !url.searchParams.getAll("exclude").includes(item.key));
        const payload = { source, session_id: url.searchParams.get("session_id"), rotation: Number(url.searchParams.get("rotation")),
          items: structuredClone(remaining.slice(0, 3)), eligible_count: filtered.length, remaining_count: remaining.length,
          interests: [{ id: 1, name: "fantasy", count: 1 }, { id: 2, name: "historical-fiction", count: 7778 }], known_page_count: filtered.filter(item => item.book).length };
        if (state.holdChoices) await state.holdChoices;
        return reply(200, payload);
      }
      if (path === "/me/library/lookup") return reply(200, { items: body.book_ids.map(id => ({ book_id: id, entry_id: state.entries.get(id)?.id ?? null,
        is_owned: state.entries.get(id)?.is_owned ?? false, is_wanted: state.entries.get(id)?.is_wanted ?? false, version: state.entries.get(id)?.version ?? null })) });
      const ensure = path.match(/^\/me\/library\/books\/(\d+)$/);
      if (ensure && method === "PUT") {
        const saved = { ...entry(Number(ensure[1])), is_wanted: body.is_wanted };
        state.entries.set(saved.id, saved); return reply(200, saved);
      }
      const workspace = path.match(/^\/me\/library\/(\d+)\/reading$/);
      if (workspace) {
        if (state.holdWorkspace) await state.holdWorkspace;
        const id = Number(workspace[1]);
        return reply(200, { entry: state.entries.get(id), current_attempt: state.attempts.get(id) || null, editions: [] });
      }
      const history = path.match(/^\/me\/library\/(\d+)\/attempts$/);
      if (history) return reply(200, { items: state.attempts.has(Number(history[1])) ? [state.attempts.get(Number(history[1]))] : [], next_cursor: null });
      const reading = path.match(/^\/me\/reading-attempts\/([^/]+)$/);
      if (reading && method === "PATCH") {
        if (state.finishFails) return reply(503, {});
        const found = [...state.attempts].find(([, item]) => item.id === reading[1]);
        Object.assign(found[1], { state: body.state }); state.entries.get(found[0]).version += 1;
        return reply(200, { entry: state.entries.get(found[0]), attempt: found[1] });
      }
      if (reading && method === "PUT") {
        if (state.startFails) return reply(503, {});
        const saved = state.entries.get(body.entry_id);
        saved.version += 1; saved.is_wanted = false;
        const created = attempt(reading[1]); state.attempts.set(saved.id, created);
        if (state.holdCommittedStart) await state.holdCommittedStart;
        if (state.loseStartResponse) { state.loseStartResponse = false; return route.abort("failed"); }
        return reply(200, { entry: saved, attempt: created });
      }
      if (route.request().method() === "GET" && /^\/me\/(library|up-next|library\/\d+\/reading)$/.test(path)) return route.fulfill({ status: 404, json: { detail: "Not found" } }); // account pages prefetched in the background, not part of this fixture
      if (/^\/(books|me\/library)\/\d+\/description$/.test(path) || /^\/me\/library-imports\/[^/]+\/enrichment$/.test(path)) return route.fulfill({ status: 404, json: { detail: "Not found" } });
      if (path === "/me/profile") return route.fulfill({ status: 200, json: { display_name: null, bio: null, initials: "R", handle: null, profile_public: false, show_prompt: false, reading_since: 2026 } });
      if (path === "/me/stats") return route.fulfill({ status: 200, json: { year: 2026, books_finished: 0, pages_read: 0, by_month: Array(12).fill(0), top_genres: [], biggest_month: null } });
      if (path === "/me/lists") return route.fulfill({ status: 200, json: [] });
      if (path === "/events") return route.fulfill({ status: 204, body: "" }); // the once-per-session visit count, sent only to signed-out visitors
      if (path === "/me/loans" && route.request().method() === "GET") return route.fulfill({ status: 200, json: { items: [] } }); // My Books and Home ask for open loans; none here
      if (path === "/me/clubs") return route.fulfill({ status: 200, json: { items: [] } });
      if (path === "/me/for-you") return route.fulfill({ status: 200, json: { items: [], has_preferences: false } });
      if (path === "/me/preferences" && method === "GET") return route.fulfill({ status: 200, json: [] });
      state.errors.push(`Unhandled ${method} ${path}`); return reply(500, {});
    });
    await installGenres(page, state);
    await provide(state);
    expect(state.errors).toEqual([]);
  },
});

test("M4 finish: collapsing choices cannot hide a committed pending start and completion remains visible", async ({ page, app }) => {
  await page.goto("/my-books/1");
  await page.getByRole("button", { name: "Finish book", exact: true }).click();
  await expect(page.getByRole("heading", { name: "You finished M4 fixture 1.", exact: true })).toBeFocused();
  await page.getByRole("button", { name: "Explore more choices", exact: true }).click();
  const choices = page.getByRole("region", { name: "Choose your next read" });
  const skip = choices.getByRole("button", { name: "Back to this reading", exact: true });
  await expect(skip).toBeEnabled();
  let release;
  app.holdCommittedStart = new Promise(done => { release = done; });
  try {
    await choices.getByRole("button", { name: "Start reading M4 fixture 2", exact: true }).click();
    await expect.poll(() => app.attempts.get(2)?.state).toBe("reading");
    await expect(skip).toBeDisabled();
    await expect(page.getByRole("heading", { name: "You finished M4 fixture 1.", exact: true })).toBeVisible();
    release();
    await expect(page).toHaveURL(/\/my-books\/2$/);
    await expect(page.getByRole("heading", { name: "Reading", exact: true })).toBeVisible();
    expect(app.requests.filter(item => item.method === "PUT" && item.path.includes("reading-attempts"))).toHaveLength(1);
  } finally { release(); }
});

test("editorial workspace preview shares choices and a new finish returns to Want without a duplicate module", async ({ page, app }) => {
  await page.goto("/my-books/1");
  // The next read is not on the page while the book is being read; it appears on the finish moment.
  await expect(page.getByRole("region", { name: "Next after this" })).toHaveCount(0);
  await page.getByRole("button", { name: "Finish book", exact: true }).click();
  // The finish is acknowledged quietly; the same controller collapses back to one Want book.
  await expect(page.getByRole("heading", { name: "You finished M4 fixture 1.", exact: true })).toBeFocused();
  await expect(page.getByRole("region", { name: "Choose your next read" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Next after this" }).getByRole("article")).toHaveCount(1);
  await page.getByRole("button", { name: "Explore more choices", exact: true }).click();
  await expect(page.getByRole("button", { name: "My Want to read books", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("region", { name: "Choose your next read" }).getByRole("article")).toHaveCount(2);
  expect(app.requests.filter(r => r.path === "/books/1")).toHaveLength(1);
  expect(new Set(app.requests.filter(r => r.path === "/me/next-read").map(r => r.params.session_id)).size).toBe(1);
  expect(app.requests.filter(r => r.method === "PATCH" && r.body.state === "finished")).toHaveLength(1);
  await page.getByRole("button", { name: "Back to this reading", exact: true }).click();
  await expect(page.getByRole("region", { name: "Next after this" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "You finished M4 fixture 1.", exact: true })).toBeVisible();
});

for (const theme of ["light", "dark"]) test(`UI refactor finish choices precede secondary workspace actions; theme=${theme}`, async ({ page, app }) => {
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript(value => localStorage.setItem("bookvane-theme", value), theme);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/my-books/1");
  await page.getByRole("button", { name: "Finish book", exact: true }).click();
  const finished = page.getByRole("heading", { name: "You finished M4 fixture 1.", exact: true });
  await expect(finished).toBeFocused();
  await expect(page.getByRole("region", { name: "Next after this" }).getByRole("article")).toHaveCount(1);
  expect(await page.locator(".bv-finish-moment").evaluate(node => Boolean(node.compareDocumentPosition(document.querySelector(".bv-journal")) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`v3-ui-finish-${theme}-${width}.png`), fullPage: true });
  }
  expect(app.requests.filter(item => item.method === "PATCH" && item.body.state === "finished")).toHaveLength(1);
});

for (const malformed of [false, true]) test(`M4 ${malformed ? "malformed" : "failed"} choices do not undo a committed finish; the preview says so quietly`, async ({ page, app }) => {
  await page.goto("/my-books/1");
  app.choicesFail = !malformed; app.malformed = malformed;
  await page.getByRole("button", { name: "Finish book", exact: true }).click();
  await expect(page.getByRole("heading", { name: "You finished M4 fixture 1.", exact: true })).toBeFocused();
  await expect(page.getByRole("region", { name: "Next after this" })).toContainText("Your reading is unchanged");
  expect(app.attempts.get(1).state).toBe("finished");
  expect(app.requests.filter(item => item.method === "PATCH")).toHaveLength(1);
  await expect(page.getByRole("region", { name: "Choose your next read" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Finished", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^You finished / })).toHaveCount(0);
});

test("M4 failed finish never opens next choices", async ({ page, app }) => {
  app.finishFails = true;
  await page.goto("/my-books/1");
  // Nothing about the next read shows before Finish, and a rejected Finish must not fetch choices or start a finish flow.
  const preview = page.getByRole("region", { name: "Next after this", exact: true });
  await expect(preview).toHaveCount(0);
  const requestsBeforeFinish = app.requests.filter(item => item.path === "/me/next-read").length;
  await page.getByRole("button", { name: "Finish book", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  expect(app.requests.filter(item => item.path === "/me/next-read")).toHaveLength(requestsBeforeFinish);
  await expect(page.getByRole("heading", { name: /^You finished / })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Choose your next read", exact: true })).toHaveCount(0);
  await expect(preview).toHaveCount(0);
  expect(app.attempts.get(1).state).toBe("reading");
});
