import { test as base, expect } from "@playwright/test";
import { installGenres } from "./support/genres.js";

const books = Array.from({ length: 20 }, (_, index) => ({
  id: index + 1,
  title: `Touch navigation fixture ${index + 1}`,
  authors: [{ id: 1, name: "Local test author" }],
  tags: [{ id: 1, name: "fantasy" }],
  description: "A long local description for checking detail navigation. ".repeat(60),
}));

const test = base.extend({
  app: [async ({ page, baseURL }, use) => {
    const state = { realCover: false, detailDelay: 0, errors: [] };
    page.on("pageerror", (error) => state.errors.push(error.message));
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === "https://covers.openlibrary.org") return route.abort(); // cover art in the book snapshot; never a data request
      if (url.origin !== new URL(baseURL).origin) {
        state.errors.push(`Unexpected external request: ${url.origin}`);
        return route.abort();
      }
      if (url.pathname === "/touch-test-cover.svg") return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450"><rect width="300" height="450" fill="#557766"/></svg>',
      });
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length);
      const catalogue = books.map((book) => ({ ...book,
        cover_image_url: state.realCover ? `${baseURL}/touch-test-cover.svg` : null,
      }));
      if (path === "/auth/refresh") return route.fulfill({ status: 401, json: { detail: "Signed out" } });
      if (path === "/books") return route.fulfill({ json: { items: catalogue, total: 20, page: 1, size: 20 } });
      if (/^\/books\/\d+$/.test(path)) {
        if (state.detailDelay) await new Promise((resolve) => setTimeout(resolve, state.detailDelay));
        return route.fulfill({ json: catalogue[Number(path.split("/")[2]) - 1] });
      }
      if (/^\/(books|me\/library)\/\d+\/description$/.test(path) || /^\/me\/library-imports\/[^/]+\/enrichment$/.test(path)) return route.fulfill({ status: 404, json: { detail: "Not found" } });
      if (path === "/me/profile") return route.fulfill({ status: 200, json: { display_name: null, bio: null, initials: "R", handle: null, profile_public: false, show_prompt: false, reading_since: 2026 } });
      if (path === "/me/stats") return route.fulfill({ status: 200, json: { year: 2026, books_finished: 0, pages_read: 0, by_month: Array(12).fill(0), top_genres: [], biggest_month: null } });
      if (path === "/me/lists") return route.fulfill({ status: 200, json: [] });
      // A book page asks for the author's other books (More by); these fixtures have none.
      if (/^\/authors\/\d+\/books$/.test(path)) return route.fulfill({ status: 200, json: { items: [], total: 0, page: 1, size: 24, pages: 1 } });
      if (path === "/events") return route.fulfill({ status: 204, body: "" }); // the once-per-session visit count, sent only to signed-out visitors
      if (path === "/me/loans" && route.request().method() === "GET") return route.fulfill({ status: 200, json: { items: [] } }); // My Books and Home ask for open loans; none here
      if (path === "/me/clubs") return route.fulfill({ status: 200, json: { items: [] } });
      state.errors.push(`Unhandled test API request: ${path}`);
      return route.fulfill({ status: 500, json: {} });
    });
    await installGenres(page, state);
    await use(state);
    expect(state.errors).toEqual([]);
  }, { auto: true }],
});

test.use({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true });

for (const scenario of [
  { id: 1, target: "cover", realCover: true, delay: 0 },
  { id: 1, target: "title", realCover: false, delay: 0 },
  { id: 12, target: "cover", realCover: false, delay: 1000 },
  { id: 12, target: "title", realCover: true, delay: 1000 },
]) {
  test(`first touch opens book ${scenario.id} via ${scenario.target} with ${scenario.realCover ? "real" : "missing"} cover`, async ({ page, app }) => {
    app.realCover = scenario.realCover;
    app.detailDelay = scenario.delay;
    // T91 quarantine (Discover redesign): Discover tiles carry the save mark, so the cover is no longer a link (BookCard links the cover only without a mark).
    test.fixme(scenario.target === "cover", "T91 quarantine (Discover redesign): the cover of a Discover tile with a save mark is not a link");
    await page.goto("/browse?view=all");
    await expect(page.getByRole("link", { name: "Join free", exact: true })).toBeVisible();
    const title = books[scenario.id - 1].title;
    const link = page.getByRole("link", {
      name: scenario.target === "cover" ? `View ${title}` : title, exact: true,
    });
    await link.scrollIntoViewIfNeeded();
    await link.tap();
    await expect(page).toHaveURL(new RegExp(`/book/${scenario.id}$`));
    const heading = page.getByRole("heading", { name: title, exact: true });
    await expect(heading).toBeVisible();
    await expect(heading).toBeInViewport();
  });
}

test("keyboard skip link focuses main without jumping to the catalogue bottom", async ({ page }) => {
  await page.goto("/browse?view=all");
  await expect(page.getByRole("link", { name: "Touch navigation fixture 1", exact: true })).toBeVisible();
  const skip = page.getByRole("link", { name: "Skip to content", exact: true });
  await skip.focus();
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#bv-main")).toBeFocused();
  await expect(page.getByRole("heading", { level: 1, name: "Discover", exact: true })).toBeInViewport();
});

test("keyboard shelf actions remain visible above the fixed mobile navigation", async ({ page }) => {
  await page.goto("/browse?view=all");
  await expect(page.getByRole("link", { name: "Join free", exact: true })).toBeVisible();
  const title = page.getByRole("link", { name: "Touch navigation fixture 12", exact: true });
  await title.focus();
  const want = page.getByRole("button", { name: "Want to read: Touch navigation fixture 12", exact: true });
  // The save mark sits on the cover, before the title in the tab order: Shift+Tab back, at most three presses.
  for (let press = 0; press < 3 && !(await want.evaluate(node => node === document.activeElement)); press += 1) await page.keyboard.press("Shift+Tab");
  await expect(want).toBeFocused();
  await expect.poll(() => want.evaluate((element) => {
    const nav = document.querySelector(".bv-mobile-nav");
    return element.getBoundingClientRect().bottom <= nav.getBoundingClientRect().top;
  })).toBe(true);
});

test("Discover first touch opens a real book at the top", async ({ page, app }) => {
  app.realCover = true; app.detailDelay = 1000;
  await page.goto("/browse?view=all");
  const cover = page.getByRole("link", { name: books[0].title, exact: true });
  await expect(cover).toBeVisible();
  await cover.tap();
  await expect(page).toHaveURL(/\/book\/1/);
  const heading = page.locator("#bv-book-title");
  await expect(heading).toHaveText(books[0].title);
  await expect(heading).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBeLessThan(180);
});
