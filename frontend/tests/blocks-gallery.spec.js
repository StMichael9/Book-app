import { test as base, expect } from "@playwright/test";

// Browser fixtures only: every API request is intercepted, with a mocked admin or reader session.
const test = base.extend({
  app: [async ({ page, baseURL }, provide) => {
    const state = { role: "admin", errors: [] };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url()), method = route.request().method();
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length), reply = (status, json) => route.fulfill({ status, json });
      if (path === "/events") return route.fulfill({ status: 204, body: "" });
      if (path === "/auth/refresh") return state.role === "guest" ? reply(401, {}) : reply(200, {});
      if (path === "/me/reading-capabilities") return reply(200, { enabled: true, writable: true, contract_version: 1, features: { reading_actions: true } });
      if (path === "/me/home") return reply(200, { current_reads: [], reading_count: 0, paused_count: 0 });
      if (path === "/me/library") return reply(200, { items: [], counts: { all: 0, owned: 0, want: 0, reading: 0, paused: 0, finished: 0, dnf: 0 }, total: 0, next_cursor: null });
      if (path === "/me/library/lookup") return reply(200, { items: [] });
      if (path === "/books") return reply(200, { items: [], total: 0, page: 1, size: 20 });
      if (path === "/genres") return reply(200, []);
      if (path === "/me/profile") return reply(200, { display_name: "Admin", bio: null, initials: "A", handle: null, profile_public: false, show_prompt: false, reading_since: 2026 });
      if (path === "/me/clubs") return reply(200, { items: [] });
      if (path === "/admin/overview") return state.role === "admin" ? reply(200, { readers: {}, clubs: {}, subscriptions: {} }) : reply(403, { detail: "Not allowed" });
      state.errors.push(`Unhandled request ${method} ${path}`); return reply(500, {});
    });
    await provide(state);
    expect(state.errors).toEqual([]);
  }, { auto: true }],
});

test("the gallery opens for an admin and asks search engines to stay away", async ({ page }) => {
  await page.goto("/admin/blocks");
  await expect(page.getByRole("heading", { name: "Blocks", level: 1 })).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow");
});

test("a reader gets the normal not-found page", async ({ page, app }) => {
  app.role = "reader";
  await page.goto("/admin/blocks");
  await expect(page.getByText("This page isn’t on the shelf.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Blocks" })).toHaveCount(0);
});

test("a signed-out visitor gets the normal not-found page", async ({ page, app }) => {
  app.role = "guest";
  await page.goto("/admin/blocks");
  await expect(page.getByText("This page isn’t on the shelf.")).toBeVisible();
});
