import { test as base, expect } from "@playwright/test";
import { greyBehindCovers } from "./support/cover-bg.js";
import { installGenres } from "./support/genres.js";
import { mkdirSync, readFileSync } from "node:fs";

// Removed by the 13 Dec profile rebuild, Michael approved ("Your bookcase"): the old hub's visibility pill and Make public sheet, the Overview/Lists tabs, the "Your lists"
// cards and their artwork, the year card and spine shelf (the shelf stays on /reading-life), the "Reading since" line, the bottom Settings row (now in the ≡ menu) and
// the old public page with its year chart. Their tests went with them; the new page's tests are at the end of this file.
// Browser fixtures only: every API request is intercepted, including the profile endpoints (the T24 contract).
const book = (id, title) => ({ id, title, authors: [{ id: 1, name: "Fixture Author" }], tags: [], cover_image_url: null, english_title: null, page_count: 200 });
const BOOKS = [book(1, "The Murder of Roger Ackroyd"), book(2, "Peril at End House"), book(3, "Murder on the Orient Express")];
const ICONS = ["book-open", "coffee", "cat", "feather", "moon", "leaf", "lamp", "glasses", "bird", "mountain", "sun", "library"];
const COLOURS = ["green", "rust", "ink", "mustard", "plum", "sage"];
const month = (...counts) => Array.from({ length: 12 }, (_, index) => counts[index] || 0);
const stats = (overrides = {}) => ({ year: 2026, books_finished: 18, pages_read: 5940, by_month: month(1, 2, 1, 3, 2, 4, 6, 3, 1, 2), top_genres: [{ name: "Mystery", count: 7 }, { name: "Classics", count: 5 }], biggest_month: 7, ...overrides });
const detail = (id, extra = {}) => ({ ...BOOKS[id - 1], status: null, finished_month: null, ...extra });

const test = base.extend({
  app: async ({ page, baseURL }, provide) => {
    const state = {
      requests: [], errors: [], failNext: {}, finished: 1,
      profile: { display_name: "St Michael", bio: "Mysteries, classics, and the odd business book on the train.", initials: "SM", avatar_icon: null, avatar_color: null, handle: null, profile_public: false, show_prompt: false, reading_since: 2026 },
      stats: stats(),
      lists: [{ id: 7, name: "Christie, in order", description: null, is_public: false, book_count: 3, covers: [],
        books: [detail(1, { status: "owned", finished_month: "2026-03" }), detail(2, { status: "want" }), detail(3)] }],
      // The bookcase (13 Dec 2026): own books with pins, the candidates to add, and who is reading now.
      bookcase: [], candidates: [], readingNow: [], bookcaseFails: false,
      takenHandles: ["taken"], suggestion: "st-michael", nextListId: 8,
      publicProfile: { display_name: "Ada Reader", initials: "AR", avatar_icon: "feather", avatar_color: "plum", bio: "Quiet reader.", reading_since: 2025, stats: stats({ books_finished: 2, pages_read: 400, by_month: month(1, 1), biggest_month: 1, top_genres: [] }),
        handle: "ada", counts: { books: 3, lists: 1, books_finished: 2, year: 2026 }, reading_now: [], bookcase: { total: 3, books: BOOKS.map((item, index) => ({ ...item, pinned: index === 0 })) },
        lists: [{ id: 3, name: "Shared list", description: null, book_count: 2, covers: [], previews: [{ id: 1, cover_image_url: null }, { id: 2, cover_image_url: null }] }],
        // Extra fields a mistaken payload might carry; the page must never show them.
        email: "ada@example.com", notes: "Secret note", rating: 5, status: "want" },
      publicList: { id: 3, name: "Shared list", description: "Good ones.", owner: { display_name: "Ada Reader", initials: "AR" }, books: [{ ...BOOKS[0], status: "want", finished_month: "2026-03", notes: "Secret note" }, BOOKS[1]] },
    };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url()), method = route.request().method();
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length);
      const body = ["POST", "PUT", "PATCH"].includes(method) ? route.request().postDataJSON() : null;
      state.requests.push({ path: path + url.search, method, body });
      const reply = (status, json) => route.fulfill({ status, json });
      const fail = (status, code) => reply(status, { detail: { code } });
      const failure = state.failNext[`${method} ${path}`];
      if (failure) { delete state.failNext[`${method} ${path}`]; return failure === "network" ? route.abort() : fail(...failure); }
      if (path === "/events") return route.fulfill({ status: 204, body: "" });
      if (/^\/books\/\d+\/description$/.test(path)) return fail(404, "not_found");
      if (path === "/auth/register" || path === "/auth/login") return reply(200, {});
      if (path === "/auth/logout") { state.guest = true; return reply(200, {}); }
      if (path === "/auth/refresh") return state.guest ? reply(401, {}) : reply(200, {});
      if (path === "/me/reading-capabilities") return reply(200, { enabled: true, writable: true, contract_version: 1, features: { reading_actions: true, reading_export: true, library_import: true } });
      if (path === "/me/home") return reply(200, { current_reads: [], reading_count: 0, paused_count: 0 });
      if (path === "/me/up-next") return reply(200, []); // the Home pins: the page warmers may prefetch them from any page, depending on timing
      if (path === "/me/library/lookup") return reply(200, { items: body.book_ids.map(id => ({ book_id: id, entry_id: null, version: null, is_owned: false, is_wanted: false, reading_state: null })) });
      if (path === "/me/library") return reply(200, { items: [], counts: { all: 0, owned: 0, want: 0, reading: 0, paused: 0, finished: 0, dnf: 0 }, total: url.searchParams.get("facet") === "finished" ? state.finished : 0, next_cursor: null });
      if (/^\/books\/\d+$/.test(path)) return reply(200, BOOKS[Number(path.split("/").at(-1)) - 1] || BOOKS[0]);
      if (path === "/books") return reply(200, { items: BOOKS, total: 3, page: 1, size: 20 });
      // Discover's shelves (the "All" tab, no search or filters) come from GET /discover.
      if (path === "/discover") return reply(200, { personal: true, shelves: [{ key: "for_you", items: BOOKS, query: { for_me: 1 } }] });
      if (path === "/me/profile" && method === "GET") return reply(200, { ...state.profile, bookcase_total: state.bookcase.length, list_count: state.lists.length, books_finished_year: 18, reading_now: state.readingNow });
      if (path === "/me/profile" && method === "PATCH") {
        const next = { ...state.profile };
        if ("handle" in body) { if (body.handle === "admin") return fail(422, "handle_reserved"); if (state.takenHandles.includes(body.handle)) return fail(409, "handle_taken"); next.handle = body.handle || null; }
        if ("display_name" in body) { next.display_name = body.display_name || null; }
        if ("bio" in body) next.bio = body.bio || null;
        if ("show_reading_now" in body) next.show_reading_now = body.show_reading_now;
        for (const [field, allowed] of [["avatar_icon", ICONS], ["avatar_color", COLOURS]]) if (field in body) { if (body[field] && !allowed.includes(body[field])) return fail(422, "invalid_avatar"); next[field] = body[field] || null; }
        if ("profile_public" in body) { if (body.profile_public && !next.handle) return fail(422, "handle_required"); next.profile_public = body.profile_public; }
        if (body.prompted) next.show_prompt = false;
        state.profile = next; return reply(200, next);
      }
      if (path === "/me/profile/handle-suggestion") { if (state.suggestionFails) return fail(500, "down"); return reply(200, { handle: state.profile.handle || state.suggestion }); }
      if (path === "/me/profile/handle-available") {
        const handle = url.searchParams.get("h");
        return reply(200, !/^[a-z0-9-]{3,30}$/.test(handle) ? { available: false, reason: "handle_invalid" } : handle === "admin" ? { available: false, reason: "handle_reserved" } : state.takenHandles.includes(handle) ? { available: false, reason: "handle_taken" } : { available: true });
      }
      if (path === "/me/stats") return reply(200, state.stats);
      if (path === "/me/lists" && method === "GET") return reply(200, state.lists.map(({ books, ...row }) => ({ ...row, has_book: books.some(item => item.id === Number(url.searchParams.get("book_id"))), book_count: books.length, covers: [], previews: books.slice(0, 4).map(item => ({ id: item.id, cover_image_url: item.cover_image_url })) })));
      if (path === "/me/lists" && method === "POST") {
        if (state.lists.length >= 50) return fail(422, "list_limit");
        const created = { id: state.nextListId++, name: body.name, description: null, is_public: false, book_count: 0, covers: [], books: [] }; state.lists.push(created);
        return reply(201, { id: created.id, name: created.name, description: null, is_public: false, book_count: 0, covers: [] });
      }
      const listMatch = path.match(/^\/me\/lists\/(\d+)(\/books(?:\/(\d+))?|\/order)?$/);
      if (listMatch) {
        const list = state.lists.find(item => item.id === Number(listMatch[1]));
        if (!list) return fail(404, "not_found");
        const [, , sub, bookId] = listMatch;
        if (!sub && method === "GET") return reply(200, { id: list.id, name: list.name, description: list.description, is_public: list.is_public, books: list.books });
        if (!sub && method === "PATCH") { Object.assign(list, body); return reply(200, { id: list.id, name: list.name, description: list.description, is_public: list.is_public }); }
        if (!sub && method === "DELETE") { state.lists = state.lists.filter(item => item !== list); return route.fulfill({ status: 204, body: "" }); }
        if (sub === "/books" && method === "POST") { if (list.books.length >= 500) return fail(422, "list_limit"); if (!list.books.some(item => item.id === body.book_id)) list.books.push(detail(body.book_id)); return route.fulfill({ status: 204, body: "" }); }
        if (bookId && method === "DELETE") { list.books = list.books.filter(item => item.id !== Number(bookId)); return route.fulfill({ status: 204, body: "" }); }
        if (sub === "/order") { list.books = body.book_ids.map(id => list.books.find(item => item.id === id)); return route.fulfill({ status: 204, body: "" }); }
      }
      if (path === "/me/bookcase" && method === "GET") {
        if (url.searchParams.get("book_id")) { const mine = state.bookcase.find(item => item.id === Number(url.searchParams.get("book_id"))); return reply(200, { on: Boolean(mine), pinned: Boolean(mine?.pinned), pins_left: 3 - state.bookcase.filter(item => item.pinned).length }); }
        const offset = Number(url.searchParams.get("offset") || 0), ordered = [...state.bookcase.filter(item => item.pinned), ...state.bookcase.filter(item => !item.pinned)];
        return reply(200, { total: ordered.length, books: ordered.slice(offset, offset + 30) });
      }
      if (path === "/me/bookcase/candidates") { const offset = Number(url.searchParams.get("offset") || 0); return reply(200, { total: state.candidates.length, books: state.candidates.slice(offset, offset + 30) }); }
      if (path === "/me/bookcase/books" && method === "POST") {
        if (state.bookcaseFails) return fail(500, "down");
        for (const id of body.book_ids) { const found = state.candidates.find(item => item.id === id) || BOOKS.find(item => item.id === id); if (found && !state.bookcase.some(item => item.id === id)) state.bookcase.unshift({ ...found, pinned: false }); }
        state.candidates = state.candidates.filter(item => !body.book_ids.includes(item.id)); return reply(200, { total: state.bookcase.length });
      }
      const caseMatch = path.match(/^\/me\/bookcase\/books\/(\d+)(\/pin)?$/);
      if (caseMatch) {
        const id = Number(caseMatch[1]), mine = state.bookcase.find(item => item.id === id);
        if (caseMatch[2] && method === "PUT") { if (body.pinned && state.bookcase.filter(item => item.pinned).length >= 3) return fail(409, "pin_limit"); if (mine) mine.pinned = body.pinned; return reply(200, { pinned: body.pinned }); }
        if (method === "DELETE") { state.bookcase = state.bookcase.filter(item => item.id !== id); return route.fulfill({ status: 204, body: "" }); }
      }
      const publicCase = path.match(/^\/u\/([^/]+)\/bookcase$/);
      if (publicCase) { const offset = Number(url.searchParams.get("offset") || 0); const all = state.publicProfile.bookcase?.books || []; return reply(200, { total: all.length, books: all.slice(offset, offset + 30) }); }
      const publicMatch = path.match(/^\/u\/([^/]+)(?:\/lists\/(\d+))?$/);
      if (publicMatch) {
        if (publicMatch[1] === "missing") return fail(404, "not_found");
        if (publicMatch[1] === "hidden-one" && !publicMatch[2]) return reply(200, { private: true, display_name: "Quiet Person", handle: "hidden-one", initials: "QP", avatar_color: "rust", avatar_icon: null });
        return reply(200, publicMatch[2] ? state.publicList : state.publicProfile);
      }
      // A book page asks for the author's other books (More by); these fixtures have none.
      if (/^\/authors\/\d+\/books$/.test(path)) return route.fulfill({ status: 200, json: { items: [], total: 0, page: 1, size: 24, pages: 1 } });
      if (path === "/me/clubs") return route.fulfill({ status: 200, json: { items: [] } });
      state.errors.push(`Unhandled request ${method} ${path}`); return reply(500, {});
    });
    await installGenres(page, state);
    await provide(state);
    expect(state.errors).toEqual([]);
  },
});
const sent = (app, method, path) => app.requests.filter(request => request.method === method && request.path === path);

test("the one-time sheet shows once and Keep my profile private sends prompted", async ({ page, app }) => {
  app.profile.show_prompt = true;
  await page.goto("/profile");
  const sheet = page.getByRole("dialog", { name: "Let friends find you?" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("heading", { name: "Let friends find you?" })).toBeFocused();
  await expect(sheet.getByText("Shown: your name, bio, yearly stats, and shared lists")).toBeVisible();
  await expect(sheet.getByText("Always private: notes, ratings, reading history, and private lists")).toBeVisible();
  await expect(sheet.getByText("You can change this any time from your profile.")).toBeVisible();
  await sheet.getByRole("button", { name: "Keep my profile private" }).click();
  await expect(sheet).toBeHidden();
  expect(sent(app, "PATCH", "/me/profile").map(request => request.body)).toEqual([{ prompted: true }]);
  await page.reload();
  await expect(page.getByRole("heading", { name: "St Michael" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(app.profile.profile_public).toBe(false);
});

test("Esc on the sheet keeps the profile private and sends prompted", async ({ page, app }) => {
  app.profile.show_prompt = true;
  await page.goto("/browse?view=all");
  await expect(page.getByRole("dialog", { name: "Let friends find you?" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(sent(app, "PATCH", "/me/profile").map(request => request.body)).toEqual([{ prompted: true }]);
});

test("closing the sheet is a final answer even when saving it fails: it stays closed on the next page and after a reload", async ({ page, app }) => {
  app.profile.show_prompt = true;
  await page.route("**/test-api/me/profile", route => route.request().method() === "PATCH" ? route.fulfill({ status: 500, json: { detail: "down" } }) : route.fallback());
  await page.goto("/browse?view=all");
  await expect(page.getByRole("dialog", { name: "Let friends find you?" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("link", { name: "Profile" }).first().click();
  await expect(page.getByRole("heading", { name: "St Michael" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { name: "St Michael" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("Make it public on the sheet asks for a link first, then sends it with prompted", async ({ page, app }) => {
  app.profile.show_prompt = true;
  await page.goto("/profile");
  const sheet = page.getByRole("dialog", { name: "Let friends find you?" });
  await sheet.getByRole("button", { name: "Make it public" }).click();
  await expect(sheet.getByLabel("Your link")).toBeVisible();
  expect(sent(app, "PATCH", "/me/profile")).toHaveLength(0);
  await sheet.getByLabel("Your link").fill("taken");
  await sheet.getByRole("button", { name: "Make it public" }).click();
  await expect(sheet.getByText("That link is taken.")).toBeVisible();
  await sheet.getByLabel("Your link").fill("stmichael");
  await sheet.getByRole("button", { name: "Make it public" }).click();
  await expect(sheet).toBeHidden();
  expect(sent(app, "PATCH", "/me/profile").at(-1).body).toEqual({ handle: "stmichael", profile_public: true, prompted: true });
  await expect(page.getByRole("button", { name: "Share profile" })).toBeVisible();
});

test("Edit profile is a sheet that sends only the changed fields: there is no username in it, and the name is the Display name", async ({ page, app }) => {
  await page.goto("/profile");
  const open = page.getByRole("button", { name: "Edit profile" });
  await open.click();
  const sheet = page.getByRole("dialog", { name: "Edit profile" });
  await expect(sheet.getByLabel("Bio")).toHaveAttribute("maxlength", "160");
  await expect(sheet.getByText("60/160")).toBeVisible();
  await expect(sheet.getByLabel("Username")).toHaveCount(0);
  await expect(sheet.getByLabel("Your link")).toHaveCount(0);
  await expect(sheet.getByText("Username")).toHaveCount(0);
  await sheet.getByLabel("Display name").fill("Michael R");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("heading", { name: "Michael R", level: 1 })).toBeVisible();
  expect(sent(app, "PATCH", "/me/profile").at(-1).body).toEqual({ display_name: "Michael R" });
  await expect(open).toBeFocused();
});

const menuButton = page => page.getByRole("button", { name: "Menu", exact: true }).filter({ visible: true }).first();

test("the Menu shows Your link with the address only when the reader has a handle", async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/profile");
  await menuButton(page).click();
  const menu = page.getByRole("dialog", { name: "Menu" });
  await expect(menu.getByText("Your reading life")).toBeVisible();
  await expect(menu.getByText("Your link")).toHaveCount(0);
  await page.keyboard.press("Escape");
  app.profile.handle = "stmichael";
  await page.reload();
  await menuButton(page).click();
  await expect(page.getByRole("dialog", { name: "Menu" }).getByRole("button", { name: /Your link/ })).toContainText("bookvane.me/u/stmichael");
});

test("the Your link sheet: Save waits for a new valid link, a taken one is said, saving sends only the handle and closes, and the warning shows", async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  app.profile.handle = "stmichael";
  await page.goto("/profile");
  await menuButton(page).click();
  await page.getByRole("dialog", { name: "Menu" }).getByRole("button", { name: /Your link/ }).click();
  const sheet = page.getByRole("dialog", { name: "Your link" });
  const save = sheet.getByRole("button", { name: "Save", exact: true });
  const field = sheet.getByRole("textbox", { name: "Your link" });
  await expect(field).toHaveValue("stmichael");
  await expect(sheet.getByText("bookvane.me/u/", { exact: true })).toBeVisible();
  await expect(sheet.getByText("3–30 lowercase letters, numbers or hyphens.")).toBeVisible();
  await expect(sheet.getByText("Links you’ve already shared will stop working.")).toBeVisible();
  await expect(save).toBeDisabled();
  await field.fill("taken");
  await expect(sheet.getByText("Taken. Try another.")).toBeVisible();
  await expect(save).toBeDisabled();
  await field.fill("ab");
  await expect(save).toBeDisabled();
  await field.fill("michael-reads");
  await expect(save).toBeEnabled();
  await save.click();
  await expect(sheet).toBeHidden();
  expect(sent(app, "PATCH", "/me/profile").at(-1).body).toEqual({ handle: "michael-reads" });
});

test("the link error words: taken and not available", async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  app.profile.handle = "stmichael";
  await page.goto("/profile");
  await menuButton(page).click();
  await page.getByRole("dialog", { name: "Menu" }).getByRole("button", { name: /Your link/ }).click();
  const sheet = page.getByRole("dialog", { name: "Your link" });
  await sheet.getByRole("textbox", { name: "Your link" }).fill("admin");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet.getByText("That link isn’t available.")).toBeVisible();
});

test("Esc and Cancel on the Edit profile sheet discard changes and send nothing", async ({ page, app }) => {
  await page.goto("/profile");
  await page.getByRole("button", { name: "Edit profile" }).click();
  const sheet = page.getByRole("dialog", { name: "Edit profile" });
  await sheet.getByLabel("Display name").fill("Someone Else");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("heading", { name: "St Michael", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Edit profile" }).click();
  await expect(sheet.getByLabel("Display name")).toHaveValue("St Michael");
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await expect(sheet).toBeHidden();
  expect(sent(app, "PATCH", "/me/profile")).toHaveLength(0);
});

test("the avatar picker previews the choice, sends the icon and colour, and the header and You tab show it", async ({ page, app }) => {
  // The header avatar is for desktop; on a phone the You tab carries it (the phone top bar is only the logo).
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/profile");
  const header = page.locator(".bv-header-avatar"), tab = page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "You" });
  await expect(header).toHaveAttribute("aria-label", "Your profile");
  await expect(header.locator(".bvb-avatar")).toHaveCSS("width", "32px");
  await expect(header.locator(".bvb-avatar")).toHaveCSS("background-color", "rgb(40, 81, 63)");
  await expect(page.locator("main .bvb-ring .bvb-avatar")).toHaveCSS("width", "150px");
  await page.getByRole("button", { name: "Edit profile" }).click();
  const sheet = page.getByRole("dialog", { name: "Edit profile" });
  await expect(sheet.getByRole("group", { name: "Icon" }).getByRole("radio")).toHaveCount(12);
  await expect(sheet.getByRole("group", { name: "Colour" }).getByRole("radio")).toHaveCount(6);
  await expect(sheet.getByRole("radio", { name: "Green" })).toBeChecked();
  await expect(sheet.locator(".bv-picker-preview .bvb-avatar")).toHaveCSS("width", "72px");
  // The radios are visually hidden and the taller sheet puts the colours under the action bar, so the choice is made on the input itself.
  await sheet.getByRole("radio", { name: "Feather" }).evaluate(node => node.click());
  await sheet.getByRole("radio", { name: "Plum" }).evaluate(node => node.click());
  await expect(sheet.locator(".bv-picker-preview .bvb-avatar")).toHaveCSS("background-color", "rgb(107, 63, 94)");
  expect(sent(app, "PATCH", "/me/profile")).toHaveLength(0);
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet).toBeHidden();
  expect(sent(app, "PATCH", "/me/profile").at(-1).body).toEqual({ avatar_icon: "feather", avatar_color: "plum" });
  for (const avatar of [header.locator(".bvb-avatar"), page.locator("main .bvb-ring .bvb-avatar")]) {
    await expect(avatar).toHaveCSS("background-color", "rgb(107, 63, 94)");
    await expect(avatar.locator("svg")).toHaveCount(1);
  }
  // The glyph is about 44% of the diameter: 66 px in the 150 px profile avatar, 14 in the 32 px header, 11 in the 24 px tab.
  const glyphWidth = avatar => avatar.locator("svg").evaluate(node => Math.round(node.getBoundingClientRect().width));
  expect([await glyphWidth(page.locator("main .bvb-ring .bvb-avatar")), await glyphWidth(header.locator(".bvb-avatar"))]).toEqual([66, 14]);
  await header.click();
  await expect(page).toHaveURL(/\/profile$/);
  await page.setViewportSize({ width: 375, height: 800 });
  await expect(tab.locator(".bvb-avatar")).toHaveCSS("width", "24px");
  await expect(tab.locator(".bvb-avatar")).toHaveCSS("background-color", "rgb(107, 63, 94)");
  await expect(tab.locator(".bvb-avatar svg")).toHaveCount(1);
  expect(await glyphWidth(tab.locator(".bvb-avatar"))).toBe(11);
});

test("with no avatar chosen the avatar shows the reader's initial on green", async ({ page, app: _app }) => {
  await page.goto("/profile");
  await expect(page.locator("main .bvb-ring .bvb-avatar")).toHaveText("S");
  await expect(page.locator("main .bvb-ring .bvb-avatar")).toHaveCSS("background-color", "rgb(40, 81, 63)");
});

test("the You tab is active on /profile, a list and /account, and never on a public page", async ({ page, app }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const tab = page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "You" });
  for (const path of ["/profile", "/profile/lists/7", "/settings"]) {
    await page.goto(path);
    await expect(tab).toHaveAttribute("aria-current", "page");
  }
  await page.goto("/u/ada");
  await expect(page.getByRole("heading", { name: "Ada Reader", level: 1 })).toBeVisible();
  await expect(tab).not.toHaveAttribute("aria-current", "page");
  expect(app.errors).toEqual([]);
});

for (const [zoom, width, iconsOnly] of [
  ["100%", 320, false], ["100%", 375, false], ["100%", 430, false],
  ["120%", 320, false], ["120%", 375, false], ["120%", 430, false],
  ["200%", 320, true], ["200%", 375, null], ["200%", 430, false],
]) test(`at ${zoom} text on a ${width}px phone the mobile nav ${iconsOnly === null ? "is all icons or all whole labels" : iconsOnly ? "is icons only, with its names and 44px targets" : "shows every label whole: never an ellipsis, clipped or broken inside a word"}`, async ({ page, app: _app }) => {
  await page.setViewportSize({ width, height: 800 });
  await page.goto("/profile");
  const nav = page.getByRole("navigation", { name: "Mobile navigation" });
  const names = ["Home", "Discover", "My Books", "Clubs", "You"];
  await expect(nav.getByRole("link")).toHaveCount(5);
  await page.evaluate(value => { document.documentElement.style.fontSize = value; }, zoom);
  // Web-first: fonts loaded, two frames for layout, then wait for the shown state instead of a fixed pause.
  await page.evaluate(async () => { await document.fonts.ready; await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))); });
  const shown = () => nav.locator("a").evaluateAll(nodes => nodes.map(node => { const box = [...node.querySelectorAll("span")].at(-1).getBoundingClientRect(); return box.width > 2 && box.height > 2; }));
  // All or nothing: the five labels switch together.
  if (iconsOnly === null) await expect.poll(async () => new Set(await shown()).size, { message: `mixed icons and labels at ${zoom} on ${width}px` }).toBe(1);
  else await expect.poll(shown, { message: `labels ${iconsOnly ? "hidden" : "shown"} at ${zoom} on ${width}px` }).toEqual(Array(5).fill(!iconsOnly));
  const icons = !(await shown())[0];
  // Stable: over about a second the menu never changes mode (no flipping back and forth), and the sampled state stays what was settled.
  for (let sample = 0; sample < 6; sample += 1) { await page.waitForTimeout(200); expect(await shown(), `sample ${sample}`).toEqual(Array(5).fill(!icons)); }
  const links = await nav.locator("a").evaluateAll(nodes => nodes.map(node => {
    const label = [...node.querySelectorAll("span")].at(-1), style = getComputedStyle(label), link = node.getBoundingClientRect();
    return { text: label.textContent.trim(), overflow: style.textOverflow, wrap: style.overflowWrap, clipped: label.scrollWidth > label.clientWidth, wider: label.getBoundingClientRect().width > link.width + 1, linkW: link.width, linkH: link.height };
  }));
  expect(links.map(link => link.text)).toEqual(names);
  for (const link of links) {
    if (!icons) { expect(link.overflow).not.toBe("ellipsis"); expect(link.wrap).toBe("normal"); expect(link.clipped, link.text).toBe(false); expect(link.wider, link.text).toBe(false); }
    expect(link.linkH, `${link.text} height`).toBeGreaterThanOrEqual(44); expect(link.linkW, `${link.text} width`).toBeGreaterThanOrEqual(44);
  }
  for (const name of names) await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
  // The current page keeps its green state in both modes.
  await expect(nav.getByRole("link", { name: "You", exact: true })).toHaveAttribute("aria-current", "page");
  const colour = name => nav.getByRole("link", { name, exact: true }).evaluate(node => getComputedStyle(node).color);
  expect(await colour("You"), "the current item is coloured apart from the rest").not.toBe(await colour("Home"));
  expect(await nav.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("signed-out visitors see the plain person icon on the You tab, never an avatar", async ({ page, app }) => {
  app.guest = true;
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/browse?view=all");
  const tab = page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "You" });
  await expect(tab).toBeVisible();
  await expect(tab.locator(".bvb-avatar")).toHaveCount(0);
  await expect(tab.locator("svg")).toHaveCount(1);
  await expect(page.locator(".bv-header-avatar")).toHaveCount(0);
});

test("the 50-list limit is explained", async ({ page, app }) => {
  await page.goto("/profile");
  app.failNext["POST /me/lists"] = [422, "list_limit"];
  await page.getByRole("button", { name: "New", exact: true }).click();
  await page.getByLabel("List name").fill("One too many");
  await page.getByRole("button", { name: "Create list" }).click();
  await expect(page.getByText("You’ve reached 50 lists.")).toBeVisible();
});

test("a list page shows shelf status per book, can be shared and made private, renamed and deleted from a sheet", async ({ page, app }) => {
  await page.goto("/profile/lists/7");
  await expect(page.getByRole("heading", { name: "Christie, in order", level: 1 })).toBeVisible();
  await expect(page.getByText("3 books · by St Michael")).toBeVisible();
  const rows = page.locator(".bv-list-books li");
  await expect(rows.nth(0)).toContainText("Finished · March");
  await expect(rows.nth(1)).toContainText("Want to read");
  await expect(rows.nth(2)).not.toContainText(/Owned|Want|Finished/);
  await expect(page.getByText("Only you can see this list")).toBeVisible();
  await page.getByRole("button", { name: "Share on your profile" }).click();
  await expect(page.getByText("Shared on your profile")).toBeVisible();
  await expect(page.getByText("Your profile is private, so no one can see it yet.")).toBeVisible();
  expect(sent(app, "PATCH", "/me/lists/7")[0].body).toEqual({ is_public: true });
  await page.getByRole("button", { name: "Make private" }).click();
  await expect(page.getByText("Only you can see this list")).toBeVisible();
  await expect(page.getByRole("link", { name: "Add a book" })).toHaveAttribute("href", "/my-books");
  await expect(page.getByText("Add books from My Books or any book page.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Rename or delete" })).toHaveCount(0);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Rename or delete" }).click();
  const sheet = page.getByRole("dialog", { name: "Rename or delete" });
  await sheet.getByLabel("List name").fill("Christie");
  await sheet.getByLabel("Description").fill("Poirot first.");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("heading", { name: "Christie", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("heading", { name: "Christie", level: 1 })).toBeVisible();
  await expect(page.getByText("Poirot first.")).toBeVisible();
  expect(sent(app, "PATCH", "/me/lists/7").at(-1).body).toEqual({ name: "Christie", description: "Poirot first." });
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Rename or delete" }).click();
  await sheet.getByRole("button", { name: "Delete list" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete this list?" });
  await expect(dialog.getByText("Delete this list? The books stay in your library.")).toBeVisible();
  await dialog.getByRole("button", { name: "Delete list" }).click();
  await expect(page).toHaveURL(/\/profile$/);
  expect(sent(app, "DELETE", "/me/lists/7")).toHaveLength(1);
});

test("Done is the filled exit from list editing, and each row gets 44px move and remove buttons on the same line", async ({ page, app: _app }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/profile/lists/7");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("button", { name: "Done" })).toHaveClass(/bv-button--primary/);
  const row = page.locator(".bv-list-books li").first();
  const rowBox = await row.boundingBox();
  for (const name of [/Move .* up/, /Move .* down/, /Remove .* from this list/]) {
    const box = await row.getByRole("button", { name }).boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(44); expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.y).toBeGreaterThanOrEqual(rowBox.y - 1); expect(box.y + box.height).toBeLessThanOrEqual(rowBox.y + rowBox.height + 1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("a list can be reordered from the keyboard and each move sends the full order", async ({ page, app }) => {
  await page.goto("/profile/lists/7");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const up = title => page.getByRole("button", { name: `Move ${title} up` });
  await up("Peril at End House").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".bv-list-books li").first()).toContainText("Peril at End House");
  await expect.poll(() => sent(app, "PUT", "/me/lists/7/order").at(-1)?.body).toEqual({ book_ids: [2, 1, 3] });
  await expect(page.getByRole("button", { name: "Move Peril at End House down" })).toBeFocused();
  await page.getByRole("button", { name: "Move Peril at End House down" }).press("Space");
  await expect(page.locator(".bv-list-books li").nth(1)).toContainText("Peril at End House");
  await page.getByRole("button", { name: "Move Murder on the Orient Express up" }).press("Enter");
  await expect.poll(() => sent(app, "PUT", "/me/lists/7/order").at(-1)?.body).toEqual({ book_ids: [1, 3, 2] });
  await expect(page.getByRole("button", { name: "Move The Murder of Roger Ackroyd up" })).toBeDisabled();
  await expect(page.getByRole("status").filter({ hasText: "moved to position" })).toHaveText(/Murder on the Orient Express moved to position 2 of 3\./);
});

test("a failed reorder puts the list back and says so", async ({ page, app }) => {
  await page.goto("/profile/lists/7");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  app.failNext["PUT /me/lists/7/order"] = "network";
  await page.getByRole("button", { name: "Move Peril at End House up" }).click();
  await expect(page.getByText("We couldn’t save the new order. It has been put back.")).toBeVisible();
  await expect(page.locator(".bv-list-books li").first()).toContainText("The Murder of Roger Ackroyd");
});

test("Remove takes a book off the list and Undo puts it back in its place", async ({ page, app }) => {
  await page.goto("/profile/lists/7");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Remove Peril at End House from this list" }).click();
  await expect(page.locator(".bv-list-books li")).toHaveCount(2);
  expect(sent(app, "DELETE", "/me/lists/7/books/2")).toHaveLength(1);
  const toast = page.locator(".bv-undo-toast");
  await expect(toast).toContainText("Removed Peril at End House.");
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(page.locator(".bv-list-books li")).toHaveCount(3);
  await expect(page.locator(".bv-list-books li").nth(1)).toContainText("Peril at End House");
  await expect(toast).toHaveCount(0);
  expect(sent(app, "POST", "/me/lists/7/books").at(-1).body).toEqual({ book_id: 2 });
  expect(sent(app, "PUT", "/me/lists/7/order").at(-1).body).toEqual({ book_ids: [1, 2, 3] });
  expect(app.lists[0].books.map(item => item.id)).toEqual([1, 2, 3]);
});

test("the Undo toast goes away after six seconds", async ({ page, app: _app }) => {
  await page.goto("/profile/lists/7");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Remove Murder on the Orient Express from this list" }).click();
  await expect(page.locator(".bv-undo-toast")).toBeVisible();
  await expect(page.locator(".bv-undo-toast")).toHaveCount(0, { timeout: 8000 });
});

test("Add to list toggles a book on and off a list and can make a new list", async ({ page, app }) => {
  await page.goto("/book/2");
  const options = page.getByRole("button", { name: /^Options for / });
  await options.click();
  await page.getByRole("menuitem", { name: "Add to list" }).click();
  const panel = page.getByRole("group", { name: /Add .* to a list/ });
  const box = panel.getByRole("checkbox", { name: "Christie, in order" });
  await expect(box).toBeChecked();
  await box.uncheck();
  await expect.poll(() => sent(app, "DELETE", "/me/lists/7/books/2").length).toBe(1);
  await box.check();
  await expect.poll(() => sent(app, "POST", "/me/lists/7/books").length).toBe(1);
  expect(sent(app, "POST", "/me/lists/7/books")[0].body).toEqual({ book_id: 2 });
  await panel.getByRole("button", { name: "New list…" }).click();
  await panel.getByLabel("List name").fill("Later");
  await panel.getByRole("button", { name: "Create and add" }).click();
  await expect(panel.getByRole("checkbox", { name: "Later" })).toBeChecked();
  expect(sent(app, "POST", "/me/lists/8/books")[0].body).toEqual({ book_id: 2 });
  app.failNext["POST /me/lists/7/books"] = [422, "list_limit"];
  await box.uncheck();
  await box.click();
  await expect(panel.getByText("This list is full (500 books).")).toBeVisible();
  await expect(box).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(options).toBeFocused();
  await options.click();
  await page.getByRole("menuitem", { name: "Add to list" }).click();
  await expect(panel).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await expect(panel).toHaveCount(0);
  await expect(options).toBeFocused();
});

test("Add to list is not offered to guests, and book cards never carry it", async ({ page, app }) => {
  app.guest = true;
  await page.goto("/book/2");
  await expect(page.getByRole("button", { name: /Want to read/ }).first()).toBeVisible();
  await page.getByRole("button", { name: /^Options for / }).click();
  await expect(page.getByRole("menuitem", { name: "Add to list" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.goto("/browse?view=all");
  await expect(page.getByRole("button", { name: "Add to list" })).toHaveCount(0);
});

test("a public profile shows only the public fields, and a guest gets one quiet Start your own shelf line with ref=share", async ({ page, app }) => {
  app.guest = true;
  await page.goto("/u/ada");
  await expect(page.getByRole("heading", { name: "Ada Reader", level: 1 })).toBeVisible();
  await expect(page.getByText("ada", { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(page.getByText("Quiet reader.")).toBeVisible();
  await expect(page.getByText("2 read in 2026")).toBeVisible();
  await expect(page.getByText("Books finished", { exact: true })).toHaveCount(0); // the year's chart is not on the profile
  await expect(page.getByRole("link", { name: /Shared list/ })).toHaveAttribute("href", "/u/ada/lists/3");
  // The bookcase: only what the reader added, the pinned book first, each a link named by its title.
  await expect(page.getByRole("link", { name: "The Murder of Roger Ackroyd" })).toHaveAttribute("href", "/book/1");
  await expect(page.locator(".bvb-pin")).toHaveCount(1);
  await expect(page.locator("main .bvb-ring .bvb-avatar")).toHaveCSS("width", "150px");
  await expect(page.locator("main .bvb-ring .bvb-avatar")).toHaveCSS("background-color", "rgb(107, 63, 94)");
  const text = await page.locator("main").innerText();
  for (const hidden of ["ada@example.com", "Secret note", "Want to read", "Owned", "Edit", "Make private", "Make public", "Only you", "Private list", "Account settings", "Sign out", "Edit profile", "Reading since"]) expect(text).not.toContain(hidden);
  await expect(page.getByRole("link", { name: "Start your own shelf", exact: true })).toHaveAttribute("href", "/register?ref=share");
  expect(app.requests.some(request => /^\/me\/(profile|stats|lists)/.test(request.path))).toBe(false);
  await page.goto("/u/ada/lists/3");
  await expect(page.getByRole("heading", { name: "Shared list", level: 1 })).toBeVisible();
  await expect(page.getByText("2 books · by Ada Reader")).toBeVisible();
  const list = await page.locator("main").innerText();
  for (const hidden of ["Secret note", "Want to read", "Finished", "Owned"]) expect(list).not.toContain(hidden);
  await expect(page.locator(".bv-list-books li")).toHaveCount(2);
});

test("the guest invitation carries ref=share through to the sign-up request (the address itself is cleaned)", async ({ page, app }) => {
  app.guest = true;
  await page.goto("/u/ada");
  await page.getByRole("link", { name: "Start your own shelf", exact: true }).click();
  await expect(page).toHaveURL(/\/register$/);
  await page.getByLabel("Email address", { exact: true }).fill("reader@example.com");
  await page.getByLabel("Password", { exact: true }).fill("valid-password");
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect.poll(() => sent(app, "POST", "/auth/register").length).toBe(1);
  expect(sent(app, "POST", "/auth/register")[0].body.ref).toBe("share");
});

test("a missing or private public page shows the not-found page with its own tab title, and your own page says how others see it", async ({ page, app }) => {
  await page.goto("/u/missing");
  await expect(page.getByRole("heading", { name: "This page isn’t on the shelf." })).toBeVisible();
  await expect(page).toHaveTitle("Page not found · Bookvane");
  app.profile.handle = "ada"; app.profile.profile_public = true;
  await page.goto("/u/ada");
  await expect(page.getByRole("heading", { name: "Ada Reader", level: 1 })).toBeVisible(); // the owner sees what visitors see: the page itself says nothing more
  await expect(page.getByRole("link", { name: "Start your own shelf" })).toHaveCount(0);
});

test("the header shows the avatar as the profile entry, with the accessible name Your profile", async ({ page, app: _app }) => {
  await page.goto("/browse?view=all");
  await expect(page.getByRole("link", { name: "Your profile", exact: true })).toHaveAttribute("href", "/profile");
  await expect(page.getByRole("link", { name: "Your account" })).toHaveCount(0);
});

test("Settings is in the Menu sheet, and Sign out lives there", async ({ page, app }) => {
  await page.goto("/profile");
  await page.getByRole("button", { name: "Menu" }).click();
  const menu = page.getByRole("dialog", { name: "Menu" });
  await expect(menu.getByRole("link", { name: "Your reading life" })).toHaveAttribute("href", "/reading-life");
  await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
  await menu.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect.poll(() => sent(app, "POST", "/auth/logout").length).toBe(1);
  await expect(page.getByRole("link", { name: "Sign in" }).first()).toBeVisible();
});
test("Sign out is not on the profile page any more", async ({ page, app: _app }) => {
  await page.goto("/profile");
  await page.getByRole("button", { name: "Menu" }).click();
  await expect(page.getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/settings");
  await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
});

test("the privacy and data pages are short bullets, with the plain backup lines and one support address", async ({ page, app: _app }) => {
  await page.goto("/privacy");
  await expect(page.getByRole("heading", { name: "What we keep" })).toBeVisible();
  await expect(page.getByText("Deleted data can stay in our backups for a limited time.")).toBeVisible();
  await expect(page.getByText("Only you can see your library.")).toBeVisible();
  await expect(page.getByRole("link", { name: "support@bookvane.me" })).toHaveAttribute("href", "mailto:support@bookvane.me");
  await expect(page.getByText(/\d+ days/)).toHaveCount(0);
  expect((await page.locator("main").innerText()).match(/operator|onboarding channel/i)).toBeNull();
});

test("a public list links each author by author_ids, and a name with no id stays text", async ({ page, app }) => {
  app.guest = true;
  app.publicList.books = [{ id: 1, title: "The Murder of Roger Ackroyd", cover_image_url: null, page_count: 200, authors: ["Agatha Christie", "Second Hand"], author_ids: [4, 5] }, { id: 2, title: "Peril at End House", cover_image_url: null, page_count: 200, authors: ["Unlinked Name"], author_ids: [] }];
  await page.goto("/u/ada/lists/3");
  const rows = page.locator(".bv-list-books li");
  await expect(rows.first().getByRole("link", { name: "Agatha Christie", exact: true })).toHaveAttribute("href", "/author/4");
  await expect(rows.first().getByRole("link", { name: "Second Hand", exact: true })).toHaveAttribute("href", "/author/5");
  await expect(rows.nth(1)).toContainText("Unlinked Name");
  await expect(rows.nth(1).getByRole("link", { name: "Unlinked Name" })).toHaveCount(0);
  expect(await page.locator("a a").count()).toBe(0);
});

const SHARE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450"><rect width="300" height="450" fill="#3c7dc9"/></svg>';
// A device whose share sheet takes files: it keeps what it was given for the test to look at.
const withShareSheet = page => page.addInitScript(() => {
  Object.defineProperty(navigator, "canShare", { value: () => true, configurable: true });
  Object.defineProperty(navigator, "share", { configurable: true, value: async data => { const file = data.files[0]; window.__shared = { name: file.name, type: file.type, title: data.title, bytes: Array.from(new Uint8Array(await file.arrayBuffer())) }; } });
});
const withoutShareSheet = page => page.addInitScript(() => { Object.defineProperty(navigator, "share", { value: undefined, configurable: true }); Object.defineProperty(navigator, "canShare", { value: undefined, configurable: true }); });
// Reads the picture the share sheet received: its size, and the colour of a few pixels.
const readShared = page => page.evaluate(async () => {
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(window.__shared.bytes)], { type: "image/png" }));
  const canvas = document.createElement("canvas"); canvas.width = bitmap.width; canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d"); ctx.drawImage(bitmap, 0, 0);
  const pixel = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data).slice(0, 3);
  return { name: window.__shared.name, type: window.__shared.type, title: window.__shared.title, width: bitmap.width, height: bitmap.height, corner: pixel(4, 4), cover: pixel(160, 400), footer: pixel(540, 1180) };
});

test("Share on a list draws a 1080 by 1350 picture and offers it to the share sheet", async ({ page, app }) => {
  app.lists[0].books = [1, 2, 3].map(id => detail(id, { cover_image_url: "/test-cover/a.svg" }));
  await page.route("**/test-cover/*", route => route.fulfill({ status: 200, contentType: "image/svg+xml", body: SHARE_SVG }));
  await withShareSheet(page);
  await page.goto("/profile/lists/7");
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await expect.poll(() => page.evaluate(() => Boolean(window.__shared))).toBe(true);
  const picture = await readShared(page);
  expect(picture).toMatchObject({ name: "bookvane-list.png", type: "image/png", title: "Christie, in order", width: 1080, height: 1350 });
  expect(picture.corner).toEqual([243, 238, 227]);                      // the paper
  expect(picture.cover[2]).toBeGreaterThan(picture.cover[0]);          // a (blue) cover was drawn where the first cover goes
  expect(await page.getByRole("button", { name: "Share", exact: true }).isEnabled()).toBe(true);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("the picture is drawn in the same light colours in the dark theme", async ({ page, app: _app }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() => localStorage.setItem("bookvane-theme", "dark"));
  await withShareSheet(page);
  await page.goto("/profile/lists/7");
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await expect.poll(() => page.evaluate(() => Boolean(window.__shared))).toBe(true);
  expect((await readShared(page)).corner).toEqual([243, 238, 227]);
});

test("without a share sheet the picture is downloaded as bookvane-list.png", async ({ page, app: _app }) => {
  await withoutShareSheet(page);
  await page.goto("/profile/lists/7");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("bookvane-list.png");
  const bytes = readFileSync(await file.path());
  expect(Array.from(bytes.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);   // a PNG
  expect(bytes.length).toBeGreaterThan(5000);
});

test("covers from another site draw without tainting the picture: a reachable cover is used, one that cannot be had gets the jacket", async ({ page, app }) => {
  app.lists[0].books = [1, 2, 3].map(id => detail(id, { cover_image_url: `https://covers.openlibrary.org/b/id/${id}-M.jpg` }));
  let reachable = false;   // a cover that cannot be had (blocked, or refused for lack of CORS) must give the jacket, never a tainted picture
  await page.route("https://wsrv.nl/**", route => reachable ? route.fulfill({ status: 200, contentType: "image/svg+xml", headers: { "access-control-allow-origin": "*" }, body: SHARE_SVG }) : route.abort());
  await withShareSheet(page);
  await page.goto("/profile/lists/7");
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await expect.poll(() => page.evaluate(() => Boolean(window.__shared))).toBe(true);
  const plain = await readShared(page);
  expect(plain.cover[2] - plain.cover[0]).toBeLessThan(40);                            // no blue: the cover could not be had, so the jacket was drawn
  await expect(page.getByRole("alert")).toHaveCount(0);
  reachable = true;
  await page.evaluate(() => { window.__shared = null; });
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await expect.poll(() => page.evaluate(() => Boolean(window.__shared))).toBe(true);
  const real = await readShared(page);
  expect(real.cover[2]).toBeGreaterThan(real.cover[0]);                  // the real cover is on the picture
});

test("a list with no books has no Share button, and a public list has one for guests", async ({ page, app }) => {
  app.lists[0].books = [];
  await page.goto("/profile/lists/7");
  await expect(page.getByRole("heading", { name: "Christie, in order", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Share", exact: true })).toHaveCount(0);
  app.guest = true;
  await withoutShareSheet(page);
  await page.goto("/u/ada/lists/3");
  await expect(page.getByRole("heading", { name: "Shared list", level: 1 })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Share", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("bookvane-list.png");
});

test("the same reader shows the same initial in the header and on the profile", async ({ page, app }) => {
  app.profile.avatar_icon = null; app.profile.avatar_color = "green";
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/profile");
  await expect(page.locator(".bv-header-avatar .bvb-avatar")).toHaveText("S"); // display name first
  await expect(page.locator("main .bvb-ring .bvb-avatar")).toHaveText("S");
});

// ---- "Your bookcase" (13 Dec 2026) --------------------------------------------------------------------------------------------------

test("the own profile on a phone: top bar, three counts, name, two buttons, list circles with New, and an empty bookcase with its one tile", async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/profile");
  await expect(page.getByRole("heading", { name: "St Michael", level: 1 })).toBeVisible();
  await expect(page.getByText("Mysteries, classics, and the odd business book on the train.")).toBeVisible();
  const counts = page.getByRole("list").filter({ hasText: "read in 2026" });
  await expect(counts).toContainText("0 books");
  await expect(counts).toContainText("1 list");
  await expect(counts.getByRole("link", { name: /18 read in 2026/ })).toHaveAttribute("href", "/reading-life");
  await expect(page.getByRole("button", { name: "Edit profile" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Share profile" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Menu" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reading now" })).toHaveCount(0); // nothing being read: no ring, no button
  const lists = page.getByRole("list", { name: "Lists" });
  await expect(lists.getByRole("link", { name: "Christie, in order" })).toHaveAttribute("href", "/profile/lists/7");
  await expect(lists.getByRole("button", { name: "New", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "BOOKCASE" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add books" })).toBeVisible();
  await expect(page.getByText("Choose the books you’d like people to see. Only what you add shows here.")).toBeVisible();
  // The old hub is gone: no visibility pill, no "Reading since", no year card, no tabs.
  for (const gone of ["Only you can see your profile", "Reading since", "Your lists", "Overview"]) await expect(page.getByText(gone)).toHaveCount(0);
  await expect(page.getByRole("tablist")).toHaveCount(0);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(sent(app, "PATCH", "/me/profile")).toHaveLength(0);
});

test("a private profile shows a lock before the handle; with no handle the name stands in", async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  app.profile.handle = "ready";
  await page.goto("/profile");
  await expect(page.locator(".bvp-bar .bvp-handle")).toHaveText("ready");
  await expect(page.locator(".bvp-bar .bvp-handle svg")).toHaveCount(1);
});

test("Add opens a sheet with Add books and New list; New list names a list and lands on it", async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/profile");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const add = page.getByRole("dialog", { name: "Add" });
  await expect(add.getByRole("button", { name: "Add books" })).toBeVisible();
  await add.getByRole("button", { name: "New list" }).click();
  const sheet = page.getByRole("dialog", { name: "New list" });
  await sheet.getByLabel("List name").fill("Holiday reads");
  await sheet.getByRole("button", { name: "Create list" }).click();
  await expect(page).toHaveURL(/\/profile\/lists\/8$/);
  expect(sent(app, "POST", "/me/lists").at(-1).body).toEqual({ name: "Holiday reads" });
});

test("Add books: choose from your library, one action says how many, and they land on the bookcase", async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  app.candidates = BOOKS.map(item => ({ ...item, pinned: false }));
  await page.goto("/profile");
  await page.getByRole("button", { name: "Add books" }).click();
  const sheet = page.getByRole("dialog", { name: "Add books" });
  await expect(sheet.getByText("Choose the books you’d like people to see.")).toBeVisible();
  const action = sheet.getByRole("button", { name: /^Add (\d+ books|1 book)$/ });
  await expect(action).toBeDisabled();
  await expect(action).toHaveText("Add 0 books");
  await sheet.getByRole("button", { name: "Peril at End House" }).click();
  await expect(sheet.getByRole("button", { name: "Peril at End House" })).toHaveAttribute("aria-pressed", "true");
  await expect(action).toHaveText("Add 1 book");
  await sheet.getByRole("button", { name: "Murder on the Orient Express" }).click();
  await expect(action).toHaveText("Add 2 books");
  app.bookcaseFails = true;
  await action.click();
  await expect(sheet.getByRole("alert")).toHaveText("We couldn’t save that. Please try again.");
  app.bookcaseFails = false;
  await action.click();
  await expect(sheet).toBeHidden();
  expect(sent(app, "POST", "/me/bookcase/books").at(-1).body).toEqual({ book_ids: [2, 3] });
  await expect(page.getByRole("link", { name: "Peril at End House" })).toHaveAttribute("href", "/book/2");
  await expect(page.getByRole("link", { name: "Murder on the Orient Express" })).toBeVisible();
  await expect(page.getByText("2 books", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Only what you add shows here.")).toHaveCount(0);
});

test("Share profile on a private profile asks first; Make public and share makes it public with the suggested handle", async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/profile");
  await page.getByRole("button", { name: "Share profile" }).click();
  const sheet = page.getByRole("dialog", { name: "Share your profile?" });
  await expect(sheet.getByText("Anyone with your link will see:")).toBeVisible();
  for (const line of ["Your name, bio and lists you've shared", "The books you've added, and what you're reading now", "How many books you've read this year", "Never your notes, ratings, dates, private lists or the rest of My Books"]) await expect(sheet.getByText(line)).toBeVisible();
  await expect(sheet.getByText("bookvane.me/u/st-michael", { exact: true })).toBeVisible(); // the suggested link, in one read-only line
  await expect(sheet.getByRole("button", { name: "Change" })).toHaveCount(0);
  expect(sent(app, "PATCH", "/me/profile")).toHaveLength(0);
  await sheet.getByRole("button", { name: "Make public and share" }).click();
  await expect(sheet).toBeHidden();
  expect(sent(app, "PATCH", "/me/profile").at(-1).body).toEqual({ handle: "st-michael", profile_public: true });
  await expect(page.getByRole("status").filter({ hasText: /public/ })).toBeAttached();
});

test("the Menu sheet holds Settings, Your reading life and Make public (the same sheet) or Make private", async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  app.profile.handle = "ready";
  await page.goto("/profile");
  await page.getByRole("button", { name: "Menu" }).click();
  let menu = page.getByRole("dialog", { name: "Menu" });
  await expect(menu.getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/settings");
  await menu.getByRole("button", { name: "Make public" }).click();
  const sheet = page.getByRole("dialog", { name: "Share your profile?" });
  await expect(sheet.getByRole("button", { name: "Make public and share" })).toBeVisible();
  await sheet.getByRole("button", { name: "Make public and share" }).click();
  await expect(sheet).toBeHidden();
  expect(sent(app, "PATCH", "/me/profile").at(-1).body).toEqual({ profile_public: true });
  await page.getByRole("button", { name: "Menu" }).click();
  menu = page.getByRole("dialog", { name: "Menu" });
  await menu.getByRole("button", { name: "Make private" }).click();
  await expect.poll(() => sent(app, "PATCH", "/me/profile").at(-1).body).toEqual({ profile_public: false });
});

test("the ring around the avatar is a Reading now button only when something is being read; the owner's rows open the reading page", async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // The API sends authors as plain names, exactly as here.
  app.readingNow = [{ entry_id: 41, book_id: 2, title: "Peril at End House", authors: ["Fixture Author"], cover_image_url: null }];
  await page.goto("/profile");
  await page.getByRole("button", { name: "Reading now" }).click();
  const sheet = page.getByRole("dialog", { name: "Reading now" });
  await expect(sheet.getByRole("link", { name: /Peril at End House/ })).toHaveAttribute("href", "/my-books/41");
  await expect(sheet.getByRole("link", { name: /Peril at End House/ })).toContainText("Fixture Author"); // the API sends plain names
  await expect(sheet.getByText("Author not listed")).toHaveCount(0);
});

test("Show what I'm reading is a switch in Edit profile that saves at once, apart from Save, and says so when it fails", async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/profile");
  await page.getByRole("button", { name: "Edit profile" }).click();
  const sheet = page.getByRole("dialog", { name: "Edit profile" });
  const toggle = sheet.getByRole("switch", { name: "Show what I'm reading" });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  expect(sent(app, "PATCH", "/me/profile").at(-1).body).toEqual({ show_reading_now: false });
  app.failNext["PATCH /me/profile"] = [500, "down"];
  await toggle.click();
  await expect(sheet.getByRole("alert")).toHaveText("We couldn’t save that. Please try again.");
  await expect(toggle).not.toBeChecked();
});

test("a visitor sees the same page without the owner's controls, and the owner opening their own link sees the same", async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/u/ada");
  await expect(page.getByRole("heading", { name: "Ada Reader", level: 1 })).toBeVisible();
  for (const owner of ["Edit profile", "Share profile", "Add", "Menu", "Start your own shelf"]) await expect(page.getByRole("button", { name: owner, exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Start your own shelf" })).toHaveCount(0); // a signed-in visitor gets no buttons
  await expect(page.getByRole("button", { name: "Options for Ada Reader" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Back" }).or(page.getByRole("link", { name: "Back" }))).toBeVisible();
  await expect(page.getByRole("list", { name: "Lists" }).getByRole("button", { name: "New" })).toHaveCount(0);
  await expect(page.getByText("This is how others see your profile.")).toHaveCount(0);
  app.profile.handle = "ada";
  await page.reload();
  await expect(page.getByText("This is how others see your profile.")).toHaveCount(0);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
});

test("a signed-out visitor gets one green Start your own shelf button and the bookcase", async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  app.guest = true;
  await page.goto("/u/ada");
  await expect(page.getByRole("link", { name: "Start your own shelf" })).toHaveAttribute("href", "/register?ref=share");
  await expect(page.getByRole("link", { name: "Murder on the Orient Express" })).toHaveAttribute("href", "/book/3");
});

test("a visitor of a profile with no books sees no bookcase at all", async ({ page, app }) => {
  app.publicProfile.bookcase = { total: 0, books: [] }; app.publicProfile.counts.books = 0;
  await page.goto("/u/ada");
  await expect(page.getByRole("heading", { name: "Ada Reader", level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "BOOKCASE" })).toHaveCount(0);
});

test("a private profile is only a card: the avatar, the name, a lock and one line", async ({ page, app }) => {
  app.guest = true;
  await page.goto("/u/hidden-one");
  await expect(page.getByRole("heading", { name: "Quiet Person", level: 1 })).toBeVisible();
  await expect(page.getByText("This profile is private.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Reading now" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "BOOKCASE" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Start your own shelf" })).toHaveAttribute("href", "/register?ref=share");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
});

test("the bookcase stands three covers to a shelf on a phone and four on a desktop, favourites first, each a link named by its title", async ({ page, app }) => {
  app.bookcase = [{ ...BOOKS[0], pinned: false }, { ...BOOKS[1], pinned: true }, { ...BOOKS[2], pinned: false }, ...Array.from({ length: 4 }, (_, index) => ({ ...book(10 + index, `Extra ${index}`), pinned: false }))];
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/profile");
  const links = page.getByRole("link", { name: /^(Peril at End House|The Murder of Roger Ackroyd|Murder on the Orient Express|Extra \d)$/ });
  await expect(links).toHaveCount(7);
  await expect(links.first()).toHaveAccessibleName("Peril at End House");
  await expect(page.locator(".bvb-pin")).toHaveCount(1);
  const shelves = () => page.locator(".bvb-shelf").evaluateAll(rows => rows.map(row => row.children.length));
  expect(await shelves()).toEqual([3, 3, 1]);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect.poll(shelves).toEqual([4, 3]);
});

test("the head at 1440: avatar left in its column, the handle with Edit profile and Share profile beside it, counts, name, bio", async ({ page, app: _app }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/profile");
  await expect(page.getByRole("heading", { name: "St Michael", level: 1 })).toBeVisible();
  const avatar = await page.locator("main .bvb-ring .bvb-avatar").boundingBox(), edit = await page.getByRole("button", { name: "Edit profile" }).boundingBox();
  expect(Math.round(avatar.width)).toBe(150);
  expect(edit.x).toBeGreaterThan(avatar.x + avatar.width);
  await expect(page.locator(".bvp-bar")).toBeHidden();
});

test("signed out on a desktop, Start your own shelf sits under the name and bio, apart from the handle row and its ⋯", async ({ page, app }) => {
  app.guest = true;
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/u/ada");
  await expect(page.getByRole("heading", { name: "Ada Reader", level: 1 })).toBeVisible();
  const join = await page.getByRole("link", { name: "Start your own shelf" }).boundingBox(), bio = await page.getByText("Quiet reader.").boundingBox(), more = await page.getByRole("button", { name: "Options for Ada Reader" }).boundingBox();
  expect(join.y).toBeGreaterThan(bio.y + bio.height - 1);
  expect(join.y).toBeGreaterThan(more.y + more.height);
  expect(Math.abs(join.x - bio.x)).toBeLessThan(2); // the same left edge as the name and bio
  await page.setViewportSize({ width: 390, height: 844 });
  const phone = await page.getByRole("link", { name: "Start your own shelf" }).boundingBox();
  expect(phone.y).toBeGreaterThan((await page.getByText("Quiet reader.").boundingBox()).y);
});

test("the Edit profile sheet on a phone: thin scrollbar, a bio box that cannot be resized with the field radius, Save as the one primary and Cancel as a text button", async ({ page, app: _app }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto("/profile");
  await page.getByRole("button", { name: "Edit profile" }).click();
  const sheet = page.getByRole("dialog", { name: "Edit profile" });
  await expect(sheet).toBeVisible();
  // 1. the sheet body uses the quiet bar, shared by every Sheet
  expect(await sheet.evaluate(node => getComputedStyle(node).scrollbarWidth)).toBe("thin");
  // 2 and 3. no resize grip; the multi-line field radius, not the capsule of the one-line inputs
  const style = await sheet.getByLabel("Bio").evaluate(node => { const s = getComputedStyle(node); return { resize: s.resize, radius: s.borderTopLeftRadius }; });
  const surface = await page.evaluate(() => { const probe = document.createElement("div"); probe.style.borderRadius = "var(--bv-r-surface)"; document.querySelector(".bv-root").append(probe); const value = getComputedStyle(probe).borderTopLeftRadius; probe.remove(); return value; });
  expect(style.resize).toBe("none");
  expect(style.radius).toBe(surface);
  // 4. the sheet-actions pattern: Save is the one primary, Cancel the quiet text button, both in the shared bar
  const bar = sheet.locator(".bvb-sheet-actions");
  await expect(bar.getByRole("button", { name: "Save" })).toHaveClass(/bvb-btn--primary/);
  await expect(bar.getByRole("button", { name: "Cancel" })).toHaveClass(/bvb-btn--text/);
  await expect(sheet.locator(".bv-sheet-actions")).toHaveCount(0);
});
