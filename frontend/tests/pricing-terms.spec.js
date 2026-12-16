import { test, expect } from "./support/clubsFixture.js";

// The Plans page, the Terms and the Privacy page's plan sections (approved by Michael, 16 Dec). Off for readers until go-live.

test("before go-live the Plans page and the Terms are not there for readers", async ({ page, app: _app }) => {
  await page.goto("/pricing");
  await expect(page.getByRole("heading", { name: "Plans", level: 1 })).toHaveCount(0);
  await page.goto("/terms");
  await expect(page.getByRole("heading", { name: "Terms of Service" })).toHaveCount(0);
  await page.goto("/privacy");
  await expect(page.getByRole("heading", { name: "Paying for a plan" })).toHaveCount(0);
  await expect(page.getByText(/Delete your account in Settings, or email/)).toBeVisible();      // the corrected line is true today
});

test("the Plans page: three club plans with the API's prices, the yearly view, readers' plans, founding offers and the promises", async ({ page, app }) => {
  app.canBuy = true;
  await page.goto("/pricing");
  await expect(page.getByRole("heading", { name: "Plans", level: 1 })).toBeVisible();
  await expect(page.getByText("Reading on Bookvane is free. Book clubs that want more can add a club plan.", { exact: false })).toBeVisible();
  const plus = page.getByRole("region", { name: "Club Plus" });
  await expect(plus.getByText("USD a month, plus tax")).toBeVisible();
  await expect(plus.getByText("or $72 a year · save $24")).toBeVisible();
  await expect(plus.getByRole("button", { name: "Try free for 30 days" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Club Large" }).getByText("or $144 a year · save $36")).toBeVisible();
  await expect(page.getByRole("region", { name: "Patron" }).getByText("or $49 a year · save $10.88")).toBeVisible();
  await page.getByRole("radio", { name: "Yearly" }).check({ force: true });
  await expect(plus.getByText("$72")).toBeVisible();
  await expect(plus.getByText("Save $24 on paying monthly")).toBeVisible();
  await expect(page.getByText("Founding clubs: the first 20 clubs that pay for Club Plus yearly pay $48 a year, for as long as they stay subscribed.")).toBeVisible();
  await expect(page.getByText("Cancel any time in Settings.")).toBeVisible();
  await expect(page.getByText("Most popular")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Terms of Service" })).toHaveAttribute("href", "/terms");
});

test("the Terms: 17 numbered sections with a Contents list that jumps to each", async ({ page, app }) => {
  app.canBuy = true;
  await page.goto("/terms");
  await expect(page.getByRole("heading", { name: "Terms of Service" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2 })).toHaveCount(17);
  await expect(page.getByText("You must be 13 or older to use Bookvane, and 18 or older to buy a plan.")).toBeVisible();
  await expect(page.getByText(/We don’t give partial refunds, but we may refund a charge when something went wrong on our side\./)).toBeVisible();
  await page.getByRole("navigation", { name: "Contents" }).getByRole("link", { name: "Failed payments" }).click();
  await expect(page).toHaveURL(/#terms-10$/);
});

test("the Privacy page carries the plan sections once plans are live", async ({ page, app }) => {
  app.canBuy = true;
  await page.goto("/privacy");
  await expect(page.getByRole("heading", { name: "Paying for a plan" })).toBeVisible();
  await expect(page.getByText(/Stripe handles payments\. Bookvane never sees or stores your card\./)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Do Not Track" })).toBeVisible();
});

test("a club that has used its trial is offered Switch to Club Plus", async ({ page, app }) => {
  app.canBuy = true; app.noTrial = true;
  await page.goto("/clubs/5");
  await page.getByRole("button", { name: "Options for Tuesday Readers" }).click();
  await page.getByRole("menuitem", { name: "Club plan" }).click();
  await expect(page.getByRole("dialog", { name: "Club plan" }).getByRole("button", { name: "Switch to Club Plus" })).toBeVisible();
});
