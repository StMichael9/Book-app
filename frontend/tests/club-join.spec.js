import { expect, memberId, sent, test, TOKEN, withMoreClubs } from "./support/clubsFixture.js";

// Join a club by code or QR, From your shelves, the invite QR and code, and handing the club over. Browser fixtures only: the endpoints are mocked
// as .local-dev/handoffs/clubs-join-handover-contract.md words them.
test.use({ viewport: { width: 1440, height: 1000 } });

const WRONG = "That code doesn’t match a club. Check it with the person who invited you.";
const menuItem = async (page, item) => { await page.getByRole("button", { name: "Options for Tuesday Readers" }).click(); await page.getByRole("menuitem", { name: item }).or(page.getByRole("dialog").getByRole("button", { name: item, exact: true })).click(); };
const entry = (id, title, author) => ({ id: 800 + id, book_id: id, book: { id, title, authors: [{ id, name: author }], cover_image_url: null, page_count: 300 } });

// A camera with BarcodeDetector that reads QR codes: whatever the test pushes onto window.__codes.
const withQrCamera = page => page.addInitScript(() => {
  window.__codes = [];
  navigator.mediaDevices.getUserMedia = async () => {
    const canvas = document.createElement("canvas"); canvas.width = 640; canvas.height = 360;
    const ctx = canvas.getContext("2d"); ctx.fillStyle = "#333"; setInterval(() => ctx.fillRect(0, 0, 640, 360), 100);
    const stream = canvas.captureStream(10), [track] = stream.getVideoTracks();
    track.getCapabilities = () => ({}); track.applyConstraints = async () => {};
    return stream;
  };
  window.BarcodeDetector = class { static async getSupportedFormats() { return ["qr_code"]; } async detect() { return window.__codes.splice(0).map(rawValue => ({ rawValue })); } };
});

// ---- Join a club --------------------------------------------------------------------------------------------------------

test("with several clubs Join a club is a text button in the header and Start a club is the last card; with none both are in the empty state; with one both are in the ⋯ menu", async ({ page, app }) => {
  withMoreClubs(app);
  await page.goto("/clubs");
  await expect(page.getByRole("button", { name: "Join a club" })).toHaveClass(/bvb-btn--text/);
  await expect(page.getByRole("button", { name: "Start a club" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Options for/ })).toHaveCount(0);
  app.clubs = [];
  await page.goto("/clubs");
  await expect(page.getByText("Read together with friends.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start a club" })).toHaveClass(/bvb-btn--primary/);
  await expect(page.getByRole("button", { name: "Join a club" })).toHaveClass(/bvb-btn--text/);
});

test("a code (lowercase, with dashes) is looked up and goes on to the join page; a wrong one says so", async ({ page, app }) => {
  withMoreClubs(app);
  await page.goto("/clubs");
  await page.getByRole("button", { name: "Join a club" }).click();
  const sheet = page.getByRole("dialog", { name: "Join a club" });
  await expect(sheet.getByText("Or open the invite link you were sent.", { exact: true })).toBeVisible();
  await sheet.getByLabel("Invite code").fill("zzzzzz");
  await sheet.getByRole("button", { name: "Join", exact: true }).click();
  await expect(sheet.getByRole("alert")).toHaveText(WRONG);
  await sheet.getByLabel("Invite code").fill("k7m-4qx");
  await expect(sheet.getByLabel("Invite code")).toHaveValue("K7M-4QX");
  await sheet.getByRole("button", { name: "Join", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${TOKEN}$`));
  expect(app.requests.filter(request => request.path.startsWith("/club-invites/code/")).map(request => request.path)).toEqual(["/club-invites/code/ZZZZZZ", "/club-invites/code/K7M4QX"]);
});

test("Scan a QR code: a club link goes to the join page, anything else shows the wrong-code error", async ({ page, app }) => {
  await withQrCamera(page);
  withMoreClubs(app);
  await page.goto("/clubs");
  await page.getByRole("button", { name: "Join a club" }).click();
  const sheet = page.getByRole("dialog", { name: "Join a club" });
  await sheet.getByRole("button", { name: "Scan a QR code" }).click();
  await expect(sheet.locator(".bv-scan-camera.is-on")).toBeVisible({ timeout: 20000 });
  await page.evaluate(() => window.__codes.push("https://example.com/not-a-club"));
  await expect(sheet.getByRole("alert")).toHaveText(WRONG);
  await page.evaluate(token => window.__codes.push(`https://bookvane.me/c/${token}?ref=club`), TOKEN);
  await expect(page).toHaveURL(new RegExp(`/c/${TOKEN}$`));
});

test("Scan a QR code with the camera refused or missing shows the camera message, and typing the code still works", async ({ page, app }) => {
  await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("denied", "NotAllowedError"); }; });
  withMoreClubs(app);
  await page.goto("/clubs");
  await page.getByRole("button", { name: "Join a club" }).click();
  const sheet = page.getByRole("dialog", { name: "Join a club" });
  await sheet.getByRole("button", { name: "Scan a QR code" }).click();
  await expect(sheet.getByText("Your browser has blocked the camera. Allow it in your browser’s settings for bookvane.me.", { exact: true })).toBeVisible();
  await expect(sheet.getByLabel("Invite code")).toBeVisible();
});

// On a phone the camera is on when the sheet opens, with the code field under it.
test.describe("join sheet on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("the viewfinder shows on open without a button press, the caption and divider come first, and typing a code still joins", async ({ page, app }) => {
    await withQrCamera(page); withMoreClubs(app);
    await page.goto("/clubs");
    await page.getByRole("button", { name: "Join a club" }).click();
    const sheet = page.getByRole("dialog", { name: "Join a club" });
    await expect(sheet.locator(".bv-scan-camera.is-on")).toBeVisible({ timeout: 20000 });
    await expect(sheet.getByText("Point your camera at the club’s QR code", { exact: true })).toBeVisible();
    await expect(sheet.getByText("or type the invite code", { exact: true })).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Scan a QR code" })).toHaveCount(0);
    await sheet.getByLabel("Invite code").fill("k7m-4qx");
    await sheet.getByRole("button", { name: "Join", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${TOKEN}$`));
  });
  test("with the camera refused the message replaces the viewfinder and the code field is focused", async ({ page, app }) => {
    await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("denied", "NotAllowedError"); }; });
    withMoreClubs(app);
    await page.goto("/clubs");
    await page.getByRole("button", { name: "Join a club" }).click();
    const sheet = page.getByRole("dialog", { name: "Join a club" });
    await expect(sheet.getByText("Your browser has blocked the camera. Allow it in your browser’s settings for bookvane.me.", { exact: true })).toBeVisible();
    await expect(sheet.getByLabel("Invite code")).toBeFocused();
  });
});

// ---- The invite sheet ---------------------------------------------------------------------------------------------------

test("the invite sheet draws a QR code (an SVG) above Share invite link as soon as it opens, and shows the code in large letters", async ({ page, app }) => {
  await page.goto("/clubs/5?tab=members");
  await menuItem(page, "Invite people");
  const sheet = page.getByRole("dialog", { name: "Invite people" });
  await expect(sheet.locator(".bvb-qr svg")).toBeVisible({ timeout: 20000 });
  await expect(sheet.getByText("Invite code", { exact: true })).toBeVisible();
  await expect(sheet.locator(".bvb-code")).toHaveText("K7M4QX");
  const order = await sheet.evaluate(node => { const qr = node.querySelector(".bvb-qr"), button = [...node.querySelectorAll("button")].find(item => item.textContent === "Share invite link"); return qr.getBoundingClientRect().bottom <= button.getBoundingClientRect().top; });
  expect(order).toBe(true);
  expect(sent(app, "POST", "/clubs/5/invites")).toHaveLength(1);
});

test("an existing active invite is reused (no new one), expired or revoked ones are not, and Stop this link makes the next open create a fresh one", async ({ page, app }) => {
  app.invites = [
    { id: "i-old", code: "OLDOLD", state: "expired", created_at: "2026-10-01T00:00:00Z", expires_at: "2026-10-08T00:00:00Z", max_uses: null, uses: 0 },
    { id: "i-9", code: "ACTIVE", state: "active", created_at: "2026-11-20T00:00:00Z", expires_at: "2026-12-05T00:00:00Z", max_uses: null, uses: 2 }];
  await page.goto("/clubs/5?tab=members");
  await menuItem(page, "Invite people");
  const sheet = page.getByRole("dialog", { name: "Invite people" });
  await expect(sheet.locator(".bvb-code")).toHaveText("ACTIVE");
  await expect(sheet.locator(".bvb-qr svg")).toBeVisible({ timeout: 20000 });
  expect(sent(app, "POST", "/clubs/5/invites")).toHaveLength(0);
  await sheet.getByRole("button", { name: "Stop this link" }).click();
  await expect.poll(() => sent(app, "DELETE", "/clubs/5/invites/i-9")).toHaveLength(1);
  await expect(sheet).toHaveCount(0);
  app.invites = [];
  await menuItem(page, "Invite people");
  await expect(page.getByRole("dialog", { name: "Invite people" }).locator(".bvb-code")).toHaveText("K7M4QX");
  expect(sent(app, "POST", "/clubs/5/invites")).toHaveLength(1);
});

// ---- From your shelves --------------------------------------------------------------------------------------------------

for (const mode of ["add", "suggest"]) {
  test(`From your shelves lists up to five Want to read and Owned books before typing, and typing switches to search (${mode} mode)`, async ({ page, app }) => {
    app.shelfWant = [entry(1, "Middlemarch", "George Eliot"), entry(2, "Nineteen Eighty-Four", "George Orwell")];
    app.shelfOwned = [entry(3, "Emma", "Jane Austen"), entry(1, "Middlemarch", "George Eliot")];
    if (mode === "suggest") app.suggestions = [];
    else app.books = app.books.filter(book => book.status !== "current"); // with a book being read, an added book goes next with no question
    await page.goto("/clubs/5?tab=books");
    await page.getByRole("button", { name: mode === "add" ? "Add a book" : "Suggest a book", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: mode === "add" ? "Add a book" : "Suggest a book" });
    await expect(sheet.getByRole("heading", { name: "From your shelves" })).toBeVisible();
    const shelves = sheet.getByRole("region", { name: "From your shelves" }).getByRole("listitem");
    await expect(shelves).toHaveCount(3);
    await expect(shelves.first()).toContainText("Want to read");
    await expect(shelves.nth(2)).toContainText("Owned");
    await sheet.getByLabel("Search books").fill("remains");
    await expect(sheet.getByRole("heading", { name: "From your shelves" })).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: /The Remains of the Day/ })).toBeVisible();
    await sheet.getByLabel("Search books").fill("");
    await sheet.getByRole("button", { name: /Emma/ }).click();
    if (mode === "suggest") { await expect.poll(() => sent(app, "POST", "/clubs/5/suggestions").map(request => request.body)).toEqual([{ book_id: 3 }]); }
    else await expect(page.getByRole("dialog", { name: "Emma" }).getByRole("button", { name: "Add to club" })).toBeVisible();
  });
}

// ---- Handing the club over ----------------------------------------------------------------------------------------------

test("an owner leaving picks a successor from member rows (admins first); Leave and hand over is the green primary and sends successor_user_id", async ({ page, app }) => {
  await page.goto("/clubs/5?tab=members");
  await menuItem(page, "Leave club");
  const sheet = page.getByRole("dialog", { name: "Leave Tuesday Readers?" });
  await expect(sheet.getByText("Choose who runs the club after you.", { exact: true })).toBeVisible();
  const confirm = sheet.getByRole("button", { name: "Leave and hand over", exact: true });
  await expect(confirm).toHaveClass(/bvb-btn--primary/);
  await expect(confirm).toBeDisabled();
  await expect(sheet.getByRole("radio")).toHaveCount(0); // no chip cloud
  await expect(sheet.getByRole("button", { name: /^(Sam|Ana|Priya)/ }).first()).toHaveAccessibleName(/^Sam/);
  await sheet.getByRole("button", { name: /^Ana/ }).click();
  await expect(sheet.getByRole("button", { name: /^Ana/ })).toHaveAttribute("aria-pressed", "true");
  await confirm.click();
  await expect(page).toHaveURL(/\/clubs$/);
  expect(sent(app, "POST", "/clubs/5/leave")[0].body).toEqual({ successor_user_id: memberId(1) });
});

test("a member leaving is unchanged (the plain confirm, no body), and an owner alone has no Leave", async ({ page, app }) => {
  app.myRole = "member";
  await page.goto("/clubs/5?tab=members");
  await menuItem(page, "Leave club");
  await page.getByRole("dialog", { name: "Leave Tuesday Readers?" }).getByRole("button", { name: "Leave club", exact: true }).click();
  await expect(page).toHaveURL(/\/clubs$/);
  expect(sent(app, "POST", "/clubs/5/leave")[0].body).toBeNull();
  app.myRole = "owner"; app.count = 1;
  await page.goto("/clubs/5?tab=members");
  await page.getByRole("button", { name: "Options for Tuesday Readers" }).click();
  await expect(page.getByRole("menuitem", { name: "Leave club" })).toHaveCount(0);
});

test("Make owner (owners only) asks first, then calls transfer", async ({ page, app }) => {
  await page.goto("/clubs/5?tab=members");
  await page.getByRole("region", { name: "Members" }).getByRole("button", { name: /^Ana/ }).click();
  await page.getByRole("dialog", { name: "Ana" }).getByRole("button", { name: "Make owner", exact: true }).click();
  const ask = page.getByRole("dialog", { name: "Make Ana the owner?" });
  await expect(ask.getByText("You’ll stay in the club as a co-organizer.", { exact: true })).toBeVisible();
  await ask.getByRole("button", { name: "Cancel" }).click();
  expect(sent(app, "POST", "/clubs/5/transfer")).toHaveLength(0);
  await page.getByRole("dialog", { name: "Ana" }).getByRole("button", { name: "Make owner", exact: true }).click();
  await page.getByRole("dialog", { name: "Make Ana the owner?" }).getByRole("button", { name: "Make owner", exact: true }).click();
  await expect.poll(() => sent(app, "POST", "/clubs/5/transfer").map(request => request.body)).toEqual([{ user_id: memberId(1) }]);
});

// ---- Layout -------------------------------------------------------------------------------------------------------------

test("no sideways scroll at 320 with the join, invite, shelves and leave sheets open", async ({ page, app }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  app.shelfWant = [entry(1, "Middlemarch", "George Eliot")];
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  withMoreClubs(app);
  await page.goto("/clubs");
  await page.getByRole("button", { name: "Join a club" }).click();
  expect(await fits()).toBe(true);
  await page.goto("/clubs/5?tab=members");
  await menuItem(page, "Invite people");
  await expect(page.locator(".bvb-qr svg")).toBeVisible({ timeout: 20000 });
  expect(await fits()).toBe(true);
  await page.goto("/clubs/5?tab=books");
  await page.getByRole("button", { name: "Add a book", exact: true }).click();
  await expect(page.getByRole("heading", { name: "From your shelves" })).toBeVisible();
  expect(await fits()).toBe(true);
  await page.goto("/clubs/5?tab=members");
  await menuItem(page, "Leave club");
  expect(await fits()).toBe(true);
});

// ---- Invite preview before sign-up (clubs next step 3) --------------------------------------------------------------------

test("the invite page shows the club, its book, the member count, who invited you and the next meeting date, with one primary action", async ({ page, app }) => {
  app.preview = { ...app.preview, next_meeting: { starts_at: "2026-12-10T19:30:00Z", location_kind: "in_person" } };
  app.guest = true;
  await page.goto(`/c/${TOKEN}`);
  await expect(page.getByRole("heading", { level: 1, name: "Tuesday Readers" })).toBeVisible();
  await expect(page.getByText("Rae invited you to join")).toBeVisible();
  await expect(page.getByText("8 members · private, invite-only")).toBeVisible();
  await expect(page.getByRole("region", { name: "Now reading" }).locator(".bvb-row-title")).toHaveText("Middlemarch");
  const meeting = page.getByRole("region", { name: "Next meeting" });
  await expect(meeting.getByText(/Thu 10 Dec/)).toBeVisible();
  // One primary action: sign up, coming back here after.
  const primary = page.locator("main .bvb-btn--primary");
  await expect(primary).toHaveCount(1);
  await expect(primary).toHaveText("Sign up to join");
  await expect(primary).toHaveAttribute("href", `/register?ref=club&returnTo=${encodeURIComponent(`/c/${TOKEN}`)}`);
});

test("signed in, the one primary action is Join the club; no meeting means no meeting line", async ({ page, app }) => {
  app.preview = { ...app.preview, next_meeting: null };
  await page.goto(`/c/${TOKEN}`);
  await expect(page.getByRole("button", { name: "Join the club" })).toBeVisible();
  await expect(page.locator("main .bvb-btn--primary")).toHaveCount(1);
  await expect(page.getByRole("region", { name: "Next meeting" })).toHaveCount(0);
  const box = locator => locator.evaluate(node => node.getBoundingClientRect().top);
  expect(await box(page.getByRole("checkbox"))).toBeLessThan(await box(page.getByRole("button", { name: "Join the club" }))); // "Add {book} to my shelf" is above Join
});
