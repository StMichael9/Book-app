import { mkdirSync } from "node:fs";
import { expect } from "@playwright/test";
import { VARIANTS } from "./support.js";
import { test, withClub, paused, notStarted, longTitle, history } from "../support/readingFixture.js";

// The reading page (/my-books/:entryId) in each of its states, at 390 and 1440, light and dark. API fully mocked, time fixed. Baselines are made
// only in CI on Linux; on a laptop these tests skip unless VISUAL_ALLOW_LOCAL is set (never commit those PNGs). READING_SHOTS=<dir> also writes
// full-page state shots there for the UI lead's audit.
test.beforeEach(async ({ page }) => { await page.clock.setFixedTime(new Date("2026-12-08T09:00:00Z")); });

const STATES = [
  ["reading", state => { withClub(state); history(state); }],
  ["just-finished", state => { history(state); state.pins = [{ entry_id: 102, book_id: 2, title: "Klara and the Sun", authors: ["Kazuo Ishiguro"], author_ids: [2], cover_url: null, owned: false }]; }],
  ["not-started", notStarted],
  ["paused", paused],
  ["long-title", longTitle],
];

for (const [name, setup] of STATES) {
  for (const [theme, width, height] of VARIANTS) {
    test(`reading page: ${name} at ${width} (${theme})`, async ({ page, app }) => {
      test.skip(process.platform !== "linux" && !process.env.VISUAL_ALLOW_LOCAL, "Visual baselines are made in CI on Linux only.");
      setup(app);
      await page.emulateMedia({ colorScheme: theme });
      await page.addInitScript(value => localStorage.setItem("bookvane-theme", value), theme);
      await page.setViewportSize({ width, height });
      await page.goto("/my-books/101");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      // "Just finished" is the moment right after Finish book, so it is reached the way a reader reaches it.
      if (name === "just-finished") { await page.getByRole("button", { name: "Finish book" }).click(); await expect(page.getByRole("heading", { name: "How was it?" })).toBeVisible(); await expect(page.getByText("Up next", { exact: true })).toBeVisible(); }
      await page.addStyleTag({ content: ".bv-skip, .bv-mobile-nav { display: none !important; } .bv-root header { position: static !important; }" });
      await page.evaluate(() => document.fonts.ready);
      await page.locator(".bv-cover img").evaluateAll(images => Promise.all(images.map(image => image.decode().catch(() => {}))));
      await expect(page.locator(".bvr-page")).toHaveScreenshot(`${name}-${width}-${theme}.png`);
      if (process.env.READING_SHOTS) { mkdirSync(process.env.READING_SHOTS, { recursive: true }); await page.screenshot({ path: `${process.env.READING_SHOTS}/${name}-${width}-${theme}.png`, fullPage: true }); }
    });
  }
}

test("reading page: the options menu on a phone", async ({ page, app }) => {
  test.skip(process.platform !== "linux" && !process.env.VISUAL_ALLOW_LOCAL, "Visual baselines are made in CI on Linux only.");
  app.entry = { ...app.entry, is_owned: true };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/my-books/101");
  await page.getByRole("button", { name: "Options for Hellbent" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("button", { name: "Remove from My Books" })).toBeVisible();
  await page.waitForTimeout(400);
  await expect(sheet).toHaveScreenshot("menu-390-light.png");
  if (process.env.READING_SHOTS) { mkdirSync(process.env.READING_SHOTS, { recursive: true }); await page.screenshot({ path: `${process.env.READING_SHOTS}/menu-390-light.png` }); }
});
