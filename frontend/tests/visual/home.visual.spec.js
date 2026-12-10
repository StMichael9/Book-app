import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test as base, expect } from "@playwright/test";
import { installGenres } from "../support/genres.js";
import { VARIANTS } from "./support.js";

// Home at 390 and 1440, light and dark: a reader mid-book (two books, a club book, an overdue loan, pins), each Up next chip, the progress sheet,
// a reader with nothing started, and a new reader. The API is fully mocked with fixed data and a fixed clock. Baselines are made only in CI on Linux
// (see support.js). HOME_SHOTS=<folder> with VISUAL_ALLOW_LOCAL=1 saves full-page pictures there for review instead of comparing (never commit them).
const TITLES = ["Middlemarch", "Circe", "Kindred", "The Overstory", "Beloved", "Gilead", "Hamnet", "Orlando"];
const book = (id, title, pages = 300) => ({ id, title, authors: [{ id, name: `Author ${id}` }], tags: [], cover_image_url: null, page_count: pages, english_title: null });
const entry = (id, extra = {}) => ({ id: 100 + id, book_id: id, book: book(id, TITLES[id - 1], id <= 3 ? 200 : 400), is_owned: id % 2 === 1, is_wanted: id % 2 === 0, version: 1, reading_state: null,
  private_title: null, private_author: null, save_note: null, snippet: null, created_at: `2026-0${(id % 9) + 1}-01T00:00:00Z`, updated_at: "2026-10-01T00:00:00Z", ...extra });
const reading = (id, title, author, value, total) => ({ entry: { ...entry(id), id: 200 + id, book_id: 50 + id, book: { ...book(50 + id, title, total), authors: [{ id: 50 + id, name: author }] }, reading_state: "reading", version: 3 },
  attempt: { id: `attempt-${id}`, state: "reading", started_on: "2026-11-13", progress_unit: "pages", progress_value: value, total_pages: total } });
const pin = id => ({ entry_id: 100 + id, book_id: id, title: TITLES[id - 1], authors: [`Author ${id}`], author_ids: [id], cover_url: null, owned: id % 2 === 1, want: id % 2 === 0, page_count: 300 });
const forYou = { has_preferences: true, items: [[31, "Brightly Woven", { kind: "genre", tag: { label: "Fantasy" } }], [32, "Second Light", { kind: "author", author: { name: "Writer 32" } }], [33, "Quiet Tide", { kind: "genre", tag: { label: "Literary fiction" } }], [34, "The Salt Road", null], [35, "A Small Fire", { kind: "author", author: { name: "Writer 35" } }]]
  .map(([id, title, reason]) => ({ book: { id, title, authors: [{ id: 70 + id, name: `Writer ${id}` }], cover_image_url: null }, reason })) };
const club = { id: 4, name: "Thursday Readers", color: "sage", role: "member", member_count: 5, current_book: { club_book_id: 1, book_id: 51, title: "Piranesi", cover: null, page_count: 224 },
  next_checkpoint: { unit: "pages", value: 105, due_on: "2026-12-11", label: "Part 2" }, my_progress: null, new_posts: 0, has_new: false, checkpoint_due_soon: false, next_meeting_at: null, recent_covers: [] };
const loan = { id: 901, direction: "lent", entry_id: 103, book_id: 3, title: "Kindred", authors: [], person_name: "Kamara", due_on: "2026-12-02", overdue: true };

const test = base.extend({
  app: [async ({ page, baseURL }, provide) => {
    const state = { errors: [], reads: [reading(1, "Piranesi", "Susanna Clarke", 92, 224), reading(2, "Hellbent", "Gregg Hurwitz", 350, 406)], entries: Array.from({ length: 14 }, (_, index) => entry(index + 1, { book: book(index + 1, TITLES[index] || `Another book ${index + 1}`, index + 1 >= 10 || index + 1 <= 3 ? 200 : 400) })), pins: [pin(1), pin(2), pin(3), pin(4)], loans: [loan], clubs: [club], forYou, empty: false };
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
      if (path === "/me/home") return reply(200, { current_reads: state.empty ? [] : state.reads, reading_count: state.empty ? 0 : state.reads.length, paused_count: 0 });
      if (path === "/me/loans") return reply(200, { items: state.empty ? [] : state.loans });
      if (path === "/me/clubs") return reply(200, { items: state.empty ? [] : state.clubs });
      if (path === "/me/for-you") return reply(200, state.empty ? { has_preferences: false, items: [] } : state.forYou);
      if (path === "/me/up-next") return reply(200, state.empty ? [] : state.pins);
      if (path === "/me/stats") return reply(200, { year: 2026, books_finished: 4, pages_read: 1200, median_days: 9, biggest_month: 5, by_month: [], top_genres: [], shelf: { owned_unfinished: 4, want: 4, oldest_waiting: { entry_id: 108, book_id: 8, title: "Orlando", cover_url: null, saved_at: "2021-03-01T00:00:00Z" } } });
      if (path === "/me/library/lookup") return reply(200, { items: [] });
      if (path === "/me/library") {
        const items = state.empty ? [] : state.entries, facet = url.searchParams.get("facet"), owned = url.searchParams.get("owned") === "true";
        let list = items; if (facet === "want") list = list.filter(item => item.is_wanted); if (owned) list = list.filter(item => item.is_owned); if (url.searchParams.get("length") === "short") list = list.filter(item => item.book.page_count < 250);
        return reply(200, { items: list, counts: { all: items.length, owned: items.filter(item => item.is_owned).length, want: items.filter(item => item.is_wanted).length, reading: 2, paused: 0, finished: 0, dnf: 0 }, total: list.length, next_cursor: null,
          facets: { length: [{ value: "short", label: "Short", count: 3 }], subject: [{ value: 7, label: "Fantasy", count: 4 }] }, index: null });
      }
      if (/^\/me\/library\/\d+\/reading$/.test(path)) return reply(200, { entry: entry(Number(path.split("/")[3]) - 100), current_attempt: null, editions: [] });
      if (/^\/me\/library\/\d+\/reading$/.test(path)) return reply(200, { entry: entry(Number(path.split("/")[3]) - 100), current_attempt: null, editions: [] });
      if (path === "/me/preferences") return reply(200, []);
      if (path === "/books") return reply(200, { items: Array.from({ length: 12 }, (_, index) => book(61 + index, ["The Night Circus", "Circe", "Klara and the Sun", "Normal People", "The Bee Sting", "Middlemarch", "Piranesi", "Hamnet", "Beloved", "Kindred", "Gilead", "Orlando"][index])), total: 12, page: 1, size: 20 });
      state.errors.push(`Unhandled request ${path}`); return reply(404, { detail: "Not found" });
    });
    await installGenres(page, state);
    await provide(state);
    expect(state.errors).toEqual([]);
  }, { auto: true }],
});

const shotDir = process.env.HOME_SHOTS;
async function shoot(page, name, width, theme, target) {
  await page.evaluate(() => document.fonts.ready);
  await page.locator(".bv-cover img").evaluateAll(images => Promise.all(images.map(image => image.decode().catch(() => {}))));
  if (shotDir) { mkdirSync(shotDir, { recursive: true }); await page.screenshot({ path: join(shotDir, `${name}-${width}-${theme}.png`), fullPage: true }); return; }
  await expect(target || page.locator("main")).toHaveScreenshot(`${name}-${width}-${theme}.png`);
}

for (const [theme, width, height] of VARIANTS) {
  const open = async (page, path = "/home") => {
    test.skip(process.platform !== "linux" && !process.env.VISUAL_ALLOW_LOCAL, "Visual baselines are made in CI on Linux only.");
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(value => localStorage.setItem("bookvane-theme", value), theme);
    await page.setViewportSize({ width, height });
    await page.goto(path);
    await page.addStyleTag({ content: ".bv-skip, .bv-mobile-nav { display: none !important; } .bv-root header { position: static !important; }" });
  };
  const suffix = `at ${width} (${theme})`;

  test(`home, a reader mid-book ${suffix}`, async ({ page }) => {
    await open(page);
    await expect(page.getByRole("button", { name: "Pinned" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("With Thursday Readers")).toBeVisible();
    await expect(page.getByRole("region", { name: "On loan" })).toBeVisible();
    await shoot(page, "home-reader", width, theme);
  });

  for (const [name, chip] of [["foryou", "For you"], ["short", "Something short"], ["own", "Something I own"], ["wait", "Waiting longest"]]) test(`home, the ${chip} chip ${suffix}`, async ({ page }) => {
    await open(page);
    await page.getByRole("group", { name: "What Up next shows" }).getByRole("button", { name: chip }).click();
    await expect(page.getByRole("button", { name: chip })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("region", { name: "Up next" }).locator(".bvb-card--tile").first()).toBeVisible();
    await expect(page.locator(".bv-home-shelf.is-busy")).toHaveCount(0);
    // The click scrolls the chip row by however much it takes to reach the chip, which varies run to run.
    // Pin the row: the chosen chip's right edge at the row's right edge, or no scroll when it already fits.
    await page.getByRole("group", { name: "What Up next shows" }).evaluate(group => {
      let box = group; while (box && box.scrollWidth <= box.clientWidth) box = box.parentElement;
      if (!box) return;
      const chip = group.querySelector('[aria-pressed="true"]'), edge = chip.getBoundingClientRect().right - box.getBoundingClientRect().left + box.scrollLeft;
      box.scrollTo({ left: Math.max(0, Math.ceil(edge - box.clientWidth)), behavior: "instant" });
    });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await shoot(page, `home-chip-${name}`, width, theme, page.getByRole("region", { name: "Up next" }));
  });

  test(`home, the Update progress sheet ${suffix}`, async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Update progress for Piranesi" }).click();
    const sheet = page.getByRole("dialog", { name: "Piranesi" });
    await expect(sheet).toBeVisible();
    await page.waitForTimeout(400);
    await shoot(page, "home-sheet", width, theme, sheet);
  });

  test(`home, Edit pins ${suffix}`, async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Up next" });
    await expect(sheet).toBeVisible();
    await page.waitForTimeout(400);
    await shoot(page, "home-edit", width, theme, sheet);
  });

  test(`home, nothing started ${suffix}`, async ({ page, app }) => {
    app.reads = []; app.loans = []; app.clubs = [];
    await open(page);
    await expect(page.getByRole("region", { name: "Nothing started yet." })).toBeVisible();
    await shoot(page, "home-empty", width, theme);
  });

  test(`home, a new reader ${suffix}`, async ({ page, app }) => {
    app.empty = true;
    await open(page);
    await expect(page.getByRole("heading", { name: "Pick a few books" })).toBeVisible();
    await shoot(page, "home-first-run", width, theme);
  });
}
