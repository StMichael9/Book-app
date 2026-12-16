import { test, expect } from "./support/clubsFixture.js";

// Club extras (approved by Michael, 16 Dec): Export club data (free, owner only), Past meetings (paid clubs; a free club's owner is offered
// Club Plus), and Patron ideas ("What gets built next").

const openMenu = async page => { await page.getByRole("button", { name: "Options for Tuesday Readers" }).click(); };
const PAST = [
  { id: 41, starts_at: "2026-12-10T19:00:00Z", place: "The library", link: null, questions: [], counts: { going: 6, maybe: 1 }, my_rsvp: "going", book_title: "Middlemarch" },
  { id: 40, starts_at: "2026-11-12T19:00:00Z", place: null, link: "https://meet.example/x", questions: [], counts: { going: 4 }, my_rsvp: null, book_title: "Emma" },
];

test("the owner exports the club's data: four files with counts, names only, then one line names the file", async ({ page, app }) => {
  await page.goto("/clubs/5");
  await openMenu(page);
  await page.getByRole("menuitem", { name: "Export club data" }).click();
  const sheet = page.getByRole("dialog", { name: "Export club data" });
  await expect(sheet.getByText("A zip of spreadsheet files (CSV), one for each:")).toBeVisible();
  await expect(sheet.getByText("Meetings and RSVPs")).toBeVisible();
  await expect(sheet.getByText("12 posts")).toBeVisible();
  await expect(sheet.getByText("Names only, never email addresses.")).toBeVisible();
  const download = page.waitForEvent("download");
  await sheet.getByRole("button", { name: "Download" }).click();
  expect((await download).suggestedFilename()).toBe("tuesday-readers-2026-12-16.zip");
  await expect(page.getByRole("status").filter({ hasText: "Downloaded tuesday-readers-2026-12-16.zip." })).toBeVisible();
  expect(app.exported).toBe(true);
});

test("members and co-organizers have no Export club data", async ({ page, app }) => {
  app.myRole = "admin"; app.plan = "plus";
  await page.goto("/clubs/5");
  await openMenu(page);
  await expect(page.getByRole("menuitem", { name: "Export club data" })).toHaveCount(0);
});

test("a paid club shows Past meetings under the next meeting, newest first, with the meeting card's lines", async ({ page, app }) => {
  app.plan = "plus"; app.pastMeetings = PAST;
  await page.goto("/clubs/5");
  await page.getByRole("button", { name: /Past meetings.*2 meetings/ }).click();
  const sheet = page.getByRole("dialog", { name: "Past meetings" });
  const rows = sheet.getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("The library");
  await expect(rows.nth(0)).toContainText("6 going · 1 maybe");
  await expect(rows.nth(1)).toContainText("Video call");
});

test("on a free club only the owner who can buy sees the Club Plus record line, and it opens Club plan; members see nothing", async ({ page, app }) => {
  await page.goto("/clubs/5");
  await expect(page.getByText("Club Plus keeps a record of every meeting.")).toHaveCount(0);
  app.canBuy = true;
  await page.goto("/clubs/5");
  await page.getByRole("button", { name: /Club Plus keeps a record of every meeting\./ }).click();
  await expect(page.getByRole("dialog", { name: "Club plan" })).toBeVisible();
  app.myRole = "member";
  await page.goto("/clubs/5");
  await expect(page.getByText("Club Plus keeps a record of every meeting.")).toHaveCount(0);
});

test("Patrons vote on what gets built next in Michael's order; a second tap takes the vote back", async ({ page, app }) => {
  app.patron = true; app.canBuy = true;
  app.ideas = [{ id: 1, title: "Reading challenges", votes: 3, mine: false }, { id: 2, title: "Audiobook progress", votes: 9, mine: false }];
  await page.goto("/settings");
  await page.getByRole("link", { name: /Patron ideas/ }).click();
  await expect(page.getByRole("heading", { name: "What gets built next" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Voted: Reading challenges" })).toHaveCount(0);
  await expect(page.getByText("Vote for as many as you like. Tap again to take a vote back.")).toBeVisible();
  const rows = page.getByRole("listitem");
  await expect(rows.nth(0)).toContainText("Reading challenges");
  await expect(rows.nth(1)).toContainText("Audiobook progress");                    // never re-sorted by votes
  await page.getByRole("button", { name: "Vote: Reading challenges" }).click();
  await expect(page.getByRole("button", { name: "Voted: Reading challenges" })).toBeVisible();
  await expect(rows.nth(0)).toContainText("4 votes");
  await page.getByRole("button", { name: "Voted: Reading challenges" }).click();
  await expect(rows.nth(0)).toContainText("3 votes");
});

test("someone who isn't a Patron is told the page is for Patrons, with Become a Patron", async ({ page, app }) => {
  app.canBuy = true;
  await page.goto("/patron");
  await expect(page.getByText("This page is for Patrons.")).toBeVisible();
  await page.getByRole("button", { name: "Become a Patron" }).click();
  await expect(page.getByRole("dialog", { name: "Become a Patron" })).toBeVisible();
});


test("a Patron sees no Patron ideas row until there are ideas", async ({ page, app }) => {
  app.patron = true; app.canBuy = true; app.ideas = [];
  await page.goto("/settings");
  await expect(page.getByRole("link", { name: /Billing/ })).toBeVisible();
  await expect(page.getByText("Patron ideas")).toHaveCount(0);
});
