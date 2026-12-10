// A sweep of every page a new reader can reach, signed out and signed in with an empty library: layout at 320 (phones only),
// 390 and 1440, empty and missing states, console errors and failed requests, and time to the main heading. Findings are
// annotations; the test fails only when a page does not render at all.
import { answerProfilePrompt, checkLayout, expect, shot, signUp, skipWelcome, test, watch } from "./helpers.js";

const PUBLIC = ["/", "/browse", "/browse?tag=fantasy", "/switch", "/privacy", "/login", "/register", "/forgot-password", "/no-such-page", "/book/999999", "/author/999999", "/u/nobody-here"];
const SIGNED_IN = ["/home", "/my-books", "/clubs", "/profile", "/settings", "/my-data", "/my-books/import", "/preferences", "/reading-life", "/my-books/private", "/clubs/999999"];

async function sweep(page, testInfo, paths) {
  const phone = testInfo.project.name.startsWith("phone");
  for (const path of paths) {
    await test.step(path, async () => {
      const started = Date.now();
      await page.goto(path);
      await expect(page.locator("main h1, main h2").first()).toBeVisible({ timeout: 15_000 });
      const ms = Date.now() - started;
      if (ms > 2500) testInfo.annotations.push({ type: "slow", description: `${path} took ${ms} ms at ${testInfo.project.name}` });
      await page.waitForLoadState("networkidle");
      await checkLayout(page, testInfo, path);
      if (phone) {
        const size = page.viewportSize();
        await page.setViewportSize({ width: 320, height: 640 });
        await checkLayout(page, testInfo, `${path} (320px)`);
        await page.setViewportSize(size);
      }
      await shot(page, testInfo, path.replace(/\W+/g, "_") || "root");
    });
  }
}

test.describe("Scan", () => {
  test("public pages", async ({ page }, testInfo) => {
    watch(page, testInfo, { allow: [/\/books\/999999/, /\/authors?\/999999/, /\/users?\/nobody-here|\/u\/nobody-here|profiles?\/nobody-here/] });
    await sweep(page, testInfo, PUBLIC);
    // An existing book and author, reached the way a visitor would.
    await page.goto("/browse");
    await page.getByRole("heading", { level: 3 }).getByRole("link").first().click();
    await expect(page).toHaveURL(/\/book\/\d+$/);
    await checkLayout(page, testInfo, "book page");
    await page.getByRole("article").getByRole("link").filter({ hasNotText: /Back/ }).first().click();
    await expect(page).toHaveURL(/\/author\/\d+$/);
    await checkLayout(page, testInfo, "author page");
  });

  test("signed-in pages with an empty library", async ({ page }, testInfo) => {
    watch(page, testInfo, { allow: [/\/clubs\/999999/] });
    await answerProfilePrompt(page, testInfo);
    await signUp(page, testInfo, "scan");
    await skipWelcome(page);
    await sweep(page, testInfo, SIGNED_IN);
  });
});
