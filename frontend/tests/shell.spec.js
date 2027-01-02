import { test as base, expect } from "@playwright/test";
import { GENRES } from "./support/genres.js";

// (shell.spec.js) The shell fixes of 15 Dec 2026. Same fixtures as navbar.spec.js. Original note: The header and the phone bars: stable links, no theme switch, a slim hide-on-scroll phone bar, header search, an empty avatar
// circle while the profile loads and a 44 px logo. Browser-only fixtures; every API call is mocked.
const books = Array.from({ length: 24 }, (_, index) => ({ id: index + 1, title: `Header fixture ${index + 1}`, subtitle: null, authors: [{ id: 1, name: "An Author" }], tags: [], cover_image_url: null, page_count: 200, published_year: 2001, english_title: null }));

const test = base.extend({
  app: async ({ page, baseURL }, provide) => {
    const state = { authenticated: true, holdCaps: null, holdProfile: null, requests: [], errors: [] };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length), method = request.method();
      state.requests.push({ path, method });
      const reply = (status, json) => route.fulfill({ status, json });
      if (path === "/auth/refresh") return state.authenticated ? reply(200, {}) : reply(401, { detail: "Session expired" });
      if (path === "/health") return route.fulfill({ status: 200, json: { status: "ok" } }); // a returning reader's page wakes the database
      if (path === "/events") return route.fulfill({ status: 204, body: "" });
      if (path === "/genres") return reply(200, GENRES);
      if (path === "/autocomplete/tags/batch") return reply(200, []);
      if (path === "/me/profile") { if (state.holdProfile) await state.holdProfile; return reply(200, { display_name: "Rae", bio: null, initials: "R", handle: null, profile_public: false, show_prompt: false, reading_since: 2026 }); }
      if (path === "/me/reading-capabilities") { if (state.holdCaps) await state.holdCaps; return reply(200, { enabled: true, writable: true, contract_version: 1, features: { reading_actions: true } }); }
      if (path === "/books") return reply(200, { items: books, total: books.length, page: 1, size: 24 });
      // Discover's shelves (the "All" tab, no search or filters) come from GET /discover.
      if (path === "/discover") return reply(200, { personal: false, shelves: [{ key: "widely_read", items: books.slice(0, 8), query: { sort: "popular" } }] });
      if (/^\/books\/\d+$/.test(path)) return reply(200, { ...books[0], description: null });
      if (path === "/me/library/lookup") return reply(200, { items: body(request).book_ids.map(id => ({ book_id: id, entry_id: null, version: null, is_owned: false, is_wanted: false, reading_state: null })) });
      if (path === "/me/library") return reply(200, { items: [], counts: { all: 0, owned: 0, want: 0, reading: 0, paused: 0, finished: 0, dnf: 0 }, total: 0, next_cursor: null, facets: {}, index: null });
      if (path === "/me/home") return reply(200, { current_reads: [], reading_count: 0, paused_count: 0 });
      if (path === "/me/stats" || path === "/me/up-next" || path === "/me/lists" || path === "/me/preferences") return reply(200, path === "/me/stats" ? { year: 2026, books_finished: 0, pages_read: 0, by_month: Array(12).fill(0), top_genres: [], biggest_month: null } : []);
      if (path === "/me/loans" && route.request().method() === "GET") return route.fulfill({ status: 200, json: { items: [] } }); // My Books and Home ask for open loans; none here
      if (path === "/me/clubs") return route.fulfill({ status: 200, json: { items: [] } });
      state.errors.push(`Unhandled ${method} ${path}`);
      return reply(404, { detail: "Not found" });
    });
    await provide(state);
  },
});
const body = request => request.postDataJSON();
// A link's label: the last <span> in a tab (after its icon or avatar), else its own text.
const links = locator => locator.getByRole("link").evaluateAll(nodes => nodes.map(node => { const spans = node.querySelectorAll("span"); return (spans.length ? spans[spans.length - 1] : node).textContent.trim(); }));
const hold = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };


const rgba = value => value.match(/[\d.]+/g).map(Number);
const names = locator => locator.getByRole("link").allInnerTexts();

test("the page scrollbar keeps its place: scrollbar-gutter is stable", async ({ page, app: _app }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/clubs");
  await expect(page.locator("html")).toHaveCSS("scrollbar-gutter", "stable");
});

test("the collapsed phone top bar and the bottom nav are solid paper with no blur", async ({ page, app: _app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/browse?view=all");
  const header = page.locator(".bv-header");
  await expect(page.locator(".bvb-card--tile").first()).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 900));
  await expect(header).toHaveClass(/is-collapsed/);
  for (const locator of [header, page.locator(".bv-mobile-nav")]) {
    const style = await locator.evaluate(node => { const css = getComputedStyle(node); return { bg: css.backgroundColor, filter: css.backdropFilter }; });
    expect(rgba(style.bg).length === 3 || rgba(style.bg)[3] === 1).toBe(true);
    expect(style.filter).toBe("none");
  }
});

test("the avatar has the same soft outline on a band page and a paper page", async ({ page, app: _app }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const path of ["/home", "/clubs"]) {
    await page.goto(path);
    const avatar = page.locator(".bv-header-avatar .bvb-avatar");
    await expect(avatar).toBeVisible();
    const shadow = await avatar.evaluate(node => getComputedStyle(node).boxShadow);
    expect(shadow, path).toMatch(/0px 0px 0px 2px/);
    expect(shadow, path).not.toBe("none");
  }
});

test("the current-page pill is one recipe: a 12% tint of the bar's text, the bar's text colour, no ring", async ({ page, app: _app }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const path of ["/home", "/clubs"]) {
    await page.goto(path);
    const pill = page.locator(".bv-desktop-nav .bv-active");
    await expect(pill).toHaveCount(1);
    const style = await pill.evaluate(node => { const css = getComputedStyle(node); return { bg: css.backgroundColor, color: css.color, shadow: css.boxShadow, bar: getComputedStyle(node.closest(".bv-header")).color }; });
    expect(style.shadow, path).toBe("none");
    expect(style.color, path).toBe(style.bar);
    expect(rgba(style.bg)[3], path).toBeCloseTo(0.12, 1);
  }
});

test("the page title sits one page-top space under the bar on Clubs, Settings and Your reading life", async ({ page, app: _app }) => {
  for (const [width, expected] of [[1440, "32px"], [390, "24px"]]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [path, selector, side] of [["/clubs", ".bv-clubs-list", "paddingTop"], ["/settings", ".bv-settings .bv-page-heading", "paddingTop"], ["/reading-life", ".bv-life-head", "paddingTop"]]) {
      await page.goto(path);
      await expect(page.locator(selector).first()).toBeVisible();
      expect(await page.locator(selector).first().evaluate((node, key) => getComputedStyle(node)[key], side), `${path} at ${width}`).toBe(expected);
    }
  }
});

test("on a phone, Your reading life and Settings light up You; Privacy lights nothing", async ({ page, app: _app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [path, lit] of [["/reading-life", "You"], ["/settings", "You"], ["/privacy", null]]) {
    await page.goto(path);
    const active = page.locator(".bv-mobile-nav a.bv-active");
    if (lit) await expect(active).toHaveAccessibleName(lit); else await expect(active).toHaveCount(0);
  }
});

test("all five phone tabs have the same icon box, so their labels share a baseline", async ({ page, app: _app }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/clubs");
  await expect(page.locator(".bv-mobile-nav a")).toHaveCount(5);
  const tops = await page.locator(".bv-mobile-nav a > span:last-of-type").evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().top * 10) / 10));
  expect(new Set(tops).size).toBe(1);
});

test("a guest sees one set of links on every page", async ({ page, app }) => {
  app.authenticated = false;
  await page.setViewportSize({ width: 1440, height: 900 });
  const nav = page.getByRole("navigation", { name: "Main navigation" }), actions = page.locator(".bv-header-actions");
  for (const [path, right] of [["/", ["Sign in", "Join free"]], ["/browse?view=all", ["Sign in", "Join free"]], ["/login", ["Join free"]], ["/register", []], ["/forgot-password", ["Sign in", "Join free"]]]) {
    await page.goto(path);
    await expect(nav.getByRole("link", { name: "Discover" })).toBeVisible();
    expect(await names(nav), path).toEqual(["Discover", "My Books"]);
    await expect.poll(async () => (await names(actions)).filter(text => ["Sign in", "Join free"].includes(text)), { message: path }).toEqual(right);
  }
});

test("each footer link has a 44px hit area around a 24px row, and the columns never overlap", async ({ page, app: _app }) => {
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/clubs");
    const boxes = await page.locator(".bv-footer-links a").evaluateAll(nodes => nodes.map(node => { const row = node.getBoundingClientRect(), hit = getComputedStyle(node, "::before"); return { row: row.height, hit: parseFloat(hit.height), left: row.left, right: row.right, top: row.top }; }));
    expect(boxes).toHaveLength(3);
    for (const box of boxes) { expect(box.row).toBeGreaterThanOrEqual(24); expect(box.hit).toBeGreaterThanOrEqual(44); }
    for (const [a, b] of boxes.slice(1).map((box, i) => [boxes[i], box])) if (Math.abs(a.top - b.top) < 4) expect(b.left).toBeGreaterThan(a.right);
  }
});

test("the You tab's name is exactly You and the top-bar avatar link stays Your profile, even with the profile loaded", async ({ page, app: _app }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/profile");
  await expect(page.locator(".bv-header-avatar .bvb-avatar")).toBeVisible();
  await expect(page.locator(".bv-header-avatar")).toHaveAccessibleName("Your profile");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".bv-mobile-nav .bvb-avatar")).toBeVisible();
  await expect(page.locator(".bv-mobile-nav a.bv-active")).toHaveAccessibleName("You");
});

test.describe("the Scan button on the band", () => {
  test.use({ hasTouch: true, isMobile: true });
  test("is a 12% on-band tint with an on-band icon on Home, Discover and My Books", async ({ page, app: _app }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of ["/home", "/browse", "/my-books"]) {
      await page.goto(path);
      const scan = page.locator(".bv-header .bv-find-scan");
      await expect(scan, path).toBeVisible();
      const style = await scan.evaluate(node => { const css = getComputedStyle(node); const band = getComputedStyle(node.closest(".bv-header")); return { bg: css.backgroundColor, color: css.color, bar: band.color }; });
      expect(style.color, path).toBe(style.bar);
      expect(rgba(style.bg)[3], path).toBeCloseTo(0.12, 1);
    }
  });
});
