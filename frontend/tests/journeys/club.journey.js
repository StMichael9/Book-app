// A club: create it → choose a book and a reading plan → invite link → a second account joins → post → reply.
import { answerProfilePrompt, checkLayout, expect, nav, shot, signUp, skipWelcome, test, watch } from "./helpers.js";

test.describe("Club", () => {
  test("two readers start a club and talk about the book", async ({ page, browser }, testInfo) => {
    watch(page, testInfo);
    await answerProfilePrompt(page, testInfo);
    // Use the copy fallback for the invite link so it can be read back from the clipboard on every viewport.
    await page.addInitScript(() => { try { delete Navigator.prototype.share; } catch { /* not present */ } });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const clubName = `Night Owls ${Date.now().toString(36)}`;

    await test.step("owner signs up and opens Clubs", async () => {
      await signUp(page, testInfo, "owner");
      await skipWelcome(page);
      await nav(page, "Clubs");
      await expect(page.getByRole("heading", { level: 1, name: "Your clubs" })).toBeVisible();
      await checkLayout(page, testInfo, "clubs (empty)");
      await shot(page, testInfo, "clubs-empty");
    });

    await test.step("create the club", async () => {
      await page.getByRole("button", { name: "Start a club" }).click();
      await page.getByLabel("Club name").fill(clubName);
      await page.getByRole("button", { name: "Create club" }).click();
      await expect(page).toHaveURL(/\/clubs\/\d+$/);
      await expect(page.getByRole("heading", { level: 1, name: clubName })).toBeVisible();
      await checkLayout(page, testInfo, "new club");
      await shot(page, testInfo, "club-new");
    });

    await test.step("choose the first book", async () => {
      await page.getByRole("button", { name: /Choose a book/ }).click();
      const sheet = page.getByRole("dialog", { name: "Add a book" });
      await sheet.getByRole("searchbox", { name: "Search books" }).fill("Piranesi");
      await sheet.getByRole("button", { name: /^Piranesi/ }).click();
      await page.getByRole("dialog", { name: "Piranesi" }).getByRole("button", { name: "Add to club" }).click();
      await expect(page.getByRole("region", { name: "Now reading" }).getByRole("heading", { name: "Piranesi" })).toBeVisible();
    });

    await test.step("reading plan", async () => {
      const plan = page.getByRole("dialog", { name: "Reading plan" });
      if (!(await plan.isVisible())) await page.getByRole("button", { name: /Make a reading plan/ }).click();
      await expect(plan.getByRole("list", { name: "Reading plan" }).getByRole("listitem")).toHaveCount(4);
      await plan.getByRole("button", { name: "Save plan" }).click();
      await expect(plan).toBeHidden();
      await expect(page.getByRole("region", { name: "Now reading" }).getByText(/by \w{3} \d+ \w{3}/).first()).toBeVisible();
    });

    let invite;
    await test.step("invite link", async () => {
      await page.getByRole("button", { name: /Invite people/ }).first().click();
      const sheet = page.getByRole("dialog", { name: "Invite people" });
      await sheet.getByRole("button", { name: "Share invite link" }).click();
      await expect(sheet.getByText("Link copied")).toBeVisible();
      invite = await page.evaluate(() => navigator.clipboard.readText());
      expect(invite).toMatch(/\/c\/[\w-]+/);
      await shot(page, testInfo, "invite");
      await sheet.getByRole("button", { name: "Cancel" }).click();
    });

    const member = await browser.newContext({ ...testInfo.project.use, baseURL: testInfo.project.use.baseURL || "http://127.0.0.1:5199" });
    const guest = await member.newPage();
    watch(guest, testInfo);
    await answerProfilePrompt(guest, testInfo);

    await test.step("second reader opens the invite while signed out", async () => {
      await guest.goto(new URL(invite).pathname + new URL(invite).search);
      await expect(guest.getByRole("heading", { level: 1, name: clubName })).toBeVisible();
      await expect(guest.getByRole("region", { name: "Now reading" })).toContainText("Piranesi");
      await checkLayout(guest, testInfo, "invite landing");
      await shot(guest, testInfo, "invite-landing");
      await guest.getByRole("link", { name: "Sign up to join" }).click();
    });

    await test.step("second reader signs up and joins", async () => {
      await signUp(guest, testInfo, "member", { from: null });
      await expect(guest).toHaveURL(/\/c\//);
      await guest.getByRole("button", { name: "Join the club" }).click();
      await expect(guest).toHaveURL(/\/clubs\/\d+$/);
      await expect(guest.getByRole("heading", { level: 1, name: clubName })).toBeVisible();
      await expect(guest.getByText("2 members").first()).toBeVisible();
      // The plan reaches the new member.
      await expect(guest.getByRole("region", { name: "Now reading" }).getByText(/Read to p\. \d+ by/)).toBeVisible();
      await checkLayout(guest, testInfo, "club as member");
      await shot(guest, testInfo, "club-member");
    });

    await test.step("member posts", async () => {
      await guest.getByRole("button", { name: "Write a post" }).click();
      const sheet = guest.getByRole("dialog", { name: "Write a post" });
      await sheet.getByLabel("Your post").fill("The statues in the halls are wonderful.");
      await sheet.getByText("No spoilers", { exact: true }).click();
      await sheet.getByRole("button", { name: "Post" }).click();
      await expect(guest.getByRole("tabpanel", { name: /Discussion/ }).getByText("The statues in the halls are wonderful.")).toBeVisible();
    });

    await test.step("owner sees the post and replies", async () => {
      await page.reload();
      const discussion = page.getByRole("tabpanel", { name: /Discussion/ });
      await expect(discussion.getByText("The statues in the halls are wonderful.")).toBeVisible();
      // Record how the owner sees the member (a new reader has no name unless they set one in their profile).
      const author = await discussion.getByRole("listitem").first().innerText();
      testInfo.annotations.push({ type: "identity", description: `Owner sees the member's post as: ${author.split("\n")[0]}` });
      await discussion.getByRole("button", { name: "Reply", exact: true }).first().click();
      await discussion.getByRole("button", { name: /^Reply to / }).first().click();
      const reply = page.getByRole("dialog", { name: "Reply" });
      await reply.getByRole("textbox").fill("Agreed, and the tides!");
      await reply.getByRole("button", { name: "Post" }).click();
      await expect(discussion.getByText("Agreed, and the tides!")).toBeVisible();
      await checkLayout(page, testInfo, "club discussion");
      await shot(page, testInfo, "club-discussion");
    });

    await test.step("member sees the reply", async () => {
      await guest.reload();
      const discussion = guest.getByRole("tabpanel", { name: /Discussion/ });
      // Replies arrive folded for the other reader: "1 reply" opens them.
      await discussion.getByRole("button", { name: "1 reply" }).click();
      await expect(discussion.getByText("Agreed, and the tides!")).toBeVisible();
    });

    await member.close();
  });
});
