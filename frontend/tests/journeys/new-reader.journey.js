// A first-time reader: landing → sign up → onboarding → first picks → save a book → start reading → log progress → finish.
import { answerProfilePrompt, checkLayout, expect, logPage, nav, open, shot, signUp, test, watch } from "./helpers.js";

test.describe("New reader", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    watch(page, testInfo);
    await answerProfilePrompt(page, testInfo);
  });

  test("from the landing page to a finished book", async ({ page }, testInfo) => {
    await test.step("landing page", async () => {
      await open(page, testInfo, "/", "Your reading life, kept private.");
      await checkLayout(page, testInfo, "landing");
      await shot(page, testInfo, "landing");
      // Clubs are a cornerstone feature; record whether a newcomer can learn they exist before signing up.
      const mentionsClubs = await page.getByRole("main").getByText(/club/i).count();
      if (!mentionsClubs) testInfo.annotations.push({ type: "findability", description: "Landing page never mentions clubs" });
    });

    await test.step("sign up", async () => {
      await page.getByRole("main").getByRole("link", { name: "Create a free account" }).first().click();
      await checkLayout(page, testInfo, "register");
      await signUp(page, testInfo, "new", { from: null });
      await expect(page).toHaveURL(/\/welcome/);
    });

    await test.step("onboarding: genres", async () => {
      await expect(page.getByRole("heading", { level: 1, name: "What do you like to read?" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Skip for now" })).toBeVisible();
      await checkLayout(page, testInfo, "welcome step 1");
      await shot(page, testInfo, "welcome-genres");
      for (const genre of ["Fantasy", "Young adult"]) await page.getByRole("group", { name: "Genres" }).getByText(genre, { exact: true }).click();
      await expect(page.getByText("2 picked")).toBeVisible();
      await page.getByRole("button", { name: "Next" }).click();
    });

    await test.step("onboarding: books you've enjoyed", async () => {
      await expect(page.getByRole("heading", { level: 1, name: /Tap a few books/ })).toBeVisible();
      await checkLayout(page, testInfo, "welcome step 2");
      await page.getByRole("button", { name: "Piranesi" }).click();
      await page.getByRole("button", { name: "Glass Sword" }).click();
      await page.getByRole("button", { name: "Show my books" }).click();
      await expect(page).toHaveURL(/\/home$/);
    });

    let saved;
    await test.step("first picks on Home", async () => {
      await expect(page.getByRole("heading", { level: 1, name: /first shelf/ })).toBeVisible();
      const picks = page.getByRole("region", { name: "Pick a few books" }).getByRole("article");
      await expect(picks.first()).toBeVisible();
      await checkLayout(page, testInfo, "first-run home");
      await shot(page, testInfo, "first-run-home");
      // Record whether the first picks reflect the two genres just chosen (the seed tags each book with its genres).
      const titles = await picks.getByRole("heading", { level: 3 }).allInnerTexts();
      testInfo.annotations.push({ type: "first-picks", description: titles.slice(0, 6).join(" | ") });
      saved = titles[0];
      await picks.first().getByRole("button", { name: `Want to read: ${saved}` }).click();
      await expect(picks.first().getByRole("button", { name: new RegExp(saved.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) })).toHaveAttribute("aria-pressed", "true");
    });

    await test.step("the saved book is in My Books", async () => {
      await nav(page, "My Books");
      await expect(page.getByRole("heading", { level: 1, name: "My Books" })).toBeVisible();
      await page.getByRole("tab", { name: /Want to read/ }).click();
      await expect(page.getByRole("tab", { name: /Want to read 1/ })).toHaveAttribute("aria-selected", "true");
      await checkLayout(page, testInfo, "my books (want)");
      await page.getByRole("link", { name: saved, exact: true }).click();
      await expect(page).toHaveURL(/\/my-books\/\d+$/);
      await expect(page.getByRole("heading", { level: 1, name: saved })).toBeVisible();
    });

    await test.step("start reading", async () => {
      await page.getByRole("button", { name: "Start reading" }).click();
      await expect(page.getByLabel("Page or %")).toBeVisible();
      await checkLayout(page, testInfo, "reading page");
      await shot(page, testInfo, "reading-started");
    });

    await test.step("log progress", async () => {
      await logPage(page, 40);
      await expect(page.getByText(/p\. 40 of \d+/)).toBeVisible();
      await page.reload();
      await expect(page.getByText(/p\. 40 of \d+/)).toBeVisible();
    });

    await test.step("finish the book", async () => {
      await page.getByRole("button", { name: "Finish book" }).click();
      await expect(page.getByRole("heading", { name: "How was it?" })).toBeVisible();
      await page.getByRole("button", { name: "Loved it" }).click();
      await expect(page.getByRole("button", { name: "Loved it" })).toHaveAttribute("aria-pressed", "true");
      await checkLayout(page, testInfo, "reading page finished");
      await shot(page, testInfo, "finished");
      await nav(page, "My Books");
      await expect(page.getByRole("tab", { name: /Finished 1/ })).toBeVisible();
    });
  });

  test("onboarding can be skipped", async ({ page }, testInfo) => {
    await signUp(page, testInfo, "skip");
    await expect(page).toHaveURL(/\/welcome/);
    await page.getByRole("button", { name: "Skip for now" }).click();
    await expect(page).toHaveURL(/\/home$/);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await checkLayout(page, testInfo, "home after skipping onboarding");
  });
});
