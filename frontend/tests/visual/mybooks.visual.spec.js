import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test as base, expect } from "@playwright/test";
import { GENRES, genreId, installGenres } from "../support/genres.js";
import { VARIANTS } from "./support.js";

// My Books at 390 and 1440, light and dark: each shelf as covers, the list view with its A to Z rail, filters on (with their chips), the Sort and
// filters sheet, an empty shelf and the ⋯ menu. The API is fully mocked with fixed data and a fixed clock. Baselines are made only in CI on Linux
// (see support.js). MYBOOKS_SHOTS=<folder> with VISUAL_ALLOW_LOCAL=1 saves full-page pictures there for review instead of comparing (never commit them).
// [id, title, author, reading state, owned, wanted, finished on, pages, progress]
const ROWS = [
  [1, "Circe", "Madeline Miller", null, false, true, null, 400], [2, "Hellbent", "Gregg Hurwitz", "reading", false, false, null, 406, 350], [3, "Piranesi", "Susanna Clarke", "reading", true, false, null, 224, 92],
  [4, "Middlemarch", "George Eliot", null, true, false, null, 880], [5, "Klara and the Sun", "Kazuo Ishiguro", "finished", false, false, "2026-11-10", 303], [6, "The Bee Sting", "Paul Murray", null, false, true, null, 640],
  [7, "Small Things Like These", "Claire Keegan", "finished", true, false, "2026-10-05", 116], [8, "The Secret History", "Donna Tartt", null, true, false, null, 559], [9, "Normal People", "Sally Rooney", null, false, true, null, 266],
  [10, "Foster", "Claire Keegan", "finished", false, false, "2026-09-14", 88], [11, "East of Eden", "John Steinbeck", null, true, false, null, 601], [12, "Ego is the Enemy", "Ryan Holiday", "paused", false, false, null, 226],
  [13, "Beloved", "Toni Morrison", null, true, true, null, 324], [14, "Kindred", "Octavia Butler", "reading", false, false, null, 287, 35], [15, "Gilead", "Marilynne Robinson", "finished", true, false, "2026-08-21", 247],
  [16, "Hamnet", "Maggie O’Farrell", null, false, true, null, 305], [17, "Orlando", "Virginia Woolf", null, true, true, null, 240], [18, "The Overstory", "Richard Powers", "paused", false, false, null, 502],
];
const book = (id, title, author, pages) => ({ id, title, authors: [{ id: 300 + id, name: author }], tags: [], cover_image_url: null, page_count: pages, english_title: null });
const entry = ([id, title, author, state, owned, wanted, finished, pages]) => ({ id: 100 + id, book_id: id, book: book(id, title, author, pages), is_owned: owned, is_wanted: wanted, version: 1, reading_state: state, finished_on: finished,
  private_title: null, private_author: null, created_at: "2026-09-01T00:00:00Z", updated_at: "2026-10-01T00:00:00Z" });
const letterOf = text => (/^[a-z]/i.test(text) ? text[0].toUpperCase() : "#");
const surname = author => author.split(" ").at(-1);
const attempts = ROWS.filter(row => row[3] === "reading").map(row => ({ entry: { ...entry(row), version: 3 }, attempt: { id: `attempt-${row[0]}`, state: "reading", started_on: "2026-11-13", progress_unit: "pages", progress_value: row[8], total_pages: row[7] } }));
const FACETS = {
  subject: ["fantasy", "literary_fiction", "historical_fiction", "mystery_crime", "classics", "science_fiction"].map((key, index) => ({ value: genreId(key), label: GENRES.find(genre => genre.key === key).label, count: 6 - index })),
  length: [{ value: "short", label: "Short", count: 6 }, { value: "medium", label: "Medium", count: 7 }, { value: "long", label: "Long", count: 5 }],
  author: [{ value: "301", label: "Madeline Miller", count: 1 }, { value: "307", label: "Claire Keegan", count: 2 }, { value: "309", label: "Sally Rooney", count: 1 }],
};

const test = base.extend({
  app: [async ({ page, baseURL }, provide) => {
    const state = { errors: [], entries: ROWS.map(entry) };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.clock.setFixedTime(new Date("2026-12-08T19:30:00"));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length), reply = (status, json) => route.fulfill({ status, json });
      if (path === "/events") return route.fulfill({ status: 204, body: "" });
      if (path === "/auth/refresh") return reply(200, {});
      if (path === "/health") return reply(200, { status: "ok" });
      if (path === "/me/reading-capabilities") return reply(200, { enabled: true, writable: true, contract_version: 1, features: { reading_actions: true, library_import: true } });
      if (path === "/me/profile") return reply(200, { display_name: "Saint", bio: null, initials: "S", handle: null, profile_public: false, show_prompt: false, reading_since: 2026 });
      if (path === "/me/home") return reply(200, { current_reads: attempts.filter(read => state.entries.some(item => item.id === read.entry.id)), reading_count: 3, paused_count: 2 });
      if (path === "/me/loans") return reply(200, { items: [] });
      if (path === "/me/clubs") return reply(200, { items: [] });
      if (path === "/me/library/lookup") return reply(200, { items: [] });
      if (/^\/me\/library\/\d+\/reading$/.test(path)) return reply(404, { detail: "Not found" }); // workspaces warmed in the background; not part of this page
      if (path.startsWith("/me/library/facets/")) return reply(200, { items: FACETS.author });
      if (path === "/me/library") {
        const query = url.searchParams, facet = query.get("facet"), sort = query.get("sort") || "added", needle = (query.get("q") || "").toLowerCase();
        const all = state.entries, titleOf = item => item.book.title, authorOf = item => item.book.authors[0].name;
        let list = all.filter(item => !needle || `${titleOf(item)} ${authorOf(item)}`.toLowerCase().includes(needle));
        if (query.get("owned") === "true") list = list.filter(item => item.is_owned);
        if (query.get("length") === "short") list = list.filter(item => item.book.page_count < 250);
        if (facet === "want") list = list.filter(item => item.is_wanted);
        if (["reading", "paused", "finished", "dnf"].includes(facet)) list = list.filter(item => item.reading_state === facet);
        if (sort === "title") list = [...list].sort((a, b) => titleOf(a).localeCompare(titleOf(b)));
        if (sort === "author") list = [...list].sort((a, b) => surname(authorOf(a)).localeCompare(surname(authorOf(b))));
        const key = item => (sort === "author" ? surname(authorOf(item)) : titleOf(item));
        const index = ["title", "author"].includes(sort) ? Object.fromEntries([..."ABCDEFGHIJKLMNOPQRSTUVWXYZ#"].map(letter => [letter, list.filter(item => letterOf(key(item)) === letter).length])) : null;
        const count = test => all.filter(test).length;
        return reply(200, { items: list, total: list.length, next_cursor: null, facets: FACETS, index,
          counts: { all: all.length, owned: count(item => item.is_owned), want: count(item => item.is_wanted), reading: count(item => item.reading_state === "reading"), paused: count(item => item.reading_state === "paused"), finished: count(item => item.reading_state === "finished"), dnf: 0 } });
      }
      if (path === "/books") return reply(200, { items: [], total: 0, page: 1, size: 20 });
      state.errors.push(`Unhandled request ${path}`); return reply(404, { detail: "Not found" });
    });
    await installGenres(page, state);
    await provide(state);
    expect(state.errors).toEqual([]);
  }, { auto: true }],
});

const shotDir = process.env.MYBOOKS_SHOTS;
async function shoot(page, name, width, theme, target) {
  await page.evaluate(() => document.fonts.ready);
  await page.locator(".bv-cover img").evaluateAll(images => Promise.all(images.map(image => image.decode().catch(() => {}))));
  if (shotDir) { mkdirSync(shotDir, { recursive: true }); await page.screenshot({ path: join(shotDir, `${name}-${width}-${theme}.png`), fullPage: !target }); return; }
  await expect(target || page.locator("main")).toHaveScreenshot(`${name}-${width}-${theme}.png`);
}

for (const [theme, width, height] of VARIANTS) {
  const open = async (page, path = "/my-books", view = "covers") => {
    test.skip(process.platform !== "linux" && !process.env.VISUAL_ALLOW_LOCAL, "Visual baselines are made in CI on Linux only.");
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(([value, shown]) => { localStorage.setItem("bookvane-theme", value); localStorage.setItem("bookvane-library-view", shown); }, [theme, view]);
    await page.setViewportSize({ width, height });
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "My Books", level: 1 })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: /books?$/ })).toBeVisible();
    await page.addStyleTag({ content: ".bv-skip, .bv-mobile-nav { display: none !important; } .bv-root header { position: static !important; }" });
  };
  const suffix = `at ${width} (${theme})`;

  for (const [name, path, tab] of [["all", "/my-books", "All"], ["reading", "/my-books?status=reading", "Reading"], ["want", "/my-books?status=want", "Want to read"], ["owned", "/my-books?owned=1", "Owned"], ["finished", "/my-books?status=finished", "Finished"], ["paused", "/my-books?status=paused", "Paused"]]) {
    test(`my books, the ${tab} shelf as covers ${suffix}`, async ({ page }) => {
      await open(page, path);
      await expect(page.getByRole("tab", { name: new RegExp(`^${tab}`) })).toHaveAttribute("aria-selected", "true");
      await expect(page.locator(".bvb-card--tile").first()).toBeVisible();
      await shoot(page, `shelf-${name}`, width, theme);
    });
  }

  test(`my books, the list with its A to Z rail ${suffix}`, async ({ page }) => {
    await open(page, "/my-books?sort=title", "list");
    await expect(page.getByRole("navigation", { name: "Jump to a letter" })).toBeVisible();
    await expect(page.locator(".bv-mybooks-list .bvb-row").first()).toBeVisible();
    await shoot(page, "list-rail", width, theme);
  });

  test(`my books, filters on with their chips ${suffix}`, async ({ page }) => {
    await open(page, `/my-books?length=short&subject=${genreId("fantasy")}&status=finished`);
    await expect(page.getByRole("group", { name: "Active filters" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Remove Short" })).toBeVisible();
    await shoot(page, "filters-on", width, theme);
  });

  test(`my books, the Sort and filters sheet ${suffix}`, async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Sort and filters" }).click();
    const sheet = page.getByRole("dialog", { name: "Sort and filters" });
    await expect(sheet).toBeVisible();
    await page.waitForTimeout(400);
    await shoot(page, "sheet", width, theme, sheet);
  });

  test(`my books, the Sort and filters sheet scrolled to Author ${suffix}`, async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Sort and filters" }).click();
    const sheet = page.getByRole("dialog", { name: "Sort and filters" });
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "All authors" }).scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await shoot(page, "sheet-author", width, theme, sheet);
  });

  test(`my books, the author finder ${suffix}`, async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Sort and filters" }).click();
    await page.getByRole("button", { name: "All authors" }).click();
    const sheet = page.getByRole("dialog", { name: "Author" });
    await expect(sheet).toBeVisible();
    await page.waitForTimeout(400);
    await shoot(page, "author-finder", width, theme, sheet);
  });

  test(`my books, an empty shelf ${suffix}`, async ({ page, app }) => {
    app.entries = app.entries.filter(item => item.reading_state !== "paused");
    await open(page, "/my-books?status=paused");
    await expect(page.getByRole("heading", { name: "No paused books." })).toBeVisible();
    await shoot(page, "empty-shelf", width, theme);
  });

  test(`my books, the ⋯ menu ${suffix}`, async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Options for My Books" }).click();
    const menu = width < 700 ? page.getByRole("dialog", { name: "My Books" }) : page.getByRole("menu", { name: "Options for My Books" });
    await expect(menu).toBeVisible();
    await page.waitForTimeout(400);
    await shoot(page, "menu", width, theme, menu);
  });
}
