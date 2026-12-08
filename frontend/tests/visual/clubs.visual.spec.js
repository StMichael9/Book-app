import { mkdirSync } from "node:fs";
import { expect, test } from "../support/clubsFixture.js";
import { VARIANTS } from "./support.js";

// The club page (/clubs/5) and the clubs list (/clubs) at 390 and 1440, light and dark, on the shared mocked clubs API with a fixed clock.
// Baselines are made only in CI on Linux (see support.js); on other systems these skip.
const PAGES = [["club", "/clubs/5", "Tuesday Readers"], ["clubs-list", "/clubs", "Your clubs"]];

async function open(page, path, heading, theme, width, height) {
  await page.clock.setFixedTime(new Date("2026-12-07T09:00:00Z"));
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript(value => localStorage.setItem("bookvane-theme", value), theme);
  await page.setViewportSize({ width, height });
  await page.goto(path);
  await expect(page.getByRole("heading", { name: heading, level: 1 })).toBeVisible();
  await page.addStyleTag({ content: ".bv-skip, .bv-mobile-nav { display: none !important; } .bv-root header { position: static !important; }" });
  await page.evaluate(() => document.fonts.ready);
  await page.locator(".bv-cover img").evaluateAll(images => Promise.all(images.map(image => image.decode().catch(() => {}))));
}

for (const [name, path, heading] of PAGES) for (const [theme, width, height] of VARIANTS) {
  test(`${name} at ${width} (${theme})`, async ({ page, app: _app }) => {
    test.skip(process.platform !== "linux" && !process.env.VISUAL_ALLOW_LOCAL, "Visual baselines are made in CI on Linux only.");
    await open(page, path, heading, theme, width, height);
    await expect(page.locator("main")).toHaveScreenshot(`${name}-${width}-${theme}.png`);
  });
}

test("club review shots", async ({ page, app: _app }) => {
  test.skip(!process.env.CLUB_SHOTS, "Set CLUB_SHOTS=<folder> to write the two review screenshots.");
  mkdirSync(process.env.CLUB_SHOTS, { recursive: true });
  for (const [theme, width, height] of [["dark", 390, 844], ["light", 1440, 1000]]) {
    await open(page, "/clubs/5", "Tuesday Readers", theme, width, height);
    await page.screenshot({ path: `${process.env.CLUB_SHOTS}/clubs-${width}-${theme}.png`, fullPage: true });
  }
});
