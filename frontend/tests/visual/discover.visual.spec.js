import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "../support/discoverFixture.js";
import { VARIANTS } from "./support.js";

// Discover at 390 and 1440, light and dark: signed in (the shelves), guest, the Sort and filters sheet open, and after filtering (the grid with its chips).
// The API is fully mocked with fixed data and a fixed clock. Baselines are made only in CI on Linux (see support.js). DISCOVER_SHOTS=<folder> with
// VISUAL_ALLOW_LOCAL=1 saves full-page pictures there for review instead of comparing (never commit them).
const shotDir = process.env.DISCOVER_SHOTS;
async function shoot(page, name, width, theme, target) {
  await page.evaluate(() => document.fonts.ready);
  await page.locator(".bv-cover img").evaluateAll(images => Promise.all(images.map(image => image.decode().catch(() => {}))));
  if (shotDir) { mkdirSync(shotDir, { recursive: true }); await page.screenshot({ path: join(shotDir, `${name}-${width}-${theme}.png`), fullPage: !target }); return; }
  await expect(target || page.locator("main")).toHaveScreenshot(`${name}-${width}-${theme}.png`);
}

for (const [theme, width, height] of VARIANTS) {
  const suffix = `at ${width} (${theme})`;
  const open = async (page, path) => {
    test.skip(process.platform !== "linux" && !process.env.VISUAL_ALLOW_LOCAL, "Visual baselines are made in CI on Linux only.");
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript(value => localStorage.setItem("bookvane-theme", value), theme);
    await page.setViewportSize({ width, height });
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Discover", level: 1 })).toBeVisible();
    await expect(page.locator(".bvb-card--tile").first()).toBeVisible();
    await page.addStyleTag({ content: ".bv-skip, .bv-mobile-nav { display: none !important; } .bv-root header { position: static !important; }" });
  };

  test(`discover, signed in ${suffix}`, async ({ page }) => { await open(page, "/browse"); await shoot(page, "signed-in", width, theme); });
  test.describe(() => {
    test.use({ signedIn: false });
    test(`discover, guest ${suffix}`, async ({ page }) => { await open(page, "/browse"); await shoot(page, "guest", width, theme); });
  });
  test(`discover, the Sort and filters sheet ${suffix}`, async ({ page }) => {
    await open(page, "/browse");
    await page.getByRole("button", { name: /Sort and filters/ }).click();
    const sheet = page.getByRole("dialog", { name: "Sort and filters" });
    await expect(sheet).toBeVisible();
    await sheet.evaluate(node => Promise.all(node.getAnimations({ subtree: true }).map(animation => animation.finished)));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await shoot(page, "sheet", width, theme, sheet);
  });
  test(`discover, the More genres sheet ${suffix}`, async ({ page }) => {
    await open(page, "/browse");
    // The sheet lists genres in the order the genre data gives; let every request settle first so the order is the final one.
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "More genres" }).click();
    const sheet = page.getByRole("dialog", { name: "Genres" });
    await expect(sheet).toBeVisible();
    await sheet.getByRole("checkbox", { name: "Poetry", exact: true }).check();
    // The tick shows in three places (the box, the Show books button's count, the row's state): wait for all of them, and for the
    // fonts, before the picture, so it is never taken between the tap and its re-render.
    await expect(sheet.getByRole("checkbox", { name: "Poetry", exact: true })).toBeChecked();
    await expect(sheet.getByRole("button", { name: /^Show books/ })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    // Ticking scrolls the list to the box, and where it ends up varies with timing (a row apart between runs): put every scrolled box
    // in the sheet back at the top so the picture is the same every time.
    await sheet.evaluate(node => { for (const el of [node, ...node.querySelectorAll("*")]) if (el.scrollTop) el.scrollTop = 0; });
    // Wait for the sheet's open animation to finish (or its reduced-motion fade) so the picture is of the settled sheet.
    await sheet.evaluate(node => Promise.all(node.getAnimations({ subtree: true }).map(animation => animation.finished)));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await shoot(page, "genres-sheet", width, theme, sheet);
  });
  test(`discover, several genres chosen ${suffix}`, async ({ page }) => {
    await open(page, "/browse?tag=poetry&tag=fantasy&tags_match=any");
    await expect(page.getByRole("group", { name: "Active filters" })).toBeVisible();
    await shoot(page, "genres-chosen", width, theme);
  });
  test(`discover, after filtering ${suffix}`, async ({ page }) => {
    await open(page, "/browse?view=all&min_pages=60&max_pages=220&year_from=2023&for_me=1");
    await expect(page.getByRole("group", { name: "Active filters" })).toBeVisible();
    await shoot(page, "filtered", width, theme);
  });
}
