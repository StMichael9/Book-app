import { test as base, expect } from "@playwright/test";
import { GENRES, genreId } from "./support/genres.js";

// Browser fixtures only: every API request is intercepted.
const books = Array.from({ length: 24 }, (_, index) => ({ id: index + 1, title: `Welcome fixture ${String(index + 1).padStart(2, "0")}`,
  authors: [{ id: 1, name: "Fixture Author" }], tags: [], cover_image_url: null, english_title: null }));
const forYouItem = (id, reason) => ({ book: { id, title: books[id - 1].title, authors: [{ id: 1, name: "Fixture Author" }], cover_url: null, published_year: 2021, page_count: 300 }, reason });
const REASONS = [
  { kind: "genre", tag: { key: "fantasy", label: "Fantasy" } }, { kind: "author", author: { id: 1, name: "Fixture Author" } }, { kind: "taste" }, { kind: "popular" },
];

const test = base.extend({
  app: [async ({ page, baseURL }, provide) => {
    const state = { authenticated: true, preferences: [], forYou: { items: [], has_preferences: false }, requests: [], errors: [], forYouFails: false };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url()), method = route.request().method();
      if (url.origin !== new URL(baseURL).origin) { state.errors.push("Unexpected external request"); return route.abort(); }
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length);
      const body = ["POST", "PUT", "PATCH"].includes(method) ? route.request().postDataJSON() : null;
      state.requests.push({ path, method, body, query: url.searchParams });
      const reply = (status, json) => route.fulfill({ status, json });
      if (path === "/health") return route.fulfill({ status: 200, json: { status: "ok" } }); // a returning reader's page wakes the database
      if (path === "/events") return route.fulfill({ status: 204, body: "" });
      if (path === "/auth/refresh") return state.authenticated ? reply(200, {}) : reply(401, { detail: "Session expired" });
      if (path === "/auth/register") return reply(201, {});
      if (path === "/auth/login") { state.authenticated = true; return reply(200, {}); }
      if (path === "/auth/logout") { state.authenticated = false; return reply(200, {}); }
      if (path === "/me/reading-capabilities") return reply(200, { enabled: true, writable: true, contract_version: 1, features: { reading_actions: true, library_import: false } });
      if (path === "/me/home") return reply(200, { current_reads: [], reading_count: 0, paused_count: 0 });
      if (path === "/me/library") return reply(200, { items: [], counts: { all: 0, owned: 0, want: 0, reading: 0, paused: 0, finished: 0, dnf: 0 }, total: url.searchParams.get("facet") === "finished" ? (state.finished ?? 0) : 0, next_cursor: null });
      if (path === "/me/library/lookup") return reply(200, { items: [] });
      if (path === "/books") {
        const tags = url.searchParams.getAll("tag"), items = tags.length ? (state.byTag ? state.byTag[tags[0]] || [] : books) : state.mix || books;
        return reply(200, { items, total: items.length, page: 1, size: 24 });
      }
      if (/^\/books\/\d+$/.test(path)) return reply(200, books[Number(path.split("/").at(-1)) - 1]);
      // A book page loads its description and the author's other books once it has opened; answer them so the test can end at any point.
      if (/^\/books\/\d+\/description$/.test(path)) return reply(404, { detail: "Not found" });
      if (/^\/authors\/\d+\/books$/.test(path)) return reply(200, { items: [], total: 0, page: 1, size: 24, pages: 1 });
      if (path === "/me/preferences" && method === "GET") return reply(200, state.preferences);
      if (path === "/me/preferences" && method === "POST") {
        state.preferences = body.tag_ids.map((id, index) => { const genre = GENRES.find(item => genreId(item.key) === id); return { id: index + 1, tag_id: id, source_text: "", tag: { id, name: genre.key, type: "genre" } }; });
        return reply(200, state.preferences);
      }
      if (path === "/me/taste") return reply(200, { saved: body.book_ids.length, total: body.book_ids.length });
      if (path === "/me/for-you") return state.forYouFails ? reply(500, { detail: "down" }) : reply(200, state.forYou);
      if (path === "/me/profile") return reply(200, { display_name: null, bio: null, initials: "R", handle: null, profile_public: false, show_prompt: Boolean(state.showPrompt), reading_since: 2026 });
      if (path === "/me/stats" || path === "/me/up-next") return reply(404, { detail: "Not found" });
      if (path === "/me/loans") return reply(200, { items: [] });
      if (path === "/me/clubs") return reply(200, { items: [] });
      if (path === "/genres") return reply(200, GENRES.map(genre => ({ ...genre, id: genreId(genre.key) })));
      state.errors.push(`Unhandled request ${method} ${path}`); return reply(500, {});
    });
    await provide(state);
    expect(state.errors).toEqual([]);
  }, { auto: true }],
});

const tasteCalls = app => app.requests.filter(request => request.path === "/me/taste");
const savedCalls = app => app.requests.filter(request => request.path === "/me/preferences" && request.method === "POST");

test("a new account lands on /welcome; Skip goes to Home and sends nothing", async ({ page, app }) => {
  app.authenticated = false;
  await page.goto("/register");
  await page.getByLabel("Email address", { exact: true }).fill("new@example.invalid");
  await page.getByLabel("Password", { exact: true }).fill("Test-password-123");
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page).toHaveURL(/\/welcome$/);
  await expect(page.getByRole("heading", { name: "What should we call you?" })).toBeVisible();
  await expect(page.getByText("Step 1 of 3")).toBeVisible();
  await page.getByRole("button", { name: "Skip for now" }).click();
  await expect(page).toHaveURL(/\/home$/);
  expect(savedCalls(app)).toHaveLength(0);
  expect(tasteCalls(app)).toHaveLength(0);
});

test("registering from a save or return-to flow skips onboarding", async ({ page, app }) => {
  app.authenticated = false;
  await page.goto("/register?returnTo=%2Fbook%2F3&bookId=3&save=want");
  await page.getByLabel("Email address", { exact: true }).fill("new@example.invalid");
  await page.getByLabel("Password", { exact: true }).fill("Test-password-123");
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page).toHaveURL(/\/book\/3\?save=want$/);
});

test("guests are sent to sign in", async ({ page, app }) => {
  app.authenticated = false;
  await page.goto("/welcome");
  await expect(page).toHaveURL(/\/login\?returnTo=%2Fwelcome$/);
});

test("step 1 Next saves the genres; step 2 sends the taps once; Back keeps the chips", async ({ page, app }) => {
  await page.goto("/welcome");
  await page.getByRole("button", { name: "Next", exact: true }).click(); // the name step is skipped with an empty name
  await page.getByText("Fantasy", { exact: true }).click();
  await page.getByText("Romance", { exact: true }).click();
  await expect(page.getByText("2 picked")).toBeVisible();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText("Step 3 of 3")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Tap a few books you’ve enjoyed" })).toBeVisible();
  expect(savedCalls(app).map(call => call.body.tag_ids)).toEqual([[genreId("fantasy"), genreId("romance")]]);
  // One request per chosen genre, never several tags in one (the API ANDs them).
  const lists = app.requests.filter(request => request.path === "/books");
  expect(lists.map(request => request.query.getAll("tag"))).toEqual([["fantasy"], ["romance"]]);
  expect(lists.every(request => request.query.get("sort") === "mix" && request.query.get("size") === "12")).toBe(true);
  const first = page.getByRole("button", { name: "Welcome fixture 01", exact: true });
  await expect(first).toHaveAttribute("aria-pressed", "false");
  await first.click();
  await page.getByRole("button", { name: "Welcome fixture 02", exact: true }).click();
  await expect(page.getByRole("button", { name: "Welcome fixture 01, enjoyed" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByText("2 picked")).toBeVisible();
  await expect(page.getByLabel("Fantasy", { exact: true })).toBeChecked();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("button", { name: "Show my books", exact: true }).click();
  await expect(page).toHaveURL(/\/home$/);
  expect(tasteCalls(app)).toHaveLength(1);
  expect(tasteCalls(app)[0].body).toEqual({ book_ids: [1, 2] });
});

test("Show my books sends the tapped ids once", async ({ page, app }) => {
  await page.goto("/welcome");
  await page.getByRole("button", { name: "Next", exact: true }).click(); // the name step is skipped with an empty name
  await page.getByRole("button", { name: "Next", exact: true }).click();
  expect(savedCalls(app)).toHaveLength(0); // nothing picked: Next skips the save
  expect(app.requests.filter(request => request.path === "/books").at(-1).query.getAll("tag")).toEqual([]);
  await page.getByRole("button", { name: "Welcome fixture 03", exact: true }).click();
  await page.getByRole("button", { name: "Welcome fixture 05", exact: true }).click();
  await page.getByRole("button", { name: "Show my books", exact: true }).click();
  await expect(page).toHaveURL(/\/home$/);
  expect(tasteCalls(app).map(call => call.body)).toEqual([{ book_ids: [3, 5] }]);
});

test("Skip on step 2 goes Home without sending the taps", async ({ page, app }) => {
  await page.goto("/welcome");
  await page.getByRole("button", { name: "Next", exact: true }).click(); // the name step is skipped with an empty name
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("button", { name: "Welcome fixture 03", exact: true }).click();
  await page.getByRole("button", { name: "Skip for now" }).click();
  await expect(page).toHaveURL(/\/home$/);
  expect(tasteCalls(app)).toHaveLength(0);
});

test("Tell us what you like is a row in Start your shelf while no genres are saved, with no banner and no Hide button, and it opens /welcome", async ({ page }) => {
  await page.goto("/home");
  const row = page.getByRole("region", { name: "Start your shelf" }).getByRole("link", { name: /^Tell us what you like/ });
  await expect(row).toContainText("Get better picks in under a minute.");
  await expect(page.getByRole("button", { name: "Hide this" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Tell us what you like" })).toHaveCount(0);
  await row.click();
  await expect(page).toHaveURL(/\/welcome$/);
});

test("the Tell us what you like row is gone once a genre is saved", async ({ page, app }) => {
  app.preferences = [{ id: 1, tag_id: genreId("fantasy"), source_text: "", tag: { id: genreId("fantasy"), name: "fantasy", type: "genre" } }];
  await page.goto("/home");
  await expect(page.getByRole("heading", { name: "Welcome. Let’s fill your first shelf.", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Tell us what you like/ })).toHaveCount(0);
});

test("a new reader's Home has no For you row, even with genres saved", async ({ page, app }) => {
  app.preferences = [{ id: 1, tag_id: genreId("fantasy"), source_text: "", tag: { id: genreId("fantasy"), name: "fantasy", type: "genre" } }];
  app.forYou = { has_preferences: true, items: REASONS.map((reason, index) => forYouItem(index + 1, reason)) };
  await page.goto("/home");
  await expect(page.getByRole("heading", { name: "Welcome. Let’s fill your first shelf.", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "For you" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "For you" })).toHaveCount(0);
});

test("no For you row when has_preferences is false, or when the request fails", async ({ page, app }) => {
  app.forYou = { has_preferences: false, items: [forYouItem(1, { kind: "popular" })] };
  await page.goto("/home");
  await expect(page.getByRole("heading", { name: "Welcome. Let’s fill your first shelf.", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "For you" })).toHaveCount(0);
  app.forYouFails = true;
  await page.reload();
  await expect(page.getByRole("heading", { name: "Welcome. Let’s fill your first shelf.", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "For you" })).toHaveCount(0);
  app.errors.length = 0;
});

const pick = (from, to) => books.slice(from, to);

test("Back, change the genres, Next still shows books", async ({ page, app }) => {
  app.byTag = { fantasy: pick(0, 6), romance: pick(6, 12), horror: pick(12, 18) };
  await page.goto("/welcome");
  await page.getByRole("button", { name: "Next", exact: true }).click(); // the name step is skipped with an empty name
  await page.getByText("Fantasy", { exact: true }).click();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("button", { name: "Welcome fixture 01", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByText("Romance", { exact: true }).click();
  await page.getByText("Horror", { exact: true }).click();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("button", { name: "Welcome fixture 07", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Welcome fixture 13", exact: true })).toBeVisible();
});

test("three genres give a merged, de-duplicated grid with one request per genre", async ({ page, app }) => {
  app.byTag = { fantasy: [books[0], books[1], books[2], books[3]], romance: [books[1], books[4], books[5], books[6]], horror: [books[2], books[7], books[8], books[9]] };
  await page.goto("/welcome");
  await page.getByRole("button", { name: "Next", exact: true }).click(); // the name step is skipped with an empty name
  for (const name of ["Fantasy", "Romance", "Horror"]) await page.getByText(name, { exact: true }).click();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.locator(".bv-welcome-tile")).toHaveCount(10);
  const titles = await page.locator(".bv-welcome-tile").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label")));
  expect(new Set(titles).size).toBe(10);
  // One from each genre in turn, so the first three come from three different genres.
  expect(titles.slice(0, 3)).toEqual(["Welcome fixture 01", "Welcome fixture 03", "Welcome fixture 02"]); // genres are taken in sorted order: fantasy, horror, romance
  const lists = app.requests.filter(request => request.path === "/books");
  expect(lists).toHaveLength(3);
  expect(lists.every(request => request.query.getAll("tag").length === 1 && request.query.get("size") === "8")).toBe(true);
});

test("genres with no books fall back to the plain mix", async ({ page, app }) => {
  app.byTag = { fantasy: [], romance: [] };
  app.mix = pick(10, 16);
  await page.goto("/welcome");
  await page.getByRole("button", { name: "Next", exact: true }).click(); // the name step is skipped with an empty name
  await page.getByText("Fantasy", { exact: true }).click(); await page.getByText("Romance", { exact: true }).click();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("button", { name: "Welcome fixture 11", exact: true })).toBeVisible();
  await expect(page.locator(".bv-welcome-tile")).toHaveCount(6);
  expect(app.requests.filter(request => request.path === "/books").at(-1).query.getAll("tag")).toEqual([]);
});

test("a tap on a book no longer in the grid is not sent", async ({ page, app }) => {
  app.byTag = { fantasy: pick(0, 6), romance: pick(6, 12) };
  await page.goto("/welcome");
  await page.getByRole("button", { name: "Next", exact: true }).click(); // the name step is skipped with an empty name
  await page.getByText("Fantasy", { exact: true }).click();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("button", { name: "Welcome fixture 01", exact: true }).click();
  await page.getByRole("button", { name: "Welcome fixture 02", exact: true }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByText("Fantasy", { exact: true }).click();
  await page.getByText("Romance", { exact: true }).click();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("button", { name: "Welcome fixture 07", exact: true }).click();
  await page.getByRole("button", { name: "Show my books", exact: true }).click();
  await expect(page).toHaveURL(/\/home$/);
  expect(tasteCalls(app).map(call => call.body)).toEqual([{ book_ids: [7] }]);
});

test("the privacy sheet stays closed on /welcome and on the first Home after it, and appears once a book is finished", async ({ page, app }) => {
  app.showPrompt = true;
  await page.goto("/welcome");
  await page.getByRole("button", { name: "Next", exact: true }).click(); // the name step is skipped with an empty name
  await expect(page.getByRole("heading", { name: "What do you like to read?" })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Let friends find you?" })).toHaveCount(0);
  await page.getByRole("button", { name: "Skip for now" }).click();
  await expect(page).toHaveURL(/\/home$/);
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("dialog", { name: "Let friends find you?" })).toHaveCount(0);
  app.finished = 1;
  await page.goto("/home");
  await expect(page.getByRole("dialog", { name: "Let friends find you?" })).toBeVisible();
});

test("at 195px wide (200% zoom on a phone) the tab bar fits, with all five items and 44px-tall targets, and the page does not scroll sideways", async ({ page, app }) => {
  app.preferences = [{ id: 1, tag_id: genreId("fantasy"), source_text: "", tag: { id: genreId("fantasy"), name: "fantasy", type: "genre" } }];
  await page.setViewportSize({ width: 195, height: 700 });
  await page.goto("/home");
  const links = page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link");
  await expect(links).toHaveCount(5);
  const boxes = await links.evaluateAll(nodes => nodes.map(node => { const box = node.getBoundingClientRect(); return { left: box.left, right: box.right, height: box.height }; }));
  for (const box of boxes) { expect(box.left).toBeGreaterThanOrEqual(0); expect(box.right).toBeLessThanOrEqual(195); expect(box.height).toBeGreaterThanOrEqual(44); }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.goto("/book/1");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("the first step asks for a name, pre-filled from the @handle, saves it with Next and goes on to the genres", async ({ page, app }) => {
  const patches = [];
  await page.route("**/me/profile", async route => {
    if (route.request().method() === "PATCH") { patches.push(route.request().postDataJSON()); return route.fulfill({ status: 200, json: { display_name: patches.at(-1).display_name, handle: "rae-reads", initials: "R", profile_public: false, show_prompt: false, reading_since: 2026 } }); }
    return route.fulfill({ status: 200, json: { display_name: null, handle: "rae-reads", initials: "R", profile_public: false, show_prompt: false, reading_since: 2026 } });
  });
  await page.goto("/welcome");
  await expect(page.getByRole("heading", { name: "What should we call you?" })).toBeVisible();
  await expect(page.getByText("Step 1 of 3")).toBeVisible();
  await expect(page.getByText("Only people in your clubs see it, and your profile if you make it public.", { exact: true })).toBeVisible();
  await expect(page.getByText("You can change it any time in Settings.", { exact: true })).toBeVisible();
  const field = page.getByRole("textbox", { name: "Your name" });
  await expect(field).toHaveValue("rae-reads");
  await field.fill("Rae Reads");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("heading", { name: "What do you like to read?" })).toBeVisible();
  await expect(page.getByText("Step 2 of 3")).toBeVisible();
  expect(patches).toEqual([{ display_name: "Rae Reads" }]);
});

test("the name step words a name that is too long or refused, and Skip for now leaves nothing saved", async ({ page }) => {
  const patches = [];
  await page.route("**/me/profile", async route => {
    if (route.request().method() === "PATCH") { patches.push(route.request().postDataJSON()); return route.fulfill({ status: 422, json: { detail: { code: "display_name_reserved" } } }); }
    return route.fulfill({ status: 200, json: { display_name: null, handle: null, initials: "R", profile_public: false, show_prompt: false, reading_since: 2026 } });
  });
  await page.goto("/welcome");
  const field = page.getByRole("textbox", { name: "Your name" });
  await field.fill("x".repeat(41));
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText("Keep it to 40 characters.", { exact: true })).toBeVisible();
  await field.fill("Admin");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText("Pick a different name.", { exact: true })).toBeVisible();
  expect(patches).toEqual([{ display_name: "Admin" }]);
  await page.getByRole("button", { name: "Skip for now" }).click();
  await expect(page).toHaveURL(/\/home$/);
});
