// Account: settings → export my data → delete account; and signing out.
import { readFileSync } from "node:fs";
import { answerProfilePrompt, checkLayout, expect, logPage, PASSWORD, shot, signUp, skipWelcome, startReading, test, watch } from "./helpers.js";

async function openSettings(page) {
  // Settings sit behind the profile: the avatar in the header on wide screens, "You" in the bottom bar on phones.
  const avatar = page.getByRole("link", { name: "Your profile" });
  if (await avatar.isVisible()) await avatar.click();
  else await page.getByRole("navigation", { name: "Mobile navigation" }).getByRole("link", { name: "You" }).click();
  await expect(page).toHaveURL(/\/profile$/);
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
}

test.describe("Account", () => {
  test.beforeEach(async ({ page }, testInfo) => {
    watch(page, testInfo, { allow: [/\/auth\/login$/] });
    await answerProfilePrompt(page, testInfo);
  });

  test("settings, export my data, delete account", async ({ page }, testInfo) => {
    const email = await signUp(page, testInfo, "account");
    await skipWelcome(page);

    await test.step("some reading to export", async () => {
      await page.goto("/browse?q=Piranesi");
      await page.getByRole("heading", { level: 3, name: "Piranesi" }).getByRole("link").click();
      await startReading(page, "Piranesi");
      await logPage(page, 30);
    });

    await test.step("settings", async () => {
      await openSettings(page);
      await checkLayout(page, testInfo, "settings");
      await shot(page, testInfo, "settings");
    });

    await test.step("export my data", async () => {
      await page.getByRole("link", { name: "Your reading data" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Your reading data" })).toBeVisible();
      await checkLayout(page, testInfo, "my data");
      await shot(page, testInfo, "my-data");
      for (const [button, pattern] of [["Download library (CSV)", /\.csv$/], ["Download complete copy (JSON)", /\.jsonl?$/]]) {
        const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: button }).click()]);
        expect(download.suggestedFilename()).toMatch(pattern);
        const body = readFileSync(await download.path(), "utf8");
        expect(body).toContain("Piranesi");
        testInfo.annotations.push({ type: "export", description: `${button} → ${download.suggestedFilename()} (${body.length} bytes)` });
      }
      // Record what this page says about deleting the account (Settings has its own Delete account button).
      if (await page.getByText(/to delete your account/).isVisible()) {
        testInfo.annotations.push({ type: "wording", description: "Your reading data says to email support to delete the account, but Settings has a Delete account button" });
      }
    });

    await test.step("delete account", async () => {
      await page.getByRole("link", { name: "Back to settings" }).click();
      await page.getByRole("button", { name: "Delete account" }).click();
      const sheet = page.getByRole("dialog", { name: "Delete your account?" });
      await expect(sheet.getByRole("link", { name: "Download your data" })).toBeVisible();
      await shot(page, testInfo, "delete-confirm");
      await sheet.getByRole("button", { name: "Delete my account" }).click();
      await expect(page).toHaveURL(/\/$/);
      await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
    });

    await test.step("the account is gone and the reader is signed out", async () => {
      await page.goto("/my-books");
      await expect(page).toHaveURL(/\/login/);
      await page.getByLabel("Email address").fill(email);
      await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page.getByRole("alert")).toContainText("don’t match");
    });
  });

  test("sign out", async ({ page }, testInfo) => {
    await signUp(page, testInfo, "signout");
    await skipWelcome(page);
    await openSettings(page);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("link", { name: "Sign in" }).first()).toBeVisible();
    await page.goto("/home");
    await expect(page).toHaveURL(/\/login/);
    await checkLayout(page, testInfo, "signed out");
  });
});
