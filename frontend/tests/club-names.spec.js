import { expect, sent, test, TOKEN, withMoreClubs } from "./support/clubsFixture.js";

// T89 screens: a name is needed to start, join or post in a club. The server answers 409 name_required; the sheet "Your name in clubs" asks once and the
// action is tried again. Browser fixtures only. Wording approved by Michael (10 Dec).
test.use({ viewport: { width: 1440, height: 1000 } });

test("starting a club without a name opens the sheet, pre-filled with the @handle, and retries with display_name", async ({ page, app }) => {
  app.nameless = true;
  withMoreClubs(app);
  await page.goto("/clubs");
  await page.getByRole("button", { name: "Start a club" }).click();
  await page.getByRole("dialog", { name: "Start a club" }).getByLabel("Club name").fill("Office Sci-Fi");
  await page.getByRole("dialog", { name: "Start a club" }).getByRole("button", { name: "Create club" }).click();
  const sheet = page.getByRole("dialog", { name: "Your name in clubs" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText("Club members see this name. You can change it any time in Settings.", { exact: true })).toBeVisible();
  await expect(sheet.getByRole("textbox", { name: "Your name" })).toHaveValue("rae-reads");
  await expect(sheet.getByRole("button", { name: "Start club", exact: true })).toBeVisible();
  await sheet.getByRole("textbox", { name: "Your name" }).fill("Rae Reads");
  await sheet.getByRole("button", { name: "Start club", exact: true }).click();
  await expect(page).toHaveURL(/\/clubs\/6$/);
  expect(sent(app, "POST", "/me/clubs").map(call => call.body)).toEqual([{ name: "Office Sci-Fi" }, { name: "Office Sci-Fi", display_name: "Rae Reads" }]);
});

test("the name sheet words its errors: empty, too long, other characters, reserved; and Cancel leaves nothing saved", async ({ page, app }) => {
  app.nameless = true;
  await page.goto(`/c/${TOKEN}`);
  await page.getByRole("button", { name: "Join the club" }).click();
  const sheet = page.getByRole("dialog", { name: "Your name in clubs" });
  const join = sheet.getByRole("button", { name: "Join club", exact: true });
  await sheet.getByRole("textbox", { name: "Your name" }).fill("");
  await join.click();
  await expect(sheet.getByText("Add a name.", { exact: true })).toBeVisible();
  await sheet.getByRole("textbox", { name: "Your name" }).fill("x".repeat(41));
  await join.click();
  await expect(sheet.getByText("Keep it to 40 characters.", { exact: true })).toBeVisible();
  await sheet.getByRole("textbox", { name: "Your name" }).fill("rae@home");
  app.nameRefused = "display_name_invalid"; // the server rule decides the characters
  await page.route("**/me/clubs/join", route => route.fulfill({ status: 422, json: { detail: { code: "display_name_invalid" } } }));
  await join.click();
  await expect(sheet.getByText("Use letters, numbers, spaces and ' - . only.", { exact: true })).toBeVisible();
  await page.unroute("**/me/clubs/join");
  await page.route("**/me/clubs/join", route => route.fulfill({ status: 422, json: { detail: { code: "display_name_reserved" } } }));
  await sheet.getByRole("textbox", { name: "Your name" }).fill("Admin");
  await join.click();
  await expect(sheet.getByText("Pick a different name.", { exact: true })).toBeVisible();
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/c/${TOKEN}$`));
});

test("joining without a name asks once, then joins with display_name", async ({ page, app }) => {
  app.nameless = true;
  await page.goto(`/c/${TOKEN}`);
  await page.getByRole("button", { name: "Join the club" }).click();
  const sheet = page.getByRole("dialog", { name: "Your name in clubs" });
  await sheet.getByRole("textbox", { name: "Your name" }).fill("  Rae   Reads ");
  await sheet.getByRole("button", { name: "Join club", exact: true }).click();
  await expect(page).toHaveURL(/\/clubs\/5$/);
  expect(sent(app, "POST", "/me/clubs/join").map(call => call.body)).toEqual([{ token: TOKEN }, { token: TOKEN, display_name: "Rae Reads" }]);
});

test("posting without a name saves the name to the profile, then posts the same words", async ({ page, app }) => {
  app.nameless = true;
  await page.goto("/clubs/5");
  await page.getByRole("button", { name: "Write a post", exact: true }).click();
  const post = page.getByRole("dialog", { name: "Write a post" });
  await post.getByLabel("Your post").fill("Chapter four got me.");
  await post.getByRole("button", { name: "Post", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Your name in clubs" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("textbox", { name: "Your name" }).fill("Rae Reads");
  await sheet.getByRole("button", { name: "Post", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Your name in clubs" })).toHaveCount(0);
  expect(app.profilePatches).toEqual([{ display_name: "Rae Reads" }]);
  expect(sent(app, "POST", "/clubs/5/books/11/posts")).toHaveLength(2);
  expect(sent(app, "POST", "/clubs/5/books/11/posts")[1].body.body).toBe("Chapter four got me.");
});

test("a reader who already has a name never sees the sheet", async ({ page, app }) => {
  await page.goto(`/c/${TOKEN}`);
  await page.getByRole("button", { name: "Join the club" }).click();
  await expect(page).toHaveURL(/\/clubs\/5$/);
  expect(sent(app, "POST", "/me/clubs/join")[0].body).toEqual({ token: TOKEN });
});
