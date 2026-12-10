import { expect, test, withMoreClubs } from "./support/clubsFixture.js";

// Unread dots (clubs next step 2): a dot on the Clubs nav item when any club has_new, and on that club's row. Browser fixtures only.
const desktopClubs = page => page.locator(".bv-desktop-nav").getByRole("link", { name: /^Clubs/ });
const mobileClubs = page => page.locator(".bv-mobile-nav").getByRole("link", { name: /^Clubs/ });
const row = page => page.getByRole("main").getByRole("link", { name: /Tuesday Readers/ });

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 1000 } });

  test("something new: a dot on Clubs and on the club's row, with the hidden words for screen readers", async ({ page, app }) => {
    withMoreClubs(app); app.clubs[0].has_new = true;
    await page.goto("/clubs");
    await expect(row(page).locator(".bv-new-dot")).toBeVisible({ timeout: 15000 });
    await expect(row(page)).toContainText("Tuesday Readers · new");
    await expect(desktopClubs(page).locator(".bv-new-dot")).toBeVisible({ timeout: 15000 });
    await expect(desktopClubs(page)).toHaveAccessibleName("Clubs · new", { timeout: 15000 });
    expect(app.errors).toEqual([]);
  });

  test("nothing new: no dot anywhere and the plain name", async ({ page, app }) => {
    withMoreClubs(app); app.clubs[0].has_new = false;
    await page.goto("/clubs");
    await expect(row(page)).toBeVisible();
    await expect(page.locator(".bv-new-dot")).toHaveCount(0);
    await expect(desktopClubs(page)).toHaveAccessibleName("Clubs");
  });

  test("new posts already say so: the row keeps \"2 new\" and does not add the hidden words again", async ({ page, app }) => {
    withMoreClubs(app); app.clubs[0].has_new = true; app.newPosts = 2;
    await page.goto("/clubs");
    await expect(row(page).locator(".bv-new-dot")).toBeVisible({ timeout: 15000 });
    await expect(row(page)).toContainText("2 new");
    await expect(row(page).locator(".bv-sr-only")).toHaveCount(0);
  });

  test("opening the club and leaving it asks again, so the dot goes once the club is seen", async ({ page, app }) => {
    withMoreClubs(app); app.clubs[0].has_new = true;
    await page.goto("/clubs");
    await expect(desktopClubs(page).locator(".bv-new-dot")).toBeVisible({ timeout: 15000 });
    await row(page).click();
    await expect(page).toHaveURL(/\/clubs\/5$/);
    app.clubs[0].has_new = false; // the server marks the club seen when it is opened
    // Wait for the very request that leaving the club makes, not for a count within a time window.
    const asked = page.waitForResponse(response => { const url = new URL(response.url()); return url.pathname.endsWith("/me/clubs") && response.request().method() === "GET"; }, { timeout: 30000 });
    await desktopClubs(page).click();
    await expect(page).toHaveURL(/\/clubs$/);
    expect((await (await asked).json()).items[0].has_new).toBe(false);
    await expect(row(page)).toBeVisible();
    await expect(desktopClubs(page).locator(".bv-new-dot")).toHaveCount(0, { timeout: 15000 });
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the tab bar's Clubs item carries the dot and fits", async ({ page, app }) => {
    withMoreClubs(app); app.clubs[0].has_new = true;
    await page.goto("/clubs");
    await expect(mobileClubs(page).locator(".bv-new-dot")).toBeVisible({ timeout: 15000 });
    await expect(mobileClubs(page)).toHaveAccessibleName("Clubs · new", { timeout: 15000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});
