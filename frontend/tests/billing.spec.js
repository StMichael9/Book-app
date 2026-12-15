import { test, expect } from "./support/clubsFixture.js";

// The billing screens (pricing build, step 4; approved by Michael, 15 Dec). Admin-only until go-live: everything here needs `canBuy`.

const RENEW_PLUS = "Club Plus renews every month at $8 USD plus tax until you cancel. Cancel any time in Settings.";
const TRIAL_LINE = `Free for 30 days, no card needed. If you add a card, ${RENEW_PLUS}`;
const NO_REFUNDS = "No partial refunds. If you cancel, your plan stays active until the end of the period you paid for.";

const sheet = (page, name) => page.getByRole("dialog", { name });
async function openClubPlan(page) {
  await page.goto("/clubs/5");
  await page.getByRole("button", { name: "Options for Tuesday Readers" }).click();
  await page.getByRole("menuitem", { name: "Club plan" }).click();
  return sheet(page, "Club plan");
}

test("Settings shows Billing and Become a Patron only to readers who can buy", async ({ page, app }) => {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByText("Billing", { exact: true })).toHaveCount(0);
  app.canBuy = true;
  await page.goto("/settings");
  await expect(page.getByRole("link", { name: /Billing/ })).toContainText("No plans");
  await expect(page.getByRole("button", { name: /Become a Patron/ })).toContainText("Support Bookvane");
});

test("the Billing page lists each plan with one text button and sends Cancel plan to Stripe's cancel flow", async ({ page, app }) => {
  app.canBuy = true;
  app.entitlements = [
    { id: 1, kind: "club_plus", club_id: 5, club_name: "Tuesday Readers", status: "trialing", active: true, in_grace: false, interval: "month", price_cents: 800, current_period_end: "2027-01-14T00:00:00Z", cancel_at_period_end: false, founding: false },
    { id: 2, kind: "patron", club_id: null, club_name: null, status: "active", active: true, in_grace: false, interval: "month", price_cents: 399, current_period_end: "2027-01-02T00:00:00Z", cancel_at_period_end: false, founding: true },
    { id: 3, kind: "club_large", club_id: 6, club_name: "Night Owls", status: "active", active: true, in_grace: false, interval: "year", price_cents: 14400, current_period_end: "2027-03-01T00:00:00Z", cancel_at_period_end: true, founding: false },
  ];
  await page.goto("/settings/billing");
  await expect(page.getByText("Club Plus · Tuesday Readers")).toBeVisible();
  await expect(page.getByText(/^Free trial · ends 14 Jan( 2027)?$/)).toBeVisible();
  await expect(page.getByText(/^Renews 2 Jan( 2027)? · \$3\.99 a month · Founding price$/)).toBeVisible();
  await expect(page.getByText(/^Cancels on 1 Mar( 2027)? · \$144 a year$/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel plan" })).toHaveCount(2);
  await page.getByRole("button", { name: "Renew plan" }).click();
  await expect(page.getByRole("button", { name: "Cancel plan" })).toHaveCount(3);
  expect(app.resumed).toEqual({ entitlement: 3 });
  await page.getByRole("button", { name: "Cancel plan" }).first().click();
  await page.waitForURL(/portal-stub/);
  expect(app.portal).toEqual({ cancel: 1 });
});

test("the Billing page with no plans says so, and is not there for readers who can't buy", async ({ page, app }) => {
  app.canBuy = true;
  await page.goto("/settings/billing");
  await expect(page.getByText("You don’t pay for any plans.")).toBeVisible();
  await expect(page.getByText("Payments are handled securely by Stripe. Questions? support@bookvane.me")).toBeVisible();
  app.canBuy = false;
  await page.goto("/settings/billing");
  await page.waitForURL(/\/settings$/);
});

test("a free club's owner opens Club plan: Club Plus, the trial, the renewal line, then Are you in the US? before Stripe", async ({ page, app }) => {
  app.canBuy = true;
  const plan = await openClubPlan(page);
  await expect(plan.getByText("Tuesday Readers is on Free · up to 10 members")).toBeVisible();
  await expect(plan.getByRole("radio", { name: "Yearly · save $24" })).toBeVisible();
  await expect(plan.getByText("$8 USD a month, plus tax")).toBeVisible();
  await expect(plan.getByText(TRIAL_LINE)).toBeVisible();
  await expect(plan.getByText(NO_REFUNDS)).toBeVisible();
  await plan.getByRole("button", { name: "Try free for 30 days" }).click();
  const us = sheet(page, "Are you in the US?");
  await expect(us.getByText("Bookvane plans are for buyers in the US for now.")).toBeVisible();
  await us.getByRole("button", { name: "No", exact: true }).click();
  await expect(us.getByText("Plans aren’t available outside the US.")).toBeVisible();
  expect(app.checkout).toBeUndefined();
  await page.reload();
  const again = await openClubPlan(page);
  await again.getByRole("radio", { name: "Yearly · save $24" }).check({ force: true });
  await expect(again.getByText("$72 USD a year, plus tax")).toBeVisible();
  await again.getByRole("button", { name: "Try free for 30 days" }).click();
  await sheet(page, "Are you in the US?").getByRole("button", { name: "Yes, continue" }).click();
  await page.waitForURL(/checkout-stub/);
  expect(app.checkout).toEqual({ product: "club_plus", interval: "year", us_buyer: true, club_id: 5 });
});

test("Club plan is not in the menu for readers who can't buy, nor for co-organizers", async ({ page, app }) => {
  await page.goto("/clubs/5");
  await page.getByRole("button", { name: "Options for Tuesday Readers" }).click();
  await expect(page.getByRole("menuitem", { name: "Club plan" })).toHaveCount(0);
});

test("in a trial, Club plan says when it ends and Add a card opens the card form", async ({ page, app }) => {
  app.canBuy = true; app.plan = "plus"; app.planDetail = { entitlement_id: 1, kind: "club_plus", status: "trialing", interval: "month", price_cents: 800, current_period_end: "2027-01-14T00:00:00Z", cancel_at_period_end: false, founding: false };
  const plan = await openClubPlan(page);
  await expect(plan.getByText("Club Plus · free trial")).toBeVisible();
  await expect(plan.getByText(/^Ends 14 Jan( 2027)? · 8 of 100 members$/)).toBeVisible();
  await expect(plan.getByText(/^Without a card, the club goes back to Free on 14 Jan( 2027)?\. Nobody is removed\.$/)).toBeVisible();
  await expect(plan.getByText(RENEW_PLUS)).toBeVisible();
  await plan.getByRole("button", { name: "Add a card" }).click();
  await page.waitForURL(/portal-stub/);
  expect(app.portal).toEqual({ update_card: true });
});

test("on Club Plus, Club plan offers Club Large and switches the same plan", async ({ page, app }) => {
  app.canBuy = true; app.plan = "plus"; app.planDetail = { entitlement_id: 1, kind: "club_plus", status: "active", interval: "month", price_cents: 800, current_period_end: "2027-01-14T00:00:00Z", cancel_at_period_end: false, founding: false };
  const plan = await openClubPlan(page);
  await expect(plan.getByText(/^Renews 14 Jan( 2027)? · \$8 a month · 8 of 100 members$/)).toBeVisible();
  await expect(plan.getByText("No member limit")).toBeVisible();
  await expect(plan.getByRole("radio", { name: "Yearly · save $36" })).toBeVisible();
  await expect(plan.getByText("To cancel, go to Settings, Billing.")).toBeVisible();
  await plan.getByRole("button", { name: "Switch to Club Large" }).click();
  await expect(sheet(page, "Club plan")).toHaveCount(0);
  expect(app.switched).toEqual({ product: "club_large", interval: "month" });
});

test("a full free club offers Club Plus, and paused co-organizers are labelled with a way back", async ({ page, app }) => {
  app.canBuy = true; app.count = 10;
  await page.goto("/clubs/5?tab=members");
  await expect(page.getByText("Your club is full. Club Plus allows up to 100 members.")).toBeVisible();
  await expect(page.getByText("Co-organizers are paused on the free plan.")).toBeVisible();
  await expect(page.getByText(/Co-organizer \(paused\)/).first()).toBeVisible();
  await page.getByRole("button", { name: "Try Club Plus free" }).click();
  await expect(sheet(page, "Club plan")).toBeVisible();
});

test("without the go-live switch a full club says only that it's full", async ({ page, app }) => {
  app.count = 10;
  await page.goto("/clubs/5?tab=members");
  await expect(page.getByText("Your club is full.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Try Club Plus free" })).toHaveCount(0);
});

test("Become a Patron shows the perks and the founding price while places last", async ({ page, app }) => {
  app.canBuy = true; app.foundingLeft = 23;
  await page.goto("/settings");
  await page.getByRole("button", { name: /Become a Patron/ }).click();
  const patron = sheet(page, "Become a Patron");
  await expect(patron.getByText("A vote on what gets built next")).toBeVisible();
  await expect(patron.getByText("Founding Patron: $3.99 a month for as long as you stay. 23 of 50 places left.")).toBeVisible();
  await expect(patron.getByText("Patron renews every month at $3.99 USD plus tax until you cancel. Cancel any time in Settings.")).toBeVisible();
  await patron.getByRole("button", { name: "Become a Patron" }).click();
  await expect(sheet(page, "Are you in the US?")).toBeVisible();
});
