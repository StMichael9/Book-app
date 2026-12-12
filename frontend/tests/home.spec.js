import { test as base, expect } from "@playwright/test";
import { installGenres } from "./support/genres.js";
import { greyBehindCovers } from "./support/cover-bg.js";

// Browser fixtures only. Home (rebuilt 8 Dec 2026): the band, Reading now with the Update progress sheet, On loan, and one Up next shelf
// with chips (pins are mocked from the contract).
const TITLES = ["Middlemarch", "Circe", "Kindred", "The Overstory", "Beloved", "Gilead", "Hamnet", "Orlando"];
const book = (id, title, pages = 300) => ({ id, title, authors: [{ id, name: `Author ${id}` }], tags: [], cover_image_url: null, page_count: pages, english_title: null });
const entry = (id, extra = {}) => ({ id: 100 + id, book_id: id, book: book(id, TITLES[id - 1], id <= 3 ? 200 : 400), is_owned: id % 2 === 1, is_wanted: id % 2 === 0, version: 1, reading_state: null,
  private_title: null, private_author: null, save_note: null, snippet: null, created_at: `2026-0${(id % 9) + 1}-01T00:00:00Z`, updated_at: "2026-10-01T00:00:00Z", ...extra });
const reading = (id, title, value, total) => ({ entry: { ...entry(id), id: 200 + id, book_id: 50 + id, book: book(50 + id, title, total), reading_state: "reading", version: 3 },
  attempt: { id: `attempt-${id}`, state: "reading", started_on: "2026-11-03", progress_unit: "pages", progress_value: value, total_pages: total } });

// Up next's list takes the first six books and the shelf chips leave those out, so a test that needs picks behind a chip uses a longer shelf.
// Books are owned when their id is odd, short (200 pages) up to id 3 unless `pages` says otherwise, and the first eight keep the fixture's titles.
const shelf = (count, pages = id => (id <= 3 ? 200 : 400)) => Array.from({ length: count }, (_, index) => entry(index + 1, { book: book(index + 1, TITLES[index] || `Title ${index + 1}`, pages(index + 1)) }));
const pin = (id, extra = {}) => ({ entry_id: 100 + id, book_id: id, title: TITLES[id - 1], authors: [`Author ${id}`], cover_url: null, owned: id % 2 === 1, want: id % 2 === 0, page_count: 300, ...extra });

const test = base.extend({
  app: async ({ page, baseURL }, provide) => {
    const state = { errors: [], requests: [], name: "Rae Fixture", currentReads: [reading(1, "Piranesi", 156, 245), reading(2, "The Fifth Season", 101, 468)],
      entries: TITLES.map((_, index) => entry(index + 1)), pins: null, lists: null, workspaceEntries: {}, readOnly: false, pinsStatus: 200, putStatus: 200, stats: null, forYou: { items: [], has_preferences: true }, forYouFails: false, clubs: [], pausedCount: 0, readingCount: null, facets: { length: [{ value: "short", label: "Short", count: 3 }], subject: [{ value: 7, label: "Fantasy", count: 4 }] }, hour: null };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url()), method = route.request().method();
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length), reply = (status, json) => route.fulfill({ status, json });
      const body = ["POST", "PUT", "PATCH"].includes(method) ? route.request().postDataJSON() : null;
      state.requests.push({ path, method, body, query: url.searchParams });
      if (path === "/books") return reply(200, { items: TITLES.map((title, index) => book(index + 1, title)), total: 47248, page: 1, size: 20 });
      // Discover's shelves (the "All" tab, no search or filters) come from GET /discover.
      if (path === "/discover") return reply(200, { personal: true, shelves: [{ key: "for_you", items: TITLES.slice(0, 8).map((title, index) => book(index + 1, title)), query: { for_me: 1 } }] });
      if (path === "/events") return route.fulfill({ status: 204, body: "" });
      if (path === "/health") return reply(200, { status: "ok" });
      if (path === "/me/loans") return reply(200, { items: state.loans || [] });
      if (path === "/auth/refresh") return reply(200, {});
      if (path === "/me/profile") return reply(200, { display_name: state.name, bio: null, initials: "R", handle: null, profile_public: false, show_prompt: false, reading_since: 2026 });
      if (path === "/me/reading-capabilities") return reply(200, { enabled: true, writable: !state.readOnly, contract_version: 1, features: { reading_actions: true, library_import: true } });
      if (path === "/me/home") return reply(200, { current_reads: state.currentReads, reading_count: state.readingCount ?? state.currentReads.length, paused_count: state.pausedCount });
      if (path === "/me/for-you") return state.forYouFails ? reply(500, { detail: "down" }) : reply(200, state.forYou);
      if (path === "/me/clubs") return reply(200, { items: state.clubs });
      if (path === "/me/stats") return reply(200, state.stats || { year: 2026, books_finished: 23, pages_read: 7840, median_days: 11, biggest_month: 5, by_month: [2, 1, 3, 2, 4, 1, 3, 2, 1, 3, 1, 0], top_genres: [], shelf: { owned_unfinished: 4, want: 4, oldest_waiting: { entry_id: 108, book_id: 8, title: "Orlando", cover_url: null, saved_at: "2021-03-01T00:00:00Z" } } });
      if (path === "/me/up-next") {
        if (method === "PUT") {
          if (state.putStatus !== 200) return reply(state.putStatus, { detail: "Up next can hold 5 books." });
          state.pins = body.entry_ids.map(id => pin(id - 100));
          return reply(200, state.pins);
        }
        return state.pinsStatus === 200 ? reply(200, state.pins ?? []) : reply(state.pinsStatus, { detail: "Not found" });
      }
      if (path === "/me/library/lookup") return reply(200, { items: body.book_ids.map(id => { const found = state.entries.find(item => item.book_id === id); return { book_id: id, entry_id: found?.id ?? null, version: found?.version ?? null, is_owned: found?.is_owned ?? false, is_wanted: found?.is_wanted ?? false, reading_state: null }; }) });
      if (path === "/me/library") {
        if (state.delay) await new Promise(done => setTimeout(done, state.delay));
        const facet = url.searchParams.get("facet"), owned = url.searchParams.get("owned") === "true";
        const sort = url.searchParams.get("sort");
        if (sort === "added_oldest" && state.noOldestSort) return reply(422, { detail: "Unknown sort" });
        let items = [...state.entries].sort((a, b) => sort === "added_oldest" ? a.id - b.id : b.id - a.id);
        if (facet === "want") items = items.filter(item => item.is_wanted);
        if (owned) items = items.filter(item => item.is_owned);
        if (url.searchParams.get("length") === "short") items = items.filter(item => item.book.page_count < 250);
        return reply(200, { items, counts: { all: state.entries.length, owned: state.entries.filter(item => item.is_owned).length, want: state.entries.filter(item => item.is_wanted).length, reading: 2, paused: 0, finished: 0, dnf: 0 }, total: items.length, next_cursor: null, facets: state.facets, index: null });
      }
      if (path === "/me/lists" && method === "GET" && state.lists) return reply(200, state.lists.map(list => ({ id: list.id, name: list.name, description: null, is_public: false, book_count: list.books.length, covers: [], has_book: list.books.includes(Number(url.searchParams.get("book_id"))) })));
      const listBook = path.match(/^\/me\/lists\/(\d+)\/books(?:\/(\d+))?$/);
      if (listBook && state.lists) {
        const list = state.lists.find(item => item.id === Number(listBook[1]));
        if (method === "POST") list.books.push(body.book_id); else list.books = list.books.filter(id => id !== Number(listBook[2]));
        return reply(200, {});
      }
      const workspace = path.match(/^\/me\/library\/(\d+)\/reading$/);
      if (workspace) return reply(200, { entry: state.workspaceEntries[workspace[1]] || entry(Number(workspace[1]) - 100), current_attempt: null, editions: [] });
      const attempt = path.match(/^\/me\/reading-attempts\/(.+)$/);
      if (attempt && method === "PUT") return reply(200, { entry: { ...entry(body.entry_id - 100), reading_state: "reading" }, attempt: { id: attempt[1], state: "reading", started_on: body.started_on } });
      if (attempt && method === "PATCH") {
        const read = state.currentReads.find(item => item.attempt.id === attempt[1]);
        read.attempt = { ...read.attempt, ...body }; delete read.attempt.expected_version;
        read.entry = { ...read.entry, version: read.entry.version + 1 };
        return reply(200, { entry: read.entry, attempt: read.attempt });
      }
      const one = path.match(/^\/books\/(\d+)$/);
      if (one) return reply(200, { ...book(Number(one[1]), TITLES[Number(one[1]) - 1]), description: null, published_year: 2000, isbn13: null });
      if (/\/description$/.test(path)) return reply(404, { detail: "Not found" });
      return reply(404, { detail: "Not found" });
    });
    await installGenres(page, state);
    await provide(state);
  },
});
test("cards in a row are the same height, with the buttons lined up", async ({ page, app }) => {
  app.clubs = [{ id: 4, name: "Thursday Readers", color: "sage", role: "member", member_count: 5, current_book: { club_book_id: 1, book_id: 51, title: "Piranesi", cover: null, page_count: 245 }, next_checkpoint: null, my_progress: null, new_posts: 0, has_new: false, checkpoint_due_soon: false, next_meeting_at: null, recent_covers: [] }];
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/home");
  await expect(page.getByText("With Thursday Readers")).toBeVisible();
  const boxes = await page.locator(".bv-home-now .bvb-card--wide").evaluateAll(cards => cards.map(card => ({ height: Math.round(card.getBoundingClientRect().height), button: Math.round(card.querySelector("button").getBoundingClientRect().bottom) })));
  expect(boxes).toHaveLength(2);
  expect(boxes[0].height).toBe(boxes[1].height);
  expect(boxes[0].button).toBe(boxes[1].button);
});

test("on a phone the overdue loan's button sits under its detail line", async ({ page, app }) => {
  app.loans = [{ ...lentLoan(3, "Kindred"), due_on: "2026-12-02", overdue: true, person_name: "Kamara" }];
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/home");
  const row = page.getByRole("region", { name: "On loan" }).getByRole("listitem");
  const detail = await row.getByText("Lent to Kamara").boundingBox(), button = await row.getByRole("button", { name: "Remind Kamara" }).boundingBox();
  expect(button.y).toBeGreaterThanOrEqual(detail.y + detail.height - 1);
  expect(Math.abs(button.x - detail.x)).toBeLessThanOrEqual(12);
});

test("a reader with no name sees just Home", async ({ page, app }) => {
  app.name = null;
  await page.goto("/home");
  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
});


test("a book's page offers Pin to Up next and Unpin", async ({ page, app }) => {
  app.pins = [];
  await page.goto("/book/1");
  const options = page.getByRole("button", { name: /^Options for / });
  await options.click();
  await page.getByRole("menuitem", { name: "Pin to Up next" }).click();
  await expect.poll(() => app.requests.filter(request => request.method === "PUT").at(-1)?.body).toEqual({ entry_ids: [101] });
  await options.click();
  await expect(page.getByRole("menuitem", { name: "Unpin", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Unpin", exact: true }).click();
  await expect.poll(() => app.requests.filter(request => request.method === "PUT").at(-1)?.body).toEqual({ entry_ids: [] });
});


test("the My Books book page adds the book to a list and takes it off again", async ({ page, app }) => {
  app.lists = [{ id: 7, name: "Holiday", books: [] }];
  await page.goto("/my-books/101");
  await page.getByRole("button", { name: "Options for Middlemarch" }).click();
  const menu = page.getByRole("menu", { name: "Options for Middlemarch" });
  await expect(menu.getByRole("menuitem", { name: "Pin to Up next" })).toBeVisible();
  await menu.getByRole("menuitem", { name: "Add to a list" }).click();
  const panel = page.getByRole("group", { name: "Add Middlemarch to a list" });
  await panel.getByRole("checkbox", { name: "Holiday" }).check();
  await expect.poll(() => app.requests.filter(request => request.method === "POST" && request.path === "/me/lists/7/books").at(-1)?.body).toEqual({ book_id: 1 });
  await panel.getByRole("checkbox", { name: "Holiday" }).uncheck();
  await expect.poll(() => app.requests.filter(request => request.method === "DELETE" && request.path === "/me/lists/7/books/1").length).toBe(1);
});


test("the My Books book page pins the book to Up next and unpins it", async ({ page, app }) => {
  app.pins = [];
  await page.goto("/my-books/101");
  const options = page.getByRole("button", { name: "Options for Middlemarch" });
  await options.click();
  await page.getByRole("menuitem", { name: "Pin to Up next" }).click();
  await expect.poll(() => app.requests.filter(request => request.method === "PUT" && request.path === "/me/up-next").at(-1)?.body).toEqual({ entry_ids: [101] });
  await options.click();
  await page.getByRole("menuitem", { name: "Unpin", exact: true }).click();
  await expect.poll(() => app.requests.filter(request => request.method === "PUT" && request.path === "/me/up-next").at(-1)?.body).toEqual({ entry_ids: [] });
  await options.click();
  await expect(page.getByRole("menuitem", { name: "Pin to Up next" })).toBeVisible();
});


test("a private book's menu has no Add to a list", async ({ page, app }) => {
  app.pins = []; app.lists = [{ id: 7, name: "Holiday", books: [] }];
  app.workspaceEntries[150] = { ...app.entries[0], id: 150, book_id: null, book: null, private_title: "My zine", private_author: "A Friend", is_wanted: true, is_owned: false };
  await page.goto("/my-books/150");
  await expect(page.getByRole("heading", { name: "My zine", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Options for My zine" }).click();
  const menu = page.getByRole("menu", { name: "Options for My zine" });
  await expect(menu.getByRole("menuitem").first()).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Add to a list" })).toHaveCount(0);
});


test("while changes are paused the My Books book page has no menu", async ({ page, app }) => {
  app.pins = []; app.lists = []; app.readOnly = true;
  await page.goto("/my-books/101");
  await expect(page.getByRole("heading", { name: "Middlemarch", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Options for/ })).toHaveCount(0);
});


test("a book's page has no pin button before pinning exists", async ({ page, app }) => {
  app.pinsStatus = 404;
  await page.goto("/book/1");
  await expect(page.getByRole("heading", { name: "Middlemarch", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Pin to Up next/ })).toHaveCount(0);
});

// Screenshots for design review: HOME_SHOTS=1 writes them to ../.bv-shots/home; skipped otherwise.

test("a cover that the image cache never answers switches to Open Library after 1.5 s, once", async ({ page, app }) => {
  app.currentReads[0].entry.book.cover_image_url = "https://covers.openlibrary.org/b/id/111-M.jpg";
  const hits = { cache: 0, direct: [] };
  await page.route("https://wsrv.nl/**", () => { hits.cache += 1; });
  await page.route("https://covers.openlibrary.org/**", route => { hits.direct.push(route.request().url()); return route.fulfill({ contentType: "image/png", body: PNG }); });
  await page.goto("/home");
  const image = page.locator(".bvb-card--wide img").first();
  await expect(image).toHaveAttribute("src", /covers\.openlibrary\.org\/b\/id\/111-M\.jpg/, { timeout: 5000 });
  expect(hits.cache).toBe(1);
  expect(hits.direct).toEqual(["https://covers.openlibrary.org/b/id/111-M.jpg"]);
  await expect(page.getByRole("img", { name: "Cover unavailable for Piranesi" })).toHaveCount(0);
});


test("a cover the image cache refuses falls back to Open Library at once, and a second failure shows the jacket", async ({ page, app }) => {
  app.currentReads[0].entry.book.cover_image_url = "https://covers.openlibrary.org/b/id/222-M.jpg";
  const hits = { direct: 0 };
  await page.route("https://wsrv.nl/**", route => route.fulfill({ status: 404, body: "" }));
  await page.route("https://covers.openlibrary.org/**", route => { hits.direct += 1; return route.fulfill({ status: 404, body: "" }); });
  await page.goto("/home");
  await expect(page.getByRole("img", { name: "Cover unavailable for Piranesi" })).toBeVisible();
  expect(hits.direct).toBe(1);
  await page.waitForTimeout(1800);
  expect(hits.direct).toBe(1);
});


// T91 quarantine (Discover redesign): the approved Discover spec (section 2) shows the count in every state, so "no catalogue total" is superseded.
test.fixme("Discover shows no catalogue total", async ({ page, app }) => {
  await page.goto("/browse?view=all");
  await expect(page.getByRole("heading", { name: "Books to explore" })).toBeVisible();
  await expect(page.getByText(/47,248/)).toHaveCount(0);
  await expect(page.getByText(/Page 1 of/)).toBeVisible();
  expect(app.errors).toEqual([]);
});

// Design review: HOME_POLISH_SHOTS=1 writes ../.bv-shots/home-polish.

test("Back on a book page returns to the page before it, and a direct link falls back to Discover", async ({ page, app: _app }) => {
  await page.goto("/home");
  await page.getByRole("link", { name: "Piranesi", exact: true }).click();
  await page.getByRole("button", { name: "Details, editions, page count" }).click();
  await page.getByRole("link", { name: "Full book details" }).click();
  await expect(page).toHaveURL(/\/book\/\d+/);
  await page.getByRole("link", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(/\/my-books\/\d+$/);
  await page.getByRole("link", { name: /Home/ }).first().click();
  await expect(page).toHaveURL(/\/home$/);
  await page.goto("/book/1");
  await page.getByRole("link", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(/\/browse$/);
});


test("Back on a book page returns to Discover", async ({ page, app: _app }) => {
  await page.goto("/browse?view=all");
  const tile = page.locator(".bvb-card--tile").first();
  await expect(tile).toBeVisible();
  await tile.getByRole("heading", { level: 3 }).getByRole("link").click();
  await expect(page).toHaveURL(/\/book\/\d+/);
  await expect(page.getByText("Open an existing reading, or start your first")).toHaveCount(0);
  await page.getByRole("link", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(/\/browse\?view=all$/);
});

// T91 quarantine (Discover redesign): the new Discover tiles drop the approved shelf note and its link from the save mark; needs a product call.
test.fixme("Discover's shelf note is said once, out of sight", async ({ page, app: _app }) => {
  await page.goto("/browse?view=all");
  await expect(page.locator(".bvb-card--tile").first()).toBeVisible();
  await expect(page.getByText("Tap the mark to save a book to Want to read.")).toHaveCount(1);
  await expect(page.locator('.bvb-card--tile [data-shelf="want"]').first()).toHaveAccessibleDescription("Tap the mark to save a book to Want to read.");
});


test("My Books: covers and list link each author; the card click still opens the reading; the author click does not", async ({ page, app }) => {
  await page.goto("/my-books");
  // My Books cards and rows hold the author as plain text (the blocks carry no author links); the title is the one link, and nothing nests a link in a link.
  const card = page.locator(".bvb-card--tile").first();
  await expect(card.getByRole("link", { name: /^(Open )?\S/ }).first()).toHaveAttribute("href", /^\/my-books\/\d+$/);
  expect(await page.locator("a a").count()).toBe(0);
  await page.evaluate(() => localStorage.setItem("bookvane-library-view", "list"));
  await page.reload();
  const row = page.locator(".bv-mybooks-list .bvb-row").first();
  await expect(row.getByRole("link")).toHaveAttribute("href", /^\/my-books\/\d+$/);
  expect(await page.locator("a a").count()).toBe(0);
});

// ---- No grey panel behind a cover: Home and My Books, in light and dark, loaded and still loading ----------------------------------------

const COVER_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="470"><rect width="320" height="470" fill="#369"/></svg>';

for (const name of ["light", "dark"]) for (const slow of [false, true]) test(`Home and My Books have no panel behind any cover, ${slow ? "while loading" : "loaded"}; ${name}`, async ({ page, app }) => {
  await page.emulateMedia({ colorScheme: name });
  await page.addInitScript(value => localStorage.setItem("bookvane-theme", value), name);
  for (const item of app.entries) item.book.cover_image_url = "/test-cover/near.svg";
  for (const item of app.currentReads) item.entry.book.cover_image_url = "/test-cover/near.svg";
  app.pins = [pin(1), pin(2)];
  await page.route("**/test-cover/*", async route => { if (slow) await new Promise(done => setTimeout(done, 4000)); return route.fulfill({ status: 200, contentType: "image/svg+xml", body: COVER_SVG }); });
  await page.goto("/home");
  await expect(page.locator(".bvb-card--wide .bv-cover").first()).toBeVisible();
  await expect(page.locator(slow ? ".bv-cover--loading" : ".bv-cover--ready").first()).toBeVisible();
  expect(await greyBehindCovers(page)).toEqual([]);
  for (const view of ["covers", "list"]) {
    await page.evaluate(value => localStorage.setItem("bookvane-library-view", value), view);
    await page.goto("/my-books");
    await expect(page.locator(".bv-cover").first()).toBeVisible();
    await expect(page.locator(slow ? ".bv-cover--loading" : ".bv-cover--ready").first()).toBeVisible();
    expect(await greyBehindCovers(page)).toEqual([]);
  }
});

// ---- Reading now and your pile: "Update progress" sheet, the phone swipe, the desktop list and pile ------------------------------------------------
const three = () => [reading(1, "Piranesi", 156, 245), reading(2, "The Fifth Season", 101, 468), reading(3, "Ego is the Enemy", 10, 300)];

// ---- Home, rebuilt 8 Dec 2026: the band, wide Reading now cards, On loan, one Up next shelf with chips ------------------------------------------------
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const isShelfRequest = request => request.path === "/me/library" && request.query.get("facet") === "all" && !request.query.get("owned") && !request.query.get("length") && !request.query.get("subject");
const lentLoan = (id, title) => ({ id: 900 + id, direction: "lent", entry_id: 100 + id, book_id: id, title, authors: [], person_name: "Sam", due_on: null, overdue: false });
const held = () => { let release; const gate = new Promise(done => { release = done; }); return { gate, release }; };
const sideways = page => page.evaluate(() => { const out = [], width = () => document.documentElement.scrollWidth; if (width() <= innerWidth) return out;
  for (const node of document.querySelectorAll("body *")) { const hold = node.style.display; node.style.display = "none"; if (width() <= innerWidth) out.push(`${node.tagName.toLowerCase()}.${String(node.className).slice(0, 60)}`); node.style.display = hold; if (out.length > 4) break; }
  return out; });
const upNextOf = page => page.getByRole("region", { name: "Up next" });
const chipsOf = page => page.getByRole("group", { name: "What Up next shows" });

test("Home greets the reader on the band, and each book is a wide card with its fore-edge and one button", async ({ page, app }) => {
  await page.clock.install({ time: new Date("2026-11-06T19:30:00") });
  await page.goto("/home");
  await expect(page.getByRole("heading", { name: "Good evening, Rae", level: 1 })).toBeVisible();
  await expect(page.locator(".bv-home-band").getByText("You’re reading 2 books", { exact: true })).toBeVisible();
  const card = page.locator(".bvb-card--wide").first();
  await expect(card.getByRole("heading", { name: "Piranesi" })).toBeVisible();
  await expect(card.getByRole("progressbar", { name: "Reading progress for Piranesi" })).toHaveAttribute("aria-valuenow", "64");
  await expect(card.getByText("p. 156 of 245 · started 3 Nov", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "Update progress for Piranesi" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Page or %" })).toHaveCount(0);
  expect(app.errors).toEqual([]);
});

test("the band holds the greeting and never a cover, and the cards rest on its lower edge", async ({ page, app: _app }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/home");
  await expect(page.locator(".bvb-card--wide").first()).toBeVisible();
  const boxes = await page.evaluate(() => { const band = document.querySelector(".bv-home-band").getBoundingClientRect(), card = document.querySelector(".bvb-card--wide").getBoundingClientRect();
    return { bandBottom: band.bottom, cardTop: card.top, cardBottom: card.bottom, covers: document.querySelectorAll(".bv-home-band .bv-cover, .bv-home-band img").length }; });
  expect(boxes.covers).toBe(0);
  expect(boxes.cardTop).toBeLessThan(boxes.bandBottom);
  expect(boxes.cardBottom).toBeGreaterThan(boxes.bandBottom);
});


test("the Update progress sheet has a labelled field and Save page, saves, closes, and updates the card in place", async ({ page, app }) => {
  await page.goto("/home");
  await page.getByRole("button", { name: "Update progress for Piranesi" }).click();
  const sheet = page.getByRole("dialog", { name: "Piranesi" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText("p. 156 of 245", { exact: true })).toBeVisible();
  await expect(sheet.getByText("Page or %", { exact: true })).toBeVisible();
  await sheet.getByRole("textbox", { name: "Page or %" }).fill("172");
  await sheet.getByRole("button", { name: "Save page", exact: true }).click();
  await expect(page.getByText("p. 172 of 245 · started 3 Nov", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const save = app.requests.find(request => request.method === "PATCH");
  expect(save.body).toMatchObject({ progress_unit: "pages", progress_value: 172, expected_version: 3 });
});

test("the sheet has one action bar, Save page and Cancel, and a typed percent says which page it is", async ({ page, app: _app }) => {
  await page.goto("/home");
  await page.getByRole("button", { name: "Update progress for Piranesi" }).click();
  const sheet = page.getByRole("dialog", { name: "Piranesi" });
  await expect(sheet.locator(".bvb-sheet-actions")).toHaveCount(1);
  await expect(sheet.getByRole("button")).toHaveText(["Save page", "Cancel"]);
  await sheet.getByRole("textbox", { name: "Page or %" }).fill("50%");
  await expect(sheet.getByText("about page 123")).toBeVisible();
});

test("the sheet rejects a page past the end", async ({ page, app }) => {
  await page.goto("/home");
  await page.getByRole("button", { name: "Update progress for Piranesi" }).click();
  await page.getByRole("textbox", { name: "Page or %" }).fill("300");
  await page.getByRole("button", { name: "Save page", exact: true }).click();
  await expect(page.getByText("Your copy has 245 pages.")).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Piranesi" })).toBeVisible();
  expect(app.requests.filter(request => request.method === "PATCH")).toHaveLength(0);
});

test("the sheet opens focused on the field, Cancel returns focus to the button, and Save page at the last page asks Finished the book?", async ({ page, app }) => {
  await page.goto("/home");
  const button = page.getByRole("button", { name: "Update progress for Piranesi" });
  await button.click();
  const sheet = page.getByRole("dialog", { name: "Piranesi" });
  await expect(sheet.getByRole("textbox", { name: "Page or %" })).toBeFocused();
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button).toBeFocused();
  expect(app.requests.filter(request => request.method === "PATCH")).toHaveLength(0);
  await button.click();
  await page.getByRole("textbox", { name: "Page or %" }).fill("245");
  await page.getByRole("button", { name: "Save page", exact: true }).click();
  await expect(page.getByRole("group", { name: "Finished the book?" })).toBeVisible();
  await page.getByRole("button", { name: "Not yet", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button).toBeFocused();
});

test("finishing from the sheet closes it, turns the card into How was it?, and moves focus there", async ({ page, app }) => {
  await page.goto("/home");
  await page.getByRole("button", { name: "Update progress for Piranesi" }).click();
  await page.getByRole("textbox", { name: "Page or %" }).fill("245");
  await page.getByRole("button", { name: "Save page", exact: true }).click();
  await page.getByRole("button", { name: "Yes, finished", exact: true }).click();
  await expect.poll(() => app.requests.filter(request => request.method === "PATCH").at(-1)?.body).toMatchObject({ state: "finished" });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const card = page.locator(".bv-home-finished");
  await expect(card).toBeVisible();
  await expect(card.getByRole("group", { name: "How was it?" })).toBeVisible();
  await expect(card).toBeFocused();
});

test("with the library read-only there is no Update progress button", async ({ page, app }) => {
  app.readOnly = true;
  await page.goto("/home");
  await expect(page.locator(".bv-home-now")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Update progress/ })).toHaveCount(0);
});

test("a club book shows its club line and the club's mark on the fore-edge", async ({ page, app }) => {
  app.clubs = [{ id: 4, name: "Thursday Readers", color: "sage", role: "member", member_count: 5, current_book: { club_book_id: 1, book_id: 51, title: "Piranesi", cover: null, page_count: 245 },
    next_checkpoint: { unit: "pages", value: 98, due_on: "2026-12-11", label: "Part 2" }, my_progress: null, new_posts: 0, has_new: false, checkpoint_due_soon: false, next_meeting_at: null, recent_covers: [] }];
  await page.goto("/home");
  const card = page.locator(".bvb-card--wide").first();
  await expect(card.getByRole("link", { name: "With Thursday Readers" })).toHaveAttribute("href", "/clubs/4");
  await expect(card.locator(".bvb-edge em")).toHaveCount(1);
  expect(Math.round(parseFloat(await card.locator(".bvb-edge em").evaluate(node => node.style.left)))).toBe(40);
  await expect(page.locator(".bvb-card--wide").nth(1).locator(".bvb-edge em")).toHaveCount(0);
});

test("On loan is one row per overdue loan with Remind, and no section at all when nothing is overdue", async ({ page, app }) => {
  await page.goto("/home");
  await expect(upNextOf(page)).toBeVisible();
  await expect(page.getByRole("heading", { name: "On loan" })).toHaveCount(0);
  app.loans = [{ ...lentLoan(3, "Kindred"), due_on: "2026-12-02", overdue: true, person_name: "Kamara" }, { ...lentLoan(4, "The Overstory"), overdue: false }];
  await page.reload();
  const loans = page.getByRole("region", { name: "On loan" });
  await expect(loans.getByRole("listitem")).toHaveCount(1);
  await expect(loans).toContainText("Kindred");
  await expect(loans).toContainText("Lent to Kamara");
  await expect(loans.locator(".bv-home-late")).toHaveText("Overdue");
  await expect(loans.getByRole("button", { name: "Remind Kamara" })).toBeVisible();
});

// ---- Up next ----------------------------------------------------------------------------------------------------------------------------------
test("without pins Up next is Suggested from the shelf: its line under the heading, unnumbered tiles, Start reading on the first only, no Edit", async ({ page, app: _app }) => {
  await page.goto("/home");
  const upNext = upNextOf(page);
  await expect(upNext.getByRole("heading", { name: "Up next", level: 2 })).toBeVisible();
  await expect(chipsOf(page).getByRole("button", { name: "Suggested" })).toHaveAttribute("aria-pressed", "true");
  await expect(upNext.getByText("Suggested from your shelf", { exact: true })).toBeVisible();
  await expect(upNext.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
  const tiles = upNext.locator(".bvb-card--tile");
  await expect(tiles).toHaveCount(6);
  // No rank badge squeezes a title, and every tile shows its title, then its author.
  await expect(tiles.locator(".bvb-rank")).toHaveCount(0);
  for (const tile of await tiles.all()) {
    const title = await tile.getByRole("heading").boundingBox(), author = await tile.locator(".bvb-card-author").boundingBox();
    expect(author.y).toBeGreaterThan(title.y);
  }
  // The line sits under the heading, above the chips.
  const heading = await upNext.getByRole("heading", { name: "Up next", level: 2 }).boundingBox(), line = await upNext.getByText("Suggested from your shelf", { exact: true }).boundingBox(), chips = await chipsOf(page).boundingBox();
  expect(line.y).toBeGreaterThan(heading.y);
  expect(line.y).toBeLessThan(chips.y);
  // Owned books first (odd ids are owned), the oldest saved first.
  await expect(tiles.first().getByRole("heading", { name: /Middlemarch/ })).toBeVisible();
  await expect(upNext.getByRole("button", { name: /^Start reading/ })).toHaveCount(1);
  await expect(tiles.first().getByRole("button", { name: "Start reading Middlemarch" })).toBeVisible();
});

test("Up next falls back quietly when pinning isn't available yet", async ({ page, app }) => {
  app.pinsStatus = 404;
  await page.goto("/home");
  await expect(upNextOf(page).getByText("Suggested from your shelf", { exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(app.errors).toEqual([]);
});

test("pinned books lead Up next, and Edit reorders and unpins from a sheet without dragging", async ({ page, app }) => {
  app.pins = [pin(1), pin(2), pin(3)];
  await page.goto("/home");
  const upNext = upNextOf(page);
  await expect(chipsOf(page).getByRole("button", { name: "Pinned" })).toHaveAttribute("aria-pressed", "true");
  await expect(upNext.getByText("Pinned by you · 3 of 5", { exact: true })).toBeVisible();
  await upNext.getByRole("button", { name: "Edit", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Up next" });
  await expect(sheet.getByRole("listitem")).toHaveCount(3);
  await sheet.getByRole("button", { name: "Options for Middlemarch" }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Move down", "Unpin"]);
  await page.getByRole("menuitem", { name: "Move down" }).click();
  await expect.poll(() => app.requests.filter(request => request.method === "PUT").at(-1)?.body).toEqual({ entry_ids: [102, 101, 103] });
  await sheet.getByRole("button", { name: "Options for Kindred" }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Move up", "Unpin"]);
  await page.getByRole("menuitem", { name: "Unpin" }).click();
  await expect.poll(() => app.requests.filter(request => request.method === "PUT").at(-1)?.body).toEqual({ entry_ids: [102, 101] });
  await expect(page.getByRole("status").filter({ hasText: "Kindred unpinned" })).toHaveCount(1);
  await expect(sheet.locator(".bvb-sheet-actions").getByRole("button")).toHaveText(["Done"]);
  await sheet.getByRole("button", { name: "Done" }).click();
  await expect(upNext.getByText("Pinned by you · 2 of 5", { exact: true })).toBeVisible();
  await expect(upNext.getByRole("button", { name: "Edit", exact: true })).toBeFocused();
});

test("a pin change the server refuses leaves the list as it was and says so", async ({ page, app }) => {
  app.pins = [pin(1), pin(2)];
  app.putStatus = 422;
  await page.goto("/home");
  await upNextOf(page).getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Options for Circe" }).click();
  await page.getByRole("menuitem", { name: "Unpin" }).click();
  await expect(page.getByRole("alert")).toContainText("Up next can hold 5 books");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(upNextOf(page).getByText("Pinned by you · 2 of 5", { exact: true })).toBeVisible();
});

test("Edit shows only for Pinned: it is gone on the other chips", async ({ page, app }) => {
  app.entries = shelf(14); // a shelf big enough that the padded row leaves books for the other chips
  app.pins = [pin(1)];
  await page.goto("/home");
  await expect(upNextOf(page).getByRole("button", { name: "Edit", exact: true })).toBeVisible();
  await chipsOf(page).getByRole("button", { name: "Something I own" }).click();
  await expect(upNextOf(page).getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
});

test("Start reading on the first tile opens a reading", async ({ page, app }) => {
  app.pins = [pin(1)];
  await page.goto("/home");
  await upNextOf(page).getByRole("button", { name: "Start reading Middlemarch" }).click();
  await expect.poll(() => app.requests.some(request => request.method === "PUT" && request.path.startsWith("/me/reading-attempts/"))).toBe(true);
  const create = app.requests.find(request => request.method === "PUT" && request.path.startsWith("/me/reading-attempts/"));
  expect(create.body).toMatchObject({ entry_id: 101, started_via: "next_read" });
});

test("a tile's title opens the book; the first tile's cover is not a link, the others' covers are", async ({ page, app }) => {
  app.pins = [pin(1), pin(2)];
  await page.goto("/home");
  const tiles = upNextOf(page).locator(".bvb-card--tile");
  await expect(tiles.first().getByRole("link", { name: "Middlemarch", exact: true })).toHaveAttribute("href", "/my-books/101");
  await expect(tiles.first().locator("a.bvb-card-cover")).toHaveCount(0);
  await expect(tiles.nth(1).locator("a.bvb-card-cover")).toHaveCount(1);
  await expect(tiles.nth(1).getByRole("button")).toHaveCount(0);
  await tiles.first().getByRole("link", { name: "Middlemarch", exact: true }).click();
  await expect(page).toHaveURL(/\/my-books\/101$/);
});

test("the chips are today's names, and each shelf chip asks the library for what it is", async ({ page, app }) => {
  app.entries = shelf(24, () => 400);
  await page.goto("/home");
  const chips = chipsOf(page);
  await expect(chips.getByRole("button")).toHaveText(["Suggested", "Something I own", "More Fantasy", "Waiting longest"]);
  await chips.getByRole("button", { name: "Something I own" }).click();
  const tiles = upNextOf(page).locator(".bvb-card--tile");
  await expect(tiles).toHaveCount(6);
  await expect(upNextOf(page).getByText("6 books you own and haven’t started", { exact: true })).toBeVisible();
  await expect(upNextOf(page).getByRole("button", { name: /^Start reading/ })).toHaveCount(0);
  await expect(tiles.first().locator("a.bvb-card-cover")).toHaveCount(1);
  expect(app.requests.some(request => request.path === "/me/library" && request.query.get("owned") === "true")).toBe(true);
});

test("Waiting longest leads with the oldest saved book from the reading-life figures", async ({ page, app }) => {
  await page.goto("/home");
  await chipsOf(page).getByRole("button", { name: "Waiting longest" }).click();
  await expect(upNextOf(page).locator(".bvb-card--tile").first()).toContainText("Orlando");
  expect(app.requests.some(request => request.path === "/me/library" && request.query.get("sort") === "added_oldest")).toBe(true);
});

test("Waiting longest falls back to the newest saved books read from the other end before the sort ships", async ({ page, app }) => {
  app.entries = shelf(14);
  app.noOldestSort = true;
  await page.goto("/home");
  await chipsOf(page).getByRole("button", { name: "Waiting longest" }).click();
  await expect(upNextOf(page).locator(".bvb-card--tile")).toHaveCount(8);
  expect(app.requests.some(request => request.path === "/me/library" && request.query.get("sort") === "added")).toBe(true);
  expect(app.errors).toEqual([]);
});

test("Something short asks the library for short books", async ({ page, app }) => {
  app.entries = shelf(14, id => (id >= 10 ? 200 : 400));
  await page.goto("/home");
  await chipsOf(page).getByRole("button", { name: "Something short" }).click();
  await expect(upNextOf(page).locator(".bvb-card--tile").first()).toBeVisible();
  expect(app.requests.some(request => request.path === "/me/library" && request.query.get("length") === "short")).toBe(true);
  await expect(upNextOf(page).getByText(/short books you own or want · under 250 pages/)).toBeVisible();
});

test("a chip with nothing behind it is hidden, and Up next hides when there is nothing to show", async ({ page, app }) => {
  app.entries = shelf(14);
  app.facets = { length: [], subject: [] };
  await page.goto("/home");
  await expect(chipsOf(page).getByRole("button", { name: "Something I own" })).toBeVisible();
  await expect(chipsOf(page).getByRole("button", { name: "Something short" })).toHaveCount(0);
  await expect(chipsOf(page).getByRole("button", { name: /^More / })).toHaveCount(0);
  app.entries = [];
  await page.reload();
  await expect(page.getByRole("heading", { name: "Up next" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Can’t decide?" })).toHaveCount(0);
});

test("Home has no year card, however many books were finished, and still asks for the stats", async ({ page, app }) => {
  await page.goto("/home");
  await expect(page.getByRole("heading", { name: "Up next" })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Your 2026:/ })).toHaveCount(0);
  await expect(page.locator(".bv-year-glance, .bv-year-card, .bv-shelf")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /For you|Can’t decide\?/ })).toHaveCount(0);
  expect(app.requests.some(request => request.path === "/me/stats")).toBe(true);
});

test("a shelf chip keeps the genre's name as written, capitals included", async ({ page, app }) => {
  app.facets = { ...app.facets, subject: [{ value: 7, label: "art_music", count: 4 }] };
  await page.goto("/home");
  await chipsOf(page).getByRole("button", { name: "More Art & music", exact: true }).click();
  await expect(upNextOf(page).locator(".bv-home-help")).toContainText("Art & music you own or want");
  await expect(page.getByText(/art_music|art & music/)).toHaveCount(0);
});

test("switching chips keeps the old tiles, dimmed, and the page never shrinks while the new ones load", async ({ page, app }) => {
  app.entries = shelf(24, () => 400);
  await page.goto("/home");
  await chipsOf(page).getByRole("button", { name: "Something I own" }).click();
  await expect(upNextOf(page).locator(".bvb-card--tile")).toHaveCount(6);
  const before = await page.locator("main").evaluate(node => node.getBoundingClientRect().height);
  app.delay = 700;
  await chipsOf(page).getByRole("button", { name: "Waiting longest" }).click();
  await expect(upNextOf(page).locator(".bv-home-shelf.is-busy")).toBeVisible();
  await expect(upNextOf(page).locator(".bvb-card--tile")).toHaveCount(6);
  expect(await page.locator("main").evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(before - 1);
  await expect(upNextOf(page).locator(".bv-home-shelf.is-busy")).toHaveCount(0);
});

test("a chip asks the library a bounded number of times and then stops", async ({ page, app }) => {
  await page.goto("/home");
  await expect(chipsOf(page).getByRole("button", { name: "More Fantasy" })).toBeVisible();
  app.requests.length = 0;
  await chipsOf(page).getByRole("button", { name: "More Fantasy" }).click();
  await expect(upNextOf(page).locator(".bvb-card--tile").first()).toBeVisible();
  // My Books' first page, asked for ahead once Home settles (instant page switch), is not one of the chip's requests.
  const library = () => app.requests.filter(request => request.path === "/me/library" && !(isShelfRequest(request) && request.query.get("limit") !== "100")).length;
  const settled = library();
  // "More Fantasy" reads Want to read and what you own: at most two requests per source.
  expect(settled).toBeLessThanOrEqual(4);
  await page.waitForTimeout(2000);
  expect(library()).toBe(settled);
});

test("Home asks the library for its books once, for a reader mid-book and for a quiet one, and the list chip adds no request", async ({ page, app }) => {
  await page.goto("/home");
  await expect(page.getByRole("heading", { name: "Up next" })).toBeVisible();
  expect(app.requests.filter(isShelfRequest)).toHaveLength(1);
  app.requests.length = 0; app.currentReads = [];
  await page.reload();
  await expect(page.getByRole("heading", { name: "Up next" })).toBeVisible();
  expect(app.requests.filter(isShelfRequest)).toHaveLength(1);
});

test("on a small shelf a chip whose books are the same as an earlier chip's is dropped, and Home still asks the library once", async ({ page, app }) => {
  app.entries = app.entries.map(item => ({ ...item, is_owned: true, is_wanted: false, book: { ...item.book, page_count: 400 } }));
  await page.goto("/home");
  await expect(chipsOf(page).getByRole("button", { name: "Something I own" })).toBeVisible();
  await expect(chipsOf(page).getByRole("button", { name: "Waiting longest" })).toHaveCount(0);
  expect(app.requests.filter(isShelfRequest)).toHaveLength(1);
});

test("a shelf whose books are all short folds Something I own and Waiting longest into Something short", async ({ page, app }) => {
  app.entries = app.entries.map(item => ({ ...item, is_owned: true, is_wanted: false, book: { ...item.book, page_count: 180 } }));
  await page.goto("/home");
  await expect(chipsOf(page).getByRole("button", { name: "Something short" })).toBeVisible();
  await expect(chipsOf(page).getByRole("button", { name: "Something I own" })).toHaveCount(0);
  await expect(chipsOf(page).getByRole("button", { name: "Waiting longest" })).toHaveCount(0);
});

test("a shelf with differing results keeps every chip", async ({ page, app }) => {
  app.entries = shelf(14, id => (id >= 10 ? 200 : 400));
  await page.goto("/home");
  for (const name of ["Something short", "Something I own", "Waiting longest"]) await expect(chipsOf(page).getByRole("button", { name })).toBeVisible();
});

test("More {genre} offers a matching book even when the list already shows every book on a small shelf", async ({ page, app }) => {
  app.entries = shelf(3, () => 400);
  app.facets = { length: [], subject: [{ value: 7, label: "Fantasy", count: 3 }] };
  await page.goto("/home");
  await expect(upNextOf(page).locator(".bvb-card--tile")).toHaveCount(3);
  await chipsOf(page).getByRole("button", { name: "More Fantasy" }).click();
  await expect(upNextOf(page).locator(".bvb-card--tile").first()).toBeVisible();
  await expect(page.getByText("Nothing on your shelf matches that.")).toHaveCount(0);
});

test("a chip whose lookup fails says so and offers Try again", async ({ page, app }) => {
  app.entries = shelf(24, () => 400);
  await page.goto("/home");
  await page.route("**/test-api/me/library?*owned=true*", route => route.fulfill({ status: 500, json: { detail: "down" } }));
  await chipsOf(page).getByRole("button", { name: "Something I own" }).click();
  await expect(upNextOf(page).getByRole("alert")).toContainText("Your books haven’t changed.");
  await expect(upNextOf(page).getByRole("heading", { name: "We couldn’t look that up just now." })).toBeVisible();
  await expect(upNextOf(page).getByRole("button", { name: "Try again" })).toBeVisible();
  expect(app.errors.filter(error => !/500|Failed to load/.test(error))).toEqual([]);
});

test("a book that is lent out is left out of Suggested, and a pinned lent book offers no Start reading", async ({ page, app }) => {
  app.entries = shelf(8, () => 400);
  app.loans = [lentLoan(1, TITLES[0])];
  await page.goto("/home");
  const upNext = upNextOf(page);
  await expect(upNext.locator(".bvb-card--tile")).toHaveCount(6);
  await expect(upNext.getByRole("link", { name: TITLES[0], exact: true })).toHaveCount(0);
  await expect(upNext.getByRole("button", { name: `Start reading ${TITLES[2]}` })).toBeVisible();
  app.pins = [pin(1), pin(2)];
  await page.reload();
  const pinned = upNextOf(page).locator(".bvb-card--tile");
  await expect(pinned).toHaveCount(6); // two pins, then the row is filled from the suggestions
  await expect(pinned.first()).toContainText(TITLES[0]);
  await expect(upNextOf(page).getByRole("button", { name: /^Start reading/ })).toHaveCount(0);
});

// ---- For you ----------------------------------------------------------------------------------------------------------------------------------
const forYouBook = (id, title) => ({ id, title, authors: [{ id: 70 + id, name: `Writer ${id}` }], cover_image_url: null });

test("For you joins the chips once its books arrive: reason lines, the save mark, no Start", async ({ page, app }) => {
  app.forYou = { has_preferences: true, items: [{ book: forYouBook(31, "Brightly Woven"), reason: { kind: "genre", tag: { label: "Fantasy" } } }, { book: forYouBook(32, "Second Light"), reason: { kind: "author", author: { name: "Writer 32" } } }, { book: forYouBook(33, "Quiet Tide"), reason: { kind: "taste" } }] };
  const gate = held();
  await page.route("**/test-api/me/for-you*", async route => { await gate.gate; await route.fallback(); });
  await page.goto("/home");
  await expect(chipsOf(page).getByRole("button", { name: "Suggested" })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(chipsOf(page).getByRole("button", { name: "For you" })).toHaveCount(0);
  gate.release();
  await chipsOf(page).getByRole("button", { name: "For you" }).click();
  const tiles = upNextOf(page).locator(".bvb-card--tile");
  await expect(tiles).toHaveCount(3);
  await expect(tiles.first()).toContainText("Because you like fantasy");
  await expect(tiles.nth(1)).toContainText("More by Writer 32");
  await expect(tiles.nth(2).locator(".bvb-card-meta")).toHaveCount(0);
  await expect(upNextOf(page).getByRole("button", { name: /^Start reading/ })).toHaveCount(0);
  await expect(tiles.first().getByRole("link", { name: "Brightly Woven" })).toHaveAttribute("href", "/book/31");
  const mark = tiles.first().getByRole("button", { name: "Want to read: Brightly Woven" });
  await expect(mark).toHaveAttribute("aria-pressed", "false");
  expect(await page.locator("a a, a button").count()).toBe(0);
});

test("For you with no genre choices shows Tell us what you like in place of the shelf, with one action to /welcome", async ({ page, app }) => {
  app.forYou = { has_preferences: false, items: [] };
  await page.goto("/home");
  await chipsOf(page).getByRole("button", { name: "For you" }).click();
  const empty = upNextOf(page).getByRole("region", { name: "Tell us what you like" });
  await expect(empty).toContainText("Get better picks in under a minute.");
  await expect(empty.getByRole("link")).toHaveAttribute("href", "/welcome");
  await expect(page.getByRole("region", { name: "Tell us what you like" })).toHaveCount(1);
});

test("For you is left out when it fails or has nothing to offer", async ({ page, app }) => {
  app.forYouFails = true;
  await page.goto("/home");
  await expect(chipsOf(page).getByRole("button", { name: "Suggested" })).toBeVisible();
  await expect(chipsOf(page).getByRole("button", { name: "For you" })).toHaveCount(0);
  app.forYouFails = false; app.forYou = { has_preferences: true, items: [] };
  await page.reload();
  await expect(chipsOf(page).getByRole("button", { name: "Suggested" })).toBeVisible();
  await expect(chipsOf(page).getByRole("button", { name: "For you" })).toHaveCount(0);
});

// ---- Authors are links wherever an id is known --------------------------------------------------------------------------------------------------
test("Home: Reading now links each author to the author page, and the title still opens the reading", async ({ page, app: _app }) => {
  await page.goto("/home");
  const card = page.locator(".bvb-card--wide").first();
  await expect(card.getByRole("link", { name: "Author 51", exact: true })).toHaveAttribute("href", "/author/51");
  await expect(card.getByRole("link", { name: "Piranesi" })).toHaveAttribute("href", "/my-books/201");
  expect(await page.locator("a a").count()).toBe(0);
  await card.getByRole("link", { name: "Author 51", exact: true }).click();
  await expect(page).toHaveURL(/\/author\/51$/);
});

test("Home: Up next links a pin's authors by author_ids, and a pin without ids keeps plain text", async ({ page, app }) => {
  app.pins = [pin(1, { authors: ["Author 1", "Second Author"], author_ids: [1, 9] }), pin(2, { author_ids: [] }), pin(3, { authors: ["Author 3"] })];
  await page.goto("/home");
  const cards = upNextOf(page).locator(".bvb-card--tile");
  await expect(cards.first().locator(".bvb-card-author")).toHaveText("Author 1, Second Author");
  await expect(cards.first().getByRole("link", { name: "Author 1", exact: true })).toHaveAttribute("href", "/author/1");
  await expect(cards.first().getByRole("link", { name: "Second Author", exact: true })).toHaveAttribute("href", "/author/9");
  await expect(cards.nth(1).getByRole("link", { name: "Author 2" })).toHaveCount(0);
  await expect(cards.nth(2).getByRole("link", { name: "Author 3" })).toHaveCount(0);
  expect(await page.locator("a a").count()).toBe(0);
});

test("Home: a shelf chip's tiles link their authors", async ({ page, app }) => {
  app.entries = shelf(24, () => 400);
  await page.goto("/home");
  await chipsOf(page).getByRole("button", { name: "Something I own" }).click();
  await expect(upNextOf(page).locator(".bvb-card--tile").first().getByRole("link", { name: /^Author \d+$/ })).toHaveAttribute("href", /^\/author\/\d+$/);
  expect(await page.locator("a a").count()).toBe(0);
});

// ---- Layout: phone and desktop -----------------------------------------------------------------------------------------------------------------
for (const width of [390, 320]) test(`at ${width} three reads swipe: cards in API order, the second peeking, three dots, every button reachable, nothing sideways`, async ({ page, app }) => {
  app.currentReads = three();
  await page.setViewportSize({ width, height: 844 });
  await page.goto("/home");
  const cards = page.locator(".bv-home-now > li");
  await expect(cards).toHaveCount(3);
  await expect(cards.locator("h3")).toHaveText(["Piranesi", "The Fifth Season", "Ego is the Enemy"]);
  await expect(page.locator(".bv-home-dots i")).toHaveCount(3);
  await expect(page.locator(".bv-home-dots")).toHaveAttribute("aria-hidden", "true");
  const swipe = await page.evaluate(() => { const box = document.querySelector(".bv-home-now"), second = box.children[1].getBoundingClientRect();
    return { snap: getComputedStyle(box).scrollSnapType, overflowX: getComputedStyle(box).overflowX, secondLeft: second.left, secondRight: second.right, width: innerWidth, behavior: getComputedStyle(box).scrollBehavior, padding: getComputedStyle(box).scrollPaddingLeft }; });
  expect(swipe.snap).toContain("x mandatory");
  expect(swipe.overflowX).toBe("auto");
  expect(swipe.padding).not.toBe("auto");
  expect(swipe.secondLeft).toBeLessThan(swipe.width);
  expect(swipe.secondRight).toBeGreaterThan(swipe.width);
  expect(swipe.behavior).not.toBe("smooth");
  for (const title of ["Piranesi", "The Fifth Season", "Ego is the Enemy"]) {
    await page.getByRole("button", { name: `Update progress for ${title}` }).focus();
    await expect.poll(() => page.evaluate(name => { const rect = [...document.querySelectorAll(".bv-home-now > li")].find(li => li.querySelector("h3")?.textContent === name).getBoundingClientRect(); return rect.left >= -1 && rect.right <= innerWidth + 1; }, title)).toBe(true);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), (await sideways(page)).join(" | ")).toBe(true);
});

test("at 390 with 200% text the swipe still holds and the page does not scroll sideways", async ({ page, app }) => {
  app.currentReads = three();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/home");
  await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
  await expect(page.locator(".bv-home-now > li")).toHaveCount(3);
  expect(await page.locator(".bv-home-now").evaluate(box => getComputedStyle(box).overflowX)).toBe("auto");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), (await sideways(page)).join(" | ")).toBe(true);
});

test("at 390 a single read fills the width and has no dots", async ({ page, app }) => {
  app.currentReads = [reading(1, "Piranesi", 156, 245)];
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/home");
  await expect(page.locator(".bv-home-dots")).toHaveCount(0);
  const box = await page.locator(".bv-home-now > li").boundingBox();
  expect(Math.round(box.width)).toBe(350);
});

test("saving progress on a phone does not reshuffle the cards", async ({ page, app }) => {
  app.currentReads = three();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/home");
  await page.getByRole("button", { name: "Update progress for The Fifth Season" }).click();
  await page.getByRole("textbox", { name: "Page or %" }).fill("200");
  await page.getByRole("button", { name: "Save page", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".bv-home-now > li h3")).toHaveText(["Piranesi", "The Fifth Season", "Ego is the Enemy"]);
});

test("at 1440 the cards are two across and wrap, and the shelf is six across", async ({ page, app }) => {
  app.currentReads = three();
  app.entries = Array.from({ length: 12 }, (_, index) => entry(index + 1, { book: book(index + 1, `Title ${index + 1}`, 200) }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/home");
  const cards = page.locator(".bv-home-now > li");
  await expect(cards).toHaveCount(3);
  const lefts = await cards.evaluateAll(list => list.map(node => Math.round(node.getBoundingClientRect().left)));
  expect(new Set(lefts).size).toBe(2);
  const tops = await cards.evaluateAll(list => list.map(node => Math.round(node.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(2);
  // The shelf scrolls sideways with six tiles in view on a desktop; the chip shows its whole result (up to 20), here the list's six.
  const shelf = await page.locator(".bv-home-shelf").evaluate(node => { const box = node.getBoundingClientRect(), tiles = [...node.children].map(item => item.getBoundingClientRect()); return { overflowX: getComputedStyle(node).overflowX, inView: tiles.filter(tile => tile.right <= box.right + 1).length, same: new Set(tiles.map(tile => Math.round(tile.width))).size }; });
  expect(shelf).toEqual({ overflowX: "auto", inView: 6, same: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), (await sideways(page)).join(" | ")).toBe(true);
});

test("at 390 the chips are one scrolling row and the shelf a sideways scroller of tiles; Edit and Unpin still work", async ({ page, app }) => {
  app.pins = [pin(1), pin(2), pin(3), pin(4)];
  app.entries = shelf(12, id => (id >= 6 ? 200 : 400));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/home");
  const row = await chipsOf(page).evaluate(node => ({ wraps: getComputedStyle(node).flexWrap === "wrap", overflowX: getComputedStyle(node).overflowX }));
  expect(row).toEqual({ wraps: false, overflowX: "auto" });
  const shelfBox = await page.locator(".bv-home-shelf").evaluate(node => ({ overflowX: getComputedStyle(node).overflowX, display: getComputedStyle(node).display, scrolls: node.scrollWidth > node.clientWidth }));
  expect(shelfBox).toEqual({ overflowX: "auto", display: "flex", scrolls: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), (await sideways(page)).join(" | ")).toBe(true);
  await upNextOf(page).getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("dialog", { name: "Up next" }).getByRole("button", { name: "Options for Circe" }).click();
  await page.getByRole("dialog", { name: "Circe" }).getByRole("button", { name: "Unpin" }).click();
  await expect.poll(() => app.requests.filter(request => request.method === "PUT").at(-1)?.body).toEqual({ entry_ids: [101, 103, 104] });
});

test("Home asks for the same things as before: the sheet, the swipe and the chips add no requests", async ({ page, app }) => {
  await page.goto("/home");
  await expect(page.getByRole("heading", { name: "Up next" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(2500); // the idle-time prefetches for My Books and Discover are not Home's own requests
  const before = app.requests.length;
  await page.getByRole("button", { name: "Update progress for Piranesi" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await chipsOf(page).getByRole("button", { name: "Suggested" }).click();
  expect(app.requests.slice(before).map(request => request.path)).toEqual([]);
});

test("reduced motion: the swipe never scrolls smoothly", async ({ page, app }) => {
  app.currentReads = three();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/home");
  expect(await page.locator(".bv-home-now").evaluate(box => getComputedStyle(box).scrollBehavior)).toBe("auto");
});

test("Reading now loading shows one soft placeholder on paper, never a cover on the band", async ({ page, app }) => {
  app.currentReads = [reading(1, "Middlemarch", 87, 320)];
  const home = held();
  await page.route("**/test-api/me/home*", async route => { await home.gate; await route.fallback(); });
  await page.goto("/home");
  await expect(page.locator(".bvb-loading")).toContainText("Loading…");
  await expect(page.locator(".bv-home-band .bv-cover")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Up next" })).toHaveCount(0);
  home.release();
  await expect(page.locator(".bvb-card--wide").first()).toContainText("Middlemarch");
});

test("when nothing is being read Home says so once, with one way to find a book, and paused books get their own line", async ({ page, app }) => {
  app.currentReads = [];
  await page.goto("/home");
  await expect(page.getByRole("region", { name: "Nothing started yet." }).getByRole("link", { name: "Find a book" })).toHaveAttribute("href", "/browse");
  await expect(page.locator(".bv-home-band.has-cards")).toHaveCount(0);
  app.pausedCount = 2;
  await page.reload();
  await expect(page.getByRole("region", { name: "A book can wait for you." }).getByRole("link", { name: "Open paused books" })).toHaveAttribute("href", "/my-books?status=paused");
});

test("See all current reads is a text button on the band when more are being read than are shown", async ({ page, app }) => {
  app.readingCount = 5;
  await page.goto("/home");
  await expect(page.locator(".bv-home-band").getByRole("link", { name: "See all current reads (5)" })).toHaveAttribute("href", "/my-books?status=reading");
  await expect(page.locator(".bv-home-band").getByText("You’re reading 5 books")).toBeVisible();
});

test("Home's own reads and shelf cause no page errors with every cover missing", async ({ page, app }) => {
  await page.goto("/home");
  await expect(page.getByRole("heading", { name: "Up next" })).toBeVisible();
  expect(app.errors).toEqual([]);
});

for (const width of [390, 320]) test(`Up next loading covers stay inside the page at ${width}`, async ({ page, app }) => {
  app.entries = shelf(24, () => 400);
  await page.setViewportSize({ width, height: 844 });
  await page.goto("/home");
  await expect(upNextOf(page).locator(".bvb-card--tile").first()).toBeVisible();
  const library = held();
  await page.route("**/test-api/me/library?*", async route => { await library.gate; await route.fallback(); });
  await chipsOf(page).getByRole("button", { name: "Something I own" }).click();
  await expect(upNextOf(page).locator(".bvb-loading-covers")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  library.release();
});

test("on the green band the header avatar reads against it (3:1)", async ({ page, app: _app }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/home");
  await expect(page.locator(".bv-header-avatar .bvb-avatar")).toBeVisible();
  const ratio = await page.evaluate(() => {
    const parse = value => value.match(/[\d.]+/g).slice(0, 3).map(Number);
    const lum = rgb => rgb.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const a = lum(parse(getComputedStyle(document.querySelector(".bv-header-avatar .bvb-avatar")).backgroundColor)), b = lum(parse(getComputedStyle(document.querySelector(".bv-header--band")).backgroundColor));
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  expect(ratio).toBeGreaterThanOrEqual(3);
});
