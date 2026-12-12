import { test as base, expect } from "@playwright/test";
import { GENRES, genreId, installGenres } from "./support/genres.js";

// Browser fixtures only: the genre list, the catalogue and the reader's preferences are mocked from the contract.
const book = (id, tags) => ({ id, title: `Genre fixture ${id}`, subtitle: null, authors: [{ id, name: `Author ${id}` }], tags, cover_image_url: null, page_count: 300, published_year: 2000, english_title: null, description: "A description." });

const test = base.extend({
  app: async ({ page, baseURL }, provide) => {
    const state = { requests: [], errors: [], authenticated: false, genresFail: false,
      preferences: [{ tag_id: genreId("fantasy"), tag: { id: genreId("fantasy"), name: "fantasy", type: "genre" }, source_text: "" }, { tag_id: 9001, tag: { id: 9001, name: "cozy", type: "mood" }, source_text: "" }],
      books: [book(1, [{ id: genreId("fantasy"), name: "fantasy" }, { id: 9001, name: "cozy" }, { id: 9002, name: "some_unknown_slug" }])] };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url()), method = route.request().method();
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length), reply = (status, json) => route.fulfill({ status, json });
      state.requests.push({ path, method, params: Object.fromEntries(url.searchParams), tags: url.searchParams.getAll("tag"), body: ["POST", "PUT"].includes(method) ? route.request().postDataJSON() : null });
      if (path === "/events") return route.fulfill({ status: 204, body: "" });
      if (path === "/health") return reply(200, { status: "ok" });
      if (path === "/auth/refresh") return state.authenticated ? reply(200, {}) : reply(401, { detail: "Not signed in" });
      if (path === "/me/reading-capabilities") return reply(404, { detail: "Not found" });
      if (path === "/me/books") return reply(200, []);
      if (path === "/me/preferences") return method === "POST" ? reply(200, route.request().postDataJSON().tag_ids.map(id => ({ tag_id: id, tag: { id, name: String(id), type: "genre" }, source_text: "" }))) : reply(200, state.preferences);
      if (path === "/books") return reply(200, { items: state.books, total: state.books.length, page: 1, size: 20 });
      const one = path.match(/^\/books\/(\d+)$/);
      if (one) return reply(200, state.books.find(item => item.id === Number(one[1])) || state.books[0]);
      if (/\/description$/.test(path)) return reply(404, { detail: "Not found" });
      return reply(404, { detail: "Not found" });
    });
    await installGenres(page, state);
    await provide(state);
  },
});

const ALL_LABELS = GENRES.map(genre => genre.label);
const SLUGS = /science_fiction|mystery_crime|historical_fiction|literary_fiction|young_adult|short_stories|graphic_novels|biography_memoir|science_nature|business_money|self_help|philosophy_religion|christian_faith|politics_society|food_cooking|art_music|some_unknown_slug/;

test("Discover's genre row is All plus five genres and More genres; the sheet lists all 28, and a raw key never shows", async ({ page, app }) => {
  await page.goto("/browse?view=all");
  const row = page.getByRole("tablist", { name: "Genres" });
  await expect(row.getByRole("tab")).toHaveCount(6);
  await expect(row.getByRole("tab", { name: "All", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "More genres" }).click();
  const sheet = page.getByRole("dialog", { name: "Genres" });
  await expect(sheet.getByRole("checkbox")).toHaveCount(28);
  for (const label of ALL_LABELS) await expect(sheet.getByRole("checkbox", { name: label, exact: true })).toBeAttached();
  expect(await page.locator("body").innerText()).not.toMatch(SLUGS);
  expect(app.genreRequests).toBe(1);
});

test("the genre tabs work from the keyboard: arrows choose, and the choice is the tag in the address", async ({ page, app: _app }) => {
  await page.goto("/browse");
  await page.getByRole("tab", { name: "All", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Fantasy", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/tag=fantasy$/);
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Science fiction", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/tag=science_fiction$/);
  await expect(page.getByRole("heading", { name: "Science fiction", level: 2 })).toBeAttached();
  await page.getByRole("tab", { name: "All", exact: true }).click();
  await expect(page.getByRole("tab", { name: "All", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/\/browse$/);
});

test("the genres are chosen on the band tabs, one at a time, and the Sort and filters sheet holds no genre list", async ({ page, app }) => {
  await page.goto("/browse?view=all");
  await page.getByRole("tab", { name: "Fantasy", exact: true }).click();
  await expect.poll(() => app.requests.filter(request => request.path === "/books").at(-1).tags).toEqual(["fantasy"]);
  await page.getByRole("tab", { name: "Horror", exact: true }).click();
  await expect.poll(() => app.requests.filter(request => request.path === "/books").at(-1).tags).toEqual(["horror"]);
  await expect(page.getByRole("heading", { name: "Horror", level: 2 })).toBeAttached();
  await page.getByRole("button", { name: /Sort and filters/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
  await expect(dialog.getByText("Fantasy")).toHaveCount(0);
});

test("a book page shows only its genres, by their labels, and hides moods and unknown keys", async ({ page, app: _app }) => {
  await page.goto("/book/1");
  const tags = page.locator(".bv-book-tags");
  await expect(tags.getByRole("link")).toHaveText(["Fantasy"]);
  await expect(tags.getByRole("link", { name: "Fantasy" })).toHaveAttribute("href", "/browse?tag=fantasy");
  expect(await page.locator("body").innerText()).not.toMatch(SLUGS);
  await expect(page.getByText("cozy", { exact: false })).toHaveCount(0);
});

test("when the genre list cannot load, the genre controls are gone and nothing stands in for them", async ({ page, app }) => {
  app.genresFail = true;
  await page.goto("/browse?view=all");
  await expect(page.getByRole("heading", { name: "Books to explore" })).toBeAttached();
  await expect(page.getByRole("tab")).toHaveCount(1);
  await page.getByRole("button", { name: /Sort and filters/ }).click();
  await expect(page.getByRole("dialog").getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByRole("dialog").getByText("Fantasy")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.goto("/book/1");
  await expect(page.locator(".bv-book-tags")).toHaveCount(0);
  expect(await page.locator("body").innerText()).not.toMatch(SLUGS);
});

test("Favourite genres uses the same grouped picker, and saving sends the genres' tag ids, keeping a non-genre choice", async ({ page, app }) => {
  app.authenticated = true;
  await page.goto("/preferences");
  await expect(page.getByRole("group", { name: "Fiction", exact: true }).getByRole("checkbox")).toHaveCount(15);
  await expect(page.getByRole("group", { name: "Nonfiction and more", exact: true }).getByRole("checkbox")).toHaveCount(13);
  await expect(page.getByRole("checkbox", { name: "Fantasy", exact: true })).toBeChecked();
  await page.getByRole("checkbox", { name: "Travel", exact: true }).click({ force: true });
  await expect(page.getByRole("checkbox", { name: "Travel", exact: true })).toBeChecked();
  await page.getByRole("checkbox", { name: "Fantasy", exact: true }).click({ force: true });
  await expect(page.getByRole("checkbox", { name: "Fantasy", exact: true })).not.toBeChecked();
  await page.getByRole("button", { name: "Save genres" }).click();
  await expect.poll(() => app.requests.find(request => request.path === "/me/preferences" && request.method === "POST")?.body?.tag_ids).toEqual([9001, genreId("travel")]);
});

test("Favourite genres explains itself when the genre list is down, and offers a retry", async ({ page, app }) => {
  app.authenticated = true; app.genresFail = true;
  await page.goto("/preferences");
  await expect(page.getByText("Genres aren’t available right now.")).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  app.genresFail = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("checkbox", { name: "Fantasy", exact: true })).toBeChecked();
});

test("the genre tabs scroll sideways on a phone and wrap on a desktop, never cut off", async ({ page, app: _app }) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/browse?view=all");
    const row = page.getByRole("tablist", { name: "Genres" });
    await expect(row.getByRole("tab")).toHaveCount(6);
    const sizes = await row.evaluate(node => ({ scroll: node.scrollWidth, client: node.clientWidth }));
    if (width > 700) expect(sizes.scroll).toBeLessThanOrEqual(sizes.client + 1);
    else { expect(sizes.scroll).toBeGreaterThan(sizes.client); await expect(row).toHaveCSS("overflow-x", "auto"); }
  }
});

test("a chosen genre far along the row is scrolled into view", async ({ page, app: _app }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/browse?tag=food_cooking");
  const pill = page.getByRole("tab", { name: "Food & cooking", exact: true });
  await expect(pill).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => page.getByRole("tablist", { name: "Genres" }).evaluate(row => { const checked = row.querySelector("[aria-selected=true]"); return checked.offsetLeft >= row.scrollLeft - 1 && checked.offsetLeft + checked.offsetWidth <= row.scrollLeft + row.clientWidth + 1; })).toBe(true);
});

test("the genre words are the same everywhere: genre, never subject", async ({ page, app }) => {
  await page.goto("/browse?view=all");
  await expect(page.getByRole("tablist", { name: "Genres" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "All", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: /Sort and filters/ }).click();
  await expect(page.getByRole("dialog")).not.toContainText(/subject/i);
  await page.keyboard.press("Escape");
  app.authenticated = true;
  await page.goto("/preferences");
  await expect(page.getByRole("heading", { name: "Favourite genres", level: 1 })).toBeVisible();
  await expect(page.getByText("Books in these genres show first when you browse. Choose as many as you like.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Favourite genres" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Save genres" })).toBeVisible();
  expect(await page.locator("main").innerText()).not.toMatch(/subject|discovery|Save preferences/i);
});

test("Back on Favourite genres goes to the page before it, or to Settings on a direct link", async ({ page, app }) => {
  app.authenticated = true;
  await page.goto("/settings");
  await page.getByRole("link", { name: /^Favourite genres/ }).click();
  await expect(page).toHaveURL(/\/preferences$/);
  await page.getByRole("link", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await page.goto("/preferences");
  await page.getByRole("link", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
});

test("when the genre list carries each genre's id, saving uses it and makes no tag lookup", async ({ page, app }) => {
  app.authenticated = true; app.genresWithIds = true;
  await page.goto("/preferences");
  await expect(page.getByRole("checkbox", { name: "Fantasy", exact: true })).toBeChecked();
  await page.getByRole("checkbox", { name: "Travel", exact: true }).click({ force: true });
  await expect(page.getByRole("checkbox", { name: "Travel", exact: true })).toBeChecked();
  await page.getByRole("button", { name: "Save genres" }).click();
  await expect.poll(() => app.requests.find(request => request.path === "/me/preferences" && request.method === "POST")?.body?.tag_ids).toEqual([9001, genreId("fantasy"), genreId("travel")]);
  expect(app.requests.filter(request => request.path === "/autocomplete/tags/batch")).toHaveLength(0);
});
