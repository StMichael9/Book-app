import { test as base, expect } from "@playwright/test";

// What the website tells the admin page's problem list. Every API request is intercepted.
const BOOK = { id: 7, title: "A Book", authors: [{ id: 1, name: "An Author" }], tags: [], cover_image_url: null };
const shelf = { key: "popular", items: [BOOK], query: { sort: "popular" } };
const test = base.extend({
  app: [async ({ page, baseURL }, provide) => {
    const state = { reports: [], delay: 0 };
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(baseURL).origin) return route.abort();
      if (!url.pathname.startsWith("/test-api/")) return route.continue();
      const path = url.pathname.slice("/test-api".length), reply = (status, json) => route.fulfill({ status, json });
      if (path === "/health") return route.fulfill({ status: 200, json: { status: "ok" } }); // a returning reader's page wakes the database
      if (path === "/events") {
        const body = JSON.parse(route.request().postData());
        if (body.name === "problem") state.reports.push({ ...body, cookie: route.request().headers().cookie });
        return route.fulfill({ status: 204, body: "" });
      }
      if (path === "/auth/refresh") return reply(401, {});
      if (path === "/genres") return reply(200, []);
      if (path === "/discover") {
        if (state.delay) await new Promise(done => setTimeout(done, state.delay));
        return reply(200, { personal: false, reader: false, genres: [], shelves: [shelf] });
      }
      return reply(404, { detail: "Not found" });
    });
    await provide(state);
  }, { auto: true }],
});
const settle = page => page.waitForTimeout(2600); // just past the two-second mark

test("a page that still shows placeholders after two seconds is counted as a slow opening, by its fixed name only", async ({ page, app }) => {
  app.delay = 6000;
  await page.goto("/browse");
  await expect.poll(() => app.reports.length, { timeout: 15_000 }).toBe(1);
  expect(app.reports[0]).toEqual({ name: "problem", kind: "slow", place: "discover", cookie: undefined });
});

test("leaving a page before two seconds are over counts nothing for it", async ({ page, app }) => {
  await page.goto("/privacy");
  await settle(page);
  app.reports.length = 0;
  app.delay = 6000;
  await page.evaluate(() => { history.pushState({}, "", "/browse"); dispatchEvent(new PopStateEvent("popstate")); });
  await page.waitForTimeout(500);
  await page.evaluate(() => { history.pushState({}, "", "/privacy"); dispatchEvent(new PopStateEvent("popstate")); });
  await settle(page);
  expect(app.reports).toEqual([]);
});

const busySection = () => { const busy = document.createElement("section"); busy.setAttribute("aria-busy", "true"); busy.style.cssText = "position:fixed;top:0;height:40px;width:40px"; document.getElementById("bv-main").append(busy); };

test("once the reader uses a page that is showing, what loads after that is not a slow opening", async ({ page, app }) => {
  await page.goto("/privacy");
  await page.getByRole("heading", { name: "Your privacy" }).click();
  await page.evaluate(busySection);
  await settle(page);
  expect(app.reports).toEqual([]);
});

test("tapping a page that is still loading does not hide a slow opening", async ({ page, app }) => {
  app.delay = 6000;
  await page.goto("/browse");
  await page.locator("#bv-main .bvb-blank, #bv-main .bvb-loading, #bv-main .bv-skeleton").first().waitFor();
  await page.mouse.click(200, 400);
  await expect.poll(() => app.reports.length, { timeout: 15_000 }).toBe(1);
  expect(app.reports[0].kind).toBe("slow");
});
