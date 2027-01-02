import { test as base, expect } from "@playwright/test";

// Screenshot tests of the building blocks and the five page shapes. The API is fully mocked (an admin session, fixed time, fixed data)
// and nothing leaves the origin. Baselines are made only in CI on Linux (the Playwright image pinned to @playwright/test's version):
// a laptop's fonts and rendering differ, so on Windows or macOS these tests skip unless VISUAL_ALLOW_LOCAL is set (never commit those PNGs).
export const VARIANTS = [["light", 390, 844], ["dark", 390, 844], ["light", 1440, 1000], ["dark", 1440, 1000]];

export const test = base.extend({
  app: [async ({ page, baseURL }, provide) => {
    const state = { errors: [] };
    page.on("pageerror", error => state.errors.push(error.message));
    await page.clock.setFixedTime(new Date("2026-12-07T09:00:00Z"));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length), reply = (status, json) => route.fulfill({ status, json });
      if (path === "/health") return route.fulfill({ status: 200, json: { status: "ok" } }); // a returning reader's page wakes the database
      if (path === "/events") return route.fulfill({ status: 204, body: "" });
      if (path === "/auth/refresh") return reply(200, {});
      if (path === "/me/reading-capabilities") return reply(200, { enabled: true, writable: true, contract_version: 1, features: { reading_actions: true } });
      if (path === "/me/home") return reply(200, { current_reads: [], reading_count: 0, paused_count: 0 });
      if (path === "/me/library") return reply(200, { items: [], counts: { all: 0, owned: 0, want: 0, reading: 0, paused: 0, finished: 0, dnf: 0 }, total: 0, next_cursor: null });
      if (path === "/me/library/lookup") return reply(200, { items: [] });
      if (path === "/books") return reply(200, { items: [], total: 0, page: 1, size: 20 });
      if (path === "/genres") return reply(200, []);
      if (path === "/me/profile") return reply(200, { display_name: "Admin", bio: null, initials: "A", handle: null, profile_public: false, show_prompt: false, reading_since: 2026 });
      if (path === "/me/clubs") return reply(200, { items: [] });
      if (path === "/admin/overview") return reply(200, { readers: {}, clubs: {}, subscriptions: {} });
      state.errors.push(`Unhandled request ${path}`); return reply(500, {});
    });
    await provide(state);
    expect(state.errors).toEqual([]);
  }, { auto: true }],
});

// One test per variant (light or dark, 390 or 1440 wide): open the page, then compare each section.
export function sectionShots(name, path, sections) {
  for (const [theme, width, height] of VARIANTS) {
    test(`${name} at ${width} (${theme})`, async ({ page }) => {
      test.skip(process.platform !== "linux" && !process.env.VISUAL_ALLOW_LOCAL, "Visual baselines are made in CI on Linux only.");
      await page.emulateMedia({ colorScheme: theme });
      await page.addInitScript(value => localStorage.setItem("bookvane-theme", value), theme);
      await page.setViewportSize({ width, height });
      await page.goto(path);
      await expect(page.locator("section.bvb-gallery-section").first()).toBeVisible();
      // The header and phone nav are fixed and would sit on top of a section's picture.
      await page.addStyleTag({ content: ".bv-skip, .bv-mobile-nav { display: none !important; } .bv-root header { position: static !important; }" });
      await page.evaluate(() => document.fonts.ready);
      await page.locator(".bv-cover img").evaluateAll(images => Promise.all(images.map(image => image.decode().catch(() => {}))));
      for (const id of sections) await expect(page.locator(`#${id}`)).toHaveScreenshot(`${id}-${width}-${theme}.png`);
    });
  }
}
