import { test as base, expect } from "@playwright/test";
import { installGenres } from "./support/genres.js";

// Browser fixtures only: every API request is intercepted, including the /events beacons.
const book = { id: 1, title: "Beacon fixture", authors: [{ id: 1, name: "Fixture Author" }], tags: [], description: "A fixture.", published_year: 2001, page_count: 200, cover_image_url: null, english_title: null };

const test = base.extend({
  app: async ({ page, baseURL }, provide) => {
    const state = { events: [], errors: [] };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length), reply = (status, json) => route.fulfill({ status, json });
      if (path === "/health") return route.fulfill({ status: 200, json: { status: "ok" } }); // a returning reader's page wakes the database
      if (path === "/events") { if (state.failEvents) return route.abort(); state.events.push({ type: route.request().headers()["content-type"], cookie: route.request().headers().cookie, body: JSON.parse(route.request().postData()) }); return route.fulfill({ status: 204, body: "" }); }
      if (path === "/auth/register") state.registerUrl = url.search;
      if (path === "/auth/refresh") return reply(401, {});
      if (path === "/auth/register" || path === "/auth/login") return reply(200, {});
      if (path === "/me/reading-capabilities") return reply(200, { enabled: false });
      if (path === "/books") return reply(200, { items: url.searchParams.get("book") ? [] : [book], total: url.searchParams.get("book") ? 0 : 1, page: 1, size: 20 });
      if (path === "/books/1") return reply(200, book);
      if (path.startsWith("/autocomplete")) return reply(200, []);
      return reply(200, {});
    });
    await installGenres(page, state);
    await provide(state);
    expect(state.errors).toEqual([]);
  },
});
const names = app => app.events.map(event => event.body.name).filter(name => name !== "landing_visit"); // the once-per-session visit count is tested in growth-pack-2.spec.js

test("registering sends register_started once, with the source and nothing else", async ({ page, app }) => {
  await page.context().addCookies([{ name: "probe", value: "1", url: page.url() === "about:blank" ? (process.env.PW_BASE_URL || "http://127.0.0.1:5189") : page.url() }]);
  await page.goto("/register?src=landing");
  await page.getByLabel("Email address", { exact: true }).fill("reader@example.com");
  await page.getByLabel("Password", { exact: true }).fill("valid-password");
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect.poll(() => names(app)).toEqual(["register_started"]);
  const started = app.events.find(event => event.body.name === "register_started");
  expect(started.body).toEqual({ name: "register_started", src: "landing" });
  expect(started.type).toContain("text/plain");
  expect(started.cookie).toBeUndefined();
  expect(app.registerUrl).toBe("?src=landing");
});

test("the guest save dialog and an empty guest search each send their event once", async ({ page, app }) => {
  await page.goto("/book/1");
  await page.getByRole("button", { name: "Add Beacon fixture to Want to read" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect.poll(() => names(app)).toEqual(["save_prompt_shown"]);
  await page.goto("/browse?book=Project+Hail+Mary");
  await expect(page.locator(".bv-guest-noresults")).toBeVisible();
  await expect.poll(() => names(app)).toEqual(["save_prompt_shown", "guest_search_empty"]);
  await page.waitForTimeout(300);
  expect(names(app)).toHaveLength(2);
});

test("the book page has no share-image button, and a book opened from an older shared link still sends share_visit", async ({ page, app }) => {
  await page.goto("/book/1");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  // The only share control on a book page is the plain Share item in the ⋯ menu (Book shape); the old share-image button stays gone.
  await expect(page.getByRole("button", { name: /share/i })).toHaveCount(0);
  await page.getByRole("button", { name: /^Options for / }).click();
  await expect(page.getByRole("menuitem", { name: /share/i })).toHaveText(["Share"]);
  await page.keyboard.press("Escape");
  await page.goto("/book/1?src=share");
  await expect.poll(() => app.events.filter(event => event.body.name === "share_visit")).toEqual([{ type: expect.stringContaining("text/plain"), body: { name: "share_visit", src: "share" } }]);
});

test("a failing events request never breaks the page, and an unknown source is not registered", async ({ page, app }) => {
  app.failEvents = true;
  await page.goto("/book/1");
  await page.getByRole("button", { name: "Add Beacon fixture to Want to read" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(app.events).toEqual([]);
  await page.goto("/register?src=whatever");
  await page.getByLabel("Email address", { exact: true }).fill("reader@example.com");
  await page.getByLabel("Password", { exact: true }).fill("valid-password");
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect.poll(() => app.registerUrl).toBe("");
});
