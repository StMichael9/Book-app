import { test as base, expect } from "@playwright/test";
import { installGenres, genreId } from "./support/genres.js";

// Browser fixtures only: the book page, its books and the author endpoints (GET /authors/{id}, /authors/{id}/books) are mocked from the contract.
// Author 7 has 30 books (two pages: 24 and 6), author 8 has none, author 9 has one, and any other id is a 404.
const AUTHORS = { 7: { id: 7, name: "Ursula Le Guin", book_count: 30 }, 8: { id: 8, name: "Nobody Yet", book_count: 0 }, 9: { id: 9, name: "Solo Writer", book_count: 1 } };
const bookOf = (id, authors = [{ id: 7, name: "Ursula Le Guin" }]) => ({ id, title: `Le Guin book ${id}`, subtitle: null, authors, tags: [], cover_image_url: null, page_count: 200, published_year: 1970, english_title: null, description: "A story." });
const LEGUIN = Array.from({ length: 30 }, (_, index) => bookOf(index + 1));

const test = base.extend({
  app: async ({ page, baseURL }, provide) => {
    const state = { requests: [], errors: [], authenticated: false, wanted: new Set([2, 3]), booksStatus: 200, browseItems: null };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url()), method = route.request().method();
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length), reply = (status, json) => route.fulfill({ status, json });
      const body = ["POST", "PUT", "PATCH"].includes(method) ? route.request().postDataJSON() : null;
      state.requests.push({ path, method, query: url.searchParams, body });
      if (path === "/events") return route.fulfill({ status: 204, body: "" });
      if (path === "/me/lists") return reply(200, []);
      if (path === "/me/up-next") return reply(200, []);
      // The reader's bookcase (13 Dec profile rebuild): id -> pinned.
      state.bookcase ??= new Map();
      if (path === "/me/bookcase") { const id = Number(url.searchParams.get("book_id")); return reply(200, { on: state.bookcase.has(id), pinned: Boolean(state.bookcase.get(id)), pins_left: 3 - [...state.bookcase.values()].filter(Boolean).length }); }
      if (path === "/me/bookcase/books" && method === "POST") { for (const id of body.book_ids) state.bookcase.set(id, false); return reply(200, { total: state.bookcase.size }); }
      const caseMatch = path.match(/^\/me\/bookcase\/books\/(\d+)(\/pin)?$/);
      if (caseMatch && method === "DELETE") { state.bookcase.delete(Number(caseMatch[1])); return route.fulfill({ status: 204, body: "" }); }
      if (caseMatch && method === "PUT") { state.bookcase.set(Number(caseMatch[1]), body.pinned); return reply(200, { pinned: body.pinned }); }
      if (path === "/me/loans") return reply(200, { items: [] });
      if (path === "/health") return reply(200, { status: "ok" });
      if (path === "/auth/refresh") return reply(state.authenticated ? 200 : 401, state.authenticated ? {} : { detail: "Not signed in" });
      if (path === "/me/profile") return reply(200, { display_name: "Rae", bio: null, initials: "R", handle: null, profile_public: false, show_prompt: false, reading_since: 2026 });
      if (path === "/me/reading-capabilities") return state.authenticated ? reply(200, { enabled: true, writable: true, contract_version: 1, features: { reading_actions: true } }) : reply(404, { detail: "Not found" });
      if (path === "/me/library/lookup") return reply(200, { items: body.book_ids.map(id => ({ book_id: id, entry_id: state.wanted.has(id) || state.owned?.has(id) ? 500 + id : null, is_owned: Boolean(state.owned?.has(id)), is_wanted: state.wanted.has(id), version: state.wanted.has(id) ? 1 : null })) });
      if (path === "/books") { const items = state.browseItems || LEGUIN.slice(0, 20); return reply(200, { items, total: items.length, page: 1, size: 20 }); }
      const one = path.match(/^\/books\/(\d+)$/);
      if (one) return reply(200, { ...(state.coverBooks || LEGUIN)[Number(one[1]) - 1], tags: [{ id: genreId("fantasy"), name: "fantasy" }], ...(state.coverColor !== undefined ? { cover_color: state.coverColor } : {}) });
      if (/\/description$/.test(path)) return reply(404, { detail: "Not found" });
      const author = path.match(/^\/authors\/(\d+)$/);
      if (author) return AUTHORS[author[1]] ? reply(200, { ...AUTHORS[author[1]], bio: "Ignored bio.", photo_url: "https://covers.openlibrary.org/a/id/1-M.jpg" }) : reply(404, { detail: "Not found" });
      const books = path.match(/^\/authors\/(\d+)\/books$/);
      if (books) {
        if (state.booksStatus !== 200) return reply(state.booksStatus, { detail: "Try again" });
        const id = books[1], page = Number(url.searchParams.get("page") || 1);
        if (!AUTHORS[id]) return reply(404, { detail: "Not found" });
        const all = id === "7" ? (state.coverBooks || LEGUIN) : id === "9" ? [bookOf(31, [{ id: 9, name: "Solo Writer" }])] : [];
        const items = all.slice((page - 1) * 24, page * 24).map(item => state.authenticated && state.wanted.has(item.id) ? { ...item, shelf: { entry_id: 500 + item.id, status: "want", is_owned: false, is_wanted: true } } : item);
        return reply(200, { items, total: all.length, page, size: 24, pages: Math.max(1, Math.ceil(all.length / 24)) });
      }
      return reply(404, { detail: "Not found" });
    });
    await installGenres(page, state);
    await provide(state);
  },
});

const svg = (w, h, color) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${color}"/></svg>`;
const LONG = "Bilbo Baggins is a hobbit who enjoys a comfortable, unambitious life, rarely travelling further than his pantry or cellar. ".repeat(8);
const ARROWS = /[→←›»«]/;
const names = ["The Hobbit", "The Fellowship of the Ring", "The Two Towers", "The Return of the King", "The Silmarillion", "Unfinished Tales", "Roverandom"];
const setup = async (page, app, { signedIn = true, authors = [{ id: 7, name: "J.R.R. Tolkien" }], first = {} } = {}) => {
  app.authenticated = signedIn;
  await page.route("**/test-cover/*", route => route.fulfill({ status: 200, contentType: "image/svg+xml", body: svg(300, 450, "#3c7dc9") }));
  const books = names.map((title, index) => ({ ...bookOf(index + 1, index === 0 ? authors : [{ id: 7, name: "J.R.R. Tolkien" }]), title, published_year: 1937, page_count: 310, description: LONG, cover_image_url: "/test-cover/c.svg", ...(index === 0 ? first : {}) }));
  app.coverBooks = books; app.browseItems = books;
  return books;
};
const theme = async (page, name) => { await page.emulateMedia({ colorScheme: name }); await page.addInitScript(value => localStorage.setItem("bookvane-theme", value), name); };
const moreBy = page => page.locator(".bv-more-by");
const visibleItems = page => moreBy(page).locator("li").evaluateAll(nodes => nodes.filter(node => node.getBoundingClientRect().height > 0).length);

const menuOf = page => page.getByRole("button", { name: /^Options for / });
const ORDER = ["Add to list", "Add to your profile", "Pin to Up next", "Lend this book", "I borrowed this", "Share"];

test("1440: the cover and identity sit in the 280px left column; actions, About this book and Get a copy in the content column", async ({ page, app }) => {
  await setup(page, app);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/book/1");
  await expect(page.locator(".bv-detail-art .bv-cover--ready")).toHaveCount(1);
  const art = await page.locator(".bv-detail-art").boundingBox(), cover = await page.locator(".bv-detail-art .bv-cover").boundingBox(), image = await page.locator(".bv-detail-art img").boundingBox();
  expect(Math.abs(art.width - 280)).toBeLessThanOrEqual(1);
  expect(cover.width).toBeLessThanOrEqual(art.width + 1); expect(Math.abs(cover.width - image.width)).toBeLessThanOrEqual(1);
  const title = await page.locator("#bv-book-title").boundingBox(), author = await page.locator(".bv-detail-author").boundingBox(), facts = await page.locator(".bv-book-metadata").boundingBox();
  for (const box of [title, author, facts]) { expect(Math.abs(box.x - art.x)).toBeLessThanOrEqual(1); expect(box.x + box.width).toBeLessThanOrEqual(art.x + art.width + 1); }
  expect(title.y).toBeGreaterThanOrEqual(cover.y + cover.height); expect(author.y).toBeGreaterThan(title.y); expect(facts.y).toBeGreaterThan(author.y);
  await expect(page.locator(".bv-book-metadata")).toHaveText("Published 1937 · 310 pages");
  const actions = await page.locator(".bv-book-actions").boundingBox(), about = await page.locator(".bv-book-about").boundingBox();
  expect(actions.x).toBeGreaterThan(art.x + art.width + 40); expect(Math.abs(about.x - actions.x)).toBeLessThanOrEqual(1);
  expect(actions.y + actions.height).toBeLessThanOrEqual(about.y + 1);
  await expect(page.locator(".bv-book-about").getByRole("heading", { name: "About this book" })).toBeVisible();
  const h1 = await page.locator("h1").evaluate(node => parseFloat(getComputedStyle(node).fontSize));
  expect(h1).toBeLessThanOrEqual(48);
});

test("one primary, Want to read; I own it and Open or start your reading are quiet text; no outlined buttons on the page", async ({ page, app }) => {
  await setup(page, app);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/book/1");
    await expect(page.locator("[data-shelf=want]")).toBeVisible();
    await expect(page.locator(".bv-detail .bvb-btn--primary")).toHaveCount(1);
    await expect(page.locator(".bv-detail .bvb-btn--primary")).toHaveText("Want to read");
    await expect(page.locator(".bv-detail .bvb-btn--secondary")).toHaveCount(0);
    await expect(page.locator("[data-shelf=owned]")).toHaveClass(/bvb-btn--text/);
    await expect(page.getByRole("link", { name: "Open or start your reading" })).toHaveClass(/bvb-btn--text/);
    for (const name of ["Add to list", "Pin to Up next", "Lend this book", "I borrowed this", "Share"]) await expect(page.locator(".bv-detail, .bv-book-bar").getByRole("button", { name, exact: true })).toHaveCount(0);
  }
});

test("the ⋯ menu holds Add to list, Pin to Up next, Lend this book, I borrowed this, a divider, then Share (a saved, owned book)", async ({ page, app }) => {
  await setup(page, app);
  app.wanted = new Set([1]); app.owned = new Set([1]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/book/1");
  await expect(page.locator("[data-shelf=want]")).toHaveAttribute("aria-pressed", "true");
  await menuOf(page).click();
  const items = page.getByRole("menuitem");
  await expect(items).toHaveText(ORDER);
  const divider = page.getByRole("menu").locator("hr");
  await expect(divider).toHaveCount(1);
  const [last, rule, before] = [await items.last().boundingBox(), await divider.boundingBox(), await items.nth(3).boundingBox()];
  expect(rule.y).toBeGreaterThan(before.y); expect(rule.y).toBeLessThan(last.y);
  await page.keyboard.press("Escape");
  await expect(menuOf(page)).toBeFocused();
});

test("the ⋯ menu adds the book to your profile, then offers Pin to your profile (a checkbox) and Remove from your profile", async ({ page, app }) => {
  await setup(page, app);
  app.wanted = new Set([1]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/book/1");
  await expect(page.locator("[data-shelf=want]")).toHaveAttribute("aria-pressed", "true");
  await menuOf(page).click();
  await page.getByRole("menuitem", { name: "Add to your profile" }).click();
  await expect.poll(() => app.bookcase.has(1)).toBe(true);
  await menuOf(page).click();
  const pin = page.getByRole("menuitemcheckbox", { name: "Pin to your profile" });
  await expect(pin).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("menuitem", { name: "Remove from your profile" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Add to your profile" })).toHaveCount(0);
  await pin.click();
  await expect.poll(() => app.bookcase.get(1)).toBe(true);
  await menuOf(page).click();
  await expect(page.getByRole("menuitemcheckbox", { name: "Pin to your profile" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitem", { name: "Remove from your profile" }).click();
  await expect.poll(() => app.bookcase.has(1)).toBe(false);
});

test("a book with three pinned already has no Pin to your profile, but can still be removed", async ({ page, app }) => {
  await setup(page, app);
  app.wanted = new Set([1]); app.bookcase = new Map([[1, false], [2, true], [3, true], [4, true]]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/book/1");
  await expect(page.locator("[data-shelf=want]")).toHaveAttribute("aria-pressed", "true");
  await menuOf(page).click();
  await expect(page.getByRole("menuitem", { name: "Remove from your profile" })).toBeVisible();
  await expect(page.getByRole("menuitemcheckbox", { name: "Pin to your profile" })).toHaveCount(0);
});

test("signed out, the ⋯ menu holds only Share; a book that is not owned has no Lend this book", async ({ page, app }) => {
  await setup(page, app, { signedIn: false });
  await page.goto("/book/1");
  await menuOf(page).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Share"]);
  await page.keyboard.press("Escape");
  app.authenticated = true; app.wanted = new Set([1]);
  await page.goto("/book/1");
  await expect(page.locator("[data-shelf=want]")).toHaveAttribute("aria-pressed", "true");
  await menuOf(page).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Add to list", "Add to your profile", "Pin to Up next", "I borrowed this", "Share"]);
});

test("on a phone the ⋯ opens a sheet of the same rows; Want to read is full width and the cover is centred", async ({ page, app }) => {
  await setup(page, app);
  app.wanted = new Set([1]); app.owned = new Set([1]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/book/1");
  const cover = await page.locator(".bv-detail-art .bv-cover").boundingBox(), want = await page.locator("[data-shelf=want]").boundingBox(), own = await page.locator("[data-shelf=owned]").boundingBox();
  expect(Math.abs(cover.x + cover.width / 2 - 195)).toBeLessThanOrEqual(2);
  expect(want.width).toBeGreaterThan(390 - 2 * 32 - 4);
  expect(own.y).toBeGreaterThan(want.y + want.height - 1);
  await menuOf(page).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("button")).toContainText(ORDER);
});

test("Add to list opens a sheet on the existing list control; Share copies the link and says so", async ({ page, app }) => {
  await page.addInitScript(() => { window.__copied = []; Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => { window.__copied.push(text); } } }); Object.defineProperty(navigator, "share", { configurable: true, value: undefined }); });
  await setup(page, app);
  await page.goto("/book/1");
  await expect(page.locator("[data-shelf=want]")).toBeVisible();
  await menuOf(page).click();
  await page.getByRole("menuitem", { name: "Add to list" }).click();
  await expect(page.getByRole("dialog", { name: "Add to list" })).toBeVisible();
  await page.keyboard.press("Escape");
  await menuOf(page).click();
  await page.getByRole("menuitem", { name: "Share" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Link copied" })).toBeVisible();
  expect(await page.evaluate(() => window.__copied)).toEqual([expect.stringContaining("/book/1?ref=share")]);
});

test("the page has no typed arrow characters, only icons", async ({ page, app }) => {
  await setup(page, app);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/book/1");
    await expect(moreBy(page).locator("li").first()).toBeVisible();
    expect(await page.locator("main").innerText()).not.toMatch(ARROWS);
    await expect(page.locator(".bv-breadcrumb svg")).toHaveCount(1);
  }
});

test("a subtitle that only repeats the title is hidden; a real one is shown", async ({ page, app }) => {
  await setup(page, app, { first: { title: "The Color Purple", subtitle: "Color Purple" } });
  await page.goto("/book/1");
  await expect(page.getByRole("heading", { level: 1, name: "The Color Purple" })).toBeVisible();
  await expect(page.locator(".bv-book-head .bv-lead")).toHaveCount(0);
  await setup(page, app, { first: { title: "Circe", subtitle: "A Novel of Gods and Mortals" } });
  await page.goto("/book/1");
  await expect(page.locator(".bv-book-head .bv-lead")).toHaveText("A Novel of Gods and Mortals");
  await setup(page, app, { first: { title: "A Study in Scarlet", subtitle: "Study in Scarlet: The First Sherlock Holmes" } });
  await page.goto("/book/1");
  await expect(page.locator(".bv-book-head .bv-lead")).toHaveCount(0);
});

test("More by: 5 books at 1440 and 4 at 390, never the current book, titles and covers link to the book, See all goes to the author page", async ({ page, app }) => {
  await setup(page, app);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/book/1");
  await expect(moreBy(page).getByRole("heading", { level: 2, name: "More by J.R.R. Tolkien" })).toBeVisible();
  expect(await visibleItems(page)).toBe(5);
  await expect(moreBy(page).getByRole("link", { name: "The Hobbit", exact: true })).toHaveCount(0);
  await expect(moreBy(page).getByRole("link", { name: "The Two Towers", exact: true })).toHaveAttribute("href", "/book/3");
  await expect(moreBy(page).getByRole("link", { name: /^See all/ })).toHaveAttribute("href", "/author/7");
  await expect(moreBy(page).getByRole("link", { name: /^See all/ }).locator("svg")).toHaveCount(1);
  expect(await moreBy(page).locator(".bv-more-by-grid").evaluate(node => getComputedStyle(node).gridTemplateColumns.split(" ").length)).toBe(5);
  for (const item of await moreBy(page).locator("li").all()) expect(await item.locator("button").count()).toBe(0);   // no shelf buttons in this row
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/book/1");
  await expect(moreBy(page).locator("li").first()).toBeVisible();
  expect(await visibleItems(page)).toBe(4);
  expect(await moreBy(page).locator(".bv-more-by-grid").evaluate(node => getComputedStyle(node).gridTemplateColumns.split(" ").length)).toBe(2);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/book/1");
  await moreBy(page).getByRole("link", { name: "The Silmarillion", exact: true }).click();
  await expect(page).toHaveURL(/\/book\/5$/);
});

test("More by is hidden with fewer than 2 other books, with no author id, and when the books can't load", async ({ page, app }) => {
  await setup(page, app);
  await page.route(/\/test-api\/authors\/7\/books/, route => route.fulfill({ status: 200, json: { items: names.slice(0, 2).map((title, index) => ({ ...bookOf(index + 1), title })), total: 2, page: 1, size: 24, pages: 1 } }));
  await page.goto("/book/1");
  await expect(page.locator(".bv-detail")).toBeVisible();
  await expect(page.locator(".bv-description")).toBeVisible();
  await expect(moreBy(page)).toHaveCount(0);                               // only 1 other book is left
  await page.route(/\/test-api\/authors\/7\/books/, route => route.fulfill({ status: 200, json: { items: names.slice(0, 3).map((title, index) => ({ ...bookOf(index + 1), title })), total: 3, page: 1, size: 24, pages: 1 } }));
  await page.goto("/book/1");
  await expect(moreBy(page).locator("li")).toHaveCount(2);                 // 2 left is enough
  await page.route(/\/test-api\/authors\/7\/books/, route => route.fulfill({ status: 503, json: { detail: "Try again" } }));
  await page.goto("/book/1");
  await expect(page.locator(".bv-description")).toBeVisible();
  await expect(moreBy(page)).toHaveCount(0);                               // an error hides it quietly
  await setup(page, app, { authors: [{ name: "No Id Author" }] });
  await page.goto("/book/1");
  await expect(page.locator(".bv-detail-author")).toHaveText("No Id Author");
  await expect(moreBy(page)).toHaveCount(0);
});

test("while the other books load, More by draws nothing (no heading, no blank covers), then arrives with a short fade", async ({ page, app }) => {
  await setup(page, app);
  await page.setViewportSize({ width: 1440, height: 900 });
  let release; const held = new Promise(done => { release = done; });
  await page.route(/\/test-api\/authors\/7\/books/, async route => { await held; return route.fallback(); });
  await page.goto("/book/1");
  await expect(page.locator("#bv-book-title")).toBeVisible();
  await expect(page.locator(".bv-more-by")).toHaveCount(0);
  await expect(page.locator(".bv-skeleton--cover")).toHaveCount(0);
  release();
  await expect(moreBy(page).locator("li")).toHaveCount(5);
  await expect(page.locator(".bv-more-by")).toHaveClass(/bv-arrive/);
});

for (const name of ["light", "dark"]) test(`no sideways scroll at 390, 320 and 200% text; phones centre the cover above the head, Want to read full width with I own it under it; ${name}`, async ({ page, app }) => {
  await theme(page, name);
  await setup(page, app);
  for (const [width, zoom] of [[390, false], [320, false], [390, true]]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/book/1");
    if (zoom) await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
    await expect(moreBy(page).locator("li").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (zoom) continue;
    const art = await page.locator(".bv-detail-art .bv-cover").boundingBox(), head = await page.locator(".bv-book-head").boundingBox();
    // The book shape (approved by Michael 12 Dec 2026): the cover centred, with the head under it.
    expect(Math.abs(art.x + art.width / 2 - width / 2)).toBeLessThanOrEqual(2);
    expect(head.y).toBeGreaterThanOrEqual(art.y + art.height);
    const want = await page.locator("[data-shelf=want]").boundingBox(), own = await page.locator("[data-shelf=owned]").boundingBox();
    expect(want.width).toBeGreaterThan(width - 2 * 32 - 4);
    expect(own.y).toBeGreaterThan(want.y + want.height - 1);
  }
});

test("keyboard order: Back, the options menu, then title, Want to read, I own it, Open, About, then More by", async ({ page, app }) => {
  await setup(page, app);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/book/1");
  await expect(moreBy(page).locator("li").first()).toBeVisible();
  await page.locator("#bv-book-title").focus();
  const seen = [];
  for (let press = 0; press < 14; press += 1) {
    await page.keyboard.press("Tab");
    seen.push(await page.evaluate(() => { const node = document.activeElement; return node?.getAttribute("aria-label") || node?.textContent?.trim() || ""; }));
  }
  const at = pattern => seen.findIndex(text => pattern.test(text));
  const [want, own, open, showMore, seeAll, first] = [at(/Want to read/), at(/I own it/), at(/Open or start/), at(/Show more/), at(/See all/), at(/View The Fellowship|The Fellowship of the Ring/)];
  expect(want).toBeGreaterThanOrEqual(0);
  expect(own).toBeGreaterThan(want); expect(open).toBeGreaterThan(own);
  expect(showMore).toBeGreaterThan(open); expect(seeAll).toBeGreaterThan(showMore); expect(first).toBeGreaterThan(seeAll);
});

test("the Open link goes to start or open the reading, and shows only when reading actions exist", async ({ page, app }) => {
  await setup(page, app);
  await page.goto("/book/1");
  await expect(page.getByRole("link", { name: "Open or start your reading" })).toHaveAttribute("href", "/my-books/start/1");
  app.authenticated = false;
  await page.goto("/book/1");
  await expect(page.locator(".bv-detail")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open or start your reading" })).toHaveCount(0);
});

// ---- Refresh C: the cover leads and the header takes the cover's colour (mock 1, approved 6 Dec 2026) ----

test("a book with a cover colour gets the tinted header band; the colour comes from cover_color", async ({ page, app }) => {
  app.coverColor = "#c8a46e";
  await page.goto("/book/1");
  const article = page.locator("article.bv-detail");
  await expect(article).toHaveClass(/bv-detail--tinted/);
  expect(await article.evaluate(node => node.style.getPropertyValue("--bv-book-tint"))).toBe("#c8a46e");
  expect(await article.evaluate(node => getComputedStyle(node, "::before").backgroundImage)).toContain("gradient");
});

for (const [label, value] of [["no colour yet (null)", null], ["no cover_color field", undefined], ["a value that isn't #rrggbb", "red; background: url(x)"],
  ["the backend's none (\"\")", ""], ["a near-white cover ground (#eee8e3)", "#eee8e3"], ["a grey (#888888)", "#888888"], ["a near-black (#111111)", "#111111"]]) {
  test(`plain paper with ${label}`, async ({ page, app }) => {
    app.coverColor = value;
    await page.goto("/book/1");
    await expect(page.locator("#bv-book-title")).toBeVisible();
    await expect(page.locator("article.bv-detail")).not.toHaveClass(/bv-detail--tinted/);
    expect(await page.locator("article.bv-detail").evaluate(node => node.getAttribute("style"))).toBeNull();
  });
}

// ---- Refresh D: the cover moves from the card to the book page (mock 2, approved 6 Dec 2026) ----

const spyTransitions = page => page.addInitScript(() => {
  window.__vt = 0;
  const real = document.startViewTransition?.bind(document);
  if (real) document.startViewTransition = callback => { window.__vt += 1; return real(callback); };
});

test("a Discover card opens its book page through one view transition, and the book page shows its cover", async ({ page, app }) => {
  await setup(page, app);
  await spyTransitions(page);
  await page.goto("/browse?view=all");
  await page.locator(".bvb-card--tile .bvb-card-cover").first().click();
  await expect(page).toHaveURL(/\/book\/\d+$/);
  await expect(page.locator("#bv-book-title")).toBeVisible();
  await expect(page.locator(".bv-detail-art .bv-cover")).toBeVisible();
  expect(await page.evaluate(() => window.__vt)).toBe(1);
  // Once it has finished, nothing keeps the transition name.
  await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("bv-vt-cover"))).toBe(false);
});

test("with reduced motion the card link works without any view transition", async ({ page, app }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await setup(page, app);
  await spyTransitions(page);
  await page.goto("/browse?view=all");
  await page.locator(".bvb-card--tile h3 a").first().click();
  await expect(page).toHaveURL(/\/book\/\d+$/);
  await expect(page.locator("#bv-book-title")).toBeVisible();
  expect(await page.evaluate(() => window.__vt)).toBe(0);
});

test("without View Transitions in the browser the card link is a plain link", async ({ page, app }) => {
  await setup(page, app);
  await page.addInitScript(() => { delete Document.prototype.startViewTransition; document.startViewTransition = undefined; });
  await page.goto("/browse?view=all");
  await page.locator(".bvb-card--tile h3 a").first().click();
  await expect(page).toHaveURL(/\/book\/\d+$/);
  await expect(page.locator("#bv-book-title")).toBeVisible();
});
